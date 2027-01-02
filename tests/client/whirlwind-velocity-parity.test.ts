import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  resolveChargeStat67_113c,
  resolveWhirlwindStepSpeed113c,
} from '../../src/client/world/world-skill-missiles.ts'
import {
  STAT_FASTERMOVEVELOCITY,
  STAT_VELOCITYPERCENT,
} from '../../src/common/units/char-anim-speed.ts'
import type { ItemData } from '../../src/netproto/index.ts'

function createWorld(areaId = 2): ClientWorld {
  const world = new ClientWorld()
  world.areaId = areaId
  world.selfId = 1
  return world
}

function addPlayer(world: ClientWorld, classId: number, x: number, y: number, id = 1) {
  world.apply(
    {
      type: 'UnitAssign',
      isSelf: id === 1,
      unit: { unitType: 'player', id, classId, name: `Hero${id}`, x, y, mode: 1, lifePct: 128 },
    } as any,
    1000,
  )
  return world.getUnit('player', id)!
}

function addMonster(
  world: ClientWorld,
  id: number,
  classId: number,
  x: number,
  y: number,
  stats?: readonly { statId: number; value: number; param?: number }[],
) {
  world.apply(
    {
      type: 'UnitAssign',
      isSelf: false,
      unit: {
        unitType: 'monster',
        id,
        classId,
        name: `Mon${id}`,
        x,
        y,
        mode: 1,
        lifePct: 128,
        ...(stats ? { stats } : {}),
      },
    } as any,
    1000,
  )
  return world.getUnit('monster', id)!
}

function makeItem(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  return {
    id: overrides.id,
    code: overrides.code,
    location: overrides.location ?? 1,
    container: overrides.container,
    bodyLoc: overrides.bodyLoc,
    equippedSlot: overrides.equippedSlot,
    x: overrides.x ?? 0,
    y: overrides.y ?? 0,
    quality: overrides.quality ?? 4,
    identified: overrides.identified ?? true,
    broken: overrides.broken ?? false,
    stats: overrides.stats ?? [],
    runewordStats: overrides.runewordStats ?? [],
  } as ItemData
}

function equipItem(world: ClientWorld, item: ItemData): void {
  ;(world.containers.equipment as Map<number, ItemData>).set(item.id, item)
}

function addInventoryItem(world: ClientWorld, item: ItemData): void {
  ;(world.containers.inventory as Map<number, ItemData>).set(item.id, item)
}

function setSelfSkill(world: ClientWorld, skillId: number, level: number): void {
  ;(world.self.skills as Map<number, number>).set(skillId, level)
  ;(world.self.skillEntries as Map<number, unknown>).set(skillId, {
    skillId,
    baseLevel: level,
    bonus: 0,
    level,
  })
}

