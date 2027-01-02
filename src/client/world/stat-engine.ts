import {
  computeFullSetBonusStats,
  computeItemSetBonusStats,
} from './set-bonuses.ts'
import { resolveOnlineItemReqLevel } from '../../common/items/item-bridge.ts'
import { isItemInactive113c } from '../../common/items/item-types.ts'
import { computeDiminishingReturns } from '../../common/data/calc-ast.ts'
import { mulDiv113c } from '../../common/data/mul-div-113c.ts'
import {
  clampEffectiveSkillLevel113c,
  computeSkillBonusLevel113c,
} from '../../common/skills/skill-bonus-113c.ts'
import {
  calculateBlessedAimStats,
  calculateConcentrationStats,
  calculateDefianceStats,
  calculateFanaticismStats,
  calculateHolyFireStats,
  calculateHolyFreezeStats,
  calculateHolyShockStats,
  calculateMightStats,
  calculateResistColdStats,
  calculateResistFireStats,
  calculateResistLightningStats,
  calculateSalvationStats,
  calculateVigorStats,
} from '../../common/skills/paladin-auras.ts'
/**
 * Character-sheet stat engine (`src/client/ui-model/stat-engine.ts`) — Diablo II v1.13c.
 *
 * One data-driven implementation of the D2Common stat-list machinery used by every character-sheet
 * consumer (player sheet F1–F5, combat F6/F7 via `combat-stats.ts`, merc panel F8 via `merc-stats.ts`).
 *
 * Ground truth (PROJECT.md rules 9–24):
 * - Op engine: D2MOO `D2Common/src/D2StatList.cpp` `sub_6FDB5830` (D2Common.0x6FDB5830), lines 169–436:
 *   accumulate `base + Σ attached lists` (L181–192), capture `nPreviousOpStatValue` BEFORE the op loop
 *   (L199), then run every op whose `op statN` targets the stat, in ItemStatCost row order.
 * - List attachment: `D2COMMON_10475_PostStatToStatList` (D2StatList.cpp L1059–1150) propagates an
 *   attached list's FullStats (item lists after their own item-local ops) into the unit.
 * - Items: only body locs 1..10 give stats; 11/12 (swap set) never do (rules 23–24, D2Game
 *   `D2GAME_ITEMS_UpdateInventoryItems` loop `i < 11`). Broken items give nothing (`ITEMS_CanBeEquipped`
 *   #10839, Items.cpp:4493). Unidentified items carry no magic lists on the wire (Items.cpp:7216
 *   `bServer || IFLAG_IDENTIFIED`); their base defense/damage still apply.
 * - Sockets: jewels contribute their own stat list; gems/runes contribute Gems.txt mods of the property
 *   set selected by the HOST's `gemapplytype` (`ITEMS_GetGemApplyType` #10820, Items.cpp:3236;
 *   ItemMods.cpp PROPMODE_GEM/PROPMODE_RUNE `pProperties[nPropSet]`).
 * - Charms: inventory grid only, ItemTypes ancestry `char` (`ITEMS_IsCharmUsable` @ `0x6fd77090` /
 *   `ITEMS_CheckRequirements` @ `0x6fd76db0` / `ITEMS_GetRequiredLevel` @ `0x6fd76190`), player only,
 *   requiring `identified !== false`, `!broken`, `wearerLevel >= reqLevel`, and unique charm deduplication.
 * - States: every 0xA8 state stat list on the unit (`StatList.getStateStats`, deduped by state id).
 * - Passives (rule 10): the passive state's server list if present, else Skills.txt passivestat/passivecalc
 *   at the effective level (`SKILLS_RefreshSkill` #10940, D2Skills.cpp L512–600), dropped while the skill's
 *   aurastate is on the unit.
 * - Set bonuses (rule 18): excluded until W-D's `computeSetBonusStats` lands (never `item.setBonusStats`).
 *
 * All values are INTERNAL units (ItemStatCost ValShift kept); display = `>> ValShift`.
 */

import type { CharClassId, ItemData, ItemStat } from '../../netproto/index.ts'
import { RAW_ITEM_STAT_COST, RAW_PROPERTIES } from '../../common/data/canonical-vendor-data.ts'
import {
  RAW_ARMOR,
  RAW_DIFFICULTY_LEVELS,
  RAW_ITEM_TYPES,
  RAW_MISC,
  RAW_WEAPONS,
} from '../../common/data/canonical-drop-data.ts'
import { CANONICAL_GEMS_TABLE, type Gem, type GemModifier } from '../../common/items/gems.ts'
import { isA, parseItemTypesTable, type ItemTypeTable } from '../../common/items/item-types.ts'
import {
  parseItemStatCostTable,
  parsePropertiesTable,
  resolveProperty,
  type ItemStatCostRecord,
  type ItemStatCostTable,
  type PropertiesTable,
} from '../../common/items/properties.ts'
import { CANONICAL_CHARSTATS, CHARACTER_CLASS_CODES, type CharacterClassCode } from '../../common/units/classes.ts'
import { parseTable, type D2Table } from '../../common/world/acts.ts'
import type { ClientItemContainers } from './inventory.ts'
import type { StatList } from './stat-list.ts'
import {
  SKILLS_TXT_ROWS,
  STATES_TXT_COLOR_ROWS,
  type SkillsTxtRow,
  type StatesTxtColorFlag,
  type StatesTxtColorRow,
} from '../../common/data/generated-states-skills.ts'

export type { SkillsTxtRow, StatesTxtColorFlag, StatesTxtColorRow }

/** Error raised by every throwing accessor (missing table row/column, unresolved reference). */
export class StatEngineDataError extends Error {
  constructor(message: string) {
    super(`stat-engine: ${message}`)
    this.name = 'StatEngineDataError'
  }
}

// ============================================================================================
// (a) Throwing table accessors (rule 20). Parsed once from the repo's embedded 1.13c tables.
// ============================================================================================

function lazy<T>(build: () => T): () => T {
  let value: T | undefined
  let built = false
  return () => {
    if (!built) {
      value = build()
      built = true
    }
    return value as T
  }
}

const textEncoder = new TextEncoder()
function parseEmbedded(tsv: string): D2Table {
  return parseTable(textEncoder.encode(tsv))
}

function requireColumn(table: D2Table, column: string, tableName: string): number {
  const index = table.header.indexOf(column)
  if (index === -1) throw new StatEngineDataError(`${tableName}: missing column '${column}'`)
  return index
}

/** One parsed ItemStatCost.txt row with the op columns resolved to stat ids. */
export interface IscRow {
  readonly id: number
  readonly name: string
  readonly op: number
  readonly opParam: number
  /** Stat id of `op base` (e.g. 12 `level`), or null when blank. */
  readonly opBase: number | null
  /** Stat ids of `op stat1..3` (blank cells omitted). */
  readonly opStats: readonly number[]
  readonly valShift: number
  /** ISC `damagerelated` column. */
  readonly damageRelated: boolean
}

/** One op that targets a stat (inverse of `op stat1..3`), as D2Common stores `pOpStatData`. */
export interface IscOpSource {
  /** The stat carrying the op (e.g. 76 for maxhp, 3 vitality for maxhp). */
  readonly source: number
  readonly op: number
  readonly opParam: number
  readonly opBase: number | null
}

interface IscIndex {
  readonly table: ItemStatCostTable
  readonly byId: ReadonlyMap<number, IscRow>
  readonly byName: ReadonlyMap<string, IscRow>
  /** target stat id -> ops targeting it, sorted by source stat id (ItemStatCost row order). */
  readonly opSourcesByTarget: ReadonlyMap<number, readonly IscOpSource[]>
}

const ISC_REQUIRED_COLUMNS = ['Stat', 'ID', 'op', 'op param', 'op base', 'op stat1', 'op stat2', 'op stat3', 'ValShift', 'damagerelated']

const getIscIndex = lazy((): IscIndex => {
  const raw = parseEmbedded(RAW_ITEM_STAT_COST)
  for (const c of ISC_REQUIRED_COLUMNS) requireColumn(raw, c, 'ItemStatCost.txt')
  const damageRelatedCol = requireColumn(raw, 'damagerelated', 'ItemStatCost.txt')
  const statCol = requireColumn(raw, 'Stat', 'ItemStatCost.txt')
  const damageRelatedByName = new Map<string, boolean>()
  for (const row of raw.rows) {
    const name = (row[statCol] ?? '').trim()
    if (name !== '') damageRelatedByName.set(name, (row[damageRelatedCol] ?? '').trim() === '1')
  }
  const table = parseItemStatCostTable(raw)
  const records: readonly ItemStatCostRecord[] = table.records
  if (records.length === 0) throw new StatEngineDataError('ItemStatCost.txt: parser returned no records')
  const nameToId = new Map<string, number>()
  for (const r of records) nameToId.set(r.stat, r.id)
  const resolveName = (name: string, context: string): number | null => {
    const trimmed = name.trim()
    if (trimmed === '') return null
    const id = nameToId.get(trimmed)
    if (id === undefined) throw new StatEngineDataError(`ItemStatCost.txt: unresolved '${trimmed}' (${context})`)
    return id
  }
  const byId = new Map<number, IscRow>()
  const byName = new Map<string, IscRow>()
  for (const r of records) {
    if (!Number.isInteger(r.id) || r.id < 0) throw new StatEngineDataError(`ItemStatCost.txt: bad ID for '${r.stat}'`)
    const opStats: number[] = []
    for (const s of [r.opStat1, r.opStat2, r.opStat3]) {
      const id = resolveName(s, `${r.stat}.op stat`)
      if (id !== null) opStats.push(id)
    }
    const damageRelated = damageRelatedByName.get(r.stat)
    if (damageRelated === undefined) throw new StatEngineDataError(`ItemStatCost.txt: no damagerelated cell for '${r.stat}'`)
    const row: IscRow = {
      id: r.id,
      name: r.stat,
      op: r.op,
      opParam: r.opParam,
      opBase: resolveName(r.opBase, `${r.stat}.op base`),
      opStats,
      valShift: r.valShift,
      damageRelated,
    }
    byId.set(row.id, row)
    byName.set(row.name, row)
  }
  const opSourcesByTarget = new Map<number, IscOpSource[]>()
  const sortedIds = [...byId.keys()].sort((a, b) => a - b)
  for (const id of sortedIds) {
    const row = byId.get(id) as IscRow
    if (row.op === 0) continue
    for (const target of row.opStats) {
      const list = opSourcesByTarget.get(target) ?? []
      list.push({ source: row.id, op: row.op, opParam: row.opParam, opBase: row.opBase })
      opSourcesByTarget.set(target, list)
    }
  }
  return { table, byId, byName, opSourcesByTarget }
})

/** ItemStatCost.txt row by id. Throws if missing. */
export function getIscRow(statId: number): IscRow {
  const row = getIscIndex().byId.get(statId)
  if (!row) throw new StatEngineDataError(`ItemStatCost.txt: no row for stat ${statId}`)
  return row
}

/** Ops that target `statId` (D2Common `pOpStatData` of the target), in ItemStatCost row order. */
export function getIscOpSources(statId: number): readonly IscOpSource[] {
  return getIscIndex().opSourcesByTarget.get(statId) ?? []
}

/** The parsed ItemStatCost table (existing `parseItemStatCostTable`). */
export function getItemStatCostTable(): ItemStatCostTable {
  return getIscIndex().table
}

