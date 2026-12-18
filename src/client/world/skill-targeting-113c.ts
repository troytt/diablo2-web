/**
 * Diablo II v1.13c Client Skill Targeting, Area Search, Rollback, Scatter & Martial Arts Helpers
 * (`src/client/world/skill-targeting-113c.ts`).
 *
 * Implements authoritative D2Client.dll v1.13c skill primitives:
 * - `0x6FB51620` / `0x6FB51860` / `0x6FB509F0` / `0x6FB51A50` / `0x6FB51AD0`: unit filter & ascending-GUID
 *   wrap-around target search (used by Zeal/Fend/Fury, Strafe, Lightning Strike, Chain Lightning, Double Swing/Frenzy, Leap Attack).
 * - `0x6FB51D2E..0x6FB51D9E`: `Skills.txt` `LineOfSight` (`1..5 -> masks 0x4, 0x1C09, 0x180, 0x804, 0x805`).
 * - `0x6FB51410` & `0x6FB51540`: missile spawn collision mask `0x05` & stationary `distSq <= 10000` gates.
 * - `0x6FB505F0`: animation frame rollback (`trunc((100 - pct) * (frame >> 8) / 100) << 8`).
 * - `0x6FB50A30`: player bow/crossbow ammo verification (`CltSt[13]` Strafe).
 * - `0x6FB52380` + `0x6FB50650`: `SpawnScatteredDiagonalMissiles` (Corpse Explosion & RegurgitatorEat).
 * - `D2Common.#10709` (`0x6FDA0D40`): bow/crossbow arrow-modifier override (`stat 157 magicarrow`, `stat 158 explodingarrow`).
 * - `0x6FAF0200` / `0x6FAF0DF0` / `0x6FAF0F00` / `0x6FAF1000` / `0x6FAF1100`: Assassin Martial Arts release patterns.
 */

import {
  SEED_InitLowSeed,
  SEED_RollLimitedRandomNumber,
  SEED_RollRandomNumber,
  type D2SeedStrc,
} from '../../common/rng/d2-rng.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { isMonsterSubmergedMode113c } from '../../common/units/monai-113c.ts'
import { MONSTATS_113C_ROWS, getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { getMonsterSizeXByHcIdx } from '../../common/units/monster-mapping.ts'
import { dir64FromPoints } from '../../common/units/direction.ts'
import { getAttackWeaponInfo, isInMeleeRange113c } from '../../common/skills/weapon-combat-meta.ts'
import { stepMissileSubtileRay113c } from '../../common/skills/missile-size-footprint-113c.ts'
import {
  HIT_CLASS_SOUND_TABLE_0x6FBA5538,
  resolvePlayerHitClassIndex113c,
} from '../../common/audio/hit-class-sound-113c.ts'
import { unitTypeFromId, unitTypeToId, type ItemData } from '../../netproto/index.ts'
import { areClientUnitsHostile0x6FB562A0, isUnitDead0x6FB55440 } from './state-funcs-113c.ts'
import type { ClientUnit } from './client-unit.ts'
import type { ClientWorldInternal } from './world-skill-state-tables.ts'

function isMonsterUndeadLocal113c(m: ClientUnit): boolean {
  const mAny = m as unknown as { isUndead?: unknown }
  if (typeof mAny.isUndead === 'boolean') {
    return mAny.isUndead
  }
  return getMonsterKindByClassId(m.classId)?.isUndead ?? false
}

/**
 * `D2Client.dll 0x6FB55F70` -> `0x6FADA0B0` + `D2Common.#10392`:
 * Strictly resolves the caster's explicit `(unitType, id)` target unit (monster OR player, living or dead),
 * clearing stale `caster.targetUnit` if the unit is no longer present. Never falls back to proximity bystanders.
 */
export function resolveExplicitTargetUnit0x6FB55F70(
  world: ClientWorldInternal,
  caster: ClientUnit,
): ClientUnit | undefined {
  const ref = caster.targetUnit
  if (ref === undefined) return undefined
  const target = world.getUnit(ref.unitType as any, ref.id)
  if (!target) {
    caster.targetUnit = undefined
    return undefined
  }
  if (target === caster || target.unitType === 'missile') return undefined
  return target
}

/**
 * Resolves a unit's (or trap owner's) hard/base skill level (`D2Common.#10968` `bBonus = 0`, `skill('X'.blvl)`).
 * Never reads `ItemStatCost` stats `251/256/262` and never leaks local `_self.skills` onto remote casters/traps.
 */
export function resolveOwnerBaseSkillLevel113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): number {
  let owner: ClientUnit | undefined = caster
  if (caster.unitType === 'monster' && caster.ownerId !== undefined) {
    owner = world.getUnit('player', caster.ownerId)
    if (!owner) return 0
  }
  const explicitBase = owner.baseSkillLevels?.get(skillId)
  if (explicitBase !== undefined) return Math.max(0, Math.trunc(explicitBase))
  const isSelfOwner =
    owner.unitType === 'player' && (owner.id === world.selfId || world.selfId === 0)
  if (isSelfOwner) {
    const entryBase = world._self.skillEntries?.get(skillId)?.baseLevel
    if (entryBase !== undefined) return Math.max(0, Math.trunc(entryBase))
  }
  const unitNative = owner.skills.get(skillId)
  if (unitNative !== undefined) return Math.max(0, Math.trunc(unitNative))
  return 0
}

/** `D2MonStatsTxt` flag bit `0x1b` (`noAura`): derived directly from canonical 1.13c `MONSTATS_113C_ROWS`. */
const MONSTATS_NO_AURA_HCIDX_113C: ReadonlySet<number> = new Set(
  MONSTATS_113C_ROWS.filter((r) => r.noAura).map((r) => r.hcIdx),
)

/**
 * Exact 48 v1.13c `Skills.txt` rows with non-zero `LineOfSight` (`+0x18F`, `D2Client.dll 0x6FB51D2E..0x6FB51D9E`).
 * All 48 rows specify `LineOfSight = 4` (mask `0x804` = `COLLIDE_MISSILE_BARRIER | COLLIDE_DOOR`).
 */
export const SKILL_LINE_OF_SIGHT_113C: Readonly<Record<number, number>> = Object.freeze({
  8: 4, 17: 4, 28: 4, 32: 4, 42: 4, 51: 4, 56: 4, 59: 4, 62: 4, 66: 4, 71: 4, 72: 4,
  75: 4, 76: 4, 77: 4, 78: 4, 81: 4, 82: 4, 85: 4, 86: 4, 87: 4, 88: 4, 90: 4, 91: 4,
  94: 4, 95: 4, 121: 4, 221: 4, 222: 4, 226: 4, 227: 4, 231: 4, 234: 4, 236: 4, 237: 4, 241: 4,
  244: 4, 245: 4, 246: 4, 247: 4, 249: 4, 253: 4, 261: 4, 262: 4, 268: 4, 271: 4, 272: 4, 276: 4,
})

