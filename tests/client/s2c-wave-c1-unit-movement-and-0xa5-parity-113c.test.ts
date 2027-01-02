/**
 * Permanent L2/L3 regression tests for S2C Wave C1 (#2134, #2127):
 * 0x0A, 0x0C, 0x0D, 0x0F, 0x15, 0x16, 0x96, 0xAC, 0xA5.
 * Ground truth: v1.13c D2Client.dll & D2Common.dll disassembly.
 */

import { describe, expect, it } from 'vitest'

import { resolveRemoteMoveSpeed } from '../../src/client/motion/interpolate.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { OVERLAY_TXT_ROWS } from '../../src/common/data/overlay-txt-rows.ts'
import { COLLIDE_CORPSE } from '../../src/common/path/collision.ts'
import { PATH_AllocDynamicPath, UNIT_PLAYER, type PathUnit } from '../../src/common/path/index.ts'
import { BitWriter } from '../../src/netproto/core/bit-writer.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { encode0xACAssignNpc } from '../../src/netproto/d2gs/s2c/units.ts'

function u16(v: number): [number, number] {
  return [v & 0xff, (v >>> 8) & 0xff]
}

function u32(v: number): [number, number, number, number] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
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

function makeWorldWithSelf(areaId = 2, x = 5000, y = 5000): ClientWorld {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId })
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    unit: { unitType: 0, id: 1, classId: 4, name: 'Barb', x, y, mode: 1, lifePct: 128 },
  })
  return world
}

