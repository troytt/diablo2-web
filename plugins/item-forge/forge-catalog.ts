/**
 * Lazy-cached Diablo II v1.13c Item Forge Catalog (`plugins/item-forge/forge-catalog.ts`).
 *
 * Strictly grounded in the embedded 1.13c Blizzard tables (`Weapons.txt`, `Armor.txt`, `Misc.txt`,
 * `UniqueItems.txt`, `SetItems.txt`, `Sets.txt`, `Runes.txt`, `MagicPrefix.txt`, `MagicSuffix.txt`,
 * `RarePrefix.txt`, `RareSuffix.txt`, `AutoMagic.txt`, `Gems.txt`, `ItemStatCost.txt`, `Skills.txt`).
 */

import { getEmbeddedDropTables } from '../../src/common/items/embedded-drop-tables.ts'
import type { DropTables } from '../../src/common/items/drop-tables.ts'
import type { ArmorBase } from '../../src/common/items/armor.ts'
import type { WeaponBase } from '../../src/common/items/weapons.ts'
import type { MiscBase } from '../../src/common/items/misc-items.ts'
import type { UniqueItem, UniqueItemProp } from '../../src/common/items/unique-items.ts'
import type { SetDefinition, SetItem, SetItemAprop, SetItemProp } from '../../src/common/items/set-items.ts'
import type { MagicAffix } from '../../src/common/items/affixes.ts'
import type { RareNameEntry } from '../../src/common/items/rare-names.ts'
import type { AutoMagicEntry } from '../../src/common/items/automagic.ts'
import { CANONICAL_RUNES_TABLE, RUNE_CODE_TO_NAME, type RunewordDefinition, type RunewordProperty } from '../../src/common/items/runeword.ts'
import { GEM_INFO, RUNE_INFO, type GemInfo, type RuneInfo } from '../../src/common/items/gems-data.ts'
import { resolveItemRequiredClass } from '../../src/common/items/item-bridge.ts'
import {
  CANONICAL_REANIMATE_MONSTERS,
  CANONICAL_SKILL_TABS,
  CANONICAL_SKILLS,
} from '../../src/common/skills/skills-data.ts'
import { CANONICAL_CHI_TBL_DICT, CANONICAL_ENG_TBL_DICT } from '../../src/common/data/canonical-tbl-strings.ts'
import { resolveBaseItemNameEn, translateItemName } from '../../src/common/i18n/tooltip-i18n.ts'
import { getDefault113cItemDataTables, type ItemDataTables } from '../../src/netproto/index.ts'

export type BaseCategory = 'weapon' | 'armor' | 'jewelry' | 'charm' | 'rune-gem' | 'consumable'
export type BaseTier = 'normal' | 'exceptional' | 'elite' | 'misc'
export type BaseTreeL1Id = 'equipment' | 'consumable' | 'socketable' | 'quest-misc'

export interface ForgeBaseTaxonomyNode {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
  readonly count: number
  readonly children?: readonly ForgeBaseTaxonomyNode[] | undefined
}

export interface ForgeBaseEntry {
  readonly code: string
  readonly kind: 'weapon' | 'armor' | 'misc'
  readonly category: BaseCategory
  readonly tier: BaseTier
  readonly treeL1: BaseTreeL1Id
  readonly treeL2: string
  readonly treeL3?: string | undefined
  readonly treePathZh: string
  readonly treePathEn: string
  readonly type: string
  readonly type2?: string | undefined
  readonly nameEn: string
  readonly nameZh: string
  readonly qlvl: number
  readonly levelreq: number
  readonly magicLvl: number
  readonly autoPrefix: number
  readonly minac: number
  readonly maxac: number
  readonly mindam: number
  readonly maxdam: number
  readonly twoHandedMindam: number
  readonly twoHandedMaxdam: number
  readonly durability: number
  readonly noDurability: boolean
  readonly maxSockets: number
  readonly compactSave: boolean
  readonly stackable: boolean
  readonly maxStack: number
  readonly isGold: boolean
  readonly isTome: boolean
  readonly isCharm: boolean
  readonly isBodyPart: boolean
  readonly etherealEligible: boolean
  readonly invWidth: number
  readonly invHeight: number
  readonly has1H: boolean
  readonly has2H: boolean
  readonly isThrowable: boolean
  readonly reqClass?: string | undefined
  readonly quest: number
  readonly spawnable: boolean
  readonly searchText: string
}

export interface ForgeUniqueEntry {
  readonly id: number
  readonly index: string
  readonly nameEn: string
  readonly nameZh: string
  readonly baseCode: string
  readonly baseNameEn: string
  readonly baseNameZh: string
  readonly category: BaseCategory
  readonly enabled: boolean
  readonly ladder: boolean
  readonly lvl: number
  readonly levelreq: number
  readonly props: readonly UniqueItemProp[]
  readonly raw: UniqueItem
  readonly searchText: string
}

export interface ForgeSetItemEntry {
  readonly id: number
  readonly index: string
  readonly setIndex: string
  readonly setNameEn: string
  readonly setNameZh: string
  readonly nameEn: string
  readonly nameZh: string
  readonly baseCode: string
  readonly baseNameEn: string
  readonly baseNameZh: string
  readonly lvl: number
  readonly levelreq: number
  readonly props: readonly SetItemProp[]
  readonly aprops: readonly SetItemAprop[]
  readonly raw: SetItem
  readonly searchText: string
}

export interface ForgeSetEntry {
  readonly index: string
  readonly nameEn: string
  readonly nameZh: string
  readonly items: readonly ForgeSetItemEntry[]
  readonly raw: SetDefinition
  readonly searchText: string
}

export interface ForgeRunewordEntry {
  readonly id: number
  readonly nameKey: string
  readonly nameEn: string
  readonly nameZh: string
  readonly runes: readonly string[]
  readonly runeLabel: string
  readonly socketCount: number
  readonly ladder: boolean
  readonly itypes: readonly string[]
  readonly etypes: readonly string[]
  readonly properties: readonly RunewordProperty[]
  readonly validBaseCodes: readonly string[]
  readonly recommendedBaseCode: string
  readonly raw: RunewordDefinition
  readonly searchText: string
}

export interface ForgeAffixEntry {
  readonly id: number
  readonly isPrefix: boolean
  readonly nameEn: string
  readonly nameZh: string
  readonly group: number
  readonly level: number
  readonly maxlevel: number
  readonly levelreq: number
  readonly rare: boolean
  readonly spawnable: boolean
  readonly classspecific?: string | undefined
  readonly raw: MagicAffix
  readonly summary: string
  readonly searchText: string
}

export interface ForgeRareNameEntry {
  readonly index: number
  readonly nameEn: string
  readonly nameZh: string
  readonly raw: RareNameEntry
}

export type ForgePropCategory = 'core' | 'offense' | 'defense' | 'skills' | 'utility'

export type ForgePropParamKind =
  | 'none'
  | 'skill'
  | 'aura'
  | 'skilltab'
  | 'class'
  | 'proc'
  | 'charged'
  | 'range'
  | 'cold'
  | 'poison'
  | 'elem'
  | 'reanimate'
  | 'bytime'
  | 'number'

export interface ForgePropertySpec {
  readonly code: string
  readonly category: ForgePropCategory
  readonly labelZh: string
  readonly labelEn: string
  readonly paramKind: ForgePropParamKind
  readonly minVal: number
  readonly maxVal: number
  readonly defaultVal: number
  readonly defaultMin?: number | undefined
  readonly defaultMax?: number | undefined
  readonly defaultParam?: number | undefined
  readonly statId?: number | undefined
  readonly isPerLevel?: boolean | undefined
  readonly isBoolean?: boolean | undefined
  readonly searchText: string
}

export interface ForgeCraftedRecipe {
  readonly id: string
  readonly family: 'blood' | 'caster' | 'hitpower' | 'safety'
  readonly labelZh: string
  readonly labelEn: string
  readonly targetType: string
  readonly defaultBaseCode: string
  readonly fixedProps: readonly {
    readonly code: string
    readonly par?: string | number | undefined
    readonly min: number
    readonly max: number
  }[]
}

export interface ForgeJewelPreset {
  readonly id: string
  readonly labelKey:
    | 'jewelPresetEdIas'
    | 'jewelPresetResIas'
    | 'jewelPresetReqRes'
    | 'jewelPresetMaxDmg'
    | 'jewelPresetColdFacet'
    | 'jewelPresetLtngFacet'
    | 'jewelPresetFireFacet'
    | 'jewelPresetPoisFacet'
  readonly quality: 4 | 6
  readonly props: readonly {
    readonly code: string
    readonly param?: number | undefined
    readonly value: number
    readonly min?: number | undefined
    readonly max?: number | undefined
  }[]
}

export interface ForgeSkillOption {
  readonly id: number
  readonly nameEn: string
  readonly nameZh: string
  readonly classCode: string
  readonly isAura: boolean
}

export interface ForgeSkillTabOption {
  readonly par: number
  readonly nameEn: string
  readonly nameZh: string
}

export interface ForgeCatalog {
  readonly dropTables: DropTables
  readonly netTables: ItemDataTables
  readonly bases: readonly ForgeBaseEntry[]
  readonly basesByCode: ReadonlyMap<string, ForgeBaseEntry>
  readonly baseTaxonomy: readonly ForgeBaseTaxonomyNode[]
  readonly uniques: readonly ForgeUniqueEntry[]
  readonly uniquesById: ReadonlyMap<number, ForgeUniqueEntry>
  readonly sets: readonly ForgeSetEntry[]
  readonly setItems: readonly ForgeSetItemEntry[]
  readonly setItemsById: ReadonlyMap<number, ForgeSetItemEntry>
  readonly runewords: readonly ForgeRunewordEntry[]
  readonly runewordsById: ReadonlyMap<number, ForgeRunewordEntry>
  readonly prefixes: readonly ForgeAffixEntry[]
  readonly prefixesById: ReadonlyMap<number, ForgeAffixEntry>
  readonly suffixes: readonly ForgeAffixEntry[]
  readonly suffixesById: ReadonlyMap<number, ForgeAffixEntry>
  readonly rarePrefixes: readonly ForgeRareNameEntry[]
  readonly rareSuffixes: readonly ForgeRareNameEntry[]
  readonly autoMagics: readonly AutoMagicEntry[]
  readonly propertySpecs: readonly ForgePropertySpec[]
  readonly propertyByCode: ReadonlyMap<string, ForgePropertySpec>
  readonly craftedRecipes: readonly ForgeCraftedRecipe[]
  readonly socketRunes: readonly RuneInfo[]
  readonly socketGems: readonly GemInfo[]
  readonly jewelPresets: readonly ForgeJewelPreset[]
  readonly skills: readonly ForgeSkillOption[]
  readonly auraSkills: readonly ForgeSkillOption[]
  readonly skillTabs: readonly ForgeSkillTabOption[]
  readonly reanimateMonsters: readonly { readonly id: number; readonly nameEn: string; readonly nameZh: string }[]
}