const getPropertiesTable = lazy((): PropertiesTable => parsePropertiesTable(parseEmbedded(RAW_PROPERTIES)))

/** A raw row of Weapons.txt / Armor.txt / Misc.txt with throwing column access. */
export class BaseItemRow {
  constructor(
    readonly tableName: 'Weapons.txt' | 'Armor.txt' | 'Misc.txt',
    private readonly header: readonly string[],
    private readonly cells: readonly string[],
  ) {}

  /** Trimmed cell text. Throws if the column does not exist. */
  text(column: string): string {
    const index = this.header.indexOf(column)
    if (index === -1) throw new StatEngineDataError(`${this.tableName}: missing column '${column}'`)
    return (this.cells[index] ?? '').trim()
  }

  /** Integer cell. Throws if the column is missing, blank or not an integer. */
  int(column: string): number {
    const text = this.text(column)
    const n = Number(text)
    if (text === '' || !Number.isInteger(n)) {
      throw new StatEngineDataError(`${this.tableName} ${this.text('code')}: '${column}' is not an integer ('${text}')`)
    }
    return n
  }

  /**
   * Integer cell where a blank cell is meaningful (the D2 txt loader zero-initialises it, e.g.
   * `2handmindam` on one-handed weapons). Returns null for blank; throws for a missing column or junk.
   */
  intOrBlank(column: string): number | null {
    const text = this.text(column)
    if (text === '') return null
    const n = Number(text)
    if (!Number.isInteger(n)) throw new StatEngineDataError(`${this.tableName} ${this.text('code')}: '${column}'='${text}'`)
    return n
  }
}

interface BaseTableIndex {
  readonly byCode: ReadonlyMap<string, BaseItemRow>
}

function indexBaseTable(tsv: string, tableName: BaseItemRow['tableName']): BaseTableIndex {
  const table = parseEmbedded(tsv)
  const codeCol = requireColumn(table, 'code', tableName)
  const byCode = new Map<string, BaseItemRow>()
  for (const cells of table.rows) {
    const code = (cells[codeCol] ?? '').trim()
    if (code === '') continue
    byCode.set(code, new BaseItemRow(tableName, table.header, cells))
  }
  return { byCode }
}

const getWeaponsIndex = lazy(() => indexBaseTable(RAW_WEAPONS, 'Weapons.txt'))
const getArmorIndex = lazy(() => indexBaseTable(RAW_ARMOR, 'Armor.txt'))
const getMiscIndex = lazy(() => indexBaseTable(RAW_MISC, 'Misc.txt'))

export type ItemBaseTable = 'weapons' | 'armor' | 'misc'

/** The Items.txt-family row of an item code (exactly one of Weapons/Armor/Misc). Throws if none. */
export function getItemBaseRow(code: string): { readonly table: ItemBaseTable; readonly row: BaseItemRow } {
  const weapon = getWeaponsIndex().byCode.get(code)
  if (weapon) return { table: 'weapons', row: weapon }
  const armor = getArmorIndex().byCode.get(code)
  if (armor) return { table: 'armor', row: armor }
  const misc = getMiscIndex().byCode.get(code)
  if (misc) return { table: 'misc', row: misc }
  throw new StatEngineDataError(`no Weapons/Armor/Misc row for item code '${code}'`)
}

interface ItemTypesIndex {
  readonly table: ItemTypeTable
  /** ItemTypes.txt row index (= the engine's item type id) by code. */
  readonly indexByCode: ReadonlyMap<string, number>
  /** Compiled ItemTypes.txt numeric id -> code lookup (inverse of `indexByCode`). */
  readonly codeByIndex: ReadonlyMap<number, string>
}

const getItemTypesIndex = lazy((): ItemTypesIndex => {
  const raw = parseEmbedded(RAW_ITEM_TYPES)
  const nameCol = requireColumn(raw, 'ItemType', 'ItemTypes.txt')
  const codeCol = requireColumn(raw, 'Code', 'ItemTypes.txt')
  const indexByCode = new Map<string, number>()
  const codeByIndex = new Map<number, string>()
  // The D2 txt compiler drops the "Expansion" separator row, so engine type ids after it are one less
  // than the raw row index (ITEMTYPE_JEWEL = 58, ITEMTYPE_HAND_TO_HAND = 67, ITEMTYPE_HAND_TO_HAND2 = 88).
  let typeId = 0
  for (const cells of raw.rows) {
    if ((cells[nameCol] ?? '').trim() === 'Expansion') continue
    const code = (cells[codeCol] ?? '').trim()
    if (code !== '') {
      if (!indexByCode.has(code)) indexByCode.set(code, typeId)
      codeByIndex.set(typeId, code)
    }
    typeId++
  }
  return { table: parseItemTypesTable(raw), indexByCode, codeByIndex }
})

/** ItemTypes.txt row index of a type code (D2 item type id, e.g. the param of mastery passives). */
export function getItemTypeIndex(typeCode: string): number {
  const index = getItemTypesIndex().indexByCode.get(typeCode)
  if (index === undefined) throw new StatEngineDataError(`ItemTypes.txt: no type '${typeCode}'`)
  return index
}

/** Resolves a compiled 1.13c `ItemTypes.txt` numeric ID to its 4-char code (`undefined` if unknown). */
export function getItemTypeCodeById(typeId: number): string | undefined {
  return getItemTypesIndex().codeByIndex.get(typeId)
}

/** ItemTypes.txt Equiv1/Equiv2 ancestry test (existing `isA`). Throws on unknown codes. */
export function itemTypeIsA(typeCode: string, ancestorCode: string): boolean {
  const { table } = getItemTypesIndex()
  if (!table.byCode.has(typeCode)) throw new StatEngineDataError(`ItemTypes.txt: no type '${typeCode}'`)
  if (!table.byCode.has(ancestorCode)) throw new StatEngineDataError(`ItemTypes.txt: no type '${ancestorCode}'`)
  return isA(typeCode, ancestorCode, table)
}

/** True when the item code's `type` or `type2` descends from `ancestorCode` (D2Common ITEMS_CheckItemTypeId). */
export function itemCodeIsA(itemCode: string, ancestorCode: string): boolean {
  const { row } = getItemBaseRow(itemCode)
  const type1 = row.text('type')
  if (type1 === '') throw new StatEngineDataError(`${row.tableName} ${itemCode}: blank 'type'`)
  if (itemTypeIsA(type1, ancestorCode)) return true
  const type2 = row.text('type2')
  return type2 !== '' && itemTypeIsA(type2, ancestorCode)
}

export type Difficulty = 0 | 1 | 2

const DIFFICULTY_ROW_NAMES = ['Normal', 'Nightmare', 'Hell'] as const

const getDifficultyRows = lazy((): readonly { readonly name: string; readonly resistPenalty: number }[] => {
  const table = parseEmbedded(RAW_DIFFICULTY_LEVELS)
  const nameCol = requireColumn(table, 'Name', 'DifficultyLevels.txt')
  const penaltyCol = requireColumn(table, 'ResistPenalty', 'DifficultyLevels.txt')
  const rows = table.rows.map(cells => {
    const name = (cells[nameCol] ?? '').trim()
    const text = (cells[penaltyCol] ?? '').trim()
    const resistPenalty = Number(text)
    if (text === '' || !Number.isInteger(resistPenalty)) {
      throw new StatEngineDataError(`DifficultyLevels.txt: ResistPenalty '${text}' for '${name}'`)
    }
    return { name, resistPenalty }
  })
  DIFFICULTY_ROW_NAMES.forEach((expected, index) => {
    if (rows[index]?.name !== expected) {
      throw new StatEngineDataError(`DifficultyLevels.txt: row ${index} is '${rows[index]?.name}', expected '${expected}'`)
    }
  })
  return rows
})

/** DifficultyLevels.txt row (row index = difficulty 0/1/2). Throws if missing. */
export function getDifficultyLevelRow(difficulty: Difficulty): { readonly name: string; readonly resistPenalty: number } {
  const row = getDifficultyRows()[difficulty]
  if (!row) throw new StatEngineDataError(`DifficultyLevels.txt: no row for difficulty ${difficulty}`)
  return row
}

/** (g) DifficultyLevels.txt `ResistPenalty` (1.13c: 0 / −40 / −100). Applies to players and mercs. */
export function resistPenalty(difficulty: Difficulty): number {
  return getDifficultyLevelRow(difficulty).resistPenalty
}

/** CharStats.txt per-class values the stat engine needs, in the engine's raw units. */
export interface CharStatsRow {
  readonly classCode: CharacterClassCode
  /** CharStats `LifePerVitality` (fourths, e.g. Amazon 12). */
  readonly lifePerVitality: number
  /** CharStats `StaminaPerVitality` (fourths). */
  readonly staminaPerVitality: number
  /** CharStats `ManaPerMagic` (fourths). */
  readonly manaPerMagic: number
  /** CharStats `ToHitFactor`. */
  readonly toHitFactor: number
}

function fourths(value: number, what: string): number {
  const raw = value * 4
  if (!Number.isInteger(raw)) throw new StatEngineDataError(`CharStats: ${what}=${value} is not a multiple of 1/4`)
  return raw
}

const charStatsRowCache = new Map<CharacterClassCode, CharStatsRow>()
/** CharStats.txt row for a class (repo canonical `CANONICAL_CHARSTATS`, 1.13c). Throws if missing. */
export function getCharStatsRow(classCode: CharacterClassCode): CharStatsRow {
  const cached = charStatsRowCache.get(classCode)
  if (cached !== undefined) return cached
  const stats = CANONICAL_CHARSTATS[classCode]
  if (!stats) throw new StatEngineDataError(`CharStats.txt: no class '${classCode}'`)
  const row: CharStatsRow = { classCode, lifePerVitality: fourths(stats.perStatPoint.lifePerVitality, 'LifePerVitality'), staminaPerVitality: fourths(stats.perStatPoint.staminaPerVitality, 'StaminaPerVitality'), manaPerMagic: fourths(stats.perStatPoint.manaPerEnergy, 'ManaPerMagic'), toHitFactor: stats.toHitFactor }
  charStatsRowCache.set(classCode, row)
  return row
}

/** D2 class id (CharStats row index 0..6) → class code. Throws if out of range. */
export function classCodeFromId(classId: CharClassId): CharacterClassCode {
  const code = CHARACTER_CLASS_CODES[classId]
  if (!code) throw new StatEngineDataError(`CharStats.txt: no class id ${classId}`)
  return code
}

const getSkillsIndex = lazy(() => {
  const byId = new Map<number, SkillsTxtRow>()
  const byName = new Map<string, SkillsTxtRow>()
  const passiveStateIds = new Set<number>()
  const passiveSkillIds = new Set<number>()
  for (const row of SKILLS_TXT_ROWS) {
    byId.set(row.id, row)
    byName.set(row.skill, row)
    if (row.passiveState !== null) {
      passiveStateIds.add(row.passiveState)
      if (row.passiveStats.length > 0) passiveSkillIds.add(row.id)
    }
  }
  return { byId, byName, passiveStateIds, passiveSkillIds }
})

/** Skills.txt row (generated subset) by id. Throws if missing. */
export function getSkillsRow(skillId: number): SkillsTxtRow {
  const row = getSkillsIndex().byId.get(skillId)
  if (!row) throw new StatEngineDataError(`Skills.txt: no row for skill ${skillId}`)
  return row
}

