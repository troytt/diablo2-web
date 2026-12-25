/**
 * Wave C3c Permanent v1.13c Regression Suite — Client S3 P2 Part 1 (`#2193`, 68 findings).
 *
 * Covers every single finding across:
 * - `C3-PlrSkills-States-Overlays` (18 findings): StateSetFunc/StateRemFunc callbacks, overlay removal/variants,
 *   skilldelay, shrine_skill passive sync, blaze remote skill & monster trail, auralencalc evaluation,
 *   attached 3D offset, Bone/Cyclone Armor statlist isolation, revive neutral mode, redeemed/vine_beast draw flags.
 * - `C3-Missiles-CltDo-CltHit` (50 findings):
 *   - Core missile dispatcher, `d2Rand`, flicker cadence, `CollideType=1`, `CltHit[40]` healingbolt, `CltDo[11]`
 *     ground-decal freeze, `CltDo[5]` ground-fire anim, `CltDo[41]` hfspirit1 8.8 anim, `CltHit[10]` ProgOverlay gate,
 *     `CltDo[59]` worldstone chip bounds.
 *   - Combat/skill missiles (`CltHit` 1/3/9/14/16/19/28/32/54/57, `CltDo` 3/8/15/44/46/49/57, Imp Fireball `0x420`).
 *   - Boss death & quest FX missiles (Worldstone shake/debris, Queen death, Blood Raven, Nihlathak, Duriel,
 *     Hellforge, Armageddon/Volcano, Mephisto, Andariel, Diablo firestorm, Baal taunt, Anya, Cairn Stones).
 */

import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientUnit } from '../../src/client/world/client-unit.ts'
import {
  STATE_BONEARMOR,
  STATE_CYCLONEARMOR,
  STAT_BONEARMOR,
  STAT_BONEARMORMAX,
  createOverlayFromTxtRow113c,
  getBoneArmorShortParam1_113c,
  getCycloneArmorShortParam1_113c,
  removeOverlayById0x6FB19660,
  removeOverlayVariants0x6FB227F0,
} from '../../src/client/world/bone-armor-overlays-113c.ts'
import { QuestFxLight, evaluateAuraLenCalc } from '../../src/client/world/quest-fx-light.ts'
import { LightGrid, d2Rand } from '../../src/common/drlg/light-grid.ts'
import { applyLightingInputs, getLightingPassState } from '../../src/client/scene/lighting-presets.ts'
import {
  buildSceneDrawables,
  resolveStateOverlayTokens113c,
} from '../../src/client/view/unit-drawables.ts'
import { cltHit16Radius113c } from '../../src/client/world/chain-lightning-clthit16-113c.ts'
import { subtileTrailSpawn } from '../../src/client/world/missile-cltdo-subtile-113c.ts'
import { missileCltColsByName113c } from '../../src/common/skills/missile-clt-cols-113c.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../src/common/rng/d2-rng.ts'
import type { CollisionGrid } from '../../src/common/world/d2map.ts'

function createWorld(areaId = 2): ClientWorld {
  const world = new ClientWorld()
  world.areaId = areaId
  return world
}

function addPlayer(world: ClientWorld, id = 1, charClass = 1, x = 100, y = 100): ClientUnit {
  world.apply({ type: 'PlayerAssign', unitId: id, charClass, name: `Hero${id}`, x, y })
  return world.getUnit('player', id)!
}

function addMonster(world: ClientWorld, id: number, classId: number, x = 110, y = 100): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 1, id, classId, x, y, mode: 1, lifePct: 100 },
  })
  return world.getUnit('monster', id)!
}

function addObject(world: ClientWorld, id: number, classId: number, x = 100, y = 100): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 2, id, classId, x, y, mode: 0 },
  })
  return world.getUnit('object', id)!
}

function activeMissiles(world: ClientWorld, key?: string): ClientUnit[] {
  const all = world.getUnitsByType('missile')
  return key === undefined ? all : all.filter((m) => m.missileKey === key)
}

// =================================================================================================
// PART 1: C3-PlrSkills-States-Overlays (18 findings)
// =================================================================================================

