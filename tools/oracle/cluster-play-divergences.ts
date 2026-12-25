#!/usr/bin/env npx tsx
/**
 * `#2058`: First-Divergence & Blocked-Path Clustering Tool across manual and K7 bot play recordings.
 *
 * Design Decision (Option A — `SPEC.md` §4.7):
 *   S2C opcode -> `D2Game.dll` (and `D2Net.dll` for `0xAF`) builder VA mappings are parsed directly
 *   from the CI-gated ground-truth inventory `kb/network/d2gs-s2c-reachable-opcodes-113c.md`
 *   (all 176 opcode slots `0x00..0xAF`, including all 122 server-reachable opcodes).
 *
 *   Why Option A instead of extending `d2oracle.c` with x86 stack-frame walking:
 *   1. MSVC 6.0 `D2Game.dll` is compiled with Frame Pointer Omission (`-Oy` / FPO), making runtime
 *      EBP stack walks brittle inside Wine and risking instability in the oracle binary.
 *   2. Static KB parsing is deterministic, zero-risk, works retroactively on every committed
 *      `.dll-trace.ndjson.gz` file without re-running Wine, and links every divergent S2C opcode
 *      directly to its authoritative `D2Game.dll` builder VA(s) and symbol(s).
 *
 * Clustering Classes:
 *   1. S2C Packet Divergences (`dllFirstDivergence !== null`):
 *      Re-runs `compareOracleWithRecording` to obtain `{ frame, oracle, recording }`, identifies
 *      the exact first differing packet index, S2C opcode (`0xXX`), and mismatch kind
 *      (`payload-mismatch`, `opcode-mismatch`, `extra-ts`, `missing-ts`), and maps `0xXX` ->
 *      `D2Game.dll` builder VA(s). Cluster key: `s2c:0x<XX>:<kind>:<primaryVa>`.
 *      Whenever `dllFirstStateDivergence !== null && dllFirstStateDivergence < dllFirstDivergence`,
 *      also inspects the earlier unit-state mismatch via `createUnitStateProbe` and attaches
 *      `earlyStatePrecursor` metadata so triage targets the upstream simulation root cause.
 *   2. Unit-State-Only Divergences (`dllFirstDivergence === null && dllFirstStateDivergence !== null`):
 *      Replays with `createUnitStateProbe` to classify the first differing unit row (`t0` player vs
 *      `t1` monster) and field signature (`classId`, `mode`, `x/y`, `seed`, `count-mismatch`,
 *      `id-mismatch`). Cluster key: `state:<unitType>:<fieldSignature>`.
 *   3. Blocked Cells (`outcome === 'blocked'`):
 *      Clusters by `blocked:<blockedFunction>` (hex VA `0x6F[CD][0-9A-Fa-f]{5}`) or a normalized
 *      error-class slug (`blocked:err:<slug>`) when no DLL VA is present.
 *
 * Impact Ranking:
 *   Sorts clusters by `(affectedCount DESC, blockedPriorityBoost DESC, earliestDivergenceFrame ASC,
 *   clusterKey ASC)`.
 *
 * Usage:
 *   npx tsx tools/oracle/cluster-play-divergences.ts
 *     [--both | --dir manual|bot|<path>] [--group G1..G6|A2G1..A2G5|A3G1..A3G4|A4G1..A4G2|A5G1..A5G5|COW]
 *     [--tiles <dir>] [--kb <path>] [--json]
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readGzipBufferSync, type NdjsonLineSource } from './lib/ndjson-gzip-lines.ts'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { ALL_BOT_RECORDING_GROUP_IDS } from './act-catalog-schema.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  type OracleLockstepDivergence,
  oracleQueue0InputsFromScenario,
  type OracleUnitStateDivergence,
  playTraceHasOutOfFrameCapture,
} from './import-play-recording.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  assertDocumentedExceptionsProven,
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')

export const DEFAULT_S2C_OPCODES_KB_PATH = join(
  REPO_ROOT,
  'kb/network/d2gs-s2c-reachable-opcodes-113c.md',
)
export const DEFAULT_CALLGRAPH_MANIFEST_PATH = join(
  REPO_ROOT,
  'tools/oracle/callgraph/manifest-113c.json',
)
export const DEFAULT_TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')

export const S2C_MAPPING_RATIONALE =
  'Option A (SPEC §4.7): parse verified S2C opcode -> D2Game.dll/D2Net.dll builder VAs directly from kb/network/d2gs-s2c-reachable-opcodes-113c.md (zero-risk vs MSVC 6.0 FPO stack walking in d2oracle.c; retroactive across all .dll-trace.ndjson.gz files).'

export type AreaBootstrapResolver = ReturnType<typeof createAreaBootstrapResolver>

export interface S2cConstructorRef {
  readonly va: string
  readonly module: 'D2Game' | 'D2Net'
  readonly symbol: string | null
}

export interface S2cOpcodeInfo {
  readonly opcode: number
  readonly opcodeHex: string
  readonly name: string
  readonly status: string
  readonly reachable: boolean
  readonly sizeSpec: string
  readonly primaryVa: string | null
  readonly primarySymbol: string | null
  readonly constructorVas: readonly string[]
  readonly constructors: readonly S2cConstructorRef[]
  readonly note: string
}

export interface ParseS2cOpcodeTableOptions {
  /** Require all 176 opcode slots `0x00..0xAF` to be present (default `true`). */
  readonly requireFullTable?: boolean
  /** Optional `VA -> symbol` enrichment map (e.g., from `manifest-113c.json`). */
  readonly symbolByVa?: ReadonlyMap<string, string>
}

export type PacketMismatchKind =
  | 'payload-mismatch'
  | 'opcode-mismatch'
  | 'extra-ts'
  | 'missing-ts'

export interface PacketDivergenceDetail {
  readonly frame: number
  readonly packetIndex: number
  readonly kind: PacketMismatchKind
  readonly opcode: number
  readonly opcodeHex: string
  readonly opcodeName: string
  readonly primaryVa: string | null
  readonly primarySymbol: string | null
  readonly constructorVas: readonly string[]
  readonly oracleOpcodeHex: string | null
  readonly recordingOpcodeHex: string | null
  readonly oraclePacketHex: string | null
  readonly recordingPacketHex: string | null
  readonly firstDifferingByteOffset: number | null
  readonly oraclePacketCount: number
  readonly recordingPacketCount: number
  readonly swappedOrder: boolean
}

export type UnitTypeTag = 't0' | 't1' | 't3' | 't4' | 'gs' | 'st' | 'dot' | 'dmg'
export type UnitTypeLabel =
  | 'player'
  | 'monster'
  | 'missile'
  | 'item'
  | 'seed'
  | 'state'
  | 'dot'
  | 'dmg'
export type UnitStateFieldTag =
  | 'classId'
  | 'mode'
  | 'x/y'
  | 'seed'
  | 'level'
  | 'stat'
  | 'item'
  | 'state'
  | 'dot'
  | 'dmg'

export interface UnitStateDivergenceDetail {
  readonly frame: number
  readonly unitType: UnitTypeTag
  readonly unitTypeLabel: UnitTypeLabel
  readonly fieldSignature: string
  readonly fields: readonly UnitStateFieldTag[]
  readonly countMismatch: boolean
  readonly oracleCount: number
  readonly kernelCount: number
  readonly differingUnitIds: readonly number[]
  readonly sampleOracleRow: string | null
  readonly sampleKernelRow: string | null
}

export interface EarlyStatePrecursorDetail {
  readonly manifestFrame: number
  readonly frame: number
  readonly reproducedOnCurrentKernel: boolean
  readonly unitType: UnitTypeTag | null
  readonly unitTypeLabel: UnitTypeLabel | null
  readonly fieldSignature: string
  readonly detail: UnitStateDivergenceDetail | null
}

export interface BlockedDetail {
  readonly va: string | null
  readonly symbol: string | null
  readonly errorClass: string
  readonly rawError: string
}

export type ClusterKind = 's2c' | 'state' | 'blocked'

export interface ClusteredRecordingMember {
  readonly name: string
  readonly cellId: string | null
  readonly group: string | null
  readonly issue: number | null
  readonly sourceDir: string
  readonly sourceMode: 'manual' | 'bot' | 'custom'
  readonly frames: number
  readonly dllFramesCompared: number
  readonly dllMatchingFrames: number
  readonly dllFirstDivergence: number | null
  readonly dllFirstStateDivergence: number | null
  readonly exceptionReason: string | null
  /** `kb/` disassembly proof of a documented exception; `null` for an ordinary divergence. */
  readonly exceptionKbProof: string | null
  /**
   * `true` when the member is a documented exception (reason + tracked issue + `kb/` proof that
   * exists on disk). It is still a divergence, never coverage, but it is not an active one.
   */
  readonly isDocumentedException: boolean
  readonly packetDetail?: PacketDivergenceDetail
  readonly earlyStatePrecursor?: EarlyStatePrecursorDetail
  readonly stateDetail?: UnitStateDivergenceDetail
  readonly blockedDetail?: BlockedDetail
}

