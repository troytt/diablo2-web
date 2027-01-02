/**
 * Second batch of `MissCltHitFunc` handlers invoked by `triggerMissileImpactImpl` (`src/client/world/sim/missile-hit-funcs-b.ts`).
 */

import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { CLTDO25_RING_X_113C, CLTDO25_RING_Y_113C } from '../../../common/skills/cltdo25-ring-113c.ts'
import type { MissileCltColsRow113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES } from '../../../common/skills/missiles-data.ts'
import { unitTypeFromId } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import { CLT_RING16_DX_113C, CLT_RING16_DY_113C, ringMissileSpeedSubTilesPerTick113c } from '../nec-poison-bone-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import {
  type CachedStepMissileRow,
  type FinalizeImpactFn,
  FISTOFTHEHEAVENSDELAY_113C,
  missileKeyByIdStrict113c,
} from './missile-helpers.ts'
import {
  collectAuraTargets0x6FB51860,
  scatterDiskSubMissiles0x6FB66D40,
  scatterFirePatchDisk0x6FB69740,
  spawnRing16PoisonClouds0x6FB66BC0,
} from './missile-patterns.ts'

/**
 * 1.13c D2Client.dll MISSMODE_CltHit14_GlacialSpike (0x6FB60870, Issue #1112):
 * Static direction-group table at 0x6FB78434 (stride 5 ints: count + 4 dirs) and
 * 8-direction sub-tile offset table at 0x6FB783F0.
 */
const CLTHIT14_DIR_GROUPS_113C: ReadonlyArray<ReadonlyArray<number>> = [
  [0, 1, 4, 5],
  [0, 2, 4, 6],
  [0, 3, 5],
]

// 1.13c D2Client.dll 0x6FB83D0C (offX) / 0x6FB83CEC (offY): 8 clockwise directions from South (CltHit[14] 0x6FB60870).
const CLTHIT14_OFFSET_DX_113C = [0, 1, 1, 1, 0, -1, -1, -1] as const

const CLTHIT14_OFFSET_DY_113C = [1, 1, 0, -1, -1, -1, 0, 1] as const

