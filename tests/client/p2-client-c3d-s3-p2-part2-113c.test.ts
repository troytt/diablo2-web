/**
 * Wave C3d Permanent v1.13c Regression Suite — Client S3 P2 Part 2 (`#2193`, 69 findings).
 *
 * One `describe` block per cluster; every test name starts with the `[0x........]` D2Client VA of the finding it
 * covers. Clusters:
 * - Cluster A — cast-start validators (`SkillCltStFunc` 1/2/5/7/11/17/20/21/22/23/26/28), ammunition and thrown
 *   weapons (`0x6FB50A30`, `CltDo[2]`, `CltDo[42]`), `GetSkillTargetCoordinates` (`0x6FB51340`), the unit filter
 *   (`0x6FB51620`) and the item-cast executor (`0x6FB79030`).
 * - Cluster B — monster skill `CltSt` / `CltDo` (`0x6FB066E0..0x6FB07200`, 16 findings): DiabRun flags,
 *   Submerge/MagottDown/MaggotEgg sequence freeze, `dwFlags` `0x0E` targetability, Nest/EvilHutSpawner spawn
 *   collision (`#11086` + pattern 1), Swarm Move pathing/sequence loop, Mosquito RNG/melee rewind, Resurrect
 *   `NODRAW` clear, AndrialSpray target gate, and MagottUp emerge (`#10595`/`0x0E`/`#10509`/`#10075`/`#10565`).
 * - Cluster C — monster skill `CltSt` / `CltDo` (10 findings): FingerMageSpider (`0x6FB08070`), DiabLight
 *   (`0x6FB08B80`), Inferno family (`0x6FB08C90`), fenris rage (`0x6FB74990`/`0x6FB742B0`), Teleport 2 / Baal
 *   Teleport (`0x6FB744D0`), mon death sentry (`0x6FB74A20`/`0x6FB74B00`), Imp Teleport (`0x6FB75050`), and
 *   CorpseCycler/VineCycler (`0x6FB75670`).
 * - Cluster D — Barbarian movement, Whirlwind & Leap (9 findings): `QueueMeleeAttackFallback` (`0x6FB53040`),
 *   `InitLeapPath` (`0x6FB75F20`), `CltDo[45]` Whirlwind (`0x6FB764B0`), `InitLeapTrajectory` (`0x6FB765B0`),
 *   `StepAndLandLeap` (`0x6FB76AA0`), `CltDo[43]` Leap (`0x6FB76ED0`), `ForceStopLeap` (`0x6FB77290`),
 *   `CltSt[30]` Leap Attack (`0x6FB77550`), and `CltSt[29]` Leap (`0x6FB776C0`).
 * - Cluster E — `CltDo[16]` Jab sound event 3 (`0x6FAC4F40`), `CltDo[18]` Guided Arrow / Bone Spirit /
 *   MonBoneSpirit (`0x6FAC5C40`), `CltDo[35]` Blessed Hammer `PATHTYPE 0x0E` (`0x6FADBE30`), and Druid Elemental
 *   `CltDo[67..69]` via `0x6FB79A50` (`0x6FB79E30`, `0x6FB79D80`, `0x6FB79CD0`).
 * - Cluster F — `CltDo[14]` Royal Strike tier 1 (`0x6FAF0880`), `CltDo[9]` disk scatter (`0x6FAF1100`), S2C `0xA3`
 *   non-progressive (`0x6FB51B10`) & progressive (`0x6FB52950`) dispatchers, `CltDo[82]` Baal Corpse Explode
 *   (`0x6FB745C0`), `CltSt[18]` curse cast (`0x6FB785C0`), `CltDo[33]` Poison Explosion (`0x6FB78710`), `CltDo[31]`
 *   Raise Skeleton/Mage (`0x6FB788A0`), `CltSt[19]` bone cast offset (`0x6FB78980`), `CltDo[30]` curse red light
 *   (`0x6FB78B40`), and `CltDo[91]` Volcano (`0x6FB794E0`).
 *
 * Shared fixture helpers live at the top of the file; later clusters append their own `describe` blocks below.
 */

import { describe, expect, it } from 'vitest'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { LocalMovementPredictor } from '../../src/client/motion/predictor.ts'
import { OutboundRateLimiter } from '../../src/client/session/rate-limiter.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { clientUnitToMonsterTargetInfo } from '../../src/client/ui-model/hud-item-adapter.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import type { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ArmSlotMap } from '../../src/client/world/inventory.ts'
import {
  computeCltDo09DiskScatter0x6FAF1100,
  matchesUnitFilter0x6FB51620,
  resolveSkillTargetCoordinates0x6FB51340,
  searchNextTargetByGuid0x6FB51860,
} from '../../src/client/world/skill-targeting-113c.ts'
import {
  cltStSucceeds113c,
  computeSrvDo039ScatterPoints113c,
  forceStopLeap0x6FB77290,
  initLeapPath0x6FB75F20,
  initLeapTrajectory0x6FB765B0,
  queueMeleeAttackFallback0x6FB53040,
  runCltDo43Leap0x6FB76ED0,
  runCltDo44LeapAttack0x6FB76D00,
  runCltDo45Whirlwind0x6FB764B0,
  stepAndLandLeap0x6FB76AA0,
} from '../../src/client/world/world-skill-missiles.ts'
import { isUnitTargetableCleared113c } from '../../src/client/world/client-unit.ts'
import {
  SEED_InitLowSeed,
  SEED_InitSeed,
  SEED_RollLimitedRandomNumber,
  type D2SeedStrc,
} from '../../src/common/rng/d2-rng.ts'
import { retargetHomingMissile0x6FB61270 } from '../../src/client/world/world-missile-stepper.ts'
import { applyUnitSkillEvent113c } from '../../src/client/world/skill-prg-dispatch-113c.ts'
import { buildSceneDrawables } from '../../src/client/view/unit-drawables.ts'
import { createCurseCenterLight0x6FB78C49 } from '../../src/client/world/curse-center-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../../src/client/world/skill-active-states-113c.ts'
import { dir64FromPoints } from '../../src/common/units/direction.ts'
import { TRAJ_FIXED_SHIFT, projectTraj3dScreenOffset113c, stepTraj3dZ } from '../../src/client/world/quest-fx-horadric-113c.ts'
import { canUseSkillWithWeapon, handsGrantThrowSkill113c } from '../../src/common/skills/skills-meta.ts'
import { getSkillClientRow113c } from '../../src/common/skills/skill-client-113c.ts'
import { SkillSoundController113c } from '../../src/common/audio/skill-sounds-113c.ts'
import {
  MISSILE_EXPLOSION_IDS_113C,
  missileExplosionFlag113c,
} from '../../src/common/skills/missile-explosion-flag-113c.ts'
import { updateWeaponGuidOnRemoval0x6FD6FC70 } from '../../src/common/items/active-weapon-113c.ts'
import { decode0xA5StateSkillEffect } from '../../src/netproto/d2gs/s2c/misc.ts'
import type { ClientCommand, ItemData } from '../../src/netproto/index.ts'

// =================================================================================================
// Shared fixtures
// =================================================================================================

/** Character class ids (`PlayerClass.txt` order). */
const CLASS = { ama: 0, sor: 1, nec: 2, pal: 3, bar: 4, dru: 5, ass: 6 } as const

/** A non-town world (`areaId` 2 = Blood Moor) whose local player is unit `selfId`. */
function createWorld(areaId = 2, selfId = 1): ClientWorld {
  const world = new ClientWorld()
  world.areaId = areaId
  world.selfId = selfId
  return world
}

function addPlayer(world: ClientWorld, id: number, charClass: number, x = 100, y = 100): ClientUnit {
  world.apply({
    type: 'UnitAssign',
    unit: { unitType: 0, id, classId: charClass, name: `Hero${id}`, x, y },
    ...(id === world.selfId ? { isSelf: true } : {}),
  })
  return world.getUnit('player', id)!
}

function addMonster(world: ClientWorld, id: number, classId: number, x = 110, y = 100, mode = 1): ClientUnit {
  world.apply({ type: 'UnitAssign', unit: { unitType: 1, id, classId, x, y, mode, lifePct: mode === 12 ? 0 : 100 } })
  return world.getUnit('monster', id)!
}

/** A dead monster the way the client holds it after its death animation: mode 12 (`MONMODE_DEAD`). */
function addCorpse(world: ClientWorld, id: number, classId: number, x = 110, y = 100): ClientUnit {
  const corpse = addMonster(world, id, classId, x, y, 12)
  corpse.mode = 12
  corpse.dead = true
  return corpse
}

function addObject(world: ClientWorld, id: number, classId: number, x = 110, y = 100): ClientUnit {
  world.apply({ type: 'UnitAssign', unit: { unitType: 2, id, classId, x, y, mode: 0 } })
  return world.getUnit('object', id)!
}

interface ItemFixture {
  id: number
  code: string
  quantity?: number
  stats?: { statId: number; param: number; value: number }[]
  rawFlags?: number
  broken?: boolean
}

/** Puts `item` into body location `slot` (4 = right arm, 5 = left arm) of the local player. */
function equipSelf(world: ClientWorld, slot: number, item: ItemFixture): void {
  ;(world as any)._containers.equipmentBySlot.set(slot, { stats: [], ...item })
}

/** Puts `item` into body location `slot` of remote player `playerId` (the grid S2C 0x9D builds). */
function equipRemote(world: ClientWorld, playerId: number, slot: number, item: ItemFixture): void {
  const remote: Map<number, Map<number, unknown>> = (world as any)._containers.remoteEquipmentByPlayerId
  let slots = remote.get(playerId)
  if (!slots) {
    slots = new ArmSlotMap() as unknown as Map<number, unknown>
    remote.set(playerId, slots)
  }
  slots.set(slot, { stats: [], ...item })
}

function activeMissiles(world: ClientWorld, key?: string): ClientUnit[] {
  const all = world.getUnitsByType('missile')
  return key === undefined ? all : all.filter((m) => m.missileKey === key)
}

/** Starts a skill on `unit` the way a cast command / S2C cast packet does (`D2Client 0x6FB51CF0`). */
function startCast(world: ClientWorld, unit: ClientUnit, skillId: number, x: number, y: number, level = 1): void {
  ;(world as any).applySkillCastToUnit(unit, skillId, x, y, level, true, 1000)
}

/** Runs the skill's client Do (`D2Client 0x6FB52C90`) immediately; returns the Do result. */
function runDo(
  world: ClientWorld,
  unit: ClientUnit,
  skillId: number,
  x: number,
  y: number,
  level = 1,
  secondHand = false,
): boolean {
  return (world as any).spawnMissilesForSkill(unit, skillId, x, y, level, secondHand) !== false
}

function stOk(world: ClientWorld, unit: ClientUnit, skillId: number, x?: number, y?: number): boolean {
  return cltStSucceeds113c(world as any, unit, skillId, x, y)
}

/** Reveals an 8x8-tile room (40x40 sub-tiles) of level `areaId` whose top-left sub-tile is `(subX, subY)`. */
function revealRoom(world: ClientWorld, areaId: number, subX: number, subY: number): void {
  world.apply({ type: 'RoomReveal', areaId, tileX: subX / 5, tileY: subY / 5 })
}

function createMapper(world: ClientWorld): CommandMapper {
  const hudManager = new HudManager()
  const sent: ClientCommand[] = []
  const hudModel = new HudModel({ world, hudManager, onCommand: (cmd) => sent.push(cmd) })
  const predictor = new LocalMovementPredictor()
  predictor.setPosition(100, 100)
  return new CommandMapper({
    world,
    hudManager,
    hudModel,
    predictor,
    rateLimiter: new OutboundRateLimiter({ moveMinIntervalMs: 0 }),
    sendCommand: (cmd) => sent.push(cmd),
  })
}

// Monster classes used below (MonStats.txt / MonStats2.txt rows).
const MON = {
  skeleton1: 0, // corpseSel 1, soft 0, Velocity 3, lUndead
  zombie1: 5, // corpseSel 1, soft 1
  fallen1: 19, // corpseSel 1, soft 1
  chaoshorde1: 106, // corpseSel 0
  akara: 148, // npc, Align 1
  andariel: 156, // boss + primeevil
  crownest1: 206, // corpseSel 1, Velocity 0
} as const

// =================================================================================================
// CLUSTER A — cast-start validators, ammunition / throw, target coordinates, unit filter, item cast
// =================================================================================================

