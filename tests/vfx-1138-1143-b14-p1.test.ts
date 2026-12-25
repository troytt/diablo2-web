import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../src/client/world/client-world.ts'
import { arcticBlastRangeFrames113c } from '../src/client/world/state-ids-113c.ts'

function createBarbarianWorld(): { world: ClientWorld; caster: any } {
  const world = new ClientWorld()
  world.selfId = 1
  const caster = (world as any).ensureUnit('player', 1)
  caster.classId = 4 // Barbarian
  caster.charClass = 'bar'
  caster.x = 100
  caster.y = 100
  caster.dead = false
  world.self.charClass = 4
  world.self.x = 100
  world.self.y = 100
  return { world, caster }
}

function addCorpseMonster(world: ClientWorld, id: number, classId: number, x: number, y: number): any {
  const m = (world as any).ensureUnit('monster', id)
  m.classId = classId
  m.x = x
  m.y = y
  m.dead = true
  m.mode = 12
  ;(world as any)._monsters.set(id, m)
  return m
}

function createDruidWorld(): { world: ClientWorld; caster: any } {
  const world = new ClientWorld()
  world.selfId = 1
  const caster = (world as any).ensureUnit('player', 1)
  caster.classId = 5 // Druid
  caster.charClass = 'dru'
  caster.x = 100
  caster.y = 100
  caster.dead = false
  world.self.charClass = 5
  world.self.x = 100
  world.self.y = 100
  return { world, caster }
}

