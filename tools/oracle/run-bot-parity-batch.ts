#!/usr/bin/env npx tsx
/**
 * `#2057` / `#2067`: Resumable parallel batch parity pipeline for K7/K8 Normal bot recordings
 * across Acts 1–5 + Cow Level.
 *
 * Orchestrates:
 * 1. Strict catalog loading (`act-catalog-schema.ts`, supporting `--catalog <path>` or
 *    `--act 1|2|3|4|5|cow|all`) & pre-flight on-disk save verification.
 * 2. Input freeze semantics: once `<out-dir>/<cellId>.d2play.json` exists, re-runs replay the
 *    frozen C2S inputs on today's TS kernel without re-running the bot (unless `--reset-cell`),
 *    and reuse `<out-dir>/<cellId>.dll-trace.ndjson.gz` (unless missing or `--rerecord-dll`).
 * 3. Bounded parallel execution (`--concurrency`, default `4` from `#2052`) with isolated
 *    ephemeral `WINEPREFIX` (`ORACLE_PREFIX=''`, per-run `TMPDIR`) and immediate cleanup of raw
 *    `.ndjson`, `$OUT.d`, and scratch directories.
 * 4. Direct in-process comparison (`compareOracleWithRecording` + `createUnitStateProbe`),
 *    classifying every cell into `'zero-divergence'`, `'diverged'`, or `'blocked'` without
 *    aborting sibling cells, with loud target level/quest evidence coverage warnings.
 * 5. Coordinator-serialized atomic `manifest.json` upserts (`upsertPlayRecordingManifestEntry`)
 *    after every completed cell so partial progress survives Ctrl-C for `--resume`.
 *
 * Usage:
 *   npx tsx tools/oracle/run-bot-parity-batch.ts
 *     [--catalog tools/oracle/act1-normal-catalog.json | --act 1|2|3|4|5|cow|all]
 *     [--out-dir tests/fixtures/oracle/play/bot-recordings]
 *     [--tiles public/act-packs/tiles]
 *     [--cells id1,id2,...]
 *     [--group G1[,A2G1,...]]
 *     [--concurrency 4]
 *     [--resume]
 *     [--only-diverged]
 *     [--only-blocked]
 *     [--reset-cell id1,id2,...]
 *     [--rerecord-dll]
 *     [--cover] [--cover-dir <dir>]
 *     [--pool-wine-prefixes]
 *     [--json]
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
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
  BOT_GOAL_KINDS,
  DEFAULT_ACT1_CATALOG_PATH,
  type Act1CatalogCell,
} from './act1-catalog-schema.ts'
import {
  ALL_CATALOG_GROUP_IDS,
  discoverExistingActCatalogPaths,
  loadAndValidateActCatalog,
  resolveCatalogPathForScope,
  type ActCatalogCell,
  type BotRecordingGroupId,
  type CatalogGroupId,
  type MultiActBotGoalKind,
} from './act-catalog-schema.ts'
import { ALL_ACT_SCOPES, type ActScope } from './extract-act-catalog-data.ts'
import {
  BotDriver,
  listRegisteredCatalogGoalRunners,
  registerCatalogGoalRunner,
  resolveCatalogGoalRunner,
  runAct1CatalogGoal,
  type CatalogGoalRunner,
} from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  PLAY_RECORDING_MANIFEST_FILENAME,
  computePlayRecordingOutcome,
  hasDivergenceRegressed,
  readPlayRecordingManifest,
  upsertPlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifest,
  type PlayRecordingManifestEntry,
  type PlayRecordingOutcome,
} from './play-recording-manifest.ts'
import {
  UngroundedQuestMilestoneMaskError,
  assertQuestMilestoneMaskGrounded,
} from './report-parity-metrics.ts'
import {
  DEFAULT_K9_COVERAGE_DIR,
  PLAY_COVERAGE_FIRST_FRAME,
  checkDeterministicGzipHeader,
  gzipDeterministic113c,
  validateCoverageNdjson,
} from './k6/collect-play-coverage.ts'
import {
  iterNdjsonLines,
  readGzipBufferSync,
  type NdjsonLineSource,
} from './lib/ndjson-gzip-lines.ts'
import {
  assertNoOraclePrefixConflict,
  buildHeadlessOracleEnv,
  createWinePrefixPool,
  resolveOracleRoot,
  type WinePrefixPool,
} from './wine-prefix-pool.ts'

function isValidCachedPlayCoverage(coverGzPath: string, name: string, expectedFrames: number): boolean {
  if (!existsSync(coverGzPath)) return false
  try {
    const gz = readFileSync(coverGzPath)
    if (checkDeterministicGzipHeader(gz) !== null) return false
    const text = gunzipSync(gz).toString('utf8')
    validateCoverageNdjson(text, name, {
      from: PLAY_COVERAGE_FIRST_FRAME,
      to: expectedFrames,
    })
    return true
  } catch {
    return false
  }
}

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DEFAULT_TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[run-bot-parity-batch]'

/** Recommended default batch concurrency established by `#2052` benchmark (`docs/oracle/k7-throughput-benchmark.md`). */
export const DEFAULT_BOT_BATCH_CONCURRENCY = 4
export const MIN_BOT_BATCH_CONCURRENCY = 1
export const MAX_BOT_BATCH_CONCURRENCY = 16

const ALL_CATALOG_GROUP_SET: ReadonlySet<string> = new Set<string>(ALL_CATALOG_GROUP_IDS)
const BLOCKED_VA_RE = /\b0x6f[cd][0-9a-f]{5}\b/i
const MAX_BLOCKED_ERROR_LEN = 240

export type BotParityActSelection = ActScope | 'all'

/**
 * Shared bot-runner cell contract supporting optional multi-difficulty (`0 | 1 | 2`, default `0`)
 * and `/players 1..8` (`playersX`, default `1`) overrides while keeping Normal `ActCatalogCell`
 * (`difficulty: 0`) strictly untouched.
 */
export interface BotRunnerCellContract extends Omit<ActCatalogCell, 'difficulty' | 'group'> {
  readonly group: BotRecordingGroupId
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly playersX?: number | undefined
}

export function resolveBotRunnerCellRuntimeConfig(
  cell: Pick<BotRunnerCellContract, 'difficulty' | 'playersX'>,
): { readonly difficulty: 0 | 1 | 2; readonly playersX: number } {
  const difficulty = cell.difficulty ?? 0
  if (difficulty !== 0 && difficulty !== 1 && difficulty !== 2) {
    throw new RangeError(
      `Invalid cell difficulty=${String(difficulty)} (expected 0, 1, or 2)`,
    )
  }
  const playersX = cell.playersX ?? 1
  if (!Number.isInteger(playersX) || playersX < 1 || playersX > 8) {
    throw new RangeError(
      `Invalid cell playersX=${String(playersX)} (expected integer 1..8)`,
    )
  }
  return { difficulty, playersX }
}

