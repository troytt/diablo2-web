/**
 * Client Wave C5 — L1 Decode, Length Guards, Framing, Session Handshake & 0xB4 Mapping Parity (v1.13c).
 *
 * Covers all 13 P2-A opcodes (`#2138`):
 * `0x00, 0x01, 0x02, 0x04, 0x05, 0x5B, 0x5C, 0x5F, 0x73, 0x90, 0x92, 0xAF, 0xB4`
 *
 * Ground truth: `D2Client.dll` (`0x6FB8DE60` dispatch table, `0x6FB5D450` sys dispatch,
 * `0x6FB5CBF0` / `0x6FB5CD08` / `0x6FBA4790` `0xB4` error table) and `D2Net.dll` (`0x6FBF6750`).
 */
import { describe, expect, it } from 'vitest'
import {
  D2CLIENT_ERROR_STRING_IDS_0x6FBA4790,
  D2GS_S2C_REGISTRY,
  D2gsAdapter,
  D2gsSession,
  createMemoryStreamPair,
  decode0x00GameLoading,
  decode0x01GameFlags,
  decode0x02GameLogonSuccess,
  decode0x04LoadDone,
  decode0x05UnloadDone,
  decode0x5BPlayerInGame,
  decode0x5CPlayerLeftGame,
  decode0x5FPortalFlags,
  decode0x73CreateMissile,
  decode0x90PartyMemberPos,
  decode0x92RemoveObjectTrade,
  decode0x92RemoveUnitItems,
  decode0xAFCompressionInfo,
  decode0xB4TimeoutReason,
  decodeD2gsS2cPacket,
  defaultD2gsHuffmanCodec,
  encodeTypedServerEventToS2cPackets,
  formatD2gsCantEnterError113c,
  mapD2gs0xB4ReasonToErrorCode113c,
  resolveD2ClientErrorCode113c,
  resolveD2gs0xB4ErrorInfo113c,
  resolveS2cPacketSize,
  wrapD2gsCompressedBlock,
} from '../../src/netproto/index.ts'
import { resolveS2cPacketSize as resolveS2cPacketSizeTable } from '../../src/netproto/d2gs/tables/s2c-sizes.ts'
import { FakeClock } from '../../src/netproto/core/clock.ts'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'

function s2cCompressed(bytes: readonly number[]): Uint8Array {
  return wrapD2gsCompressedBlock(defaultD2gsHuffmanCodec.compress(new Uint8Array(bytes)))
}

describe('Wave C5 — D2GS_S2C_REGISTRY alignment (v1.13c D2Client.dll 0x6FB8DE60 / 0x6FB5D450)', () => {
  it('registers all 13 P2-A opcodes with exact v1.13c handler VAs and authentic names', () => {
    const expected: ReadonlyArray<readonly [number, string, string]> = [
      [0x00, 'GameLoading', '0x6fb5c520'],
      [0x01, 'GameFlags', '0x6fb5fa90'],
      [0x02, 'GameLogonSuccess', '0x6fb5c4f0'],
      [0x04, 'LoadDone', '0x6fb5dfe0'],
      [0x05, 'UnloadDone', '0x6fb5cb70'],
      [0x5b, 'PlayerInGame', '0x6fb5d8f0'],
      [0x5c, 'PlayerLeftGame', '0x6fb5d8e0'],
      [0x5f, 'PortalFlags', '0x6fb5c050'],
      [0x73, 'CreateMissile', '0x6fb5eee0'],
      [0x90, 'PartyMemberMapPos', '0x6fb5d220'],
      [0x92, 'RemoveUnitItems', '0x6fb5e230'],
      [0xaf, 'CompressionInfo', '0x6fb5d450'],
      [0xb4, 'TimeoutReason', '0x6fb5cbf0'],
    ]
    for (const [op, name, va] of expected) {
      const entry = D2GS_S2C_REGISTRY[op]
      expect(entry, `opcode 0x${op.toString(16)}`).toBeDefined()
      expect(entry?.name).toBe(name)
      expect(entry?.d2ClientHandlerVa).toBe(va)
    }
    expect(decode0x92RemoveObjectTrade).toBe(decode0x92RemoveUnitItems)
  })
})

