/**
 * [K6] Issue #2030 Milestone Scope & Depth Ledger Verification Test (Box 8 / Box 9).
 *
 * Enforces the frozen 5925dcd4 real-DLL vector deepening scope across:
 *   - docs/oracle/k6-depth/depth-2030-ledger.json
 *   - docs/oracle/k6-depth/depth-2030-ledger.md (strict 1:1 cross-file parity)
 *   - tools/oracle/callgraph/manifest-113c.json
 *   - live tests/fixtures/oracle/k6* real-DLL vector suites (dual-wired + mem_delta audit)
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

interface D2Game105Row {
  va: string
  name: string
  size: number
  subsystem: string
  cases_base: number
  cases_now: number
  distinct_ok_base: number
  distinct_ok_now: number
  distinct_out_ok_base: number
  distinct_out_ok_now: number
  asserted_base: number
  asserted_now: number
  flags_base: string[]
  flags_now: string[]
  deepened: boolean
  suites: string[]
}

interface D2Common16Row {
  va: string
  name: string
  size: number
  subsystem: string
  cases_base: number
  cases_now: number
  distinct_ok_base: number
  distinct_ok_now: number
  k1_diff_evidence: string
}

interface NamedDegenerateRow {
  va: string
  name: string
  size: number
  subsystem: string
  role: string
  cases_base: number
  cases_now: number
  distinct_ok_base: number
  distinct_ok_now: number
  distinct_out_ok_base: number
  distinct_out_ok_now: number
  distinct_raw_out_base: number
  distinct_raw_out_now: number
  asserted_base: number
  asserted_now: number
  flags_base: string[]
  flags_now: string[]
  closed: boolean
  suites: string[]
}

interface Depth2030Ledger {
  schema_version: string
  issue: string
  phase: string
  base_commit_sha: string
  manifest_d2game_total: number
  manifest_d2common_total: number
  d2game_105_total: number
  d2common_16_total: number
  issue_2030_named_10_total: number
  deepened_count: number
  ge1000_total: number
  ge1000_deepened_count: number
  flagged_count: number
  issue_2030_closed_count: number
  global_all_fog_assert_count: number
  k6_vector_suite_count: number
  d2game_105: D2Game105Row[]
  d2common_16: D2Common16Row[]
  issue_2030_named_10: NamedDegenerateRow[]
}

interface ManifestFunction {
  module: string
  va: string
  name: string
  size: number
}

interface ManifestJson {
  functions: ManifestFunction[]
}

interface LiveCaseDigest {
  hi: string
  hu: string
  hraw: string
  asserted: boolean
  suite: string
}

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const LEDGER_JSON_PATH = join(REPO_ROOT, 'docs/oracle/k6-depth/depth-2030-ledger.json')
const LEDGER_MD_PATH = join(REPO_ROOT, 'docs/oracle/k6-depth/depth-2030-ledger.md')
const MANIFEST_PATH = join(REPO_ROOT, 'tools/oracle/callgraph/manifest-113c.json')

function canonicalizeVa(raw: string): string {
  const num = Number.parseInt(raw, 16) >>> 0
  return `0x${num.toString(16).toUpperCase().padStart(8, '0')}`
}

function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val)
  }
  if (Array.isArray(val)) {
    const items: string[] = []
    for (const el of val) {
      items.push(canonicalJson(el))
    }
    return `[${items.join(',')}]`
  }
  const obj = val as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const k of keys) {
    if (obj[k] !== undefined) {
      parts.push(`${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    }
  }
  return `{${parts.join(',')}}`
}

function sha1Hex(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

function parseMemBytes(regions: unknown): Map<number, number> {
  const out = new Map<number, number>()
  if (!regions) return out
  if (typeof regions === 'string') {
    const buf = Buffer.from(regions, 'hex')
    for (let i = 0; i < buf.length; i++) {
      out.set(i, buf[i]!)
    }
    return out
  }
  if (Array.isArray(regions)) {
    for (const item of regions) {
      if (!item || typeof item !== 'object') continue
      const rec = item as { addr?: string; hex?: string }
      const hx = rec.hex ?? ''
      if (hx.length === 0) continue
      const baseAddr = Number(rec.addr ?? '0') >>> 0
      const buf = Buffer.from(hx, 'hex')
      for (let i = 0; i < buf.length; i++) {
        out.set((baseAddr + i) >>> 0, buf[i]!)
      }
    }
    return out
  }
  if (typeof regions === 'object') {
    const rec = regions as Record<string, string>
    for (const k of Object.keys(rec)) {
      const hx = rec[k] ?? ''
      if (hx.length === 0) continue
      const baseAddr = Number(k) >>> 0
      const buf = Buffer.from(hx, 'hex')
      for (let i = 0; i < buf.length; i++) {
        out.set((baseAddr + i) >>> 0, buf[i]!)
      }
    }
  }
  return out
}

function computeMemDelta(pre: unknown, post: unknown): Array<[number, number]> {
  if (!post) return []
  const pm = parseMemBytes(pre)
  const qm = parseMemBytes(post)
  if (qm.size === 0) return []
  const addrSet = new Set<number>()
  for (const a of pm.keys()) addrSet.add(a)
  for (const a of qm.keys()) addrSet.add(a)
  const sortedAddrs = Array.from(addrSet).sort((a, b) => a - b)
  const out: Array<[number, number]> = []
  for (const a of sortedAddrs) {
    const pv = pm.get(a) ?? 0
    const qv = qm.get(a) ?? 0
    if (pv !== qv) {
      out.push([a, qv])
    }
  }
  return out
}

function stripJsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(?<!:)\/\/[^\n]*/g, ' ')
}

