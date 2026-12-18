/**
 * Client Wave C6 — L2/L3 Unit Movement, Monster, Object & Player State Parity (v1.13c).
 *
 * Covers all 15 P2-B opcodes (`#2138`):
 * `0x0E, 0x10, 0x11, 0x18, 0x51, 0x53, 0x59, 0x67, 0x68, 0x69, 0x6A, 0x6B, 0x6C, 0x6D, 0x95`
 *
 * Ground truth: `D2Client.dll` (`0x6FB5F560`, `0x6FB5F4C0`, `0x6FB5DAA0`, `0x6FB5ECA0`,
 * `0x6FB5DF40`, `0x6FB575C0`, `0x6FAD46F0`, `0x6FAD5950`, `0x6FB5E9C0`, `0x6FB32FE0`,
 * `0x6FB5DF20`, `0x6FB57630`, `0x6FAC91E0`, `0x6FB5F460`, `0x6FB5F3F0`, `0x6FB5F390`,
 * `0x6FB5F340`, `0x6FB5F7C0`, `0x6FB5F750`, `0x6FB5F2B0`, `0x6FB5EBE0`).
 */
import { describe, expect, it } from 'vitest'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/index.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { MutableSelfPlayerState } from '../../src/client/world/self.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { CANONICAL_113C_SHRINES, SHRINE_CODE_TO_OVERLAYS_113C } from '../../src/common/world/objects-meta.ts'
import { OVERLAY_TXT_ROWS } from '../../src/common/data/overlay-txt-rows.ts'
import { resolveCharacterAnimSpeedParams } from '../../src/common/units/char-anim-speed.ts'
import { StatList } from '../../src/client/world/stat-list.ts'

if (typeof globalThis.window === 'undefined') {
  ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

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

function build0x0B(unitType: number, id: number): Uint8Array {
  const pkt = new Uint8Array(6)
  pkt[0] = 0x0b
  pkt[1] = unitType & 0xff
  writeU32LE(pkt, 2, id)
  return pkt
}

function build0x81(petType: number, classId: number, ownerId: number, mercId: number): Uint8Array {
  const pkt = new Uint8Array(20)
  pkt[0] = 0x81
  pkt[1] = petType & 0xff
  writeU16LE(pkt, 2, classId)
  writeU32LE(pkt, 4, ownerId)
  writeU32LE(pkt, 8, mercId)
  writeU32LE(pkt, 12, 1) // seed
  writeU32LE(pkt, 16, 1) // nameDword
  return pkt
}

function build0x7A(action: number, petType: number, classId: number, ownerId: number, petId: number): Uint8Array {
  const pkt = new Uint8Array(13)
  pkt[0] = 0x7a
  pkt[1] = action & 0xff
  pkt[2] = petType & 0xff
  writeU16LE(pkt, 3, classId)
  writeU32LE(pkt, 5, ownerId)
  writeU32LE(pkt, 9, petId)
  return pkt
}

function build0x0E(unitType: number, id: number, eventCode: number, eventFlag: number, dwParam: number): Uint8Array {
  const pkt = new Uint8Array(12)
  pkt[0] = 0x0e
  pkt[1] = unitType & 0xff
  writeU32LE(pkt, 2, id)
  pkt[6] = eventCode & 0xff
  pkt[7] = eventFlag & 0xff
  writeU32LE(pkt, 8, dwParam)
  return pkt
}

function build0x10(
  unitType: number,
  id: number,
  moveType: number,
  targetType: number,
  targetId: number,
  x: number,
  y: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x10
  pkt[1] = unitType & 0xff
  writeU32LE(pkt, 2, id)
  pkt[6] = moveType & 0xff
  pkt[7] = targetType & 0xff
  writeU32LE(pkt, 8, targetId)
  writeU16LE(pkt, 12, x)
  writeU16LE(pkt, 14, y)
  return pkt
}

function build0x11(rawUnitType: number, id: number, overlayIndex: number): Uint8Array {
  const pkt = new Uint8Array(8)
  pkt[0] = 0x11
  pkt[1] = rawUnitType & 0xff
  writeU32LE(pkt, 2, id)
  writeU16LE(pkt, 6, overlayIndex)
  return pkt
}

function build0x18(params: {
  life: number
  mana: number
  stamina: number
  lifeRegen: number
  manaRegen: number
  x: number
  y: number
  dxByte?: number
  dyByte?: number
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
  bw.writeBits((params.dxByte ?? 0) & 0xff, 8)
  bw.writeBits((params.dyByte ?? 0) & 0xff, 8)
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
  dxByte?: number
  dyByte?: number
}): Uint8Array {
  const bw = new BitWriter()
  bw.writeBits(0x95, 8)
  bw.writeBits(params.life & 0x7fff, 15)
  bw.writeBits(params.mana & 0x7fff, 15)
  bw.writeBits(params.stamina & 0x7fff, 15)
  bw.writeBits(params.x & 0xffff, 16)
  bw.writeBits(params.y & 0xffff, 16)
  bw.writeBits((params.dxByte ?? 0) & 0xff, 8)
  bw.writeBits((params.dyByte ?? 0) & 0xff, 8)
  const raw = bw.toUint8Array()
  const out = new Uint8Array(13)
  out.set(raw.subarray(0, 13))
  return out
}

function build0x51(
  id: number,
  classId: number,
  x: number,
  y: number,
  mode: number,
  interactType: number,
): Uint8Array {
  const pkt = new Uint8Array(14)
  pkt[0] = 0x51
  pkt[1] = 2
  writeU32LE(pkt, 2, id)
  writeU16LE(pkt, 6, classId)
  writeU16LE(pkt, 8, x)
  writeU16LE(pkt, 10, y)
  pkt[12] = mode & 0xff
  pkt[13] = interactType & 0xff
  return pkt
}

function build0x53(cycleIndex: number, ticks: number, eclipse: number): Uint8Array {
  const pkt = new Uint8Array(10)
  pkt[0] = 0x53
  writeU32LE(pkt, 1, cycleIndex >>> 0)
  writeU32LE(pkt, 5, ticks >>> 0)
  pkt[9] = eclipse & 0xff
  return pkt
}

function build0x59(id: number, classId: number, name: string, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(26)
  pkt[0] = 0x59
  writeU32LE(pkt, 1, id)
  pkt[5] = classId & 0xff
  const bytes = new TextEncoder().encode(name)
  pkt.set(bytes.subarray(0, 15), 6)
  writeU16LE(pkt, 22, x)
  writeU16LE(pkt, 24, y)
  return pkt
}

function build0x67(id: number, cmd: number, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x67
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  writeU16LE(pkt, 6, x)
  writeU16LE(pkt, 8, y)
  return pkt
}

function build0x68(
  id: number,
  cmd: number,
  curX: number,
  curY: number,
  targetType: number,
  targetId: number,
): Uint8Array {
  const pkt = new Uint8Array(21)
  pkt[0] = 0x68
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  writeU16LE(pkt, 6, curX)
  writeU16LE(pkt, 8, curY)
  pkt[10] = targetType & 0xff
  writeU32LE(pkt, 11, targetId)
  return pkt
}

function build0x69(id: number, cmd: number, x: number, y: number, param: number, b0b = 0): Uint8Array {
  const pkt = new Uint8Array(12)
  pkt[0] = 0x69
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  writeU16LE(pkt, 6, x)
  writeU16LE(pkt, 8, y)
  pkt[10] = param & 0xff
  pkt[11] = b0b & 0xff
  return pkt
}

function build0x6A(id: number, cmd: number, targetType: number, targetId: number, param: number): Uint8Array {
  const pkt = new Uint8Array(12)
  pkt[0] = 0x6a
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  pkt[6] = targetType & 0xff
  writeU32LE(pkt, 7, targetId)
  pkt[11] = param & 0xff
  return pkt
}

function build0x6B(
  id: number,
  cmd: number,
  tx: number,
  ty: number,
  param: number,
  b0b: number,
  curX: number,
  curY: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x6b
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  writeU16LE(pkt, 6, tx)
  writeU16LE(pkt, 8, ty)
  pkt[10] = param & 0xff
  pkt[11] = b0b & 0xff
  writeU16LE(pkt, 12, curX)
  writeU16LE(pkt, 14, curY)
  return pkt
}

function build0x6C(
  id: number,
  cmd: number,
  targetType: number,
  targetId: number,
  param: number,
  curX: number,
  curY: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x6c
  writeU32LE(pkt, 1, id)
  pkt[5] = cmd & 0xff
  pkt[6] = targetType & 0xff
  writeU32LE(pkt, 7, targetId)
  pkt[11] = param & 0xff
  writeU16LE(pkt, 12, curX)
  writeU16LE(pkt, 14, curY)
  return pkt
}

function build0x6D(id: number, x: number, y: number, life: number): Uint8Array {
  const pkt = new Uint8Array(10)
  pkt[0] = 0x6d
  writeU32LE(pkt, 1, id)
  writeU16LE(pkt, 5, x)
  writeU16LE(pkt, 7, y)
  pkt[9] = life & 0xff
  return pkt
}

function makeWorldWithSelf(areaId = 2, x = 5000, y = 5000): ClientWorld {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId })
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    source: 0x59,
    unit: { unitType: 0, id: 1, classId: 4, name: 'Hero', x, y, mode: 5 },
  })
  return world
}

