/**
 * Client Wave C4 — L1 Decode, Bounds Guards, Encoder Round-Trip & Registry Parity (v1.13c).
 *
 * Covers the 9 P1 S2C opcodes across:
 * - #2129 `s2c-npc-interaction`: `0x27` NPCInfo, `0x28` QuestInfo, `0x58` OpenUiBox
 * - #2133 `s2c-trade-ui`: `0x77` ButtonActions, `0x78` TradePartnerInfo
 * - #2135 `s2c-world-quest-env`: `0x50` QuestItemState, `0x5D` QuestStatus, `0x60` TownPortalState, `0x82` PortalOwnership
 *
 * Ground truth: `D2Client.dll` dispatch table `0x6FB8DE60` and per-opcode handlers.
 */
import { describe, expect, it } from 'vitest'
import {
  D2GS_S2C_REGISTRY,
  decode0x27NpcInfo,
  decode0x28QuestInfo,
  decode0x50QuestItemState,
  decode0x58OpenUi,
  decode0x5DQuestStatus,
  decode0x60TownPortalState,
  decode0x77ButtonActions,
  decode0x78TradeAccepted,
  decode0x78TradePartnerInfo,
  decode0x79GoldInTrade,
  decode0x82PortalOwnership,
  decodeD2gsS2cPacket,
  encodeD2gsClientCommand,
  encodeTypedServerEventToS2cPackets,
  type ServerEvent,
} from '../../src/netproto/index.ts'

describe('Wave C4 — D2GS_S2C_REGISTRY alignment (v1.13c D2Client.dll 0x6FB8DE60)', () => {
  it('maps all 9 C4 opcodes with exact v1.13c handler VAs and renames 0x78 to TradePartnerInfo', () => {
    const expected: ReadonlyArray<readonly [number, string, string]> = [
      [0x27, 'NPCInfo', '0x6fb5d680'],
      [0x28, 'QuestInfo', '0x6fb5fa70'],
      [0x50, 'QuestItemState', '0x6fb5d4b0'],
      [0x58, 'OpenUiBox', '0x6fb5f980'],
      [0x5d, 'QuestStatus', '0x6fb5f8f0'],
      [0x60, 'TownPortalState', '0x6fb5d2f0'],
      [0x77, 'ButtonActions', '0x6fb5f930'],
      [0x78, 'TradePartnerInfo', '0x6fb5bfd0'],
      [0x82, 'PortalOwnership', '0x6fb5d160'],
    ]
    for (const [op, name, va] of expected) {
      const entry = D2GS_S2C_REGISTRY[op]
      expect(entry, `opcode 0x${op.toString(16)}`).toBeDefined()
      expect(entry?.name).toBe(name)
      expect(entry?.d2ClientHandlerVa).toBe(va)
    }
    expect(decode0x78TradeAccepted).toBe(decode0x78TradePartnerInfo)
  })
})

