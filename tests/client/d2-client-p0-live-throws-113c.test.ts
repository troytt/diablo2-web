/**
 * Permanent v1.13c parity regression tests for Phase 2 Client D2 P0 Class 1 defects
 * (unguarded live-path throws & half-initialized unit table corruption) + swept siblings:
 * - #2166: CLI-S1-D2Client-0x6FB57780-01 (CreateMonster 0xAC pre-insert bounds + truncated nameSeed)
 *          & CLI-S1-D2Client-0x6FB03C30-01 (PalShift_LoadMonsterPalShift / resolveMonsterColormap113c)
 *          + sibling 0x51 AssignObject pre-insert bounds (0..572) & STATE_CHANGECLASS (0x6FAFD610)
 * - #2185: CLI-S3-D2Client-0x6FB6BB40-01 (MissCltDoFunc[17] cursecenter #191 / mindblast center #576)
 *          + swept 25 Hz missile/0x73 siblings (horadricstaff #338, orbmist #368, CreateMissile, CltHit16, lobFrames)
 * - #2184: CLI-S3-D2Client-0x6FB088B0-01 (#338 NecromageMissile, compVariants[11])
 *          & CLI-S3-D2Client-0x6FB08990-01 (#335 DoomKnightMissile, compVariants[10])
 * - Residual 0x6FADA750 UnitMode bounds & 0x0C/0x0D item dispatch + stash-cube-vendor-state storePage guard
 */

import { describe, expect, it } from 'vitest'
import {
  MONFLAG_UNIQUE,
  resolveMonsterColormap113c,
  resolveMonsterPaletteIndex113c,
  rollUniquePaletteIndex113c,
} from '../../src/common/units/monster-colormap-113c.ts'
import { resolveMonsterComponentVariantKey113c } from '../../src/common/units/monster-component-variants-113c.ts'
import { tryCltHit16Radius113c } from '../../src/client/world/chain-lightning-clthit16-113c.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { applyEnvEffect, EnvEffectController } from '../../src/client/world/env-effect.ts'
import { curseVisualRadius113c, tickCurseCenter113c } from '../../src/client/world/curse-center-113c.ts'
import { lobFrames } from '../../src/client/world/missile-lob-113c.ts'
import { runItemCltEffect113c } from '../../src/client/world/skill-prg-dispatch-113c.ts'
import { spawnCltDo25Ring113c } from '../../src/client/world/world-skill-missiles.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { setVendorShopImpl } from '../../src/client/ui/panels/stash-cube-vendor-state.ts'
import { PeriodOfDay } from '../../src/common/world/environment.ts'
import {
  BitWriter,
  decode0xACAssignNpc,
  decodeD2gsS2cPacket,
} from '../../src/netproto/index.ts'

function writeU16LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff
  buf[off + 1] = (val >>> 8) & 0xff
}

function writeU32LE(buf: Uint8Array, off: number, val: number): void {
  buf[off] = val & 0xff
  buf[off + 1] = (val >>> 8) & 0xff
  buf[off + 2] = (val >>> 16) & 0xff
  buf[off + 3] = (val >>> 24) & 0xff
}

function build0xAC(
  id: number,
  classId: number,
  x: number,
  y: number,
  lifePct: number,
  trailerBits: Uint8Array,
): Uint8Array {
  const pkt = new Uint8Array(13 + trailerBits.length)
  pkt[0] = 0xac
  writeU32LE(pkt, 1, id)
  writeU16LE(pkt, 5, classId)
  writeU16LE(pkt, 7, x)
  writeU16LE(pkt, 9, y)
  pkt[11] = lifePct & 0xff
  pkt[12] = pkt.length & 0xff
  pkt.set(trailerBits, 13)
  return pkt
}