/** Skills.txt row by `skill` key. Throws if missing. */
export function getSkillsRowByName(name: string): SkillsTxtRow {
  const row = getSkillsIndex().byName.get(name)
  if (!row) throw new StatEngineDataError(`Skills.txt: no row '${name}'`)
  return row
}

/** True when `stateId` is some skill's Skills.txt `passivestate`. */
export function isPassiveState(stateId: number): boolean {
  return getSkillsIndex().passiveStateIds.has(stateId)
}

const getStatesIndex = lazy(() => {
  const byId = new Map<number, StatesTxtColorRow>()
  const byName = new Map<string, StatesTxtColorRow>()
  for (const row of STATES_TXT_COLOR_ROWS) {
    byId.set(row.id, row)
    byName.set(row.state, row)
  }
  return { byId, byName }
})

/** States.txt row (generated colour subset) by id. Throws if missing. */
export function getStatesRow(stateId: number): StatesTxtColorRow {
  const row = getStatesIndex().byId.get(stateId)
  if (!row) throw new StatEngineDataError(`States.txt: no row for state ${stateId}`)
  return row
}

/** States.txt id by `state` key. Throws if missing. */
export function getStateIdByName(name: string): number {
  const row = getStatesIndex().byName.get(name)
  if (!row) throw new StatEngineDataError(`States.txt: no row '${name}'`)
  return row.id
}

/** Gems.txt row by item code (existing `CANONICAL_GEMS_TABLE`). Throws if missing. */
export function getGemRow(code: string): Gem {
  const gem = CANONICAL_GEMS_TABLE.byCode.get(code)
  if (!gem) throw new StatEngineDataError(`Gems.txt: no row '${code}'`)
  return gem
}

/** True when the item code is a Gems.txt row (gem or rune), i.e. socket mods come from Gems.txt. */
export function isGemsTxtItem(code: string): boolean {
  return CANONICAL_GEMS_TABLE.byCode.has(code)
}

// ============================================================================================
// (f) States.txt colour flags (rule 16)
// ============================================================================================

/** Union of the States.txt colour flags of the given active states. Throws on an unknown state id. */
export function stateColorFlags(activeStates: Iterable<number>): ReadonlySet<StatesTxtColorFlag> {
  const out = new Set<StatesTxtColorFlag>()
  for (const id of activeStates) {
    for (const flag of getStatesRow(id).flags) out.add(flag)
  }
  return out
}

// ============================================================================================
// Stat-list helpers
// ============================================================================================

export function statKey(statId: number, param: number): string {
  return `${statId}:${param}`
}

function isPackableStatKey(statId: number, param: number): boolean {
  return (statId & 0xffff) === statId && param >= -0x100000000 && param <= 0xffffffff && param % 1 === 0
}

/** A mutable flat stat list keyed by (stat, param), values in internal units. */
export class FlatStatList {
  private readonly values = new Map<number, number>()
  private overflow: Map<string, ItemStat> | null = null

  add(statId: number, param: number, value: number): void {
    if (isPackableStatKey(statId, param)) {
      const key = param === 0 ? statId : param * 65536 + statId
      this.values.set(key, (this.values.get(key) ?? 0) + value)
      return
    }
    const ov = this.overflow ?? (this.overflow = new Map<string, ItemStat>())
    const key = statKey(statId, param)
    const prev = ov.get(key)
    ov.set(key, { statId, param, value: (prev ? prev.value : 0) + value })
  }

  addAll(stats: readonly ItemStat[]): void {
    for (let i = 0; i < stats.length; i++) { const s = stats[i]!; this.add(s.statId, s.param, s.value) }
  }

  get(statId: number, param = 0): number {
    return isPackableStatKey(statId, param)
      ? (this.values.get(param === 0 ? statId : param * 65536 + statId) ?? 0)
      : (this.overflow?.get(statKey(statId, param))?.value ?? 0)
  }

  has(statId: number, param = 0): boolean {
    return isPackableStatKey(statId, param)
      ? this.values.has(param === 0 ? statId : param * 65536 + statId)
      : (this.overflow !== null && this.overflow.has(statKey(statId, param)))
  }

  collectSkillGrantParams(out: Set<number>): void {
    for (const [key, value] of this.values) {
      if (value <= 0) continue
      const statId = key & 0xffff
      if (statId === 97 || statId === 107) { const p = (key - statId) / 65536; if (p > 0) out.add(p) }
    }
    if (this.overflow !== null) {
      for (const s of this.overflow.values()) {
        if ((s.statId === 97 || s.statId === 107) && s.value > 0 && s.param > 0) out.add(s.param)
      }
    }
  }

  entries(): ItemStat[] {
    const out: ItemStat[] = []
    for (const [key, value] of this.values) { const id = key & 0xffff; out.push({ statId: id, param: (key - id) / 65536, value }) }
    if (this.overflow !== null) { for (const entry of this.overflow.values()) out.push(entry) }
    return out
  }
}

// ============================================================================================
// (b) ISC op engine (rule 11) — sub_6FDB5830
// ============================================================================================

/** `EvalStatWithOps113c` (`D2Common:0x6FD89530`): integer `mulDiv113c(opStatValue, value, 100)`. */
function statPercentage(value: number, opStatValue: number): number {
  if (opStatValue === 0) return 0
  return mulDiv113c(opStatValue, value, 100)
}

/** Owner of the list being evaluated (D2Common `pStatListEx->pOwner->dwUnitType`). */
export type StatOwnerKind = 'player' | 'monster' | 'item'

export interface OpEngineContext {
  readonly owner: StatOwnerKind
  /** Owner's own stats (`STATLIST_GetBaseStat` of the owner's list). */
  base(statId: number, param: number): number
  /** Attached lists (each one's FullStats), summed by `GetTotalStat` in sub_6FDB5830 L181–192. */
  readonly lists: readonly FlatStatList[]
  /** CharStats row (op 8/9; players only). */
  readonly charStats: CharStatsRow | null
  /**
   * Item owners only: the wearer's total `op base` stat (op 4/5 read `pStatListEx->pUnit` FullStats);
   * null when the item is not on a player/monster.
   */
  readonly wearerTotal: ((statId: number) => number) | null
}

/** Diagnostics for ops the client cannot evaluate (op 6/7 by-time: no day period on the client). */
export interface OpEngineDiagnostic {
  readonly target: number
  readonly source: number
  readonly op: number
}

/**
 * Evaluates the final value of stats on one list owner exactly like D2Common sub_6FDB5830.
 * Results are memoized; the engine is immutable once built.
 */
export class StatOpEngine {
  private memo: Map<number, number> | null = null; private flatMemo: Float64Array | null = null; private flatMask: Uint32Array | null = null
  private memoOverflow: Map<string, number> | null = null
  readonly diagnostics: OpEngineDiagnostic[] = []

  constructor(private readonly ctx: OpEngineContext) {}

  /** Sum of the attached lists only (no base, no ops). */
  listSum(statId: number, param = 0): number {
    let sum = 0
    const lists = this.ctx.lists
    for (let i = 0; i < lists.length; i++) sum += lists[i]!.get(statId, param)
    return sum
  }

  private promoteFlatMemo(memo: Map<number, number>): void {
    const flat = new Float64Array(512); const mask = new Uint32Array(16)
    for (const [k, v] of memo) { if (k >= 0 && k < 512) { flat[k] = v; mask[k >>> 5]! |= 1 << (k & 31) } }
    this.flatMemo = flat; this.flatMask = mask
  }
  /** Final value (internal units) of `(statId, param)`. */
  value(statId: number, param = 0): number {
    if (param === 0 && (statId & 0x1ff) === statId && this.flatMemo !== null) {
      const bit = 1 << (statId & 31); const wi = statId >>> 5
      if ((this.flatMask![wi]! & bit) !== 0) return this.flatMemo[statId]!
      const r = this.evaluate(statId, 0); this.flatMemo[statId] = r; this.flatMask![wi]! |= bit; return r
    }
    if (isPackableStatKey(statId, param)) {
      const key = param === 0 ? statId : param * 65536 + statId
      let memo = this.memo
      const cached = memo?.get(key)
      if (cached !== undefined) return cached
      const result = this.evaluate(statId, param)
      if (memo === null) { memo = new Map<number, number>(); this.memo = memo }
      memo.set(key, result)
      if (param === 0 && (statId & 0x1ff) === statId && this.ctx.owner !== 'item' && this.flatMemo === null && memo.size >= 24) this.promoteFlatMemo(memo)
      return result
    }
    const key = statKey(statId, param)
    const cached = this.memoOverflow?.get(key)
    if (cached !== undefined) return cached
    const result = this.evaluate(statId, param)
    if (this.memoOverflow === null) this.memoOverflow = new Map<string, number>()
    this.memoOverflow.set(key, result)
    return result
  }

  private evaluate(statId: number, param: number): number {
    getIscRow(statId) // throws for unknown stats (sub_6FDB5830 returns 0 for a missing record)
    const ctx = this.ctx
    // L181–192: own base stat + every attached list's total.
    let acc = ctx.base(statId, param) + this.listSum(statId, param);

    const sources = getIscOpSources(statId)
    if (sources.length === 0) return acc
    // L199: nPreviousOpStatValue captured before the op loop.
    let prev = acc
    for (const src of sources) {
      switch (src.op) {
        case 1: {
          // L209–227: any owner; for an item owner the base is the item's own base stat.
          if (ctx.owner === 'item') prev = ctx.base(statId, 0)
          if (prev !== 0) acc += statPercentage(prev, this.value(src.source, 0))
          break
        }
        case 2:
        case 3: {
          // L229–283: players/monsters; (opBase >> ValShift) must be > 0.
          if (ctx.owner === 'item' || src.opBase === null) break
          const shifted = this.value(src.opBase, 0) >> getIscRow(src.opBase).valShift
          if (shifted <= 0) break
          const r = this.value(src.source, 0)
          if (r === 0) break
          const temp = (shifted * r) >> src.opParam
          if (src.op === 2) acc += temp
          else acc = Math.trunc(acc + (temp * prev) / 100.0)
          break
        }
        case 4:
        case 5: {
          // L286–331: item lists attached to a player/monster (`pStatListEx->pUnit`); the unit's own
          // list has no pUnit, so these are item-local.
          if (ctx.owner !== 'item' || ctx.wearerTotal === null || src.opBase === null) break
          const tmp = ctx.wearerTotal(src.opBase) >> getIscRow(src.opBase).valShift
          if (tmp <= 0) break
          const r = this.value(src.source, 0)
          if (r === 0) break
          const temp = (tmp * r) >> src.opParam
          if (src.op === 4) acc += temp
          else acc = Math.trunc(acc + (prev * temp) / 100.0)
          break
        }
        case 6:
        case 7: {
          // L333–355: by-time properties need the act's period of day — not available client-side.
          if (this.value(src.source, 0) !== 0) {
            this.diagnostics.push({ target: statId, source: src.source, op: src.op })
          }
          break
        }
        case 8: {
          // L357–375: players only. (total(src) − own base(src)) · ManaPerMagic << 6.
          if (ctx.owner !== 'player') break
          if (!ctx.charStats) throw new StatEngineDataError('op 8 on a player without CharStats')
          const added = this.value(src.source, 0) - ctx.base(src.source, 0)
          if (added !== 0) acc += (added * ctx.charStats.manaPerMagic) << 6
          break
        }
        case 9: {
          // L377–402: players only. Stamina uses StaminaPerVitality, everything else LifePerVitality.
          if (ctx.owner !== 'player') break
          if (!ctx.charStats) throw new StatEngineDataError('op 9 on a player without CharStats')
          const added = this.value(src.source, 0) - ctx.base(src.source, 0)
          if (added !== 0) {
            const perPoint = statId === 11 ? ctx.charStats.staminaPerVitality : ctx.charStats.lifePerVitality
            acc += (added * perPoint) << 6
          }
          break
        }
        case 11: {
          // L404–411: players/monsters; percentage of the pre-loop accumulated value.
          if (ctx.owner === 'item') break
          if (prev !== 0) acc += statPercentage(prev, this.value(src.source, 0))
          break
        }
        case 13: {
          // L414–428: items only; percentage of the item's own base stat (e.g. ED% on base defense).
          if (ctx.owner !== 'item') break
          prev = ctx.base(statId, 0)
          if (prev !== 0) acc += statPercentage(prev, this.value(src.source, 0))
          break
        }
        default:
          break
      }
    }
    return acc
  }
}