describe('Wave C5 — Lifecycle & compression L1 separation (0x00, 0x01, 0x02, 0x04, 0x05, 0xAF)', () => {
  it('separates 0x00 GameLoading, 0x02 GameLogonSuccess, and 0xAF CompressionInfo with strict length guards', () => {
    expect(decode0x00GameLoading(new Uint8Array([0x00]))).toEqual({ type: 'GameLoading' })
    expect(() => decode0x00GameLoading(new Uint8Array([]))).toThrow(RangeError)
    expect(() => decode0x00GameLoading(new Uint8Array([0x00, 0x01]))).toThrow(RangeError)

    const ev02 = decode0x02GameLogonSuccess(new Uint8Array([0x02]))
    expect(ev02).toEqual({ type: 'GameLogonSuccess' })
    expect(decodeD2gsS2cPacket(new Uint8Array([0x02]))).toEqual({ type: 'GameLogonSuccess' })
    expect(() => decode0x02GameLogonSuccess(new Uint8Array([]))).toThrow(RangeError)
    expect(() => decode0x02GameLogonSuccess(new Uint8Array([0x02, 0x00]))).toThrow(RangeError)
    expect(encodeTypedServerEventToS2cPackets(ev02)).toEqual([new Uint8Array([0x02])])

    expect(decode0x04LoadDone(new Uint8Array([0x04]))).toEqual({ type: 'LoadComplete' })
    expect(() => decode0x04LoadDone(new Uint8Array([0x04, 0x00]))).toThrow(RangeError)

    expect(decode0x05UnloadDone(new Uint8Array([0x05]))).toEqual({ type: 'UnloadComplete' })
    expect(() => decode0x05UnloadDone(new Uint8Array([0x05, 0x00]))).toThrow(RangeError)
  })

  it('0x01 GameFlags preserves raw 32-bit arenaFlags and rejects invalid difficulty > 2', () => {
    const pkt = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x30, 0x00, 0x01, 0x01])
    expect(decode0x01GameFlags(pkt)).toEqual({
      type: 'GameFlags',
      difficulty: 2,
      hardcore: true,
      expansion: true,
      ladder: true,
      arenaFlags: 0x00300804,
    })
    expect(() => decode0x01GameFlags(new Uint8Array([0x01, 0x03, 0, 0, 0, 0, 1, 0]))).toThrow(RangeError)
  })

  it('0xAF CompressionInfo matches D2Net 0x6FBF68DB variable length formula and preserves compressionMode + payload', () => {
    expect(resolveS2cPacketSizeTable(new Uint8Array([0xaf]))).toEqual({ status: 'incomplete' })
    expect(resolveS2cPacketSizeTable(new Uint8Array([0xaf, 0x00]))).toEqual({ status: 'ok', size: 2 })
    expect(resolveS2cPacketSizeTable(new Uint8Array([0xaf, 0x01]))).toEqual({ status: 'ok', size: 2 })
    expect(resolveS2cPacketSizeTable(new Uint8Array([0xaf, 0x04, 0x11, 0x22, 0x33]))).toEqual({
      status: 'ok',
      size: 5,
    })
    expect(resolveS2cPacketSizeTable(new Uint8Array([0xaf, 0x04, 0x11, 0x22]))).toEqual({
      status: 'incomplete',
    })
    expect(resolveS2cPacketSize(new Uint8Array([0xaf]))).toBeNull()
    expect(resolveS2cPacketSize(new Uint8Array([0xaf, 0x00]))).toBe(2)
    expect(resolveS2cPacketSize(new Uint8Array([0xaf, 0x04, 0x11, 0x22, 0x33]))).toBe(5)

    const ev0 = decode0xAFCompressionInfo(new Uint8Array([0xaf, 0x00]))
    expect(ev0).toEqual({ type: 'CompressionInfo', compressionMode: 0 })
    const ev1 = decodeD2gsS2cPacket(new Uint8Array([0xaf, 0x01]))
    expect(ev1).toEqual({ type: 'CompressionInfo', compressionMode: 1 })
    const evVar = decodeD2gsS2cPacket(new Uint8Array([0xaf, 0x04, 0xaa, 0xbb, 0xcc]))
    expect(evVar).toEqual({
      type: 'CompressionInfo',
      compressionMode: 4,
      payload: new Uint8Array([0xaa, 0xbb, 0xcc]),
    })

    expect(() => decode0xAFCompressionInfo(new Uint8Array([0xaf]))).toThrow(RangeError)
    expect(() => decode0xAFCompressionInfo(new Uint8Array([0xaf, 0x01, 0x00]))).toThrow(RangeError)
    expect(() => decode0xAFCompressionInfo(new Uint8Array([0xaf, 0x04, 0xaa]))).toThrow(RangeError)

    expect(encodeTypedServerEventToS2cPackets(ev0)).toEqual([new Uint8Array([0xaf, 0x00])])
    expect(encodeTypedServerEventToS2cPackets(ev1)).toEqual([new Uint8Array([0xaf, 0x01])])
    expect(encodeTypedServerEventToS2cPackets(evVar)).toEqual([
      new Uint8Array([0xaf, 0x04, 0xaa, 0xbb, 0xcc]),
    ])
  })

  it('D2gsAdapter forwards S2C 0xAF CompressionInfo from D2gsSession instead of dropping it (0x6FB5D46A)', () => {
    const clock = new FakeClock(1_000)
    const [client, server] = createMemoryStreamPair()
    const session = new D2gsSession({
      stream: client,
      logon: { gameHash: 0x1, gameToken: 0x1, charClass: 1, charName: 'SorcTest' },
      clock,
    })
    const adapter = new D2gsAdapter({
      session,
      tables: getCanonicalItemDataTables(),
      clock,
    })
    const events: unknown[] = []
    adapter.onEvent((ev) => events.push(ev))

    server.write(new Uint8Array([0xaf, 0x01]))
    expect(events).toEqual([{ type: 'CompressionInfo', compressionMode: 1 }])

    session.leaveAndClose()
  })

  it('D2gsSession unconditionally replies C2S 0x6B and increments counter on every S2C 0x02 (0x6FB5C4F0)', () => {
    const clock = new FakeClock(1_000)
    const [client, server] = createMemoryStreamPair()
    const sentC2sOpcodes: number[] = []
    server.onData((data) => {
      if (data.length > 0) sentC2sOpcodes.push(data[0]!)
    })

    const session = new D2gsSession({
      stream: client,
      logon: {
        gameHash: 0x11223344,
        gameToken: 0x0042,
        charClass: 1,
        charName: 'SorcTest',
      },
      clock,
    })
    const states: string[] = []
    session.onState((s) => states.push(s))

    // Uncompressed [0xAF, 0x01] greeting -> triggers C2S 0x68 GameLogon
    server.write(new Uint8Array([0xaf, 0x01]))
    expect(sentC2sOpcodes).toEqual([0x68])
    expect(session.gameLogonSuccessCount).toBe(0)

    // First S2C 0x02 -> sends C2S 0x6B + 0x6D initial ping, count = 1, transitions to entering
    server.write(s2cCompressed([0x02]))
    expect(session.gameLogonSuccessCount).toBe(1)
    expect(sentC2sOpcodes.filter((op) => op === 0x6b)).toHaveLength(1)
    expect(states.filter((s) => s === 'entering')).toHaveLength(1)

    // Second S2C 0x02 -> unconditionally sends C2S 0x6B again and increments counter (no duplicate 'entering' state)
    server.write(s2cCompressed([0x02]))
    expect(session.gameLogonSuccessCount).toBe(2)
    expect(sentC2sOpcodes.filter((op) => op === 0x6b)).toHaveLength(2)
    expect(states.filter((s) => s === 'entering')).toHaveLength(1)

    session.leaveAndClose()
  })
})

