/**
 * Missile spawn patterns, ring/disk/lob/blizzard/firewall helpers, and aura/homing targeting (`src/client/world/sim/missile-patterns.ts`).
 */

import { METEOR_FIRE_SUBTILE_OFFSETS } from '../../../common/data/meteor-table.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { AURA_FILTER, AURA_FILTER_DEFAULT, isWithinAuraRange } from '../../../common/skills/aura-filter.ts'
import {
  missileCltCols113c,
  missileCltColsByName113c,
  type MissileCltColsRow113c,
} from '../../../common/skills/missile-clt-cols-113c.ts'
import { forEachMissileSubtileRayPoint113c } from '../../../common/skills/missile-size-footprint-113c.ts'
import { CANONICAL_113C_MISSILES } from '../../../common/skills/missiles-data.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import { getMonsterSizeXByHcIdx } from '../../../common/units/monster-mapping.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monsters-data.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import type { ClientUnit } from '../client-unit.ts'
import { CLT_RING16_DX_113C, CLT_RING16_DY_113C, unitDistance113c } from '../nec-poison-bone-113c.ts'
import { TRAJ_FIXED_SHIFT } from '../quest-fx-horadric-113c.ts'
import {
  WORLDSTONE_DEBRIS_RANGE,
  WORLDSTONE_DEBRIS_VZ,
  WORLDSTONE_DEBRIS_Z,
  worldstoneDebrisMissile,
} from '../quest-fx-worldstone-113c.ts'
import { matchesUnitFilter0x6FB51620, searchNextTargetByGuid0x6FB51860 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import { missileKeyByIdStrict113c } from './missile-helpers.ts'

/**
 * 1.13c `MonStats.txt` `noAura` (`D2MonStatsTxt+0x0c` bit `0x1b` / 27, verified in `D2Common 0x6FDAB27E`):
 * `boneprison1..4` (#340..#343) and `bonewall` (#344), skipped by `0x6FB51860` (`0x6FB519E9..0x6FB51A05`)
 * when `bExcludeNoAura` (arg 8) is true (e.g. `CltHit[25]` Lightning Fury).
 */
const MONSTATS_NO_AURA_HCIDX_113C: ReadonlySet<number> = new Set(
  MONSTATS_113C_ROWS.filter((r) => r.noAura).map((r) => r.hcIdx),
)

/**
 * 1.13c `D2Client.dll 0x6FB63B40` (shared by `CltDo[66]` `worldstone shake` #639 and `CltDo[64]` `baalfx control` #625):
 * Tests a width-3 walk-block footprint (`D2Common.#10573(room, x, y, 3, 1)` -> 3x3 cells `ox,oy in [-1..1]`);
 * if clear, creates `635 + RAND(3)` (`baalfx tyreal debris 1..3`) with `flags = 0x2001` (`randomDirection: true`),
 * `z = 0x7d000` (250px), `vz = -0x5000` (-10px/tick), `maxTicks = 25` (without overriding `AnimLen`), `animSpeed = 8`.
 */
export function spawnWorldstoneDebris0x6FB63B40(
  world: ClientWorldInternal,
  controller: ClientUnit,
  x: number,
  y: number,
): ClientUnit | undefined {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (world.isSubTileBlocked(ix + ox, iy + oy)) return undefined
    }
  }
  const debrisId = worldstoneDebrisMissile(controller.seed)
  const debrisKey = missileKeyByIdStrict113c(debrisId)
  if (!debrisKey) return undefined
  const debris = world.spawnMissileByKey(debrisKey, ix, iy, ix, iy, {
    classId: debrisId,
    ownerType: controller.ownerType,
    ownerId: controller.ownerId,
    maxTicks: WORLDSTONE_DEBRIS_RANGE,
    randomDirection: true,
  })
  debris.vx = 0
  debris.vy = 0
  debris.traj3d = {
    z: WORLDSTONE_DEBRIS_Z,
    vz: WORLDSTONE_DEBRIS_VZ,
    az: 0,
    targetZ: 0,
    rising: false,
    stopped: false,
  }
  debris.altitude = WORLDSTONE_DEBRIS_Z >> TRAJ_FIXED_SHIFT
  debris.animSpeed = 8
  return debris
}

/**
 * 1.13c `D2Client.dll` `0x6FB69A80` (`MISSILES_CreateLobbedMissile`, shared by `0x6FB527B0`, `CltDo[50]` volcano,
 * `CltHit[41]` durieldeathrock, `CltHit[47]` catapult spike ball, thrown potions, baal spawn monsters):
 * Resolves owner from `parent`, guards non-zero target `(tx, ty)`, defaults `lobHeight` to `0x1e` (30 px),
 * offsets start by `(offX, offY)`, and spawns with flags `0x521` (`lob: true, lobClampRange: true`).
 */