describe('Wave C3d Cluster A — CltSt validators, ammo/throw, target coords, unit filter, item cast (#2193)', () => {
  // ---------------------------------------------------------------------------------------------
  // 0x6FAC4F30 — SkillCltStFunc[11] -> 0x6FB50A30
  // ---------------------------------------------------------------------------------------------
  describe('ammunition check 0x6FB50A30', () => {
    it('[0x6FAC4F30] CltSt[11] bow skills need an EQUIPPED quiver whose stack quantity is above 0', () => {
      const world = createWorld()
      const ama = addPlayer(world, 1, CLASS.ama)
      equipSelf(world, 4, { id: 10, code: 'sbw' })
      // No quiver in body location 5: 0x6FB50A30 scans body locations 4 / 5 only.
      expect(stOk(world, ama, 7)).toBe(false)
      ;(world as any)._containers.inventory.set(77, { id: 77, code: 'aqv', quantity: 200, stats: [] })
      expect(stOk(world, ama, 7)).toBe(false)

      equipSelf(world, 5, { id: 11, code: 'aqv', quantity: 0 })
      expect(stOk(world, ama, 7)).toBe(false)
      // A stackable base without any quantity stat reads 0 (D2Common #10104 -> maxstack > 0 -> 0).
      equipSelf(world, 5, { id: 12, code: 'aqv' })
      expect(stOk(world, ama, 7)).toBe(false)
      equipSelf(world, 5, { id: 13, code: 'aqv', quantity: 1 })
      expect(stOk(world, ama, 7)).toBe(true)
      expect(stOk(world, ama, 12)).toBe(true)
      // Quantity carried as a stat-list entry (stat 70) counts the same.
      equipSelf(world, 5, { id: 14, code: 'aqv', stats: [{ statId: 70, param: 0, value: 30 }] })
      expect(stOk(world, ama, 22)).toBe(true)
    })

    it('[0x6FAC4F30] CltSt[11] javelin / Double Throw skills fail on an empty stack and on a melee weapon', () => {
      const world = createWorld()
      const ama = addPlayer(world, 1, CLASS.ama)
      equipSelf(world, 4, { id: 20, code: 'jav', quantity: 0 })
      expect(stOk(world, ama, 15)).toBe(false)
      expect(stOk(world, ama, 35)).toBe(false)
      equipSelf(world, 4, { id: 21, code: 'jav', quantity: 4 })
      expect(stOk(world, ama, 15)).toBe(true)
      // A short sword is neither stackable, type-throwable nor stat-125: the scan finds nothing -> 0.
      equipSelf(world, 4, { id: 22, code: 'ssd' })
      expect(stOk(world, ama, 15)).toBe(false)
      // ... unless it carries stat 125 (item_throwable): #10104 then answers 1 even without quantity.
      equipSelf(world, 4, { id: 23, code: 'ssd', stats: [{ statId: 125, param: 0, value: 1 }] })
      expect(stOk(world, ama, 15)).toBe(true)
      // No weapon at all: #10641 == NULL -> 0x6FB50A30 returns 1.
      ;(world as any)._containers.equipmentBySlot.delete(4)
      expect(stOk(world, ama, 15)).toBe(true)
    })

    it('[0x6FAC4F30] CltSt[11] passes for monsters and reads a remote player from its own S2C equipment', () => {
      const world = createWorld()
      addPlayer(world, 1, CLASS.ama)
      const remote = addPlayer(world, 2, CLASS.ama, 120, 100)
      const archer = addMonster(world, 50, MON.skeleton1)
      expect(stOk(world, archer, 339)).toBe(true)
      // The local player's stocked quiver must not leak onto the remote player.
      equipSelf(world, 4, { id: 30, code: 'sbw' })
      equipSelf(world, 5, { id: 31, code: 'aqv', quantity: 99 })
      equipRemote(world, 2, 4, { id: 40, code: 'sbw' })
      expect(stOk(world, remote, 7)).toBe(false)
      equipRemote(world, 2, 5, { id: 41, code: 'aqv', quantity: 3 })
      expect(stOk(world, remote, 7)).toBe(true)
    })

    it('[0x6FAC4F30] an out-of-ammo bow skill start reverts the caster to neutral and never reaches Do', () => {
      const world = createWorld()
      const ama = addPlayer(world, 1, CLASS.ama)
      equipSelf(world, 4, { id: 10, code: 'sbw' })
      equipSelf(world, 5, { id: 11, code: 'aqv', quantity: 0 })
      startCast(world, ama, 7, 120, 100)
      expect(ama.castState).toBeUndefined()
      expect(ama.mode).toBe(1)

      equipSelf(world, 5, { id: 12, code: 'aqv', quantity: 5 })
      startCast(world, ama, 7, 120, 100)
      expect(ama.castState?.skillId).toBe(7)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB50E70 — SkillCltStFunc[2] (Throw / Left Hand Throw)
  // ---------------------------------------------------------------------------------------------
  describe('Throw start 0x6FB50E70', () => {
    it('[0x6FB50E70] CltSt[2] needs an active weapon that is throwable with quantity above 0', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      // No weapon: 0x6FB50A30 passes but #10641 == NULL fails the start.
      expect(stOk(world, bar, 2)).toBe(false)
      startCast(world, bar, 2, 120, 100)
      expect(bar.castState).toBeUndefined()
      expect(bar.mode).toBe(1)

      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 0 })
      expect(stOk(world, bar, 2)).toBe(false)
      equipSelf(world, 4, { id: 11, code: 'tax', quantity: 9 })
      expect(stOk(world, bar, 2)).toBe(true)
      startCast(world, bar, 2, 120, 100)
      expect(bar.castState?.skillId).toBe(2)
      expect(bar.mode).toBe(11)
      // A melee weapon is an active weapon but not ammunition.
      equipSelf(world, 4, { id: 12, code: 'ssd' })
      expect(stOk(world, bar, 2)).toBe(false)
    })

    it('[0x6FB50E70] CltSt[2] for a remote player uses what S2C delivered: nothing known means no active weapon', () => {
      const world = createWorld()
      addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 9 })
      const remote = addPlayer(world, 2, CLASS.bar, 120, 100)
      expect(stOk(world, remote, 2)).toBe(false)
      equipRemote(world, 2, 4, { id: 20, code: 'jav', quantity: 2 })
      expect(stOk(world, remote, 2)).toBe(true)
    })

    it('[0x6FB50E70] D2Common #10641 picks the hand from weapsel and the inventory weapon GUID (insert order)', () => {
      // Right arm inserted first -> it owns the weapon GUID (composit weapon).
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 9 })
      equipSelf(world, 5, { id: 11, code: 'jav', quantity: 0 })
      // Throw (#2, weapsel 0): hand 5 = composit weapon = stocked throwing axes -> passes.
      expect(stOk(world, bar, 2)).toBe(true)
      // Left Hand Throw (#4, weapsel 1): hand 6 = the OTHER weapon = empty javelin stack -> fails.
      expect(stOk(world, bar, 4)).toBe(false)

      // Left arm inserted first -> the javelins are the composit weapon instead.
      const world2 = createWorld()
      const bar2 = addPlayer(world2, 1, CLASS.bar)
      equipSelf(world2, 5, { id: 11, code: 'jav', quantity: 0 })
      equipSelf(world2, 4, { id: 10, code: 'tax', quantity: 9 })
      expect(stOk(world2, bar2, 2)).toBe(false)
      expect(stOk(world2, bar2, 4)).toBe(true)
      // Removing the composit weapon hands the GUID to the remaining arm (D2Common 0x6FD6FC70).
      ;(world2 as any)._containers.equipmentBySlot.delete(5)
      expect(stOk(world2, bar2, 2)).toBe(true)

      // A class that cannot dual wield (0x6FD80530) ignores weapsel: always the default active weapon.
      const world3 = createWorld()
      const ama = addPlayer(world3, 1, CLASS.ama)
      equipSelf(world3, 4, { id: 10, code: 'jav', quantity: 5 })
      expect(stOk(world3, ama, 4)).toBe(true)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB50EA0 — SkillCltStFunc[1] (Attack)
  // ---------------------------------------------------------------------------------------------
  describe('Attack start 0x6FB50EA0', () => {
    it('[0x6FB50EA0] CltSt[1] bow: stat 157 bypasses the quiver for skill 0 only; an empty quiver fails', () => {
      const world = createWorld()
      const ama = addPlayer(world, 1, CLASS.ama)
      equipSelf(world, 4, { id: 10, code: 'sbw' })
      expect(stOk(world, ama, 0)).toBe(false)
      equipSelf(world, 5, { id: 11, code: 'aqv', quantity: 0 })
      expect(stOk(world, ama, 0)).toBe(false)
      equipSelf(world, 5, { id: 12, code: 'aqv', quantity: 10 })
      expect(stOk(world, ama, 0)).toBe(true)

      const world2 = createWorld()
      const ama2 = addPlayer(world2, 1, CLASS.ama)
      equipSelf(world2, 4, { id: 10, code: 'sbw', stats: [{ statId: 157, param: 0, value: 1 }] })
      expect(stOk(world2, ama2, 0)).toBe(true)
      // The bypass is `skillId == 0` only (0x6FB50A7C): Fire Arrow still needs arrows.
      expect(stOk(world2, ama2, 7)).toBe(false)
    })

    it('[0x6FB50EA0] CltSt[1] rejects a throwing potion as the active weapon, also next to a shield', () => {
      const world = createWorld()
      const pal = addPlayer(world, 1, CLASS.pal)
      expect(stOk(world, pal, 0)).toBe(true) // bare hands
      equipSelf(world, 4, { id: 10, code: 'gps', quantity: 5 })
      equipSelf(world, 5, { id: 11, code: 'buc' })
      expect(stOk(world, pal, 0)).toBe(false)
      equipSelf(world, 4, { id: 12, code: 'ssd' })
      expect(stOk(world, pal, 0)).toBe(true)
    })

    it('[0x6FB50EA0] the HUD skill gate applies the same cast-start rules to the hand items', () => {
      // (a) bow carrying stat 157 and no quiver
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'sbw', rightHandHasMagicArrow: true })).toBe(true)
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'sbw' })).toBe(false)
      // (b) bow with a 0-quantity quiver / a quiver whose quantity stat is absent
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'sbw', leftHandCode: 'aqv', leftHandQuantity: 0 })).toBe(false)
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'sbw', leftHandCode: 'aqv' })).toBe(false)
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'sbw', leftHandCode: 'aqv', leftHandQuantity: 7 })).toBe(true)
      // (c) throwing potion in the main hand + shield
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'gps', rightHandQuantity: 5, leftHandCode: 'buc' })).toBe(false)
      expect(canUseSkillWithWeapon(0, { rightHandCode: 'ssd', leftHandCode: 'buc' })).toBe(true)
      expect(canUseSkillWithWeapon(0, {})).toBe(true)
    })

    it('[0x6FB50E70] the HUD gate rejects empty throwing stacks yet still lists Throw for the held weapon', () => {
      expect(canUseSkillWithWeapon(2, { rightHandCode: 'jav', rightHandQuantity: 0 })).toBe(false)
      expect(canUseSkillWithWeapon(2, { rightHandCode: 'jav', rightHandQuantity: 3 })).toBe(true)
      expect(canUseSkillWithWeapon(2, { rightHandCode: 'ssd', rightHandHasThrowableStat: true })).toBe(true)
      expect(handsGrantThrowSkill113c(2, { rightHandCode: 'jav', rightHandQuantity: 0 })).toBe(true)
      expect(handsGrantThrowSkill113c(2, { rightHandCode: 'ssd' })).toBe(false)
      // Fire Arrow (CltSt[11]) with an empty quiver.
      expect(canUseSkillWithWeapon(7, { rightHandCode: 'sbw', leftHandCode: 'aqv', leftHandQuantity: 0 })).toBe(false)
      expect(canUseSkillWithWeapon(7, { rightHandCode: 'sbw', leftHandCode: 'aqv', leftHandQuantity: 2 })).toBe(true)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB52F60 — SkillCltDoFunc[2] (Throw / Left Hand Throw)
  // ---------------------------------------------------------------------------------------------
  describe('Throw Do 0x6FB52F60', () => {
    it('[0x6FB52F60] CltDo[2] spawns nothing without an active weapon and never invents a javelin', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      expect(runDo(world, bar, 2, 120, 100, 5)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)
      // UNITFLAG 0x40 is ORed before the weapon lookup (0x6FB52F6E).
      expect(bar.flags & 0x40).toBe(0x40)

      // A remote player whose arms the client holds no item for: same NULL-weapon branch.
      const remote = addPlayer(world, 2, CLASS.bar, 130, 100)
      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 9 })
      expect(runDo(world, remote, 2, 150, 100, 5)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)
    })

    it('[0x6FB52F60] CltDo[2] throws the active weapon missile at skill level 1 whatever level was passed', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 9 })
      expect(runDo(world, bar, 2, 120, 100, 17)).toBe(true)
      const axes = activeMissiles(world, 'throwaxe')
      expect(axes).toHaveLength(1)
      expect(axes[0]!.skillLevel).toBe(1)

      // Remote player: its own S2C equipment decides the missile.
      const remote = addPlayer(world, 2, CLASS.bar, 130, 100)
      equipRemote(world, 2, 4, { id: 20, code: 'tkf', quantity: 3 })
      expect(runDo(world, remote, 2, 150, 100, 9)).toBe(true)
      expect(activeMissiles(world, 'throwknife')).toHaveLength(1)
    })

    it('[0x6FB52F60] CltDo[2] hand selection: Left Hand Throw takes the non-composit weapon, never a stand-in', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'tax', quantity: 9 })
      equipSelf(world, 5, { id: 11, code: 'tkf', quantity: 9 })
      expect(runDo(world, bar, 4, 120, 100, 3)).toBe(true)
      expect(activeMissiles(world, 'throwknife')).toHaveLength(1)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(0)
      expect(runDo(world, bar, 2, 120, 100, 3)).toBe(true)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(1)
    })

    it('[0x6FB52F60] CltDo[2] lobs a throwing potion, also when the target sits on the thrower (distance 0 -> 1)', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'gps', quantity: 5 })
      const key = activeKeyAfter(world, () => runDo(world, bar, 2, 120, 100, 6))
      const far = activeMissiles(world, key)[0]!
      expect(far.skillLevel).toBe(1)
      expect(far.maxTicks).toBeGreaterThan(1)

      const world2 = createWorld()
      const bar2 = addPlayer(world2, 1, CLASS.bar)
      equipSelf(world2, 4, { id: 10, code: 'gps', quantity: 5 })
      runDo(world2, bar2, 2, 100, 100, 6)
      const near = activeMissiles(world2)[0]!
      // 0x6FB6359C clamps the lob distance 0 -> 1: the flight time is finite and the velocity is not NaN.
      expect(Number.isFinite(near.maxTicks)).toBe(true)
      expect(near.maxTicks).toBeGreaterThanOrEqual(1)
      expect(Number.isNaN(near.vx ?? 0)).toBe(false)
      expect(Number.isNaN(near.vy ?? 0)).toBe(false)
      expect(far.maxTicks).toBeGreaterThan(near.maxTicks!)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB771D0 — SkillCltDoFunc[42] (Double Throw)
  // ---------------------------------------------------------------------------------------------
  describe('Double Throw Do 0x6FB771D0', () => {
    it('[0x6FB771D0] CltDo[42] throws the composit weapon first and the other hand second, at the passed level', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'jav', quantity: 9 })
      equipSelf(world, 5, { id: 11, code: 'tax', quantity: 9 })
      expect(runDo(world, bar, 140, 120, 100, 7, false)).toBe(true)
      expect(activeMissiles(world, 'javelin')).toHaveLength(1)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(0)
      expect(activeMissiles(world, 'javelin')[0]!.skillLevel).toBe(7)
      expect(runDo(world, bar, 140, 120, 100, 7, true)).toBe(true)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(1)
      expect(activeMissiles(world, 'throwaxe')[0]!.skillLevel).toBe(7)
    })

    it('[0x6FB771D0] CltDo[42] returns 0 without spawning for no weapon, no missiletype, or stat-125 non-throwables', () => {
      const world = createWorld()
      const bar = addPlayer(world, 1, CLASS.bar)
      expect(runDo(world, bar, 140, 120, 100, 7, false)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)
      // D2Client.dll 0x6FB771DA..0x6FB771FA: null second-hand weapon exits BEFORE ORing UNITFLAG_SKSRVDOFUNC (0x40).
      bar.flags = 0
      expect(runDo(world, bar, 140, 120, 100, 7, true)).toBe(false)
      expect((bar.flags & 0x40) === 0).toBe(true)
      // Short sword: Weapons.txt missiletype 0 -> return 0 (0x6FB77229).
      equipSelf(world, 4, { id: 10, code: 'ssd' })
      expect(runDo(world, bar, 140, 120, 100, 7, false)).toBe(false)
      // Hand axe carrying stat 125 while its item type is not Throwable -> return 0 (0x6FB77201..0x6FB77218).
      equipSelf(world, 4, { id: 11, code: 'hax', stats: [{ statId: 125, param: 0, value: 1 }] })
      expect(runDo(world, bar, 140, 120, 100, 7, false)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)
      // The same hand axe without the stat passes that test and throws its Weapons.txt missiletype (35).
      equipSelf(world, 4, { id: 12, code: 'hax' })
      expect(runDo(world, bar, 140, 120, 100, 7, false)).toBe(true)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(1)
    })

    it('[0x6FB771D0] CltDo[42] for a remote Barbarian reads its S2C equipment; unknown equipment throws nothing', () => {
      const world = createWorld()
      addPlayer(world, 1, CLASS.bar)
      equipSelf(world, 4, { id: 10, code: 'jav', quantity: 9 })
      const remote = addPlayer(world, 2, CLASS.bar, 130, 100)
      expect(runDo(world, remote, 140, 150, 100, 4, false)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)
      equipRemote(world, 2, 4, { id: 20, code: 'tkf', quantity: 9 })
      equipRemote(world, 2, 5, { id: 21, code: 'tax', quantity: 9 })
      expect(runDo(world, remote, 140, 150, 100, 4, true)).toBe(true)
      expect(activeMissiles(world, 'throwaxe')).toHaveLength(1)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FAF01A0 — SkillCltStFunc[7] (Cloak of Shadows)
  // ---------------------------------------------------------------------------------------------
  it('[0x6FAF01A0] CltSt[7] Cloak of Shadows fails while its aurastate (153) is on the caster', () => {
    const world = createWorld()
    const ass = addPlayer(world, 1, CLASS.ass)
    const victim = addMonster(world, 50, MON.fallen1, 105, 100)
    expect(getSkillClientRow113c(264)?.cltStFunc).toBe(7)
    expect(stOk(world, ass, 264)).toBe(true)

    ass.states.add(153)
    expect(stOk(world, ass, 264)).toBe(false)
    startCast(world, ass, 264, 105, 100)
    // The failed start clears the used skill, so the Do that would cloak nearby monsters never runs.
    expect(ass.castState).toBeUndefined()
    for (let i = 0; i < 40; i++) (world as any).stepDiscreteSimulationTick()
    expect(victim.states.has(156)).toBe(false)
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FAF09B0 — SkillCltStFunc[5] (Psychic Hammer / Dragon Flight)
  // ---------------------------------------------------------------------------------------------
  it('[0x6FAF09B0] CltSt[5] needs a hostile player/monster target with neither unit in a town room', () => {
    const world = createWorld()
    const ass = addPlayer(world, 1, CLASS.ass)
    const hostile = addMonster(world, 50, MON.fallen1, 110, 100)
    const npc = addMonster(world, 51, MON.akara, 112, 100)
    const chest = addObject(world, 60, 1, 114, 100)

    expect(stOk(world, ass, 253)).toBe(false) // no target unit
    ass.targetUnit = { unitType: 1, id: hostile.id }
    expect(stOk(world, ass, 253)).toBe(true)
    expect(stOk(world, ass, 275)).toBe(true)
    ass.targetUnit = { unitType: 1, id: npc.id }
    expect(stOk(world, ass, 253)).toBe(false) // 0x6FB562A0: not hostile
    ass.targetUnit = { unitType: 2, id: chest.id }
    expect(stOk(world, ass, 253)).toBe(false) // unit type 2 (0x6FAF0A0D..0x6FAF0A16)

    // Independent room tests: caster in a Blood Moor room, target in an adjoining Rogue Encampment room.
    revealRoom(world, 2, 80, 80)
    revealRoom(world, 1, 120, 80)
    hostile.x = 130
    ass.targetUnit = { unitType: 1, id: hostile.id }
    expect(stOk(world, ass, 253)).toBe(false)
    hostile.x = 110
    expect(stOk(world, ass, 253)).toBe(true)
    // Caster standing in the town room, target outside.
    ass.x = 130
    expect(stOk(world, ass, 253)).toBe(false)
  })

  it('[0x6FAF09B0] CltSt[5] applies no life test of its own: 0x6FB562A0 only special-cases dead players', () => {
    const world = createWorld()
    const ass = addPlayer(world, 1, CLASS.ass)
    const corpse = addCorpse(world, 50, MON.fallen1, 110, 100)
    ass.targetUnit = { unitType: 1, id: corpse.id }
    expect(stOk(world, ass, 253)).toBe(true)
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB23C10 / 0x6FB78510 — SkillCltStFunc[17] (Hydra) / [22] (Bone Wall, Bone Prison)
  // ---------------------------------------------------------------------------------------------
  describe('target-room validators', () => {
    function roomWorld(): { world: ClientWorld; caster: ClientUnit } {
      const world = createWorld(2)
      const caster = addPlayer(world, 1, CLASS.sor, 100, 100)
      revealRoom(world, 2, 80, 80) // caster room: sub-tiles 80..119
      revealRoom(world, 1, 120, 80) // adjoining town room: 120..159
      revealRoom(world, 2, 80, 120) // adjoining wilderness room below
      revealRoom(world, 2, 240, 80) // revealed but NOT bordering the caster room
      return { world, caster }
    }

    it('[0x6FB23C10] CltSt[17] Hydra: target must lie in the caster room or a bordering non-town room', () => {
      const { world, caster } = roomWorld()
      expect(stOk(world, caster, 62, 110, 105)).toBe(true) // same room
      expect(stOk(world, caster, 62, 100, 130)).toBe(true) // bordering wilderness room
      expect(stOk(world, caster, 62, 130, 100)).toBe(false) // bordering town room (#10057)
      expect(stOk(world, caster, 62, 100, 60)).toBe(false) // void: no room there
      expect(stOk(world, caster, 62, 250, 100)).toBe(false) // revealed, but not a near room of the caster room
      // Hydra is stsuccessonly: the failed start leaves no cast state behind.
      startCast(world, caster, 62, 130, 100)
      expect(caster.castState).toBeUndefined()
      startCast(world, caster, 62, 110, 105)
      expect(caster.castState?.skillId).toBe(62)
    })

    it('[0x6FB23C10] CltSt[17] fails when the caster stands in no room, and uses the facing point for a 0 target', () => {
      const { world, caster } = roomWorld()
      // Either coordinate 0 -> 0x6FB50B30 facing point next to the caster -> same room -> passes.
      expect(stOk(world, caster, 62, 0, 0)).toBe(true)
      caster.x = 100
      caster.y = 60 // outside every revealed room: #10331(caster) == NULL
      expect(stOk(world, caster, 62, 110, 105)).toBe(false)
    })

    it('[0x6FB78510] CltSt[22] Bone Wall / Bone Prison share the target-room test', () => {
      const { world, caster } = roomWorld()
      for (const skillId of [78, 88]) {
        expect(getSkillClientRow113c(skillId)?.cltStFunc).toBe(22)
        expect(stOk(world, caster, skillId, 110, 105)).toBe(true)
        expect(stOk(world, caster, skillId, 130, 100)).toBe(false)
        expect(stOk(world, caster, skillId, 100, 60)).toBe(false)
        expect(stOk(world, caster, skillId, 250, 100)).toBe(false)
      }
      // The target unit's position wins over the path coordinates (0x6FB51340).
      const inTown = addMonster(world, 50, MON.fallen1, 130, 100)
      caster.targetUnit = { unitType: 1, id: inTown.id }
      expect(stOk(world, caster, 78, 110, 105)).toBe(false)
    })

    it('[0x6FB78510] without any revealed room the world is one room of its own level', () => {
      const wild = createWorld(2)
      const a = addPlayer(wild, 1, CLASS.nec)
      expect(stOk(wild, a, 78, 110, 100)).toBe(true)
      expect(stOk(wild, a, 62, 110, 100)).toBe(true)
      const town = createWorld(1)
      const b = addPlayer(town, 1, CLASS.nec)
      expect(stOk(town, b, 78, 110, 100)).toBe(false)
      expect(stOk(town, b, 62, 110, 100)).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB51340 — GetSkillTargetCoordinates (+ 0x6FB50B30 facing fallback)
  // ---------------------------------------------------------------------------------------------
  describe('GetSkillTargetCoordinates 0x6FB51340', () => {
    const DX = [0, -1, -2, -1, 0, 1, 2, 1]
    const DY = [2, 1, 0, -1, -2, -1, 0, 1]

    it('[0x6FB51340] either coordinate 0 selects the facing point; a non-zero target is kept as is', () => {
      const world = createWorld()
      const sor = addPlayer(world, 1, CLASS.sor, 100, 200)
      for (let oct = 0; oct < 8; oct++) {
        sor.direction = oct * 8 + 3
        for (const [x, y] of [[0, 0], [0, 250], [140, 0]] as const) {
          const r = resolveSkillTargetCoordinates0x6FB51340(world as any, sor, x, y)
          expect(r.usedFacingFallback).toBe(true)
          expect([r.x, r.y]).toEqual([100 + DX[oct]!, 200 + DY[oct]!])
        }
      }
      // A target coincident with the caster is NOT 0: the binary keeps it (test is `x == 0 || y == 0` only).
      const same = resolveSkillTargetCoordinates0x6FB51340(world as any, sor, 100, 200)
      expect(same.usedFacingFallback).toBe(false)
      expect([same.x, same.y]).toEqual([100, 200])
      // A target unit supplies the coordinates before the path target.
      const mon = addMonster(world, 50, MON.fallen1, 133, 244)
      sor.targetUnit = { unitType: 1, id: mon.id }
      const viaUnit = resolveSkillTargetCoordinates0x6FB51340(world as any, sor, 1, 1)
      expect([viaUnit.x, viaUnit.y]).toEqual([133, 244])
    })

    it('[0x6FB51340] a Do with a 0 target fires along the caster facing instead of toward the map origin', () => {
      for (const [dir, sx, sy] of [[16, -1, 0], [0, 0, 1], [48, 1, 0], [32, 0, -1]] as const) {
        const world = createWorld()
        const sor = addPlayer(world, 1, CLASS.sor, 500, 500)
        sor.direction = dir
        runDo(world, sor, 36, 0, 0, 1) // Fire Bolt
        const bolt = activeMissiles(world)[0]!
        expect(Math.sign(Math.round((bolt.vx ?? 0) * 1000))).toBe(sx)
        expect(Math.sign(Math.round((bolt.vy ?? 0) * 1000))).toBe(sy)
      }
    })

    it('[0x6FB51340] an S2C 0xA3 skill event without coordinates targets the facing point, not the caster tile', () => {
      const world = createWorld()
      const dru = addPlayer(world, 1, CLASS.dru, 300, 300)
      dru.direction = 16 // octant 2 -> (-2, 0)
      // Volcano (#244): cltprgfunc1 = 91 spawns `volcano overlay fire`... at the resolved target.
      expect(getSkillClientRow113c(244)?.cltPrgFunc[0]).toBe(91)
      applyUnitSkillEvent113c(world as any, { caster: dru, target: undefined, skill: 244, level: 1, x: 0, y: 0, flag: 1 } as any)
      const spawned = activeMissiles(world)
      expect(spawned.length).toBeGreaterThan(0)
      expect(spawned.some((m) => Math.floor(m.x) === 298 && Math.floor(m.y) === 300)).toBe(true)
      expect(spawned.some((m) => Math.floor(m.x) === 300 && Math.floor(m.y) === 300)).toBe(false)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB51620 — unit filter (+ callers 0x6FB51860 / 0x6FB61270)
  // ---------------------------------------------------------------------------------------------
  describe('unit filter 0x6FB51620', () => {
    it('[0x6FB51620] unit-type bits: object is 0x10, missile is 0x08 and must not be an Explosion row', () => {
      const world = createWorld()
      const owner = addPlayer(world, 1, CLASS.sor)
      const chest = addObject(world, 60, 1)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, chest, 0x10)).toBe(true)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, chest, 0x08)).toBe(false)
      const arrow = (world as any).spawnMissileByKey('arrow', 100, 100, 120, 100, {}) as ClientUnit
      const boom = (world as any).spawnMissileByKey('fireexplode', 100, 100, 120, 100, {}) as ClientUnit
      expect(matchesUnitFilter0x6FB51620(world as any, owner, arrow, 0x08)).toBe(true)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, arrow, 0x10)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, boom, 0x08)).toBe(false)
      // Missiles.txt row 82 (fireexplosion) has Explosion="2" and compiles to missiles.bin +0x04 bit 1 (0x1043).
      expect(MISSILE_EXPLOSION_IDS_113C.size).toBe(132)
      expect(missileExplosionFlag113c(82)).toBe(true)
      const fireExp = (world as any).spawnMissileByKey('fireexplosion', 100, 100, 120, 100, {}) as ClientUnit
      expect(fireExp.classId).toBe(82)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, fireExp, 0x08)).toBe(false)
    })

    it('[0x6FB51620] 0x1000 wants mode 12 / 17 exactly; 0x4000 / 0x40000 read MonStats boss / primeevil', () => {
      const world = createWorld()
      const owner = addPlayer(world, 1, CLASS.sor)
      const corpse = addCorpse(world, 50, MON.fallen1)
      const dying = addMonster(world, 51, MON.fallen1, 111, 100, 0)
      dying.mode = 0
      const alive = addMonster(world, 52, MON.fallen1, 112, 100)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, corpse, 0x1002)).toBe(true)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, dying, 0x1002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, alive, 0x1002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, alive, 0x0002)).toBe(true)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, dying, 0x0002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, corpse, 0x0002)).toBe(false)

      const andariel = addMonster(world, 53, MON.andariel, 113, 100)
      ;(alive as any).isBoss = true // a runtime tag is not MonStats.boss
      expect(matchesUnitFilter0x6FB51620(world as any, owner, andariel, 0x4002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, andariel, 0x40002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, alive, 0x4002)).toBe(true)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, alive, 0x40002)).toBe(true)
    })

    it('[0x6FB51620] 0x80000 rejects state 86, 0x100 a target in a town room, 0x200 a blocked missile ray', () => {
      const world = createWorld()
      const owner = addPlayer(world, 1, CLASS.sor)
      const mon = addMonster(world, 50, MON.fallen1, 110, 100)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x80002)).toBe(true)
      mon.states.add(86)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x80002)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x00002)).toBe(true)
      mon.states.remove(86)

      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0202)).toBe(true)
      ;(world as any)._missileBlockedSubTiles.add('105,100')
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0202)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0002)).toBe(true)
      ;(world as any)._missileBlockedSubTiles.clear()

      revealRoom(world, 2, 80, 80)
      revealRoom(world, 1, 120, 80)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0102)).toBe(true)
      mon.x = 130
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0102)).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0002)).toBe(true)
      // 0x2000 (0x6FB51904): candidates standing in a town room never enter the area search.
      expect(searchNextTargetByGuid0x6FB51860(world as any, owner, 100, 100, 60, 0x2003).target).toBeUndefined()
      expect(searchNextTargetByGuid0x6FB51860(world as any, owner, 100, 100, 60, 0x0003).target?.id).toBe(50)
    })

    it('[0x6FB51620] homing retarget (0x6FB61270) searches with filter 0xA283 and takes the smallest unit id', () => {
      const world = createWorld()
      const owner = addPlayer(world, 1, CLASS.ama)
      const near = addMonster(world, 90, MON.fallen1, 104, 100)
      const far = addMonster(world, 7, MON.fallen1, 109, 100)
      const justHit = addMonster(world, 3, MON.fallen1, 103, 100)
      const friendly = addMonster(world, 2, MON.akara, 102, 100)
      const arrow = (world as any).spawnMissileByKey('guidedarrow', 100, 100, 120, 100, {
        ownerType: 'player',
        ownerId: owner.id,
        skillLevel: 1,
      }) as ClientUnit
      arrow.homingTarget = undefined
      arrow.cltCountdown = 0
      retargetHomingMissile0x6FB61270(world as any, arrow)
      // Callback 0x6FB509F0 with excluded id -1 keeps the lowest id among the hostile candidates (2 is an NPC).
      expect(lockedId(arrow)).toBe(justHit.id)
      expect(near.id).toBeGreaterThan(far.id)

      // A wall between the missile and id 3 (bit 0x200) leaves id 7 as the lowest reachable hostile.
      justHit.x = 100
      justHit.y = 106
      ;(world as any)._missileBlockedSubTiles.add('100,103')
      arrow.homingTarget = undefined
      arrow.cltCountdown = 0
      retargetHomingMissile0x6FB61270(world as any, arrow)
      expect(lockedId(arrow)).toBe(far.id)
      expect(friendly.id).toBe(2)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // Corpse / item validators: CltSt[28], [26], [23], [21], [20]
  // ---------------------------------------------------------------------------------------------
  describe('corpse and item validators', () => {
    function corpseWorld(charClass: number): { world: ClientWorld; caster: ClientUnit } {
      const world = createWorld()
      const caster = addPlayer(world, 1, charClass)
      return { world, caster }
    }
    function aim(caster: ClientUnit, target: ClientUnit): void {
      caster.targetUnit = { unitType: target.unitType === 'item' ? 4 : 1, id: target.id }
    }

    it('[0x6FB76350] CltSt[28] Find Item needs a selectable monster corpse (mode 12, no udead state, corpseSel)', () => {
      const { world, caster } = corpseWorld(CLASS.bar)
      const corpse = addCorpse(world, 50, MON.fallen1)
      const alive = addMonster(world, 51, MON.fallen1, 111, 100)
      const dying = addMonster(world, 52, MON.fallen1, 112, 100, 0)
      dying.mode = 0
      dying.dead = true
      const noSel = addCorpse(world, 53, MON.chaoshorde1, 113, 100)
      expect(stOk(world, caster, 142)).toBe(false)
      aim(caster, corpse)
      expect(stOk(world, caster, 142)).toBe(true)
      aim(caster, alive)
      expect(stOk(world, caster, 142)).toBe(false)
      aim(caster, dying)
      expect(stOk(world, caster, 142)).toBe(false) // mode 0, not 12
      aim(caster, noSel)
      expect(stOk(world, caster, 142)).toBe(false) // MonStats2 corpseSel = 0
      for (const state of [104, 118, 99, 173]) {
        aim(caster, corpse)
        corpse.states.add(state)
        expect(stOk(world, caster, 142)).toBe(false)
        corpse.states.remove(state)
      }
      // stsuccessonly: a failed start leaves no cast state.
      aim(caster, alive)
      startCast(world, caster, 142, alive.x, alive.y)
      expect(caster.castState).toBeUndefined()
    })

    it('[0x6FB76400] CltSt[26] Find Potion / Grim Ward additionally need a SOFT corpse, also at click time', () => {
      const { world, caster } = corpseWorld(CLASS.bar)
      const bones = addCorpse(world, 50, MON.skeleton1)
      const flesh = addCorpse(world, 51, MON.zombie1, 112, 100)
      for (const skillId of [131, 150]) {
        expect(getSkillClientRow113c(skillId)?.cltStFunc).toBe(26)
        aim(caster, bones)
        expect(stOk(world, caster, skillId)).toBe(false)
        aim(caster, flesh)
        expect(stOk(world, caster, skillId)).toBe(true)
      }
      // Find Item (CltSt[28]) has no SOFT requirement.
      aim(caster, bones)
      expect(stOk(world, caster, 142)).toBe(true)

      const mapper = createMapper(world)
      for (const skillId of [131, 150]) {
        expect(mapper.isValidSkillTargetUnit(bones, skillId, world)).toBe(false)
        expect(mapper.isValidSkillTargetUnit(flesh, skillId, world)).toBe(true)
      }
      expect(mapper.isValidSkillTargetUnit(bones, 142, world)).toBe(true)
    })

    it('[0x6FB78410] CltSt[20] Raise Skeleton / Mage reject immobile corpses and snapshot (x, y) into Param1/2', () => {
      const { world, caster } = corpseWorld(CLASS.nec)
      const nest = addCorpse(world, 50, MON.crownest1, 108, 103)
      const fallen = addCorpse(world, 51, MON.fallen1, 117, 96)
      const boss = addCorpse(world, 52, MON.andariel, 119, 96)
      const mapper = createMapper(world)
      for (const skillId of [70, 80]) {
        aim(caster, nest)
        expect(stOk(world, caster, skillId)).toBe(false) // MonStats Velocity 0
        expect(mapper.isValidSkillTargetUnit(nest, skillId, world)).toBe(false)
        aim(caster, boss)
        expect(stOk(world, caster, skillId)).toBe(false) // Andariel: corpseSel 0
        aim(caster, fallen)
        expect(stOk(world, caster, skillId)).toBe(true)
        expect(mapper.isValidSkillTargetUnit(fallen, skillId, world)).toBe(true)
      }
      aim(caster, fallen)
      startCast(world, caster, 70, fallen.x, fallen.y)
      expect(caster.castState?.skillId).toBe(70)
      expect(caster.castState?.skillParam1).toBe(117)
      expect(caster.castState?.skillParam2).toBe(96)
      expect(caster.castState?.skillParam3).toBeUndefined()
    })

    it('[0x6FB78330] CltSt[21] validates the corpse for the local player only and snapshots (x, y, classId)', () => {
      const { world, caster } = corpseWorld(CLASS.nec)
      const corpse = addCorpse(world, 50, MON.fallen1, 117, 96)
      const alive = addMonster(world, 51, MON.zombie1, 121, 99)
      const dying = addMonster(world, 52, MON.fallen1, 112, 100, 0)
      dying.mode = 0
      dying.dead = true
      for (const skillId of [74, 83]) {
        aim(caster, alive)
        expect(stOk(world, caster, skillId)).toBe(false)
        aim(caster, dying)
        expect(stOk(world, caster, skillId)).toBe(false)
        aim(caster, corpse)
        corpse.states.add(118)
        expect(stOk(world, caster, skillId)).toBe(false)
        corpse.states.remove(118)
        expect(stOk(world, caster, skillId)).toBe(true)
      }
      aim(caster, corpse)
      startCast(world, caster, 74, corpse.x, corpse.y)
      expect(caster.castState?.skillId).toBe(74)
      expect([caster.castState?.skillParam1, caster.castState?.skillParam2, caster.castState?.skillParam3]).toEqual([
        117,
        96,
        MON.fallen1,
      ])

      // A remote player (caster != gpPlayer, 0x6FB78387) passes with ANY target unit and still snapshots it.
      const remote = addPlayer(world, 2, CLASS.nec, 130, 100)
      expect(stOk(world, remote, 74)).toBe(false) // no target unit at all
      aim(remote, alive)
      expect(stOk(world, remote, 74)).toBe(true)
      startCast(world, remote, 74, alive.x, alive.y)
      expect(remote.castState?.skillId).toBe(74)
      expect([remote.castState?.skillParam1, remote.castState?.skillParam2, remote.castState?.skillParam3]).toEqual([
        121,
        99,
        MON.zombie1,
      ])
    })

    it('[0x6FB782A0] CltSt[23] Iron Golem: identified metal ground item (mode 3) without owner, also at click time', () => {
      const { world, caster } = corpseWorld(CLASS.nec)
      function groundItem(id: number, code: string, patch: Record<string, unknown> = {}): ClientUnit {
        world.apply({ type: 'UnitAssign', unit: { unitType: 4, id, classId: 0, x: 105, y: 100, mode: 3 } })
        const unit = world.getUnit('item', id)!
        unit.mode = 3
        unit.itemCode = code
        ;(unit as any).itemData = { id, code, identified: true, rawFlags: 0x10, flags: 0x10, stats: [], ...patch }
        return unit
      }
      const sword = groundItem(60, 'ssd')
      const unidentified = groundItem(61, 'ssd', { identified: false, rawFlags: 0, flags: 0 })
      const leather = groundItem(62, 'lea')
      const owned = groundItem(63, 'ssd', { ownerId: 2 })
      const dropping = groundItem(64, 'ssd')
      dropping.mode = 5
      const bare = groundItem(65, 'ssd')
      ;(bare as any).itemData = undefined
      const mapper = createMapper(world)
      const verdict = (item: ClientUnit): boolean => {
        aim(caster, item)
        const st = stOk(world, caster, 90)
        expect(mapper.isValidSkillTargetUnit(item, 90, world)).toBe(st)
        return st
      }
      expect(verdict(sword)).toBe(true)
      expect(verdict(unidentified)).toBe(false) // item flag 0x10 clear (0x6FB78304)
      expect(verdict(leather)).toBe(false) // not metal (#11064)
      expect(verdict(owned)).toBe(false) // #11160 != 0
      expect(verdict(dropping)).toBe(false) // mode != 3
      expect(verdict(bare)).toBe(false) // no item data, no flags
      sword.mode = 4
      expect(verdict(sword)).toBe(false)
      sword.mode = 3
      // A monster target is not unit type 4.
      const mon = addMonster(world, 70, MON.fallen1)
      caster.targetUnit = { unitType: 1, id: mon.id }
      expect(stOk(world, caster, 90)).toBe(false)
      // With rooms revealed the item needs a room (#10331).
      revealRoom(world, 2, 200, 200)
      expect(verdict(sword)).toBe(false)
      revealRoom(world, 2, 80, 80)
      expect(verdict(sword)).toBe(true)
    })
  })

  // ---------------------------------------------------------------------------------------------
  // 0x6FB79030 — item-cast executor (S2C 0x99 / 0x9A)
  // ---------------------------------------------------------------------------------------------
  describe('item cast 0x6FB79030', () => {
    function trigger(world: ClientWorld, casterId: number, skillId: number, target: { unitType: number; id: number } | { x: number; y: number }): void {
      world.apply({
        type: 'SkillCast',
        caster: { unitType: 0, id: casterId },
        skillId,
        level: 3,
        target,
        triggered: true,
        param: 0,
      } as any)
    }
    const CE_START_SOUND = getSkillClientRow113c(74)!.stSound
    const CE_ITEM_SOUND = getSkillClientRow113c(74)!.itemCastSound

    it('[0x6FB79030] a triggered Corpse Explosion runs the full client start: stsound + ItemCastSound, state 118 restored', () => {
      const world = createWorld()
      const nec = addPlayer(world, 1, CLASS.nec)
      const corpse = addCorpse(world, 50, MON.fallen1, 108, 100)
      corpse.states.add(118)
      world.drainWorldSoundRequests()
      trigger(world, nec.id, 74, { unitType: 1, id: corpse.id })
      const sounds = world.drainWorldSoundRequests().map((s: any) => s.soundId)
      expect(CE_START_SOUND).toBeGreaterThan(0)
      expect(sounds.filter((id: number) => id === CE_START_SOUND || id === CE_ITEM_SOUND).length).toBe(2)
      expect(nec.lastTriggeredSkill).toMatchObject({ skillId: 74, startRan: true, startSucceeded: true })
      // State 118 is back on the corpse BEFORE ClientDo runs (0x6FB7914E); Do[32] then works from the
      // Param1..3 snapshot CltSt[21] took, so the explosion still happens at the corpse.
      expect(corpse.states.has(118)).toBe(true)
      expect(nec.usedSkillParams).toEqual({ skillId: 74, param1: 108, param2: 100, param3: MON.fallen1 })
      const blasts = activeMissiles(world, 'corpseexplosion')
      expect(blasts.length).toBeGreaterThan(0)
      expect(blasts.every((m) => Math.abs(m.x - 108) <= 4 && Math.abs(m.y - 100) <= 4)).toBe(true)
    })

    it('[0x6FB79030] a failed start clears the used skill, drops the caster to neutral and skips every sound and Do', () => {
      const world = createWorld()
      const nec = addPlayer(world, 1, CLASS.nec)
      const alive = addMonster(world, 50, MON.fallen1, 108, 100)
      // The caster is mid-cast of something else when the proc arrives.
      startCast(world, nec, 36, 120, 100)
      expect(nec.castState?.skillId).toBe(36)
      const busyMode = nec.mode
      expect(busyMode).not.toBe(1)
      world.drainWorldSoundRequests()

      trigger(world, nec.id, 74, { unitType: 1, id: alive.id })
      expect(nec.lastTriggeredSkill).toMatchObject({ skillId: 74, startRan: true, startSucceeded: false })
      expect(nec.castState).toBeUndefined()
      expect(nec.mode).toBe(1)
      expect(world.drainWorldSoundRequests()).toHaveLength(0)
      expect(activeMissiles(world, 'corpseexplosion')).toHaveLength(0)

      // Without any ongoing cast the mode still drops to neutral (0x6FB52057, unconditional for players).
      nec.mode = 2
      trigger(world, nec.id, 83, { unitType: 1, id: alive.id })
      expect(nec.mode).toBe(1)
    })

    it('[0x6FB79030] the 0x6FADA0B0 pre-sync drops a saved target unit that no longer exists', () => {
      const world = createWorld()
      const sor = addPlayer(world, 1, CLASS.sor)
      const mon = addMonster(world, 50, MON.fallen1, 108, 100)
      sor.targetUnit = { unitType: 1, id: 4242 } // despawned unit
      trigger(world, sor.id, 50, { unitType: 1, id: mon.id }) // Shiver Armor proc
      expect(sor.targetUnit).toBeUndefined()
      // A live saved target is restored untouched.
      const other = addMonster(world, 51, MON.fallen1, 109, 100)
      sor.targetUnit = { unitType: 1, id: other.id }
      trigger(world, sor.id, 50, { unitType: 1, id: mon.id })
      expect(sor.targetUnit).toEqual({ unitType: 1, id: other.id })
    })

    it('[0x6FB79030] ClientDo tail: dosound only when the Do function returned non-zero (0x6FB52E4B)', () => {
      const world = createWorld()
      const sor = addPlayer(world, 1, CLASS.sor)
      const meteor = getSkillClientRow113c(56)!
      expect(meteor.doSound).toBeGreaterThan(0)
      // Meteor (CltDo[28]) at a reachable spot: Do returns 1 -> dosound.
      world.drainWorldSoundRequests()
      trigger(world, sor.id, 56, { x: 120, y: 100 })
      expect(world.drainWorldSoundRequests().map((r: any) => r.soundId)).toContain(meteor.doSound)
      // Beyond 100 sub-tiles 0x6FB51540 makes the Do return 0: the tail (dosound included) is skipped.
      trigger(world, sor.id, 56, { x: 300, y: 100 })
      expect(world.drainWorldSoundRequests().map((r: any) => r.soundId)).not.toContain(meteor.doSound)
      // Double Throw without a weapon: CltDo[42] returns 0, nothing is thrown.
      const bar = addPlayer(world, 2, CLASS.bar, 105, 100)
      const mon = addMonster(world, 50, MON.fallen1, 108, 100)
      trigger(world, bar.id, 140, { unitType: 1, id: mon.id })
      expect(activeMissiles(world, 'javelin')).toHaveLength(0)
    })
  })
})

