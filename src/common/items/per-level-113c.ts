/**
 * Shared Diablo II v1.13c per-level item stat scaling (`ItemStatCost.txt` `op` 2..5,
 * `D2Common.dll` `0x6FD89530`, `D2Client.dll` `0x6FB046E0` / `0x6FB04E10` `descFunc` 6..10).
 *
 * Most per-level stats (`214..250`) use `op param = 3` (`>> 3`, i.e. `/ 8`), while the four
 * Attack Rating per-level stats (`224 item_tohit_perlevel`, `225 item_tohitpercent_perlevel`,
 * `245 item_tohit_demon_perlevel`, `246 item_tohit_undead_perlevel`) use `op param = 1` (`>> 1`, `/ 2`).
 */

import { RAW_ITEM_STAT_COST, RAW_PROPERTIES } from '../data/canonical-vendor-data.ts'
import { parseTableText } from '../world/acts.ts'
import { parseItemStatCostTable, parsePropertiesTable } from './properties.ts'

export const DEFAULT_PER_LEVEL_OP_PARAM = 3

interface PerLevelOpParamIndex {
  readonly byStatId: ReadonlyMap<number, number>
  readonly byKey: ReadonlyMap<string, number>
}

let cachedIndex: PerLevelOpParamIndex | null = null

function getIndex(): PerLevelOpParamIndex {
  if (cachedIndex) return cachedIndex
  const isc = parseItemStatCostTable(parseTableText(RAW_ITEM_STAT_COST))
  const props = parsePropertiesTable(parseTableText(RAW_PROPERTIES))

  const byStatId = new Map<number, number>()
  const byKey = new Map<string, number>()

  for (const rec of isc.records) {
    if (rec.op >= 2 && rec.op <= 5) {
      const opParam = Number.isFinite(rec.opParam) && rec.opParam >= 0 ? rec.opParam : DEFAULT_PER_LEVEL_OP_PARAM
      byStatId.set(rec.id, opParam)
      const statKey = rec.stat.trim().toLowerCase()
      if (statKey) byKey.set(statKey, opParam)
    }
  }

  for (const prop of props.records) {
    const code = prop.code.trim().toLowerCase()
    if (!code) continue
    const statName = prop.stat1?.trim().toLowerCase()
    if (statName && byKey.has(statName)) {
      byKey.set(code, byKey.get(statName)!)
    }
  }

  cachedIndex = { byStatId, byKey }
  return cachedIndex
}

/** Returns `ItemStatCost.txt` `op param` for a numeric stat ID (defaults to `3` when absent). */
export function getPerLevelOpParamByStatId(statId: number): number {
  return getIndex().byStatId.get(statId) ?? DEFAULT_PER_LEVEL_OP_PARAM
}

/** Returns `ItemStatCost.txt` `op param` for a property code, stat name, or stat ID. */
export function getPerLevelOpParam(codeOrStat: string | number): number {
  if (typeof codeOrStat === 'number') {
    return getPerLevelOpParamByStatId(codeOrStat)
  }
  const norm = codeOrStat.trim().toLowerCase().replace(/^\*/, '')
  return getIndex().byKey.get(norm) ?? DEFAULT_PER_LEVEL_OP_PARAM
}

/**
 * Computes `(Math.trunc(raw) * clvl) >> opParam` matching `D2Common.dll` `0x6FD89530` (`op` 2..5).
 * `raw` is in display-unit precision (stats with `ValShift = 8` such as `216`/`217` must already be shifted right).
 */
export function computePerLevelValue(
  raw: number,
  charLevel = 1,
  opParam = DEFAULT_PER_LEVEL_OP_PARAM,
): number {
  const clvl = charLevel > 0 && Number.isFinite(charLevel) ? Math.max(1, Math.trunc(charLevel)) : 1
  const val = Number.isFinite(raw) ? Math.trunc(raw) : 0
  const shift = Number.isFinite(opParam) ? Math.max(0, Math.min(31, Math.trunc(opParam))) : DEFAULT_PER_LEVEL_OP_PARAM
  return Math.imul(val, clvl) >> shift
}

/** Formats a per-level item property value using its `ItemStatCost.txt` `opParam` shift. */
export function formatPerLevelVal(
  raw: number,
  charLevel = 1,
  opParam = DEFAULT_PER_LEVEL_OP_PARAM,
): string {
  return `${computePerLevelValue(raw, charLevel, opParam)}`
}
