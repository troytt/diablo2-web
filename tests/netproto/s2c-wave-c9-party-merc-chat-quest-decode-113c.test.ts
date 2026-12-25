/**
 * Client Wave C9 — L1 Wire Decode, Length Guards, Header Validation & Lossless Roundtrip Parity (v1.13c).
 *
 * Covers the final 16 P2-E opcodes (`#2138`, completing 65/65):
 * `0x26, 0x29, 0x57, 0x61, 0x63, 0x66, 0x7A, 0x7B, 0x8A, 0x8D, 0x8E, 0x9E, 0x9F, 0xA0, 0xA1, 0xA2`
 *
 * Ground truth: `D2Client.dll` (`0x6FB8DE60` dispatch table, `0x6FB5F9F0 -> 0x6FB2F780`, `0x6FB5C330`,
 * `0x6FB5D560 -> 0x6FAD0F20`, `0x6FB5F940 -> 0x6FB399A0`, `0x6FB5F8B0 -> 0x6FB5AA20`, `0x6FB5C040`,
 * `0x6FB5C720`, `0x6FB5C6D0`, `0x6FB5D820`, `0x6FB5DB30`, `0x6FB5D780`, `0x6FB5D130`, `0x6FB5EA40`),
 * `D2Common.dll` (`#10979 0x6FDB7D60`), and `D2Net.dll` (`0x6FBFAA98`).
 */
import { describe, expect, it } from 'vitest'
import { decode0x26ChatMessage } from '../../src/netproto/d2gs/s2c/chat.ts'
import {
  D2GS_S2C_REGISTRY,
  S2C_PACKET_SIZES,
  decode0x29GameQuestLog,
  decode0x57MonsterEnchant,
  decode0x61CanGoToAct,
  decode0x61PlayCutscene,
  decode0x63WaypointMenu,
  decode0x66Ignore6,
  decode0x66PartyMemberUpdate,
  decode0x7ASummonAction,
  decode0x7BAssignSkillHotkey,
  decode0x8ANpcWantsInteract,
  decode0x8DAssignPlayerToParty,
  decode0x8ECorpseAssign,
  decode0x9EMercAttrByte,
  decode0x9EMonsterStatByte,
  decode0x9FMercAttrWord,
  decode0x9FMonsterStatWord,
  decode0xA0MercAttrDword,
  decode0xA0MonsterStatDword,
  decode0xA1MercExpByte,
  decode0xA1MonsterStatAddByte,
  decode0xA2MercExpWord,
  decode0xA2MonsterStatAddWord,
  decodeD2gsS2cPacket,
  decodeRare113cS2cPacket,
  encode0x63WaypointMenu,
  encodeTypedServerEventToS2cPackets,
  type ServerEvent,
} from '../../src/netproto/index.ts'

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  const n = v >>> 0
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
}

function asciiZ(s: string): number[] {
  return [...Array.from(s, (c) => c.charCodeAt(0) & 0xff), 0]
}

function build0x26(
  chatType: number,
  locale: number,
  unitType: number,
  unitId: number,
  color: number,
  subType: number,
  nick: string,
  msg: string,
): Uint8Array {
  return Uint8Array.from([
    0x26,
    chatType & 0xff,
    locale & 0xff,
    unitType & 0xff,
    ...u32(unitId),
    color & 0xff,
    subType & 0xff,
    ...asciiZ(nick),
    ...asciiZ(msg),
  ])
}

function build0x63(unitId: number, header: number, mask14: Uint8Array): Uint8Array {
  const out = new Uint8Array(21)
  out[0] = 0x63
  out.set(u32(unitId), 1)
  out.set(u16(header), 5)
  out.set(mask14.subarray(0, 14), 7)
  return out
}

function assertLosslessRoundtrip(pkt: Uint8Array): ServerEvent {
  const ev = decodeD2gsS2cPacket(pkt)
  const re = encodeTypedServerEventToS2cPackets(ev)
  expect(re).toHaveLength(1)
  expect(Array.from(re[0]!)).toEqual(Array.from(pkt))
  return ev
}

