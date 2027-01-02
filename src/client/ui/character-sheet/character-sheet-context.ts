import type { CharacterAttributes } from '../../../common/units/unit-types.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { CombatDamageFormulaBreakdown } from '../../ui-model/combat-stats.ts'
import type { D2ColorCode } from '../font.ts'
import type { TblLang } from '../../i18n/lang.ts'

export type DamageHandKey = 'left' | 'right'

export type CharSheetHoveredElement = 'leftAr' | 'rightAr' | 'defense' | 'close' | 'advStats'

/**
 * `D2Client.dll .data:0x6FBA2188` (`lastHoveredMonsterClassId`) and `.data:0x6FBA218C`
 * (`lastDefenseMonsterClassId`) both initialize to `0x13` (19 = `fallen1`, "Fallen").
 */

export interface CharacterSheetAttributes extends CharacterAttributes {
  baseStr?: number | undefined
  baseDex?: number | undefined
  baseVit?: number | undefined
  baseEne?: number | undefined
  baseDefense?: number | undefined
  defenseColor?: D2ColorCode | undefined
  baseAttackRating?: number | undefined
  leftAttackRating?: number | undefined
  rightAttackRating?: number | undefined
  baseRightAttackRating?: number | undefined
  leftSkillId?: number | undefined
  rightSkillId?: number | undefined
  blockChance?: number | undefined
  shieldBaseBlock?: number | undefined
  extraBlockPct?: number | undefined
  weaponBlockChance?: number | undefined
  lastMonsterName?: string | undefined
  lastMonsterLevel?: number | undefined
  lastMonsterAttackRating?: number | undefined
  lastMonsterDefense?: number | undefined
  lastDefenseMonsterName?: string | undefined
  lastDefenseMonsterLevel?: number | undefined
  lastMonsterClassId?: number | undefined
  lastDefenseMonsterClassId?: number | undefined
  lastMonsterIsDemon?: boolean | undefined
  lastMonsterIsUndead?: boolean | undefined
  lastMonsterIsBossOrUnique?: boolean | undefined
  lastMonsterIsMerc?: boolean | undefined
  lastMonsterIsPlayer?: boolean | undefined
  lastMonsterIsRunning?: boolean | undefined
  ignoreTargetDefense?: boolean | undefined
  targetDefensePct?: number | undefined
  arVsDemon?: number | undefined
  arVsUndead?: number | undefined
  holyShieldActive?: boolean | undefined
  weaponBaseWclass?: string | undefined
  primaryWeaponWsm?: number | undefined
  primaryWeaponIas?: number | undefined
  difficulty?: 0 | 1 | 2 | undefined
  expansion?: boolean | undefined
  ladder?: boolean | undefined
  gameType?: number | undefined
  leftAR?: number | undefined
  leftARColor?: D2ColorCode | undefined
  leftARTop?: number | undefined
  leftARBottom?: number | undefined
  rightAR?: number | undefined
  rightARColor?: D2ColorCode | undefined
  rightARTop?: number | undefined
  rightARBottom?: number | undefined
  leftSkillName?: string | undefined
  rightSkillName?: string | undefined
  leftSkillDmg?: string | undefined
  rightSkillDmg?: string | undefined
  leftSkillDmgColor?: D2ColorCode | undefined
  rightSkillDmgColor?: D2ColorCode | undefined
  leftSkillDmgTop?: string | undefined
  leftSkillDmgBottom?: string | undefined
  leftSkillDmgTopColor?: D2ColorCode | undefined
  leftSkillDmgBottomColor?: D2ColorCode | undefined
  rightSkillDmgTop?: string | undefined
  rightSkillDmgBottom?: string | undefined
  rightSkillDmgTopColor?: D2ColorCode | undefined
  rightSkillDmgBottomColor?: D2ColorCode | undefined
  /** The skill's descdam/descatt handlers draw nothing because the item it uses is missing (0x6FADFD30). */
  leftSkillBlockEmpty?: boolean | undefined
  rightSkillBlockEmpty?: boolean | undefined
  leftDamageFormula?: CombatDamageFormulaBreakdown | undefined
  rightDamageFormula?: CombatDamageFormulaBreakdown | undefined
  maxHp?: number | undefined
  maxHpColor?: D2ColorCode | undefined
  maxMana?: number | undefined
  maxManaColor?: D2ColorCode | undefined
  maxStamina?: number | undefined
  maxStaminaColor?: D2ColorCode | undefined
  strColor?: D2ColorCode | undefined
  dexColor?: D2ColorCode | undefined
  vitColor?: D2ColorCode | undefined
  eneColor?: D2ColorCode | undefined
  maxFireRes?: number | undefined
  maxColdRes?: number | undefined
  maxLightRes?: number | undefined
  maxPoisonRes?: number | undefined
  baseFireRes?: number | undefined
  baseColdRes?: number | undefined
  baseLightRes?: number | undefined
  basePoisonRes?: number | undefined
  fireResColor?: D2ColorCode | undefined
  coldResColor?: D2ColorCode | undefined
  lightResColor?: D2ColorCode | undefined
  poisResColor?: D2ColorCode | undefined
  weaponStrBonus?: number | undefined
  weaponDexBonus?: number | undefined
  weaponPhysBaseMin?: number | undefined
  weaponPhysBaseMax?: number | undefined
  weaponIsRanged?: boolean | undefined
  arPctBonus?: number | undefined
  [key: string]: any
}

export interface FormattedStatBasePlusBonus {
  readonly text: string
  readonly font: 'font8' | 'font6'
  readonly color: D2ColorCode
}

export interface StatGainTooltipLine {
  readonly text: string
  readonly color: D2ColorCode
  readonly font: 'fontexocet10' | 'font8' | 'font6'
  readonly align?: 'left' | 'center' | 'right' | undefined
}

export interface IasBreakpointEntry {
  readonly ias: number
  readonly frames: string
}

export interface IasBreakpointResult {
  readonly isAttack: boolean
  readonly entries: readonly IasBreakpointEntry[]
  readonly activeIndex: number
}

/** Pre-composited 1:1 native texel cache for the advanced-stats `!` button socket. */
interface AdvStatsCompositeCache {
  charSheetImg: HTMLImageElement
  questLastImg: HTMLImageElement
  frames: [HTMLCanvasElement | null, HTMLCanvasElement | null]
}

/**
 * Typed leaf context implemented directly by `CharacterSheetPanel` so extracted
 * advanced-stats and hover-tooltip helpers receive `this` with zero allocation.
 */
export interface CharacterSheetPanelContext {
  readonly lang: TblLang
  readonly classCode: CharacterClassCode | null
  readonly attrs: CharacterSheetAttributes
  readonly hoveredElement: CharSheetHoveredElement | null
  readonly advancedStatsOpen: boolean
  readonly advStatsBtnPressed: boolean
  advStatsCompositeCache: AdvStatsCompositeCache | null
  formatVanillaHoverTooltipLines(): string[]
}
