/**
 * Missile impact trigger and `MissCltHitFunc` coordinator (`src/client/world/sim/missile-impact.ts`).
 */

import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { missileCltColsByName113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import { getIcebreakMeltMissile113c } from '../../../common/units/monster-death-fx.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { tryCltHit16Radius113c } from '../chain-lightning-clthit16-113c.ts'
import { type ClientUnit, makeUnitKey } from '../client-unit.ts'
import {
  createZeroTraj3d113c,
  projectTraj3dScreenOffset113c,
  setTraj3dPosition113c,
  TRAJ_FIXED_SHIFT,
} from '../quest-fx-horadric-113c.ts'
import { findNextTargetByGuid0x6FB51A50 } from '../skill-targeting-113c.ts'
import { runChillingArmorCltEvent0x6FB24210 } from '../state-funcs-113c.ts'
import {
  addPredictedTimedState113c,
  arcticBlastColdFrames113c,
  COLD_STATE_ID_113C,
  isReturnFireMissile113c,
} from '../state-ids-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  ensureCachedMissileRows,
  evaluateCltHit40HealingBolt113c,
  isFriendlyTargetForMissile113c,
  isMonsterDemon113c,
  isMonsterUndead113c,
  isUnitDead113c,
  NEXT_DELAY_STATE_ID_113C,
} from './missile-helpers.ts'
import { dispatchMissileHitFuncsA } from './missile-hit-funcs-a.ts'
import { dispatchMissileHitFuncsB } from './missile-hit-funcs-b.ts'
import { retargetHomingMissile0x6FB61270 } from './missile-patterns.ts'

