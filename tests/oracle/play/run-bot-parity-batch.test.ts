/**
 * Comprehensive unit & real-Wine E2E tests for `#2057`:
 * - Act 1 Normal goal runners (`tools/oracle/bot/goals.ts`)
 * - Resumable parallel batch parity pipeline (`tools/oracle/run-bot-parity-batch.ts`)
 *
 * All tests operate strictly inside ephemeral `mkdtempSync` directories and never modify
 * committed fixtures under `tests/fixtures/oracle/play/bot-recordings/`.
 */

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { writeD2sChecksum, type LocalAreaBootstrapResolver } from '../../../src/netproto/index.ts'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import type { Act1CatalogCell, Act1CatalogDocument } from '../../../tools/oracle/act1-catalog-schema.ts'
import type { ActCatalogCell, ActCatalogDocument } from '../../../tools/oracle/act-catalog-schema.ts'
import {
  ACT1_NPC_AND_BOSS_IDS,
  BotDriver,
  findAct1LevelPath,
  performCharsiImbue,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  runAct1CatalogGoal,
} from '../../../tools/oracle/bot/index.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import {
  auditPlayRecordingDirectory,
  readPlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  QUEST_CHAIN_DEFINITIONS,
  UNGROUNDED_QUEST_MILESTONE_IDS,
  UngroundedQuestMilestoneMaskError,
} from '../../../tools/oracle/report-parity-metrics.ts'
import {
  DEFAULT_BOT_BATCH_CONCURRENCY,
  assertCellsUseOnlySourcedMilestoneMasks,
  extractBlockedFunctionVa,
  inspectDllTraceCoverage,
  parseBotParityBatchCli,
  runBotParityBatch,
  runHeadlessWineForBundle,
  sanitizeBlockedError,
  type WineOracleRunOutput,
  type WineOracleRunRequest,
} from '../../../tools/oracle/run-bot-parity-batch.ts'
import {
  checkDeterministicGzipHeader,
  gzipDeterministic113c,
} from '../../../tools/oracle/k6/collect-play-coverage.ts'
import {
  countLeakedPrefixDirs,
  createWinePrefixPool,
  type WinePrefixPool,
} from '../../../tools/oracle/wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K7_FRESH_SAVE = 'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s'
const K7_OUTER_CLOISTER_SAVE = 'tests/fixtures/oracle/saves/k7/k7-a1-wp-outercloister-jail.d2s'
const K7_ANDARIEL_DONE_SAVE = 'tests/fixtures/oracle/saves/k7/k7-a1-q6-andariel-done.d2s'

function makeTestCatalog(cells: readonly Act1CatalogCell[]): Act1CatalogDocument {
  return {
    schemaVersion: 1,
    act: 1,
    difficulty: 0,
    excludedLevels: [39],
    cells,
  }
}

function writeTestCatalog(dir: string, filename: string, cells: readonly Act1CatalogCell[]): string {
  const catalogPath = join(dir, filename)
  writeFileSync(catalogPath, `${JSON.stringify(makeTestCatalog(cells), null, 2)}\n`, 'utf8')
  return catalogPath
}

function makeShortTownCell(cellId: string, seed = 12345): Act1CatalogCell {
  return {
    cellId,
    group: 'G1',
    title: `Synthetic short town cell (${cellId})`,
    prereqSave: K7_FRESH_SAVE,
    seed,
    difficulty: 0,
    maxFrames: 60,
    goal: 'visit-and-clear-levels',
    targetLevels: [1],
    expectedMonsters: [],
    expectedSkills: [47],
    expectedQuestMilestones: [],
    params: {
      clearRoomsPerLevel: 1,
      returnToTown: false,
      primarySkillId: 47,
    },
  }
}

/** Tamper a single F10 S2C packet inside a real DLL trace so `compareOracleWithRecording` diverges at F10. */
function injectPacketDivergenceAtFrame(oracleText: string, frame: number): string {
  const lines = oracleText.split('\n')
  const updated = lines.map((line) => {
    if (line.startsWith(`{"frame":${String(frame)},`)) {
      const row = JSON.parse(line) as { frame: number; s2c?: string[] }
      return JSON.stringify({ ...row, s2c: [...(row.s2c ?? []), '8a010203'] })
    }
    return line
  })
  return updated.join('\n')
}

/** Tamper a single frame's `t0[0]` player x-coordinate so `createUnitStateProbe` diverges at that frame. */
function injectStateDivergenceAtFrame(oracleText: string, frame: number): string {
  const lines = oracleText.split('\n')
  const updated = lines.map((line) => {
    if (line.startsWith(`{"frame":${String(frame)},`)) {
      const row = JSON.parse(line) as { frame: number; t0?: number[][] }
      const mutatedT0 = (row.t0 ?? []).map((u, idx) =>
        idx === 0 ? [u[0]!, u[1]!, u[2]!, u[3]! + 1, u[4]!, u[5]!, u[6]!, ...u.slice(7)] : u,
      )
      return JSON.stringify({ ...row, t0: mutatedT0 })
    }
    return line
  })
  return updated.join('\n')
}