/** Maps `Skills.txt` `LineOfSight` (`1..5`) to `D2Common.#10479` collision mask (`0x6FB51D6A..0x6FB51D8B`). */
export function lineOfSightMask113c(losType: number): number {
  switch (losType) {
    case 1: return 0x0004
    case 2: return 0x1c09
    case 3: return 0x0180
    case 4: return 0x0804
    case 5: return 0x0805
    default: return 0
  }
}

/** True when `world` has any collision source registered (map grid, missile checker, or explicit blocked subtiles). */
function worldHasCollisionData(world: ClientWorldInternal): boolean {
  return (
    world._collisionChecker !== null ||
    world._missileCollisionChecker !== null ||
    world._blockedSubTiles.size > 0 ||
    world._missileBlockedSubTiles.size > 0
  )
}

/**
 * `D2Client.dll 0x6FB51D2E..0x6FB51D9E`: `Skills.txt` `LineOfSight` (`1..5`) check via `D2Common.#10479`.
 * Returns `true` if `skillId` has no `LineOfSight`, if no collision data is loaded, or if the ray is clear.
 */
export function checkSkillLineOfSight0x6FB51D2E(
  world: ClientWorldInternal,
  caster: ClientUnit,
  targetX: number,
  targetY: number,
  skillId: number,
  overrideLosType?: number,
): boolean {
  const losType = overrideLosType ?? SKILL_LINE_OF_SIGHT_113C[skillId] ?? 0
  if (losType === 0) return true
  const mask = lineOfSightMask113c(losType)
  if (mask === 0) return false
  if (!worldHasCollisionData(world)) return true

  const sx = Math.floor(caster.x)
  const sy = Math.floor(caster.y)
  const tx = Math.floor(targetX)
  const ty = Math.floor(targetY)
  if (sx === tx && sy === ty) return true

  const pts = stepMissileSubtileRay113c(sx, sy, tx, ty, 1)
  for (const pt of pts) {
    if (mask === 0x0004 || mask === 0x0804) {
      if (world.isSubTileMissileBlocked(pt.x, pt.y, 3)) return false
    } else if (mask === 0x0805) {
      if (world.isSubTileMissileBlocked(pt.x, pt.y, 8)) return false
    } else {
      if (world.isSubTileBlocked(pt.x, pt.y)) return false
    }
  }
  return true
}

/**
 * `D2Client.dll 0x6FB51410` -> `D2Common.#10303(pRoom, tx, ty, msl.Size, msl.Size, 0x05)`:
 * Checks `COLLIDE_WALL | MISSILE_BARRIER` (`0x05`) at target coordinates before spawning ground-target skills
 * (`CltDo[28]` Meteor/Blizzard/VampireMeteor/MonBlizzard/Fissure, `CltDo[26]` Fire Wall).
 */
export function checkMissileSpawnCollision0x6FB51410(
  world: ClientWorldInternal,
  tx: number,
  ty: number,
  missileSize = 1,
): boolean {
  if (!worldHasCollisionData(world)) return true
  const ix = Math.floor(tx)
  const iy = Math.floor(ty)
  const half = Math.max(0, Math.floor((missileSize - 1) / 2))
  for (let dy = -half; dy <= half; dy++) {
    for (let dx = -half; dx <= half; dx++) {
      if (
        world.isSubTileMissileBlocked(ix + dx, iy + dy, 8) ||
        world.isSubTileBlocked(ix + dx, iy + dy)
      ) {
        return false
      }
    }
  }
  return true
}

/**
 * `D2Client.dll 0x6FB51540` (`0x6FB51589`): stationary target-spawn coordinate & distance gate.
 * Requires non-zero integer coordinates (`tx !== 0 && ty !== 0`) and `distSq(caster, target) <= 10000` (100 subtiles).
 */
export function checkStationarySpawnRange0x6FB51540(
  caster: Pick<ClientUnit, 'x' | 'y'>,
  tx: number,
  ty: number,
): boolean {
  const ix = Math.floor(tx)
  const iy = Math.floor(ty)
  if (ix === 0 || iy === 0) return false
  const dx = ix - Math.floor(caster.x)
  const dy = iy - Math.floor(caster.y)
  return dx * dx + dy * dy <= 10000
}

/** Resolves effective melee range adder (`D2Common.#11133`) for a caster unit. */
export function getUnitMeleeRange0x6FABC700(world: ClientWorldInternal, caster: ClientUnit): number {
  if (caster.unitType === 'player') {
    const isSelf = caster.id === world.selfId || world.selfId === 0
    if (isSelf && typeof world.getSelfWeaponRangeAdder === 'function') {
      return Math.max(1, 1 + world.getSelfWeaponRangeAdder())
    }
    return 1
  }
  return Math.max(1, getMonsterSizeXByHcIdx(caster.classId))
}

/**
 * Exact `D2Client.dll 0x6FB51620` unit filter predicate across all active v1.13c filter bits:
 * - `0x0001`: player units
 * - `0x0002`: monster units
 * - `0x0004`: undead monsters only (`isMonsterUndead113c`)
 * - `0x0080`: `UNITFLAG_CANBEATTACKED` (excludes hidden/noDraw/submerged/cleared-selectable)
 * - `0x0100`: target not in town
 * - `0x0200`: clear LOS ray (`COLLIDE_MISSILE_BARRIER` mask `0x04`)
 * - `0x1000`: dead units (`mode 12/17`) instead of living units
 * - `0x8000`: hostile (`AreUnitsHostile` `0x6FB562A0`)
 * - `0x20000`: within melee range (`D2Common.#11138`)
 * - `0x80000`: excludes units carrying `STATE_JUSTHIT` (`86`)
 */