export interface EarlyStatePrecursorSummary {
  readonly signature: string
  readonly count: number
  readonly earliestFrame: number
}

export interface DivergenceCluster {
  readonly clusterKey: string
  readonly kind: ClusterKind
  readonly affectedCount: number
  /** Members that are documented exceptions (subset of `affectedCount`). */
  readonly exceptedCount: number
  /** Members that are ordinary, unexcepted divergences / blocks (`affectedCount - exceptedCount`). */
  readonly unexceptedCount: number
  readonly blockedPriorityBoost: 0 | 1
  readonly earliestDivergenceFrame: number | null
  readonly title: string
  readonly primaryVa: string | null
  readonly primarySymbol: string | null
  readonly constructorVas: readonly string[]
  readonly opcodeHex?: string
  readonly opcodeName?: string
  readonly mismatchKind?: PacketMismatchKind
  readonly unitType?: UnitTypeTag
  readonly fieldSignature?: string
  readonly blockedErrorClass?: string
  readonly earlyStatePrecursorCount: number
  readonly earlyStatePrecursors: readonly EarlyStatePrecursorSummary[]
  readonly recordings: readonly ClusteredRecordingMember[]
}

export interface SourceManifestSummary {
  readonly dir: string
  readonly mode: 'manual' | 'bot' | 'custom'
  readonly totalEntries: number
  readonly filteredEntries: number
  readonly zeroDivergenceCount: number
  readonly s2cDivergedCount: number
  readonly stateOnlyDivergedCount: number
  readonly blockedCount: number
}

export interface ClusterPlayDivergencesReport {
  readonly mappingStrategy: 'kb-markdown-static-v1'
  readonly mappingRationale: string
  readonly kbPath: string
  readonly groupFilter: string | null
  readonly sources: readonly SourceManifestSummary[]
  readonly totalRecordingsScanned: number
  readonly totalZeroDivergence: number
  readonly totalDivergedOrBlocked: number
  readonly totalS2cDiverged: number
  readonly totalStateOnlyDiverged: number
  readonly totalBlocked: number
  readonly clusterCount: number
  /** Clusters with at least one member that is NOT a documented exception. The gate needs 0. */
  readonly activeUnexceptedClusterCount: number
  /** Clusters whose members are all documented exceptions. */
  readonly fullyExceptedClusterCount: number
  /** Diverged / blocked recordings that are documented exceptions. */
  readonly totalDocumentedExceptions: number
  readonly clusters: readonly DivergenceCluster[]
}

export interface ClusterPlayDivergencesOptions {
  /** Single manifest directory (`'manual'`, `'bot'`, or explicit filesystem path). Mutually exclusive with `both: true`. */
  readonly dir?: string | undefined
  /** Read both `MANUAL_PLAY_RECORDINGS_DIR` and `BOT_PLAY_RECORDINGS_DIR` (default when `dir` and `dirs` are omitted). */
  readonly both?: boolean | undefined
  /** Explicit list of manifest directories (programmatic convenience). */
  readonly dirs?: readonly string[] | undefined
  /** Optional K7/K8 catalog group filter (`'G1'`..`'G6'`, `'A2G1'`..`'A5G5'`, `'COW'`). */
  readonly group?: string | undefined
  /** Optional packed tiles directory for TS replay when inspecting unit-state divergences. */
  readonly tilesDir?: string | undefined
  /** Optional override path to `kb/network/d2gs-s2c-reachable-opcodes-113c.md`. */
  readonly kbPath?: string | undefined
  /** Optional override path to `tools/oracle/callgraph/manifest-113c.json`. */
  readonly callgraphManifestPath?: string | undefined
  /** Optional pre-loaded area bootstrap resolver (avoids reloading packed tiles across calls/tests). */
  readonly resolveAreaBootstrap?: AreaBootstrapResolver | undefined
  /** Optional custom unit-state inspector hook (defaults to live `replayPlayRecording113c` + `createUnitStateProbe`). */
  readonly inspectUnitState?: (
    bundle: PlayRecordingBundle113c,
    oracleSource: NdjsonLineSource,
    entry: PlayRecordingManifestEntry,
  ) => Promise<OracleUnitStateDivergence | null> | OracleUnitStateDivergence | null
}

const VALID_KB_STATUSES: ReadonlySet<string> = new Set([
  'reachable',
  'mp-only',
  'excluded (no live send-site)',
  'unframeable (size 0)',
])
const REACHABLE_KB_STATUSES: ReadonlySet<string> = new Set(['reachable', 'mp-only'])
const VALID_GROUPS: ReadonlySet<string> = new Set<string>(ALL_BOT_RECORDING_GROUP_IDS)
const TABLE_SEP_RE = /^\|\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|$/
const HEX_VA_8_RE = /^0x[0-9A-Fa-f]{8}$/
const D2GAME_VA_EXACT_RE = /^0x6F[CD][0-9A-Fa-f]{5}$/i
const D2GAME_VA_INLINE_RE = /\b0x6F[CD][0-9A-Fa-f]{5}\b/i
const UNIT_FIELD_ORDER: readonly UnitStateFieldTag[] = [
  'classId',
  'mode',
  'x/y',
  'seed',
  'level',
  'stat',
  'item',
  'state',
  'dot',
  'dmg',
]

function formatOpcodeHex(opcode: number): string {
  return `0x${(opcode & 0xff).toString(16).toUpperCase().padStart(2, '0')}`
}

function normalizeVaHex(va: string): string {
  const trimmed = va.trim()
  if (!HEX_VA_8_RE.test(trimmed)) {
    throw new Error(`Invalid 8-digit hex VA ${JSON.stringify(va)}`)
  }
  return `0x${trimmed.slice(2).toUpperCase()}`
}

function repoRelativeOrAbsolute(absPath: string): string {
  const rel = relative(REPO_ROOT, absPath)
  return rel.startsWith('..') || isAbsolute(rel) ? absPath : rel.split('\\').join('/')
}

function splitMarkdownTableRow(line: string, lineNumber: number): string[] {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    throw new Error(`Malformed markdown table row at line ${lineNumber}: ${trimmed}`)
  }
  const inner = trimmed.slice(1, -1)
  const cells: string[] = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch === '\\' && !inCode && i + 1 < inner.length && inner[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      cur += ch
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (inCode) {
    throw new Error(
      `Unterminated inline code span in markdown table row at line ${lineNumber}: ${trimmed}`,
    )
  }
  cells.push(cur.trim())
  return cells
}

function extractConstructorsFromNotes(
  opcodeHex: string,
  notes: string,
): S2cConstructorRef[] {
  const firstClause = notes.split(';')[0] ?? ''
  const out: S2cConstructorRef[] = []
  const seen = new Set<string>()
  const pushRef = (vaRaw: string, module: 'D2Game' | 'D2Net', symbol: string | null): void => {
    const va = normalizeVaHex(vaRaw)
    if (!seen.has(va)) {
      seen.add(va)
      out.push({ va, module, symbol })
    }
  }

  if (firstClause.includes('D2Net.dll')) {
    const re = /`(0x6F[0-9A-Fa-f]{6})`(?:\s+`([^`]+)`)?\s*@\s*`0x6F[0-9A-Fa-f]{6}`/gi
    let match: RegExpExecArray | null
    while ((match = re.exec(firstClause)) !== null) {
      pushRef(match[1]!, 'D2Net', match[2] ?? null)
    }
    return out
  }

  let parenDepth = 0
  for (let i = 0; i < firstClause.length; i++) {
    const ch = firstClause[i]!
    if (ch === '(') {
      parenDepth++
      continue
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      continue
    }
    if (parenDepth === 0 && ch === '`') {
      const end = firstClause.indexOf('`', i + 1)
      if (end < 0) {
        throw new Error(`Unterminated backtick in KB evidence for ${opcodeHex}: ${notes}`)
      }
      const token = firstClause.slice(i + 1, end)
      const immediatePrefix = firstClause.slice(Math.max(0, i - 4), i)
      if (D2GAME_VA_EXACT_RE.test(token) && !immediatePrefix.includes('@')) {
        let j = end + 1
        while (j < firstClause.length && /\s/.test(firstClause[j]!)) j++
        let symbol: string | null = null
        if (firstClause[j] === '(') {
          let pd = 0
          const pStart = j
          while (j < firstClause.length) {
            const c = firstClause[j]!
            if (c === '(') pd++
            else if (c === ')') {
              pd--
              if (pd === 0) {
                j++
                break
              }
            }
            j++
          }
          const parenText = firstClause.slice(pStart, j)
          const symMatch = /^\(`([A-Za-z_][A-Za-z0-9_]*)`/.exec(parenText)
          if (symMatch !== null) {
            symbol = symMatch[1]!
          }
        }
        while (j < firstClause.length && /\s/.test(firstClause[j]!)) j++
        const followedByAt = firstClause[j] === '@'
        const precededByD2Game = /D2Game\.dll\s*$/.test(firstClause.slice(0, i))
        if (followedByAt || precededByD2Game) {
          pushRef(token, 'D2Game', symbol)
        }
      }
      i = end
    }
  }
  return out
}

