/**
 * Authoritative v1.13c kernel frame snapshot sampler and strict comparator shared across:
 * - `tools/oracle/kern-replay/replay-113c.ts` (K1–K6 snapshot replay)
 * - `tools/oracle/import-play-recording.ts` (`createUnitStateProbe` across all play recordings)
 *
 * Purity invariant: this module MUST have zero transitive imports from `src/server/` or
 * `src/common/` (verified by `tests/oracle/k1/replay-purity.test.ts` and
 * `tests/arch/boundaries.test.ts`).
 */

import type { Memory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  D2DynamicPathStrc,
  D2GameStrc,
  D2StaticPathStrc,
  D2StatListExStrc,
  D2StatListStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
// Ensure items.ts is entered before statlist.ts so circular Vite SSR ESM init completes statlist.ts before items.ts populates top-level mod tables.
import '../../../src/d2kern-113c/common/items.ts'
import {
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetRoom113c } from '../../../src/d2kern-113c/common/unit.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../../src/d2kern-113c/common/dungeon.ts'
import {
  diffItemFrameRows,
  diffS2cFramePackets,
  type TraceDmgEvent,
  type TraceDotEvent,
  type TraceFrame,
  type TraceHeader,
  type UnitRow,
} from './trace-diff.ts'

/** Active state upper bound matching `d2oracle.c` (`g_nstates = 183`, states `0..182`). */
export const ORACLE_STATE_COUNT_113C = 183

const SAMPLED_KEYS_113C = [0, 1, 3] as const
const STATLIST_FLAG_EXTENDED_113C = 0x80000000
const POS_FIELDS_113C = new Set(['id', 'class', 'mode', 'x', 'y'])

/**
 * `type`: current hook - `tN` lists units with `dwUnitType == N` over all 5 hash lists (header has
 * the `level` column). `list`: goldens recorded before commit eb4aa6a2 - `tN` lists every unit of
 * hash list N (list 3 holds the items), identified by the missing `level` column.
 */
export type SampleMode113c = 'type' | 'list'

export function sampleMode113c(header: TraceHeader): SampleMode113c {
  return header.unitFields.includes('level') ? 'type' : 'list'
}

export function unitXY113c(m: Memory113c, pUnit: number): [number, number] {
  const t = m.get(pUnit, D2UnitStrc.dwUnitType)
  const pPath = m.get(pUnit, D2UnitStrc.pPath)
  if (pPath === 0) return [0, 0]
  if (t === 2 || t === 4 || t === 5) {
    return [m.get(pPath, D2StaticPathStrc.nPosX), m.get(pPath, D2StaticPathStrc.nPosY)]
  }
  return [m.get(pPath, D2DynamicPathStrc.wPosX), m.get(pPath, D2DynamicPathStrc.wPosY)]
}

export function unitRow113c(
  m: Memory113c,
  header: TraceHeader,
  pUnit: number,
  key: number,
): UnitRow {
  const t = m.get(pUnit, D2UnitStrc.dwUnitType)
  const [x, y] = unitXY113c(m, pUnit)
  const row: number[] = []
  for (const field of header.unitFields) {
    switch (field) {
      case 'id':
        row.push(m.get(pUnit, D2UnitStrc.dwUnitId))
        break
      case 'class':
        row.push(m.get(pUnit, D2UnitStrc.dwClassId))
        break
      case 'mode':
        row.push(m.get(pUnit, D2UnitStrc.dwAnimMode))
        break
      case 'x':
        row.push(x)
        break
      case 'y':
        row.push(y)
        break
      case 'seedLo':
        row.push(m.get(pUnit, D2UnitStrc.seedLo))
        break
      case 'seedHi':
        row.push(m.get(pUnit, D2UnitStrc.seedHi))
        break
      case 'level': {
        // Hook: types other than missiles/items -> DUNGEON_GetLevelIdFromRoom(UNITS_GetRoom(u)), else -1.
        let lvl = -1
        if (t !== 3 && t !== 4) {
          const pRoom = UNITS_GetRoom113c(m, pUnit)
          if (pRoom !== 0) lvl = DUNGEON_GetLevelIdFromRoom113c(m, pRoom)
        }
        row.push(lvl)
        break
      }
      default:
        throw new Error(`sampleFrame: unsupported unit field '${field}'`)
    }
  }
  if (key === 0 || key === 1) {
    for (const stat of header.statIds) row.push(STATLIST_GetUnitStat113c(m, pUnit, stat, 0) | 0)
  }
  return row
}

export function itemRow113c(m: Memory113c, header: TraceHeader, pUnit: number): UnitRow {
  const [x, y] = unitXY113c(m, pUnit)
  const itd = m.u32((pUnit + 0x14) >>> 0) >>> 0
  const itemFields = header.itemFields ?? []
  const row: number[] = []
  for (const field of itemFields) {
    switch (field) {
      case 'id':
        row.push(m.get(pUnit, D2UnitStrc.dwUnitId) >>> 0)
        break
      case 'class':
        row.push(m.get(pUnit, D2UnitStrc.dwClassId) >>> 0)
        break
      case 'mode':
        row.push(m.get(pUnit, D2UnitStrc.dwAnimMode) >>> 0)
        break
      case 'x':
        row.push(x >>> 0)
        break
      case 'y':
        row.push(y >>> 0)
        break
      case 'seedLo':
        row.push(m.get(pUnit, D2UnitStrc.seedLo) >>> 0)
        break
      case 'seedHi':
        row.push(m.get(pUnit, D2UnitStrc.seedHi) >>> 0)
        break
      case 'itemSeedLo':
        row.push(itd !== 0 ? (m.u32((itd + 0x04) >>> 0) >>> 0) : 0)
        break
      case 'itemSeedHi':
        row.push(itd !== 0 ? (m.u32((itd + 0x08) >>> 0) >>> 0) : 0)
        break
      case 'initSeed':
        row.push(itd !== 0 ? (m.u32((itd + 0x10) >>> 0) >>> 0) : 0)
        break
      case 'ownerId':
        row.push(itd !== 0 ? (m.u32((itd + 0x0c) >>> 0) | 0) : -1)
        break
      case 'quality':
        row.push(itd !== 0 ? (m.u32((itd + 0x00) >>> 0) >>> 0) : 0)
        break
      case 'ilvl':
        row.push(itd !== 0 ? (m.u32((itd + 0x2c) >>> 0) >>> 0) : 0)
        break
      case 'itemFlags':
        row.push(itd !== 0 ? (m.u32((itd + 0x18) >>> 0) >>> 0) : 0)
        break
      case 'cmdFlags':
        row.push(itd !== 0 ? (m.u32((itd + 0x14) >>> 0) >>> 0) : 0)
        break
      case 'fileIndex':
        row.push(itd !== 0 ? (m.u32((itd + 0x28) >>> 0) | 0) : 0)
        break
      case 'itemFormat':
        row.push(itd !== 0 ? m.u16((itd + 0x30) >>> 0) : 0)
        break
      case 'rarePrefix':
        row.push(itd !== 0 ? m.u16((itd + 0x32) >>> 0) : 0)
        break
      case 'rareSuffix':
        row.push(itd !== 0 ? m.u16((itd + 0x34) >>> 0) : 0)
        break
      case 'autoPrefix':
        row.push(itd !== 0 ? m.u16((itd + 0x36) >>> 0) : 0)
        break
      case 'magicPrefix0':
        row.push(itd !== 0 ? m.u16((itd + 0x38) >>> 0) : 0)
        break
      case 'magicPrefix1':
        row.push(itd !== 0 ? m.u16((itd + 0x3a) >>> 0) : 0)
        break
      case 'magicPrefix2':
        row.push(itd !== 0 ? m.u16((itd + 0x3c) >>> 0) : 0)
        break
      case 'magicSuffix0':
        row.push(itd !== 0 ? m.u16((itd + 0x3e) >>> 0) : 0)
        break
      case 'magicSuffix1':
        row.push(itd !== 0 ? m.u16((itd + 0x40) >>> 0) : 0)
        break
      case 'magicSuffix2':
        row.push(itd !== 0 ? m.u16((itd + 0x42) >>> 0) : 0)
        break
      case 'bodyLoc':
        row.push(itd !== 0 ? m.u8((itd + 0x44) >>> 0) : 0)
        break
      case 'itemPage':
        row.push(itd !== 0 ? m.u8((itd + 0x45) >>> 0) : 0xff)
        break
      case 'earLevel':
        row.push(itd !== 0 ? m.u8((itd + 0x48) >>> 0) : 0)
        break
      case 'invGfxIdx':
        row.push(itd !== 0 ? m.u8((itd + 0x49) >>> 0) : 0xff)
        break
      default:
        throw new Error(`sampleFrame: unsupported item field '${field}'`)
    }
  }
  const slex = m.u32((pUnit + 0x5c) >>> 0) >>> 0
  if (slex !== 0) {
    const slOff = (m.u32((slex + 0x10) >>> 0) & STATLIST_FLAG_EXTENDED_113C) !== 0 ? 0x48 : 0x24
    const stats = m.u32((slex + slOff) >>> 0) >>> 0
    const cnt = m.u16((slex + slOff + 4) >>> 0)
    if (stats !== 0 && cnt > 0 && cnt <= 256) {
      for (let si = 0; si < cnt; si++) {
        const param = m.u16((stats + si * 8) >>> 0)
        const statId = m.u16((stats + si * 8 + 2) >>> 0)
        const val = m.u32((stats + si * 8 + 4) >>> 0) | 0
        row.push(statId, param, val)
      }
    }
  }
  return row
}

/**
 * Returns sorted ascending active state IDs in `[0, maxStates)` matching `d2oracle.c:dump_states`
 * (`D2Common.#10871` `0x6FD88520` `STATLIST_GetStatListFromUnitAndState`, NOT `#10494`).
 *
 * `D2Common.#10871` returns `0` for `stateId === 0` and scans `pStatListEx->pMyLastList (+0x3C)`
 * and `pStatListEx->pMyStats (+0x40)` via `pPrevLink (+0x2C)` for matching `dwStateNo (+0x14)`.
 * Walking those two lists once and confirming each candidate via `STATLIST_GetStatListFromUnitAndState113c`
 * is mathematically identical to probing `0..maxStates-1` while remaining O(listLen).
 */
export function sampleUnitActiveStates113c(
  m: Memory113c,
  pUnit: number,
  maxStates = ORACLE_STATE_COUNT_113C,
): number[] {
  if (pUnit === 0) return []
  const pListEx = m.u32((pUnit + 0x5c) >>> 0) >>> 0
  if (pListEx === 0 || ((m.u32((pListEx + 0x10) >>> 0) >>> 0) & STATLIST_FLAG_EXTENDED_113C) === 0) {
    return []
  }
  const raw: number[] = []
  let sub = m.u32((pListEx + 0x3c) >>> 0) >>> 0
  let guard = 0
  while (sub !== 0 && guard++ < 4096) {
    const st = m.u32((sub + 0x14) >>> 0) | 0
    if (st > 0 && st < maxStates) raw.push(st)
    sub = m.u32((sub + 0x2c) >>> 0) >>> 0
  }
  sub = m.u32((pListEx + 0x40) >>> 0) >>> 0
  guard = 0
  while (sub !== 0 && guard++ < 4096) {
    const st = m.u32((sub + 0x14) >>> 0) | 0
    if (st > 0 && st < maxStates) raw.push(st)
    sub = m.u32((sub + 0x2c) >>> 0) >>> 0
  }
  if (raw.length === 0) return []
  if (raw.length > 1) raw.sort((a, b) => a - b)
  const out: number[] = []
  let prev = -1
  for (let i = 0; i < raw.length; i++) {
    const st = raw[i]!
    if (st === prev) continue
    prev = st
    if (STATLIST_GetStatListFromUnitAndState113c(m, pUnit, st) !== 0) {
      out.push(st)
    }
  }
  return out
}

/**
 * Samples `st` rows (`[type, id, ...activeStates]`) across hash lists 0 (players) and 1 (monsters),
 * matching `d2oracle.c:dump_states` (`lines 163-186`).
 */
export function sampleStatesFromMemory113c(
  m: Memory113c,
  pGame: number,
  maxStates = ORACLE_STATE_COUNT_113C,
): number[][] {
  const out: number[][] = []
  for (let type = 0; type <= 1; type++) {
    for (let b = 0; b < 128; b++) {
      let u = m.get(pGame, D2GameStrc.pUnitHash, type * 128 + b) >>> 0
      let guard = 0
      while (u !== 0 && guard++ < 4096) {
        const states = sampleUnitActiveStates113c(m, u, maxStates)
        if (states.length > 0) {
          out.push([type, m.get(u, D2UnitStrc.dwUnitId) >>> 0, ...states])
        }
        u = m.get(u, D2UnitStrc.pGameHashNext) >>> 0
      }
    }
  }
  return out
}

export interface SampleFrameOptions113c {
  /** Sample `st` active state lists (`0..182` via `D2Common.#10871`). Default `false` for K1–K6 compat. */
  readonly includeStates?: boolean | undefined
  readonly maxStates?: number | undefined
  readonly s2c?: readonly string[] | undefined
  readonly dot?: readonly TraceDotEvent[] | undefined
  readonly dmg?: readonly TraceDmgEvent[] | undefined
}

/** Samples the live kernel memory (`m`, `pGame`) identically to `d2oracle.c:on_frame`. */
export function sampleFrameFromMemory113c(
  m: Memory113c,
  pGame: number,
  header: TraceHeader,
  options: SampleFrameOptions113c = {},
): TraceFrame {
  const mode = sampleMode113c(header)
  const out: TraceFrame = { frame: m.u32((pGame + 0xa8) >>> 0) >>> 0 }
  if (mode === 'type') {
    const t0: UnitRow[] = []
    const t1: UnitRow[] = []
    const t3: UnitRow[] = []
    const t4: UnitRow[] | null = header.itemFields !== undefined ? [] : null
    const st: number[][] | null = options.includeStates === true ? [] : null
    const maxStates = options.maxStates ?? ORACLE_STATE_COUNT_113C
    for (let list = 0; list < 5; list++) {
      const hashBase = (pGame + 0x1120 + list * 0x200) >>> 0
      for (let b = 0; b < 128; b++) {
        let u = m.u32((hashBase + (b << 2)) >>> 0) >>> 0
        let guard = 0
        while (u !== 0 && guard++ < 4096) {
          const uType = m.u32(u) >>> 0
          if (uType === 0) t0.push(unitRow113c(m, header, u, 0))
          else if (uType === 1) t1.push(unitRow113c(m, header, u, 1))
          else if (uType === 3) t3.push(unitRow113c(m, header, u, 3))
          else if (uType === 4 && t4 !== null) t4.push(itemRow113c(m, header, u))
          if (st !== null && (list === 0 || list === 1)) {
            const states = sampleUnitActiveStates113c(m, u, maxStates)
            if (states.length > 0) {
              st.push([list, m.u32((u + 0x0c) >>> 0) >>> 0, ...states])
            }
          }
          u = m.u32((u + 0xe4) >>> 0) >>> 0
        }
      }
    }
    out.t0 = t0
    out.t1 = t1
    out.t3 = t3
    if (t4 !== null) out.t4 = t4
    if (st !== null) out.st = st
  } else {
    for (const key of SAMPLED_KEYS_113C) {
      const rows: UnitRow[] = []
      const hashBase = (pGame + 0x1120 + key * 0x200) >>> 0
      for (let b = 0; b < 128; b++) {
        let u = m.u32((hashBase + (b << 2)) >>> 0) >>> 0
        let guard = 0
        while (u !== 0 && guard++ < 4096) {
          rows.push(unitRow113c(m, header, u, key))
          u = m.u32((u + 0xe4) >>> 0) >>> 0
        }
      }
      out[`t${key}`] = rows
    }
    if (header.itemFields !== undefined) {
      const itemRows: UnitRow[] = []
      for (let list = 0; list < 5; list++) {
        const hashBase = (pGame + 0x1120 + list * 0x200) >>> 0
        for (let b = 0; b < 128; b++) {
          let u = m.u32((hashBase + (b << 2)) >>> 0) >>> 0
          let guard = 0
          while (u !== 0 && guard++ < 4096) {
            if (m.u32(u) === 4) {
              itemRows.push(itemRow113c(m, header, u))
            }
            u = m.u32((u + 0xe4) >>> 0) >>> 0
          }
        }
      }
      out.t4 = itemRows
    }
    if (options.includeStates === true) {
      out.st = sampleStatesFromMemory113c(m, pGame, options.maxStates ?? ORACLE_STATE_COUNT_113C)
    }
  }
  out.gs = [m.u32((pGame + 0xd0) >>> 0) >>> 0, m.u32((pGame + 0xd4) >>> 0) >>> 0]
  if (options.s2c !== undefined) {
    out.s2c = [...options.s2c]
  }
  if (options.dot !== undefined && options.dot.length > 0) {
    out.dot = [...options.dot]
  }
  if (options.dmg !== undefined && options.dmg.length > 0) {
    out.dmg = [...options.dmg]
  }
  return out
}

// -------------------------------------------------------------------- K1-K6 diff

export type DiffPolicy113c = 'strict' | 'pos'

export interface FieldDivergence113c {
  readonly frame: number
  /** `t0`/`t1`/`t3`/`t4`, `s2c`, `gs`, or `step` when the kernel could not run the frame. */
  readonly key: string
  readonly id: number | null
  readonly field: string
  readonly expected: unknown
  readonly actual: unknown
}

/** First field mismatch of `actual` against `golden` under `policy` (unit rows keyed by id). */
export function diffFrame113c(
  golden: TraceFrame,
  actual: TraceFrame,
  header: TraceHeader,
  policy: DiffPolicy113c,
): FieldDivergence113c | null {
  const frame = golden.frame
  for (const key of SAMPLED_KEYS_113C) {
    const k = `t${key}` as const
    const g = golden[k]
    if (g === undefined) continue
    const a = actual[k]
    if (a === undefined) {
      return { frame, key: k, id: null, field: 'list', expected: g.length, actual: null }
    }
    const byId = new Map<number, UnitRow>()
    for (const row of a) {
      const id = row[0] as number
      if (byId.has(id)) {
        return { frame, key: k, id, field: 'duplicate-id', expected: null, actual: row }
      }
      byId.set(id, row)
    }
    const goldIds = new Set<number>()
    for (const grow of g) {
      const id = grow[0] as number
      if (goldIds.has(id)) {
        return { frame, key: k, id, field: 'duplicate-id', expected: grow, actual: null }
      }
      goldIds.add(id)
      const arow = byId.get(id)
      if (arow === undefined) {
        return { frame, key: k, id, field: 'presence', expected: grow, actual: null }
      }
      const nCols = Math.max(grow.length, arow.length)
      for (let c = 0; c < nCols; c++) {
        const name =
          c < header.unitFields.length
            ? (header.unitFields[c] as string)
            : `stat${String(header.statIds[c - header.unitFields.length])}`
        if (policy === 'pos' && !POS_FIELDS_113C.has(name)) continue
        if (grow[c] !== arow[c]) {
          return { frame, key: k, id, field: name, expected: grow[c], actual: arow[c] }
        }
      }
    }
    for (const row of a) {
      const id = row[0] as number
      if (!goldIds.has(id)) {
        return { frame, key: k, id, field: 'presence', expected: null, actual: row }
      }
    }
  }
  if (header.itemFields !== undefined && golden.t4 !== undefined) {
    const idiff = diffItemFrameRows(golden.t4, actual.t4, header.itemFields, policy)
    if (idiff !== null) {
      return {
        frame,
        key: 't4',
        id: idiff.id,
        field: idiff.field,
        expected: idiff.expected,
        actual: idiff.actual,
      }
    }
  }
  if (policy === 'strict' && golden.gs !== undefined) {
    const ga = actual.gs
    if (ga === undefined || ga[0] !== golden.gs[0] || ga[1] !== golden.gs[1]) {
      return { frame, key: 'gs', id: null, field: 'gs', expected: golden.gs, actual: ga }
    }
  }
  if (policy === 'strict' && header.s2c === true && golden.s2c !== undefined && frame > 2) {
    const sdiff = diffS2cFramePackets(golden.s2c, actual.s2c)
    if (sdiff !== null) {
      return {
        frame,
        key: 's2c',
        id: sdiff.id,
        field: sdiff.field,
        expected: sdiff.expected,
        actual: sdiff.actual,
      }
    }
  }
  return null
}

// ------------------------------------------------------------ full snapshot diff

export type FullSnapshotDivergenceKind113c =
  | 't0'
  | 't1'
  | 't3'
  | 't4'
  | 'gs'
  | 'st'
  | 'dot'
  | 'dmg'

export interface FullSnapshotDivergence113c {
  readonly frame: number
  readonly kind: FullSnapshotDivergenceKind113c
  readonly unitType: 0 | 1 | 3 | 4 | null
  readonly field: string
  readonly unitId: number | null
  readonly oracle: readonly string[]
  readonly kernel: readonly string[]
}

function formatUnitRowsSorted(rows: readonly UnitRow[] | undefined): string[] {
  return (rows ?? []).map((r) => r.join(',')).sort()
}

function formatStateRowsSorted(rows: readonly number[][] | undefined): string[] {
  return (rows ?? [])
    .filter((r) => r.length >= 2)
    .map((r) => `${String(r[0])}:${String(r[1])}:${r.slice(2).join(',')}`)
    .sort()
}

function formatDotRows(rows: readonly TraceDotEvent[]): string[] {
  return rows.map((e) => e.join(','))
}

function formatDmgRows(rows: readonly TraceDmgEvent[]): string[] {
  return rows.map((e) => JSON.stringify(e))
}

function firstDmgEventDiffField(
  index: number,
  expected: TraceDmgEvent,
  actual: TraceDmgEvent,
): string | null {
  if (expected.att[0] !== actual.att[0] || expected.att[1] !== actual.att[1]) {
    return `dmg[${index}].att`
  }
  if (expected.def[0] !== actual.def[0] || expected.def[1] !== actual.def[1]) {
    return `dmg[${index}].def`
  }
  if (expected.hp[0] !== actual.hp[0] || expected.hp[1] !== actual.hp[1]) {
    return `dmg[${index}].hp`
  }
  if (expected.ret !== actual.ret) {
    return `dmg[${index}].ret`
  }
  const n = Math.max(expected.raw.length, actual.raw.length)
  for (let i = 0; i < n; i++) {
    if (expected.raw[i] !== actual.raw[i]) {
      return `dmg[${index}].raw[${i}]`
    }
  }
  return null
}

/**
 * Full-snapshot frame comparator for play-recording parity (`createUnitStateProbe`).
 *
 * Compares in deterministic order:
 * 1. `t0` (all unitFields incl. `level` + all `statIds` `stat0..15`)
 * 2. `t1` (all unitFields incl. `level` + all `statIds` `stat0..15`)
 * 3. `t3` (all 8 missile `unitFields`)
 * 4. `t4` (all 30 scalar `itemFields` + trailing `[statId, param, value]` triples)
 * 5. `gs` (`[seedLo, seedHi]`)
 * 6. `st` (active statlists per `[type, id]` over `0..182` via `D2Common.#10871`)
 * 7. `dot` (`[type, id, hp0, hp1]` HP regen / DoT ticks)
 * 8. `dmg` (`{ att, def, hp, ret, raw }` damage mitigation events)
 */
export function diffFullFrameSnapshot113c(
  golden: TraceFrame,
  actual: TraceFrame,
  header: TraceHeader,
): FullSnapshotDivergence113c | null {
  const frame = golden.frame

  // 1..3: t0, t1, t3
  for (const key of SAMPLED_KEYS_113C) {
    const k = `t${key}` as const
    const g = golden[k]
    if (g === undefined) continue
    const a = actual[k] ?? []
    const byId = new Map<number, UnitRow>()
    for (const row of a) {
      const id = row[0] as number
      if (byId.has(id)) {
        return {
          frame,
          kind: k,
          unitType: key,
          field: 'duplicate-id',
          unitId: id,
          oracle: formatUnitRowsSorted(g),
          kernel: formatUnitRowsSorted(a),
        }
      }
      byId.set(id, row)
    }
    const goldIds = new Set<number>()
    for (const grow of g) {
      const id = grow[0] as number
      if (goldIds.has(id)) {
        return {
          frame,
          kind: k,
          unitType: key,
          field: 'duplicate-id',
          unitId: id,
          oracle: formatUnitRowsSorted(g),
          kernel: formatUnitRowsSorted(a),
        }
      }
      goldIds.add(id)
      const arow = byId.get(id)
      if (arow === undefined) {
        return {
          frame,
          kind: k,
          unitType: key,
          field: 'presence',
          unitId: id,
          oracle: formatUnitRowsSorted(g),
          kernel: formatUnitRowsSorted(a),
        }
      }
      const nCols = Math.max(grow.length, arow.length)
      for (let c = 0; c < nCols; c++) {
        if (grow[c] !== arow[c]) {
          const field =
            c < header.unitFields.length
              ? (header.unitFields[c] as string)
              : `stat${String(header.statIds[c - header.unitFields.length])}`
          return {
            frame,
            kind: k,
            unitType: key,
            field,
            unitId: id,
            oracle: formatUnitRowsSorted(g),
            kernel: formatUnitRowsSorted(a),
          }
        }
      }
    }
    for (const row of a) {
      const id = row[0] as number
      if (!goldIds.has(id)) {
        return {
          frame,
          kind: k,
          unitType: key,
          field: 'presence',
          unitId: id,
          oracle: formatUnitRowsSorted(g),
          kernel: formatUnitRowsSorted(a),
        }
      }
    }
  }

  // 4: t4 (items: 30 scalar fields + trailing [statId, param, value] triples)
  if (header.itemFields !== undefined && golden.t4 !== undefined) {
    const idiff = diffItemFrameRows(golden.t4, actual.t4, header.itemFields, 'strict')
    if (idiff !== null) {
      return {
        frame,
        kind: 't4',
        unitType: 4,
        field: idiff.field,
        unitId: idiff.id,
        oracle: formatUnitRowsSorted(golden.t4),
        kernel: formatUnitRowsSorted(actual.t4),
      }
    }
  }

  // 5: gs (game RNG seed)
  if (golden.gs !== undefined) {
    const ga = actual.gs
    if (ga === undefined || ga[0] !== golden.gs[0] || ga[1] !== golden.gs[1]) {
      return {
        frame,
        kind: 'gs',
        unitType: null,
        field: 'gs',
        unitId: null,
        oracle: [`${String(golden.gs[0])},${String(golden.gs[1])}`],
        kernel: ga !== undefined ? [`${String(ga[0])},${String(ga[1])}`] : [],
      }
    }
  }

  // 6: st (active state lists per [type, id] via D2Common.#10871)
  if (golden.st !== undefined) {
    const gMap = new Map<string, { type: number; id: number; states: number[] }>()
    for (const row of golden.st) {
      if (row.length < 2) continue
      const type = row[0]!
      const id = row[1]!
      const key = `${String(type)}:${String(id)}`
      if (gMap.has(key)) {
        return {
          frame,
          kind: 'st',
          unitType: null,
          field: 'duplicate-id',
          unitId: id,
          oracle: formatStateRowsSorted(golden.st),
          kernel: formatStateRowsSorted(actual.st),
        }
      }
      gMap.set(key, { type, id, states: row.slice(2) })
    }
    const aMap = new Map<string, { type: number; id: number; states: number[] }>()
    for (const row of actual.st ?? []) {
      if (row.length < 2) continue
      const type = row[0]!
      const id = row[1]!
      const key = `${String(type)}:${String(id)}`
      if (aMap.has(key)) {
        return {
          frame,
          kind: 'st',
          unitType: null,
          field: 'duplicate-id',
          unitId: id,
          oracle: formatStateRowsSorted(golden.st),
          kernel: formatStateRowsSorted(actual.st),
        }
      }
      aMap.set(key, { type, id, states: row.slice(2) })
    }
    const allKeys = [...new Set([...gMap.keys(), ...aMap.keys()])].sort()
    for (const key of allKeys) {
      const ge = gMap.get(key)
      const ae = aMap.get(key)
      const same =
        ge !== undefined &&
        ae !== undefined &&
        ge.states.length === ae.states.length &&
        ge.states.every((v, idx) => v === ae.states[idx])
      if (!same) {
        return {
          frame,
          kind: 'st',
          unitType: null,
          field: 'st',
          unitId: ge?.id ?? ae?.id ?? null,
          oracle: formatStateRowsSorted(golden.st),
          kernel: formatStateRowsSorted(actual.st),
        }
      }
    }
  }

  // 7: dot (HP regen / DoT ticks)
  if (
    header.dot === true ||
    golden.dot !== undefined ||
    (actual.dot !== undefined && actual.dot.length > 0)
  ) {
    const gDot = golden.dot ?? []
    const aDot = actual.dot ?? []
    const nDot = Math.max(gDot.length, aDot.length)
    for (let i = 0; i < nDot; i++) {
      const ge = gDot[i]
      const ae = aDot[i]
      if (
        ge === undefined ||
        ae === undefined ||
        ge[0] !== ae[0] ||
        ge[1] !== ae[1] ||
        ge[2] !== ae[2] ||
        ge[3] !== ae[3]
      ) {
        return {
          frame,
          kind: 'dot',
          unitType: null,
          field: ge === undefined || ae === undefined ? 'dot.count' : `dot[${i}]`,
          unitId: ge?.[1] ?? ae?.[1] ?? null,
          oracle: formatDotRows(gDot),
          kernel: formatDotRows(aDot),
        }
      }
    }
  }

  // 8: dmg (SUNITDMG_ApplyResistancesAndAbsorb 0x6FCFC0B0 events)
  const gDmg = golden.dmg ?? []
  const aDmg = actual.dmg ?? []
  const nDmg = Math.max(gDmg.length, aDmg.length)
  for (let i = 0; i < nDmg; i++) {
    const ge = gDmg[i]
    const ae = aDmg[i]
    if (ge === undefined || ae === undefined) {
      return {
        frame,
        kind: 'dmg',
        unitType: null,
        field: 'dmg.count',
        unitId: ge?.def[1] ?? ae?.def[1] ?? null,
        oracle: formatDmgRows(gDmg),
        kernel: formatDmgRows(aDmg),
      }
    }
    const dmgField = firstDmgEventDiffField(i, ge, ae)
    if (dmgField !== null) {
      return {
        frame,
        kind: 'dmg',
        unitType: null,
        field: dmgField,
        unitId: ge.def[1],
        oracle: formatDmgRows(gDmg),
        kernel: formatDmgRows(aDmg),
      }
    }
  }

  return null
}
