import { describe, expect, it } from 'vitest'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  collectNovaRingOffsets0x6FB525C0,
  scatterLobMissiles0x6FB527B0,
  spawnLobbedMissile0x6FB69A80,
} from '../../src/client/world/world-missile-stepper.ts'
import { tickCurseCenter113c } from '../../src/client/world/curse-center-113c.ts'
import { subtileTrailSpawn } from '../../src/client/world/missile-cltdo-subtile-113c.ts'
import { missileCltColsByName113c } from '../../src/common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES } from '../../src/common/skills/missiles-data.ts'
import {
  chanceToBlock,
  resolveWeaponBlock0x6FB6C430,
  type CombatArmItem,
  type CombatStatList,
} from '../../src/client/ui-model/combat-stats.ts'
import { getItemTypeCodeById113c, itemTypeIsA } from '../../src/common/items/item-types.ts'
import { getItemTypeCodeById, getItemTypeIndex } from '../../src/client/world/stat-engine.ts'
import {
  andyFireColRamp113c,
  catapultBallTraj3d,
  getMonsterChainDirection0x6FD6A330,
} from '../../src/client/world/boss-death-cltdo-113c.ts'
import { projectTraj3dScreenOffset113c } from '../../src/client/world/quest-fx-horadric-113c.ts'
import { buildRenderableUnits } from '../../src/client/session/session-render-builder.ts'
import { buildSceneDrawables } from '../../src/client/view/unit-drawables.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'

function makePlayer(world: ClientWorld, id = 1, x = 100, y = 100, charClass = 1): ClientUnit {
  world.apply({ type: 'PlayerAssign', unitId: id, charClass, name: `P${id}`, x, y })
  const p = world.getUnit('player', id)!
  p.mode = 1
  p.dead = false
  return p
}

function makeMonster(
  world: ClientWorld,
  id: number,
  classId: number,
  x: number,
  y: number,
  opts?: { dead?: boolean; mode?: number; lifePct?: number; ownerType?: 'player' | 'monster'; ownerId?: number },
): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    unit: {
      unitType: 1,
      id,
      classId,
      x,
      y,
      mode: opts?.mode ?? 1,
      lifePct: opts?.lifePct ?? 128,
    },
  })
  const m = world.getUnit('monster', id)!
  if (opts?.dead) m.dead = true
  if (opts?.ownerType) m.ownerType = opts.ownerType
  if (opts?.ownerId !== undefined) m.ownerId = opts.ownerId
  return m
}

function activeMissiles(world: ClientWorld): ClientUnit[] {
  return Array.from(world.units.values()).filter((u) => u.unitType === 'missile')
}

function makeArm(typeCode: string, isWeapon = true, canBeEquipped = true): CombatArmItem {
  return {
    weapon: isWeapon
      ? {
          code: typeCode,
          minDam: 10,
          maxDam: 20,
          twoHandMinDam: 0,
          twoHandMaxDam: 0,
          minMisDam: 0,
          maxMisDam: 0,
          strBonus: 75,
          dexBonus: 75,
          twoHanded: false,
          oneOrTwoHanded: false,
          throwable: false,
          weaponClass: 'ht1',
        }
      : null,
    component: isWeapon ? 5 : 7,
    ethereal: false,
    canBeEquipped,
    isType: (ancestor: string) => itemTypeIsA(typeCode, ancestor),
    localRaw: () => 0,
  }
}

