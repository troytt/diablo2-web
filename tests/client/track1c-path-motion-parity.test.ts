import { describe, expect, it } from 'vitest'
import {
  COLLIDE_DOOR,
  COLLIDE_MISSILE_BARRIER,
  COLLIDE_NO_PATH,
  COLLIDE_OBJECT,
  COLLIDE_PLAYER,
  COLLIDE_WALL,
  D2Common_10399_AtSubtiles,
  PATH_ComputePathChargedBolt_6FDB6AA0,
  PATH_ComputePathBlessedHammer_6FDB6920,
  getMissileTerrainCollisionMask113c,
  toSubTileInt,
} from '../../src/common/path/index.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber, type D2SeedStrc } from '../../src/common/rng/d2-rng.ts'
import * as weaponCombatMeta from '../../src/common/skills/weapon-combat-meta.ts'
import {
  computeUnitSizeAdjustedDistance,
  hasMeleeLineOfSight113c,
  isInMeleeRange113c,
} from '../../src/common/skills/weapon-combat-meta.ts'
import { buildIsoMapScene } from '../../src/common/world/d2map.ts'
import { isObjectInInteractRange113c } from '../../src/common/world/objects-meta.ts'
import { subTileFlagsOf, type Dt1, type Dt1Tile } from '../../src/common/formats/dt1.ts'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { LogicClock } from '../../src/client/loop/logic-clock.ts'
import { MotionSmoothing } from '../../src/client/loop/motion-smoothing.ts'
import { SceneMotionSmoother } from '../../src/client/loop/scene-motion-smoothing.ts'
import type { LevelView } from '../../src/client/map/level-view.ts'
import { RemoteEntityInterpolator } from '../../src/client/motion/interpolate.ts'
import { computeAnimStatBonus113c, NpcMotion } from '../../src/client/motion/npc-motion.ts'
import { OutboundRateLimiter } from '../../src/client/session/rate-limiter.ts'
import {
  isSubTileBlockedInView,
  isSubTileMissileBlockedInView,
} from '../../src/client/session/session-level-navigation.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  checkMissileSpawnCollision0x6FB51410,
  checkSkillLineOfSight0x6FB51D2E,
  isUnitInMeleeRange0x6FD826C0,
} from '../../src/client/world/skill-targeting-113c.ts'
import { computeWhirlwindPath0x6FB77370 } from '../../src/client/world/world-skill-missiles.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import type { ClientCommand } from '../../src/netproto/index.ts'
import { STAT_VELOCITYPERCENT } from '../../src/common/units/char-anim-speed.ts'

