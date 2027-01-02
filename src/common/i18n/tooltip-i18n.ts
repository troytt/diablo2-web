/**
 * Diablo II Tooltip Internationalization & Localization (Issue #122).
 *
 * Supports three display modes:
 * - 'en': 100% 1.13c English original (default, 0 regression to existing tests)
 * - 'zh': 100% Simplified Chinese localized
 * - 'bilingual': Bilingual title (English + Chinese) with Chinese property lines
 */

import { resolveSkillInfo, CANONICAL_SKILL_TABS, CANONICAL_REANIMATE_MONSTERS } from '../skills/skills-data.ts'
import { formatDgrpLine } from '../items/dgrp-line.ts'
import { formatPerLevelVal, getPerLevelOpParam } from '../items/per-level-113c.ts'
import { formatElementalPair, formatPhysicalRange, formatPoisonPair, physicalPairCombines } from '../items/damage-merge.ts'
import { chargedSkillChargesOf, formatChargedSkill, resolveChargedSkillRoll113c } from '../items/charged-skill.ts'
import { CANONICAL_ENG_TBL_DICT, CANONICAL_CHI_TBL_DICT } from '../data/canonical-tbl-strings.ts'

export type TooltipLocale = 'en' | 'zh' | 'bilingual'

let currentTooltipLocale: TooltipLocale = 'en'

export function getTooltipLocale(): TooltipLocale {
  return currentTooltipLocale
}

export function setTooltipLocale(locale: TooltipLocale): void {
  currentTooltipLocale = locale
}

/**
 * Ground Truth (`D2Client.dll` `0x6FB051A5`, `ItemStatCost.txt` stat 252 `item_replenish_durability` `descfunc=11`):
 * - `v <= 0`: `sprintf(ModStre9t, 25)` -> `"Repairs 25 durability per second"` / `"每秒修复 25 点耐久度"`
 * - `v > 0`: `t = trunc(2500 / v)` frames per point:
 *   - `t <= 30`: `sprintf(ModStre9t, 1)` -> `"Repairs 1 durability per second"` / `"每秒修复 1 点耐久度"`
 *   - `t > 30`: `sec = trunc((t + 12) / 25)`, `sprintf(ModStre9u, 1, sec)`
 */
export function formatReplenishDurability(value: number, locale: TooltipLocale = currentTooltipLocale): string {
  const isZh = locale === 'zh' || locale === 'bilingual'
  const dict = isZh ? CANONICAL_CHI_TBL_DICT : CANONICAL_ENG_TBL_DICT
  const t9t = (dict['ModStre9t'] ?? CANONICAL_ENG_TBL_DICT['ModStre9t'] ?? 'Repairs %d durability per second').trim()
  const t9u = (dict['ModStre9u'] ?? CANONICAL_ENG_TBL_DICT['ModStre9u'] ?? 'Repairs %d durability in %d seconds').trim()
  if (value <= 0) {
    return t9t.replace('%d', '25')
  }
  const t = Math.trunc(2500 / value)
  if (t <= 30) {
    return t9t.replace('%d', '1')
  }
  const sec = Math.trunc((t + 12) / 25)
  const matches = t9u.match(/%d/g)
  if (matches && matches.length >= 2) {
    let i = 0
    const args = [1, sec]
    return t9u.replace(/%d/g, () => String(args[i++] ?? 0))
  }
  return t9u.replace('%d', String(sec))
}

export interface RuneInfoZh {
  num: number
  nameZh: string
  nameEn: string
  lvl: number
  weaponZh: string
  armorZh: string
}

export interface TooltipI18nPayload {
  readonly ITEM_NAMES_ZH: Readonly<Record<string, string>>
  readonly MAGIC_PREFIX_ZH: Readonly<Record<string, string>>
  readonly MAGIC_SUFFIX_ZH: Readonly<Record<string, string>>
  readonly RARE_PREFIX_ZH: Readonly<Record<string, string>>
  readonly RARE_SUFFIX_ZH: Readonly<Record<string, string>>
  readonly SKILL_NAMES_ZH: Readonly<Record<string, string>>
  readonly CANONICAL_SKILL_TABS_ZH: Readonly<Record<string, string>>
  readonly CANONICAL_REANIMATE_MONSTERS_ZH: Readonly<Record<string, string>>
  readonly CLASS_RESTRICTION_SUFFIX_ZH: Readonly<Record<string, string>>
  readonly CLASS_SKILL_NAMES_ZH: Readonly<Record<string, string>>
  readonly QUALITY_LABELS_ZH: Readonly<Record<string, string>>
  readonly BASE_STAT_LABELS_ZH: Readonly<Record<string, string>>
  readonly RUNE_INFO_ZH: Readonly<Record<string, RuneInfoZh>>
  readonly BASE_CODE_TO_TXT_NAME: Readonly<Record<string, string>>
}

const baseCodeToTxtNameBacking: Record<string, string> = {}
let tooltipI18nHydrated = false

/**
 * Pure deterministic in-place hydration holders for `tooltip-i18n.json` dictionaries.
 */
export const ITEM_NAMES_ZH: Record<string, string> = {}
export const MAGIC_PREFIX_ZH: Record<string, string> = {}
export const MAGIC_SUFFIX_ZH: Record<string, string> = {}
export const RARE_PREFIX_ZH: Record<string, string> = {}
export const RARE_SUFFIX_ZH: Record<string, string> = {}
export const SKILL_NAMES_ZH: Record<string, string> = {}
export const CANONICAL_SKILL_TABS_ZH: Record<number, string> = {}
export const CANONICAL_REANIMATE_MONSTERS_ZH: Record<number, string> = {}
export const CLASS_RESTRICTION_SUFFIX_ZH: Record<string, string> = {}
export const CLASS_SKILL_NAMES_ZH: Record<string, string> = {}
export const QUALITY_LABELS_ZH: Record<string, string> = {}
export const BASE_STAT_LABELS_ZH: Record<string, string> = {}
export const RUNE_INFO_ZH: Record<string, RuneInfoZh> = {}
export const BASE_CODE_TO_TXT_NAME: Readonly<Record<string, string>> = baseCodeToTxtNameBacking

function replaceStrRecord<V>(target: Record<string, V>, source: Readonly<Record<string, V>>): void {
  for (const key of Object.keys(target)) {
    delete target[key]
  }
  for (const [key, value] of Object.entries(source)) {
    target[key] = value
  }
}

function replaceNumRecord<V>(target: Record<number, V>, source: Readonly<Record<string, V>>): void {
  for (const key of Object.keys(target)) {
    delete target[Number(key)]
  }
  for (const [key, value] of Object.entries(source)) {
    target[Number(key)] = value
  }
}

export function isTooltipI18nHydrated(): boolean {
  return tooltipI18nHydrated
}

export function hydrateTooltipI18n(payload: TooltipI18nPayload): void {
  replaceStrRecord(ITEM_NAMES_ZH, payload.ITEM_NAMES_ZH)
  replaceStrRecord(MAGIC_PREFIX_ZH, payload.MAGIC_PREFIX_ZH)
  replaceStrRecord(MAGIC_SUFFIX_ZH, payload.MAGIC_SUFFIX_ZH)
  replaceStrRecord(RARE_PREFIX_ZH, payload.RARE_PREFIX_ZH)
  replaceStrRecord(RARE_SUFFIX_ZH, payload.RARE_SUFFIX_ZH)
  replaceStrRecord(SKILL_NAMES_ZH, payload.SKILL_NAMES_ZH)
  replaceNumRecord(CANONICAL_SKILL_TABS_ZH, payload.CANONICAL_SKILL_TABS_ZH)
  replaceNumRecord(CANONICAL_REANIMATE_MONSTERS_ZH, payload.CANONICAL_REANIMATE_MONSTERS_ZH)
  replaceStrRecord(CLASS_RESTRICTION_SUFFIX_ZH, payload.CLASS_RESTRICTION_SUFFIX_ZH)
  replaceStrRecord(CLASS_SKILL_NAMES_ZH, payload.CLASS_SKILL_NAMES_ZH)
  replaceStrRecord(QUALITY_LABELS_ZH, payload.QUALITY_LABELS_ZH)
  replaceStrRecord(BASE_STAT_LABELS_ZH, payload.BASE_STAT_LABELS_ZH)
  replaceStrRecord(RUNE_INFO_ZH, payload.RUNE_INFO_ZH)
  replaceStrRecord(baseCodeToTxtNameBacking, payload.BASE_CODE_TO_TXT_NAME)
  tooltipI18nHydrated = true
}

