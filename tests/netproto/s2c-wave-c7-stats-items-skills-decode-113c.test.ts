/**
 * Client Wave C7 — L1 Wire Decode, Length Guards, Lossless Roundtrip & Registry Parity (v1.13c).
 *
 * Covers all 10 P2-C opcodes (`#2138`):
 * `0x1D, 0x1E, 0x1F, 0x42, 0x47, 0x48, 0x7C, 0x7D, 0x93, 0x97`
 * (plus sibling length checks on `0x19..0x1C` sharing `D2Client.dll 0x6FB5EDF0`).
 *
 * Ground truth: `D2Client.dll` (`0x6FB8DE60` dispatch table, `0x6FB5EDF0`, `0x6FB5DB70`,
 * `0x6FB32F50`, `0x6FB5E2B0`, `0x6FB5E260`, `0x6FB5D2A0`, `0x6FB5E1F0`, `0x6FB5D3D0`,
 * `0x6FB5BF50`) and `D2Game.dll` (`0x6FCAAEC0`, `0x6FCAAE60`, `0x6FC3EFC0`, `0x6FCAB540`).
 */
import { describe, expect, it } from 'vitest'
import {
  D2GS_S2C_REGISTRY,
  S2C_PACKET_SIZES,
  decodeD2gsS2cPacket,
  encodeTypedServerEventToS2cPackets,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  decode0x19GoldByte,
  decode0x1AExpByte,
  decode0x1BExpWord,
  decode0x1CExpDword,
  decode0x1DAttrByte,
  decode0x1EAttrWord,
  decode0x1FAttrDword,
} from '../../src/netproto/d2gs/s2c/stats.ts'
import {
  decode0x42ClearCursor,
  decode0x47RefreshUnitItems1,
  decode0x47Relator1,
  decode0x48RefreshUnitItems2,
  decode0x48Relator2,
  decode0x7CUseSpecialItem,
  decode0x7DSetItemState,
} from '../../src/netproto/d2gs/s2c/items.ts'
import {
  decode0x93PlayerSkillBonus,
  decode0x97WeaponSwitch,
  decodeRare113cS2cPacket,
} from '../../src/netproto/d2gs/s2c/misc.ts'

function writeU32LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function assertLosslessRoundtrip(wire: Uint8Array): ServerEvent {
  const ev = decodeD2gsS2cPacket(wire)
  const reencoded = encodeTypedServerEventToS2cPackets(ev)
  expect(reencoded).toHaveLength(1)
  expect(Array.from(reencoded[0]!)).toEqual(Array.from(wire))
  expect(decodeD2gsS2cPacket(reencoded[0]!)).toEqual(ev)
  return ev
}

describe('Wave C7 — D2GS_S2C_REGISTRY & S2C_PACKET_SIZES alignment (v1.13c P2-C)', () => {
  const expected: readonly {
    readonly op: number
    readonly name: string
    readonly va: string
    readonly size: number
  }[] = [
    { op: 0x1d, name: 'BaseAttributeByte', va: '0x6fb5edf0', size: 3 },
    { op: 0x1e, name: 'BaseAttributeWord', va: '0x6fb5edf0', size: 4 },
    { op: 0x1f, name: 'BaseAttributeDword', va: '0x6fb5edf0', size: 6 },
    { op: 0x42, name: 'ClearCursor', va: '0x6fb5db70', size: 6 },
    { op: 0x47, name: 'RefreshUnitItems1', va: '0x6fb5e2b0', size: 11 },
    { op: 0x48, name: 'RefreshUnitItems2', va: '0x6fb5e260', size: 11 },
    { op: 0x7c, name: 'UseSpecialItem', va: '0x6fb5d2a0', size: 6 },
    { op: 0x7d, name: 'SetItemState', va: '0x6fb5e1f0', size: 18 },
    { op: 0x93, name: 'PlayerSkillBonus', va: '0x6fb5d3d0', size: 8 },
    { op: 0x97, name: 'WeaponSwitch', va: '0x6fb5bf50', size: 1 },
  ]

  it('registers exact v1.13c names, D2Client handler VAs, and fixed sizes for all 10 opcodes', () => {
    for (const row of expected) {
      const entry = D2GS_S2C_REGISTRY[row.op]
      expect(entry, `missing entry 0x${row.op.toString(16)}`).toBeDefined()
      expect(entry!.opcode).toBe(row.op)
      expect(entry!.name).toBe(row.name)
      expect(entry!.d2ClientHandlerVa).toBe(row.va)
      expect(S2C_PACKET_SIZES[row.op]).toBe(row.size)
    }
  })

  it('rejects short and oversized buffers via requirePacketLength on every C7 + 0x19..0x1C decoder', () => {
    const cases: readonly { readonly op: number; readonly size: number; readonly fn: (p: Uint8Array) => ServerEvent }[] = [
      { op: 0x19, size: 2, fn: decode0x19GoldByte },
      { op: 0x1a, size: 2, fn: decode0x1AExpByte },
      { op: 0x1b, size: 3, fn: decode0x1BExpWord },
      { op: 0x1c, size: 5, fn: decode0x1CExpDword },
      { op: 0x1d, size: 3, fn: decode0x1DAttrByte },
      { op: 0x1e, size: 4, fn: decode0x1EAttrWord },
      { op: 0x1f, size: 6, fn: decode0x1FAttrDword },
      { op: 0x42, size: 6, fn: decode0x42ClearCursor },
      { op: 0x47, size: 11, fn: decode0x47RefreshUnitItems1 },
      { op: 0x48, size: 11, fn: decode0x48RefreshUnitItems2 },
      { op: 0x7c, size: 6, fn: decode0x7CUseSpecialItem },
      { op: 0x7d, size: 18, fn: decode0x7DSetItemState },
      { op: 0x93, size: 8, fn: decode0x93PlayerSkillBonus },
      { op: 0x97, size: 1, fn: decode0x97WeaponSwitch },
    ]
    for (const c of cases) {
      const shortBuf = new Uint8Array(c.size - 1)
      if (shortBuf.length > 0) shortBuf[0] = c.op
      const longBuf = new Uint8Array(c.size + 1)
      longBuf[0] = c.op
      expect(() => c.fn(shortBuf), `0x${c.op.toString(16)} short`).toThrow(RangeError)
      expect(() => c.fn(longBuf), `0x${c.op.toString(16)} long`).toThrow(RangeError)
    }
    expect(() => decode0x97WeaponSwitch(new Uint8Array([0x96]))).toThrow(RangeError)
  })
})

