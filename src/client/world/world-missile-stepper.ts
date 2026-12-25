/**
 * Missile Frame Stepping, Impact Triggers, and 25Hz Discrete Simulation Ticks (`src/client/world/world-missile-stepper.ts`).
 */

import {
  checkMissileSubtileRayFootprintOverlap113c,
  missileStepMayReachSubtile113c,
  stepMissileSubtileRay113c,
} from '../../common/skills/missile-size-footprint-113c.ts'
import { resolveUnitMonSoundRow113c } from '../../common/audio/mon-sounds-113c.ts'
import { getMissileSoundEntry113c } from '../../common/audio/skill-sounds-113c.ts'
import {
  CHAT_LINE_TTL_MS,
  overheadSpeechByteLength113c,
  overheadSpeechTtlMs113c,
} from '../../common/chat/chat-113c.ts'
import { resolveCjkVoiceSubtitle113c } from '../../common/chat/cjk-voice-subtitles-113c.ts'
import {
  BLIZZARD_CIRCLE_X,
  BLIZZARD_CIRCLE_Y,
  ISO_GROUND_ASPECT_RATIO,
} from '../../common/data/blizzard-table.js'
import {
  METEOR_EXPLODE_SUBTILE_OFFSETS,
  METEOR_FIRE_SUBTILE_OFFSETS,
} from '../../common/data/meteor-table.ts'
import { d2Rand, LIGHT_SEED_HI, type D2Seed } from '../../common/drlg/light-grid.ts'
import { MONMODE_KNOCKBACK, MONMODE_NEUTRAL } from '../../common/path/index.ts'
import { SEED_InitLowSeed, SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../common/rng/d2-rng.ts'
import { dir64FromPoints } from '../../common/units/direction.ts'
import {
  computeIsoRadialRingVectors,
  getIcebreakMeltMissile113c,
  isMaggotSmallMonster,
} from '../../common/units/monster-death-fx.ts'
import { shouldFreezeMonsterSequenceAtEnd113c } from '../../common/units/monai-113c.ts'
import { isInMeleeRange113c } from '../../common/skills/weapon-combat-meta.ts'
import { getMonsterSizeXByHcIdx } from '../../common/units/monster-mapping.ts'
import { MONSTATS_113C_ROWS, getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import { OBJECTS_TXT_113C, getObjectsTxtRecord113c, type ObjectsTxtRecord113c } from '../../common/world/objects-txt-113c.ts'
import { CANONICAL_113C_OBJECTS } from '../../common/world/objects-meta.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { createOverlayFromTxtRow113c, removeUnitOverlay113c } from './bone-armor-overlays-113c.ts'
import { unitTypeFromId, unitTypeToId } from '../../netproto/index.ts'
import { makeUnitKey, type ClientUnit, type ClientUnitOverlay } from './client-unit.ts'
import { UnitStateSet } from './states.ts'
import { runChillingArmorCltEvent0x6FB24210 } from './state-funcs-113c.ts'
import { tickCurseCenter113c } from './curse-center-113c.ts'
import { computeOverlayLoopFrame113c } from '../view/unit-drawables.ts'
import {
  advanceCltDo16JabSeqEvents0x6FAC4F40,
  clearUnitSkSrvDoFuncFlag0x40_113c,
  forceStopLeap0x6FB77290,
  runCltDo43Leap0x6FB76ED0,
  runCltDo44LeapAttack0x6FB76D00,
  runCltDo45Whirlwind0x6FB764B0,
  stepAlongSubTileSegment113c,
  syncUnitPosToPath113c,
  tickUnitFootsteps25Hz113cImpl,
  tryEmitMonsterNeutralSound113cImpl,
} from './world-skill-missiles.ts'

/**
 * 1.13c Missiles.txt row #233 (`fistoftheheavensdelay`) + Skills.txt row #121 (`Fist of the Heavens`):
 * MissileCltHitFunc[26] (0x6FB6AD40) resolves:
 * - radius = cHitPar1 > 0 ? cHitPar1 : Skill_aurarangecalc (20)
 * - count = cHitPar2 > 0 ? cHitPar2 : Skill_calc4 (ln12 = Param1 + (slvl - 1) * Param2 = 6 + (slvl - 1))
 * - filter = Skill_aurafilter (42375 = 0xA587: living, hostile, attackable monsters, not in town)
 * - submissile = CltHitSubMissile1 ('fistoftheheavensbolt' #234)
 */
const FISTOFTHEHEAVENSDELAY_113C = Object.freeze({
  skillId: 121,
  cHitPar1: 0,
  cHitPar2: 0,
  auraRange: 20,
  boltBase: 6,
  boltPerLevel: 1,
  auraFilter: 42375,
  cltHitSubMissile1: 'fistoftheheavensbolt',
})

/**
 * 1.13c Skills.txt row #119 (`Sanctuary`) + States.txt row #47 (`sanctuary`):
 * StateCltActiveFunc[86] (0x6FB07F60 -> 0x6FB06D00):
 * - perdelay = 50 frames
 * - aurarangecalc = ln12 (Param1=5, Param2=1 => 5 + (slvl - 1))
 * - aurafilter = 1099623 (0x10C767: bit 18 undead-only, excludes bosses bit 15, living hostile monsters, not in town)
 * - cltmissilea = 'sanctuarybolt' (#57, Range=14, AnimLen=8, LoopAnim=1)
 */
export const SANCTUARY_AURA_113C = Object.freeze({
  skillId: 119,
  stateId: 47,
  perDelay: 50,
  auraRangeBase: 5,
  auraRangePerLevel: 1,
  auraFilter: 1099623,
  cltMissileA: 'sanctuarybolt',
  tgtOverlay: 'cast_undead',
})

/**
 * 1.13c D2Common.dll `0x6FD5CEB0` (`PATH_Step` additive acceleration, called by `0x6FD5E2D9` for all missile path types):
 * every 5 ticks (`++dwAccelCounter >= 5`), `dwVelocity += dwAccel`; clamps to `dwMaxVelocity` (zeroing `dwAccel`)
 * or `>= 0`; converts fixed-point velocity via `(16 * dwVelocity) / 65536`.
 */
function applyMissilePathAccel0x6FD5CEB0(unit: ClientUnit, rowMaxVel?: number): void {
  const effDwAccel = unit.dwAccel ?? unit.accel ?? 0
  if (effDwAccel === 0) return
  if (unit.dwVelocity === undefined) {
    unit.dwVelocity = Math.round((Math.hypot(unit.vx ?? 0, unit.vy ?? 0) * 65536) / 16)
  }
  if (unit.dwAccel === undefined) {
    unit.dwAccel = effDwAccel
  }
  if (unit.dwMaxVelocity === undefined) {
    unit.dwMaxVelocity = (rowMaxVel ?? 32) << 8
  }
  unit.dwAccelCounter = (unit.dwAccelCounter ?? 0) + 1
  if (unit.dwAccelCounter >= 5) {
    unit.dwAccelCounter = 0
    let nextVel = unit.dwVelocity + unit.dwAccel
    if (nextVel > unit.dwMaxVelocity) {
      nextVel = unit.dwMaxVelocity
      unit.dwAccel = 0
    } else if (nextVel < 0) {
      nextVel = 0
    }
    unit.dwVelocity = nextVel
    const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
    const newSpeed = (16 * nextVel) / 65536
    if (curSpeed > 1e-6) {
      const scale = newSpeed / curSpeed
      unit.vx = (unit.vx ?? 0) * scale
      unit.vy = (unit.vy ?? 0) * scale
    }
  }
}

export function isMonsterUndead113c(m: ClientUnit): boolean {
  if (typeof (m as any).isUndead === 'boolean') {
    return (m as any).isUndead
  }
  return getMonsterKindByClassId(m.classId)?.isUndead ?? false
}

function isMonsterDemon113c(m: ClientUnit): boolean {
  if (typeof (m as any).isDemon === 'boolean') {
    return (m as any).isDemon
  }
  return getMonsterKindByClassId(m.classId)?.isDemon ?? false
}

export function isAlliedCombatMonster113c(
  world: ClientWorldInternal,
  target: ClientUnit,
): boolean {
  if (target.unitType !== 'monster' || target.dead || target.isNpc || isTownNpcHcIdx(target.classId)) {
    return false
  }
  if (
    Number.isInteger(target.classId) &&
    target.classId >= 0 &&
    target.classId < MONSTATS_113C_ROWS.length
  ) {
    const monRow = MONSTATS_113C_ROWS[target.classId]
    if (monRow !== undefined) {
      if (monRow.npc || monRow.align === 2) return false
      if (
        !hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.ISATT) ||
        hasMonStats2Flag(target.classId, MONSTATS2_FLAGINDEX.CRITTER) ||
        target.classId === 344
      ) {
        return false
      }
    }
  }
  return world.isFriendlyOrNonHostileMonster(target)
}

function isFriendlyTargetForMissile113c(
  world: ClientWorldInternal,
  missile: ClientUnit,
  target: ClientUnit,
): boolean {
  if ((target as any).isFriendly === true) return true
  if ((target as any).isFriendly === false) return false
  if (missile.ownerType === 'monster') {
    return target.unitType === 'monster' && !world.isFriendlyOrNonHostileMonster(target)
  }
  if (target.unitType === 'player') {
    const ownerPlayerId = missile.ownerId ?? world.selfId
    if (
      ownerPlayerId !== undefined &&
      ownerPlayerId !== target.id &&
      typeof world.testPlayerRelationBit === 'function' &&
      world.testPlayerRelationBit(ownerPlayerId, target.id, 0x08)
    ) {
      return false
    }
    return true
  }
  if (world._merc && target.id === world._merc.mercId) return true
  if (world._pets.has(target.id) || target.ownerType === 'player') return true
  if (target.unitType === 'monster' && isAlliedCombatMonster113c(world, target)) return true
  return false
}

/**
 * 1.13c D2Client.dll 0x6FB55440 / 0x6FB61365..0x6FB61397: living check for players & monsters.
 */
function isUnitDead113c(u: ClientUnit | undefined): boolean {
  if (!u || u.dead) return true
  if (((u.flags ?? 0) & 0x10000) !== 0) return true
  if (u.unitType === 'player') {
    return u.mode === 0 || u.mode === 17
  }
  if (u.unitType === 'monster') {
    return u.mode === 0 || u.mode === 12 || (u.lifePct !== undefined && u.lifePct <= 0)
  }
  return false
}

/**
 * 1.13c 8.8 fixed-point animation frame counter (`nGfxCurrentFrame` at `[unit+0x44]`).
 * Lazily initialized from `(unit.frame ?? unit.initialFrame ?? 0) << 8`, and re-synchronized
 * if external code explicitly overwrites `unit.frame`.
 */
function getMissileFrameAcc256(unit: ClientUnit): number {
  const anyUnit = unit as any
  const curInt = Math.floor(unit.frame ?? unit.initialFrame ?? 0)
  if (
    typeof anyUnit._frameAcc256 !== 'number' ||
    (anyUnit._lastSetFrame !== undefined && curInt !== anyUnit._lastSetFrame)
  ) {
    anyUnit._frameAcc256 = curInt << 8
    anyUnit._lastSetFrame = curInt
  }
  return anyUnit._frameAcc256 as number
}

function setMissileFrameAcc256(unit: ClientUnit, frameAcc256: number, totalFrames: number): void {
  const anyUnit = unit as any
  anyUnit._frameAcc256 = frameAcc256
  const clamped = Math.max(0, Math.min(Math.max(1, totalFrames) - 1, frameAcc256 >> 8))
  anyUnit._lastSetFrame = clamped
  unit.frame = clamped
}

/**
 * 1.13c `D2Common.#10426` (`IsAtEndOfFrameCycle`, `0x6FD7EF30`):
 * returns true when `(nGfxCurrentFrame + wAnimSpeed) >= (totalFrames << 8)`,
 * where `wAnimSpeed = animSpeed << 4` (`AnimSpeed=16 -> 256 = 1.0 frame/tick`).
 */
function isMissileAtEndOfFrameCycle113c(unit: ClientUnit): boolean {
  const totalFrames = Math.max(1, unit.totalFrames ?? 1)
  const wAnimSpeed = Math.max(1, unit.animSpeed ?? 16) << 4
  const frameAcc256 = getMissileFrameAcc256(unit)
  return frameAcc256 + wAnimSpeed >= (totalFrames << 8)
}

/**
 * 1.13c `D2Client.dll 0x6FB63B40` (shared by `CltDo[66]` `worldstone shake` #639 and `CltDo[64]` `baalfx control` #625):
 * Tests a width-3 walk-block footprint (`D2Common.#10573(room, x, y, 3, 1)` -> 3x3 cells `ox,oy in [-1..1]`);
 * if clear, creates `635 + RAND(3)` (`baalfx tyreal debris 1..3`) with `flags = 0x2001` (`randomDirection: true`),
 * `z = 0x7d000` (250px), `vz = -0x5000` (-10px/tick), `maxTicks = 25` (without overriding `AnimLen`), `animSpeed = 8`.
 */
function spawnWorldstoneDebris0x6FB63B40(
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

/** Resolves the revealed room key containing `(subX, subY)`, or `null` when no rooms are revealed / unmatched. */
function resolveRevealedRoomKeyAt(
  world: ClientWorldInternal,
  subX: number,
  subY: number,
): string | null {
  if (!world._revealedRooms || world._revealedRooms.size === 0) return null
  const tx = Math.floor(subX / 5)
  const ty = Math.floor(subY / 5)
  for (const key of world._revealedRooms as Set<string>) {
    const seeded = world._revealedRoomSeeds?.get(key)
    if (seeded && seeded.areaId > 0) {
      if (
        subX >= seeded.subX &&
        subX < seeded.subX + seeded.subW &&
        subY >= seeded.subY &&
        subY < seeded.subY + seeded.subH
      ) {
        return key
      }
      continue
    }
    const c1 = key.indexOf(':')
    const c2 = key.indexOf(':', c1 + 1)
    if (c1 <= 0 || c2 <= c1) continue
    const rx = Number(key.slice(c1 + 1, c2))
    const ry = Number(key.slice(c2 + 1))
    if (tx >= rx && tx < rx + 8 && ty >= ry && ty < ry + 8) {
      return key
    }
  }
  return null
}

/**
 * 1.13c `D2Client.dll 0x6FB51340` (used by `CltDo[57]` `0x6FB66F60` Blade Shield Attachment):
 * Resolves the owner's current target `(tx, ty)` from `owner.targetUnit` (path target unit)
 * or `owner.targetX/targetY` (requiring non-zero coordinates, else `null`).
 */
function resolveOwnerTargetCoords0x6FB51340(
  world: ClientWorldInternal,
  owner: ClientUnit,
): { readonly x: number; readonly y: number } | null {
  if (owner.targetUnit !== undefined) {
    const tgt = world.getUnit(owner.targetUnit.unitType, owner.targetUnit.id)
    if (tgt) {
      const tx = Math.floor(tgt.x)
      const ty = Math.floor(tgt.y)
      if (tx !== 0 && ty !== 0) return { x: tx, y: ty }
    }
  }
  if (
    owner.targetX !== undefined &&
    owner.targetY !== undefined &&
    (owner.targetX !== owner.x || owner.targetY !== owner.y)
  ) {
    const tx = Math.floor(owner.targetX)
    const ty = Math.floor(owner.targetY)
    if (tx !== 0 && ty !== 0) return { x: tx, y: ty }
  }
  return null
}

/**
 * 1.13c `D2Client.dll MissCltHitFunc[40]` (`0x6FB60570`, `healingbolt` #357):
 * - `!hitUnit` -> `true` (1)
 * - `!owner` -> `true` (1) (`0x6FB60587..0x6FB60589`)
 * - `owner.unitType !== 'player'` or `hitUnit.unitType !== 'monster'` -> `false` (0)
 * - otherwise `GetMonsterOwnerGUID(hitUnit.id) === owner.id` (`0x6FAD16A0`, checking `ownerType/ownerId`, `_pets`, and `_merc`).
 */
function evaluateCltHit40HealingBolt113c(
  world: ClientWorldInternal,
  missile: ClientUnit,
  hitUnit?: ClientUnit,
): boolean {
  if (!hitUnit) return true
  const owner =
    missile.ownerType !== undefined && missile.ownerId !== undefined
      ? world.getUnit(missile.ownerType, missile.ownerId)
      : undefined
  if (!owner) return true
  if (owner.unitType !== 'player') return false
  if (hitUnit.unitType !== 'monster') return false
  const ownerId = owner.id
  if (hitUnit.ownerType === 'player' && hitUnit.ownerId === ownerId) return true
  const pet = world._pets?.get(hitUnit.id)
  if (pet !== undefined && pet.ownerId === ownerId) return true
  if (
    world._merc !== null &&
    world._merc !== undefined &&
    hitUnit.id === world._merc.mercId &&
    (ownerId === world.selfId || world.selfId === 0)
  ) {
    return true
  }
  return false
}

/** 1.13c D2Client.dll 0x6FB60BA0..0x6FB60BD0 (`CltHit[48]` `catapult cold ball`): 8 clockwise offsets. */
const CLTHIT48_CATAPULT_COLD_DX_113C = [0, 1, 1, 1, 0, -1, -1, -1] as const
const CLTHIT48_CATAPULT_COLD_DY_113C = [1, 1, 0, -1, -1, -1, 0, 1] as const

/**
 * 1.13c `MonStats.txt` `noAura` (`D2MonStatsTxt+0x0c` bit `0x1b` / 27, verified in `D2Common 0x6FDAB27E`):
 * `boneprison1..4` (#340..#343) and `bonewall` (#344), skipped by `0x6FB51860` (`0x6FB519E9..0x6FB51A05`)
 * when `bExcludeNoAura` (arg 8) is true (e.g. `CltHit[25]` Lightning Fury).
 */
const MONSTATS_NO_AURA_HCIDX_113C: ReadonlySet<number> = new Set(
  MONSTATS_113C_ROWS.filter((r) => r.noAura).map((r) => r.hcIdx),
)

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
function burstMoltenBoulderOrCatapultMeteor0x6FB65B70(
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
function spawnBlizzardShard0x6FB68DF0(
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
function spawnRing16PoisonClouds0x6FB66BC0(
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
function scatterDiskSubMissiles0x6FB66D40(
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
function stepCltDo06FireWallMaker0x6FB692B0(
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
function stepCloudPuffScatter0x6FB69470(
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
function scatterFirePatchDisk0x6FB69740(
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
      const rayPts = stepMissileSubtileRay113c(fx, fy, fx + dx, fy + dy, 1)
      let rayBlocked = false
      for (const pt of rayPts) {
        if (world.isSubTileMissileBlocked(pt.x, pt.y, 3)) {
          rayBlocked = true
          break
        }
      }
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
 * 1.13c `D2Client.dll` `0x6FB51620` (`AuraFilter` unit predicate) & `0x6FB51860` (room-wide aura target collector):
 * Delegates directly to the canonical unified `matchesUnitFilter0x6FB51620` predicate (all filter bits including
 * `0x0001..0x0020`, `0x0080`, `0x0100`, `0x0200`, `0x0400`, `0x1000`, `0x4000`, `0x8000`, `0x10000`, `0x20000`,
 * `0x40000`, and `0x80000` `STATE_JUSTHIT`).
 */
function matchesAuraFilter0x6FB51620(
  world: ClientWorldInternal,
  owner: ClientUnit,
  target: ClientUnit,
  auraFilter: number,
): boolean {
  return matchesUnitFilter0x6FB51620(world, owner, target, auraFilter)
}

function collectAuraTargets0x6FB51860(
  world: ClientWorldInternal,
  owner: ClientUnit,
  sourceX: number,
  sourceY: number,
  radius: number,
  auraFilter: number,
  excludeNoAura: boolean,
): ClientUnit[] {
  if (radius <= 0) return []
  const effFilter = auraFilter !== 0 ? auraFilter : 0x583
  if ((effFilter & 0x2000) !== 0) {
    const srcArea =
      world._revealedRooms.size > 0
        ? world.resolveAreaFromRevealedRooms(sourceX, sourceY)
        : world.areaId
    if (isTownLevel(srcArea)) return []
  }
  const cx = Math.floor(sourceX)
  const cy = Math.floor(sourceY)
  const rSq = Math.trunc(radius) * Math.trunc(radius)
  const out: ClientUnit[] = []
  const seen = new Set<string>()
  const consider = (cand: ClientUnit): void => {
    if (seen.has(cand.key)) return
    seen.add(cand.key)
    const dx = Math.floor(cand.x) - cx
    const dy = Math.floor(cand.y) - cy
    if (dx * dx + dy * dy > rSq) return
    // 1.13c D2Client.dll 0x6FB519E9..0x6FB51A05: arg 8 (`bExcludeNoAura`) skips monsters whose
    // D2MonStatsTxt flag bit 0x1b (`noAura`: boneprison1..4 & bonewall) is set.
    if (excludeNoAura && cand.unitType === 'monster' && MONSTATS_NO_AURA_HCIDX_113C.has(cand.classId)) {
      return
    }
    if (!matchesAuraFilter0x6FB51620(world, owner, cand, effFilter)) return
    out.push(cand)
  }
  if ((effFilter & 0x0002) !== 0) {
    for (const m of world._monsters.values()) consider(m)
  }
  if ((effFilter & 0x0001) !== 0) {
    for (const p of world._units.playerUnits()) consider(p)
  }
  // Deterministic nearest-first tie-break order across JS Map iteration (not part of 0x6FB51860 arg 8).
  if (out.length > 1) {
    out.sort((a, b) => Math.hypot(a.x - sourceX, a.y - sourceY) - Math.hypot(b.x - sourceX, b.y - sourceY))
  }
  return out
}

/** 1.13c D2Client.dll `0x6FB68130` / `0x6FB68550` helper: re-aim missile velocity toward `(tx, ty)` preserving speed. */
function reaimMissileVelocity113c(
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
 * 1.13c D2Client.dll 0x6FB6308E..0x6FB630CB (`CltDo[2]` viewport check):
 * Tests whether a missile's projected screen position lies within `[0..winW]` horizontally and
 * `[-8..winH+56]` vertically relative to the local player camera center.
 */
function isMissileOnScreen113c(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const ref = world._self
  if (!ref || (ref.x === 0 && ref.y === 0 && world.selfId === 0)) {
    return true
  }
  const winW = world.viewportWidth ?? 800
  const winH = world.viewportHeight ?? 600
  const dIsoX = ((unit.x - unit.y) - (ref.x - ref.y)) * 16
  const dIsoY = ((unit.x + unit.y) - (ref.x + ref.y)) * 8
  const screenX = Math.trunc(dIsoX) + Math.trunc(winW / 2)
  const screenY = Math.trunc(dIsoY) + Math.trunc(winH / 2)
  return screenX >= 0 && screenX <= winW && screenY >= -8 && screenY <= winH + 56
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

import {
  BONESPIRIT_CLT_PARAM1_113C,
  BONESPIRIT_SIZE_113C,
  CLT_RING16_DX_113C,
  CLT_RING16_DY_113C,
  POISONEXPLOSIONCLOUD_113C,
  ringMissileSpeedSubTilesPerTick113c,
  rollPoisonCloudPuffTargets113c,
  shouldCltDo07Repath113c,
  unitDistance113c,
} from './nec-poison-bone-113c.ts'
export { rollPoisonCloudPuffTargets113c }
import {
  CANONICAL_113C_MISSILES,
  MISSILE_CLASS_ID_TO_KEY,
} from '../../common/skills/missiles-data.ts'
import { resetObjectAnim, tickObjectAnimWithEffects113c } from './object-light.ts'
import { checkCainGibbetSound0x6FAD3803, updateObjectModeSound113c } from './object-sound-113c.ts'
import { CLIENTFN_NPCALERT_OVERLAY, runObjectClientFn113c } from './object-client-fn-113c.ts'
import {
  ORB_MIST_MISSILE_ROWS,
  TOWER_MIST_MISSILE_ROWS,
  orbMistTick,
  towerChestSpawnerTick,
} from './quest-fx-compelling-orb-113c.ts'
import { QUEST_FX_MISSILES_113C } from './quest-fx-data-113c.ts'
import { NIHLITHAK1_MISSILE } from './boss-death-cltdo-113c.ts'
import {
  isWorldstoneShakeLevel,
  WORLDSTONE_DEBRIS_RANGE,
  WORLDSTONE_DEBRIS_VZ,
  WORLDSTONE_DEBRIS_Z,
  WORLDSTONE_SHAKE,
  WORLDSTONE_SHAKE_MISSILE,
  worldstoneDebrisMissile,
  worldstoneShakeTick,
} from './quest-fx-worldstone-113c.ts'
import { cltDo8Decide, cltDo8SubInit, pathEnteredNewSubtile } from './missile-cltdo8-trail-113c.ts'
import { tryCltHit16Radius113c } from './chain-lightning-clthit16-113c.ts'
import {
  HF_CONTROL_BURST_FRAME,
  HF_CONTROL_MISSILE,
  HF_FRAGMENT1_MISSILE,
  HF_FRAGMENT2_MISSILE,
  HF_FRAGMENT3_MISSILE,
  HF_FRAGMENT_DX,
  HF_FRAGMENT_DY,
  HF_SHAKE,
  HF_SPIRIT1_MISSILE,
  HF_SPIRIT_AZ,
  HF_SPIRIT_VZ,
  hfFragment3Tick,
  hfFragmentDelay,
  hfFragmentRange,
  hfSpiritTick,
} from './quest-fx-hellforge-113c.ts'
import { missileCltCols113c, missileCltColsByName113c, type MissileCltColsRow113c } from '../../common/skills/missile-clt-cols-113c.ts'
import { subtileTrailSpawn } from './missile-cltdo-subtile-113c.ts'
import { initBallisticLobTraj3d113c, lobFrames, lobTraj3d } from './missile-lob-113c.ts'
import {
  BR_DEATH_CONTROL_CLT_PARAM1,
  BR_DEATH_CONTROL_CLT_SUBMISSILE1,
  BR_DEATH_CONTROL_INITIAL_COUNTDOWN,
  MEPHISTO_DEATH_CONTROL_113C,
  MEPHISTO_DO_NOT_DRAW_113C,
  MEPHISTO_DO_NOT_DRAW_OFFSETS_113C,
  MEPHISTO_FLYING_ROCKS_BIG_113C,
  cltDo26RockSpawn,
  cltDo26SubOffset,
  cltHit33Bursts,
  rand113c,
  stepCltDo26,
  OVERSEER_CONTROL_INITIAL_COUNTDOWN,
  brDeathBoltOffset,
  brDeathControlDelay,
  catapultBallTraj3d,
  getMonsterChainDirection0x6FD6A330,
  overseerControlBallStart,
  overseerControlDelay,
  pickOverseerControlBall,
  stepCltCountdown,
  ancientDeathCenterTick,
  ANCIENT_DEATH_CLOUD_MISSILE,
  nehlithakBoltShot,
  nehlithakControlPlan,
  nehlithakOrbitTarget,
  nehlithakSwooshShot,
  NEHLITHAK_BOLT_MISSILE,
  NEHLITHAK_DEBRIS1_MISSILE,
  NEHLITHAK_HOLE_LIGHT_MISSILE,
  NEHLITHAK_HOLE_MISSILE,
  NEHLITHAK_SWOOSH_MISSILE,
  durielDeathPhase113c,
  radamentDeathPhase113c,
  andyFireColRamp113c,
} from './boss-death-cltdo-113c.ts'
import {
  HORADRIC_SHAKE_AMPLITUDE,
  HORADRIC_SHAKE_SUSTAIN_MS,
  TRAJ_FIXED_SHIFT,
  createZeroTraj3d113c,
  horadricStaffTick,
  projectTraj3dScreenOffset113c,
  setTraj3dPosition113c,
  stepTraj3dZ,
} from './quest-fx-horadric-113c.ts'
import {
  ANYA_ICEMAGIC_MISSILE,
  ANYA_SHAKE,
  ANYA_STEAM1_MISSILE,
  ANYA_STEAMVENT_MISSILE,
  ANYA_STEAM_MISSILE,
  BAALFX_SPIRIT_DEST_X,
  BAALFX_SPIRIT_DEST_Y,
  BAALFX_TYREAL_DEBRIS1_MISSILE,
  TAINTED_SUN_ALTAR_LIGHT,
  TAINTED_SUN_ALTAR_OVERLAY,
  TAINTED_SUN_BALL_MISSILE,
  TAINTED_SUN_FLASH_MISSILE,
  TYRAEL3_MONSTER_CLASS,
  anyaCenterTick,
  baalFxControlTick,
  taintedSunControlTick,
} from './quest-fx-tainted-anya-baal-113c.ts'
import {
  CLTDO25_RING_X_113C,
  CLTDO25_RING_Y_113C,
} from '../../common/skills/cltdo25-ring-113c.ts'
import {
  BLAZE_STATE_ID_113C,
  CHILLINGARMOR_STATE_ID_113C,
  COLD_STATE_ID_113C,
  addPredictedTimedState113c,
  arcticBlastColdFrames113c,
  arcticBlastRangeFrames113c,
  expirePredictedStates113c,
  hurricaneColdFrames113c,
  infernoFlameRangeFrames113c,
  isReturnFireMissile113c,
} from './state-ids-113c.ts'
import {
  getMissileCollideType113c,
  isMonsterOneShotMode,
  type ClientWorldInternal,
} from './world-skill-state-tables.ts'
import {
  CLT_DO54_INFERNO_113C,
  spawnCltDo24InfernoTick0x6FB24930,
  spawnCltDo48AndrialSprayStep0x6FB073A0,
  spawnCltDo54InfernoTick113c,
  spawnCltDo56DiabLightTick113c,
  spawnCltDo71ImpInfernoTick113c,
  spawnCltDo77MonInfernoSentryTick0x6FB75BA0,
  stepBladeFuryDo0x6FAF13A0,
  stepCltDo59DiabRun0x6FB06790,
  advanceQueenDeathSequenceTick0x6FB07860,
  stepStrafeDo0x6FAC5820,
  tickSpiderLayTrail0x6FB078F0,
} from './world-skill-missiles.ts'
import { updateActiveClientStates0x6FB508E0 } from './skill-active-states-113c.ts'
import {
  findNextTargetByGuid0x6FB51A50,
  matchesUnitFilter0x6FB51620,
  resolveExplicitTargetUnit0x6FB55F70,
  searchNextTargetByGuid0x6FB51860,
  resolveWeaponSwingSoundId0x6FAD2280,
  runMultiSwingDoStep113c,
} from './skill-targeting-113c.ts'

export const NEXT_DELAY_STATE_ID_113C = 86

/**
 * 1.13c `D2Client.dll` `0x6FB61420` (`MISSMODE_ClientHitHandler`, Issue #1512):
 * Evaluates unit-collision eligibility and post-hit survival/cooldown for a client missile row:
 * - `Collision` (`+0x184`) and `ClientCol` (`+0x185`): whether unit collision is enabled on the client.
 * - `Activate` (`+0x136` / `#10837` at `0x6FB6348D`): minimum elapsed frames before unit collision activates.
 * - `CollideFriend` (`+0x187` at `0x6FB614E3`): whether friendly units can be collided with.
 * - `NextHit` (`+0x188` at `0x6FB61487` & `0x6FB61556`) + `NextDelay` (`+0x189` at `0x6FB61563`):
 *   when `nextHit !== 0`, skips targets with active state `86` (`0x56` = NextDelay) and applies state `86`
 *   for `nextDelay` frames on hit.
 * - `CollideKill` (`+0x186` at `0x6FB61696`) + `LastCollide` (`dwFlags & 1` at `0x6FB61529`):
 *   when `collideKill === 0` on a unit hit (`hitUnit != null`), the missile is NOT destroyed (unless pierce counter exhausted).
 */
export function evaluateMissileUnitHit113c(
  row: MissileCltColsRow113c | undefined,
  opts: {
    readonly ageTicks: number
    readonly isFriendlyTarget: boolean
    readonly targetHasNextDelayState: boolean
    readonly lastCollideUnitId?: number | undefined
    readonly targetUnitId: number
  },
): {
  readonly canCollide: boolean
  readonly applyNextDelayFrames: number
  readonly recordLastCollide: boolean
  readonly destroyOnUnitHit: boolean
} {
  if (!row) {
    return {
      canCollide: !opts.isFriendlyTarget,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: true,
    }
  }
  if (opts.ageTicks < row.activate) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (opts.isFriendlyTarget && row.collideFriend === 0 && row.pCltHitFunc !== 9) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (row.nextHit !== 0 && opts.targetHasNextDelayState) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: false,
      destroyOnUnitHit: false,
    }
  }
  if (row.lastCollide && opts.lastCollideUnitId !== undefined && opts.lastCollideUnitId === opts.targetUnitId) {
    return {
      canCollide: false,
      applyNextDelayFrames: 0,
      recordLastCollide: true,
      destroyOnUnitHit: false,
    }
  }
  const applyNextDelayFrames = row.nextHit !== 0 && row.nextDelay > 0 ? row.nextDelay : 0
  return {
    canCollide: true,
    applyNextDelayFrames,
    recordLastCollide: row.lastCollide,
    destroyOnUnitHit: row.collideKill !== 0,
  }
}

export function triggerMissileImpactImpl(
  this: ClientWorldInternal,
  missile: ClientUnit,
  hitX: number,
  hitY: number,
  isWallHit: boolean,
  hitUnit?: ClientUnit,
): boolean {
  const hitRow = CANONICAL_113C_MISSILES[missile.missileKey ?? '']
  const hitCltCols = missileCltColsByName113c(missile.missileKey ?? '')
  const pCltHitFunc = hitCltCols?.pCltHitFunc ?? hitRow?.pCltHitFunc ?? 0

  // 1.13c D2Client.dll 0x6FB614B0 / 0x6FB61556..0x6FB615A3 (Issue #1512):
  // On a unit hit, record LastCollide when dwFlags & 1 (0x6FB614B2) and apply NextHit state 0x56 (86) for NextDelay frames.
  if (!isWallHit && hitUnit && hitCltCols?.lastCollide) {
    missile.lastCollideUnitKey = hitUnit.key
    ;(missile as any).lastCollideUnitId = hitUnit.id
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
    if (!owner || isUnitDead113c(owner) || isTownLevel(this.areaId)) {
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
          ;(bolt as any).lastCollideUnitId = hitUnit.id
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
          ;(child as any).lastCollideUnitId = hitUnit.id
        }
      }
    }
    missile.pierce = false
  }
  return finalizeImpact()
}

const NON_HOSTILE_MONSTER_CLASS_CACHE = new Map<number, boolean>()

/**
 * The `classId`-only part of {@link isFriendlyOrNonHostileMonsterImpl} (hireling / player-summon HCIdx ranges and the
 * MonStats.txt `Align` / `npc`, MonStats2.txt `isAtt` / `critter` columns). It is a pure function of `classId`, so
 * the answer is computed once per class instead of once per missile, per monster, per tick.
 */
function isNonHostileMonsterClass(classId: number): boolean {
  const cached = NON_HOSTILE_MONSTER_CLASS_CACHE.get(classId)
  if (cached !== undefined) return cached
  const result = computeIsNonHostileMonsterClass(classId)
  NON_HOSTILE_MONSTER_CLASS_CACHE.set(classId, result)
  return result
}

function computeIsNonHostileMonsterClass(classId: number): boolean {
  // Hireling HCIdx (Rogue 271, Desert Merc 338, Iron Wolf 359, Barbarian 560/561)
  if (
    classId === 271 ||
    classId === 338 ||
    classId === 359 ||
    classId === 560 ||
    classId === 561
  ) {
    return true
  }
  // Player summons/totems/sentries (Clay/Blood/Iron/Fire Golem 289..292, Bone Wall/Prison 344, Hydra 351..353,
  // Decoy/Dopplezon 356, Valkyrie 357, Iron Wolf/Necro Skeletons 363..364, Assassin traps/Shadow & Druid pets 410..428)
  if (
    (classId >= 289 && classId <= 292) ||
    classId === 344 ||
    (classId >= 351 && classId <= 353) ||
    classId === 356 ||
    classId === 357 ||
    classId === 363 ||
    classId === 364 ||
    (classId >= 410 && classId <= 428)
  ) {
    return true
  }
  // 1.13c D2Client 0x6FB562A0 / 0x6FB51620 & D2Game sub_6FD0FA00:
  // Non-hostile alignment (MonStats.txt Align != 0), NPC flag (npc == 1), non-attackable
  // units (MonStats2.txt isAtt == 0 / UNITFLAG_CANBEATTACKED == 0), and critters (critter == 1)
  // are never valid hostile missile/skill/melee targets.
  if (Number.isInteger(classId) && classId >= 0 && classId < MONSTATS_113C_ROWS.length) {
    const monRow = MONSTATS_113C_ROWS[classId]
    if (monRow !== undefined) {
      if (monRow.align !== 0 || monRow.npc) return true
      if (
        !hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.ISATT) ||
        hasMonStats2Flag(classId, MONSTATS2_FLAGINDEX.CRITTER)
      ) {
        return true
      }
    }
  }
  return false
}

export function isFriendlyOrNonHostileMonsterImpl(
  this: ClientWorldInternal,
  m: ClientUnit,
  ignoreDead = false,
): boolean {
  if ((!ignoreDead && m.dead) || m.isNpc || m.ownerType === 'player') return true
  if ((m as any).hasOwner === true || (m.ownerId !== undefined && m.ownerId !== 0)) return true
  if (m.states?.has(96) || m.states?.has(53)) return true
  if (this._merc && m.id === this._merc.mercId) return true
  if (this._pets.has(m.id)) return true
  if ((m as { align?: number }).align === 1 || (m as { align?: number }).align === 2) return true
  if ((m as { killable?: boolean }).killable === false) return true
  return isNonHostileMonsterClass(m.classId)
}

export function syncPlayerTownModesImpl(this: ClientWorldInternal): void {
  const inTown = isTownLevel(this.areaId)
  for (const unit of this._units.values()) {
    if (unit.unitType !== 'player') continue
    if (unit.mode === 1 || unit.mode === 5) {
      unit.mode = inTown ? 5 : 1
    } else if (unit.mode === 2 || unit.mode === 6) {
      unit.mode = inTown ? 6 : 2
    }
  }
}

/**
 * Monsters a missile step `(prevX, prevY) -> (x, y)` can possibly collide with, nearest to the step origin first.
 *
 * Equivalent to sorting every monster by distance and testing each one, minus the monsters the #10389 footprint
 * cannot reach from this step (`missileStepMayReachSubtile113c`): the per-missile cost follows the few monsters
 * next to the step instead of every monster of the level.
 */
export function collectMissileStepCollisionCandidates(
  monsters: Iterable<ClientUnit>,
  prevX: number,
  prevY: number,
  x: number,
  y: number,
): ClientUnit[] {
  const candidates: ClientUnit[] = []
  for (const m of monsters) {
    if (missileStepMayReachSubtile113c(prevX, prevY, x, y, m.x, m.y)) candidates.push(m)
  }
  if (candidates.length > 1) {
    candidates.sort((a, b) => Math.hypot(a.x - prevX, a.y - prevY) - Math.hypot(b.x - prevX, b.y - prevY))
  }
  return candidates
}

export function stepMissileUnitImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  isDoubleStepSecondPass = false,
): void {
  const stepMissileRow = CANONICAL_113C_MISSILES[unit.missileKey ?? '']
  const cltRow = missileCltColsByName113c(unit.missileKey ?? '')
  // 1.13c per-frame missile dispatch 0x6fb61af0 (0x6fb61b42..0x6fb61bc9): a missile whose Missiles.txt `Town` flag
  // (dwFlags bit 10) is clear is removed (0x6fb61720) while its OWN room is a town room (#10057), before its CltDoFunc.
  const missileRoomArea =
    this._revealedRooms.size > 0 ? this.resolveAreaFromRevealedRooms(unit.x, unit.y) : 0
  const missileEffectiveArea = missileRoomArea > 0 ? missileRoomArea : this.areaId
  if (cltRow !== undefined && !cltRow.town && isTownLevel(missileEffectiveArea)) {
    this._units.delete(unit.key)
    return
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
    const nextVisTick = ((unit as any)._cltDo43AnimTick ?? 0) + 1
    ;(unit as any)._cltDo43AnimTick = nextVisTick
    const rawF43 = (unit.initialFrame ?? 0) + Math.floor((nextVisTick * animSpeed43) / 16)
    unit.frame = unit.loopAnim === false ? Math.min(totalFrames43 - 1, rawF43) : rawF43 % totalFrames43
    return
  }

  const prevX = unit.x
  const prevY = unit.y
  const prevAgeTicks = unit.ageTicks ?? 0
  const remBeforeStep = Math.max(0, (unit.maxTicks ?? 1) - prevAgeTicks)

  // 1.13c D2Client.dll MISSMODE_CltDo02_GroundDecal (0x6FB63060):
  // Serves 6 rows: #18..21 `blood1/2`/`bigblood1/2`, #76 `sand pile`, #322 `dirt pile`.
  // At end of frame cycle, drops to ground layer (`flags |= 0x10000`) and zeroes velocity.
  // If visible on screen, resets remaining frames to 128 (`0x80`); if off-screen, culls via ClientHitExplode(pUnit, NULL, 0).
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 2) {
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
      return
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[11] (`0x6FB62DC0`, 16 ground-decal rows incl. `corpseexplosion`,
  // `mephistoholedead`, `queendeathsplat1/2`, `grimward*stop`, `andydebrisexplosion3..5`, `tower death`,
  // `vine beast attack/death`, `recycler explosion`):
  // When `D2Common.#10426` (`IsAtEndOfFrameCycle`) returns true, sets `UNITFLAG_DEAD` (`0x10000` -> ground layer),
  // immediately destroys the light map (`missileNoLight = true`), and RETURNS WITHOUT calling CltDo[1] so the final
  // frame persists as a static ground decal until room unload.
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 11) {
    if (isMissileAtEndOfFrameCycle113c(unit)) {
      unit.flags = ((unit.flags ?? 0) | 0x10000) >>> 0
      unit.missileNoLight = true
      const lastFrame = Math.max(0, (unit.totalFrames ?? 1) - 1)
      setMissileFrameAcc256(unit, lastFrame << 8, unit.totalFrames ?? 1)
      return
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[59] (`0x6FB61CC0`, `#570..573 world stone chip 1..4`):
  // Computes `nMinZ = -TargetX`, `nMaxZ = TargetY`, `nPosZ = traj ? (traj->z >> 11) : 0` (`0x6FB61CEE`);
  // removes immediately if outside bounds.
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 59) {
    const nMinZ = -(unit.cltCountdown ?? 0)
    const nMaxZ = unit.cltCountdownY ?? 0
    const nPosZ = unit.traj3d !== undefined ? unit.traj3d.z >> 11 : 0
    if (nPosZ < nMinZ || nPosZ > nMaxZ) {
      this._units.delete(unit.key)
      return
    }
  }

  // 1.13c D2Client.dll MissCltDoFunc[41] (`0x6FB624A0`, `#377 hfspirit1`):
  // Runs BEFORE CltDo[1] Z-step and frame advance: at elapsed == 8 zeroes traj ax/ay, sets az = 0x100, and halves
  // animSpeed (`sar 1`); at elapsed == 35 doubles animSpeed (`shl 1`).
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 41) {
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
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 5) {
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
  if (!isDoubleStepSecondPass && isHurricaneOrbit && prevAgeTicks % 2 === 0) {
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
  if (!isDoubleStepSecondPass && (cltRow?.pCltDoFunc === 58 || unit.missileKey === 'royalstrikechaosice')) {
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
    !isDoubleStepSecondPass &&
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
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 66) {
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
      return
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
    return
  }

  // 1.13c D2Client.dll MissCltDoFunc[16] (`0x6FB68AA0`, `diabwallmaker` #179):
  // Runs BEFORE CltDo[1]: destroys if `CltSubMissile1 < 0` or `!owner`; checks `D2Common.#10203` (`_cltNewSubtile`);
  // rolls `RAND(4)` (`0x6FB68B20..0x6FB68B37`) and sets `noLight: true` (`flags = 0x4021`) whenever `RAND(4) !== 0`.
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 16) {
    const sub1Id = cltRow.cltSubMissile[0]
    const ownerUnit =
      unit.ownerType !== undefined && unit.ownerId !== undefined
        ? this.getUnit(unit.ownerType, unit.ownerId)
        : undefined
    if (sub1Id < 0 || !ownerUnit) {
      this._units.delete(unit.key)
      return
    }
    if (Boolean((unit as any)._cltNewSubtile)) {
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
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 49) {
    const sub1Id = cltRow.cltSubMissile[0]
    if (sub1Id < 0) {
      this._units.delete(unit.key)
      return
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
  if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 3) {
    const enteredPrev = Boolean((unit as any)._cltNewSubtile)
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
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 8) {
    // 1.13c D2Client.dll MissCltDoFunc[8] (`0x6FB691C0`, all 16 pCltDoFunc === 8 rows):
    // Runs BEFORE CltDo[1] using prior-step `_cltNewSubtile` (`#10203`), integer `(Math.floor(prevX), Math.floor(prevY))`,
    // inherited `skillLevel` (`#11029`), `flags = 0x1`, and `0x6FB60F40` sub-init (altitude jitter, random frame, locked dir).
    if (stepCltDo8Trail.call(this, unit, cltRow, prevX, prevY, prevAgeTicks)) return
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 22) {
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
      if (subKey && Boolean((unit as any)._cltNewSubtile)) {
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
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 44) {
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
      return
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
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 57) {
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
    const tgt = resolveOwnerTargetCoords0x6FB51340(this, ownerUnit)
    if (!tgt) {
      const animSpeed57 = Math.max(1, unit.animSpeed ?? 16) << 4
      const totalF57 = Math.max(1, unit.totalFrames ?? 1)
      let acc57 = getMissileFrameAcc256(unit) + animSpeed57
      if (acc57 >= (totalF57 << 8)) acc57 -= totalF57 << 8
      setMissileFrameAcc256(unit, acc57, totalF57)
      return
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
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 15) {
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
      return
    }
    const p1 = Math.max(1, cltRow.cltParam[0] || stepMissileRow?.cltParam1 || 3)
    const p2 = Math.max(1, cltRow.cltParam[1] || stepMissileRow?.cltParam2 || 20)
    const p3 = cltRow.cltParam[2] > 0 ? cltRow.cltParam[2] : (stepMissileRow?.cltParam3 ?? 5) || 5
    const p4 = cltRow.cltParam[3] > 0 ? cltRow.cltParam[3] : (stepMissileRow?.cltParam4 ?? 20)
    const p5 = Math.max(1, cltRow.cltParam[4] > 0 ? cltRow.cltParam[4] : 2)
    const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
    const tx =
      unit.cltCountdown ??
      ((unit as any).spiderTrailActive === false ? 0 : curSpeed > 0 ? 1 : 0)
    if (tx <= -p2) {
      this._units.delete(unit.key)
      return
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
          ;(trail as any).spiderTrailActive = false
        }
      }
    }
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 6) {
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
        Boolean((unit as any)._cltNewSubtile),
      )
    ) {
      return
    }
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 47) {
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
        Boolean((unit as any)._cltNewSubtile),
      )
    ) {
      return
    }
  } else if (!isDoubleStepSecondPass && cltRow !== undefined && cltRow.pCltDoFunc === 52) {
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
      return
    }
    if (Boolean((unit as any)._cltNewSubtile)) {
      let perpDx =
        unit.cltCountdown !== undefined ? unit.cltCountdown : Number((unit as any).perpDx)
      let perpDy =
        unit.cltCountdownY !== undefined ? unit.cltCountdownY : Number((unit as any).perpDy)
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
  const isMoving =
    vx !== 0 || vy !== 0 || unit.missileKey === 'blessedhammer' || isMeteor3D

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
  if (traj3d !== undefined) {
    unit.altitude = stepTraj3dZ(traj3d)
    if (traj3d.stopped && traj3d.explodeOnStop) {
      this.triggerMissileImpact(unit, unit.x, unit.y, true)
      const expSoundEntry = getMissileSoundEntry113c(
        unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
      )
      if (expSoundEntry && expSoundEntry.travelSound > 0) {
        this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
      }
      this._units.delete(unit.key)
      return
    }
  }

  if (isMoving) {
    if (isMeteor3D) {
      // 1.13c D2Client.dll UNIT_Step3DTrajectory (0x6fb77fb0) & D2Common_10132 (0x6fd9db40):
      // Step xOffset (+slideRate sub-units/tick = +15/32 sub-tiles/tick) and zOffset (-fallRate px/tick)
      // continuously over descentFrames (59) until landing at (targetX, targetY) with altitude = 0.
      const destX = unit.targetX ?? unit.originX ?? unit.x
      const destY = unit.targetY ?? unit.originY ?? unit.y
      if (traj3d !== undefined && traj3d.x !== undefined) {
        unit.vx = (traj3d.vx ?? (15 << TRAJ_FIXED_SHIFT)) / (1 << TRAJ_FIXED_SHIFT) / 32
        unit.vy = 0
        unit.x = destX + (traj3d.x >> TRAJ_FIXED_SHIFT) / 32
        unit.y = destY
      } else {
        const nextTick = (unit.ageTicks ?? 0) + 1
        const descentTicks = Math.max(1, (unit.maxTicks ?? 60) - 1)
        const rem = Math.max(0, descentTicks - nextTick)
        unit.vx = 15 / 32
        unit.vy = 0
        unit.x = destX - (15 * rem) / 32
        unit.y = destY
        unit.altitude = 25 * rem
      }
    } else if (unit.pathWaypoints && unit.pathWaypoints.length > 0) {
      const waypoints = unit.pathWaypoints
      if (unit.pathType === 0x0a || unit.pathType === 0x0e) {
        // 1.13c D2Common.dll `0x6FD5E2D9` -> `0x6FD5CEB0` (accel) -> `0x6FD5D0A0` (single-waypoint clamp) ->
        // `0x6FD5DC80` (`PATH_Stop` on completion) for `PATHTYPE_CHARGEDBOLT` (0x0A) & `PATHTYPE_BLESSEDHAMMER` (0x0E).
        applyMissilePathAccel0x6FD5CEB0(unit, stepMissileRow?.maxVel)
        const speed =
          Math.hypot(unit.vx ?? 0, unit.vy ?? 0) ||
          ((unit.dwVelocity ?? 0) > 0 ? (16 * unit.dwVelocity!) / 65536 : 0)
        const idx = unit.pathWaypointIndex ?? 0
        if (idx >= waypoints.length || speed <= 1e-6) {
          unit.vx = 0
          unit.vy = 0
        } else {
          const wp = waypoints[idx]!
          const wpDx = wp.x - unit.x
          const wpDy = wp.y - unit.y
          const wpDist = Math.hypot(wpDx, wpDy)
          const stepVx = wpDist > 1e-5 ? (wpDx / wpDist) * speed : 0
          const stepVy = wpDist > 1e-5 ? (wpDy / wpDist) * speed : 0
          const maxAxis = Math.max(Math.abs(stepVx), Math.abs(stepVy))
          if (Math.abs(wpDx) <= maxAxis && Math.abs(wpDy) <= maxAxis) {
            unit.x = wp.x
            unit.y = wp.y
            const nextIdx = idx + 1
            unit.pathWaypointIndex = nextIdx
            if (nextIdx < waypoints.length) {
              const nextWp = waypoints[nextIdx]!
              const nextDx = nextWp.x - unit.x
              const nextDy = nextWp.y - unit.y
              const nextDist = Math.hypot(nextDx, nextDy)
              if (nextDist > 1e-5) {
                unit.vx = (nextDx / nextDist) * speed
                unit.vy = (nextDy / nextDist) * speed
              }
            } else {
              unit.vx = 0
              unit.vy = 0
            }
          } else {
            unit.vx = stepVx
            unit.vy = stepVy
            unit.x += stepVx
            unit.y += stepVy
          }
        }
      } else {
        // Sinuous / legacy waypoint path (e.g. `0x6FAF0200` `royalstrikechainlightning`).
        const speed = Math.hypot(vx, vy) || 0.5625
        let remaining = speed
        let idx = unit.pathWaypointIndex ?? 0
        while (remaining > 1e-5 && idx < waypoints.length) {
          const wp = waypoints[idx]!
          const wpDx = wp.x - unit.x
          const wpDy = wp.y - unit.y
          const wpDist = Math.hypot(wpDx, wpDy)
          if (wpDist <= remaining) {
            unit.x = wp.x
            unit.y = wp.y
            remaining -= wpDist
            idx++
            unit.pathWaypointIndex = idx
            if (idx < waypoints.length) {
              const nextWp = waypoints[idx]!
              const nextDx = nextWp.x - unit.x
              const nextDy = nextWp.y - unit.y
              const nextDist = Math.hypot(nextDx, nextDy)
              if (nextDist > 1e-5) {
                unit.vx = (nextDx / nextDist) * speed
                unit.vy = (nextDy / nextDist) * speed
              }
            }
          } else {
            const inv = 1 / wpDist
            unit.vx = wpDx * inv * speed
            unit.vy = wpDy * inv * speed
            unit.x += wpDx * inv * remaining
            unit.y += wpDy * inv * remaining
            remaining = 0
          }
        }
        if (remaining > 1e-5) {
          const len = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
          if (len > 1e-5) {
            unit.x += ((unit.vx ?? 0) / len) * remaining
            unit.y += ((unit.vy ?? 0) / len) * remaining
          }
        }
      }
    } else {
      if (
        !isDoubleStepSecondPass &&
        (cltRow?.pCltDoFunc === 7 ||
          unit.missileKey === 'guidedarrow' ||
          unit.missileKey === 'bonespirit' ||
          unit.missileKey === 'monbonespirit')
      ) {
        // 1.13c D2Client.dll MISSMODE_CltDo07 (0x6FB62EB0):
        // Missiles.txt #86 `guidedarrow`, #193 `bonespirit`, #329 `monbonespirit`.
        // - Removes missile if in town (0x6FB62F0B).
        // - ONLY when locked (`TargetX & 1`): confirms target is alive and hostile to owner (clears if not);
        //   every `CltParam1 > 0 ? CltParam1 : 5` elapsed frames repaths ONLY when footprint distance satisfies
        //   strict `3 < dist < 25` (`shouldCltDo07Repath113c`: [4..24], no `<= 3` bypass and no unlocked mid-flight scan;
        //   target acquisition occurs only in CltHit[13] 0x6FB61350 -> 0x6FB61270 at ground-seek range end).
        if (isTownLevel(this.areaId)) {
          this._units.delete(unit.key)
          return
        }
        const homingFlags = unit.cltCountdown ?? (unit.homingTarget !== undefined ? 1 : 0)
        if ((homingFlags & 1) !== 0 && unit.homingTarget !== undefined) {
          const target = this.getUnit(unit.homingTarget.unitType, unit.homingTarget.id) as
            | ClientUnit
            | undefined
          const isValidHostileTarget = (cand: ClientUnit | undefined): cand is ClientUnit => {
            if (isUnitDead113c(cand)) return false
            if (unit.ownerType === 'monster') {
              return (
                cand!.unitType === 'player' ||
                Boolean(this._merc && cand!.id === this._merc.mercId) ||
                this._pets.has(cand!.id) ||
                cand!.ownerType === 'player' ||
                isAlliedCombatMonster113c(this, cand!)
              )
            }
            if (cand!.unitType === 'player') {
              const ownerId = unit.ownerId ?? this.selfId
              return (
                ownerId !== undefined &&
                ownerId !== cand!.id &&
                typeof this.testPlayerRelationBit === 'function' &&
                this.testPlayerRelationBit(ownerId, cand!.id, 0x08)
              )
            }
            return cand!.unitType === 'monster' && !this.isFriendlyOrNonHostileMonster(cand!)
          }
          if (!isValidHostileTarget(target)) {
            unit.homingTarget = undefined
          } else {
            const repathInterval =
              (cltRow?.cltParam[0] ?? stepMissileRow?.cltParam1 ?? 0) > 0
                ? (cltRow?.cltParam[0] ?? stepMissileRow!.cltParam1!)
                : BONESPIRIT_CLT_PARAM1_113C
            const mSize = cltRow?.size ?? BONESPIRIT_SIZE_113C
            const targetSize =
              target.unitType === 'monster'
                ? getMonsterSizeXByHcIdx(target.classId)
                : target.unitType === 'player'
                  ? 2
                  : 0
            const distance = unitDistance113c(unit.x, unit.y, mSize, target.x, target.y, targetSize)
            if (shouldCltDo07Repath113c(prevAgeTicks, repathInterval, distance)) {
              const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
              const dx = target.x - unit.x
              const dy = target.y - unit.y
              const dist = Math.hypot(dx, dy)
              if (curSpeed > 0 && dist > 1e-5) {
                unit.vx = (dx / dist) * curSpeed
                unit.vy = (dy / dist) * curSpeed
                unit.direction = dir64FromPoints(unit.x, unit.y, target.x, target.y, unit.direction)
              }
            }
          }
        }
      }
      if (!isDoubleStepSecondPass && unit.missileKey === 'frozenorbnova') {
        // 1.13c D2Client.dll MISSMODE_CltDo20_FrozenOrbNova (0x6FB629B0):
        // Checks ELAPSED frames (#10985): while `elapsed < CltParam1 (6)` and `elapsed % CltParam2 (2) === 0`
        // (i.e. ticks 0, 2, 4 at launch), rotates integer (TargetX, TargetY) seeded by CltHit[30] via
        // `nx = trunc((tx - ty) / 2)`, `ny = trunc((tx + ty) / 2)`, steers path, and stores `(nx, ny)` back.
        const cltParam1 = cltRow?.cltParam[0] ?? stepMissileRow?.cltParam1 ?? 6
        const cltParam2 = Math.max(1, cltRow?.cltParam[1] ?? stepMissileRow?.cltParam2 ?? 2)
        if (prevAgeTicks < cltParam1 && prevAgeTicks % cltParam2 === 0) {
          let tx = unit.cltCountdown
          let ty = unit.cltCountdownY
          if (tx === undefined || ty === undefined) {
            tx = Math.round(((unit.targetX ?? unit.x) - unit.x) || (unit.vx ?? 0) * 10)
            ty = Math.round(((unit.targetY ?? unit.y) - unit.y) || (unit.vy ?? 0) * 10)
          }
          const nx = Math.trunc((tx - ty) / 2)
          const ny = Math.trunc((tx + ty) / 2)
          unit.cltCountdown = nx
          unit.cltCountdownY = ny
          const curSpeed = Math.hypot(unit.vx ?? 0, unit.vy ?? 0)
          const nLen = Math.hypot(nx, ny)
          if (curSpeed > 0 && nLen > 1e-5) {
            unit.vx = (nx / nLen) * curSpeed
            unit.vy = (ny / nLen) * curSpeed
            unit.direction = dir64FromPoints(0, 0, nx, ny, unit.direction)
          }
        }
      }
      applyMissilePathAccel0x6FD5CEB0(unit, stepMissileRow?.maxVel)
      unit.x += unit.vx ?? 0
      unit.y += unit.vy ?? 0
      if (traj3d !== undefined) {
        // altitude already stepped above
      } else if ((unit as any).lobPeakAltitude !== undefined && (unit.maxTicks ?? 0) > 0) {
        const nextAge = (unit.ageTicks ?? 0) + 1
        const t = Math.min(1, Math.max(0, nextAge / unit.maxTicks!))
        unit.altitude = Math.round(4 * (unit as any).lobPeakAltitude * t * (1 - t))
      } else if (unit.verticalDescentPerTick !== undefined && unit.verticalDescentPerTick !== 0) {
        unit.altitude = Math.max(0, (unit.altitude ?? 0) - unit.verticalDescentPerTick)
      } else if (
        unit.altitude !== undefined &&
        unit.altitude > 0 &&
        unit.missileKey !== 'lightninghit' &&
        unit.missileKey !== 'brdeathlightningbolt' &&
        unit.missileKey !== 'brdeathlightninghit'
      ) {
        const startAlt =
          unit.missileKey?.startsWith('blizzard') || unit.missileKey?.startsWith('monbliz')
            ? 120
            : 240
        const progress = Math.min(
          1,
          ((unit.ageTicks ?? 0) + 1) / Math.max(1, unit.maxTicks ?? 1),
        )
        unit.altitude = Math.max(0, Math.round(startAlt * (1 - progress)))
      }
    }
    if (unit.fixedDirection !== true && ((unit.vx ?? 0) !== 0 || (unit.vy ?? 0) !== 0)) {
      unit.direction = dir64FromPoints(0, 0, unit.vx ?? 0, unit.vy ?? 0, unit.direction)
    }
    const mSoundEntry = getMissileSoundEntry113c(
      unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
    )
    if (mSoundEntry && mSoundEntry.travelSound > 0) {
      this.pushSoundRequest({
        kind: 'missile-tick',
        entityId: unit.id,
        x: unit.x,
        y: unit.y,
      })
    }
  } else if (!isMeteor3D && traj3d === undefined && (unit as any).lobPeakAltitude === undefined && unit.altitude !== undefined) {
    if (unit.verticalDescentPerTick !== undefined && unit.verticalDescentPerTick !== 0) {
      // 1.13c D2Client CltDoFunc 22 (0x6fb627a0) / CltStFunc 44 (0x6fb07540): zOffset steps by verticalDescentPerTick
      unit.altitude = Math.max(0, unit.altitude - unit.verticalDescentPerTick)
    } else if (
      unit.altitude > 0 &&
      unit.missileKey !== 'lightninghit' &&
      unit.missileKey !== 'brdeathlightningbolt' &&
      unit.missileKey !== 'brdeathlightninghit'
    ) {
      // Purely vertical falling missiles (e.g. 1.13c blizzard1..4 / monbliz1..4 with vel=0, range=9)
      const startAlt =
        unit.missileKey?.startsWith('blizzard') || unit.missileKey?.startsWith('monbliz')
          ? 120
          : 240
      const progress = Math.min(
        1,
        ((unit.ageTicks ?? 0) + 1) / Math.max(1, unit.maxTicks ?? 1),
      )
      unit.altitude = Math.max(0, Math.round(startAlt * (1 - progress)))
    }
  }

  unit.ageTicks = (unit.ageTicks ?? 0) + 1
  if (!isDoubleStepSecondPass) {
    ;(unit as any)._cltNewSubtile = pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y)
  }
  if ((unit as any).lobPeakAltitude !== undefined && (unit.maxTicks ?? 0) > 0) {
    const t = Math.min(1, Math.max(0, unit.ageTicks / unit.maxTicks!))
    unit.altitude = Math.round(4 * (unit as any).lobPeakAltitude * t * (1 - t))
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
      (srcOwner as any).inTown === true ||
      isTownLevel(ownerArea) ||
      isTownLevel(this.areaId)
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

  if (
    unit.missileKey === 'cursecenter' ||
    unit.missileKey === 'mindblast center' ||
    missileCltColsByName113c(unit.missileKey ?? '')?.pCltDoFunc === 17
  ) {
    // 1.13c MISSMODE_CltDo17_CurseCenter (0x6fb6bb40): scatter waves on elapsed % 3 === 0 while elapsed < CltParam1
    // (CltParam1 = 7 for cursecenter -> 0/3/6; CltParam1 = 10 for mindblast center -> 0/3/6/9).
    // Missing sub-missile (after CltSubMissile1 fallback) or radius <= 0 removes client-side (0x6fb61720).
    if (!(prevAgeTicks === 0 && (unit as any).curseCenterWave0Spawned)) {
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
        return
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

  // 1.13c Quest FX & Boss Death FX missile CltDoFunc callbacks (Issues #872, #873)
  if (unit.missileKey === 'denofevillight') {
    // 1.13c MISSMODE_CltDo23 (0x6fb62980): if remaining ticks < 100, extend lifetime by +500
    if ((unit.maxTicks ?? 300) - unit.ageTicks < 100) {
      unit.maxTicks = unit.ageTicks + 500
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
        if (!this.isSubTileMissileBlocked(bx, by, 4)) {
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
  } else if (unit.missileKey === 'mephistodeathcontrol') {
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
        this.isSubTileMissileBlocked(tx, ty, 4),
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
        return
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
      ;(unit as any).cltDo46PerpDx = pdx
      ;(unit as any).cltDo46PerpDy = pdy
    }
    if (pathEnteredNewSubtile(prevX, prevY, unit.x, unit.y)) {
      const subId = cltRow.cltSubMissile[0]
      const subKey = subId >= 0 ? MISSILE_CLASS_ID_TO_KEY[subId] : undefined
      if (subKey) {
        const rawPdx = (unit as any).cltDo46PerpDx
        const rawPdy = (unit as any).cltDo46PerpDy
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
      return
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
      return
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
      return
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
      return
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
      return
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
      return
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
  } // end if (!isDoubleStepSecondPass)

  // Wall / obstacle collision check along the step segment (only for ground-level flying projectiles)
  // 1.13c D2Client.dll 0x6FB81340 / D2Common.dll 0x6FD80F80 -> 0x6FD5D420 -> 0x6FD5D580 -> 0x6FD9CE00:
  // Check COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR (0x0804) for flying missiles (CollideType 1, 3, 6),
  // 0x0805 for floor-hugging missiles (CollideType 8), or 0 for CollideType 0, testing the missile's
  // Missiles.txt Size footprint (1, 2, or 3) whenever a halved sub-tile ray step crosses into a new sub-tile.
  // Gated on `isActive` (`0x6FB618EF`: Activate freezes wall & unit collision).
  const missileCollideType = getMissileCollideType113c(unit.missileKey)
  const missileSize = cltRow?.size ?? 0
  if (
    isActive &&
    isMoving &&
    !isMeteor3D &&
    !isQuestFxController &&
    (unit.traj3d === undefined || unit.traj3d.bounce === true) &&
    (unit as any).lobPeakAltitude === undefined &&
    ((unit.altitude ?? 0) <= 0 || unit.traj3d?.bounce === true) &&
    missileCollideType !== 0
  ) {
    const rayPoints = stepMissileSubtileRay113c(prevX, prevY, unit.x, unit.y, 1)
    for (let i = 1; i < rayPoints.length; i++) {
      const prevPt = rayPoints[i - 1]!
      const pt = rayPoints[i]!
      const sx = pt.x
      const sy = pt.y
      const enteredNewSubtile = pathEnteredNewSubtile(prevPt.x, prevPt.y, sx, sy)
      if (
        this.isSubTileMissileBlocked(
          sx,
          sy,
          missileCollideType,
          enteredNewSubtile ? Math.max(1, missileSize) : 1,
        )
      ) {
        unit.x = sx
        unit.y = sy
        const wallAccepted = this.triggerMissileImpact(unit, unit.x, unit.y, true)
        if (wallAccepted) {
          const wallSoundEntry = getMissileSoundEntry113c(
            unit.classId > 0 ? unit.classId : (unit.missileKey ?? ''),
          )
          if (wallSoundEntry && wallSoundEntry.travelSound > 0) {
            this.pushSoundRequest({ kind: 'missile-destroy', entityId: unit.id })
          }
          this._units.delete(unit.key)
        } else {
          // 1.13c D2Common.#10202 PATH_Step: stay on the unblocked pre-step position rather than
          // advancing onto the blocked wall cell (prevents ground-seek CltHit[13] tunneling through walls).
          unit.x = prevX
          unit.y = prevY
          ;(unit as any)._cltNewSubtile = false
        }
        return
      }
    }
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
    missileCollideType !== 6 &&
    (isMoving || Boolean(stepMissileRow?.progOverlay && stepMissileRow?.nextHit)) &&
    !isMeteor3D &&
    !isQuestFxController &&
    (unit.traj3d === undefined || unit.traj3d.bounce === true) &&
    (unit as any).lobPeakAltitude === undefined &&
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
    // 1.13c unit collision is the D2Common #10389 footprint (0x6fdcf6a0) of Missiles.txt Size against the target's
    // sub-tile SizeX at each sub-tile of the step (missile-size-footprint-113c.ts), shared with the server (#1502).
    const hitsTarget = (target: ClientUnit): boolean =>
      checkMissileSubtileRayFootprintOverlap113c(prevX, prevY, unit.x, unit.y, target.x, target.y, missileSize, this.getUnitSizeX(target))
    const canHitUnit113c = (target: ClientUnit, isFriendly: boolean) => {
      if (
        cltRow?.lastCollide &&
        unit.lastCollideUnitKey !== undefined &&
        target.key !== undefined &&
        unit.lastCollideUnitKey === target.key
      ) {
        return {
          canCollide: false,
          applyNextDelayFrames: 0,
          recordLastCollide: true,
          destroyOnUnitHit: false,
        }
      }
      return evaluateMissileUnitHit113c(cltRow, {
        ageTicks: prevAgeTicks,
        isFriendlyTarget: isFriendly,
        targetHasNextDelayState: target.states.has(NEXT_DELAY_STATE_ID_113C),
        lastCollideUnitId:
          unit.lastCollideUnitKey !== undefined
            ? target.key !== undefined && unit.lastCollideUnitKey === target.key
              ? target.id
              : undefined
            : (unit as any).lastCollideUnitId,
        targetUnitId: target.id,
      })
    }
    const consumePierceOrKillOnUnitHit = (
      hitX: number | undefined,
      hitY: number | undefined,
      destroyOnUnitHit: boolean,
    ): boolean => {
      // 1.13c D2Client.dll 0x6FB61696: when CollideKill == 0 on a unit hit, keep missile alive!
      if (!destroyOnUnitHit) {
        return false
      }
      if (unit.pierceRemaining !== undefined) {
        unit.pierceCount = (unit.pierceCount ?? 0) + 1
        if (unit.pierceRemaining > 0 && unit.pierceCount <= 4) {
          unit.pierceRemaining -= 1
          if (unit.pierceRemaining <= 0) {
            unit.pierce = false
          }
          return false
        }
        unit.pierceRemaining = 0
        unit.pierce = false
        this._units.delete(unit.key)
        return true
      }
      if (!unit.pierce) {
        this._units.delete(unit.key)
        return true
      }
      return false
    }
    let hitResolvedThisTick = false
    if (effHitFunc === 40) {
      // 1.13c D2Client.dll MissCltHitFunc[40] (`0x6FB60570`, `healingbolt` #357, CollideFriend=1):
      // 0x6FB61000 accepts living non-self units; 0x6FB60570 returns 1 on !owner, 0 on non-player owner or
      // non-monster target, and 1 on player-owned monsters (ownerType/ownerId, _pets, or _merc).
      for (const target of this._units.playerAndMonsterUnits()) {
        if (isUnitDead113c(target)) continue
        if (target.unitType === unit.ownerType && target.id === unit.ownerId) continue
        if (!evaluateCltHit40HealingBolt113c(this, unit, target)) continue
        const hitEval = canHitUnit113c(target, true)
        if (!hitEval.canCollide) continue
        if (hitsTarget(target)) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted) {
            unit.hitUnitIds?.add(target.id)
            hitResolvedThisTick = true
          }
          if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
            return
          }
          if (hitResolvedThisTick) break
        }
      }
    } else if (missileCollideType !== 1 && (effHitFunc === 9 || stepMissileRow?.collideFriend || cltRow?.collideFriend)) {
      for (const target of this._units.playerAndMonsterUnits()) {
        if (isUnitDead113c(target)) continue
        if (target.unitType === unit.ownerType && target.id === unit.ownerId) continue
        if (!isFriendlyTargetForMissile113c(this, unit, target)) continue
        const hitEval = canHitUnit113c(target, true)
        if (!hitEval.canCollide) continue
        if (hitsTarget(target)) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            unit.hitUnitIds?.add(target.id)
            hitResolvedThisTick = true
          }
          if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
            return
          }
          // 1.13c D2Client.dll 0x6FB61A0B..0x6FB61AC5: CltDo[1] handles at most ONE unit collision per tick.
          if (hitResolvedThisTick) break
        }
      }
    }
    if (!hitResolvedThisTick && missileCollideType === 1 && effHitFunc !== 40) {
      // 1.13c D2Client.dll MissileCltCollideFuncs[1] (`0x6FB61200`, mask `0x84`):
      // 6 rows: `spidergoolay` (#143), `arcanelightningbolt` (#279), `desertfireball` (#283),
      // `catapult spike on ground` (#413), `catapult spike explosion` (#414), `pantherjav5` (#658).
      // - UNIT_MONSTER: collides ONLY when alignment == 2 (good / player-allied: merc, _pets,
      //   ownerType === 'player', or allied combat monster); NEVER evil monsters, even when CollideFriend=1.
      // - UNIT_PLAYER: delegates to 0x6FB61000 (living; hostile to owner, monster-owned/ownerless, or CollideFriend=1
      //   at `0x6FB61058..0x6FB61060`).
      const seenKeys = new Set<string>()
      const type1Targets: ClientUnit[] = []
      const ownerPlayerId = unit.ownerType === 'player' ? (unit.ownerId ?? this.selfId) : undefined
      const allowFriendlyPlayer = Boolean(stepMissileRow?.collideFriend || cltRow?.collideFriend)
      for (const p of this._units.playerUnits()) {
        if (isUnitDead113c(p) || seenKeys.has(p.key)) continue
        if (ownerPlayerId !== undefined) {
          if (p.id === ownerPlayerId) continue
          if (!allowFriendlyPlayer) {
            const isHostile =
              typeof this.testPlayerRelationBit === 'function' &&
              this.testPlayerRelationBit(ownerPlayerId, p.id, 0x08)
            if (!isHostile) continue
          }
        }
        seenKeys.add(p.key)
        type1Targets.push(p)
      }
      for (const m of this._monsters.values()) {
        if (isUnitDead113c(m) || seenKeys.has(m.key)) continue
        if (
          (this._merc && m.id === this._merc.mercId) ||
          this._pets.has(m.id) ||
          m.ownerType === 'player' ||
          isAlliedCombatMonster113c(this, m)
        ) {
          seenKeys.add(m.key)
          type1Targets.push(m)
        }
      }
      for (const target of type1Targets) {
        const hitEval = canHitUnit113c(target, false)
        if (!hitEval.canCollide) continue
        if (hitsTarget(target)) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            unit.hitUnitIds?.add(target.id)
            hitResolvedThisTick = true
          }
          if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
            return
          }
          if (hitResolvedThisTick) break
        }
      }
    } else if (!hitResolvedThisTick && unit.ownerType === 'monster' && effHitFunc !== 40) {
      // 1.13c D2Client.dll 0x6FB611D0 -> 0x6FB61000: monster-owned missiles collide with players,
      // hireling merc, ALL player summons/pets (`_pets`, `ownerType === 'player'`), and allied combat monsters.
      const seenKeys = new Set<string>()
      const monsterTargets: ClientUnit[] = []
      for (const p of this._units.playerUnits()) {
        if (!isUnitDead113c(p) && !seenKeys.has(p.key)) {
          seenKeys.add(p.key)
          monsterTargets.push(p)
        }
      }
      for (const m of this._monsters.values()) {
        if (isUnitDead113c(m) || seenKeys.has(m.key)) continue
        if (
          (this._merc && m.id === this._merc.mercId) ||
          this._pets.has(m.id) ||
          m.ownerType === 'player' ||
          isAlliedCombatMonster113c(this, m)
        ) {
          seenKeys.add(m.key)
          monsterTargets.push(m)
        }
      }
      for (const target of monsterTargets) {
        const hitEval = canHitUnit113c(target, false)
        if (!hitEval.canCollide) continue
        if (hitsTarget(target)) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            unit.hitUnitIds?.add(target.id)
            hitResolvedThisTick = true
          }
          if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
            return
          }
          if (hitResolvedThisTick) break
        }
      }
    } else if (!hitResolvedThisTick && effHitFunc !== 40) {
      // Broad phase: only monsters whose sub-tile lies in the step segment's sub-tile box grown by the largest
      // #10389 footprint reach can pass `hitsTarget`; the survivors keep the nearest-first order of the full sort.
      const candidates = collectMissileStepCollisionCandidates(this._monsters.values(), prevX, prevY, unit.x, unit.y)
      for (const target of candidates) {
        // 1.13c D2Client.dll 0x6FB61005..0x6FB61021: strictly reject dead/corpse targets (no 600ms grace window).
        if (isUnitDead113c(target)) continue
        if (this._merc && target.id === this._merc.mercId) continue
        if (this._pets.has(target.id) || target.ownerType === 'player') continue
        if (this.isFriendlyOrNonHostileMonster(target, true)) continue
        const hitEval = canHitUnit113c(target, false)
        if (!hitEval.canCollide) continue
        if (hitsTarget(target)) {
          const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
          if (accepted || effHitFunc === 24) {
            unit.hitUnitIds?.add(target.id)
            hitResolvedThisTick = true
          }
          if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
            return
          }
          if (hitResolvedThisTick) break
        }
      }
      // 1.13c D2Client.dll 0x6FB611D0 -> 0x6FB61000 (`AreUnitsHostile`): also collide with hostile PvP players.
      if (!hitResolvedThisTick && typeof this.testPlayerRelationBit === 'function') {
        const ownerPlayerId = unit.ownerId ?? this.selfId
        if (ownerPlayerId !== undefined) {
          for (const target of this._units.playerUnits()) {
            if (target.id === ownerPlayerId || isUnitDead113c(target)) continue
            if (!this.testPlayerRelationBit(ownerPlayerId, target.id, 0x08)) continue
            const hitEval = canHitUnit113c(target, false)
            if (!hitEval.canCollide) continue
            if (hitsTarget(target)) {
              const accepted = this.triggerMissileImpact(unit, target.x, target.y, false, target)
              if (accepted || effHitFunc === 24) {
                unit.hitUnitIds?.add(target.id)
                hitResolvedThisTick = true
              }
              if (accepted && consumePierceOrKillOnUnitHit(target.x, target.y, hitEval.destroyOnUnitHit)) {
                return
              }
              if (hitResolvedThisTick) break
            }
          }
        }
      }
    }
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