/**
 * Maps internal .txt item names (where misc.txt/weapons.txt/armor.txt `name` differs from `namestr` in .tbl)
 * to their canonical `namestr` key in string.tbl / expansionstring.tbl / patchstring.tbl.
 */
const TXT_NAME_TO_TBL_KEY: Readonly<Record<string, string>> = {
  'Lesser Healing Potion': 'hp1',
  'Lesser Mana Potion': 'mp1',
  'Strong Healing Potion': 'hp4',
  'Strong Mana Potion': 'mp4',
  'Rejuv Potion': 'rvs',
  'Full Rejuv Potion': 'rvl',
  'Town Portal Book': 'tbk',
  'Identify Book': 'ibk',
  'Town Portal Scroll': 'tsc',
  'Identify Scroll': 'isc',
  'Scroll of Horadric Quest Info': 'tr1',
  'Bark Scroll': 'bks',
  'deciphered Bark Scroll': 'bkd',
  'viper amulet': 'vip',
  'Staff of the Kings': 'msf',
  'Mephisto SoulStone': 'mss',
  'KhalimEye': 'qey',
  'KhalimHeart': 'qhr',
  'KhalimBrain': 'qbr',
  'KhalimFlail': 'qf1',
  'SuperKhalimFlail': 'qf2',
  'decoy dagger': 'd33',
  'Gidbinn': 'g33',
  'jade figurine': 'j34',
  'gold bird': 'g34',
  'scroll of self resurrect': 'xyz',
  "lam esen's tome": 'bbb',
  'Scroll of Malah - Boost Resistances': 'tr2',
  'Maguffin': 'ice',
  'Charm Small': 'cm1',
  'Charm Medium': 'cm2',
  'Charm Large': 'cm3',
}

function extractTblTitleLine(s: string): string {
  const trimmed = s.trim()
  if (!trimmed.includes('\n')) return trimmed
  const parts = trimmed
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? trimmed
}

/**
 * Resolves a base item's canonical 1.13c English display name via `.tbl` (`CANONICAL_ENG_TBL_DICT`).
 * For multi-line `.tbl` strings (`xyz`, `ass`, `ice`, `tr2`, `toa`) where line 0 is the right-click
 * instruction and line 1 is the item name, returns the item name (last non-empty line).
 */
export function resolveBaseItemNameEn(baseName: string, baseCode?: string): string {
  const trimmed = (baseName || '').trim()
  const code = (baseCode || '').trim()
  if (
    code &&
    CANONICAL_ENG_TBL_DICT[code] &&
    (!trimmed ||
      trimmed.toLowerCase() === code.toLowerCase() ||
      trimmed in TXT_NAME_TO_TBL_KEY ||
      BASE_CODE_TO_TXT_NAME[code] === trimmed)
  ) {
    return extractTblTitleLine(CANONICAL_ENG_TBL_DICT[code])
  }
  if (!trimmed) return ''
  const mappedKey = TXT_NAME_TO_TBL_KEY[trimmed]
  if (mappedKey && CANONICAL_ENG_TBL_DICT[mappedKey]) {
    return extractTblTitleLine(CANONICAL_ENG_TBL_DICT[mappedKey])
  }
  if (CANONICAL_ENG_TBL_DICT[trimmed]) {
    return extractTblTitleLine(CANONICAL_ENG_TBL_DICT[trimmed])
  }
  if (CANONICAL_ENG_TBL_DICT[trimmed + ' ']) {
    return extractTblTitleLine(CANONICAL_ENG_TBL_DICT[trimmed + ' '])
  }
  return extractTblTitleLine(trimmed)
}

/**
 * Resolves a Rare item's canonical 1.13c English name via `.tbl` (`RarePrefix.txt` + `RareSuffix.txt` keys
 * such as `GhoulRI` -> `Ghoul`, `barRI` -> `Bar`, `bite` -> `Bite`).
 */
export function resolveRareNameEn(rareName: string, prefixKey?: string, suffixKey?: string): string {
  if (prefixKey && suffixKey) {
    const preEn = (CANONICAL_ENG_TBL_DICT[prefixKey.trim()] ?? prefixKey.trim()).trim()
    const sufEn = (CANONICAL_ENG_TBL_DICT[suffixKey.trim()] ?? suffixKey.trim()).trim()
    return `${preEn} ${sufEn}`
  }
  if (!rareName) return ''
  const parts = rareName.trim().split(/\s+/)
  if (parts.length >= 2) {
    const pre = parts[0]
    const suf = parts.slice(1).join(' ')
    const preEn = (CANONICAL_ENG_TBL_DICT[pre] ?? pre).trim()
    const sufEn = (CANONICAL_ENG_TBL_DICT[suf] ?? suf).trim()
    return `${preEn} ${sufEn}`
  }
  return (CANONICAL_ENG_TBL_DICT[rareName.trim()] ?? rareName.trim()).trim()
}

/**
 * Resolves a Magic item's canonical 1.13c English name via `.tbl` (`MagicPrefix.txt` + `MagicSuffix.txt` keys
 * such as `Mechanist's` -> `Mechanic's`, `of the Colosuss` -> `of the Colossus`, `of Warmth` -> `of Thawing`).
 */
export function resolveMagicNameEn(
  magicName: string,
  baseName?: string,
  prefixKey?: string,
  suffixKey?: string,
  baseCode?: string,
): string {
  if (!magicName && !baseName) return ''
  let pre = prefixKey?.trim() || ''
  let suf = suffixKey?.trim() || ''
  let base = baseName?.trim() || ''
  const resolvedBaseCandidate = base ? resolveBaseItemNameEn(base, baseCode) : ''

  if (!pre && !suf && magicName) {
    if (magicName.includes(' of ')) {
      const ofParts = magicName.split(' of ')
      suf = 'of ' + ofParts.slice(1).join(' of ').trim()
      const left = ofParts[0].trim()
      if (resolvedBaseCandidate && left.endsWith(resolvedBaseCandidate)) {
        pre = left.slice(0, left.length - resolvedBaseCandidate.length).trim()
        base = resolvedBaseCandidate
      } else if (base && left.endsWith(base)) {
        pre = left.slice(0, left.length - base.length).trim()
      } else {
        const words = left.split(/\s+/)
        if (words.length > 1) {
          pre = words[0]
          base = words.slice(1).join(' ')
        } else {
          base = left
        }
      }
    } else if (resolvedBaseCandidate && magicName.endsWith(resolvedBaseCandidate)) {
      pre = magicName.slice(0, magicName.length - resolvedBaseCandidate.length).trim()
      base = resolvedBaseCandidate
    } else if (base && magicName.endsWith(base)) {
      pre = magicName.slice(0, magicName.length - base.length).trim()
    }
  }

  const resolvedBase = resolveBaseItemNameEn(base || magicName, baseCode)
  const resolvedPre = pre ? (CANONICAL_ENG_TBL_DICT[pre] ?? pre).trim() : ''
  const resolvedSuf = suf ? (CANONICAL_ENG_TBL_DICT[suf] ?? suf).trim() : ''

  if (resolvedPre && resolvedSuf) {
    return `${resolvedPre} ${resolvedBase} ${resolvedSuf}`
  }
  if (resolvedPre) {
    return `${resolvedPre} ${resolvedBase}`
  }
  if (resolvedSuf) {
    return `${resolvedBase} ${resolvedSuf}`
  }
  return magicName ? resolveBaseItemNameEn(magicName, baseCode) : resolvedBase
}

/**
 * Translates an item name (base, unique, set item, set name, rune) into Chinese.
 */
