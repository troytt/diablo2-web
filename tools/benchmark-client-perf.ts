#!/usr/bin/env npx tsx
/**
 * Unified Client Performance Benchmark CLI (`tools/benchmark-client-perf.ts`).
 *
 * Measures three complementary layers against explicit optimization budgets and supports JSON
 * regression diffing (`--compare <baseline.json>`):
 *   - Suite A (`bundle`):  Production `dist/` & `dist/play.html` eager/lazy JS, worker, JSON, `.map`.
 *   - Suite B (`cpu`):     Deterministic Node CPU benchmarks (netproto `.d2cap` replay, Huffman,
 *                          packet tap, 80m/200p/150o/50g world tick, StatEngine, HudModel tiers,
 *                          D2Common pathfinding/raytrace/distance/spatial grid, isolated SP kernel).
 *   - Suite C (`browser`): Real Chrome WebGL2 + Canvas2D benchmarks over CDP (cold boot, SP Worker
 *                          vs in-thread live `rAF` A/B, 11 deterministic `renderFrame()` scenarios
 *                          incl. DPR 2x, rain+automap, HUD+loot beams, and 80m/200p VFX off/on,
 *                          plus sustained GC-forced JS heap leak check).
 *
 * Usage:
 *   npm run bench:client -- [--suite=all|bundle|cpu|browser] [--preset=quick|standard|full]
 *                           [--harness=v2|v3] [--mode=preview|dev]
 *                           [--url=http://127.0.0.1:8080/play.html]
 *                           [--gpu] [--headed] [--heap-seconds=60]
 *                           [--out=scratch/client-bench-latest.json]
 *                           [--md=scratch/client-bench-latest.md]
 *                           [--compare=path/to/baseline.json] [--warn-pct=10] [--fail-pct=20]
 *                           [--fail-on-regression]
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform, totalmem } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBrowserBenchmarks } from './perf/bench-browser-cdp.ts'
import { runBundleBenchmark } from './perf/bench-bundle.ts'
import { runCpuBenchmarks } from './perf/bench-cpu-node.ts'
import {
  PRESET_CONFIGS,
  buildScorecard,
  compareReports,
  formatMarkdownReport,
  round,
  type BenchmarkEnvInfo,
  type BenchmarkHarnessVersion,
  type BenchmarkPreset,
  type BenchmarkSuite,
  type BrowserGpuMode,
  type BrowserServeMode,
  type ClientBenchmarkReportV2,
} from './perf/benchmark-types.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '..')

interface CliOptions {
  readonly suite: BenchmarkSuite
  readonly preset: BenchmarkPreset
  readonly harness: BenchmarkHarnessVersion
  readonly mode: BrowserServeMode
  readonly gpuMode: BrowserGpuMode
  readonly headed: boolean
  readonly targetUrl?: string | undefined
  readonly distDir: string
  readonly heapSecondsOverride?: number | undefined
  readonly outPath: string
  readonly mdPath: string
  readonly comparePath?: string | undefined
  readonly warnPct: number
  readonly failPct: number
  readonly failOnRegression: boolean
  readonly help: boolean
}

function readArgValue(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith(prefix)) return a.slice(prefix.length)
    if (a === `--${name}` && i + 1 < argv.length) return argv[i + 1]
  }
  return undefined
}

function parseCli(argv: readonly string[]): CliOptions {
  const help = argv.includes('--help') || argv.includes('-h')
  const rawSuite = (readArgValue(argv, 'suite') ?? 'all').toLowerCase()
  if (rawSuite !== 'all' && rawSuite !== 'bundle' && rawSuite !== 'cpu' && rawSuite !== 'browser') {
    throw new Error(`Invalid --suite "${rawSuite}" (expected all|bundle|cpu|browser)`)
  }
  const rawPreset = (readArgValue(argv, 'preset') ?? 'standard').toLowerCase()
  if (rawPreset !== 'quick' && rawPreset !== 'standard' && rawPreset !== 'full') {
    throw new Error(`Invalid --preset "${rawPreset}" (expected quick|standard|full)`)
  }
  const rawHarness = (readArgValue(argv, 'harness') ?? 'v2').toLowerCase()
  if (rawHarness !== 'v2' && rawHarness !== 'v3') {
    throw new Error(`Invalid --harness "${rawHarness}" (expected v2|v3)`)
  }
  const rawMode = (readArgValue(argv, 'mode') ?? 'preview').toLowerCase()
  if (rawMode !== 'preview' && rawMode !== 'dev') {
    throw new Error(`Invalid --mode "${rawMode}" (expected preview|dev)`)
  }
  const rawHeap = readArgValue(argv, 'heap-seconds')
  const heapSecondsOverride = rawHeap !== undefined ? Number(rawHeap) : undefined
  if (heapSecondsOverride !== undefined && (!Number.isFinite(heapSecondsOverride) || heapSecondsOverride < 0)) {
    throw new Error(`Invalid --heap-seconds "${String(rawHeap)}"`)
  }
  const warnPct = Number(readArgValue(argv, 'warn-pct') ?? '10')
  const failPct = Number(readArgValue(argv, 'fail-pct') ?? '20')
  const outArg = readArgValue(argv, 'out')
  const mdArg = readArgValue(argv, 'md')
  const outPath = outArg ? resolve(outArg) : resolve(ROOT_DIR, 'scratch/client-bench-latest.json')
  const mdPath = mdArg ? resolve(mdArg) : outPath.replace(/\.json$/i, '.md')
  const compareArg = readArgValue(argv, 'compare')
  const targetUrl = readArgValue(argv, 'url')
  const distDir = resolve(readArgValue(argv, 'dist-dir') ?? resolve(ROOT_DIR, 'dist'))

  return {
    suite: rawSuite,
    preset: rawPreset,
    harness: rawHarness,
    mode: rawMode,
    gpuMode: argv.includes('--gpu') ? 'gpu' : 'swiftshader',
    headed: argv.includes('--headed'),
    ...(targetUrl !== undefined ? { targetUrl } : {}),
    distDir,
    ...(heapSecondsOverride !== undefined ? { heapSecondsOverride } : {}),
    outPath,
    mdPath: mdPath === outPath ? `${outPath}.md` : mdPath,
    ...(compareArg !== undefined ? { comparePath: resolve(compareArg) } : {}),
    warnPct: Number.isFinite(warnPct) ? warnPct : 10,
    failPct: Number.isFinite(failPct) ? failPct : 20,
    failOnRegression: argv.includes('--fail-on-regression'),
    help,
  }
}

function readGitInfo(rootDir: string): { readonly sha: string; readonly dirty: boolean } {
  try {
    const sha = execFileSync('git', ['-C', rootDir, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const status = execFileSync('git', ['-C', rootDir, 'status', '--short'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return { sha: sha || 'unknown', dirty: status.length > 0 }
  } catch {
    return { sha: 'unknown', dirty: false }
  }
}

function readEnvInfo(): BenchmarkEnvInfo {
  const cpuList = cpus()
  return {
    nodeVersion: process.version,
    platform: platform(),
    arch: arch(),
    cpuModel: cpuList[0]?.model?.trim() ?? 'unknown',
    cpuCores: cpuList.length,
    totalMemGB: round(totalmem() / (1024 ** 3), 1),
  }
}

function printHelp(): void {
  console.log(`Usage: npx tsx tools/benchmark-client-perf.ts [options]

Options:
  --suite=all|bundle|cpu|browser  Benchmark suites to run (default: all)
  --preset=quick|standard|full    Iteration & duration preset (default: standard)
  --harness=v2|v3                 Scenario harness fidelity (default: v2; v3 keeps 200 missiles
                                  alive in areaId=2, clears rain, uses handleMouseMove, and flushes
                                  HUD_DIRTY_VITALS via flushPendingHudSync)
  --mode=preview|dev              Serve production dist/ or Vite dev (default: preview)
  --url=<http://.../play.html>    Connect to an already-running play.html server
  --dist-dir=<path>               Production dist directory (default: ./dist)
  --gpu                           Use hardware WebGL2 instead of SwiftShader
  --headed                        Launch visible Chrome window
  --heap-seconds=<N>              Override sustained heap check duration (0 skips loop)
  --out=<file.json>               JSON report output path (default: scratch/client-bench-latest.json)
  --md=<file.md>                  Markdown report output path (default: <out>.md)
  --compare=<baseline.json>       Compare current run against a prior baseline JSON
  --warn-pct=<N>                  Regression warning threshold % (default: 10)
  --fail-pct=<N>                  Regression failure threshold % (default: 20)
  --fail-on-regression            Exit non-zero if any KPI regresses >= fail-pct
  -h, --help                      Show this help message`)
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }

  const presetCfg = PRESET_CONFIGS[opts.preset]
  const git = readGitInfo(ROOT_DIR)
  const env = readEnvInfo()

  const runBundle = opts.suite === 'all' || opts.suite === 'bundle'
  const runCpu = opts.suite === 'all' || opts.suite === 'cpu'
  const runBrowser = opts.suite === 'all' || opts.suite === 'browser'

  let bundle
  if (runBundle) {
    console.error(`[bench] Running Suite A (bundle: ${opts.distDir})...`)
    bundle = runBundleBenchmark(opts.distDir)
  }

  let cpu
  if (runCpu) {
    console.error(`[bench] Running Suite B (cpu, preset=${opts.preset}, harness=${opts.harness})...`)
    cpu = runCpuBenchmarks(ROOT_DIR, presetCfg, { harness: opts.harness })
  }

  let browser
  if (runBrowser) {
    console.error(`[bench] Running Suite C (browser, mode=${opts.mode}, gpu=${opts.gpuMode}, preset=${opts.preset}, harness=${opts.harness})...`)
    browser = await runBrowserBenchmarks({
      rootDir: ROOT_DIR,
      distDir: opts.distDir,
      mode: opts.mode,
      gpuMode: opts.gpuMode,
      headed: opts.headed,
      targetUrl: opts.targetUrl,
      preset: presetCfg,
      harness: opts.harness,
      heapSeconds: opts.heapSecondsOverride ?? presetCfg.heapSeconds,
      heapIntervalSec: presetCfg.heapIntervalSec,
      verbose: true,
    })
  }

  const partial = {
    ...(bundle !== undefined ? { bundle } : {}),
    ...(cpu !== undefined ? { cpu } : {}),
    ...(browser !== undefined ? { browser } : {}),
  }
  const report: ClientBenchmarkReportV2 = {
    schemaVersion: 2,
    ...(opts.harness !== 'v2' ? { harness: opts.harness } : {}),
    generatedAt: new Date().toISOString(),
    gitSha: git.sha,
    gitDirty: git.dirty,
    preset: opts.preset,
    mode: opts.mode,
    gpuMode: opts.gpuMode,
    env,
    ...partial,
    scorecard: buildScorecard(partial),
  }

  let comparison = null
  if (opts.comparePath !== undefined) {
    if (!existsSync(opts.comparePath)) {
      throw new Error(`Baseline file not found: ${opts.comparePath}`)
    }
    const baseline = JSON.parse(readFileSync(opts.comparePath, 'utf8')) as ClientBenchmarkReportV2
    comparison = compareReports(baseline, report, opts.warnPct, opts.failPct)
    if (comparison.harnessMismatch) {
      console.error(
        `[bench] WARNING: Harness mismatch (${comparison.baselineHarness ?? 'v2'} baseline vs ${comparison.currentHarness ?? 'v2'} current).`,
      )
    }
  }

  const markdown = formatMarkdownReport(report, comparison)
  mkdirSync(dirname(opts.outPath), { recursive: true })
  writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n')
  mkdirSync(dirname(opts.mdPath), { recursive: true })
  writeFileSync(opts.mdPath, markdown + '\n')

  console.log(markdown)
  console.error(`[bench] Wrote JSON: ${opts.outPath}`)
  console.error(`[bench] Wrote MD:   ${opts.mdPath}`)

  if (opts.failOnRegression && comparison !== null && comparison.regressions > 0) {
    throw new Error(`Detected ${comparison.regressions} KPI regression(s) >= ${opts.failPct}%`)
  }
}

main().catch((err: unknown) => {
  console.error('[bench] FAILED:', err)
  process.exit(1)
})
