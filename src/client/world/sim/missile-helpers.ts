/**
 * Shared leaf constants, types, and predicates for client missile simulation (`src/client/world/sim/missile-helpers.ts`).
 */

import { missileCltColsByName113c } from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES, MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import { getMonsterKindByClassId } from '../../../common/units/monsters-data.ts'
import type { ClientUnit } from '../client-unit.ts'
import { isAlliedCombatMonster113c } from '../skill-targeting-113c.ts'
import { type ClientWorldInternal, getMissileCollideType113c } from '../world-skill-state-tables.ts'

export type CachedStepMissileRow = ClientUnit['cachedStepMissileRow']
export type MissileTraj3d = ClientUnit['traj3d']
export type MissileSeed = NonNullable<ClientUnit['missileSeed']>
export type FinalizeImpactFn = (suppressDefaultExplosion?: boolean) => boolean

/**
 * 1.13c Missiles.txt row #233 (`fistoftheheavensdelay`) + Skills.txt row #121 (`Fist of the Heavens`):
 * MissileCltHitFunc[26] (0x6FB6AD40) resolves:
 * - radius = cHitPar1 > 0 ? cHitPar1 : Skill_aurarangecalc (20)
 * - count = cHitPar2 > 0 ? cHitPar2 : Skill_calc4 (ln12 = Param1 + (slvl - 1) * Param2 = 6 + (slvl - 1))
 * - filter = Skill_aurafilter (42375 = 0xA587: living, hostile, attackable monsters, not in town)
 * - submissile = CltHitSubMissile1 ('fistoftheheavensbolt' #234)
 */
export const FISTOFTHEHEAVENSDELAY_113C = Object.freeze({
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

export const NEXT_DELAY_STATE_ID_113C = 86

export function isMonsterUndead113c(m: ClientUnit): boolean {
  const mExt = m as ClientUnit & { readonly isUndead?: unknown }
  if (typeof mExt.isUndead === 'boolean') {
    return mExt.isUndead
  }
  return getMonsterKindByClassId(m.classId)?.isUndead ?? false
}

export function isMonsterDemon113c(m: ClientUnit): boolean {
  const mExt = m as ClientUnit & { readonly isDemon?: unknown }
  if (typeof mExt.isDemon === 'boolean') {
    return mExt.isDemon
  }
  return getMonsterKindByClassId(m.classId)?.isDemon ?? false
}

export function isFriendlyTargetForMissile113c(
  world: ClientWorldInternal,
  missile: ClientUnit,
  target: ClientUnit,
): boolean {
  const targetExt = target as ClientUnit & { readonly isFriendly?: boolean }
  if (targetExt.isFriendly === true) return true
  if (targetExt.isFriendly === false) return false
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
export function isUnitDead113c(u: ClientUnit | undefined): boolean {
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
export function getMissileFrameAcc256(unit: ClientUnit): number {
  const curInt = Math.floor(unit.frame ?? unit.initialFrame ?? 0)
  if (
    typeof unit._frameAcc256 !== 'number' ||
    (unit._lastSetFrame !== undefined && curInt !== unit._lastSetFrame)
  ) {
    unit._frameAcc256 = curInt << 8
    unit._lastSetFrame = curInt
  }
  return unit._frameAcc256
}

export function setMissileFrameAcc256(unit: ClientUnit, frameAcc256: number, totalFrames: number): void {
  unit._frameAcc256 = frameAcc256
  const clamped = Math.max(0, Math.min(Math.max(1, totalFrames) - 1, frameAcc256 >> 8))
  unit._lastSetFrame = clamped
  unit.frame = clamped
}

/**
 * 1.13c `D2Common.#10426` (`IsAtEndOfFrameCycle`, `0x6FD7EF30`):
 * returns true when `(nGfxCurrentFrame + wAnimSpeed) >= (totalFrames << 8)`,
 * where `wAnimSpeed = animSpeed << 4` (`AnimSpeed=16 -> 256 = 1.0 frame/tick`).
 */
export function isMissileAtEndOfFrameCycle113c(unit: ClientUnit): boolean {
  const totalFrames = Math.max(1, unit.totalFrames ?? 1)
  const wAnimSpeed = Math.max(1, unit.animSpeed ?? 16) << 4
  const frameAcc256 = getMissileFrameAcc256(unit)
  return frameAcc256 + wAnimSpeed >= (totalFrames << 8)
}

/** Resolves the revealed room key containing `(subX, subY)`, or `null` when no rooms are revealed / unmatched. */
export function resolveRevealedRoomKeyAt(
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
export function resolveOwnerTargetCoords0x6FB51340(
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
export function evaluateCltHit40HealingBolt113c(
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

/**
 * 1.13c D2Client.dll 0x6FB6308E..0x6FB630CB (`CltDo[2]` viewport check):
 * Tests whether a missile's projected screen position lies within `[0..winW]` horizontally and
 * `[-8..winH+56]` vertically relative to the local player camera center.
 */
export function isMissileOnScreen113c(world: ClientWorldInternal, unit: ClientUnit): boolean {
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

export function ensureCachedMissileRows(unit: ClientUnit): void {
  const key = unit.missileKey ?? ''
  if (unit.cachedMissileRowsKey === key) return
  const cltRow = key.length > 0 ? missileCltColsByName113c(key) : undefined
  unit.cachedMissileRowsKey = key
  unit.cachedStepMissileRow = CANONICAL_113C_MISSILES[key]
  unit.cachedCltMissileRow = cltRow
  unit.cachedMissileCollideType = cltRow !== undefined ? cltRow.collideType : getMissileCollideType113c(key)
}

/** Safe MISSILE_CLASS_ID_TO_KEY lookup returning undefined for out-of-range ids (matches 0x6fb630f6). */
export function missileKeyByIdStrict113c(id: number): string | undefined {
  return Number.isInteger(id) && id >= 0 ? MISSILE_CLASS_ID_TO_KEY[id] : undefined
}