export function translateItemName(enName: string, baseCode?: string): string {
  if (!enName && !baseCode) return ''
  const trimmed = (enName || '').trim()
  const code = (baseCode || '').trim()

  // Superior prefix
  if (trimmed.startsWith('Superior ')) {
    const sub = trimmed.slice('Superior '.length).trim()
    return '超强的' + translateItemName(sub, code)
  }
  // Gemmed prefix (socketed non-runeword base items)
  if (trimmed.startsWith('Gemmed ')) {
    const sub = trimmed.slice('Gemmed '.length).trim()
    return '镶嵌的' + translateItemName(sub, code)
  }
  // Low quality prefixes (LowQualityItems.txt -> CHI string.tbl: 劣质的, 损坏的, 破碎的, 粗制的)
  if (trimmed.startsWith('Cracked ')) {
    const sub = trimmed.slice('Cracked '.length).trim()
    return (ITEM_NAMES_ZH['Cracked'] ?? '破碎的') + translateItemName(sub, code)
  }
  if (trimmed.startsWith('Crude ')) {
    const sub = trimmed.slice('Crude '.length).trim()
    return (ITEM_NAMES_ZH['Crude'] ?? '粗制的') + translateItemName(sub, code)
  }
  if (trimmed.startsWith('Low Quality ')) {
    const sub = trimmed.slice('Low Quality '.length).trim()
    return (ITEM_NAMES_ZH['Low Quality'] ?? '劣质的') + translateItemName(sub, code)
  }
  if (trimmed.startsWith('Damaged ')) {
    const sub = trimmed.slice('Damaged '.length).trim()
    return (ITEM_NAMES_ZH['Damaged'] ?? '损坏的') + translateItemName(sub, code)
  }

  // If baseCode is provided and trimmed is the .txt internal name (which differs from .tbl English name),
  // resolve to the canonical .tbl English name first so collisions like "Greater Healing Potion" (hp5 vs hp4)
  // or "Ancient Shield" (pad vs xts) use the .tbl name for baseCode.
  if (code) {
    const tblEnWithCode = resolveBaseItemNameEn(trimmed, code)
    if (tblEnWithCode !== trimmed && ITEM_NAMES_ZH[tblEnWithCode]) {
      return ITEM_NAMES_ZH[tblEnWithCode]
    }
  }

  if (ITEM_NAMES_ZH[trimmed]) return ITEM_NAMES_ZH[trimmed]

  const tblEn = resolveBaseItemNameEn(trimmed, code)
  if (tblEn !== trimmed && ITEM_NAMES_ZH[tblEn]) {
    return ITEM_NAMES_ZH[tblEn]
  }
  if (code && ITEM_NAMES_ZH[code]) {
    return ITEM_NAMES_ZH[code]
  }
  if (CANONICAL_CHI_TBL_DICT[trimmed]) {
    return CANONICAL_CHI_TBL_DICT[trimmed].trim()
  }

  // Rune check
  for (const r of Object.values(RUNE_INFO_ZH)) {
    if (r.nameEn.toLowerCase() === trimmed.toLowerCase()) {
      return r.nameZh + '符文'
    }
  }

  return trimmed
}

/**
 * Translates skill name into Chinese.
 */
export function translateSkillName(enSkill: string): string {
  if (!enSkill) return ''
  const trimmed = enSkill.trim()
  if (SKILL_NAMES_ZH[trimmed]) return SKILL_NAMES_ZH[trimmed]
  if (SKILL_NAMES_ZH[trimmed.toLowerCase()]) return SKILL_NAMES_ZH[trimmed.toLowerCase()]
  return trimmed
}

/**
 * Translates Rare Item Name (e.g. "Shadow Brow" -> "阴影之额", "GhoulRI barRI" -> "食尸鬼之棒").
 */
export function translateRareName(rareName: string, prefixKey?: string, suffixKey?: string): string {
  if (prefixKey && suffixKey) {
    const pre = prefixKey.trim()
    const suf = suffixKey.trim()
    const preEn = (CANONICAL_ENG_TBL_DICT[pre] ?? pre).trim()
    const sufEn = (CANONICAL_ENG_TBL_DICT[suf] ?? suf).trim()
    const preZh =
      RARE_PREFIX_ZH[pre] ??
      RARE_PREFIX_ZH[preEn] ??
      RARE_PREFIX_ZH[pre.toLowerCase()] ??
      RARE_PREFIX_ZH[preEn.toLowerCase()] ??
      CANONICAL_CHI_TBL_DICT[pre]?.trim() ??
      preEn
    const sufZh =
      RARE_SUFFIX_ZH[suf] ??
      RARE_SUFFIX_ZH[sufEn] ??
      RARE_SUFFIX_ZH[suf.toLowerCase()] ??
      RARE_SUFFIX_ZH[sufEn.toLowerCase()] ??
      CANONICAL_CHI_TBL_DICT[suf]?.trim() ??
      sufEn
    return preZh + sufZh
  }
  if (!rareName) return ''
  const parts = rareName.trim().split(/\s+/)
  if (parts.length >= 2) {
    const pre = parts[0]
    const suf = parts.slice(1).join(' ')
    const preEn = (CANONICAL_ENG_TBL_DICT[pre] ?? pre).trim()
    const sufEn = (CANONICAL_ENG_TBL_DICT[suf] ?? suf).trim()
    const preZh =
      RARE_PREFIX_ZH[pre] ??
      RARE_PREFIX_ZH[preEn] ??
      RARE_PREFIX_ZH[pre.toLowerCase()] ??
      RARE_PREFIX_ZH[preEn.toLowerCase()] ??
      CANONICAL_CHI_TBL_DICT[pre]?.trim() ??
      preEn
    const sufZh =
      RARE_SUFFIX_ZH[suf] ??
      RARE_SUFFIX_ZH[sufEn] ??
      RARE_SUFFIX_ZH[suf.toLowerCase()] ??
      RARE_SUFFIX_ZH[sufEn.toLowerCase()] ??
      CANONICAL_CHI_TBL_DICT[suf]?.trim() ??
      sufEn
    return preZh + sufZh
  }
  return rareName
}

/**
 * Translates Magic Item Name (e.g. "Sturdy Leather Armor of Life" -> "结实之生命的皮甲").
 */
export function translateMagicName(
  magicName: string,
  baseName?: string,
  prefixKey?: string,
  suffixKey?: string,
  baseCode?: string,
): string {
  if (!magicName && !baseName) return ''
  let pre = prefixKey?.trim() || ''
  let suf = suffixKey?.trim() || ''
  let base = baseName?.trim() || ''
  const resolvedBaseCandidate = base ? resolveBaseItemNameEn(base, baseCode) : ''

  if (!pre && !suf && magicName) {
    if (magicName.includes(' of ')) {
      const ofParts = magicName.split(' of ')
      suf = 'of ' + ofParts.slice(1).join(' of ').trim()
      const left = ofParts[0].trim()
      if (resolvedBaseCandidate && left.endsWith(resolvedBaseCandidate)) {
        pre = left.slice(0, left.length - resolvedBaseCandidate.length).trim()
        base = resolvedBaseCandidate
      } else if (base && left.endsWith(base)) {
        pre = left.slice(0, left.length - base.length).trim()
      } else {
        const words = left.split(/\s+/)
        if (words.length > 1) {
          pre = words[0]
          base = words.slice(1).join(' ')
        } else {
          base = left
        }
      }
    } else if (resolvedBaseCandidate && magicName.endsWith(resolvedBaseCandidate)) {
      pre = magicName.slice(0, magicName.length - resolvedBaseCandidate.length).trim()
      base = resolvedBaseCandidate
    } else if (base && magicName.endsWith(base)) {
      pre = magicName.slice(0, magicName.length - base.length).trim()
    } else {
      const words = magicName.split(/\s+/)
      if (words.length > 1) {
        pre = words[0]
        base = words.slice(1).join(' ')
      } else {
        base = magicName
      }
    }
  }

  const preEn = pre ? (CANONICAL_ENG_TBL_DICT[pre] ?? pre).trim() : ''
  const sufEn = suf ? (CANONICAL_ENG_TBL_DICT[suf] ?? suf).trim() : ''
  const preZh = pre
    ? (MAGIC_PREFIX_ZH[pre] ??
      MAGIC_PREFIX_ZH[preEn] ??
      CANONICAL_CHI_TBL_DICT[pre]?.trim() ??
      (preEn.endsWith('之') ? preEn : preEn + '之'))
    : ''
  const sufKey = suf.startsWith('of ') ? suf : 'of ' + suf
  const sufEnKey = sufEn.startsWith('of ') ? sufEn : 'of ' + sufEn
  const sufZh = suf
    ? (MAGIC_SUFFIX_ZH[suf] ??
      MAGIC_SUFFIX_ZH[sufKey] ??
      MAGIC_SUFFIX_ZH[sufEn] ??
      MAGIC_SUFFIX_ZH[sufEnKey] ??
      MAGIC_SUFFIX_ZH[suf.replace(/^of\s+/, '')] ??
      MAGIC_SUFFIX_ZH[sufEn.replace(/^of\s+/, '')] ??
      CANONICAL_CHI_TBL_DICT[suf]?.trim() ??
      (sufEn.endsWith('的') || sufEn.endsWith('之') ? sufEn : sufEn + '的'))
    : ''
  const baseZh = translateItemName(base || magicName, baseCode)

  if (preZh && sufZh) {
    return `${preZh}${sufZh}${baseZh}`
  }
  if (preZh) {
    return `${preZh}${baseZh}`
  }
  if (sufZh) {
    return `${sufZh}${baseZh}`
  }
  return translateItemName(magicName, baseCode)
}

