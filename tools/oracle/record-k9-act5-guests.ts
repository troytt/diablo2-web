#!/usr/bin/env npx tsx
/**
 * `#2105` (`[K9-11]`): Resumable parallel recording harness for the Act 5 Nightmare & Hell
 * guest monster catalog (`tools/oracle/act5-nm-hell-guest-catalog.json`, `group: 'K9-A5NMH'`).
 *
 * Features:
 * - `--dry-run-ts`: runs all selected cells purely on the TS kernel (no Wine) to verify
 *   navigation, frame counts, and 100% observation of every cell's `expectedMonsters`.
 * - Bounded parallel Wine execution (`--concurrency`, default 4) using isolated `ORACLE_PREFIX=''`,
 *   private `TMPDIR`, and pre-warmed `ORACLE_BUILD` binaries (caller MUST export private
 *   `ORACLE_BUILD` outside repo & CitC!).
 * - Strict full-snapshot unit-state probe (`createUnitStateProbe`) + OOF S2C lockstep gate
 *   (`s2cOutOfFrame: true`, `0` dropped F3+ packets, `joinSyncMatches: true`, `0` strict violations).
 * - Deterministic gzip output (`level: 9`, header `flg=0x00, mtime=0`) + atomic `manifest.json`
 *   upserts after every completed cell.
 *
 * Usage:
 *   ORACLE_BUILD=<private> npx tsx tools/oracle/record-k9-act5-guests.ts
 *     [--dry-run-ts] [--cells id1,id2,...] [--resume] [--only-diverged]
 *     [--reset-cell id1,id2,...] [--rerecord-dll] [--allow-diverged] [--concurrency 4]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  loadAndValidateAct5GuestCatalog,
  type Act5GuestCatalogCell,
} from './act5-guest-catalog-schema.ts'
import { BotDriver, runAct5GuestSweepGoal } from './bot/index.ts'
import { extractAct5GuestMonsterPool } from './extract-act-catalog-data.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  readPlayRecordingManifest,
  upsertPlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
  type PlayRecordingOutcome,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[record-k9-act5-guests]'

interface CliOptions {
  readonly catalogPath: string
  readonly outDir: string
  readonly cells: readonly string[]
  readonly resetCells: readonly string[]
  readonly dryRunTs: boolean
  readonly resume: boolean
  readonly onlyDiverged: boolean
  readonly rerecordDll: boolean
  readonly allowDiverged: boolean
  readonly concurrency: number
}

function parseCli(argv: readonly string[]): CliOptions {
  let catalogPath = DEFAULT_ACT5_GUEST_CATALOG_PATH
  let outDir = BOT_PLAY_RECORDINGS_DIR
  const cells: string[] = []
  const resetCells: string[] = []
  let dryRunTs = false
  let resume = false
  let onlyDiverged = false
  let rerecordDll = false
  let allowDiverged = false
  let concurrency = 4

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (): string => {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`${arg} requires a value`)
      return v
    }
    if (arg === '--catalog') {
      catalogPath = resolve(nextVal())
    } else if (arg === '--out-dir') {
      outDir = resolve(nextVal())
    } else if (arg === '--cells') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) cells.push(s)
    } else if (arg === '--reset-cell') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) resetCells.push(s)
    } else if (arg === '--dry-run-ts') {
      dryRunTs = true
    } else if (arg === '--resume') {
      resume = true
    } else if (arg === '--only-diverged') {
      onlyDiverged = true
    } else if (arg === '--rerecord-dll') {
      rerecordDll = true
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--concurrency') {
      concurrency = Math.max(1, Math.min(8, Number.parseInt(nextVal(), 10) || 1))
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  return {
    catalogPath,
    outDir,
    cells,
    resetCells,
    dryRunTs,
    resume,
    onlyDiverged,
    rerecordDll,
    allowDiverged,
    concurrency,
  }
}

function warmupOracleBinaries(): void {
  const oracleRoot =
    process.env.D2_ORACLE_ROOT !== undefined && process.env.D2_ORACLE_ROOT.length > 0
      ? resolve(process.env.D2_ORACLE_ROOT)
      : join(homedir(), '.local', 'opt', 'd2oracle')
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? process.env.ORACLE_BUILD
      : join(oracleRoot, 'build')
  for (const script of [HOOK_BUILD_SCRIPT, HEADLESS_BUILD_SCRIPT]) {
    const res = spawnSync('bash', [script, buildDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (res.status !== 0) {
      throw new Error(
        `Oracle build warmup failed for ${script} (rc=${String(res.status)}): ${res.stderr.trim().slice(-600)}`,
      )
    }
  }
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', rej)
    child.on('close', (code) => {
      res({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

async function runWineOracleForCell(
  cell: Act5GuestCatalogCell,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `k9-a5nmh-${cell.cellId}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const d2sPath = join(cellScratch, `${cell.cellId}.d2s`)
  const scenarioPath = join(cellScratch, `${cell.cellId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${cell.cellId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    writeFileSync(
      scenarioPath,
      `${JSON.stringify(buildOracleScenarioJson(bundle, cell.cellId, d2sPath), null, 2)}\n`,
      'utf8',
    )
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, {
      ...process.env,
      ORACLE_PREFIX: '',
      TMPDIR: pfxTmpDir,
    })
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-600)
      throw new Error(`Headless Wine oracle failed for ${cell.cellId} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = gzipSync(rawBytes, { level: 9 })
    // Enforce deterministic gzip header (`flg=0x00, mtime=0`) cleanly.
    gzBytes[3] = 0x00
    gzBytes[4] = 0x00
    gzBytes[5] = 0x00
    gzBytes[6] = 0x00
    gzBytes[7] = 0x00
    return {
      oracleText: rawBytes.toString('utf8'),
      gzBytes,
    }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function inspectTraceObservedMonsters(oracleText: string): Set<number> {
  const seen = new Set<number>()
  const lines = oracleText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (ln.length === 0) continue
    let row: { frame?: number; t1?: unknown }
    try {
      row = JSON.parse(ln) as { frame?: number; t1?: unknown }
    } catch {
      continue
    }
    if (typeof row.frame !== 'number' || row.frame < 3 || !Array.isArray(row.t1)) continue
    for (let j = 0; j < row.t1.length; j++) {
      const m = row.t1[j]
      if (Array.isArray(m) && m.length > 1 && typeof m[1] === 'number') {
        seen.add(m[1] | 0)
      }
    }
  }
  return seen
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onComplete: (result: R, index: number) => void,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workers = Math.min(Math.max(1, concurrency), items.length)
  const tasks: Promise<void>[] = []
  for (let w = 0; w < workers; w++) {
    tasks.push(
      (async () => {
        while (true) {
          const idx = nextIdx++
          if (idx >= items.length) break
          const r = await worker(items[idx]!, idx)
          results[idx] = r
          onComplete(r, idx)
        }
      })(),
    )
  }
  await Promise.all(tasks)
  return results
}

function recordBundleOnTs(
  cell: Act5GuestCatalogCell,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  pool: ReturnType<typeof extractAct5GuestMonsterPool>,
): {
  readonly bundle: PlayRecordingBundle113c
  readonly summary: ReturnType<typeof runAct5GuestSweepGoal>
} {
  const savePath = isAbsolute(cell.prereqSave) ? cell.prereqSave : resolve(REPO_ROOT, cell.prereqSave)
  const d2s = new Uint8Array(readFileSync(savePath))
  const driver = BotDriver.create({
    d2s,
    mapSeed: cell.seed,
    difficulty: cell.difficulty,
    playersX: cell.playersX ?? 1,
    resolveAreaBootstrap,
    maxFrames: cell.maxFrames,
  })
  const summary = runAct5GuestSweepGoal(driver, cell, pool)
  const exported = driver.finishAndExport(cell.cellId, {
    description: cell.title,
  })
  return { bundle: exported.bundle, summary }
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2))
  const pool = extractAct5GuestMonsterPool()
  const catalog = loadAndValidateAct5GuestCatalog(opts.catalogPath, pool, { requireComplete: true })

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const cellFilter = new Set(opts.cells)
  const resetFilter = new Set(opts.resetCells)
  let selected =
    cellFilter.size > 0
      ? catalog.cells.filter((c) => cellFilter.has(c.cellId))
      : [...catalog.cells]

  if (selected.length === 0) {
    throw new Error('No Act 5 guest catalog cells matched filter')
  }

  if (opts.dryRunTs) {
    console.log(`${LOG} Running TS dry-run across ${String(selected.length)} cells...`)
    const globalSeen = new Set<number>()
    let missingCells = 0
    let totalFrames = 0
    for (const cell of selected) {
      const { summary } = recordBundleOnTs(cell, resolveAreaBootstrap, pool)
      totalFrames += summary.framesUsed
      for (const id of summary.observedMonsters) globalSeen.add(id)
      const okTag = summary.missingExpectedMonsters.length === 0 ? 'OK' : 'MISSING'
      if (summary.missingExpectedMonsters.length > 0) missingCells += 1
      console.log(
        `  [${okTag}] ${cell.cellId} d=${String(cell.difficulty)} f=${String(summary.framesUsed)}/${String(cell.maxFrames)} lvls=[${summary.visitedLevels.join(',')}] combat=${String(summary.combatEngagements)} missing=[${summary.missingExpectedMonsters.join(',')}] notes=[${summary.notes.join('; ')}]`,
      )
    }
    const globalMissing = pool.allRequiredGuestMonsterIds.filter((id) => !globalSeen.has(id))
    console.log(
      `\n${LOG} TS dry-run complete: ${String(selected.length)} cells, totalFrames=${String(totalFrames)}, missingCells=${String(missingCells)}, globalRequiredCovered=${String(pool.allRequiredGuestMonsterIds.length - globalMissing.length)}/${String(pool.allRequiredGuestMonsterIds.length)} (globalMissing=[${globalMissing.join(',')}])`,
    )
    if (globalMissing.length > 0 || missingCells > 0) {
      process.exitCode = 1
    }
    return
  }

  const manifestBefore = readPlayRecordingManifest(opts.outDir)
  const manifestByName = new Map(manifestBefore.recordings.map((e) => [e.name, e]))

  if (opts.resume) {
    selected = selected.filter((c) => {
      const e = manifestByName.get(c.cellId)
      return !(
        e !== undefined &&
        e.outcome === 'zero-divergence' &&
        e.dllFirstDivergence === null &&
        e.dllFirstStateDivergence === null &&
        existsSync(join(opts.outDir, `${c.cellId}.d2play.json`)) &&
        existsSync(join(opts.outDir, `${c.cellId}.dll-trace.ndjson.gz`))
      )
    })
  } else if (opts.onlyDiverged) {
    selected = selected.filter((c) => {
      const e = manifestByName.get(c.cellId)
      return (
        e === undefined ||
        e.outcome !== 'zero-divergence' ||
        e.dllFirstDivergence !== null ||
        e.dllFirstStateDivergence !== null
      )
    })
  }

  if (selected.length === 0) {
    console.log(`${LOG} All selected cells are already zero-divergence; nothing to run.`)
    return
  }

  console.log(
    `${LOG} Warming up oracle binaries and running ${String(selected.length)} cells (concurrency=${String(opts.concurrency)})...`,
  )
  warmupOracleBinaries()

  const scratchRoot = mkdtempSync(join(tmpdir(), 'k9-a5nmh-batch-'))
  let zeroDivCount = 0
  let divergedCount = 0
  let blockedCount = 0

  try {
    await runPool(
      selected,
      opts.concurrency,
      async (cell) => {
        const bundlePath = join(opts.outDir, `${cell.cellId}.d2play.json`)
        const tracePath = join(opts.outDir, `${cell.cellId}.dll-trace.ndjson.gz`)

        let bundle: PlayRecordingBundle113c
        let regeneratedInputs = false
        if (existsSync(bundlePath) && !resetFilter.has(cell.cellId)) {
          bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
        } else {
          const rec = recordBundleOnTs(cell, resolveAreaBootstrap, pool)
          bundle = rec.bundle
          regeneratedInputs = true
        }

        let oracleText: string
        let gzBytes: Buffer | null = null
        let wineInvoked = false
        if (existsSync(tracePath) && !opts.rerecordDll && !regeneratedInputs) {
          oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
        } else {
          const wine = await runWineOracleForCell(cell, bundle, scratchRoot)
          oracleText = wine.oracleText
          gzBytes = wine.gzBytes
          wineInvoked = true
        }

        // Replay bundle on live TS kernel with full-snapshot state probe against the real DLL trace!
        const probe = createUnitStateProbe(oracleText)
        const replayed = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        if (
          replayed.firstMismatch !== null &&
          replayed.firstMismatch.kind !== 's2c-record' &&
          replayed.firstMismatch.kind !== 's2c-count'
        ) {
          throw new Error(
            `TS self-replay mismatch for ${cell.cellId} at idx=${String(replayed.firstMismatch.index)}: ${JSON.stringify(replayed.firstMismatch)}`,
          )
        }
        const d2capForCompare = replayed.replayed.d2cap
        if (replayed.firstMismatch !== null) {
          bundle = { ...bundle, d2cap: d2capForCompare }
          regeneratedInputs = true
        }
        const stateDiv = probe.finish()
        const cmp = compareOracleWithRecording(oracleText, d2capForCompare, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
        const violations = strictLockstepViolations(cmp)
        const header = JSON.parse(oracleText.split('\n')[0]!) as { s2cOutOfFrame?: unknown }
        if (header.s2cOutOfFrame !== true) {
          violations.push('Trace header missing s2cOutOfFrame: true')
        }

        const effectiveFirstDiv =
          cmp.firstDivergence !== null
            ? cmp.firstDivergence.frame
            : violations.length > 0
              ? 3
              : null
        const effectiveFirstStateDiv = stateDiv !== null ? stateDiv.frame : null

        const outcome: PlayRecordingOutcome = computePlayRecordingOutcome(
          effectiveFirstDiv,
          effectiveFirstStateDiv,
        )

        const observedInTrace = inspectTraceObservedMonsters(oracleText)
        const missingInTrace = cell.expectedMonsters.filter((id) => !observedInTrace.has(id))

        const entry: PlayRecordingManifestEntry = {
          name: cell.cellId,
          issue: 2105,
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence: effectiveFirstDiv,
          dllFirstStateDivergence: effectiveFirstStateDiv,
          outcome,
          cellId: cell.cellId,
          group: 'K9-A5NMH',
          frozenAt: 'k9-issue-2105',
        }

        return {
          cell,
          bundle,
          bundlePath,
          tracePath,
          gzBytes,
          wineInvoked,
          regeneratedInputs,
          entry,
          violations,
          missingInTrace,
          firstDivDetail: cmp.firstDivergence,
          firstStateDivDetail: stateDiv,
        }
      },
      (res) => {
        const shouldPersist = res.entry.outcome === 'zero-divergence' || opts.allowDiverged
        if (shouldPersist) {
          if (res.regeneratedInputs || !existsSync(res.bundlePath)) {
            writeFileAtomic(res.bundlePath, `${JSON.stringify(res.bundle)}\n`)
          }
          if (res.gzBytes !== null) {
            writeFileAtomic(res.tracePath, res.gzBytes)
          }
          upsertPlayRecordingManifestEntry(opts.outDir, res.entry)
        }

        if (res.entry.outcome === 'zero-divergence') zeroDivCount += 1
        else if (res.entry.outcome === 'diverged') divergedCount += 1
        else blockedCount += 1

        const divMsg =
          res.entry.outcome === 'zero-divergence'
            ? 'ZERO-DIV'
            : `DIVERGED(s2c=${String(res.entry.dllFirstDivergence)}, state=${String(res.entry.dllFirstStateDivergence)}, viol=${String(res.violations.length)})`
        const extra =
          res.entry.outcome !== 'zero-divergence'
            ? `\n    s2cDiv=${JSON.stringify(res.firstDivDetail)?.slice(0, 220)}\n    stateDiv=${JSON.stringify(res.firstStateDivDetail)?.slice(0, 220)}\n    viol=${res.violations.join('; ')}`
            : ''
        console.log(
          `  [${divMsg}] ${res.cell.cellId} d=${String(res.cell.difficulty)} f=${String(res.entry.frames)} wine=${String(res.wineInvoked)} missingInTrace=[${res.missingInTrace.join(',')}]${extra}`,
        )
      },
    )
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  console.log(
    `\n${LOG} Summary: zero-divergence=${String(zeroDivCount)}, diverged=${String(divergedCount)}, blocked=${String(blockedCount)}`,
  )
  if (divergedCount > 0 || blockedCount > 0) {
    process.exitCode = 1
  }
}

main().catch((err: unknown) => {
  console.error(`${LOG} ERROR:`, err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