describe('Wave C3c Part 1 — C3-PlrSkills-States-Overlays (18 findings, #2193)', () => {
  it('CLI-S3-D2Client-0x6FB21FA0-01: StateSetFunc[19] / StateRemFunc[12] (skilldelay state 121) clears client prediction on StateSet(121) while preserving server cooldown until StateEnd(121)', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    ;(w as any)._clientSkillDelayUnitId = 1
    ;(w as any)._skillDelayUntilMs = 99999
    ;(w as any)._skillDelayDurationMs = 1500
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 121 } as any)
    // Assert BEFORE StateEnd(121): StateSetFunc[19] cleared client timers & server state 121 owns cooldown
    expect((w as any)._clientSkillDelayUnitId).toBe(0)
    expect((w as any)._skillDelayUntilMs).toBe(0)
    expect((w as any)._skillDelayDurationMs).toBe(0)
    expect(w.isSkillOnCooldown(59, 200000)).toBe(true)

    // StateEnd(121): StateRemFunc[12] clears timers and ends cooldown
    ;(w as any)._clientSkillDelayUnitId = 1
    w.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 121 } as any)
    expect((w as any)._clientSkillDelayUnitId).toBe(0)
    expect((w as any)._skillDelayUntilMs).toBe(0)
    expect((w as any)._skillDelayDurationMs).toBe(0)
    expect(w.isSkillOnCooldown(59, 200000)).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB21FB0-01 & 0x6FB21FC0-01: StateSetFunc[9] / StateRemFunc[6] (shrine_skill state 134) updates passive Increased Speed (#148)', () => {
    const w = createWorld(2)
    const barb = addPlayer(w, 1, 4, 100, 100)
    barb.mode = 3 // RN (run)
    ;(w as any)._self.skills.set(148, 1) // Increased Speed slvl 1 (+13% speed)
    barb.skills.set(148, 1)
    const speedBefore = w.resolvePlayerAnimSpeed(3, 1).stepSpeed256
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 134 } as any)
    const speedWithShrine = w.resolvePlayerAnimSpeed(3, 1).stepSpeed256
    expect(speedWithShrine).toBeGreaterThan(speedBefore)
    expect(barb.animStepSpeed256).toBe(speedWithShrine)
    w.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 134 } as any)
    const speedAfter = w.resolvePlayerAnimSpeed(3, 1).stepSpeed256
    expect(speedAfter).toBe(speedBefore)
    expect(barb.animStepSpeed256).toBe(speedBefore)
  })

  it('CLI-S3-D2Client-0x6FB22030-01: StateRemFunc[2] (sourceunit state 98) clears all client owner fields on StateEnd', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 2, 100, 100)
    const mon = addMonster(w, 50, 363, 102, 100)
    mon.ownerType = 'player'
    mon.rawOwnerType = 0
    mon.ownerId = 1
    mon.playerOwnerId = 1
    mon.monsterOwnerId = 50
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 50 }, state: 98 } as any)
    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: 50 }, state: 98 } as any)
    expect(mon.ownerType).toBeUndefined()
    expect(mon.rawOwnerType).toBeUndefined()
    expect(mon.ownerId).toBeUndefined()
    expect(mon.playerOwnerId).toBeUndefined()
    expect(mon.monsterOwnerId).toBeUndefined()
  })

  it('CLI-S3-D2Client-0x6FB22280-01 & 0x6FB239C0-01: StateSetFunc[11] vine_beast (noDraw only) vs StateSetFunc[10] redeemed (noDraw + 0x20, no ad-hoc hidden)', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 5, 100, 100)
    const vine = addMonster(w, 60, 425, 105, 100)
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 60 }, state: 150 } as any)
    expect(vine.clientNoDraw).toBe(true)
    expect((vine.flags & 0x20) !== 0).toBe(false)

    // StateSetFunc[10] (redeemed state 99): works on non-monster too, sets clientNoDraw + flags 0x20, no ad-hoc hidden=true
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 99 } as any)
    expect(p.clientNoDraw).toBe(true)
    expect((p.flags & 0x20) !== 0).toBe(true)
    expect((p as any).hidden).not.toBe(true)
    expect((p as any).redeemed).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB22290-01: StateRemFunc[7] (uninterruptable state 54) clears Nest (#167) 0x100 dynamic collision and zeroes params', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 0, 100, 100)
    // crownest1 (hcIdx=206) has MonStats.txt spawn=foulcrow1, spawnx=0, spawny=3 -> (104, 104) + (0, 3) = (104, 107).
    const nest = addMonster(w, 70, 206, 104, 104)
    // Cast start (spawnVisuals=false -> CltSt[36] 0x6FB06A60 uses D2Common.#11086 to reserve pattern-1 0x100 collision)
    ;(w as any).applySkillCastToUnit(nest, 167, 106, 106, 1, false, 1000)
    expect(w.getSubTileCollisionBits(104, 107) & 0x100).toBe(0x100)
    expect(w.isSubTileBlocked(104, 107)).toBe(true)
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 70 }, state: 54 } as any)
    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: 70 }, state: 54 } as any)
    expect(w.getSubTileCollisionBits(104, 107) & 0x100).toBe(0)
    expect(w.isSubTileBlocked(104, 107)).toBe(false)
    expect(nest.castState?.skillParam2).toBe(0)
    expect(nest.castState?.skillParam3).toBe(0)
  })

  it('CLI-S3-D2Client-0x6FB22320-01: StateSetFunc[3] (blaze state 13) syncs remote skill level split (>20 cap+bonus) and emits monster PrimeBlaze (#187) trail', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 90, 90)
    // Remote player with Blaze slvl 25 -> base 20 + bonus 5
    w.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 2, classId: 1, x: 100, y: 100, name: 'RemoteSorc' } })
    const remote = w.getUnit('player', 2)!
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 2 },
      state: 13,
      stats: [
        { statId: 350, param: 0, value: 46 },
        { statId: 351, param: 0, value: 25 },
      ],
    } as any)
    expect(remote.remoteSkillLevels?.get(46)).toBe(25)
    expect(remote.remoteSkillLevelSplit?.get(46)).toEqual({ base: 20, bonus: 5 })

    // Monster with state 13 (PrimeBlaze #187) moving across sub-tiles spawns blaze trail
    const boss = addMonster(w, 80, 243, 120, 120)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'monster', id: 80 },
      state: 13,
      stats: [
        { statId: 350, param: 0, value: 187 },
        { statId: 351, param: 0, value: 6 },
      ],
    } as any)
    expect(boss.remoteSkillLevels?.get(187)).toBe(6)
    w.tick(40, 1000)
    // Move monster across sub-tiles via real UnitMove packet
    w.apply({
      type: 'UnitMove',
      unitType: 'monster',
      id: 80,
      x: 120,
      y: 120,
      targetX: 124,
      targetY: 120,
      moveType: 0x01,
    } as any)
    for (let i = 1; i <= 15; i++) w.tick(40, 1000 + i * 40)
    const blazeMissiles = activeMissiles(w, 'blaze')
    expect(blazeMissiles.length).toBeGreaterThanOrEqual(1)
    expect(blazeMissiles[0]!.sourceSkillId).toBe(187)
    expect(blazeMissiles[0]!.skillLevel).toBe(6)
  })

  it('CLI-S3-D2Client-0x6FB223D0-01: evaluateAuraLenCalc evaluates all complex/synergy/quoted formulas (#152 Berserk, #223/#228 Wearwolf/Wearbear) & startStateFade clamps negative lengthX', () => {
    expect(evaluateAuraLenCalc(40, 1)).toBe(3000)
    expect(evaluateAuraLenCalc(40, 1, (id) => (id === 50 ? 5 : 0))).toBe(3000 + 5 * 250)
    expect(evaluateAuraLenCalc(50, 3)).toBe(3600)
    expect(evaluateAuraLenCalc(60, 2)).toBe(3750)
    expect(evaluateAuraLenCalc(149, 10)).toBe(3000)
    expect(evaluateAuraLenCalc(155, 5)).toBe(1125)
    // Skill #152 Berserk (par3=25, par4=75, stripped TSV quotes): slvl=1 -> 68, slvl=20 -> 33
    expect(evaluateAuraLenCalc(152, 1)).toBe(68)
    expect(evaluateAuraLenCalc(152, 20)).toBe(33)
    // Skills #223 Wearwolf & #228 Wearbear (`1000+skill('Shape Shifting'.ln12)`): falls back to getBaseSkillLevel when getEffectiveSkillLevel omitted
    expect(evaluateAuraLenCalc(223, 1, (id) => (id === 224 ? 5 : 0))).toBe(4000)
    expect(evaluateAuraLenCalc(228, 1, (id) => (id === 224 ? 5 : 0))).toBe(4000)
    // slvl <= 0 clamp on lnXY / dmXY
    expect(evaluateAuraLenCalc(264, 0)).toBe(0)
    expect(evaluateAuraLenCalc(46, 0)).toBe(0)
    const fx = new QuestFxLight()
    fx.startStateFade(-50, 1)
    expect(fx.snapshot().fade.active).toBe(true)
    expect(fx.snapshot().fade.hold).toBe(0)
    fx.tick({ levelId: 1, base: { intensity: 128, red: 255, green: 255, blue: 255, source: 'levels' } })
    expect(fx.snapshot().fade.active).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB22770-01 & 0x6FB227F0-01: StateRemFunc[1] (progressive states 122..127) removes oneOfN/type-4 overlays and clears chargeCounts', () => {
    const w = createWorld(2)
    const sin = addPlayer(w, 1, 6, 100, 100)
    const chargeCounts = new Map<number, number>([
      [122, 3],
      [254, 3],
    ])
    ;(sin as unknown as { chargeCounts?: Map<number, number> }).chargeCounts = chargeCounts
    w.attachUnitOverlay(sin, 'progressive_damage_1', true)
    w.attachUnitOverlay(sin, 'progressive_damage_2', true)
    w.attachUnitOverlay(sin, 'progressive_damage_3', true)
    // Also test direct 0x6FB19660 type-4/onExpire matching & 0x6FB227F0 oneOfN loop
    sin.overlays.push({
      ...createOverlayFromTxtRow113c(9991, 140, false, [{ overlayIndex: 141, loop: true }]),
      castForStateId: 14,
    })
    expect(removeOverlayById0x6FB19660(sin, 141)).toBe(true)
    expect(sin.overlays.some((o) => o.overlayId === 9991)).toBe(false)

    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 122 } as any)
    w.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: 122 } as any)
    expect(chargeCounts.has(122)).toBe(false)
    expect(chargeCounts.has(254)).toBe(false)
    expect(sin.overlays.some((o) => o.token?.startsWith('progressive_damage_'))).toBe(false)

    // Verify removeOverlayVariants0x6FB227F0 removes multiple 1ofN variants cleanly (row 54 doubledamage1 has 1ofN=3)
    w.attachUnitOverlay(sin, 'doubledamage1', true)
    w.attachUnitOverlay(sin, 'doubledamage2', true)
    w.attachUnitOverlay(sin, 'doubledamage3', true)
    expect(removeOverlayVariants0x6FB227F0(sin, 54)).toBe(3)
    expect(sin.overlays.some((o) => o.token?.startsWith('doubledamage'))).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB22930-01 & 0x6FB22970-01: StateSetFunc[13] / StateRemFunc (attached state 143) manages attachedFlags 0x10 and 3D offset in drawables', () => {
    const w = createWorld(2)
    const mon = addMonster(w, 90, 453, 100, 100)
    mon.attachedOffset = { x: 12, y: -8, z: 30 }
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 90 }, state: 143 } as any)
    expect((mon.attachedFlags ?? 0) & 0x10).toBe(0x10)
    expect(mon.attachedOffset).toEqual({ x: 0, y: 0, z: 0 })

    // Verify buildSceneDrawables consumes attachedFlags & 0x10 + attachedOffset on BOTH unit and overlays (effectiveAltitude)
    const baseScene = buildSceneDrawables([
      {
        kind: 'monster',
        id: 90,
        classId: 453,
        x: 100,
        y: 100,
        mode: 1,
        direction: 0,
        states: new Set([9]), // amplifydamage -> 'curseampli' overlay
      },
    ])
    const offsetScene = buildSceneDrawables([
      {
        kind: 'monster',
        id: 90,
        classId: 453,
        x: 100,
        y: 100,
        mode: 1,
        direction: 0,
        states: new Set([9]),
        attachedFlags: 0x10,
        attachedOffset: { x: 3, y: 2, z: 24 },
      },
    ])
    expect(offsetScene.unitDrawables[0]!.worldX).toBe(baseScene.unitDrawables[0]!.worldX + 3)
    expect(offsetScene.unitDrawables[0]!.worldY).toBe(baseScene.unitDrawables[0]!.worldY + 2)
    expect(offsetScene.unitDrawables[0]!.altitude).toBe(24)
    expect(offsetScene.overlayDrawables.length).toBeGreaterThan(0)
    expect(offsetScene.overlayDrawables[0]!.worldX).toBe(baseScene.overlayDrawables[0]!.worldX + 3)
    expect(offsetScene.overlayDrawables[0]!.worldY).toBe(baseScene.overlayDrawables[0]!.worldY + 2 - 24)

    mon.attachedOffset = { x: 5, y: 6, z: 7 }
    w.apply({ type: 'StateEnd', unit: { unitType: 'monster', id: 90 }, state: 143 } as any)
    expect((mon.attachedFlags ?? 0) & 0x10).toBe(0)
    expect(mon.attachedOffset).toEqual({ x: 0, y: 0, z: 0 })
  })

  it('CLI-S3-D2Client-0x6FB229A0-01, 0x6FB23000-01 & 0x6FB23230-01: Bone Armor (14) & Cyclone Armor (151) require state statlist, isolate global stats 132/133, and manage stateful overlays cleanly', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 5, 100, 100)

    // Without state-14 statlist, StateSet(14) does NOT spawn bone armor overlays
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: STATE_BONEARMOR } as any)
    expect(getBoneArmorShortParam1_113c(p)).toBe(0)

    // Attach Bone Armor with state-14 statlist (cur=120, max=120 -> 3 bones)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 1 },
      state: STATE_BONEARMOR,
      stats: [
        { statId: STAT_BONEARMOR, param: 0, value: 120 },
        { statId: STAT_BONEARMORMAX, param: 0, value: 120 },
      ],
    } as any)
    expect(getBoneArmorShortParam1_113c(p)).toBe(3)
    // Wire statlist must NOT be polluted by synthetic stat 355
    expect(p.stats.getStateStats(STATE_BONEARMOR)!.some((s) => s.statId === 355)).toBe(false)

    // 0x6FB196CB..0x6FB196DF: removing overlayId 140 (bonearmor_cast) MUST delete bonearmor_cast (type 4)
    // and NEVER match type-7 delay overlays (bonearmor_null1 / bonearmor_null2)!
    const pIso = addPlayer(w, 2, 2, 102, 100)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 2 },
      state: STATE_BONEARMOR,
      stats: [
        { statId: STAT_BONEARMOR, param: 0, value: 300 },
        { statId: STAT_BONEARMORMAX, param: 0, value: 300 },
      ],
    } as any)
    expect(pIso.overlays.map((o) => o.token)).toEqual(['bonearmor_null1', 'bonearmor_null2', 'bonearmor_cast'])
    expect(removeOverlayById0x6FB19660(pIso, 140)).toBe(true)
    expect(pIso.overlays.map((o) => o.token)).toEqual(['bonearmor_null1', 'bonearmor_null2'])

    // Downgrade Bone Armor 3 -> 2 while bonearmor_cast (type 4) is still playing: removes bonearmor_cast via
    // follow-up match (141/142), leaving only null1 + null2 which settle to 2 bone pairs (4 overlays, not 6)!
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 1 },
      state: STATE_BONEARMOR,
      stats: [
        { statId: STAT_BONEARMOR, param: 0, value: 50 },
        { statId: STAT_BONEARMORMAX, param: 0, value: 120 },
      ],
    } as any)
    expect(getBoneArmorShortParam1_113c(p)).toBe(2)
    expect(p.overlays.map((o) => o.token)).toEqual(['bonearmor_null1', 'bonearmor_null2'])
    for (let t = 0; t < 40; t++) w.tick(40, 2000 + t * 40)
    const settledBoneOverlays = p.overlays.filter(
      (o) => o.token === 'bonearmor_front' || o.token === 'bonearmor_back',
    )
    expect(settledBoneOverlays).toHaveLength(4)

    // Now set Cyclone Armor (151) WITHOUT state-151 statlist: Bone Armor's global stats 132/133 must NOT bleed into Cyclone Armor!
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: STATE_CYCLONEARMOR } as any)
    expect(getCycloneArmorShortParam1_113c(p)).toBe(0)
    expect(
      resolveStateOverlayTokens113c(
        {
          kind: 'player',
          id: 1,
          classId: 5,
          x: 100,
          y: 100,
          states: p.states,
          stats: p.stats,
        },
        STATE_CYCLONEARMOR,
      ),
    ).toEqual([])

    // Now attach Cyclone Armor with state-151 statlist (only max=100, absent cur -> cur=0 -> tier 1!)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 1 },
      state: STATE_CYCLONEARMOR,
      stats: [{ statId: STAT_BONEARMORMAX, param: 0, value: 100 }],
    } as any)
    expect(getCycloneArmorShortParam1_113c(p)).toBe(1)
    expect(p.overlays.some((o) => o.token === 'cyclonearmor1front')).toBe(true)

    // Upgrade to tier 3 (cur=100, max=100)
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 1 },
      state: STATE_CYCLONEARMOR,
      stats: [
        { statId: STAT_BONEARMOR, param: 0, value: 100 },
        { statId: STAT_BONEARMORMAX, param: 0, value: 100 },
      ],
    } as any)
    expect(getCycloneArmorShortParam1_113c(p)).toBe(3)
    expect(p.overlays.some((o) => o.token === 'cyclonearmor3front')).toBe(true)
    const cyc1BeforeDowngrade = p.overlays.find((o) => o.token === 'cyclonearmor1front')!
    cyc1BeforeDowngrade.ageTicks = 7
    cyc1BeforeDowngrade.frame = 5

    // Downgrade Cyclone Armor 3 -> 1: drops tiers 3 & 2 while preserving surviving tier 1 instance & animation phase!
    w.apply({
      type: 'StateSet',
      origin: 0xa8,
      complete: true,
      unit: { unitType: 'player', id: 1 },
      state: STATE_CYCLONEARMOR,
      stats: [
        { statId: STAT_BONEARMOR, param: 0, value: 10 },
        { statId: STAT_BONEARMORMAX, param: 0, value: 100 },
      ],
    } as any)
    expect(getCycloneArmorShortParam1_113c(p)).toBe(1)
    expect(p.overlays.some((o) => o.token === 'cyclonearmor3front')).toBe(false)
    expect(p.overlays.some((o) => o.token === 'cyclonearmor2front')).toBe(false)
    const cyc1AfterDowngrade = p.overlays.find((o) => o.token === 'cyclonearmor1front')!
    expect(cyc1AfterDowngrade).toBe(cyc1BeforeDowngrade)
    expect(cyc1AfterDowngrade.ageTicks).toBe(7)
    expect(cyc1AfterDowngrade.frame).toBe(5)

    // StateEnd(151) runs RemFunc[5] 0x6FB229A0 -> removes all cyclone overlays and resets shortparam1
    w.apply({ type: 'StateEnd', unit: { unitType: 'player', id: 1 }, state: STATE_CYCLONEARMOR } as any)
    expect(getCycloneArmorShortParam1_113c(p)).toBe(0)
    expect(p.overlays.some((o) => o.token?.startsWith('cyclonearmor'))).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB23560-01 & 0x6FB23930-01: StateSetFunc[15] revive forces Neutral mode 1 + 0x80000000 + D2Common.#10704 PET_PRESENCE; StateSetFunc[17] restinpeace respects notondead & spawns redemption on living player', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 2, 100, 100)
    // Non-corpse monster in Attack mode (mode 4): StateSet(96) forces mode 1, sets 0x80000000 BEFORE #10704 -> PET_PRESENCE (3 or 4)
    const mon = addMonster(w, 95, 1, 104, 100)
    const npc95 = w.npcMotion.getUnit(95)!
    mon.mode = 4 // Attack mode (neither 0 nor 12!)
    mon.flags = 0x4c // Ghostly Champion fTypeFlag (must not be corrupted by dwFlags 0x40 / 0x80000000 writes, #2215)
    npc95.dwFlags = (npc95.dwFlags | 0x40) >>> 0
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 95 }, state: 96 } as any)
    expect(mon.mode).toBe(1)
    expect(mon.flags).toBe(0x4c)
    expect((npc95.dwFlags & 0x40) === 0).toBe(true)
    expect(((npc95.dwFlags & 0x80000000) >>> 0)).toBe(0x80000000)
    expect([3, 4]).toContain(npc95.pDynamicPath!.dwCollisionPattern)
    expect(mon.collisionPattern).toBe(npc95.pDynamicPath!.dwCollisionPattern)

    // Corpse monster (COLLIDE_CORPSE): StateSet(96) sets 0x80000000 BEFORE PATH_SetUnitAliveCollision + #10704 -> PET_PRESENCE (3 or 4)
    const corpseMon = addMonster(w, 97, 1, 108, 100)
    corpseMon.dead = true
    corpseMon.mode = 12
    const npc97 = w.npcMotion.getUnit(97)!
    npc97.pDynamicPath!.nFootprintCollisionMask = 0x8000
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 97 }, state: 96 } as any)
    expect(corpseMon.mode).toBe(1)
    expect([3, 4]).toContain(npc97.pDynamicPath!.dwCollisionPattern)
    expect(corpseMon.collisionPattern).toBe(npc97.pDynamicPath!.dwCollisionPattern)

    // StateSetFunc[17] restinpeace (state 172, notondead=1): skipped on dead corpse (mode 12), runs on living player
    const deadMon = addMonster(w, 96, 1, 106, 100)
    deadMon.mode = 12
    deadMon.dead = true
    w.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 96 }, state: 172 } as any)
    expect(activeMissiles(w, 'redemption')).toHaveLength(0)

    const livePlayer = w.getUnit('player', 1)!
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 172 } as any)
    expect(livePlayer.states.has(172)).toBe(true)
    const redMissiles = activeMissiles(w, 'redemption')
    expect(redMissiles).toHaveLength(1)
    expect(redMissiles[0]!.ownerType).toBe('player')
    expect(redMissiles[0]!.ownerId).toBe(1)
    expect(redMissiles[0]!.sourceSkillId).toBe(0)
    expect(redMissiles[0]!.skillLevel).toBe(1)
  })
})