// ============================================================================================
// Skill calc subset (passivecalc) — D2Skills.cpp SKILLS_GetSpecialParamValue / D2Common_11033
// ============================================================================================

/** `lnXY`: Param[X] + (lvl − 1) · Param[Y], 0 when lvl ≤ 0 (SKILLS_GetSpecialParamValue cases 0/2/4/6). */
function calcLinear(params: readonly number[], x: number, y: number, lvl: number): number {
  if (lvl <= 0) return 0
  return paramAt(params, x) + (lvl - 1) * paramAt(params, y)
}

/** `dmXY`: SkillCalc dm12/34/56 → D2Common `0x6FD9DC30` (shared port, issue #1678), 0 when lvl ≤ 0. */
function calcDiminishing(params: readonly number[], x: number, y: number, lvl: number): number {
  return computeDiminishingReturns(paramAt(params, x), paramAt(params, y), lvl)
}

function paramAt(params: readonly number[], oneBased: number): number {
  const value = params[oneBased - 1]
  if (value === undefined) throw new StatEngineDataError(`Skills.txt: no Param${oneBased}`)
  return value
}

export interface PassiveCalcContext {
  readonly skill: SkillsTxtRow
  /** Effective level of `skill` (SKILLS_GetSkillLevel(..., TRUE)). */
  readonly lvl: number
  /** Hard (base) points of any skill (`skill('X'.blvl)`). */
  baseLevelOf(skillId: number): number
  /** Effective level of any skill (`skill('X'.lvl)`). */
  effectiveLevelOf(skillId: number): number
}

/**
 * Evaluate a Skills.txt `passivecalcN` expression. Supported grammar (every form used by the 1.13c
 * passive-state rows): integers, + − * / ( ), `lvl`, `parN`, `lnXY`, `dmXY`,
 * `skill('Name'.blvl|lvl|parN|lnXY|dmXY)`. Integer arithmetic (C `int`, division truncates).
 * Anything else throws.
 */
type CompiledPassiveCalcFn = (ctx: PassiveCalcContext) => number
type CompiledPassiveTermFn = (skill: SkillsTxtRow, lvl: number, ctx: PassiveCalcContext) => number

const PASSIVE_CALC_CACHE_MAX = 2048
const compiledPassiveCalcCache = new Map<string, CompiledPassiveCalcFn>()

function compilePassiveTerm(expr: string, name: string): CompiledPassiveTermFn {
  if (name === 'lvl') return (_skill, lvl) => lvl
  if (name === 'blvl') return (skill, _lvl, ctx) => ctx.baseLevelOf(skill.id)
  let m = /^par([1-8])$/.exec(name)
  if (m) {
    const p1 = Number(m[1])
    return (skill) => paramAt(skill.params, p1)
  }
  m = /^ln([1-8])([1-8])$/.exec(name)
  if (m) {
    const p1 = Number(m[1])
    const p2 = Number(m[2])
    return (skill, lvl) => calcLinear(skill.params, p1, p2, lvl)
  }
  m = /^dm([1-8])([1-8])$/.exec(name)
  if (m) {
    const p1 = Number(m[1])
    const p2 = Number(m[2])
    return (skill, lvl) => calcDiminishing(skill.params, p1, p2, lvl)
  }
  throw new StatEngineDataError(`passivecalc '${expr}': unsupported term '${name}'`)
}

function compilePassiveCalc(expr: string): CompiledPassiveCalcFn {
  const tokens = tokenizeCalc(expr)
  let pos = 0
  const peek = (): string | undefined => tokens[pos]
  const next = (): string => {
    const t = tokens[pos++]
    if (t === undefined) throw new StatEngineDataError(`passivecalc '${expr}': unexpected end`)
    return t
  }
  const primary = (): CompiledPassiveCalcFn => {
    const t = next()
    if (t === '(') {
      const inner = additive()
      if (next() !== ')') throw new StatEngineDataError(`passivecalc '${expr}': expected ')'`)
      return inner
    }
    if (t === '-') {
      const inner = primary()
      return (ctx) => -inner(ctx)
    }
    if (/^\d+$/.test(t)) {
      const num = Number(t)
      return () => num
    }
    if (t === 'skill') {
      if (next() !== '(') throw new StatEngineDataError(`passivecalc '${expr}': expected '(' after skill`)
      const quoted = next()
      const m = /^'(.+)'$/.exec(quoted)
      if (!m) throw new StatEngineDataError(`passivecalc '${expr}': expected quoted skill name`)
      if (next() !== '.') throw new StatEngineDataError(`passivecalc '${expr}': expected '.'`)
      const field = next()
      if (next() !== ')') throw new StatEngineDataError(`passivecalc '${expr}': expected ')'`)
      const skillName = m[1] as string
      const termFn = compilePassiveTerm(expr, field)
      return (ctx) => {
        const other = getSkillsRowByName(skillName)
        return termFn(other, ctx.effectiveLevelOf(other.id), ctx)
      }
    }
    const termFn = compilePassiveTerm(expr, t)
    return (ctx) => termFn(ctx.skill, ctx.lvl, ctx)
  }
  const multiplicative = (): CompiledPassiveCalcFn => {
    let left = primary()
    for (;;) {
      const op = peek()
      if (op === '*') {
        pos++
        const prev = left
        const right = primary()
        left = (ctx) => Math.imul(prev(ctx), right(ctx))
      } else if (op === '/') {
        pos++
        const prev = left
        const right = primary()
        left = (ctx) => {
          const d = right(ctx)
          if (d === 0) throw new StatEngineDataError(`passivecalc '${expr}': division by zero`)
          return Math.trunc(prev(ctx) / d)
        }
      } else {
        return left
      }
    }
  }
  const additive = (): CompiledPassiveCalcFn => {
    let left = multiplicative()
    for (;;) {
      const op = peek()
      if (op === '+') {
        pos++
        const prev = left
        const right = multiplicative()
        left = (ctx) => prev(ctx) + right(ctx)
      } else if (op === '-') {
        pos++
        const prev = left
        const right = multiplicative()
        left = (ctx) => prev(ctx) - right(ctx)
      } else {
        return left
      }
    }
  }
  const compiled = additive()
  if (pos !== tokens.length) throw new StatEngineDataError(`passivecalc '${expr}': trailing '${tokens[pos]}'`)
  return compiled
}

export function evaluatePassiveCalc(expr: string, ctx: PassiveCalcContext): number {
  let compiled = compiledPassiveCalcCache.get(expr)
  if (compiled === undefined) {
    compiled = compilePassiveCalc(expr)
    if (compiledPassiveCalcCache.size >= PASSIVE_CALC_CACHE_MAX) {
      const oldestKey = compiledPassiveCalcCache.keys().next().value
      if (oldestKey !== undefined) compiledPassiveCalcCache.delete(oldestKey)
    }
    compiledPassiveCalcCache.set(expr, compiled)
  }
  return compiled(ctx)
}

function tokenizeCalc(expr: string): string[] {
  const tokens: string[] = []
  const re = /\s*('[^']*'|\d+|[A-Za-z_][A-Za-z0-9_]*|[()+\-*/.])/y
  let at = 0
  while (at < expr.length) {
    if (/^\s*$/.test(expr.slice(at))) break
    re.lastIndex = at
    const m = re.exec(expr)
    if (!m) throw new StatEngineDataError(`passivecalc '${expr}': bad token at ${at}`)
    tokens.push(m[1] as string)
    at = re.lastIndex
  }
  if (tokens.length === 0) throw new StatEngineDataError(`passivecalc '${expr}': empty`)
  return tokens
}

// ============================================================================================
// Items: socket mods, item-level FullStats (d)
// ============================================================================================

/** Gems.txt property set by the host's `gemapplytype` (0 weapon, 1 helm/armor, 2 shield). */
function gemModsForHost(gem: Gem, hostRow: BaseItemRow): readonly GemModifier[] {
  const applyType = hostRow.int('gemapplytype')
  switch (applyType) {
    case 0:
      return gem.weaponMods
    case 1:
      return gem.helmMods
    case 2:
      return gem.shieldMods
    default:
      throw new StatEngineDataError(`${hostRow.tableName} ${hostRow.text('code')}: gemapplytype ${applyType}`)
  }
}

function paramNumber(mod: GemModifier, gemCode: string): number | undefined {
  const raw = mod.param ?? mod.par
  if (raw === undefined || raw === '') return undefined
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n)) throw new StatEngineDataError(`Gems.txt ${gemCode}: non-numeric param '${String(raw)}' on '${mod.code}'`)
  return n
}

/**
 * Stats a Gems.txt item contributes to its host (internal units: `value << ValShift`, matching the
 * explicit `<<= 8` of ItemMods.cpp sub_6FD94AB0 for the ValShift-8 pool stats).
 */
export function gemSocketStats(gemCode: string, hostRow: BaseItemRow): ItemStat[] {
  const gem = getGemRow(gemCode)
  const out: ItemStat[] = []
  for (const mod of gemModsForHost(gem, hostRow)) {
    const resolved = resolveProperty(mod.code, paramNumber(mod, gemCode), mod.min, mod.max, {
      properties: getPropertiesTable(),
      stats: getItemStatCostTable(),
    })
    if (resolved.length === 0) throw new StatEngineDataError(`Properties.txt: unresolved property '${mod.code}' (gem ${gemCode})`)
    for (const r of resolved) {
      const row = getIscRow(r.statId)
      const val = r.value * (1 << row.valShift)
      out.push({ statId: r.statId, param: r.param ?? 0, value: val })
      if (r.statId === 17 && !resolved.some((x) => x.statId === 18)) {
        out.push({ statId: 18, param: r.param ?? 0, value: val })
      }
    }
  }
  return out
}