describe('Wave C7 — S2C 0x1D / 0x1E / 0x1F BaseAttributeByte/Word/Dword (+ 0x19)', () => {
  it('decodes unsigned 0x1D (u8) & 0x1E (u16LE) with source tags and lossless width roundtrip', () => {
    expect(assertLosslessRoundtrip(new Uint8Array([0x1d, 0x00, 0x00]))).toEqual({
      type: 'StatSet',
      source: 0x1d,
      stat: 0,
      value: 0,
    })
    expect(assertLosslessRoundtrip(new Uint8Array([0x1d, 0x0c, 0x63]))).toEqual({
      type: 'StatSet',
      source: 0x1d,
      stat: 12,
      value: 99,
    })
    expect(assertLosslessRoundtrip(new Uint8Array([0x1d, 0x06, 0xff]))).toEqual({
      type: 'StatSet',
      source: 0x1d,
      stat: 6,
      value: 255,
    })
    // Non-minimal 0x1E carrying a value <= 0xFF must still roundtrip as 4B 0x1E!
    expect(assertLosslessRoundtrip(new Uint8Array([0x1e, 0x06, 0x05, 0x00]))).toEqual({
      type: 'StatSet',
      source: 0x1e,
      stat: 6,
      value: 5,
    })
    // 0x1E high bit is unsigned (movzx word [edi+2])
    expect(assertLosslessRoundtrip(new Uint8Array([0x1e, 0x07, 0xff, 0xff]))).toEqual({
      type: 'StatSet',
      source: 0x1e,
      stat: 7,
      value: 0xffff,
    })
    expect(assertLosslessRoundtrip(new Uint8Array([0x1e, 0x00, 0x00, 0x80]))).toEqual({
      type: 'StatSet',
      source: 0x1e,
      stat: 0,
      value: 0x8000,
    })
    // Sibling 0x19 GoldToInvByte
    expect(assertLosslessRoundtrip(new Uint8Array([0x19, 0xfe]))).toEqual({
      type: 'StatSet',
      source: 0x19,
      stat: 14,
      value: 0xfe,
      param: 1,
    })
  })

  it('decodes 0x1F (i32LE for stats != 13, u32LE for stat 13 experience) with lossless 6B roundtrip', () => {
    // Non-minimal 0x1F carrying small value 5 still roundtrips as 6B 0x1F
    expect(assertLosslessRoundtrip(new Uint8Array([0x1f, 0x06, 0x05, 0x00, 0x00, 0x00]))).toEqual({
      type: 'StatSet',
      source: 0x1f,
      stat: 6,
      value: 5,
    })
    // Signed negative hitpoints (-1 and INT32_MIN)
    expect(assertLosslessRoundtrip(new Uint8Array([0x1f, 0x06, 0xff, 0xff, 0xff, 0xff]))).toEqual({
      type: 'StatSet',
      source: 0x1f,
      stat: 6,
      value: -1,
    })
    expect(assertLosslessRoundtrip(new Uint8Array([0x1f, 0x06, 0x00, 0x00, 0x00, 0x80]))).toEqual({
      type: 'StatSet',
      source: 0x1f,
      stat: 6,
      value: -0x80000000,
    })
    // Stat 13 (experience) is unsigned 32-bit
    expect(assertLosslessRoundtrip(new Uint8Array([0x1f, 0x0d, 0x00, 0x00, 0x00, 0x80]))).toEqual({
      type: 'StatSet',
      source: 0x1f,
      stat: 13,
      value: 0x80000000,
    })
    expect(assertLosslessRoundtrip(new Uint8Array([0x1f, 0x0d, 0xff, 0xff, 0xff, 0xff]))).toEqual({
      type: 'StatSet',
      source: 0x1f,
      stat: 13,
      value: 0xffffffff,
    })
  })
})

