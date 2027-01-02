/**
 * Shared constants, integer math helpers, and public input/output types for character-sheet combat stats.
 */

import type { CharacterClassCode } from '../../../common/units/classes.ts'
import { mulDiv113c } from '../../../common/data/mul-div-113c.ts'

// ─── ItemStatCost.txt row ids (1.13c, repo RAW_ITEM_STAT_COST; D2MOO STAT_* enum) ─────────────────

/** ItemStatCost.txt `ID` of every stat this module reads. Verified against the table in the tests. */
export const COMBAT_STAT = {
  ITEM_MAXDAMAGE_PERCENT: 17,
  ITEM_MINDAMAGE_PERCENT: 18,
  TOHIT: 19,
  TOBLOCK: 20,
  MINDAMAGE: 21,
  MAXDAMAGE: 22,
  SECONDARY_MINDAMAGE: 23,
  SECONDARY_MAXDAMAGE: 24,
  DAMAGEPERCENT: 25,
  FIREMINDAM: 48,
  FIREMAXDAM: 49,
  LIGHTMINDAM: 50,
  LIGHTMAXDAM: 51,
  MAGICMINDAM: 52,
  MAGICMAXDAM: 53,
  COLDMINDAM: 54,
  COLDMAXDAM: 55,
  POISONMINDAM: 57,
  POISONMAXDAM: 58,
  POISONLENGTH: 59,
  SKILL_POISON_OVERRIDE_LENGTH: 101,
  ITEM_NORMALDAMAGE: 111,
  ITEM_TOHIT_PERCENT: 119,
  ITEM_KICKDAMAGE: 137,
  ITEM_THROW_MINDAMAGE: 159,
  ITEM_THROW_MAXDAMAGE: 160,
  ITEM_MAXDAMAGE_PERLEVEL: 218,
  ITEM_MAXDAMAGE_PERCENT_PERLEVEL: 219,
  ITEM_TOHIT_PERLEVEL: 224,
  ITEM_TOHITPERCENT_PERLEVEL: 225,
  ITEM_COLD_DAMAGEMAX_PERLEVEL: 226,
  ITEM_FIRE_DAMAGEMAX_PERLEVEL: 227,
  ITEM_LTNG_DAMAGEMAX_PERLEVEL: 228,
  ITEM_POIS_DAMAGEMAX_PERLEVEL: 229,
  ITEM_KICK_DAMAGE_PERLEVEL: 249,
  PROGRESSIVE_TOHIT: 325,
  POISON_COUNT: 326,
  PASSIVE_FIRE_MASTERY: 329,
  PASSIVE_LTNG_MASTERY: 330,
  PASSIVE_COLD_MASTERY: 331,
  PASSIVE_POIS_MASTERY: 332,
  PASSIVE_MASTERY_MELEE_TH: 342,
  PASSIVE_MASTERY_MELEE_DMG: 343,
  PASSIVE_MASTERY_MELEE_CRIT: 344,
  PASSIVE_MASTERY_THROW_TH: 345,
  PASSIVE_MASTERY_THROW_DMG: 346,
  PASSIVE_MASTERY_THROW_CRIT: 347,
  PASSIVE_WEAPONBLOCK: 348,
  PASSIVE_MAG_MASTERY: 357,
} as const

export const S = COMBAT_STAT

/**
 * Unit-level per-level ops: ItemStatCost.txt rows with `op` = 2, `op base` = level
 * (D2StatList.cpp:229-255: applied on the PLAYER list to the aggregated source stat —
 * `target += (clvl · Σsource) >> op param`). Only the rows whose target this module reads; the tests
 * check every entry (and that no other op-2 row targets a stat read here) against ItemStatCost.txt.
 */