export function matchesUnitFilter0x6FB51620(
  world: ClientWorldInternal,
  owner: ClientUnit,
  target: ClientUnit,
  filter: number,
): boolean {
  if (target.unitType === owner.unitType && target.id === owner.id) return false
  if (target.unitType === 'player') {
    if ((filter & 0x0001) === 0) return false
    const wantDead = (filter & 0x1000) !== 0
    const dead = target.dead || target.mode === 0 || target.mode === 17
    if (wantDead ? !dead : dead) return false
  } else if (target.unitType === 'monster') {
    if ((filter & 0x0002) === 0) return false
    const wantDead = (filter & 0x1000) !== 0
    const dead = isUnitDead0x6FB55440(target)
    if (wantDead ? !dead : dead) return false
    if ((filter & 0x0004) !== 0 && !isMonsterUndeadLocal113c(target)) return false
  } else {
    return false
  }

  if ((filter & 0x0080) !== 0) {
    if (target.hidden || target.clientNoDraw) return false
    if (
      target.unitType === 'monster' &&
      isMonsterSubmergedMode113c(
        target.classId,
        target.mode,
        target.castState?.skillId ?? target.lastSkillId,
      )
    ) {
      return false
    }
  }

  if ((filter & 0x0100) !== 0) {
    const tgtArea =
      world._revealedRooms.size > 0
        ? world.resolveAreaFromRevealedRooms(target.x, target.y)
        : world.areaId
    if ((target as { inTown?: boolean }).inTown === true || isTownLevel(tgtArea)) return false
  }

  if ((filter & 0x8000) !== 0) {
    if (!areClientUnitsHostile0x6FB562A0(world, owner, target)) return false
  }

  if ((filter & 0x20000) !== 0) {
    const ownerSize = owner.unitType === 'monster' ? getMonsterSizeXByHcIdx(owner.classId) : 2
    const targetSize = target.unitType === 'monster' ? getMonsterSizeXByHcIdx(target.classId) : 2
    const isSelf = owner.unitType === 'player' && (owner.id === world.selfId || world.selfId === 0)
    const rangeAdder =
      isSelf && typeof world.getSelfWeaponRangeAdder === 'function'
        ? world.getSelfWeaponRangeAdder()
        : 0
    const collisionFn = worldHasCollisionData(world)
      ? (x: number, y: number) => world.isSubTileBlocked(x, y)
      : null
    if (
      !isInMeleeRange113c(
        owner.x,
        owner.y,
        ownerSize,
        target.x,
        target.y,
        targetSize,
        rangeAdder,
        false,
        collisionFn,
        target.unitType === 'monster' ? target.classId : undefined,
      )
    ) {
      return false
    }
  }

  if ((filter & 0x80000) !== 0) {
    if (target.states.has(86)) return false
  }

  if ((filter & 0x0200) !== 0 && worldHasCollisionData(world)) {
    const rayPts = stepMissileSubtileRay113c(
      Math.floor(owner.x),
      Math.floor(owner.y),
      Math.floor(target.x),
      Math.floor(target.y),
      1,
    )
    for (const pt of rayPts) {
      if (world.isSubTileMissileBlocked(pt.x, pt.y, 3)) return false
    }
  }

  return true
}

export interface GuidSearchResult113c {
  readonly target: ClientUnit | undefined
  readonly count: number
}

/**
 * Core `D2Client.dll 0x6FB51860` + `0x6FB509F0` ascending-`dwUnitId` wrap-around target selector:
 * Picks the valid candidate with the SMALLEST unsigned `dwUnitId > (excludedGuid >>> 0)`, wrapping to the
 * smallest unsigned `dwUnitId <= (excludedGuid >>> 0)` when none is strictly greater (e.g. `excludedGuid = -1`
 * selects the overall smallest unsigned `dwUnitId`).
 */
export function searchNextTargetByGuid0x6FB51860(
  world: ClientWorldInternal,
  owner: ClientUnit,
  sourceX: number,
  sourceY: number,
  radius: number,
  rawFilter: number,
  excludedGuid = -1,
  excludeNoAura = false,
): GuidSearchResult113c {
  if (!(radius > 0)) return { target: undefined, count: 0 }
  const filter = rawFilter !== 0 ? rawFilter >>> 0 : 0x583
  if ((filter & 0x2000) !== 0) {
    const srcArea =
      world._revealedRooms.size > 0
        ? world.resolveAreaFromRevealedRooms(sourceX, sourceY)
        : world.areaId
    if (isTownLevel(srcArea)) return { target: undefined, count: 0 }
  }

  const cx = Math.floor(sourceX)
  const cy = Math.floor(sourceY)
  const r = Math.trunc(radius)
  const rSq = r * r
  const exclU32 = excludedGuid >>> 0

  let bestAbove: ClientUnit | undefined
  let bestAboveId = 0xffffffff
  let bestWrap: ClientUnit | undefined
  let bestWrapId = exclU32
  let count = 0

  const seen = new Set<string>()
  const visit = (cand: ClientUnit): void => {
    const unitKey = cand.key ?? `${cand.unitType}:${cand.id}`
    if (seen.has(unitKey)) return
    seen.add(unitKey)
    const dx = Math.floor(cand.x) - cx
    const dy = Math.floor(cand.y) - cy
    if (dx * dx + dy * dy > rSq) return
    if (excludeNoAura && cand.unitType === 'monster' && MONSTATS_NO_AURA_HCIDX_113C.has(cand.classId)) {
      return
    }
    if (!matchesUnitFilter0x6FB51620(world, owner, cand, filter)) return

    const idU32 = cand.id >>> 0
    // Exact 0x6FB509F0:
    //   if (id > excludedGuid && id < bestAboveId) -> bestAbove = cand
    //   else if (id <= bestWrapId) -> bestWrap = cand
    if (idU32 > exclU32 && idU32 < bestAboveId) {
      bestAboveId = idU32
      bestAbove = cand
    } else if (idU32 <= bestWrapId) {
      bestWrapId = idU32
      bestWrap = cand
    }
    count++
  }

  if ((filter & 0x0002) !== 0) {
    for (const m of world._monsters.values()) visit(m)
  }
  if ((filter & 0x0001) !== 0) {
    for (const p of world._units.playerUnits()) visit(p)
  }

  return {
    target: bestAbove ?? bestWrap,
    count,
  }
}

/**
 * `D2Client.dll 0x6FB51A50` (`FindNextTargetByGuid`): ORs `filter` with `0xA280`
 * (`hostile 0x8000 | non-town 0x2000 | LOS mask 4 [0x200] | CANBEATTACKED 0x80`) and runs
 * `0x6FB51860` with ascending-GUID wrap-around callback `0x6FB509F0`.
 */
export function findNextTargetByGuid0x6FB51A50(
  world: ClientWorldInternal,
  owner: ClientUnit,
  sourceX: number,
  sourceY: number,
  radius: number,
  filter = 0x0003,
  excludedGuid = -1,
  excludeNoAura = false,
): GuidSearchResult113c {
  return searchNextTargetByGuid0x6FB51860(
    world,
    owner,
    sourceX,
    sourceY,
    radius,
    (filter | 0xa280) >>> 0,
    excludedGuid,
    excludeNoAura,
  )
}

