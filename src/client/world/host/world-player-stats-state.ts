/**
 * Set bonuses, charms, fade, runeword records, velocity, anim speed, light cache, and palette helpers for `ClientWorld`.
 */

import { computeDiminishingReturns } from '../../../common/data/calc-ast.ts'
import { resolveStateLightColor113c } from '../../../common/data/state-light-and-overlay-loop.ts'
import { isItemInactive113c } from '../../../common/items/item-types.ts'
import {
  type CharacterAnimSpeedParams,
  resolveArmorSpeed113c,
  resolveCharacterAnimSpeedParams,
  resolveCharacterStatTotal,
  STAT_FASTERMOVEVELOCITY,
  STAT_LIGHTCOLOR,
  STAT_LIGHTRADIUS,
  STAT_VELOCITYPERCENT,
  STATE_HOLYSHIELD,
} from '../../../common/units/char-anim-speed.ts'
import { CHARACTER_CLASS_CODES } from '../../../common/units/classes.ts'
import { resolveMonsterPaletteIndex113c } from '../../../common/units/monster-colormap-113c.ts'
import { resolveEffectiveUnitGfx113c } from '../../../common/units/unit-transform-mode-113c.ts'
import type { ItemData, ItemStat, RunewordTableRecord113c } from '../../../netproto/index.ts'
import { type ClientUnit, makeUnitKey } from '../client-unit.ts'
import { computeEquipmentSkillBonus } from '../hud-skill-bonuses.ts'
import { computeSetBonusStats, resolveSetItemIdByCodeOrName } from '../set-bonuses.ts'
import { activeCharms } from '../stat-engine.ts'
import { removeUnitStateAndStats113c } from '../state-ids-113c.ts'
import { recalcUnitEquipment0x6FB32FE0 } from '../world-event-applier.ts'
import { EMPTY_ITEM_STATS, hashEquipmentMap, hashNumberSet, hashNumberSetFnv } from './tracked-string-set.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

/** Internal cache refresh called by `recalcUnitEquipment0x6FB32FE0` (avoids recursion). */
export function refreshSelfEquipmentCaches(ctx: ClientWorldHostContext): void {
  ctx.invalidatePlayerLightCache()
  ctx.syncPlayerSetBonusStates(ctx.selfId)
  ctx.refreshSelfLocomotionAnimSpeed()
  ctx._equipmentRecalcSeq++
}

/**
 * Re-evaluates local-player equipped items (`D2Client.dll 0x6fb32fe0` with `0x6fb31b90`/`0x6fb32410`
 * vital & skill save/restore + 100-iteration `ITEM_FLAG_NOEQUIP` fixed-point pass).
 */
export function recalcSelfEquipment(ctx: ClientWorldHostContext): void {
  const selfUnit = ctx.selfId !== 0 ? ctx.getUnit('player', ctx.selfId) : undefined
  if (selfUnit) {
    recalcUnitEquipment0x6FB32FE0(ctx, selfUnit)
    return
  }
  ctx.refreshSelfEquipmentCaches()
}

/** Returns the `0x120`-byte parsed record written by S2C `0xA6` at `index`, or `undefined`. */
export function getDynamicRunewordRecord(ctx: ClientWorldHostContext, index: number): RunewordTableRecord113c | undefined {
  return ctx._dynamicRunewordRecords.get(index)
}

export function resolveEventNowMs(ctx: ClientWorldHostContext, nowMs?: number): number {
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    ctx._clockMs = nowMs
    ctx._clockExplicit = true
    ctx._timeMs = nowMs
    return nowMs
  }
  if (ctx._clockExplicit && ctx._clockMs !== null) {
    return ctx._clockMs
  }
  const autoNow = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ctx._clockMs = autoNow
  return autoNow
}

const EMPTY_ACTIVE_EQUIPMENT: readonly ItemData[] = Object.freeze([])

function isEquippedItemActive(item: ItemData, deactivated: ReadonlySet<number> | undefined): boolean {
  if (isItemInactive113c(item)) return false
  if (deactivated !== undefined && deactivated.has(item.id)) return false
  return true
}

function listHasVelocityStat67(list: readonly ItemStat[] | undefined): boolean {
  if (!list) return false
  for (let i = 0; i < list.length; i++) {
    const st = list[i]!
    if (st.statId === STAT_VELOCITYPERCENT && (st.param ?? 0) === 0) return true
  }
  return false
}

/**
 * Computes active set-bonus stats (`computeSetBonusStats`, `src/client/ui-model/set-bonuses.ts`)
 * for a player (`unitId`) from their active equipped items (bodyLocs 1..10).
 */