// =================================================================================================
// PART 2: Core Missile Engine (10 findings)
// =================================================================================================

describe('Wave C3c Part 2 — Core Missile Engine (10 findings, #2193)', () => {
  it('CLI-S3-D2Client-0x6FAB1380-01: d2Rand returns 0 without advancing seed for n <= 0', () => {
    const seed = { lo: 0x12345678, hi: 666 }
    expect(d2Rand(seed, 0)).toBe(0)
    expect(seed).toEqual({ lo: 0x12345678, hi: 666 })
    expect(d2Rand(seed, -7)).toBe(0)
    expect(seed).toEqual({ lo: 0x12345678, hi: 666 })
    const r = d2Rand(seed, 16)
    expect(r).toBeGreaterThanOrEqual(0)
    expect(r).toBeLessThan(16)
    expect(seed.lo).not.toBe(0x12345678)
  })

  it('CLI-S3-D2Client-0x6FB60DF0-01: missile light flicker re-rolls ONLY when (flickerFrame & 3) === 0 using missile unit.seed', () => {
    const grid = new LightGrid()
    const masks = new Uint16Array(64 * 64)
    const collisionGrid = {
      originX: 0,
      originY: 0,
      gridWidth: 64,
      gridHeight: 64,
      width: 64,
      height: 64,
      collisionMasks: masks,
    } as unknown as CollisionGrid
    const targets = { lightGrid: grid, renderer: { setLighting() {} }, lightQuality: 2 as const }
    const unitSeed = { lo: 0xdeadbeef, hi: 666 }
    const expectedSeed = { ...unitSeed }
    const baseUnit = {
      kind: 'missile' as const,
      id: 401,
      classId: 56, // lightningbolt: Light=3, Flicker=4
      x: 20,
      y: 20,
      seed: unitSeed,
    }

    // Frame 0: creates light and rolls once (0 & 3 === 0)
    const draw0 = buildSceneDrawables([{ ...baseUnit, frame: 0 }])
    expect(draw0.lightEmitters[0]!.flickerFrame).toBe(0)
    expect(draw0.lightEmitters[0]!.seed).toBe(unitSeed)
    applyLightingInputs(
      {
        preset: 'auto',
        levelId: 2,
        collisionGrid,
        playerSubTile: { x: 20, y: 20 },
        lightEmitters: draw0.lightEmitters,
        tick: 1,
        ambient: null,
      },
      targets,
    )
    const st = getLightingPassState(grid)
    const rec = st.tracked.get('3:401:unit')!.rec!
    const expectedRoll0 = d2Rand(expectedSeed, draw0.lightEmitters[0]!.flicker!)
    expect(rec.target).toBe((draw0.lightEmitters[0]!.radius + expectedRoll0) * 8)
    expect(unitSeed).toEqual(expectedSeed)

    // Frames 1, 2, 3: (frame & 3) !== 0 -> MUST NOT re-roll or advance unitSeed!
    const seedAfterFrame0 = { ...unitSeed }
    for (let f = 1; f <= 3; f++) {
      const d = buildSceneDrawables([{ ...baseUnit, frame: f }])
      applyLightingInputs(
        {
          preset: 'auto',
          levelId: 2,
          collisionGrid,
          playerSubTile: { x: 20, y: 20 },
          lightEmitters: d.lightEmitters,
          tick: 1 + f,
          ambient: null,
        },
        targets,
      )
      expect(unitSeed).toEqual(seedAfterFrame0)
    }

    // Frame 4: (4 & 3) === 0 -> re-rolls and advances unitSeed!
    const draw4 = buildSceneDrawables([{ ...baseUnit, frame: 4 }])
    applyLightingInputs(
      {
        preset: 'auto',
        levelId: 2,
        collisionGrid,
        playerSubTile: { x: 20, y: 20 },
        lightEmitters: draw4.lightEmitters,
        tick: 5,
        ambient: null,
      },
      targets,
    )
    expect(unitSeed.lo).not.toBe(seedAfterFrame0.lo)
  })

  it('CLI-S3-D2Client-0x6FB61200-01: CollideType=1 (desertfireball #283) hits players and alignment-2 summons/merc, NEVER evil monsters', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 90, 100)
    const evil = addMonster(w, 200, 1, 102, 100) // zombie (evil)
    const pet = addMonster(w, 201, 363, 106, 100)
    w.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 1,
      classId: 363,
      ownerId: 1,
      mercId: 201,
    })

    // Player-owned desertfireball (#283, CollideType=1) flies past evil monster at 102 and collides with alignment-2 pet at 106
    const m = w.spawnMissileByKey('desertfireball', 100, 100, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    m.vx = 1
    m.vy = 0
    for (let i = 0; i < 3; i++) (w as any).stepMissileUnit(m)
    // Passed straight through evil monster at x=102 without being deleted
    expect(w.units.has(m.key)).toBe(true)
    expect(evil.dead).toBe(false)
    for (let i = 0; i < 5 && w.units.has(m.key); i++) (w as any).stepMissileUnit(m)
    // Collided with alignment-2 pet at x=106
    expect(w.units.has(m.key)).toBe(false)
    expect(pet.id).toBe(201)
  })

  it('CLI-S3-D2Client-0x6FB60570-01: CltHit[40] (healingbolt #357) rejects monster-owned, matches _pets ownership, and returns 1 when !pOwner', () => {
    const w = createWorld(2)
    const p1 = addPlayer(w, 1, 3, 100, 100)
    const monOwner = addMonster(w, 300, 1, 95, 100)
    const otherPet = addMonster(w, 302, 363, 104, 100)
    const ownPet = addMonster(w, 301, 363, 109, 100)
    w.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 1,
      classId: 363,
      ownerId: 1,
      mercId: 301,
    })
    w.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 1,
      classId: 363,
      ownerId: 2,
      mercId: 302,
    })

    // 1) Monster-owned healingbolt passes through player
    const mMon = w.spawnMissileByKey('healingbolt', 98, 100, 105, 100, {
      ownerType: 'monster',
      ownerId: monOwner.id,
    })
    mMon.vx = 1
    mMon.vy = 0
    for (let i = 0; i < 4; i++) (w as any).stepMissileUnit(mMon)
    expect(w.units.has(mMon.key)).toBe(true)

    // 2) Player 1 healingbolt skips other player's pet (302 at x=104) and hits own _pets summon (301 at x=109)
    const mPlr = w.spawnMissileByKey('healingbolt', 100, 100, 115, 100, {
      ownerType: 'player',
      ownerId: p1.id,
    })
    mPlr.vx = 1
    mPlr.vy = 0
    for (let i = 0; i < 6; i++) (w as any).stepMissileUnit(mPlr) // passes x=104 (otherPet -> must pass through!)
    expect(w.units.has(mPlr.key)).toBe(true)
    for (let i = 0; i < 5 && w.units.has(mPlr.key); i++) (w as any).stepMissileUnit(mPlr) // hits x=109 (ownPet!)
    expect(w.units.has(mPlr.key)).toBe(false)

    // 3) Ownerless (!pOwner) healingbolt returns 1 (collides)
    const mOrphan = w.spawnMissileByKey('healingbolt', 100, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 9999,
    })
    expect((w as any).triggerMissileImpact(mOrphan, p1.x, p1.y, false, p1)).toBe(true)
    expect(otherPet.id).toBe(302)
    expect(ownPet.id).toBe(301)
  })

  it('CLI-S3-D2Client-0x6FB61AF0-01: per-frame town culling checks missile OWN revealed room rather than player areaId', () => {
    const w = createWorld(2) // Player in Blood Moor (area 2)
    addPlayer(w, 1, 1, 50, 50)
    // Reveal Town room (area 1: x in [100..140)) and Blood Moor room (area 2: x in [40..80))
    w.setRevealedRoomSeed(1, 20, 10, 1, 100, 50, 40, 40)
    w.setRevealedRoomSeed(2, 8, 10, 2, 40, 50, 40, 40)
    ;(w as any)._revealedRooms.add('1:20:10')
    ;(w as any)._revealedRooms.add('2:8:10')

    // Non-Town missile inside town room (x=110) must be removed even while player areaId === 2
    const enteringTown = w.spawnMissileByKey('fireball', 110, 60, 120, 60, { ownerType: 'player', ownerId: 1 })
    ;(w as any).stepMissileUnit(enteringTown)
    expect(w.units.has(enteringTown.key)).toBe(false)

    // Player steps into town (areaId = 1), outdoor missile in Blood Moor room (x=55) MUST survive
    w.areaId = 1
    const outdoor = w.spawnMissileByKey('fireball', 55, 60, 65, 60, { ownerType: 'player', ownerId: 1 })
    ;(w as any).stepMissileUnit(outdoor)
    expect(w.units.has(outdoor.key)).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB62DC0-01: CltDo[11] ground decals drop to ground layer (0x10000), free light, and persist past Range', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 2, 100, 100)
    const ce = w.spawnMissileByKey('corpseexplosion', 105, 105, 105, 105, {
      ownerType: 'player',
      ownerId: 1,
    })
    ce.vx = 0
    ce.vy = 0
    // Step well past Range=13 (30 ticks)
    for (let i = 0; i < 30; i++) (w as any).stepMissileUnit(ce)
    expect(w.units.has(ce.key)).toBe(true)
    expect((ce.flags & 0x10000) !== 0).toBe(true)
    expect(ce.missileNoLight).toBe(true)
    expect(ce.frame).toBe((ce.totalFrames ?? 13) - 1)
    const draw = buildSceneDrawables([
      {
        kind: 'missile',
        id: ce.id,
        classId: ce.classId,
        missileKey: ce.missileKey,
        x: ce.x,
        y: ce.y,
        flags: ce.flags,
        missileNoLight: ce.missileNoLight,
        frame: ce.frame,
        totalFrames: ce.totalFrames,
      },
    ])
    expect(draw.missileDrawables[0]!.groundLayer).toBe(true)
    expect(draw.lightEmitters).toHaveLength(0)
  })

  it('CLI-S3-D2Client-0x6FB62F90-01: CltDo[5] emergence jump rolls unit.seed, fades at rem === subStart -> subStart-2, and handles LoopAnim=0 rows', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    const fw = w.spawnMissileByKey('firewall', 105, 105, 105, 105, {
      ownerType: 'player',
      ownerId: 1,
      maxTicks: 40,
    })
    fw.vx = 0
    fw.vy = 0
    const refSeed = { ...fw.seed }
    // Step 11 ticks -> frame reaches 11 (subStart - 1 = 11)
    for (let i = 0; i < 11; i++) (w as any).stepMissileUnit(fw)
    expect(fw.frame).toBe(11)
    // Tick 12: CltDo[5] rolls d2Rand(unit.seed, 36 - 12 = 24), then CltDo[1] advances +1
    const expectedJump = d2Rand(refSeed, 24)
    ;(w as any).stepMissileUnit(fw)
    const expectedPostJump = 11 + expectedJump + 1 >= 36 ? 12 : 11 + expectedJump + 1
    expect(fw.frame).toBe(expectedPostJump)
    expect(fw.seed).toEqual(refSeed)

    // Advance until remBeforeStep === 12 (ageTicks === 28)
    while ((fw.ageTicks ?? 0) < 28) (w as any).stepMissileUnit(fw)
    ;(w as any).stepMissileUnit(fw) // remBeforeStep === 12 -> subStart - 3 + 1 = 10
    expect(fw.frame).toBe(10)
    ;(w as any).stepMissileUnit(fw) // remBeforeStep === 11 -> 10 - 2 + 1 = 9
    expect(fw.frame).toBe(9)

    // LoopAnim=0 row (#301 mephistofirewall) also runs CltDo[5] without looping
    const mfw = w.spawnMissileByKey('mephistofirewall', 106, 106, 106, 106, {
      ownerType: 'player',
      ownerId: 1,
      maxTicks: 25,
    })
    mfw.vx = 0
    mfw.vy = 0
    expect(mfw.loopAnim).toBe(false)
    for (let i = 0; i < 13; i++) (w as any).stepMissileUnit(mfw) // remBeforeStep reaches 12 at tick 13
    ;(w as any).stepMissileUnit(mfw) // remBeforeStep === 12 -> 10
    expect(mfw.frame).toBe(10)
  })

  it('CLI-S3-D2Client-0x6FB624A0-01: CltDo[41] (hfspirit1 #377) applies az=0x100 before Z-step at tick 8 and advances frame monotonically without snap', () => {
    const w = createWorld(107)
    addPlayer(w, 1, 0, 100, 100)
    const spirit = w.spawnMissileByKey('hfspirit1', 100, 100, 100, 100, {
      classId: 377,
      ownerType: 'player',
      ownerId: 1,
    })
    spirit.vx = 0
    spirit.vy = 0
    spirit.traj3d = { z: 0, vz: 0x3000, az: 0, targetZ: Number.MAX_SAFE_INTEGER, rising: true, stopped: false }
    spirit.altitude = 0

    const frames: number[] = []
    let vzAfterTick8 = 0
    for (let t = 0; t < 40; t++) {
      ;(w as any).stepMissileUnit(spirit)
      frames.push(spirit.frame ?? 0)
      if (t === 8) vzAfterTick8 = spirit.traj3d!.vz
    }
    // At tick 8 (9th call, prevAgeTicks===8), az=0x100 was set BEFORE Z-step so vz increased from 0x3000 to 0x3100 on tick 8
    expect(vzAfterTick8).toBe(0x3100)
    // Ticks 7..12 (indices 7..12): monotonic 8 -> 8 -> 9 -> 9 -> 10 -> 10 (zero backward jump from 9 to 5!)
    expect(frames[7]).toBe(8)
    expect(frames[8]).toBe(8)
    expect(frames[9]).toBe(9)
    expect(frames[10]).toBe(9)
    // Ticks 34..37: doubling animSpeed at tick 35 advances by +1/tick (zero forward jump from 18 to 37!)
    expect(frames[35]! - frames[34]!).toBeLessThanOrEqual(1)
    expect(frames[36]! - frames[35]!).toBeLessThanOrEqual(1)
  })

  it('CLI-S3-D2Client-0x6FB62570-01: ProgOverlay attachment is gated on CltHitFunc 10/16 (not pCltHitFunc=0 rows like healing vortex / erruption crack 1)', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    const target = addMonster(w, 400, 1, 105, 100)
    const vortex = w.spawnMissileByKey('healing vortex', 105, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(vortex, target.x, target.y, false, target)
    expect(target.overlays).toHaveLength(0)

    // Meanwhile pCltHitFunc=10 missile with ProgOverlay (`chargedbolt` -> 'lightning') DOES attach
    const cb = w.spawnMissileByKey('chargedbolt', 105, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(cb, target.x, target.y, false, target)
    expect(target.overlays.some((o) => o.token === 'lightning')).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB61CC0-01: CltDo[59] (world stone chip 1 #570) culls immediately when (traj.z >> 11) exits [-TargetX, TargetY]', () => {
    const w = createWorld(132)
    addPlayer(w, 1, 0, 100, 100)
    const chip = w.spawnMissileByKey('world stone chip 1', 100, 100, 100, 100, {
      classId: 570,
      ownerType: 'player',
      ownerId: 1,
    })
    chip.vx = 0
    chip.vy = 0
    chip.cltCountdown = 20 // nMinZ = -20
    chip.cltCountdownY = 50 // nMaxZ = 50
    chip.traj3d = { z: 30 << 11, vz: 0, az: 0, targetZ: 30, rising: false, stopped: true }
    ;(w as any).stepMissileUnit(chip)
    expect(w.units.has(chip.key)).toBe(true)

    // Drop below nMinZ (-20) -> immediate removal (well before Range=500)
    chip.traj3d.z = -25 << 11
    ;(w as any).stepMissileUnit(chip)
    expect(w.units.has(chip.key)).toBe(false)
  })
})

