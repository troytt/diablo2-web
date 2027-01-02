/**
 * Client Wave C6 — L1 Wire Decode, Length Guards, Move-Mode & Monster-Life Parity (v1.13c).
 *
 * Covers all 15 P2-B opcodes (`#2138`):
 * `0x0E, 0x10, 0x11, 0x18, 0x51, 0x53, 0x59, 0x67, 0x68, 0x69, 0x6A, 0x6B, 0x6C, 0x6D, 0x95`
 *
 * Ground truth: `D2Client.dll` (`0x6FB8DE60` dispatch table, `0x6FB82E68` monster command table,
 * `0x6FB5F560` / `0x6FB5F4C0` / `0x6FB5DAA0` / `0x6FB5ECA0` / `0x6FB5DF40` / `0x6FB5E9C0` /
 * `0x6FB5DF20` / `0x6FB5F460` / `0x6FB5F3F0` / `0x6FB5F390` / `0x6FB5F340` / `0x6FB5F7C0` /
 * `0x6FB5F750` / `0x6FB5F2B0` / `0x6FB5EBE0`).
 */
import { describe, expect, it } from 'vitest'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import {
  D2GS_S2C_REGISTRY,
  decodeD2gsS2cPacket,
  encodeTypedServerEventToS2cPackets,
  resolveMoveMode,
} from '../../src/netproto/index.ts'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import {
  decode0x0ESetObjectState,
  decode0x11UnitOverlay,
  decode0x51AssignObject,
  decode0x59AssignPlayer,
  decode0x69SetNpcMode,
  decode0x6ANpcAction,
  decode0x6BNpcAction2,
  resolveMonsterCmdLifePct,
} from '../../src/netproto/d2gs/s2c/units.ts'
import {
  decode0x10PlayerMoveToTarget,
  decode0x67NpcMove,
  decode0x68NpcMoveToTarget,
  decode0x6DNpcStop,
} from '../../src/netproto/d2gs/s2c/movement.ts'
import { decode0x6CNpcAttack } from '../../src/netproto/d2gs/s2c/skills.ts'
import { decode0x18LifeManaRegen, decode0x95LifeMana } from '../../src/netproto/d2gs/s2c/stats.ts'
import { decode0x53EnvironmentSync } from '../../src/netproto/d2gs/s2c/misc.ts'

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

function build0x18(params: {
  life: number
  mana: number
  stamina: number
  lifeRegen: number
  manaRegen: number
  x: number
  y: number
  dxByte: number
  dyByte: number
}): Uint8Array {
  const bw = new BitWriter()
  bw.writeBits(0x18, 8)
  bw.writeBits(params.life & 0x7fff, 15)
  bw.writeBits(params.mana & 0x7fff, 15)
  bw.writeBits(params.stamina & 0x7fff, 15)
  bw.writeBits(params.lifeRegen & 0x7f, 7)
  bw.writeBits(params.manaRegen & 0x7f, 7)
  bw.writeBits(params.x & 0xffff, 16)
  bw.writeBits(params.y & 0xffff, 16)
  bw.writeBits(params.dxByte & 0xff, 8)
  bw.writeBits(params.dyByte & 0xff, 8)
  const raw = bw.toUint8Array()
  const out = new Uint8Array(15)
  out.set(raw.subarray(0, 15))
  return out
}

function build0x95(params: {
  life: number
  mana: number
  stamina: number
  x: number
  y: number
  dxByte: number
  dyByte: number
}): Uint8Array {
  const bw = new BitWriter()
  bw.writeBits(0x95, 8)
  bw.writeBits(params.life & 0x7fff, 15)
  bw.writeBits(params.mana & 0x7fff, 15)
  bw.writeBits(params.stamina & 0x7fff, 15)
  bw.writeBits(params.x & 0xffff, 16)
  bw.writeBits(params.y & 0xffff, 16)
  bw.writeBits(params.dxByte & 0xff, 8)
  bw.writeBits(params.dyByte & 0xff, 8)
  const raw = bw.toUint8Array()
  const out = new Uint8Array(13)
  out.set(raw.subarray(0, 13))
  return out
}