export const UNIT_PER_LEVEL_OPS: readonly { readonly source: number; readonly target: number; readonly shift: number }[] = [
  { source: S.ITEM_TOHIT_PERLEVEL, target: S.TOHIT, shift: 1 },
  { source: S.ITEM_TOHITPERCENT_PERLEVEL, target: S.ITEM_TOHIT_PERCENT, shift: 1 },
  { source: S.ITEM_COLD_DAMAGEMAX_PERLEVEL, target: S.COLDMAXDAM, shift: 3 },
  { source: S.ITEM_FIRE_DAMAGEMAX_PERLEVEL, target: S.FIREMAXDAM, shift: 3 },
  { source: S.ITEM_LTNG_DAMAGEMAX_PERLEVEL, target: S.LIGHTMAXDAM, shift: 3 },
  { source: S.ITEM_POIS_DAMAGEMAX_PERLEVEL, target: S.POISONMAXDAM, shift: 3 },
  { source: S.ITEM_KICK_DAMAGE_PERLEVEL, target: S.ITEM_KICKDAMAGE, shift: 3 },
]

/** ItemStatCost.txt `op param` of 218 (op 4) and 219 (op 5): `(clvl · v) >> 3`. */
export const ITEM_PER_LEVEL_SHIFT = 3

/** Item-level op stats of a weapon (ops 13 / 4 / 5): consumed inside the weapon's own stat list. */
export const WEAPON_LOCAL_OP_STATS: ReadonlySet<number> = new Set([
  S.ITEM_MAXDAMAGE_PERCENT,
  S.ITEM_MINDAMAGE_PERCENT,
  S.ITEM_MAXDAMAGE_PERLEVEL,
  S.ITEM_MAXDAMAGE_PERCENT_PERLEVEL,
])

/** The six item damage stats whose base value comes from Weapons.txt (ItemMods.cpp:925-955). */
export const WEAPON_DAMAGE_STATS: ReadonlySet<number> = new Set([
  S.MINDAMAGE,
  S.MAXDAMAGE,
  S.SECONDARY_MINDAMAGE,
  S.SECONDARY_MAXDAMAGE,
  S.ITEM_THROW_MINDAMAGE,
  S.ITEM_THROW_MAXDAMAGE,
])
export const MAX_DAMAGE_STATS: ReadonlySet<number> = new Set([S.MAXDAMAGE, S.SECONDARY_MAXDAMAGE, S.ITEM_THROW_MAXDAMAGE])

// ─── Integer helpers (C/C++ int32 semantics) ──────────────────────────────────────────────────────

/** `a / b` on int32 operands (truncates toward zero). */
export function idiv(a: number, b: number): number {
  if (b === 0) throw new Error('combat-stats: integer division by zero')
  return Math.trunc(a / b)
}

export function assertInt(value: number, what: string): number {
  if (!Number.isInteger(value)) throw new Error(`combat-stats: ${what} must be an integer, got ${value}`)
  return value
}

/**
 * D2Game `MONSTERUNIQUE_CalculatePercentage(a1, a2, a3)` (MonsterUnique.cpp:233-262): `a1 · a2 / a3`
 * with D2's overflow guards; int32 products wrap like the x86 build, int64 branch is exact.
 */
export function calculatePercentage(a1: number, a2: number, a3: number): number {
  if (a3 === 0) return 0
  if (a1 <= 1048576) {
    if (a2 <= 65536) return idiv(Math.imul(a2, a1), a3) | 0
    if (a3 <= a2 >> 4) return Math.imul(a1, idiv(a2, a3))
  } else if (a3 <= a1 >> 4) {
    return Math.imul(a2, idiv(a1, a3))
  }
  const prod = a2 * a1
  if (prod >= -Number.MAX_SAFE_INTEGER && prod <= Number.MAX_SAFE_INTEGER) {
    return Math.trunc(prod / a3) | 0
  }
  return Number(BigInt.asIntN(32, (BigInt(a2) * BigInt(a1)) / BigInt(a3)))
}

/** D2Common `EvalStatWithOps113c` (`0x6FD89530`): integer `mulDiv113c(pct, value, 100)`. */
export function computeStatPercentage(value: number, pct: number): number {
  if (pct === 0) return 0
  return mulDiv113c(pct, value, 100)
}