function build0x51(id: number, classId: number, x: number, y: number, mode = 0): Uint8Array {
  const pkt = new Uint8Array(14)
  pkt[0] = 0x51
  pkt[1] = 2 // UNIT_OBJECT
  writeU32LE(pkt, 2, id)
  writeU16LE(pkt, 6, classId)
  writeU16LE(pkt, 8, x)
  writeU16LE(pkt, 10, y)
  pkt[12] = mode & 0xff
  pkt[13] = 0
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
  skillId: number,
  level: number,
  x: number,
  y: number,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x4d
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU32LE(pkt, 6, skillId)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  return pkt
}

function build0x99(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  targetType: number,
  targetId: number,
): Uint8Array {
  const pkt = new Uint8Array(16)
  pkt[0] = 0x99
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[8] = level & 0xff
  pkt[9] = targetType
  writeU32LE(pkt, 10, targetId)
  return pkt
}

function build0x9A(
  casterType: number,
  casterId: number,
  skillId: number,
  level: number,
  x: number,
  y: number,
): Uint8Array {
  const pkt = new Uint8Array(17)
  pkt[0] = 0x9a
  pkt[1] = casterType
  writeU32LE(pkt, 2, casterId)
  writeU16LE(pkt, 6, skillId)
  pkt[10] = level & 0xff
  writeU16LE(pkt, 11, x)
  writeU16LE(pkt, 13, y)
  return pkt
}

function makeFieldWorld(): ClientWorld {
  const world = new ClientWorld()
  // Area 2 = Blood Moor (non-town, so Town=0 missiles survive town check in stepMissileUnitImpl)
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 1234, areaId: 2, objectSeed: 1 })
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 0, id: 1, classId: 2, name: 'Hero', x: 5000, y: 5000, mode: 1 },
    isSelf: true,
  })
  return world
}

function activeMissiles(world: ClientWorld): ClientUnit[] {
  const out: ClientUnit[] = []
  for (const u of (world as any)._units.values() as Iterable<ClientUnit>) {
    if (u.unitType === 'missile') out.push(u)
  }
  return out
}

