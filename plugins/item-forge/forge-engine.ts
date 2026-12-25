/**
 * Deterministic Diablo II v1.13c Item Forge Engine (`plugins/item-forge/forge-engine.ts`).
 *
 * Pure domain module (zero DOM, zero `Math.random()` — strictly uses `D2Rng`):
 * - Creates editable `ForgeDraft` models from Unique, Set, Runeword, Crafted, or Custom bases.
 * - Enforces authentic 1.13c affix rules (`alvl`, Magic 1P+1S, Rare/Crafted 3P+3S, group mutex,
 *   `rare` flag, `itypes`/`etypes`, class-specific filtering, 1-based RareSuffix/RarePrefix IDs).
 * - Compiles drafts into authentic 1.13c `ItemData` objects with `ItemStatCost` `ValShift`,
 *   bitstream saturation clamping, duplicate `(statId, param)` aggregation, and real round-trip
 *   `encodeItemBitstream` -> `decodeItemBitstream` -> `onlineItemDataToUiInventoryItem` validation.
 */

import { D2Rng } from '../../src/common/rng/d2-rng.ts'
import {
  calculateAlvl,
  NON_RANDOM_RANGE_CODES,
} from '../../src/common/items/affix-generator.ts'
import { isAffixEligible } from '../../src/common/items/affixes.ts'
import { isRareNameEligible } from '../../src/common/items/rare-names.ts'
import {
  encodeChargedSkillValue,
  resolveChargedSkillId113c,
  resolveChargedSkillRoll113c,
} from '../../src/common/items/charged-skill.ts'
import { encodeSkillTabParam, resolveSkillMeta } from '../../src/common/skills/skills-data.ts'
import {
  onlineItemDataToUiInventoryItem,
  rolledPropsToItemStats,
} from '../../src/common/items/item-bridge.ts'
import {
  decodeItemBitstream,
  encodeItemBitstream,
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_RUNEWORD,
  ITEM_FLAG_SOCKETED,
  type ItemData,
  type ItemQuality,
  type ItemStat,
  type SetBonusStatList,
} from '../../src/netproto/index.ts'
import {
  getForgeCatalog,
  type ForgeAffixEntry,
  type ForgeBaseEntry,
  type ForgeCatalog,
  type ForgeCraftedRecipe,
  type ForgeJewelPreset,
} from './forge-catalog.ts'

export type ForgeMode = 'unique' | 'set' | 'runeword' | 'custom'
export type ForgeRollMode = 'max' | 'min' | 'random'
export type ForgePropSource = 'preset' | 'affix' | 'crafted' | 'custom'

export interface ForgePropEntry {
  readonly id: string
  readonly code: string
  readonly param?: number | undefined
  readonly value: number
  readonly min?: number | undefined
  readonly max?: number | undefined
  /** Original preset/affix variable roll bounds when applicable (for Min/Max/Random re-roll). */
  readonly rangeMin?: number | undefined
  readonly rangeMax?: number | undefined
  readonly source: ForgePropSource
  readonly affixId?: number | undefined
}

export interface ForgeSetBonusGroup {
  readonly index: 0 | 1 | 2 | 3 | 4
  readonly props: readonly ForgePropEntry[]
}

export type ForgeSocketFiller =
  | { readonly kind: 'empty' }
  | { readonly kind: 'rune'; readonly code: string }
  | { readonly kind: 'gem'; readonly code: string }
  | {
      readonly kind: 'jewel'
      readonly presetId: string
      readonly quality: 4 | 6
      readonly props: readonly ForgePropEntry[]
    }

export interface ForgeDraft {
  readonly mode: ForgeMode
  readonly baseCode: string
  readonly quality: ItemQuality
  readonly lowQualityType: 0 | 1 | 2 | 3
  readonly ilvl: number
  readonly identified: boolean
  readonly ethereal: boolean
  readonly uniqueItemId?: number | undefined
  readonly setItemId?: number | undefined
  readonly runewordId?: number | undefined
  readonly craftedRecipeId?: string | undefined
  readonly magicPrefixId?: number | undefined
  readonly magicSuffixId?: number | undefined
  readonly rarePrefixIds: readonly number[]
  readonly rareSuffixIds: readonly number[]
  /** 0-based index into RarePrefix.txt (serialized as `sufCount + 1 + index`). */
  readonly rarePrefixNameIdx?: number | undefined
  /** 0-based index into RareSuffix.txt (serialized as `1 + index`). */
  readonly rareSuffixNameIdx?: number | undefined
  /** 1-based AutoMagic.txt row id (0 or undefined = none). */
  readonly autoAffixId?: number | undefined
  readonly defense?: number | undefined
  readonly durability?: number | undefined
  readonly maxDurability?: number | undefined
  readonly quantity?: number | undefined
  readonly goldAmount?: number | undefined
  readonly personalized: boolean
  readonly personalizedName: string
  readonly totalSockets: number
  readonly socketFillers: readonly ForgeSocketFiller[]
  /** Main item props (or `runewordStats` when `mode === 'runeword'`). */
  readonly props: readonly ForgePropEntry[]
  /** Base item own stats when `mode === 'runeword'` (e.g. Superior +15% ED, Paladin shield res, staffmods). */
  readonly baseProps: readonly ForgePropEntry[]
  /** Partial Set item bonuses (`aprops`, green lines) when `quality === 5`. */
  readonly setBonusProps: readonly ForgeSetBonusGroup[]
  readonly dropCount: number
}

export interface AffixCandidateState {
  readonly affix: ForgeAffixEntry
  readonly selected: boolean
  readonly eligibleType: boolean
  readonly eligibleRare: boolean
  readonly eligibleAlvl: boolean
  readonly eligibleClass: boolean
  readonly conflictGroup: number | null
  readonly slotsFull: boolean
  readonly canSelect: boolean
}

export interface AffixPickerState {
  readonly alvl: number
  readonly maxSlots: number
  readonly selectedIds: readonly number[]
  readonly candidates: readonly AffixCandidateState[]
}

export interface CompiledForgeResult {
  readonly ok: boolean
  readonly itemData: Partial<ItemData> & { readonly code: string }
  readonly decodedItem: ItemData | null
  readonly bitstreamBytes: Uint8Array
  readonly previewUiItem: ReturnType<typeof onlineItemDataToUiInventoryItem> | null
  readonly warnings: readonly string[]
  readonly error?: string | undefined
}

const ITEM_FLAG_PERSONALIZED = 0x01000000

const PROC_PROP_CODES = new Set([
  'hit-skill',
  'att-skill',
  'gethit-skill',
  'kill-skill',
  'death-skill',
  'levelup-skill',
])

const RANGE_DAMAGE_PROP_CODES = new Set([
  'dmg-fire',
  'dmg-ltng',
  'dmg-mag',
  'dmg-cold',
  'dmg-pois',
  'dmg-norm',
  'dmg-elem',
  'dmg-throw',
])

const CLASS_CODE_ORDER = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'] as const

const ORMUS_VALID_SKILLS = [
  36, 38, 39, 41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 52, 53, 55, 56, 57, 58, 59,
] as const

const BOOLEAN_STAT_IDS = new Set([81, 98, 108, 115, 117, 118, 152, 153])

let nextPropSeq = 1
function makePropId(prefix = 'p'): string {
  return `${prefix}_${nextPropSeq++}`
}

function rollInt(min: number, max: number, rollMode: ForgeRollMode, rng: D2Rng): number {
  const lo = Math.min(min, max)
  const hi = Math.max(min, max)
  if (lo === hi) return lo
  if (rollMode === 'min') return lo
  if (rollMode === 'max') return hi
  return lo + rng.rand(hi - lo + 1)
}