/**
 * `D2Client.dll 0x6FB51AD0` (`CountTargetsInArea`): ORs `filter` with `0xA783` and counts
 * all matching units via callback `0x6FB50740`.
 */
export function countTargetsInArea0x6FB51AD0(
  world: ClientWorldInternal,
  owner: ClientUnit,
  sourceX: number,
  sourceY: number,
  radius: number,
  filter = 0,
): number {
  return searchNextTargetByGuid0x6FB51860(
    world,
    owner,
    sourceX,
    sourceY,
    radius,
    (filter | 0xa783) >>> 0,
    -1,
    false,
  ).count
}

/**
 * `D2Client.dll 0x6FB505F0`: animation rollback formula used by `CltDo[21]` (Zeal/Fend/Fury) and
 * `CltDo[20]` (Strafe): `dwFrame = trunc((100 - pct) * (dwFrame >> 8) / 100) << 8`.
 */
export function rollbackUnitFrame0x6FB505F0(dwFrame: number, rollbackPct: number): number {
  const curFrameInt = dwFrame >> 8
  const rolledInt = Math.trunc(((100 - rollbackPct) * curFrameInt) / 100)
  return rolledInt << 8
}

/**
 * `D2Client.dll 0x6FAD2280` -> `0x6FBA5538[(hitClass & 0xF) * 8]`: resolves the weapon swing sound ID
 * for a player or monster unit (used by Zeal/Fend/Fury `CltDo[21]`, Double Swing/Frenzy `CltDo[39]`,
 * Charge `CltDo[37]`, and Leap Attack `CltDo[44]`).
 */
export function resolveWeaponSwingSoundId0x6FAD2280(
  world: ClientWorldInternal,
  caster: ClientUnit,
): number {
  let hitClassIdx = 1
  if (caster.unitType === 'player') {
    const isSelf = caster.id === world.selfId || world.selfId === 0
    if (isSelf) {
      const activeItems: ItemData[] = []
      const r = world._containers.equipmentBySlot.get(4)
      const l = world._containers.equipmentBySlot.get(5)
      if (r) activeItems.push(r)
      if (l) activeItems.push(l)
      hitClassIdx = resolvePlayerHitClassIndex113c(activeItems)
    } else {
      const activeEq = world.resolvePlayerActiveEquipment?.(caster.id, false)
      hitClassIdx = resolvePlayerHitClassIndex113c(activeEq)
    }
  } else if (caster.hitClass !== undefined) {
    hitClassIdx = caster.hitClass & 0x0f
  }
  const entry = HIT_CLASS_SOUND_TABLE_0x6FBA5538[hitClassIdx & 0x0f]
  return entry ? entry[0] : 0
}

/**
 * `D2Client.dll 0x6FB50A30` (`SKILLS_CheckAmmo`):
 * - Non-players return `true`.
 * - Players without an active bow/crossbow return `true`.
 * - Players with a bow/crossbow return `true` when skill is `#0` and weapon grants `stat 157` (`item_magicarrow`),
 *   or when an equipped ammo stack (`aqv`/`cqv` in slot 4 or 5) has `quantity > 0`.
 */
export function checkPlayerAmmo0x6FB50A30(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
): boolean {
  if (caster.unitType !== 'player') return true
  const isSelf = caster.id === world.selfId || world.selfId === 0
  if (!isSelf) return true

  const slot4 = world._containers.equipmentBySlot.get(4)
  const slot5 = world._containers.equipmentBySlot.get(5)
  const weapon =
    (slot4 && getAttackWeaponInfo(slot4).ammoType ? slot4 : undefined) ??
    (slot5 && getAttackWeaponInfo(slot5).ammoType ? slot5 : undefined)
  if (!weapon) return true

  const info = getAttackWeaponInfo(weapon)
  if (!info.ammoType) return true

  if (skillId === 0) {
    const hasMagicArrowMod =
      weapon.stats?.some((s) => s.statId === 157 && s.value > 0) === true ||
      caster.stats.get(157) > 0
    if (hasMagicArrowMod) return true
  }

  const wantAmmoCode = info.ammoType === 'bolt' ? 'cqv' : 'aqv'
  for (const item of [slot4, slot5]) {
    if (!item) continue
    const code = (item.code ?? '').trim().toLowerCase()
    if (code === wantAmmoCode) {
      const qtyStat = item.stats?.find((s) => s.statId === 70)?.value
      const qty = qtyStat ?? (item as { quantity?: number }).quantity ?? 1
      return qty > 0
    }
  }
  return false
}

export interface BowArrowModifier113c {
  readonly missileKey: 'magicarrow' | 'explodingarrow' | 'arrow' | 'bolt'
  readonly classId: number
  readonly overrideSkillLevel?: number | undefined
  readonly isModifierOverride: boolean
}

function readItemStatValue(item: ItemData | undefined, statId: number): number {
  if (!item?.stats) return 0
  let total = 0
  for (const st of item.stats) {
    if (st.statId === statId) total += st.value
  }
  return total
}

/**
 * `D2Common.#10709` (`0x6FDA0D40`, `ITEMS_GetMissileType`):
 * Inspects ONLY active hand slots (`4`/`5`, never inactive weapon-swap slots) for an equipped bow/crossbow,
 * checks `stat 157` (`item_magicarrow` -> `magicarrow` #27, `slvl = val`) and `stat 158` (`item_explosivearrow`
 * -> `explodingarrow` #41, `slvl = val`) on both players and monsters before defaulting to `arrow` (0) / `bolt` (31).
 */