const RUNEWORD_DISPLAY_OVERRIDES_EN: Readonly<Record<string, string>> = {
  Runeword4: 'Beast',
  Runeword14: 'Chains of Honor',
  Runeword26: 'Doom',
  Runeword37: 'Exile',
  Runeword47: 'Grief',
  Runeword99: 'Voice of Reason',
}

/** Iconic 1.13c endgame base preferences for popular Runewords (fallback picks highest-qlvl valid base). */
const PREFERRED_RUNEWORD_BASES: Readonly<Record<number, readonly string[]>> = {
  33: ['xtp', 'uap', 'utp', 'uui'], // Enigma -> Mage Plate / Archon Plate / Dusk Shroud
  47: ['7cr', '7wa', 'crs'], // Grief -> Phase Blade / Berserker Axe
  130: ['uit', 'crs', 'pab'], // Spirit -> Monarch / Crystal Sword / Sacred Targe
  58: ['7s8', '7pa', '7vo'], // Infinity -> Thresher / Giant Thresher / Colossus Voulge
  59: ['7s8', '7pa', '7vo'], // Insight -> Thresher / Giant Thresher / Colossus Voulge
  51: ['fla', '9fl', '7fl'], // Heart of the Oak -> Flail
  13: ['crs', 'fla', '7cr'], // Call to Arms -> Crystal Sword / Flail
  41: ['uap', 'utp', 'uui', '7wa'], // Fortitude -> Archon Plate / Dusk Shroud
  14: ['uap', 'utp', 'uui'], // Chains of Honor -> Archon Plate
  11: ['7wa', '7gd', '7p7'], // Breath of the Dying -> Berserker Axe / Colossus Blade / War Pike
  38: ['amb', '6cb', '6hb'], // Faith -> Grand Matron Bow / Shadow Bow / Hydra Bow
  37: ['paf', 'pab', 'pac'], // Exile -> Vortex Shield / Sacred Targe / Sacred Rondache
  4: ['7wa', '9wa', '2ax'], // Beast -> Berserker Axe
  26: ['7wa', '7s8'], // Doom -> Berserker Axe / Thresher
  29: ['uh9', 'uap', 'uit'], // Dream -> Bone Visage / Monarch
  100: ['uap', 'uit', 'utp'], // Phoenix -> Monarch / Archon Plate
  70: ['7cr', '7wa'], // Last Wish -> Phase Blade / Berserker Axe
  16: ['7tw', '7ar', '7lw'], // Chaos -> Suwayyah / Runic Talons
  133: ['xtp', 'ltp', 'qui'], // Stealth -> Mage Plate / Light Plate / Quilted Armor
  75: ['cap', 'hlm', 'ci0', 'uhm'], // Lore -> Cap / Helm / Circlet
  72: ['sst', 'lst', 'gst'], // Leaf -> Short Staff
  162: ['bwn', 'gwn', '9wn'], // White -> Bone Wand
}

const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set([
  98, 99, 100, 102, 103, 104, 105, 108, 109, 110, 113, 114, 115, 118, 119, 120, 122, 123, 124, 125,
])

const SKILL_TAB_ZH: Readonly<Record<number, string>> = {
  0: '弓和十字弓技能 (限亚马逊)',
  1: '被动和魔法技能 (限亚马逊)',
  2: '标枪和长矛技能 (限亚马逊)',
  3: '火焰系技能 (限法师)',
  4: '闪电系技能 (限法师)',
  5: '冰冷系技能 (限法师)',
  6: '诅咒系技能 (限死灵法师)',
  7: '毒素和白骨技能 (限死灵法师)',
  8: '召唤系技能 (限死灵法师)',
  9: '战斗技能 (限圣骑士)',
  10: '攻击灵气 (限圣骑士)',
  11: '防御灵气 (限圣骑士)',
  12: '战斗技能 (限野蛮人)',
  13: '战斗专家 (限野蛮人)',
  14: '呐喊技能 (限野蛮人)',
  15: '召唤技能 (限德鲁伊)',
  16: '变形技能 (限德鲁伊)',
  17: '元素技能 (限德鲁伊)',
  18: '陷阱技能 (限刺客)',
  19: '影子训练 (限刺客)',
  20: '武学艺术 (限刺客)',
}

const REANIMATE_MONSTER_ZH: Readonly<Record<number, string>> = {
  0: '骷髅',
  1: '复生者',
  2: '白骨战士',
  3: '燃烧的死者',
  4: '恐怖怪',
  5: '僵尸',
}