export function spawnLobbedMissile0x6FB69A80(
  world: ClientWorldInternal,
  parent: ClientUnit,
  missileKeyOrId: string | number,
  offX: number,
  offY: number,
  targetX: number,
  targetY: number,
  skillId = 0,
  skillLevel = 0,
  lobHeight = 0x1e,
): ClientUnit | undefined {
  const isOwnerUnit = parent.unitType === 'player' || parent.unitType === 'monster'
  const ownerUnit = isOwnerUnit
    ? parent
    : parent.ownerType !== undefined && parent.ownerId !== undefined
      ? world.getUnit(parent.ownerType, parent.ownerId)
      : undefined
  if (!ownerUnit) return undefined
  const tx = Math.trunc(targetX)
  const ty = Math.trunc(targetY)
  if (tx === 0 && ty === 0) return undefined
  const key = typeof missileKeyOrId === 'number' ? missileKeyByIdStrict113c(missileKeyOrId) : missileKeyOrId
  if (!key) return undefined
  const classId = typeof missileKeyOrId === 'number' ? missileKeyOrId : undefined
  const sx = Math.floor(parent.x) + Math.trunc(offX)
  const sy = Math.floor(parent.y) + Math.trunc(offY)
  const height = lobHeight > 0 ? lobHeight : 0x1e
  return world.spawnMissileByKey(key, sx, sy, tx, ty, {
    ...(classId !== undefined ? { classId } : {}),
    ownerType: ownerUnit.unitType,
    ownerId: ownerUnit.id,
    sourceSkillId: skillId > 0 ? skillId : parent.sourceSkillId,
    skillLevel: skillLevel > 0 ? skillLevel : parent.skillLevel,
    lob: true,
    lobClampRange: true,
    lobHeight: height,
  })
}

/**
 * 1.13c `D2Client.dll` `0x6FB527B0` (shared scatter-lob helper called by `CltHit[41]` `durieldeathrock`
 * and `CltHit[47]` `catapult spike ball`):
 * Seeds `parent.seed` from `Math.floor(parent.x)` (`D2Common.#10614`), loops `count` times rolling
 * `(tx, ty) = (px + RAND(2*r) - r, py + RAND(2*r) - r)`, skips targets with squared distance
 * `dx*dx + dy*dy < 4` (`0x6FB52906 -> D2Common.#10769` `0x6FD84580`),
 * and spawns each accepted target via {@link spawnLobbedMissile0x6FB69A80}.
 */
export function scatterLobMissiles0x6FB527B0(
  world: ClientWorldInternal,
  parent: ClientUnit,
  missileKeyOrId: string | number,
  count: number,
  radius: number,
  skillId = 0,
  skillLevel = 0,
): ClientUnit[] {
  const px = Math.floor(parent.x)
  const py = Math.floor(parent.y)
  SEED_InitLowSeed(parent.seed, px)
  const spawned: ClientUnit[] = []
  const span = Math.trunc(radius) * 2
  for (let i = 0; i < count; i++) {
    const rx = span > 0 ? SEED_RollLimitedRandomNumber(parent.seed, span) : 0
    const ry = span > 0 ? SEED_RollLimitedRandomNumber(parent.seed, span) : 0
    const tx = px + rx - Math.trunc(radius)
    const ty = py + ry - Math.trunc(radius)
    const dx = tx - px
    const dy = ty - py
    if (dx * dx + dy * dy < 4) continue
    const child = spawnLobbedMissile0x6FB69A80(
      world,
      parent,
      missileKeyOrId,
      0,
      0,
      tx,
      ty,
      skillId,
      skillLevel,
      0,
    )
    if (child) spawned.push(child)
  }
  return spawned
}

/**
 * 1.13c `D2Client.dll` `0x6FB65B70` (shared by `CltHit[52]` `moltenboulder` and `CltHit[50]` `catapult meteor ball`):
 * Owner-gated (`0x6FB65B85`):
 * 1) If `rockSubId >= 0 && count > 0`: loops `count` times rolling `(tx, ty)` in `[-2*count, +2*count]` around `(mx, my)`,
 *    skipping targets with `D2Common.#10080` (`0x6FDCF5E0`) octile distance `max + (min >> 1) <= 3`, and spawns hardcoded `moltenboulder-flyingrocks` (#456, `0x6FB65C4E`)
 *    with `flags=0x524` (`velocity = velOverride`, `lob: true`, `lobClampRange: true`, `lobHeight: 0`).
 * 2) If `fireSubId >= 0`: spawns 18 stationary `fireSubId` patches at the 18-point table (`0x6FB83770`/`0x6FB83728`, identical
 *    to `METEOR_FIRE_SUBTILE_OFFSETS`), inheriting `skillLevel` with default `Range + slvl * LevRange` lifetime (no override).
 */