export function resolveBowArrowModifier0x6FDA0D40(
  world: ClientWorldInternal,
  caster: ClientUnit,
): BowArrowModifier113c | undefined {
  let activeWeapon: ItemData | undefined
  let baseAmmo: 'arrow' | 'bolt' | undefined

  if (caster.unitType === 'player') {
    const isSelf = caster.id === world.selfId || world.selfId === 0
    if (isSelf) {
      const s4 = world._containers.equipmentBySlot.get(4)
      const s5 = world._containers.equipmentBySlot.get(5)
      if (s4 && getAttackWeaponInfo(s4).ammoType) {
        activeWeapon = s4
        baseAmmo = getAttackWeaponInfo(s4).ammoType
      } else if (s5 && getAttackWeaponInfo(s5).ammoType) {
        activeWeapon = s5
        baseAmmo = getAttackWeaponInfo(s5).ammoType
      }
    } else {
      const activeEq = world.resolvePlayerActiveEquipment?.(caster.id, false)
      if (activeEq) {
        for (const item of activeEq) {
          const slot = (item as { equipSlot?: number; bodyLoc?: number }).equipSlot ??
            (item as { bodyLoc?: number }).bodyLoc ?? 0
          if (slot !== 0 && slot !== 4 && slot !== 5) continue
          const ammo = getAttackWeaponInfo(item).ammoType
          if (ammo) {
            activeWeapon = item
            baseAmmo = ammo
            break
          }
        }
      }
    }
  } else if (caster.unitType === 'monster') {
    if ((world._merc && caster.id === world._merc.mercId) || caster.classId === 271) {
      const m4 = world._containers.mercBySlot.get(4)
      const m5 = world._containers.mercBySlot.get(5)
      if (m4 && getAttackWeaponInfo(m4).ammoType) {
        activeWeapon = m4
        baseAmmo = getAttackWeaponInfo(m4).ammoType
      } else if (m5 && getAttackWeaponInfo(m5).ammoType) {
        activeWeapon = m5
        baseAmmo = getAttackWeaponInfo(m5).ammoType
      }
    }
  }

  if (!baseAmmo) {
    const casterAny = caster as unknown as Record<string, unknown>
    if (casterAny.isCrossbow === true) baseAmmo = 'bolt'
    else if (casterAny.isBow === true) baseAmmo = 'arrow'
    else {
      const weaponCode =
        casterAny.weaponCode ??
        casterAny.equippedWeaponCode ??
        caster.itemCode ??
        caster.itemData?.code
      const weaponType = casterAny.equippedWeaponType ?? casterAny.weaponItemType
      const weaponWclass = casterAny.wclass ?? casterAny.weaponClass
      if (typeof weaponCode === 'string' && weaponCode.trim() !== '') {
        baseAmmo = getAttackWeaponInfo({
          code: weaponCode,
          type: typeof weaponType === 'string' ? weaponType : undefined,
          wclass: typeof weaponWclass === 'string' ? weaponWclass : undefined,
        }).ammoType
      }
      if (!baseAmmo && typeof weaponType === 'string') {
        const wt = weaponType.trim().toLowerCase()
        if (wt === 'crossbow' || wt === 'xbow') baseAmmo = 'bolt'
        else if (wt === 'bow' || wt === 'abow') baseAmmo = 'arrow'
      }
      if (!baseAmmo && typeof weaponWclass === 'string') {
        const wc = weaponWclass.trim().toLowerCase()
        if (wc === 'xbw') baseAmmo = 'bolt'
        else if (wc === 'bow') baseAmmo = 'arrow'
      }
      if (!baseAmmo && caster.unitType === 'monster' && caster.classId === 271) {
        baseAmmo = 'arrow'
      }
    }
  }

  if (caster.unitType === 'player' && !baseAmmo) return undefined

  // D2Common.#10709 (0x6FDA0D40): check stat 157 (item_magicarrow) first, then stat 158 (item_explosivearrow).
  // Non-player units bypass equipped bow/xbow lookup and check stats 157/158 unconditionally.
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
  const magicArrowVal =
    readItemStatValue(activeWeapon, 157) ||
    caster.stats.get(157) ||
    (isSelf ? world._self.stats.get(157) : 0)
  if (magicArrowVal > 0) {
    return {
      missileKey: 'magicarrow',
      classId: 27,
      overrideSkillLevel: magicArrowVal,
      isModifierOverride: true,
    }
  }
  const explosiveArrowVal =
    readItemStatValue(activeWeapon, 158) ||
    caster.stats.get(158) ||
    (isSelf ? world._self.stats.get(158) : 0)
  if (explosiveArrowVal > 0) {
    return {
      missileKey: 'explodingarrow',
      classId: 41,
      overrideSkillLevel: explosiveArrowVal,
      isModifierOverride: true,
    }
  }

  if (!baseAmmo) return undefined

  return baseAmmo === 'bolt'
    ? { missileKey: 'bolt', classId: 31, isModifierOverride: false }
    : { missileKey: 'arrow', classId: 0, isModifierOverride: false }
}

const DIAGONAL_QUADRANT_VECTORS_0x6FB52380: readonly (readonly [number, number])[] = Object.freeze([
  [-16, -16],
  [-16, 16],
  [16, 16],
  [16, -16],
])

/**
 * Exact `D2Client.dll 0x6FB52380` (`SpawnScatteredDiagonalMissiles`) + `0x6FB50650` dir init:
 * Shared by Corpse Explosion (`0x6FB78CE0`) and `#214 RegurgitatorEat` (`0x6FB08A70`).
 * Rolls initial quadrant `q = RAND(4)`, then loops EXACTLY `count` times:
 * - aims along cycling diagonal vector `(-16,-16), (-16,+16), (+16,+16), (+16,-16)`;
 * - offsets spawn `(ox, oy)` by `(RAND(2*r) - r, RAND(2*r) - r)` in `[-r, r - 1]` when `r > 0`;
 * - sets missile direction `((q + 1) & 3) << 4` (`0x6FB50650`) and preserves Missiles.txt default Range.
 */
export function spawnScatteredDiagonalMissiles0x6FB52380(
  world: ClientWorldInternal,
  caster: ClientUnit,
  missileKey: string,
  count: number,
  radius: number,
  originX: number,
  originY: number,
  skillId: number,
  skillLevel: number,
): ClientUnit[] {
  const out: ClientUnit[] = []
  if (count <= 0) return out
  let q = SEED_RollLimitedRandomNumber(caster.seed, 4) & 3
  const baseX = Math.floor(originX)
  const baseY = Math.floor(originY)
  const span = radius > 0 ? radius * 2 : 0

  for (let i = 0; i < count; i++) {
    const [vx, vy] = DIAGONAL_QUADRANT_VECTORS_0x6FB52380[q]!
    q = (q + 1) & 3
    const ox = span > 0 ? SEED_RollLimitedRandomNumber(caster.seed, span) - radius : 0
    const oy = span > 0 ? SEED_RollLimitedRandomNumber(caster.seed, span) - radius : 0
    const sx = baseX + ox
    const sy = baseY + oy
    const dir64 = (q << 4) & 0x3f
    const m = world.spawnMissileByKey(missileKey, sx, sy, sx + vx, sy + vy, {
      ownerType: caster.unitType,
      ownerId: caster.id,
      sourceSkillId: skillId,
      skillLevel: Math.max(1, skillLevel),
      direction: dir64,
    })
    out.push(m)
  }
  return out
}