describe('Track 1C: Pathfinding, Collision, Motion & Missile 1.13c Parity', () => {
  it('M-P0-1: removes DIST_TABLE_6FDD3200 and delegates computeUnitSizeAdjustedDistance to D2Common_10399_AtSubtiles', () => {
    expect('DIST_TABLE_6FDD3200' in weaponCombatMeta).toBe(false)
    expect(computeUnitSizeAdjustedDistance(0, 0, 2, 3, 0, 2)).toBe(0)
    expect(computeUnitSizeAdjustedDistance(0, 0, 2, 7, 0, 2)).toBe(8)
    expect(computeUnitSizeAdjustedDistance(0, 0, 2, 7, 7, 2)).toBe(11)
    expect(computeUnitSizeAdjustedDistance(0, 0, 1, 1, 0, 2)).toBe(0)
    expect(computeUnitSizeAdjustedDistance(0, 0, 2, 10, 0, 2)).toBe(16)
    expect(computeUnitSizeAdjustedDistance(9.9, 0, 2, 10, 0, 2)).toBe(
      D2Common_10399_AtSubtiles(10, 0, 2, 10, 0, 2),
    )
    expect(toSubTileInt(9.9)).toBe(10)
  })

  it('M-P0-2 & M-P1-6: melee range early-returns on dist<=0, uses integer extraRangeAdder, Tentacle fallthrough, axis-gated LOS & 0x0804 mask', () => {
    // dist <= 0 returns true even when blocked callback returns true
    expect(isInMeleeRange113c(10, 10, 2, 11, 10, 2, 0, 0, () => true)).toBe(true)
    // Integer extraRangeAdder = 5 (not collapsed to bool 1) extends maxDist to 6
    // dx=6, dy=0, size 2/2 -> UNIT_DISTANCE_TABLE[6] = 6
    expect(computeUnitSizeAdjustedDistance(0, 0, 2, 6, 0, 2)).toBe(6)
    expect(isInMeleeRange113c(0, 0, 2, 6, 0, 2, 0, 4, null)).toBe(false)
    expect(isInMeleeRange113c(0, 0, 2, 6, 0, 2, 0, 5, null)).toBe(true)
    // Tentacle (258) falls through when dist >= adder + 8 (8) if dist <= maxDist (extraRangeAdder = 10)
    expect(isInMeleeRange113c(0, 0, 2, 7, 0, 2, 0, 10, null, 258)).toBe(true)
    // Tentacle blocked by LOS when falling through beyond adder + 8
    expect(isInMeleeRange113c(0, 0, 2, 7, 0, 2, 0, 10, () => true, 258)).toBe(false)
    // Axis-gated shrink: (0,0) -> (5,1) with sizes 2/2 only shrinks X -> (2,0) -> (3,1);
    // (2,2) and (3,-1) must NOT be queried (old bug inverted Y).
    const queried: string[] = []
    hasMeleeLineOfSight113c(0, 0, 2, 5, 1, 2, (x, y) => {
      queried.push(`${x},${y}`)
      return false
    })
    expect(queried).not.toContain('2,2')
    expect(queried).not.toContain('3,-1')
    // dx + dy < s1 + s2 returns true immediately without querying
    let calls = 0
    expect(hasMeleeLineOfSight113c(0, 0, 2, 2, 1, 2, () => { calls++; return true })).toBe(true)
    expect(calls).toBe(0)

    // isUnitInMeleeRange0x6FD826C0 queries strictly 0x0804 (ignores 0x0001 water & 0x0400 rock)
    const world = new ClientWorld()
    world.setCollisionWordReader((x, y) => (x === 103 && y === 100 ? COLLIDE_WALL | COLLIDE_OBJECT : 0))
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 4, x: 100, y: 100, mode: 1 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 2, classId: 0, x: 105, y: 100, mode: 1, lifePct: 128 } })
    const p = world.getUnit('player', 1)!
    const m = world.getUnit('monster', 2)!
    // dx=5 -> dist=4; with rangeBonus=3, maxDist=4
    expect(isUnitInMeleeRange0x6FD826C0(world as any, p, m, 3)).toBe(true)
    expect(isUnitInMeleeRange0x6FD826C0(world as any, p, m, 2)).toBe(false)
    // Closed door (0x0800) blocks melee LOS
    world.setCollisionWordReader((x, y) => (x === 103 && y === 100 ? COLLIDE_DOOR : 0))
    expect(isUnitInMeleeRange0x6FD826C0(world as any, p, m, 3)).toBe(false)
  })

  it('M-P1-2: checkSkillLineOfSight0x6FB51D2E & checkMissileSpawnCollision0x6FB51410 query exact masks', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 1, x: 100, y: 100, mode: 1 } })
    const caster = world.getUnit('player', 1)!

    // Door (0x0800) does NOT block LineOfSight=1 (0x0004), DOES block LineOfSight=4 (0x0804)
    world.setCollisionWordReader((x, y) => (x === 105 && y === 100 ? COLLIDE_DOOR : 0))
    expect(checkSkillLineOfSight0x6FB51D2E(world as any, caster, 110, 100, 36, 1)).toBe(true)
    expect(checkSkillLineOfSight0x6FB51D2E(world as any, caster, 110, 100, 36, 4)).toBe(false)

    // Wall (0x0001) does NOT block LineOfSight=3 (0x0180), COLLIDE_PLAYER (0x0080) DOES
    world.setCollisionWordReader((x, y) => (x === 105 && y === 100 ? COLLIDE_WALL : 0))
    expect(checkSkillLineOfSight0x6FB51D2E(world as any, caster, 110, 100, 36, 3)).toBe(true)
    world.setCollisionWordReader((x, y) => (x === 105 && y === 100 ? COLLIDE_PLAYER : 0))
    expect(checkSkillLineOfSight0x6FB51D2E(world as any, caster, 110, 100, 36, 3)).toBe(false)

    // Missile spawn collision checks strictly 0x0005 (not 0x0400 object, 0x0800 door, or 0x0008 noplayer)
    world.setCollisionWordReader(() => COLLIDE_OBJECT | COLLIDE_DOOR | 0x0008)
    expect(checkMissileSpawnCollision0x6FB51410(world as any, 105, 105, 1)).toBe(true)
    world.setCollisionWordReader(() => COLLIDE_WALL)
    expect(checkMissileSpawnCollision0x6FB51410(world as any, 105, 105, 1)).toBe(false)
    world.setCollisionWordReader(() => COLLIDE_MISSILE_BARRIER)
    expect(checkMissileSpawnCollision0x6FB51410(world as any, 105, 105, 1)).toBe(false)
  })

  it('M-P0-3, M-P0-9 & M-P2-8: no synthetic room pollution on 0x0004, Wraith pattern 5 preserved, static PathUnit cached', () => {
    const world = new ClientWorld()
    world.setCollisionWordReader((x, y) => (x === 105 && y === 100 ? COLLIDE_MISSILE_BARRIER : 0))
    // Querying 0x0004-only tile must NOT create synthetic rooms or promote 0x0004 -> 0x0001
    expect(world.getSubTileCollisionWord113c(105, 100)).toBe(COLLIDE_MISSILE_BARRIER)
    expect(world.npcMotion.hasExplicitRooms()).toBe(false)

    // Static PathUnit caching & real Objects.txt fields (classId 15: Cathedral Door)
    world.apply({ type: 'UnitAssign', unit: { unitType: 2, id: 77, classId: 15, x: 50, y: 50, mode: 0 } })
    const pu1 = world.resolvePathUnitForNpcMotion(2, 77)
    const pu2 = world.resolvePathUnitForNpcMotion(2, 77)
    expect(pu1).not.toBeNull()
    expect(pu2).toBe(pu1)
    expect(pu1!.objectTxt?.blocksVis).toBe(true)
    expect(pu1!.objectTxt?.blockMissile).toBe(true)

    // Wraith (classId 38, baseId 38) preserves dwCollisionPattern = 5 on living command
    const npc = new NpcMotion({})
    const wraith = npc.spawnMonster({ unitId: 9, classId: 38, x: 40, y: 40, mode: 1 })
    expect(wraith.pDynamicPath?.dwCollisionPattern).toBe(5)
    npc.enqueueCommand(9, { opcode: 0x67, cmd: 0x01, s: [42, 40, 0, 0, 0, 0, null] })
    npc.tick()
    expect(wraith.pDynamicPath?.dwCollisionPattern).toBe(5)

    // M-P2-8: computeAnimStatBonus113c handles negative values and guards base + v === 0
    expect(computeAnimStatBonus113c(150, -50)).toBe(-75)
    expect(computeAnimStatBonus113c(150, -150)).toBe(0)
    expect(computeAnimStatBonus113c(150, 0)).toBe(0)
  })

  it('M-P0-4: getSelfMoveVelocityModifiers reads _self.stats, avoids double-counting, ignores stat 150, omits uninitialized stamina', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 1, x: 100, y: 100, mode: 1 } })
    const selfUnit = world.getUnit('player', 1)!
    // Stamina not initialized -> omitted (undefined)
    expect(world.getSelfMoveVelocityModifiers().staminaExhausted).toBeUndefined()
    // Stat 150 (item_slow, attacker stat) must NOT slow self
    selfUnit.stats.set(150, -50)
    expect(world.getSelfMoveVelocityModifiers().slowPercent).toBe(0)
    // Self stats buff (+30) is read when unit.stats is untouched (base 100)
    world.self.stats.set(STAT_VELOCITYPERCENT, 100, 0)
    world.self.stats.setStateStats(49, [{ statId: STAT_VELOCITYPERCENT, value: 30, param: 0 }])
    expect(world.getSelfMoveVelocityModifiers().skillVelocityPercent).toBe(30)
    // Explicit unit.velocityPercent = 120 is total stat 67 -> +20 delta (not +120)
    selfUnit.velocityPercent = 120
    expect(world.getSelfMoveVelocityModifiers().skillVelocityPercent).toBe(20)
    // While in run mode (3), explicit unit.velocityPercent = 150 already contains +50 run bonus -> 0 extra delta
    selfUnit.mode = 3
    selfUnit.velocityPercent = 150
    const rnMods = world.getSelfMoveVelocityModifiers()
    expect(rnMods.skillVelocityPercent).toBe(0)
    expect(rnMods.slowPercent).toBe(0)
    expect(rnMods.armorSpeedPenaltyPercent).toBe(0)
  })

  it('M-P0-5, M-P1-3 & M-P1-12: 0x0004 not walk-blocking, 0x0800 not missile-blocking, pattern-1 checker, per-bit clear preserves wall, no DT1 COLLIDE_DOOR', () => {
    const view = {
      subOriginX: 0,
      subOriginY: 0,
      subWidth: 10,
      subHeight: 10,
      collision: new Uint16Array(100),
      blocked: new Uint8Array(100),
      walkable: new Uint8Array(100).fill(1),
    } as unknown as LevelView
    view.collision[5] = COLLIDE_MISSILE_BARRIER
    view.collision[6] = COLLIDE_DOOR
    expect(isSubTileBlockedInView(view, 5, 0)).toBe(false)
    expect(isSubTileMissileBlockedInView(view, 6, 0, 3)).toBe(false)
    expect(isSubTileMissileBlockedInView(view, 6, 0, 8)).toBe(false)
    expect(getMissileTerrainCollisionMask113c(0)).toBe(0)
    expect(getMissileTerrainCollisionMask113c(4)).toBe(0)
    expect(getMissileTerrainCollisionMask113c(7)).toBe(0)
    expect(getMissileTerrainCollisionMask113c(3)).toBe(COLLIDE_MISSILE_BARRIER)
    expect(getMissileTerrainCollisionMask113c(8)).toBe(COLLIDE_WALL | COLLIDE_MISSILE_BARRIER)

    // Per-bit clear override clears COLLIDE_DOOR without erasing COLLIDE_WALL
    const world = new ClientWorld()
    world.setCollisionWordReader(() => COLLIDE_DOOR | COLLIDE_WALL)
    world.setSubTileClearBits113c(10, 10, COLLIDE_DOOR)
    expect(world.getSubTileCollisionWord113c(10, 10)).toBe(COLLIDE_WALL)
    expect(world.isSubTileBlocked(10, 10)).toBe(true)

    // Pattern-1 checks 5-cell '+' cross and excludes self/target 0x1000
    world.setCollisionWordReader((x, y) => (x === 21 && y === 20 ? COLLIDE_WALL : 0))
    expect(world.isSubTileBlockedForPlayerPattern1(20, 20)).toBe(true)
    world.setCollisionWordReader((x, y) => (x === 20 && y === 20 ? COLLIDE_NO_PATH : 0))
    expect(world.isSubTileBlockedForPlayerPattern1(20, 20, 20, 20)).toBe(false)

    // M-P1-12: buildIsoMapScene does not inject COLLIDE_DOOR on LEFT_DOOR_WALL_TYPE (8)
    const doorTile: Dt1Tile = {
      direction: 0,
      roofHeight: 0,
      materialFlags: 0,
      height: 0,
      width: 160,
      type: 8,
      style: 1,
      sequence: 0,
      rarityFrameIndex: 1,
      animated: 0,
      subTileFlags: Array.from({ length: 25 }, () => subTileFlagsOf(0x01)),
      minBlockY: 0,
      bitmapHeight: 80,
      blocks: [],
    } as unknown as Dt1Tile
    const floorTile: Dt1Tile = {
      ...doorTile,
      type: 0,
      style: 0,
      subTileFlags: Array.from({ length: 25 }, () => subTileFlagsOf(0x00)),
    } as unknown as Dt1Tile
    const dt1: Dt1 = { versionMajor: 7, versionMinor: 6, warnings: [], tiles: [doorTile, floorTile] }
    const scene = buildIsoMapScene(
      {
        version: 18,
        width: 1,
        height: 1,
        act: 0,
        substitutionType: 0,
        wallLayers: 1,
        floorLayers: 1,
        objects: [],
        npcPathOffset: null,
        cells: [[{
          floors: [{ prop1: 1, sequence: 0, unknown1: 0, style: 0, unknown2: 0, hidden: false }],
          walls: [{ prop1: 1, sequence: 0, unknown1: 0, style: 1, unknown2: 0, type: 8, hidden: false, collisionFlags: 0 }],
          shadows: [],
          substitutions: [],
        }]] as any,
      },
      [dt1],
    )
    expect((scene.collisionMasks![0]! & COLLIDE_DOOR)).toBe(0)
  })

  it('M-P0-6, M-P0-7, M-P1-7 & M-P2-4: pure computeLocalPath, no null-view straight fallback, bridge mode gating, raw SizeX/Y & chase threshold > 5', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 4, x: 10, y: 10, mode: 1 } })
    const predictor = new LocalMovementPredictor({ initialX: 10, initialY: 10 })
    const sent: ClientCommand[] = []
    const hudManager = new HudManager()
    const hudModel = new HudModel({ world, hudManager, onCommand: (c) => sent.push(c) })
    const mapper = new CommandMapper({
      world,
      hudManager,
      hudModel,
      predictor,
      rateLimiter: new OutboundRateLimiter(),
      camera: {
        subtileToScreen: (x: number, y: number) => ({ x, y }),
        screenToSubtile: (x: number, y: number) => ({ x, y }),
        update: () => {},
      } as any,
      sendCommand: (c) => sent.push(c),
    })

    // Null levelView must NOT return a straight-line fallback
    expect(mapper.computeLocalPath(20, 10, true)).toEqual([])
    expect(predictor.getSnapshot().moving).toBe(false)

    // isObjectInInteractRange113c uses D2Common_10399_AtSubtiles === 0 early return and raw SizeX/Y (classId 565 has SizeX/Y=0)
    expect(isObjectInInteractRange113c(10, 10, 2, 10, 10, 565)).toBe(true)
    expect(isObjectInInteractRange113c(13, 10, 2, 10, 10, 565)).toBe(false)

    // syncPendingMeleeChasePath only repaths when target moved > 5 sub-tiles
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 50, classId: 0, x: 30, y: 10, mode: 1, lifePct: 128 } })
    const mon = world.getUnit('monster', 50)!
    ;(world as any)._pendingMeleeAttack = { skillId: 0, hand: 'left', target: { unitType: 1, id: 50 }, startedAtMs: 0 }
    predictor.setPath([{ x: 10, y: 10 }, { x: 29, y: 10 }], true)
    ;(mapper as any).lastMeleeChaseTargetPos = { unitType: 1, id: 50, x: 30, y: 10 }
    mon.x = 34 // |dx| = 4 <= 5 -> should NOT repath
    mapper.syncPendingMeleeChasePath()
    expect((mapper as any).lastMeleeChaseTargetPos.x).toBe(30)
    mon.x = 36 // |dx| = 6 > 5 -> SHOULD repath
    mapper.syncPendingMeleeChasePath()
    expect((mapper as any).lastMeleeChaseTargetPos.x).toBe(36)
  })

  it('M-P0-8, M-P1-8 & M-P2-6: 0x10 missing target does not mark dead, stopEntity updates speed, MotionSmoothing keeps pd2 default and snaps on teleport/jump', () => {
    const session = new OnlineSession()
    session.world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 1, x: 10, y: 10, mode: 1 } })
    session.handleServerEvent({ type: 'UnitAssign', unit: { unitType: 0, id: 2, classId: 1, x: 20, y: 20, mode: 1 } } as any)
    session.handleServerEvent({
      type: 'UnitMove',
      source: 0x10,
      unitType: 0,
      id: 2,
      moveType: 0x00,
      target: { unitType: 1, id: 99999 },
    } as any)
    const after = session.interpolator.getEntityState(0, 2)
    expect(after?.dead).toBeFalsy()
    const resumed = session.interpolator.startMove({ unitType: 0, unitId: 2, targetX: 30, targetY: 20, running: true })
    expect(resumed.moving).toBe(true)
    session.destroy()

    // stopEntity updates speedSubTilesPerSec when running flips
    const interp = new RemoteEntityInterpolator()
    interp.startMove({ unitType: 0, unitId: 5, currentX: 10, currentY: 10, targetX: 12, targetY: 10, running: false })
    const walkSpeed = interp.getEntityState(0, 5)!.speedSubTilesPerSec
    interp.stopEntity({ unitType: 0, unitId: 5, x: 18, y: 10 })
    const runCatchUpSpeed = interp.getEntityState(0, 5)!.speedSubTilesPerSec
    expect(runCatchUpSpeed).toBeGreaterThan(walkSpeed)

    // MotionSmoothing defaults to 'pd2', snaps on large jump and explicit snappedUnitKeys
    const clock = new LogicClock(0)
    const smoothing = new MotionSmoothing()
    expect(smoothing.isEnabled()).toBe(true)
    const smoother = new SceneMotionSmoother(smoothing, clock)
    smoother.beginFrame(20) // alpha = 0.5
    const mkState = (tick: number, px: number, ux: number, snappedUnitKeys?: Set<string>) => ({
      tick,
      levelId: 2,
      playerUnitId: 1,
      playerSubX: px,
      playerSubY: 10,
      ambient: null,
      units: [{ kind: 'player', id: 2, x: ux, y: 10 } as any],
      ...(snappedUnitKeys ? { snappedUnitKeys } : {}),
    })
    smoother.apply(mkState(1, 10, 20) as any)
    // Large jump (> 12 sub-tiles) snaps player instead of lerping to 30
    const jumped = smoother.apply(mkState(2, 50, 21) as any)
    expect(jumped.playerSubX).toBe(50)
    expect(Array.from(jumped.units)[0]!.x).toBe(20.5)
    // Explicit short UnitReassign (0x15) snaps via snappedUnitKeys
    const reassigned = smoother.apply(mkState(3, 52, 22, new Set(['@player', 'player:2'])) as any)
    expect(reassigned.playerSubX).toBe(52)
    expect(Array.from(reassigned.units)[0]!.x).toBe(22)
  })

  it('M-P1-4, M-P2-7 & M-P2-10: predictor diagonal blocks on ||, no leftover dt carry across waypoints, runBonus uses trunc', () => {
    const p = new LocalMovementPredictor({
      initialX: 0,
      initialY: 0,
      walkSpeedSubTilesPerSec: 7,
      runSpeedSubTilesPerSec: 10,
    })
    // Math.trunc(100 * 10 / 7) - 100 = 142 - 100 = 42 (Math.round would be 43)
    expect(p.getEffectiveSpeedSubTilesPerSec()).toBeCloseTo((7 * 142) / 100, 6)

    // Diagonal blocked if EITHER orthogonal neighbor is blocked
    const pDiag = new LocalMovementPredictor({ initialX: 0, initialY: 0 })
    pDiag.setCollisionChecker((x, y) => x === 1 && y === 0)
    pDiag.setPath([{ x: 0, y: 0 }, { x: 1, y: 1 }], true)
    pDiag.update(400)
    expect(pDiag.getSnapshot().logicalX).toBe(0)
    expect(pDiag.getSnapshot().logicalY).toBe(0)

    // No leftover dt carry across waypoints on a single 40 ms tick:
    // Running at 0.5625 sub-tiles/tick: tick 1 -> 0.5625, tick 2 snaps to (1, 0) without carrying 0.125 toward 5.
    const pWp = new LocalMovementPredictor({ initialX: 0, initialY: 0 })
    pWp.setPath([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 0 }], true)
    pWp.update(40)
    expect(pWp.getSnapshot().logicalX).toBeCloseTo(0.5625, 6)
    pWp.update(40)
    expect(pWp.getSnapshot().logicalX).toBeCloseTo(1, 6)
  })

  it('M-P0-10, M-P1-5, M-P1-9, M-P1-10, M-P1-11 & M-P2-2/3: missile wall collision ignores Activate, CltDo07 room town check, WW 0x0004, SlowMissiles, pierce seed, ChargedBolt/Hammer', () => {
    // M-P0-10 & M-P2-2: wall collision fires even while Activate > ageTicks when entering a new sub-tile
    const world = new ClientWorld()
    world.areaId = 2
    world.setCollisionWordReader((x, y) => (x === 11 && y === 10 ? COLLIDE_MISSILE_BARRIER : 0))
    const m = world.spawnMissileByKey('fireball', 10, 10, 20, 10, {
      ownerType: 'player',
      ownerId: 1,
      activateOverride: 30,
      maxTicks: 40,
    })
    // Advance until crossing into x=11 (within Activate=30 window)
    for (let t = 0; t < 4; t++) world.tick(40)
    expect(world.getUnit('missile', m.id)).toBeUndefined()

    // M-P2-2: staying inside same sub-tile does NOT trigger wall collision
    const slow = world.spawnMissileByKey('fireball', 10.0, 10.0, 20, 10, {
      ownerType: 'player',
      ownerId: 1,
      velocity: 1,
      maxTicks: 20,
    })
    world.setCollisionWordReader((x, y) => (x === 10 && y === 10 ? COLLIDE_MISSILE_BARRIER : 0))
    slow.vx = 0.05
    slow.vy = 0
    ;(world as any).stepMissileUnit(slow)
    expect(world.getUnit('missile', slow.id)).toBeDefined()

    // M-P1-5: computeWhirlwindPath0x6FB77370 crosses 0x0004-only grates
    const wwWorld = new ClientWorld()
    wwWorld.setCollisionWordReader((x, y) => (x === 104 && y === 100 ? COLLIDE_MISSILE_BARRIER : 0))
    wwWorld.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 4, x: 100, y: 100, mode: 1 } })
    const barb = wwWorld.getUnit('player', 1)!
    const wwPath = computeWhirlwindPath0x6FB77370(wwWorld as any, barb, 108, 100)
    expect(wwPath).not.toBeNull()
    expect(wwPath!.destX).toBe(108)

    // M-P1-9: SlowMissiles reads stat 161 strictly from state 87 statlist (no 33 fallback when statlist present)
    const smWorld = new ClientWorld()
    smWorld.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 10, classId: 5, x: 50, y: 50, mode: 1, lifePct: 128 } })
    const mon = smWorld.getUnit('monster', 10)!
    mon.states.add(87)
    mon.stats.setStateStats(87, [{ statId: 161, value: 0, param: 0 }])
    const zeroSlow = smWorld.spawnMissileByKey('arrow', 50, 50, 70, 50, { ownerType: 'monster', ownerId: 10 })
    expect(zeroSlow.dwVelocity).toBe(0)

    // M-P1-10: pierce seed reads base stat 328 and unconditionally calls SEED_InitLowSeed even when 0
    const pWorld = new ClientWorld()
    pWorld.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 0, id: 1, classId: 0, x: 50, y: 50, mode: 1 } })
    const ama = pWorld.getUnit('player', 1)!
    ama.stats.set(156, 50) // 50% pierce
    ama.stats.set(328, 0) // base seed 0
    // Bonus-only stat 328 must be ignored (getBase)
    ama.stats.setStateStats(1, [{ statId: 328, value: 123456, param: 0 }])
    const expectedSeed: D2SeedStrc = { lo: 0, hi: 666 }
    SEED_InitLowSeed(expectedSeed, 0)
    let expectedPierce = 0
    for (let i = 0; i < 4; i++) {
      if (SEED_RollLimitedRandomNumber(expectedSeed, 100) >= 50) break
      expectedPierce++
    }
    const arr = pWorld.spawnMissileByKey('arrow', 50, 50, 70, 50, { ownerType: 'player', ownerId: 1 })
    expect(arr.pierceRemaining).toBe(expectedPierce)

    // M-P1-11: CltDo07 checks missile's revealed room area (not local player's this.areaId)
    const townWorld = new ClientWorld()
    townWorld.areaId = 1 // Viewer standing in Rogue Encampment
    townWorld.apply({
      type: 'RoomReveal',
      areaId: 2,
      tileX: 20,
      tileY: 20,
      subX: 100,
      subY: 100,
      subW: 40,
      subH: 40,
    } as any)
    townWorld.setRevealedRoomSeed(2, 20, 20, 1, 100, 100, 40, 40, true)
    const ga = townWorld.spawnMissileByKey('guidedarrow', 110, 110, 130, 110, {
      ownerType: 'player',
      ownerId: 1,
      maxTicks: 40,
    })
    ;(townWorld as any).stepMissileUnit(ga)
    expect(townWorld.getUnit('missile', ga.id)).toBeDefined()

    // M-P2-3: ChargedBolt emits integer waypoints; BlessedHammer uses Math.fround; accel from 0 preserves direction
    const cb = PATH_ComputePathChargedBolt_6FDB6AA0(10.3, 20.7, 20.2, 20.1, 10, 42)
    for (const pt of cb) {
      expect(Number.isInteger(pt.x)).toBe(true)
      expect(Number.isInteger(pt.y)).toBe(true)
    }
    const bh = PATH_ComputePathBlessedHammer_6FDB6920(
      10,
      10,
      (a) => Math.fround(Math.cos((a * Math.PI * 2) / 512)),
      (a) => Math.fround(Math.sin((a * Math.PI * 2) / 512)),
    )
    expect(bh).toHaveLength(0x4d)

    // Accel from 0 speed preserves independent direction vector
    const accelWorld = new ClientWorld()
    const am = accelWorld.spawnMissileByKey('fireball', 10, 10, 10, 20, { velocity: 0, maxTicks: 20 })
    am.dwVelocity = 0
    am.dwAccel = 512
    am.dwMaxVelocity = 4096
    am.vx = 0
    am.vy = 0
    for (let t = 0; t < 5; t++) (accelWorld as any).stepMissileUnit(am)
    expect(Math.hypot(am.vx ?? 0, am.vy ?? 0)).toBeGreaterThan(0)
    expect(am.vy!).toBeGreaterThan(0)
  })

  it('overlapping COLLIDE_MASK_INVALID (0x27) border room never masks authoritative open neighbour across level seams', () => {
    const world = new ClientWorld()
    world.setCollisionWordReader((x, y) => (x === 4600 && y === 4648 ? 0 : 0x27))
    world.npcMotion.setExplicitRooms([
      {
        subX: 4560,
        subY: 4640,
        subW: 45,
        subH: 40,
        isTown: true,
        adjacentRooms: [],
        grid: {
          get: (wx: number) => (wx >= 4600 ? 0x27 : 0),
          set: () => {},
        },
      },
    ])
    expect(world.getSubTileCollisionWord113c(4600, 4648)).toBe(0)
    expect(world.isSubTileBlockedByMask113c(4600, 4648, 0x1c09)).toBe(false)
    expect(world.isSubTileBlockedByMask113c(4600, 4648, 0x0804)).toBe(false)
    // Dynamic monster bit (0x1000) on the seam cell is still preserved when stripping 0x27 padding.
    world.npcMotion.setExplicitRooms([
      {
        subX: 4560,
        subY: 4640,
        subW: 45,
        subH: 40,
        isTown: true,
        adjacentRooms: [],
        grid: {
          get: (wx: number) => (wx === 4600 ? 0x1027 : 0),
          set: () => {},
        },
      },
    ])
    expect(world.getSubTileCollisionWord113c(4600, 4648)).toBe(0x1000)
    expect(world.isSubTileBlockedByMask113c(4600, 4648, 0x1000)).toBe(true)
    expect(world.isSubTileBlockedByMask113c(4600, 4648, 0x0001)).toBe(false)
    // When a second overlapping explicit room owns the non-blank cell, NpcMotion prefers it.
    world.npcMotion.upsertRoom({
      subX: 4600,
      subY: 4640,
      subW: 40,
      subH: 40,
      isTown: false,
      adjacentRooms: [],
      grid: { get: () => 0, set: () => {} },
    })
    const picked = world.npcMotion.findExistingExplicitRoomAt(4600, 4648)
    expect(picked?.isTown).toBe(false)

    // Pattern-1 '+' cross destination check covers both orthogonal neighbors of a diagonal step
    // (D2Common 0x6FD9D5C0); a wall 2 cells east at (12, 10) must NOT block (10, 10) -> (11, 9),
    // while a wall at (11, 10) (inside (11, 9)'s '+' cross) DOES block it.
    const pattern1Cross = (isWall: (x: number, y: number) => boolean) => (x: number, y: number) =>
      isWall(x, y) || isWall(x + 1, y) || isWall(x - 1, y) || isWall(x, y + 1) || isWall(x, y - 1)
    const predClearCorner = new LocalMovementPredictor({ initialX: 10, initialY: 10 })
    predClearCorner.setCollisionChecker(pattern1Cross((x, y) => x === 12 && y === 10), {
      includesOrthogonalFootprint: true,
    })
    predClearCorner.setPath([{ x: 11, y: 9 }], true)
    for (let i = 0; i < 6; i++) predClearCorner.update(40)
    expect(Math.round(predClearCorner.getSnapshot().x)).toBe(11)
    expect(Math.round(predClearCorner.getSnapshot().y)).toBe(9)

    const predBlockedCorner = new LocalMovementPredictor({ initialX: 10, initialY: 10 })
    predBlockedCorner.setCollisionChecker(pattern1Cross((x, y) => x === 11 && y === 10), {
      includesOrthogonalFootprint: true,
    })
    predBlockedCorner.setPath([{ x: 11, y: 9 }], true)
    for (let i = 0; i < 6; i++) predBlockedCorner.update(40)
    expect(Math.round(predBlockedCorner.getSnapshot().x)).toBe(10)
    expect(Math.round(predBlockedCorner.getSnapshot().y)).toBe(10)
  })
})
