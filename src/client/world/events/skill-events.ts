/**
 * `SkillList` and `ActiveSkill` event handlers plus player skill bonus updates.
 */

import { unitTypeFromId, type CharClassId, type SkillLevel } from '../../../netproto/index.ts'
import { isItemInactive113c } from '../../../common/items/item-types.ts'
import { SKILLS_BY_ID } from '../../../common/data/skills-catalog.ts'
import { isSkillsTxtRow113c } from '../../../common/skills/skill-input-predicates-113c.ts'
import { SKILLS_TXT_ROWS, type SkillsTxtRow } from '../../../common/data/generated-states-skills.ts'
import { CLASS_ID_TO_CODE, preaggregateEquipmentSkillBonuses } from '../hud-skill-bonuses.ts'
import type { ClientUnit } from '../client-unit.ts'
import { removeUnitStateAndStats113c } from '../state-ids-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ServerEventOf } from './event-types.ts'
import { getEquipSlot113c } from './shared-item-helpers.ts'
import { resolveOwnMercId113c } from './shared-monster-helpers.ts'
import { CHAR_CLASS_CODES_113C } from './shared-unit-helpers.ts'

const SKILLS_TXT_BY_ID_113C: ReadonlyMap<number, SkillsTxtRow> = new Map(
  SKILLS_TXT_ROWS.map((row) => [row.id, row]),
)

/**
 * `D2Client.dll 0x6fb50ced..0x6fb50d15`: requires both a valid `SkillDesc.txt` record (`0x6fab17f0`)
 * and `Skills.txt` `enhanceable` flag bit 17 (`D2Common.#11068`, byte `+0x06 & 0x02`).
 * Verified 357/357 against 1.13c `Skills.txt` + `SkillDesc.txt`: matches all 210 class skills,
 * skill 197 (`DiabWall`, page 3), and skill 350 (`Delerium Change`, page 0); excludes non-enhanceable
 * `0..5` and `217..220` and all monster skills without `skilldesc`.
 */
function isSkillEnhanceableWithDesc113c(row: SkillsTxtRow): boolean {
  return row.skillPage > 0 || row.id === 350
}

/**
 * `D2Client.dll 0x6fb5d3d0 -> 0x6fb50c40`: adjusts native skill bonuses (`[pSkill+0x2c]` via
 * `D2Common.#10886`, clamped >= 0) across matching skills on a player unit, removes any skill whose
 * effective level drops to 0 (`D2Common.#10773`), and invokes passive refresh (`D2Common.#10418`).
 */
