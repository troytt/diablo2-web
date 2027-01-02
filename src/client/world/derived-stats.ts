/**
 * Derived Mercenary Sheet & Level-from-Experience helpers (`src/client/ui-model/derived-stats.ts`).
 *
 * Player character-sheet attributes and combat stats now run through `stat-engine.ts` and `combat-stats.ts`.
 * This module provides:
 * - `RESIST_PENALTY_BY_DIFFICULTY` (`DifficultyLevels.txt` penalty: 0 / -40 / -100)
 * - `resolveLevelFromExp` (`D2_EXPERIENCE_TABLE_99` level lookup)
 * - `computeEffectiveMercenaryStats` (`Hireling.txt` 8th-precision scaling + equipment/socket/state aggregation + `lifePct / 128` + difficulty resistance penalty + dynamic colors)
 */

import { computeDiminishingReturns } from '../../common/data/calc-ast.ts'
import {
  RAW_ARMOR,
  RAW_WEAPONS,
} from '../../common/data/canonical-drop-data.ts'
import { mulDiv113c } from '../../common/data/mul-div-113c.ts'
import {
  CANONICAL_GEMS_TABLE,
  type GemModifier,
} from '../../common/items/gems.ts'
import { isItemInactive113c } from '../../common/items/item-types.ts'
import { parseWeaponsTable, type WeaponTable, type WeaponBase } from '../../common/items/weapons.ts'
import { parseArmorTable, type ArmorTable, type ArmorBase } from '../../common/items/armor.ts'
import { parseTable } from '../../common/world/acts.ts'
import { D2_EXPERIENCE_TABLE_99 } from '../../common/progression/experience-113c.ts'
import {
  computeHirelingLevelStats113c,
  computeMercSetStats113c,
  HIRELING_RECORDS,
  resolveHirelingName,
  type HirelingRecord,
} from '../../common/units/hireling-table.ts'
import type { D2ColorCode } from '../../common/skills/skills-meta.ts'
import type { ItemData, ItemStat } from '../../netproto/index.ts'
import type { MercenaryState, MercenaryStatsWorldView } from './world-context.ts'
import { computeFullSetBonusStats, computeItemSetBonusStats } from './set-bonuses.ts'

/** `DifficultyLevels.txt` row `ResistPenalty` column (Normal / Nightmare / Hell). */
export const RESIST_PENALTY_BY_DIFFICULTY: readonly [number, number, number] = [
  0,
  -40,
  -100,
] as const

/**
 * Infers character level (`1..99`) from experience (`D2_EXPERIENCE_TABLE_99`, where index `L` is the XP threshold for level `L`).
 */
export function resolveLevelFromExp(exp: number): number {
  if (!Number.isFinite(exp) || exp <= 0) return 1
  let resolved = 1
  for (let lvl = 1; lvl <= 99; lvl++) {
    const threshold = D2_EXPERIENCE_TABLE_99[lvl] ?? 0
    if (exp >= threshold) {
      resolved = lvl
    } else {
      break
    }
  }
  return resolved
}

const SHIELD_TYPE_CODES = new Set(['shie', 'shld', 'ashd', 'pala', 'head', 'voodoo'])
const THROWING_WEAPON_TYPES = new Set(['tkni', 'taxe', 'jav', 'ajav', 'tpot'])
const RANGED_WEAPON_TYPES = new Set(['bow', 'xbow', 'abow'])

let cachedWeaponsTable: WeaponTable | null = null
export function getWeaponsTable(): WeaponTable {
  if (!cachedWeaponsTable) {
    cachedWeaponsTable = parseWeaponsTable(RAW_WEAPONS)
  }
  return cachedWeaponsTable
}

let cachedArmorTable: ArmorTable | null = null
export function getArmorTable(): ArmorTable {
  if (!cachedArmorTable) {
    cachedArmorTable = parseArmorTable(parseTable(new TextEncoder().encode(RAW_ARMOR)))
  }
  return cachedArmorTable
}

export function getWeaponRow(code: string): WeaponBase | undefined {
  return getWeaponsTable().get(code)
}

export function getArmorRow(code: string): ArmorBase | undefined {
  return getArmorTable().get(code)
}

function getItemKind(code: string): 'weapon' | 'armor' | 'misc' {
  const c = code.trim().toLowerCase()
  if (getWeaponRow(c)) return 'weapon'
  if (getArmorRow(c)) return 'armor'
  return 'misc'
}

function getHostSocketCategory(code: string, bodyLoc: number): 'weapon' | 'helm' | 'shield' {
  const c = code.trim().toLowerCase()
  if (getWeaponRow(c)) return 'weapon'
  const armorRow = getArmorRow(c)
  const itemType = String(armorRow?.type ?? '').trim().toLowerCase()
  if (SHIELD_TYPE_CODES.has(itemType) || bodyLoc === 5 || bodyLoc === 12) {
    if (!getWeaponRow(c)) return 'shield'
  }
  return 'helm'
}

/**
 * Converts a canonical `GemModifier` from `Gems.txt` into `ItemStat` entries when a socketed child
 * does not already carry explicit `ItemStat` records on the wire.
 */
function gemModToItemStats(mod: GemModifier): ItemStat[] {
  const val = mod.min
  const max = mod.max
  const par = Number(mod.param ?? mod.par ?? 0) || 0
  switch (mod.code) {
    case 'str':
      return [{ statId: 0, param: 0, value: val }]
    case 'enr':
      return [{ statId: 1, param: 0, value: val }]
    case 'dex':
      return [{ statId: 2, param: 0, value: val }]
    case 'vit':
      return [{ statId: 3, param: 0, value: val }]
    // maxhp/maxmana/maxstamina carry ItemStatCost ValShift 8: item stat lists hold `value << 8`
    // (D2Common 0x6fd975e0 shl at 0x6fd97664, #1639).
    case 'hp':
      return [{ statId: 7, param: 0, value: val << 8 }]
    case 'mana':
      return [{ statId: 9, param: 0, value: val << 8 }]
    case 'stam':
      return [{ statId: 11, param: 0, value: val << 8 }]
    case 'hp%':
      return [{ statId: 76, param: 0, value: val }]
    case 'mana%':
      return [{ statId: 77, param: 0, value: val }]
    case 'ac':
      return [{ statId: 31, param: 0, value: val }]
    case 'ac%':
      return [{ statId: 16, param: 0, value: val }]
    case 'att':
      return [{ statId: 19, param: 0, value: val }]
    case 'att%':
      return [{ statId: 119, param: 0, value: val }]
    case 'res-fire':
      return [{ statId: 39, param: 0, value: val }]
    case 'res-ltng':
      return [{ statId: 41, param: 0, value: val }]
    case 'res-cold':
      return [{ statId: 43, param: 0, value: val }]
    case 'res-pois':
      return [{ statId: 45, param: 0, value: val }]
    case 'res-all':
      return [
        { statId: 39, param: 0, value: val },
        { statId: 41, param: 0, value: val },
        { statId: 43, param: 0, value: val },
        { statId: 45, param: 0, value: val },
      ]
    case 'res-fire-max':
      return [{ statId: 40, param: 0, value: val }]
    case 'res-ltng-max':
      return [{ statId: 42, param: 0, value: val }]
    case 'res-cold-max':
      return [{ statId: 44, param: 0, value: val }]
    case 'res-pois-max':
      return [{ statId: 46, param: 0, value: val }]
    case 'dmg%':
      return [{ statId: 17, param: 0, value: val }]
    case 'dmg-min':
      return [
        { statId: 21, param: 0, value: val },
        { statId: 23, param: 0, value: val },
      ]
    case 'dmg-max':
      return [
        { statId: 22, param: 0, value: val },
        { statId: 24, param: 0, value: val },
      ]
    case 'dmg-norm':
      return [
        { statId: 21, param: 0, value: val },
        { statId: 22, param: 0, value: max },
      ]
    case 'dmg-fire':
      return [
        { statId: 48, param: 0, value: val },
        { statId: 49, param: 0, value: max },
      ]
    case 'dmg-ltng':
      return [
        { statId: 50, param: 0, value: val },
        { statId: 51, param: 0, value: max },
      ]
    case 'dmg-mag':
      return [
        { statId: 52, param: 0, value: val },
        { statId: 53, param: 0, value: max },
      ]
    case 'dmg-cold':
      return [
        { statId: 54, param: 0, value: val },
        { statId: 55, param: 0, value: max },
        { statId: 56, param: 0, value: par || 50 },
      ]
    case 'dmg-pois':
      return [
        { statId: 57, param: 0, value: val },
        { statId: 58, param: 0, value: max },
        { statId: 59, param: 0, value: par || 50 },
      ]
    case 'req%':
      return [{ statId: 91, param: 0, value: val }]
    default:
      return []
  }
}

