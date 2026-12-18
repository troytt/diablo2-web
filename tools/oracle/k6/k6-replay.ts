/**
 * Milestone #37 ([K6] Wave 1) kernel-driven longitudinal replay runner, INT3 DLL coverage
 * analyzer, and upward-only horizon ratchet for the [K6] multi-subsystem headless 1.13c scenarios:
 *   npx tsx tools/oracle/k6/k6-replay.ts [--update-horizons] [scenario...]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { computeK6SteppedRuntimeExecSummary113c } from './k6-runtime-exec-exemptions.ts'
import type { Coverage113c } from '../kern-replay/gap-report.ts'
import {
  REPO_ROOT_113C,
  UnportedFunction113c,
  bootFromSnapshot113c,
  diffFrame113c,
  loadManifest113c,
  loadSnapshotFile113c,
  manifestKey113c,
  sampleFrame113c,
  stepFrame113c,
  type FieldDivergence113c,
  type ReplayResult113c,
  type ReplayScenario113c,
} from '../kern-replay/replay-113c.ts'
import { mergeHorizons113c, type Horizon113c } from '../kern-replay/report.ts'
import { parseTrace, type Trace } from '../lib/trace-diff.ts'

export type K6ReplaySuite113c = 'k6' | 'k6-s2' | 'k6-s3' | 'k6-s2c' | 'k6-s4'

export const K6_REPLAY_SCENARIOS_113C = [
  'k6-bloodmoor-consumables-auras-combat',
  'k6-act3-consumables-quest',
  'k6-druid-skills',
  'k6-assassin-skills',
  'k6-items-potions-belt-combat',
  'k6-town-npc-gamble-waypoint',
  'k6-nightmare-bloodmoor-combat',
] as const

export type K6ReplayScenarioName113c = (typeof K6_REPLAY_SCENARIOS_113C)[number]

export const K6_S2C_REPLAY_SCENARIOS_113C = [
  'k6s2c-act1-repair-merc-intro',
  'k6s2c-act5-evilhut',
  'k6s2c-nm-merc-expword',
] as const

export type K6S2cReplayScenarioName113c = (typeof K6_S2C_REPLAY_SCENARIOS_113C)[number]

export const K6_S4_REPLAY_SCENARIOS_113C = [
  'k6s4-act1-forgotten-tower-crawl',
  'k6s4-act3-ruined-temple-crawl',
  'k6s4-act5-frigid-highlands-combat',
  'k6s4-barb-corpses-throw-procs',
  'k6s4-combat-procs-necro-events',
  'k6s4-death-corpse-c2s-tomes-craft',
  'k6s4-world-act12-drlg-eclipse',
  'k6s4-world-act35-drlg-quests',
] as const

export type K6S4ReplayScenarioName113c = (typeof K6_S4_REPLAY_SCENARIOS_113C)[number]

export function k6SuiteScenariosDir113c(suite: K6ReplaySuite113c): string {
  return join(REPO_ROOT_113C, `tools/oracle/${suite}/scenarios`)
}

export function k6SuiteFixturesDir113c(suite: K6ReplaySuite113c): string {
  return join(REPO_ROOT_113C, `tests/fixtures/oracle/${suite}`)
}

export function k6SuiteHorizonsPath113c(suite: K6ReplaySuite113c): string {
  return join(k6SuiteFixturesDir113c(suite), 'horizons.json')
}

export function k6SuiteGoldenPath113c(suite: K6ReplaySuite113c, name: string): string {
  return join(k6SuiteFixturesDir113c(suite), `${name}.oracle.ndjson.gz`)
}

export function k6SuiteSnapshotPath113c(
  suite: K6ReplaySuite113c,
  name: string,
  bootFrame = 2,
): string {
  return join(
    k6SuiteFixturesDir113c(suite),
    `${name}.snap-f${String(bootFrame).padStart(3, '0')}.ndjson.gz`,
  )
}

export function k6SuiteCoveragePath113c(suite: K6ReplaySuite113c, name: string): string {
  return join(k6SuiteFixturesDir113c(suite), `${name}.coverage.ndjson.gz`)
}

export function k6SuiteScenarioPath113c(suite: K6ReplaySuite113c, name: string): string {
  return join(k6SuiteScenariosDir113c(suite), `${name}.json`)
}

export function loadK6SuiteGolden113c(suite: K6ReplaySuite113c, name: string): Trace {
  return parseTrace(gunzipSync(readFileSync(k6SuiteGoldenPath113c(suite, name))).toString('utf8'))
}

export function loadK6SuiteScenario113c(suite: K6ReplaySuite113c, name: string): ReplayScenario113c {
  return JSON.parse(readFileSync(k6SuiteScenarioPath113c(suite, name), 'utf8')) as ReplayScenario113c
}

export function loadK6SuiteHorizons113c(suite: K6ReplaySuite113c): Record<string, Horizon113c> {
  const p = k6SuiteHorizonsPath113c(suite)
  if (!existsSync(p)) return {}
  return JSON.parse(readFileSync(p, 'utf8')) as Record<string, Horizon113c>
}

export function loadK6SuiteCoverage113c(suite: K6ReplaySuite113c, name: string): Coverage113c {
  const lines = gunzipSync(readFileSync(k6SuiteCoveragePath113c(suite, name)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
  const hdr = JSON.parse(lines[0] as string) as {
    k: string
    from: number
    to: number
    entries: number
    hit: number
    otherThreadHits: number
  }
  if (hdr.k !== 'hdr') throw new Error(`${name}: coverage has no header`)
  const hits = lines.slice(1).map((l) => {
    const o = JSON.parse(l) as { m: string; va: string; f: number }
    return { module: o.m, va: parseInt(o.va, 16), firstFrame: o.f }
  })
  if (hits.length !== hdr.hit) {
    throw new Error(`${name}: coverage header says ${hdr.hit} hits, file has ${hits.length}`)
  }
  return {
    from: hdr.from,
    to: hdr.to,
    entries: hdr.entries,
    hit: hdr.hit,
    otherThreadHits: hdr.otherThreadHits,
    hits,
  }
}

export const K6_SCENARIOS_DIR_113C = k6SuiteScenariosDir113c('k6')
export const K6_FIXTURES_DIR_113C = k6SuiteFixturesDir113c('k6')
export const K6_HORIZONS_PATH_113C = k6SuiteHorizonsPath113c('k6')

export function k6GoldenPath113c(name: string): string {
  return k6SuiteGoldenPath113c('k6', name)
}

export function k6SnapshotPath113c(name: string, bootFrame = 2): string {
  return k6SuiteSnapshotPath113c('k6', name, bootFrame)
}

export function k6CoveragePath113c(name: string): string {
  return k6SuiteCoveragePath113c('k6', name)
}

export function k6ScenarioPath113c(name: string): string {
  return k6SuiteScenarioPath113c('k6', name)
}

export function loadK6Golden113c(name: string): Trace {
  return loadK6SuiteGolden113c('k6', name)
}

export function loadK6Scenario113c(name: string): ReplayScenario113c {
  return loadK6SuiteScenario113c('k6', name)
}

export function loadK6Horizons113c(): Record<string, Horizon113c> {
  return loadK6SuiteHorizons113c('k6')
}

export function loadK6Coverage113c(name: string): Coverage113c {
  return loadK6SuiteCoverage113c('k6', name)
}

function hexBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '')
  const out = new Uint8Array(clean.length >>> 1)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export interface K6RuntimeExecSummary113c {
  readonly d2CommonDll: number
  readonly d2CommonTs: number
  readonly d2CommonRuntimeExecGap: number
  readonly d2GameDll: number
  readonly d2GameTs: number
  readonly d2GameRuntimeExecGap: number
  readonly missingD2CommonVas: readonly string[]
  readonly missingD2GameVas: readonly string[]
}

export function computeK6RuntimeExecSummary113c(
  coverage: Coverage113c,
  tsExecutedVas: ReadonlyArray<string>,
): K6RuntimeExecSummary113c {
  const tsSet = new Set(tsExecutedVas)
  const missingD2Common: string[] = []
  const missingD2Game: string[] = []
  let d2CommonDll = 0
  let d2GameDll = 0
  for (const h of coverage.hits) {
    const key = manifestKey113c(h.module, h.va)
    if (h.module === 'D2Common') {
      d2CommonDll++
      if (!tsSet.has(key)) missingD2Common.push(key)
    } else if (h.module === 'D2Game') {
      d2GameDll++
      if (!tsSet.has(key)) missingD2Game.push(key)
    }
  }
  missingD2Common.sort()
  missingD2Game.sort()
  let d2CommonTs = 0
  let d2GameTs = 0
  for (const k of tsSet) {
    if (k.startsWith('D2Common:')) d2CommonTs++
    else if (k.startsWith('D2Game:')) d2GameTs++
  }
  return {
    d2CommonDll,
    d2CommonTs,
    d2CommonRuntimeExecGap: missingD2Common.length,
    d2GameDll,
    d2GameTs,
    d2GameRuntimeExecGap: missingD2Game.length,
    missingD2CommonVas: missingD2Common,
    missingD2GameVas: missingD2Game,
  }
}

/** Boots from `tests/fixtures/oracle/<suite>/<name>.snap-f002.ndjson.gz` and steps until first pos divergence or golden end. */
export function runK6SuiteReplay113c(
  suite: K6ReplaySuite113c,
  name: string,
  bootFrame = 2,
): ReplayResult113c {
  const golden = loadK6SuiteGolden113c(suite, name)
  const scenario = loadK6SuiteScenario113c(suite, name)
  const saveBytes =
    scenario.save !== undefined
      ? new Uint8Array(readFileSync(join(REPO_ROOT_113C, scenario.save)))
      : undefined
  const snap = loadSnapshotFile113c(k6SuiteSnapshotPath113c(suite, name, bootFrame))
  const header = golden.header
  let lastGoldenFrame = 0
  for (const f of golden.frames.keys()) if (f > lastGoldenFrame) lastGoldenFrame = f
  const bootGolden = golden.frames.get(bootFrame)
  if (bootGolden === undefined) throw new Error(`golden has no frame ${bootFrame}`)

  beginVaTrace113c()
  let bootCheck: FieldDivergence113c | null = null
  let strictHorizon = bootFrame
  let posHorizon = bootFrame
  let firstStrict: FieldDivergence113c | null = null
  let firstPos: FieldDivergence113c | null = null
  let unportedHit: ReplayResult113c['unportedHit'] = null
  let framesStepped = 0
  let tsExecutedVas: string[] = []
  try {
    const world = bootFromSnapshot113c(snap, saveBytes)
    if (world.bootFrame !== bootFrame) {
      throw new Error(`snapshot boots at F${world.bootFrame}, expected F${bootFrame}`)
    }
    bootCheck = diffFrame113c(bootGolden, sampleFrame113c(world, header), header, 'strict')
    firstStrict = bootCheck
    firstPos =
      bootCheck === null ? null : diffFrame113c(bootGolden, sampleFrame113c(world, header), header, 'pos')
    if (bootCheck === null) {
      for (let f = bootFrame + 1; f <= lastGoldenFrame; f++) {
        const g = golden.frames.get(f)
        if (g === undefined) throw new Error(`golden has no frame ${f}`)
        const packets = scenario.inputs.filter((i) => i.frame === f).map((i) => hexBytes(i.c2s))
        try {
          stepFrame113c(world, packets)
        } catch (e) {
          if (!(e instanceof UnportedFunction113c)) throw e
          const d: FieldDivergence113c = {
            frame: f,
            key: 'step',
            id: null,
            field: `<unported ${manifestKey113c(e.module, e.va)}>`,
            expected: 'frame simulated by the original game',
            actual: e.message,
          }
          unportedHit = {
            frame: f,
            key: manifestKey113c(e.module, e.va),
            status: e.status,
            reason: e.reason,
          }
          if (firstStrict === null) firstStrict = d
          if (firstPos === null) firstPos = d
          break
        }
        framesStepped++
        const sample = sampleFrame113c(world, header)
        if (firstStrict === null) {
          const d = diffFrame113c(g, sample, header, 'strict')
          if (d === null) strictHorizon = f
          else firstStrict = d
        }
        const dp = diffFrame113c(g, sample, header, 'pos')
        if (dp !== null) {
          firstPos = dp
          break
        }
        posHorizon = f
      }
    }
  } finally {
    tsExecutedVas = [...endVaTrace113c()].sort()
  }
  return {
    scenario: name,
    bootFrame,
    lastGoldenFrame,
    bootCheck,
    strictHorizon: bootCheck === null ? strictHorizon : bootFrame - 1,
    posHorizon: bootCheck === null ? posHorizon : bootFrame - 1,
    firstStrictDivergence: firstStrict,
    firstPosDivergence: firstPos,
    unportedHit,
    framesStepped,
    tsExecutedVas,
  }
}