export function applyPlayerSkillBonus0x6FB50C40(
  world: ClientWorldInternal,
  playerId: number,
  delta: number,
  skillGroup: number,
  mode: number,
): void {
  // 0x6fb5d3f3..0x6fb5d419: player hash table [0x6fbba608] ONLY.
  const playerUnit = world.getUnit('player', playerId >>> 0)
  if (!playerUnit) return
  // 0x6fb50c4e..0x6fb50c54: delta == 0 is invalid (no-op in TS).
  const adj = Math.trunc(delta)
  if (adj === 0) return

  const elemFilter = skillGroup & 0xff
  const pageMode = mode & 0xff
  const isSelf = world.selfId !== 0 && playerUnit.id === world.selfId

  // Snapshot native skill IDs (D2Common.#10304 == -1: owner=-1 native skill nodes only).
  const skillIds = new Set<number>()
  for (const id of playerUnit.skills.keys()) skillIds.add(id)
  for (const id of playerUnit.defaultSkills.keys()) skillIds.add(id)
  for (const id of playerUnit.skillBonuses.keys()) skillIds.add(id)
  if (isSelf) {
    for (const id of world._self.skillEntries.keys()) skillIds.add(id)
    for (const id of world._self.skills.keys()) skillIds.add(id)
  }

  const readStat = (statId: number, param = 0): number =>
    isSelf
      ? (world._self.stats.has(statId, param)
          ? world._self.stats.get(statId, param)
          : playerUnit.stats.get(statId, param))
      : playerUnit.stats.get(statId, param)

  const classId = isSelf && world._self.charClass !== null ? world._self.charClass : playerUnit.classId
  const classCode = CLASS_ID_TO_CODE[classId as CharClassId]
  const selfLevel = isSelf
    ? (world._self.level > 0 ? world._self.level : readStat(12, 0))
    : readStat(12, 0)
  // D2Common.#10306 -> 0x6fd9eba0 (0x6fd9ebc8..0x6fd9ebd9): state 0x86 (134, shrine_skill) adds +2.
  const shrineSkillBonus =
    playerUnit.states.has(134) || (isSelf && world._self.states.has(134)) ? 2 : 0
  // Active equipped-item, socket, runeword, set, and inventory-charm +skills for local player
  // (pass selfStats=undefined so unit stats read via readStat are never double-counted; excludes 0x4100 & detached).
  const equipAgg = isSelf
    ? preaggregateEquipmentSkillBonuses(
        world._containers,
        undefined,
        world._self.weaponSet === 1 ? 1 : 0,
        selfLevel,
        classCode ?? null,
        playerUnit.deactivatedItemIds,
      )
    : undefined
  const allSkillsStat = readStat(127, 0) + (equipAgg?.allSkills ?? 0)
  const classSkillsStat = classCode
    ? readStat(83, classId) + (equipAgg?.classSkills.get(classId) ?? 0)
    : 0

  for (const skillId of skillIds) {
    const row = SKILLS_TXT_BY_ID_113C.get(skillId)
    if (!row || !isSkillEnhanceableWithDesc113c(row)) continue

    const selfEntry = isSelf ? world._self.skillEntries.get(skillId) : undefined
    const baseLevel =
      selfEntry?.baseLevel ??
      playerUnit.skills.get(skillId) ??
      playerUnit.defaultSkills.get(skillId) ??
      (isSelf ? (selfEntry?.level ?? world._self.skills.get(skillId) ?? 0) : 0)
    const curBonus = playerUnit.skillBonuses.get(skillId) ?? (selfEntry?.bonus ?? 0)

    // D2Common.#10306 -> 0x6fd9fcb0:
    //   stat 127 + state 134 (+2) + [pSkill+0x2c] + (ownClass: stat 83 + stat 188[(classId<<3)+skillPage-1]
    //   + min(3, stat 97) | crossClass: uncapped stat 97) + (eType>0: stat 126[eType]) + stat 107[skillId].
    const isOwnClass = Boolean(classCode && row.charclass === classCode)
    const tabParam = isOwnClass && row.skillPage > 0 ? (classId << 3) + (row.skillPage - 1) : -1
    const tabSkillsStat =
      tabParam >= 0 ? readStat(188, tabParam) + (equipAgg?.tabSkills.get(tabParam) ?? 0) : 0
    const rawOskill = readStat(97, skillId) + (equipAgg?.oskills.get(skillId) ?? 0)
    const oskillStat = isOwnClass ? Math.min(3, rawOskill) : rawOskill
    const elemSkillStat =
      row.eType > 0
        ? readStat(126, row.eType) + (equipAgg?.elemSkillsByParam?.get(row.eType) ?? 0)
        : 0
    const singleSkillStat = readStat(107, skillId) + (equipAgg?.singleSkills.get(skillId) ?? 0)
    const statBonus =
      allSkillsStat +
      shrineSkillBonus +
      (isOwnClass ? classSkillsStat : 0) +
      tabSkillsStat +
      oskillStat +
      elemSkillStat +
      singleSkillStat

    // 0x6fb50d00..0x6fb50d0b: D2Common.#10306(pPlayer, pSkill, 1) > 0
    const effBefore = Math.max(0, baseLevel + curBonus + statBonus)
    if (effBefore <= 0) continue

    // 0x6fb50d17..0x6fb50d28: elemType filter (`Skills.txt` EType at +0x1dc), 0 = all.
    if (elemFilter !== 0 && row.eType !== elemFilter) continue

    // 0x6fb50d2a..0x6fb50d40: SkillPage filter (`SkillDesc.txt` +0x02 == mode + 1), 4 = all.
    if (pageMode !== 4 && row.skillPage !== pageMode + 1) continue

    // 0x6fb50d54: D2Common.#10886(pPlayer, skillId, adj) -> [pSkill+0x2c] = max(0, [pSkill+0x2c] + adj).
    const nextBonus = Math.max(0, (curBonus + adj) | 0)
    playerUnit.skillBonuses.set(skillId, nextBonus)
    if (isSelf) {
      world._self.skillEntries.set(skillId, {
        skillId,
        skill: skillId,
        level: baseLevel + nextBonus,
        baseLevel,
        bonus: nextBonus,
      })
      world._self.skills.set(skillId, baseLevel + nextBonus)
    }

    // 0x6fb50d59..0x6fb50d81: if effective level is now 0, remove skill via D2Common.#10773 (0x6fda28b0).
    const effAfter = Math.max(0, baseLevel + nextBonus + statBonus)
    if (effAfter === 0) {
      // 0x6fda28d3..0x6fda28e5: clear wPassiveState (Skills.bin +0x94) if > 0.
      if (row.passiveState !== null && row.passiveState > 0) {
        removeUnitStateAndStats113c(playerUnit, row.passiveState, isSelf ? world._self : undefined)
      }
      // 0x6fda2936..0x6fda294b: clear active/used skill ([pSkillInfo+0x10]) when matching.
      if (playerUnit.castState?.skillId === skillId) {
        playerUnit.castState = undefined
        playerUnit.activeSeqMode = undefined
      }
      playerUnit.skills.delete(skillId)
      playerUnit.skillBonuses.delete(skillId)
      playerUnit.defaultSkills.delete(skillId)
      playerUnit.skillQuantities.delete(skillId)
      if (isSelf) {
        world._self.skills.delete(skillId)
        world._self.skillEntries.delete(skillId)
        world._self.defaultSkills.delete(skillId)
        world._self.skillQuantities.delete(skillId)
        clearZeroedNativeSkillBindings(world, skillId, playerUnit)
      } else {
        if (playerUnit.leftSkill === skillId && playerUnit.leftSkillItemId === undefined) {
          playerUnit.leftSkill = 0
        }
        if (playerUnit.rightSkill === skillId && playerUnit.rightSkillItemId === undefined) {
          playerUnit.rightSkill = 0
        }
      }
    }
  }

  // 0x6fb50d94..0x6fb50d95: D2Common.#10418(pPlayer) passive skill refresh (runs even if skill list is empty).
  playerUnit.passiveSkillRefreshSeq++
  if (isSelf) {
    world._containers.hudRevision++
    world.refreshSelfLocomotionAnimSpeed()
  }
}