describe('Wave C5 — Roster, portal, missile & unit-item decoders (0x5B, 0x5C, 0x5F, 0x73, 0x90, 0x92)', () => {
  it('0x5B PlayerInGame enforces min 34B and forwards ctx.encoding for charName, nameSuffix, and nameSuffix2', () => {
    expect(() => decode0x5BPlayerInGame(new Uint8Array(33))).toThrow(RangeError)

    // Build 0x5B with UTF-8 multi-byte trailing strings (suffix1 = "隊伍", suffix2 = "稱號")
    const enc = new TextEncoder()
    const suffix1 = enc.encode('隊伍')
    const suffix2 = enc.encode('稱號')
    const totalLen = 0x22 + suffix1.length + 1 + suffix2.length + 1
    const pkt = new Uint8Array(totalLen)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x5b
    dv.setUint16(1, totalLen, true)
    dv.setUint32(3, 42, true)
    pkt[7] = 1 // Sorceress
    const nameBytes = enc.encode('Hero')
    pkt.set(nameBytes, 8)
    dv.setUint16(0x18, 88, true) // level
    dv.setUint16(0x1a, 0, true) // partyId = 0 (valid party ID, NOT NO_PARTY)
    dv.setUint16(0x1e, 0, true) // relation
    dv.setUint16(0x20, 0x1234, true) // rosterWord44
    pkt.set(suffix1, 0x22)
    pkt[0x22 + suffix1.length] = 0
    pkt.set(suffix2, 0x22 + suffix1.length + 1)
    pkt[totalLen - 1] = 0

    const ev = decodeD2gsS2cPacket(pkt, {
      tables: getCanonicalItemDataTables(),
      encoding: 'utf-8',
    })
    expect(ev.type).toBe('Party')
    if (ev.type === 'Party') {
      expect(ev.source).toBe(0x5b)
      expect(ev.unitId).toBe(42)
      expect(ev.charName).toBe('Hero')
      expect(ev.partyId).toBe(0)
      expect(ev.nameSuffix).toBe('隊伍')
      expect(ev.nameSuffix2).toBe('稱號')
      expect(ev.displayName).toBe('Hero {隊伍}')
      expect(ev.rosterWord44).toBe(0x1234)
    }
  })

  it('0x5C, 0x5F, 0x90, and 0x92 enforce exact wire lengths and signedness', () => {
    expect(() => decode0x5CPlayerLeftGame(new Uint8Array(4))).toThrow(RangeError)
    expect(() => decode0x5CPlayerLeftGame(new Uint8Array(6))).toThrow(RangeError)

    // 0x5F PortalFlags (5B)
    expect(() => decode0x5FPortalFlags(new Uint8Array(4))).toThrow(RangeError)
    expect(() => decode0x5FPortalFlags(new Uint8Array(6))).toThrow(RangeError)
    const ev5f = decodeD2gsS2cPacket(new Uint8Array([0x5f, 0x05, 0x00, 0x01, 0x00]))
    expect(ev5f).toEqual({
      type: 'ProtocolSync',
      opcode: 0x5f,
      byteLength: 5,
      portalFlags: 0x00010005,
      playerData2C: 0x00010005,
    })
    expect(encodeTypedServerEventToS2cPackets(ev5f)).toEqual([
      new Uint8Array([0x5f, 0x05, 0x00, 0x01, 0x00]),
    ])

    // 0x90 PartyMemberPos (13B, signed i32LE coords)
    expect(() => decode0x90PartyMemberPos(new Uint8Array(12))).toThrow(RangeError)
    expect(() => decode0x90PartyMemberPos(new Uint8Array(14))).toThrow(RangeError)
    const pkt90 = new Uint8Array(13)
    const dv90 = new DataView(pkt90.buffer)
    pkt90[0] = 0x90
    dv90.setUint32(1, 77, true)
    dv90.setInt32(5, -120, true)
    dv90.setInt32(9, -345, true)
    const ev90 = decodeD2gsS2cPacket(pkt90)
    expect(ev90).toEqual({
      type: 'Party',
      kind: 'memberPos',
      source: 0x90,
      unitId: 77,
      playerId: 77,
      at: { x: -120, y: -345 },
    })
    expect(encodeTypedServerEventToS2cPackets(ev90)).toEqual([pkt90])

    // 0x92 RemoveUnitItems (6B)
    expect(() => decode0x92RemoveUnitItems(new Uint8Array(5))).toThrow(RangeError)
    expect(() => decode0x92RemoveUnitItems(new Uint8Array(7))).toThrow(RangeError)
    const ev92 = decodeD2gsS2cPacket(new Uint8Array([0x92, 0x01, 0x34, 0x12, 0x00, 0x00]))
    expect(ev92).toEqual({
      type: 'ProtocolSync',
      opcode: 0x92,
      byteLength: 6,
      unit: { rawUnitType: 1, id: 0x1234 },
    })
  })

  it('0x73 CreateMissile reads signed i32LE coords, tracks hasTarget, and preserves rawOwnerType > 5', () => {
    expect(() => decode0x73CreateMissile(new Uint8Array(31))).toThrow(RangeError)
    expect(() => decode0x73CreateMissile(new Uint8Array(33))).toThrow(RangeError)

    // Case 1: signed negative coords + invalid rawOwnerType = 9 + untargeted (targetY === 0)
    const pkt = new Uint8Array(32)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x73
    dv.setUint32(1, 0xdeadbeef, true)
    dv.setUint16(5, 62, true)
    dv.setInt32(7, -50, true)
    dv.setInt32(11, -75, true)
    dv.setInt32(15, 200, true)
    dv.setInt32(19, 0, true) // targetY == 0 -> untargeted (0x40000001)
    dv.setUint16(23, 12, true)
    pkt[25] = 9 // rawOwnerType > 5
    dv.setUint32(26, 555, true)
    pkt[30] = 4
    pkt[31] = 1

    const ev = decode0x73CreateMissile(pkt)
    expect(ev).toEqual({
      type: 'CreateMissile',
      missileClassId: 62,
      at: { x: -50, y: -75 },
      target: { x: -50, y: -75 },
      hasTarget: false,
      level: 4,
      rawOwnerType: 9,
      ownerId: 555,
      unk: 0xdeadbeef,
      remainingFrames: 12,
      pierceIdx: 1,
    })
    // Round-trip re-encodes signed coords, zero target when untargeted, and rawOwnerType = 9
    const reencoded = encodeTypedServerEventToS2cPackets(ev)[0]!
    const redecoded = decode0x73CreateMissile(reencoded)
    expect(redecoded).toEqual(ev)
  })
})