describe('Wave C6 — 0x0E SetObjectState non-object 0x6FADA750 dispatch', () => {
  it('queues onto unit+0xd8 and dispatches item (0x6FB31D30), player (0x6FAC9830), monster (0x6FAFDC70), and missile/tile without RangeError on high dwParam', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // Item unit (unitType=4): only eventCode=2 sets mode & UNITFLAG_SELECTABLE (0x02)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 4, id: 70, classId: 1, x: 5005, y: 5005, mode: 3, flags: 0x10 },
    })
    const item = world.getUnit('item', 70)!
    world.apply(decodeD2gsS2cPacket(build0x0E(4, 70, 3, 1, 5))) // eventCode != 2 -> no-op on drain
    expect(item.queuedPackets).toHaveLength(1)
    world.tick(40)
    expect(item.mode).toBe(3)
    expect(item.flags).toBe(0x10)

    world.apply(decodeD2gsS2cPacket(build0x0E(4, 70, 2, 1, 5))) // eventCode=2, flag=1 -> mode=5, flags |= 0x02
    world.tick(40)
    expect(item.mode).toBe(5)
    expect(item.flags).toBe(0x12)

    world.apply(decodeD2gsS2cPacket(build0x0E(4, 70, 2, 0, 3))) // eventCode=2, flag=0 -> mode=3, flags &= ~0x02
    world.tick(40)
    expect(item.mode).toBe(3)
    expect(item.flags).toBe(0x10)

    // Player unit (unitType=0): eventCode=0x06 (GH) with dwParam=0x1388 (>19) transitions to PLRMODE_GETHIT (4), no throw
    world.apply(decodeD2gsS2cPacket(build0x59(2, 1, 'Sorc', 5010, 5010)))
    const remotePlayer = world.getUnit('player', 2)!
    world.apply(decodeD2gsS2cPacket(build0x0E(0, 2, 0x06, 0x01, 0x1388)))
    expect(() => world.tick(40)).not.toThrow()
    expect(remotePlayer.mode).toBe(4)

    // Unknown/non-mode player eventCode=0x02 with huge dwParam -> no-op, no throw
    world.apply(decodeD2gsS2cPacket(build0x0E(0, 2, 0x02, 0, 0x9999)))
    expect(() => world.tick(40)).not.toThrow()
    expect(remotePlayer.mode).toBe(4)

    // Monster unit (unitType=1): eventCode=0x06 (GH) with dwParam=0x1388 (>15) transitions to MONMODE_GETHIT (3), no throw
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 80, classId: 0, x: 5012, y: 5012, mode: 1, lifePct: 100 },
    })
    const mon = world.getUnit('monster', 80)!
    world.apply(decodeD2gsS2cPacket(build0x0E(1, 80, 0x06, 0, 0x1388)))
    expect(() => world.tick(40)).not.toThrow()
    expect(mon.mode).toBe(3)

    // Missing unit -> dropped without creating phantom
    world.apply(decodeD2gsS2cPacket(build0x0E(0, 9999, 0x06, 0, 1)))
    world.tick(40)
    expect(world.getUnit('player', 9999)).toBeUndefined()

    // Object unit (unitType=2): invalid eventCode still throws fatal on drain per 0x6FAD5CED
    world.apply(decodeD2gsS2cPacket(build0x51(90, 2, 5015, 5015, 0, 12)))
    world.apply(decodeD2gsS2cPacket(build0x0E(2, 90, 9, 0, 1)))
    expect(() => world.tick(40)).toThrow(/not 3 or 0x15/)
  })
})