export function triggerMissileImpactImpl(
  this: ClientWorldInternal,
  missile: ClientUnit,
  hitX: number,
  hitY: number,
  isWallHit: boolean,
  hitUnit?: ClientUnit,
): boolean {
  ensureCachedMissileRows(missile)
  const hitRow = missile.cachedStepMissileRow
  const hitCltCols = missile.cachedCltMissileRow
  const pCltHitFunc = hitCltCols?.pCltHitFunc ?? hitRow?.pCltHitFunc ?? 0

  // 1.13c D2Client.dll 0x6FB614B0 / 0x6FB61556..0x6FB615A3 (Issue #1512):
  // On a unit hit, record LastCollide when dwFlags & 1 (0x6FB614B2) and apply NextHit state 0x56 (86) for NextDelay frames.
  if (!isWallHit && hitUnit && hitCltCols?.lastCollide) {
    missile.lastCollideUnitKey = hitUnit.key
    missile.lastCollideUnitId = hitUnit.id
  }
  if (!isWallHit && hitUnit && hitCltCols && hitCltCols.nextHit !== 0 && hitCltCols.nextDelay > 0) {
    addPredictedTimedState113c(
      hitUnit,
      NEXT_DELAY_STATE_ID_113C,
      this.frameCount + hitCltCols.nextDelay,
    )
  }

  // 1.13c D2Client.dll 0x6FB615E1..0x6FB6168D: runs ONLY when MissCltHitFunc returns non-zero (1).
  // Plays HitSound (+0x14), then spawns ExplosionMissile (+0x16) copying parent 3D altitude/position
  // (0x6FB61633..0x6FB6165D) and parent direction (0x6FB6166B..0x6FB6168D), except #146 (`0x92` `spidergoo`)
  // which rolls `RAND(64)` via `exp.seed` (0x6FB61662..0x6FB61688).
  const finalizeImpact = (suppressDefaultExplosion = false): boolean => {
    this.emitMissileImpactSound({
      missileId: missile.classId > 0 ? missile.classId : missile.missileKey,
      entityId: missile.id,
      x: hitX,
      y: hitY,
    })
    let expKey = suppressDefaultExplosion ? '' : (missile.explosionMissile || '')
    // Missiles.txt ExplosionMissile spawns its own row (freezingarrowexp1 for iceblast / glacialspike / freezingarrow;
    // Issue #1090): no client-side rename.
    if (expKey === 'plaguejavcloud') {
      // Handled by dedicated multi-projectile bursts below
      expKey = ''
    } else if (missile.missileKey === 'moltenboulder' && !isWallHit && hitUnit && missile.pierce) {
      // Rolling boulder continues piercing small/medium monsters without shattering until wall/expiry/large target
      expKey = ''
    }
    if (expKey) {
      const exp = this.spawnMissileByKey(expKey, hitX, hitY, hitX, hitY, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        direction: missile.direction,
        loopAnim: false,
      })
      exp.vx = 0
      exp.vy = 0
      // 0x6FB61633..0x6FB6165D: copy parent 3D altitude & trajectory position onto ExplosionMissile
      if (missile.altitude !== undefined) {
        exp.altitude = missile.altitude
      }
      if (missile.traj3d !== undefined) {
        // 0x6FB61635..0x6FB6164F: reads parent (x >> 11, y >> 11, z >> 11) via 0x6FB77EC0/EE0/F00
        // and copies all three axes onto the explosion missile via 0x6FB77E30.
        const copy = createZeroTraj3d113c()
        const px = (missile.traj3d.x ?? 0) >> TRAJ_FIXED_SHIFT
        const py = (missile.traj3d.y ?? 0) >> TRAJ_FIXED_SHIFT
        const pz = missile.traj3d.z >> TRAJ_FIXED_SHIFT
        setTraj3dPosition113c(copy, px, py, pz)
        copy.targetZ = pz
        copy.stopped = true
        const proj = projectTraj3dScreenOffset113c(copy)
        copy.screenOffsetX = proj.screenX
        copy.screenOffsetY = proj.screenY
        copy.screenOffsetZ = -pz
        exp.traj3d = copy
      }
      // 0x6FB61662..0x6FB6168D: #146 (0x92 spidergoo) rolls RAND(64) direction; all others inherit parent direction.
      if (exp.classId === 146 || exp.missileKey === 'spidergoo') {
        exp.direction = SEED_RollLimitedRandomNumber(exp.seed, 64) & 0x3f
      } else {
        exp.direction = missile.direction & 0x3f
      }
    }
    return true
  }

  // 1.13c D2Client.dll MissCltHitFunc[61] (`0x6FB5FFE0`, `worldstone shake` #639, Range=200, AlwaysExplode=1):
  // When pTarget != NULL returns 0 (does not explode); when pTarget == NULL zeroes the screen-shake globals and returns 1.
  if (pCltHitFunc === 61) {
    if (!isWallHit && hitUnit) {
      return false
    }
    this.clearScreenShake()
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MissCltHitFunc[40] (`0x6FB60570`, `healingbolt` #357):
  // Returns 1 when !hitUnit or !owner; 0 if owner isn't player or hitUnit isn't monster; else owner-match.
  if (pCltHitFunc === 40) {
    if (!evaluateCltHit40HealingBolt113c(this, missile, hitUnit)) {
      return false
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MISSMODE_CltHit09_HolyBolt (0x6FB66990, Issue #1115):
  // - holybolt (#55) & fistoftheheavensbolt (#234): cHitPar1=1, cHitPar2=1, ProgOverlay='healing', CltHitSubMissile1='teethexplode'.
  // - On wall hit / range expiry (!hitUnit): returns 1 (HitSound + ExplosionMissile if any).
  // - On friendly target when cHitPar1 > 0: attaches ProgOverlay ('healing') and returns 1.
  // - On hostile target matching cHitPar2 (monster: 2=demon, else undead; player: 0=all): spawns CltHitSubMissile1 ('teethexplode') and returns 1.
  // - On non-matching hostile target: returns 0 (vetoes HitSound, ExplosionMissile, and destruction — passes through!).
  if (pCltHitFunc === 9) {
    if (isWallHit || !hitUnit) {
      return finalizeImpact()
    }
    // 1.13c D2Client.dll 0x6FB669DA..0x6FB669EA: GetOwner(missile); skip ally-heal when !owner.
    const cltHit9Owner =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    if (cltHit9Owner && isFriendlyTargetForMissile113c(this, missile, hitUnit)) {
      if ((hitRow?.cHitPar1 ?? 1) > 0 && hitRow?.progOverlay) {
        this.attachUnitOverlay(hitUnit, hitRow.progOverlay, false)
      }
      return finalizeImpact()
    }
    const cHitPar2 = hitRow?.cHitPar2 ?? 1
    const matchesTarget =
      hitUnit.unitType === 'player'
        ? cHitPar2 === 0
        : cHitPar2 === 2
          ? isMonsterDemon113c(hitUnit)
          : isMonsterUndead113c(hitUnit)
    if (!matchesTarget) {
      return false
    }
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 204
    if (sub1Id >= 0) {
      const exp = this.spawnMissileByKey('teethexplode', hitX, hitY, hitX, hitY, {
        classId: 204,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      exp.vx = 0
      exp.vy = 0
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MISSMODE_CltHit13_GuidedArrow (0x6FB61350):
  // Missiles.txt #86 `guidedarrow`, #193 `bonespirit`, #329 `monbonespirit` (AlwaysExplode=1).
  if (pCltHitFunc === 13) {
    const owner =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    const missileArea = this.resolveAreaFromRevealedRooms(missile.x, missile.y) || this.areaId
    if (!owner || isUnitDead113c(owner) || isTownLevel(missileArea)) {
      return finalizeImpact()
    }
    const flags = missile.cltCountdown ?? 0
    if (!hitUnit && (flags & 4) !== 0) {
      return finalizeImpact()
    }
    if ((flags & 1) !== 0) {
      // 1.13c D2Client.dll 0x6FB613CE..0x6FB613E2: `cmp hitUnit, path->pTargetUnit; je ret1; xor eax, eax; ret`.
      // When `hitUnit != NULL`, even if `homingTarget` was cleared (NULL), `hitUnit !== NULL` returns 0 (pass through).
      if (
        hitUnit &&
        (missile.homingTarget === undefined ||
          hitUnit.unitType !== missile.homingTarget.unitType ||
          hitUnit.id !== missile.homingTarget.id)
      ) {
        return false
      }
      return finalizeImpact()
    }
    if ((flags & 2) !== 0) {
      const rem = Math.max(0, (missile.maxTicks ?? 1) - (missile.ageTicks ?? 0))
      if (rem <= 0) {
        // Ground-seek range end: call sRetargetClosest (0x6FB61270 -> 0x6FB602E0); returns 0 to continue flying.
        return retargetHomingMissile0x6FB61270(this, missile) ? false : finalizeImpact()
      }
      // Mid-flight during ground-seek: return (flags >> 2) & 1 (0 while flags===2, 1 when flags===6).
      return ((flags >> 2) & 1) !== 0 ? finalizeImpact() : false
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MISSMODE_CltHit24_BoneSpear (0x6FB60800):
  // Missiles.txt #192 `bonespear` & #652 `viper_bonespear` (ExplosionMissile=`bonespearexplode`, CltHitSubMissile1=`teethexplode`).
  // On unit hit (pTarget != NULL): spawns CltHitSubMissile1 (`teethexplode`) and returns 0 (suppresses HitSound,
  // `bonespearexplode`, and unit-hit destruction). On wall/expiry (pTarget == NULL): returns 1 (HitSound + `bonespearexplode`).
  if (pCltHitFunc === 24) {
    if (!isWallHit && hitUnit) {
      const subId = hitCltCols?.cltHitSubMissile[0] ?? -1
      const subKey =
        (subId >= 0 ? MISSILE_CLASS_ID_TO_KEY[subId] : undefined) ||
        hitRow?.cltHitSubMissile1 ||
        'teethexplode'
      const sub = this.spawnMissileByKey(subKey, hitX, hitY, hitX, hitY, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      sub.vx = 0
      sub.vy = 0
      return false
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MissCltHitFunc[31] (0x6FB605B0, Issue #1453): icebreaksmall (#272) / icebreakmedium (#273) /
  // icebreaklarge (#274) / catapult cold explosion (#417). Returns 0 for a unit hit (edx != 0); otherwise creates
  // icebreaksmallmelt (#344) for 272 and icebreaklargemelt (#345) for 273 / 274 / 417 copying direction and animSpeed=8.
  if (pCltHitFunc === 31) {
    if (!isWallHit && hitUnit) return false
    const missileId = hitRow?.id ?? missile.classId
    const meltKey = getIcebreakMeltMissile113c(missileId)
    if (meltKey !== undefined) {
      const melt = this.spawnMissileByKey(meltKey, hitX, hitY, hitX, hitY, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        direction: missile.direction,
        loopAnim: false,
      })
      melt.vx = 0
      melt.vy = 0
      melt.animSpeed = 8
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MISSMODE_CltHit44_InAirLanding (0x6FB60740):
  // Serves all 6 Missiles.txt rows with pCltHitFunc === 44:
  // #385 `bomb in air` -> #386 `bomb on ground`, #388 `shock field in air` -> #389 `shock field on ground`,
  // #412 `catapult spike in air` -> #413 `catapult spike on ground`, #496 `sentryspikeinair` -> #497 `sentryspikeonground`,
  // #503 `death mauler trail` -> #504 `death mauler trail fade`, #588 `baalcorpseexplodeexpl` -> #622 `baalcorpseexplodefade`.
  // Returns 0 on unit hit (edx != 0); on wall/expiry spawns CltHitSubMissile1 (+0x2C) at (hitX, hitY),
  // copies parent direction (#10042 -> #10706), locks direction flag 0x40 (#10520(path, 0)), copies TargetX (#11018 -> #10637).
  if (pCltHitFunc === 44) {
    if (!isWallHit && hitUnit) return false
    const subId = hitCltCols?.cltHitSubMissile[0] ?? -1
    const subKey =
      (subId >= 0 ? MISSILE_CLASS_ID_TO_KEY[subId] : undefined) || hitRow?.cltHitSubMissile1
    if (subKey) {
      const landed = this.spawnMissileByKey(subKey, hitX, hitY, hitX, hitY, {
        ...(subId >= 0 ? { classId: subId } : {}),
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        direction: missile.direction,
        fixedDirection: true,
      })
      landed.vx = 0
      landed.vy = 0
      if (missile.cltCountdown !== undefined) {
        landed.cltCountdown = missile.cltCountdown
      }
    }
    return finalizeImpact()
  }

  // 1.13c D2Client.dll MISSMODE_CltHit10_ProgOverlay (0x6FB62570) & CltHit[16] (0x6FB6681C..0x6FB66835):
  // Binary audit of all 64 CltHit slots confirms ONLY slots 9 (handled above), 10, 16, and 32 (handled explicitly)
  // read Missiles.txt `ProgOverlay` (+0x36). CltHit[16] checks GetOwner BEFORE attaching ProgOverlay (`0x6FB66824`).
  // Rows with pCltHitFunc=0 NEVER attach ProgOverlay on hit.
  if (!isWallHit && hitUnit && hitRow?.progOverlay && (pCltHitFunc === 10 || pCltHitFunc === 16)) {
    const progAllowed =
      pCltHitFunc !== 16 ||
      (missile.ownerType !== undefined &&
        missile.ownerId !== undefined &&
        this.getUnit(missile.ownerType, missile.ownerId) !== undefined)
    if (progAllowed) {
      this.attachUnitOverlay(hitUnit, hitRow.progOverlay, false)
    }
  }

  // Druid Elemental hit effects: Twister stun (state 21 + 'stun' overlay), Arctic Blast chill (States.txt cold 11;
  // 29 is 'convicted' and would draw the Conviction overlays).
  if (!isWallHit && hitUnit) {
    // 1.13c States.txt row 20 (chillingarmor): cltevent=hitbymissile (3), clteventfunc=1 (0x6FB24210);
    // executes registered client unit event carrying stat 350/351, verifying owner, hostility (0x6FB562A0), and ReturnFire.
    runChillingArmorCltEvent0x6FB24210(
      this,
      hitUnit,
      missile,
      isReturnFireMissile113c(missile.missileKey),
    )
    if (missile.missileKey === 'twister') {
      hitUnit.states.add(21)
      this.attachUnitOverlay(hitUnit, 'stun', false)
    } else if (missile.missileKey === 'arcticblast1' || missile.missileKey === 'arcticblast2') {
      addPredictedTimedState113c(
        hitUnit,
        COLD_STATE_ID_113C,
        this.frameCount + arcticBlastColdFrames113c(missile.skillLevel ?? 1),
      )
    }
  }

  const expKey = missile.explosionMissile || ''

  const hitResultA = dispatchMissileHitFuncsA.call(this, missile, hitX, hitY, isWallHit, hitUnit, hitRow, hitCltCols, pCltHitFunc, finalizeImpact)
  if (hitResultA !== undefined) return hitResultA

  const hitResultB = dispatchMissileHitFuncsB.call(this, missile, hitX, hitY, isWallHit, hitUnit, hitRow, hitCltCols, pCltHitFunc, expKey, finalizeImpact)
  if (hitResultB !== undefined) return hitResultB

  // 1.13c MissCltHitFunc[16] (0x6fb667d0 -> 0x6FB51A50 FindNextTargetByGuid):
  // With bounce count (data +0x28) > 1, spawns a NEW missile of the same row from hitUnit toward the
  // next target chosen by ascending dwUnitId wrap-around (smallest dwUnitId > hitUnit.id, wrapping to
  // smallest <= hitUnit.id), enforcing LOS mask 0x4, STATE_JUSTHIT (86) exclusion, and full hostility
  // across players, monsters, mercs, and pets (filter 0x88583 | 0xA280).
  if (!isWallHit && hitUnit && missileCltColsByName113c(missile.missileKey ?? '')?.pCltHitFunc === 16) {
    const cnt = missile.cltCountdown ?? 0
    const radius =
      cnt > 1
        ? tryCltHit16Radius113c(
            missileCltColsByName113c(missile.missileKey ?? '')?.cHitPar[0] ?? 0,
            missile.sourceSkillId,
          )
        : 0
    if (radius > 0) {
      // 1.13c D2Client.dll 0x6FB6681C..0x6FB66827: GetOwner(missile); return 1 (no bounce) when owner missing/despawned.
      const ownerUnit =
        missile.ownerType !== undefined && missile.ownerId !== undefined
          ? this.getUnit(missile.ownerType, missile.ownerId)
          : undefined
      if (ownerUnit) {
        const mx = Math.floor(missile.x)
        const my = Math.floor(missile.y)
        const nextRes = findNextTargetByGuid0x6FB51A50(
          this,
          ownerUnit,
          mx,
          my,
          radius,
          0x88583,
          hitUnit.id,
        )
        const target =
          nextRes.target &&
          !(nextRes.target.id === hitUnit.id && nextRes.target.unitType === hitUnit.unitType)
            ? nextRes.target
            : undefined
        if (target) {
          const child = this.spawnMissileByKey(missile.missileKey ?? '', mx, my, target.x, target.y, {
            classId: missile.classId,
            ownerType: ownerUnit.unitType,
            ownerId: ownerUnit.id,
            sourceSkillId: missile.sourceSkillId,
            skillLevel: missile.skillLevel,
            pierce: false,
          })
          child.cltCountdown = cnt - 1
          child.lastCollideUnitKey = hitUnit.key ?? makeUnitKey(hitUnit.unitType, hitUnit.id)
          child.hitUnitIds = new Set([hitUnit.id])
          child.piercedTargets = child.hitUnitIds
          child.lastCollideUnitId = hitUnit.id
        }
      }
    }
    missile.pierce = false
  }
  return finalizeImpact()
}
