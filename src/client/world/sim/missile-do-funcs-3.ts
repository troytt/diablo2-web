/**
 * Post-movement Act 3-5 Quest FX / boss death controller handlers (`src/client/world/sim/missile-do-funcs-3.ts`).
 */

import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { missileCltColsByName113c, type MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES, MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import {
  ANCIENT_DEATH_CLOUD_MISSILE,
  ancientDeathCenterTick,
  catapultBallTraj3d,
  cltDo26RockSpawn,
  cltDo26SubOffset,
  getMonsterChainDirection0x6FD6A330,
  MEPHISTO_DEATH_CONTROL_113C,
  MEPHISTO_DO_NOT_DRAW_113C,
  MEPHISTO_DO_NOT_DRAW_OFFSETS_113C,
  NEHLITHAK_BOLT_MISSILE,
  NEHLITHAK_HOLE_LIGHT_MISSILE,
  NEHLITHAK_HOLE_MISSILE,
  nehlithakBoltShot,
  nehlithakControlPlan,
  nehlithakSwooshShot,
  OVERSEER_CONTROL_INITIAL_COUNTDOWN,
  overseerControlBallStart,
  overseerControlDelay,
  pickOverseerControlBall,
  rand113c,
  stepCltCountdown,
  stepCltDo26,
} from '../boss-death-cltdo-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { lobTraj3d } from '../missile-lob-113c.ts'
import { unitDistance113c } from '../nec-poison-bone-113c.ts'
import { stepTraj3dZ, TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import {
  ANYA_ICEMAGIC_MISSILE,
  ANYA_SHAKE,
  ANYA_STEAM_MISSILE,
  ANYA_STEAM1_MISSILE,
  ANYA_STEAMVENT_MISSILE,
  anyaCenterTick,
  BAALFX_SPIRIT_DEST_X,
  BAALFX_SPIRIT_DEST_Y,
  baalFxControlTick,
  TAINTED_SUN_ALTAR_LIGHT,
  TAINTED_SUN_ALTAR_OVERLAY,
  TAINTED_SUN_FLASH_MISSILE,
  taintedSunControlTick,
  TYRAEL3_MONSTER_CLASS,
} from '../quest-fx-tainted-anya-baal-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { missileKeyByIdStrict113c } from './missile-helpers.ts'
import { reaimMissileVelocity113c, spawnWorldstoneDebris0x6FB63B40 } from './missile-patterns.ts'

/** Runs Act 3-5 Quest FX and boss death controller `CltDo` handlers (`mephistodeathcontrol`..`baal taunt control`). Returns `true` if the missile exited early. */
export function stepMissileQuestFxControllersB(
  this: ClientWorldInternal,
  unit: ClientUnit,
  cltRow: MissileCltColsRow113c | undefined,
  prevAgeTicks: number,
  remBeforeStep: number,
): boolean {
  if (unit.missileKey === 'mephistodeathcontrol') {
    // 1.13c MissCltDoFunc[26] (0x6fb6b780): requires valid owner (`0x6fb6b7c5..0x6fb6b7d6`, else falls through
    // to CltDo[1]); TargetX / TargetY countdowns (75 / 75 from 0x6fb02270). TargetX at 0 -> CltSubMissile1
    // mephistofirewallmaker (`0x6fb682b0`, TargetX/Y = dx/dy); TargetY at 0 -> CltSubMissile2 mephistoflyingrocksbig
    // with `flags = 0x102` (ballistic Z lob `0x100`, no `0x400` clamp), rolling on `unit.seed`.
    const mephOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (mephOwner) {
      const { sub1, sub2 } = stepCltDo26(unit)
      if (sub1) {
        const { dx, dy } = cltDo26SubOffset(unit.seed, MEPHISTO_DEATH_CONTROL_113C.cltParam3)
        const maker = this.spawnMissileByKey(
          MEPHISTO_DEATH_CONTROL_113C.cltSubMissile1,
          unit.x,
          unit.y,
          unit.x + dx,
          unit.y + dy,
          {
            ownerType: mephOwner.unitType,
            ownerId: mephOwner.id,
            sourceSkillId: unit.sourceSkillId,
            skillLevel: unit.skillLevel,
          },
        )
        maker.cltCountdown = dx
        maker.cltCountdownY = dy
      }
      if (sub2) {
        const { level, dx, dy } = cltDo26RockSpawn(unit.seed, MEPHISTO_DEATH_CONTROL_113C.cltParam3)
        const rock = this.spawnMissileByKey(
          MEPHISTO_DEATH_CONTROL_113C.cltSubMissile2,
          unit.x,
          unit.y,
          unit.x + dx,
          unit.y + dy,
          {
            ownerType: mephOwner.unitType,
            ownerId: mephOwner.id,
            sourceSkillId: unit.sourceSkillId,
            skillLevel: level,
            lob: true,
            lobHeight: 0,
            lobClampRange: false,
          },
        )
        rock.cltCountdown = rand113c(unit.seed, 5)
      }
    }
  } else if (unit.missileKey === 'mephistodonotdraw') {
    // 1.13c MissCltDoFunc[28] (0x6fb68010): at elapsed == CltParam1 (15), four CltSubMissile1 corpseexplosion
    // {flags 0x2001, randomDirection} at the owner (Mephisto) + the 0x6fb83e00 / 0x6fb83df0 cross offsets.
    if (prevAgeTicks === MEPHISTO_DO_NOT_DRAW_113C.cltParam1) {
      const owner =
        unit.ownerType !== undefined && unit.ownerId !== undefined
          ? this.getUnit(unit.ownerType, unit.ownerId)
          : undefined
      if (owner) {
        for (const off of MEPHISTO_DO_NOT_DRAW_OFFSETS_113C) {
          const ex = owner.x + off.dx
          const ey = owner.y + off.dy
          const ce = this.spawnMissileByKey(MEPHISTO_DO_NOT_DRAW_113C.cltSubMissile1, ex, ey, ex, ey, {
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
            randomDirection: true,
          })
          ce.vx = 0
          ce.vy = 0
        }
      }
    }
  } else if (unit.missileKey === 'izual control') {
    // 1.13c D2Client.dll MissCltDoFunc[42] (`0x6FB6A680`, `izual control` #379):
    // 1) Every frame (`0x6FB6A6B4 -> 0x6FB655C0(380, 10)`): moving `izual mist loop` (#380, Vel=4, Range=50)
    //    from `(unit.x, unit.y)` aimed at `(x + RAND(20) - 10, y + RAND(20) - 10)`.
    // 2) For `Range - Param2 (50) < rem < Range - Param1 (175)` (`0x6FB6A6C3..0x6FB6A6DE`) with resolved owner:
    //    moving `izual lightning` (#382, Vel=3, Range=50) aimed at `(owner.x + RAND(10) - 5, owner.y + RAND(10) - 5)`
    //    with ballistic 3D trajectory (`az = (-3 - RAND(3)) << 11`, `lobTraj3d(15, 0, az)`, `ballisticCountdown = false`).
    const ix = Math.floor(unit.x)
    const iy = Math.floor(unit.y)
    const mistDx = SEED_RollLimitedRandomNumber(unit.seed, 20) - 10
    const mistDy = SEED_RollLimitedRandomNumber(unit.seed, 20) - 10
    this.spawnMissileByKey('izual mist loop', ix, iy, ix + mistDx, iy + mistDy, {
      classId: 380,
      ownerType: unit.ownerType,
      ownerId: unit.ownerId,
    })
    const izRange = CANONICAL_113C_MISSILES['izual control']?.range ?? 200
    const p1 = CANONICAL_113C_MISSILES['izual control']?.param1 ?? 25
    const p2 = CANONICAL_113C_MISSILES['izual control']?.param2 ?? 150
    if (remBeforeStep < izRange - p1 && remBeforeStep > izRange - p2) {
      const izOwner =
        unit.ownerType !== undefined && unit.ownerId !== undefined
          ? this.getUnit(unit.ownerType, unit.ownerId)
          : undefined
      if (izOwner) {
        const ox = Math.floor(izOwner.x) + SEED_RollLimitedRandomNumber(unit.seed, 10) - 5
        const oy = Math.floor(izOwner.y) + SEED_RollLimitedRandomNumber(unit.seed, 10) - 5
        const bolt = this.spawnMissileByKey('izual lightning', ix, iy, ox, oy, {
          classId: 382,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        const az = (-3 - SEED_RollLimitedRandomNumber(unit.seed, 3)) << TRAJ_FIXED_SHIFT
        const traj = lobTraj3d(15, 0, az)
        traj.ballisticCountdown = false
        traj.explodeOnStop = true
        bolt.traj3d = traj
        bolt.altitude = 0
      }
    }
  } else if (unit.missileKey === 'overseercontrol') {
    // 1.13c MissCltDoFunc[61] (0x6fb6a600 -> 0x6fb63fc0): owner-gated (`0x6fb6a60e`); TargetX countdown (25);
    // uses `unit.seed` to pick `catapult cold ball` (#416) or `catapult meteor ball` (#422), spawns at
    // `(unit.x + RAND(20) - 10, unit.y + RAND(20) - 10)` preserving `AlwaysExplode=1`, attaches diagonal 3D
    // trajectory projected from owner facing via `catapultBallTraj3d(vx, vy)`, and steps trajectory once at creation.
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (
      ownerUnit &&
      stepCltCountdown(unit, OVERSEER_CONTROL_INITIAL_COUNTDOWN, prevAgeTicks, overseerControlDelay)
    ) {
      const ballKey = pickOverseerControlBall(unit.seed)
      const start = overseerControlBallStart(unit.seed, Math.floor(unit.x), Math.floor(unit.y))
      const ball = this.spawnMissileByKey(ballKey, start.x, start.y, start.x, start.y, {
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
      })
      ball.vx = 0
      ball.vy = 0
      const [fvx, fvy] = getMonsterChainDirection0x6FD6A330(ownerUnit.classId)
      ball.traj3d = catapultBallTraj3d(fvx, fvy)
      ball.altitude = stepTraj3dZ(ball.traj3d)
      ball.alwaysExplode = true
    }
  } else if (unit.missileKey === 'nehlithakcontrol') {
    // 1.13c MissCltDoFunc[62] (0x6fb6a4a0): two 0x6fb63d60 swoosh / debris pieces per frame, a 0x6fb63c40
    // brdeathlightningbolt every 20 frames after frame 60, and on frame 25 BOTH `nehlithakholelight` (#618)
    // and `nehlithakhole` (#617) at `(x + 2, y + 2)` (`0x6fb6a564..0x6fb6a5e5`).
    const ctlOwner =
      unit.ownerType && unit.ownerId !== undefined ? this.getUnit(unit.ownerType, unit.ownerId) : undefined
    if (ctlOwner) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      const plan = nehlithakControlPlan(prevAgeTicks)
      for (let i = 0; i < plan.pieces; i++) {
        const shot = nehlithakSwooshShot(unit.seed, cx, cy)
        const shotKey = missileKeyByIdStrict113c(shot.missile)
        if (shotKey === undefined) continue
        const piece = this.spawnMissileByKey(shotKey, shot.sx, shot.sy, shot.tx, shot.ty, {
          classId: shot.missile,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        // 1.13c 0x6FB63F0C..0x6FB63F19: static 3D trajectory (0, 0, z << 11) with zero vertical velocity
        // so pieces orbit at constant altitude `shot.altitude` instead of falling from 240px.
        piece.traj3d = {
          z: shot.altitude << TRAJ_FIXED_SHIFT,
          vz: 0,
          az: 0,
          targetZ: shot.altitude,
          rising: false,
          stopped: true,
        }
        piece.altitude = shot.altitude
        piece.cltCountdown = cx
        piece.cltCountdownY = cy
      }
      if (plan.bolt) {
        const bolt = nehlithakBoltShot(unit.seed)
        const boltKey = missileKeyByIdStrict113c(NEHLITHAK_BOLT_MISSILE)
        if (boltKey !== undefined) {
          const b = this.spawnMissileByKey(
            boltKey,
            unit.x,
            unit.y,
            unit.x + bolt.ox,
            unit.y + bolt.oy,
            { classId: NEHLITHAK_BOLT_MISSILE, ownerType: unit.ownerType, ownerId: unit.ownerId },
          )
          b.altitude = bolt.altitude
          b.traj3d = {
            z: bolt.altitude << TRAJ_FIXED_SHIFT,
            vz: 0,
            az: 0,
            targetZ: bolt.altitude,
            rising: false,
            stopped: true,
          }
          b.cltCountdown = bolt.ox
          b.cltCountdownY = bolt.oy
        }
      }
      if (plan.hole) {
        const holeLightKey = missileKeyByIdStrict113c(NEHLITHAK_HOLE_LIGHT_MISSILE)
        if (holeLightKey !== undefined) {
          const holeLight = this.spawnMissileByKey(holeLightKey, cx + 2, cy + 2, cx + 2, cy + 2, {
            classId: NEHLITHAK_HOLE_LIGHT_MISSILE,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          })
          holeLight.vx = 0
          holeLight.vy = 0
        }
        const holeKey = missileKeyByIdStrict113c(NEHLITHAK_HOLE_MISSILE)
        if (holeKey !== undefined) {
          const hole = this.spawnMissileByKey(holeKey, cx + 2, cy + 2, cx + 2, cy + 2, {
            classId: NEHLITHAK_HOLE_MISSILE,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          })
          hole.vx = 0
          hole.vy = 0
        }
      }
    }
  } else if (unit.missileKey === 'ancient death center') {
    // 1.13c MissCltDoFunc[55] (0x6fb63860): every 3rd frame one moving `ancient death cloud` (#542, Vel 3, own Range).
    const shot = ancientDeathCenterTick(prevAgeTicks, unit.seed, Math.floor(unit.x), Math.floor(unit.y))
    if (shot) {
      this.spawnMissileByKey('ancient death cloud', shot.sx, shot.sy, shot.tx, shot.ty, {
        classId: ANCIENT_DEATH_CLOUD_MISSILE,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
      })
    }
  } else if (unit.missileKey === 'taintedsuncontrol') {
    // 1.13c MissCltDoFunc[33] (0x6fb64760, `taintedsuncontrol` #350):
    // Writes phase (`2` for `< 75`, `3` for `< 25`) to `TargetX` (`cltCountdown`, `0x6fb6492a`),
    // and reads altar ID from `TargetY` (`cltCountdownY`, `0x6fb64939`) at `rem <= 1`.
    const cx = Math.floor(unit.x)
    const cy = Math.floor(unit.y)
    const tick = taintedSunControlTick(remBeforeStep, cx, cy, unit.seed)
    for (const f of tick.flashes) {
      const flash = this.spawnMissileByKey('taintedsunflash', f.tx, f.ty, f.tx, f.ty, {
        classId: TAINTED_SUN_FLASH_MISSILE,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
      })
      flash.vx = 0
      flash.vy = 0
      flash.alwaysExplode = true
      flash.cltCountdown = unit.id
    }
    if (tick.nextPhase !== null) {
      unit.cltCountdown = tick.nextPhase
    }
    if (tick.finishAltar && unit.cltCountdownY !== undefined) {
      const altar = this.getUnit('object', unit.cltCountdownY)
      if (altar) {
        this.attachServerOverlay(altar, TAINTED_SUN_ALTAR_OVERLAY)
        const r8 = Math.min(TAINTED_SUN_ALTAR_LIGHT.radius, 18) * 8
        altar.objectLight = {
          targetR8: r8,
          currentR8: r8,
          red: TAINTED_SUN_ALTAR_LIGHT.r,
          green: TAINTED_SUN_ALTAR_LIGHT.g,
          blue: TAINTED_SUN_ALTAR_LIGHT.b,
        }
      }
    }
  } else if (unit.missileKey === 'taintedsunball') {
    // 1.13c MissCltDoFunc[34] (0x6fb61fc0, `taintedsunball` #352):
    // 5-state machine: own state in `TargetY` (`cltCountdownY`), controller ID in `TargetX` (`cltCountdown`),
    // controller phase in `ctl.TargetX` (`ctl.cltCountdown`).
    const ctl = unit.cltCountdown !== undefined ? this.getUnit('missile', unit.cltCountdown) : undefined
    if (ctl) {
      const ownState = unit.cltCountdownY ?? 0
      const ctlState = ctl.cltCountdown ?? 0
      const dist = unitDistance113c(unit.x, unit.y, 1, ctl.x, ctl.y, 1)
      const thresh = Math.max(1, SEED_RollLimitedRandomNumber(unit.seed, 5))
      const curZ = unit.traj3d?.z ?? ((unit.altitude ?? 0) << TRAJ_FIXED_SHIFT)
      if (ownState !== ctlState && ctlState > 1) {
        unit.cltCountdownY = ctlState
        if (ctlState === 2) {
          const targetZ = 170 + SEED_RollLimitedRandomNumber(unit.seed, 40)
          unit.traj3d = { z: curZ, vz: 0x3000, az: 0, targetZ, rising: true, stopped: false }
          reaimMissileVelocity113c(unit, Math.floor(ctl.x), Math.floor(ctl.y), 0x300)
        } else if (ctlState === 3) {
          const targetZ = SEED_RollLimitedRandomNumber(unit.seed, 40)
          unit.traj3d = { z: curZ, vz: -0x3000, az: 0, targetZ, rising: false, stopped: false }
        } else if (ctlState === 4) {
          unit.traj3d = { z: curZ, vz: 0xa000, az: 0, targetZ: 400, rising: true, stopped: false }
        }
      } else if (dist < thresh && ownState === 0) {
        unit.cltCountdownY = 1
        unit.traj3d = {
          z: curZ,
          vz: 0x800,
          az: 0,
          targetZ: Number.MAX_SAFE_INTEGER,
          rising: true,
          stopped: false,
        }
      } else if (ownState === 1) {
        const dx = Math.floor(unit.x) - Math.floor(ctl.x)
        const dy = Math.floor(unit.y) - Math.floor(ctl.y)
        if (dx !== 0 || dy !== 0) {
          reaimMissileVelocity113c(unit, Math.floor(unit.x) - dy, Math.floor(unit.y) + dx, 0xa00)
        }
      } else if (ownState === 3) {
        reaimMissileVelocity113c(unit, Math.floor(ctl.x), Math.floor(ctl.y), 0x200)
      }
    }
  } else if (unit.missileKey === 'anya center') {
    // 1.13c MissCltDoFunc[54] (0x6fb69c10, `anya center` #528):
    // Owner-gated (`0x6fb69c39`); steam puffs store initial pixel offset in `traj3d.x/y` (world `vx=vy=0`);
    // vent placement checks missile collision mask `0x4` (`0x6fb63a93`).
    const anyaOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (anyaOwner) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      const tick = anyaCenterTick(prevAgeTicks, cx, cy, unit.seed, (tx, ty) =>
        this.isSubTileBlockedByMask113c(tx, ty, 0x0004),
      )
      if (tick.spawnCenterIceMagic) {
        const ice = this.spawnMissileByKey('anya icemagic', cx, cy, cx, cy, {
          classId: ANYA_ICEMAGIC_MISSILE,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        ice.vx = 0
        ice.vy = 0
      }
      for (const puff of tick.steamPuffs) {
        const p = this.spawnMissileByKey('anyasteam1', puff.sx, puff.sy, puff.sx, puff.sy, {
          classId: ANYA_STEAM1_MISSILE,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        p.vx = 0
        p.vy = 0
        p.traj3d = {
          x: puff.vxFixed,
          y: puff.vyFixed,
          z: 0,
          vx: 0,
          vy: 0,
          vz: puff.vzFixed,
          az: 0,
          targetZ: Number.MAX_SAFE_INTEGER,
          rising: true,
          stopped: false,
        }
        p.altitude = 0
      }
      if (tick.shake) {
        this.startScreenShake(
          ANYA_SHAKE.sustainMs,
          ANYA_SHAKE.amplitude,
          ANYA_SHAKE.rampUpMs,
          ANYA_SHAKE.rampDownMs,
        )
      }
      if (tick.steamVentOffset) {
        const vx = cx + tick.steamVentOffset.dx
        const vy = cy + tick.steamVentOffset.dy
        const vent = this.spawnMissileByKey('anyasteamvent', vx, vy, vx, vy, {
          classId: ANYA_STEAMVENT_MISSILE,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        vent.vx = 0
        vent.vy = 0
        const steam = this.spawnMissileByKey('anyasteam', vx, vy, vx, vy, {
          classId: ANYA_STEAM_MISSILE,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        steam.vx = 0
        steam.vy = 0
      }
    }
  } else if (unit.missileKey === 'baalfx control') {
    // 1.13c MissCltDoFunc[64] (0x6fb69ff0, `baalfx control` #625):
    // Owner-gated (`0x6fb69ff8`); writes phase (`rem < 210 ? 2 : 1`) to `TargetX` (`cltCountdown`, `0x6fb6a12e`),
    // preserving `TargetY` (`cltCountdownY`) as the Tyrael debris flag (`0x6fb6a31b -> 0x6fb63b40`).
    const baalOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (baalOwner) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      const tick = baalFxControlTick(remBeforeStep, cx, cy, unit.seed)
      unit.cltCountdown = tick.nextPhase
      if (tick.spirit) {
        const spKey = MISSILE_CLASS_ID_TO_KEY[tick.spirit.missileId] ?? 'baalfx spirit 1'
        const sp = this.spawnMissileByKey(spKey, cx, cy, tick.spirit.tx, tick.spirit.ty, {
          classId: tick.spirit.missileId,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        sp.cltCountdown = unit.id
        sp.cltCountdownY = 0
      }
      if (tick.headAppearMissile) {
        const hKey = MISSILE_CLASS_ID_TO_KEY[tick.headAppearMissile.missileId]!
        const h = this.spawnMissileByKey(
          hKey,
          tick.headAppearMissile.x,
          tick.headAppearMissile.y,
          tick.headAppearMissile.x,
          tick.headAppearMissile.y,
          {
            classId: tick.headAppearMissile.missileId,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          },
        )
        h.vx = 0
        h.vy = 0
      }
      // `0x6fb6a31b..0x6fb6a3ef` -> `0x6fb63b40`: when `TargetY != 0`, spawn `baalfx tyreal debris 1..3` (#635..#637)
      // near `tyrael3` (#521) if the 3x3 walk-collision footprint (`mask 1`) is clear.
      if ((unit.cltCountdownY ?? 0) !== 0) {
        let tyrael: ClientUnit | undefined
        for (const m of this._monsters.values()) {
          if (m.classId === TYRAEL3_MONSTER_CLASS) {
            tyrael = m
            break
          }
        }
        if (tyrael) {
          const tx = Math.floor(tyrael.x) + SEED_RollLimitedRandomNumber(unit.seed, 10) - 5
          const ty = Math.floor(tyrael.y) + SEED_RollLimitedRandomNumber(unit.seed, 10) - 5
          spawnWorldstoneDebris0x6FB63B40(this, unit, tx, ty)
        }
      }
    }
  } else if (unit.missileKey !== undefined && unit.missileKey.startsWith('baalfx spirit ')) {
    // 1.13c MissCltDoFunc[65] (0x6fb61d10, `baalfx spirit 1..5` #626..630):
    // 3-state machine: own state in `TargetY` (`cltCountdownY`), controller ID in `TargetX` (`cltCountdown`),
    // controller phase in `ctl.TargetX` (`ctl.cltCountdown`).
    const ctl = unit.cltCountdown !== undefined ? this.getUnit('missile', unit.cltCountdown) : undefined
    if (ctl) {
      const ownState = unit.cltCountdownY ?? 0
      const ctlPhase = ctl.cltCountdown ?? 0
      if (
        ctlPhase > ownState &&
        ctlPhase >= 2 &&
        SEED_RollLimitedRandomNumber(unit.seed, 25) === 0
      ) {
        unit.cltCountdownY = ctlPhase
        if (ctlPhase === 2) {
          reaimMissileVelocity113c(unit, BAALFX_SPIRIT_DEST_X, BAALFX_SPIRIT_DEST_Y, 0xf00)
        }
      } else if (ownState === 0) {
        if (SEED_RollLimitedRandomNumber(unit.seed, 10) === 0) {
          unit.cltCountdownY = 1
          unit.dwVelocity = 0xf00
          const speed = (16 * 0xf00) / 65536
          const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
          if (curSpeed > 1e-6) {
            unit.vx = ((unit.vx ?? 0) / curSpeed) * speed
            unit.vy = ((unit.vy ?? 0) / curSpeed) * speed
          }
          if ((SEED_RollLimitedRandomNumber(unit.seed, 2) & 1) !== 0) {
            const curZ = unit.traj3d?.z ?? ((unit.altitude ?? 0) << TRAJ_FIXED_SHIFT)
            unit.traj3d = {
              z: curZ,
              vz: 0x800,
              az: 0,
              targetZ: Number.MAX_SAFE_INTEGER,
              rising: true,
              stopped: false,
            }
          }
        }
      } else if (ownState === 1) {
        let dx = Math.floor(unit.x) - Math.floor(ctl.x)
        let dy = Math.floor(unit.y) - Math.floor(ctl.y)
        if ((unit.id & 2) !== 0) {
          dx = -dx
          dy = -dy
        }
        if (dx !== 0 || dy !== 0) {
          reaimMissileVelocity113c(unit, Math.floor(unit.x) - dy, Math.floor(unit.y) + dx)
        }
      }
    }
  } else if (unit.missileKey === 'baal taunt control' || cltRow?.pCltDoFunc === 56) {
    // 1.13c D2Client.dll MissCltDoFunc[56] (`0x6FB670A0`, `baal taunt control` #546):
    // Counts valid `(CltSubMissile[i] >= 0 && CltParam[i + 1] > 0)` (=2); waits until `elapsed >= CltParam1` (25);
    // calls `SEED_InitLowSeed(unit.seed, Math.floor(unit.x))` and rolls `idx = RAND(nValid)` to select sub1 (mod 3)
    // or sub2 (mod 45); spawns at exact controller origin and immediately runs `ClientHitExplode(child, NULL, 1)`.
    const row56 = cltRow ?? missileCltColsByName113c('baal taunt control')
    if (row56) {
      let nValid = 0
      for (let i = 0; i < 3; i++) {
        if (row56.cltSubMissile[i]! >= 0 && row56.cltParam[i + 1]! > 0) {
          nValid += 1
        } else {
          break
        }
      }
      if (nValid <= 0) {
        this.triggerMissileImpact(unit, unit.x, unit.y, false)
        this._units.delete(unit.key)
        return true
      }
      if (prevAgeTicks >= row56.cltParam[0]) {
        const bx = Math.floor(unit.x)
        const by = Math.floor(unit.y)
        SEED_InitLowSeed(unit.seed, bx)
        const idx = SEED_RollLimitedRandomNumber(unit.seed, nValid)
        const cadence = row56.cltParam[idx + 1]!
        if (cadence > 0 && prevAgeTicks % cadence === 0) {
          const subId = row56.cltSubMissile[idx]!
          const subKey = missileKeyByIdStrict113c(subId)
          if (subKey) {
            const child = this.spawnMissileByKey(subKey, bx, by, bx, by, {
              classId: subId,
              ownerType: unit.ownerType,
              ownerId: unit.ownerId,
              sourceSkillId: unit.sourceSkillId ?? 284,
              skillLevel: unit.skillLevel,
            })
            child.vx = 0
            child.vy = 0
            this.triggerMissileImpact(child, child.x, child.y, false)
            this._units.delete(child.key)
          }
        }
      }
    }
  }
  return false
}