export function resolvePlayerSetBonusStats(ctx: ClientWorldHostContext, unitId = ctx.selfId): readonly ItemStat[] {
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  const equipMap = isSelf
    ? ctx._containers.equipment
    : unitId !== 0
      ? ctx._containers.remoteEquipmentByPlayerId.get(unitId)
      : undefined
  if (!equipMap || equipMap.size === 0) return EMPTY_ITEM_STATS
  const cacheKey = isSelf ? -1 : unitId
  const owner = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const containersRev = ctx._containers.revision ?? 0
  const containersHudRev = (ctx._containers as { hudRevision?: number }).hudRevision ?? 0
  const remoteSeq = isSelf ? 0 : ctx.remoteEquipmentRecalcSeq
  const weaponSet = ctx._self.weaponSet
  const equipRecalcSeq = owner?.equipmentRecalcSeq ?? -1
  const itemStatSyncSeq = owner?.itemStatSyncSeq ?? -1
  const deactivatedHash = owner?.hasDeactivatedItemIds ? hashNumberSet(owner.deactivatedItemIds) : 0
  const equipHash = hashEquipmentMap(equipMap.values())
  const cached = ctx._setBonusStatsCache.get(cacheKey)
  if (
    cached !== undefined &&
    cached.isSelf === isSelf &&
    cached.containersRev === containersRev &&
    cached.containersHudRev === containersHudRev &&
    cached.remoteSeq === remoteSeq &&
    cached.weaponSet === weaponSet &&
    cached.equipRecalcSeq === equipRecalcSeq &&
    cached.itemStatSyncSeq === itemStatSyncSeq &&
    cached.deactivatedHash === deactivatedHash &&
    cached.equipHash === equipHash
  ) {
    return cached.stats
  }
  const rawEquip = ctx.resolvePlayerActiveEquipment(unitId, isSelf)
  let result: readonly ItemStat[] = EMPTY_ITEM_STATS
  if (rawEquip) {
    let hasSetItem = false
    for (const item of rawEquip) {
      if (item && item.quality === 5) {
        hasSetItem = true
        break
      }
    }
    if (hasSetItem) {
      const normalized: ItemData[] = []
      for (const item of rawEquip) {
        if (!item) continue
        const setItemId =
          item.setItemId ??
          (item.quality === 5 ? resolveSetItemIdByCodeOrName(item) : undefined)
        const bodyLoc =
          item.bodyLoc ||
          item.equippedSlot ||
          (item as { equipSlot?: number }).equipSlot ||
          0
        normalized.push({
          ...item,
          bodyLoc,
          ...(setItemId !== undefined ? { setItemId } : {}),
          setBonusStats: item.setBonusStats ?? [],
        })
      }
      if (normalized.length > 0) {
        try {
          const computed = computeSetBonusStats(normalized)
          result = computed.length === 0 ? EMPTY_ITEM_STATS : computed
        } catch {
          result = EMPTY_ITEM_STATS
        }
      }
    }
  }
  if (cached !== undefined) {
    cached.isSelf = isSelf
    cached.containersRev = containersRev
    cached.containersHudRev = containersHudRev
    cached.remoteSeq = remoteSeq
    cached.weaponSet = weaponSet
    cached.equipRecalcSeq = equipRecalcSeq
    cached.itemStatSyncSeq = itemStatSyncSeq
    cached.deactivatedHash = deactivatedHash
    cached.equipHash = equipHash
    cached.stats = result
  } else {
    ctx._setBonusStatsCache.set(cacheKey, {
      isSelf,
      containersRev,
      containersHudRev,
      remoteSeq,
      weaponSet,
      equipRecalcSeq,
      itemStatSyncSeq,
      deactivatedHash,
      equipHash,
      stats: result,
    })
  }
  return result
}

/**
 * Recomputes and synchronizes set-granted unit states (`STAT_STATE = 98`, `Properties.txt` `state`
 * func 24: `fullsetgeneric` 175 for Amazon/Sorceress/Paladin/Barbarian/Druid, `monsterset` 176
 * for Necromancer Trang-Oul's Avatar) on the player's `ClientUnit` and `_self.states`.
 */
export function syncPlayerSetBonusStates(ctx: ClientWorldHostContext, unitId = ctx.selfId): void {
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  const effectiveUnitId = isSelf ? (ctx.selfId !== 0 ? ctx.selfId : 1) : unitId
  const mapKey = isSelf ? 0 : effectiveUnitId
  const unit = ctx.getUnit('player', effectiveUnitId)
  const setStats = ctx.resolvePlayerSetBonusStats(effectiveUnitId)
  const nextStates = new Set<number>()
  for (const s of setStats) {
    if (s.statId === 98 && s.value > 0 && s.param !== undefined && s.param > 0) {
      nextStates.add(s.param)
    }
  }
  const prevStates = ctx._setBonusStatesByPlayerId.get(mapKey)
  if (prevStates) {
    for (const oldState of prevStates) {
      if (!nextStates.has(oldState)) {
        removeUnitStateAndStats113c(unit, oldState, isSelf ? ctx._self : undefined)
      }
    }
  }
  for (const newState of nextStates) {
    unit?.states.add(newState)
    if (isSelf) {
      ctx._self.states.add(newState)
    }
  }
  if (nextStates.size > 0) {
    ctx._setBonusStatesByPlayerId.set(mapKey, nextStates)
  } else {
    ctx._setBonusStatesByPlayerId.delete(mapKey)
  }
}

/**
 * Returns whether the player is rendered with 1.13c Fade ethereal translucency:
 * active when Assassin `STATE_FADE` (159) is set OR `STAT_FADE` (`ItemStatCost.txt` ID 181,
 * e.g. Natalya's Odium `FCode7 = fade`) > 0 across unit stats, equipment, or full-set bonus stats.
 */