function stripShComments(src: string): string {
  const out: string[] = []
  for (const ln of src.split('\n')) {
    out.push(ln.replace(/(?:^|\s)#[^\n]*/g, ' '))
  }
  return out.join('\n')
}

function listK6VectorFiles(): string[] {
  const baseDir = join(REPO_ROOT, 'tests/fixtures/oracle')
  const entries = readdirSync(baseDir).sort()
  const out: string[] = []
  for (const entry of entries) {
    if (!entry.startsWith('k6')) continue
    const dirPath = join(baseDir, entry)
    if (!statSync(dirPath).isDirectory()) continue
    for (const fname of readdirSync(dirPath).sort()) {
      if (fname.includes('vectors') && fname.endsWith('.ndjson.gz')) {
        out.push(join(dirPath, fname))
      }
    }
  }
  return out
}

function findUnwiredVectorFiles(vectorFiles: readonly string[]): string[] {
  const testOracleDir = join(REPO_ROOT, 'tests/oracle')
  const testBlobs: string[] = []
  for (const entry of readdirSync(testOracleDir).sort()) {
    if (!entry.startsWith('k6')) continue
    const dirPath = join(testOracleDir, entry)
    if (!statSync(dirPath).isDirectory()) continue
    for (const fname of readdirSync(dirPath).sort()) {
      if (fname.endsWith('.test.ts')) {
        testBlobs.push(stripJsComments(readFileSync(join(dirPath, fname), 'utf8')))
      }
    }
  }
  const testText = testBlobs.join('\n')

  const toolsOracleDir = join(REPO_ROOT, 'tools/oracle')
  const emitBlobs: string[] = []
  for (const entry of readdirSync(toolsOracleDir).sort()) {
    if (!entry.startsWith('k6') && entry !== 'vectors') continue
    const dirPath = join(toolsOracleDir, entry)
    if (!statSync(dirPath).isDirectory()) continue
    for (const fname of readdirSync(dirPath).sort()) {
      if (fname.endsWith('.sh')) {
        if (entry === 'vectors' && (!fname.startsWith('run-') || !fname.endsWith('-emitter.sh'))) {
          continue
        }
        emitBlobs.push(stripShComments(readFileSync(join(dirPath, fname), 'utf8')))
      }
    }
  }
  const emitText = emitBlobs.join('\n')

  const unwired: string[] = []
  for (const vf of vectorFiles) {
    const bn = basename(vf)
    const stem = bn.substring(0, bn.length - '.ndjson.gz'.length)
    const escBn = bn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const escStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pat = new RegExp(`(?<![A-Za-z0-9_.-])(?:${escBn}|${escStem})(?![A-Za-z0-9_.-])`)
    const inTest = pat.test(testText)
    const inEmit = pat.test(emitText)
    if (!inTest || !inEmit) {
      unwired.push(`${relative(REPO_ROOT, vf)} (inTest=${inTest}, inEmit=${inEmit})`)
    }
  }
  return unwired
}

function loadLiveK6Cases(vectorFiles: readonly string[]): Map<string, LiveCaseDigest[]> {
  const byVa = new Map<string, LiveCaseDigest[]>()
  for (const vf of vectorFiles) {
    const suite = basename(resolve(vf, '..'))
    const text = gunzipSync(readFileSync(vf)).toString('utf8')
    for (const ln of text.split('\n')) {
      const trimmed = ln.trim()
      if (trimmed.length === 0) continue
      const o = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof o.va !== 'string') continue
      let iObj: unknown
      let uObj: unknown
      let rawUObj: unknown
      let asserted = false
      if ('caseIdx' in o) {
        iObj = [o.tsArgs ?? null, o.extraCaps ?? null, o.preMem ?? null]
        asserted = Boolean(o.asserted)
        uObj = [
          o.ret ?? null,
          computeMemDelta(o.preMem, o.postMem),
          (o.heapHex as string | undefined) ?? '',
          asserted,
          (o.assertLine as number | undefined) ?? 0,
        ]
        rawUObj = [
          o.ret ?? null,
          o.postMem ?? null,
          (o.heapHex as string | undefined) ?? '',
          asserted,
          (o.assertLine as number | undefined) ?? 0,
        ]
      } else {
        const ins = (o.inputs as Record<string, unknown> | undefined) ?? {}
        const outs = (o.outputs as Record<string, unknown> | undefined) ?? {}
        asserted = Boolean(outs.asserted) || Boolean(o.expectedAssert)
        const extraOuts: Record<string, unknown> = {}
        for (const k of Object.keys(outs)) {
          if (k !== 'workHex') extraOuts[k] = outs[k]
        }
        iObj = ins
        uObj = [extraOuts, computeMemDelta(ins.workHex, outs.workHex), asserted, o.expectedAssert ?? null]
        rawUObj = [outs, asserted, o.expectedAssert ?? null]
      }
      const va = canonicalizeVa(o.va)
      let bucket = byVa.get(va)
      if (bucket === undefined) {
        bucket = []
        byVa.set(va, bucket)
      }
      bucket.push({
        hi: sha1Hex(canonicalJson(iObj)),
        hu: sha1Hex(canonicalJson(uObj)),
        hraw: sha1Hex(canonicalJson(rawUObj)),
        asserted,
        suite,
      })
    }
  }
  return byVa
}

function stripCell(raw: string): string {
  return raw.trim().replace(/^`+/, '').replace(/`+$/, '').trim()
}

function splitSlashNums(cell: string): number[] {
  const parts = cell.split('/')
  const out: number[] = []
  for (const p of parts) {
    out.push(Number.parseInt(p.trim(), 10))
  }
  return out
}

function parseMdTables(mdText: string): {
  summaryRows: string[][]
  namedRows: string[][]
  d2CommonRows: string[][]
  d2GameRows: string[][]
} {
  let section: 'none' | 'summary' | 'named' | 'd2common' | 'd2game' = 'none'
  const summaryRows: string[][] = []
  const namedRows: string[][] = []
  const d2CommonRows: string[][] = []
  const d2GameRows: string[][] = []

  for (const line of mdText.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('## Summary Metrics')) {
      section = 'summary'
      continue
    }
    if (trimmed.startsWith('## Table 1')) {
      section = 'named'
      continue
    }
    if (trimmed.startsWith('## Table 2')) {
      section = 'd2common'
      continue
    }
    if (trimmed.startsWith('## Table 3')) {
      section = 'd2game'
      continue
    }
    if (trimmed.startsWith('## ')) {
      section = 'none'
      continue
    }
    if (!trimmed.startsWith('|') || section === 'none') continue
    const rawCells = trimmed.substring(1, trimmed.endsWith('|') ? trimmed.length - 1 : trimmed.length).split('|')
    const cells: string[] = []
    for (const c of rawCells) {
      cells.push(stripCell(c))
    }
    if (section === 'summary') {
      if (cells.length >= 2 && cells[0] !== 'Metric' && !/^[-:\s]+$/.test(cells[0]!)) {
        summaryRows.push(cells)
      }
      continue
    }
    if (cells.length === 0 || !/^0x6F[CD][0-9A-F]{5}$/.test(cells[0]!)) continue
    if (section === 'named') namedRows.push(cells)
    else if (section === 'd2common') d2CommonRows.push(cells)
    else if (section === 'd2game') d2GameRows.push(cells)
  }
  return { summaryRows, namedRows, d2CommonRows, d2GameRows }
}

