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
 *   npx tsx tools/oracle/rerecord-play-recordings.ts
 *     [--dir <path> | --bot]
 *     [--group <G1[,G2,...]>]
 *     [--difficulty <0|1|2>]
 *     [--class <0..6>]
 *     [--check] [--allow-regression] [--tiles <dir>] [--help] [name ...]
 *
 * Filters (`--group`, `--difficulty`, `--class`, and positional recording names) compose by
 * intersection (a recording runs iff it matches every supplied filter). `--group` validates
 * strictly against `ALL_BOT_RECORDING_GROUP_IDS` and requires `--bot` or `--dir`.
 * `--difficulty` reads `bundle.scenario.difficulty ?? 0`. `--class` decodes the embedded `.d2s`
 * save (offset `+0x28`, `0=Ama..6=Asn`).
 *
 * `--check` only reports (no files are written). Both `dllFirstDivergence` (S2C packets) and
 * `dllFirstStateDivergence` (players/monsters unit state) are ratchets checked via null-safe
 * `hasDivergenceRegressed`: the tool refuses to write a recording if either first-divergence frame
 * regressed (from `null` to any frame, or to an earlier frame) unless `--allow-regression` is
 * passed. Entries with `outcome === 'blocked'` are skipped and preserved intact.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { ALL_BOT_RECORDING_GROUP_IDS, type BotRecordingGroupId } from './act-catalog-schema.ts'