/** Dispatches the second batch of `MissCltHitFunc` handlers (14, 32, 19, 1, 12, 36, 2, 3, 28, 30, 25, 26). */
export function dispatchMissileHitFuncsB(
  this: ClientWorldInternal,
  missile: ClientUnit,
  hitX: number,
  hitY: number,
  isWallHit: boolean,
  hitUnit: ClientUnit | undefined,
  hitRow: CachedStepMissileRow,
  hitCltCols: MissileCltColsRow113c | undefined,
  pCltHitFunc: number,
  expKey: string,
  finalizeImpact: FinalizeImpactFn,
): boolean | undefined {
  if (
    pCltHitFunc === 14 ||
    missile.missileKey === 'glacialspike' ||
    missile.missileKey === 'monglacialspike' ||
    missile.missileKey === 'freezingarrow'
  ) {
    // 1.13c D2Client.dll MISSMODE_CltHit14_GlacialSpike (0x6FB60870, Issue #1112):
    // 1) Spawn CltHitSubMissile1 ('freezingarrowexp1' #88) at impact center (hitX, hitY)
    // 2) Roll groupIdx = SEED_RollLimitedRandomNumber(missile.seed, 3) and
    //    rotOffset = SEED_RollLimitedRandomNumber(missile.seed, 8)
    // 3) For each baseDir in CLTHIT14_DIR_GROUPS_113C[groupIdx] (4 directions for groups 0/1, 3 directions for group 2):
    //    dir = (baseDir + rotOffset) & 7, offset = (DX[dir], DY[dir]) from 0x6FB83D0C/0x6FB83CEC (CW from South),
    //    spawn CltHitSubMissile2 ('freezingarrowexp2' #97) AT exact (hitX, hitY) aimed toward (hitX + dx, hitY + dy).
    if (!expKey) {
      const sub1Key = hitRow?.cltHitSubMissile1 || 'freezingarrowexp1'
      const centerExp = this.spawnMissileByKey(sub1Key, hitX, hitY, hitX, hitY, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      centerExp.vx = 0
      centerExp.vy = 0
    }
    const sub2Key = hitRow?.cltHitSubMissile2 || 'freezingarrowexp2'
    const groupIdx = SEED_RollLimitedRandomNumber(missile.seed, 3)
    const rotOffset = SEED_RollLimitedRandomNumber(missile.seed, 8)
    const dirGroup = CLTHIT14_DIR_GROUPS_113C[groupIdx] ?? CLTHIT14_DIR_GROUPS_113C[0]!
    for (const baseDir of dirGroup) {
      const dir = (baseDir + rotOffset) & 7
      const dx = CLTHIT14_OFFSET_DX_113C[dir]!
      const dy = CLTHIT14_OFFSET_DY_113C[dir]!
      const ejecta = this.spawnMissileByKey(sub2Key, hitX, hitY, hitX + dx, hitY + dy, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      ejecta.vx = 0
      ejecta.vy = 0
    }
  } else if (pCltHitFunc === 32) {
    // 1.13c D2Client.dll MissCltHitFunc[32] (`0x6FB6C0B0`, `firehead` #277):
    // 1) Spawns stationary `CltHitSubMissile1` (`explodingarrowexp` #42).
    // 2) Calls `0x6FB6B210` -> `0x6FB66D40` for `CltHitSubMissile2` (`fireexplosion2` #265, r=cHitPar1=1, chance=cHitPar2=2, step=1).
    // 3) On unit hit (`!isWallHit && hitUnit`): attaches overlay `0x97` (`151 = 'steallife'`) to `hitUnit`,
    //    and if `owner && ProgOverlay > 0` (`168 = 'vampiresteal'`), attaches `ProgOverlay` to `owner` (caster)!
    const sub1Id = hitCltCols?.cltHitSubMissile[0] ?? 42
    const sub1Key = missileKeyByIdStrict113c(sub1Id)
    if (sub1Key) {
      const exp = this.spawnMissileByKey(sub1Key, hitX, hitY, hitX, hitY, {
        classId: sub1Id,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      exp.vx = 0
      exp.vy = 0
    }
    const sub2Id = hitCltCols?.cltHitSubMissile[1] ?? 265
    if (sub2Id >= 0) {
      scatterDiskSubMissiles0x6FB66D40(
        this,
        missile,
        hitX,
        hitY,
        hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 1,
        sub2Id,
        missile.sourceSkillId ?? 0,
        Math.max(1, missile.skillLevel ?? 1),
        hitCltCols?.cHitPar[1] ?? hitRow?.cHitPar2 ?? 2,
        1,
      )
    }
    if (!isWallHit && hitUnit) {
      this.attachUnitOverlay(hitUnit, 'steallife', false)
      const ownerUnit =
        missile.ownerType !== undefined && missile.ownerId !== undefined
          ? this.getUnit(missile.ownerType, missile.ownerId)
          : undefined
      if (ownerUnit && hitRow?.progOverlay) {
        this.attachUnitOverlay(ownerUnit, hitRow.progOverlay, false)
      }
    }
    return finalizeImpact()
  } else if (
    pCltHitFunc === 19 ||
    missile.missileKey === 'blizzard1' ||
    missile.missileKey === 'blizzard2' ||
    missile.missileKey === 'blizzard3' ||
    missile.missileKey === 'blizzard4' ||
    missile.missileKey === 'monbliz1' ||
    missile.missileKey === 'monbliz2' ||
    missile.missileKey === 'monbliz3' ||
    missile.missileKey === 'monbliz4'
  ) {
    // 1.13c D2Client.dll MISSMODE_CltHit19_Blizzard (0x6FB61080, Issue #1113 & #1171):
    // Serves blizzard1..4 (#159..#162 -> blizzardexplode1..3 #163..#165),
    // monbliz1..4 (#107..#110 -> monblizexplode1..3 #111..#113), and
    // andyfallingdebris1..3 (#312..#314 -> andydebrisexplosion1..5 #315..#319).
    // Uniformly rolls SEED_RollLimitedRandomNumber(missile.seed, sub2Id - sub1Id + 1) in [sub1Id..sub2Id].
    if (!expKey) {
      const rawSub1 = hitCltCols?.cltHitSubMissile[0]
      const rawSub2 = hitCltCols?.cltHitSubMissile[1]
      const minId =
        rawSub1 !== undefined
          ? rawSub1
          : (CANONICAL_113C_MISSILES[hitRow?.cltHitSubMissile1 || '']?.id ?? -1)
      if (minId >= 0) {
        const maxCandidate =
          rawSub2 !== undefined && rawSub2 >= 0
            ? rawSub2
            : (CANONICAL_113C_MISSILES[hitRow?.cltHitSubMissile2 || '']?.id ?? minId)
        const maxId = Math.max(minId, maxCandidate)
        const chosenId =
          maxId > minId
            ? minId + SEED_RollLimitedRandomNumber(missile.seed, maxId - minId + 1)
            : minId
        const subExpKey = missileKeyByIdStrict113c(chosenId)
        if (subExpKey) {
          const exp = this.spawnMissileByKey(subExpKey, hitX, hitY, hitX, hitY, {
            classId: chosenId,
            ownerType: missile.ownerType,
            ownerId: missile.ownerId,
            sourceSkillId: missile.sourceSkillId,
            skillLevel: missile.skillLevel,
            loopAnim: false,
          })
          exp.vx = 0
          exp.vy = 0
        }
      }
    }
  } else if (pCltHitFunc === 1) {
    // 1.13c D2Client.dll MissCltHitFunc[1] (`0x6FB6C1A0` -> `0x6FB6B210` -> `0x6FB66D40`):
    // `fireball` #62, `explodingarrow` #41, `vampirefireball` #129:
    // Checks `CltHitSubMissile1 >= 0`, pushes hardcoded `0x109` (`265` = `fireexplosion2`, RandStart=5),
    // `radius = cHitPar1` (3), `chance = cHitPar2` (1), `step = 1` into `0x6FB66D40`.
    if ((hitCltCols?.cltHitSubMissile[0] ?? 265) >= 0) {
      scatterDiskSubMissiles0x6FB66D40(
        this,
        missile,
        hitX,
        hitY,
        hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 3,
        265,
        missile.sourceSkillId ?? 0,
        Math.max(1, missile.skillLevel ?? 1),
        hitCltCols?.cHitPar[1] ?? hitRow?.cHitPar2 ?? 1,
        1,
      )
    }
  } else if (pCltHitFunc === 12) {
    // 1.13c D2Client.dll MissCltHitFunc[12] (`0x6FB6B070` -> `0x6FB69740`, `immolationarrow` #85):
    // Zero extra `explodingarrowexp` spawn (Skills.txt #27 cltmissileb and Missiles.txt #85 ExplosionMissile are empty).
    // Collects valid `CltHitSubMissile1..3` (`firewall` #69, `firesmall` #104, `firemedium` #105),
    // `radius = cHitPar1 > 0 ? cHitPar1 : 3` (Skills.txt #27 calc1 = par1 = 3),
    // `duration = sHitCalc1 (100)` else `Range + (slvl - 1) * LevRange`, `chance = cHitPar2 (100)`,
    // and delegates to `scatterFirePatchDisk0x6FB69740` (duration jitter, ray mask 4, town exclusion, exact RNG order).
    const subIds: number[] = []
    if (hitCltCols) {
      for (let i = 0; i < 3; i++) {
        const sid = hitCltCols.cltHitSubMissile[i]
        if (sid !== undefined && sid >= 0) subIds.push(sid)
        else break
      }
    }
    if (subIds.length === 0) subIds.push(69, 104, 105)
    const slvl = Math.max(1, missile.skillLevel ?? 1)
    const cPar1 = hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 0
    const radius = cPar1 > 0 ? cPar1 : 3
    let duration = Number(hitRow?.cHitCalc1) || 0
    if (duration <= 0) {
      duration =
        missile.missileKey === 'immolationarrow'
          ? 100
          : (hitRow?.range ?? 40) + (slvl - 1) * (hitRow?.levRange ?? 0)
    }
    const chance = hitCltCols?.cHitPar[1] ?? hitRow?.cHitPar2 ?? 100
    scatterFirePatchDisk0x6FB69740(this, missile, hitX, hitY, subIds, radius, duration, chance)
  } else if (pCltHitFunc === 36) {
    // 1.13c D2Client.dll MissCltHitFunc[36] (`0x6FB6ABF0` -> `0x6FB69740`, `hellmeteordown` #336):
    // Returns 0 (false) on unit hit (`0x6FB6ABF0`); checks 3x3 walk-collision gate (`#10573`, size 3, mask 1);
    // reads `radius = Param1` (`+0x38` = `0` for #336, NOT `cHitPar1`!), `duration = 25`, `chance = 75`,
    // and hardcoded table `{69, 104, 105}` (`0x6FB8D848`).
    if (!isWallHit && hitUnit) return false
    const mx = Math.floor(hitX)
    const my = Math.floor(hitY)
    let blocked3x3 = false
    for (let oy = -1; oy <= 1 && !blocked3x3; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (this.isSubTileBlocked(mx + ox, my + oy)) {
          blocked3x3 = true
          break
        }
      }
    }
    if (!blocked3x3) {
      const radius = hitRow?.param1 ?? 0
      scatterFirePatchDisk0x6FB69740(this, missile, hitX, hitY, [69, 104, 105], radius, 25, 75)
    }
    return finalizeImpact()
  } else if (pCltHitFunc === 2) {
    // 1.13c D2Client.dll MissCltHitFunc[2] (`0x6FB6B1B0` -> `0x6FB66BC0`):
    // Serves all 6 rows: `plaguejavelin` #43, `rancidgasepotion` #47, `chokinggaspoition` #48,
    // `stranglinggaspotion` #49, `catapult plague ball` #419, and `plaguejavelin2` #436.
    // Passes `sub = CltHitSubMissile1`, `loops = cHitPar3` (SubLoop +27f extension),
    // `fastStep = cHitPar1`, `slowStep = cHitPar2`.
    const subId = hitCltCols?.cltHitSubMissile[0] ?? -1
    if (subId >= 0) {
      spawnRing16PoisonClouds0x6FB66BC0(
        this,
        missile,
        hitX,
        hitY,
        subId,
        hitCltCols?.cHitPar[2] ?? hitRow?.cHitPar3 ?? 0,
        hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 0,
        hitCltCols?.cHitPar[1] ?? hitRow?.cHitPar2 ?? 2,
      )
    }
  } else if (
    pCltHitFunc === 3 ||
    missile.missileKey === 'oilpotion' ||
    missile.missileKey === 'explosivepotion' ||
    missile.missileKey === 'fulminatingpotion' ||
    missile.missileKey === 'pantherpotorange'
  ) {
    // 1.13c D2Client.dll MISSMODE_CltHit03_FirePotion (0x6FB61100, Issue #1276):
    // Returns 1 early if CltHitSubMissile1 < 0; spawns CltHitSubMissile1 at (0,0);
    // then if CltHitSubMissile2 >= 0, rolls sub2 + RAND(sub3 - sub2 + 1) ONLY when sub3 > sub2,
    // spawns debris with Missiles.txt Range (empty/0 -> 1 tick), and sets UNITFLAG_DEAD (0x10000) for ground layer.
    const sub1Id =
      hitCltCols !== undefined
        ? hitCltCols.cltHitSubMissile[0]
        : (CANONICAL_113C_MISSILES[hitRow?.cltHitSubMissile1 || '']?.id ?? -1)
    if (sub1Id < 0) {
      return finalizeImpact()
    }
    const sub1Key = missileKeyByIdStrict113c(sub1Id) ?? hitRow?.cltHitSubMissile1
    if (!expKey && sub1Key) {
      const exp = this.spawnMissileByKey(sub1Key, hitX, hitY, hitX, hitY, {
        classId: sub1Id,
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
        loopAnim: false,
      })
      exp.vx = 0
      exp.vy = 0
    }
    const sub2Id =
      hitCltCols !== undefined
        ? hitCltCols.cltHitSubMissile[1]
        : (CANONICAL_113C_MISSILES[hitRow?.cltHitSubMissile2 || '']?.id ?? -1)
    if (sub2Id >= 0) {
      const sub3Id =
        hitCltCols !== undefined
          ? hitCltCols.cltHitSubMissile[2]
          : (CANONICAL_113C_MISSILES[hitRow?.cltHitSubMissile3 || '']?.id ?? -1)
      const chosenId =
        sub3Id > sub2Id
          ? sub2Id + SEED_RollLimitedRandomNumber(missile.seed, sub3Id - sub2Id + 1)
          : sub2Id
      const debrisKey = missileKeyByIdStrict113c(chosenId) ?? hitRow?.cltHitSubMissile2
      if (debrisKey) {
        const debris = this.spawnMissileByKey(debrisKey, hitX, hitY, hitX, hitY, {
          classId: chosenId,
          ownerType: missile.ownerType,
          ownerId: missile.ownerId,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: missile.skillLevel,
          loopAnim: false,
        })
        debris.vx = 0
        debris.vy = 0
        debris.flags = ((debris.flags ?? 0) | 0x10000) >>> 0
      }
    }
  } else if (pCltHitFunc === 28 || missile.missileKey === 'pantherpotgreen') {
    // 1.13c D2Client.dll MISSMODE_CltHit28_PantherPotGreen (0x6FB6ACB0 -> 0x6FB66290, Issue #1276):
    // Requires valid owner (`0x6FB6ACEE..0x6FB6ACF7`); centers on integer hitUnit coords when hitUnit != null
    // (`0x6FB6ACF9`); spawns 8-dir ring of CltHitSubMissile1 ('rancidgascloud' #222) at slowSpeed = Param1 << 7
    // with flags = 0x1F (SubLoop extension `nLoops = slvl - 1` -> `60 + 9*(slvl - 1)`).
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    if (!ownerUnit) {
      return finalizeImpact()
    }
    const subKey = hitRow?.cltHitSubMissile1 ?? 'rancidgascloud'
    const subRow = CANONICAL_113C_MISSILES[subKey]
    const slvl = Math.max(1, missile.skillLevel ?? 1)
    const subLoopCount = Math.max(0, slvl - 1)
    const cx = Math.floor(!isWallHit && hitUnit ? hitUnit.x : hitX)
    const cy = Math.floor(!isWallHit && hitUnit ? hitUnit.y : hitY)
    const step = Math.max(1, hitRow?.cHitPar1 ?? 1) * 2
    const slowSpeed = ringMissileSpeedSubTilesPerTick113c(subRow?.param1 ?? 2)
    for (let i = 0; i < 16; i += step) {
      const dx = CLT_RING16_DX_113C[i]!
      const dy = CLT_RING16_DY_113C[i]!
      const cloud = this.spawnMissileByKey(subKey, cx, cy, cx + dx, cy + dy, {
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: slvl,
        ...(subLoopCount > 0 ? { subLoopCount } : {}),
        pierce: true,
      })
      const len = Math.hypot(dx, dy) || 1
      cloud.vx = (dx / len) * slowSpeed
      cloud.vy = (dy / len) * slowSpeed
    }
  } else if (pCltHitFunc === 30 || missile.missileKey === 'frozenorb') {
    // 1.13c D2Client.dll MISSMODE_CltHit30_FrozenOrb (0x6FB66010):
    // Spawns 64 / max(1, cHitPar1) = 16 CltHitSubMissile1 ('frozenorbnova' #262, pCltDoFunc=20)
    // radially using the 64-entry circle table (CLTDO25_RING_X_113C / CLTDO25_RING_Y_113C),
    // seeding TargetX = dx and TargetY = dy for CltDo[20] (0x6FB629B0).
    const subKey = hitRow?.cltHitSubMissile1 ?? 'frozenorbnova'
    const step = Math.max(1, hitRow?.cHitPar1 ?? 4)
    for (let idx = 0; idx < 64; idx += step) {
      const dx = CLTDO25_RING_X_113C[idx]!
      const dy = CLTDO25_RING_Y_113C[idx]!
      const bolt = this.spawnMissileByKey(subKey, hitX, hitY, hitX + dx, hitY + dy, {
        ownerType: missile.ownerType,
        ownerId: missile.ownerId,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: missile.skillLevel,
      })
      bolt.cltCountdown = dx
      bolt.cltCountdownY = dy
    }
  } else if (pCltHitFunc === 25) {
    // 1.13c D2Client.dll MissCltHitFunc[25] (`0x6FB6AEF0` -> `0x6FB51860`, `lightningfury` #206, Skills.txt #35):
    // Fires on BOTH unit hits AND wall hits (never inspects `hitUnit`!), owner-gated (`0x6FB6AF8F`);
    // `radius = cHitPar1 > 0 ? cHitPar1 : 15`, `maxBolts = cHitPar2 > 0 ? cHitPar2 : 1 + slvl`,
    // `auraFilter = 0xA583` (Skills.txt #35, default `0xA783` if 0); targets living hostiles (monsters, hostile PvP players,
    // and players/merc/pets/allied combat monsters when monster-owned) without excluding `hitUnit`.
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    const subId = hitCltCols?.cltHitSubMissile[0] ?? 231
    const subKey = missileKeyByIdStrict113c(subId) ?? 'furylightning'
    if (ownerUnit && subKey) {
      const slvl = Math.max(1, missile.skillLevel ?? 1)
      const cPar1 = hitCltCols?.cHitPar[0] ?? hitRow?.cHitPar1 ?? 0
      const cPar2 = hitCltCols?.cHitPar[1] ?? hitRow?.cHitPar2 ?? 0
      const searchRadius = cPar1 > 0 ? cPar1 : 15
      const maxBolts = cPar2 > 0 ? cPar2 : 1 + slvl
      const targets = collectAuraTargets0x6FB51860(
        this,
        ownerUnit,
        hitX,
        hitY,
        searchRadius,
        0xa583,
        true,
      ).slice(0, Math.max(0, maxBolts))
      const mx = Math.floor(hitX)
      const my = Math.floor(hitY)
      for (const tgt of targets) {
        const bolt = this.spawnMissileByKey(subKey, mx, my, Math.floor(tgt.x), Math.floor(tgt.y), {
          classId: subId,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: missile.sourceSkillId ?? 35,
          skillLevel: slvl,
          pierce: true,
        })
        if (hitUnit) {
          bolt.hitUnitIds = new Set([hitUnit.id])
          bolt.lastCollideUnitKey = hitUnit.key
          bolt.lastCollideUnitId = hitUnit.id
        }
      }
    }
  } else if (pCltHitFunc === 26) {
    // 1.13c D2Client.dll MissCltHitFunc[26] (`0x6FB6AD40` -> `0x6FB51860`, `fistoftheheavensdelay` #233, Skills.txt #121):
    // - Owner-gated (`0x6FB6AD94`: returns 1 with 0 bolts if owner missing).
    // - Primary target lookup (`0x6FB6ADEC..0x6FB6AE1B`): reads `TargetX` (unitType) & `TargetY` (unitId);
    //   returns 0 (false: no bolts, no hit sound/explosion) if primary target unit is absent!
    // - Replaces non-zero Skills.txt #121 `aurafilter` (`0xA587`) with `0xA683` (`0x6FB6AE86`: living hostile monsters &
    //   hostile PvP players with clear LOS mask 4, source not in town), keeping clean `6 + (slvl - 1)` cap.
    const ownerUnit =
      missile.ownerType !== undefined && missile.ownerId !== undefined
        ? this.getUnit(missile.ownerType, missile.ownerId)
        : undefined
    const subId = hitCltCols?.cltHitSubMissile[0] ?? 234
    const subKey = missileKeyByIdStrict113c(subId) ?? FISTOFTHEHEAVENSDELAY_113C.cltHitSubMissile1
    if (!ownerUnit || !subKey) {
      return finalizeImpact()
    }
    const primaryType =
      missile.cltCountdown !== undefined ? unitTypeFromId(missile.cltCountdown) : undefined
    const primaryTarget =
      primaryType !== undefined && missile.cltCountdownY !== undefined
        ? this.getUnit(primaryType, missile.cltCountdownY)
        : undefined
    if (!primaryTarget) {
      return false
    }
    const slvl = Math.max(1, missile.skillLevel ?? 1)
    const cPar1 = hitCltCols?.cHitPar[0] ?? FISTOFTHEHEAVENSDELAY_113C.cHitPar1
    const cPar2 = hitCltCols?.cHitPar[1] ?? FISTOFTHEHEAVENSDELAY_113C.cHitPar2
    const radius = cPar1 > 0 ? cPar1 : FISTOFTHEHEAVENSDELAY_113C.auraRange
    const maxBolts =
      cPar2 > 0
        ? cPar2
        : FISTOFTHEHEAVENSDELAY_113C.boltBase +
          (slvl - 1) * FISTOFTHEHEAVENSDELAY_113C.boltPerLevel
    const targets = collectAuraTargets0x6FB51860(
      this,
      ownerUnit,
      hitX,
      hitY,
      radius,
      0xa683,
      false,
    )
      .filter((tgt) => !(tgt.unitType === primaryTarget.unitType && tgt.id === primaryTarget.id))
      .slice(0, Math.max(0, maxBolts))
    const mx = Math.floor(hitX)
    const my = Math.floor(hitY)
    for (const tgt of targets) {
      this.spawnMissileByKey(subKey, mx, my, Math.floor(tgt.x), Math.floor(tgt.y), {
        classId: subId,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: missile.sourceSkillId ?? FISTOFTHEHEAVENSDELAY_113C.skillId,
        skillLevel: slvl,
      })
    }
    return finalizeImpact()
  }
  return undefined
}