describe('Wave C6 — 0x10 PlayerMoveToTarget parity (0x6FB5F4C0)', () => {
  it('drops lookup misses, preserves rawTargetType/Id through UnitMove normalizer, falls back to NU/TN on missing target (L2+L3), preserves monster targetType 0..5, and supports unit FIFO queue', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // 1. Lookup miss drops with NO phantom unit
    world.apply(decodeD2gsS2cPacket(build0x10(0, 999, 0x18, 1, 50, 5010, 5010)))
    expect(world.getUnit('player', 999)).toBeUndefined()

    // 2. Existing remote player chasing an existing object target (0x18 = run)
    world.apply(decodeD2gsS2cPacket(build0x59(2, 0, 'Ama', 5005, 5005)))
    world.apply(decodeD2gsS2cPacket(build0x51(77, 2, 5020, 5020, 0, 12)))
    const p2 = world.getUnit('player', 2)!
    world.apply(decodeD2gsS2cPacket(build0x10(0, 2, 0x18, 2, 77, 5005, 5005)))
    expect(p2.moveMode).toBe('run')
    expect(p2.mode).toBe(3)
    expect(p2.targetUnit).toEqual({ unitType: 2, id: 77 })

    // 3. Missing target on 0x10 (0x00 / 0x18) falls back to NU (1) outside town with moving=false
    world.apply(decodeD2gsS2cPacket(build0x10(0, 2, 0x00, 1, 8888, 5006, 5006)))
    expect(p2.mode).toBe(1)
    expect(p2.moving).toBe(false)
    expect(p2.targetUnit).toBeUndefined()

    // 4. Non-locomotion moveType (0x02) on 0x10 does NOT clobber mode into run
    p2.mode = 4
    world.apply(decodeD2gsS2cPacket(build0x10(0, 2, 0x02, 0, 0, 5006, 5006)))
    expect(p2.mode).toBe(4)

    // 5. rawTargetType (>5) and rawTargetId survive UnitMove normalizer (e.g., item 0x02 msg={flag=9, mode=5})
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 4, id: 71, classId: 1, x: 5005, y: 5005, mode: 3, flags: 0 },
    })
    const item71 = world.getUnit('item', 71)!
    world.apply(decodeD2gsS2cPacket(build0x10(4, 71, 2, 9, 5, 5005, 5005)))
    expect(item71.mode).toBe(5)
    expect(item71.flags).toBe(0x02)

    // 6. Monster targetType preserves exact 0..5 (object=2, never folded to monster=1)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 300, classId: 0, x: 5010, y: 5010, mode: 1, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(build0x10(1, 300, 0x00, 2, 77, 5010, 5010)))
    const npcUnit = world.npcMotion.getUnit(300)!
    expect(npcUnit.targetUnitType).toBe(2)
    expect(npcUnit.targetUnitId).toBe(77)

    // 7. Per-unit FIFO queue (deferUnitPackets113c = true) drains on world.tick(40)
    world.deferUnitPackets113c = true
    world.apply(decodeD2gsS2cPacket(build0x10(0, 2, 0x18, 2, 77, 5006, 5006)))
    expect(p2.queuedPackets).toHaveLength(1)
    expect(p2.mode).toBe(4) // deferred until tick
    world.tick(40)
    expect(p2.queuedPackets).toHaveLength(0)
    expect(p2.mode).toBe(3)
    expect(p2.moveMode).toBe('run')

    // 8. OnlineSession (L2): missing target on 0x10 preserves NU/TN fallback instead of overwriting to RN (3)
    const session = new OnlineSession()
    session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    session.handleS2cPacket(build0x59(1, 4, 'Barb', 5000, 5000))
    session.handleS2cPacket(build0x0B(0, 1))
    session.handleS2cPacket(build0x59(2, 0, 'Ama', 5010, 5010))
    session.handleS2cPacket(build0x10(0, 2, 0x18, 1, 99999, 5010, 5010))
    const sessionP2 = session.world.getUnit('player', 2)!
    expect(sessionP2.mode).toBe(1)
    expect(sessionP2.moving).toBe(false)
  })
})

describe('Wave C6 — 0x11 UnitOverlay inline steal sound triggers (0x6FB5DAA0)', () => {
  it('emits 0x18C (396) for overlay 0x97 (steallife), 0x18D (397) for 0x98 (stealmana), and ignores out-of-range indices', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)
    world.drainWorldSoundRequests()

    // 0x97 (151 steallife) -> sound 0x18C (396)
    world.apply(decodeD2gsS2cPacket(build0x11(0, 1, 0x97)))
    const reqsLife = world.drainWorldSoundRequests()
    expect(reqsLife.some((r) => r.soundId === 0x18c && r.unit?.id === 1)).toBe(true)

    // 0x98 (152 stealmana) -> sound 0x18D (397)
    world.apply(decodeD2gsS2cPacket(build0x11(0, 1, 0x98)))
    const reqsMana = world.drainWorldSoundRequests()
    expect(reqsMana.some((r) => r.soundId === 0x18d && r.unit?.id === 1)).toBe(true)

    // Regular overlay (e.g. 1) -> no hardcoded steal sound
    world.apply(decodeD2gsS2cPacket(build0x11(0, 1, 1)))
    const reqsOther = world.drainWorldSoundRequests()
    expect(reqsOther.some((r) => r.soundId === 0x18c || r.soundId === 0x18d)).toBe(false)

    // Out-of-range overlayIndex >= OVERLAY_TXT_ROWS.length -> rejected cleanly
    const selfUnit = world.getUnit('player', 1)!
    const countBefore = selfUnit.overlays.length
    world.apply(decodeD2gsS2cPacket(build0x11(0, 1, OVERLAY_TXT_ROWS.length)))
    expect(selfUnit.overlays.length).toBe(countBefore)
    expect(world.drainWorldSoundRequests()).toHaveLength(0)

    // Type 6 sentinel -> ignored cleanly
    world.apply(decodeD2gsS2cPacket(build0x11(6, 0xffffffff, 0x97)))
    expect(world.drainWorldSoundRequests()).toHaveLength(0)
  })
})

