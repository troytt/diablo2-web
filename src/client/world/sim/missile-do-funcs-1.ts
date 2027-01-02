/**
 * Pre-movement `MissCltDoFunc` handlers (`src/client/world/sim/missile-do-funcs-1.ts`).
 */

import { getMissileSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import { d2Rand } from '../../../common/drlg/light-grid.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../../common/rng/d2-rng.ts'
import { missileCltCols113c, type MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { nehlithakOrbitTarget } from '../boss-death-cltdo-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { subtileTrailSpawn } from '../missile-cltdo-subtile-113c.ts'
import { cltDo8SubInit, pathEnteredNewSubtile } from '../missile-cltdo8-trail-113c.ts'
import { unitDistance113c } from '../nec-poison-bone-113c.ts'
import { HF_SPIRIT_AZ, hfSpiritTick } from '../quest-fx-hellforge-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import { isWorldstoneShakeLevel, WORLDSTONE_SHAKE, worldstoneShakeTick } from '../quest-fx-worldstone-113c.ts'
import { resolveExplicitTargetUnit0x6FB55F70 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  type CachedStepMissileRow,
  getMissileFrameAcc256,
  isMissileAtEndOfFrameCycle113c,
  isMissileOnScreen113c,
  isUnitDead113c,
  missileKeyByIdStrict113c,
  resolveOwnerTargetCoords0x6FB51340,
  setMissileFrameAcc256,
} from './missile-helpers.ts'
import {
  reaimMissileVelocity113c,
  spawnWorldstoneDebris0x6FB63B40,
  stepCltDo06FireWallMaker0x6FB692B0,
} from './missile-patterns.ts'
import { stepCltDo8Trail } from './missile-physics.ts'

/** Runs pre-movement `MissCltDoFunc` handlers (2, 11, 59, 41, 5, 60, 58, 66, 16, 49, 3, 8, 22, 44, 57, 15, 6, 47, 52). Returns `true` if the missile exited early. */
export function stepMissilePreStepDoFuncs(
  this: ClientWorldInternal,
  unit: ClientUnit,
  stepMissileRow: CachedStepMissileRow,
  cltRow: MissileCltColsRow113c | undefined,
  prevX: number,
  prevY: number,
  prevAgeTicks: number,
  remBeforeStep: number,
): boolean {
  // 1.13c D2Client.dll MISSMODE_CltDo02_GroundDecal (0x6FB63060):
  // Serves 6 rows: #18..21 `blood1/2`/`bigblood1/2`, #76 `sand pile`, #322 `dirt pile`.
  // At end of frame cycle, drops to ground layer (`flags |= 0x10000`) and zeroes velocity.
  // If visible on screen, resets remaining frames to 128 (`0x80`); if off-screen, culls via ClientHitExplode(pUnit, NULL, 0).
  if (cltRow !== undefined && cltRow.pCltDoFunc === 2) {
    if (isMissileAtEndOfFrameCycle113c(unit)) {
      unit.flags = ((unit.flags ?? 0) | 0x10000) >>> 0
      unit.dwVelocity = 0
      unit.vx = 0
      unit.vy = 0
    }
    if (isMissileOnScreen113c(this, unit)) {
      unit.maxTicks = prevAgeTicks + 128
    } else {
      if (unit.alwaysExplode) {
        this.triggerMissileImpact(unit, unit.x, unit.y, false)
      }
      const expSound = getMissileSoundEntry113c(unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''))
      if (expSound && expSound.travelSound > 0) {
        this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
      }
      this._units.delete(unit.key)
      return true
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[11] (`0x6FB62DC0`, 16 ground-decal rows incl. `corpseexplosion`,
  // `mephistoholedead`, `queendeathsplat1/2`, `grimward*stop`, `andydebrisexplosion3..5`, `tower death`,
  // `vine beast attack/death`, `recycler explosion`):
  // When `D2Common.#10426` (`IsAtEndOfFrameCycle`) returns true, sets `UNITFLAG_DEAD` (`0x10000` -> ground layer),
  // immediately destroys the light map (`missileNoLight = true`), and RETURNS WITHOUT calling CltDo[1] so the final
  // frame persists as a static ground decal until room unload.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 11) {
    if (isMissileAtEndOfFrameCycle113c(unit)) {
      unit.flags = ((unit.flags ?? 0) | 0x10000) >>> 0
      unit.missileNoLight = true
      const lastFrame = Math.max(0, (unit.totalFrames ?? 1) - 1)
      setMissileFrameAcc256(unit, lastFrame << 8, unit.totalFrames ?? 1)
      return true
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[59] (`0x6FB61CC0`, `#570..573 world stone chip 1..4`):
  // Computes `nMinZ = -TargetX`, `nMaxZ = TargetY`, `nPosZ = traj ? (traj->z >> 11) : 0` (`0x6FB61CEE`);
  // removes immediately if outside bounds.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 59) {
    const nMinZ = -(unit.cltCountdown ?? 0)
    const nMaxZ = unit.cltCountdownY ?? 0
    const nPosZ = unit.traj3d !== undefined ? unit.traj3d.z >> 11 : 0
    if (nPosZ < nMinZ || nPosZ > nMaxZ) {
      this._units.delete(unit.key)
      return true
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[41] (`0x6FB624A0`, `#377 hfspirit1`):
  // Runs BEFORE CltDo[1] Z-step and frame advance: at elapsed == 8 zeroes traj ax/ay, sets az = 0x100, and halves
  // animSpeed (`sar 1`); at elapsed == 35 doubles animSpeed (`shl 1`).
  if (cltRow !== undefined && cltRow.pCltDoFunc === 41) {
    const t = hfSpiritTick(prevAgeTicks)
    if (t.accelerate && unit.traj3d) {
      unit.traj3d.ax = 0
      unit.traj3d.ay = 0
      unit.traj3d.az = HF_SPIRIT_AZ
    }
    if (t.animSpeedFactor !== null) {
      unit.animSpeed = t.animSpeedFactor < 1 ? (unit.animSpeed ?? 16) >> 1 : (unit.animSpeed ?? 16) << 1
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[5] (`0x6FB62F90`, 19 ground-fire rows incl. `firewall`, `blaze`, `meteorfire`,
  // `immolationfire`, `mephistofirewall`, `andyfirewall`, `andycolumnfirebase`):
  // Runs BEFORE CltDo[1] on ALL pCltDoFunc === 5 rows (even LoopAnim === 0):
  // (a) `nFrame === subStart - 1` -> `nFrame += RAND(unit.seed, subStop - subStart)`
  // (b) else `remBeforeStep === subStart` -> `max(0, subStart - 3)` (becomes `subStart - 2` after CltDo[1])
  // (c) else `remBeforeStep < subStart` -> `max(0, nFrame - 2)` (net -1/tick reverse emergence)
  if (cltRow !== undefined && cltRow.pCltDoFunc === 5) {
    const subStart5 = unit.subStart ?? stepMissileRow?.subStart ?? 0
    const subStop5 = unit.subStop ?? stepMissileRow?.subStop ?? 0
    const totalF5 = Math.max(1, unit.totalFrames ?? 1)
    if (subStart5 > 0) {
      const curAcc = getMissileFrameAcc256(unit)
      const nFrame = curAcc >> 8
      if (subStop5 > subStart5 && nFrame === subStart5 - 1) {
        const jump = d2Rand(unit.seed, subStop5 - subStart5)
        setMissileFrameAcc256(unit, (nFrame + jump) << 8, totalF5)
      } else if (remBeforeStep === subStart5) {
        setMissileFrameAcc256(unit, Math.max(0, subStart5 - 3) << 8, totalF5)
      } else if (remBeforeStep < subStart5) {
        setMissileFrameAcc256(unit, Math.max(0, nFrame - 2) << 8, totalF5)
      }
    }
  }

  // 1.13c D2Client.dll MISSMODE_CltDo60_HurricaneOrbit (0x6FB61C00):
  // Serves #581..586 (`hurricaneswoosh`, `hurricanecart`, `hurricanerock`, `hurricanesack`, `hurricanetree`, `hurricanevase`).
  // On even elapsed frames (`elapsed % 2 === 0`), reads fixed center `(TargetX, TargetY)`, computes tangent
  // `(+(y - TargetY), -(x - TargetX))`, steers at table velocity (`dwVelocity`), and tail-calls CltDo[1].
  const isHurricaneOrbit =
    cltRow?.pCltDoFunc === 60 ||
    unit.missileKey === 'hurricaneswoosh' ||
    unit.missileKey === 'hurricanerock' ||
    unit.missileKey === 'hurricanetree' ||
    unit.missileKey === 'hurricanecart' ||
    unit.missileKey === 'hurricanesack' ||
    unit.missileKey === 'hurricanevase'
  if (isHurricaneOrbit && prevAgeTicks % 2 === 0) {
    const cx = unit.cltCountdown ?? unit.originX ?? unit.x
    const cy = unit.cltCountdownY ?? unit.originY ?? unit.y
    const bx = unit.x - cx
    const by = unit.y - cy
    const tx = by
    const ty = -bx
    const tLen = Math.hypot(tx, ty)
    const tableSpeed =
      (unit.dwVelocity ?? 0) > 0
        ? (16 * unit.dwVelocity!) / 65536
        : Math.hypot(unit.vx ?? 0, unit.vy ?? 0) || ((stepMissileRow?.vel ?? 20) * 12) / 256
    if (tLen > 1e-5 && tableSpeed > 0) {
      unit.vx = (tx / tLen) * tableSpeed
      unit.vy = (ty / tLen) * tableSpeed
      unit.direction = dir64FromPoints(0, 0, tx, ty, unit.direction)
    }
  }

  // 1.13c D2Client.dll MISSMODE_CltDo58_ChaosIce (0x6FB625D0):
  // Missiles.txt #569 `royalstrikechaosice` (CltParam1 = 3): every `max(1, Param1)` elapsed frames,
  // reseeds `unit.seed` from TargetX (`cltCountdown`), unpacks signed 16-bit `(ox, oy)` from TargetY (`cltCountdownY`),
  // bends by ±perpendicular/4 via LCG bit, steers path, saves updated lowSeed & `(sx, sy)`, and tail-calls CltDo[1].
  if ((cltRow?.pCltDoFunc === 58 || unit.missileKey === 'royalstrikechaosice')) {
    const cadence = Math.max(1, cltRow?.cltParam[0] ?? stepMissileRow?.cltParam1 ?? 3)
    if (prevAgeTicks % cadence === 0) {
      if (unit.cltCountdown !== undefined) {
        SEED_InitLowSeed(unit.seed, unit.cltCountdown >>> 0)
      }
      const packed = unit.cltCountdownY ?? 0
      let ox = (packed << 16) >> 16
      let oy = packed >> 16
      if (ox === 0 && oy === 0) {
        ox = Math.round((unit.vx ?? 1) * 16) || 20
        oy = Math.round((unit.vy ?? 0) * 16)
      }
      const bit = SEED_RollRandomNumber(unit.seed) & 1
      const tx = bit !== 0 ? -oy : oy
      const ty = bit !== 0 ? ox : -ox
      const sx = Math.trunc((4 * ox + tx) / 4) || 1
      const sy = Math.trunc((4 * oy + ty) / 4) || 1
      const curSpeed =
        Math.hypot(unit.vx ?? 0, unit.vy ?? 0) ||
        ((unit.dwVelocity ?? 0) > 0 ? (16 * unit.dwVelocity!) / 65536 : 0)
      const sLen = Math.hypot(sx, sy)
      if (sLen > 1e-5 && curSpeed > 0) {
        unit.vx = (sx / sLen) * curSpeed
        unit.vy = (sy / sLen) * curSpeed
        unit.direction = dir64FromPoints(0, 0, sx, sy, unit.direction)
      }
      unit.cltCountdown = unit.seed.lo >>> 0
      unit.cltCountdownY = ((sy & 0xffff) << 16) | (sx & 0xffff)
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[63] (`0x6FB61F20`, `nehlithakswoosh` #607 & `nehlithakdebris1..4` #608..611):
  // Runs BEFORE CltDo[1] movement using integer cell deltas `(t.tx - ix, t.ty - iy)` so the tangent orbit turn
  // applies on the current tick without fractional skew or 1-tick lag.
  if (
    cltRow !== undefined &&
    cltRow.pCltDoFunc === 63 &&
    unit.cltCountdown !== undefined &&
    unit.cltCountdownY !== undefined
  ) {
    const ix = Math.floor(unit.x)
    const iy = Math.floor(unit.y)
    const t = nehlithakOrbitTarget(ix, iy, unit.cltCountdown, unit.cltCountdownY)
    const speed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
    const ddx = t.tx - ix
    const ddy = t.ty - iy
    const d = Math.hypot(ddx, ddy)
    if (speed > 0 && d > 1e-6) {
      unit.vx = (ddx / d) * speed
      unit.vy = (ddy / d) * speed
      unit.direction = dir64FromPoints(0, 0, ddx, ddy, unit.direction)
      unit.targetX = t.tx
      unit.targetY = t.ty
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[66] (`0x6FB69EA0`, `worldstone shake` #639):
  // Runs INSTEAD of CltDo[1]: checks owner and owner's room level (131/132); if absent or outside 131/132,
  // removes via `0x6FB61720` directly WITHOUT calling CltHit[61] / `clearScreenShake()`.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 66) {
    const owner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const ownerRoomArea =
      owner !== undefined && this._revealedRooms.size > 0
        ? this.resolveAreaFromRevealedRooms(owner.x, owner.y)
        : 0
    const effArea = ownerRoomArea > 0 ? ownerRoomArea : this.areaId
    if (!owner || !isWorldstoneShakeLevel(effArea)) {
      this._units.delete(unit.key)
      return true
    }
    unit.x = owner.x
    unit.y = owner.y
    unit.vx = 0
    unit.vy = 0
    const t = worldstoneShakeTick(unit.cltCountdown ?? 0, unit.seed)
    if (t.shake) {
      this.startScreenShake(
        WORLDSTONE_SHAKE.sustainMs,
        WORLDSTONE_SHAKE.amplitude,
        WORLDSTONE_SHAKE.rampUpMs,
        WORLDSTONE_SHAKE.rampDownMs,
      )
      unit.cltCountdown = t.nextTargetX
    }
    if (t.debris) {
      const dxs = Math.floor(unit.x) + t.debris.ox
      const dys = Math.floor(unit.y) + t.debris.oy
      spawnWorldstoneDebris0x6FB63B40(this, unit, dxs, dys)
    }
    return true
  }

  // 1.13c D2Client.dll MissCltDoFunc[16] (`0x6FB68AA0`, `diabwallmaker` #179):
  // Runs BEFORE CltDo[1]: destroys if `CltSubMissile1 < 0` or `!owner`; checks `D2Common.#10203` (`_cltNewSubtile`);
  // rolls `RAND(4)` (`0x6FB68B20..0x6FB68B37`) and sets `noLight: true` (`flags = 0x4021`) whenever `RAND(4) !== 0`.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 16) {
    const sub1Id = cltRow.cltSubMissile[0]
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (sub1Id < 0 || !ownerUnit) {
      this._units.delete(unit.key)
      return true
    }
    if (Boolean(unit._cltNewSubtile)) {
      const subKey = missileKeyByIdStrict113c(sub1Id) ?? 'diabwall'
      const noLight = SEED_RollLimitedRandomNumber(unit.seed, 4) !== 0
      const px = Math.floor(prevX)
      const py = Math.floor(prevY)
      const dw = this.spawnMissileByKey(subKey, px, py, px, py, {
        classId: sub1Id,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: unit.sourceSkillId,
        skillLevel: unit.skillLevel,
        noLight,
      })
      dw.vx = 0
      dw.vy = 0
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[49] (`0x6FB62720`, `vines` #471 & `plague vines` #474):
  // Runs BEFORE CltDo[1]: removes if CltSubMissile1 < 0; every `max(1, CltParam1)` elapsed frames spawns
  // CltSubMissile1 (`vines trail` #472 / `plague vines trail` #475) via `0x6FB60A20`, passing full `skillLevel`
  // (`Range + slvl * LevRange = 100 + slvl * 25`) with copied & locked direction (`fixedDirection = true`).
  if (cltRow !== undefined && cltRow.pCltDoFunc === 49) {
    const sub1Id = cltRow.cltSubMissile[0]
    if (sub1Id < 0) {
      this._units.delete(unit.key)
      return true
    }
    const cadence = Math.max(1, cltRow.cltParam[0] || stepMissileRow?.cltParam1 || 9)
    if (prevAgeTicks % cadence === 0) {
      const slvl = Math.max(1, unit.skillLevel ?? 1)
      const trailKey = missileKeyByIdStrict113c(sub1Id) ?? stepMissileRow?.cltSubMissile1
      if (trailKey) {
        const trail = this.spawnMissileByKey(trailKey, prevX, prevY, prevX, prevY, {
          classId: sub1Id,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: slvl,
          direction: unit.direction,
          fixedDirection: true,
        })
        trail.vx = 0
        trail.vy = 0
        trail.alwaysExplode = true
      }
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[3] (`0x6FB6BE60` -> `0x6FB69650`, BEFORE CltDo[1] step/collision):
  // Serves all 5 rows: `poisonjav` #38, `plaguejavelin` #43, `trap poison ball right/left` #245/#246, `viper_poisjav` #648.
  // Checks `D2Common.#10203` (`_cltNewSubtile` latched by previous tick's movement), evaluates `CltCalc1` (`lvl*2` on
  // #245/#246 -> `subLoopCount = 2 * slvl - 2`), spawns stationary `CltSubMissile1` at integer `(Math.floor(prevX), Math.floor(prevY))`.
  // Running pre-step prevents both wall-behind cloud spawns and duplicate wall/unit-hit spawns.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 3) {
    const enteredPrev = Boolean(unit._cltNewSubtile)
    const spawn = subtileTrailSpawn(cltRow, prevAgeTicks, enteredPrev, unit.skillLevel ?? 1)
    if (spawn) {
      const px = Math.floor(prevX)
      const py = Math.floor(prevY)
      const trail = this.spawnMissileByKey(spawn.sub.name, px, py, px, py, {
        classId: spawn.sub.id,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        sourceSkillId: unit.sourceSkillId,
        direction: unit.direction,
        skillLevel: unit.skillLevel,
        ...(spawn.loops !== undefined && spawn.loops > 0 ? { subLoopCount: spawn.loops } : {}),
        ...(spawn.rangeOverride !== undefined && spawn.rangeOverride > 0
          ? { maxTicks: spawn.rangeOverride }
          : {}),
      })
      trail.vx = 0
      trail.vy = 0
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 8) {
    // 1.13c D2Client.dll MissCltDoFunc[8] (`0x6FB691C0`, all 16 pCltDoFunc === 8 rows):
    // Runs BEFORE CltDo[1] using prior-step `_cltNewSubtile` (`#10203`), integer `(Math.floor(prevX), Math.floor(prevY))`,
    // inherited `skillLevel` (`#11029`), `flags = 0x1`, and `0x6FB60F40` sub-init (altitude jitter, random frame, locked dir).
    if (stepCltDo8Trail.call(this, unit, cltRow, prevX, prevY, prevAgeTicks)) return true
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 22) {
    // 1.13c D2Client.dll MissCltDoFunc[22] (`0x6FB68550`, `brdeathlightningbolt` #285):
    // Runs BEFORE CltDo[1] (`0x6FB685B7..0x6FB686DA`): owner-gated (`0x6FB68592`); on prior-tick `#10203`
    // (`_cltNewSubtile`) drops `CltSubMissile1` (`brdeathlightninghit` #286) via 0x6FB60F40 with static 3D
    // trajectory copying parent altitude Z (`0x6FB6860C..0x6FB6861B`); every `max(1, CltParam1)` frames (`3`)
    // bends `(TargetX, TargetY)` by ±45°.
    const boltOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (boltOwner) {
      const subId = cltRow.cltSubMissile[0]
      const subKey = subId >= 0 ? missileKeyByIdStrict113c(subId) : undefined
      if (subKey && Boolean(unit._cltNewSubtile)) {
        const bx = Math.floor(prevX)
        const by = Math.floor(prevY)
        const subCols = missileCltCols113c(subId)
        const trailHit = this.spawnMissileByKey(subKey, bx, by, bx, by, {
          classId: subId,
          ownerType: boltOwner.unitType,
          ownerId: boltOwner.id,
          direction: unit.direction,
          fixedDirection: true,
        })
        const init = cltDo8SubInit(subCols, unit.seed, trailHit.seed)
        trailHit.vx = 0
        trailHit.vy = 0
        trailHit.frame = init.initialFrame
        trailHit.initialFrame = init.initialFrame
        const zPx = unit.traj3d !== undefined ? (unit.traj3d.z >> TRAJ_FIXED_SHIFT) : (unit.altitude !== undefined ? unit.altitude : init.altitude)
        trailHit.altitude = zPx
        trailHit.traj3d = {
          z: zPx << TRAJ_FIXED_SHIFT,
          vz: 0,
          az: 0,
          targetZ: zPx,
          rising: false,
          stopped: true,
        }
      }
      const turnInterval = Math.max(1, cltRow.cltParam[0])
      if (prevAgeTicks % turnInterval === 0) {
        const dx = unit.cltCountdown ?? Math.round((unit.targetX ?? unit.x) - unit.x)
        const dy = unit.cltCountdownY ?? Math.round((unit.targetY ?? unit.y) - unit.y)
        const bit = SEED_RollLimitedRandomNumber(unit.seed, 2) & 1
        let ndx: number
        let ndy: number
        if (bit === 1) {
          ndx = Math.trunc((3 * (dx - dy)) / 4)
          ndy = Math.trunc((3 * (dy + dx)) / 4)
        } else {
          ndx = Math.trunc((3 * (dx + dy)) / 4)
          ndy = Math.trunc((3 * (dy - dx)) / 4)
        }
        if (ndx !== 0 || ndy !== 0) {
          reaimMissileVelocity113c(unit, Math.floor(prevX) + ndx, Math.floor(prevY) + ndy)
        }
        unit.cltCountdown = ndx
        unit.cltCountdownY = ndy
      }
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 44) {
    // 1.13c D2Client.dll MissCltDoFunc[44] (`0x6FB62790`, `distraction` #393):
    // Runs BEFORE CltDo[1]: requires `CltSubMissile1 >= 0`, living owner, AND owner's active skill matching
    // `unit.sourceSkillId` (`0x6FB62806..0x6FB6282C` — NULL active skill removes missile); spawns `CltSubMissile1`
    // at PRE-SNAP integer `(Math.floor(unit.x), Math.floor(unit.y))` ONLY when owner moved to a new sub-tile
    // relative to the missile (avoiding double-spawn from Tick 1 snap latching `_cltNewSubtile`).
    const subId = cltRow.cltSubMissile[0]
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const ownerActiveSkill =
      ownerUnit !== undefined
        ? (ownerUnit.castState?.skillId ?? ownerUnit.lastSkillId)
        : undefined
    const skillMismatch =
      unit.sourceSkillId !== undefined &&
      (ownerActiveSkill === undefined || ownerActiveSkill !== unit.sourceSkillId)
    if (subId < 0 || !ownerUnit || ownerUnit.dead || skillMismatch) {
      this._units.delete(unit.key)
      return true
    }
    const preX = Math.floor(unit.x)
    const preY = Math.floor(unit.y)
    const enteredSubtile = pathEnteredNewSubtile(unit.x, unit.y, ownerUnit.x, ownerUnit.y)
    if (enteredSubtile) {
      const subKey = missileKeyByIdStrict113c(subId)
      if (subKey) {
        const fog = this.spawnMissileByKey(subKey, preX, preY, preX, preY, {
          classId: subId,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
        })
        fog.vx = 0
        fog.vy = 0
      }
    }
    unit.x = ownerUnit.x
    unit.y = ownerUnit.y
    unit.vx = 0
    unit.vy = 0
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 57) {
    // 1.13c D2Client.dll MissCltDoFunc[57] (`0x6FB66F60`, `blade shield attachment` #553):
    // 1) Destroys if `CltSubMissile1 < 0` or `!owner` (`0x6FB66FA4..0x6FB66FBD`).
    // 2) Runs `0x6FB62890` (`CltDo[43]` FollowOwner: snaps to owner or explodes/removes if owner dead).
    // 3) Queries `0x6FB51340(owner)` for target `(tx, ty)`; if none, returns WITHOUT calling `CltDo[1]` (`0x6FB66FE1`).
    // 4) If `TargetY < TargetX`, increments `TargetY` (falls through per `0x6FB66FF5..0x6FB67001`).
    // 5) Spawns one `CltSubMissile1` (`blade shield missile` #552, `flags = 0x20`, `PATHTYPE 0x0E`), resets `TargetY = 0`,
    //    and falls through to `CltDo[1]` (natural Range expiry, no state 158 override).
    const subId = cltRow.cltSubMissile[0]
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (subId < 0 || !ownerUnit) {
      this._units.delete(unit.key)
      return true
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
      return true
    }
    unit.x = ownerUnit.x
    unit.y = ownerUnit.y
    unit.vx = 0
    unit.vy = 0
    const tgt = resolveOwnerTargetCoords0x6FB51340(this, ownerUnit)
    if (!tgt) {
      const animSpeed57 = Math.max(1, unit.animSpeed ?? 16) << 4
      const totalF57 = Math.max(1, unit.totalFrames ?? 1)
      let acc57 = getMissileFrameAcc256(unit) + animSpeed57
      if (acc57 >= (totalF57 << 8)) acc57 -= totalF57 << 8
      setMissileFrameAcc256(unit, acc57, totalF57)
      return true
    }
    const txCnt = unit.cltCountdown ?? 0
    const tyCnt = unit.cltCountdownY ?? 0
    if (tyCnt < txCnt) {
      unit.cltCountdownY = tyCnt + 1
    }
    const subKey = missileKeyByIdStrict113c(subId)
    if (subKey) {
      this.spawnMissileByKey(subKey, ownerUnit.x, ownerUnit.y, tgt.x, tgt.y, {
        classId: subId,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: unit.sourceSkillId ?? 277,
        skillLevel: unit.skillLevel ?? 1,
        missileCreateFlags: 0x20,
        blessedHammerPath: true,
      })
    }
    unit.cltCountdownY = 0
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 15) {
    // 1.13c D2Client.dll MissCltDoFunc[15] (`0x6FB68BC0`, `fingermagespider` #177):
    // Requires valid owner (`0x6FB68BFB..0x6FB68C0A`).
    // Reads `tx = TargetX` (`cltCountdown`):
    // - `tx <= -CltParam2 (-20)` -> remove (`0x6FB68C12..0x6FB68C1F`)
    // - `tx <= 0` -> decrement `TargetX` (trail segments live full `CltParam2 = 20` ticks!)
    // - when moving and `tx > 0`:
    //   (1) homing at `remBeforeStep % (P3 || 5) === 0` with strict `dist < P4 (20)`:
    //       8-way quantized `sign(delta) * max(1, P5=2)` re-pathing (`0x6FB68CD4..0x6FB68D10`)
    //   (2) trail at `remBeforeStep % max(1, P1=3) === 0`: spawn stationary `sub1` with `TargetX = 0`
    //       and full Range (no `0x8000` clamp; lives full 20 ticks independent of head expiry).
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (!ownerUnit) {
      this._units.delete(unit.key)
      return true
    }
    const p1 = Math.max(1, cltRow.cltParam[0] || stepMissileRow?.cltParam1 || 3)
    const p2 = Math.max(1, cltRow.cltParam[1] || stepMissileRow?.cltParam2 || 20)
    const p3 = cltRow.cltParam[2] > 0 ? cltRow.cltParam[2] : (stepMissileRow?.cltParam3 ?? 5) || 5
    const p4 = cltRow.cltParam[3] > 0 ? cltRow.cltParam[3] : (stepMissileRow?.cltParam4 ?? 20)
    const p5 = Math.max(1, cltRow.cltParam[4] > 0 ? cltRow.cltParam[4] : 2)
    const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
    const tx =
      unit.cltCountdown ??
      (unit.spiderTrailActive === false ? 0 : curSpeed > 0 ? 1 : 0)
    if (tx <= -p2) {
      this._units.delete(unit.key)
      return true
    }
    if (tx <= 0) {
      unit.cltCountdown = tx - 1
    } else if (curSpeed > 0) {
      if (remBeforeStep % p3 === 0) {
        // 1.13c D2Client.dll 0x6FB68C54..0x6FB68C69: missile's own path target (#10392),
        // else owner's confirmed target unit via 0x6FB55F70 (never synthetic this.selfId).
        let target: ClientUnit | undefined =
          unit.homingTarget !== undefined
            ? (this.getUnit(unit.homingTarget.unitType, unit.homingTarget.id) as ClientUnit | undefined)
            : undefined
        if (!target) {
          target = resolveExplicitTargetUnit0x6FB55F70(this, ownerUnit)
        }
        if (target && !isUnitDead113c(target)) {
          const mx = Math.floor(unit.x)
          const my = Math.floor(unit.y)
          const gx = Math.floor(target.x)
          const gy = Math.floor(target.y)
          // 1.13c D2Client.dll 0x6FB68C9E -> D2Common.#10522 (`0x6FDCFBD0`): size-adjusted octagonal distance.
          const mSize = cltRow.size ?? stepMissileRow?.size ?? 1
          const targetSize =
            target.unitType === 'monster'
              ? getMonsterSizeXByHcIdx(target.classId)
              : target.unitType === 'player'
                ? 2
                : 0
          const dist = unitDistance113c(unit.x, unit.y, mSize, target.x, target.y, targetSize)
          if (dist < p4) {
            const sdx = gx > mx ? p5 : gx < mx ? -p5 : 0
            const sdy = gy > my ? p5 : gy < my ? -p5 : 0
            const sLen = Math.hypot(sdx, sdy)
            if (sLen > 0) {
              unit.vx = (sdx / sLen) * curSpeed
              unit.vy = (sdy / sLen) * curSpeed
              unit.direction = dir64FromPoints(0, 0, sdx, sdy, unit.direction)
            }
          }
        }
      }
      const sub1Id = cltRow.cltSubMissile[0]
      if (sub1Id > 0 && remBeforeStep % p1 === 0) {
        const subKey = missileKeyByIdStrict113c(sub1Id)
        if (subKey) {
          const sx = Math.floor(unit.x)
          const sy = Math.floor(unit.y)
          const trail = this.spawnMissileByKey(subKey, sx, sy, sx, sy, {
            classId: sub1Id,
            ownerType: ownerUnit.unitType,
            ownerId: ownerUnit.id,
            sourceSkillId: unit.sourceSkillId,
            skillLevel: unit.skillLevel,
            direction: unit.direction,
          })
          trail.vx = 0
          trail.vy = 0
          trail.cltCountdown = 0
          trail.spiderTrailActive = false
        }
      }
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 6) {
    // 1.13c D2Client.dll MissCltDoFunc[6] (`0x6FB692B0`, `firewallmaker` #68, `vampirefirewallmaker` #130,
    // `firestormmaker` #458, `countessfirewallmaker` #653):
    // Runs pre-step gated on `D2Common.#10203` (`_cltNewSubtile` latched by prior tick's `CltDo[1]` step)
    // at `(prevX, prevY)` so wall-collision ticks never spawn fire segments inside blocked wall cells.
    if (
      stepCltDo06FireWallMaker0x6FB692B0(
        this,
        unit,
        cltRow,
        prevX,
        prevY,
        Boolean(unit._cltNewSubtile),
      )
    ) {
      return true
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 47) {
    // 1.13c D2Client.dll MissCltDoFunc[47] (`0x6FB6B470`, `moltenboulder` #452):
    // Runs pre-step BEFORE `CltDo[1]`:
    // 1) Bounce `ProgSound` (`2416` `sorceress_fireball_1`): compares stored `TargetX` (`cltCountdown`) against
    //    `traj3d.bouncesRemaining`; when `prev !== 0 && prev !== cur`, plays `ProgSound`, then updates `cltCountdown = cur`.
    // 2) Tail-jumps to `MissCltDoFunc[6]` (`0x6FB692B0` FireWallMaker) gated on `_cltNewSubtile` at `(prevX, prevY)`.
    const soundEntry = getMissileSoundEntry113c(
      unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
    )
    if (soundEntry && soundEntry.progSound > 0) {
      const prevBounces = unit.cltCountdown ?? 0
      const curBounces = unit.traj3d?.bouncesRemaining ?? 0
      if (prevBounces !== 0 && prevBounces !== curBounces) {
        this.pushSoundRequest({
          kind: 'sound',
          soundId: soundEntry.progSound,
          unitId: unit.id,
          unit: { unitType: 'missile', id: unit.id, x: prevX, y: prevY },
          x: prevX,
          y: prevY,
        })
      }
      unit.cltCountdown = curBounces
    }
    if (
      stepCltDo06FireWallMaker0x6FB692B0(
        this,
        unit,
        cltRow,
        prevX,
        prevY,
        Boolean(unit._cltNewSubtile),
      )
    ) {
      return true
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 52) {
    // 1.13c D2Client.dll MissCltDoFunc[52] (`0x6FB672D0`, `wake of destruction maker` #517 & `baal cold maker` #589):
    // Runs pre-step BEFORE `CltDo[1]`: requires `CltSubMissile1 >= 0` and resolved owner (else deletes, `0x6FB67323`).
    // Gates on `_cltNewSubtile` (`#10203` `0x6FB67339` latched by prior tick's `CltDo[1]`) and spawns two opposing
    // `CltSubMissile1` wings from `(floor(prevX), floor(prevY))` along perpendicular `(TargetX, TargetY)`.
    const sub1Id = cltRow.cltSubMissile[0]
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (!sub1Key || !ownerUnit) {
      this._units.delete(unit.key)
      return true
    }
    if (Boolean(unit._cltNewSubtile)) {
      let perpDx =
        unit.cltCountdown !== undefined ? unit.cltCountdown : Number(unit.perpDx)
      let perpDy =
        unit.cltCountdownY !== undefined ? unit.cltCountdownY : Number(unit.perpDy)
      if (!Number.isFinite(perpDx) || !Number.isFinite(perpDy) || (perpDx === 0 && perpDy === 0)) {
        perpDx = -Math.round((unit.vy ?? 0) * 10)
        perpDy = Math.round((unit.vx ?? 1) * 10) || 10
      }
      const px = Math.floor(prevX)
      const py = Math.floor(prevY)
      for (const sign of [1, -1] as const) {
        this.spawnMissileByKey(sub1Key, px, py, px + perpDx * sign, py + perpDy * sign, {
          classId: sub1Id,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
        })
      }
    }
  }
  return false
}
