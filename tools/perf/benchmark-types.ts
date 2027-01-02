/**
 * @file tools/perf/benchmark-types.ts
 * Shared schema, statistics helpers, target budgets, baseline regression comparison, and Markdown
 * scorecard renderer for the unified client performance benchmark (`tools/benchmark-client-perf.ts`).
 */

export type BenchmarkPreset = 'quick' | 'standard' | 'full'
export type BenchmarkSuite = 'all' | 'bundle' | 'cpu' | 'browser'
export type BrowserServeMode = 'preview' | 'dev'
export type BrowserGpuMode = 'swiftshader' | 'gpu'
export type BenchmarkHarnessVersion = 'v2' | 'v3'

export interface PresetConfig {
  readonly cpuScale: number
  readonly replayIters: number
  readonly kernelTicks: number
  readonly warmupFrames: number
  readonly measureFrames: number
  readonly liveWindowSec: number
  readonly heapSeconds: number
  readonly heapIntervalSec: number
}

export const PRESET_CONFIGS: Readonly<Record<BenchmarkPreset, PresetConfig>> = {
  quick: {
    cpuScale: 0.35,
    replayIters: 2,
    kernelTicks: 60,
    warmupFrames: 12,
    measureFrames: 40,
    liveWindowSec: 3,
    heapSeconds: 30,
    heapIntervalSec: 15,
  },
  standard: {
    cpuScale: 1.0,
    replayIters: 5,
    kernelTicks: 150,
    warmupFrames: 25,
    measureFrames: 100,
    liveWindowSec: 5,
    heapSeconds: 60,
    heapIntervalSec: 20,
  },
  full: {
    cpuScale: 2.0,
    replayIters: 10,
    kernelTicks: 300,
    warmupFrames: 40,
    measureFrames: 180,
    liveWindowSec: 8,
    heapSeconds: 180,
    heapIntervalSec: 30,
  },
}

export interface NumericStats {
  readonly count: number
  readonly avg: number
  readonly min: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly max: number
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return round(sorted[idx]!, 3)
}