describe('Wave C6 — D2GS_S2C_REGISTRY alignment (v1.13c P2-B opcodes)', () => {
  it('registers all 15 P2-B opcodes with exact D2Client.dll handler VAs', () => {
    const expected: ReadonlyArray<readonly [number, string, string]> = [
      [0x0e, 'SetObjectState', '0x6fb5f560'],
      [0x10, 'PlayerMoveToTarget', '0x6fb5f4c0'],
      [0x11, 'UnitOverlay', '0x6fb5daa0'],
      [0x18, 'HPMPUpdate', '0x6fb5eca0'],
      [0x51, 'AssignObject', '0x6fb5df40'],
      [0x53, 'EnvironmentSync', '0x6fb5e9c0'],
      [0x59, 'AssignPlayer', '0x6fb5df20'],
      [0x67, 'NPCMove', '0x6fb5f460'],
      [0x68, 'NPCMoveToTarget', '0x6fb5f3f0'],
      [0x69, 'SetNPCMode', '0x6fb5f390'],
      [0x6a, 'NPCAction', '0x6fb5f340'],
      [0x6b, 'NPCAction2', '0x6fb5f7c0'],
      [0x6c, 'NPCAttack', '0x6fb5f750'],
      [0x6d, 'NPCStop', '0x6fb5f2b0'],
      [0x95, 'HPMPPotUpdate', '0x6fb5ebe0'],
    ]
    for (const [op, name, va] of expected) {
      const entry = D2GS_S2C_REGISTRY[op]
      expect(entry, `opcode 0x${op.toString(16)}`).toBeDefined()
      expect(entry?.name).toBe(name)
      expect(entry?.d2ClientHandlerVa).toBe(va)
    }
  })
})

describe('Wave C6 — 0x0E SetObjectState & 0x10 PlayerMoveToTarget raw field fidelity', () => {
  it('0x0E enforces 12B exact length and preserves source=0x0e, unitType, eventCode, eventFlag, and raw dwParam', () => {
    const pkt = new Uint8Array(12)
    pkt[0] = 0x0e
    pkt[1] = 4 // UNIT_ITEM
    writeU32LE(pkt, 2, 0x00001234)
    pkt[6] = 2 // item eventCode = 2 (0x6fb31d30)
    pkt[7] = 1 // selectable flag
    writeU32LE(pkt, 8, 3) // ITEMMODE_ON_GROUND

    const ev = decode0x0ESetObjectState(pkt)
    expect(ev).toEqual({
      type: 'UnitMode',
      source: 0x0e,
      unitType: 4,
      id: 0x1234,
      eventCode: 2,
      eventFlag: 1,
      mode: 3,
    })

    // Non-object dwParam > 19 must decode verbatim without clamping or throwing
    const pktHigh = new Uint8Array(12)
    pktHigh[0] = 0x0e
    pktHigh[1] = 0 // player
    writeU32LE(pktHigh, 2, 7)
    pktHigh[6] = 0x06 // GH
    pktHigh[7] = 0x10
    writeU32LE(pktHigh, 8, 0x00001388)
    expect(decode0x0ESetObjectState(pktHigh)).toMatchObject({
      type: 'UnitMode',
      source: 0x0e,
      unitType: 0,
      id: 7,
      eventCode: 0x06,
      eventFlag: 0x10,
      mode: 0x1388,
    })

    expect(() => decode0x0ESetObjectState(new Uint8Array(11))).toThrow(RangeError)
    expect(() => decode0x0ESetObjectState(new Uint8Array(13))).toThrow(RangeError)
  })

  it('0x10 enforces 16B exact length, preserves source=0x10, moveType, rawTargetType/Id, and roundtrips via encoder', () => {
    const pkt = new Uint8Array(16)
    pkt[0] = 0x10
    pkt[1] = 0 // player
    writeU32LE(pkt, 2, 42)
    pkt[6] = 0x18 // run to target
    pkt[7] = 2 // targetType = object
    writeU32LE(pkt, 8, 99)
    writeU16LE(pkt, 12, 5010)
    writeU16LE(pkt, 14, 5020)

    const ev = decode0x10PlayerMoveToTarget(pkt)
    expect(ev).toEqual({
      type: 'UnitMove',
      source: 0x10,
      unitType: 0,
      id: 42,
      from: { x: 5010, y: 5020 },
      to: { x: 5010, y: 5020 },
      mode: 'run',
      moveType: 0x18,
      rawTargetType: 2,
      rawTargetId: 99,
      target: { unitType: 2, id: 99 },
    })

    const encoded = encodeTypedServerEventToS2cPackets(ev)
    expect(encoded).toHaveLength(1)
    expect(encoded[0]).toEqual(pkt)

    // Invalid targetType (>5) keeps rawTargetType verbatim, omits typed target ref, and still roundtrips
    const pktNonTarget = new Uint8Array(16)
    pktNonTarget[0] = 0x10
    pktNonTarget[1] = 0
    writeU32LE(pktNonTarget, 2, 42)
    pktNonTarget[6] = 0x13 // non-FHR hit
    pktNonTarget[7] = 0x09 // raw msg[0] > 5
    writeU32LE(pktNonTarget, 8, 0x1234)
    writeU16LE(pktNonTarget, 12, 5010)
    writeU16LE(pktNonTarget, 14, 5020)
    const evNonTarget = decode0x10PlayerMoveToTarget(pktNonTarget)
    expect(evNonTarget).toMatchObject({
      type: 'UnitMove',
      source: 0x10,
      moveType: 0x13,
      mode: 'walk',
      rawTargetType: 0x09,
      rawTargetId: 0x1234,
    })
    expect((evNonTarget as { target?: unknown }).target).toBeUndefined()
    expect(encodeTypedServerEventToS2cPackets(evNonTarget)).toEqual([pktNonTarget])

    // 0x10 with moveType=0x07 (stop) or unitType=1 (monster) still roundtrips losslessly as 0x10
    const pktStop = pkt.slice()
    pktStop[6] = 0x07
    expect(encodeTypedServerEventToS2cPackets(decode0x10PlayerMoveToTarget(pktStop))).toEqual([pktStop])
    const pktMon10 = pkt.slice()
    pktMon10[1] = 1
    expect(encodeTypedServerEventToS2cPackets(decode0x10PlayerMoveToTarget(pktMon10))).toEqual([pktMon10])

    expect(() => decode0x10PlayerMoveToTarget(new Uint8Array(15))).toThrow(RangeError)
    expect(() => decode0x10PlayerMoveToTarget(new Uint8Array(17))).toThrow(RangeError)
  })
})

