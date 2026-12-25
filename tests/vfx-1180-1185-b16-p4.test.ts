/**
 * Diablo II v1.13c Spell VFX Parity — Work Unit B16-p4 (Monster Skills #1180–#1185)
 *
 * Ground Truth References:
 * - 1.13c MPQ `Skills.txt`, `Missiles.txt`, `Overlay.txt`
 * - `D2Client.dll` `SkillCltDoFunc[63]` (`0x6FB08A70`, `#214 RegurgitatorEat`)
 * - `D2Game.dll` `SkillSrvDoFunc[94]` (`0x6FC29AF0`, `#179 ZakarumHeal`), `Skills.txt` `tgtoverlay=receiving`
 * - `D2Client.dll` `SkillCltDoFunc[94]` (`0x6FB08990`, `#335 DoomKnightMissile`)
 * - `D2Client.dll` `SkillCltDoFunc[76]` (`0x6FB74CE0`) & `D2Game.dll` `SkillSrvDoFunc[136]` (`0x6FC2C400`, `#308 DeathMaul`)
 * - `D2Client.dll` `SkillCltStFunc[52]` (`0x6FB74370`) & `SkillCltDoFunc[77]` (`0x6FB75BA0`, `#311 mon inferno sentry`)
 * - `D2Client.dll` `SkillCltStFunc[50]` (`0x6FB74A20`) & `SkillCltDoFunc[78]` (`0x6FB74B00`, `#312 mon death sentry`)
 */

import { describe, expect, it } from 'vitest'
import { MISSILE_METAS } from '../src/client/render/missiles-meta.ts'
import { ClientUnit } from '../src/client/world/client-unit.ts'
import { ClientWorld } from '../src/client/world/client-world.ts'
import { getSkillTgtOverlay113c } from '../src/client/world/world-skill-state-tables.ts'
import { getMissileTxtData, getOverlayTxtData } from '../src/common/skills/missiles-data.ts'

function createMonsterCaster(world: ClientWorld, classId = 310, id = 900, x = 100, y = 100): ClientUnit {
  const m = new ClientUnit({
    unitType: 'monster',
    id,
    classId,
    x,
    y,
    mode: 1,
    direction: 0,
  })
  ;(world as any)._units.set(m.key, m)
  ;(world as any)._monsters.set(m.id, m)
  return m
}

function getActiveMissiles(world: ClientWorld): ClientUnit[] {
  const out: ClientUnit[] = []
  for (const u of (world as any)._units.values() as Iterable<ClientUnit>) {
    if (u.unitType === 'missile') out.push(u)
  }
  return out
}

