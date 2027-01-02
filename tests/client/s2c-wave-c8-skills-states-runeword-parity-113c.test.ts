/**
 * Client Wave C8 — L2/L3 Behavioral Parity for 11 P2-D Skills/States/Runeword S2C Opcodes (v1.13c).
 *
 * Covers: `0x4C, 0x4D, 0x4E, 0x99, 0x9A, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB` (`#2138`).
 *
 * Ground truth: `D2Client.dll` (`0x6FB5F1D0`, `0x6FB5F160`, `0x6FB5C630`, `0x6FAF5A50`,
 * `0x6FB5F0F0`, `0x6FB5F090`, `0x6FB79030`, `0x6FB52C90`, `0x6FB5BF20`, `0x6FB5DEB0`,
 * `0x6FB5DD70`, `0x6FB5DD30`, `0x6FB5DB90`, `0x6FB23760`, `0x6FB23630`, `0x6FB22610`,
 * `0x6FB22530`, `0x6FB220B0`, `0x6FB5D0B0`) and `D2Common.dll` (`#10005 0x6FDC0FF0`,
 * `#10188 0x6FD8A7B0`, `#10343 0x6FD8A650`, `#10887 0x6FD8A740`).
 */
import { describe, expect, it, vi } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import {
  runStateSetFunctions,
  type SessionLevelNavigationHost,
} from '../../src/client/session/session-level-navigation.ts'
import {
  ClientWorld,
  MERC_HIRE_LIST_MAX_SLOTS_113C,
} from '../../src/client/world/client-world.ts'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import * as skillPrgDispatch from '../../src/client/world/skill-prg-dispatch-113c.ts'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import {
  RUNES_BIN_RECORD_SIZE_113C,
  decodeD2gsS2cPacket,
} from '../../src/netproto/index.ts'

if (typeof globalThis.window === 'undefined') {
  ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

const TABLES = getCanonicalItemDataTables()
const DECODE_CTX = { tables: TABLES }

function build0x0B(unitType: number, id: number): Uint8Array {
  const pkt = new Uint8Array(6)
  pkt[0] = 0x0b
  pkt[1] = unitType & 0xff
  writeU32LE(pkt, 2, id)
  return pkt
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

function writeAscii(buf: Uint8Array, off: number, s: string): void {
  for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i) & 0xff
}

function build0x59(id: number, charClass: number, name: string, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(26)
  pkt[0] = 0x59
  writeU32LE(pkt, 1, id)
  pkt[5] = charClass & 0xff
  writeAscii(pkt, 6, name.slice(0, 15))
  writeU16LE(pkt, 22, x)
  writeU16LE(pkt, 24, y)
  return pkt
}

function build0x4C(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  targetType: number,
  targetId: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x4c
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[8] = level & 0xff
  pkt[9] = targetType
  writeU32LE(pkt, 10, targetId)
  return pkt
}

function build0x4D(
  casterType: number,
  casterId: number,
  skillId32: number,
  level: number,
  x: number,
  y: number,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x4d
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU32LE(pkt, 6, skillId32)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  return pkt
}

function build0x4E(nameId: number, seed: number): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0x4e
  writeU16LE(pkt, 1, nameId)
  writeU32LE(pkt, 3, seed)
  return pkt
}

function build0x99(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  targetType: number,
  targetId: number,
  param = 0,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x99
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[8] = level & 0xff
  pkt[9] = targetType
  writeU32LE(pkt, 10, targetId)
  writeU16LE(pkt, 14, param)
  return pkt
}

function build0x9A(
  casterType: number,
  casterId: number,
  skillId16: number,
  level: number,
  x: number,
  y: number,
  param = 0,
  highWord = 0,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x9a
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId16)
  writeU16LE(pkt, 8, highWord)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  writeU16LE(pkt, 15, param)
  return pkt
}

function build0xA6(subType: number, recordIndex: number, name: string, runeName: string, bodyLen = RUNES_BIN_RECORD_SIZE_113C): Uint8Array {
  const totalLen = 6 + bodyLen
  const pkt = new Uint8Array(totalLen)
  pkt[0] = 0xa6
  pkt[1] = subType & 0xff
  writeU16LE(pkt, 2, totalLen)
  writeU16LE(pkt, 4, recordIndex)
  if (bodyLen >= RUNES_BIN_RECORD_SIZE_113C) {
    writeAscii(pkt, 6 + 0x00, name)
    writeAscii(pkt, 6 + 0x40, runeName)
    pkt[6 + 0x80] = 1
    writeU16LE(pkt, 6 + 0x82, 20600)
  }
  return pkt
}

function build0xA7(unitType: number, id: number, state: number): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0xa7
  pkt[1] = unitType
  writeU32LE(pkt, 2, id)
  pkt[6] = state & 0xff
  return pkt
}

function build0xA9(unitType: number, id: number, state: number): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0xa9
  pkt[1] = unitType
  writeU32LE(pkt, 2, id)
  pkt[6] = state & 0xff
  return pkt
}

function writeCanonStat(bw: BitWriter, statId: number, value: number, param = 0): void {
  const meta = TABLES.getStatCost(statId)
  if (!meta || meta.sendBits <= 0) throw new Error(`unexpected canonical stat ${String(statId)}`)
  bw.writeBits(statId, 9)
  if (meta.sendParamBits > 0) bw.writeBits(param >>> 0, meta.sendParamBits)
  bw.writeBits(value >>> 0, meta.sendBits)
}

function build0xA8(
  unitType: number,
  id: number,
  state: number,
  stats: readonly { statId: number; value: number; param?: number }[],
  abortStatId?: number,
): Uint8Array {
  const bw = new BitWriter()
  for (const s of stats) writeCanonStat(bw, s.statId, s.value, s.param ?? 0)
  bw.writeBits(abortStatId ?? 0x1ff, 9)
  const tail = bw.toUint8Array()
  const pkt = new Uint8Array(8 + tail.byteLength)
  pkt[0] = 0xa8
  pkt[1] = unitType
  writeU32LE(pkt, 2, id)
  pkt[6] = pkt.byteLength
  pkt[7] = state & 0xff
  pkt.set(tail, 8)
  return pkt
}

function build0xAB(unitType: number, id: number, life128: number): Uint8Array {
  const pkt = new Uint8Array(7)
  pkt[0] = 0xab
  pkt[1] = unitType
  writeU32LE(pkt, 2, id)
  pkt[6] = life128 & 0xff
  return pkt
}