describe('Wave C7 — S2C 0x42 ClearCursor (6B) & 0x7C UseSpecialItem (6B)', () => {
  it('decodes and roundtrips 0x42 across unit types 0..5 and maps >5 to lossless Opaque', () => {
    for (let t = 0; t <= 5; t++) {
      const wire = new Uint8Array(6)
      wire[0] = 0x42
      wire[1] = t
      writeU32LE(wire, 2, 0x10203040 + t)
      expect(assertLosslessRoundtrip(wire)).toEqual({
        type: 'CursorClear',
        unitType: t,
        id: 0x10203040 + t,
      })
    }
    for (const bad of [6, 0xff]) {
      const wire = new Uint8Array([0x42, bad, 0x01, 0x00, 0x00, 0x00])
      const ev = assertLosslessRoundtrip(wire)
      expect(ev.type).toBe('Opaque')
    }
  })

  it('decodes and roundtrips 0x7C across ALL unit types 0..5 (not just item 4) and maps >5 to lossless Opaque', () => {
    for (let t = 0; t <= 5; t++) {
      const wire = new Uint8Array(6)
      wire[0] = 0x7c
      wire[1] = t
      writeU32LE(wire, 2, 0xabcdef00 + t)
      expect(assertLosslessRoundtrip(wire)).toEqual({
        type: 'UseSpecialItem',
        unitType: t,
        id: 0xabcdef00 + t,
      })
    }
    for (const bad of [6, 0xfe]) {
      const wire = new Uint8Array([0x7c, bad, 0x07, 0x00, 0x00, 0x00])
      const ev = assertLosslessRoundtrip(wire)
      expect(ev.type).toBe('Opaque')
    }
  })
})

describe('Wave C7 — S2C 0x47 RefreshUnitItems1 & 0x48 RefreshUnitItems2 (11B)', () => {
  it('separates rawUnitType@1, subParam@2, host unitId@3, value@7 and preserves backward-compat aliases', () => {
    expect(decode0x47Relator1).toBe(decode0x47RefreshUnitItems1)
    expect(decode0x48Relator2).toBe(decode0x48RefreshUnitItems2)

    for (const op of [0x47, 0x48] as const) {
      const wire = new Uint8Array(11)
      wire[0] = op
      wire[1] = 0x01 // UNIT_MONSTER (e.g. hireling)
      wire[2] = 0xab // unread @2 must NEVER bleed into unitType
      writeU32LE(wire, 3, 0x11223344)
      writeU32LE(wire, 7, 0xdeadbeef)

      expect(assertLosslessRoundtrip(wire)).toEqual({
        type: 'ItemRelate',
        opcode: op,
        unitType: 1,
        rawUnitType: 1,
        subParam: 0xab,
        unitId: 0x11223344,
        param: 0xab01,
        itemId: 0x11223344,
        value: 0xdeadbeef,
      })

      // D2Game 0x6fcaaedb / 0x6fcaae83 sends unitType=6, unitId=0xffffffff for null unit -> unitType undefined
      const invalid = new Uint8Array(11)
      invalid[0] = op
      invalid[1] = 0x06
      invalid[2] = 0x7f
      writeU32LE(invalid, 3, 0xffffffff)
      writeU32LE(invalid, 7, 0x00000001)
      const evBad = assertLosslessRoundtrip(invalid)
      expect(evBad).toEqual({
        type: 'ItemRelate',
        opcode: op,
        unitType: undefined,
        rawUnitType: 6,
        subParam: 0x7f,
        unitId: 0xffffffff,
        param: 0x7f06,
        itemId: 0xffffffff,
        value: 1,
      })
    }
  })

  it('encodes legacy synthetic ItemRelate events using param & itemId cleanly', () => {
    const [raw] = encodeTypedServerEventToS2cPackets({
      type: 'ItemRelate',
      opcode: 0x48,
      param: 0x3400, // rawUnitType=0, subParam=0x34
      itemId: 0x0000002a,
      value: 0x00000099,
    })
    expect(raw).toBeDefined()
    expect(Array.from(raw!)).toEqual([0x48, 0x00, 0x34, 0x2a, 0x00, 0x00, 0x00, 0x99, 0x00, 0x00, 0x00])
  })
})

