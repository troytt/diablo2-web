/**
 * `#2067` gate invariants of the multi-Act parity tooling:
 * - `report-parity-metrics.ts --check` treats the K7 baseline as a floor (D1);
 * - documented exceptions need reason + tracked issue + `kb/` proof on disk and are reported
 *   as exceptions, never as coverage and never as an ordinary divergence (D4);
 * - catalog progress never lets one catalog's recording satisfy another catalog's cell (D6);
 * - the batch runner resolves goals through the goal registry for every Act scope (m2).
 *
 * Every probe works on throw-away copies under the OS temp dir.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_ACT1_CATALOG_PATH,
  loadAndValidateAct1Catalog,
} from '../../../tools/oracle/act1-catalog-schema.ts'
import {
  UNSOURCED_QUEST_MILESTONE_IDS,
  type ActCatalogCell,
  type ActCatalogDocument,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  catalogGroupToActScope,
  listRegisteredCatalogGoalRunners,
  registerCatalogGoalRunner,
  resolveCatalogGoalRunner,
  type BotDriver,
  type CatalogGoalRunner,
} from '../../../tools/oracle/bot/index.ts'
import {
  clusterPlayDivergences,
  formatClusterReportMarkdown,
} from '../../../tools/oracle/cluster-play-divergences.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  writePlayRecordingManifestAtomic,
  type PlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  K7_BASELINE_FLOORS,
  K7_BASELINE_MANUAL_RECORDING_NAMES,
  QUEST_CHAIN_DEFINITIONS,
  QUEST_MILESTONE_MASK_SOURCES,
  UNGROUNDED_QUEST_MILESTONE_IDS,
  UNGROUNDED_QUEST_MILESTONE_MASKS,
  UngroundedQuestMilestoneMaskError,
  assertQuestMilestoneMaskGrounded,
  checkK7BaselineInvariants,
  computeBotCatalogProgress,
  computeParityMetrics,
  evaluateMilestoneOnTrace,
  extractTraceEvidence,
  isQuestMilestoneMaskGrounded,
  parseReportParityMetricsCli,
  renderCoverageMarkdownSection,
  runReportParityMetricsCli,
  type DllFunctionCoverageTier,
  type K7BaselineCheckInput,
  type ParityMetricsReport,
} from '../../../tools/oracle/report-parity-metrics.ts'
import { defaultRunCatalogGoal } from '../../../tools/oracle/run-bot-parity-batch.ts'

const KB_PROOF = 'kb/network/d2game-walk-run-packet-gate-113c.md'
const EXCEPTED_CELL = 'g1-blood-moor-paladin'

const PASSING_TIER3: DllFunctionCoverageTier = {
  d2CommonTotal: 1479,
  d2CommonExecuted: 1322,
  d2CommonPct: 89.38,
  d2CommonRegisteredUnreached: 0,
  d2GameTotal: 3331,
  d2GameExecuted: 2194,
  d2GamePct: 65.87,
  d2GameRegisteredUnreached: 0,
  combinedTotal: 4810,
  combinedExecuted: 3516,
  combinedPct: 73.1,
  floorExecuted: 3516,
  floorTotal: 4810,
  floorPct: 73.1,
  floorPassed: true,
} as unknown as DllFunctionCoverageTier

interface RawEntry {
  name: string
  [key: string]: unknown
}

function mutateManifest(dir: string, mutate: (entry: RawEntry) => void): void {
  const manifestPath = join(dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { recordings: RawEntry[] }
  for (const entry of manifest.recordings) mutate(entry)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

/**
 * Flip one byte of the first S2C packet at or after frame 10 in a copied real-DLL trace, so the
 * copy genuinely diverges from its recording. Returns the frame of the divergence.
 */
function tamperTrace(dir: string, name: string): number {
  const tracePath = join(dir, `${name}.dll-trace.ndjson.gz`)
  const lines = gunzipSync(readFileSync(tracePath)).toString('utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim().length === 0) continue
    const row = JSON.parse(lines[i]!) as { frame?: number; s2c?: string[] }
    if (typeof row.frame !== 'number' || row.frame < 10) continue
    if (row.s2c === undefined || row.s2c.length === 0) continue
    const pkt = row.s2c[0]!
    const last = pkt.slice(-1)
    row.s2c[0] = `${pkt.slice(0, -1)}${last === '0' ? '1' : '0'}`
    lines[i] = JSON.stringify(row)
    writeFileSync(tracePath, gzipSync(Buffer.from(lines.join('\n'), 'utf8')))
    return row.frame
  }
  throw new Error(`no S2C packet to tamper in ${name}`)
}