/** Clears unbound hotkeys and native left/right hand assignments when a player loses a native skill. */

function clearZeroedNativeSkillBindings(
  world: ClientWorldInternal,
  skillId: number,
  targetUnit?: ClientUnit,
): void {
  if (skillId <= 0) return
  const hasCharges =
    (world._self.skillCharges.get(skillId) ?? 0) > 0 ||
    (world._self.skillQuantities.get(skillId) ?? 0) > 0
  // D2Client.dll 0x6FAC8CD3..0x6FAC8CFF: stat 97 (oskill) grants regardless of class;
  // stat 107 (item_singleskill) ONLY grants when skill.classCode matches player's charClass!
  const selfCharClass = world._self.charClass
  const selfClassCode =
    selfCharClass !== null && selfCharClass >= 0 && selfCharClass < CHAR_CLASS_CODES_113C.length
      ? CHAR_CLASS_CODES_113C[selfCharClass]
      : undefined
  const skillClassCode = SKILLS_BY_ID[skillId]?.classCode?.toLowerCase()
  let hasDirectItemGrant = false
  for (const eq of world.containers.equipment.values()) {
    const slot = getEquipSlot113c(eq)
    if (slot === 11 || slot === 12) continue
    if (eq.identified === false || isItemInactive113c(eq) || targetUnit?.deactivatedItemIds.has(eq.id)) {
      continue
    }
    const statLists: Array<readonly { statId: number; param?: number; value: number }[] | undefined> = [
      eq.stats,
      eq.runewordStats,
    ]
    if (Array.isArray(eq.setBonusStats)) {
      for (const sb of eq.setBonusStats) {
        if (Array.isArray(sb?.stats)) {
          statLists.push(sb.stats)
        }
      }
    }
    for (const list of statLists) {
      if (!Array.isArray(list)) continue
      if (
        list.some((s) => {
          if (s.param !== skillId || s.value <= 0) return false
          if (s.statId === 97) return true
          if (s.statId === 107) {
            return !skillClassCode || !selfClassCode || skillClassCode === selfClassCode
          }
          return false
        })
      ) {
        hasDirectItemGrant = true
        break
      }
    }
    if (hasDirectItemGrant) break
  }
  if (!hasCharges && !hasDirectItemGrant) {
    for (const [slot, binding] of world.skillHotkeys.entries()) {
      if (
        binding.skill === skillId &&
        (binding.itemId === undefined || binding.itemId === 0xffffffff)
      ) {
        world.skillHotkeys.delete(slot)
      }
    }
    if (world._self.leftSkill === skillId && world._self.leftSkillItemId === undefined) {
      world._self.leftSkill = 0
      if (targetUnit) targetUnit.leftSkill = 0
    }
    if (world._self.rightSkill === skillId && world._self.rightSkillItemId === undefined) {
      world._self.rightSkill = 0
      if (targetUnit) targetUnit.rightSkill = 0
      world.syncSelfRightHandAuraState(0)
    }
  }
}

