#!/usr/bin/env npx tsx
/**
 * `#2108` (`[K9-14]`): Tier 3 Real-DLL INT3 Function Coverage Collector for verified
 * zero-divergence Single-Player (and multi-client) play recordings.
 *
 * Enforces the **Zero-Divergence Coupling Invariant**:
 * - ONLY collects `.coverage.ndjson.gz` from recordings whose entry in `manifest.json`
 *   (manual `tests/fixtures/oracle/play/recordings/manifest.json` or bot
 *   `tests/fixtures/oracle/play/bot-recordings/manifest.json`) is strictly verified
 *   `zero-divergence` (`dllFramesCompared > 0`, `dllMatchingFrames === dllFramesCompared`,
 *   `dllFirstDivergence === null`, `dllFirstStateDivergence === null`, no exceptionReason,
 *   and `outcome === 'zero-divergence'` for bot entries).
 * - Runs `tools/oracle/run-headless-oracle.sh` with `oracleCover: [3, frames]`, a private
 *   `ORACLE_BUILD` directory, and `ORACLE_PREFIX` unset (isolated ephemeral Wine prefix per run).
 * - Validates every captured `cover.ndjson` (`entries === 4810`, `otherThreadHits === 0`,
 *   `from === 3`, `to === frames`, `hit === dataLines`) and atomically writes deterministic
 *   PII-free gzip (`flg = 0x00`, `mtime = 0`, `os = 0x03`) into `tests/fixtures/oracle/k9-coverage/`.
 *
 * Usage:
 *   npx tsx tools/oracle/k6/collect-play-coverage.ts
 *     [--group G1,K9-EXP,...]
 *     [--only name1,name2,...]
 *     [--manual]
 *     [--bot]
 *     [--concurrency 4]
 *     [--resume]
 *     [--out-dir tests/fixtures/oracle/k9-coverage]
 *     [--oracle-build /path/to/private/build]
 *     [--timeout-sec 300]
 *     [--check]
 *     [--json]
 */

import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  type PlayRecordingBundle113c,
} from '../../../src/server-host/index.ts'
import {
  PLAY_RECORDING_INPUT_FRAME_OFFSET,
  buildOracleScenarioJson,
} from '../import-play-recording.ts'
import { buildMultiClientOracleScenarioJson, isMultiClientBundle } from '../multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  readPlayRecordingManifest,
  writeFileAtomic,
  type PlayRecordingDirectoryMode,
  type PlayRecordingManifestEntry,
} from '../play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[collect-play-coverage]'

export const DEFAULT_K9_COVERAGE_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/k9-coverage')
export const MANIFEST_COMBINED_FUNCTION_COUNT = 4810
export const PLAY_COVERAGE_FIRST_FRAME = 3
export const DEFAULT_COLLECT_CONCURRENCY = 4
export const MIN_COLLECT_CONCURRENCY = 1
export const MAX_COLLECT_CONCURRENCY = 16
export const DEFAULT_TIMEOUT_SEC = 300

export interface PlayRecordingSourceItem {
  readonly mode: PlayRecordingDirectoryMode
  readonly dir: string
  readonly name: string
  readonly group: string | undefined
  readonly entry: PlayRecordingManifestEntry
  readonly bundlePath: string
}

export interface ValidatedCoverageHeader {
  readonly from: number
  readonly to: number
  readonly entries: number
  readonly hit: number
  readonly otherThreadHits: number
  readonly d2CommonHits: number
  readonly d2GameHits: number
}

export interface CollectPlayCoverageRunRequest {
  readonly item: PlayRecordingSourceItem
  readonly bundle: PlayRecordingBundle113c
  readonly oracleBuildDir: string
  readonly scratchParent: string
  readonly timeoutMs: number
}

export interface CollectPlayCoverageOptions {
  readonly outDir?: string | undefined
  readonly manualDir?: string | undefined
  readonly botDir?: string | undefined
  readonly groups?: readonly string[] | undefined
  readonly only?: readonly string[] | undefined
  readonly includeManual?: boolean | undefined
  readonly includeBot?: boolean | undefined
  readonly concurrency?: number | undefined
  readonly resume?: boolean | undefined
  readonly oracleBuildDir?: string | undefined
  readonly timeoutSec?: number | undefined
  readonly check?: boolean | undefined
  readonly json?: boolean | undefined
  readonly runOracleCover?: ((req: CollectPlayCoverageRunRequest) => Promise<Buffer>) | undefined
}

export interface CollectedCoverageRecord {
  readonly name: string
  readonly mode: PlayRecordingDirectoryMode
  readonly group: string | null
  readonly frames: number
  readonly skipped: boolean
  readonly hit: number
  readonly d2CommonHits: number
  readonly d2GameHits: number
  readonly gzBytes: number
  readonly durationMs: number
}

export interface CollectPlayCoverageReport {
  readonly outDir: string
  readonly selected: number
  readonly collected: number
  readonly skipped: number
  readonly totalGzBytes: number
  readonly unionD2CommonHits: number
  readonly unionD2GameHits: number
  readonly records: readonly CollectedCoverageRecord[]
}

export interface CoverageDirectoryCheckReport {
  readonly ok: boolean
  readonly outDir: string
  readonly fileCount: number
  readonly totalGzBytes: number
  readonly errors: readonly string[]
}

