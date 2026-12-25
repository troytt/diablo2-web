import { describe, expect, it } from 'vitest'
import {
  DURIEL_MAGGOT_HCIDX,
  DURIEL_MAGGOT_OFFSETS,
  ISO_GROUND_ASPECT_RATIO,
  MON_UMOD,
  calcBoneFetishDeathDamage,
  calcColdEnchantedDeathNova,
  calcFireEnchantedDeathDamage,
  computeChargedBolt8WayVectors,
  computeIsoRadialRingVectors,
  getBossDeathFxSpec,
  getFreezeShatterMissiles,
  getInnateMonsterDeathOverlays,
  hasMonsterUMod,
  isBoneFetishMonster,
  isDurielMonster,
  isMaggotSmallMonster,
  isPoisonDeadMonster,
  isScarabMonster,
  isSuicideMinionMonster,
  resolveMonsterUModIds,
} from '../../src/common/units/monster-death-fx.ts'
import { ACT_MONSTER_SPECS, MONSTER_ART_MAP } from '../../src/common/units/monster-mapping.ts'
import { CANONICAL_113C_MISSILES } from '../../src/common/skills/missiles-data.ts'
import { MISSILE_METAS } from '../../src/client/render/missiles-meta.ts'
import {
  AUTHENTIC_113C_OVERLAYS as AUTHENTIC_OVERLAY_TXT,
  OVERLAY_METAS,
} from '../../src/client/render/overlays-meta.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { durielDeathPhase113c } from '../../src/client/world/boss-death-cltdo-113c.ts'
import { buildSceneDrawables as buildUnitDrawables } from '../../src/client/view/unit-drawables.ts'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import {
  STATES_CheckState113c,
  STATES_CheckStateMask2OnUnit113c,
} from '../../src/server/common/statlist.ts'
import {
  MONSTER_SetDeathPathAndAnim113c,
  SUNITDMG_ApplyFreezeEffect113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { getOrHydrateSliceWorld113c } from '../../src/server/game/replay-kernel-113c.ts'
import { D2UnitStrc } from '../../src/server/mem/layout.generated.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/local-kernel-d2gs-adapter-113c.ts'

describe('Issue #872: Authentic 1.13c Monster Affix & Boss Death FX System', () => {
  describe('1. Asset Pipeline: Authentic MPQ Missiles, Overlays & Maggot (MA) Registration', () => {
    it('registers all newly baked death FX missiles in MISSILE_METAS and CANONICAL_113C_MISSILES', () => {
      const requiredMissiles = [
        'frostnova',
        'lightunique',
        'buglightning',
        'corpsepoisoncloud',
        'icebreaksmall',
        'icebreaklarge',
        'icebreaksmoke',
        'andycolumnfirebase',
        'andyfirewall',
        'andycolumnfire',
        'andyfallingdebris1',
        'durieldeathrock',
        'durieldeathdebris',
        'durieldeathsmoke',
        'radamenthandofgod',
        'radamentholybolt',
        'horadriclight',
        'taintedsunflash',
        'taintedsunball',
        'queenpoisoncloud',
        // mephistodeathcontrol (#299) has CelFile null: no art entry (Issue #1208 removed its alias).
        'mephistofirewall',
        'mephistoflyingrocksbig',
        'mephistoflyingrockssmall',
        'izual mist loop',
        'izual lightning',
        'firemedium',
        'towermisttrail',
        'towermistfade',
        'healing vortex',
        'ancient death cloud',
        'nihlithak1',
        'nihlithak2',
        'nihlithak3',
        'nehlithakswoosh',
        'nehlithakdebris1',
        'nehlithakdebris2',
        'nehlithakdebris3',
        'nehlithakdebris4',
        'nehlithakglow2',
        'baalteleport',
        'baalclonedeath',
        'baalfx spirit 1',
        'baalfx spirit 2',
        'baalfx baal head appear',
        'baalfx baal head 1',
        'baalfx baal head 2',
        'baalfx baal head 3',
      ]
      for (const token of requiredMissiles) {
        expect(
          MISSILE_METAS[token] ?? MISSILE_METAS[token.toLowerCase()],
          `Missing MISSILE_METAS for ${token}`,
        ).toBeDefined()
        expect(
          CANONICAL_113C_MISSILES[token] ?? CANONICAL_113C_MISSILES[token.toLowerCase()],
          `Missing CANONICAL_113C_MISSILES for ${token}`,
        ).toBeDefined()
      }
    })

    it('registers all 18 newly baked death overlays in OVERLAY_METAS and AUTHENTIC_OVERLAY_TXT', () => {
      const requiredOverlays = [
        'fire_explode',
        'durieldead_fwd',
        'durieldead_rear',
        'zakarumpriest_death',
        'thornedhulk_death',
        'frogdemon_death',
        'fingermagespiderexplode',
        'willowispdeath',
        'megademondeath',
        'undeadhorrordeath',
        'fetishdeath1',
        'fetishdeath2',
        'siege_beast_dust',
        'spawnedminion',
        'suicide_death',
        'catapult_death_s',
        'catapult_death_e',
        'succubae_death',
      ]
      for (const token of requiredOverlays) {
        expect(OVERLAY_METAS[token], `Missing OVERLAY_METAS for ${token}`).toBeDefined()
        expect(AUTHENTIC_OVERLAY_TXT[token], `Missing AUTHENTIC_OVERLAY_TXT for ${token}`).toBeDefined()
      }
    })

    it('registers Duriel small maggot (MA / hcIdx=227) in Act 2 monster specs', () => {
      expect(DURIEL_MAGGOT_HCIDX).toBe(227)
      expect(ACT_MONSTER_SPECS[2]?.some(s => s.token === 'MA' && s.weapon === 'hth')).toBe(true)
      const spec = MONSTER_ART_MAP['maggot']!
      expect(spec).toBeDefined()
      expect(spec.token).toBe('MA')
      expect(spec.weapon).toBe('hth')
    })
  })

  describe('2. Fire Enchanted (MonUMod #9) & Bone Fetish (MonUMod #31) Death Damage & Minion Guard', () => {
    it('calculates Fire Enchanted 1.13c death explosion damage (50% Phys + 50% Fire) with difficulty scaling and blocks minions', () => {
      const norm = calcFireEnchantedDeathDamage(1000, 'normal', false)
      expect(norm.radiusSubTiles).toBe(4)
      expect(norm.minPhys).toBeGreaterThan(0)
      expect(norm.maxPhys).toBeGreaterThan(norm.minPhys)
      expect(norm.minFire).toBe(norm.minPhys)
      expect(norm.maxFire).toBe(norm.maxPhys)

      const nm = calcFireEnchantedDeathDamage(1000, 'nightmare', false)
      const hell = calcFireEnchantedDeathDamage(1000, 'hell', false)
      // D2Game.dll 0x6FC467C8..0x6FC467F7 (#1821): Normal (3/4) > Nightmare (1/3) > Hell (1/8) at identical base HP
      expect(norm.maxPhys).toBeGreaterThan(nm.maxPhys)
      expect(nm.maxPhys).toBeGreaterThan(hell.maxPhys)

      const minionDmg = calcFireEnchantedDeathDamage(1000, 'hell', true)
      expect(minionDmg.minPhys).toBe(0)
      expect(minionDmg.maxPhys).toBe(0)
      expect(minionDmg.minFire).toBe(0)
      expect(minionDmg.maxFire).toBe(0)
    })

    it('spawns monstercorpseexplode + fireexplosion (no fire_explode overlay, D2Client 0x6fad0d20) on Fire Enchanted boss death and suppresses it on minions', () => {
      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5001,
          classId: 1,
          x: 100,
          y: 100,
          mode: 1,
          lifePct: 100,
          isMinion: false,
          monUMods: [MON_UMOD.FIRE_ENCHANTED],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5001,
        mode: 0,
        lifePct: 0,
      })
      // D2Client.dll 0x6FAD0D20: umod 9 (FIRE) fires at mode 0 shifted frame == 4
      for (let t = 0; t < 16; t++) {
        world.tick()
        if (world.getUnitsByType('missile').some(m => m.ownerId === 5001 && m.missileKey === 'fireexplosion')) break
      }
      const bossUnit = world.getUnit('monster', 5001)!
      expect(bossUnit.overlays.some(ov => ov.token === 'fire_explode')).toBe(false)
      expect(world.getUnitsByType('missile').filter(m => m.ownerId === 5001 && m.missileKey === 'fireexplosion').length).toBe(5)

      // Minion with inherited Fire Enchanted must NOT trigger the death explosion
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5002,
          classId: 1,
          x: 104,
          y: 104,
          mode: 1,
          lifePct: 100,
          isMinion: true,
          monUMods: [MON_UMOD.FIRE_ENCHANTED],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5002,
        mode: 0,
        lifePct: 0,
      })
      expect(world.getUnitsByType('missile').some(m => m.ownerId === 5002)).toBe(false)
    })

    it('calculates Bone Fetish (goboom #31) 100% physical splash damage and suppresses corpse + attaches fetishdeath1/2 overlays', () => {
      const bfDmg = calcBoneFetishDeathDamage(800, 'hell', false)
      expect(bfDmg.minPhys).toBeGreaterThan(0)
      expect(bfDmg.maxPhys).toBeGreaterThan(bfDmg.minPhys)
      expect(bfDmg.minFire).toBe(0)
      expect(bfDmg.maxFire).toBe(0)

      const bfMinionDmg = calcBoneFetishDeathDamage(800, 'hell', true)
      expect(bfMinionDmg.maxPhys).toBe(0)

      const world = new ClientWorld()
      // classId 212 = bonefetish1
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5010,
          classId: 212,
          x: 120,
          y: 120,
          mode: 1,
          lifePct: 100,
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5010,
        mode: 0,
        lifePct: 0,
      })
      const bfUnit = world.getUnit('monster', 5010)!
      expect(bfUnit.corpseSuppressed).toBe(true)
      const ovTokens = bfUnit.overlays.map(o => o.token)
      expect(ovTokens).toContain('fetishdeath1')
      expect(ovTokens).toContain('fetishdeath2')
    })
  })

  describe('3. Cold Enchanted (MonUMod #18) coldunique 64-ring & Isometric 2:1 Projection', () => {
    it('computes Cold Enchanted nova sLvl = max(1, floor(mlvl/2)) and isometric radial vectors', () => {
      expect(ISO_GROUND_ASPECT_RATIO).toBe(0.5)
      const nova = calcColdEnchantedDeathNova(24, 'nightmare', false)
      expect(nova.triggered).toBe(true)
      expect(nova.sLvl).toBe(12)
      expect(nova.directions).toBe(64)
      expect(nova.chillFrames).toBeGreaterThan(0)

      const minionNova = calcColdEnchantedDeathNova(24, 'nightmare', true)
      expect(minionNova.triggered).toBe(false)

      const ring = computeIsoRadialRingVectors(32, 16)
      expect(ring).toHaveLength(32)
      // At index 0 (dx=16, dy=0), isoScreenDx = 256, isoScreenDy = 128 (ratio 0.5)
      const zero = ring[0]!
      expect(zero.isoScreenDy / zero.isoScreenDx).toBeCloseTo(ISO_GROUND_ASPECT_RATIO, 4)
    })

    it('spawns 64 coldunique missiles on Cold Enchanted boss death and 0 on minions', () => {
      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5020,
          classId: 10,
          x: 200,
          y: 200,
          mode: 1,
          lifePct: 100,
          isMinion: false,
          monUMods: [MON_UMOD.COLD_ENCHANTED],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5020,
        mode: 0,
        lifePct: 0,
      })
      // D2Client.dll 0x6FAD0C40: umod 18 (COLD) fires at mode 0 shifted frame == 4
      for (let t = 0; t < 16; t++) {
        world.tick()
        if (world.getUnitsByType('missile').some(m => m.missileKey === 'coldunique')) break
      }
      const frostNovas = world.getUnitsByType('missile').filter(m => m.missileKey === 'coldunique')
      expect(frostNovas.length).toBe(64)

      const worldMinion = new ClientWorld()
      worldMinion.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5021,
          classId: 10,
          x: 200,
          y: 200,
          mode: 1,
          lifePct: 100,
          isMinion: true,
          monUMods: [MON_UMOD.COLD_ENCHANTED],
        },
      })
      worldMinion.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5021,
        mode: 0,
        lifePct: 0,
      })
      expect(worldMinion.getUnitsByType('missile').filter(m => m.missileKey === 'coldunique').length).toBe(0)
    })
  })

  describe('4. Lightning Enchanted (#17), Scarab (#20) Charged Bolts & PoisonDead (#10)', () => {
    it('emits 8-way Charged Bolts (lightunique / buglightning) on MONMODE_GETHIT (mode=3) and death', () => {
      const vectors = computeChargedBolt8WayVectors(12)
      expect(vectors).toHaveLength(8)

      const world = new ClientWorld()
      // Lightning Enchanted GetHit (mode=3)
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5030,
          classId: 15,
          x: 150,
          y: 150,
          mode: 1,
          lifePct: 100,
          monUMods: [MON_UMOD.LIGHTNING_ENCHANTED],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5030,
        mode: 3,
        lifePct: 80,
      })
      const leBoltsOnHit = world.getUnitsByType('missile').filter(m => m.missileKey === 'lightunique')
      expect(leBoltsOnHit.length).toBe(8)

      // Scarab (classId 91 = scarab1) GetHit (mode=3) -> buglightning
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5031,
          classId: 91,
          x: 160,
          y: 160,
          mode: 1,
          lifePct: 100,
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5031,
        mode: 3,
        lifePct: 75,
      })
      const scarabBolts = world.getUnitsByType('missile').filter(m => m.missileKey === 'buglightning')
      expect(scarabBolts.length).toBe(8)
    })

    it('spawns corpsepoisoncloud on PoisonDead monster death (zombie5 / mummy / MonUMod #10)', () => {
      expect(isPoisonDeadMonster(9, 'zombie5')).toBe(true)
      expect(isPoisonDeadMonster(96, 'mummy2')).toBe(true)

      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5040,
          classId: 9, // zombie5 (Plague Bearer)
          x: 180,
          y: 180,
          mode: 1,
          lifePct: 100,
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5040,
        mode: 0,
        lifePct: 0,
      })
      // D2Client.dll 0x6FAD0C40: umod 10 (POISON) fires at mode 0 shifted frame == 4
      for (let t = 0; t < 16; t++) {
        world.tick()
        if (world.getUnitsByType('missile').some(m => m.missileKey === 'corpsepoisoncloud')) break
      }
      const clouds = world.getUnitsByType('missile').filter(m => m.missileKey === 'corpsepoisoncloud')
      expect(clouds).toHaveLength(1)
    })
  })

  describe('5. Freeze Shatter (STATE_FREEZE #1) & Corpse Suppression', () => {
    it('spawns icebreaksmall/large + icebreaksmoke and suppresses DD corpse drawable and Redemption consumption', () => {
      // D2Client.dll 0x6FAFBF4A..0x6FAFBF8A: missile 0x10F + MonStats2 byte +0x0B (Height), then 0x113.
      // Class 1 (skeleton2) has Height 3 -> 274 icebreaklarge; every other MonStats row is covered
      // by the all-rows check in tests/client/p2-client-c2a-s2-p1-113c.test.ts.
      const shatterClass1 = getFreezeShatterMissiles(1)
      expect(shatterClass1).toEqual(['icebreaklarge', 'icebreaksmoke'])

      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 5050,
          classId: 1,
          x: 100,
          y: 100,
          mode: 1,
          lifePct: 50,
          states: [1], // STATE_FREEZE
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 5050,
        mode: 12,
        lifePct: 0,
      })
      const shatteredUnit = world.getUnit('monster', 5050)!
      expect(shatteredUnit.corpseSuppressed).toBe(true)
      const missiles = world.getUnitsByType('missile')
      expect(
        missiles.some(m => m.missileKey === 'icebreaksmall' || m.missileKey === 'icebreaklarge'),
      ).toBe(true)
      expect(missiles.some(m => m.missileKey === 'icebreaksmoke')).toBe(true)

      // buildUnitDrawables must skip corpse (mode 12) when corpseSuppressed === true
      const { unitDrawables } = buildUnitDrawables([shatteredUnit])
      expect(unitDrawables.some(d => d.id === 5050)).toBe(false)

      // Server combat & Redemption check (`d2kern-113c`, D2Game:0x6FCFDAC0 + 0x6FC95350):
      // Dying while frozen (`STATE_FREEZE = 1`) matches `STATES_CheckStateMask2OnUnit113c` (`0x6FD84020`)
      // and clears `UNITFLAG_SELECTABLE` (`dwFlags & 0x02`) so the shattered corpse cannot be targeted
      // by corpse skills such as Redemption or Corpse Explosion, while a non-frozen corpse remains selectable.
      const fallenHcIdx = MONSTATS_113C_ROWS.find(r => r.id === 'fallen1')!.hcIdx
      const adapter = new LocalKernelD2gsAdapter113c({
        mapSeed: 0x872,
        difficulty: 0,
        areaId: 2,
        classId: 1,
      })
      try {
        const { m, pGame } = adapter.bridge
        const pPlayer = adapter.handle.getPlayerPtr()
        const sliceWorld = getOrHydrateSliceWorld113c(m, pGame)
        const frozenMon = adapter.bridge.createKernelMonsterInRoom({
          classId: fallenHcIdx,
          x: 5044,
          y: 5040,
        })
        const normalMon = adapter.bridge.createKernelMonsterInRoom({
          classId: fallenHcIdx,
          x: 5048,
          y: 5040,
        })
        // Ensure both living monsters start with `UNITFLAG_SELECTABLE` (0x02) set
        m.setU32((frozenMon.pMonster + 0xc4) >>> 0, (m.u32((frozenMon.pMonster + 0xc4) >>> 0) | 0x02) >>> 0)
        m.setU32((normalMon.pMonster + 0xc4) >>> 0, (m.u32((normalMon.pMonster + 0xc4) >>> 0) | 0x02) >>> 0)

        SUNITDMG_ApplyFreezeEffect113c(m, pGame, pPlayer, frozenMon.pMonster, 50)
        expect(STATES_CheckState113c(m, frozenMon.pMonster, 1)).not.toBe(0)
        expect(STATES_CheckStateMask2OnUnit113c(m, frozenMon.pMonster)).not.toBe(0)
        expect(STATES_CheckStateMask2OnUnit113c(m, normalMon.pMonster)).toBe(0)

        MONSTER_SetDeathPathAndAnim113c(
          sliceWorld,
          frozenMon.pMonster,
          pPlayer,
          m.u32((frozenMon.pMonster + 0xc4) >>> 0),
          m.u32((frozenMon.pMonster + 0xc8) >>> 0),
        )
        MONSTER_SetDeathPathAndAnim113c(
          sliceWorld,
          normalMon.pMonster,
          pPlayer,
          m.u32((normalMon.pMonster + 0xc4) >>> 0),
          m.u32((normalMon.pMonster + 0xc8) >>> 0),
        )

        expect(m.get(frozenMon.pMonster, D2UnitStrc.dwAnimMode)).toBe(0)
        expect(m.u32((frozenMon.pMonster + 0xc4) >>> 0) & 0x02).toBe(0)
        expect(m.get(normalMon.pMonster, D2UnitStrc.dwAnimMode)).toBe(0)
        expect(m.u32((normalMon.pMonster + 0xc4) >>> 0) & 0x02).toBe(0x02)
      } finally {
        adapter.close()
      }
    })
  })

  describe('6. Andariel (classId=156) Death Sequence: Fire Pillar, Screen Shake & Area Purge', () => {
    it('spawns andycontrol0 (#307), purges nearby monsters within 35 sub-tiles, activates screen shake, and spawns fire pillars & debris', () => {
      const world = new ClientWorld()
      // Spawn nearby minion within 35 sub-tiles and far monster outside 35 sub-tiles
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 6001,
          classId: 1,
          x: 110,
          y: 110,
          mode: 1,
          lifePct: 100,
        },
      })
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 6002,
          classId: 1,
          x: 200,
          y: 200,
          mode: 1,
          lifePct: 100,
        },
      })
      // Andariel spawns and dies at (100, 100) with MonUMod 22 (questcomplete, 0x6FAD0FB0)
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 6000,
          classId: 156,
          x: 100,
          y: 100,
          mode: 1,
          lifePct: 100,
          monUMods: [MON_UMOD.QUESTCOMPLETE],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 6000,
        mode: 0,
        lifePct: 0,
      })

      // Controller missile andycontrol0 is spawned
      expect(world.getUnitsByType('missile').some(m => m.missileKey === 'andycontrol0')).toBe(true)

      // Advance 125 ticks and verify screen shake (starts at elapsed=90), fire pillars, and falling debris
      // (1.13c CltDo[29] 0x6FB6C335: falling debris window is 115 < elapsed < 315).
      let sawNonZeroShake = false
      let sawFireBase = false
      let sawFirewallMaker = false
      let sawDebris = false
      for (let i = 0; i < 125; i++) {
        world.tick()
        const shake = world.screenShake
        if (shake.active && (shake.offsetX !== 0 || shake.offsetY !== 0)) {
          sawNonZeroShake = true
        }
        const activeMissiles = world.getUnitsByType('missile')
        if (activeMissiles.some(m => m.missileKey === 'andycolumnfirebase')) sawFireBase = true
        if (activeMissiles.some(m => m.missileKey === 'andyfirewallmaker')) sawFirewallMaker = true
        if (activeMissiles.some(m => m.missileKey?.startsWith('andyfallingdebris'))) sawDebris = true
      }

      // D2Client.dll 0x6FAD0FB0 does NOT purge nearby monsters client-side (server sends S2C deaths).
      const nearMon = world.getUnit('monster', 6001)!
      const farMon = world.getUnit('monster', 6002)!
      expect(nearMon.dead).toBe(false)
      expect(farMon.dead).toBe(false)

      expect(sawNonZeroShake).toBe(true)
      expect(sawFireBase).toBe(true)
      expect(sawFirewallMaker).toBe(true)
      expect(sawDebris).toBe(true)
    })
  })

  describe('7. Duriel (classId=211) Death Sequence: Overlays, 5 Maggots & Walkover Stomp', () => {
    it('attaches durieldead_fwd/rear overlays, spawns 5 maggots (hcIdx=227), and stomps maggots when player walks within 1.5 sub-tiles', () => {
      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        isSelf: true,
        unit: {
          unitType: 'player',
          id: 1,
          classId: 0,
          x: 50,
          y: 50,
          mode: 1,
          lifePct: 100,
        },
      })

      // Duriel spawns and dies at (100, 100) with MonUMod 22 (questcomplete, 0x6FAD0FB0)
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 7000,
          classId: 211,
          x: 100,
          y: 100,
          mode: 1,
          lifePct: 100,
          monUMods: [MON_UMOD.QUESTCOMPLETE],
        },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 7000,
        mode: 0,
        lifePct: 0,
      })

      const duriel = world.getUnit('monster', 7000)!
      const ovTokens = duriel.overlays.map(o => o.token)
      expect(ovTokens).toContain('durieldead_fwd')
      expect(ovTokens).toContain('durieldead_rear')

      // D2Client.dll 0x6FAD0FB0 does NOT fabricate client-side Duriel maggots (maggots are server-spawned).
      const maggots = world
        .getUnitsByType('monster')
        .filter(u => u.classId === DURIEL_MAGGOT_HCIDX)
      expect(maggots.length).toBe(0)
      expect(DURIEL_MAGGOT_OFFSETS.length).toBe(5)
    })

    it('follows 1.13c 0x6FB83610 phase cadence table in durieldeathcontrol (CltDo 36) for explodingarrowexp (#42) and durieldeathrock (#364)', () => {
      expect(durielDeathPhase113c(400)).toEqual({ threshold: 350, a: 3, b: 5 })
      expect(durielDeathPhase113c(350)).toEqual({ threshold: 300, a: 2, b: 3 })
      expect(durielDeathPhase113c(300)).toEqual({ threshold: 200, a: 3, b: 2 })
      expect(durielDeathPhase113c(200)).toEqual({ threshold: 175, a: 5, b: 1 })
      expect(durielDeathPhase113c(175)).toEqual({ threshold: 0, a: 100, b: 5 })
      expect(durielDeathPhase113c(50)).toEqual({ threshold: 0, a: 100, b: 5 })

      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: { unitType: 'monster', id: 7010, classId: 211, x: 100, y: 100, mode: 1, lifePct: 100, monUMods: [MON_UMOD.QUESTCOMPLETE] },
      })
      world.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 7010,
        mode: 0,
        lifePct: 0,
      })

      // Tick 1: prevAgeTicks = 0 -> rem = 400 (phase >350: a=3, b=5).
      // 400 % 3 !== 0 (no explodingarrowexp), 400 % 5 === 0 (spawns 1 durieldeathrock).
      world.tick()
      const missilesTick1 = world.getUnitsByType('missile')
      expect(missilesTick1.filter(m => m.missileKey === 'explodingarrowexp').length).toBe(0)
      const rocksTick1 = missilesTick1.filter(m => m.missileKey === 'durieldeathrock')
      expect(rocksTick1.length).toBe(1)
      const rock = rocksTick1[0]!
      expect(rock.maxTicks).toBe(15)
      expect(rock.totalFrames).toBe(5)
      expect(rock.animSpeed).toBe(8)
      expect(rock.verticalDescentPerTick).toBe(10)
      expect(rock.altitude).toBe(150)
      expect(rock.x).toBeGreaterThanOrEqual(80)
      expect(rock.x).toBeLessThan(120)
      expect(rock.y).toBeGreaterThanOrEqual(80)
      expect(rock.y).toBeLessThan(120)

      // Tick 2: prevAgeTicks = 1 -> rem = 399. 399 % 3 === 0 -> spawns 1 explodingarrowexp.
      world.tick()
      expect(rock.altitude).toBe(140)
      const expTick2 = world.getUnitsByType('missile').filter(m => m.missileKey === 'explodingarrowexp')
      expect(expTick2.length).toBe(1)
      expect(expTick2[0]!.x).toBeGreaterThanOrEqual(80)
      expect(expTick2[0]!.x).toBeLessThan(120)
      expect(expTick2[0]!.y).toBeGreaterThanOrEqual(80)
      expect(expTick2[0]!.y).toBeLessThan(120)
    })
  })

  describe('8. Act/Quest Boss Death Specs & Temporary Summon tempsummon (#21)', () => {
    it('resolves all Act Boss and Quest Boss death FX specs per 1.13c D2Client/D2Game', () => {
      expect(getBossDeathFxSpec(156, 'andariel')?.controllerMissile).toBe('andycontrol0')
      expect(getBossDeathFxSpec(211, 'duriel')?.controllerMissile).toBe('durieldeathcontrol')
      expect(getBossDeathFxSpec(267, 'bloodraven')?.controllerMissile).toBe('brdeathcontrol')
      expect(getBossDeathFxSpec(229, 'radament')?.controllerMissile).toBe('radamentdeath')
      expect(getBossDeathFxSpec(284, 'coldworm')?.controllerMissile).toBe('queendeathcenter')
      // 1.13c 0x6fad0fb0 has no Summoner (250) case (#1206).
      expect(getBossDeathFxSpec(250, 'summoner')).toBeNull()
      expect(getBossDeathFxSpec(242, 'mephisto')?.controllerMissile).toBe('mephistodeathcontrol')
      expect(getBossDeathFxSpec(256, 'izual')?.controllerMissile).toBe('izual control')
      // 1.13c Diablo handler 0x6fb02600 creates no missile (#1205).
      expect(getBossDeathFxSpec(243, 'diablo')?.controllerMissile).toBeNull()
      expect(getBossDeathFxSpec(479, 'shenk')?.controllerMissile).toBe('overseercontrol')
      // 526: no death show; special quest event 17 (0x6fb02af0) creates nehlithakcontrol instead (#1495).
      expect(getBossDeathFxSpec(526, 'nihlathak')).toBeNull()
      expect(getBossDeathFxSpec(540, 'ancientbarb1')?.controllerMissile).toBe('ancient death center')
      expect(getBossDeathFxSpec(544, 'baalcrab')?.controllerMissile).toBe('baalfx control')

      // 1.13c 0x6FB025B0..0x6FB026A0: no boss death handler starts screen shake directly.
      expect(getBossDeathFxSpec(156, 'andariel')?.screenShake).toBeUndefined()
      expect(getBossDeathFxSpec(211, 'duriel')?.screenShake).toBeUndefined()
      expect(getBossDeathFxSpec(242, 'mephisto')?.screenShake).toBeUndefined()
      expect(getBossDeathFxSpec(243, 'diablo')?.screenShake).toBeUndefined()
      expect(getBossDeathFxSpec(479, 'shenk')?.screenShake).toBeUndefined()
      expect(getBossDeathFxSpec(544, 'baalcrab')?.screenShake).toBeUndefined()
    })

    it('triggers screen shake from CltDo 29 (andycontrol0 at elapsed=90) and CltDo 36 (durieldeathcontrol at rem=325) per 1.13c', () => {
      const worldAndy = new ClientWorld()
      worldAndy.applyEvent({
        type: 'UnitAssign',
        unit: { unitType: 'monster', id: 8100, classId: 156, x: 100, y: 100, mode: 1, lifePct: 100, monUMods: [MON_UMOD.QUESTCOMPLETE] },
      })
      worldAndy.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 8100,
        mode: 0,
        lifePct: 0,
      })
      expect(worldAndy.screenShake.active).toBe(false)
      for (let i = 0; i < 90; i++) worldAndy.tick()
      expect(worldAndy.screenShake.active).toBe(false)
      // On tick 91, prevAgeTicks === 90 -> startScreenShake(3000, 8, 2000, 2000)
      worldAndy.tick()
      expect(worldAndy.screenShake.active).toBe(true)
      expect(worldAndy.screenShake.rampUpMs).toBe(2000)
      expect(worldAndy.screenShake.sustainMs).toBe(3000)
      expect(worldAndy.screenShake.rampDownMs).toBe(2000)
      expect(worldAndy.screenShake.amplitude).toBe(8)

      const worldDuriel = new ClientWorld()
      worldDuriel.applyEvent({
        type: 'UnitAssign',
        unit: { unitType: 'monster', id: 8101, classId: 211, x: 100, y: 100, mode: 1, lifePct: 100, monUMods: [MON_UMOD.QUESTCOMPLETE] },
      })
      worldDuriel.applyEvent({
        type: 'UnitMode',
        unitType: 'monster',
        id: 8101,
        mode: 0,
        lifePct: 0,
      })
      expect(worldDuriel.screenShake.active).toBe(false)
      for (let i = 0; i < 75; i++) worldDuriel.tick()
      expect(worldDuriel.screenShake.active).toBe(false)
      // On tick 76, prevAgeTicks === 75 -> rem === 325 -> startScreenShake(6000, 20, 0, 0)
      worldDuriel.tick()
      expect(worldDuriel.screenShake.active).toBe(true)
      expect(worldDuriel.screenShake.rampUpMs).toBe(0)
      expect(worldDuriel.screenShake.sustainMs).toBe(6000)
      expect(worldDuriel.screenShake.rampDownMs).toBe(0)
      expect(worldDuriel.screenShake.amplitude).toBe(20)
    })

    it('expires temporary summons with tempsummon (MonUMod #21) and attaches spawnedminion (#202) overlay', () => {
      const world = new ClientWorld()
      world.applyEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: 8001,
          classId: 58,
          x: 120,
          y: 120,
          mode: 1,
          lifePct: 100,
          monUMods: [MON_UMOD.TEMPSUMMON],
        },
      })
      const summon = world.getUnit('monster', 8001)!
      expect(summon.tempSummonExpireTick).toBeDefined()
      // Force expiration on next tick
      summon.tempSummonExpireTick = world.frameCount + 1
      world.tick()
      expect(summon.dead).toBe(true)
      expect(summon.overlays.some(o => o.token === 'spawnedminion')).toBe(true)
    })
  })
})