describe('#2166: D2Client 0x6FB57780 (0xAC CreateMonster) & 0x6FB03C30 (PalShift)', () => {
  it('drops S2C 0xAC with out-of-range classId (>= 734) BEFORE inserting into _units or _monsters', () => {
    const world = makeFieldWorld()
    const bw = new BitWriter()
    bw.writeBits(1, 4) // mode = NU
    bw.writeBit(0) // hasAnimComp = 0
    bw.writeBit(0) // hasMonsterFlags = 0
    const trailer = bw.toUint8Array()

    for (const badClassId of [734, 900, 0xffff]) {
      const ev = decode0xACAssignNpc(build0xAC(500 + badClassId, badClassId, 5010, 5010, 128, trailer))
      expect(() => world.apply(ev)).not.toThrow()
      expect(world.getUnit('monster', 500 + badClassId)).toBeUndefined()
      expect((world as any)._units.has(`monster:${500 + badClassId}`)).toBe(false)
      expect((world as any)._monsters.has(500 + badClassId)).toBe(false)
    }

    // Existing valid monster is NOT discarded if an invalid 0xAC collides with its unit ID
    const validEv = decode0xACAssignNpc(build0xAC(700, 19, 5012, 5012, 128, trailer))
    world.apply(validEv)
    expect(world.getUnit('monster', 700)?.classId).toBe(19)
    const badOverwrite = decode0xACAssignNpc(build0xAC(700, 999, 5020, 5020, 128, trailer))
    expect(() => world.apply(badOverwrite)).not.toThrow()
    expect(world.getUnit('monster', 700)?.classId).toBe(19)
    expect((world as any)._monsters.get(700)?.classId).toBe(19)
  })

  it('defaults nameSeed to 0 on truncated S2C 0xAC with unique flag 0x08 and ingests cleanly', () => {
    const bw = new BitWriter()
    bw.writeBits(1, 4) // mode = NU
    bw.writeBit(0) // hasAnimComp = 0
    bw.writeBit(1) // hasMonsterFlags = 1
    bw.writeBit(0) // champion
    bw.writeBit(1) // unique (flags |= 0x08)
    bw.writeBit(0) // superunique
    bw.writeBit(0) // minion
    bw.writeBit(0) // ghostly
    // Bitstream stops here before bossMods & 16-bit nameSeed!
    const ev = decode0xACAssignNpc(build0xAC(701, 19, 5015, 5015, 128, bw.toUint8Array()))
    expect(ev.type).toBe('UnitAssign')
    if (ev.type === 'UnitAssign') {
      expect((ev.unit.flags ?? 0) & MONFLAG_UNIQUE).toBe(MONFLAG_UNIQUE)
      expect(ev.unit.nameSeed).toBe(0)
    }
    const world = makeFieldWorld()
    expect(() => world.apply(ev)).not.toThrow()
    const mon = world.getUnit('monster', 701)
    expect(mon).toBeDefined()
    expect((world as any)._monsters.has(701)).toBe(true)
    expect(typeof mon!.paletteIndex).toBe('number')
  })

  it('resolveMonsterPaletteIndex113c & resolveMonsterColormap113c return base/null cleanly on OOB inputs or absent nameSeed', () => {
    const s = { lo: 1, hi: 666 }
    expect(resolveMonsterPaletteIndex113c({ classId: -1, flags: 0, difficulty: 0, seed: s, hasFriendlyOwner: false })).toBe(2)
    expect(resolveMonsterPaletteIndex113c({ classId: 734, flags: 0, difficulty: 0, seed: s, hasFriendlyOwner: false })).toBe(2)
    expect(resolveMonsterPaletteIndex113c({ classId: 0xffff, flags: MONFLAG_UNIQUE, difficulty: 2, seed: s, hasFriendlyOwner: false })).toBe(2)

    // Missing nameSeed defaults to 0 (matching 0x6fb5e4eb + Fog.#10130 short read)
    const s1 = { lo: 1, hi: 666 }
    const s2 = { lo: 1, hi: 666 }
    const rolled = resolveMonsterPaletteIndex113c({
      classId: 19,
      flags: MONFLAG_UNIQUE,
      nameSeed: undefined,
      difficulty: 0,
      seed: s1,
      hasFriendlyOwner: false,
    })
    const expectedRaw = rollUniquePaletteIndex113c(s2, 19, 0)
    expect(rolled).toBe(expectedRaw >= 30 ? 2 : expectedRaw)
    expect(s1).toEqual(s2)

    // Per-frame render colormap path never throws on OOB classId or paletteIndex
    expect(resolveMonsterColormap113c(-1, 2)).toBeNull()
    expect(resolveMonsterColormap113c(734, 2)).toBeNull()
    expect(resolveMonsterColormap113c(19, 99)).toBeNull()
    expect(resolveMonsterColormap113c(19, -5)).toBeNull()
    expect(resolveMonsterColormap113c(19, Number.NaN)).toBeNull()
  })

  it('guards STATE_CHANGECLASS (0x6FAFD610) against OOB newClassId and refreshes palette on valid classId', () => {
    const world = makeFieldWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 702, classId: 19, x: 5010, y: 5010, mode: 1, lifePct: 128 } })
    const mon = world.getUnit('monster', 702)!
    expect(() =>
      world.apply({
        type: 'StateSet',
        unit: { unitType: 1, id: 702 },
        state: 142,
        stats: [{ statId: 355, param: 0, value: 999 }],
      } as any),
    ).not.toThrow()
    expect(mon.classId).toBe(19)
    expect(resolveMonsterColormap113c(mon.classId, mon.paletteIndex ?? 2)).toBeNull()

    // Valid classId = 20 (fallen2, TransLvl 1 -> paletteIndex 3)
    world.apply({
      type: 'StateSet',
      unit: { unitType: 1, id: 702 },
      state: 142,
      stats: [{ statId: 355, param: 0, value: 20 }],
    } as any)
    expect(mon.classId).toBe(20)
    expect(mon.paletteIndex).toBe(3)
  })

  it('sibling 0x51 AssignObject drops OOB classId (>= 573) BEFORE inserting into _units (no orphan or tick throw)', () => {
    const world = makeFieldWorld()
    for (const badObjClass of [573, 1000, 0xffff]) {
      const ev = decodeD2gsS2cPacket(build0x51(800 + badObjClass, badObjClass, 5020, 5020, 0))
      expect(() => world.apply(ev)).not.toThrow()
      expect(world.getUnit('object', 800 + badObjClass)).toBeUndefined()
      expect((world as any)._units.has(`object:${800 + badObjClass}`)).toBe(false)
    }
    // Even if an OOB object were somehow present in _units, the 25 Hz stepper skips it safely
    const orphanObj = new ClientUnit({ unitType: 'object', id: 888, classId: 999, x: 5020, y: 5020, mode: 0 })
    ;(world as any)._units.set(orphanObj.key, orphanObj)
    expect(() => world.tick(40)).not.toThrow()
  })
})