/** Copy the bot directory and turn `EXCEPTED_CELL` into a genuinely diverged recording. */
function makeDivergedBotDir(dir: string, extra: (entry: RawEntry) => void): number {
  cpSync(BOT_PLAY_RECORDINGS_DIR, dir, { recursive: true })
  const frame = tamperTrace(dir, EXCEPTED_CELL)
  mutateManifest(dir, (entry) => {
    if (entry.name !== EXCEPTED_CELL) return
    entry.outcome = 'diverged'
    entry.dllFirstDivergence = frame
    entry.dllMatchingFrames = frame - 3
    extra(entry)
  })
  return frame
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

describe('[#2067] K7 baseline floor, documented exceptions and catalog progress', () => {
  let scratch: string
  let liveReport: ParityMetricsReport
  let manualManifest: PlayRecordingManifest
  let botManifest: PlayRecordingManifest
  let botBaselineCellIds: string[]

  const liveInput = (overrides: Partial<K7BaselineCheckInput> = {}): K7BaselineCheckInput => ({
    manualManifest,
    botManifest,
    botBaselineCellIds,
    ...overrides,
  })

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'k8a1-gate-invariants-'))
    liveReport = computeParityMetrics({ dllCoverageOverride: PASSING_TIER3 })
    manualManifest = readPlayRecordingManifest(MANUAL_PLAY_RECORDINGS_DIR)
    botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
    botBaselineCellIds = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH).cells.map(
      (c) => c.cellId,
    )
  }, 300_000)

  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true })
  })

  it('D1: the committed tree satisfies every K7 baseline invariant', () => {
    expect(K7_BASELINE_MANUAL_RECORDING_NAMES).toHaveLength(13)
    expect(botBaselineCellIds).toHaveLength(28)
    expect(K7_BASELINE_FLOORS).toEqual({
      act1Levels: 38,
      act1FullQuests: 6,
      act1QuestMilestones: 19,
      act1LevelsTxtMonsters: 56,
      act1PresetBosses: 5,
      classicSkillsSelected: 107,
      classicSkillsCast: 87,
    })
    expect(checkK7BaselineInvariants(liveReport, liveInput())).toEqual({
      applicable: true,
      violations: [],
    })
  })

  it('D1: a regressed or missing baseline recording violates the floor, whatever the doc says', () => {
    const demoted = clone(botManifest)
    const target = demoted.recordings.find((r) => r.name === EXCEPTED_CELL)!
    target.dllFirstDivergence = 50
    target.dllMatchingFrames = 47
    const demotedRes = checkK7BaselineInvariants(liveReport, liveInput({ botManifest: demoted }))
    expect(demotedRes.applicable).toBe(true)
    expect(demotedRes.violations).toEqual([
      expect.stringMatching(/bot cell "g1-blood-moor-paladin" is no longer zero-divergence/),
    ])

    const withoutManual: PlayRecordingManifest = {
      recordings: manualManifest.recordings.filter((r) => r.name !== 'sor-fire'),
    }
    expect(
      checkK7BaselineInvariants(liveReport, liveInput({ manualManifest: withoutManual })).violations,
    ).toEqual([expect.stringMatching(/manual recording "sor-fire" is missing/)])

    const withoutBot: PlayRecordingManifest = {
      recordings: botManifest.recordings.filter((r) => r.name !== EXCEPTED_CELL),
    }
    expect(
      checkK7BaselineInvariants(liveReport, liveInput({ botManifest: withoutBot })).violations,
    ).toEqual([expect.stringMatching(/bot cell "g1-blood-moor-paladin" is missing/)])
  })

  it('D1: aggregate Act 1 and retained-skill floors are enforced', () => {
    const regressed = clone(liveReport) as {
      tier2: { combined: { levels: { act1NormalCoveredCount: number }; skills: { selectedClassicCount: number; castClassicCount: number } } }
    }
    regressed.tier2.combined.levels.act1NormalCoveredCount = 37
    regressed.tier2.combined.skills.selectedClassicCount = 106
    regressed.tier2.combined.skills.castClassicCount = 86
    const res = checkK7BaselineInvariants(regressed as unknown as ParityMetricsReport, liveInput())
    expect(res.violations).toEqual([
      'Act 1 Normal levels regressed to 37 (floor 38)',
      'Retained classic skills selected regressed to 106 (floor 107)',
      'Retained classic skills cast regressed to 86 (floor 87)',
    ])
  })

  it('D1: --skip-k7-baseline-check is explicit opt-in; overriding both dirs without it FAILS --check', () => {
    expect(parseReportParityMetricsCli(['--check']).skipK7BaselineCheck).toBe(false)
    expect(
      parseReportParityMetricsCli(['--check', '--skip-k7-baseline-check']).skipK7BaselineCheck,
    ).toBe(true)

    const foreign: PlayRecordingManifest = {
      recordings: [
        {
          name: 'cli-smoke-rec',
          issue: 9999,
          frames: 5,
          inputs: 1,
          dllFramesCompared: 3,
          dllMatchingFrames: 3,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
        },
      ],
    }

    // Without explicit `skip: true`, the K7 baseline floor is ALWAYS enforced even on a
    // synthetic 1-recording manifest (all 41 baseline recordings reported missing).
    const enforced = checkK7BaselineInvariants(liveReport, {
      manualManifest: foreign,
      botManifest: { recordings: [] },
      botBaselineCellIds,
    })
    expect(enforced.applicable).toBe(true)
    expect(enforced.violations).toHaveLength(41)
    expect(enforced.violations[0]).toMatch(/K7 baseline manual recording "ama-bow" is missing/)

    // With explicit `skip: true`, K7 baseline checks are opted out cleanly.
    expect(
      checkK7BaselineInvariants(liveReport, {
        manualManifest: foreign,
        botManifest: { recordings: [] },
        botBaselineCellIds,
        skip: true,
      }),
    ).toEqual({ applicable: false, violations: [] })

    // End-to-end CLI verification on overridden synthetic --manual-dir + --bot-dir:
    const cliRoot = join(scratch, 'explicit-skip-cli')
    const synManualDir = join(cliRoot, 'manual')
    const synBotDir = join(cliRoot, 'bot')
    mkdirSync(synManualDir, { recursive: true })
    mkdirSync(synBotDir, { recursive: true })
    writePlayRecordingManifestAtomic(synManualDir, foreign)
    writePlayRecordingManifestAtomic(synBotDir, { recordings: [] })
    const synTrace = [
      JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true }),
      JSON.stringify({ frame: 3, t0: [[1, 1, 5, 5000, 4500, 1, 2, 1]], t1: [], s2c: [] }),
      JSON.stringify({ frame: 4, t0: [[1, 1, 5, 5002, 4500, 1, 2, 2]], t1: [], s2c: [] }),
    ].join('\n')
    writeFileSync(join(synManualDir, 'cli-smoke-rec.dll-trace.ndjson.gz'), gzipSync(synTrace))

    const docPath = join(cliRoot, 'coverage.md')
    writeFileSync(docPath, '# Synthetic Doc\n\nBody.\n', 'utf8')
    const baseFlags = ['--manual-dir', synManualDir, '--bot-dir', synBotDir, '--docs', docPath]

    const capturedLogs: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => {
      capturedLogs.push(String(msg ?? ''))
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      // Populate doc from the synthetic 1-recording set so doc sync itself matches.
      expect(
        runReportParityMetricsCli(['--write-docs', '--skip-k7-baseline-check', ...baseFlags]),
      ).toBe(0)

      // (a) Overriding BOTH --manual-dir and --bot-dir WITHOUT --skip-k7-baseline-check FAILS --check
      //     with explicit K7 baseline violations and short-circuits VA-trace.
      capturedLogs.length = 0
      const exitNoSkip = runReportParityMetricsCli(['--check', '--json', ...baseFlags])
      expect(exitNoSkip).toBe(1)
      const jsonNoSkip = JSON.parse(capturedLogs.join('\n')) as {
        docsCheck: { upToDate: boolean }
        baselineCheck: { applicable: boolean; skipped: boolean; violations: string[] }
        vaTraceCheck: unknown
        checkPassed: boolean
      }
      expect(jsonNoSkip.docsCheck.upToDate).toBe(true)
      expect(jsonNoSkip.baselineCheck.applicable).toBe(true)
      expect(jsonNoSkip.baselineCheck.skipped).toBe(false)
      expect(jsonNoSkip.baselineCheck.violations.length).toBeGreaterThanOrEqual(41)
      expect(
        jsonNoSkip.baselineCheck.violations.some((v) =>
          v.includes('Act 1 Normal levels regressed'),
        ),
      ).toBe(true)
      expect(jsonNoSkip.vaTraceCheck).toBeNull()
      expect(jsonNoSkip.checkPassed).toBe(false)

      // (b) Passing --skip-k7-baseline-check skips ONLY K7 baseline & VA-trace while still
      //     checking doc sync (passes on synced doc, fails on mutated/stale doc).
      capturedLogs.length = 0
      const exitWithSkip = runReportParityMetricsCli([
        '--check',
        '--skip-k7-baseline-check',
        '--json',
        ...baseFlags,
      ])
      expect(exitWithSkip).toBe(0)
      const jsonWithSkip = JSON.parse(capturedLogs.join('\n')) as {
        docsCheck: { upToDate: boolean }
        baselineCheck: { applicable: boolean; skipped: boolean; violations: string[] }
        vaTraceCheck: unknown
        checkPassed: boolean
      }
      expect(jsonWithSkip.docsCheck.upToDate).toBe(true)
      expect(jsonWithSkip.baselineCheck).toEqual({
        applicable: false,
        skipped: true,
        violations: [],
      })
      expect(jsonWithSkip.vaTraceCheck).toBeNull()
      expect(jsonWithSkip.checkPassed).toBe(true)

      // Mutating the coverage doc MUST still fail --check even with --skip-k7-baseline-check!
      const syncedDoc = readFileSync(docPath, 'utf8')
      const staleDoc = syncedDoc.replace('3,516', '3,000')
      expect(staleDoc).not.toBe(syncedDoc)
      writeFileSync(docPath, staleDoc, 'utf8')
      capturedLogs.length = 0
      expect(
        runReportParityMetricsCli(['--check', '--skip-k7-baseline-check', '--json', ...baseFlags]),
      ).toBe(1)
      const jsonStale = JSON.parse(capturedLogs.join('\n')) as {
        docsCheck: { upToDate: boolean }
        checkPassed: boolean
      }
      expect(jsonStale.docsCheck.upToDate).toBe(false)
      expect(jsonStale.checkPassed).toBe(false)
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
    }
  }, 60_000)

  it('D1: default --check enforces missing baseline recordings even in an overridden --manual-dir', () => {
    const partialManualDir = join(scratch, 'partial-manual')
    cpSync(MANUAL_PLAY_RECORDINGS_DIR, partialManualDir, { recursive: true })
    const raw = JSON.parse(readFileSync(join(partialManualDir, 'manifest.json'), 'utf8')) as {
      recordings: RawEntry[]
    }
    raw.recordings = raw.recordings.filter((r) => r.name !== 'bar-warcry')
    writeFileSync(join(partialManualDir, 'manifest.json'), `${JSON.stringify(raw, null, 2)}\n`)

    const docPath = join(scratch, 'partial-coverage.md')
    writeFileSync(docPath, '# Partial\n', 'utf8')

    const capturedLogs: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => {
      capturedLogs.push(String(msg ?? ''))
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const flags = ['--manual-dir', partialManualDir, '--docs', docPath]
      expect(runReportParityMetricsCli(['--write-docs', ...flags])).toBe(0)
      capturedLogs.length = 0
      expect(runReportParityMetricsCli(['--check', '--json', ...flags])).toBe(1)
      const parsed = JSON.parse(capturedLogs.join('\n')) as {
        docsCheck: { upToDate: boolean }
        baselineCheck: { applicable: boolean; violations: string[] }
        vaTraceCheck: unknown
        checkPassed: boolean
      }
      expect(parsed.docsCheck.upToDate).toBe(true)
      expect(parsed.baselineCheck.applicable).toBe(true)
      expect(parsed.baselineCheck.violations).toContain(
        'K7 baseline manual recording "bar-warcry" is missing from the manifest',
      )
      expect(parsed.vaTraceCheck).toBeNull()
      expect(parsed.checkPassed).toBe(false)
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
    }
  }, 60_000)

  it('D4: an excepted cell is reported as an exception, never as covered or as a plain divergence', async () => {
    const botDir = join(scratch, 'bot-excepted')
    makeDivergedBotDir(botDir, (entry) => {
      entry.issue = 2067
      entry.exceptionReason = 'synthetic documented exception'
      entry.exceptionKbProof = KB_PROOF
    })

    const report = computeParityMetrics({ botDir, dllCoverageOverride: PASSING_TIER3 })
    expect(report.tier1.documentedExceptions).toEqual([
      {
        name: EXCEPTED_CELL,
        source: 'bot',
        cellId: EXCEPTED_CELL,
        group: 'G1',
        outcome: 'diverged',
        issue: 2067,
        exceptionKbProof: KB_PROOF,
        exceptionReason: 'synthetic documented exception',
      },
    ])
    // Not covered: one zero-divergence recording / cell fewer than the live tree.
    expect(report.tier1.bot.zeroDivergenceCount).toBe(liveReport.tier1.bot.zeroDivergenceCount - 1)
    expect(report.tier1.botCatalog.zeroDivergenceCells).toBe(
      liveReport.tier1.botCatalog.zeroDivergenceCells - 1,
    )
    expect(report.tier1.botCatalog.divergedCells).toBe(1)
    expect(report.tier1.botCatalog.exceptedCells).toBe(1)
    expect(report.tier1.botCatalog.byGroup.find((g) => g.group === 'G1')).toMatchObject({
      divergedCells: 1,
      exceptedCells: 1,
    })
    expect(liveReport.tier1.documentedExceptions).toEqual([])
    expect(liveReport.tier1.botCatalog.exceptedCells).toBe(0)

    const md = renderCoverageMarkdownSection(report)
    expect(md).toContain('已登记例外（documented exceptions）：1')
    expect(md).toContain(`| \`${EXCEPTED_CELL}\` | bot | G1 | EXCEPTION（diverged） | #2067 | \`${KB_PROOF}\` |`)
    expect(renderCoverageMarkdownSection(liveReport)).toContain(
      '已登记例外（documented exceptions）：0',
    )

    // The S2C classification compares the trace with the recorded stream; no kernel replay.
    const clusters = await clusterPlayDivergences({ dirs: [botDir], inspectUnitState: () => null })
    expect(clusters.totalDocumentedExceptions).toBe(1)
    expect(clusters.clusterCount).toBe(1)
    expect(clusters.activeUnexceptedClusterCount).toBe(0)
    expect(clusters.fullyExceptedClusterCount).toBe(1)
    expect(clusters.clusters[0]).toMatchObject({ exceptedCount: 1, unexceptedCount: 0 })
    expect(clusters.clusters[0]!.recordings[0]).toMatchObject({
      name: EXCEPTED_CELL,
      isDocumentedException: true,
      exceptionKbProof: KB_PROOF,
    })
    const clusterMd = formatClusterReportMarkdown(clusters)
    expect(clusterMd).toContain('**Active unexcepted clusters**: **0**')
    expect(clusterMd).toContain('**Documented exceptions**: **1**')
    expect(clusterMd).toContain('- **Status**: EXCEPTED')
    expect(clusterMd).toContain('EXCEPTION: synthetic documented exception')

    // The same divergence without the exception fields is an active, unexcepted cluster.
    const plainDir = join(scratch, 'bot-plain-divergence')
    makeDivergedBotDir(plainDir, () => undefined)
    const plain = await clusterPlayDivergences({ dirs: [plainDir], inspectUnitState: () => null })
    expect(plain.activeUnexceptedClusterCount).toBe(1)
    expect(plain.totalDocumentedExceptions).toBe(0)
    expect(formatClusterReportMarkdown(plain)).toContain('- **Status**: ACTIVE')
  }, 300_000)

  it('D4: both tools reject an exception without kb proof or with a proof missing on disk', async () => {
    for (const [label, proof] of [
      ['no-proof', undefined],
      ['missing-file', 'kb/quests/this-proof-does-not-exist-113c.md'],
    ] as const) {
      const botDir = join(scratch, `bot-bad-exception-${label}`)
      makeDivergedBotDir(botDir, (entry) => {
        entry.issue = 2067
        entry.exceptionReason = 'probe: no kb proof at all'
        if (proof !== undefined) entry.exceptionKbProof = proof
      })
      expect(
        () => computeParityMetrics({ botDir, dllCoverageOverride: PASSING_TIER3 }),
        label,
      ).toThrow(/exceptionKbProof|Invalid documented exception/)
      await expect(clusterPlayDivergences({ dirs: [botDir] }), label).rejects.toThrow(
        /exceptionKbProof|Invalid documented exception/,
      )
    }
  }, 300_000)

  it('D6: a recording never satisfies a cell of another catalog or another group', () => {
    const act1 = loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH)
    const act2Cell = {
      ...(act1.cells[0] as unknown as ActCatalogCell),
      cellId: EXCEPTED_CELL,
      group: 'A2G1',
    } as ActCatalogCell
    const act2: ActCatalogDocument = {
      schemaVersion: 1,
      act: 2,
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [act2Cell],
    }
    // The same cellId in two catalogs is refused outright.
    expect(() => computeBotCatalogProgress(botManifest, [act1, act2])).toThrow(
      /cellId "g1-blood-moor-paladin" appears in more than one catalog cell/,
    )

    // An Act 2 cell with its own id but a recording that belongs to group G1.
    const act1CellIds = new Set(act1.cells.map((c) => c.cellId))
    const act1Recordings = botManifest.recordings.filter((r) => act1CellIds.has(r.name))
    const renamed: ActCatalogDocument = {
      ...act2,
      cells: [{ ...act2Cell, cellId: 'a2g1-own-cell' }],
    }
    const strayRecording: PlayRecordingManifest = {
      recordings: [
        ...act1Recordings,
        {
          ...botManifest.recordings.find((r) => r.name === EXCEPTED_CELL)!,
          name: 'a2g1-own-cell',
          cellId: 'a2g1-own-cell',
          group: 'G1',
        },
      ],
    }
    const progress = computeBotCatalogProgress(strayRecording, [act1, renamed])
    expect(progress.totalCells).toBe(29)
    expect(progress.zeroDivergenceCells).toBe(28)
    expect(progress.byGroup.find((g) => g.group === 'A2G1')).toMatchObject({
      totalCells: 1,
      zeroDivergenceCells: 0,
      unrunCells: 1,
    })
    expect(progress.extraBotRecordingsOutsideCatalog).toEqual(['a2g1-own-cell'])
  })
})