/** Converts an internal ValShift-8 pool stat (`stat 6`..`11`, `>> 8`) to integer display units. */
function poolStatFixed256ToDisplay(val: number): number {
  return Math.trunc(val) >> 8
}

function isDefaultPlaceholderArmorStat(item: ItemData, stats: readonly ItemStat[]): boolean {
  if (stats.length !== 1) return false
  const s0 = stats[0]!
  const sid = Number(s0.statId ?? (s0 as ItemStat & { readonly id?: number }).id ?? -1)
  return sid === 31 && (s0.param ?? 0) === 0 && s0.value === 5 && item.defense === 5
}

function extractItemAndSocketStats(
  item: ItemData,
  socketChildren: readonly ItemData[],
  bodyLoc: number,
  activeEquipped?: readonly ItemData[],
): {
  readonly itemStats: ItemStat[]
  readonly baseArmorDefense: number
  readonly localEdPct: number
  readonly localFlatDefense: number
  readonly localDefPerLevel8ths: number
  readonly localDefPctPerLevel8ths: number
} {
  const code = (item.code ?? '').trim().toLowerCase()
  const kind = getItemKind(code)
  const rawList: ItemStat[] = [
    ...(Array.isArray(item.stats) ? item.stats : []),
    ...(Array.isArray(item.runewordStats) ? item.runewordStats : []),
    ...(activeEquipped ? computeItemSetBonusStats(item, activeEquipped) : []),
  ]

  let consumedArmorStat = false
  let armorStatDef: number | undefined
  const filteredItemStats: ItemStat[] = []

  const skipPlaceholderOnNonArmor = kind !== 'armor' && isDefaultPlaceholderArmorStat(item, rawList)
  let itemHasPoison = false
  let itemHasExplicitPoisCount = false
  if (!skipPlaceholderOnNonArmor) {
    for (const raw of rawList) {
      const statId = Number(raw.statId ?? (raw as ItemStat & { readonly id?: number }).id ?? -1)
      const param = Number(raw.param ?? 0)
      const value = Number(raw.value ?? 0)
      if (!Number.isFinite(statId) || statId < 0 || !Number.isFinite(value)) continue
      if (
        !consumedArmorStat &&
        kind === 'armor' &&
        statId === 31 &&
        (typeof item.defense !== 'number' || item.defense <= 0 || value === item.defense)
      ) {
        armorStatDef = value
        consumedArmorStat = true
        continue
      }
      if ((statId === 57 || statId === 58) && value !== 0) itemHasPoison = true
      if (statId === 326 && value > 0) itemHasExplicitPoisCount = true
      filteredItemStats.push({ statId, param, value })
    }
  }
  // D2Common.dll 0x6FD7B8CC..0x6FD7B913 (`ItemStatCost.txt` row 326 `poison_count`, `Saved=0`):
  // synthesize +1 runtime STAT_POISON_COUNT per poison-bearing item when not explicitly serialized.
  if (!itemHasExplicitPoisCount) {
    const pCount = (item as { poisonCount?: number }).poisonCount ?? (itemHasPoison ? 1 : 0)
    if (pCount > 0) {
      filteredItemStats.push({ statId: 326, param: 0, value: pCount })
    }
  }

  // Socketed children (gems, runes, jewels)
  const hostCat = getHostSocketCategory(code, bodyLoc)
  for (const child of socketChildren) {
    const childCode = (child.code ?? '').trim().toLowerCase()
    const childRawStats = Array.isArray(child.stats) ? child.stats : []
    const isChildPlaceholder = isDefaultPlaceholderArmorStat(child, childRawStats)
    const effectiveChildStats = isChildPlaceholder ? [] : childRawStats
    let childHasPoison = false
    let childHasExplicitPoisCount = false
    if (effectiveChildStats.length > 0) {
      for (const s of effectiveChildStats) {
        const sid = Number(s.statId ?? (s as ItemStat & { readonly id?: number }).id ?? -1)
        const param = Number(s.param ?? 0)
        const value = Number(s.value ?? 0)
        if (sid >= 0 && Number.isFinite(value)) {
          if ((sid === 57 || sid === 58) && value !== 0) childHasPoison = true
          if (sid === 326 && value > 0) childHasExplicitPoisCount = true
          filteredItemStats.push({ statId: sid, param, value })
        }
      }
    } else {
      const gemDef = CANONICAL_GEMS_TABLE.get(childCode)
      if (gemDef) {
        const mods =
          hostCat === 'weapon'
            ? gemDef.weaponMods
            : hostCat === 'shield'
              ? gemDef.shieldMods
              : gemDef.helmMods
        for (const m of mods) {
          for (const st of gemModToItemStats(m)) {
            if ((st.statId === 57 || st.statId === 58) && st.value !== 0) childHasPoison = true
            if (st.statId === 326 && st.value > 0) childHasExplicitPoisCount = true
            filteredItemStats.push(st)
          }
        }
      }
    }
    if (!childHasExplicitPoisCount) {
      const cpCount = (child as { poisonCount?: number }).poisonCount ?? (childHasPoison ? 1 : 0)
      if (cpCount > 0) {
        filteredItemStats.push({ statId: 326, param: 0, value: cpCount })
      }
    }
  }

  // Base armor defense calculation
  let baseArmorDefense = 0
  let localEdPct = 0
  let localFlatDefense = 0
  let localDefPerLevel8ths = 0
  let localDefPctPerLevel8ths = 0

  if (kind === 'armor') {
    const armorRow = getArmorRow(code)
    const fallbackDef = armorRow?.maxac ?? armorRow?.minac ?? 0
    const ethFallbackDef = item.ethereal ? Math.trunc((fallbackDef * 3) / 2) : fallbackDef
    const explicitDef =
      typeof item.defense === 'number' && item.defense > 0
        ? item.defense
        : armorStatDef !== undefined && armorStatDef > 0
          ? armorStatDef
          : ethFallbackDef
    baseArmorDefense = Math.max(0, explicitDef)
    for (const s of filteredItemStats) {
      if (s.statId === 16) localEdPct += s.value
      else if (s.statId === 31) localFlatDefense += s.value
      else if (s.statId === 214) localDefPerLevel8ths += s.value
      else if (s.statId === 215) localDefPctPerLevel8ths += s.value
    }
  }

  return {
    itemStats: filteredItemStats,
    baseArmorDefense,
    localEdPct,
    localFlatDefense,
    localDefPerLevel8ths,
    localDefPctPerLevel8ths,
  }
}

function isItemUsable(item: ItemData): boolean {
  if (isItemInactive113c(item)) return false
  if (item.identified === false) return false
  const isIndestructible = item.stats?.some((s) => (s.statId ?? (s as ItemStat & { readonly id?: number }).id) === 152 && s.value > 0)
  if (
    !isIndestructible &&
    typeof item.maxDurability === 'number' &&
    item.maxDurability > 0 &&
    typeof item.curDurability === 'number' &&
    item.curDurability <= 0 &&
    item.durability === 0
  ) {
    return false
  }
  return true
}

export interface WeaponHandSummary {
  readonly item: ItemData | null
  readonly code: string | null
  readonly type: string | null
  readonly isWeapon: boolean
  readonly isTwoHanded: boolean
  readonly isOneOrTwoHanded: boolean
  readonly isRanged: boolean
  readonly isThrowing: boolean
  readonly strBonus: number
  readonly dexBonus: number
  readonly flatDam111: number
  readonly minDam1H: number
  readonly maxDam1H: number
  readonly minDam2H: number
  readonly maxDam2H: number
  readonly minMisDam: number
  readonly maxMisDam: number
  readonly localEdPct: number
  readonly localEdMinPct: number
  readonly localEdMaxPct: number
  readonly localMaxDamPerLevel8ths: number
  readonly localMaxEdPerLevel8ths: number
  readonly localMin1H: number
  readonly localMax1H: number
  readonly localMin2H: number
  readonly localMax2H: number
  readonly localMinThrow: number
  readonly localMaxThrow: number
  readonly localFlatAr: number
  readonly localPctAr: number
  readonly localArPerLevel8ths: number
  readonly localPctArPerLevel8ths: number
  readonly elemFireMin: number
  readonly elemFireMax: number
  readonly elemLtngMin: number
  readonly elemLtngMax: number
  readonly elemMagMin: number
  readonly elemMagMax: number
  readonly elemColdMin: number
  readonly elemColdMax: number
  readonly elemPoisTotalMin: number
  readonly elemPoisTotalMax: number
}