// ─── Inputs ───────────────────────────────────────────────────────────────────────────────────────

/** Stat getter: D2 `STATLIST_GetUnitStat` semantics — absent stats read 0. */
export type StatReader = (statId: number, param?: number) => number

/** States.txt colour columns that drive the AR / damage colour (PROJECT.md rule 16). */
export type CombatStateColorFlag = 'attblue' | 'damblue' | 'attred' | 'damred'

/** AR / damage colours (`D2Client.dll` `0x6FADE190` / `0x6FAE0E30`: state flags + elemental/poison damage colors). */
export type CombatColor = 'white' | 'blue' | 'red' | 'yellow' | 'green'

/** Skills.txt `range` codes (SkillsTbls.cpp:717-721 linker order none=0, h2h=1, rng=2, both=3, loc=4). */
export type SkillRangeCode = 'none' | 'h2h' | 'rng' | 'both' | 'loc'

/** Weapons.txt row data of a weapon item (all values straight from the 1.13c table). */
export interface CombatWeaponRow {
  readonly code: string
  /** `mindam` / `maxdam` (blank → 0). */
  readonly minDam: number
  readonly maxDam: number
  /** `2handmindam` / `2handmaxdam` (blank → 0). */
  readonly twoHandMinDam: number
  readonly twoHandMaxDam: number
  /** `minmisdam` / `maxmisdam` (blank → 0). */
  readonly minMisDam: number
  readonly maxMisDam: number
  /** `StrBonus` / `DexBonus` (ITEMS_GetStrengthBonus / ITEMS_GetDexBonus). */
  readonly strBonus: number
  readonly dexBonus: number
  /** `2handed` (ITEMS_CheckWeaponIfTwoHanded). */
  readonly twoHanded: boolean
  /** `1or2handed` (ITEMS_Is1Or2Handed, barbarian only). */
  readonly oneOrTwoHanded: boolean
  /** ItemTypes.txt `Throwable` of the row's `type` (ITEMS_CheckIfThrowable, Items.cpp:1487-1516). */
  readonly throwable: boolean
  /** `wclass` (ITEMS_GetWeaponClassId), e.g. '1hs', '1ht', 'ht1', '2hs', 'bow'. */
  readonly weaponClass: string
}

/** An item in an arm slot (body loc 4 = right arm, 5 = left arm; rule 23 — never 11/12). */
export interface CombatArmItem {
  /** Weapons.txt row when the item is-a `weap` (ITEMTYPE_WEAPON); null for shields, quivers, … */
  readonly weapon: CombatWeaponRow | null
  /** Items.txt `component` (ITEMS_GetComponent; 5 = right hand, 6 = left hand, 7 = shield). */
  readonly component: number
  /** IFLAG_ETHEREAL. */
  readonly ethereal: boolean
  /** `quality === 1` (`crude`/`cracked`/`damaged`/`low quality`): `trunc(v * 3 / 4)` before ethereal `1.5x`. */
  readonly lowQuality?: boolean | undefined
  /** ITEMS_CanBeEquipped (Items.cpp:4493-4505): not IFLAG_BROKEN / IFLAG_NOEQUIP. */
  readonly canBeEquipped: boolean
  /** ItemTypes.txt ancestry test of the item (ITEMS_CheckItemTypeId). */
  readonly isType: (itemTypeCode: string) => boolean
  /**
   * Pre-op stat values of the item's own lists (affixes, runeword, item set bonuses, socket fillers).
   * The Weapons.txt base damage is NOT included (it is added here from `weapon`).
   */
  readonly localRaw: StatReader
  /** Optional presence check so an explicit `0` `stat 18` does not fall back to `stat 17`. */
  readonly localHas?: ((statId: number) => boolean) | undefined
}

/** A layered `(layer, value)` entry for stats such as `348` (`passive_weaponblock`, `D2Common.#10702`). */
export interface LayeredStatEntry113c {
  readonly layer: number
  readonly value: number
}