describe('S2C Wave C1 L2/L3 client parity (v1.13c D2Client.dll)', () => {
  describe('0x0A RemoveUnit (D2Client.dll 0x6fb5ca40)', () => {
    it('preserves local player own hireling even when dead (no isDead check), while removing regular monsters, teammate mercs, and non-merc pets', () => {
      const session = new OnlineSession()
      const world = session.world
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      world.apply({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000, mode: 1, lifePct: 128 },
      })
      // Own merc (id=100, classId=338, petType=7, owner=1)
      world.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 100, classId: 338, nameId: 1 })
      session.handleS2cPacket(encode0xACAssignNpc({ id: 100, classId: 338, x: 5002, y: 5002, lifePct: 128, mode: 1 }))
      // Teammate's merc (id=101, petType=7, owner=2)
      session.handleS2cPacket(new Uint8Array([0x7a, 1, 7, ...u16(338), ...u32(2), ...u32(101)]))
      session.handleS2cPacket(encode0xACAssignNpc({ id: 101, classId: 338, x: 5004, y: 5002, lifePct: 128, mode: 1 }))
      // Own non-merc summon (id=102, petType=4 Skeleton, owner=1)
      session.handleS2cPacket(new Uint8Array([0x7a, 1, 4, ...u16(363), ...u32(1), ...u32(102)]))
      session.handleS2cPacket(encode0xACAssignNpc({ id: 102, classId: 363, x: 5006, y: 5002, lifePct: 128, mode: 1 }))
      // Regular monster (id=103) and object (id=200)
      session.handleS2cPacket(encode0xACAssignNpc({ id: 103, classId: 19, x: 5008, y: 5002, lifePct: 128, mode: 1 }))
      world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 200, classId: 5, x: 5010, y: 5002, mode: 0 } })

      // Mark own merc completely dead in unit, merc record, and pet roster
      const ownMercUnit = world.getUnit('monster', 100)!
      ownMercUnit.dead = true
      ownMercUnit.mode = 12
      if (world.merc) (world.merc as { isDead: boolean }).isDead = true
      const ownPet = world.pets.get(100)
      if (ownPet) (ownPet as { isDead: boolean }).isDead = true

      // Track interpolator entity for own merc to verify L2 doesn't wipe it
      session.interpolator.startMove({
        unitType: 1,
        unitId: 100,
        fromX: 5002,
        fromY: 5002,
        toX: 5003,
        toY: 5002,
        running: false,
      })

      // 0x0A on own dead merc MUST return without removing while still in _pets (0x6FBCC4D4)
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(100)]))
      expect(world.getUnit('monster', 100)).toBeDefined()
      expect(session.interpolator.getEntityState(1, 100)).not.toBeNull()

      // Per D2Client.dll 0x6fad185f..0x6fad1883, S2C 0x7A(action=0) on local player's own hireling
      // keeps the g_pPetList node marked isDead=true (so 0x0A continues to preserve it).
      session.handleS2cPacket(new Uint8Array([0x7a, 0, 0, ...u16(0), ...u32(0), ...u32(100)]))
      expect(world.pets.get(100)?.isDead).toBe(true)
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(100)]))
      expect(world.getUnit('monster', 100)).toBeDefined()

      // Per D2Client.dll 0x6fb5e1e0 -> 0x6fafa350, S2C 0x9B only writes dead-merc globals and NEVER
      // deletes g_pPetList nodes (0x6fad1840 retains dead own hireling). Once unlinked from _pets
      // (while world.merc stays for HUD/revive UI), subsequent 0x0A MUST remove the monster unit
      // and its interpolator state (D2Client.dll 0x6fb5ca4c..9b).
      session.handleServerEvent({ type: 'Merc', kind: 'stat', nameId: 1, value: 500 })
      expect(world.pets.has(100)).toBe(true)
      expect(world.pets.get(100)?.isDead).toBe(true)
      ;(world as any)._pets.delete(100)
      expect(world.merc?.mercId).toBe(100) // retained for HUD/revive UI
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(100)]))
      expect(world.getUnit('monster', 100)).toBeUndefined()
      expect(session.interpolator.getEntityState(1, 100)).toBeNull()

      // When selfId === 0 (gpPlayer == NULL), 0x0A MUST NOT protect any merc entry
      const noSelf = new ClientWorld()
      noSelf.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 105, classId: 338, nameId: 1 })
      noSelf.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 105, classId: 338, x: 5000, y: 5000, lifePct: 100, mode: 1 })))
      expect(noSelf.getUnit('monster', 105)).toBeDefined()
      noSelf.apply(decodeD2gsS2cPacket(new Uint8Array([0x0a, 1, ...u32(105)])))
      expect(noSelf.getUnit('monster', 105)).toBeUndefined()

      // 0x0A removes teammate merc, own skeleton, regular monster, and object
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(101)]))
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(102)]))
      session.handleS2cPacket(new Uint8Array([0x0a, 1, ...u32(103)]))
      session.handleS2cPacket(new Uint8Array([0x0a, 2, ...u32(200)]))
      expect(world.getUnit('monster', 101)).toBeUndefined()
      expect(world.getUnit('monster', 102)).toBeUndefined()
      expect(world.getUnit('monster', 103)).toBeUndefined()
      expect(world.getUnit('object', 200)).toBeUndefined()
    })
  })

  describe('0x0C NPCGetHit (D2Client.dll 0x6fb5f5f0 / 0x6fafe14d / 0x6facfca0)', () => {
    it('applies bit 7 to monsterData17 bit 0, skips stat 6 and never kills on low7===0, bumps low7>1 by +1, never updates party roster, and drops unknown units', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 50, classId: 19, x: 5010, y: 5010, lifePct: 100, mode: 1 })))
      const mon = world.getUnit('monster', 50)!
      const initialStat6 = mon.stats.get(6)
      expect(initialStat6).toBe(100 << 8)
      world.drainWorldSoundRequests()

      // rawLife = 0x80 -> bit 7 = 1 (monsterData17 bit 0 set), low7 = 0 -> stat 6 unchanged, NOT dead!
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(50), 0x13, 0x02, 0x80])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(1)
      expect(mon.dead).toBe(false)
      expect(mon.mode).not.toBe(0)
      expect(mon.mode).not.toBe(12)
      expect(mon.stats.get(6)).toBe(initialStat6)

      // rawLife = 0x00 -> bit 7 = 0 (monsterData17 bit 0 cleared), low7 = 0 -> still alive, stat 6 unchanged!
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(50), 0x13, 0x02, 0x00])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(0)
      expect(mon.dead).toBe(false)
      expect(mon.stats.get(6)).toBe(initialStat6)

      // rawLife = 0xDA (bit 7 = 1, low7 = 0x5A = 90 > 1 -> 91 << 8)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(50), 0x13, 0x02, 0xda])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(1)
      expect(mon.stats.get(6)).toBe(91 << 8)

      // rawLife = 0x01 (bit 7 = 0, low7 = 1 -> stays 1 << 8, NOT 2 << 8)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(50), 0x13, 0x02, 0x01])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(0)
      expect(mon.stats.get(6)).toBe(1 << 8)

      // 0x0C on own merc with rawLife=0x00 must NOT mark merc dead
      world.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 60, classId: 271, nameId: 2 })
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 60, classId: 271, x: 5002, y: 5002, lifePct: 128, mode: 1 })))
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(60), 0x13, 0x01, 0x00])))
      expect(world.merc?.isDead).toBe(false)
      expect(world.getUnit('monster', 60)?.dead).toBe(false)

      // 0x0C on player (unitType=0) must NOT overwrite party roster HP (only 0x0D does)
      world.apply({
        type: 'Party',
        kind: 'roster',
        unitId: 1,
        charName: 'Barb',
        charClass: 4,
        charLevel: 10,
        partyId: 1,
        lifePct: 92,
      })
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 0, ...u32(1), 0x13, 0x12, 0x10])))
      expect(world.party.get(1)?.lifePct).toBe(92)

      // Unknown units are dropped without allocating phantoms
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 0, ...u32(9991), 0x13, 0x01, 0x50])))
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(9992), 0x13, 0x01, 0x50])))
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 2, ...u32(9993), 0x13, 0x01, 0x50])))
      expect(world.getUnit('player', 9991)).toBeUndefined()
      expect(world.getUnit('monster', 9992)).toBeUndefined()
      expect(world.getUnit('object', 9993)).toBeUndefined()
    })

    it('enqueues onto unit.queuedPackets when deferUnitPackets113c is enabled', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)
      world.deferUnitPackets113c = true
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 51, classId: 19, x: 5005, y: 5005, lifePct: 100, mode: 1 })))
      const mon = world.getUnit('monster', 51)!
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0c, 1, ...u32(51), 0x13, 0x02, 0xda])))
      expect(mon.queuedPackets.length).toBeGreaterThanOrEqual(1)
      expect(mon.stats.get(6)).toBe(100 << 8) // deferred until tick drain
    })
  })

  describe('0x0D PlayerStop (D2Client.dll 0x6fb5f590 / 0x6fac9830)', () => {
    it('cmd 0x13 skips cancel, preserves mode & castState, attaches all 7 elemental hit overlays, applies flag-1 drift (tol 10), updates roster; only 0x14 enters KB (19)', () => {
      const session = new OnlineSession()
      const world = session.world
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      world.apply({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 4, name: 'Barb', x: 5000, y: 5000, mode: 1, lifePct: 128 },
      })
      // Remote player id=2 at (5010, 5010), running & casting
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 0, id: 2, classId: 1, name: 'Peer', x: 5010, y: 5010, mode: 3, lifePct: 128 },
      })
      world.apply({
        type: 'Party',
        kind: 'roster',
        unitId: 2,
        charName: 'Peer',
        charClass: 1,
        charLevel: 20,
        partyId: 1,
        lifePct: 100,
      })
      const peer = world.getUnit('player', 2)!
      peer.mode = 3
      peer.castState = { skillId: 47, targetX: 5020, targetY: 5010, startedAtMs: 0, untilMs: 5000, mode: 10 }
      session.interpolator.startMove({
        unitType: 0,
        unitId: 2,
        fromX: 5010,
        fromY: 5010,
        toX: 5030,
        toY: 5010,
        running: true,
      })

      // Verify all 7 elemental hit overlays (0x6fac9a2d..0x6fac9a96)
      const elemMap: ReadonlyArray<readonly [number, number]> = [
        [0x10, 0x36],
        [0x20, 0x51],
        [0x30, 0x24],
        [0x40, 0x01],
        [0x70, 0x93],
        [0x80, 0x15],
        [0x90, 0x71],
      ]
      for (const [elem, expectedOverlay] of elemMap) {
        const expectedToken = OVERLAY_TXT_ROWS[expectedOverlay]!.name.trim().toLowerCase()
        peer.overlays = []
        session.handleS2cPacket(
          new Uint8Array([0x0d, 0, ...u32(2), 0x13, ...u16(5018), ...u16(5010), elem | 0x02, 77]),
        )
        expect(peer.mode).toBe(3) // NEVER clobbered to 19
        expect(peer.castState?.skillId).toBe(47) // NEVER cancelled
        expect(peer.overlays.some((o) => o.token === expectedToken)).toBe(true)
        expect(peer.x).toBe(5010) // drift 8 <= flag-1 threshold 10 -> no snap
        expect(world.party.get(2)?.lifePct).toBe(77) // 0x0D updates roster HP
        expect(session.interpolator.getEntityState(0, 2)?.moving).toBe(true) // L2 did NOT stop remote move
      }

      // Low nibble 0 does NOT attach elemental overlay
      peer.overlays = []
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x13, ...u16(5018), ...u16(5010), 0x10, 75]))
      expect(peer.overlays).toHaveLength(0)

      // Flag-1 drift > 10 snaps remote player
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x13, ...u16(5025), ...u16(5010), 0x01, 70]))
      expect(peer.x).toBe(5025)
      expect(peer.mode).toBe(3)

      // Non-mode commands 0x02 (unitType, unitId) / 0x15 (spell target) / 0x16 (targetType, targetId) /
      // invalid 0x11 must NOT collapse mode to neutral AND must NOT drift-check non-coordinate payloads (0x6fac9830)!
      const prevServerX = peer.lastServerX
      const prevServerY = peer.lastServerY
      for (const cmd of [0x02, 0x15, 0x16, 0x11]) {
        session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), cmd, ...u16(1), ...u16(42), 0, 70]))
        expect(peer.mode).toBe(3)
        expect(peer.x).toBe(5025)
        expect(peer.y).toBe(5010)
        expect(peer.lastServerX).toBe(prevServerX)
        expect(peer.lastServerY).toBe(prevServerY)
      }

      // Locomotion cmds 0x00/0x01/0x17/0x18 with ev.at=(0,0) fall back to NU (1) / TN (5) with moving=false
      for (const locoCmd of [0x00, 0x01, 0x17, 0x18]) {
        peer.mode = 3
        peer.moving = true
        world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), locoCmd, ...u16(0), ...u16(0), 0, 70])))
        expect(peer.mode).toBe(1)
        expect(peer.moving).toBe(false)
      }
      peer.mode = 3
      peer.castState = { skillId: 47, targetX: 5020, targetY: 5010, startedAtMs: 0, untilMs: 5000, mode: 10 }

      // cmd 0x14 enters PLRMODE_KNOCKBACK (19) and cancels castState
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x14, ...u16(5028), ...u16(5010), 0x01, 65]))
      expect(peer.mode).toBe(19)
      expect(peer.castState).toBeUndefined()

      // cmd 0x09 (DD) never overwrites coordinates
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x09, ...u16(5999), ...u16(5999), 0, 0]))
      expect(peer.mode).toBe(17)
      expect(peer.x).toBe(5025)

      // cmd 0x08 (DT) runs flag-0 drift check (tol 15 for remote) BEFORE entering mode 0
      peer.dead = false
      peer.mode = 1
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x08, ...u16(5060), ...u16(5010), 0, 0]))
      expect(peer.mode).toBe(0)
      expect(peer.x).toBe(5060)

      // Unknown player unit is dropped (no phantom)
      session.handleS2cPacket(new Uint8Array([0x0d, 0, ...u32(8888), 0x07, ...u16(5000), ...u16(5000), 0, 100]))
      expect(world.getUnit('player', 8888)).toBeUndefined()

      // When selfId === 0, remote player death via 0x0D must NOT set isSelfDead
      const noSelf = new ClientWorld()
      noSelf.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 2, classId: 1, name: 'Remote', x: 5000, y: 5000, mode: 1 } })
      noSelf.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 0, ...u32(2), 0x08, ...u16(5000), ...u16(5000), 0, 0])))
      expect(noSelf.getUnit('player', 2)?.mode).toBe(0)
      expect(noSelf.isSelfDead).toBe(false)
    })

    it('0x0D with unitType=1 dispatches via monster cmd table and updates stat 6 + monsterData17 on cmd 0x13 (0x6fafe14d)', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 70, classId: 19, x: 5010, y: 5010, lifePct: 128, mode: 1 })))
      const mon = world.getUnit('monster', 70)!
      // cmd 0x06 is MONMODE_GH (3, not PLRMODE_GH 4); cmd 0x0C is MONMODE_S1 (8, invalid for player).
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 1, ...u32(70), 0x06, ...u16(5010), ...u16(5010), 0, 120])))
      expect(mon.dead).toBe(false)
      expect(mon.mode).toBe(3)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 1, ...u32(70), 0x0c, ...u16(5010), ...u16(5010), 0, 120])))
      expect(mon.mode).toBe(8)
      // Monster cmd 0x13 via 0x0D: msg[0]=u16@7 (hitClass), msg[1]=u16@9 (rawLife = 0xC8 -> bit7=1, low7=72 -> 73<<8)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 1, ...u32(70), 0x13, ...u16(0x02), ...u16(0xc8), 0, 0])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(1)
      expect(mon.stats.get(6)).toBe(73 << 8)
      // low7 === 0 clears bit 0, leaves stat 6 unchanged, never kills
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x0d, 1, ...u32(70), 0x13, ...u16(0x02), ...u16(0x00), 0, 0])))
      expect((mon.monsterData17 ?? 0) & 1).toBe(0)
      expect(mon.stats.get(6)).toBe(73 << 8)
      expect(mon.dead).toBe(false)
    })
  })

  describe('0x0F PlayerMove (D2Client.dll 0x6fb5f510)', () => {
    it('resolveRemoteMoveSpeed only treats 0x17/0x18 as run speed (class-of-bug sweep for & 0x02)', () => {
      const walkRes = resolveRemoteMoveSpeed({ moveType: 0x01, unitType: 0 })
      const runRes = resolveRemoteMoveSpeed({ moveType: 0x17, unitType: 0 })
      expect(walkRes.running).toBe(false)
      expect(runRes.running).toBe(true)
      expect(runRes.speedSubTilesPerSec).toBeGreaterThan(walkRes.speedSubTilesPerSec)
      expect(resolveRemoteMoveSpeed({ moveType: 0x18, unitType: 0 })).toEqual(runRes)
      for (const nonRun of [0x02, 0x06, 0x0a, 0x12, 0x13, 0x16]) {
        const res = resolveRemoteMoveSpeed({ moveType: nonRun, unitType: 0 })
        expect(res.running).toBe(false)
        expect(res.speedSubTilesPerSec).toBe(walkRes.speedSubTilesPerSec)
      }
    })

    it('runs 0x6fada1b0 drift check on from (no blind snap), handles moveType=0x13 with hitClass overlay without cancelling mode, and drops unknown units', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)
      const self = world.getUnit('player', 1)!
      self.mode = 3
      self.castState = { skillId: 47, targetX: 5020, targetY: 5000, startedAtMs: 0, untilMs: 5000, mode: 10 }

      // Local player moveType=0x13, from=(5003, 5000) (within flag-0 tol 7), hitClass=0x32 (lightning -> overlay 0x24)
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(1), 0x13, ...u16(5004), ...u16(5000), 0x32, ...u16(5003), ...u16(5000)]),
        ),
      )
      expect(self.mode).toBe(3)
      expect(self.castState?.skillId).toBe(47)
      expect(self.x).toBe(5000)
      expect(world.self.x).toBe(5000)
      expect(self.overlays.some((o) => o.token === OVERLAY_TXT_ROWS[0x24]!.name.trim().toLowerCase())).toBe(true)

      // Unknown player unit dropped
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(9123), 0x17, ...u16(5010), ...u16(5010), 0, ...u16(5000), ...u16(5000)]),
        ),
      )
      expect(world.getUnit('player', 9123)).toBeUndefined()

      // Remote player within tol 15 is NOT snapped; > 15 IS snapped
      world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 2, classId: 1, name: 'R', x: 5000, y: 5000, mode: 1 } })
      const remote = world.getUnit('player', 2)!
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(2), 0x17, ...u16(5020), ...u16(5000), 0, ...u16(5010), ...u16(5000)]),
        ),
      )
      expect(remote.x).toBe(5000)
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(2), 0x17, ...u16(5040), ...u16(5000), 0, ...u16(5030), ...u16(5000)]),
        ),
      )
      expect(remote.x).toBe(5030)

      // 0x0F player moveType=0x13 delegates to cmd 0x13 and executes flag-1 drift check (tol 10) on ev.to (0x6fac9ac2)
      remote.mode = 3
      remote.castState = { skillId: 47, targetX: 5050, targetY: 5000, startedAtMs: 0, untilMs: 5000, mode: 10 }
      remote.overlays = []
      // from=(5032, 5000) within flag-0 tol 15, to=(5045, 5000) exceeds flag-1 tol 10 -> snaps to 5045!
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(2), 0x13, ...u16(5045), ...u16(5000), 0x22, ...u16(5032), ...u16(5000)]),
        ),
      )
      expect(remote.x).toBe(5045)
      expect(remote.mode).toBe(3)
      expect(remote.castState?.skillId).toBe(47)
      expect(remote.overlays.some((o) => o.token === OVERLAY_TXT_ROWS[0x51]!.name.trim().toLowerCase())).toBe(true)
      // to=(5052, 5000) delta 7 <= flag-1 tol 10 -> no snap
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 0, ...u32(2), 0x13, ...u16(5052), ...u16(5000), 0x01, ...u16(5046), ...u16(5000)]),
        ),
      )
      expect(remote.x).toBe(5045)

      // 0x0F monster moveType=0x13 mirrors stat 6 when low7 > 0 and leaves stat 6 untouched on low7 === 0 (0x6fafe14d)
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 71, classId: 19, x: 5010, y: 5010, lifePct: 100, mode: 1 })))
      const mon = world.getUnit('monster', 71)!
      mon.castState = { skillId: 36, targetX: 5000, targetY: 5000, startedAtMs: 0, untilMs: 5000, mode: 7 }
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 1, ...u32(71), 0x13, ...u16(0x02), ...u16(0xaa), 0, ...u16(5010), ...u16(5010)]),
        ),
      )
      expect((mon.monsterData17 ?? 0) & 1).toBe(1)
      expect(mon.stats.get(6)).toBe(43 << 8) // low7 = 0x2a = 42 > 1 -> 43 << 8
      expect(mon.castState?.skillId).toBe(36)
      world.apply(
        decodeD2gsS2cPacket(
          new Uint8Array([0x0f, 1, ...u32(71), 0x13, ...u16(0x02), ...u16(0x80), 0, ...u16(5010), ...u16(5010)]),
        ),
      )
      expect(mon.stats.get(6)).toBe(43 << 8)
      expect(mon.dead).toBe(false)
    })
  })

  describe('0x15 ReassignPlayer (D2Client.dll 0x6fb5f640 -> 0x6fb57e20)', () => {
    it('drops unknown units, never hijacks selfId===0, never teleports/revives dead units, sets warp fade on snap (unless warp skill), and refreshes act & collision masks', () => {
      // Fresh world with selfId === 0: must drop unknown and NOT hijack selfId
      const bare = new ClientWorld()
      bare.apply(decodeD2gsS2cPacket(new Uint8Array([0x15, 0, ...u32(42), ...u16(5100), ...u16(5100), 1])))
      expect(bare.selfId).toBe(0)
      expect(bare.getUnit('player', 42)).toBeUndefined()

      // Live local player in Act 2 (areaId=40 -> nAct=1)
      const session = new OnlineSession()
      const world = session.world
      world.apply({ type: 'LoadAct', act: 1, mapSeed: 1, areaId: 40 })
      world.apply({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000, mode: 5, lifePct: 128 },
      })
      session.predictor.setPosition(5000, 5000)
      const self = world.getUnit('player', 1)!

      // Live teleport with snap=1 & no warp skill -> moves, sets warpFadeUntilMs (+500ms), act=1, collisionMask=0x1c09
      world.apply(
        decodeD2gsS2cPacket(new Uint8Array([0x15, 0, ...u32(1), ...u16(5120), ...u16(5130), 1])),
        10_000,
      )
      expect(self.x).toBe(5120)
      expect(self.y).toBe(5130)
      expect(self.act).toBe(1)
      expect(self.collisionMask).toBe(0x1c09)
      expect(world.warpFadeUntilMs).toBe(10_500)

      // Active Teleport (#54, warp flag) suppresses fade
      self.castState = { skillId: 54, targetX: 5150, targetY: 5150, startedAtMs: 11_000, untilMs: 11_500, mode: 10 }
      world.apply(
        decodeD2gsS2cPacket(new Uint8Array([0x15, 0, ...u32(1), ...u16(5150), ...u16(5150), 1])),
        11_000,
      )
      expect(world.warpFadeUntilMs).toBe(10_500) // not bumped to 11_500

      // OOB usedSkillId must NOT throw in skillHasWarp113c and proceeds to warp fade (D2Client.dll 0x6fb57ee7)
      self.castState = { skillId: 9999, targetX: 5150, targetY: 5150, startedAtMs: 12_000, untilMs: 12_500, mode: 10 }
      expect(() =>
        world.apply(
          decodeD2gsS2cPacket(new Uint8Array([0x15, 0, ...u32(1), ...u16(5150), ...u16(5150), 1])),
          12_000,
        ),
      ).not.toThrow()
      expect(world.warpFadeUntilMs).toBe(12_500)

      // Dead local player: NEVER teleported, NEVER revived (0x6fb57e80), L2 predictor untouched!
      self.dead = true
      self.mode = 17
      world.apply({ type: 'UnitMode', unitType: 0, id: 1, mode: 17 })
      session.predictor.setPosition(5150, 5150)
      session.handleS2cPacket(new Uint8Array([0x15, 0, ...u32(1), ...u16(5400), ...u16(5400), 1]))
      expect(self.x).toBe(5150)
      expect(self.y).toBe(5150)
      expect(self.dead).toBe(true)
      expect(self.mode).toBe(17)
      expect(world.isSelfDead).toBe(true)
      expect(session.predictor.getSnapshot().x).toBe(5150)

      // Live monster gets footprintCollisionMask = 0x100; dead monster skips teleport & footprint
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 80, classId: 19, x: 5160, y: 5160, lifePct: 128, mode: 1 })))
      const liveMon = world.getUnit('monster', 80)!
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x15, 1, ...u32(80), ...u16(5170), ...u16(5170), 0])))
      expect(liveMon.x).toBe(5170)
      expect(liveMon.footprintCollisionMask).toBe(0x100)
      expect(liveMon.act).toBe(1)

      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 81, classId: 19, x: 5160, y: 5160, lifePct: 0, mode: 12 })))
      const deadMon = world.getUnit('monster', 81)!
      deadMon.dead = true
      deadMon.footprintCollisionMask = 0
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x15, 1, ...u32(81), ...u16(5300), ...u16(5300), 0])))
      expect(deadMon.x).toBe(5160)
      expect(deadMon.dead).toBe(true)
      expect(deadMon.footprintCollisionMask).toBe(0)
    })
  })

  describe('0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0)', () => {
    it('runs 0x6fada1b0 drift check for ALL unit types (local player, remote player, monster, object) and syncs L2 interpolator', () => {
      const session = new OnlineSession()
      const world = session.world
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      world.apply({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 4, name: 'Self', x: 5000, y: 5000, mode: 1 },
      })
      session.predictor.setPosition(5000, 5000)
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 0, id: 2, classId: 1, name: 'PeerNear', x: 5000, y: 5000, mode: 1 },
      })
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 0, id: 3, classId: 2, name: 'PeerFar', x: 5000, y: 5000, mode: 1 },
      })
      session.interpolator.startMove({
        unitType: 0,
        unitId: 3,
        fromX: 5000,
        fromY: 5000,
        toX: 5005,
        toY: 5000,
        running: false,
      })
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 40, classId: 19, x: 5000, y: 5000, lifePct: 128, mode: 1 })))
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 2, id: 50, classId: 5, x: 5000, y: 5000, mode: 0 },
      })

      const pkt = new Uint8Array([
        0x16,
        ...u16(4 + 5 * 9),
        5,
        0, ...u32(1), ...u16(5012), ...u16(5000), // local player: records lastServerX/Y & drift without teleporting
        0, ...u32(2), ...u16(5010), ...u16(5000), // remote player within tol 15: stays at 5000
        0, ...u32(3), ...u16(5025), ...u16(5005), // remote player > tol 15: snaps + L2 interpolator snaps
        1, ...u32(40), ...u16(5030), ...u16(5000), // monster > tol 15: snaps
        2, ...u32(50), ...u16(5040), ...u16(5000), // object > tol 15: snaps
      ])
      session.handleS2cPacket(pkt)

      const self = world.getUnit('player', 1)!
      expect(self.x).toBe(5000)
      expect(self.lastServerX).toBe(5012)
      expect(world.lastSelfDriftCheck?.drifted).toBe(true)

      expect(world.getUnit('player', 2)?.x).toBe(5000)
      expect(world.getUnit('player', 3)?.x).toBe(5025)
      expect(world.getUnit('player', 3)?.y).toBe(5005)
      expect(session.interpolator.getEntityState(0, 3)?.x).toBe(5025)
      expect(world.getUnit('monster', 40)?.x).toBe(5030)
      expect(world.getUnit('object', 50)?.x).toBe(5040)
    })
  })

  describe('0x96 WalkVerify (D2Client.dll 0x6fb5d950)', () => {
    it('syncs stat 10 (stamina<<8), passes (x+dx)&0xFFFF with 0x80->+128 to drift check, downgrades run when stamina===0, updates L2 predictor, and ignores missing self', () => {
      // Missing selfUnit -> no-op
      const bare = new ClientWorld()
      bare.apply(decodeD2gsS2cPacket(build0x96(50, 5000, 5000, 0, 0)))
      expect(bare.lastSelfDriftCheck).toBeNull()

      const session = new OnlineSession()
      const world = session.world
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      world.apply({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 4, name: 'Barb', x: 0xffc0, y: 5000, mode: 3 },
      })
      session.predictor.setPosition(0xffc0, 5000)

      // stamina=150, dx=0x80 (+128 -> wraps (0xffc0 + 128) & 0xffff = 0x0040), dy=0xff (-1 -> 4999)
      session.handleS2cPacket(build0x96(150, 0xffc0, 5000, 0x80, 0xff))
      const self = world.getUnit('player', 1)!
      expect(self.stats.get(10)).toBe(150 << 8)
      expect(world.lastSelfDriftCheck?.targetX).toBe(0x0040)
      expect(world.lastSelfDriftCheck?.targetY).toBe(4999)
      expect(session.predictor.isStaminaExhausted()).toBe(false)

      // stamina=0 while running (mode 3) -> predictor exhausted + mode downgraded to walk (2)
      session.handleS2cPacket(build0x96(0, 5010, 5012, 0, 0))
      expect(self.stats.get(10)).toBe(0)
      expect(self.x).toBe(5010)
      expect(self.y).toBe(5012)
      expect(self.mode).toBe(2)
      expect(session.predictor.isStaminaExhausted()).toBe(true)

      // stamina recovers -> predictor exhaustion cleared
      session.handleS2cPacket(build0x96(40, 5010, 5012, 0, 0))
      expect(session.predictor.isStaminaExhausted()).toBe(false)
    })
  })

  describe('0xAC AssignNPC L3 init (D2Client.dll 0x6fb5e648..0x6fb5e730)', () => {
    it('preserves un-clamped mode & dual owners, initializes stat 6/7 for non-own-merc, skips stat 6/7 for all 5 own hireling classes, clears NODRAW on mode=1, and sets stat 0x148=(x+y)&0xffff', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)

      // Regular monster in mode 8 (S1) with wrapping x+y
      const monWire = encode0xACAssignNpc({
        id: 300,
        classId: 19,
        x: 0xfff0,
        y: 0x0025,
        lifePct: 95,
        mode: 8,
        isUnique: true,
        isSuperUnique: true,
        superUniqueId: -1,
        bossMods: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        nameSeed: 0x9942,
        monsterOwnerId: 0x10203040,
        playerOwnerId: 0x00000007,
      })
      world.apply(decodeD2gsS2cPacket(monWire))
      const mon = world.getUnit('monster', 300)!
      expect(mon.mode).toBe(8)
      expect(mon.nameSeed).toBe(0x42)
      expect(mon.superUniqueId).toBe(-1)
      expect(mon.monsterOwnerId).toBe(0x10203040)
      expect(mon.playerOwnerId).toBe(7)
      expect(mon.stats.get(7)).toBe(0x8000)
      expect(mon.stats.get(6)).toBe(95 << 8)
      expect(mon.stats.get(0x148)).toBe((0xfff0 + 0x0025) & 0xffff)

      // Teammate's hireling (classId=338, owner=2): MUST still get stat 7=0x8000 & stat 6=life<<8
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0x7a, 1, 7, ...u16(338), ...u32(2), ...u32(301)])))
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 301, classId: 338, x: 5001, y: 5002, lifePct: 64, mode: 1 })))
      const otherMerc = world.getUnit('monster', 301)!
      expect(otherMerc.stats.get(7)).toBe(0x8000)
      expect(otherMerc.stats.get(6)).toBe(64 << 8)
      expect(otherMerc.stats.get(0x148)).toBe((5001 + 5002) & 0xffff)

      // All 5 D2Common.#11104 own hireling classes skip overwriting stat 6/7 & clear clientNoDraw on mode=1
      for (const [idx, hcIdx] of [271, 338, 359, 560, 561].entries()) {
        const w2 = makeWorldWithSelf(2, 5000, 5000)
        const mercId = 400 + idx
        w2.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId, classId: hcIdx, nameId: 1 })
        w2.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: mercId, classId: hcIdx, x: 5010, y: 5020, lifePct: 80, mode: 1 })))
        // 0x9E..0xA2 (D2Client.dll 0x6fb5ea40) require the monster unit to exist in table[1]
        w2.apply({ type: 'Merc', kind: 'stat', mercId, stat: 6, value: 1234 << 8 })
        w2.apply({ type: 'Merc', kind: 'stat', mercId, stat: 7, value: 1500 << 8 })
        const own = w2.getUnit('monster', mercId)!
        own.clientNoDraw = true
        // Re-assign while alive or dead: stat 6/7 preserved (not overwritten by 50<<8 / 0x8000) & clientNoDraw cleared on mode=1
        if (w2.merc) (w2.merc as { isDead: boolean }).isDead = true
        w2.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: mercId, classId: hcIdx, x: 5011, y: 5022, lifePct: 50, mode: 1 })))
        expect(own.stats.get(6)).toBe(1234 << 8)
        expect(own.stats.get(7)).toBe(1500 << 8)
        expect(own.stats.get(0x148)).toBe((5011 + 5022) & 0xffff)
        expect(w2.merc?.stats.get(0x148)).toBeUndefined()
        expect(own.clientNoDraw).toBe(false)
      }

      // 0x7A(action=0) keeps local player's own hireling in _pets marked isDead=true (0x6fad185f..0x6fad1883).
      // S2C 0x9B (0x6fafa350) never removes g_pPetList nodes; once unlinked from _pets (while world.merc stays
      // for HUD), 0xAC no longer skips stat 6/7 (D2Client.dll 0x6fb5e687..0x6fb5e6bc walks 0x6fbcc4d4 only).
      const w3 = makeWorldWithSelf(2, 5000, 5000)
      w3.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 450, classId: 271, nameId: 1 })
      w3.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 450, classId: 271, x: 5000, y: 5000, lifePct: 80, mode: 1 })))
      w3.apply({ type: 'Merc', kind: 'stat', mercId: 450, stat: 6, value: 900 << 8 })
      w3.apply({ type: 'Merc', kind: 'stat', mercId: 450, stat: 7, value: 1000 << 8 })
      w3.apply(decodeD2gsS2cPacket(new Uint8Array([0x7a, 0, 0, ...u16(0), ...u32(0), ...u32(450)])))
      expect(w3.pets.get(450)?.isDead).toBe(true)
      w3.apply({ type: 'Merc', kind: 'stat', nameId: 1, value: 500 })
      expect(w3.pets.has(450)).toBe(true)
      ;(w3 as any)._pets.delete(450)
      expect(w3.merc?.mercId).toBe(450)
      w3.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 450, classId: 271, x: 5000, y: 5000, lifePct: 40, mode: 1 })))
      expect(w3.getUnit('monster', 450)?.stats.get(7)).toBe(0x8000)
      expect(w3.getUnit('monster', 450)?.stats.get(6)).toBe(40 << 8)

      // When selfId === 0 (gpPlayer == NULL), 0xAC also writes standard stat 6/7
      const wNoSelf = new ClientWorld()
      wNoSelf.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 451, classId: 271, nameId: 1 })
      wNoSelf.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 451, classId: 271, x: 5000, y: 5000, lifePct: 55, mode: 1 })))
      expect(wNoSelf.getUnit('monster', 451)?.stats.get(7)).toBe(0x8000)
      expect(wNoSelf.getUnit('monster', 451)?.stats.get(6)).toBe(55 << 8)
    })
  })

  describe('0xA5 ForceStopSkill (D2Client.dll 0x6fb5f7f0)', () => {
    it('drops unknown units & OOB skillIds, dispatches srvdofunc 0x43/0x4C/0x4D/0x4E, stops WW sound 2531 without castState, restores Leap collision, and clears only state 18 for other valid skills', () => {
      const world = makeWorldWithSelf(2, 5000, 5000)
      const self = world.getUnit('player', 1)!

      // Unknown unit -> no phantom
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(7777), ...u16(107)])))
      expect(world.getUnit('player', 7777)).toBeUndefined()

      // OOB skillId (357, 0xFFFF) -> returns early without clearing states 18/54
      self.states.add(18)
      self.states.add(54)
      self.castState = { skillId: 107, targetX: 5010, targetY: 5000, startedAtMs: 0, untilMs: 2000, mode: 18 }
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(357)])))
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(0xffff)])))
      expect(self.states.has(18)).toBe(true)
      expect(self.states.has(54)).toBe(true)
      expect(self.castState?.skillId).toBe(107)

      // srvdofunc 0x43: Charge (#107) -> 0x6FADB4C0 sets usedSkillFlags bit 1 (when bit 0 set), clears state 54 & 18,
      // and preserves castState so CltDo[37] (0x6FADB6E0) executes handleChargeStopped() on tick.
      self.usedSkillFlags = 0x01
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(107)])))
      expect(self.usedSkillFlags).toBe(0x03)
      expect(self.states.has(54)).toBe(false)
      expect(self.states.has(18)).toBe(false)
      expect(self.castState?.skillId).toBe(107)
      // Stepping ticks runs CltDo[37] handleChargeStopped(): clears usedSkillFlags, truncates SQ, and finishes castState.
      world.tick(40, 40)
      expect(self.usedSkillFlags).toBe(0)
      world.tick(40, 80)
      expect(self.castState).toBeUndefined()

      // srvdofunc 0x43: SerpentCharge (#352) on monster -> also clears state 54 & 18 + sets bit 1
      world.apply(decodeD2gsS2cPacket(encode0xACAssignNpc({ id: 90, classId: 59, x: 5010, y: 5010, lifePct: 128, mode: 1 })))
      const viper = world.getUnit('monster', 90)!
      viper.states.add(18)
      viper.states.add(54)
      viper.usedSkillFlags = 0x01
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 1, ...u32(90), ...u16(352)])))
      expect(viper.usedSkillFlags).toBe(0x03)
      expect(viper.states.has(54)).toBe(false)
      expect(viper.states.has(18)).toBe(false)

      // srvdofunc 0x4C: Whirlwind (#151) WITHOUT active castState -> still emits unit-sound-stop 2531 (0x9E3)!
      world.drainWorldSoundRequests()
      self.castState = undefined
      self.usedSkillFlags = 0x01
      self.states.add(18)
      self.states.add(174)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(151)])))
      const stops = world
        .drainWorldSoundRequests()
        .filter((r) => r.kind === 'unit-sound-stop' && r.soundId === 0x9e3)
      expect(stops).toHaveLength(1)
      expect(self.usedSkillFlags).toBe(0x03)
      expect(self.states.has(18)).toBe(false)
      expect(self.states.has(174)).toBe(false)

      // srvdofunc 0x4D/0x4E: Leap (#132) & Leap Attack (#143) restore landing collision (0x80/0x1C09/pathType 7 player; 0x100/0x3C01/pathType 2 monster)
      self.footprintCollisionMask = 0
      self.collisionMask = 0
      self.altitude = 45
      self.states.add(18)
      self.overlays = []
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(132)])))
      expect(self.footprintCollisionMask).toBe(0x80)
      expect(self.collisionMask).toBe(0x1c09)
      expect(self.pathType).toBe(7)
      expect(self.altitude).toBe(0)
      expect(self.states.has(18)).toBe(false)

      viper.footprintCollisionMask = 0
      viper.collisionMask = 0
      viper.states.add(18)
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 1, ...u32(90), ...u16(143)])))
      expect(viper.footprintCollisionMask).toBe(0x100)
      expect(viper.collisionMask).toBe(0x3c01)
      expect(viper.pathType).toBe(2)
      expect(viper.states.has(18)).toBe(false)

      // Dead monster on Leap force-stop applies D2Common.#10084 -> COLLIDE_CORPSE (0x8000), not 0!
      viper.dead = true
      viper.mode = 12
      viper.footprintCollisionMask = 0x10
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 1, ...u32(90), ...u16(132)])))
      expect(viper.footprintCollisionMask).toBe(COLLIDE_CORPSE)
      expect(world.npcMotion.getUnit(90)?.pDynamicPath?.nFootprintCollisionMask).toBe(COLLIDE_CORPSE)

      // Dead player on Leap force-stop keeps footprint 0x80 and invokes PATH_SetUnitDeadCollision (stamping COLLIDE_CORPSE)
      const playerRoom = world.npcMotion.findOrCreateRoomAt(5000, 5000, null)
      const deadPlayerPathUnit: PathUnit = {
        dwUnitType: UNIT_PLAYER,
        dwClassId: 4,
        dwUnitId: 1,
        dwAnimMode: 17,
        dwFlags: 0x10000,
        dwFlagEx: 0,
        pDynamicPath: null,
        pStaticPath: null,
        objectTxt: null,
      }
      deadPlayerPathUnit.pDynamicPath = PATH_AllocDynamicPath(playerRoom, 5000, 5000, deadPlayerPathUnit, false)
      ;(world as unknown as { _playerPathUnits: Map<number, PathUnit> })._playerPathUnits.set(1, deadPlayerPathUnit)
      self.dead = true
      self.mode = 17
      self.footprintCollisionMask = 0
      self.collisionMask = 0
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(132)])))
      expect(self.footprintCollisionMask).toBe(0x80)
      expect(self.collisionMask).toBe(0x1c09)
      expect(self.pathType).toBe(7)
      expect(deadPlayerPathUnit.pDynamicPath.nFootprintCollisionMask).toBe(0x80)
      if (playerRoom?.grid) {
        expect(playerRoom.grid.get(5000, 5000) & COLLIDE_CORPSE).toBe(COLLIDE_CORPSE)
      }
      self.dead = false
      self.mode = 1

      // Other valid skill (#36 Fire Bolt) clears state 18 ONLY (leaves state 54 and unrelated castState untouched)
      self.states.add(18)
      self.states.add(54)
      self.castState = { skillId: 36, targetX: 5010, targetY: 5000, startedAtMs: 0, untilMs: 2000, mode: 10 }
      world.apply(decodeD2gsS2cPacket(new Uint8Array([0xa5, 0, ...u32(1), ...u16(36)])))
      expect(self.states.has(18)).toBe(false)
      expect(self.states.has(54)).toBe(true)
      expect(self.castState?.skillId).toBe(36)
    })
  })
})