/**
 * Compress bytes with deterministic gzip metadata (`FLG = 0x00`, `MTIME = 0`, `OS = 0x03`) so
 * committed `.coverage.ndjson.gz` fixtures are reproducible and carry zero filename/timestamp leaks.
 */
export function gzipDeterministic113c(raw: Buffer): Buffer {
  const gz = Buffer.from(gzipSync(raw, { level: 9 }))
  if (gz.length < 10 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 0x08) {
    throw new Error('gzipSync produced invalid gzip header')
  }
  if (gz[3] !== 0x00) {
    throw new Error(`gzipSync produced non-zero FLG byte: 0x${gz[3]!.toString(16)}`)
  }
  gz[4] = 0
  gz[5] = 0
  gz[6] = 0
  gz[7] = 0
  gz[9] = 0x03
  return gz
}

/** Returns an error string if `gz` does not carry deterministic `FLG=0x00, MTIME=0, OS=0x03` header bytes. */
export function checkDeterministicGzipHeader(gz: Buffer): string | null {
  if (gz.length < 10 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 0x08) {
    return 'invalid gzip magic/method'
  }
  if (gz[3] !== 0x00) {
    return `non-zero gzip FLG=0x${gz[3]!.toString(16).padStart(2, '0')}`
  }
  if (gz[4] !== 0 || gz[5] !== 0 || gz[6] !== 0 || gz[7] !== 0) {
    return `non-zero gzip MTIME=${String(gz.readUInt32LE(4))}`
  }
  if (gz[9] !== 0x03) {
    return `unexpected gzip OS=0x${gz[9]!.toString(16).padStart(2, '0')} (expected 0x03 Unix)`
  }
  return null
}

/**
 * Zero-Divergence Coupling Invariant: returns `true` iff a manifest entry is strictly verified
 * zero-divergence across all compared F3+ frames with zero S2C or unit-state divergence and no
 * exception override. Bot entries MUST also carry explicit `outcome === 'zero-divergence'`.
 */
export function isVerifiedZeroDivergenceEntry(
  entry: PlayRecordingManifestEntry,
  mode: PlayRecordingDirectoryMode,
): boolean {
  if (entry.exceptionReason !== undefined || entry.exceptionKbProof !== undefined) return false
  if (entry.dllFramesCompared <= 0) return false
  if (entry.dllMatchingFrames !== entry.dllFramesCompared) return false
  if (entry.dllFirstDivergence !== null || entry.dllFirstStateDivergence !== null) return false
  if (mode === 'bot' && entry.outcome !== 'zero-divergence') return false
  if (entry.outcome !== undefined && entry.outcome !== 'zero-divergence') return false
  return computePlayRecordingOutcome(entry.dllFirstDivergence, entry.dllFirstStateDivergence) === 'zero-divergence'
}

/** Parse and strictly validate a `cover.ndjson` payload emitted by `d2oracle.dll`. */
export function validateCoverageNdjson(
  rawText: string,
  name: string,
  expected?: { readonly from?: number; readonly to?: number; readonly entries?: number },
): ValidatedCoverageHeader {
  const lines = rawText.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length === 0) {
    throw new Error(`${name}: empty cover.ndjson`)
  }
  const hdr = JSON.parse(lines[0]!) as {
    k?: unknown
    from?: unknown
    to?: unknown
    entries?: unknown
    hit?: unknown
    otherThreadHits?: unknown
  }
  if (hdr.k !== 'hdr') {
    throw new Error(`${name}: cover.ndjson missing header record`)
  }
  const from = typeof hdr.from === 'number' ? hdr.from : -1
  const to = typeof hdr.to === 'number' ? hdr.to : -1
  const entries = typeof hdr.entries === 'number' ? hdr.entries : -1
  const hit = typeof hdr.hit === 'number' ? hdr.hit : -1
  const otherThreadHits = typeof hdr.otherThreadHits === 'number' ? hdr.otherThreadHits : -1

  const wantEntries = expected?.entries ?? MANIFEST_COMBINED_FUNCTION_COUNT
  if (entries !== wantEntries) {
    throw new Error(`${name}: coverage hdr.entries=${String(entries)} != ${String(wantEntries)}`)
  }
  if (otherThreadHits !== 0) {
    throw new Error(`${name}: coverage hdr.otherThreadHits=${String(otherThreadHits)} != 0`)
  }
  if (expected?.from !== undefined && from !== expected.from) {
    throw new Error(`${name}: coverage hdr.from=${String(from)} != ${String(expected.from)}`)
  }
  if (expected?.from === undefined && (!Number.isInteger(from) || from < PLAY_COVERAGE_FIRST_FRAME)) {
    throw new Error(`${name}: coverage hdr.from=${String(from)} must be an integer >= ${String(PLAY_COVERAGE_FIRST_FRAME)}`)
  }
  if (expected?.to !== undefined && to !== expected.to) {
    throw new Error(`${name}: coverage hdr.to=${String(to)} != ${String(expected.to)}`)
  }
  if (!Number.isInteger(to) || to < from) {
    throw new Error(`${name}: coverage hdr.to=${String(to)} must be an integer >= from (${String(from)})`)
  }
  if (!Number.isInteger(hit) || hit <= 0) {
    throw new Error(`${name}: coverage hdr.hit=${String(hit)} must be a positive integer`)
  }

  let d2CommonHits = 0
  let d2GameHits = 0
  const seenVas = new Set<string>()
  const dataLines = lines.length - 1
  for (let i = 1; i < lines.length; i++) {
    const row = JSON.parse(lines[i]!) as { m?: unknown; va?: unknown; f?: unknown }
    if (row.m === 'D2Common') d2CommonHits++
    else if (row.m === 'D2Game') d2GameHits++
    else throw new Error(`${name}: unexpected coverage module ${String(row.m)} on line ${String(i + 1)}`)
    if (typeof row.va !== 'string' || !/^0x6[fF][cCdD][0-9a-fA-F]{5}$/.test(row.va)) {
      throw new Error(`${name}: invalid VA ${String(row.va)} on line ${String(i + 1)}`)
    }
    const vaKey = `${row.m}:${row.va.toUpperCase()}`
    if (seenVas.has(vaKey)) {
      throw new Error(`${name}: duplicate coverage VA ${vaKey} on line ${String(i + 1)}`)
    }
    seenVas.add(vaKey)
    if (typeof row.f !== 'number' || !Number.isInteger(row.f) || row.f < from || row.f > to) {
      throw new Error(`${name}: invalid hit frame ${String(row.f)} (expected integer in ${String(from)}..${String(to)})`)
    }
  }
  if (hit !== dataLines) {
    throw new Error(`${name}: coverage hdr.hit=${String(hit)} != dataLines=${String(dataLines)}`)
  }
  return { from, to, entries, hit, otherThreadHits, d2CommonHits, d2GameHits }
}

