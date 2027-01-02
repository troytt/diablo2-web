/**
 * First batch of `MissCltHitFunc` handlers invoked by `triggerMissileImpactImpl` (`src/client/world/sim/missile-hit-funcs-a.ts`).
 */

import { METEOR_EXPLODE_SUBTILE_OFFSETS, METEOR_FIRE_SUBTILE_OFFSETS } from '../../../common/data/meteor-table.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import type { MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../../common/units/monstats2-flags.ts'
import type { ClientUnit } from '../client-unit.ts'
import { initBallisticLobTraj3d113c, lobTraj3d } from '../missile-lob-113c.ts'
import { createZeroTraj3d113c, TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import { TAINTED_SUN_BALL_MISSILE } from '../quest-fx-tainted-anya-baal-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { type CachedStepMissileRow, type FinalizeImpactFn, missileKeyByIdStrict113c } from './missile-helpers.ts'
import {
  burstMoltenBoulderOrCatapultMeteor0x6FB65B70,
  collectNovaRingOffsets0x6FB525C0,
  scatterDiskSubMissiles0x6FB66D40,
  scatterLobMissiles0x6FB527B0,
  spawnRing16PoisonClouds0x6FB66BC0,
} from './missile-patterns.ts'

/** 1.13c D2Client.dll 0x6FB60BA0..0x6FB60BD0 (`CltHit[48]` `catapult cold ball`): 8 clockwise offsets. */
const CLTHIT48_CATAPULT_COLD_DX_113C = [0, 1, 1, 1, 0, -1, -1, -1] as const

const CLTHIT48_CATAPULT_COLD_DY_113C = [1, 1, 0, -1, -1, -1, 0, 1] as const

/** Dispatches the first batch of `MissCltHitFunc` handlers (52, 53, 18, 29, 55, 57, 46-51, 37-41, 54, 62-63). */
export function dispatchMissileHitFuncsA(
  this: ClientWorldInternal,
  missile: ClientUnit,
  hitX: number,
  hitY: number,
  isWallHit: boolean,
  hitUnit: ClientUnit | undefined,
  hitRow: CachedStepMissileRow,
  hitCltCols: MissileCltColsRow113c | undefined,
  pCltHitFunc: number,
  finalizeImpact: FinalizeImpactFn,
): boolean | undefined {
  if (pCltHitFunc === 52) {
    // 1.13c D2Client.dll MissCltHitFunc[52] (`0x6FB6A8F0`, `moltenboulder` #452):
    // On unit hit, explodes ONLY if `hitUnit` is a monster with `MonStats2.large` (`MONSTATS2_FLAGINDEX.LARGE`, 0x6FB6A92D..0x6FB6A941);
    // returns false (0) for small/medium monsters so the boulder continues rolling.
    // On wall hit, expiry, or LARGE monster hit: spawns stationary `CltHitSubMissile1` (`moltenboulderexplode` #454),
    // then calls `0x6FB65B70` (`cHitPar1=10`, `cHitPar2=15`, `CltHitSubMissile2` rocks, `CltHitSubMissile3` 18x `moltenboulderfirepath`).
    if (!isWallHit && hitUnit) {
      const isLargeMonster =
        hitUnit.unitType === 'monster' &&
        hitUnit.classId >= 0 &&
        hasMonStats2Flag(hitUnit.classId, MONSTATS2_FLAGINDEX.LARGE)
      if (!isLargeMonster) return false
    }
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 454
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    const mbOwner =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    // 1.13c D2Client.dll 0x6FB6A96D..0x6FB6A976 -> 0x6FB5FF10: owner-gated before spawning moltenboulderexplode.
    if (sub1Key && mbOwner) {
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      const mbExp = this.spawnMissileByKey(sub1Key, mx, my, mx, my, {
        classId: sub1Id,
        ownerType: mbOwner.unitType,
        ownerId: mbOwner.id,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      mbExp.vx = 0
      mbExp.vy = 0
    }
    burstMoltenBoulderOrCatapultMeteor0x6FB65B70(
      this,
      missile,
      hitCltCols?.cHitPar[0] ?? 10,
      hitCltCols?.cHitPar[1] ?? 15,
      hitCltCols?.cltHitSubMissile[1] ?? 456,
      hitCltCols?.cltHitSubMissile[2] ?? 455,
    )
    return finalizeImpact()
  } else if (pCltHitFunc === 53) {
    // 1.13c D2Client.dll MissCltHitFunc[53] (`0x6FB65A10`, `moltenboulderemerge` #453):
    // Unconditional (ignores `hitUnit`); spawns `CltHitSubMissile1` (`moltenboulder` #452) from `(hitX, hitY)`
    // aimed at `(TargetX, TargetY)`, attaching damped bouncing 3D trajectory (`flags |= 0x4`, `bounces = cHitPar1 (2)`,
    // `restitution = cHitPar2 (50)`, `0x6FB77C80(boulder, cHitPar3 (10), 0)`, `flags &= ~0x2`).
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 452
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    if (sub1Key) {
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      const destX = missile.targetX ?? mx + 10
      const destY = missile.targetY ?? my
      const boulder = this.spawnMissileByKey(sub1Key, mx, my, destX, destY, {
        classId: sub1Id,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
      })
      // 0x6FB65B35..0x6FB65B4F: set bounce flag/params BEFORE calling 0x6FB77C80 (which preserves them in place).
      const bounceTraj = createZeroTraj3d113c()
      bounceTraj.bounce = true
      bounceTraj.bouncesRemaining = hitCltCols?.cHitPar[0] || 2
      bounceTraj.restitutionPct = hitCltCols?.cHitPar[1] || 50
      initBallisticLobTraj3d113c(bounceTraj, hitCltCols?.cHitPar[2] || 10, 0)
      bounceTraj.ballisticCountdown = false
      boulder.traj3d = bounceTraj
      boulder.altitude = 0
      boulder.alwaysExplode = true
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 18) {
    // 1.13c D2Client.dll MissCltHitFunc[18] (`0x6FB66540`, `meteorcenter` #101, `vampiremeteorcenter` #133,
    // `royalstrikemeteorcenter` #564):
    // `fireDuration = Param3 + (slvl - 1) * Param4 = 30 + 15 * (slvl - 1)` (Skills.txt #56/#171/#280).
    // 1) `cHitPar1` (5) `CltHitSubMissile1` at `METEOR_EXPLODE_SUBTILE_OFFSETS` (`flags=0x4001`, `noLight: true`).
    // 2) 1x `CltHitSubMissile2` (`whitelightmissile` #154) with `maxTicks = fireDuration` and `missileLightRadius = 12` (`0x6FB66702`).
    // 3) `cHitPar2` (3) `CltHitSubMissile3` (`firemedium`) + `cHitPar3` (15) `CltHitSubMissile4` (`firesmall`) unconditionally
    //    at `METEOR_FIRE_SUBTILE_OFFSETS` (`flags=0xc001`, `maxTicks = fireDuration`, `noLight: true`, no blocked check).
    const destX = Math.floor(missile.targetX ?? hitX)
    const destY = Math.floor(missile.targetY ?? hitY)
    const slvl = Math.max(1, missile.skillLevel ?? 1)
    const fireDuration = 30 + 15 * (slvl - 1)
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? -1
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    const expCount = hitCltCols?.cHitPar[0] ?? 5
    if (sub1Key && expCount > 0) {
      for (let i = 0; i < expCount; i++) {
        const off = METEOR_EXPLODE_SUBTILE_OFFSETS[i % METEOR_EXPLODE_SUBTILE_OFFSETS.length]!
        const ex = destX + off.x
        const ey = destY + off.y
        const exp = this.spawnMissileByKey(sub1Key, ex, ey, ex, ey, {
          classId: sub1Id,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
          loopAnim: false,
          noLight: true,
          expandSubMissiles: false,
        })
        exp.vx = 0
        exp.vy = 0
      }
    }
    const sub2Id = hitCltCols?.cltHitSubMissile[1] ?? -1
    const sub2Key = missileKeyByIdStrict113c(sub2Id)
    if (sub2Key) {
      const light = this.spawnMissileByKey(sub2Key, destX, destY, destX, destY, {
        classId: sub2Id,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: slvl,
        maxTicks: fireDuration,
        expandSubMissiles: false,
      })
      light.vx = 0
      light.vy = 0
      light.missileLightRadius = 12
    }
    const sub3Id = hitCltCols?.cltHitSubMissile[2] ?? -1
    const sub3Key = missileKeyByIdStrict113c(sub3Id)
    const medCount = hitCltCols?.cHitPar[1] ?? 3
    let fireIdx = 0
    if (sub3Key && medCount > 0) {
      for (let i = 0; i < medCount; i++) {
        const off = METEOR_FIRE_SUBTILE_OFFSETS[i % METEOR_FIRE_SUBTILE_OFFSETS.length]!
        const fx = destX + off.x
        const fy = destY + off.y
        const fm = this.spawnMissileByKey(sub3Key, fx, fy, fx, fy, {
          classId: sub3Id,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
          maxTicks: fireDuration,
          noLight: true,
          expandSubMissiles: false,
        })
        fm.vx = 0
        fm.vy = 0
      }
      fireIdx = medCount
    }
    const sub4Id = hitCltCols?.cltHitSubMissile[3] ?? -1
    const sub4Key = missileKeyByIdStrict113c(sub4Id)
    const smallCount = hitCltCols?.cHitPar[2] ?? 15
    if (sub4Key && smallCount > 0) {
      for (let i = 0; i < smallCount; i++) {
        const off = METEOR_FIRE_SUBTILE_OFFSETS[(fireIdx + i) % METEOR_FIRE_SUBTILE_OFFSETS.length]!
        const fx = destX + off.x
        const fy = destY + off.y
        const fs = this.spawnMissileByKey(sub4Key, fx, fy, fx, fy, {
          classId: sub4Id,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
          maxTicks: fireDuration,
          noLight: true,
          expandSubMissiles: false,
        })
        fs.vx = 0
        fs.vy = 0
      }
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 29) {
    // 1.13c D2Client.dll MissCltHitFunc[29] (`0x6FB66120`, `grimwardsmall/medium/large{start,}` #249..#256):
    // Owner-gated (`0x6FB6614D`); spawns stationary `CltHitSubMissile1` copying parent `direction` (`0x6FB6624F..0x6FB66260`).
    // Duration from `cHitPar1` or `Skills.txt #150 calc1 = 1000` (40s) on the `start -> loop` transition (`max(5, dur)`),
    // while `loop -> stop` keeps `grimward*stop`'s own `Missiles.txt Range = 9` (`loopAnim: false`).
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? -1
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    if (ownerUnit && sub1Key) {
      const cPar1 = hitCltCols?.cHitPar[0] ?? 0
      const isStartTransition = missile.missileKey?.endsWith('start') === true
      const dur = cPar1 > 0 ? cPar1 : isStartTransition ? 1000 : 0
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      const child = this.spawnMissileByKey(sub1Key, mx, my, mx, my, {
        classId: sub1Id,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: isStartTransition ? undefined : missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        direction: missile.direction,
        ...(dur > 0 ? { maxTicks: Math.max(5, dur) } : {}),
        loopAnim: !sub1Key.endsWith('stop'),
      })
      child.vx = 0
      child.vy = 0
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 55) {
    // 1.13c D2Client.dll MissCltHitFunc[55] (`0x6FB65930`, `volcano debris 2` #481, `armageddonrock` #578,
    // `diablogeddonrock` #671): requires valid owner (`0x6FB65976..0x6FB6597F`), then strictly iterates
    // `CltHitSubMissile1..3` (`[ebx+0x2c..0x30]`) and spawns each non-negative sub-missile stationary at `(hitX, hitY)`.
    const cltHit55Owner =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    if (cltHit55Owner && hitCltCols) {
      for (let i = 0; i < 3; i++) {
        const subId = hitCltCols.cltHitSubMissile[i]
        if (subId === undefined || subId < 0) continue
        const subKey = missileKeyByIdStrict113c(subId)
        if (!subKey) continue
        const sub = this.spawnMissileByKey(subKey, hitX, hitY, hitX, hitY, {
          classId: subId,
          ownerType: cltHit55Owner.unitType,
          ownerId: cltHit55Owner.id,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: missile.skillLevel,
        })
        sub.vx = 0
        sub.vy = 0
      }
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 57) {
    // 1.13c D2Client.dll MissCltHitFunc[57] (`0x6FB6BF30` -> `0x6FB6B210` -> `0x6FB66D40`, `baal spawn monsters` #550):
    // Returns 0 (false) on unit hit (`0x6FB6BF68`); on wall/expiry scatters `CltHitSubMissile1` (`baal spawn monsters exp` #591,
    // RandStart=0) over disk radius `cHitPar1` (10) with `1/cHitPar2` (1/20) probability, step 1, owner & room gated.
    if (!isWallHit && hitUnit) return false
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 591
    if (sub1Id >= 0) {
      scatterDiskSubMissiles0x6FB66D40(
        this,
        missile,
        hitX,
        hitY,
        hitCltCols?.cHitPar[0] ?? 10,
        sub1Id,
        missile.sourceSkillId ?? 0,
        Math.max(1, missile.skillLevel ?? 1),
        hitCltCols?.cHitPar[1] ?? 20,
        1,
      )
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 46) {
    // 1.13c D2Client.dll MissCltHitFunc[46] (`0x6FB6AAC0` -> `0x6FB525C0`, `catapultchargedball` #407):
    // Owner-gated (`0x6FB6AB12`); `count = cHitPar1 + (slvl - 1) * cHitPar2`, fallback >= 1 (Skills.txt calc4);
    // spawns `HitSubMissile1` (`catapultchargedballbolt` #408) over `0x6FB525C0` symmetric offsets with init callback
    // `0x6FB60290` (step cap `0xFF` = 255, lowSeed = `PATH_GetTargetX` = `Math.floor(mx + dx)`).
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 408
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    if (ownerUnit && sub1Key) {
      const slvl = Math.max(1, missile.skillLevel ?? 1)
      let boltCount = (hitCltCols?.cHitPar[0] ?? 4) + (slvl - 1) * (hitCltCols?.cHitPar[1] ?? 2)
      if (boltCount <= 0) boltCount = 1
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      const offsets = collectNovaRingOffsets0x6FB525C0(boltCount)
      for (const off of offsets) {
        const tx = mx + off.dx
        const ty = my + off.dy
        this.spawnMissileByKey(sub1Key, mx, my, tx, ty, {
          classId: sub1Id,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
          chargedBoltSeed: tx >>> 0,
          chargedBoltMaxSteps: 0xff,
        })
      }
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 47) {
    // 1.13c D2Client.dll MissCltHitFunc[47] (`0x6FB6BFA0`, `catapult spike ball` #411):
    // Owner-gated (`0x6FB6BFC0`); `count = cHitPar1 + (slvl - 1) * cHitPar2`, falling back to Skills.txt #288 `calc4`
    // (`20 + 5 * (slvl - 1)`) when `<= 0`; `radius = trunc(count / 4)`.
    // FIRST calls `0x6FB527B0` to scatter-lob `CltHitSubMissile1` (`catapult spike in air` #412);
    // SECOND spawns stationary `CltHitSubMissile2` (`fireexplode` #103) at impact.
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    if (ownerUnit) {
      const slvl = Math.max(1, missile.skillLevel ?? 1)
      let count = (hitCltCols?.cHitPar[0] ?? 0) + (slvl - 1) * (hitCltCols?.cHitPar[1] ?? 0)
      if (count <= 0) {
        count = Math.max(1, 20 + 5 * (slvl - 1))
      }
      const radius = Math.trunc(count / 4)
      const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 412
      if (sub1Id >= 0) {
        scatterLobMissiles0x6FB527B0(
          this,
          missile,
          sub1Id,
          count,
          radius,
          missile.sourceSkillId ?? 288,
          slvl,
        )
      }
      const sub2Id = hitCltCols?.cltHitSubMissile[1] ?? 103
      const sub2Key = missileKeyByIdStrict113c(sub2Id)
      if (sub2Key) {
        const mx = Math.floor(hitX)
        const my = Math.floor(hitY)
        const exp = this.spawnMissileByKey(sub2Key, mx, my, mx, my, {
          classId: sub2Id,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
          loopAnim: false,
        })
        exp.vx = 0
        exp.vy = 0
      }
    }
  } else if (missile.missileKey === 'catapult cold ball' || hitCltCols?.pCltHitFunc === 48) {
    // 1.13c D2Client.dll MissCltHitFunc[48] (0x6FB60B70, `catapult cold ball` #416):
    // 1) Stationary `CltHitSubMissile1` (`freezingarrowexp1` #88) at `(hitX, hitY)`.
    // 2) Loop i=0..7 using clockwise table `dx=[0,1,1,1,0,-1,-1,-1]`, `dy=[1,1,0,-1,-1,-1,0,1]` (`0x6FB60BA0..0x6FB60BD0`):
    //    - `CltHitSubMissile2` (`freezingarrowexp2` #89) at `(hitX, hitY)` aimed toward `(hitX+dx, hitY+dy)` (sets dir).
    //    - `CltHitSubMissile3` (`catapult cold explosion` #417) aimed toward `(hitX+dx, hitY+dy)` with
    //      randomized lifetime `nFrames = range - RAND(range >> 1)` (`0x6FB60D24`, 9..15),
    //      randomized speed `dwVelocity = RAND(dwVelocity)` (`0x6FB60D59`), and upward ballistic hop
    //      `lobTraj3d(nFrames, 30)` (`0x6FB77C80(shard, nFrames, 0x1e)`).
    const sub1Key = hitRow?.cltHitSubMissile1 || 'freezingarrowexp1'
    const sub2Key = hitRow?.cltHitSubMissile2 || 'freezingarrowexp2'
    const sub3Key = hitRow?.cltHitSubMissile3 || 'catapult cold explosion'
    const centerExp = this.spawnMissileByKey(sub1Key, hitX, hitY, hitX, hitY, {
      ownerType: missile.ownerType,
      ownerId: missile.ownerId,
      sourceSkillId: missile.sourceSkillId,
      skillLevel: missile.skillLevel,
      loopAnim: false,
    })
    centerExp.vx = 0
    centerExp.vy = 0
    for (let dir = 0; dir < 8; dir++) {
      const ox = CLTHIT48_CATAPULT_COLD_DX_113C[dir]!
      const oy = CLTHIT48_CATAPULT_COLD_DY_113C[dir]!
      this.spawnMissileByKey(sub2Key, hitX, hitY, hitX + ox, hitY + oy, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      const coldExp = this.spawnMissileByKey(sub3Key, hitX, hitY, hitX + ox, hitY + oy, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
      })
      const baseFrames = Math.max(1, coldExp.maxTicks ?? 15)
      const halfSpan = Math.trunc(baseFrames / 2)
      const nFrames = Math.max(
        1,
        baseFrames - (halfSpan > 0 ? SEED_RollLimitedRandomNumber(missile.seed, halfSpan) : 0),
      )
      coldExp.maxTicks = nFrames
      const baseDwVel = Math.max(0, coldExp.dwVelocity ?? Math.trunc(((6 << 8) * 75) / 100))
      const newDwVel = baseDwVel > 0 ? SEED_RollLimitedRandomNumber(missile.seed, baseDwVel) : 0
      coldExp.dwVelocity = newDwVel
      const newSpeed = (16 * newDwVel) / 65536
      const d = Math.hypot(ox, oy)
      if (newSpeed > 0 && d > 1e-6) {
        coldExp.vx = (ox / d) * newSpeed
        coldExp.vy = (oy / d) * newSpeed
      } else {
        coldExp.vx = 0
        coldExp.vy = 0
      }
      coldExp.traj3d = lobTraj3d(nFrames, 0x1e)
      coldExp.altitude = coldExp.traj3d.z >> TRAJ_FIXED_SHIFT
      coldExp.alwaysExplode = true
    }
  } else if (pCltHitFunc === 50) {
    // 1.13c D2Client.dll MissCltHitFunc[50] (`0x6FB6AA70` -> `0x6FB65B70`, `catapult meteor ball` #422):
    // Delegates directly to shared `0x6FB65B70` with `cHitPar1=10`, `cHitPar2=15`, `CltHitSubMissile1` rocks, `CltHitSubMissile2` 18x `catapult meteor fire`.
    burstMoltenBoulderOrCatapultMeteor0x6FB65B70(
      this,
      missile,
      hitCltCols?.cHitPar[0] ?? 10,
      hitCltCols?.cHitPar[1] ?? 15,
      hitCltCols?.cltHitSubMissile[0] ?? 456,
      hitCltCols?.cltHitSubMissile[1] ?? 423,
    )
    return finalizeImpact()
  } else if (pCltHitFunc === 51) {
    // 1.13c D2Client.dll MissCltHitFunc[51] (`0x6FB6A9A0` -> `0x6FB525C0`, `lightingtrailingjavalin` #431 &
    // `advlighttrailingjav` #438): returns 1 (ALLOWS ExplosionMissile `lightjavalinexplosion`/`advlightjavexplode`),
    // spawns `CltHitSubMissile1` over `0x6FB525C0(cHitPar1)` (10 for #431, 24 for #438), attaching `0x6FB23B60`
    // charged-bolt path (0x4D cap, lowSeed = `PATH_GetTargetX`) whenever `cHitPar2 !== 0`.
    const count = hitCltCols?.cHitPar[0] ?? 0
    const subId = hitCltCols?.cltHitSubMissile[0] ?? -1
    const subKey = missileKeyByIdStrict113c(subId)
    if (count > 0 && subKey) {
      const useChargedBoltPath = (hitCltCols?.cHitPar[1] ?? 0) !== 0
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      const offsets = collectNovaRingOffsets0x6FB525C0(count)
      for (const off of offsets) {
        const tx = mx + off.dx
        const ty = my + off.dy
        this.spawnMissileByKey(subKey, mx, my, tx, ty, {
          classId: subId,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: missile.skillLevel,
          ...(useChargedBoltPath ? { chargedBoltSeed: tx >>> 0, chargedBoltMaxSteps: 0x4d } : {}),
        })
      }
    }
    return finalizeImpact()
  } else if (hitCltCols?.pCltHitFunc === 37) {
    // 1.13c D2Client.dll MissCltHitFunc[37] (0x6FB649F0, `radamenthandofgod` #348):
    // Returns false (0) on unit hit (`0x6FB649F8`); on expiry seeds `missile.seed` from `TargetY` (`cltCountdownY`),
    // loops `TargetX` (`cltCountdown`) times rolling `(tx, ty) = (mx + RAND(20) - 10, my + RAND(20) - 10)`
    // (retrying if both offsets are 0), and spawns `radamentholybolt` (#349) with `PATHTYPE_CHARGEDBOLT`
    // (`0x6FB64B53 -> 0x6FB23B60`, range <= 77).
    if (hitUnit) return false
    SEED_InitLowSeed(missile.seed, missile.cltCountdownY ?? 0)
    const boltCount = Math.max(0, missile.cltCountdown ?? 0)
    const mx = Math.floor(hitX)
    const my = Math.floor(hitY)
    let spawnedBolts = 0
    let attempts = 0
    const maxAttempts = boltCount * 16 + 16
    while (spawnedBolts < boltCount && attempts < maxAttempts) {
      attempts += 1
      const tx = mx + SEED_RollLimitedRandomNumber(missile.seed, 20) - 10
      const ty = my + SEED_RollLimitedRandomNumber(missile.seed, 20) - 10
      if (tx === mx && ty === my) continue
      const bolt = this.spawnMissileByKey('radamentholybolt', mx, my, tx, ty, {
        classId: 349,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        jitterIndex: (tx & 0xffff) || 1,
        chargedBoltSeed: tx >>> 0,
        chargedBoltMaxSteps: 0x4d,
      })
      if ((bolt.maxTicks ?? 50) > 77) {
        bolt.maxTicks = 77
      }
      spawnedBolts += 1
    }
  } else if (hitCltCols?.pCltHitFunc === 38) {
    // 1.13c D2Client.dll MissCltHitFunc[38] (0x6FB645D0, `taintedsunflash` #351):
    // Returns false (0) on unit hit (`0x6FB645E1`); aborts without spawning if controller (`TargetX`) is missing
    // (`0x6FB6461F`); otherwise spawns `taintedsunball` (#352) with `flags=0x2021` (`randomDirection: true`),
    // `maxTicks = ctrlRemaining` (`0x6FB64679`), aimed toward `(ctl.x, ctl.y)`, with `TargetX = ctl.id`, `TargetY = 0`.
    if (hitUnit) return false
    const ctlId = missile.cltCountdown
    const ctl = ctlId !== undefined ? this.getUnit('missile', ctlId) : undefined
    if (ctl) {
      const ctrlRem = Math.max(1, (ctl.maxTicks ?? 300) - (ctl.ageTicks ?? 0))
      const ball = this.spawnMissileByKey(
        'taintedsunball',
        Math.floor(hitX),
        Math.floor(hitY),
        Math.floor(ctl.x),
        Math.floor(ctl.y),
        {
          classId: TAINTED_SUN_BALL_MISSILE,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          maxTicks: ctrlRem,
          randomDirection: true,
        },
      )
      ball.cltCountdown = ctl.id
      ball.cltCountdownY = 0
    }
  } else if (hitCltCols?.pCltHitFunc === 39) {
    // 1.13c D2Client.dll MissCltHitFunc[39] (0x6FB604D0, `queendeathglob` #354):
    // 50% chance (`(RAND() & 1) === 0`) to spawn `classId + 1 + (RAND() & 1)` (`queendeathsplat1` #355 or
    // `queendeathsplat2` #356) at `(hitX, hitY)` copying parent direction with fixed direction.
    if ((SEED_RollLimitedRandomNumber(missile.seed, 2) & 1) === 0) {
      const splatOff = SEED_RollLimitedRandomNumber(missile.seed, 2) & 1
      const splatId = (missile.classId > 0 ? missile.classId : 354) + 1 + splatOff
      const splatKey = missileKeyByIdStrict113c(splatId)
      if (splatKey) {
        const splat = this.spawnMissileByKey(
          splatKey,
          Math.floor(hitX),
          Math.floor(hitY),
          Math.floor(hitX),
          Math.floor(hitY),
          {
            classId: splatId,
            ownerType: missile.ownerType,
            ownerId: missile.ownerId,
            direction: missile.direction,
          },
        )
        splat.vx = 0
        splat.vy = 0
        splat.fixedDirection = true
      }
    }
  } else if (hitCltCols?.pCltHitFunc === 41) {
    // 1.13c D2Client.dll MissCltHitFunc[41] (0x6FB6BEE0, `durieldeathrock` #364):
    // Returns false (0) on unit hit (`0x6FB6BEE5`); on ground expiry calls `0x6FB527B0` to lob up to 3
    // `durieldeathdebris` (#365) within radius 6 (dist >= 4) and spawns stationary `durieldeathsmoke` (#366).
    if (hitUnit) return false
    scatterLobMissiles0x6FB527B0(this, missile, 'durieldeathdebris', 3, 6)
    const smoke = this.spawnMissileByKey(
      'durieldeathsmoke',
      Math.floor(hitX),
      Math.floor(hitY),
      Math.floor(hitX),
      Math.floor(hitY),
      {
        classId: 366,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
      },
    )
    smoke.vx = 0
    smoke.vy = 0
  } else if (pCltHitFunc === 54) {
    // 1.13c D2Client.dll MissCltHitFunc[54] (`0x6FB60EE0`, `vines trail` #472 & `plague vines trail` #475):
    // Returns 0 (false) on unit hit (`0x6FB60F1A..0x6FB60F1C`) without spawning; when !hitUnit spawns directional
    // CltHitSubMissile1 (`vines wither` #473 / `plague vines wither` #476) copying & locking direction (`0x6FB60A20`).
    if (!isWallHit && hitUnit) return false
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? -1
    const witherKey =
      (sub1Id >= 0 ? missileKeyByIdStrict113c(sub1Id) : undefined) ??
      hitRow?.cltHitSubMissile1
    if (witherKey) {
      const wither = this.spawnMissileByKey(witherKey, hitX, hitY, hitX, hitY, {
        ...(sub1Id >= 0 ? { classId: sub1Id } : {}),
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        direction: missile.direction,
        fixedDirection: true,
      })
      wither.vx = 0
      wither.vy = 0
    }
    return finalizeImpact()
  } else if (missile.missileKey === 'recycler vine') {
    // 1.13c Missiles.txt row #499 ('recycler vine', pCltHitFunc=56 @ 0x6FB65850, CltHitSubMissile1='recycler fade' #500, Issue #1200):
    // Spawns stationary 'recycler fade' (#500, Range=100) at corpse coordinates.
    const fadeKey = hitRow?.cltHitSubMissile1 || 'recycler fade'
    const fade = this.spawnMissileByKey(fadeKey, hitX, hitY, hitX, hitY, {
      ownerType: missile.ownerType,
      ownerId: missile.ownerId,
      sourceSkillId: missile.sourceSkillId,
      skillLevel: missile.skillLevel,
    })
    fade.vx = 0
    fade.vy = 0
  } else if (pCltHitFunc === 62 || missile.missileKey === 'baal taunt lightning control') {
    // 1.13c D2Client.dll MissCltHitFunc[62] (`0x6FB63720`, `baal taunt lightning control` #654):
    // Requires valid owner (`0x6FB63747`), reseeds low seed via `SEED_InitLow(seed, floor(x))` (`0x6FB6378A..0x6FB63798`),
    // rolls `dx, dy = RAND(2*r+1) - r` with NO `(0,0)` reroll, and creates `CltHitSubMissile1` (`baal taunt lightning` #547)
    // with `flags = 0x20` (`Range + LevRange * slvl = 10 + 2 * slvl`, no `0x8000` clamp).
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    if (ownerUnit) {
      const slvl = Math.max(1, missile.skillLevel ?? 1)
      const r = Math.max(1, hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 10)
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      SEED_InitLowSeed(missile.seed, mx >>> 0)
      const dx = SEED_RollLimitedRandomNumber(missile.seed, 2 * r + 1) - r
      const dy = SEED_RollLimitedRandomNumber(missile.seed, 2 * r + 1) - r
      const subId = hitCltCols?.cltHitSubMissile[0] ?? 547
      const subKey =
        (subId >= 0 ? missileKeyByIdStrict113c(subId) : undefined) ??
        hitRow?.cltHitSubMissile1 ??
        'baal taunt lightning'
      this.spawnMissileByKey(subKey, mx, my, mx + dx, my + dy, {
        ...(subId >= 0 ? { classId: subId } : {}),
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: slvl,
        pierce: true,
      })
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 63) {
    // 1.13c D2Client.dll MissCltHitFunc[63] (`0x6FB69BB0` -> `0x6FB66BC0`, `baal taunt poison control` #655):
    // Delegates to `0x6FB66BC0(msl, sub=CltHitSubMissile1 (#549), loops=0, fastStep=max(1, cHitPar1), slowStep=2)`
    // so 8 even clouds move at `Param1<<7 = 4<<7` and 8 odd clouds move at `Param2<<7 = 8<<7`.
    const subId = hitCltCols?.cltHitSubMissile[0] ?? 549
    if (subId >= 0) {
      const fastStep = Math.max(1, hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 2)
      spawnRing16PoisonClouds0x6FB66BC0(this, missile, hitX, hitY, subId, 0, fastStep, 2)
    }
    return finalizeImpact()
  }
  return undefined
}