/** Canonical 1.13c Horadric Cube Crafted Item fixed property templates (Cubemain.txt). */
export const CRAFTED_RECIPES: readonly ForgeCraftedRecipe[] = [
  {
    id: 'caster-amulet',
    family: 'caster',
    labelZh: '施法者项链 (5-10% FCR / 4-10% 回蓝 / 10-20 法力)',
    labelEn: 'Caster Amulet (5-10% FCR / 4-10% Regen Mana / 10-20 Mana)',
    targetType: 'amul',
    defaultBaseCode: 'amu',
    fixedProps: [
      { code: 'cast2', min: 5, max: 10 },
      { code: 'regen-mana', min: 4, max: 10 },
      { code: 'mana', min: 10, max: 20 },
    ],
  },
  {
    id: 'caster-belt',
    family: 'caster',
    labelZh: '施法者腰带 (5-10% FCR / 4-10% 回蓝 / 10-20 法力)',
    labelEn: 'Caster Belt (5-10% FCR / 4-10% Regen Mana / 10-20 Mana)',
    targetType: 'belt',
    defaultBaseCode: 'uvc',
    fixedProps: [
      { code: 'cast2', min: 5, max: 10 },
      { code: 'regen-mana', min: 4, max: 10 },
      { code: 'mana', min: 10, max: 20 },
    ],
  },
  {
    id: 'caster-ring',
    family: 'caster',
    labelZh: '施法者戒指 (+1-5 精力 / 4-10% 回蓝 / 10-20 法力)',
    labelEn: 'Caster Ring (+1-5 Energy / 4-10% Regen Mana / 10-20 Mana)',
    targetType: 'ring',
    defaultBaseCode: 'rin',
    fixedProps: [
      { code: 'enr', min: 1, max: 5 },
      { code: 'regen-mana', min: 4, max: 10 },
      { code: 'mana', min: 10, max: 20 },
    ],
  },
  {
    id: 'caster-boots',
    family: 'caster',
    labelZh: '施法者靴子 (+2-5% 法力上限 / 4-10% 回蓝 / 10-20 法力)',
    labelEn: 'Caster Boots (+2-5% Max Mana / 4-10% Regen Mana / 10-20 Mana)',
    targetType: 'boot',
    defaultBaseCode: 'uvb',
    fixedProps: [
      { code: 'mana%', min: 2, max: 5 },
      { code: 'regen-mana', min: 4, max: 10 },
      { code: 'mana', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-gloves',
    family: 'blood',
    labelZh: '鲜血手套 (5-10% 压碎性打击 / 1-3% 吸血 / 10-20 生命)',
    labelEn: 'Blood Gloves (5-10% Crushing Blow / 1-3% Life Leech / 10-20 Life)',
    targetType: 'glov',
    defaultBaseCode: 'uvg',
    fixedProps: [
      { code: 'crush', min: 5, max: 10 },
      { code: 'lifesteal', min: 1, max: 3 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-ring',
    family: 'blood',
    labelZh: '鲜血戒指 (+1-5 力量 / 1-3% 吸血 / 10-20 生命)',
    labelEn: 'Blood Ring (+1-5 Strength / 1-3% Life Leech / 10-20 Life)',
    targetType: 'ring',
    defaultBaseCode: 'rin',
    fixedProps: [
      { code: 'str', min: 1, max: 5 },
      { code: 'lifesteal', min: 1, max: 3 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-amulet',
    family: 'blood',
    labelZh: '鲜血项链 (5-10% 高跑 / 1-4% 吸血 / 10-20 生命)',
    labelEn: 'Blood Amulet (5-10% FRW / 1-4% Life Leech / 10-20 Life)',
    targetType: 'amul',
    defaultBaseCode: 'amu',
    fixedProps: [
      { code: 'move2', min: 5, max: 10 },
      { code: 'lifesteal', min: 1, max: 4 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-belt',
    family: 'blood',
    labelZh: '鲜血腰带 (5-10% 撕裂伤口 / 1-3% 吸血 / 10-20 生命)',
    labelEn: 'Blood Belt (5-10% Open Wounds / 1-3% Life Leech / 10-20 Life)',
    targetType: 'belt',
    defaultBaseCode: 'umc',
    fixedProps: [
      { code: 'openwounds', min: 5, max: 10 },
      { code: 'lifesteal', min: 1, max: 3 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-helm',
    family: 'blood',
    labelZh: '鲜血头盔 (5-10% 致命打击 / 1-3% 吸血 / 10-20 生命)',
    labelEn: 'Blood Helm (5-10% Deadly Strike / 1-3% Life Leech / 10-20 Life)',
    targetType: 'helm',
    defaultBaseCode: 'uhm',
    fixedProps: [
      { code: 'deadly', min: 5, max: 10 },
      { code: 'lifesteal', min: 1, max: 3 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'blood-weapon',
    family: 'blood',
    labelZh: '鲜血斧 (35-60% 增强伤害 / 1-4% 吸血 / 10-20 生命)',
    labelEn: 'Blood Axe (35-60% ED / 1-4% Life Leech / 10-20 Life)',
    targetType: 'axe',
    defaultBaseCode: '7wa',
    fixedProps: [
      { code: 'dmg%', min: 35, max: 60 },
      { code: 'lifesteal', min: 1, max: 4 },
      { code: 'hp', min: 10, max: 20 },
    ],
  },
  {
    id: 'hitpower-gloves',
    family: 'hitpower',
    labelZh: '重击手套 (击退 / 受击施放冰霜新星 / 反伤 3-7)',
    labelEn: 'Hit Power Gloves (Knockback / CtC Frost Nova / Attacker Takes 3-7)',
    targetType: 'glov',
    defaultBaseCode: 'umg',
    fixedProps: [
      { code: 'knock', min: 1, max: 1 },
      { code: 'gethit-skill', par: 44, min: 5, max: 4 },
      { code: 'thorns', min: 3, max: 7 },
    ],
  },
  {
    id: 'safety-amulet',
    family: 'safety',
    labelZh: '安全项链 (+1-10% 格挡 / 魔法伤害减少 1-2 / 物理伤害减少 1-4)',
    labelEn: 'Safety Amulet (+1-10% Block / MDR 1-2 / DR 1-4)',
    targetType: 'amul',
    defaultBaseCode: 'amu',
    fixedProps: [
      { code: 'block', min: 1, max: 10 },
      { code: 'red-mag', min: 1, max: 2 },
      { code: 'red-dmg', min: 1, max: 4 },
    ],
  },
]

export const JEWEL_PRESETS: readonly ForgeJewelPreset[] = [
  {
    id: 'ed-ias',
    labelKey: 'jewelPresetEdIas',
    quality: 4,
    props: [
      { code: 'dmg%', value: 40, min: 40, max: 40 },
      { code: 'swing2', value: 15, min: 15, max: 15 },
    ],
  },
  {
    id: 'res-ias',
    labelKey: 'jewelPresetResIas',
    quality: 4,
    props: [
      { code: 'res-all', value: 15, min: 15, max: 15 },
      { code: 'swing2', value: 15, min: 15, max: 15 },
    ],
  },
  {
    id: 'req-res',
    labelKey: 'jewelPresetReqRes',
    quality: 4,
    props: [
      { code: 'ease', value: -15, min: -15, max: -15 },
      { code: 'res-all', value: 15, min: 15, max: 15 },
    ],
  },
  {
    id: 'max-dmg',
    labelKey: 'jewelPresetMaxDmg',
    quality: 4,
    props: [{ code: 'dmg-max', value: 30, min: 30, max: 30 }],
  },
  {
    id: 'cold-facet',
    labelKey: 'jewelPresetColdFacet',
    quality: 6,
    props: [
      { code: 'extra-cold', value: 5, min: 5, max: 5 },
      { code: 'pierce-cold', value: 5, min: 5, max: 5 },
      { code: 'dmg-cold', param: 50, value: 24, min: 24, max: 38 },
    ],
  },
  {
    id: 'ltng-facet',
    labelKey: 'jewelPresetLtngFacet',
    quality: 6,
    props: [
      { code: 'extra-ltng', value: 5, min: 5, max: 5 },
      { code: 'pierce-ltng', value: 5, min: 5, max: 5 },
      { code: 'dmg-ltng', value: 1, min: 1, max: 74 },
    ],
  },
  {
    id: 'fire-facet',
    labelKey: 'jewelPresetFireFacet',
    quality: 6,
    props: [
      { code: 'extra-fire', value: 5, min: 5, max: 5 },
      { code: 'pierce-fire', value: 5, min: 5, max: 5 },
      { code: 'dmg-fire', value: 17, min: 17, max: 45 },
    ],
  },
  {
    id: 'pois-facet',
    labelKey: 'jewelPresetPoisFacet',
    quality: 6,
    props: [
      { code: 'extra-pois', value: 5, min: 5, max: 5 },
      { code: 'pierce-pois', value: 5, min: 5, max: 5 },
      { code: 'dmg-pois', param: 50, value: 190, min: 190, max: 190 },
    ],
  },
]

interface RawPropDef {
  readonly code: string
  readonly cat: ForgePropCategory
  readonly zh: string
  readonly en: string
  readonly statId?: number
  readonly paramKind?: ForgePropParamKind
  readonly defaultVal?: number
  readonly defaultMin?: number
  readonly defaultMax?: number
  readonly defaultParam?: number
  readonly isPerLevel?: boolean
  readonly isBoolean?: boolean
}

const RAW_PROPERTY_SPECS: readonly RawPropDef[] = [
  // Core Attributes & Life/Mana
  { code: 'str', cat: 'core', zh: '+力量', en: '+Strength', statId: 0, defaultVal: 20 },
  { code: 'dex', cat: 'core', zh: '+敏捷', en: '+Dexterity', statId: 2, defaultVal: 20 },
  { code: 'vit', cat: 'core', zh: '+体力', en: '+Vitality', statId: 3, defaultVal: 20 },
  { code: 'enr', cat: 'core', zh: '+精力', en: '+Energy', statId: 1, defaultVal: 20 },
  { code: 'all-stats', cat: 'core', zh: '+所有属性', en: '+All Attributes', statId: 0, defaultVal: 20 },
  { code: 'hp', cat: 'core', zh: '+生命', en: '+Life', statId: 7, defaultVal: 40 },
  { code: 'hp%', cat: 'core', zh: '+最大生命 %', en: '+Max Life %', statId: 76, defaultVal: 10 },
  { code: 'mana', cat: 'core', zh: '+法力', en: '+Mana', statId: 9, defaultVal: 40 },
  { code: 'mana%', cat: 'core', zh: '+最大法力 %', en: '+Max Mana %', statId: 77, defaultVal: 15 },
  { code: 'stam', cat: 'core', zh: '+精力上限', en: '+Max Stamina', statId: 11, defaultVal: 30 },
  { code: 'regen', cat: 'core', zh: '生命回复 +', en: 'Replenish Life', statId: 74, defaultVal: 10 },
  { code: 'regen-mana', cat: 'core', zh: '法力回复速度 %', en: 'Regenerate Mana %', statId: 27, defaultVal: 25 },
  { code: 'hp/lvl', cat: 'core', zh: '每级 +生命 (1/8)', en: '+Life / Level (eighths)', statId: 216, defaultVal: 12, isPerLevel: true },
  { code: 'mana/lvl', cat: 'core', zh: '每级 +法力 (1/8)', en: '+Mana / Level (eighths)', statId: 217, defaultVal: 12, isPerLevel: true },
  { code: 'str/lvl', cat: 'core', zh: '每级 +力量 (1/8)', en: '+Strength / Level (eighths)', statId: 220, defaultVal: 6, isPerLevel: true },
  { code: 'dex/lvl', cat: 'core', zh: '每级 +敏捷 (1/8)', en: '+Dexterity / Level (eighths)', statId: 221, defaultVal: 4, isPerLevel: true },
  { code: 'vit/lvl', cat: 'core', zh: '每级 +体力 (1/8)', en: '+Vitality / Level (eighths)', statId: 223, defaultVal: 4, isPerLevel: true },
  { code: 'enr/lvl', cat: 'core', zh: '每级 +精力 (1/8)', en: '+Energy / Level (eighths)', statId: 222, defaultVal: 4, isPerLevel: true },

  // Offense & Damage
  { code: 'dmg%', cat: 'offense', zh: '+增强伤害 %', en: '+Enhanced Damage %', statId: 17, defaultVal: 300 },
  { code: 'dmg-min', cat: 'offense', zh: '+最小伤害', en: '+Minimum Damage', statId: 21, defaultVal: 15 },
  { code: 'dmg-max', cat: 'offense', zh: '+最大伤害', en: '+Maximum Damage', statId: 22, defaultVal: 30 },
  { code: 'dmg', cat: 'offense', zh: '伤害 + (悔恨固定伤)', en: 'Damage + (Flat Grief-style)', statId: 111, defaultVal: 400 },
  { code: 'dmg-norm', cat: 'offense', zh: '增加物理伤害 (范围)', en: 'Adds Physical Damage (Min-Max)', statId: 21, paramKind: 'range', defaultMin: 10, defaultMax: 25 },
  { code: 'att', cat: 'offense', zh: '+准确率', en: '+Attack Rating', statId: 19, defaultVal: 150 },
  { code: 'att%', cat: 'offense', zh: '+准确率 %', en: '+Bonus to Attack Rating %', statId: 119, defaultVal: 20 },
  { code: 'swing2', cat: 'offense', zh: '+攻击速度 % (IAS)', en: '+Increased Attack Speed %', statId: 93, defaultVal: 40 },
  { code: 'crush', cat: 'offense', zh: '+压碎性打击 % (CB)', en: '+Crushing Blow %', statId: 136, defaultVal: 25 },
  { code: 'deadly', cat: 'offense', zh: '+致命打击 % (DS)', en: '+Deadly Strike %', statId: 141, defaultVal: 25 },
  { code: 'openwounds', cat: 'offense', zh: '+撕裂伤口 % (OW)', en: '+Open Wounds %', statId: 135, defaultVal: 25 },
  { code: 'lifesteal', cat: 'offense', zh: '+生命偷取 %', en: '+Life Stolen Per Hit %', statId: 60, defaultVal: 8 },
  { code: 'manasteal', cat: 'offense', zh: '+法力偷取 %', en: '+Mana Stolen Per Hit %', statId: 62, defaultVal: 7 },
  { code: 'ignore-ac', cat: 'offense', zh: '无视目标防御 (ITD)', en: 'Ignore Target Defense', statId: 115, defaultVal: 1, isBoolean: true },
  { code: 'reduce-ac', cat: 'offense', zh: '-目标防御 %', en: '-Target Defense %', statId: 116, defaultVal: 25 },
  { code: 'dmg-ac', cat: 'offense', zh: '每击减少怪物防御', en: 'Monster Defense Per Hit', statId: 120, defaultVal: -100 },
  { code: 'noheal', cat: 'offense', zh: '防止怪物自疗 (PMH)', en: 'Prevent Monster Heal', statId: 117, defaultVal: 1, isBoolean: true },
  { code: 'dmg-demon', cat: 'offense', zh: '+对恶魔伤害 %', en: '+Damage to Demons %', statId: 121, defaultVal: 200 },
  { code: 'dmg-undead', cat: 'offense', zh: '+对不死生物伤害 %', en: '+Damage to Undead %', statId: 122, defaultVal: 200 },
  { code: 'att-demon', cat: 'offense', zh: '+对恶魔准确率', en: '+Attack Rating vs Demons', statId: 123, defaultVal: 150 },
  { code: 'att-undead', cat: 'offense', zh: '+对不死准确率', en: '+Attack Rating vs Undead', statId: 124, defaultVal: 150 },
  { code: 'dmg-fire', cat: 'offense', zh: '增加火焰伤害', en: 'Adds Fire Damage', statId: 48, paramKind: 'range', defaultMin: 50, defaultMax: 150 },
  { code: 'dmg-ltng', cat: 'offense', zh: '增加闪电伤害', en: 'Adds Lightning Damage', statId: 50, paramKind: 'range', defaultMin: 1, defaultMax: 250 },
  { code: 'dmg-cold', cat: 'offense', zh: '增加冰冷伤害', en: 'Adds Cold Damage', statId: 54, paramKind: 'cold', defaultMin: 30, defaultMax: 90, defaultParam: 75 },
  { code: 'dmg-pois', cat: 'offense', zh: '增加毒素伤害', en: 'Adds Poison Damage', statId: 57, paramKind: 'poison', defaultMin: 100, defaultMax: 100, defaultParam: 100 },
  { code: 'dmg-mag', cat: 'offense', zh: '增加魔法伤害', en: 'Adds Magic Damage', statId: 52, paramKind: 'range', defaultMin: 50, defaultMax: 150 },
  { code: 'dmg-elem', cat: 'offense', zh: '增加三元素伤害', en: 'Adds Elemental Damage', statId: 48, paramKind: 'elem', defaultMin: 50, defaultMax: 150, defaultParam: 50 },
  { code: 'extra-fire', cat: 'offense', zh: '+火焰技能伤害 %', en: '+Fire Skill Damage %', statId: 329, defaultVal: 15 },
  { code: 'extra-ltng', cat: 'offense', zh: '+闪电技能伤害 %', en: '+Lightning Skill Damage %', statId: 330, defaultVal: 15 },
  { code: 'extra-cold', cat: 'offense', zh: '+冰冷技能伤害 %', en: '+Cold Skill Damage %', statId: 331, defaultVal: 15 },
  { code: 'extra-pois', cat: 'offense', zh: '+毒素技能伤害 %', en: '+Poison Skill Damage %', statId: 332, defaultVal: 25 },
  { code: 'pierce-fire', cat: 'offense', zh: '-敌人火焰抗性 %', en: '-Enemy Fire Resistance %', statId: 333, defaultVal: 20 },
  { code: 'pierce-ltng', cat: 'offense', zh: '-敌人闪电抗性 %', en: '-Enemy Lightning Resistance %', statId: 334, defaultVal: 20 },
  { code: 'pierce-cold', cat: 'offense', zh: '-敌人冰冷抗性 %', en: '-Enemy Cold Resistance %', statId: 335, defaultVal: 20 },
  { code: 'pierce-pois', cat: 'offense', zh: '-敌人毒素抗性 %', en: '-Enemy Poison Resistance %', statId: 336, defaultVal: 20 },
  { code: 'pierce', cat: 'offense', zh: '穿刺攻击 %', en: 'Piercing Attack %', statId: 156, defaultVal: 33 },
  { code: 'knock', cat: 'offense', zh: '击退', en: 'Knockback', statId: 81, defaultVal: 1, isBoolean: true },
  { code: 'slow', cat: 'offense', zh: '使目标减速 %', en: 'Slows Target %', statId: 150, defaultVal: 25 },
  { code: 'freeze', cat: 'offense', zh: '冻结目标 +', en: 'Freezes Target', statId: 134, defaultVal: 3 },
  { code: 'stupidity', cat: 'offense', zh: '击中使目标致盲', en: 'Hit Blinds Target', statId: 113, defaultVal: 3 },
  { code: 'howl', cat: 'offense', zh: '击中使怪物逃跑 %', en: 'Hit Causes Monster to Flee %', statId: 112, defaultVal: 25 },
  { code: 'dmg/lvl', cat: 'offense', zh: '每级 +最大伤害 (1/8)', en: '+Max Damage / Level (eighths)', statId: 218, defaultVal: 4, isPerLevel: true },
  { code: 'att/lvl', cat: 'offense', zh: '每级 +准确率 (1/2)', en: '+Attack Rating / Level (halves)', statId: 224, defaultVal: 16, isPerLevel: true },
  { code: 'att%/lvl', cat: 'offense', zh: '每级 +准确率 % (1/2)', en: '+AR % / Level (halves)', statId: 225, defaultVal: 2, isPerLevel: true },
  { code: 'deadly/lvl', cat: 'offense', zh: '每级 +致命打击 % (1/8)', en: '+Deadly Strike / Level (eighths)', statId: 250, defaultVal: 4, isPerLevel: true },
  { code: 'crush/lvl', cat: 'offense', zh: '每级 +压碎性打击 % (1/8)', en: '+Crushing Blow / Level (eighths)', statId: 247, defaultVal: 4, isPerLevel: true },

  // Defense & Resists
  { code: 'ac', cat: 'defense', zh: '+防御', en: '+Defense', statId: 31, defaultVal: 200 },
  { code: 'ac%', cat: 'defense', zh: '+增强防御 %', en: '+Enhanced Defense %', statId: 16, defaultVal: 200 },
  { code: 'ac-miss', cat: 'defense', zh: '+对远程防御', en: '+Defense vs Missile', statId: 32, defaultVal: 250 },
  { code: 'ac-hth', cat: 'defense', zh: '+对近战防御', en: '+Defense vs Melee', statId: 33, defaultVal: 100 },
  { code: 'res-all', cat: 'defense', zh: '+所有抗性 %', en: '+All Resistances %', statId: 39, defaultVal: 30 },
  { code: 'res-fire', cat: 'defense', zh: '+火焰抗性 %', en: '+Fire Resist %', statId: 39, defaultVal: 40 },
  { code: 'res-ltng', cat: 'defense', zh: '+闪电抗性 %', en: '+Lightning Resist %', statId: 41, defaultVal: 40 },
  { code: 'res-cold', cat: 'defense', zh: '+冰冷抗性 %', en: '+Cold Resist %', statId: 43, defaultVal: 40 },
  { code: 'res-pois', cat: 'defense', zh: '+毒素抗性 %', en: '+Poison Resist %', statId: 45, defaultVal: 40 },
  { code: 'res-mag', cat: 'defense', zh: '+魔法抗性 %', en: '+Magic Resist %', statId: 37, defaultVal: 10 },
  { code: 'res-all-max', cat: 'defense', zh: '+所有抗性上限 %', en: '+Max All Resistances %', statId: 40, defaultVal: 5 },
  { code: 'res-fire-max', cat: 'defense', zh: '+火焰抗性上限 %', en: '+Max Fire Resist %', statId: 40, defaultVal: 5 },
  { code: 'res-ltng-max', cat: 'defense', zh: '+闪电抗性上限 %', en: '+Max Lightning Resist %', statId: 42, defaultVal: 5 },
  { code: 'res-cold-max', cat: 'defense', zh: '+冰冷抗性上限 %', en: '+Max Cold Resist %', statId: 44, defaultVal: 5 },
  { code: 'res-pois-max', cat: 'defense', zh: '+毒素抗性上限 %', en: '+Max Poison Resist %', statId: 46, defaultVal: 5 },
  { code: 'abs-fire%', cat: 'defense', zh: '火焰吸收 %', en: 'Fire Absorb %', statId: 142, defaultVal: 15 },
  { code: 'abs-fire', cat: 'defense', zh: '火焰吸收 +', en: '+Fire Absorb', statId: 143, defaultVal: 15 },
  { code: 'abs-ltng%', cat: 'defense', zh: '闪电吸收 %', en: 'Lightning Absorb %', statId: 144, defaultVal: 15 },
  { code: 'abs-ltng', cat: 'defense', zh: '闪电吸收 +', en: '+Lightning Absorb', statId: 145, defaultVal: 20 },
  { code: 'abs-cold%', cat: 'defense', zh: '冰冷吸收 %', en: 'Cold Absorb %', statId: 148, defaultVal: 20 },
  { code: 'abs-cold', cat: 'defense', zh: '冰冷吸收 +', en: '+Cold Absorb', statId: 149, defaultVal: 15 },
  { code: 'abs-mag', cat: 'defense', zh: '魔法吸收 +', en: '+Magic Absorb', statId: 147, defaultVal: 10 },
  { code: 'red-dmg', cat: 'defense', zh: '物理伤害减少 +', en: 'Damage Reduced By', statId: 34, defaultVal: 15 },
  { code: 'red-dmg%', cat: 'defense', zh: '物理伤害减少 % (DR)', en: 'Damage Reduced By %', statId: 36, defaultVal: 15 },
  { code: 'red-mag', cat: 'defense', zh: '魔法伤害减少 +', en: 'Magic Damage Reduced By', statId: 35, defaultVal: 15 },
  { code: 'block', cat: 'defense', zh: '+格挡几率 %', en: '+Chance of Blocking %', statId: 20, defaultVal: 20 },
  { code: 'block2', cat: 'defense', zh: '+快速格挡 % (FBR)', en: '+Faster Block Rate %', statId: 102, defaultVal: 30 },
  { code: 'balance2', cat: 'defense', zh: '+快速打击恢复 % (FHR)', en: '+Faster Hit Recovery %', statId: 99, defaultVal: 30 },
  { code: 'nofreeze', cat: 'defense', zh: '无法冰冻 (CBF)', en: 'Cannot Be Frozen', statId: 153, defaultVal: 1, isBoolean: true },
  { code: 'half-freeze', cat: 'defense', zh: '冰冻时间减半', en: 'Half Freeze Duration', statId: 118, defaultVal: 1, isBoolean: true },
  { code: 'res-pois-len', cat: 'defense', zh: '中毒持续时间减少 %', en: 'Poison Length Reduced %', statId: 110, defaultVal: 50 },
  { code: 'dmg-to-mana', cat: 'defense', zh: '受损生命转为法力 %', en: 'Damage Taken Goes to Mana %', statId: 114, defaultVal: 15 },
  { code: 'ac/lvl', cat: 'defense', zh: '每级 +防御 (1/8)', en: '+Defense / Level (eighths)', statId: 214, defaultVal: 16, isPerLevel: true },
  { code: 'thorns', cat: 'defense', zh: '攻击者受到伤害', en: 'Attacker Takes Damage of', statId: 78, defaultVal: 15 },

  // Skills, Auras & Procs
  { code: 'allskills', cat: 'skills', zh: '+所有技能', en: '+All Skills', statId: 127, defaultVal: 2 },
  { code: 'ama', cat: 'skills', zh: '+亚马逊技能', en: '+Amazon Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'sor', cat: 'skills', zh: '+法师技能', en: '+Sorceress Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'nec', cat: 'skills', zh: '+死灵法师技能', en: '+Necromancer Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'pal', cat: 'skills', zh: '+圣骑士技能', en: '+Paladin Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'bar', cat: 'skills', zh: '+野蛮人技能', en: '+Barbarian Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'dru', cat: 'skills', zh: '+德鲁伊技能', en: '+Druid Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'ass', cat: 'skills', zh: '+刺客技能', en: '+Assassin Skill Levels', statId: 83, defaultVal: 2 },
  { code: 'fireskill', cat: 'skills', zh: '+火焰技能', en: '+Fire Skills', statId: 126, defaultVal: 3, defaultParam: 1 },
  { code: 'skilltab', cat: 'skills', zh: '+单系技能树', en: '+Skill Tab Levels', statId: 188, paramKind: 'skilltab', defaultVal: 2, defaultParam: 4 },
  { code: 'skill', cat: 'skills', zh: '+职业单技能', en: '+Single Class Skill', statId: 107, paramKind: 'skill', defaultVal: 3, defaultParam: 59 },
  { code: 'oskill', cat: 'skills', zh: '+跨职业技能 (如传送/BO)', en: '+Oskill (Any Class, e.g. Teleport/BO)', statId: 97, paramKind: 'skill', defaultVal: 1, defaultParam: 54 },
  { code: 'aura', cat: 'skills', zh: '装备时赋予灵气', en: 'Aura When Equipped', statId: 151, paramKind: 'aura', defaultVal: 12, defaultParam: 123 },
  { code: 'hit-skill', cat: 'skills', zh: '击中时施放技能', en: 'Chance to Cast on Striking', statId: 198, paramKind: 'proc', defaultMin: 15, defaultMax: 10, defaultParam: 42 },
  { code: 'att-skill', cat: 'skills', zh: '攻击时施放技能', en: 'Chance to Cast on Attack', statId: 195, paramKind: 'proc', defaultMin: 15, defaultMax: 10, defaultParam: 55 },
  { code: 'gethit-skill', cat: 'skills', zh: '受击时施放技能', en: 'Chance to Cast When Struck', statId: 201, paramKind: 'proc', defaultMin: 15, defaultMax: 10, defaultParam: 44 },
  { code: 'kill-skill', cat: 'skills', zh: '击杀时施放技能', en: 'Chance to Cast on Kill', statId: 196, paramKind: 'proc', defaultMin: 50, defaultMax: 20, defaultParam: 92 },
  { code: 'death-skill', cat: 'skills', zh: '死亡时施放技能', en: 'Chance to Cast on Death', statId: 197, paramKind: 'proc', defaultMin: 100, defaultMax: 48, defaultParam: 56 },
  { code: 'levelup-skill', cat: 'skills', zh: '升级时施放技能', en: 'Chance to Cast on Level-Up', statId: 199, paramKind: 'proc', defaultMin: 100, defaultMax: 36, defaultParam: 46 },
  { code: 'charged', cat: 'skills', zh: '充能技能 (聚气)', en: 'Charged Skill', statId: 204, paramKind: 'charged', defaultMin: 25, defaultMax: 2, defaultParam: 54 },
  { code: 'reanimate', cat: 'skills', zh: '复活怪物 %', en: 'Reanimate As %', statId: 155, paramKind: 'reanimate', defaultVal: 10, defaultParam: 1 },

  // Speed, MF, GF & Utility
  { code: 'cast2', cat: 'utility', zh: '+快速施法 % (FCR)', en: '+Faster Cast Rate %', statId: 105, defaultVal: 20 },
  { code: 'move2', cat: 'utility', zh: '+高速跑步/行走 % (FRW)', en: '+Faster Run/Walk %', statId: 96, defaultVal: 30 },
  { code: 'mag%', cat: 'utility', zh: '+更佳机会取得魔法装备 % (MF)', en: '+Better Chance of Magic Items % (MF)', statId: 80, defaultVal: 50 },
  { code: 'mag%/lvl', cat: 'utility', zh: '每级 +MF % (1/8)', en: '+MF % / Level (eighths)', statId: 240, defaultVal: 8, isPerLevel: true },
  { code: 'gold%', cat: 'utility', zh: '+额外金币获得 % (GF)', en: '+Extra Gold from Monsters % (GF)', statId: 79, defaultVal: 100 },
  { code: 'gold%/lvl', cat: 'utility', zh: '每级 +额外金币 % (1/8)', en: '+Gold Find % / Level (eighths)', statId: 239, defaultVal: 16, isPerLevel: true },
  { code: 'ease', cat: 'utility', zh: '装备需求 % (负数降低)', en: 'Requirements % (negative reduces)', statId: 91, defaultVal: -15 },
  { code: 'light', cat: 'utility', zh: '+照亮范围', en: '+Light Radius', statId: 89, defaultVal: 2 },
  { code: 'heal-kill', cat: 'utility', zh: '每杀敌获得生命', en: '+Life After Each Kill', statId: 86, defaultVal: 10 },
  { code: 'mana-kill', cat: 'utility', zh: '每杀敌获得法力', en: '+Mana After Each Kill', statId: 138, defaultVal: 5 },
  { code: 'demon-heal', cat: 'utility', zh: '每杀恶魔获得生命', en: '+Life After Each Demon Kill', statId: 139, defaultVal: 10 },
  { code: 'rip', cat: 'utility', zh: '被杀死的怪物恢复平静', en: 'Slain Monsters Rest in Peace', statId: 108, defaultVal: 1, isBoolean: true },
  { code: 'addxp', cat: 'utility', zh: '+经验值获取 %', en: '+Experience Gained %', statId: 85, defaultVal: 10 },
  { code: 'cheap', cat: 'utility', zh: '降低所有商人价格 %', en: 'Reduces All Vendor Prices %', statId: 87, defaultVal: 15 },
  { code: 'indestruct', cat: 'utility', zh: '无法破坏', en: 'Indestructible', statId: 152, defaultVal: 1, isBoolean: true },
  { code: 'rep-dur', cat: 'utility', zh: '自动修复耐久 (速度值, 如 25)', en: 'Repairs Durability (rate, e.g. 25)', statId: 252, defaultVal: 25 },
  { code: 'rep-quant', cat: 'utility', zh: '自动回复数量 (速度值, 如 30)', en: 'Replenishes Quantity (rate, e.g. 30)', statId: 253, defaultVal: 30 },
  { code: 'stack', cat: 'utility', zh: '+增加堆叠上限', en: '+Increased Stack Size', statId: 254, defaultVal: 60 },
  { code: 'dur%', cat: 'utility', zh: '+耐久上限 %', en: '+Increase Maximum Durability %', statId: 75, defaultVal: 15 },
  { code: 'levelreq', cat: 'utility', zh: '+需求等级偏移', en: '+Required Level Delta', statId: 92, defaultVal: 0 },
]

let cachedCatalog: ForgeCatalog | null = null

function resolveZhName(keyOrEn: string, fallbackCode?: string): string {
  const k = keyOrEn.trim()
  if (CANONICAL_CHI_TBL_DICT[k]) return CANONICAL_CHI_TBL_DICT[k]!.trim()
  const tr = translateItemName(k, fallbackCode)
  if (tr && tr !== k) return tr
  if (fallbackCode && CANONICAL_CHI_TBL_DICT[fallbackCode]) {
    return CANONICAL_CHI_TBL_DICT[fallbackCode]!.trim()
  }
  return k
}

interface TaxonomyNodeDef {
  readonly id: string
  readonly labelZh: string
  readonly labelEn: string
  readonly children?: readonly TaxonomyNodeDef[] | undefined
}

const BASE_TAXONOMY_SCHEMA: readonly TaxonomyNodeDef[] = [
  {
    id: 'equipment',
    labelZh: '装备',
    labelEn: 'Equipment',
    children: [
      {
        id: 'weapon',
        labelZh: '武器',
        labelEn: 'Weapons',
        children: [
          { id: 'axe-1h', labelZh: '单手斧', labelEn: '1H Axes' },
          { id: 'axe-2h', labelZh: '双手斧', labelEn: '2H Axes' },
          { id: 'swor-1h', labelZh: '单手剑', labelEn: '1H Swords' },
          { id: 'swor-2h', labelZh: '双手剑', labelEn: '2H Swords' },
          { id: 'hamm-1h', labelZh: '单手锤', labelEn: '1H Hammers' },
          { id: 'hamm-2h', labelZh: '双手锤', labelEn: '2H Hammers' },
          { id: 'mace', labelZh: '钉头锤 / 连枷', labelEn: 'Maces & Flails' },
          { id: 'club', labelZh: '木棒', labelEn: 'Clubs' },
          { id: 'scep', labelZh: '权杖', labelEn: 'Scepters' },
          { id: 'pole', labelZh: '长柄武器', labelEn: 'Polearms' },
          { id: 'spea', labelZh: '长矛', labelEn: 'Spears' },
          { id: 'knif', labelZh: '匕首', labelEn: 'Daggers' },
          { id: 'staf', labelZh: '双手法杖', labelEn: 'Staves' },
          { id: 'wand', labelZh: '单手魔杖', labelEn: 'Wands' },
          { id: 'bow', labelZh: '弓', labelEn: 'Bows' },
          { id: 'xbow', labelZh: '十字弓', labelEn: 'Crossbows' },
          { id: 'jave', labelZh: '标枪', labelEn: 'Javelins' },
          { id: 'taxe', labelZh: '飞斧', labelEn: 'Throwing Axes' },
          { id: 'tkni', labelZh: '飞刀', labelEn: 'Throwing Knives' },
          { id: 'abow', labelZh: '亚马逊弓', labelEn: 'Amazon Bows' },
          { id: 'ajav', labelZh: '亚马逊标枪', labelEn: 'Amazon Javelins' },
          { id: 'aspe', labelZh: '亚马逊长矛', labelEn: 'Amazon Spears' },
          { id: 'orb', labelZh: '法师法珠', labelEn: 'Sorceress Orbs' },
          { id: 'claw', labelZh: '刺客爪 / 拳刃', labelEn: 'Assassin Claws' },
        ],
      },
      {
        id: 'armor',
        labelZh: '防具',
        labelEn: 'Armor',
        children: [
          { id: 'tors', labelZh: '盔甲', labelEn: 'Body Armor' },
          { id: 'helm', labelZh: '头盔', labelEn: 'Helms' },
          { id: 'circ', labelZh: '头环 / 权冠', labelEn: 'Circlets' },
          { id: 'shie', labelZh: '盾牌', labelEn: 'Shields' },
          { id: 'glov', labelZh: '手套', labelEn: 'Gloves' },
          { id: 'boot', labelZh: '靴子', labelEn: 'Boots' },
          { id: 'belt', labelZh: '腰带', labelEn: 'Belts' },
          { id: 'ashd', labelZh: '圣骑士盾', labelEn: 'Paladin Shields' },
          { id: 'phlm', labelZh: '野蛮人头盔', labelEn: 'Barbarian Helms' },
          { id: 'pelt', labelZh: '德鲁伊头盔', labelEn: 'Druid Pelts' },
          { id: 'head', labelZh: '死灵法师盾', labelEn: 'Necromancer Heads' },
        ],
      },
      { id: 'jewelry', labelZh: '饰品', labelEn: 'Jewelry' },
      { id: 'charm', labelZh: '护身符与珠宝', labelEn: 'Charms & Jewels' },
    ],
  },
  {
    id: 'consumable',
    labelZh: '消耗品',
    labelEn: 'Consumables',
    children: [
      { id: 'rpot', labelZh: '回复药剂', labelEn: 'Rejuvenation Potions' },
      { id: 'hpot', labelZh: '治疗药剂', labelEn: 'Healing Potions' },
      { id: 'mpot', labelZh: '法力药剂', labelEn: 'Mana Potions' },
      { id: 'util-pot', labelZh: '状态 / 辅助药剂', labelEn: 'Utility Potions' },
      { id: 'tpot', labelZh: '投掷药剂', labelEn: 'Throwing Potions' },
      { id: 'scro-book', labelZh: '卷轴与魔法书', labelEn: 'Scrolls & Tomes' },
      { id: 'ammo-key', labelZh: '箭矢 / 弩弹 / 钥匙', labelEn: 'Ammo & Keys' },
    ],
  },
  {
    id: 'socketable',
    labelZh: '符文与宝石',
    labelEn: 'Runes & Gems',
    children: [
      {
        id: 'rune',
        labelZh: '符文 (#01–#33)',
        labelEn: 'Runes (#01–#33)',
        children: [
          { id: 'rune-low', labelZh: '低级符文 (#01–#11)', labelEn: 'Low Runes (#01–#11)' },
          { id: 'rune-mid', labelZh: '中级符文 (#12–#22)', labelEn: 'Mid Runes (#12–#22)' },
          { id: 'rune-high', labelZh: '高级符文 (#23–#33)', labelEn: 'High Runes (#23–#33)' },
        ],
      },
      {
        id: 'gem',
        labelZh: '宝石与骷髅',
        labelEn: 'Gems & Skulls',
        children: [
          { id: 'gema', labelZh: '紫宝石', labelEn: 'Amethyst' },
          { id: 'gemd', labelZh: '钻石', labelEn: 'Diamond' },
          { id: 'geme', labelZh: '绿宝石', labelEn: 'Emerald' },
          { id: 'gemr', labelZh: '红宝石', labelEn: 'Ruby' },
          { id: 'gems', labelZh: '蓝宝石', labelEn: 'Sapphire' },
          { id: 'gemt', labelZh: '黄宝石', labelEn: 'Topaz' },
          { id: 'gemz', labelZh: '骷髅', labelEn: 'Skull' },
        ],
      },
    ],
  },
  {
    id: 'quest-misc',
    labelZh: '任务与杂项',
    labelEn: 'Quest & Misc',
    children: [
      { id: 'ques', labelZh: '任务物品与精华', labelEn: 'Quest & Essences' },
      { id: 'misc-other', labelZh: '金币 / 器官 / 其他', labelEn: 'Gold & Misc' },
    ],
  },
]

const TAXONOMY_LABEL_BY_PATH = (() => {
  const map = new Map<string, { readonly zh: string; readonly en: string }>()
  for (const l1 of BASE_TAXONOMY_SCHEMA) {
    map.set(l1.id, { zh: l1.labelZh, en: l1.labelEn })
    for (const l2 of l1.children ?? []) {
      map.set(`${l1.id}/${l2.id}`, { zh: l2.labelZh, en: l2.labelEn })
      for (const l3 of l2.children ?? []) {
        map.set(`${l1.id}/${l2.id}/${l3.id}`, { zh: l3.labelZh, en: l3.labelEn })
      }
    }
  }
  return map
})()

function resolveBaseTaxonomy(
  code: string,
  kind: 'weapon' | 'armor' | 'misc',
  type: string,
  has2H: boolean,
): {
  readonly treeL1: BaseTreeL1Id
  readonly treeL2: string
  readonly treeL3?: string | undefined
  readonly treePathZh: string
  readonly treePathEn: string
} {
  const t = type.trim().toLowerCase()
  const c = code.trim().toLowerCase()
  let treeL1: BaseTreeL1Id
  let treeL2: string
  let treeL3: string | undefined

  if (kind === 'weapon') {
    if (t === 'tpot') {
      treeL1 = 'consumable'
      treeL2 = 'tpot'
    } else {
      treeL1 = 'equipment'
      treeL2 = 'weapon'
      if (t === 'axe') treeL3 = has2H ? 'axe-2h' : 'axe-1h'
      else if (t === 'swor') treeL3 = has2H ? 'swor-2h' : 'swor-1h'
      else if (t === 'hamm') treeL3 = has2H ? 'hamm-2h' : 'hamm-1h'
      else if (t === 'h2h' || t === 'h2h2') treeL3 = 'claw'
      else treeL3 = t
    }
  } else if (kind === 'armor') {
    treeL1 = 'equipment'
    treeL2 = 'armor'
    treeL3 = t
  } else {
    if (t === 'ring' || t === 'amul') {
      treeL1 = 'equipment'
      treeL2 = 'jewelry'
    } else if (t === 'scha' || t === 'mcha' || t === 'lcha' || t === 'jewl') {
      treeL1 = 'equipment'
      treeL2 = 'charm'
    } else if (t === 'rune') {
      treeL1 = 'socketable'
      treeL2 = 'rune'
      const rNum = Number(c.replace(/^r/, ''))
      treeL3 = rNum >= 23 ? 'rune-high' : rNum >= 12 ? 'rune-mid' : 'rune-low'
    } else if (
      t === 'gema' ||
      t === 'gemd' ||
      t === 'geme' ||
      t === 'gemr' ||
      t === 'gems' ||
      t === 'gemt' ||
      t === 'gemz'
    ) {
      treeL1 = 'socketable'
      treeL2 = 'gem'
      treeL3 = t
    } else if (t === 'rpot') {
      treeL1 = 'consumable'
      treeL2 = 'rpot'
    } else if (t === 'hpot') {
      treeL1 = 'consumable'
      treeL2 = 'hpot'
    } else if (t === 'mpot') {
      treeL1 = 'consumable'
      treeL2 = 'mpot'
    } else if (t === 'apot' || t === 'wpot' || t === 'spot' || t === 'elix' || t === 'herb') {
      treeL1 = 'consumable'
      treeL2 = 'util-pot'
    } else if (t === 'scro' || t === 'book') {
      treeL1 = 'consumable'
      treeL2 = 'scro-book'
    } else if (t === 'bowq' || t === 'xboq' || t === 'key') {
      treeL1 = 'consumable'
      treeL2 = 'ammo-key'
    } else if (t === 'ques') {
      treeL1 = 'quest-misc'
      treeL2 = 'ques'
    } else {
      treeL1 = 'quest-misc'
      treeL2 = 'misc-other'
    }
  }

  const l1Lbl = TAXONOMY_LABEL_BY_PATH.get(treeL1) ?? { zh: treeL1, en: treeL1 }
  const l2Lbl = TAXONOMY_LABEL_BY_PATH.get(`${treeL1}/${treeL2}`) ?? { zh: treeL2, en: treeL2 }
  const l3Lbl = treeL3
    ? TAXONOMY_LABEL_BY_PATH.get(`${treeL1}/${treeL2}/${treeL3}`) ?? { zh: treeL3, en: treeL3 }
    : undefined

  const zhParts = l3Lbl ? [l1Lbl.zh, l2Lbl.zh, l3Lbl.zh] : [l1Lbl.zh, l2Lbl.zh]
  const enParts = l3Lbl ? [l1Lbl.en, l2Lbl.en, l3Lbl.en] : [l1Lbl.en, l2Lbl.en]

  return {
    treeL1,
    treeL2,
    ...(treeL3 ? { treeL3 } : {}),
    treePathZh: zhParts.join(' › '),
    treePathEn: enParts.join(' › '),
  }
}

function buildBaseTaxonomyTree(bases: readonly ForgeBaseEntry[]): readonly ForgeBaseTaxonomyNode[] {
  const l1Counts = new Map<string, number>()
  const l2Counts = new Map<string, number>()
  const l3Counts = new Map<string, number>()
  for (const b of bases) {
    l1Counts.set(b.treeL1, (l1Counts.get(b.treeL1) ?? 0) + 1)
    const l2Key = `${b.treeL1}/${b.treeL2}`
    l2Counts.set(l2Key, (l2Counts.get(l2Key) ?? 0) + 1)
    if (b.treeL3) {
      const l3Key = `${l2Key}/${b.treeL3}`
      l3Counts.set(l3Key, (l3Counts.get(l3Key) ?? 0) + 1)
    }
  }
  const out: ForgeBaseTaxonomyNode[] = []
  for (const l1 of BASE_TAXONOMY_SCHEMA) {
    const c1 = l1Counts.get(l1.id) ?? 0
    if (c1 === 0) continue
    const l2Nodes: ForgeBaseTaxonomyNode[] = []
    for (const l2 of l1.children ?? []) {
      const l2Key = `${l1.id}/${l2.id}`
      const c2 = l2Counts.get(l2Key) ?? 0
      if (c2 === 0) continue
      const l3Nodes: ForgeBaseTaxonomyNode[] = []
      for (const l3 of l2.children ?? []) {
        const l3Key = `${l2Key}/${l3.id}`
        const c3 = l3Counts.get(l3Key) ?? 0
        if (c3 === 0) continue
        l3Nodes.push({
          id: l3.id,
          labelZh: l3.labelZh,
          labelEn: l3.labelEn,
          count: c3,
        })
      }
      l2Nodes.push({
        id: l2.id,
        labelZh: l2.labelZh,
        labelEn: l2.labelEn,
        count: c2,
        ...(l3Nodes.length > 0 ? { children: l3Nodes } : {}),
      })
    }
    out.push({
      id: l1.id,
      labelZh: l1.labelZh,
      labelEn: l1.labelEn,
      count: c1,
      ...(l2Nodes.length > 0 ? { children: l2Nodes } : {}),
    })
  }
  return out
}

function classifyBaseCategory(
  kind: 'weapon' | 'armor' | 'misc',
  type: string,
  dt: DropTables,
): BaseCategory {
  if (kind === 'weapon') return 'weapon'
  if (kind === 'armor') return 'armor'
  const t = type.trim().toLowerCase()
  if (t === 'ring' || t === 'amul') return 'jewelry'
  if (dt.isA(t, 'char') || t === 'jewl' || t === 'scha' || t === 'mcha' || t === 'lcha') {
    return 'charm'
  }
  if (t === 'rune' || dt.isA(t, 'gem')) return 'rune-gem'
  return 'consumable'
}

function resolveBaseTier(
  code: string,
  normcode: string | undefined,
  ubercode: string | undefined,
  ultracode: string | undefined,
): BaseTier {
  const c = code.trim().toLowerCase()
  if (ultracode && ultracode.trim().toLowerCase() === c && normcode?.trim().toLowerCase() !== c) {
    return 'elite'
  }
  if (ubercode && ubercode.trim().toLowerCase() === c && normcode?.trim().toLowerCase() !== c) {
    return 'exceptional'
  }
  if (normcode && normcode.trim().toLowerCase() === c) {
    return 'normal'
  }
  return 'misc'
}

function summarizeAffixMods(affix: MagicAffix): string {
  return affix.mods
    .filter((m) => m.code && !m.code.startsWith('*'))
    .map((m) => {
      const range = m.min === m.max ? `${m.min}` : `${m.min}..${m.max}`
      return m.param ? `${m.code}(${m.param}) ${range}` : `${m.code} ${range}`
    })
    .join(', ')
}

function computeStatRange(
  statId: number | undefined,
  netTables: ItemDataTables,
): { readonly minVal: number; readonly maxVal: number } {
  if (statId === undefined) return { minVal: -999, maxVal: 999 }
  const meta = netTables.itemStatCost.get(statId)
  if (!meta || meta.saveBits <= 0) return { minVal: 0, maxVal: 999 }
  const maxRaw = meta.saveBits >= 31 ? 0x7fffffff : (1 << meta.saveBits) - 1
  return {
    minVal: -meta.saveAdd,
    maxVal: maxRaw - meta.saveAdd,
  }
}

export function getForgeCatalog(): ForgeCatalog {
  if (cachedCatalog !== null) return cachedCatalog

  const dt = getEmbeddedDropTables()
  const netTables = getDefault113cItemDataTables()

  const bases: ForgeBaseEntry[] = []
  const basesByCode = new Map<string, ForgeBaseEntry>()

  const registerBase = (
    raw: WeaponBase | ArmorBase | MiscBase,
    kind: 'weapon' | 'armor' | 'misc',
  ): void => {
    const code = raw.code.trim()
    if (!code || basesByCode.has(code)) return
    const netMeta = netTables.getItemBaseMeta?.(code)
    const nameEn = resolveBaseItemNameEn(raw.name || code, code)
    const nameZh = resolveZhName(nameEn, code)
    const type = (raw.type || '').trim()
    const type2 = raw.type2?.trim() || undefined
    const category = classifyBaseCategory(kind, type, dt)
    const tier =
      kind === 'misc'
        ? 'misc'
        : resolveBaseTier(
            code,
            (raw as WeaponBase | ArmorBase).normcode,
            (raw as WeaponBase | ArmorBase).ubercode,
            (raw as WeaponBase | ArmorBase).ultracode,
          )
    const compactSave = Boolean(netMeta?.compactSave || (kind === 'misc' && (raw as MiscBase).isGold))
    const noDurability = Boolean(
      netMeta?.nodurability ||
        kind === 'misc' ||
        (raw as { nodurability?: boolean }).nodurability ||
        Number((raw as WeaponBase | ArmorBase).durability ?? 0) === 0,
    )
    const durability = kind === 'misc' ? 0 : Math.max(0, Number((raw as WeaponBase | ArmorBase).durability ?? 0))
    const maxSockets =
      kind === 'misc'
        ? 0
        : Math.max(0, Math.min(6, Number((raw as WeaponBase | ArmorBase).gemsockets ?? 0)))
    const minac = kind === 'armor' ? Number((raw as ArmorBase).minac ?? 0) : 0
    const maxac = kind === 'armor' ? Number((raw as ArmorBase).maxac ?? 0) : 0
    const mindam = kind === 'weapon' ? Number((raw as WeaponBase).mindam ?? 0) : 0
    const maxdam = kind === 'weapon' ? Number((raw as WeaponBase).maxdam ?? 0) : 0
    const twoHandedMindam = kind === 'weapon' ? Number((raw as WeaponBase).twoHandedMindam ?? 0) : 0
    const twoHandedMaxdam = kind === 'weapon' ? Number((raw as WeaponBase).twoHandedMaxdam ?? 0) : 0
    const isThrowable = Boolean(
      kind === 'weapon' &&
        (Number((raw as WeaponBase).minMisDam ?? 0) > 0 ||
          Number((raw as WeaponBase).maxMisDam ?? 0) > 0 ||
          (type && dt.isA(type, 'thro'))),
    )
    const has1H = kind === 'weapon' ? mindam !== 0 || twoHandedMindam === 0 : true
    const has2H = kind === 'weapon' ? twoHandedMindam !== 0 || mindam === 0 : true
    const stackable = Boolean(
      netMeta?.stackable ||
        (raw as WeaponBase | MiscBase).stackable,
    )
    const maxStack = Math.max(
      1,
      Number((raw as WeaponBase | MiscBase).maxstack ?? raw.maxStack ?? 1),
    )
    const isGold = code.toLowerCase() === 'gld'
    const isTome = code === 'tbk' || code === 'ibk'
    const isCharm = code === 'cm1' || code === 'cm2' || code === 'cm3'
    const isBodyPart = Boolean(netMeta?.isBodyPart)
    const etherealEligible =
      !compactSave &&
      !noDurability &&
      kind !== 'misc' &&
      durability > 0 &&
      !dt.isA(type, 'bow') &&
      !dt.isA(type, 'xbow')
    const reqClass = resolveItemRequiredClass(raw, undefined, dt)
    const taxonomy = resolveBaseTaxonomy(code, kind, type, has2H)
    const entry: ForgeBaseEntry = {
      code,
      kind,
      category,
      tier,
      treeL1: taxonomy.treeL1,
      treeL2: taxonomy.treeL2,
      ...(taxonomy.treeL3 ? { treeL3: taxonomy.treeL3 } : {}),
      treePathZh: taxonomy.treePathZh,
      treePathEn: taxonomy.treePathEn,
      type,
      ...(type2 ? { type2 } : {}),
      nameEn,
      nameZh,
      qlvl: Math.max(1, Number(raw.level ?? 1)),
      levelreq: Math.max(0, Number((raw as WeaponBase | ArmorBase | MiscBase).levelreq ?? 0)),
      magicLvl: Math.max(0, Number(raw.magicLvl ?? 0)),
      autoPrefix: Math.max(0, Number(raw.autoPrefix ?? 0)),
      minac,
      maxac,
      mindam,
      maxdam,
      twoHandedMindam,
      twoHandedMaxdam,
      durability,
      noDurability,
      maxSockets,
      compactSave,
      stackable,
      maxStack,
      isGold,
      isTome,
      isCharm,
      isBodyPart,
      etherealEligible,
      invWidth: Math.max(1, Number(raw.invWidth ?? 1)),
      invHeight: Math.max(1, Number(raw.invHeight ?? 1)),
      has1H,
      has2H,
      isThrowable,
      ...(reqClass ? { reqClass } : {}),
      quest: Number(raw.quest ?? 0),
      spawnable: Boolean(raw.spawnable),
      searchText: `${nameEn} ${nameZh} ${code} ${type} ${type2 ?? ''} ${taxonomy.treePathZh} ${taxonomy.treePathEn}`.toLowerCase(),
    }
    bases.push(entry)
    basesByCode.set(code, entry)
  }

  for (const w of dt.weapons.all) registerBase(w, 'weapon')
  for (const a of dt.armor.all) registerBase(a, 'armor')
  for (const m of dt.misc.all) registerBase(m, 'misc')
  const baseTaxonomy = buildBaseTaxonomyTree(bases)

  // Uniques (401 total, 385 enabled + 16 disabled)
  const uniques: ForgeUniqueEntry[] = []
  const uniquesById = new Map<number, ForgeUniqueEntry>()
  for (const u of dt.uniques.all) {
    const baseCode = (u.code || '').trim()
    const base = basesByCode.get(baseCode)
    const nameEn = (CANONICAL_ENG_TBL_DICT[u.index] ?? u.index).trim()
    const nameZh = resolveZhName(u.index)
    const baseNameEn = base?.nameEn ?? baseCode
    const baseNameZh = base?.nameZh ?? baseCode
    const activeProps = u.props.filter((p) => p.code && !p.code.trim().startsWith('*'))
    const entry: ForgeUniqueEntry = {
      id: u.id,
      index: u.index,
      nameEn,
      nameZh,
      baseCode,
      baseNameEn,
      baseNameZh,
      category: base?.category ?? 'weapon',
      enabled: u.enabled,
      ladder: u.ladder,
      lvl: u.lvl,
      levelreq: u.levelreq,
      props: activeProps,
      raw: u,
      searchText: `${nameEn} ${nameZh} ${u.index} ${baseNameEn} ${baseNameZh} ${baseCode}`.toLowerCase(),
    }
    uniques.push(entry)
    uniquesById.set(u.id, entry)
  }

  // Sets (32) & Set Items (127)
  const setItems: ForgeSetItemEntry[] = []
  const setItemsById = new Map<number, ForgeSetItemEntry>()
  const setItemsBySetKey = new Map<string, ForgeSetItemEntry[]>()
  for (const si of dt.sets.items.entries) {
    const baseCode = (si.item || '').trim()
    const base = basesByCode.get(baseCode)
    const nameEn = (CANONICAL_ENG_TBL_DICT[si.index] ?? si.index).trim()
    const nameZh = resolveZhName(si.index)
    const setDef = dt.sets.sets.get(si.set)
    const setNameKey = setDef?.name || si.set
    const setNameEn = (CANONICAL_ENG_TBL_DICT[setNameKey] ?? setNameKey).trim()
    const setNameZh = resolveZhName(setNameKey)
    const entry: ForgeSetItemEntry = {
      id: si.id,
      index: si.index,
      setIndex: si.set,
      setNameEn,
      setNameZh,
      nameEn,
      nameZh,
      baseCode,
      baseNameEn: base?.nameEn ?? baseCode,
      baseNameZh: base?.nameZh ?? baseCode,
      lvl: si.lvl,
      levelreq: si.levelreq,
      props: si.props.filter((p) => p.code && !p.code.trim().startsWith('*')),
      aprops: si.aprops.filter((p) => p.code && !p.code.trim().startsWith('*')),
      raw: si,
      searchText: `${nameEn} ${nameZh} ${setNameEn} ${setNameZh} ${base?.nameEn ?? ''} ${base?.nameZh ?? ''} ${baseCode}`.toLowerCase(),
    }
    setItems.push(entry)
    setItemsById.set(si.id, entry)
    const sk = si.set.trim().toLowerCase()
    const arr = setItemsBySetKey.get(sk) ?? []
    arr.push(entry)
    setItemsBySetKey.set(sk, arr)
  }

  const sets: ForgeSetEntry[] = dt.sets.sets.entries.map((sd) => {
    const nameKey = sd.name || sd.index
    const nameEn = (CANONICAL_ENG_TBL_DICT[nameKey] ?? nameKey).trim()
    const nameZh = resolveZhName(nameKey)
    const items = setItemsBySetKey.get(sd.index.trim().toLowerCase()) ?? []
    return {
      index: sd.index,
      nameEn,
      nameZh,
      items,
      raw: sd,
      searchText: `${nameEn} ${nameZh} ${sd.index} ${items.map((i) => `${i.nameEn} ${i.nameZh}`).join(' ')}`.toLowerCase(),
    }
  })

  // Complete Runewords (78)
  const runewords: ForgeRunewordEntry[] = []
  const runewordsById = new Map<number, ForgeRunewordEntry>()
  for (const rw of CANONICAL_RUNES_TABLE.complete) {
    const nameEn =
      RUNEWORD_DISPLAY_OVERRIDES_EN[rw.name] ??
      (CANONICAL_ENG_TBL_DICT[rw.name] ?? rw.runeName).trim()
    const nameZh = (CANONICAL_CHI_TBL_DICT[rw.name] ?? resolveZhName(nameEn)).trim()
    const runeLabel = rw.runes.map((r) => RUNE_CODE_TO_NAME[r.toLowerCase()] ?? r).join(' + ')
    const socketCount = rw.runes.length

    const validBases: ForgeBaseEntry[] = []
    for (const b of bases) {
      if (b.compactSave || b.kind === 'misc' || b.quest > 0 || !b.spawnable) continue
      if (b.maxSockets < socketCount) continue
      const matchI = rw.itypes.some((it) => dt.isA(b.type, it) || (b.type2 ? dt.isA(b.type2, it) : false))
      if (!matchI) continue
      const matchE = rw.etypes.some((et) => dt.isA(b.type, et) || (b.type2 ? dt.isA(b.type2, et) : false))
      if (matchE) continue
      validBases.push(b)
    }

    // Order valid bases: preferred overrides first, then elite -> exceptional -> normal, then qlvl desc
    const preferred = PREFERRED_RUNEWORD_BASES[rw.id] ?? []
    const tierRank: Record<BaseTier, number> = { elite: 0, exceptional: 1, normal: 2, misc: 3 }
    validBases.sort((a, b) => {
      const pa = preferred.indexOf(a.code)
      const pb = preferred.indexOf(b.code)
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1
        if (pb === -1) return -1
        return pa - pb
      }
      if (tierRank[a.tier] !== tierRank[b.tier]) return tierRank[a.tier] - tierRank[b.tier]
      if (b.qlvl !== a.qlvl) return b.qlvl - a.qlvl
      return a.code.localeCompare(b.code)
    })

    const validBaseCodes = validBases.map((b) => b.code)
    const recommendedBaseCode = validBaseCodes[0] ?? ''
    const entry: ForgeRunewordEntry = {
      id: rw.id,
      nameKey: rw.name,
      nameEn,
      nameZh,
      runes: rw.runes,
      runeLabel,
      socketCount,
      ladder: rw.ladder,
      itypes: rw.itypes,
      etypes: rw.etypes,
      properties: rw.properties.filter((p) => p.code && !p.code.trim().startsWith('*')),
      validBaseCodes,
      recommendedBaseCode,
      raw: rw,
      searchText: `${nameEn} ${nameZh} ${rw.runeName} ${runeLabel} ${rw.runes.join(' ')} ${socketCount}os`.toLowerCase(),
    }
    runewords.push(entry)
    runewordsById.set(rw.id, entry)
  }

  // Magic Prefixes & Suffixes
  const mapAffixes = (list: readonly MagicAffix[], isPrefix: boolean): ForgeAffixEntry[] => {
    const out: ForgeAffixEntry[] = []
    for (let i = 0; i < list.length; i++) {
      const aff = list[i]!
      const id = typeof aff.id === 'number' && aff.id > 0 ? aff.id : i + 1
      const nameZh = (CANONICAL_CHI_TBL_DICT[aff.name] ?? aff.name).trim()
      const summary = summarizeAffixMods(aff)
      out.push({
        id,
        isPrefix,
        nameEn: aff.name,
        nameZh,
        group: aff.group,
        level: aff.level,
        maxlevel: aff.maxlevel,
        levelreq: aff.levelreq,
        rare: aff.rare,
        spawnable: aff.spawnable,
        ...(aff.classspecific ? { classspecific: aff.classspecific } : {}),
        raw: aff,
        summary,
        searchText: `${aff.name} ${nameZh} ${summary} grp:${aff.group}`.toLowerCase(),
      })
    }
    return out
  }

  const prefixes = mapAffixes(dt.magicAffixes.prefixes.all, true)
  const suffixes = mapAffixes(dt.magicAffixes.suffixes.all, false)
  const prefixesById = new Map(prefixes.map((a) => [a.id, a]))
  const suffixesById = new Map(suffixes.map((a) => [a.id, a]))

  const rarePrefixes: ForgeRareNameEntry[] = dt.rareNames.prefixes.entries.map((r) => ({
    index: r.index,
    nameEn: (CANONICAL_ENG_TBL_DICT[r.name] ?? r.name).trim(),
    nameZh: (CANONICAL_CHI_TBL_DICT[r.name] ?? r.name).trim(),
    raw: r,
  }))
  const rareSuffixes: ForgeRareNameEntry[] = dt.rareNames.suffixes.entries.map((r) => ({
    index: r.index,
    nameEn: (CANONICAL_ENG_TBL_DICT[r.name] ?? r.name).trim(),
    nameZh: (CANONICAL_CHI_TBL_DICT[r.name] ?? r.name).trim(),
    raw: r,
  }))

  // Property Catalog with authoritative 1.13c bitstream limits
  const propertySpecs: ForgePropertySpec[] = RAW_PROPERTY_SPECS.map((d) => {
    const range = computeStatRange(d.statId, netTables)
    return {
      code: d.code,
      category: d.cat,
      labelZh: d.zh,
      labelEn: d.en,
      paramKind: d.paramKind ?? 'none',
      minVal: d.isBoolean ? 1 : range.minVal,
      maxVal: d.isBoolean ? 1 : range.maxVal,
      defaultVal: d.defaultVal ?? d.defaultMin ?? 1,
      ...(d.defaultMin !== undefined ? { defaultMin: d.defaultMin } : {}),
      ...(d.defaultMax !== undefined ? { defaultMax: d.defaultMax } : {}),
      ...(d.defaultParam !== undefined ? { defaultParam: d.defaultParam } : {}),
      ...(d.statId !== undefined ? { statId: d.statId } : {}),
      ...(d.isPerLevel ? { isPerLevel: true } : {}),
      ...(d.isBoolean ? { isBoolean: true } : {}),
      searchText: `${d.code} ${d.zh} ${d.en}`.toLowerCase(),
    }
  })
  const propertyByCode = new Map(propertySpecs.map((p) => [p.code.toLowerCase(), p]))

  // Skills & Skill Tabs
  const skills: ForgeSkillOption[] = CANONICAL_SKILLS.filter(([id]) => id >= 6 && id <= 280).map(
    ([id, rawName, displayName, classCode]) => {
      const zh =
        CANONICAL_CHI_TBL_DICT[displayName] ??
        CANONICAL_CHI_TBL_DICT[rawName] ??
        CANONICAL_CHI_TBL_DICT[`skillname${id}`] ??
        displayName
      return {
        id,
        nameEn: displayName,
        nameZh: zh.trim(),
        classCode,
        isAura: PALADIN_AURA_SKILL_IDS.has(id),
      }
    },
  )
  const auraSkills = skills.filter((s) => s.isAura)

  const skillTabs: ForgeSkillTabOption[] = Object.entries(CANONICAL_SKILL_TABS).map(([k, en]) => {
    const par = Number(k)
    return {
      par,
      nameEn: en,
      nameZh: SKILL_TAB_ZH[par] ?? en,
    }
  })

  const reanimateMonsters = Object.entries(CANONICAL_REANIMATE_MONSTERS).map(([k, en]) => {
    const id = Number(k)
    return {
      id,
      nameEn: en,
      nameZh: REANIMATE_MONSTER_ZH[id] ?? en,
    }
  })

  const socketRunes = Object.values(RUNE_INFO).sort((a, b) => a.num - b.num)
  const socketGems = Object.values(GEM_INFO)

  cachedCatalog = {
    dropTables: dt,
    netTables,
    bases,
    basesByCode,
    baseTaxonomy,
    uniques,
    uniquesById,
    sets,
    setItems,
    setItemsById,
    runewords,
    runewordsById,
    prefixes,
    prefixesById,
    suffixes,
    suffixesById,
    rarePrefixes,
    rareSuffixes,
    autoMagics: dt.autoMagic?.entries ?? [],
    propertySpecs,
    propertyByCode,
    craftedRecipes: CRAFTED_RECIPES,
    socketRunes,
    socketGems,
    jewelPresets: JEWEL_PRESETS,
    skills,
    auraSkills,
    skillTabs,
    reanimateMonsters,
  }
  return cachedCatalog
}