const MON_B = {
  fallenshaman1: 58,
  sandmaggot1: 68, // SizeX 3
  swarm1: 87, // SizeX 2
  mosquito1: 114, // SizeX 2, MeleeRng 0
  maggotegg1: 190, // SizeX 1
  sarcophagus: 228, // spawn mummy1 (0, 2)
  diablo: 243,
  frogdemon1: 247, // SizeX 2
  tentacle1: 258, // SizeX 3
  tentacle3: 260, // no spawn row
  maggotqueen1: 284, // SizeX 3, spawn sandmaggot1 (8, 0)
  suckernest1: 334, // spawn mosquito1 (-2, -2)
  reanimatedhorde1: 438,
  evilhut: 528, // spawn imp1 (2, 5)
} as const

function startCastOnly(world: ClientWorld, unit: ClientUnit, skillId: number, x: number, y: number, level = 1): void {
  ;(world as any).applySkillCastToUnit(unit, skillId, x, y, level, false, 1000)
}

function rollExpectedMosquitoCount(casterId: number, targetId: number): number {
  const seed: D2SeedStrc = { lo: 0, hi: 0 }
  SEED_InitSeed(seed)
  SEED_InitLowSeed(seed, ((casterId >>> 0) + (targetId >>> 0)) >>> 0)
  return Math.max(1, 4 + SEED_RollLimitedRandomNumber(seed, 7 - 4))
}

// =================================================================================================
// CLUSTER B — monster skill CltSt / CltDo (0x6FB066E0..0x6FB07200, findings 9–24)
// =================================================================================================

describe('Wave C3d Cluster B — monster skill CltSt/CltDo 0x6FB066E0..0x6FB07200 (#2193)', () => {
  it('[0x6FB066E0] CltSt[41] DiabRun (#198) clears active skill flags to 0 via D2Common.#10137 on each start', () => {
    const world = createWorld(108)
    const diablo = addMonster(world, 900, MON_B.diablo, 100, 100)
    diablo.usedSkillFlags = 0x3
    expect(stOk(world, diablo, 198)).toBe(true)
    expect(diablo.usedSkillFlags).toBe(0)

    // Starting a second cast via applySkillCastToUnit (spawnVisuals=false) resets stale charge flags to 0.
    diablo.usedSkillFlags = 0x1003
    startCastOnly(world, diablo, 198, 120, 100)
    expect(diablo.usedSkillFlags).toBe(0)
    expect(diablo.castState?.skillId).toBe(198)
  })

  it('[0x6FB06700] CltDo[52] Submerge (#176) always clears action frame (+0x4e) and freezes dwSeqSpeed (+0x3c) iff curFrame <= 0', () => {
    const world = createWorld(76)
    const frog = addMonster(world, 1000, MON_B.frogdemon1, 100, 100)
    startCastOnly(world, frog, 176, 100, 100)
    const npc = world.npcMotion.getUnit(frog.id)!

    // curFrame = 5 (> 0): clears wActionFrame only; wSeqSpeed stays 0x100.
    npc.wFrame = 5 << 8
    npc.wActionFrame = 1
    npc.wSeqSpeed = 0x100
    expect(runDo(world, frog, 176, 100, 100)).toBe(true)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0x100)
    expect(frog.castState?.dwSeqSpeed).toBeUndefined()

    // curFrame = 0 (<= 0): clears wActionFrame AND zeroes wSeqSpeed / dwSeqSpeed.
    npc.wFrame = 0
    npc.wActionFrame = 2
    expect(runDo(world, frog, 176, 100, 100)).toBe(true)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0)
    expect(frog.castState?.dwSeqSpeed).toBe(0)

    // Stepping NpcMotion in MONMODE_SEQUENCE does not advance wFrame or revert mode while wSeqSpeed === 0.
    for (let i = 0; i < 10; i++) world.npcMotion.tickUnit(frog.id)
    expect(npc.dwAnimMode).toBe(14)
    expect(npc.wFrame).toBe(0)
  })

  it('[0x6FB06740] CltDo[47] MagottDown (#162) always clears action frame (+0x4e) and freezes dwSeqSpeed (+0x3c) iff curFrame <= 0', () => {
    const world = createWorld(62)
    const maggot = addMonster(world, 1100, MON_B.sandmaggot1, 100, 100)
    startCastOnly(world, maggot, 162, 100, 100)
    const npc = world.npcMotion.getUnit(maggot.id)!

    // Positive frame keeps sequence advancing.
    npc.wFrame = 11 << 8
    npc.wActionFrame = 1
    npc.wSeqSpeed = 0x100
    expect(runDo(world, maggot, 162, 100, 100)).toBe(true)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0x100)

    // Frame 0 (end of seq_maggotdown) freezes progression.
    npc.wFrame = 0
    npc.wActionFrame = 1
    expect(runDo(world, maggot, 162, 100, 100)).toBe(true)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0)
    expect(maggot.castState?.dwSeqSpeed).toBe(0)

    // Negative frame (signed jg at 0x6FB06761) also freezes progression.
    npc.wFrame = -1 << 8
    npc.wSeqSpeed = 0x100
    npc.wActionFrame = 1
    expect(runDo(world, maggot, 162, 100, 100)).toBe(true)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0)
  })

  it('[0x6FB06780] CltDo[46] MaggotEgg (#159) unconditionally zeroes dwSeqSpeed (+0x3c) without clearing +0x4e', () => {
    const world = createWorld(62)
    const egg = addMonster(world, 1200, MON_B.maggotegg1, 100, 100)
    startCastOnly(world, egg, 159, 100, 100)
    const npc = world.npcMotion.getUnit(egg.id)!
    npc.wFrame = 9 << 8
    npc.wActionFrame = 4
    npc.wSeqSpeed = 0x100

    expect(runDo(world, egg, 159, 100, 100)).toBe(true)
    expect(npc.wSeqSpeed).toBe(0)
    expect(egg.castState?.dwSeqSpeed).toBe(0)
    // 0x6FB06780 only executes `mov [ecx+0x3c], 0` — it does not touch [ecx+0x4e].
    expect(npc.wActionFrame).toBe(4)

    // Sequence remains frozen across ticks (even though maggotegg is not in the hardcoded submerge list).
    for (let i = 0; i < 15; i++) world.npcMotion.tickUnit(egg.id)
    expect(npc.dwAnimMode).toBe(14)
    expect(npc.wFrame).toBe(9 << 8)
    expect(npc.wSeqSpeed).toBe(0)

    // A later mode transition resets wSeqSpeed to 0x100 via #10595.
    world.npcMotion.changeAnimMode0x6FADA6C0(npc, 1, true)
    expect(npc.wSeqSpeed).toBe(0x100)
  })

  it('[0x6FB069C0] CltSt[37] Submerge (#176) clears dwFlags &= ~0x0E and makes any monster untargetable without clobbering fTypeFlag', () => {
    const world = createWorld(76)
    const owner = addPlayer(world, 1, CLASS.sor, 95, 100)
    // Use an arbitrary monster class (fallen1, NOT in hardcoded frog/tentacle list) with fTypeFlag=0x02 (superunique).
    const mon = addMonster(world, 1300, MON.fallen1, 100, 100)
    mon.flags = 0x02
    const npc = world.npcMotion.getUnit(mon.id)!
    expect(npc.dwFlags & 0x0e).toBe(0x0e)
    expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0082)).toBe(true)
    expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0402)).toBe(true)

    expect(stOk(world, mon, 176)).toBe(true)
    expect(npc.dwFlags & 0x0e).toBe(0)
    expect(mon.unitTargetFlags).toBe(0)
    expect(mon.flags).toBe(0x02) // pMonsterData->fTypeFlag preserved
    expect(isUnitTargetableCleared113c(mon, npc.dwFlags)).toBe(true)
    expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0082)).toBe(false)
    expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0402)).toBe(false)

    // CommandMapper rejects the untargetable monster even though it is not in a hardcoded frog/tentacle class.
    const mapper = createMapper(world)
    expect(mapper.isValidSkillTargetUnit(mon, 0, world)).toBe(false)
  })

  it('[0x6FB069A0] CltSt[38] Emerge (#180) and Self-resurrect (#293) restore dwFlags |= 0x0E for any monster (including Reanimated Horde)', () => {
    const world = createWorld(110)
    const owner = addPlayer(world, 1, CLASS.sor, 95, 100)
    for (const [id, cls, skillId] of [
      [1400, MON_B.tentacle1, 180],
      [1401, MON_B.reanimatedhorde1, 293],
    ] as const) {
      const mon = addMonster(world, id, cls, 100, 100)
      const npc = world.npcMotion.getUnit(mon.id)!
      expect(stOk(world, mon, 176)).toBe(true)
      expect(npc.dwFlags & 0x0e).toBe(0)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0482)).toBe(false)

      // Even while still in MONMODE_SEQUENCE (14), CltSt[38] explicitly restores 0x0E.
      mon.mode = 14
      expect(stOk(world, mon, skillId)).toBe(true)
      expect(npc.dwFlags & 0x0e).toBe(0x0e)
      expect(mon.unitTargetFlags).toBe(0x0e)
      expect(mon.selectableCleared).toBe(false)
      expect(matchesUnitFilter0x6FB51620(world as any, owner, mon, 0x0482)).toBe(true)
    }

    // Individual bit discrimination in matchesUnitFilter0x6FB51620: 0x0080 -> bit 0x04, 0x0400 -> bit 0x08.
    const probe = addMonster(world, 1402, MON.fallen1, 102, 100)
    const probeNpc = world.npcMotion.getUnit(probe.id)!
    probeNpc.dwFlags = (probeNpc.dwFlags & ~0x04) >>> 0
    expect(matchesUnitFilter0x6FB51620(world as any, owner, probe, 0x0082)).toBe(false)
    expect(matchesUnitFilter0x6FB51620(world as any, owner, probe, 0x0402)).toBe(true)
  })

  it('[0x6FB06A60] CltSt[36] Nest (#167) and EvilHutSpawner (#320) use D2Common.#11086 MonStats spawn offsets and stamp pattern-1 0x100 collision', () => {
    const world = createWorld(2)
    // Monster without MonStats.spawn (tentacle3 #260) and player caster both return false.
    const noSpawn = addMonster(world, 1500, MON_B.tentacle3, 100, 100)
    expect(stOk(world, noSpawn, 167, 105, 105)).toBe(false)
    expect(stOk(world, noSpawn, 320, 105, 105)).toBe(false)
    const hero = addPlayer(world, 1, CLASS.sor, 90, 90)
    expect(stOk(world, hero, 167, 92, 92)).toBe(false)

    // crownest1 (#206): spawnx=0, spawny=3 -> (100, 100) -> (100, 103), NOT target (120, 120).
    const nest = addMonster(world, 1501, MON.crownest1, 100, 100)
    startCastOnly(world, nest, 167, 120, 120)
    expect(nest.castState?.skillParam2).toBe(100)
    expect(nest.castState?.skillParam3).toBe(103)
    expect(world.getSubTileCollisionBits(120, 120)).toBe(0)
    // Pattern 1: '+' cross carries 0x100, center also carries COLLIDE_NO_PATH (0x1000); diagonals untouched.
    expect(world.getSubTileCollisionBits(100, 103) & 0x1100).toBe(0x1100)
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      expect(world.getSubTileCollisionBits(100 + dx, 103 + dy) & 0x100).toBe(0x100)
      expect(world.getSubTileCollisionBits(100 + dx, 103 + dy) & 0x1000).toBe(0)
    }
    expect(world.getSubTileCollisionBits(99, 102)).toBe(0)

    // evilhut (#528) with #320 EvilHutSpawner: spawnx=2, spawny=5 -> (150, 150) -> (152, 155).
    const hut = addMonster(world, 1502, MON_B.evilhut, 150, 150)
    startCastOnly(world, hut, 320, 160, 160)
    expect(hut.castState?.skillParam2).toBe(152)
    expect(hut.castState?.skillParam3).toBe(155)
    expect(world.getSubTileCollisionBits(152, 155) & 0x1100).toBe(0x1100)
    expect(world.getSubTileCollisionBits(151, 155) & 0x100).toBe(0x100)

    // suckernest1 (#334): negative offsets spawnx=-2, spawny=-2 -> (200, 200) -> (198, 198).
    const sucker = addMonster(world, 1503, MON_B.suckernest1, 200, 200)
    expect(stOk(world, sucker, 167)).toBe(true)
    expect(sucker.usedSkillParams?.param2).toBe(198)
    expect(sucker.usedSkillParams?.param3).toBe(198)
  })

  it('[0x6FB069E0] CltDo[50] Nest (#167) and EvilHutSpawner (#320) clear Param2/3 and pattern-1 0x100 collision (and check 0x6FAB1400)', () => {
    const world = createWorld(2)
    const hut = addMonster(world, 1600, MON_B.evilhut, 100, 100)
    startCastOnly(world, hut, 320, 100, 100)
    expect(hut.castState?.skillParam2).toBe(102)
    expect(hut.castState?.skillParam3).toBe(105)
    expect(world.getSubTileCollisionBits(102, 105) & 0x1100).toBe(0x1100)

    expect(runDo(world, hut, 320, 100, 100)).toBe(true)
    expect(hut.castState?.skillParam2).toBe(0)
    expect(hut.castState?.skillParam3).toBe(0)
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      expect(world.getSubTileCollisionBits(102 + dx, 105 + dy) & 0x1100).toBe(0)
    }

    // Calling again with Param2==0 || Param3==0 returns false.
    expect(runDo(world, hut, 320, 100, 100)).toBe(false)
    hut.castState!.skillParam2 = 102
    hut.castState!.skillParam3 = 0
    expect(runDo(world, hut, 320, 100, 100)).toBe(false)
    // Param2 was not zeroed because the y==0 guard returned early (0x6FB06A0D).
    expect(hut.castState!.skillParam2).toBe(102)

    // In a revealed-room world, a reserved tile outside the near rooms still zeroes Param2/3 (0x6FB06A12..1A) and returns false (0x6FB06A2C).
    const rw = createWorld(2)
    revealRoom(rw, 2, 100, 100) // covers [100..139, 100..139]
    const nest = addMonster(rw, 1601, MON.crownest1, 110, 110)
    startCastOnly(rw, nest, 167, 110, 110)
    nest.castState!.skillParam2 = 300
    nest.castState!.skillParam3 = 300
    rw.setSubTileCollisionBits(300, 300, 0x100)
    expect(runDo(rw, nest, 167, 110, 110)).toBe(false)
    expect(nest.castState!.skillParam2).toBe(0)
    expect(nest.castState!.skillParam3).toBe(0)
    expect(rw.getSubTileCollisionBits(300, 300) & 0x100).toBe(0x100)
  })

  it('[0x6FB07060] CltSt[35] Swarm Move (#166) configures dist=5, pathType=2 (fallback 1), and sets usedSkillFlags=1', () => {
    const world = createWorld(41)
    const target = addPlayer(world, 1, CLASS.pal, 112, 100)
    const swarm = addMonster(world, 1700, MON_B.swarm1, 100, 100)

    // Without target unit: returns false and leaves usedSkillFlags unset.
    expect(stOk(world, swarm, 166)).toBe(false)
    expect(swarm.usedSkillFlags ?? 0).toBe(0)

    // Open field: succeeds with dist=5, pathType=2, usedSkillFlags=1.
    swarm.targetUnit = { unitType: 'player', id: target.id }
    expect(stOk(world, swarm, 166)).toBe(true)
    const path = world.npcMotion.getUnit(swarm.id)!.pDynamicPath!
    expect(path.nDistMax).toBe(5)
    expect(path.nDist).toBe(5)
    expect(path.dwPathType).toBe(2)
    expect(path.dwPathPoints).toBeGreaterThan(0)
    expect(swarm.usedSkillFlags).toBe(1)

    // Completely boxed in on the immediate ring so both pathType=2 and fallback pathType=1 yield 0 points.
    const bw = createWorld(41)
    bw.setCollisionChecker((x, y) => Math.abs(x - 100) >= 1 && Math.abs(x - 100) <= 2 && Math.abs(y - 100) <= 2 || Math.abs(y - 100) >= 1 && Math.abs(y - 100) <= 2 && Math.abs(x - 100) <= 2)
    const bTarget = addPlayer(bw, 1, CLASS.pal, 112, 100)
    const bSwarm = addMonster(bw, 1701, MON_B.swarm1, 100, 100)
    bSwarm.targetUnit = { unitType: 'player', id: bTarget.id }
    expect(stOk(bw, bSwarm, 166)).toBe(false)
    expect(bw.npcMotion.getUnit(bSwarm.id)!.pDynamicPath!.dwPathType).toBe(1)
    expect(bSwarm.usedSkillFlags ?? 0).toBe(0)

    // Wall directly ahead with an open detour: pathType=2 fails (0 points) and falls back to pathType=1 (succeeds).
    const fw = createWorld(41)
    fw.setCollisionChecker((x, y) => x === 101 && y >= 98 && y <= 102)
    const fTarget = addPlayer(fw, 1, CLASS.pal, 105, 100)
    const fSwarm = addMonster(fw, 1702, MON_B.swarm1, 100, 100)
    fSwarm.targetUnit = { unitType: 'player', id: fTarget.id }
    expect(stOk(fw, fSwarm, 166)).toBe(true)
    expect(fw.npcMotion.getUnit(fSwarm.id)!.pDynamicPath!.dwPathType).toBe(1)
    expect(fw.npcMotion.getUnit(fSwarm.id)!.pDynamicPath!.dwPathPoints).toBeGreaterThan(0)
    expect(fSwarm.usedSkillFlags).toBe(1)
  })

  it('[0x6FB06B20] CltDo[49] Swarm Move (#166) loops to calc1 (11) while moving and jumps to calc2 (19) clearing flags when bit 0x2 is set', () => {
    const world = createWorld(41)
    const target = addPlayer(world, 1, CLASS.pal, 112, 100)
    const swarm = addMonster(world, 1800, MON_B.swarm1, 100, 100)
    swarm.targetUnit = { unitType: 'player', id: target.id }
    startCastOnly(world, swarm, 166, target.x, target.y)
    expect(swarm.usedSkillFlags).toBe(1)

    // Preserve fractional low byte per D2Common.#10542 (0x6FD7F0EE).
    swarm.castState!.dwSeqFrame = 0x42
    expect(runDo(world, swarm, 166, target.x, target.y)).toBe(true)
    expect(swarm.castState!.dwSeqFrame).toBe((11 << 8) + 0x42)
    expect(swarm.usedSkillFlags).toBe(1)

    // Path completion sets bit 0x2 -> clears flags to 0 and jumps to calc2 (19).
    swarm.usedSkillFlags = 0x3
    expect(runDo(world, swarm, 166, target.x, target.y)).toBe(true)
    expect(swarm.usedSkillFlags).toBe(0)
    expect(swarm.castState!.dwSeqFrame).toBe((19 << 8) + 0x42)
  })

  it('[0x6FB06BB0] CltSt[33] MagottDown (#162) clears dwFlags &= ~0x0E and removes pattern-5 0x1000 collision', () => {
    const world = createWorld(62)
    const maggot = addMonster(world, 1900, MON_B.sandmaggot1, 100, 100)
    const npc = world.npcMotion.getUnit(maggot.id)!
    // Stamp 0x1000 across a 3x3 area plus an unrelated 0x0200 bit on center.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        world.setSubTileCollisionBits(100 + dx, 100 + dy, 0x1000)
      }
    }
    world.setSubTileCollisionBits(100, 100, 0x0200)
    expect(npc.dwFlags & 0x0e).toBe(0x0e)

    expect(stOk(world, maggot, 162)).toBe(true)
    expect(npc.dwFlags & 0x0e).toBe(0)
    expect(maggot.unitTargetFlags).toBe(0)
    // Pattern 5 clears 0x1000 on the 5-cell '+' cross only, leaving diagonals and unrelated bits intact.
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      expect(world.getSubTileCollisionBits(100 + dx, 100 + dy) & 0x1000).toBe(0)
    }
    expect(world.getSubTileCollisionBits(100, 100) & 0x0200).toBe(0x0200)
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      expect(world.getSubTileCollisionBits(100 + dx, 100 + dy) & 0x1000).toBe(0x1000)
    }
  })

  it('[0x6FB06EE0] CltSt[42] Mosquito (#206) seeds local RNG from casterGUID+targetGUID and stores Param1=count (4..6), Param2=targetGUID, Param3=targetType', () => {
    const world = createWorld(76)
    const target = addPlayer(world, 77, CLASS.bar, 101, 100)
    const mosq = addMonster(world, 2000, MON_B.mosquito1, 100, 100)

    // Without target unit: returns false and leaves params unset.
    expect(stOk(world, mosq, 206)).toBe(false)
    expect(mosq.usedSkillParams).toBeUndefined()

    // With target unit: exact deterministic roll, caster.seed untouched, Param2=GUID, Param3=type (0=player).
    const origSeedLo = mosq.seed.lo
    const origSeedHi = mosq.seed.hi
    mosq.targetUnit = { unitType: 'player', id: target.id }
    expect(stOk(world, mosq, 206)).toBe(true)
    expect(mosq.seed.lo).toBe(origSeedLo)
    expect(mosq.seed.hi).toBe(origSeedHi)
    expect(mosq.usedSkillParams).toEqual({
      skillId: 206,
      param1: rollExpectedMosquitoCount(2000, 77),
      param2: 77,
      param3: 0,
    })

    // Across multiple target GUIDs, all rolls lie in [4, 6] and match the exact local seed formula.
    const seen = new Set<number>()
    for (let tid = 10; tid < 30; tid++) {
      const m = addMonster(world, 2100 + tid, MON.fallen1, 105, 100)
      mosq.targetUnit = { unitType: 'monster', id: m.id }
      expect(stOk(world, mosq, 206)).toBe(true)
      const p = mosq.usedSkillParams!
      expect(p.param1).toBe(rollExpectedMosquitoCount(2000, m.id))
      expect(p.param1).toBeGreaterThanOrEqual(4)
      expect(p.param1).toBeLessThanOrEqual(6)
      expect(p.param2).toBe(m.id)
      expect(p.param3).toBe(1) // UNIT_MONSTER
      seen.add(p.param1)
    }
    expect(seen.has(4) && seen.has(5) && seen.has(6)).toBe(true)
  })

  it('[0x6FB06C40] CltDo[62] Mosquito (#206) decrements Param1, rewinds dwSeqFrame to 12, aligns +0x48, keeps Param1 out of range, zeroes Param1 if target gone', () => {
    const world = createWorld(76)
    const target = addPlayer(world, 1, CLASS.bar, 101, 100)
    const mosq = addMonster(world, 2200, MON_B.mosquito1, 100, 100)
    mosq.targetUnit = { unitType: 'player', id: target.id }
    startCastOnly(world, mosq, 206, target.x, target.y)
    const npc = world.npcMotion.getUnit(mosq.id)!

    // Set Param1 = 2 so first Do repeats (2 -> 1) and second Do exits (1 - 1 <= 0 without writing 0).
    mosq.castState!.skillParam1 = 2
    npc.wFrameCount = 0x052a
    mosq.castState!.dwSeqFrame = 0x17
    expect(runDo(world, mosq, 206, target.x, target.y)).toBe(true)
    expect(mosq.castState!.skillParam1).toBe(1)
    expect(mosq.castState!.dwSeqFrame).toBe((12 << 8) + 0x17)
    expect(npc.wFrameCount).toBe(0x0600) // (0x052a & ~0xff) + 0x100
    expect(mosq.castState!.dwFrameRemain).toBe(0x0600)

    // Out of melee range: returns false and does NOT clear Param1 (0x6FB06CC0 skips #10243).
    mosq.castState!.skillParam1 = 3
    target.x = 120
    target.y = 100
    expect(runDo(world, mosq, 206, target.x, target.y)).toBe(false)
    expect(mosq.castState!.skillParam1).toBe(3)

    // Back in range with Param1 = 1: rem = 0 <= 0 returns false without modifying Param1.
    target.x = 101
    mosq.castState!.skillParam1 = 1
    expect(runDo(world, mosq, 206, target.x, target.y)).toBe(false)
    expect(mosq.castState!.skillParam1).toBe(1)

    // Target removed from world: sets Param1 = 0 (0x6FB06CAA) and returns false.
    mosq.castState!.skillParam1 = 3
    world.apply({ type: 'UnitRemove', unitType: 0, id: target.id })
    expect(runDo(world, mosq, 206, 101, 100)).toBe(false)
    expect(mosq.castState!.skillParam1).toBe(0)
  })

  it('[0x6FB07000] CltSt[39] Resurrect (#181) and Resurrect2 (#327) require target unit and clear caster UNITFLAGEX_NODRAW (0x40000)', () => {
    const world = createWorld(2)
    for (const [sid, skillId] of [
      [2300, 181],
      [2301, 327],
    ] as const) {
      const shaman = addMonster(world, sid, MON_B.fallenshaman1, 100, 100)
      const npc = world.npcMotion.getUnit(shaman.id)!
      shaman.clientNoDraw = true
      npc.dwFlagEx = 0x40000

      // No target unit -> returns false and leaves NODRAW set.
      expect(stOk(world, shaman, skillId)).toBe(false)
      expect(shaman.clientNoDraw).toBe(true)
      expect(npc.dwFlagEx & 0x40000).toBe(0x40000)

      // With confirmed target unit -> returns true and clears NODRAW (0x40000).
      const corpse = addCorpse(world, sid + 50, MON.fallen1, 104, 100)
      shaman.targetUnit = { unitType: 'monster', id: corpse.id }
      expect(stOk(world, shaman, skillId)).toBe(true)
      expect(shaman.clientNoDraw).toBe(false)
      expect(npc.dwFlagEx & 0x40000).toBe(0)
    }
  })

  it('[0x6FB07120] CltSt[34] AndrialSpray (#164) rejects ground casts without writing params and caches target unit (x, y)', () => {
    const world = createWorld(37)
    const andy = addMonster(world, 2400, MON.andariel, 100, 100)

    // Ground cast (no targetUnit): CltSt[34] returns false, writes no params, emits 0 bolts.
    expect(stOk(world, andy, 164, 115, 105)).toBe(false)
    expect(andy.usedSkillParams).toBeUndefined()
    startCast(world, andy, 164, 115, 105, 4)
    expect(andy.castState).toBeUndefined()
    expect(activeMissiles(world, 'andarielspray')).toHaveLength(0)

    // Targeted cast: locks TARGET unit coordinates (108, 102), NOT ground click (120, 120).
    const hero = addPlayer(world, 1, CLASS.pal, 108, 102)
    andy.targetUnit = { unitType: 'player', id: hero.id }
    startCastOnly(world, andy, 164, 120, 120, 4)
    expect(andy.castState?.skillParam1).toBe(108)
    expect(andy.castState?.skillParam2).toBe(102)
    expect((andy.castState as any)?.andarialSprayTargetX).toBe(108)
    expect((andy.castState as any)?.andarialSprayTargetY).toBe(102)
    expect(andy.usedSkillParams).toEqual({ skillId: 164, param1: 108, param2: 102 })
  })

  it('[0x6FB07200] CltSt[32] MagottUp (#161) runs #10595, restores dwFlags |= 0x0E, relocates around 0x1c09 collision, and stamps pattern-1 0x1000', () => {
    const world = createWorld(62) // Act 2 Maggot Lair
    const maggot = addMonster(world, 2500, MON_B.sandmaggot1, 100, 100)
    const npc = world.npcMotion.getUnit(maggot.id)!

    // First burrow via CltSt[33] + CltDo[47] so 0x0E and 0x1000 are cleared and sequence is frozen.
    expect(stOk(world, maggot, 162)).toBe(true)
    npc.wFrame = 5 << 8
    npc.wActionFrame = 3
    npc.wSeqSpeed = 0

    // Block (100, 100) with 0x1000 (an obstacle inside mask 0x1c09) so #10509 must relocate the size-3 maggot.
    world.setSubTileCollisionBits(100, 100, 0x1000)

    startCast(world, maggot, 161, 100, 100, 1)
    // (1) #10595 anim init reset frame, action frame, and wSeqSpeed.
    expect(npc.wFrame).toBe(0)
    expect(npc.wActionFrame).toBe(0)
    expect(npc.wSeqSpeed).toBe(0x100)
    // (2) dwFlags |= 0x0E restored.
    expect(npc.dwFlags & 0x0e).toBe(0x0e)
    expect(maggot.unitTargetFlags).toBe(0x0e)
    // (3) Single 'sand pile' spawned at pre-relocation (100, 100) in Act 2.
    const piles = activeMissiles(world, 'sand pile')
    expect(piles).toHaveLength(1)
    expect(piles[0]!.x).toBe(100)
    expect(piles[0]!.y).toBe(100)
    // (4) Relocated away from blocked (100, 100) to a cell whose 3x3 box does not touch (100, 100).
    expect(Math.max(Math.abs(maggot.x - 100), Math.abs(maggot.y - 100))).toBeGreaterThanOrEqual(2)
    expect(npc.subtileX).toBe(maggot.x)
    expect(npc.subtileY).toBe(maggot.y)
    // (5) Pattern-1 0x1000 stamped at the emerged position.
    for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      expect(world.getSubTileCollisionBits(maggot.x + dx, maggot.y + dy) & 0x1000).toBe(0x1000)
    }

    // Act-1 room inside an Act-2 world uses the caster's room act (0x6FB07268 -> 'dirt pile').
    const rw = createWorld(62)
    revealRoom(rw, 2, 100, 100)
    const mA1 = addMonster(rw, 2501, MON_B.sandmaggot1, 110, 110)
    expect(stOk(rw, mA1, 162)).toBe(true)
    startCast(rw, mA1, 161, 110, 110, 1)
    expect(activeMissiles(rw, 'dirt pile')).toHaveLength(1)
    expect(activeMissiles(rw, 'sand pile')).toHaveLength(0)

    // When no free tile exists in radius 50, CltSt[32] returns false (still spawning the pile and restoring 0x0E).
    const fw = createWorld(62)
    fw.setCollisionChecker(() => true)
    const trapped = addMonster(fw, 2502, MON_B.sandmaggot1, 100, 100)
    expect(stOk(fw, trapped, 162)).toBe(true)
    startCast(fw, trapped, 161, 100, 100, 1)
    expect(trapped.castState).toBeUndefined()
    expect(fw.npcMotion.getUnit(trapped.id)!.dwFlags & 0x0e).toBe(0x0e)
    expect(activeMissiles(fw, 'sand pile')).toHaveLength(1)
  })
})