export function isPlayerFaded(ctx: ClientWorldHostContext, unitId = ctx.selfId): boolean {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  if ((unit !== undefined && unit.hasState(159)) || (isSelf && ctx._self.states.has(159))) {
    return true
  }
  const cacheKey = isSelf ? -1 : unitId
  const unitStatsRev = unit ? unit.statCombatRevision : -1
  const selfStatsRev = isSelf ? ctx._self.stats.combatRevision : -1
  const containersRev = ctx._containers.revision ?? 0
  const containersHudRev = (ctx._containers as { hudRevision?: number }).hudRevision ?? 0
  const socketsSize = ctx._containers.sockets.size
  const remoteSeq = isSelf ? 0 : ctx.remoteEquipmentRecalcSeq
  const weaponSet = ctx._self.weaponSet
  const equipHash = hashEquipmentMap(
    isSelf
      ? ctx._containers.equipment.values()
      : unitId !== 0
        ? ctx._containers.remoteEquipmentByPlayerId.get(unitId)?.values()
        : undefined,
  )
  const setBonusStats = ctx.resolvePlayerSetBonusStats(unitId)
  const cached = ctx._playerFadedCache.get(cacheKey)
  if (
    cached !== undefined &&
    cached.isSelf === isSelf &&
    cached.unitStatsRev === unitStatsRev &&
    cached.selfStatsRev === selfStatsRev &&
    cached.containersRev === containersRev &&
    cached.containersHudRev === containersHudRev &&
    cached.socketsSize === socketsSize &&
    cached.remoteSeq === remoteSeq &&
    cached.weaponSet === weaponSet &&
    cached.equipHash === equipHash &&
    cached.setBonusStats === setBonusStats
  ) {
    return cached.faded
  }
  const fadeStat = resolveCharacterStatTotal(181, {
    unitStats: unit?.hasStats ? unit.stats : undefined,
    selfStats: isSelf ? ctx._self.stats : undefined,
    equipment: ctx.resolvePlayerActiveEquipment(unitId, isSelf),
    sockets: ctx._containers.sockets,
    setBonusStats,
  })
  const faded = fadeStat > 0
  if (cached !== undefined) {
    cached.isSelf = isSelf
    cached.unitStatsRev = unitStatsRev
    cached.selfStatsRev = selfStatsRev
    cached.containersRev = containersRev
    cached.containersHudRev = containersHudRev
    cached.socketsSize = socketsSize
    cached.remoteSeq = remoteSeq
    cached.weaponSet = weaponSet
    cached.equipHash = equipHash
    cached.setBonusStats = setBonusStats
    cached.faded = faded
  } else {
    ctx._playerFadedCache.set(cacheKey, {
      isSelf,
      unitStatsRev,
      selfStatsRev,
      containersRev,
      containersHudRev,
      socketsSize,
      remoteSeq,
      weaponSet,
      equipHash,
      setBonusStats,
      faded,
    })
  }
  return faded
}

function resolvePlayerActiveCharms(ctx: ClientWorldHostContext, unitId: number, isSelf: boolean): readonly ItemData[] | undefined {
  if (!isSelf) return undefined
  const owner = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const classId =
    owner && owner.classId >= 0 && owner.classId <= 6 ? owner.classId : (ctx._self.charClass ?? 0)
  const classCode = CHARACTER_CLASS_CODES[classId] ?? null
  return activeCharms(ctx._containers, ctx._self.level, classCode, owner?.deactivatedItemIds)
}

function resolvePlayerIncreasedSpeedPercent(ctx: ClientWorldHostContext, unit: ClientUnit | undefined, isSelf: boolean, excludingShrineSkill = false): number {
  // States.txt row 82 (increasedspeed) does not set nosend=1; when S2C 0xA8 has already
  // populated state 82's stat 67 on the StatList, avoid double-counting the local passive calc.
  if (
    listHasVelocityStat67(unit?.stats.getStateStats(82)) ||
    (isSelf && listHasVelocityStat67(ctx._self.stats.getStateStats(82)))
  ) {
    return 0
  }
  const hasShrineSkill =
    !excludingShrineSkill &&
    (Boolean(unit?.states.has(134)) || (isSelf && ctx._self.states.has(134)))
  const shrineSkillBonus = hasShrineSkill ? 2 : 0
  if (isSelf) {
    const entry148 = ctx._self.skillEntries.get(148)
    const base148 = entry148
      ? Math.max(0, Number(entry148.baseLevel ?? entry148.level ?? 0))
      : Math.max(0, Number(ctx._self.skills.get(148) ?? 0))
    const classId = unit?.classId ?? ctx._self.charClass ?? 0
    const classCode = CHARACTER_CLASS_CODES[classId] ?? null
    const equipBonus148 =
      base148 > 0
        ? Math.max(
            0,
            computeEquipmentSkillBonus(148, classCode, ctx._containers, ctx._self.stats),
          )
        : 0
    const hasState51 = Boolean(unit?.states.has(51)) || ctx._self.states.has(51)
    const hasState51Stat127 =
      Boolean(unit?.stats.getStateStats(51)?.some((s) => s.statId === 127)) ||
      Boolean(ctx._self.stats.getStateStats(51)?.some((s) => s.statId === 127))
    const bcBonus = hasState51 && !hasState51Stat127 ? 1 : 0
    const eff148 =
      base148 > 0
        ? Math.max(
            base148 + Math.max(Number(entry148?.bonus ?? 0), equipBonus148) + bcBonus,
            Number(ctx._self.skills.get(148) ?? base148) + equipBonus148 + bcBonus,
          ) + shrineSkillBonus
        : 0
    if (eff148 > 0) {
      // Increased Speed #148 passivecalc1 = dm12 (7, 50) → D2Common 0x6FD9DC30 (issue #1678).
      return computeDiminishingReturns(7, 50, eff148)
    }
    return 0
  }
  if (unit) {
    const remoteBase148 = Math.max(0, Number(unit.skills.get(148) ?? 0))
    if (remoteBase148 > 0) {
      return computeDiminishingReturns(7, 50, remoteBase148 + shrineSkillBonus)
    }
  }
  return 0
}

