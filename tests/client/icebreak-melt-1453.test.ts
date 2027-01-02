import { describe, expect, it } from 'vitest'
import {
  ICEBREAK_MELT_BY_MISSILE_ID_113C,
  SHATTER_STATES_113C,
  getIcebreakMeltMissile113c,
  hasShatterState113c,
} from '../../src/common/units/monster-death-fx.ts'
import { CANONICAL_113C_MISSILES } from '../../src/common/skills/missiles-data.ts'
import { MISSILE_METAS } from '../../src/client/render/missiles-meta.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { STATES_CheckState113c } from '../../src/server/common/statlist.ts'
import { D2UnitStrc } from '../../src/server/mem/layout.generated.ts'
import { encodeC2sSkillOnUnit, type ServerEvent } from '../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

function assignMonster(world: ClientWorld, id: number, states: number[]): void {
  world.applyEvent({
    type: 'UnitAssign',
    unit: { unitType: 'monster', id, classId: 1, x: 100, y: 100, mode: 1, lifePct: 50, states },
  } as any)
}

function kill(world: ClientWorld, id: number): void {
  world.applyEvent({ type: 'UnitMode', unitType: 'monster', id, mode: 12, lifePct: 0 } as any)
}

function missileKeys(world: ClientWorld): string[] {
  return world.getUnitsByType('missile').map(m => m.missileKey ?? '')
}