describe('[K6] Issue #2030 milestone scope & real-DLL vector deepening ledger', () => {
  const ledger = JSON.parse(readFileSync(LEDGER_JSON_PATH, 'utf8')) as Depth2030Ledger
  const mdText = readFileSync(LEDGER_MD_PATH, 'utf8')
  const mdTables = parseMdTables(mdText)
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as ManifestJson
  const k6VectorFiles = listK6VectorFiles()
  const unwiredFiles = findUnwiredVectorFiles(k6VectorFiles)
  const liveByVa = loadLiveK6Cases(k6VectorFiles)

  const manifestD2Game = new Map<string, ManifestFunction>()
  const manifestD2Common = new Map<string, ManifestFunction>()
  for (const fn of manifest.functions) {
    const va = canonicalizeVa(fn.va)
    if (fn.module === 'D2Game') manifestD2Game.set(va, fn)
    else if (fn.module === 'D2Common') manifestD2Common.set(va, fn)
  }

  it('locks exact milestone scope denominators across JSON ledger, Markdown ledger, and manifest', () => {
    expect(manifestD2Game.size).toBe(3331)
    expect(manifestD2Common.size).toBe(1479)

    // Top-level JSON key order invariant: only scalar metadata keys precede d2game_105
    const rawObj = ledger as unknown as Record<string, unknown>
    let firstNonScalarKey = ''
    for (const k of Object.keys(rawObj)) {
      const v = rawObj[k]
      if (v !== null && typeof v === 'object') {
        firstNonScalarKey = k
        break
      }
    }
    expect(firstNonScalarKey).toBe('d2game_105')

    expect(ledger.d2game_105).toHaveLength(105)
    expect(mdTables.d2GameRows).toHaveLength(105)
    const uniqueD2GameVas = new Set<string>()
    for (const row of ledger.d2game_105) {
      uniqueD2GameVas.add(row.va)
      const mf = manifestD2Game.get(row.va)
      expect(mf, `missing D2Game manifest entry for ${row.va}`).toBeDefined()
      expect(mf!.size, `${row.va} size ${mf!.size} < 500`).toBeGreaterThanOrEqual(500)
      expect(row.size - mf!.size, `size mismatch for ${row.va}`).toBe(0)
    }
    expect(uniqueD2GameVas.size).toBe(105)

    expect(ledger.d2common_16).toHaveLength(16)
    expect(mdTables.d2CommonRows).toHaveLength(16)
    const uniqueD2CommonVas = new Set<string>()
    for (const row of ledger.d2common_16) {
      uniqueD2CommonVas.add(row.va)
      const mf = manifestD2Common.get(row.va)
      expect(mf, `missing D2Common manifest entry for ${row.va}`).toBeDefined()
      expect(mf!.size, `${row.va} size ${mf!.size} < 500`).toBeGreaterThanOrEqual(500)
      expect(row.size - mf!.size, `size mismatch for ${row.va}`).toBe(0)
      expect(row.k1_diff_evidence.length).toBeGreaterThan(10)
    }
    expect(uniqueD2CommonVas.size).toBe(16)

    expect(ledger.issue_2030_named_10).toHaveLength(10)
    expect(mdTables.namedRows).toHaveLength(10)
    const uniqueNamedVas = new Set<string>()
    for (const row of ledger.issue_2030_named_10) {
      uniqueNamedVas.add(row.va)
      expect(manifestD2Game.has(row.va), `missing D2Game manifest entry for ${row.va}`).toBe(true)
    }
    expect(uniqueNamedVas.size).toBe(10)
  })

  it('enforces strict 1:1 parity between depth-2030-ledger.json and depth-2030-ledger.md across Summary Metrics and all 3 tables', () => {
    expect(mdTables.summaryRows).toHaveLength(8)
    const summaryValues: string[] = []
    for (const sr of mdTables.summaryRows) {
      summaryValues.push(sr[1]!)
    }
    expect(summaryValues).toEqual([
      '105 / 105',
      '105 / 105',
      '22 / 22',
      '0 / 105 flagged',
      '10 / 10',
      '0',
      '16 / 16',
      '38',
    ])

    for (let i = 0; i < 105; i++) {
      const jr = ledger.d2game_105[i]!
      const mr = mdTables.d2GameRows[i]!
      const bef = splitSlashNums(mr[4]!)
      const aft = splitSlashNums(mr[5]!)
      expect(mr[0], `Table 3 row ${i} VA mismatch`).toBe(jr.va)
      expect(mr[1], `Table 3 row ${i} name mismatch`).toBe(jr.name)
      expect(Number.parseInt(mr[2]!, 10) - jr.size, `Table 3 row ${i} size mismatch`).toBe(0)
      expect(mr[3], `Table 3 row ${i} subsystem mismatch`).toBe(jr.subsystem)
      expect(bef).toEqual([jr.cases_base, jr.distinct_ok_base, jr.distinct_out_ok_base, jr.asserted_base])
      expect(aft).toEqual([jr.cases_now, jr.distinct_ok_now, jr.distinct_out_ok_now, jr.asserted_now])
      expect(mr[6]).toBe(jr.flags_now.join(',') || 'none')
      expect(mr[7]).toBe(jr.deepened ? 'yes' : 'no')
      expect(mr[8]).toBe(jr.suites.join(',') || 'none')
    }

    for (let i = 0; i < 16; i++) {
      const jr = ledger.d2common_16[i]!
      const mr = mdTables.d2CommonRows[i]!
      const counts = splitSlashNums(mr[4]!)
      expect(mr[0], `Table 2 row ${i} VA mismatch`).toBe(jr.va)
      expect(mr[1], `Table 2 row ${i} name mismatch`).toBe(jr.name)
      expect(Number.parseInt(mr[2]!, 10) - jr.size, `Table 2 row ${i} size mismatch`).toBe(0)
      expect(mr[3], `Table 2 row ${i} subsystem mismatch`).toBe(jr.subsystem)
      expect(counts).toEqual([jr.cases_base, jr.cases_now])
      expect(mr[5], `Table 2 row ${i} evidence mismatch`).toBe(jr.k1_diff_evidence)
    }

    for (let i = 0; i < 10; i++) {
      const jr = ledger.issue_2030_named_10[i]!
      const mr = mdTables.namedRows[i]!
      const bef = splitSlashNums(mr[4]!)
      const aft = splitSlashNums(mr[5]!)
      expect(mr[0], `Table 1 row ${i} VA mismatch`).toBe(jr.va)
      expect(mr[1], `Table 1 row ${i} name mismatch`).toBe(jr.name)
      expect(Number.parseInt(mr[2]!, 10) - jr.size, `Table 1 row ${i} size mismatch`).toBe(0)
      expect(mr[3], `Table 1 row ${i} role mismatch`).toBe(jr.role)
      expect(bef).toEqual([
        jr.cases_base,
        jr.distinct_ok_base,
        jr.distinct_out_ok_base,
        jr.distinct_raw_out_base,
        jr.asserted_base,
      ])
      expect(aft).toEqual([
        jr.cases_now,
        jr.distinct_ok_now,
        jr.distinct_out_ok_now,
        jr.distinct_raw_out_now,
        jr.asserted_now,
      ])
      expect(mr[6]).toBe(jr.closed ? 'yes' : 'no')
      expect(mr[7]).toBe(jr.suites.join(',') || 'none')
    }
  })

  it('recomputes live mem_delta vector depth, dual-wiring, and zero degenerates across all 38 K6 suites', () => {
    expect(k6VectorFiles).toHaveLength(38)
    expect(unwiredFiles).toEqual([])
    const vectorBasenames: string[] = []
    for (const vf of k6VectorFiles) {
      vectorBasenames.push(basename(vf))
    }
    expect(vectorBasenames).toContain('k6-depth3-d2game-vectors.ndjson.gz')
    expect(vectorBasenames).toContain('k6-depth4-d2game-vectors.ndjson.gz')

    let deepenedCount = 0
    let ge1000TotalCount = 0
    let ge1000DeepenedCount = 0
    let flaggedCount = 0

    for (const row of ledger.d2game_105) {
      const live = liveByVa.get(row.va) ?? []
      const okInputs = new Set<string>()
      const okOutputs = new Set<string>()
      const allInputs = new Set<string>()
      const suites = new Set<string>()
      let okTotal = 0
      let assTotal = 0
      for (const c of live) {
        allInputs.add(c.hi)
        suites.add(c.suite)
        if (c.asserted) {
          assTotal++
        } else {
          okTotal++
          okInputs.add(c.hi)
          okOutputs.add(c.hu)
        }
      }
      const flags: string[] = []
      if (live.length > 0 && allInputs.size < live.length) {
        flags.push(`dup-inputs(${live.length - allInputs.size})`)
      }
      if (live.length === 0) flags.push('zero-cases')
      if (live.length > 0 && okTotal === 0) flags.push('all-fog-assert')
      if (assTotal > row.asserted_base) flags.push(`new-fog-assert(${assTotal - row.asserted_base})`)
      if (okTotal > 1 && okOutputs.size === 1) flags.push('all-outputs-identical')
      if (row.distinct_ok_base === 0 && okInputs.size < 2) {
        flags.push(`too-few-non-assert-cases(${okInputs.size}<2)`)
      }

      const isDeepened =
        okInputs.size > row.distinct_ok_base && okInputs.size >= 2 && flags.length === 0
      expect(live.length, `${row.va} live cases_now mismatch`).toBe(row.cases_now)
      expect(okInputs.size, `${row.va} live distinct_ok_now mismatch`).toBe(row.distinct_ok_now)
      expect(okOutputs.size, `${row.va} live distinct_out_ok_now mismatch`).toBe(
        row.distinct_out_ok_now,
      )
      expect(assTotal, `${row.va} live asserted_now mismatch`).toBe(row.asserted_now)
      expect(flags, `${row.va} live flags_now mismatch`).toEqual(row.flags_now)
      expect(isDeepened, `${row.va} live deepened mismatch`).toBe(row.deepened)
      expect(Array.from(suites).sort(), `${row.va} live suites mismatch`).toEqual(row.suites)

      if (flags.length > 0) flaggedCount++
      if (row.size >= 1000) ge1000TotalCount++
      if (isDeepened) {
        deepenedCount++
        if (row.size >= 1000) ge1000DeepenedCount++
      }
    }

    let issue2030ClosedCount = 0
    for (const row of ledger.issue_2030_named_10) {
      const live = liveByVa.get(row.va) ?? []
      const okInputs = new Set<string>()
      const okOutputs = new Set<string>()
      const okRawOutputs = new Set<string>()
      const allInputs = new Set<string>()
      const suites = new Set<string>()
      let okTotal = 0
      let assTotal = 0
      for (const c of live) {
        allInputs.add(c.hi)
        suites.add(c.suite)
        if (c.asserted) {
          assTotal++
        } else {
          okTotal++
          okInputs.add(c.hi)
          okOutputs.add(c.hu)
          okRawOutputs.add(c.hraw)
        }
      }
      const flags: string[] = []
      if (live.length > 0 && allInputs.size < live.length) {
        flags.push(`dup-inputs(${live.length - allInputs.size})`)
      }
      if (live.length === 0) flags.push('zero-cases')
      if (live.length > 0 && okTotal === 0) flags.push('all-fog-assert')
      if (assTotal > row.asserted_base) flags.push(`new-fog-assert(${assTotal - row.asserted_base})`)
      if (okTotal > 1 && okOutputs.size === 1) flags.push('all-outputs-identical')

      const isClosed =
        okInputs.size > row.distinct_ok_base &&
        okInputs.size >= 2 &&
        okOutputs.size >= 2 &&
        okRawOutputs.size >= 2 &&
        flags.length === 0
      expect(live.length, `${row.va} named cases_now mismatch`).toBe(row.cases_now)
      expect(okInputs.size, `${row.va} named distinct_ok_now mismatch`).toBe(row.distinct_ok_now)
      expect(okOutputs.size, `${row.va} named distinct_out_ok_now mismatch`).toBe(
        row.distinct_out_ok_now,
      )
      expect(okRawOutputs.size, `${row.va} named distinct_raw_out_now mismatch`).toBe(
        row.distinct_raw_out_now,
      )
      expect(assTotal, `${row.va} named asserted_now mismatch`).toBe(row.asserted_now)
      expect(flags, `${row.va} named flags_now mismatch`).toEqual(row.flags_now)
      expect(isClosed, `${row.va} named closed mismatch`).toBe(row.closed)
      expect(Array.from(suites).sort(), `${row.va} named suites mismatch`).toEqual(row.suites)
      if (isClosed) issue2030ClosedCount++
    }

    let globalAllFogAssertCount = 0
    for (const [va, live] of liveByVa.entries()) {
      if (!manifestD2Game.has(va) || live.length === 0) continue
      let anyOk = false
      for (const c of live) {
        if (!c.asserted) {
          anyOk = true
          break
        }
      }
      if (!anyOk) globalAllFogAssertCount++
    }

    expect(deepenedCount).toBe(105)
    expect(ge1000TotalCount).toBe(22)
    expect(ge1000DeepenedCount).toBe(22)
    expect(flaggedCount).toBe(0)
    expect(issue2030ClosedCount).toBe(10)
    expect(globalAllFogAssertCount).toBe(0)

    expect(ledger.phase).toBe('4B')
    expect(ledger.manifest_d2game_total).toBe(3331)
    expect(ledger.manifest_d2common_total).toBe(1479)
    expect(ledger.d2game_105_total).toBe(105)
    expect(ledger.d2common_16_total).toBe(16)
    expect(ledger.issue_2030_named_10_total).toBe(10)
    expect(ledger.deepened_count).toBe(105)
    expect(ledger.ge1000_total).toBe(22)
    expect(ledger.ge1000_deepened_count).toBe(22)
    expect(ledger.flagged_count).toBe(0)
    expect(ledger.issue_2030_closed_count).toBe(10)
    expect(ledger.global_all_fog_assert_count).toBe(0)
    expect(ledger.k6_vector_suite_count).toBe(38)
  })
})