/** One active (stat-giving) equipped item with its per-item lists and Weapons/Armor/Misc row. */
export interface ActiveEquipmentItem {
  readonly item: ItemData
  /** Body location (1..10 player; merc slots 1/3/4/5). */
  readonly bodyLoc: number
  readonly baseTable: ItemBaseTable
  readonly row: BaseItemRow
  /** Socketed children (`containers.sockets.get(item.id)`). */
  readonly socketChildren: readonly ItemData[]
  /**
   * Flat item-local list: own magic stats + runeword stats (wire lists as received) + socket children
   * (jewels: own stats; gems/runes: Gems.txt mods by host gemapplytype). Excludes set bonuses.
   */
  readonly localStats: readonly ItemStat[]
  /** The item's own base stats (wire `defense` → 31; Weapons.txt damage → 21/22, 23/24, 159/160). */
  readonly baseStats: readonly ItemStat[]
  /** Item FullStats after item-local ops (op 13/4/5/1): value(stat, param). */
  value(statId: number, param?: number): number
  /**
   * True when this item is the secondary off-hand weapon of a dual-wielding player
   * (`D2Client.dll 0x6FB320FB..0x6FB32141`: `bActive = 0`, excluding `damageRelated` stats from unit aggregation).
   */
  readonly isSecondaryDualWieldWeapon?: boolean
  /** All (stat, param) keys present on the item (base ∪ local ∪ item-local op targets), non-zero FullStats values. */
  readonly fullStats: readonly ItemStat[]
  /** Ops on this item the client cannot evaluate (op 6/7 by-time). */
  readonly diagnostics: readonly OpEngineDiagnostic[]
}

/**
 * Weapon base damage stats from Weapons.txt:
 * - Low Quality (`quality === 1`, `D2Common.dll 0x6FD7AF12..0x6FD7AFBE`): `trunc(v * 3 / 4)` clamped to >= 1 (min) or >= 2 (max)
 * - Ethereal (`ITEMMODS_ApplyEthereality`): `trunc(3 * v / 2)`
 */
function weaponBaseStats(item: ItemData, row: BaseItemRow): ItemStat[] {
  const out: ItemStat[] = []
  const isLowQuality = item.quality === 1 || (item.quality as unknown) === 'low'
  const pairs: readonly (readonly [string, number, number])[] = [
    ['mindam', 21, 1],
    ['maxdam', 22, 2],
    ['2handmindam', 23, 1],
    ['2handmaxdam', 24, 2],
    ['minmisdam', 159, 1],
    ['maxmisdam', 160, 2],
  ]
  for (const [column, statId, lowFloor] of pairs) {
    const rawVal = row.intOrBlank(column)
    if (rawVal === null) continue
    let v = rawVal
    if (isLowQuality && v > 0) {
      v = Math.max(lowFloor, Math.trunc((v * 3) / 4))
    }
    if (item.ethereal) {
      v = Math.trunc((3 * v) / 2)
    }
    out.push({ statId, param: 0, value: v })
  }
  return out
}

interface CachedEquipEntry { bodyLoc: number; lvl: number; code: string; def: number | undefined; eth: boolean | undefined; q: number | undefined; rw: boolean | undefined; pc: number | undefined; st: readonly ItemStat[] | undefined; stLen: number; rwSt: readonly ItemStat[] | undefined; rwLen: number; ch: readonly ItemData[]; chLen: number; entry: ActiveEquipmentItem }
const equipItemCache = new WeakMap<ItemData, CachedEquipEntry>()
const EMPTY_SOCKETS: readonly ItemData[] = []

function buildEquipmentItem(
  item: ItemData, bodyLoc: number, containers: ClientItemContainers, wearerTotal: (statId: number) => number, activeEquipped?: readonly ItemData[], wearerLevel = -1,
): ActiveEquipmentItem {
  const children = containers.sockets.get(item.id) ?? EMPTY_SOCKETS
  const canCache = item.quality !== 5 && wearerLevel >= 0
  const stLen = item.stats ? item.stats.length : 0; const rwLen = item.runewordStats ? item.runewordStats.length : 0
  if (canCache) {
    const c = equipItemCache.get(item)
    if (c !== undefined && c.bodyLoc === bodyLoc && c.lvl === wearerLevel && c.code === item.code && c.def === item.defense && c.eth === item.ethereal && c.q === item.quality && c.rw === item.runeword && c.pc === item.poisonCount && c.st === item.stats && c.stLen === stLen && c.rwSt === item.runewordStats && c.rwLen === rwLen && c.ch === children && c.chLen === children.length) return c.entry
  }
  const { table, row } = getItemBaseRow(item.code)
  const local = new FlatStatList()
  // Wire lists as received: the server omits the magic lists of unidentified items (Items.cpp:7216
  // `bServer || IFLAG_IDENTIFIED`), and the runeword list exists only with IFLAG_RUNEWORD.
  local.addAll(item.stats)
  if (item.runeword || (item.runewordStats && item.runewordStats.length > 0)) {
    local.addAll(item.runewordStats)
  }
  if (activeEquipped) {
    local.addAll(computeItemSetBonusStats(item, activeEquipped))
  }
  for (const child of children) {
    if (isItemInactive113c(child)) continue
    if (isGemsTxtItem(child.code) && child.code !== 'jew' && (!child.stats || child.stats.length === 0)) {
      local.addAll(gemSocketStats(child.code, row))
    } else {
      local.addAll(child.stats)
    }
  }
  if (local.get(17, 0) !== 0 && local.get(18, 0) === 0) {
    local.add(18, 0, local.get(17, 0))
  }
  const base = new FlatStatList()
  if (table === 'weapons') {
    base.addAll(weaponBaseStats(item, row))
  } else if (table === 'armor') {
    // D2Client.dll 0x6FB31FF0: simpleExtended (0x02000000) or wire-less armor uses base defense 0 without throwing.
    base.add(31, 0, item.defense ?? 0)
  }
  const engine = new StatOpEngine({
    owner: 'item',
    base: (statId, param) => base.get(statId, param),
    lists: [local],
    charStats: null,
    wearerTotal,
  })
  const keys = new Map<string, { statId: number; param: number }>()
  for (const s of [...base.entries(), ...local.entries()]) keys.set(statKey(s.statId, s.param), { statId: s.statId, param: s.param })
  // Targets of item-local ops on present sources (e.g. 16 → armorclass) are part of FullStats too.
  for (const s of local.entries()) {
    for (const target of getIscRow(s.statId).opStats) keys.set(statKey(target, 0), { statId: target, param: 0 })
  }
  const fullStats: ItemStat[] = []
  for (const { statId, param } of keys.values()) {
    const value = engine.value(statId, param)
    if (value !== 0) fullStats.push({ statId, param, value })
  }
  const built: ActiveEquipmentItem = { item, bodyLoc, baseTable: table, row, socketChildren: children, localStats: local.entries(), baseStats: base.entries(), value: (statId: number, param = 0) => engine.value(statId, param), fullStats, diagnostics: engine.diagnostics }
  if (canCache) equipItemCache.set(item, { bodyLoc, lvl: wearerLevel, code: item.code, def: item.defense, eth: item.ethereal, q: item.quality, rw: item.runeword, pc: item.poisonCount, st: item.stats, stLen, rwSt: item.runewordStats, rwLen, ch: children, chLen: children.length, entry: built })
  return built
}

/** Player stat-giving body locations (rules 23–24): 1..10; 11/12 (swap set) never give stats. */
export const PLAYER_ACTIVE_BODY_LOCS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
/** Mercenary body locations (rule 7b): head 1, torso 3, right arm 4, left arm 5. */
export const MERC_ACTIVE_BODY_LOCS: readonly number[] = [1, 3, 4, 5]

/** (d) Active (stat-giving) equipment of the player or the merc, broken items excluded. */
export function activeEquipment(
  containers: ClientItemContainers,
  unit: 'player' | 'merc',
  wearerLevel: number,
  deactivatedItemIds?: ReadonlySet<number> | undefined,
): ActiveEquipmentItem[] {
  const bySlot = unit === 'player' ? containers.equipmentBySlot : containers.mercBySlot
  const fallbackMap = unit === 'player' ? containers.equipment : containers.merc
  const locs = unit === 'player' ? PLAYER_ACTIVE_BODY_LOCS : MERC_ACTIVE_BODY_LOCS
  const resolvedByLoc = new Array<ItemData | undefined>(13)
  const activeEquipped: ItemData[] = []
  for (let i = 0; i < locs.length; i++) {
    const loc = locs[i]!
    let item = bySlot?.get(loc)
    if (!item && fallbackMap) {
      for (const candidate of fallbackMap.values()) {
        if ((candidate.bodyLoc || candidate.equippedSlot || 0) === loc) { item = candidate; break }
      }
    }
    if (!item || isItemInactive113c(item) || deactivatedItemIds?.has(item.id)) continue
    resolvedByLoc[loc] = item
    activeEquipped.push(item)
  }
  const out: ActiveEquipmentItem[] = []
  const wearerTotal = activeEquipped.length > 0 ? wearerLevelLookup(wearerLevel) : null
  for (let i = 0; i < locs.length; i++) {
    const loc = locs[i]!
    const item = resolvedByLoc[loc]
    if (item !== undefined) out.push(buildEquipmentItem(item, loc, containers, wearerTotal!, activeEquipped, wearerLevel))
  }
  // D2Client.dll 0x6FB320FB..0x6FB32141 (sApplySocketableAndEquipStats):
  // When a player dual-wields two weapons (both slot 4 and slot 5 are weapons, ItemType 0x2D),
  // the off-hand weapon (slot 5) is merged with bActive = 0 so weapon-local damageRelated stats are not double-counted.
  if (unit === 'player') {
    const hasPrimaryWeapon = out.some((e) => e.bodyLoc === 4 && e.baseTable === 'weapons')
    if (hasPrimaryWeapon) {
      for (let i = 0; i < out.length; i++) {
        const entry = out[i]!
        if (entry.bodyLoc === 5 && entry.baseTable === 'weapons') {
          out[i] = { ...entry, isSecondaryDualWieldWeapon: true }
        }
      }
    }
  }
  return out
}

/**
 * Inventory-grid charms (player only): Misc type descending from ItemTypes `char`, identified,
 * not broken, `wearerLevel >= reqLevel`, and unique charms deduplicated by `uniqueItemId`
 * (`D2Common.dll` 1.13c `ITEMS_IsCharmUsable` @ `0x6fd77090` / `ITEMS_CheckRequirements` @ `0x6fd76db0`).
 */
export function activeCharms(
  containers: ClientItemContainers,
  wearerLevel = 0,
  charClass?: CharacterClassCode | string | null,
  deactivatedItemIds?: ReadonlySet<number> | undefined,
): ItemData[] {
  const out: ItemData[] = []
  const seenUniqueCharmIds = new Set<number>()
  for (const item of containers.inventory.values()) {
    if (
      (item.container !== undefined && item.container !== 'inventory') ||
      isItemInactive113c(item) ||
      deactivatedItemIds?.has(item.id)
    ) {
      continue
    }
    if (item.identified === false || (typeof item.flags === 'object' && item.flags !== null && (item.flags as { readonly identified?: boolean }).identified === false)) continue
    if (!itemCodeIsA(item.code, 'char')) continue
    if (wearerLevel > 0) {
      const reqLvl = resolveOnlineItemReqLevel(item, undefined, undefined, charClass)
      if (reqLvl > 0 && wearerLevel < reqLvl) continue
    }
    const isUnique = item.quality === 7 || (item.quality as unknown) === 'unique'
    const uid = item.uniqueItemId ?? (item as { readonly uniqueId?: number }).uniqueId
    if (isUnique && typeof uid === 'number' && uid >= 0) {
      if (seenUniqueCharmIds.has(uid)) continue
      seenUniqueCharmIds.add(uid)
    }
    out.push(item)
  }
  return out
}

