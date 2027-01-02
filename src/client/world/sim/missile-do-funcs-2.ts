/**
 * Post-movement curse/CltDo[4] and Act 1-3 Quest FX / boss death controller handlers (`src/client/world/sim/missile-do-funcs-2.ts`).
 */

import { d2Rand, LIGHT_SEED_HI } from '../../../common/drlg/light-grid.ts'
import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { missileCltColsByName113c, type MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES } from '../../../common/skills/missiles-data.ts'
import {
  andyFireColRamp113c,
  BR_DEATH_CONTROL_CLT_PARAM1,
  BR_DEATH_CONTROL_CLT_SUBMISSILE1,
  BR_DEATH_CONTROL_INITIAL_COUNTDOWN,
  brDeathBoltOffset,
  brDeathControlDelay,
  cltDo26SubOffset,
  durielDeathPhase113c,
  radamentDeathPhase113c,
  stepCltCountdown,
} from '../boss-death-cltdo-113c.ts'
import type { ClientUnit } from '../client-unit.ts'
import { tickCurseCenter113c } from '../curse-center-113c.ts'
import { pathEnteredNewSubtile } from '../missile-cltdo8-trail-113c.ts'
import { lobFrames } from '../missile-lob-113c.ts'
import {
  ORB_MIST_MISSILE_ROWS,
  orbMistTick,
  TOWER_MIST_MISSILE_ROWS,
  towerChestSpawnerTick,
} from '../quest-fx-compelling-orb-113c.ts'
import { QUEST_FX_MISSILES_113C } from '../quest-fx-data-113c.ts'
import {
  HF_CONTROL_BURST_FRAME,
  HF_CONTROL_MISSILE,
  HF_FRAGMENT_DX,
  HF_FRAGMENT_DY,
  HF_FRAGMENT1_MISSILE,
  HF_FRAGMENT2_MISSILE,
  HF_FRAGMENT3_MISSILE,
  HF_SHAKE,
  HF_SPIRIT_VZ,
  HF_SPIRIT1_MISSILE,
  hfFragment3Tick,
  hfFragmentDelay,
  hfFragmentRange,
} from '../quest-fx-hellforge-113c.ts'
import {
  HORADRIC_SHAKE_AMPLITUDE,
  HORADRIC_SHAKE_SUSTAIN_MS,
  horadricStaffTick,
  TRAJ_FIXED_SHIFT,
} from '../quest-fx-horadric-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { missileKeyByIdStrict113c, type MissileSeed, resolveRevealedRoomKeyAt } from './missile-helpers.ts'
import { reaimMissileVelocity113c, stepCloudPuffScatter0x6FB69470 } from './missile-patterns.ts'

/** Runs post-step curse center (`CltDo[17]`) and `CltDo[4]` handlers. Returns `true` if the missile exited early. */
export function stepMissileCurseAndCltDo4(
  this: ClientWorldInternal,
  unit: ClientUnit,
  cltRow: MissileCltColsRow113c | undefined,
  prevX: number,
  prevY: number,
  prevAgeTicks: number,
  remBeforeStep: number,
): boolean {
  if (
    unit.missileKey === 'cursecenter' ||
    unit.missileKey === 'mindblast center' ||
    missileCltColsByName113c(unit.missileKey ?? '')?.pCltDoFunc === 17
  ) {
    // 1.13c MISSMODE_CltDo17_CurseCenter (0x6fb6bb40): scatter waves on elapsed % 3 === 0 while elapsed < CltParam1
    // (CltParam1 = 7 for cursecenter -> 0/3/6; CltParam1 = 10 for mindblast center -> 0/3/6/9).
    // Missing sub-missile (after CltSubMissile1 fallback) or radius <= 0 removes client-side (0x6fb61720).
    if (!(prevAgeTicks === 0 && unit.curseCenterWave0Spawned)) {
      const hasRoomAt =
        this._revealedRooms.size > 0
          ? (rx: number, ry: number) => this.resolveAreaFromRevealedRooms(rx, ry) > 0
          : undefined
      const ccResult = tickCurseCenter113c(
        this.spawnMissileByKey.bind(this),
        unit,
        prevAgeTicks,
        hasRoomAt,
      )
      if (ccResult.removeMissile) {
        this._units.delete(unit.key)
        return true
      }
    }
  }

  if (cltRow?.pCltDoFunc === 4) {
    // 1.13c D2Client.dll MissCltDoFunc[4] (`0x6FB6BE00` -> `0x6FB69470`, all 14 rows including `chillbloodcloud` #156,
    // `catapult plague cloud` #420, `plaguejavlinexplode` #437, `baal taunt poison` #549, `viper_poisjavcloud` #649):
    // Uses `remBeforeStep` (`#10737` before CltDo[1]), `unit.seed`, and integer `(Math.floor(prevX), Math.floor(prevY))`.
    stepCloudPuffScatter0x6FB69470(
      this,
      unit,
      cltRow.cltSubMissile[0],
      cltRow.cltParam[0],
      cltRow.cltParam[1],
      cltRow.cltParam[2],
      prevX,
      prevY,
      remBeforeStep,
    )
  }
  return false
}

