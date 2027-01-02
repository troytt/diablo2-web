/**
 * Post-movement sub-missile emitter `MissCltDoFunc` handlers (`src/client/world/sim/missile-do-funcs-4.ts`).
 */

import { getMissileSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { CLTDO25_RING_X_113C, CLTDO25_RING_Y_113C } from '../../../common/skills/cltdo25-ring-113c.ts'
import type { MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import type { ClientUnit } from '../client-unit.ts'
import { subtileTrailSpawn } from '../missile-cltdo-subtile-113c.ts'
import { pathEnteredNewSubtile } from '../missile-cltdo8-trail-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { type CachedStepMissileRow, missileKeyByIdStrict113c } from './missile-helpers.ts'
import {
  spawnBlizzardShard0x6FB68DF0,
  spawnLobbedMissile0x6FB69A80,
  stepCloudPuffScatter0x6FB69470,
} from './missile-patterns.ts'

/** Runs post-movement sub-missile emitter `CltDo` handlers (18, 46, 45, 9, 48, 50, frozenorb, 13, 51, 10). Returns `true` if the missile exited early. */
export function stepMissilePostStepEmitters(
  this: ClientWorldInternal,
  unit: ClientUnit,
  stepMissileRow: CachedStepMissileRow,
  cltRow: MissileCltColsRow113c | undefined,
  prevX: number,
  prevY: number,
  prevAgeTicks: number,
  remBeforeStep: number,
): boolean {
  // Sub-missile emitter logic
  // Per-frame CltDoFunc dispatch (stepMissileRow / cltRow hoisted to top of stepMissileUnitImpl)
  // Note: CltDo[3], CltDo[6], CltDo[8], CltDo[15], CltDo[44], CltDo[47], CltDo[52], and CltDo[57] run pre-step above.
  if (cltRow !== undefined && cltRow.pCltDoFunc === 18) {
    // 1.13c MissCltDoFunc[18] (0x6fb68960): one CltSubMissile1 (`bonespeartrail`) each time the path enters a new
    // sub-tile once elapsed >= InitSteps (`bonespear` #93, `viper_bonespear` #652).
    const spawn = subtileTrailSpawn(cltRow, prevAgeTicks, pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y), unit.skillLevel ?? 1)
    if (spawn) {
      const trail = this.spawnMissileByKey(spawn.sub.name, unit.x, unit.y, unit.x + (unit.vx ?? 0), unit.y + (unit.vy ?? 0), {
        classId: spawn.sub.id,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        sourceSkillId: unit.sourceSkillId,
        direction: unit.direction,
        ...(spawn.inheritLevel ? { skillLevel: unit.skillLevel } : { maxTicks: spawn.sub.range }),
      })
      trail.vx = 0
      trail.vy = 0
      if (!spawn.inheritLevel) trail.altitude = unit.altitude
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 46) {
    // 1.13c MissCltDoFunc[46] (0x6FB67880, `lightingtrailingjavalin` #431 & `advlighttrailingjav` #438, Issue #1507):
    // On `prevAgeTicks < 2`, stores perpendicular target offsets `perpDx = -(targetY - prevY)`, `perpDy = targetX - prevX`.
    // Each time the missile enters a new sub-tile, spawns two opposing perpendicular `CltSubMissile1`
    // (`lightjavalintrail` #432 or `advlighttrailingjav2` #439) with `flags = 0x0B` (`subLoopCount = CltParam1 = 3`).
    if (prevAgeTicks < 2) {
      const tx = unit.targetX ?? unit.x + (unit.vx ?? 1) * 10
      const ty = unit.targetY ?? unit.y + (unit.vy ?? 0) * 10
      let pdx = -Math.round(ty - prevY)
      let pdy = Math.round(tx - prevX)
      if (pdx === 0 && pdy === 0) {
        pdx = -Math.round((unit.vy ?? 0) * 10)
        pdy = Math.round((unit.vx ?? 1) * 10)
        if (pdx === 0 && pdy === 0) pdy = 10
      }
      unit.cltDo46PerpDx = pdx
      unit.cltDo46PerpDy = pdy
    }
    if (pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y)) {
      const subId = cltRow.cltSubMissile[0]
      const subKey = subId >= 0 ? MISSILE_CLASS_ID_TO_KEY[subId] : undefined
      if (subKey) {
        const rawPdx = unit.cltDo46PerpDx
        const rawPdy = unit.cltDo46PerpDy
        const pdx = typeof rawPdx === 'number' && Number.isFinite(rawPdx) ? rawPdx : 0
        const pdy =
          typeof rawPdy === 'number' && Number.isFinite(rawPdy) ? rawPdy : pdx === 0 ? 10 : 0
        const loops = Math.max(1, cltRow.cltParam[0] || 1)
        for (const sign of [1, -1] as const) {
          this.spawnMissileByKey(
            subKey,
            prevX,
            prevY,
            prevX + pdx * sign,
            prevY + pdy * sign,
            {
              classId: subId,
              ownerType: unit.ownerType,
              ownerId: unit.ownerId,
              sourceSkillId: unit.sourceSkillId,
              skillLevel: unit.skillLevel,
              subLoopCount: loops,
            },
          )
        }
      }
    }
  } else if (cltRow !== undefined && cltRow.pCltDoFunc === 45) {
    // 1.13c D2Client.dll MissCltDoFunc[45] (`0x6FB6B500` -> `0x6FB69470`, `distraction fog` #394):
    // Removes missile (`0x6FB61720`) if `CltSubMissile1 < 0`; otherwise spawns `CltSubMissile1` (`distraction puff` #395,
    // Vel=0) AT integer `(Math.floor(prevX), Math.floor(prevY))` aimed toward `(cx + dx, cy + dy)` (`flags = 0x20`).
    const subId = cltRow.cltSubMissile[0]
    if (subId < 0) {
      this._units.delete(unit.key)
      return true
    }
    stepCloudPuffScatter0x6FB69470(
      this,
      unit,
      subId,
      cltRow.cltParam[0],
      cltRow.cltParam[1],
      cltRow.cltParam[2],
      prevX,
      prevY,
      remBeforeStep,
    )
  }
  if (cltRow?.pCltDoFunc === 9) {
    // 1.13c D2Client.dll MissCltDoFunc[9] (`0x6FB68F00`, `meteorcenter` #101, `vampiremeteorcenter` #133,
    // `royalstrikemeteorcenter` #564):
    // - Validates `CltSubMissile1 >= 0` (`0x6FB68F59`, else removes unit).
    // - Progressive light radius ramp (`0x6FB68F88..0x6FB69005`): targetLight = Skills.txt calc1 (`#171 VampireMeteor`
    //   = `5 + (slvl - 1)`, `#56 Meteor` / `#280 Royal Strike` = `6`), clamped `[1, 60]`, `step = max(1, trunc(60 / targetLight))`.
    // - At `prevAgeTicks === 0`: spawns `CltSubMissile1` (`meteor`/`vampiremeteor`/`royalstrikemeteor`) FIRST,
    //   then `CltSubMissile2` (`meteortail`/`royalstrikemeteortail`) SECOND with 3D trajectory
    //   `x = -(slideRate * descentFrames) << 11`, `z = +(fallRate * descentFrames) << 11`, `vx = +slideRate << 11`, `vz = -fallRate << 11`.
    // - At `prevAgeTicks === descentFrames - 2` (`57`, `0x6FB69170..0x6FB6919F`): stops travel sound and plays `ProgSound`
    //   (`2438` `sorceress_meteor_impact` for `#101 meteorcenter`).
    const sub1Id = cltRow.cltSubMissile[0]
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    if (!sub1Key) {
      this._units.delete(unit.key)
      return true
    }
    const slvl = Math.max(1, unit.skillLevel ?? 1)
    const skillId =
      unit.sourceSkillId ??
      (unit.missileKey === 'vampiremeteorcenter'
        ? 171
        : unit.missileKey === 'royalstrikemeteorcenter'
          ? 280
          : 56)
    const descentFrames = Math.max(1, cltRow.cltParam[0] || 59)
    const fallRate = Math.max(1, cltRow.cltParam[1] || 25)
    const slideRate = Math.max(1, cltRow.cltParam[2] || 15)
    const rawTargetLight = skillId === 171 ? 5 + (slvl - 1) : 6
    const targetLight = Math.max(1, Math.min(60, rawTargetLight))
    const lightStep = Math.max(1, Math.trunc(60 / targetLight))
    if (unit.missileLightRadius === undefined) {
      unit.missileLightRadius = stepMissileRow?.light ?? 4
    }
    if ((prevAgeTicks + 1) % lightStep === 0 && unit.missileLightRadius < targetLight) {
      unit.missileLightRadius += 1
    }
    if (prevAgeTicks === 0) {
      const destX = unit.targetX ?? unit.x
      const destY = unit.targetY ?? unit.y
      const skyX = destX - (slideRate * descentFrames) / 32
      const startZ = fallRate * descentFrames
      const spawnFallingSub = (sId: number, sKey: string): void => {
        const sub = this.spawnMissileByKey(sKey, skyX, destY, destX, destY, {
          classId: sId,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
          sourceSkillId: skillId,
          skillLevel: slvl,
          altitude: startZ,
          verticalDescentPerTick: fallRate,
          maxTicks: descentFrames + 1,
          expandSubMissiles: false,
        })
        sub.originX = destX
        sub.originY = destY
        sub.targetX = destX
        sub.targetY = destY
        sub.vx = 0
        sub.vy = 0
        sub.traj3d = {
          x: -(slideRate * descentFrames) << TRAJ_FIXED_SHIFT,
          y: 0,
          z: startZ << TRAJ_FIXED_SHIFT,
          vx: slideRate << TRAJ_FIXED_SHIFT,
          vy: 0,
          vz: -(fallRate << TRAJ_FIXED_SHIFT),
          az: 0,
          targetX: 0,
          targetY: 0,
          targetZ: 0,
          rising: false,
          stopped: false,
          explodeOnStop: true,
        }
        sub.altitude = startZ
      }
      spawnFallingSub(sub1Id, sub1Key)
      const sub2Id = cltRow.cltSubMissile[1]
      const sub2Key = missileKeyByIdStrict113c(sub2Id)
      if (sub2Key) {
        spawnFallingSub(sub2Id, sub2Key)
      }
    }
    if (prevAgeTicks === descentFrames - 2) {
      const soundEntry = getMissileSoundEntry113c(
        unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
      )
      this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
      if (soundEntry && soundEntry.progSound > 0) {
        this.pushSoundRequest({
          kind: 'sound',
          soundId: soundEntry.progSound,
          unitId: unit.id,
          unit: { unitType: 'missile', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
      }
    }
  } else if (cltRow?.pCltDoFunc === 48) {
    // 1.13c D2Client.dll MissCltDoFunc[48] (`0x6FB675C0`, `erruption center` #461):
    // Owner-gated (`0x6FB675EA`, deletes if missing); Skills.txt #234 Eruption: calc1 = 7 (radius), calc2 = 6 (freq).
    // On ELAPSED `prevAgeTicks % freq === 0` (`#10985`), seeds `unit.seed` from `(cx + prevAgeTicks) >>> 0`,
    // rolls `rad = max(1, radius - 1)` -> `dx = RAND(2*rad) - rad`, `dy = RAND(2*rad) - rad`,
    // tests collision mask `0x45` (`!isSubTileBlocked && !isSubTileMissileBlocked(..., 3)`), and spawns
    // `erruption crack 1` (`randomDirection: true`, `flags |= 0x10000`) + `erruption smoke 1` (`randomDirection: true`).
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (!ownerUnit) {
      this._units.delete(unit.key)
      return true
    }
    const radius = 7
    const freq = 6
    if (prevAgeTicks % freq === 0) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      SEED_InitLowSeed(unit.seed, (cx + prevAgeTicks) >>> 0)
      const rad = Math.max(1, radius - 1)
      const sx = cx + SEED_RollLimitedRandomNumber(unit.seed, 2 * rad) - rad
      const sy = cy + SEED_RollLimitedRandomNumber(unit.seed, 2 * rad) - rad
      if (!this.isSubTileBlocked(sx, sy) && !this.isSubTileMissileBlocked(sx, sy, 3)) {
        const sub1Id = cltRow.cltSubMissile[0]
        const sub1Key = missileKeyByIdStrict113c(sub1Id) ?? 'erruption crack 1'
        const crack = this.spawnMissileByKey(sub1Key, sx, sy, sx, sy, {
          ...(sub1Id >= 0 ? { classId: sub1Id } : {}),
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
          randomDirection: true,
        })
        crack.vx = 0
        crack.vy = 0
        crack.flags = (crack.flags | 0x10000) >>> 0
        const sub2Id = cltRow.cltSubMissile[1]
        const sub2Key = missileKeyByIdStrict113c(sub2Id) ?? 'erruption smoke 1'
        const smoke = this.spawnMissileByKey(sub2Key, sx, sy, sx, sy, {
          ...(sub2Id >= 0 ? { classId: sub2Id } : {}),
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
          randomDirection: true,
        })
        smoke.vx = 0
        smoke.vy = 0
      }
    }
  } else if (cltRow?.pCltDoFunc === 50) {
    // 1.13c D2Client.dll MissCltDoFunc[50] (`0x6FB6B2A0`, `volcano` #479):
    // Validates `CltSubMissile1 >= 0` (`0x6FB6B2EB`, else removes unit);
    // `freq = CltParam1 || 2` (`#244 calc4`), `radius = CltParam2 || 12` (`#244 aurarangecalc`),
    // checks ELAPSED `prevAgeTicks > CltParam3 (2) && prevAgeTicks < CltParam4 (128) && prevAgeTicks % freq === 0` (`0x6FB6B360..0x6FB6B38B`);
    // carries RNG seed in `TargetX` (`cltCountdown`), rolling `(tx, ty)` in `[-radius, +radius]`, and spawns
    // `volcano debris 2` via `spawnLobbedMissile0x6FB69A80` with `lobHeight = CltParam5 || 30`.
    const sub1Id = cltRow.cltSubMissile[0]
    if (sub1Id < 0) {
      this._units.delete(unit.key)
      return true
    }
    const freq = cltRow.cltParam[0] > 0 ? cltRow.cltParam[0] : 2
    const radius = cltRow.cltParam[1] > 0 ? cltRow.cltParam[1] : 12
    const minElapsed = cltRow.cltParam[2]
    const maxElapsed = cltRow.cltParam[3]
    const lobHeight = cltRow.cltParam[4] > 0 ? cltRow.cltParam[4] : 0x1e
    if (prevAgeTicks > minElapsed && prevAgeTicks < maxElapsed && prevAgeTicks % freq === 0) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      SEED_InitLowSeed(unit.seed, unit.cltCountdown ?? 0)
      const span = 2 * radius + 1
      const tx = cx + SEED_RollLimitedRandomNumber(unit.seed, span) - radius
      const ty = cy + SEED_RollLimitedRandomNumber(unit.seed, span) - radius
      unit.cltCountdown = unit.seed.lo >>> 0
      spawnLobbedMissile0x6FB69A80(
        this,
        unit,
        sub1Id,
        0,
        0,
        tx,
        ty,
        unit.sourceSkillId ?? 244,
        Math.max(1, unit.skillLevel ?? 1),
        lobHeight,
      )
    }
  }
  if (unit.emitterKind === 'frozenorb') {
    // 1.13c MISSMODE_SrvDo15_FrozenOrb (0x6FC581F0) / pCltDoFunc=19:
    // Every CltParam1=1 frame, spawns 1 frozenorbbolt (CltSubMissile1) aimed at the 64-entry
    // circle table (CLTDO25_RING_X_113C / CLTDO25_RING_Y_113C), stepping index by CltParam2=19 mod 64.
    const idx = (unit.subMissileIdx ?? 0) & 63
    const tx = unit.x + CLTDO25_RING_X_113C[idx]!
    const ty = unit.y + CLTDO25_RING_Y_113C[idx]!
    this.spawnMissileByKey('frozenorbbolt', unit.x, unit.y, tx, ty, {
      ownerType: unit.ownerType,
      ownerId: unit.ownerId,
      sourceSkillId: unit.sourceSkillId,
      skillLevel: unit.skillLevel,
    })
    unit.subMissileIdx = (idx + 19) & 63
  } else if (cltRow?.pCltDoFunc === 13) {
    // 1.13c D2Client.dll MissCltDoFunc[13] (`0x6FB6BC10` -> `0x6FB68DF0` -> `0x6FB62E00`, `blizzardcenter` #158):
    // Validates `CltSubMissile1 >= 0` (`159`), Skills.txt #59 `calc1 = 7` (radius), `calc2 = 4` (freq);
    // picks random shard in `[CltSubMissile1..CltSubMissile2]` (`blizzard1..4` #159..#162) and spawns via `0x6FB68DF0` + `0x6FB62E00` (24-tick descent).
    const sub1Id = cltRow.cltSubMissile[0]
    const sub2Id = cltRow.cltSubMissile[1]
    const radius = 7
    const freq = 4
    if (sub1Id < 0 || radius <= 0 || freq <= 0) {
      this._units.delete(unit.key)
      return true
    }
    const shardId =
      sub2Id > sub1Id
        ? sub1Id + SEED_RollLimitedRandomNumber(unit.seed, sub2Id - sub1Id + 1)
        : sub1Id
    spawnBlizzardShard0x6FB68DF0(this, unit, freq, radius, shardId, prevAgeTicks)
  } else if (cltRow?.pCltDoFunc === 51) {
    // 1.13c D2Client.dll MissCltDoFunc[51] (`0x6FB673E0`, `recycler delay` #498 & `vine recycler delay` #540):
    // - At `prevAgeTicks === CltParam1` (`10` / `20`): spawns 1 `CltSubMissile1` (`recycler vine` #499, `randomDirection: true`)
    //   at `(cx, cy)` plus `CltParam3` (`3` / `0`) extra vines within `±CltParam4` (`1` / `0`).
    // - At `prevAgeTicks === CltParam2` (`23` / `45`): sets owner corpse `clientNoDraw = true` (`0x40000` UNITFLAGEX_DONOTDRAW),
    //   spawns 1 `CltSubMissile2` (`recycler explosion` #501, `randomDirection: true`), and plays `ProgSound`
    //   (`2458` `necromancer_corpseexp_1` for `#498`). Never attaches `ProgOverlay`.
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const p1 = cltRow.cltParam[0]
    const p2 = cltRow.cltParam[1]
    const p3 = cltRow.cltParam[2]
    const p4 = cltRow.cltParam[3]
    const cx = Math.floor(unit.x)
    const cy = Math.floor(unit.y)
    if (prevAgeTicks === p1 && ownerUnit) {
      const sub1Id = cltRow.cltSubMissile[0]
      const sub1Key = missileKeyByIdStrict113c(sub1Id)
      if (sub1Key) {
        const vine = this.spawnMissileByKey(sub1Key, cx, cy, cx, cy, {
          classId: sub1Id,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
          randomDirection: true,
        })
        vine.vx = 0
        vine.vy = 0
        vine.alwaysExplode = true
        const extraSpan = p4 > 0 ? p4 * 2 + 1 : 0
        for (let i = 0; i < p3; i++) {
          const ox = extraSpan > 0 ? SEED_RollLimitedRandomNumber(unit.seed, extraSpan) - p4 : 0
          const oy = extraSpan > 0 ? SEED_RollLimitedRandomNumber(unit.seed, extraSpan) - p4 : 0
          const extraVine = this.spawnMissileByKey(sub1Key, cx + ox, cy + oy, cx + ox, cy + oy, {
            classId: sub1Id,
            ownerType: ownerUnit.unitType,
            ownerId: ownerUnit.id,
            sourceSkillId: unit.sourceSkillId,
            skillLevel: unit.skillLevel,
            randomDirection: true,
          })
          extraVine.vx = 0
          extraVine.vy = 0
          extraVine.alwaysExplode = true
        }
      }
    }
    if (prevAgeTicks === p2) {
      if (ownerUnit) {
        ownerUnit.clientNoDraw = true
      }
      const sub2Id = cltRow.cltSubMissile[1]
      const sub2Key = missileKeyByIdStrict113c(sub2Id)
      if (sub2Key && ownerUnit) {
        const exp = this.spawnMissileByKey(sub2Key, cx, cy, cx, cy, {
          classId: sub2Id,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: unit.sourceSkillId,
          skillLevel: unit.skillLevel,
          randomDirection: true,
          loopAnim: false,
        })
        exp.vx = 0
        exp.vy = 0
        // 1.13c D2Client.dll 0x6FB6750F..0x6FB675A4: ProgSound runs only when sub2 was created for a valid owner.
        const soundEntry = getMissileSoundEntry113c(
          unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
        )
        if (soundEntry && soundEntry.progSound > 0) {
          this.pushSoundRequest({
            kind: 'sound',
            soundId: soundEntry.progSound,
            unitId: unit.id,
            unit: { unitType: 'missile', id: unit.id, x: cx, y: cy },
            x: cx,
            y: cy,
          })
        }
      }
    }
  } else if (cltRow?.pCltDoFunc === 10) {
    // 1.13c D2Client.dll MissCltDoFunc[10] (`0x6FB6BD40` -> `0x6FB68DF0` -> `0x6FB62E00`, `monblizcenter` #106):
    // `CltSubMissile1=107` (`monbliz1`), `CltSubMissile2=110` (`monbliz4`), `CltParam1=5`, `CltParam2=8`, `CltParam3=4`.
    // `q = trunc(slvl / max(1, CltParam3))`, `radius = CltParam1 + max(2, q)`, `freq = max(3, CltParam2 - q)`.
    const sub1Id = cltRow.cltSubMissile[0]
    const sub2Id = cltRow.cltSubMissile[1]
    if (sub1Id < 0) {
      this._units.delete(unit.key)
      return true
    }
    const shardId =
      sub2Id > sub1Id
        ? sub1Id + SEED_RollLimitedRandomNumber(unit.seed, sub2Id - sub1Id + 1)
        : sub1Id
    const slvl = Math.max(1, unit.skillLevel ?? 1)
    const div = Math.max(1, cltRow.cltParam[2] || 4)
    const q = Math.trunc(slvl / div)
    const radius = (cltRow.cltParam[0] || 5) + Math.max(2, q)
    const freq = Math.max(3, (cltRow.cltParam[1] || 8) - q)
    spawnBlizzardShard0x6FB68DF0(this, unit, freq, radius, shardId, prevAgeTicks)
  }
  return false
}
