import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { freezeRafAndCaptureUploads, type BenchRafWindow } from '../../tools/perf/bench-browser-cdp.ts'
import { runCpuBenchmarks } from '../../tools/perf/bench-cpu-node.ts'
import {
  buildScorecard,
  compareReports,
  formatMarkdownReport,
  type ClientBenchmarkReportV2,
  type PresetConfig,
} from '../../tools/perf/benchmark-types.ts'

const ROOT_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const CLI_PATH = resolve(ROOT_DIR, 'tools/benchmark-client-perf.ts')

function makeReport(overrides: Partial<ClientBenchmarkReportV2> = {}): ClientBenchmarkReportV2 {
  const base: ClientBenchmarkReportV2 = {
    schemaVersion: 2,
    generatedAt: '2027-01-01T00:00:00.000Z',
    gitSha: 'abc1234',
    gitDirty: false,
    preset: 'quick',
    mode: 'preview',
    gpuMode: 'swiftshader',
    env: {
      nodeVersion: 'v24.0.0',
      platform: 'linux',
      arch: 'x64',
      cpuModel: 'Test CPU',
      cpuCores: 8,
      totalMemGB: 16,
    },
    scorecard: [],
    ...overrides,
  }
  return { ...base, scorecard: buildScorecard(base) }
}

describe('benchmark harness v2/v3 contract', () => {
  it('flags cross-harness comparisons while preserving v2 default behavior', () => {
    const v2A = makeReport({ gitSha: 'aaaa111' })
    const v2B = makeReport({ gitSha: 'bbbb222', harness: 'v2' })
    const v3A = makeReport({ gitSha: 'cccc333', harness: 'v3' })
    const v3B = makeReport({ gitSha: 'dddd444', harness: 'v3' })

    const sameV2 = compareReports(v2A, v2B)
    expect(sameV2.harnessMismatch).toBeUndefined()
    expect(sameV2.baselineHarness).toBeUndefined()

    const mismatch = compareReports(v2A, v3A)
    expect(mismatch.harnessMismatch).toBe(true)
    expect(mismatch.baselineHarness).toBe('v2')
    expect(mismatch.currentHarness).toBe('v3')

    const sameV3 = compareReports(v3A, v3B)
    expect(sameV3.harnessMismatch).toBe(false)
    expect(sameV3.baselineHarness).toBe('v3')
    expect(sameV3.currentHarness).toBe('v3')
  })

  it('formats harness header, mismatch warning, and scenario notes only when relevant', () => {
    const v2 = makeReport()
    const v2Md = formatMarkdownReport(v2)
    expect(v2Md).not.toContain('**Harness**')
    expect(v2Md).not.toContain('Harness mismatch')

    const v3 = makeReport({ harness: 'v3' })
    const v3Md = formatMarkdownReport(v3, compareReports(v2, v3))
    expect(v3Md).toContain('**Harness**: `v3`')
    expect(v3Md).toContain('Harness mismatch (`v2` baseline vs `v3` current)')
  })

  it('documents --harness=v2|v3 and rejects unknown harness values via CLI', () => {
    const help = execFileSync(process.execPath, ['--import', 'tsx', CLI_PATH, '--help'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    })
    expect(help).toContain('--harness=v2|v3')

    let failed = false
    let stderr = ''
    try {
      execFileSync(process.execPath, ['--import', 'tsx', CLI_PATH, '--harness=v9'], {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      failed = true
      const e = err as { readonly stderr?: string }
      stderr = String(e.stderr ?? '')
    }
    expect(failed).toBe(true)
    expect(stderr).toContain('Invalid --harness')
  })

  it('runs Suite B in v3 mode with 200 tracked missiles in areaId=2 and flushPendingHudSync', () => {
    const tinyPreset: PresetConfig = {
      cpuScale: 0.01,
      replayIters: 1,
      kernelTicks: 5,
      warmupFrames: 1,
      measureFrames: 1,
      liveWindowSec: 1,
      heapSeconds: 0,
      heapIntervalSec: 10,
    }
    const res = runCpuBenchmarks(ROOT_DIR, tinyPreset, { harness: 'v3' })
    const tickOp = res.operations.find((o) => o.id === 'sim_world_heavy_combat_tick')
    expect(tickOp?.label).toContain('areaId=2')
    expect(tickOp?.detail).toContain('areaId=2')
    expect(tickOp?.detail).toContain('trackedEnd=200/200')

    const vitalsOp = res.operations.find((o) => o.id === 'sim_hud_sync_vitals_dirty')
    expect(vitalsOp?.label).toContain('flushPendingHudSync')
    expect(vitalsOp?.detail).toContain('vitals-only')
  }, 60_000)

  it('drops the main game loop rAF while queueing and draining atlas-upload rAF callbacks during waitForInflight', async () => {
    const realRafCallbacks: Array<(t: number) => void> = []
    let mainLoopTicks = 0
    let paused = false
    let uploadRemaining = 2
    let resolveInflight!: () => void
    const fakeWindow: BenchRafWindow = {
      requestAnimationFrame: (cb: (t: number) => void) => {
        realRafCallbacks.push(cb)
        return realRafCallbacks.length
      },
      cancelAnimationFrame: () => {},
      __d2Play: {
        session: { gameAdapter: { setPaused: (v: boolean) => { paused = v } } },
        entityArtCache: {
          waitForInflight: async () => {
            if (uploadRemaining <= 0) return
            await new Promise<void>((r) => { resolveInflight = r })
          },
        },
      },
    }
    // Pre-existing main game loop queued before freeze.
    const mainLoop = () => {
      mainLoopTicks += 1
      fakeWindow.requestAnimationFrame(mainLoop)
    }
    realRafCallbacks.push(mainLoop)
    uploadRemaining = 0 // idle before freeze

    const freezePromise = freezeRafAndCaptureUploads(fakeWindow)
    await new Promise((r) => setTimeout(r, 10))
    // Flush the single real rAF tick in FIFO order (mainLoop runs once, hits no-op rAF, exits).
    for (const cb of realRafCallbacks.splice(0)) cb(performance.now())
    await freezePromise

    expect(paused).toBe(true)
    expect(mainLoopTicks).toBe(1)

    // Schedule a budgeted multi-frame GPU upload via frozen rAF: must NOT run until waitForInflight drains it.
    uploadRemaining = 2
    const drainUpload = () => {
      uploadRemaining -= 1
      if (uploadRemaining > 0) {
        fakeWindow.requestAnimationFrame(drainUpload)
      } else {
        resolveInflight()
      }
    }
    let cancelledRan = false
    const cancelId = fakeWindow.requestAnimationFrame(() => { cancelledRan = true })
    fakeWindow.cancelAnimationFrame(cancelId)
    fakeWindow.requestAnimationFrame(drainUpload)

    await new Promise((r) => setTimeout(r, 20))
    expect(uploadRemaining).toBe(2)

    await fakeWindow.__d2BenchWaitInflight!()
    expect(uploadRemaining).toBe(0)
    expect(cancelledRan).toBe(false)
    expect(mainLoopTicks).toBe(1)
    // Verify serialized function stays self-contained when evaluated inside CDP.
    expect(freezeRafAndCaptureUploads.toString()).not.toContain('__name(')
  })
})