/**
 * Strictly parse `kb/network/d2gs-s2c-reachable-opcodes-113c.md` into an opcode -> builder VA map.
 * Rejects malformed rows, unknown statuses, duplicate opcodes, and reachable opcodes lacking a
 * documented server-side builder VA.
 */
export function parseS2cOpcodeTable(
  markdown: string,
  options: ParseS2cOpcodeTableOptions = {},
): Map<number, S2cOpcodeInfo> {
  const requireFullTable = options.requireFullTable !== false
  const lines = markdown.split(/\r?\n/)

  let headerIdx = -1
  for (let i = 0; i + 1 < lines.length; i++) {
    const line = lines[i]!.trim()
    if (!line.startsWith('|')) continue
    if (!TABLE_SEP_RE.test(lines[i + 1]!.trim())) continue
    const cols = splitMarkdownTableRow(line, i + 1)
    if (
      cols.length === 5 &&
      cols[0] === 'Opcode' &&
      cols[1] === 'Status' &&
      cols[2] === 'D2Net Size' &&
      cols[3] === 'Name' &&
      cols[4] === 'DLL Evidence / Notes'
    ) {
      headerIdx = i
      break
    }
  }
  if (headerIdx < 0) {
    throw new Error(
      'Could not locate "| Opcode | Status | D2Net Size | Name | DLL Evidence / Notes |" table in S2C opcode KB markdown',
    )
  }

  interface RawParsedRow {
    readonly opcode: number
    readonly opcodeHex: string
    readonly status: string
    readonly reachable: boolean
    readonly sizeSpec: string
    readonly name: string
    readonly note: string
    readonly constructors: S2cConstructorRef[]
  }

  const rawRows: RawParsedRow[] = []
  const seenOpcodes = new Set<number>()
  const inlineSymbolByVa = new Map<string, string>()

  for (let i = headerIdx + 2; i < lines.length; i++) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || !trimmed.startsWith('|')) {
      break
    }
    const cols = splitMarkdownTableRow(trimmed, i + 1)
    if (cols.length !== 5) {
      throw new Error(
        `S2C opcode table row at line ${i + 1} has ${cols.length} columns (expected 5): ${trimmed}`,
      )
    }
    const [opCol, statusCol, sizeCol, nameCol, noteCol] = cols as [
      string,
      string,
      string,
      string,
      string,
    ]

    const opMatch = /^`?0[xX]([0-9A-Fa-f]{2})`?$/.exec(opCol)
    if (opMatch === null) {
      throw new Error(`Invalid S2C opcode cell at line ${i + 1}: ${JSON.stringify(opCol)}`)
    }
    const opcode = Number.parseInt(opMatch[1]!, 16)
    if (!Number.isInteger(opcode) || opcode < 0 || opcode > 0xaf) {
      throw new Error(`S2C opcode out of 0x00..0xAF range at line ${i + 1}: ${opCol}`)
    }
    const opcodeHex = formatOpcodeHex(opcode)
    if (seenOpcodes.has(opcode)) {
      throw new Error(`Duplicate S2C opcode ${opcodeHex} at line ${i + 1}`)
    }
    seenOpcodes.add(opcode)

    if (!VALID_KB_STATUSES.has(statusCol)) {
      throw new Error(
        `Unknown S2C opcode status for ${opcodeHex} at line ${i + 1}: ${JSON.stringify(statusCol)}`,
      )
    }
    if (sizeCol.length === 0) {
      throw new Error(`Empty D2Net Size cell for ${opcodeHex} at line ${i + 1}`)
    }
    if (nameCol.length === 0) {
      throw new Error(`Empty Name cell for ${opcodeHex} at line ${i + 1}`)
    }
    if (noteCol.length === 0) {
      throw new Error(`Empty DLL Evidence / Notes cell for ${opcodeHex} at line ${i + 1}`)
    }

    const reachable = REACHABLE_KB_STATUSES.has(statusCol)
    const constructors = reachable ? extractConstructorsFromNotes(opcodeHex, noteCol) : []
    if (reachable && constructors.length === 0) {
      throw new Error(
        `Reachable S2C opcode ${opcodeHex} (${nameCol}) at line ${i + 1} has no parseable server builder VA in: ${noteCol}`,
      )
    }
    for (const ref of constructors) {
      if (ref.symbol !== null && !inlineSymbolByVa.has(ref.va)) {
        inlineSymbolByVa.set(ref.va, ref.symbol)
      }
    }

    rawRows.push({
      opcode,
      opcodeHex,
      status: statusCol,
      reachable,
      sizeSpec: sizeCol,
      name: nameCol,
      note: noteCol,
      constructors,
    })
  }

  if (rawRows.length === 0) {
    throw new Error('S2C opcode table contains zero rows')
  }
  if (requireFullTable) {
    const missing: string[] = []
    for (let op = 0; op <= 0xaf; op++) {
      if (!seenOpcodes.has(op)) missing.push(formatOpcodeHex(op))
    }
    if (missing.length > 0) {
      throw new Error(
        `S2C opcode table is incomplete (${rawRows.length}/176 rows; missing ${missing.slice(0, 8).join(', ')})`,
      )
    }
  }

  const out = new Map<number, S2cOpcodeInfo>()
  for (const row of rawRows) {
    const enriched: S2cConstructorRef[] = row.constructors.map((ref) => {
      const sym =
        ref.symbol ??
        inlineSymbolByVa.get(ref.va) ??
        options.symbolByVa?.get(ref.va) ??
        null
      return {
        va: ref.va,
        module: ref.module,
        symbol: sym,
      }
    })
    const first = enriched[0]
    out.set(row.opcode, {
      opcode: row.opcode,
      opcodeHex: row.opcodeHex,
      name: row.name,
      status: row.status,
      reachable: row.reachable,
      sizeSpec: row.sizeSpec,
      primaryVa: first !== undefined ? first.va : null,
      primarySymbol: first !== undefined ? first.symbol : null,
      constructorVas: enriched.map((ref) => ref.va),
      constructors: enriched,
      note: row.note,
    })
  }
  return out
}

/**
 * Load `VA -> symbol` lookup from `tools/oracle/callgraph/manifest-113c.json` for enriching
 * `D2Game.dll` / `D2Common.dll` VAs (both S2C builders and blocked function VAs).
 */
export function loadManifestSymbolMap(
  manifestPath: string = DEFAULT_CALLGRAPH_MANIFEST_PATH,
): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(manifestPath)) return out
  const doc = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    functions?: Array<{ va?: string; tsSymbol?: string; name?: string }>
  }
  for (const fn of doc.functions ?? []) {
    if (typeof fn.va !== 'string' || !HEX_VA_8_RE.test(fn.va)) continue
    const label =
      typeof fn.tsSymbol === 'string' && fn.tsSymbol.trim().length > 0
        ? fn.tsSymbol.trim()
        : typeof fn.name === 'string' && fn.name.trim().length > 0
          ? fn.name.trim()
          : null
    if (label !== null) {
      out.set(normalizeVaHex(fn.va), label)
    }
  }
  return out
}

export function loadDefaultS2cOpcodeTable(
  kbPath: string = DEFAULT_S2C_OPCODES_KB_PATH,
  callgraphManifestPath: string = DEFAULT_CALLGRAPH_MANIFEST_PATH,
): Map<number, S2cOpcodeInfo> {
  const markdown = readFileSync(resolve(kbPath), 'utf8')
  const symbolByVa = loadManifestSymbolMap(resolve(callgraphManifestPath))
  return parseS2cOpcodeTable(markdown, { requireFullTable: true, symbolByVa })
}

function parsePacketHexOpcode(hex: string, label: string): number {
  const trimmed = hex.trim()
  if (trimmed.length < 2 || trimmed.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(trimmed)) {
    throw new Error(`Invalid S2C packet hex in ${label}: ${JSON.stringify(hex)}`)
  }
  return Number.parseInt(trimmed.slice(0, 2), 16)
}

function findFirstDifferingByteOffset(aHex: string, bHex: string): number {
  const aLen = aHex.length >> 1
  const bLen = bHex.length >> 1
  const minLen = Math.min(aLen, bLen)
  for (let i = 0; i < minLen; i++) {
    const aByte = aHex.slice(i * 2, i * 2 + 2).toLowerCase()
    const bByte = bHex.slice(i * 2, i * 2 + 2).toLowerCase()
    if (aByte !== bByte) return i
  }
  return minLen
}