export function handleSkillList(world: ClientWorldInternal, ev: ServerEventOf<'SkillList'>): void {
  // S2C 0x22 with @0xB != 0 (unit in state 7 `playerbody`): D2Client 0x6fb5c800 returns before any lookup (#1654).
  if (ev.playerBodySkip === true) return
  const isStatus0x22 = ev.source === 0x22 || (ev as { isSkillStatus?: boolean }).isSkillStatus === true
  if (isStatus0x22) {
    // S2C 0x22 UpdateSkillStatus (D2Client.dll 0x6fb5c800):
    // - Lookup strictly in player hash table [0x6fbba608]; return on miss (never hijack selfId).
    // - Verify native skill (owner=-1, D2Common.#10708) exists on the player before setting quantity.
    // - Store [pSkill+0x30] via D2Common.#10252 in `skillQuantities` (NEVER `skillCharges`, which is 0x3E stat 204).
    const playerUnit = world.getUnit('player', ev.unitId)
    if (!playerUnit) return
    const isSelfPlayer = world.selfId !== 0 && playerUnit.id === world.selfId
    for (const sk of ev.skills) {
      const skillId = sk.skillId
      if (!isSkillsTxtRow113c(skillId)) continue
      const hasNativeSkill =
        playerUnit.skills.has(skillId) ||
        playerUnit.defaultSkills.has(skillId) ||
        (isSelfPlayer &&
          (world._self.skills.has(skillId) ||
            world._self.skillEntries.has(skillId) ||
            world._self.defaultSkills.has(skillId)))
      if (!hasNativeSkill) continue
      const rawQty =
        ((sk as { quantity?: number }).quantity ??
          (ev as { quantity?: number }).quantity ??
          sk.level ??
          0) & 0xff
      playerUnit.skillQuantities.set(skillId, rawQty)
      if (isSelfPlayer) {
        world._self.skillQuantities.set(skillId, rawQty)
      }
    }
    return
  }

  const isUpdate0x21 = ev.source === 0x21 || ev.flag !== undefined
  if (isUpdate0x21) {
    // S2C 0x21 UpdateSkill (D2Client.dll 0x6fb5c910):
    // - Lookup (unitType@1, unitId@3) via 0x6fb54e20; return on miss (never hijack selfId or clear flag).
    // - Call D2Common.#10302(unit, skillId, level, bRemove=@2):
    //   level === 0 && bRemove !== 0 removes the native skill (0x6fda28b0); otherwise writes [pSkill+0x28] = level.
    // - Mirror to `_self` ONLY when unit is the local player (unitType==='player' && selfId!==0 && id===selfId).
    // - Clear waiting-for-skill-update flag [0x6fbcbfb8] = 0 (0x6fb5c955).
    const targetUnit = world.getUnit(unitTypeFromId(ev.unitType ?? 0), ev.unitId)
    if (!targetUnit) return
    const isSelfPlayer =
      targetUnit.unitType === 'player' && world.selfId !== 0 && targetUnit.id === world.selfId
    const bRemove = (ev.flag ?? 0) !== 0
    let appliedAny = false
    for (const sk of ev.skills) {
      const skillId = sk.skillId
      if (!isSkillsTxtRow113c(skillId)) continue
      appliedAny = true
      const baseLevel = sk.baseLevel ?? sk.level
      if (baseLevel === 0 && bRemove) {
        targetUnit.skills.delete(skillId)
        targetUnit.skillBonuses.delete(skillId)
        targetUnit.defaultSkills.delete(skillId)
        targetUnit.skillQuantities.delete(skillId)
        if (isSelfPlayer) {
          world._self.skills.delete(skillId)
          world._self.skillEntries.delete(skillId)
          world._self.defaultSkills.delete(skillId)
          world._self.skillQuantities.delete(skillId)
          clearZeroedNativeSkillBindings(world, skillId, targetUnit)
        } else {
          if (targetUnit.leftSkill === skillId && targetUnit.leftSkillItemId === undefined) {
            targetUnit.leftSkill = 0
          }
          if (targetUnit.rightSkill === skillId && targetUnit.rightSkillItemId === undefined) {
            targetUnit.rightSkill = 0
          }
        }
      } else {
        targetUnit.skills.set(skillId, baseLevel)
        if (sk.bonus !== undefined) {
          targetUnit.skillBonuses.set(skillId, Math.max(0, Math.trunc(sk.bonus)))
        }
        if (isSelfPlayer) {
          const existing = world._self.skillEntries.get(skillId)
          const bonus = sk.bonus ?? existing?.bonus ?? 0
          const merged: SkillLevel = {
            skillId,
            skill: skillId,
            level: sk.level,
            baseLevel,
            bonus,
          }
          world._self.skillEntries.set(skillId, merged)
          world._self.skills.set(skillId, baseLevel + bonus)
          if (skillId > 0 && baseLevel <= 0 && bonus <= 0 && sk.level <= 0) {
            clearZeroedNativeSkillBindings(world, skillId, targetUnit)
          }
        }
      }
    }
    if (appliedAny) {
      world._waitingForSkillUpdate = false
    }
    return
  }

  // S2C 0x94 BaseSkillLevels & synthetic bulk SkillList
  if (world.selfId === 0 && ev.unitId !== 0) {
    world.selfId = ev.unitId
    world._self.unitId = ev.unitId
    world._containers.setSelfMercId(resolveOwnMercId113c(world))
  }
  const listedPlayer = world.getUnit('player', ev.unitId || world.selfId)
  const isSelfList = ev.unitId === world.selfId || ev.unitId === 0
  for (const sk of ev.skills) {
    const baseLevel = sk.baseLevel ?? sk.level
    if (listedPlayer && isSkillsTxtRow113c(sk.skillId)) {
      listedPlayer.skills.set(sk.skillId, baseLevel)
      if (sk.bonus !== undefined) {
        listedPlayer.skillBonuses.set(sk.skillId, Math.max(0, Math.trunc(sk.bonus)))
      }
    }
    if (!isSelfList) continue
    const rawQuantity = (sk as { quantity?: number }).quantity
    if (rawQuantity !== undefined) {
      world._self.skillQuantities.set(sk.skillId, rawQuantity)
      listedPlayer?.skillQuantities.set(sk.skillId, rawQuantity)
    }
    const existing = world._self.skillEntries.get(sk.skillId)
    const bonus = sk.bonus ?? existing?.bonus ?? 0
    const merged: SkillLevel = {
      skillId: sk.skillId,
      skill: sk.skillId,
      level: sk.level,
      baseLevel,
      bonus,
    }
    world._self.skillEntries.set(sk.skillId, merged)
    world._self.skills.set(sk.skillId, baseLevel + bonus)
    if (sk.skillId > 0 && baseLevel <= 0 && bonus <= 0 && sk.level <= 0) {
      clearZeroedNativeSkillBindings(world, sk.skillId, listedPlayer)
    }
  }
}