function resolveNumericParam(
  code: string,
  par: string | number | undefined,
): number | undefined {
  if (par === undefined || par === '') return undefined
  if (typeof par === 'number' && Number.isFinite(par)) return Math.trunc(par)
  const trimmed = String(par).trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  if (Number.isFinite(num)) return Math.trunc(num)
  const lc = code.trim().toLowerCase()
  if (
    lc === 'skill' ||
    lc === 'oskill' ||
    lc === 'aura' ||
    lc === 'charged' ||
    PROC_PROP_CODES.has(lc)
  ) {
    const sid = resolveChargedSkillId113c(trimmed)
    if (sid >= 0) return sid
    const meta = resolveSkillMeta(trimmed)
    if (meta) return meta.id
  }
  return undefined
}

function isPerLevelOrReplenishCode(code: string): boolean {
  const lc = code.toLowerCase()
  return lc.endsWith('/lvl') || lc === 'rep-dur' || lc === 'rep-quant'
}

function convertRawTemplatePropToDraft(
  raw: {
    readonly code: string
    readonly par?: string | number | undefined
    readonly param?: string | number | undefined
    readonly min: number
    readonly max: number
  },
  source: ForgePropSource,
  rollMode: ForgeRollMode,
  rng: D2Rng,
  ilvl: number,
  affixId?: number,
): {
  readonly prop?: ForgePropEntry | undefined
  readonly setEthereal?: boolean | undefined
  readonly addSockets?: number | undefined
} {
  const code = raw.code.trim().toLowerCase()
  if (!code || code.startsWith('*')) return {}
  const rawPar = raw.par ?? raw.param
  const parNum = resolveNumericParam(code, rawPar)

  if (code === 'ethereal') {
    return { setEthereal: true }
  }
  if (code === 'sock') {
    const rolled = Math.max(1, rollInt(raw.min, raw.max, rollMode, rng))
    return { addSockets: rolled }
  }
  if (code === 'skill-rand') {
    // e.g. Ormus' Robes: par=3, min=36, max=60
    const slvl = parNum !== undefined && parNum > 0 ? parNum : 3
    let skillId: number
    if (raw.min === 36 && raw.max === 60) {
      skillId =
        rollMode === 'max'
          ? 59 // Blizzard
          : rollMode === 'min'
            ? 36 // Fire Bolt
            : ORMUS_VALID_SKILLS[rng.rand(ORMUS_VALID_SKILLS.length)]!
    } else {
      skillId = rollInt(raw.min, raw.max, rollMode, rng)
    }
    return {
      prop: {
        id: makePropId(source),
        code: 'skill',
        param: skillId,
        value: slvl,
        min: slvl,
        max: slvl,
        rangeMin: slvl,
        rangeMax: slvl,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (code === 'randclassskill') {
    // e.g. Hellfire Torch: min=0, max=6 -> +3 to random class
    const clsIdx =
      rollMode === 'max'
        ? 3 // Paladin (classic favorite)
        : rollMode === 'min'
          ? 0 // Amazon
          : rollInt(raw.min, raw.max, rollMode, rng)
    const clampedIdx = Math.max(0, Math.min(6, clsIdx))
    const clsCode = CLASS_CODE_ORDER[clampedIdx] ?? 'pal'
    return {
      prop: {
        id: makePropId(source),
        code: clsCode,
        value: 3,
        min: 3,
        max: 3,
        rangeMin: 3,
        rangeMax: 3,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (code === 'charged') {
    const skillId = parNum ?? 54
    const resolved = resolveChargedSkillRoll113c(raw.min, raw.max, { ilvl, skillId })
    return {
      prop: {
        id: makePropId(source),
        code: 'charged',
        param: skillId,
        value: resolved.maxCharges,
        min: resolved.maxCharges,
        max: resolved.slvl,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (PROC_PROP_CODES.has(code)) {
    const skillId = parNum ?? 42
    const chance = Math.max(1, Math.trunc(raw.min || 5))
    const slvl = Math.max(1, Math.trunc(raw.max || 1))
    return {
      prop: {
        id: makePropId(source),
        code,
        param: skillId,
        value: chance,
        min: chance,
        max: slvl,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (RANGE_DAMAGE_PROP_CODES.has(code)) {
    const dMin = Math.trunc(raw.min)
    const dMax = Math.max(dMin, Math.trunc(raw.max))
    const extraParam =
      code === 'dmg-cold' || code === 'dmg-elem'
        ? parNum ?? 50
        : code === 'dmg-pois'
          ? parNum ?? 75
          : undefined
    return {
      prop: {
        id: makePropId(source),
        code,
        ...(extraParam !== undefined ? { param: extraParam } : {}),
        value: dMin,
        min: dMin,
        max: dMax,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (code.endsWith('/time')) {
    return {
      prop: {
        id: makePropId(source),
        code,
        param: parNum ?? 0,
        value: Math.trunc(raw.min),
        min: Math.trunc(raw.min),
        max: Math.trunc(raw.max),
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }
  if (isPerLevelOrReplenishCode(code)) {
    const lo = raw.min === 0 && raw.max === 0 && parNum !== undefined ? parNum : Math.min(raw.min, raw.max)
    const hi = raw.min === 0 && raw.max === 0 && parNum !== undefined ? parNum : Math.max(raw.min, raw.max)
    const rolled = rollInt(lo, hi, rollMode, rng)
    return {
      prop: {
        id: makePropId(source),
        code,
        value: rolled,
        min: rolled,
        max: rolled,
        rangeMin: lo,
        rangeMax: hi,
        source,
        ...(affixId !== undefined ? { affixId } : {}),
      },
    }
  }

  const lo = Math.min(raw.min, raw.max)
  const hi = Math.max(raw.min, raw.max)
  const rolled = rollInt(lo, hi, rollMode, rng)
  return {
    prop: {
      id: makePropId(source),
      code,
      ...(parNum !== undefined ? { param: parNum } : {}),
      value: rolled,
      min: rolled,
      max: rolled,
      rangeMin: lo,
      rangeMax: hi,
      source,
      ...(affixId !== undefined ? { affixId } : {}),
    },
  }
}

function defaultDefenseForBase(
  base: ForgeBaseEntry | undefined,
  hasAcPct: boolean,
  ethereal: boolean,
  rollMode: ForgeRollMode,
  rng: D2Rng,
): number | undefined {
  if (!base || base.kind !== 'armor') return undefined
  let def: number
  if (hasAcPct) {
    def = base.maxac + 1
  } else {
    def = rollInt(base.minac, base.maxac, rollMode, rng)
  }
  if (ethereal) {
    def = Math.floor(def * 1.5)
  }
  return Math.max(1, def)
}

function defaultDurabilityForBase(
  base: ForgeBaseEntry | undefined,
  ethereal: boolean,
  hasIndestructible: boolean,
  durPctBonus: number,
  durFlatBonus: number,
): { readonly durability: number; readonly maxDurability: number } | undefined {
  if (!base || base.kind === 'misc' || base.noDurability || base.durability <= 0) {
    return undefined
  }
  if (hasIndestructible) {
    return { durability: 0, maxDurability: 0 }
  }
  let maxDur = base.durability
  if (ethereal) {
    maxDur = Math.floor(maxDur / 2) + 1
  }
  if (durPctBonus !== 0) {
    maxDur = Math.max(1, maxDur + Math.floor((maxDur * durPctBonus) / 100))
  }
  if (durFlatBonus !== 0) {
    maxDur = Math.max(1, maxDur + durFlatBonus)
  }
  maxDur = Math.min(255, Math.max(1, maxDur))
  return { durability: maxDur, maxDurability: maxDur }
}

function pickDefaultRareNames(
  catalog: ForgeCatalog,
  base: ForgeBaseEntry | undefined,
  rng: D2Rng,
): { readonly prefixIdx: number; readonly suffixIdx: number } {
  const type = base?.type ?? ''
  const eligiblePre = type
    ? catalog.rarePrefixes.filter((e) => isRareNameEligible(e.raw, type, catalog.dropTables.isA))
    : catalog.rarePrefixes
  const eligibleSuf = type
    ? catalog.rareSuffixes.filter((e) => isRareNameEligible(e.raw, type, catalog.dropTables.isA))
    : catalog.rareSuffixes
  const prePool = eligiblePre.length > 0 ? eligiblePre : catalog.rarePrefixes
  const sufPool = eligibleSuf.length > 0 ? eligibleSuf : catalog.rareSuffixes
  const pre = prePool[rng.rand(prePool.length)] ?? catalog.rarePrefixes[0]!
  const suf = sufPool[rng.rand(sufPool.length)] ?? catalog.rareSuffixes[0]!
  return { prefixIdx: pre.index, suffixIdx: suf.index }
}

function resizeSocketFillers(
  existing: readonly ForgeSocketFiller[],
  totalSockets: number,
): ForgeSocketFiller[] {
  const n = Math.max(0, Math.min(6, Math.trunc(totalSockets)))
  const out: ForgeSocketFiller[] = []
  for (let i = 0; i < n; i++) {
    out.push(existing[i] ?? { kind: 'empty' })
  }
  return out
}

export function createPresetUniqueDraft(
  uniqueId: number,
  rollMode: ForgeRollMode = 'max',
  seed = 0x1337c0de,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const uniq = catalog.uniquesById.get(uniqueId) ?? catalog.uniques.find((u) => u.enabled) ?? catalog.uniques[0]!
  const base = catalog.basesByCode.get(uniq.baseCode)
  const rng = new D2Rng(seed ^ (uniqueId * 2654435761))
  const ilvl = Math.max(uniq.lvl || 1, Math.min(99, Math.max(85, uniq.lvl)))

  let ethereal = false
  let totalSockets = 0
  const props: ForgePropEntry[] = []

  for (const rawProp of uniq.props) {
    const converted = convertRawTemplatePropToDraft(rawProp, 'preset', rollMode, rng, ilvl)
    if (converted.setEthereal) ethereal = true
    if (converted.addSockets !== undefined) {
      totalSockets = Math.max(totalSockets, converted.addSockets)
    }
    if (converted.prop) {
      props.push(converted.prop)
    }
  }
  if (base && totalSockets > base.maxSockets && base.maxSockets > 0) {
    totalSockets = base.maxSockets
  }

  const hasAcPct = props.some((p) => p.code === 'ac%' && p.value > 0)
  const hasIndest = props.some((p) => p.code === 'indestruct' && p.value > 0)
  const durPct = props.filter((p) => p.code === 'dur%').reduce((acc, p) => acc + p.value, 0)
  const durFlat = props.filter((p) => p.code === 'dur').reduce((acc, p) => acc + p.value, 0)
  const defense = defaultDefenseForBase(base, hasAcPct, ethereal, rollMode, rng)
  const dur = defaultDurabilityForBase(base, ethereal, hasIndest, durPct, durFlat)
  const stackBonus = props.filter((p) => p.code === 'stack').reduce((acc, p) => acc + p.value, 0)
  const quantity = base?.stackable ? Math.min(511, base.maxStack + stackBonus) : undefined

  return {
    mode: 'unique',
    baseCode: uniq.baseCode,
    quality: 7,
    lowQualityType: 0,
    ilvl,
    identified: true,
    ethereal,
    uniqueItemId: uniq.id,
    rarePrefixIds: [],
    rareSuffixIds: [],
    ...(defense !== undefined ? { defense } : {}),
    ...(dur ? { durability: dur.durability, maxDurability: dur.maxDurability } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
    personalized: false,
    personalizedName: '',
    totalSockets,
    socketFillers: resizeSocketFillers([], totalSockets),
    props,
    baseProps: [],
    setBonusProps: [],
    dropCount: 1,
  }
}

export function createPresetSetItemDraft(
  setItemId: number,
  rollMode: ForgeRollMode = 'max',
  seed = 0x2468ace1,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const si = catalog.setItemsById.get(setItemId) ?? catalog.setItems[0]!
  const base = catalog.basesByCode.get(si.baseCode)
  const rng = new D2Rng(seed ^ (setItemId * 2246822519))
  const ilvl = Math.max(si.lvl || 1, Math.min(99, Math.max(85, si.lvl)))

  let totalSockets = 0
  const props: ForgePropEntry[] = []
  for (const rawProp of si.props) {
    const converted = convertRawTemplatePropToDraft(rawProp, 'preset', rollMode, rng, ilvl)
    if (converted.addSockets !== undefined) {
      totalSockets = Math.max(totalSockets, converted.addSockets)
    }
    if (converted.prop) {
      props.push(converted.prop)
    }
  }
  if (base && totalSockets > base.maxSockets && base.maxSockets > 0) {
    totalSockets = base.maxSockets
  }

  // Group partial set bonuses (aprops) by threshold (1..5 -> index 0..4)
  const byIndex = new Map<0 | 1 | 2 | 3 | 4, ForgePropEntry[]>()
  for (const ap of si.aprops) {
    const idx = Math.max(0, Math.min(4, (ap.threshold || 1) - 1)) as 0 | 1 | 2 | 3 | 4
    const converted = convertRawTemplatePropToDraft(ap, 'preset', rollMode, rng, ilvl)
    if (converted.prop) {
      const list = byIndex.get(idx) ?? []
      list.push(converted.prop)
      byIndex.set(idx, list)
    }
  }
  const setBonusProps: ForgeSetBonusGroup[] = [...byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, groupProps]) => ({ index, props: groupProps }))

  const hasAcPct = props.some((p) => p.code === 'ac%' && p.value > 0)
  const hasIndest = props.some((p) => p.code === 'indestruct' && p.value > 0)
  const durPct = props.filter((p) => p.code === 'dur%').reduce((acc, p) => acc + p.value, 0)
  const durFlat = props.filter((p) => p.code === 'dur').reduce((acc, p) => acc + p.value, 0)
  const defense = defaultDefenseForBase(base, hasAcPct, false, rollMode, rng)
  const dur = defaultDurabilityForBase(base, false, hasIndest, durPct, durFlat)

  return {
    mode: 'set',
    baseCode: si.baseCode,
    quality: 5,
    lowQualityType: 0,
    ilvl,
    identified: true,
    ethereal: false,
    setItemId: si.id,
    rarePrefixIds: [],
    rareSuffixIds: [],
    ...(defense !== undefined ? { defense } : {}),
    ...(dur ? { durability: dur.durability, maxDurability: dur.maxDurability } : {}),
    personalized: false,
    personalizedName: '',
    totalSockets,
    socketFillers: resizeSocketFillers([], totalSockets),
    props,
    baseProps: [],
    setBonusProps,
    dropCount: 1,
  }
}

export function createFullSetDrafts(
  setIndex: string,
  rollMode: ForgeRollMode = 'max',
  seed = 0x51a7beef,
): ForgeDraft[] {
  const catalog = getForgeCatalog()
  const setDef = catalog.sets.find(
    (s) => s.index.trim().toLowerCase() === setIndex.trim().toLowerCase(),
  )
  if (!setDef) return []
  return setDef.items.map((item, idx) =>
    createPresetSetItemDraft(item.id, rollMode, (seed + idx * 97) >>> 0),
  )
}

export function createPresetRunewordDraft(
  runewordId: number,
  overrideBaseCode?: string,
  rollMode: ForgeRollMode = 'max',
  seed = 0x7a5c9103,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const rw =
    catalog.runewordsById.get(runewordId) ??
    catalog.runewordsById.get(33) ?? // Enigma
    catalog.runewords[0]!
  const baseCode =
    overrideBaseCode && rw.validBaseCodes.includes(overrideBaseCode)
      ? overrideBaseCode
      : rw.recommendedBaseCode || catalog.bases[0]!.code
  const base = catalog.basesByCode.get(baseCode)
  const rng = new D2Rng(seed ^ (rw.id * 1597334677))
  const ilvl = 85

  const props: ForgePropEntry[] = []
  for (const rawProp of rw.properties) {
    // 1.13c Runes.txt quirk: ignore `ethereal` in runeword T1Code (e.g. Famine) — host ethereality is a base toggle.
    if (rawProp.code.trim().toLowerCase() === 'ethereal') continue
    const converted = convertRawTemplatePropToDraft(rawProp, 'preset', rollMode, rng, ilvl)
    if (converted.prop) {
      props.push(converted.prop)
    }
  }

  const socketFillers: ForgeSocketFiller[] = rw.runes.map((runeCode) => ({
    kind: 'rune',
    code: runeCode.toLowerCase(),
  }))
  const hasIndest = props.some((p) => p.code === 'indestruct' && p.value > 0)
  const defense = defaultDefenseForBase(base, false, false, rollMode, rng)
  const dur = defaultDurabilityForBase(base, false, hasIndest, 0, 0)

  return {
    mode: 'runeword',
    baseCode,
    quality: 2,
    lowQualityType: 0,
    ilvl,
    identified: true,
    ethereal: false,
    runewordId: rw.id,
    rarePrefixIds: [],
    rareSuffixIds: [],
    ...(defense !== undefined ? { defense } : {}),
    ...(dur ? { durability: dur.durability, maxDurability: dur.maxDurability } : {}),
    personalized: false,
    personalizedName: '',
    totalSockets: rw.runes.length,
    socketFillers,
    props,
    baseProps: [],
    setBonusProps: [],
    dropCount: 1,
  }
}

export function createCustomBaseDraft(
  baseCode: string,
  quality: ItemQuality = 6,
  ilvl = 85,
  seed = 0x3c6ef372,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(baseCode) ?? catalog.bases[0]!
  const rng = new D2Rng(seed)
  const effectiveQuality: ItemQuality = base.compactSave ? 2 : quality
  const rareNames =
    effectiveQuality === 6 || effectiveQuality === 8
      ? pickDefaultRareNames(catalog, base, rng)
      : undefined
  const defense = defaultDefenseForBase(base, false, false, 'max', rng)
  const dur = defaultDurabilityForBase(base, false, false, 0, 0)
  const quantity = base.isTome
    ? 20
    : base.stackable
      ? base.maxStack
      : undefined

  return {
    mode: 'custom',
    baseCode: base.code,
    quality: effectiveQuality,
    lowQualityType: 0,
    ilvl: Math.max(1, Math.min(99, Math.trunc(ilvl))),
    identified: true,
    ethereal: false,
    rarePrefixIds: [],
    rareSuffixIds: [],
    ...(rareNames
      ? { rarePrefixNameIdx: rareNames.prefixIdx, rareSuffixNameIdx: rareNames.suffixIdx }
      : {}),
    ...(defense !== undefined ? { defense } : {}),
    ...(dur ? { durability: dur.durability, maxDurability: dur.maxDurability } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
    ...(base.isGold ? { goldAmount: 50000 } : {}),
    personalized: false,
    personalizedName: '',
    totalSockets: 0,
    socketFillers: [],
    props: [],
    baseProps: [],
    setBonusProps: [],
    dropCount: 1,
  }
}

export function rollDraftVariableProps(
  draft: ForgeDraft,
  rollMode: ForgeRollMode,
  seed = 0x9e3779b9,
): ForgeDraft {
  const rng = new D2Rng(seed)
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode)

  const rerollList = (list: readonly ForgePropEntry[]): ForgePropEntry[] =>
    list.map((p) => {
      if (p.rangeMin === undefined || p.rangeMax === undefined || p.rangeMin === p.rangeMax) {
        return p
      }
      const nextVal = rollInt(p.rangeMin, p.rangeMax, rollMode, rng)
      return { ...p, value: nextVal, min: nextVal, max: nextVal }
    })

  const nextProps = rerollList(draft.props)
  const nextBaseProps = rerollList(draft.baseProps)
  const nextSetBonusProps = draft.setBonusProps.map((g) => ({
    index: g.index,
    props: rerollList(g.props),
  }))

  let nextDefense = draft.defense
  if (base?.kind === 'armor') {
    const hasAcPct =
      nextProps.some((p) => p.code === 'ac%' && p.value > 0) ||
      nextBaseProps.some((p) => p.code === 'ac%' && p.value > 0)
    nextDefense = defaultDefenseForBase(base, hasAcPct, draft.ethereal, rollMode, rng)
  }

  return {
    ...draft,
    props: nextProps,
    baseProps: nextBaseProps,
    setBonusProps: nextSetBonusProps,
    ...(nextDefense !== undefined ? { defense: nextDefense } : {}),
  }
}

export function applyCraftedRecipe(
  draft: ForgeDraft,
  recipeId: string | undefined,
  rollMode: ForgeRollMode = 'max',
  seed = 0x6a09e667,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const nonCraftedProps = draft.props.filter((p) => p.source !== 'crafted')
  if (!recipeId) {
    return {
      ...draft,
      craftedRecipeId: undefined,
      props: nonCraftedProps,
    }
  }
  const recipe: ForgeCraftedRecipe | undefined = catalog.craftedRecipes.find((r) => r.id === recipeId)
  if (!recipe) return draft

  const rng = new D2Rng(seed)
  const currentBase = catalog.basesByCode.get(draft.baseCode)
  const matchesTarget =
    currentBase !== undefined &&
    catalog.dropTables.isA(currentBase.type, recipe.targetType)
  const nextBaseCode = matchesTarget ? draft.baseCode : recipe.defaultBaseCode
  const nextBase = catalog.basesByCode.get(nextBaseCode)
  const rareNames =
    draft.rarePrefixNameIdx !== undefined && draft.rareSuffixNameIdx !== undefined
      ? { prefixIdx: draft.rarePrefixNameIdx, suffixIdx: draft.rareSuffixNameIdx }
      : pickDefaultRareNames(catalog, nextBase, rng)

  const craftedProps: ForgePropEntry[] = []
  for (const fp of recipe.fixedProps) {
    const converted = convertRawTemplatePropToDraft(fp, 'crafted', rollMode, rng, draft.ilvl)
    if (converted.prop) craftedProps.push(converted.prop)
  }

  const nextDefense = defaultDefenseForBase(nextBase, false, draft.ethereal, rollMode, rng)
  const nextDur = defaultDurabilityForBase(nextBase, draft.ethereal, false, 0, 0)

  return {
    ...draft,
    mode: 'custom',
    baseCode: nextBaseCode,
    quality: 8,
    craftedRecipeId: recipe.id,
    rarePrefixNameIdx: rareNames.prefixIdx,
    rareSuffixNameIdx: rareNames.suffixIdx,
    ...(nextDefense !== undefined ? { defense: nextDefense } : { defense: undefined }),
    ...(nextDur ? { durability: nextDur.durability, maxDurability: nextDur.maxDurability } : {}),
    props: [...craftedProps, ...nonCraftedProps],
  }
}

export function randomizeDraftRareName(draft: ForgeDraft, seed: number): ForgeDraft {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode)
  const rng = new D2Rng(seed)
  const picked = pickDefaultRareNames(catalog, base, rng)
  return {
    ...draft,
    rarePrefixNameIdx: picked.prefixIdx,
    rareSuffixNameIdx: picked.suffixIdx,
  }
}

export function computeDraftAlvl(draft: ForgeDraft): number {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode)
  if (!base) return Math.max(1, Math.min(99, draft.ilvl))
  return calculateAlvl(draft.ilvl, base.qlvl, base.magicLvl)
}

export function getAffixPickerState(
  draft: ForgeDraft,
  isPrefix: boolean,
  ignoreAlvl = false,
): AffixPickerState {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode)
  const alvl = computeDraftAlvl(draft)
  const isMagic = draft.quality === 4
  const isRareOrCraft = draft.quality === 6 || draft.quality === 8
  const maxSlots = isMagic ? 1 : isRareOrCraft ? 3 : 0

  const selectedIds: number[] = isMagic
    ? (isPrefix ? (draft.magicPrefixId ? [draft.magicPrefixId] : []) : (draft.magicSuffixId ? [draft.magicSuffixId] : []))
    : isRareOrCraft
      ? [...(isPrefix ? draft.rarePrefixIds : draft.rareSuffixIds)]
      : []

  const selectedSet = new Set(selectedIds)
  const list = isPrefix ? catalog.prefixes : catalog.suffixes
  const lookupMap = isPrefix ? catalog.prefixesById : catalog.suffixesById

  const usedGroups = new Set<number>()
  for (const id of selectedIds) {
    const aff = lookupMap.get(id)
    if (aff && aff.group > 0) usedGroups.add(aff.group)
  }

  const itemType = base?.type ?? ''
  const itemClass = base?.reqClass ?? ''
  const isA = catalog.dropTables.isA

  const candidates: AffixCandidateState[] = []
  for (const entry of list) {
    if (!entry.spawnable) continue
    const aff = entry.raw
    const eligibleType =
      Boolean(itemType) &&
      aff.itypes.length > 0 &&
      aff.itypes.some((it) => isA(itemType, it)) &&
      !aff.etypes.some((et) => isA(itemType, et))
    if (!eligibleType) continue

    const reqClass = aff.classspecific?.trim().toLowerCase() ?? ''
    const eligibleClass = !reqClass || reqClass === itemClass.toLowerCase()
    if (!eligibleClass) continue

    const eligibleRare = !isRareOrCraft || entry.rare
    if (!eligibleRare) continue

    const eligibleAlvl =
      ignoreAlvl ||
      (entry.level <= alvl && (entry.maxlevel === 0 || alvl <= entry.maxlevel))

    const selected = selectedSet.has(entry.id)
    const conflictGroup = !selected && entry.group > 0 && usedGroups.has(entry.group) ? entry.group : null
    const slotsFull = !selected && selectedIds.length >= maxSlots
    const canSelect = selected || (eligibleAlvl && conflictGroup === null && !slotsFull && maxSlots > 0)

    candidates.push({
      affix: entry,
      selected,
      eligibleType,
      eligibleRare,
      eligibleAlvl,
      eligibleClass,
      conflictGroup,
      slotsFull,
      canSelect,
    })
  }

  return {
    alvl,
    maxSlots,
    selectedIds,
    candidates,
  }
}

function rebuildAffixProps(
  draft: ForgeDraft,
  rollMode: ForgeRollMode,
  rng: D2Rng,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const nonAffixProps = draft.props.filter((p) => p.source !== 'affix')
  const existingByAffix = new Map<number, ForgePropEntry[]>()
  for (const p of draft.props) {
    if (p.source === 'affix' && p.affixId !== undefined) {
      const list = existingByAffix.get(p.affixId) ?? []
      list.push(p)
      existingByAffix.set(p.affixId, list)
    }
  }

  const affixIds: Array<{ readonly id: number; readonly isPrefix: boolean }> = []
  if (draft.quality === 4) {
    if (draft.magicPrefixId) affixIds.push({ id: draft.magicPrefixId, isPrefix: true })
    if (draft.magicSuffixId) affixIds.push({ id: draft.magicSuffixId, isPrefix: false })
  } else if (draft.quality === 6 || draft.quality === 8) {
    for (const id of draft.rarePrefixIds) affixIds.push({ id, isPrefix: true })
    for (const id of draft.rareSuffixIds) affixIds.push({ id, isPrefix: false })
  }

  const nextAffixProps: ForgePropEntry[] = []
  let affixSockets = 0
  for (const { id, isPrefix } of affixIds) {
    const prev = existingByAffix.get(id)
    if (prev && prev.length > 0) {
      nextAffixProps.push(...prev)
      continue
    }
    const entry = isPrefix ? catalog.prefixesById.get(id) : catalog.suffixesById.get(id)
    if (!entry) continue
    for (const mod of entry.raw.mods) {
      const converted = convertRawTemplatePropToDraft(
        { code: mod.code, param: mod.param, min: mod.min, max: mod.max },
        'affix',
        rollMode,
        rng,
        draft.ilvl,
        id,
      )
      if (converted.addSockets !== undefined) {
        affixSockets = Math.max(affixSockets, converted.addSockets)
      }
      if (converted.prop) nextAffixProps.push(converted.prop)
    }
  }

  const base = catalog.basesByCode.get(draft.baseCode)
  let totalSockets = draft.totalSockets
  if (affixSockets > 0) {
    const cap = base && base.maxSockets > 0 ? base.maxSockets : 6
    totalSockets = Math.min(cap, Math.max(totalSockets, affixSockets))
  }

  return {
    ...draft,
    totalSockets,
    socketFillers: resizeSocketFillers(draft.socketFillers, totalSockets),
    props: [...nextAffixProps, ...nonAffixProps],
  }
}

export function toggleDraftAffix(
  draft: ForgeDraft,
  isPrefix: boolean,
  affixId: number,
  rollMode: ForgeRollMode = 'max',
  seed = 0x4b1d2e3f,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const rng = new D2Rng(seed ^ affixId)

  if (draft.quality === 4) {
    const current = isPrefix ? draft.magicPrefixId : draft.magicSuffixId
    const nextVal = current === affixId ? undefined : affixId
    const updated: ForgeDraft = isPrefix
      ? { ...draft, magicPrefixId: nextVal }
      : { ...draft, magicSuffixId: nextVal }
    return rebuildAffixProps(updated, rollMode, rng)
  }

  if (draft.quality === 6 || draft.quality === 8) {
    const current = isPrefix ? [...draft.rarePrefixIds] : [...draft.rareSuffixIds]
    const idx = current.indexOf(affixId)
    if (idx !== -1) {
      current.splice(idx, 1)
    } else {
      if (current.length >= 3) return draft
      const lookup = isPrefix ? catalog.prefixesById : catalog.suffixesById
      const target = lookup.get(affixId)
      if (!target) return draft
      // Enforce 1.13c group exclusivity
      if (
        target.group > 0 &&
        current.some((cid) => lookup.get(cid)?.group === target.group)
      ) {
        return draft
      }
      current.push(affixId)
    }
    const updated: ForgeDraft = isPrefix
      ? { ...draft, rarePrefixIds: current }
      : { ...draft, rareSuffixIds: current }
    return rebuildAffixProps(updated, rollMode, rng)
  }

  return draft
}

export function clearDraftAffixes(draft: ForgeDraft): ForgeDraft {
  return {
    ...draft,
    magicPrefixId: undefined,
    magicSuffixId: undefined,
    rarePrefixIds: [],
    rareSuffixIds: [],
    props: draft.props.filter((p) => p.source !== 'affix'),
  }
}

export function rollRandomAffixesForDraft(
  draft: ForgeDraft,
  rollMode: ForgeRollMode = 'random',
  seed = 0x85ebca6b,
): ForgeDraft {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode)
  if (!base || base.compactSave) return draft
  const rng = new D2Rng(seed)
  const alvl = computeDraftAlvl(draft)
  const isMagic = draft.quality === 4
  const isRareOrCraft = draft.quality === 6 || draft.quality === 8
  if (!isMagic && !isRareOrCraft) return draft

  const eligiblePre = catalog.prefixes.filter((e) =>
    isAffixEligible(e.raw, base.type, catalog.dropTables.isA, {
      alvl,
      isRare: isRareOrCraft,
      itemClass: base.reqClass ?? '',
    }),
  )
  const eligibleSuf = catalog.suffixes.filter((e) =>
    isAffixEligible(e.raw, base.type, catalog.dropTables.isA, {
      alvl,
      isRare: isRareOrCraft,
      itemClass: base.reqClass ?? '',
    }),
  )

  const pickDistinctGroups = (
    pool: readonly ForgeAffixEntry[],
    count: number,
  ): number[] => {
    const picked: number[] = []
    const usedGroups = new Set<number>()
    let remaining = [...pool]
    for (let i = 0; i < count && remaining.length > 0; i++) {
      const idx = rng.rand(remaining.length)
      const chosen = remaining[idx]!
      picked.push(chosen.id)
      if (chosen.group > 0) usedGroups.add(chosen.group)
      remaining = remaining.filter(
        (cand) => cand.id !== chosen.id && (cand.group === 0 || !usedGroups.has(cand.group)),
      )
    }
    return picked
  }

  let next = clearDraftAffixes(draft)
  if (isMagic) {
    const pre = pickDistinctGroups(eligiblePre, 1)[0]
    const suf = pickDistinctGroups(eligibleSuf, 1)[0]
    next = { ...next, magicPrefixId: pre, magicSuffixId: suf }
  } else {
    const targetPre = draft.quality === 8 ? 2 : 3
    const targetSuf = draft.quality === 8 ? 2 : 3
    const preIds = pickDistinctGroups(eligiblePre, targetPre)
    const sufIds = pickDistinctGroups(eligibleSuf, targetSuf)
    const names = pickDefaultRareNames(catalog, base, rng)
    next = {
      ...next,
      rarePrefixIds: preIds,
      rareSuffixIds: sufIds,
      rarePrefixNameIdx: names.prefixIdx,
      rareSuffixNameIdx: names.suffixIdx,
    }
  }
  return rebuildAffixProps(next, rollMode, rng)
}

export function createPropEntryFromSpecCode(code: string): ForgePropEntry {
  const catalog = getForgeCatalog()
  const spec = catalog.propertyByCode.get(code.trim().toLowerCase())
  if (!spec) {
    return {
      id: makePropId('custom'),
      code: code.trim().toLowerCase(),
      value: 1,
      min: 1,
      max: 1,
      source: 'custom',
    }
  }
  return {
    id: makePropId('custom'),
    code: spec.code,
    ...(spec.defaultParam !== undefined ? { param: spec.defaultParam } : {}),
    value: spec.defaultVal,
    min: spec.defaultMin ?? spec.defaultVal,
    max: spec.defaultMax ?? spec.defaultVal,
    source: 'custom',
  }
}

export function createJewelFillerFromPreset(presetId: string): ForgeSocketFiller {
  const catalog = getForgeCatalog()
  const preset: ForgeJewelPreset =
    catalog.jewelPresets.find((p) => p.id === presetId) ?? catalog.jewelPresets[0]!
  return {
    kind: 'jewel',
    presetId: preset.id,
    quality: preset.quality,
    props: preset.props.map((p) => ({
      id: makePropId('jwl'),
      code: p.code,
      ...(p.param !== undefined ? { param: p.param } : {}),
      value: p.value,
      min: p.min ?? p.value,
      max: p.max ?? p.value,
      source: 'custom',
    })),
  }
}

function compilePropListToItemStats(
  props: readonly ForgePropEntry[],
  base: ForgeBaseEntry | undefined,
  catalog: ForgeCatalog,
  warnings: Set<string>,
): ItemStat[] {
  const rawStats: ItemStat[] = []

  for (const p of props) {
    const code = p.code.trim().toLowerCase()
    if (!code || code.startsWith('*') || code === 'ethereal' || code === 'sock') continue

    // Replenish durability (252) & replenish quantity (253) have SaveParamBits=0; store rate in `value`.
    if (code === 'rep-dur') {
      const rate = Math.trunc(p.value || p.param || 25)
      if (rate !== 0) rawStats.push({ statId: 252, param: 0, value: rate })
      continue
    }
    if (code === 'rep-quant') {
      const rate = Math.trunc(p.value || p.param || 30)
      if (rate !== 0) rawStats.push({ statId: 253, param: 0, value: rate })
      continue
    }

    // By-time stats (Encode=4, 22-bit packed: period(2) | min(10)<<2 | max(10)<<12)
    if (code.endsWith('/time')) {
      const converted = rolledPropsToItemStats(
        [{ code, value: 1, min: 1, max: 1 }],
        { baseCode: base?.code },
      )
      if (converted.length > 0 && typeof converted[0]!.statId === 'number') {
        const sid = converted[0]!.statId
        const period = Math.trunc(p.param ?? 0) & 3
        const lo = Math.max(0, Math.min(0x3ff, Math.trunc(p.min ?? p.value)))
        const hi = Math.max(lo, Math.min(0x3ff, Math.trunc(p.max ?? p.value)))
        const packed = period | (lo << 2) | (hi << 12)
        if (packed !== 0) rawStats.push({ statId: sid, param: 0, value: packed })
      }
      continue
    }

    if (code === 'charged') {
      const skillId = Math.max(0, Math.trunc(p.param ?? 54))
      const slvl = Math.max(1, Math.min(63, Math.trunc(p.max ?? 1)))
      const charges = Math.max(1, Math.min(255, Math.trunc(p.min ?? p.value ?? 10)))
      rawStats.push({
        statId: 204,
        param: (skillId << 6) | (slvl & 0x3f),
        value: encodeChargedSkillValue(charges, charges),
      })
      continue
    }

    if (code === 'skilltab') {
      const par = Math.max(0, Math.min(20, Math.trunc(p.param ?? 0)))
      const val = Math.trunc(p.value)
      if (val !== 0) {
        rawStats.push({ statId: 188, param: encodeSkillTabParam(par), value: val })
      }
      continue
    }

    if (code === 'dmg-cold') {
      const lo = Math.trunc(p.min ?? p.value)
      const hi = Math.max(lo, Math.trunc(p.max ?? lo))
      const len = Math.max(1, Math.trunc(p.param ?? 50))
      if (lo !== 0 || hi !== 0) {
        rawStats.push({ statId: 54, param: 0, value: lo })
        rawStats.push({ statId: 55, param: 0, value: hi })
        rawStats.push({ statId: 56, param: 0, value: len })
      }
      continue
    }

    if (code === 'dmg-pois') {
      const lo = Math.trunc(p.min ?? p.value)
      const hi = Math.max(lo, Math.trunc(p.max ?? lo))
      const len = Math.max(1, Math.trunc(p.param ?? 75))
      if (lo !== 0 || hi !== 0) {
        rawStats.push({ statId: 57, param: 0, value: lo })
        rawStats.push({ statId: 58, param: 0, value: hi })
        rawStats.push({ statId: 59, param: 0, value: len })
      }
      continue
    }

    const converted = rolledPropsToItemStats(
      [
        {
          code,
          ...(p.param !== undefined ? { param: p.param } : {}),
          value: p.value,
          min: p.min ?? p.value,
          max: p.max ?? p.value,
        },
      ],
      {
        baseCode: base?.code,
        isWeapon: base?.kind === 'weapon',
        has1H: base?.has1H ?? true,
        has2H: base?.has2H ?? true,
        isThrowable: base?.isThrowable ?? false,
      },
    )
    for (const s of converted) {
      if (typeof s.statId === 'number') {
        rawStats.push({ statId: s.statId, param: s.param ?? 0, value: s.value })
      }
    }
  }

  // Aggregate duplicate (statId, param) entries and clamp to ItemStatCost.txt bitstream bounds
  const order: string[] = []
  const merged = new Map<string, { statId: number; param: number; value: number }>()
  for (const s of rawStats) {
    const meta = catalog.netTables.itemStatCost.get(s.statId)
    if (!meta || meta.saveBits <= 0) continue
    if (s.statId === 194) continue // sockets serialized in header, not stat list
    const paramMask = meta.saveParamBits > 0 ? (1 << meta.saveParamBits) - 1 : 0
    const cleanParam = meta.saveParamBits > 0 ? (s.param >>> 0) & paramMask : 0
    const key = `${s.statId}:${cleanParam}`
    const prev = merged.get(key)
    if (prev) {
      if (BOOLEAN_STAT_IDS.has(s.statId) || meta.saveBits === 1) {
        prev.value = prev.value !== 0 || s.value !== 0 ? 1 : 0
      } else {
        prev.value = (prev.value + s.value) | 0
      }
    } else {
      order.push(key)
      merged.set(key, { statId: s.statId, param: cleanParam, value: s.value | 0 })
    }
  }

  const finalStats: ItemStat[] = []
  for (const key of order) {
    const entry = merged.get(key)!
    const meta = catalog.netTables.itemStatCost.get(entry.statId)!
    const shift = meta.valShift
    const unshifted = entry.value >> shift
    if (unshifted === 0) continue
    const maxRaw = meta.saveBits >= 31 ? 0x7fffffff : (1 << meta.saveBits) - 1
    const minEnc = -meta.saveAdd
    const maxEnc = maxRaw - meta.saveAdd
    let clampedUnshifted = unshifted
    if (unshifted < minEnc || unshifted > maxEnc) {
      clampedUnshifted = Math.max(minEnc, Math.min(maxEnc, unshifted))
      warnings.add('clamped')
    }
    if (clampedUnshifted === 0) continue
    finalStats.push({
      statId: entry.statId,
      param: entry.param,
      value: shift > 0 ? clampedUnshifted << shift : clampedUnshifted,
    })
  }

  return finalStats
}

function buildSocketedChildItems(
  draft: ForgeDraft,
  catalog: ForgeCatalog,
  warnings: Set<string>,
): ItemData[] {
  const children: ItemData[] = []
  const maxN = Math.max(0, Math.min(6, draft.totalSockets))
  for (let i = 0; i < maxN; i++) {
    const filler = draft.socketFillers[i]
    if (!filler || filler.kind === 'empty') continue
    if (filler.kind === 'rune' || filler.kind === 'gem') {
      const childCode = filler.code.trim().toLowerCase()
      const flags = (ITEM_FLAG_IDENTIFIED | ITEM_FLAG_COMPACT | ITEM_FLAG_INSOCKET) >>> 0
      children.push({
        id: 0,
        itemId: 0,
        opcode: 0x9d,
        action: 0x13,
        category: 0,
        flags,
        rawFlags: flags,
        version: 101,
        location: 6,
        container: 'socket',
        bodyLoc: 0,
        equippedSlot: 0,
        gridX: i,
        gridY: 0,
        storePage: 0,
        storagePage: 0,
        worldX: 0,
        worldY: 0,
        x: i,
        y: 0,
        code: childCode,
        rawCode: childCode.padEnd(4, ' ').slice(0, 4),
        compact: true,
        simple: true,
        identified: true,
        socketed: false,
        ethereal: false,
        runeword: false,
        personalized: false,
        isEar: false,
        newItem: false,
        starterItem: false,
        broken: false,
        inSocket: true,
        equipped: false,
        socketedChildCount: 0,
        usedSockets: 0,
        totalSockets: 0,
        invWidth: 1,
        invHeight: 1,
        stats: [],
        setBonusStats: [],
        runewordStats: [],
      })
    } else if (filler.kind === 'jewel') {
      const jewelBase = catalog.basesByCode.get('jew')
      const jewelStats = compilePropListToItemStats(filler.props, jewelBase, catalog, warnings)
      const flags = (ITEM_FLAG_IDENTIFIED | ITEM_FLAG_INSOCKET) >>> 0
      children.push({
        id: 0,
        itemId: 0,
        opcode: 0x9d,
        action: 0x13,
        category: 0,
        flags,
        rawFlags: flags,
        version: 101,
        location: 6,
        container: 'socket',
        bodyLoc: 0,
        equippedSlot: 0,
        gridX: i,
        gridY: 0,
        storePage: 0,
        storagePage: 0,
        worldX: 0,
        worldY: 0,
        x: i,
        y: 0,
        code: 'jew',
        rawCode: 'jew ',
        compact: false,
        simple: false,
        identified: true,
        socketed: false,
        ethereal: false,
        runeword: false,
        personalized: false,
        isEar: false,
        newItem: false,
        starterItem: false,
        broken: false,
        inSocket: true,
        equipped: false,
        ilvl: draft.ilvl,
        quality: filler.quality,
        ...(filler.quality === 6 ? { rareName1: 156, rareName2: 1, rareAffixes: [0, 0, 0, 0, 0, 0] } : {}),
        socketedChildCount: 0,
        usedSockets: 0,
        totalSockets: 0,
        invWidth: 1,
        invHeight: 1,
        stats: jewelStats,
        setBonusStats: [],
        runewordStats: [],
      })
    }
  }
  return children
}

export function compileForgeDraft(
  draft: ForgeDraft,
  options?: { readonly playerLevel?: number | undefined },
): CompiledForgeResult {
  const catalog = getForgeCatalog()
  const base = catalog.basesByCode.get(draft.baseCode.trim())
  const warnings = new Set<string>()
  const code = (base?.code ?? draft.baseCode).trim()

  if (!base) {
    return {
      ok: false,
      itemData: { code },
      decodedItem: null,
      bitstreamBytes: new Uint8Array(0),
      previewUiItem: null,
      warnings: [],
      error: `Unknown base item code "${code}"`,
    }
  }

  const playerLevel = options?.playerLevel && options.playerLevel > 0 ? Math.trunc(options.playerLevel) : 99

  // Compact items (gold, runes, gems, potions, scrolls, keys)
  if (base.compactSave) {
    if (draft.props.length > 0) warnings.add('compactNoMods')
    const goldAmount = base.isGold
      ? Math.max(1, Math.min(0x7fffffff, Math.trunc(draft.goldAmount ?? 50000)))
      : undefined
    const flags = (ITEM_FLAG_IDENTIFIED | ITEM_FLAG_COMPACT) >>> 0
    const itemData: ItemData = {
      id: 0,
      itemId: 0,
      opcode: 0x9c,
      action: 0x02,
      category: 0,
      flags,
      rawFlags: flags,
      version: 101,
      location: 3,
      container: 'ground',
      bodyLoc: 0,
      equippedSlot: 0,
      gridX: 0,
      gridY: 0,
      storePage: 0,
      storagePage: 0,
      worldX: 0,
      worldY: 0,
      x: 0,
      y: 0,
      code,
      rawCode: code.padEnd(4, ' ').slice(0, 4),
      compact: true,
      simple: true,
      identified: true,
      socketed: false,
      ethereal: false,
      runeword: false,
      personalized: false,
      isEar: false,
      newItem: false,
      starterItem: false,
      broken: false,
      inSocket: false,
      equipped: false,
      socketedChildCount: 0,
      usedSockets: 0,
      totalSockets: 0,
      invWidth: base.invWidth,
      invHeight: base.invHeight,
      ...(goldAmount !== undefined ? { goldAmount, quantity: goldAmount } : {}),
      stats: goldAmount !== undefined ? [{ statId: 14, param: 0, value: goldAmount }] : [],
      setBonusStats: [],
      runewordStats: [],
    }
    return finalizeBitstreamCheck(itemData, [], catalog, playerLevel, warnings)
  }

  const isRuneword = draft.mode === 'runeword' && draft.runewordId !== undefined
  const rwDef = isRuneword ? catalog.runewordsById.get(draft.runewordId!) : undefined
  if (isRuneword && rwDef && !rwDef.validBaseCodes.includes(base.code)) {
    warnings.add('runewordBaseMismatch')
  }

  const effectiveQuality: ItemQuality = isRuneword
    ? draft.quality === 3
      ? 3
      : 2
    : draft.quality

  const mainStats = isRuneword
    ? compilePropListToItemStats(draft.baseProps, base, catalog, warnings)
    : compilePropListToItemStats(draft.props, base, catalog, warnings)

  const runewordStats = isRuneword
    ? compilePropListToItemStats(draft.props, base, catalog, warnings)
    : []

  const setBonusStats: SetBonusStatList[] =
    effectiveQuality === 5
      ? draft.setBonusProps
          .map((g) => ({
            index: g.index,
            stats: compilePropListToItemStats(g.props, base, catalog, warnings),
          }))
          .filter((g) => g.stats.length > 0)
      : []

  const socketedItems = buildSocketedChildItems(draft, catalog, warnings)
  const totalSockets = isRuneword && rwDef
    ? rwDef.runes.length
    : Math.max(socketedItems.length, Math.min(base.maxSockets > 0 ? base.maxSockets : 6, Math.max(0, Math.trunc(draft.totalSockets))))
  const isSocketed = totalSockets > 0
  const isEthereal = Boolean(draft.ethereal && base.etherealEligible)
  const cleanPersonalName = draft.personalizedName
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, 15)
  const isPersonalized = Boolean(draft.personalized && cleanPersonalName.length > 0)
  const isIdentified = isRuneword ? true : draft.identified

  let flags = 0
  if (isIdentified) flags |= ITEM_FLAG_IDENTIFIED
  if (isSocketed) flags |= ITEM_FLAG_SOCKETED
  if (isEthereal) flags |= ITEM_FLAG_ETHEREAL
  if (isRuneword) flags |= ITEM_FLAG_RUNEWORD
  if (isPersonalized) flags |= ITEM_FLAG_PERSONALIZED
  flags = flags >>> 0

  const combinedForCheck = [...mainStats, ...runewordStats]
  const hasIndest = combinedForCheck.some((s) => s.statId === 152 && s.value > 0)
  const hasAcPct = combinedForCheck.some((s) => s.statId === 16 && s.value > 0)

  let defense: number | undefined
  if (base.kind === 'armor') {
    const defFallback = hasAcPct
      ? Math.floor((base.maxac + 1) * (isEthereal ? 1.5 : 1))
      : Math.floor(base.maxac * (isEthereal ? 1.5 : 1))
    const rawDef = draft.defense !== undefined && draft.defense > 0 ? Math.trunc(draft.defense) : defFallback
    defense = Math.max(1, Math.min(2037, rawDef))
  }

  let maxDurability: number | undefined
  let curDurability: number | undefined
  if (base.kind !== 'misc') {
    if (base.noDurability || base.durability <= 0 || hasIndest) {
      maxDurability = 0
      curDurability = 0
    } else {
      const defDur = defaultDurabilityForBase(base, isEthereal, false, 0, 0)
      maxDurability = Math.max(
        1,
        Math.min(255, Math.trunc(draft.maxDurability ?? defDur?.maxDurability ?? base.durability)),
      )
      curDurability = Math.max(
        1,
        Math.min(maxDurability, Math.trunc(draft.durability ?? maxDurability)),
      )
    }
  }

  const quantity = base.stackable
    ? Math.max(1, Math.min(511, Math.trunc(draft.quantity ?? (base.isTome ? 20 : base.maxStack))))
    : undefined

  // Interleave 6-slot rareAffixes: [p1, s1, p2, s2, p3, s3]
  const rareAffixes: number[] = [
    draft.rarePrefixIds[0] ?? 0,
    draft.rareSuffixIds[0] ?? 0,
    draft.rarePrefixIds[1] ?? 0,
    draft.rareSuffixIds[1] ?? 0,
    draft.rarePrefixIds[2] ?? 0,
    draft.rareSuffixIds[2] ?? 0,
  ]

  const sufCount = catalog.rareSuffixes.length
  const rareName1 =
    effectiveQuality === 6 || effectiveQuality === 8
      ? sufCount + 1 + (draft.rarePrefixNameIdx ?? 0)
      : undefined
  const rareName2 =
    effectiveQuality === 6 || effectiveQuality === 8
      ? 1 + (draft.rareSuffixNameIdx ?? 0)
      : undefined

  const runewordData =
    isRuneword && rwDef ? (0x5000 | ((rwDef.id + 27) & 0xfff)) >>> 0 : undefined

  const itemData: ItemData = {
    id: 0,
    itemId: 0,
    opcode: 0x9c,
    action: 0x02,
    category: 0,
    flags,
    rawFlags: flags,
    version: 101,
    location: 3,
    container: 'ground',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: 0,
    gridY: 0,
    storePage: 0,
    storagePage: 0,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    code,
    rawCode: code.padEnd(4, ' ').slice(0, 4),
    compact: false,
    simple: false,
    identified: isIdentified,
    socketed: isSocketed,
    ethereal: isEthereal,
    runeword: isRuneword,
    personalized: isPersonalized,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: false,
    ilvl: Math.max(1, Math.min(99, Math.trunc(draft.ilvl))),
    quality: effectiveQuality,
    ...(effectiveQuality === 1 ? { qualitySubtype: draft.lowQualityType } : {}),
    ...(effectiveQuality === 3 ? { qualitySubtype: 0 } : {}),
    ...(draft.autoAffixId && draft.autoAffixId > 0 ? { autoAffixId: draft.autoAffixId } : {}),
    ...(effectiveQuality === 4
      ? {
          magicPrefixId: draft.magicPrefixId ?? 0,
          magicSuffixId: draft.magicSuffixId ?? 0,
        }
      : {}),
    ...(effectiveQuality === 5 && draft.setItemId !== undefined ? { setItemId: draft.setItemId } : {}),
    ...(effectiveQuality === 7 && draft.uniqueItemId !== undefined
      ? { uniqueItemId: draft.uniqueItemId }
      : {}),
    ...(effectiveQuality === 6 || effectiveQuality === 8
      ? {
          rareName1,
          rareName2,
          rareAffixes,
        }
      : {}),
    ...(runewordData !== undefined ? { runewordData } : {}),
    ...(isPersonalized ? { personalizedName: cleanPersonalName } : {}),
    ...(defense !== undefined ? { defense } : {}),
    ...(maxDurability !== undefined ? { maxDurability } : {}),
    ...(curDurability !== undefined ? { durability: curDurability, curDurability } : {}),
    ...(quantity !== undefined ? { quantity } : {}),
    ...(base.isTome ? { tomeData: code === 'ibk' ? 1 : 0 } : {}),
    socketedChildCount: socketedItems.length,
    usedSockets: socketedItems.length,
    totalSockets,
    ...(socketedItems.length > 0 ? { socketedItems } : {}),
    invWidth: base.invWidth,
    invHeight: base.invHeight,
    stats: mainStats,
    setBonusStats,
    runewordStats,
  }

  return finalizeBitstreamCheck(itemData, socketedItems, catalog, playerLevel, warnings)
}

function finalizeBitstreamCheck(
  itemData: ItemData,
  socketedItems: readonly ItemData[],
  catalog: ForgeCatalog,
  playerLevel: number,
  warnings: Set<string>,
): CompiledForgeResult {
  try {
    const bitstreamBytes = encodeItemBitstream(itemData, catalog.netTables, {
      saveFormat: true,
      includeJmHeader: true,
    })
    const decoded = decodeItemBitstream(bitstreamBytes, catalog.netTables, 0, {
      saveFormat: true,
      expectJmHeader: true,
    })
    const decodedWithChildren: ItemData =
      socketedItems.length > 0 ? { ...decoded, socketedItems } : decoded
    const previewUiItem = onlineItemDataToUiInventoryItem(
      decodedWithChildren,
      socketedItems,
      catalog.dropTables,
      playerLevel,
    )
    return {
      ok: true,
      itemData,
      decodedItem: decodedWithChildren,
      bitstreamBytes,
      previewUiItem,
      warnings: [...warnings],
    }
  } catch (err) {
    return {
      ok: false,
      itemData,
      decodedItem: null,
      bitstreamBytes: new Uint8Array(0),
      previewUiItem: null,
      warnings: [...warnings],
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