/** A stat list of the unit other than the two arm items (rule 15 sources). */
export interface CombatStatList {
  /**
   * `item`: a non-arm item (armour, jewellery, charm; incl. its socket fillers) — item-level op 4
   * (218) applies to it. `state`: a state list (aura, curse, buff; 0xA8 deltas) — excluded from the
   * `base*` values. `other`: base stats, passives, player-level set bonuses.
   */
  readonly kind: 'item' | 'state' | 'other'
  /** Pre-op stat values of the list. */
  readonly get: StatReader
  /** Optional presence check so an explicit `0` `stat 18` does not fall back to `stat 17`. */
  readonly has?: ((statId: number) => boolean) | undefined
  /** True when the list already holds post-op item `FullStats` (skip re-applying item-local `stat 218`). */
  readonly isFullStats?: boolean | undefined
  /** Optional layered stat entries of the list (e.g. stat 348 `passive_weaponblock` by `ItemTypes` ID). */
  readonly entries?: ((statId: number) => readonly LayeredStatEntry113c[]) | undefined
}

/** A weapon-mastery passive stat entry (D2 stat layer = ItemTypes code of the skill's `passiveitype`). */
export interface CombatMastery {
  readonly statId: 342 | 343 | 344 | 345 | 346 | 347
  readonly itemType: string
  readonly value: number
}

/** Armor.txt data of the boots for the kick formula (D2Skills.cpp:3540-3630). */
export interface CombatBoots {
  /** Armor.txt `mindam` / `maxdam` (kick damage of the boots). */
  readonly minDam: number
  readonly maxDam: number
  /** Armor.txt `StrBonus` / `DexBonus`. */
  readonly strBonus: number
  readonly dexBonus: number
}