describe('Wave C6 — resolveMoveMode (0x10 / 0x67 / 0x68) exact 1.13c 0x6FB82E68 table parity', () => {
  it('maps ONLY 0x14 to knockback, ONLY 0x17/0x18 to run, 0x07 to stop, and never misclassifies bit-1 cmds or 0x09/0x0E/0x0F/0x13', () => {
    expect(resolveMoveMode(0x14)).toBe('knockback')
    expect(resolveMoveMode(0x17)).toBe('run')
    expect(resolveMoveMode(0x18)).toBe('run')
    expect(resolveMoveMode(0x07)).toBe('stop')

    // Previously misclassified as 'knockback' (0x09=DD, 0x0E/0x0F=S2, 0x13=special)
    for (const nonKb of [0x09, 0x0e, 0x0f, 0x13]) {
      expect(resolveMoveMode(nonKb), `cmd 0x${nonKb.toString(16)} must not be knockback`).toBe('walk')
    }

    // Previously misclassified as 'run' due to `(rawMoveType & 0x02) !== 0`
    for (const nonRun of [0x02, 0x03, 0x06, 0x0a, 0x0b, 0x12, 0x16, 0x1a]) {
      expect(resolveMoveMode(nonRun), `cmd 0x${nonRun.toString(16)} must not be run`).toBe('walk')
    }

    // Walk commands
    expect(resolveMoveMode(0x00)).toBe('walk')
    expect(resolveMoveMode(0x01)).toBe('walk')
  })

  it('0x67 NPCMove and 0x68 NPCMoveToTarget apply corrected moveMode and preserve exact 7-dword npc.s layout', () => {
    const pkt67 = new Uint8Array(16)
    pkt67[0] = 0x67
    writeU32LE(pkt67, 1, 501)
    pkt67[5] = 0x0e // S2 (NOT knockback!)
    writeU16LE(pkt67, 6, 5100)
    writeU16LE(pkt67, 8, 5200)
    pkt67[10] = 1
    pkt67[11] = 2
    pkt67[12] = 3
    writeU16LE(pkt67, 13, 0xfff6) // -10 signed i16
    pkt67[15] = 4

    const ev67 = decode0x67NpcMove(pkt67)
    expect(ev67).toEqual({
      type: 'UnitMove',
      unitType: 1,
      id: 501,
      mode: 'walk',
      to: { x: 5100, y: 5200 },
      pathType: 3,
      velocityPercent: -10,
      npc: {
        opcode: 0x67,
        cmd: 0x0e,
        s: [5100, 5200, 1, 3, -10, 4, 2],
      },
    })

    const pkt68 = new Uint8Array(21)
    pkt68[0] = 0x68
    writeU32LE(pkt68, 1, 502)
    pkt68[5] = 0x06 // GH (bit 1 set, must NOT be 'run')
    writeU16LE(pkt68, 6, 5110)
    writeU16LE(pkt68, 8, 5210)
    pkt68[10] = 2 // object targetType
    writeU32LE(pkt68, 11, 777)
    pkt68[15] = 5
    pkt68[16] = 6
    pkt68[17] = 7
    writeU16LE(pkt68, 18, 0x0014) // +20
    pkt68[20] = 8

    const ev68 = decode0x68NpcMoveToTarget(pkt68)
    expect(ev68).toEqual({
      type: 'UnitMove',
      unitType: 1,
      id: 502,
      mode: 'walk',
      from: { x: 5110, y: 5210 },
      to: { x: 5110, y: 5210 },
      target: { unitType: 2, id: 777 },
      pathType: 7,
      velocityPercent: 20,
      npc: {
        opcode: 0x68,
        cmd: 0x06,
        s: [2, 777, 5, 7, 20, 8, 6],
        driftCheckAt: { x: 5110, y: 5210 },
      },
    })

    // Encoder class-of-bug fix: synthetic monster knockback encodes cmd 0x14 (KB), NEVER 0x0e (S2)
    const encKb67 = encodeTypedServerEventToS2cPackets({
      type: 'UnitMove',
      unitType: 1,
      id: 501,
      mode: 'knockback',
      to: { x: 5100, y: 5200 },
    })[0]!
    expect(encKb67[0]).toBe(0x67)
    expect(encKb67[5]).toBe(0x14)

    const encKb68 = encodeTypedServerEventToS2cPackets({
      type: 'UnitMove',
      unitType: 1,
      id: 502,
      mode: 'knockback',
      from: { x: 5100, y: 5200 },
      to: { x: 5100, y: 5200 },
      target: { unitType: 0, id: 1 },
    })[0]!
    expect(encKb68[0]).toBe(0x68)
    expect(encKb68[5]).toBe(0x14)
  })
})