describe('Wave C3d Cluster C — monster skill CltSt/CltDo (inferno, sentry, teleport, spider, vine)', () => {
  const MON_C = {
    skeleton1: 0,
    skeleton2: 1,
    zombie1: 5,
    diablo: 243,
    fetishshaman1: 278,
    fingermage1: 312,
    diabloclone: 333,
    megademon1: 360,
    deathsentry: 416,
    direwolf: 421,
    barricadetower: 435,
    siegebeast1: 441,
    imp1: 492,
    frozenhorror1: 501,
    baalcrab: 544,
    baalclone: 570,
    plaguebug: 425,
    uberdiablo: 705,
  } as const

  it('[0x6FB08070] CltDo[57] FingerMageSpider (#196) turns toward confirmed target, stores TargetX=slvl, and leaves homingTarget unset on spawn', () => {
    const world = createWorld(108, 1)
    const player = addPlayer(world, 1, CLASS.sor, 110, 108)
    const mage = addMonster(world, 3001, MON_C.fingermage1, 100, 100)
    mage.direction = 0
    mage.targetDirection = 0
    mage.targetUnit = { unitType: 'player', id: player.id }

    expect(runDo(world, mage, 196, 112, 100, 4)).toBe(true)
    // 0x6FB080EB: UNITFLAG_SKSRVDOFUNC (0x40) routes to NpcMotionUnit.dwFlags, never monster ClientUnit.flags (fTypeFlag)
    expect(mage.flags & 0x40).toBe(0)
    expect(world.npcMotion.getUnit(mage.id)!.dwFlags & 0x40).toBe(0x40)
    // 0x6FB08169: caster rotated toward confirmed target (110, 108) via D2Common.#10739 (bInstant=0)
    expect(mage.targetDirection).not.toBe(0)
    const spiders = activeMissiles(world, 'fingermagespider')
    expect(spiders).toHaveLength(1)
    const head = spiders[0]!
    expect(head.missileCreateFlags).toBe(0x3)
    expect(head.subLoops).toBe(3) // calc1 = lvl - 1
    expect(head.maxTicks).toBe(80) // flags=0x3 lacks bit 0x8 and SubLoop=0 -> range untouched
    expect(head.cltCountdown).toBe(4) // D2Common.#10637(m, slvl)
    expect(head.homingTarget).toBeUndefined() // params.pTarget is NULL in 0x6FB08070
    // 0x6FB0816E: aimed at targetUnit (110, 108), not stale path target (112, 100)
    expect(head.vy).toBeGreaterThan(0)

    // MissCltDo[15] (0x6FB68C64) repaths via ownerUnit.targetUnit when missile.homingTarget is undefined
    player.x = 110
    player.y = 92
    for (let t = 0; t < 5; t++) {
      ;(world as any).stepDiscreteSimulationTick()
    }
    expect(head.vy).toBeLessThan(0)

    // Ground cast (no targetUnit) with nearby player & hostile monster: does NOT turn caster or bind homingTarget
    const gw = createWorld(108, 1)
    addPlayer(gw, 1, CLASS.sor, 104, 104)
    const gmage = addMonster(gw, 3002, MON_C.fingermage1, 100, 100)
    gmage.direction = 16
    gmage.targetDirection = 16
    expect(runDo(gw, gmage, 196, 112, 100, 2)).toBe(true)
    expect(gmage.targetDirection).toBe(16)
    const ghead = activeMissiles(gw, 'fingermagespider')[0]!
    expect(ghead.cltCountdown).toBe(2)
    expect(ghead.homingTarget).toBeUndefined()
    // Stepping must NOT pull toward selfId when ownerUnit has no targetUnit
    for (let t = 0; t < 5; t++) {
      ;(gw as any).stepDiscreteSimulationTick()
    }
    expect(Math.abs(ghead.vy ?? 0)).toBeLessThan(1e-5)

    // Player ground cast with nearby monster within 20 subtiles: no synthetic homingTarget
    const pw = createWorld(108, 1)
    const hero = addPlayer(pw, 1, CLASS.sor, 100, 100)
    addMonster(pw, 3003, MON_C.zombie1, 106, 104)
    expect(runDo(pw, hero, 196, 112, 100, 3)).toBe(true)
    expect(activeMissiles(pw, 'fingermagespider')[0]!.homingTarget).toBeUndefined()
  })

  it('[0x6FB08B80] CltDo[56] DiabLight (#193) gates cltcalc1 cadence, refreshes live targetUnit/facing, and holds MonStats2.InfernoAnim frame', () => {
    const world = createWorld(108, 1)
    const player = addPlayer(world, 1, CLASS.pal, 115, 100)
    const diablo = addMonster(world, 3101, MON_C.diablo, 100, 100)
    const npc = world.npcMotion.getUnit(diablo.id)!
    diablo.direction = 0
    diablo.targetDirection = 0
    diablo.targetUnit = { unitType: 'player', id: player.id }

    // CltSt[40] initializes Param1 = cltcalc1 = 0
    expect(stOk(world, diablo, 193, 115, 100)).toBe(true)
    expect(diablo.usedSkillParams?.param1).toBe(0)

    // Signed cadence gate (0x6FB08C08..0B): Param1=-2 -> next=-1 < 0 skips without spawning, turning, or holding frame
    diablo.usedSkillParams = { skillId: 193, param1: -2, param2: 0 }
    npc.wFrame = 0x300
    expect(runDo(world, diablo, 193, 115, 100, 3)).toBe(false)
    expect(diablo.usedSkillParams.param1).toBe(-1)
    expect(activeMissiles(world, 'diablight')).toHaveLength(0)
    expect(diablo.targetDirection).toBe(0)
    expect(npc.wFrame).toBe(0x300)

    // Next tick: -1 + 1 = 0 >= 0 -> resets Param1=0, fires, turns toward (115, 100), holds wFrame=(9-1)<<8=0x800
    expect(runDo(world, diablo, 193, 115, 100, 3)).toBe(true)
    expect(diablo.usedSkillParams.param1).toBe(0)
    expect(activeMissiles(world, 'diablight')).toHaveLength(1)
    const dirEast = diablo.targetDirection
    expect(npc.wFrame).toBe(0x800)

    // Move targetUnit to (100, 115) while castState retains stale (115, 100): tick refreshes aim, facing, and frame hold
    startCast(world, diablo, 193, 115, 100, 3)
    const beforeCount = activeMissiles(world, 'diablight').length
    player.x = 100
    player.y = 115
    npc.wFrame = 0xa00
    ;(world as any).stepDiscreteSimulationTick()
    const after = activeMissiles(world, 'diablight')
    expect(after.length).toBe(beforeCount + 1)
    const newest = after[after.length - 1]!
    expect(newest.targetX).toBe(100)
    expect(newest.targetY).toBe(115)
    expect(diablo.targetDirection).not.toBe(dirEast)
    expect(npc.wFrame).toBe(0x800)
    expect(diablo.castState?.dwFrame).toBe(0x800)

    // Sibling MonStatsEx check: diabloclone (333) and uberdiablo (705) also hold at 0x800
    for (const [uid, cid] of [[3102, MON_C.diabloclone], [3103, MON_C.uberdiablo]] as const) {
      const boss = addMonster(world, uid, cid, 120, 120)
      expect(runDo(world, boss, 193, 130, 120, 1)).toBe(true)
      expect(world.npcMotion.getUnit(uid)!.wFrame).toBe(0x800)
    }

    // Coincident target uses 0x6FB50B30 8-dir offset (dir64=0 -> (0, +2)), not +16
    const cw = createWorld(108, 1)
    const d2 = addMonster(cw, 3104, MON_C.diablo, 100, 100)
    d2.direction = 0
    expect(runDo(cw, d2, 193, 100, 100, 1)).toBe(true)
    const cm = activeMissiles(cw, 'diablight')[0]!
    expect(cm.targetX).toBe(100)
    expect(cm.targetY).toBe(102)

    // Non-monster fallback (0x6FB06DF9): #10542(unit, 8) and dwFrameRemain = 0x500
    const pw = createWorld(108, 1)
    const hero = addPlayer(pw, 1, CLASS.sor, 100, 100)
    startCast(pw, hero, 193, 110, 100, 1)
    expect(hero.castState?.dwSeqFrame).toBe(8 << 8)
    expect(hero.castState?.dwFrameRemain).toBe(0x500)
  })

  it('[0x6FB08C90] CltDo[54] Inferno family (#178/#317/#319/#323) refreshes live targetUnit, updates facing, and uses 0x6FB50B30 fallback', () => {
    const cases = [
      { skillId: 178, classId: MON_C.fetishshaman1 },
      { skillId: 317, classId: MON_C.baalcrab },
      { skillId: 319, classId: MON_C.megademon1 },
      { skillId: 323, classId: MON_C.frozenhorror1 },
    ] as const
    for (const c of cases) {
      const world = createWorld(108, 1)
      const player = addPlayer(world, 1, CLASS.ama, 114, 100)
      const mob = addMonster(world, 3200 + c.skillId, c.classId, 100, 100)
      mob.direction = 0
      mob.targetUnit = { unitType: 'player', id: player.id }
      startCast(world, mob, c.skillId, 114, 100, 2)
      const dir1 = mob.targetDirection
      const before = activeMissiles(world).length
      const npc = world.npcMotion.getUnit(mob.id)!
      npc.wFrame = 0x200

      // Move targetUnit; stale castState.targetX/Y stays (114, 100)
      player.x = 100
      player.y = 114
      ;(world as any).stepDiscreteSimulationTick()
      const added = activeMissiles(world).slice(before)
      expect(added).toHaveLength(2)
      for (const m of added) {
        expect(m.targetX).toBe(100)
        expect(m.targetY).toBe(114)
      }
      expect(mob.targetDirection).not.toBe(dir1)
      // CltDo[54] does NOT call 0x6FB06DA0
      expect(npc.wFrame).not.toBe(0x800)
    }

    // Zero / coincident target resolves via 0x6FB50B30 (dir64=0 -> (0, +2)), not 16-subtile angle
    const zw = createWorld(108, 1)
    const shaman = addMonster(zw, 3299, MON_C.fetishshaman1, 100, 100)
    shaman.direction = 0
    expect(runDo(zw, shaman, 178, 0, 0, 1)).toBe(true)
    const zm = activeMissiles(zw)
    expect(zm).toHaveLength(2)
    expect(zm[0]!.targetX).toBe(100)
    expect(zm[0]!.targetY).toBe(102)
  })

  it('[0x6FB74990] CltSt[51] fenris rage (#314) validates explicit corpse via D2Common.#10096 and caches Param1..3', () => {
    const world = createWorld(2, 1)
    const wolf = addMonster(world, 3301, MON_C.direwolf, 100, 100)
    const zombie = addCorpse(world, 3302, MON_C.zombie1, 101, 100)
    const living = addMonster(world, 3303, MON_C.zombie1, 102, 100)
    const skel = addCorpse(world, 3304, MON_C.skeleton2, 103, 100) // corpseSel=1, soft=0
    const usedCorpse = addCorpse(world, 3305, MON_C.zombie1, 104, 100)
    usedCorpse.states.add(104) // udead

    // No targetUnit despite valid corpse 1 subtile away -> false (no proximity scan)
    expect(stOk(world, wolf, 314, 101, 100)).toBe(false)
    expect(wolf.usedSkillParams).toBeUndefined()

    // Living monster -> false
    wolf.targetUnit = { unitType: 'monster', id: living.id }
    expect(stOk(world, wolf, 314, 102, 100)).toBe(false)

    // Non-soft skeleton2 corpse -> false
    wolf.targetUnit = { unitType: 'monster', id: skel.id }
    expect(stOk(world, wolf, 314, 103, 100)).toBe(false)

    // udead-flagged corpse -> false
    wolf.targetUnit = { unitType: 'monster', id: usedCorpse.id }
    expect(stOk(world, wolf, 314, 104, 100)).toBe(false)

    // Valid zombie1 corpse -> true and caches (x, y, classId)
    wolf.targetUnit = { unitType: 'monster', id: zombie.id }
    expect(stOk(world, wolf, 314, 101, 100)).toBe(true)
    expect(wolf.usedSkillParams).toEqual({ skillId: 314, param1: 101, param2: 100, param3: MON_C.zombie1 })
  })

  it('[0x6FB742B0] CltDo[79] fenris rage (#314) fires only at cached Param1/Param2, updates path target (#10286), and skips local states 104/138', () => {
    const world = createWorld(2, 1)
    const wolf = addMonster(world, 3401, MON_C.direwolf, 100, 100)
    const corpse = addCorpse(world, 3402, MON_C.zombie1, 106, 104)

    // Without cached Param1/Param2 (even with valid corpse at targetX/Y) -> false, no missiles, no states
    expect(runDo(world, wolf, 314, 106, 104, 1)).toBe(false)
    expect(activeMissiles(world, 'corpseexplosion')).toHaveLength(0)
    expect(corpse.states.has(104)).toBe(false)
    expect(wolf.states.has(138)).toBe(false)

    // With CltSt[51] caching (106, 104), even if corpse is removed before Do executes, CltDo[79] fires at (106, 104)
    wolf.targetUnit = { unitType: 'monster', id: corpse.id }
    expect(stOk(world, wolf, 314, 106, 104)).toBe(true)
    corpse.x = 120
    corpse.y = 120
    expect(runDo(world, wolf, 314, 120, 120, 2)).toBe(true)
    const ces = activeMissiles(world, 'corpseexplosion')
    expect(ces).toHaveLength(1)
    expect(ces[0]!.x).toBe(106)
    expect(ces[0]!.y).toBe(104)
    // D2Common.#10286 (0x6FB74319) updates path target coords and clears pTargetUnit
    expect(wolf.targetX).toBe(106)
    expect(wolf.targetY).toBe(104)
    expect(wolf.targetUnit).toBeUndefined()
    const npc = world.npcMotion.getUnit(wolf.id)!
    expect(npc.pDynamicPath!.tTargetCoord.X).toBe(106)
    expect(npc.pDynamicPath!.tTargetCoord.Y).toBe(104)
    expect(npc.pDynamicPath!.pTargetUnit).toBeNull()
    // Neither state 104 nor state 138 is mutated locally (including via startCast / SELF_BUFF_SKILL_STATES)
    expect(corpse.states.has(104)).toBe(false)
    expect(wolf.states.has(138)).toBe(false)

    const sw = createWorld(2, 1)
    const w2 = addMonster(sw, 3403, MON_C.direwolf, 100, 100)
    const c2 = addCorpse(sw, 3404, MON_C.zombie1, 105, 103)
    w2.targetUnit = { unitType: 'monster', id: c2.id }
    startCast(sw, w2, 314, 105, 103, 1)
    expect(c2.states.has(104)).toBe(false)
    expect(w2.states.has(138)).toBe(false)
  })

  it('[0x6FB74A20] CltSt[50] mon death sentry (#312) requires confirmed target unit and locks Param1/Param2 without #10096', () => {
    const world = createWorld(2, 1)
    const sentry = addMonster(world, 3501, MON_C.deathsentry, 100, 100)
    addCorpse(world, 3502, MON_C.zombie1, 102, 102)
    const living = addMonster(world, 3503, MON_C.skeleton2, 109, 107)

    // No targetUnit -> false
    expect(stOk(world, sentry, 312, 102, 102)).toBe(false)

    // Stale targetUnit -> false and cleared
    sentry.targetUnit = { unitType: 'monster', id: 99999 }
    expect(stOk(world, sentry, 312, 102, 102)).toBe(false)
    expect(sentry.targetUnit).toBeUndefined()

    // Living / non-soft monster passes (CltSt[50] does NOT call #10096) and locks (x, y)
    sentry.targetUnit = { unitType: 'monster', id: living.id }
    expect(stOk(world, sentry, 312, 109, 107)).toBe(true)
    expect(sentry.usedSkillParams).toEqual({ skillId: 312, param1: 109, param2: 107 })
  })

  it('[0x6FB74B00] CltDo[78] mon death sentry (#312) fires at locked Param1/Param2, binds prgsound to CE missile, skips state 104 & overlay dup', () => {
    const world = createWorld(2, 1)
    const sentry = addMonster(world, 3601, MON_C.deathsentry, 100, 100)
    const corpse = addCorpse(world, 3602, MON_C.zombie1, 108, 105)

    // Missing Param1/Param2 -> false, no missiles
    expect(runDo(world, sentry, 312, 108, 105, 3)).toBe(false)
    expect(activeMissiles(world)).toHaveLength(0)

    // Lock (108, 105) via CltSt[50], clear cast overlay, then move corpse to (120, 120) before Do
    sentry.targetUnit = { unitType: 'monster', id: corpse.id }
    expect(stOk(world, sentry, 312, 108, 105)).toBe(true)
    sentry.overlays = []
    corpse.x = 120
    corpse.y = 120
    world.drainWorldSoundRequests()

    expect(runDo(world, sentry, 312, 120, 120, 3)).toBe(true)
    const ce = activeMissiles(world, 'corpseexplosion')
    const dse = activeMissiles(world, 'deathsentryexplode')
    expect(ce).toHaveLength(1)
    expect(dse).toHaveLength(1)
    expect(ce[0]!.x).toBe(108)
    expect(ce[0]!.y).toBe(105)
    expect(dse[0]!.x).toBe(108)
    expect(dse[0]!.y).toBe(105)
    expect(corpse.states.has(104)).toBe(false)
    // CltDo[78] must NOT attach 'death_sentry' (castoverlay belongs strictly to cast start)
    expect(sentry.overlays.some((o) => o.token === 'death_sentry')).toBe(false)
    // prgsound (2458) bound to spawned CE missile unit
    const prgSnd = getSkillClientRow113c(312)!.prgSound
    expect(prgSnd).toBeGreaterThan(0)
    const sounds = world.drainWorldSoundRequests().filter((r) => r.soundId === prgSnd)
    expect(sounds).toHaveLength(1)
    expect(sounds[0]!.unit).toEqual({ unitType: 'missile', id: ce[0]!.id, x: 108, y: 105 })
  })

  it('[0x6FB744D0] CltDo[73] Teleport 2 / Baal Teleport / Baal Clone Teleport (#292/#329/#331) spawns cltmissileb at caster pos with slvl=1', () => {
    const w329 = createWorld(132, 1)
    const baal = addMonster(w329, 3701, MON_C.baalcrab, 100, 100)
    expect(runDo(w329, baal, 329, 125, 130, 5)).toBe(true)
    const m329 = activeMissiles(w329, 'baalteleport')
    expect(m329).toHaveLength(1)
    expect(m329[0]!.x).toBe(100)
    expect(m329[0]!.y).toBe(100)
    expect(m329[0]!.skillLevel).toBe(1)

    // #331 Baal Clone Teleport: after CltSt[48] spawned cltmissilea and clone relocated to (118, 112), CltDo[73] spawns at (118, 112) slvl=1
    const w331 = createWorld(132, 1)
    const clone = addMonster(w331, 3702, MON_C.baalclone, 100, 100)
    clone.castState = { skillId: 331, mode: 8, targetX: 125, targetY: 130, startedAtMs: 1000, untilMs: 2000 }
    ;(clone.castState as any).cltSt48Spawned = true
    clone.x = 118
    clone.y = 112
    expect(runDo(w331, clone, 331, 125, 130, 7)).toBe(true)
    expect(activeMissiles(w331, 'baalclonedeath')).toHaveLength(0)
    const m331 = activeMissiles(w331, 'baalteleport')
    expect(m331).toHaveLength(1)
    expect(m331[0]!.x).toBe(118)
    expect(m331[0]!.y).toBe(112)
    expect(m331[0]!.skillLevel).toBe(1)

    // #292 Teleport 2: no cltmissileb -> returns true, 0 missiles
    const w292 = createWorld(132, 1)
    const mob = addMonster(w292, 3703, MON_C.baalcrab, 100, 100)
    expect(runDo(w292, mob, 292, 115, 115, 3)).toBe(true)
    expect(activeMissiles(w292)).toHaveLength(0)
  })

  it('[0x6FB75050] CltDo[74] Imp Teleport (#330) enforces 0x6FB51540 range, slvl=1, and S7 (0x0e) mount offset trajectory', () => {
    const world = createWorld(110, 1)
    const imp = addMonster(world, 3801, MON_C.imp1, 100, 100)
    const beast = addMonster(world, 3802, MON_C.siegebeast1, 114, 106, 1)
    beast.direction = 0 // dir64=0 -> dccDir=4, OXS7LitNUHTH.dcc frame 0 = (-1, -92)
    world.npcMotion.getUnit(beast.id)!.wFrame = 0
    imp.targetUnit = { unitType: 'monster', id: beast.id }
    imp.castState = { skillId: 330, mode: 8, targetX: 114, targetY: 106, startedAtMs: 1000, untilMs: 2000 }
    ;(imp.castState as any).cltSt48Spawned = true

    expect(runDo(world, imp, 330, 114, 106, 6)).toBe(true)
    const puffs = activeMissiles(world, 'imp teleport')
    expect(puffs).toHaveLength(1)
    const p0 = puffs[0]!
    expect(p0.x).toBe(114)
    expect(p0.y).toBe(106)
    expect(p0.skillLevel).toBe(1)
    expect(p0.traj3d?.x).toBe(-1 << TRAJ_FIXED_SHIFT)
    expect(p0.traj3d?.y).toBe(0)
    expect(p0.traj3d?.z).toBe(92 << TRAJ_FIXED_SHIFT)
    expect(p0.altitude).toBe(92)
    expect(projectTraj3dScreenOffset113c(p0.traj3d!)).toEqual({ screenX: -1 >> 1, screenY: -1 >> 2 })

    // Siege Beast facing dir64=8 (dccDir=0, frame 0 = (11, -90)) and Barricade Tower (#435, constant (0, -75))
    beast.direction = 8
    expect(runDo(world, imp, 330, 114, 106, 4)).toBe(true)
    const p1 = activeMissiles(world, 'imp teleport')[1]!
    expect(p1.traj3d?.x).toBe(11 << TRAJ_FIXED_SHIFT)
    expect(p1.traj3d?.z).toBe(90 << TRAJ_FIXED_SHIFT)

    const tower = addMonster(world, 3803, MON_C.barricadetower, 120, 110, 1)
    imp.targetUnit = { unitType: 'monster', id: tower.id }
    expect(runDo(world, imp, 330, 120, 110, 3)).toBe(true)
    const p2 = activeMissiles(world, 'imp teleport')[2]!
    expect(p2.traj3d?.x).toBe(0)
    expect(p2.traj3d?.z).toBe(75 << TRAJ_FIXED_SHIFT)

    // 0x6FB51540 range gate: distSq = 101^2 = 10201 > 10000 aborts; distSq = 100^2 = 10000 passes
    const rw = createWorld(110, 1)
    const impFar = addMonster(rw, 3804, MON_C.imp1, 100, 100)
    impFar.castState = { skillId: 330, mode: 8, targetX: 201, targetY: 100, startedAtMs: 1000, untilMs: 2000 }
    ;(impFar.castState as any).cltSt48Spawned = true
    expect(runDo(rw, impFar, 330, 201, 100, 2)).toBe(false)
    expect(activeMissiles(rw, 'imp teleport')).toHaveLength(0)
    expect(runDo(rw, impFar, 330, 200, 100, 2)).toBe(true)
    const pf = activeMissiles(rw, 'imp teleport')
    expect(pf).toHaveLength(1)
    expect(pf[0]!.traj3d).toBeUndefined()
  })

  it('[0x6FB75670] CltDo[93] CorpseCycler (#307) & VineCycler (#325) spawn 3 guaranteed blood particles and corpse-owned recycler delay', () => {
    for (const skillId of [307, 325] as const) {
      const world = createWorld(2, 1)
      const vine = addMonster(world, 3900 + skillId, MON_C.plaguebug, 100, 100)
      const corpse = addCorpse(world, 3950 + skillId, MON_C.zombie1, 104, 102)
      const skel = addCorpse(world, 3980 + skillId, MON_C.skeleton1, 106, 102)

      // Missing target returns false and spawns nothing
      expect(
        applyUnitSkillEvent113c(world as any, {
          flag: 1,
          skill: skillId,
          level: 1,
          caster: vine,
          target: undefined,
          x: 104,
          y: 102,
        }),
      ).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)

      // Bleeding corpse (Bleed=1): 3 guaranteed blood particles + 1 corpse-owned 'recycler delay'
      expect(
        applyUnitSkillEvent113c(world as any, {
          flag: 1,
          skill: skillId,
          level: 1,
          caster: vine,
          target: corpse,
          x: corpse.x,
          y: corpse.y,
        }),
      ).toBe(true)
      const blood = activeMissiles(world).filter((m) => (m.missileKey ?? '').includes('blood'))
      expect(blood).toHaveLength(3)
      const rec = activeMissiles(world, 'recycler delay')
      expect(rec).toHaveLength(1)
      expect(rec[0]!.ownerType).toBe('monster')
      expect(rec[0]!.ownerId).toBe(corpse.id)
      expect(rec[0]!.x).toBe(104)
      expect(rec[0]!.y).toBe(102)

      // Non-bleeding skeleton1 corpse (Bleed=0): 0 extra blood particles, 1 corpse-owned 'recycler delay'
      expect(
        applyUnitSkillEvent113c(world as any, {
          flag: 1,
          skill: skillId,
          level: 1,
          caster: vine,
          target: skel,
          x: skel.x,
          y: skel.y,
        }),
      ).toBe(true)
      expect(activeMissiles(world).filter((m) => (m.missileKey ?? '').includes('blood'))).toHaveLength(3)
      expect(activeMissiles(world, 'recycler delay')).toHaveLength(2)
    }
  })
})