/** Exact `D2Client.dll` 64-entry radius-30 integer ring tables (`0x6FB863E0`/`0x6FB862E0` & `0x6FB86620`/`0x6FB86520`). */
export const MARTIAL_RING64_DX_113C: readonly number[] = Object.freeze([
  30, 29, 29, 28, 27, 26, 24, 23, 21, 19, 16, 14, 11, 8, 5, 2,
  0, -2, -5, -8, -11, -14, -16, -19, -21, -23, -24, -26, -27, -28, -29, -29,
  -30, -29, -29, -28, -27, -26, -24, -23, -21, -19, -16, -14, -11, -8, -5, -2,
  0, 2, 5, 8, 11, 14, 16, 19, 21, 23, 24, 26, 27, 28, 29, 29,
])

export const MARTIAL_RING64_DY_113C: readonly number[] = Object.freeze([
  0, 2, 5, 8, 11, 14, 16, 19, 21, 23, 24, 26, 27, 28, 29, 29,
  30, 29, 29, 28, 27, 26, 24, 23, 21, 19, 16, 14, 11, 8, 5, 2,
  0, -2, -5, -8, -11, -14, -16, -19, -21, -23, -24, -26, -27, -28, -29, -29,
  -30, -29, -29, -28, -27, -26, -24, -23, -21, -19, -16, -14, -11, -8, -5, -2,
])

/** `D2Client.dll 0x6FB86500` / `0x6FB864E0` 8-octant step tables for Royal Strike tier 2 sinuous path (`0x6FAF0200`). */
const SINUOUS_STEP_X_0x6FB86500: readonly number[] = Object.freeze([2, 2, 0, -2, -2, -2, 0, 2])
const SINUOUS_STEP_Y_0x6FB864E0: readonly number[] = Object.freeze([0, 2, 2, 2, 0, -2, -2, -2])

/**
 * Exact `D2Client.dll 0x6FAF0200` sinuous zigzag waypoint generator for `#280 Royal Strike` tier 2
 * (`royalstrikechainlightning` #568):
 * - Clamps step count `>= 0x4E` (78) to `0x4D` (77).
 * - Seeds local `D2SeedStrc` with `SEED_InitLowSeed(seed, nInitArg)`.
 * - Initial `sign = (LCG & 1) ? +1 : -1`, `angStep = 2 + (LCG % 3)`.
 * - Loops `edi = 0..steps-1`: advances `dir += angStep * sign`, maps `oct = ((dir & 0x3f) + 4) >> 3 & 7`,
 *   steps `(x, y)` by `0x6FB86500`/`0x6FB864E0`, and whenever `edi % 15 === 0` flips `sign = -sign` and re-rolls
 *   `angStep = 2 + (LCG % 3)`.
 */
export function computeSinuousPath0x6FAF0200(
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  rawRange: number,
  nInitArg: number,
): { x: number; y: number }[] {
  const steps = rawRange >= 0x4e ? 0x4d : Math.max(0, Math.floor(rawRange))
  if (steps <= 0) return []
  const seed: D2SeedStrc = { lo: 0, hi: 666 }
  SEED_InitLowSeed(seed, nInitArg >>> 0)

  let curX = Math.floor(startX)
  let curY = Math.floor(startY)
  let dir = dir64FromPoints(curX, curY, Math.floor(targetX), Math.floor(targetY), 0)

  const r1 = SEED_RollRandomNumber(seed)
  let sign = (r1 & 1) !== 0 ? 1 : -1
  const r2 = SEED_RollRandomNumber(seed)
  let angStep = 2 + ((r2 >>> 0) % 3)

  const out: { x: number; y: number }[] = []
  for (let i = 0; i < steps; i++) {
    dir = (dir + angStep * sign) | 0
    const dir64 = dir & 0x3f
    const oct = ((dir64 + 4) >> 3) & 7
    curX += SINUOUS_STEP_X_0x6FB86500[oct]!
    curY += SINUOUS_STEP_Y_0x6FB864E0[oct]!
    out.push({ x: curX, y: curY })
    if (i % 15 === 0) {
      sign = -sign
      const rNext = SEED_RollRandomNumber(seed)
      angStep = 2 + ((rNext >>> 0) % 3)
    }
  }
  return out
}

/**
 * Exact `D2Client.dll 0x6FAF1100` (`SkillCltDoFunc[9]` `#259 Fists of Fire` & `#274 Blades of Ice` tier 2 & 3):
 * Seeds local `D2SeedStrc` with `SEED_InitLowSeed(seed, Math.floor(targetX))`, attempts `nRange^2` trials with
 * `dx = nRange - RAND(2 * nRange)`, `dy = nRange - RAND(2 * nRange)`, keeps points with `dx^2 + dy^2 <= nRange^2`,
 * and verifies room existence when rooms are loaded (`0x6FAB1400`).
 */
export function computeCltDo09DiskScatter0x6FAF1100(
  world: ClientWorldInternal,
  targetX: number,
  targetY: number,
  nRange: number,
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  if (!(nRange > 0)) return out
  const r = Math.floor(nRange)
  const cx = Math.floor(targetX)
  const cy = Math.floor(targetY)
  const seed: D2SeedStrc = { lo: 0, hi: 666 }
  SEED_InitLowSeed(seed, cx >>> 0)
  const nArea = r * r
  const span = r * 2
  const hasRooms = world._revealedRooms.size > 0
  for (let i = 0; i < nArea; i++) {
    const dx = r - SEED_RollLimitedRandomNumber(seed, span)
    const dy = r - SEED_RollLimitedRandomNumber(seed, span)
    if (dx * dx + dy * dy <= nArea) {
      const px = cx + dx
      const py = cy + dy
      if (hasRooms && world.resolveAreaFromRevealedRooms(px, py) <= 0) {
        continue
      }
      out.push({ x: px, y: py })
    }
  }
  return out
}

/**
 * `D2Client.dll 0x6FAC51B0` (`CltSt[53]` #106 Zeal / #248 Fury), `0x6FAC5350` (`CltSt[14]` #30 Fend),
 * and `0x6FAF06F0` (`CltSt[6]` #255 Dragon Talon): initializes `skillParam1..3` on `castState`.
 */