describe('Wave C6 — 0x11 UnitOverlay, 0x18 / 0x95 HPMPUpdate, 0x51 AssignObject, 0x53 EnvironmentSync, 0x59 AssignPlayer', () => {
  it('0x11 decodes rawUnitType, id, and overlayIndex including 0x97/0x98 steal sounds and type-6 sentinel', () => {
    const pkt = new Uint8Array(8)
    pkt[0] = 0x11
    pkt[1] = 1
    writeU32LE(pkt, 2, 333)
    writeU16LE(pkt, 6, 0x97)
    expect(decode0x11UnitOverlay(pkt)).toEqual({
      type: 'UnitOverlay',
      rawUnitType: 1,
      id: 333,
      overlayIndex: 0x97,
    })

    const sentinel = new Uint8Array([0x11, 0x06, 0xff, 0xff, 0xff, 0xff, 0x98, 0x00])
    expect(decode0x11UnitOverlay(sentinel)).toEqual({
      type: 'UnitOverlay',
      rawUnitType: 6,
      id: 0xffffffff,
      overlayIndex: 0x98,
    })
    expect(() => decode0x11UnitOverlay(new Uint8Array(7))).toThrow(RangeError)
  })

  it('0x18 (15B) and 0x95 (13B) decode exact bitfield widths, length guards, and signed velocity (0x80 -> +128, 0x81 -> -127)', () => {
    const pkt18 = build0x18({
      life: 456,
      mana: 234,
      stamina: 120,
      lifeRegen: 33,
      manaRegen: 17,
      x: 5123,
      y: 5456,
      dxByte: 0x80,
      dyByte: 0x81,
    })
    expect(decode0x18LifeManaRegen(pkt18)).toEqual({
      type: 'LifeMana',
      life: 456,
      mana: 234,
      stamina: 120,
      lifeRegen: 33,
      manaRegen: 17,
      at: { x: 5123, y: 5456 },
      vx: 128,
      vy: -127,
    })
    expect(() => decode0x18LifeManaRegen(new Uint8Array(14))).toThrow(RangeError)

    const pkt95 = build0x95({
      life: 0,
      mana: 100,
      stamina: 50,
      x: 5000,
      y: 5001,
      dxByte: 0xff,
      dyByte: 0x7f,
    })
    expect(decode0x95LifeMana(pkt95)).toEqual({
      type: 'LifeMana',
      life: 0,
      mana: 100,
      stamina: 50,
      at: { x: 5000, y: 5001 },
      vx: -1,
      vy: 127,
    })
    expect(() => decode0x95LifeMana(new Uint8Array(12))).toThrow(RangeError)
  })

  it('0x51 enforces 14B length, sets source=0x51, preserves interactType & flags, and roundtrips via encoder', () => {
    const pkt = new Uint8Array(14)
    pkt[0] = 0x51
    pkt[1] = 2
    writeU32LE(pkt, 2, 88)
    writeU16LE(pkt, 6, 2) // shrine object classId
    writeU16LE(pkt, 8, 5040)
    writeU16LE(pkt, 10, 5050)
    pkt[12] = 0 // mode
    pkt[13] = 12 // interactType (Skill Shrine = 12 -> bits 0x04 | 0x08!)

    const ev = decode0x51AssignObject(pkt)
    expect(ev).toEqual({
      type: 'UnitAssign',
      source: 0x51,
      classId: 2,
      unit: {
        unitType: 2,
        id: 88,
        classId: 2,
        x: 5040,
        y: 5050,
        mode: 0,
        flags: 12,
        interactType: 12,
      },
    })
    expect(encodeTypedServerEventToS2cPackets(ev)).toEqual([pkt])
    expect(() => decode0x51AssignObject(new Uint8Array(13))).toThrow(RangeError)
  })

  it('0x53 decodes cycleIndex (u32@1), signed ticks (i32@5), and eclipse (u8@9)', () => {
    const pkt = new Uint8Array(10)
    pkt[0] = 0x53
    writeU32LE(pkt, 1, 3)
    writeU32LE(pkt, 5, 0xfffffffe) // -2
    pkt[9] = 1
    expect(decode0x53EnvironmentSync(pkt)).toEqual({
      type: 'EnvironmentSync',
      cycleIndex: 3,
      ticks: -2,
      eclipse: true,
    })
    pkt[9] = 0
    expect(decode0x53EnvironmentSync(pkt)).toEqual({
      type: 'EnvironmentSync',
      cycleIndex: 3,
      ticks: -2,
      eclipse: false,
    })
    expect(() => decode0x53EnvironmentSync(new Uint8Array(9))).toThrow(RangeError)
  })

  it('0x59 enforces 26B length, forwards ctx.encoding for fixedCString(16), sets source=0x59 and initial mode=5 (0x6FAC9275)', () => {
    const pkt = new Uint8Array(26)
    pkt[0] = 0x59
    writeU32LE(pkt, 1, 9)
    pkt[5] = 1 // Sorceress
    // GBK bytes for "法" = 0xB7, 0xA8; "师" = 0xCA, 0xA6
    pkt.set([0xb7, 0xa8, 0xca, 0xa6, 0x00], 6)
    writeU16LE(pkt, 22, 5011)
    writeU16LE(pkt, 24, 5022)

    const evGbk = decodeD2gsS2cPacket(pkt, { tables: getCanonicalItemDataTables(), encoding: 'gbk' })
    expect(evGbk).toEqual({
      type: 'UnitAssign',
      source: 0x59,
      classId: 1,
      unit: {
        unitType: 0,
        id: 9,
        classId: 1,
        name: '法师',
        x: 5011,
        y: 5022,
        mode: 5,
      },
    })

    // Direct call with UTF-8 encoding
    const pktUtf8 = new Uint8Array(26)
    pktUtf8[0] = 0x59
    writeU32LE(pktUtf8, 1, 10)
    pktUtf8[5] = 4
    const utf8Name = new TextEncoder().encode('暗黑')
    pktUtf8.set(utf8Name, 6)
    writeU16LE(pktUtf8, 22, 5030)
    writeU16LE(pktUtf8, 24, 5040)
    expect(decode0x59AssignPlayer(pktUtf8, 'utf-8')).toMatchObject({
      type: 'UnitAssign',
      source: 0x59,
      unit: { id: 10, name: '暗黑', mode: 5 },
    })

    expect(() => decode0x59AssignPlayer(new Uint8Array(25))).toThrow(RangeError)
  })
})

