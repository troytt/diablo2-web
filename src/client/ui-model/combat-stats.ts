/**
 * Character-sheet combat stats: attack rating and damage for each hand (Diablo II v1.13c parity).
 *
 * Gitea #756 (per-hand attack rating) and #757 (per-hand damage + damage colours); PROJECT.md rules
 * 16, 17, 21, 23 (`.agents/teamwork/teamwork_preview_orchestrator_char_sheet/PROJECT.md`).
 *
 * This module is a PURE core: plain typed inputs → numbers / strings, no ClientWorld access. Every
 * number that comes from a game table (Weapons.txt, Armor.txt, ItemTypes.txt, Skills.txt,
 * CharStats.txt, ItemStatCost.txt, States.txt) arrives through `CombatInput`; this file only encodes
 * the D2 code paths. D2MOO (the 1.10f decompilation, `D2MOO/source/...`) is the code-path stand-in
 * for 1.13c. Code paths used:
 *  - AR:            D2Common `UNITS_GetAttackRate` (1.13c #10621 @ `0x6FD81EA0`, Units.cpp:2394-2418) and the attacker side of the
 *                   D2Game hit check (SUnitDmg.cpp:2495-2541).
 *  - Physical:      D2Game `SUNITDMG_ApplyDamageBonuses` (SUnitDmg.cpp:146-246).
 *  - Element adds:  D2Game `SUNITDMG_FillDamageValues` (SUnitDmg.cpp:249-629).
 *  - Kick:          D2Common `SKILLS_CalculateKickDamage` (D2Skills.cpp:3540-3630), D2Game
 *                   SkillAss.cpp:1192-1240, kick base D2Skills.cpp:2501-2517 / 2567-2584.
 *  - Hand / stat-list selection: D2Game `sub_6FC7C7B0` / `sub_6FC7C900` (Player.cpp:824-967);
 *                   D2Common `INVENTORY_GetEquippedWeapon` (D2Inventory.cpp:1923-1970),
 *                   `INVENTORY_GetCompositItem` (D2Inventory.cpp:1448-1491),
 *                   `INVENTORY_GetLeftHandWeapon` / `INVENTORY_GetSecondaryWeapon`
 *                   (D2Inventory.cpp:1388-1446), `INVENTORY_GetWieldType` (D2Inventory.cpp:2390-2466).
 *  - Stat lists:    D2Common `sub_6FDB5830` (D2StatList.cpp:168-436: damagerelated exclusion of
 *                   STATLIST_DYNAMIC lists, op 2 unit-level, op 4 / 5 / 13 item-level),
 *                   `ComputeStatPercentage` (D2StatList.cpp:157-166).
 *  - Item base:     ItemMods.cpp:925-955 (base damage stats), `ITEMMODS_ApplyEthereality`
 *                   (ItemMods.cpp:2531-2546).
 *  - Masteries:     `SKILLS_GetWeaponMasteryBonus` / `D2Common_11024` (D2Skills.cpp:3014-3110).
 *  - Skill AR %:    `SKILLS_GetToHitFactor` (D2Skills.cpp:2405-2425).
 *  - Colours:       PROJECT.md rule 16 — States.txt attblue / damblue / attred / damred of the active
 *                   states; red beats blue; there is no green (green_evidence.md).
 *
 * Units: like D2, damage is computed in 1/256 units ("<< 8") and displayed with ">> 8". Poison stats
 * are in the internal per-frame 1/256 unit and are displayed as floor(rate · length / 256).
 */

import { S } from './combat/combat-stats-types.ts'
import type { ActiveWeaponStatGainInfo, CombatInput, CombatStats } from './combat/combat-stats-types.ts'
import {
  arm,
  equippedWeaponSide,
  isThrowAttack,
  isWeaponItem,
  makeUnitView,
  mergedArms,
  selectSkillWeapon,
  weaponMasteryBonus,
  wieldType,
} from './combat/combat-weapon-view.ts'
import { handStats, validateInput } from './combat/combat-formula-breakdown.ts'

export {
  COMBAT_STAT,
  UNIT_PER_LEVEL_OPS,
  calculatePercentage,
  computeStatPercentage,
} from './combat/combat-stats-types.ts'

export type {
  StatReader,
  CombatStateColorFlag,
  CombatColor,
  SkillRangeCode,
  CombatWeaponRow,
  CombatArmItem,
  LayeredStatEntry113c,
  CombatStatList,
  CombatMastery,
  CombatBoots,
  CombatSkillInput,
  CombatShield,
  CombatInput,
  CombatDamageComponents,
  CombatSpellDamageBreakdown,
  CombatVengeanceBreakdown,
  CombatDragonTailBreakdown,
  CombatDamageFormulaBreakdown,
  DamageFormulaBreakdown,
  CombatHandStats,
  CombatStats,
  CombatBlockInput,
  ActiveWeaponStatGainInfo,
} from './combat/combat-stats-types.ts'

