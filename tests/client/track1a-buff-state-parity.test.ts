/**
 * Track 1A regression suite: Buff, State, StatList, and world-event-applier 1.13c parity fixes.
 *
 * Covers:
 * - B-P0-1: 0x19/0x1D..0x20 & recalcUnitEquipment0x6FB32FE0 read getBase() instead of get() (no base-stat pollution).
 * - B-P0-2: Paladin right-hand aura switching preserves ally/merc/item 0xA8 auras, skips speculative writes in
 *           server-authoritative sessions, and does not suppress onsound when confirming a silent predicted state.
 * - B-P0-3: stateSources() skips inactive states & centralized state removal clears linked stateStats across paths.
 * - B-P0-4: Venom keeps Antidote (178); melee-hit-gated skills (#144/#152/#232/#233) dropped from SELF_BUFF_SKILL_STATES;
 *           Tiger/Cobra Strike do not attach duplicate tigerstrike* / cobrastrike* overlays (and remfunc 1 strips them);
 *           Howl/Battle Cry skip Attract (57) and clear type-1 curses; Shout/BO/BC mirror to _self.states.
 * - B-P0-5: Berserk (state 95) synthetic fallback emits only stat 182 = -100 (no fabricated stat 25 ED).
 * - B-P1-2: selfId === 0 does not let remote players hijack _self in StateSet/StateEnd; 0x0B/0x59/0x0A sync & clear _self.
 * - B-P1-3: Monster allegiance (stat 172) reverts on StateEnd, sets on 0xAC, reverts when dropped on noclear=0 refresh,
 *           and does not double-increment _roomFriendlyMonsterDelta on identical refresh.
 * - B-P1-4: Armageddon/Hurricane read hard baseLevel of Eruption (234)/Cyclone Armor (235), never stats.get(234/235);
 *           Hurricane expiry runs StateRemFunc (stopping sound 2335) & clears stateStats; 0xA8 clears predicted *UntilTick.
 * - B-P1-5: Synthetic fallbacks in stat-engine (SoB 50+10*(eff-1), Feral Rage/Maul charge count from stat 169,
 *           Assassin eff no default 1, CoS stat 16 only, BC checks stat 127, Vigor/Werewolf stat 162, stat 351 preference).
 * - B-P1-9: 0x93 passive removal clears stateStats on unit and _self; 0x21 with bonus: undefined preserves existing.bonus.
 * - B-P1-10: syncMonsterNpcMotionState113c adds assignDelta67 even when unit.velocityPercent is defined.
 * - B-P2-1: StateEnd plays removerlay unconditionally even when state was inactive.
 * - B-P2-4: WeaponSwitch invalidates the player light cache.
 */
import { describe, expect, it, vi } from 'vitest'
import { aggregateUnit } from '../../src/client/world/stat-engine.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientInventoryManager } from '../../src/client/world/inventory.ts'
import { StatList } from '../../src/client/world/stat-list.ts'
import { recalcUnitEquipment0x6FB32FE0 } from '../../src/client/world/world-event-applier.ts'
import { SELF_BUFF_SKILL_STATES } from '../../src/client/world/world-skill-state-tables.ts'
import { getStateOnSound113c } from '../../src/common/audio/state-sounds-113c.ts'

function spawnSelf(
  charClass: number,
  opts: { id?: number; serverAuth?: boolean; areaId?: number } = {},
): { world: ClientWorld; unit: ClientUnit } {
  const world = new ClientWorld()
  const id = opts.id ?? 1
  if (opts.serverAuth) {
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: opts.areaId ?? 2, objectSeed: 1 })
  }
  world.apply({
    type: 'UnitAssign',
    source: 0x59,
    unit: { unitType: 0, id, classId: charClass, name: 'Hero', x: 100, y: 100, mode: 1, lifePct: 128 },
  } as any)
  world.apply({
    type: 'UnitAssign',
    source: 0x0b,
    unit: { unitType: 0, id, classId: -1, x: 0, y: 0 },
  } as any)
  if (!opts.serverAuth && opts.areaId !== undefined) {
    world.areaId = opts.areaId
  }
  return { world, unit: world.getUnit('player', id)! }
}

