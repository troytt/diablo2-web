/**
 * Shared 1.13c HUD skill damage string evaluator used by both `HudModel` and `HudManager`.
 */

import { mulDiv113c } from '../../common/data/mul-div-113c.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { getEmbeddedDropTables } from '../../common/items/embedded-drop-tables.ts'
import type { UiInventoryItem } from '../../common/items/inventory-model.ts'
import { calculateDetailedDamage, createInitialState } from '../../common/skills/skill-calc-engine.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'

export interface SkillDamageHudLike {
  readonly currentClass?: string | null | undefined
  readonly charSheet: {
    readonly attrs: {
      readonly str?: number | undefined
      readonly dex?: number | undefined
      readonly leftSkillId?: number | undefined
      readonly leftSkillDmg?: string | undefined
      readonly rightSkillId?: number | undefined
      readonly rightSkillDmg?: string | undefined
      readonly weaponStrBonus?: number | undefined
      readonly weaponDexBonus?: number | undefined
    }
  }
  readonly inventory: {
    readonly equipped: {
      readonly weapon1?: UiInventoryItem | null | undefined
      readonly weapon2?: UiInventoryItem | null | undefined
    }
  }
  readonly skillTree: {
    getEffectiveLevel(skillId: number): number
    readonly hardPoints: ReadonlyMap<number, number>
    readonly bonusLevels: ReadonlyMap<number, number>
  }
}

/**
 * Ground Truth (Diablo II v1.13c):
 * Resolves base physical damage `(min, max)` for an equipped weapon `UiInventoryItem`,
 * consulting structured fields (`minDamage`/`maxDamage`, `rawItem.base`) and canonical
 * `Weapons.txt` (`getEmbeddedDropTables().weapons.get(code)`) before falling back to
 * tooltip string parsing for synthetic items without a canonical code.
 */
export function resolveEquippedWeaponBaseDamage(
  weapon: UiInventoryItem | null | undefined,
  skillId: number,
): { min: number; max: number } | null {
  if (!weapon) return null

  const isThrowSkill = skillId === 2 || skillId === 4
  const structured = weapon as {
    minDamage?: number
    maxDamage?: number
    twoHandMinDamage?: number
    twoHandMaxDamage?: number
    throwMinDamage?: number
    throwMaxDamage?: number
  }
  if (
    isThrowSkill &&
    typeof structured.throwMinDamage === 'number' &&
    typeof structured.throwMaxDamage === 'number' &&
    structured.throwMaxDamage > 0
  ) {
    return { min: structured.throwMinDamage, max: structured.throwMaxDamage }
  }
  if (
    typeof structured.minDamage === 'number' &&
    typeof structured.maxDamage === 'number' &&
    structured.maxDamage > 0
  ) {
    return { min: structured.minDamage, max: structured.maxDamage }
  }

  const rawBase = weapon.rawItem?.base as
    | {
        kind?: string
        mindam?: number
        maxdam?: number
        twoHandedMindam?: number
        twoHandedMaxdam?: number
        minMisDam?: number
        maxMisDam?: number
        twoHanded?: boolean
      }
    | undefined
  if (rawBase) {
    if (
      isThrowSkill &&
      typeof rawBase.minMisDam === 'number' &&
      typeof rawBase.maxMisDam === 'number' &&
      rawBase.maxMisDam > 0
    ) {
      return { min: rawBase.minMisDam, max: rawBase.maxMisDam }
    }
    if (
      rawBase.twoHanded &&
      typeof rawBase.twoHandedMindam === 'number' &&
      typeof rawBase.twoHandedMaxdam === 'number' &&
      rawBase.twoHandedMaxdam > 0
    ) {
      return { min: rawBase.twoHandedMindam, max: rawBase.twoHandedMaxdam }
    }
    if (
      typeof rawBase.mindam === 'number' &&
      typeof rawBase.maxdam === 'number' &&
      rawBase.maxdam > 0
    ) {
      return { min: rawBase.mindam, max: rawBase.maxdam }
    }
  }

  const code = (weapon.code ?? '').trim().toLowerCase()
  if (code) {
    const wRow = getEmbeddedDropTables().weapons.get(code)
    if (wRow) {
      if (
        isThrowSkill &&
        typeof wRow.minMisDam === 'number' &&
        typeof wRow.maxMisDam === 'number' &&
        wRow.maxMisDam > 0
      ) {
        return { min: wRow.minMisDam, max: wRow.maxMisDam }
      }
      if (
        wRow.twoHanded &&
        typeof wRow.twoHandedMindam === 'number' &&
        typeof wRow.twoHandedMaxdam === 'number' &&
        wRow.twoHandedMaxdam > 0
      ) {
        return { min: wRow.twoHandedMindam, max: wRow.twoHandedMaxdam }
      }
      if (typeof wRow.mindam === 'number' && typeof wRow.maxdam === 'number' && wRow.maxdam > 0) {
        return { min: wRow.mindam, max: wRow.maxdam }
      }
    }
  }

  // Fallback for synthetic test items without a canonical Weapons.txt code
  const dmgText = weapon.damageEn ?? weapon.damage ?? ''
  const m = /(\d+)\s*(?:-|to)\s*(\d+)/.exec(dmgText)
  if (m) {
    return { min: Number(m[1]), max: Number(m[2]) }
  }

  return null
}