describe('Wave C6 — 0x69 / 0x6A / 0x6B / 0x6C / 0x6D monster life byte & layout parity', () => {
  it('resolveMonsterCmdLifePct matches D2Client.dll 0x6FAFDC70 exact rules for 0x06, 0x07, 0x08/0x09, and non-life cmds', () => {
    // 0x08 (DT) / 0x09 (DD) -> 0 unconditionally
    expect(resolveMonsterCmdLifePct(0x08, 0x40)).toBe(0)
    expect(resolveMonsterCmdLifePct(0x09, 0x00)).toBe(0)

    // 0x06 (GH, 0x6FAFE0B1..0x6FAFE0BF): low 7 bits; 0 -> undefined; 1 -> 1; >1 -> v+1 (0x7f -> 128)
    expect(resolveMonsterCmdLifePct(0x06, 0x00)).toBeUndefined()
    expect(resolveMonsterCmdLifePct(0x06, 0x80)).toBeUndefined()
    expect(resolveMonsterCmdLifePct(0x06, 0x01)).toBe(1)
    expect(resolveMonsterCmdLifePct(0x06, 0x81)).toBe(1)
    expect(resolveMonsterCmdLifePct(0x06, 0x02)).toBe(3)
    expect(resolveMonsterCmdLifePct(0x06, 0x60)).toBe(97)
    expect(resolveMonsterCmdLifePct(0x06, 0x7f)).toBe(128)
    expect(resolveMonsterCmdLifePct(0x06, 0xff)).toBe(128)

    // 0x07 (NU, 0x6FAFE8F2..0x6FAFE902): unmasked byte (0x80 = 128), 0 -> undefined
    expect(resolveMonsterCmdLifePct(0x07, 0x00)).toBeUndefined()
    expect(resolveMonsterCmdLifePct(0x07, 0x01)).toBe(1)
    expect(resolveMonsterCmdLifePct(0x07, 0x60)).toBe(96)
    expect(resolveMonsterCmdLifePct(0x07, 0x80)).toBe(128)

    // All other commands (attack/skill/knockback/sequence): s[2] is NOT life -> undefined
    for (const cmd of [0x00, 0x01, 0x04, 0x05, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x12, 0x14, 0x15, 0x17, 0x18]) {
      expect(resolveMonsterCmdLifePct(cmd, 50), `cmd 0x${cmd.toString(16)}`).toBeUndefined()
    }
  })

  it('0x69, 0x6A, 0x6B, and 0x6C share exact resolveMonsterCmdLifePct semantics (including 0x6C GH/NU lifePct!)', () => {
    // 0x69 SetNPCMode: cmd 0x06 param 0x7f -> 128; cmd 0x0a param 5 -> undefined
    const p69Gh = new Uint8Array(12)
    p69Gh[0] = 0x69
    writeU32LE(p69Gh, 1, 100)
    p69Gh[5] = 0x06
    writeU16LE(p69Gh, 6, 5100)
    writeU16LE(p69Gh, 8, 5200)
    p69Gh[10] = 0x7f
    p69Gh[11] = 2
    expect(decode0x69SetNpcMode(p69Gh)).toMatchObject({ lifePct: 128 })

    const p69A1 = p69Gh.slice()
    p69A1[5] = 0x0a
    p69A1[10] = 5
    expect((decode0x69SetNpcMode(p69A1) as { lifePct?: number }).lifePct).toBeUndefined()

    // 0x6A NPCAction: cmd 0x06 param 0x50 -> 81; cmd 0x0e param 10 -> undefined
    const p6a = new Uint8Array(12)
    p6a[0] = 0x6a
    writeU32LE(p6a, 1, 101)
    p6a[5] = 0x06
    p6a[6] = 0
    writeU32LE(p6a, 7, 1)
    p6a[11] = 0x50
    expect(decode0x6ANpcAction(p6a)).toMatchObject({ lifePct: 81 })

    const p6aSkill = p6a.slice()
    p6aSkill[5] = 0x0e
    p6aSkill[11] = 10
    expect((decode0x6ANpcAction(p6aSkill) as { lifePct?: number }).lifePct).toBeUndefined()

    // 0x6B NPCAction2: cmd 0x07 param 0x80 -> 128; cmd 0x14 param 7 -> undefined
    const p6b = new Uint8Array(16)
    p6b[0] = 0x6b
    writeU32LE(p6b, 1, 102)
    p6b[5] = 0x07
    writeU16LE(p6b, 6, 5100)
    writeU16LE(p6b, 8, 5200)
    p6b[10] = 0x80
    p6b[11] = 0
    writeU16LE(p6b, 12, 5101)
    writeU16LE(p6b, 14, 5201)
    expect(decode0x6BNpcAction2(p6b)).toMatchObject({ lifePct: 128 })

    const p6bKb = p6b.slice()
    p6bKb[5] = 0x14
    p6bKb[10] = 7
    expect((decode0x6BNpcAction2(p6bKb) as { lifePct?: number }).lifePct).toBeUndefined()

    // 0x6C NPCAttack: cmd 0x06 param 0x3f -> 64; cmd 0x07 param 0x80 -> 128; cmd 0x0a param 9 -> undefined
    const p6cGh = new Uint8Array(16)
    p6cGh[0] = 0x6c
    writeU32LE(p6cGh, 1, 103)
    p6cGh[5] = 0x06
    p6cGh[6] = 0
    writeU32LE(p6cGh, 7, 1)
    p6cGh[11] = 0x3f
    writeU16LE(p6cGh, 12, 5100)
    writeU16LE(p6cGh, 14, 5200)
    expect(decode0x6CNpcAttack(p6cGh)).toMatchObject({ lifePct: 64 })

    const p6cNu = p6cGh.slice()
    p6cNu[5] = 0x07
    p6cNu[11] = 0x80
    expect(decode0x6CNpcAttack(p6cNu)).toMatchObject({ lifePct: 128 })

    const p6cA1 = p6cGh.slice()
    p6cA1[5] = 0x0a
    p6cA1[11] = 9
    expect((decode0x6CNpcAttack(p6cA1) as { lifePct?: number }).lifePct).toBeUndefined()
  })

  it('0x6D NPCStop decodes 10B layout into cmd=7 and s=[x, y, life, 2, 0, 4, 0]', () => {
    const p6d = new Uint8Array(10)
    p6d[0] = 0x6d
    writeU32LE(p6d, 1, 104)
    writeU16LE(p6d, 5, 5150)
    writeU16LE(p6d, 7, 5250)
    p6d[9] = 0x80
    expect(decode0x6DNpcStop(p6d)).toEqual({
      type: 'UnitMove',
      unitType: 1,
      id: 104,
      to: { x: 5150, y: 5250 },
      mode: 'stop',
      npc: {
        opcode: 0x6d,
        cmd: 7,
        s: [5150, 5250, 0x80, 2, 0, 4, 0],
        driftCheckAt: { x: 5150, y: 5250 },
      },
    })
  })

  it('synthetic 0x69 GH (cmd=0x06) and 0x0C encode life byte per D2Game.dll 0x6FD1382E..0x6FD13839 (v>1 ? v-1 : v, bit 7 clear)', () => {
    // 0x69 cmd=0x06 (mode 3 = GH): 128->0x7f->128, 96->0x5f->96, 64->0x3f->64, 3->0x02->3, 2->0x01->1, 1->0x01->1, 0->0x00->undefined
    const cases: ReadonlyArray<readonly [number, number, number | undefined]> = [
      [128, 0x7f, 128],
      [96, 0x5f, 96],
      [64, 0x3f, 64],
      [3, 0x02, 3],
      [2, 0x01, 1],
      [1, 0x01, 1],
      [0, 0x00, undefined],
    ]
    for (const [lifePct, expectedWire, expectedDecoded] of cases) {
      const [pkt] = encodeTypedServerEventToS2cPackets({
        type: 'UnitMode',
        unitType: 1,
        id: 201,
        mode: 3, // MONMODE_GETHIT -> cmd 0x06
        at: { x: 5010, y: 5020 },
        lifePct,
      })
      expect(pkt[0]).toBe(0x69)
      expect(pkt[5]).toBe(0x06)
      expect(pkt[10]).toBe(expectedWire)
      expect(pkt[10]! & 0x80).toBe(0) // bit 7 reserved for flag 0x100
      const decoded = decodeD2gsS2cPacket(pkt) as { lifePct?: number }
      expect(decoded.lifePct).toBe(expectedDecoded)
    }

    // 0x69 cmd=0x07 (mode 1 = NU): raw unmasked 0..128 (128 -> 0x80 -> 128)
    const [pktNu] = encodeTypedServerEventToS2cPackets({
      type: 'UnitMode',
      unitType: 1,
      id: 202,
      mode: 1,
      at: { x: 5010, y: 5020 },
      lifePct: 128,
    })
    expect(pktNu[0]).toBe(0x69)
    expect(pktNu[5]).toBe(0x07)
    expect(pktNu[10]).toBe(0x80)
    expect((decodeD2gsS2cPacket(pktNu) as { lifePct?: number }).lifePct).toBe(128)

    // 0x69 non-life command (mode 4 = A1 -> cmd 0x0b): param byte must be 0
    const [pktA1] = encodeTypedServerEventToS2cPackets({
      type: 'UnitMode',
      unitType: 1,
      id: 203,
      mode: 4,
      at: { x: 5010, y: 5020 },
      lifePct: 99,
    })
    expect(pktA1[0]).toBe(0x69)
    expect(pktA1[10]).toBe(0)

    // Synthetic 0x0C without rawLife encodes 128 -> 0x7f (never 128 & 0x7f === 0)
    const [pkt0c] = encodeTypedServerEventToS2cPackets({
      type: 'UnitMode',
      source: 0x0c,
      unitType: 1,
      id: 204,
      hitClass: 0x11,
      lifePct: 128,
    })
    expect(pkt0c[0]).toBe(0x0c)
    expect(pkt0c[8]).toBe(0x7f)
  })

  it('losslessly roundtrips non-object 0x0E, 0x67/0x68 with cmd=0x07 (never downgraded to 0x6D), and non-object 0x51', () => {
    // Non-object 0x0E across player (0), monster (1), item (4)
    for (const [uType, id, eventCode, eventFlag, dwParam] of [
      [0, 7, 0x06, 0x10, 0x1388],
      [1, 0x50, 0x06, 0x00, 0x1388],
      [4, 0x1234, 0x02, 0x01, 0x0003],
    ] as const) {
      const pkt = new Uint8Array(12)
      pkt[0] = 0x0e
      pkt[1] = uType
      writeU32LE(pkt, 2, id)
      pkt[6] = eventCode
      pkt[7] = eventFlag
      writeU32LE(pkt, 8, dwParam)
      const decoded = decodeD2gsS2cPacket(pkt)
      expect(encodeTypedServerEventToS2cPackets(decoded)).toEqual([pkt])
    }

    // 0x67 with cmd=0x07 (mode: 'stop') stays 16B 0x67 with all trailing fields preserved
    const p67 = new Uint8Array(16)
    p67[0] = 0x67
    writeU32LE(p67, 1, 1)
    p67[5] = 0x07
    writeU16LE(p67, 6, 10)
    writeU16LE(p67, 8, 20)
    p67[10] = 0x32
    p67[11] = 0x11
    p67[12] = 0x04 // pathType
    writeU16LE(p67, 13, 0xffec) // -20 i16 velocityPercent
    p67[15] = 0x60 // s[5]
    const ev67 = decodeD2gsS2cPacket(p67)
    expect(ev67).toMatchObject({ mode: 'stop' })
    expect(encodeTypedServerEventToS2cPackets(ev67)).toEqual([p67])

    // 0x68 with cmd=0x07 (mode: 'stop') stays 21B 0x68 with target + drift + trailing fields preserved
    const p68 = new Uint8Array(21)
    p68[0] = 0x68
    writeU32LE(p68, 1, 1)
    p68[5] = 0x07
    writeU16LE(p68, 6, 10)
    writeU16LE(p68, 8, 20)
    p68[10] = 2 // object target
    writeU32LE(p68, 11, 77)
    p68[15] = 0x40 // b0F
    p68[16] = 0x22 // b10
    p68[17] = 0x05 // pathType
    writeU16LE(p68, 18, 0x001e) // +30 velocityPercent
    p68[20] = 0x55 // b14
    const ev68 = decodeD2gsS2cPacket(p68)
    expect(ev68).toMatchObject({ mode: 'stop' })
    expect(encodeTypedServerEventToS2cPackets(ev68)).toEqual([p68])

    // Non-object 0x51 (uType = 0, 1, 5) stays 14B 0x51 (never rewritten to 0x59 / 0xAC / 0x09)
    for (const uType of [0, 1, 5] as const) {
      const p51 = new Uint8Array(14)
      p51[0] = 0x51
      p51[1] = uType
      writeU32LE(p51, 2, 0x100 + uType)
      writeU16LE(p51, 6, 0x007b)
      writeU16LE(p51, 8, 5010)
      writeU16LE(p51, 10, 5020)
      p51[12] = 1
      p51[13] = 12
      const ev51 = decodeD2gsS2cPacket(p51)
      expect(encodeTypedServerEventToS2cPackets(ev51)).toEqual([p51])
    }
  })
})
