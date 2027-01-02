/**
 * Client Wave C8 — L1 Wire Decode, Length Guards, Bitstream & Lossless Roundtrip Parity (v1.13c).
 *
 * Covers all 11 P2-D opcodes (`#2138`):
 * `0x4C, 0x4D, 0x4E, 0x99, 0x9A, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB`
 *
 * Ground truth: `D2Client.dll` (`0x6FB8DE60` dispatch table, `0x6FB5F1D0`, `0x6FB5F160`,
 * `0x6FB5C0B0`, `0x6FB5F0F0`, `0x6FB5F090`, `0x6FB5BF20`, `0x6FB5DEB0`, `0x6FB5DD70`,
 * `0x6FB5DD30`, `0x6FB5DB90`, `0x6FB5D0B0`), `D2Common.dll` (`#10005 0x6FDC0FF0`,
 * `0x6FDC1C29..0x6FDC24F0`), and `D2Net.dll` (`0x6FBF685A`).
 */
import { describe, expect, it } from 'vitest'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import { decode0x4EMercForHire } from '../../src/netproto/d2gs/s2c/merc.ts'
import { decodeRare113cS2cPacket } from '../../src/netproto/d2gs/s2c/misc.ts'
import {
  decode0x4CSkillOnTarget,
  decode0x4DSkillOnLocation,
  decode0x99SkillTriggeredOnTarget,
  decode0x9ASkillTriggeredOnLocation,
} from '../../src/netproto/d2gs/s2c/skills.ts'
import {
  decode0xA7DelayedState,
  decode0xA8SetState,
  decode0xA9EndState,
  decode0xAAAddUnitState,
} from '../../src/netproto/d2gs/s2c/states.ts'
import {
  D2GS_S2C_REGISTRY,
  RUNES_BIN_RECORD_SIZE_113C,
  decode0xA6UpdateRunewordTable,
  decode0xABNpcHeal,
  decode0xABUpdateUnitLife,
  decodeD2gsS2cPacket,
  encodeTypedServerEventToS2cPackets,
  parseRunesBinRecord113c,
  type ItemDataTables,
  type ItemStatCostMeta,
} from '../../src/netproto/index.ts'

function writeU16LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function writeI32LE(buf: Uint8Array, off: number, v: number): void {
  writeU32LE(buf, off, v | 0)
}

function writeAscii(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    buf[off + i] = text.charCodeAt(i) & 0xff
  }
}

function build0x4C(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  targetType: number,
  targetId: number,
  trailing = 0,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x4c
  pkt[1] = casterType & 0xff
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[8] = level & 0xff
  pkt[9] = targetType & 0xff
  writeU32LE(pkt, 10, targetId)
  writeU16LE(pkt, 14, trailing)
  return pkt
}

function build0x4D(
  casterType: number,
  casterId: number,
  skillId32: number,
  level: number,
  x: number,
  y: number,
  trailing = 0,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x4d
  pkt[1] = casterType & 0xff
  writeU32LE(pkt, 2, casterId)
  writeU32LE(pkt, 6, skillId32)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  writeU16LE(pkt, 15, trailing)
  return pkt
}

function build0x99(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  targetType: number,
  targetId: number,
  param: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x99
  pkt[1] = casterType & 0xff
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[8] = level & 0xff
  pkt[9] = targetType & 0xff
  writeU32LE(pkt, 10, targetId)
  writeU16LE(pkt, 14, param)
  return pkt
}

function build0x9A(
  casterType: number,
  casterId: number,
  skillId16: number,
  highWord: number,
  level: number,
  x: number,
  y: number,
  param: number,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x9a
  pkt[1] = casterType & 0xff
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId16)
  writeU16LE(pkt, 8, highWord)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  writeU16LE(pkt, 15, param)
  return pkt
}