/**
 * Shared 1.13c HUD skill damage string evaluator used by both `HudManager` and `HudModel`.
 */
export function computeHudSkillDamageString(
  skillId: number,
  hud: SkillDamageHudLike,
  fallbackSkillEntries?: ReadonlyMap<
    number,
    {
      readonly level: number
      readonly baseLevel?: number | undefined
      readonly bonus?: number | undefined
    }
  >,
  activeStates?: ReadonlySet<number>,
): string {
  const strBonus = 1 + (hud.charSheet.attrs.str || 0) / 100
  if (skillId === 0 || skillId === 2 || skillId === 4) {
    if (skillId === hud.charSheet.attrs.leftSkillId && hud.charSheet.attrs.leftSkillDmg && hud.charSheet.attrs.leftSkillDmg !== '--') {
      return hud.charSheet.attrs.leftSkillDmg
    }
    if (skillId === hud.charSheet.attrs.rightSkillId && hud.charSheet.attrs.rightSkillDmg && hud.charSheet.attrs.rightSkillDmg !== '--') {
      return hud.charSheet.attrs.rightSkillDmg
    }
    const w = skillId === 4 ? hud.inventory.equipped.weapon2 : hud.inventory.equipped.weapon1
    const baseDmg = resolveEquippedWeaponBaseDamage(w, skillId)
    const strPct = hud.charSheet.attrs.weaponStrBonus ?? 100
    const dexPct = hud.charSheet.attrs.weaponDexBonus ?? 0
    const statEd =
      Math.trunc(((hud.charSheet.attrs.str || 0) * strPct) / 100) +
      Math.trunc(((hud.charSheet.attrs.dex || 0) * dexPct) / 100)
    if (baseDmg) {
      const minDmg = Math.max(1, baseDmg.min + mulDiv113c(statEd, baseDmg.min, 100))
      const maxDmg = Math.max(minDmg + 1, baseDmg.max + mulDiv113c(statEd, baseDmg.max, 100))
      return `${minDmg}-${maxDmg}`
    }
    if (skillId === 0) {
      const minDmg = Math.max(1, Math.floor(1 * strBonus))
      const maxDmg = Math.max(2, Math.floor(2 * strBonus))
      return `${minDmg}-${maxDmg}`
    }
    return '--'
  }

  const def = SKILLS_BY_ID[skillId]
  if (!def) return '--'
  const treeEff = hud.skillTree.getEffectiveLevel(skillId)
  const sl = fallbackSkillEntries?.get(skillId)
  const effLvl =
    treeEff > 0
      ? treeEff
      : fallbackSkillEntries !== undefined
        ? sl
          ? Math.max(0, (sl.baseLevel ?? sl.level) + (sl.bonus ?? 0))
          : 0
        : 1
  if (effLvl <= 0) return '--'

  const calcState = createInitialState((hud.currentClass ?? def.classCode ?? 'sor') as CharacterClassCode)
  for (const [id, pts] of hud.skillTree.hardPoints.entries()) {
    calcState.hardPoints[id] = pts
  }
  for (const [id, bon] of hud.skillTree.bonusLevels.entries()) {
    if (fallbackSkillEntries === undefined || (hud.skillTree.hardPoints.get(id) ?? 0) > 0) {
      calcState.specificSoftPoints[id] = bon
    }
  }
  const dmg = calculateDetailedDamage(calcState, def, effLvl)
  if (dmg.hasDamage && dmg.finalMax > 0) {
    let concBonusPct = 0
    if (skillId === 112 && activeStates?.has(42)) {
      const concTreeEff = hud.skillTree.getEffectiveLevel(113)
      const concSl = fallbackSkillEntries?.get(113)
      const concLvl =
        concTreeEff > 0
          ? concTreeEff
          : concSl
            ? Math.max(0, (concSl.baseLevel ?? concSl.level) + (concSl.bonus ?? 0))
            : 1
      if (concLvl > 0) {
        concBonusPct = Math.floor((60 + 15 * (concLvl - 1)) / 2)
      }
    }
    if (dmg.withSynergyMin256 !== undefined && dmg.withSynergyMax256 !== undefined) {
      const masteryPct = dmg.masteryMultiplier > 1 ? dmg.masteryBonusPct : 0
      const postMin256 = dmg.withSynergyMin256 + mulDiv113c(masteryPct, dmg.withSynergyMin256, 100)
      const postMax256 = dmg.withSynergyMax256 + mulDiv113c(masteryPct, dmg.withSynergyMax256, 100)
      const finalMin = concBonusPct > 0 ? mulDiv113c(100 + concBonusPct, postMin256, 100) >> 8 : (postMin256 >> 8)
      const finalMax = concBonusPct > 0 ? mulDiv113c(100 + concBonusPct, postMax256, 100) >> 8 : (postMax256 >> 8)
      return `${finalMin}-${finalMax}`
    }
    const finalMin = concBonusPct > 0 ? mulDiv113c(100 + concBonusPct, dmg.finalMin, 100) : dmg.finalMin
    const finalMax = concBonusPct > 0 ? mulDiv113c(100 + concBonusPct, dmg.finalMax, 100) : dmg.finalMax
    return `${finalMin}-${finalMax}`
  }
  return '--'
}