function arePacketListsPermutations(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false
  const sa = [...a].sort()
  const sb = [...b].sort()
  return sa.every((v, i) => v === sb[i])
}

/**
 * Inspect `OracleLockstepDivergence` (`{ frame, oracle, recording }`) to identify the exact first
 * differing packet index, S2C opcode (`0xXX`), mismatch kind, and `D2Game.dll` builder VA(s).
 */
export function classifyFirstPacketDivergence(
  div: OracleLockstepDivergence,
  opcodeTable: ReadonlyMap<number, S2cOpcodeInfo>,
): PacketDivergenceDetail {
  const shared = Math.min(div.oracle.length, div.recording.length)
  let packetIndex = -1
  let kind: PacketMismatchKind | null = null
  let opcode = -1
  let oracleOpcodeHex: string | null = null
  let recordingOpcodeHex: string | null = null
  let oraclePacketHex: string | null = null
  let recordingPacketHex: string | null = null
  let firstDifferingByteOffset: number | null = null
  let swappedOrder = false

  for (let i = 0; i < shared; i++) {
    const oHex = div.oracle[i]!
    const rHex = div.recording[i]!
    if (oHex === rHex) continue
    packetIndex = i
    const oOp = parsePacketHexOpcode(oHex, `oracle F${div.frame}[${i}]`)
    const rOp = parsePacketHexOpcode(rHex, `recording F${div.frame}[${i}]`)
    const oracleHasRestR = div.oracle.slice(i + 1).includes(rHex)
    const recordingHasRestO = div.recording.slice(i + 1).includes(oHex)
    if (div.oracle.length > div.recording.length && oracleHasRestR && !recordingHasRestO) {
      kind = 'missing-ts'
      opcode = oOp
      oracleOpcodeHex = formatOpcodeHex(oOp)
      oraclePacketHex = oHex
    } else if (div.recording.length > div.oracle.length && recordingHasRestO && !oracleHasRestR) {
      kind = 'extra-ts'
      opcode = rOp
      recordingOpcodeHex = formatOpcodeHex(rOp)
      recordingPacketHex = rHex
    } else if (oOp === rOp) {
      kind = 'payload-mismatch'
      opcode = oOp
      oracleOpcodeHex = formatOpcodeHex(oOp)
      recordingOpcodeHex = formatOpcodeHex(rOp)
      oraclePacketHex = oHex
      recordingPacketHex = rHex
      firstDifferingByteOffset = findFirstDifferingByteOffset(oHex, rHex)
    } else {
      kind = 'opcode-mismatch'
      opcode = oOp
      oracleOpcodeHex = formatOpcodeHex(oOp)
      recordingOpcodeHex = formatOpcodeHex(rOp)
      oraclePacketHex = oHex
      recordingPacketHex = rHex
      swappedOrder = arePacketListsPermutations(div.oracle, div.recording)
    }
    break
  }

  if (kind === null) {
    if (div.oracle.length === div.recording.length) {
      throw new Error(
        `classifyFirstPacketDivergence received identical packet arrays at F${div.frame}`,
      )
    }
    packetIndex = shared
    if (div.oracle.length > div.recording.length) {
      const oHex = div.oracle[shared]!
      const oOp = parsePacketHexOpcode(oHex, `oracle F${div.frame}[${shared}]`)
      kind = 'missing-ts'
      opcode = oOp
      oracleOpcodeHex = formatOpcodeHex(oOp)
      oraclePacketHex = oHex
    } else {
      const rHex = div.recording[shared]!
      const rOp = parsePacketHexOpcode(rHex, `recording F${div.frame}[${shared}]`)
      kind = 'extra-ts'
      opcode = rOp
      recordingOpcodeHex = formatOpcodeHex(rOp)
      recordingPacketHex = rHex
    }
  }

  const opcodeHex = formatOpcodeHex(opcode)
  const info = opcodeTable.get(opcode)
  return {
    frame: div.frame,
    packetIndex,
    kind,
    opcode,
    opcodeHex,
    opcodeName: info !== undefined ? info.name : `Unknown${opcodeHex}`,
    primaryVa: info !== undefined ? info.primaryVa : null,
    primarySymbol: info !== undefined ? info.primarySymbol : null,
    constructorVas: info !== undefined ? info.constructorVas : [],
    oracleOpcodeHex,
    recordingOpcodeHex,
    oraclePacketHex,
    recordingPacketHex,
    firstDifferingByteOffset,
    oraclePacketCount: div.oracle.length,
    recordingPacketCount: div.recording.length,
    swappedOrder,
  }
}

interface ParsedUnitRow {
  readonly id: number
  readonly classId: number
  readonly mode: number
  readonly x: number
  readonly y: number
  readonly seedLo: number
  readonly seedHi: number
  readonly level: number | null
  readonly stats: readonly number[]
  readonly raw: string
}

function parseUnitRow(raw: string): ParsedUnitRow {
  const parts = raw.split(',')
  if (parts.length < 7) {
    throw new Error(`Malformed unit-state row (expected >= 7 fields): ${JSON.stringify(raw)}`)
  }
  const nums = parts.map((p) => {
    if (!/^-?\d+$/.test(p.trim())) {
      throw new Error(`Non-integer field in unit-state row ${JSON.stringify(raw)}`)
    }
    return Number.parseInt(p.trim(), 10)
  })
  return {
    id: nums[0]!,
    classId: nums[1]!,
    mode: nums[2]!,
    x: nums[3]!,
    y: nums[4]!,
    seedLo: nums[5]!,
    seedHi: nums[6]!,
    level: nums.length >= 8 ? nums[7]! : null,
    stats: nums.length > 8 ? nums.slice(8) : [],
    raw,
  }
}

const UNIT_TYPE_LABEL_BY_TAG: Readonly<Record<UnitTypeTag, UnitTypeLabel>> = {
  t0: 'player',
  t1: 'monster',
  t3: 'missile',
  t4: 'item',
  gs: 'seed',
  st: 'state',
  dot: 'dot',
  dmg: 'dmg',
}

function multisetDifference(
  source: readonly string[],
  subtract: readonly string[],
): string[] {
  const counts = new Map<string, number>()
  for (const row of subtract) {
    counts.set(row, (counts.get(row) ?? 0) + 1)
  }
  const out: string[] = []
  for (const row of source) {
    const left = counts.get(row) ?? 0
    if (left > 0) counts.set(row, left - 1)
    else out.push(row)
  }
  return out
}

/**
 * Classify a full-snapshot unit-state divergence (`t0`, `t1`, `t3`, `t4`, `gs`, `st`, `dot`, `dmg`)
 * into a canonical field-diff signature.
 */