/**
 * Resolves a player's signed `STAT_VELOCITYPERCENT` (stat 67, base 100) without the `+50%` Run
 * mode bonus and without item FRW (`stat 96`), matching `STATLIST_GetUnitStatSigned(pUnit, 67, 0)`
 * inside `D2Game.dll` `0x6FCB97B8` and `D2Client.dll` `0x6FADC0C2` (Charge).
 */
export function resolvePlayerVelocityStat67(ctx: ClientWorldHostContext, unitId = ctx.selfId, excludingShrineSkill = false): number {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  if (unit?.velocityPercent !== undefined && Math.trunc(unit.velocityPercent) !== 0) {
    return Math.trunc(unit.velocityPercent)
  }
  let armorSpeedPenalty = 0
  for (const item of ctx.resolvePlayerActiveEquipment(unitId, isSelf) ?? []) {
    if (!isItemInactive113c(item) && !item.inSocket) {
      armorSpeedPenalty += resolveArmorSpeed113c(item.code)
    }
  }
  const unitVal67 = unit?.stats.get(STAT_VELOCITYPERCENT) ?? 0
  const unitBase67 = unit?.stats.getBase(STAT_VELOCITYPERCENT)
  const selfVal67 = isSelf ? ctx._self.stats.get(STAT_VELOCITYPERCENT) : 0
  const selfBase67 = isSelf ? ctx._self.stats.getBase(STAT_VELOCITYPERCENT) : undefined
  let stateVelDelta = 0
  if (unitBase67 === 100) {
    const unitDelta67 = unitVal67 - 100
    if (unitDelta67 !== 0) {
      stateVelDelta = unitDelta67
    } else if (selfBase67 === 100) {
      stateVelDelta = selfVal67 - 100
    } else if (selfVal67 !== 0) {
      return Math.trunc(selfVal67)
    }
  } else if (unitVal67 !== 0) {
    return Math.trunc(unitVal67)
  } else if (selfBase67 === 100) {
    stateVelDelta = selfVal67 - 100
  } else if (selfVal67 !== 0) {
    return Math.trunc(selfVal67)
  }
  const incSpeed = resolvePlayerIncreasedSpeedPercent(ctx, unit, isSelf, excludingShrineSkill)
  return 100 + incSpeed + stateVelDelta - armorSpeedPenalty
}

/**
 * Resolves 1.13c character animation speed parameters (`frames`, `baseSpeed`, `effRate`,
 * `stepSpeed256`, `durationMs`) for `modeOrClipKey` from the unit's stats and equipped items.
 */
export function resolvePlayerAnimSpeed(ctx: ClientWorldHostContext, modeOrClipKey: number | string, unitId = ctx.selfId, skillId?: number, excludingShrineSkill = false): CharacterAnimSpeedParams {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  const classId =
    unit && unit.classId >= 0 && unit.classId <= 6 ? unit.classId : (ctx._self.charClass ?? 1)
  const eff = resolveEffectiveUnitGfx113c({
    unitType: 'player',
    classId,
    hasState: (st) => Boolean(unit?.states.has(st)) || (isSelf && ctx._self.states.has(st)),
  })
  const morphMonsterClassId = eff.transformed && eff.unitType === 'monster' ? eff.classId : undefined
  const skillVelocityPercent = resolvePlayerIncreasedSpeedPercent(ctx, 
    unit,
    isSelf,
    excludingShrineSkill,
  )
  return resolveCharacterAnimSpeedParams(classId, modeOrClipKey, {
    unitStats: unit?.stats,
    selfStats: isSelf ? ctx._self.stats : undefined,
    equipment: ctx.resolvePlayerActiveEquipment(unitId, isSelf),
    charms: resolvePlayerActiveCharms(ctx, unitId, isSelf),
    sockets: isSelf ? ctx._containers.sockets : undefined,
    setBonusStats: ctx.resolvePlayerSetBonusStats(unitId),
    stat67VelocityPercent: unit?.velocityPercent ?? undefined,
    skillVelocityPercent,
    morphMonsterClassId,
    skillId,
    // State 101 holyshield: block rate base 100 instead of 50 (0x6FD83231..0x6FD83251).
    holyShield:
      Boolean(unit?.states.has(STATE_HOLYSHIELD)) ||
      (isSelf && ctx._self.states.has(STATE_HOLYSHIELD)),
  })
}