describe('B16-p4 Monster Skill VFX Parity (#1180–#1185)', () => {
  describe('#1180 (B16-19): #214 RegurgitatorEat (CltDo63)', () => {
    it('spawns exact 1 corpseexplosion (#115) + 5 bigblood1 (#20) around caster without locally mutating corpse state 104', () => {
      const world = new ClientWorld()
      const regurgitator = createMonsterCaster(world, 304, 901, 100, 100)
      const corpse = createMonsterCaster(world, 1, 902, 103, 101)
      corpse.dead = true
      corpse.mode = 12
      corpse.lifePct = 0

      // 1.13c CltDo[63] (0x6FB07990): does NOT mutate corpse state 104; spawns exact 1 corpseexplosion within [-2,1]
      // and exact 5 bigblood1 within [-4,3] around the CASTER (100, 100).
      ;(world as any).spawnMissilesForSkill(regurgitator, 214, 103, 101, 1)

      expect(corpse.states.has(104)).toBe(false)
      const missiles = getActiveMissiles(world)
      const ce = missiles.filter((m) => m.missileKey === 'corpseexplosion')
      const blood = missiles.filter((m) => m.missileKey === 'bigblood1')
      expect(ce).toHaveLength(1)
      expect(blood).toHaveLength(5)
      for (const c of ce) {
        expect(c.x).toBeGreaterThanOrEqual(98)
        expect(c.x).toBeLessThanOrEqual(101)
        expect(c.y).toBeGreaterThanOrEqual(98)
        expect(c.y).toBeLessThanOrEqual(101)
        expect(c.sourceSkillId).toBe(214)
      }
      for (const b of blood) {
        expect(b.x).toBeGreaterThanOrEqual(96)
        expect(b.x).toBeLessThanOrEqual(103)
        expect(b.y).toBeGreaterThanOrEqual(96)
        expect(b.y).toBeLessThanOrEqual(103)
        expect(b.maxTicks).toBe(128)
        expect(b.sourceSkillId).toBe(214)
      }
    })
  })

  describe('#1181 (B16-20): #179 ZakarumHeal tgtoverlay=receiving', () => {
    it('attaches castoverlay=healing on caster and tgtoverlay=receiving on target unit with 0 missiles', () => {
      const world = new ClientWorld()
      const priest = createMonsterCaster(world, 252, 910, 100, 100)
      const zealot = createMonsterCaster(world, 247, 911, 104, 100)

      expect(getSkillTgtOverlay113c(179)).toBe('receiving')
      expect(getOverlayTxtData('receiving').id).toBe(27)

      // S2C 0x4C populates caster.targetUnit before calling applySkillCastToUnit (D2Client 0x6FB55F70).
      priest.targetUnit = { unitType: 1, id: zealot.id }
      ;(world as any).applySkillCastToUnit(priest, 179, 104, 100, 2, true, 1000)

      expect(priest.overlays.some((o) => o.token === 'healing')).toBe(true)
      expect(zealot.overlays.some((o) => o.token === 'receiving')).toBe(true)
      expect(getActiveMissiles(world)).toHaveLength(0)
    })

    it('also attaches tgtoverlay=receiving when spawnMissilesForSkill(179) is called directly', () => {
      const world = new ClientWorld()
      const priest = createMonsterCaster(world, 252, 912, 100, 100)
      const zealot = createMonsterCaster(world, 247, 913, 102, 102)

      priest.targetUnit = { unitType: 1, id: zealot.id }
      ;(world as any).spawnMissilesForSkill(priest, 179, 102, 102, 1)

      expect(zealot.overlays.some((o) => o.token === 'receiving')).toBe(true)
    })
  })

  describe('#1182 (B16-21): #335 DoomKnightMissile (CltDo94)', () => {
    it('spawns undeadmissile1..4 for compVariants[10] = 0..3, defaults missing S3 to 0 (0x6FB089F7), and ignores OOB without throwing', () => {
      for (const element of [0, 1, 2, 3] as const) {
        const world = new ClientWorld()
        const knight = createMonsterCaster(world, 312, 920 + element, 100, 100)
        knight.compVariants = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, element]

        ;(world as any).spawnMissilesForSkill(knight, 335, 110, 100, 3)

        const missiles = getActiveMissiles(world)
        expect(missiles).toHaveLength(1)
        expect(missiles[0]!.missileKey).toBe(`undeadmissile${element + 1}`)
        expect(missiles[0]!.sourceSkillId).toBe(335)
      }

      // D2Client.dll 0x6FB089E2..0x6FB089F7 (`xor cl, cl`): missing S3 defaults to variant 0 (undeadmissile1).
      const worldMissing = new ClientWorld()
      const knightNoS3 = createMonsterCaster(worldMissing, 312, 929, 100, 100)
      expect(() => {
        ;(worldMissing as any).spawnMissilesForSkill(knightNoS3, 335, 110, 100, 1)
      }).not.toThrow()
      expect(getActiveMissiles(worldMissing).map((m) => m.missileKey)).toEqual(['undeadmissile1'])

      // D2Client.dll 0x6FB089FE..0x6FB08A66: out-of-range variant cleanly spawns 0 missiles.
      const worldOob = new ClientWorld()
      const knightOob = createMonsterCaster(worldOob, 312, 930, 100, 100)
      knightOob.compVariants = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4]
      expect(() => {
        ;(worldOob as any).spawnMissilesForSkill(knightOob, 335, 110, 100, 1)
      }).not.toThrow()
      expect(getActiveMissiles(worldOob)).toHaveLength(0)
    })
  })

  describe('#1183 (B16-22): #308 DeathMaul (CltDo76 / SrvDo136)', () => {
    it('spawns death mauler (#502) and death mauler trail (#503) chain with distance-scaled frames and trail fade (#504) on expiry', () => {
      const worldNear = new ClientWorld()
      const maulerNear = createMonsterCaster(worldNear, 444, 930, 100, 100)
      ;(worldNear as any).spawnMissilesForSkill(maulerNear, 308, 108, 100, 2)

      const nearMissiles = getActiveMissiles(worldNear)
      const nearHead = nearMissiles.find((m) => m.missileKey === 'death mauler')
      const nearTrails = nearMissiles.filter((m) => m.missileKey === 'death mauler trail')
      expect(nearHead).toBeDefined()
      expect(nearTrails.length).toBeGreaterThanOrEqual(1)

      const worldFar = new ClientWorld()
      const maulerFar = createMonsterCaster(worldFar, 444, 931, 100, 100)
      ;(worldFar as any).spawnMissilesForSkill(maulerFar, 308, 124, 100, 2)

      const farMissiles = getActiveMissiles(worldFar)
      const farHead = farMissiles.find((m) => m.missileKey === 'death mauler')
      const farTrails = farMissiles.filter((m) => m.missileKey === 'death mauler trail')
      expect(farHead).toBeDefined()
      expect(farTrails.length).toBeGreaterThan(nearTrails.length)
      expect(farHead!.maxTicks!).toBeGreaterThan(nearHead!.maxTicks!)

      // Advance simulation ticks until a trail segment expires and spawns 'death mauler trail fade' (#504)
      let sawTrailFade = false
      for (let t = 0; t < 80; t++) {
        ;(worldNear as any).stepDiscreteSimulationTick()
        if (getActiveMissiles(worldNear).some((m) => m.missileKey === 'death mauler trail fade')) {
          sawTrailFade = true
          break
        }
      }
      expect(sawTrailFade).toBe(true)
    })
  })

  describe('#1184 (B16-23): #311 mon inferno sentry (CltSt52 / CltDo77)', () => {
    it('spawns 1 flame per tick (inferno sentry 1 or 2) with Range=20+wofBlvl, Z=-37, and valid MISSILE_METAS', () => {
      const world = new ClientWorld()
      const sentry = createMonsterCaster(world, 415, 940, 100, 100)
      // 1.13c Skill_GetBaseSkillLevel(owner, 262) reads baseSkillLevels (NOT stat 262).
      sentry.baseSkillLevels = new Map([[262, 5]]) // Wake of Fire blvl = 5

      ;(world as any).spawnMissilesForSkill(sentry, 311, 112, 100, 4)

      const missiles = getActiveMissiles(world)
      expect(missiles).toHaveLength(1)
      const m = missiles[0]!
      expect(['inferno sentry 1', 'inferno sentry 2']).toContain(m.missileKey)
      expect(m.maxTicks).toBe(25) // 20 + 5
      expect(m.altitude).toBe(-37) // 0x6FB786D8: CltDo[77] posZ = -37
      expect(m.pierce).toBe(true)
      expect(m.sourceSkillId).toBe(311)
      expect(MISSILE_METAS[m.missileKey!]).toBeDefined()
    })
  })

  describe('#1185 (B16-24): #312 mon death sentry (CltSt50 / CltDo78)', () => {
    it('blocks death_sentry castoverlay on NOOVLY deathsentry (416) per 0x6FB1B379, attaches once on non-NOOVLY cast start, locks target via CltSt50, spawns corpseexplosion (#115) + deathsentryexplode (#519), and leaves state 104 server-driven', () => {
      const world = new ClientWorld()
      const sentry = createMonsterCaster(world, 416, 950, 100, 100)
      const corpse = createMonsterCaster(world, 5, 951, 106, 104)
      corpse.dead = true
      corpse.mode = 12
      corpse.lifePct = 0
      // 1.13c CltSt[50] (0x6FB74A20) locks targetUnit (x, y) into Param1/Param2; CltDo[78] (0x6FB74B00) reads them
      // and does not scan, re-attach death_sentry, or mutate server-driven STATE_CORPSE_NODRAW (104).
      sentry.targetUnit = { unitType: 'monster', id: corpse.id }
      ;(world as any).applySkillCastToUnit(sentry, 312, 106, 104, 3, true, 1000)
      if (!sentry.castState?.missileSpawned) {
        ;(world as any).spawnMissilesForSkill(sentry, 312, 106, 104, 3)
      }

      // 1.13c D2Client 0x6FB521E1 -> 0x6FB1B379..0x6FB1B38D + MonStats2.txt (`deathsentry` noOvly=1):
      // AttachOverlay unconditionally rejects ALL overlays on monsters with MonStats2.NOOVLY.
      expect(sentry.overlays.some((o) => o.token === 'death_sentry')).toBe(false)
      expect(corpse.states.has(104)).toBe(false)
      const missiles = getActiveMissiles(world)
      expect(missiles.map((m) => m.missileKey).sort()).toEqual(['corpseexplosion', 'deathsentryexplode'])
      for (const m of missiles) {
        expect(m.x).toBe(106)
        expect(m.y).toBe(104)
        expect(m.sourceSkillId).toBe(312)
      }

      // Non-NOOVLY caster (classId=5 zombie) casting #312 DOES receive the death_sentry castoverlay once on start (not duplicated on Do).
      const nonNoOvlyCaster = createMonsterCaster(world, 5, 952, 112, 112)
      nonNoOvlyCaster.targetUnit = { unitType: 'monster', id: corpse.id }
      ;(world as any).applySkillCastToUnit(nonNoOvlyCaster, 312, 106, 104, 3, true, 1000)
      if (!nonNoOvlyCaster.castState?.missileSpawned) {
        ;(world as any).spawnMissilesForSkill(nonNoOvlyCaster, 312, 106, 104, 3)
      }
      expect(nonNoOvlyCaster.overlays.filter((o) => o.token === 'death_sentry')).toHaveLength(1)
    })

    it('all B16-p4 missile keys have matching MISSILE_METAS entries matching Missiles.txt CelFile', () => {
      const keys = [
        'corpseexplosion',
        'bigblood1',
        'undeadmissile1',
        'undeadmissile2',
        'undeadmissile3',
        'undeadmissile4',
        'death mauler',
        'death mauler trail',
        'death mauler trail fade',
        'inferno sentry 1',
        'inferno sentry 2',
        'deathsentryexplode',
      ]
      for (const k of keys) {
        const txt = getMissileTxtData(k)
        const meta = MISSILE_METAS[k]
        expect(meta, `MISSILE_METAS["${k}"]`).toBeDefined()
        expect(meta!.celFile.toLowerCase().replace(/\\/g, '/')).toBe(
          txt.celFile.toLowerCase().replace(/\\/g, '/'),
        )
      }
    })
  })
})