export function classifyUnitStateDivergence(
  div: OracleUnitStateDivergence,
): UnitStateDivergenceDetail {
  const unitType: UnitTypeTag = div.kind
  const unitTypeLabel: UnitTypeLabel = UNIT_TYPE_LABEL_BY_TAG[unitType]
  const countMismatch = div.oracle.length !== div.kernel.length

  const oracleOnlyRaw = multisetDifference(div.oracle, div.kernel)
  const kernelOnlyRaw = multisetDifference(div.kernel, div.oracle)
  if (oracleOnlyRaw.length === 0 && kernelOnlyRaw.length === 0) {
    throw new Error(
      `classifyUnitStateDivergence received identical unit rows at F${div.frame} (${unitType})`,
    )
  }

  if (unitType === 't0' || unitType === 't1' || unitType === 't3') {
    const oracleParsed = oracleOnlyRaw.map((raw) => parseUnitRow(raw))
    const kernelParsed = kernelOnlyRaw.map((raw) => parseUnitRow(raw))

    const oracleById = new Map<number, ParsedUnitRow[]>()
    for (const row of oracleParsed) {
      const list = oracleById.get(row.id)
      if (list === undefined) oracleById.set(row.id, [row])
      else list.push(row)
    }
    const kernelById = new Map<number, ParsedUnitRow[]>()
    for (const row of kernelParsed) {
      const list = kernelById.get(row.id)
      if (list === undefined) kernelById.set(row.id, [row])
      else list.push(row)
    }

    const allDiffIds = new Set<number>([...oracleById.keys(), ...kernelById.keys()])
    const sortedDiffIds = [...allDiffIds].sort((a, b) => a - b)

    const fieldSet = new Set<UnitStateFieldTag>()
    let sampleOracleRow: string | null = null
    let sampleKernelRow: string | null = null

    for (const id of sortedDiffIds) {
      const oList = oracleById.get(id) ?? []
      const kList = kernelById.get(id) ?? []
      const pairs = Math.min(oList.length, kList.length)
      for (let i = 0; i < pairs; i++) {
        const o = oList[i]!
        const k = kList[i]!
        if (sampleOracleRow === null && sampleKernelRow === null) {
          sampleOracleRow = o.raw
          sampleKernelRow = k.raw
        }
        if (o.classId !== k.classId) fieldSet.add('classId')
        if (o.mode !== k.mode) fieldSet.add('mode')
        if (o.x !== k.x || o.y !== k.y) fieldSet.add('x/y')
        if (o.seedLo !== k.seedLo || o.seedHi !== k.seedHi) fieldSet.add('seed')
        if (o.level !== k.level) fieldSet.add('level')
        if (
          o.stats.length !== k.stats.length ||
          o.stats.some((v, idx) => v !== k.stats[idx])
        ) {
          fieldSet.add('stat')
        }
      }
    }

    if (sampleOracleRow === null && oracleParsed.length > 0) {
      sampleOracleRow = oracleParsed[0]!.raw
    }
    if (sampleKernelRow === null && kernelParsed.length > 0) {
      sampleKernelRow = kernelParsed[0]!.raw
    }

    const fields = UNIT_FIELD_ORDER.filter((f) => fieldSet.has(f))
    const fieldSignature = countMismatch
      ? 'count-mismatch'
      : fields.length > 0
        ? fields.join('+')
        : 'id-mismatch'

    return {
      frame: div.frame,
      unitType,
      unitTypeLabel,
      fieldSignature,
      fields,
      countMismatch,
      oracleCount: div.oracle.length,
      kernelCount: div.kernel.length,
      differingUnitIds: sortedDiffIds,
      sampleOracleRow,
      sampleKernelRow,
    }
  }

  const sampleOracleRow = oracleOnlyRaw[0] ?? null
  const sampleKernelRow = kernelOnlyRaw[0] ?? null
  const diffIdSet = new Set<number>()
  if (div.unitId !== undefined && div.unitId !== null) {
    diffIdSet.add(div.unitId)
  }
  if (unitType === 't4') {
    for (const raw of [...oracleOnlyRaw, ...kernelOnlyRaw]) {
      const id = Number.parseInt(raw.split(',')[0] ?? '', 10)
      if (Number.isInteger(id)) diffIdSet.add(id)
    }
    const fields: UnitStateFieldTag[] = countMismatch ? [] : ['item']
    const fieldSignature = countMismatch
      ? 'count-mismatch'
      : div.field !== undefined && div.field.length > 0 && div.field !== 'presence'
        ? `item:${div.field}`
        : 'item'
    return {
      frame: div.frame,
      unitType,
      unitTypeLabel,
      fieldSignature,
      fields,
      countMismatch,
      oracleCount: div.oracle.length,
      kernelCount: div.kernel.length,
      differingUnitIds: [...diffIdSet].sort((a, b) => a - b),
      sampleOracleRow,
      sampleKernelRow,
    }
  }

  if (unitType === 'st') {
    for (const raw of [...oracleOnlyRaw, ...kernelOnlyRaw]) {
      const parts = raw.split(':')
      const id = Number.parseInt(parts[1] ?? '', 10)
      if (Number.isInteger(id)) diffIdSet.add(id)
    }
  } else if (unitType === 'dot') {
    for (const raw of [...oracleOnlyRaw, ...kernelOnlyRaw]) {
      const parts = raw.split(',')
      const id = Number.parseInt(parts[1] ?? '', 10)
      if (Number.isInteger(id)) diffIdSet.add(id)
    }
  }

  const primaryField: UnitStateFieldTag =
    unitType === 'gs'
      ? 'seed'
      : unitType === 'st'
        ? 'state'
        : unitType === 'dot'
          ? 'dot'
          : 'dmg'
  const fields: UnitStateFieldTag[] = countMismatch && unitType !== 'gs' ? [] : [primaryField]
  const fieldSignature =
    unitType === 'gs'
      ? 'gs'
      : countMismatch
        ? 'count-mismatch'
        : div.field !== undefined && div.field.length > 0
          ? div.field
          : primaryField

  return {
    frame: div.frame,
    unitType,
    unitTypeLabel,
    fieldSignature,
    fields,
    countMismatch,
    oracleCount: div.oracle.length,
    kernelCount: div.kernel.length,
    differingUnitIds: [...diffIdSet].sort((a, b) => a - b),
    sampleOracleRow,
    sampleKernelRow,
  }
}

/**
 * Extract a `D2Game.dll` / `D2Common.dll` hex VA from a blocked entry (`blockedFunction` first,
 * then scanning `blockedError` for `0x6F[CD][0-9A-Fa-f]{5}`).
 */
export function extractBlockedVa(entry: PlayRecordingManifestEntry): string | null {
  if (entry.blockedFunction !== undefined) {
    return normalizeVaHex(entry.blockedFunction)
  }
  if (entry.blockedError !== undefined) {
    const match = D2GAME_VA_INLINE_RE.exec(entry.blockedError)
    if (match !== null) {
      return normalizeVaHex(match[0])
    }
  }
  return null
}

/**
 * Normalize a free-form `blockedError` message (without a DLL VA) into a deterministic cluster
 * error-class slug so sibling cells hitting the same runtime error group together.
 */