function spawnMonster(
  world: ClientWorld,
  id: number,
  x: number,
  y: number,
  extra: Record<string, unknown> = {},
): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    source: 0xac,
    unit: { unitType: 1, id, classId: 1, x, y, lifePct: 128, mode: 1, ...extra },
  } as any)
  return world.getUnit('monster', id)!
}

function makeBaseStats(level = 50): StatList {
  const s = new StatList()
  s.set(0, 100)
  s.set(1, 20)
  s.set(2, 100)
  s.set(3, 100)
  s.set(12, level)
  return s
}

function tick(world: ClientWorld, n = 1): void {
  for (let i = 0; i < n; i++) (world as any).stepDiscreteSimulationTick(40)
}

describe('Track 1A — Buff, State, StatList & world-event-applier parity', () => {
  it('B-P0-1: 0x1D..0x20 and recalcUnitEquipment0x6FB32FE0 do not copy stateStats into baseStats', () => {
    const { world, unit } = spawnSelf(3, { serverAuth: true })
    // Attach Vigor state 41 with stat 67 = +40 velocitypercent and Prayer state 99 with stat 6 = +500
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 41,
      stats: [{ statId: 67, param: 0, value: 40 }],
    } as any)
    // 0x1D base attribute update for stat 67 = 100
    world.apply({ type: 'StatSet', source: 0x1d, stat: 67, value: 100 } as any)
    expect(world.self.stats.getBase(67)).toBe(100)
    expect(unit.stats.getBase(67)).toBe(100)
    expect(unit.stats.get(67)).toBe(140)

    // 0x20 attribute notification for local player stat 67 = 110
    world.apply({
      type: 'StatSet',
      source: 0x20,
      unit: { unitType: 0, id: 1 },
      stat: 67,
      value: 110,
    } as any)
    expect(unit.stats.getBase(67)).toBe(110)
    expect(unit.stats.get(67)).toBe(150)

    // End state 41 -> no leaked +40 in baseStats
    world.apply({ type: 'StateEnd', unit: { unitType: 0, id: 1 }, state: 41 } as any)
    expect(unit.stats.getBase(67)).toBe(110)
    expect(unit.stats.get(67)).toBe(110)

    // recalcUnitEquipment0x6FB32FE0 preserves base HP/Mana/Stamina (6/8/10) without baking in stateStats
    world.self.stats.set(6, 50 << 8)
    world.self.stats.set(8, 25 << 8)
    world.self.stats.set(10, 40 << 8)
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 99,
      stats: [
        { statId: 6, param: 0, value: 10 << 8 },
        { statId: 8, param: 0, value: 5 << 8 },
        { statId: 10, param: 0, value: 8 << 8 },
      ],
    } as any)
    recalcUnitEquipment0x6FB32FE0(world as any, unit)
    expect(world.self.stats.getBase(6)).toBe(50 << 8)
    expect(world.self.stats.getBase(8)).toBe(25 << 8)
    expect(world.self.stats.getBase(10)).toBe(40 << 8)
  })

  it('B-P0-2: right-hand skill switch preserves server-owned ally/merc/item auras and onsound fires on 0xA8', () => {
    // 1. Server-authoritative session: 0x23 never wipes merc Might (33) or speculatively sets a new aura
    const { world: srvWorld, unit: srvUnit } = spawnSelf(1, { serverAuth: true })
    srvWorld.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 33, // Might from Act 2 merc
      stats: [{ statId: 25, param: 0, value: 180 }],
    } as any)
    srvWorld.apply({ type: 'ActiveSkill', unitId: 1, hand: 'right', skill: 47 } as any) // Fireball
    srvWorld.apply({ type: 'ActiveSkill', unitId: 1, hand: 'right', skill: 54 } as any) // Teleport
    srvWorld.apply({ type: 'ActiveSkill', unitId: 1, hand: 'right', skill: 122 } as any) // Fanaticism
    expect(srvUnit.states.has(33)).toBe(true)
    expect(srvWorld.self.states.has(33)).toBe(true)
    expect(srvUnit.stats.getStateStats(33)).toEqual([{ statId: 25, param: 0, value: 180 }])
    expect(srvUnit.states.has(49)).toBe(false)

    // 2. Offline/test session: only tracks single predicted self aura; merc Might (33) stays intact
    const { world: offWorld, unit: offUnit } = spawnSelf(3, { serverAuth: false })
    offWorld.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 33,
      stats: [{ statId: 25, param: 0, value: 150 }],
    } as any)
    ;(offWorld as any).syncSelfRightHandAuraState(123) // Conviction (28)
    expect(offUnit.states.has(28)).toBe(true)
    expect(offUnit.states.has(33)).toBe(true)

    ;(offWorld as any).syncSelfRightHandAuraState(124) // Redemption (50)
    expect(offUnit.states.has(28)).toBe(false)
    expect(offUnit.states.has(50)).toBe(true)
    expect(offUnit.states.has(33)).toBe(true)

    // 3. Silent predicted state (e.g. an aura with onsound) must still play onsound when real 0xA8 arrives
    const mightSound = getStateOnSound113c(49) // Fanaticism
    if (mightSound > 0) {
      offWorld.drainWorldSoundRequests()
      ;(offWorld as any).syncSelfRightHandAuraState(122) // predicts 49 silently
      expect(offUnit.states.has(49)).toBe(true)
      offWorld.apply({
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 0, id: 1 },
        state: 49,
      } as any)
      expect(offWorld.drainWorldSoundRequests().some((r) => r.soundId === mightSound)).toBe(true)
      // Subsequent real 0xA8 refresh is silent
      offWorld.apply({
        type: 'StateSet',
        origin: 0xa8,
        complete: true,
        unit: { unitType: 0, id: 1 },
        state: 49,
      } as any)
      expect(offWorld.drainWorldSoundRequests().some((r) => r.soundId === mightSound)).toBe(false)
    }

    // Also test a state guaranteed to have onsound (153 cloak_of_shadows or 10 frozenarmor or 9 amp)
    const { world: sndWorld, unit: sndUnit } = spawnSelf(1, { serverAuth: false })
    const faSound = getStateOnSound113c(10)
    sndWorld.drainWorldSoundRequests()
    ;(sndWorld as any).applySkillCastToUnit(sndUnit, 40, 100, 100, 1, true, 0)
    expect(sndUnit.states.has(10)).toBe(true)
    sndWorld.drainWorldSoundRequests()
    sndWorld.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 10,
    } as any)
    if (faSound > 0) {
      expect(sndWorld.drainWorldSoundRequests().some((r) => r.soundId === faSound)).toBe(true)
    }
  })

  it('B-P0-3: stateSources skips inactive states and mutual-exclusion removal clears stateStats', () => {
    const stats = makeBaseStats(50)
    stats.setStateStats(159, [{ statId: 39, param: 0, value: 60 }]) // Fade fire res
    const activeAgg = aggregateUnit({
      kind: 'player',
      stats,
      activeStates: new Set([159]),
      classId: 6,
      hardSkillLevels: new Map(),
      containers: new ClientInventoryManager(),
    })
    expect(activeAgg.total(39)).toBe(60)

    const inactiveAgg = aggregateUnit({
      kind: 'player',
      stats,
      activeStates: new Set(),
      classId: 6,
      hardSkillLevels: new Map(),
      containers: new ClientInventoryManager(),
    })
    expect(inactiveAgg.total(39)).toBe(0)

    // Casting Burst of Speed (258) over Fade (159) clears Fade's stateStats on both unit and _self
    const { world, unit } = spawnSelf(6, { serverAuth: false })
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 159,
      stats: [{ statId: 39, param: 0, value: 60 }],
    } as any)
    ;(world as any).applySkillCastToUnit(unit, 258, 100, 100, 1, true, 0)
    expect(unit.states.has(159)).toBe(false)
    expect(unit.stats.getStateStats(159)).toBeUndefined()
    expect(world.self.states.has(159)).toBe(false)
    expect(world.self.stats.getStateStats(159)).toBeUndefined()
  })

  it('B-P0-4: Venom keeps Antidote (178), melee-hit skills excluded from SELF_BUFF_SKILL_STATES, no duplicate MA overlays, warcries & curses', () => {
    // Melee-hit-gated skills removed
    expect(SELF_BUFF_SKILL_STATES[144]).toBeUndefined()
    expect(SELF_BUFF_SKILL_STATES[152]).toBeUndefined()
    expect(SELF_BUFF_SKILL_STATES[232]).toBeUndefined()
    expect(SELF_BUFF_SKILL_STATES[233]).toBeUndefined()

    // Berserk whiff does not apply state 95
    const { world: barbW, unit: barb } = spawnSelf(4, { serverAuth: false })
    ;(barbW as any).applySkillCastToUnit(barb, 152, 102, 100, 5, true, 0)
    expect(barb.states.has(95)).toBe(false)
    expect(barbW.self.states.has(95)).toBe(false)

    // Venom preserves Antidote (178)
    const { world: asnW, unit: asn } = spawnSelf(6, { serverAuth: false })
    asnW.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 178,
      stats: [{ statId: 45, param: 0, value: 50 }],
    } as any)
    ;(asnW as any).applySkillCastToUnit(asn, 278, 100, 100, 5, true, 0)
    expect(asn.states.has(31)).toBe(true)
    expect(asn.states.has(178)).toBe(true)
    expect(asnW.self.states.has(178)).toBe(true)
    expect(asn.stats.getStateStats(178)).toEqual([{ statId: 45, param: 0, value: 50 }])

    // Tiger Strike / Cobra Strike attach progressive_* only (no tigerstrike* / cobrastrike*), and remfunc 1 strips them
    ;(asnW as any).applySkillCastToUnit(asn, 254, 101, 100, 1, true, 0)
    ;(asnW as any).applySkillCastToUnit(asn, 265, 101, 100, 1, true, 0)
    expect(asn.overlays.some((o) => o.token.startsWith('tigerstrike'))).toBe(false)
    expect(asn.overlays.some((o) => o.token.startsWith('cobrastrike'))).toBe(false)
    expect(asn.overlays.some((o) => o.token === 'progressive_damage_1')).toBe(true)
    expect(asn.overlays.some((o) => o.token === 'progressive_steal_1')).toBe(true)
    // Defensively verify remfunc 1 strips legacy tigerstrike*/cobrastrike* if manually present
    asnW.attachUnitOverlay(asn, 'tigerstrike1', true)
    asnW.attachUnitOverlay(asn, 'cobrastrike1', true)
    asnW.apply({ type: 'StateEnd', unit: { unitType: 0, id: 1 }, state: 122 } as any)
    asnW.apply({ type: 'StateEnd', unit: { unitType: 0, id: 1 }, state: 123 } as any)
    expect(asn.overlays.some((o) => o.token.startsWith('tigerstrike'))).toBe(false)
    expect(asn.overlays.some((o) => o.token.startsWith('cobrastrike'))).toBe(false)

    // Shout/BO/BC mirror to _self.states; Howl/Battle Cry skip Attract (57) and clear type-1 curses + stateStats
    ;(barbW as any).spawnMissilesForSkill(barb, 138, 100, 100, 5)
    ;(barbW as any).spawnMissilesForSkill(barb, 149, 100, 100, 5)
    ;(barbW as any).spawnMissilesForSkill(barb, 155, 100, 100, 5)
    expect(barbW.self.states.has(26)).toBe(true)
    expect(barbW.self.states.has(32)).toBe(true)
    expect(barbW.self.states.has(51)).toBe(true)

    const mAttract = spawnMonster(barbW, 200, 102, 100)
    const mAmp = spawnMonster(barbW, 201, 103, 100)
    barbW.apply({ type: 'StateSet', origin: 0xa8, complete: true, unit: { unitType: 1, id: 200 }, state: 57 } as any)
    barbW.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 1, id: 201 },
      state: 9,
      stats: [{ statId: 36, param: 0, value: -100 }],
    } as any)
    ;(barbW as any).spawnMissilesForSkill(barb, 130, 100, 100, 5) // Howl (56)
    expect(mAttract.states.has(57)).toBe(true)
    expect(mAttract.states.has(56)).toBe(false)
    expect(mAmp.states.has(9)).toBe(false)
    expect(mAmp.stats.getStateStats(9)).toBeUndefined()
    expect(mAmp.states.has(56)).toBe(true)

    ;(barbW as any).spawnMissilesForSkill(barb, 146, 100, 100, 5) // Battle Cry (89)
    expect(mAttract.states.has(57)).toBe(true)
    expect(mAttract.states.has(89)).toBe(false)
    expect(mAmp.states.has(56)).toBe(false)
    expect(mAmp.states.has(89)).toBe(true)
  })

  it('B-P0-5: Berserk (state 95) fallback sets stat 182 = -100 without fabricating stat 25 ED', () => {
    const agg = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(50),
      activeStates: new Set([95]),
      classId: 4,
      hardSkillLevels: new Map([
        [152, 20],
        [130, 20],
        [138, 20],
      ]),
      containers: new ClientInventoryManager(),
    })
    expect(agg.total(182)).toBe(-100)
    expect(agg.total(31)).toBe(0)
    expect(agg.total(25)).toBe(0)
  })

  it('B-P1-2: selfId === 0 rejects remote _self hijack; 0x0B/0x59/0x0A mirror and clear _self states/stats', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 0, id: 7, classId: 1, name: 'Remote', x: 50, y: 50, mode: 5 },
    } as any)
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 0, id: 2, classId: 4, name: 'Local', x: 60, y: 60, mode: 5 },
    } as any)
    // Pre-0x0B StateSet for remote player 7 must NOT pollute _self
    world.apply({
      type: 'StateSet',
      origin: 0xaa,
      unit: { unitType: 0, id: 7 },
      states: [{ state: 32, complete: true, stats: [{ statId: 76, param: 0, value: 99 }] }],
    } as any)
    expect(world.self.states.has(32)).toBe(false)
    expect(world.self.stats.getStateStats(32)).toBeUndefined()

    // Pre-0x0B StateSet for local player 2 stays on player 2 until 0x0B binds selfId = 2
    world.apply({
      type: 'StateSet',
      origin: 0xaa,
      unit: { unitType: 0, id: 2 },
      states: [{ state: 26, complete: true, stats: [{ statId: 171, param: 0, value: 150 }] }],
    } as any)
    expect(world.self.states.has(26)).toBe(false)

    // 0x0B binds selfId = 2 and mirrors existing states + stateStats into _self
    world.apply({ type: 'UnitAssign', source: 0x0b, unit: { unitType: 0, id: 2, classId: -1, x: 0, y: 0 } } as any)
    expect(world.selfId).toBe(2)
    expect(world.self.states.has(26)).toBe(true)
    expect(world.self.stats.getStateStats(26)).toEqual([{ statId: 171, param: 0, value: 150 }])

    // 0x0B switch to player 7 clears player 2's states/stats and mirrors player 7's
    world.apply({ type: 'UnitAssign', source: 0x0b, unit: { unitType: 0, id: 7, classId: -1, x: 0, y: 0 } } as any)
    expect(world.self.states.has(26)).toBe(false)
    expect(world.self.stats.getStateStats(26)).toBeUndefined()
    expect(world.self.states.has(32)).toBe(true)
    expect(world.self.stats.getStateStats(32)).toEqual([{ statId: 76, param: 0, value: 99 }])

    // 0x59 replacing local player 7 clears stale _self states/stateStats
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 0, id: 7, classId: 1, name: 'Remote', x: 70, y: 70, mode: 5 },
    } as any)
    expect(world.self.states.has(32)).toBe(false)
    expect(world.self.stats.getStateStats(32)).toBeUndefined()

    // 0x0A removing self clears _self states/stats
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 7 },
      state: 10,
      stats: [{ statId: 171, param: 0, value: 30 }],
    } as any)
    world.apply({ type: 'UnitRemove', unitType: 0, id: 7 } as any)
    expect(world.selfId).toBe(0)
    expect(world.self.states.size).toBe(0)
    expect(world.self.stats.stateIds()).toEqual([])
  })

  it('B-P1-3: monster allegiance (stat 172) handles 0xAC, refresh, dropped-stat refresh, and StateEnd', () => {
    const { world } = spawnSelf(3, { serverAuth: true })
    // 0xAC with trailing stat 172 = 2
    const mAc = spawnMonster(world, 300, 102, 100, {
      stats: [{ statId: 172, param: 0, value: 2 }],
    })
    expect(mAc.alignment).toBe(2)
    expect((world as any).npcMotion.getUnit(300)?.alignment).toBe(2)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(1)

    // 0xA8 state 53 with stat 172 = 2 -> refresh -> StateEnd reverts to 0
    const mConv = spawnMonster(world, 301, 104, 100)
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 1, id: 301 },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 2 }],
    } as any)
    expect(mConv.alignment).toBe(2)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(2)

    // Identical noclear=0 refresh must NOT double-increment delta
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 1, id: 301 },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 2 }],
    } as any)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(2)

    // StateEnd reverts alignment and decrements delta
    world.apply({ type: 'StateEnd', unit: { unitType: 1, id: 301 }, state: 53 } as any)
    expect(mConv.alignment).toBe(0)
    expect((world as any).npcMotion.getUnit(301)?.alignment).toBe(0)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(1)

    // Refresh omitting stat 172 on noclear=0 also reverts alignment
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 1, id: 301 },
      state: 53,
      stats: [{ statId: 172, param: 0, value: 2 }],
    } as any)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(2)
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 1, id: 301 },
      state: 53,
      stats: [{ statId: 351, param: 0, value: 1 }],
    } as any)
    expect(mConv.alignment).toBe(0)
    expect((world as any)._roomFriendlyMonsterDelta).toBe(1)
  })

  it('B-P1-4: Armageddon/Hurricane read hard baseLevel (not stats 234/235), expiry runs StateRemFunc, 0xA8 clears timer', () => {
    const { world, unit } = spawnSelf(5, { serverAuth: false })
    // Set absorb/lvl stats 234/235 on unit (must be ignored!)
    unit.stats.set(234, 99)
    unit.stats.set(235, 99)
    // Hard baseLevel=2, bonus=10 -> must use 2, not 12!
    ;(world.self.skillEntries as Map<number, any>).set(234, { skillId: 234, baseLevel: 2, bonus: 10, level: 12 })
    ;(world.self.skillEntries as Map<number, any>).set(235, { skillId: 235, baseLevel: 3, bonus: 10, level: 13 })
    ;(world.self.skills as Map<number, number>).set(234, 12)
    ;(world.self.skills as Map<number, number>).set(235, 13)

    const f0 = (world as any).frameCount as number
    ;(world as any).spawnMissilesForSkill(unit, 249, 100, 100, 5)
    expect(unit.armageddonUntilTick).toBe(f0 + 250 + 2 * 50)
    ;(world as any).spawnMissilesForSkill(unit, 250, 100, 100, 5)
    expect(unit.hurricaneUntilTick).toBe(f0 + 250 + 3 * 50)

    // Remote Druid must NOT read stats.get(234/235)
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 0, id: 9, classId: 5, name: 'RemoteDru', x: 105, y: 100, mode: 1 },
    } as any)
    const remote = world.getUnit('player', 9)!
    remote.stats.set(234, 40)
    remote.stats.set(235, 40)
    ;(world as any).applySkillCastToUnit(remote, 249, 105, 100, 5, true, 0)
    expect(remote.armageddonUntilTick).toBe(f0 + 250)
    ;(world as any).applySkillCastToUnit(remote, 250, 105, 100, 5, true, 0)
    expect(remote.hurricaneUntilTick).toBe(f0 + 250)

    // 0xA8 clears predicted hurricaneUntilTick so server owns lifetime
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 144,
      stats: [{ statId: 350, param: 0, value: 250 }],
    } as any)
    expect(unit.hurricaneUntilTick).toBeUndefined()

    // Manual/predicted Hurricane expiry runs StateRemFunc[4] (stops loop sound 2335) and removes stateStats
    world.drainWorldSoundRequests()
    unit.hurricaneUntilTick = (world as any).frameCount + 1
    tick(world, 2)
    expect(unit.states.has(144)).toBe(false)
    expect(unit.stats.getStateStats(144)).toBeUndefined()
    expect(world.drainWorldSoundRequests().some((s) => s.kind === 'unit-sound-stop' && s.soundId === 2335)).toBe(true)
  })

  it('B-P1-5: stat-engine synthetic fallbacks match 1.13c rules', () => {
    const containers = new ClientInventoryManager()

    // Spirit of Barbs (#296 Barbs Aura): 50 + 10*(eff-1), not 50 + 20*(eff-1)
    const sobAgg = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([147]),
      classId: 5,
      hardSkillLevels: new Map([[246, 10]]),
      containers,
    })
    expect(sobAgg.total(131)).toBe(50 + 10 * 9)

    // Maul (117) & Feral Rage (120): read charge count from stat 169, not full slvl
    const maulNoCharge = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([117, 120]),
      classId: 5,
      hardSkillLevels: new Map([
        [233, 20],
        [232, 20],
      ]),
      containers,
    })
    expect(maulNoCharge.total(25)).toBe(0)
    expect(maulNoCharge.total(60)).toBe(0)

    const maulStats = makeBaseStats()
    maulStats.setStateStats(117, [
      { statId: 169, param: 0, value: 3 },
      { statId: 350, param: 0, value: 233 },
      { statId: 351, param: 0, value: 20 },
    ])
    const maul3 = aggregateUnit({
      kind: 'player',
      stats: maulStats,
      activeStates: new Set([117]),
      classId: 5,
      hardSkillLevels: new Map([[233, 20]]),
      containers,
    })
    expect(maul3.total(25)).toBe(60) // 20 * 3, not 20 * 20

    // Assassin fallback: no default eff=1 when sl.effective === 0 and no stat 351
    const fadeNoLvl = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([159]),
      classId: 1,
      hardSkillLevels: new Map(),
      containers,
    })
    expect(fadeNoLvl.total(36)).toBe(0)

    // Cloak of Shadows (153): stat 16 only (no stat 171)
    const cosAgg = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([153]),
      classId: 6,
      hardSkillLevels: new Map([[264, 5]]),
      containers,
    })
    expect(cosAgg.flatSum(16, 0, ['state'])).toBe(10 + 3 * 4)
    expect(cosAgg.flatSum(171, 0, ['state'])).toBe(0)

    // Battle Command (51): check stat 127 presence, not just state 51 presence
    const bcStats = makeBaseStats()
    bcStats.setStateStats(51, [{ statId: 351, param: 0, value: 5 }])
    const bcAgg = aggregateUnit({
      kind: 'player',
      stats: bcStats,
      activeStates: new Set([51]),
      classId: 4,
      hardSkillLevels: new Map(),
      containers,
    })
    expect(bcAgg.total(127)).toBe(1)

    // Vigor (41) & Werewolf (139): emit stat 162, not 163
    const vigorAgg = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([41]),
      classId: 3,
      hardSkillLevels: new Map([[115, 5]]),
      containers,
    })
    expect(vigorAgg.flatSum(162, 0, ['state'])).toBeGreaterThan(0)
    expect(vigorAgg.flatSum(163, 0, ['state'])).toBe(0)

    const wolfAgg = aggregateUnit({
      kind: 'player',
      stats: makeBaseStats(),
      activeStates: new Set([139]),
      classId: 5,
      hardSkillLevels: new Map([[223, 5]]),
      containers,
    })
    expect(wolfAgg.flatSum(162, 0, ['state'])).toBe(25)
    expect(wolfAgg.flatSum(163, 0, ['state'])).toBe(0)

    // Ally/merc/item aura prefers stat 351 over local effectiveSkillLevel
    const boStats = makeBaseStats()
    boStats.setStateStats(32, [{ statId: 351, param: 0, value: 20 }])
    const boAgg = aggregateUnit({
      kind: 'player',
      stats: boStats,
      activeStates: new Set([32]),
      classId: 4,
      hardSkillLevels: new Map([[149, 1]]),
      containers,
    })
    expect(boAgg.flatSum(76, 0, ['state'])).toBe(35 + 3 * 19)
  })

  it('B-P1-10, B-P2-1, B-P2-4: assignDelta67 precedence, unconditional removerlay, WeaponSwitch light cache, 0x21 bonus', () => {
    const { world, unit } = spawnSelf(4, { serverAuth: true })
    world.clientExpansion = true
    world.expansion = true

    // B-P2-4: WeaponSwitch invalidates player light cache
    const spy = vi.spyOn(world, 'invalidatePlayerLightCache')
    world.apply({ type: 'WeaponSwitch' } as any)
    expect(world.self.weaponSet).toBe(1)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()

    // B-P2-1: StateEnd plays removerlay unconditionally even when state 177 was not active
    expect(unit.states.has(177)).toBe(false)
    unit.overlays = []
    world.apply({ type: 'StateEnd', unit: { unitType: 0, id: 1 }, state: 177 } as any)
    expect(unit.overlays.some((o) => o.token === 'teleport')).toBe(true)

    // B-P1-10: assignDelta67 added when unit.velocityPercent is defined and base stat 67 is absent
    const mon = spawnMonster(world, 400, 102, 100, {
      stats: [{ statId: 67, param: 0, value: 20 }],
    })
    mon.velocityPercent = 80
    expect(mon.stats.has(67)).toBe(false)
    world.apply({ type: 'StateSet', origin: 0xa7, unit: { unitType: 1, id: 400 }, state: 2 } as any)
    expect((world as any).npcMotion.getUnit(400)?.stat67).toBe(100)

    // B-P1-9: 0x21 UpdateSkill with bonus: undefined preserves existing.bonus
    world.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [{ skillId: 149, level: 5, baseLevel: 5, bonus: 3 }],
    } as any)
    world.apply({
      type: 'SkillList',
      source: 0x21,
      unitId: 1,
      skills: [{ skillId: 149, level: 6, baseLevel: 6, bonus: undefined }],
    } as any)
    expect(world.self.skillEntries.get(149)?.bonus).toBe(3)
    expect(world.self.skillEntries.get(149)?.baseLevel).toBe(6)

    // B-P1-9: 0x93 passive removal clears stateStats on both unit and _self
    world.apply({
      type: 'SkillList',
      unitId: 1,
      skills: [{ skillId: 145, level: 2, baseLevel: 0, bonus: 2 }], // Iron Skin (passiveState 81)
    } as any)
    world.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 0, id: 1 },
      state: 81,
      stats: [{ statId: 16, param: 0, value: 40 }],
    } as any)
    world.apply({
      type: 'ProtocolSync',
      opcode: 0x93,
      playerSkillUpdate: { playerId: 1, value: -2, skillGroup: 0, mode: 4 },
    } as any)
    expect(unit.states.has(81)).toBe(false)
    expect(unit.stats.getStateStats(81)).toBeUndefined()
    expect(world.self.states.has(81)).toBe(false)
    expect(world.self.stats.getStateStats(81)).toBeUndefined()

    // B-P0-4: server-authoritative session skips speculative buff/curse/MA/warcry state writes
    const srvMon = spawnMonster(world, 401, 101, 100)
    ;(world as any).applySkillCastToUnit(unit, 149, 100, 100, 5, true, 0) // BO
    ;(world as any).spawnMissilesForSkill(unit, 130, 100, 100, 5) // Howl
    ;(world as any).applySkillCastToUnit(unit, 264, 100, 100, 5, true, 0) // CoS
    expect(unit.states.has(32)).toBe(false)
    expect(unit.states.has(153)).toBe(false)
    expect(srvMon.states.has(56)).toBe(false)
    expect(srvMon.states.has(156)).toBe(false)
  })
})
