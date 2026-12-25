#!/usr/bin/env npx tsx
/**
 * `#2052`: Headless Wine concurrency & throughput benchmark against all manual play recordings.
 *
 * Measures:
 * 1. TS kernel replay (`replayPlayRecording113c`) wall time & effective fps across all 13 manual
 *    recordings in `tests/fixtures/oracle/play/recordings/manifest.json`.
 * 2. Headless 1.13c Wine (`tools/oracle/run-headless-oracle.sh`) wall time, `d2host-113c.exe`
 *    internal `init_ms` / `sim_ms` / `total_ms` / `effective_fps`, wrapper overhead (ephemeral
 *    Wine prefix copy + shutdown), failure/retry rate, and concurrency scaling at N = 1, 2, 4, 8.
 * 3. Strict raw byte-for-byte SHA-256 identity of `trace.ndjson` across all concurrency levels
 *    against the N = 1 serial baseline, plus zero S2C & unit-state divergence verification.
 *
 * Usage:
 *   npx tsx tools/oracle/bench-headless-oracle.ts
 *     [--concurrency 1,2,4,8] [--pool-wine-prefixes] [--verify-determinism]
 *     [--json <path>] [--skip-ts] [--skip-wine]
 *     [--dir <recordings-dir>] [--tiles <tiles-dir>] [--work-dir <scratch-root>]
 *     [--recordings <csv>] [--max-retries <n>] [--help]
 *
 * When `--pool-wine-prefixes` is passed (`#2110`), every requested concurrency level is measured
 * in both `ephemeral` (fresh per-run prefix) and `pooled` (worker-exclusive `d2oracle-pool-*`
 * prefixes reused across runs and scrubbed after bounded `wineserver -w`) modes, asserting 100%
 * raw SHA-256 byte-for-byte identity against fresh ephemeral traces and 0 leaked prefix dirs.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { arch, cpus, homedir, platform, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  createUnitStateProbe,
  type PlayRecordingManifest,
} from './rerecord-play-recordings.ts'
import {
  assertNoOraclePrefixConflict,
  buildHeadlessOracleEnv,
  countLeakedPrefixDirs,
  createWinePrefixPool,
  resolveOracleRoot,
  type WinePrefixPool,
} from './wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DEFAULT_RECORDINGS_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/play/recordings')
const DEFAULT_TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[bench-headless-oracle]'

const D2HOST_DONE_RE =
  /\[d2host-113c\]\s+done:\s+frames=(\d+)\s+seed=(\d+)\s+diff=(\d+)\s+init_ms=([0-9.]+)\s+sim_ms=([0-9.]+)\s+total_ms=([0-9.]+)\s+effective_fps=([0-9.]+)/

export interface D2HostDoneMetrics {
  readonly frames: number
  readonly seed: number
  readonly diff: number
  readonly initMs: number
  readonly simMs: number
  readonly totalMs: number
  readonly effectiveFps: number
}

export interface HostInfo {
  readonly cpuModel: string
  readonly logicalCpus: number
  readonly ramGiB: number
  readonly platform: string
  readonly arch: string
  readonly nodeVersion: string
  readonly wineVersion: string
}

export interface TsRecordingResult {
  readonly name: string
  readonly frames: number
  readonly framesStepped: number
  readonly inputs: number
  readonly wallMs: number
  readonly effectiveFps: number
  readonly s2cPacketsActual: number
  readonly s2cBytesCompared: number
  readonly firstMismatch: unknown | null
}

export interface TsBenchmarkSummary {
  readonly mapLoadMs: number
  readonly totalFrames: number
  readonly totalFramesStepped: number
  readonly totalWallMs: number
  readonly aggregateFps: number
  readonly mismatchCount: number
  readonly recordings: readonly TsRecordingResult[]
}

export interface WineRunResult {
  readonly name: string
  readonly frames: number
  readonly inputs: number
  readonly ok: boolean
  readonly attempts: number
  readonly retries: number
  readonly wrapperWallMs: number
  readonly wrapperOverheadMs: number | null
  readonly hostMetrics: D2HostDoneMetrics | null
  readonly rawBytes: number
  readonly rawLines: number
  readonly rawSha256: string | null
  readonly matchesSerialSha256: boolean | null
  readonly matchesCommittedTrace: boolean | null
  readonly error: string | null
}

export interface BaselineParityCheck {
  readonly name: string
  readonly framesCompared: number
  readonly matchingFrames: number
  readonly s2cFirstDivergenceFrame: number | null
  readonly unitStateFirstDivergenceFrame: number | null
}

export type WinePrefixMode = 'ephemeral' | 'pooled'

export interface ConcurrencyLevelReport {
  readonly prefixMode: WinePrefixMode
  readonly concurrency: number
  readonly recordingCount: number
  readonly totalFrames: number
  readonly poolSeedWallMs: number
  readonly batchWallMs: number
  readonly batchWallExclSeedMs: number
  readonly speedupVsSerial: number | null
  readonly speedupVsEphemeralSameConcurrency: number | null
  readonly speedupVsEphemeralSameConcurrencyExclSeed: number | null
  readonly aggregateFps: number
  readonly sumWrapperWallMs: number
  readonly sumHostTotalMs: number
  readonly sumHostInitMs: number
  readonly sumHostSimMs: number
  readonly meanWrapperWallMs: number
  readonly meanHostInitMs: number
  readonly meanHostSimMs: number
  readonly meanHostTotalMs: number
  readonly meanWrapperOverheadMs: number
  readonly failures: number
  readonly totalRetries: number
  readonly byteIdentityMatched: number
  readonly byteIdentityChecked: number
  readonly byteIdentityAllMatch: boolean
  readonly leakedPrefixDirs: number
  readonly recordings: readonly WineRunResult[]
}

export interface PooledComparisonRow {
  readonly concurrency: number
  readonly ephemeralWallMs: number
  readonly pooledWallInclSeedMs: number
  readonly pooledWallExclSeedMs: number
  readonly poolSeedWallMs: number
  readonly speedupInclSeed: number
  readonly speedupExclSeed: number
  readonly sha256MatchedVsEphemeralBaseline: number
  readonly sha256MatchedVsEphemeralSameC: number
  readonly sha256Total: number
  readonly allSha256Match: boolean
  readonly mismatchedRecordings: readonly string[]
  readonly ephemeralLeakedPrefixDirs: number
  readonly pooledLeakedPrefixDirs: number
}

export interface RawSha256Comparison {
  readonly total: number
  readonly matched: number
  readonly allMatch: boolean
  readonly mismatches: readonly {
    readonly name: string
    readonly expected: string | null
    readonly actual: string | null
  }[]
}

export interface BenchOptions {
  readonly concurrencyLevels: readonly number[]
  readonly poolWinePrefixes?: boolean | undefined
  readonly verifyDeterminism?: boolean | undefined
  readonly recordingsDir?: string | undefined
  readonly tilesDir?: string | undefined
  readonly workDir?: string | undefined
  readonly jsonOutPath?: string | undefined
  readonly skipTs?: boolean | undefined
  readonly skipWine?: boolean | undefined
  readonly recordingFilter?: readonly string[] | undefined
  readonly maxRetries?: number | undefined
  readonly help?: boolean | undefined
}

export interface BenchReport {
  readonly timestampIso: string
  readonly host: HostInfo
  readonly recordingCount: number
  readonly totalFrames: number
  readonly poolWinePrefixes: boolean
  readonly buildWarmupMs: number | null
  readonly ts: TsBenchmarkSummary | null
  readonly baselineParity: readonly BaselineParityCheck[] | null
  readonly wine: readonly ConcurrencyLevelReport[]
  readonly pooledComparison: readonly PooledComparisonRow[] | null
}

interface LoadedRecording {
  readonly name: string
  readonly frames: number
  readonly inputs: number
  readonly bundle: PlayRecordingBundle113c
  readonly committedRawSha256: string | null
}

interface PreparedScenario {
  readonly rec: LoadedRecording
  readonly d2sPath: string
  readonly scenarioPath: string
}

/** Parse `[d2host-113c] done: ...` timing line from `run-headless-oracle.sh` stdout. */
export function parseD2HostDoneLine(stdout: string): D2HostDoneMetrics | null {
  const match = D2HOST_DONE_RE.exec(stdout)
  if (match === null) return null
  const frames = Number.parseInt(match[1]!, 10)
  const seed = Number.parseInt(match[2]!, 10)
  const diff = Number.parseInt(match[3]!, 10)
  const initMs = Number.parseFloat(match[4]!)
  const simMs = Number.parseFloat(match[5]!)
  const totalMs = Number.parseFloat(match[6]!)
  const effectiveFps = Number.parseFloat(match[7]!)
  if (
    !Number.isFinite(frames) ||
    !Number.isFinite(seed) ||
    !Number.isFinite(diff) ||
    !Number.isFinite(initMs) ||
    !Number.isFinite(simMs) ||
    !Number.isFinite(totalMs) ||
    !Number.isFinite(effectiveFps)
  ) {
    return null
  }
  return { frames, seed, diff, initMs, simMs, totalMs, effectiveFps }
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function countLines(data: Buffer): number {
  let count = 0
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0x0a) count++
  }
  if (data.length > 0 && data[data.length - 1] !== 0x0a) count++
  return count
}