/**
 * `D2Common.#10418` (`0x6FDA2AE0` `UpdateAllPassiveSkills`, invoked by `StateSetFunc[9]` `0x6FB21FC0`
 * and `StateRemFunc[6]` `0x6FB21FB0` for state `134` `shrine_skill`): refreshes runtime passive-skill
 * animation velocity and locomotion cadence on `unit`.
 */
export function updateAllPassiveSkills0x6FDA2AE0(ctx: ClientWorldHostContext, unit: ClientUnit, isSelf: boolean, excludingShrineSkill = false): void {
  if (unit.unitType !== 'player') return
  const speedInfo = ctx.resolvePlayerAnimSpeed(unit.mode, unit.id, undefined, excludingShrineSkill)
  unit.animStepSpeed256 = speedInfo.stepSpeed256
  unit.animEffRate = speedInfo.effRate
  if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
    ctx._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    ctx._selfLocomotionCache = null
  }
}

/**
 * Per-tick refresh of the self locomotion animation step speed (WL 2 / RN 3 / TW 6):
 * `resolvePlayerAnimSpeed` reads the live stat list and equipment, so FRW boot swaps,
 * Vigor-style aura toggles and slow states retune the walk/run cadence without waiting
 * for a mode change (issue #869 Diff 3). No-op outside locomotion modes; writes only
 * when the resolved step speed actually changes.
 */
export function refreshSelfLocomotionAnimSpeed(ctx: ClientWorldHostContext): void {
  const selfUnitId = ctx.selfId !== 0 ? ctx.selfId : 1
  const unit = ctx._units.get(makeUnitKey('player', selfUnitId))
  if (!unit || unit.unitType !== 'player' || unit.dead || unit.castState) {
    return
  }
  if (unit.mode !== 2 && unit.mode !== 3 && unit.mode !== 6) {
    if (ctx._selfLocomotionAnimSpeed256 !== undefined) {
      ctx._selfLocomotionAnimSpeed256 = undefined
    }
    ctx._selfLocomotionCache = null
    return
  }
  const containersRev = ctx._containers.revision ?? 0
  const containersHudRev = (ctx._containers as { hudRevision?: number }).hudRevision ?? 0
  const equipSize = ctx._containers.equipment.size
  const invSize = ctx._containers.inventory.size
  const socketsSize = ctx._containers.sockets.size
  const unitStatsRev = unit.statCombatRevision
  const unitStateRev = unit.stateRevision
  const deactivatedHash = unit.hasDeactivatedItemIds ? hashNumberSet(unit.deactivatedItemIds) : 0
  const selfStatsRev = ctx._self.stats.combatRevision
  const selfStatesSig = hashNumberSetFnv(ctx._self.states)
  const skill148 = ctx._self.skills.get(148)
  const skillEntry148 = ctx._self.skillEntries.get(148)
  const skillEntry148Base = skillEntry148?.baseLevel ?? skillEntry148?.level
  const skillEntry148Bonus = skillEntry148?.bonus
  const setBonusStats = ctx.resolvePlayerSetBonusStats(unit.id)
  const c = ctx._selfLocomotionCache
  if (
    c !== null &&
    c.unit === unit &&
    c.mode === unit.mode &&
    c.velPct === unit.velocityPercent &&
    c.classId === unit.classId &&
    c.unitStatsRev === unitStatsRev &&
    c.unitStateRev === unitStateRev &&
    c.unitEquipSeq === unit.equipmentRecalcSeq &&
    c.unitStatSyncSeq === unit.itemStatSyncSeq &&
    c.deactivatedHash === deactivatedHash &&
    c.containersRev === containersRev &&
    c.containersHudRev === containersHudRev &&
    c.equipSize === equipSize &&
    c.invSize === invSize &&
    c.socketsSize === socketsSize &&
    c.weaponSet === ctx._self.weaponSet &&
    c.level === ctx._self.level &&
    c.charClass === ctx._self.charClass &&
    c.selfStatsRev === selfStatsRev &&
    c.selfStatesSig === selfStatesSig &&
    c.skill148 === skill148 &&
    c.skillEntry148 === skillEntry148 &&
    c.skillEntry148Base === skillEntry148Base &&
    c.skillEntry148Bonus === skillEntry148Bonus &&
    c.setBonusStats === setBonusStats
  ) {
    return
  }
  const speedInfo = ctx.resolvePlayerAnimSpeed(unit.mode, unit.id)
  ctx._selfLocomotionCache = {
    unit,
    mode: unit.mode,
    velPct: unit.velocityPercent,
    classId: unit.classId,
    unitStatsRev,
    unitStateRev,
    unitEquipSeq: unit.equipmentRecalcSeq,
    unitStatSyncSeq: unit.itemStatSyncSeq,
    deactivatedHash,
    containersRev,
    containersHudRev,
    equipSize,
    invSize,
    socketsSize,
    weaponSet: ctx._self.weaponSet,
    level: ctx._self.level,
    charClass: ctx._self.charClass,
    selfStatsRev,
    selfStatesSig,
    skill148,
    skillEntry148,
    skillEntry148Base,
    skillEntry148Bonus,
    setBonusStats,
  }
  if (speedInfo.stepSpeed256 !== ctx._selfLocomotionAnimSpeed256) {
    ctx._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
  }
}