export interface WineOracleRunRequest {
  readonly cell: ActCatalogCell
  readonly bundle: PlayRecordingBundle113c
  readonly scratchParent: string
  /** When true, request `oracleCover: [3, frames]` INT3 DLL coverage from the headless oracle. */
  readonly collectCover?: boolean | undefined
  /** Zero-based exclusive worker slot index (`0 <= workerIdx < concurrency`). */
  readonly workerIdx?: number | undefined
  /** Worker-exclusive pooled `ORACLE_PREFIX` when `--pool-wine-prefixes` is enabled. */
  readonly oraclePrefix?: string | undefined
}

export interface WineOracleRunOutput {
  readonly oracleText: string
  readonly rawBytes: Buffer
  /** Raw `cover.ndjson` bytes emitted by `d2oracle` when `collectCover` was requested. */
  readonly coverageRawBytes?: Buffer | undefined
}

export interface BotGoalRunSummary {
  readonly cellId: string
  readonly goal: MultiActBotGoalKind
  readonly framesUsed: number
  readonly visitedLevels: readonly number[]
  readonly finalAreaId: number
  readonly questCheckpoints: number
  readonly notes: readonly string[]
}

export interface BotParityBatchHooks {
  /** Override goal execution (defaults to `defaultRunCatalogGoal`). */
  readonly runGoal?: ((driver: BotDriver, cell: ActCatalogCell) => BotGoalRunSummary) | undefined
  /** Override headless Wine execution (defaults to `runHeadlessWineForBundle`). */
  readonly runWine?: ((req: WineOracleRunRequest) => Promise<WineOracleRunOutput>) | undefined
  /** Override frozen timestamp/tag generator for deterministic tests. */
  readonly getFrozenAt?: (() => string) | undefined
  /** Pre-loaded area bootstrap resolver (avoids reloading packed tiles repeatedly in tests). */
  readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  /** Override Wine prefix pool construction when `poolWinePrefixes` is enabled (used in tests). */
  readonly createPrefixPool?:
    | ((size: number, parentDir: string) => Promise<WinePrefixPool>)
    | undefined
}

export interface BotParityBatchOptions {
  readonly catalogPath?: string | undefined
  readonly act?: BotParityActSelection | undefined
  /** Optional directory override used to locate per-Act catalogs when `act` is set. */
  readonly catalogDir?: string | undefined
  readonly outDir?: string | undefined
  readonly tilesDir?: string | undefined
  readonly workDir?: string | undefined
  readonly cells?: readonly string[] | undefined
  readonly groups?: readonly CatalogGroupId[] | undefined
  readonly concurrency?: number | undefined
  readonly resume?: boolean | undefined
  readonly onlyDiverged?: boolean | undefined
  readonly onlyBlocked?: boolean | undefined
  readonly resetCells?: readonly string[] | undefined
  readonly rerecordDll?: boolean | undefined
  /** Collect Tier 3 INT3 DLL coverage (`oracleCover: [3, frames]`) and persist ONLY for `zero-divergence` cells. */
  readonly cover?: boolean | undefined
  /** Output directory for `--cover` `.coverage.ndjson.gz` files (defaults to `tests/fixtures/oracle/k9-coverage`). */
  readonly coverDir?: string | undefined
  /** Reuse at most `concurrency` worker-exclusive pooled Wine prefixes (default `false`). */
  readonly poolWinePrefixes?: boolean | undefined
  readonly json?: boolean | undefined
  readonly hooks?: BotParityBatchHooks | undefined
}

export interface TraceCoverageEvidence {
  readonly observedLevels: readonly number[]
  readonly missingTargetLevels: readonly number[]
  readonly observedQuestWords: ReadonlyMap<number, number>
  readonly missingQuestMilestones: readonly string[]
}

export interface BotParityCellResult {
  readonly cellId: string
  readonly group: CatalogGroupId
  readonly outcome: PlayRecordingOutcome
  readonly inputsFrozen: boolean
  readonly botInvoked: boolean
  readonly wineInvoked: boolean
  readonly frames: number
  readonly inputs: number
  readonly dllFramesCompared: number
  readonly dllMatchingFrames: number
  readonly dllFirstDivergence: number | null
  readonly dllFirstStateDivergence: number | null
  readonly blockedFunction?: string | undefined
  readonly blockedError?: string | undefined
  readonly frozenAt?: string | undefined
  readonly warnings: readonly string[]
  readonly manifestEntry: PlayRecordingManifestEntry
}

export interface BotParityBatchReport {
  readonly catalogPath: string
  readonly catalogPaths: readonly string[]
  readonly outDir: string
  readonly concurrency: number
  readonly selectedCellIds: readonly string[]
  readonly skippedCellIds: readonly string[]
  readonly executed: readonly BotParityCellResult[]
  readonly counts: {
    readonly totalSelected: number
    readonly skipped: number
    readonly executed: number
    readonly zeroDivergence: number
    readonly diverged: number
    readonly blocked: number
  }
  readonly manifest: PlayRecordingManifest
}

interface SpawnCapture {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

function splitCsvFlag(raw: string, flag: string): string[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) {
    throw new Error(`${flag} requires at least one non-empty value`)
  }
  return parts
}

function parseActSelection(raw: string): BotParityActSelection {
  if (raw === '1') return 1
  if (raw === '2') return 2
  if (raw === '3') return 3
  if (raw === '4') return 4
  if (raw === '5') return 5
  if (raw === 'cow') return 'cow'
  if (raw === 'all') return 'all'
  throw new Error(
    `--act: invalid value ${JSON.stringify(raw)} (allowed: 1, 2, 3, 4, 5, cow, all)`,
  )
}

/**
 * Strictly parse CLI arguments for `run-bot-parity-batch.ts`.
 * Rejects unknown flags, malformed `--concurrency`, invalid `--group`, invalid `--act`,
 * and conflicting option combinations (`--act` + `--catalog`, `--resume` + `--only-*`).
 */