/** Load all manifest entries from manual and/or bot play-recording directories. */
export function loadAllPlayRecordingSources(opts: {
  readonly manualDir?: string | undefined
  readonly botDir?: string | undefined
  readonly includeManual?: boolean | undefined
  readonly includeBot?: boolean | undefined
}): PlayRecordingSourceItem[] {
  const manualDir = resolve(opts.manualDir ?? MANUAL_PLAY_RECORDINGS_DIR)
  const botDir = resolve(opts.botDir ?? BOT_PLAY_RECORDINGS_DIR)
  const includeManual = opts.includeManual ?? true
  const includeBot = opts.includeBot ?? true
  const items: PlayRecordingSourceItem[] = []
  const seenNames = new Set<string>()

  const loadDir = (dir: string, mode: PlayRecordingDirectoryMode): void => {
    if (!existsSync(join(dir, 'manifest.json'))) return
    const manifest = readPlayRecordingManifest(dir)
    for (const entry of manifest.recordings) {
      if (seenNames.has(entry.name)) {
        throw new Error(`Duplicate recording name "${entry.name}" across manual/bot manifests`)
      }
      seenNames.add(entry.name)
      items.push({
        mode,
        dir,
        name: entry.name,
        group: entry.group,
        entry,
        bundlePath: join(dir, `${entry.name}.d2play.json`),
      })
    }
  }

  if (includeManual) loadDir(manualDir, 'manual')
  if (includeBot) loadDir(botDir, 'bot')
  items.sort((a, b) => a.name.localeCompare(b.name))
  return items
}

/**
 * Filter loaded recording sources by `--group` / `--only` and strictly enforce the
 * Zero-Divergence Coupling Invariant.
 */
export function selectZeroDivergenceSources(
  allSources: readonly PlayRecordingSourceItem[],
  opts: { readonly groups?: readonly string[] | undefined; readonly only?: readonly string[] | undefined },
): { readonly selected: PlayRecordingSourceItem[]; readonly rejectedNonZeroDiv: string[] } {
  const byName = new Map<string, PlayRecordingSourceItem>()
  for (const s of allSources) byName.set(s.name, s)

  const onlySet = opts.only && opts.only.length > 0 ? new Set(opts.only) : null
  if (onlySet !== null) {
    for (const name of onlySet) {
      const found = byName.get(name)
      if (found === undefined) {
        throw new Error(`Unknown recording name in --only: ${JSON.stringify(name)}`)
      }
      if (!isVerifiedZeroDivergenceEntry(found.entry, found.mode)) {
        throw new Error(
          `Zero-divergence coupling violation: recording "${name}" is not verified zero-divergence (outcome=${String(found.entry.outcome)}, pktDiv=${String(found.entry.dllFirstDivergence)}, stateDiv=${String(found.entry.dllFirstStateDivergence)})`,
        )
      }
    }
  }

  const groupSet = opts.groups && opts.groups.length > 0 ? new Set(opts.groups) : null
  const selected: PlayRecordingSourceItem[] = []
  const rejectedNonZeroDiv: string[] = []

  for (const item of allSources) {
    if (onlySet !== null && !onlySet.has(item.name)) continue
    if (groupSet !== null && (item.group === undefined || !groupSet.has(item.group))) continue
    if (!isVerifiedZeroDivergenceEntry(item.entry, item.mode)) {
      rejectedNonZeroDiv.push(item.name)
      continue
    }
    selected.push(item)
  }

  return { selected, rejectedNonZeroDiv }
}

const MANAGED_ORACLE_SCENARIO_KEYS: ReadonlySet<string> = new Set([
  'oracleSnapshot',
  'oracleCover',
  'oracleS2cOutOfFrame',
  'oracleQueue0',
])

