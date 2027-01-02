import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  COLLIDE_DOOR,
  COLLIDE_MASK_INVALID,
  COLLIDE_NONE,
  COLLIDE_OBJECT,
  COLLIDE_WALL,
} from '../../src/common/path/collision.ts'
import { getWorldSubTileCollisionWord } from '../../src/client/session/session-level-navigation.ts'
import type { LevelView } from '../../src/client/map/level-view.ts'

function createWorld(areaId = 2): ClientWorld {
  const world = new ClientWorld()
  world.areaId = areaId
  world.selfId = 1
  return world
}

function addBarb(world: ClientWorld, x: number, y: number, id = 1) {
  world.apply({
    type: 'UnitAssign',
    isSelf: id === 1,
    unit: { unitType: 0, id, classId: 4, name: `Barb${id}`, x, y, mode: 1, lifePct: 128 },
  } as any)
  return world.getUnit('player', id)!
}

function addPaladin(world: ClientWorld, x: number, y: number, id = 1) {
  world.apply({
    type: 'UnitAssign',
    isSelf: id === 1,
    unit: { unitType: 0, id, classId: 3, name: `Pal${id}`, x, y, mode: 1, lifePct: 128 },
  } as any)
  return world.getUnit('player', id)!
}

function addMonster(world: ClientWorld, id: number, classId: number, x: number, y: number) {
  world.apply({
    type: 'UnitAssign',
    isSelf: false,
    unit: { unitType: 1, id, classId, name: `Mon${id}`, x, y, mode: 1, lifePct: 128 },
  } as any)
  return world.getUnit('monster', id)!
}