// =================================================================================================
// Cluster D — Barbarian movement, Whirlwind & Leap (9 findings)
// =================================================================================================

describe('Wave C3d Cluster D — Barbarian movement, Whirlwind & Leap (9 findings)', () => {
  it('[0x6FB53040] QueueMeleeAttackFallback redirects in-melee Charge (#107), Whirlwind (#151), and Leap Attack (#143) to Attack1 and encodes NULL targets as 6/-1', () => {
    // 1. Charge (#107) player-only melee fallback
    const wCharge = createWorld(2)
    const pal = addPlayer(wCharge, 1, CLASS.pal, 100, 100)
    const foeC = addMonster(wCharge, 10, 18, 101, 100)
    pal.targetUnit = { unitType: 'monster', id: foeC.id }
    wCharge.drainWorldSoundRequests()
    ;(wCharge as any).applySkillCastToUnit(pal, 107, foeC.x, foeC.y, 1, true, 1000)
    expect(pal.mode).toBe(7)
    expect(pal.castState?.skillId).toBe(0)
    expect(pal.castState?.chargeInPlaceAttack).toBe(true)
    expect(pal.castState?.chargeTargetType).toBe(1)
    expect(pal.castState?.chargeTargetId).toBe(foeC.id)
    expect(pal.states.has(18)).toBe(false)
    expect(pal.states.has(174)).toBe(false)

    // 2. Whirlwind (#151) player & monster melee fallback (no state 18/174, no WW loop sound 2531)
    for (const isMon of [false, true]) {
      const wWw = createWorld(2)
      const caster = isMon
        ? addMonster(wWw, 20, 540, 100, 100) // ancientbarb1 (Talic)
        : addPlayer(wWw, 1, CLASS.bar, 100, 100)
      const foe = isMon ? addPlayer(wWw, 1, CLASS.bar, 101, 100) : addMonster(wWw, 21, 18, 101, 100)
      caster.targetUnit = { unitType: foe.unitType, id: foe.id }
      wWw.drainWorldSoundRequests()
      ;(wWw as any).applySkillCastToUnit(caster, 151, foe.x, foe.y, 1, true, 1000)
      expect(caster.mode).toBe(isMon ? 4 : 7)
      expect(caster.castState?.skillId).toBe(0)
      expect(caster.castState?.chargeInPlaceAttack).toBe(true)
      expect(caster.states.has(18)).toBe(false)
      expect(caster.states.has(174)).toBe(false)
      expect(wWw.drainWorldSoundRequests().some((r) => r.soundId === 2531)).toBe(false)
    }

    // 3. Leap Attack (#143) player & monster melee fallback (no state 18, no takeoff sound)
    for (const isMon of [false, true]) {
      const wLa = createWorld(2)
      const caster = isMon
        ? addMonster(wLa, 30, 542, 100, 100) // ancientbarb3 (Korlic)
        : addPlayer(wLa, 1, CLASS.bar, 100, 100)
      const foe = isMon ? addPlayer(wLa, 1, CLASS.bar, 101, 100) : addMonster(wLa, 31, 18, 101, 100)
      caster.targetUnit = { unitType: foe.unitType, id: foe.id }
      wLa.drainWorldSoundRequests()
      ;(wLa as any).applySkillCastToUnit(caster, 143, foe.x, foe.y, 1, true, 1000)
      expect(caster.mode).toBe(isMon ? 4 : 7)
      expect(caster.castState?.skillId).toBe(0)
      expect(caster.castState?.chargeInPlaceAttack).toBe(true)
      expect(caster.states.has(18)).toBe(false)
      expect(wLa.drainWorldSoundRequests().some((r) => r.skillId === 143)).toBe(false)
    }

    // 4. NULL target encodes targetType = 6, targetId = -1
    const wNull = createWorld(2)
    const barb = addPlayer(wNull, 1, CLASS.bar, 100, 100)
    expect(queueMeleeAttackFallback0x6FB53040(wNull as any, barb, undefined, 2000)).toBe(true)
    expect(barb.mode).toBe(7)
    expect(barb.castState?.skillId).toBe(0)
    expect(barb.castState?.chargeTargetType).toBe(6)
    expect(barb.castState?.chargeTargetId).toBe(-1)
    expect(barb.castState?.chargeInPlaceAttack).toBe(true)
  })

  it('[0x6FB75F20] InitLeapPath clears collision masks, sets pathType 9 & flags 0x1101, uses MonStats.Run/CharStats.RunVelocity << 8, and rejects zero params or missing MonStats', () => {
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)
    // Missing Param1/2 -> false
    expect(initLeapPath0x6FB75F20(world as any, barb, 132)).toBe(false)
    barb.usedSkillParams = { skillId: 132, param1: 110, param2: 0 }
    expect(initLeapPath0x6FB75F20(world as any, barb, 132)).toBe(false)

    // Unknown monster MonStats -> false (UnitAssign rejects OOB classId, so mutate an assigned monster)
    const bogus = addMonster(world, 50, 18, 100, 100)
    bogus.classId = 9999
    bogus.usedSkillParams = { skillId: 132, param1: 110, param2: 100 }
    expect(initLeapPath0x6FB75F20(world as any, bogus, 132)).toBe(false)

    // Player (RunVelocity = 9)
    barb.collisionMask = 0x1c09
    barb.footprintCollisionMask = 0x80
    barb.usedSkillParams = { skillId: 132, param1: 112, param2: 104 }
    expect(initLeapPath0x6FB75F20(world as any, barb, 132)).toBe(true)
    expect(barb.usedSkillFlags).toBe(0x1101)
    expect(barb.pathType).toBe(9)
    expect(barb.collisionMask).toBe(0)
    expect(barb.footprintCollisionMask).toBe(0)
    expect(barb.dwVelocity).toBe(9 << 8)
    expect(barb.targetX).toBe(112)
    expect(barb.targetY).toBe(104)

    // Monsters: sandleaper1 (78, Run=10), sandleaper2 (79, Run=8), ancientbarb3 Korlic (542, Run=10)
    const cases: readonly (readonly [number, number, number])[] = [
      [51, 78, 10],
      [52, 79, 8],
      [53, 542, 10],
    ]
    for (const [id, classId, expectedRun] of cases) {
      const mon = addMonster(world, id, classId, 100, 100)
      mon.usedSkillParams = { skillId: 132, param1: 115, param2: 100 }
      expect(initLeapPath0x6FB75F20(world as any, mon, 132)).toBe(true)
      expect(mon.usedSkillFlags).toBe(0x1101)
      expect(mon.pathType).toBe(9)
      expect(mon.collisionMask).toBe(0)
      expect(mon.footprintCollisionMask).toBe(0)
      expect(mon.dwVelocity).toBe(expectedRun << 8)
    }
  })

  it('[0x6FB764B0] CltDo[45] Whirlwind avoids local overlay/state 174, rewinds seqFrame=3 & dwFrameRemain=0x500 while spinning, and cleans up collision & sound 2531 on stop', () => {
    for (const isMon of [false, true]) {
      const world = createWorld(2)
      const unit = isMon
        ? addMonster(world, 60, 540, 100, 100) // ancientbarb1 (Talic)
        : addPlayer(world, 1, CLASS.bar, 100, 100)
      ;(world as any).applySkillCastToUnit(unit, 151, 108, 100, 1, false, 1000)
      expect(unit.usedSkillFlags).toBe(1)
      expect(unit.collisionMask).toBe(0x0401)
      const expectedFp = isMon ? 0x100 : 0x80
      const expectedMask = isMon ? 0x3c01 : 0x1c09
      expect((world as any)._dynamicSubTileCollisionBits.get('108,100') & expectedFp).toBe(expectedFp)

      // Spinning phase: spawnMissilesForSkill / CltDo[45] must NOT attach 'whirlwind' overlay or add state 174
      unit.states.remove(174)
      unit.overlays.length = 0
      ;(world as any).spawnMissilesForSkill(unit, 151, 108, 100, 1)
      expect(unit.states.has(174)).toBe(false)
      expect(unit.overlays.some((o) => o.token === 'whirlwind')).toBe(false)
      expect(unit.castState?.dwSeqFrame).toBe(3 << 8)
      expect(unit.castState?.dwFrameRemain).toBe(0x500)
      if (isMon) {
        const npcUnit = world.npcMotion.getUnit(unit.id)!
        expect(npcUnit.wFrameCount).toBe(0x500)
      }

      // Stop phase (flags & 3 === 3): clears reserved dest cell, restores masks, clears flags, stops 2531
      world.drainWorldSoundRequests()
      unit.usedSkillFlags = 3
      expect(runCltDo45Whirlwind0x6FB764B0(world as any, unit, 151)).toBe(true)
      expect(((world as any)._dynamicSubTileCollisionBits.get('108,100') ?? 0) & expectedFp).toBe(0)
      expect(unit.footprintCollisionMask).toBe(expectedFp)
      expect(unit.collisionMask).toBe(expectedMask)
      expect(unit.usedSkillFlags).toBe(0)
      expect(
        world.drainWorldSoundRequests().some((r) => r.kind === 'unit-sound-stop' && r.soundId === 2531),
      ).toBe(true)

      // Live S2C 0xA5 (skillId = 151, srvDoFunc 0x4c): runs CltDo[45] cleanup before clearing castState,
      // clears dynamic collision bits & PathRoom.grid, restores masks/flags, and stops sound 2531 exactly once.
      const wA5 = createWorld(2)
      revealRoom(wA5, 2, 100, 100)
      const uA5 = isMon
        ? addMonster(wA5, 60, 540, 100, 100)
        : addPlayer(wA5, 1, CLASS.bar, 100, 100)
      ;(wA5 as any).applySkillCastToUnit(uA5, 151, 108, 100, 1, false, 1000)
      expect(uA5.usedSkillFlags).toBe(1)
      expect(uA5.collisionMask).toBe(0x0401)
      expect(((wA5 as any)._dynamicSubTileCollisionBits.get('108,100') ?? 0) & expectedFp).toBe(expectedFp)
      expect(wA5.isSubTileBlockedByMask113c(108, 100, expectedFp, 100, 100)).toBe(true)
      wA5.drainWorldSoundRequests()

      const pkt151 = new Uint8Array([0xa5, isMon ? 0x01 : 0x00, isMon ? 60 : 1, 0, 0, 0, 151, 0])
      wA5.apply(decode0xA5StateSkillEffect(pkt151))
      expect(uA5.castState).toBeUndefined()
      expect(uA5.footprintCollisionMask).toBe(expectedFp)
      expect(uA5.collisionMask).toBe(expectedMask)
      expect(uA5.usedSkillFlags).toBe(0)
      for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        expect(((wA5 as any)._dynamicSubTileCollisionBits.get(`${108 + dx},${100 + dy}`) ?? 0) & expectedFp).toBe(0)
      }
      expect(((wA5 as any)._dynamicSubTileCollisionBits.get('108,100') ?? 0) & 0x1000).toBe(0)
      expect(wA5.isSubTileBlockedByMask113c(108, 100, expectedFp | 0x1000, 100, 100)).toBe(false)
      const stopSounds = wA5
        .drainWorldSoundRequests()
        .filter((r) => r.kind === 'unit-sound-stop' && r.soundId === 2531)
      expect(stopSounds).toHaveLength(1)
    }
  })

  it('[0x6FB765B0] InitLeapTrajectory reads pPath velocity >> 8, uses octagonal #10080 distance, and steps pure 21.11 fixed-point Euler height without peakZ clamp', () => {
    const samplePeak = (unit: ClientUnit): number => {
      let max = 0
      for (let i = 0; i < 200; i += 1) {
        const zPx = stepTraj3dZ(unit.traj3d!)
        if (zPx > max) max = zPx
        if (zPx <= 0 || unit.traj3d!.stopped) break
      }
      return max
    }

    const world = createWorld(2)
    // Zero velocity -> returns undefined
    const still = addPlayer(world, 2, CLASS.bar, 100, 100)
    still.dwVelocity = 0
    still.usedSkillParams = { skillId: 132, param1: 106, param2: 100 }
    expect(initLeapTrajectory0x6FB765B0(world as any, still, 132)).toBeUndefined()

    // Player dist=6, vel=9 -> pure Euler peak 41 (not continuous 34)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)
    barb.usedSkillParams = { skillId: 132, param1: 106, param2: 100 }
    expect(initLeapPath0x6FB75F20(world as any, barb, 132)).toBe(true)
    const p6 = initLeapTrajectory0x6FB765B0(world as any, barb, 132)
    expect(p6?.velMag).toBe(9)
    expect(samplePeak(barb)).toBe(41)

    // Diagonal (100,100) -> (106,106): octagonal #10080 = 6 + (6 >> 1) = 9 (not Euclidean 8.49 -> 8)
    // vel=9: rawTicks = trunc((9<<16)/(9<<12)) = 16, totalTicks = 15, g = -270*9 + 8462 = 6032
    barb.usedSkillParams = { skillId: 132, param1: 106, param2: 106 }
    expect(initLeapPath0x6FB75F20(world as any, barb, 132)).toBe(true)
    const pDiag = initLeapTrajectory0x6FB765B0(world as any, barb, 132)
    expect(pDiag?.totalTicks).toBe(15)
    expect(pDiag?.accelZ).toBe(-6032)

    // Monster sandleaper1 (78, Run=10), dist=10 -> vel=10, totalTicks=15, g=5762, pure Euler peak 90 (not 79)
    const leaper = addMonster(world, 70, 78, 100, 100)
    leaper.usedSkillParams = { skillId: 132, param1: 110, param2: 100 }
    expect(initLeapPath0x6FB75F20(world as any, leaper, 132)).toBe(true)
    const pMon = initLeapTrajectory0x6FB765B0(world as any, leaper, 132)
    expect(pMon?.velMag).toBe(10)
    expect(pMon?.totalTicks).toBe(15)
    expect(samplePeak(leaper)).toBe(90)
  })

  it('[0x6FB76AA0] StepAndLandLeap holds BaseId-resolved airborne frames, restores collision, gates dust & sound 2517, and runs sandleaper retreat 0x6FB76150', () => {
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)
    barb.castState = { skillId: 132, targetX: 110, targetY: 100, startedAtMs: 0, untilMs: 2000, mode: 18 }
    barb.usedSkillParams = { skillId: 132, param1: 110, param2: 100 }
    barb.traj3d = { x: 1 << 11, y: 2 << 11, z: 20 << TRAJ_FIXED_SHIFT, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: false }
    // Player airborne -> hold frame 10
    expect(stepAndLandLeap0x6FB76AA0(world as any, barb, 132, true)).toBe(false)
    expect(barb.castState.dwSeqFrame).toBe(10 << 8)

    // sandleaper2 (79, BaseId=78) airborne -> hold frame 8
    const sl2 = addMonster(world, 80, 79, 100, 100)
    sl2.castState = { skillId: 132, targetX: 120, targetY: 100, startedAtMs: 0, untilMs: 2000, mode: 14 }
    sl2.usedSkillParams = { skillId: 132, param1: 120, param2: 100, param3: 0, param4: 9 }
    sl2.traj3d = { z: 16 << TRAJ_FIXED_SHIFT, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: false }
    expect(stepAndLandLeap0x6FB76AA0(world as any, sl2, 132, true)).toBe(false)
    expect(sl2.castState.dwSeqFrame).toBe(8 << 8)

    // ancientbarb3 Korlic (542, BaseId=540) airborne -> hold 10 when #10080 >= 2, hold 12 when #10080 < 2
    const korlic = addMonster(world, 81, 542, 100, 100)
    korlic.castState = { skillId: 143, targetX: 110, targetY: 100, startedAtMs: 0, untilMs: 2000, mode: 14 }
    korlic.usedSkillParams = { skillId: 143, param1: 110, param2: 100 }
    korlic.traj3d = { z: 16 << TRAJ_FIXED_SHIFT, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: false }
    expect(stepAndLandLeap0x6FB76AA0(world as any, korlic, 143, true)).toBe(false)
    expect(korlic.castState.dwSeqFrame).toBe(10 << 8)
    korlic.x = 109
    expect(stepAndLandLeap0x6FB76AA0(world as any, korlic, 143, true)).toBe(false)
    expect(korlic.castState.dwSeqFrame).toBe(12 << 8)

    // Other monster (zombie1 = 18) airborne -> hold frame 0
    const zom = addMonster(world, 82, 18, 100, 100)
    zom.castState = { skillId: 132, targetX: 110, targetY: 100, startedAtMs: 0, untilMs: 2000, mode: 14, dwSeqFrame: 5 << 8 }
    zom.usedSkillParams = { skillId: 132, param1: 110, param2: 100 }
    zom.traj3d = { z: 16 << TRAJ_FIXED_SHIFT, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: false }
    expect(stepAndLandLeap0x6FB76AA0(world as any, zom, 132, true)).toBe(false)
    expect(zom.castState.dwSeqFrame).toBe(0)

    // Player landing with bLandingDust=false -> no dust, restores 0x80/0x1c09/7, zeroes traj3d, plays footstep + 2517
    barb.x = 110
    barb.y = 100
    barb.traj3d.z = 0
    world.setSubTileCollisionPattern113c(110, 100, 1, 0x80, 100, 100)
    world.drainWorldSoundRequests()
    expect(stepAndLandLeap0x6FB76AA0(world as any, barb, 132, false)).toBe(true)
    expect(barb.overlays.some((o) => o.token === 'dust')).toBe(false)
    expect(barb.footprintCollisionMask).toBe(0x80)
    expect(barb.collisionMask).toBe(0x1c09)
    expect(barb.pathType).toBe(7)
    expect(barb.traj3d.x).toBe(0)
    expect(barb.traj3d.y).toBe(0)
    expect(barb.traj3d.z).toBe(0)
    expect(((world as any)._dynamicSubTileCollisionBits.get('110,100') ?? 0) & 0x80).toBe(0)
    const pSounds = world.drainWorldSoundRequests()
    expect(pSounds.some((r) => r.soundId === 2517)).toBe(true)
    expect(pSounds.some((r) => r.soundId !== undefined && r.soundId !== 2517)).toBe(true)

    // sandleaper2 landing with target player 9 at (110,100), landing at (120,100) -> NO 2517, dust attached, retreat to (140,100)
    addPlayer(world, 9, CLASS.bar, 110, 100)
    sl2.x = 120
    sl2.y = 100
    sl2.traj3d.z = 0
    world.drainWorldSoundRequests()
    expect(stepAndLandLeap0x6FB76AA0(world as any, sl2, 132, true)).toBe(true)
    expect(sl2.overlays.some((o) => o.token === 'dust')).toBe(true)
    expect(sl2.footprintCollisionMask).toBe(0x100)
    expect(sl2.collisionMask).toBe(0x3c01)
    expect(sl2.usedSkillFlags).toBe(1)
    expect(sl2.pathType).toBe(11)
    expect(sl2.targetX).toBe(140) // 3*120 - 2*110
    expect(sl2.targetY).toBe(100)
    expect(sl2.castState.dwSeqFrame).toBe(12 << 8)
    expect(world.drainWorldSoundRequests().some((r) => r.soundId === 2517)).toBe(false)

    // Town area skips 0x6FB76150 pathType=11 retreat (stays at restored monster pathType=2)
    const wTown = createWorld(1)
    addPlayer(wTown, 9, CLASS.bar, 110, 100)
    const slTown = addMonster(wTown, 83, 79, 120, 100)
    slTown.usedSkillParams = { skillId: 132, param1: 120, param2: 100, param3: 0, param4: 9 }
    slTown.traj3d = { z: 0, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: true }
    expect(stepAndLandLeap0x6FB76AA0(wTown as any, slTown, 132, false)).toBe(true)
    expect(slTown.pathType).toBe(2)
  })

  it('[0x6FB76ED0] CltDo[43] runs 0x80->0x100->0x1000 machine, preserves sandleaper flags=1 on landing, force-stops 0x02 at current pos, and differs from CltDo[44] for monsters', () => {
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)
    barb.usedSkillParams = { skillId: 132, param1: 110, param2: 100 }
    barb.usedSkillFlags = 0x1080
    // Phase 0x80: takeoff (no dust, transitions to 0x1101)
    expect(runCltDo43Leap0x6FB76ED0(world as any, barb, 132)).toBe(true)
    expect(barb.usedSkillFlags).toBe(0x1101)
    expect(barb.overlays.some((o) => o.token === 'dust')).toBe(false)
    // Phase 0x100 airborne: returns false, no dust
    stepTraj3dZ(barb.traj3d!)
    expect(runCltDo43Leap0x6FB76ED0(world as any, barb, 132)).toBe(false)
    expect(barb.overlays.some((o) => o.token === 'dust')).toBe(false)
    // Phase 0x100 landing: returns true, attaches 1 dust, sets flags = 0x1000
    barb.x = 110
    barb.traj3d!.z = 0
    expect(runCltDo43Leap0x6FB76ED0(world as any, barb, 132)).toBe(true)
    expect(barb.overlays.filter((o) => o.token === 'dust')).toHaveLength(1)
    expect(barb.usedSkillFlags).toBe(0x1000)

    // Monster sandleaper2 landing preserves usedSkillFlags = 1 (0x6FB76FDE skips 0x1000 for unitType === 1)
    addPlayer(world, 2, CLASS.bar, 110, 100)
    const sl2 = addMonster(world, 90, 79, 120, 100)
    sl2.usedSkillParams = { skillId: 132, param1: 120, param2: 100, param3: 0, param4: 2 }
    sl2.usedSkillFlags = 0x1101
    sl2.traj3d = { z: 0, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: true }
    expect(runCltDo43Leap0x6FB76ED0(world as any, sl2, 132)).toBe(true)
    expect(sl2.usedSkillFlags).toBe(1)

    // Phase 0x02 force-stop clears collision at CURRENT (x, y), NOT Param1/2, and clears flags to 0
    const barb2 = addPlayer(world, 3, CLASS.bar, 104, 102)
    barb2.usedSkillParams = { skillId: 132, param1: 120, param2: 120 }
    barb2.usedSkillFlags = 0x02
    barb2.footprintCollisionMask = 0
    world.setSubTileCollisionPattern113c(104, 102, 1, 0x80, 100, 100)
    world.setSubTileCollisionPattern113c(120, 120, 1, 0x80, 100, 100)
    expect(runCltDo43Leap0x6FB76ED0(world as any, barb2, 132)).toBe(true)
    expect(((world as any)._dynamicSubTileCollisionBits.get('104,102') ?? 0) & 0x80).toBe(0)
    expect(((world as any)._dynamicSubTileCollisionBits.get('120,120') ?? 0) & 0x80).toBe(0x80)
    expect(barb2.usedSkillFlags).toBe(0)

    // Sibling CltDo[44] sets usedSkillFlags = 0x1000 unconditionally even for a monster (Korlic #542)
    const korlic = addMonster(world, 91, 542, 114, 100)
    korlic.usedSkillParams = { skillId: 143, param1: 114, param2: 100 }
    korlic.usedSkillFlags = 0x1101
    korlic.traj3d = { z: 0, vz: 0, az: -1000, targetZ: 0, rising: false, stopped: true }
    const laRes = runCltDo44LeapAttack0x6FB76D00(world as any, korlic, 143)
    expect(laRes.landed).toBe(true)
    expect(korlic.usedSkillFlags).toBe(0x1000)
  })

  it('[0x6FB77290] ForceStopLeap is a no-op at default footprint, snaps living unit to Param1/2 without dust, skips dead units, and fires on 50-tick failsafe without state 18', () => {
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 102, 100)
    barb.usedSkillParams = { skillId: 132, param1: 110, param2: 105 }
    barb.footprintCollisionMask = 0x80
    // No-op when footprint already equals default
    expect(forceStopLeap0x6FB77290(world as any, barb)).toBe(false)
    expect(barb.x).toBe(102)

    // Freshly created player (footprintCollisionMask === undefined, no _playerPathUnits entry):
    // treated as default 0x80 (D2Common.#10259) so spurious / first-windup 0xA5 132 is a no-op without snapping.
    const fresh = addPlayer(world, 5, CLASS.bar, 102.5, 100.25)
    expect(fresh.footprintCollisionMask).toBeUndefined()
    fresh.usedSkillParams = { skillId: 132, param1: 112, param2: 100 }
    world.apply(decode0xA5StateSkillEffect(new Uint8Array([0xa5, 0x00, 5, 0, 0, 0, 132, 0])))
    expect(fresh.x).toBe(102.5)
    expect(fresh.y).toBe(100.25)
    expect(fresh.footprintCollisionMask).toBeUndefined()

    // Footprint 0 -> clears reserved dest, snaps living player to Param1/2, restores collision, NO dust
    barb.footprintCollisionMask = 0
    world.setSubTileCollisionPattern113c(110, 105, 1, 0x80, 100, 100)
    expect(forceStopLeap0x6FB77290(world as any, barb)).toBe(true)
    expect(barb.x).toBe(110)
    expect(barb.y).toBe(105)
    expect(barb.footprintCollisionMask).toBe(0x80)
    expect(barb.collisionMask).toBe(0x1c09)
    expect(barb.pathType).toBe(7)
    expect(((world as any)._dynamicSubTileCollisionBits.get('110,105') ?? 0) & 0x80).toBe(0)
    expect(barb.overlays.some((o) => o.token === 'dust')).toBe(false)

    // Dead monster is NOT snapped and receives corpse footprint 0x8000
    const deadMon = addMonster(world, 95, 78, 103, 103, 12)
    deadMon.dead = true
    deadMon.footprintCollisionMask = 0
    deadMon.usedSkillParams = { skillId: 132, param1: 115, param2: 115 }
    expect(forceStopLeap0x6FB77290(world as any, deadMon)).toBe(true)
    expect(deadMon.x).toBe(103)
    expect(deadMon.y).toBe(103)
    expect(deadMon.footprintCollisionMask).toBe(0x8000)

    // No saved params -> falls back to current unit pos
    const noParam = addPlayer(world, 4, CLASS.bar, 107, 108)
    noParam.footprintCollisionMask = 0
    world.setSubTileCollisionPattern113c(107, 108, 1, 0x80, 107, 108)
    expect(forceStopLeap0x6FB77290(world as any, noParam)).toBe(true)
    expect(noParam.x).toBe(107)
    expect(noParam.y).toBe(108)
    expect(((world as any)._dynamicSubTileCollisionBits.get('107,108') ?? 0) & 0x80).toBe(0)

    // 50-tick failsafe (0x6FB53160): fires at frameCount + 50 when state 18 absent; skipped when state 18 present
    const wFs = createWorld(2)
    const pFs = addPlayer(wFs, 1, CLASS.bar, 100, 100)
    ;(wFs as any).applySkillCastToUnit(pFs, 132, 106, 100, 1, false, 1000)
    // Simulate stalled takeoff with footprint 0 and state 18 removed (keep untilMs far out so failsafe timer fires first)
    pFs.castState!.untilMs = 10000
    pFs.footprintCollisionMask = 0
    pFs.usedSkillFlags = 0x1080
    pFs.states.remove(18)
    ;(wFs as any)._self.states.delete(18)
    ;(wFs as any).frameCount = (pFs.castState!.chargeFailsafeUntilTick ?? 50) - 1
    wFs.tick(40, 3000)
    expect(pFs.castState).toBeUndefined()
    expect(pFs.footprintCollisionMask).toBe(0x80)
    expect(pFs.overlays.some((o) => o.token === 'dust')).toBe(false)

    // With state 18 present, failsafe does NOT force-stop mid-flight
    const wOk = createWorld(2)
    const pOk = addPlayer(wOk, 1, CLASS.bar, 100, 100)
    ;(wOk as any).applySkillCastToUnit(pOk, 132, 120, 100, 10, false, 1000)
    pOk.states.add(18)
    pOk.castState!.chargeFailsafeUntilTick = 1
    wOk.tick(40, 1040)
    expect(pOk.castState?.skillId).toBe(132)
  })

  it('[0x6FB77550] CltSt[30] Leap Attack enforces state 54/re-entry, overshoots +2 with #10509 fallback, blocks walls with player speech 0x13, and reserves 0x80 with flags 0x1080', () => {
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)

    // Local state 54 & same-skill re-entry rejected
    barb.states.add(54)
    expect(cltStSucceeds113c(world as any, barb, 143, 110, 100)).toBe(false)
    barb.states.remove(54)
    expect(cltStSucceeds113c(world as any, barb, 143, 110, 100, 143, 1)).toBe(false)

    // Ground cast: +2 overshoot (100 -> 110 lands at 112), Param3 = 6, reserves 0x80, flags = 0x1080
    expect(cltStSucceeds113c(world as any, barb, 143, 110, 100)).toBe(true)
    expect(barb.usedSkillParams?.param1).toBe(112)
    expect(barb.usedSkillParams?.param2).toBe(100)
    expect(barb.usedSkillParams?.param3).toBe(6)
    expect(barb.usedSkillFlags).toBe(0x1080)
    expect(((world as any)._dynamicSubTileCollisionBits.get('112,100') ?? 0) & 0x80).toBe(0x80)

    // Blocked overshoot cell (112,100) falls back via #10509 around (110,100)
    const barbBlk = addPlayer(world, 2, CLASS.bar, 100, 100)
    expect(cltStSucceeds113c(world as any, barbBlk, 143, 110, 100)).toBe(true)
    expect(barbBlk.usedSkillParams?.param1).toBe(110)
    expect(barbBlk.usedSkillParams?.param2).toBe(100)

    // Solid wall (x === 105) -> fails with player speech 0x13; monster fails silently
    const wWall = createWorld(2)
    wWall.setCollisionChecker((x: number) => x === 105)
    const pWall = addPlayer(wWall, 1, CLASS.bar, 100, 100)
    wWall.drainWorldSoundRequests()
    expect(cltStSucceeds113c(wWall as any, pWall, 143, 110, 100)).toBe(false)
    expect(wWall.drainWorldSoundRequests().length).toBeGreaterThan(0)

    const mWall = addMonster(wWall, 101, 542, 100, 100)
    wWall.drainWorldSoundRequests()
    expect(cltStSucceeds113c(wWall as any, mWall, 143, 110, 100)).toBe(false)
    expect(wWall.drainWorldSoundRequests()).toHaveLength(0)

    // Targeted monster reserves hardcoded 0x80 (0x6FB77649) and writes Param3/Param4
    const wTgt = createWorld(2)
    const korlic = addMonster(wTgt, 102, 542, 100, 100)
    const victim = addPlayer(wTgt, 1, CLASS.bar, 110, 100)
    korlic.targetUnit = { unitType: 'player', id: victim.id }
    expect(cltStSucceeds113c(wTgt as any, korlic, 143, 110, 100)).toBe(true)
    expect(korlic.usedSkillParams?.param1).toBe(112)
    expect(korlic.usedSkillParams?.param3).toBe(0)
    expect(korlic.usedSkillParams?.param4).toBe(1)
    expect(((wTgt as any)._dynamicSubTileCollisionBits.get('112,100') ?? 0) & 0x80).toBe(0x80)
    expect(korlic.usedSkillFlags).toBe(0x1080)
  })

  it('[0x6FB776C0] CltSt[29] Leap enforces town gate silently, clamps to dm12(4,30,slvl), leaps walk-only rivers, blocks solid walls, and overshoots monster targets', () => {
    // Town room rejected silently by 0x6FB75FE0 (no speech 0x13)
    const wTown = createWorld(1)
    const pTown = addPlayer(wTown, 1, CLASS.bar, 100, 100)
    wTown.drainWorldSoundRequests()
    expect(cltStSucceeds113c(wTown as any, pTown, 132, 106, 100, undefined, 0, 10)).toBe(false)
    expect(wTown.drainWorldSoundRequests()).toHaveLength(0)

    // Local state 54 & re-entry rejected; dm12(4,30,1)=7, dm12(4,30,10)=21
    const world = createWorld(2)
    const barb = addPlayer(world, 1, CLASS.bar, 100, 100)
    barb.states.add(54)
    expect(cltStSucceeds113c(world as any, barb, 132, 106, 100, undefined, 0, 10)).toBe(false)
    barb.states.remove(54)
    expect(cltStSucceeds113c(world as any, barb, 132, 106, 100, 132, 1, 10)).toBe(false)

    expect(cltStSucceeds113c(world as any, barb, 132, 130, 100, undefined, 0, 1)).toBe(true)
    expect(barb.usedSkillParams?.param1).toBe(107)
    expect(barb.usedSkillFlags).toBe(0x1080)

    expect(cltStSucceeds113c(world as any, barb, 132, 130, 100, undefined, 0, 10)).toBe(true)
    expect(barb.usedSkillParams?.param1).toBe(121)
    expect(((world as any)._dynamicSubTileCollisionBits.get('121,100') ?? 0) & 0x80).toBe(0x80)

    // Walk-only river (collisionChecker=true, missileCollisionChecker=false) succeeds; solid wall fails with speech 0x13
    const wRiver = createWorld(2)
    wRiver.setCollisionChecker((x: number) => x === 103)
    wRiver.setMissileCollisionChecker(() => false)
    const pRiver = addPlayer(wRiver, 1, CLASS.bar, 100, 100)
    expect(cltStSucceeds113c(wRiver as any, pRiver, 132, 106, 100, undefined, 0, 10)).toBe(true)
    expect(pRiver.usedSkillParams?.param1).toBe(106)

    const wWall = createWorld(2)
    wWall.setCollisionChecker((x: number) => x === 103)
    const pWall = addPlayer(wWall, 1, CLASS.bar, 100, 100)
    wWall.drainWorldSoundRequests()
    expect(cltStSucceeds113c(wWall as any, pWall, 132, 106, 100, undefined, 0, 10)).toBe(false)
    expect(wWall.drainWorldSoundRequests().length).toBeGreaterThan(0)

    // Monster sandleaper1 (78): overshoots (2*tx - cx, 2*ty - cy), saves Param3/4 on target, Param4 = -1 on ground, reserves 0x80
    const wMon = createWorld(2)
    const sl = addMonster(wMon, 110, 78, 100, 100)
    const hero = addPlayer(wMon, 1, CLASS.bar, 108, 102)
    sl.targetUnit = { unitType: 'player', id: hero.id }
    expect(cltStSucceeds113c(wMon as any, sl, 132, hero.x, hero.y)).toBe(true)
    expect(sl.usedSkillParams?.param1).toBe(116) // 2*108 - 100
    expect(sl.usedSkillParams?.param2).toBe(104) // 2*102 - 100
    expect(sl.usedSkillParams?.param3).toBe(0)
    expect(sl.usedSkillParams?.param4).toBe(1)
    expect(((wMon as any)._dynamicSubTileCollisionBits.get('116,104') ?? 0) & 0x80).toBe(0x80)
    expect(sl.usedSkillFlags).toBe(0x1080)

    const slGround = addMonster(wMon, 111, 78, 100, 100)
    expect(cltStSucceeds113c(wMon as any, slGround, 132, 109, 100)).toBe(true)
    expect(slGround.usedSkillParams?.param1).toBe(109)
    expect(slGround.usedSkillParams?.param4).toBe(-1)
  })
})