describe('[#2067] m2: catalog goal runner registry', () => {
  const baseCell = (overrides: Partial<ActCatalogCell>): ActCatalogCell =>
    ({
      cellId: 'synthetic-cell',
      group: 'A2G1',
      title: 'synthetic',
      prereqSave: 'tests/fixtures/oracle/saves/k4-act2-quest.d2s',
      seed: 1,
      difficulty: 0,
      maxFrames: 100,
      goal: 'visit-and-clear-levels',
      targetLevels: [40],
      expectedMonsters: [],
      expectedSkills: [],
      expectedQuestMilestones: [],
      ...overrides,
    }) as ActCatalogCell

  it('maps every catalog group to its Act scope', () => {
    expect(catalogGroupToActScope('G3')).toBe(1)
    expect(catalogGroupToActScope('A2G5')).toBe(2)
    expect(catalogGroupToActScope('A3G1')).toBe(3)
    expect(catalogGroupToActScope('A4G2')).toBe(4)
    expect(catalogGroupToActScope('A5G4')).toBe(5)
    expect(catalogGroupToActScope('COW')).toBe('cow')
    expect(() => catalogGroupToActScope('G7')).toThrow(RangeError)
  })

  it('has a runner for every Act 1 goal and for the generic goal in every other scope', () => {
    const registered = listRegisteredCatalogGoalRunners()
    for (const key of [
      '1:visit-and-clear-levels',
      '1:quest-a1q1-den-of-evil',
      '1:quest-a1q6-andariel-and-act2',
      '2:visit-and-clear-levels',
      '3:visit-and-clear-levels',
      '4:visit-and-clear-levels',
      '5:visit-and-clear-levels',
      'cow:visit-and-clear-levels',
    ]) {
      expect(registered, key).toContain(key)
    }
    expect(resolveCatalogGoalRunner(baseCell({ group: 'A2G1' }))).toBeDefined()
    expect(resolveCatalogGoalRunner(baseCell({ group: 'COW' }))).toBeDefined()
    expect(resolveCatalogGoalRunner(baseCell({ group: 'G1', goal: 'quest-a1q1-den-of-evil' }))).toBeDefined()
  })

  it('names the registry when a goal has no runner, and runs a goal once one is registered', () => {
    const driver = {} as BotDriver
    // An Act 1 quest goal is not a runner for an Act 3 cell.
    expect(() =>
      defaultRunCatalogGoal(driver, baseCell({ group: 'A3G1', goal: 'quest-a1q1-den-of-evil' })),
    ).toThrow(/No goal runner is registered for goal "quest-a1q1-den-of-evil" in group "A3G1"/)

    // Use a synthetic goal name so registering a real Act 5 / Cow runner never collides with it.
    const syntheticGoal = 'quest-unregistered-synthetic' as unknown as ActCatalogCell['goal']
    const cell = baseCell({ group: 'A5G5', goal: syntheticGoal })
    expect(() => defaultRunCatalogGoal(driver, cell)).toThrow(/registerCatalogGoalRunner/)

    const calls: string[] = []
    const runner: CatalogGoalRunner = (_driver, c) => {
      calls.push(c.cellId)
      return {
        cellId: c.cellId,
        goal: c.goal,
        framesUsed: 0,
        visitedLevels: [],
        finalAreaId: 109,
        questCheckpoints: 0,
        notes: [],
      }
    }
    registerCatalogGoalRunner(5, syntheticGoal, runner)
    expect(defaultRunCatalogGoal(driver, cell).finalAreaId).toBe(109)
    expect(calls).toEqual(['synthetic-cell'])
    // Registered for Act 5 only.
    expect(() =>
      defaultRunCatalogGoal(driver, baseCell({ group: 'A2G1', goal: syntheticGoal })),
    ).toThrow(/No goal runner is registered/)
  })
})

