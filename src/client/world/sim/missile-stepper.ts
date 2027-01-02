/**
 * Per-missile frame stepping coordinator (`src/client/world/sim/missile-stepper.ts`).
 */

import { getMissileSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import { getMissileTerrainCollisionMask113c } from '../../../common/path/index.ts'
import { missileCltColsByName113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES, MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { cltHit33Bursts, MEPHISTO_FLYING_ROCKS_BIG_113C, NIHLITHAK1_MISSILE } from '../boss-death-cltdo-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { pathEnteredNewSubtile } from '../missile-cltdo8-trail-113c.ts'
import {
  HF_CONTROL_MISSILE,
  HF_FRAGMENT1_MISSILE,
  HF_FRAGMENT2_MISSILE,
  HF_FRAGMENT3_MISSILE,
  HF_SPIRIT1_MISSILE,
  hfFragmentDelay,
} from '../quest-fx-hellforge-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { stepMissileUnitCollision } from './missile-collision.ts'
import { stepMissilePreStepDoFuncs } from './missile-do-funcs-1.ts'
import { stepMissileCurseAndCltDo4, stepMissileQuestFxControllersA } from './missile-do-funcs-2.ts'
import { stepMissileQuestFxControllersB } from './missile-do-funcs-3.ts'
import { stepMissilePostStepEmitters } from './missile-do-funcs-4.ts'
import {
  ensureCachedMissileRows,
  getMissileFrameAcc256,
  isUnitDead113c,
  setMissileFrameAcc256,
} from './missile-helpers.ts'
import { stepMissileMotion, stepMissileWallCollision } from './missile-physics.ts'

export function stepMissileUnitImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  isDoubleStepSecondPass = false,
): void {
  ensureCachedMissileRows(unit)
  const stepMissileRow = unit.cachedStepMissileRow
  const cltRow = unit.cachedCltMissileRow
  // 1.13c per-frame missile dispatch 0x6fb61af0 (0x6fb61b42..0x6fb61bc9): a missile whose Missiles.txt `Town` flag
  // (dwFlags bit 10) is clear is removed (0x6fb61720) while its OWN room is a town room (#10057), before its CltDoFunc.
  if (cltRow !== undefined && !cltRow.town) {
    let inTown = false
    if (this._revealedRooms.size > 0) {
      if (this.hasRevealedTownRoom || isTownLevel(this.areaId)) {
        const missileRoomArea = this.resolveAreaFromRevealedRooms(unit.x, unit.y)
        inTown = isTownLevel(missileRoomArea > 0 ? missileRoomArea : this.areaId)
      }
    } else {
      inTown = isTownLevel(this.areaId)
    }
    if (inTown) {
      this._units.delete(unit.key)
      return
    }
  }

  // 1.13c D2Client.dll MISSMODE_CltDo43_FollowOwner (0x6FB62890):
  // Serves 6 rows: #392 `blade creeper`, #406 `catapultchargedball on`, #410/#415/#418/#421 `catapult*ball on`.
  // Runs INSTEAD of CltDo[1]: never decrements Range, never expires or collides while owner is alive.
  // - !pOwner -> remove silently (0x6FB61720)
  // - dead player/monster owner -> ClientHitExplode(pUnit, NULL, 0) (0x6FB628B9..0x6FB628C8) then remove
  // - living owner -> snap to owner (x,y), advance animation frame, return.
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 43) {
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (!ownerUnit) {
      this._units.delete(unit.key)
      return
    }
    if ((ownerUnit.unitType === 'player' || ownerUnit.unitType === 'monster') && isUnitDead113c(ownerUnit)) {
      if (unit.alwaysExplode) {
        this.triggerMissileImpact(unit, unit.x, unit.y, false)
      }
      const expSound = getMissileSoundEntry113c(unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''))
      if (expSound && expSound.travelSound > 0) {
        this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
      }
      this._units.delete(unit.key)
      return
    }
    unit.x = ownerUnit.x
    unit.y = ownerUnit.y
    unit.vx = 0
    unit.vy = 0
    const animSpeed43 = Math.max(1, unit.animSpeed ?? 16)
    const totalFrames43 = Math.max(1, unit.totalFrames ?? 1)
    const nextVisTick = (unit._cltDo43AnimTick ?? 0) + 1
    unit._cltDo43AnimTick = nextVisTick
    const rawF43 = (unit.initialFrame ?? 0) + Math.floor((nextVisTick * animSpeed43) / 16)
    unit.frame = unit.loopAnim === false ? Math.min(totalFrames43 - 1, rawF43) : rawF43 % totalFrames43
    return
  }

  const prevX = unit.x
  const prevY = unit.y
  const prevAgeTicks = unit.ageTicks ?? 0
  const remBeforeStep = Math.max(0, (unit.maxTicks ?? 1) - prevAgeTicks)

  if (!isDoubleStepSecondPass && stepMissilePreStepDoFuncs.call(this, unit, stepMissileRow, cltRow, prevX, prevY, prevAgeTicks, remBeforeStep)) return

  const vx = unit.vx ?? 0
  const vy = unit.vy ?? 0
  const isMeteor3D =
    unit.missileKey === 'meteor' ||
    unit.missileKey === 'meteortail' ||
    unit.missileKey === 'vampiremeteor' ||
    unit.missileKey === 'royalstrikemeteor' ||
    unit.missileKey === 'royalstrikemeteortail'
  const isQuestFxController =
    unit.missileKey === 'denofevillight' ||
    unit.missileKey === 'cairnstones' ||
    unit.missileKey === 'cairnstonesground' ||
    unit.missileKey === 'diablo appears' ||
    unit.missileKey === 'cairn stones bolt' ||
    unit.missileKey === 'andycontrol0' ||
    unit.missileKey === 'andycolumnfirebase' ||
    unit.missileKey === 'andyfirewallmaker' ||
    unit.missileKey === 'durieldeathcontrol' ||
    unit.missileKey === 'brdeathcontrol' ||
    unit.missileKey === 'radamentdeath' ||
    unit.missileKey === 'queendeathcenter' ||
    unit.missileKey === 'mephistodeathcontrol' ||
    unit.missileKey === 'mephistofirewallmaker' ||
    unit.missileKey === 'mephistodonotdraw' ||
    unit.missileKey === 'mephistoflyingrocksbig' ||
    unit.missileKey === 'mephistoflyingrockssmall' ||
    unit.missileKey === 'izual control' ||
    unit.missileKey === 'diabwallmaker' ||
    unit.missileKey === 'overseercontrol' ||
    unit.missileKey === 'nehlithakcontrol' ||
    unit.missileKey === 'ancient death center' ||
    unit.missileKey === 'baalfx control' ||
    unit.missileKey === 'baal taunt control' ||
    unit.missileKey === 'horadricstaff' ||
    unit.missileKey === 'horadriclight' ||
    unit.missileKey === 'horadriclightning' ||
    unit.missileKey === 'dust' ||
    unit.missileKey === 'orbmist' ||
    unit.missileKey === 'orbmisttrail' ||
    unit.missileKey === 'orbmistfade' ||
    unit.missileKey === 'towermist' ||
    unit.missileKey === 'towermisttrail' ||
    unit.missileKey === 'towermistfade' ||
    unit.missileKey === 'towerchestspawner' ||
    // Hell Forge show (Missiles.txt 373..377: no CollideType / ClientCol).
    (unit.classId >= HF_CONTROL_MISSILE && unit.classId <= HF_SPIRIT1_MISSILE)
  const hasPendingAccel =
    (unit.dwAccel ?? unit.accel ?? 0) > 0 &&
    (unit.dwVelocity ?? 0) < (unit.dwMaxVelocity ?? ((stepMissileRow?.maxVel ?? 32) << 8))
  const isMoving =
    vx !== 0 || vy !== 0 || unit.missileKey === 'blessedhammer' || isMeteor3D || hasPendingAccel

  // 1.13c D2Client.dll CltDo[1] (0x6FB61843..0x6FB61893):
  // - Activate pre-increment check: isActive = (prevAgeTicks >= activateThresholdTicks)
  // - InitSteps: clear clientInitStepsFlag when isActive && prevAgeTicks > initSteps (0x6FB6185C..0x6FB6186D)
  // - 3D trajectory step (0x6FB77FB0): when stopped && explodeOnStop (flag 0x1 set, flag 0x8 clear), trigger early ClientHitExplode(pUnit, NULL, 1).
  const activateThresholdTicks = unit.cltActivateTicks ?? stepMissileRow?.activate ?? cltRow?.activate ?? 0
  const isActive = prevAgeTicks >= activateThresholdTicks
  if (isActive && prevAgeTicks > (unit.initSteps ?? 0)) {
    if (unit.clientInitStepsFlag) {
      unit.clientInitStepsFlag = false
    }
    // 1.13c D2Client.dll 0x6FB6186D: clears UNITFLAGEX_NODRAW (0x40000) once missile activates past InitSteps (e.g. DeathMaul #308).
    if (unit.clientNoDraw) {
      unit.clientNoDraw = false
    }
  }
  const traj3d = unit.traj3d
  if (stepMissileMotion.call(this, unit, isDoubleStepSecondPass, stepMissileRow, cltRow, prevAgeTicks, vx, vy, isMeteor3D, isMoving, traj3d)) return

  unit.ageTicks = (unit.ageTicks ?? 0) + 1
  if (!isDoubleStepSecondPass) {
    unit._cltNewSubtile = pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y)
  }
  if (unit.lobPeakAltitude !== undefined && (unit.maxTicks ?? 0) > 0) {
    const t = Math.min(1, Math.max(0, unit.ageTicks / unit.maxTicks!))
    unit.altitude = Math.round(4 * unit.lobPeakAltitude * t * (1 - t))
  }
  const animSpeed = Math.max(1, unit.animSpeed ?? 16)
  const totalFrames = Math.max(1, unit.totalFrames ?? 1)
  // 1.13c D2Client.dll 0x6FB61893..0x6FB618B5 & 0x6FB61A54..0x6FB61A90 (`D2Common.#10759`/`#10023`/`#10426`):
  // Incremental 8.8 fixed-point frame advance (`nGfxCurrentFrame += animSpeed << 4`), frozen while `!isActive`,
  // with SubLoop wrap (`#10023`) gated strictly on `LoopAnim !== 0 && SubLoop === 1 && remBeforeStep > (totalFrames - subStop + 1)`.
  if (isActive) {
    const wAnimSpeed = animSpeed << 4
    const nFrameCount = totalFrames << 8
    let frameAcc256 = getMissileFrameAcc256(unit)
    if (unit.loopAnim !== false) {
      if (
        unit.subLoop === 1 &&
        unit.subStart !== undefined &&
        unit.subStop !== undefined &&
        unit.subStop > unit.subStart &&
        remBeforeStep > totalFrames - unit.subStop + 1
      ) {
        // D2Common.#10023 (0x6FD7F060): AdvanceFrameSubLoop(pUnit, subStart, subStop)
        frameAcc256 += wAnimSpeed
        const subStop256 = unit.subStop << 8
        if (frameAcc256 >= subStop256) {
          frameAcc256 += (unit.subStart << 8) - subStop256
        }
      } else {
        // D2Common.#10759 (0x6FD7F090): AdvanceFrame
        frameAcc256 += wAnimSpeed
        if (frameAcc256 >= nFrameCount) {
          frameAcc256 -= nFrameCount
        }
      }
    } else if (frameAcc256 + wAnimSpeed < nFrameCount) {
      // LoopAnim === 0: advance only while !IsAtEndOfFrameCycle (#10426), else hold final frame.
      frameAcc256 += wAnimSpeed
      if (frameAcc256 >= nFrameCount) {
        frameAcc256 -= nFrameCount
      }
    }
    setMissileFrameAcc256(unit, frameAcc256, totalFrames)
  }

  // 1.13c D2Client.dll 0x6FB618F7..0x6FB6195C (`CltSrcTown`):
  // When active and `CltSrcTown > 0`, if owner is missing or in a town room, cap remaining frames to `CltSrcTown`
  // (and if `LoopAnim == 0`, jump frame to `max(0, totalFrames - CltSrcTown)`).
  if (isActive && cltRow && cltRow.cltSrcTown > 0 && unit.ageTicks < (unit.maxTicks ?? 1)) {
    const srcOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const ownerArea =
      srcOwner !== undefined
        ? (this.resolveAreaFromRevealedRooms(srcOwner.x, srcOwner.y) || this.areaId)
        : 0
    const ownerInTown =
      srcOwner === undefined ||
      (srcOwner as ClientUnit & { readonly inTown?: boolean }).inTown === true ||
      isTownLevel(ownerArea)
    if (ownerInTown) {
      const remAfterStep = (unit.maxTicks ?? 1) - unit.ageTicks
      if (remAfterStep >= cltRow.cltSrcTown) {
        unit.maxTicks = unit.ageTicks + cltRow.cltSrcTown
        if (unit.loopAnim === false && totalFrames > cltRow.cltSrcTown) {
          unit.frame = totalFrames - cltRow.cltSrcTown
        }
      }
    }
  }

  const mSeed = unit.missileSeed ?? this._questFxSeed
  if (!isDoubleStepSecondPass) {
    if (stepMissileCurseAndCltDo4.call(this, unit, cltRow, prevX, prevY, prevAgeTicks, remBeforeStep)) return
    if (!stepMissileQuestFxControllersA.call(this, unit, cltRow, prevX, prevY, prevAgeTicks, remBeforeStep, mSeed) && stepMissileQuestFxControllersB.call(this, unit, cltRow, prevAgeTicks, remBeforeStep)) return
    if (stepMissilePostStepEmitters.call(this, unit, stepMissileRow, cltRow, prevX, prevY, prevAgeTicks, remBeforeStep)) return
  } // end if (!isDoubleStepSecondPass)

  // Wall / obstacle collision check along the step segment (1.13c D2Game:0x6FC5F320 / 0x6FD5D580):
  // Runs immediately on every step regardless of `Activate` (only unit collision is delayed by `Activate`),
  // and only when crossing into a new sub-tile (`enteredNewSubtile`).
  const missileCollideType = unit.cachedMissileCollideType ?? 3
  const missileTerrainMask = getMissileTerrainCollisionMask113c(missileCollideType)
  const missileSize = cltRow?.size ?? 0
  if (
    isMoving &&
    !isMeteor3D &&
    !isQuestFxController &&
    (unit.traj3d === undefined || unit.traj3d.bounce === true) &&
    unit.lobPeakAltitude === undefined &&
    ((unit.altitude ?? 0) <= 0 || unit.traj3d?.bounce === true) &&
    missileTerrainMask !== 0
  ) {
    if (stepMissileWallCollision.call(this, unit, prevX, prevY, missileCollideType, missileSize)) return
  }

  // Hostile / friendly unit collision check along the step segment (0x6FB6195C..0x6FB61A1E):
  // - Requires `isActive` (`prevAgeTicks >= Activate`, 0x6FB618EF)
  // - Excludes `CollideType === 0`, `CollideType === 6` (0x6FB61980), and `ClientCol === 0` (0x6FB6199C)
  const clientColEnabled = cltRow !== undefined ? cltRow.clientCol !== 0 : true
  const effHitFunc = cltRow?.pCltHitFunc ?? stepMissileRow?.pCltHitFunc ?? 0
  if (
    isActive &&
    clientColEnabled &&
    missileCollideType !== 0 &&
    missileCollideType !== 4 &&
    missileCollideType !== 6 &&
    (isMoving || Boolean(stepMissileRow?.progOverlay && stepMissileRow?.nextHit)) &&
    !isMeteor3D &&
    !isQuestFxController &&
    (unit.traj3d === undefined || unit.traj3d.bounce === true) &&
    unit.lobPeakAltitude === undefined &&
    ((unit.altitude ?? 0) <= 0 || unit.traj3d?.bounce === true) &&
    unit.emitterKind !== 'frozenorb' &&
    unit.missileKey !== 'armageddonrock' &&
    unit.missileKey !== 'armageddontail' &&
    unit.missileKey !== 'diablogeddonrock' &&
    unit.missileKey !== 'diablogeddontail' &&
    unit.missileKey !== 'firewallmaker' &&
    unit.missileKey !== 'vampirefirewallmaker' &&
    unit.missileKey !== 'countessfirewallmaker'
  ) {
    if (stepMissileUnitCollision.call(this, unit, stepMissileRow, cltRow, prevX, prevY, prevAgeTicks, missileCollideType, missileSize, effHitFunc)) return
  }

  // Lifetime / range expiry check
  if (unit.ageTicks >= (unit.maxTicks ?? 1)) {
    if (unit.emitterKind === 'frozenorb') {
      this.triggerMissileImpact(unit, unit.x, unit.y, false)
    } else if (unit.classId === HF_FRAGMENT1_MISSILE && unit.missileKey === 'hffragment1') {
      // 1.13c range end runs MissCltHitFunc[42] (0x6fb65300): requires valid owner (`0x6fb65308..0x6fb65311`),
      // spawns hffragment2 at the shard with TargetX copied.
      const f1Owner =
        unit.ownerType !== undefined && unit.ownerId !== undefined
          ? this.getUnit(unit.ownerType, unit.ownerId)
          : undefined
      if (f1Owner) {
        const f2 = this.spawnMissileByKey('hffragment2', unit.x, unit.y, unit.x, unit.y, {
          classId: HF_FRAGMENT2_MISSILE,
          ownerType: f1Owner.unitType,
          ownerId: f1Owner.id,
        })
        f2.vx = 0
        f2.vy = 0
        f2.cltCountdown = unit.cltCountdown
      }
      this.triggerMissileImpact(unit, unit.x, unit.y, false)
    } else if (unit.classId === HF_FRAGMENT2_MISSILE && unit.missileKey === 'hffragment2') {
      // 1.13c range end runs MissCltHitFunc[43] (0x6fb651c0): requires valid owner (`0x6fb651ec..0x6fb651f5`),
      // creates hffragment3 (flags 0x8005: start here, velocity 0, range = Range of row 373 hfcontrol),
      // copies TargetX, sets TargetY = RAND(35) + 10, and triggers impact so HitSound (`quest_hellforge_flash_1`) fires.
      const f2Owner =
        unit.ownerType !== undefined && unit.ownerId !== undefined
          ? this.getUnit(unit.ownerType, unit.ownerId)
          : undefined
      if (f2Owner) {
        const f3 = this.spawnMissileByKey('hffragment3', unit.x, unit.y, unit.x, unit.y, {
          classId: HF_FRAGMENT3_MISSILE,
          ownerType: f2Owner.unitType,
          ownerId: f2Owner.id,
          maxTicks: CANONICAL_113C_MISSILES.hfcontrol!.range,
        })
        f3.vx = 0
        f3.vy = 0
        f3.cltCountdown = unit.cltCountdown
        f3.cltCountdownY = hfFragmentDelay(unit.seed)
      }
      this.triggerMissileImpact(unit, unit.x, unit.y, false)
    } else if (unit.classId === NIHLITHAK1_MISSILE && unit.missileKey === 'nihlithak1') {
      // 1.13c range end runs MissCltHitFunc[60] (0x6fb65770): CltHitSubMissile1 (nihlithak2) and CltHitSubMissile2
      // (nehlithakbonechips) at the missile, the second with static trajectory z = cHitPar1 << 11 (vz = 0).
      const row = missileCltColsByName113c('nihlithak1')!
      const subs = [row.cltHitSubMissile[0], row.cltHitSubMissile[1]]
      for (let i = 0; i < subs.length; i++) {
        const subId = subs[i]!
        if (subId < 0) continue
        const sub = this.spawnMissileByKey(MISSILE_CLASS_ID_TO_KEY[subId]!, unit.x, unit.y, unit.x, unit.y, {
          classId: subId,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        sub.vx = 0
        sub.vy = 0
        if (i === 1) {
          const zPx = row.cHitPar[0]
          sub.traj3d = {
            z: zPx << TRAJ_FIXED_SHIFT,
            vz: 0,
            az: 0,
            targetZ: zPx,
            rising: false,
            stopped: true,
          }
          sub.altitude = zPx
        }
      }
      this.triggerMissileImpact(unit, unit.x, unit.y, false)
    } else if (unit.missileKey === 'mephistoflyingrocksbig') {
      // 1.13c range end (0x6fb615c8) runs MissCltHitFunc[33] (0x6fb65dd0): requires valid owner (`0x6fb65e2a`),
      // spawns TargetX (RAND(5) from CltDoFunc 26) CltHitSubMissile1 mephistoflyingrockssmall (`flags = 0x102`:
      // ballistic Z lob `0x100`, no `0x400` clamp) within max(3, cHitPar1), then ExplosionMissile mephistoexplosionbig.
      const rockOwner =
        unit.ownerType !== undefined && unit.ownerId !== undefined
          ? this.getUnit(unit.ownerType, unit.ownerId)
          : undefined
      if (rockOwner) {
        const bursts = cltHit33Bursts(unit.seed, unit.cltCountdown ?? 0, MEPHISTO_FLYING_ROCKS_BIG_113C.cHitPar1)
        for (const b of bursts) {
          this.spawnMissileByKey(
            MEPHISTO_FLYING_ROCKS_BIG_113C.cltHitSubMissile1,
            unit.x,
            unit.y,
            unit.x + b.dx,
            unit.y + b.dy,
            {
              ownerType: rockOwner.unitType,
              ownerId: rockOwner.id,
              skillLevel: b.level,
              lob: true,
              lobHeight: 0,
              lobClampRange: false,
            },
          )
        }
      }
      this.triggerMissileImpact(unit, unit.x, unit.y, false)
    } else if (unit.missileKey === 'mephistodonotdraw') {
      // 1.13c range end (0x6FB615C8, Range = 70) runs MissCltHitFunc[34] (0x6FB607E0):
      // resolves the missile owner via 0x6FB560D0 and sets `pOwner->dwFlagsEx |= 0x40000` (UNITFLAG_DONOTDRAW),
      // hiding both Mephisto's corpse and his swirling white mist overlay (`MephistoOverlay` #122).
      const owner =
        unit.ownerId !== undefined
          ? unit.ownerType !== undefined
            ? this.getUnit(unit.ownerType, unit.ownerId)
            : this._monsters.get(unit.ownerId)
          : undefined
      if (owner) {
        owner.clientNoDraw = true
      }
    } else if (
      (unit.alwaysExplode ||
        unit.missileKey === 'towermisttrail' ||
        unit.missileKey === 'moltenboulderemerge' ||
        unit.missileKey === 'taintedsunflash') &&
      unit.missileKey !== 'orbmisttrail'
    ) {
      // 1.13c D2Client.dll 0x6FB61A95 -> 0x6FB61420 (AlwaysExplode=1):
      // Invokes ClientHitExplode unconditionally (including HitSound-only AlwaysExplode=1 rows like
      // `hffragment3`, `catapult spike explosion`, `bladefury1..3`, `bladefragment1..3`).
      // If CltHitFunc returns 0 (e.g. CltHit[13] ground-seek retarget resetting lifetime), keep missile alive!
      const rangeAccepted = this.triggerMissileImpact(unit, unit.x, unit.y, false)
      if (!rangeAccepted && unit.ageTicks < (unit.maxTicks ?? 1)) {
        return
      }
    }
    const expSoundEntry = getMissileSoundEntry113c(
      unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
    )
    if (expSoundEntry && expSoundEntry.travelSound > 0) {
      this.pushSoundRequest({
        kind: 'missile-destroy',
        entityId: unit.id,
      })
    }
    this._units.delete(unit.key)
    return
  }

  // 1.13c D2Client.dll 0x6FB6180A..0x6FB61841 & 0x6FB61A1E..0x6FB61A4F (switch table 0x6FB61AD0):
  // In SP / local-host games (GameType in {0, 1, 6, 8}), local-player moving missiles execute CltDo[1]
  // a second time on their first elapsed frame (`ageTicks === 1`).
  if (
    !isDoubleStepSecondPass &&
    isActive &&
    unit.ageTicks === 1 &&
    (this.gameType === 0 || this.gameType === 1 || this.gameType === 6 || this.gameType === 8) &&
    unit.ownerType === 'player' &&
    (unit.ownerId === this.selfId || (this.selfId === 0 && unit.ownerId === 1)) &&
    ((unit.dwVelocity ?? 0) !== 0 || (unit.vx ?? 0) !== 0 || (unit.vy ?? 0) !== 0) &&
    this._units.has(unit.key)
  ) {
    stepMissileUnitImpl.call(this, unit, true)
  }
}