describe('Issue #1453: frozen monster shatter -> icebreak melt (MissCltHitFunc 31)', () => {
  it('maps every pCltHitFunc=31 row through the 0x6FB606A0 switch table', () => {
    const clt31 = Object.values(CANONICAL_113C_MISSILES)
      .filter(r => r.pCltHitFunc === 31)
      .map(r => r.id)
      .sort((a, b) => a - b)
    expect(clt31).toEqual([272, 273, 274, 417])
    expect(Object.keys(ICEBREAK_MELT_BY_MISSILE_ID_113C).map(Number).sort((a, b) => a - b)).toEqual(clt31)
    expect(getIcebreakMeltMissile113c(272)).toBe('icebreaksmallmelt')
    expect(getIcebreakMeltMissile113c(273)).toBe('icebreaklargemelt')
    expect(getIcebreakMeltMissile113c(274)).toBe('icebreaklargemelt')
    expect(getIcebreakMeltMissile113c(417)).toBe('icebreaklargemelt')
    expect(getIcebreakMeltMissile113c(275)).toBeUndefined()
    for (const key of ['icebreaksmallmelt', 'icebreaklargemelt'] as const) {
      expect(CANONICAL_113C_MISSILES[key]?.range).toBe(150)
      expect(MISSILE_METAS[key]).toBeDefined()
    }
  })

  it('uses the States.txt shatter=1 set (#1 freeze, #107 shatter, #184 uberminion)', () => {
    expect([...SHATTER_STATES_113C].sort((a, b) => a - b)).toEqual([1, 107, 184])
    expect(hasShatterState113c(new Set([11]))).toBe(false)
    expect(hasShatterState113c(new Set([11, 107]))).toBe(true)
  })

  // State #184 alone is no longer in this list: D2Client.dll 0x6FAFBEDD..0x6FAFBF38 spawns missiles
  // 0x1AB + 0x1AA (no ice) for uberminion without freeze; see the dedicated test below.
  it.each([1, 107])('state #%i death spawns shards, then the melt puddle when the shards expire', stateId => {
    const world = new ClientWorld()
    assignMonster(world, 9100 + stateId, [stateId])
    kill(world, 9100 + stateId)
    expect(world.getUnit('monster', 9100 + stateId)!.corpseSuppressed).toBe(true)
    const shardKey = missileKeys(world).find(k => k === 'icebreaksmall' || k === 'icebreaklarge')!
    expect(shardKey).toBeDefined()
    expect(missileKeys(world)).toContain('icebreaksmoke')
    const meltKey = shardKey === 'icebreaksmall' ? 'icebreaksmallmelt' : 'icebreaklargemelt'
    expect(missileKeys(world)).not.toContain(meltKey)
    for (let i = 0; i < 40; i++) world.tick()
    const keys = missileKeys(world)
    expect(keys).not.toContain(shardKey)
    expect(keys).toContain(meltKey)
    const melt = world.getUnitsByType('missile').find(m => m.missileKey === meltKey)!
    expect(melt.x).toBeCloseTo(100)
    expect(melt.y).toBeCloseTo(100)
    expect(melt.loopAnim).toBe(false)
    // Range 150: the puddle is gone after its lifetime.
    for (let i = 0; i < 160; i++) world.tick()
    expect(missileKeys(world)).not.toContain(meltKey)
  })

  it('state #184 (uberminion) without #1 spawns 0x1AB + 0x1AA and no ice; with #1 it spawns ice (0x6FAFBEDD..0x6FAFBF38)', () => {
    const world = new ClientWorld()
    assignMonster(world, 9300, [184])
    kill(world, 9300)
    expect(world.getUnit('monster', 9300)!.corpseSuppressed).toBe(true)
    const classIds = world.getUnitsByType('missile').map(m => CANONICAL_113C_MISSILES[m.missileKey ?? '']?.id)
    expect(classIds).toEqual([0x1ab, 0x1aa])

    const frozen = new ClientWorld()
    assignMonster(frozen, 9301, [184, 1])
    kill(frozen, 9301)
    const frozenIds = frozen.getUnitsByType('missile').map(m => CANONICAL_113C_MISSILES[m.missileKey ?? '']?.id)
    expect(frozenIds).toEqual([0x10f + 3, 0x113])
  })

  it('a chilled-only (#11) death does not shatter', () => {
    const world = new ClientWorld()
    assignMonster(world, 9200, [11])
    kill(world, 9200)
    expect(missileKeys(world)).not.toContain('icebreaksmall')
    expect(missileKeys(world)).not.toContain('icebreaklarge')
  })

  it('icebreaksmall leaves icebreaksmallmelt with the shard direction', () => {
    const world = new ClientWorld() as any
    const small = world.spawnMissileByKey('icebreaksmall', 40, 40, 40, 40, { loopAnim: false, direction: 2 })
    small.vx = 0
    small.vy = 0
    for (let i = 0; i < 40; i++) world.tick()
    const melt = world.getUnitsByType('missile').find((m: any) => m.missileKey === 'icebreaksmallmelt')
    expect(melt).toBeDefined()
    expect(melt.direction).toBe(small.direction)
  })

  it('icebreaklarge and catapult cold explosion leave icebreaklargemelt; a unit hit leaves none', () => {
    const world = new ClientWorld() as any
    const large = world.spawnMissileByKey('icebreaklarge', 50, 50, 50, 50, { loopAnim: false })
    large.vx = 0
    large.vy = 0
    for (let i = 0; i < 40; i++) world.tick()
    expect(missileKeys(world)).toContain('icebreaklargemelt')

    const world2 = new ClientWorld() as any
    const cold = world2.spawnMissileByKey('catapult cold explosion', 60, 60, 60, 60, {})
    world2.triggerMissileImpact(cold, 60, 60, false)
    expect(missileKeys(world2)).toContain('icebreaklargemelt')

    const world3 = new ClientWorld() as any
    assignMonster(world3, 9300, [])
    const target = world3.getUnit('monster', 9300)
    const cold3 = world3.spawnMissileByKey('catapult cold explosion', 60, 60, 60, 60, {})
    world3.triggerMissileImpact(cold3, 60, 60, false, target)
    expect(missileKeys(world3)).not.toContain('icebreaklargemelt')
  })

  it('sets animSpeed = 8 (UNITS_SetAnimSpeed 0x80 at 0x6FB6067D) on spawned melt puddles and holds final frame 11', () => {
    const world = new ClientWorld() as any
    const shard = world.spawnMissileByKey('icebreaksmall', 40, 40, 40, 40, { loopAnim: false, direction: 3 })
    shard.vx = 0
    shard.vy = 0
    while (world.getUnitsByType('missile').some((m: any) => m.missileKey === 'icebreaksmall')) {
      world.tick()
    }
    const melt = world.getUnitsByType('missile').find((m: any) => m.missileKey === 'icebreaksmallmelt')!
    expect(melt).toBeDefined()
    expect(melt.animSpeed).toBe(8)
    expect(melt.direction).toBe(3)
    expect(melt.frame).toBe(0)
    // At animSpeed = 8 (0.5 frames/tick), 10 ticks advance 5 frames
    for (let i = 0; i < 10; i++) world.tick()
    expect(melt.frame).toBe(5)
    // Over 24 total ticks, the 12-frame animation reaches frame 11 and holds there
    for (let i = 0; i < 40; i++) world.tick()
    expect(melt.frame).toBe(11)
    expect(world.getUnitsByType('missile').some((m: any) => m.missileKey === 'icebreaksmallmelt')).toBe(true)
  })

  it('assigns a 4-way shard direction (dwFlags = 0x2020 at 0x6FAFBEC0) on monster shatter death', () => {
    const world = new ClientWorld()
    const dirs = new Set<number>()
    for (let id = 9400; id < 9404; id++) {
      assignMonster(world, id, [1])
      kill(world, id)
    }
    const shards = world
      .getUnitsByType('missile')
      .filter(m => m.missileKey === 'icebreaksmall' || m.missileKey === 'icebreaklarge')
    expect(shards.length).toBe(4)
    for (const s of shards) {
      expect(s.direction).toBeGreaterThanOrEqual(0)
      expect(s.direction).toBeLessThan(4)
      dirs.add(s.direction!)
    }
    expect(dirs.size).toBe(4)
  })

  it('D2gsKernelBridge113c broadcasts freeze state (#1, S2C 0xA7) before UnitMode(12) when Ice Blast (#45) kills a monster and replays shatter -> melt in ClientWorld', () => {
    // 1. One-shot lethal Ice Blast (#45) on an unfrozen monster (5 HP):
    //    D2Game emits S2C 0x69 (cmd=8, MONMODE_DEATH=0) + S2C 0xA7 (StateSet state=1 FREEZE) on the
    //    killing frame, followed by S2C 0x69 (cmd=9, MONMODE_DEAD=12) once DT finishes.
    //    With 1.13c D2Client per-unit FIFO deferral (deferUnitPackets113c=true, 0x6fb5ce20 -> 0x6fadb1e0),
    //    same-frame S2C 0xA7 applies before 0x69 drains, suppressing the corpse and spawning shatter -> melt.
    const bridge1 = new D2gsKernelBridge113c({
      areaId: 2,
      initSeed: 42,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 30 },
      initialSkillLevels: { 39: 1, 45: 10 },
      initialRightSkill: 45,
    })
    const allEvents1: ServerEvent[] = []
    const frameEvents1: ServerEvent[] = []
    const conn1 = bridge1.connectD2gsAdapter({
      defaultCharName: 'FrostSorc',
      defaultCharClass: 1,
      onEvent: ev => {
        allEvents1.push(ev)
        frameEvents1.push(ev)
      },
    })
    const { pMonster: pMon1, unitId: monId1 } = bridge1.createKernelMonsterInRoom({
      classId: 5, // zombie1
      x: 5563,
      y: 5920,
      hp: 5,
      maxHp: 5,
    })
    bridge1.stepFrame()
    allEvents1.length = 0
    frameEvents1.length = 0

    const world1 = new ClientWorld()
    world1.deferUnitPackets113c = true
    assignMonster(world1, monId1, [])

    bridge1.feedC2SPacket(
      conn1.clientId,
      encodeC2sSkillOnUnit('right', { unitType: 1, id: monId1 }, false, false),
    )
    let sawShard1 = false
    for (let i = 0; i < 60; i++) {
      bridge1.stepFrame()
      for (const ev of frameEvents1.splice(0, frameEvents1.length)) world1.applyEvent(ev)
      world1.tick(40)
      if (missileKeys(world1).some(k => k === 'icebreaksmall' || k === 'icebreaklarge')) {
        sawShard1 = true
      }
      if ((bridge1.m.get(pMon1, D2UnitStrc.dwAnimMode) >>> 0) === 12) break
    }
    expect(bridge1.m.get(pMon1, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
    expect(STATES_CheckState113c(bridge1.m, pMon1, 1) !== 0).toBe(true)

    const isFreezeStateEv = (e: ServerEvent, id: number): boolean =>
      e.type === 'StateSet' &&
      (e.unit.unitType === 1 || e.unit.unitType === 'monster') &&
      e.unit.id === id &&
      e.state === 1
    const isModeEv = (e: ServerEvent, id: number, mode: number): boolean =>
      e.type === 'UnitMode' &&
      (e.unitType === 1 || e.unitType === 'monster') &&
      e.id === id &&
      e.mode === mode

    const stateIdx1 = allEvents1.findIndex(e => isFreezeStateEv(e, monId1))
    const mode12Idx1 = allEvents1.findIndex(e => isModeEv(e, monId1, 12))
    expect(stateIdx1).toBeGreaterThanOrEqual(0)
    expect(mode12Idx1).toBeGreaterThan(stateIdx1)
    expect(world1.getUnit('monster', monId1)!.corpseSuppressed).toBe(true)
    expect(sawShard1).toBe(true)
    for (let i = 0; i < 40; i++) world1.tick(40)
    expect(
      missileKeys(world1).some(k => k === 'icebreaksmallmelt' || k === 'icebreaklargemelt'),
    ).toBe(true)

    // 2. Two-shot Ice Blast (#45, 120 HP): hit 1 freezes (S2C 0xA7 state=1), hit 2 kills (0x69 mode=0 -> 12).
    //    StateSet strictly precedes both mode=0 and mode=12, so immediate replay (deferUnitPackets113c=false) shatters.
    const bridge2 = new D2gsKernelBridge113c({
      areaId: 2,
      initSeed: 42,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 30 },
      initialSkillLevels: { 39: 1, 45: 10 },
      initialRightSkill: 45,
    })
    const events2: ServerEvent[] = []
    const conn2 = bridge2.connectD2gsAdapter({
      defaultCharName: 'FrostSorc2',
      defaultCharClass: 1,
      onEvent: ev => events2.push(ev),
    })
    const { pMonster: pMon2, unitId: monId2 } = bridge2.createKernelMonsterInRoom({
      classId: 5,
      x: 5563,
      y: 5920,
      hp: 120,
      maxHp: 120,
    })
    bridge2.stepFrame()
    events2.length = 0

    bridge2.feedC2SPacket(
      conn2.clientId,
      encodeC2sSkillOnUnit('right', { unitType: 1, id: monId2 }, false, false),
    )
    for (let i = 0; i < 16; i++) bridge2.stepFrame()
    expect(STATES_CheckState113c(bridge2.m, pMon2, 1) !== 0).toBe(true)

    bridge2.feedC2SPacket(
      conn2.clientId,
      encodeC2sSkillOnUnit('right', { unitType: 1, id: monId2 }, false, false),
    )
    for (let i = 0; i < 45; i++) bridge2.stepFrame()
    expect(bridge2.m.get(pMon2, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)

    const stateIdx2 = events2.findIndex(e => isFreezeStateEv(e, monId2))
    const mode0Idx2 = events2.findIndex(e => isModeEv(e, monId2, 0))
    const mode12Idx2 = events2.findIndex(e => isModeEv(e, monId2, 12))
    expect(stateIdx2).toBeGreaterThanOrEqual(0)
    expect(mode0Idx2).toBeGreaterThan(stateIdx2)
    expect(mode12Idx2).toBeGreaterThan(mode0Idx2)

    const world2 = new ClientWorld()
    assignMonster(world2, monId2, [])
    for (const ev of events2) world2.applyEvent(ev)
    expect(world2.getUnit('monster', monId2)!.corpseSuppressed).toBe(true)
    expect(
      missileKeys(world2).some(k => k === 'icebreaksmall' || k === 'icebreaklarge'),
    ).toBe(true)
  })
})