import {
  collectKernelUnitRows,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from './multi-client-replay.ts'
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
const ALL_BOT_GROUP_SET: ReadonlySet<string> = new Set<string>(ALL_BOT_RECORDING_GROUP_IDS)
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Byte offset of `charClass` (`0..6`) in a v1.13c `.d2s` save header. */
export const D2S_CLASS_ID_OFFSET = 0x28
/** Minimum `.d2s` byte length needed to read `charClass` at offset `+0x28`. */
/** Authoritative Diablo II v1.13c `.d2s` save header magic (`55 AA 55 AA` LE at `+0x00..+0x03`). */
export const D2S_HEADER_MAGIC = 0xaa55aa55
export const D2S_MIN_CLASS_HEADER_BYTES = D2S_CLASS_ID_OFFSET + 1
/** Valid LoD 1.13c player class IDs (`0=Amazon .. 6=Assassin`). */
export type D2sCharClassId = 0 | 1 | 2 | 3 | 4 | 5 | 6
/** Valid Diablo II difficulty IDs (`0=Normal, 1=Nightmare, 2=Hell`). */
export type RecordingDifficulty = 0 | 1 | 2

export const RERECORD_PLAY_RECORDINGS_USAGE = [
  'Usage: npx tsx tools/oracle/rerecord-play-recordings.ts [options] [name ...]',
  '',
  'Options:',
  '  --bot                     Target tests/fixtures/oracle/play/bot-recordings/',
  '  --dir <path>              Target a custom play-recording directory (cannot combine with --bot)',
  '  --group <G1[,G2,...]>     Filter by manifest entry group (repeatable or CSV; requires --bot or --dir)',
  `                            Allowed: ${ALL_BOT_RECORDING_GROUP_IDS.join(', ')}`,
  '  --difficulty <0|1|2>      Filter by scenario difficulty (repeatable or CSV; 0=Normal, 1=NM, 2=Hell)',
  '  --class <0..6>            Filter by .d2s class byte at +0x28 (repeatable or CSV;',
  '                            0=Ama, 1=Sor, 2=Nec, 3=Pal, 4=Bar, 5=Dru, 6=Asn; Client 1 for multi-client)',
  '  --check                   Report parity status without modifying bundles or manifest.json',
  '  --allow-regression        Allow writing entries whose first-divergence frame regressed',
  '  --tiles <dir>             Packed tiles directory (default: public/act-packs/tiles)',
  '  --help, -h                Show this help text and exit',
  '',
  'Multiple filters compose by intersection (entry runs iff it matches all specified filters).',
].join('\n')

type AreaBootstrapResolver = ReturnType<typeof createAreaBootstrapResolver>

export interface RerecordPlayRecordingsOptions {
  readonly dir?: string | undefined
  readonly bot?: boolean | undefined
  readonly groups?: readonly BotRecordingGroupId[] | undefined
  readonly difficulties?: readonly RecordingDifficulty[] | undefined
  readonly classes?: readonly D2sCharClassId[] | undefined
  readonly check?: boolean | undefined
  readonly allowRegression?: boolean | undefined
  readonly tilesDir?: string | undefined
  readonly names?: readonly string[] | undefined
  readonly help?: boolean | undefined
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

function splitStrictCsvTokens(raw: string, flag: string): string[] {
  if (raw.trim().length === 0) {
    throw new Error(`${flag} requires at least one non-empty value`)
  }
  const parts = raw.split(',').map((token) => token.trim())
  if (parts.some((token) => token.length === 0)) {
    throw new Error(`${flag} contains an empty token in ${JSON.stringify(raw)}`)
  }
  return parts
}

function validateBotGroupToken(token: string): BotRecordingGroupId {
  if (!ALL_BOT_GROUP_SET.has(token)) {
    throw new Error(
      `--group: unknown group ${JSON.stringify(token)} (allowed: ${ALL_BOT_RECORDING_GROUP_IDS.join(', ')})`,
    )
  }
  return token as BotRecordingGroupId
}

function parseDifficultyToken(token: string): RecordingDifficulty {
  if (!/^[012]$/.test(token)) {
    throw new Error(`--difficulty: invalid value ${JSON.stringify(token)} (expected integer 0, 1, or 2)`)
  }
  return Number.parseInt(token, 10) as RecordingDifficulty
}

function parseClassToken(token: string): D2sCharClassId {
  if (!/^[0-6]$/.test(token)) {
    throw new Error(`--class: invalid value ${JSON.stringify(token)} (expected integer 0..6)`)
  }
  return Number.parseInt(token, 10) as D2sCharClassId
}

function normalizeValidatedFilters(options: RerecordPlayRecordingsOptions): {
  readonly groups: readonly BotRecordingGroupId[]
  readonly difficulties: readonly RecordingDifficulty[]
  readonly classes: readonly D2sCharClassId[]
} {
  const groups: BotRecordingGroupId[] = []
  for (const raw of options.groups ?? []) {
    const g = validateBotGroupToken(String(raw))
    if (!groups.includes(g)) groups.push(g)
  }
  const difficulties: RecordingDifficulty[] = []
  for (const raw of options.difficulties ?? []) {
    if (raw !== 0 && raw !== 1 && raw !== 2) {
      throw new Error(
        `--difficulty: invalid value ${JSON.stringify(raw)} (expected integer 0, 1, or 2)`,
      )
    }
    if (!difficulties.includes(raw)) difficulties.push(raw)
  }
  const classes: D2sCharClassId[] = []
  for (const raw of options.classes ?? []) {
    if (!Number.isInteger(raw) || raw < 0 || raw > 6) {
      throw new Error(`--class: invalid value ${JSON.stringify(raw)} (expected integer 0..6)`)
    }
    if (!classes.includes(raw)) classes.push(raw)
  }
  return { groups, difficulties, classes }
}

/**
 * Decode a play-recording bundle's primary (single-client or multi-client Client 1) `.d2s` save
 * and return its authoritative v1.13c character class byte at offset `+0x28` (`0..6`).
 */
export function extractRecordingD2sClassId(
  bundle: Pick<PlayRecordingBundle113c, 'name' | 'd2sBase64'> & {
    readonly scenario?: {
      readonly clients?: readonly { readonly clientId: number; readonly d2sBase64: string }[] | undefined
    } | undefined
  },
): D2sCharClassId {
  const clients = bundle.scenario?.clients
  const client1Save =
    clients !== undefined && clients.length > 0
      ? (clients.find((c) => c.clientId === 1) ?? clients[0])?.d2sBase64
      : undefined
  const rawBase64 = bundle.d2sBase64.trim().length > 0 ? bundle.d2sBase64 : (client1Save ?? '')
  const trimmed = rawBase64.replace(/\s+/g, '')
  if (trimmed.length === 0 || !BASE64_RE.test(trimmed)) {
    throw new Error(`${bundle.name}: invalid or empty base64 .d2s save payload`)
  }
  const bytes = playRecordingBase64ToBytes(trimmed)
  if (bytes.byteLength < D2S_MIN_CLASS_HEADER_BYTES) {
    throw new Error(
      `${bundle.name}: .d2s save too short (${String(bytes.byteLength)} bytes; need at least ${String(D2S_MIN_CLASS_HEADER_BYTES)} to read class byte at +0x28)`,
    )
  }
  const magic = (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0
  if (magic !== D2S_HEADER_MAGIC) {
    throw new Error(
      `${bundle.name}: invalid .d2s header magic 0x${magic.toString(16).padStart(8, '0')} (expected 0xaa55aa55)`,
    )
  }
  const classId = bytes[D2S_CLASS_ID_OFFSET]! & 0xff
  if (classId > 6) {
    throw new Error(
      `${bundle.name}: invalid .d2s class byte ${String(classId)} at offset +0x28 (expected 0..6)`,
    )
  }
  return classId as D2sCharClassId
}

/** Check whether a parsed recording bundle matches active `--difficulty` and `--class` filters. */
export function matchesRerecordBundleFilters(
  bundle: PlayRecordingBundle113c,
  filters: {
    readonly difficultyFilter: ReadonlySet<RecordingDifficulty> | null
    readonly classFilter: ReadonlySet<D2sCharClassId> | null
  },
): boolean {
  if (filters.difficultyFilter !== null) {
    const diff = (bundle.scenario.difficulty ?? 0) as RecordingDifficulty
    if (!filters.difficultyFilter.has(diff)) return false
  }
  if (filters.classFilter !== null) {
    const classId = extractRecordingD2sClassId(bundle)
    if (!filters.classFilter.has(classId)) return false
  }
  return true
}

export function parseRerecordPlayRecordingsCli(
  argv: readonly string[],
): RerecordPlayRecordingsOptions {
  let dir: string | undefined
  let bot = false
  const groups: BotRecordingGroupId[] = []
  const difficulties: RecordingDifficulty[] = []
  const classes: D2sCharClassId[] = []
  let check = false
  let allowRegression = false
  let tilesDir: string | undefined
  let help = false
  const names: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) throw new Error(`${flag} requires a value`)
      return v
    }
    const nonEmptyPath = (flag: string): string => {
      const v = value(flag)
      if (v.trim().length === 0) throw new Error(`${flag} requires a non-empty value`)
      return v
    }
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--dir') dir = nonEmptyPath(arg)
    else if (arg === '--bot') bot = true
    else if (arg === '--group') {
      for (const token of splitStrictCsvTokens(value(arg), arg)) {
        const gid = validateBotGroupToken(token)
        if (!groups.includes(gid)) groups.push(gid)
      }
    } else if (arg === '--difficulty') {
      for (const token of splitStrictCsvTokens(value(arg), arg)) {
        const diff = parseDifficultyToken(token)
        if (!difficulties.includes(diff)) difficulties.push(diff)
      }
    } else if (arg === '--class') {
      for (const token of splitStrictCsvTokens(value(arg), arg)) {
        const cls = parseClassToken(token)
        if (!classes.includes(cls)) classes.push(cls)
      }
    } else if (arg === '--check') check = true
    else if (arg === '--allow-regression') allowRegression = true
    else if (arg === '--tiles') tilesDir = nonEmptyPath(arg)
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else names.push(arg)
  }
  if (help) {
    return {
      ...(dir !== undefined ? { dir } : {}),
      ...(bot ? { bot } : {}),
      ...(groups.length > 0 ? { groups } : {}),
      ...(difficulties.length > 0 ? { difficulties } : {}),
      ...(classes.length > 0 ? { classes } : {}),
      check,
      allowRegression,
      ...(tilesDir !== undefined ? { tilesDir } : {}),
      names,
      help: true,
    }
  }
  if (bot && dir !== undefined) {
    throw new Error('Cannot specify both --bot and --dir')
  }
  if (groups.length > 0 && !bot && dir === undefined) {
    throw new Error('--group requires --bot (or --dir pointing to a manifest with group metadata)')
  }
  return {
    ...(dir !== undefined ? { dir } : {}),
    ...(bot ? { bot } : {}),
    ...(groups.length > 0 ? { groups } : {}),
    ...(difficulties.length > 0 ? { difficulties } : {}),
    ...(classes.length > 0 ? { classes } : {}),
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
  if (options.dir !== undefined && options.dir.trim().length === 0) {
    throw new Error('--dir requires a non-empty value')
  }
  if (options.tilesDir !== undefined && options.tilesDir.trim().length === 0) {
    throw new Error('--tiles requires a non-empty value')
  }
  const { groups, difficulties, classes } = normalizeValidatedFilters(options)
  if (groups.length > 0 && options.bot !== true && options.dir === undefined) {
    throw new Error('--group requires --bot (or --dir pointing to a manifest with group metadata)')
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
  const groupFilter = groups.length > 0 ? new Set<BotRecordingGroupId>(groups) : null
  const difficultyFilter = difficulties.length > 0 ? new Set<RecordingDifficulty>(difficulties) : null
  const classFilter = classes.length > 0 ? new Set<D2sCharClassId>(classes) : null
  const needsBundleFilter = difficultyFilter !== null || classFilter !== null
  const hasMetadataFilter = groupFilter !== null || needsBundleFilter

  const isBotTarget =
    options.bot === true ||
    isBotManifestDir(fixtureDir) ||
    manifest.recordings.some((entry) => isBotManifestEntry(entry))
  if (groupFilter !== null && !isBotTarget && manifest.recordings.length > 0) {
    throw new Error(
      `--group cannot filter manual manifest ${fixtureDir}/manifest.json (no bot group metadata); pass --bot or a bot manifest directory`,
    )
  }

  const selectedNames = new Set<string>()
  const preloadedBundles = new Map<string, PlayRecordingBundle113c>()
  for (const entry of manifest.recordings) {
    if (nameFilter !== null && !nameFilter.has(entry.name)) continue
    if (
      groupFilter !== null &&
      (entry.group === undefined || !groupFilter.has(entry.group as BotRecordingGroupId))
    ) {
      continue
    }
    if (needsBundleFilter) {
      const bundlePath = join(fixtureDir, `${entry.name}.d2play.json`)
      if (entry.outcome === 'blocked' && !existsSync(bundlePath)) {
        continue
      }
      const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
      if (!matchesRerecordBundleFilters(bundle, { difficultyFilter, classFilter })) {
        continue
      }
      preloadedBundles.set(entry.name, bundle)
    }
    selectedNames.add(entry.name)
  }

  if (hasMetadataFilter && selectedNames.size === 0) {
    const active: string[] = []
    if (groups.length > 0) active.push(`group=${groups.join(',')}`)
    if (difficulties.length > 0) active.push(`difficulty=${difficulties.join(',')}`)
    if (classes.length > 0) active.push(`class=${classes.join(',')}`)
    if (names.length > 0) active.push(`names=${names.join(',')}`)
    console.log(`${LOG} 0 recordings matched filters (${active.join(' ')}) in ${fixtureDir}`)
    return {
      fixtureDir,
      manifest,
      entries: [],
      failed: false,
    }
  }

  const willReplayAny = manifest.recordings.some(
    (entry) => selectedNames.has(entry.name) && entry.outcome !== 'blocked',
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
    if (!selectedNames.has(entry.name)) {
      nextRecordings.push(entry)
      continue
    }
    if (entry.outcome === 'blocked') {
      preloadedBundles.delete(entry.name)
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
    const preloaded = preloadedBundles.get(entry.name)
    if (preloaded !== undefined) preloadedBundles.delete(entry.name)
    const bundle =
      preloaded ?? parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
    const oracleText = gunzipSync(
      readFileSync(join(fixtureDir, `${entry.name}.dll-trace.ndjson.gz`)),
    ).toString('utf8')
    const probe = createUnitStateProbe(oracleText)
    const multiClient = isMultiClientBundle(bundle)
    const replayOpts = {
      resolveAreaBootstrap: resolveAreaBootstrap!,
      onBeforeReplay: probe.onBeforeReplay,
      onFrame: probe.onFrame,
      onAfterReplay: probe.onAfterReplay,
    }
    const res = multiClient
      ? replayMultiClientPlayRecording113c(bundle, replayOpts)
      : replayPlayRecording113c(bundle, replayOpts)
    const stateDiv = probe.finish()
    if (
      res.firstMismatch !== null &&
      res.firstMismatch.kind !== 's2c-record' &&
      res.firstMismatch.kind !== 's2c-count'
    ) {
      throw new Error(`${entry.name}: inputs did not replay: ${JSON.stringify(res.firstMismatch)}`)
    }
    const cmp = multiClient
      ? compareMultiClientOracleWithRecording(oracleText, res.replayed, bundle.scenario, {
          expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
        })
      : compareOracleWithRecording(oracleText, res.replayed.d2cap, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
    const strictViolations = strictLockstepViolations(cmp)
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

    // Frame-2 join burst, join sync group, logon pong, Queue-0 input log and capture mode.
    const f2Failed = firstFrame === null && strictViolations.length > 0
    if (f2Failed) {
      console.log(`${LOG}   strict lockstep violations: ${strictViolations.join('; ')}`)
    }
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
      writeFileAtomic(
        bundlePath,
        JSON.stringify({
          ...bundle,
          d2cap: res.replayed.d2cap,
          ...(res.replayed.d2capByClient !== undefined
            ? { d2capByClient: res.replayed.d2capByClient }
            : {}),
        }),
      )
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
  let cliOpts: RerecordPlayRecordingsOptions
  try {
    cliOpts = parseRerecordPlayRecordingsCli(process.argv.slice(2))
  } catch (err: unknown) {
    console.error(`${LOG} ${err instanceof Error ? err.message : String(err)}`)
    console.error(RERECORD_PLAY_RECORDINGS_USAGE)
    process.exit(1)
  }
  if (cliOpts.help === true) {
    console.log(RERECORD_PLAY_RECORDINGS_USAGE)
    process.exit(0)
  }
  rerecordPlayRecordings(cliOpts).then(
    (res) => {
      if (res.failed) process.exit(1)
    },
    (err: unknown) => {
      console.error(err)
      process.exit(1)
    },
  )
}