describe('Wave C8 L2/L3 — P2-D skills/states/runeword S2C parity (v1.13c)', () => {
  describe('0x4C & 0x4D — unit+0xD8 deferral, null caster drop, level=0, full 32-bit skillId', () => {
    it('drops 0x4C and 0x4D when caster unit (including local player) is missing without creating a placeholder', () => {
      const world = new ClientWorld()
      world.apply({ type: 'SelfPlayer', id: 1, charClass: 1, name: 'Sorc', x: 5000, y: 5000 })
      // Remove player 1 from world units map to simulate 0x6FB5F1D3 pUnit == NULL even when selfId === 1.
      world.apply({ type: 'UnitRemove', unitType: 0, id: 1 })
      expect(world.getUnit('player', 1)).toBeUndefined()

      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 50, classId: 5, x: 5010, y: 5000 } })
      world.apply(decodeD2gsS2cPacket(build0x4C(0, 1, 47, 5, 1, 50), DECODE_CTX))
      expect(world.getUnit('player', 1)).toBeUndefined()

      world.apply(decodeD2gsS2cPacket(build0x4D(0, 1, 47, 5, 5010, 5000), DECODE_CTX))
      expect(world.getUnit('player', 1)).toBeUndefined()

      // Missing remote player / monster also dropped with zero phantom unit.
      world.apply(decodeD2gsS2cPacket(build0x4C(0, 99, 47, 1, 1, 50), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x4D(1, 88, 47, 1, 5010, 5000), DECODE_CTX))
      expect(world.getUnit('player', 99)).toBeUndefined()
      expect(world.getUnit('monster', 88)).toBeUndefined()
    })

    it('preserves wire level=0 and drops 0x4D with high-16-bit-nonzero invalid skillId (no Fire Ball #47 alias)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 20, classId: 5, x: 5010, y: 5000 } })
      const p = world.getUnit('player', 1)!
      const initialMode = p.mode

      // High-16-bit-nonzero skillId (0x0001002F) must NOT alias Fire Ball (0x002F = 47).
      world.apply(decodeD2gsS2cPacket(build0x4D(0, 1, 0x0001002f, 5, 5010, 5000), DECODE_CTX))
      expect(p.castState).toBeUndefined()
      expect(p.mode).toBe(initialMode)

      // 0x4D with valid skillId 47 and wire level=0 preserves level=0 verbatim.
      world.apply(decodeD2gsS2cPacket(build0x4D(0, 1, 47, 0, 5010, 5000), DECODE_CTX))
      expect(p.skillLevel).toBe(0)
      expect(p.castState?.skillLevel).toBe(0)
      expect(p.castState?.missileSkillLevel).toBe(0)

      // 0x4C with valid skillId 36 and wire level=0 preserves level=0 verbatim.
      world.apply(decodeD2gsS2cPacket(build0x4C(0, 1, 36, 0, 1, 20), DECODE_CTX))
      expect(p.skillLevel).toBe(0)
      expect(p.castState?.skillLevel).toBe(0)
      expect(p.castState?.missileSkillLevel).toBe(0)
    })

    it('defers both L3 unit state and L2 predictor.stop()/setTargetDirection() until queue drain when deferUnitPackets113c is true', () => {
      const session = new OnlineSession()
      try {
        session.handleS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000))
        session.handleS2cPacket(build0x0B(0, 1))
        session.handleS2cPacket(build0x59(2, 1, 'Ally', 5002, 5000))
        session.world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 77, classId: 5, x: 5015, y: 5000 } })

        const internals = session as unknown as {
          predictor: { stop(): void; setTargetDirection(dir: number): void }
          interpolator: { setEntityTargetDirection(t: number, id: number, dir: number): void }
        }
        const stopSpy = vi.spyOn(internals.predictor, 'stop')
        const selfDirSpy = vi.spyOn(internals.predictor, 'setTargetDirection')
        const remoteDirSpy = vi.spyOn(internals.interpolator, 'setEntityTargetDirection')

        const selfUnit = session.world.getUnit('player', 1)!
        const allyUnit = session.world.getUnit('player', 2)!
        selfUnit.mode = 1
        allyUnit.mode = 1
        session.world.deferUnitPackets113c = true

        // 0x4D on local player queues onto unit+0xD8 and does NOT call predictor.stop() on ingest.
        session.handleS2cPacket(build0x4D(0, 1, 47, 0, 5015, 5000))
        expect(selfUnit.queuedPackets).toHaveLength(1)
        expect(selfUnit.castState).toBeUndefined()
        expect(stopSpy).not.toHaveBeenCalled()
        expect(selfDirSpy).not.toHaveBeenCalled()

        // 0x4C on remote player queues and does NOT call interpolator.setEntityTargetDirection() on ingest.
        session.handleS2cPacket(build0x4C(0, 2, 36, 0, 1, 77))
        expect(allyUnit.queuedPackets).toHaveLength(1)
        expect(allyUnit.castState).toBeUndefined()
        expect(remoteDirSpy).not.toHaveBeenCalled()

        // Draining the unit queue via 25 Hz world ticks fires both L3 cast application and L2 side effects.
        session.world.tick(40)
        expect(selfUnit.queuedPackets).toHaveLength(0)
        expect(selfUnit.castState?.skillId).toBe(47)
        expect(selfUnit.castState?.skillLevel).toBe(0)
        expect(stopSpy).toHaveBeenCalledTimes(1)
        expect(selfDirSpy).toHaveBeenCalledTimes(1)

        expect(allyUnit.queuedPackets).toHaveLength(0)
        expect(allyUnit.castState?.skillId).toBe(36)
        expect(allyUnit.castState?.skillLevel).toBe(0)
        expect(remoteDirSpy).toHaveBeenCalledTimes(1)
      } finally {
        session.destroy()
      }
    })
  })

  describe('0x4E MercForHire — 10-slot cap & 0x4F reset (D2Client 0x6FAF5A50)', () => {
    it('accepts at most 10 hire entries, drops 11th+, and accepts 10 new entries after 0x4F clear', () => {
      expect(MERC_HIRE_LIST_MAX_SLOTS_113C).toBe(10)
      const world = new ClientWorld()
      for (let i = 1; i <= 14; i++) {
        world.apply(decodeD2gsS2cPacket(build0x4E(100 + i, 0x1000 + i), DECODE_CTX))
      }
      expect(world.mercHireList).toHaveLength(10)
      expect(world.mercHireList[0]).toMatchObject({ nameId: 101, seed: 0x1001 })
      expect(world.mercHireList[9]).toMatchObject({ nameId: 110, seed: 0x100a })

      // 0x4F clears all 10 slots so subsequent 0x4E packets fill from slot 0 again.
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x4f]), DECODE_CTX))
      expect(world.mercHireList).toHaveLength(0)
      for (let i = 1; i <= 11; i++) {
        world.apply(decodeD2gsS2cPacket(build0x4E(200 + i, 0x2000 + i), DECODE_CTX))
      }
      expect(world.mercHireList).toHaveLength(10)
      expect(world.mercHireList[0]).toMatchObject({ nameId: 201, seed: 0x2001 })
      expect(world.mercHireList[9]).toMatchObject({ nameId: 210, seed: 0x200a })
    })
  })

  describe('0x99 & 0x9A — shared 0x6FB79030 triggered skill parity', () => {
    it('drops 0x99 on missing caster/target, 0x9A on missing caster or zero coords, and out-of-range skillId', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 10, classId: 5, x: 5010, y: 5000 } })
      world.drainWorldSoundRequests()
      const caster = world.getUnit('player', 1)!

      // 0x99 missing target & missing caster
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 50, 3, 1, 999, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x99(0, 999, 50, 3, 1, 10, 1), DECODE_CTX))
      // 0x9A zero x, zero y, missing caster
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 50, 3, 0, 5000, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 50, 3, 5000, 0, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 999, 50, 3, 5010, 5000, 1), DECODE_CTX))
      // Out-of-range skillId (>= 357)
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 400, 3, 1, 10, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 357, 3, 5010, 5000, 1), DECODE_CTX))

      expect(caster.lastTriggeredSkill).toBeUndefined()
      expect(caster.overlays).toHaveLength(0)
      expect(world.drainWorldSoundRequests()).toHaveLength(0)
    })

    it('saves/restores caster path target & flags bit 0x40 (even when ClientDo throws), emits ItemCastSound + one-shot ItemCastOverlay, and keeps mode/castState untouched', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 10, classId: 5, x: 5012, y: 5006 } })
      // Spawn pre-existing target unit 777 so 0x6FB7906A -> 0x6FADA0B0 keeps it valid before save/restore.
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 777, classId: 5, x: 4111, y: 4222 } })
      world.drainWorldSoundRequests()

      const caster = world.getUnit('player', 1)!
      caster.mode = 2
      caster.targetUnit = { unitType: 1, id: 777 }
      caster.targetX = 4111
      caster.targetY = 4222
      caster.flags = (caster.flags | 0x40) >>> 0

      // Spy on attachUnitOverlay to verify temp targetUnit IS bound during execution.
      let seenTargetDuringExec: unknown
      const origAttach = world.attachUnitOverlay.bind(world)
      const attachSpy = vi.spyOn(world, 'attachUnitOverlay').mockImplementation((u, tok, loop) => {
        seenTargetDuringExec = u.targetUnit
        u.flags = (u.flags & ~0x40) >>> 0 // simulate flag flip during execution
        return origAttach(u, tok, loop)
      })

      // Shiver Armor (#50): ItemCastSound = 2397, ItemCastOverlay = 'ice_cast_3', not ItemCltCheckStart.
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 50, 0, 1, 10, 0x0042), DECODE_CTX))
      attachSpy.mockRestore()

      expect(seenTargetDuringExec).toEqual({ unitType: 1, id: 10 })
      // Restored after completion!
      expect(caster.targetUnit).toEqual({ unitType: 1, id: 777 })
      expect(caster.targetX).toBe(4111)
      expect(caster.targetY).toBe(4222)
      expect((caster.flags & 0x40) !== 0).toBe(true)
      expect(caster.mode).toBe(2)
      expect(caster.castState).toBeUndefined()
      expect(caster.lastTriggeredSkill).toMatchObject({
        skillId: 50,
        level: 0,
        param: 0x0042,
        targetUnit: { unitType: 1, id: 10 },
        startRan: false,
        startSucceeded: true,
        itemCastSound: 2397,
        itemCastOverlay: 'ice_cast_3',
      })
      const sounds = world.drainWorldSoundRequests().map((s) => s.soundId)
      expect(sounds).toContain(2397)
      expect(caster.overlays.some((o) => o.token === 'ice_cast_3' && o.loop === false)).toBe(true)

      // 0x9A also restores prior targetUnit/coords even if spawnMissilesForSkill throws in finally.
      const throwSpy = vi
        .spyOn(world as unknown as { spawnMissilesForSkill: () => void }, 'spawnMissilesForSkill')
        .mockImplementation(() => {
          expect(caster.targetUnit).toBeUndefined()
          expect(caster.targetX).toBe(5050)
          expect(caster.targetY).toBe(5060)
          throw new Error('simulated do failure')
        })
      expect(() => world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 50, 2, 5050, 5060, 0, 0xbeef), DECODE_CTX))).toThrow(
        'simulated do failure',
      )
      throwSpy.mockRestore()
      expect(caster.targetUnit).toEqual({ unitType: 1, id: 777 })
      expect(caster.targetX).toBe(4111)
      expect(caster.targetY).toBe(4222)
    })

    it('gates ItemCltCheckStart skills (#74 Corpse Explosion, #83 Poison Explosion) via ClientStart with temp state 0x76 clear/restore', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 2, 'Necro', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 30, classId: 5, x: 5008, y: 5000 } })
      world.drainWorldSoundRequests()

      const caster = world.getUnit('player', 1)!
      const mon = world.getUnit('monster', 30)!
      caster.targetX = 4900
      caster.targetY = 4901

      // Living target -> ClientStart fails -> abort before ItemCastSound (2457) / ClientDo, target restored.
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 74, 4, 1, 30, 0), DECODE_CTX))
      expect(caster.lastTriggeredSkill).toMatchObject({
        skillId: 74,
        startRan: true,
        startSucceeded: false,
        itemCastSound: 0,
      })
      expect(world.drainWorldSoundRequests()).toHaveLength(0)
      expect(caster.targetUnit).toBeUndefined()
      expect(caster.targetX).toBe(4900)
      expect(caster.targetY).toBe(4901)

      // 0x9A (location-only, no target unit) -> #83 Poison Explosion ClientStart fails.
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 83, 4, 5008, 5000, 0), DECODE_CTX))
      expect(caster.lastTriggeredSkill).toMatchObject({
        skillId: 83,
        startRan: true,
        startSucceeded: false,
        itemCastSound: 0,
      })
      expect(world.drainWorldSoundRequests()).toHaveLength(0)

      // Dead target with state 118 (0x76 corpse_noselect) -> temporarily clears 0x76, passes ClientStart,
      // restores 0x76 with its stats intact, and emits ItemCastSound 2457.
      mon.dead = true
      mon.mode = 12
      mon.states.add(0x76, [{ statId: 0, param: 0, value: 9 }])
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 74, 0, 1, 30, 0x0007), DECODE_CTX))
      expect(caster.lastTriggeredSkill).toMatchObject({
        skillId: 74,
        level: 0,
        param: 7,
        startRan: true,
        startSucceeded: true,
        itemCastSound: 2457,
      })
      expect(mon.states.has(0x76)).toBe(true)
      expect(mon.states.getStateStats(0x76)).toEqual([{ statId: 0, param: 0, value: 9 }])
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 2457)).toBe(true)
    })

    it('forwards level=0 and non-zero u16 param into ClientDo (0x6FB52D02 cltmissile origin & 0x6FB52DD8 ItemCltEffect)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      // Fire Ball (#47): cltMissile='fireball', cltDoFunc=0. With param != 0, spawns at (tx, ty) -> (2*tx - cx, 2*ty - cy).
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 47, 0, 5010, 5004, 0x1234, 0xabcd), DECODE_CTX))
      const fb = world.getUnitsByType('missile').find((m) => m.sourceSkillId === 47)
      expect(fb).toBeDefined()
      expect(fb!.x).toBe(5010)
      expect(fb!.y).toBe(5004)
      expect(fb!.targetX).toBe(5020)
      expect(fb!.targetY).toBe(5008)
      expect(fb!.skillLevel).toBe(0)

      // Frost Nova (#44): ItemCltEffect=10 (0x6FAF07C0) strictly requires pTarget != NULL:
      // 0x9A (ground coord, pTarget=NULL) returns 0, while 0x99 (target monster) centers ring on target with skillLevel=0.
      world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 44, 0, 5005, 5005, 1), DECODE_CTX))
      expect(world.getUnitsByType('missile').filter((m) => m.sourceSkillId === 44)).toHaveLength(0)

      const mon = (world as any).ensureUnit('monster', 77)
      mon.x = 5005
      mon.y = 5005
      mon.mode = 1
      mon.lifePct = 128
      ;(world as any)._monsters.set(77, mon)
      world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 44, 0, 1, 77, 1), DECODE_CTX))
      const fnovas = world.getUnitsByType('missile').filter((m) => m.sourceSkillId === 44)
      expect(fnovas.length).toBeGreaterThan(0)
      expect(fnovas.every((m) => m.skillLevel === 0)).toBe(true)
      expect(fnovas.every((m) => m.x === 5005 && m.y === 5005)).toBe(true)
    })
  })

  describe('0xA6 UpdateRunewordTable — sparse 0x120-byte storage (D2Client 0x6FB5BF20 -> D2Common.#10005)', () => {
    it('stores subType=0 0x120-byte records sparsely, grows dynamicRunewordCount, ignores subType!=0/short, and resets cleanly', () => {
      const world = new ClientWorld()
      expect(world.dynamicRunewordCount).toBe(0)

      // subType !== 0 ignored (`test al, al; jne ret`)
      world.apply(decodeD2gsS2cPacket(build0xA6(1, 0, 'Bad', 'Ignored'), DECODE_CTX))
      expect(world.dynamicRunewordCount).toBe(0)
      expect(world.getDynamicRunewordRecord(0)).toBeUndefined()

      // Short recordBytes (< 0x120) ignored safely
      world.apply(decodeD2gsS2cPacket(build0xA6(0, 0, 'Short', 'Short', 16), DECODE_CTX))
      expect(world.dynamicRunewordCount).toBe(0)

      // Valid subType=0 at index 3 -> count=4; sparse high index 50000 -> count=50001 with only 2 entries stored
      world.apply(decodeD2gsS2cPacket(build0xA6(0, 3, 'Runeword4', 'Insight'), DECODE_CTX))
      expect(world.dynamicRunewordCount).toBe(4)
      expect(world.getDynamicRunewordRecord(3)).toMatchObject({ name: 'Runeword4', runeName: 'Insight', complete: 1, stringId: 20600 })

      world.apply(decodeD2gsS2cPacket(build0xA6(0, 50000, 'RunewordSparse', 'Enigma'), DECODE_CTX))
      expect(world.dynamicRunewordCount).toBe(50001)
      expect(world.dynamicRunewordRecords.size).toBe(2)
      expect(world.getDynamicRunewordRecord(50000)?.runeName).toBe('Enigma')

      // Overwriting a lower index updates the record without shrinking dynamicRunewordCount
      world.apply(decodeD2gsS2cPacket(build0xA6(0, 3, 'Runeword4', 'Spirit'), DECODE_CTX))
      expect(world.dynamicRunewordCount).toBe(50001)
      expect(world.getDynamicRunewordRecord(3)?.runeName).toBe('Spirit')

      // reset() clears records & count
      world.reset()
      expect(world.dynamicRunewordCount).toBe(0)
      expect(world.dynamicRunewordRecords.size).toBe(0)
    })
  })

  describe('0xA7 DelayedState — null-unit drop & unconditional StateSetFunc in L2 and L3', () => {
    it('drops missing units without creating phantoms and unconditionally runs L3 StateSetFunc', () => {
      const world = new ClientWorld()
      // Unknown units -> zero phantoms across player, monster, object
      world.apply(decodeD2gsS2cPacket(build0xA7(0, 501, 14), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA7(1, 502, 99), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA7(2, 503, 158), DECODE_CTX))
      expect(world.getUnit('player', 501)).toBeUndefined()
      expect(world.getUnit('monster', 502)).toBeUndefined()
      expect(world.getUnit('object', 503)).toBeUndefined()

      // Known monster with state 99 (redeemed) -> StateSetFunc[10] hides monster & spawns redemption missile.
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 10, classId: 5, x: 5000, y: 5000 } })
      world.apply(decodeD2gsS2cPacket(build0xA7(1, 10, 99), DECODE_CTX))
      const mon = world.getUnit('monster', 10)!
      expect(mon.states.has(99)).toBe(true)
      expect((mon as unknown as { redeemed?: boolean }).redeemed).toBe(true)
      expect(world.getUnitsByType('missile').some((m) => m.ownerId === 10 && m.name === 'redemption')).toBe(true)

      // Known player with state 158 (bladeshield): States.txt #158 has no setfunc/remfunc and Skills.txt #277
      // has empty cltmissilea — state 158 sets the bladeshield overlay without auto-spawning #553 client-side.
      world.apply(decodeD2gsS2cPacket(build0x59(1, 6, 'Sin', 5002, 5002), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA7(0, 1, 158), DECODE_CTX))
      expect(world.getUnit('player', 1)!.states.has(158)).toBe(true)
      expect(world.getUnitsByType('missile').some((m) => m.ownerId === 1 && m.missileKey === 'blade shield attachment')).toBe(false)

      // noclear=1 state 14 (bonearmor): an aborted 0xA8 attaches stats 132/133 without firing StateSetFunc[6]
      // (boneCount stays 0, no null1/null2 phase-offset overlays); a subsequent 0xA7 preserves the noclear stats
      // AND unconditionally runs StateSetFunc[6] (0 -> 3 bone pairs).
      world.apply(
        decodeD2gsS2cPacket(
          build0xA8(0, 1, 14, [{ statId: 132, value: 120 }, { statId: 133, value: 120 }], 359),
          DECODE_CTX,
        ),
      )
      const p = world.getUnit('player', 1)!
      expect(p.overlays.some((o) => o.token.includes('bonearmor_null'))).toBe(false)
      world.apply(decodeD2gsS2cPacket(build0xA7(0, 1, 14), DECODE_CTX))
      expect(p.stats.getStateStats(14)).toEqual([
        { statId: 132, param: 0, value: 120 },
        { statId: 133, param: 0, value: 120 },
      ])
      expect(p.overlays.some((o) => o.token.includes('bonearmor_null'))).toBe(true)
    })

    it('invokes L2 questFx.onStateSetFunc unconditionally for 0xA7 and ignores 0xAA with missing states without throwing', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 6, 'Sin', 5000, 5000), DECODE_CTX))
      // Seed state 153 (Cloak of Shadows, noclear=0) with a stat, then send 0xA7 -> stats cleared & SetFunc called!
      world.apply({ type: 'StateSet', unit: { unitType: 0, id: 1 }, state: 153, origin: 0xa8, complete: true, stats: [{ statId: 350, param: 0, value: 264 }] })
      const evA7 = decodeD2gsS2cPacket(build0xA7(0, 1, 153), DECODE_CTX)
      world.apply(evA7)

      const onStateSetFunc = vi.fn()
      const host = {
        world,
        questFx: { onStateSetFunc },
        resolveUnitRoomLevelId: () => 4,
      } as unknown as SessionLevelNavigationHost

      if (evA7.type === 'StateSet') {
        runStateSetFunctions(host, evA7)
      }
      expect(onStateSetFunc).toHaveBeenCalledTimes(1)
      expect(onStateSetFunc).toHaveBeenCalledWith(153, undefined, 4)

      // 0xAA with undefined states returns safely (no unguarded throw on live path).
      expect(() =>
        runStateSetFunctions(host, { type: 'StateSet', unit: { unitType: 0, id: 1 }, state: 153, origin: 0xaa }),
      ).not.toThrow()
      expect(onStateSetFunc).toHaveBeenCalledTimes(1)
    })
  })

  describe('0xA8 SetState & 0xAA AddUnitState — null drop, complete-gated StateSetFunc, (stat,param) merge & noclear', () => {
    it('0xA8 drops unknown unit, gates ALL StateSetFunc on complete=true while keeping partial stats', () => {
      const world = new ClientWorld()
      // Unknown unit -> no phantom
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 701, 99, []), DECODE_CTX))
      expect(world.getUnit('monster', 701)).toBeUndefined()

      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 11, classId: 5, x: 5000, y: 5000 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 12, classId: 5, x: 5010, y: 5000 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 13, classId: 5, x: 5020, y: 5000 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 14, classId: 5, x: 5030, y: 5000 } })
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 15, classId: 5, x: 5040, y: 5000 } })
      world.drainWorldSoundRequests()

      // Aborted 0xA8 (OOB stat 359): states & partial stats are set, NONE of StateSetFunc 99/172/173/158/142/144 fire!
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 11, 99, [], 359), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 12, 172, [], 359), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 13, 173, [], 359), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 14, 158, [], 359), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 15, 142, [{ statId: 355, value: 42 }], 359), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 15, 144, [{ statId: 350, value: 250 }], 359), DECODE_CTX))

      expect(world.getUnit('monster', 11)!.states.has(99)).toBe(true)
      expect((world.getUnit('monster', 11) as unknown as { redeemed?: boolean }).redeemed).toBeUndefined()
      expect(world.getUnit('monster', 12)!.states.has(172)).toBe(true)
      expect(world.getUnit('monster', 13)!.states.has(173)).toBe(true)
      expect((world.getUnit('monster', 13) as unknown as { hidden?: boolean }).hidden).toBe(false)
      expect(world.getUnit('monster', 14)!.states.has(158)).toBe(true)
      expect(world.getUnitsByType('missile')).toHaveLength(0)

      const m15 = world.getUnit('monster', 15)!
      expect(m15.states.has(142)).toBe(true)
      expect(m15.stats.getStateStats(142)).toEqual([{ statId: 355, param: 0, value: 42 }])
      expect(m15.classId).toBe(5) // StateSetFunc[5] did NOT run
      expect(m15.states.has(144)).toBe(true)
      expect(m15.stats.getStateStats(144)).toEqual([{ statId: 350, param: 0, value: 250 }])
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 2335)).toBe(false)

      // Complete 0xA8 DOES run StateSetFunc (e.g. 142 changeclass & 144 hurricane prgsound 2335).
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 15, 142, [{ statId: 355, value: 42 }]), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(1, 15, 144, [{ statId: 350, value: 250 }]), DECODE_CTX))
      expect(m15.classId).toBe(42)
      expect(world.drainWorldSoundRequests().some((s) => s.soundId === 2335)).toBe(true)
    })

    it('merges (stat, param) on noclear=1 states (#14 bonearmor, #151 cyclonearmor) and clears prior stats on already-active noclear=0 states (0x6FB237F5)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 2, 'Necro', 5000, 5000), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x0B(0, 1), DECODE_CTX))
      const p = world.getUnit('player', 1)!

      // State 14 (bonearmor, noclear=1): merge updates matching (statId, param) and retains untouched entries + distinct params.
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 14,
        origin: 0xa8,
        complete: true,
        stats: [
          { statId: 132, param: 0, value: 100 },
          { statId: 133, param: 0, value: 100 },
          { statId: 107, param: 68, value: 1 },
        ],
      })
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 14,
        origin: 0xa8,
        complete: true,
        stats: [
          { statId: 132, param: 0, value: 45 },
          { statId: 107, param: 74, value: 2 },
        ],
      })
      expect(p.stats.getStateStats(14)).toEqual([
        { statId: 132, param: 0, value: 45 },
        { statId: 133, param: 0, value: 100 },
        { statId: 107, param: 68, value: 1 },
        { statId: 107, param: 74, value: 2 },
      ])
      expect(world.self.stats.getStateStats(14)).toEqual(p.stats.getStateStats(14))

      // State 151 (cyclonearmor, noclear=1): preserves existing stat 132 when updating stat 133.
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 151,
        origin: 0xa8,
        complete: true,
        stats: [{ statId: 132, param: 0, value: 200 }],
      })
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 151,
        origin: 0xa8,
        complete: true,
        stats: [{ statId: 133, param: 0, value: 250 }],
      })
      expect(p.stats.getStateStats(151)).toEqual([
        { statId: 132, param: 0, value: 200 },
        { statId: 133, param: 0, value: 250 },
      ])

      // State 32 (battleorders, noclear=0): duplicate (stat,param) within one packet merges, and re-setting clears stale stats.
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 32,
        origin: 0xa8,
        complete: true,
        stats: [
          { statId: 76, param: 0, value: 35 },
          { statId: 77, param: 0, value: 35 },
          { statId: 76, param: 0, value: 50 },
        ],
      })
      expect(p.stats.getStateStats(32)).toEqual([
        { statId: 76, param: 0, value: 50 },
        { statId: 77, param: 0, value: 35 },
      ])
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 32,
        origin: 0xa8,
        complete: true,
        stats: [{ statId: 76, param: 0, value: 60 }],
      })
      expect(p.stats.getStateStats(32)).toEqual([{ statId: 76, param: 0, value: 60 }])
    })

    it('0xAA drops unknown units, gates StateSetFunc per state across mid-packet abort, and merges noclear stats', () => {
      const world = new ClientWorld()
      const bwUnknown = new BitWriter()
      bwUnknown.writeBits(99, 8)
      bwUnknown.writeBit(0)
      bwUnknown.writeBits(0xff, 8)
      const tailU = bwUnknown.toUint8Array()
      const pktUnknown = new Uint8Array(7 + tailU.byteLength)
      pktUnknown[0] = 0xaa
      pktUnknown[1] = 1
      writeU32LE(pktUnknown, 2, 801)
      pktUnknown[6] = pktUnknown.byteLength
      pktUnknown.set(tailU, 7)
      world.apply(decodeD2gsS2cPacket(pktUnknown, DECODE_CTX))
      expect(world.getUnit('monster', 801)).toBeUndefined()

      // Known monster: state 99 complete, state 142 has stat 355=77 then OOB stat 359 (abort!), state 172 never reached.
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 21, classId: 5, x: 5000, y: 5000 } })
      const bw = new BitWriter()
      bw.writeBits(99, 8)
      bw.writeBit(0)
      bw.writeBits(142, 8)
      bw.writeBit(1)
      writeCanonStat(bw, 355, 77)
      bw.writeBits(359, 9) // OOB abort
      bw.writeBits(172, 8)
      bw.writeBit(0)
      bw.writeBits(0xff, 8)
      const tail = bw.toUint8Array()
      const pkt = new Uint8Array(7 + tail.byteLength)
      pkt[0] = 0xaa
      pkt[1] = 1
      writeU32LE(pkt, 2, 21)
      pkt[6] = pkt.byteLength
      pkt.set(tail, 7)

      world.apply(decodeD2gsS2cPacket(pkt, DECODE_CTX))
      const mon = world.getUnit('monster', 21)!
      expect(mon.states.has(99)).toBe(true)
      expect((mon as unknown as { redeemed?: boolean }).redeemed).toBe(true)
      expect(world.getUnitsByType('missile').filter((m) => m.name === 'redemption')).toHaveLength(1)
      expect(mon.states.has(142)).toBe(true)
      expect(mon.stats.getStateStats(142)).toEqual([{ statId: 355, param: 0, value: 77 }])
      expect(mon.classId).toBe(5) // aborted state did NOT run StateSetFunc[5]
      expect(mon.states.has(172)).toBe(false) // later state never parsed
    })
  })

  describe('0xA9 EndState — null-unit drop & StateRemFunc before ClearState (D2Client 0x6FB5DD30)', () => {
    it('drops missing unit and executes StateRemFunc before ClearState (hurricane stat 350 stop + self dual-write)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0xA9(0, 901, 144), DECODE_CTX))
      expect(world.getUnit('player', 901)).toBeUndefined()

      world.apply(decodeD2gsS2cPacket(build0x59(1, 5, 'Druid', 5000, 5000), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x0B(0, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA8(0, 1, 144, [{ statId: 350, value: 250 }]), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA7(0, 1, 158), DECODE_CTX))
      world.drainWorldSoundRequests()

      const p = world.getUnit('player', 1)!
      expect(p.states.has(144)).toBe(true)
      expect(world.self.states.has(144)).toBe(true)

      world.apply(decodeD2gsS2cPacket(build0xA9(0, 1, 144), DECODE_CTX))
      const sounds = world.drainWorldSoundRequests()
      // StateRemFunc[4] MUST read stat 350 before ClearState removes the statlist, emitting stop 2335 first.
      expect(sounds[0]).toMatchObject({ kind: 'unit-sound-stop', soundId: 2335, unitId: 1 })
      expect(p.states.has(144)).toBe(false)
      expect(p.stats.getStateStats(144)).toBeUndefined()
      expect(world.self.states.has(144)).toBe(false)
      expect(world.self.stats.getStateStats(144)).toBeUndefined()

      // Explicitly spawned blade shield attachment (e.g., server-sent #553) is cleaned up on 0xA9 state 158.
      world.spawnMissileByKey('blade shield attachment', 5002, 5002, 5002, 5002, {
        classId: 553,
        ownerType: 'player',
        ownerId: 1,
      })
      world.apply(decodeD2gsS2cPacket(build0xA9(0, 1, 158), DECODE_CTX))
      expect(world.getUnitsByType('missile').some((m) => m.missileKey === 'blade shield attachment')).toBe(false)
    })
  })

  describe('0xAB UpdateUnitLife — null drop, self/0x200 guards, monster stat 6<<8, roster integer formula, no pet revive', () => {
    it('drops missing unit without mutating party, merc, pets, or npcMotion', () => {
      const world = new ClientWorld()
      world.apply({ type: 'Party', kind: 'roster', source: 0x5b, unitId: 7, charClass: 1, charName: 'Ally', charLevel: 10, partyId: 1 })
      world.apply({ type: 'Party', kind: 'memberState', isPlayer: true, unitId: 7, lifePct: 88 })
      world.apply({ type: 'Merc', kind: 'assign', petType: 7, classId: 271, ownerId: 1, mercId: 50 })
      world.apply({ type: 'Merc', kind: 'assign', isSummonAction: true, summonAction: 1, petType: 1, classId: 363, ownerId: 1, mercId: 60 })
      const pet60 = world.pets.get(60)!
      pet60.lifePct = 10
      pet60.isDead = true
      world.merc!.lifePct = 12
      world.merc!.isDead = true

      // Units 7, 50, 60 are NOT assigned in world -> all 0xAB dropped!
      world.apply(decodeD2gsS2cPacket(build0xAB(0, 7, 0x20), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 50, 0x80), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 60, 0x80), DECODE_CTX))
      expect(world.party.get(7)?.lifePct).toBe(88)
      expect(world.merc!.lifePct).toBe(12)
      expect(world.merc!.isDead).toBe(true)
      expect(pet60.lifePct).toBe(10)
      expect(pet60.isDead).toBe(true)
    })

    it('rejects local player (selfId) and units with dwFlags bit 0x200 (both unit.flags and motionUnit.dwFlags)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 0, 'Hero', 5000, 5000), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x0B(0, 1), DECODE_CTX))
      world.apply({ type: 'Party', kind: 'roster', source: 0x5b, unitId: 1, charClass: 0, charName: 'Hero', charLevel: 10, partyId: 1 })
      world.apply({ type: 'Party', kind: 'memberState', isPlayer: true, unitId: 1, lifePct: 95 })
      world.apply(decodeD2gsS2cPacket(build0xAB(0, 1, 0x10), DECODE_CTX))
      expect(world.party.get(1)?.lifePct).toBe(95)

      // Monster with unit.flags & 0x200 rejected
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 31, classId: 271, x: 5002, y: 5000, lifePct: 120 } })
      const m31 = world.getUnit('monster', 31)!
      m31.flags = (m31.flags | 0x200) >>> 0
      m31.stats.set(6, 0x7800)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 31, 0x20), DECODE_CTX))
      expect(m31.stats.get(6)).toBe(0x7800)
      expect(m31.lifePct).toBe(120)

      // Monster with motionUnit.dwFlags & 0x200 rejected
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 32, classId: 271, x: 5003, y: 5000, lifePct: 110 } })
      const m32 = world.getUnit('monster', 32)!
      const mu32 = world.npcMotion.getUnit(32)
      expect(mu32).toBeDefined()
      mu32!.dwFlags = (mu32!.dwFlags | 0x200) >>> 0
      m32.stats.set(6, 0x6e00)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 32, 0x15), DECODE_CTX))
      expect(m32.stats.get(6)).toBe(0x6e00)
      expect(m32.lifePct).toBe(110)

      // Remote player with unit.flags & 0x200 rejected
      world.apply(decodeD2gsS2cPacket(build0x59(2, 1, 'Ally', 5004, 5000), DECODE_CTX))
      world.apply({ type: 'Party', kind: 'roster', source: 0x5b, unitId: 2, charClass: 1, charName: 'Ally', charLevel: 10, partyId: 1 })
      world.apply({ type: 'Party', kind: 'memberState', isPlayer: true, unitId: 2, lifePct: 90 })
      world.getUnit('player', 2)!.flags |= 0x200
      world.apply(decodeD2gsS2cPacket(build0xAB(0, 2, 0x40), DECODE_CTX))
      expect(world.party.get(2)?.lifePct).toBe(90)
    })

    it('writes monster stat 6 = life128 << 8 without reviving dead pets/merc, and computes roster lifePct = (life128 * 100) >> 7', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 2, 'Necro', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 40, classId: 363, x: 5002, y: 5000, lifePct: 0 } })
      world.apply({ type: 'Merc', kind: 'assign', isSummonAction: true, summonAction: 1, petType: 1, classId: 363, ownerId: 1, mercId: 40 })
      const pet = world.pets.get(40)!
      pet.isDead = true
      const mon = world.getUnit('monster', 40)!

      for (const life128 of [0x00, 0x40, 0x80, 0xff]) {
        world.apply(decodeD2gsS2cPacket(build0xAB(1, 40, life128), DECODE_CTX))
        expect(mon.stats.get(6)).toBe(life128 << 8)
        expect(mon.lifePct).toBe(life128)
        expect(world.npcMotion.getUnit(40)?.lifeByte).toBe(life128)
        expect(pet.lifePct).toBe(life128)
        expect(pet.isDead).toBe(true) // NEVER revives dead pet!
      }

      // Remote player roster formula: integer (life128 * 100) >> 7 (no rounding)
      world.apply(decodeD2gsS2cPacket(build0x59(2, 3, 'Pal', 5005, 5000), DECODE_CTX))
      world.apply({ type: 'Party', kind: 'roster', source: 0x5b, unitId: 2, charClass: 3, charName: 'Pal', charLevel: 12, partyId: 1 })
      for (const [life128, expected] of [
        [0, 0],
        [1, 0],
        [64, 50],
        [100, 78], // 10000 >> 7 = 78 (not 78.125)
        [127, 99], // 12700 >> 7 = 99 (not Math.round -> 99)
        [128, 100],
      ] as const) {
        world.apply(decodeD2gsS2cPacket(build0xAB(0, 2, life128), DECODE_CTX))
        expect(world.party.get(2)?.lifePct).toBe(expected)
      }

      // Sentinel unitId 0xFFFFFFFF does not mutate roster (`0x6FB4D630` early exit).
      world.apply(decodeD2gsS2cPacket(build0x59(0xffffffff, 3, 'Sent', 5006, 5000), DECODE_CTX))
      world.apply({ type: 'Party', kind: 'roster', source: 0x5b, unitId: 0xffffffff, charClass: 3, charName: 'Sent', charLevel: 1, partyId: 1 })
      world.apply({ type: 'Party', kind: 'memberState', isPlayer: true, unitId: 0xffffffff, lifePct: 66 })
      world.apply(decodeD2gsS2cPacket(build0xAB(0, 0xffffffff, 0x10), DECODE_CTX))
      expect(world.party.get(0xffffffff)?.lifePct).toBe(66)
    })

    it('I1: preserves dwFlags 0x200 hireling guard on 0x81->0xAC (local & remote), 0x81->0x0A->0xAC, and mirrors onto motionUnit.dwFlags', () => {
      const build0x81 = (petType: number, classId: number, ownerId: number, mercId: number): Uint8Array => {
        const pkt = new Uint8Array(20)
        pkt[0] = 0x81
        pkt[1] = petType & 0xff
        writeU16LE(pkt, 2, classId)
        writeU32LE(pkt, 4, ownerId)
        writeU32LE(pkt, 8, mercId)
        writeU32LE(pkt, 12, 0x1234)
        writeU32LE(pkt, 16, 1)
        return pkt
      }
      const build0xAC = (id: number, classId: number, x: number, y: number, life128: number): Uint8Array => {
        const pkt = new Uint8Array(16)
        pkt[0] = 0xac
        writeU32LE(pkt, 1, id)
        writeU16LE(pkt, 5, classId)
        writeU16LE(pkt, 7, x)
        writeU16LE(pkt, 9, y)
        pkt[11] = life128 & 0xff
        pkt[12] = 16
        pkt[13] = 1 // 4-bit rawMode=1 (MONMODE_NEUTRAL), hasAnimComp=0
        return pkt
      }
      const build0x0A = (unitType: number, id: number): Uint8Array => {
        const pkt = new Uint8Array(6)
        pkt[0] = 0x0a
        pkt[1] = unitType & 0xff
        writeU32LE(pkt, 2, id)
        return pkt
      }

      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Self', 5000, 5000), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x0B(0, 1), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x59(2, 3, 'Ally', 5005, 5000), DECODE_CTX))

      // 1. Local hireling: 0x81 BEFORE 0xAC (`0x6FB57BDC -> 0x6FAFEF6D: |= 0x202`)
      world.apply(decodeD2gsS2cPacket(build0x81(7, 271, 1, 101), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xAC(101, 271, 5001, 5000, 100), DECODE_CTX))
      const localMerc = world.getUnit('monster', 101)!
      expect((localMerc.flags & 0x202)).toBe(0x202)
      expect(((world.npcMotion.getUnit(101)?.dwFlags ?? 0) & 0x202)).toBe(0x202)
      localMerc.stats.set(6, 0x5555)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 101, 0x20), DECODE_CTX))
      expect(localMerc.stats.get(6)).toBe(0x5555)
      expect(localMerc.lifePct).toBe(100)
      expect(world.merc?.lifePct).toBe(100)

      // 2. Remote player's hireling: 0x81 BEFORE 0xAC (`pPet->dwPetType == 7`, any owner)
      world.apply(decodeD2gsS2cPacket(build0x81(7, 271, 2, 102), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xAC(102, 271, 5006, 5000, 112), DECODE_CTX))
      const remoteMerc = world.getUnit('monster', 102)!
      expect((remoteMerc.flags & 0x202)).toBe(0x202)
      expect(((world.npcMotion.getUnit(102)?.dwFlags ?? 0) & 0x202)).toBe(0x202)
      remoteMerc.stats.set(6, 0x7000)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 102, 0x10), DECODE_CTX))
      expect(remoteMerc.stats.get(6)).toBe(0x7000)
      expect(remoteMerc.lifePct).toBe(112)

      // 3a. Remote hireling remove & re-enter (`0x81 -> 0x0A -> 0xAC -> 0xAB`): 0x0A removes remote merc
      // (local own merc 101 is retained by 0x0A per D2Client 0x6FB5CA40), and subsequent 0xAC re-applies 0x202.
      world.apply(decodeD2gsS2cPacket(build0x0A(1, 102), DECODE_CTX))
      expect(world.getUnit('monster', 102)).toBeUndefined()
      world.apply(decodeD2gsS2cPacket(build0xAC(102, 271, 5010, 5010, 90), DECODE_CTX))
      const respawnedRemoteMerc = world.getUnit('monster', 102)!
      expect((respawnedRemoteMerc.flags & 0x202)).toBe(0x202)
      expect(((world.npcMotion.getUnit(102)?.dwFlags ?? 0) & 0x202)).toBe(0x202)
      respawnedRemoteMerc.stats.set(6, 0x4444)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 102, 0x30), DECODE_CTX))
      expect(respawnedRemoteMerc.stats.get(6)).toBe(0x4444)
      expect(respawnedRemoteMerc.lifePct).toBe(90)

      // 3b. Local hireling re-assigned via 0xAC (e.g. LoadAct / same-ID respawn) also retains/re-applies 0x202.
      localMerc.flags = 0
      world.apply(decodeD2gsS2cPacket(build0xAC(101, 271, 5012, 5012, 95), DECODE_CTX))
      const reassignedLocalMerc = world.getUnit('monster', 101)!
      expect((reassignedLocalMerc.flags & 0x202)).toBe(0x202)
      expect(((world.npcMotion.getUnit(101)?.dwFlags ?? 0) & 0x202)).toBe(0x202)
      reassignedLocalMerc.stats.set(6, 0x3333)
      world.apply(decodeD2gsS2cPacket(build0xAB(1, 101, 0x18), DECODE_CTX))
      expect(reassignedLocalMerc.stats.get(6)).toBe(0x3333)
      expect(reassignedLocalMerc.lifePct).toBe(95)

      // 4. Reverse order (`0xAC -> 0x81`): syncHirelingUnitOnAssign113c mirrors 0x203 onto motionUnit.dwFlags
      world.apply(decodeD2gsS2cPacket(build0xAC(103, 271, 5008, 5000, 120), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x81(7, 271, 2, 103), DECODE_CTX))
      expect((world.getUnit('monster', 103)!.flags & 0x203)).toBe(0x203)
      expect(((world.npcMotion.getUnit(103)?.dwFlags ?? 0) & 0x203)).toBe(0x203)
    })
  })

  describe('Gate 2 regression checks (I2, I3, M2, M3)', () => {
    it('I2: drops 0x4C/0x4D/0x99/0x9A with wire casterType=3 (missile) silently with zero throw and zero phantom missile', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 55, classId: 5, x: 5010, y: 5000 } })

      const pkts = [
        build0x4C(3, 9001, 47, 1, 1, 55), // valid missile classId collision & missing missile caster
        build0x4C(3, 9001, 9999, 1, 1, 55), // OOB skillId (previously threw in legacy 0x73 branch)
        build0x4D(3, 9002, 0x0001002f, 1, 5010, 5000), // high-16-bit-nonzero dwSkillId
        build0x4D(3, 9002, 47, 1, 5010, 5000),
        build0x99(3, 9003, 9999, 1, 1, 55, 0),
        build0x99(3, 9003, 47, 1, 1, 55, 1),
        build0x9A(3, 9004, 9999, 1, 5010, 5000, 0),
        build0x9A(3, 9004, 47, 1, 5010, 5000, 1),
      ]
      for (const pkt of pkts) {
        expect(() => world.apply(decodeD2gsS2cPacket(pkt, DECODE_CTX))).not.toThrow()
      }
      expect(world.getUnitsByType('missile')).toHaveLength(0)

      // Legacy synthetic 0x73 shape with unknown classId and explicit `at` also breaks safely without throwing.
      expect(() =>
        world.apply({
          type: 'SkillCast',
          caster: { unitType: 3, id: 9005 },
          skill: 99999,
          level: 1,
          at: { x: 5000, y: 5000 },
          target: { x: 5010, y: 5000 },
        } as unknown as Parameters<ClientWorld['apply']>[0]),
      ).not.toThrow()
    })

    it('I3: 0x99/0x9A with explicit wire param=0 does not leak caster.castState.itemOrigin into ItemCltEffect', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 1, 'Sorc', 5000, 5000), DECODE_CTX))
      world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 60, classId: 5, x: 5010, y: 5000 } })
      const caster = world.getUnit('player', 1)!
      // Simulate an unrelated in-flight item-charge cast on caster.
      caster.castState = {
        skillId: 48,
        targetX: 5010,
        targetY: 5000,
        mode: 10,
        startedAtMs: 0,
        untilMs: 500,
        itemOrigin: true,
      } as typeof caster.castState & { itemOrigin: boolean }

      const spy = vi.spyOn(skillPrgDispatch, 'runItemCltEffect113c')
      try {
        // Explicit wire param=0 on 0x9A and 0x99 (#48 Nova, ItemCltEffect=10) MUST run normal cltdofunc, NOT ItemCltEffect.
        world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 48, 3, 5010, 5000, 0), DECODE_CTX))
        world.apply(decodeD2gsS2cPacket(build0x99(0, 1, 48, 3, 1, 60, 0), DECODE_CTX))
        expect(spy).not.toHaveBeenCalled()

        // Explicit wire param > 0 MUST dispatch ItemCltEffect slot 10.
        world.apply(decodeD2gsS2cPacket(build0x9A(0, 1, 48, 3, 5010, 5000, 1), DECODE_CTX))
        expect(spy).toHaveBeenCalledTimes(1)
        expect(spy.mock.calls[0]?.[3]).toBe(10)

        // Non-triggered cast (triggerParam omitted) still honors castState.itemOrigin === true.
        ;(world as unknown as { spawnMissilesForSkill: (u: typeof caster, id: number, x: number, y: number, lvl: number) => void }).spawnMissilesForSkill(
          caster,
          48,
          5010,
          5000,
          3,
        )
        expect(spy).toHaveBeenCalledTimes(2)
      } finally {
        spy.mockRestore()
      }
    })

    it('M2: mergeStateStats omits/removes (statId, param) entries set to 0 per D2Common.#10188 (0x6FD8A280)', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 2, 'Necro', 5000, 5000), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0x0B(0, 1), DECODE_CTX))
      const p = world.getUnit('player', 1)!
      // Missing stat with value=0 is not inserted.
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 14,
        origin: 0xa8,
        complete: true,
        stats: [
          { statId: 132, param: 0, value: 80 },
          { statId: 133, param: 0, value: 100 },
          { statId: 107, param: 68, value: 0 },
        ],
      })
      expect(p.stats.getStateStats(14)).toEqual([
        { statId: 132, param: 0, value: 80 },
        { statId: 133, param: 0, value: 100 },
      ])
      // Updating existing stat 132 to 0 on noclear=1 state 14 deletes stat 132 while keeping 133.
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 14,
        origin: 0xa8,
        complete: true,
        stats: [{ statId: 132, param: 0, value: 0 }],
      })
      expect(p.stats.getStateStats(14)).toEqual([{ statId: 133, param: 0, value: 100 }])
      expect(p.states.getStateStats(14)).toEqual([{ statId: 133, param: 0, value: 100 }])
      // Zeroing the last entry removes the state stat list cleanly (state bit stays active).
      world.apply({
        type: 'StateSet',
        unit: { unitType: 0, id: 1 },
        state: 14,
        origin: 0xa8,
        complete: true,
        stats: [{ statId: 133, param: 0, value: 0 }],
      })
      expect(p.states.has(14)).toBe(true)
      expect(p.stats.getStateStats(14)).toBeUndefined()
      expect(p.states.getStateStats(14)).toBeUndefined()
    })

    it('M3: StateSet/StateEnd ignore state >= 185 and synthetic 0xAA stops looping after complete=false in L3 and L2', () => {
      const world = new ClientWorld()
      world.apply(decodeD2gsS2cPacket(build0x59(1, 6, 'Sin', 5000, 5000), DECODE_CTX))
      const p = world.getUnit('player', 1)!

      world.apply(decodeD2gsS2cPacket(build0xA7(0, 1, 185), DECODE_CTX))
      world.apply(decodeD2gsS2cPacket(build0xA7(0, 1, 250), DECODE_CTX))
      expect(p.states.has(185)).toBe(false)
      expect(p.states.has(250)).toBe(false)
      expect(() => world.apply(decodeD2gsS2cPacket(build0xA9(0, 1, 185), DECODE_CTX))).not.toThrow()

      // Synthetic 0xAA with trailing entry after an aborted (complete: false) entry: stops at entry 1 in L3 and L2.
      const synth0xAA = {
        type: 'StateSet' as const,
        unit: { unitType: 0 as const, id: 1 },
        state: 14,
        origin: 0xaa as const,
        states: [
          { state: 14, complete: true },
          { state: 32, complete: false },
          { state: 153, complete: true },
        ],
      }
      world.apply(synth0xAA)
      expect(p.states.has(14)).toBe(true)
      expect(p.states.has(32)).toBe(true)
      expect(p.states.has(153)).toBe(false)

      const onStateSetFunc = vi.fn()
      runStateSetFunctions(
        { world, questFx: { onStateSetFunc }, resolveUnitRoomLevelId: () => 4 } as unknown as SessionLevelNavigationHost,
        synth0xAA,
      )
      expect(onStateSetFunc).not.toHaveBeenCalled()
    })
  })
})