/** Compare candidate raw trace SHA-256 digests against an authoritative reference map. */
export function compareRawSha256Maps(
  recordingNames: readonly string[],
  expectedByName: ReadonlyMap<string, string>,
  actualByName: ReadonlyMap<string, string>,
): RawSha256Comparison {
  const mismatches: {
    readonly name: string
    readonly expected: string | null
    readonly actual: string | null
  }[] = []
  let matched = 0
  for (const name of recordingNames) {
    const expected = expectedByName.get(name) ?? null
    const actual = actualByName.get(name) ?? null
    if (expected !== null && actual !== null && expected.length > 0 && expected === actual) {
      matched++
    } else {
      mismatches.push({ name, expected, actual })
    }
  }
  return {
    total: recordingNames.length,
    matched,
    allMatch: recordingNames.length > 0 && mismatches.length === 0 && matched === recordingNames.length,
    mismatches,
  }
}

/** Format a concise wall-clock speedup and SHA-256 identity table for pooled vs ephemeral runs. */
export function formatPooledComparisonTable(rows: readonly PooledComparisonRow[]): string {
  const lines = [
    `${LOG} === Wine Prefix Pooling Comparison (Ephemeral vs Pooled) ===`,
    `${LOG} | c  | Ephemeral  | Pooled (incl seed) | Pool Seed | Pooled (excl seed) | Speedup (incl) | Speedup (excl) | SHA-256 vs Eph | Leaked |`,
    `${LOG} |----|------------|--------------------|-----------|--------------------|----------------|----------------|----------------|--------|`,
  ]
  for (const row of rows) {
    const minMatched = Math.min(
      row.sha256MatchedVsEphemeralBaseline,
      row.sha256MatchedVsEphemeralSameC,
    )
    lines.push(
      `${LOG} | ${String(row.concurrency).padEnd(2)} | ${formatSec(row.ephemeralWallMs).padStart(10)} | ${formatSec(row.pooledWallInclSeedMs).padStart(18)} | ${formatSec(row.poolSeedWallMs).padStart(9)} | ${formatSec(row.pooledWallExclSeedMs).padStart(18)} | ${(row.speedupInclSeed.toFixed(2) + 'x').padStart(14)} | ${(row.speedupExclSeed.toFixed(2) + 'x').padStart(14)} | ${(`${String(minMatched)}/${String(row.sha256Total)}`).padStart(14)} | ${String(row.ephemeralLeakedPrefixDirs + row.pooledLeakedPrefixDirs).padStart(6)} |`,
    )
  }
  return lines.join('\n')
}