// ============================================================================================
// (c) Per-unit aggregation (player + merc)
// ============================================================================================

export type StatSourceKind = 'item' | 'charm' | 'state' | 'passive'

export interface StatSource {
  readonly kind: StatSourceKind
  /** Item id (item/charm), state id (state/passive). */
  readonly id: number
  /** For passives: the skill id; for items: the body loc. */
  readonly detail: number
  readonly stats: FlatStatList
}

/** Minimal unit view the aggregator needs (player self or merc unit). */
export interface StatEngineUnitInput {
  readonly kind: 'player' | 'merc'
  readonly stats: StatList
  /** Optional explicit character/unit level fallback when stat 12 is not populated in `stats`. */
  readonly level?: number | undefined
  readonly activeStates: ReadonlySet<number>
  /** Player only (null for the merc). */
  readonly classId: CharClassId | null
  /** Player only: hard points per skill (0x94 / 0x21 base level). */
  readonly hardSkillLevels: ReadonlyMap<number, number> | null
  readonly containers: ClientItemContainers
  /** Optional item IDs whose StatLists are detached on the unit (`D2Common.#11127`). */
  readonly deactivatedItemIds?: ReadonlySet<number> | undefined
}

export interface SkillLevelResult {
  /** Hard points (0x94 / 0x21 base level; 0 when the unit has no entry). */
  readonly hard: number
  /** SKILLS_GetSkillLevel(pUnit, pSkill, TRUE): hard + SKILLS_GetBonusSkillLevel, floored at 0. */
  readonly effective: number
}

export interface UnitAggregate {
  readonly kind: 'player' | 'merc'
  readonly isPlayer: boolean
  readonly classCode: CharacterClassCode | null
  /** clvl = unit's base stat 12. */
  readonly level: number
  /** Server base value (`stats.getBase`). */
  base(statId: number, param?: number): number
  /** Final value after the op engine with every source attached (internal units). */
  total(statId: number, param?: number): number
  /** Same with every non-passive 0xA8 state list excluded (rule 16 base* values). */
  withoutStates(statId: number, param?: number): number
  /** Flat Σ of the selected source kinds (no base, no ops). */
  flatSum(statId: number, param: number, kinds: readonly StatSourceKind[]): number
  readonly equipment: readonly ActiveEquipmentItem[]
  readonly charms: readonly ItemData[]
  readonly sources: readonly StatSource[]
  /** (e) effective skill level (player; throws for the merc). */
  effectiveSkillLevel(skillId: number, serverBonus?: number): SkillLevelResult
  /** Ops the client could not evaluate (by-time items). */
  readonly diagnostics: readonly OpEngineDiagnostic[]
}

function stateSources(stats: StatList, activeStates: ReadonlySet<number>): StatSource[] {
  const out: StatSource[] = []
  for (const stateId of (typeof stats.stateIds === 'function' ? stats.stateIds() : [])) {
    if (!activeStates.has(stateId)) continue
    const list = stats.getStateStats(stateId)
    if (!list) continue
    const flat = new FlatStatList()
    flat.addAll(list)
    out.push({ kind: isPassiveState(stateId) ? 'passive' : 'state', id: stateId, detail: -1, stats: flat })
  }
  return out
}

const grantParamScratch = new Set<number>()
const itemFlatCache = new WeakMap<readonly ItemStat[], { p?: FlatStatList; s?: FlatStatList; pc: number | undefined }>()
const charmFlatCache = new WeakMap<ItemData, { lvl: number; pc: number | undefined; st: readonly ItemStat[] | undefined; len: number; flat: FlatStatList }>()

function itemFlatList(entry: ActiveEquipmentItem): FlatStatList {
  const sec = entry.isSecondaryDualWieldWeapon === true
  const pc = entry.item.poisonCount
  const slot = itemFlatCache.get(entry.fullStats)
  if (slot !== undefined && slot.pc === pc) { const hit = sec ? slot.s : slot.p; if (hit !== undefined) return hit }
  const flat = new FlatStatList()
  if (sec) {
    for (let i = 0; i < entry.fullStats.length; i++) { const s = entry.fullStats[i]!; if (!getIscRow(s.statId).damageRelated) flat.add(s.statId, s.param, s.value) }
  } else {
    flat.addAll(entry.fullStats)
    const pCount = pc ?? (entry.fullStats.some((s) => s.statId === 57) ? 1 : 0)
    if (pCount > 0 && !entry.fullStats.some((s) => s.statId === 326)) flat.add(326, 0, pCount)
  }
  if (slot !== undefined && slot.pc === pc) { if (sec) slot.s = flat; else slot.p = flat }
  else itemFlatCache.set(entry.fullStats, sec ? { s: flat, pc } : { p: flat, pc })
  return flat
}

function charmFlatList(charm: ItemData, wearerLevel: number): FlatStatList {
  const cLen = charm.stats ? charm.stats.length : 0
  const cached = charmFlatCache.get(charm)
  if (cached !== undefined && cached.lvl === wearerLevel && cached.pc === charm.poisonCount && cached.st === charm.stats && cached.len === cLen) return cached.flat
  const local = new FlatStatList()
  // Wire list as received (unidentified charms carry no magic list on the wire, Items.cpp:7216).
  local.addAll(charm.stats)
  const pCount = charm.poisonCount ?? (charm.stats.some((s) => s.statId === 57) ? 1 : 0)
  if (pCount > 0 && !charm.stats.some((s) => s.statId === 326)) local.add(326, 0, pCount)
  const engine = new StatOpEngine({ owner: 'item', base: () => 0, lists: [local], charStats: null, wearerTotal: wearerLevelLookup(wearerLevel) })
  const flat = new FlatStatList()
  for (const s of local.entries()) flat.add(s.statId, s.param, engine.value(s.statId, s.param))
  charmFlatCache.set(charm, { lvl: wearerLevel, pc: charm.poisonCount, st: charm.stats, len: cLen, flat })
  return flat
}

/**
 * Op 4/5 read the wearer's `op base` stat. Every 1.13c op 4/5 row (214/215/218/219…) uses `level`
 * (stat 12); any other op base is a data error.
 */
function wearerLevelLookup(wearerLevel: number): (statId: number) => number {
  return statId => {
    if (statId !== 12) throw new StatEngineDataError(`op 4/5 with op base ${statId} (only 'level' is supported)`)
    return wearerLevel
  }
}

/**
 * SKILLS_GetBonusSkillLevel (D2Skills.cpp, D2Common.0x6FDB1580) for a player:
 * Skill Shrine +2 (STATE_SHRINE_SKILL) + 127 allskills + [class skill: 83(classId) + 188(page + 8·classId − 1)
 * + min(97(skill), 3)] | [non-class: 97(skill)] + 126(EType) + 107(skill). `pSkill->nLevelBonus` is a
 * server-only field (not on the wire) and is not modelled.
 */
function bonusSkillLevel(total: (id: number, p: number) => number, classId: CharClassId, skill: SkillsTxtRow, activeStates: ReadonlySet<number>, serverBonus = 0): number {
  const classCode = classCodeFromId(classId)
  const isSameClass = skill.charclass === classCode
  return computeSkillBonusLevel113c({
    allSkills: total(127, 0),
    shrineBonus: activeStates.has(getStateIdByName('shrine_skill')) ? 2 : 0,
    serverBonus,
    isSameClass,
    classSkills: isSameClass ? total(83, classId) : 0,
    tabSkills: isSameClass && skill.skillPage !== 0 ? total(188, skill.skillPage + 8 * classId - 1) : 0,
    hasSkillPage: skill.skillPage !== 0,
    oskill: total(97, skill.id),
    elemSkills: skill.eType !== 0 ? total(126, skill.eType) : 0,
    hasElemType: skill.eType !== 0,
    singleSkill: total(107, skill.id),
  })
}

const STATE_META_ONLY_IDS = new Set([169, 350, 351])

function readUnitBaseStat(stats: StatList, hasGetBase: boolean, statId: number, param: number): number {
  return (hasGetBase ? stats.getBase(statId, param) : stats.get(statId, param)) ?? 0
}

function createUnitBaseReader(stats: StatList, hasGetBase: boolean): (statId: number, param?: number) => number {
  return (statId, param = 0) => (hasGetBase ? stats.getBase(statId, param) : stats.get(statId, param)) ?? 0
}

function checkSkillPossession(
  hardLevels: ReadonlyMap<number, number> | null,
  prePassive: StatOpEngine,
  classCode: CharacterClassCode | null,
  skillId: number,
  serverBonus = 0,
): boolean {
  if (!hardLevels) return false
  if ((hardLevels.get(skillId) ?? 0) > 0 || (skillId >= 0 && skillId <= 5) || serverBonus > 0) return true
  if (prePassive.value(97, skillId) > 0) return true
  if (prePassive.value(107, skillId) > 0) {
    const skill = getSkillsRow(skillId)
    if (!skill.charclass || skill.charclass === classCode) return true
  }
  return false
}

function computeEffectiveSkillLevel(
  isPlayer: boolean,
  hardLevels: ReadonlyMap<number, number> | null,
  classId: CharClassId | null,
  classCode: CharacterClassCode | null,
  prePassive: StatOpEngine,
  prePassiveValue: (id: number, p: number) => number,
  activeStates: ReadonlySet<number>,
  skillId: number,
  serverBonus = 0,
): SkillLevelResult {
  if (!isPlayer || hardLevels === null || classId === null) {
    throw new StatEngineDataError('effectiveSkillLevel is only defined for the player')
  }
  const skill = getSkillsRow(skillId)
  const hard = hardLevels.get(skillId) ?? 0
  if (!checkSkillPossession(hardLevels, prePassive, classCode, skillId, serverBonus)) return { hard, effective: 0 }
  const effective = hard + bonusSkillLevel(prePassiveValue, classId, skill, activeStates, serverBonus)
  return { hard, effective: clampEffectiveSkillLevel113c(effective) }
}

function readStateMetaStat(stats: StatList, stateId: number, statId: number): number | undefined {
  if (typeof stats.getStateStats !== 'function') return undefined
  const list = stats.getStateStats(stateId)
  if (!list) return undefined
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i]!
    if (entry.statId === statId && (entry.param ?? 0) === 0) return entry.value
  }
  return undefined
}

function hasServerStateEffectStats(stats: StatList, stateId: number): boolean {
  if (typeof stats.getStateStats !== 'function') return false
  const list = stats.getStateStats(stateId)
  if (!list || list.length === 0) return false
  for (let i = 0; i < list.length; i++) {
    if (!STATE_META_ONLY_IDS.has(list[i]!.statId)) return true
  }
  return false
}

interface BuffFallbackCtx {
  readonly stats: StatList
  readonly hasGetBase: boolean
  readonly activeStates: ReadonlySet<number>
  readonly hardLevels: ReadonlyMap<number, number>
  readonly classId: CharClassId
  readonly classCode: CharacterClassCode | null
  readonly prePassive: StatOpEngine
  readonly prePassiveValue: (id: number, p: number) => number
  readonly sources: StatSource[]
}

function effLevelFromCtx(ctx: BuffFallbackCtx, skillId: number): SkillLevelResult {
  return computeEffectiveSkillLevel(true, ctx.hardLevels, ctx.classId, ctx.classCode, ctx.prePassive, ctx.prePassiveValue, ctx.activeStates, skillId, 0)
}