const OPTIONAL_SCENARIO_PASSTHROUGH_KEYS: ReadonlySet<string> = new Set([
  'gameType',
  'stateCount',
  'statIds',
  'classic',
  'hardcore',
])

export interface PreparedPlayCoverageSaves {
  readonly savePath: string
  readonly savePathsByClient: Readonly<Record<string, string>> | undefined
  readonly clientCount: number
}

/**
 * Validate that a multi-client play recording bundle contains per-client `.d2s` saves and
 * `.d2cap` captures for every client in `scenario.clients` (pairing with the manifest
 * zero-divergence gate that requires 0 S2C/state divergences across all clients).
 */
export function assertMultiClientBundleComplete(bundle: PlayRecordingBundle113c, name: string): void {
  if (!isMultiClientBundle(bundle)) return
  const clients = bundle.scenario.clients
  if (!Array.isArray(clients) || clients.length < 2) {
    throw new Error(`${name}: multi-client bundle has < 2 clients`)
  }
  const byClient = bundle.d2capByClient
  if (byClient === undefined) {
    throw new Error(`${name}: multi-client bundle is missing d2capByClient per-client captures`)
  }
  for (const cl of clients) {
    if (typeof cl.d2sBase64 !== 'string' || cl.d2sBase64.length === 0) {
      throw new Error(`${name}: multi-client bundle missing d2sBase64 for clientId=${String(cl.clientId)}`)
    }
    const cap = byClient[String(cl.clientId)]
    if (typeof cap !== 'string' || cap.length === 0) {
      throw new Error(
        `${name}: multi-client bundle missing d2capByClient capture for clientId=${String(cl.clientId)}`,
      )
    }
  }
}

/** Write single- or multi-client `.d2s` save files from a play bundle into `destDir`. */
export function writePlayCoverageSaveFiles(
  bundle: PlayRecordingBundle113c,
  name: string,
  destDir: string,
): PreparedPlayCoverageSaves {
  if (isMultiClientBundle(bundle)) {
    assertMultiClientBundleComplete(bundle, name)
    const clients = bundle.scenario.clients!
    const savePathsByClient: Record<string, string> = {}
    for (const cl of clients) {
      const clPath = join(destDir, `${name}.c${String(cl.clientId)}.d2s`)
      writeFileSync(clPath, playRecordingBase64ToBytes(cl.d2sBase64))
      savePathsByClient[String(cl.clientId)] = clPath
    }
    const c1Path = savePathsByClient['1']
    if (c1Path === undefined) {
      throw new Error(`${name}: multi-client bundle missing clientId=1 save`)
    }
    return { savePath: c1Path, savePathsByClient, clientCount: clients.length }
  }
  const d2sPath = join(destDir, `${name}.d2s`)
  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  return { savePath: d2sPath, savePathsByClient: undefined, clientCount: 1 }
}

/**
 * Returns `true` when `bundle` requires the out-of-frame capture binary pair
 * (`d2host-113c-oof.exe` + `d2oracle-oof.dll` via `"oracleS2cOutOfFrame": true` in
 * `run-headless-oracle.sh`), including multi-client bundles (`#2107`), `oracleSpawnPortal` /
 * `oracleSpawnMonster` directives (`#2106`), Queue-0 inputs, or `oraclePlayerPosRegistry`.
 */
export function requiresOutOfFrameOracle(bundle: PlayRecordingBundle113c): boolean {
  if (isMultiClientBundle(bundle)) return true
  const rawSc = bundle.scenario as unknown as Record<string, unknown>
  if (rawSc['s2cOutOfFrame'] === true || rawSc['oracleS2cOutOfFrame'] === true) return true
  if (rawSc['oraclePlayerPosRegistry'] === true) return true
  if (Array.isArray(rawSc['oracleSpawnPortal']) && rawSc['oracleSpawnPortal'].length > 0) return true
  if (Array.isArray(rawSc['oracleSpawnMonster']) && rawSc['oracleSpawnMonster'].length > 0) return true
  if (Array.isArray(rawSc['oracleQueue0']) && rawSc['oracleQueue0'].length > 0) return true
  return bundle.scenario.inputs.some((i) => i.queue === 0)
}

function shiftOracleSpawnDirectives(
  key: 'oracleSpawnPortal' | 'oracleSpawnMonster',
  entries: readonly unknown[],
  maxFrames: number,
): unknown[] {
  const shiftFrame = (rawFrame: number, idx: number): number => {
    const shiftedFrame = rawFrame + PLAY_RECORDING_INPUT_FRAME_OFFSET
    if (!Number.isInteger(shiftedFrame) || shiftedFrame < PLAY_COVERAGE_FIRST_FRAME || shiftedFrame > maxFrames) {
      throw new RangeError(
        `${key}[${String(idx)}] shifted frame ${String(shiftedFrame)} (kernel ${String(rawFrame)} + ${String(PLAY_RECORDING_INPUT_FRAME_OFFSET)}) is outside [${String(PLAY_COVERAGE_FIRST_FRAME)}, ${String(maxFrames)}]`,
      )
    }
    return shiftedFrame
  }
  return entries.map((entry, idx) => {
    if (Array.isArray(entry)) {
      if (entry.length > 0 && typeof entry[0] === 'number') {
        return [shiftFrame(entry[0], idx), ...entry.slice(1)]
      }
      return entry
    }
    if (typeof entry !== 'object' || entry === null) return entry
    const obj = entry as Record<string, unknown>
    if (typeof obj['frame'] !== 'number') return entry
    return { ...obj, frame: shiftFrame(obj['frame'], idx) }
  })
}