export function initMultiSwingStart113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  skillLevel: number,
): boolean {
  const cs = caster.castState
  const slvl = Math.max(1, skillLevel)
  if (skillId === 255) {
    // 0x6FAF06F0 CltSt[6] Dragon Talon: calc1 = trunc(lvl / 6) + 1 when explicit target present, else 0.
    const explicit = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    const kicks = explicit && !isUnitDead0x6FB55440(explicit) ? Math.trunc(slvl / 6) + 1 : 0
    if (cs) {
      cs.skillParam1 = kicks
      cs.skillParam2 = explicit ? unitTypeToId(explicit.unitType) : 1
      cs.skillParam3 = explicit ? explicit.id : -1
      cs.multiSwingRollbackPct = 100
      cs.dwFrame = cs.dwFrame ?? 0
    }
    return true
  }

  if (skillId === 106 || skillId === 248) {
    // 0x6FAC51B0 CltSt[53] Zeal / Fury: explicit target or 0x6FB51860 (radius meleeRange+4, filter 0x2A283).
    const radius = getUnitMeleeRange0x6FABC700(world, caster) + 4
    let target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (target && isUnitDead0x6FB55440(target)) target = undefined
    if (!target) {
      target = searchNextTargetByGuid0x6FB51860(
        world,
        caster,
        caster.x,
        caster.y,
        radius,
        0x2a283,
        -1,
      ).target
    }
    if (!target) {
      if (cs) {
        cs.skillParam1 = 0
        cs.skillParam2 = 1
        cs.skillParam3 = -1
        cs.multiSwingRollbackPct = 100
      }
      return true
    }
    const maxHits = Math.min(2 + (slvl - 1), 5)
    caster.faceToward(target.x, target.y, true)
    if (cs) {
      cs.skillParam1 = maxHits
      cs.skillParam2 = unitTypeToId(target.unitType)
      cs.skillParam3 = target.id
      cs.multiSwingRollbackPct = 100
      cs.dwFrame = cs.dwFrame ?? 0
    }
    return true
  }

  if (skillId === 30) {
    // 0x6FAC5350 CltSt[14] Fend: radius meleeRange+4, count enemies (0x2A283 / 0x2A783), cap at calc1 = 12.
    const radius = getUnitMeleeRange0x6FABC700(world, caster) + 4
    let target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (target && isUnitDead0x6FB55440(target)) target = undefined
    let enemyCount = 0
    if (!target) {
      const res = findNextTargetByGuid0x6FB51A50(
        world,
        caster,
        caster.x,
        caster.y,
        radius,
        0x20003,
        -1,
      )
      target = res.target
      enemyCount = res.count
    } else {
      enemyCount = countTargetsInArea0x6FB51AD0(
        world,
        caster,
        caster.x,
        caster.y,
        radius,
        0x20000,
      )
    }
    if (!target || enemyCount <= 0) {
      if (cs) {
        cs.skillParam1 = 0
        cs.skillParam2 = 1
        cs.skillParam3 = -1
        cs.multiSwingRollbackPct = 60
      }
      return true
    }
    caster.faceToward(target.x, target.y, true)
    if (cs) {
      cs.skillParam1 = Math.min(enemyCount, 12)
      cs.skillParam2 = unitTypeToId(target.unitType)
      cs.skillParam3 = target.id
      cs.multiSwingRollbackPct = 60
      cs.dwFrame = cs.dwFrame ?? 0
    }
    return true
  }

  return true
}

/**
 * `D2Client.dll 0x6FAC4FD0` (`CltDo[21]` #30 Fend / #106 Zeal / #248 Fury) &
 * `0x6FAF0670` (`CltDo[4]` #255 Dragon Talon): executes one melee action frame rollback step.
 * Returns `{ ok: boolean; rolledBack: boolean }`.
 */