function collectHostInfo(): HostInfo {
  const cpuList = cpus()
  const cpuModel = (cpuList[0]?.model ?? 'unknown').trim()
  const logicalCpus = cpuList.length
  const ramGiB = Math.round((totalmem() / (1024 * 1024 * 1024)) * 10) / 10
  const oracleRoot = resolveOracleRoot()
  const wineBin = join(oracleRoot, 'wine/root/usr/lib/x86_64-linux-gnu/wine/wine')
  let wineVersion = 'unavailable'
  if (existsSync(wineBin)) {
    const res = spawnSync(wineBin, ['--version'], { encoding: 'utf8', timeout: 10_000 })
    if (res.status === 0 && typeof res.stdout === 'string' && res.stdout.trim().length > 0) {
      wineVersion = res.stdout.trim()
    }
  }
  return {
    cpuModel,
    logicalCpus,
    ramGiB,
    platform: platform(),
    arch: arch(),
    nodeVersion: process.version,
    wineVersion,
  }
}

function warmupOracleBinaries(): number {
  const oracleRoot = resolveOracleRoot()
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? process.env.ORACLE_BUILD
      : join(oracleRoot, 'build')
  const t0 = performance.now()
  for (const script of [HOOK_BUILD_SCRIPT, HEADLESS_BUILD_SCRIPT]) {
    const res = spawnSync('bash', [script, buildDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (res.status !== 0) {
      throw new Error(
        `Oracle build warmup failed for ${script} (rc=${String(res.status)}):\n${res.stderr}`,
      )
    }
  }
  return performance.now() - t0
}

function loadManifestRecordings(
  recordingsDir: string,
  filter?: readonly string[] | undefined,
): LoadedRecording[] {
  const manifestPath = join(recordingsDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing recordings manifest: ${manifestPath}`)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PlayRecordingManifest
  const filterSet = filter !== undefined && filter.length > 0 ? new Set(filter) : null
  const out: LoadedRecording[] = []
  for (const entry of manifest.recordings) {
    if (filterSet !== null && !filterSet.has(entry.name)) continue
    const bundlePath = join(recordingsDir, `${entry.name}.d2play.json`)
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
    const gzPath = join(recordingsDir, `${entry.name}.dll-trace.ndjson.gz`)
    let committedRawSha256: string | null = null
    if (existsSync(gzPath)) {
      committedRawSha256 = sha256Hex(gunzipSync(readFileSync(gzPath)))
    }
    out.push({
      name: entry.name,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      bundle,
      committedRawSha256,
    })
  }
  if (filterSet !== null) {
    const found = new Set(out.map((r) => r.name))
    const missing = [...filterSet].filter((name) => !found.has(name))
    if (missing.length > 0) {
      throw new Error(`Unknown recording(s) requested: ${missing.join(', ')}`)
    }
  }
  if (out.length === 0) {
    throw new Error(`No recordings selected from ${manifestPath}`)
  }
  return out
}

interface SpawnCapture {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<SpawnCapture> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, [...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk)
    })
    child.on('error', (err) => {
      rejectPromise(err)
    })
    child.on('close', (code, signal) => {
      resolvePromise({
        code,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      })
    })
  })
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number, workerIdx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(concurrency, items.length)
  const runners: Promise<void>[] = []
  for (let w = 0; w < workerCount; w++) {
    const workerIdx = w
    runners.push(
      (async () => {
        while (true) {
          const idx = nextIndex++
          if (idx >= items.length) break
          results[idx] = await worker(items[idx]!, idx, workerIdx)
        }
      })(),
    )
  }
  await Promise.all(runners)
  return results
}

function runWineOne(
  prepared: PreparedScenario,
  traceOutDir: string,
  pfxTmpDir: string,
  maxRetries: number,
  keepRawText: boolean,
  oraclePrefix?: string | undefined,
): Promise<{ readonly result: WineRunResult; readonly rawText: string | null }> {
  return (async () => {
    const rec = prepared.rec
    const maxAttempts = Math.max(1, maxRetries + 1)
    let attempts = 0
    let lastError: string | null = null
    let lastWrapperWallMs = 0

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt
      const rawTracePath = join(traceOutDir, `${rec.name}.attempt${attempt}.ndjson`)
      const workDirPath = `${rawTracePath}.d`
      const env = buildHeadlessOracleEnv(process.env, {
        oraclePrefix: oraclePrefix ?? '',
        tmpDir: pfxTmpDir,
      })
      const t0 = performance.now()
      try {
        const proc = await spawnAsync(
          'bash',
          [RUN_HEADLESS_SCRIPT, prepared.scenarioPath, rawTracePath],
          REPO_ROOT,
          env,
        )
        lastWrapperWallMs = performance.now() - t0
        if (proc.code !== 0 || !existsSync(rawTracePath)) {
          lastError = `rc=${String(proc.code)} signal=${String(proc.signal)}: ${proc.stderr.trim().slice(-600)}`
          continue
        }
        const hostMetrics = parseD2HostDoneLine(proc.stdout)
        if (hostMetrics === null) {
          lastError = `Missing [d2host-113c] done line in stdout: ${proc.stdout.trim().slice(-400)}`
          continue
        }
        const rawBytes = readFileSync(rawTracePath)
        const rawSha256 = sha256Hex(rawBytes)
        const rawLines = countLines(rawBytes)
        const rawText = keepRawText ? rawBytes.toString('utf8') : null
        const wrapperOverheadMs = lastWrapperWallMs - hostMetrics.totalMs
        const matchesCommittedTrace =
          rec.committedRawSha256 === null ? null : rawSha256 === rec.committedRawSha256

        return {
          result: {
            name: rec.name,
            frames: rec.frames,
            inputs: rec.inputs,
            ok: true,
            attempts,
            retries: attempts - 1,
            wrapperWallMs: lastWrapperWallMs,
            wrapperOverheadMs,
            hostMetrics,
            rawBytes: rawBytes.length,
            rawLines,
            rawSha256,
            matchesSerialSha256: null,
            matchesCommittedTrace,
            error: null,
          },
          rawText,
        }
      } finally {
        rmSync(rawTracePath, { force: true })
        rmSync(workDirPath, { recursive: true, force: true })
      }
    }

    return {
      result: {
        name: rec.name,
        frames: rec.frames,
        inputs: rec.inputs,
        ok: false,
        attempts,
        retries: attempts - 1,
        wrapperWallMs: lastWrapperWallMs,
        wrapperOverheadMs: null,
        hostMetrics: null,
        rawBytes: 0,
        rawLines: 0,
        rawSha256: null,
        matchesSerialSha256: false,
        matchesCommittedTrace: null,
        error: lastError ?? 'unknown Wine failure',
      },
      rawText: null,
    }
  })()
}

function formatMs(ms: number): string {
  return `${ms.toFixed(1)} ms`
}

function formatSec(ms: number): string {
  return `${(ms / 1000).toFixed(2)} s`
}

export async function runBenchmark(options: BenchOptions): Promise<BenchReport> {
  const recordingsDir = resolve(options.recordingsDir ?? DEFAULT_RECORDINGS_DIR)
  const tilesDir = resolve(options.tilesDir ?? DEFAULT_TILES_DIR)
  const maxRetries = options.maxRetries ?? 0
  const host = collectHostInfo()
  const recordings = loadManifestRecordings(recordingsDir, options.recordingFilter)
  const totalFrames = recordings.reduce((acc, r) => acc + r.frames, 0)

  console.log(
    `${LOG} Host: ${host.cpuModel} | ${host.logicalCpus} logical CPUs | ${host.ramGiB} GiB RAM | ${host.platform}/${host.arch} | Node ${host.nodeVersion} | ${host.wineVersion}`,
  )
  console.log(`${LOG} Dataset: ${recordings.length} recordings, ${totalFrames} total frames`)

  let mapService: Awaited<ReturnType<typeof loadMapServiceFromDir>> | null = null
  let mapLoadMs = 0
  const ensureMapService = async (): Promise<
    Awaited<ReturnType<typeof loadMapServiceFromDir>>
  > => {
    if (mapService !== null) return mapService
    if (!existsSync(join(tilesDir, 'index.json'))) {
      throw new Error(`Missing packed tiles at ${tilesDir}`)
    }
    const t0 = performance.now()
    const loaded = await loadMapServiceFromDir(tilesDir)
    mapLoadMs = performance.now() - t0
    if (loaded.getDrlgBundleData() === null) {
      throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
    }
    mapService = loaded
    return loaded
  }

  // Stage 1: TS kernel replay benchmark.
  let tsSummary: TsBenchmarkSummary | null = null
  if (options.skipTs !== true) {
    const ms = await ensureMapService()
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(ms),
    )
    console.log(`${LOG} TS map/DRLG bundle load: ${formatMs(mapLoadMs)}`)
    const tsResults: TsRecordingResult[] = []
    let totalTsWallMs = 0
    let totalFramesStepped = 0
    let mismatchCount = 0

    for (const rec of recordings) {
      const t0 = performance.now()
      const res = replayPlayRecording113c(rec.bundle, { resolveAreaBootstrap })
      const wallMs = performance.now() - t0
      const effectiveFps = wallMs > 0 ? (res.framesStepped * 1000) / wallMs : 0
      totalTsWallMs += wallMs
      totalFramesStepped += res.framesStepped
      if (res.firstMismatch !== null) mismatchCount++
      tsResults.push({
        name: rec.name,
        frames: rec.frames,
        framesStepped: res.framesStepped,
        inputs: rec.inputs,
        wallMs,
        effectiveFps,
        s2cPacketsActual: res.s2cPacketsActual,
        s2cBytesCompared: res.s2cBytesCompared,
        firstMismatch: res.firstMismatch,
      })
      console.log(
        `${LOG}   TS  ${rec.name.padEnd(15)} frames=${String(rec.frames).padStart(4)} wall=${wallMs.toFixed(1).padStart(7)}ms fps=${effectiveFps.toFixed(0).padStart(6)} mismatch=${res.firstMismatch === null ? '0' : 'FAIL'}`,
      )
    }

    const aggregateFps = totalTsWallMs > 0 ? (totalFramesStepped * 1000) / totalTsWallMs : 0
    tsSummary = {
      mapLoadMs,
      totalFrames,
      totalFramesStepped,
      totalWallMs: totalTsWallMs,
      aggregateFps,
      mismatchCount,
      recordings: tsResults,
    }
    console.log(
      `${LOG} TS total: ${formatSec(totalTsWallMs)} (${totalFramesStepped} stepped frames, ${aggregateFps.toFixed(1)} fps, mismatches=${mismatchCount})`,
    )
  }

  // Stage 2: Headless Wine concurrency benchmark.
  const poolWinePrefixes = options.poolWinePrefixes === true
  let buildWarmupMs: number | null = null
  const wineReports: ConcurrencyLevelReport[] = []
  const pooledComparisonRows: PooledComparisonRow[] = []
  let baselineParity: BaselineParityCheck[] | null = null

  if (options.skipWine !== true && options.concurrencyLevels.length > 0) {
    if (poolWinePrefixes) {
      assertNoOraclePrefixConflict()
    }
    buildWarmupMs = warmupOracleBinaries()
    console.log(`${LOG} Oracle binary build check/warmup: ${formatMs(buildWarmupMs)}`)

    const scratchParent =
      options.workDir !== undefined
        ? resolve(options.workDir)
        : process.env.TMPDIR !== undefined && process.env.TMPDIR.length > 0
          ? resolve(process.env.TMPDIR)
          : join(homedir(), '.cache', 'd2oracle-runs')
    mkdirSync(scratchParent, { recursive: true })
    const runWorkDir = mkdtempSync(join(scratchParent, 'k7-bench-'))
    const scenariosDir = join(runWorkDir, 'scenarios')
    mkdirSync(scenariosDir, { recursive: true })

    try {
      const preparedScenarios: PreparedScenario[] = recordings.map((rec) => {
        const d2sPath = join(scenariosDir, `${rec.name}.d2s`)
        const scenarioPath = join(scenariosDir, `${rec.name}.json`)
        writeFileSync(d2sPath, playRecordingBase64ToBytes(rec.bundle.d2sBase64))
        writeFileSync(
          scenarioPath,
          `${JSON.stringify(buildOracleScenarioJson(rec.bundle, rec.name, d2sPath), null, 2)}\n`,
        )
        return { rec, d2sPath, scenarioPath }
      })

      const recordingNames = recordings.map((r) => r.name)
      const serialShaByName = new Map<string, string>()
      const ephemeralReportByC = new Map<number, ConcurrencyLevelReport>()
      const ephemeralShaByC = new Map<number, Map<string, string>>()
      const baselineRawTraces = new Map<string, string>()
      let serialBatchWallMs: number | null = null

      const runPlan: readonly { readonly mode: WinePrefixMode; readonly concurrency: number }[] =
        poolWinePrefixes
          ? options.concurrencyLevels.flatMap((concurrency) => [
              { mode: 'ephemeral' as const, concurrency },
              { mode: 'pooled' as const, concurrency },
            ])
          : options.concurrencyLevels.map((concurrency) => ({
              mode: 'ephemeral' as const,
              concurrency,
            }))

      for (let planIdx = 0; planIdx < runPlan.length; planIdx++) {
        const { mode: prefixMode, concurrency } = runPlan[planIdx]!
        const isBaselineLevel = planIdx === 0
        const levelTraceDir = join(runWorkDir, `traces-${prefixMode}-n${concurrency}`)
        const levelPfxDir = join(runWorkDir, `pfx-${prefixMode}-n${concurrency}`)
        mkdirSync(levelTraceDir, { recursive: true })
        mkdirSync(levelPfxDir, { recursive: true })

        console.log(
          `${LOG} Running headless Wine benchmark [${prefixMode}] at concurrency N=${concurrency}...`,
        )
        let poolSeedWallMs = 0
        let batchWallExclSeedMs = 0
        let rawOutputs: { readonly result: WineRunResult; readonly rawText: string | null }[]
        const batchT0 = performance.now()

        if (prefixMode === 'pooled') {
          const workerCount = Math.min(concurrency, preparedScenarios.length)
          let pool: WinePrefixPool | null = null
          try {
            pool = await createWinePrefixPool({ size: workerCount, parentDir: levelPfxDir })
            poolSeedWallMs = pool.seedWallMs
            const execT0 = performance.now()
            const activePool = pool
            rawOutputs = await runPool(preparedScenarios, concurrency, (prep, _idx, workerIdx) =>
              activePool.withWorkerPrefix(workerIdx, (workerPrefix) =>
                runWineOne(
                  prep,
                  levelTraceDir,
                  levelPfxDir,
                  maxRetries,
                  isBaselineLevel,
                  workerPrefix,
                ),
              ),
            )
            batchWallExclSeedMs = performance.now() - execT0
          } finally {
            pool?.dispose()
          }
        } else {
          rawOutputs = await runPool(preparedScenarios, concurrency, (prep) =>
            runWineOne(prep, levelTraceDir, levelPfxDir, maxRetries, isBaselineLevel),
          )
          batchWallExclSeedMs = performance.now() - batchT0
        }
        const batchWallMs = performance.now() - batchT0

        const leakedPrefixDirs = countLeakedPrefixDirs(levelPfxDir)
        rmSync(levelTraceDir, { recursive: true, force: true })
        rmSync(levelPfxDir, { recursive: true, force: true })

        const levelShaByName = new Map<string, string>()
        for (const item of rawOutputs) {
          if (item.result.ok && item.result.rawSha256 !== null) {
            levelShaByName.set(item.result.name, item.result.rawSha256)
          }
        }

        if (isBaselineLevel) {
          serialBatchWallMs = batchWallMs
          for (const item of rawOutputs) {
            if (item.result.ok && item.result.rawSha256 !== null) {
              serialShaByName.set(item.result.name, item.result.rawSha256)
            }
            if (item.rawText !== null) {
              baselineRawTraces.set(item.result.name, item.rawText)
            }
          }
        }

        const finalizedRuns: WineRunResult[] = rawOutputs.map((item) => {
          const r = item.result
          const baselineSha = serialShaByName.get(r.name)
          const matchesSerialSha256 =
            !r.ok || r.rawSha256 === null
              ? false
              : isBaselineLevel
                ? true
                : baselineSha !== undefined && r.rawSha256 === baselineSha
          return { ...r, matchesSerialSha256 }
        })

        let failures = 0
        let totalRetries = 0
        let sumWrapperWallMs = 0
        let sumHostTotalMs = 0
        let sumHostInitMs = 0
        let sumHostSimMs = 0
        let sumWrapperOverheadMs = 0
        let okCount = 0
        let byteIdentityMatched = 0
        let byteIdentityChecked = 0

        for (const r of finalizedRuns) {
          totalRetries += r.retries
          if (!r.ok) {
            failures++
            console.error(`${LOG}   FAIL [${prefixMode}] N=${concurrency} ${r.name}: ${r.error}`)
            continue
          }
          okCount++
          sumWrapperWallMs += r.wrapperWallMs
          if (r.hostMetrics !== null) {
            sumHostTotalMs += r.hostMetrics.totalMs
            sumHostInitMs += r.hostMetrics.initMs
            sumHostSimMs += r.hostMetrics.simMs
          }
          if (r.wrapperOverheadMs !== null) {
            sumWrapperOverheadMs += r.wrapperOverheadMs
          }
          if (r.matchesSerialSha256 !== null) {
            byteIdentityChecked++
            if (r.matchesSerialSha256) byteIdentityMatched++
          }
          if (isBaselineLevel || (prefixMode === 'pooled' && r.matchesSerialSha256 === false)) {
            const hm = r.hostMetrics!
            console.log(
              `${LOG}   WINE [${prefixMode}] N=${concurrency} ${r.name.padEnd(15)} frames=${String(r.frames).padStart(4)} init=${hm.initMs.toFixed(1).padStart(6)}ms sim=${hm.simMs.toFixed(1).padStart(6)}ms host=${hm.totalMs.toFixed(1).padStart(6)}ms fps=${hm.effectiveFps.toFixed(0).padStart(5)} wrap=${r.wrapperWallMs.toFixed(0).padStart(5)}ms sha256=${r.rawSha256!.slice(0, 12)}${r.matchesSerialSha256 === false ? ' MISMATCH' : ''}`,
            )
          }
        }

        const sameCEphemeral = prefixMode === 'pooled' ? ephemeralReportByC.get(concurrency) : undefined
        const speedupVsSerial =
          serialBatchWallMs !== null && batchWallMs > 0 ? serialBatchWallMs / batchWallMs : null
        const speedupVsEphemeralSameConcurrency =
          sameCEphemeral !== undefined && batchWallMs > 0
            ? sameCEphemeral.batchWallMs / batchWallMs
            : null
        const speedupVsEphemeralSameConcurrencyExclSeed =
          sameCEphemeral !== undefined && batchWallExclSeedMs > 0
            ? sameCEphemeral.batchWallMs / batchWallExclSeedMs
            : null
        const aggregateFps = batchWallMs > 0 ? (totalFrames * 1000) / batchWallMs : 0
        const byteIdentityAllMatch =
          failures === 0 &&
          byteIdentityChecked === finalizedRuns.length &&
          byteIdentityMatched === finalizedRuns.length

        const report: ConcurrencyLevelReport = {
          prefixMode,
          concurrency,
          recordingCount: finalizedRuns.length,
          totalFrames,
          poolSeedWallMs,
          batchWallMs,
          batchWallExclSeedMs,
          speedupVsSerial,
          speedupVsEphemeralSameConcurrency,
          speedupVsEphemeralSameConcurrencyExclSeed,
          aggregateFps,
          sumWrapperWallMs,
          sumHostTotalMs,
          sumHostInitMs,
          sumHostSimMs,
          meanWrapperWallMs: okCount > 0 ? sumWrapperWallMs / okCount : 0,
          meanHostInitMs: okCount > 0 ? sumHostInitMs / okCount : 0,
          meanHostSimMs: okCount > 0 ? sumHostSimMs / okCount : 0,
          meanHostTotalMs: okCount > 0 ? sumHostTotalMs / okCount : 0,
          meanWrapperOverheadMs: okCount > 0 ? sumWrapperOverheadMs / okCount : 0,
          failures,
          totalRetries,
          byteIdentityMatched,
          byteIdentityChecked,
          byteIdentityAllMatch,
          leakedPrefixDirs,
          recordings: finalizedRuns,
        }
        wineReports.push(report)

        if (prefixMode === 'ephemeral') {
          ephemeralReportByC.set(concurrency, report)
          ephemeralShaByC.set(concurrency, levelShaByName)
        } else if (sameCEphemeral !== undefined) {
          const vsBaseline = compareRawSha256Maps(recordingNames, serialShaByName, levelShaByName)
          const vsSameC = compareRawSha256Maps(
            recordingNames,
            ephemeralShaByC.get(concurrency) ?? serialShaByName,
            levelShaByName,
          )
          const mismatchNames = [
            ...new Set([
              ...vsBaseline.mismatches.map((m) => m.name),
              ...vsSameC.mismatches.map((m) => m.name),
            ]),
          ]
          pooledComparisonRows.push({
            concurrency,
            ephemeralWallMs: sameCEphemeral.batchWallMs,
            pooledWallInclSeedMs: batchWallMs,
            pooledWallExclSeedMs: batchWallExclSeedMs,
            poolSeedWallMs,
            speedupInclSeed: speedupVsEphemeralSameConcurrency ?? 0,
            speedupExclSeed: speedupVsEphemeralSameConcurrencyExclSeed ?? 0,
            sha256MatchedVsEphemeralBaseline: vsBaseline.matched,
            sha256MatchedVsEphemeralSameC: vsSameC.matched,
            sha256Total: recordingNames.length,
            allSha256Match: vsBaseline.allMatch && vsSameC.allMatch,
            mismatchedRecordings: mismatchNames,
            ephemeralLeakedPrefixDirs: sameCEphemeral.leakedPrefixDirs,
            pooledLeakedPrefixDirs: leakedPrefixDirs,
          })
        }

        const poolInfo =
          prefixMode === 'pooled'
            ? ` seed=${formatSec(poolSeedWallMs)} exec=${formatSec(batchWallExclSeedMs)} vs_eph=${speedupVsEphemeralSameConcurrency === null ? 'n/a' : `${speedupVsEphemeralSameConcurrency.toFixed(2)}x`}(excl=${speedupVsEphemeralSameConcurrencyExclSeed === null ? 'n/a' : `${speedupVsEphemeralSameConcurrencyExclSeed.toFixed(2)}x`})`
            : ''
        console.log(
          `${LOG} [${prefixMode}] N=${concurrency} summary: wall=${formatSec(batchWallMs)}${poolInfo} speedup=${speedupVsSerial === null ? 'n/a' : `${speedupVsSerial.toFixed(2)}x`} agg_fps=${aggregateFps.toFixed(1)} mean_wrap=${formatMs(report.meanWrapperWallMs)} mean_ovh=${formatMs(report.meanWrapperOverheadMs)} failures=${failures} retries=${totalRetries} sha256=${byteIdentityMatched}/${byteIdentityChecked} leaked_pfx=${leakedPrefixDirs}`,
        )

        // Post-baseline parity verification (outside timed concurrency batch).
        if (isBaselineLevel && baselineRawTraces.size > 0) {
          console.log(
            `${LOG} Verifying S2C packet & unit-state parity on fresh N=${concurrency} DLL traces...`,
          )
          const ms = await ensureMapService()
          const resolveAreaBootstrap = createAreaBootstrapResolver(
            createMapServiceAreaLevelSource(ms),
          )
          const parityChecks: BaselineParityCheck[] = []
          for (const rec of recordings) {
            const rawText = baselineRawTraces.get(rec.name)
            if (rawText === undefined) continue
            const cmp = compareOracleWithRecording(rawText, rec.bundle.d2cap, rec.frames, {
              expectedQueue0: oracleQueue0InputsFromScenario(rec.bundle.scenario),
            })
            const strictViolations = strictLockstepViolations(cmp)
            if (strictViolations.length > 0) {
              throw new Error(
                `Real DLL lockstep rejected for ${rec.name}: ${strictViolations.join('; ')}`,
              )
            }
            const probe = createUnitStateProbe(rawText)
            replayPlayRecording113c(rec.bundle, {
              resolveAreaBootstrap,
              onBeforeReplay: probe.onBeforeReplay,
              onFrame: probe.onFrame,
              onAfterReplay: probe.onAfterReplay,
            })
            const stateDiv = probe.finish()
            parityChecks.push({
              name: rec.name,
              framesCompared: cmp.framesCompared,
              matchingFrames: cmp.matchingFrames,
              s2cFirstDivergenceFrame:
                cmp.firstDivergence === null ? null : cmp.firstDivergence.frame,
              unitStateFirstDivergenceFrame: stateDiv === null ? null : stateDiv.frame,
            })
          }
          baselineRawTraces.clear()
          baselineParity = parityChecks
          const s2cDivs = parityChecks.filter((p) => p.s2cFirstDivergenceFrame !== null).length
          const stateDivs = parityChecks.filter(
            (p) => p.unitStateFirstDivergenceFrame !== null,
          ).length
          console.log(
            `${LOG} Baseline parity verification: ${parityChecks.length}/${recordings.length} checked, S2C divergences=${s2cDivs}, unit-state divergences=${stateDivs}`,
          )
        }
      }
      if (pooledComparisonRows.length > 0) {
        console.log(formatPooledComparisonTable(pooledComparisonRows))
      }
    } finally {
      rmSync(runWorkDir, { recursive: true, force: true })
    }
  }

  const report: BenchReport = {
    timestampIso: new Date().toISOString(),
    host,
    recordingCount: recordings.length,
    totalFrames,
    poolWinePrefixes,
    buildWarmupMs,
    ts: tsSummary,
    baselineParity,
    wine: wineReports,
    pooledComparison: pooledComparisonRows.length > 0 ? pooledComparisonRows : null,
  }

  if (options.jsonOutPath !== undefined) {
    const outPath = resolve(options.jsonOutPath)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`${LOG} Wrote JSON report to ${outPath}`)
  }

  return report
}

function parseConcurrencyCsv(raw: string): number[] {
  if (raw.trim().length === 0) {
    throw new Error('--concurrency requires a comma-separated list of positive integers')
  }
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.some((s) => s.length === 0)) {
    throw new Error(`--concurrency contains an empty token in ${JSON.stringify(raw)}`)
  }
  const nums: number[] = []
  const seen = new Set<number>()
  for (const p of parts) {
    if (p === '0') throw new Error(`Concurrency out of range (1..64): ${p}`)
    if (!/^[1-9]\d*$/.test(p)) throw new Error(`Invalid concurrency value: ${p}`)
    const n = Number.parseInt(p, 10)
    if (n <= 0 || n > 64) throw new Error(`Concurrency out of range (1..64): ${p}`)
    if (seen.has(n)) throw new Error(`Duplicate concurrency value: ${p}`)
    seen.add(n)
    nums.push(n)
  }
  return nums
}

export const BENCH_HEADLESS_ORACLE_USAGE = [
  'Usage: npx tsx tools/oracle/bench-headless-oracle.ts [options]',
  '',
  'Options:',
  '  --concurrency <csv>       Comma-separated worker counts (default: 1,2,4,8)',
  '  --pool-wine-prefixes      Compare pooled worker-exclusive prefixes against fresh ephemeral',
  '                            prefixes at every concurrency level with raw SHA-256 verification',
  '  --verify-determinism      Explicitly enforce raw SHA-256 determinism verification (always on)',
  '  --json <path>             Write structured JSON benchmark report to <path>',
  '  --dir <path>              Recordings directory (default: tests/fixtures/oracle/play/recordings)',
  '  --tiles <path>            Packed tiles directory (default: public/act-packs/tiles)',
  '  --work-dir <path>         Scratch root for scenarios and temporary Wine prefixes',
  '  --recordings <csv>        Run only the specified recording names',
  '  --max-retries <n>         Retry failed Wine invocations up to <n> times (default: 0)',
  '  --skip-ts                 Skip Stage 1 TS kernel replay benchmark',
  '  --skip-wine               Skip Stage 2 headless Wine benchmark',
  '  --help, -h                Show this help text and exit',
].join('\n')

export function parseBenchCli(argv: readonly string[]): BenchOptions {
  let concurrencyLevels: number[] = [1, 2, 4, 8]
  let poolWinePrefixes = false
  let verifyDeterminism = false
  let recordingsDir: string | undefined
  let tilesDir: string | undefined
  let workDir: string | undefined
  let jsonOutPath: string | undefined
  let skipTs = false
  let skipWine = false
  let recordingFilter: string[] | undefined
  let maxRetries = 0
  let help = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) throw new Error(`${flag} requires a value`)
      return v
    }
    const nonEmptyPath = (flag: string): string => {
      const v = value(flag)
      if (v.trim().length === 0) throw new Error(`${flag} requires a non-empty value`)
      return v
    }
    if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--concurrency') {
      concurrencyLevels = parseConcurrencyCsv(value(arg))
    } else if (arg === '--pool-wine-prefixes') {
      poolWinePrefixes = true
      verifyDeterminism = true
    } else if (arg === '--verify-determinism') {
      verifyDeterminism = true
    } else if (arg === '--json') {
      jsonOutPath = nonEmptyPath(arg)
    } else if (arg === '--dir') {
      recordingsDir = nonEmptyPath(arg)
    } else if (arg === '--tiles') {
      tilesDir = nonEmptyPath(arg)
    } else if (arg === '--work-dir') {
      workDir = nonEmptyPath(arg)
    } else if (arg === '--recordings') {
      const rawRecs = value(arg)
      if (rawRecs.trim().length === 0) {
        throw new Error('--recordings requires at least one non-empty recording name')
      }
      const recParts = rawRecs.split(',').map((s) => s.trim())
      if (recParts.some((s) => s.length === 0)) {
        throw new Error(`--recordings contains an empty token in ${JSON.stringify(rawRecs)}`)
      }
      recordingFilter = recParts
    } else if (arg === '--max-retries') {
      const raw = value(arg)
      if (!/^\d+$/.test(raw)) throw new Error(`Invalid --max-retries value: ${raw}`)
      maxRetries = Number.parseInt(raw, 10)
    } else if (arg === '--skip-ts') {
      skipTs = true
    } else if (arg === '--skip-wine') {
      skipWine = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return {
    concurrencyLevels,
    poolWinePrefixes,
    verifyDeterminism,
    recordingsDir,
    tilesDir,
    workDir,
    jsonOutPath,
    skipTs,
    skipWine,
    recordingFilter,
    maxRetries,
    ...(help ? { help: true } : {}),
  }
}

export function hasBenchmarkErrors(report: BenchReport): string[] {
  const errors: string[] = []
  if (report.ts !== null && report.ts.mismatchCount > 0) {
    errors.push(`TS replay had ${report.ts.mismatchCount} S2C mismatch(es)`)
  }
  if (report.baselineParity !== null) {
    for (const p of report.baselineParity) {
      if (p.s2cFirstDivergenceFrame !== null) {
        errors.push(`Baseline S2C divergence on ${p.name} at F${p.s2cFirstDivergenceFrame}`)
      }
      if (p.unitStateFirstDivergenceFrame !== null) {
        errors.push(
          `Baseline unit-state divergence on ${p.name} at F${p.unitStateFirstDivergenceFrame}`,
        )
      }
    }
  }
  for (const level of report.wine) {
    const tag = `[${level.prefixMode}] N=${level.concurrency}`
    if (level.failures > 0) {
      errors.push(`Wine ${tag} had ${level.failures} failure(s)`)
    }
    if (!level.byteIdentityAllMatch) {
      errors.push(
        `Wine ${tag} raw SHA-256 byte-identity failed (${level.byteIdentityMatched}/${level.byteIdentityChecked})`,
      )
    }
    if (level.leakedPrefixDirs > 0) {
      errors.push(`Wine ${tag} leaked ${level.leakedPrefixDirs} Wine prefix dir(s)`)
    }
  }
  if (report.pooledComparison !== null) {
    for (const row of report.pooledComparison) {
      if (!row.allSha256Match) {
        errors.push(
          `Pooled vs ephemeral SHA-256 mismatch at N=${row.concurrency} (baseline=${row.sha256MatchedVsEphemeralBaseline}/${row.sha256Total}, sameC=${row.sha256MatchedVsEphemeralSameC}/${row.sha256Total}; diffs: ${row.mismatchedRecordings.join(', ')})`,
        )
      }
      if (row.ephemeralLeakedPrefixDirs > 0 || row.pooledLeakedPrefixDirs > 0) {
        errors.push(
          `Pooled comparison at N=${row.concurrency} leaked prefix dirs (ephemeral=${row.ephemeralLeakedPrefixDirs}, pooled=${row.pooledLeakedPrefixDirs})`,
        )
      }
    }
  }
  return errors
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const cliOpts = parseBenchCli(process.argv.slice(2))
  if (cliOpts.help === true) {
    console.log(BENCH_HEADLESS_ORACLE_USAGE)
    process.exit(0)
  }
  runBenchmark(cliOpts).then(
    (report) => {
      const errors = hasBenchmarkErrors(report)
      if (errors.length > 0) {
        for (const msg of errors) console.error(`${LOG} ERROR: ${msg}`)
        process.exit(1)
      }
      console.log(`${LOG} PASS: all checks succeeded with 100% raw byte identity and 0 divergences.`)
      process.exit(0)
    },
    (err: unknown) => {
      console.error(`${LOG} FAIL:`, err instanceof Error ? err.message : err)
      process.exit(1)
    },
  )
}