function resolveBuffFallbackLevel(ctx: BuffFallbackCtx, stateId: number, skillId: number): { readonly eff: number; readonly hard: number } | null {
  if (!ctx.activeStates.has(stateId) || hasServerStateEffectStats(ctx.stats, stateId)) return null
  const modLvl = readStateMetaStat(ctx.stats, stateId, 351)
  const sl = effLevelFromCtx(ctx, skillId)
  const hasModLvl = modLvl !== undefined && modLvl > 0
  const eff = hasModLvl ? modLvl : sl.effective
  if (eff <= 0) return null
  return { eff, hard: hasModLvl ? (sl.effective === modLvl ? sl.hard : 0) : sl.hard }
}

function pushStateStat1(sources: StatSource[], id: number, detail: number, s1: number, v1: number): void {
  const f = new FlatStatList(); f.add(s1, 0, v1); sources.push({ kind: 'state', id, detail, stats: f })
}

function pushStateStat2(sources: StatSource[], id: number, detail: number, s1: number, v1: number, s2: number, v2: number): void {
  const f = new FlatStatList(); f.add(s1, 0, v1); f.add(s2, 0, v2); sources.push({ kind: 'state', id, detail, stats: f })
}

function pushStateStat3(sources: StatSource[], id: number, detail: number, s1: number, v1: number, s2: number, v2: number, s3: number, v3: number): void {
  const f = new FlatStatList(); f.add(s1, 0, v1); f.add(s2, 0, v2); f.add(s3, 0, v3); sources.push({ kind: 'state', id, detail, stats: f })
}

/** Active Paladin/Barbarian/Druid/Assassin buff states without explicit server 0xA8 effect stats. */
function applyPlayerActiveBuffFallbacks(ctx: BuffFallbackCtx): void {
  const { stats, activeStates, hardLevels, sources } = ctx
  let b: { readonly eff: number; readonly hard: number } | null
  if (activeStates.has(3) && (b = resolveBuffFallbackLevel(ctx, 3, 100))) { const r = calculateResistFireStats(b.eff, b.hard); pushStateStat2(sources, 3, 100, 39, r.fireResistPct, 40, r.maxFireResistBonusPct) }
  if (activeStates.has(4) && (b = resolveBuffFallbackLevel(ctx, 4, 105))) { const r = calculateResistColdStats(b.eff, b.hard); pushStateStat2(sources, 4, 105, 43, r.coldResistPct, 44, r.maxColdResistBonusPct) }
  if (activeStates.has(5) && (b = resolveBuffFallbackLevel(ctx, 5, 110))) { const r = calculateResistLightningStats(b.eff, b.hard); pushStateStat2(sources, 5, 110, 41, r.lightningResistPct, 42, r.maxLightningResistBonusPct) }
  if (activeStates.has(8) && (b = resolveBuffFallbackLevel(ctx, 8, 125))) { const r = calculateSalvationStats(b.eff); pushStateStat3(sources, 8, 125, 39, r.fireResistPct, 41, r.lightningResistPct, 43, r.coldResistPct) }
  if (activeStates.has(37) && (b = resolveBuffFallbackLevel(ctx, 37, 104))) pushStateStat1(sources, 37, 104, 171, calculateDefianceStats(b.eff).defensePercent)
  if (activeStates.has(41) && (b = resolveBuffFallbackLevel(ctx, 41, 115))) { const r = calculateVigorStats(b.eff); pushStateStat3(sources, 41, 115, 162, r.maxStaminaPercent, 28, r.staminaRecoveryBonusPct, 67, r.velocityPercent) }
  if (activeStates.has(33) && (b = resolveBuffFallbackLevel(ctx, 33, 98))) pushStateStat1(sources, 33, 98, 25, calculateMightStats(b.eff).damagePercent)
  if (activeStates.has(35) && (b = resolveBuffFallbackLevel(ctx, 35, 102))) { const r = calculateHolyFireStats(b.eff, { resistFire: Math.max(0, hardLevels.get(100) ?? 0), salvation: Math.max(0, hardLevels.get(125) ?? 0) }); pushStateStat2(sources, 35, 102, 48, r.weaponFireMin, 49, r.weaponFireMax) }
  if (activeStates.has(40) && (b = resolveBuffFallbackLevel(ctx, 40, 108))) pushStateStat1(sources, 40, 108, 119, calculateBlessedAimStats(b.eff, b.hard).attackRatingPct)
  if (activeStates.has(42) && (b = resolveBuffFallbackLevel(ctx, 42, 113))) pushStateStat1(sources, 42, 113, 25, calculateConcentrationStats(b.eff).damagePercent)
  if (activeStates.has(43) && (b = resolveBuffFallbackLevel(ctx, 43, 114))) { const r = calculateHolyFreezeStats(b.eff, { resistCold: Math.max(0, hardLevels.get(105) ?? 0), salvation: Math.max(0, hardLevels.get(125) ?? 0) }); pushStateStat2(sources, 43, 114, 54, r.weaponColdMin, 55, r.weaponColdMax) }
  if (activeStates.has(46) && (b = resolveBuffFallbackLevel(ctx, 46, 118))) { const r = calculateHolyShockStats(b.eff, { resistLightning: Math.max(0, hardLevels.get(110) ?? 0), salvation: Math.max(0, hardLevels.get(125) ?? 0) }); pushStateStat2(sources, 46, 118, 50, r.weaponLightningMin, 51, r.weaponLightningMax) }
  if (activeStates.has(49) && (b = resolveBuffFallbackLevel(ctx, 49, 122))) { const r = calculateFanaticismStats(b.eff); pushStateStat3(sources, 49, 122, 25, r.casterDamagePercent, 119, r.attackRatingPct, 68, r.casterIas) }
  if (activeStates.has(15) && (b = resolveBuffFallbackLevel(ctx, 15, 144))) pushStateStat1(sources, 15, 144, 171, 100 + 10 * (b.eff - 1))
  if (activeStates.has(26) && (b = resolveBuffFallbackLevel(ctx, 26, 138))) pushStateStat1(sources, 26, 138, 171, 100 + 10 * (b.eff - 1))
  if (activeStates.has(32) && (b = resolveBuffFallbackLevel(ctx, 32, 149))) { const p = 35 + 3 * (b.eff - 1); pushStateStat3(sources, 32, 149, 76, p, 77, p, 162, p) }
  // Barbarian #152 Berserk (state 95): sets STAT_ARMOR_OVERRIDE_PERCENT (182) = -100.
  if (activeStates.has(95) && !hasServerStateEffectStats(stats, 95)) pushStateStat1(sources, 95, 152, 182, -100)
  if (activeStates.has(139) && (b = resolveBuffFallbackLevel(ctx, 139, 223))) {
    const lycan = effLevelFromCtx(ctx, 224).effective
    const f = new FlatStatList(); f.add(76, 0, 25 + (lycan > 0 ? 20 + 5 * (lycan - 1) : 0)); f.add(162, 0, 25); f.add(68, 0, computeDiminishingReturns(10, 80, b.eff)); f.add(119, 0, 50 + 15 * (b.eff - 1))
    sources.push({ kind: 'state', id: 139, detail: 223, stats: f })
  }
  if (activeStates.has(140) && (b = resolveBuffFallbackLevel(ctx, 140, 228))) {
    const lycan = effLevelFromCtx(ctx, 224).effective
    pushStateStat3(sources, 140, 228, 76, 75 + (lycan > 0 ? 20 + 5 * (lycan - 1) : 0), 25, 55 + 8 * (b.eff - 1), 171, 25 + 6 * (b.eff - 1))
  }
  if (activeStates.has(120) && (b = resolveBuffFallbackLevel(ctx, 120, 232))) {
    const ch = Math.min(Math.floor(b.eff / 2) + 3, Math.max(0, readStateMetaStat(stats, 120, 169) ?? 0))
    if (ch > 0) pushStateStat2(sources, 120, 232, 67, computeDiminishingReturns(10, 70, ch), 60, 4 * ch)
  }
  if (activeStates.has(117) && (b = resolveBuffFallbackLevel(ctx, 117, 233))) {
    const ch = Math.min(Math.floor(b.eff / 2) + 3, Math.max(0, readStateMetaStat(stats, 117, 169) ?? 0))
    if (ch > 0) pushStateStat1(sources, 117, 233, 25, 20 * ch)
  }
  if (activeStates.has(149) && (b = resolveBuffFallbackLevel(ctx, 149, 226))) pushStateStat1(sources, 149, 226, 76, 30 + 5 * (b.eff - 1))
  if (activeStates.has(148) && (b = resolveBuffFallbackLevel(ctx, 148, 236))) pushStateStat2(sources, 148, 236, 25, 20 + 7 * (b.eff - 1), 119, 25 + 7 * (b.eff - 1))
  if (activeStates.has(147) && (b = resolveBuffFallbackLevel(ctx, 147, 246))) pushStateStat1(sources, 147, 246, 131, 50 + 10 * (b.eff - 1))
  // Assassin Shadow Disciplines active buff states (#258 BoS, #267 Fade, #264 Cloak of Shadows, #278 Venom).
  if (activeStates.has(157) && (b = resolveBuffFallbackLevel(ctx, 157, 258))) pushStateStat2(sources, 157, 258, 67, computeDiminishingReturns(15, 70, b.eff), 68, computeDiminishingReturns(15, 60, b.eff))
  if (activeStates.has(159) && (b = resolveBuffFallbackLevel(ctx, 159, 267))) {
    const allRes = computeDiminishingReturns(10, 75, b.eff)
    const f = new FlatStatList(); f.add(39, 0, allRes); f.add(41, 0, allRes); f.add(43, 0, allRes); f.add(45, 0, allRes); f.add(109, 0, computeDiminishingReturns(40, 90, b.eff)); f.add(36, 0, b.eff)
    sources.push({ kind: 'state', id: 159, detail: 267, stats: f })
  }
  if (activeStates.has(153) && (b = resolveBuffFallbackLevel(ctx, 153, 264))) pushStateStat1(sources, 153, 264, 16, 10 + 3 * (b.eff - 1))
  if (activeStates.has(31) && (b = resolveBuffFallbackLevel(ctx, 31, 278))) {
    const eff = b.eff
    const bandAdd = Math.min(Math.max(0, eff - 1), 7) * 6 + Math.min(Math.max(0, eff - 8), 8) * 8 + Math.min(Math.max(0, eff - 16), 6) * 10 + Math.min(Math.max(0, eff - 22), 6) * 12 + Math.max(0, eff - 28) * 14
    const rawMin = (24 + bandAdd) << 6
    const rawMax = (32 + bandAdd) << 6
    let poisMastery = readUnitBaseStat(stats, ctx.hasGetBase, 332, 0)
    for (let i = 0; i < sources.length; i++) poisMastery += sources[i]!.stats.get(332, 0)
    pushStateStat3(sources, 31, 278, 57, rawMin + mulDiv113c(poisMastery, rawMin, 100), 58, rawMax + mulDiv113c(poisMastery, rawMax, 100), 101, 10)
  }
}