describe('Wave C4 — #2129 NPC interaction L1 decoders (0x27, 0x28, 0x58)', () => {
  function build0x27(
    unitType: number,
    unitId: number,
    count: number,
    slots: ReadonlyArray<readonly [number, number]>,
  ): Uint8Array {
    const pkt = new Uint8Array(40)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x27
    pkt[1] = unitType & 0xff
    dv.setUint32(2, unitId >>> 0, true)
    pkt[6] = count & 0xff
    for (let i = 0; i < Math.min(8, slots.length); i++) {
      const [menu, strId] = slots[i]!
      pkt[8 + i * 4] = menu & 0xff
      dv.setUint16(8 + i * 4 + 2, strId & 0xffff, true)
    }
    return pkt
  }

  it('0x27 enforces exact 40B length and preserves slot[0] for unitType=2 regardless of count or menu', () => {
    expect(() => decode0x27NpcInfo(new Uint8Array(39))).toThrow(RangeError)
    expect(() => decode0x27NpcInfo(new Uint8Array(41))).toThrow(RangeError)

    // Object (unitType=2), count=3, slot[0].menu=3 -> must NOT drop menu=3 when count!=1 (0x6fb2df47)
    const evBanner = decode0x27NpcInfo(build0x27(2, 0, 3, [[3, 127], [0, 999]]))
    expect(evBanner.type).toBe('Npc')
    if (evBanner.type === 'Npc') {
      expect(evBanner.unitType).toBe(2)
      expect(evBanner.messages).toEqual([{ menu: 3, stringId: 127, msgId: 127, menuIndex: 3 }])
      expect(evBanner.allMessages?.[0]).toEqual({ menu: 3, stringId: 127, msgId: 127, menuIndex: 3 })
    }

    // Object (unitType=2), count=0, slot[0].menu=5 -> must preserve slot[0] (0x6fb2df7f)
    const evScroll = decode0x27NpcInfo(build0x27(2, 0, 0, [[5, 396]]))
    expect(evScroll.type).toBe('Npc')
    if (evScroll.type === 'Npc') {
      expect(evScroll.messages).toEqual([{ menu: 5, stringId: 396, msgId: 396, menuIndex: 5 }])
    }

    // Monster (unitType=1) still enforces strict i < count to block uninitialized stack slots
    const evMon = decode0x27NpcInfo(build0x27(1, 5, 1, [[0, 64], [0, 512]]))
    expect(evMon.type).toBe('Npc')
    if (evMon.type === 'Npc') {
      expect(evMon.messages).toEqual([{ menu: 0, stringId: 64, msgId: 64, menuIndex: 0 }])
    }

    // Other unitType (0 or 3) produces empty messages (0x6fb2df92 frees gpNpcMessageList)
    const evOther = decode0x27NpcInfo(build0x27(3, 9, 2, [[0, 64], [1, 65]]))
    expect(evOther.type).toBe('Npc')
    if (evOther.type === 'Npc') {
      expect(evOther.unitType).toBe(3)
      expect(evOther.messages).toEqual([])
    }
  })

  it('0x28 enforces exact 103B length, preserves timer (pkt[6]), round-trips, and C2S 0x30 encodes arbitrary u8 actionType', () => {
    expect(() => decode0x28QuestInfo(new Uint8Array(102))).toThrow(RangeError)
    expect(() => decode0x28QuestInfo(new Uint8Array(104))).toThrow(RangeError)

    const pkt = new Uint8Array(103)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x28
    pkt[1] = 9 // updateType > 6
    dv.setUint32(2, 0x11223344, true)
    pkt[6] = 0xab // timer / nActionType
    dv.setUint16(7 + 2, 0x2001, true) // quest word 1

    const ev = decode0x28QuestInfo(pkt)
    expect(ev.type).toBe('QuestState')
    if (ev.type === 'QuestState') {
      expect(ev.source).toBe(0x28)
      expect(ev.updateType).toBe(9)
      expect(ev.unitId).toBe(0x11223344)
      expect(ev.timer).toBe(0xab)
      expect(ev.quests[1]).toBe(0x2001)
    }
    const reencoded = encodeTypedServerEventToS2cPackets(ev)
    expect(reencoded).toHaveLength(1)
    expect(reencoded[0]).toEqual(pkt)

    // C2S 0x30 emitted on 0x28 miss forwards raw u32(pkt[6]), even when > 5 (D2Client 0x6fafb923)
    const cancelPkts = encodeD2gsClientCommand({
      type: 'NpcCancel',
      target: { unitType: 0xab as 0, id: 0x11223344 },
      npcId: 0x11223344,
    })
    expect(cancelPkts).toHaveLength(1)
    expect(Array.from(cancelPkts[0]!)).toEqual([0x30, 0xab, 0x00, 0x00, 0x00, 0x44, 0x33, 0x22, 0x11])
  })

  it('0x58 enforces exact 7B length, accepts {0,1,4,5,6,7}, rejects fatal {2,3,>7}, and round-trips', () => {
    expect(() => decode0x58OpenUi(new Uint8Array(6))).toThrow(RangeError)
    expect(() => decode0x58OpenUi(new Uint8Array(8))).toThrow(RangeError)
    for (const bad of [2, 3, 8, 0xff]) {
      expect(() => decode0x58OpenUi(new Uint8Array([0x58, 1, 0, 0, 0, bad, 0]))).toThrow(RangeError)
    }
    for (const ok of [0, 1, 4, 5, 6, 7]) {
      const wire = new Uint8Array([0x58, 0x2a, 0x00, 0x00, 0x00, ok, 0x01])
      const ev = decode0x58OpenUi(wire)
      expect(ev).toEqual({ type: 'OpenUi', unitId: 42, uiId: ok, extra: 1 })
      expect(encodeTypedServerEventToS2cPackets(ev)[0]).toEqual(wire)
    }
  })
})