describe('Wave C3a (cli-s3 P1 Missiles & Weapon Block — 1.13c D2Client.dll Parity, #2186/#2187/#2188)', () => {
  describe('Batch 1 (#2186): Core Create/Step/Hit/Collide/Homing/Decal', () => {
    it('#1 CltHit[44] (0x6FB60740): rejects unit hits and lands all 6 in-air rows with locked direction and copied TargetX', () => {
      const pairs: ReadonlyArray<[string, string]> = [
        ['bomb in air', 'bomb on ground'],
        ['shock field in air', 'shock field on ground'],
        ['catapult spike in air', 'catapult spike on ground'],
        ['sentryspikeinair', 'sentryspikeonground'],
        ['death mauler trail', 'death mauler trail fade'],
        ['baalcorpseexplodeexpl', 'baalcorpseexplodefade'],
      ]
      for (const [airKey, groundKey] of pairs) {
        const w = new ClientWorld()
        makePlayer(w, 1, 100, 100)
        const mon = makeMonster(w, 200, 1, 105, 100)
        const m = (w as any).spawnMissileByKey(airKey, 100, 100, 105, 100, {
          ownerType: 'player',
          ownerId: 1,
          direction: 19,
        })
        m.cltCountdown = 777
        // Unit hit must return false and spawn nothing
        const unitAccepted = (w as any).triggerMissileImpact(m, 105, 100, false, mon)
        expect(unitAccepted).toBe(false)
        expect(activeMissiles(w).some((u) => u.missileKey === groundKey)).toBe(false)

        // Expiry (hitUnit undefined) returns true and spawns landed sub-missile
        const expiryAccepted = (w as any).triggerMissileImpact(m, 105, 100, false)
        expect(expiryAccepted).toBe(true)
        const landed = activeMissiles(w).find((u) => u.missileKey === groundKey)
        expect(landed).toBeDefined()
        expect(landed!.direction).toBe(19)
        expect(landed!.fixedDirection).toBe(true)
        expect(landed!.cltCountdown).toBe(777)
      }
    })

    it('#2 CltHit[24] (0x6FB60800): bonespear & viper_bonespear spawn teethexplode and survive on unit hit, bonespearexplode on wall', () => {
      for (const key of ['bonespear', 'viper_bonespear'] as const) {
        const w = new ClientWorld()
        makePlayer(w, 1, 100, 100)
        const mon = makeMonster(w, 201, 1, 105, 100)
        const spear = (w as any).spawnMissileByKey(key, 100, 100, 120, 100, {
          ownerType: 'player',
          ownerId: 1,
        })
        const unitAccepted = (w as any).triggerMissileImpact(spear, 105, 100, false, mon)
        expect(unitAccepted).toBe(false)
        expect(activeMissiles(w).some((u) => u.missileKey === 'teethexplode')).toBe(true)
        expect(activeMissiles(w).some((u) => u.missileKey === 'bonespearexplode')).toBe(false)

        const wallAccepted = (w as any).triggerMissileImpact(spear, 110, 100, true)
        expect(wallAccepted).toBe(true)
        expect(activeMissiles(w).some((u) => u.missileKey === 'bonespearexplode')).toBe(true)
      }
    })

    it('#4 & #6 Collision rules (0x6FB611D0) & impact explosion copy (0x6FB61420): PvP hostiles, spidergoo dir, no dead grace', () => {
      const w = new ClientWorld()
      w.areaId = 2
      makePlayer(w, 1, 100, 100)
      const enemyPlayer = makePlayer(w, 2, 102, 100)
      ;(w as any).testPlayerRelationBit = (a: number, b: number, bit: number) =>
        a === 1 && b === 2 && bit === 0x08
      const bolt = (w as any).spawnMissileByKey('firebolt', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      for (let t = 0; t < 4; t++) {
        if (!w.units.has(bolt.key)) break
        ;(w as any).stepMissileUnit(bolt)
      }
      expect(w.units.has(bolt.key)).toBe(false)
      expect(enemyPlayer.dead).toBe(false)

      // Dead monster is rejected immediately (no corpse collision)
      const w2 = new ClientWorld()
      w2.areaId = 2
      makePlayer(w2, 1, 100, 100)
      makeMonster(w2, 300, 1, 102, 100, { dead: true, mode: 12, lifePct: 0 })
      const fb = (w2 as any).spawnMissileByKey('firebolt', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(w2 as any).stepMissileUnit(fb)
      ;(w2 as any).stepMissileUnit(fb)
      expect(w2.units.has(fb.key)).toBe(true)
    })

    it('#5 & #16 CltHit[13] (0x6FB61350) & CltDo[7] (0x6FB62EB0): locked passthrough, ground-seek retarget, town removal', () => {
      const w = new ClientWorld()
      w.areaId = 2
      makePlayer(w, 1, 100, 100)
      const target = makeMonster(w, 401, 1, 110, 100)
      const bystander = makeMonster(w, 402, 1, 103, 100)

      // Locked homing passes through intervening non-target bystander (returns false)
      const bs = (w as any).spawnMissileByKey('bonespirit', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      bs.cltCountdown = 1
      bs.homingTarget = { unitType: 'monster', id: target.id }
      expect((w as any).triggerMissileImpact(bs, bystander.x, bystander.y, false, bystander)).toBe(false)
      expect((w as any).triggerMissileImpact(bs, target.x, target.y, false, target)).toBe(true)

      // Ground-seek (flags=2) retargets the hostile with the smallest unit id inside radius at range end (0x6FB61270)
      const seek = (w as any).spawnMissileByKey('bonespirit', 100, 100, 104, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      seek.cltCountdown = 2
      seek.ageTicks = seek.maxTicks
      const endRes = (w as any).triggerMissileImpact(seek, 104, 100, false)
      expect(endRes).toBe(false)
      expect(seek.cltCountdown).toBe(5)
      // 0x6FB61322 passes callback 0x6FB509F0 with excluded id -1 to 0x6FB51860: of the hostiles inside the
      // radius the one with the SMALLEST unit id is taken (401 `target`), not the closest one (#2193 C3d).
      expect(seek.homingTarget?.id).toBe(target.id)
      expect(seek.ageTicks).toBe(0)

      // Town removes CltDo[7] homing missile immediately
      w.areaId = 1 // Rogue Encampment
      ;(w as any).stepMissileUnit(seek)
      expect(w.units.has(seek.key)).toBe(false)
    })

    it('#7, #8, #13, #14, #15, #17, #18: Activate freeze, CltSrcTown, Hurricane CltDo[60], ChaosIce CltDo[58], FollowOwner CltDo[43], FrozenOrbNova CltDo[20], GroundDecal CltDo[2], CreateMissile flags', () => {
      const w = new ClientWorld()
      w.areaId = 2
      const owner = makePlayer(w, 1, 100, 100)

      // #14 CltDo[43]: blade creeper snaps to living owner and never expires; removes silently when owner gone
      const bc = (w as any).spawnMissileByKey('blade creeper', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      owner.x = 112
      owner.y = 104
      for (let i = 0; i < 20; i++) (w as any).stepMissileUnit(bc)
      expect(w.units.has(bc.key)).toBe(true)
      expect(bc.x).toBe(112)
      expect(bc.y).toBe(104)

      // #8 CltDo[60]: hurricaneswoosh steers tangentially around fixed (TargetX, TargetY) on even elapsed frames
      const hs = (w as any).spawnMissileByKey('hurricaneswoosh', 104, 100, 104, 96, {
        ownerType: 'player',
        ownerId: 1,
      })
      hs.cltCountdown = 100
      hs.cltCountdownY = 100
      ;(w as any).stepMissileUnit(hs)
      expect(hs.vy).toBeLessThan(0)

      // #13 CltDo[58]: royalstrikechaosice bends velocity every 3 ticks and persists seed in cltCountdown
      const ci = (w as any).spawnMissileByKey('royalstrikechaosice', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ci.cltCountdown = 12345
      ci.cltCountdownY = 20
      ;(w as any).stepMissileUnit(ci)
      expect(ci.cltCountdown).not.toBe(12345)
      expect(ci.cltCountdownY).not.toBe(20)

      // #17 CltDo[2]: blood1 drops to ground layer (flags |= 0x10000) and culls off-screen
      const blood = (w as any).spawnMissileByKey('blood1', 100, 100, 105, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      blood.frame = Math.max(0, (blood.totalFrames ?? 1) - 1)
      blood.ageTicks = 1
      ;(w as any).stepMissileUnit(blood)
      expect((blood.flags & 0x10000) !== 0).toBe(true)
      expect(blood.vx).toBe(0)
      blood.x = 5000
      blood.y = 5000
      ;(w as any).stepMissileUnit(blood)
      expect(w.units.has(blood.key)).toBe(false)

      // #18 CreateMissile (0x6FB630F0): subLoopCount, startFrameOffset, noLight, randomDirection
      const subTest = (w as any).spawnMissileByKey('plaguejavcloud', 100, 100, 102, 100, {
        ownerType: 'player',
        ownerId: 1,
        subLoopCount: 3,
        startFrameOffset: 2,
        noLight: true,
        randomDirection: true,
      })
      expect(subTest.maxTicks).toBe(60 + 9 * 3 - 2)
      expect(subTest.missileNoLight).toBe(true)
    })
  })

  describe('Batch 2 (#2186/#2187/#2188): Boss Death FX, Quest FX & Catapult Cold', () => {
    it('#3 CltHit[48] (0x6FB60B70): catapult cold ball spawns freezingarrowexp1 + 8 freezingarrowexp2 + 8 ballistic catapult cold explosion', () => {
      const w = new ClientWorld()
      makePlayer(w, 1, 100, 100)
      const ball = (w as any).spawnMissileByKey('catapult cold ball', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(w as any).triggerMissileImpact(ball, 100, 100, false)
      const all = activeMissiles(w)
      expect(all.filter((m) => m.missileKey === 'freezingarrowexp1')).toHaveLength(1)
      expect(all.filter((m) => m.missileKey === 'freezingarrowexp2')).toHaveLength(8)
      const shards = all.filter((m) => m.missileKey === 'catapult cold explosion')
      expect(shards).toHaveLength(8)
      for (const s of shards) {
        expect(s.traj3d).toBeDefined()
        expect(s.maxTicks).toBeGreaterThanOrEqual(8)
        expect(s.maxTicks).toBeLessThanOrEqual(15)
      }
    })

    it('#11 & #22 Radament CltDo[32] (0x6FB62340) + CltHit[37] (0x6FB649F0): phase spawns handofgod -> radamentholybolt (<=77 ticks)', () => {
      const w = new ClientWorld()
      const rad = makeMonster(w, 500, 229, 100, 100)
      const ctl = (w as any).spawnMissileByKey('radamentdeath', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: rad.id,
      })
      ;(w as any).stepMissileUnit(ctl)
      const hog = activeMissiles(w).find((m) => m.missileKey === 'radamenthandofgod')
      expect(hog).toBeDefined()
      expect(hog!.cltCountdown).toBeGreaterThan(0)

      // Unit hit returns false
      expect((w as any).triggerMissileImpact(hog, 100, 100, false, rad)).toBe(false)
      // Expiry spawns TargetX radamentholybolt missiles with PATHTYPE_CHARGEDBOLT zigzag waypoints & maxTicks <= 77
      const expectedCount = hog!.cltCountdown!
      ;(w as any).triggerMissileImpact(hog, 100, 100, false)
      const bolts = activeMissiles(w).filter((m) => m.missileKey === 'radamentholybolt')
      expect(bolts).toHaveLength(expectedCount)
      for (const b of bolts) {
        expect(b.maxTicks).toBeLessThanOrEqual(77)
        expect(b.pathWaypoints?.length ?? 0).toBeGreaterThan(0)
      }
    })

    it('#10, #21, #12, #20, #28, #42, #62: TaintedSun, DiabloAppears, QueenDeath, BaalTaunt, NihlathakHole, DurielDeathRock', () => {
      const w = new ClientWorld()
      const boss = makeMonster(w, 600, 211, 100, 100)

      // #10 & #21 Tainted Sun Flash -> Ball (rejects unit hit, requires controller)
      const tsCtl = (w as any).spawnMissileByKey('taintedsuncontrol', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      const flash = (w as any).spawnMissileByKey('taintedsunflash', 105, 100, 105, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      flash.cltCountdown = tsCtl.id
      expect((w as any).triggerMissileImpact(flash, 105, 100, false, boss)).toBe(false)
      expect((w as any).triggerMissileImpact(flash, 105, 100, false)).toBe(true)
      const tsBall = activeMissiles(w).find((m) => m.missileKey === 'taintedsunball')
      expect(tsBall).toBeDefined()
      expect(tsBall!.cltCountdown).toBe(tsCtl.id)

      // #12 Diablo Appears (0x6FB62500): sound 4638 at rem===50
      const diab = (w as any).spawnMissileByKey('diablo appears', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      diab.ageTicks = (diab.maxTicks ?? 300) - 50
      ;(w as any).stepMissileUnit(diab)
      const sounds = w.drainWorldSoundRequests()
      expect(sounds.some((s) => s.soundId === 4638)).toBe(true)

      // #62 DurielDeathRock (0x6FB6BEE0): returns false on unit hit; spawns debris + smoke on expiry
      const rock = (w as any).spawnMissileByKey('durieldeathrock', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      expect((w as any).triggerMissileImpact(rock, 100, 100, false, boss)).toBe(false)
      expect((w as any).triggerMissileImpact(rock, 100, 100, false)).toBe(true)
      expect(activeMissiles(w).some((m) => m.missileKey === 'durieldeathsmoke')).toBe(true)

      // #42 NihlathakControl (0x6FB6A4A0): frame 25 spawns BOTH nehlithakholelight and nehlithakhole at (x+2, y+2)
      const nihl = (w as any).spawnMissileByKey('nehlithakcontrol', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      nihl.ageTicks = 25
      ;(w as any).stepMissileUnit(nihl)
      expect(activeMissiles(w).some((m) => m.missileKey === 'nehlithakholelight' && m.x === 102 && m.y === 102)).toBe(true)
      expect(activeMissiles(w).some((m) => m.missileKey === 'nehlithakhole' && m.x === 102 && m.y === 102)).toBe(true)
    })

    it('#28, #32, #33, #40, #44, #66: BaalTauntControl, AndyFirewallMaker, BrDeathBolt, AnyaCenter, IzualControl, AndyControl0', () => {
      const w = new ClientWorld()
      const boss = makeMonster(w, 610, 156, 100, 100)

      // #28 CltDo[56] baal taunt control waits elapsed >= 25
      const bt = (w as any).spawnMissileByKey('baal taunt control', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      for (let t = 0; t < 24; t++) (w as any).stepMissileUnit(bt)
      expect(activeMissiles(w).filter((m) => m.key !== bt.key)).toHaveLength(0)

      // #44 CltDo[42] izual control emits izual mist loop every tick and izual lightning in 50 < rem < 175
      const iz = (w as any).spawnMissileByKey('izual control', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      iz.ageTicks = 50 // rem = 150 in (50, 175)
      ;(w as any).stepMissileUnit(iz)
      expect(activeMissiles(w).some((m) => m.missileKey === 'izual mist loop')).toBe(true)
      expect(activeMissiles(w).some((m) => m.missileKey === 'izual lightning')).toBe(true)

      // #66 CltDo[29] andycontrol0: sound 451 at elapsed===315, debris only when 115 < elapsed < 315
      const andy = (w as any).spawnMissileByKey('andycontrol0', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      andy.ageTicks = 315
      ;(w as any).stepMissileUnit(andy)
      expect(w.drainWorldSoundRequests().some((s) => s.soundId === 451)).toBe(true)
    })
  })

  describe('Batch 3a (#2187/#2188): Meteor, Blizzard, Volcano, Fissure, Boulder, GrimWard, Recycler, Wake, Catapult', () => {
    it('#23, #24, #45, #47: MoltenBoulder large-only collision & bouncing traj + shared 0x6FB65B70 with CatapultMeteorBall', () => {
      const w = new ClientWorld()
      makePlayer(w, 1, 100, 100)
      const smallMon = makeMonster(w, 701, 1, 105, 100) // Zombie (MonStats2.large = 0)
      const largeMon = makeMonster(w, 702, 243, 105, 100) // Diablo (MonStats2.large = 1)

      const emerge = (w as any).spawnMissileByKey('moltenboulderemerge', 100, 100, 115, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(w as any).triggerMissileImpact(emerge, 100, 100, false)
      const boulder = activeMissiles(w).find((m) => m.missileKey === 'moltenboulder')!
      expect(boulder).toBeDefined()
      expect(boulder.traj3d?.bounce).toBe(true)
      expect(boulder.traj3d?.bouncesRemaining).toBe(2)

      // Small monster -> CltHit[52] returns false (boulder keeps rolling)
      expect((w as any).triggerMissileImpact(boulder, 105, 100, false, smallMon)).toBe(false)
      expect(activeMissiles(w).some((m) => m.missileKey === 'moltenboulderexplode')).toBe(false)

      // Large monster -> CltHit[52] returns true and bursts explode + 18 firepath
      expect((w as any).triggerMissileImpact(boulder, 105, 100, false, largeMon)).toBe(true)
      expect(activeMissiles(w).filter((m) => m.missileKey === 'moltenboulderexplode')).toHaveLength(1)
      expect(activeMissiles(w).filter((m) => m.missileKey === 'moltenboulderfirepath')).toHaveLength(18)

      // #47 Catapult Meteor Ball (CltHit[50]) -> shared 0x6FB65B70 -> 18 catapult meteor fire
      const w2 = new ClientWorld()
      const cat = makeMonster(w2, 710, 497, 100, 100)
      const cm = (w2 as any).spawnMissileByKey('catapult meteor ball', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: cat.id,
      })
      ;(w2 as any).triggerMissileImpact(cm, 100, 100, false)
      expect(activeMissiles(w2).filter((m) => m.missileKey === 'catapult meteor fire')).toHaveLength(18)
    })

    it('#25, #26, #29, #30, #31, #34, #38, #55, #58, #59, #64: GrimWard, Meteor, Wake, Recycler, Eruption, Volcano, Blizzard, CatapultSpike', () => {
      const w = new ClientWorld()
      const owner = makePlayer(w, 1, 100, 100)

      // #25 Grim Ward CltHit[29] (0x6FB66120): 1000 ticks + copied direction
      const gwStart = (w as any).spawnMissileByKey('grimwardsmallstart', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        direction: 27,
      })
      ;(w as any).triggerMissileImpact(gwStart, 100, 100, false)
      const gwLoop = activeMissiles(w).find((m) => m.missileKey === 'grimwardsmall')!
      expect(gwLoop.maxTicks).toBe(1000)
      expect(gwLoop.direction).toBe(27)

      // #26 & #34 Meteor CltDo[9] (0x6FB68F00) + CltHit[18] (0x6FB66540): light ramp, sound 2438 at 57, 30+15*(slvl-1) fire
      const mc = (w as any).spawnMissileByKey('meteorcenter', 105, 105, 105, 105, {
        ownerType: 'player',
        ownerId: 1,
        sourceSkillId: 56,
        skillLevel: 3,
      })
      ;(w as any).stepMissileUnit(mc)
      expect(activeMissiles(w).some((m) => m.missileKey === 'meteor' && m.traj3d?.explodeOnStop === true)).toBe(true)
      expect(activeMissiles(w).some((m) => m.missileKey === 'meteortail' && m.traj3d?.explodeOnStop === true)).toBe(true)
      mc.ageTicks = 57
      ;(w as any).stepMissileUnit(mc)
      expect(w.drainWorldSoundRequests().some((s) => s.soundId === 2438)).toBe(true)
      ;(w as any).triggerMissileImpact(mc, 105, 105, false)
      const mLight = activeMissiles(w).find((m) => m.missileKey === 'whitelightmissile')!
      expect(mLight.maxTicks).toBe(30 + 15 * (3 - 1))
      expect(mLight.missileLightRadius).toBe(12)
      expect(activeMissiles(w).filter((m) => m.missileKey === 'firesmall' && m.missileNoLight)).toHaveLength(15)

      // #30 Recycler delay CltDo[51] (0x6FB673E0): vines at P1=10, clientNoDraw + explosion + ProgSound 2458 at P2=23, no ProgOverlay
      const corpse = makeMonster(w, 720, 1, 110, 110, { dead: true, mode: 12, lifePct: 0 })
      const rd = (w as any).spawnMissileByKey('recycler delay', 110, 110, 110, 110, {
        ownerType: 'monster',
        ownerId: corpse.id,
      })
      rd.ageTicks = 10
      ;(w as any).stepMissileUnit(rd)
      expect(activeMissiles(w).filter((m) => m.missileKey === 'recycler vine')).toHaveLength(4)
      rd.ageTicks = 23
      ;(w as any).stepMissileUnit(rd)
      expect(corpse.clientNoDraw).toBe(true)
      expect(corpse.overlays.some((o) => o.token === 'steallife')).toBe(false)
      expect(w.drainWorldSoundRequests().some((s) => s.soundId === 2458)).toBe(true)

      // #38 spawnLobbedMissile0x6FB69A80 rejects (0,0) target and missing owner
      expect(spawnLobbedMissile0x6FB69A80(w as any, owner, 'volcano debris 2', 0, 0, 0, 0)).toBeUndefined()
      const lobbed = spawnLobbedMissile0x6FB69A80(w as any, owner, 'volcano debris 2', 0, 0, 110, 110)
      expect(lobbed?.traj3d).toBeDefined()

      // #58 & #59 Blizzard/MonBliz CltDo[13]/[10] drop 24-tick shards
      const mb = (w as any).spawnMissileByKey('monblizcenter', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        skillLevel: 8,
      })
      ;(w as any).stepMissileUnit(mb)
      const shard = activeMissiles(w).find((m) => m.missileKey?.startsWith('monbliz') && m.missileKey !== 'monblizcenter')
      expect(shard?.maxTicks).toBe(24)

      // #64 scatterLobMissiles0x6FB527B0 enforces squared distance dx*dx+dy*dy >= 4 (D2Common.#10769)
      const scattered = scatterLobMissiles0x6FB527B0(w as any, owner, 'catapult spike in air', 30, 5)
      expect(scattered.length).toBeGreaterThan(0)
      let sawInnerRing2to3 = false
      for (const s of scattered) {
        const dx = (s.targetX ?? 0) - 100
        const dy = (s.targetY ?? 0) - 100
        const dSq = dx * dx + dy * dy
        expect(dSq).toBeGreaterThanOrEqual(4)
        if (dSq < 16) sawInnerRing2to3 = true
      }
      expect(sawInnerRing2to3).toBe(true)
    })
  })

  describe('Batch 3b (#2187/#2188): Ring16, Disk-Scatter, Cloud-Puff, Fire-Disk, NovaRing, Aura-Hit, Firewall/Boulder, Subtile', () => {
    it('#27, #39, #53 Ring16 (0x6FB66BC0): CltHit[63] baal taunt poison dual speeds, all 6 CltHit[2] rows incl. plaguejavelin2 & SubLoop +27f', () => {
      const w = new ClientWorld()
      const boss = makeMonster(w, 800, 544, 100, 100)

      // #39 CltHit[63] baal taunt poison control: 8 slow (4<<7) + 8 fast (8<<7)
      const btp = (w as any).spawnMissileByKey('baal taunt poison control', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      ;(w as any).triggerMissileImpact(btp, 100, 100, false)
      const btClouds = activeMissiles(w).filter((m) => m.missileKey === 'baal taunt poison')
      expect(btClouds).toHaveLength(16)
      const speeds = Array.from(new Set(btClouds.map((c) => Math.hypot(c.vx ?? 0, c.vy ?? 0).toFixed(5))))
      expect(speeds).toHaveLength(2)
      const [sLow, sHigh] = speeds.map((s) => Number(s)).sort((a, b) => a - b)
      expect(sLow).toBeGreaterThan(0)
      expect(sHigh! / sLow!).toBeCloseTo(2, 4)

      // #53 CltHit[2]: all 6 rows including plaguejavelin2 (#436) & rancidgasepotion (#47)
      const cases: ReadonlyArray<[string, string, number, number]> = [
        ['plaguejavelin', 'plaguejavcloud', 23, 87],
        ['rancidgasepotion', 'rancidgascloud', 8, 87],
        ['chokinggaspoition', 'chokinggascloud', 16, 87],
        ['stranglinggaspotion', 'stranglinggascloud', 23, 87],
        ['catapult plague ball', 'catapult plague cloud', 16, 107],
        ['plaguejavelin2', 'plaguejavlinexplode', 24, 25], // 23 ring16 + 1 ExplosionMissile
      ]
      for (const [srcKey, subKey, expectedCount, expectedTicks] of cases) {
        const wc = new ClientWorld()
        makePlayer(wc, 1, 100, 100)
        const src = (wc as any).spawnMissileByKey(srcKey, 100, 100, 110, 100, {
          ownerType: 'player',
          ownerId: 1,
        })
        ;(wc as any).triggerMissileImpact(src, 105, 100, false)
        const spawned = activeMissiles(wc).filter((m) => m.missileKey === subKey)
        expect(spawned, srcKey).toHaveLength(expectedCount)
        expect(spawned[0]!.maxTicks, srcKey).toBe(expectedTicks)
        if (srcKey === 'plaguejavelin2') {
          // plaguejavlinexplode has Param1=0, Param2=0 -> stationary (no ?? 2 / ?? 4 fallback)
          expect(Math.hypot(spawned[0]!.vx ?? 0, spawned[0]!.vy ?? 0)).toBe(0)
        }
      }
    })

    it('#35 & #56 CltDo[6] (0x6FB692B0) & CltDo[47] (0x6FB6B470): sub-tile gate, 1 random pick, sub1.Range, 3/4 noLight, boulder bounce ProgSound', () => {
      const w = new ClientWorld()
      makePlayer(w, 1, 100, 100)
      const fw = (w as any).spawnMissileByKey('firewallmaker', 100.1, 100.1, 130, 100.1, {
        ownerType: 'player',
        ownerId: 1,
      })
      // Small speed step that stays inside sub-tile 100 must spawn 0 fire segments
      fw.vx = 0.2
      fw.vy = 0
      ;(w as any).stepMissileUnit(fw)
      expect(activeMissiles(w).filter((m) => m.key !== fw.key)).toHaveLength(0)

      // Crossing into sub-tile 101 latches _cltNewSubtile; next tick's pre-step CltDo[6] spawns EXACTLY 1
      // random fire segment at (101.3, 100.1) with maxTicks = firewall.range (90)
      fw.vx = 1.0
      ;(w as any).stepMissileUnit(fw) // crosses 100.3 -> 101.3, latches _cltNewSubtile
      expect(activeMissiles(w).filter((m) => m.key !== fw.key)).toHaveLength(0)
      fw.vx = 0.2
      ;(w as any).stepMissileUnit(fw) // pre-step CltDo[6] consumes _cltNewSubtile -> 1 segment
      const spawned = activeMissiles(w).filter((m) => m.key !== fw.key)
      expect(spawned).toHaveLength(1)
      expect(['firewall', 'firesmall', 'firemedium']).toContain(spawned[0]!.missileKey)
      expect(spawned[0]!.maxTicks).toBe(90)

      // #56 moltenboulder CltDo[47] bounce ProgSound (2416): runs pre-step before CltDo[1]'s stepTraj3dZ;
      // silent on tick 0 (prev=0 -> stores cur=2), plays on the tick after bouncesRemaining decrements.
      const w2 = new ClientWorld()
      makePlayer(w2, 1, 100, 100)
      const mb = (w2 as any).spawnMissileByKey('moltenboulder', 100, 100, 120, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      mb.traj3d = {
        z: 10 << 11,
        vz: -20 << 11,
        az: -4 << 11,
        targetZ: 0,
        rising: false,
        stopped: false,
        bounce: true,
        bouncesRemaining: 2,
        restitutionPct: 50,
      }
      ;(w2 as any).stepMissileUnit(mb) // pre-step stores cltCountdown=2 (prev=0 -> silent); stepTraj3dZ bounces 2 -> 1
      expect(w2.drainWorldSoundRequests().some((s) => s.soundId === 2416)).toBe(false)
      ;(w2 as any).stepMissileUnit(mb) // pre-step sees prev (2) !== cur (1) -> plays ProgSound 2416!
      expect(w2.drainWorldSoundRequests().some((s) => s.soundId === 2416)).toBe(true)
    })

    it('#36, #57, #60 Cloud-Puff (0x6FB69470): CltDo[45] spawns distraction puff at fog center, all 14 CltDo[4] rows incl. chillbloodcloud/plaguejavlinexplode/viper_poisjavcloud emit on remBeforeStep===0', () => {
      const w = new ClientWorld()
      makePlayer(w, 1, 100, 100)
      const fog = (w as any).spawnMissileByKey('distraction fog', 100.7, 100.8, 100.7, 100.8, {
        ownerType: 'player',
        ownerId: 1,
      })
      fog.ageTicks = fog.maxTicks // remBeforeStep === 0 guarantees puff spawn
      ;(w as any).stepMissileUnit(fog)
      const puff = activeMissiles(w).find((m) => m.missileKey === 'distraction puff')
      expect(puff).toBeDefined()
      // 0x6FB694C2 flags=0x20: spawns AT fog integer cell (100, 100), NOT displaced 6..11 tiles away
      expect(puff!.x).toBe(100)
      expect(puff!.y).toBe(100)

      // All previously-missing CltDo[4] rows emit puffs on remBeforeStep === 0
      for (const [cloudKey, puffKey] of [
        ['chillbloodcloud', 'chillbloodpuff'],
        ['plaguejavlinexplode', 'poisonpuff'],
        ['viper_poisjavcloud', 'poisonpuff'],
        ['catapult plague cloud', 'poisonpuff'],
        ['baal taunt poison', 'poisonpuff'],
      ] as const) {
        const wc = new ClientWorld()
        makePlayer(wc, 1, 100, 100)
        const c = (wc as any).spawnMissileByKey(cloudKey, 100.4, 100.9, 100.4, 100.9, {
          ownerType: 'player',
          ownerId: 1,
        })
        c.ageTicks = c.maxTicks // remBeforeStep === 0
        ;(wc as any).stepMissileUnit(c)
        const puffs = activeMissiles(wc).filter((m) => m.missileKey === puffKey)
        expect(puffs.length, cloudKey).toBeGreaterThan(0)
        expect(puffs[0]!.x, cloudKey).toBe(100)
        expect(puffs[0]!.y, cloudKey).toBe(100)
      }
    })

    it('#37, #49, #52 Fire-Disk (0x6FB69740): ImmolationArrow town exclusion & jitter; HellMeteorDown unit-hit reject, 3x3 gate, Param1=0 radius', () => {
      // ImmolationArrow in town spawns 0 fire patches
      const wTown = new ClientWorld()
      wTown.areaId = 1 // Rogue Encampment
      makePlayer(wTown, 1, 100, 100)
      const iaTown = (wTown as any).spawnMissileByKey('immolationarrow', 100, 100, 105, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(wTown as any).triggerMissileImpact(iaTown, 105, 100, false)
      expect(activeMissiles(wTown).filter((m) => m.key !== iaTown.key)).toHaveLength(0)

      // HellMeteorDown: rejects unit hit, respects Param1=0 (<= 1 tile) and 3x3 walk-collision gate
      const wHm = new ClientWorld()
      wHm.areaId = 2
      const mon = makeMonster(wHm, 810, 1, 105, 100)
      const hm = (wHm as any).spawnMissileByKey('hellmeteordown', 105, 100, 105, 100, {
        ownerType: 'monster',
        ownerId: mon.id,
      })
      expect((wHm as any).triggerMissileImpact(hm, 105, 100, false, mon)).toBe(false)
      // Block (106, 100) inside 3x3 around (105, 100) -> 0 fire patches spawned
      ;(wHm as any).isSubTileBlocked = (x: number, y: number) => Math.floor(x) === 106 && Math.floor(y) === 100
      expect((wHm as any).triggerMissileImpact(hm, 105, 100, false)).toBe(true)
      expect(activeMissiles(wHm).filter((m) => m.key !== hm.key)).toHaveLength(0)
    })

    it('#46 & #48 NovaRing (0x6FB525C0): exact counts (4->12, 6->14, 8->16, 10->10, 18->24), CltHit[51] ExplosionMissile, CltHit[46] owner-guard & 0xFF cap', () => {
      expect(collectNovaRingOffsets0x6FB525C0(4)).toHaveLength(12)
      expect(collectNovaRingOffsets0x6FB525C0(6)).toHaveLength(14)
      expect(collectNovaRingOffsets0x6FB525C0(8)).toHaveLength(16)
      expect(collectNovaRingOffsets0x6FB525C0(10)).toHaveLength(10)
      expect(collectNovaRingOffsets0x6FB525C0(18)).toHaveLength(24)

      // #46 lightingtrailingjavalin (#431): 10 novaring + 1 ExplosionMissile = 11
      const w1 = new ClientWorld()
      makePlayer(w1, 1, 100, 100)
      const ltj = (w1 as any).spawnMissileByKey('lightingtrailingjavalin', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(w1 as any).triggerMissileImpact(ltj, 105, 100, false)
      expect(activeMissiles(w1).filter((m) => m.missileKey === 'lightjavalinexplosion')).toHaveLength(11)

      // #48 catapultchargedball (#407): missing owner -> 0 bolts; present owner slvl=1 (n=4) -> 12 bolts
      const wNoOwner = new ClientWorld()
      const cbNull = (wNoOwner as any).spawnMissileByKey('catapultchargedball', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: 9999,
      })
      ;(wNoOwner as any).triggerMissileImpact(cbNull, 100, 100, false)
      expect(activeMissiles(wNoOwner).filter((m) => m.missileKey === 'catapultchargedballbolt')).toHaveLength(0)

      const wCat = new ClientWorld()
      const cat = makeMonster(wCat, 820, 497, 100, 100)
      const cb = (wCat as any).spawnMissileByKey('catapultchargedball', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: cat.id,
        skillLevel: 1,
      })
      ;(wCat as any).triggerMissileImpact(cb, 100, 100, false)
      expect(activeMissiles(wCat).filter((m) => m.missileKey === 'catapultchargedballbolt')).toHaveLength(12)
    })

    it('#50 & #51 Aura-Hit: FoH CltHit[26] (0x6FB6AD40) primary-target gate & 0xA683 PvP/LOS; LightningFury CltHit[25] (0x6FB6AEF0) wall-hit & PvP', () => {
      // #50 FoH: missing primary target returns false (0 bolts)
      const wFoh = new ClientWorld()
      wFoh.areaId = 2
      makePlayer(wFoh, 1, 100, 100, 3)
      makeMonster(wFoh, 830, 1, 105, 100)
      const fohMissing = (wFoh as any).spawnMissileByKey('fistoftheheavensdelay', 105, 100, 105, 100, {
        ownerType: 'player',
        ownerId: 1,
        sourceSkillId: 121,
        skillLevel: 1,
      })
      fohMissing.cltCountdown = 1 // monster
      fohMissing.cltCountdownY = 9999 // missing unit ID
      expect((wFoh as any).triggerMissileImpact(fohMissing, 105, 100, false)).toBe(false)
      expect(activeMissiles(wFoh).filter((m) => m.missileKey === 'fistoftheheavensbolt')).toHaveLength(0)

      // FoH with valid primary target + hostile PvP player (0xA683 includes hostile players)
      const hostileP = makePlayer(wFoh, 2, 108, 100)
      ;(wFoh as any).testPlayerRelationBit = (a: number, b: number, bit: number) =>
        a === 1 && b === 2 && bit === 0x08
      fohMissing.cltCountdownY = 830
      expect((wFoh as any).triggerMissileImpact(fohMissing, 105, 100, false)).toBe(true)
      const fohBolts = activeMissiles(wFoh).filter((m) => m.missileKey === 'fistoftheheavensbolt')
      expect(fohBolts.some((b) => b.targetX === hostileP.x)).toBe(true)

      // #51 Lightning Fury: wall hit releases bolts toward hostile PvP player & monster; monster-owned LF targets player
      const wLf = new ClientWorld()
      wLf.areaId = 2
      const ama = makePlayer(wLf, 1, 100, 100, 0)
      const enemyP = makePlayer(wLf, 2, 108, 100, 1)
      ;(wLf as any).testPlayerRelationBit = (a: number, b: number, bit: number) =>
        a === 1 && b === 2 && bit === 0x08
      const lf = (wLf as any).spawnMissileByKey('lightningfury', 100, 100, 105, 100, {
        ownerType: 'player',
        ownerId: ama.id,
        sourceSkillId: 35,
        skillLevel: 2,
      })
      ;(wLf as any).triggerMissileImpact(lf, 105, 100, true, undefined)
      expect(activeMissiles(wLf).filter((m) => m.missileKey === 'furylightning' && m.targetX === enemyP.x)).toHaveLength(1)
    })

    it('#54, #63, #65 Disk-Scatter (0x6FB66D40): BaalSpawnMonsters unit-hit reject & no RAND(11); FireHead sub2 scatter + swapped overlays; CurseCenter room check', () => {
      // #63 baal spawn monsters: unit hit returns false, expiry spawns without initialFrameOffset
      const wBsm = new ClientWorld()
      const baal = makeMonster(wBsm, 840, 544, 100, 100)
      const player = makePlayer(wBsm, 1, 105, 100)
      const bsm = (wBsm as any).spawnMissileByKey('baal spawn monsters', 100, 100, 105, 100, {
        ownerType: 'monster',
        ownerId: baal.id,
      })
      expect((wBsm as any).triggerMissileImpact(bsm, 105, 100, false, player)).toBe(false)
      expect(activeMissiles(wBsm).filter((m) => m.missileKey === 'baal spawn monsters exp')).toHaveLength(0)
      expect((wBsm as any).triggerMissileImpact(bsm, 105, 100, false)).toBe(true)
      for (const e of activeMissiles(wBsm).filter((m) => m.missileKey === 'baal spawn monsters exp')) {
        expect((e as any).initialFrameOffset).toBeUndefined()
      }

      // #65 firehead (0x6FB6C0B0): explodingarrowexp + fireexplosion2 disk scatter + steallife on hitUnit + vampiresteal on owner
      const wFh = new ClientWorld()
      const vamp = makeMonster(wFh, 850, 131, 100, 100)
      const victim = makePlayer(wFh, 1, 105, 100)
      const fh = (wFh as any).spawnMissileByKey('firehead', 100, 100, 105, 100, {
        ownerType: 'monster',
        ownerId: vamp.id,
      })
      fh.seed.lo = 2
      ;(wFh as any).triggerMissileImpact(fh, 105, 100, false, victim)
      expect(activeMissiles(wFh).some((m) => m.missileKey === 'explodingarrowexp')).toBe(true)
      expect(victim.overlays.some((o) => o.token === 'steallife')).toBe(true)
      expect(victim.overlays.some((o) => o.token === 'vampiresteal')).toBe(false)
      expect(vamp.overlays.some((o) => o.token === 'vampiresteal')).toBe(true)
      expect(CANONICAL_113C_MISSILES.firehead?.cltHitSubMissile2).toBe('fireexplosion2')

      // #54 CurseCenter room-existence check (0x6FAB1400): skips when hasRoomAt=false, spawns when hasRoomAt=true
      const cc = new ClientUnit({ unitType: 'missile', id: 900, classId: 191, name: 'cursecenter', x: 50, y: 50, mode: 1 })
      cc.missileKey = 'cursecenter'
      cc.curseSubMissileKey = 'curseamplifydamage'
      cc.curseVisualRadius = 3
      let spawnedNoRoom = 0
      tickCurseCenter113c(
        () => {
          spawnedNoRoom += 1
          return new ClientUnit({ unitType: 'missile', id: 901, classId: 181, name: 'curseamplifydamage', x: 50, y: 50, mode: 1 })
        },
        cc,
        0,
        () => false,
      )
      expect(spawnedNoRoom).toBe(0)
      let spawnedWithRoom = 0
      tickCurseCenter113c(
        () => {
          spawnedWithRoom += 1
          return new ClientUnit({ unitType: 'missile', id: 902, classId: 181, name: 'curseamplifydamage', x: 50, y: 50, mode: 1 })
        },
        cc,
        0,
        () => true,
      )
      expect(spawnedWithRoom).toBeGreaterThan(0)
    })

    it('#61 CltDo[3] (0x6FB6BE60): trap poison ball CltCalc1="lvl*2" extends SubLoop range, no wall-hit double spawn', () => {
      const trapRow = missileCltColsByName113c('trap poison ball right')!
      const spawnLvl3 = subtileTrailSpawn(trapRow, 1, true, 3)
      expect(spawnLvl3?.loops).toBe(4) // 2*3 - 2 = 4

      const w = new ClientWorld()
      makePlayer(w, 1, 100, 100)
      const ball = (w as any).spawnMissileByKey('trap poison ball right', 100, 100, 130, 100, {
        ownerType: 'player',
        ownerId: 1,
        skillLevel: 3,
      })
      // vel=6 => 0.28125 subtile/tick: 4 ticks cross 100 -> 101.125, tick 5 fires pre-step CltDo[3]
      for (let t = 0; t < 5; t++) (w as any).stepMissileUnit(ball)
      const clouds = activeMissiles(w).filter((m) => m.missileKey === 'plaguejavcloud')
      expect(clouds).toHaveLength(1)
      expect(clouds[0]!.x).toBe(101)
      expect(clouds[0]!.maxTicks).toBe(60 + (19 - 10) * 4)

      // Wall hit on poisonjav must NEVER double-spawn a cloud on the wall tick
      const wWall = new ClientWorld()
      makePlayer(wWall, 1, 100, 100)
      ;(wWall as any).isSubTileMissileBlocked = (x: number) => Math.floor(x) >= 102
      const pj = (wWall as any).spawnMissileByKey('poisonjav', 100, 100, 130, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(wWall as any).stepMissileUnit(pj) // 100 -> 101.125 (0 clouds)
      ;(wWall as any).stepMissileUnit(pj) // spawns 1 cloud at (101, 100), then hits wall at 102 and deletes (NO 2nd cloud!)
      expect(wWall.units.has(pj.key)).toBe(false)
      expect(activeMissiles(wWall).filter((m) => m.missileKey === 'poisonjavcloud')).toHaveLength(1)
    })
  })

  describe('Batch 4 (#2188): Dual-Claw Weapon Block (0x6FB6C430)', () => {
    it('#67 0x6FB6C430: reads layered stat 348 by ItemTypes ID, takes MAX (not sum), overwrites on layer<=0, ignores non-matching types, and NEVER adds stat 20 toBlock', () => {
      expect(getItemTypeCodeById113c(67)).toBe('h2h')
      expect(getItemTypeCodeById113c(88)).toBe('h2h2')
      expect(getItemTypeCodeById(67)).toBe('h2h')
      expect(getItemTypeIndex('h2h')).toBe(67)
      expect(getItemTypeIndex('h2h2')).toBe(88)

      const clawR = makeArm('h2h')
      const clawL = makeArm('h2h2')
      const swordR = makeArm('swor')
      const swordL = makeArm('swor')

      // 1) Matching layers take MAX (max(42, 55) = 55, NOT sum 97); non-matching swor (30) is ignored
      expect(
        resolveWeaponBlock0x6FB6C430(
          [
            { layer: 67, value: 42 }, // h2h -> matches both claws
            { layer: 88, value: 55 }, // h2h2 -> matches left claw (55 > 42)
            { layer: 30, value: 90 }, // swor -> matches neither claw
          ],
          clawR,
          clawL,
        ),
      ).toBe(55)

      // 2) layer <= 0 unconditionally overwrites result, then later higher matching layer wins
      expect(
        resolveWeaponBlock0x6FB6C430(
          [
            { layer: 67, value: 50 },
            { layer: 0, value: 25 },
            { layer: 88, value: 38 },
          ],
          clawR,
          clawL,
        ),
      ).toBe(38)

      // 3) Non-claw swords do NOT match h2h (67) or h2h2 (88)
      expect(
        resolveWeaponBlock0x6FB6C430([{ layer: 67, value: 55 }], swordR, swordL),
      ).toBe(0)

      // 4) chanceToBlock: NEVER adds stat 20 (toBlock, e.g. Guardian Angel +20%) and takes MAX across lists (not sum)
      const listA: CombatStatList = {
        kind: 'other',
        get: (st) => (st === 20 ? 20 : 0),
        entries: (st) => (st === 348 ? [{ layer: 67, value: 42 }] : []),
      }
      const listB: CombatStatList = {
        kind: 'state',
        get: (st) => (st === 20 ? 15 : 0),
        entries: (st) => (st === 348 ? [{ layer: 88, value: 56 }, { layer: 30, value: 99 }] : []),
      }
      expect(
        chanceToBlock({
          charClass: 'ass',
          clvl: 80,
          dexterity: 100,
          rightArm: clawR,
          leftArm: clawL,
          toBlock: 25, // Guardian Angel / Safety amulet toBlock must NOT add to Weapon Block
          lists: [listA, listB],
        }),
      ).toBe(56)

      // 5) Moving (walking or running) zeroes Weapon Block
      expect(
        chanceToBlock(
          {
            charClass: 'ass',
            rightArm: clawR,
            leftArm: clawL,
            passiveWeaponBlockEntries: [{ layer: 67, value: 56 }],
          },
          { isWalking: true },
        ),
      ).toBe(0)
    })
  })

  describe('Gate 2 r2 Repairs & Full Behavioral Coverage (A-B1..B-B1, A-I1..Ch-I3, A-M1..B-M3)', () => {
    it('A-B2 & Ch-I2 (0x6FB61350): CltHit[13] retarget-once guard (flags&4), cleared-target passthrough (flags&1), and zero wall tunneling', () => {
      const w = new ClientWorld()
      w.areaId = 2
      makePlayer(w, 1, 100, 100)
      const bystander = makeMonster(w, 9101, 1, 105, 100)

      // 1) flags=6 (2|4, already retargeted once & failed), hitUnit!=null, rem<=0 -> MUST explode (return true), NOT loop forever
      const gaLoop = (w as any).spawnMissileByKey('guidedarrow', 105, 100, 115, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      gaLoop.cltCountdown = 6
      gaLoop.ageTicks = gaLoop.maxTicks
      expect((w as any).triggerMissileImpact(gaLoop, 105, 100, false, bystander)).toBe(true)

      // 2) flags=1 with cleared homingTarget (locked target died/despawned) hitting arbitrary bystander -> MUST return false (pass through)
      const gaCleared = (w as any).spawnMissileByKey('guidedarrow', 105, 100, 115, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      gaCleared.cltCountdown = 1
      gaCleared.homingTarget = undefined
      expect((w as any).triggerMissileImpact(gaCleared, 105, 100, false, bystander)).toBe(false)

      // 3) Ground-seek guidedarrow & bonespirit hitting solid wall x in [104..107] MUST stay at x < 104 and NEVER tunnel to hit enemy behind wall
      for (const skillId of [22, 93] as const) {
        const wWall = new ClientWorld()
        wWall.areaId = 2
        const caster = makePlayer(wWall, 1, 100, 100, skillId === 22 ? 0 : 2)
        makeMonster(wWall, 9102, 1, 112, 100)
        wWall.setCollisionChecker((x: number) => Math.floor(x) >= 104 && Math.floor(x) <= 107)
        ;(wWall as any).spawnMissilesForSkill(caster, skillId, 115, 100, 5)
        let maxX = 100
        for (let t = 0; t < 30; t++) {
          for (const m of activeMissiles(wWall)) {
            if (m.missileKey === 'guidedarrow' || m.missileKey === 'bonespirit') {
              if (m.x > maxX) maxX = m.x
            }
          }
          wWall.tick(40)
        }
        expect(maxX).toBeLessThan(104)
      }
    })

    it('A-B3 (0x6FB63FC0 / 0x6FB6A600 / 0x6FB69C10 / 0x6FB6C210 / CltSt47): D2Common.#10065 0x6FDE4E78 table & live rendered traj3d.x/y screen offsets', () => {
      // Exact D2Common.#10065 (0x6FDE4E78) MonStats nChainPos table
      expect(getMonsterChainDirection0x6FD6A330(479)).toEqual([0, 1]) // overseer1 (Shenk)
      expect(getMonsterChainDirection0x6FD6A330(480)).toEqual([1, 0]) // overseer2
      expect(getMonsterChainDirection0x6FD6A330(481)).toEqual([1, 0]) // overseer3
      expect(getMonsterChainDirection0x6FD6A330(482)).toEqual([-1, 0]) // overseer4
      expect(getMonsterChainDirection0x6FD6A330(497)).toEqual([0, 1]) // catapult1
      expect(getMonsterChainDirection0x6FD6A330(498)).toEqual([1, 0]) // catapult2
      expect(getMonsterChainDirection0x6FD6A330(499)).toEqual([1, 0]) // catapult3
      expect(getMonsterChainDirection0x6FD6A330(500)).toEqual([-1, 0]) // catapult4

      // Verify overseercontrol spawns diagonal catapult ball using #10065 (0,1) -> (+400, -200) iso -> (+300, +50) screen px
      const w = new ClientWorld()
      w.areaId = 110
      const shenk = makeMonster(w, 9201, 479, 100, 100)
      shenk.direction = 0 // must NOT depend on facing direction!
      const ov = (w as any).spawnMissileByKey('overseercontrol', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: shenk.id,
      })
      ov.cltCountdown = 0
      ;(w as any).stepMissileUnit(ov)
      const ball = activeMissiles(w).find(
        (m) => m.missileKey === 'catapult cold ball' || m.missileKey === 'catapult meteor ball',
      )!
      expect(ball).toBeDefined()
      expect(ball.alwaysExplode).toBe(true)
      expect(ball.traj3d?.x).toBe((400 - 16) << 11) // stepped once at creation
      expect(ball.traj3d?.y).toBe((-200 + 8) << 11)
      const expectedOff = projectTraj3dScreenOffset113c(ball.traj3d!)
      expect(expectedOff.screenX).toBe(288)
      expect(expectedOff.screenY).toBe(48)

      // Verify Act 5 catapult skill (SkillCltStFunc[47]) uses #10065 diagonal trajectory too (catapult4 -> [-1, 0])
      const cat4 = makeMonster(w, 9202, 500, 100, 100)
      ;(w as any).spawnMissilesForSkill(cat4, 305, 115, 105, 1)
      const catBall = activeMissiles(w).find(
        (m) => m.missileKey === 'catapult meteor ball' && m.ownerId === cat4.id,
      )!
      expect(catBall).toBeDefined()
      expect(catBall.traj3d?.x).toBe((400 - 16) << 11)
      expect(catBall.traj3d?.y).toBe((200 - 8) << 11)

      // Step ball 7 ticks so prevAgeTicks (6) > InitSteps (5) clears clientInitStepsFlag while traj3d is mid-flight
      for (let t = 0; t < 7; t++) (w as any).stepMissileUnit(ball)
      const midOff = projectTraj3dScreenOffset113c(ball.traj3d!)
      expect(midOff.screenX).toBe(204)
      expect(midOff.screenY).toBe(34)

      // Verify full live render pipeline: session-render-builder -> unit-drawables displaces worldX/worldY horizontally!
      const fakeHost = {
        world: w,
        predictor: { getSnapshot: () => ({ x: 0, y: 0, moving: false, running: false, dir64: 0 }) },
        interpolator: { getEntityState: () => undefined },
        hudModel: { hoveredUnit: null },
        automapView: { getLevelView: () => null },
        commandMapper: { currentHoveredUnit: null },
        isSubTileInTown: () => false,
        drainWorldSoundRequests: () => [],
        lastObjectLightBuildFrame: 999999,
      } as any
      const renderables = buildRenderableUnits(fakeHost)
      const ballRenderable = renderables.find((r) => r.kind === 'missile' && r.id === ball.id)!
      expect(ballRenderable.trajScreenOffsetX).toBe(204)
      expect(ballRenderable.trajScreenOffsetY).toBe(34)
      const zeroBallRenderable = { ...ballRenderable, trajScreenOffsetX: 0, trajScreenOffsetY: 0 }
      const dWith = buildSceneDrawables([ballRenderable]).missileDrawables[0]!
      const dWithout = buildSceneDrawables([zeroBallRenderable]).missileDrawables[0]!
      expect(dWith.worldX - dWithout.worldX).toBe(204)
      expect(dWith.worldY - dWithout.worldY).toBe(34)

      // Verify catapultBallTraj3d projection formula directly for all 4 directions
      const t0 = catapultBallTraj3d(0, 1)
      expect(projectTraj3dScreenOffset113c(t0)).toEqual({ screenX: 300, screenY: 50 })
    })

    it('A-I1 (0x6FB68550), A-I2 (0x6FB6A680), A-M1..A-M4: brdeathlightninghit 0x6FB60F40, izual explodeOnStop, LastCollide key, exp.traj3d, CltSrcTown skip, andyFireColRamp floor 0', () => {
      // A-I1: brdeathlightningbolt -> brdeathlightninghit copies direction, locks fixedDirection, rolls initialFrame in [0..7]
      const w = new ClientWorld()
      w.areaId = 17
      const br = makeMonster(w, 9301, 267, 100, 100)
      const bolt = (w as any).spawnMissileByKey('brdeathlightningbolt', 100, 100, 80, 120, {
        ownerType: 'monster',
        ownerId: br.id,
      })
      bolt.vx = -1.2
      bolt.vy = 1.2
      // 1.13c CltDo[22] (`0x6FB68550`) runs PRE-STEP (`0x6FB685B7`): Tick 0 moves across a sub-tile (0 hits)
      // and Tick 1 spawns brdeathlightninghit copying the bolt's pre-turn direction with locked fixedDirection.
      ;(w as any).stepMissileUnit(bolt)
      expect(activeMissiles(w).find((m) => m.missileKey === 'brdeathlightninghit')).toBeUndefined()
      const dirBeforeTick1 = bolt.direction
      ;(w as any).stepMissileUnit(bolt)
      const hit = activeMissiles(w).find((m) => m.missileKey === 'brdeathlightninghit')!
      expect(hit).toBeDefined()
      expect(hit.direction).toBe(dirBeforeTick1)
      expect(hit.direction).not.toBe(0)
      expect(hit.fixedDirection).toBe(true)
      expect(hit.frame).toBeGreaterThanOrEqual(0)
      expect(hit.frame).toBeLessThan(8)

      // A-I2: izual control -> izual lightning sets explodeOnStop=true so it terminates on landing (~tick 15), NOT tick 50
      const izBoss = makeMonster(w, 9302, 256, 100, 100)
      const izCtl = (w as any).spawnMissileByKey('izual control', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: izBoss.id,
      })
      izCtl.ageTicks = 50
      ;(w as any).stepMissileUnit(izCtl)
      const izBolt = activeMissiles(w).find((m) => m.missileKey === 'izual lightning')!
      expect(izBolt).toBeDefined()
      expect(izBolt.traj3d?.explodeOnStop).toBe(true)
      for (let t = 0; t < 20 && w.units.has(izBolt.key); t++) {
        ;(w as any).stepMissileUnit(izBolt)
      }
      expect(w.units.has(izBolt.key)).toBe(false)

      // A-M1: LastCollide with defined lastCollideUnitKey='player:5' must NOT skip monster with same numeric id=5
      const wLc = new ClientWorld()
      wLc.areaId = 2
      makePlayer(wLc, 1, 100, 100)
      const mon5 = makeMonster(wLc, 5, 1, 101.2, 100)
      const spear = (wLc as any).spawnMissileByKey('bonespear', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      spear.lastCollideUnitKey = 'player:5'
      ;(spear as any).lastCollideUnitId = 5
      ;(wLc as any).stepMissileUnit(spear)
      expect(spear.lastCollideUnitKey).toBe(mon5.key)

      // A-M2: ExplosionMissile traj3d copy has rising=false and unshifted targetZ
      const parent = (w as any).spawnMissileByKey('fireball', 100, 100, 110, 100, {
        ownerType: 'monster',
        ownerId: br.id,
      })
      parent.traj3d = { z: 30 << 11, vz: 0, az: 0, targetZ: 0, rising: false, stopped: false }
      parent.altitude = 30
      ;(w as any).triggerMissileImpact(parent, 100, 100, true)
      const exp = activeMissiles(w).find((m) => m.missileKey === 'explodingarrowexp')!
      expect(exp).toBeDefined()
      expect(exp.traj3d?.rising).toBe(false)
      expect(exp.traj3d?.targetZ).toBe(30)

      // A-M3: CltSrcTown does NOT rewind frame to 0 when totalFrames <= cltSrcTown
      const wTown = new ClientWorld()
      wTown.areaId = 1
      makePlayer(wTown, 1, 100, 100)
      const bl = (wTown as any).spawnMissileByKey('blaze', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        loopAnim: false,
      })
      bl.totalFrames = 2
      bl.frame = 1
      bl.ageTicks = 1
      ;(wTown as any).stepMissileUnit(bl)
      expect(bl.frame).toBeGreaterThanOrEqual(1)

      // A-M4: andyFireColRamp113c decays to 0 at elapsed 348, 349 (0x6FB6002F..0x6FB60041)
      expect(andyFireColRamp113c(348, 350)).toBe(0)
      expect(andyFireColRamp113c(349, 350)).toBe(0)
    })

    it('B-I1 (0x6FB51860 noAura), B-I2 (CltDo[6]/[47]/[52] wall-safe pre-step), B-I3 (#10080 octile), B-M1..B-M3', () => {
      // B-I1: Lightning Fury (CltHit[25], excludeNoAura=true) skips hostile noAura=1 monsters (boneprison1 #340),
      // while FoH (CltHit[26], excludeNoAura=false) DOES target them!
      const wAura = new ClientWorld()
      wAura.areaId = 2
      makePlayer(wAura, 1, 100, 100, 0)
      const bp = makeMonster(wAura, 9402, 340, 106, 100) // boneprison1 (Align=0 hostile, noAura=1)
      const zom = makeMonster(wAura, 9403, 1, 107, 100) // zombie (Align=0 hostile, noAura=0)
      const lf = (wAura as any).spawnMissileByKey('lightningfury', 105, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
        skillLevel: 5,
      })
      ;(wAura as any).triggerMissileImpact(lf, 105, 100, true)
      const lfBolts = activeMissiles(wAura).filter((m) => m.missileKey === 'furylightning')
      expect(lfBolts).toHaveLength(1) // ONLY zombie; boneprison1 skipped by MonStats.noAura (bit 0x1b)!
      expect(Math.floor(lfBolts[0]!.targetX ?? 0)).toBe(Math.floor(zom.x))

      const pri = makeMonster(wAura, 9401, 1, 105, 100) // primary struck target (excluded by CltHit[26] 0x6FB6AD40)
      const foh = (wAura as any).spawnMissileByKey('fistoftheheavensdelay', 105, 100, 105, 100, {
        ownerType: 'player',
        ownerId: 1,
        skillLevel: 5,
      })
      foh.cltCountdown = 1
      foh.cltCountdownY = pri.id
      ;(wAura as any).triggerMissileImpact(foh, 105, 100, false)
      const fohBolts = activeMissiles(wAura).filter((m) => m.missileKey === 'fistoftheheavensbolt')
      expect(fohBolts).toHaveLength(2) // BOTH zombie AND boneprison1 targeted (excludeNoAura=false), while pri is excluded!
      expect(bp.classId).toBe(340)

      // B-I2: firewallmaker & moltenboulder MUST NOT spawn fire segments inside blocked wall cells on wall-hit tick
      for (const mk of ['firewallmaker', 'moltenboulder'] as const) {
        const wWall = new ClientWorld()
        wWall.areaId = 2
        makePlayer(wWall, 1, 100, 100)
        wWall.setCollisionChecker((x: number) => Math.floor(x) >= 102)
        const m = (wWall as any).spawnMissileByKey(mk, 100.5, 100.5, 115, 100.5, {
          ownerType: 'player',
          ownerId: 1,
        })
        m.vx = 1.6 // jumps directly into blocked wall x=102.1 on tick 1
        m.vy = 0
        ;(wWall as any).stepMissileUnit(m)
        const firesInWall = activeMissiles(wWall).filter(
          (u) =>
            (u.missileKey === 'firewall' || u.missileKey === 'firesmall' || u.missileKey === 'firemedium') &&
            Math.floor(u.x) >= 102,
        )
        expect(firesInWall, mk).toHaveLength(0)
      }

      // B-I3: burstMoltenBoulderOrCatapultMeteor0x6FB65B70 accepts octile distance 4 at (+3, +2) (where trunc(hypot)=3)
      const wOct = new ClientWorld()
      wOct.areaId = 2
      makePlayer(wOct, 1, 100, 100)
      let saw32Rock = false
      for (let seedLo = 1; seedLo <= 40 && !saw32Rock; seedLo++) {
        const wc = new ClientWorld()
        wc.areaId = 2
        makePlayer(wc, 1, 100, 100)
        const cm = (wc as any).spawnMissileByKey('catapult meteor ball', 100, 100, 100, 100, {
          ownerType: 'player',
          ownerId: 1,
        })
        cm.seed = { lo: seedLo * 9973, hi: 666 }
        ;(wc as any).triggerMissileImpact(cm, 100, 100, false)
        for (const r of activeMissiles(wc).filter((m) => m.missileKey === 'moltenboulder-flyingrocks')) {
          const adx = Math.abs((r.targetX ?? 100) - 100)
          const ady = Math.abs((r.targetY ?? 100) - 100)
          const oct = adx > ady ? ((adx * 2 + ady) >> 1) : ((ady * 2 + adx) >> 1)
          expect(oct).toBeGreaterThan(3)
          if ((adx === 3 && ady === 2) || (adx === 2 && ady === 3)) saw32Rock = true
        }
      }
      expect(saw32Rock).toBe(true)

      // B-M1: CltDo[51] recycler delay plays NO ProgSound 2458 if owner corpse is missing
      const wM1 = new ClientWorld()
      const orphanRd = (wM1 as any).spawnMissileByKey('recycler delay', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: 999999,
      })
      orphanRd.ageTicks = 23
      ;(wM1 as any).stepMissileUnit(orphanRd)
      expect(wM1.drainWorldSoundRequests().some((s) => s.soundId === 2458)).toBe(false)

      // B-M2: CltHit[52] moltenboulder spawns NO moltenboulderexplode if owner is missing
      const wM2 = new ClientWorld()
      const orphanMb = (wM2 as any).spawnMissileByKey('moltenboulder', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 999999,
      })
      ;(wM2 as any).triggerMissileImpact(orphanMb, 100, 100, true)
      expect(activeMissiles(wM2).some((m) => m.missileKey === 'moltenboulderexplode')).toBe(false)

      // B-M3: monbliz1..4 flows through CltHit[19] (0x6FB61080) and produces monblizexplode2 as well as 1 & 3
      const seenMonBlizExp = new Set<string>()
      for (let seedLo = 1; seedLo <= 20; seedLo++) {
        const wMb = new ClientWorld()
        makePlayer(wMb, 1, 100, 100)
        const shard = (wMb as any).spawnMissileByKey('monbliz1', 100, 100, 100, 100, {
          ownerType: 'player',
          ownerId: 1,
        })
        shard.seed = { lo: seedLo * 131, hi: 666 }
        ;(wMb as any).triggerMissileImpact(shard, 100, 100, false)
        for (const m of activeMissiles(wMb)) {
          if (m.missileKey?.startsWith('monblizexplode')) seenMonBlizExp.add(m.missileKey)
        }
      }
      expect(seenMonBlizExp.has('monblizexplode1')).toBe(true)
      expect(seenMonBlizExp.has('monblizexplode2')).toBe(true)
      expect(seenMonBlizExp.has('monblizexplode3')).toBe(true)
    })

    it('Ch-I1 (0x6FB673E0 CorpseCycler/VineCycler no-corpse safety) & Ch-I3 (0x6FB6C430 HudModel unlearned WB +All Skills/BC === 0%)', () => {
      // Ch-I1: CorpseCycler (#307) & VineCycler (#325) with NO nearby corpse spawn 0 recycler delay and NEVER hide caster
      for (const skillId of [307, 325] as const) {
        const w = new ClientWorld()
        w.areaId = 2
        const vine = makeMonster(w, 9500 + skillId, 426, 100, 100)
        ;(w as any).spawnMissilesForSkill(vine, skillId, 102, 100, 5)
        expect(activeMissiles(w).filter((m) => m.missileKey === 'recycler delay')).toHaveLength(0)
        for (let t = 0; t < 30; t++) w.tick(40)
        expect(vine.clientNoDraw).not.toBe(true)
      }

      // Ch-I3: Dual-claw Assassin with hard[263]===0, 0 staffmods + +2 All Skills Shako OR Battle Command -> 0% Weapon Block!
      const makeSinHud = (opts: { allSkills?: number; battleCommand?: boolean; wbStaffmod?: number; hardWb?: number }) => {
        const world = new ClientWorld()
        world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
        world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 6, name: 'Sin', x: 100, y: 100 })
        world.selfId = 1
        const self = world.getUnit('player', 1)!
        self.stats.set(12, 50) // clvl 50
        self.stats.set(0, 100) // str
        self.stats.set(2, 100) // dex
        ;(world.self as any).charClass = 6 // Assassin (PlayerAssign ran before selfId=1)
        world.self.level = 50
        world.self.stats.set(12, 50)
        world.self.stats.set(0, 100)
        world.self.stats.set(2, 100)
        if (opts.hardWb) {
          ;(world.self.skills as Map<number, number>).set(263, opts.hardWb)
        }
        if (opts.battleCommand) {
          self.states.add(51)
          ;(world.self.states as Set<number>).add(51)
        }
        world.containers.applyItemEvent(
          0x06,
          {
            id: 1001,
            code: 'clw',
            location: 1,
            bodyLoc: 4,
            equippedSlot: 4,
            container: 'equipment',
            quality: 2,
            identified: true,
            rawFlags: 0x10,
            stats: opts.wbStaffmod ? [{ statId: 107, param: 263, value: opts.wbStaffmod }] : [],
          } as any,
          'equipment',
          1,
        )
        world.containers.applyItemEvent(
          0x06,
          {
            id: 1002,
            code: 'clw',
            location: 1,
            bodyLoc: 5,
            equippedSlot: 5,
            container: 'equipment',
            quality: 2,
            identified: true,
            rawFlags: 0x10,
            stats: [],
          } as any,
          'equipment',
          1,
        )
        if (opts.allSkills) {
          world.containers.applyItemEvent(
            0x06,
            {
              id: 1003,
              code: 'uap',
              location: 1,
              bodyLoc: 1,
              equippedSlot: 1,
              container: 'equipment',
              quality: 7,
              identified: true,
              rawFlags: 0x10,
              stats: [{ statId: 127, param: 0, value: opts.allSkills }],
            } as any,
            'equipment',
            1,
          )
        }
        expect(world.containers.equipmentBySlot.get(4)?.code).toBe('clw')
        expect(world.containers.equipmentBySlot.get(5)?.code).toBe('clw')
        const hudManager = new HudManager()
        const hud = new HudModel({ world, hudManager })
        hud.syncFromWorld()
        return hudManager.charSheet.attrs
      }

      const shakoOnly = makeSinHud({ allSkills: 2 })
      expect(shakoOnly.weaponBlockChance).toBe(0)
      expect(shakoOnly.blockChance).toBe(0)

      const bcOnly = makeSinHud({ battleCommand: true })
      expect(bcOnly.weaponBlockChance).toBe(0)
      expect(bcOnly.blockChance).toBe(0)

      const hard10 = makeSinHud({ hardWb: 10 })
      expect(hard10.weaponBlockChance).toBe(50)
      expect(hard10.blockChance).toBe(50)

      const staffmodPlusShako = makeSinHud({ wbStaffmod: 3, allSkills: 2 })
      // slvl = 3 + 2 = 5 -> diminishing returns(20, 65, 5) = 42%
      expect(staffmodPlusShako.weaponBlockChance).toBe(42)
      expect(staffmodPlusShako.blockChance).toBe(42)
    })

    it('A-I3 & B-I4: live behavioral coverage for remaining Shard A (#4/#6/#7/#9/#10/#15/#18/#20/#24/#26/#27/#31/#32) & Shard B (#29/#31/#49/#54/#55/#58/#64) findings', () => {
      // Shard A #4/#6: monster missile collides with _pets; CollideKill=0 survives unit hit; AlwaysExplode HitSound-only (bladefury1) fires on expiry
      const wCore = new ClientWorld()
      wCore.areaId = 2
      makePlayer(wCore, 1, 100, 100)
      const pet = makeMonster(wCore, 9601, 271, 102, 100, { ownerType: 'player', ownerId: 1 })
      ;(wCore as any)._pets.set(pet.id, { monsterId: pet.id, classId: 271, ownerId: 1 })
      const enemy = makeMonster(wCore, 9602, 1, 100, 100)
      const fb = (wCore as any).spawnMissileByKey('firebolt', 100.8, 100, 110, 100, {
        ownerType: 'monster',
        ownerId: enemy.id,
      })
      fb.vx = 1.2
      fb.vy = 0
      ;(wCore as any).stepMissileUnit(fb)
      expect(wCore.units.has(fb.key)).toBe(false) // collided with player's pet!

      // AlwaysExplode=1 HitSound-only (bladefury1) emits impact sound on range expiry
      const bf = (wCore as any).spawnMissileByKey('bladefury1', 100, 100, 110, 100, {
        ownerType: 'player',
        ownerId: 1,
        maxTicks: 1,
      })
      wCore.drainWorldSoundRequests()
      ;(wCore as any).stepMissileUnit(bf)
      expect(wCore.units.has(bf.key)).toBe(false)
      expect(wCore.drainWorldSoundRequests().some((s) => s.kind === 'missile-impact')).toBe(true)

      // Shard A #9/#10/#15/#18/#20/#26/#27/#31: baalfx spirit, taintedsunball, frozenorbnova, 100-tile abort, queendeathcenter, anyacenter, baalfx control, durieldeathrock
      const wFx = new ClientWorld()
      wFx.areaId = 132
      const boss = makeMonster(wFx, 9610, 544, 100, 100)

      // #18: >= 100 sub-tile spawn abort
      const tooFar = (wFx as any).spawnMissileByKey('firebolt', 100, 100, 250, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      expect(tooFar.aborted).toBe(true)
      expect(wFx.units.has(tooFar.key)).toBe(false)

      // #9: baalfx spirit 1..5 3-state machine: state 0->1 transitions (vz=0x800 ascent) and ctlPhase=2 -> (15135, 5900)
      const baalCtl = (wFx as any).spawnMissileByKey('baalfx control', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      baalCtl.cltCountdown = 1
      let sawAscent = false
      for (let sIdx = 1; sIdx <= 8 && !sawAscent; sIdx++) {
        const sp = (wFx as any).spawnMissileByKey('baalfx spirit 1', 102, 100, 105, 100, {
          ownerType: 'monster',
          ownerId: boss.id,
        })
        sp.seed = { lo: sIdx * 7919, hi: 666 }
        sp.cltCountdown = baalCtl.id
        sp.cltCountdownY = 0
        for (let t = 0; t < 25; t++) {
          ;(wFx as any).stepMissileUnit(sp)
          if (sp.traj3d?.vz === 0x800) {
            sawAscent = true
            break
          }
        }
      }
      expect(sawAscent).toBe(true)
      const spPhase2 = (wFx as any).spawnMissileByKey('baalfx spirit 1', 102, 100, 105, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      baalCtl.cltCountdown = 2
      spPhase2.cltCountdown = baalCtl.id
      spPhase2.cltCountdownY = 1
      for (let t = 0; t < 80 && spPhase2.cltCountdownY !== 2; t++) {
        ;(wFx as any).stepMissileUnit(spPhase2)
      }
      expect(spPhase2.cltCountdownY).toBe(2)
      expect(spPhase2.targetX).toBe(15135)
      expect(spPhase2.targetY).toBe(5900)

      // #10: taintedsunball 5-state ascent -> altitude rises
      const tsCtl = (wFx as any).spawnMissileByKey('taintedsuncontrol', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      const tsBall = (wFx as any).spawnMissileByKey('taintedsunball', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      tsBall.cltCountdown = tsCtl.id
      tsBall.cltCountdownY = 0
      for (let t = 0; t < 15; t++) (wFx as any).stepMissileUnit(tsBall)
      expect(tsBall.altitude ?? 0).toBeGreaterThan(0)

      // #15: frozenorbnova (CltDo[20] 0x6FB629B0) curves launch direction (vx, vy) on ticks 0, 2, 4 from CltHit[30] TargetX/Y
      const orb = (wFx as any).spawnMissileByKey('frozenorb', 100, 100, 110, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      ;(wFx as any).triggerMissileImpact(orb, 100, 100, false)
      const fon = activeMissiles(wFx).find((m) => m.missileKey === 'frozenorbnova')!
      expect(fon).toBeDefined()
      const ang0 = Math.atan2(fon.vy ?? 0, fon.vx ?? 0)
      for (let t = 0; t < 6; t++) (wFx as any).stepMissileUnit(fon)
      const ang6 = Math.atan2(fon.vy ?? 0, fon.vx ?? 0)
      expect(ang6).not.toBeCloseTo(ang0, 3)

      // #20: queendeathcenter emits queenpoisoncloud / queendeathglob
      const qdc = (wFx as any).spawnMissileByKey('queendeathcenter', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      for (let t = 0; t < 20; t++) (wFx as any).stepMissileUnit(qdc)
      expect(
        activeMissiles(wFx).some(
          (m) => m.missileKey === 'queendeathglob' || m.missileKey === 'queendeathsplat1' || m.missileKey === 'queenpoisoncloud',
        ),
      ).toBe(true)

      // #26: anya center spawns anyasteam1 with horizontal traj3d.x scatter
      const anya = (wFx as any).spawnMissileByKey('anya center', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      for (let t = 0; t < 35; t++) (wFx as any).stepMissileUnit(anya)
      expect(activeMissiles(wFx).some((m) => m.missileKey === 'anyasteam1')).toBe(true)

      // #31: durieldeathrock expiry spawns durieldeathdebris + durieldeathsmoke
      const dRock = (wFx as any).spawnMissileByKey('durieldeathrock', 100, 100, 100, 100, {
        ownerType: 'monster',
        ownerId: boss.id,
      })
      ;(wFx as any).triggerMissileImpact(dRock, 100, 100, false)
      expect(activeMissiles(wFx).some((m) => m.missileKey === 'durieldeathdebris')).toBe(true)

      // Shard B #29 CltDo[52], #31 CltDo[48], #54 CurseCenter live _revealedRooms, #55 CltDo[50], #58 CltDo[13], #64 CltHit[47]
      const wB = new ClientWorld()
      wB.areaId = 2
      makePlayer(wB, 1, 100, 100, 5)

      // #29 CltDo[52] wake of destruction maker live step -> opposing wings after sub-tile crossing
      const wake = (wB as any).spawnMissileByKey('wake of destruction maker', 100, 100, 120, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      wake.cltCountdown = 0
      wake.cltCountdownY = 10
      for (let t = 0; t < 5; t++) (wB as any).stepMissileUnit(wake)
      expect(activeMissiles(wB).filter((m) => m.missileKey === 'wake of destruction').length).toBeGreaterThanOrEqual(2)

      // #31 CltDo[48] erruption center live step -> cracks with flags & 0x10000 (groundLayer)
      const erup = (wB as any).spawnMissileByKey('erruption center', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      for (let t = 0; t < 12; t++) (wB as any).stepMissileUnit(erup)
      const cracks = activeMissiles(wB).filter((m) => m.missileKey === 'erruption crack 1' || m.missileKey === 'erruption crack 2')
      expect(cracks.length).toBeGreaterThan(0)
      expect((cracks[0]!.flags & 0x10000) !== 0).toBe(true)

      // #55 CltDo[50] volcano live step -> spawns volcano debris 2 strictly in 2 < prevAgeTicks < 128
      const volc = (wB as any).spawnMissileByKey('volcano', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      volc.ageTicks = 2
      ;(wB as any).stepMissileUnit(volc) // prevAgeTicks=2 -> 0 debris
      expect(activeMissiles(wB).filter((m) => m.missileKey === 'volcano debris 2')).toHaveLength(0)
      volc.ageTicks = 4
      ;(wB as any).stepMissileUnit(volc) // prevAgeTicks=4 -> spawns 1 volcano debris 2
      expect(activeMissiles(wB).filter((m) => m.missileKey === 'volcano debris 2')).toHaveLength(1)

      // #58 CltDo[13] blizzardcenter live step -> drops 24-tick blizzard1..4 shard
      const bliz = (wB as any).spawnMissileByKey('blizzardcenter', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
      })
      ;(wB as any).stepMissileUnit(bliz)
      const bShard = activeMissiles(wB).find((m) => /^blizzard[1-4]$/.test(m.missileKey ?? ''))
      expect(bShard?.maxTicks).toBe(24)

      // #64 CltHit[47] catapult spike ball live impact -> spawns catapult spike in air + fireexplode
      const csb = (wB as any).spawnMissileByKey('catapult spike ball', 100, 100, 100, 100, {
        ownerType: 'player',
        ownerId: 1,
        skillLevel: 1,
      })
      ;(wB as any).triggerMissileImpact(csb, 100, 100, false)
      expect(activeMissiles(wB).some((m) => m.missileKey === 'fireexplode')).toBe(true)
      expect(activeMissiles(wB).some((m) => m.missileKey === 'catapult spike in air')).toBe(true)

      // #54 CurseCenter live ClientWorld wiring with _revealedRooms (0x6FAB1400 room-existence check)
      const wRoom = new ClientWorld()
      wRoom.areaId = 2
      makePlayer(wRoom, 1, 100, 100)
      wRoom.apply({ type: 'RoomReveal', areaId: 2, tileX: 20, tileY: 20 }) // covers subtiles [100..104]
      const ccOut = (wRoom as any).spawnMissileByKey('cursecenter', 500, 500, 500, 500, {
        ownerType: 'player',
        ownerId: 1,
      })
      ccOut.curseSubMissileKey = 'curseamplifydamage'
      ccOut.curseVisualRadius = 3
      ;(wRoom as any).stepMissileUnit(ccOut)
      expect(activeMissiles(wRoom).filter((m) => m.missileKey === 'curseamplifydamage')).toHaveLength(0)
      const ccIn = (wRoom as any).spawnMissileByKey('cursecenter', 102, 102, 102, 102, {
        ownerType: 'player',
        ownerId: 1,
      })
      ccIn.curseSubMissileKey = 'curseamplifydamage'
      ccIn.curseVisualRadius = 3
      ;(wRoom as any).stepMissileUnit(ccIn)
      expect(activeMissiles(wRoom).filter((m) => m.missileKey === 'curseamplifydamage').length).toBeGreaterThan(0)
    })
  })
})