export function normalizeBlockedErrorClass(errorMessage: string): string {
  const firstLine = (errorMessage.split(/\r?\n/)[0] ?? '').trim()
  const scrubbed = firstLine
    .replace(/0x[0-9a-fA-F]+/g, '')
    .replace(/(?:\/[A-Za-z0-9._-]+)+/g, ' path ')
    .replace(/"[^"]*"|'[^']*'/g, ' str ')
    .replace(/\b[Ff]?\d+\b/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return scrubbed.length > 0 ? `err:${scrubbed}` : 'err:unknown'
}

/**
 * Impact ranking comparator:
 *   1. `affectedCount` DESC (highest blast radius first)
 *   2. `blockedPriorityBoost` DESC (blocked cells = 1 rank above diverged = 0 on count ties)
 *   3. `earliestDivergenceFrame` ASC (earlier divergence frame first; `null` sorted last)
 *   4. `clusterKey` ASC (deterministic lexical tie-breaker)
 */
export function compareClustersForRanking(a: DivergenceCluster, b: DivergenceCluster): number {
  if (a.affectedCount !== b.affectedCount) {
    return b.affectedCount - a.affectedCount
  }
  if (a.blockedPriorityBoost !== b.blockedPriorityBoost) {
    return b.blockedPriorityBoost - a.blockedPriorityBoost
  }
  if (a.earliestDivergenceFrame !== b.earliestDivergenceFrame) {
    if (a.earliestDivergenceFrame === null) return 1
    if (b.earliestDivergenceFrame === null) return -1
    return a.earliestDivergenceFrame - b.earliestDivergenceFrame
  }
  return a.clusterKey < b.clusterKey ? -1 : a.clusterKey > b.clusterKey ? 1 : 0
}

function classifySourceMode(absDir: string): 'manual' | 'bot' | 'custom' {
  if (absDir === MANUAL_PLAY_RECORDINGS_DIR) return 'manual'
  if (absDir === BOT_PLAY_RECORDINGS_DIR) return 'bot'
  return 'custom'
}

function resolveTargetDirectories(options: ClusterPlayDivergencesOptions): string[] {
  if (options.both === true && (options.dir !== undefined || options.dirs !== undefined)) {
    throw new Error('Cannot specify --both together with --dir')
  }
  if (options.dir !== undefined && options.dirs !== undefined) {
    throw new Error('Cannot specify both dir and dirs')
  }
  if (options.dirs !== undefined) {
    if (options.dirs.length === 0) {
      throw new Error('dirs must contain at least one manifest directory')
    }
    const out: string[] = []
    const seen = new Set<string>()
    for (const d of options.dirs) {
      const resolvedDir = resolvePlayRecordingDir(d)
      if (!seen.has(resolvedDir)) {
        seen.add(resolvedDir)
        out.push(resolvedDir)
      }
    }
    return out
  }
  if (options.dir !== undefined) {
    return [resolvePlayRecordingDir(options.dir)]
  }
  return [MANUAL_PLAY_RECORDINGS_DIR, BOT_PLAY_RECORDINGS_DIR]
}

interface MutableClusterBucket {
  readonly clusterKey: string
  readonly kind: ClusterKind
  readonly blockedPriorityBoost: 0 | 1
  readonly title: string
  readonly primaryVa: string | null
  readonly primarySymbol: string | null
  readonly constructorVas: readonly string[]
  readonly opcodeHex?: string
  readonly opcodeName?: string
  readonly mismatchKind?: PacketMismatchKind
  readonly unitType?: UnitTypeTag
  readonly fieldSignature?: string
  readonly blockedErrorClass?: string
  readonly recordings: ClusteredRecordingMember[]
}

/**
 * Scan one or both play-recording manifests and cluster all S2C packet divergences, unit-state-only
 * divergences, and blocked cells by root cause, ranked by impact.
 */
export async function clusterPlayDivergences(
  options: ClusterPlayDivergencesOptions = {},
): Promise<ClusterPlayDivergencesReport> {
  if (options.group !== undefined && !VALID_GROUPS.has(options.group)) {
    throw new Error(
      `Invalid --group ${JSON.stringify(options.group)} (expected one of: ${ALL_BOT_RECORDING_GROUP_IDS.join(', ')})`,
    )
  }
  const groupFilter = options.group ?? null
  const kbPath = resolve(options.kbPath ?? DEFAULT_S2C_OPCODES_KB_PATH)
  const callgraphManifestPath = resolve(
    options.callgraphManifestPath ?? DEFAULT_CALLGRAPH_MANIFEST_PATH,
  )
  const symbolByVa = loadManifestSymbolMap(callgraphManifestPath)
  const opcodeTable = parseS2cOpcodeTable(readFileSync(kbPath, 'utf8'), {
    requireFullTable: true,
    symbolByVa,
  })
  const targetDirs = resolveTargetDirectories(options)

  let cachedResolver: AreaBootstrapResolver | undefined = options.resolveAreaBootstrap
  const ensureResolver = async (): Promise<AreaBootstrapResolver> => {
    if (cachedResolver !== undefined) return cachedResolver
    const tilesDir = resolve(options.tilesDir ?? DEFAULT_TILES_DIR)
    if (!existsSync(join(tilesDir, 'index.json'))) {
      throw new Error(
        `Missing packed tiles at ${tilesDir} (required to replay unit-state divergences; pass --tiles <dir>)`,
      )
    }
    const mapService = await loadMapServiceFromDir(tilesDir)
    if (mapService.getDrlgBundleData() === null) {
      throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
    }
    cachedResolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    return cachedResolver
  }

  const runUnitStateInspection = async (
    bundle: PlayRecordingBundle113c,
    oracleBuf: Buffer,
    entry: PlayRecordingManifestEntry,
  ): Promise<OracleUnitStateDivergence | null> => {
    if (options.inspectUnitState !== undefined) {
      return await options.inspectUnitState(bundle, oracleBuf, entry)
    }
    const resolver = await ensureResolver()
    const probe = createUnitStateProbe(oracleBuf)
    const replayOpts = {
      resolveAreaBootstrap: resolver,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: probe.onFrame,
      onAfterReplay: probe.onAfterReplay,
    }
    if (isMultiClientBundle(bundle)) {
      replayMultiClientPlayRecording113c(bundle, replayOpts)
    } else {
      replayPlayRecording113c(bundle, replayOpts)
    }
    return probe.finish()
  }

  const buckets = new Map<string, MutableClusterBucket>()
  const sources: SourceManifestSummary[] = []
  let totalRecordingsScanned = 0
  let totalZeroDivergence = 0
  let totalS2cDiverged = 0
  let totalStateOnlyDiverged = 0
  let totalBlocked = 0

  for (const absDir of targetDirs) {
    const manifest = readPlayRecordingManifest(absDir)
    // A documented exception needs a reason, a tracked issue and a kb/ proof that exists on disk.
    assertDocumentedExceptionsProven(manifest)
    const sourceMode = classifySourceMode(absDir)
    const sourceDirDisplay = repoRelativeOrAbsolute(absDir)
    const filtered =
      groupFilter === null
        ? manifest.recordings
        : manifest.recordings.filter((entry) => entry.group === groupFilter)

    let zeroCount = 0
    let s2cCount = 0
    let stateOnlyCount = 0
    let blockedCount = 0

    for (const entry of filtered) {
      totalRecordingsScanned++

      // Class 3 — Blocked cells (no recording/trace bundle on disk)
      if (entry.outcome === 'blocked') {
        blockedCount++
        totalBlocked++
        const va = extractBlockedVa(entry)
        const symbol = va !== null ? (symbolByVa.get(va) ?? null) : null
        const rawError = entry.blockedError ?? 'Blocked without error message'
        const errorClass = va !== null ? va : normalizeBlockedErrorClass(rawError)
        const clusterKey = `blocked:${errorClass}`
        const title =
          va !== null
            ? symbol !== null
              ? `Blocked at ${va} (${symbol})`
              : `Blocked at ${va}`
            : `Blocked (${errorClass})`
        const member: ClusteredRecordingMember = {
          name: entry.name,
          cellId: entry.cellId ?? null,
          group: entry.group ?? null,
          issue: entry.issue ?? null,
          sourceDir: sourceDirDisplay,
          sourceMode,
          frames: entry.frames,
          dllFramesCompared: entry.dllFramesCompared,
          dllMatchingFrames: entry.dllMatchingFrames,
          dllFirstDivergence: entry.dllFirstDivergence,
          dllFirstStateDivergence: entry.dllFirstStateDivergence,
          exceptionReason: entry.exceptionReason ?? null,
          exceptionKbProof: entry.exceptionKbProof ?? null,
          isDocumentedException: entry.exceptionReason !== undefined,
          blockedDetail: {
            va,
            symbol,
            errorClass,
            rawError,
          },
        }
        let bucket = buckets.get(clusterKey)
        if (bucket === undefined) {
          bucket = {
            clusterKey,
            kind: 'blocked',
            blockedPriorityBoost: 1,
            title,
            primaryVa: va,
            primarySymbol: symbol,
            constructorVas: va !== null ? [va] : [],
            blockedErrorClass: errorClass,
            recordings: [],
          }
          buckets.set(clusterKey, bucket)
        }
        bucket.recordings.push(member)
        continue
      }

      // Zero-divergence recordings: no cluster needed. The manifest verdict is only meaningful for
      // a trace recorded with out-of-frame S2C capture; one recorded without it compared fewer
      // packets and must never count as zero-divergence.
      if (entry.dllFirstDivergence === null && entry.dllFirstStateDivergence === null) {
        const zeroTracePath = join(absDir, `${entry.name}.dll-trace.ndjson.gz`)
        if (!playTraceHasOutOfFrameCapture(zeroTracePath)) {
          throw new Error(
            `${entry.name} (${sourceDirDisplay}): real-DLL trace lacks "s2cOutOfFrame": true; re-record it with out-of-frame S2C capture before it can count as zero-divergence`,
          )
        }
        zeroCount++
        totalZeroDivergence++
        continue
      }

      const bundlePath = join(absDir, `${entry.name}.d2play.json`)
      const tracePath = join(absDir, `${entry.name}.dll-trace.ndjson.gz`)
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
      const oracleBuf = readGzipBufferSync(tracePath)

      // Class 1 — S2C Packet Divergences (`dllFirstDivergence !== null`)
      if (entry.dllFirstDivergence !== null) {
        s2cCount++
        totalS2cDiverged++
        const cmp = isMultiClientBundle(bundle)
          ? compareMultiClientOracleWithRecording(oracleBuf, bundle, bundle.scenario, {
              expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
            })
          : compareOracleWithRecording(oracleBuf, bundle.d2cap, bundle.scenario.frames, {
              expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
            })
        if (cmp.firstDivergence === null) {
          throw new Error(
            `Stale manifest entry ${entry.name} (${sourceDirDisplay}): manifest records dllFirstDivergence=F${entry.dllFirstDivergence}, but compareOracleWithRecording found zero S2C divergence`,
          )
        }
        const packetDetail = classifyFirstPacketDivergence(cmp.firstDivergence, opcodeTable)
        const vaPart = packetDetail.primaryVa ?? 'unmapped'
        const clusterKey = `s2c:${packetDetail.opcodeHex}:${packetDetail.kind}:${vaPart}`

        let earlyStatePrecursor: EarlyStatePrecursorDetail | undefined
        if (
          entry.dllFirstStateDivergence !== null &&
          entry.dllFirstStateDivergence < packetDetail.frame
        ) {
          const stateDiv = await runUnitStateInspection(bundle, oracleBuf, entry)
          if (stateDiv !== null && stateDiv.frame < packetDetail.frame) {
            const detail = classifyUnitStateDivergence(stateDiv)
            earlyStatePrecursor = {
              manifestFrame: entry.dllFirstStateDivergence,
              frame: detail.frame,
              reproducedOnCurrentKernel: true,
              unitType: detail.unitType,
              unitTypeLabel: detail.unitTypeLabel,
              fieldSignature: detail.fieldSignature,
              detail,
            }
          } else {
            earlyStatePrecursor = {
              manifestFrame: entry.dllFirstStateDivergence,
              frame: entry.dllFirstStateDivergence,
              reproducedOnCurrentKernel: false,
              unitType: null,
              unitTypeLabel: null,
              fieldSignature: 'unreproduced-on-current-kernel',
              detail: null,
            }
          }
        }

        const symSuffix =
          packetDetail.primarySymbol !== null ? ` (${packetDetail.primarySymbol})` : ''
        const title = `S2C ${packetDetail.opcodeHex} ${packetDetail.opcodeName} [${packetDetail.kind}] @ ${vaPart}${symSuffix}`

        const member: ClusteredRecordingMember = {
          name: entry.name,
          cellId: entry.cellId ?? null,
          group: entry.group ?? null,
          issue: entry.issue ?? null,
          sourceDir: sourceDirDisplay,
          sourceMode,
          frames: entry.frames,
          dllFramesCompared: entry.dllFramesCompared,
          dllMatchingFrames: entry.dllMatchingFrames,
          dllFirstDivergence: packetDetail.frame,
          dllFirstStateDivergence: entry.dllFirstStateDivergence,
          exceptionReason: entry.exceptionReason ?? null,
          exceptionKbProof: entry.exceptionKbProof ?? null,
          isDocumentedException: entry.exceptionReason !== undefined,
          packetDetail,
          ...(earlyStatePrecursor !== undefined ? { earlyStatePrecursor } : {}),
        }
        let bucket = buckets.get(clusterKey)
        if (bucket === undefined) {
          bucket = {
            clusterKey,
            kind: 's2c',
            blockedPriorityBoost: 0,
            title,
            primaryVa: packetDetail.primaryVa,
            primarySymbol: packetDetail.primarySymbol,
            constructorVas: packetDetail.constructorVas,
            opcodeHex: packetDetail.opcodeHex,
            opcodeName: packetDetail.opcodeName,
            mismatchKind: packetDetail.kind,
            recordings: [],
          }
          buckets.set(clusterKey, bucket)
        }
        bucket.recordings.push(member)
        continue
      }

      // Class 2 — Unit-State-Only Divergences (`dllFirstDivergence === null && dllFirstStateDivergence !== null`)
      stateOnlyCount++
      totalStateOnlyDiverged++
      const stateDiv = await runUnitStateInspection(bundle, oracleBuf, entry)
      if (stateDiv === null) {
        throw new Error(
          `Stale manifest entry ${entry.name} (${sourceDirDisplay}): manifest records dllFirstStateDivergence=F${String(entry.dllFirstStateDivergence)}, but live TS replay found zero unit-state divergence`,
        )
      }
      const stateDetail = classifyUnitStateDivergence(stateDiv)
      const clusterKey = `state:${stateDetail.unitType}:${stateDetail.fieldSignature}`
      const title = `Unit-state ${stateDetail.unitType} (${stateDetail.unitTypeLabel}) [${stateDetail.fieldSignature}]`
      const member: ClusteredRecordingMember = {
        name: entry.name,
        cellId: entry.cellId ?? null,
        group: entry.group ?? null,
        issue: entry.issue ?? null,
        sourceDir: sourceDirDisplay,
        sourceMode,
        frames: entry.frames,
        dllFramesCompared: entry.dllFramesCompared,
        dllMatchingFrames: entry.dllMatchingFrames,
        dllFirstDivergence: null,
        dllFirstStateDivergence: stateDetail.frame,
        exceptionReason: entry.exceptionReason ?? null,
        exceptionKbProof: entry.exceptionKbProof ?? null,
        isDocumentedException: entry.exceptionReason !== undefined,
        stateDetail,
      }
      let bucket = buckets.get(clusterKey)
      if (bucket === undefined) {
        bucket = {
          clusterKey,
          kind: 'state',
          blockedPriorityBoost: 0,
          title,
          primaryVa: null,
          primarySymbol: null,
          constructorVas: [],
          unitType: stateDetail.unitType,
          fieldSignature: stateDetail.fieldSignature,
          recordings: [],
        }
        buckets.set(clusterKey, bucket)
      }
      bucket.recordings.push(member)
    }

    sources.push({
      dir: sourceDirDisplay,
      mode: sourceMode,
      totalEntries: manifest.recordings.length,
      filteredEntries: filtered.length,
      zeroDivergenceCount: zeroCount,
      s2cDivergedCount: s2cCount,
      stateOnlyDivergedCount: stateOnlyCount,
      blockedCount,
    })
  }

  const clusters: DivergenceCluster[] = []
  for (const bucket of buckets.values()) {
    const sortedMembers = [...bucket.recordings].sort((a, b) => {
      const af = memberEarliestFrame(a)
      const bf = memberEarliestFrame(b)
      if (af !== bf) {
        if (af === null) return 1
        if (bf === null) return -1
        return af - bf
      }
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    })

    let earliestDivergenceFrame: number | null = null
    const precursorAgg = new Map<string, { count: number; earliestFrame: number }>()
    let earlyStatePrecursorCount = 0

    for (const m of sortedMembers) {
      const f = memberEarliestFrame(m)
      if (f !== null && (earliestDivergenceFrame === null || f < earliestDivergenceFrame)) {
        earliestDivergenceFrame = f
      }
      if (m.earlyStatePrecursor !== undefined) {
        earlyStatePrecursorCount++
        const p = m.earlyStatePrecursor
        const sig =
          p.unitType !== null ? `state:${p.unitType}:${p.fieldSignature}` : p.fieldSignature
        const cur = precursorAgg.get(sig)
        if (cur === undefined) {
          precursorAgg.set(sig, { count: 1, earliestFrame: p.frame })
        } else {
          cur.count++
          if (p.frame < cur.earliestFrame) cur.earliestFrame = p.frame
        }
      }
    }

    const earlyStatePrecursors: EarlyStatePrecursorSummary[] = [...precursorAgg.entries()]
      .map(([signature, agg]) => ({
        signature,
        count: agg.count,
        earliestFrame: agg.earliestFrame,
      }))
      .sort((a, b) => {
        if (a.count !== b.count) return b.count - a.count
        if (a.earliestFrame !== b.earliestFrame) return a.earliestFrame - b.earliestFrame
        return a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0
      })

    clusters.push({
      clusterKey: bucket.clusterKey,
      kind: bucket.kind,
      affectedCount: sortedMembers.length,
      exceptedCount: sortedMembers.filter((m) => m.isDocumentedException).length,
      unexceptedCount: sortedMembers.filter((m) => !m.isDocumentedException).length,
      blockedPriorityBoost: bucket.blockedPriorityBoost,
      earliestDivergenceFrame,
      title: bucket.title,
      primaryVa: bucket.primaryVa,
      primarySymbol: bucket.primarySymbol,
      constructorVas: bucket.constructorVas,
      ...(bucket.opcodeHex !== undefined ? { opcodeHex: bucket.opcodeHex } : {}),
      ...(bucket.opcodeName !== undefined ? { opcodeName: bucket.opcodeName } : {}),
      ...(bucket.mismatchKind !== undefined ? { mismatchKind: bucket.mismatchKind } : {}),
      ...(bucket.unitType !== undefined ? { unitType: bucket.unitType } : {}),
      ...(bucket.fieldSignature !== undefined ? { fieldSignature: bucket.fieldSignature } : {}),
      ...(bucket.blockedErrorClass !== undefined
        ? { blockedErrorClass: bucket.blockedErrorClass }
        : {}),
      earlyStatePrecursorCount,
      earlyStatePrecursors,
      recordings: sortedMembers,
    })
  }

  clusters.sort(compareClustersForRanking)

  return {
    mappingStrategy: 'kb-markdown-static-v1',
    mappingRationale: S2C_MAPPING_RATIONALE,
    kbPath: repoRelativeOrAbsolute(kbPath),
    groupFilter,
    sources,
    totalRecordingsScanned,
    totalZeroDivergence,
    totalDivergedOrBlocked: totalS2cDiverged + totalStateOnlyDiverged + totalBlocked,
    totalS2cDiverged,
    totalStateOnlyDiverged,
    totalBlocked,
    clusterCount: clusters.length,
    activeUnexceptedClusterCount: clusters.filter((c) => c.unexceptedCount > 0).length,
    fullyExceptedClusterCount: clusters.filter((c) => c.unexceptedCount === 0).length,
    totalDocumentedExceptions: clusters.reduce((n, c) => n + c.exceptedCount, 0),
    clusters,
  }
}

function memberEarliestFrame(m: ClusteredRecordingMember): number | null {
  if (m.packetDetail !== undefined) return m.packetDetail.frame
  if (m.stateDetail !== undefined) return m.stateDetail.frame
  return null
}

/**
 * Render a human-readable Markdown summary report sorted by impact ranking.
 */
export function formatClusterReportMarkdown(report: ClusterPlayDivergencesReport): string {
  const lines: string[] = []
  lines.push('# Play-Recording Divergence & Blocked-Path Clusters')
  lines.push('')
  lines.push(`- **S2C Mapping Strategy**: \`${report.mappingStrategy}\` (\`${report.kbPath}\`)`)
  lines.push(`- **Rationale**: ${report.mappingRationale}`)
  if (report.groupFilter !== null) {
    lines.push(`- **Group Filter**: \`${report.groupFilter}\``)
  }
  lines.push(
    `- **Scanned**: ${report.totalRecordingsScanned} recording(s) across ${report.sources.length} manifest(s) — **${report.totalZeroDivergence}** zero-divergence, **${report.totalS2cDiverged}** S2C-diverged, **${report.totalStateOnlyDiverged}** state-only-diverged, **${report.totalBlocked}** blocked`,
  )
  lines.push(
    `- **Clusters**: **${report.clusterCount}** (ranked by \`affectedCount DESC, blockedPriorityBoost DESC, earliestDivergenceFrame ASC, clusterKey ASC\`)`,
  )
  lines.push(
    `- **Active unexcepted clusters**: **${report.activeUnexceptedClusterCount}** | **Fully excepted clusters**: **${report.fullyExceptedClusterCount}** | **Documented exceptions**: **${report.totalDocumentedExceptions}** recording(s) (each has \`exceptionReason\`, a tracked issue and a \`kb/\` proof on disk; an exception is still a divergence and is never counted as covered)`,
  )
  lines.push('')
  lines.push('## Manifest Sources')
  lines.push('')
  lines.push('| Mode | Directory | Entries | Zero-Div | S2C-Div | State-Only | Blocked |')
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: |')
  for (const s of report.sources) {
    lines.push(
      `| ${s.mode} | \`${s.dir}\` | ${s.filteredEntries}/${s.totalEntries} | ${s.zeroDivergenceCount} | ${s.s2cDivergedCount} | ${s.stateOnlyDivergedCount} | ${s.blockedCount} |`,
    )
  }
  lines.push('')

  if (report.clusters.length === 0) {
    lines.push('## Clusters')
    lines.push('')
    lines.push('No divergences or blocked cells found (0 clusters).')
    lines.push('')
    return lines.join('\n')
  }

  lines.push('## Impact-Ranked Clusters')
  lines.push('')
  lines.push('| Rank | Cluster Key | Class | Count | Earliest | Primary VA / Symbol | Precursors | Recordings |')
  lines.push('| ---: | --- | --- | ---: | ---: | --- | --- | --- |')
  for (let i = 0; i < report.clusters.length; i++) {
    const c = report.clusters[i]!
    const earliest = c.earliestDivergenceFrame === null ? '—' : `F${c.earliestDivergenceFrame}`
    const vaCell =
      c.primaryVa !== null
        ? c.primarySymbol !== null
          ? `\`${c.primaryVa}\` (\`${c.primarySymbol}\`)`
          : `\`${c.primaryVa}\``
        : '—'
    const precursorCell =
      c.earlyStatePrecursors.length > 0
        ? c.earlyStatePrecursors
            .map((p) => `\`${p.signature}\` (F${p.earliestFrame}, n=${p.count})`)
            .join('; ')
        : '—'
    const recList = c.recordings
      .map((r) => {
        const f = memberEarliestFrame(r)
        return f === null ? `\`${r.name}\`` : `\`${r.name}\`@F${f}`
      })
      .join(', ')
    lines.push(
      `| ${i + 1} | \`${c.clusterKey}\` | ${c.kind} | ${c.affectedCount} | ${earliest} | ${vaCell} | ${precursorCell} | ${recList} |`,
    )
  }
  lines.push('')

  lines.push('## Cluster Details')
  lines.push('')
  for (let i = 0; i < report.clusters.length; i++) {
    const c = report.clusters[i]!
    lines.push(`### ${i + 1}. \`${c.clusterKey}\` — ${c.title}`)
    lines.push('')
    lines.push(
      `- **Status**: ${c.unexceptedCount > 0 ? 'ACTIVE' : 'EXCEPTED'} — ${c.unexceptedCount} unexcepted, ${c.exceptedCount} documented exception(s)`,
    )
    if (c.constructorVas.length > 0) {
      lines.push(`- **Builder VAs**: ${c.constructorVas.map((v) => `\`${v}\``).join(', ')}`)
    }
    if (c.earlyStatePrecursors.length > 0) {
      lines.push(
        `- **Early Unit-State Precursors** (${c.earlyStatePrecursorCount}/${c.affectedCount} recordings diverged in unit state BEFORE first S2C packet mismatch): ${c.earlyStatePrecursors
          .map((p) => `\`${p.signature}\` earliest F${p.earliestFrame} (n=${p.count})`)
          .join(', ')}`,
      )
    }
    for (const r of c.recordings) {
      const tags: string[] = []
      if (r.group !== null) tags.push(r.group)
      if (r.issue !== null) tags.push(`#${r.issue}`)
      if (r.isDocumentedException) {
        tags.push(`EXCEPTION: ${r.exceptionReason ?? ''} [proof \`${r.exceptionKbProof ?? ''}\`]`)
      }
      const tagStr = tags.length > 0 ? ` (${tags.join(', ')})` : ''
      if (r.packetDetail !== undefined) {
        const p = r.packetDetail
        const extraNote =
          p.kind === 'payload-mismatch'
            ? `byte+${String(p.firstDifferingByteOffset)} DLL=\`${p.oraclePacketHex}\` vs TS=\`${p.recordingPacketHex}\``
            : p.kind === 'opcode-mismatch'
              ? `DLL=${p.oracleOpcodeHex} vs TS=${p.recordingOpcodeHex}${p.swappedOrder ? ' (swapped order)' : ''}`
              : p.kind === 'missing-ts'
                ? `DLL emitted \`${p.oraclePacketHex}\`, TS omitted`
                : `TS emitted extra \`${p.recordingPacketHex}\``
        const precursorStr =
          r.earlyStatePrecursor !== undefined
            ? ` | **early state precursor**: F${r.earlyStatePrecursor.frame} \`${r.earlyStatePrecursor.unitType !== null ? `state:${r.earlyStatePrecursor.unitType}:${r.earlyStatePrecursor.fieldSignature}` : r.earlyStatePrecursor.fieldSignature}\``
            : ''
        lines.push(`- \`${r.name}\`${tagStr} @ F${p.frame} pkt[${p.packetIndex}]: ${extraNote}${precursorStr}`)
      } else if (r.stateDetail !== undefined) {
        const s = r.stateDetail
        lines.push(
          `- \`${r.name}\`${tagStr} @ F${s.frame} (${s.unitType} ${s.unitTypeLabel}, ${s.fieldSignature}, DLL=${s.oracleCount} vs TS=${s.kernelCount}): DLL=\`${s.sampleOracleRow ?? '<none>'}\` vs TS=\`${s.sampleKernelRow ?? '<none>'}\``,
        )
      } else if (r.blockedDetail !== undefined) {
        const b = r.blockedDetail
        lines.push(
          `- \`${r.name}\`${tagStr}: ${b.va !== null ? `VA \`${b.va}\` — ` : ''}${b.rawError}`,
        )
      }
    }
    lines.push('')
  }

  return lines.join('\n')
}

export interface ParsedClusterCliOptions extends ClusterPlayDivergencesOptions {
  readonly json: boolean
}

export function parseClusterPlayDivergencesCli(argv: readonly string[]): ParsedClusterCliOptions {
  let dir: string | undefined
  let both = false
  let group: string | undefined
  let tilesDir: string | undefined
  let kbPath: string | undefined
  let json = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${flag} requires a value`)
      return v
    }
    if (arg === '--dir') dir = value(arg)
    else if (arg === '--both') both = true
    else if (arg === '--group') group = value(arg)
    else if (arg === '--tiles') tilesDir = value(arg)
    else if (arg === '--kb') kbPath = value(arg)
    else if (arg === '--json') json = true
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else throw new Error(`Unexpected positional argument ${arg}`)
  }

  if (both && dir !== undefined) {
    throw new Error('Cannot specify both --both and --dir')
  }
  if (group !== undefined && !VALID_GROUPS.has(group)) {
    throw new Error(
      `Invalid --group ${JSON.stringify(group)} (expected one of: ${ALL_BOT_RECORDING_GROUP_IDS.join(', ')})`,
    )
  }

  return {
    ...(dir !== undefined ? { dir } : {}),
    ...(both ? { both } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(tilesDir !== undefined ? { tilesDir } : {}),
    ...(kbPath !== undefined ? { kbPath } : {}),
    json,
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  const cli = parseClusterPlayDivergencesCli(process.argv.slice(2))
  clusterPlayDivergences(cli).then(
    (report) => {
      if (cli.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      } else {
        process.stdout.write(formatClusterReportMarkdown(report))
      }
    },
    (err: unknown) => {
      console.error('[cluster-play-divergences] FAIL:', err instanceof Error ? err.message : err)
      process.exit(1)
    },
  )
}