describe('Wave C4 — #2133 Trade UI L1 decoders & sentinel isolation (0x77, 0x78)', () => {
  it('0x77 enforces 2B length, tags source=0x77, and keeps wire [0x77, 0x78] distinct from 0x78 across decode+encode', () => {
    expect(() => decode0x77ButtonActions(new Uint8Array(1))).toThrow(RangeError)
    expect(() => decode0x77ButtonActions(new Uint8Array(3))).toThrow(RangeError)

    const ev77 = decodeD2gsS2cPacket(new Uint8Array([0x77, 0x78]))
    expect(ev77).toEqual({ type: 'Trade', source: 0x77, action: 0x78 })
    const reencoded = encodeTypedServerEventToS2cPackets(ev77)
    expect(reencoded).toHaveLength(1)
    expect(Array.from(reencoded[0]!)).toEqual([0x77, 0x78])
  })

  it('0x78 enforces 21B length, tags source=0x78, forces NUL at byte 15 (max 15 chars, 0x6fb5c026), and round-trips', () => {
    expect(() => decode0x78TradePartnerInfo(new Uint8Array(20))).toThrow(RangeError)
    expect(() => decode0x78TradePartnerInfo(new Uint8Array(22))).toThrow(RangeError)

    // 16 non-NUL ASCII chars in bytes 1..16 -> must truncate to 15 chars
    const pkt = new Uint8Array(21)
    pkt[0] = 0x78
    const sixteen = 'ABCDEFGHIJKLMNOP'
    for (let i = 0; i < 16; i++) pkt[1 + i] = sixteen.charCodeAt(i)
    new DataView(pkt.buffer).setUint32(17, 0x0badf00d, true)

    const ev = decodeD2gsS2cPacket(pkt)
    expect(ev).toEqual({
      type: 'Trade',
      source: 0x78,
      action: 0x78,
      partnerName: 'ABCDEFGHIJKLMNO',
      partnerId: 0x0badf00d,
    })

    const encoded = encodeTypedServerEventToS2cPackets(ev)
    expect(encoded).toHaveLength(1)
    expect(encoded[0]!.byteLength).toBe(21)
    expect(encoded[0]![16]).toBe(0) // NUL at 16th byte of name field
    expect(decodeD2gsS2cPacket(encoded[0]!)).toEqual(ev)

    // 0x79 also tagged with source=0x79 and bounds-checked to 6B
    expect(() => decode0x79GoldInTrade(new Uint8Array(5))).toThrow(RangeError)
    expect(decode0x79GoldInTrade(new Uint8Array([0x79, 0x01, 0x88, 0x13, 0x00, 0x00]))).toEqual({
      type: 'Trade',
      source: 0x79,
      action: 0x7901,
      gold: 5000,
    })
  })
})