export function runMultiSwingDoStep113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillId: number,
  skillLevel: number,
): { readonly ok: boolean; readonly rolledBack: boolean } {
  const cs = caster.castState
  if (!cs) return { ok: false, rolledBack: false }
  if (cs.skillParam1 === undefined) {
    initMultiSwingStart113c(world, caster, skillId, skillLevel)
  }

  if (skillId === 255) {
    // 0x6FAF0670 CltDo[4] Dragon Talon: requires explicit target; decrements nParam1 and resets dwFrame = 0 while rem > 0.
    const explicit = resolveExplicitTargetUnit0x6FB55F70(world, caster)
    if (!explicit || isUnitDead0x6FB55440(explicit)) {
      cs.multiSwingNextTick = undefined
      return { ok: false, rolledBack: false }
    }
    const rem = (cs.skillParam1 ?? 0) - 1
    if (rem > 0) {
      cs.skillParam1 = rem
      cs.dwFrame = 0
      const stepSpeed = Math.max(64, cs.stepSpeed256 ?? 256)
      const ticksPerKick = Math.max(1, Math.round((3 * 256) / stepSpeed))
      cs.multiSwingTicksPerHit = ticksPerKick
      cs.multiSwingNextTick = world.frameCount + ticksPerKick
      const remainingMs = rem * ticksPerKick * 40 + 80
      const elapsed = cs.elapsedMs ?? 0
      cs.durationMs = Math.max(cs.durationMs ?? 0, elapsed + remainingMs)
      cs.untilMs = Math.max(cs.untilMs, cs.startedAtMs + elapsed + remainingMs)
      return { ok: true, rolledBack: true }
    }
    cs.skillParam1 = 0
    cs.multiSwingNextTick = undefined
    return { ok: true, rolledBack: false }
  }

  if (skillId === 30 || skillId === 106 || skillId === 248) {
    // 0x6FAC4FD0 CltDo[21]: Fend (Param2=60), Zeal (Param2=100), Fury (Param2=100).
    // 0x6FAC5056..0x6FAC50B1: BEFORE decrementing skillParam1, verify savedUnit is in melee range
    // (D2Common.#11138 with nRangeBonus = 0) or acquire replacement via 0x6FB51860(meleeRange+4, 0x2A283).
    const radius = getUnitMeleeRange0x6FABC700(world, caster) + 4
    const savedType = cs.skillParam2
    const savedId = cs.skillParam3 ?? -1
    const ownerSize = caster.unitType === 'monster' ? getMonsterSizeXByHcIdx(caster.classId) : 2
    const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
    const rangeAdder =
      isSelf && typeof world.getSelfWeaponRangeAdder === 'function'
        ? world.getSelfWeaponRangeAdder()
        : 0
    const collisionFn = worldHasCollisionData(world)
      ? (x: number, y: number) => world.isSubTileBlocked(x, y)
      : null

    let curTarget: ClientUnit | undefined
    if (savedType !== undefined && savedId >= 0) {
      const savedUnit = world.getUnit(unitTypeFromId(savedType as any), savedId)
      if (savedUnit && !isUnitDead0x6FB55440(savedUnit)) {
        const tgtSize = savedUnit.unitType === 'monster' ? getMonsterSizeXByHcIdx(savedUnit.classId) : 2
        if (
          isInMeleeRange113c(
            caster.x,
            caster.y,
            ownerSize,
            savedUnit.x,
            savedUnit.y,
            tgtSize,
            rangeAdder,
            false,
            collisionFn,
            savedUnit.unitType === 'monster' ? savedUnit.classId : undefined,
          )
        ) {
          curTarget = savedUnit
        }
      }
    }
    if (!curTarget) {
      curTarget = searchNextTargetByGuid0x6FB51860(
        world,
        caster,
        caster.x,
        caster.y,
        radius,
        0x2a283,
        savedId,
      ).target
    }
    if (!curTarget) {
      cs.multiSwingNextTick = undefined
      return { ok: false, rolledBack: false }
    }

    const lastGuid = curTarget.id
    const rem = (cs.skillParam1 ?? 0) - 1
    cs.skillParam1 = Math.max(0, rem)
    if (rem <= 0) {
      cs.multiSwingNextTick = undefined
      return { ok: true, rolledBack: false }
    }
    const nextRes = searchNextTargetByGuid0x6FB51860(
      world,
      caster,
      caster.x,
      caster.y,
      radius,
      0x2a283,
      lastGuid,
    )
    const nextTarget = nextRes.target
    if (!nextTarget) {
      cs.skillParam1 = 0
      cs.multiSwingNextTick = undefined
      return { ok: false, rolledBack: false }
    }
    caster.faceToward(nextTarget.x, nextTarget.y, true)
    cs.skillParam2 = unitTypeToId(nextTarget.unitType)
    cs.skillParam3 = nextTarget.id
    const rollbackPct = skillId === 30 ? 60 : 100
    cs.multiSwingRollbackPct = rollbackPct
    const curFrame = cs.dwFrame && cs.dwFrame > 0 ? cs.dwFrame : Math.max(1, Math.floor((cs.frames ?? 12) / 2)) << 8
    cs.dwFrame = rollbackUnitFrame0x6FB505F0(curFrame, rollbackPct)
    const soundId = resolveWeaponSwingSoundId0x6FAD2280(world, caster)
    if (soundId > 0) {
      world.pushSoundRequest({
        soundId,
        skillId,
        unitId: caster.id,
        unit: {
          unitType: caster.unitType,
          id: caster.id,
          x: caster.x,
          y: caster.y,
          ...(isSelf ? { isLocalPlayer: true } : {}),
        },
        x: caster.x,
        y: caster.y,
        local: isSelf,
      })
    }
    const stepSpeed = Math.max(64, cs.stepSpeed256 ?? 256)
    const actionFrameInt = Math.max(2, curFrame >> 8)
    const rolledInt = cs.dwFrame >> 8
    const framesToNext = Math.max(1, actionFrameInt - rolledInt)
    const ticksPerHit = Math.max(1, Math.round((framesToNext * 256) / stepSpeed))
    cs.multiSwingTicksPerHit = ticksPerHit
    cs.multiSwingNextTick = world.frameCount + ticksPerHit
    const remainingMs = rem * ticksPerHit * 40 + 80
    const elapsed = cs.elapsedMs ?? 0
    cs.durationMs = Math.max(cs.durationMs ?? 0, elapsed + remainingMs)
    cs.untilMs = Math.max(cs.untilMs, cs.startedAtMs + elapsed + remainingMs)
    return { ok: true, rolledBack: true }
  }

  return { ok: false, rolledBack: false }
}

/**
 * `D2Client.dll 0x6FAC5500` (`CltSt[13]` `#26 Strafe`):
 * Verifies ammo via `0x6FB50A30`, scans hostiles within `aurarangecalc = 35` (`0xA783`/`0xA283`),
 * clamps count to `[2 + trunc(slvl/4), min(3 + slvl, 10)]` (0 hostiles -> `minArrows`, never `maxArrows`),
 * faces initial target, and saves `(type, id)` or `(1, -1)`.
 */
export function initStrafeStart0x6FAC5500(
  world: ClientWorldInternal,
  caster: ClientUnit,
  skillLevel: number,
): boolean {
  if (!checkPlayerAmmo0x6FB50A30(world, caster, 26)) {
    return false
  }
  const slvl = Math.max(1, skillLevel)
  const minArrows = 2 + Math.trunc(slvl / 4)
  const maxArrows = Math.min(10, 3 + slvl)
  const range = 35

  let target = resolveExplicitTargetUnit0x6FB55F70(world, caster)
  if (target && !matchesUnitFilter0x6FB51620(world, caster, target, 0xa283)) {
    target = undefined
  }
  let count = 0
  if (target) {
    count = countTargetsInArea0x6FB51AD0(world, caster, caster.x, caster.y, range, 0)
  } else {
    const res = findNextTargetByGuid0x6FB51A50(
      world,
      caster,
      caster.x,
      caster.y,
      range,
      0x0003,
      -1,
    )
    target = res.target
    count = res.count
  }

  const totalArrows = Math.max(minArrows, Math.min(maxArrows, count))
  const cs = caster.castState
  if (cs) {
    cs.skillParam1 = totalArrows
    cs.strafeTotalShots = totalArrows
    cs.strafeShotsFired = 0
    if (target) {
      caster.faceToward(target.x, target.y, true)
      cs.skillParam2 = unitTypeToId(target.unitType)
      cs.skillParam3 = target.id
    } else {
      cs.skillParam2 = 1
      cs.skillParam3 = -1
    }
  } else if (target) {
    caster.faceToward(target.x, target.y, true)
  }
  return true
}

/**
 * Computes Strafe rollback tick interval from `Param6 = 50%` frame rollback (`0x6FB505F0`)
 * and the caster's weapon/IAS `stepSpeed256`.
 */
export function computeStrafeRollbackIntervalTicks113c(
  frames: number,
  stepSpeed256: number,
): { readonly rolledDwFrame: number; readonly intervalTicks: number } {
  const actionFrameInt = Math.max(2, Math.floor(frames / 2))
  const curDwFrame = actionFrameInt << 8
  const rolledDwFrame = rollbackUnitFrame0x6FB505F0(curDwFrame, 50)
  const framesToReplay = Math.max(1, actionFrameInt - (rolledDwFrame >> 8))
  const speed = Math.max(64, stepSpeed256 || 256)
  const intervalTicks = Math.max(1, Math.round((framesToReplay * 256) / speed))
  return { rolledDwFrame, intervalTicks }
}