/**
 * Build the headless oracle scenario JSON configured for F3..N INT3 coverage capture.
 *
 * - Single-client bundles reuse `buildOracleScenarioJson` (which enables `oracleS2cOutOfFrame: true`
 *   and frame-shifts `oracleSpawnPortal` / `oracleSpawnMonster` by `+PLAY_RECORDING_INPUT_FRAME_OFFSET`).
 * - Multi-client bundles (`scenario.clients.length >= 2`, e.g. `K9-MP`, `k9-long-hardcore-party-loot`)
 *   reuse `buildMultiClientOracleScenarioJson` with `oracleS2cOutOfFrame: true` so
 *   `run-headless-oracle.sh` invokes `d2host-113c-oof.exe --clients N` + `d2oracle-oof.dll`.
 * - Any bundle requiring OOF directives (`oracleSpawnPortal`, `oracleSpawnMonster`, multi-client,
 *   Queue-0, `oraclePlayerPosRegistry`, `s2cOutOfFrame`) explicitly forces `oracleS2cOutOfFrame: true`
 *   (routing to `d2host-113c-oof.exe` + `d2oracle-oof.dll`) and shifts unmapped spawn directive frames.
 * - Optional `oracle*` directives and supplemental scenario flags (`gameType`, `stateCount`,
 *   `statIds`, `classic`, `hardcore`) are passed through cleanly without touching `d2oracle.c`.
 */
export function buildPlayCoverageScenarioJson(
  bundle: PlayRecordingBundle113c,
  name: string,
  savePath: string,
  savePathsByClient?: Readonly<Record<string, string>> | undefined,
): Record<string, unknown> {
  const base = isMultiClientBundle(bundle)
    ? buildMultiClientOracleScenarioJson(bundle, name, savePathsByClient ?? { '1': savePath })
    : buildOracleScenarioJson(bundle, name, savePath)
  const rest: Record<string, unknown> = { ...base }
  delete rest['oracleSnapshot']

  const frames = bundle.scenario.frames
  if (!Number.isInteger(frames) || frames < PLAY_COVERAGE_FIRST_FRAME) {
    throw new Error(`${name}: invalid frames=${String(frames)} for coverage window [${String(PLAY_COVERAGE_FIRST_FRAME)}, frames]`)
  }

  const rawSc = bundle.scenario as unknown as Record<string, unknown>
  for (const [key, val] of Object.entries(rawSc)) {
    if (val === undefined) continue
    if (key === 'oracleQueue0') {
      if (rest['oracleQueue0'] === undefined && Array.isArray(val) && val.length > 0) {
        rest['oracleQueue0'] = val
      }
      continue
    }
    if (key === 'oracleSpawnPortal' || key === 'oracleSpawnMonster') {
      if (rest[key] === undefined && Array.isArray(val) && val.length > 0) {
        rest[key] = shiftOracleSpawnDirectives(key, val, frames)
      }
      continue
    }
    if (MANAGED_ORACLE_SCENARIO_KEYS.has(key)) continue
    if (/^oracle[A-Z]/.test(key) || OPTIONAL_SCENARIO_PASSTHROUGH_KEYS.has(key)) {
      if (rest[key] === undefined) {
        rest[key] = val
      }
    }
  }

  if (requiresOutOfFrameOracle(bundle)) {
    rest['oracleS2cOutOfFrame'] = true
  }
  rest['oracleCover'] = [PLAY_COVERAGE_FIRST_FRAME, frames]
  return rest
}

/** Pre-build d2oracle + d2host binaries into an isolated `oracleBuildDir`. */
export function ensureOracleBuild(oracleBuildDir: string): void {
  mkdirSync(oracleBuildDir, { recursive: true })
  execFileSync('bash', [HOOK_BUILD_SCRIPT, oracleBuildDir], {
    cwd: REPO_ROOT,
    stdio: 'pipe',
    timeout: 120_000,
  })
  execFileSync('bash', [HEADLESS_BUILD_SCRIPT, oracleBuildDir], {
    cwd: REPO_ROOT,
    stdio: 'pipe',
    timeout: 120_000,
  })
}