/** The left or right skill. */
export interface CombatSkillInput {
  /** Skills.txt `Id`. */
  readonly id: number
  /** Effective skill level (hard points + bonuses); 0 = not usable → '--'. */
  readonly level: number
  /** Skills.txt `weapsel` (blank → 0). */
  readonly weapSel: number
  /** Skills.txt `Kick`. */
  readonly kick: boolean
  /** Skills.txt `SrcDam` (blank → 0; SUNITDMG_FillDamageValues treats 0 as 128, SUnitDmg.cpp:256-259). */
  readonly srcDam: number
  /** Skills.txt `itypea1` ('' when blank). */
  readonly itypeA1: string
  /** ITEMS_CheckType(itypea1, ITEMTYPE_THROWN_WEAPON): itypea1 is-a `thro` (false when blank). */
  readonly itypeA1IsThrown: boolean
  /** Skills.txt `range`. */
  readonly range: SkillRangeCode
  /** SKILLS_GetToHitFactor value (see `skillToHitPercent`). */
  readonly toHitPercent: number
  /** D2DamageStrc::dwEnDmgPct set by the skill (its "+x% damage"), 0 for skills without one. */
  readonly damagePercent: number
  /** D2DamageStrc::dwPhysDamage set by the skill before the weapon roll, in 1/256 units. */
  readonly skillPhysical256: { readonly min: number; readonly max: number }
  /**
   * Damage of a non-weapon skill (spell) from the shared skill-calc engine; null when the skill has
   * no damage. Ignored for weapon skills.
   */
  readonly spellDamage: { readonly min: number; readonly max: number } | null
  /**
   * Optional detailed spell breakdown (base, synergy, mastery, equipment +spell damage %, aura bonus)
   * for character-sheet hover formula tooltips.
   */
  readonly spellBreakdown?: CombatSpellDamageBreakdown | null | undefined
  /**
   * Percentage (0..100) of physical weapon damage converted to magic damage
   * (e.g. #152 Berserk = 100%, #144 Concentrate / #147 Frenzy = 1% per Berserk hard point).
   */
  readonly magicConversionPct?: number | undefined
  /**
   * Skill flat physical bonus damage in display units (e.g. #6 Magic Arrow +lvl);
   * used when skillPhysical256 is 0.
   */
  readonly flatPhysMin?: number | undefined
  readonly flatPhysMax?: number | undefined
  /**
   * Skill elemental/poison/magic bonus damage added to weapon attack
   * (e.g. #14 Power Strike, #7 Fire Arrow, #11 Cold Arrow, #238 Rabies, #239 Fire Claws, #259..#280).
   */
  readonly skillElemMin?: number | undefined
  readonly skillElemMax?: number | undefined
  readonly skillElemType?: string | undefined
  /**
   * Detailed breakdown for the skill's attached elemental/bolt/explosion/poison damage
   * (base range, synergy %, mastery %, equip +% skill damage).
   */
  readonly skillElemBreakdown?: CombatSpellDamageBreakdown | null | undefined
  /**
   * True when `D2Client.dll` (`descdam = 6, 17, 22, 23`) renders the weapon hit damage and
   * the attached skill elemental/bolt/explosion/poison damage on two stacked lines (`0x6FADD3C0`).
   */
  readonly isMultiComponentSkill?: boolean | undefined
  /**
   * Line order for 2-line multi-component skills (`0x6FADD3C0`):
   * - `'elem-first'`: `descdam = 17` (#24 Charged Strike, #34 Lightning Strike) — top line is Skill Lightning, bottom line is Weapon Melee.
   * - `'weapon-first'`: `descdam = 6, 22, 23` (#15/#25 Poison/Plague Jav, #35 Lightning Fury, #16/#27/#31 Bow Arrows, #238 Rabies) — top line is Weapon Hit, bottom line is Skill Elemental/Poison.
   */
  readonly multiComponentOrder?: 'elem-first' | 'weapon-first' | undefined
  /**
   * Percentage (0..100) of physical weapon damage converted to elemental damage
   * (e.g. #20 Lightning Bolt `descdam = 21` @ `0x6FAE08C0`: 100% physical throw damage converted to lightning).
   */
  readonly physToElemConvertPct?: number | undefined
  readonly physToElemConvertType?: string | undefined
  /** `Skills.txt` `finishing` flag (0 Attack, 255/260/270/275 Assassin finishers; adds stat 325 `progressive_tohit` at `0x6FADC599`). */
  readonly finishing?: boolean | undefined
  /**
   * #111 Vengeance (`descdam = 11`, `D2Client.dll 0x6FAE4E50` / `D2Game.dll 0x6FCB8BA0`):
   * pre-mastery Fire (`calc1`), Cold (`calc2`), and Lightning (`calc3`) conversion percentages applied
   * strictly to base weapon + flat min/max damage (excluding off-weapon `%ED` and `stat 111`).
   */
  readonly vengeancePct?: { readonly fire: number; readonly cold: number; readonly light: number } | undefined
  /**
   * #270 Dragon Tail (`descdam = 16`, `D2Client.dll 0x6FAE2BF0`):
   * Fire explosion percentage (`calc1 = 50 + 10*(lvl-1)`) multiplied against total physical kick damage.
   */
  readonly dragonTailFirePct?: number | undefined
}

export interface CombatShield {
  /** Armor.txt `mindam` / `maxdam` (shield Smite base damage). */
  readonly minDam: number
  readonly maxDam: number
  /** Armor.txt `StrBonus` / `DexBonus` (100 / 0 on all 1.13c shields). */
  readonly strBonus: number
  readonly dexBonus: number
}