/**
 * Formats property code into Simplified Chinese (or English if locale === 'en').
 */
export function formatPropertyCodeI18n(
  code: string,
  valueOrMin: number,
  minOrMax?: number,
  maxOrPar?: number | string,
  maybePar?: string | number,
  locale: TooltipLocale = getTooltipLocale(),
  charLevel = 1,
): string {
  let value: number
  let min: number
  let max: number
  let par: string | number | undefined

  if (typeof maxOrPar === 'number') {
    value = valueOrMin
    min = minOrMax ?? valueOrMin
    max = maxOrPar
    par = maybePar
  } else if (typeof minOrMax === 'number') {
    if (typeof maxOrPar === 'string') {
      min = valueOrMin
      max = minOrMax
      value = min
      par = maxOrPar
    } else {
      min = valueOrMin
      max = minOrMax
      value = valueOrMin
    }
  } else {
    value = valueOrMin
    min = valueOrMin
    max = valueOrMin
    if (typeof minOrMax === 'string') {
      par = minOrMax
    }
  }

  if (maybePar !== undefined && maybePar !== '') {
    par = maybePar
  }

  const effectiveVal =
    value === 0 && min === 0 && max === 0 && par !== undefined && par !== '' && !Number.isNaN(Number(par))
      ? Number(par)
      : value

  const plusVal = effectiveVal >= 0 ? `+${effectiveVal}` : `${effectiveVal}`

  if (locale === 'en') {
    // Return standard 1.13c English
    return formatPropertyCodeEn(code, value, min, max, par, effectiveVal, plusVal, charLevel)
  }

  // --- Chinese Formatter (locale === 'zh' or 'bilingual') ---
  return formatPropertyCodeZh(code, value, min, max, par, effectiveVal, plusVal, charLevel)
}

function resolveSkillInfoZh(par: string | number | undefined): { name: string; classOnly?: string } {
  if (par === undefined || par === '') {
    return { name: '未知技能' }
  }
  const info = resolveSkillInfo(par)
  const nameZh = translateSkillName(info.name)
  let classOnlyZh: string | undefined
  if (info.classOnly) {
    if (info.classOnly.includes('Amazon')) classOnlyZh = '(限亚马逊使用)'
    else if (info.classOnly.includes('Sorceress')) classOnlyZh = '(限法师使用)'
    else if (info.classOnly.includes('Necromancer')) classOnlyZh = '(限死灵法师使用)'
    else if (info.classOnly.includes('Paladin')) classOnlyZh = '(限圣骑士使用)'
    else if (info.classOnly.includes('Barbarian')) classOnlyZh = '(限野蛮人使用)'
    else if (info.classOnly.includes('Druid')) classOnlyZh = '(限德鲁伊使用)'
    else if (info.classOnly.includes('Assassin')) classOnlyZh = '(限刺客使用)'
    else classOnlyZh = info.classOnly
  }
  return classOnlyZh ? { name: nameZh, classOnly: classOnlyZh } : { name: nameZh }
}