/**
 * Per-tick velocity modifiers for the local `LocalMovementPredictor` (#1336): the same
 * item FRW / `velocitypercent` / armor penalty / slow inputs the server uses, so client
 * prediction and `GameInstance` advance identically.
 */
export function getSelfMoveVelocityModifiers(ctx: ClientWorldHostContext): {
  readonly fasterRunWalkPercent: number
  readonly skillVelocityPercent: number
  readonly armorSpeedPenaltyPercent: number
  readonly slowPercent: number
  readonly staminaExhausted?: boolean | undefined
} {
  const selfUnitId = ctx.selfId !== 0 ? ctx.selfId : 1
  const unit = ctx._units.get(makeUnitKey('player', selfUnitId))
  const containersRev = ctx._containers.revision ?? 0
  const containersHudRev = (ctx._containers as { hudRevision?: number }).hudRevision ?? 0
  const equipSize = ctx._containers.equipment.size
  const invSize = ctx._containers.inventory.size
  const socketsSize = ctx._containers.sockets.size
  const selfStatsRev = ctx._self.stats.combatRevision
  const hasStaminaInitialized =
    ctx._self.maxStamina > 0 || ctx._self.stats.has(10) || ctx._self.stats.has(11)
  const staminaExhausted = ctx._self.stamina <= 0
  const skill148 = ctx._self.skills.get(148)
  const skillEntry148 = ctx._self.skillEntries.get(148)
  const skillEntry148Base = skillEntry148?.baseLevel ?? skillEntry148?.level
  const skillEntry148Bonus = skillEntry148?.bonus
  const unitStatsRev = unit ? unit.statCombatRevision : -1
  const unitStateRev = unit ? unit.stateRevision : -1
  const unitEquipSeq = unit?.equipmentRecalcSeq ?? -1
  const unitStatSyncSeq = unit?.itemStatSyncSeq ?? -1
  const deactivatedHash = unit?.hasDeactivatedItemIds ? hashNumberSet(unit.deactivatedItemIds) : 0
  const selfStatesSig = hashNumberSetFnv(ctx._self.states)
  const setBonusStats = ctx.resolvePlayerSetBonusStats(selfUnitId)
  const vc = ctx._selfMoveVelCache
  if (
    vc !== null &&
    vc.selfUnitId === selfUnitId &&
    vc.unit === unit &&
    vc.containersRev === containersRev &&
    vc.containersHudRev === containersHudRev &&
    vc.equipSize === equipSize &&
    vc.invSize === invSize &&
    vc.socketsSize === socketsSize &&
    vc.weaponSet === ctx._self.weaponSet &&
    vc.level === ctx._self.level &&
    vc.charClass === ctx._self.charClass &&
    vc.selfStatsRev === selfStatsRev &&
    vc.hasStaminaInit === hasStaminaInitialized &&
    vc.staminaExhausted === staminaExhausted &&
    vc.skill148 === skill148 &&
    vc.skillEntry148 === skillEntry148 &&
    vc.skillEntry148Base === skillEntry148Base &&
    vc.skillEntry148Bonus === skillEntry148Bonus &&
    vc.unitStatsRev === unitStatsRev &&
    vc.unitStateRev === unitStateRev &&
    vc.unitMode === unit?.mode &&
    vc.unitVelPct === unit?.velocityPercent &&
    vc.unitEquipSeq === unitEquipSeq &&
    vc.unitStatSyncSeq === unitStatSyncSeq &&
    vc.deactivatedHash === deactivatedHash &&
    vc.selfStatesSig === selfStatesSig &&
    vc.setBonusStats === setBonusStats
  ) {
    return vc.result
  }
  const stats = unit?.hasStats ? unit.stats : undefined
  const activeEquip = Array.from(ctx.resolvePlayerActiveEquipment(selfUnitId, true) ?? [])
  const activeCharmItems = resolvePlayerActiveCharms(ctx, selfUnitId, true)
  const unitVal67 = stats?.get(STAT_VELOCITYPERCENT) ?? 0
  const unitBase67 = stats?.getBase(STAT_VELOCITYPERCENT)
  const selfVal67 = ctx._self.stats.get(STAT_VELOCITYPERCENT)
  const selfBase67 = ctx._self.stats.getBase(STAT_VELOCITYPERCENT)
  const hasExplicitStat67 =
    (unit?.velocityPercent !== undefined && Math.trunc(unit.velocityPercent) !== 0) ||
    (unitBase67 === 100 && unitVal67 - 100 === 0 && selfBase67 !== 100 && selfVal67 !== 0) ||
    (unitBase67 !== 100 && unitVal67 !== 0) ||
    (unitBase67 !== 100 && unitVal67 === 0 && selfBase67 !== 100 && selfVal67 !== 0)
  const resolvedStat67 = ctx.resolvePlayerVelocityStat67(selfUnitId)
  let armorSpeedPenaltyPercent = 0
  let stat67Delta: number
  if (hasExplicitStat67) {
    // Explicit total stat 67 (e.g. unit.velocityPercent or server total without base 100) already
    // incorporates implicit armor penalty, Increased Speed, and (+50) run bonus while in PLRMODE_RUN (3).
    const runBonusIncluded = unit?.mode === 3 ? 50 : 0
    stat67Delta = Math.trunc(resolvedStat67) - 100 - runBonusIncluded
  } else {
    for (const item of activeEquip) {
      if (!isItemInactive113c(item) && !item.inSocket) {
        armorSpeedPenaltyPercent += resolveArmorSpeed113c(item.code)
      }
    }
    stat67Delta = Math.trunc(resolvedStat67) - 100 + armorSpeedPenaltyPercent
  }
  const fasterRunWalkPercent = resolveCharacterStatTotal(STAT_FASTERMOVEVELOCITY, {
    unitStats: stats,
    selfStats: ctx._self.stats,
    equipment: activeEquip,
    charms: activeCharmItems,
    sockets: ctx._containers.sockets,
    setBonusStats,
  })
  const result = {
    fasterRunWalkPercent,
    skillVelocityPercent: Math.max(0, Math.trunc(stat67Delta)),
    armorSpeedPenaltyPercent,
    slowPercent: Math.max(0, -Math.trunc(stat67Delta)),
    ...(hasStaminaInitialized ? { staminaExhausted } : {}),
  }
  ctx._selfMoveVelCache = {
    selfUnitId,
    unit,
    containersRev,
    containersHudRev,
    equipSize,
    invSize,
    socketsSize,
    weaponSet: ctx._self.weaponSet,
    level: ctx._self.level,
    charClass: ctx._self.charClass,
    selfStatsRev,
    hasStaminaInit: hasStaminaInitialized,
    staminaExhausted,
    skill148,
    skillEntry148,
    skillEntry148Base,
    skillEntry148Bonus,
    unitStatsRev,
    unitStateRev,
    unitMode: unit?.mode,
    unitVelPct: unit?.velocityPercent,
    unitEquipSeq,
    unitStatSyncSeq,
    deactivatedHash,
    selfStatesSig,
    setBonusStats,
    result,
  }
  return result
}