function getSocketChildrenForItem(world: MercenaryStatsWorldView, item: ItemData): readonly ItemData[] {
  const fromContainers = world.containers?.getSocketChildren?.(item.id) ?? []
  if (fromContainers.length > 0) return fromContainers
  const itemExt = item as ItemData & {
    readonly socketedChildren?: readonly ItemData[]
    readonly gems?: readonly ItemData[]
  }
  if (Array.isArray(itemExt.socketedChildren)) return itemExt.socketedChildren
  if (Array.isArray(itemExt.gems)) return itemExt.gems
  return []
}

function buildWeaponHandSummary(
  item: ItemData,
  stats: readonly ItemStat[],
): WeaponHandSummary {
  const code = (item.code ?? '').trim().toLowerCase()
  const wRow = getWeaponRow(code)
  const aRow = getArmorRow(code)
  const isWeapon = Boolean(wRow)
  const type = String(wRow?.type ?? aRow?.type ?? '').trim().toLowerCase() || null
  const isTwoHanded = Boolean(wRow?.twoHanded)
  const isOneOrTwoHanded = Boolean(wRow?.oneOrTwoHanded)
  const isRanged = type !== null && RANGED_WEAPON_TYPES.has(type)
  const isThrowing = type !== null && THROWING_WEAPON_TYPES.has(type)
  const isLowQuality = item.quality === 1 || (item.quality as unknown) === 'low'
  const scaleWeaponBase = (raw: number, lowFloor: number): number => {
    let v = Number(raw) || 0
    if (v <= 0) return 0
    if (isLowQuality) v = Math.max(lowFloor, Math.trunc((v * 3) / 4))
    if (item.ethereal) v = Math.trunc((v * 3) / 2)
    return v
  }

  const minDam1H = scaleWeaponBase(Number(wRow?.mindam ?? 0), 1)
  const maxDam1H = scaleWeaponBase(Number(wRow?.maxdam ?? 0), 2)
  const minDam2H = scaleWeaponBase(Number(wRow?.twoHandedMindam ?? wRow?.mindam ?? 0), 1)
  const maxDam2H = scaleWeaponBase(Number(wRow?.twoHandedMaxdam ?? wRow?.maxdam ?? 0), 2)
  const minMisDam = scaleWeaponBase(Number(wRow?.minMisDam ?? 0), 1)
  const maxMisDam = scaleWeaponBase(Number(wRow?.maxMisDam ?? 0), 2)
  const strBonus = wRow ? (wRow.strBonus ?? 0) : 0
  const dexBonus = wRow ? (wRow.dexBonus ?? 0) : 0
  let flatDam111 = 0

  let localStat17 = 0
  let localStat18 = 0
  let hasLocalStat18 = false
  let localMaxDamPerLevel8ths = 0
  let localMaxEdPerLevel8ths = 0
  let localMin1H = 0
  let localMax1H = 0
  let localMin2H = 0
  let localMax2H = 0
  let localMinThrow = 0
  let localMaxThrow = 0
  let localFlatAr = 0
  let localPctAr = 0
  let localArPerLevel8ths = 0
  let localPctArPerLevel8ths = 0
  let elemFireMin = 0
  let elemFireMax = 0
  let elemLtngMin = 0
  let elemLtngMax = 0
  let elemMagMin = 0
  let elemMagMax = 0
  let elemColdMin = 0
  let elemColdMax = 0
  let poisRateMin = 0
  let poisRateMax = 0
  let poisFrames = 0

  for (const s of stats) {
    switch (s.statId) {
      case 17:
        localStat17 += s.value
        break
      case 18:
        localStat18 += s.value
        hasLocalStat18 = true
        break
      case 21:
        localMin1H += s.value
        break
      case 22:
        localMax1H += s.value
        break
      case 23:
        localMin2H += s.value
        break
      case 24:
        localMax2H += s.value
        break
      case 159:
        localMinThrow += s.value
        break
      case 160:
        localMaxThrow += s.value
        break
      case 218:
        localMaxDamPerLevel8ths += s.value
        break
      case 219:
        localMaxEdPerLevel8ths += s.value
        break
      case 19:
        localFlatAr += s.value
        break
      case 119:
        localPctAr += s.value
        break
      case 224:
        localArPerLevel8ths += s.value
        break
      case 225:
        localPctArPerLevel8ths += s.value
        break
      case 48:
        elemFireMin += s.value
        break
      case 49:
        elemFireMax += s.value
        break
      case 50:
        elemLtngMin += s.value
        break
      case 51:
        elemLtngMax += s.value
        break
      case 52:
        elemMagMin += s.value
        break
      case 53:
        elemMagMax += s.value
        break
      case 54:
        elemColdMin += s.value
        break
      case 55:
        elemColdMax += s.value
        break
      case 57:
        poisRateMin += s.value
        break
      case 58:
        poisRateMax += s.value
        break
      case 59:
        poisFrames += s.value
        break
      case 111:
        flatDam111 += s.value
        break
    }
  }

  const effPoisFrames = poisFrames > 0 ? poisFrames : (poisRateMin > 0 || poisRateMax > 0 ? 50 : 0)
  const elemPoisTotalMin =
    effPoisFrames > 0 && poisRateMin >= 16
      ? Math.floor((poisRateMin * effPoisFrames + 128) / 256)
      : poisRateMin
  const elemPoisTotalMax =
    effPoisFrames > 0 && poisRateMax >= 16
      ? Math.floor((poisRateMax * effPoisFrames + 128) / 256)
      : Math.max(elemPoisTotalMin, poisRateMax)

  const localEdMaxPct = localStat17
  const localEdMinPct = hasLocalStat18 ? localStat18 : localStat17
  const localEdPct = localStat17 !== 0 ? localStat17 : localEdMinPct

  return {
    item,
    code,
    type,
    isWeapon,
    isTwoHanded,
    isOneOrTwoHanded,
    isRanged,
    isThrowing,
    strBonus,
    dexBonus,
    flatDam111,
    minDam1H,
    maxDam1H,
    minDam2H,
    maxDam2H,
    minMisDam,
    maxMisDam,
    localEdPct,
    localEdMinPct,
    localEdMaxPct,
    localMaxDamPerLevel8ths,
    localMaxEdPerLevel8ths,
    localMin1H,
    localMax1H,
    localMin2H,
    localMax2H,
    localMinThrow,
    localMaxThrow,
    localFlatAr,
    localPctAr,
    localArPerLevel8ths,
    localPctArPerLevel8ths,
    elemFireMin,
    elemFireMax: Math.max(elemFireMin, elemFireMax),
    elemLtngMin,
    elemLtngMax: Math.max(elemLtngMin, elemLtngMax),
    elemMagMin,
    elemMagMax: Math.max(elemMagMin, elemMagMax),
    elemColdMin,
    elemColdMax: Math.max(elemColdMin, elemColdMax),
    elemPoisTotalMin,
    elemPoisTotalMax,
  }
}

export interface EffectiveMercenaryStats {
  readonly name: string
  readonly hirelingRecord: HirelingRecord | null
  readonly level: number
  readonly experience: number
  readonly nextLevelXp: number
  readonly hp: number
  readonly maxHp: number
  readonly lifePct: number
  readonly baseStr: number
  readonly str: number
  readonly strColor: D2ColorCode
  readonly baseDex: number
  readonly dex: number
  readonly dexColor: D2ColorCode
  readonly baseMinDamage: number
  readonly minDamage: number
  readonly baseMaxDamage: number
  readonly maxDamage: number
  readonly damageColor: D2ColorCode
  readonly baseDefense: number
  readonly defense: number
  readonly defenseColor: D2ColorCode
  readonly baseAttackRating: number
  readonly attackRating: number
  readonly baseFireResist: number
  readonly fireResist: number
  readonly maxFireResist: number
  readonly fireResistColor: D2ColorCode
  readonly baseColdResist: number
  readonly coldResist: number
  readonly maxColdResist: number
  readonly coldResistColor: D2ColorCode
  readonly baseLightResist: number
  readonly lightResist: number
  readonly maxLightResist: number
  readonly lightResistColor: D2ColorCode
  readonly basePoisonResist: number
  readonly poisonResist: number
  readonly maxPoisonResist: number
  readonly poisonResistColor: D2ColorCode
}