describe('Issue #2232: Whirlwind (#151) & Charge (#107/#352) live 1.13c velocity parity (D2Common.#10819)', () => {
  it('1. Naked Barbarian Whirlwind uses WalkVelocity (6 << 8 = 1536) at 100% = 0.375 sub-tiles/tick with NO +50% Run bonus', () => {
    const world = createWorld()
    const barb = addPlayer(world, 4, 100, 100)
    // Even if the Barbarian was running (mode 3) right before Whirlwind, entering mode 18 strips the +50% Run bonus.
    world.apply({ type: 'UnitMode', unitType: 'player', id: 1, mode: 3 } as any, 1020)

    const vel = resolveWhirlwindStepSpeed113c(world as any, barb)
    expect(vel.velocityPercent).toBe(100)
    expect(vel.dwVelocity).toBe(1536)
    expect(vel.stepSpeed).toBeCloseTo(0.375, 6)

    ;(world as any).applySkillCastToUnit(barb, 151, 110, 100, 1, true, 1040)
    expect(barb.castState?.chargeStepSpeed).toBeCloseTo(0.375, 6)
    world.tick(40, 1080)
    expect(barb.x).toBeCloseTo(100.375, 5)
  })

  it('2. Equipped FRW (boots + Enigma) and active inventory FRW charms scale Whirlwind with 150-base DR', () => {
    const world = createWorld()
    const barb = addPlayer(world, 4, 100, 100)
    // +30% FRW boots (slot 9) + +45% FRW armor (slot 3, light mage plate 'xtp' speed 0)
    equipItem(
      world,
      makeItem({
        id: 10,
        code: 'lbt',
        bodyLoc: 9,
        equippedSlot: 9,
        stats: [{ statId: STAT_FASTERMOVEVELOCITY, value: 30, param: 0 }],
      }),
    )
    equipItem(
      world,
      makeItem({
        id: 11,
        code: 'xtp',
        bodyLoc: 3,
        equippedSlot: 3,
        runewordStats: [{ statId: STAT_FASTERMOVEVELOCITY, value: 45, param: 0 }],
      }),
    )
    // 5x 3% FRW Small Charms in inventory = +15% FRW (total item FRW = 90 -> EFRW = trunc(150 * 90 / 240) = 56)
    for (let i = 0; i < 5; i++) {
      addInventoryItem(
        world,
        makeItem({
          id: 20 + i,
          code: 'cm1',
          location: 0,
          container: 'inventory',
          x: i,
          y: 0,
          stats: [{ statId: STAT_FASTERMOVEVELOCITY, value: 3, param: 0 }],
        }),
      )
    }

    // totalPct = 100 + 56 = 156 -> dwVelocity = trunc(1536 * 156 / 100) = 2396 -> stepSpeed = 2396 / 4096
    const vel = resolveWhirlwindStepSpeed113c(world as any, barb)
    expect(vel.velocityPercent).toBe(156)
    expect(vel.dwVelocity).toBe(2396)
    expect(vel.stepSpeed).toBeCloseTo(2396 / 4096, 6)

    // LocalMovementPredictor modifiers also include equipment + charm FRW
    expect(world.getSelfMoveVelocityModifiers().fasterRunWalkPercent).toBe(90)

    ;(world as any).applySkillCastToUnit(barb, 151, 115, 100, 1, true, 1040)
    world.tick(40, 1080)
    expect(barb.x).toBeCloseTo(100 + 2396 / 4096, 5)
  })

  it('3. Increased Speed (#148) adds direct stat 67 without diminishing returns, and does not double-count when S2C 0xA8 state 82 is present', () => {
    const world = createWorld()
    const barb = addPlayer(world, 4, 100, 100)
    // slvl 10 Increased Speed -> dm12(7, 50, 10) = 36
    setSelfSkill(world, 148, 10)

    const velBeforeA8 = resolveWhirlwindStepSpeed113c(world as any, barb)
    expect(velBeforeA8.velocityPercent).toBe(136)
    expect(velBeforeA8.dwVelocity).toBe(Math.trunc((1536 * 136) / 100))

    // Server sends S2C 0xA8 state 82 (increasedspeed) with stat 67 = +36 -> must NOT become 172!
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'player', id: 1 },
        states: [{ state: 82, stats: [{ statId: STAT_VELOCITYPERCENT, value: 36, param: 0 }] }],
      } as any,
      1040,
    )
    const velAfterA8 = resolveWhirlwindStepSpeed113c(world as any, barb)
    expect(velAfterA8.velocityPercent).toBe(136)
    expect(world.getSelfMoveVelocityModifiers().skillVelocityPercent).toBe(36)
  })

  it('4. Armor speed penalty (-10 heavy armor) reduces Whirlwind speed, and S2C 0xA8 Frenzy/Vigor buffs compose cleanly', () => {
    const world = createWorld()
    const barb = addPlayer(world, 4, 100, 100)
    // Heavy armor ('scl' Scale Mail speed = 10) + +30% FRW boots (EFRW = 25)
    equipItem(world, makeItem({ id: 10, code: 'scl', bodyLoc: 3, equippedSlot: 3 }))
    equipItem(
      world,
      makeItem({
        id: 11,
        code: 'lbt',
        bodyLoc: 9,
        equippedSlot: 9,
        stats: [{ statId: STAT_FASTERMOVEVELOCITY, value: 30, param: 0 }],
      }),
    )
    // Frenzy state 100 (+80% velocitypercent via S2C 0xA8)
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'player', id: 1 },
        states: [{ state: 100, stats: [{ statId: STAT_VELOCITYPERCENT, value: 80, param: 0 }] }],
      } as any,
      1040,
    )
    // stat67 = 100 + 80 - 10 = 170; EFRW = 25 -> totalPct = 195
    const vel = resolveWhirlwindStepSpeed113c(world as any, barb)
    expect(vel.velocityPercent).toBe(195)
    expect(vel.dwVelocity).toBe(Math.trunc((1536 * 195) / 100))
  })

  it('5. Mid-spin S2C 0xA8 Holy Freeze / Decrepify slow & S2C 0xA9 removal dynamically update Whirlwind speed and extend duration', () => {
    const world = createWorld()
    const barb = addPlayer(world, 4, 100, 100)
    setSelfSkill(world, 148, 10) // +36% -> 136% (dwVel=2088, step=0.509765625)

    ;(world as any).applySkillCastToUnit(barb, 151, 108, 100, 1, true, 1000)
    const fastStep = Math.trunc((1536 * 136) / 100) / 4096
    expect(barb.castState?.chargeStepSpeed).toBeCloseTo(fastStep, 6)

    // Tick 1 at full hasted speed
    world.tick(40, 1040)
    const xAfterTick1 = barb.x
    expect(xAfterTick1).toBeCloseTo(100 + fastStep, 5)

    // Mid-spin Decrepify (-50%) + Holy Freeze (-65%) = -115% -> 100 + 36 - 115 = 21 -> floored to 25%!
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'player', id: 1 },
        states: [
          { state: 60, stats: [{ statId: STAT_VELOCITYPERCENT, value: -50, param: 0 }] },
          { state: 9, stats: [{ statId: STAT_VELOCITYPERCENT, value: -65, param: 0 }] },
        ],
      } as any,
      1040,
    )

    const slowStep = Math.trunc((1536 * 25) / 100) / 4096 // 384 / 4096 = 0.09375
    world.tick(40, 1080)
    expect(barb.x - xAfterTick1).toBeCloseTo(slowStep, 5)
    expect(barb.castState?.chargeStepSpeed).toBeCloseTo(slowStep, 6)

    // Even after the original fast duration (~16 ticks = 640ms) passes, slowed WW must NOT expire early before reaching 108!
    for (let t = 3; t <= 25; t++) {
      world.tick(40, 1000 + t * 40)
    }
    expect(barb.castState).toBeDefined()
    expect(barb.x).toBeLessThan(108)

    // Remove both slows mid-spin via S2C 0xA9 -> speed immediately recovers to fastStep and finishes cleanly at 108
    world.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 60 } as any, 2000)
    world.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 9 } as any, 2000)
    const xBeforeRecover = barb.x
    world.tick(40, 2040)
    expect(barb.x - xBeforeRecover).toBeCloseTo(fastStep, 5)

    for (let t = 0; t < 30 && barb.castState; t++) {
      world.tick(40, 2080 + t * 40)
    }
    expect(barb.castState).toBeUndefined()
    expect(barb.x).toBeCloseTo(108, 4)
  })

  it('6. Monster Whirlwind (Talic #540, Velocity=10) uses monster base stat67=75 and reflects S2C 0xAC Extra Fast / S2C 0xA8 Decrepify', () => {
    const world = createWorld(120)
    // Normal Talic (#540): MonStats.Velocity = 10, base stat67 = 75 -> trunc(2560 * 75 / 100) = 1920 -> 0.46875 sub-tiles/tick
    const talic = addMonster(world, 50, 540, 100, 100)
    const normalVel = resolveWhirlwindStepSpeed113c(world as any, talic)
    expect(normalVel.velocityPercent).toBe(75)
    expect(normalVel.dwVelocity).toBe(1920)
    expect(normalVel.stepSpeed).toBeCloseTo(1920 / 4096, 6)

    // Extra Fast Talic via S2C 0xAC stat 67 = +40 -> stat67 = 115 -> trunc(2560 * 115 / 100) = 2944 -> 0.71875
    const fastTalic = addMonster(world, 51, 540, 100, 110, [{ statId: 67, value: 40 }])
    const fastVel = resolveWhirlwindStepSpeed113c(world as any, fastTalic)
    expect(fastVel.velocityPercent).toBe(115)
    expect(fastVel.dwVelocity).toBe(2944)
    expect(fastVel.stepSpeed).toBeCloseTo(2944 / 4096, 6)

    // Decrepify (-50%) on Extra Fast Talic -> stat67 = 65 -> trunc(2560 * 65 / 100) = 1664
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'monster', id: 51 },
        states: [{ state: 60, stats: [{ statId: 67, value: -50, param: 0 }] }],
      } as any,
      1040,
    )
    const slowedVel = resolveWhirlwindStepSpeed113c(world as any, fastTalic)
    expect(slowedVel.velocityPercent).toBe(65)
    expect(slowedVel.dwVelocity).toBe(1664)
  })

  it('7. Paladin Charge (#107) reads live stat 67 (base 100 + Vigor - heavy armor), ignores item FRW, and applies 50% floor on heavy slow', () => {
    const world = createWorld()
    const pal = addPlayer(world, 3, 100, 100)
    // +40% FRW boots must NOT affect Charge speed (D2Game 0x6FCB97B8 reads stat 67 only)
    equipItem(
      world,
      makeItem({
        id: 10,
        code: 'lbt',
        bodyLoc: 9,
        equippedSlot: 9,
        stats: [{ statId: STAT_FASTERMOVEVELOCITY, value: 40, param: 0 }],
      }),
    )
    expect(resolveChargeStat67_113c(world as any, pal)).toBe(100)
    ;(world as any).applySkillCastToUnit(pal, 107, 120, 100, 1, true, 1000)
    // 150 + 100 = 250% of RunVelocity 9 -> trunc(2304 * 250 / 100) / 4096 = 1.40625
    expect(pal.castState?.chargeStepSpeed).toBeCloseTo(1.40625, 6)

    // Vigor (+38% stat 67) boosts Charge to 150 + 138 = 288% -> trunc(2304 * 288 / 100) / 4096 = 6635 / 4096
    world.clearUnitCastState(pal)
    pal.usedSkillFlags = 0
    pal.states.remove(18)
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'player', id: 1 },
        states: [{ state: 49, stats: [{ statId: STAT_VELOCITYPERCENT, value: 38, param: 0 }] }],
      } as any,
      1100,
    )
    expect(resolveChargeStat67_113c(world as any, pal)).toBe(138)
    ;(world as any).applySkillCastToUnit(pal, 107, 120, 100, 1, true, 1120)
    expect(pal.castState?.chargeStepSpeed).toBeCloseTo(Math.trunc((2304 * 288) / 100) / 4096, 6)

    // Heavy slow (-100% stat 67 -> 0, floored to 50) -> 150 + 50 = 200% -> 1.125
    world.clearUnitCastState(pal)
    pal.usedSkillFlags = 0
    pal.states.remove(18)
    world.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 49 } as any, 1200)
    world.apply(
      {
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 'player', id: 1 },
        states: [{ state: 60, stats: [{ statId: STAT_VELOCITYPERCENT, value: -100, param: 0 }] }],
      } as any,
      1200,
    )
    expect(resolveChargeStat67_113c(world as any, pal)).toBe(0)
    ;(world as any).applySkillCastToUnit(pal, 107, 120, 100, 1, true, 1220)
    expect(pal.castState?.chargeStepSpeed).toBeCloseTo(1.125, 6)
  })
})