describe('B14-p1 Barbarian & Druid 1.13c Spell VFX Parity (#1138-#1143)', () => {
  describe('#1138 Grim Ward (#150): no fake monster 345, no corpseexplosion, staged start -> loop -> stop chain', () => {
    it('selects start missile by MonStats2 small/large flags and chains start -> loop -> stop without fake monster or corpseexplosion', () => {
      const { world: wSmall, caster: cSmall } = createBarbarianWorld()
      const fallenCorpse = addCorpseMonster(wSmall, 501, 19, 104, 100) // fallen1 (MonStats2 small=1)

      ;(wSmall as any).spawnMissilesForSkill(cSmall, 150, 104, 100, 1)

      // Must consume corpse with states 104 + 118
      expect(fallenCorpse.states.has(104)).toBe(true)
      expect(fallenCorpse.states.has(118)).toBe(true)

      // Must NOT spawn fake monster id 8600 / classId 345 (councilmember1)
      expect(wSmall.monsters.has(8600)).toBe(false)
      expect(Array.from(wSmall.monsters.values()).some((m) => m.classId === 345)).toBe(false)

      // 1.13c CltDo[41] (0x6FB77000): at cast frame spawns BOTH grimwardsmallstart (Range=5) AND corpseexplosion (#115, 0x6FB77197)
      const castMissiles = Array.from(wSmall.units.values()).filter((u) => u.unitType === 'missile')
      expect(castMissiles.map((m) => m.missileKey).sort()).toEqual(['corpseexplosion', 'grimwardsmallstart'])
      const wardStart = castMissiles.find((m) => m.missileKey === 'grimwardsmallstart')!
      expect(wardStart.maxTicks).toBe(5)

      // Step 5 ticks: grimwardsmallstart expires and chains via pCltHitFunc=29 (0x6FB66120) to grimwardsmall
      // with Skills.txt #150 calc1 = 1000 frames (40s) and preserved direction.
      for (let i = 0; i < 5; i++) {
        ;(wSmall as any).stepDiscreteSimulationTick(40)
      }
      const loopMissiles = Array.from(wSmall.units.values()).filter(
        (u) => u.unitType === 'missile' && u.missileKey !== 'corpseexplosion',
      )
      expect(loopMissiles.map((m) => m.missileKey)).toEqual(['grimwardsmall'])
      expect(loopMissiles[0]!.maxTicks).toBe(1000)

      // Step 1000 ticks: grimwardsmall expires and chains via pCltHitFunc=29 to grimwardsmallstop (Range=9).
      // corpseexplosion (#115, pCltDoFunc=11 0x6FB62DC0) persists on the ground layer (UNITFLAG_DEAD 0x10000).
      for (let i = 0; i < 1000; i++) {
        ;(wSmall as any).stepDiscreteSimulationTick(40)
      }
      const allAfterStop = Array.from(wSmall.units.values()).filter((u) => u.unitType === 'missile')
      const decal = allAfterStop.find((m) => m.missileKey === 'corpseexplosion')
      expect(decal).toBeDefined()
      expect(((decal!.flags ?? 0) & 0x10000) !== 0).toBe(true)
      const stopMissiles = allAfterStop.filter((m) => m.missileKey !== 'corpseexplosion')
      expect(stopMissiles.map((m) => m.missileKey)).toEqual(['grimwardsmallstop'])
      expect(stopMissiles[0]!.maxTicks).toBe(9)
    })

    it('spawns grimwardmediumstart (Range=8) + corpseexplosion on soft medium corpses, skips non-soft skeletons, and spawns grimwardlargestart for large corpses', () => {
      const { world: wSkel, caster: cSkel } = createBarbarianWorld()
      addCorpseMonster(wSkel, 501, 0, 104, 100) // skeleton1 (MonStats2 soft=0 -> 0x6FB77000 rejects)
      ;(wSkel as any).spawnMissilesForSkill(cSkel, 150, 104, 100, 1)
      expect(Array.from(wSkel.units.values()).filter((u) => u.unitType === 'missile')).toHaveLength(0)

      const { world: wMed, caster: cMed } = createBarbarianWorld()
      addCorpseMonster(wMed, 502, 5, 104, 100) // zombie1 (MonStats2 soft=1, neither small nor large)
      ;(wMed as any).spawnMissilesForSkill(cMed, 150, 104, 100, 1)

      const mStart = Array.from(wMed.units.values()).filter((u) => u.unitType === 'missile')
      expect(mStart.map((m) => m.missileKey).sort()).toEqual(['corpseexplosion', 'grimwardmediumstart'])
      expect(mStart.find((m) => m.missileKey === 'grimwardmediumstart')!.maxTicks).toBe(8)

      const { world: wLarge, caster: cLarge } = createBarbarianWorld()
      addCorpseMonster(wLarge, 503, 10, 104, 100) // bighead1 (MonStats2 soft=1, large=1)
      ;(wLarge as any).spawnMissilesForSkill(cLarge, 150, 104, 100, 1)

      const lStart = Array.from(wLarge.units.values()).filter((u) => u.unitType === 'missile')
      expect(lStart.map((m) => m.missileKey).sort()).toEqual(['corpseexplosion', 'grimwardlargestart'])
      expect(lStart.find((m) => m.missileKey === 'grimwardlargestart')!.maxTicks).toBe(8)
    })
  })

  describe('#1139 Find Potion (#131) & Find Item (#142): blood spray via 0x6FAFC500 on soft corpses, SOFT gate on #142', () => {
    it('sprays 5 blood particles and sets caster.flags |= 0x40 on soft corpse; #142 skips non-soft skeleton corpse', () => {
      const { world, caster } = createBarbarianWorld()
      const corpse1 = addCorpseMonster(world, 601, 19, 102, 100) // fallen1 (soft=1)

      ;(world as any).spawnMissilesForSkill(caster, 131, 102, 100, 1)
      expect((caster.flags & 0x40) !== 0).toBe(true)
      const blood1 = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(blood1).toHaveLength(5)
      expect(corpse1.dead).toBe(true)

      const { world: w2, caster: c2 } = createBarbarianWorld()
      addCorpseMonster(w2, 602, 0, 103, 100) // skeleton1 (soft=0)

      ;(w2 as any).spawnMissilesForSkill(c2, 142, 103, 100, 1)
      expect((c2.flags & 0x40) !== 0).toBe(false)
      expect(Array.from(w2.units.values()).filter((u) => u.unitType === 'missile')).toHaveLength(0)
    })
  })

  describe('#1140 Arctic Blast (#230): no 3-shot burst on cast, maxTicks = floor((35 + (slvl - 1) * 2) / 2)', () => {
    it('computes arcticBlastRangeFrames113c as floor((35 + (slvl - 1) * 2) / 2) per Skills.txt #230 Param1=35, Param2=2', () => {
      expect(arcticBlastRangeFrames113c(1)).toBe(17)
      expect(arcticBlastRangeFrames113c(2)).toBe(18)
      expect(arcticBlastRangeFrames113c(5)).toBe(21)
      expect(arcticBlastRangeFrames113c(20)).toBe(36)
    })

    it('emits 1 missile per tick during channeling with maxTicks = arcticBlastRangeFrames113c(slvl) and no 3-shot burst', () => {
      const { world, caster } = createDruidWorld()
      ;(world.self.skills as Map<number, number>).set(230, 5)
      caster.skillLevel = 5

      ;(world as any).applySkillCastToUnit(caster, 230, 110, 100, 5, true)
      expect(caster.overlays.some((o: any) => o.token === 'arctic_blast_cast')).toBe(true)

      // Before discrete tick: 0 missiles spawned (no 3-shot burst on cast start)
      const initialMissiles = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(initialMissiles).toHaveLength(0)

      // After 1 discrete tick: exactly 1 arcticblast1/2 missile with maxTicks = 21 (slvl 5)
      ;(world as any).stepDiscreteSimulationTick(40)
      const tick1Missiles = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(tick1Missiles).toHaveLength(1)
      expect(['arcticblast1', 'arcticblast2']).toContain(tick1Missiles[0]!.missileKey)
      expect(tick1Missiles[0]!.maxTicks).toBe(21)
    })
  })

  describe('#1141 Firestorm (#225): firestormmaker maxTicks=40, CltParam1=4 sub-missile cadence (firestorm, firesmall, firemedium)', () => {
    it('spawns 3 firestormmaker missiles with maxTicks=40 and emits firestorm/firesmall/firemedium every 4 ticks', () => {
      const { world, caster } = createDruidWorld()
      ;(world as any).spawnMissilesForSkill(caster, 225, 110, 100, 1)

      const makers = Array.from(world.units.values()).filter(
        (u) => u.unitType === 'missile' && u.missileKey === 'firestormmaker',
      )
      expect(makers).toHaveLength(3)
      for (const m of makers) {
        expect(m.maxTicks).toBe(40)
      }

      // 1.13c CltDo[6] (0x6FB692B0): gates on new sub-tile (#10203), picks ONE of CltSubMissile1..3 via RAND(3),
      // forces maxTicks = sub1.Range (15 for firestorm), and suppresses light (noLight=true) unless RAND(CltParam1=4)===0.
      const seenKeys = new Set<string>()
      let sawSubTickCount = 0
      for (let t = 0; t < 12; t++) {
        ;(world as any).stepDiscreteSimulationTick(40)
        const cur = Array.from(world.units.values()).filter(
          (u) =>
            u.unitType === 'missile' &&
            (u.missileKey === 'firestorm' ||
              u.missileKey === 'firesmall' ||
              u.missileKey === 'firemedium'),
        )
        for (const p of cur) {
          seenKeys.add(p.missileKey!)
          expect(p.maxTicks).toBe(15)
        }
        sawSubTickCount = Math.max(sawSubTickCount, cur.length)
      }
      expect(sawSubTickCount).toBeGreaterThanOrEqual(6)
      expect(seenKeys.size).toBeGreaterThanOrEqual(2)
    })
  })

  describe('#1142 Molten Boulder (#229): emerge (Range=5) -> boulder (Range=100, CltDo47 trail) -> explode/flyingrocks/firepath on impact', () => {
    it('spawns only moltenboulderemerge at cast, chains to moltenboulder at tick 5, trails firewall/firesmall/firemedium, and bursts into CltHitSubMissile1..3', () => {
      const { world, caster } = createDruidWorld()
      ;(world as any).spawnMissilesForSkill(caster, 229, 115, 100, 1)

      // At cast: ONLY moltenboulderemerge (Range=5), NO moltenboulder yet
      const castMissiles = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(castMissiles.map((m) => m.missileKey)).toEqual(['moltenboulderemerge'])
      expect(castMissiles[0]!.maxTicks).toBe(5)

      // Step 5 ticks: moltenboulderemerge expires and chains to moltenboulder (Range=100)
      for (let i = 0; i < 5; i++) {
        ;(world as any).stepDiscreteSimulationTick(40)
      }
      const afterEmerge = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(afterEmerge.map((m) => m.missileKey)).toEqual(['moltenboulder'])
      const boulder = afterEmerge[0]!
      expect(boulder.maxTicks).toBe(100)
      expect(boulder.explosionMissile ?? '').toBe('')

      // 1.13c CltDo[47] (0x6FB6B470 -> CltDo[6] 0x6FB692B0): on each new sub-tile, picks ONE of
      // firewall/firesmall/firemedium with Range forced to sub1.Range (90) and 3/4 noLight.
      for (let i = 0; i < 20; i++) {
        ;(world as any).stepDiscreteSimulationTick(40)
      }
      const trailMissiles = Array.from(world.units.values()).filter(
        (u) =>
          u.unitType === 'missile' &&
          (u.missileKey === 'firewall' ||
            u.missileKey === 'firesmall' ||
            u.missileKey === 'firemedium'),
      )
      expect(trailMissiles.length).toBeGreaterThanOrEqual(2)
      for (const m of trailMissiles) {
        expect(m.maxTicks).toBe(90)
      }

      // Step remaining 80 ticks until moltenboulder expires: pCltHitFunc=52 (0x6FB6A8F0 -> 0x6FB65B70) spawns
      // moltenboulderexplode (13), lobbed moltenboulder-flyingrocks (flags=0x524, vel=15, dist>3), and 18x moltenboulderfirepath (37).
      for (let i = 0; i < 80; i++) {
        ;(world as any).stepDiscreteSimulationTick(40)
      }
      const postImpact = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(postImpact.some((m) => m.missileKey === 'moltenboulderexplode' && m.maxTicks === 13)).toBe(true)
      const flyingRocks = postImpact.filter((m) => m.missileKey === 'moltenboulder-flyingrocks')
      expect(flyingRocks.length).toBeGreaterThan(0)
      expect(flyingRocks.length).toBeLessThanOrEqual(10)
      for (const r of flyingRocks) {
        expect(r.traj3d).toBeDefined()
        expect(r.dwVelocity).toBe(Math.trunc(((15 << 8) * 75) / 100))
      }
      expect(
        postImpact.filter((m) => m.missileKey === 'moltenboulderfirepath' && m.maxTicks === 37),
      ).toHaveLength(18)
      expect(postImpact.some((m) => m.missileKey === 'fireexplosion')).toBe(false)
      expect(postImpact.some((m) => m.missileKey === 'moltenboulderemerge')).toBe(false)
    })
  })

  describe('#1143 Twister (#240) & Tornado (#245): use Missiles.txt Range=50 and Range=75', () => {
    it('spawns twister with maxTicks=50 and tornado with maxTicks=75', () => {
      const { world, caster } = createDruidWorld()
      ;(world as any).spawnMissilesForSkill(caster, 240, 110, 100, 1)
      const twisters = Array.from(world.units.values()).filter(
        (u) => u.unitType === 'missile' && u.missileKey === 'twister',
      )
      expect(twisters).toHaveLength(3)
      for (const tw of twisters) {
        expect(tw.maxTicks).toBe(50)
      }

      ;(world as any).spawnMissilesForSkill(caster, 245, 110, 100, 1)
      const tornados = Array.from(world.units.values()).filter(
        (u) => u.unitType === 'missile' && u.missileKey === 'tornado',
      )
      expect(tornados).toHaveLength(1)
      expect(tornados[0]!.maxTicks).toBe(75)
    })
  })
})