describe('Wave C6 — 0x18 HPMPUpdate & 0x95 HPMPPotUpdate stat mirroring and drift ordering', () => {
  it('mirrors all 5 stats (6, 8, 10, 74, 26) onto selfUnit, writes stat 6=0 unconditionally on life=0, runs 0x6FADA1B0 uniformly during movement skills, skips on 0/dead/0x10000, and revives 17->5 after drift check', () => {
    const session = new OnlineSession()
    const world = session.world
    session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    session.handleS2cPacket(build0x59(1, 4, 'Barb', 5000, 5000))
    session.handleS2cPacket(build0x0B(0, 1))
    session.predictor.setPosition(5000, 5000)

    const selfUnit = world.getUnit('player', 1)!
    // 1. 0x18 mirrors stats 6, 8, 10 (<<8) and 74, 26 onto BOTH self and selfUnit, and never hard-overwrites selfUnit.x/y in OnlineSession
    session.handleS2cPacket(
      build0x18({
        life: 320,
        mana: 145,
        stamina: 95,
        lifeRegen: 22,
        manaRegen: 11,
        x: 5002,
        y: 5003,
        dxByte: 0x04,
        dyByte: 0xfc, // -4
      }),
    )
    expect(selfUnit.stats.get(6)).toBe(320 << 8)
    expect(selfUnit.stats.get(8)).toBe(145 << 8)
    expect(selfUnit.stats.get(10)).toBe(95 << 8)
    expect(selfUnit.stats.get(74)).toBe(22)
    expect(selfUnit.stats.get(26)).toBe(11)
    expect(world.self.stats.get(6)).toBe(320 << 8)
    expect(world.self.stats.get(8)).toBe(145 << 8)
    expect(world.self.stats.get(10)).toBe(95 << 8)
    // OnlineSession uses predictor/drift check, not blind hard overwrite
    expect(selfUnit.x).toBe(5000)
    expect(selfUnit.y).toBe(5000)
    expect(world.lastSelfDriftCheck?.serverX).toBe(5002)
    expect(world.lastSelfDriftCheck?.serverY).toBe(5003)
    expect(world.lastSelfDriftCheck?.targetX).toBe(5006)
    expect(world.lastSelfDriftCheck?.targetY).toBe(4999)

    // 2. Movement skill active (Whirlwind skillId=151) does NOT bypass 0x6FADA1B0 drift check
    selfUnit.castState = { skillId: 151, targetX: 5000, targetY: 5000, mode: 18, startedAtMs: 0, untilMs: 99999 }
    session.handleS2cPacket(build0x95({ life: 310, mana: 142, stamina: 92, x: 5004, y: 5005 }))
    expect(world.lastSelfDriftCheck?.serverX).toBe(5004)
    expect(world.lastSelfDriftCheck?.serverY).toBe(5005)
    selfUnit.castState = undefined

    // 3. 0x95 with life=0 unconditionally sets stat 6=0 even from sub-integer 1/256 HP, without marking living player dead; leaves 74/26 intact
    world.self.stats.set(6, 1)
    selfUnit.stats.set(6, 1)
    session.handleS2cPacket(build0x95({ life: 0, mana: 140, stamina: 90, x: 5001, y: 5002 }))
    expect(world.self.stats.get(6)).toBe(0)
    expect(selfUnit.stats.get(6)).toBe(0)
    expect(selfUnit.stats.get(8)).toBe(140 << 8)
    expect(selfUnit.stats.get(10)).toBe(90 << 8)
    expect(selfUnit.stats.get(74)).toBe(22)
    expect(selfUnit.stats.get(26)).toBe(11)
    expect(world.isSelfDead).toBe(false)

    // 4. Zero X or zero Y skips drift check (0x6FADA1B7 / 0x6FADA1C5: x==0 || y==0 -> ret)
    const prevDrift = world.lastSelfDriftCheck
    session.handleS2cPacket(build0x95({ life: 100, mana: 100, stamina: 80, x: 0, y: 5005 }))
    expect(world.lastSelfDriftCheck).toBe(prevDrift)
    session.handleS2cPacket(build0x95({ life: 100, mana: 100, stamina: 80, x: 5005, y: 0 }))
    expect(world.lastSelfDriftCheck).toBe(prevDrift)

    // 5. UNITFLAG_DEAD (0x10000) skips drift check (0x6FADA1CE)
    selfUnit.flags = (selfUnit.flags | 0x10000) >>> 0
    session.handleS2cPacket(build0x95({ life: 100, mana: 100, stamina: 80, x: 5077, y: 5077 }))
    expect(world.lastSelfDriftCheck).toBe(prevDrift)
    selfUnit.flags = (selfUnit.flags & ~0x10000) >>> 0

    // 6. Dead player (mode 17): drift check runs BEFORE mode 17 -> 5 revive, so drift check is skipped while revive still fires!
    selfUnit.mode = 17
    selfUnit.dead = true
    const driftBeforeDead = world.lastSelfDriftCheck
    session.handleS2cPacket(build0x95({ life: 250, mana: 100, stamina: 80, x: 5099, y: 5099 }))
    expect(world.lastSelfDriftCheck).toBe(driftBeforeDead)
    expect(selfUnit.mode).toBe(5)
    expect(selfUnit.dead).toBe(false)
    expect(world.isSelfDead).toBe(false)
  })
})

describe('Wave C6 — 0x51 AssignObject replacement, monster-only rank gating & 0x6FAD46F0 shrine init', () => {
  it('replaces existing object cleanly, never sets monster rank flags from interactType, and runs 0x6FAD46F0 shrine init/clear', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // 1. Assign Skill Shrine (classId=2, interactType=12 -> bits 0x04 | 0x08) in mode 0
    world.apply(decodeD2gsS2cPacket(build0x51(55, 2, 5010, 5010, 0, 12)))
    const shrine = world.getUnit('object', 55)!
    expect(shrine.isChampion).toBeUndefined()
    expect(shrine.isUnique).toBeUndefined()
    expect(shrine.isSuperUnique).toBeUndefined()
    expect(shrine.isMinion).toBeUndefined()
    // updateFromSnapshot with monster-rank flag bits also never marks objects as champion/unique
    shrine.updateFromSnapshot({ unitType: 2, id: 55, classId: 2, x: 5010, y: 5010, flags: 0x1e })
    expect(shrine.isChampion).toBeUndefined()
    expect(shrine.isUnique).toBeUndefined()
    expect(shrine.isSuperUnique).toBeUndefined()
    expect(shrine.isMinion).toBeUndefined()
    expect(shrine.shrineType).toBe(12)
    expect(shrine.shrineRecord).toEqual(CANONICAL_113C_SHRINES[12])
    const expectedPair = SHRINE_CODE_TO_OVERLAYS_113C[12]!
    expect(shrine.overlays.some((o) => o.token === expectedPair.icon)).toBe(true)
    expect(shrine.overlays.some((o) => o.token === expectedPair.shimmer)).toBe(true)

    // 2. Activating shrine via 0x0E eventCode=3 -> mode 2 clears mode-0 shrine overlays on tick drain (0x6FAD5A24)
    world.apply(decodeD2gsS2cPacket(build0x0E(2, 55, 3, 0, 2)))
    world.tick(40)
    expect(shrine.mode).toBe(2)
    expect(shrine.overlays.some((o) => o.token === expectedPair.icon)).toBe(false)
    expect(shrine.overlays.some((o) => o.token === expectedPair.shimmer)).toBe(false)

    // 3. Reassigning same object ID via 0x51 replaces the ClientUnit cleanly (zero stale states/stats/overlays, accepts (0,0))
    shrine.states.add(5)
    shrine.stats.set(12, 99)
    shrine.objectLoopSoundId = 123
    world.drainWorldSoundRequests()
    world.apply(decodeD2gsS2cPacket(build0x51(55, 2, 0, 0, 0, 2))) // shrine code 2 = Health Shrine (no overhead icon in 6..15)
    const replaced = world.getUnit('object', 55)!
    expect(replaced).not.toBe(shrine)
    expect(replaced.x).toBe(0)
    expect(replaced.y).toBe(0)
    expect(replaced.states.has(5)).toBe(false)
    expect(replaced.stats.has(12)).toBe(false)
    expect(replaced.shrineType).toBe(2)
    expect(replaced.shrineRecord).toEqual(CANONICAL_113C_SHRINES[2])
    expect(replaced.overlays).toHaveLength(0)
    const soundReqs = world.drainWorldSoundRequests()
    expect(soundReqs.some((r) => r.kind === 'unit-loop-stop' && r.unit?.id === 55)).toBe(true)
  })
})