const DEFAULT_HIRELING_BY_CLASS: Readonly<Record<number, number>> = {
  271: 1, // Act 1 Rogue Scout (Normal Fire Arrow)
  338: 7, // Act 2 Desert Mercenary (Normal Combat)
  359: 19, // Act 3 Iron Wolf (Normal Cold)
  560: 25, // Act 5 Barbarian
  561: 25, // Act 5 Barbarian
}

function selectHirelingRecord(
  classId: number,
  difficulty: 0 | 1 | 2,
  mlvl: number,
  explicitSubTypeId?: number,
): HirelingRecord | null {
  if (explicitSubTypeId !== undefined) {
    const exact = HIRELING_RECORDS.find((r) => r.subTypeId === explicitSubTypeId && r.version === 100)
    if (exact) return exact
  }
  const diffNum = difficulty + 1 // 1 = Normal, 2 = Nightmare, 3 = Hell
  const candidates = HIRELING_RECORDS.filter(
    (r) =>
      r.version === 100 &&
      (r.classId === classId || (classId === 560 && r.classId === 561)) &&
      r.difficulty === diffNum,
  )
  const pool =
    candidates.length > 0
      ? candidates
      : HIRELING_RECORDS.filter(
          (r) => r.version === 100 && (r.classId === classId || (classId === 560 && r.classId === 561)),
        )
  if (pool.length === 0) {
    const fallbackId = DEFAULT_HIRELING_BY_CLASS[classId]
    return fallbackId
      ? (HIRELING_RECORDS.find((r) => r.version === 100 && r.subTypeId === fallbackId) ?? null)
      : null
  }
  let chosen = pool[0]!
  for (const r of pool) {
    if (r.level <= mlvl && r.level >= chosen.level) {
      chosen = r
    }
  }
  return chosen
}

function resolveMercStatColor(current: number, base: number): D2ColorCode {
  if (current > base) return 'blue'
  if (current < base) return 'red'
  return 'white'
}

function resolveMercResColor(displayed: number, maxCap: number, baseDisplayed: number): D2ColorCode {
  if (displayed >= maxCap) return 'gold'
  if (displayed < 0 || displayed < baseDisplayed) return 'red'
  if (displayed > baseDisplayed) return 'blue'
  return 'white'
}

/**
 * Computes full Diablo II v1.13c Mercenary attribute panel stats (`R1.8`) from `Hireling.txt`
 * 8th-precision scaling, equipped merc items (slots `1, 3, 4, 5`) + socketed children,
 * difficulty resistance penalty (`0 / -40 / -100`), and `lifePct` (`0..128` scale).
 */