/** Run `run-headless-oracle.sh` with `oracleCover: [3, frames]`, private `ORACLE_BUILD`, and unset `ORACLE_PREFIX`. */
export async function defaultRunOracleCover(req: CollectPlayCoverageRunRequest): Promise<Buffer> {
  mkdirSync(req.scratchParent, { recursive: true })
  const recScratch = mkdtempSync(join(req.scratchParent, `k9cov-${req.item.name.slice(0, 24)}-`))
  const pfxTmpDir = join(recScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const scenarioPath = join(recScratch, `${req.item.name}.scenario.json`)
  const rawTracePath = join(recScratch, `${req.item.name}.trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    const { savePath, savePathsByClient } = writePlayCoverageSaveFiles(req.bundle, req.item.name, recScratch)
    const scenarioObj = buildPlayCoverageScenarioJson(req.bundle, req.item.name, savePath, savePathsByClient)
    writeFileSync(scenarioPath, `${JSON.stringify(scenarioObj)}\n`, 'utf8')

    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env['ORACLE_PREFIX']
    delete env['ORACLE_DISPLAY']
    env['ORACLE_BUILD'] = req.oracleBuildDir
    env['TMPDIR'] = pfxTmpDir

    const proc = await new Promise<{
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
      readonly stderr: string
      readonly stdout: string
    }>((resolvePromise, rejectPromise) => {
      const child = spawn('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], {
        cwd: REPO_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const outChunks: Buffer[] = []
      const errChunks: Buffer[] = []
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, req.timeoutMs)
      child.stdout.on('data', (c: Buffer) => outChunks.push(c))
      child.stderr.on('data', (c: Buffer) => errChunks.push(c))
      child.on('error', (err) => {
        clearTimeout(timer)
        rejectPromise(err)
      })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        if (timedOut) {
          rejectPromise(new Error(`Timed out after ${String(req.timeoutMs)}ms collecting coverage for ${req.item.name}`))
          return
        }
        resolvePromise({
          code,
          signal,
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
        })
      })
    })

    const coverPath = join(rawWorkDir, 'cover.ndjson')
    if (proc.code !== 0 || !existsSync(coverPath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-600)
      throw new Error(
        `Headless oracle coverage failed for ${req.item.name} (rc=${String(proc.code)}, signal=${String(proc.signal)}): ${detail}`,
      )
    }
    return readFileSync(coverPath)
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(recScratch, { recursive: true, force: true })
  }
}

/** Verify every `.coverage.ndjson.gz` in `outDir` obeys deterministic gzip, valid header, and zero-divergence coupling. */
export function checkPlayCoverageDirectory(opts: {
  readonly outDir?: string | undefined
  readonly manualDir?: string | undefined
  readonly botDir?: string | undefined
}): CoverageDirectoryCheckReport {
  const outDir = resolve(opts.outDir ?? DEFAULT_K9_COVERAGE_DIR)
  const sources = loadAllPlayRecordingSources({
    manualDir: opts.manualDir,
    botDir: opts.botDir,
    includeManual: true,
    includeBot: true,
  })
  const byName = new Map(sources.map((s) => [s.name, s]))
  const errors: string[] = []
  let fileCount = 0
  let totalGzBytes = 0

  if (!existsSync(outDir)) {
    return {
      ok: false,
      outDir,
      fileCount: 0,
      totalGzBytes: 0,
      errors: [`${outDir}: coverage directory does not exist`],
    }
  }
  const validateFile = (abs: string, relLabel: string, fname: string, nested: boolean): void => {
    fileCount++
    const gz = readFileSync(abs)
    totalGzBytes += gz.length
    const name = fname.replace(/\.coverage\.ndjson\.gz$/, '')

    if (nested) {
      errors.push(`${relLabel}: nested subdirectory coverage file is not allowed (must reside directly in outDir)`)
    }
    const hdrErr = checkDeterministicGzipHeader(gz)
    if (hdrErr !== null) errors.push(`${relLabel}: ${hdrErr}`)

    const src = byName.get(name)
    if (src === undefined) {
      errors.push(`${relLabel}: no matching play recording in manual/bot manifest.json`)
      return
    }
    if (!isVerifiedZeroDivergenceEntry(src.entry, src.mode)) {
      errors.push(`${relLabel}: coupled play recording "${name}" is NOT verified zero-divergence`)
    }
    try {
      const text = gunzipSync(gz).toString('utf8')
      validateCoverageNdjson(text, name, {
        from: PLAY_COVERAGE_FIRST_FRAME,
        to: src.entry.frames,
        entries: MANIFEST_COMBINED_FUNCTION_COUNT,
      })
    } catch (e: unknown) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  const walkDir = (dir: string, nested: boolean): void => {
    const dirents = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const d of dirents) {
      const abs = join(dir, d.name)
      if (d.isDirectory()) {
        walkDir(abs, true)
      } else if (d.name.endsWith('.coverage.ndjson.gz')) {
        validateFile(abs, relative(outDir, abs), d.name, nested)
      }
    }
  }
  walkDir(outDir, false)
  return { ok: errors.length === 0, outDir, fileCount, totalGzBytes, errors }
}

function addHitsToUnion(rawText: string, cSet: Set<string>, gSet: Set<string>): void {
  const lines = rawText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (!ln) continue
    const o = JSON.parse(ln) as { m?: string; va?: string }
    if (o.m === 'D2Common' && o.va) cSet.add(o.va.toUpperCase())
    else if (o.m === 'D2Game' && o.va) gSet.add(o.va.toUpperCase())
  }
}

export async function collectPlayCoverage(
  options: CollectPlayCoverageOptions = {},
): Promise<CollectPlayCoverageReport> {
  const outDir = resolve(options.outDir ?? DEFAULT_K9_COVERAGE_DIR)
  const concurrency = options.concurrency ?? DEFAULT_COLLECT_CONCURRENCY
  if (
    !Number.isInteger(concurrency) ||
    concurrency < MIN_COLLECT_CONCURRENCY ||
    concurrency > MAX_COLLECT_CONCURRENCY
  ) {
    throw new Error(
      `Invalid concurrency ${String(concurrency)} (expected integer in [${String(MIN_COLLECT_CONCURRENCY)}, ${String(MAX_COLLECT_CONCURRENCY)}])`,
    )
  }
  const timeoutSec = options.timeoutSec ?? DEFAULT_TIMEOUT_SEC
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    throw new Error(`Invalid timeoutSec ${String(timeoutSec)}`)
  }
  const resume = options.resume === true
  const jsonOutput = options.json === true
  const runCoverFn = options.runOracleCover ?? defaultRunOracleCover

  const logInfo = (msg: string): void => {
    if (jsonOutput) console.error(msg)
    else console.log(msg)
  }

  // If neither --manual nor --bot is specified, include both (unless --group is given, which only matches bot entries).
  const includeManual =
    options.includeManual !== undefined
      ? options.includeManual
      : options.includeBot === true
        ? false
        : !(options.groups && options.groups.length > 0)
  const includeBot =
    options.includeBot !== undefined ? options.includeBot : options.includeManual === true ? false : true

  const allSources = loadAllPlayRecordingSources({
    manualDir: options.manualDir,
    botDir: options.botDir,
    includeManual,
    includeBot,
  })
  const { selected, rejectedNonZeroDiv } = selectZeroDivergenceSources(allSources, {
    groups: options.groups,
    only: options.only,
  })

  if (rejectedNonZeroDiv.length > 0) {
    let removedStale = 0
    for (const badName of rejectedNonZeroDiv) {
      const stalePath = join(outDir, `${badName}.coverage.ndjson.gz`)
      if (existsSync(stalePath)) {
        rmSync(stalePath, { force: true })
        removedStale++
      }
    }
    const staleNote = removedStale > 0 ? ` (removed ${String(removedStale)} stale coverage file(s))` : ''
    logInfo(
      `${LOG} Skipped ${String(rejectedNonZeroDiv.length)} non-zero-divergence recording(s)${staleNote}: ${rejectedNonZeroDiv.join(', ')}`,
    )
  }

  mkdirSync(outDir, { recursive: true })
  const scratchRoot = mkdtempSync(join(tmpdir(), 'd2oracle-k9cov-'))
  const providedBuildDir = options.oracleBuildDir ?? process.env['ORACLE_BUILD']
  const ownBuildDir =
    options.runOracleCover === undefined && (providedBuildDir === undefined || providedBuildDir === '')
      ? mkdtempSync(join(tmpdir(), 'd2oracle-k9cov-build-'))
      : null
  const oracleBuildDir = ownBuildDir ?? (providedBuildDir ?? '')

  const unionC = new Set<string>()
  const unionG = new Set<string>()
  const records: CollectedCoverageRecord[] = new Array(selected.length)
  let nextIdx = 0
  let doneCount = 0

  try {
    if (options.runOracleCover === undefined) {
      ensureOracleBuild(oracleBuildDir)
    }

    const worker = async (): Promise<void> => {
      for (;;) {
        const idx = nextIdx++
        if (idx >= selected.length) return
        const item = selected[idx]!
        const dstPath = join(outDir, `${item.name}.coverage.ndjson.gz`)
        const t0 = Date.now()

        if (resume && existsSync(dstPath)) {
          try {
            const existingGz = readFileSync(dstPath)
            if (checkDeterministicGzipHeader(existingGz) === null) {
              const existingText = gunzipSync(existingGz).toString('utf8')
              const valid = validateCoverageNdjson(existingText, item.name, {
                from: PLAY_COVERAGE_FIRST_FRAME,
                to: item.entry.frames,
                entries: MANIFEST_COMBINED_FUNCTION_COUNT,
              })
              addHitsToUnion(existingText, unionC, unionG)
              records[idx] = {
                name: item.name,
                mode: item.mode,
                group: item.group ?? null,
                frames: item.entry.frames,
                skipped: true,
                hit: valid.hit,
                d2CommonHits: valid.d2CommonHits,
                d2GameHits: valid.d2GameHits,
                gzBytes: existingGz.length,
                durationMs: Date.now() - t0,
              }
              doneCount++
              continue
            }
          } catch {
            // Invalid cached file — re-collect below.
          }
        }

        if (!existsSync(item.bundlePath)) {
          throw new Error(`${item.name}: missing bundle ${item.bundlePath}`)
        }
        const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(item.bundlePath, 'utf8')))
        assertMultiClientBundleComplete(bundle, item.name)
        const rawCover = await runCoverFn({
          item,
          bundle,
          oracleBuildDir,
          scratchParent: scratchRoot,
          timeoutMs: Math.round(timeoutSec * 1000),
        })
        const rawText = rawCover.toString('utf8')
        const valid = validateCoverageNdjson(rawText, item.name, {
          from: PLAY_COVERAGE_FIRST_FRAME,
          to: bundle.scenario.frames,
          entries: MANIFEST_COMBINED_FUNCTION_COUNT,
        })
        const gz = gzipDeterministic113c(rawCover)
        writeFileAtomic(dstPath, gz)
        addHitsToUnion(rawText, unionC, unionG)
        const durationMs = Date.now() - t0
        records[idx] = {
          name: item.name,
          mode: item.mode,
          group: item.group ?? null,
          frames: bundle.scenario.frames,
          skipped: false,
          hit: valid.hit,
          d2CommonHits: valid.d2CommonHits,
          d2GameHits: valid.d2GameHits,
          gzBytes: gz.length,
          durationMs,
        }
        doneCount++
        logInfo(
          `${LOG} [${String(doneCount)}/${String(selected.length)}] ${item.group ?? 'manual'} ${item.name}: frames=${String(bundle.scenario.frames)} hit=${String(valid.hit)} (C:${String(valid.d2CommonHits)},G:${String(valid.d2GameHits)}) ${String(gz.length)}B ${(durationMs / 1000).toFixed(1)}s | union=${String(unionC.size + unionG.size)} (C:${String(unionC.size)},G:${String(unionG.size)})`,
        )
      }
    }

    const workers: Promise<void>[] = []
    for (let w = 0; w < Math.min(concurrency, Math.max(1, selected.length)); w++) {
      workers.push(worker())
    }
    await Promise.all(workers)
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true })
    if (ownBuildDir !== null) {
      rmSync(ownBuildDir, { recursive: true, force: true })
    }
  }

  let collected = 0
  let skipped = 0
  let totalGzBytes = 0
  for (const r of records) {
    if (r.skipped) skipped++
    else collected++
    totalGzBytes += r.gzBytes
  }
  return {
    outDir,
    selected: selected.length,
    collected,
    skipped,
    totalGzBytes,
    unionD2CommonHits: unionC.size,
    unionD2GameHits: unionG.size,
    records,
  }
}

function splitCsv(raw: string, flag: string): string[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) throw new Error(`${flag} requires at least one non-empty value`)
  return parts
}

export function parseCollectPlayCoverageCli(argv: readonly string[]): CollectPlayCoverageOptions {
  const groups: string[] = []
  const only: string[] = []
  let outDir: string | undefined
  let oracleBuildDir: string | undefined
  let includeManual: boolean | undefined
  let includeBot: boolean | undefined
  let concurrency: number | undefined
  let timeoutSec: number | undefined
  let resume = false
  let check = false
  let json = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const reqVal = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined || v.trim().length === 0 || v.startsWith('--')) {
        throw new Error(`${flag} requires a non-empty value`)
      }
      return v
    }
    if (arg === '--group') {
      for (const g of splitCsv(reqVal(arg), arg)) if (!groups.includes(g)) groups.push(g)
    } else if (arg === '--only') {
      for (const n of splitCsv(reqVal(arg), arg)) if (!only.includes(n)) only.push(n)
    } else if (arg === '--out-dir') {
      outDir = reqVal(arg)
    } else if (arg === '--oracle-build') {
      oracleBuildDir = reqVal(arg)
    } else if (arg === '--manual') {
      includeManual = true
    } else if (arg === '--bot') {
      includeBot = true
    } else if (arg === '--concurrency') {
      const raw = reqVal(arg)
      if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`Invalid --concurrency ${JSON.stringify(raw)}`)
      concurrency = Number.parseInt(raw, 10)
    } else if (arg === '--timeout-sec') {
      const raw = reqVal(arg)
      if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`Invalid --timeout-sec ${JSON.stringify(raw)}`)
      timeoutSec = Number.parseInt(raw, 10)
    } else if (arg === '--resume') {
      resume = true
    } else if (arg === '--check') {
      check = true
    } else if (arg === '--json') {
      json = true
    } else {
      throw new Error(`Unknown argument ${JSON.stringify(arg)}`)
    }
  }

  return {
    ...(groups.length > 0 ? { groups } : {}),
    ...(only.length > 0 ? { only } : {}),
    ...(outDir !== undefined ? { outDir } : {}),
    ...(oracleBuildDir !== undefined ? { oracleBuildDir } : {}),
    ...(includeManual !== undefined ? { includeManual } : {}),
    ...(includeBot !== undefined ? { includeBot } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(timeoutSec !== undefined ? { timeoutSec } : {}),
    ...(resume ? { resume: true } : {}),
    ...(check ? { check: true } : {}),
    ...(json ? { json: true } : {}),
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  const opts = parseCollectPlayCoverageCli(process.argv.slice(2))
  if (opts.check === true) {
    const res = checkPlayCoverageDirectory({ outDir: opts.outDir })
    if (opts.json === true) {
      console.log(JSON.stringify(res, null, 2))
    } else if (res.ok) {
      console.log(
        `${LOG} CHECK OK: ${String(res.fileCount)} coverage files (${(res.totalGzBytes / 1024).toFixed(1)} KiB) verified zero-divergence & deterministic gzip`,
      )
    } else {
      console.error(`${LOG} CHECK FAILED (${String(res.errors.length)} errors):`)
      for (const e of res.errors) console.error(`  - ${e}`)
    }
    process.exit(res.ok ? 0 : 1)
  }
  collectPlayCoverage(opts).then(
    (report) => {
      if (opts.json === true) {
        console.log(JSON.stringify(report, null, 2))
      } else {
        console.log(
          `${LOG} Done: selected=${String(report.selected)} collected=${String(report.collected)} skipped=${String(report.skipped)} size=${(report.totalGzBytes / 1024).toFixed(1)} KiB union=${String(report.unionD2CommonHits + report.unionD2GameHits)} (D2Common=${String(report.unionD2CommonHits)}, D2Game=${String(report.unionD2GameHits)})`,
        )
      }
      process.exit(0)
    },
    (err: unknown) => {
      console.error(`${LOG} FAIL:`, err instanceof Error ? err.message : String(err))
      process.exit(1)
    },
  )
}