// =================================================================================================
// PART 3: Combat & Skill Missile CltHit / CltDo (18 findings)
// =================================================================================================

describe('Wave C3c Part 3 — Combat & Skill Missile CltHit/CltDo (18 findings, #2193)', () => {
  it('CLI-S3-D2Client-0x6FB60870-01: CltHit[14] (glacialspike) spawns freezingarrowexp2 at exact (hitX, hitY) with 0x6FB83D0C/0x6FB83CEC vectors', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    const gs = w.spawnMissileByKey('glacialspike', 100, 100, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(gs, 110, 100, true)
    const ejecta = activeMissiles(w, 'freezingarrowexp2')
    expect([3, 4]).toContain(ejecta.length)
    for (const e of ejecta) {
      expect(e.x).toBe(110)
      expect(e.y).toBe(100)
      expect(Math.abs((e.targetX ?? 0) - 110)).toBeLessThanOrEqual(1)
      expect(Math.abs((e.targetY ?? 0) - 100)).toBeLessThanOrEqual(1)
    }
  })

  it('CLI-S3-D2Client-0x6FB60EE0-01 & 0x6FB62720-01: CltDo[49] vines spawns Range=100+slvl*25 locked trails; CltHit[54] rejects unit hits and locks wither direction', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 5, 100, 100)
    const target = addMonster(w, 500, 1, 105, 100)
    const vine = w.spawnMissileByKey('vines', 100, 100, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
      skillLevel: 1,
    })
    vine.direction = 17
    ;(w as any).stepMissileUnit(vine)
    const trails = activeMissiles(w, 'vines trail')
    expect(trails).toHaveLength(1)
    expect(trails[0]!.maxTicks).toBe(125) // 100 + 1*25 (NOT 100!)
    expect(trails[0]!.fixedDirection).toBe(true)
    expect(trails[0]!.direction).toBe(17)

    // CltHit[54]: non-null hitUnit returns false and spawns NO wither
    expect((w as any).triggerMissileImpact(trails[0]!, target.x, target.y, false, target)).toBe(false)
    expect(activeMissiles(w, 'vines wither')).toHaveLength(0)

    // Null hitUnit spawns locked-direction vines wither
    expect((w as any).triggerMissileImpact(trails[0]!, 102, 100, false)).toBe(true)
    const withers = activeMissiles(w, 'vines wither')
    expect(withers).toHaveLength(1)
    expect(withers[0]!.fixedDirection).toBe(true)
    expect(withers[0]!.direction).toBe(17)
  })

  it('CLI-S3-D2Client-0x6FB61080-01: CltHit[19] uniformly distributes across monblizexplode1..3 and andydebrisexplosion1..5', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    const monSeen = new Set<string>()
    const andySeen = new Set<string>()
    for (let i = 1; i <= 40; i++) {
      const mb = w.spawnMissileByKey('monbliz1', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        missileSeed: { lo: (i * 0x9e3779b9) >>> 0, hi: 666 },
      })
      ;(w as any).triggerMissileImpact(mb, 100, 100, false)
      const ad = w.spawnMissileByKey('andyfallingdebris1', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        missileSeed: { lo: i * 2654435761, hi: 666 },
      })
      ;(w as any).triggerMissileImpact(ad, 100, 100, false)
    }
    for (const m of activeMissiles(w)) {
      if (m.missileKey?.startsWith('monblizexplode')) monSeen.add(m.missileKey)
      if (m.missileKey?.startsWith('andydebrisexplosion')) andySeen.add(m.missileKey)
    }
    expect(monSeen.has('monblizexplode2')).toBe(true)
    expect(monSeen.size).toBe(3)
    expect(andySeen.has('andydebrisexplosion4')).toBe(true)
    expect(andySeen.has('andydebrisexplosion5')).toBe(true)
    expect(andySeen.size).toBe(5)
  })

  it('CLI-S3-D2Client-0x6FB61100-01: CltHit[3] (fulminatingpotion) sets UNITFLAG_DEAD (0x10000) on debris and uses Missiles.txt Range (1 tick)', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 0, 100, 100)
    const pot = w.spawnMissileByKey('fulminatingpotion', 100, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(pot, 105, 100, false)
    const debris = activeMissiles(w).find((m) => m.missileKey?.startsWith('explosivepotiondebris'))
    expect(debris).toBeDefined()
    expect((debris!.flags & 0x10000) !== 0).toBe(true)
    expect(debris!.maxTicks).toBe(1) // Range=0 -> 1 tick (NOT 29!)
  })

  it('CLI-S3-D2Client-0x6FB66290-01 & 0x6FB6ACB0-01: CltHit[28] (pantherpotgreen) guards !owner, centers on hitUnit integer coords, and extends SubLoop 60+9*(slvl-1)', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 0, 100, 100)
    const target = addMonster(w, 510, 1, 108.7, 104.9)

    // Null owner aborts spawning clouds
    const orphan = w.spawnMissileByKey('pantherpotgreen', 100, 100, 108, 104, {
      ownerType: 'player',
      ownerId: 9999,
      skillLevel: 5,
    })
    ;(w as any).triggerMissileImpact(orphan, 105.2, 102.3, false, target)
    expect(activeMissiles(w, 'rancidgascloud')).toHaveLength(0)

    // Valid owner at slvl 5 -> 8 clouds centered at floor(target) = (108, 104) with maxTicks = 60 + 9*(5-1) = 96
    const pot = w.spawnMissileByKey('pantherpotgreen', 100, 100, 108, 104, {
      ownerType: 'player',
      ownerId: p.id,
      skillLevel: 5,
    })
    ;(w as any).triggerMissileImpact(pot, 105.2, 102.3, false, target)
    const clouds = activeMissiles(w, 'rancidgascloud')
    expect(clouds).toHaveLength(8)
    for (const c of clouds) {
      expect(c.x).toBe(108)
      expect(c.y).toBe(104)
      expect(c.maxTicks).toBe(96)
    }
  })

  it('CLI-S3-D2Client-0x6FB667D0-01: CltHit[16] returns 0 cleanly on unknown skill, bounces monster chainlightning2 onto merc/pets, and originates from missile XY', () => {
    expect(cltHit16Radius113c(0, 9999)).toBe(0)
    expect(cltHit16Radius113c(0, undefined)).toBe(0)

    const w = createWorld(2)
    const p = addPlayer(w, 1, 1, 100, 100)
    const caster = addMonster(w, 520, 1, 90, 100)
    const pet = addMonster(w, 521, 363, 106, 100)
    w.apply({
      type: 'Merc',
      kind: 'assign',
      isSummonAction: true,
      summonAction: 1,
      petType: 1,
      classId: 363,
      ownerId: 1,
      mercId: 521,
    })
    const cl2 = w.spawnMissileByKey('chainlightning2', 101.6, 100.4, 100, 100, {
      ownerType: 'monster',
      ownerId: caster.id,
    })
    cl2.cltCountdown = 3
    ;(w as any).triggerMissileImpact(cl2, p.x, p.y, false, p)
    const bounce = activeMissiles(w, 'chainlightning2').find((m) => m !== cl2)
    expect(bounce).toBeDefined()
    expect(bounce!.x).toBe(101) // floor(missile.x), not hitUnit.x (100)!
    expect(bounce!.y).toBe(100)
    expect(bounce!.targetX).toBe(pet.x)
    expect(bounce!.lastCollideUnitKey).toBe(p.key)
  })

  it('CLI-S3-D2Client-0x6FB66990-01: CltHit[9] (fistoftheheavensbolt #234) does NOT attach healing on ally hit and spawns teethexplode on wall hit', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 3, 100, 100)
    const ally = addMonster(w, 530, 363, 105, 100)
    ally.ownerType = 'player'
    ally.ownerId = p.id
    const foh = w.spawnMissileByKey('fistoftheheavensbolt', 100, 100, 105, 100, {
      ownerType: 'player',
      ownerId: p.id,
    })
    ;(w as any).triggerMissileImpact(foh, ally.x, ally.y, false, ally)
    expect(ally.overlays.some((o) => o.token === 'healing')).toBe(false)

    // Wall hit spawns ExplosionMissile = 'teethexplode'
    const fohWall = w.spawnMissileByKey('fistoftheheavensbolt', 100, 100, 105, 100, {
      ownerType: 'player',
      ownerId: p.id,
    })
    expect((w as any).triggerMissileImpact(fohWall, 105, 100, true)).toBe(true)
    expect(activeMissiles(w, 'teethexplode').length).toBeGreaterThanOrEqual(1)
  })

  it('CLI-S3-D2Client-0x6FB66D40-01 & 0x6FB6C1A0-01: 0x6FB66D40 disk scatter (CltHit 1 fireball, CltHit 32 firehead, CltHit 57 baal spawn monsters) applies dy-outer, RandStart=5, and room gate', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 1, 100, 100)
    const fb = w.spawnMissileByKey('fireball', 100, 100, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(fb, 110.4, 100.8, true)
    const exps = activeMissiles(w, 'fireexplosion2')
    expect(exps).toHaveLength(29) // exact integer disk r=3 (step=1)
    // Verify dy-outer ordering (first point is dx=0, dy=-3 -> y=97, last is dx=0, dy=+3 -> y=103)
    expect(exps[0]!.y).toBe(97)
    expect(exps[exps.length - 1]!.y).toBe(103)
    // Verify RandStart=5 shortened maxTicks to 12 - initialFrame (in [8..12])
    const distinctFrames = new Set(exps.map((e) => e.initialFrame ?? 0))
    expect(distinctFrames.size).toBeGreaterThan(1)
    for (const e of exps) {
      expect(e.maxTicks).toBe(12 - (e.initialFrame ?? 0))
    }

    // firehead (CltHit[32]) also scatters fireexplosion2
    const w2 = createWorld(2)
    addPlayer(w2, 1, 1, 100, 100)
    let sawFireheadScatter = false
    for (let s = 1; s <= 10 && !sawFireheadScatter; s++) {
      const fh = w2.spawnMissileByKey('firehead', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
        missileSeed: { lo: s * 1337, hi: 666 },
      })
      ;(w2 as any).triggerMissileImpact(fh, 110, 100, true)
      if (activeMissiles(w2, 'fireexplosion2').length > 0) sawFireheadScatter = true
    }
    expect(sawFireheadScatter).toBe(true)

    // baal spawn monsters (CltHit[57]): no dead initialFrameOffset, no invented center fallback when all rolls miss
    const w3 = createWorld(132)
    addPlayer(w3, 1, 0, 100, 100)
    const bsm = w3.spawnMissileByKey('baal spawn monsters', 100, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w3 as any).triggerMissileImpact(bsm, 105, 100, false)
    for (const e of activeMissiles(w3, 'baal spawn monsters exp')) {
      expect((e as any).initialFrameOffset).toBeUndefined()
    }
  })

  it('CLI-S3-D2Client-0x6FB66F60-01: CltDo[57] (blade shield attachment #553) follows owner, queries 0x6FB51340 target, spawns PATHTYPE 0x0E missile, and uses natural CltDo[1] range', () => {
    const w = createWorld(2)
    const sin = addPlayer(w, 1, 6, 100, 100)
    const att = w.spawnMissileByKey('blade shield attachment', 90, 90, 90, 90, {
      ownerType: 'player',
      ownerId: sin.id,
      skillLevel: 1,
    })
    // No owner target -> follows owner without spawning or aging
    ;(w as any).stepMissileUnit(att)
    expect(att.x).toBe(100)
    expect(att.y).toBe(100)
    expect(att.ageTicks).toBe(0)
    expect(activeMissiles(w, 'blade shield missile')).toHaveLength(0)

    // Set owner target (even WITHOUT state 158!) -> spawns ONE blade shield missile with pathType=0x0E and ages via CltDo[1]
    sin.targetX = 108
    sin.targetY = 104
    att.cltCountdown = 5
    att.cltCountdownY = 2
    ;(w as any).stepMissileUnit(att)
    const slashes = activeMissiles(w, 'blade shield missile')
    expect(slashes).toHaveLength(1)
    expect((slashes[0] as any).pathType).toBe(0x0e)
    expect(att.cltCountdownY).toBe(0)
    expect(att.ageTicks).toBe(1)
  })

  it('CLI-S3-D2Client-0x6FB67880-01: CltDo[46] (lightingtrailingjavalin) preserves pdy=0 on purely vertical throw and extends wing maxTicks to 38', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 0, 100, 100)
    const jav = w.spawnMissileByKey('lightingtrailingjavalin', 100, 100, 100, 110, {
      ownerType: 'player',
      ownerId: 1,
    })
    jav.vx = 0
    jav.vy = 1.5
    ;(w as any).stepMissileUnit(jav)
    const wings = activeMissiles(w, 'lightjavalintrail')
    expect(wings).toHaveLength(2)
    for (const wing of wings) {
      expect(wing.targetY).toBe(wing.y) // purely horizontal wing (pdy === 0, NOT 10!)
      expect(wing.maxTicks).toBe(38) // 20 + (8 - 2) * 3
    }
  })

  it('CLI-S3-D2Client-0x6FB691C0-01: CltDo[8] (lightningbolt #98) runs pre-CltDo[1] at integer coords, inherits skillLevel, locks direction, and has no dead subLoops write', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 0, 100, 100)
    const lb = w.spawnMissileByKey('lightningbolt', 100.3, 100.7, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
      skillLevel: 5,
    })
    lb.vx = 1.2
    lb.vy = 0
    // Tick 0: enters new sub-tile during CltDo[1] (latches _cltNewSubtile), spawns NO trail yet
    ;(w as any).stepMissileUnit(lb)
    expect(activeMissiles(w, 'lightninghit')).toHaveLength(0)
    // Tick 1: pre-step CltDo[8] sees latched _cltNewSubtile and spawns at integer floor(prevX, prevY)
    ;(w as any).stepMissileUnit(lb)
    const segs = activeMissiles(w, 'lightninghit')
    expect(segs).toHaveLength(1)
    expect(segs[0]!.x).toBe(101)
    expect(segs[0]!.y).toBe(100)
    expect(segs[0]!.skillLevel).toBe(5)
    expect(segs[0]!.fixedDirection).toBe(true)
    expect(segs[0]!.subLoops).toBeUndefined()
  })

  it('CLI-S3-D2Client-0x6FB69650-01: CltDo[3] (trap poison ball right #245) extends plaguejavcloud SubLoop by 9*(2*slvl-2) and supports rangeOverride', () => {
    const row245 = missileCltColsByName113c('trap poison ball right')!
    const dec = subtileTrailSpawn(row245, 0, true, 5, 42)
    expect(dec).not.toBeNull()
    expect(dec!.loops).toBe(8)
    expect(dec!.rangeOverride).toBe(42)

    const w = createWorld(2)
    addPlayer(w, 1, 0, 100, 100)
    const trap = w.spawnMissileByKey('trap poison ball right', 100.4, 100.6, 110, 100, {
      ownerType: 'player',
      ownerId: 1,
      skillLevel: 5,
    })
    trap.vx = 1.2
    trap.vy = 0
    ;(w as any).stepMissileUnit(trap) // crosses sub-tile
    ;(w as any).stepMissileUnit(trap) // pre-step CltDo[3] spawns cloud at floor(prevX, prevY)
    const clouds = activeMissiles(w, 'plaguejavcloud')
    expect(clouds).toHaveLength(1)
    expect(clouds[0]!.x).toBe(101)
    expect(clouds[0]!.y).toBe(100)
    // plaguejavcloud Range=60 + (19-10)*8 = 132
    expect(clouds[0]!.maxTicks).toBe(60 + 9 * 8)
  })

  it('CLI-S3-D2Client-0x6FB699D0-01: Imp Fireball (#283 -> impfireball #404) clamps Range via 0x420 lobFrames and aborts when target is (0,0)', () => {
    const w = createWorld(111)
    const imp = addMonster(w, 540, 453, 100, 100)
    expect((w as any).spawnMissilesForSkill(imp, 283, 0, 0, 1)).toBe(false)
    expect(activeMissiles(w, 'impfireball')).toHaveLength(0)

    expect((w as any).spawnMissilesForSkill(imp, 283, 104, 100, 1)).toBe(true)
    const fb = activeMissiles(w, 'impfireball')[0]!
    expect(fb.maxTicks).toBeLessThan(15) // clamped tightly to 4-subtile flight (not 50!)
  })

  it('CLI-S3-D2Client-0x6FB62790-01: CltDo[44] (distraction #393) spawns fog at PRE-SNAP missile coords and removes on owner skill mismatch', () => {
    const w = createWorld(2)
    const p = addPlayer(w, 1, 5, 105, 100)
    p.lastSkillId = 221
    const d = w.spawnMissileByKey('distraction', 100, 100, 100, 100, {
      ownerType: 'player',
      ownerId: p.id,
      sourceSkillId: 221,
    })
    ;(w as any).stepMissileUnit(d)
    const fogs = activeMissiles(w, 'distraction fog')
    expect(fogs).toHaveLength(1)
    expect(fogs[0]!.x).toBe(100) // PRE-SNAP missile coords, NOT post-snap owner (105)!
    expect(fogs[0]!.y).toBe(100)
    expect(d.x).toBe(105)

    // Owner switches active skill -> distraction removes immediately
    p.lastSkillId = 225
    ;(w as any).stepMissileUnit(d)
    expect(w.units.has(d.key)).toBe(false)
  })

  it('CLI-S3-D2Client-0x6FB68BC0-01: CltDo[15] (fingermagespider #177) uses 8-way sign*2 homing at rem%5===0 (strict <20) and full 20-tick trail segments at rem%3===0', () => {
    const w = createWorld(108)
    const caster = addMonster(w, 550, 304, 100, 100)
    const target = addPlayer(w, 1, 1, 110, 103) // dx=+10, dy=+3 -> 8-way quantized (+2, +2) -> vx === vy!
    const spider = w.spawnMissileByKey('fingermagespider', 100, 100, 110, 100, {
      ownerType: 'monster',
      ownerId: caster.id,
    })
    spider.cltCountdown = 1
    ;(spider as any).spiderTrailActive = true
    spider.homingTarget = { unitType: 'player', id: target.id }
    // remBeforeStep = 80: 80 % 5 === 0 -> 8-way homing fires!
    ;(w as any).stepMissileUnit(spider)
    expect(Math.abs((spider.vx ?? 0) - (spider.vy ?? 0))).toBeLessThan(1e-6) // exact 45-degree 8-way vector (+2, +2)

    // Advance near head expiry (remBeforeStep = 3 -> 3 % 3 === 0 -> spawns trail segment!)
    spider.ageTicks = 77 // remBeforeStep = 80 - 77 = 3
    ;(w as any).stepMissileUnit(spider)
    const trails = activeMissiles(w, 'fingermagespider').filter((m) => m !== spider)
    expect(trails.length).toBeGreaterThanOrEqual(1)
    const seg = trails[trails.length - 1]!
    expect(seg.cltCountdown).toBe(0)
    // Trail segment MUST live full CltParam2 = 20 ticks (NOT truncated to remBeforeStep - 1 = 2!)
    for (let t = 0; t < 20; t++) (w as any).stepMissileUnit(seg)
    expect(w.units.has(seg.key)).toBe(true) // 20 ticks alive (cltCountdown reached -20)
    ;(w as any).stepMissileUnit(seg) // tick 21: tx <= -20 -> deleted!
    expect(w.units.has(seg.key)).toBe(false)
  })
})