export function expireCastStatesImpl(this: ClientWorldInternal, nowMs?: number, dtMs = 0): void {
  const safeDt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0)
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    if (!this._clockExplicit) {
      for (const unit of this._units.values()) {
        if (unit.castState && nowMs < unit.castState.startedAtMs) {
          const elapsed = unit.castState.elapsedMs ?? 0
          const duration =
            unit.castState.durationMs ??
            Math.max(40, unit.castState.untilMs - unit.castState.startedAtMs)
          unit.castState.startedAtMs = nowMs - elapsed
          unit.castState.untilMs = unit.castState.startedAtMs + duration
        }
        if (unit.modeStartedAtMs !== undefined && nowMs < unit.modeStartedAtMs) {
          const elapsed = unit.modeElapsedMs ?? 0
          const duration =
            unit.modeDurationMs ??
            (unit.modeUntilMs !== undefined ? Math.max(40, unit.modeUntilMs - unit.modeStartedAtMs) : 0)
          unit.modeStartedAtMs = nowMs - elapsed
          if (unit.animStartedAtMs !== undefined && nowMs < unit.animStartedAtMs) {
            unit.animStartedAtMs = unit.modeStartedAtMs
          }
          if (unit.modeUntilMs !== undefined) {
            unit.modeUntilMs = unit.modeStartedAtMs + duration
          }
        }
      }
    }
    this._clockMs = nowMs
    this._clockExplicit = true
  } else if (safeDt > 0 && this._clockMs !== null) {
    this._clockMs += safeDt
  }

  const effNow = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : this._clockMs

  for (const unit of this._units.values()) {
    if (unit.castState) {
      if (safeDt > 0) {
        unit.castState.elapsedMs = (unit.castState.elapsedMs ?? 0) + safeDt
      }
      {
        const clockElapsed =
          effNow !== null && effNow >= unit.castState.startedAtMs
            ? effNow - unit.castState.startedAtMs
            : 0
        advanceCltDo16JabSeqEvents0x6FAC4F40(
          this,
          unit,
          Math.max(unit.castState.elapsedMs ?? 0, clockElapsed),
        )
      }
      // Action-frame missile trigger (1.13c AnimData frame events): fire the
      // cast's missiles once the animation reaches its event frame — before
      // expiry processing so a last-frame event still fires on the same tick.
      if (
        unit.castState.missileFireDelayMs !== undefined &&
        unit.castState.missileSpawned !== true &&
        unit.castState.cltStFailed !== true &&
        !unit.dead
      ) {
        const firedByElapsed =
          (unit.castState.elapsedMs ?? 0) >= unit.castState.missileFireDelayMs
        const firedByClock =
          effNow !== null &&
          effNow >= unit.castState.startedAtMs &&
          effNow >= unit.castState.startedAtMs + unit.castState.missileFireDelayMs - 1e-6
        if (firedByElapsed || firedByClock) {
          unit.castState.missileSpawned = true
          // 1.13c D2Client.dll 0x6FB52C90 (SKILLS_ClientDo) -> 0x6FB51340 (SKILLS_GetUseSkillTargetCoordinates):
          // At the animation action frame (Event = 1), if the cast targets a unit (PATH_GetTargetUnit),
          // refresh target coordinates from the target unit's current position rather than Frame-0 coordinates.
          if (unit.castState.skillId !== 164) {
            const targetRef = unit.castState.targetUnit ?? unit.targetUnit
            if (targetRef !== undefined) {
              const liveTarget = this.getUnit(targetRef.unitType, targetRef.id)
              if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
                unit.castState.targetX = liveTarget.x
                unit.castState.targetY = liveTarget.y
              }
            }
          }
          const isSelfUnit =
            unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          // 1.13c SKILLS_ClientDo (0x6FB52E4B..0x6FB52E55): run Do FIRST and gate keyframe sound on Do success.
          const doOk = this.spawnMissilesForSkill(
            unit,
            unit.castState.skillId,
            unit.castState.targetX,
            unit.castState.targetY,
            unit.castState.missileSkillLevel ?? 1,
            false,
          )
          if (doOk !== false) {
            this.emitSkillKeyframeSound({
              skillId: unit.castState.skillId,
              flag: 1,
              x: unit.x,
              y: unit.y,
              unitId: unit.id,
              unitType: unit.unitType,
              local: isSelfUnit,
            })
          }
        }
      }
      if (
        unit.castState.secondMissileFireDelayMs !== undefined &&
        unit.castState.secondMissileSpawned !== true &&
        unit.castState.cltStFailed !== true &&
        !unit.dead
      ) {
        const firedByElapsed =
          (unit.castState.elapsedMs ?? 0) >= unit.castState.secondMissileFireDelayMs
        const firedByClock =
          effNow !== null &&
          effNow >= unit.castState.startedAtMs &&
          effNow >= unit.castState.startedAtMs + unit.castState.secondMissileFireDelayMs - 1e-6
        if (firedByElapsed || firedByClock) {
          unit.castState.secondMissileSpawned = true
          if (unit.castState.skillId !== 164) {
            const targetRef = unit.castState.targetUnit ?? unit.targetUnit
            if (targetRef !== undefined) {
              const liveTarget = this.getUnit(targetRef.unitType, targetRef.id)
              if (liveTarget && (liveTarget.x !== 0 || liveTarget.y !== 0)) {
                unit.castState.targetX = liveTarget.x
                unit.castState.targetY = liveTarget.y
              }
            }
          }
          const isSelfUnit =
            unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          const doOk = this.spawnMissilesForSkill(
            unit,
            unit.castState.skillId,
            unit.castState.targetX,
            unit.castState.targetY,
            unit.castState.missileSkillLevel ?? 1,
            true,
          )
          if (doOk !== false) {
            this.emitSkillKeyframeSound({
              skillId: unit.castState.skillId,
              flag: 2,
              x: unit.x,
              y: unit.y,
              unitId: unit.id,
              unitType: unit.unitType,
              local: isSelfUnit,
            })
          }
        }
      }
      const durationMs =
        unit.castState.durationMs ??
        Math.max(40, unit.castState.untilMs - unit.castState.startedAtMs)
      const expiredByClock =
        effNow !== null &&
        effNow >= unit.castState.untilMs &&
        effNow >= unit.castState.startedAtMs
      const expiredByElapsed = (unit.castState.elapsedMs ?? 0) >= durationMs
      const strafeVolleyActive =
        unit.castState.skillId === 26 &&
        (unit.castState.strafeShotsFired ?? 0) < (unit.castState.strafeTotalShots ?? 0)
      const multiSwingVolleyActive =
        (unit.castState.skillId === 30 ||
          unit.castState.skillId === 106 ||
          unit.castState.skillId === 248 ||
          unit.castState.skillId === 255) &&
        unit.castState.multiSwingNextTick !== undefined &&
        (unit.castState.skillParam1 ?? 0) > 0
      const queenDeathActive = unit.castState.skillId === 216 && !unit.dead
      const diabRunActive = unit.castState.skillId === 198 && unit.castState.diabRunPhase === 1

      if (
        (expiredByClock || expiredByElapsed) &&
        !strafeVolleyActive &&
        !multiSwingVolleyActive &&
        !queenDeathActive &&
        !diabRunActive
      ) {
        const castMode = unit.castState.mode
        const castSkillId = unit.castState.skillId
        const freezeMonsterSequence =
          unit.unitType === 'monster' &&
          unit.mode === 14 &&
          (unit.castState.dwSeqSpeed === 0 ||
            this.npcMotion.getUnit(unit.id)?.wSeqSpeed === 0 ||
            shouldFreezeMonsterSequenceAtEnd113c(unit.classId, castSkillId ?? unit.lastSkillId))
        unit.states.remove(18)
        unit.states.remove(174)
        if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
          this._self.states.delete(18)
          this._self.states.delete(174)
        }
        this.clearUnitCastState(unit)
        if (
          !unit.dead &&
          !freezeMonsterSequence &&
          (unit.mode === castMode ||
              (unit.unitType === 'player' &&
                ((unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
              (unit.unitType === 'monster' &&
                (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
        ) {
          unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
          unit.modeStartedAtMs = effNow ?? this._timeMs
          unit.animStartedAtMs = undefined
          if (unit.unitType === 'monster') {
            const npcUnit = this.npcMotion.getUnit(unit.id)
            if (npcUnit && npcUnit.dwAnimMode === castMode) {
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1)
              npcUnit.lastAnimRestarted = false
            }
          }
          if (!unit.moveMode || unit.moveMode === 'stop') {
            unit.targetX = undefined
            unit.targetY = undefined
          }
        }
      }
    } else if (unit.modeUntilMs !== undefined) {
      if (unit.unitType === 'monster' && this.npcMotion.getUnit(unit.id) !== undefined) {
        continue
      }
      if (safeDt > 0) {
        unit.modeElapsedMs = (unit.modeElapsedMs ?? 0) + safeDt
      }
      const durationMs =
        unit.modeDurationMs ??
        Math.max(40, unit.modeUntilMs - (unit.modeStartedAtMs ?? 0))
      const expiredByClock =
        effNow !== null &&
        effNow >= unit.modeUntilMs &&
        effNow >= (unit.modeStartedAtMs ?? 0)
      const expiredByElapsed = (unit.modeElapsedMs ?? 0) >= durationMs

      if (expiredByClock || expiredByElapsed) {
        const freezeMonsterMode =
          unit.unitType === 'monster' &&
          unit.mode === 14 &&
          shouldFreezeMonsterSequenceAtEnd113c(unit.classId, unit.lastSkillId)
        unit.modeUntilMs = undefined
        unit.modeDurationMs = undefined
        unit.modeElapsedMs = undefined
        if (!freezeMonsterMode) {
          unit.activeSeqMode = undefined
          unit.animStepSpeed256 = undefined
        }
        unit.animEffRate = undefined
        if (unit.unitType === 'object' && unit.mode === 1) {
          unit.mode = 2
          const transitionMs = effNow ?? Date.now()
          unit.modeStartedAtMs = transitionMs
          unit.animStartedAtMs = transitionMs
          this.updateObjectCollisionFootprint(unit)
        } else if (unit.unitType === 'item' && unit.mode === 5) {
          // D2Client.dll 0x6fb3286a / 0x6fb328c8: once dwFrame >= wTotalFrames << 8, ITEMMODE_DROPPING (5)
          // transitions to ITEMMODE_ON_GROUND (3) and sets UNITFLAG_TARGETABLE (0x02).
          unit.mode = 3
          unit.flags = (unit.flags | 0x02) >>> 0
          unit.modeStartedAtMs = undefined
          unit.animStartedAtMs = undefined
        } else if (
          !unit.dead &&
          !freezeMonsterMode &&
          ((unit.unitType === 'player' &&
            (unit.mode === 4 || (unit.mode >= 7 && unit.mode <= 16) || unit.mode === 18)) ||
            (unit.unitType === 'monster' &&
              (isMonsterOneShotMode(unit.mode) || unit.mode === 14)))
        ) {
          unit.mode = unit.unitType === 'player' && isTownLevel(this.areaId) ? 5 : 1
        }
      }
    }
  }

  if (this._self.castState) {
    const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
    if (!selfUnit || !selfUnit.castState) {
      this._self.castState = undefined
    }
  }

  if (this._skillDelayUntilMs > 0 && effNow !== null && effNow >= this._skillDelayUntilMs) {
    this._skillDelayUntilMs = 0
    this._skillDelayDurationMs = 0
    this._self.states.delete(121)
    if (this.selfId !== 0) {
      const selfUnit = this.getUnit('player', this.selfId)
      selfUnit?.states.remove(121)
    }
  }

  // 1.13c D2Client.dll 0x6fb2b470 (MSG_TickOverheadMessages): expire unit overhead speech (lifetime from D2Common #10454, see overheadSpeechDurationFrames113c)
  for (const unit of this._units.values()) {
    if (unit.overheadText !== undefined && unit.overheadExpireMs !== undefined) {
      const prevElapsed = (unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs ?? 0
      const nextElapsed = safeDt > 0 ? prevElapsed + safeDt : prevElapsed
      ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = nextElapsed
      const ttlMs = (unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs
      const expiredByElapsed = ttlMs !== undefined && nextElapsed >= ttlMs
      const expiredByClock = effNow !== null && effNow >= unit.overheadExpireMs
      if (expiredByElapsed || expiredByClock) {
        unit.overheadText = undefined
        unit.overheadExpireMs = undefined
        unit.overheadColor = undefined
        ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
        ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = undefined
      }
    }
  }

  // 1.13c D2Client.dll 0x6fb2b730 (MSG_DrawChatOverlay): expire active chat stream lines after 10,000 ms (0x2710)
  for (let i = this._activeChatStream.length - 1; i >= 0; i--) {
    const entry = this._activeChatStream[i]!
    if (safeDt > 0) {
      entry.elapsedMs = (entry.elapsedMs ?? 0) + safeDt
    }
    const expiredByElapsed = (entry.elapsedMs ?? 0) >= CHAT_LINE_TTL_MS
    const expiredByClock =
      effNow !== null &&
      entry.expireAtMs !== undefined &&
      entry.createdAtMs !== undefined &&
      effNow >= entry.expireAtMs &&
      effNow >= entry.createdAtMs
    if (expiredByElapsed || expiredByClock) {
      this._activeChatStream.splice(i, 1)
    }
  }
}

export function tickWorldImpl(this: ClientWorldInternal, dtMs = 40, nowMs?: number): void {
  if (!Number.isFinite(dtMs)) {
    throw new RangeError(`dtMs must be a finite number, got ${String(dtMs)}`)
  }
  const safeDt = Math.min(200, Math.max(0, dtMs))
  this._tickAccumulatorMs = Math.min(200, this._tickAccumulatorMs + safeDt)
  this._simTimeMs += safeDt
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    this._timeMs = nowMs
  } else {
    this._timeMs += safeDt
  }

  this.expireCastStates(nowMs, safeDt)
  this.refreshSelfLocomotionAnimSpeed()

  const D2_TICK_MS = 40
  const EPSILON = 1e-4
  while (this._tickAccumulatorMs >= D2_TICK_MS - EPSILON) {
    this._tickAccumulatorMs = Math.max(0, this._tickAccumulatorMs - D2_TICK_MS)
    this.stepDiscreteSimulationTick(D2_TICK_MS, nowMs)
  }
  this.updateScreenShake()

  for (const unit of this._units.values()) {
    if (unit.dead || unit.unitType === 'item' || unit.unitType === 'tile') continue
    if (unit.unitType === 'monster' && this.npcMotion.getUnit(unit.id) !== undefined) {
      continue
    }
    if (this.skipSelfTurnStep && unit.unitType === 'player' && (unit.id === this.selfId || (this.selfId === 0 && unit.id === 1))) {
      continue
    }
    unit.advanceTurn(safeDt)
  }

  if (!this.skipSelfTurnStep && this._pendingMeleeAttack !== null && this.selfId !== 0) {
    const targetUnit = this.getUnit(
      this._pendingMeleeAttack.target.unitType,
      this._pendingMeleeAttack.target.id,
    )
    const selfUnit = this.getUnit('player', this.selfId)
    if (targetUnit && selfUnit) {
      selfUnit.targetX = targetUnit.x
      selfUnit.targetY = targetUnit.y
      selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
    }
  }

  // Continuous unit movement interpolation across display frames (standalone mode, non-monster units)
  if (safeDt > 0 && !this.skipRemoteUnitStep) {
    const inTown = isTownLevel(this.areaId)
    for (const unit of this._units.values()) {
      if (
        unit.dead ||
        unit.castState ||
        unit.unitType === 'missile' ||
        unit.unitType === 'monster' ||
        unit.unitType === 'item' ||
        unit.unitType === 'object' ||
        unit.unitType === 'tile'
      ) {
        continue
      }
      if (unit.targetX === undefined || unit.targetY === undefined) {
        unit.moving = false
        continue
      }
      const dx = unit.targetX - unit.x
      const dy = unit.targetY - unit.y
      const dist = Math.hypot(dx, dy)
      if (dist === 0) {
        unit.moving = false
        continue
      }
      const speedSubTilesPerSec = 10
      const step = (safeDt / 1000) * speedSubTilesPerSec
      if (step <= 0) continue

      const moveDist = Math.min(step, dist)
      const ux = dx / dist
      const uy = dy / dist
      const samples = Math.max(1, Math.ceil(moveDist / 0.125))
      let lastSafeX = unit.x
      let lastSafeY = unit.y
      let hitWall = false

      for (let i = 1; i <= samples; i++) {
        const stepFrac = (moveDist * i) / samples
        const sx = i === samples && dist <= step ? unit.targetX : unit.x + ux * stepFrac
        const sy = i === samples && dist <= step ? unit.targetY : unit.y + uy * stepFrac
        if (this.isSubTileBlocked(sx, sy)) {
          hitWall = true
          break
        }
        lastSafeX = sx
        lastSafeY = sy
      }

      if (hitWall) {
        unit.x = lastSafeX
        unit.y = lastSafeY
        unit.targetX = lastSafeX
        unit.targetY = lastSafeY
        unit.moving = false
        unit.moveMode = 'stop'
        if (
          unit.unitType === 'player' &&
          (unit.mode === 2 || unit.mode === 3 || unit.mode === 6 || unit.mode === 19)
        ) {
          unit.mode = inTown ? 5 : 1
        }
        continue
      }

      if (dist <= step) {
        unit.x = unit.targetX
        unit.y = unit.targetY
        unit.moving = false
        if (
          unit.unitType === 'player' &&
          (unit.mode === 2 || unit.mode === 3 || unit.mode === 6 || unit.mode === 19)
        ) {
          unit.mode = inTown ? 5 : 1
          unit.moveMode = 'stop'
          if (unit.id === this.selfId || this.selfId === 0) {
            this._self.mode = unit.mode
            this._self.moving = false
          }
        }
      } else {
        unit.x = lastSafeX
        unit.y = lastSafeY
        unit.moving = true
      }
    }
  }

  if (!this.skipSelfTurnStep && this._pendingMeleeAttack !== null) {
    this.checkPendingMeleeAttack(nowMs)
  }
}

export function stepDiscreteSimulationTickImpl(this: ClientWorldInternal, _tickDtMs = 40, nowMs?: number): void {
  this.frameCount++
  // 1.13c 0x6FACBE90 (PlayerOnRoomChanged) -> 0x6FB032C0 (worldstone shake once per visit of levels 131 / 132).
  this.onPlayerRoomChanged0x6FACBE90(this.areaId)
  this.updateWorldstoneShakeTrigger(this.areaId)

  // 0x6FAD41C5..0x6FAD41F5: step deferred Forgotten Tower speech timers set by 0x2C code 92 after code 37.
  if ((this as any)._towerDeferredSpeechArmed) {
    const tick1 = (this as any)._towerDeferredSpeechTick1 as number | undefined
    const pendingSid = (this as any)._pendingTowerSpeechSoundId as number | undefined
    if (pendingSid && tick1 !== undefined && this.frameCount >= tick1) {
      ;(this as any)._towerDeferredSpeechArmed = false
      ;(this as any)._pendingTowerSpeechSoundId = 0
      this.pushSoundRequest({
        speechSoundId: pendingSid,
        eventCode: 37,
        unit: { unitType: 'player', id: this.selfId, x: this._self.x, y: this._self.y },
        x: this._self.x,
        y: this._self.y,
      })
      // D2Client.dll 0x6FB2C270: emit deferred Forgotten Tower CJK subtitle when speech actually fires.
      const selfUnit = this.selfId ? this.getUnit('player', this.selfId) : undefined
      if (selfUnit) {
        const cjkSubtitle = resolveCjkVoiceSubtitle113c(
          'player',
          selfUnit.classId ?? this._self.charClass ?? 0,
          pendingSid,
          this.lang,
        )
        if (cjkSubtitle !== null) {
          const tNow = this.resolveEventNowMs()
          const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cjkSubtitle))
          selfUnit.overheadText = cjkSubtitle
          selfUnit.overheadExpireMs = tNow + ttlMs
          ;(selfUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          ;(selfUnit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
          selfUnit.overheadColor = 0
        }
      }
    }
  }

  // Helper for 0x6FADB1E0 step (2): advance unit overlays BEFORE invoking per-unit motion/mode tick
  // so frame-0 overlays created during the unit's tick are NOT aged on their creation tick.
  const stepUnitOverlays0x6FB1C130 = (unit: ClientUnit): void => {
    if (unit.overlays.length === 0) return
    const remainingOverlays: ClientUnitOverlay[] = []
    for (const ov of unit.overlays) {
      ov.ageTicks += 1
      const rawFrame = Math.floor((ov.ageTicks * ov.animRate) / 16)
      if (ov.staticHold) {
        ov.frame = 0
        remainingOverlays.push(ov)
      } else if (ov.loop) {
        if ((ov.loopWaitTime ?? 0) > 0) {
          const nextFrame = computeOverlayLoopFrame113c(
            ov.ageTicks,
            Math.max(1, ov.totalFrames),
            ov.animRate,
            ov.loopWaitTime,
          )
          if (nextFrame === null) {
            ov.loopWaiting = true
          } else {
            ov.loopWaiting = false
            ov.frame = nextFrame
          }
        } else {
          ov.loopWaiting = false
          ov.frame = rawFrame % Math.max(1, ov.totalFrames)
        }
        remainingOverlays.push(ov)
      } else if (ov.ageTicks < ov.maxTicks) {
        ov.frame = Math.min(Math.max(0, ov.totalFrames - 1), rawFrame)
        remainingOverlays.push(ov)
      } else if (ov.onExpire !== undefined) {
        // 1.13c overlay completion switch (D2Client 0x6FB1C1D7): chained overlays replace this one.
        for (const step of ov.onExpire) {
          remainingOverlays.push(
            createOverlayFromTxtRow113c(
              this._nextOverlayId++,
              step.overlayIndex,
              step.loop,
              step.onExpire,
              step.overlayType,
            ),
          )
        }
      }
    }
    unit.overlays = remainingOverlays
  }

  // D2Client.dll 0x6FB58110 (`TickAllClientUnits`): strict 8-table deterministic 25 Hz phase order:
  // (1) server items -> (2) client missiles -> (3) client objects -> (4) server players ->
  // (5) server monsters -> (6) server objects -> (7) server tiles -> (8) client monsters.
  const phase1Items: ClientUnit[] = []
  const phase2Missiles: ClientUnit[] = []
  const phase3ClientObjects: ClientUnit[] = []
  const phase4Players: ClientUnit[] = []
  const phase5ServerMonsters: ClientUnit[] = []
  const phase6ServerObjects: ClientUnit[] = []
  const phase7Tiles: ClientUnit[] = []
  const phase8ClientMonsters: ClientUnit[] = []

  for (const u of this._units.values()) {
    const isClientOnly = (u.flags & 0x200000) !== 0
    switch (u.unitType) {
      case 'item':
        phase1Items.push(u)
        break
      case 'missile':
        phase2Missiles.push(u)
        break
      case 'object':
        if (isClientOnly) phase3ClientObjects.push(u)
        else phase6ServerObjects.push(u)
        break
      case 'player':
        phase4Players.push(u)
        break
      case 'monster':
        if (isClientOnly) phase8ClientMonsters.push(u)
        else phase5ServerMonsters.push(u)
        break
      case 'tile':
        phase7Tiles.push(u)
        break
    }
  }

  this.npcMotion.beginWorldTick()
  const orderedUnits: ClientUnit[] = [
    ...phase1Items,
    ...phase2Missiles,
    ...phase3ClientObjects,
    ...phase4Players,
    ...phase5ServerMonsters,
    ...phase6ServerObjects,
    ...phase7Tiles,
    ...phase8ClientMonsters,
  ]

  let objectNowMs: number | undefined
  for (const unit of orderedUnits) {
    if (!this._units.has(unit.key)) continue

    // D2Client.dll 0x6FADB1EC..0x6FADB299 (UpdateUnitTick step 1):
    // For non-local units with dwFlags bit 23 (0x800000):
    // - if dwFlagsEx bit 5 (0x20): queue C2S 0x4B RequestEntityUpdate and clear both bits;
    // - if client-only bit 21 (0x200000): unlink/free unit immediately.
    const isSelfUnitTick = unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
    if (!isSelfUnitTick && (unit.flags & 0x800000) !== 0) {
      if ((unit.flagsEx & 0x20) !== 0) {
        this._pendingEntityUpdateRequests.push({
          unitType: unitTypeToId(unit.unitType),
          id: unit.id,
        })
        unit.flags = (unit.flags & ~0x800000) >>> 0
        unit.flagsEx = (unit.flagsEx & ~0x20) >>> 0
      }
      if ((unit.flags & 0x200000) !== 0) {
        this.apply({ type: 'UnitRemove', unitType: unitTypeToId(unit.unitType), id: unit.id })
        continue
      }
      // D2Client.dll 0x6FADB276: je 0x6fadb338 — return early without ticking overlays/unit on this frame.
      continue
    }

    // D2Client.dll 0x6FADB29F..0x6FADB2A5 (UpdateUnitTick step 2):
    // Expire timed client stat sublists (#11093) and advance unit overlays (0x6FB1C130) BEFORE unit-type tick!
    expirePredictedStates113c(unit, this.frameCount)
    stepUnitOverlays0x6FB1C130(unit)

    // 1. Step missile units (1 simulation tick)
    if (unit.unitType === 'missile') {
      this.stepMissileUnit(unit)
      continue
    }

    // D2Client.dll 0x6FADB2A5: step non-missile 3D trajectories (e.g. izualghost #406, tyrael3 #521).
    // Leap / Leap Attack (skills 132 / 143) step their own traj3d in the skill block below (avoid double-stepping).
    const isLeapTrajActive =
      !unit.dead &&
      unit.castState !== undefined &&
      !unit.castState.chargeInPlaceAttack &&
      (unit.castState.skillId === 132 || unit.castState.skillId === 143)
    if (unit.traj3d !== undefined && !unit.traj3d.stopped && !isLeapTrajActive) {
      unit.altitude = stepTraj3dZ(unit.traj3d)
      if (unit.trajectory3d !== undefined) {
        unit.trajectory3d.x = unit.traj3d.x ?? 0
        unit.trajectory3d.y = unit.traj3d.y ?? 0
        unit.trajectory3d.z = unit.traj3d.z
      }
    }

    // 1m. Step monster unit motion + mode sync (0x6FAFF4A0 + 0x6FB5BC20) inside phase 5 / phase 8!
    if (unit.unitType === 'monster') {
      if (!unit.dead) {
        const mMode = unit.mode
        ;(unit as any)._wasMovingThisTick = mMode === 2 || Boolean(unit.moving)
        if (
          mMode === 4 ||
          mMode === 5 ||
          mMode === 7 ||
          mMode === 8 ||
          mMode === 9 ||
          mMode === 10 ||
          mMode === 11 ||
          mMode === 14
        ) {
          if (!unit.castState && (unit as any)._lastModeMissileMode !== mMode) {
            this.spawnMonsterModeMissile(unit, mMode)
          }
        } else if ((unit as any)._lastModeMissileMode !== undefined) {
          ;(unit as any)._lastModeMissileMode = undefined
        }
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit && unit.mode !== npcUnit.dwAnimMode) {
          if (unit.mode === MONMODE_KNOCKBACK && unit.moveMode === 'knockback') {
            const tx = unit.targetX ?? unit.x
            const ty = unit.targetY ?? unit.y
            const dist = Math.hypot(tx - unit.x, ty - unit.y)
            if (dist <= 1.0) {
              unit.x = tx
              unit.y = ty
              unit.moving = false
              unit.moveMode = 'stop'
              unit.mode = MONMODE_NEUTRAL
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, MONMODE_NEUTRAL)
            } else {
              this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, unit.mode)
            }
          } else {
            this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, unit.mode)
          }
        }
      }
      const monSkillDrivenMotion =
        !unit.dead &&
        unit.castState !== undefined &&
        !unit.castState.chargeInPlaceAttack &&
        (unit.castState.skillId === 107 ||
          unit.castState.skillId === 352 ||
          unit.castState.skillId === 132 ||
          unit.castState.skillId === 143 ||
          unit.castState.skillId === 151 ||
          unit.castState.skillId === 198 ||
          unit.castState.skillId === 216)
      if (monSkillDrivenMotion) {
        // Skill CltDo state machine owns displacement & sequence frames on this tick; drain any queued packets
        // without running npcMotion.tickUnit (which would overwrite unit.x/y or prematurely end the SQ clip).
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit && npcUnit.queue.length > 0) {
          this.npcMotion.drainUnitQueue(npcUnit)
        }
      } else {
        this.npcMotion.tickUnit(unit.id)
      }
      if (!this._units.has(unit.key)) continue
    }

    // 1a. Objects: the 25 Hz animation step 0x6fad5660 (run by the per-object update 0x6fad5b40 before ClientFn),
    // which owns the client auto transition 1 → 2 and its `SetObjectLight(Lit[2])` (object-light.ts).
    if (unit.unitType === 'object') {
      if (!Number.isInteger(unit.classId) || unit.classId < 0 || unit.classId >= OBJECTS_TXT_113C.length) {
        continue
      }
      objectNowMs ??= this.resolveEventNowMs(nowMs)
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      if (
        Number.isInteger(unit.mode) &&
        unit.mode >= 0 &&
        unit.mode < objectRecord.lit.length
      ) {
        const animRes = tickObjectAnimWithEffects113c(unit, objectRecord, objectNowMs)
        if (animRes.transitionedToMode2 || animRes.doorFinalizedMode !== undefined) {
          this.updateObjectCollisionFootprint(unit)
        }
        if (animRes.removeOverlayId === 0x47) {
        // 0x6fb19660: remove only the first matching overlay node (incl. chained follow-ups).
        removeUnitOverlay113c(unit, 'multigleam')
        }
        if (animRes.spawnCritterClassId !== undefined && (animRes.spawnCritterCount ?? 0) > 0) {
          // 0x6FAD5660 -> 0x6FAC6EB0: Objects.bin Parm7 ambient client-only critters (flags |= 0x200000).
          const critterClassId = animRes.spawnCritterClassId
          const count = animRes.spawnCritterCount ?? 4
          for (let ci = 0; ci < count; ci++) {
            const clientId = 950000 + ((this._nextOverlayId++ & 0x7fff))
            const ox = unit.x + ((ci & 1) === 0 ? -1 : 1)
            const oy = unit.y + ((ci & 2) === 0 ? -1 : 1)
            this.apply({
              type: 'UnitAssign',
              unit: {
                unitType: 'monster',
                id: clientId,
                classId: critterClassId,
                x: ox,
                y: oy,
                mode: 1,
                lifePct: 128,
                flags: 0x200000,
              },
            })
            const spawned = this.getUnit('monster', clientId)
            if (spawned) {
              spawned.flags = (spawned.flags | 0x200000) >>> 0
            }
          }
        }
      }
      // 0x6fad5b4d..0x6fad5b5b: step (2) runs ClientFn BEFORE 0x6fad37e0 mode sound!
      // On server-synced objects, only ClientFn > 3 runs here (`cmp BYTE PTR [ecx+0x1b4], 0x3; jbe`);
      // ClientFn 1..3 run only on client-only objects (`(unit.flags & 0x200000) !== 0`, 0x6fb580bd).
      // When ClientFn returns 0 (unit removed OR ClientFn 4/5/6 handled audio directly), bail out.
      const isClientOnlyObj = (unit.flags & 0x200000) !== 0
      const shouldRunClientFn =
        objectRecord.clientFn > 3 || (isClientOnlyObj && objectRecord.clientFn >= 1 && objectRecord.clientFn <= 3)
      let suppressModeSound = false
      if (shouldRunClientFn) {
        const cfOutcome = runObjectClientFnStep.call(this, unit, objectRecord, objectNowMs)
        if (cfOutcome === 'removed') continue
        if (cfOutcome === 'suppressModeSound') suppressModeSound = true
      }
      // 0x6fad5b60: step (3) runs object mode sound handler 0x6fad37e0 (#991 / #998) unless ClientFn returned 0.
      // Control ALWAYS continues to step (4) unit.queuedPackets drain (0x6FADB333) when the unit survives!
      if (!suppressModeSound) {
        const cainHelpSoundId = checkCainGibbetSound0x6FAD3803(
          unit,
          Math.hypot(unit.x - this._self.x, unit.y - this._self.y),
        )
        if (cainHelpSoundId > 0) {
          this.pushSoundRequest({
            soundId: cainHelpSoundId,
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
          })
        }
        for (const snd of updateObjectModeSound113c(unit, objectRecord)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
      }
    }

    // 1a'. Locally predicted timed states already expired in step 2 (0x6FADB29F) above.
    // Expire STATE_INFERNO (12) timed statlist (CltSt15 21/7 ticks, CltSt8 20/7 ticks, CltSt52 15+wofBlvl ticks).
    if (
      (unit.unitType === 'player' || unit.unitType === 'monster') &&
      unit.infernoStateUntilTick !== undefined &&
      this.frameCount > unit.infernoStateUntilTick
    ) {
      unit.infernoStateUntilTick = undefined
      unit.states.remove(12)
      if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
        this._self.states.delete(12)
      }
    }

    // 1a''. 1.13c SkillCltDoFunc[37] (`0x6FADB6E0`, `#107 Charge` & `#352 SerpentCharge`) 2-phase SQ state machine
    // for BOTH players AND monsters: dash phase (usedSkillFlags & 1), S2C 0xA5/wall stop (usedSkillFlags & 2),
    // 50-tick failsafe timer, melee arrival SQ advance to `dashEnd + 1`, event-3 hitClass sound, and impact phase.
    if (
      (unit.unitType === 'player' || unit.unitType === 'monster') &&
      !unit.dead &&
      unit.castState &&
      !unit.castState.chargeInPlaceAttack &&
      (unit.castState.skillId === 107 || unit.castState.skillId === 352)
    ) {
      const cs = unit.castState
      const isSelfUnit = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
      const curFlags = unit.usedSkillFlags ?? 0
      const baseMonId = unit.unitType === 'monster' ? MONSTATS_113C_ROWS[unit.classId]?.baseId : undefined
      const isNoTruncateMonster =
        unit.unitType === 'monster' &&
        (unit.classId === 436 ||
          unit.classId === 441 ||
          baseMonId === 'reanimatedhorde1' ||
          baseMonId === 'siegebeast1')

      const emitChargeEvent3Sound = (): void => {
        const sndId = resolveWeaponSwingSoundId0x6FAD2280(this, unit)
        if (sndId > 0) {
          this.pushSoundRequest({
            soundId: sndId,
            skillId: cs.skillId,
            unitId: unit.id,
            unit: {
              unitType: unit.unitType,
              id: unit.id,
              x: unit.x,
              y: unit.y,
              ...(isSelfUnit ? { isLocalPlayer: true } : {}),
            },
            x: unit.x,
            y: unit.y,
            local: isSelfUnit,
          })
        }
      }

      if (cs.chargeFailsafeUntilTick !== undefined && this.frameCount >= cs.chargeFailsafeUntilTick) {
        // 50-tick failsafe statlist expiry (0x6FB53220 -> 0x6FADB4C0)
        unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
        unit.states.remove(18)
        if (isSelfUnit) this._self.states.delete(18)
        this.clearUnitCastState(unit)
      } else if ((curFlags & 1) !== 0) {
        // Dash phase (flags & 1)
        let targetX = cs.targetX
        let targetY = cs.targetY
        let targetUnit: ClientUnit | undefined
        if (cs.chargeTargetType !== undefined && cs.chargeTargetType !== 6 && cs.chargeTargetId !== undefined) {
          targetUnit = this.getUnit(unitTypeFromId(cs.chargeTargetType as any), cs.chargeTargetId)
        } else if (unit.targetUnit) {
          targetUnit = this.getUnit(unit.targetUnit.unitType, unit.targetUnit.id)
        }
        if (targetUnit && !targetUnit.dead && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
          targetX = targetUnit.x
          targetY = targetUnit.y
          cs.targetX = targetX
          cs.targetY = targetY
        }

        const collisionFn =
          this._collisionChecker !== null || this._blockedSubTiles?.size > 0
            ? (x: number, y: number) => this.isSubTileBlocked(x, y)
            : null
        const ownerSize = unit.unitType === 'monster' ? getMonsterSizeXByHcIdx(unit.classId) : 2
        const rangeAdder =
          isSelfUnit && typeof this.getSelfWeaponRangeAdder === 'function'
            ? this.getSelfWeaponRangeAdder()
            : 0
        const checkMelee = (tgt: ClientUnit | undefined): boolean => {
          if (!tgt || tgt.dead) return false
          const tgtSize = tgt.unitType === 'monster' ? getMonsterSizeXByHcIdx(tgt.classId) : 2
          return isInMeleeRange113c(
            unit.x,
            unit.y,
            ownerSize,
            tgt.x,
            tgt.y,
            tgtSize,
            rangeAdder,
            false,
            collisionFn,
            tgt.unitType === 'monster' ? tgt.classId : undefined,
          )
        }

        const handleChargeStopped = (): void => {
          // 0x6FADB830..0x6FADB890: stopped (S2C 0xA5 or collision) -> search radius 3 (0xA283) for melee fallback.
          unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
          unit.states.remove(18)
          if (isSelfUnit) this._self.states.delete(18)
          const fallback = findNextTargetByGuid0x6FB51A50(this, unit, unit.x, unit.y, 3, 0x0003, -1).target
          if (fallback && checkMelee(fallback)) {
            unit.faceToward(fallback.x, fallback.y, true)
            cs.chargeTargetType = unitTypeToId(fallback.unitType)
            cs.chargeTargetId = fallback.id
            const dashEnd = cs.chargeDashEndFrame ?? 4
            const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
            cs.dwFrame = (dashEnd + 1) << 8
            cs.dwFrameRemain = totalFrames << 8
            emitChargeEvent3Sound()
          } else {
            // Truncate dwFrameRemain = 0x100 (except reanimatedhorde1 #436 & siegebeast1 #441).
            if (!isNoTruncateMonster) {
              cs.dwFrameRemain = 0x100
            }
            cs.chargeStopped = true
          }
        }

        if (checkMelee(targetUnit)) {
          // 0x6FADB7D2..0x6FADB820: melee arrival clears dash flags and advances SQ to `dashEnd + 1`!
          unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
          unit.states.remove(18)
          if (isSelfUnit) this._self.states.delete(18)
          const dashEnd = cs.chargeDashEndFrame ?? 4
          const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
          cs.dwFrame = (dashEnd + 1) << 8
          cs.dwFrameRemain = totalFrames << 8
          if (targetUnit) unit.faceToward(targetUnit.x, targetUnit.y, true)
          emitChargeEvent3Sound()
        } else if ((curFlags & 2) !== 0) {
          handleChargeStopped()
        } else {
          const dx = targetX - unit.x
          const dy = targetY - unit.y
          const dist = Math.hypot(dx, dy)
          const stepSpeed = cs.chargeStepSpeed ?? 1.125
          if (dist > 0.05) {
            const chargeMoveMask = unit.unitType === 'monster' ? 0x3c01 : 0x1c09
            const stepped = stepAlongSubTileSegment113c(
              this,
              unit,
              unit.x,
              unit.y,
              targetX,
              targetY,
              stepSpeed,
              chargeMoveMask,
            )
            if (stepped.blocked) {
              unit.x = stepped.x
              unit.y = stepped.y
              unit.targetX = unit.x
              unit.targetY = unit.y
              if (unit.unitType === 'monster') {
                this.npcMotion.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
              }
              if (isSelfUnit) {
                this._self.x = unit.x
                this._self.y = unit.y
              }
              handleChargeStopped()
            } else {
              unit.x = stepped.x
              unit.y = stepped.y
              unit.targetX = unit.x
              unit.targetY = unit.y
              if (unit.unitType === 'monster') {
                this.npcMotion.syncSkillDisplacement(unit.id, unit.x, unit.y, unit.direction)
              }
              if (isSelfUnit) {
                this._self.x = unit.x
                this._self.y = unit.y
              }
              // Loop dash frame to 0 at dashEnd and clear UNITFLAG_SKILLEND (0x40).
              const dashEnd = cs.chargeDashEndFrame ?? 4
              const nextFrame = ((cs.dwFrame ?? 0) >> 8) + 1
              cs.dwFrame = nextFrame >= dashEnd ? 0 : nextFrame << 8
              clearUnitSkSrvDoFuncFlag0x40_113c(this, unit)
              if (stepped.reached) {
                unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
                unit.states.remove(18)
                if (isSelfUnit) this._self.states.delete(18)
                const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
                cs.dwFrame = (dashEnd + 1) << 8
                cs.dwFrameRemain = totalFrames << 8
                emitChargeEvent3Sound()
              }
            }
          } else {
            unit.usedSkillFlags = (curFlags & ~0x1003) >>> 0
            unit.states.remove(18)
            if (isSelfUnit) this._self.states.delete(18)
            const dashEnd = cs.chargeDashEndFrame ?? 4
            const totalFrames = cs.chargeTotalFrames ?? cs.frames ?? 12
            cs.dwFrame = (dashEnd + 1) << 8
            cs.dwFrameRemain = totalFrames << 8
            emitChargeEvent3Sound()
          }
        }
      } else {
        // Impact phase (!(flags & 1)): clear params, fallback radius 3 (0xA283), face target.
        cs.skillParam1 = 0
        cs.skillParam2 = 0
        cs.skillParam3 = 0
        let impTarget: ClientUnit | undefined
        if (cs.chargeTargetType !== undefined && cs.chargeTargetType !== 6 && cs.chargeTargetId !== undefined) {
          impTarget = this.getUnit(unitTypeFromId(cs.chargeTargetType as any), cs.chargeTargetId)
        }
        if (!impTarget || impTarget.dead) {
          impTarget = findNextTargetByGuid0x6FB51A50(this, unit, unit.x, unit.y, 3, 0x0003, -1).target
        }
        if (impTarget) {
          unit.faceToward(impTarget.x, impTarget.y, true)
        }
        if (cs.chargeStopped && !isNoTruncateMonster) {
          this.clearUnitCastState(unit)
        }
      }
    }

    // 0x6FAD3C00: continuous per-frame 25 Hz footstep scheduler for players & monsters.
    if (unit.unitType === 'player' || unit.unitType === 'monster') {
      tickUnitFootsteps25Hz113cImpl.call(this, unit)
    }

    // 1b. Movement skills (#132 Leap, #143 Leap Attack, #151 Whirlwind) for BOTH players & monsters
    // (e.g. sandleaper1..7, Talic #540, Korlic #542).
    if (!unit.dead && (unit.unitType === 'player' || unit.unitType === 'monster') && unit.castState && !unit.castState.chargeInPlaceAttack) {
      const cs = unit.castState
      const csSkill = cs.skillId
      if (csSkill === 132 || csSkill === 143 || csSkill === 151) {
        // 1.13c 0x6FB53220 -> 0x6FB53160: 50-tick failsafe triggers when STATE_SKILL_MOVE (18) is absent and !(flags & 2).
        if (cs.chargeFailsafeUntilTick !== undefined && this.frameCount >= cs.chargeFailsafeUntilTick) {
          cs.chargeFailsafeUntilTick = undefined
          if (!unit.states.has(18) && ((unit.usedSkillFlags ?? 0) & 0x02) === 0) {
            if (csSkill === 132 || csSkill === 143) {
              forceStopLeap0x6FB77290(this, unit)
              unit.altitude = 0
              unit.traj3d = undefined
              this.clearUnitCastState(unit)
            } else {
              if (((unit.usedSkillFlags ?? 0) & 0x01) !== 0) {
                unit.usedSkillFlags = (unit.usedSkillFlags ?? 0) | 0x02
              }
              runCltDo45Whirlwind0x6FB764B0(this, unit, 151, false)
              this.clearUnitCastState(unit)
            }
          }
        }
      }
      if (unit.castState && (csSkill === 132 || csSkill === 143)) {
        // 1.13c CltDo[43] (0x6FB76ED0) / CltDo[44] (0x6FB76D00): 3-phase 0x80 / 0x100 / 0x02 state machine.
        const activeCs = unit.castState
        if (((unit.usedSkillFlags ?? 0) & 0x80) !== 0) {
          if (csSkill === 132) {
            runCltDo43Leap0x6FB76ED0(this, unit, 132)
          } else {
            runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
          }
        }
        if (((unit.usedSkillFlags ?? 0) & 0x02) !== 0) {
          if (csSkill === 132) {
            runCltDo43Leap0x6FB76ED0(this, unit, 132)
          } else {
            runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
          }
          this.clearUnitCastState(unit)
        } else {
          const targetX = activeCs.targetX
          const targetY = activeCs.targetY
          const dx = targetX - unit.x
          const dy = targetY - unit.y
          const dist = Math.hypot(dx, dy)
          const velMag = activeCs.leapVelMag ?? 9
          const stepSpeed = velMag > 0 ? velMag / 16 : 0
          const step = Math.min(dist, stepSpeed)
          if (dist > 0.05 && dist > step && step > 0) {
            unit.x += (dx / dist) * step
            unit.y += (dy / dist) * step
          } else if (dist <= 0.05 || (step > 0 && dist <= step)) {
            unit.x = targetX
            unit.y = targetY
          }
          // 1.13c 0x6FB765B0 + UNIT_Step3DTrajectory (0x6FB77FB0): pure 21.11 fixed-point z >> 11 stepping.
          const zPx = unit.traj3d !== undefined ? stepTraj3dZ(unit.traj3d) : 0
          unit.altitude = Math.max(0, zPx)
          activeCs.leapPosZ = unit.traj3d?.z ?? 0
          activeCs.leapVelZ = unit.traj3d?.vz ?? 0
          activeCs.leapTick = (activeCs.leapTick ?? 0) + 1
          if (zPx === 0) {
            unit.x = targetX
            unit.y = targetY
          }
          unit.targetX = unit.x
          unit.targetY = unit.y
          syncUnitPosToPath113c(this, unit)

          if (((unit.usedSkillFlags ?? 0) & 0x100) !== 0) {
            if (csSkill === 132) {
              if (runCltDo43Leap0x6FB76ED0(this, unit, 132)) {
                this.clearUnitCastState(unit)
              }
            } else {
              const res = runCltDo44LeapAttack0x6FB76D00(this, unit, 143)
              if (res.landed || res.forceStopped) {
                this.clearUnitCastState(unit)
                if (res.landed && !res.hitTarget) {
                  unit.animStepSpeed256 = 0x400
                }
              }
            }
          } else if (zPx === 0) {
            this.clearUnitCastState(unit)
          }
        }
      } else if (unit.castState && csSkill === 151) {
        // 1.13c CltDo[45] (0x6FB764B0, #151 Whirlwind) for both players and monsters (e.g. Talic #540).
        const activeCs = unit.castState
        const stepSpeed =
          activeCs.chargeStepSpeed ??
          (unit.unitType === 'monster'
            ? Math.max(1, MONSTATS_113C_ROWS[unit.classId]?.velocity || 6) / 16
            : 0.375)
        const stopWhirlwind = (): void => {
          unit.usedSkillFlags = (unit.usedSkillFlags ?? 0) | 0x03
          runCltDo45Whirlwind0x6FB764B0(this, unit, 151, false)
          this.clearUnitCastState(unit)
        }
        if (((unit.usedSkillFlags ?? 0) & 0x03) === 0x03) {
          stopWhirlwind()
        } else {
          // 1.13c CltSt[31] (0x6FB774C3): move-test collision mask is 0x401 (COLLIDE_WALL | COLLIDE_OBJECT),
          // NOT 0x101, so Whirlwind passes through monsters and into its own reserved 0x100/0x80 destination cell.
          const wwMoveMask = unit.collisionMask ?? 0x0401
          const waypoints =
            activeCs.whirlwindPathPoints && activeCs.whirlwindPathPoints.length > 0
              ? activeCs.whirlwindPathPoints
              : [{ x: activeCs.targetX, y: activeCs.targetY }]
          let wpIdx = activeCs.whirlwindPathIdx ?? 0
          let remaining = stepSpeed
          let blocked = false
          let curX = unit.x
          let curY = unit.y
          while (wpIdx < waypoints.length && remaining > 1e-6) {
            const wp = waypoints[wpIdx]!
            const stepped = stepAlongSubTileSegment113c(
              this,
              unit,
              curX,
              curY,
              wp.x,
              wp.y,
              remaining,
              wwMoveMask,
            )
            curX = stepped.x
            curY = stepped.y
            remaining = Math.max(0, remaining - stepped.consumed)
            if (stepped.blocked) {
              blocked = true
              break
            }
            if (stepped.reached) {
              wpIdx += 1
            } else {
              break
            }
          }
          activeCs.whirlwindPathIdx = wpIdx
          unit.x = curX
          unit.y = curY
          unit.targetX = unit.x
          unit.targetY = unit.y
          syncUnitPosToPath113c(this, unit)
          if (blocked || wpIdx >= waypoints.length) {
            stopWhirlwind()
          } else {
            runCltDo45Whirlwind0x6FB764B0(this, unit, 151)
            unit.setDirection((unit.direction + 16) & 63)
          }
        }
      }
    }

    if ((unit.unitType === 'player' || unit.unitType === 'monster') && !unit.dead) {
      // #46 Blaze / #187 PrimeBlaze trail: emitted while STATE_BLAZE (States.txt id 13) is set and the unit moves.
      // State 12 is 'inferno' (nosend) and must not trail. StateSetFunc[3] (0x6FB22320) syncs stats 350/351 onto remote/monster units.
      if (unit.blazeUntilTick !== undefined && this.frameCount >= unit.blazeUntilTick) {
        // Locally predicted Blaze duration (Skills.txt #46 auralencalc dm12) elapsed.
        unit.blazeUntilTick = undefined
        unit.states.remove(BLAZE_STATE_ID_113C)
        if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
          this._self.states.delete(BLAZE_STATE_ID_113C)
        }
      }
      const blazeActive = unit.states.has(BLAZE_STATE_ID_113C)
      if (blazeActive) {
        if (unit.lastBlazeX === undefined || unit.lastBlazeY === undefined) {
          unit.lastBlazeX = unit.x
          unit.lastBlazeY = unit.y
        }
        const blazeDx = unit.x - unit.lastBlazeX
        const blazeDy = unit.y - unit.lastBlazeY
        const blazeDist = Math.hypot(blazeDx, blazeDy)
        if (blazeDist >= 0.75) {
          const state13Stats = unit.stats.getStateStats(BLAZE_STATE_ID_113C)
          let state13Skill: number | undefined
          let state13Level: number | undefined
          if (state13Stats) {
            for (let si = state13Stats.length - 1; si >= 0; si--) {
              const st = state13Stats[si]!
              if ((st.param ?? 0) !== 0) continue
              if (st.statId === 350 && state13Skill === undefined) state13Skill = st.value
              if (st.statId === 351 && state13Level === undefined) state13Level = st.value
            }
          }
          const blazeSkillId =
            state13Skill !== undefined && state13Skill > 0
              ? state13Skill
              : unit.unitType === 'monster'
                ? 187
                : 46
          const blazeLevel = Math.max(
            1,
            (state13Level !== undefined && state13Level > 0 ? state13Level : undefined) ??
              unit.remoteSkillLevels?.get(blazeSkillId) ??
              unit.blazeSkillLevel ??
              unit.skills.get(blazeSkillId) ??
              unit.skillLevel ??
              1,
          )
          const steps = Math.min(8, Math.floor(blazeDist / 0.75))
          for (let s = 1; s <= steps; s++) {
            const bx = unit.lastBlazeX + (blazeDx * (s * 0.75)) / blazeDist
            const by = unit.lastBlazeY + (blazeDy * (s * 0.75)) / blazeDist
            const b = this.spawnMissileByKey('blaze', bx, by, bx, by, {
              ownerType: unit.unitType,
              ownerId: unit.id,
              sourceSkillId: blazeSkillId,
              skillLevel: blazeLevel,
            })
            b.vx = 0
            b.vy = 0
          }
          unit.lastBlazeX = unit.x
          unit.lastBlazeY = unit.y
        }
      } else {
        unit.lastBlazeX = undefined
        unit.lastBlazeY = undefined
      }
    }

    if (unit.unitType === 'player' && !unit.dead) {
      // #249 Armageddon / #349 Diablogeddon (state 145 has NO cltactivefunc; meteors come strictly from S2C 0xA3 -> CltDo[92]):
      if (unit.armageddonUntilTick !== undefined && this.frameCount >= unit.armageddonUntilTick) {
        unit.armageddonUntilTick = undefined
        unit.states.remove(145)
        if (unit.id === this.selfId || this.selfId === 0) {
          this._self.states.delete(145)
        }
      }

      // #250 Hurricane (state 144 duration cleanup; CltDo[90] runs via updateActiveClientStates0x6FB508E0 below):
      if (unit.hurricaneUntilTick !== undefined && this.frameCount >= unit.hurricaneUntilTick) {
        unit.hurricaneUntilTick = undefined
        unit.states.remove(144)
        if (unit.id === this.selfId || this.selfId === 0) {
          this._self.states.delete(144)
        }
      }
    } else if (unit.unitType === 'monster' && !unit.dead) {
      if (unit.tempSummonExpireTick !== undefined && this.frameCount >= unit.tempSummonExpireTick) {
        unit.dead = true
        unit.mode = 0
        unit.lifePct = 0
        this.attachUnitOverlay(unit, 'spawnedminion', false)
        this.triggerMonsterDeathFx(unit)
        continue
      }
      // #349 Diablogeddon / #249 Armageddon state-145 expiration cleanup (NO fake client meteor loop):
      if (unit.armageddonUntilTick !== undefined && this.frameCount >= unit.armageddonUntilTick) {
        unit.armageddonUntilTick = undefined
        unit.states.remove(145)
      }
      // 1.13c 0x6FB078F0: STATE_SPIDERLAY (22) moving monster trail ('spidergoolay' #143 + sound 1830).
      // Monsters stepping via npcMotion already invoke onSpiderLayStep from stepPath0x6FADA700 on exact
      // 16.16 subtile crossings; only run the fallback here when npcMotion is not driving the monster's path.
      if (unit.states.has(22)) {
        const spiderNpc = this.npcMotion.getUnit(unit.id)
        const drivenByNpcMotion =
          spiderNpc !== undefined &&
          (spiderNpc.moving ||
            (unit as unknown as { _spiderLayNpcTick?: number })._spiderLayNpcTick === this.frameCount)
        if (!drivenByNpcMotion) {
          tickSpiderLayTrail0x6FB078F0(this, unit)
        }
      }
      tryEmitMonsterNeutralSound113cImpl.call(this, unit)
      if (isMaggotSmallMonster(unit.classId, unit.name)) {
        let stomped = false
        if ((this._self.x !== 0 || this._self.y !== 0) && !this._isSelfDead) {
          if (Math.hypot(this._self.x - unit.x, this._self.y - unit.y) <= 1.5) {
            stomped = true
          }
        }
        if (!stomped) {
          for (const u of this._units.playerUnits()) {
            if (!u.dead && Math.hypot(u.x - unit.x, u.y - unit.y) <= 1.5) {
              stomped = true
              break
            }
          }
        }
        if (stomped) {
          unit.dead = true
          unit.mode = 12
          unit.lifePct = 0
          unit.deathFxTriggered = true
          const npcUnit = this.npcMotion.getUnit(unit.id)
          if (npcUnit) {
            npcUnit.dwAnimMode = 12
            npcUnit.lifeByte = 0
            npcUnit.dwFlags = (npcUnit.dwFlags | 0x10000) >>> 0
          }
          continue
        }
      }
      if (unit.classId >= 351 && unit.classId <= 353) {
        unit.ageTicks = (unit.ageTicks ?? 0) + 1
        if (unit.ageTicks >= 12 && unit.mode === 9) {
          unit.mode = 1
          const npcUnit = this.npcMotion.getUnit(unit.id)
          if (npcUnit) {
            this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1)
          }
        }
        // 1.13c Hydra AI (hydra1..3, MonStats.txt AIDelay=15 + 9-frame A1 attack = ~24 ticks per head,
        // staggered by 5 ticks across the 3 heads after 12-tick S1 emergence):
        const headOffset = (unit.classId - 351) * 5
        const ticksAfterEmerge = unit.ageTicks - 14
        if (
          unit.mode !== 9 &&
          ticksAfterEmerge >= headOffset &&
          (ticksAfterEmerge - headOffset) % 24 === 0
        ) {
          for (const m of this._monsters.values()) {
            if (m.id === unit.id || this.isFriendlyOrNonHostileMonster(m)) {
              continue
            }
            if (Math.hypot(m.x - unit.x, m.y - unit.y) <= 20) {
              unit.faceToward(m.x, m.y, false)
              unit.mode = 4 // A1 attack animation
              const npcUnit = this.npcMotion.getUnit(unit.id)
              if (npcUnit) {
                this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 4)
              }
              unit.modeStartedAtMs = this._simTimeMs
              unit.modeDurationMs = 240
              unit.modeUntilMs = this._simTimeMs + 240
              unit.modeElapsedMs = 0
              this.spawnMissileByKey('hydra', unit.x, unit.y, m.x, m.y, {
                ownerType: 'player',
                ownerId: unit.ownerId ?? 1,
                sourceSkillId: 62,
                maxTicks: 25,
              })
              break
            }
          }
        }
      }
    }

    // 1.5. Unified SKILLS_UpdateActiveClientStates (0x6FB508E0) for BOTH players & monsters
    // Dispatches States.txt cltactivefunc slots 85..90 (47 sanctuary, 62 openwounds, 88 shiverarmor, 143 attached, 144 hurricane, 150 vine_beast).
    if (!unit.dead && (unit.unitType === 'player' || unit.unitType === 'monster')) {
      updateActiveClientStates0x6FB508E0(this, unit)
    }

    // 2. Continuous channeling & multi-swing rollback skill stepping
    // (#26 Strafe, #30/#106/#248/#255 multi-swing rollback, #266 Blade Fury, #41 Inferno, #230 Arctic Blast, CltDo54/56/71)
    if (
      !unit.dead &&
      unit.castState &&
      unit.castState.skillId === 26 &&
      unit.castState.strafeNextShotTick !== undefined &&
      this.frameCount >= unit.castState.strafeNextShotTick
    ) {
      const tx = unit.castState.strafeTargetX ?? unit.castState.targetX
      const ty = unit.castState.strafeTargetY ?? unit.castState.targetY
      const sLvl = Math.max(
        1,
        unit.castState.strafeSkillLevel ?? unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1,
      )
      const stepRes = stepStrafeDo0x6FAC5820(this, unit, tx, ty, sLvl)
      unit.castState.strafeShotsFired = (unit.castState.strafeShotsFired ?? 0) + 1
      if (stepRes.rolledBack && (unit.castState.skillParam1 ?? 0) > 0) {
        unit.castState.strafeNextShotTick = this.frameCount + Math.max(1, stepRes.intervalTicks)
      } else {
        unit.castState.strafeTotalShots = unit.castState.strafeShotsFired
        unit.castState.strafeNextShotTick = undefined
      }
    } else if (
      !unit.dead &&
      unit.castState &&
      (unit.castState.skillId === 30 ||
        unit.castState.skillId === 106 ||
        unit.castState.skillId === 248 ||
        unit.castState.skillId === 255) &&
      unit.castState.multiSwingNextTick !== undefined &&
      this.frameCount >= unit.castState.multiSwingNextTick
    ) {
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      runMultiSwingDoStep113c(this, unit, unit.castState.skillId, sLvl)
    } else if (
      !unit.dead &&
      unit.castState &&
      unit.castState.skillId === 266 &&
      unit.castState.missileSpawned === true &&
      unit.states.has(12)
    ) {
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      stepBladeFuryDo0x6FAF13A0(this, unit, unit.castState.targetX, unit.castState.targetY, sLvl)
    } else if (!unit.dead && unit.castState && CLT_DO54_INFERNO_113C[unit.castState.skillId] !== undefined) {
      const chSkillId = unit.castState.skillId
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo54InfernoTick113c(
        this,
        unit,
        chSkillId,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
      )
      unit.castState.missileSpawned = true
    } else if (!unit.dead && unit.castState && unit.castState.skillId === 193) {
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo56DiabLightTick113c(
        this,
        unit,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
      )
      unit.castState.missileSpawned = true
    } else if (!unit.dead && unit.castState && unit.castState.skillId === 282) {
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo71ImpInfernoTick113c(
        this,
        unit,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
      )
      unit.castState.missileSpawned = true
    } else if (
      !unit.dead &&
      unit.castState &&
      unit.castState.skillId === 311 &&
      unit.states.has(12)
    ) {
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo77MonInfernoSentryTick0x6FB75BA0(
        this,
        unit,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
      )
      unit.castState.missileSpawned = true
    } else if (
      !unit.dead &&
      unit.castState &&
      unit.castState.skillId === 164 &&
      unit.castState.missileSpawned === true &&
      Number((unit.castState as any).andarialSprayStep ?? 0) < 9
    ) {
      const step = Number((unit.castState as any).andarialSprayStep ?? 0)
      const sLvl = Math.max(1, unit.castState.missileSkillLevel ?? unit.skillLevel ?? 1)
      spawnCltDo48AndrialSprayStep0x6FB073A0(
        this,
        unit,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
        step,
      )
      ;(unit.castState as any).andarialSprayStep = step + 1
    } else if (!unit.dead && unit.castState && unit.castState.skillId === 198) {
      const step256 = Math.max(1, unit.castState.stepSpeed256 ?? unit.animStepSpeed256 ?? 256)
      unit.castState.dwFrame = (unit.castState.dwFrame ?? 0) + step256
      stepCltDo59DiabRun0x6FB06790(this, unit, unit.castState.targetX, unit.castState.targetY)
      unit.castState.missileSpawned = true
    } else if (!unit.dead && unit.castState && unit.castState.skillId === 216) {
      const step256 = Math.max(1, unit.castState.stepSpeed256 ?? unit.animStepSpeed256 ?? 256)
      advanceQueenDeathSequenceTick0x6FB07860(this, unit, step256)
      if (unit.castState) unit.castState.missileSpawned = true
    } else if (!unit.dead && unit.castState && (unit.castState.skillId === 41 || unit.castState.skillId === 230)) {
      const chSkillId = unit.castState.skillId as 41 | 230
      const sLvl =
        unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
          ? Math.max(1, this._self.skills.get(chSkillId) ?? unit.skillLevel ?? 1)
          : Math.max(1, unit.skillLevel ?? 1)
      spawnCltDo24InfernoTick0x6FB24930(
        this,
        unit,
        chSkillId,
        unit.castState.targetX,
        unit.castState.targetY,
        sLvl,
      )
      unit.castState.missileSpawned = true
    }

    // 3. Unit overlays already advanced BEFORE per-unit tick in 0x6FADB1E0 step 2 above.

    // 4. Drain per-unit queued packets (unit+0xd8, 0x6fadb290 -> 0x6fb5bc20, #1708)
    if (this._units.has(unit.key) && unit.queuedPackets.length > 0) {
      objectNowMs ??= this.resolveEventNowMs(nowMs)
      const prevDraining = this._drainingQueuedUnitPacket
      this._drainingQueuedUnitPacket = true
      try {
        while (unit.queuedPackets.length > 0 && this._units.has(unit.key)) {
          const pkt = unit.queuedPackets.shift()!
          if (pkt.type === 'UnitMode') {
            this.applyUnitModeImmediate(unit, pkt, objectNowMs)
          } else {
            this.apply(pkt, objectNowMs)
          }
          if (this._queuedUnitPacketDrainListeners.size > 0) {
            for (const listener of this._queuedUnitPacketDrainListeners) {
              listener(unit, pkt)
            }
          }
        }
      } finally {
        this._drainingQueuedUnitPacket = prevDraining
      }
    }
  }
}