describe('Wave C5 — S2C 0xB4 TimeoutReason / CantEnter full v1.13c mapping (0x6FB5CBF0 / 0x6FB5CD08 / 0x6FBA4790)', () => {
  it('enforces exact 5B wire length', () => {
    expect(() => decode0xB4TimeoutReason(new Uint8Array(4))).toThrow(RangeError)
    expect(() => decode0xB4TimeoutReason(new Uint8Array(6))).toThrow(RangeError)
    expect(decode0xB4TimeoutReason(new Uint8Array([0xb4, 0x0f, 0x00, 0x00, 0x00]))).toEqual({
      type: 'GameLogout',
      reason: 0x0f,
    })
  })

  it('matches all 26 entries of D2Client.dll jump table 0x6FB5CD08 plus default error 9', () => {
    expect(D2CLIENT_ERROR_STRING_IDS_0x6FBA4790).toHaveLength(29)

    const expectedMap: ReadonlyArray<readonly [number, number]> = [
      [0, 9],
      [1, 0],
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 4],
      [6, 5],
      [7, 10],
      [8, 11],
      [9, 12],
      [10, 13],
      [11, 14],
      [12, 15],
      [13, 16],
      [14, 17],
      [15, 18],
      [16, 19],
      [17, 20],
      [18, 21],
      [19, 22],
      [20, 23],
      [21, 24],
      [22, 9],
      [23, 25],
      [24, 26],
      [25, 27],
      [26, 28],
      [27, 9],
      [0xff, 9],
    ]
    for (const [reason, expectedErr] of expectedMap) {
      expect(mapD2gs0xB4ReasonToErrorCode113c(reason), `reason=${reason}`).toBe(expectedErr)
      const info = resolveD2gs0xB4ErrorInfo113c(reason, { expansion: true })
      expect(info.errorCode).toBe(expectedErr)
      expect(info.messageEn.length).toBeGreaterThan(0)
      expect(info.messageZh.length).toBeGreaterThan(0)
    }

    // 0x0F (15) -> err 18 (strId 5381 "Game is full"), NOT 0x13 (19 -> err 22 hardcore mismatch)
    const fullInfo = resolveD2gs0xB4ErrorInfo113c(0x0f)
    expect(fullInfo.errorCode).toBe(18)
    expect(fullInfo.stringId).toBe(5381)
    expect(fullInfo.messageEn).toContain('Game is full')

    const hcMismatch = resolveD2gs0xB4ErrorInfo113c(0x13)
    expect(hcMismatch.errorCode).toBe(22)
    expect(hcMismatch.stringId).toBe(5362)
    expect(hcMismatch.messageEn).toContain('hardcore')

    // Expansion override at D2Client.dll 0x6FAF346C..0x6FAF3495 (err 20: 5364 -> 21794, err 21: 5363 -> 21793)
    expect(resolveD2ClientErrorCode113c(20, { expansion: false }).stringId).toBe(5364)
    expect(resolveD2ClientErrorCode113c(20, { expansion: true }).stringId).toBe(21794)
    expect(resolveD2ClientErrorCode113c(21, { expansion: false }).stringId).toBe(5363)
    expect(resolveD2ClientErrorCode113c(21, { expansion: true }).stringId).toBe(21793)
  })

  it('formatD2gsCantEnterError113c formats non-0x06 reasons distinctly while preserving PvPGN 0x06 CHARLOCKED text', () => {
    const msg06 = formatD2gsCantEnterError113c(0x06, 'WebBot').message
    expect(msg06).toContain('WebBot')
    expect(msg06).toContain('reason=0x06')

    const msg0f = formatD2gsCantEnterError113c(0x0f, 'WebBot').message
    expect(msg0f).toContain('Game is full')
    expect(msg0f).toContain('reason=0x0f')
    expect(msg0f).not.toContain('已经登录')

    const msg13 = formatD2gsCantEnterError113c(0x13, 'WebBot').message
    expect(msg13).toContain('hardcore')
    expect(msg13).toContain('reason=0x13')
    expect(msg13).not.toContain('Game is full')
  })

  it('D2gsSession emits mapped 0xB4 error on logon reject instead of generic duplicate-login text', () => {
    const clock = new FakeClock(1_000)
    const [client, server] = createMemoryStreamPair()
    const session = new D2gsSession({
      stream: client,
      logon: {
        gameHash: 0x1,
        gameToken: 0x1,
        charClass: 1,
        charName: 'TestHero',
      },
      clock,
    })
    const errors: Error[] = []
    session.onError((err) => errors.push(err))

    server.write(new Uint8Array([0xaf, 0x01]))
    // Reject with reason = 0x0F (Game is full)
    server.write(s2cCompressed([0xb4, 0x0f, 0x00, 0x00, 0x00]))
    expect(errors).toHaveLength(1)
    expect(errors[0]!.message).toContain('Game is full')
    expect(errors[0]!.message).toContain('reason=0x0f')
    expect(errors[0]!.message).not.toContain('已经登录')
    session.leaveAndClose()
  })
})
