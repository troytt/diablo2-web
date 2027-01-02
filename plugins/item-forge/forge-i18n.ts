/**
 * Bilingual i18n dictionary for the Single-Player Item Forge plugin (`plugins/item-forge`).
 *
 * Validated at module load time by `createPluginI18n` (enforces non-empty zh/en and
 * zero CJK characters in `.en`).
 */

import {
  createPluginI18n,
  type GameLang,
  type LocalizedText,
  type PluginI18nDictionary,
} from '../../src/client/plugin-host/api.ts'

export const FORGE_I18N = {
  pluginName: {
    zh: '单机物品工坊',
    en: 'Single-Player Item Forge',
  },
  pluginDesc: {
    zh: '仅限单机模式：可任意构造暗黑 II v1.13c 装备与道具（暗金、套装、符文之语预设与变量调整，完整官方词缀库，自由属性与孔位镶嵌编辑），实时预览原版浮窗并直接掉落在角色脚下地面。',
    en: 'Single-Player only: construct any Diablo II v1.13c item (Unique, Set, and Runeword presets with roll controls, official Magic/Rare/Crafted affix library, custom stats and socket fillers), preview the authentic tooltip, and drop it straight onto the ground.',
  },
  settingShowFloating: {
    zh: '单机游戏中显示右下角工坊快捷按钮',
    en: 'Show floating Item Forge button in Single-Player',
  },
  settingShowToolbar: {
    zh: '在顶部工具栏显示物品工坊入口',
    en: 'Show Item Forge shortcut in toolbar',
  },
  actionOpenForge: {
    zh: '打开物品工坊',
    en: 'Open Item Forge',
  },
  toolbarLabel: {
    zh: '物品工坊',
    en: 'Item Forge',
  },
  toolbarTooltip: {
    zh: '打开单机物品工坊，构造任意装备并掉落至地面',
    en: 'Open Single-Player Item Forge to craft items and drop them on the ground',
  },
  floatingBtnLabel: {
    zh: '工坊',
    en: 'Forge',
  },
  floatingBtnTitle: {
    zh: '打开单机物品工坊',
    en: 'Open Single-Player Item Forge',
  },
  statusReadyInGame: {
    zh: '单机就绪 · 可掉落物品至地面',
    en: 'SP Ready · Drop to ground available',
  },
  statusStandby: {
    zh: '已启用 · 进入单机游戏后可用',
    en: 'Enabled · Enter Single-Player game to use',
  },
  statusOnlineDisabled: {
    zh: '仅限单机模式',
    en: 'Single-Player only',
  },
  modalTitle: {
    zh: '单机物品工坊',
    en: 'Single-Player Item Forge',
  },
  modalSubtitle: {
    zh: 'v1.13c 权威数据构造 · 实时编码校验 · 直接掉落地面',
    en: 'v1.13c Ground-Truth Builder · Live Bitstream Validation · Direct Ground Drop',
  },
  spOnlyBadge: {
    zh: '仅单机',
    en: 'SP Only',
  },
  closeBtn: {
    zh: '关闭',
    en: 'Close',
  },
  tabUnique: {
    zh: '暗金预设',
    en: 'Unique',
  },
  tabSet: {
    zh: '套装预设',
    en: 'Set',
  },
  tabRuneword: {
    zh: '符文之语',
    en: 'Runeword',
  },
  tabCustom: {
    zh: '自定义构造',
    en: 'Custom',
  },
  searchPlaceholderUnique: {
    zh: '搜索 385 件暗金（名称 / 底材 / 代码）…',
    en: 'Search 385 Uniques (name / base / code)...',
  },
  searchPlaceholderSet: {
    zh: '搜索 32 组套装 / 127 件套装散件…',
    en: 'Search 32 Sets / 127 Set items...',
  },
  searchPlaceholderRuneword: {
    zh: '搜索 78 种符文之语（名称 / 符文 / 孔数）…',
    en: 'Search 78 Runewords (name / runes / sockets)...',
  },
  searchPlaceholderBase: {
    zh: '搜索名称 / 代码 / 分类（如 7ga、冠军、rvl）…',
    en: 'Search name / code / category (e.g. 7ga, champion, rvl)...',
  },
  cascadeL1Label: {
    zh: '大类',
    en: 'Category',
  },
  cascadeL2Label: {
    zh: '中类',
    en: 'Subcategory',
  },
  cascadeL3Label: {
    zh: '小类',
    en: 'Item Type',
  },
  cascadeAllL1: {
    zh: '全部大类 ({n})',
    en: 'All Categories ({n})',
  },
  cascadeAllUnder: {
    zh: '全部{name} ({n})',
    en: 'All {name} ({n})',
  },
  cascadeReset: {
    zh: '重置',
    en: 'Reset',
  },
  cascadeTierAll: {
    zh: '全部品阶',
    en: 'All',
  },
  cascadeSearchAllFallback: {
    zh: '在全部 {n} 件物品中搜索「{q}」',
    en: 'Search all {n} items for "{q}"',
  },
  includeDisabledUniques: {
    zh: '显示未启用暗金 (+16)',
    en: 'Show disabled Uniques (+16)',
  },
  allCategories: {
    zh: '全部分类',
    en: 'All Categories',
  },
  allSets: {
    zh: '全部套装',
    en: 'All Sets',
  },
  allSockets: {
    zh: '全部孔数',
    en: 'Any Sockets',
  },
  socketsN: {
    zh: '{n} 孔',
    en: '{n}os',
  },
  rollMax: {
    zh: '满变量 (Max)',
    en: 'Perfect (Max)',
  },
  rollMin: {
    zh: '最小变量 (Min)',
    en: 'Min Roll',
  },
  rollRandom: {
    zh: '随机重随',
    en: 'Random Roll',
  },
  sectionBaseAndMeta: {
    zh: '基础与品质',
    en: 'Base & Quality',
  },
  sectionRunewordBase: {
    zh: '符文之语底材选择',
    en: 'Runeword Base Item',
  },
  sectionAffixes: {
    zh: '官方词缀库 (MagicPrefix / MagicSuffix)',
    en: 'Official Affix Library (MagicPrefix / MagicSuffix)',
  },
  sectionCraftedRecipe: {
    zh: '手工橙装配方预设',
    en: 'Crafted Recipe Template',
  },
  sectionProps: {
    zh: '物品属性词条',
    en: 'Item Properties',
  },
  sectionBaseProps: {
    zh: '底材自带属性（超强 / 职业加成）',
    en: 'Base Item Properties (Superior / AutoMagic / Staffmods)',
  },
  sectionSetBonuses: {
    zh: '套装散件绿字加成 (aprops)',
    en: 'Partial Set Item Bonuses (aprops)',
  },
  sectionSockets: {
    zh: '凹槽与镶嵌物',
    en: 'Sockets & Fillers',
  },
  sectionPreview: {
    zh: 'v1.13c 浮窗实时预览',
    en: 'Live v1.13c Tooltip Preview',
  },
  sectionRecent: {
    zh: '最近构造',
    en: 'Recent Forges',
  },
  labelBaseItem: {
    zh: '底材',
    en: 'Base',
  },
  labelQuality: {
    zh: '品质',
    en: 'Quality',
  },
  labelIlvl: {
    zh: '物等 (ilvl)',
    en: 'Item Level (ilvl)',
  },
  labelAlvl: {
    zh: '词缀等级 (alvl)',
    en: 'Affix Level (alvl)',
  },
  labelIdentified: {
    zh: '已辨识',
    en: 'Identified',
  },
  labelEthereal: {
    zh: '无形 (Ethereal)',
    en: 'Ethereal',
  },
  labelDefense: {
    zh: '基础防御',
    en: 'Base Defense',
  },
  labelDurability: {
    zh: '耐久度',
    en: 'Durability',
  },
  labelQuantity: {
    zh: '数量',
    en: 'Quantity',
  },
  labelGoldAmount: {
    zh: '金币数额',
    en: 'Gold Amount',
  },
  labelPersonalize: {
    zh: '安亚刻名',
    en: 'Personalize',
  },
  labelPersonalizePlaceholder: {
    zh: '角色名 (1-15 ASCII)',
    en: 'Hero Name (1-15 ASCII)',
  },
  labelRareName: {
    zh: '亮金 / 橙装名称',
    en: 'Rare / Crafted Name',
  },
  labelRarePrefix: {
    zh: '前缀名',
    en: 'First Name',
  },
  labelRareSuffix: {
    zh: '后缀名',
    en: 'Last Name',
  },
  labelRandomRareName: {
    zh: '随机命名',
    en: 'Random Name',
  },
  labelAutoMagic: {
    zh: '职业底材自带词缀 (AutoMagic)',
    en: 'Class Base AutoMagic',
  },
  noneOption: {
    zh: '无',
    en: 'None',
  },
  labelLowQualityType: {
    zh: '劣质类型',
    en: 'Low Quality Type',
  },
  lowQualCrude: { zh: '粗糙的 (Crude)', en: 'Crude' },
  lowQualCracked: { zh: '裂开的 (Cracked)', en: 'Cracked' },
  lowQualDamaged: { zh: '损坏的 (Damaged)', en: 'Damaged' },
  lowQualLow: { zh: '劣质的 (Low Quality)', en: 'Low Quality' },
  qualLow: { zh: '劣质', en: 'Low Quality' },
  qualNormal: { zh: '普通 (白)', en: 'Normal' },
  qualSuperior: { zh: '超强 (白)', en: 'Superior' },
  qualMagic: { zh: '魔法 (蓝)', en: 'Magic' },
  qualSet: { zh: '套装 (绿)', en: 'Set' },
  qualRare: { zh: '亮金 (黄)', en: 'Rare' },
  qualUnique: { zh: '暗金 (金)', en: 'Unique' },
  qualCrafted: { zh: '手工 (橙)', en: 'Crafted' },
  affixPrefixes: {
    zh: '前缀 ({count}/{max})',
    en: 'Prefixes ({count}/{max})',
  },
  affixSuffixes: {
    zh: '后缀 ({count}/{max})',
    en: 'Suffixes ({count}/{max})',
  },
  affixSearchPlaceholder: {
    zh: '过滤词缀名 / 属性…',
    en: 'Filter affixes by name / stat...',
  },
  affixShowAllToggle: {
    zh: '忽略 alvl 限制',
    en: 'Ignore alvl cap',
  },
  affixGroupConflict: {
    zh: '同组互斥 #{group}',
    en: 'Group #{group} conflict',
  },
  affixAlvlTooLow: {
    zh: '需 alvl {req}',
    en: 'Req alvl {req}',
  },
  affixClearAll: {
    zh: '清空词缀',
    en: 'Clear Affixes',
  },
  affixRandomize: {
    zh: '随机词缀',
    en: 'Roll Affixes',
  },
  affixNoEligible: {
    zh: '当前底材/品质没有可用词缀',
    en: 'No eligible affixes for this base and quality',
  },
  addPropBtn: {
    zh: '+ 添加属性',
    en: '+ Add Property',
  },
  addBasePropBtn: {
    zh: '+ 添加底材属性',
    en: '+ Add Base Property',
  },
  clearCustomProps: {
    zh: '清空',
    en: 'Clear',
  },
  propSearchPlaceholder: {
    zh: '搜索属性名或代码（如 res-all, fcr, skill, aura）…',
    en: 'Search property name or code (e.g. res-all, fcr, skill, aura)...',
  },
  propCatCore: { zh: '基础属性', en: 'Core Stats' },
  propCatOffense: { zh: '进攻伤害', en: 'Offense' },
  propCatDefense: { zh: '防御抗性', en: 'Defense' },
  propCatSkills: { zh: '技能光环', en: 'Skills & Auras' },
  propCatUtility: { zh: '施法掉宝', en: 'Utility & MF' },
  propCatAll: { zh: '全部属性', en: 'All Stats' },
  propValLabel: { zh: '数值', en: 'Val' },
  propMinLabel: { zh: '最小', en: 'Min' },
  propMaxLabel: { zh: '最大', en: 'Max' },
  propParamLabel: { zh: '参数', en: 'Param' },
  propChanceLabel: { zh: '几率%', en: 'Chance%' },
  propSlvlLabel: { zh: '等级', en: 'Slvl' },
  propChargesLabel: { zh: '次数', en: 'Charges' },
  propFramesLabel: { zh: '帧数', en: 'Frames' },
  propRemoveTitle: { zh: '移除此属性', en: 'Remove property' },
  noPropsHint: {
    zh: '当前没有属性词条，可从上方添加自定义属性或词缀。',
    en: 'No properties yet. Add custom stats or pick affixes above.',
  },
  socketsCountLabel: {
    zh: '凹槽数量 (上限 {max})',
    en: 'Sockets (max {max})',
  },
  socketsLockedRuneword: {
    zh: '符文之语固定 {n} 孔并按序镶嵌符文：{runes}',
    en: 'Runeword requires {n} sockets with ordered runes: {runes}',
  },
  socketSlotLabel: {
    zh: '第 {n} 孔',
    en: 'Socket #{n}',
  },
  socketEmpty: {
    zh: '空孔',
    en: 'Empty',
  },
  socketTypeEmpty: { zh: '空', en: 'Empty' },
  socketTypeRune: { zh: '符文', en: 'Rune' },
  socketTypeGem: { zh: '宝石', en: 'Gem' },
  socketTypeJewel: { zh: '珠宝', en: 'Jewel' },
  jewelPresetEdIas: { zh: '40% 增强伤害 / 15% 攻速', en: '40% ED / 15% IAS' },
  jewelPresetResIas: { zh: '15% 全抗 / 15% 攻速', en: '15% All Res / 15% IAS' },
  jewelPresetReqRes: { zh: '-15% 需求 / 15% 全抗', en: '-15% Req / 15% All Res' },
  jewelPresetMaxDmg: { zh: '+30 最大伤害', en: '+30 Max Damage' },
  jewelPresetColdFacet: { zh: '+5% 冰伤 / -5% 冰抗', en: '+5% Cold Dmg / -5% Cold Res' },
  jewelPresetLtngFacet: { zh: '+5% 电伤 / -5% 电抗', en: '+5% Ltng Dmg / -5% Ltng Res' },
  jewelPresetFireFacet: { zh: '+5% 火伤 / -5% 火抗', en: '+5% Fire Dmg / -5% Fire Res' },
  jewelPresetPoisFacet: { zh: '+5% 毒伤 / -5% 毒抗', en: '+5% Pois Dmg / -5% Pois Res' },
  dropCountLabel: {
    zh: '掉落数量',
    en: 'Drop Count',
  },
  dropBtn: {
    zh: '掉落到地面',
    en: 'Drop to Ground',
  },
  dropCountBtn: {
    zh: '掉落 {count} 件到地面',
    en: 'Drop {count}x to Ground',
  },
  dropFullSetBtn: {
    zh: '一键掉落整套 ({count} 件)',
    en: 'Drop Full Set ({count} pcs)',
  },
  bitstreamOk: {
    zh: '1.13c 编码校验通过 ({bytes} B)',
    en: '1.13c Bitstream OK ({bytes} B)',
  },
  bitstreamError: {
    zh: '编码校验失败：{msg}',
    en: 'Bitstream validation failed: {msg}',
  },
  notInSpGameHint: {
    zh: '请先进入单机游戏房间后再掉落物品。',
    en: 'Enter a Single-Player game before dropping items.',
  },
  toastDroppedTitle: {
    zh: '物品已掉落到地面',
    en: 'Item Dropped on Ground',
  },
  toastDroppedDetail: {
    zh: '{name} ×{count} 已生成在角色脚下',
    en: '{name} x{count} spawned near your feet',
  },
  toastDroppedSetTitle: {
    zh: '整套装备已掉落到地面',
    en: 'Full Set Dropped on Ground',
  },
  toastDroppedSetDetail: {
    zh: '{setName}（共 {count} 件）已掉落在角色脚下',
    en: '{setName} ({count} pieces) spawned near your feet',
  },
  toastDropFailedTitle: {
    zh: '掉落失败',
    en: 'Drop Failed',
  },
  toastSpOnlyTitle: {
    zh: '仅限单机模式',
    en: 'Single-Player Only',
  },
  toastSpOnlyDetail: {
    zh: '单机物品工坊在联机房间中不可用。',
    en: 'Item Forge cannot be used in online multiplayer games.',
  },
  catWeapon: { zh: '武器', en: 'Weapons' },
  catArmor: { zh: '防具', en: 'Armor' },
  catJewelry: { zh: '饰品', en: 'Jewelry' },
  catCharm: { zh: '护身符/珠宝', en: 'Charms & Jewels' },
  catRuneGem: { zh: '符文/宝石', en: 'Runes & Gems' },
  catConsumable: { zh: '消耗品/金币', en: 'Consumables & Gold' },
  tierNormal: { zh: '普通', en: 'Normal' },
  tierExceptional: { zh: '扩展', en: 'Exceptional' },
  tierElite: { zh: '精华', en: 'Elite' },
  tierMisc: { zh: '杂项', en: 'Misc' },
  setTierLabel: {
    zh: '{n} 件套装效果',
    en: '{n}-Piece Bonus',
  },
  warningClamped: {
    zh: '部分属性数值超出 1.13c 位宽上限，已自动裁剪到最大可编码值。',
    en: 'Some stat values exceeded 1.13c bitstream limits and were clamped.',
  },
  warningCompactNoMods: {
    zh: '紧凑类道具（药水/符文/宝石/卷轴/金币）在 1.13c 中不携带扩展属性词条。',
    en: 'Compact items (potions/runes/gems/scrolls/gold) do not carry extended stats in 1.13c.',
  },
  warningRunewordBaseMismatch: {
    zh: '所选底材与该符文之语类型或最大孔数不匹配，请更换兼容底材。',
    en: 'Selected base does not match this Runeword type or socket count.',
  },
  presetCountSummary: {
    zh: '共 {shown} / {total} 项',
    en: 'Showing {shown} / {total}',
  },
  noMatches: {
    zh: '未找到匹配项',
    en: 'No matching entries',
  },
  superiorPreset15Ed: {
    zh: '超强 +15% ED',
    en: 'Superior +15% ED',
  },
  craftedNoRecipe: {
    zh: '不使用预设（自由手工）',
    en: 'No recipe (Free Crafted)',
  },
  craftedBlood: { zh: '鲜血配方 (Blood)', en: 'Blood' },
  craftedCaster: { zh: '施法者配方 (Caster)', en: 'Caster' },
  craftedHitPower: { zh: '重击配方 (Hit Power)', en: 'Hit Power' },
  craftedSafety: { zh: '安全配方 (Safety)', en: 'Safety' },
  classAma: { zh: '亚马逊', en: 'Amazon' },
  classSor: { zh: '法师', en: 'Sorceress' },
  classNec: { zh: '死灵法师', en: 'Necromancer' },
  classPal: { zh: '圣骑士', en: 'Paladin' },
  classBar: { zh: '野蛮人', en: 'Barbarian' },
  classDru: { zh: '德鲁伊', en: 'Druid' },
  classAss: { zh: '刺客', en: 'Assassin' },
  unidentifiedBanner: {
    zh: '未辨识',
    en: 'Unidentified',
  },
  etherealSocketLine: {
    zh: '无形的 (无法修复), 有凹槽 ({n})',
    en: 'Ethereal (Cannot be Repaired), Socketed ({n})',
  },
  etherealOnlyLine: {
    zh: '无形的 (无法修复)',
    en: 'Ethereal (Cannot be Repaired)',
  },
  socketedOnlyLine: {
    zh: '有凹槽 ({n})',
    en: 'Socketed ({n})',
  },
} as const satisfies PluginI18nDictionary

export type ForgeI18nKey = keyof typeof FORGE_I18N

export const tForge = createPluginI18n<ForgeI18nKey>('item-forge', FORGE_I18N)

export function localizedForgeText(key: ForgeI18nKey): LocalizedText {
  return FORGE_I18N[key]
}

export function pickLangText(lang: GameLang, zh: string, en: string): string {
  return lang === 'en' ? en : zh
}
