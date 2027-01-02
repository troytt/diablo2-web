import { describe, expect, it } from 'vitest'
import {
  BitReader,
  BitWriter,
  ByteReader,
  D2gsHuffmanCodec,
  D2gsS2cFramer,
  D2gsSession,
  InMemoryPacketTap,
  ProtocolError,
  TypedEmitter,
  bytesToHex,
  createMemoryStreamPair,
  decode0x21UpdateSkill,
  encodeD2gsCompressedFrame,
  getDefault113cItemDataTables,
  hexToBytes,
  hexToBytesInto,
  resolveS2cPacketSizeFast,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { resolveS2cPacketSize as resolveS2cPacketSizeStruct } from '../../src/netproto/d2gs/tables/s2c-sizes.ts'
import { readStateStats } from '../../src/netproto/d2gs/s2c/states.ts'
import { D2GS_S2C_RING_BUFFER_SIZE } from '../../src/netproto/d2gs/session.ts'

describe('netproto ring buffers, emitter, ByteReader, and Huffman scratch', () => {
  it('bytesToHex matches lowercase 2-digit hex for all 256 byte values', () => {
    const all = new Uint8Array(256)
    let expected = ''
    for (let i = 0; i < 256; i++) {
      all[i] = i
      expected += i.toString(16).padStart(2, '0')
    }
    expect(bytesToHex(all)).toBe(expected)
  })

  it('InMemoryPacketTap preserves chronological order across wrap-around', () => {
    const tap = new InMemoryPacketTap(4)
    for (let i = 0; i < 10; i++) {
      tap.record({
        t: i * 10,
        conn: 'game',
        dir: 's2c',
        raw: new Uint8Array([i]),
        packetId: i,
      })
    }
    expect(tap.size).toBe(4)
    expect(tap.entries.map((e) => e.packetId)).toEqual([6, 7, 8, 9])
    expect(tap.toArray().map((e) => e.t)).toEqual([60, 70, 80, 90])

    tap.record({
      t: 100,
      conn: 'game',
      dir: 's2c',
      raw: new Uint8Array([10]),
      packetId: 10,
    })
    expect(tap.entries.map((e) => e.packetId)).toEqual([7, 8, 9, 10])

    tap.clear()
    expect(tap.size).toBe(0)
    expect(tap.entries).toEqual([])
  })

  it('D2gsSession lazily formats recentS2cRing in chronological order across >64 packets', () => {
    const [clientStream, serverStream] = createMemoryStreamPair()
    let now = 100
    const session = new D2gsSession({
      stream: clientStream,
      logon: { gameHash: 1, gameToken: 1, charClass: 1, versionByte: 0x0d, charName: 'Hero' },
      clock: {
        now: () => now,
        setTimeout: () => () => {},
        setInterval: () => () => {},
      },
    })

    // 0x8F Pong is 1B (always uncompressed since no 0xAF compression handshake occurred).
    // 0x26 ChatMessage (variable) with >48 bytes tests the 48-byte hex truncation ellipsis.
    const total = D2GS_S2C_RING_BUFFER_SIZE + 17
    for (let i = 0; i < total - 1; i++) {
      now = 1000 + i
      // 0x19 GoldByte: [0x19, amount]
      serverStream.write(new Uint8Array([0x19, i & 0xff]))
    }
    const longMsg = new Uint8Array(10 + 2 + 52)
    longMsg[0] = 0x26
    longMsg[1] = 0x01
    longMsg[10] = 0x41 // 'A'
    longMsg[11] = 0x00
    for (let i = 0; i < 51; i++) longMsg[12 + i] = 0x62 // 'b'
    longMsg[63] = 0x00
    now = 9999
    serverStream.write(longMsg)

    const recent = session.getRecentS2cPackets()
    expect(recent).toHaveLength(D2GS_S2C_RING_BUFFER_SIZE)
    const firstExpectedIdx = total - D2GS_S2C_RING_BUFFER_SIZE
    expect(recent[0]).toEqual({
      seq: firstExpectedIdx + 1,
      t: 1000 + firstExpectedIdx,
      packetId: 0x19,
      len: 2,
      hex: `19${firstExpectedIdx.toString(16).padStart(2, '0')}`,
    })
    const last = recent[recent.length - 1]!
    expect(last.seq).toBe(total)
    expect(last.t).toBe(9999)
    expect(last.packetId).toBe(0x26)
    expect(last.len).toBe(longMsg.byteLength)
    expect(last.hex).toBe(`${bytesToHex(longMsg.subarray(0, 48))}…`)

    const tail3 = session.getRecentS2cPackets(3)
    expect(tail3.map((p) => p.seq)).toEqual([total - 2, total - 1, total])
    expect(session.getRecentS2cPackets(0)).toEqual([])
  })

  it('TypedEmitter caches snapshots, preserves re-entrant mutation semantics, and fast-paths 1 listener', () => {
    const emitter = new TypedEmitter<number>()
    const seen: string[] = []
    emitter.emit(1)
    expect(seen).toEqual([])

    const unsubA = emitter.on((v) => {
      seen.push(`A:${v}`)
      if (v === 2) {
        emitter.on((w) => seen.push(`C:${w}`))
      }
    })
    emitter.emit(1)
    expect(seen).toEqual(['A:1'])

    emitter.emit(2)
    // Listener C added during emit(2) must not receive 2.
    expect(seen).toEqual(['A:1', 'A:2'])

    emitter.emit(3)
    expect(seen).toEqual(['A:1', 'A:2', 'A:3', 'C:3'])

    unsubA()
    expect(emitter.size).toBe(1)
    emitter.emit(4)
    expect(seen).toEqual(['A:1', 'A:2', 'A:3', 'C:3', 'C:4'])

    emitter.clear()
    expect(emitter.size).toBe(0)
    emitter.emit(5)
    expect(seen).toEqual(['A:1', 'A:2', 'A:3', 'C:3', 'C:4'])
  })

  it('ByteReader bitwise reads match little/big-endian values and error labels on truncation', () => {
    const raw = new Uint8Array([
      0xfe, // i8 = -2
      0x34, 0x12, // u16LE = 0x1234
      0x12, 0x34, // u16BE = 0x1234
      0xfe, 0xff, // i16LE = -2
      0x78, 0x56, 0x34, 0x80, // u32LE = 0x80345678
      0xff, 0xff, 0xff, 0xff, // i32LE = -1
      0x01, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x80, // u64 = 0x8000000200000001n
    ])
    const r = new ByteReader(raw)
    expect(r.i8()).toBe(-2)
    expect(r.u16()).toBe(0x1234)
    expect(r.u16BE()).toBe(0x1234)
    expect(r.i16()).toBe(-2)
    expect(r.u32()).toBe(0x80345678)
    expect(r.i32()).toBe(-1)
    expect(r.u64BigInt()).toBe(0x8000000200000001n)
    expect(() => r.bytes(4)).toThrow(/bytes\(4\)/)
    expect(() => r.skip(3)).toThrow(/skip\(3\)/)
    expect(() => r.fixedString(5)).toThrow(/fixedString\(5\)/)
  })

  it('D2gsHuffmanCodec.decompressInto returns -1 when dst is too small and D2gsS2cFramer reuses scratch', () => {
    const codec = new D2gsHuffmanCodec()
    const payload = new Uint8Array([0x04, 0x19, 0x2a, 0x05])
    const compressed = codec.compress(payload)
    expect(codec.decompressInto(compressed, new Uint8Array(2))).toBe(-1)

    const dst = new Uint8Array(64)
    const written = codec.decompressInto(compressed, dst)
    expect(written).toBe(payload.byteLength)
    expect(dst.subarray(0, written)).toEqual(payload)

    const framer = new D2gsS2cFramer(true)
    const pkts = framer.push(encodeD2gsCompressedFrame(payload))
    expect(pkts.map((p) => p.packetId)).toEqual([0x04, 0x19, 0x05])
    expect(pkts[1]!.bytes).toEqual(new Uint8Array([0x19, 0x2a]))
  })

  it('hexToBytes LUT fast path matches fallback across case, whitespace, empty, and error inputs', () => {
    expect(hexToBytes('')).toEqual(new Uint8Array(0))
    expect(hexToBytes('   ')).toEqual(new Uint8Array(0))
    const all = new Uint8Array(256)
    for (let i = 0; i < 256; i++) all[i] = i
    const lower = bytesToHex(all)
    expect(hexToBytes(lower)).toEqual(all)
    expect(hexToBytes(lower.toUpperCase())).toEqual(all)
    expect(hexToBytes('0a  BC\n\tde\r\nF1')).toEqual(new Uint8Array([0x0a, 0xbc, 0xde, 0xf1]))
    expect(hexToBytes(' 0f 00 ')).toEqual(new Uint8Array([0x0f, 0x00]))
    expect(() => hexToBytes('abc')).toThrow(/Invalid hex string length/)
    expect(() => hexToBytes('a b c')).toThrow(/Invalid hex string length/)
    expect(() => hexToBytes('zz')).toThrow(/Invalid hex byte at offset 0/)
    expect(() => hexToBytes('0a éf')).toThrow(/Invalid hex byte/)
    expect(() => hexToBytes('0aéé')).toThrow(/Invalid hex byte/)
  })

  it('D2gsHuffmanCodec.decompressInto matches decompress for default flat LUT (<=12) and custom 13..15 fallback', () => {
    const defCodec = new D2gsHuffmanCodec()
    const payload = new Uint8Array(512)
    let seed = 0x9e3779b9
    for (let i = 0; i < payload.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      payload[i] = (seed >>> 24) & 0xff
    }
    const defComp = defCodec.compress(payload)
    const dst = new Uint8Array(1024)
    expect(defCodec.decompressInto(defComp, dst)).toBe(payload.length)
    expect(dst.subarray(0, payload.length)).toEqual(payload)
    expect(defCodec.decompressInto(defComp, dst, 0)).toBe(0)
    expect(defCodec.decompressInto(defComp, new Uint8Array(payload.length - 1), payload.length)).toBe(-1)
    expect(defCodec.decompressInto(defComp, new Uint8Array(1), payload.length + 100)).toBe(-1)
    expect(() => defCodec.decompressInto(defComp, dst, payload.length + 1)).toThrow(ProtocolError)

    // Construct a complete prefix-free canonical Huffman length table with maxLen = 15:
    // 255 symbols of length 8 except replace last 8-bit leaf (1/256) with lengths 9, 10, 11, 12, 13, 14, 15, 15.
    // Wait: sum = 248*(1/256) + 1/512 + 1/1024 + 1/2048 + 1/4096 + 1/8192 + 1/16384 + 2/32768
    // = 248/256 + 1/256 = 249/256. Instead split 1/2^8..1/2^15 and shorten 7 symbols:
    // 249 symbols: use 1 sym len 1 -> 1/2, wait: easier to start with 256*len8 and shift 7 times?
    // Start with all 8-bit (256 leaves, sum=1):
    // Combine 2 leaves of len 8 into 1 leaf of len 7 (-1 leaf, keep sum=1) and split 1 leaf of len k into 2 leaves of len k+1 (+1 leaf, keep sum=1).
    const lengths = new Array<number>(256).fill(8)
    for (let step = 0; step < 7; step++) {
      // Combine two len-8 leaves -> one len-7 leaf
      lengths[step * 2] = 7
      lengths[step * 2 + 1] = 0
      // Split the deepest leaf (at index 255 - step, or keep deepest at 255)
      const deepest = lengths[255]!
      lengths[255] = deepest + 1
      lengths[step * 2 + 1] = deepest + 1
    }
    expect(Math.max(...lengths)).toBe(15)
    const deepCodec = new D2gsHuffmanCodec(lengths)
    const deepComp = deepCodec.compress(payload)
    const deepExpected = deepCodec.decompress(deepComp)
    expect(deepExpected).toEqual(payload)
    expect(deepCodec.decompressInto(deepComp, dst)).toBe(payload.length)
    expect(dst.subarray(0, payload.length)).toEqual(payload)
    expect(deepCodec.decompressInto(deepComp, new Uint8Array(10))).toBe(-1)
    expect(() => deepCodec.decompressInto(deepComp, dst, payload.length + 1)).toThrow(ProtocolError)
  })
})

describe('B-P1-6 & B-P1-9: readStateStats signedness and decode0x21UpdateSkill bonus omission', () => {
  it('decodes signed 32-bit bonearmor (132) as int32 (-5) and masks sendParamBits to uint16', () => {
    const tables = getDefault113cItemDataTables()
    const bw = new BitWriter()
    // 132 bonearmor: sendBits=32, signed=true -> -5 (0xfffffffb)
    bw.writeBits(132, 9)
    bw.writeBits((-5) >>> 0, 32)
    // 133 bonearmormax: sendBits=32, signed=true -> -1 (0xffffffff)
    bw.writeBits(133, 9)
    bw.writeBits((-1) >>> 0, 32)
    // 188 item_addskill_tab: sendParamBits=6, sendBits from canonical table
    const tabMeta = tables.getStatCost(188)!
    expect(tabMeta.sendParamBits).toBe(6)
    bw.writeBits(188, 9)
    bw.writeBits((-1) >>> 0, 6)
    bw.writeBits(2, tabMeta.sendBits)
    bw.writeBits(0x1ff, 9)

    const res = readStateStats(new BitReader(bw.toUint8Array()), tables)
    expect(res.complete).toBe(true)
    expect(res.stats).toEqual([
      { statId: 132, param: 0, value: -5 },
      { statId: 133, param: 0, value: -1 },
      { statId: 188, param: 0xffff, value: 2 },
    ])
  })

  it('decode0x21UpdateSkill omits bonus instead of returning bonus: 0', () => {
    const pkt = new Uint8Array([0x21, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x24, 0x00, 0x05, 0x00, 0x00])
    const ev = decode0x21UpdateSkill(pkt) as Extract<ServerEvent, { readonly type: 'SkillList' }>
    expect(ev.type).toBe('SkillList')
    expect(ev.skills).toHaveLength(1)
    expect(ev.skills[0]).toEqual({ skillId: 36, level: 5, baseLevel: 5 })
    expect('bonus' in ev.skills[0]!).toBe(false)
    expect(ev.skills[0]!.bonus).toBeUndefined()
  })
})

describe('Wave 2: hexToBytesInto and resolveS2cPacketSizeFast parity', () => {
  it('hexToBytesInto matches hexToBytes across clean, uppercase, whitespace, and error cases', () => {
    const all = new Uint8Array(256)
    for (let i = 0; i < 256; i++) all[i] = i
    const hexLower = bytesToHex(all)
    const dst = new Uint8Array(300)
    expect(hexToBytesInto('', dst)).toBe(0)
    expect(hexToBytesInto(hexLower, dst)).toBe(256)
    expect(dst.subarray(0, 256)).toEqual(all)
    expect(hexToBytesInto(hexLower.toUpperCase(), dst)).toBe(256)
    expect(dst.subarray(0, 256)).toEqual(all)
    expect(hexToBytesInto('  0a 1B\tff\n', dst)).toBe(3)
    expect(Array.from(dst.subarray(0, 3))).toEqual(Array.from(hexToBytes('0a1bff')))
    expect(() => hexToBytesInto('010203', new Uint8Array(2))).toThrow(RangeError)
    expect(() => hexToBytesInto('0 1 02 03', new Uint8Array(2))).toThrow(RangeError)
    expect(() => hexToBytesInto('abc', dst)).toThrow()
    expect(() => hexToBytesInto('zz', dst)).toThrow()
  })

  it('resolveS2cPacketSizeFast matches resolveS2cPacketSize across fixed, variable, incomplete, and invalid frames', () => {
    const samples: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([0x97]), // fixed 1B
      new Uint8Array([0x95, 1, 2]), // truncated fixed 13B
      new Uint8Array(13).fill(0).map((_, i) => (i === 0 ? 0x95 : i)),
      new Uint8Array([0x83, 0, 0]), // size-0 invalid
      new Uint8Array([0xff, 0, 0]), // out-of-range invalid
      new Uint8Array([0x16, 5, 0, 1, 2]), // varlen < 13 min
      new Uint8Array([0x16, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), // size 0 invalid
      new Uint8Array([0x26, 0, 0, 0, 0, 0, 0, 0, 0, 0, 65, 0, 66, 0]),
      new Uint8Array([0x26, 0, 0, 0, 0, 0, 0, 0, 0, 0, 65, 0, 66]),
      new Uint8Array([0x3e, 6, 0, 0, 0, 0]),
      new Uint8Array([0x5b, 10, 0, 0, 0, 0, 0, 0, 0, 0]),
      new Uint8Array([0x94, 0, 0, 0, 0, 0]), // (0+2)*3 = 6 < 9 min
      new Uint8Array([0x9c, 0, 8, 0, 0, 0, 0, 0]),
      new Uint8Array([0x9d, 0, 8, 0, 0, 0, 0, 0]),
      new Uint8Array([0xa6, 0, 6, 0, 0, 0]),
      new Uint8Array([0xa8, 0, 0, 0, 0, 0, 9, 0, 0]),
      new Uint8Array([0xaa, 0, 0, 0, 0, 0, 9, 0, 0]),
      new Uint8Array([0xac, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 14, 0]),
      new Uint8Array([0xae, 2, 0, 1, 2]),
      new Uint8Array([0xae, 0xff, 0x03, 1, 2]),
      new Uint8Array([0xaf, 0]),
      new Uint8Array([0xaf, 4, 1, 2, 3]),
      new Uint8Array([0xb3, 1, 0, 0, 0, 0, 0, 0]),
    ]
    for (const applyMin of [true, false]) {
      for (const buf of samples) {
        const struct = resolveS2cPacketSizeStruct(buf, 0, buf.length, applyMin)
        const fast = resolveS2cPacketSizeFast(buf, 0, buf.length, applyMin)
        const expected = struct.status === 'ok' ? struct.size : struct.status === 'incomplete' ? -1 : -2
        expect(fast, `op=${buf[0]} len=${buf.length} min=${applyMin}`).toBe(expected)
      }
    }
  })
})