/** Build the per-unit aggregate (player: items + charms + states + passives; merc: items + states). */
export function aggregateUnit(input: StatEngineUnitInput): UnitAggregate {
  const isPlayer = input.kind === 'player'
  const stats = input.stats
  const hasGetBase = typeof stats.getBase === 'function'
  const statLevel = stats.has(12) ? (hasGetBase ? stats.getBase(12) : stats.get(12)) : 0
  const level = typeof input.level === 'number' && input.level > 0 ? input.level : statLevel > 0 ? statLevel : 1
  const classCode = isPlayer ? classCodeFromId(requireClassId(input.classId)) : null
  const charStats = classCode ? getCharStatsRow(classCode) : null

  const equipment = activeEquipment(input.containers, input.kind, level, input.deactivatedItemIds)
  const charms = isPlayer && input.containers.inventory.size > 0 ? activeCharms(input.containers, level, classCode, input.deactivatedItemIds) : EMPTY_SOCKETS
  const sources: StatSource[] = []
  let hasSetEquip = false
  for (let i = 0; i < equipment.length; i++) {
    const e = equipment[i]!
    if (e.item.quality === 5) hasSetEquip = true
    sources.push({ kind: 'item', id: e.item.id, detail: e.bodyLoc, stats: itemFlatList(e) })
  }
  for (let i = 0; i < charms.length; i++) {
    const c = charms[i]!
    sources.push({ kind: 'charm', id: c.id, detail: -1, stats: charmFlatList(c, level) })
  }
  if (hasSetEquip) {
    const setBonuses = computeFullSetBonusStats(equipment.map(e => e.item))
    if (setBonuses.length > 0) {
      const f = new FlatStatList()
      f.addAll(setBonuses)
      sources.push({ kind: 'passive', id: -1, detail: 0, stats: f })
    }
  }

  const fromStates = input.activeStates.size > 0 ? stateSources(stats, input.activeStates) : []
  for (let i = 0; i < fromStates.length; i++) sources.push(fromStates[i]!)

  // Barbarian #155 Battle Command (state 51): +1 to All Skills (stat 127 item_allskills).
  if (isPlayer && input.activeStates.has(51)) {
    let hasServerBcAllSkills = false
    for (let i = 0; i < fromStates.length; i++) {
      const s = fromStates[i]!
      if (s.kind === 'state' && s.id === 51 && s.stats.has(127, 0)) { hasServerBcAllSkills = true; break }
    }
    if (!hasServerBcAllSkills) pushStateStat1(sources, 51, 155, 127, 1)
  }

  const base = createUnitBaseReader(stats, hasGetBase)
  const owner: StatOwnerKind = isPlayer ? 'player' : 'monster'
  const prePassiveCount = sources.length
  const preLists = new Array<FlatStatList>(prePassiveCount)
  for (let i = 0; i < prePassiveCount; i++) preLists[i] = sources[i]!.stats

  // +skills stats carry no ops: a pre-passive engine gives their totals (no circularity with passives).
  const prePassive = new StatOpEngine({ owner, base, lists: preLists, charStats, wearerTotal: null })
  const prePassiveValue = createPrePassiveValueReader(prePassive)
  const hardLevels = input.hardSkillLevels
  const classId = input.classId

  // Passives (rule 10), player only, for possessed skills (hard > 0, singleskill 107, or oskill 97) without a server-sent passive list.
  if (isPlayer && hardLevels !== null) {
    let serverPassiveStates: Set<number> | null = null
    for (let i = 0; i < fromStates.length; i++) {
      const s = fromStates[i]!
      if (s.kind === 'passive') {
        if (serverPassiveStates === null) serverPassiveStates = new Set<number>()
        serverPassiveStates.add(s.id)
      }
    }
    const passiveSkillIds = getSkillsIndex().passiveSkillIds
    let candidatePassiveIds: Set<number> | null = null
    for (const [id, pts] of hardLevels) { if (pts > 0 && passiveSkillIds.has(id)) (candidatePassiveIds ??= new Set<number>()).add(id) }
    if (grantParamScratch.size > 0) grantParamScratch.clear()
    for (let i = 0; i < sources.length; i++) sources[i]!.stats.collectSkillGrantParams(grantParamScratch)
    if (typeof stats.collectSkillGrantParams === 'function') stats.collectSkillGrantParams(grantParamScratch)
    else if (typeof stats.entries === 'function') {
      for (const st of stats.entries()) { if ((st.statId === 97 || st.statId === 107) && st.value > 0 && (st.param ?? 0) > 0) grantParamScratch.add(st.param ?? 0) }
    }
    for (const id of grantParamScratch) { if (passiveSkillIds.has(id)) (candidatePassiveIds ??= new Set<number>()).add(id) }
    if (grantParamScratch.size > 0) grantParamScratch.clear()
    if (candidatePassiveIds !== null) {
      const baseLevelOf = createHardLevelReader(hardLevels)
      const effectiveLevelOf = createEffLevelNumReader(hardLevels, classId, classCode, prePassive, prePassiveValue, input.activeStates)
      for (const skillId of candidatePassiveIds) {
        if (!checkSkillPossession(hardLevels, prePassive, classCode, skillId)) continue
        const skill = getSkillsRow(skillId)
        if (skill.passiveState === null || skill.passiveStats.length === 0) continue
        if (serverPassiveStates !== null && serverPassiveStates.has(skill.passiveState)) continue
        if (skill.auraState !== null && input.activeStates.has(skill.auraState)) continue
        const lvl = computeEffectiveSkillLevel(true, hardLevels, classId, classCode, prePassive, prePassiveValue, input.activeStates, skillId).effective
        if (lvl <= 0) continue
        const flat = new FlatStatList()
        const param = skill.passiveItype === '' ? 0 : getItemTypeIndex(skill.passiveItype)
        const calcCtx: PassiveCalcContext = { skill, lvl, baseLevelOf, effectiveLevelOf }
        for (let i = 0; i < skill.passiveStats.length; i++) {
          const ps = skill.passiveStats[i]!
          flat.add(ps.stat, param, evaluatePassiveCalc(ps.calc, calcCtx))
        }
        sources.push({ kind: 'passive', id: skill.passiveState, detail: skillId, stats: flat })
      }
    }
    if (input.activeStates.size > 0 && classId !== null) {
      applyPlayerActiveBuffFallbacks({ stats, hasGetBase, activeStates: input.activeStates, hardLevels, classId, classCode, prePassive, prePassiveValue, sources })
    }
  }

  let totalEngine: StatOpEngine
  if (sources.length === prePassiveCount) {
    totalEngine = prePassive
  } else {
    const allLists = new Array<FlatStatList>(sources.length)
    for (let i = 0; i < sources.length; i++) allLists[i] = sources[i]!.stats
    totalEngine = new StatOpEngine({ owner, base, lists: allLists, charStats, wearerTotal: null })
  }
  return new UnitAggregateImpl(input.kind, isPlayer, classCode, level, base, equipment, charms, sources, owner, charStats, input.activeStates, hardLevels, classId, prePassive, prePassiveValue, totalEngine)
}

class UnitAggregateImpl implements UnitAggregate {
  private _noStateEngine: StatOpEngine | null = null
  readonly kind: 'player' | 'merc'; readonly isPlayer: boolean; readonly classCode: CharacterClassCode | null; readonly level: number
  readonly base: (statId: number, param?: number) => number; readonly equipment: readonly ActiveEquipmentItem[]; readonly charms: readonly ItemData[]; readonly sources: readonly StatSource[]
  private readonly owner: StatOwnerKind; private readonly charStats: CharStatsRow | null; private readonly activeStates: ReadonlySet<number>
  private readonly hardLevels: ReadonlyMap<number, number> | null; private readonly classId: CharClassId | null
  private readonly prePassive: StatOpEngine; private readonly prePassiveValue: (id: number, p: number) => number; private readonly totalEngine: StatOpEngine
  constructor(kind: 'player' | 'merc', isPlayer: boolean, classCode: CharacterClassCode | null, level: number, base: (statId: number, param?: number) => number, equipment: readonly ActiveEquipmentItem[], charms: readonly ItemData[], sources: readonly StatSource[], owner: StatOwnerKind, charStats: CharStatsRow | null, activeStates: ReadonlySet<number>, hardLevels: ReadonlyMap<number, number> | null, classId: CharClassId | null, prePassive: StatOpEngine, prePassiveValue: (id: number, p: number) => number, totalEngine: StatOpEngine) {
    this.kind = kind; this.isPlayer = isPlayer; this.classCode = classCode; this.level = level; this.base = base; this.equipment = equipment; this.charms = charms; this.sources = sources
    this.owner = owner; this.charStats = charStats; this.activeStates = activeStates; this.hardLevels = hardLevels; this.classId = classId; this.prePassive = prePassive; this.prePassiveValue = prePassiveValue; this.totalEngine = totalEngine
  }
  total(statId: number, param = 0): number {
    if (statId === 31 && param === 0 && (this.activeStates.has(95) || this.totalEngine.value(182, 0) <= -100)) return 0
    return this.totalEngine.value(statId, param)
  }
  withoutStates(statId: number, param = 0): number {
    let eng = this._noStateEngine
    if (eng === null) {
      let hasState = false
      for (let i = 0; i < this.sources.length; i++) { if (this.sources[i]!.kind === 'state') { hasState = true; break } }
      if (!hasState) eng = this.totalEngine
      else {
        const lists: FlatStatList[] = []; for (let i = 0; i < this.sources.length; i++) { const s = this.sources[i]!; if (s.kind !== 'state') lists.push(s.stats) }
        eng = new StatOpEngine({ owner: this.owner, base: (id, p) => this.base(id, p), lists, charStats: this.charStats, wearerTotal: null })
      }
      this._noStateEngine = eng
    }
    return eng.value(statId, param)
  }
  flatSum(statId: number, param: number, kinds: readonly StatSourceKind[]): number {
    let sum = 0
    for (let i = 0; i < this.sources.length; i++) { const s = this.sources[i]!; if (kinds.includes(s.kind)) sum += s.stats.get(statId, param) }
    return sum
  }
  effectiveSkillLevel(skillId: number, serverBonus = 0): SkillLevelResult {
    return computeEffectiveSkillLevel(this.isPlayer, this.hardLevels, this.classId, this.classCode, this.prePassive, this.prePassiveValue, this.activeStates, skillId, serverBonus)
  }
  get diagnostics(): readonly OpEngineDiagnostic[] {
    const out: OpEngineDiagnostic[] = []
    for (let i = 0; i < this.equipment.length; i++) out.push(...this.equipment[i]!.diagnostics)
    out.push(...this.totalEngine.diagnostics)
    if (this._noStateEngine !== null && this._noStateEngine !== this.totalEngine) out.push(...this._noStateEngine.diagnostics)
    return out
  }
}

function createPrePassiveValueReader(prePassive: StatOpEngine): (id: number, p: number) => number { return (id, p) => prePassive.value(id, p) }
function createHardLevelReader(hardLevels: ReadonlyMap<number, number>): (id: number) => number { return id => hardLevels.get(id) ?? 0 }
function createEffLevelNumReader(
  hardLevels: ReadonlyMap<number, number>, classId: CharClassId | null, classCode: CharacterClassCode | null,
  prePassive: StatOpEngine, prePassiveValue: (id: number, p: number) => number, activeStates: ReadonlySet<number>,
): (id: number) => number { return id => computeEffectiveSkillLevel(true, hardLevels, classId, classCode, prePassive, prePassiveValue, activeStates, id).effective }

function requireClassId(classId: CharClassId | null): CharClassId {
  if (classId === null) throw new StatEngineDataError('player class not assigned yet')
  return classId
}
