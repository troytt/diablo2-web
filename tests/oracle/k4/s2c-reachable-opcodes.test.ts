import { readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const KB_PATH = join(REPO_ROOT, 'kb/network/d2gs-s2c-reachable-opcodes-113c.md')
const D2NET_PATH = join(REPO_ROOT, 'samples/d2/D2Net.dll')
const ORACLE_DIR = join(REPO_ROOT, 'tests/fixtures/oracle')
const SCENARIO_DIR = join(REPO_ROOT, 'tools/oracle/k6-s2c/scenarios')
const D2TV_PATH = join(REPO_ROOT, 'tests/fixtures/oracle/k4/s2c-113c.d2tv.gz')

const D2NET_S2C_SIZE_TABLE_OFFSET = 0xa900
const D2NET_S2C_TABLE_ENTRIES = 181
const S2C_OPCODE_SPACE = 0xb0

const REACHABLE_STATUS_RE = /^(?:reachable|mp-only)\b/i
const EXCLUDED_STATUS_RE = /^(?:unframeable|excluded|unreachable|not[- ]?reachable)\b/i
const DLL_VA_EVIDENCE_RE = /0x6F[0-9A-Fa-f]{6}(?![0-9A-Za-z_])|D2Net\.dll\s+`?0x6FBFA900`?|0xA900/i
const ROW_TAG_RE = /^\[(G\+T|G|T-only|uncovered)\]\s+/

const EXPECTED_ZERO_S2C_RECORDINGS: readonly string[] = [
  'a1-town-walk',
  'a1c-bloodmoor-fallen',
  'k4-act1-quest',
  'k4-act2-quest',
  'k4-act3-quest',
  'k4-act4-quest',
  'k4-act5-quest',
  'p52-amazon-defense',
  'p52-amazon-valkyrie',
  'p52-barbarian-warcries',
  'p52-necromancer-curses',
  'p52-necromancer-poison-golem',
  'p52-paladin-auras',
  'p52-paladin-merc-aura',
  'p52-sorceress-elemental',
  'p52-sorceress-fire-dot',
]

const EXPECTED_D2TV_ONLY_OPCODES: readonly string[] = [
  '0x18',
  '0x19',
  '0x1A',
  '0x1B',
  '0x1C',
  '0x95',
  '0x96',
  '0xAF',
]

const EXPECTED_UNCOVERED_REACHABLE_OPCODES: readonly string[] = [
  '0x00',
  '0x01',
  '0x02',
  '0x06',
  '0x0B',
  '0x10',
  '0x16',
  '0x18',
  '0x19',
  '0x1A',
  '0x1B',
  '0x1C',
  '0x5C',
  '0x5E',
  '0x5F',
  '0x62',
  '0x6A',
  '0x73',
  '0x78',
  '0x79',
  '0x7B',
  '0x7E',
  '0x8B',
  '0x8C',
  '0x8F',
  '0x90',
  '0x91',
  '0x92',
  '0x94',
  '0x95',
  '0x96',
  '0xAF',
]

const NEW_K6_S2C_SCENARIOS: readonly {
  readonly stem: string
  readonly frames: number
  readonly inputs: number
}[] = [
  { stem: 'k6s2c-act1-repair-merc-intro', frames: 660, inputs: 27 },
  { stem: 'k6s2c-act5-evilhut', frames: 270, inputs: 14 },
  { stem: 'k6s2c-nm-merc-expword', frames: 440, inputs: 17 },
]

interface ParsedKbSpec {
  readonly raw: string
  readonly totalOpcodes: number
  readonly reachable: ReadonlySet<number>
  readonly mpOnly: ReadonlySet<number>
  readonly excluded: ReadonlySet<number>
  readonly d2NetSizes: ReadonlyMap<number, number>
  readonly rowCoverageTags: ReadonlyMap<number, string>
  readonly invalidD2NetSizeCells: readonly string[]
  readonly overlap: readonly string[]
  readonly missing: readonly string[]
  readonly outOfRange: readonly string[]
  readonly ambiguousStatus: readonly string[]
  readonly missingEvidence: readonly string[]
  readonly uncoveredSectionOpcodes: readonly string[]
  readonly legacyZeroS2cRecordings: readonly string[]
}

function fmtHex(op: number): string {
  return `0x${op.toString(16).toUpperCase().padStart(2, '0')}`
}

function stripMd(cell: string): string {
  return cell.replace(/[*`_~]+/g, '').trim()
}

function parseReachableOpcodeSpec(mdPath: string): ParsedKbSpec {
  const raw = readFileSync(mdPath, 'utf-8')
  const lines = raw.split(/\r?\n/)
  const reachable = new Set<number>()
  const mpOnly = new Set<number>()
  const excluded = new Set<number>()
  const d2NetSizes = new Map<number, number>()
  const rowCoverageTags = new Map<number, string>()
  const invalidD2NetSizeCells: string[] = []
  const seen = new Set<number>()
  const overlap: string[] = []
  const outOfRange: string[] = []
  const ambiguousStatus: string[] = []
  const missingEvidence: string[] = []
  const uncoveredSectionOpcodes: string[] = []
  const legacyZeroS2cRecordings: string[] = []

  let inTable = false
  let opCol = -1
  let statusCol = -1
  let sizeCol = -1
  let notesCol = -1
  let activeSection: 'none' | 'uncovered' | 'legacy' = 'none'

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^##\s+/.test(trimmed)) {
      if (/^##\s+Uncovered Reachable Opcodes\b/.test(trimmed)) {
        activeSection = 'uncovered'
      } else if (/^##\s+Legacy Pre-S2C Zero-S2C Oracle Recordings\b/.test(trimmed)) {
        activeSection = 'legacy'
      } else {
        activeSection = 'none'
      }
    } else if (activeSection === 'uncovered' && /^-\s+\*\*Category\s+\d+\b/.test(trimmed)) {
      for (const match of trimmed.matchAll(/`0[xX]([0-9A-Fa-f]{2})`/g)) {
        uncoveredSectionOpcodes.push(fmtHex(Number.parseInt(match[1]!, 16)))
      }
    } else if (activeSection === 'legacy') {
      const legacyMatch = /^-\s+`([a-z0-9-]+)`\s*$/.exec(trimmed)
      if (legacyMatch) {
        legacyZeroS2cRecordings.push(legacyMatch[1]!)
      }
    }

    if (!trimmed.startsWith('|')) {
      inTable = false
      opCol = -1
      statusCol = -1
      sizeCol = -1
      notesCol = -1
      continue
    }
    const cells = trimmed
      .slice(1, trimmed.endsWith('|') ? -1 : undefined)
      .split('|')
      .map((c) => c.trim())

    if (!inTable) {
      const lowered = cells.map((c) => stripMd(c).toLowerCase())
      opCol = lowered.findIndex((c) => c === 'opcode')
      statusCol = lowered.findIndex((c) => c === 'status')
      sizeCol = lowered.findIndex((c) => c === 'd2net size')
      notesCol = lowered.findIndex((c) => c.includes('evidence') || c.includes('notes'))
      if (opCol >= 0 && statusCol >= 0) {
        inTable = true
      }
      continue
    }

    if (cells.every((c) => /^:?-+:?$/.test(c))) {
      continue
    }

    const opMatch = /^`?0[xX]([0-9A-Fa-f]{2,4})`?$/.exec(cells[opCol] ?? '')
    if (!opMatch) {
      continue
    }
    const op = Number.parseInt(opMatch[1]!, 16)
    if (op < 0 || op >= S2C_OPCODE_SPACE) {
      outOfRange.push(fmtHex(op))
      continue
    }
    if (seen.has(op)) {
      overlap.push(fmtHex(op))
    }
    seen.add(op)

    const sizeCell = sizeCol >= 0 ? stripMd(cells[sizeCol] ?? '') : ''
    if (/^-1(?:\s*\(var\))?$/.test(sizeCell)) {
      d2NetSizes.set(op, -1)
    } else if (/^\d+$/.test(sizeCell)) {
      d2NetSizes.set(op, Number.parseInt(sizeCell, 10))
    } else {
      invalidD2NetSizeCells.push(`${fmtHex(op)}:${sizeCell}`)
    }

    const status = stripMd(cells[statusCol] ?? '')
    const notes = notesCol >= 0 ? (cells[notesCol] ?? '') : ''
    const isExcluded = EXCLUDED_STATUS_RE.test(status)
    const isReachable = REACHABLE_STATUS_RE.test(status)

    if (isExcluded === isReachable) {
      ambiguousStatus.push(`${fmtHex(op)}:${status}`)
    } else if (isExcluded) {
      if (reachable.has(op)) {
        overlap.push(fmtHex(op))
      }
      excluded.add(op)
      if (notes.length < 16 || !DLL_VA_EVIDENCE_RE.test(notes)) {
        missingEvidence.push(fmtHex(op))
      }
    } else {
      if (excluded.has(op)) {
        overlap.push(fmtHex(op))
      }
      reachable.add(op)
      if (/^mp-only\b/i.test(status)) {
        mpOnly.add(op)
      }
      if (notes.length < 16 || !DLL_VA_EVIDENCE_RE.test(notes)) {
        missingEvidence.push(fmtHex(op))
      }
      const tagMatch = ROW_TAG_RE.exec(notes)
      rowCoverageTags.set(op, tagMatch?.[1] ?? 'MISSING')
    }
  }

  const missing: string[] = []
  for (let op = 0; op < S2C_OPCODE_SPACE; op++) {
    if (!seen.has(op)) {
      missing.push(fmtHex(op))
    }
  }

  return {
    raw,
    totalOpcodes: seen.size,
    reachable,
    mpOnly,
    excluded,
    d2NetSizes,
    rowCoverageTags,
    invalidD2NetSizeCells,
    overlap,
    missing,
    outOfRange,
    ambiguousStatus,
    missingEvidence,
    uncoveredSectionOpcodes: uncoveredSectionOpcodes.sort(),
    legacyZeroS2cRecordings: legacyZeroS2cRecordings.sort(),
  }
}

function readD2NetS2cSizes(dllPath: string): readonly number[] {
  const buf = readFileSync(dllPath)
  const minBytes = D2NET_S2C_SIZE_TABLE_OFFSET + D2NET_S2C_TABLE_ENTRIES * 4
  if (buf.byteLength < minBytes) {
    throw new Error(`D2Net.dll truncated: ${buf.byteLength} < ${minBytes}`)
  }
  const sizes: number[] = []
  for (let op = 0; op < S2C_OPCODE_SPACE; op++) {
    sizes.push(buf.readInt32LE(D2NET_S2C_SIZE_TABLE_OFFSET + op * 4))
  }
  return sizes
}

function collectOracleGzFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectOracleGzFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.oracle.ndjson.gz')) {
      results.push(full)
    }
  }
  return results.sort()
}

function scanGoldenS2cOpcodes(
  oracleDir: string,
  d2NetSizes: readonly number[],
): {
  readonly fileCount: number
  readonly opcodes: ReadonlySet<number>
  readonly zeroS2cRecordings: readonly string[]
  readonly nonOracleSources: readonly string[]
  readonly wireSizeMismatches: readonly string[]
} {
  const files = collectOracleGzFiles(oracleDir)
  const opcodes = new Set<number>()
  const zeroS2cRecordings: string[] = []
  const nonOracleSources: string[] = []
  const wireSizeMismatches: string[] = []

  for (const file of files) {
    const text = gunzipSync(readFileSync(file)).toString('utf-8')
    const lines = text.split('\n').filter((l) => l.trim().length > 0)
    const fileName = basename(file)
    if (lines.length === 0) {
      nonOracleSources.push(`${fileName}:empty`)
      zeroS2cRecordings.push(basename(file, '.oracle.ndjson.gz'))
    } else {
      const hdr = JSON.parse(lines[0]!) as { source?: unknown }
      if (hdr.source !== 'oracle') {
        nonOracleSources.push(`${fileName}:${String(hdr.source)}`)
      }
      let fileHasS2c = false
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as { frame?: number; s2c?: unknown }
        if (Array.isArray(row.s2c)) {
          for (const hex of row.s2c) {
            if (typeof hex === 'string' && hex.length >= 2) {
              const op = Number.parseInt(hex.slice(0, 2), 16)
              opcodes.add(op)
              fileHasS2c = true
              const expectedSize = op >= 0 && op < S2C_OPCODE_SPACE ? d2NetSizes[op]! : 0
              if (expectedSize === 0 || (expectedSize > 0 && hex.length !== expectedSize * 2)) {
                wireSizeMismatches.push(
                  `${fileName}:f${row.frame ?? i}:${fmtHex(op)}:len=${hex.length / 2}:dll=${expectedSize}`,
                )
              }
            }
          }
        }
      }
      if (!fileHasS2c) {
        zeroS2cRecordings.push(basename(file, '.oracle.ndjson.gz'))
      }
    }
  }

  return {
    fileCount: files.length,
    opcodes,
    zeroS2cRecordings: zeroS2cRecordings.sort(),
    nonOracleSources,
    wireSizeMismatches,
  }
}

function scanD2tvOpcodes(d2tvPath: string): ReadonlySet<number> {
  const raw = gunzipSync(readFileSync(d2tvPath))
  const opcodes = new Set<number>()
  for (let off = 32; off <= raw.byteLength - 64; off += 64) {
    opcodes.add(raw[off + 27]!)
  }
  return opcodes
}

describe('M3-K4 (#2034) milestone scope gate: 1.13c server-reachable S2C opcode inventory and golden coverage', () => {
  const kb = parseReachableOpcodeSpec(KB_PATH)
  const d2NetSizes = readD2NetS2cSizes(D2NET_PATH)
  const d2NetSizeZero = new Set<number>(
    d2NetSizes.flatMap((size, op) => (size === 0 ? [op] : [])),
  )
  const golden = scanGoldenS2cOpcodes(ORACLE_DIR, d2NetSizes)
  const d2tv = scanD2tvOpcodes(D2TV_PATH)

  it('partitions all 176 S2C opcode slots (0x00..0xAF) into 122 server-reachable and 54 excluded entries with zero overlap', () => {
    expect(kb.totalOpcodes).toBe(176)
    expect(kb.reachable.size).toBe(122)
    expect(kb.mpOnly.size).toBe(8)
    expect(kb.excluded.size).toBe(54)
    expect(kb.overlap).toEqual([])
    expect(kb.missing).toEqual([])
    expect(kb.outOfRange).toEqual([])
    expect(kb.ambiguousStatus).toEqual([])
    expect(kb.missingEvidence).toEqual([])
  })

  it('matches all 176 D2Net.dll 0xA900 wire sizes and excludes every size-0 unframeable slot from the server-reachable S2C opcode list', () => {
    expect(d2NetSizes).toHaveLength(176)
    expect(kb.invalidD2NetSizeCells).toEqual([])
    const sizeMismatches: string[] = []
    for (let op = 0; op < S2C_OPCODE_SPACE; op++) {
      const dllSize = d2NetSizes[op]!
      const kbSize = kb.d2NetSizes.get(op)
      if (kbSize !== dllSize) {
        sizeMismatches.push(`${fmtHex(op)}:kb=${String(kbSize)}:dll=${dllSize}`)
      }
    }
    expect(sizeMismatches).toEqual([])

    expect(d2NetSizeZero.size).toBe(37)
    const sizeZeroNotExcluded = [...d2NetSizeZero]
      .filter((op) => !kb.excluded.has(op))
      .sort((a, b) => a - b)
      .map(fmtHex)
    expect(sizeZeroNotExcluded).toEqual([])
  })

  it('confirms all real-DLL golden S2C opcodes and D2TV opcodes are subsets of the 122 server-reachable S2C opcodes', () => {
    expect(golden.nonOracleSources).toEqual([])
    expect(golden.wireSizeMismatches).toEqual([])
    const goldenNotInList = [...golden.opcodes]
      .filter((op) => !kb.reachable.has(op))
      .sort((a, b) => a - b)
      .map(fmtHex)
    const d2tvNotInList = [...d2tv]
      .filter((op) => !kb.reachable.has(op))
      .sort((a, b) => a - b)
      .map(fmtHex)

    expect(goldenNotInList).toEqual([])
    expect(d2tvNotInList).toEqual([])
  })

  it('locks exact measured real-DLL golden S2C coverage (90 / 122), D2TV-only out-of-window opcodes (8), uncovered set (32), and KB prose/tags', () => {
    const goldenCovered = [...golden.opcodes].filter((op) => kb.reachable.has(op))
    const d2tvOnlyHex = [...d2tv]
      .filter((op) => !golden.opcodes.has(op))
      .sort((a, b) => a - b)
      .map(fmtHex)
    const combinedCovered = new Set([...golden.opcodes, ...d2tv])
    const uncoveredReachableHex = [...kb.reachable]
      .filter((op) => !golden.opcodes.has(op))
      .sort((a, b) => a - b)
      .map(fmtHex)

    expect(golden.fileCount).toBe(53)
    expect(goldenCovered).toHaveLength(90)
    expect(d2tv.size).toBe(34)
    expect(d2tvOnlyHex).toEqual(EXPECTED_D2TV_ONLY_OPCODES)
    expect(combinedCovered.size).toBe(98)
    expect(uncoveredReachableHex).toEqual(EXPECTED_UNCOVERED_REACHABLE_OPCODES)
    expect(golden.zeroS2cRecordings).toEqual(EXPECTED_ZERO_S2C_RECORDINGS)
    expect(kb.legacyZeroS2cRecordings).toEqual(EXPECTED_ZERO_S2C_RECORDINGS)
    expect(kb.uncoveredSectionOpcodes).toEqual(EXPECTED_UNCOVERED_REACHABLE_OPCODES)

    const tagMismatches: string[] = []
    for (const op of [...kb.reachable].sort((a, b) => a - b)) {
      const inG = golden.opcodes.has(op)
      const inT = d2tv.has(op)
      const expectedTag = inG && inT ? 'G+T' : inG ? 'G' : inT ? 'T-only' : 'uncovered'
      const actualTag = kb.rowCoverageTags.get(op) ?? 'MISSING'
      if (actualTag !== expectedTag) {
        tagMismatches.push(`${fmtHex(op)}:kb=${actualTag}:live=${expectedTag}`)
      }
    }
    expect(tagMismatches).toEqual([])

    // Verify KB prose coverage summary matches live measured coverage exactly
    const coverageMatch =
      /Real-DLL Golden S2C coverage \(`G ∩ LIST`\)\*\*:\s*\*\*`(\d+ \/ \d+)`\*\*\s*\(\*\*(\d+\.\d+%)\*\*\)\s*across `(\d+)` committed/.exec(
        kb.raw,
      )
    expect(coverageMatch?.[1]).toBe('90 / 122')
    expect(coverageMatch?.[2]).toBe('73.77%')
    expect(coverageMatch?.[3]).toBe('53')

    const combinedMatch =
      /Combined `G ∪ T` evidence \(`\(G ∪ T\) ∩ LIST`\)\*\*:\s*\*\*`(\d+ \/ \d+)`\*\*\s*\(\*\*(\d+\.\d+%)\*\*\)/.exec(
        kb.raw,
      )
    expect(combinedMatch?.[1]).toBe('98 / 122')
    expect(combinedMatch?.[2]).toBe('80.33%')

    const uncoveredHeadingMatch =
      /^## Uncovered Reachable Opcodes \(`LIST - G`, (\d+) Opcodes\)$/m.exec(kb.raw)
    expect(uncoveredHeadingMatch?.[1]).toBe('32')
  })

  it('verifies new k6-s2c real-DLL oracle traces and co-located coverage sidecars have valid headers, exact frame.in inputs, and zero C2S errors', () => {
    const k6S2cDir = join(ORACLE_DIR, 'k6-s2c')
    const seenNewOps = new Set<number>()

    for (const { stem, frames, inputs } of NEW_K6_S2C_SCENARIOS) {
      const scenario = JSON.parse(readFileSync(join(SCENARIO_DIR, `${stem}.json`), 'utf-8')) as {
        frames?: number
        inputs?: readonly { frame: number; c2s: string }[]
      }
      const expectedInPairs = (scenario.inputs ?? []).map(
        (item) => `${item.frame}:${item.c2s.toLowerCase()}`,
      )
      expect(scenario.frames).toBe(frames)
      expect(expectedInPairs).toHaveLength(inputs)

      const traceLines = gunzipSync(readFileSync(join(k6S2cDir, `${stem}.oracle.ndjson.gz`)))
        .toString('utf-8')
        .trim()
        .split('\n')
      const header = JSON.parse(traceLines[0]!) as { source?: string; s2c?: boolean }
      expect(header.source).toBe('oracle')
      expect(header.s2c).toBe(true)
      expect(traceLines.length - 1).toBe(frames)

      const recordedInPairs: string[] = []
      const badInEntries: unknown[] = []
      for (let i = 1; i < traceLines.length; i++) {
        const frame = JSON.parse(traceLines[i]!) as {
          frame?: number
          s2c?: string[]
          in?: unknown
        }
        for (const hex of frame.s2c ?? []) {
          seenNewOps.add(Number.parseInt(hex.slice(0, 2), 16))
        }
        if (frame.in !== undefined) {
          if (!Array.isArray(frame.in)) {
            badInEntries.push({ frame: frame.frame ?? i, entry: frame.in })
          } else {
            for (const entry of frame.in) {
              if (Array.isArray(entry) && entry.length === 2) {
                const rc: unknown = entry[0]
                const hex: unknown = entry[1]
                if (
                  typeof rc === 'number' &&
                  typeof hex === 'string' &&
                  hex.length >= 2 &&
                  hex.length % 2 === 0 &&
                  /^[0-9a-fA-F]+$/.test(hex)
                ) {
                  recordedInPairs.push(`${frame.frame ?? i}:${hex.toLowerCase()}`)
                  if (rc !== 0) {
                    badInEntries.push({ frame: frame.frame ?? i, entry })
                  }
                } else {
                  badInEntries.push({ frame: frame.frame ?? i, entry })
                }
              } else {
                badInEntries.push({ frame: frame.frame ?? i, entry })
              }
            }
          }
        }
      }
      expect(recordedInPairs).toHaveLength(inputs)
      expect(recordedInPairs).toEqual(expectedInPairs)
      expect(badInEntries).toEqual([])

      const covLines = gunzipSync(readFileSync(join(k6S2cDir, `${stem}.coverage.ndjson.gz`)))
        .toString('utf-8')
        .trim()
        .split('\n')
      const covHdr = JSON.parse(covLines[0]!) as {
        k?: string
        entries?: number
        hit?: number
        otherThreadHits?: number
      }
      expect(covHdr.k).toBe('hdr')
      expect(covHdr.entries).toBe(4810)
      expect(covHdr.otherThreadHits).toBe(0)
      expect(covLines.length - 1).toBe(covHdr.hit)
    }

    // Confirm all 5 net-new S2C opcodes captured by #2034 are present in k6-s2c traces
    for (const op of [0x7d, 0x98, 0x9a, 0xa1, 0xa2]) {
      expect(seenNewOps.has(op)).toBe(true)
    }
  })
})