// =================================================================================================
// Cluster E — Jab CltDo[16], Homing CltDo[18], Blessed Hammer CltDo[35], Druid Elemental CltDo[67..69]
// =================================================================================================

describe('Wave C3d Cluster E — Jab, Homing, Blessed Hammer, and Druid Elemental (6 findings)', () => {
  it('[0x6FAC4F40] CltDo[16] Jab gates dosound a/b strictly on event flag 3 across player 1ht/2ht and monster sequences', () => {
    const world = createWorld(2, 1)
    const ama = addPlayer(world, 1, CLASS.ama, 100, 100)
    ;(ama as any).weaponClass = '1ht'
    addMonster(world, 200, 211, 104, 100) // seq_durieljab: ev3 at frames [1, 7]
    addMonster(world, 201, 338, 106, 100) // seq_act2guardjab: 0 ev3 frames
    addObject(world, 300, 1, 108, 100)

    // Direct keyframe gate: flag 0/1/2 emit 0 sounds; flag 3 emits 286 (player), 292 (monster), 0 (object)
    for (const badFlag of [0, 1, 2]) {
      world.drainWorldSoundRequests()
      world.emitSkillKeyframeSound({ skillId: 10, flag: badFlag, unitId: 1, unitType: 'player', x: 100, y: 100 })
      world.emitSkillKeyframeSound({ skillId: 10, flag: badFlag, unitId: 200, unitType: 'monster', x: 104, y: 100 })
      expect(world.drainWorldSoundRequests().filter((r) => r.kind === 'skill-keyframe')).toHaveLength(0)
    }
    world.drainWorldSoundRequests()
    world.emitSkillKeyframeSound({ skillId: 10, flag: 3, unitId: 1, unitType: 'player', x: 100, y: 100 })
    const pReqs = world.drainWorldSoundRequests().filter((r) => r.kind === 'skill-keyframe')
    expect(pReqs).toHaveLength(1)
    expect(pReqs[0]!.flag).toBe(3)
    expect(pReqs[0]!.doSoundId).toBe(286)
    expect(pReqs[0]!.weaponSoundId).toBeUndefined()

    world.emitSkillKeyframeSound({ skillId: 10, flag: 3, unitId: 200, unitType: 'monster', x: 104, y: 100 })
    const mReqs = world.drainWorldSoundRequests().filter((r) => r.kind === 'skill-keyframe')
    expect(mReqs).toHaveLength(1)
    expect(mReqs[0]!.doSoundId).toBe(292)

    world.emitSkillKeyframeSound({ skillId: 10, flag: 3, unitId: 300, unitType: 'object', x: 108, y: 100 })
    expect(world.drainWorldSoundRequests().filter((r) => r.kind === 'skill-keyframe')).toHaveLength(0)

    // SkillSoundController113c.onAnimKeyframe accepts flag 3 without dropping it
    const played: number[] = []
    const ctl = new SkillSoundController113c({} as any)
    ;(ctl as any).emitSound = (id: number) => {
      played.push(id)
      return 1
    }
    ctl.onAnimKeyframe({ skillId: 10, flag: 3, doSoundId: 286 })
    expect(played).toEqual([286])

    // Player 1ht Jab sequence (len 18, ev3 at [1, 7, 13]): emits exactly 3 flag-3 dosoundA thrusts across full cast
    world.drainWorldSoundRequests()
    equipSelf(world, 4, { id: 10, code: 'jav', quantity: 20, stats: [{ statId: 70, param: 0, value: 20 }] })
    startCast(world, ama, 10, 104, 100, 1)
    expect(ama.castState).toBeDefined()
    const amaEvents: number[] = []
    for (let t = 1; t <= 40 && ama.castState !== undefined; t += 1) {
      world.tick(40, 1000 + t * 40)
      for (const r of world.drainWorldSoundRequests()) {
        if (r.kind === 'skill-keyframe' && r.skillId === 10 && r.unitId === 1) {
          expect(r.flag).toBe(3)
          amaEvents.push(r.doSoundId ?? 0)
        }
      }
    }
    expect(amaEvents).toEqual([286, 286, 286])

    // Player 2ht Jab sequence (len 21, ev3 at [1, 8, 15]): also emits 3 flag-3 dosoundA thrusts
    const w2ht = createWorld(2, 1)
    const ama2 = addPlayer(w2ht, 1, CLASS.ama, 100, 100)
    ;(ama2 as any).weaponClass = '2ht'
    equipSelf(w2ht, 4, { id: 11, code: 'spr' })
    w2ht.drainWorldSoundRequests()
    startCast(w2ht, ama2, 10, 104, 100, 1)
    const ama2Events: number[] = []
    for (let t = 1; t <= 40 && ama2.castState !== undefined; t += 1) {
      w2ht.tick(40, 1000 + t * 40)
      for (const r of w2ht.drainWorldSoundRequests()) {
        if (r.kind === 'skill-keyframe' && r.skillId === 10 && r.unitId === 1) {
          expect(r.flag).toBe(3)
          ama2Events.push(r.doSoundId ?? 0)
        }
      }
    }
    expect(ama2Events).toEqual([286, 286, 286])

    // Duriel seq_durieljab (ev3 at [1, 7]): emits exactly 2 flag-3 dosoundB thrusts; act2hire emits 0
    const wMon = createWorld(2, 1)
    const durielMon = addMonster(wMon, 200, 211, 104, 100)
    const guardMon = addMonster(wMon, 201, 338, 106, 100)
    wMon.drainWorldSoundRequests()
    startCast(wMon, durielMon, 10, 100, 100, 15)
    startCast(wMon, guardMon, 10, 100, 100, 1)
    const durielEvents: number[] = []
    const guardEvents: number[] = []
    for (let t = 1; t <= 40 && (durielMon.castState !== undefined || guardMon.castState !== undefined); t += 1) {
      wMon.tick(40, 1000 + t * 40)
      for (const r of wMon.drainWorldSoundRequests()) {
        if (r.kind === 'skill-keyframe' && r.skillId === 10 && r.unitId === 200) {
          expect(r.flag).toBe(3)
          durielEvents.push(r.doSoundId ?? 0)
        }
        if (r.kind === 'skill-keyframe' && r.skillId === 10 && r.unitId === 201) {
          guardEvents.push(r.doSoundId ?? 0)
        }
      }
    }
    expect(durielEvents).toEqual([292, 292])
    expect(guardEvents).toHaveLength(0)
  })

  it('[0x6FAC5C40] CltDo[18] Guided Arrow, Bone Spirit, and MonBoneSpirit set 0x40, flags 0x20/0x420, octagonal flight-time range, TargetX 1/2, and add-packed TargetY', () => {
    const world = createWorld(2, 1)
    const ama = addPlayer(world, 1, CLASS.ama, 100, 100)
    const enemy = addMonster(world, 50, 1, 110, 110)

    // Locked target (0x6FAC5D3C): flags=0x20, TargetX=1, full Range=128, caster.flags |= 0x40
    ama.targetUnit = { unitType: 'monster', id: enemy.id }
    expect(runDo(world, ama, 22, 110, 110, 5)).toBe(true)
    expect((ama.flags & 0x40) !== 0).toBe(true)
    const locked = activeMissiles(world, 'guidedarrow')[0]!
    expect(locked.missileCreateFlags).toBe(0x20)
    expect(locked.cltCountdown).toBe(1)
    expect(locked.maxTicks).toBe(128)
    expect(locked.homingTarget).toEqual({ unitType: 'monster', id: enemy.id })
    expect(locked.cltCountdownY).toBe(((10 << 16) + 10) | 0)

    // Ground cast diagonal (100,100) -> (110,110): octagonal dist = 10 + 5 = 15 (NOT hypot 14.142 -> 14!)
    // Bone Spirit Vel=12 -> dwVel = trunc(12*256*75/100) = 2304; trunc((15<<16)/(2304<<4)) = 26 (vs 14 -> 24)
    const nec = addPlayer(world, 2, CLASS.nec, 100, 100)
    expect(runDo(world, nec, 93, 110, 110, 1)).toBe(true)
    const groundBs = activeMissiles(world, 'bonespirit')[0]!
    expect(groundBs.missileCreateFlags).toBe(0x420)
    expect(groundBs.cltCountdown).toBe(2)
    expect(groundBs.homingTarget).toBeUndefined()
    expect(groundBs.maxTicks).toBe(Math.trunc((15 << 16) / (2304 << 4)))
    // Velocity unchanged (not overwritten by (aim - start) / frames)
    expect(Math.hypot(groundBs.vx ?? 0, groundBs.vy ?? 0)).toBeCloseTo((16 * 2304) / 65536, 5)

    // Coincident ground cast (100,100) -> (100,100): facing dir=0 gives 0x6FB50B30 offset (0,+2), octagonal dist=2
    // Still clamped by 0x400 (NOT left at full Range=128)
    const mon = addMonster(world, 60, 211, 100, 100)
    mon.direction = 0
    expect(runDo(world, mon, 211, 100, 100, 1)).toBe(true)
    const selfMbs = activeMissiles(world, 'monbonespirit')[0]!
    expect(selfMbs.missileCreateFlags).toBe(0x420)
    expect(selfMbs.cltCountdown).toBe(2)
    expect(selfMbs.maxTicks).toBe(Math.trunc((2 << 16) / (2304 << 4)))
    expect(selfMbs.cltCountdownY).toBe(0)

    // Negative dx packing quirk (0x6FAC5D65..0x6FAC5D6E): `movsx; shl 16; add` -> ((-5) << 16) + (-10) = -327690
    ama.targetUnit = undefined
    expect(runDo(world, ama, 22, 90, 95, 1)).toBe(true)
    const negGa = activeMissiles(world, 'guidedarrow').find((m) => m.id !== locked.id)!
    expect(negGa.cltCountdownY).toBe((((-5) << 16) + -10) | 0)

    // Aborted creation (|dx| >= 100): returns true without spawning (0x6FAC5D31..0x6FAC5D3A)
    const beforeAbort = activeMissiles(world, 'guidedarrow').length
    expect(runDo(world, ama, 22, 250, 100, 1)).toBe(true)
    expect(activeMissiles(world, 'guidedarrow')).toHaveLength(beforeAbort)
  })

  it('[0x6FADBE30] CltDo[35] Blessed Hammer assigns cursor-independent 77-waypoint PATHTYPE 0x0E spiral (and Blade Shield CltDo[57] sweep)', () => {
    const world = createWorld(2, 1)
    world.gameType = 3 // disable SP local double-step for exact per-tick check
    const pal = addPlayer(world, 1, CLASS.pal, 200, 200)

    expect(runDo(world, pal, 112, 215, 200, 1)).toBe(true) // East
    expect((pal.flags & 0x40) !== 0).toBe(true)
    expect(runDo(world, pal, 112, 185, 200, 1)).toBe(true) // West
    expect(runDo(world, pal, 112, 200, 185, 1)).toBe(true) // North

    const hammers = activeMissiles(world, 'blessedhammer')
    expect(hammers).toHaveLength(3)
    const [hE, hW, hN] = [hammers[0]!, hammers[1]!, hammers[2]!]
    for (const h of hammers) {
      expect(h.missileCreateFlags).toBe(0x20)
      expect(h.pathType).toBe(0x0e)
      expect(h.pathWaypoints).toHaveLength(0x4d)
      expect((h as { spiralAngle?: unknown }).spiralAngle).toBeUndefined()
      expect((h as { spiralRadius?: unknown }).spiralRadius).toBeUndefined()
    }
    // Identical spiral waypoints independent of cursor angle (0x6FDB6920)
    expect(hE.pathWaypoints![0]).toEqual({ x: 200, y: 201 })
    expect(hE.pathWaypoints![1]).toEqual({ x: 199, y: 201 })
    expect(hE.pathWaypoints![0x4c]).toEqual({ x: 213, y: 195 })
    expect(hW.pathWaypoints).toEqual(hE.pathWaypoints)
    expect(hN.pathWaypoints).toEqual(hE.pathWaypoints)

    // Out-of-range (|dx| >= 100) returns false (0x6FADBF03)
    expect(runDo(world, pal, 112, 350, 200, 1)).toBe(false)

    // Sweep: MissCltDo[57] (0x6FB66F60) Blade Shield Attachment spawns blade shield missile with PATHTYPE 0x0E waypoints
    const ass = addPlayer(world, 2, CLASS.ass, 200, 200)
    ass.targetX = 205
    ass.targetY = 200
    const att = world.spawnMissileByKey('blade shield attachment', 200, 200, 205, 200, {
      ownerType: 'player',
      ownerId: ass.id,
      sourceSkillId: 277,
      skillLevel: 1,
    })
    ;(world as any).stepMissileUnit(att)
    const bs = activeMissiles(world, 'blade shield missile')[0]!
    expect(bs).toBeDefined()
    expect(bs.pathType).toBe(0x0e)
    expect(bs.pathWaypoints).toHaveLength(0x4d)
  })

  it('[0x6FB79CD0] CltDo[69] Tornado spawns 1 PATHTYPE 0x0A missile with flags=0x2021, locked random direction, animSpeed=0x200 (32), and 0x4D SlowMissiles cap', () => {
    const world = createWorld(2, 1)
    world.gameType = 3
    const dru = addPlayer(world, 1, CLASS.dru, 100, 100)
    expect(runDo(world, dru, 245, 115, 102, 5)).toBe(true)
    expect((dru.flags & 0x40) !== 0).toBe(true)
    const torn = activeMissiles(world, 'tornado')[0]!
    expect(torn.missileCreateFlags).toBe(0x2021)
    expect(torn.fixedDirection).toBe(true)
    expect(torn.animSpeed).toBe(0x200 / 16) // 32 (2x)
    expect(torn.pathType).toBe(0x0a)
    expect(torn.maxTicks).toBe(75)
    expect(torn.targetX).toBe(115)
    expect(torn.targetY).toBe(102)
    expect(torn.pathWaypoints).toHaveLength(75 >> 1)

    // Locked direction stays constant while advancing along jagged waypoints; frame advances by 2 per tick (0x200)
    const initialDir = torn.direction
    ;(world as any).stepMissileUnit(torn)
    expect(torn.direction).toBe(initialDir)
    expect(torn.frame).toBe(2)

    // Under SlowMissiles (state 87), 0x6FB23B74 clamps Tornado range (> 77) down to 0x4D (77)
    dru.states.add(87)
    dru.stats.set(161, 33)
    expect(runDo(world, dru, 245, 115, 102, 5)).toBe(true)
    const slowTorn = activeMissiles(world, 'tornado').find((m) => m.id !== torn.id)!
    expect(slowTorn.maxTicks).toBe(0x4d)
  })

  it('[0x6FB79D80] CltDo[68] Twister spawns calc1=3 PATHTYPE 0x0A missiles sharing identical target (tx,ty), flags=0x2021, animSpeed=0x100 (16), seeded i=0..2', () => {
    const world = createWorld(2, 1)
    world.gameType = 3
    const dru = addPlayer(world, 1, CLASS.dru, 100, 100)
    expect(runDo(world, dru, 240, 120, 105, 1)).toBe(true)
    expect((dru.flags & 0x40) !== 0).toBe(true)
    const twisters = activeMissiles(world, 'twister')
    expect(twisters).toHaveLength(3)
    for (let i = 0; i < 3; i += 1) {
      const tw = twisters[i]!
      expect(tw.missileCreateFlags).toBe(0x2021)
      expect(tw.fixedDirection).toBe(true)
      expect(tw.animSpeed).toBe(0x100 / 16) // 16 (1x)
      expect(tw.pathType).toBe(0x0a)
      expect(tw.targetX).toBe(120)
      expect(tw.targetY).toBe(105)
      expect(tw.jitterIndex).toBe(i)
      expect(tw.pathWaypoints).toHaveLength(50 >> 1)
    }
    // Diverge via seeded PATHTYPE 0x0A waypoints (not identical)
    expect(twisters[0]!.pathWaypoints).not.toEqual(twisters[1]!.pathWaypoints)
    expect(twisters[1]!.pathWaypoints).not.toEqual(twisters[2]!.pathWaypoints)
  })

  it('[0x6FB79E30] CltDo[67] Firestorm spawns 1 straight center (flags=0x20) + 2 PATHTYPE 0x0A weaving (flags=0x21, i=0..1) all sharing target and animSpeed=0x200 (32)', () => {
    const world = createWorld(2, 1)
    world.gameType = 3
    const dru = addPlayer(world, 1, CLASS.dru, 100, 100)
    expect(runDo(world, dru, 225, 120, 100, 1)).toBe(true)
    expect((dru.flags & 0x40) !== 0).toBe(true)
    const makers = activeMissiles(world, 'firestormmaker')
    expect(makers).toHaveLength(3)

    const [center, side0, side1] = [makers[0]!, makers[1]!, makers[2]!]
    // Straight center missile via 0x6FB515C0 -> 0x6FB60450 (no PATHTYPE 0x0A, no sine wave)
    expect(center.missileCreateFlags).toBe(0x20)
    expect(center.pathWaypoints).toBeUndefined()
    expect(center.fixedDirection).toBeUndefined()
    expect(center.animSpeed).toBe(0x200 / 16)
    expect(center.targetX).toBe(120)
    expect(center.targetY).toBe(100)

    // 2 weaving missiles via 0x6FB23B60 (flags=0x21, seeded i=0,1, animSpeed=0x200)
    for (const [idx, side] of [
      [0, side0],
      [1, side1],
    ] as const) {
      expect(side.missileCreateFlags).toBe(0x21)
      expect(side.pathType).toBe(0x0a)
      expect(side.fixedDirection).toBeUndefined()
      expect(side.animSpeed).toBe(0x200 / 16)
      expect(side.jitterIndex).toBe(idx)
      expect(side.targetX).toBe(120)
      expect(side.targetY).toBe(100)
      expect(side.pathWaypoints).toHaveLength(40 >> 1)
    }

    // Step center missile 5 ticks: travels strictly along y === 100 (no synthetic sine wave!)
    for (let t = 0; t < 5; t += 1) {
      ;(world as any).stepMissileUnit(center)
      expect(center.y).toBe(100)
    }
    expect(center.x).toBeGreaterThan(101)
  })
})