describe('Wave C9 L1 — Final 16 P2-E party/merc/chat/quest S2C decode & roundtrip (v1.13c)', () => {
  describe('Registry names, handler VAs, and D2Net sizes', () => {
    it('matches D2Client.dll 0x6FB8DE60 and D2Net.dll for all 16 opcodes', () => {
      const expected: ReadonlyArray<readonly [number, string, string, number]> = [
        [0x26, 'ChatMessage', '0x6fb5f9f0', -1],
        [0x29, 'GameQuestLog', '0x6fb5c330', 97],
        [0x57, 'MonsterEnchant', '0x6fb5d560', 14],
        [0x61, 'PlayCutscene', '0x6fb5f940', 2],
        [0x63, 'WaypointMenu', '0x6fb5f8b0', 21],
        [0x66, 'Ignore6', '0x6fb5c040', 7],
        [0x7a, 'SummonAction', '0x6fb5c720', 13],
        [0x7b, 'AssignSkillHotkey', '0x6fb5c6d0', 8],
        [0x8a, 'NPCWantsInteract', '0x6fb5db30', 6],
        [0x8d, 'AssignPlayerToParty', '0x6fb5d780', 7],
        [0x8e, 'CorpseAssign', '0x6fb5d130', 10],
        [0x9e, 'MonsterStatByte', '0x6fb5ea40', 7],
        [0x9f, 'MonsterStatWord', '0x6fb5ea40', 8],
        [0xa0, 'MonsterStatDword', '0x6fb5ea40', 10],
        [0xa1, 'MonsterStatAddByte', '0x6fb5ea40', 7],
        [0xa2, 'MonsterStatAddWord', '0x6fb5ea40', 8],
      ]
      for (const [op, name, va, size] of expected) {
        expect(D2GS_S2C_REGISTRY[op]?.name, `0x${op.toString(16)} name`).toBe(name)
        expect(D2GS_S2C_REGISTRY[op]?.d2ClientHandlerVa, `0x${op.toString(16)} va`).toBe(va)
        expect(S2C_PACKET_SIZES[op], `0x${op.toString(16)} size`).toBe(size)
      }
      // Backward-compatible decoder aliases point to primary decoders
      expect(decode0x61CanGoToAct).toBe(decode0x61PlayCutscene)
      expect(decode0x66PartyMemberUpdate).toBe(decode0x66Ignore6)
      expect(decode0x9EMercAttrByte).toBe(decode0x9EMonsterStatByte)
      expect(decode0x9FMercAttrWord).toBe(decode0x9FMonsterStatWord)
      expect(decode0xA0MercAttrDword).toBe(decode0xA0MonsterStatDword)
      expect(decode0xA1MercExpByte).toBe(decode0xA1MonsterStatAddByte)
      expect(decode0xA2MercExpWord).toBe(decode0xA2MonsterStatAddWord)
    })
  })

  describe('S2C 0x26 ChatMessage (0x6FB5F9F0 -> 0x6FB2F780)', () => {
    it('classifies only {1,2,4,5,6,7} as handled kinds and marks unrecognized chatTypes as ignored with lossless roundtrip', () => {
      const handled: ReadonlyArray<readonly [number, string]> = [
        [0x01, 'say'],
        [0x02, 'whisper'],
        [0x04, 'system'],
        [0x05, 'overhead'],
        [0x06, 'whisper'],
        [0x07, 'say'],
      ]
      for (const [ct, kind] of handled) {
        const pkt = build0x26(ct, 0, 0, 42, 2, 1, 'Alice', 'hello')
        const ev = assertLosslessRoundtrip(pkt)
        expect(ev).toMatchObject({ type: 'Chat', kind, eventType: ct, unit: { unitType: 0, id: 42 }, from: 'Alice', text: 'hello' })
      }
      for (const badCt of [0x00, 0x03, 0x08, 0x09, 0x7f, 0xff]) {
        const pkt = build0x26(badCt, 1, 0, 7, 4, 0, 'Bob', 'ignored-msg')
        const ev = assertLosslessRoundtrip(pkt)
        expect(ev).toMatchObject({ type: 'Chat', kind: 'ignored', eventType: badCt, text: 'ignored-msg' })
      }
    })

    it('preserves valid unitId === 0 (0x6FB2F816) and preserves rawUnitType > 5 losslessly without assigning unit ref', () => {
      const zeroId = build0x26(0x05, 0, 0, 0, 0, 0, 'ZeroHero', 'hi')
      const evZero = assertLosslessRoundtrip(zeroId)
      expect(evZero).toMatchObject({ type: 'Chat', kind: 'overhead', unit: { unitType: 0, id: 0 } })

      const monsterZero = build0x26(0x05, 0, 1, 0, 3, 0, '', 'bark')
      const evMonZero = assertLosslessRoundtrip(monsterZero)
      expect(evMonZero).toMatchObject({ type: 'Chat', kind: 'overhead', unit: { unitType: 1, id: 0 } })

      const badType = build0x26(0x05, 0, 9, 0x1234, 0, 0, 'Ghost', 'nope')
      const evBad = assertLosslessRoundtrip(badType)
      expect(evBad).toMatchObject({ type: 'Chat', kind: 'overhead', unit: undefined, rawUnitType: 9, rawUnitId: 0x1234 })
    })

    it('enforces bounded C-string copy (15 nick / 255 msg) and steps by full source length', () => {
      const pkt = build0x26(0x01, 0, 0, 1, 0, 0, 'A'.repeat(25), 'B'.repeat(270))
      const ev = decode0x26ChatMessage(pkt, 'latin1') as Extract<ServerEvent, { type: 'Chat' }>
      expect(ev.from).toBe('A'.repeat(15))
      expect(ev.text).toBe('B'.repeat(255))
    })
  })

  describe('S2C 0x29 GameQuestLog (0x6FB5C330)', () => {
    it('enforces exact 97B length, decodes 48 u16LE words without normalizing, and roundtrips losslessly', () => {
      expect(() => decode0x29GameQuestLog(new Uint8Array(96))).toThrow(RangeError)
      expect(() => decode0x29GameQuestLog(new Uint8Array(98))).toThrow(RangeError)
      const pkt = new Uint8Array(97)
      pkt[0] = 0x29
      const dv = new DataView(pkt.buffer)
      for (let i = 0; i < 48; i++) dv.setUint16(1 + i * 2, (i * 0x1103 + 0x8001) & 0xffff, true)
      const ev = assertLosslessRoundtrip(pkt) as Extract<ServerEvent, { type: 'QuestState' }>
      expect(ev.type).toBe('QuestState')
      expect(ev.kind).toBe('log')
      expect(ev.source).toBe(0x29)
      expect(ev.quests.length).toBe(48)
      expect(ev.quests[0]).toBe(0x8001)
      expect(ev.quests[47]).toBe((47 * 0x1103 + 0x8001) & 0xffff)
    })
  })

  describe('S2C 0x57 MonsterEnchant (0x6FB5D560 -> 0x6FAD0F20)', () => {
    it('enforces 14B length, decodes exact 0x6FB5D560 offsets, and roundtrips unused @11 and rawChampion @12 losslessly', () => {
      expect(() => decode0x57MonsterEnchant(new Uint8Array(13))).toThrow(RangeError)
      expect(() => decode0x57MonsterEnchant(new Uint8Array(15))).toThrow(RangeError)

      const pkt = Uint8Array.from([0x57, ...u32(0x11223344), 1, ...u16(0x4321), 9, 17, 28, 0xab, ...u16(0x0007)])
      const ev = assertLosslessRoundtrip(pkt)
      expect(ev).toEqual({
        type: 'ProtocolSync',
        opcode: 0x57,
        byteLength: 14,
        monsterEnchant: {
          monsterId: 0x11223344,
          unitType: 1,
          nameSeed: 0x4321,
          bossMods: [9, 17, 28],
          champion: true,
          unusedByte11: 0xab,
          rawChampion: 7,
        },
      })
      // Canonical unusedByte11=0 and championFlag=0/1 omit optional preservation fields
      const canonical = Uint8Array.from([0x57, ...u32(50), 1, ...u16(10), 8, 0, 26, 0, ...u16(0)])
      const evCan = assertLosslessRoundtrip(canonical)
      expect(evCan).toEqual({
        type: 'ProtocolSync',
        opcode: 0x57,
        byteLength: 14,
        monsterEnchant: {
          monsterId: 50,
          unitType: 1,
          nameSeed: 10,
          bossMods: [8, 0, 26],
          champion: false,
        },
      })
    })
  })

  describe('S2C 0x61 PlayCutscene (0x6FB5F940 -> 0x6FB399A0)', () => {
    it('enforces 2B length, exposes cutsceneId alongside act, and roundtrips all indices 0..255', () => {
      expect(() => decode0x61PlayCutscene(new Uint8Array([0x61]))).toThrow(RangeError)
      expect(() => decode0x61PlayCutscene(new Uint8Array([0x61, 1, 2]))).toThrow(RangeError)
      for (const id of [0, 1, 2, 5, 7, 8, 255]) {
        const ev = assertLosslessRoundtrip(new Uint8Array([0x61, id]))
        expect(ev).toEqual({ type: 'CanGoToAct', act: id, cutsceneId: id })
      }
    })
  })

  describe('S2C 0x63 WaypointMenu (0x6FB5F8B0 -> D2Common.#10979 0x6FDB7D60)', () => {
    it('enforces 21B length and validates header 0x0102 / 0x0000 / 0x0101 / invalid with bit-0 OR and lossless roundtrip', () => {
      expect(() => decode0x63WaypointMenu(new Uint8Array(20))).toThrow(RangeError)
      expect(() => decode0x63WaypointMenu(new Uint8Array(22))).toThrow(RangeError)

      // 0x0102 with bit 0 clear and bits 2 & 38 set + trailing high byte preserved
      const mask = new Uint8Array(14)
      mask[0] = 0b0000_0100 // bit 2 only (bit 0 clear on wire)
      mask[4] = 0b0100_0000 // bit 38
      mask[13] = 0x5a // trailing unused byte
      const evKeep = assertLosslessRoundtrip(build0x63(900, 0x0102, mask)) as Extract<ServerEvent, { type: 'WaypointMenu' }>
      expect(evKeep.header).toBe(0x0102)
      expect(evKeep.headerValid).toBe(true)
      expect(evKeep.open).toEqual([0, 2, 38]) // bit 0 unconditionally ORed

      // 0x0000 & 0x0101 reset entire 16B mask then OR bit 0 (only [0] unlocked), yet roundtrip raw bytes losslessly
      for (const resetHdr of [0x0000, 0x0101]) {
        const evReset = assertLosslessRoundtrip(build0x63(901, resetHdr, mask)) as Extract<ServerEvent, { type: 'WaypointMenu' }>
        expect(evReset.header).toBe(resetHdr)
        expect(evReset.headerValid).toBe(true)
        expect(evReset.open).toEqual([0])
      }

      // Any other header: flagged headerValid=false without throwing, open=[], lossless roundtrip
      for (const badHdr of [0x0100, 0x0103, 0x0201, 0xffff]) {
        const evBad = assertLosslessRoundtrip(build0x63(902, badHdr, mask)) as Extract<ServerEvent, { type: 'WaypointMenu' }>
        expect(evBad.header).toBe(badHdr)
        expect(evBad.headerValid).toBe(false)
        expect(evBad.open).toEqual([])
      }

      // Helper encode0x63WaypointMenu still defaults to 0x0102 header
      const enc = encode0x63WaypointMenu({ unitId: 5, open: [0, 3] })
      expect(enc.byteLength).toBe(21)
      expect(enc[5]).toBe(0x02)
      expect(enc[6]).toBe(0x01)
      expect(enc[7]).toBe(0b0000_1001)
    })
  })

  describe('S2C 0x66 Ignore6 (0x6FB5C040 = bare ret) & 0x7F encoder migration', () => {
    it('decodes 0x66 as zero-side-effect ProtocolSync with exact 7B raw lossless roundtrip (no fabricated memberState)', () => {
      expect(() => decode0x66Ignore6(new Uint8Array(6))).toThrow(RangeError)
      expect(() => decode0x66Ignore6(new Uint8Array(8))).toThrow(RangeError)
      const pkt = new Uint8Array([0x66, 0xde, 0xad, 0xbe, 0xef, 0x34, 0x12])
      const ev = assertLosslessRoundtrip(pkt)
      expect(ev.type).toBe('ProtocolSync')
      if (ev.type === 'ProtocolSync') {
        expect(ev.opcode).toBe(0x66)
        expect(ev.byteLength).toBe(7)
        expect(Array.from(ev.raw!)).toEqual(Array.from(pkt))
      }
    })

    it('s2c-encoder emits S2C 0x7F (10B, D2Client 0x6FB5D820) — never dead 0x66 — for Party memberState without areaId', () => {
      const pktsPlayer = encodeTypedServerEventToS2cPackets({
        type: 'Party',
        kind: 'memberState',
        unitId: 42,
        lifePct: 77,
      })
      expect(pktsPlayer).toHaveLength(1)
      expect(pktsPlayer[0]![0]).toBe(0x7f)
      expect(pktsPlayer[0]!.byteLength).toBe(10)
      const decPlayer = decodeD2gsS2cPacket(pktsPlayer[0]!)
      expect(decPlayer).toMatchObject({
        type: 'Party',
        kind: 'memberState',
        source: 0x7f,
        isPlayer: true,
        unitId: 42,
        lifePct: 77,
        areaId: 0,
      })

      const pktsPet = encodeTypedServerEventToS2cPackets({
        type: 'Party',
        kind: 'memberState',
        isPlayer: false,
        unitId: 99,
        lifePct: 53,
      })
      expect(pktsPet[0]![0]).toBe(0x7f)
      expect(pktsPet[0]![1]).toBe(0)
      expect(decodeD2gsS2cPacket(pktsPet[0]!)).toMatchObject({
        type: 'Party',
        kind: 'memberState',
        source: 0x7f,
        isPlayer: false,
        unitId: 99,
        lifePct: 53,
        areaId: 0,
      })
    })
  })

  describe('S2C 0x7A SummonAction (0x6FB5C720) & S2C 0x7B AssignSkillHotkey (0x6FB5C6D0)', () => {
    it('0x7A enforces 13B, tags source=0x7a, and roundtrips add/remove for all petTypes incl. hireling 7', () => {
      expect(() => decode0x7ASummonAction(new Uint8Array(12))).toThrow(RangeError)
      const addMerc = Uint8Array.from([0x7a, 1, 7, ...u16(338), ...u32(2), ...u32(500)])
      expect(assertLosslessRoundtrip(addMerc)).toMatchObject({
        type: 'Merc',
        kind: 'assign',
        source: 0x7a,
        isSummonAction: true,
        summonAction: 1,
        petType: 7,
        classId: 338,
        ownerId: 2,
        mercId: 500,
      })
      const remMerc = Uint8Array.from([0x7a, 0, 0, ...u16(0), ...u32(0), ...u32(500)])
      expect(assertLosslessRoundtrip(remMerc)).toMatchObject({
        source: 0x7a,
        summonAction: 0,
        mercId: 500,
      })
    })

    it('0x7B enforces 8B, tags source=0x7b, and losslessly roundtrips non-canonical skill words', () => {
      expect(() => decode0x7BAssignSkillHotkey(new Uint8Array(7))).toThrow(RangeError)
      // Bits 12..14 set + left hand bit 15
      const nonCanon = Uint8Array.from([0x7b, 4, ...u16(0xf036), ...u32(0x11223344)])
      const ev = assertLosslessRoundtrip(nonCanon)
      expect(ev).toMatchObject({
        type: 'ActiveSkill',
        source: 0x7b,
        slot: 4,
        hand: 'left',
        skill: 0x36,
        itemId: 0x11223344,
        rawSkillWord: 0xf036,
      })
      // Unbound word 0x0200 (> 357) with right hand also roundtrips verbatim
      const unbound = Uint8Array.from([0x7b, 15, ...u16(0x0200), ...u32(0xffffffff)])
      expect(assertLosslessRoundtrip(unbound)).toMatchObject({
        slot: 15,
        hand: 'right',
        skill: -1,
        rawSkillWord: 0x0200,
      })
    })
  })

  describe('S2C 0x8A NPCWantsInteract (0x6FB5DB30 -> 0x6FAF7970)', () => {
    it('enforces 6B, validates unitType via wireUnitTypeId (rejects >5 to lossless Opaque), and removes duplicate misc.ts branch', () => {
      expect(() => decode0x8ANpcWantsInteract(new Uint8Array(5))).toThrow(RangeError)
      for (const ut of [0, 1, 2, 3, 4, 5]) {
        const pkt = Uint8Array.from([0x8a, ut, ...u32(ut === 1 ? 0 : 1234)])
        const ev = assertLosslessRoundtrip(pkt)
        expect(ev).toMatchObject({ type: 'Npc', kind: 'wantsInteract', unitType: ut, npcId: ut === 1 ? 0 : 1234 })
      }
      // Invalid unitType > 5 maps to lossless Opaque (never folded to 'object')
      const bad = Uint8Array.from([0x8a, 6, ...u32(77)])
      const evBad = assertLosslessRoundtrip(bad)
      expect(evBad.type).toBe('Opaque')

      // Duplicate case 0x8a removed from decodeRare113cS2cPacket (falls through to default ProtocolSync)
      const rareRes = decodeRare113cS2cPacket(Uint8Array.from([0x8a, 1, ...u32(77)]))
      expect(rareRes.type).toBe('ProtocolSync')
    })
  })

  describe('S2C 0x8D AssignPlayerToParty (0x6FB5D780) & S2C 0x8E CorpseAssign (0x6FB5D130)', () => {
    it('0x8D enforces 7B, preserves partyId=0 and 0xFFFF, and roundtrips losslessly', () => {
      expect(() => decode0x8DAssignPlayerToParty(new Uint8Array(6))).toThrow(RangeError)
      expect(assertLosslessRoundtrip(Uint8Array.from([0x8d, ...u32(0), ...u16(0)]))).toMatchObject({
        type: 'Party',
        kind: 'roster',
        source: 0x8d,
        unitId: 0,
        partyId: 0,
      })
      expect(assertLosslessRoundtrip(Uint8Array.from([0x8d, ...u32(9), ...u16(0xffff)]))).toMatchObject({
        source: 0x8d,
        unitId: 9,
        partyId: 0xffff,
      })
    })

    it('0x8E enforces 10B, tags source=0x8e distinct from 0x74, preserves corpseId=0, and roundtrips losslessly', () => {
      expect(() => decode0x8ECorpseAssign(new Uint8Array(9))).toThrow(RangeError)
      const pkt = Uint8Array.from([0x8e, 1, ...u32(5), ...u32(0)])
      expect(assertLosslessRoundtrip(pkt)).toEqual({
        type: 'CorpseAssign',
        source: 0x8e,
        assign: 1,
        ownerId: 5,
        corpseId: 0,
      })
    })
  })

  describe('S2C 0x9E..0xA2 MonsterStat* (0x6FB5EA40, jt 0x6FB5EAF4[0..4])', () => {
    it('enforces exact lengths, signed i32 for 0xA0 non-XP stats, unsigned u32 for stat 13, and lossless width-preserving roundtrips', () => {
      expect(() => decode0x9EMonsterStatByte(new Uint8Array(6))).toThrow(RangeError)
      expect(() => decode0x9FMonsterStatWord(new Uint8Array(7))).toThrow(RangeError)
      expect(() => decode0xA0MonsterStatDword(new Uint8Array(9))).toThrow(RangeError)
      expect(() => decode0xA1MonsterStatAddByte(new Uint8Array(6))).toThrow(RangeError)
      expect(() => decode0xA2MonsterStatAddWord(new Uint8Array(7))).toThrow(RangeError)

      // 0x9E u8 set
      expect(assertLosslessRoundtrip(Uint8Array.from([0x9e, 12, ...u32(77), 85]))).toEqual({
        type: 'Merc',
        kind: 'stat',
        source: 0x9e,
        mercId: 77,
        stat: 12,
        value: 85,
      })
      // 0x9F u16 set — even small value 5 stays 8B 0x9F on roundtrip!
      expect(assertLosslessRoundtrip(Uint8Array.from([0x9f, 31, ...u32(77), ...u16(5)]))).toEqual({
        type: 'Merc',
        kind: 'stat',
        source: 0x9f,
        mercId: 77,
        stat: 31,
        value: 5,
      })
      // 0xA0 negative i32 on fire resist (stat 39)
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa0, 39, ...u32(77), ...u32(-50)]))).toEqual({
        type: 'Merc',
        kind: 'stat',
        source: 0xa0,
        mercId: 77,
        stat: 39,
        value: -50,
      })
      // 0xA0 unsigned u32 > 2^31 on XP (stat 13)
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa0, 13, ...u32(77), ...u32(0xb0001234)]))).toEqual({
        type: 'Merc',
        kind: 'stat',
        source: 0xa0,
        mercId: 77,
        stat: 13,
        value: 0xb0001234,
      })
      // 0xA0 small value 5 stays 10B 0xA0
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa0, 0, ...u32(77), ...u32(5)]))).toMatchObject({
        source: 0xa0,
        value: 5,
      })
      // 0xA1 u8 add
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa1, 39, ...u32(77), 10]))).toEqual({
        type: 'Merc',
        kind: 'exp',
        source: 0xa1,
        mercId: 77,
        stat: 39,
        value: 10,
      })
      // 0xA2 u16 add — even small value 10 stays 8B 0xA2
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa2, 39, ...u32(77), ...u16(10)]))).toEqual({
        type: 'Merc',
        kind: 'exp',
        source: 0xa2,
        mercId: 77,
        stat: 39,
        value: 10,
      })
      expect(assertLosslessRoundtrip(Uint8Array.from([0xa2, 13, ...u32(77), ...u16(0x0d06)]))).toEqual({
        type: 'Merc',
        kind: 'exp',
        source: 0xa2,
        mercId: 77,
        stat: 13,
        value: 0x0d06,
      })
    })
  })
})