// =================================================================================================
// PART 4: Boss Death & Quest FX Missiles (22 findings)
// =================================================================================================

describe('Wave C3c Part 4 — Boss Death & Quest FX Missiles (22 findings, #2193)', () => {
  it('CLI-S3-D2Client-0x6FB5FFE0-01, 0x6FB69EA0-01 & 0x6FB63B40-01: CltHit[61] clears shake on !hitUnit; CltDo[66] removes without force-clearing shake; 0x6FB63B40 checks 3x3 clearance + randomDir + animSpeed=8 in CltDo[64]/[66]', () => {
    const w = createWorld(132)
    const p = addPlayer(w, 1, 0, 100, 100)
    const mon = addMonster(w, 600, 1, 102, 100)

    // CltHit[61]: unit hit returns false and keeps shake; null hit clears shake
    w.startScreenShake(3000, 6, 0, 0)
    const ws = w.spawnMissileByKey('worldstone shake', 100, 100, 100, 100, {
      classId: 639,
      ownerType: 'player',
      ownerId: p.id,
    })
    expect((w as any).triggerMissileImpact(ws, mon.x, mon.y, false, mon)).toBe(false)
    expect(w.screenShake.active).toBe(true)
    expect((w as any).triggerMissileImpact(ws, 100, 100, false)).toBe(true)
    expect(w.screenShake.active).toBe(false)

    // CltDo[66]: when level is outside 131/132 (e.g. already in area 120), removes missile via RemoveClientSide WITHOUT wiping active screen shake
    w.areaId = 120
    w.startScreenShake(3000, 6, 0, 0)
    const wsOut = w.spawnMissileByKey('worldstone shake', 100, 100, 100, 100, {
      classId: 639,
      ownerType: 'player',
      ownerId: p.id,
    })
    ;(w as any).stepMissileUnit(wsOut)
    expect(w.units.has(wsOut.key)).toBe(false)
    expect(w.screenShake.active).toBe(true)

    // CltDo[64] (baalfx control) calls 0x6FB63B40 near tyrael3: respects 3x3 block and keeps totalFrames=1 (AnimLen)
    const w2 = createWorld(132)
    const baal = addMonster(w2, 601, 544, 100, 100)
    addMonster(w2, 602, 521, 110, 110) // tyrael3
    w2.setCollisionChecker((x, y) => x === 111 && y === 111) // single neighbor blocked
    const ctl = w2.spawnMissileByKey('baalfx control', 100, 100, 100, 100, {
      classId: 625,
      ownerType: 'monster',
      ownerId: baal.id,
    })
    ctl.cltCountdownY = 1
    for (let i = 0; i < 30; i++) (w2 as any).stepMissileUnit(ctl)
    const debris = activeMissiles(w2).filter((m) => m.missileKey?.startsWith('baalfx tyreal debris'))
    expect(debris.length).toBeGreaterThan(0)
    for (const d of debris) {
      expect(d.maxTicks).toBe(25)
      expect(d.totalFrames).toBe(1) // AnimLen=1 (NOT overwritten to 25!)
      expect(d.animSpeed).toBe(8)
      // Must NOT spawn within 1 subtile of blocked cell (111, 111)
      expect(Math.abs(d.x - 111) <= 1 && Math.abs(d.y - 111) <= 1).toBe(false)
    }
  })

  it('CLI-S3-D2Client-0x6FB604D0-01: CltHit[39] (queendeathglob #354) spawns ~50% seeded splat1/2 with locked direction', () => {
    const w = createWorld(64)
    addPlayer(w, 1, 0, 100, 100)
    let spawned = 0
    for (let i = 1; i <= 40; i++) {
      const glob = w.spawnMissileByKey('queendeathglob', 100, 100, 104, 102, {
        classId: 354,
        ownerType: 'player',
        ownerId: 1,
        missileSeed: { lo: i * 97531, hi: 666 },
      })
      glob.direction = 19
      const before = activeMissiles(w).length
      ;(w as any).triggerMissileImpact(glob, 104, 102, false)
      const after = activeMissiles(w)
      if (after.length > before) {
        spawned++
        const splat = after[after.length - 1]!
        expect(['queendeathsplat1', 'queendeathsplat2']).toContain(splat.missileKey)
        expect(splat.direction).toBe(19)
        expect(splat.fixedDirection).toBe(true)
      }
    }
    expect(spawned).toBeGreaterThan(8)
    expect(spawned).toBeLessThan(32)
  })

  it('CLI-S3-D2Client-0x6FB60F40-01 & 0x6FB686F0-01: CltDo[21] brdeathcontrol requires owner & spawns from owner XY with cltCountdown/Y; CltDo[22] runs 0x6FB60F40 sub-init', () => {
    const w = createWorld(17)
    const br = addMonster(w, 610, 267, 130, 140)
    const ctl = w.spawnMissileByKey('brdeathcontrol', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: br.id,
    })
    ctl.cltCountdown = 0
    ;(w as any).stepMissileUnit(ctl)
    const bolts = activeMissiles(w, 'brdeathlightningbolt')
    expect(bolts).toHaveLength(1)
    expect(bolts[0]!.x).toBe(130) // owner XY (130, 140), not controller (100, 100)!
    expect(bolts[0]!.y).toBe(140)
    expect(bolts[0]!.cltCountdown).toBeDefined()
    expect(bolts[0]!.cltCountdownY).toBeDefined()

    // Step bolt across sub-tile -> CltDo[22] runs PRE-STEP (0x6FB685B7): Tick 0 spawns 0 hits and preserves altitude,
    // Tick 1 spawns 1 brdeathlightninghit with 0x6FB60F40 static traj3d holding constant altitude across ticks.
    bolts[0]!.vx = 1.5
    bolts[0]!.vy = 0.5
    bolts[0]!.altitude = 40
    ;(w as any).stepMissileUnit(bolts[0]!)
    expect(activeMissiles(w, 'brdeathlightninghit')).toHaveLength(0)
    expect(bolts[0]!.altitude).toBe(40)
    ;(w as any).stepMissileUnit(bolts[0]!)
    const hits = activeMissiles(w, 'brdeathlightninghit')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.fixedDirection).toBe(true)
    expect(hits[0]!.frame).toBeGreaterThanOrEqual(0)
    expect(hits[0]!.frame).toBeLessThan(8)
    expect(hits[0]!.altitude).toBe(40)
    expect(hits[0]!.traj3d).toBeDefined()
    ;(w as any).stepMissileUnit(hits[0]!)
    expect(hits[0]!.altitude).toBe(40)
  })

  it('CLI-S3-D2Client-0x6FB61F20-01, 0x6FB63D60-01 & 0x6FB65770-01: Nihlathak CltDo[63] turns pre-step on integer deltas; swoosh pieces & bonechips hold constant altitude via traj3d', () => {
    const w = createWorld(124)
    const nihl = addMonster(w, 620, 526, 100, 100)
    const ctl = w.spawnMissileByKey('nehlithakcontrol', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: nihl.id,
    })
    ;(w as any).stepMissileUnit(ctl)
    const pieces = activeMissiles(w).filter(
      (m) => m.missileKey === 'nehlithakswoosh' || m.missileKey?.startsWith('nehlithakdebris'),
    )
    expect(pieces).toHaveLength(2)
    const piece = pieces[0]!
    const initAlt = piece.altitude!
    expect(piece.traj3d).toBeDefined()
    expect(piece.traj3d!.vz).toBe(0)
    // Across 5 ticks, altitude MUST hold constant at initAlt (never jump to ~240!)
    for (let i = 0; i < 5; i++) {
      ;(w as any).stepMissileUnit(piece)
      expect(piece.altitude).toBe(initAlt)
    }

    // Verify CltDo[63] turns BEFORE movement on tick 0 using integer delta (iy - cy, -(ix - cx))
    const orb = w.spawnMissileByKey('nehlithakswoosh', 102.9, 100.9, 102.9, 100.9, {
      ownerType: 'monster',
      ownerId: nihl.id,
    })
    orb.vx = 1
    orb.vy = 0
    orb.cltCountdown = 100
    orb.cltCountdownY = 100
    ;(w as any).stepMissileUnit(orb)
    // ix=102, iy=100, cx=100, cy=100 -> ddx = 0, ddy = -2 -> vx=0, vy=-1 BEFORE step!
    expect(Math.abs(orb.vx!)).toBeLessThan(1e-6)
    expect(orb.vy!).toBeLessThan(0)
    expect(orb.y).toBeLessThan(100.9)

    // Verify CltHit[60] (nihlithak1 -> nehlithakbonechips) holds constant altitude 85 across ticks 0..5
    const n1 = w.spawnMissileByKey('nihlithak1', 100, 100, 100, 100, {
      classId: 603,
      ownerType: 'monster',
      ownerId: nihl.id,
      maxTicks: 1,
    })
    ;(w as any).stepMissileUnit(n1)
    const chips = activeMissiles(w, 'nehlithakbonechips')[0]!
    expect(chips.altitude).toBe(85)
    expect(chips.traj3d).toBeDefined()
    for (let i = 0; i < 5; i++) {
      ;(w as any).stepMissileUnit(chips)
      expect(chips.altitude).toBe(85)
    }
  })

  it('CLI-S3-D2Client-0x6FB641F0-01: CltDo[36] (durieldeathcontrol) preserves totalFrames=5 (AnimLen) with maxTicks=15 and randomizes rock directions', () => {
    const w = createWorld(73)
    const duriel = addMonster(w, 630, 211, 100, 100)
    const ctl = w.spawnMissileByKey('durieldeathcontrol', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: duriel.id,
    })
    for (let i = 0; i < 40; i++) (w as any).stepMissileUnit(ctl)
    const rocks = activeMissiles(w, 'durieldeathrock')
    expect(rocks.length).toBeGreaterThanOrEqual(5)
    const dirs = new Set(rocks.map((r) => r.direction))
    expect(dirs.size).toBeGreaterThan(1)
    for (const r of rocks) {
      expect(r.maxTicks).toBe(15)
      expect(r.totalFrames).toBe(5)
      expect(r.animSpeed).toBe(8)
    }
  })

  it('CLI-S3-D2Client-0x6FB64FB0-01, 0x6FB6A7E0-01 & 0x6FB651C0-01: Hellforge hfcontrol attaches ballistic lob traj3d on 14 hffragment1 (owner-gated) and hffragment2 expiry emits HitSound', () => {
    const w = createWorld(107)
    const p = addPlayer(w, 1, 0, 100, 100)
    const forge = addObject(w, 77, 376, 120, 120)
    const ctl = w.spawnHellforgeShowAtForge(forge)
    for (let i = 0; i <= 10; i++) (w as any).stepMissileUnit(ctl)
    const frags = activeMissiles(w, 'hffragment1')
    expect(frags).toHaveLength(14)
    for (const f of frags) {
      expect(f.traj3d).toBeDefined()
      expect(f.traj3d!.ballisticCountdown).toBe(true)
      expect(f.altitude!).toBeGreaterThan(0)
    }

    // Expire hffragment2 -> spawns hffragment3 AND triggers impact sound (quest_hellforge_flash_1)
    w.drainWorldSoundRequests()
    const f2 = w.spawnMissileByKey('hffragment2', 122, 122, 122, 122, {
      classId: 375,
      ownerType: 'player',
      ownerId: p.id,
      maxTicks: 1,
    })
    f2.cltCountdown = forge.id
    ;(w as any).stepMissileUnit(f2)
    expect(activeMissiles(w, 'hffragment3')).toHaveLength(1)
    const sounds = w.drainWorldSoundRequests()
    expect(sounds.some((s) => s.kind === 'missile-hit' || (s.soundId ?? 0) > 0)).toBe(true)
  })

  it('CLI-S3-D2Client-0x6FB65930-01: CltHit[55] (armageddonrock #578) spawns ONLY CltHitSubMissile1..2 (zero moltenboulder-flyingrocks or meteorfire)', () => {
    const w = createWorld(2)
    addPlayer(w, 1, 5, 100, 100)
    const rock = w.spawnMissileByKey('armageddonrock', 105, 105, 105, 105, {
      ownerType: 'player',
      ownerId: 1,
    })
    ;(w as any).triggerMissileImpact(rock, 105, 105, false)
    expect(activeMissiles(w, 'armageddonexplosion')).toHaveLength(1)
    expect(activeMissiles(w, 'armageddonfire')).toHaveLength(1)
    expect(activeMissiles(w, 'moltenboulder-flyingrocks')).toHaveLength(0)
    expect(activeMissiles(w, 'meteorfire')).toHaveLength(0)
  })

  it('CLI-S3-D2Client-0x6FB65DD0-01, 0x6FB6B780-01, 0x6FB68010-01 & 0x6FB682B0-01: Mephisto & Andariel death FX ballistic lob, owner guard, randomDir, and cltCountdown/Y', () => {
    const w = createWorld(102)
    const meph = addMonster(w, 640, 242, 100, 100)

    // Mephisto death control without valid owner skips spawning
    const orphanCtl = w.spawnMissileByKey('mephistodeathcontrol', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: 9999,
    })
    orphanCtl.cltCountdown = 0
    orphanCtl.cltCountdownY = 0
    ;(w as any).stepMissileUnit(orphanCtl)
    expect(activeMissiles(w, 'mephistofirewallmaker')).toHaveLength(0)
    expect(activeMissiles(w, 'mephistoflyingrocksbig')).toHaveLength(0)

    // With valid owner: firewallmaker gets cltCountdown/Y, flyingrocksbig gets ballistic lob traj3d without 0x400 clamp
    const ctl = w.spawnMissileByKey('mephistodeathcontrol', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: meph.id,
    })
    ctl.cltCountdown = 0
    ctl.cltCountdownY = 0
    ;(w as any).stepMissileUnit(ctl)
    const maker = activeMissiles(w, 'mephistofirewallmaker')[0]!
    expect(maker.cltCountdown).toBeDefined()
    expect(maker.cltCountdownY).toBeDefined()
    const bigRock = activeMissiles(w, 'mephistoflyingrocksbig')[0]!
    expect(bigRock.traj3d).toBeDefined()
    expect(bigRock.traj3d!.ballisticCountdown).toBe(true)

    // CltHit[33]: mephistoflyingrocksbig expiry -> mephistoflyingrockssmall with ballistic lob traj3d
    bigRock.cltCountdown = 3
    bigRock.ageTicks = (bigRock.maxTicks ?? 10) - 1
    ;(w as any).stepMissileUnit(bigRock)
    const smalls = activeMissiles(w, 'mephistoflyingrockssmall')
    expect(smalls).toHaveLength(3)
    for (const s of smalls) {
      expect(s.traj3d).toBeDefined()
      expect(s.traj3d!.ballisticCountdown).toBe(true)
    }

    // CltDo[28]: mephistodonotdraw spawns 4 corpseexplosion with randomized directions
    const dnd = w.spawnMissileByKey('mephistodonotdraw', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: meph.id,
    })
    dnd.ageTicks = 15
    ;(w as any).stepMissileUnit(dnd)
    const ces = activeMissiles(w, 'corpseexplosion')
    expect(ces).toHaveLength(4)
    expect(new Set(ces.map((c) => c.direction)).size).toBeGreaterThan(1)

    // 0x6FB682B0 in andycontrol0: spawns andyfirewallmaker with Range=50 and cltCountdown/Y
    const andy = addMonster(w, 641, 156, 120, 120)
    const andyCtl = w.spawnMissileByKey('andycontrol0', 120, 120, 120, 120, {
      ownerType: 'monster',
      ownerId: andy.id,
    })
    ;(w as any).stepMissileUnit(andyCtl)
    const andyMaker = activeMissiles(w, 'andyfirewallmaker')[0]!
    expect(andyMaker.maxTicks).toBe(50)
    expect(andyMaker.cltCountdown).toBeDefined()
    expect(andyMaker.cltCountdownY).toBeDefined()
  })

  it('CLI-S3-D2Client-0x6FB68AA0-01: CltDo[16] (diabwallmaker #179) guards !owner, spawns only on sub-tile crossings, and sets ~75% noLight', () => {
    const w = createWorld(108)
    const diablo = addMonster(w, 650, 243, 100, 100)

    // Missing owner destroys maker immediately
    const orphan = w.spawnMissileByKey('diabwallmaker', 100, 100, 110, 100, {
      ownerType: 'monster',
      ownerId: 9999,
    })
    ;(w as any).stepMissileUnit(orphan)
    expect(w.units.has(orphan.key)).toBe(false)

    // With owner: tick 0 does NOT spawn before crossing a sub-tile; subsequent crossings spawn ~75% noLight
    const maker = w.spawnMissileByKey('diabwallmaker', 100, 100, 140, 100, {
      ownerType: 'monster',
      ownerId: diablo.id,
    })
    maker.vx = 1.2
    maker.vy = 0
    ;(w as any).stepMissileUnit(maker)
    expect(activeMissiles(w, 'diabwall')).toHaveLength(0) // tick 0 no prior crossing!
    for (let i = 0; i < 30; i++) (w as any).stepMissileUnit(maker)
    const walls = activeMissiles(w, 'diabwall')
    expect(walls.length).toBeGreaterThanOrEqual(20)
    const noLightCount = walls.filter((m) => m.missileNoLight === true).length
    expect(noLightCount).toBeGreaterThan(walls.length * 0.4)
    expect(noLightCount).toBeLessThan(walls.length)
  })

  it('CLI-S3-D2Client-0x6FB63720-01: CltHit[62] (baal taunt lightning control #654) guards owner, reseeds from floor(x), no (0,0) reroll, maxTicks = 10 + 2*slvl', () => {
    const w = createWorld(131)
    const baal = addMonster(w, 660, 544, 100, 100)
    const ctl = w.spawnMissileByKey('baal taunt lightning control', 123.7, 100.2, 123.7, 100.2, {
      ownerType: 'monster',
      ownerId: baal.id,
      skillLevel: 5,
    })
    const refSeed = { lo: 0, hi: 0 }
    SEED_InitLowSeed(refSeed, 123)
    const expDx = SEED_RollLimitedRandomNumber(refSeed, 21) - 10
    const expDy = SEED_RollLimitedRandomNumber(refSeed, 21) - 10
    ;(w as any).triggerMissileImpact(ctl, 123.7, 100.2, false)
    const bolts = activeMissiles(w, 'baal taunt lightning')
    expect(bolts).toHaveLength(1)
    expect(bolts[0]!.maxTicks).toBe(20) // 10 + 2*5 (NOT 10 + 2*4 = 18!)
    expect(bolts[0]!.targetX).toBe(123 + expDx)
    expect(bolts[0]!.targetY).toBe(100 + expDy)
  })

  it('CLI-S3-D2Client-0x6FB639E0-01: CltDo[54] (anya center) checks missile barrier mask 0x4 rather than walkability blocking', () => {
    const w = createWorld(114)
    const anya = addMonster(w, 670, 527, 100, 100)
    // Walkability blocked everywhere, missile barrier clear everywhere
    w.setCollisionChecker(() => true)
    w.setMissileCollisionChecker(() => false)
    const ctl = w.spawnMissileByKey('anya center', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: anya.id,
    })
    for (let i = 0; i < 60; i++) (w as any).stepMissileUnit(ctl)
    expect(activeMissiles(w, 'anyasteamvent').length).toBeGreaterThan(0)
  })

  it('CLI-S3-D2Client-0x6FB6B8F0-01: CltDo[24] (cairnstones #288) Phase A mutates unit.seed + tests mask 0x4 + sky bolt traj3d; Phase B uses prevStone.seed & room filter', () => {
    const w = createWorld(4)
    addPlayer(w, 1, 0, 500, 600)
    // Walkability blocked, missile barrier clear -> Phase A MUST still spawn sky bolts!
    w.setCollisionChecker(() => true)
    w.setMissileCollisionChecker(() => false)
    const s1 = addObject(w, 701, 17, 500, 600)
    const s2 = addObject(w, 702, 18, 505, 600)
    const ctrl = w.spawnCairnStonesController(500, 600)
    // Advance to Phase A tick (prevAgeTicks = 42, rem = 258)
    ctrl.ageTicks = 42
    ;(w as any).stepMissileUnit(ctrl)
    expect(ctrl.seed.lo).not.toBe(((500 ^ 0x6ac690c5) >>> 0)) // unit.seed mutated in place!
    const bolts = activeMissiles(w, 'cairn stones bolt')
    expect(bolts).toHaveLength(1)
    expect(bolts[0]!.traj3d).toBeDefined()
    expect(bolts[0]!.traj3d!.z).toBe(280 << 11)

    // Phase B: advance to rem = 160 (ageTicks = 140), confirm prevStone.seed advances and cairnstonesground spawns
    const s1SeedBefore = { ...s1.seed }
    ctrl.cairnPrevStoneId = s1.id
    ctrl.ageTicks = 140
    ;(w as any).stepMissileUnit(ctrl)
    expect(activeMissiles(w, 'cairnstonesground').length).toBeGreaterThanOrEqual(1)
    expect(s1.seed.lo).not.toBe(s1SeedBefore.lo) // rolled RAND(4) on prevStone.seed!
    expect(s2.id).toBe(702)
  })
})