export function parseBotParityBatchCli(argv: readonly string[]): BotParityBatchOptions {
  let catalogPath: string | undefined
  let act: BotParityActSelection | undefined
  let outDir: string | undefined
  let tilesDir: string | undefined
  let workDir: string | undefined
  const cells: string[] = []
  const groups: CatalogGroupId[] = []
  let concurrency: number | undefined
  let resume = false
  let onlyDiverged = false
  let onlyBlocked = false
  const resetCells: string[] = []
  let rerecordDll = false
  let cover = false
  let coverDir: string | undefined
  let poolWinePrefixes = false
  let json = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const requireValue = (flag: string): string => {
      const val = argv[++i]
      if (val === undefined || val.startsWith('--')) {
        throw new Error(`${flag} requires a value`)
      }
      return val
    }

    const requireNonEmptyPath = (flag: string): string => {
      const val = requireValue(flag)
      if (val.trim().length === 0) {
        throw new Error(`${flag} requires a non-empty value`)
      }
      return val
    }

    if (arg === '--catalog') {
      catalogPath = requireNonEmptyPath(arg)
    } else if (arg === '--act') {
      act = parseActSelection(requireValue(arg))
    } else if (arg === '--out-dir') {
      outDir = requireNonEmptyPath(arg)
    } else if (arg === '--tiles') {
      tilesDir = requireNonEmptyPath(arg)
    } else if (arg === '--work-dir') {
      workDir = requireNonEmptyPath(arg)
    } else if (arg === '--cells') {
      for (const id of splitCsvFlag(requireValue(arg), arg)) {
        if (!cells.includes(id)) cells.push(id)
      }
    } else if (arg === '--group') {
      for (const g of splitCsvFlag(requireValue(arg), arg)) {
        if (!ALL_CATALOG_GROUP_SET.has(g)) {
          throw new Error(
            `--group: invalid group ${JSON.stringify(g)} (allowed: ${ALL_CATALOG_GROUP_IDS.join(', ')})`,
          )
        }
        const gid = g as CatalogGroupId
        if (!groups.includes(gid)) groups.push(gid)
      }
    } else if (arg === '--concurrency') {
      const raw = requireValue(arg)
      if (!/^[1-9][0-9]*$/.test(raw)) {
        throw new Error(
          `--concurrency must be an integer in [${String(MIN_BOT_BATCH_CONCURRENCY)}, ${String(MAX_BOT_BATCH_CONCURRENCY)}] (got ${JSON.stringify(raw)})`,
        )
      }
      const n = Number.parseInt(raw, 10)
      if (n < MIN_BOT_BATCH_CONCURRENCY || n > MAX_BOT_BATCH_CONCURRENCY) {
        throw new Error(
          `--concurrency must be an integer in [${String(MIN_BOT_BATCH_CONCURRENCY)}, ${String(MAX_BOT_BATCH_CONCURRENCY)}] (got ${String(n)})`,
        )
      }
      concurrency = n
    } else if (arg === '--resume') {
      resume = true
    } else if (arg === '--only-diverged') {
      onlyDiverged = true
    } else if (arg === '--only-blocked') {
      onlyBlocked = true
    } else if (arg === '--reset-cell') {
      for (const id of splitCsvFlag(requireValue(arg), arg)) {
        if (!resetCells.includes(id)) resetCells.push(id)
      }
    } else if (arg === '--rerecord-dll') {
      rerecordDll = true
    } else if (arg === '--cover') {
      cover = true
    } else if (arg === '--cover-dir') {
      coverDir = requireNonEmptyPath(arg)
    } else if (arg === '--pool-wine-prefixes') {
      poolWinePrefixes = true
    } else if (arg === '--json') {
      json = true
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option ${arg}`)
    } else {
      throw new Error(`Unexpected positional argument ${arg}`)
    }
  }

  if (act !== undefined && catalogPath !== undefined) {
    throw new Error('Cannot combine --act with --catalog')
  }
  if (resume && (onlyDiverged || onlyBlocked)) {
    throw new Error('Cannot combine --resume with --only-diverged or --only-blocked')
  }

  return {
    ...(catalogPath !== undefined ? { catalogPath } : {}),
    ...(act !== undefined ? { act } : {}),
    ...(outDir !== undefined ? { outDir } : {}),
    ...(tilesDir !== undefined ? { tilesDir } : {}),
    ...(workDir !== undefined ? { workDir } : {}),
    ...(cells.length > 0 ? { cells } : {}),
    ...(groups.length > 0 ? { groups } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
    resume,
    onlyDiverged,
    onlyBlocked,
    ...(resetCells.length > 0 ? { resetCells } : {}),
    rerecordDll,
    ...(cover ? { cover: true } : {}),
    ...(coverDir !== undefined ? { coverDir } : {}),
    poolWinePrefixes,
    json,
  }
}

/** Extract an 8-digit 1.13c DLL VA (`0x6FCxxxxx` / `0x6FDxxxxx`) from an error message or stack. */
export function extractBlockedFunctionVa(err: unknown): string | undefined {
  const parts: string[] = []
  if (err instanceof Error) {
    parts.push(err.message)
    if (err.stack !== undefined) parts.push(err.stack)
  } else {
    parts.push(String(err))
  }
  const combined = parts.join('\n')
  const match = BLOCKED_VA_RE.exec(combined)
  if (match === null) return undefined
  return `0x${match[0].slice(2).toUpperCase()}`
}

/**
 * Normalize an error into a concise, single-line, PII-free `blockedError` string (`<= 240` chars).
 * Replaces local home/repo paths with portable tokens so no local username ever leaks into
 * `manifest.json`.
 */
export function sanitizeBlockedError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  const home = homedir()
  let cleaned = raw
  if (REPO_ROOT.length > 1) {
    cleaned = cleaned.split(REPO_ROOT).join('<repo>')
  }
  if (home.length > 1) {
    cleaned = cleaned.split(home).join('~')
  }
  // Scrub any `/home/<user>/` or `/Users/<user>/` path segments defensively.
  cleaned = cleaned.replace(/\/(?:home|Users)\/[^/\s:]+/g, '~')
  cleaned = cleaned.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  if (cleaned.length === 0) {
    return 'Blocked by unknown runtime error'
  }
  if (cleaned.length > MAX_BLOCKED_ERROR_LEN) {
    return `${cleaned.slice(0, MAX_BLOCKED_ERROR_LEN - 3)}...`
  }
  return cleaned
}

function defaultGetFrozenAt(): string {
  let sha = ''
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (/^[0-9a-f]{7,12}$/i.test(out)) {
      sha = out.toLowerCase()
    }
  } catch {
    // Fallback to pure ISO timestamp when git metadata is unavailable.
  }
  const iso = new Date().toISOString()
  return sha.length > 0 ? `${sha}@${iso}` : iso
}

function warmupHeadlessOracleBinaries(): void {
  const oracleRoot = resolveOracleRoot()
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

/**
 * Run `tools/oracle/run-headless-oracle.sh` in an isolated per-invocation scratch directory with
 * `ORACLE_PREFIX` (`req.oraclePrefix ?? ''`, pooled worker slot or ephemeral) and an isolated
 * `TMPDIR`, returning the raw trace bytes and unconditionally removing raw `.ndjson`, `<raw>.d`,
 * and temp scenario/save/ephemeral-prefix directories in `finally`.
 */
export async function runHeadlessWineForBundle(
  req: WineOracleRunRequest,
): Promise<WineOracleRunOutput> {
  mkdirSync(req.scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(req.scratchParent, `k7-cell-${req.cell.cellId}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const d2sPath = join(cellScratch, `${req.cell.cellId}.d2s`)
  const scenarioPath = join(cellScratch, `${req.cell.cellId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${req.cell.cellId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(req.bundle.d2sBase64))
    const baseScenario = buildOracleScenarioJson(req.bundle, req.cell.cellId, d2sPath)
    const scenarioObj =
      req.collectCover === true
        ? {
            ...baseScenario,
            oracleCover: [PLAY_COVERAGE_FIRST_FRAME, req.bundle.scenario.frames],
          }
        : baseScenario
    writeFileSync(scenarioPath, `${JSON.stringify(scenarioObj, null, 2)}\n`, 'utf8')

    const env = buildHeadlessOracleEnv(process.env, {
      oraclePrefix: req.oraclePrefix ?? '',
      tmpDir: pfxTmpDir,
    })
    const proc = await spawnAsync(
      'bash',
      [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath],
      REPO_ROOT,
      env,
    )
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-600)
      throw new Error(
        `Headless Wine oracle failed for ${req.cell.cellId} (rc=${String(proc.code)}, signal=${String(proc.signal)}): ${detail}`,
      )
    }

    const rawBytes = readFileSync(rawTracePath)
    const coverPath = join(rawWorkDir, 'cover.ndjson')
    let coverageRawBytes: Buffer | undefined
    if (req.collectCover === true) {
      if (!existsSync(coverPath)) {
        throw new Error(
          `Headless oracle coverage missing for ${req.cell.cellId}: expected ${coverPath} when --cover is enabled`,
        )
      }
      coverageRawBytes = readFileSync(coverPath)
    }
    let cachedOracleText: string | undefined
    return {
      get oracleText(): string {
        if (cachedOracleText === undefined) {
          cachedOracleText = rawBytes.toString('utf8')
        }
        return cachedOracleText
      },
      rawBytes,
      ...(coverageRawBytes !== undefined ? { coverageRawBytes } : {}),
    }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

/**
 * Inspect F3+ frames of a real-DLL NDJSON trace for target level visits (`t0[0][7]`) and
 * quest milestone bitmasks in `S2C 0x28` (103B player quest words) / `S2C 0x29` (97B game words).
 */
export function inspectDllTraceCoverage(
  oracleSource: NdjsonLineSource,
  cell: ActCatalogCell,
): TraceCoverageEvidence {
  const observedLevelSet = new Set<number>()
  const observedQuestWords = new Map<number, number>()

  const mergeQuestWordsFromHex = (hex: string, byteStart: number): void => {
    for (let w = 0; w < 48; w++) {
      const off = (byteStart + w * 2) * 2
      if (off + 4 > hex.length) break
      const lo = Number.parseInt(hex.slice(off, off + 2), 16)
      const hi = Number.parseInt(hex.slice(off + 2, off + 4), 16)
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue
      const word = (lo | (hi << 8)) & 0xffff
      if (word !== 0) {
        observedQuestWords.set(w, (observedQuestWords.get(w) ?? 0) | word)
      }
    }
  }

  for (const rawLine of iterNdjsonLines(oracleSource)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    let row: { frame?: number; t0?: unknown; s2c?: unknown }
    try {
      row = JSON.parse(line) as { frame?: number; t0?: unknown; s2c?: unknown }
    } catch {
      continue
    }
    if (typeof row.frame !== 'number' || row.frame < 3) continue

    if (Array.isArray(row.t0)) {
      for (let p = 0; p < row.t0.length; p++) {
        const u = row.t0[p]
        if (Array.isArray(u) && u.length > 7 && typeof u[7] === 'number' && u[7] > 0) {
          observedLevelSet.add(u[7] | 0)
        }
      }
    }

    if (Array.isArray(row.s2c)) {
      for (let k = 0; k < row.s2c.length; k++) {
        const pkt = row.s2c[k]
        if (typeof pkt !== 'string') continue
        const lower = pkt.toLowerCase()
        // `S2C 0x28` QuestInfo (103 bytes = 206 hex chars): bytes 7..102 = 48 u16LE player quest words.
        if (lower.startsWith('28') && lower.length === 206) {
          mergeQuestWordsFromHex(lower, 7)
        }
        // `S2C 0x29` GameQuestLog (97 bytes = 194 hex chars): bytes 1..96 = 48 u16LE game quest words.
        else if (lower.startsWith('29') && lower.length === 194) {
          mergeQuestWordsFromHex(lower, 1)
        }
      }
    }
  }

  const observedLevels = [...observedLevelSet].sort((a, b) => a - b)
  const missingTargetLevels = cell.targetLevels.filter((lvl) => !observedLevelSet.has(lvl))
  const missingQuestMilestones: string[] = []
  for (let i = 0; i < cell.expectedQuestMilestones.length; i++) {
    const ms = cell.expectedQuestMilestones[i]!
    // The check below is a raw quest-word mask test; an ungrounded placeholder mask must fail loudly.
    assertQuestMilestoneMaskGrounded(ms, `Cell "${cell.cellId}"`)
    const observedBits = observedQuestWords.get(ms.questWordIndex) ?? 0
    if ((observedBits & ms.requiredBitsMask) !== ms.requiredBitsMask) {
      missingQuestMilestones.push(ms.milestoneId)
    }
  }

  return {
    observedLevels,
    missingTargetLevels,
    observedQuestWords,
    missingQuestMilestones,
  }
}

function resolvePrereqSavePath(saveSpec: string): string {
  return isAbsolute(saveSpec) ? saveSpec : resolve(REPO_ROOT, saveSpec)
}

function buildBlockedManifestEntry(
  cell: ActCatalogCell,
  existingEntry: PlayRecordingManifestEntry | undefined,
  err: unknown,
): {
  readonly manifestEntry: PlayRecordingManifestEntry
  readonly blockedFunction: string | undefined
  readonly blockedError: string
} {
  const blockedFunction = extractBlockedFunctionVa(err)
  const blockedError = sanitizeBlockedError(err)
  const manifestEntry: PlayRecordingManifestEntry = {
    name: cell.cellId,
    ...(existingEntry?.issue !== undefined ? { issue: existingEntry.issue } : {}),
    frames: 0,
    inputs: 0,
    dllFramesCompared: 0,
    dllMatchingFrames: 0,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    outcome: 'blocked',
    cellId: cell.cellId,
    group: cell.group,
    ...(existingEntry?.issue !== undefined &&
    existingEntry.exceptionReason !== undefined &&
    existingEntry.exceptionKbProof !== undefined
      ? {
          exceptionReason: existingEntry.exceptionReason,
          exceptionKbProof: existingEntry.exceptionKbProof,
        }
      : {}),
    ...(blockedFunction !== undefined ? { blockedFunction } : {}),
    blockedError,
  }
  return { manifestEntry, blockedFunction, blockedError }
}

async function runBoundedPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number, workerIdx: number) => Promise<R>,
  onComplete: (result: R, index: number) => void,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  const runners: Promise<void>[] = []
  for (let w = 0; w < workerCount; w++) {
    const workerIdx = w
    runners.push(
      (async () => {
        while (true) {
          const idx = nextIdx++
          if (idx >= items.length) break
          const res = await worker(items[idx]!, idx, workerIdx)
          results[idx] = res
          // Coordinator callback runs atomically on the single JS event loop thread (no awaits),
          // guaranteeing serialized, race-free `manifest.json` upserts after every completed cell.
          onComplete(res, idx)
        }
      })(),
    )
  }
  await Promise.all(runners)
  return results
}

function formatDivFrame(frame: number | null): string {
  return frame === null ? 'none' : `F${String(frame)}`
}

// Built-in goal runners. Act 1 owns every K7 goal kind. The generic `visit-and-clear-levels`
// goal is also registered for Acts 2-5 and Cow so such a cell can run at all: it reaches its
// levels through `params.startWaypointAreaId` only, because the level-to-level graph inside
// `runAct1CatalogGoal` is Act 1's. A per-Act goal module replaces it (and adds its quest goals)
// with `registerCatalogGoalRunner`, without editing this file.
const alreadyRegisteredRunners = new Set<string>(listRegisteredCatalogGoalRunners())
const runAct1GoalForAnyScope: CatalogGoalRunner = (driver, cell) =>
  runAct1CatalogGoal(driver, cell as Act1CatalogCell)
for (const goalKind of BOT_GOAL_KINDS) {
  if (!alreadyRegisteredRunners.has(`1:${goalKind}`)) {
    registerCatalogGoalRunner(1, goalKind, runAct1GoalForAnyScope)
  }
}
for (const scope of ALL_ACT_SCOPES) {
  if (scope !== 1 && !alreadyRegisteredRunners.has(`${String(scope)}:visit-and-clear-levels`)) {
    registerCatalogGoalRunner(scope, 'visit-and-clear-levels', runAct1GoalForAnyScope)
  }
}

/**
 * Refuse, before anything runs, every cell that lists a milestone whose quest-word mask is an
 * unsourced placeholder: this runner verifies `expectedQuestMilestones` by raw mask only.
 */
export function assertCellsUseOnlySourcedMilestoneMasks(cells: readonly ActCatalogCell[]): void {
  for (const cell of cells) {
    for (const ms of cell.expectedQuestMilestones) {
      assertQuestMilestoneMaskGrounded(ms, `Cell "${cell.cellId}"`)
    }
  }
}

/** Run a catalog cell with the runner registered for its Act scope and goal kind. */
export function defaultRunCatalogGoal(driver: BotDriver, cell: ActCatalogCell): BotGoalRunSummary {
  const runner = resolveCatalogGoalRunner(cell)
  if (runner === undefined) {
    throw new Error(
      `No goal runner is registered for goal "${cell.goal}" in group "${cell.group}" (registerCatalogGoalRunner in tools/oracle/bot/goal-registry.ts; registered: ${listRegisteredCatalogGoalRunners().join(', ')})`,
    )
  }
  return runner(driver, cell)
}

function loadBatchCatalogs(options: BotParityBatchOptions): {
  readonly catalogPath: string
  readonly catalogPaths: readonly string[]
  readonly cells: readonly ActCatalogCell[]
} {
  if (options.act !== undefined && options.catalogPath !== undefined) {
    throw new Error('Cannot combine --act with --catalog')
  }

  if (options.catalogPath !== undefined) {
    const absPath = resolve(options.catalogPath)
    const doc = loadAndValidateActCatalog(absPath)
    return {
      catalogPath: absPath,
      catalogPaths: [absPath],
      cells: doc.cells,
    }
  }

  const catalogDir = options.catalogDir !== undefined ? resolve(options.catalogDir) : HERE

  if (options.act === 'all') {
    const discovered = discoverExistingActCatalogPaths(catalogDir)
    if (discovered.length === 0) {
      throw new Error(`No Act catalogs found under ${catalogDir} for --act all`)
    }
    const allCells: ActCatalogCell[] = []
    const seenIds = new Set<string>()
    const paths: string[] = []
    for (const item of discovered) {
      const doc = loadAndValidateActCatalog(item.path, item.scope)
      paths.push(item.path)
      for (const cell of doc.cells) {
        if (seenIds.has(cell.cellId)) {
          throw new Error(
            `Duplicate cellId ${JSON.stringify(cell.cellId)} across multi-Act catalogs (${item.path})`,
          )
        }
        seenIds.add(cell.cellId)
        allCells.push(cell)
      }
    }
    return {
      catalogPath: paths.join(','),
      catalogPaths: paths,
      cells: allCells,
    }
  }

  if (options.act !== undefined) {
    const absPath = resolveCatalogPathForScope(options.act, catalogDir)
    if (!existsSync(absPath)) {
      throw new Error(`Missing catalog for --act ${String(options.act)}: ${absPath}`)
    }
    const doc = loadAndValidateActCatalog(absPath, options.act)
    return {
      catalogPath: absPath,
      catalogPaths: [absPath],
      cells: doc.cells,
    }
  }

  // Default: preserve K7 Act 1 behavior when neither `--catalog` nor `--act` is provided.
  const defaultPath = resolve(DEFAULT_ACT1_CATALOG_PATH)
  const doc = loadAndValidateActCatalog(defaultPath, 1)
  return {
    catalogPath: defaultPath,
    catalogPaths: [defaultPath],
    cells: doc.cells,
  }
}

/**
 * Execute the resumable parallel K7/K8 Normal bot parity batch pipeline.
 */
export async function runBotParityBatch(
  options: BotParityBatchOptions = {},
): Promise<BotParityBatchReport> {
  if (options.outDir !== undefined && options.outDir.trim().length === 0) {
    throw new Error('--out-dir requires a non-empty value')
  }
  if (options.coverDir !== undefined && options.coverDir.trim().length === 0) {
    throw new Error('--cover-dir requires a non-empty value')
  }
  const outDir = resolve(options.outDir ?? BOT_PLAY_RECORDINGS_DIR)
  const tilesDir = resolve(options.tilesDir ?? DEFAULT_TILES_DIR)
  const concurrency = options.concurrency ?? DEFAULT_BOT_BATCH_CONCURRENCY
  const resume = options.resume === true
  const onlyDiverged = options.onlyDiverged === true
  const onlyBlocked = options.onlyBlocked === true
  const rerecordDll = options.rerecordDll === true
  const poolWinePrefixes = options.poolWinePrefixes === true
  const jsonOutput = options.json === true
  const hooks = options.hooks ?? {}

  if (poolWinePrefixes) {
    assertNoOraclePrefixConflict()
  }

  if (
    !Number.isInteger(concurrency) ||
    concurrency < MIN_BOT_BATCH_CONCURRENCY ||
    concurrency > MAX_BOT_BATCH_CONCURRENCY
  ) {
    throw new Error(
      `Invalid concurrency ${String(concurrency)} (expected integer in [${String(MIN_BOT_BATCH_CONCURRENCY)}, ${String(MAX_BOT_BATCH_CONCURRENCY)}])`,
    )
  }
  if (resume && (onlyDiverged || onlyBlocked)) {
    throw new Error('Cannot combine --resume with --only-diverged or --only-blocked')
  }

  const logInfo = (msg: string): void => {
    if (jsonOutput) {
      console.error(msg)
    } else {
      console.log(msg)
    }
  }

  // 1. Pre-flight: strictly load & validate selected catalog(s).
  const loadedCatalogs = loadBatchCatalogs(options)
  const { catalogPath, catalogPaths, cells: catalogCells } = loadedCatalogs
  assertCellsUseOnlySourcedMilestoneMasks(catalogCells)
  const cellById = new Map<string, ActCatalogCell>()
  for (let i = 0; i < catalogCells.length; i++) {
    const c = catalogCells[i]!
    cellById.set(c.cellId, c)
  }

  const requestedCellIds = options.cells ?? []
  for (let i = 0; i < requestedCellIds.length; i++) {
    const id = requestedCellIds[i]!
    if (!cellById.has(id)) {
      throw new Error(`Unknown cellId in --cells: ${JSON.stringify(id)}`)
    }
  }
  const resetCellIds = options.resetCells ?? []
  for (let i = 0; i < resetCellIds.length; i++) {
    const id = resetCellIds[i]!
    if (!cellById.has(id)) {
      throw new Error(`Unknown cellId in --reset-cell: ${JSON.stringify(id)}`)
    }
  }
  const requestedGroups = options.groups ?? []
  for (let i = 0; i < requestedGroups.length; i++) {
    if (!ALL_CATALOG_GROUP_SET.has(requestedGroups[i]!)) {
      throw new Error(`Unknown group in --group: ${JSON.stringify(requestedGroups[i])}`)
    }
  }

  // 2. Read existing manifest (if present) cleanly; ensure output directory exists.
  mkdirSync(outDir, { recursive: true })
  const manifestPath = join(outDir, PLAY_RECORDING_MANIFEST_FILENAME)
  const initialManifest: PlayRecordingManifest = existsSync(manifestPath)
    ? readPlayRecordingManifest(outDir)
    : { recordings: [] }
  const existingByName = new Map<string, PlayRecordingManifestEntry>()
  for (let i = 0; i < initialManifest.recordings.length; i++) {
    const entry = initialManifest.recordings[i]!
    existingByName.set(entry.name, entry)
  }

  // 3. Apply cell selection filters (`--group`, `--cells`, `--only-diverged`, `--only-blocked`).
  const groupFilter = requestedGroups.length > 0 ? new Set<CatalogGroupId>(requestedGroups) : null
  const cellFilter = requestedCellIds.length > 0 ? new Set<string>(requestedCellIds) : null
  const resetCellSet = new Set<string>(resetCellIds)

  const selectedCells: ActCatalogCell[] = []
  for (let i = 0; i < catalogCells.length; i++) {
    const cell = catalogCells[i]!
    if (groupFilter !== null && !groupFilter.has(cell.group)) continue
    if (cellFilter !== null && !cellFilter.has(cell.cellId)) continue
    if (onlyDiverged || onlyBlocked) {
      const existing = existingByName.get(cell.cellId)
      if (existing === undefined) continue
      const matchDiverged = onlyDiverged && existing.outcome === 'diverged'
      const matchBlocked = onlyBlocked && existing.outcome === 'blocked'
      if (!matchDiverged && !matchBlocked) continue
    }
    selectedCells.push(cell)
  }

  // 4. Pre-flight on-disk save verification for every selected cell (fail fast before running).
  for (let i = 0; i < selectedCells.length; i++) {
    const cell = selectedCells[i]!
    const absSave = resolvePrereqSavePath(cell.prereqSave)
    if (!existsSync(absSave)) {
      throw new Error(
        `Missing prerequisite save on disk for cell "${cell.cellId}": ${cell.prereqSave} (resolved: ${absSave})`,
      )
    }
  }

  // 5. Apply `--resume`: skip ANY cell already present in `manifest.json` regardless of outcome
  //    (`'zero-divergence'`, `'diverged'`, OR `'blocked'`), unless explicitly reset via `--reset-cell`.
  const skippedCellIds: string[] = []
  const cellsToExecute: ActCatalogCell[] = []
  for (let i = 0; i < selectedCells.length; i++) {
    const cell = selectedCells[i]!
    if (resume && existingByName.has(cell.cellId) && !resetCellSet.has(cell.cellId)) {
      skippedCellIds.push(cell.cellId)
      continue
    }
    cellsToExecute.push(cell)
  }

  if (cellsToExecute.length === 0) {
    logInfo(
      `${LOG} Selected ${String(selectedCells.length)} cell(s), skipped ${String(skippedCellIds.length)}, nothing to execute.`,
    )
    return {
      catalogPath,
      catalogPaths,
      outDir,
      concurrency,
      selectedCellIds: selectedCells.map((c) => c.cellId),
      skippedCellIds,
      executed: [],
      counts: {
        totalSelected: selectedCells.length,
        skipped: skippedCellIds.length,
        executed: 0,
        zeroDivergence: 0,
        diverged: 0,
        blocked: 0,
      },
      manifest: initialManifest,
    }
  }

  // 6. Load shared packed DRLG / map service once (unless injected via hooks).
  let resolveAreaBootstrap = hooks.resolveAreaBootstrap
  if (resolveAreaBootstrap === undefined) {
    if (!existsSync(join(tilesDir, 'index.json'))) {
      throw new Error(`Missing packed tiles at ${tilesDir} (pass --tiles <public/act-packs/tiles>)`)
    }
    const mapService = await loadMapServiceFromDir(tilesDir)
    if (mapService.getDrlgBundleData() === null) {
      throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
    }
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }

  const runGoalFn = hooks.runGoal ?? defaultRunCatalogGoal
  const runWineFn = hooks.runWine ?? runHeadlessWineForBundle
  const getFrozenAtFn = hooks.getFrozenAt ?? defaultGetFrozenAt

  const collectCover = options.cover === true
  const coverDir =
    options.coverDir !== undefined ? resolve(options.coverDir) : DEFAULT_K9_COVERAGE_DIR
  if (collectCover) {
    mkdirSync(coverDir, { recursive: true })
  }

  // Determine whether any cell will invoke Wine (including `--cover` backfill) so we warm up
  // builds and seed pooled prefixes once before concurrent workers launch.
  const needsAnyWine = cellsToExecute.some((cell) => {
    const bundlePath = join(outDir, `${cell.cellId}.d2play.json`)
    const tracePath = join(outDir, `${cell.cellId}.dll-trace.ndjson.gz`)
    const coverPath = join(coverDir, `${cell.cellId}.coverage.ndjson.gz`)
    const isReset = resetCellSet.has(cell.cellId)
    const isFrozen = existsSync(bundlePath) && !isReset
    const existing = existingByName.get(cell.cellId)
    let needsCoverBackfill = false
    if (collectCover) {
      if (!existsSync(coverPath)) {
        needsCoverBackfill = true
      } else if (isFrozen) {
        // Match executeOneCell(): validate against the frozen bundle's authoritative
        // `scenario.frames` rather than potentially stale `manifest.json` frame counts.
        try {
          const b = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
          needsCoverBackfill = !isValidCachedPlayCoverage(coverPath, cell.cellId, b.scenario.frames)
        } catch {
          needsCoverBackfill = true
        }
      } else if (existing !== undefined) {
        needsCoverBackfill = !isValidCachedPlayCoverage(coverPath, cell.cellId, existing.frames)
      }
    }
    return !isFrozen || !existsSync(tracePath) || rerecordDll || needsCoverBackfill
  })
  const needsRealWine = hooks.runWine === undefined && needsAnyWine

  if (needsRealWine) {
    warmupHeadlessOracleBinaries()
  }

  const scratchParent =
    options.workDir !== undefined
      ? resolve(options.workDir)
      : process.env.TMPDIR !== undefined && process.env.TMPDIR.length > 0
        ? resolve(process.env.TMPDIR)
        : join(tmpdir(), 'd2w-k7-batch')
  mkdirSync(scratchParent, { recursive: true })
  const batchScratchRoot = mkdtempSync(join(scratchParent, 'batch-'))
  const workerCount = Math.min(Math.max(1, concurrency), cellsToExecute.length)
  const poolParentDir = options.workDir !== undefined ? batchScratchRoot : tmpdir()
  let prefixPool: WinePrefixPool | null = null

  let executed: BotParityCellResult[]
  let latestManifest = initialManifest

  try {
    if (poolWinePrefixes && needsAnyWine && (needsRealWine || hooks.createPrefixPool !== undefined)) {
      prefixPool =
        hooks.createPrefixPool !== undefined
          ? await hooks.createPrefixPool(workerCount, poolParentDir)
          : await createWinePrefixPool({ size: workerCount, parentDir: poolParentDir })
      logInfo(
        `${LOG} Seeded ${String(prefixPool.size)} pooled Wine prefix(es) in ${prefixPool.seedWallMs.toFixed(1)} ms`,
      )
    }

    logInfo(
      `${LOG} Running ${String(cellsToExecute.length)} cell(s) (skipped=${String(skippedCellIds.length)}, concurrency=${String(concurrency)}, winePrefixMode=${prefixPool !== null ? 'pooled' : 'ephemeral'}) -> ${outDir}`,
    )

    const invokeWineForWorker = async (
      cell: ActCatalogCell,
      bundle: PlayRecordingBundle113c,
      workerIdx: number,
    ): Promise<WineOracleRunOutput> => {
      const coverOpt = collectCover ? { collectCover: true as const } : {}
      if (prefixPool !== null) {
        return prefixPool.withWorkerPrefix(workerIdx, (oraclePrefix) =>
          runWineFn({
            cell,
            bundle,
            scratchParent: batchScratchRoot,
            workerIdx,
            oraclePrefix,
            ...coverOpt,
          }),
        )
      }
      return runWineFn({
        cell,
        bundle,
        scratchParent: batchScratchRoot,
        workerIdx,
        ...coverOpt,
      })
    }

    const executeOneCell = async (
      cell: ActCatalogCell,
      workerIdx: number,
    ): Promise<BotParityCellResult> => {
    const bundlePath = join(outDir, `${cell.cellId}.d2play.json`)
    const traceGzPath = join(outDir, `${cell.cellId}.dll-trace.ndjson.gz`)
    const coverGzPath = join(coverDir, `${cell.cellId}.coverage.ndjson.gz`)
    const existingEntry = existingByName.get(cell.cellId)
    const isReset = resetCellSet.has(cell.cellId)
    const inputsFrozen = existsSync(bundlePath) && !isReset
    const warnings: string[] = []
    let botInvoked = false
    let wineInvoked = false
    let coverageRawBytes: Buffer | undefined

    try {
      let bundle: PlayRecordingBundle113c
      let oracleSource: NdjsonLineSource
      let d2capForCompare: string
      let stateDivFrame: number | null
      let frozenAt: string

      if (inputsFrozen) {
        // FROZEN INPUTS: never re-run the bot; replay existing C2S inputs against today's kernel.
        bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
        frozenAt = existingEntry?.frozenAt ?? getFrozenAtFn()

        if (
          !existsSync(traceGzPath) ||
          rerecordDll ||
          (collectCover && !isValidCachedPlayCoverage(coverGzPath, cell.cellId, bundle.scenario.frames))
        ) {
          wineInvoked = true
          const wineOut = await invokeWineForWorker(cell, bundle, workerIdx)
          writeFileAtomic(traceGzPath, gzipSync(wineOut.rawBytes, { level: 9 }))
          oracleSource = wineOut.rawBytes
          coverageRawBytes = wineOut.coverageRawBytes
        } else {
          oracleSource = readGzipBufferSync(traceGzPath)
        }

        const probe = createUnitStateProbe(oracleSource)
        const replay = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap: resolveAreaBootstrap!,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        if (
          replay.firstMismatch !== null &&
          replay.firstMismatch.kind !== 's2c-record' &&
          replay.firstMismatch.kind !== 's2c-count'
        ) {
          throw new Error(
            `Frozen inputs failed to replay for "${cell.cellId}": ${JSON.stringify(replay.firstMismatch)}`,
          )
        }
        d2capForCompare = replay.replayed.d2cap
        if (replay.firstMismatch !== null) {
          // Today's TS kernel produced updated S2C bytes for the identical frozen C2S inputs.
          writeFileAtomic(bundlePath, JSON.stringify({ ...bundle, d2cap: d2capForCompare }))
        }
        const stateDiv = probe.finish()
        stateDivFrame = stateDiv === null ? null : stateDiv.frame
      } else {
        // FRESH RUN OR `--reset-cell`: run deterministic bot -> export (with replay self-check) -> Wine.
        botInvoked = true
        const d2sBytes = new Uint8Array(readFileSync(resolvePrereqSavePath(cell.prereqSave)))
        const runtimeCfg = resolveBotRunnerCellRuntimeConfig(cell as BotRunnerCellContract)
        const driver = BotDriver.create({
          d2s: d2sBytes,
          mapSeed: cell.seed,
          difficulty: runtimeCfg.difficulty,
          playersX: runtimeCfg.playersX,
          maxFrames: cell.maxFrames,
          resolveAreaBootstrap: resolveAreaBootstrap!,
        })
        runGoalFn(driver, cell)
        const exported = driver.finishAndExport(cell.cellId, {
          description: `${cell.group} ${cell.title}`,
        })
        bundle = exported.bundle

        wineInvoked = true
        const wineOut = await invokeWineForWorker(cell, bundle, workerIdx)
        oracleSource = wineOut.rawBytes
        coverageRawBytes = wineOut.coverageRawBytes

        // Atomically persist trace & bundle only after both TS self-check and Wine succeed.
        writeFileAtomic(traceGzPath, gzipSync(wineOut.rawBytes, { level: 9 }))
        writeFileAtomic(bundlePath, JSON.stringify(bundle))
        frozenAt = getFrozenAtFn()

        const probe = createUnitStateProbe(oracleSource)
        const probedReplay = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap: resolveAreaBootstrap!,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        if (probedReplay.firstMismatch !== null) {
          throw new Error(
            `Fresh bot export failed unit-state probe replay for "${cell.cellId}": ${JSON.stringify(probedReplay.firstMismatch)}`,
          )
        }
        d2capForCompare = bundle.d2cap
        const stateDiv = probe.finish()
        stateDivFrame = stateDiv === null ? null : stateDiv.frame
      }

      const cmp = compareOracleWithRecording(oracleSource, d2capForCompare, bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
      })
      const pktDivFrame = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
      // A cell may only come out as zero-divergence when the Frame-2 join burst, the join sync
      // group, the logon pong, the Queue-0 input log and the capture mode are sound as well.
      const strictViolations = strictLockstepViolations(cmp)
      if (pktDivFrame === null && strictViolations.length > 0) {
        throw new Error(
          `Real DLL lockstep rejected for "${cell.cellId}": ${strictViolations.join('; ')}`,
        )
      }
      const outcome = computePlayRecordingOutcome(pktDivFrame, stateDivFrame)

      // Check non-regression against previously recorded non-blocked manifest entry.
      if (inputsFrozen && existingEntry !== undefined && existingEntry.outcome !== 'blocked') {
        if (hasDivergenceRegressed(existingEntry.dllFirstDivergence, pktDivFrame)) {
          const warn = `REGRESSION on ${cell.cellId}: S2C first divergence moved ${formatDivFrame(existingEntry.dllFirstDivergence)} -> ${formatDivFrame(pktDivFrame)}`
          warnings.push(warn)
          console.error(`${LOG} WARNING: ${warn}`)
        }
        if (hasDivergenceRegressed(existingEntry.dllFirstStateDivergence, stateDivFrame)) {
          const warn = `REGRESSION on ${cell.cellId}: unit-state first divergence moved ${formatDivFrame(existingEntry.dllFirstStateDivergence)} -> ${formatDivFrame(stateDivFrame)}`
          warnings.push(warn)
          console.error(`${LOG} WARNING: ${warn}`)
        }
      }

      // Zero-Divergence Coupling Invariant (#2108): persist Tier 3 INT3 coverage ONLY when the
      // cell passes strict zero-divergence; otherwise discard/remove any stale coverage artifact.
      if (collectCover) {
        if (outcome === 'zero-divergence') {
          if (coverageRawBytes !== undefined) {
            validateCoverageNdjson(coverageRawBytes.toString('utf8'), cell.cellId, {
              from: PLAY_COVERAGE_FIRST_FRAME,
              to: bundle.scenario.frames,
            })
            writeFileAtomic(coverGzPath, gzipDeterministic113c(coverageRawBytes))
          } else if (wineInvoked || !existsSync(coverGzPath)) {
            throw new Error(
              `${cell.cellId}: --cover enabled but Wine run produced no coverageRawBytes for zero-divergence cell`,
            )
          }
        } else {
          rmSync(coverGzPath, { force: true })
        }
      }

      // Loud evidence coverage check whenever a cell achieves zero-divergence!
      if (outcome === 'zero-divergence') {
        const cov = inspectDllTraceCoverage(oracleSource, cell)
        if (cov.missingTargetLevels.length > 0) {
          const warn = `COVERAGE WARNING on ${cell.cellId}: zero-divergence trace missed targetLevels [${cov.missingTargetLevels.join(', ')}] (observed: [${cov.observedLevels.join(', ')}])`
          warnings.push(warn)
          console.error(`${LOG} WARNING: ${warn}`)
        }
        if (cov.missingQuestMilestones.length > 0) {
          const warn = `COVERAGE WARNING on ${cell.cellId}: zero-divergence trace missed quest milestones [${cov.missingQuestMilestones.join(', ')}]`
          warnings.push(warn)
          console.error(`${LOG} WARNING: ${warn}`)
        }
      }

      const manifestEntry: PlayRecordingManifestEntry = {
        name: cell.cellId,
        ...(existingEntry?.issue !== undefined ? { issue: existingEntry.issue } : {}),
        frames: bundle.scenario.frames,
        inputs: bundle.scenario.inputs.length,
        dllFramesCompared: cmp.framesCompared,
        dllMatchingFrames: cmp.matchingFrames,
        dllFirstDivergence: pktDivFrame,
        dllFirstStateDivergence: stateDivFrame,
        outcome,
        cellId: cell.cellId,
        group: cell.group,
        ...(outcome === 'diverged' &&
        existingEntry?.issue !== undefined &&
        existingEntry.exceptionReason !== undefined &&
        existingEntry.exceptionKbProof !== undefined
          ? {
              exceptionReason: existingEntry.exceptionReason,
              exceptionKbProof: existingEntry.exceptionKbProof,
            }
          : {}),
        frozenAt,
      }

      logInfo(
        `${LOG} [${cell.group}] ${cell.cellId}: ${outcome} (${inputsFrozen ? 'frozen' : 'fresh'}, bot=${String(botInvoked)}, wine=${String(wineInvoked)}) frames=${String(bundle.scenario.frames)} match=${String(cmp.matchingFrames)}/${String(cmp.framesCompared)} pkt=${formatDivFrame(pktDivFrame)} state=${formatDivFrame(stateDivFrame)}`,
      )

      return {
        cellId: cell.cellId,
        group: cell.group,
        outcome,
        inputsFrozen,
        botInvoked,
        wineInvoked,
        frames: bundle.scenario.frames,
        inputs: bundle.scenario.inputs.length,
        dllFramesCompared: cmp.framesCompared,
        dllMatchingFrames: cmp.matchingFrames,
        dllFirstDivergence: pktDivFrame,
        dllFirstStateDivergence: stateDivFrame,
        frozenAt,
        warnings,
        manifestEntry,
      }
    } catch (err: unknown) {
      // Never swallow an ungrounded placeholder mask error into a `'blocked'` manifest row.
      if (err instanceof UngroundedQuestMilestoneMaskError) {
        throw err
      }
      // Blocked path: remove any partial/orphan bundle or trace so manifest & disk stay 1-to-1 clean.
      rmSync(bundlePath, { force: true })
      rmSync(traceGzPath, { force: true })
      if (collectCover) {
        rmSync(coverGzPath, { force: true })
      }

      const { manifestEntry, blockedFunction, blockedError } = buildBlockedManifestEntry(
        cell,
        existingEntry,
        err,
      )
      logInfo(
        `${LOG} [${cell.group}] ${cell.cellId}: blocked${blockedFunction !== undefined ? ` (${blockedFunction})` : ''} — ${blockedError}`,
      )
      return {
        cellId: cell.cellId,
        group: cell.group,
        outcome: 'blocked',
        inputsFrozen,
        botInvoked,
        wineInvoked,
        frames: 0,
        inputs: 0,
        dllFramesCompared: 0,
        dllMatchingFrames: 0,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        blockedFunction,
        blockedError,
        warnings,
        manifestEntry,
      }
    }
  }

    executed = await runBoundedPool(
      cellsToExecute,
      concurrency,
      (cell, _idx, workerIdx) => executeOneCell(cell, workerIdx),
      (result) => {
        latestManifest = upsertPlayRecordingManifestEntry(outDir, result.manifestEntry)
      },
    )
  } finally {
    try {
      prefixPool?.dispose()
    } finally {
      rmSync(batchScratchRoot, { recursive: true, force: true })
    }
  }

  let zeroDivergence = 0
  let diverged = 0
  let blocked = 0
  for (let i = 0; i < executed.length; i++) {
    const out = executed[i]!.outcome
    if (out === 'zero-divergence') zeroDivergence++
    else if (out === 'diverged') diverged++
    else blocked++
  }

  logInfo(
    `${LOG} Done: executed=${String(executed.length)} (zero-divergence=${String(zeroDivergence)}, diverged=${String(diverged)}, blocked=${String(blocked)}), skipped=${String(skippedCellIds.length)}`,
  )

  return {
    catalogPath,
    catalogPaths,
    outDir,
    concurrency,
    selectedCellIds: selectedCells.map((c) => c.cellId),
    skippedCellIds,
    executed,
    counts: {
      totalSelected: selectedCells.length,
      skipped: skippedCellIds.length,
      executed: executed.length,
      zeroDivergence,
      diverged,
      blocked,
    },
    manifest: latestManifest,
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const cliOptions = parseBotParityBatchCli(process.argv.slice(2))
  runBotParityBatch(cliOptions).then(
    (report) => {
      if (cliOptions.json === true) {
        console.log(JSON.stringify(report, null, 2))
      }
      process.exit(0)
    },
    (err: unknown) => {
      console.error(`${LOG} FAIL:`, err instanceof Error ? err.message : String(err))
      process.exit(1)
    },
  )
}
