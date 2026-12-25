/**
 * `#2067` (`[K8a-1]`) Gate 2b empirical-challenge regression tests for
 * `tools/oracle/report-parity-metrics.ts --check`.
 *
 * Every probe works on throw-away copies of the committed recording directories and
 * `docs/oracle/coverage.md` under the OS temp dir; nothing in the repository is perturbed.
 *
 * The `--check` invariants exercised here are the ones the K8 specification lists for
 * `report-parity-metrics.ts --check` ("Keep `--check` invariants strict"):
 * - the coverage doc must match live metrics,
 * - every non-blocked recording must have its real-DLL trace,
 * - the Act 1 K7 baseline (`38 / 38` levels, `6 / 6` quests / `19 / 19` milestones,
 *   `56 / 56` monsters + `5` preset bosses) must never regress,
 * - retained skill coverage must stay `>= 107 / 150` classic selected and `>= 87 / 150` cast.
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  DEFAULT_COVERAGE_DOC_PATH,
  K7_METRICS_START_MARKER,
  runReportParityMetricsCli,
} from '../../../tools/oracle/report-parity-metrics.ts'

interface RawManifestEntry {
  name: string
  group?: string
  outcome?: string
  dllFramesCompared: number
  dllMatchingFrames: number
  dllFirstDivergence: number | null
  dllFirstStateDivergence: number | null
  [key: string]: unknown
}

function mutateManifest(dir: string, mutate: (entry: RawManifestEntry) => void): void {
  const manifestPath = join(dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    recordings: RawManifestEntry[]
  }
  for (const entry of manifest.recordings) mutate(entry)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

/** Runs the CLI in-process; a thrown error is equivalent to the CLI's exit code `1`. */
function runCli(argv: readonly string[]): number {
  try {
    return runReportParityMetricsCli(argv)
  } catch {
    return 1
  }
}

describe('[#2067] challenge: report-parity-metrics --check strictness', () => {
  let scratch: string
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'k8a1-metrics-check-'))
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    logSpy.mockRestore()
    rmSync(scratch, { recursive: true, force: true })
  })

  it('passes on the committed tree and fails when the coverage doc section is perturbed', () => {
    expect(runCli(['--check'])).toBe(0)

    const doc = readFileSync(DEFAULT_COVERAGE_DOC_PATH, 'utf8')
    const sectionStart = doc.indexOf(K7_METRICS_START_MARKER)
    expect(sectionStart).toBeGreaterThanOrEqual(0)
    const hit = doc.indexOf('38 / 38', sectionStart)
    expect(hit).toBeGreaterThan(sectionStart)
    const perturbedPath = join(scratch, 'coverage-perturbed.md')
    writeFileSync(perturbedPath, `${doc.slice(0, hit)}37 / 38${doc.slice(hit + 7)}`)
    expect(runCli(['--check', '--docs', perturbedPath])).toBe(1)

    const noMarkerPath = join(scratch, 'coverage-no-marker.md')
    writeFileSync(noMarkerPath, doc.replace(K7_METRICS_START_MARKER, ''))
    expect(runCli(['--check', '--docs', noMarkerPath])).toBe(1)
  }, 120_000)

  it('fails when a non-blocked recording has no real-DLL trace on disk', () => {
    const botDir = join(scratch, 'bot')
    cpSync(BOT_PLAY_RECORDINGS_DIR, botDir, { recursive: true })
    rmSync(join(botDir, 'g1-blood-moor-paladin.dll-trace.ndjson.gz'))
    expect(runCli(['--check', '--bot-dir', botDir])).toBe(1)
  }, 120_000)

  it('fails when the Act 1 K7 baseline regresses, even after the doc was regenerated from the regressed state', () => {
    // Demote every G3..G6 bot recording to "diverged": Act 1 falls to 9 / 38 levels,
    // 2 / 6 quests and 10 / 56 monsters. Regenerating the doc from that state must not
    // turn `--check` green: the K7 baseline is a floor, not just a doc-sync target.
    const botDir = join(scratch, 'bot')
    cpSync(BOT_PLAY_RECORDINGS_DIR, botDir, { recursive: true })
    mutateManifest(botDir, (entry) => {
      if (entry.group === 'G3' || entry.group === 'G4' || entry.group === 'G5' || entry.group === 'G6') {
        entry.outcome = 'diverged'
        entry.dllFirstDivergence = 50
        entry.dllMatchingFrames = 47
      }
    })
    const docPath = join(scratch, 'coverage.md')
    cpSync(DEFAULT_COVERAGE_DOC_PATH, docPath)

    // Stale doc: must fail (it does today).
    expect(runCli(['--check', '--bot-dir', botDir, '--docs', docPath])).toBe(1)

    // Regenerate the doc from the regressed state, then check again.
    runCli(['--write-docs', '--bot-dir', botDir, '--docs', docPath])
    const regenerated = readFileSync(docPath, 'utf8')
    expect(regenerated).not.toBe(readFileSync(DEFAULT_COVERAGE_DOC_PATH, 'utf8'))
    expect(runCli(['--check', '--bot-dir', botDir, '--docs', docPath])).toBe(1)
  }, 180_000)

  it('fails when retained skill coverage drops below 107 selected / 87 cast, even after the doc was regenerated', () => {
    // Skill coverage is carried by the manual recordings; demote all of them.
    const manualDir = join(scratch, 'manual')
    cpSync(MANUAL_PLAY_RECORDINGS_DIR, manualDir, { recursive: true })
    mutateManifest(manualDir, (entry) => {
      entry.dllFirstDivergence = 50
      entry.dllMatchingFrames = 47
    })
    const docPath = join(scratch, 'coverage.md')
    cpSync(DEFAULT_COVERAGE_DOC_PATH, docPath)

    expect(runCli(['--check', '--manual-dir', manualDir, '--docs', docPath])).toBe(1)
    runCli(['--write-docs', '--manual-dir', manualDir, '--docs', docPath])
    expect(readFileSync(docPath, 'utf8')).not.toBe(readFileSync(DEFAULT_COVERAGE_DOC_PATH, 'utf8'))
    expect(runCli(['--check', '--manual-dir', manualDir, '--docs', docPath])).toBe(1)
  }, 180_000)
})