export function resolvePlayerActiveEquipment(ctx: ClientWorldHostContext, unitId: number, isSelf: boolean): Iterable<ItemData> | undefined {
  const owner = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const deactivated = owner?.hasDeactivatedItemIds ? owner.deactivatedItemIds : undefined
  if (isSelf) {
    const equip = ctx._containers.equipment
    if (equip.size === 0) return EMPTY_ACTIVE_EQUIPMENT
    const items: ItemData[] = []
    for (const item of equip.values()) {
      const slot = item.bodyLoc ?? item.equippedSlot ?? (item as { equipSlot?: number }).equipSlot ?? 0
      if (slot !== 11 && slot !== 12 && isEquippedItemActive(item, deactivated)) {
        items.push(item)
      }
    }
    return items
  }
  if (unitId === 0) return undefined
  const remote = ctx._containers.remoteEquipmentByPlayerId.get(unitId)
  if (!remote) return undefined
  if (remote.size === 0) return EMPTY_ACTIVE_EQUIPMENT
  const items: ItemData[] = []
  for (const [slot, item] of remote.entries()) {
    if (slot !== 11 && slot !== 12 && isEquippedItemActive(item, deactivated)) {
      items.push(item)
    }
  }
  return items
}

export function invalidatePlayerLightCache(ctx: ClientWorldHostContext): void {
  if (ctx._playerLightCache.size > 0) ctx._playerLightCache.clear()
  if (ctx._setBonusStatsCache.size > 0) ctx._setBonusStatsCache.clear()
  if (ctx._playerFadedCache.size > 0) ctx._playerFadedCache.clear()
  ctx._selfMoveVelCache = null
  ctx._selfLocomotionCache = null
}

function playerLightCacheSignature(ctx: ClientWorldHostContext, unitId: number, isSelf: boolean): string {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const unitRev = unit ? unit.stats.revision : -1
  if (isSelf) {
    const stateLight = resolveStateLightColor113c(
      (stateId) => Boolean(unit?.states.has(stateId)) || ctx._self.states.has(stateId),
    )
    return `s${ctx._containers.equipment.size},${ctx._containers.sockets.size},${ctx._self.stats.revision},${unitRev},${stateLight ?? -1}`
  }
  const remote = ctx._containers.remoteEquipmentByPlayerId.get(unitId)
  return `r${remote ? remote.size : 0},${unitRev}`
}

function resolvePlayerLightCached(ctx: ClientWorldHostContext, unitId: number): { radius: number; color: number } {
  const now = Date.now()
  const sig = playerLightCacheSignature(ctx, unitId, unitId === ctx.selfId || ctx.selfId === 0)
  const hit = ctx._playerLightCache.get(unitId)
  if (hit && hit.sig === sig && now - hit.atMs < 200) {
    return { radius: hit.radius, color: hit.color }
  }
  const radius = ctx.computePlayerLightRadiusBonus(unitId)
  const color = ctx.computePlayerLightColor(unitId)
  ctx._playerLightCache.set(unitId, { atMs: now, sig, radius, color })
  return { radius, color }
}