describe('Wave C4 — #2135 World/Quest/Portal L1 decoders & round-trip (0x50, 0x5D, 0x60, 0x82)', () => {
  it('0x50 enforces exact 15B length and decodes all 7 u16 words (type + 6 payload words)', () => {
    expect(() => decode0x50QuestItemState(new Uint8Array(14))).toThrow(RangeError)
    expect(() => decode0x50QuestItemState(new Uint8Array(16))).toThrow(RangeError)

    const pkt = new Uint8Array(15)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x50
    const words = [4, 2, 4, 0, 3, 1, 0x7788]
    for (let i = 0; i < 7; i++) dv.setUint16(1 + i * 2, words[i]!, true)
    const ev = decode0x50QuestItemState(pkt)
    expect(ev.type).toBe('QuestState')
    if (ev.type === 'QuestState') {
      expect(ev.source).toBe(0x50)
      expect(Array.from(ev.quests)).toEqual(words)
    }
    expect(encodeTypedServerEventToS2cPackets(ev)[0]).toEqual(pkt)
  })

  it('0x5D enforces exact 6B length, decodes signed i16 extra, and round-trips', () => {
    expect(() => decode0x5DQuestStatus(new Uint8Array(5))).toThrow(RangeError)
    expect(() => decode0x5DQuestStatus(new Uint8Array(7))).toThrow(RangeError)

    const pkt = new Uint8Array([0x5d, 0x21, 0x10, 0x00, 0xfe, 0xff]) // extra = -2
    const ev = decode0x5DQuestStatus(pkt)
    expect(ev.type).toBe('QuestState')
    if (ev.type === 'QuestState') {
      expect(ev.questStatus).toEqual({
        questId: 0x21,
        alertFlags: 0x10,
        filterStatus: 0x00,
        extra: -2,
      })
    }
    expect(encodeTypedServerEventToS2cPackets(ev)[0]).toEqual(pkt)
  })

  it('0x60 enforces exact 7B length, tags source=0x60, and encodes strictly as a single 0x60 packet', () => {
    expect(() => decode0x60TownPortalState(new Uint8Array(6))).toThrow(RangeError)
    expect(() => decode0x60TownPortalState(new Uint8Array(8))).toThrow(RangeError)

    const pkt = new Uint8Array([0x60, 0x03, 0x28, 0x59, 0x02, 0x00, 0x00]) // flags=3, area=40, localId=601
    const ev = decode0x60TownPortalState(pkt)
    expect(ev).toEqual({
      type: 'Portal',
      source: 0x60,
      portalId: 601,
      localId: 601,
      areaId: 40,
      flags: 3,
    })
    const encoded = encodeTypedServerEventToS2cPackets(ev)
    expect(encoded).toHaveLength(1)
    expect(encoded[0]).toEqual(pkt)
  })

  it('0x82 enforces exact 29B length, omits fake areaId, clamps ownerName to 15B+NUL, and encodes strictly as 0x82', () => {
    expect(() => decode0x82PortalOwnership(new Uint8Array(28))).toThrow(RangeError)
    expect(() => decode0x82PortalOwnership(new Uint8Array(30))).toThrow(RangeError)

    const pkt = new Uint8Array(29)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x82
    dv.setUint32(1, 0x00000007, true)
    const sixteen = 'PortalOwnerNameX'
    for (let i = 0; i < 16; i++) pkt[5 + i] = sixteen.charCodeAt(i)
    dv.setUint32(21, 601, true)
    dv.setUint32(25, 0xffffffff, true)

    const ev = decode0x82PortalOwnership(pkt) as Extract<ServerEvent, { type: 'Portal' }>
    expect(ev).toEqual({
      type: 'Portal',
      source: 0x82,
      portalId: 601,
      ownerId: 7,
      ownerName: 'PortalOwnerName',
      localId: 601,
      remoteId: 0xffffffff,
    })
    expect('areaId' in ev).toBe(false)

    const encoded = encodeTypedServerEventToS2cPackets(ev)
    expect(encoded).toHaveLength(1)
    expect(encoded[0]!.byteLength).toBe(29)
    expect(encoded[0]![20]).toBe(0) // NUL enforced at byte 15 of name
    expect(decode0x82PortalOwnership(encoded[0]!)).toEqual(ev)
  })
})