export function burstMoltenBoulderOrCatapultMeteor0x6FB65B70(
  world: ClientWorldInternal,
  missile: ClientUnit,
  count: number,
  velOverride: number,
  rockSubId: number,
  fireSubId: number,
): void {
  const ownerUnit =
    missile.ownerType !== undefined && missile.ownerId !== undefined
      ? world.getUnit(missile.ownerType, missile.ownerId)
      : undefined
  if (!ownerUnit) return
  const mx = Math.floor(missile.x)
  const my = Math.floor(missile.y)
  const slvl = Math.max(1, missile.skillLevel ?? 1)
  if (rockSubId >= 0 && count > 0) {
    const half = count * 2
    const span = half * 2 + 1
    const effVel = velOverride > 0 ? velOverride : 15
    for (let i = 0; i < count; i++) {
      const tx = mx + SEED_RollLimitedRandomNumber(missile.seed, span) - half
      const ty = my + SEED_RollLimitedRandomNumber(missile.seed, span) - half
      const adx = Math.abs(tx - mx)
      const ady = Math.abs(ty - my)
      const octDist = adx > ady ? ((adx * 2 + ady) >> 1) : ((ady * 2 + adx) >> 1)
      if (octDist <= 3) continue
      world.spawnMissileByKey('moltenboulder-flyingrocks', mx, my, tx, ty, {
        classId: 456,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: missile.sourceSkillId,
        skillLevel: slvl,
        velocity: effVel,
        lob: true,
        lobClampRange: true,
        lobHeight: 0,
      })
    }
  }
  if (fireSubId >= 0) {
    const fireKey = missileKeyByIdStrict113c(fireSubId)
    if (fireKey) {
      for (const off of METEOR_FIRE_SUBTILE_OFFSETS) {
        const fx = mx + off.x
        const fy = my + off.y
        const fire = world.spawnMissileByKey(fireKey, fx, fy, fx, fy, {
          classId: fireSubId,
          ownerType: ownerUnit.unitType,
          ownerId: ownerUnit.id,
          sourceSkillId: missile.sourceSkillId,
          skillLevel: slvl,
        })
        fire.vx = 0
        fire.vy = 0
      }
    }
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB68DF0` + `0x6FB62E00` (shared by `CltDo[13]` `blizzardcenter` and `CltDo[10]` `monblizcenter`):
 * Gates on `freq > 0 && elapsed % freq === 0` and resolved owner; seeds `unit.seed` with `(elapsed + cx) >>> 0`;
 * rolls `(dx, dy) = (r1 - RAND(2*r1), r1 - RAND(2*r1))` where `r1 = max(0, radius - 1)`; checks missile collision
 * mask `0x4` (`isSubTileMissileBlocked(..., 3)`); spawns stationary `shardId` (`flags=0x2003`, `randomDirection: true`);
 * then applies `0x6FB62E00`: `fallRate = max(1, CltParam2)`, `startZ = max(fallRate, CltParam1)`, `fallTicks = trunc(startZ / fallRate)`,
 * setting 3D vertical descent `z = startZ << 11`, `vz = -fallRate << 11`, `maxTicks = fallTicks`, `alwaysExplode = true`.
 */
export function spawnBlizzardShard0x6FB68DF0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  freq: number,
  radius: number,
  shardId: number,
  elapsed: number,
): ClientUnit | undefined {
  if (freq <= 0 || elapsed % freq !== 0) return undefined
  const ownerUnit =
    unit.ownerType !== undefined && unit.ownerId !== undefined
      ? world.getUnit(unit.ownerType, unit.ownerId)
      : undefined
  if (!ownerUnit) return undefined
  const cx = Math.floor(unit.x)
  const cy = Math.floor(unit.y)
  SEED_InitLowSeed(unit.seed, (elapsed + cx) >>> 0)
  const r1 = Math.max(0, Math.trunc(radius) - 1)
  const span = r1 * 2
  const dx = span > 0 ? r1 - SEED_RollLimitedRandomNumber(unit.seed, span) : 0
  const dy = span > 0 ? r1 - SEED_RollLimitedRandomNumber(unit.seed, span) : 0
  const sx = cx + dx
  const sy = cy + dy
  if (world.isSubTileMissileBlocked(sx, sy, 3)) return undefined
  const shardKey = missileKeyByIdStrict113c(shardId)
  if (!shardKey) return undefined
  const shard = world.spawnMissileByKey(shardKey, sx, sy, sx, sy, {
    classId: shardId,
    ownerType: ownerUnit.unitType,
    ownerId: ownerUnit.id,
    sourceSkillId: unit.sourceSkillId,
    skillLevel: Math.max(1, unit.skillLevel ?? 1),
    randomDirection: true,
  })
  shard.vx = 0
  shard.vy = 0
  const shardCols = missileCltCols113c(shardId)
  const fallRate = Math.max(1, shardCols.cltParam[1] || 5)
  const startZ = Math.max(fallRate, shardCols.cltParam[0] || 120)
  const fallTicks = Math.max(1, Math.trunc(startZ / fallRate))
  shard.maxTicks = fallTicks
  shard.traj3d = {
    x: 0,
    y: 0,
    z: startZ << TRAJ_FIXED_SHIFT,
    vx: 0,
    vy: 0,
    vz: -(fallRate << TRAJ_FIXED_SHIFT),
    az: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    rising: false,
    stopped: false,
  }
  shard.altitude = startZ
  shard.alwaysExplode = true
  return shard
}

/**
 * 1.13c `D2Client.dll` `0x6FB525C0` (shared nova-ring spawner used by `CltHit[46]` `catapultchargedball`
 * and `CltHit[51]` `lightingtrailingjavalin`/`advlighttrailingjav`):
 * Exact `.rdata` offset tables at `0x6FB84218`, `0x6FB841F8`, `0x6FB84254`, `0x6FB84238`, `0x6FB84280`, `0x6FB84270`.
 * Note the `je` loop condition (`0x6FB52613`): exits ONLY when `rem === 0` (not `<= 0`), yielding exact 1.13c counts
 * (`n=4 -> 12`, `n=6 -> 14`, `n=8 -> 16`, `n=10 -> 10`, `n=18 -> 24`).
 */
const NOVARING_AXIS_X_0x6FB84218 = [20, -20, 0, 0, 14, -14, -14, 14] as const

const NOVARING_AXIS_Y_0x6FB841F8 = [0, 0, 20, -20, 14, 14, -14, -14] as const

const NOVARING_OCT_X_0x6FB84254 = [18, 20, 17, 20, 15, 19, 18] as const

const NOVARING_OCT_Y_0x6FB84238 = [8, 2, 11, 4, 13, 6, 9] as const

const NOVARING_SIGN_X_0x6FB84280 = [-1, 1, 1, -1] as const

const NOVARING_SIGN_Y_0x6FB84270 = [-1, -1, 1, 1] as const

export function collectNovaRingOffsets0x6FB525C0(
  nCount: number,
): ReadonlyArray<{ readonly dx: number; readonly dy: number }> {
  const count = Math.trunc(nCount)
  if (count <= 0) return []
  const out: Array<{ readonly dx: number; readonly dy: number }> = []
  let rem = count - 1
  out.push({ dx: 14, dy: -14 })
  for (let idx = 0; idx < 7 && rem !== 0; idx++) {
    const ox = NOVARING_OCT_X_0x6FB84254[idx]!
    const oy = NOVARING_OCT_Y_0x6FB84238[idx]!
    for (let q = 0; q < 4 && rem > 0; q++) {
      const sx = NOVARING_SIGN_X_0x6FB84280[q]!
      const sy = NOVARING_SIGN_Y_0x6FB84270[q]!
      out.push({ dx: sx * ox, dy: sy * oy })
      out.push({ dx: sx * oy, dy: sy * ox })
      rem -= 2
    }
    out.push({ dx: NOVARING_AXIS_X_0x6FB84218[idx]!, dy: NOVARING_AXIS_Y_0x6FB841F8[idx]! })
    rem -= 1
  }
  return out
}

/**
 * 1.13c `D2Client.dll` `0x6FB66BC0` (shared dual concentric 16-point ring spawner for `CltHit[2]` and `CltHit[63]`):
 * Spawns slow ring (`i = 0; i < 16; i += max(1, slowStep)`, `rawVelocity = sub.param1 << 7`) and, when `fastStep > 0`,
 * fast ring (`i = 0; i < 15; i += fastStep` at `idx = i + 1`, `rawVelocity = sub.param2 << 7`) using `flags = loops > 0 ? 0x1f : 0x17`
 * (`subLoopCount = loops`, extending Range by `(SubStop - SubStart) * loops`).
 */
export function spawnRing16PoisonClouds0x6FB66BC0(
  world: ClientWorldInternal,
  parent: ClientUnit,
  hitX: number,
  hitY: number,
  subId: number,
  loops: number,
  fastStep: number,
  slowStep: number,
): void {
  if (subId <= 0) return
  const subKey = missileKeyByIdStrict113c(subId)
  if (!subKey) return
  const subRow = CANONICAL_113C_MISSILES[subKey]
  const px = Math.floor(hitX)
  const py = Math.floor(hitY)
  const ownerUnit =
    parent.ownerType !== undefined && parent.ownerId !== undefined
      ? world.getUnit(parent.ownerType, parent.ownerId)
      : undefined
  const ownerType = ownerUnit?.unitType ?? parent.ownerType
  const ownerId = ownerUnit?.id ?? parent.ownerId
  const slowRawVel = (subRow?.param1 ?? 0) << 7
  const fastRawVel = (subRow?.param2 ?? 0) << 7
  const effSlowStep = Math.max(1, Math.trunc(slowStep))
  const effLoops = loops > 0 ? Math.trunc(loops) : undefined

  for (let i = 0; i < 16; i += effSlowStep) {
    const dx = CLT_RING16_DX_113C[i]!
    const dy = CLT_RING16_DY_113C[i]!
    const cloud = world.spawnMissileByKey(subKey, px, py, px + dx, py + dy, {
      classId: subId,
      ownerType,
      ownerId,
      sourceSkillId: parent.sourceSkillId,
      skillLevel: parent.skillLevel,
      rawVelocity: slowRawVel,
      ...(effLoops !== undefined ? { subLoopCount: effLoops } : {}),
      pierce: true,
    })
    if (effLoops !== undefined) cloud.subLoops = effLoops
  }

  if (fastStep > 0) {
    const effFastStep = Math.trunc(fastStep)
    for (let i = 0; i < 15; i += effFastStep) {
      const dx = CLT_RING16_DX_113C[i + 1]!
      const dy = CLT_RING16_DY_113C[i + 1]!
      const cloud = world.spawnMissileByKey(subKey, px, py, px + dx, py + dy, {
        classId: subId,
        ownerType,
        ownerId,
        sourceSkillId: parent.sourceSkillId,
        skillLevel: parent.skillLevel,
        rawVelocity: fastRawVel,
        ...(effLoops !== undefined ? { subLoopCount: effLoops } : {}),
        pierce: true,
      })
      if (effLoops !== undefined) cloud.subLoops = effLoops
    }
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB66D40` / `0x6FB6B210` (shared disk-scatter helper used by `CltHit[1]`, `CltHit[32]`,
 * `CltHit[57]`, and `CltDo[17]`):
 * Resolves owner (aborts if null), iterates outer `dy`, inner `dx` in `[-radius..radius]` by `step = max(1, step)`
 * for `dx*dx + dy*dy <= r*r`, rolls `1/chance` on `parent.seed` when `chance > 0`, rolls `startFrameOffset` on
 * `parent.seed` when `sub.randStart > 0` (`flags = 0x201`), checks room existence (`0x6FAB1400`), and spawns stationary `subId`.
 */
export function scatterDiskSubMissiles0x6FB66D40(
  world: ClientWorldInternal,
  parent: ClientUnit,
  centerX: number,
  centerY: number,
  radius: number,
  subId: number,
  skillId: number,
  skillLevel: number,
  chance: number,
  step: number,
): void {
  const subKey = missileKeyByIdStrict113c(subId)
  if (!subKey) return
  const isOwnerUnit = parent.unitType === 'player' || parent.unitType === 'monster'
  const ownerUnit = isOwnerUnit
    ? parent
    : parent.ownerType !== undefined && parent.ownerId !== undefined
      ? world.getUnit(parent.ownerType, parent.ownerId)
      : undefined
  if (!ownerUnit) return
  const cx = Math.floor(centerX)
  const cy = Math.floor(centerY)
  const r = Math.trunc(radius)
  const rSq = r * r
  const inc = Math.max(1, Math.trunc(step))
  const subCols = missileCltCols113c(subId)
  const randStart = subCols.randStart
  const hasRooms = world._revealedRooms.size > 0

  for (let dy = -r; dy <= r; dy += inc) {
    const dySq = dy * dy
    for (let dx = -r; dx <= r; dx += inc) {
      if (dx * dx + dySq > rSq) continue
      if (chance > 0 && SEED_RollLimitedRandomNumber(parent.seed, chance) !== 0) continue
      const sx = cx + dx
      const sy = cy + dy
      const startFrameOffset =
        randStart > 0 ? SEED_RollLimitedRandomNumber(parent.seed, randStart) : 0
      if (hasRooms && world.resolveAreaFromRevealedRooms(sx, sy) <= 0) continue
      const sub = world.spawnMissileByKey(subKey, sx, sy, sx, sy, {
        classId: subId,
        ownerType: ownerUnit.unitType,
        ownerId: ownerUnit.id,
        sourceSkillId: skillId > 0 ? skillId : parent.sourceSkillId,
        skillLevel: skillLevel > 0 ? skillLevel : parent.skillLevel,
        ...(randStart > 0 ? { startFrameOffset } : {}),
        loopAnim: false,
      })
      sub.vx = 0
      sub.vy = 0
    }
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB692B0` (`MissCltDoFunc[6]`, shared by `firewallmaker` #68, `vampirefirewallmaker` #130,
 * `firestormmaker` #458, `countessfirewallmaker` #653, and tail-called by `CltDo[47]` `moltenboulder` #452):
 * - Gates on `D2Common.#10203` (`pathEnteredNewSubtile`).
 * - Deletes missile (`0x6FB61720`) if `CltSubMissile1 < 0`.
 * - Picks ONE sub-missile from `CltSubMissile1..3` via `unit.seed` (`RAND(3)`: `0->sub2`, `1->sub3`, `2->sub1`;
 *   or `RAND(2)` if `sub3 < 0`: `0->sub2`, `1->sub1`).
 * - Forces `maxTicks = sub1.range` when `sub1.range > 0` (`flags = 0x8021`, ignoring `LevRange`).
 * - Sets `noLight` (`flags |= 0x4000`) when `CltParam1 <= 0 || RAND(CltParam1) !== 0` (3/4 segments unlit for `CltParam1=4`).
 * - Copies exact parent coordinates (`16.16` precision copy `0x6FB69434..0x6FB69454`).
 */
export function stepCltDo06FireWallMaker0x6FB692B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  cltRow: MissileCltColsRow113c,
  spawnX: number,
  spawnY: number,
  enteredNewSubtile: boolean,
): boolean {
  if (!enteredNewSubtile) {
    return false
  }
  const sub1Id = cltRow.cltSubMissile[0]
  const sub1Key = missileKeyByIdStrict113c(sub1Id)
  if (!sub1Key) {
    world._units.delete(unit.key)
    return true
  }
  const sub1Cols = missileCltCols113c(sub1Id)
  const sub2Id = cltRow.cltSubMissile[1]
  const sub3Id = cltRow.cltSubMissile[2]
  let chosenId = sub1Id
  if (sub2Id >= 0) {
    if (sub3Id >= 0) {
      const roll = SEED_RollLimitedRandomNumber(unit.seed, 3)
      if (roll === 0) chosenId = sub2Id
      else if (roll === 1) chosenId = sub3Id
    } else if (SEED_RollLimitedRandomNumber(unit.seed, 2) === 0) {
      chosenId = sub2Id
    }
  }
  const cltParam1 = cltRow.cltParam[0]
  const noLight =
    cltParam1 <= 0 || SEED_RollLimitedRandomNumber(unit.seed, cltParam1) !== 0
  const chosenKey = missileKeyByIdStrict113c(chosenId)
  if (chosenKey) {
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? world.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    const seg = world.spawnMissileByKey(chosenKey, spawnX, spawnY, spawnX, spawnY, {
      classId: chosenId,
      ownerType: ownerUnit?.unitType ?? unit.ownerType,
      ownerId: ownerUnit?.id ?? unit.ownerId,
      sourceSkillId: unit.sourceSkillId,
      skillLevel: unit.skillLevel,
      ...(sub1Cols.range > 0 ? { maxTicks: sub1Cols.range } : {}),
      noLight,
    })
    seg.vx = 0
    seg.vy = 0
    seg.x = spawnX
    seg.y = spawnY
  }
  return false
}

/**
 * 1.13c `D2Client.dll` `0x6FB69470` (shared by `CltDo[4]` `0x6FB6BE00` and `CltDo[45]` `0x6FB6B500`):
 * Checks pre-step remaining frames (`remBeforeStep`); when `remBeforeStep !== 0`, rolls `RAND(cltParam1)` on `unit.seed`
 * and skips if non-zero. Spawns `cltParam2` `subId` missiles AT integer `(Math.floor(prevX), Math.floor(prevY))`
 * aimed toward `(cx + dx, cy + dy)` (`flags = 0x20`, no bit `0x1`) where each axis offset is in `[-2r..-r-1] U [+r..+2r-1]`.
 */
export function stepCloudPuffScatter0x6FB69470(
  world: ClientWorldInternal,
  unit: ClientUnit,
  subId: number,
  cltParam1: number,
  cltParam2: number,
  cltParam3: number,
  prevX: number,
  prevY: number,
  remBeforeStep: number,
): void {
  const subKey = missileKeyByIdStrict113c(subId)
  if (!subKey) return
  if (remBeforeStep !== 0) {
    if (cltParam1 > 0 && SEED_RollLimitedRandomNumber(unit.seed, cltParam1) !== 0) {
      return
    }
  }
  if (cltParam2 <= 0) return
  const cx = Math.floor(prevX)
  const cy = Math.floor(prevY)
  const span = cltParam3 * 2
  const ownerUnit =
    unit.ownerType !== undefined && unit.ownerId !== undefined
      ? world.getUnit(unit.ownerType, unit.ownerId)
      : undefined
  for (let i = 0; i < cltParam2; i++) {
    let dx = (span > 0 ? SEED_RollLimitedRandomNumber(unit.seed, span) : 0) - cltParam3
    let dy = (span > 0 ? SEED_RollLimitedRandomNumber(unit.seed, span) : 0) - cltParam3
    dx += dx >= 0 ? cltParam3 : -cltParam3
    dy += dy >= 0 ? cltParam3 : -cltParam3
    world.spawnMissileByKey(subKey, cx, cy, cx + dx, cy + dy, {
      classId: subId,
      ownerType: ownerUnit?.unitType ?? unit.ownerType,
      ownerId: ownerUnit?.id ?? unit.ownerId,
      sourceSkillId: unit.sourceSkillId,
      skillLevel: unit.skillLevel,
      pierce: true,
    })
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB69740` (shared fire-patch disk helper used by `CltHit[12]` `immolationarrow`
 * and `CltHit[36]` `hellmeteordown`):
 * - Outer `dx`, inner `dy` across `[-radius..radius]`, `dx*dx + dy*dy <= r*r`, integer center `(Math.floor(x), Math.floor(y))`.
 * - Ray collision mask 4 (`#11076`) from `(fx, fy)` to `(fx + dx, fy + dy)`.
 * - Per-cell room existence + town-room exclusion (`#10057`).
 * - Exact `missile.seed` RNG order: duration jitter `duration + RAND(25) - 12` (when `duration !== 0`),
 *   pick `subIds[RAND(subIds.length)]`, then unconditional `RAND(100) < chance`.
 */
export function scatterFirePatchDisk0x6FB69740(
  world: ClientWorldInternal,
  missile: ClientUnit,
  hitX: number,
  hitY: number,
  subIds: readonly number[],
  radius: number,
  duration: number,
  chance: number,
): void {
  if (subIds.length === 0) return
  const cx = Math.floor(hitX)
  const cy = Math.floor(hitY)
  const r = Math.trunc(radius)
  const rSq = r * r
  const hasRooms = world._revealedRooms.size > 0
  const ownerUnit =
    missile.ownerType !== undefined && missile.ownerId !== undefined
      ? world.getUnit(missile.ownerType, missile.ownerId)
      : undefined
  const ownerType = ownerUnit?.unitType ?? missile.ownerType
  const ownerId = ownerUnit?.id ?? missile.ownerId

  for (let dx = -r; dx <= r; dx++) {
    const dxSq = dx * dx
    for (let dy = -r; dy <= r; dy++) {
      if (dxSq + dy * dy > rSq) continue
      const fx = cx + dx
      const fy = cy + dy
      let rayBlocked = false
      forEachMissileSubtileRayPoint113c(
        fx,
        fy,
        fx + dx,
        fy + dy,
        (px, py) => {
          if (world.isSubTileMissileBlocked(px, py, 3)) {
            rayBlocked = true
            return false
          }
          return true
        },
        1,
      )
      if (rayBlocked) continue
      if (hasRooms) {
        const cellArea = world.resolveAreaFromRevealedRooms(fx, fy)
        if (cellArea <= 0 || isTownLevel(cellArea)) continue
      } else if (isTownLevel(world.areaId)) {
        continue
      }
      let patchTicks: number | undefined
      if (duration !== 0) {
        patchTicks = Math.max(1, duration + SEED_RollLimitedRandomNumber(missile.seed, 25) - 12)
      }
      const chosenId = subIds[SEED_RollLimitedRandomNumber(missile.seed, subIds.length)]!
      if (SEED_RollLimitedRandomNumber(missile.seed, 100) < chance) {
        const subKey = missileKeyByIdStrict113c(chosenId)
        if (subKey) {
          const patch = world.spawnMissileByKey(subKey, fx, fy, fx, fy, {
            classId: chosenId,
            ownerType,
            ownerId,
            sourceSkillId: missile.sourceSkillId,
            skillLevel: missile.skillLevel,
            ...(patchTicks !== undefined ? { maxTicks: patchTicks } : {}),
          })
          patch.vx = 0
          patch.vy = 0
        }
      }
    }
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB51860` (room-wide aura target collector):
 * Reuses `AURA_FILTER` / `AURA_FILTER_DEFAULT` / `isWithinAuraRange` from `src/common/skills/aura-filter.ts`
 * and `matchesUnitFilter0x6FB51620` (all filter bits including `0x0001..0x0020`, `0x0080`, `0x0100`,
 * `0x0200`, `0x0400`, `0x1000`, `0x4000`, `0x8000`, `0x10000`, `0x20000`, `0x40000`, `0x80000`).
 */
export function collectAuraTargets0x6FB51860(
  world: ClientWorldInternal,
  owner: ClientUnit,
  sourceX: number,
  sourceY: number,
  radius: number,
  auraFilter: number,
  excludeNoAura: boolean,
): ClientUnit[] {
  if (radius <= 0) return []
  const effFilter = auraFilter !== 0 ? auraFilter : AURA_FILTER_DEFAULT
  if ((effFilter & AURA_FILTER.SKIP_TOWN_ROOMS) !== 0) {
    const srcArea =
      world._revealedRooms.size > 0
        ? world.resolveAreaFromRevealedRooms(sourceX, sourceY)
        : world.areaId
    if (isTownLevel(srcArea)) return []
  }
  const cx = Math.floor(sourceX)
  const cy = Math.floor(sourceY)
  const rangeInt = Math.trunc(radius)
  const out: ClientUnit[] = []
  const seen = new Set<string>()
  const consider = (cand: ClientUnit): void => {
    if (seen.has(cand.key)) return
    seen.add(cand.key)
    const dx = Math.floor(cand.x) - cx
    const dy = Math.floor(cand.y) - cy
    if (!isWithinAuraRange(dx, dy, rangeInt)) return
    // 1.13c D2Client.dll 0x6FB519E9..0x6FB51A05: arg 8 (`bExcludeNoAura`) skips monsters whose
    // D2MonStatsTxt flag bit 0x1b (`noAura`: boneprison1..4 & bonewall) is set.
    if (excludeNoAura && cand.unitType === 'monster' && MONSTATS_NO_AURA_HCIDX_113C.has(cand.classId)) {
      return
    }
    if (!matchesUnitFilter0x6FB51620(world, owner, cand, effFilter)) return
    out.push(cand)
  }
  if ((effFilter & AURA_FILTER.MONSTER) !== 0) {
    for (const m of world._monsters.values()) consider(m)
  }
  if ((effFilter & AURA_FILTER.PLAYER) !== 0) {
    for (const p of world._units.playerUnits()) consider(p)
  }
  // Deterministic nearest-first tie-break order across JS Map iteration (not part of 0x6FB51860 arg 8).
  if (out.length > 1) {
    out.sort((a, b) => {
      const adx = a.x - sourceX
      const ady = a.y - sourceY
      const bdx = b.x - sourceX
      const bdy = b.y - sourceY
      return adx * adx + ady * ady - (bdx * bdx + bdy * bdy)
    })
  }
  return out
}

/** 1.13c D2Client.dll `0x6FB68130` / `0x6FB68550` helper: re-aim missile velocity toward `(tx, ty)` preserving speed. */
export function reaimMissileVelocity113c(
  unit: ClientUnit,
  tx: number,
  ty: number,
  overrideDwVelocity?: number,
): void {
  if (overrideDwVelocity !== undefined) {
    unit.dwVelocity = overrideDwVelocity
  }
  const speed =
    overrideDwVelocity !== undefined
      ? (16 * overrideDwVelocity) / 65536
      : Math.hypot(unit.vx ?? 0, unit.vy ?? 0) ||
        ((unit.dwVelocity ?? 0) > 0 ? (16 * unit.dwVelocity!) / 65536 : 0)
  const ddx = tx - unit.x
  const ddy = ty - unit.y
  const d = Math.hypot(ddx, ddy)
  if (speed > 0 && d > 1e-6) {
    unit.vx = (ddx / d) * speed
    unit.vy = (ddy / d) * speed
    unit.targetX = tx
    unit.targetY = ty
    if (!unit.fixedDirection) {
      unit.direction = dir64FromPoints(unit.x, unit.y, tx, ty, unit.direction)
    }
  }
}

/**
 * 1.13c D2Client.dll `0x6FB61270` -> `0x6FB602E0` (`sRetargetClosest`, called by `CltHit[13]` at `0x6FB613F4`):
 * Searches within `Param2` (default 15) sub-tiles for the nearest living hostile unit (aurafilter `0xA283`),
 * resets missile lifetime to `Range + (slvl - 1) * LevRange`, and sets:
 * - `TargetX = 5` (`1 | 4`) + `homingTarget = target` when a target is found;
 * - `TargetX = 6` (`2 | 4`) + aims along unpacked signed 16-bit `(dx, dy)` from `TargetY` otherwise.
 * Returns `true` if retarget succeeded (caller `CltHit[13]` returns `false` to keep the missile alive).
 */
export function retargetHomingMissile0x6FB61270(
  world: ClientWorldInternal,
  missile: ClientUnit,
): boolean {
  // 1.13c D2Client.dll 0x6FB612B1..0x6FB612C5: retarget-once guard (`flags & 4`).
  // Returning false signals CltHit[13] (`0x6FB613FA`) to explode/terminate instead of looping forever.
  if (((missile.cltCountdown ?? 0) & 4) !== 0) return false
  const row = CANONICAL_113C_MISSILES[missile.missileKey ?? '']
  if (!row) return false
  const owner =
    missile.ownerType !== undefined && missile.ownerId !== undefined
      ? world.getUnit(missile.ownerType, missile.ownerId)
      : undefined
  if (!owner) return false
  const radius = (row.param2 ?? 0) > 0 ? row.param2! : 15
  // D2Client.dll 0x6FB612C6..0x6FB61334: 0x6FB51860(owner, missileX, missileY, radius, filter 0xA283
  // [0x8000 hostile | 0x2000 skip town rooms | 0x0200 missile LOS | 0x0080 attackable | 0x0003 living
  // player / monster], callback 0x6FB509F0 with excluded id -1) — the candidate with the SMALLEST unit id inside
  // the radius is taken, not the nearest one.
  const nearest = searchNextTargetByGuid0x6FB51860(
    world,
    owner,
    missile.x,
    missile.y,
    radius,
    0xa283,
    -1,
  ).target

  // 0x6FB60355..0x6FB60379: newRange = Range + (slvl - 1) * LevRange
  const slvl = Math.max(1, missile.skillLevel ?? 1)
  const newRange = Math.max(1, row.range + (slvl - 1) * (row.levRange ?? 0))
  missile.ageTicks = 0
  missile.maxTicks = newRange
  const curSpeed =
    Math.hypot(missile.vx ?? 0, missile.vy ?? 0) ||
    ((missile.dwVelocity ?? 0) > 0 ? (16 * missile.dwVelocity!) / 65536 : 0)

  if (nearest !== undefined) {
    missile.homingTarget = { unitType: nearest.unitType, id: nearest.id }
    missile.cltCountdown = 5
    const missileSize = missileCltColsByName113c(missile.missileKey ?? '')?.size ?? 1
    const targetSize =
      nearest.unitType === 'monster' ? getMonsterSizeXByHcIdx(nearest.classId) : 2
    const uDist = unitDistance113c(missile.x, missile.y, missileSize, nearest.x, nearest.y, targetSize)
    if (uDist < 25) {
      const dx = nearest.x - missile.x
      const dy = nearest.y - missile.y
      const dist = Math.hypot(dx, dy)
      if (curSpeed > 0 && dist > 1e-5) {
        missile.vx = (dx / dist) * curSpeed
        missile.vy = (dy / dist) * curSpeed
        missile.direction = dir64FromPoints(missile.x, missile.y, nearest.x, nearest.y, missile.direction)
      }
    }
  } else {
    missile.homingTarget = undefined
    missile.cltCountdown = 6
    const packed = missile.cltCountdownY ?? 0
    const dx = (packed << 16) >> 16
    const dy = packed >> 16
    const dist = Math.hypot(dx, dy)
    if (dist > 1e-5 && dist < 25 && curSpeed > 0) {
      missile.vx = (dx / dist) * curSpeed
      missile.vy = (dy / dist) * curSpeed
      missile.direction = dir64FromPoints(0, 0, dx, dy, missile.direction)
    }
  }
  return true
}