export interface CombatInput {
  readonly charClass: CharacterClassCode
  /** Unit level (ItemStatCost `level`), the op base of every per-level stat. */
  readonly clvl: number
  /** CharStats.txt `ToHitFactor`. */
  readonly toHitFactor: number
  /** Full strength / dexterity (STATLIST_UnitGetStatValue incl. ops); non-damagerelated stats. */
  readonly strength: number
  readonly dexterity: number
  /** Dexterity with all state contributions excluded (for `baseAttackRating`, rule 16). */
  readonly dexterityWithoutStates: number
  /** Every unit stat list except the two arm items. */
  readonly lists: readonly CombatStatList[]
  /** Body loc 4 (right arm) / 5 (left arm). */
  readonly rightArm: CombatArmItem | null
  readonly leftArm: CombatArmItem | null
  /**
   * The arm holding the inventory's primary weapon (D2InventoryStrc::dwLeftItemGUID — the first
   * weapon inserted into either arm, INVENTORY_UpdateWeaponGUIDOnInsert/OnRemoval,
   * D2Inventory.cpp:2325-2389). Required whenever an arm holds a weapon; null otherwise.
   */
  readonly primaryArm: 'right' | 'left' | null
  /** Boots (body loc 9), for kick skills. */
  readonly boots: CombatBoots | null
  /** Equipped shield (body loc 4 or 5), for #97 Smite (`descdam = 10`, D2Client.dll 0x6FAE05D0). */
  readonly shield?: CombatShield | null | undefined
  /** Active Holy Shield (state 101) flat Smite damage bonus (`Skills.txt` #117 MinDam..MaxDam bands). */
  readonly holyShieldFlatBonus?: { readonly min: number; readonly max: number } | null | undefined
  /** Weapon-mastery passive stats of the unit. */
  readonly masteries: readonly CombatMastery[]
  /** ItemStatCost.txt `damagerelated`. */
  readonly isDamageRelated: (statId: number) => boolean
  /** True when an active state of the unit has the States.txt column set. */
  readonly hasStateColorFlag: (flag: CombatStateColorFlag) => boolean
  /** Optional state check for v1.13c state-gated formulas (e.g., `state 0x4E = 78` `throwingmastery` at `D2Client.dll 0x6FADC331`). */
  readonly hasState?: ((stateId: number) => boolean) | undefined
  readonly leftSkill: CombatSkillInput
  readonly rightSkill: CombatSkillInput
}

// ─── Outputs ──────────────────────────────────────────────────────────────────────────────────────

/** Displayed damage components of one skill (integers, D2 display units). */
export interface CombatDamageComponents {
  /** 'weapon' = weapon / kick attack; 'spell' = skill-calc engine damage; 'none' = no damage. */
  readonly kind: 'weapon' | 'spell' | 'none'
  readonly physMin: number
  readonly physMax: number
  readonly fireMin: number
  readonly fireMax: number
  readonly coldMin: number
  readonly coldMax: number
  readonly lightMin: number
  readonly lightMax: number
  readonly magicMin: number
  readonly magicMax: number
  /** Poison over its duration: floor(rate · length / 256). */
  readonly poisonMin: number
  readonly poisonMax: number
}

export interface CombatSpellDamageBreakdown {
  readonly spellType: string
  readonly baseMin: number
  readonly baseMax: number
  readonly synergyBonusPct: number
  readonly withSynergyMin: number
  readonly withSynergyMax: number
  readonly masteryBonusPct: number
  readonly equipSpellDamagePct: number
  readonly auraBonusPct: number
  readonly finalMin: number
  readonly finalMax: number
}

export interface CombatVengeanceBreakdown {
  readonly baseMin: number
  readonly baseMax: number
  readonly firePct: number
  readonly coldPct: number
  readonly lightPct: number
  readonly fireMasteryPct: number
  readonly coldMasteryPct: number
  readonly lightMasteryPct: number
  readonly effFirePct: number
  readonly effColdPct: number
  readonly effLightPct: number
  readonly fireMin: number
  readonly fireMax: number
  readonly coldMin: number
  readonly coldMax: number
  readonly lightMin: number
  readonly lightMax: number
}

export interface CombatDragonTailBreakdown {
  readonly firePct: number
  readonly fireMasteryPct?: number | undefined
  readonly effFirePct?: number | undefined
  readonly fireMin: number
  readonly fireMax: number
}