function formatPropertyCodeZh(
  code: string,
  _value: number,
  min: number,
  max: number,
  par: string | number | undefined,
  effectiveVal: number,
  plusVal: string,
  charLevel = 1,
): string {
  switch (code.trim().toLowerCase().replace(/^\*/, '')) {
    // --- Skills & Class Skills ---
    case 'allskills':
      return `${plusVal} 所有技能`
    case 'ama':
      return `${plusVal} 亚马逊技能等级`
    case 'sor':
      return `${plusVal} 法师技能等级`
    case 'nec':
      return `${plusVal} 死灵法师技能等级`
    case 'pal':
      return `${plusVal} 圣骑士技能等级`
    case 'bar':
      return `${plusVal} 野蛮人技能等级`
    case 'dru':
      return `${plusVal} 德鲁伊技能等级`
    case 'ass':
      return `${plusVal} 刺客技能等级`
    case 'randclassskill':
      return `+${effectiveVal || 3} 随机职业技能等级`
    case 'classskills': {
      const clsKey = String(par || '').trim().toLowerCase()
      const clsName = CLASS_SKILL_NAMES_ZH[clsKey] || `${par} 技能等级`
      return `${plusVal} ${clsName}`
    }
    case 'fireskill':
      return `${plusVal} 火焰技能`
    case 'skilltab': {
      const tabId = Number(par)
      if (!Number.isNaN(tabId) && CANONICAL_SKILL_TABS_ZH[tabId]) {
        return `${plusVal} ${CANONICAL_SKILL_TABS_ZH[tabId]}`
      }
      return `${plusVal} ${par ?? '技能系'}`
    }
    case 'skill': {
      const sk = resolveSkillInfoZh(par)
      return `${plusVal} ${sk.name}${sk.classOnly ? ` ${sk.classOnly}` : ''}`
    }
    case 'skill-rand': {
      const slvl = Number(par) || effectiveVal || 3
      const sk = resolveSkillInfoZh(min)
      return `+${slvl} ${sk.name}`
    }
    case 'oskill': {
      const sk = resolveSkillInfoZh(par)
      return `${plusVal} ${sk.name}`
    }
    case 'aura': {
      const sk = resolveSkillInfoZh(par)
      return `赋予等级 ${effectiveVal} ${sk.name} 灵气`
    }

    // --- Procs & Charges ---
    case 'hit-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 5
      const slvl = max || 1
      return `击中时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'att-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 5
      const slvl = max || 1
      return `攻击时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'gethit-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 5
      const slvl = max || 1
      return `受击时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'kill-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 5
      const slvl = max || 1
      return `击杀敌人时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'death-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 100
      const slvl = max || 1
      return `死亡时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'levelup-skill': {
      const sk = resolveSkillInfoZh(par)
      const chance = min || effectiveVal || 100
      const slvl = max || 1
      return `升级时有 ${chance}% 几率施展等级 ${slvl} ${sk.name}`
    }
    case 'charged': {
      const sk = resolveSkillInfoZh(par)
      const slvl = max > 0 ? max : resolveChargedSkillRoll113c(min, max, { skillId: par }).slvl
      return formatChargedSkill(slvl, sk.name, chargedSkillChargesOf(_value, min, slvl), 'zh')
    }

    // --- Attributes & Life / Mana / Stamina ---
    case 'str':
      return `${plusVal} 力量`
    case 'dex':
      return `${plusVal} 敏捷`
    case 'vit':
      return `${plusVal} 体力`
    case 'enr':
      return `${plusVal} 精力`
    case 'all-stats':
      return formatDgrpLine('all-stats', effectiveVal, 'zh')
    case 'hp':
      return `${plusVal} 生命`
    case 'hp%':
      return `提升生命上限 ${effectiveVal}%`
    case 'mana':
      return `${plusVal} 法力`
    case 'mana%':
      return `提升法力上限 ${effectiveVal}%`
    case 'stam':
      return `${plusVal} 体力上限`
    case 'regen-stam':
      return `恢复体力速度 +${effectiveVal}%`
    case 'stamdrain':
      return `减慢体力消耗 ${effectiveVal}%`

    // --- Per Level Scaling ---
    case 'hp/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('hp/lvl'))} 生命 (依角色等级提升)`
    case 'mana/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('mana/lvl'))} 法力 (依角色等级提升)`
    case 'stam/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('stam/lvl'))} 体力上限 (依角色等级提升)`
    case 'regen-stam/lvl':
      return `恢复体力速度 +${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('regen-stam/lvl'))}% (依角色等级提升)`
    case 'str/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('str/lvl'))} 力量 (依角色等级提升)`
    case 'dex/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dex/lvl'))} 敏捷 (依角色等级提升)`
    case 'vit/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('vit/lvl'))} 体力 (依角色等级提升)`
    case 'enr/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('enr/lvl'))} 精力 (依角色等级提升)`
    case 'ac/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('ac/lvl'))} 防御 (依角色等级提升)`
    case 'ac%/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('ac%/lvl'))}% 强化防御 (依角色等级提升)`
    case 'dmg/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg/lvl'))} 最大伤害 (依角色等级提升)`
    case 'dmg%/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg%/lvl'))}% 增强最大伤害 (依角色等级提升)`
    case 'att/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att/lvl'))} 准确率 (依角色等级提升)`
    case 'att%/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att%/lvl'))}% 准确率加成 (依角色等级提升)`
    case 'dmg-cold/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-cold/lvl'))} 冰冻最大伤害 (依角色等级提升)`
    case 'dmg-fire/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-fire/lvl'))} 火焰最大伤害 (依角色等级提升)`
    case 'dmg-ltng/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-ltng/lvl'))} 闪电最大伤害 (依角色等级提升)`
    case 'dmg-pois/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-pois/lvl'))} 毒素最大伤害 (依角色等级提升)`
    case 'dmg-dem/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-dem/lvl'))}% 对恶魔的伤害 (依角色等级提升)`
    case 'dmg-und/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('dmg-und/lvl'))}% 对不死生物的伤害 (依角色等级提升)`
    case 'att-dem/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att-dem/lvl'))} 对恶魔的准确率 (依角色等级提升)`
    case 'att-und/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att-und/lvl'))} 对不死生物的准确率 (依角色等级提升)`
    case 'deadly/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('deadly/lvl'))}% 致命打击 (依角色等级提升)`
    case 'crush/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('crush/lvl'))}% 几率造成压碎打击 (依角色等级提升)`
    case 'wounds/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('wounds/lvl'))}% 几率撕开伤口 (依角色等级提升)`
    case 'kick/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('kick/lvl'))} 踢击伤害 (依角色等级提升)`
    case 'thorns/lvl':
      return `攻击者受到伤害 ${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('thorns/lvl'))} (依角色等级提升)`
    case 'mag%/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('mag%/lvl'))}% 获得魔法装备几率 (依角色等级提升)`
    case 'gold%/lvl':
      return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('gold%/lvl'))}% 从怪物获得额外金钱 (依角色等级提升)`
    case 'res-cold/lvl':
      return `抗寒 +${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('res-cold/lvl'))}% (依角色等级提升)`
    case 'res-fire/lvl':
      return `抗火 +${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('res-fire/lvl'))}% (依角色等级提升)`
    case 'res-ltng/lvl':
      return `抗电 +${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('res-ltng/lvl'))}% (依角色等级提升)`
    case 'res-pois/lvl':
      return `抗毒 +${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('res-pois/lvl'))}% (依角色等级提升)`
    case 'abs-cold/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('abs-cold/lvl'))} 吸收冰冻伤害 (依角色等级提升)`
    case 'abs-fire/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('abs-fire/lvl'))} 吸收火焰伤害 (依角色等级提升)`
    case 'abs-ltng/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('abs-ltng/lvl'))} 吸收闪电伤害 (依角色等级提升)`
    case 'abs-pois/lvl':
      return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('abs-pois/lvl'))} 吸收毒素伤害 (依角色等级提升)`

    // --- Defense & Damage Modifiers ---
    case 'ac':
      return `${plusVal} 防御`
    case 'ac%':
      return `${plusVal}% 强化防御`
    case 'ac-miss':
      return `${plusVal} 对远距离武器的防御`
    case 'ac-hth':
      return `${plusVal} 对近战的防御`
    case 'dmg%':
    case 'damagepercent':
      return `${plusVal}% 增强伤害`
    case 'dmg-max%':
    case 'item_maxdamage_percent':
      return (CANONICAL_CHI_TBL_DICT['ModStr2j'] ?? '增加傷害上限').trim()
    case 'dmg-min%':
    case 'item_mindamage_percent':
      return (CANONICAL_CHI_TBL_DICT['ModStr2k'] ?? '增加傷害底限').trim()
    case 'dmg':
      return `伤害 ${plusVal}`
    case 'dmg-min':
      return `${plusVal} 最小伤害`
    case 'dmg-max':
      return `${plusVal} 最大伤害`
    case 'dmg-norm':
      return physicalPairCombines(min, max) ? formatPhysicalRange(min, max, 'zh') : `${plusVal} 最小伤害`
    case 'dmg-ac':
      return `每次命中 ${plusVal} 怪物防御`
    case 'reduce-ac':
      return `-${Math.abs(effectiveVal)}% 目标防御`
    case 'dmg-demon':
      return `${plusVal}% 对恶魔的伤害`
    case 'dmg-undead':
      return `${plusVal}% 对不死生物的伤害`
    case 'att-demon':
      return `${plusVal} 对恶魔的准确率`
    case 'att-undead':
      return `${plusVal} 对不死生物的准确率`
    case 'demon-heal':
      return `每击杀一个恶魔获得 ${plusVal} 生命`

    // --- Resistances & Max Resistances ---
    case 'res-all':
      return formatDgrpLine('res-all', effectiveVal, 'zh')
    case 'res-all-max':
      return `${plusVal}% 最大所有抗性`
    case 'res-fire':
    case 'fireresist':
      return `抗火 ${plusVal}%`
    case 'res-fire-max':
      return `${plusVal}% 最大抗火`
    case 'res-cold':
    case 'coldresist':
      return `抗寒 ${plusVal}%`
    case 'res-cold-max':
      return `${plusVal}% 最大抗寒`
    case 'res-ltng':
    case 'lightresist':
      return `抗电 ${plusVal}%`
    case 'res-ltng-max':
      return `${plusVal}% 最大抗电`
    case 'res-pois':
    case 'poisonresist':
      return `抗毒 ${plusVal}%`
    case 'res-pois-max':
      return `${plusVal}% 最大抗毒`
    case 'res-pois-len':
      return `毒素持续时间减少 ${Math.abs(effectiveVal)}%`
    case 'extra-fire':
      return `${plusVal}% 火焰技能伤害`
    case 'extra-cold':
      return `${plusVal}% 冰冻技能伤害`
    case 'extra-ltng':
      return `${plusVal}% 闪电技能伤害`
    case 'extra-pois':
      return `${plusVal}% 毒素技能伤害`
    case 'pierce-fire':
      return `-${Math.abs(effectiveVal)}% 敌人火焰抗性`
    case 'pierce-cold':
      return `-${Math.abs(effectiveVal)}% 敌人冰冻抗性`
    case 'pierce-ltng':
      return `-${Math.abs(effectiveVal)}% 敌人闪电抗性`
    case 'pierce-pois':
      return `-${Math.abs(effectiveVal)}% 敌人毒素抗性`

    // --- Absorbs ---
    case 'abs-fire':
      return `${plusVal} 吸收火焰伤害`
    case 'abs-fire%':
      return `吸收火焰伤害 ${effectiveVal}%`
    case 'abs-cold':
      return `${plusVal} 吸收冰冻伤害`
    case 'abs-cold%':
      return `吸收冰冻伤害 ${effectiveVal}%`
    case 'abs-ltng':
      return `${plusVal} 吸收闪电伤害`
    case 'abs-ltng%':
      return `吸收闪电伤害 ${effectiveVal}%`
    case 'abs-mag':
      return `${plusVal} 吸收魔法伤害`
    case 'abs-pois':
      return `${plusVal} 吸收毒素伤害`

    // --- Rates & Speeds ---
    case 'fcr':
    case 'cast1':
    case 'cast2':
    case 'cast3':
      return `${plusVal}% 快速施法速度`
    case 'fhr':
    case 'balance1':
    case 'balance2':
    case 'balance3':
      return `${plusVal}% 快速打击恢复`
    case 'ias':
    case 'swing1':
    case 'swing2':
    case 'swing3':
      return `${plusVal}% 增加攻击速度`
    case 'frw':
    case 'move1':
    case 'move2':
    case 'move3':
      return `${plusVal}% 快速移动/奔跑`
    case 'fbr':
    case 'block1':
    case 'block2':
    case 'block3':
      return `${plusVal}% 快速格挡率`
    case 'block':
      return `${effectiveVal}% 增加格挡几率`

    // --- Leech & Combat ---
    case 'mag%':
      return `${effectiveVal}% 获得魔法装备几率`
    case 'gold%':
      return `${effectiveVal}% 从怪物获得额外金钱`
    case 'lifesteal':
    case 'leech':
      return `每次命中偷取 ${effectiveVal}% 生命`
    case 'manasteal':
      return `每次命中偷取 ${effectiveVal}% 法力`
    case 'crush':
      return `${effectiveVal}% 几率造成压碎打击`
    case 'openwounds':
      return `${effectiveVal}% 几率撕开伤口`
    case 'deadly':
      return `${effectiveVal}% 致命打击`
    case 'dmag':
    case 'red-dmg%':
      return `伤害减少 ${effectiveVal}%`
    case 'dmag-ac':
    case 'red-dmg':
      return `伤害减少 ${effectiveVal}`
    case 'mag-ac':
    case 'red-mag':
      return `魔法伤害减少 ${effectiveVal}`
    case 'dmg-to-mana':
      return `${effectiveVal}% 伤害转化为法力`
    case 'thorns':
      return `攻击者受到伤害 ${effectiveVal}`
    case 'light-thorns':
      return `攻击者受到闪电伤害 ${effectiveVal}`
    case 'mana-kill':
      return `每击杀一个怪物获得 ${plusVal} 法力`
    case 'heal-kill':
    case 'hp-kill':
      return `每击杀一个怪物获得 ${plusVal} 生命`

    // --- Durability, Sockets, Flags ---
    case 'rep-dur': {
      const rate =
        par !== undefined && par !== '' && !Number.isNaN(Number(par)) && Number(par) !== 0
          ? Number(par)
          : effectiveVal
      return formatReplenishDurability(rate, 'zh')
    }
    case 'rep-quant':
      return '自动回复数量'
    case 'ease':
      return `装备需求 ${effectiveVal > 0 ? `+${effectiveVal}` : effectiveVal}%`
    case 'ethereal':
      return '无形 (无法修复)'
    case 'indestruct':
      return '无法破坏'
    case 'sock':
      return `凹槽 (${effectiveVal})`
    case 'stack':
      return '增加堆叠数量'
    case 'dur':
      return `${plusVal} 最大耐久度`
    case 'dur%':
      return `提升最大耐久度 ${effectiveVal}%`
    case 'no-freeze':
    case 'nofreeze':
      return '无法冻结'
    case 'half-freeze':
      return '冻结时间减半'
    case 'noheal':
    case 'no-heal':
      return '防止怪物自愈'
    case 'rip':
      return '消灭的怪物得以安息'
    case 'knock':
      return '击退'
    case 'howl':
      return `击中使怪物逃跑 ${effectiveVal}%`
    case 'stupidity':
    case 'blind':
      return effectiveVal > 1 ? `击中使目标致盲 +${effectiveVal}` : '击中使目标致盲'
    case 'rep-life':
    case 'regen':
      return effectiveVal >= 0 ? `生命恢复 +${effectiveVal}` : `生命流失 ${effectiveVal}`
    case 'regen-mana':
    case 'manaregen':
      return `法力恢复速度 ${effectiveVal}%`
    case 'pierce':
      return effectiveVal > 0 ? `穿刺攻击 (${effectiveVal}%)` : '穿刺攻击'
    case 'ignore-ac':
      return '无视目标防御'
    case 'freeze':
      return effectiveVal > 1 ? `冻结目标 +${effectiveVal}` : '冻结目标'
    case 'slow':
      return `使目标减速 ${effectiveVal}%`
    case 'light':
      return `${plusVal} 光照范围`
    case 'cheap':
      return `降低所有商人价格 ${effectiveVal}%`
    case 'addxp':
      return `${plusVal}% 获得经验值`
    case 'magicarrow':
      return '发射魔法箭'
    case 'explosivearrow':
      return '发射爆炸箭矢或弩箭'
    case 'reanimate': {
      const monId = Number(par)
      const monName = !Number.isNaN(monId) && CANONICAL_REANIMATE_MONSTERS_ZH[monId]
        ? CANONICAL_REANIMATE_MONSTERS_ZH[monId]
        : (par || '复生者')
      return `${effectiveVal}% 几率唤醒为: ${monName}`
    }
    case 'bloody':
      return '额外鲜血'
    case 'fade':
      return '渐隐'
    case 'state':
      return String(par).toLowerCase() === 'monsterset' ? '变身吸血鬼' : '显示灵气'

    // --- Attack Rating & Elemental Damage ---
    case 'att':
      return `${plusVal} 准确率`
    case 'att%':
      return `${effectiveVal}% 准确率加成`
    case 'dmg-fire':
      return formatElementalPair('fire', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'zh')
    case 'fire-min':
      return `${plusVal} 最小火焰伤害`
    case 'fire-max':
      return `${plusVal} 最大火焰伤害`
    case 'dmg-cold':
      return formatElementalPair('cold', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'zh')
    case 'cold-min':
      return `${plusVal} 最小冰冻伤害`
    case 'cold-max':
      return `${plusVal} 最大冰冻伤害`
    case 'cold-len':
      return `冰冻持续时间: ${Math.max(1, Math.round(effectiveVal / 25))} 秒`
    case 'dmg-ltng':
      return formatElementalPair('ltng', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'zh')
    case 'ltng-min':
      return `${plusVal} 最小闪电伤害`
    case 'ltng-max':
      return `${plusVal} 最大闪电伤害`
    case 'dmg-pois':
      return formatPoisonPair(min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, Number(par) || 0, 1, 'zh')
    case 'pois-min':
      return `${plusVal} 最小毒素伤害`
    case 'pois-max':
      return `${plusVal} 最大毒素伤害`
    case 'pois-len':
      return `毒素持续时间: ${Math.max(1, Math.round(effectiveVal / 25))} 秒`
    case 'dmg-mag':
      return formatElementalPair('mag', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'zh')
    case 'dmg-elem':
      return min > 0 && max > min ? `增加 ${min}-${max} 元素伤害` : `增加 ${effectiveVal} 元素伤害`
    default:
      return `${code}: ${plusVal}${par ? ` (${par})` : ''}`
  }
}

function formatPropertyCodeEn(
  code: string,
  _value: number,
  min: number,
  max: number,
  par: string | number | undefined,
  effectiveVal: number,
  plusVal: string,
  charLevel = 1,
): string {
  switch (code.trim().toLowerCase().replace(/^\*/, '')) {
    case 'allskills': return `${plusVal} to All Skills`
    case 'ama': return `${plusVal} to Amazon Skill Levels`
    case 'sor': return `${plusVal} to Sorceress Skill Levels`
    case 'nec': return `${plusVal} to Necromancer Skill Levels`
    case 'pal': return `${plusVal} to Paladin Skill Levels`
    case 'bar': return `${plusVal} to Barbarian Skill Levels`
    case 'dru': return `${plusVal} to Druid Skills`
    case 'ass': return `${plusVal} to Assassin Skills`
    case 'randclassskill': return `+${effectiveVal || 3} to Random Class Skill Levels`
    case 'classskills': return `${plusVal} to ${par ? `${par} ` : ''}Skill Levels`
    case 'fireskill': return `${plusVal} to Fire Skills`
    case 'skilltab': {
      const tabId = Number(par)
      if (!Number.isNaN(tabId) && CANONICAL_SKILL_TABS[tabId]) {
        return `${plusVal} to ${CANONICAL_SKILL_TABS[tabId]}`
      }
      return `${plusVal} to ${par ?? 'Skill Tab'}`
    }
    case 'skill': {
      const sk = resolveSkillInfo(par)
      return `${plusVal} to ${sk.name}${sk.classOnly ? ` ${sk.classOnly}` : ''}`
    }
    case 'skill-rand': {
      const slvl = Number(par) || effectiveVal || 3
      const sk = resolveSkillInfo(min)
      return `+${slvl} to ${sk.name}${sk.classOnly ? ` ${sk.classOnly}` : ' (Sorceress Only)'}`
    }
    case 'oskill': {
      const sk = resolveSkillInfo(par)
      return `${plusVal} to ${sk.name}`
    }
    case 'aura': {
      const sk = resolveSkillInfo(par)
      return `Level ${effectiveVal} ${sk.name} Aura When Equipped`
    }
    case 'hit-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 5}% Chance to cast level ${max || 1} ${sk.name} on striking`
    }
    case 'att-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 5}% Chance to cast level ${max || 1} ${sk.name} on attack`
    }
    case 'gethit-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 5}% Chance to cast level ${max || 1} ${sk.name} when struck`
    }
    case 'kill-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 5}% Chance to cast level ${max || 1} ${sk.name} when you Kill an Enemy`
    }
    case 'death-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 100}% Chance to cast level ${max || 1} ${sk.name} when you Die`
    }
    case 'levelup-skill': {
      const sk = resolveSkillInfo(par)
      return `${min || effectiveVal || 100}% Chance to cast level ${max || 1} ${sk.name} when you Level-Up`
    }
    case 'charged': {
      const sk = resolveSkillInfo(par)
      const slvl = max > 0 ? max : resolveChargedSkillRoll113c(min, max, { skillId: par }).slvl
      return formatChargedSkill(slvl, sk.name, chargedSkillChargesOf(_value, min, slvl), 'en')
    }
    case 'str': return `${plusVal} to Strength`
    case 'dex': return `${plusVal} to Dexterity`
    case 'vit': return `${plusVal} to Vitality`
    case 'enr': return `${plusVal} to Energy`
    case 'all-stats': return formatDgrpLine('all-stats', effectiveVal, 'en')
    case 'hp': return `${plusVal} to Life`
    case 'hp%': return `Increase Maximum Life ${effectiveVal}%`
    case 'mana': return `${plusVal} to Mana`
    case 'mana%': return `Increase Maximum Mana ${effectiveVal}%`
    case 'stam': return `${plusVal} Maximum Stamina`
    case 'regen-stam': return `Heal Stamina Plus ${effectiveVal}%`
    case 'stamdrain': return `${effectiveVal}% Slower Stamina Drain`
    case 'hp/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Life (Based on Character Level)`
    case 'mana/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Mana (Based on Character Level)`
    case 'stam/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Maximum Stamina (Based on Character Level)`
    case 'regen-stam/lvl': return `Heal Stamina Plus +${formatPerLevelVal(effectiveVal, charLevel)}% (Based on Character Level)`
    case 'str/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Strength (Based on Character Level)`
    case 'dex/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Dexterity (Based on Character Level)`
    case 'vit/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Vitality (Based on Character Level)`
    case 'enr/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Energy (Based on Character Level)`
    case 'ac/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Defense (Based on Character Level)`
    case 'ac%/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)}% Enhanced Defense (Based on Character Level)`
    case 'dmg/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Maximum Damage (Based on Character Level)`
    case 'dmg%/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)}% Enhanced Maximum Damage (Based on Character Level)`
    case 'att/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att/lvl'))} to Attack Rating (Based on Character Level)`
    case 'att%/lvl': return `${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att%/lvl'))}% Bonus to Attack Rating (Based on Character Level)`
    case 'dmg-cold/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Maximum Cold Damage (Based on Character Level)`
    case 'dmg-fire/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Maximum Fire Damage (Based on Character Level)`
    case 'dmg-ltng/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Maximum Lightning Damage (Based on Character Level)`
    case 'dmg-pois/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} to Maximum Poison Damage (Based on Character Level)`
    case 'dmg-dem/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)}% Damage to Demons (Based on Character Level)`
    case 'dmg-und/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)}% Damage to Undead (Based on Character Level)`
    case 'att-dem/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att-dem/lvl'))} to Attack Rating against Demons (Based on Character Level)`
    case 'att-und/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel, getPerLevelOpParam('att-und/lvl'))} to Attack Rating against Undead (Based on Character Level)`
    case 'deadly/lvl': return `${formatPerLevelVal(effectiveVal, charLevel)}% Deadly Strike (Based on Character Level)`
    case 'crush/lvl': return `${formatPerLevelVal(effectiveVal, charLevel)}% Chance of Crushing Blow (Based on Character Level)`
    case 'wounds/lvl': return `${formatPerLevelVal(effectiveVal, charLevel)}% Chance of Open Wounds (Based on Character Level)`
    case 'kick/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Kick Damage (Based on Character Level)`
    case 'thorns/lvl': return `Attacker Takes Damage of ${formatPerLevelVal(effectiveVal, charLevel)} (Based on Character Level)`
    case 'mag%/lvl': return `${formatPerLevelVal(effectiveVal, charLevel)}% Better Chance of Getting Magic Items (Based on Character Level)`
    case 'gold%/lvl': return `${formatPerLevelVal(effectiveVal, charLevel)}% Extra Gold from Monsters (Based on Character Level)`
    case 'res-cold/lvl': return `Cold Resist +${formatPerLevelVal(effectiveVal, charLevel)}% (Based on Character Level)`
    case 'res-fire/lvl': return `Fire Resist +${formatPerLevelVal(effectiveVal, charLevel)}% (Based on Character Level)`
    case 'res-ltng/lvl': return `Lightning Resist +${formatPerLevelVal(effectiveVal, charLevel)}% (Based on Character Level)`
    case 'res-pois/lvl': return `Poison Resist +${formatPerLevelVal(effectiveVal, charLevel)}% (Based on Character Level)`
    case 'abs-cold/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Absorbs Cold Damage (Based on Character Level)`
    case 'abs-fire/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Absorbs Fire Damage (Based on Character Level)`
    case 'abs-ltng/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Absorbs Lightning Damage (Based on Character Level)`
    case 'abs-pois/lvl': return `+${formatPerLevelVal(effectiveVal, charLevel)} Absorbs Poison Damage (Based on Character Level)`
    case 'ac': return `${plusVal} Defense`
    case 'ac%': return `${plusVal}% Enhanced Defense`
    case 'ac-miss': return `${plusVal} Defense vs. Missile`
    case 'ac-hth': return `${plusVal} Defense vs. Melee`
    case 'dmg%': case 'damagepercent': return `${plusVal}% Enhanced Damage`
    case 'dmg-max%': case 'item_maxdamage_percent': return (CANONICAL_ENG_TBL_DICT['ModStr2j'] ?? 'Enhanced Maximum Damage').trim()
    case 'dmg-min%': case 'item_mindamage_percent': return (CANONICAL_ENG_TBL_DICT['ModStr2k'] ?? 'Enhanced Minimum Damage').trim()
    case 'dmg': return `Damage ${plusVal}`
    case 'dmg-min': return `${plusVal} to Minimum Damage`
    case 'dmg-max': return `${plusVal} to Maximum Damage`
    case 'dmg-norm': return physicalPairCombines(min, max) ? formatPhysicalRange(min, max, 'en') : `${plusVal} to Minimum Damage`
    case 'dmg-ac': return `${plusVal} to Monster Defense Per Hit`
    case 'reduce-ac': return `-${Math.abs(effectiveVal)}% Target Defense`
    case 'dmg-demon': return `${plusVal}% Damage to Demons`
    case 'dmg-undead': return `${plusVal}% Damage to Undead`
    case 'att-demon': return `${plusVal} to Attack Rating against Demons`
    case 'att-undead': return `${plusVal} to Attack Rating against Undead`
    case 'demon-heal': return `${plusVal} Life after each Demon Kill`
    case 'res-all': return formatDgrpLine('res-all', effectiveVal, 'en')
    case 'res-all-max': return `${plusVal}% to Maximum All Resistances`
    case 'res-fire': case 'fireresist': return `Fire Resist ${plusVal}%`
    case 'res-fire-max': return `${plusVal}% to Maximum Fire Resist`
    case 'res-cold': case 'coldresist': return `Cold Resist ${plusVal}%`
    case 'res-cold-max': return `${plusVal}% to Maximum Cold Resist`
    case 'res-ltng': case 'lightresist': return `Lightning Resist ${plusVal}%`
    case 'res-ltng-max': return `${plusVal}% to Maximum Lightning Resist`
    case 'res-pois': case 'poisonresist': return `Poison Resist ${plusVal}%`
    case 'res-pois-max': return `${plusVal}% to Maximum Poison Resist`
    case 'res-pois-len': return `Poison Length Reduced by ${Math.abs(effectiveVal)}%`
    case 'extra-fire': return `${plusVal}% to Fire Skill Damage`
    case 'extra-cold': return `${plusVal}% to Cold Skill Damage`
    case 'extra-ltng': return `${plusVal}% to Lightning Skill Damage`
    case 'extra-pois': return `${plusVal}% to Poison Skill Damage`
    case 'pierce-fire': return `-${Math.abs(effectiveVal)}% to Enemy Fire Resistance`
    case 'pierce-cold': return `-${Math.abs(effectiveVal)}% to Enemy Cold Resistance`
    case 'pierce-ltng': return `-${Math.abs(effectiveVal)}% to Enemy Lightning Resistance`
    case 'pierce-pois': return `-${Math.abs(effectiveVal)}% to Enemy Poison Resistance`
    case 'abs-fire': return `${plusVal} Fire Absorb`
    case 'abs-fire%': return `Fire Absorb ${effectiveVal}%`
    case 'abs-cold': return `${plusVal} Cold Absorb`
    case 'abs-cold%': return `Cold Absorb ${effectiveVal}%`
    case 'abs-ltng': return `${plusVal} Lightning Absorb`
    case 'abs-ltng%': return `Lightning Absorb ${effectiveVal}%`
    case 'abs-mag': return `${plusVal} Magic Absorb`
    case 'abs-pois': return `${plusVal} Poison Absorb`
    case 'fcr': case 'cast1': case 'cast2': case 'cast3': return `${plusVal}% Faster Cast Rate`
    case 'fhr': case 'balance1': case 'balance2': case 'balance3': return `${plusVal}% Faster Hit Recovery`
    case 'ias': case 'swing1': case 'swing2': case 'swing3': return `${plusVal}% Increased Attack Speed`
    case 'frw': case 'move1': case 'move2': case 'move3': return `${plusVal}% Faster Run/Walk`
    case 'fbr': case 'block1': case 'block2': case 'block3': return `${plusVal}% Faster Block Rate`
    case 'block': return `${effectiveVal}% Increased Chance of Blocking`
    case 'mag%': return `${effectiveVal}% Better Chance of Getting Magic Items`
    case 'gold%': return `${effectiveVal}% Extra Gold from Monsters`
    case 'lifesteal': case 'leech': return `${effectiveVal}% Life stolen per hit`
    case 'manasteal': return `${effectiveVal}% Mana stolen per hit`
    case 'crush': return `${effectiveVal}% Chance of Crushing Blow`
    case 'openwounds': return `${effectiveVal}% Chance of Open Wounds`
    case 'deadly': return `${effectiveVal}% Deadly Strike`
    case 'dmag': case 'red-dmg%': return `Damage Reduced by ${effectiveVal}%`
    case 'dmag-ac': case 'red-dmg': return `Damage Reduced by ${effectiveVal}`
    case 'mag-ac': case 'red-mag': return `Magic Damage Reduced by ${effectiveVal}`
    case 'dmg-to-mana': return `${effectiveVal}% Damage Taken Goes To Mana`
    case 'thorns': return `Attacker Takes Damage of ${effectiveVal}`
    case 'light-thorns': return `Attacker Takes Lightning Damage of ${effectiveVal}`
    case 'mana-kill': return `${plusVal} to Mana after each Kill`
    case 'heal-kill': case 'hp-kill': return `${plusVal} Life after each Kill`
    case 'rep-dur': {
      const rate =
        par !== undefined && par !== '' && !Number.isNaN(Number(par)) && Number(par) !== 0
          ? Number(par)
          : effectiveVal
      return formatReplenishDurability(rate, 'en')
    }
    case 'rep-quant': return 'Replenishes quantity'
    case 'ease': return `Requirements ${effectiveVal > 0 ? `+${effectiveVal}` : effectiveVal}%`
    case 'ethereal': return 'Ethereal (Cannot be Repaired)'
    case 'indestruct': return 'Indestructible'
    case 'sock': return `Socketed (${effectiveVal})`
    case 'stack': return 'Increased Stack Size'
    case 'dur': return `${plusVal} Maximum Durability`
    case 'dur%': return `Increase Maximum Durability ${effectiveVal}%`
    case 'no-freeze': case 'nofreeze': return 'Cannot Be Frozen'
    case 'half-freeze': return 'Half Freeze Duration'
    case 'noheal': case 'no-heal': return 'Prevent Monster Heal'
    case 'rip': return 'Slain Monsters Rest in Peace'
    case 'knock': return 'Knockback'
    case 'howl': return `Hit Causes Monster to Flee ${effectiveVal}%`
    case 'stupidity': case 'blind': return effectiveVal > 1 ? `Hit Blinds Target +${effectiveVal}` : 'Hit Blinds Target'
    case 'rep-life': case 'regen': return effectiveVal >= 0 ? `Replenish Life +${effectiveVal}` : `Drain Life ${effectiveVal}`
    case 'regen-mana': case 'manaregen': return `Regenerate Mana ${effectiveVal}%`
    case 'pierce': return effectiveVal > 0 ? `Piercing Attack (${effectiveVal}%)` : 'Piercing Attack'
    case 'ignore-ac': return "Ignore Target's Defense"
    case 'freeze': return effectiveVal > 1 ? `Freezes target +${effectiveVal}` : 'Freezes target'
    case 'slow': return `Slows Target by ${effectiveVal}%`
    case 'light': return `${plusVal} to Light Radius`
    case 'cheap': return `Reduces all Vendor Prices ${effectiveVal}%`
    case 'addxp': return `${plusVal}% to Experience Gained`
    case 'magicarrow': return 'Fires Magic Arrows'
    case 'explosivearrow': return 'Fires Explosive Arrows or Bolts'
    case 'reanimate': {
      const monId = Number(par)
      const monName = !Number.isNaN(monId) && CANONICAL_REANIMATE_MONSTERS[monId]
        ? CANONICAL_REANIMATE_MONSTERS[monId]
        : (par || 'Returned')
      return `${effectiveVal}% Reanimate as: ${monName}`
    }
    case 'bloody': return 'Extra Blood'
    case 'fade': return 'Fade'
    case 'state': return String(par).toLowerCase() === 'monsterset' ? 'Transforms into Vampire' : 'Display Aura'
    case 'att': return `${plusVal} to Attack Rating`
    case 'att%': return `${effectiveVal}% Bonus to Attack Rating`
    case 'dmg-fire': return formatElementalPair('fire', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'en')
    case 'fire-min': return `${plusVal} to Minimum Fire Damage`
    case 'fire-max': return `${plusVal} to Maximum Fire Damage`
    case 'dmg-cold': return formatElementalPair('cold', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'en')
    case 'cold-min': return `${plusVal} to Minimum Cold Damage`
    case 'cold-max': return `${plusVal} to Maximum Cold Damage`
    case 'cold-len': return `Cold Duration: ${Math.max(1, Math.round(effectiveVal / 25))} Seconds`
    case 'dmg-ltng': return formatElementalPair('ltng', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'en')
    case 'ltng-min': return `${plusVal} to Minimum Lightning Damage`
    case 'ltng-max': return `${plusVal} to Maximum Lightning Damage`
    case 'dmg-pois': return formatPoisonPair(min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, Number(par) || 0, 1, 'en')
    case 'pois-min': return `${plusVal} to Minimum Poison Damage`
    case 'pois-max': return `${plusVal} to Maximum Poison Damage`
    case 'pois-len': return `Poison Duration: ${Math.max(1, Math.round(effectiveVal / 25))} Seconds`
    case 'dmg-mag': return formatElementalPair('mag', min > 0 ? min : effectiveVal, max > 0 ? max : effectiveVal, 'en')
    case 'dmg-elem': return min > 0 && max > min ? `Adds ${min}-${max} Elemental Damage` : `Adds ${effectiveVal} Elemental Damage`
    default: return `${code}: ${plusVal}${par ? ` (${par})` : ''}`
  }
}