export function computePlayerLightRadiusBonus(ctx: ClientWorldHostContext, unitId: number): number {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  return resolveCharacterStatTotal(STAT_LIGHTRADIUS, {
    unitStats: unit?.stats,
    selfStats: isSelf ? ctx._self.stats : undefined,
    equipment: ctx.resolvePlayerActiveEquipment(unitId, isSelf),
    sockets: ctx._containers.sockets,
    setBonusStats: ctx.resolvePlayerSetBonusStats(unitId),
  })
}

export function computePlayerLightColor(ctx: ClientWorldHostContext, unitId: number): number {
  const unit = unitId !== 0 ? ctx.getUnit('player', unitId) : undefined
  const isSelf = unitId === ctx.selfId || ctx.selfId === 0
  if (isSelf) {
    const stateLightColor = resolveStateLightColor113c(
      (stateId) => Boolean(unit?.states.has(stateId)) || ctx._self.states.has(stateId),
    )
    if (stateLightColor !== undefined) {
      return stateLightColor
    }
  }
  return resolveCharacterStatTotal(STAT_LIGHTCOLOR, {
    unitStats: unit?.stats,
    selfStats: isSelf ? ctx._self.stats : undefined,
    equipment: ctx.resolvePlayerActiveEquipment(unitId, isSelf),
    sockets: ctx._containers.sockets,
    setBonusStats: ctx.resolvePlayerSetBonusStats(unitId),
  })
}

/**
 * Resolves the player's 1.13c light radius bonus (`STAT_LIGHTRADIUS = 89` from `ItemStatCost.txt`)
 * across unit stats, self stats, equipped items, and socketed items (local and remote players, issue #879).
 */
export function resolvePlayerLightRadiusBonus(ctx: ClientWorldHostContext, unitId = ctx.selfId): number {
  return resolvePlayerLightCached(ctx, unitId).radius
}

/**
 * Resolves the player's 1.13c light colour (`STAT_LIGHTCOLOR = 90`, 0xRRGGBB; 0 = white) from the same sources as
 * {@link resolvePlayerLightRadiusBonus}. The stat callback 0x6fac89a0 passes it to SetColor (issue #830, #879).
 */
export function resolvePlayerLightColor(ctx: ClientWorldHostContext, unitId = ctx.selfId): number {
  return resolvePlayerLightCached(ctx, unitId).color
}

/**
 * Direct server skill hotkey write for S2C 0x7B (`D2Client.dll 0x6fb5c6d0`):
 * writes `[slot]` straight into the 16-slot hotkey table (`0x6fbc9d30/dd0/e20`, bounds `0..15` per
 * `D2Client.dll 0x6faedba0..0x6faedcac` and `D2Game.dll 0x6fc6be83`) WITHOUT cross-slot
 * deduplication so multi-slot bindings from a character save survive join sync.
 * Interactive UI rebinding (`0x6faed280`) continues to use `assignSkillHotkey()`.
 */
export function applyServerSkillHotkey0x6FB5C6D0(ctx: ClientWorldHostContext, slot: number, hand: 'left' | 'right', skill: number, itemId?: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 16) return
  if (skill === 0xffff || skill === 0x7fff || skill < 0) {
    ctx.skillHotkeys.delete(slot)
    return
  }
  ctx.skillHotkeys.set(slot, itemId !== undefined ? { hand, skill, itemId } : { hand, skill })
}

export function assignSkillHotkey(ctx: ClientWorldHostContext, slot: number, hand: 'left' | 'right', skill: number, itemId?: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= 16) return
  if (skill === 0xffff || skill === 0x7fff || skill < 0) {
    ctx.skillHotkeys.delete(slot)
    return
  }
  const normItemId = itemId ?? 0xffffffff
  // 1.13c D2Client.dll 0x6faed280..0x6faed2e5: deduplicate any other slot (0..15)
  // previously bound to the same (hand, skill, itemId) tuple.
  for (const [existingSlot, existing] of Array.from(ctx.skillHotkeys.entries())) {
    if (existingSlot === slot) continue
    const existingItemId = existing.itemId ?? 0xffffffff
    if (existing.hand === hand && existing.skill === skill && existingItemId === normItemId) {
      ctx.skillHotkeys.delete(existingSlot)
    }
  }
  ctx.skillHotkeys.set(slot, itemId !== undefined ? { hand, skill, itemId } : { hand, skill })
}

/**
 * 0x6fb57a5a..0x6fb57b5b (still inside the monster create 0x6fb57780, after the room seed): the unit's palette
 * index (gfx+0x38) and base palette (gfx+0x34). Queries directed hostility via `0x6fad1b10 -> 0x6faffd90` bit 0x08.
 */
export function initMonsterPaletteIndex(ctx: ClientWorldHostContext, unit: ClientUnit): void {
  const isHostileOwner = ctx.isPetHostileToLocal0x6FAD1B10(unit.id)
  const idx = resolveMonsterPaletteIndex113c({
    classId: unit.classId,
    flags: unit.flags ?? 0,
    nameSeed: unit.nameSeed,
    superUniqueId: unit.superUniqueId,
    difficulty: ctx.difficulty,
    seed: unit.seed,
    hasFriendlyOwner: !isHostileOwner,
  })
  unit.basePaletteIndex = idx
  unit.paletteIndex = idx
}
