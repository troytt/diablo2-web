#!/usr/bin/env npx tsx
/**
 * `#2037` / `#2053`: re-record play-recording fixtures in either the manual directory
 * (`tests/fixtures/oracle/play/recordings/`, default) or the K7 bot directory (`--bot` ->
 * `tests/fixtures/oracle/play/bot-recordings/`, or `--dir <path>`).
 *
 * Every non-blocked fixture is `<name>.d2play.json` (save + inputs + the S2C stream of the TS
 * kernel) next to `<name>.dll-trace.ndjson.gz`, the trace of the same save + inputs on the real
 * 1.13c DLLs. The DLL trace only depends on the save and the inputs, so it never changes; the
 * recorded S2C stream does change whenever a kernel fix changes behaviour. This tool replays every
 * non-blocked fixture's inputs on today's kernel, rewrites the bundle's `.d2cap` and updates
 * `manifest.json` atomically with the number of frames identical to the DLL and the first diverging
 * packet / unit-state frames.
 *
 * Usage:
 *   npx tsx tools/oracle/rerecord-play-recordings.ts [--dir <path> | --bot] [--check] [--allow-regression] [--tiles <dir>] [name ...]
 *
 * `--check` only reports (no files are written). Both `dllFirstDivergence` (S2C packets) and
 * `dllFirstStateDivergence` (players/monsters unit state) are ratchets checked via null-safe
 * `hasDivergenceRegressed`: the tool refuses to write a recording if either first-divergence frame
 * regressed (from `null` to any frame, or to an earlier frame) unless `--allow-regression` is
 * passed. Entries with `outcome === 'blocked'` are skipped and preserved intact.
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { parsePlayRecordingBundle113c, replayPlayRecording113c } from '../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  collectKernelUnitRows,
  compareOracleWithRecording,
  createUnitStateProbe,
} from './import-play-recording.ts'
import {
  computePlayRecordingOutcome,
  hasDivergenceRegressed,
  isBotManifestDir,
  isBotManifestEntry,
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
  writeFileAtomic,
  writePlayRecordingManifestAtomic,
  type PlayRecordingManifest,
  type PlayRecordingManifestEntry,
  type PlayRecordingOutcome,
} from './play-recording-manifest.ts'

export { collectKernelUnitRows, createUnitStateProbe }
export type { PlayRecordingManifest, PlayRecordingManifestEntry, PlayRecordingOutcome }

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const LOG = '[rerecord-play-recordings]'

type AreaBootstrapResolver = ReturnType<typeof createAreaBootstrapResolver>

export interface RerecordPlayRecordingsOptions {
  readonly dir?: string | undefined
  readonly bot?: boolean | undefined
  readonly check?: boolean | undefined
  readonly allowRegression?: boolean | undefined
  readonly tilesDir?: string | undefined
  readonly names?: readonly string[] | undefined
  /** Optional pre-loaded area bootstrap resolver (avoids reloading packed tiles in tests). */
  readonly resolveAreaBootstrap?: AreaBootstrapResolver | undefined
}

export interface RerecordEntrySummary {
  readonly name: string
  readonly skippedBlocked: boolean
  readonly regressed: boolean
  readonly packetRegressed: boolean
  readonly stateRegressed: boolean
  readonly changed: boolean
  readonly prevFirstDivergence: number | null
  readonly nextFirstDivergence: number | null
  readonly prevFirstStateDivergence: number | null
  readonly nextFirstStateDivergence: number | null
}

export interface RerecordPlayRecordingsResult {
  readonly fixtureDir: string
  readonly manifest: PlayRecordingManifest
  readonly entries: readonly RerecordEntrySummary[]
  readonly failed: boolean
}