describe('Wave C6 — 0x53 EnvironmentSync triggers 0x6FB32FE0 equipment & light radius recalculation', () => {
  it('invokes world.recalcSelfEquipment() and bumps localPlayer.equipmentRecalcSeq after refreshing EnvEffects', () => {
    const session = new OnlineSession()
    session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    session.handleS2cPacket(build0x59(1, 4, 'Barb', 5000, 5000))
    session.handleS2cPacket(build0x0B(0, 1))
    const localPlayer = session.world.getUnit('player', 1)!
    const worldSeqBefore = session.world.equipmentRecalcSeq
    const unitSeqBefore = localPlayer.equipmentRecalcSeq
    session.handleS2cPacket(build0x53(2, 1000, 0))
    expect(session.world.equipmentRecalcSeq).toBe(worldSeqBefore + 1)
    expect(localPlayer.equipmentRecalcSeq).toBe(unitSeqBefore + 1)
  })
})

describe('Wave C6 — 0x59 AssignPlayer init stats (67/68/69=100), mode=5, full replacement & speed invariance', () => {
  it('initializes mode=5 and stats 67/68/69=100, replaces unit on same-ID 0x59, preserves naked speeds, and strips base 100 accurately for slow/selfStats deltas', () => {
    const world = makeWorldWithSelf(1, 5000, 5000)
    const selfUnit = world.getUnit('player', 1)!
    expect(selfUnit.mode).toBe(5)
    expect(selfUnit.stats.getBase(67)).toBe(100)
    expect(selfUnit.stats.getBase(68)).toBe(100)
    expect(selfUnit.stats.getBase(69)).toBe(100)
    expect(world.self.stats.getBase(67)).toBe(100)
    expect(world.self.stats.getBase(68)).toBe(100)
    expect(world.self.stats.getBase(69)).toBe(100)

    // Base 100 stats must NOT inflate walk/run speed or add phantom +100% IAS
    const walkParams = resolveCharacterAnimSpeedParams(4, 'wl', {
      unitStats: selfUnit.stats,
      selfStats: world.self.stats,
    })
    const walkParamsBaseline = resolveCharacterAnimSpeedParams(4, 'wl', {})
    const runParams = resolveCharacterAnimSpeedParams(4, 'rn', {
      unitStats: selfUnit.stats,
      selfStats: world.self.stats,
    })
    const runParamsBaseline = resolveCharacterAnimSpeedParams(4, 'rn', {})
    expect(walkParams.velocityPercent).toBe(walkParamsBaseline.velocityPercent)
    expect(walkParams.stepSpeed256).toBe(walkParamsBaseline.stepSpeed256)
    expect(runParams.velocityPercent).toBe(runParamsBaseline.velocityPercent)
    expect(runParams.stepSpeed256).toBe(runParamsBaseline.stepSpeed256)
    expect(runParams.velocityPercent!).toBeGreaterThan(walkParams.velocityPercent!)

    const atkWithBase100 = resolveCharacterAnimSpeedParams(4, 'a1', {
      weaponCode: 'hax',
      unitStats: selfUnit.stats,
      selfStats: world.self.stats,
    })
    const atkWithoutStats = resolveCharacterAnimSpeedParams(4, 'a1', {
      weaponCode: 'hax',
    })
    expect(atkWithBase100.skillIas).toBe(0)
    expect(atkWithBase100.effRate).toBe(atkWithoutStats.effRate)
    expect(world.getSelfMoveVelocityModifiers()).toMatchObject({
      fasterRunWalkPercent: 0,
      skillVelocityPercent: 0,
      armorSpeedPenaltyPercent: 0,
      slowPercent: 0,
    })

    // -100 slow debuff on base 100 (total=0) must still yield -100 delta, NOT 0
    const slowedStats = new StatList()
    slowedStats.set(67, 100, 0)
    slowedStats.set(68, 100, 0)
    slowedStats.setStateStats(60, [
      { statId: 67, value: -100, param: 0 },
      { statId: 68, value: -100, param: 0 },
    ])
    const slowedAtk = resolveCharacterAnimSpeedParams(4, 'a1', { unitStats: slowedStats })
    expect(slowedAtk.skillIas).toBe(-100)
    const slowedWalk = resolveCharacterAnimSpeedParams(4, 'wl', { unitStats: slowedStats })
    expect(slowedWalk.velocityPercent).toBe(25) // floored at 25%

    // Untouched unitStats base=100 must NOT shadow a +35 selfStats buff (e.g. Fanaticism / Vigor)
    const buffedSelfStats = new StatList()
    buffedSelfStats.set(67, 100, 0)
    buffedSelfStats.set(68, 100, 0)
    buffedSelfStats.setStateStats(49, [
      { statId: 67, value: 35, param: 0 },
      { statId: 68, value: 35, param: 0 },
    ])
    const buffedAtk = resolveCharacterAnimSpeedParams(4, 'a1', {
      unitStats: selfUnit.stats,
      selfStats: buffedSelfStats,
    })
    expect(buffedAtk.skillIas).toBe(35)
    const buffedWalk = resolveCharacterAnimSpeedParams(4, 'wl', {
      unitStats: selfUnit.stats,
      selfStats: buffedSelfStats,
    })
    expect(buffedWalk.velocityPercent).toBe(135)

    // Same-ID 0x59 replaces remote player cleanly (zero stale states/stats/overlays, mode=5 outside town too)
    world.areaId = 2
    world.apply(decodeD2gsS2cPacket(build0x59(2, 1, 'Sorc', 5010, 5010)))
    const p2Old = world.getUnit('player', 2)!
    expect(p2Old.mode).toBe(5)
    p2Old.states.add(11)
    p2Old.stats.set(12, 55)
    world.apply(decodeD2gsS2cPacket(build0x59(2, 3, 'Pala', 5020, 5020)))
    const p2New = world.getUnit('player', 2)!
    expect(p2New).not.toBe(p2Old)
    expect(p2New.classId).toBe(3)
    expect(p2New.name).toBe('Pala')
    expect(p2New.mode).toBe(5)
    expect(p2New.states.has(11)).toBe(false)
    expect(p2New.stats.has(12)).toBe(false)
    expect(p2New.stats.getBase(67)).toBe(100)
    expect(p2New.stats.getBase(68)).toBe(100)
    expect(p2New.stats.getBase(69)).toBe(100)
  })
})