describe('[#2067] m5: ungrounded quest milestone masks fail loudly and never earn bitmask credit', () => {
  const allMilestones = QUEST_CHAIN_DEFINITIONS.flatMap((c) => c.milestones)
  const groundedMilestones = allMilestones.filter((m) => !UNGROUNDED_QUEST_MILESTONE_IDS.has(m.milestoneId))
  const ungroundedMilestones = allMilestones.filter((m) => UNGROUNDED_QUEST_MILESTONE_IDS.has(m.milestoneId))

  const buildQuestPacketHex = (opcode: 0x28 | 0x29, wordIndex: number, value: number): string => {
    const buf = new Uint8Array(opcode === 0x28 ? 103 : 97)
    buf[0] = opcode
    const wordStart = opcode === 0x28 ? 7 : 1
    buf[wordStart + wordIndex * 2] = value & 0xff
    buf[wordStart + wordIndex * 2 + 1] = (value >>> 8) & 0xff
    return Buffer.from(buf).toString('hex')
  }

  it('exports UNGROUNDED_QUEST_MILESTONE_IDS in exact sync with mask sources (18 ungrounded, 66 grounded)', () => {
    expect(allMilestones).toHaveLength(84)
    expect(UNGROUNDED_QUEST_MILESTONE_IDS.size).toBe(18)
    expect(ungroundedMilestones).toHaveLength(18)
    expect(groundedMilestones).toHaveLength(66)
    expect([...UNGROUNDED_QUEST_MILESTONE_IDS].sort()).toEqual(
      [...UNSOURCED_QUEST_MILESTONE_IDS].sort(),
    )
    expect(
      Object.entries(QUEST_MILESTONE_MASK_SOURCES)
        .filter(([, src]) => src.source === 'none')
        .map(([id]) => id)
        .sort(),
    ).toEqual([...UNGROUNDED_QUEST_MILESTONE_IDS].sort())
    expect(UNGROUNDED_QUEST_MILESTONE_MASKS.size).toBe(18)
  })

  it('assertQuestMilestoneMaskGrounded rejects all 18 ungrounded IDs and placeholder aliases while accepting all 66 grounded milestones', () => {
    for (const ms of ungroundedMilestones) {
      expect(isQuestMilestoneMaskGrounded(ms.milestoneId), ms.milestoneId).toBe(false)
      expect(isQuestMilestoneMaskGrounded(ms), ms.milestoneId).toBe(false)
      expect(() => assertQuestMilestoneMaskGrounded(ms.milestoneId), ms.milestoneId).toThrow(
        UngroundedQuestMilestoneMaskError,
      )
      expect(() => assertQuestMilestoneMaskGrounded(ms, 'Cell "probe"'), ms.milestoneId).toThrow(
        /no sourced quest-word mask.*evaluateMilestoneOnTrace/,
      )
      // Renamed alias trying to smuggle the same ungrounded (word, mask) pair also fails loudly.
      expect(
        () =>
          assertQuestMilestoneMaskGrounded(
            {
              milestoneId: `alias-${ms.milestoneId}`,
              questWordIndex: ms.questWordIndex,
              requiredBitsMask: ms.requiredBitsMask,
            },
            'Cell "probe"',
          ),
        `alias-${ms.milestoneId}`,
      ).toThrow(UngroundedQuestMilestoneMaskError)
    }

    // All 66 grounded milestones (19 Act 1 K7 + 47 grounded Acts 2-5 & Cow) pass.
    for (const ms of groundedMilestones) {
      expect(isQuestMilestoneMaskGrounded(ms.milestoneId), ms.milestoneId).toBe(true)
      expect(isQuestMilestoneMaskGrounded(ms), ms.milestoneId).toBe(true)
      expect(() => assertQuestMilestoneMaskGrounded(ms.milestoneId), ms.milestoneId).not.toThrow()
      expect(() => assertQuestMilestoneMaskGrounded(ms), ms.milestoneId).not.toThrow()
    }
    // `a5q3-find-anya` sets no player quest-word bit in 1.13c D2Game.dll (per-game fState=4 / S2C 0x5D 21 00 03 only).
    expect(isQuestMilestoneMaskGrounded('a5q3-find-anya')).toBe(false)
    expect(() =>
      assertQuestMilestoneMaskGrounded({
        milestoneId: 'a5q3-find-anya',
        questWordIndex: 37,
        requiredBitsMask: 0x0010,
      }),
    ).toThrow(UngroundedQuestMilestoneMaskError)

    // Unknown string milestone ID fails loudly too.
    expect(isQuestMilestoneMaskGrounded('does-not-exist')).toBe(false)
    expect(() => assertQuestMilestoneMaskGrounded('does-not-exist')).toThrow(
      UngroundedQuestMilestoneMaskError,
    )
  })

  it('evaluateMilestoneOnTrace never credits any of the 18 ungrounded milestones from S2C 0x28 or 0x29 bitmasks', () => {
    for (const ms of ungroundedMilestones) {
      for (const opcode of [0x28, 0x29] as const) {
        const ndjson = [
          JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true }),
          JSON.stringify({
            frame: 3,
            t0: [[1, 1, 5, 5000, 4500, 1, 2, 1]],
            t1: [],
            s2c: [buildQuestPacketHex(opcode, ms.questWordIndex, 0)],
          }),
          JSON.stringify({
            frame: 25,
            t0: [[1, 1, 5, 5000, 4500, 1, 2, 1]],
            t1: [],
            s2c: [buildQuestPacketHex(opcode, ms.questWordIndex, ms.requiredBitsMask)],
          }),
        ].join('\n')
        const trace = extractTraceEvidence(ndjson, `ungrounded-${ms.milestoneId}-${opcode.toString(16)}`, {
          initialQuestWords: new Array<number>(48).fill(0),
          initialItemCodes: [],
        })
        expect(
          evaluateMilestoneOnTrace(trace, ms),
          `${ms.milestoneId} via 0x${opcode.toString(16)}`,
        ).toBeNull()
      }
    }
  })
})