describe('[#2057] CLI parser, pre-flight validation, Act 1 graph & helper utilities', () => {
  it('parses all supported flags and enforces strict CLI validation', () => {
    expect(DEFAULT_BOT_BATCH_CONCURRENCY).toBe(4)

    const parsed = parseBotParityBatchCli([
      '--catalog',
      'tools/oracle/act1-normal-catalog.json',
      '--out-dir',
      '/tmp/out',
      '--cells',
      'g1-town-and-blood-moor,g1-a1q1-den-of-evil',
      '--group',
      'G1,G2',
      '--concurrency',
      '6',
      '--reset-cell',
      'g1-a1q1-den-of-evil',
      '--rerecord-dll',
      '--json',
    ])
    expect(parsed.catalogPath).toBe('tools/oracle/act1-normal-catalog.json')
    expect(parsed.outDir).toBe('/tmp/out')
    expect(parsed.cells).toEqual(['g1-town-and-blood-moor', 'g1-a1q1-den-of-evil'])
    expect(parsed.groups).toEqual(['G1', 'G2'])
    expect(parsed.concurrency).toBe(6)
    expect(parsed.resetCells).toEqual(['g1-a1q1-den-of-evil'])
    expect(parsed.rerecordDll).toBe(true)
    expect(parsed.json).toBe(true)
    expect(parsed.resume).toBe(false)

    // Reject unknown flags, invalid concurrency, invalid group, positional args, and conflicting resume combos.
    expect(() => parseBotParityBatchCli(['--unknown-flag'])).toThrow(/Unknown option/)
    expect(() => parseBotParityBatchCli(['unexpected-arg'])).toThrow(/Unexpected positional/)
    expect(() => parseBotParityBatchCli(['--concurrency', '0'])).toThrow(/--concurrency/)
    expect(() => parseBotParityBatchCli(['--concurrency', '17'])).toThrow(/--concurrency/)
    expect(() => parseBotParityBatchCli(['--concurrency', '-2'])).toThrow(/--concurrency/)
    expect(() => parseBotParityBatchCli(['--concurrency', 'abc'])).toThrow(/--concurrency/)
    expect(() => parseBotParityBatchCli(['--concurrency', '2.5'])).toThrow(/--concurrency/)
    expect(() => parseBotParityBatchCli(['--group', 'G7'])).toThrow(/--group/)
    expect(() => parseBotParityBatchCli(['--resume', '--only-diverged'])).toThrow(/Cannot combine/)
    expect(() => parseBotParityBatchCli(['--resume', '--only-blocked'])).toThrow(/Cannot combine/)
    expect(() => parseBotParityBatchCli(['--cells'])).toThrow(/requires a value/)
  })

  it('extracts 1.13c DLL VAs and scrubs PII paths cleanly from blocked errors', () => {
    expect(extractBlockedFunctionVa(new Error('Unported handler at 0x6fc8abcd'))).toBe('0x6FC8ABCD')
    expect(extractBlockedFunctionVa(new Error('Assert in D2Common 0x6fd51234'))).toBe('0x6FD51234')
    expect(extractBlockedFunctionVa(new Error('Generic error without VA'))).toBeUndefined()

    const longErr = new Error(
      `Failed inside ${REPO_ROOT}/src/server/foo.ts\n  at /home/exampleuser/secret/${'x'.repeat(300)}`,
    )
    const scrubbed = sanitizeBlockedError(longErr)
    expect(scrubbed.length).toBeLessThanOrEqual(240)
    expect(scrubbed).not.toContain('\n')
    expect(scrubbed).not.toContain('exampleuser')
    expect(scrubbed).toContain('<repo>')
  })

  it('connects all Act 1 Normal non-portal levels (1..37) deterministically via findAct1LevelPath', () => {
    // Every level 1..37 is reachable from Rogue Encampment (L1) via outdoor & warp edges.
    for (let lvl = 1; lvl <= 37; lvl++) {
      const path = findAct1LevelPath(1, lvl)
      expect(path, `expected path from L1 to L${String(lvl)}`).not.toBeNull()
    }
    // Verify key multi-step Act 1 routes & exact edge kinds.
    expect(findAct1LevelPath(1, 8)).toEqual([
      { to: 2, kind: 'outdoor' },
      { to: 8, kind: 'warp' },
    ])
    expect(findAct1LevelPath(27, 16)).toEqual([
      { to: 26, kind: 'outdoor' },
      { to: 7, kind: 'outdoor' },
      { to: 12, kind: 'warp' },
      { to: 16, kind: 'warp' },
    ])
    expect(findAct1LevelPath(6, 25)).toEqual([
      { to: 20, kind: 'warp' },
      { to: 21, kind: 'warp' },
      { to: 22, kind: 'warp' },
      { to: 23, kind: 'warp' },
      { to: 24, kind: 'warp' },
      { to: 25, kind: 'warp' },
    ])
    expect(findAct1LevelPath(32, 37)).toEqual([
      { to: 33, kind: 'outdoor' },
      { to: 34, kind: 'warp' },
      { to: 35, kind: 'warp' },
      { to: 36, kind: 'warp' },
      { to: 37, kind: 'warp' },
    ])
  })

  it('rejects missing prereqSave on disk and unknown --cells/--reset-cell IDs during pre-flight', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-preflight-'))
    try {
      const outDir = join(tmpDir, 'out')
      const missingSaveCell: Act1CatalogCell = {
        ...makeShortTownCell('g1-missing-save'),
        prereqSave: 'tests/fixtures/oracle/saves/does-not-exist-9999.d2s',
      }
      const missingCat = writeTestCatalog(tmpDir, 'missing-save.json', [missingSaveCell])
      await expect(
        runBotParityBatch({ catalogPath: missingCat, outDir }),
      ).rejects.toThrow(/Missing prerequisite save on disk/)

      const validCat = writeTestCatalog(tmpDir, 'valid.json', [makeShortTownCell('g1-valid-cell')])
      await expect(
        runBotParityBatch({ catalogPath: validCat, outDir, cells: ['g1-no-such-cell'] }),
      ).rejects.toThrow(/Unknown cellId in --cells/)
      await expect(
        runBotParityBatch({ catalogPath: validCat, outDir, resetCells: ['g1-no-such-cell'] }),
      ).rejects.toThrow(/Unknown cellId in --reset-cell/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('detects missing targetLevels and missing quest milestones in trace coverage audit', () => {
    const cell: Act1CatalogCell = {
      ...makeShortTownCell('g1-cov-check'),
      targetLevels: [1, 2, 8],
      expectedQuestMilestones: [
        {
          questWordIndex: 1,
          requiredBitsMask: 0x0010,
          milestoneId: 'a1q1-enter-den',
          description: 'Enter Den of Evil',
        },
        {
          questWordIndex: 1,
          requiredBitsMask: 0x2001,
          milestoneId: 'a1q1-akara-reward',
          description: 'Akara reward',
        },
      ],
    }
    // Build a minimal 103B S2C 0x28 hex payload with word 1 = 0x0010 (entered Den, NOT rewarded).
    const pkt28 = new Uint8Array(103)
    pkt28[0] = 0x28
    pkt28[7 + 1 * 2] = 0x10
    pkt28[7 + 1 * 2 + 1] = 0x00
    const hex28 = Buffer.from(pkt28).toString('hex')
    const fakeTrace = [
      '{"format":"d2oracle/1"}',
      JSON.stringify({ frame: 3, t0: [[1, 1, 1, 5090, 5050, 0, 0, 1]], s2c: [hex28] }),
      JSON.stringify({ frame: 4, t0: [[1, 1, 1, 5095, 5050, 0, 0, 2]], s2c: [] }),
    ].join('\n')

    const cov = inspectDllTraceCoverage(fakeTrace, cell)
    expect(cov.observedLevels).toEqual([1, 2])
    expect(cov.missingTargetLevels).toEqual([8])
    expect(cov.missingQuestMilestones).toEqual(['a1q1-akara-reward'])
  })
})

describe('[#2057] Batch parity pipeline E2E (real headless Wine, 3 outcomes, freeze, resume, cleanup)', () => {
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
    expect(mapService.getDrlgBundleData()).not.toBeNull()
    resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
  }, 60_000)

  it(
    'executes real headless Wine zero-divergence + diverged + blocked cells, cleans up $OUT.d/temp dirs, and enforces --resume / --only-* / input freeze / --reset-cell',
    async () => {
      expect(isOracleToolchainAvailable113c()).toBe(true)

      const tmpRoot = mkdtempSync(join(tmpdir(), 'd2w-batch-e2e-'))
      const outDir = join(tmpRoot, 'bot-recordings')
      const scratchDir = join(tmpRoot, 'scratch')
      try {
        // Cell 1: Real Rogue Encampment -> Blood Moor combat -> return to town via REAL headless Wine!
        const zeroCell: Act1CatalogCell = {
          cellId: 'g1-e2e-zero-blood-moor',
          group: 'G1',
          title: 'Real Wine E2E Rogue Encampment and Blood Moor combat',
          prereqSave: K7_FRESH_SAVE,
          seed: 12345,
          difficulty: 0,
          maxFrames: 1800,
          goal: 'visit-and-clear-levels',
          targetLevels: [1, 2],
          expectedMonsters: [5, 19, 63],
          expectedSkills: [36, 47, 53],
          expectedQuestMilestones: [],
          params: {
            clearRoomsPerLevel: 1,
            returnToTown: true,
            primarySkillId: 47,
          },
        }
        // Cell 2: Diverged cell (real TS bot + real Wine trace with injected F10 S2C mismatch).
        const divergedCell = makeShortTownCell('g1-e2e-diverged-town', 23456)
        // Cell 3: Blocked cell (simulates unported kernel VA 0x6FC8ABCD).
        const blockedCell = makeShortTownCell('g1-e2e-blocked-va', 34567)

        const catalogPath = writeTestCatalog(tmpRoot, 'catalog-3.json', [
          zeroCell,
          divergedCell,
          blockedCell,
        ])

        let goalCallsByCell = new Map<string, number>()
        let wineCallsByCell = new Map<string, number>()
        let frozenClock = 0
        let shouldFailBlocked = true
        let tamperDivergedFrame: number | null = 10
        let cachedTownTrace: WineOracleRunOutput | null = null

        const bump = (map: Map<string, number>, key: string): void => {
          map.set(key, (map.get(key) ?? 0) + 1)
        }

        const makeHooks = () => ({
          resolveAreaBootstrap,
          getFrozenAt: () => `testsha@2026-12-06T00:00:0${String(++frozenClock)}Z`,
          runGoal: (driver: BotDriver, cell: ActCatalogCell) => {
            bump(goalCallsByCell, cell.cellId)
            if (cell.cellId === blockedCell.cellId && shouldFailBlocked) {
              throw new Error(
                `Unsupported Act 1 kernel VA 0x6fc8abcd invoked at ${REPO_ROOT}/src/server/test.ts`,
              )
            }
            if (cell.cellId === zeroCell.cellId) {
              return runAct1CatalogGoal(driver, cell as Act1CatalogCell)
            }
            // Fast deterministic town walk + C2S 0x40 checkpoint for short test cells.
            driver.stepFrames(1)
            driver.checkpointQuestLog()
            const plr = driver.observePlayer()
            driver.walkTo(plr.x + 6, plr.y, { maxFrames: 20 })
            driver.checkpointQuestLog()
            return {
              cellId: cell.cellId,
              goal: cell.goal,
              framesUsed: driver.frame - 2,
              visitedLevels: [1],
              finalAreaId: driver.currentAreaId,
              questCheckpoints: 2,
              notes: [],
            }
          },
          runWine: async (req: WineOracleRunRequest): Promise<WineOracleRunOutput> => {
            bump(wineCallsByCell, req.cell.cellId)
            if (req.cell.cellId === zeroCell.cellId) {
              // Run 100% REAL headless Wine oracle!
              return runHeadlessWineForBundle(req)
            }
            // Run real headless Wine once for the short town cell and reuse/tamper cleanly.
            const realOut =
              cachedTownTrace !== null && req.cell.cellId === divergedCell.cellId
                ? cachedTownTrace
                : await runHeadlessWineForBundle(req)
            if (req.cell.cellId === divergedCell.cellId && cachedTownTrace === null) {
              cachedTownTrace = realOut
            }
            if (req.cell.cellId === divergedCell.cellId && tamperDivergedFrame !== null) {
              const tampered = injectPacketDivergenceAtFrame(realOut.oracleText, tamperDivergedFrame)
              return { oracleText: tampered, rawBytes: Buffer.from(tampered, 'utf8') }
            }
            return realOut
          },
        })

        // --- Step 1: Initial parallel batch run (`concurrency: 2`) covering all 3 outcomes ---
        const run1 = await runBotParityBatch({
          catalogPath,
          outDir,
          workDir: scratchDir,
          concurrency: 2,
          hooks: makeHooks(),
        })

        expect(run1.counts).toEqual({
          totalSelected: 3,
          skipped: 0,
          executed: 3,
          zeroDivergence: 1,
          diverged: 1,
          blocked: 1,
        })

        // Verify real headless Wine zero-divergence cell achieved 0 S2C + 0 unit-state divergence
        // AND genuinely visited both L1 and L2!
        const resZero = run1.executed.find((r) => r.cellId === zeroCell.cellId)!
        expect(resZero.outcome).toBe('zero-divergence')
        expect(resZero.dllFramesCompared).toBeGreaterThan(50)
        expect(resZero.dllMatchingFrames).toBe(resZero.dllFramesCompared)
        expect(resZero.dllFirstDivergence).toBeNull()
        expect(resZero.dllFirstStateDivergence).toBeNull()
        expect(resZero.botInvoked).toBe(true)
        expect(resZero.wineInvoked).toBe(true)
        expect(resZero.inputsFrozen).toBe(false)
        expect(resZero.warnings).toEqual([])
        expect(existsSync(join(outDir, `${zeroCell.cellId}.d2play.json`))).toBe(true)
        expect(existsSync(join(outDir, `${zeroCell.cellId}.dll-trace.ndjson.gz`))).toBe(true)

        // Verify diverged cell recorded exact F10 divergence & kept both artifacts on disk.
        const resDiv = run1.executed.find((r) => r.cellId === divergedCell.cellId)!
        expect(resDiv.outcome).toBe('diverged')
        expect(resDiv.dllFirstDivergence).toBe(10)
        expect(resDiv.dllFirstStateDivergence).toBeNull()
        expect(existsSync(join(outDir, `${divergedCell.cellId}.d2play.json`))).toBe(true)
        expect(existsSync(join(outDir, `${divergedCell.cellId}.dll-trace.ndjson.gz`))).toBe(true)

        // Verify blocked cell extracted VA `0x6FC8ABCD`, scrubbed PII, and left NO orphan files.
        const resBlocked = run1.executed.find((r) => r.cellId === blockedCell.cellId)!
        expect(resBlocked.outcome).toBe('blocked')
        expect(resBlocked.blockedFunction).toBe('0x6FC8ABCD')
        expect(resBlocked.blockedError).toContain('0x6fc8abcd')
        expect(resBlocked.blockedError).toContain('<repo>')
        expect(resBlocked.blockedError!.length).toBeLessThanOrEqual(240)
        expect(existsSync(join(outDir, `${blockedCell.cellId}.d2play.json`))).toBe(false)
        expect(existsSync(join(outDir, `${blockedCell.cellId}.dll-trace.ndjson.gz`))).toBe(false)

        // Verify directory & manifest audit passes with 0 errors and ZERO leaked raw .ndjson or $OUT.d!
        const audit1 = auditPlayRecordingDirectory(outDir, 'bot')
        expect(audit1.errors).toEqual([])
        const outEntries = readdirSync(outDir)
        expect(outEntries.some((f) => f.endsWith('.ndjson'))).toBe(false)
        expect(outEntries.some((f) => f.endsWith('.ndjson.d'))).toBe(false)
        expect(readdirSync(scratchDir)).toEqual([])

        // Snapshot frozen inputs & frozenAt of divergedCell for freeze checks below.
        const frozenBundleBefore = parsePlayRecordingBundle113c(
          JSON.parse(readFileSync(join(outDir, `${divergedCell.cellId}.d2play.json`), 'utf8')),
        )
        const frozenAtBefore = readPlayRecordingManifest(outDir).recordings.find(
          (e) => e.name === divergedCell.cellId,
        )!.frozenAt
        expect(frozenAtBefore).toBeDefined()

        // --- Step 2: `--resume` skips ALL 3 already-recorded cells (zero-divergence, diverged, blocked) ---
        goalCallsByCell = new Map()
        wineCallsByCell = new Map()
        const newCell = makeShortTownCell('g1-e2e-new-after-resume', 45678)
        const catalog4Path = writeTestCatalog(tmpRoot, 'catalog-4.json', [
          zeroCell,
          divergedCell,
          blockedCell,
          newCell,
        ])

        const runResume = await runBotParityBatch({
          catalogPath: catalog4Path,
          outDir,
          workDir: scratchDir,
          concurrency: 2,
          resume: true,
          hooks: makeHooks(),
        })
        expect(runResume.skippedCellIds).toEqual([
          zeroCell.cellId,
          divergedCell.cellId,
          blockedCell.cellId,
        ])
        expect(runResume.executed.map((r) => r.cellId)).toEqual([newCell.cellId])
        expect(goalCallsByCell.get(zeroCell.cellId)).toBeUndefined()
        expect(goalCallsByCell.get(divergedCell.cellId)).toBeUndefined()
        expect(goalCallsByCell.get(blockedCell.cellId)).toBeUndefined()
        expect(wineCallsByCell.get(zeroCell.cellId)).toBeUndefined()
        expect(wineCallsByCell.get(divergedCell.cellId)).toBeUndefined()
        expect(goalCallsByCell.get(newCell.cellId)).toBe(1)
        expect(runResume.executed[0]!.outcome).toBe('zero-divergence')

        // --- Step 3: Input Freeze + `--only-diverged` replays frozen inputs WITHOUT invoking bot or Wine ---
        goalCallsByCell = new Map()
        wineCallsByCell = new Map()
        const runOnlyDiv = await runBotParityBatch({
          catalogPath: catalog4Path,
          outDir,
          workDir: scratchDir,
          onlyDiverged: true,
          hooks: makeHooks(),
        })
        expect(runOnlyDiv.executed.map((r) => r.cellId)).toEqual([divergedCell.cellId])
        const frozenDivRes = runOnlyDiv.executed[0]!
        expect(frozenDivRes.inputsFrozen).toBe(true)
        expect(frozenDivRes.botInvoked).toBe(false)
        expect(frozenDivRes.wineInvoked).toBe(false)
        expect(frozenDivRes.frozenAt).toBe(frozenAtBefore)
        expect(goalCallsByCell.get(divergedCell.cellId)).toBeUndefined()
        expect(wineCallsByCell.get(divergedCell.cellId)).toBeUndefined()
        const frozenBundleAfter = parsePlayRecordingBundle113c(
          JSON.parse(readFileSync(join(outDir, `${divergedCell.cellId}.d2play.json`), 'utf8')),
        )
        expect(frozenBundleAfter.scenario.inputs).toEqual(frozenBundleBefore.scenario.inputs)

        // --- Step 4: `--rerecord-dll` on frozen cell re-runs Wine without invoking bot and detects regression ---
        goalCallsByCell = new Map()
        wineCallsByCell = new Map()
        tamperDivergedFrame = 5 // earlier than F10 -> regression warning!
        const runRerecord = await runBotParityBatch({
          catalogPath: catalog4Path,
          outDir,
          workDir: scratchDir,
          cells: [divergedCell.cellId],
          rerecordDll: true,
          hooks: makeHooks(),
        })
        const rerecordRes = runRerecord.executed[0]!
        expect(rerecordRes.inputsFrozen).toBe(true)
        expect(rerecordRes.botInvoked).toBe(false)
        expect(rerecordRes.wineInvoked).toBe(true)
        expect(rerecordRes.frozenAt).toBe(frozenAtBefore)
        expect(rerecordRes.dllFirstDivergence).toBe(5)
        expect(rerecordRes.warnings.some((w) => w.includes('REGRESSION'))).toBe(true)

        // --- Step 5: `--reset-cell` unfreezes inputs, re-runs bot & Wine, and refreshes `frozenAt` ---
        goalCallsByCell = new Map()
        wineCallsByCell = new Map()
        tamperDivergedFrame = null // now clean real Wine trace -> transitions to zero-divergence!
        const runReset = await runBotParityBatch({
          catalogPath: catalog4Path,
          outDir,
          workDir: scratchDir,
          cells: [divergedCell.cellId],
          resetCells: [divergedCell.cellId],
          hooks: makeHooks(),
        })
        const resetRes = runReset.executed[0]!
        expect(resetRes.inputsFrozen).toBe(false)
        expect(resetRes.botInvoked).toBe(true)
        expect(resetRes.wineInvoked).toBe(true)
        expect(resetRes.outcome).toBe('zero-divergence')
        expect(resetRes.frozenAt).not.toBe(frozenAtBefore)
        expect(goalCallsByCell.get(divergedCell.cellId)).toBe(1)
        expect(wineCallsByCell.get(divergedCell.cellId)).toBe(1)

        // --- Step 6: `--only-blocked` targets ONLY blocked cell; unblocking transitions cleanly to zero-divergence ---
        goalCallsByCell = new Map()
        wineCallsByCell = new Map()
        shouldFailBlocked = false
        const runOnlyBlocked = await runBotParityBatch({
          catalogPath: catalog4Path,
          outDir,
          workDir: scratchDir,
          onlyBlocked: true,
          hooks: makeHooks(),
        })
        expect(runOnlyBlocked.executed.map((r) => r.cellId)).toEqual([blockedCell.cellId])
        expect(runOnlyBlocked.executed[0]!.outcome).toBe('zero-divergence')
        expect(existsSync(join(outDir, `${blockedCell.cellId}.d2play.json`))).toBe(true)
        expect(existsSync(join(outDir, `${blockedCell.cellId}.dll-trace.ndjson.gz`))).toBe(true)

        // Final manifest & directory audit: all 4 entries are zero-divergence, sorted cleanly, 0 temp leaks!
        const finalAudit = auditPlayRecordingDirectory(outDir, 'bot')
        expect(finalAudit.errors).toEqual([])
        expect(finalAudit.manifest.recordings.length).toBe(4)
        for (const rec of finalAudit.manifest.recordings) {
          expect(rec.outcome).toBe('zero-divergence')
        }
        expect(readdirSync(scratchDir)).toEqual([])
        // Verify gunzipped zero-divergence trace parses cleanly and covers both L1 and L2.
        const zeroTraceText = gunzipSync(
          readFileSync(join(outDir, `${zeroCell.cellId}.dll-trace.ndjson.gz`)),
        ).toString('utf8')
        const zeroCov = inspectDllTraceCoverage(zeroTraceText, zeroCell)
        expect(zeroCov.missingTargetLevels).toEqual([])
        expect(zeroCov.observedLevels).toContain(1)
        expect(zeroCov.observedLevels).toContain(2)
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    },
    180_000,
  )

  it(
    'classifies unit-state-only divergence (S2C lockstep intact, t0 state diverged) cleanly as diverged',
    async () => {
      const tmpRoot = mkdtempSync(join(tmpdir(), 'd2w-batch-statediv-'))
      const outDir = join(tmpRoot, 'bot-recordings')
      try {
        const cell = makeShortTownCell('g1-state-only-div', 55555)
        const catalogPath = writeTestCatalog(tmpRoot, 'cat.json', [cell])
        const run = await runBotParityBatch({
          catalogPath,
          outDir,
          workDir: join(tmpRoot, 'scratch'),
          hooks: {
            resolveAreaBootstrap,
            runGoal: (driver, c) => {
              driver.stepFrames(1)
              driver.checkpointQuestLog()
              driver.stepFrames(15)
              return {
                cellId: c.cellId,
                goal: c.goal,
                framesUsed: driver.frame - 2,
                visitedLevels: [1],
                finalAreaId: 1,
                questCheckpoints: 1,
                notes: [],
              }
            },
            runWine: async (req) => {
              const realOut = await runHeadlessWineForBundle(req)
              const mutated = injectStateDivergenceAtFrame(realOut.oracleText, 8)
              return { oracleText: mutated, rawBytes: Buffer.from(mutated, 'utf8') }
            },
          },
        })
        const res = run.executed[0]!
        expect(res.outcome).toBe('diverged')
        expect(res.dllFirstDivergence).toBeNull()
        expect(res.dllFirstStateDivergence).toBe(8)
        expect(auditPlayRecordingDirectory(outDir, 'bot').errors).toEqual([])
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    },
    120_000,
  )

  it(
    'executes standalone A1Q6 Warriv Act 2 travel goal (`quest-a1q6-andariel-and-act2`) from `k7-a1-q6-andariel-done.d2s` to L40 Lut Gholein',
    () => {
      const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, K7_ANDARIEL_DONE_SAVE)))
      const standaloneQ6Cell: Act1CatalogCell = {
        cellId: 'g6-warriv-act2-standalone',
        group: 'G6',
        title: 'Standalone Warriv Act 2 travel from Andariel-done save',
        prereqSave: K7_ANDARIEL_DONE_SAVE,
        seed: 12345,
        difficulty: 0,
        maxFrames: 400,
        goal: 'quest-a1q6-andariel-and-act2',
        targetLevels: [32],
        expectedMonsters: [],
        expectedSkills: [47],
        expectedQuestMilestones: [],
        params: {
          primarySkillId: 47,
          travelToAct2: true,
        },
      }
      const driver = BotDriver.create({
        d2s,
        mapSeed: standaloneQ6Cell.seed,
        difficulty: 0,
        maxFrames: standaloneQ6Cell.maxFrames,
        resolveAreaBootstrap,
      })
      const summary = runAct1CatalogGoal(driver, standaloneQ6Cell)
      expect(summary.questCheckpoints).toBeGreaterThanOrEqual(2)
      expect(driver.currentAreaId).toBe(40)
      expect((readPlayerQuestWord(driver.adapter, 7) & 0x0001) !== 0).toBe(true)

      const exported = driver.finishAndExport(standaloneQ6Cell.cellId)
      expect(exported.replay.firstMismatch).toBeNull()
    },
    60_000,
  )

  it(
    'executes A1Q5 Charsi Imbue with C2S 0x19 while NPC interaction is open followed by C2S 0x38 + C2S 0x30 (avoiding cursor-busy C2S 0x13 rejection)',
    () => {
      // Load real K7 Outer Cloister save (which carries a normal white `cap`, quality 2) and arm
      // Normal A1Q5 quest word 3 bit 1 (`0x0002`, `QFLAG_REWARDPENDING` = Malus turned in).
      const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, K7_OUTER_CLOISTER_SAVE)))
      // Normal Woo! quest word 3 lives at file offset `0x159 + 3 * 2 = 0x15F` (verified in kb/save/).
      expect(d2s[0x14f]).toBe(0x57) // 'W'
      expect(d2s[0x150]).toBe(0x6f) // 'o'
      expect(d2s[0x151]).toBe(0x6f) // 'o'
      expect(d2s[0x152]).toBe(0x21) // '!'
      d2s[0x15f] = 0x02
      d2s[0x160] = 0x00
      writeD2sChecksum(d2s)

      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        maxFrames: 450,
        resolveAreaBootstrap,
      })
      driver.stepFrames(1)

      // Confirm precondition: A1Q5 reward pending (word 3 bit 1) and white normal `cap` in inventory.
      expect((readPlayerQuestWord(driver.adapter, 3) & 0x0002) !== 0).toBe(true)
      const capBefore = readPlayerInventoryItems(driver.adapter).find(
        (it) => it.isInventory && it.code === 'cap' && it.quality === 2,
      )
      expect(capBefore).toBeDefined()

      // Mirror `runQuestA1Q5ToolsOfTheTrade`: keep Charsi interaction open (`closeAfter: false`),
      // checkpoint quest log (`C2S 0x40`), then run `performCharsiImbue` (`C2S 0x19` -> `0x38` -> `0x30`).
      const opened = driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.CHARSI, {
        closeAfter: false,
        maxFrames: 240,
      })
      expect(opened).toBe(true)
      expect(driver.observePlayer().isInteracting).toBe(true)

      driver.checkpointQuestLog()
      expect(performCharsiImbue(driver, 'cap', { maxFrames: 120 })).toBe(true)
      driver.checkpointQuestLog()

      // Verify genuine 1.13c kernel imbue outcome:
      // 1. Interaction cleanly closed and cursor empty.
      const plrEnd = driver.observePlayer()
      expect(plrEnd.isInteracting).toBe(false)
      expect(plrEnd.cursorItemUnitId).toBe(0)
      // 2. Quest word 3 cleared bit 1 (`0x0002`) and set bit 0 (`0x0001`, reward granted).
      const word3After = readPlayerQuestWord(driver.adapter, 3)
      expect((word3After & 0x0001) !== 0).toBe(true)
      expect((word3After & 0x0002) === 0).toBe(true)
      // 3. The normal white `cap` (quality 2) was replaced by an imbued Rare `cap` (quality 6)!
      const capAfter = readPlayerInventoryItems(driver.adapter).find(
        (it) => it.isInventory && it.code === 'cap' && it.quality === 6,
      )
      expect(capAfter).toBeDefined()

      // 4. Verify exact C2S opcode ordering: `0x13` -> `0x2f` -> `0x19` -> `0x38` -> `0x30`
      //    (and zero `0x13` emitted after `0x19`!).
      const exported = driver.finishAndExport('g5-charsi-imbue-sequence')
      expect(exported.replay.firstMismatch).toBeNull()
      const opcodes = exported.bundle.scenario.inputs.map((inp) => inp.c2s.slice(0, 2).toLowerCase())
      const idx13 = opcodes.indexOf('13')
      const idx2f = opcodes.indexOf('2f')
      const idx19 = opcodes.indexOf('19')
      const idx38 = opcodes.indexOf('38')
      const idx30 = opcodes.indexOf('30')
      expect(idx13).toBeGreaterThanOrEqual(0)
      expect(idx2f).toBeGreaterThan(idx13)
      expect(idx19).toBeGreaterThan(idx2f)
      expect(idx38).toBeGreaterThan(idx19)
      expect(idx30).toBeGreaterThan(idx38)
      expect(opcodes.slice(idx19).includes('13')).toBe(false)
    },
    60_000,
  )
})