describe('Wave C6 — 0x67..0x6D monster movement, Sanctuary gating, target extraction, missile XY & stat 0x148', () => {
  it('0x67/0x68: Sanctuary knockback FX fires ONLY on cmd 0x14, NEVER on 0x09/0x0E/0x0F/0x13', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)
    ;(world.self.states as Set<number>).add(47) // Sanctuary aura active on player
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 400, classId: 0, x: 5005, y: 5005, mode: 1, lifePct: 128 },
    })
    const skel = world.getUnit('monster', 400)!

    // 0x67 cmd 0x0E (S2) & 0x68 cmd 0x0F (S2) must NOT trigger Sanctuary overlay or sanctuarybolt
    world.apply(decodeD2gsS2cPacket(build0x67(400, 0x0e, 5008, 5008)))
    world.apply(decodeD2gsS2cPacket(build0x68(400, 0x0f, 5005, 5005, 0, 1)))
    expect(skel.overlays.some((o) => o.token === 'cast_undead')).toBe(false)
    expect(world.getUnitsByType('missile').some((m) => m.missileKey === 'sanctuarybolt')).toBe(false)

    // 0x67 cmd 0x14 (KB) MUST trigger Sanctuary overlay & sanctuarybolt
    world.apply(decodeD2gsS2cPacket(build0x67(400, 0x14, 5012, 5012)))
    expect(skel.overlays.some((o) => o.token === 'cast_undead')).toBe(true)
    expect(world.getUnitsByType('missile').some((m) => m.missileKey === 'sanctuarybolt')).toBe(true)
  })

  it('0x69..0x6C: non-life cmds preserve merc/pet lifePct, 0x6C GH/NU syncs merc lifePct, 0x6A/0x6C extract valid target 0..5, and 0x69/0x6B pass target XY to missile spawn', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // Register a merc (unitId 500) via 0x81 and a pet (unitId 505) via 0x7A, both at lifePct = 100
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 500, classId: 271, x: 5004, y: 5004, mode: 1, lifePct: 100 },
    })
    world.apply(decodeD2gsS2cPacket(build0x81(7, 271, 1, 500)))
    expect(world.merc?.lifePct).toBe(100)

    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 505, classId: 363, x: 5006, y: 5006, mode: 1, lifePct: 100 },
    })
    world.apply(decodeD2gsS2cPacket(build0x7A(1, 1, 363, 1, 505)))
    expect(world.pets.get(505)?.lifePct).toBe(100)

    // Non-life commands (0x69 cmd 0x0B A1-XY, 0x6A cmd 0x0F S2-target, 0x6B cmd 0x0E S2-XY) MUST NOT overwrite merc/pet lifePct!
    world.apply(decodeD2gsS2cPacket(build0x69(500, 0x0b, 5010, 5010, 5)))
    world.apply(decodeD2gsS2cPacket(build0x6A(505, 0x0f, 0, 1, 7)))
    world.apply(decodeD2gsS2cPacket(build0x6B(500, 0x0e, 5010, 5010, 9, 0, 5004, 5004)))
    expect(world.merc?.lifePct).toBe(100)
    expect(world.pets.get(505)?.lifePct).toBe(100)

    // 0x6C cmd 0x06 (GH) with paramByte=0xC0 (bit7=1, low7=64 -> 65 via v+1) MUST sync merc.lifePct=65 & monsterData17 bit 0!
    world.apply(decodeD2gsS2cPacket(build0x6C(500, 0x06, 0, 1, 0xc0, 5004, 5004)))
    expect(world.merc?.lifePct).toBe(65)
    expect(world.npcMotion.getUnit(500)!.monsterData17 & 0x01).toBe(1)

    // 0x6C cmd 0x07 (NU) with paramByte=0x80 (128) MUST sync pet.lifePct=128
    world.apply(decodeD2gsS2cPacket(build0x6C(505, 0x07, 0, 1, 0x80, 5006, 5006)))
    expect(world.pets.get(505)?.lifePct).toBe(128)

    // 0x6A with valid target (player 1) extracts targetUnit & aims mode-4 missile toward player 1
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 501, classId: 160, x: 5010, y: 5010, mode: 1, lifePct: 128 },
    })
    const archer = world.getUnit('monster', 501)!
    world.apply(decodeD2gsS2cPacket(build0x6A(501, 0x0a, 0, 1, 0)))
    expect(archer.targetUnit).toEqual({ unitType: 'player', id: 1 })
    const missilesAfter6A = world.getUnitsByType('missile')
    expect(missilesAfter6A.some((m) => m.missileKey === 'cr_arrow1')).toBe(true)

    // 0x6C with invalid targetType (>5) MUST clear stale targetUnit and NEVER fold to 'object' (2)
    world.apply(decodeD2gsS2cPacket(build0x6C(501, 0x0a, 9, 42, 0, 5010, 5010)))
    expect(archer.targetUnit).toBeUndefined()

    // 0x69 and 0x6B pass (s[0], s[1]) target XY to spawnMonsterModeMissile
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 502, classId: 160, x: 5010, y: 5010, mode: 1, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(build0x69(502, 0x0b, 5040, 5025, 0)))
    const m69 = world.getUnitsByType('missile').find((m) => m.ownerId === 502)
    expect(m69).toBeDefined()
    expect(m69?.targetX).toBe(5040)
    expect(m69?.targetY).toBe(5025)

    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 503, classId: 160, x: 5010, y: 5010, mode: 1, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(build0x6B(503, 0x0b, 5055, 5035, 0, 0, 5010, 5010)))
    const m6b = world.getUnitsByType('missile').find((m) => m.ownerId === 503)
    expect(m6b).toBeDefined()
    expect(m6b?.targetX).toBe(5055)
    expect(m6b?.targetY).toBe(5035)
  })

  it('0x6D NPCStop increments stat 0x148 (328, pierce_idx) on both ClientUnit and NpcMotionUnit and does not roll back monster castState', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 600, classId: 0, x: 5010, y: 5020, mode: 4, lifePct: 128 },
    })
    const mon = world.getUnit('monster', 600)!
    const npcUnit = world.npcMotion.getUnit(600)!
    const init148 = (5010 + 5020) & 0xffff
    expect(mon.stats.get(0x148, 0)).toBe(init148)
    expect(npcUnit.stat148).toBe(init148)

    // Give monster a fresh active castState — 0x6D must NOT roll back Neutral mode (no preserveActiveCast override on monsters)
    mon.castState = {
      skillId: 47,
      targetX: 5000,
      targetY: 5000,
      mode: 4,
      startedAtMs: 1000,
      untilMs: 2000,
    }
    world.apply(decodeD2gsS2cPacket(build0x6D(600, 5010, 5020, 128)), 1050)
    expect(mon.stats.get(0x148, 0)).toBe(init148 + 1)
    expect(npcUnit.stat148).toBe(init148 + 1)
    expect(mon.mode).toBe(1) // MONMODE_NEUTRAL (not rolled back to 4!)

    // Second 0x6D uses BASE stat 0x148 (D2Common.#10587), ignoring any non-base state delta on 0x148
    mon.stats.setStateStats(99, [{ statId: 0x148, value: 50, param: 0 }])
    world.apply(decodeD2gsS2cPacket(build0x6D(600, 5010, 5020, 128)), 1100)
    expect(mon.stats.getBase(0x148, 0)).toBe(init148 + 2)
    expect(npcUnit.stat148).toBe(init148 + 2)

    // Dead monster (mode=12, lifePct=0) receiving 0x6D with life=0 STILL increments base stat 0x148 unconditionally
    world.apply(decodeD2gsS2cPacket(build0x69(600, 0x09, 5010, 5020, 0)), 1150)
    expect(mon.dead).toBe(true)
    expect(mon.mode).toBe(12)
    expect(mon.stats.get(6, 0)).toBe(0)
    world.apply(decodeD2gsS2cPacket(build0x6D(600, 5010, 5020, 0)), 1200)
    expect(mon.dead).toBe(true)
    expect(mon.stats.getBase(0x148, 0)).toBe(init148 + 3)
    expect(npcUnit.stat148).toBe(init148 + 3)

    // Explicit stop-resurrect (life > 0) increments stat 0x148 by exactly +1 (no double-increment)
    world.apply(decodeD2gsS2cPacket(build0x6D(600, 5010, 5020, 64)), 1250)
    expect(mon.dead).toBe(false)
    expect(mon.stats.getBase(0x148, 0)).toBe(init148 + 4)
    expect(npcUnit.stat148).toBe(init148 + 4)
    expect(mon.stats.get(6, 0)).toBe(64 << 8)
  })

  it('0x67..0x6C cmd=0x13 reads s[0]/s[1] without clearing castState or throwing on mode 16, cmd=0x14 syncs merc/pet/stat6 from s[5], and 0x6A s[1]=0 clears targetUnit', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // Regular monster (700), own merc (701), and own pet (702)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 700, classId: 0, x: 5010, y: 5010, mode: 4, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 701, classId: 271, x: 5004, y: 5004, mode: 4, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(build0x81(7, 271, 1, 701)))
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 702, classId: 363, x: 5006, y: 5006, mode: 4, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(build0x7A(1, 1, 363, 1, 702)))

    const mon = world.getUnit('monster', 700)!
    const mercUnit = world.getUnit('monster', 701)!

    // 1. 0x67 cmd=0x14 (KB) with s[5] = 0x50 (80) syncs unit.lifePct, non-merc stat 6, merc, and pet
    const p67KbMerc = build0x67(701, 0x14, 5008, 5008)
    p67KbMerc[10] = 3 // s[2] distance (NOT life)
    p67KbMerc[15] = 0x50 // s[5] = 80
    world.apply(decodeD2gsS2cPacket(p67KbMerc))
    expect(mercUnit.lifePct).toBe(80)
    expect(world.merc?.lifePct).toBe(80)

    const p68KbPet = build0x68(702, 0x14, 5006, 5006, 0, 1)
    p68KbPet[15] = 3 // s[2]
    p68KbPet[20] = 0x80 // s[5] = 128 (unmasked!)
    world.apply(decodeD2gsS2cPacket(p68KbPet))
    expect(world.pets.get(702)?.lifePct).toBe(128)

    const p67KbMon = build0x67(700, 0x14, 5012, 5012)
    p67KbMon[15] = 0x50
    world.apply(decodeD2gsS2cPacket(p67KbMon))
    expect(mon.lifePct).toBe(80)
    expect(mon.stats.get(6, 0)).toBe(80 << 8)

    // 2. 0x67 cmd=0x13 (non-FHR hit): s[0]=0x22 (hitClass), s[1]=0xB0 (bit7=1, low7=48->49), s[2]=0x05, s[6]=0x77
    mon.castState = { skillId: 47, targetX: 5000, targetY: 5000, mode: 4, startedAtMs: 1000, untilMs: 2500 }
    mon.targetUnit = { unitType: 'player', id: 1 }
    const p67Hit13 = build0x67(700, 0x13, 0x22, 0xb0)
    p67Hit13[10] = 0x05 // s[2] must be ignored
    p67Hit13[11] = 0x77 // s[6] must be ignored
    world.apply(decodeD2gsS2cPacket(p67Hit13), 1100)
    expect(mon.hitClass).toBe(0x22)
    expect((mon.monsterData17 ?? 0) & 0x01).toBe(1)
    expect(mon.lifePct).toBe(49)
    expect(mon.stats.get(6, 0)).toBe(49 << 8)
    expect(mon.castState).toBeDefined()
    expect(mon.targetUnit).toEqual({ unitType: 'player', id: 1 })

    // 0x67 cmd=0x13 also syncs merc/pet from s[1]
    const p67Hit13Merc = build0x67(701, 0x13, 0x11, 0x3f) // low7=63 -> 64
    world.apply(decodeD2gsS2cPacket(p67Hit13Merc), 1120)
    expect(world.merc?.lifePct).toBe(64)

    // 3. 0x69..0x6C cmd=0x13 (mode 16) and cmd=0x02/0x03 (mode 16) & cmd=0x19 never throw RangeError
    expect(() => world.apply(decodeD2gsS2cPacket(build0x69(700, 0x13, 0x33, 0x40, 0x05, 0x77)), 1140)).not.toThrow()
    expect(mon.hitClass).toBe(0x33)
    expect(mon.monsterData17).toBeDefined()
    expect((mon.monsterData17 ?? 0) & 0x01).toBe(0)
    expect(mon.lifePct).toBe(65) // 0x40 -> 65
    expect(mon.stats.get(6, 0)).toBe(65 << 8)
    expect(mon.castState).toBeDefined()

    // 0x69 cmd=0x13 with low7=0 (0x80) updates bit 7 and NEVER kills or overwrites life/stat6
    expect(() => world.apply(decodeD2gsS2cPacket(build0x69(700, 0x13, 0x44, 0x80, 0, 0)), 1160)).not.toThrow()
    expect(mon.dead).toBe(false)
    expect(mon.lifePct).toBe(65)
    expect((mon.monsterData17 ?? 0) & 0x01).toBe(1)

    // 0x6A / 0x6B / 0x6C cmd=0x13 & 0x02/0x03/0x19 all dispatch cleanly without throwing; merc/pet sync on 0x13
    expect(() => world.apply(decodeD2gsS2cPacket(build0x6A(701, 0x13, 0x05, 0x20, 0)), 1180)).not.toThrow()
    expect(world.merc?.lifePct).toBe(33) // 0x20 -> 33
    expect(() => world.apply(decodeD2gsS2cPacket(build0x6B(702, 0x13, 0x06, 0x2f, 0, 0, 5006, 5006)), 1200)).not.toThrow()
    expect(world.pets.get(702)?.lifePct).toBe(48) // 0x2f -> 48
    expect(() => world.apply(decodeD2gsS2cPacket(build0x6C(700, 0x13, 0x02, 0x10, 0, 5010, 5010)), 1220)).not.toThrow()
    expect(mon.lifePct).toBe(17) // 0x10 -> 17
    expect(() => world.apply(decodeD2gsS2cPacket(build0x69(700, 0x02, 0, 0, 0)), 1240)).not.toThrow()
    expect(() => world.apply(decodeD2gsS2cPacket(build0x6A(700, 0x03, 0, 0, 0)), 1260)).not.toThrow()
    expect(() => world.apply(decodeD2gsS2cPacket(build0x6B(700, 0x19, 5010, 5010, 0, 0, 5010, 5010)), 1280)).not.toThrow()

    // 0x69 cmd=0x14 (s[5]=4) syncs merc lifePct & non-merc stat 6 to 4
    world.apply(decodeD2gsS2cPacket(build0x69(701, 0x14, 5006, 5006, 2)))
    expect(world.merc?.lifePct).toBe(4)

    // M2: 0x69 cmd=0x06 (0x40 -> 65) syncs non-merc unit.stats stat 6 = 65 << 8
    world.apply(decodeD2gsS2cPacket(build0x69(700, 0x06, 5010, 5010, 0x40)))
    expect(mon.lifePct).toBe(65)
    expect(mon.stats.get(6, 0)).toBe(65 << 8)

    // M1: 0x6A with s[0] in 0..5 and s[1] === 0 clears stale targetUnit
    world.apply(decodeD2gsS2cPacket(build0x6A(700, 0x0a, 0, 1, 0)))
    expect(mon.targetUnit).toEqual({ unitType: 'player', id: 1 })
    world.apply(decodeD2gsS2cPacket(build0x6A(700, 0x0a, 0, 0, 0)))
    expect(mon.targetUnit).toBeUndefined()

    // M4: 0x10 monster cmd=0x08 (death) syncs pet dead & non-merc stat 6 = 0
    world.apply(decodeD2gsS2cPacket(build0x10(1, 702, 0x08, 0, 0, 5006, 5006)))
    expect(world.pets.get(702)?.isDead).toBe(true)
    expect(world.pets.get(702)?.lifePct).toBe(0)
    expect(world.getUnit('monster', 702)!.stats.get(6, 0)).toBe(0)
  })

  it('0x10 does not resurrect dead player on missing target (L2+L3), treats cmd=0x01/0x17 as move-to-location (no targetUnit, L2 targetX/Y when rawTargetType>5), respects deferred queue, and handles 0x59 (0,0) self replacement + 0x0E source queue + self.applyLifeMana dead guard', () => {
    const world = makeWorldWithSelf(2, 5000, 5000)

    // 1. I4a (L3): dead player (mode=17, flags |= 0x10000) receiving 0x10 missing target stays dead (mode=17)
    world.apply(decodeD2gsS2cPacket(build0x59(2, 0, 'Ama', 5010, 5010)))
    const p2 = world.getUnit('player', 2)!
    p2.mode = 17
    p2.dead = true
    p2.flags = (p2.flags | 0x10000) >>> 0
    world.apply(decodeD2gsS2cPacket(build0x10(0, 2, 0x18, 1, 9999, 5010, 5010)))
    expect(p2.mode).toBe(17)
    expect(p2.dead).toBe(true)
    expect((p2.flags & 0x10000) !== 0).toBe(true)

    // 2. I4b (L3): living player receiving 0x10 cmd=0x01/0x17 (location) attaches NO targetUnit,
    // does not overwrite coords from an unrelated unit, and sets moving=false when already at (x, y)
    world.apply(decodeD2gsS2cPacket(build0x51(200, 2, 5555, 5555, 0, 12))) // unrelated object (2, 200)
    const p1 = world.getUnit('player', 1)!
    p1.targetUnit = { unitType: 2, id: 200 }
    p1.x = 2
    p1.y = 200
    world.apply(decodeD2gsS2cPacket(build0x10(0, 1, 0x01, 2, 200, 2, 200)))
    expect(p1.targetX).toBe(2)
    expect(p1.targetY).toBe(200)
    expect(p1.targetUnit).toBeUndefined()
    expect(p1.moving).toBe(false)

    // 3. I4a/I4b + M3b (L2 OnlineSession): dead player stays mode=17; cmd=0x17 with rawTargetType>5 forwards (42, 300) to interpolator;
    // deferred queue skips premature L2 mode mutation on stationary player
    const session = new OnlineSession()
    session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    session.handleS2cPacket(build0x59(1, 4, 'Barb', 5000, 5000))
    session.handleS2cPacket(build0x0B(0, 1))
    session.handleS2cPacket(build0x59(3, 1, 'Sorc', 5010, 5010))
    const p3 = session.world.getUnit('player', 3)!
    p3.mode = 17
    p3.dead = true
    p3.flags = (p3.flags | 0x10000) >>> 0
    session.handleS2cPacket(build0x10(0, 3, 0x18, 1, 9999, 5010, 5010))
    expect(p3.mode).toBe(17)
    expect(p3.dead).toBe(true)

    // Living remote player with 0x10 cmd=0x17 and rawTargetType=42 (>5), rawTargetId=300
    session.handleS2cPacket(build0x59(4, 2, 'Nec', 50, 310))
    const p4 = session.world.getUnit('player', 4)!
    session.handleS2cPacket(build0x10(0, 4, 0x17, 42, 300, 50, 310))
    expect(p4.targetX).toBe(42)
    expect(p4.targetY).toBe(300)
    expect(p4.targetUnit).toBeUndefined()
    const interp4 = (session as unknown as { interpolator: { getEntityState(t: number, id: number): { targetX: number; targetY: number } | undefined } }).interpolator.getEntityState(0, 4)
    expect(interp4?.targetX).toBe(42)
    expect(interp4?.targetY).toBe(300)

    // M3b: deferred 0x10 with valid target on stationary player does not mutate mode until tick
    session.handleS2cPacket(build0x51(88, 2, 60, 320, 0, 12))
    p4.mode = 4
    p4.moveMode = 'stop'
    p4.moving = false
    session.world.deferUnitPackets113c = true
    session.handleS2cPacket(build0x10(0, 4, 0x18, 2, 88, 50, 310))
    expect(p4.queuedPackets).toHaveLength(1)
    expect(p4.mode).toBe(4)

    // 4. M3a: same-ID 0x59 replacing selfId with (0, 0) updates world.self.x/y to (0, 0)
    world.self.x = 100
    world.self.y = 100
    world.apply(decodeD2gsS2cPacket(build0x59(1, 4, 'Barb', 0, 0)))
    expect(world.getUnit('player', 1)!.x).toBe(0)
    expect(world.getUnit('player', 1)!.y).toBe(0)
    expect(world.self.x).toBe(0)
    expect(world.self.y).toBe(0)

    // 5. M4: synthetic UnitMode with source=0x0e and no eventCode still queues onto unit.queuedPackets
    const obj200 = world.getUnit('object', 200)!
    world.apply({ type: 'UnitMode', source: 0x0e, unitType: 2, id: 200, mode: 2 })
    expect(obj200.queuedPackets).toHaveLength(1)
    expect(obj200.mode).toBe(0)
    world.tick(40)
    expect(obj200.queuedPackets).toHaveLength(0)
    expect(obj200.mode).toBe(2)

    // 6. M4: MutableSelfPlayerState.applyLifeMana evaluates dead guard BEFORE clearing isDead on life > 0
    const selfState = new MutableSelfPlayerState()
    selfState.isDead = true
    selfState.x = 0
    selfState.y = 0
    selfState.applyLifeMana(100, 50, 80, 5010, 5020)
    expect(selfState.isDead).toBe(false)
    expect(selfState.x).toBe(0)
    expect(selfState.y).toBe(0)
  })
})