export interface CombatDamageFormulaBreakdown {
  readonly kind: 'weapon' | 'kick' | 'spell' | 'none'
  readonly skillId?: number | undefined
  /** Active weapon's own displayed damage (weaponLocalDamage), or 1~2 when unarmed. */
  readonly weaponMin: number
  readonly weaponMax: number
  /** Off-weapon flat damage from charms/jewelry/armor + ITEM_NORMALDAMAGE. */
  readonly offWeaponFlatMin: number
  readonly offWeaponFlatMax: number
  /** Pre-%ED physical base damage (weaponMin + offWeaponFlatMin .. weaponMax + offWeaponFlatMax). */
  readonly physBaseMin: number
  readonly physBaseMax: number
  /** Physical %ED breakdown components. */
  readonly strEdPct: number
  readonly dexEdPct: number
  readonly masteryEdPct: number
  readonly skillEdPct: number
  /** Off-weapon equipment/charm %ED (e.g. Fortitude +300%, +ED jewels in helm/shield). */
  readonly gearEdPct: number
  /** Self / party / mercenary aura & state %ED (e.g. Might, Concentration, Fanaticism, Heart of Wolverine). */
  readonly auraEdPct: number
  /** Total %ED applied to min and max physical damage. */
  readonly totalMinEdPct: number
  readonly totalMaxEdPct: number
  /** Skill flat physical damage added before SrcDam (e.g. Bash, Smite + Holy Shield). */
  readonly skillPhysMin: number
  readonly skillPhysMax: number
  /** Skills.txt SrcDam (128 = 100%). */
  readonly srcDam: number
  /** Percentage of physical damage converted to magic damage (0..100, e.g. Berserk = 100%). */
  readonly magicConversionPct: number
  /** Post-%ED / post-SrcDam / post-conversion physical damage. */
  readonly physMin: number
  readonly physMax: number
  /** Elemental / magic / poison damage components. */
  readonly fireMin: number
  readonly fireMax: number
  readonly coldMin: number
  readonly coldMax: number
  readonly lightMin: number
  readonly lightMax: number
  readonly magicMin: number
  readonly magicMax: number
  readonly poisonMin: number
  readonly poisonMax: number
  /** Skill elemental/poison/magic bonus damage on weapon attacks (e.g. Power Strike #14). */
  readonly skillElemMin?: number | undefined
  readonly skillElemMax?: number | undefined
  readonly skillElemType?: string | undefined
  /** True when the skill displays weapon hit damage and attached skill damage separately (`descdam = 6, 17, 22, 23`). */
  readonly isMultiComponent?: boolean | undefined
  readonly multiComponentOrder?: 'elem-first' | 'weapon-first' | undefined
  readonly weaponHitMin?: number | undefined
  readonly weaponHitMax?: number | undefined
  readonly attachedSkillBreakdown?: CombatSpellDamageBreakdown | undefined
  /** Secondary weapon formula breakdown when dual-wielding two weapons (`descdam = 1, 13, 19, 20`). */
  readonly secondaryWeaponBreakdown?: CombatDamageFormulaBreakdown | undefined
  /** Optional spell damage breakdown when kind === 'spell'. */
  readonly spellBreakdown?: CombatSpellDamageBreakdown | undefined
  /** Optional #111 Vengeance tri-elemental conversion breakdown (`descdam = 11`, `0x6FAE4E50`). */
  readonly vengeanceBreakdown?: CombatVengeanceBreakdown | undefined
  /** Optional #270 Dragon Tail multiplicative fire explosion breakdown (`descdam = 16`, `0x6FAE2BF0`). */
  readonly dragonTailBreakdown?: CombatDragonTailBreakdown | undefined
  /** Total displayed damage on character sheet. */
  readonly finalMin: number
  readonly finalMax: number
}

export type DamageFormulaBreakdown = CombatDamageFormulaBreakdown

