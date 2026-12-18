/**
 * Permanent L1/encoder regression tests for S2C Wave C1 (#2134, #2127):
 * 0x0A, 0x0C, 0x0D, 0x0F, 0x15, 0x16, 0x96, 0xAC, 0xA5.
 * Ground truth: v1.13c D2Client.dll / D2Game.dll disassembly & Excel tables.
 */

import { describe, expect, it } from 'vitest'

import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import { D2GS_S2C_REGISTRY, decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { encodeTypedServerEventToS2cPackets } from '../../src/netproto/d2gs/s2c-encoder.ts'
import {
  decode0xA5StateSkillEffect,
  decodeRare113cS2cPacket,
} from '../../src/netproto/d2gs/s2c/misc.ts'
import { lookupMonsterAnimCompBitWidths } from '../../src/netproto/d2gs/s2c/monstats2-comp-bits.ts'
import {
  decode0x0DPlayerStop,
  decode0x0FPlayerMove,
  decode0x15ReassignPlayer,
  decode0x96WalkVerify,
  map0x0DCodeToPlrMode,
  resolveMoveMode,
} from '../../src/netproto/d2gs/s2c/movement.ts'
import { toSignedVelocity, toUnsignedVelocityByte } from '../../src/netproto/d2gs/s2c/stats.ts'
import {
  decode0x0ARemoveUnit,
  decode0x0CNpcGetHit,
  decode0xACAssignNpc,
  encode0xACAssignNpc,
} from '../../src/netproto/d2gs/s2c/units.ts'

function encodeOne(ev: Parameters<typeof encodeTypedServerEventToS2cPackets>[0]): Uint8Array {
  const pkts = encodeTypedServerEventToS2cPackets(ev)
  expect(pkts.length).toBeGreaterThanOrEqual(1)
  return pkts[0]!
}

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

function build0xAC(id: number, classId: number, x: number, y: number, life: number, bits: Uint8Array): Uint8Array {
  const len = 13 + bits.length
  return new Uint8Array([0xac, ...u32(id), ...u16(classId), ...u16(x), ...u16(y), life & 0xff, len, ...bits])
}

function build0x96(stamina: number, x: number, y: number, dxByte: number, dyByte: number): Uint8Array {
  const bw = new BitWriter()
  bw.writeBits(stamina, 15)
  bw.writeBits(x, 16)
  bw.writeBits(y, 16)
  bw.writeBits(dxByte & 0xff, 8)
  bw.writeBits(dyByte & 0xff, 8)
  const raw = bw.toUint8Array()
  const out = new Uint8Array(9)
  out[0] = 0x96
  out.set(raw.subarray(0, 8), 1)
  return out
}

describe('S2C Wave C1 L1 decode & encoder parity (v1.13c D2Client.dll)', () => {
  describe('0x0A RemoveUnit (D2Client.dll 0x6fb5ca40)', () => {
    it('registers as RemoveUnit and decodes all unit types 0..5 with exact 6B length check', () => {
      expect(D2GS_S2C_REGISTRY[0x0a]?.name).toBe('RemoveUnit')
      for (const t of [0, 1, 2, 3, 4, 5]) {
        const ev = decode0x0ARemoveUnit(new Uint8Array([0x0a, t, ...u32(0x1234 + t)]))
        expect(ev).toEqual({ type: 'UnitRemove', unitType: t, id: 0x1234 + t })
      }
      expect(() => decode0x0ARemoveUnit(new Uint8Array([0x0a, 1, 1, 0, 0]))).toThrow(RangeError)
    })
  })

  describe('0x0C NPCGetHit (D2Client.dll 0x6fb5f5f0)', () => {
    it('preserves rawCmd (@6), hitClass (@7), rawLife (@8 incl. bit 7), lifePct (low 7), and source 0x0c', () => {
      const ev = decode0x0CNpcGetHit(new Uint8Array([0x0c, 1, ...u32(42), 0x13, 0x22, 0xda]))
      expect(ev).toEqual({
        type: 'UnitMode',
        source: 0x0c,
        unitType: 1,
        id: 42,
        rawCmd: 0x13,
        hitClass: 0x22,
        rawLife: 0xda,
        lifePct: 0x5a,
      })

      // Non-0x13 command and rawLife = 0x80 (bit 7 set, low 7 == 0)
      const evOther = decode0x0CNpcGetHit(new Uint8Array([0x0c, 1, ...u32(99), 0x06, 0x00, 0x80]))
      expect(evOther.type).toBe('UnitMode')
      if (evOther.type === 'UnitMode') {
        expect(evOther.rawCmd).toBe(0x06)
        expect(evOther.rawLife).toBe(0x80)
        expect(evOther.lifePct).toBe(0)
        expect(evOther.source).toBe(0x0c)
      }

      // Encoder round-trip preserves rawCmd and rawLife bit 7
      const encoded = encodeOne(ev)
      expect(encoded).toHaveLength(9)
      expect(encoded[6]).toBe(0x13)
      expect(encoded[7]).toBe(0x22)
      expect(encoded[8]).toBe(0xda)
      expect(decodeD2gsS2cPacket(encoded)).toEqual(ev)

      expect(() => decode0x0CNpcGetHit(new Uint8Array(8).fill(0x0c))).toThrow(RangeError)
    })
  })

  describe('0x0D PlayerStop (D2Client.dll 0x6fb5f590 / 0x6fac9830)', () => {
    it('maps every player cmd 0x00..0x1A per jump table 0x6fac9d18/0x6fac9d58', () => {
      const expectedOut: Record<number, number | undefined> = {
        0x00: 2,
        0x01: 2,
        0x02: undefined,
        0x06: 4,
        0x07: 1,
        0x08: 0,
        0x09: 17,
        0x12: 9,
        0x13: undefined, // non-FHR hit: 0x6fac9a0d never calls SetAnimMode
        0x14: 19, // ONLY knockback command
        0x15: undefined,
        0x16: undefined,
        0x17: 3,
        0x18: 3,
        0x19: 13,
      }
      for (let cmd = 0; cmd <= 0x1a; cmd++) {
        expect(map0x0DCodeToPlrMode(cmd, false)).toBe(expectedOut[cmd])
      }
      expect(map0x0DCodeToPlrMode(0x00, true)).toBe(6)
      expect(map0x0DCodeToPlrMode(0x01, true)).toBe(6)
      expect(map0x0DCodeToPlrMode(0x07, true)).toBe(5)
      expect(map0x0DCodeToPlrMode(0x13, true)).toBeUndefined()
      expect(map0x0DCodeToPlrMode(0x14, true)).toBe(19)
    })

    it('preserves rawCmd/source, avoids player mapping on non-player units, and encodes mode 19 as 0x14', () => {
      const plr13 = decode0x0DPlayerStop(
        new Uint8Array([0x0d, 0, ...u32(7), 0x13, ...u16(5000), ...u16(5100), 0x22, 85]),
      )
      expect(plr13).toEqual({
        type: 'UnitMode',
        source: 0x0d,
        unitType: 0,
        id: 7,
        rawCmd: 0x13,
        at: { x: 5000, y: 5100 },
        hitClass: 0x22,
        lifePct: 85,
      })

      // Monster unitType=1 uses MONSTER_CMD_TO_MODE (not map0x0DCodeToPlrMode):
      // cmd 0x06 -> MONMODE_GH (3, not PLRMODE_GH 4); cmd 0x09 -> MONMODE_DD (12, not PLRMODE_DD 17);
      // cmd 0x0C -> MONMODE_S1 (8, whereas player cmd 0x0C is undefined).
      for (const [cmd, wantMode] of [
        [0x06, 3],
        [0x09, 12],
        [0x0c, 8],
      ] as const) {
        const monEv = decode0x0DPlayerStop(
          new Uint8Array([0x0d, 1, ...u32(55), cmd, ...u16(5010), ...u16(5020), 0, 100]),
        )
        expect(monEv.type).toBe('UnitMode')
        if (monEv.type === 'UnitMode') {
          expect(monEv.rawCmd).toBe(cmd)
          expect(monEv.mode).toBe(wantMode)
        }
      }

      // Monster cmd 0x13 maps to sentinel 16 -> mode omitted
      const mon13 = decode0x0DPlayerStop(
        new Uint8Array([0x0d, 1, ...u32(55), 0x13, ...u16(5010), ...u16(5020), 0x11, 90]),
      )
      expect(mon13.type).toBe('UnitMode')
      if (mon13.type === 'UnitMode') {
        expect(mon13.rawCmd).toBe(0x13)
        expect(mon13.mode).toBeUndefined()
      }

      // Object unitType=2 omits player mode and keeps rawCmd verbatim
      const obj03 = decode0x0DPlayerStop(
        new Uint8Array([0x0d, 2, ...u32(88), 0x03, ...u16(5000), ...u16(5000), 0, 0]),
      )
      expect(obj03.type).toBe('UnitMode')
      if (obj03.type === 'UnitMode') {
        expect(obj03.rawCmd).toBe(0x03)
        expect(obj03.mode).toBeUndefined()
      }

      // Encoder maps mode 19 -> 0x14, mode 2 -> 0x01, mode 3 -> 0x17, mode 1 -> 0x07
      const encKb = encodeOne({ type: 'UnitMode', unitType: 0, id: 1, mode: 19, at: { x: 10, y: 20 } })
      expect(encKb[6]).toBe(0x14)
      const encWalk = encodeOne({ type: 'UnitMode', unitType: 0, id: 1, mode: 2, at: { x: 10, y: 20 } })
      expect(encWalk[6]).toBe(0x01)
      const encRun = encodeOne({ type: 'UnitMode', unitType: 0, id: 1, mode: 3, at: { x: 10, y: 20 } })
      expect(encRun[6]).toBe(0x17)
      const encNu = encodeOne({ type: 'UnitMode', unitType: 0, id: 1, mode: 1, at: { x: 10, y: 20 } })
      expect(encNu[6]).toBe(0x07)
    })
  })

  describe('0x0F PlayerMove (D2Client.dll 0x6fb5f510)', () => {
    it('classifies ONLY 0x14 as knockback and 0x17/0x18 as run, never using bitmask & 0x02', () => {
      expect(resolveMoveMode(0x14)).toBe('knockback')
      expect(resolveMoveMode(0x17)).toBe('run')
      expect(resolveMoveMode(0x18)).toBe('run')
      expect(resolveMoveMode(0x07)).toBe('stop')
      for (const nonKb of [0x13, 0x09, 0x0e, 0x0f, 0x20]) {
        expect(resolveMoveMode(nonKb)).not.toBe('knockback')
      }
      for (const nonRun of [0x02, 0x06, 0x0a, 0x0e, 0x12, 0x13, 0x16, 0x1a]) {
        expect(resolveMoveMode(nonRun)).not.toBe('run')
      }
    })

    it('preserves raw moveType (@6), hitClass (@11), and source 0x0f, and round-trips through encoder', () => {
      const pkt = new Uint8Array([
        0x0f, 0, ...u32(12), 0x13, ...u16(5100), ...u16(5200), 0x41, ...u16(5095), ...u16(5195),
      ])
      const ev = decode0x0FPlayerMove(pkt)
      expect(ev).toEqual({
        type: 'UnitMove',
        source: 0x0f,
        unitType: 0,
        id: 12,
        mode: 'walk',
        moveType: 0x13,
        hitClass: 0x41,
        from: { x: 5095, y: 5195 },
        to: { x: 5100, y: 5200 },
      })

      const encoded = encodeOne(ev)
      expect(encoded).toHaveLength(16)
      expect(encoded[6]).toBe(0x13)
      expect(encoded[11]).toBe(0x41)

      const encKb = encodeOne({
        type: 'UnitMove',
        unitType: 0,
        id: 12,
        mode: 'knockback',
        hitClass: 0x12,
        from: { x: 100, y: 200 },
        to: { x: 104, y: 200 },
      })
      expect(encKb[6]).toBe(0x14)
      expect(encKb[11]).toBe(0x12)
    })
  })

  describe('0x15 ReassignPlayer (D2Client.dll 0x6fb5f640)', () => {
    it('decodes 11B layout including snap flag @+10 and rejects short packets', () => {
      const ev = decode0x15ReassignPlayer(new Uint8Array([0x15, 0, ...u32(5), ...u16(5010), ...u16(5020), 1]))
      expect(ev).toEqual({ type: 'UnitReassign', unitType: 0, id: 5, at: { x: 5010, y: 5020 }, snap: true })
      expect(() => decode0x15ReassignPlayer(new Uint8Array(10))).toThrow(RangeError)
    })
  })

  describe('0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0)', () => {
    it('registers as UnitPositionUpdate, throws on count === 0 (assert 0x855), and decodes multi-type entries', () => {
      expect(D2GS_S2C_REGISTRY[0x16]?.name).toBe('UnitPositionUpdate')
      expect(() => decodeRare113cS2cPacket(new Uint8Array([0x16, ...u16(4), 0]))).toThrow(RangeError)
      expect(() => decodeRare113cS2cPacket(new Uint8Array([0x16, ...u16(13), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toThrow(
        RangeError,
      )

      const pkt = new Uint8Array([
        0x16,
        ...u16(4 + 3 * 9),
        3,
        0, ...u32(1), ...u16(5000), ...u16(5010),
        1, ...u32(20), ...u16(5100), ...u16(5110),
        2, ...u32(30), ...u16(5200), ...u16(5210),
      ])
      const ev = decodeD2gsS2cPacket(pkt)
      expect(ev.type).toBe('ProtocolSync')
      if (ev.type === 'ProtocolSync') {
        expect(ev.opcode).toBe(0x16)
        expect(ev.entries).toEqual([
          { unitType: 0, id: 1, x: 5000, y: 5010 },
          { unitType: 1, id: 20, x: 5100, y: 5110 },
          { unitType: 2, id: 30, x: 5200, y: 5210 },
        ])
      }
    })
  })

  describe('0x96 WalkVerify (D2Client.dll 0x6fb5d950 -> 0x6fb5c140)', () => {
    it('decodes 71-bit layout with > 0x80 velocity rule (0x80 -> +128, 0x81 -> -127, 0xFF -> -1)', () => {
      expect(toSignedVelocity(0x00)).toBe(0)
      expect(toSignedVelocity(0x7f)).toBe(127)
      expect(toSignedVelocity(0x80)).toBe(128)
      expect(toSignedVelocity(0x81)).toBe(-127)
      expect(toSignedVelocity(0xff)).toBe(-1)
      expect(toUnsignedVelocityByte(128)).toBe(0x80)
      expect(toUnsignedVelocityByte(-127)).toBe(0x81)
      expect(toUnsignedVelocityByte(-1)).toBe(0xff)

      const ev = decode0x96WalkVerify(build0x96(0x7fff, 0xffc0, 5050, 0x80, 0x81))
      expect(ev).toEqual({
        type: 'WalkVerify',
        stamina: 0x7fff,
        x: 0xffc0,
        y: 5050,
        vx: 128,
        vy: -127,
      })

      const encoded = encodeOne(ev)
      expect(decode0x96WalkVerify(encoded)).toEqual(ev)
    })
  })

  describe('0xAC AssignNPC (D2Client.dll 0x6fb5e420 / D2Game.dll 0x6fcacca0)', () => {
    it('truncates nameSeed to u8, consumes trailing 0x00 after 9 bossMods, decodes signed superUniqueId, preserves dual owners & un-clamped mode', () => {
      const bw = new BitWriter()
      bw.writeBits(8, 4) // rawMode = 8 (MONMODE_S1, un-clamped)
      bw.writeBit(0) // hasAnimComp = 0
      bw.writeBit(1) // hasMonsterFlags = 1
      bw.writeBit(0) // champion
      bw.writeBit(1) // unique
      bw.writeBit(1) // superunique
      bw.writeBit(0) // minion
      bw.writeBit(0) // ghostly
      bw.writeBits(0xffff, 16) // superUniqueId = -1 (signed 16-bit via Fog.#10129)
      for (let m = 1; m <= 9; m++) bw.writeBits(m, 8) // 9 non-zero mods
      bw.writeBits(0, 8) // mandatory trailing 0x00 terminator
      bw.writeBits(0x1234, 16) // nameSeed -> movzx si, al => 0x34
      bw.writeBit(1) // 32-bit flags-block owner present
      bw.writeBits(0xdeadbeef, 32)
      bw.writeBit(1) // 31-bit player owner present (D2Common.#10069)
      bw.writeBits(0x00001234, 31)
      bw.writeBit(0) // no trailing stats

      const ev = decode0xACAssignNpc(build0xAC(501, 19, 5100, 5200, 110, bw.toUint8Array()))
      expect(ev.type).toBe('UnitAssign')
      if (ev.type === 'UnitAssign') {
        expect(ev.source).toBe(0xac)
        expect(ev.unit.mode).toBe(8)
        expect(ev.unit.superUniqueId).toBe(-1)
        expect(ev.unit.bossMods).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
        expect(ev.unit.nameSeed).toBe(0x34)
        expect(ev.unit.monsterOwnerId).toBe(0xdeadbeef)
        expect(ev.unit.playerOwnerId).toBe(0x1234)
        expect(ev.unit.ownerId).toBe(0x1234) // #10069 player owner; monsterOwnerId retained independently
      }
    })

    it('consumes >9 non-zero bossMods until 0x00 terminator while capping stored mods at 9', () => {
      const bw = new BitWriter()
      bw.writeBits(9, 4) // S2 = 9
      bw.writeBit(0) // no animComp
      bw.writeBit(1) // hasFlags
      bw.writeBit(1) // champion
      bw.writeBit(0)
      bw.writeBit(0)
      bw.writeBit(0)
      bw.writeBit(0)
      for (let m = 10; m < 21; m++) bw.writeBits(m, 8) // 11 mods + 0x00
      bw.writeBits(0, 8)
      bw.writeBits(0xffab, 16) // nameSeed -> 0xab
      bw.writeBit(0)
      bw.writeBit(0)
      bw.writeBit(0)

      const ev = decode0xACAssignNpc(build0xAC(502, 19, 5100, 5200, 128, bw.toUint8Array()))
      expect(ev.type).toBe('UnitAssign')
      if (ev.type === 'UnitAssign') {
        expect(ev.unit.mode).toBe(9)
        expect(ev.unit.bossMods).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18])
        expect(ev.unit.nameSeed).toBe(0xab)
      }
    })

    it('encode0xACAssignNpc always emits trailing 0x00 after 9 bossMods, preserves dual owners & mode, and rejects missing MonStats2', () => {
      const wire = encode0xACAssignNpc({
        id: 601,
        classId: 19,
        x: 5000,
        y: 5000,
        lifePct: 120,
        mode: 14, // MONMODE_SQ un-clamped
        isUnique: true,
        isSuperUnique: true,
        superUniqueId: -1,
        bossMods: [5, 6, 7, 8, 9, 17, 18, 24, 27],
        nameSeed: 0x007e,
        monsterOwnerId: 0x22334455,
        playerOwnerId: 0x00000009,
      })
      const decoded = decode0xACAssignNpc(wire)
      expect(decoded.type).toBe('UnitAssign')
      if (decoded.type === 'UnitAssign') {
        expect(decoded.unit.mode).toBe(14)
        expect(decoded.unit.superUniqueId).toBe(-1)
        expect(decoded.unit.bossMods).toEqual([5, 6, 7, 8, 9, 17, 18, 24, 27])
        expect(decoded.unit.nameSeed).toBe(0x7e)
        expect(decoded.unit.monsterOwnerId).toBe(0x22334455)
        expect(decoded.unit.playerOwnerId).toBe(9)
      }

      expect(() =>
        encode0xACAssignNpc({
          id: 602,
          classId: 734,
          x: 5000,
          y: 5000,
          compVariants: new Array<number>(16).fill(0),
        }),
      ).toThrow(RangeError)
    })

    it('aborts with unitLookupMiss (Opaque) when hasAnimComp=1 and MonStats2 lookup is NULL (0x6fb5e494)', () => {
      expect(lookupMonsterAnimCompBitWidths(0)).toHaveLength(16)
      expect(lookupMonsterAnimCompBitWidths(733)).toHaveLength(16)
      expect(lookupMonsterAnimCompBitWidths(734)).toBeUndefined()
      expect(lookupMonsterAnimCompBitWidths(0xffff)).toBeUndefined()
      expect(lookupMonsterAnimCompBitWidths(0x8000)).toBeUndefined()

      for (const badClass of [734, 0x8001, 0xffff]) {
        const bw = new BitWriter()
        bw.writeBits(1, 4)
        bw.writeBit(1) // hasAnimComp = 1
        bw.writeBits(0, 16)
        const ev = decode0xACAssignNpc(build0xAC(700, badClass, 5000, 5000, 128, bw.toUint8Array()))
        expect(ev.type).toBe('Opaque')
      }
    })
  })

  describe('0xA5 ForceStopSkill / StateSkillEffect (D2Client.dll 0x6fb5f7f0)', () => {
    it('decodes exact 8B packet and rejects truncated frames', () => {
      expect(decode0xA5StateSkillEffect(new Uint8Array([0xa5, 0, ...u32(10), ...u16(352)]))).toEqual({
        type: 'StateSkillEffect',
        unit: { unitType: 0, id: 10 },
        skillId: 352,
      })
      expect(() => decode0xA5StateSkillEffect(new Uint8Array(7))).toThrow(RangeError)
    })
  })
})