describe('#2185: D2Client 0x6FB6BB40 (MissCltDoFunc[17] cursecenter / mindblast center) + 25 Hz missile sweep', () => {
  it('removes cursecenter (#191) and mindblast center (#576) spawned via 0x73 without radius cleanly on tick (zero throw)', () => {
    const world = makeFieldWorld()
    for (const missileClassId of [191, 576]) {
      world.apply({
        type: 'CreateMissile',
        missileClassId,
        rawOwnerType: 0,
        ownerId: 1,
        at: { x: 5010, y: 5010 },
        target: { x: 5010, y: 5010 },
        level: 1,
        remainingFrames: 10,
      } as any)
    }
    expect(activeMissiles(world).length).toBe(2)
    expect(() => {
      for (let i = 0; i < 12; i++) (world as any).stepDiscreteSimulationTick()
    }).not.toThrow()
    // Both removed cleanly by MISSILE_RemoveClientSide (0x6FB61720)
    expect(activeMissiles(world).length).toBe(0)
  })

  it('falls back to CltSubMissile1 ("mindblast hit") for mindblast center (#576) when curseSubMissileKey is unset & radius > 0', () => {
    const unit = new ClientUnit({ unitType: 'missile', id: 901, classId: 576, x: 100, y: 100, mode: 0 })
    unit.missileKey = 'mindblast center'
    unit.curseVisualRadius = 4
    const spawned: string[] = []
    const res = tickCurseCenter113c(
      (key) => {
        spawned.push(key)
        return unit
      },
      unit,
      0,
    )
    expect(res.removeMissile).toBe(false)
    expect(spawned.length).toBeGreaterThan(0)
    expect(spawned.every((k) => k === 'mindblast hit')).toBe(true)

    // Radius <= 0 or NaN returns removeMissile: true
    unit.curseVisualRadius = 0
    expect(tickCurseCenter113c(() => unit, unit, 0).removeMissile).toBe(true)
    unit.curseVisualRadius = Number.NaN
    expect(tickCurseCenter113c(() => unit, unit, 0).removeMissile).toBe(true)

    // Non-finite aura range returns safe 0
    expect(curseVisualRadius113c(Number.NaN)).toBe(0)
    expect(curseVisualRadius113c(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('swept 25 Hz missile/0x73 siblings: horadricstaff (#338) & orbmist (#368) without missileSeed, non-finite velocity, CltHit16, lobFrames, CltDo25 ring', () => {
    const world = makeFieldWorld()
    // Spawn horadricstaff & orbmist without explicit missileSeed (as from S2C 0x73)
    const staff = (world as any).spawnMissileByKey('horadricstaff', 5005, 5005, 5005, 5005, {
      classId: 338,
      maxTicks: 40,
    }) as ClientUnit
    staff.missileSeed = undefined
    const orb = (world as any).spawnMissileByKey('orbmist', 5008, 5008, 5012, 5012, {
      classId: 368,
      maxTicks: 40,
    }) as ClientUnit
    orb.missileSeed = undefined
    expect(() => {
      for (let i = 0; i < 5; i++) (world as any).stepDiscreteSimulationTick()
    }).not.toThrow()
    expect(staff.missileSeed).toBeDefined()
    expect(orb.missileSeed).toBeDefined()

    // Non-finite velocity in spawnMissileByKey & zero velocity in lobFrames & unknown CltHit16 skill & unknown CltDo25 ring & unknown ItemCltEffect
    expect(() =>
      (world as any).spawnMissileByKey('firebolt', 5000, 5000, 5010, 5000, { velocity: Number.NaN }),
    ).not.toThrow()
    expect(tryCltHit16Radius113c(0, 9999)).toBe(0)
    expect(tryCltHit16Radius113c(0, undefined)).toBe(0)
    expect(tryCltHit16Radius113c(0, 53)).toBe(20)
    expect(lobFrames(10, 0)).toBe(1)
    expect(lobFrames(10, Number.NaN)).toBe(1)
    expect(spawnCltDo25Ring113c(world as any, 'no_such_missile_113c', 5000, 5000, 10, {})).toEqual([])
    const hero = world.getUnit('player', 1)!
    expect(() => runItemCltEffect113c(world as any, hero, 9999, 10, 1, () => {})).not.toThrow()
    expect(() => runItemCltEffect113c(world as any, hero, 44, 129, 1, () => {})).not.toThrow()
  })
})

describe('#2184: D2Client 0x6FB088B0 (#338 NecromageMissile) & 0x6FB08990 (#335 DoomKnightMissile)', () => {
  it('defaults missing compVariants and non-monster casters to variant 0 via wire 0x4C/0x4D/0x99/0x9A and ignores OOB variants cleanly', () => {
    const world = makeFieldWorld()
    // Assign Oblivion Knight (#312) and Skeletal Mage (#364) via 0xAC with hasAnimComp=0 -> compVariants undefined
    const bw = new BitWriter()
    bw.writeBits(1, 4)
    bw.writeBit(0) // hasAnimComp = 0
    bw.writeBit(0) // hasMonsterFlags = 0
    const trailer = bw.toUint8Array()
    world.apply(decode0xACAssignNpc(build0xAC(3120, 312, 5020, 5000, 128, trailer)))
    world.apply(decode0xACAssignNpc(build0xAC(3640, 364, 5025, 5000, 128, trailer)))

    // Wire 0x9A (immediate triggered skill at coord) for #335 and #338 with undefined compVariants
    expect(() => world.apply(decodeD2gsS2cPacket(build0x9A(1, 3120, 335, 3, 5000, 5000)))).not.toThrow()
    expect(() => world.apply(decodeD2gsS2cPacket(build0x9A(1, 3640, 338, 3, 5000, 5000)))).not.toThrow()
    const keysAfter9A = activeMissiles(world).map((m) => m.missileKey)
    expect(keysAfter9A).toContain('undeadmissile1')
    expect(keysAfter9A).toContain('necromage1')

    // Wire 0x99 (non-monster player caster!) -> defaults to variant 0 (`cmp [ebx], 1; jne xor cl, cl`)
    const worldPlayer = makeFieldWorld()
    worldPlayer.apply(decode0xACAssignNpc(build0xAC(4000, 19, 5015, 5000, 128, trailer)))
    expect(() => worldPlayer.apply(decodeD2gsS2cPacket(build0x99(0, 1, 335, 1, 1, 4000)))).not.toThrow()
    expect(() => worldPlayer.apply(decodeD2gsS2cPacket(build0x99(0, 1, 338, 1, 1, 4000)))).not.toThrow()
    const pKeys = activeMissiles(worldPlayer).map((m) => m.missileKey)
    expect(pKeys).toContain('undeadmissile1')
    expect(pKeys).toContain('necromage1')

    // Wire 0x4C / 0x4D with OOB variants (4, 255) -> clean 0 missiles, zero throw across cast ticks
    const worldOob = makeFieldWorld()
    worldOob.apply(decode0xACAssignNpc(build0xAC(3121, 312, 5020, 5000, 128, trailer)))
    worldOob.apply(decode0xACAssignNpc(build0xAC(3641, 364, 5025, 5000, 128, trailer)))
    worldOob.getUnit('monster', 3121)!.compVariants = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0]
    worldOob.getUnit('monster', 3641)!.compVariants = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255]
    expect(() => {
      worldOob.apply(decodeD2gsS2cPacket(build0x4C(1, 3121, 335, 1, 0, 1)), 1000)
      worldOob.apply(decodeD2gsS2cPacket(build0x4D(1, 3641, 338, 1, 5000, 5000)), 1000)
      for (let i = 1; i <= 15; i++) worldOob.tick(40, 1000 + i * 40)
    }).not.toThrow()
    expect(activeMissiles(worldOob)).toHaveLength(0)

    // Valid S4 variants 0..3 for #338 still map to necromage1..4
    for (const v of [0, 1, 2, 3] as const) {
      const wv = makeFieldWorld()
      wv.apply(decode0xACAssignNpc(build0xAC(3650 + v, 364, 5020, 5000, 128, trailer)))
      wv.getUnit('monster', 3650 + v)!.compVariants = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, v]
      wv.apply(decodeD2gsS2cPacket(build0x9A(1, 3650 + v, 338, 1, 5000, 5000)))
      expect(activeMissiles(wv).map((m) => m.missileKey)).toEqual([`necromage${v + 1}`])
    }
  })
})

describe('Swept residual 0x6FADA750 UnitMode & vendor storePage guards', () => {
  it('ignores invalid synthetic PlrMode (> 19) / MonMode (> 15) without throwing and handles 0x0C/0x0D item mode=2', () => {
    const world = makeFieldWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 601, classId: 19, x: 5010, y: 5010, mode: 1, lifePct: 128 } })
    const hero = world.getUnit('player', 1)!
    const mon = world.getUnit('monster', 601)!
    const prevHeroMode = hero.mode
    const prevMonMode = mon.mode

    expect(() => world.apply({ type: 'UnitMode', unitType: 0, id: 1, mode: 99 } as any)).not.toThrow()
    expect(() => world.apply({ type: 'UnitMode', unitType: 1, id: 601, mode: 42 } as any)).not.toThrow()
    expect(() => world.apply({ type: 'Damage', unitType: 0, unitId: 1, mode: 255, lifePct: 50 } as any)).not.toThrow()
    expect(hero.mode).toBe(prevHeroMode)
    expect(mon.mode).toBe(prevMonMode)

    // 0x0C/0x0D targeting unitType=4 (item) -> D2Client 0x6FB31D30 (rawCmd===2 sets mode & selectable flag 0x02)
    const itemUnit = (world as any).ensureUnit('item', 7777) as ClientUnit
    itemUnit.mode = 5
    itemUnit.flags = 0
    ;(world as any).applyUnitModeImmediate(itemUnit, {
      type: 'UnitMode',
      source: 0x0c,
      unitType: 4,
      id: 7777,
      rawCmd: 2,
      hitClass: 1,
      rawLife: 3,
    })
    expect(itemUnit.mode).toBe(3)
    expect(itemUnit.flags & 0x02).toBe(0x02)
  })

  it('setVendorShop skips out-of-range storePage (e.g. 5) instead of throwing', () => {
    const mockHud: any = {
      activeVendorNpcId: null,
      activeVendorDescriptor: null,
      vendorMode: 'trade',
      vendorTabPlacements: { armor: [], weapons: [], misc: [], magic: [] },
      gamblePlacements: [],
      activeVendorTab: 'armor',
      hoveredVendorItem: null,
      selectVendorTab() {},
      getActiveVendorPlacements() {
        return []
      },
    }
    const placement = { item: { id: '1' }, col: 0, row: 0, width: 1, height: 1 } as any
    expect(() =>
      setVendorShopImpl.call(mockHud, {
        npcId: 6,
        descriptor: { hcIdx: 154 } as any, // Charsi
        mode: 'trade',
        items: [
          { storePage: 1, placement },
          { storePage: 5, placement: { ...placement, item: { id: '2' } } },
        ],
      }),
    ).not.toThrow()
    expect(mockHud.vendorTabPlacements.armor).toHaveLength(1)
  })

  it('U1: rejects out-of-range object mode (>= 8) on 0x51, 0x0E(3), 0x0C(3), 0x0D(3) and prevents 25 Hz tick(40) poison', () => {
    const hex = (s: string): Uint8Array =>
      Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)))
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })

    // 0x51 AssignObject mode=8 (Casket #1), mode=9 (Shrine #2), mode=8 (Door #13) -> pre-insert drop, zero orphans
    expect(() => world.apply(decodeD2gsS2cPacket(hex('5102fa0000000100640064000800')) as any)).not.toThrow()
    expect(world.getUnit('object', 250)).toBeUndefined()
    expect(() => world.apply(decodeD2gsS2cPacket(hex('5102fb0000000200640064000900')) as any)).not.toThrow()
    expect(world.getUnit('object', 251)).toBeUndefined()
    expect(() => world.apply(decodeD2gsS2cPacket(hex('5102fc0000000d00640064000800')) as any)).not.toThrow()
    expect(world.getUnit('object', 252)).toBeUndefined()
    expect(() => world.tick(40)).not.toThrow()

    // Valid object id=200 mode=0, then OOB modes via 0x0E(3), 0x0C(3), 0x0D(3)
    world.apply(decodeD2gsS2cPacket(hex('5102c80000000100640064000000')) as any)
    const obj = world.getUnit('object', 200)!
    expect(obj.mode).toBe(0)

    expect(() => {
      world.apply(decodeD2gsS2cPacket(hex('0e02c8000000030008000000')) as any)
      world.tick(40)
      world.apply(decodeD2gsS2cPacket(hex('0e02c80000000300ffffffff')) as any)
      world.tick(40)
      world.apply(decodeD2gsS2cPacket(hex('0c02c8000000030008')) as any)
      world.tick(40)
      world.apply(decodeD2gsS2cPacket(hex('0d02c800000003640008000080')) as any)
      world.tick(40)
    }).not.toThrow()
    expect(obj.mode).toBe(0)

    // Synthetic OOB mode in tickObjectAnim still does not poison 25 Hz loop
    obj.mode = 99
    expect(() => world.tick(40)).not.toThrow()
    obj.mode = 0

    // Preserved 1.13c fatal assert contract for 0x0E object eventCode != 3 / 0x15 (0x6FAD5CED)
    expect(() => {
      world.apply(decodeD2gsS2cPacket(hex('0e02c8000000070000000000')) as any)
      world.tick(40)
    }).toThrow(RangeError)
  })

  it('R-M3 & R-M4: STATE_CHANGECLASS accepts classId=0 (skeleton1); runItemCltEffect113c empty missile & OOB component variant return cleanly', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 705, classId: 19, x: 5000, y: 5000, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'StateSet',
      unit: { unitType: 1, id: 705 },
      state: 142,
      stats: [{ statId: 355, param: 0, value: 0 }],
    } as any)
    expect(world.getUnit('monster', 705)!.classId).toBe(0)

    // R-M4: slot 10 with empty cltMissileA (skillId=0 Attack) returns without throwing
    const hero = (world as any).ensureUnit('player', 1) as ClientUnit
    expect(() => runItemCltEffect113c(world as any, hero, 0, 10, 1, () => {})).not.toThrow()

    // R-M4: resolveMonsterComponentVariantKey113c returns null on synthetic OOB index
    expect(resolveMonsterComponentVariantKey113c(364, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 99])).toBeNull()
    expect(resolveMonsterComponentVariantKey113c(364, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1])).toBeNull()
    expect(resolveMonsterComponentVariantKey113c(364, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2])).toBe('sk-hth-s4s5fir')
  })

  it('R2-I1: OnlineSession.handleServerEvent cleanly ignores dropped invalid 0x51 (mode=8, classId=1023) and OOB 0xAC without throwing', () => {
    const hex = (s: string): Uint8Array =>
      Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)))
    const session = new OnlineSession()
    session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })

    // Wire 0x51 mode=8 (id=250, classId=1) & classId=1023 (id=251, mode=0)
    expect(() =>
      session.handleServerEvent(decodeD2gsS2cPacket(hex('5102fa0000000100640064000800')) as any),
    ).not.toThrow()
    expect(session.world.getUnit('object', 250)).toBeUndefined()

    expect(() =>
      session.handleServerEvent(decodeD2gsS2cPacket(hex('5102fb000000ff03640064000000')) as any),
    ).not.toThrow()
    expect(session.world.getUnit('object', 251)).toBeUndefined()

    // Sibling OOB 0xAC monster classId=734 (id=252)
    const acOob = new Uint8Array(13)
    acOob[0] = 0xac
    writeU32LE(acOob, 1, 252)
    writeU16LE(acOob, 5, 734)
    writeU16LE(acOob, 7, 100)
    writeU16LE(acOob, 9, 100)
    acOob[11] = 128
    acOob[12] = 13
    expect(() =>
      session.handleServerEvent(decodeD2gsS2cPacket(acOob) as any),
    ).not.toThrow()
    expect(session.world.getUnit('monster', 252)).toBeUndefined()
  })

  it('R2-I2: S2C 0x0F/0x10 ObjectEvent rawMsg=3 rejects OOB object modes (>= 8) and EnvEffectController skips corrupted mode/classId safely', () => {
    const hex = (s: string): Uint8Array =>
      Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)))
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    // Assign EnvEffect object classId=39 (fire, id=300=0x012c) at mode=0
    world.apply(decodeD2gsS2cPacket(hex('51022c0100002700640064000000')) as any)
    const fire = world.getUnit('object', 300)!
    expect(fire.classId).toBe(39)
    expect(fire.mode).toBe(0)

    // Wire 0x0F (unitType=2, id=300, rawMsg=3, toY=99) & 0x10 (unitType=2, id=300, rawMsg=3, targetId=77)
    expect(() => {
      world.apply(decodeD2gsS2cPacket(hex('0f022c01000003000063000064006400')) as any)
      world.apply(decodeD2gsS2cPacket(hex('10022c01000003004d00000064006400')) as any)
    }).not.toThrow()
    expect(fire.mode).toBe(0)
    expect(() => applyEnvEffect(fire, PeriodOfDay.Night, 1000)).not.toThrow()

    // Valid 0x0F rawMsg=3 mode=2 still updates cleanly
    world.apply(decodeD2gsS2cPacket(hex('0f022c01000003000002000064006400')) as any)
    expect(fire.mode).toBe(2)

    // Defense-in-depth: EnvEffectController live-loop methods skip corrupted mode=99 and OOB classId=999
    const ctrl = new EnvEffectController()
    const badModeObj = new ClientUnit({ unitType: 2, id: 301, classId: 39, x: 100, y: 100, mode: 99 })
    const badClassObj = new ClientUnit({ unitType: 2, id: 302, classId: 999, x: 100, y: 100, mode: 0 })
    expect(applyEnvEffect(badClassObj, PeriodOfDay.Night, 1000)).toBe(false)
    expect(() => {
      expect(ctrl.onObjectCreated(badModeObj, PeriodOfDay.Night, 1000)).toBe(false)
      expect(ctrl.onObjectCreated(badClassObj, PeriodOfDay.Night, 1000)).toBe(false)
      ctrl.refresh([badModeObj, badClassObj], PeriodOfDay.Night, 1000)
      ctrl.poll([badModeObj, badClassObj], PeriodOfDay.Night, 20_000)
    }).not.toThrow()
  })
})