/** Boots from `tests/fixtures/oracle/k6/<name>.snap-f002.ndjson.gz` and steps until first pos divergence or golden end. */
export function runK6Replay113c(name: string, bootFrame = 2): ReplayResult113c {
  return runK6SuiteReplay113c('k6', name, bootFrame)
}

function defaultScenariosForSuite(suite: K6ReplaySuite113c): readonly string[] {
  if (suite === 'k6-s2c') return K6_S2C_REPLAY_SCENARIOS_113C
  if (suite === 'k6-s4') return K6_S4_REPLAY_SCENARIOS_113C
  return K6_REPLAY_SCENARIOS_113C
}

function runCli(): void {
  const args = process.argv.slice(2)
  const updateHorizons = args.includes('--update-horizons')
  let suite: K6ReplaySuite113c = 'k6'
  const requested: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--suite') {
      const val = args[++i]
      if (val !== 'k6' && val !== 'k6-s2' && val !== 'k6-s3' && val !== 'k6-s2c' && val !== 'k6-s4') {
        throw new Error(`Invalid --suite ${String(val)}`)
      }
      suite = val
    } else if (!a.startsWith('--')) {
      requested.push(a)
    }
  }
  const names = requested.length > 0 ? requested : [...defaultScenariosForSuite(suite)]
  const manifest = loadManifest113c()
  expectManifestSize(manifest.size)

  const results: ReplayResult113c[] = []
  for (const name of names) {
    const r = runK6SuiteReplay113c(suite, name, 2)
    results.push(r)
    const cov = loadK6SuiteCoverage113c(suite, name)
    const exec = computeK6RuntimeExecSummary113c(cov, r.tsExecutedVas)
    const stepped = computeK6SteppedRuntimeExecSummary113c(name, cov, r.tsExecutedVas, 2)
    const divStr =
      r.firstStrictDivergence === null
        ? 'FULL-HORIZON ZERO DIVERGENCE'
        : `firstStrict=F${r.firstStrictDivergence.frame} ${r.firstStrictDivergence.key}[${String(r.firstStrictDivergence.id ?? '-')}] .${r.firstStrictDivergence.field} (exp=${JSON.stringify(r.firstStrictDivergence.expected)} act=${JSON.stringify(r.firstStrictDivergence.actual)})`
    console.log(
      `${name.padEnd(36)} boot=${r.bootCheck === null ? 'OK' : 'FAIL'} strict=F${String(r.strictHorizon).padStart(4)}/F${String(r.lastGoldenFrame).padStart(4)} pos=F${String(r.posHorizon).padStart(4)} dll=(C:${exec.d2CommonDll},G:${exec.d2GameDll}) f3Gap=(C:${stepped.d2CommonUnexemptedGap},G:${stepped.d2GameUnexemptedGap}) prebootGap=(C:${stepped.d2CommonPrebootExemptedGap},G:${stepped.d2GamePrebootExemptedGap}) | ${divStr}`,
    )
    if (
      r.firstStrictDivergence === null &&
      (stepped.d2CommonUnexemptedGap > 0 || stepped.d2GameUnexemptedGap > 0)
    ) {
      console.log(`  missing F3+ D2Common: ${stepped.missingSteppedD2CommonVas.join(', ')}`)
      console.log(`  missing F3+ D2Game  : ${stepped.missingSteppedD2GameVas.join(', ')}`)
    }
  }

  if (updateHorizons) {
    const horizonsPath = k6SuiteHorizonsPath113c(suite)
    const prev = loadK6SuiteHorizons113c(suite)
    const { next, regressions } = mergeHorizons113c(prev, results)
    if (regressions.length > 0) {
      throw new Error(`horizon regressions detected: ${regressions.join('; ')}`)
    }
    writeFileSync(horizonsPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    console.log(`wrote ${horizonsPath}`)
  }
}

function expectManifestSize(n: number): void {
  if (n < 4800) throw new Error(`unexpected manifest size: ${n}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli()
}