describe('[#2067] Multi-Act --act & --group CLI parsing and multi-catalog loading', () => {
  it('parses --act 1|2|3|4|5|cow|all and multi-Act --group values while rejecting invalid/conflicting flags', () => {
    expect(parseBotParityBatchCli(['--act', '2', '--group', 'A2G1,A2G5'])).toMatchObject({
      act: 2,
      groups: ['A2G1', 'A2G5'],
    })
    expect(parseBotParityBatchCli(['--act', 'cow', '--group', 'COW'])).toMatchObject({
      act: 'cow',
      groups: ['COW'],
    })
    expect(parseBotParityBatchCli(['--act', 'all', '--group', 'G1,A3G4,A4G2,A5G5,COW'])).toMatchObject(
      {
        act: 'all',
        groups: ['G1', 'A3G4', 'A4G2', 'A5G5', 'COW'],
      },
    )

    expect(() =>
      parseBotParityBatchCli(['--act', '2', '--catalog', 'tools/oracle/act2-normal-catalog.json']),
    ).toThrow(/Cannot combine --act with --catalog/)
    expect(() => parseBotParityBatchCli(['--act', '0'])).toThrow(/--act/)
    expect(() => parseBotParityBatchCli(['--act', '6'])).toThrow(/--act/)
    expect(() => parseBotParityBatchCli(['--act', 'hell'])).toThrow(/--act/)
    expect(() => parseBotParityBatchCli(['--group', 'G7'])).toThrow(/--group/)
    expect(() => parseBotParityBatchCli(['--group', 'A2G6'])).toThrow(/--group/)
    // Opt-in worker-exclusive Wine prefix pooling added in #2110 (default remains false).
    expect(parseBotParityBatchCli(['--act', '1']).poolWinePrefixes).toBe(false)
    expect(parseBotParityBatchCli(['--pool-wine-prefixes']).poolWinePrefixes).toBe(true)
    expect(() => parseBotParityBatchCli(['--unknown-batch-flag'])).toThrow(/Unknown option/)
  })

  it('loads multiple Act catalogs via --act all and fails fast on missing --act catalog', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-multiact-'))
    try {
      const catDir = join(tmpDir, 'catalogs')
      const outDir = join(tmpDir, 'out')
      writeFileSync(
        join(tmpDir, 'placeholder.txt'),
        'marker',
        'utf8',
      )
      const act1Doc: ActCatalogDocument = {
        schemaVersion: 1,
        act: 1,
        difficulty: 0,
        excludedLevels: [39],
        cells: [makeShortTownCell('g1-multi-a1')],
      }
      const act2Doc: ActCatalogDocument = {
        schemaVersion: 1,
        act: 2,
        difficulty: 0,
        excludedLevels: [133, 134, 135, 136],
        cells: [
          {
            cellId: 'a2g1-multi-a2',
            group: 'A2G1',
            title: 'Synthetic Act 2 cell',
            prereqSave: K7_FRESH_SAVE,
            seed: 12345,
            difficulty: 0,
            maxFrames: 60,
            goal: 'visit-and-clear-levels',
            targetLevels: [40],
            expectedMonsters: [],
            expectedSkills: [47],
            expectedQuestMilestones: [],
          },
        ],
      }
      const { mkdirSync } = await import('node:fs')
      mkdirSync(catDir, { recursive: true })
      writeFileSync(join(catDir, 'act1-normal-catalog.json'), JSON.stringify(act1Doc, null, 2))
      writeFileSync(join(catDir, 'act2-normal-catalog.json'), JSON.stringify(act2Doc, null, 2))

      // Missing catalog for `--act 3` throws loudly.
      await expect(
        runBotParityBatch({ act: 3, catalogDir: catDir, outDir }),
      ).rejects.toThrow(/Missing catalog for --act 3/)

      // Combining `act` + `catalogPath` throws loudly.
      await expect(
        runBotParityBatch({
          act: 2,
          catalogPath: join(catDir, 'act2-normal-catalog.json'),
          outDir,
        }),
      ).rejects.toThrow(/Cannot combine --act with --catalog/)

      // `--act all` with `--group A2G1` selects only the Act 2 cell (and skips nothing if onlyDiverged=true -> 0 selected).
      const reportAll = await runBotParityBatch({
        act: 'all',
        catalogDir: catDir,
        outDir,
        groups: ['A2G1'],
        onlyDiverged: true,
      })
      expect(reportAll.catalogPaths).toHaveLength(2)
      expect(reportAll.selectedCellIds).toEqual([])
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('fails loudly when any cell references any of the 16 ungrounded milestone masks while allowing all 68 grounded masks', async () => {
    const allMilestones = QUEST_CHAIN_DEFINITIONS.flatMap((c) =>
      c.milestones.map((m) => ({ actScope: c.actScope ?? 1, ms: m })),
    )
    const ungrounded = allMilestones.filter(({ ms }) =>
      UNGROUNDED_QUEST_MILESTONE_IDS.has(ms.milestoneId),
    )
    const grounded = allMilestones.filter(
      ({ ms }) => !UNGROUNDED_QUEST_MILESTONE_IDS.has(ms.milestoneId),
    )
    expect(ungrounded).toHaveLength(16)
    expect(grounded).toHaveLength(68)

    const makeS2C28Trace = (wordIndex: number, wordVal: number): string => {
      const pkt28 = new Uint8Array(103)
      pkt28[0] = 0x28
      pkt28[7 + wordIndex * 2] = wordVal & 0xff
      pkt28[7 + wordIndex * 2 + 1] = (wordVal >>> 8) & 0xff
      return [
        '{"format":"d2oracle/1"}',
        JSON.stringify({
          frame: 3,
          t0: [[1, 1, 1, 5090, 5050, 0, 0, 40]],
          s2c: [Buffer.from(pkt28).toString('hex')],
        }),
      ].join('\n')
    }

    const cellForMilestone = (
      milestoneId: string,
      questWordIndex: number,
      requiredBitsMask: number,
    ): ActCatalogCell => ({
      cellId: 'a2g2-ungrounded-check',
      group: 'A2G2',
      title: 'Probe cell for milestone mask grounding',
      prereqSave: K7_FRESH_SAVE,
      seed: 12345,
      difficulty: 0,
      maxFrames: 100,
      goal: 'visit-and-clear-levels',
      targetLevels: [42],
      expectedMonsters: [],
      expectedSkills: [47],
      expectedQuestMilestones: [
        {
          questWordIndex,
          requiredBitsMask,
          milestoneId,
          description: 'probe',
        },
      ],
    })

    // Every single one of the 16 ungrounded milestones fails loudly in both pre-flight and trace coverage checks.
    for (const { ms } of ungrounded) {
      const badCell = cellForMilestone(ms.milestoneId, ms.questWordIndex, ms.requiredBitsMask)
      expect(() => assertCellsUseOnlySourcedMilestoneMasks([badCell]), ms.milestoneId).toThrow(
        UngroundedQuestMilestoneMaskError,
      )
      expect(() => assertCellsUseOnlySourcedMilestoneMasks([badCell]), ms.milestoneId).toThrow(
        /evaluateMilestoneOnTrace/,
      )
      const trace = makeS2C28Trace(ms.questWordIndex, ms.requiredBitsMask)
      expect(() => inspectDllTraceCoverage(trace, badCell), ms.milestoneId).toThrow(
        UngroundedQuestMilestoneMaskError,
      )

      // Even if a catalog cell renames the milestoneId to a custom alias while keeping the
      // ungrounded placeholder (questWordIndex, requiredBitsMask), it still fails loudly!
      const aliasCell = cellForMilestone(
        `custom-alias-${ms.milestoneId}`,
        ms.questWordIndex,
        ms.requiredBitsMask,
      )
      expect(() => assertCellsUseOnlySourcedMilestoneMasks([aliasCell]), aliasCell.cellId).toThrow(
        UngroundedQuestMilestoneMaskError,
      )
      expect(() => inspectDllTraceCoverage(trace, aliasCell), aliasCell.cellId).toThrow(
        UngroundedQuestMilestoneMaskError,
      )
    }

    // All 68 grounded milestones (19 Act 1 K7 + 49 grounded Acts 2-5 & Cow) pass both pre-flight and raw-bitmask trace checks.
    for (const { ms } of grounded) {
      const okCell = cellForMilestone(ms.milestoneId, ms.questWordIndex, ms.requiredBitsMask)
      expect(() => assertCellsUseOnlySourcedMilestoneMasks([okCell]), ms.milestoneId).not.toThrow()
      const tracePresent = makeS2C28Trace(ms.questWordIndex, ms.requiredBitsMask)
      expect(inspectDllTraceCoverage(tracePresent, okCell).missingQuestMilestones, ms.milestoneId).toEqual(
        [],
      )
      const traceAbsent = makeS2C28Trace(ms.questWordIndex, 0)
      expect(inspectDllTraceCoverage(traceAbsent, okCell).missingQuestMilestones, ms.milestoneId).toEqual(
        [ms.milestoneId],
      )
    }

    // End-to-end `runBotParityBatch`: rejects loudly before running any cell (never silently
    // passes or downgrades to `'blocked'`) for both direct ungrounded ID and aliased placeholder mask.
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-ungrounded-'))
    try {
      const outDir = join(tmpDir, 'out')
      const directPath = join(tmpDir, 'act2-ungrounded-direct.json')
      writeFileSync(
        directPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            act: 2,
            difficulty: 0,
            excludedLevels: [133, 134, 135, 136],
            cells: [cellForMilestone('a2q2-acquire-cube', 10, 0x0010)],
          },
          null,
          2,
        ),
        'utf8',
      )
      await expect(
        runBotParityBatch({ catalogPath: directPath, outDir }),
      ).rejects.toThrow(/no sourced quest-word mask/)

      const aliasPath = join(tmpDir, 'act2-ungrounded-alias.json')
      writeFileSync(
        aliasPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            act: 2,
            difficulty: 0,
            excludedLevels: [133, 134, 135, 136],
            cells: [cellForMilestone('a2q2-cube-alias', 10, 0x0010)],
          },
          null,
          2,
        ),
        'utf8',
      )
      await expect(
        runBotParityBatch({ catalogPath: aliasPath, outDir }),
      ).rejects.toThrow(UngroundedQuestMilestoneMaskError)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('parses optional --cover and --cover-dir flags without altering default CLI output', () => {
    const def = parseBotParityBatchCli([])
    expect(def.cover).toBeUndefined()
    expect(def.coverDir).toBeUndefined()

    const withCover = parseBotParityBatchCli(['--cover', '--cover-dir', '/tmp/custom-k9-cov'])
    expect(withCover.cover).toBe(true)
    expect(withCover.coverDir).toBe('/tmp/custom-k9-cov')

    expect(() => parseBotParityBatchCli(['--cover-dir'])).toThrow(/requires a value/)
    expect(() => parseBotParityBatchCli(['--cover-dir', ''])).toThrow(/non-empty/)
    expect(() => parseBotParityBatchCli(['--cover-dir', '   '])).toThrow(/non-empty/)
  })

  it('fails closed as blocked and removes stale coverage when --cover is enabled but runWine omits coverageRawBytes on a zero-divergence cell', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-cover-missing-'))
    try {
      const botSrcDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
      const srcManifest = readPlayRecordingManifest(botSrcDir)
      const cellId = 'g1-town-and-blood-moor'
      const srcEntry = srcManifest.recordings.find((r) => r.name === cellId)
      expect(srcEntry).toBeDefined()

      const outDir = join(tmpDir, 'out')
      const coverDir = join(tmpDir, 'cover')
      mkdirSync(outDir, { recursive: true })
      mkdirSync(coverDir, { recursive: true })
      copyFileSync(join(botSrcDir, `${cellId}.d2play.json`), join(outDir, `${cellId}.d2play.json`))
      const traceGzPath = join(botSrcDir, `${cellId}.dll-trace.ndjson.gz`)
      copyFileSync(traceGzPath, join(outDir, `${cellId}.dll-trace.ndjson.gz`))
      writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ recordings: [srcEntry] }), 'utf8')
      const rawTrace = gunzipSync(readFileSync(traceGzPath))

      // Plant a stale invalid coverage file — must trigger Wine backfill, fail closed on missing coverageRawBytes, and remove stale file.
      const staleCov = join(coverDir, `${cellId}.coverage.ndjson.gz`)
      writeFileSync(staleCov, Buffer.from('stale-corrupt', 'utf8'))

      let sawCollectCover: boolean | undefined
      const rep = await runBotParityBatch({
        catalogPath: resolve(REPO_ROOT, 'tools/oracle/act1-normal-catalog.json'),
        outDir,
        coverDir,
        cover: true,
        rerecordDll: false,
        cells: [cellId],
        hooks: {
          runWine: async (req) => {
            sawCollectCover = req.collectCover
            return { oracleText: rawTrace.toString('utf8'), rawBytes: rawTrace }
          },
        },
      })
      expect(sawCollectCover).toBe(true)
      expect(rep.executed[0]?.outcome).toBe('blocked')
      expect(rep.executed[0]?.manifestEntry.blockedError).toMatch(/coverageRawBytes/)
      expect(existsSync(staleCov)).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('[#2110] run-bot-parity-batch --pool-wine-prefixes integration', () => {
  it('defaults poolWinePrefixes to false, parses --pool-wine-prefixes, and rejects explicit ORACLE_PREFIX', async () => {
    expect(parseBotParityBatchCli([]).poolWinePrefixes).toBe(false)
    expect(parseBotParityBatchCli(['--pool-wine-prefixes', '--concurrency', '4']).poolWinePrefixes).toBe(
      true,
    )

    const prev = process.env.ORACLE_PREFIX
    process.env.ORACLE_PREFIX = '/tmp/explicit-caller-prefix'
    try {
      await expect(
        runBotParityBatch({ poolWinePrefixes: true }),
      ).rejects.toThrow(/Cannot combine --pool-wine-prefixes with an explicit ORACLE_PREFIX/)
    } finally {
      if (prev === undefined) delete process.env.ORACLE_PREFIX
      else process.env.ORACLE_PREFIX = prev
    }
  })

  it('allocates <= concurrency exclusive worker prefixes, reuses them safely with zero concurrent overlap, and disposes unconditionally on success and thrown error', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-pool-'))
    const poolRoot = join(tmpDir, 'pools')
    const prevOraclePrefix = process.env.ORACLE_PREFIX
    delete process.env.ORACLE_PREFIX
    try {
      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      const resolveAreaBootstrap = createAreaBootstrapResolver(
        createMapServiceAreaLevelSource(mapService),
      )
      const cells = Array.from({ length: 6 }, (_, i) => makeShortTownCell(`g1-pool-${String(i)}`, 1000 + i))
      const catalogPath = writeTestCatalog(tmpDir, 'pool-cat.json', cells)

      let createdPool: WinePrefixPool | null = null
      const activePrefixes = new Set<string>()
      const prefixByWorker = new Map<number, Set<string>>()
      const seenPrefixes = new Set<string>()
      let maxConcurrent = 0

      // 1. Normal completion across 6 cells at concurrency=3 (even when mock wine fails -> blocked,
      //    slot exclusivity is preserved and every slot is torn down cleanly in finally).
      const report = await runBotParityBatch({
        catalogPath,
        outDir: join(tmpDir, 'out-ok'),
        workDir: tmpDir,
        concurrency: 3,
        poolWinePrefixes: true,
        hooks: {
          resolveAreaBootstrap,
          runGoal: (_driver, cell) => ({
            cellId: cell.cellId,
            goal: cell.goal,
            framesUsed: 1,
            visitedLevels: [1],
            finalAreaId: 1,
            questCheckpoints: 0,
            notes: [],
          }),
          createPrefixPool: async (size) => {
            expect(size).toBe(3)
            const p = await createWinePrefixPool({
              size,
              parentDir: poolRoot,
              env: {},
              seedPrefix: (_b, target) => {
                writeFileSync(join(target, 'slot.marker'), 'ok')
              },
              stopWineserver: () => {},
            })
            createdPool = p
            return p
          },
          runWine: async (req) => {
            expect(req.oraclePrefix).toBeDefined()
            expect(req.workerIdx).toBeGreaterThanOrEqual(0)
            expect(req.workerIdx).toBeLessThan(3)
            const pfx = req.oraclePrefix!
            const w = req.workerIdx!
            // Strict exclusivity: never shared concurrently across two in-flight invocations.
            expect(activePrefixes.has(pfx)).toBe(false)
            activePrefixes.add(pfx)
            seenPrefixes.add(pfx)
            maxConcurrent = Math.max(maxConcurrent, activePrefixes.size)
            const setForW = prefixByWorker.get(w) ?? new Set<string>()
            setForW.add(pfx)
            prefixByWorker.set(w, setForW)
            await new Promise((r) => setTimeout(r, 20))
            activePrefixes.delete(pfx)
            throw new Error(`simulated wine exit for ${req.cell.cellId}`)
          },
        },
      })

      expect(report.counts.executed).toBe(6)
      expect(seenPrefixes.size).toBeLessThanOrEqual(3)
      expect(maxConcurrent).toBe(3)
      // Each workerIdx maps 1-to-1 to a single dedicated prefix directory.
      for (const [, pfxSet] of prefixByWorker) {
        expect(pfxSet.size).toBe(1)
      }
      expect(createdPool).not.toBeNull()
      expect(createdPool!.disposed).toBe(true)
      expect(countLeakedPrefixDirs(poolRoot)).toBe(0)

      // 2. Fatal uncaught worker error (`UngroundedQuestMilestoneMaskError` bypasses blocked catch)
      //    still unconditionally disposes every pooled prefix in `finally`.
      let fatalPool: WinePrefixPool | null = null
      await expect(
        runBotParityBatch({
          catalogPath,
          outDir: join(tmpDir, 'out-fatal'),
          workDir: tmpDir,
          concurrency: 2,
          poolWinePrefixes: true,
          hooks: {
            resolveAreaBootstrap,
            runGoal: (_driver, cell) => ({
              cellId: cell.cellId,
              goal: cell.goal,
              framesUsed: 1,
              visitedLevels: [1],
              finalAreaId: 1,
              questCheckpoints: 0,
              notes: [],
            }),
            createPrefixPool: async (size) => {
              expect(size).toBe(2)
              const p = await createWinePrefixPool({
                size,
                parentDir: poolRoot,
                env: {},
                seedPrefix: () => {},
                stopWineserver: () => {},
              })
              fatalPool = p
              return p
            },
            runWine: async () => {
              throw new UngroundedQuestMilestoneMaskError('simulated fatal worker abort')
            },
          },
        }),
      ).rejects.toThrow(UngroundedQuestMilestoneMaskError)

      expect(fatalPool).not.toBeNull()
      expect(fatalPool!.disposed).toBe(true)
      expect(countLeakedPrefixDirs(poolRoot)).toBe(0)
    } finally {
      if (prevOraclePrefix !== undefined) process.env.ORACLE_PREFIX = prevOraclePrefix
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)

  it('composes --pool-wine-prefixes with --cover and --cover-dir (ZD writes deterministic gzip, diverged/blocked unlink stale cover, pool disposes cleanly) and rejects empty --out-dir', async () => {
    const cli = parseBotParityBatchCli([
      '--pool-wine-prefixes',
      '--cover',
      '--cover-dir',
      '/tmp/cov-out',
      '--out-dir',
      '/tmp/bot-out',
      '--concurrency',
      '2',
    ])
    expect(cli.poolWinePrefixes).toBe(true)
    expect(cli.cover).toBe(true)
    expect(cli.coverDir).toBe('/tmp/cov-out')
    expect(cli.outDir).toBe('/tmp/bot-out')
    expect(() => parseBotParityBatchCli(['--out-dir', ''])).toThrow(/non-empty/)
    expect(() => parseBotParityBatchCli(['--out-dir', '   '])).toThrow(/non-empty/)
    await expect(runBotParityBatch({ outDir: '   ' })).rejects.toThrow(/non-empty/)

    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-pool-cover-'))
    const poolRoot = join(tmpDir, 'pools')
    const outDir = join(tmpDir, 'out')
    const coverDir = join(tmpDir, 'cover')
    mkdirSync(outDir, { recursive: true })
    mkdirSync(coverDir, { recursive: true })
    const prevOraclePrefix = process.env.ORACLE_PREFIX
    delete process.env.ORACLE_PREFIX
    try {
      const botSrcDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
      const covSrcDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/k9-coverage')
      const srcCell = 'g1-town-and-blood-moor'
      const srcManifest = readPlayRecordingManifest(botSrcDir)
      const srcEntry = srcManifest.recordings.find((r) => r.name === srcCell)!
      const rawBundle = readFileSync(join(botSrcDir, `${srcCell}.d2play.json`), 'utf8')
      const rawTraceGz = readFileSync(join(botSrcDir, `${srcCell}.dll-trace.ndjson.gz`))
      const rawTrace = gunzipSync(rawTraceGz)
      const rawTraceText = rawTrace.toString('utf8')
      const divTrace = Buffer.from(injectPacketDivergenceAtFrame(rawTraceText, 10), 'utf8')
      const rawCover = gunzipSync(readFileSync(join(covSrcDir, `${srcCell}.coverage.ndjson.gz`)))

      const ids = ['g1-pc-zd1', 'g1-pc-div', 'g1-pc-nocov', 'g1-pc-zd2'] as const
      const cells = ids.map((id) => makeShortTownCell(id))
      const catalogPath = writeTestCatalog(tmpDir, 'pool-cover-cat.json', cells)
      const manifestEntries = ids.map((id) => ({ ...srcEntry, name: id, cellId: id }))
      writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ recordings: manifestEntries }), 'utf8')
      for (const id of ids) {
        writeFileSync(join(outDir, `${id}.d2play.json`), rawBundle, 'utf8')
        writeFileSync(join(outDir, `${id}.dll-trace.ndjson.gz`), rawTraceGz)
        // Plant corrupt stale coverage on every cell to prove backfill triggers pool creation
        // and stale artifacts are cleaned up for diverged/blocked outcomes.
        writeFileSync(join(coverDir, `${id}.coverage.ndjson.gz`), Buffer.from('stale', 'utf8'))
      }

      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      const resolveAreaBootstrap = createAreaBootstrapResolver(
        createMapServiceAreaLevelSource(mapService),
      )

      let pool: WinePrefixPool | null = null
      const activePrefixes = new Set<string>()
      const sawSlots = new Set<string>()
      let maxConcurrent = 0

      const report = await runBotParityBatch({
        catalogPath,
        outDir,
        coverDir,
        workDir: tmpDir,
        concurrency: 2,
        poolWinePrefixes: true,
        cover: true,
        rerecordDll: false,
        hooks: {
          resolveAreaBootstrap,
          createPrefixPool: async (size) => {
            expect(size).toBe(2)
            pool = await createWinePrefixPool({
              size,
              parentDir: poolRoot,
              env: {},
              seedPrefix: () => {},
              stopWineserver: () => {},
            })
            return pool
          },
          runWine: async (req) => {
            expect(req.collectCover).toBe(true)
            expect(req.oraclePrefix).toBeDefined()
            const pfx = req.oraclePrefix!
            expect(activePrefixes.has(pfx)).toBe(false)
            activePrefixes.add(pfx)
            sawSlots.add(pfx)
            maxConcurrent = Math.max(maxConcurrent, activePrefixes.size)
            await new Promise((r) => setTimeout(r, 15))
            activePrefixes.delete(pfx)
            if (req.cell.cellId === 'g1-pc-div') {
              return { oracleText: divTrace.toString('utf8'), rawBytes: divTrace, coverageRawBytes: rawCover }
            }
            if (req.cell.cellId === 'g1-pc-nocov') {
              return { oracleText: rawTraceText, rawBytes: rawTrace }
            }
            return { oracleText: rawTraceText, rawBytes: rawTrace, coverageRawBytes: rawCover }
          },
        },
      })

      const byId = new Map(report.executed.map((r) => [r.cellId, r]))
      expect(byId.get('g1-pc-zd1')?.outcome).toBe('zero-divergence')
      expect(byId.get('g1-pc-zd2')?.outcome).toBe('zero-divergence')
      expect(byId.get('g1-pc-div')?.outcome).toBe('diverged')
      expect(byId.get('g1-pc-nocov')?.outcome).toBe('blocked')
      expect(byId.get('g1-pc-nocov')?.manifestEntry.blockedError).toMatch(/coverageRawBytes/)

      for (const zdId of ['g1-pc-zd1', 'g1-pc-zd2']) {
        const gz = readFileSync(join(coverDir, `${zdId}.coverage.ndjson.gz`))
        expect(checkDeterministicGzipHeader(gz)).toBeNull()
        expect(gunzipSync(gz).equals(rawCover)).toBe(true)
      }
      expect(existsSync(join(coverDir, 'g1-pc-div.coverage.ndjson.gz'))).toBe(false)
      expect(existsSync(join(coverDir, 'g1-pc-nocov.coverage.ndjson.gz'))).toBe(false)

      expect(sawSlots.size).toBeLessThanOrEqual(2)
      expect(maxConcurrent).toBe(2)
      expect(pool).not.toBeNull()
      expect(pool!.disposed).toBe(true)
      expect(countLeakedPrefixDirs(poolRoot)).toBe(0)
    } finally {
      if (prevOraclePrefix !== undefined) process.env.ORACLE_PREFIX = prevOraclePrefix
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)

  it('seeds WinePrefixPool for --cover backfill when manifest frames are stale relative to frozen bundle (F6)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'd2w-batch-stale-frames-'))
    const poolRoot = join(tmpDir, 'pools')
    const outDir = join(tmpDir, 'out')
    const coverDir = join(tmpDir, 'cover')
    mkdirSync(outDir, { recursive: true })
    mkdirSync(coverDir, { recursive: true })
    const prevOraclePrefix = process.env.ORACLE_PREFIX
    delete process.env.ORACLE_PREFIX
    try {
      const botSrcDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
      const covSrcDir = resolve(REPO_ROOT, 'tests/fixtures/oracle/k9-coverage')
      const srcCell = 'g1-town-and-blood-moor'
      const srcManifest = readPlayRecordingManifest(botSrcDir)
      const srcEntry = srcManifest.recordings.find((r) => r.name === srcCell)!
      const rawBundle = readFileSync(join(botSrcDir, `${srcCell}.d2play.json`), 'utf8')
      const rawTraceGz = readFileSync(join(botSrcDir, `${srcCell}.dll-trace.ndjson.gz`))
      const rawTrace = gunzipSync(rawTraceGz)
      const rawTraceText = rawTrace.toString('utf8')
      const rawCover = gunzipSync(readFileSync(join(covSrcDir, `${srcCell}.coverage.ndjson.gz`)))
      const coverLines = rawCover.toString('utf8').trimEnd().split('\n')
      const hdr = JSON.parse(coverLines[0]!) as Record<string, unknown>
      const staleFrames = 10
      const staleHits = coverLines.slice(1).filter((ln) => (JSON.parse(ln) as { f: number }).f <= staleFrames)
      expect(staleHits.length).toBeGreaterThan(0)
      const staleCoverRaw = Buffer.from(
        `${JSON.stringify({ ...hdr, to: staleFrames, hit: staleHits.length })}\n${staleHits.join('\n')}\n`,
        'utf8',
      )

      const cellId = 'g1-stale-manifest'
      const catalogPath = writeTestCatalog(tmpDir, 'stale-cat.json', [makeShortTownCell(cellId)])
      // Manifest records stale `frames: 10`, matching cached cover, while frozen bundle has 1,053 frames.
      writeFileSync(
        join(outDir, 'manifest.json'),
        JSON.stringify({ recordings: [{ ...srcEntry, name: cellId, cellId, frames: staleFrames }] }),
        'utf8',
      )
      writeFileSync(join(outDir, `${cellId}.d2play.json`), rawBundle, 'utf8')
      writeFileSync(join(outDir, `${cellId}.dll-trace.ndjson.gz`), rawTraceGz)
      writeFileSync(join(coverDir, `${cellId}.coverage.ndjson.gz`), gzipDeterministic113c(staleCoverRaw))

      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      const resolveAreaBootstrap = createAreaBootstrapResolver(
        createMapServiceAreaLevelSource(mapService),
      )

      let poolCreated = false
      let pool: WinePrefixPool | null = null
      let observedPrefix: string | undefined

      const report = await runBotParityBatch({
        catalogPath,
        outDir,
        coverDir,
        workDir: tmpDir,
        concurrency: 1,
        poolWinePrefixes: true,
        cover: true,
        rerecordDll: false,
        hooks: {
          resolveAreaBootstrap,
          createPrefixPool: async (size) => {
            poolCreated = true
            pool = await createWinePrefixPool({
              size,
              parentDir: poolRoot,
              installSignalHandlers: false,
              seedPrefix: (_b, target) => {
                mkdirSync(join(target, 'drive_c', 'D2'), { recursive: true })
              },
              stopWineserver: () => {},
            })
            return pool
          },
          runWine: async (req) => {
            observedPrefix = req.oraclePrefix
            expect(req.collectCover).toBe(true)
            return {
              rawBytes: rawTrace,
              oracleText: rawTraceText,
              coverageRawBytes: rawCover,
            }
          },
        },
      })

      expect(poolCreated).toBe(true)
      expect(observedPrefix).toBeDefined()
      expect(observedPrefix!.startsWith(poolRoot)).toBe(true)
      expect(report.executed[0]?.outcome).toBe('zero-divergence')
      expect(gunzipSync(readFileSync(join(coverDir, `${cellId}.coverage.ndjson.gz`))).equals(rawCover)).toBe(true)
      expect(pool!.disposed).toBe(true)
      expect(countLeakedPrefixDirs(poolRoot)).toBe(0)
    } finally {
      if (prevOraclePrefix !== undefined) process.env.ORACLE_PREFIX = prevOraclePrefix
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