export function round(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function summarize(values: readonly number[], digits = 3): NumericStats {
  if (values.length === 0) {
    return { count: 0, avg: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0 }
  }
  const sorted = [...values].sort((a, b) => a - b)
  let sum = 0
  for (let i = 0; i < sorted.length; i++) sum += sorted[i]!
  return {
    count: sorted.length,
    avg: round(sum / sorted.length, digits),
    min: round(sorted[0]!, digits),
    p50: round(percentile(sorted, 50), digits),
    p95: round(percentile(sorted, 95), digits),
    p99: round(percentile(sorted, 99), digits),
    max: round(sorted[sorted.length - 1]!, digits),
  }
}

export interface BundleChunkInfo {
  readonly file: string
  readonly rawKB: number
  readonly gzipKB: number
  readonly eager: boolean
}

export interface BundleBenchmarkResult {
  readonly distDir: string
  readonly eagerJsCount: number
  readonly eagerJsRawKB: number
  readonly eagerJsGzipKB: number
  readonly lazyJsCount: number
  readonly lazyJsRawKB: number
  readonly lazyJsGzipKB: number
  readonly totalDistJsRawKB: number
  readonly totalDistJsGzipKB: number
  readonly eagerKernelChunks: readonly string[]
  readonly workerChunk: { readonly file: string; readonly rawKB: number; readonly gzipKB: number } | null
  readonly bakedUiMetaJson: { readonly file: string; readonly rawKB: number; readonly gzipKB: number } | null
  readonly sourceMapCount: number
  readonly sourceMapTotalKB: number
  readonly topChunks: readonly BundleChunkInfo[]
}

export interface CpuOpResult {
  readonly id: string
  readonly category: 'netproto' | 'simulation' | 'hud' | 'pathfinding' | 'kernel'
  readonly label: string
  readonly iterations: number
  readonly batchSize: number
  readonly totalMs: number
  readonly avgMs: number
  readonly avgUs: number
  readonly opsPerSec: number
  readonly batchMs: NumericStats
  readonly heapDeltaKB: number | null
  readonly detail?: string | undefined
}

export interface CpuBenchmarkResult {
  readonly gcExposed: boolean
  readonly d2capFiles: number
  readonly d2capRecordsPerIter: number
  readonly operations: readonly CpuOpResult[]
}

export interface GlFrameCounters {
  readonly drawCalls: number
  readonly instancedDrawCalls: number
  readonly quadsSubmitted: number
  readonly bufferSubDataCalls: number
  readonly bufferSubDataKB: number
  readonly bufferDataCalls: number
  readonly texSubImage2DCalls: number
  readonly texImage2DCalls: number
  readonly bindTextureCalls: number
  readonly useProgramCalls: number
  readonly bindFramebufferCalls: number
  readonly getParameterCalls: number
  readonly readPixelsCalls: number
  readonly hudClearRects: number
  readonly hudGradients: number
  readonly hudDrawImages: number
  readonly hudFillTexts: number
}

export interface BrowserScenarioResult {
  readonly id: string
  readonly label: string
  readonly viewport: string
  readonly dpr: number
  readonly quality: 'high' | 'medium' | 'low'
  readonly skipped?: boolean | undefined
  readonly skipReason?: string | undefined
  readonly frames: number
  readonly jsFrameMs: NumericStats
  readonly equivalentJsFps: number
  readonly glPerFrame: GlFrameCounters
  readonly engineGetParameterTotal: number
  readonly engineReadPixelsTotal: number
  readonly cdpScriptMsPerFrame: number | null
  readonly cdpTaskMsPerFrame: number | null
  readonly note?: string | undefined
}

export interface BrowserLiveWindowResult {
  readonly id: string
  readonly label: string
  readonly isWorkerBacked: boolean
  readonly hasFullDrlg: boolean
  readonly elapsedMs: number
  readonly frames: number
  readonly rafMs: NumericStats
  readonly fps: number
  readonly avgDrawCalls: number
  readonly scriptMsTotal: number
  readonly taskMsTotal: number
  readonly layoutMsTotal: number
  readonly recalcStyleMsTotal: number
  readonly scriptMsPerSec: number
  readonly taskMsPerSec: number
  readonly longTaskCount: number
  readonly longTaskMaxMs: number
}

export interface BrowserBootResult {
  readonly url: string
  readonly domContentLoadedMs: number | null
  readonly readyMs: number
  readonly assetsReadyMs: number
  readonly eagerResourceCount: number
  readonly eagerJsCount: number
  readonly eagerJsDecodedKB: number
  readonly eagerKernelResources: readonly string[]
  readonly bakedUiMetaResources: readonly string[]
  readonly jsHeapBeforeSpMB: number | null
  readonly jsHeapAfterSpWorkerMB: number | null
  readonly spEnterWorkerMs: number
  readonly spEnterWorkerBacked: boolean
  readonly spEnterWorkerFullDrlg: boolean
  readonly spEnterInThreadMs: number | null
  readonly spEnterInThreadBacked: boolean | null
}

export interface HeapSample {
  readonly sec: number
  readonly usedMB: number | null
  readonly totalMB: number | null
  readonly tickCount: number | null
  readonly units: number | null
  readonly uncompressedOutbox: number | null
  readonly wireOutbox: number | null
  readonly protocolErrors: number
  readonly listenerErrors: number
}

export interface BrowserHeapResult {
  readonly durationSec: number
  readonly intervalSec: number
  readonly samples: readonly HeapSample[]
  readonly startMB: number | null
  readonly endMB: number | null
  readonly deltaMB: number | null
  readonly slopeMBPerMin: number | null
  readonly maxOutboxTotal: number
  readonly totalProtocolErrors: number
  readonly totalListenerErrors: number
}

export interface BrowserBenchmarkResult {
  readonly glRenderer: string
  readonly chromeVersion: string
  readonly maxTextureImageUnits?: number | undefined
  readonly maxTextureSize?: number | undefined
  readonly boot: BrowserBootResult
  readonly liveComparison: {
    readonly worker: BrowserLiveWindowResult
    readonly inThread: BrowserLiveWindowResult | null
  }
  readonly scenarios: readonly BrowserScenarioResult[]
  readonly heap: BrowserHeapResult
  readonly consoleErrors: readonly string[]
  readonly pageExceptions: readonly string[]
}

export type ScorecardStatus = 'pass' | 'warn' | 'fail' | 'info'

export interface ScorecardRow {
  readonly key: string
  readonly label: string
  readonly unit: string
  readonly value: number
  readonly target: number
  readonly warn: number
  readonly direction: 'lower' | 'higher'
  readonly status: ScorecardStatus
}

export interface BenchmarkEnvInfo {
  readonly nodeVersion: string
  readonly platform: string
  readonly arch: string
  readonly cpuModel: string
  readonly cpuCores: number
  readonly totalMemGB: number
}

export interface ClientBenchmarkReportV2 {
  readonly schemaVersion: 2
  readonly harness?: BenchmarkHarnessVersion | undefined
  readonly generatedAt: string
  readonly gitSha: string
  readonly gitDirty: boolean
  readonly preset: BenchmarkPreset
  readonly mode: BrowserServeMode
  readonly gpuMode: BrowserGpuMode
  readonly env: BenchmarkEnvInfo
  readonly bundle?: BundleBenchmarkResult | undefined
  readonly cpu?: CpuBenchmarkResult | undefined
  readonly browser?: BrowserBenchmarkResult | undefined
  readonly scorecard: readonly ScorecardRow[]
}

export interface ComparisonRow {
  readonly key: string
  readonly label: string
  readonly unit: string
  readonly baseline: number
  readonly current: number
  readonly delta: number
  readonly deltaPct: number
  readonly status: 'improved' | 'same' | 'warn' | 'regressed'
}

export interface ComparisonSummary {
  readonly baselineSha: string
  readonly currentSha: string
  readonly baselineHarness?: BenchmarkHarnessVersion | undefined
  readonly currentHarness?: BenchmarkHarnessVersion | undefined
  readonly harnessMismatch?: boolean | undefined
  readonly warnPct: number
  readonly failPct: number
  readonly rows: readonly ComparisonRow[]
  readonly regressions: number
  readonly warnings: number
  readonly improvements: number
}

interface BudgetSpec {
  readonly key: string
  readonly label: string
  readonly unit: string
  readonly target: number
  readonly warn: number
  readonly direction: 'lower' | 'higher'
}

export const KPI_BUDGETS: readonly BudgetSpec[] = [
  { key: 'bundle.eagerJsRawKB', label: 'Eager play.html JS (raw)', unit: 'kB', target: 10000, warn: 13000, direction: 'lower' },
  { key: 'bundle.eagerJsGzipKB', label: 'Eager play.html JS (gzip)', unit: 'kB', target: 2200, warn: 2900, direction: 'lower' },
  { key: 'bundle.eagerKernelCount', label: 'Eager kernel chunks', unit: 'count', target: 0, warn: 0, direction: 'lower' },
  { key: 'bundle.sourceMapCount', label: 'Emitted .map files', unit: 'count', target: 0, warn: 0, direction: 'lower' },
  { key: 'cpu.netproto_replay_24_d2cap.avgMs', label: 'Replay 24 .d2cap files', unit: 'ms', target: 180, warn: 350, direction: 'lower' },
  { key: 'cpu.netproto_huffman_decompress_into.avgUs', label: 'Huffman decompressInto', unit: 'us', target: 3, warn: 8, direction: 'lower' },
  { key: 'cpu.sim_world_heavy_combat_tick.p95Ms', label: 'World tick 80m/200p (P95)', unit: 'ms', target: 4.0, warn: 8.0, direction: 'lower' },
  { key: 'cpu.sim_stat_aggregate.avgUs', label: 'aggregateUnit (endgame)', unit: 'us', target: 50, warn: 150, direction: 'lower' },
  { key: 'cpu.sim_hud_sync_fast_path.avgUs', label: 'HudModel sync (clean fast)', unit: 'us', target: 20, warn: 80, direction: 'lower' },
  { key: 'cpu.sim_hud_sync_vitals_dirty.avgUs', label: 'HudModel sync (vitals)', unit: 'us', target: 100, warn: 300, direction: 'lower' },
  { key: 'cpu.sim_hud_sync_full_dirty.avgMs', label: 'HudModel sync (full)', unit: 'ms', target: 1.5, warn: 3.5, direction: 'lower' },
  { key: 'cpu.pathfind_d2common_obstructed.avgMs', label: 'D2Common obstructed pathfind', unit: 'ms', target: 0.5, warn: 1.5, direction: 'lower' },
  { key: 'cpu.spatial_grid_rebuild_query.avgUs', label: 'Spatial grid 200u rebuild+query', unit: 'us', target: 150, warn: 400, direction: 'lower' },
  { key: 'cpu.sim_kernel_sp_tick.p95Ms', label: 'SP kernel stepFrame (P95)', unit: 'ms', target: 8.0, warn: 20.0, direction: 'lower' },
  { key: 'browser.boot.readyMs', label: 'Cold boot to ready', unit: 'ms', target: 1500, warn: 3000, direction: 'lower' },
  { key: 'browser.boot.spEnterWorkerMs', label: 'Enter SP (worker)', unit: 'ms', target: 1500, warn: 3500, direction: 'lower' },
  { key: 'browser.boot.eagerKernelCount', label: 'Runtime eager kernel reqs', unit: 'count', target: 0, warn: 0, direction: 'lower' },
  { key: 'browser.live.worker.scriptMsPerSec', label: 'Live rAF worker JS CPU/s', unit: 'ms/s', target: 120, warn: 250, direction: 'lower' },
  { key: 'browser.live.worker.longTaskCount', label: 'Live rAF worker long tasks', unit: 'count', target: 0, warn: 1, direction: 'lower' },
  { key: 'browser.scene.town_1280x720_high.p95Ms', label: 'Town 1280x720 JS frame (P95)', unit: 'ms', target: 4.0, warn: 8.0, direction: 'lower' },
  { key: 'browser.scene.town_1280x720_high.draws', label: 'Town 1280x720 draw calls', unit: 'calls', target: 12, warn: 30, direction: 'lower' },
  { key: 'browser.scene.town_1280x720_dpr2.p95Ms', label: 'Town 1280x720 DPR2 JS (P95)', unit: 'ms', target: 6.0, warn: 12.0, direction: 'lower' },
  { key: 'browser.scene.town_rain_automap_walk.p95Ms', label: 'Rain+Automap+Walk JS (P95)', unit: 'ms', target: 6.0, warn: 12.0, direction: 'lower' },
  { key: 'browser.scene.hud_panels_loot_beams_static.p95Ms', label: 'HUD+LootBeams static (P95)', unit: 'ms', target: 5.0, warn: 10.0, direction: 'lower' },
  { key: 'browser.scene.hud_panels_loot_beams_hover.p95Ms', label: 'HUD+LootBeams hover (P95)', unit: 'ms', target: 6.0, warn: 12.0, direction: 'lower' },
  { key: 'browser.scene.heavy_combat_80m_200p_vfx_off.p95Ms', label: 'Combat 80m/200p VFX-off (P95)', unit: 'ms', target: 8.0, warn: 14.0, direction: 'lower' },
  { key: 'browser.scene.heavy_combat_80m_200p_vfx_off.draws', label: 'Combat 80m/200p VFX-off draws', unit: 'calls', target: 30, warn: 80, direction: 'lower' },
  { key: 'browser.scene.heavy_combat_80m_200p_vfx_on.p95Ms', label: 'Combat 80m/200p VFX-on (P95)', unit: 'ms', target: 12.0, warn: 16.67, direction: 'lower' },
  { key: 'browser.scene.heavy_combat_80m_200p_vfx_on.draws', label: 'Combat 80m/200p VFX-on draws', unit: 'calls', target: 60, warn: 150, direction: 'lower' },
  { key: 'browser.engineGetParameterTotal', label: 'Engine gl.getParameter calls', unit: 'count', target: 0, warn: 0, direction: 'lower' },
  { key: 'browser.engineReadPixelsTotal', label: 'Engine gl.readPixels calls', unit: 'count', target: 0, warn: 0, direction: 'lower' },
  { key: 'browser.heap.slopeMBPerMin', label: 'Sustained heap slope', unit: 'MB/min', target: 2.0, warn: 5.0, direction: 'lower' },
  { key: 'browser.heap.maxOutboxTotal', label: 'Bridge outbox max backlog', unit: 'pkts', target: 0, warn: 0, direction: 'lower' },
]

function extractMetricMap(
  report: Pick<ClientBenchmarkReportV2, 'bundle' | 'cpu' | 'browser'>,
): Map<string, number> {
  const map = new Map<string, number>()
  if (report.bundle) {
    map.set('bundle.eagerJsRawKB', report.bundle.eagerJsRawKB)
    map.set('bundle.eagerJsGzipKB', report.bundle.eagerJsGzipKB)
    map.set('bundle.eagerKernelCount', report.bundle.eagerKernelChunks.length)
    map.set('bundle.sourceMapCount', report.bundle.sourceMapCount)
  }
  if (report.cpu) {
    for (const op of report.cpu.operations) {
      map.set(`cpu.${op.id}.avgMs`, op.avgMs)
      map.set(`cpu.${op.id}.avgUs`, op.avgUs)
      map.set(`cpu.${op.id}.p95Ms`, op.batchMs.p95)
    }
  }
  if (report.browser) {
    const b = report.browser
    map.set('browser.boot.readyMs', b.boot.readyMs)
    map.set('browser.boot.spEnterWorkerMs', b.boot.spEnterWorkerMs)
    map.set('browser.boot.eagerKernelCount', b.boot.eagerKernelResources.length)
    map.set('browser.live.worker.scriptMsPerSec', b.liveComparison.worker.scriptMsPerSec)
    map.set('browser.live.worker.longTaskCount', b.liveComparison.worker.longTaskCount)
    let getParamTotal = 0
    let readPxTotal = 0
    for (const sc of b.scenarios) {
      if (sc.skipped) continue
      map.set(`browser.scene.${sc.id}.p95Ms`, sc.jsFrameMs.p95)
      map.set(`browser.scene.${sc.id}.avgMs`, sc.jsFrameMs.avg)
      map.set(`browser.scene.${sc.id}.draws`, sc.glPerFrame.drawCalls)
      getParamTotal += sc.engineGetParameterTotal
      readPxTotal += sc.engineReadPixelsTotal
    }
    map.set('browser.engineGetParameterTotal', getParamTotal)
    map.set('browser.engineReadPixelsTotal', readPxTotal)
    if (b.heap.slopeMBPerMin !== null) {
      map.set('browser.heap.slopeMBPerMin', b.heap.slopeMBPerMin)
    }
    map.set('browser.heap.maxOutboxTotal', b.heap.maxOutboxTotal)
  }
  return map
}

export function buildScorecard(
  report: Pick<ClientBenchmarkReportV2, 'bundle' | 'cpu' | 'browser'>,
): ScorecardRow[] {
  const values = extractMetricMap(report)
  const rows: ScorecardRow[] = []
  const shortHeapWindow = (report.browser?.heap.durationSec ?? 0) < 60
  for (const spec of KPI_BUDGETS) {
    const value = values.get(spec.key)
    if (value === undefined) continue
    let status: ScorecardStatus
    if (spec.key === 'browser.heap.slopeMBPerMin' && shortHeapWindow) {
      status = 'info'
    } else if (spec.direction === 'lower') {
      status = value <= spec.target ? 'pass' : value <= spec.warn ? 'warn' : 'fail'
    } else {
      status = value >= spec.target ? 'pass' : value >= spec.warn ? 'warn' : 'fail'
    }
    rows.push({
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      value: round(value, 3),
      target: spec.target,
      warn: spec.warn,
      direction: spec.direction,
      status,
    })
  }
  return rows
}

export function compareReports(
  baseline: ClientBenchmarkReportV2,
  current: ClientBenchmarkReportV2,
  warnPct = 10,
  failPct = 20,
): ComparisonSummary {
  const baseMap = extractMetricMap(baseline)
  const curMap = extractMetricMap(current)
  const rows: ComparisonRow[] = []
  let regressions = 0
  let warnings = 0
  let improvements = 0
  for (const spec of KPI_BUDGETS) {
    const bv = baseMap.get(spec.key)
    const cv = curMap.get(spec.key)
    if (bv === undefined || cv === undefined) continue
    const delta = round(cv - bv, 3)
    const deltaPct =
      bv === 0 ? (cv === 0 ? 0 : 100) : round(((cv - bv) / Math.abs(bv)) * 100, 1)
    const worsePct = spec.direction === 'lower' ? deltaPct : -deltaPct
    let status: ComparisonRow['status'] = 'same'
    if (worsePct >= failPct && Math.abs(delta) > 0.001) {
      status = 'regressed'
      regressions++
    } else if (worsePct >= warnPct && Math.abs(delta) > 0.001) {
      status = 'warn'
      warnings++
    } else if (worsePct <= -5 && Math.abs(delta) > 0.001) {
      status = 'improved'
      improvements++
    }
    rows.push({
      key: spec.key,
      label: spec.label,
      unit: spec.unit,
      baseline: round(bv, 3),
      current: round(cv, 3),
      delta,
      deltaPct,
      status,
    })
  }
  const baselineHarness: BenchmarkHarnessVersion = baseline.harness ?? 'v2'
  const currentHarness: BenchmarkHarnessVersion = current.harness ?? 'v2'
  const harnessMismatch = baselineHarness !== currentHarness
  return {
    baselineSha: baseline.gitSha,
    currentSha: current.gitSha,
    ...(harnessMismatch || baselineHarness !== 'v2' || currentHarness !== 'v2'
      ? { baselineHarness, currentHarness, harnessMismatch }
      : {}),
    warnPct,
    failPct,
    rows,
    regressions,
    warnings,
    improvements,
  }
}

export function formatMarkdownReport(
  report: ClientBenchmarkReportV2,
  comparison?: ComparisonSummary | null,
): string {
  const lines: string[] = []
  lines.push('# `diablo2-web` Client Performance Benchmark Report')
  lines.push('')
  const harnessSuffix = report.harness && report.harness !== 'v2' ? ` | **Harness**: \`${report.harness}\`` : ''
  lines.push(
    `- **Commit**: \`${report.gitSha}\`${report.gitDirty ? ' (dirty)' : ''}${harnessSuffix} | **Preset**: \`${report.preset}\` | **Mode**: \`${report.mode}\` | **GPU**: \`${report.gpuMode}\` | **Generated**: ${report.generatedAt}`,
  )
  lines.push(
    `- **Host**: ${report.env.cpuModel} (${report.env.cpuCores} cores, ${report.env.totalMemGB} GB RAM) | Node ${report.env.nodeVersion} (${report.env.platform}/${report.env.arch})`,
  )
  if (report.browser) {
    const glCaps: string[] = []
    if (report.browser.maxTextureSize !== undefined) glCaps.push(`MAX_TEX=${report.browser.maxTextureSize}`)
    if (report.browser.maxTextureImageUnits !== undefined) glCaps.push(`UNITS=${report.browser.maxTextureImageUnits}`)
    const glCapsSuffix = glCaps.length > 0 ? ` (${glCaps.join(' / ')})` : ''
    lines.push(
      `- **Browser**: ${report.browser.chromeVersion} | **GL**: \`${report.browser.glRenderer}\`${glCapsSuffix}`,
    )
    if (report.gpuMode === 'swiftshader') {
      lines.push(
        `- **Caveat**: Running under SwiftShader software WebGL2. Synchronous \`renderFrame()\` JS CPU ms, draw calls, GL state counters, and CDP \`ScriptDuration\` reflect real main-thread/CPU cost; live \`rAF\` wall-time FPS is rasterizer-bound (re-run with \`--gpu\` on a hardware GPU for rasterization numbers).`,
      )
    }
  }
  lines.push('')

  if (report.scorecard.length > 0) {
    const pass = report.scorecard.filter((r) => r.status === 'pass').length
    const warn = report.scorecard.filter((r) => r.status === 'warn').length
    const fail = report.scorecard.filter((r) => r.status === 'fail').length
    const info = report.scorecard.filter((r) => r.status === 'info').length
    const infoSuffix = info > 0 ? ` / ${info} INFO` : ''
    lines.push(`## Scorecard (${pass} PASS / ${warn} WARN / ${fail} FAIL${infoSuffix})`)
    lines.push('')
    lines.push('| Metric | Value | Target | Warn | Status |')
    lines.push('| :--- | ---: | ---: | ---: | :---: |')
    for (const r of report.scorecard) {
      const badge =
        r.status === 'pass' ? 'PASS' : r.status === 'warn' ? 'WARN' : r.status === 'fail' ? 'FAIL' : 'INFO'
      lines.push(`| ${r.label} | **${r.value}** ${r.unit} | ${r.target} ${r.unit} | ${r.warn} ${r.unit} | ${badge} |`)
    }
    lines.push('')
  }

  if (comparison) {
    lines.push(
      `## Comparison vs \`${comparison.baselineSha}\` (${comparison.improvements} improved, ${comparison.warnings} warn, ${comparison.regressions} regressed)`,
    )
    lines.push('')
    if (comparison.harnessMismatch) {
      lines.push(
        `> **Warning**: Harness mismatch (\`${comparison.baselineHarness ?? 'v2'}\` baseline vs \`${comparison.currentHarness ?? 'v2'}\` current). Metrics from changed harness scenarios are not apples-to-apples comparable.`,
      )
      lines.push('')
    }
    lines.push('| Metric | Baseline | Current | Delta | Delta % | Status |')
    lines.push('| :--- | ---: | ---: | ---: | ---: | :---: |')
    for (const r of comparison.rows) {
      const sign = r.delta > 0 ? '+' : ''
      const pctSign = r.deltaPct > 0 ? '+' : ''
      lines.push(
        `| ${r.label} | ${r.baseline} ${r.unit} | ${r.current} ${r.unit} | ${sign}${r.delta} | ${pctSign}${r.deltaPct}% | ${r.status.toUpperCase()} |`,
      )
    }
    lines.push('')
  }

  if (report.bundle) {
    const b = report.bundle
    lines.push('## A. Bundle & Build Footprint')
    lines.push('')
    lines.push(
      `- Eager \`play.html\` JS: **${b.eagerJsRawKB} kB** raw / **${b.eagerJsGzipKB} kB** gzip (${b.eagerJsCount} files); eager kernel chunks: **${b.eagerKernelChunks.length}**`,
    )
    lines.push(
      `- Lazy JS: **${b.lazyJsRawKB} kB** raw / **${b.lazyJsGzipKB} kB** gzip (${b.lazyJsCount} files); total JS: **${b.totalDistJsRawKB} kB** raw`,
    )
    lines.push(
      `- Worker: \`${b.workerChunk?.file ?? 'missing'}\` (${b.workerChunk?.rawKB ?? 0} kB raw / ${b.workerChunk?.gzipKB ?? 0} kB gzip) | \`baked-ui-meta\`: ${b.bakedUiMetaJson?.rawKB ?? 0} kB raw / ${b.bakedUiMetaJson?.gzipKB ?? 0} kB gzip | \`.map\`: **${b.sourceMapCount}** (${b.sourceMapTotalKB} kB)`,
    )
    lines.push('')
    lines.push('| Top Chunk | Eager | Raw (kB) | Gzip (kB) |')
    lines.push('| :--- | :---: | ---: | ---: |')
    for (const c of b.topChunks) {
      lines.push(`| \`${c.file}\` | ${c.eager ? 'yes' : 'no'} | ${c.rawKB} | ${c.gzipKB} |`)
    }
    lines.push('')
  }

  if (report.cpu) {
    lines.push(`## B. Node CPU Micro/Macro Benchmarks (GC exposed: ${report.cpu.gcExposed})`)
    lines.push('')
    lines.push('| Category | Benchmark | Avg | Batch P50 / P95 / P99 (ms) | Ops/s | Uncollected Heap Δ (kB) | Notes |')
    lines.push('| :--- | :--- | ---: | :---: | ---: | ---: | :--- |')
    for (const op of report.cpu.operations) {
      const avgStr = op.avgMs >= 1 ? `${op.avgMs} ms` : `${op.avgUs} us`
      const heapStr = op.heapDeltaKB === null ? 'n/a' : `${op.heapDeltaKB > 0 ? '+' : ''}${op.heapDeltaKB}`
      lines.push(
        `| ${op.category} | ${op.label} | **${avgStr}** | ${op.batchMs.p50} / ${op.batchMs.p95} / ${op.batchMs.p99} | ${op.opsPerSec.toLocaleString('en-US')} | ${heapStr} | ${op.detail ?? ''} |`,
      )
    }
    lines.push('')
  }

  if (report.browser) {
    const br = report.browser
    lines.push('## C. Browser Macro Benchmarks')
    lines.push('')
    lines.push('### C1. Cold Boot & SP Entry')
    lines.push('')
    lines.push(
      `- Ready: **${br.boot.readyMs} ms** | Assets ready: **${br.boot.assetsReadyMs} ms** | DCL: ${br.boot.domContentLoadedMs ?? 'n/a'} ms | Eager JS: ${br.boot.eagerJsCount} files (${br.boot.eagerJsDecodedKB} kB decoded) | Eager kernel reqs: **${br.boot.eagerKernelResources.length}**`,
    )
    lines.push(
      `- Enter SP (worker=${br.boot.spEnterWorkerBacked}, fullDrlg=${br.boot.spEnterWorkerFullDrlg}): **${br.boot.spEnterWorkerMs} ms** | Heap: ${br.boot.jsHeapBeforeSpMB ?? 'n/a'} → ${br.boot.jsHeapAfterSpWorkerMB ?? 'n/a'} MB`,
    )
    if (br.boot.spEnterInThreadMs !== null) {
      lines.push(
        `- Enter SP (in-thread, worker=${br.boot.spEnterInThreadBacked}): **${br.boot.spEnterInThreadMs} ms**`,
      )
    }
    lines.push('')

    lines.push('### C2. Live `rAF` A/B: Worker vs In-Thread')
    lines.push('')
    lines.push('| Mode | Worker | Frames | rAF P50 / P95 / P99 (ms) | Script ms/s | Task ms/s | Draws/f | Long Tasks (>50ms) |')
    lines.push('| :--- | :---: | ---: | :---: | ---: | ---: | ---: | ---: |')
    const liveRows = [br.liveComparison.worker]
    if (br.liveComparison.inThread) liveRows.push(br.liveComparison.inThread)
    for (const lv of liveRows) {
      lines.push(
        `| ${lv.label} | ${lv.isWorkerBacked ? 'yes' : 'no'} | ${lv.frames} | ${lv.rafMs.p50} / ${lv.rafMs.p95} / ${lv.rafMs.p99} | **${lv.scriptMsPerSec}** | ${lv.taskMsPerSec} | ${lv.avgDrawCalls} | ${lv.longTaskCount} (max ${lv.longTaskMaxMs} ms) |`,
      )
    }
    lines.push('')

    lines.push('### C3. Deterministic `renderFrame()` Scenario Matrix')
    lines.push('')
    lines.push('| Scenario | Viewport | JS avg / P50 / P95 / P99 (ms) | Eq JS FPS | Draws (inst) | Quads | bufSub (kB) | texSub | bindTex | hudClear / grad | getParam / readPx |')
    lines.push('| :--- | :---: | :---: | ---: | :---: | ---: | :---: | ---: | ---: | :---: | :---: |')
    for (const sc of br.scenarios) {
      if (sc.skipped) {
        lines.push(`| ${sc.label} | ${sc.viewport} | *SKIPPED* (${sc.skipReason ?? 'n/a'}) | — | — | — | — | — | — | — | — |`)
        continue
      }
      const g = sc.glPerFrame
      lines.push(
        `| ${sc.label} | ${sc.viewport}${sc.dpr > 1 ? ` @${sc.dpr}x` : ''} | ${sc.jsFrameMs.avg} / ${sc.jsFrameMs.p50} / **${sc.jsFrameMs.p95}** / ${sc.jsFrameMs.p99} | ${sc.equivalentJsFps} | ${g.drawCalls} (${g.instancedDrawCalls}) | ${g.quadsSubmitted} | ${g.bufferSubDataCalls} (${g.bufferSubDataKB}) | ${g.texSubImage2DCalls} | ${g.bindTextureCalls} | ${g.hudClearRects} / ${g.hudGradients} | ${sc.engineGetParameterTotal} / ${sc.engineReadPixelsTotal} |`,
      )
    }
    lines.push('')
    const noted = br.scenarios.filter((sc) => typeof sc.note === 'string' && sc.note.length > 0)
    if (noted.length > 0) {
      for (const sc of noted) {
        lines.push(`- **\`${sc.id}\`**: ${sc.note}`)
      }
      lines.push('')
    }

    lines.push('### C4. Sustained JS Heap Stability')
    lines.push('')
    lines.push(
      `- Duration: ${br.heap.durationSec} s | Start: ${br.heap.startMB ?? 'n/a'} MB | End: ${br.heap.endMB ?? 'n/a'} MB | Δ: **${br.heap.deltaMB ?? 'n/a'} MB** | Slope: **${br.heap.slopeMBPerMin ?? 'n/a'} MB/min** | Max outbox: **${br.heap.maxOutboxTotal}** | Protocol/listener errors: **${br.heap.totalProtocolErrors} / ${br.heap.totalListenerErrors}**`,
    )
    lines.push(
      `- Console errors: **${br.consoleErrors.length}** | Page exceptions: **${br.pageExceptions.length}**`,
    )
    lines.push('')
  }

  return lines.join('\n')
}