describe('Wave C7 — S2C 0x7D SetItemState (18B)', () => {
  it('decodes all 18 bytes and roundtrips losslessly including broken/repaired/arbitrary flags and ownerType > 5', () => {
    const samples = [
      { ownerType: 0, ownerId: 1, itemId: 77, flag: 0x100, enabled: 1 },
      { ownerType: 1, ownerId: 0x55aa1122, itemId: 0x99887766, flag: 0x200, enabled: 0 },
      { ownerType: 6, ownerId: 0xffffffff, itemId: 12, flag: 0x10, enabled: 0xffffffff },
    ]
    for (const s of samples) {
      const wire = new Uint8Array(18)
      wire[0] = 0x7d
      wire[1] = s.ownerType
      writeU32LE(wire, 2, s.ownerId)
      writeU32LE(wire, 6, s.itemId)
      writeU32LE(wire, 10, s.flag)
      writeU32LE(wire, 14, s.enabled)
      expect(assertLosslessRoundtrip(wire)).toEqual({
        type: 'ItemFlagUpdate',
        ...s,
      })
    }
  })
})

describe('Wave C7 — S2C 0x93 PlayerSkillBonus (8B) & 0x97 WeaponSwitch (1B)', () => {
  it('applies exact 1.13c sign fix (0x80 -> +128, 0x81 -> -127, 0xFF -> -1) and roundtrips all 256 delta bytes', () => {
    const boundaries: readonly [number, number][] = [
      [0x00, 0],
      [0x01, 1],
      [0x7f, 127],
      [0x80, 128],
      [0x81, -127],
      [0xfe, -2],
      [0xff, -1],
    ]
    for (const [byteVal, signed] of boundaries) {
      const wire = new Uint8Array(8)
      wire[0] = 0x93
      writeU32LE(wire, 1, 0x01020304)
      wire[5] = byteVal
      wire[6] = 0x02 // ltng
      wire[7] = 0x04 // all pages
      const ev = assertLosslessRoundtrip(wire)
      expect(ev).toEqual({
        type: 'ProtocolSync',
        opcode: 0x93,
        byteLength: 8,
        playerSkillUpdate: {
          playerId: 0x01020304,
          value: signed,
          skillGroup: 2,
          mode: 4,
        },
      })
      expect(decodeRare113cS2cPacket(wire)).toEqual(ev)
    }

    // Full 0x00..0xFF lossless sweep
    for (let b = 0; b <= 0xff; b++) {
      const wire = new Uint8Array([0x93, 0x09, 0x00, 0x00, 0x00, b, b & 0x0f, (b >>> 4) & 0x07])
      const ev = assertLosslessRoundtrip(wire)
      expect(ev.type).toBe('ProtocolSync')
      if (ev.type === 'ProtocolSync') {
        expect(ev.playerSkillUpdate?.value).toBe(b > 0x80 ? b - 0x100 : b)
      }
    }
  })

  it('decodes and roundtrips 1-byte 0x97 WeaponSwitch preserving pinned name and exact shape', () => {
    const wire = new Uint8Array([0x97])
    const ev = assertLosslessRoundtrip(wire)
    expect(ev).toEqual({ type: 'WeaponSwitch' })
    expect(decodeRare113cS2cPacket(wire)).toEqual({ type: 'WeaponSwitch' })
    expect(D2GS_S2C_REGISTRY[0x97]?.name).toBe('WeaponSwitch')
    // M1: wrong opcode error reports 2-digit lowercase hex (not decimal e.g. 0x150).
    expect(() => decode0x97WeaponSwitch(new Uint8Array([0x96]))).toThrow(
      /0x97 WeaponSwitch: expected opcode 0x97, got 0x96/,
    )
    expect(() => decode0x97WeaponSwitch(new Uint8Array([0x05]))).toThrow(
      /0x97 WeaponSwitch: expected opcode 0x97, got 0x05/,
    )
  })
})