export {
  wieldType,
  selectSkillWeapon,
  weaponMasteryBonus,
  resolveWeaponBlock0x6FB6C430,
  chanceToBlock,
} from './combat/combat-weapon-view.ts'

export { composeDamageText } from './combat/combat-damage-calc.ts'

/** Character-sheet AR / damage / colours for the left and right skill (rule 22 field names). */
export function computeCombatStats(input: CombatInput): CombatStats {
  validateInput(input)
  const left = handStats(input, input.leftSkill)
  const right = handStats(input, input.rightSkill)
  return {
    attackRating: left.attackRating,
    baseAttackRating: left.baseAttackRating,
    attackRatingColor: left.attackRatingColor,
    rightAttackRating: right.attackRating,
    baseRightAttackRating: right.baseAttackRating,
    rightAttackRatingColor: right.attackRatingColor,
    leftSkillDmg: left.damageText,
    rightSkillDmg: right.damageText,
    leftSkillDmgColor: left.damageColor,
    rightSkillDmgColor: right.damageColor,
    leftSkillDmgTop: left.damageTopText,
    leftSkillDmgBottom: left.damageBottomText,
    rightSkillDmgTop: right.damageTopText,
    rightSkillDmgBottom: right.damageBottomText,
    leftARTop: left.attackRatingTop,
    leftARBottom: left.attackRatingBottom,
    rightARTop: right.attackRatingTop,
    rightARBottom: right.attackRatingBottom,
    left,
    right,
  }
}

/**
 * Computes the active weapon's 1.13c `StrBonus`, `DexBonus`, base physical damage range
 * (`SUNITDMG_ApplyDamageBonuses` pre-%ED physical range), ranged/thrown weapon flag, and
 * `%AR` bonus (`SKILLS_GetToHitFactor` + `ITEM_TOHIT_PERCENT` + weapon mastery).
 */
export function computeActiveWeaponStatGainInfo(input: CombatInput): ActiveWeaponStatGainInfo {
  validateInput(input)
  const skill = input.leftSkill
  const selected = selectSkillWeapon(input, skill) ?? equippedWeaponSide(input)
  const merged = mergedArms(input, skill, selected)
  const unit = makeUnitView(input, merged, true)
  const normal = unit(S.ITEM_NORMALDAMAGE)
  const item = selected === null ? null : arm(input, selected)
  if (isWeaponItem(item)) {
    const thrown = isThrowAttack(item, skill)
    let rawMin: number
    let rawMax: number
    if (thrown) {
      rawMin = unit(S.ITEM_THROW_MINDAMAGE)
      rawMax = unit(S.ITEM_THROW_MAXDAMAGE)
    } else if (wieldType(input) === 2) {
      rawMin = unit(S.SECONDARY_MINDAMAGE)
      rawMax = unit(S.SECONDARY_MAXDAMAGE)
    } else {
      rawMin = unit(S.MINDAMAGE)
      rawMax = unit(S.MAXDAMAGE)
    }
    const basePhysMin = Math.max(1, rawMin + normal)
    const basePhysMax = Math.max(basePhysMin + 1, rawMax + normal)
    const masteryAr = weaponMasteryBonus(input, item, skill, 'tohit')
    const arPctBonus = masteryAr + skill.toHitPercent + unit(S.ITEM_TOHIT_PERCENT)
    const isRanged =
      thrown ||
      item.weapon.weaponClass === 'bow' ||
      item.weapon.weaponClass === 'xbow' ||
      item.isType('miss')
    return {
      strBonus: item.weapon.strBonus,
      dexBonus: item.weapon.dexBonus,
      basePhysMin,
      basePhysMax,
      isRanged,
      arPctBonus,
    }
  }
  const basePhysMin = Math.max(1, Math.max(unit(S.MINDAMAGE), 1) + normal)
  const basePhysMax = Math.max(basePhysMin + 1, Math.max(unit(S.MAXDAMAGE), 2) + normal)
  const arPctBonus = skill.toHitPercent + unit(S.ITEM_TOHIT_PERCENT)
  return {
    strBonus: 100,
    dexBonus: 0,
    basePhysMin,
    basePhysMax,
    isRanged: false,
    arPctBonus,
  }
}