/**
 * 1.13c MissCltDoFunc[8] (`0x6FB691C0`) running BEFORE `CltDo[1]`; returns `true` when the missile was removed
 * (`CltSubMissile1 < 0 -> 0x6FB61720`). Uses prior-step `_cltNewSubtile` (`#10203`), integer `(Math.floor(prevX), Math.floor(prevY))`,
 * inherits `unit.skillLevel` (`#11029`), sets `flags = 0x1` (no `0x8` SubLoop extension), and runs `0x6FB60F40` sub-init
 * (parent-seeded altitude jitter, sub-seeded random start frame, and locked direction).
 */
function stepCltDo8Trail(
  this: ClientWorldInternal,
  unit: ClientUnit,
  row: MissileCltColsRow113c,
  prevX: number,
  prevY: number,
  elapsed: number,
): boolean {
  const decision = cltDo8Decide(row, elapsed, Boolean((unit as any)._cltNewSubtile))
  if (decision.kind === 'remove') {
    this._units.delete(unit.key)
    return true
  }
  if (decision.kind === 'skip') return false
  const px = Math.floor(prevX)
  const py = Math.floor(prevY)
  const seg = this.spawnMissileByKey(
    decision.sub.name,
    px,
    py,
    px + (unit.vx ?? 0),
    py + (unit.vy ?? 0),
    {
      classId: decision.sub.id,
      ownerType: unit.ownerType,
      ownerId: unit.ownerId,
      sourceSkillId: unit.sourceSkillId,
      skillLevel: unit.skillLevel,
      direction: unit.direction,
      fixedDirection: true,
    },
  )
  const init = cltDo8SubInit(decision.sub, unit.seed, seg.seed)
  seg.vx = 0
  seg.vy = 0
  seg.altitude = init.altitude
  // 1.13c D2Client.dll 0x6FB60F40 (`0x6FB60FA1..0x6FB60FC0`): static 3D trajectory (0, 0, z << 11) so non-lightninghit
  // sub-missiles (e.g. `viper_firecloud` #651) hold constant altitude instead of falling from 240px on Tick 1.
  seg.traj3d = {
    z: init.altitude << TRAJ_FIXED_SHIFT,
    vz: 0,
    az: 0,
    targetZ: init.altitude,
    rising: false,
    stopped: true,
  }
  seg.frame = init.initialFrame
  seg.initialFrame = init.initialFrame
  return false
}