export function parseRerecordPlayRecordingsCli(
  argv: readonly string[],
): RerecordPlayRecordingsOptions {
  let dir: string | undefined
  let bot = false
  let check = false
  let allowRegression = false
  let tilesDir: string | undefined
  const names: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${flag} requires a value`)
      return v
    }
    if (arg === '--dir') dir = value(arg)
    else if (arg === '--bot') bot = true
    else if (arg === '--check') check = true
    else if (arg === '--allow-regression') allowRegression = true
    else if (arg === '--tiles') tilesDir = value(arg)
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else names.push(arg)
  }
  if (bot && dir !== undefined) {
    throw new Error('Cannot specify both --bot and --dir')
  }
  return {
    ...(dir !== undefined ? { dir } : {}),
    ...(bot ? { bot } : {}),
    check,
    allowRegression,
    ...(tilesDir !== undefined ? { tilesDir } : {}),
    names,
  }
}

export async function rerecordPlayRecordings(
  options: RerecordPlayRecordingsOptions = {},
): Promise<RerecordPlayRecordingsResult> {
  if (options.bot === true && options.dir !== undefined) {
    throw new Error('Cannot specify both --bot and --dir')
  }
  const fixtureDir =
    options.bot === true
      ? resolvePlayRecordingDir('bot')
      : options.dir !== undefined
        ? resolvePlayRecordingDir(options.dir)
        : resolvePlayRecordingDir('manual')

  const check = options.check === true
  const allowRegression = options.allowRegression === true
  const names = options.names ?? []

  const manifest = readPlayRecordingManifest(fixtureDir)
  const knownNames = new Set(manifest.recordings.map((r) => r.name))
  for (const requested of names) {
    if (!knownNames.has(requested)) {
      throw new Error(`Unknown recording ${JSON.stringify(requested)} in ${fixtureDir}/manifest.json`)
    }
  }
  const nameFilter = names.length > 0 ? new Set(names) : null
  const isBotTarget =
    options.bot === true ||
    isBotManifestDir(fixtureDir) ||
    manifest.recordings.some((entry) => isBotManifestEntry(entry))

  const willReplayAny = manifest.recordings.some(
    (entry) =>
      (nameFilter === null || nameFilter.has(entry.name)) && entry.outcome !== 'blocked',
  )

  let resolveAreaBootstrap = options.resolveAreaBootstrap
  if (willReplayAny && resolveAreaBootstrap === undefined) {
    const tilesDir = resolve(
      options.tilesDir !== undefined ? options.tilesDir : join(REPO_ROOT, 'public/act-packs/tiles'),
    )
    const mapService = await loadMapServiceFromDir(tilesDir)
    if (mapService.getDrlgBundleData() === null) {
      throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
    }
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }

  let failed = false
  const summaries: RerecordEntrySummary[] = []
  const nextRecordings: PlayRecordingManifestEntry[] = []

  for (const entry of manifest.recordings) {
    if (nameFilter !== null && !nameFilter.has(entry.name)) {
      nextRecordings.push(entry)
      continue
    }
    if (entry.outcome === 'blocked') {
      const issueTag = entry.issue !== undefined ? ` (#${entry.issue})` : ''
      console.log(`${LOG} ${entry.name}${issueTag}: skipped (outcome=blocked)`)
      nextRecordings.push(entry)
      summaries.push({
        name: entry.name,
        skippedBlocked: true,
        regressed: false,
        packetRegressed: false,
        stateRegressed: false,
        changed: false,
        prevFirstDivergence: entry.dllFirstDivergence,
        nextFirstDivergence: entry.dllFirstDivergence,
        prevFirstStateDivergence: entry.dllFirstStateDivergence,
        nextFirstStateDivergence: entry.dllFirstStateDivergence,
      })
      continue
    }

    const bundlePath = join(fixtureDir, `${entry.name}.d2play.json`)
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
    const oracleText = gunzipSync(
      readFileSync(join(fixtureDir, `${entry.name}.dll-trace.ndjson.gz`)),
    ).toString('utf8')
    const probe = createUnitStateProbe(oracleText)
    const res = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap: resolveAreaBootstrap!,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: probe.onFrame,
      onAfterReplay: probe.onAfterReplay,
    })
    const stateDiv = probe.finish()
    if (
      res.firstMismatch !== null &&
      res.firstMismatch.kind !== 's2c-record' &&
      res.firstMismatch.kind !== 's2c-count'
    ) {
      throw new Error(`${entry.name}: inputs did not replay: ${JSON.stringify(res.firstMismatch)}`)
    }
    const cmp = compareOracleWithRecording(oracleText, res.replayed.d2cap, bundle.scenario.frames)
    const changed = res.firstMismatch !== null
    const firstFrame = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
    const firstStateFrame = stateDiv === null ? null : stateDiv.frame
    const show = (f: number | null): string => (f === null ? 'none' : `F${f}`)
    const issueTag = entry.issue !== undefined ? ` (#${entry.issue})` : ''
    console.log(
      `${LOG} ${entry.name}${issueTag}: DLL-identical ${cmp.matchingFrames}/${cmp.framesCompared} (was ${entry.dllMatchingFrames}), F2 ${cmp.joinOraclePackets - cmp.joinOraclePacketsMissingFromRecording}/${cmp.joinOraclePackets} (order=${cmp.joinOracleOrderMatches ? 'ok' : 'MISMATCH'}), first divergence ${show(firstFrame)} (was ${show(entry.dllFirstDivergence)}), first state divergence ${show(firstStateFrame)} (was ${show(entry.dllFirstStateDivergence)}), stream ${changed ? 'CHANGED' : 'unchanged'}`,
    )
    if (stateDiv !== null) {
      const only = (a: readonly string[], b: readonly string[]): string =>
        a
          .filter((v) => !b.includes(v))
          .slice(0, 3)
          .join(' | ')
      const fieldSuffix = stateDiv.field !== undefined ? `:${stateDiv.field}` : ''
      const idSuffix = stateDiv.unitId != null ? ` id=${stateDiv.unitId}` : ''
      console.log(
        `${LOG}   unit state first differs at F${stateDiv.frame} (${stateDiv.kind}${fieldSuffix}${idSuffix}): DLL ${only(stateDiv.oracle, stateDiv.kernel)} / kernel ${only(stateDiv.kernel, stateDiv.oracle)}`,
      )
    }

    const f2Failed =
      firstFrame === null &&
      (cmp.joinOraclePacketsMissingFromRecording !== 0 || !cmp.joinOracleOrderMatches)
    const packetRegressed = hasDivergenceRegressed(entry.dllFirstDivergence, firstFrame) || f2Failed
    const stateRegressed = hasDivergenceRegressed(entry.dllFirstStateDivergence, firstStateFrame)
    const regressed = packetRegressed || stateRegressed

    summaries.push({
      name: entry.name,
      skippedBlocked: false,
      regressed,
      packetRegressed,
      stateRegressed,
      changed,
      prevFirstDivergence: entry.dllFirstDivergence,
      nextFirstDivergence: firstFrame,
      prevFirstStateDivergence: entry.dllFirstStateDivergence,
      nextFirstStateDivergence: firstStateFrame,
    })

    if (regressed && !allowRegression) {
      const reasons: string[] = []
      if (packetRegressed) {
        reasons.push(
          `S2C first divergence regressed (${show(entry.dllFirstDivergence)} -> ${show(firstFrame)})`,
        )
      }
      if (stateRegressed) {
        reasons.push(
          `unit-state first divergence regressed (${show(entry.dllFirstStateDivergence)} -> ${show(firstStateFrame)})`,
        )
      }
      console.error(`${LOG} ${entry.name}: ${reasons.join('; ')}; not written`)
      failed = true
      nextRecordings.push(entry)
      continue
    }

    if (check) {
      nextRecordings.push(entry)
      continue
    }

    const shouldSetOutcome = isBotTarget || entry.outcome !== undefined
    const updatedEntry: PlayRecordingManifestEntry = {
      name: entry.name,
      ...(entry.issue !== undefined ? { issue: entry.issue } : {}),
      frames: entry.frames,
      inputs: entry.inputs,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      dllFirstDivergence: firstFrame,
      dllFirstStateDivergence: firstStateFrame,
      ...(shouldSetOutcome
        ? { outcome: computePlayRecordingOutcome(firstFrame, firstStateFrame) }
        : {}),
      ...(entry.cellId !== undefined ? { cellId: entry.cellId } : {}),
      ...(entry.group !== undefined ? { group: entry.group } : {}),
      // A documented exception stays one only while the entry still diverges.
      ...(entry.exceptionReason !== undefined && (firstFrame !== null || firstStateFrame !== null)
        ? {
            exceptionReason: entry.exceptionReason,
            ...(entry.exceptionKbProof !== undefined
              ? { exceptionKbProof: entry.exceptionKbProof }
              : {}),
          }
        : {}),
      ...(entry.frozenAt !== undefined ? { frozenAt: entry.frozenAt } : {}),
    }
    nextRecordings.push(updatedEntry)
    if (changed) {
      writeFileAtomic(bundlePath, JSON.stringify({ ...bundle, d2cap: res.replayed.d2cap }))
    }
  }

  const nextManifest: PlayRecordingManifest = { recordings: nextRecordings }
  if (!check) {
    writePlayRecordingManifestAtomic(fixtureDir, nextManifest)
  }

  return {
    fixtureDir,
    manifest: nextManifest,
    entries: summaries,
    failed,
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  rerecordPlayRecordings(parseRerecordPlayRecordingsCli(process.argv.slice(2))).then(
    (res) => {
      if (res.failed) process.exit(1)
    },
    (err: unknown) => {
      console.error(err)
      process.exit(1)
    },
  )
}