export function handleActiveSkill(world: ClientWorldInternal, ev: ServerEventOf<'ActiveSkill'>): void {
  const isHotkey = ev.isHotkey === true || ev.slot !== undefined
  if (isHotkey) {
    // S2C 0x7B AssignSkillHotkey (D2Client.dll 0x6fb5c6d0): direct slot write with NO cross-slot
    // dedup (dedup occurs only on interactive UI rebinding at 0x6faed280).
    const slot = ev.slot ?? ev.unitId
    world.applyServerSkillHotkey0x6FB5C6D0(slot, ev.hand, ev.skill, ev.itemId)
    return
  }
  // S2C 0x23 AssignSkill (D2Client.dll 0x6fb5c780):
  // - Lookup strictly in player hash table [0x6fbba608]; return on miss (never hijack selfId).
  // - Validate 0 <= skillId < SKILLS_TXT_ROW_COUNT (D2Common.#10546 @ 0x6fd9ed6e / #10978 @ 0x6fd9ecce).
  // - No weaponSet toggle on (unitId===0, skill===0xFFFF); only S2C 0x97 toggles weaponSet.
  // - Sync left/right skill + itemId on BOTH remote and local player units; mirror to `_self` only for self.
  if (!isSkillsTxtRow113c(ev.skill)) return
  const playerUnit = world.getUnit('player', ev.unitId)
  if (!playerUnit) return
  const itemId =
    typeof ev.itemId === 'number' && (ev.itemId >>> 0) !== 0xffffffff
      ? (ev.itemId >>> 0)
      : undefined
  if (ev.hand === 'left') {
    playerUnit.leftSkill = ev.skill
    playerUnit.leftSkillItemId = itemId
  } else {
    playerUnit.rightSkill = ev.skill
    playerUnit.rightSkillItemId = itemId
  }
  if (world.selfId !== 0 && playerUnit.id === world.selfId) {
    if (ev.hand === 'left') {
      world._self.leftSkill = ev.skill
      world._self.leftSkillItemId = itemId
    } else {
      world._self.rightSkill = ev.skill
      world._self.rightSkillItemId = itemId
      world.syncSelfRightHandAuraState(ev.skill)
    }
  }
}