describe('Cluster F — S2C 0xA3 dispatch, martial arts, curses, necro & volcano (11 findings)', () => {
  it('[0x6FAF0880] CltDo[14] Royal Strike tier 1 propagates skillLevel, enforces 0x6FB51540 guards, and returns true on drop', () => {
    const world = createWorld(2)
    const asn = addPlayer(world, 1, CLASS.ass, 100, 100)

    // Out-of-range (>100 subtiles: distSq = 101^2 = 10201 > 10000): 0x6FB51540 drops spawn, 0x6FAF0880 still returns true.
    const farOk = applyUnitSkillEvent113c(world as any, {
      flag: 1,
      skill: 280,
      level: 20,
      caster: asn,
      target: undefined,
      x: 201,
      y: 100,
    })
    expect(farOk).toBe(true)
    expect(activeMissiles(world, 'royalstrikemeteorcenter')).toHaveLength(0)

    // Zero coordinate directly into spawnMartialArtsReleaseTier: 0x6FB51540 drops spawn, returns true.
    expect(world.spawnMartialArtsReleaseTier(asn, 280, 1, 0, 100, null, 20)).toBe(true)
    expect(world.spawnMartialArtsReleaseTier(asn, 280, 1, 100, 0, null, 20)).toBe(true)
    expect(activeMissiles(world, 'royalstrikemeteorcenter')).toHaveLength(0)

    // Zero coordinate reached via facing fallback (caster at (2, 100) facing dir8=2 -> dx=-2, dy=0 -> (0, 100)).
    asn.x = 2
    asn.y = 100
    asn.direction = 16
    expect(
      applyUnitSkillEvent113c(world as any, {
        flag: 1,
        skill: 280,
        level: 20,
        caster: asn,
        target: undefined,
        x: 0,
        y: 0,
      }),
    ).toBe(true)
    expect(activeMissiles(world, 'royalstrikemeteorcenter')).toHaveLength(0)

    // Exactly on range boundary (distSq = 100^2 = 10000): spawns stationary missile with skillLevel = 20 and flags = 1.
    asn.x = 100
    asn.y = 100
    expect(
      applyUnitSkillEvent113c(world as any, {
        flag: 1,
        skill: 280,
        level: 20,
        caster: asn,
        target: undefined,
        x: 200,
        y: 100,
      }),
    ).toBe(true)
    const meteors = activeMissiles(world, 'royalstrikemeteorcenter')
    expect(meteors).toHaveLength(1)
    expect(meteors[0]!.skillLevel).toBe(20)
    expect(meteors[0]!.missileCreateFlags).toBe(1)
    expect(meteors[0]!.x).toBe(200)
    expect(meteors[0]!.y).toBe(100)
  })

  it('[0x6FAF1100] CltDo[9] disk scatter seeds from targetX without advancing caster.seed and checks 0x6FAB1400 rooms', () => {
    const world = createWorld(2)
    // Room 1 covers [100..139, 100..139]; disconnected room 2 covers [200..239, 200..239].
    revealRoom(world, 2, 100, 100)
    revealRoom(world, 2, 200, 200)
    const asn = addPlayer(world, 1, CLASS.ass, 105, 105)
    asn.seed.lo = 0x11112222
    asn.seed.hi = 0x33334444
    const seedBefore = { lo: asn.seed.lo, hi: asn.seed.hi }

    // Reference exact 0x6FAF1100 calculation for target (101, 101), r = 4 (near room edge x=100, y=100).
    const refSeed: D2SeedStrc = { lo: 0, hi: 0 }
    SEED_InitLowSeed(refSeed, 101)
    const expected: { x: number; y: number }[] = []
    for (let i = 0; i < 16; i += 1) {
      const dx = 4 - SEED_RollLimitedRandomNumber(refSeed, 8)
      const dy = 4 - SEED_RollLimitedRandomNumber(refSeed, 8)
      if (dx * dx + dy * dy <= 16) {
        const px = 101 + dx
        const py = 101 + dy
        if (px >= 100 && px < 140 && py >= 100 && py < 140) {
          expected.push({ x: px, y: py })
        }
      }
    }
    const pts = computeCltDo09DiskScatter0x6FAF1100(world as any, 101, 101, 4, asn.x, asn.y)
    expect(pts).toEqual(expected)
    expect(pts.length).toBeGreaterThan(0)
    // Legacy export also delegates to 0x6FAF1100 without advancing caster.seed.
    const legacyPts = computeSrvDo039ScatterPoints113c(
      101,
      101,
      4,
      asn.seed,
      (px, py) => px >= 100 && px < 140 && py >= 100 && py < 140,
    )
    expect(legacyPts).toEqual(expected)
    expect({ lo: asn.seed.lo, hi: asn.seed.hi }).toEqual(seedBefore)

    // Full Fists of Fire tier 2 release through S2C 0xA3 leaves caster.seed untouched and drops void points.
    applyUnitSkillEvent113c(world as any, {
      flag: 2,
      skill: 259,
      level: 8,
      caster: asn,
      target: undefined,
      x: 101,
      y: 101,
    })
    expect({ lo: asn.seed.lo, hi: asn.seed.hi }).toEqual(seedBefore)
    const exps = activeMissiles(world, 'fistsoffireexplode')
    expect(exps.map((m) => ({ x: m.x, y: m.y }))).toEqual(expected)
    expect(exps.every((m) => m.skillLevel === 8 && m.missileCreateFlags === 1)).toBe(true)

    // Non-adjacent room target is rejected by 0x6FAB1400 near-room check from (105, 105).
    expect(computeCltDo09DiskScatter0x6FAF1100(world as any, 210, 210, 4, asn.x, asn.y)).toEqual([])
  })

  it('[0x6FB51B10] Non-progressive S2C 0xA3 swaps/restores target and writes [caster+0x28] accurately', () => {
    const world = createWorld(2)
    const dru = addPlayer(world, 1, CLASS.dru, 100, 100)
    const origMon = addMonster(world, 50, 5, 108, 108)
    const evtMon = addMonster(world, 51, 5, 120, 125)
    dru.targetUnit = { unitType: 'monster', id: origMon.id }
    dru.targetX = 108
    dru.targetY = 108
    dru.skillEventParam28 = 0x77

    // Case 1: target == undefined && x == 0 -> leaves path target and [caster+0x28] untouched (0x6FB51BCD -> 0x6FB51BF5).
    applyUnitSkillEvent113c(world as any, {
      flag: 0x33,
      skill: 244,
      level: 5,
      caster: dru,
      target: undefined,
      x: 0,
      y: 99,
    })
    const v1 = activeMissiles(world, 'volcano')
    expect(v1).toHaveLength(1)
    expect([v1[0]!.x, v1[0]!.y]).toEqual([108, 108])
    expect(v1[0]!.cltCountdown).toBe(0x77)

    // Case 2: target != undefined && y != 0 -> swaps targetUnit to evtMon, writes flag & 0xff, then restores.
    applyUnitSkillEvent113c(world as any, {
      flag: 0x45,
      skill: 244,
      level: 5,
      caster: dru,
      target: evtMon,
      x: 120,
      y: 125,
    })
    const v2 = activeMissiles(world, 'volcano')[1]!
    expect([v2.x, v2.y]).toEqual([120, 125])
    expect(v2.cltCountdown).toBe(0x45)
    expect(dru.targetUnit).toEqual({ unitType: 'monster', id: origMon.id })
    expect(dru.skillEventParam28).toBe(0x77)

    // Case 3: target == undefined && x != 0 && y == 0 -> keeps prior target (origMon 108,108), writes [caster+0x28] = x.
    applyUnitSkillEvent113c(world as any, {
      flag: 0x12,
      skill: 244,
      level: 5,
      caster: dru,
      target: undefined,
      x: 0x0badc0de,
      y: 0,
    })
    const v3 = activeMissiles(world, 'volcano')[2]!
    expect([v3.x, v3.y]).toEqual([108, 108])
    expect(v3.cltCountdown).toBe(0x0badc0de)
    expect(dru.targetUnit).toEqual({ unitType: 'monster', id: origMon.id })
    expect(dru.skillEventParam28).toBe(0x77)

    // Case 4: target == undefined && x != 0 && y != 0 -> swaps path coords to (x, y), clears targetUnit, writes flag & 0xff.
    applyUnitSkillEvent113c(world as any, {
      flag: 0x199,
      skill: 244,
      level: 5,
      caster: dru,
      target: undefined,
      x: 140,
      y: 145,
    })
    const v4 = activeMissiles(world, 'volcano')[3]!
    expect([v4.x, v4.y]).toEqual([140, 145])
    expect(v4.cltCountdown).toBe(0x99)
    expect(dru.targetUnit).toEqual({ unitType: 'monster', id: origMon.id })
    expect([dru.targetX, dru.targetY]).toEqual([108, 108])
    expect(dru.skillEventParam28).toBe(0x77)
  })

  it('[0x6FB52950] Progressive S2C 0xA3 writes aurastat1, skips speculative finisher release, and swaps/restores target', () => {
    const world = createWorld(2)
    const asn = addPlayer(world, 1, CLASS.ass, 100, 100)
    const mon = addMonster(world, 60, 5, 104, 100)
    const altMon = addMonster(world, 61, 5, 112, 100)
    asn.targetUnit = { unitType: 'monster', id: mon.id }
    asn.skillEventParam28 = 0x55
    ;(asn as any).chargeCounts = new Map<number, number>([[259, 3], [280, 1]])
    asn.states.add(125)
    asn.states.add(124)

    // Finisher cast start (#0 normal attack and #255 Dragon Talon) must NOT speculatively release charges or strip states.
    startCast(world, asn, 0, mon.x, mon.y, 1)
    startCast(world, asn, 255, mon.x, mon.y, 1)
    expect(activeMissiles(world, 'fistsoffireexplode')).toHaveLength(0)
    expect(activeMissiles(world, 'fistsoffirefirewall')).toHaveLength(0)
    expect(activeMissiles(world, 'royalstrikemeteorcenter')).toHaveLength(0)
    expect(asn.states.has(125)).toBe(true)
    expect(asn.states.has(124)).toBe(true)
    expect((asn as any).chargeCounts.get(259)).toBe(3)

    // S2C 0xA3 with prgstack (#259 FoF charge 3) creates state statlist 125 with aurastat1 (321) = 3 and fires once.
    const ok259 = applyUnitSkillEvent113c(world as any, {
      flag: 3,
      skill: 259,
      level: 6,
      caster: asn,
      target: altMon,
      x: 0xdeadbeef,
      y: 0,
    })
    expect(ok259).toBe(true)
    expect(asn.stats.hasStateStatList(125)).toBe(true)
    const st259 = asn.stats.getStateStats(125)
    expect(st259?.find((s) => s.statId === 321 && (s.param ?? 0) === 0)?.value).toBe(3)
    expect(activeMissiles(world, 'fistsoffireexplode').length).toBeGreaterThan(0)
    expect(activeMissiles(world, 'fistsoffirefirewall').length).toBeGreaterThan(0)
    // Target and [caster+0x28] restored after progressive dispatch.
    expect(asn.targetUnit).toEqual({ unitType: 'monster', id: mon.id })
    expect(asn.skillEventParam28).toBe(0x55)

    // Non-prgstack (#280 Royal Strike charge 1): creates state statlist 124 with aurastat1 (320) = 1.
    const ok280 = applyUnitSkillEvent113c(world as any, {
      flag: 1,
      skill: 280,
      level: 4,
      caster: asn,
      target: mon,
      x: mon.x,
      y: mon.y,
    })
    expect(ok280).toBe(true)
    expect(asn.stats.getStateStats(124)?.find((s) => s.statId === 320)?.value).toBe(1)

    // Null final slot (#274 BoI charge 1, cltPrgFunc[0]=0): creates statlist 126 with stat 322 = 1, sets flags |= 0x40, returns false.
    asn.flags = 0
    expect(
      applyUnitSkillEvent113c(world as any, {
        flag: 1,
        skill: 274,
        level: 2,
        caster: asn,
        target: mon,
        x: mon.x,
        y: mon.y,
      }),
    ).toBe(false)
    expect(asn.stats.getStateStats(126)?.find((s) => s.statId === 322)?.value).toBe(1)
    expect((asn.flags & 0x40) !== 0).toBe(true)
  })

  it('[0x6FB745C0] CltDo[82] Baal Corpse Explode uses Param5+(slvl-1)*Param6, mode 12, and RAND(20) for 0..19 tick delay', () => {
    // slvl <= 0 -> radius = 0 (only corpse at exact caster tile matches).
    const w0 = createWorld(131)
    const baal0 = addMonster(w0, 900, 543, 100, 100)
    addCorpse(w0, 901, 5, 101, 100)
    addCorpse(w0, 902, 5, 100, 100)
    runDo(w0, baal0, 285, 100, 100, 0)
    const d0 = activeMissiles(w0, 'baalcorpseexplodedelay')
    expect(d0).toHaveLength(1)
    expect([d0[0]!.x, d0[0]!.y]).toEqual([100, 100])

    // Mode 0 (dying, not mode 12) and corpses outside radius 40 (e.g. (141, 100) -> distSq 1681 > 1600) are skipped;
    // udead states (1 freeze, 154 recycled, 172 restinpeace, 184 uberminion) are also skipped.
    const world = createWorld(131)
    const baal = addMonster(world, 910, 543, 100, 100)
    const dying = addMonster(world, 911, 5, 105, 100, 0)
    dying.dead = true
    addCorpse(world, 912, 5, 141, 100)
    for (const [idx, st] of [1, 154, 172, 184].entries()) {
      const skipped = addCorpse(world, 920 + idx, 5, 106 + idx, 100)
      skipped.states.add(st)
    }
    // 100 valid corpses inside radius 40: verify exact baseRange (10) + RAND(20) - 10 stream & 0-tick detonation!
    for (let i = 0; i < 100; i += 1) {
      addCorpse(world, 1000 + i, 5, 102 + (i % 10), 102 + Math.floor(i / 10))
    }
    baal.seed.lo = 0x12345678
    baal.seed.hi = 0x9abcdef0
    const refSeed: D2SeedStrc = { lo: baal.seed.lo, hi: baal.seed.hi }
    const expectedDelays: number[] = []
    for (let i = 0; i < 100; i += 1) {
      expectedDelays.push(10 + SEED_RollLimitedRandomNumber(refSeed, 20) - 10)
    }
    expect(expectedDelays.some((d) => d === 0)).toBe(true)

    runDo(world, baal, 285, 100, 100, 1)
    const delays = activeMissiles(world, 'baalcorpseexplodedelay')
    expect(delays).toHaveLength(100)
    expect(delays.map((m) => m.maxTicks)).toEqual(expectedDelays)
    expect(delays.some((m) => m.maxTicks === 0)).toBe(true)
    expect(delays.every((m) => m.missileCreateFlags === 1)).toBe(true)

    // A 0-tick delay missile expires on the very first step and spawns baalcorpseexplodeexpl.
    const zeroDelay = delays.find((m) => m.maxTicks === 0)!
    ;(world as any).stepMissileUnit(zeroDelay)
    expect(activeMissiles(world, 'baalcorpseexplodeexpl').length).toBeGreaterThanOrEqual(1)
  })

  it('[0x6FB785C0] CltSt[18] all 13 curses spawn cursecast aimed toward 0x6FB51340 target with flags=0x20', () => {
    const curses = [66, 71, 72, 76, 77, 81, 82, 86, 87, 91, 212, 309, 310]
    for (const skillId of curses) {
      const world = createWorld(2)
      const nec = addPlayer(world, 1, CLASS.nec, 100, 100)
      nec.direction = 0 // facing south (+y), NOT east (+x)
      startCast(world, nec, skillId, 115, 100, 5)
      const casts = activeMissiles(world, 'cursecast')
      expect(casts, `skill #${skillId}`).toHaveLength(1)
      const cc = casts[0]!
      expect([cc.x, cc.y]).toEqual([100, 100])
      expect([cc.targetX, cc.targetY]).toEqual([115, 100])
      expect(cc.vx ?? 0).toBeGreaterThan(0)
      expect(Math.abs(cc.vy ?? 0)).toBeLessThan(1e-6)
      expect(cc.missileCreateFlags).toBe(0x20)
    }

    // Do fallback without cast start also aims toward target.
    const wDo = createWorld(2)
    const necDo = addPlayer(wDo, 1, CLASS.nec, 100, 100)
    runDo(wDo, necDo, 66, 100, 120, 3)
    const ccDo = activeMissiles(wDo, 'cursecast')[0]!
    expect([ccDo.targetX, ccDo.targetY]).toEqual([100, 120])
    expect(ccDo.vy ?? 0).toBeGreaterThan(0)
    expect(Math.abs(ccDo.vx ?? 0)).toBeLessThan(1e-6)
  })

  it('[0x6FB78710] CltDo[33] Poison Explosion reads usedSkillParams, uses slvl=2 for greenlightmissile, and plays tgtsound fallback', () => {
    const world = createWorld(2)
    const nec = addPlayer(world, 1, CLASS.nec, 100, 100)
    const corpse = addCorpse(world, 200, 5, 108, 104)
    nec.targetUnit = { unitType: 'monster', id: corpse.id }

    // Snapshot via CltSt[21] (stores Param1..3 = (108, 104, 5)), then remove the corpse before Do.
    expect(stOk(world, nec, 83, corpse.x, corpse.y)).toBe(true)
    expect(nec.usedSkillParams).toEqual({ skillId: 83, param1: 108, param2: 104, param3: 5 })
    world.apply({ type: 'UnitRemove', unitType: 1, id: corpse.id })
    expect(world.getUnit('monster', corpse.id)).toBeUndefined()
    world.drainWorldSoundRequests()

    // Execute Do[33] at slvl=20: greenlightmissile (#152 Range=10, LevRange=10) must be 30 ticks (slvl=2), not 210!
    expect(runDo(world, nec, 83, 100, 100, 20)).toBe(true)
    expect((nec.flags & 0x40) !== 0).toBe(true)
    const pce = activeMissiles(world, 'poisoncorpseexplosion')
    expect(pce).toHaveLength(1)
    expect([pce[0]!.x, pce[0]!.y]).toEqual([108, 104])
    expect(pce[0]!.skillLevel).toBe(20)
    expect(pce[0]!.missileCreateFlags).toBe(0x2001)
    const green = activeMissiles(world, 'greenlightmissile')
    expect(green).toHaveLength(1)
    expect(green[0]!.skillLevel).toBe(2)
    expect(green[0]!.maxTicks).toBe(30)
    expect(activeMissiles(world, 'poisonexplosioncloud')).toHaveLength(8)

    // Vanished target -> tgtsound (2458) played directly on the poisoncorpseexplosion missile unit.
    const sounds = world.drainWorldSoundRequests()
    const tgt = sounds.filter((s: any) => s.soundId === 2458)
    expect(tgt).toHaveLength(1)
    expect((tgt[0] as any).unit?.unitType).toBe('missile')
    expect((tgt[0] as any).unit?.id).toBe(pce[0]!.id)
  })

  it('[0x6FB788A0] CltDo[31] Raise Skeleton/Mage spawns only 1 corpseexplosion from Param1/2, clears Param1/2, no bigblood/state 104', () => {
    for (const skillId of [70, 80] as const) {
      const world = createWorld(2)
      const nec = addPlayer(world, 1, CLASS.nec, 100, 100)
      const corpse = addCorpse(world, 300, 5, 109, 107)

      // Without active skill / snapshot -> returns false and spawns 0 missiles (even with corpse nearby).
      expect(runDo(world, nec, skillId, corpse.x, corpse.y, 12)).toBe(false)
      expect(activeMissiles(world)).toHaveLength(0)

      // With active skill snapshot from CltSt[20] -> spawns ONLY 1 corpseexplosion at (109, 107), clears Param1/2.
      nec.targetUnit = { unitType: 'monster', id: corpse.id }
      expect(stOk(world, nec, skillId, corpse.x, corpse.y)).toBe(true)
      expect(runDo(world, nec, skillId, 150, 150, 12)).toBe(true)
      const spawned = activeMissiles(world)
      expect(spawned).toHaveLength(1)
      expect(spawned[0]!.missileKey).toBe('corpseexplosion')
      expect([spawned[0]!.x, spawned[0]!.y]).toEqual([109, 107])
      expect(spawned[0]!.skillLevel).toBe(12)
      expect(spawned[0]!.missileCreateFlags).toBe(0x2001)
      expect(corpse.states.has(104)).toBe(false)
      expect(nec.usedSkillParams?.param1).toBe(0)
      expect(nec.usedSkillParams?.param2).toBe(0)

      // Re-running with cleared Param1/2 (both 0) returns true (0x6FB78969) and spawns 0 additional missiles.
      expect(runDo(world, nec, skillId, corpse.x, corpse.y, 12)).toBe(true)
      expect(activeMissiles(world)).toHaveLength(1)
    }
  })

  it('[0x6FB78980] CltSt[19] SpawnBoneCastOffset spawns bonecast at 2-subtile forward offset with (5*dx, 5*dy) and flags=3', () => {
    for (const skillId of [67, 84] as const) {
      const world = createWorld(2)
      const nec = addPlayer(world, 1, CLASS.nec, 100, 100)
      // Diagonal cast (dx=10, dy=6): d = #10080 = 10 + 3 = 13 -> trunc(20/13)=1, trunc(12/13)=0 -> (101, 100).
      const d = d2OctagonalDistance0x6FDCF5E0(100, 100, 110, 106)
      expect(d).toBe(13)
      startCast(world, nec, skillId, 110, 106, 5)
      const bc = activeMissiles(world, 'bonecast')
      expect(bc).toHaveLength(1)
      expect([bc[0]!.x, bc[0]!.y]).toEqual([101, 100])
      expect([bc[0]!.targetX, bc[0]!.targetY]).toEqual([101 + 50, 100 + 30])
      expect(bc[0]!.missileCreateFlags).toBe(3)
      expect(bc[0]!.direction).toBe(dir64FromPoints(100, 100, 110, 106, 0) & 0x3f)
    }

    // Cardinal east (dx=10, dy=0) via Do fallback -> (102, 100) with target (152, 100).
    const wDo = createWorld(2)
    const necDo = addPlayer(wDo, 1, CLASS.nec, 100, 100)
    runDo(wDo, necDo, 84, 110, 100, 5)
    const bcDo = activeMissiles(wDo, 'bonecast')[0]!
    expect([bcDo.x, bcDo.y]).toEqual([102, 100])
    expect([bcDo.targetX, bcDo.targetY]).toEqual([152, 100])
  })

  it('[0x6FB78B40] CltDo[30] attaches unconditional expanding red dynamic light to cursecenter (clamped to 18); Mind Blast does not', () => {
    const world = createWorld(2)
    const nec = addPlayer(world, 1, CLASS.nec, 100, 100)
    // Weaken (#72) slvl 1: aurarange = 9 -> nVisualRadius = 6.
    runDo(world, nec, 72, 110, 105, 1)
    expect((nec.flags & 0x40) !== 0).toBe(true)
    const cc1 = activeMissiles(world, 'cursecenter')[0]!
    expect(cc1.missileLight).toEqual({ radius: 1, targetRadius: 6, red: 255, green: 0, blue: 0 })
    const draw1 = buildSceneDrawables([
      {
        kind: 'missile',
        id: cc1.id,
        classId: cc1.classId,
        missileKey: cc1.missileKey,
        x: cc1.x,
        y: cc1.y,
        missileLight: cc1.missileLight,
      },
    ])
    expect(draw1.lightEmitters).toHaveLength(1)
    expect(draw1.lightEmitters[0]).toMatchObject({
      unitType: 3,
      unitId: cc1.id,
      slot: 'unit',
      lightType: 1,
      radius: 1,
      targetRadius: 6,
      red: 255,
      green: 0,
      blue: 0,
      fadeOnRemove: true,
    })
    expect(draw1.lightEmitters[0]!.requiresHighQuality).toBeUndefined()

    // High-level Weaken (#72) slvl 20: nVisualRadius = 25 -> clamped to 18 (0x12) by 0x6FB58BE0.
    expect(createCurseCenterLight0x6FB78C49(25).targetRadius).toBe(18)
    runDo(world, nec, 72, 112, 105, 20)
    const cc20 = activeMissiles(world, 'cursecenter')[1]!
    expect(cc20.missileLight?.targetRadius).toBe(18)

    // Sibling Mind Blast (#273, CltDo[8] 0x6FAF1290): does NOT attach a custom missileLight.
    const asn = addPlayer(world, 2, CLASS.ass, 100, 100)
    runDo(world, asn, 273, 110, 100, 5)
    const mb = activeMissiles(world, 'mindblast center')[0]!
    expect(mb.missileLight).toBeUndefined()
  })

  it('[0x6FB794E0] CltDo[91] Volcano spawns 0 missiles on Do, spawns pair on S2C 0xA3 in order, and propagates [caster+0x28] into TargetX', () => {
    const world = createWorld(2)
    const dru = addPlayer(world, 1, CLASS.dru, 100, 100)
    dru.targetX = 112
    dru.targetY = 108

    // Cast start / Do must NOT spawn volcano missiles (Skills.txt #244 has blank cltdofunc).
    expect(runDo(world, dru, 244, 112, 108, 7)).toBe(true)
    expect(activeMissiles(world, 'volcano')).toHaveLength(0)
    expect(activeMissiles(world, 'volcano overlay fire')).toHaveLength(0)

    // S2C 0xA3 carrying x = 0x55aa1234, y = 0 propagates seed into volcano.cltCountdown (TargetX).
    world.apply({
      type: 'UnitSkillEvent',
      flag: 0,
      skill: 244,
      level: 7,
      caster: { rawUnitType: 0, id: dru.id },
      target: { rawUnitType: 6, id: 0xffffffff },
      x: 0x55aa1234,
      y: 0,
    })
    const spawned = activeMissiles(world)
    expect(spawned.map((m) => m.missileKey)).toEqual(['volcano overlay fire', 'volcano'])
    expect([spawned[0]!.x, spawned[0]!.y]).toEqual([112, 108])
    expect([spawned[1]!.x, spawned[1]!.y]).toEqual([112, 108])
    expect(spawned[0]!.missileCreateFlags).toBe(1)
    expect(spawned[1]!.missileCreateFlags).toBe(1)
    expect(spawned[1]!.skillLevel).toBe(7)
    expect(spawned[1]!.cltCountdown).toBe(0x55aa1234)
    expect(dru.skillEventParam28).toBeUndefined()
  })

  it('[0x6FD6FC70] removing the primary active arm weapon promotes the other arm item GUID instead of -1', () => {
    const rightItem = { id: 101, code: 'jav' } as ItemData
    const leftItem = { id: 202, code: 'tax' } as ItemData
    // Direct helper: removing right arm (bodyLoc 4) with usable item in left arm -> otherArm.id (202).
    expect(updateWeaponGuidOnRemoval0x6FD6FC70(101, rightItem, 4, leftItem)).toBe(202)
    // Symmetric: removing left arm (bodyLoc 5) when it owns weaponGuid -> otherArm.id (101).
    expect(updateWeaponGuidOnRemoval0x6FD6FC70(202, leftItem, 5, rightItem)).toBe(101)
    // Removing the sole arm weapon -> -1.
    expect(updateWeaponGuidOnRemoval0x6FD6FC70(101, rightItem, 4, undefined)).toBe(-1)

    // ArmSlotMap lifecycle: insert 4 then 5 (weaponGuid = 101), delete 4 -> 202, delete 5 -> -1.
    const slots = new ArmSlotMap()
    slots.set(4, rightItem)
    slots.set(5, leftItem)
    expect(slots.weaponGuid).toBe(101)
    expect(slots.delete(4)).toBe(true)
    expect(slots.weaponGuid).toBe(202)
    expect(slots.delete(5)).toBe(true)
    expect(slots.weaponGuid).toBe(-1)
  })

  it('[0x6FB08070] C3d 0x40 (UNITFLAG_SKSRVDOFUNC) writes route to NpcMotionUnit.dwFlags on Champion monsters without setting Ghostly (MonUMod 36)', () => {
    const world = createWorld(108, 1)
    const player = addPlayer(world, 1, CLASS.sor, 110, 100)
    const cases: ReadonlyArray<{ readonly id: number; readonly hcIdx: number; readonly skillId: number }> = [
      { id: 9101, hcIdx: 305, skillId: 196 }, // fingermage2 -> FingerMageSpider (CltDo[57])
      { id: 9102, hcIdx: 312, skillId: 211 }, // doomknight3 -> MonBoneSpirit (CltDo[18])
      { id: 9103, hcIdx: 312, skillId: 212 }, // doomknight3 -> MonCurseCast (CltDo[30])
      { id: 9104, hcIdx: 508, skillId: 309 }, // succubuswitch -> Defense Curse (CltDo[30])
    ]
    for (const c of cases) {
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: c.id, classId: c.hcIdx, x: 100, y: 100, mode: 1, lifePct: 100, flags: 0x0c, isChampion: true },
      })
      const mon = world.getUnit('monster', c.id)!
      expect(mon.flags).toBe(0x0c)
      expect(mon.isChampion).toBe(true)
      mon.targetUnit = { unitType: 'player', id: player.id }
      const npc = world.npcMotion.getUnit(mon.id)!
      npc.dwFlags = (npc.dwFlags & ~0x40) >>> 0
      expect(clientUnitToMonsterTargetInfo(mon, 0).rank).toBe('champion')
      expect(clientUnitToMonsterTargetInfo(mon, 0).modifiers).not.toContain('ghostly')

      expect(runDo(world, mon, c.skillId, player.x, player.y, 4)).toBe(true)
      expect(npc.dwFlags & 0x40).toBe(0x40)
      expect(mon.flags).toBe(0x0c)
      expect(clientUnitToMonsterTargetInfo(mon, 0).modifiers).not.toContain('ghostly')
    }

    // Player casters still receive UNITFLAG_SKSRVDOFUNC (0x40) on ClientUnit.flags.
    const nec = addPlayer(world, 2, CLASS.nec, 95, 100)
    nec.flags = (nec.flags & ~0x40) >>> 0
    expect(runDo(world, nec, 66, 110, 100, 1)).toBe(true)
    expect(nec.flags & 0x40).toBe(0x40)

    const ama = addPlayer(world, 3, CLASS.ama, 95, 102)
    ama.flags = (ama.flags & ~0x40) >>> 0
    expect(runDo(world, ama, 22, 110, 100, 1)).toBe(true)
    expect(ama.flags & 0x40).toBe(0x40)

    // Live UnitAssign + SkillCast #196 + 30 ticks keeps Champion fingermage2 non-Ghostly.
    const liveWorld = createWorld(108, 1)
    const target = addPlayer(liveWorld, 1, CLASS.sor, 110, 100)
    liveWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 9201, classId: 305, x: 100, y: 100, mode: 1, lifePct: 100, flags: 0x0c, isChampion: true },
    })
    const liveMage = liveWorld.getUnit('monster', 9201)!
    expect(liveMage.flags).toBe(0x0c)
    expect(liveMage.isChampion).toBe(true)
    expect(clientUnitToMonsterTargetInfo(liveMage, 0).modifiers).not.toContain('ghostly')
    liveWorld.apply(
      { type: 'SkillCast', caster: { unitType: 'monster', id: 9201 }, skill: 196, level: 4, target: { unitType: 'player', id: target.id } },
      1000,
    )
    let sawSpider = false
    for (let i = 1; i <= 30; i++) {
      liveWorld.tick(40, 1000 + i * 40)
      if (activeMissiles(liveWorld, 'fingermagespider').length > 0) sawSpider = true
    }
    expect(sawSpider).toBe(true)
    expect(liveMage.flags).toBe(0x0c)
    expect(clientUnitToMonsterTargetInfo(liveMage, 0).modifiers).not.toContain('ghostly')
  })

  it('[#2215] legacy 0x40 / dwFlags writes preserve non-Ghostly and Ghostly Champion fTypeFlag across all monster-reachable paths', () => {
    const world = createWorld(108, 1)
    const player = addPlayer(world, 1, CLASS.sor, 110, 100)

    // 1) Non-Ghostly Champion (0x0c) stays 0x0c when casting #202, #336, #283 Imp Fireball, and triggered skill.
    for (const [id, hcIdx, skillId] of [
      [9301, 271, 202],
      [9302, 271, 336],
      [9303, 453, 283],
    ] as const) {
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id, classId: hcIdx, x: 100, y: 100, mode: 1, lifePct: 100, flags: 0x0c, isChampion: true },
      })
      const mon = world.getUnit('monster', id)!
      const npc = world.npcMotion.getUnit(id)!
      npc.dwFlags = (npc.dwFlags & ~0x40) >>> 0
      runDo(world, mon, skillId, player.x, player.y, 3)
      expect(npc.dwFlags & 0x40).toBe(0x40)
      expect(mon.flags).toBe(0x0c)
      expect(clientUnitToMonsterTargetInfo(mon, 0).modifiers).not.toContain('ghostly')
    }

    // 2) Ghostly Champion (0x4c) keeps Ghostly bit 0x40 across NpcCancel (& ~0x40 | 0x02) without gaining SuperUnique bit 0x02.
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 9304, classId: 305, x: 102, y: 100, mode: 1, lifePct: 100, flags: 0x4c, isChampion: true },
    })
    const ghostly = world.getUnit('monster', 9304)!
    const ghostlyNpc = world.npcMotion.getUnit(9304)!
    ghostlyNpc.dwFlags = (ghostlyNpc.dwFlags | 0x40) >>> 0
    expect(clientUnitToMonsterTargetInfo(ghostly, 0).modifiers).toContain('ghostly')
    world.noteOutgoingCommand({ type: 'NpcCancel', target: { unitType: 1, id: 9304 }, npcId: 9304 })
    expect(ghostlyNpc.dwFlags & 0x40).toBe(0)
    expect(ghostlyNpc.dwFlags & 0x02).toBe(0x02)
    expect(ghostly.flags).toBe(0x4c)
    expect(clientUnitToMonsterTargetInfo(ghostly, 0).rank).toBe('champion')
    expect(clientUnitToMonsterTargetInfo(ghostly, 0).modifiers).toContain('ghostly')

    // 3) Ghostly Champion (0x4c) keeps 0x40 across StateSet(96) revive while npc.dwFlags clears 0x40 and sets 0x80000000.
    ghostlyNpc.dwFlags = (ghostlyNpc.dwFlags | 0x40) >>> 0
    world.apply({ type: 'StateSet', unit: { unitType: 'monster', id: 9304 }, state: 96 } as any)
    expect(ghostlyNpc.dwFlags & 0x40).toBe(0)
    expect((ghostlyNpc.dwFlags & 0x80000000) >>> 0).toBe(0x80000000)
    expect(ghostly.flags).toBe(0x4c)
  })
})

/** Unit id a homing missile is currently locked on. */
function lockedId(missile: ClientUnit): number | undefined {
  return (missile as { homingTarget?: { id: number } }).homingTarget?.id
}

/** Runs `fn` and returns the key of the first missile it spawned. */
function activeKeyAfter(world: ClientWorld, fn: () => unknown): string {
  const before = new Set(activeMissiles(world).map((m) => m.id))
  fn()
  const spawned = activeMissiles(world).find((m) => !before.has(m.id))
  expect(spawned).toBeDefined()
  return spawned!.missileKey!
}