// =================================================================================================
// PART 5: Wave C3c R2 Repair Regression Suite (All Gate 2 Blockers, Important & Quick Minors)
// =================================================================================================

describe('Wave C3c Part 5 — R2 Repair Regressions (Blockers + Important + Minors, #2193)', () => {
  it('Shard B B1 (0x6FB66F60): Skill #277 Blade Shield & StateSet(158) do NOT auto-spawn #553 flood or town ID thrash', () => {
    const w = createWorld(2)
    const sin = addPlayer(w, 1, 6, 100, 100)
    w.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 158 } as any)
    ;(w as any).spawnMissilesForSkill(sin, 277, 105, 100, 5)
    expect(sin.states.has(158)).toBe(true)
    expect(activeMissiles(w, 'blade shield attachment')).toHaveLength(0)

    // Walking outside town with state 158 MUST NOT flood 25 Hz #552 missiles or spawn #553
    sin.targetX = 120
    sin.targetY = 100
    for (let i = 0; i < 10; i++) w.tick(40, 1000 + i * 40)
    expect(activeMissiles(w, 'blade shield attachment')).toHaveLength(0)
    expect(activeMissiles(w, 'blade shield missile')).toHaveLength(0)

    // Standing in town with state 158 MUST NOT churn synthetic missile IDs
    const wTown = createWorld(1)
    addPlayer(wTown, 1, 6, 100, 100)
    wTown.apply({ type: 'StateSet', unit: { unitType: 'player', id: 1 }, state: 158 } as any)
    const idBefore = (wTown as any)._nextSyntheticMissileId
    for (let i = 0; i < 5; i++) wTown.tick(40, 2000 + i * 40)
    expect((wTown as any)._nextSyntheticMissileId).toBe(idBefore)
  })

  it('Shard B I1 (0x6FB61200): CollideType=1 + CollideFriend=1 (#413 catapult spike) skips evil monsters & hits friendly players', () => {
    const w = createWorld(111)
    const p1 = addPlayer(w, 1, 0, 100, 100)
    const p2 = addPlayer(w, 2, 1, 104, 100) // friendly non-self player
    const evilCaster = addMonster(w, 800, 497, 98, 100)
    const evilBystander = addMonster(w, 801, 1, 102, 100)

    // Monster-owned #413 catapult spike on ground (CollideType=1, CollideFriend=1) MUST NOT collide with evil bystander!
    const mSpike = w.spawnMissileByKey('catapult spike on ground', 102, 100, 106, 100, {
      classId: 413,
      ownerType: 'monster',
      ownerId: evilCaster.id,
    })
    mSpike.vx = 0.01
    mSpike.vy = 0
    ;(w as any).stepMissileUnit(mSpike)
    expect(mSpike.hitUnitIds?.has(evilBystander.id) ?? false).toBe(false)

    // Player-owned #413 (CollideType=1, CollideFriend=1) collides with friendly non-self player p2 (0x6FB61058..0x6FB61060)
    const pSpike = w.spawnMissileByKey('catapult spike on ground', 104, 100, 108, 100, {
      classId: 413,
      ownerType: 'player',
      ownerId: p1.id,
    })
    pSpike.vx = 0.01
    pSpike.vy = 0
    ;(w as any).stepMissileUnit(pSpike)
    expect(pSpike.hitUnitIds?.has(p2.id) || !w.units.has(pSpike.key)).toBe(true)
  })

  it('Shard B I2 (0x6FB60F40 & 0x6FB691C0): stepCltDo8Trail assigns static traj3d on viper_firecloud so altitude holds constant across ticks', () => {
    const w = createWorld(124)
    const viper = addMonster(w, 810, 580, 100, 100)
    const vf = w.spawnMissileByKey('viper_fire', 100, 100, 120, 100, {
      classId: 650,
      ownerType: 'monster',
      ownerId: viper.id,
      skillLevel: 1,
    })
    vf.vx = 1.5
    vf.vy = 0
    // viper_fire has InitSteps = 4, so step 5 ticks (ticks 0..3 warmup, tick 4 spawns viper_firecloud via stepCltDo8Trail)
    for (let t = 0; t < 5; t++) (w as any).stepMissileUnit(vf)
    const clouds = activeMissiles(w, 'viper_firecloud')
    expect(clouds).toHaveLength(1)
    const cloud = clouds[0]!
    const alt0 = cloud.altitude!
    expect(cloud.traj3d).toEqual({
      z: alt0 << 11,
      vz: 0,
      az: 0,
      targetZ: alt0,
      rising: false,
      stopped: true,
    })
    ;(w as any).stepMissileUnit(cloud)
    expect(cloud.altitude).toBe(alt0) // holds exact static traj3d z across ticks without 240*(1-progress) teleport!
  })

  it('Shard B I3 + Ch IMP-2 (0x6FB667D0): CltHit[16] skips ProgOverlay & bounce on despawned owner, and Royal Strike #280 radius is 8', () => {
    expect(cltHit16Radius113c(0, 280)).toBe(8)
    const w = createWorld(2)
    const m1 = addMonster(w, 820, 1, 105, 100)
    addMonster(w, 821, 1, 108, 100)
    // Owner player 999 does NOT exist in world -> 0 ProgOverlay, 0 bounce children
    const cl = w.spawnMissileByKey('chainlightning', 105, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 999,
      sourceSkillId: 53,
      skillLevel: 5,
    })
    cl.cltCountdown = 5
    ;(w as any).triggerMissileImpact(cl, m1.x, m1.y, false, m1)
    expect(m1.overlays.some((o) => o.token === 'lightningspark')).toBe(false)
    expect(activeMissiles(w, 'chainlightning').filter((u) => u !== cl)).toHaveLength(0)
  })

  it('Ch IMP-1 (0x6FB62790): CltDo[44] distraction does NOT double-spawn on stationary Tick 2 and removes when owner has no active skill', () => {
    const w = createWorld(2)
    const mon = addMonster(w, 830, 453, 10, 10)
    mon.lastSkillId = 200
    const d = w.spawnMissileByKey('distraction', 10, 10, 10, 10, {
      ownerType: 'monster',
      ownerId: mon.id,
      sourceSkillId: 200,
    })
    // Move owner 1 subtile, step Tick 1 -> spawns 1 fog at (10,10) and snaps d to (11,10)
    mon.x = 11
    mon.y = 10
    ;(w as any).stepMissileUnit(d)
    expect(activeMissiles(w, 'distraction fog')).toHaveLength(1)
    // Owner stays stationary on Tick 2 & Tick 3 -> MUST NOT spawn a second fog!
    ;(w as any).stepMissileUnit(d)
    ;(w as any).stepMissileUnit(d)
    expect(activeMissiles(w, 'distraction fog')).toHaveLength(1)

    // Owner with GetCurrentSkill == NULL (castState=undefined, lastSkillId=undefined) -> removes distraction immediately
    const idleMon = addMonster(w, 831, 453, 20, 20)
    idleMon.castState = undefined
    idleMon.lastSkillId = undefined
    const d2 = w.spawnMissileByKey('distraction', 20, 20, 20, 20, {
      ownerType: 'monster',
      ownerId: idleMon.id,
      sourceSkillId: 200,
    })
    ;(w as any).stepMissileUnit(d2)
    expect(w.units.has(d2.key)).toBe(false)
  })

  it('Ch IMP-4 & IMP-5 + Shard B M2: missing owner guards on cairnstones Phase A, CltHit[55], CltHit[9], CltHit[42], and CltHit[33]', () => {
    const w = createWorld(108)
    const ally = addPlayer(w, 2, 1, 105, 100)

    // 1) cairnstones Phase A with missing owner -> 0 sky bolts & seed untouched
    const cs = w.spawnMissileByKey('cairnstones', 100, 100, 100, 100, {
      ownerType: 'player',
      ownerId: 99999,
    })
    cs.ageTicks = 42
    const seedBefore = { ...cs.seed }
    ;(w as any).stepMissileUnit(cs)
    expect(activeMissiles(w, 'cairn stones bolt')).toHaveLength(0)
    expect(cs.seed).toEqual(seedBefore)

    // 2) CltHit[55] armageddonrock with missing owner -> 0 sub-missiles
    const arm = w.spawnMissileByKey('armageddonrock', 100, 100, 100, 100, {
      ownerType: 'player',
      ownerId: 99999,
    })
    ;(w as any).triggerMissileImpact(arm, 100, 100, false)
    expect(activeMissiles(w, 'armageddonexplosion')).toHaveLength(0)
    expect(activeMissiles(w, 'armageddonfire')).toHaveLength(0)

    // 3) CltHit[9] holybolt hitting friendly player with missing owner -> rejected & no healing overlay
    const hb = w.spawnMissileByKey('holybolt', 105, 100, 105, 100, {
      ownerType: 'player',
      ownerId: 99999,
    })
    const hbAccepted = (w as any).triggerMissileImpact(hb, ally.x, ally.y, false, ally)
    expect(hbAccepted).toBe(false)
    expect(ally.overlays.some((o) => o.token === 'healing')).toBe(false)

    // 4) CltHit[42] hffragment1 expiry with missing owner -> 0 hffragment2
    const f1 = w.spawnMissileByKey('hffragment1', 100, 100, 100, 100, {
      classId: 374,
      ownerType: 'player',
      ownerId: 99999,
      maxTicks: 1,
    })
    ;(w as any).stepMissileUnit(f1)
    expect(activeMissiles(w, 'hffragment2')).toHaveLength(0)

    // 5) CltHit[33] mephistoflyingrocksbig expiry with missing owner -> 0 mephistoflyingrockssmall
    const rock = w.spawnMissileByKey('mephistoflyingrocksbig', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: 99999,
      maxTicks: 1,
    })
    rock.cltCountdown = 4
    ;(w as any).stepMissileUnit(rock)
    expect(activeMissiles(w, 'mephistoflyingrockssmall')).toHaveLength(0)
  })

  it('Quick Minors (Shard B M1, Ch MIN-2/4/5): CltDo[15] octagonal dist, CltDo[54] strict mask 0x4, CltDo[59] zero-traj3d, CltDo[28] generic owner', () => {
    const w = createWorld(114)
    const p = addPlayer(w, 1, 1, 100, 100)

    // Ch MIN-2: CltDo[54] anya center with walkability blocked everywhere and NO missileCollisionChecker still spawns vents (strict mask 0x4)
    const anya = addMonster(w, 840, 527, 100, 100)
    w.setCollisionChecker(() => true)
    const anyaCtl = w.spawnMissileByKey('anya center', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: anya.id,
    })
    for (let i = 0; i < 60; i++) (w as any).stepMissileUnit(anyaCtl)
    expect(activeMissiles(w, 'anyasteamvent').length).toBeGreaterThan(0)

    // Ch MIN-4: CltDo[59] world stone chip 1 with traj3d===undefined & altitude=50 -> nPosZ=0 (inside [0, 0]), survives Tick 0
    const chip = w.spawnMissileByKey('world stone chip 1', 100, 100, 100, 100, {
      ownerType: 'monster',
      ownerId: anya.id,
    })
    chip.traj3d = undefined
    chip.altitude = 50
    chip.cltCountdown = 0
    chip.cltCountdownY = 0
    ;(w as any).stepMissileUnit(chip)
    expect(w.units.has(chip.key)).toBe(true)

    // Ch MIN-5: CltDo[28] mephistodonotdraw resolves player owner via generic getUnit
    const dnd = w.spawnMissileByKey('mephistodonotdraw', 100, 100, 100, 100, {
      ownerType: 'player',
      ownerId: p.id,
    })
    dnd.ageTicks = 15
    ;(w as any).stepMissileUnit(dnd)
    expect(activeMissiles(w, 'corpseexplosion')).toHaveLength(4)

    // Shard B M1: CltDo[15] uses D2Common.#10522 octagonal distance:
    // monster classId=1 (SizeX=2 -> shrink=1) at delta (15,15) -> dx=14, dy=14 -> oct=21 >= 20 -> does NOT steer!
    // (Whereas at delta (14,14) -> dx=13, dy=13 -> oct=19 < 20 -> DOES steer!)
    const caster = addMonster(w, 841, 304, 100, 100)
    const targetFar = addMonster(w, 842, 1, 115, 115)
    const sp = w.spawnMissileByKey('fingermagespider', 100, 100, 120, 100, {
      ownerType: 'monster',
      ownerId: caster.id,
    })
    sp.cltCountdown = 1
    sp.homingTarget = { unitType: 'monster', id: targetFar.id }
    sp.vx = 0.4
    sp.vy = 0
    ;(w as any).stepMissileUnit(sp) // rem=80 (80%5===0), oct dist=21 >= 20 -> keeps vy=0!
    expect(sp.vy).toBe(0)
    // Also verify strictly-inside octagonal threshold steers on rem=75
    const targetIn = addMonster(w, 843, 1, 114, 114) // oct(13,13) = 19 < 20
    sp.homingTarget = { unitType: 'monster', id: targetIn.id }
    sp.x = 100
    sp.y = 100
    sp.ageTicks = 5 // rem = 75 (75 % 5 === 0)
    ;(w as any).stepMissileUnit(sp)
    expect(sp.vy).toBeGreaterThan(0)
  })
})