function buildRunesBinRecord(): Uint8Array {
  const rec = new Uint8Array(RUNES_BIN_RECORD_SIZE_113C)
  writeAscii(rec, 0x00, 'Runeword130')
  writeAscii(rec, 0x40, 'Spirit')
  rec[0x80] = 1 // complete
  rec[0x81] = 1 // server (ladder)
  writeU16LE(rec, 0x82, 20593) // stringId
  const iTypes = [45, 2, 0, 0, 0, 0]
  iTypes.forEach((v, i) => writeU16LE(rec, 0x86 + i * 2, v))
  const eTypes = [10, 0, 0]
  eTypes.forEach((v, i) => writeU16LE(rec, 0x92 + i * 2, v))
  const runes = [616, 619, 618, 620, -1, -1]
  runes.forEach((v, i) => writeI32LE(rec, 0x98 + i * 4, v))
  // 7 properties at 0xB0 (16 bytes each)
  writeI32LE(rec, 0xb0, 83)
  writeI32LE(rec, 0xb4, 0)
  writeI32LE(rec, 0xb8, 2)
  writeI32LE(rec, 0xbc, 2)
  writeI32LE(rec, 0xc0, 105)
  writeI32LE(rec, 0xc4, -1)
  writeI32LE(rec, 0xc8, 25)
  writeI32LE(rec, 0xcc, 35)
  for (let i = 2; i < 7; i++) {
    writeI32LE(rec, 0xb0 + i * 16, -1)
  }
  return rec
}

function makeCustomStatTables(entries: Record<number, Partial<ItemStatCostMeta>>): ItemDataTables {
  const itemStatCost = new Map<number, ItemStatCostMeta>()
  for (const [k, e] of Object.entries(entries)) {
    const id = Number(k)
    itemStatCost.set(id, {
      id,
      name: e.name ?? `stat_${String(id)}`,
      saveBits: e.saveBits ?? 8,
      saveAdd: e.saveAdd ?? 0,
      saveParamBits: e.saveParamBits ?? 0,
      sendBits: e.sendBits ?? 8,
      sendParamBits: e.sendParamBits ?? 0,
      signed: e.signed ?? false,
      valShift: e.valShift ?? 0,
      encode: e.encode ?? 0,
    })
  }
  const empty = new Map()
  return {
    itemStatCost,
    armor: empty,
    weapons: empty,
    misc: empty,
    getStatMeta: (id: number) => itemStatCost.get(id),
    getStatCost: (id: number) => itemStatCost.get(id),
    getItemBaseMeta: () => undefined,
    getItemMeta: () => undefined,
  }
}