export function computeEffectiveMercenaryStats(
  world: MercenaryStatsWorldView,
  lang: 'ENG' | 'CHI' = 'ENG',
): EffectiveMercenaryStats | null {
  type MercStatObjectLike = {
    has?(statId: number): boolean
    get(statId: number): number | undefined
    getBase?(statId: number): number | undefined
    readonly [key: string]: unknown
  }
  type MercenaryStatsRaw = Omit<MercenaryState, 'stats'> & {
    readonly stats?: Map<number, number> | MercStatObjectLike | undefined
    readonly hirelingId?: number | undefined
    readonly hcIdx?: number | undefined
    readonly [key: string]: unknown
  }
  const mercRaw = world.merc as MercenaryStatsRaw | null
  if (!mercRaw) return null

  const mercUnitForStats =
    mercRaw.mercId && typeof world.getUnit === 'function'
      ? world.getUnit('monster', mercRaw.mercId)
      : undefined
  const rawStatsMap: Map<number, number> | null =
    mercRaw.stats instanceof Map ? mercRaw.stats : null
  const unitStats = mercUnitForStats?.hasStats ? mercUnitForStats.stats : undefined
  const unitHasGetBase = typeof unitStats?.getBase === 'function'
  const rawObjStats: MercStatObjectLike | null =
    mercRaw.stats && typeof mercRaw.stats === 'object' && !(mercRaw.stats instanceof Map)
      ? mercRaw.stats
      : null
  const rawObjHasHas = typeof rawObjStats?.has === 'function'
  const rawObjHasGetBase = typeof rawObjStats?.getBase === 'function'
  const readRawStat = (statId: number, propKey: string): number | undefined => {
    if (typeof mercRaw[propKey] === 'number' && Number.isFinite(mercRaw[propKey])) {
      return mercRaw[propKey]
    }
    if (unitStats !== undefined && unitStats.has(statId)) {
      const v = Number(unitHasGetBase ? unitStats.getBase(statId) : unitStats.get(statId))
      if (Number.isFinite(v)) return v
    }
    if (rawStatsMap !== null && rawStatsMap.has(statId)) {
      const v = Number(rawStatsMap.get(statId))
      if (Number.isFinite(v)) return v
    }
    if (rawObjStats !== null) {
      if (rawObjHasHas && rawObjStats.has?.(statId)) {
        const v = Number(rawObjHasGetBase ? rawObjStats.getBase?.(statId) : rawObjStats.get(statId))
        if (Number.isFinite(v)) return v
      }
      if (propKey in rawObjStats) {
        const v = Number(rawObjStats[propKey])
        if (Number.isFinite(v)) return v
      }
    }
    return undefined
  }

  const classId = Number(mercRaw.classId ?? 338)
  const rawExp = Number(readRawStat(13, 'experience') ?? mercRaw.exp ?? 0) || 0
  const explicitLevel = readRawStat(12, 'level')

  // Hireling record lookup (`Hireling.txt`)
  const prelimLevel = explicitLevel && explicitLevel > 0 ? explicitLevel : (world.self.level > 0 ? world.self.level : 1)
  const hireRec = selectHirelingRecord(
    classId,
    world.difficulty,
    prelimLevel,
    typeof mercRaw.hirelingId === 'number' ? mercRaw.hirelingId : undefined,
  )

  // Infer level from exp if not explicitly set (`expPerLvl * (L + 1) * L * L`)
  let mlvl = explicitLevel && explicitLevel > 0 ? explicitLevel : 0
  if (mlvl <= 0) {
    if (rawExp > 0 && hireRec && hireRec.expPerLvl > 0) {
      let inferred = 1
      for (let l = 1; l <= 98; l++) {
        const thresh = hireRec.expPerLvl * (l + 1) * l * l
        if (rawExp >= thresh) inferred = l
        else break
      }
      mlvl = inferred
    } else {
      mlvl = Math.max(1, hireRec?.level ?? (world.self.level > 0 ? world.self.level : 1))
    }
  }

  const finalRec =
    mlvl === prelimLevel
      ? hireRec
      : selectHirelingRecord(
          classId,
          world.difficulty,
          mlvl,
          typeof mercRaw.hirelingId === 'number' ? mercRaw.hirelingId : undefined,
  ) ?? hireRec

  const nextLevelXp =
    finalRec && finalRec.expPerLvl > 0 && mlvl < 98
      ? finalRec.expPerLvl * (mlvl + 2) * (mlvl + 1) * (mlvl + 1)
      : 0

  // D2Game.dll MERCS_SetStats (0x6FC68BA0): HP/Def/AR gain the full per-level value, resists
  // trunc(perLvl*d/4), str/dex/dmg trunc(perLvl*d/8) — shared with the server (issue #1670).
  const deltaLvl = finalRec ? Math.max(0, mlvl - finalRec.level) : 0
  const tableStats = finalRec ? computeHirelingLevelStats113c(finalRec, mlvl) : undefined
  const tableBaseHp = tableStats ? tableStats.hp : 100
  const tableBaseStr = tableStats ? tableStats.str : 0
  const tableBaseDex = tableStats ? tableStats.dex : 0
  const tableBaseDef = tableStats ? tableStats.defense : 0
  const tableBaseAr = tableStats ? tableStats.ar : 0
  const tableBaseMinDmg = tableStats ? tableStats.minDmg : 1
  const tableBaseMaxDmg = tableStats ? tableStats.maxDmg : 2
  const tableBaseResist = tableStats ? tableStats.resist : 0

  const readPoolStat = (statId: number, propKeys: readonly string[]): number | undefined => {
    for (const propKey of propKeys) {
      if (typeof mercRaw[propKey] === 'number' && Number.isFinite(mercRaw[propKey])) {
        return Math.trunc(mercRaw[propKey])
      }
    }
    if (mercUnitForStats?.stats && typeof mercUnitForStats.stats.has === 'function' && mercUnitForStats.stats.has(statId)) {
      const statsObj = mercUnitForStats.stats
      const v = Number(typeof statsObj.getBase === 'function' ? statsObj.getBase(statId) : statsObj.get(statId))
      if (Number.isFinite(v)) return poolStatFixed256ToDisplay(v)
    }
    if (rawStatsMap !== null && rawStatsMap.has(statId)) {
      const v = Number(rawStatsMap.get(statId))
      if (Number.isFinite(v)) return poolStatFixed256ToDisplay(v)
    }
    if (mercRaw.stats && typeof mercRaw.stats === 'object' && !(mercRaw.stats instanceof Map)) {
      if (typeof mercRaw.stats.has === 'function' && mercRaw.stats.has(statId)) {
        const statsObj = mercRaw.stats
        const v = Number(typeof statsObj.getBase === 'function' ? statsObj.getBase(statId) : statsObj.get(statId))
        if (Number.isFinite(v)) return poolStatFixed256ToDisplay(v)
      }
      for (const propKey of propKeys) {
        if (propKey in mercRaw.stats) {
          const v = Number(mercRaw.stats[propKey])
          if (Number.isFinite(v)) return Math.trunc(v)
        }
      }
    }
    return undefined
  }

  const normServerMaxHp = readPoolStat(7, ['maxLife', 'maxHp']) ?? 0
  const baseMaxHp = Math.max(tableBaseHp, normServerMaxHp)
  const baseStr = Math.max(tableBaseStr, readRawStat(0, 'strength') ?? 0)
  const baseDex = Math.max(tableBaseDex, readRawStat(2, 'dexterity') ?? 0)

  // Collect merc equipped items (slots 1=head, 3=torso, 4=rightHand, 5=leftHand)
  const findMercSlot = (slotNum: number): ItemData | undefined => {
    const bySlot = world.containers.mercBySlot?.get(slotNum) ?? world.containers.merc.get(slotNum)
    if (bySlot && (bySlot.bodyLoc || bySlot.equippedSlot || slotNum) === slotNum) return bySlot
    for (const it of world.containers.merc.values()) {
      if ((it.bodyLoc || it.equippedSlot) === slotNum) return it
    }
    return undefined
  }

  const mercDeactivated =
    typeof world.getUnit === 'function' && typeof world.merc?.mercId === 'number'
      ? world.getUnit('monster', world.merc.mercId)?.deactivatedItemIds
      : undefined
  const mercSlots: Array<{ readonly slot: number; readonly item: ItemData }> = []
  for (const s of [1, 3, 4, 5]) {
    const it = findMercSlot(s)
    if (it && isItemUsable(it) && !mercDeactivated?.has(it.id)) mercSlots.push({ slot: s, item: it })
  }
  const activeMercItems = mercSlots.map((s) => s.item)

  let addStr = 0
  let addDex = 0
  let strPerLvl8ths = 0
  let dexPerLvl8ths = 0
  let flatHp256 = 0
  let hpPerLvl256Sum = 0
  let maxHpPct = 0
  let pieceArmorDef = 0
  let flatDef = 0
  let defPerLvl8ths = 0
  let defPct = 0
  let flatAr = 0
  let arPerLvlHalves = 0
  let arPct = 0
  let arPctPerLvlHalves = 0
  let mercAllSkills = readRawStat(127, 'allSkills') ?? 0
  const rawFireRes = readRawStat(39, 'fireResist')
  const rawLightRes = readRawStat(41, 'lightResist')
  const rawColdRes = readRawStat(43, 'coldResist')
  const rawPoisRes = readRawStat(45, 'poisonResist')
  let fireResAdd = 0
  let lightResAdd = 0
  let coldResAdd = 0
  let poisResAdd = 0
  let maxFireAdd = 0
  let maxLightAdd = 0
  let maxColdAdd = 0
  let maxPoisAdd = 0
  let offWeapEdMinPct = 0
  let offWeapEdMaxPct = 0
  let damagePct25 = 0
  let globalMinDmg = 0
  let globalMaxDmg = 0
  let globalFlatDam111 = 0
  let totalFireMin = 0
  let totalFireMax = 0
  let totalLtngMin = 0
  let totalLtngMax = 0
  let totalMagMin = 0
  let totalMagMax = 0
  let totalColdMin = 0
  let totalColdMax = 0
  let poisRateMinSum = 0
  let poisRateMaxSum = 0
  let poisFramesSum = 0
  let poisOverrideFramesSum = 0
  let poisCountSum = 0
  let mercW1: WeaponHandSummary | null = null
  let mercW2: WeaponHandSummary | null = null

  const accumulateStatList = (
    stats: readonly ItemStat[],
    kind: 'weapon' | 'armor' | 'misc' | 'state',
  ): void => {
    let listStat17 = 0
    let listStat18 = 0
    let listHasStat18 = false
    for (const st of stats) {
      switch (st.statId) {
        case 0:
          addStr += st.value
          break
        case 2:
          addDex += st.value
          break
        case 127:
          mercAllSkills += st.value
          break
        // ItemStatCost.txt op=2 per-level stats: 220..223 use opParam=3 (>> 3);
        // 224/225 use opParam=1 (>> 1). Sum across sources before shifting.
        case 220:
          strPerLvl8ths += st.value
          break
        case 221:
          dexPerLvl8ths += st.value
          break
        case 222:
        case 223:
          // Energy/Vitality do not grant mana/HP to hirelings (op 8/9 are players-only, D2Common:0x6FD89530).
          break
        case 224:
          arPerLvlHalves += st.value
          break
        case 225:
          arPctPerLvlHalves += st.value
          break
        case 7:
          // Item/state stat lists always hold maxhp in ValShift-8 internal units (#1639).
          flatHp256 += st.value
          break
        case 76:
          maxHpPct += st.value
          break
        case 216:
          // op 2, op param 3 on ValShift-8 stat: sum across sources before shifting, and do NOT multiply by stat 76.
          hpPerLvl256Sum += st.value
          break
        case 16:
          // Armor/weapon stat 16 is local (op 13); only unit-level/state/set stat 16 applies here.
          if (kind === 'state') defPct += st.value
          break
        case 171:
          if (kind !== 'armor') defPct += st.value
          break
        case 31:
          if (kind !== 'armor') flatDef += st.value
          break
        case 214:
          if (kind !== 'armor') defPerLvl8ths += st.value
          break
        case 19:
          flatAr += st.value
          break
        case 119:
          arPct += st.value
          break
        case 39:
          fireResAdd += st.value
          break
        case 40:
          maxFireAdd += st.value
          break
        case 41:
          lightResAdd += st.value
          break
        case 42:
          maxLightAdd += st.value
          break
        case 43:
          coldResAdd += st.value
          break
        case 44:
          maxColdAdd += st.value
          break
        case 45:
          poisResAdd += st.value
          break
        case 46:
          maxPoisAdd += st.value
          break
        case 17:
          if (kind !== 'weapon') listStat17 += st.value
          break
        case 18:
          if (kind !== 'weapon') {
            listStat18 += st.value
            listHasStat18 = true
          }
          break
        case 25:
          damagePct25 += st.value
          break
        case 21:
        case 23:
          if (kind !== 'weapon') {
            if (st.statId === 23 && stats.some((o) => o.statId === 21)) break
            globalMinDmg += st.value
          }
          break
        case 22:
        case 24:
          if (kind !== 'weapon') {
            if (st.statId === 24 && stats.some((o) => o.statId === 22)) break
            globalMaxDmg += st.value
          }
          break
        case 218:
          if (kind !== 'weapon') {
            globalMaxDmg += Math.floor((st.value * mlvl) / 8)
          }
          break
        case 111:
          if (kind !== 'weapon') {
            globalFlatDam111 += st.value
          }
          break
        case 48:
          totalFireMin += st.value
          break
        case 49:
          totalFireMax += st.value
          break
        case 50:
          totalLtngMin += st.value
          break
        case 51:
          totalLtngMax += st.value
          break
        case 52:
          totalMagMin += st.value
          break
        case 53:
          totalMagMax += st.value
          break
        case 54:
          totalColdMin += st.value
          break
        case 55:
          totalColdMax += st.value
          break
        case 57:
          poisRateMinSum += st.value
          break
        case 58:
          poisRateMaxSum += st.value
          break
        case 59:
          poisFramesSum += st.value
          break
        case 101:
          poisOverrideFramesSum += st.value
          break
        case 326:
          poisCountSum += st.value
          break
      }
    }
    if (kind !== 'weapon') {
      offWeapEdMaxPct += listStat17
      offWeapEdMinPct += listHasStat18 ? listStat18 : listStat17
    }
  }

  for (const { slot, item } of mercSlots) {
    const code = (item.code ?? '').trim().toLowerCase()
    const kind = getItemKind(code)
    const extracted = extractItemAndSocketStats(
      item,
      getSocketChildrenForItem(world, item),
      slot,
      activeMercItems,
    )

    if (kind === 'armor') {
      const defPerLvl = Math.imul(extracted.localDefPerLevel8ths, mlvl) >> 3
      const defPctPerLvl = Math.imul(extracted.localDefPctPerLevel8ths, mlvl) >> 3
      const enh =
        extracted.baseArmorDefense +
        mulDiv113c(extracted.localEdPct, extracted.baseArmorDefense, 100) +
        mulDiv113c(defPctPerLvl, extracted.baseArmorDefense, 100)
      pieceArmorDef += Math.max(0, enh + extracted.localFlatDefense + defPerLvl)
    }

    if (kind === 'weapon' && (slot === 4 || slot === 5)) {
      const wSum = buildWeaponHandSummary(item, extracted.itemStats)
      if (slot === 4) mercW1 = wSum
      else mercW2 = wSum
    }

    accumulateStatList(extracted.itemStats, kind)
  }

  const fullSetBonusStats = computeFullSetBonusStats(activeMercItems)
  if (fullSetBonusStats.length > 0) {
    accumulateStatList(fullSetBonusStats, 'state')
  }

  // Aggregate attached 0xA8 state stat lists on the mercenary unit (and mercRaw.stats if distinct).
  // `attachedStateIds` deduplicates whole state lists across the two mirrors; `attachedStateStatIds`
  // records which stat IDs were actually provided so a metadata-only list (e.g. `stat 351` skill level)
  // does not suppress the numeric fallback for that aura/buff.
  const attachedStateIds = new Set<number>()
  const attachedStateStatIds = new Map<number, Set<number>>()
  const collectAttachedStateLists = (sl: unknown): void => {
    if (
      sl &&
      typeof sl === 'object' &&
      typeof (sl as { stateIds?: unknown }).stateIds === 'function' &&
      typeof (sl as { getStateStats?: unknown }).getStateStats === 'function'
    ) {
      const typed = sl as {
        stateIds(): number[]
        getStateStats(stateId: number): readonly ItemStat[] | undefined
      }
      for (const stateId of typed.stateIds()) {
        if (attachedStateIds.has(stateId)) continue
        const list = typed.getStateStats(stateId)
        if (list && list.length > 0) {
          attachedStateIds.add(stateId)
          const ids = new Set<number>()
          for (const st of list) {
            const sid = Number(st.statId ?? (st as ItemStat & { readonly id?: number }).id ?? -1)
            if (sid >= 0) ids.add(sid)
          }
          attachedStateStatIds.set(stateId, ids)
          accumulateStatList(list, 'state')
        }
      }
    }
  }
  const hasAttachedStateStat = (stateId: number, ...statIds: number[]): boolean => {
    const ids = attachedStateStatIds.get(stateId)
    if (!ids) return false
    return statIds.some((sid) => ids.has(sid))
  }
  collectAttachedStateLists(mercUnitForStats?.stats)
  if (mercRaw.stats !== mercUnitForStats?.stats) {
    collectAttachedStateLists(mercRaw.stats)
  }

  // Merc unit state fallbacks when state bit is active without an explicit 0xA8 state stat list
  // (Battle Orders 32, Shout 26, Defiance 37, Might 33, Concentration 42, Fanaticism 49, Fade 159).
  const mercUnit = mercRaw.mercId ? world.getUnit('monster', mercRaw.mercId) : undefined
  const mercSetStats = finalRec
    ? computeMercSetStats113c(finalRec.subTypeId, mlvl, world.expansion !== false)
    : null
  const resolveMercSkillFallbackLvl = (skillId: number): number => {
    const entry = mercSetStats?.skills.find((s) => s.skillId === skillId)
    if (entry && entry.slvl > 0) {
      return Math.min(99, entry.slvl + Math.max(0, mercAllSkills))
    }
    const rawEntry = finalRec?.skillEntries.find((s) => s.skillId === skillId)
    if (rawEntry) {
      const baseSlvl = Math.min(32, rawEntry.level + (Math.imul(deltaLvl, rawEntry.lvlPerLvl) >> 5))
      if (baseSlvl > 0) return Math.min(99, baseSlvl + Math.max(0, mercAllSkills))
    }
    return 0
  }
  const readStateLevel351 = (stateId: number): number => {
    const list = mercUnitForStats?.stats?.getStateStats?.(stateId)
    const val = list?.find((s) => s.statId === 351)?.value
    return typeof val === 'number' && val > 0 ? Math.trunc(val) : 0
  }

  if (!hasAttachedStateStat(32, 76) && mercUnit?.states.has(32)) {
    const boLvl = Math.max(1, readStateLevel351(32) || (world.self.skills.get(149) ?? 1))
    maxHpPct += 35 + 3 * (boLvl - 1)
  }
  if (!hasAttachedStateStat(26, 171, 16) && mercUnit?.states.has(26)) {
    const shoutLvl = Math.max(1, readStateLevel351(26) || (world.self.skills.get(138) ?? 1))
    defPct += 100 + 10 * (shoutLvl - 1)
  }
  if (!hasAttachedStateStat(37, 171, 16) && mercUnit?.states.has(37)) {
    const defLvl = Math.max(
      1,
      readStateLevel351(37) || resolveMercSkillFallbackLvl(104) || (world.self.skills.get(104) ?? 1),
    )
    defPct += 70 + 10 * (defLvl - 1)
  }
  let fadeRes = 0
  if (!hasAttachedStateStat(159, 39, 41, 43, 45) && mercUnit?.states.has(159)) {
    let fadeLvl = readStateLevel351(159)
    if (fadeLvl <= 0) {
      // Check equipped proc (e.g. Treachery stat 198 `item_skillongethit`, skill 267 Fade).
      for (const { item } of mercSlots) {
        for (const st of [...(item.stats ?? []), ...(item.runewordStats ?? [])]) {
          if (st.statId === 198 && ((st.param ?? 0) >> 6) === 267) {
            fadeLvl = Math.max(fadeLvl, (st.param ?? 0) & 0x3f)
          }
        }
      }
    }
    fadeLvl = Math.max(1, fadeLvl || 1)
    fadeRes = computeDiminishingReturns(10, 75, fadeLvl)
  }

  addStr += Math.imul(strPerLvl8ths, mlvl) >> 3
  addDex += Math.imul(dexPerLvl8ths, mlvl) >> 3
  flatDef += Math.imul(defPerLvl8ths, mlvl) >> 3
  flatAr += Math.imul(arPerLvlHalves, mlvl) >> 1
  arPct += Math.imul(arPctPerLvlHalves, mlvl) >> 1

  const str = Math.max(0, baseStr + addStr)
  const dex = Math.max(0, baseDex + addDex)
  const preOpMaxHp256 = (baseMaxHp << 8) + flatHp256
  const hpPerLvl256 = hpPerLvl256Sum !== 0 ? Math.imul(hpPerLvl256Sum, mlvl) >> 3 : 0
  const maxHp = Math.max(
    1,
    (preOpMaxHp256 + mulDiv113c(maxHpPct, preOpMaxHp256, 100) + hpPerLvl256) >> 8,
  )

  // Merc lifePct is on a 0..128 scale in D2GS (0x0C / 0xAC / 0x6D) or 0..100 scale via S2C 0x7F
  const rawLifePct = typeof mercRaw.lifePct === 'number' ? mercRaw.lifePct : 128
  const lifePctScale = mercRaw.lifePctScale === 100 ? 100 : 128
  const normExplicitLife = readPoolStat(6, ['life', 'hp'])
  // D2Client.dll 0x6FB3EB17..0x6FB3EB2B: integer truncation (no Math.round) of (rosterPct * maxLife) / scale.
  const hp = mercRaw.isDead
    ? 0
    : normExplicitLife !== undefined && normExplicitLife > 0
      ? Math.min(maxHp, normExplicitLife)
      : Math.max(0, Math.min(maxHp, Math.trunc((Math.max(0, rawLifePct) * maxHp) / lifePctScale)))

  // Defense
  const explicitMercDef = readRawStat(31, 'defense') ?? 0
  const baseDefense = Math.max(
    explicitMercDef,
    tableBaseDef + Math.floor(baseDex / 4),
  )
  const rawTotalMercDef =
    Math.max(explicitMercDef, tableBaseDef) +
    Math.floor(dex / 4) +
    pieceArmorDef +
    flatDef
  const defense = Math.max(0, rawTotalMercDef + mulDiv113c(defPct, rawTotalMercDef, 100))

  // Attack Rating
  const baseAttackRating = tableBaseAr + baseDex * 5
  const rawTotalMercAr = tableBaseAr + dex * 5 + flatAr
  const attackRating = Math.max(
    0,
    rawTotalMercAr + mulDiv113c(arPct, rawTotalMercAr, 100),
  )

  // Damage
  const explicitMinDmg = readRawStat(21, 'minDamage') ?? readRawStat(21, 'damageMin') ?? 0
  const explicitMaxDmg = readRawStat(22, 'maxDamage') ?? readRawStat(22, 'damageMax') ?? 0
  const baseMinDamage = Math.max(tableBaseMinDmg, explicitMinDmg)
  const baseMaxDamage = Math.max(tableBaseMaxDmg, explicitMaxDmg)

  const primaryW = mercW1 ?? mercW2
  let wAddedMin = 0
  let wAddedMax = 0
  let lEdMin = 0
  let lEdMax = 0
  if (primaryW && primaryW.isWeapon) {
    const use2H =
      primaryW.isTwoHanded &&
      (!primaryW.isOneOrTwoHanded || (classId !== 560 && classId !== 561) || !mercW2)
    const rawWMin = use2H && primaryW.maxDam2H > 0 ? primaryW.minDam2H : primaryW.minDam1H
    const rawWMax = use2H && primaryW.maxDam2H > 0 ? primaryW.maxDam2H : primaryW.maxDam1H
    const lFlatMin = use2H ? (primaryW.localMin2H || primaryW.localMin1H) : primaryW.localMin1H
    const lFlatMax = use2H ? (primaryW.localMax2H || primaryW.localMax1H) : primaryW.localMax1H
    lEdMin = primaryW.localEdMinPct
    lEdMax = primaryW.localEdMaxPct + Math.floor((primaryW.localMaxEdPerLevel8ths * mlvl) / 8)
    wAddedMin = Math.floor((rawWMin * (100 + lEdMin)) / 100) + lFlatMin
    wAddedMax =
      Math.floor((rawWMax * (100 + lEdMax)) / 100) +
      lFlatMax +
      Math.floor((primaryW.localMaxDamPerLevel8ths * mlvl) / 8)
  }

  // Server raw stats for %ED (D2Client.dll 0x6fb3eb96..0x6fb3ebbc: stat 25 = damagepercent, stat 18 = mindamage_percent, stat 17 = maxdamage_percent)
  const serverStat17 = readRawStat(17, 'enhancedDamage') ?? 0
  const serverStat18 = readRawStat(18, 'minDamagePercent') ?? 0
  const serverStat25 = (readRawStat(25, 'damagePercent') ?? readRawStat(25, 'itemMaxDamagePercent')) ?? 0
  offWeapEdMaxPct += serverStat17
  offWeapEdMinPct += serverStat18 !== 0 ? serverStat18 : serverStat17
  damagePct25 += serverStat25

  // Offensive aura state fallbacks when state bit is active without an explicit 0xA8 state stat list
  if (!hasAttachedStateStat(33, 25) && mercUnit?.states.has(33)) {
    let mightLvl = readStateLevel351(33) || resolveMercSkillFallbackLvl(98)
    if (mightLvl <= 0 && world.self.skills.has(98)) {
      mightLvl = Math.max(1, world.self.skills.get(98) ?? 1)
    }
    if (mightLvl <= 0) {
      mightLvl = 1
    }
    damagePct25 += 40 + 10 * (mightLvl - 1)
  }
  if (!hasAttachedStateStat(42, 25) && mercUnit?.states.has(42)) {
    const concLvl = Math.max(1, readStateLevel351(42) || (world.self.skills.get(113) ?? 1))
    damagePct25 += 60 + 15 * (concLvl - 1)
  }
  if (!hasAttachedStateStat(49, 25) && mercUnit?.states.has(49)) {
    const fanatLvl = Math.max(1, readStateLevel351(49) || (world.self.skills.get(122) ?? 1))
    damagePct25 += Math.floor((50 + 17 * (fanatLvl - 1)) / 2)
  }

  // Stat scaling: Weapons.txt StrBonus/DexBonus if weapon equipped; naked Act 1 Rogue scales with dex, others with str (D2Client.dll 0x6fb3ecc7)
  let statBonus = 0
  if (primaryW && primaryW.isWeapon) {
    const sBonus = primaryW.strBonus ?? 0
    const dBonus = primaryW.dexBonus ?? 0
    statBonus = Math.floor((str * sBonus) / 100) + Math.floor((dex * dBonus) / 100)
  } else {
    statBonus = classId === 271 ? dex : str
  }

  // Total %ED is clamped to minimum -90% per D2Client.dll 0x6fb3ece0..0x6fb3ed06
  const clampedEdi = Math.max(-90, statBonus + damagePct25)
  const totalEdMin = Math.max(-90, clampedEdi + offWeapEdMinPct)
  const totalEdMax = Math.max(-90, clampedEdi + offWeapEdMaxPct)

  // Flat normal damage (+Damage, stat 111, e.g. Grief)
  const totalFlat111 =
    (primaryW?.flatDam111 ?? 0) + globalFlatDam111 + (readRawStat(111, 'itemNormalDamage') ?? 0)

  // Physical damage calculation: D2Game.dll 0x6FCFC530 adds stat 111 (+Damage, e.g. Grief) BEFORE %ED.
  const physMinBase = baseMinDamage + wAddedMin + globalMinDmg + totalFlat111
  const physMaxBase = baseMaxDamage + wAddedMax + globalMaxDmg + totalFlat111
  const physMinDmg = physMinBase + mulDiv113c(totalEdMin, physMinBase, 100)
  const physMaxDmg = physMaxBase + mulDiv113c(totalEdMax, physMaxBase, 100)

  // Poison damage calculation (`D2Client.dll 0x6FB3EDD8..0x6FB3EE52`):
  // - len = stat(0x65=101) > 0 ? stat(101) : trunc(stat(0x3B=59) / max(1, stat(0x146=326)))
  // - poisMin = (rateMin * len) >> 8, poisMax = (rateMax * len) >> 8 (sar 8, no rounding bias, no default 50 frames)
  const totalPoisRateMin = (readRawStat(57, 'poisonMinDamage') ?? 0) + poisRateMinSum
  const totalPoisRateMax = (readRawStat(58, 'poisonMaxDamage') ?? 0) + poisRateMaxSum
  const totalPoisFrames = (readRawStat(59, 'poisonLength') ?? 0) + poisFramesSum
  const totalPoisOverrideFrames =
    (readRawStat(101, 'skillPoisonOverrideLength') ?? 0) + poisOverrideFramesSum
  const totalPoisCount = (readRawStat(326, 'poisonCount') ?? 0) + poisCountSum
  const hasPoisonDmg = totalPoisRateMin !== 0 || totalPoisRateMax !== 0
  let totalPoisMin = 0
  let totalPoisMax = 0
  if (hasPoisonDmg) {
    const effPoisLen =
      totalPoisOverrideFrames > 0
        ? totalPoisOverrideFrames
        : Math.trunc(totalPoisFrames / Math.max(1, totalPoisCount))
    totalPoisMin = (totalPoisRateMin * effPoisLen) >> 8
    totalPoisMax = (totalPoisRateMax * effPoisLen) >> 8
  }

  // Total elemental & poison damage
  const effFireMax = Math.max(totalFireMin, totalFireMax)
  const effLtngMax = Math.max(totalLtngMin, totalLtngMax)
  const effMagMax = Math.max(totalMagMin, totalMagMax)
  const effColdMax = Math.max(totalColdMin, totalColdMax)
  const totalElemMin = totalFireMin + totalLtngMin + totalMagMin + totalColdMin + totalPoisMin
  const totalElemMax = effFireMax + effLtngMax + effMagMax + effColdMax + totalPoisMax

  const minDamage = Math.max(1, physMinDmg + totalElemMin)
  const maxDamage = Math.max(minDamage, physMaxDmg + totalElemMax)

  // Authentic D2Client.dll 0x6fb3ea20 color priority:
  // 1. Base stat 21/22 comparison (0x6fb3ea96): weapon / flat damage vs naked base
  let damageColor: D2ColorCode = 'white'
  if (wAddedMin > 0 || wAddedMax > 0 || globalMinDmg > 0 || globalMaxDmg > 0 || totalFlat111 > 0) {
    damageColor = 'blue'
  } else if (wAddedMin + globalMinDmg < 0 || wAddedMax + globalMaxDmg < 0) {
    damageColor = 'red'
  }
  // 2. Off-weapon & aura %ED check (0x6fb3ebc0: stat 18 + stat 25; natural str/dex at 0x6fb3ecde does NOT change color)
  const netPctMin = offWeapEdMinPct + damagePct25
  const netPctMax = offWeapEdMaxPct + damagePct25
  if (netPctMin < 0 || netPctMax < 0) {
    damageColor = 'red'
  } else if (netPctMin > 0 || netPctMax > 0 || lEdMin > 0 || lEdMax > 0) {
    damageColor = 'blue'
  } else if (lEdMin < 0 || lEdMax < 0) {
    damageColor = 'red'
  }
  // 3. Elemental & poison priority override (`D2Client.dll 0x6FB3ED28..0x6FB3EE48`):
  // Poison (2=green) > Cold (3=blue) > Magic (3=blue) > Lightning (9=yellow) > Fire (1=red)
  if (hasPoisonDmg) {
    damageColor = 'green'
  } else if (effColdMax > 0 || totalColdMin > 0) {
    damageColor = 'blue'
  } else if (effMagMax > 0 || totalMagMin > 0) {
    damageColor = 'blue'
  } else if (effLtngMax > 0 || totalLtngMin > 0) {
    damageColor = 'yellow'
  } else if (effFireMax > 0 || totalFireMin > 0) {
    damageColor = 'red'
  }

  // Resistances (`D2Client.dll 0x6FB3EF7B..0x6FB3EFA2`):
  // LoD applies DifficultyLevels resist penalty (0 / -40 / -100); Classic subtracts 20 (NM) / 50 (Hell).
  const diffPenalty =
    world.expansion === false
      ? world.difficulty === 2
        ? -50
        : world.difficulty === 1
          ? -20
          : 0
      : (RESIST_PENALTY_BY_DIFFICULTY[world.difficulty] ?? 0)
  const maxFireResist = Math.min(95, 75 + maxFireAdd)
  const maxColdResist = Math.min(95, 75 + maxColdAdd)
  const maxLightResist = Math.min(95, 75 + maxLightAdd)
  const maxPoisonResist = Math.min(95, 75 + maxPoisAdd)

  const clampMercRes = (val: number, cap: number): number => Math.max(-100, Math.min(cap, val))
  const baseFireResRaw = rawFireRes !== undefined ? rawFireRes : tableBaseResist
  const baseColdResRaw = rawColdRes !== undefined ? rawColdRes : tableBaseResist
  const baseLightResRaw = rawLightRes !== undefined ? rawLightRes : tableBaseResist
  const basePoisResRaw = rawPoisRes !== undefined ? rawPoisRes : tableBaseResist
  const nakedFireRes = clampMercRes(baseFireResRaw + diffPenalty, 75)
  const nakedColdRes = clampMercRes(baseColdResRaw + diffPenalty, 75)
  const nakedLightRes = clampMercRes(baseLightResRaw + diffPenalty, 75)
  const nakedPoisRes = clampMercRes(basePoisResRaw + diffPenalty, 75)
  const fireResist = clampMercRes(baseFireResRaw + diffPenalty + fireResAdd + fadeRes, maxFireResist)
  const coldResist = clampMercRes(baseColdResRaw + diffPenalty + coldResAdd + fadeRes, maxColdResist)
  const lightResist = clampMercRes(baseLightResRaw + diffPenalty + lightResAdd + fadeRes, maxLightResist)
  const poisonResist = clampMercRes(basePoisResRaw + diffPenalty + poisResAdd + fadeRes, maxPoisonResist)

  // Name resolution via `resolveHirelingName` when `nameId` is present (`D2Client.dll 0x6faf9783`)
  const normMercClassId = classId === 560 ? 561 : classId
  const rawMercClassId = Number(mercRaw.classId ?? mercRaw.hcIdx ?? 0)
  const resolvedTblName =
    typeof mercRaw.nameId === 'number' &&
    mercRaw.nameId >= 0 &&
    (rawMercClassId > 0 || mercRaw.nameId >= 1000)
      ? resolveHirelingName(normMercClassId, mercRaw.nameId, lang)
      : ''
  const isRealMercName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
  const validTblName = isRealMercName(resolvedTblName) ? resolvedTblName : ''
  const rawNameZh = (mercRaw as { nameZh?: string }).nameZh
  const validRawNameZh = isRealMercName(rawNameZh) ? rawNameZh : ''
  const rawNameStr = typeof mercRaw.name === 'string' ? mercRaw.name : undefined
  const validRawNameEn = isRealMercName(rawNameStr) ? (rawNameStr ?? '') : ''
  const typeLabel =
    typeof mercRaw.nameId === 'number' && mercRaw.nameId > 0
      ? (lang === 'CHI' ? `佣兵 #${mercRaw.nameId}` : `Merc #${mercRaw.nameId}`)
      : mercRaw.mercId
        ? (lang === 'CHI' ? `佣兵 #${mercRaw.mercId}` : `Merc #${mercRaw.mercId}`)
        : (lang === 'CHI' ? '佣兵' : 'Mercenary')
  const name =
    lang === 'CHI'
      ? (validRawNameZh || validTblName || validRawNameEn || rawNameStr || typeLabel)
      : (validRawNameEn || validTblName || rawNameStr || typeLabel)

  return {
    name,
    hirelingRecord: finalRec,
    level: mlvl,
    experience: rawExp,
    nextLevelXp,
    hp,
    maxHp,
    lifePct: rawLifePct,
    baseStr,
    str,
    strColor: resolveMercStatColor(str, baseStr),
    baseDex,
    dex,
    dexColor: resolveMercStatColor(dex, baseDex),
    baseMinDamage,
    minDamage,
    baseMaxDamage,
    maxDamage,
    damageColor,
    baseDefense,
    defense,
    defenseColor: resolveMercStatColor(defense, baseDefense),
    baseAttackRating,
    attackRating,
    baseFireResist: nakedFireRes,
    fireResist,
    maxFireResist,
    fireResistColor: resolveMercResColor(fireResist, maxFireResist, nakedFireRes),
    baseColdResist: nakedColdRes,
    coldResist,
    maxColdResist,
    coldResistColor: resolveMercResColor(coldResist, maxColdResist, nakedColdRes),
    baseLightResist: nakedLightRes,
    lightResist,
    maxLightResist,
    lightResistColor: resolveMercResColor(lightResist, maxLightResist, nakedLightRes),
    basePoisonResist: nakedPoisRes,
    poisonResist,
    maxPoisonResist,
    poisonResistColor: resolveMercResColor(poisonResist, maxPoisonResist, nakedPoisRes),
  }
}
