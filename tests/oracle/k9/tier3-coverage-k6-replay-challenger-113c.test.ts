/**
 * [K9-14 / #2108] Gate 2 Challenger adversarial regression suite for:
 * 1. Independent raw recount & structural integrity of all committed Tier 3 INT3
 *    `.coverage.ndjson.gz` fixtures (`k1`, `k3`, `k4`, `k6*`, `k9-coverage`), 1-to-1 bijection
 *    with verified zero-divergence bot + manual play-recording manifests, exact union agreement
 *    with `audit-dll-coverage.py`, `scenario-unreached.json` partition disjointness/completeness,
 *    `k6-s2c`/`k6-s4` `"oracleSnapshot": [2]` + deterministic `snap-f002.ndjson.gz`, and the
 *    34-scenario `preboot-f1-f2-exemptions.json` freeze & hygiene invariants.
 * 2. Exact Tier 3 floor boundary (`4,088/4,810 = 84.99%` FAIL vs `4,089/4,810 = 85.01%` PASS)
 *    across both `audit-dll-coverage.py --check-floor` and `report-parity-metrics.ts`
 *    (`runDllFunctionCoverageAudit` + `assertDllCoverageFloor`), plus `K7_BASELINE_FLOORS`.
 * 3. Adversarial tamper & fail-closed matrix for `collectPlayCoverage`,
 *    `checkPlayCoverageDirectory`, `requiresOutOfFrameOracle`, `buildPlayCoverageScenarioJson`,
 *    and `runBotParityBatch --cover` (stale coverage deletion on divergence/blocked/otherThreadHits,
 *    deterministic gzip emission, and frozen-trace backfill with `collectCover: true`).
 * 4. Kernel 1.13c parity boundary tests covering all `#2108` engine fixes (`0x6FC9ADF0`,
 *    `0x6FCC19A0`, `0x6FC32D60`, `0x6FD7C7C0`, `0x6FD6FF40 -> 0x6FD73EF0`,
 *    `0x6FD82220 -> 0x6FD80530`, `0x6FDBB4A0 -> 0x6FD882F0`, `0x6FC60E10`) plus compiled
 *    `Patch_D2.mpq` `skills.bin` & `setitems.bin` ground-truth checks when local D2 data exists.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { MpqArchive } from '../../../src/common/mpq/archive.ts'
import { memorySource } from '../../../src/common/mpq/source.ts'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
} from '../../../src/server/common/inline-helpers.ts'
import {
  D2COMMON_GRID0_INFO_VA_113C,
  INVENTORY_GetEquippedShield113c,
  INVENTORY_SIGNATURE_113C,
} from '../../../src/server/common/inventory.ts'
import {
  ITEMMODS_UpdateSetItemBonusStates113c,
  MISSILE_ApplyDamageDataToStatList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetStatValue113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { UNITS_GetAnimStartFrame113c } from '../../../src/server/common/unit.ts'
import { SKILLS_ExecuteSkillDoFunc113c } from '../../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { UNIT_FlushEventNotifyQueueToClient113c } from '../../../src/server/game/boot-init-gap-a-113c.ts'
import { ITEMS_DropMonsterTreasure_6FC32D60_113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import { D2GAME_SRVDOFUNC_TABLE_VA_113C } from '../../../src/server/game/k2-w2b4-113c.ts'
import { MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c } from '../../../src/server/game/k2-w3b4-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import { ensureKernelRuntimeHooksRegistered113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2GameStrc_SIZE,
  D2MissileDataStrc,
  D2SetItemsTxt_SIZE,
  D2StatListStrc,
  D2TreasureClassExStrc,
  D2TreasureClassExStrc_SIZE,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  G_TREASURECLASSEX_COUNT_VA_113C,
  G_TREASURECLASSEX_VA_113C,
} from '../../../src/server/tables/monster-tbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import type { PlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import {
  DEFAULT_K9_COVERAGE_DIR,
  MANIFEST_COMBINED_FUNCTION_COUNT,
  PLAY_COVERAGE_FIRST_FRAME,
  assertMultiClientBundleComplete,
  buildPlayCoverageScenarioJson,
  checkDeterministicGzipHeader,
  checkPlayCoverageDirectory,
  collectPlayCoverage,
  gzipDeterministic113c,
  isVerifiedZeroDivergenceEntry,
  requiresOutOfFrameOracle,
} from '../../../tools/oracle/k6/collect-play-coverage.ts'
import {
  K6_PREBOOT_EXEMPTIONS_FREEZE_113C,
  K6_PREBOOT_EXEMPTIONS_PATH_113C,
  loadK6PrebootExemptions113c,
  verifyK6PrebootExemptionsFreeze113c,
} from '../../../tools/oracle/k6/k6-runtime-exec-exemptions.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  type PlayRecordingManifest,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  DLL_COVERAGE_FLOOR_EXECUTED,
  DLL_COVERAGE_FLOOR_PCT,
  DLL_COVERAGE_FLOOR_TOTAL,
  K7_BASELINE_FLOORS,
  assertDllCoverageFloor,
  runDllFunctionCoverageAudit,
} from '../../../tools/oracle/report-parity-metrics.ts'
import { runBotParityBatch } from '../../../tools/oracle/run-bot-parity-batch.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const ORACLE_FIXTURES_DIR = join(REPO_ROOT, 'tests/fixtures/oracle')
const AUDIT_SCRIPT_PATH = join(REPO_ROOT, 'tools/oracle/k6/audit-dll-coverage.py')
const MANIFEST_113C_PATH = join(REPO_ROOT, 'tools/oracle/callgraph/manifest-113c.json')
const SCENARIO_UNREACHED_PATH = join(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json')
const ACT1_CATALOG_PATH = join(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json')

const D2GAME_PARTY_TOGGLE_LOOT_VA = '0x6FD10F40'
const D2GAME_UBER_TORCH_DROP_VA = '0x6FD0AA30'

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function withTempDirAsync<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function collectCoverageFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectCoverageFilesRecursive(abs))
    } else if (entry.isFile() && entry.name.endsWith('.coverage.ndjson.gz')) {
      out.push(abs)
    }
  }
  return out.sort()
}

function loadCanonicalManifest(): {
  readonly d2Common: Set<string>
  readonly d2Game: Set<string>
  readonly ordered: Array<{ readonly module: 'D2Common' | 'D2Game'; readonly va: string }>
} {
  const raw = JSON.parse(readFileSync(MANIFEST_113C_PATH, 'utf8')) as {
    functions: Array<{ module: 'D2Common' | 'D2Game'; va: string }>
  }
  const d2Common = new Set<string>()
  const d2Game = new Set<string>()
  const ordered: Array<{ module: 'D2Common' | 'D2Game'; va: string }> = []
  for (const fn of raw.functions) {
    const norm = '0x' + parseInt(fn.va, 16).toString(16).toUpperCase().padStart(8, '0')
    if (fn.module === 'D2Common') d2Common.add(norm)
    else if (fn.module === 'D2Game') d2Game.add(norm)
    ordered.push({ module: fn.module, va: norm })
  }
  return { d2Common, d2Game, ordered }
}

function makeMinimalBundle(name: string, frames = 120): PlayRecordingBundle113c {
  return {
    format: 'd2play-v1',
    name,
    d2sBase64: Buffer.alloc(16, 0x55).toString('base64'),
    d2cap: '{"k":"hdr"}\n',
    scenario: {
      name,
      description: 'synthetic challenger unit test',
      seed: 12345,
      save: `${name}.d2s`,
      difficulty: 0,
      playersX: 1,
      areaId: 1,
      charClass: 1,
      charName: 'ChalHero',
      frames,
      inputs: [],
      handshakeInputs: [],
    },
  }
}

function makeValidCoverRaw(toFrame: number, overrides: Record<string, unknown> = {}): Buffer {
  const hdr = {
    k: 'hdr',
    from: PLAY_COVERAGE_FIRST_FRAME,
    to: toFrame,
    entries: MANIFEST_COMBINED_FUNCTION_COUNT,
    hit: 2,
    otherThreadHits: 0,
    ...overrides,
  }
  return Buffer.from(
    [
      JSON.stringify(hdr),
      JSON.stringify({ m: 'D2Common', va: '0x6FD51000', f: 3 }),
      JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: Math.min(4, toFrame) }),
      '',
    ].join('\n'),
    'utf8',
  )
}

function makeManifestEntry(
  name: string,
  overrides: Partial<PlayRecordingManifestEntry> = {},
): PlayRecordingManifestEntry {
  return {
    name,
    frames: 120,
    inputs: 4,
    dllFramesCompared: 118,
    dllMatchingFrames: 118,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    outcome: 'zero-divergence',
    cellId: name,
    group: 'G1',
    frozenAt: 'deadbeef@2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function stepLcg64(lo: number, hi: number, steps: number): { readonly lo: number; readonly hi: number } {
  let curLo = lo >>> 0
  let curHi = hi >>> 0
  for (let i = 0; i < steps; i++) {
    const prod = BigInt(curLo) * 0x6ac690c5n + BigInt(curHi)
    curLo = Number(prod & 0xffffffffn) >>> 0
    curHi = Number((prod >> 32n) & 0xffffffffn) >>> 0
  }
  return { lo: curLo, hi: curHi }
}

function findLocalPatchD2Mpq(): string | null {
  const candidates: string[] = []
  const envDir = process.env['D2_DATA_DIR']
  if (envDir) candidates.push(join(envDir, 'Patch_D2.mpq'))
  candidates.push(join(REPO_ROOT, 'samples/d2/Patch_D2.mpq'))
  candidates.push(join(homedir(), 'd2-data/Patch_D2.mpq'))
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function createKernelTestEnv() {
  const m = new SparseMemory113c()
  m.fill(0, 0x100, 0)
  m.fill(0x6fdd6000, 0x20000, 0)

  const pDataTables = m.alloc(0x1000)
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C))

  // ItemStatCost.txt (400 * 0x144)
  const pItemStatCost = m.alloc(400 * 0x144)
  m.setU32(pDataTables + 0xbcc, pItemStatCost)
  m.setU32(pDataTables + 0xbd4, 400)
  m.setU8(pItemStatCost + 8 * 0x144 + 0x04, 0x10)
  m.setU16(pItemStatCost + 8 * 0x144 + 0x32, 9)

  // States.txt (200 * 0x3C) + mask arrays (+0xC8..+0x168)
  const pStates = m.alloc(200 * 0x3c)
  for (let i = 0; i < 200; i++) m.setU16(pStates + i * 0x3c, i)
  m.setU32(pDataTables + 0xbc, pStates)
  m.setU32(pDataTables + 0xc4, 200)
  const pStateMasks = m.alloc(0x400)
  for (let off = 0xc8; off <= 0x168; off += 4) {
    m.setU32(pDataTables + off, pStateMasks + (off - 0xc8) * 8)
  }

  // Skills.txt (80 * 0x23C) + RPN buffer (+0x40, +0x44)
  const pSkills = m.alloc(80 * 0x23c)
  for (let i = 0; i < 80; i++) {
    m.setU16(pSkills + i * 0x23c, i)
    m.setU16(pSkills + i * 0x23c + 0x46, 0xffff)
    m.setU32(pSkills + i * 0x23c + 0x170, 0xffffffff)
  }
  m.setU32(pDataTables + 0xb98, pSkills)
  m.setU32(pDataTables + 0xba0, 80)

  const pSkillsCode = m.alloc(0x200)
  m.setU32(pDataTables + 0x40, pSkillsCode)
  m.setU32(pDataTables + 0x44, 0x200)
  m.setU8(pSkillsCode, 0)
  let nextRpn = 8
  const emitRpnConst = (val: number): number => {
    const off = nextRpn
    m.setU8(pSkillsCode + off, 9)
    m.setU32(pSkillsCode + off + 1, val >>> 0)
    m.setU8(pSkillsCode + off + 5, 0)
    nextRpn += 8
    return off
  }

  // Missiles.txt (80 * 0x1A4)
  const pMissiles = m.alloc(80 * 0x1a4)
  m.setU32(pDataTables + 0xb64, pMissiles)
  m.setU32(pDataTables + 0xb6c, 80)

  // MonStats.txt (16 * 0x1A8)
  const pMonStats = m.alloc(16 * 0x1a8)
  m.setU32(pDataTables + 0xa78, pMonStats)
  m.setU32(pDataTables + 0xa80, 16)

  // Items.txt sentinel for isSgptDataTablesLoaded113c
  const pItems = m.alloc(8 * 0x1a8)
  m.setU32(0x6fdefb94, 8)
  m.setU32(0x6fdefb98, pItems)

  // SetItems.txt (4 * D2SetItemsTxt_SIZE)
  const pSetItems = m.alloc(4 * D2SetItemsTxt_SIZE)
  m.setU32(pDataTables + 0xc18, pSetItems)
  m.setU32(pDataTables + 0xc1c, 4)

  // Grid0 info (equipment grid: 12x1)
  m.setU8(D2COMMON_GRID0_INFO_VA_113C, 12)
  m.setU8(D2COMMON_GRID0_INFO_VA_113C + 1, 1)

  return { m, pDataTables, pSkills, pMissiles, pMonStats, pSetItems, emitRpnConst }
}

describe('[K9-14 / #2108 Challenger] Probe 1: Independent raw recount & fixture integrity', () => {
  it('independently parses every .coverage.ndjson.gz (k1..k4 + k6* + k9-coverage) and matches audit-dll-coverage.py and scenario-unreached.json exactly', () => {
    const canon = loadCanonicalManifest()
    expect(canon.d2Common.size).toBe(1479)
    expect(canon.d2Game.size).toBe(3331)
    expect(canon.d2Common.size + canon.d2Game.size).toBe(MANIFEST_COMBINED_FUNCTION_COUNT)

    // Load bot + manual manifests directly from disk
    const botManifest = JSON.parse(
      readFileSync(join(BOT_PLAY_RECORDINGS_DIR, 'manifest.json'), 'utf8'),
    ) as PlayRecordingManifest
    const manualManifest = JSON.parse(
      readFileSync(join(MANUAL_PLAY_RECORDINGS_DIR, 'manifest.json'), 'utf8'),
    ) as PlayRecordingManifest

    const zdByName = new Map<string, { readonly frames: number; readonly mode: 'bot' | 'manual' }>()
    for (const e of botManifest.recordings) {
      if (isVerifiedZeroDivergenceEntry(e, 'bot')) {
        zdByName.set(e.name, { frames: e.frames, mode: 'bot' })
      }
    }
    for (const e of manualManifest.recordings) {
      if (isVerifiedZeroDivergenceEntry(e, 'manual')) {
        expect(zdByName.has(e.name)).toBe(false)
        zdByName.set(e.name, { frames: e.frames, mode: 'manual' })
      }
    }
    expect(zdByName.size).toBeGreaterThanOrEqual(230)

    // Verify k9-coverage/ contains ONLY *.coverage.ndjson.gz in exact 1-to-1 bijection with ZD manifests
    const rawK9Entries = readdirSync(DEFAULT_K9_COVERAGE_DIR).sort()
    const nonCovFiles = rawK9Entries.filter((f) => !f.endsWith('.coverage.ndjson.gz'))
    expect(nonCovFiles).toEqual([])

    const k9Names = new Set(rawK9Entries.map((f) => f.slice(0, -'.coverage.ndjson.gz'.length)))
    const missing = [...zdByName.keys()].filter((n) => !k9Names.has(n))
    const orphans = [...k9Names].filter((n) => !zdByName.has(n))
    expect(missing).toEqual([])
    expect(orphans).toEqual([])

    // Parse all k1/k3/k4, k6*, and k9-coverage files from scratch
    const parseSet = (files: readonly string[], strictK9: boolean) => {
      const setC = new Set<string>()
      const setG = new Set<string>()
      const hitSetDigests = new Map<string, string>()
      const anomalies: string[] = []

      for (const abs of files) {
        const fname = abs.split('/').at(-1)!
        const gz = readFileSync(abs)
        if (strictK9) {
          // Raw deterministic RFC-1952 gzip header check: ID1=1F ID2=8B CM=08 FLG=00 MTIME=0 OS=03
          if (
            gz.length < 18 ||
            gz[0] !== 0x1f ||
            gz[1] !== 0x8b ||
            gz[2] !== 0x08 ||
            gz[3] !== 0x00 ||
            gz.readUInt32LE(4) !== 0 ||
            gz[9] !== 0x03
          ) {
            anomalies.push(`${fname}: non-deterministic gzip header`)
          }
        }
        const lines = gunzipSync(gz).toString('utf8').split('\n').filter((l) => l.length > 0)
        if (lines.length < 2) {
          anomalies.push(`${fname}: fewer than 2 NDJSON lines`)
          continue
        }
        const hdr = JSON.parse(lines[0]!) as {
          k?: string
          from?: number
          to?: number
          entries?: number
          hit?: number
          otherThreadHits?: number
        }
        if (hdr.k !== 'hdr') anomalies.push(`${fname}: missing hdr record`)
        if (hdr.otherThreadHits !== 0) anomalies.push(`${fname}: otherThreadHits=${String(hdr.otherThreadHits)}`)
        if (hdr.entries !== MANIFEST_COMBINED_FUNCTION_COUNT) {
          anomalies.push(`${fname}: entries=${String(hdr.entries)}`)
        }
        const dataLines = lines.length - 1
        if (hdr.hit !== dataLines || dataLines <= 0) {
          anomalies.push(`${fname}: hit=${String(hdr.hit)} dataLines=${String(dataLines)}`)
        }
        if (strictK9) {
          const recName = fname.slice(0, -'.coverage.ndjson.gz'.length)
          const meta = zdByName.get(recName)!
          if (hdr.from !== PLAY_COVERAGE_FIRST_FRAME) {
            anomalies.push(`${fname}: from=${String(hdr.from)} !== 3`)
          }
          if (hdr.to !== meta.frames) {
            anomalies.push(`${fname}: to=${String(hdr.to)} !== manifest.frames=${String(meta.frames)}`)
          }
        }
        const seenInFile = new Set<string>()
        for (let i = 1; i < lines.length; i++) {
          const row = JSON.parse(lines[i]!) as { m?: string; va?: string; f?: number }
          if (typeof row.va !== 'string' || !/^0x[0-9A-Fa-f]{8}$/.test(row.va)) {
            anomalies.push(`${fname}:${i + 1}: invalid va ${String(row.va)}`)
            continue
          }
          const normVa = '0x' + parseInt(row.va, 16).toString(16).toUpperCase().padStart(8, '0')
          const key = `${String(row.m)}:${normVa}`
          if (seenInFile.has(key)) {
            anomalies.push(`${fname}:${i + 1}: duplicate ${key}`)
          }
          seenInFile.add(key)
          if (strictK9) {
            if (
              typeof row.f !== 'number' ||
              !Number.isInteger(row.f) ||
              row.f < (hdr.from ?? 3) ||
              row.f > (hdr.to ?? 0)
            ) {
              anomalies.push(`${fname}:${i + 1}: out-of-window frame ${String(row.f)}`)
            }
          }
          if (row.m === 'D2Common') {
            if (!canon.d2Common.has(normVa)) anomalies.push(`${fname}: non-manifest ${key}`)
            else setC.add(normVa)
          } else if (row.m === 'D2Game') {
            if (!canon.d2Game.has(normVa)) anomalies.push(`${fname}: non-manifest ${key}`)
            else setG.add(normVa)
          } else {
            anomalies.push(`${fname}: unknown module ${String(row.m)}`)
          }
        }
        if (strictK9) {
          const digest = createHash('sha256').update([...seenInFile].sort().join('\n')).digest('hex')
          const prev = hitSetDigests.get(digest)
          if (prev !== undefined) {
            anomalies.push(`${fname}: duplicate hit-set identical to ${prev}`)
          } else {
            hitSetDigests.set(digest, fname)
          }
        }
      }
      return { setC, setG, anomalies }
    }

    const k14Files = ['k1', 'k3', 'k4'].flatMap((d) =>
      collectCoverageFilesRecursive(join(ORACLE_FIXTURES_DIR, d)),
    )
    const k6Dirs = readdirSync(ORACLE_FIXTURES_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('k6'))
      .map((e) => e.name)
      .sort()
    const k6Files = k6Dirs.flatMap((d) =>
      collectCoverageFilesRecursive(join(ORACLE_FIXTURES_DIR, d)),
    )
    const k9Files = collectCoverageFilesRecursive(DEFAULT_K9_COVERAGE_DIR)

    const r14 = parseSet(k14Files, false)
    const r6 = parseSet(k6Files, false)
    const r9 = parseSet(k9Files, true)
    expect(r14.anomalies).toEqual([])
    expect(r6.anomalies).toEqual([])
    expect(r9.anomalies).toEqual([])

    const k16C = new Set([...r14.setC, ...r6.setC])
    const k16G = new Set([...r14.setG, ...r6.setG])
    const allC = new Set([...k16C, ...r9.setC])
    const allG = new Set([...k16G, ...r9.setG])
    const allTotal = allC.size + allG.size

    // Confirm domain-defining MP & Uber VAs are newly covered by k9-coverage (not in k1..k6)
    expect(k16G.has(D2GAME_PARTY_TOGGLE_LOOT_VA)).toBe(false)
    expect(r9.setG.has(D2GAME_PARTY_TOGGLE_LOOT_VA)).toBe(true)
    expect(k16G.has(D2GAME_UBER_TORCH_DROP_VA)).toBe(false)
    expect(r9.setG.has(D2GAME_UBER_TORCH_DROP_VA)).toBe(true)

    // Cross-check exact equality against audit-dll-coverage.py --json --check-floor
    const auditOut = execFileSync('python3', [AUDIT_SCRIPT_PATH, '--json', '--check-floor'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    const audit = JSON.parse(auditOut) as {
      breakdown: {
        k1ToK4: { files: number; d2Common: number; d2Game: number; total: number }
        k6: { files: number; d2Common: number; d2Game: number; total: number }
        k1ToK6: { files: number; d2Common: number; d2Game: number; total: number }
        k9Coverage: {
          files: number
          d2Common: number
          d2Game: number
          total: number
          netNewVsK1K6: { d2Common: number; d2Game: number; total: number }
        }
        combined: { files: number; d2Common: number; d2Game: number; total: number; pct: number }
      }
      floor: { executed: number; total: number; pct: number; actualExecuted: number; passed: boolean }
    }
    expect(audit.breakdown.k1ToK4).toMatchObject({
      files: k14Files.length,
      d2Common: r14.setC.size,
      d2Game: r14.setG.size,
      total: r14.setC.size + r14.setG.size,
    })
    expect(audit.breakdown.k6).toMatchObject({
      files: k6Files.length,
      d2Common: r6.setC.size,
      d2Game: r6.setG.size,
      total: r6.setC.size + r6.setG.size,
    })
    expect(audit.breakdown.k1ToK6).toMatchObject({
      files: k14Files.length + k6Files.length,
      d2Common: k16C.size,
      d2Game: k16G.size,
      total: k16C.size + k16G.size,
    })
    expect(audit.breakdown.k9Coverage).toMatchObject({
      files: k9Files.length,
      d2Common: r9.setC.size,
      d2Game: r9.setG.size,
      total: r9.setC.size + r9.setG.size,
      netNewVsK1K6: {
        d2Common: allC.size - k16C.size,
        d2Game: allG.size - k16G.size,
        total: allTotal - (k16C.size + k16G.size),
      },
    })
    expect(audit.breakdown.combined).toMatchObject({
      files: k14Files.length + k6Files.length + k9Files.length,
      d2Common: allC.size,
      d2Game: allG.size,
      total: allTotal,
    })
    expect(audit.floor.passed).toBe(true)
    expect(allTotal).toBeGreaterThanOrEqual(DLL_COVERAGE_FLOOR_EXECUTED)
    expect(allTotal).toBeGreaterThanOrEqual(4129)

    // Verify scenario-unreached.json exact disjointness & completeness with executed union
    const unreached = JSON.parse(readFileSync(SCENARIO_UNREACHED_PATH, 'utf8')) as {
      manifestD2CommonTotal: number
      manifestD2GameTotal: number
      d2CommonScenarioExecuted: number
      d2CommonUncoveredRegistered: number
      d2GameScenarioExecuted: number
      d2GameUncoveredRegistered: number
      totalUnreachedRegistered: number
      structuralCount: number
      spReachableCount: number
      entries: Array<{ module: 'D2Common' | 'D2Game'; va: string; category: string; structural: boolean }>
    }
    const unC = new Set<string>()
    const unG = new Set<string>()
    let structural = 0
    let spReachable = 0
    for (const e of unreached.entries) {
      const norm = '0x' + parseInt(e.va, 16).toString(16).toUpperCase().padStart(8, '0')
      expect(e.category.length).toBeGreaterThan(0)
      if (e.structural) structural++
      else spReachable++
      if (e.module === 'D2Common') {
        expect(unC.has(norm)).toBe(false)
        expect(allC.has(norm)).toBe(false)
        expect(canon.d2Common.has(norm)).toBe(true)
        unC.add(norm)
      } else {
        expect(unG.has(norm)).toBe(false)
        expect(allG.has(norm)).toBe(false)
        expect(canon.d2Game.has(norm)).toBe(true)
        unG.add(norm)
      }
    }
    expect(allC.size + unC.size).toBe(canon.d2Common.size)
    expect(allG.size + unG.size).toBe(canon.d2Game.size)
    expect(unreached.d2CommonScenarioExecuted).toBe(allC.size)
    expect(unreached.d2GameScenarioExecuted).toBe(allG.size)
    expect(unreached.d2CommonUncoveredRegistered).toBe(unC.size)
    expect(unreached.d2GameUncoveredRegistered).toBe(unG.size)
    expect(unreached.totalUnreachedRegistered).toBe(unC.size + unG.size)
    expect(unreached.structuralCount).toBe(structural)
    expect(unreached.spReachableCount).toBe(spReachable)
    expect(structural + spReachable).toBe(unreached.entries.length)
  })

  it('verifies all 11 k6-s2c/k6-s4 scenarios declare oracleSnapshot:[2], deterministic snap-f002.ndjson.gz, and strict 34-scenario preboot exemption hygiene', () => {
    const suites = [
      { suite: 'k6-s2c', expected: 3 },
      { suite: 'k6-s4', expected: 8 },
    ] as const
    for (const { suite, expected } of suites) {
      const scDir = join(REPO_ROOT, 'tools/oracle', suite, 'scenarios')
      const files = readdirSync(scDir).filter((f) => f.endsWith('.json')).sort()
      expect(files.length).toBe(expected)
      for (const f of files) {
        const name = f.slice(0, -'.json'.length)
        const sc = JSON.parse(readFileSync(join(scDir, f), 'utf8')) as { oracleSnapshot?: unknown }
        expect(sc.oracleSnapshot, `${suite}/${f} must specify oracleSnapshot: [2]`).toEqual([2])
        const snapPath = join(ORACLE_FIXTURES_DIR, suite, `${name}.snap-f002.ndjson.gz`)
        expect(existsSync(snapPath), `missing ${snapPath}`).toBe(true)
        const gz = readFileSync(snapPath)
        expect(gz[0]).toBe(0x1f)
        expect(gz[1]).toBe(0x8b)
        expect(gz[3]).toBe(0x00) // FLG = 0 (no FNAME/FCOMMENT)
        expect(gz.readUInt32LE(4)).toBe(0) // MTIME = 0
      }
    }

    // Verify preboot-f1-f2-exemptions.json freeze & internal invariants across all 34 scenarios
    const rawExText = readFileSync(K6_PREBOOT_EXEMPTIONS_PATH_113C, 'utf8')
    const rawSha = createHash('sha256').update(rawExText, 'utf8').digest('hex')
    expect(rawSha).toBe(K6_PREBOOT_EXEMPTIONS_FREEZE_113C.rawSha256)
    const freezeReport = verifyK6PrebootExemptionsFreeze113c(rawExText)
    expect(freezeReport.rawSha256).toBe(K6_PREBOOT_EXEMPTIONS_FREEZE_113C.rawSha256)
    expect(freezeReport.scenarioCount).toBe(34)

    const ex = loadK6PrebootExemptions113c()
    const scenarioNames = Object.keys(ex.scenarios)
    expect(scenarioNames.length).toBe(34)

    const referencedMeta = new Set<string>()
    for (const [name, entry] of Object.entries(ex.scenarios)) {
      const covPath = join(ORACLE_FIXTURES_DIR, entry.suite, `${name}.coverage.ndjson.gz`)
      expect(existsSync(covPath)).toBe(true)
      const firstFrameByKey = new Map<string, number>()
      const lines = gunzipSync(readFileSync(covPath))
        .toString('utf8')
        .split('\n')
        .filter((l) => l.length > 0)
      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as { m: string; va: string; f: number }
        firstFrameByKey.set(`${row.m}:${row.va.toUpperCase().replace(/^0X/, '0x')}`, row.f)
      }
      for (const [mod, list] of [
        ['D2Common', entry.d2CommonPrebootOnlyVas],
        ['D2Game', entry.d2GamePrebootOnlyVas],
      ] as const) {
        const sorted = [...list].sort()
        expect(list, `${name} ${mod} must be sorted`).toEqual(sorted)
        expect(new Set(list).size, `${name} ${mod} must have no duplicates`).toBe(list.length)
        for (const rawEntry of list) {
          const key = rawEntry.includes(':') ? rawEntry : `${mod}:${rawEntry}`
          expect(key.startsWith(`${mod}:0x`), `${name} invalid key ${key}`).toBe(true)
          referencedMeta.add(key)
          expect(ex.vaMetadata[key], `missing vaMetadata for ${key}`).toBeDefined()
          const f = firstFrameByKey.get(key)
          expect(f, `${name} exempted ${key} must appear in coverage`).toBeDefined()
          expect(f!).toBeLessThanOrEqual(2)
        }
      }
    }
    // Zero orphan vaMetadata entries
    expect(new Set(Object.keys(ex.vaMetadata))).toEqual(referencedMeta)
  })
})

describe('[K9-14 / #2108 / #2126 Challenger] Probe 2A: Exact Tier 3 floor boundary (4,415 vs 4,416)', () => {
  it('fails closed at 4,415/4,810 (91.79%) and passes at 4,416/4,810 (91.81%) in both audit-dll-coverage.py and report-parity-metrics.ts, preserving K7_BASELINE_FLOORS', () => {
    expect(DLL_COVERAGE_FLOOR_EXECUTED).toBe(4416)
    expect(DLL_COVERAGE_FLOOR_TOTAL).toBe(4810)
    expect(DLL_COVERAGE_FLOOR_PCT).toBe(91.8)
    expect(K7_BASELINE_FLOORS).toEqual({
      act1Levels: 38,
      act1FullQuests: 6,
      act1QuestMilestones: 19,
      act1LevelsTxtMonsters: 56,
      act1PresetBosses: 5,
      classicSkillsSelected: 107,
      classicSkillsCast: 87,
    })

    const canon = loadCanonicalManifest()
    withTempDir('d2w-chal-2108-floor-', (fakeRepo) => {
      mkdirSync(join(fakeRepo, 'tools/oracle/k6'), { recursive: true })
      mkdirSync(join(fakeRepo, 'tools/oracle/callgraph'), { recursive: true })
      mkdirSync(join(fakeRepo, 'docs/oracle/k6-coverage'), { recursive: true })
      mkdirSync(join(fakeRepo, 'tests/fixtures/oracle/k9-coverage'), { recursive: true })
      copyFileSync(AUDIT_SCRIPT_PATH, join(fakeRepo, 'tools/oracle/k6/audit-dll-coverage.py'))
      copyFileSync(MANIFEST_113C_PATH, join(fakeRepo, 'tools/oracle/callgraph/manifest-113c.json'))
      writeFileSync(
        join(fakeRepo, 'docs/oracle/k6-coverage/scenario-unreached.json'),
        JSON.stringify({ entries: [] }),
        'utf8',
      )

      const writeSyntheticCount = (count: number) => {
        const slice = canon.ordered.slice(0, count)
        const lines = [
          JSON.stringify({
            k: 'hdr',
            from: 3,
            to: 10,
            entries: MANIFEST_COMBINED_FUNCTION_COUNT,
            hit: slice.length,
            otherThreadHits: 0,
          }),
          ...slice.map((fn) => JSON.stringify({ m: fn.module, va: fn.va, f: 3 })),
          '',
        ]
        writeFileSync(
          join(fakeRepo, 'tests/fixtures/oracle/k9-coverage/synthetic.coverage.ndjson.gz'),
          gzipDeterministic113c(Buffer.from(lines.join('\n'), 'utf8')),
        )
      }

      // Exact failing boundary: 4,415 / 4,810 = 91.79%
      writeSyntheticCount(4415)
      const pyFail = spawnSync(
        'python3',
        [join(fakeRepo, 'tools/oracle/k6/audit-dll-coverage.py'), '--json', '--check-floor'],
        { cwd: fakeRepo, encoding: 'utf8' },
      )
      expect(pyFail.status).toBe(1)
      const pyFailJson = JSON.parse(pyFail.stdout) as {
        floor: { passed: boolean; actualExecuted: number; actualPct: number }
      }
      expect(pyFailJson.floor).toMatchObject({
        passed: false,
        actualExecuted: 4415,
        actualPct: 91.79,
      })
      const tsFail = runDllFunctionCoverageAudit(fakeRepo)
      expect(tsFail.floorPassed).toBe(false)
      expect(tsFail.combinedExecuted).toBe(4415)
      expect(tsFail.combinedPct).toBe(91.79)
      expect(() => assertDllCoverageFloor(tsFail)).toThrow()

      // Exact passing boundary: 4,416 / 4,810 = 91.81%
      writeSyntheticCount(4416)
      const pyPass = spawnSync(
        'python3',
        [join(fakeRepo, 'tools/oracle/k6/audit-dll-coverage.py'), '--json', '--check-floor'],
        { cwd: fakeRepo, encoding: 'utf8' },
      )
      expect(pyPass.status).toBe(0)
      const pyPassJson = JSON.parse(pyPass.stdout) as {
        floor: { passed: boolean; actualExecuted: number; actualPct: number }
      }
      expect(pyPassJson.floor).toMatchObject({
        passed: true,
        actualExecuted: 4416,
        actualPct: 91.81,
      })
      const tsPass = runDllFunctionCoverageAudit(fakeRepo)
      expect(tsPass.floorPassed).toBe(true)
      expect(tsPass.combinedExecuted).toBe(4416)
      expect(tsPass.combinedPct).toBe(91.81)
      expect(() => assertDllCoverageFloor(tsPass)).not.toThrow()
    })
  })
})

describe('[K9-14 / #2108 Challenger] Probe 2B: Adversarial tamper & fail-closed matrix', () => {
  it('refuses non-zero-divergence entries, rejects invalid oracle output, re-collects tampered --resume cache, and fails checkPlayCoverageDirectory on every tamper vector', async () => {
    await withTempDirAsync('d2w-chal-2108-tamper-', async (root) => {
      const botDir = join(root, 'bot')
      const manualDir = join(root, 'manual')
      const outDir = join(root, 'out')
      mkdirSync(botDir, { recursive: true })
      mkdirSync(manualDir, { recursive: true })
      mkdirSync(outDir, { recursive: true })

      const entries: PlayRecordingManifestEntry[] = [
        makeManifestEntry('rec-zd'),
        makeManifestEntry('rec-div', {
          outcome: 'diverged',
          dllMatchingFrames: 50,
          dllFirstDivergence: 53,
        }),
        makeManifestEntry('rec-blk', {
          outcome: 'blocked',
          dllFramesCompared: 0,
          dllMatchingFrames: 0,
          blockedFunction: '0x6FC21000',
          blockedError: 'synthetic-block',
        }),
        makeManifestEntry('rec-exc', {
          outcome: 'diverged',
          issue: 9999,
          dllMatchingFrames: 40,
          dllFirstDivergence: 43,
          exceptionReason: 'documented synthetic exception',
          exceptionKbProof: 'kb/engine/d2game-k6s2c-k6s4-replay-parity-113c.md',
        }),
        makeManifestEntry('rec-sdiv', {
          outcome: 'diverged',
          dllFirstStateDivergence: 12,
        }),
      ]
      for (const e of entries) {
        writeFileSync(join(botDir, `${e.name}.d2play.json`), JSON.stringify(makeMinimalBundle(e.name, 120)))
      }
      writeFileSync(join(botDir, 'manifest.json'), JSON.stringify({ recordings: entries }))
      writeFileSync(join(manualDir, 'manifest.json'), JSON.stringify({ recordings: [] }))

      // 1. Batch collection skips all 4 non-ZD recordings and invokes oracle ONLY for rec-zd
      const invoked: string[] = []
      const report = await collectPlayCoverage({
        botDir,
        manualDir,
        outDir,
        oracleBuildDir: root,
        runOracleCover: async (req) => {
          invoked.push(req.item.name)
          return makeValidCoverRaw(req.item.entry.frames)
        },
      })
      expect(invoked).toEqual(['rec-zd'])
      expect(report.collected).toBe(1)

      // 2. --only rejects every non-ZD entry and unknown names
      for (const badName of ['rec-div', 'rec-blk', 'rec-exc', 'rec-sdiv', 'does-not-exist']) {
        await expect(
          collectPlayCoverage({
            botDir,
            manualDir,
            outDir,
            only: [badName],
            oracleBuildDir: root,
            runOracleCover: async () => makeValidCoverRaw(120),
          }),
        ).rejects.toThrow()
      }

      // 3. --resume re-collects when cached gzip header has non-zero MTIME
      const zdPath = join(outDir, 'rec-zd.coverage.ndjson.gz')
      const tamperedMtime = Buffer.from(gzipDeterministic113c(makeValidCoverRaw(120)))
      tamperedMtime.writeUInt32LE(42, 4)
      writeFileSync(zdPath, tamperedMtime)
      const resumed: string[] = []
      await collectPlayCoverage({
        botDir,
        manualDir,
        outDir,
        resume: true,
        oracleBuildDir: root,
        runOracleCover: async (req) => {
          resumed.push(req.item.name)
          return makeValidCoverRaw(120)
        },
      })
      expect(resumed).toEqual(['rec-zd'])
      expect(checkDeterministicGzipHeader(readFileSync(zdPath))).toBeNull()

      // 4. Oracle output validation rejects otherThreadHits>0, entries!=4810, from<3, to!=frames
      for (const badHdr of [
        { otherThreadHits: 1 },
        { entries: MANIFEST_COMBINED_FUNCTION_COUNT - 1 },
        { from: 1 },
        { from: 2 },
        { to: 119 },
      ]) {
        await expect(
          collectPlayCoverage({
            botDir,
            manualDir,
            outDir,
            oracleBuildDir: root,
            runOracleCover: async () => makeValidCoverRaw(120, badHdr),
          }),
        ).rejects.toThrow()
      }

      // 5. checkPlayCoverageDirectory fails closed on every tamper vector
      const goodGz = gzipDeterministic113c(makeValidCoverRaw(120))
      const resetClean = () => {
        for (const f of readdirSync(outDir)) rmSync(join(outDir, f))
        writeFileSync(zdPath, goodGz)
      }

      resetClean()
      expect(checkPlayCoverageDirectory({ outDir, botDir, manualDir }).ok).toBe(true)

      // 5a. Non-ZD & orphan coverage files
      for (const forbidden of ['rec-div', 'rec-blk', 'rec-exc', 'rec-sdiv', 'orphan-rec']) {
        resetClean()
        writeFileSync(join(outDir, `${forbidden}.coverage.ndjson.gz`), goodGz)
        const chk = checkPlayCoverageDirectory({ outDir, botDir, manualDir })
        expect(chk.ok, `expected failure for ${forbidden}`).toBe(false)
      }

      // 5b. Non-deterministic gzip header (MTIME=1, FLG=0x08 FNAME, FLG=0x10 FCOMMENT)
      const withMtime = Buffer.from(goodGz)
      withMtime.writeUInt32LE(1, 4)
      // Construct valid gzip with FLG=0x08 (FNAME="x\0") and FLG=0x10 (FCOMMENT="c\0")
      const baseGzip = gzipSync(makeValidCoverRaw(120), { level: 9 })
      const withFname = Buffer.concat([
        Buffer.from([0x1f, 0x8b, 0x08, 0x08, 0, 0, 0, 0, baseGzip[8]!, 0x03]),
        Buffer.from('x\0', 'ascii'),
        baseGzip.subarray(10),
      ])
      const withFcomment = Buffer.concat([
        Buffer.from([0x1f, 0x8b, 0x08, 0x10, 0, 0, 0, 0, baseGzip[8]!, 0x03]),
        Buffer.from('c\0', 'ascii'),
        baseGzip.subarray(10),
      ])
      const outOfWindowLow = gzipDeterministic113c(
        Buffer.from(
          [
            JSON.stringify({ k: 'hdr', from: 3, to: 120, entries: 4810, hit: 1, otherThreadHits: 0 }),
            JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 2 }),
            '',
          ].join('\n'),
        ),
      )
      const outOfWindowHigh = gzipDeterministic113c(
        Buffer.from(
          [
            JSON.stringify({ k: 'hdr', from: 3, to: 120, entries: 4810, hit: 1, otherThreadHits: 0 }),
            JSON.stringify({ m: 'D2Game', va: '0x6FC21000', f: 121 }),
            '',
          ].join('\n'),
        ),
      )

      const tamperPayloads: Array<readonly [string, Buffer]> = [
        ['mtime=1', withMtime],
        ['FLG=FNAME', withFname],
        ['FLG=FCOMMENT', withFcomment],
        ['otherThreadHits=1', gzipDeterministic113c(makeValidCoverRaw(120, { otherThreadHits: 1 }))],
        ['entries=4809', gzipDeterministic113c(makeValidCoverRaw(120, { entries: 4809 }))],
        ['from=1', gzipDeterministic113c(makeValidCoverRaw(120, { from: 1 }))],
        ['from=2', gzipDeterministic113c(makeValidCoverRaw(120, { from: 2 }))],
        ['to=119', gzipDeterministic113c(makeValidCoverRaw(120, { to: 119 }))],
        ['hit!=dataLines', gzipDeterministic113c(makeValidCoverRaw(120, { hit: 3 }))],
        ['truncated-gzip', goodGz.subarray(0, 12)],
        ['corrupt-ndjson', gzipDeterministic113c(Buffer.from('{not-json\n'))],
        ['frame-below-window', outOfWindowLow],
        ['frame-above-window', outOfWindowHigh],
      ]
      for (const [label, payload] of tamperPayloads) {
        resetClean()
        writeFileSync(zdPath, payload)
        const chk = checkPlayCoverageDirectory({ outDir, botDir, manualDir })
        expect(chk.ok, `expected checkPlayCoverageDirectory failure for ${label}`).toBe(false)
      }
    })
  })

  it('enforces requiresOutOfFrameOracle and buildPlayCoverageScenarioJson +1 shift boundaries without double-shifting', () => {
    const plain = makeMinimalBundle('plain', 100)
    expect(requiresOutOfFrameOracle(plain)).toBe(false)

    // Empty spawn / queue0 arrays do not force OOF
    const withEmpty = makeMinimalBundle('empty', 100)
    Object.assign(withEmpty.scenario, {
      oracleSpawnPortal: [],
      oracleSpawnMonster: [],
      oracleQueue0: [],
    })
    expect(requiresOutOfFrameOracle(withEmpty)).toBe(false)

    // Each OOF-triggering field forces requiresOutOfFrameOracle === true
    for (const patch of [
      { oraclePlayerPosRegistry: true },
      { s2cOutOfFrame: true },
      { oracleS2cOutOfFrame: true },
      { oracleSpawnPortal: [{ frame: 5, destLevel: 136, dx: 2, dy: 0, portalClass: 60, directCoords: 0 }] },
      { oracleSpawnMonster: [{ frame: 10, classId: 704, dx: 2, dy: 0, maxRadius: 4, flags: 0 }] },
      { oracleQueue0: [{ frame: 4, hex: '01' }] },
    ]) {
      const b = makeMinimalBundle('oof', 100)
      Object.assign(b.scenario, patch)
      expect(requiresOutOfFrameOracle(b), `expected OOF for ${JSON.stringify(patch)}`).toBe(true)
    }

    // frames < 3 rejected
    expect(() => buildPlayCoverageScenarioJson(makeMinimalBundle('short', 2), 'short', '/tmp/a.d2s')).toThrow()

    // Real K9-UBERS bundle: single +1 shift only (never double-shifted), oracleSnapshot stripped, cover=[3,1980]
    const uberBundle = JSON.parse(
      readFileSync(join(BOT_PLAY_RECORDINGS_DIR, 'k9-uber-l136-uber-tristram.d2play.json'), 'utf8'),
    ) as PlayRecordingBundle113c
    expect(requiresOutOfFrameOracle(uberBundle)).toBe(true)
    const uberSc = buildPlayCoverageScenarioJson(uberBundle, 'k9-uber-l136-uber-tristram', '/tmp/u.d2s')
    expect(uberSc['oracleSnapshot']).toBeUndefined()
    expect(uberSc['oracleS2cOutOfFrame']).toBe(true)
    expect(uberSc['oracleCover']).toEqual([3, 1980])
    const portals = uberSc['oracleSpawnPortal'] as Array<{ frame: number }>
    const monsters = uberSc['oracleSpawnMonster'] as Array<{ frame: number }>
    expect(portals[0]?.frame).toBe(6) // raw 5 -> shifted 6 (not 7)
    expect(monsters[0]?.frame).toBe(85) // raw 84 -> shifted 85 (not 86)

    // Multi-client missing d2capByClient fails closed; spawn at frame === frames throws RangeError
    const mcBase = JSON.parse(
      readFileSync(join(BOT_PLAY_RECORDINGS_DIR, 'k9-mp-trade-window.d2play.json'), 'utf8'),
    ) as PlayRecordingBundle113c
    const mcMissingCap = structuredClone(mcBase) as unknown as Record<string, unknown>
    delete mcMissingCap['d2capByClient']
    expect(() =>
      assertMultiClientBundleComplete(mcMissingCap as unknown as PlayRecordingBundle113c, 'mc-bad'),
    ).toThrow()

    const mcOverflow = structuredClone(mcBase)
    Object.assign(mcOverflow.scenario, {
      oracleSpawnMonster: [
        { frame: mcOverflow.scenario.frames, classId: 704, dx: 1, dy: 0, maxRadius: 2, flags: 0 },
      ],
    })
    expect(() =>
      buildPlayCoverageScenarioJson(mcOverflow, 'mc-ovf', '/tmp/c1.d2s', {
        '1': '/tmp/c1.d2s',
        '2': '/tmp/c2.d2s',
      }),
    ).toThrow(RangeError)
  })
})

describe('[K9-14 / #2108 Challenger] Probe 2C: runBotParityBatch --cover coupling', () => {
  it('writes deterministic gzip on zero-divergence, backfills missing coverage, and deletes stale coverage on divergence/blocked/otherThreadHits', async () => {
    const cellId = 'g1-town-and-blood-moor'
    const srcBundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${cellId}.d2play.json`)
    const srcTracePath = join(BOT_PLAY_RECORDINGS_DIR, `${cellId}.dll-trace.ndjson.gz`)
    const srcManifest = JSON.parse(
      readFileSync(join(BOT_PLAY_RECORDINGS_DIR, 'manifest.json'), 'utf8'),
    ) as PlayRecordingManifest
    const srcEntry = srcManifest.recordings.find((r) => r.name === cellId)!
    const goodTraceRaw = gunzipSync(readFileSync(srcTracePath))
    const goodTraceText = goodTraceRaw.toString('utf8')
    const frames = srcEntry.frames

    // Mutate one S2C packet on a stepped frame (f >= 3, preserving the F2 join burst)
    let mutated = false
    const divergedText = goodTraceText
      .split('\n')
      .map((line) => {
        if (mutated || line.length === 0) return line
        const rec = JSON.parse(line) as { f?: number; frame?: number; s2c?: string[] }
        const frameNo = rec.f ?? rec.frame ?? 0
        if (frameNo >= 3 && Array.isArray(rec.s2c) && rec.s2c.length > 0) {
          mutated = true
          const first = rec.s2c[0]!
          const flipped = ((parseInt(first.slice(0, 2), 16) ^ 0x01) & 0xff)
            .toString(16)
            .padStart(2, '0')
          rec.s2c[0] = flipped + first.slice(2)
          return JSON.stringify(rec)
        }
        return line
      })
      .join('\n')
    expect(mutated).toBe(true)
    const divergedRaw = Buffer.from(divergedText, 'utf8')

    await withTempDirAsync('d2w-chal-2108-batch-', async (root) => {
      const outDir = join(root, 'bot')
      const workDir = join(root, 'work')
      const coverDir = join(root, 'cover')
      mkdirSync(outDir, { recursive: true })
      mkdirSync(workDir, { recursive: true })
      mkdirSync(coverDir, { recursive: true })
      copyFileSync(srcBundlePath, join(outDir, `${cellId}.d2play.json`))
      copyFileSync(srcTracePath, join(outDir, `${cellId}.dll-trace.ndjson.gz`))
      writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ recordings: [srcEntry] }))
      const covPath = join(coverDir, `${cellId}.coverage.ndjson.gz`)
      const staleGz = gzipDeterministic113c(makeValidCoverRaw(frames))

      // 1. Frozen zero-divergence trace missing coverage triggers Wine backfill with collectCover=true
      let sawCollectCover: boolean | undefined
      const rBackfill = await runBotParityBatch({
        catalogPath: ACT1_CATALOG_PATH,
        outDir,
        workDir,
        coverDir,
        cover: true,
        rerecordDll: false,
        cells: [cellId],
        hooks: {
          runWine: async (req) => {
            sawCollectCover = req.collectCover
            return {
              oracleText: goodTraceText,
              rawBytes: goodTraceRaw,
              coverageRawBytes: makeValidCoverRaw(frames),
            }
          },
        },
      })
      expect(sawCollectCover).toBe(true)
      expect(rBackfill.executed[0]?.outcome).toBe('zero-divergence')
      expect(rBackfill.executed[0]?.wineInvoked).toBe(true)
      expect(existsSync(covPath)).toBe(true)
      expect(checkDeterministicGzipHeader(readFileSync(covPath))).toBeNull()

      // 2. Diverged run deletes stale coverage file
      writeFileSync(covPath, staleGz)
      const rDiv = await runBotParityBatch({
        catalogPath: ACT1_CATALOG_PATH,
        outDir,
        workDir,
        coverDir,
        cover: true,
        rerecordDll: true,
        cells: [cellId],
        hooks: {
          runWine: async () => ({
            oracleText: divergedText,
            rawBytes: divergedRaw,
            coverageRawBytes: makeValidCoverRaw(frames),
          }),
        },
      })
      expect(rDiv.executed[0]?.outcome).toBe('diverged')
      expect(existsSync(covPath)).toBe(false)

      // 3. Cached diverged trace (rerecordDll=false) also deletes stale coverage file
      writeFileSync(covPath, staleGz)
      const rCachedDiv = await runBotParityBatch({
        catalogPath: ACT1_CATALOG_PATH,
        outDir,
        workDir,
        coverDir,
        cover: true,
        rerecordDll: false,
        cells: [cellId],
        hooks: {
          runWine: async () => {
            throw new Error('should not re-run Wine on cached diverged trace')
          },
        },
      })
      expect(rCachedDiv.executed[0]?.outcome).toBe('diverged')
      expect(existsSync(covPath)).toBe(false)

      // 4. otherThreadHits > 0 fails closed as blocked and deletes stale coverage file
      writeFileSync(covPath, staleGz)
      const rOth = await runBotParityBatch({
        catalogPath: ACT1_CATALOG_PATH,
        outDir,
        workDir,
        coverDir,
        cover: true,
        rerecordDll: true,
        cells: [cellId],
        hooks: {
          runWine: async () => ({
            oracleText: goodTraceText,
            rawBytes: goodTraceRaw,
            coverageRawBytes: makeValidCoverRaw(frames, { otherThreadHits: 1 }),
          }),
        },
      })
      expect(rOth.executed[0]?.outcome).toBe('blocked')
      expect(existsSync(covPath)).toBe(false)

      // 5. Blocked Wine execution deletes stale coverage file
      writeFileSync(covPath, staleGz)
      const rBlk = await runBotParityBatch({
        catalogPath: ACT1_CATALOG_PATH,
        outDir,
        workDir,
        coverDir,
        cover: true,
        rerecordDll: true,
        cells: [cellId],
        hooks: {
          runWine: async () => {
            throw new Error('synthetic Wine failure')
          },
        },
      })
      expect(rBlk.executed[0]?.outcome).toBe('blocked')
      expect(existsSync(covPath)).toBe(false)
    })
  }, 30_000)
})

describe('[K9-14 / #2108 Challenger] Probe 4: Kernel 1.13c parity edge-case regressions', () => {
  it('D2Game:0x6FC9ADF0 case 0x9A zero-extends high-bit wSkillId/bExtra and chains cleanly to next node without leaking bytes', () => {
    const m = new SparseMemory113c()
    const pClient = 0x100000
    const pUnit = 0x101000
    const pNode1 = 0x102000
    const pNode2 = 0x102040
    m.fill(pClient, 0x200, 0)
    m.fill(pUnit, 0x100, 0)
    m.fill(pNode1, 0x20, 0xff) // fill sentinel to prove padding/upper bytes are zero-extended
    m.fill(pNode2, 0x20, 0)

    m.setU32(pUnit + 0x00, 1) // UNIT_MONSTER
    m.setU32(pUnit + 0x0c, 0x12345678)
    m.setU32(pUnit + 0xec, pNode1)

    m.setU32(pNode1 + 0x00, pNode2) // non-zero pNext
    m.setU8(pNode1 + 0x04, 0x9a)
    m.setU16(pNode1 + 0x08, 0xabcd) // high bit set -> u32 0x0000ABCD (NOT sign-extended)
    m.setU8(pNode1 + 0x0a, 0xfe) // bLevel
    m.setU16(pNode1 + 0x0c, 0x2345) // wTargetX
    m.setU16(pNode1 + 0x0e, 0x6789) // wTargetY
    m.setU8(pNode1 + 0x10, 0xf1) // high bit set -> u16 0x00F1 (byte +0x11 is 0xFF sentinel!)

    m.setU32(pNode2 + 0x00, 0)
    m.setU8(pNode2 + 0x04, 0xa4)
    m.setU16(pNode2 + 0x08, 0x02be)

    UNIT_FlushEventNotifyQueueToClient113c(m, pClient, pUnit)

    const pBuf = m.u32(pClient + 0x1b8) >>> 0
    expect(pBuf).not.toBe(0)
    const len = m.u32(pBuf)
    expect(len).toBe(0x11 + 3)
    const hex = Array.from({ length: len }, (_, i) =>
      m.u8(pBuf + 4 + i).toString(16).padStart(2, '0'),
    ).join('')
    expect(hex.slice(0, 34)).toBe('9a0178563412cdab0000fe45238967f100')
    expect(hex.slice(34)).toBe('a4be02')
  })

  it('D2Game:0x6FCC19A0 covers +0x0A/+0x0C ignore, wItemEffect>1 override, wSrvMissile=0 vs 0xFFFF vs OOB, bConsumeMana=0 vs 1, and triggered missile dispatch', () => {
    const { m, pSkills, emitRpnConst } = createKernelTestEnv()
    const pGame = m.alloc(D2GameStrc_SIZE)
    const pUnit = m.alloc(0x100)
    const pPath = m.alloc(0x80)
    const pRoom = m.alloc(0x80)
    const pInfo = m.alloc(0x40)
    const pSkill = m.alloc(0x40)
    EVENT_InitTimerQueue113c(m, pGame)
    m.setU32(pGame + 0xa8, 100) // curFrame = 100

    m.setU32(pUnit + 0x00, 0) // UNIT_PLAYER
    m.setU32(pUnit + 0x0c, 1)
    m.setU32(pUnit + 0x2c, pPath)
    m.setU32(pUnit + 0xa8, pInfo)
    STATLIST_CreateEx113c(m, pUnit, 0, pGame, 0)
    m.setU32(pPath + 0x1c, pRoom)
    m.setU32(pInfo + 0x0c, pSkill)

    const skillId = 47 // Fire Ball slot
    const pRec = (pSkills + skillId * 0x23c) >>> 0
    m.setU32(pSkill + 0x00, pRec)
    m.setU8(pRec + 0x05, 0x01) // inTown
    m.setU16(pRec + 0x0a, 5)
    m.setU32(pRec + 0x0c, 1) // nCharClass = Sorceress (must NOT dispatch Attack #1)
    m.setU16(pRec + 0x2e, 0) // wSrvDoFunc = 0
    m.setU16(pRec + 0x46, 0xffff) // wSrvMissile = -1
    m.setU16(pRec + 0x16a, 1) // wItemEffect = 1 (must NOT override)

    // 1. Neither bUseAltFunc=0 nor bUseAltFunc=1 falls back to +0x0A/+0x0C or wItemEffect=1
    const calls: number[] = []
    const cb = (idx: number) => {
      calls.push(idx)
      return 1
    }
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 1, 0, cb)).toBe(0)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 1, 1, cb)).toBe(0)
    expect(calls).toEqual([])

    // 2. wItemEffect > 1 overrides wSrvDoFunc ONLY when BOTH bCheckItem && bUseAltFunc are non-zero
    m.setU16(pRec + 0x16a, 36)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 3, 0, 0, 1, cb)).toBe(0)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 3, 0, 1, 0, cb)).toBe(0)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 3, 0, 1, 1, cb)).toBe(1)
    expect(calls).toEqual([36])
    m.setU16(pRec + 0x16a, 1)

    // 3. wSrvMissile = 0 (valid!) vs OOB (999) vs 0xFFFF (-1)
    m.setU16(pRec + 0x46, 999)
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 0, 0, cb)).toBe(0)
    m.setU16(pRec + 0x46, 0)
    beginVaTrace113c()
    const rcMis0 = SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 0, 0, cb)
    const vasMis0 = endVaTrace113c()
    expect(rcMis0).toBe(1)
    expect(vasMis0.has('D2Game:0x6FC21250')).toBe(true)

    // 4. bConsumeMana=0 skips BOTH mana consume (0x6FCBF850) AND skill delay timer (state 0x79);
    //    bConsumeMana=1 executes BOTH (expireFrame = 100 + 25 = 125).
    m.setU32(pRec + 0x190, emitRpnConst(25))
    beginVaTrace113c()
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 0, 0, cb)).toBe(1)
    const vasNoMana = endVaTrace113c()
    expect(vasNoMana.has('D2Game:0x6FCBF850')).toBe(false)
    expect(STATLIST_GetStatListFromUnitAndState113c(m, pUnit, 0x79)).toBe(0)

    beginVaTrace113c()
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 1, 0, 0, cb)).toBe(1)
    const vasMana = endVaTrace113c()
    expect(vasMana.has('D2Game:0x6FCBF850')).toBe(true)
    const pDelayList = STATLIST_GetStatListFromUnitAndState113c(m, pUnit, 0x79) >>> 0
    expect(pDelayList).not.toBe(0)
    expect(m.get(pDelayList, D2StatListStrc.dwExpireFrame)).toBe(125)

    // 5. Triggered item-cast (bConsumeMana=0, bCheckItem=1, wSrvMissile=62): sets dwFlags|=0x40,
    //    routes (flags0&2)==0 to 0x6FCC28F0 vs (flags0&2)!=0 to 0x6FCC1880; non-triggered casts
    //    (bCheckItem=0 or bConsumeMana=1) do NOT set dwFlags|=0x40 or spawn here.
    m.setU16(pRec + 0x46, 62)
    m.setU8(pRec + 0x04, 0x00)
    m.setU32(pUnit + 0xc4, 0)
    beginVaTrace113c()
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 0, 0, cb)).toBe(1)
    const vasNonItem = endVaTrace113c()
    expect(m.u32(pUnit + 0xc4) & 0x40).toBe(0)
    expect(vasNonItem.has('D2Game:0x6FCC28F0')).toBe(false)
    expect(vasNonItem.has('D2Game:0x6FCC1880')).toBe(false)

    beginVaTrace113c()
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 1, 0, cb)).toBe(1)
    const vasDir = endVaTrace113c()
    expect(m.u32(pUnit + 0xc4) & 0x40).toBe(0x40)
    expect(vasDir.has('D2Game:0x6FCC28F0')).toBe(true)
    expect(vasDir.has('D2Game:0x6FCC1880')).toBe(false)

    m.setU8(pRec + 0x04, 0x02)
    beginVaTrace113c()
    expect(SKILLS_ExecuteSkillDoFunc113c(m, pUnit, pGame, skillId, 1, 0, 1, 1, cb)).toBe(1)
    const vasOff = endVaTrace113c()
    expect(vasOff.has('D2Game:0x6FCC1880')).toBe(true)
    expect(vasOff.has('D2Game:0x6FCC28F0')).toBe(false)
    expect(vasOff.has('D2Game:0x6FCBFA30')).toBe(true)
  })

  it('D2Game:0x6FC32D60 upgrades TC in Expansion NM/Hell even when bSkipNoDrop=1, forwards bSkipNoDrop to 0x6FC32380, and skips upgrade for boss/primeevil/Normal/Classic', () => {
    const { m, pMonStats } = createKernelTestEnv()
    // Build 5-entry TreasureClassEx table (TC 0 unused, TC 1 base lvl=10, TC 2 upgraded lvl=40,
    // TC 3 child sub-TC of TC 2, TC 4 zero sentinel).
    const pTcArr = m.alloc(5 * D2TreasureClassExStrc_SIZE)
    const pNodes = m.alloc(0x1c)
    m.setU32(pNodes + 0x04, 0) // exp prefix sum
    m.setU16(pNodes + 0x08, 3) // childTcId = 3
    m.setU8(pNodes + 0x0c, 0x04) // sub-TC recursion flag

    const tcPtr = (id: number) => (pTcArr + id * D2TreasureClassExStrc_SIZE) >>> 0
    // TC 1: group=1, level=10, picks=1, prob=10, noDrop=0, nItemNums=0 -> 1 LCG step
    m.set(tcPtr(1), D2TreasureClassExStrc.wGroup, 1)
    m.set(tcPtr(1), D2TreasureClassExStrc.wLevel, 10)
    m.setU32(tcPtr(1) + 0x08, 10) // classic prob
    m.setU32(tcPtr(1) + 0x0c, 10) // exp prob
    m.setU32(tcPtr(1) + 0x10, 1) // picks

    // TC 2: group=1, level=40, picks=3, prob=10, noDrop=1_000_000, 1 sub-TC node -> TC 3
    // -> bSkipNoDrop=0 rolls 3x and hits noDrop every time (3 steps)
    // -> bSkipNoDrop=1 skips noDrop and recurses into TC 3 each pick (6 steps!)
    m.set(tcPtr(2), D2TreasureClassExStrc.wGroup, 1)
    m.set(tcPtr(2), D2TreasureClassExStrc.wLevel, 40)
    m.setU32(tcPtr(2) + 0x04, 1) // nItemNums
    m.setU32(tcPtr(2) + 0x0c, 10) // exp prob
    m.setU32(tcPtr(2) + 0x10, 3) // picks
    m.setU32(tcPtr(2) + 0x14, 1_000_000) // rawNoDrop
    m.setU32(tcPtr(2) + 0x28, pNodes)

    // TC 3: group=2, picks=1, prob=10, noDrop=0, nItemNums=0 -> +1 LCG step per recursion
    m.set(tcPtr(3), D2TreasureClassExStrc.wGroup, 2)
    m.setU32(tcPtr(3) + 0x0c, 10)
    m.setU32(tcPtr(3) + 0x10, 1)

    m.setU32(G_TREASURECLASSEX_VA_113C, pTcArr)
    m.setU32(G_TREASURECLASSEX_COUNT_VA_113C, 5)

    const pGame = m.alloc(D2GameStrc_SIZE)
    const pMon = m.alloc(0x100)
    m.setU32(pMon + 0x00, 1) // UNIT_MONSTER
    m.setU32(pMon + 0x04, 2) // classId = 2
    m.setU32(pMon + 0x0c, 7)
    STATLIST_CreateEx113c(m, pMon, 0, pGame, 0)
    STATLIST_SetUnitStat113c(m, pMon, 12, 45, 0) // mlvl = 45 (>= TC 2 level 40)

    const SEED_LO = 0x12345678
    const SEED_HI = 0x0000029a
    const runDrop = (bExp: number, diff: number, monFlags0: number, bSkipNoDrop: number) => {
      m.setU32(pGame + 0x70, bExp)
      m.setU8(pGame + 0x6d, diff)
      m.setU8(pMonStats + 2 * 0x1a8 + 0x0c, monFlags0)
      m.setU32(pMon + 0x20, SEED_LO)
      m.setU32(pMon + 0x24, SEED_HI)
      ITEMS_DropMonsterTreasure_6FC32D60_113c(m, pGame, pMon, 0, 1, 0, 45, bSkipNoDrop)
      return { lo: m.u32(pMon + 0x20) >>> 0, hi: m.u32(pMon + 0x24) >>> 0 }
    }

    // Exp NM non-boss, bSkipNoDrop=0: upgrades to TC 2, hits noDrop on all 3 picks -> 3 LCG steps
    expect(runDrop(1, 1, 0x00, 0)).toEqual(stepLcg64(SEED_LO, SEED_HI, 3))
    // Exp NM non-boss, bSkipNoDrop=1 (e.g. Find Item): STILL upgrades to TC 2 AND skips noDrop -> 6 steps
    expect(runDrop(1, 1, 0x00, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 6))
    // Exp Hell non-boss, bSkipNoDrop=1 -> 6 steps
    expect(runDrop(1, 2, 0x00, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 6))
    // Boss (bit 2 = 0x04), PrimeEvil (bit 6 = 0x40), Normal (diff=0), Classic (bExp=0) stay on TC 1 -> 1 step
    expect(runDrop(1, 1, 0x04, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 1))
    expect(runDrop(1, 1, 0x40, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 1))
    expect(runDrop(1, 0, 0x00, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 1))
    expect(runDrop(0, 1, 0x00, 1)).toEqual(stepLcg64(SEED_LO, SEED_HI, 1))
  })

  it('D2Common:0x6FD7C7C0 handles addFunc=2 dwMask=0x40 (OOB), dwMask=0b11 (2-piece partial), and addFunc=1 OOB selfIdx without corrupting state=0', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const { m, pSetItems } = createKernelTestEnv()
    const setupSetItem = (addFunc: number, selfIdx: number, subA5Flags: number, subA6Flags: number) => {
      m.setU8(pSetItems + 0x87, addFunc)
      m.setU16(pSetItems + 0x2e, selfIdx)
      const pItem = m.alloc(0x100)
      const pItemData = m.alloc(0x80)
      const pEx = m.alloc(0x80)
      const pMagic = m.alloc(0x40)
      const pA5 = m.alloc(0x40)
      const pA6 = m.alloc(0x40)
      m.setU32(pItem + 0x00, 4)
      m.setU32(pItem + 0x0c, 22)
      m.setU32(pItem + 0x14, pItemData)
      m.setU32(pItem + 0x5c, pEx)
      m.setU32(pItemData + 0x00, 5) // ITEMQUAL_SET
      m.setU32(pItemData + 0x28, 0)
      m.setU32(pEx + 0x08, 4)
      m.setU32(pEx + 0x0c, 22)
      m.setU32(pEx + 0x10, 0x80000000)

      // Link active (+0x3c) and inactive (+0x40) cleanly
      const active: number[] = []
      const inactive: number[] = []
      for (const [ptr, state, flags] of [
        [pMagic, 0, 0x40],
        [pA5, 0xa5, subA5Flags],
        [pA6, 0xa6, subA6Flags],
      ] as const) {
        m.setU32(ptr + 0x10, flags)
        m.setU32(ptr + 0x14, state)
        m.setU32(ptr + 0x34, pEx)
        if ((flags & 0x2000) !== 0) inactive.push(ptr)
        else active.push(ptr)
      }
      const linkChain = (headOff: number, nodes: number[]) => {
        m.setU32(pEx + headOff, nodes[0] ?? 0)
        for (let i = 0; i < nodes.length; i++) {
          m.setU32(nodes[i]! + 0x2c, nodes[i + 1] ?? 0)
          m.setU32(nodes[i]! + 0x30, nodes[i - 1] ?? 0)
        }
      }
      linkChain(0x3c, active)
      linkChain(0x40, inactive)
      return { pItem, pMagic, pA5, pA6 }
    }

    // 1. addFunc=2 with OOB dwMask=0x40 -> count=0, nActive=-1: state=0 stays active, 0xA5/0xA6 deactivated
    const c1 = setupSetItem(2, 0, 0x40, 0x40)
    expect(ITEMMODS_UpdateSetItemBonusStates113c(m, c1.pItem, 0x40)).toBe(1)
    expect(m.u32(c1.pMagic + 0x10) & 0x2000).toBe(0)
    expect(m.u32(c1.pA5 + 0x10) & 0x2000).toBe(0x2000)
    expect(m.u32(c1.pA6 + 0x10) & 0x2000).toBe(0x2000)

    // 2. addFunc=2 with dwMask=0b11 (2 pieces -> nActive=1): 0xA5 activated, 0xA6 deactivated, state=0 untouched
    const c2 = setupSetItem(2, 0, 0x2040, 0x40)
    expect(ITEMMODS_UpdateSetItemBonusStates113c(m, c2.pItem, 0b11)).toBe(1)
    expect(m.u32(c2.pMagic + 0x10) & 0x2000).toBe(0)
    expect(m.u32(c2.pA5 + 0x10) & 0x2000).toBe(0)
    expect(m.u32(c2.pA6 + 0x10) & 0x2000).toBe(0x2000)

    // 3. addFunc=1 with OOB selfIdx=99 (slotIdx=5 at i=5 clamps to 0): state=0 stays active
    const c3 = setupSetItem(1, 99, 0x40, 0x40)
    expect(ITEMMODS_UpdateSetItemBonusStates113c(m, c3.pItem, 0)).toBe(1)
    expect(m.u32(c3.pMagic + 0x10) & 0x2000).toBe(0)
    expect(m.u32(c3.pA5 + 0x10) & 0x2000).toBe(0x2000)
  })

  it('D2Common:0x6FD6FF40 unconditionally calls 0x6FD73EF0 on null pLeft, and D2Common:0x6FD82220 routes dual-wield check through 0x6FD80530', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const { m } = createKernelTestEnv()

    // Empty inventory with valid signature: pRight=0, pLeft=0 -> still invokes D2Common:0x6FD73EF0
    const pInv = m.alloc(0x40)
    const pOut = m.alloc(4)
    m.setU32(pInv + 0x00, INVENTORY_SIGNATURE_113C)
    m.setU32(pOut, 0xdeadbeef)

    beginVaTrace113c()
    const hasShield = INVENTORY_GetEquippedShield113c(m, pInv, pOut)
    const shieldVas = endVaTrace113c()
    expect(hasShield).toBe(0)
    expect(m.u32(pOut)).toBe(0)
    expect(shieldVas.has('D2Common:0x6FD6FF40')).toBe(true)
    expect(shieldVas.has('D2Common:0x6FD73EF0')).toBe(true)

    // Sorceress (classId=1) in anim mode 15 -> routes through hooked UNITS_CanDualWield113c (0x6FD80530)
    const pPlr = m.alloc(0x100)
    m.setU32(pPlr + 0x00, 0) // UNIT_PLAYER
    m.setU32(pPlr + 0x04, 1) // Sorceress (cannot dual-wield)
    m.setU32(pPlr + 0x10, 15) // dual-wield attack mode
    beginVaTrace113c()
    const startFrame = UNITS_GetAnimStartFrame113c(m, pPlr)
    const dwVas = endVaTrace113c()
    expect(startFrame).toBe(0)
    expect(dwVas.has('D2Common:0x6FD82220')).toBe(true)
    expect(dwVas.has('D2Common:0x6FD80530')).toBe(true)
  })

  it('D2Common:0x6FDBB4A0 copies layered stat 0xB4 via 0x6FD882F0 with signed values, 0x80 cap, and full-list flag guard', () => {
    const { m } = createKernelTestEnv()
    const pSrc = m.alloc(0x100)
    const pMis = m.alloc(0x100)
    const pDmg = m.alloc(0x80)
    const pSrcEx = m.alloc(0x80)
    m.setU32(pMis + 0x00, 3) // UNIT_MISSILE
    m.setU32(pMis + 0x0c, 1)
    const pMisEx = STATLIST_CreateEx113c(m, pMis, 0, 0, 0)

    // Populate 130 sorted stat 0xB4 entries (layers 0..129, layer 1 negative) on pSrcEx +0x48
    const nTotal = 130
    const pEntries = m.alloc(nTotal * 8)
    for (let i = 0; i < nTotal; i++) {
      m.setU32(pEntries + i * 8, ((0xb4 << 16) | i) >>> 0)
      const val = i === 1 ? -17 : i + 100
      m.setU32(pEntries + i * 8 + 4, val >>> 0)
    }
    m.setU32(pSrcEx + 0x10, 0x80000000)
    m.setU32(pSrcEx + 0x48, pEntries)
    m.setU16(pSrcEx + 0x4c, nTotal)
    m.setU16(pSrcEx + 0x4e, nTotal)
    m.setU32(pSrc + 0x5c, pSrcEx)

    beginVaTrace113c()
    MISSILE_ApplyDamageDataToStatList113c(m, pSrc, pMis, pDmg, 128)
    const vas = endVaTrace113c()
    expect(vas.has('D2Common:0x6FD882F0')).toBe(true)
    expect(STATLIST_GetStatValue113c(m, pMisEx, 0xb4, 0)).toBe(100)
    expect(STATLIST_GetStatValue113c(m, pMisEx, 0xb4, 1) | 0).toBe(-17)
    expect(STATLIST_GetStatValue113c(m, pMisEx, 0xb4, 127)).toBe(227)
    // Entries beyond 0x80 cap (128, 129) must NOT be copied
    expect(STATLIST_GetStatValue113c(m, pMisEx, 0xb4, 128)).toBe(0)
    expect(STATLIST_GetStatValue113c(m, pMisEx, 0xb4, 129)).toBe(0)

    // Without sign bit (dwFlags >= 0), 0x6FD882F0 is not called
    const pMis2 = m.alloc(0x100)
    m.setU32(pMis2 + 0x00, 3)
    m.setU32(pMis2 + 0x0c, 2)
    const pMisEx2 = STATLIST_CreateEx113c(m, pMis2, 0, 0, 0)
    m.setU32(pSrcEx + 0x10, 0x00000040)
    beginVaTrace113c()
    MISSILE_ApplyDamageDataToStatList113c(m, pSrc, pMis2, pDmg, 128)
    const vas2 = endVaTrace113c()
    expect(vas2.has('D2Common:0x6FD882F0')).toBe(false)
    expect(STATLIST_GetStatValue113c(m, pMisEx2, 0xb4, 0)).toBe(0)
  })

  it('D2Game:0x6FC60E10 validates bounds, clamps nStep<1 to 1, forwards w2b4Hooks on elapsed%step===0, and steps linear projectile', () => {
    const { m, pMissiles } = createKernelTestEnv()
    const pGame = m.alloc(D2GameStrc_SIZE)
    expect(MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, 0)).toBe(2)

    const pMis = m.alloc(0x100)
    const pMisData = m.alloc(0x40)
    const pMisPath = m.alloc(0x80)
    m.setU32(pMis + 0x00, 3) // UNIT_MISSILE
    m.setU32(pMis + 0x04, 999) // OOB classId
    m.setU32(pMis + 0x14, pMisData)
    m.setU32(pMis + 0x2c, pMisPath)
    expect(MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, pMis)).toBe(2)

    // Configure missile class 5: nStep=4 (+0x38), nSrvDoFunc=17 (+0x3c)
    const misClass = 5
    const pMisTxt = (pMissiles + misClass * 0x1a4) >>> 0
    m.setU32(pMis + 0x04, misClass)
    m.setU32(pMis + 0x10, 0) // colMode=0 so LinearProjectile returns 1 cleanly
    m.setU32(pMisTxt + 0x38, 4)
    m.setU32(pMisTxt + 0x3c, 17)
    m.setU32((D2GAME_SRVDOFUNC_TABLE_VA_113C + (17 << 2)) >>> 0, 0x6fcc9990)

    const dispatched: Array<{ pfn: number; skill: number; level: number }> = []
    const w2b4Hooks = {
      onSrvDoFunc: (_mem: unknown, pfn: number, _g: number, _u: number, skill: number, level: number) => {
        dispatched.push({ pfn, skill, level })
        return 1
      },
    }

    // skillId=0 on dispatch frame (elapsed = 10 - 6 = 4, 4 % 4 === 0) -> returns 2
    m.set(pMisData, D2MissileDataStrc.nTotalFrames, 10)
    m.set(pMisData, D2MissileDataStrc.nRemainingFrames, 6)
    m.set(pMisData, D2MissileDataStrc.nSkill, 0)
    m.set(pMisData, D2MissileDataStrc.nLevel, 5)
    expect(MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, pMis, w2b4Hooks)).toBe(2)
    expect(dispatched).toEqual([])

    // Valid skillId=64, level=7 on elapsed=4 -> dispatches 0x6FCBE420 and steps 0x6FC5F320 (rem 6->5)
    m.set(pMisData, D2MissileDataStrc.nSkill, 64)
    m.set(pMisData, D2MissileDataStrc.nLevel, 7)
    beginVaTrace113c()
    const rcHit = MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, pMis, w2b4Hooks)
    const hitVas = endVaTrace113c()
    expect(rcHit).toBe(1)
    expect(dispatched).toEqual([{ pfn: 0x6fcc9990, skill: 64, level: 7 }])
    expect(hitVas.has('D2Game:0x6FC60E10')).toBe(true)
    expect(hitVas.has('D2Game:0x6FCBE420')).toBe(true)
    expect(hitVas.has('D2Game:0x6FC5F320')).toBe(true)
    expect(m.get(pMisData, D2MissileDataStrc.nRemainingFrames)).toBe(5)

    // Next frame: elapsed = 10 - 5 = 5 (5 % 4 !== 0) -> skips periodic dispatch, still steps rem 5->4
    const rcSkip = MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, pMis, w2b4Hooks)
    expect(rcSkip).toBe(1)
    expect(dispatched.length).toBe(1)
    expect(m.get(pMisData, D2MissileDataStrc.nRemainingFrames)).toBe(4)

    // nStep <= 0 clamped to 1 (dispatches on odd elapsed=7 without division by zero)
    m.setU32(pMisTxt + 0x38, 0)
    m.set(pMisData, D2MissileDataStrc.nRemainingFrames, 3)
    expect(MISSILE_SrvDo_PeriodicSrvDoFunc_6FC60E10_113c(m, pGame, pMis, w2b4Hooks)).toBe(1)
    expect(dispatched.length).toBe(2)
  })

  it('cross-checks compiled Patch_D2.mpq skills.bin & setitems.bin field offsets (when local D2 data is present)', () => {
    const mpqPath = findLocalPatchD2Mpq()
    if (!mpqPath) return

    const mpq = MpqArchive.openSync(memorySource(readFileSync(mpqPath)))
    const skillsBin = mpq.readByNameSync('data\\global\\excel\\skills.bin')
    expect(skillsBin).toBeDefined()
    const sdv = new DataView(skillsBin!.buffer, skillsBin!.byteOffset, skillsBin!.byteLength)
    const nSkills = sdv.getUint32(0, true)
    expect(nSkills).toBe(357)

    let negMissile = 0
    let nonZero0a = 0
    let oobDoFunc = 0
    let zeroDoPosClassWithMissile = 0
    for (let id = 0; id < nSkills; id++) {
      const o = 4 + id * 0x23c
      const wDo = sdv.getInt16(o + 0x2e, true)
      const wMis = sdv.getInt16(o + 0x46, true)
      const nCharClass = sdv.getInt32(o + 0x0c, true)
      if (wMis === -1) negMissile++
      if (sdv.getUint16(o + 0x0a, true) !== 0) nonZero0a++
      if (wDo < 0 || wDo >= 0xbf) oobDoFunc++
      if (wDo === 0 && nCharClass > 0 && wMis >= 0) zeroDoPosClassWithMissile++
    }
    expect(negMissile).toBe(309)
    expect(nonZero0a).toBe(0)
    expect(oobDoFunc).toBe(0)
    expect(zeroDoPosClassWithMissile).toBe(37)

    // Fire Ball (#47): wSrvDoFunc=0, wSrvMissile=62, nCharClass(+0x0C)=1, wItemEffect(+0x16A)=1
    const fb = 4 + 47 * 0x23c
    expect(sdv.getInt16(fb + 0x2e, true)).toBe(0)
    expect(sdv.getInt16(fb + 0x46, true)).toBe(62)
    expect(sdv.getInt32(fb + 0x0c, true)).toBe(1)
    expect(sdv.getInt16(fb + 0x16a, true)).toBe(1)

    // Arctic Furs (#55): addFunc(+0x87)=2, aprop1a(+0x118)=141, aprop2a(+0x138)=35
    const setItemsBin = mpq.readByNameSync('data\\global\\excel\\setitems.bin')
    expect(setItemsBin).toBeDefined()
    const idv = new DataView(setItemsBin!.buffer, setItemsBin!.byteOffset, setItemsBin!.byteLength)
    expect(idv.getUint32(0, true)).toBe(127)
    const af = 4 + 55 * 0x1b8
    expect(idv.getUint8(af + 0x87)).toBe(2)
    expect(idv.getInt32(af + 0x118, true)).toBe(141)
    expect(idv.getInt32(af + 0x138, true)).toBe(35)
  })
})