describe('Wave C8 L1 — P2-D skills/states/runeword S2C decode & roundtrip (v1.13c)', () => {
  const tables = getCanonicalItemDataTables()
  const ctx = { tables }

  describe('registry metadata', () => {
    it('registers descriptive v1.13c names and handler VAs for 0xA6 and 0xAB', () => {
      expect(D2GS_S2C_REGISTRY[0xa6]?.name).toBe('UpdateRunewordTable')
      expect(D2GS_S2C_REGISTRY[0xa6]?.d2ClientHandlerVa?.toLowerCase()).toBe('0x6fb5bf20')
      expect(D2GS_S2C_REGISTRY[0xab]?.name).toBe('UpdateUnitLife')
      expect(D2GS_S2C_REGISTRY[0xab]?.d2ClientHandlerVa?.toLowerCase()).toBe('0x6fb5d0b0')
      expect(decode0xABNpcHeal).toBe(decode0xABUpdateUnitLife)
    })
  })

  describe('0x4C UnitUseSkillOnTarget (16B, D2Client 0x6FB5F1D0)', () => {
    it('decodes level=0 verbatim, rejects invalid unit types, enforces 16B, and roundtrips losslessly', () => {
      const pkt = build0x4C(0, 0x11223344, 47, 0, 1, 0x55667788, 0xabcd)
      const ev = decodeD2gsS2cPacket(pkt, ctx)
      expect(ev).toEqual({
        type: 'SkillCast',
        caster: { unitType: 0, id: 0x11223344 },
        skill: 47,
        level: 0,
        target: { unitType: 1, id: 0x55667788 },
        param: 0xabcd,
      })
      const [re] = encodeTypedServerEventToS2cPackets(ev, tables)
      expect(re).toEqual(pkt)

      const pktNoTrail = build0x4C(1, 5, 36, 0, 0, 9, 0)
      const evNoTrail = decode0x4CSkillOnTarget(pktNoTrail)
      expect(evNoTrail).toEqual({
        type: 'SkillCast',
        caster: { unitType: 1, id: 5 },
        skill: 36,
        level: 0,
        target: { unitType: 0, id: 9 },
      })
      expect(encodeTypedServerEventToS2cPackets(evNoTrail, tables)[0]).toEqual(pktNoTrail)

      expect(decode0x4CSkillOnTarget(build0x4C(6, 1, 47, 1, 1, 2)).type).toBe('Opaque')
      expect(decode0x4CSkillOnTarget(build0x4C(0, 1, 47, 1, 7, 2)).type).toBe('Opaque')
      expect(() => decode0x4CSkillOnTarget(new Uint8Array(15).fill(0x4c))).toThrow(RangeError)
      expect(() => decode0x4CSkillOnTarget(new Uint8Array(17).fill(0x4c))).toThrow(RangeError)
    })
  })

  describe('0x4D UnitUseSkill (17B, D2Client 0x6FB5F160)', () => {
    it('reads full 32-bit skillId without truncating high 16 bits, preserves level=0, and roundtrips losslessly', () => {
      for (const skillId32 of [0x0001002f, 0xdeadbeef, 0xffff0000, 47]) {
        const pkt = build0x4D(0, 42, skillId32, 0, 5010, 5020, 0x1357)
        const ev = decodeD2gsS2cPacket(pkt, ctx)
        expect(ev).toEqual({
          type: 'SkillCast',
          caster: { unitType: 0, id: 42 },
          skill: skillId32,
          level: 0,
          target: { x: 5010, y: 5020 },
          param: 0x1357,
        })
        expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pkt)
      }

      expect(decode0x4DSkillOnLocation(build0x4D(6, 1, 47, 1, 5000, 5000)).type).toBe('Opaque')
      expect(() => decode0x4DSkillOnLocation(new Uint8Array(16).fill(0x4d))).toThrow(RangeError)
      expect(() => decode0x4DSkillOnLocation(new Uint8Array(18).fill(0x4d))).toThrow(RangeError)
    })
  })

  describe('0x4E MercForHire (7B, D2Client 0x6FB5C0B0) & 0x4F clear', () => {
    it('enforces exact 7B length and roundtrips 0x4E (including zeros) and 0x4F', () => {
      for (const [nameId, seed] of [
        [0, 0],
        [0x0407, 0x89abcdef],
      ] as const) {
        const pkt = new Uint8Array(7)
        pkt[0] = 0x4e
        writeU16LE(pkt, 1, nameId)
        writeU32LE(pkt, 3, seed)
        const ev = decodeD2gsS2cPacket(pkt, ctx)
        expect(ev).toMatchObject({ type: 'Merc', kind: 'hireList', nameId, value: seed })
        expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pkt)
      }
      const clearEv = decodeD2gsS2cPacket(new Uint8Array([0x4f]), ctx)
      expect(encodeTypedServerEventToS2cPackets(clearEv, tables)[0]).toEqual(new Uint8Array([0x4f]))
      expect(() => decode0x4EMercForHire(new Uint8Array(6).fill(0x4e))).toThrow(RangeError)
      expect(() => decode0x4EMercForHire(new Uint8Array(8).fill(0x4e))).toThrow(RangeError)
    })
  })

  describe('0x99 SkillTriggeredOnTarget (16B, D2Client 0x6FB5F0F0)', () => {
    it('preserves u16 param@14 and level=0, validates unitType 0..5, enforces 16B, and roundtrips losslessly', () => {
      for (const param of [0, 1, 0x1234, 0xffff]) {
        const pkt = build0x99(0, 7, 50, 0, 1, 99, param)
        const ev = decodeD2gsS2cPacket(pkt, ctx)
        expect(ev).toEqual({
          type: 'SkillCast',
          caster: { unitType: 0, id: 7 },
          skill: 50,
          level: 0,
          target: { unitType: 1, id: 99 },
          triggered: true,
          param,
        })
        expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pkt)
      }
      expect(decode0x99SkillTriggeredOnTarget(build0x99(6, 1, 47, 1, 1, 2, 0)).type).toBe('Opaque')
      expect(decode0x99SkillTriggeredOnTarget(build0x99(0, 1, 47, 1, 255, 2, 0)).type).toBe('Opaque')
      expect(() => decode0x99SkillTriggeredOnTarget(new Uint8Array(15).fill(0x99))).toThrow(RangeError)
      expect(() => decode0x99SkillTriggeredOnTarget(new Uint8Array(17).fill(0x99))).toThrow(RangeError)
    })
  })

  describe('0x9A SkillTriggeredOnLocation (17B, D2Client 0x6FB5F090)', () => {
    it('decodes u16 skill@6, preserves unread high word @8..9, level=0, x/y, and u16 param@15 losslessly', () => {
      const pktWithHigh = build0x9A(0, 7, 47, 0xbeef, 0, 5012, 5034, 0x4567)
      const ev = decodeD2gsS2cPacket(pktWithHigh, ctx)
      expect(ev).toEqual({
        type: 'SkillCast',
        caster: { unitType: 0, id: 7 },
        skill: 47,
        level: 0,
        target: { x: 5012, y: 5034 },
        triggered: true,
        param: 0x4567,
        rawSkillHighWord: 0xbeef,
      })
      expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pktWithHigh)

      const pktZero = build0x9A(1, 3, 44, 0, 0, 0, 5000, 0)
      const evZero = decode0x9ASkillTriggeredOnLocation(pktZero)
      expect(evZero).toEqual({
        type: 'SkillCast',
        caster: { unitType: 1, id: 3 },
        skill: 44,
        level: 0,
        target: { x: 0, y: 5000 },
        triggered: true,
        param: 0,
      })
      expect(encodeTypedServerEventToS2cPackets(evZero, tables)[0]).toEqual(pktZero)

      expect(decode0x9ASkillTriggeredOnLocation(build0x9A(6, 1, 47, 0, 1, 10, 20, 0)).type).toBe('Opaque')
      expect(() => decode0x9ASkillTriggeredOnLocation(new Uint8Array(16).fill(0x9a))).toThrow(RangeError)
      expect(() => decode0x9ASkillTriggeredOnLocation(new Uint8Array(18).fill(0x9a))).toThrow(RangeError)
    })
  })

  describe('0xA6 UpdateRunewordTable (varlen u16@2, D2Client 0x6FB5BF20 -> D2Common.#10005)', () => {
    it('decodes subType, packetLen, recordIndex, and 0x120-byte Runes.bin record losslessly', () => {
      const recBytes = buildRunesBinRecord()
      const totalLen = 6 + RUNES_BIN_RECORD_SIZE_113C
      const pkt = new Uint8Array(totalLen)
      pkt[0] = 0xa6
      pkt[1] = 0x00
      writeU16LE(pkt, 2, totalLen)
      writeU16LE(pkt, 4, 130)
      pkt.set(recBytes, 6)

      const ev = decodeD2gsS2cPacket(pkt, ctx)
      expect(ev.type).toBe('ProtocolSync')
      if (ev.type !== 'ProtocolSync') return
      expect(ev.opcode).toBe(0xa6)
      expect(ev.byteLength).toBe(totalLen)
      expect(ev.runewordUpdate).toBeDefined()
      expect(ev.runewordUpdate!.subType).toBe(0)
      expect(ev.runewordUpdate!.packetLen).toBe(totalLen)
      expect(ev.runewordUpdate!.recordIndex).toBe(130)
      expect(ev.runewordUpdate!.recordBytes).toEqual(recBytes)

      // Parsed 0x120-byte Runes.bin fields match D2Common.dll 0x6FDC1C29..0x6FDC24F0 layout.
      const parsed = parseRunesBinRecord113c(ev.runewordUpdate!.recordBytes)
      expect(parsed.name).toBe('Runeword130')
      expect(parsed.runeName).toBe('Spirit')
      expect(parsed.complete).toBe(1)
      expect(parsed.server).toBe(1)
      expect(parsed.stringId).toBe(20593)
      expect(parsed.iTypes).toEqual([45, 2, 0, 0, 0, 0])
      expect(parsed.eTypes).toEqual([10, 0, 0])
      expect(parsed.runes).toEqual([616, 619, 618, 620, -1, -1])
      expect(parsed.properties[0]).toEqual({ code: 83, param: 0, min: 2, max: 2 })
      expect(parsed.properties[1]).toEqual({ code: 105, param: -1, min: 25, max: 35 })
      expect(parsed.properties).toHaveLength(7)

      // Defensive copy from input packet buffer.
      pkt[6] = 0x58
      expect(ev.runewordUpdate!.recordBytes[0]).toBe('R'.charCodeAt(0))
      pkt[6] = 'R'.charCodeAt(0)

      // decodeRare113cS2cPacket delegates identically.
      expect(decodeRare113cS2cPacket(pkt)).toEqual(ev)

      // Lossless wire roundtrip.
      expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pkt)
    })

    it('handles non-zero subType and short payloads (<6B and <6+0x120) safely without throwing', () => {
      const nonZero = new Uint8Array([0xa6, 0x02, 0x0a, 0x00, 0x05, 0x00, 1, 2, 3, 4])
      const evNonZero = decode0xA6UpdateRunewordTable(nonZero)
      expect(evNonZero.type).toBe('ProtocolSync')
      if (evNonZero.type === 'ProtocolSync') {
        expect(evNonZero.runewordUpdate?.subType).toBe(2)
        expect(evNonZero.runewordUpdate?.recordIndex).toBe(5)
        expect(evNonZero.runewordUpdate?.recordBytes).toEqual(new Uint8Array([1, 2, 3, 4]))
      }
      expect(encodeTypedServerEventToS2cPackets(evNonZero, tables)[0]).toEqual(nonZero)

      for (const shortPkt of [
        new Uint8Array([0xa6]),
        new Uint8Array([0xa6, 0x00, 0x04, 0x00]),
        new Uint8Array([0xa6, 0x01, 0x05, 0x00, 0x09]),
      ]) {
        const evShort = decode0xA6UpdateRunewordTable(shortPkt)
        expect(evShort.type).toBe('ProtocolSync')
        expect(encodeTypedServerEventToS2cPackets(evShort, tables)[0]).toEqual(shortPkt)
      }
    })
  })

  describe('0xA7 DelayedState & 0xA9 EndState (7B, D2Client 0x6FB5DEB0 / 0x6FB5DD30)', () => {
    it('enforces exact 7B length, validates unitType 0..5, and roundtrips losslessly', () => {
      const pA7 = new Uint8Array([0xa7, 0x01, 0x10, 0x00, 0x00, 0x00, 99])
      const evA7 = decodeD2gsS2cPacket(pA7, ctx)
      expect(evA7).toEqual({ type: 'StateSet', unit: { unitType: 1, id: 16 }, state: 99, origin: 0xa7 })
      expect(encodeTypedServerEventToS2cPackets(evA7, tables)[0]).toEqual(pA7)
      expect(decode0xA7DelayedState(new Uint8Array([0xa7, 6, 1, 0, 0, 0, 14])).type).toBe('Opaque')
      expect(() => decode0xA7DelayedState(new Uint8Array(6).fill(0xa7))).toThrow(RangeError)
      expect(() => decode0xA7DelayedState(new Uint8Array(8).fill(0xa7))).toThrow(RangeError)

      const pA9 = new Uint8Array([0xa9, 0x00, 0x20, 0x00, 0x00, 0x00, 144])
      const evA9 = decodeD2gsS2cPacket(pA9, ctx)
      expect(evA9).toEqual({ type: 'StateEnd', unit: { unitType: 0, id: 32 }, state: 144 })
      expect(encodeTypedServerEventToS2cPackets(evA9, tables)[0]).toEqual(pA9)
      expect(decode0xA9EndState(new Uint8Array([0xa9, 9, 1, 0, 0, 0, 14])).type).toBe('Opaque')
      expect(() => decode0xA9EndState(new Uint8Array(6).fill(0xa9))).toThrow(RangeError)
      expect(() => decode0xA9EndState(new Uint8Array(8).fill(0xa9))).toThrow(RangeError)
    })
  })

  describe('0xA8 SetState & 0xAA AddUnitState (varlen u8@6, D2Client 0x6FB5DD70 / 0x6FB5DB90)', () => {
    const customTables = makeCustomStatTables({
      10: { sendBits: 10, sendParamBits: 6, signed: true },
      20: { sendBits: 32, sendParamBits: 0, signed: true }, // sendBits=32 signed -> int32 (| 0)
      30: { sendBits: 0, sendParamBits: 0, signed: false }, // sendBits <= 0 -> abort!
    })

    function wrap0xA8(unitType: number, id: number, state: number, tail: Uint8Array): Uint8Array {
      const pkt = new Uint8Array(8 + tail.byteLength)
      pkt[0] = 0xa8
      pkt[1] = unitType & 0xff
      writeU32LE(pkt, 2, id)
      pkt[6] = pkt.byteLength & 0xff
      pkt[7] = state & 0xff
      pkt.set(tail, 8)
      return pkt
    }

    function wrap0xAA(unitType: number, id: number, tail: Uint8Array): Uint8Array {
      const pkt = new Uint8Array(7 + tail.byteLength)
      pkt[0] = 0xaa
      pkt[1] = unitType & 0xff
      writeU32LE(pkt, 2, id)
      pkt[6] = pkt.byteLength & 0xff
      pkt.set(tail, 7)
      return pkt
    }

    it('0xA8 sets complete=true on 0x1FF, decodes signed param/value and 32-bit value, and roundtrips', () => {
      const bw = new BitWriter()
      bw.writeBits(10, 9)
      bw.writeBits((-5) >>> 0, 6)
      bw.writeBits((-123) >>> 0, 10)
      bw.writeBits(20, 9)
      bw.writeBits(0x80000042, 32)
      bw.writeBits(0x1ff, 9)
      const pkt = wrap0xA8(0, 11, 14, bw.toUint8Array())

      const ev = decode0xA8SetState(pkt, customTables)
      expect(ev).toEqual({
        type: 'StateSet',
        unit: { unitType: 0, id: 11 },
        state: 14,
        stats: [
          { statId: 10, param: (-5) & 0xffff, value: -123 },
          { statId: 20, param: 0, value: 0x80000042 | 0 },
        ],
        origin: 0xa8,
        complete: true,
      })
      expect(encodeTypedServerEventToS2cPackets(ev, customTables)[0]).toEqual(pkt)
    })

    it('0xA8 sets complete=false on OOB stat, sendBits<=0, truncated bitstream, and handles short headers without throwing', () => {
      // OOB stat 400 after valid stat 10
      const bwOob = new BitWriter()
      bwOob.writeBits(10, 9)
      bwOob.writeBits(3, 6)
      bwOob.writeBits(77, 10)
      bwOob.writeBits(400, 9)
      const evOob = decode0xA8SetState(wrap0xA8(1, 5, 144, bwOob.toUint8Array()), customTables)
      expect(evOob).toEqual({
        type: 'StateSet',
        unit: { unitType: 1, id: 5 },
        state: 144,
        stats: [{ statId: 10, param: 3, value: 77 }],
        origin: 0xa8,
        complete: false,
      })
      // Re-encode preserves partial stats + complete=false!
      const [reOob] = encodeTypedServerEventToS2cPackets(evOob, customTables)
      expect(decode0xA8SetState(reOob!, customTables)).toEqual(evOob)

      // sendBits <= 0 (stat 30)
      const bwZero = new BitWriter()
      bwZero.writeBits(30, 9)
      const evZero = decode0xA8SetState(wrap0xA8(1, 5, 99, bwZero.toUint8Array()), customTables)
      expect(evZero).toMatchObject({ type: 'StateSet', state: 99, complete: false, stats: undefined })
      expect(decode0xA8SetState(encodeTypedServerEventToS2cPackets(evZero, customTables)[0]!, customTables)).toEqual(
        evZero,
      )

      // Canonical OOB stat (359) and zero-length tail do not loop or throw
      const bwCanonOob = new BitWriter()
      bwCanonOob.writeBits(359, 9)
      expect(decode0xA8SetState(wrap0xA8(0, 1, 14, bwCanonOob.toUint8Array()), tables)).toMatchObject({
        complete: false,
      })
      expect(decode0xA8SetState(wrap0xA8(0, 1, 14, new Uint8Array(0)), tables)).toMatchObject({
        complete: false,
      })
      expect(decode0xA8SetState(new Uint8Array([0xa8, 0, 1, 0, 0]), tables).type).toBe('Opaque')
    })

    it('0xAA tracks per-state complete, stops entire packet on bail-out, and roundtrips aborted packets without trailing 0xFF', () => {
      // Complete multi-state packet
      const bwOk = new BitWriter()
      bwOk.writeBits(99, 8)
      bwOk.writeBit(0)
      bwOk.writeBits(14, 8)
      bwOk.writeBit(1)
      bwOk.writeBits(10, 9)
      bwOk.writeBits(1, 6)
      bwOk.writeBits(50, 10)
      bwOk.writeBits(0x1ff, 9)
      bwOk.writeBits(0xff, 8)
      const pktOk = wrap0xAA(0, 7, bwOk.toUint8Array())
      const evOk = decode0xAAAddUnitState(pktOk, customTables)
      expect(evOk).toMatchObject({
        type: 'StateSet',
        origin: 0xaa,
        states: [
          { state: 99, complete: true },
          { state: 14, stats: [{ statId: 10, param: 1, value: 50 }], complete: true },
        ],
      })
      expect(encodeTypedServerEventToS2cPackets(evOk, customTables)[0]).toEqual(pktOk)

      // Aborted mid-packet: state 99 complete, state 144 has stat 10 then sendBits=0 stat 30, state 172 never read
      const bwAbort = new BitWriter()
      bwAbort.writeBits(99, 8)
      bwAbort.writeBit(0)
      bwAbort.writeBits(144, 8)
      bwAbort.writeBit(1)
      bwAbort.writeBits(10, 9)
      bwAbort.writeBits(2, 6)
      bwAbort.writeBits(33, 10)
      bwAbort.writeBits(30, 9) // bail-out
      bwAbort.writeBits(172, 8)
      bwAbort.writeBit(0)
      bwAbort.writeBits(0xff, 8)
      const evAbort = decode0xAAAddUnitState(wrap0xAA(1, 8, bwAbort.toUint8Array()), customTables)
      expect(evAbort).toMatchObject({
        type: 'StateSet',
        origin: 0xaa,
        states: [
          { state: 99, complete: true },
          { state: 144, stats: [{ statId: 10, param: 2, value: 33 }], complete: false },
        ],
      })
      // Re-encoding must NOT emit a spurious 0xFF after the incomplete stat list; semantic roundtrip matches exactly!
      const [reAbort] = encodeTypedServerEventToS2cPackets(evAbort, customTables)
      expect(decode0xAAAddUnitState(reAbort!, customTables)).toEqual(evAbort)

      // Short header & invalid unitType safely yield Opaque
      expect(decode0xAAAddUnitState(new Uint8Array([0xaa, 0, 1, 0]), tables).type).toBe('Opaque')
      expect(decode0xAAAddUnitState(wrap0xAA(7, 1, new Uint8Array([0xff])), tables).type).toBe('Opaque')
    })
  })

  describe('0xAB UpdateUnitLife (7B, D2Client 0x6FB5D0B0)', () => {
    it('validates unitType 0..5, enforces 7B length, and roundtrips life128 verbatim (0, 0x80, 0xFF)', () => {
      for (const [unitType, life128] of [
        [0, 0],
        [1, 0x80],
        [5, 0xff],
      ] as const) {
        const pkt = new Uint8Array([0xab, unitType, 0x78, 0x56, 0x34, 0x12, life128])
        const ev = decodeD2gsS2cPacket(pkt, ctx)
        expect(ev).toEqual({
          type: 'Npc',
          kind: 'heal',
          unitType,
          npcId: 0x12345678,
          result: life128,
        })
        expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(pkt)
      }
      expect(decode0xABUpdateUnitLife(new Uint8Array([0xab, 6, 1, 0, 0, 0, 0x40])).type).toBe('Opaque')
      expect(() => decode0xABUpdateUnitLife(new Uint8Array(6).fill(0xab))).toThrow(RangeError)
      expect(() => decode0xABUpdateUnitLife(new Uint8Array(8).fill(0xab))).toThrow(RangeError)
    })
  })

  describe('Gate 2 regression checks (M4, M5)', () => {
    it('M4: decode0xA6UpdateRunewordTable preserves trailing bytes on unframed packetLen < pkt.byteLength', () => {
      const unframed = new Uint8Array([0xa6, 0x00, 0x08, 0x00, 0x07, 0x00, 0x11, 0x22, 0x33, 0x44])
      const ev = decode0xA6UpdateRunewordTable(unframed)
      expect(ev.type).toBe('ProtocolSync')
      if (ev.type === 'ProtocolSync') {
        expect(ev.runewordUpdate?.packetLen).toBe(8)
        expect(ev.runewordUpdate?.recordBytes).toEqual(new Uint8Array([0x11, 0x22, 0x33, 0x44]))
      }
      expect(encodeTypedServerEventToS2cPackets(ev, tables)[0]).toEqual(unframed)
    })

    it('M5: encodes synthetic 0xAB string unitType and synthetic 0x4E seed-only hireList cleanly', () => {
      const [abPkt] = encodeTypedServerEventToS2cPackets(
        { type: 'Npc', kind: 'heal', unitType: 'monster', npcId: 9, result: 0x40 } as unknown as Parameters<
          typeof encodeTypedServerEventToS2cPackets
        >[0],
        tables,
      )
      expect(abPkt).toEqual(new Uint8Array([0xab, 0x01, 0x09, 0x00, 0x00, 0x00, 0x40]))

      const [m4ePkt] = encodeTypedServerEventToS2cPackets(
        { type: 'Merc', kind: 'hireList', seed: 0x12345678 },
        tables,
      )
      expect(m4ePkt).toEqual(new Uint8Array([0x4e, 0x00, 0x00, 0x78, 0x56, 0x34, 0x12]))
    })
  })
})
