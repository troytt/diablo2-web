import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../src/client/world/client-world.ts'
import {
  FREEZINGARROWEXP2_META,
  MISSILE_METAS,
} from '../src/client/render/missiles-meta.ts'
import { CANONICAL_113C_MISSILES } from '../src/common/skills/missiles-data.ts'

describe('B10-p2 Spell VFX Parity (#1112, #1113, #1114, #1115, #1116)', () => {
  describe('#1112 (B10-7): CltHitFunc 14 — freezingarrow / glacialspike / monglacialspike', () => {
    it('removes invented glacialspikeejecta row and keeps canonical freezingarrowexp2 (#89, CelFile=FreezeExplodeEjecta)', () => {
      expect(CANONICAL_113C_MISSILES.glacialspikeejecta).toBeUndefined()
      expect(CANONICAL_113C_MISSILES.freezingarrowexp2).toBeDefined()
      expect(CANONICAL_113C_MISSILES.freezingarrowexp2?.id).toBe(89)
      expect(CANONICAL_113C_MISSILES.freezingarrowexp2?.celFile).toBe('FreezeExplodeEjecta')
      expect(MISSILE_METAS.glacialspikeejecta).toBeUndefined()
      expect(MISSILE_METAS.freezingarrowexp2).toBe(FREEZINGARROWEXP2_META)

      for (const key of ['freezingarrow', 'glacialspike', 'monglacialspike'] as const) {
        const row = CANONICAL_113C_MISSILES[key]!
        expect(row.pCltHitFunc).toBe(14)
        expect(row.explosionMissile).toBe('')
        expect(row.cltHitSubMissile1).toBe('freezingarrowexp1')
        expect(row.cltHitSubMissile2).toBe('freezingarrowexp2')
      }
    })

    it('CltHit14 spawns 1 freezingarrowexp1 at center and 3..4 freezingarrowexp2 at 8-dir offset groups', () => {
      const world = new ClientWorld()
      world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
      const countsSeen = new Set<number>()

      for (let i = 0; i < 24; i++) {
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
        const gs = (w as any).spawnMissileByKey('glacialspike', 100, 100, 105, 100, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 55,
          skillLevel: 10,
        })
        // Perturb seed across iterations so all 3 direction groups (4, 4, 3) are exercised
        gs.seed.lo = (gs.seed.lo + i * 0x9e3779b9) >>> 0
        ;(w as any).triggerMissileImpact(gs, 105, 100, false)

        const all = Array.from(w.units.values()).filter((u) => u.unitType === 'missile')
        const exp1 = all.filter((u) => u.missileKey === 'freezingarrowexp1')
        const exp2 = all.filter((u) => u.missileKey === 'freezingarrowexp2')
        expect(exp1.length).toBe(1)
        expect(exp1[0]!.x).toBe(105)
        expect(exp1[0]!.y).toBe(100)
        expect(exp2.length === 3 || exp2.length === 4).toBe(true)
        countsSeen.add(exp2.length)
        // 1.13c D2Client.dll 0x6FB60870 (`0x6FB609C8..0x6FB609F6`): spawns freezingarrowexp2 at exact
        // impact origin `(hitX, hitY)` and aims it toward `(hitX + offX[dir], hitY + offY[dir])` via
        // the `0x6FB83D0C`/`0x6FB83CEC` 8-dir vector table.
        for (const sub of exp2) {
          expect(sub.x).toBe(105)
          expect(sub.y).toBe(100)
          const dx = (sub.targetX ?? sub.x) - 105
          const dy = (sub.targetY ?? sub.y) - 100
          expect([-1, 0, 1]).toContain(dx)
          expect([-1, 0, 1]).toContain(dy)
          expect(dx !== 0 || dy !== 0).toBe(true)
        }
      }

      expect(countsSeen.has(3)).toBe(true)
      expect(countsSeen.has(4)).toBe(true)
    })
  })

  describe('#1113 (B10-8): CltHitFunc 19 & CltDoFunc 13 — Blizzard shards and explosions', () => {
    it('defines blizzard1..4 with empty ExplosionMissile, pCltHitFunc=19, and CltHitSubMissile1..2 = blizzardexplode1..3', () => {
      const center = CANONICAL_113C_MISSILES.blizzardcenter!
      expect(center.pCltDoFunc).toBe(13)
      expect(center.cltSubMissile1).toBe('blizzard1')
      expect(center.cltSubMissile2).toBe('blizzard4')

      for (const key of ['blizzard1', 'blizzard2', 'blizzard3', 'blizzard4'] as const) {
        const row = CANONICAL_113C_MISSILES[key]!
        expect(row.explosionMissile).toBe('')
        expect(row.pCltHitFunc).toBe(19)
        expect(row.cltHitSubMissile1).toBe('blizzardexplode1')
        expect(row.cltHitSubMissile2).toBe('blizzardexplode3')
      }
    })

    it('casting #59 Blizzard spawns only blizzardcenter (no extra cast-time blizzard1) and CltHit19 randomly picks blizzardexplode1..3 without icebreaksmall', () => {
      const world = new ClientWorld()
      world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
      const caster = world.getUnit('player', 1)!
      ;(world as any).spawnMissilesForSkill(caster, 59, 108, 104, 10)

      const initialMissiles = Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
      expect(initialMissiles.map((m) => m.missileKey)).toEqual(['blizzardcenter'])

      const seenExplodes = new Set<string>()
      for (let i = 0; i < 30; i++) {
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
        const shard = (w as any).spawnMissileByKey('blizzard1', 108, 104, 108, 104, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 59,
          skillLevel: 10,
          maxTicks: 1,
        })
        shard.alwaysExplode = true
        shard.seed.lo = (shard.seed.lo + i * 0x85ebca6b) >>> 0
        ;(w as any).stepMissileUnit(shard)

        const remaining = Array.from(w.units.values()).filter((u) => u.unitType === 'missile')
        expect(remaining.some((u) => u.missileKey === 'icebreaksmall')).toBe(false)
        const explodes = remaining.filter((u) => u.missileKey?.startsWith('blizzardexplode'))
        expect(explodes.length).toBe(1)
        seenExplodes.add(explodes[0]!.missileKey!)
      }

      expect(seenExplodes).toEqual(
        new Set(['blizzardexplode1', 'blizzardexplode2', 'blizzardexplode3']),
      )
    })
  })

  describe('#1114 (B10-9): CltHitFunc 10 (ProgOverlay) table-driven & no fake lightninghit explosions', () => {
    it('attaches lightning for Nova/ChainLightning/LightningJavelin without spawning fake lightninghit explosion, attaches ice_explode for Frost Nova, and attaches nothing for empty ProgOverlay rows', () => {
      for (const [key, expectedOverlay] of [
        ['nova', 'lightning'],
        ['chainlightning', 'lightning'],
        ['lightningjavelin', 'lightning'],
        ['frostnova', 'ice_explode'],
        ['mephfrostnova', 'ice_explode'],
        ['diablight', 'diablolightning'],
        ['warcry', 'doubledamage1'],
        ['lightningbolt', ''],
        ['furylightning', ''],
        ['chargedstrikebolt', ''],
        ['andyfallingdebris1', ''],
      ] as const) {
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
        w.apply({
          type: 'UnitAssign',
          unit: { unitType: 1, id: 201, classId: 1, x: 104, y: 100, lifePct: 128, mode: 1 },
        })
        const mon = w.getUnit('monster', 201)!
        const m = (w as any).spawnMissileByKey(key, 100, 100, 104, 100, {
          ownerType: 'player',
          ownerId: 1,
        })
        ;(w as any).triggerMissileImpact(m, 104, 100, false, mon)

        if (expectedOverlay) {
          expect(mon.overlays.some((o) => o.token === expectedOverlay)).toBe(true)
        } else {
          expect(mon.overlays.length).toBe(0)
        }

        // Verify no fake lightninghit explosion is spawned on impact
        const hitSpawns = Array.from(w.units.values()).filter(
          (u) => u.unitType === 'missile' && u.missileKey === 'lightninghit',
        )
        expect(hitSpawns.length).toBe(0)
      }
    })
  })

  describe('#1115 (B10-10): CltHitFunc 9 — Holy Bolt (#55) & Fist of the Heavens Bolt (#234)', () => {
    it('defines holybolt and fistoftheheavensbolt with pCltHitFunc=9, cHitPar1=1, cHitPar2=1, CltHitSubMissile1="teethexplode", CollideFriend=1', () => {
      expect(CANONICAL_113C_MISSILES.holybolt?.explosionMissile).toBe('')
      expect(CANONICAL_113C_MISSILES.holybolt?.progOverlay).toBe('healing')
      for (const key of ['holybolt', 'fistoftheheavensbolt'] as const) {
        const row = CANONICAL_113C_MISSILES[key]!
        expect(row.pCltHitFunc).toBe(9)
        expect(row.cHitPar1).toBe(1)
        expect(row.cHitPar2).toBe(1)
        expect(row.cltHitSubMissile1).toBe('teethexplode')
        expect(Boolean(row.collideFriend)).toBe(true)
      }
    })

    it('passes through non-undead monsters, explodes with teethexplode on undead monsters, heals friendly units with healing overlay, and respects ClientCol/ExplosionMissile per 1.13c', () => {
      // 1) holybolt (#55): Missiles.txt ClientCol=1, CollideFriend=1, ExplosionMissile='', pCltHitFunc=9 (0x6FB66990).
      {
        const boltKey = 'holybolt'
        // Non-undead in front (x=101), undead behind (x=103.5)
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 3, name: 'Pal', x: 100, y: 100 })
        w.apply({
          type: 'UnitAssign',
          unit: { unitType: 1, id: 301, classId: 15, x: 101, y: 100, lifePct: 128, mode: 1 },
        })
        ;(w.getUnit('monster', 301) as any).isUndead = false
        w.apply({
          type: 'UnitAssign',
          unit: { unitType: 1, id: 302, classId: 0, x: 103.5, y: 100, lifePct: 128, mode: 1 },
        })
        ;(w.getUnit('monster', 302) as any).isUndead = true

        const hb = (w as any).spawnMissileByKey(boltKey, 100, 100, 110, 100, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 101,
          skillLevel: 5,
        })

        // First step crosses non-undead monster 301 at x=101 without detonating (CltHit[9] returns 0)
        ;(w as any).stepMissileUnit(hb)
        expect(w.units.has(hb.key)).toBe(true)
        expect(
          Array.from(w.units.values()).some(
            (u) => u.unitType === 'missile' && u.missileKey === 'teethexplode',
          ),
        ).toBe(false)

        // Subsequent steps reach undead skeleton 302 and detonate with teethexplode (#204)
        for (let t = 0; t < 15 && w.units.has(hb.key); t++) {
          ;(w as any).stepMissileUnit(hb)
        }
        expect(w.units.has(hb.key)).toBe(false)
        const teethExp = Array.from(w.units.values()).filter(
          (u) => u.unitType === 'missile' && u.missileKey === 'teethexplode',
        )
        expect(teethExp.length).toBe(1)
        expect(teethExp[0]!.classId).toBe(204)

        // Friendly player/ally hit attaches 'healing' overlay and removes holybolt without teethexplode.
        const wFriend = new ClientWorld()
        wFriend.apply({ type: 'PlayerAssign', unitId: 1, charClass: 3, name: 'Pal', x: 100, y: 100 })
        wFriend.apply({ type: 'PlayerAssign', unitId: 2, charClass: 0, name: 'Ally', x: 103, y: 100 })
        const ally = wFriend.getUnit('player', 2)!
        const hbFriend = (wFriend as any).spawnMissileByKey(boltKey, 100, 100, 110, 100, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 101,
          skillLevel: 5,
        })
        for (let t = 0; t < 10 && wFriend.units.has(hbFriend.key); t++) {
          ;(wFriend as any).stepMissileUnit(hbFriend)
        }
        expect(wFriend.units.has(hbFriend.key)).toBe(false)
        expect(ally.overlays.some((o) => o.token === 'healing')).toBe(true)
        expect(
          Array.from(wFriend.units.values()).some(
            (u) => u.unitType === 'missile' && u.missileKey === 'teethexplode',
          ),
        ).toBe(false)

        // Wall hit on holybolt (ExplosionMissile='') spawns no teethexplode and attaches no overlay
        const wWall = new ClientWorld()
        wWall.apply({ type: 'PlayerAssign', unitId: 1, charClass: 3, name: 'Pal', x: 100, y: 100 })
        const wallBolt = (wWall as any).spawnMissileByKey(boltKey, 100, 100, 105, 100, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 101,
          skillLevel: 5,
        })
        ;(wWall as any).triggerMissileImpact(wallBolt, 105, 100, true)
        expect(
          Array.from(wWall.units.values()).some(
            (u) => u.unitType === 'missile' && u.missileKey === 'teethexplode',
          ),
        ).toBe(false)
      }

      // 2) fistoftheheavensbolt (#234): Missiles.txt ClientCol=0 (D2Client.dll 0x6FB6199C skips client unit
      // collision), pCltHitFunc=9 (0x6FB66990 returns 0 on non-undead, 1 on undead/wall), ExplosionMissile='teethexplode'.
      {
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 3, name: 'Pal', x: 100, y: 100 })
        w.apply({
          type: 'UnitAssign',
          unit: { unitType: 1, id: 301, classId: 15, x: 101, y: 100, lifePct: 128, mode: 1 },
        })
        const nonUndead = w.getUnit('monster', 301)!
        ;(nonUndead as any).isUndead = false
        w.apply({
          type: 'UnitAssign',
          unit: { unitType: 1, id: 302, classId: 0, x: 103.5, y: 100, lifePct: 128, mode: 1 },
        })
        const undead = w.getUnit('monster', 302)!
        ;(undead as any).isUndead = true

        const fohBolt = (w as any).spawnMissileByKey('fistoftheheavensbolt', 100, 100, 110, 100, {
          ownerType: 'player',
          ownerId: 1,
          sourceSkillId: 121,
          skillLevel: 5,
        })
        // ClientCol=0 -> client step passes through monsters without client-predicted deletion (0x6FB6199C)
        for (let t = 0; t < 15; t++) {
          ;(w as any).stepMissileUnit(fohBolt)
        }
        expect(w.units.has(fohBolt.key)).toBe(true)
        // Direct CltHit[9] dispatch: non-undead returns false (no explosion); undead/wall returns true with teethexplode (#204)
        expect((w as any).triggerMissileImpact(fohBolt, 101, 100, false, nonUndead)).toBe(false)
        expect((w as any).triggerMissileImpact(fohBolt, 103.5, 100, false, undead)).toBe(true)
        expect(
          Array.from(w.units.values()).some(
            (u) => u.unitType === 'missile' && u.missileKey === 'teethexplode' && u.classId === 204,
          ),
        ).toBe(true)
      }
    })
  })

  describe('#1116 (B10-11): Universal Missiles.txt ProgOverlay & CltDoFunc 51 (recycler delay)', () => {
    it('defines ProgOverlay across all 1.13c Missiles.txt rows and attaches on impact or CltDo51 countdown', () => {
      expect(CANONICAL_113C_MISSILES.firehead?.progOverlay).toBe('vampiresteal')
      expect(CANONICAL_113C_MISSILES['healing vortex']?.progOverlay).toBe('healing')
      expect(CANONICAL_113C_MISSILES['erruption crack 1']?.progOverlay).toBe('fire_hit')
      expect(CANONICAL_113C_MISSILES['erruption crack 2']?.progOverlay).toBe('fire_hit')
      expect(CANONICAL_113C_MISSILES['recycler delay']?.progOverlay).toBe('steallife')
      expect(CANONICAL_113C_MISSILES['vine recycler delay']?.progOverlay).toBe('stealmana')

      // 1.13c CltHit[32] (0x6FB6C0B0, firehead #277): attaches hardcoded overlay 0x97 (151 = 'steallife')
      // to hitUnit (`0x6FB6C154..0x6FB6C15A`), and ProgOverlay ('vampiresteal' #168) to owner (`0x6FB6C170..0x6FB6C189`).
      const wFirehead = new ClientWorld()
      wFirehead.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sor', x: 100, y: 100 })
      wFirehead.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 99, classId: 131, x: 105, y: 100, mode: 1, lifePct: 128 },
      })
      const player = wFirehead.getUnit('player', 1)!
      const vampOwner = wFirehead.getUnit('monster', 99)!
      const fh = (wFirehead as any).spawnMissileByKey('firehead', 105, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: 99,
      })
      ;(wFirehead as any).triggerMissileImpact(fh, 100, 100, false, player)
      expect(player.overlays.some((o) => o.token === 'steallife')).toBe(true)
      expect(player.overlays.some((o) => o.token === 'vampiresteal')).toBe(false)
      expect(vampOwner.overlays.some((o) => o.token === 'vampiresteal')).toBe(true)

      // CltDo51 (0x6FB673E0): recycler delay (#498: P1=10, P2=23, P3=3, P4=1, ProgSound=2458) &
      // vine recycler delay (#540: P1=20, P2=45, P3=0, P4=0). Spawns 1+P3 `recycler vine` at elapsed==P1,
      // hides owner (`clientNoDraw = true`) + spawns `recycler explosion` at elapsed==P2; never attaches ProgOverlay.
      for (const [key, p1, p2, expectedVines] of [
        ['recycler delay', 10, 23, 4],
        ['vine recycler delay', 20, 45, 1],
      ] as const) {
        const w = new ClientWorld()
        w.apply({ type: 'PlayerAssign', unitId: 1, charClass: 5, name: 'Dru', x: 100, y: 100 })
        const owner = w.getUnit('player', 1)!
        const delayMissile = (w as any).spawnMissileByKey(key, 104, 102, 104, 102, {
          ownerType: 'player',
          ownerId: 1,
        })
        const row = CANONICAL_113C_MISSILES[key]!
        expect(row.cltParam1).toBe(p1)
        expect(delayMissile.maxTicks).toBe(47)
        for (let t = 0; t <= p1; t++) {
          ;(w as any).stepMissileUnit(delayMissile)
        }
        const vinesAtP1 = Array.from(w.units.values()).filter(
          (u) => u.unitType === 'missile' && u.missileKey === 'recycler vine',
        )
        expect(vinesAtP1).toHaveLength(expectedVines)
        expect(owner.clientNoDraw).not.toBe(true)
        while (delayMissile.ageTicks <= p2 && w.units.has(delayMissile.key)) {
          ;(w as any).stepMissileUnit(delayMissile)
        }
        const spawnedAtP2 = Array.from(w.units.values())
          .filter((u) => u.unitType === 'missile')
          .map((u) => u.missileKey)
        expect(spawnedAtP2).toContain('recycler explosion')
        expect(owner.clientNoDraw).toBe(true)
        expect(owner.overlays).toHaveLength(0)
      }
    })
  })
})
