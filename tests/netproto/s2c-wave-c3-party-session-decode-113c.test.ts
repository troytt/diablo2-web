/**
 * Permanent L1 decoder, framing & S2C encoder regression tests for Wave C3 (#2130, #2132):
 * - #2130 (s2c-party-pet-merc): S2C 0x74, 0x75, 0x7F, 0x81, 0x8B, 0x8C
 * - #2132 (s2c-session-lifecycle): S2C 0x0B, 0x5A, 0xB3
 * Ground truth: v1.13c D2Client.dll / D2Net.dll disassembly & MPQ string tables.
 */

import { describe, expect, it } from 'vitest'

import { D2GS_S2C_REGISTRY, decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { encodeTypedServerEventToS2cPackets } from '../../src/netproto/d2gs/s2c-encoder.ts'
import { decode0x5AEventMessage } from '../../src/netproto/d2gs/s2c/chat.ts'
import { decode0x0BGameHandshake, decode0xB3SaveChunk } from '../../src/netproto/d2gs/s2c/load.ts'
import { decode0x81AssignMerc } from '../../src/netproto/d2gs/s2c/merc.ts'
import {
  decode0x74PlayerCorpseAssign,
  decode0x75PlayerPartyInfo,
  decode0x7FPartyMemberState,
  decode0x8BPlayerPartyRelation,
  decode0x8CRelationshipUpdate,
  decode0x8ECorpseAssign,
} from '../../src/netproto/d2gs/s2c/party.ts'
import {
  S2C_PACKET_SIZES,
  resolveS2cPacketSize,
} from '../../src/netproto/d2gs/tables/s2c-sizes.ts'
import type { ServerEvent } from '../../src/netproto/domain/server-event.ts'

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

describe('Wave C3 L1 decode & encoder parity (v1.13c #2130, #2132)', () => {
  describe('S2C 0x74 PlayerCorpseAssign vs 0x8E CorpseAssign (0x6FB5DEF0 vs 0x6FB5D130)', () => {
    it('tags source: 0x74 vs source: 0x8e distinctly and preserves opcode on encode', () => {
      expect(S2C_PACKET_SIZES[0x74]).toBe(10)
      expect(S2C_PACKET_SIZES[0x8e]).toBe(10)
      expect(D2GS_S2C_REGISTRY[0x74]?.d2ClientHandlerVa).toBe('0x6fb5def0')
      expect(D2GS_S2C_REGISTRY[0x8e]?.d2ClientHandlerVa).toBe('0x6fb5d130')

      const ev74 = decode0x74PlayerCorpseAssign(
        Uint8Array.from([0x74, 1, ...u32(0x11), ...u32(0x22)]),
      )
      expect(ev74).toEqual({
        type: 'CorpseAssign',
        source: 0x74,
        assign: 1,
        ownerId: 0x11,
        corpseId: 0x22,
      })
      const ev8e = decode0x8ECorpseAssign(
        Uint8Array.from([0x8e, 0, ...u32(0x11), ...u32(0x22)]),
      )
      expect(ev8e).toEqual({
        type: 'CorpseAssign',
        source: 0x8e,
        assign: 0,
        ownerId: 0x11,
        corpseId: 0x22,
      })

      const enc74 = encodeTypedServerEventToS2cPackets(ev74)
      const enc8e = encodeTypedServerEventToS2cPackets(ev8e)
      expect(enc74[0]?.[0]).toBe(0x74)
      expect(enc8e[0]?.[0]).toBe(0x8e)
      expect(decodeD2gsS2cPacket(enc74[0]!)).toEqual(ev74)
      expect(decodeD2gsS2cPacket(enc8e[0]!)).toEqual(ev8e)
    })

    it('rejects truncated 0x74 / 0x8E packets', () => {
      expect(() => decode0x74PlayerCorpseAssign(new Uint8Array(9))).toThrow(RangeError)
      expect(() => decode0x8ECorpseAssign(new Uint8Array(9))).toThrow(RangeError)
    })
  })

  describe('S2C 0x75 PlayerPartyInfo (0x6FB5D870)', () => {
    it('ignores unread pkt[9..10] and decodes/encodes full u16 partyFlags @0xB without 0/1 truncation', () => {
      expect(S2C_PACKET_SIZES[0x75]).toBe(13)
      // Non-zero garbage in unread bytes [9..10] must NOT leak into partyFlags or relation.
      const pktZero = Uint8Array.from([
        0x75,
        ...u32(42),
        ...u16(0), // partyId=0 is valid in 1.13c (only 0xFFFF is no-party)
        ...u16(99),
        ...u16(0xbeef), // unread @9..10
        ...u16(0x0000), // partyFlags @11..12
      ])
      const evZero = decode0x75PlayerPartyInfo(pktZero)
      expect(evZero).toMatchObject({
        type: 'Party',
        kind: 'roster',
        source: 0x75,
        unitId: 42,
        partyId: 0,
        charLevel: 99,
        partyFlags: 0,
        relation: 0,
        inParty: false,
      })

      // Multi-bit / >1 partyFlags value must survive decode -> encode -> decode verbatim.
      const pktFlags = Uint8Array.from([
        0x75,
        ...u32(7),
        ...u16(3),
        ...u16(65),
        ...u16(0x1234), // unread
        ...u16(0x0204), // partyFlags @11..12
      ])
      const evFlags = decode0x75PlayerPartyInfo(pktFlags)
      expect(evFlags).toMatchObject({
        source: 0x75,
        partyFlags: 0x0204,
        relation: 0x0204,
        inParty: true,
      })
      const reencoded = encodeTypedServerEventToS2cPackets(evFlags)[0]!
      const dv = new DataView(reencoded.buffer, reencoded.byteOffset, reencoded.byteLength)
      expect(reencoded[0]).toBe(0x75)
      expect(dv.getUint32(1, true)).toBe(7)
      expect(dv.getUint16(5, true)).toBe(3)
      expect(dv.getUint16(7, true)).toBe(65)
      expect(dv.getUint16(9, true)).toBe(0) // unread wire slot zeroed
      expect(dv.getUint16(11, true)).toBe(0x0204) // NOT truncated to 1!
      expect(decode0x75PlayerPartyInfo(reencoded)).toEqual(evFlags)
    })

    it('rejects truncated 0x75 packet', () => {
      expect(() => decode0x75PlayerPartyInfo(new Uint8Array(12))).toThrow(RangeError)
    })
  })

  describe('S2C 0x7F / 0x8B / 0x8C length & field decode', () => {
    it('decodes 0x7F PartyMemberState (10B), 0x8B (6B), and 0x8C (11B) and rejects short buffers', () => {
      const ev7f = decode0x7FPartyMemberState(
        Uint8Array.from([0x7f, 0, ...u16(73), ...u32(555), ...u16(108)]),
      )
      expect(ev7f).toMatchObject({
        type: 'Party',
        kind: 'memberState',
        source: 0x7f,
        isPlayer: false,
        lifePct: 73,
        unitId: 555,
        areaId: 108,
      })
      expect(() => decode0x7FPartyMemberState(new Uint8Array(9))).toThrow(RangeError)

      const ev8b = decode0x8BPlayerPartyRelation(Uint8Array.from([0x8b, ...u32(12), 0xab]))
      expect(ev8b).toMatchObject({
        type: 'Party',
        kind: 'relation',
        source: 0x8b,
        unitId: 12,
        relation: 0xab,
      })
      expect(() => decode0x8BPlayerPartyRelation(new Uint8Array(5))).toThrow(RangeError)

      const ev8c = decode0x8CRelationshipUpdate(
        Uint8Array.from([0x8c, ...u32(12), ...u32(34), ...u16(0x000d)]),
      )
      expect(ev8c).toMatchObject({
        type: 'Party',
        kind: 'relation',
        source: 0x8c,
        unitId: 12,
        otherId: 34,
        relation: 0x000d,
      })
      expect(() => decode0x8CRelationshipUpdate(new Uint8Array(10))).toThrow(RangeError)
    })
  })

  describe('S2C 0x81 AssignMerc / generic pet param assign (0x6FB5EBA0)', () => {
    it('preserves pkt[1] petType/kind, source: 0x81, and full u32 nameDword @0x10 across decode/encode', () => {
      expect(S2C_PACKET_SIZES[0x81]).toBe(20)
      const pkt = Uint8Array.from([
        0x81,
        0x03, // kind=3 (non-merc pet, e.g. golem)
        ...u16(291),
        ...u32(10), // ownerId
        ...u32(900), // petId
        ...u32(0x11223344), // seed -> pet+0x24
        ...u32(0xabcd0421), // full nameDword -> pet+0x28, nameId=0x0421
      ])
      const ev = decode0x81AssignMerc(pkt)
      expect(ev).toEqual({
        type: 'Merc',
        kind: 'assign',
        source: 0x81,
        petType: 3,
        ownerId: 10,
        mercId: 900,
        classId: 291,
        nameId: 0x0421,
        nameDword: 0xabcd0421,
        seed: 0x11223344,
        value: 0x11223344,
      })

      const encoded = encodeTypedServerEventToS2cPackets(ev)[0]!
      expect(Array.from(encoded)).toEqual(Array.from(pkt))
      expect(decode0x81AssignMerc(encoded)).toEqual(ev)
    })
  })

  describe('S2C 0x0B GameHandshake (0x6FB5D6E0)', () => {
    it('tags source: 0x0b, supports all valid unitTypes 0..5, and rejects out-of-range raw types & short packets', () => {
      expect(S2C_PACKET_SIZES[0x0b]).toBe(6)
      const evPlayer = decode0x0BGameHandshake(Uint8Array.from([0x0b, 0x00, ...u32(17)]))
      expect(evPlayer).toMatchObject({
        type: 'UnitAssign',
        source: 0x0b,
        isSelf: true,
        unit: { unitType: 0, id: 17 },
      })

      const evMon = decode0x0BGameHandshake(Uint8Array.from([0x0b, 0x01, ...u32(99)]))
      expect(evMon).toMatchObject({
        type: 'UnitAssign',
        source: 0x0b,
        unit: { unitType: 1, id: 99 },
      })

      const badType = decode0x0BGameHandshake(Uint8Array.from([0x0b, 0x06, ...u32(1)]))
      expect(badType.type).toBe('Opaque')
      expect(() => decode0x0BGameHandshake(new Uint8Array(5))).toThrow(RangeError)
    })
  })

  describe('S2C 0x5A EventMessages (0x6FB5D6B0 -> 0x6FB2DFB0)', () => {
    it('preserves binary non-ASCII u16LE name2Word @0x18 and clamps name1 at 15 bytes (pkt[0x17]=0)', () => {
      expect(S2C_PACKET_SIZES[0x5a]).toBe(40)
      const pkt = new Uint8Array(40)
      pkt[0] = 0x5a
      pkt[1] = 0x06 // Slain by
      pkt[2] = 0x04 // color
      // arg = 0x00000005
      pkt.set(u32(5), 3)
      pkt[7] = 0x01 // subType = monster
      // 16 non-NUL bytes in name1 slot -> 0x6fb2e024 forces pkt[0x17] = 0, yielding 15 chars.
      for (let i = 0; i < 16; i++) pkt[8 + i] = 'A'.charCodeAt(0) + i
      // Non-ASCII raw u16LE @0x18 = 0x01FE (would be corrupted by GBK/UTF-8 text decoding)
      pkt[0x18] = 0xfe
      pkt[0x19] = 0x01

      const ev = decode0x5AEventMessage(pkt)
      expect(ev.type).toBe('Chat')
      if (ev.type === 'Chat') {
        expect(ev.name1).toBe('ABCDEFGHIJKLMNO')
        expect(ev.name1?.length).toBe(15)
        expect(ev.name2Word).toBe(0x01fe)
        expect(ev.color).toBe(0x04)
        expect(ev.subType).toBe(1)
        expect(ev.arg).toBe(5)
      }

      // Encoder round-trips raw u16LE name2Word cleanly for event 0x06 subType 1.
      const reenc = encodeTypedServerEventToS2cPackets(ev)[0]!
      expect(reenc[0x18]).toBe(0xfe)
      expect(reenc[0x19]).toBe(0x01)
      expect(reenc[0x17]).toBe(0x00)
      expect(() => decode0x5AEventMessage(new Uint8Array(39))).toThrow(RangeError)
    })
  })

  describe('S2C 0xB3 SaveChunk polarity & framing (D2Client 0x6FB5CD70 / D2Net 0x6FBF6907)', () => {
    it('decodes pkt[2] !== 0 as isFirst=true and pkt[2] === 0 as isFirst=false, matching s2c-encoder', () => {
      const payload = Uint8Array.from([0x55, 0xaa, 0x55, 0xaa, 0x60, 0x00, 0x00, 0x00])
      const firstWire = Uint8Array.from([0xb3, payload.length, 0x01, ...u32(16), ...payload])
      const firstNonOneWire = Uint8Array.from([0xb3, payload.length, 0x7f, ...u32(16), ...payload])
      const contWire = Uint8Array.from([0xb3, payload.length, 0x00, ...u32(16), ...payload])

      expect(resolveS2cPacketSize(firstWire, 0)).toEqual({ status: 'ok', size: 15 })
      expect(resolveS2cPacketSize(new Uint8Array(7).fill(0xb3), 0)).toEqual({
        status: 'incomplete',
      })

      const evFirst = decode0xB3SaveChunk(firstWire)
      const evFirst7f = decode0xB3SaveChunk(firstNonOneWire)
      const evCont = decode0xB3SaveChunk(contWire)

      expect(evFirst).toEqual({
        type: 'SaveChunk',
        isFirst: true,
        totalSize: 16,
        chunk: payload,
      })
      expect(evFirst7f).toEqual({
        type: 'SaveChunk',
        isFirst: true,
        totalSize: 16,
        chunk: payload,
      })
      expect(evCont).toEqual({
        type: 'SaveChunk',
        isFirst: false,
        totalSize: 16,
        chunk: payload,
      })

      // Encoder emits pkt[2]=1 for isFirst=true and pkt[2]=0 for isFirst=false.
      const encFirst = encodeTypedServerEventToS2cPackets(evFirst as ServerEvent)[0]!
      const encCont = encodeTypedServerEventToS2cPackets(evCont as ServerEvent)[0]!
      expect(encFirst[2]).toBe(1)
      expect(encCont[2]).toBe(0)
      expect(Array.from(encFirst)).toEqual(Array.from(firstWire))
      expect(Array.from(encCont)).toEqual(Array.from(contWire))
      // D2Net.dll 0x6fbf6907 requires >= 8 bytes (header 7B + at least 1 payload byte).
      expect(() => decode0xB3SaveChunk(new Uint8Array(6))).toThrow(RangeError)
      expect(() =>
        decode0xB3SaveChunk(Uint8Array.from([0xb3, 0x00, 0x01, ...u32(0)])),
      ).toThrow(RangeError)
      expect(() =>
        decode0xB3SaveChunk(Uint8Array.from([0xb3, 0x00, 0x01, ...u32(0), 0x00])),
      ).toThrow(RangeError)
    })
  })
})