export interface CombatHandStats {
  readonly attackRating: number
  readonly baseAttackRating: number
  readonly attackRatingColor: CombatColor
  readonly damage: CombatDamageComponents
  readonly damageText: string
  readonly damageColor: CombatColor
  /** Top / bottom stacked damage strings for 2-line skills (`0x6FADD3C0`). */
  readonly damageTopText?: string | undefined
  readonly damageBottomText?: string | undefined
  readonly damageTopColor?: CombatColor | undefined
  readonly damageBottomColor?: CombatColor | undefined
  /** Secondary weapon damage / AR when dual-wielding (`0x6FAE0B40` & `0x6FADD500`). */
  readonly secondaryDamage?: CombatDamageComponents | undefined
  readonly secondaryDamageText?: string | undefined
  readonly secondaryAttackRating?: number | undefined
  readonly attackRatingTop?: number | undefined
  readonly attackRatingBottom?: number | undefined
  /** Arm whose weapon the skill uses (sub_6FC7C7B0), null = unarmed / kick. */
  readonly weaponArm: 'right' | 'left' | null
  /** Detailed 1.13c damage formula breakdown for character-sheet hover tooltip. */
  readonly formulaBreakdown: CombatDamageFormulaBreakdown
}

export interface CombatStats {
  /** Left skill (rule 22 names). */
  readonly attackRating: number
  readonly baseAttackRating: number
  readonly attackRatingColor: CombatColor
  /** Right skill. */
  readonly rightAttackRating: number
  readonly baseRightAttackRating: number
  readonly rightAttackRatingColor: CombatColor
  readonly leftSkillDmg: string
  readonly rightSkillDmg: string
  readonly leftSkillDmgColor: CombatColor
  readonly rightSkillDmgColor: CombatColor
  readonly leftSkillDmgTop?: string | undefined
  readonly leftSkillDmgBottom?: string | undefined
  readonly rightSkillDmgTop?: string | undefined
  readonly rightSkillDmgBottom?: string | undefined
  readonly leftARTop?: number | undefined
  readonly leftARBottom?: number | undefined
  readonly rightARTop?: number | undefined
  readonly rightARBottom?: number | undefined
  readonly left: CombatHandStats
  readonly right: CombatHandStats
}

// ─── Hand selection ───────────────────────────────────────────────────────────────────────────────

export type Side = 'right' | 'left'

export interface CombatBlockInput {
  readonly charClass?: CharacterClassCode | undefined
  readonly blockFactor?: number | undefined
  readonly clvl?: number | undefined
  readonly dexterity?: number | undefined
  readonly rightArm?: CombatArmItem | null | undefined
  readonly leftArm?: CombatArmItem | null | undefined
  readonly lists?: readonly CombatStatList[] | undefined
  readonly isDualClaw?: boolean | undefined
  readonly hasShield?: boolean | undefined
  readonly shieldBlock?: number | undefined
  readonly toBlock?: number | undefined
  readonly passiveWeaponBlock?: number | undefined
  /** Layered stat `348` (`passive_weaponblock`) `(layer=itemTypeId, value)` entries (`D2Client.dll 0x6FB6C430`). */
  readonly passiveWeaponBlockEntries?: readonly LayeredStatEntry113c[] | undefined
  /** Optional `ItemTypes.txt` numeric ID -> type code resolver (defaults to 1.13c {@link getItemTypeCodeById113c}). */
  readonly resolveItemTypeCode?: ((typeId: number) => string | undefined) | undefined
  readonly weaponBlockSlvl?: number | undefined
  readonly isWalking?: boolean | undefined
  readonly isRunning?: boolean | undefined
  readonly isMoving?: boolean | undefined
  /** Classic (`false`) vs Expansion (`true`, default) shield block formula (`D2Common.#10212`). */
  readonly isExpansion?: boolean | undefined
}

export interface ActiveWeaponStatGainInfo {
  readonly strBonus: number
  readonly dexBonus: number
  readonly basePhysMin: number
  readonly basePhysMax: number
  readonly isRanged: boolean
  readonly arPctBonus: number
}