describe('Whirlwind (#151), Charge (#107/#352) & Leap (#132) wall/door/void collision parity (D2Common.#10334 / sub_6FD5D580)', () => {
  it('truncates Whirlwind destination before a solid wall (0x0001) and never crosses the wall across ticks', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    // Solid infinite vertical wall at x = 106
    world.setCollisionWordReader((x) => (Math.floor(x) === 106 ? COLLIDE_WALL : COLLIDE_NONE))

    ;(world as any).applySkillCastToUnit(barb, 151, 115, 100, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    // Player sizeX=2 `+` pattern requires 1-cell clearance before x=106 -> destX = 104
    expect(barb.castState!.targetX).toBe(104)
    expect(barb.castState!.targetY).toBe(100)
    expect(barb.castState!.movementDestLocked).toBe(true)

    for (let t = 1; t <= 20; t++) {
      world.tick(40, 1000 + t * 40)
      expect(barb.x).toBeLessThanOrEqual(104.0001)
    }
    expect(barb.x).toBeCloseTo(104, 4)
    expect(barb.castState).toBeUndefined()
    expect(barb.states.has(18)).toBe(false)
    expect(barb.states.has(174)).toBe(false)
    // Reserved 0x80 destination footprint must be released once Whirlwind finishes
    expect(world.getSubTileCollisionWord113c(104, 100) & 0x0080).toBe(0)
  })

  it('blocks Whirlwind on closed door (0x0800 via 0x0C01) and allows passing through once opened', () => {
    const world = createWorld(10)
    const barb = addBarb(world, 100, 100)
    // Wall with a closed door at (106, 100)
    world.setCollisionWordReader((x, y) => {
      const ix = Math.floor(x)
      const iy = Math.floor(y)
      if (ix === 106) {
        return iy >= 99 && iy <= 101 ? COLLIDE_DOOR : COLLIDE_WALL
      }
      return COLLIDE_NONE
    })

    ;(world as any).applySkillCastToUnit(barb, 151, 112, 100, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    expect(barb.castState!.targetX).toBe(104)
    for (let t = 1; t <= 16; t++) {
      world.tick(40, 1000 + t * 40)
      expect(barb.x).toBeLessThanOrEqual(104.0001)
    }
    expect(barb.castState).toBeUndefined()

    // Now open the door cells (106, 99..101)
    for (let y = 99; y <= 101; y++) {
      world.setSubTileClearBits113c(106, y, COLLIDE_DOOR)
    }
    ;(world as any).applySkillCastToUnit(barb, 151, 112, 100, 1, true, 2000)
    expect(barb.castState).toBeDefined()
    expect(barb.castState!.targetX).toBe(112)
    for (let t = 1; t <= 30; t++) {
      world.tick(40, 2000 + t * 40)
    }
    expect(barb.x).toBeCloseTo(112, 4)
    expect(barb.castState).toBeUndefined()
  })

  it('rejects Whirlwind cleanly when flush against a wall (no state 18/174, no 2531 sound, mask restored to 0x1C09)', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    world.setCollisionWordReader((x) => (Math.floor(x) === 101 ? COLLIDE_WALL : COLLIDE_NONE))
    world.drainWorldSoundRequests()

    ;(world as any).applySkillCastToUnit(barb, 151, 110, 100, 1, true, 1000)
    const sounds = world.drainWorldSoundRequests()

    expect(barb.castState).toBeUndefined()
    expect(barb.states.has(18)).toBe(false)
    expect(barb.states.has(174)).toBe(false)
    expect(world.self.states.has(18)).toBe(false)
    expect(world.self.states.has(174)).toBe(false)
    expect(barb.collisionMask).toBe(0x1c09)
    expect(barb.x).toBe(100)
    expect(barb.y).toBe(100)
    expect(sounds.some((s) => s.kind === 'skill-cast' && s.soundId === 2531)).toBe(false)
  })

  it('prevents Whirlwind from crossing a solid diagonal wall barrier', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    // Solid diagonal wall along x + y === 206
    world.setCollisionWordReader((x, y) =>
      Math.floor(x) + Math.floor(y) === 206 ? COLLIDE_WALL : COLLIDE_NONE,
    )

    ;(world as any).applySkillCastToUnit(barb, 151, 112, 112, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    for (let t = 1; t <= 40; t++) {
      world.tick(40, 1000 + t * 40)
      expect(barb.x + barb.y).toBeLessThan(206)
    }
    expect(barb.castState).toBeUndefined()
  })

  it('prevents high-FRW Whirlwind (stepSpeed > 1.0) from tunneling through a mid-spin dynamic 1-subtile obstacle', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    barb.velocityPercent = 350 // trunc((6 << 8) * 350 / 100) / 4096 = 1.3125 sub-tiles/tick (> 1.0)
    world.setCollisionWordReader(() => COLLIDE_NONE)

    ;(world as any).applySkillCastToUnit(barb, 151, 120, 100, 1, true, 1000)
    expect(barb.castState).toBeDefined()

    // After cast start, drop a 1-subtile dynamic object wall at x = 104
    world.setSubTileCollisionBits(104, 100, COLLIDE_OBJECT)
    for (let t = 1; t <= 12; t++) {
      world.tick(40, 1000 + t * 40)
      expect(barb.x).toBeLessThan(104)
    }
    expect(barb.castState).toBeUndefined()
    expect(barb.x).toBeLessThan(104)
  })

  it('treats out-of-bounds / void cells in LevelView as COLLIDE_MASK_INVALID (0x0027) and keeps Whirlwind inside walkable map bounds', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 102, 105)
    // Real LevelView covering [100..110, 100..110] with walkable floor inside and void outside
    const widthSubTiles = 11
    const heightSubTiles = 11
    const collisionMasks = new Uint16Array(widthSubTiles * heightSubTiles)
    collisionMasks.fill(COLLIDE_NONE)
    const mockView = {
      areaId: 2,
      subOriginX: 100,
      subOriginY: 100,
      subWidth: widthSubTiles,
      subHeight: heightSubTiles,
      collisionMasks,
    } as unknown as LevelView
    const navHost = {
      levelView: mockView,
      world,
      automapView: { getLevelView: () => null },
      resolveCollisionLevelView: () => mockView,
      getCandidateAreaIds: () => [2],
    } as any

    expect(getWorldSubTileCollisionWord(navHost, 105, 105)).toBe(COLLIDE_NONE)
    expect(getWorldSubTileCollisionWord(navHost, 115, 105)).toBe(COLLIDE_MASK_INVALID)

    world.setCollisionWordReader((x, y) => getWorldSubTileCollisionWord(navHost, x, y))

    ;(world as any).applySkillCastToUnit(barb, 151, 125, 105, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    // Right edge of LevelView is x = 110; `+` pattern needs x + 1 <= 110 -> destX <= 109
    expect(barb.castState!.targetX).toBeLessThanOrEqual(109)
    for (let t = 1; t <= 40; t++) {
      world.tick(40, 1000 + t * 40)
      expect(barb.x).toBeLessThanOrEqual(109.0001)
    }
    expect(barb.castState).toBeUndefined()
  })

  it('follows PATHTYPE_STRAIGHT A* waypoints around a short-range wall with a doorway instead of walking into the wall', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    // Wall segment at x = 104, y = 96..102; open corridor at y = 103..107
    const isWall = (x: number, y: number): boolean => {
      const ix = Math.floor(x)
      const iy = Math.floor(y)
      return ix === 104 && iy >= 96 && iy <= 102
    }
    world.setCollisionWordReader((x, y) => (isWall(x, y) ? COLLIDE_WALL : COLLIDE_NONE))

    ;(world as any).applySkillCastToUnit(barb, 151, 108, 100, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    expect(barb.castState!.whirlwindPathPoints!.length).toBeGreaterThan(1)
    for (let t = 1; t <= 80; t++) {
      world.tick(40, 1000 + t * 40)
      expect(isWall(barb.x, barb.y)).toBe(false)
    }
    expect(barb.castState).toBeUndefined()
    // Reached the other side of the wall via the doorway
    expect(barb.x).toBeGreaterThanOrEqual(107)
  })

  it('passes through living monsters (0x0100) during Whirlwind spin via 0x0401 move mask', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    addMonster(world, 77, 1, 104, 100)
    world.setCollisionWordReader(() => COLLIDE_NONE)

    ;(world as any).applySkillCastToUnit(barb, 151, 110, 100, 1, true, 1000)
    expect(barb.castState).toBeDefined()
    expect(barb.castState!.targetX).toBe(110)

    for (let t = 1; t <= 35; t++) {
      world.tick(40, 1000 + t * 40)
    }
    expect(barb.x).toBeCloseTo(110, 4)
    expect(barb.castState).toBeUndefined()
  })

  it('prevents S2C 0x4C self-echo from overwriting locally truncated Whirlwind or Leap destination', () => {
    const world = createWorld(2)
    const barb = addBarb(world, 100, 100)
    world.self.rightSkill = 151
    world.setCollisionWordReader((x) => (Math.floor(x) === 106 ? COLLIDE_WALL : COLLIDE_NONE))

    // Local cast click behind wall at (115, 100) -> truncated to (104, 100)
    world.noteOutgoingCommand(
      { type: 'SkillAt', hand: 'right', at: { x: 115, y: 100 }, shift: false, hold: false } as any,
      1000,
    )
    expect(barb.castState).toBeDefined()
    expect(barb.castState!.targetX).toBe(104)

    // Server echoes S2C 0x4C SkillCast with raw click coordinates (115, 100)
    world.apply({
      type: 'SkillCast',
      caster: { unitType: 'player', id: 1 },
      skill: 151,
      level: 1,
      target: { x: 115, y: 100 },
    } as any, 1040)

    // Destination MUST stay locked at 104, NOT overwritten back to 115
    expect(barb.castState!.targetX).toBe(104)
    for (let t = 1; t <= 20; t++) {
      world.tick(40, 1040 + t * 40)
      expect(barb.x).toBeLessThanOrEqual(104.0001)
    }
    expect(barb.x).toBeCloseTo(104, 4)
    expect(barb.castState).toBeUndefined()

    // Same self-echo lock for Leap (#132) clamped to max range (slvl 1 -> dm12(4,30,1) = 7)
    barb.x = 100
    barb.y = 100
    world.self.rightSkill = 132
    world.setCollisionWordReader(() => COLLIDE_NONE)
    world.noteOutgoingCommand(
      { type: 'SkillAt', hand: 'right', at: { x: 125, y: 100 }, shift: false, hold: false } as any,
      3000,
    )
    expect(barb.castState?.skillId).toBe(132)
    const clampedLeapX = barb.castState!.targetX
    expect(clampedLeapX).toBeLessThanOrEqual(107)

    world.apply({
      type: 'SkillCast',
      caster: { unitType: 'player', id: 1 },
      skill: 132,
      level: 1,
      target: { x: 125, y: 100 },
    } as any, 3040)
    expect(barb.castState!.targetX).toBe(clampedLeapX)
  })

  it('prevents Paladin Charge (#107) and monster SerpentCharge (#352) from tunneling over a thin 1-subtile wall', () => {
    const world = createWorld(2)
    const pal = addPaladin(world, 100, 100)
    pal.velocityPercent = 200 // stepSpeed = trunc(2304 * 350 / 100) / 4096 = 1.96875 (> 1.0 sub-tile/tick!)
    world.setCollisionWordReader((x) => (Math.floor(x) === 104 ? COLLIDE_WALL : COLLIDE_NONE))

    ;(world as any).applySkillCastToUnit(pal, 107, 120, 100, 1, true, 1000)
    expect(pal.states.has(18)).toBe(true)

    for (let t = 1; t <= 10; t++) {
      world.tick(40, 1000 + t * 40)
      expect(pal.x).toBeLessThan(104)
    }
    expect(pal.x).toBeLessThan(104)
    expect(pal.castState?.chargeStopped || pal.castState === undefined).toBe(true)

    // Monster SerpentCharge (#352) also stops cleanly before a 1-subtile wall
    const wMon = createWorld(2)
    const serp = addMonster(wMon, 61, 436, 100, 100)
    wMon.setCollisionWordReader((x) => (Math.floor(x) === 105 ? COLLIDE_WALL : COLLIDE_NONE))
    ;(wMon as any).applySkillCastToUnit(serp, 352, 120, 100, 1, true, 1000)
    for (let t = 1; t <= 12; t++) {
      wMon.tick(40, 1000 + t * 40)
      expect(serp.x).toBeLessThan(105)
    }
    expect(serp.x).toBeLessThan(105)
  })
})