/** Runs Act 1-3 Quest FX and boss death controller `CltDo` handlers (`denofevillight`..`queendeathcenter`). Returns `true` if matched. */
export function stepMissileQuestFxControllersA(
  this: ClientWorldInternal,
  unit: ClientUnit,
  cltRow: MissileCltColsRow113c | undefined,
  prevX: number,
  prevY: number,
  prevAgeTicks: number,
  remBeforeStep: number,
  mSeed: MissileSeed,
): boolean {
  // 1.13c Quest FX & Boss Death FX missile CltDoFunc callbacks (Issues #872, #873)
  if (unit.missileKey === 'denofevillight') {
    // 1.13c MISSMODE_CltDo23 (0x6fb62980): if remaining ticks < 100, extend lifetime by +500
    const ageTicks = unit.ageTicks ?? 0
    if ((unit.maxTicks ?? 300) - ageTicks < 100) {
      unit.maxTicks = ageTicks + 500
    }
  } else if (unit.missileKey === 'cairnstones') {
    // 1.13c MISSMODE_CltDo24 (0x6fb6b8f0):
    // Phase A (0x6fb6b980 -> 0x6FB68DF0): owner-gated (`0x6FB68E14..0x6FB68E21`), reseeds & mutates unit.seed
    // with (elapsed + floor(x), 666), checks strict mask 0x4 (`isSubTileMissileBlocked(..., 4)`), spawns sky bolt (384).
    // Phase B (0x6fb6ba02..0x6fb6bb1f): requires valid owner, iterates stones in missile's revealed room
    // when rooms are loaded, spawns stone sky bolts + inter-stone ground arcs (290, flags 0x421, including
    // stone === prevStone), and rolls `RAND(4) === 0` on `prevStone.seed`.
    const row288 = QUEST_FX_MISSILES_113C[288]!
    const rem = remBeforeStep
    const elapsed = prevAgeTicks
    const cairnOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (cairnOwner && row288.cltParam1 < rem && rem < row288.range - row288.cltParam1) {
      if (elapsed % Math.max(1, row288.cltParam2) === 0) {
        unit.seed.lo = (elapsed + Math.floor(unit.x)) >>> 0
        unit.seed.hi = LIGHT_SEED_HI
        const rx = 16 - d2Rand(unit.seed, 32)
        const ry = 16 - d2Rand(unit.seed, 32)
        const bx = Math.floor(unit.x) + rx
        const by = Math.floor(unit.y) + ry
        if (!this.isSubTileBlockedByMask113c(bx, by, 0x0004)) {
          this.spawnCairnSkyBolt(bx, by, unit)
        }
      }
    }
    if (cairnOwner && row288.cltParam1 < rem && rem < row288.cltParam1 + 125) {
      {
        const row290 = QUEST_FX_MISSILES_113C[290]!
        const ctrlRoomKey = resolveRevealedRoomKeyAt(this, unit.x, unit.y)
        for (const stone of this._units.values()) {
          if (
            stone.unitType !== 'object' ||
            stone.classId < 17 ||
            stone.classId > 21 ||
            Math.abs(stone.x - unit.x) >= 40 ||
            Math.abs(stone.y - unit.y) >= 40
          ) {
            continue
          }
          if (ctrlRoomKey !== null && resolveRevealedRoomKeyAt(this, stone.x, stone.y) !== ctrlRoomKey) {
            continue
          }
          this.spawnCairnSkyBolt(stone.x, stone.y, unit)
          if (rem % 8 === 0) {
            const prevStone =
              unit.cairnPrevStoneId !== undefined
                ? this.getUnit('object', unit.cairnPrevStoneId)
                : undefined
            if (!prevStone) {
              unit.cairnPrevStoneId = stone.id
            } else {
              const dist = Math.hypot(prevStone.x - stone.x, prevStone.y - stone.y)
              const dwVel = Math.floor(((row290.vel << 8) * 75) / 100)
              const groundTicks = dist > 1e-5 ? lobFrames(dist, dwVel) : 1
              const gBolt = this.spawnMissileByKey(
                'cairnstonesground',
                stone.x,
                stone.y,
                prevStone.x,
                prevStone.y,
                {
                  classId: row290.id,
                  ownerType: cairnOwner.unitType,
                  ownerId: cairnOwner.id,
                  maxTicks: groundTicks,
                  pierce: true,
                  missileSeed: {
                    lo: ((stone.id ^ 0x6ac690c5) + rem) >>> 0,
                    hi: LIGHT_SEED_HI,
                  },
                },
              )
              gBolt.alwaysExplode = false
              if (d2Rand(prevStone.seed, 4) === 0) {
                unit.cairnPrevStoneId = stone.id
              }
            }
          }
        }
      }
    }
  } else if (unit.classId === HF_CONTROL_MISSILE && unit.missileKey === 'hfcontrol') {
    // 1.13c MissCltDoFunc[38] (0x6fb6a7e0 -> 0x6fb64fb0): the forge is TargetX; frame 10 -> 14 hffragment1
    // shards with flags = 0x8102 (ballistic Z lob `0x100` + range override `0x8000`, owner-gated `0x6fb650a2`)
    // + screen shake.
    const forge = unit.cltCountdown !== undefined ? this.getUnit('object', unit.cltCountdown) : undefined
    const hfOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (forge && prevAgeTicks === HF_CONTROL_BURST_FRAME) {
      if (hfOwner) {
        const frag1Range = CANONICAL_113C_MISSILES.hffragment1!.range
        for (let i = 0; i < HF_FRAGMENT_DX.length; i++) {
          const frag = this.spawnMissileByKey(
            'hffragment1',
            unit.x,
            unit.y,
            unit.x + HF_FRAGMENT_DX[i]!,
            unit.y + HF_FRAGMENT_DY[i]!,
            {
              classId: HF_FRAGMENT1_MISSILE,
              ownerType: hfOwner.unitType,
              ownerId: hfOwner.id,
              sourceSkillId: unit.sourceSkillId,
              skillLevel: unit.skillLevel,
              maxTicks: hfFragmentRange(i, frag1Range),
              lob: true,
              lobHeight: 0,
            },
          )
          frag.cltCountdown = unit.cltCountdown
          frag.cltCountdownY = hfFragmentDelay(unit.seed)
        }
      }
      this.startScreenShake(HF_SHAKE.sustainMs, HF_SHAKE.amplitude, HF_SHAKE.rampUpMs, HF_SHAKE.rampDownMs)
    }
  } else if (unit.classId === HF_FRAGMENT1_MISSILE || unit.classId === HF_FRAGMENT2_MISSILE) {
    // 1.13c MissCltDoFunc[39] (0x6fb62480): with an owner the shard is held on frame 0.
    const owner = unit.ownerType && unit.ownerId !== undefined ? this.getUnit(unit.ownerType, unit.ownerId) : undefined
    if (owner) {
      unit.frame = 0
      unit.initialFrame = 0
    }
  } else if (unit.classId === HF_FRAGMENT3_MISSILE && unit.missileKey === 'hffragment3') {
    // 1.13c MissCltDoFunc[40] (0x6fb6a880): TargetY countdown; at 0 one hfspirit1 (0x6fb65380), next RAND(35) + 10.
    const owner = unit.ownerType && unit.ownerId !== undefined ? this.getUnit(unit.ownerType, unit.ownerId) : undefined
    if (owner) {
      const tick = hfFragment3Tick(unit.cltCountdownY ?? 0, unit.seed)
      if (tick.spawn) {
        const forge = unit.cltCountdown !== undefined ? this.getUnit('object', unit.cltCountdown) : undefined
        if (forge) {
          const spirit = this.spawnMissileByKey('hfspirit1', unit.x, unit.y, unit.x, unit.y, {
            classId: HF_SPIRIT1_MISSILE,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          })
          spirit.vx = 0
          spirit.vy = 0
          spirit.traj3d = { z: 0, vz: HF_SPIRIT_VZ, az: 0, targetZ: Number.MAX_SAFE_INTEGER, rising: true, stopped: false }
          spirit.altitude = 0
          spirit.cltCountdown = Math.floor(unit.x) - Math.floor(forge.x)
          spirit.cltCountdownY = Math.floor(unit.y) - Math.floor(forge.y)
        }
      }
      unit.cltCountdownY = tick.nextTargetY
    }
  } else if (unit.missileKey === 'horadricstaff') {
    // 1.13c MISSMODE_CltDo31 (0x6fb64b80); rem = #10737 before the CltDoFunc 1 tail decrements it.
    // D2Client initializes unit+0x20 on missile creation; fall back to mSeed when spawned via S2C 0x73.
    const staffSeed = unit.missileSeed ?? mSeed
    unit.missileSeed = staffSeed
    const tick = horadricStaffTick(remBeforeStep, Math.floor(unit.x), Math.floor(unit.y), staffSeed)
    if (tick.shake) this.startScreenShake(HORADRIC_SHAKE_SUSTAIN_MS, HORADRIC_SHAKE_AMPLITUDE, 0, 0)
    for (const spawn of tick.spawns) this.spawnHoradricStaffChild(spawn, unit)
  } else if (unit.missileKey === 'orbmist') {
    // 1.13c MISSMODE_CltDo25 (0x6fb683d0) runs before the CltDoFunc 1 tail moves the mist: elapsed = #10985 and the
    // position is the one of this tick's start. Fall back to mSeed when spawned via S2C 0x73 (matches towermist).
    const mistSeed = unit.missileSeed ?? mSeed
    unit.missileSeed = mistSeed
    const spawn = orbMistTick(prevAgeTicks, Math.floor(prevX), Math.floor(prevY), mistSeed)
    if (spawn !== null) {
      const row = ORB_MIST_MISSILE_ROWS.trail
      this.spawnMissileByKey(row.name, spawn.x, spawn.y, spawn.targetX, spawn.targetY, {
        classId: row.id,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        maxTicks: row.range,
      })
    }
  } else if (unit.missileKey === 'towermist') {
    // 1.13c MISSMODE_CltDo25 (0x6fb683d0) for towermist (#291, Issue #1215): spawns towermisttrail (#292)
    // before the CltDoFunc 1 tail advances the mist toward the Tower Chest.
    const mistSeed = unit.missileSeed ?? mSeed
    const spawn = orbMistTick(
      prevAgeTicks,
      Math.floor(prevX),
      Math.floor(prevY),
      mistSeed,
      TOWER_MIST_MISSILE_ROWS.mist,
    )
    if (spawn !== null) {
      const row = TOWER_MIST_MISSILE_ROWS.trail
      this.spawnMissileByKey(row.name, spawn.x, spawn.y, spawn.targetX, spawn.targetY, {
        classId: row.id,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        maxTicks: row.range,
      })
    }
  } else if (unit.missileKey === 'towerchestspawner') {
    // 1.13c MISSMODE_CltDo30 (0x6fb679f0) for towerchestspawner (#332, Issue #1215):
    // At elapsed === CltParam1 (150) sets TargetY = 1; while active and elapsed % CltParam2 (2) === 0,
    // spawns CltSubMissile1 = towermisttrail (#292) around the chest within [-CltParam3, CltParam3] ([-5, 5]).
    const spawnerSeed = unit.missileSeed ?? mSeed
    const step = towerChestSpawnerTick(
      prevAgeTicks,
      unit.cltCountdownY ?? 0,
      Math.floor(prevX),
      Math.floor(prevY),
      spawnerSeed,
      TOWER_MIST_MISSILE_ROWS.chestSpawner,
    )
    unit.cltCountdownY = step.active
    if (step.spawn !== null) {
      const row = TOWER_MIST_MISSILE_ROWS.trail
      this.spawnMissileByKey(
        row.name,
        step.spawn.x,
        step.spawn.y,
        step.spawn.targetX,
        step.spawn.targetY,
        {
          classId: row.id,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
          maxTicks: row.range,
        },
      )
    }
  } else if (unit.missileKey === 'diablo appears') {
    // 1.13c MISSMODE_CltDo37 (0x6fb62500):
    // rem === 150 -> StartScreenShake(4000, 25, 0, 0)
    // rem === 50  -> S_PlayGlobalSound(4638 = 0x121e monster_diablo_taunt_1) (`0x6fb62520..0x6fb62535`)
    if (remBeforeStep === 150) {
      this.startScreenShake(4000, 25, 0, 0)
    } else if (remBeforeStep === 50) {
      this.pushSoundRequest({
        soundId: 4638,
        x: unit.x,
        y: unit.y,
      })
    }
  } else if (unit.missileKey === 'andycontrol0') {
    // 1.13c D2Client.dll MissCltDoFunc[29] (`0x6FB6C210`, `andycontrol0` #307):
    // Requires resolved owner (`0x6FB6C255`); uses `unit.seed` throughout.
    const andyOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (andyOwner) {
      const cx = Math.floor(unit.x)
      const cy = Math.floor(unit.y)
      const range = unit.maxTicks ?? 350
      // 1) Fire column (`elapsed > 10`, `0x6FB6C260 -> 0x6FB67DE0`):
      if (prevAgeTicks > 10) {
        const lvl = andyFireColRamp113c(prevAgeTicks, range)
        const span = 7 * lvl
        const half = Math.trunc(span / 2)
        const fireCount = Math.min(8, span)
        for (let i = 0; i < fireCount; i++) {
          const xOffPx = SEED_RollLimitedRandomNumber(unit.seed, span) - half
          const yOffPx = SEED_RollLimitedRandomNumber(unit.seed, span) - half
          const vzPx = SEED_RollLimitedRandomNumber(unit.seed, 6)
          const col = this.spawnMissileByKey('andycolumnfire', cx, cy, cx, cy, {
            classId: 311,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          })
          col.vx = 0
          col.vy = 0
          col.traj3d = {
            x: xOffPx << TRAJ_FIXED_SHIFT,
            y: yOffPx << TRAJ_FIXED_SHIFT,
            z: -30 << TRAJ_FIXED_SHIFT,
            vx: 0,
            vy: 0,
            vz: vzPx << TRAJ_FIXED_SHIFT,
            az: 3 << TRAJ_FIXED_SHIFT,
            targetZ: Number.MAX_SAFE_INTEGER,
            rising: true,
            stopped: false,
          }
          col.altitude = -30
        }
        // `0x6FB67F67`: at elapsed === 315 (`0x13b`), play `andariel_fire_end` (sound ID 451 = andycolumnfirebase.ProgSound)
        if (prevAgeTicks === 315) {
          this.pushSoundRequest({
            soundId: 451,
            x: cx,
            y: cy,
          })
        }
        // `0x6FB6B669`: on even elapsed frames (and every 16 frames when lvl < 3), spawn `andycolumnfirebase` (#310)
        if (prevAgeTicks % 2 === 0 && (lvl >= 3 || prevAgeTicks % 16 === 0)) {
          const r = lvl < 3 ? 1 : lvl < 6 ? 2 : lvl < 9 ? 3 : 4
          const ox = r <= 1 ? 0 : SEED_RollLimitedRandomNumber(unit.seed, r) - Math.trunc(r / 2)
          const oy = r <= 1 ? 0 : SEED_RollLimitedRandomNumber(unit.seed, r) - Math.trunc(r / 2)
          const base = this.spawnMissileByKey('andycolumnfirebase', cx + ox, cy + oy, cx + ox, cy + oy, {
            classId: 310,
            ownerType: unit.ownerType,
            ownerId: unit.ownerId,
          })
          base.vx = 0
          base.vy = 0
        }
      }
      // 2) Firewallmaker (`elapsed % CltParam1 (25) === 0`, `0x6FB6C2B5 -> 0x6FB682B0`, radius 20, default Range 50):
      const fwInterval = Math.max(1, cltRow?.cltParam[0] ?? 25)
      if (prevAgeTicks % fwInterval === 0) {
        const { dx, dy } = cltDo26SubOffset(unit.seed, 20)
        const maker = this.spawnMissileByKey('andyfirewallmaker', cx, cy, cx + dx, cy + dy, {
          classId: 308,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        maker.cltCountdown = dx
        maker.cltCountdownY = dy
      }
      // 3) Screen shake (`elapsed === 90`, `0x6FB6C2DC -> 0x6FB6C328`):
      // CltParam2 = 7 -> rampUp = rampDown = trunc(7/3)*1000 = 2000ms, sustain = 3000ms, amp = 8.
      if (prevAgeTicks === 90) {
        const n = cltRow?.cltParam[1] && cltRow.cltParam[1] > 0 ? cltRow.cltParam[1] : 7
        const thirdMs = Math.trunc(n / 3) * 1000
        const sustainMs = (n - 2 * Math.trunc(n / 3)) * 1000
        this.startScreenShake(sustainMs, 8, thirdMs, thirdMs)
      }
      // 4) Falling debris (`115 < elapsed < 315`, `0x6FB6C335 -> 0x6FB67B40`):
      // In `200 < elapsed < 225`: 2x/frame with radius=6, z=400, vz=-50; else if `elapsed % 4 === 0`: 1x with radius=20, z=200, vz=-25.
      if (prevAgeTicks > 115 && prevAgeTicks < 315) {
        const spawnAndyDebris = (radius: number, zPx: number, vzPx: number): void => {
          for (let attempt = 0; attempt < 4; attempt++) {
            const dx = SEED_RollLimitedRandomNumber(unit.seed, radius * 2 + 1) - radius
            const dy = SEED_RollLimitedRandomNumber(unit.seed, radius * 2 + 1) - radius
            if (dx * dx + dy * dy > radius * radius) continue
            if (this.isSubTileBlocked(cx + dx, cy + dy)) continue
            const debrisIdx = SEED_RollLimitedRandomNumber(unit.seed, 3) + 1
            const debris = this.spawnMissileByKey(
              `andyfallingdebris${debrisIdx}`,
              cx + dx,
              cy + dy,
              cx + dx,
              cy + dy,
              {
                classId: 311 + debrisIdx,
                ownerType: unit.ownerType,
                ownerId: unit.ownerId,
                maxTicks: 8,
              },
            )
            debris.vx = 0
            debris.vy = 0
            debris.traj3d = {
              z: zPx << TRAJ_FIXED_SHIFT,
              vz: vzPx << TRAJ_FIXED_SHIFT,
              az: 0,
              targetZ: 0,
              rising: false,
              stopped: false,
            }
            debris.altitude = zPx
            debris.alwaysExplode = true
            break
          }
        }
        if (prevAgeTicks > 200 && prevAgeTicks < 225) {
          spawnAndyDebris(6, 400, -50)
          spawnAndyDebris(6, 400, -50)
        } else if (prevAgeTicks % 4 === 0) {
          spawnAndyDebris(20, 200, -25)
        }
      }
    }
  } else if (cltRow?.pCltDoFunc === 27) {
    // 1.13c D2Client.dll MissCltDoFunc[27] (`0x6FB68130`, `andyfirewallmaker` #308 & `mephistofirewallmaker` #300):
    // Owner-gated (`0x6FB68172`); drops `CltSubMissile1` strictly on new sub-tile (`#10203`), and every
    // `max(1, CltParam1)` frames (`4`) rolls `RAND() & 3` to bend `(TargetX, TargetY)` by ±45° (`3*(dx∓dy)/4`).
    const fwOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (fwOwner) {
      const subId = cltRow.cltSubMissile[0]
      const subKey = subId > 0 ? missileKeyByIdStrict113c(subId) : undefined
      if (subKey && pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y)) {
        const fx = Math.floor(unit.x)
        const fy = Math.floor(unit.y)
        const fw = this.spawnMissileByKey(subKey, fx, fy, fx, fy, {
          classId: subId,
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
        })
        fw.vx = 0
        fw.vy = 0
      }
      const turnInterval = Math.max(1, cltRow.cltParam[0])
      if (prevAgeTicks % turnInterval === 0) {
        const dx = unit.cltCountdown ?? Math.round((unit.targetX ?? unit.x) - unit.x)
        const dy = unit.cltCountdownY ?? Math.round((unit.targetY ?? unit.y) - unit.y)
        const roll = SEED_RollLimitedRandomNumber(unit.seed, 4) & 3
        let ndx = dx
        let ndy = dy
        if (roll === 0) {
          ndx = Math.trunc((3 * (dx - dy)) / 4)
          ndy = Math.trunc((3 * (dx + dy)) / 4)
        } else if (roll === 2) {
          ndx = Math.trunc((3 * (dx + dy)) / 4)
          ndy = Math.trunc((3 * (dy - dx)) / 4)
        }
        reaimMissileVelocity113c(unit, Math.floor(unit.x) + ndx, Math.floor(unit.y) + ndy)
        unit.cltCountdown = ndx
        unit.cltCountdownY = ndy
      }
    }
  } else if (unit.missileKey === 'durieldeathcontrol') {
    const rem = (unit.maxTicks ?? 400) - prevAgeTicks
    // 1.13c CltDo 36 durieldeathcontrol (0x6FB641F0): at rem == 325 (0x6FB64207..0x6FB6421B),
    // shake 0 / 6000 / 0 ms with amp 20 (#1718).
    if (rem === 325) {
      this.startScreenShake(6000, 20, 0, 0)
    }
    // 1.13c phase cadence table at 0x6FB83610 (#1719):
    // Selects first row with rem > threshold, spawning explodingarrowexp (#42) when rem % a === 0
    // and durieldeathrock (#364) when rem % b === 0 at (x + RAND(40) - 20, y + RAND(40) - 20).
    const { a, b } = durielDeathPhase113c(rem)
    if (rem % a === 0) {
      const ex = d2Rand(mSeed, 40) - 20
      const ey = d2Rand(mSeed, 40) - 20
      const exp = this.spawnMissileByKey(
        'explodingarrowexp',
        unit.x + ex,
        unit.y + ey,
        unit.x + ex,
        unit.y + ey,
        {
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
          loopAnim: false,
          randomDirection: true,
        },
      )
      exp.vx = 0
      exp.vy = 0
    }
    if (rem % b === 0) {
      const rx = d2Rand(mSeed, 40) - 20
      const ry = d2Rand(mSeed, 40) - 20
      const rock = this.spawnMissileByKey(
        'durieldeathrock',
        unit.x + rx,
        unit.y + ry,
        unit.x + rx,
        unit.y + ry,
        {
          ownerType: unit.ownerType,
          ownerId: unit.ownerId,
          maxTicks: 15,
          altitude: 150,
          verticalDescentPerTick: 10,
          randomDirection: true,
        },
      )
      rock.vx = 0
      rock.vy = 0
      // 0x6FB64469..0x6FB6447F: #10558(rock, 15) & #10970(rock, 15) set missile lifetime (maxTicks=15, NOT AnimLen=5!),
      // #10154(rock, 0x80 -> animSpeed = 8). Expiry triggers `CltHit[41]` (`0x6FB6BEE0`) via `AlwaysExplode=1`.
      rock.animSpeed = 8
      rock.alwaysExplode = true
    }
  } else if (unit.missileKey === 'brdeathcontrol') {
    // 1.13c MissCltDoFunc[21] (0x6fb686f0): requires valid owner (`0x6fb6871e`); TargetX countdown (50 from 0x6fb02320);
    // on 0 spawns CltSubMissile1 `brdeathlightningbolt` from `(owner.x, owner.y)` toward `owner + (dx, dy)` within CltParam1,
    // storing `(dx, dy)` in `TargetX/TargetY` for `CltDo[22]` zigzag, next delay from 0x6fb60050.
    const brOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (
      brOwner &&
      stepCltCountdown(unit, BR_DEATH_CONTROL_INITIAL_COUNTDOWN, prevAgeTicks, brDeathControlDelay)
    ) {
      const { dx, dy } = brDeathBoltOffset(unit.seed, BR_DEATH_CONTROL_CLT_PARAM1)
      const ox = Math.floor(brOwner.x)
      const oy = Math.floor(brOwner.y)
      const bolt = this.spawnMissileByKey(
        BR_DEATH_CONTROL_CLT_SUBMISSILE1,
        ox,
        oy,
        ox + dx,
        oy + dy,
        {
          ownerType: brOwner.unitType,
          ownerId: brOwner.id,
        },
      )
      bolt.cltCountdown = dx
      bolt.cltCountdownY = dy
    }
  } else if (unit.missileKey === 'radamentdeath') {
    // 1.13c D2Client.dll MissCltDoFunc[32] (`0x6FB62340`, `radamentdeath` #347):
    // 6-row phase table at `0x6FB83688` indexed by remaining frames (`remBeforeStep`); requires resolved owner
    // (`0x6FB62404`); spawns `radamenthandofgod` (#348) at exact `(unit.x, unit.y)` with `TargetX = boltCount`, `TargetY = rem`.
    const radOwner =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const phase = radamentDeathPhase113c(remBeforeStep)
    if (radOwner && remBeforeStep % phase.interval === 0) {
      const rx = Math.floor(unit.x)
      const ry = Math.floor(unit.y)
      const hog = this.spawnMissileByKey('radamenthandofgod', rx, ry, rx, ry, {
        classId: 348,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        loopAnim: false,
      })
      hog.vx = 0
      hog.vy = 0
      hog.cltCountdown = phase.boltCount
      hog.cltCountdownY = remBeforeStep
    }
  } else if (unit.missileKey === 'queendeathcenter') {
    // 1.13c D2Client.dll MissCltDoFunc[35] (`0x6FB644A0`, `queendeathcenter` #353):
    // When `remBeforeStep % 4 === 0`, spawns `queendeathglob` (#354) with `flags=0x2521` (`lob + lobClampRange + randomDirection`)
    // toward `(x - RAND(12), y + RAND(13) - 6)`; landing splats are handled by `CltHit[39]` (`0x6FB604D0`).
    if (remBeforeStep % 4 === 0) {
      const qx = Math.floor(unit.x)
      const qy = Math.floor(unit.y)
      const dx = -SEED_RollLimitedRandomNumber(unit.seed, 12)
      const dy = SEED_RollLimitedRandomNumber(unit.seed, 13) - 6
      this.spawnMissileByKey('queendeathglob', qx, qy, qx + dx, qy + dy, {
        classId: 354,
        ownerType: unit.ownerType,
        ownerId: unit.ownerId,
        lob: true,
        lobClampRange: true,
        randomDirection: true,
      })
    }
  } else {
    return false
  }
  return true
}