/** Overlay.txt row names the ClientFn handlers attach (row 72 = `npcalert`). */
const CLIENTFN_OVERLAY_TOKENS: Readonly<Record<number, string>> = { [CLIENTFN_NPCALERT_OVERLAY]: 'npcalert' }

/**
 * Run one object's Objects.txt ClientFn (0x6fad4680) for the 25 Hz frame and apply its effects.
 *
 * @returns `'removed'` when the handler removed the unit, `'suppressModeSound'` when ClientFn returned 0 (skipping 0x6FAD37E0 only), else `'ok'`.
 */
function runObjectClientFnStep(
  this: ClientWorldInternal,
  unit: ClientUnit,
  record: ObjectsTxtRecord113c,
  nowMs: number,
): 'ok' | 'removed' | 'suppressModeSound' {
  const effects = runObjectClientFn113c(unit, record.clientFn, {
    nowMs,
    record,
    // D2Common #10522 between the object (Objects.txt SizeX; the generated meta omits a 0) and the local player
    // (size 2).
    distanceToLocalPlayer: () =>
      unitDistance113c(unit.x, unit.y, CANONICAL_113C_OBJECTS[unit.classId]?.sizeX ?? 0, this._self.x, this._self.y, 2),
    getQuestBit: (questId: number, bit: number) => {
      const qWord = this._quests[questId] ?? this._gameQuestLog[questId] ?? 0
      return (qWord & (1 << bit)) !== 0
    },
    canInterruptPlayer: () => {
      const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
      if (!selfUnit) return true
      if (selfUnit.mode === 1 || selfUnit.mode === 5) return true
      return selfUnit.castState === undefined
    },
  })
  for (const effect of effects) {
    switch (effect.kind) {
      case 'setMode':
        // The handler already wrote unit.mode; restart the mode's animation (#10595 / #11090).
        unit.modeStartedAtMs = nowMs
        unit.animStartedAtMs = nowMs
        unit.modeElapsedMs = 0
        unit.modeUntilMs = undefined
        unit.modeDurationMs = undefined
        unit.animStepSpeed256 = undefined
        unit.animEffRate = undefined
        if (Number.isInteger(unit.mode) && unit.mode >= 0 && unit.mode < record.lit.length) {
          resetObjectAnim(unit, record)
        }
        break
      case 'addOverlay': {
        const token = CLIENTFN_OVERLAY_TOKENS[effect.overlay]!
        if (!unit.overlays.some((o) => o.token === token)) this.attachUnitOverlay(unit, token, true)
        break
      }
      case 'removeOverlay': {
        const token = CLIENTFN_OVERLAY_TOKENS[effect.overlay]!
        // 0x6fb19660: remove only the first matching overlay node (incl. chained follow-ups).
        removeUnitOverlay113c(unit, token)
        break
      }
      case 'removeUnit':
        this.apply({ type: 'UnitRemove', unitType: 2, id: unit.id })
        return 'removed'
      case 'playSound':
        this.pushSoundRequest({
          soundId: effect.soundId,
          unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
        break
      case 'modeSound':
        for (const snd of updateObjectModeSound113c(unit, record)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
        break
      case 'autoInteractQuest39': {
        // 0x6FAD61F0: stop local player path (#10159), clear active cast/target, queue object interact (2, objId).
        const selfPlayer = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
        if (selfPlayer) {
          selfPlayer.moving = false
          selfPlayer.moveMode = 'stop'
          selfPlayer.targetX = selfPlayer.x
          selfPlayer.targetY = selfPlayer.y
          selfPlayer.targetUnit = undefined
          this.clearUnitCastState(selfPlayer)
          this._self.moving = false
          this._self.targetX = selfPlayer.x
          this._self.targetY = selfPlayer.y
        }
        this._pendingQuestObjectInteract = { objectId: unit.id, mode: unit.mode }
        this.updateObjectCollisionFootprint(unit)
        break
      }
      case 'suppressModeSound':
        // 0x6FAD4EC3 / 0x6FAD4F90 / 0x6FAD5030: ClientFn 4/5/6 returns 0 to suppress caller 0x6FAD37E0 replay only.
        return 'suppressModeSound'
      case 'harrogathZooAmbient': {
        // 0x6FAD5D30 -> 0x6FACE070: spawn 2..4 client-only chickens (classId 0x95 = 149, dwFlags |= 0x200000).
        const spawnCount = Math.max(2, Math.min(4, effect.count))
        for (let ci = 0; ci < spawnCount; ci++) {
          const cid = 0x76000000 + ((unit.id * 16 + ci) & 0x00ffffff)
          if (!this._units.has(makeUnitKey('monster', cid))) {
            const cx = unit.x + (ci % 2 === 0 ? 1 : -1) * (1 + Math.floor(ci / 2))
            const cy = unit.y + (ci < 2 ? 1 : -1)
            this.apply({
              type: 'UnitAssign',
              unit: { unitType: 'monster', id: cid, classId: 149, x: cx, y: cy, mode: 1, lifePct: 128 },
            })
            const spawnedChicken = this._units.get(makeUnitKey('monster', cid))
            if (spawnedChicken) {
              spawnedChicken.flags = (spawnedChicken.flags | 0x200000) >>> 0
            }
          }
        }
        break
      }
    }
  }
  return 'ok'
}

/** Safe MISSILE_CLASS_ID_TO_KEY lookup returning undefined for out-of-range ids (matches 0x6fb630f6). */
function missileKeyByIdStrict113c(id: number): string | undefined {
  return Number.isInteger(id) && id >= 0 ? MISSILE_CLASS_ID_TO_KEY[id] : undefined
}
