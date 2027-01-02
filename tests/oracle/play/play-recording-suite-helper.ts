/**
 * Shared harness helper for `#2037` / `#2053` / `#2067` play-recording replay suites.
 *
 * Centralizes:
 * - Per-worker cached `AreaBootstrapResolver` (`getSharedBootstrapResolver`), eliminating
 *   redundant `loadMapServiceFromDir` reloads across dozens of play recordings per shard.
 * - Authoritative per-Act shard group mapping (`BOT_SHARD_GROUPS`), derived strictly from
 *   `ACT_GROUP_IDS_BY_SCOPE` (`tools/oracle/act-catalog-schema.ts`).
 * - Single-entry real-DLL lockstep + unit-state verification (`assertPlayRecordingEntry`).
 * - Parameterized suite registration (`registerPlayRecordingSuite`) with clean
 *   empty-shard handling for Acts 2–5 / Cow shards prior to recording landings.
 *
 * This module is not a test file, so it never imports the test runner
 * (`tools/oracle/callgraph/audit-va-trace-ast.mjs` forbids that outside `*.test.ts`).
 * Verification failures are raised as plain `PlayRecordingVerificationError`s, and the
 * calling test file hands its own `describe` / `it` to `registerPlayRecordingSuite`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { parsePlayRecordingBundle113c, replayPlayRecording113c } from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  ACT_GROUP_IDS_BY_SCOPE,
  ALL_BOT_RECORDING_GROUP_IDS,
  groupToActShard,
  type BotRecordingGroupId,
  type BotShardId,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  PLAY_RECORDING_FIRST_LOCKSTEP_FRAME,
  PLAY_RECORDING_JOIN_KERNEL_FRAME,
  compareOracleWithRecording,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import { readGzipBufferSync } from '../../../tools/oracle/lib/ndjson-gzip-lines.ts'
import {
  compareMultiClientOracleWithRecording,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from '../../../tools/oracle/multi-client-replay.ts'
import {
  auditPlayRecordingDirectory,
  hasDivergenceRegressed,
  readPlayRecordingManifest,
  type PlayRecordingDirectoryMode,
  type PlayRecordingManifestEntry,
} from '../../../tools/oracle/play-recording-manifest.ts'
import { createUnitStateProbe } from '../../../tools/oracle/rerecord-play-recordings.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

export type AreaBootstrapResolver = ReturnType<typeof createAreaBootstrapResolver>

export interface EntryVerificationOutcome {
  readonly actualPktDiv: number | null
  readonly actualStateDiv: number | null
  readonly matchingFrames: number
  readonly framesCompared: number
}

/**
 * Exact disjoint per-Act & K9/MP/T3 shard partition covering all 23 K7/K8 catalog groups plus all
 * K9/MP/T3 recording groups (`K9-SKILLS`, `K9-EXP`, `K9-CORE`, `K9-QUESTS`, `K9-DIFF`, `K9-RULES`,
 * `K9-A5NMH`, `K9-UBERS`, `K9-MP`, `K9-LONG`, `K9-T3`, `MP-CORE`, `MP-WORLD`).
 * Every entry in `tests/fixtures/oracle/play/bot-recordings/manifest.json` must belong
 * to exactly one shard below (verified by `play-recordings-113c.test.ts`).
 */
export const BOT_SHARD_GROUPS: Readonly<Record<BotShardId, readonly BotRecordingGroupId[]>> = {
  act1: ACT_GROUP_IDS_BY_SCOPE[1],
  act2: ACT_GROUP_IDS_BY_SCOPE[2],
  act3: ACT_GROUP_IDS_BY_SCOPE[3],
  act4: ACT_GROUP_IDS_BY_SCOPE[4],
  act5: ACT_GROUP_IDS_BY_SCOPE[5],
  cow: ACT_GROUP_IDS_BY_SCOPE.cow,
  'k9-skills': ['K9-SKILLS'],
  'k9-exp': ['K9-EXP'],
  'k9-core': ['K9-CORE'],
  'k9-quests': ['K9-QUESTS'],
  'k9-diff': ['K9-DIFF'],
  'k9-rules': ['K9-RULES'],
  'k9-a5nmh': ['K9-A5NMH'],
  'k9-ubers': ['K9-UBERS'],
  'k9-mp': ['K9-MP'],
  'k9-long': ['K9-LONG'],
  'k9-t3': ['K9-T3'],
  'mp-core': ['MP-CORE'],
  'mp-world': ['MP-WORLD'],
}

/** Raised by every verification in this helper; the message names the violated invariant. */
export class PlayRecordingVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PlayRecordingVerificationError'
  }
}

function describeValue(value: unknown): string {
  return value === undefined ? 'undefined' : JSON.stringify(value)
}

function requireThat(condition: boolean, message: string): void {
  if (!condition) throw new PlayRecordingVerificationError(message)
}

function requireSame(actual: unknown, expected: unknown, label: string): void {
  requireThat(
    Object.is(actual, expected),
    `${label}: expected ${describeValue(expected)}, got ${describeValue(actual)}`,
  )
}

function requireSameList(
  actual: readonly unknown[],
  expected: readonly unknown[],
  label: string,
): void {
  requireThat(
    actual.length === expected.length && actual.every((v, i) => Object.is(v, expected[i])),
    `${label}: expected ${describeValue(expected)}, got ${describeValue(actual)}`,
  )
}

/** Manifest-level exception/issue shape checks shared by blocked and replayed bot entries. */
function requireWellFormedBotIssueFields(entry: PlayRecordingManifestEntry): void {
  if (entry.issue !== undefined) {
    requireThat(
      Number.isInteger(entry.issue) && entry.issue > 0,
      `${entry.name}: issue must be a positive integer`,
    )
  }
  if (entry.exceptionReason !== undefined) {
    requireThat(
      entry.exceptionReason.trim().length > 0,
      `${entry.name}: exceptionReason must be non-empty`,
    )
    requireThat(
      typeof entry.issue === 'number' && Number.isInteger(entry.issue) && entry.issue > 0,
      `${entry.name}: exceptionReason requires a positive integer issue`,
    )
  }
}

let sharedBootstrapResolverPromise: Promise<AreaBootstrapResolver> | null = null

/**
 * Load and cache the packed DRLG `AreaBootstrapResolver` once per worker process.
 */
export function getSharedBootstrapResolver(): Promise<AreaBootstrapResolver> {
  if (sharedBootstrapResolverPromise === null) {
    sharedBootstrapResolverPromise = (async () => {
      const mapService = await loadMapServiceFromDir(TILES_PACK_DIR)
      requireThat(
        mapService.getDrlgBundleData() !== null,
        'packed DRLG bundle data is missing from public/act-packs/tiles',
      )
      return createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    })()
  }
  return sharedBootstrapResolverPromise
}

/**
 * Verify a single manual or bot play-recording entry against both today's TS kernel replay
 * and its committed real 1.13c DLL trace (`*.dll-trace.ndjson.gz`).
 * Throws `PlayRecordingVerificationError` on the first violated invariant.
 */
export async function assertPlayRecordingEntry(
  dir: string,
  mode: PlayRecordingDirectoryMode,
  entry: PlayRecordingManifestEntry,
  preloadedResolver?: AreaBootstrapResolver,
): Promise<EntryVerificationOutcome | null> {
  const n = entry.name
  if (mode === 'bot' && entry.outcome === 'blocked') {
    requireThat(
      typeof entry.blockedError === 'string' && entry.blockedError.trim().length > 0,
      `${n}: blocked entry requires a non-empty blockedError`,
    )
    requireThat(
      typeof entry.cellId === 'string' && entry.cellId.trim().length > 0,
      `${n}: blocked entry requires a non-empty cellId`,
    )
    requireThat(
      !existsSync(resolve(dir, `${n}.d2play.json`)),
      `${n}: blocked entry must not have a .d2play.json bundle on disk`,
    )
    requireThat(
      !existsSync(resolve(dir, `${n}.dll-trace.ndjson.gz`)),
      `${n}: blocked entry must not have a .dll-trace.ndjson.gz trace on disk`,
    )
    requireWellFormedBotIssueFields(entry)
    return null
  }

  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(dir, `${n}.d2play.json`), 'utf8')),
  )
  const sc = bundle.scenario
  requireSame(sc.frames, entry.frames, `${n}: scenario frames vs manifest frames`)
  requireSame(sc.inputs.length, entry.inputs, `${n}: scenario inputs vs manifest inputs`)
  requireSame(
    sc.handshakeInputs[0]?.frame,
    PLAY_RECORDING_JOIN_KERNEL_FRAME,
    `${n}: first handshake input frame`,
  )

  // Real DLL comparison of the recorded stream.
  const multiClient = isMultiClientBundle(bundle)
  const oracleBuf = readGzipBufferSync(resolve(dir, `${n}.dll-trace.ndjson.gz`))
  const cmp = multiClient
    ? compareMultiClientOracleWithRecording(oracleBuf, bundle, sc, {
        expectedQueue0: oracleQueue0InputsForMultiClient(sc),
      })
    : compareOracleWithRecording(oracleBuf, bundle.d2cap, sc.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(sc),
      })
  requireSame(
    cmp.s2cOutOfFrame,
    true,
    `${n}: real-DLL trace must advertise "s2cOutOfFrame": true`,
  )
  requireSame(
    cmp.droppedInvisibleRecordingPackets,
    0,
    `${n}: F3+ lockstep must drop 0 out-of-frame recording packets`,
  )
  requireSame(cmp.framesCompared, entry.dllFramesCompared, `${n}: dllFramesCompared`)
  const actualPktDiv = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame

  // Stage 1: today's kernel reproduces the recording byte-for-byte + frame-by-frame unit state.
  const resolveAreaBootstrap = preloadedResolver ?? (await getSharedBootstrapResolver())
  const probe = createUnitStateProbe(oracleBuf)
  const replayOpts = {
    resolveAreaBootstrap,
    onBeforeReplay: probe.onBeforeReplay,
    onFrame: probe.onFrame,
    onAfterReplay: probe.onAfterReplay,
  }
  const replay = multiClient
    ? replayMultiClientPlayRecording113c(bundle, replayOpts)
    : replayPlayRecording113c(bundle, replayOpts)
  requireThat(
    replay.firstMismatch === null,
    `${n}: TS kernel replay mismatch: ${describeValue(replay.firstMismatch)}`,
  )
  const stateDiv = probe.finish()
  const actualStateDiv = stateDiv === null ? null : stateDiv.frame
  requireSame(
    replay.framesStepped,
    sc.frames - PLAY_RECORDING_JOIN_KERNEL_FRAME,
    `${n}: replay framesStepped`,
  )
  requireSame(replay.inputsFed, sc.inputs.length, `${n}: replay inputsFed`)
  requireSame(replay.s2cPacketsActual, replay.s2cPacketsExpected, `${n}: replay S2C packet count`)

  if (mode === 'manual') {
    requireSame(cmp.matchingFrames, entry.dllMatchingFrames, `${n}: dllMatchingFrames`)
    requireSame(actualPktDiv, entry.dllFirstDivergence, `${n}: dllFirstDivergence`)
    requireThat(
      !hasDivergenceRegressed(entry.dllFirstDivergence, actualPktDiv),
      `${n}: first packet divergence regressed`,
    )
    if (entry.dllFirstDivergence === null) {
      requireSame(cmp.matchingFrames, cmp.framesCompared, `${n}: matching vs compared frames`)
      requireSame(
        cmp.joinOraclePacketsMissingFromRecording,
        0,
        `${n}: F2 join-burst missing packets (${describeValue(cmp.joinOracleMissingPackets.slice(0, 8))})`,
      )
      requireSame(
        cmp.joinOracleOrderMatches,
        true,
        `${n}: F2 join-burst observable order (${describeValue(cmp.joinFirstOrderMismatch)})`,
      )
      requireSameList(
        strictLockstepViolations(cmp),
        [],
        `${n}: strict lockstep violations (join sync group, logon pong, Queue-0 input log)`,
      )
    }
    requireSame(actualStateDiv, entry.dllFirstStateDivergence, `${n}: dllFirstStateDivergence`)
    requireThat(
      !hasDivergenceRegressed(entry.dllFirstStateDivergence, actualStateDiv),
      `${n}: first unit-state divergence regressed`,
    )
    if (entry.dllFirstDivergence === null) {
      requireThat(
        stateDiv === null,
        `${n}: unit-state divergence on a full-lockstep recording: ${describeValue(stateDiv)}`,
      )
    }
  } else {
    requireWellFormedBotIssueFields(entry)
    const isZeroDivergence =
      entry.outcome === 'zero-divergence' ||
      (entry.outcome === undefined &&
        entry.dllFirstDivergence === null &&
        entry.dllFirstStateDivergence === null)
    if (isZeroDivergence) {
      requireSame(actualPktDiv, null, `${n}: first packet divergence of a zero-divergence entry`)
      requireSame(
        actualStateDiv,
        null,
        `${n}: first unit-state divergence of a zero-divergence entry`,
      )
      requireSame(cmp.matchingFrames, cmp.framesCompared, `${n}: matching vs compared frames`)
      requireSame(
        cmp.joinOraclePacketsMissingFromRecording,
        0,
        `${n}: F2 join-burst missing packets (${describeValue(cmp.joinOracleMissingPackets.slice(0, 8))})`,
      )
      requireSame(
        cmp.joinOracleOrderMatches,
        true,
        `${n}: F2 join-burst observable order (${describeValue(cmp.joinFirstOrderMismatch)})`,
      )
      requireSameList(
        strictLockstepViolations(cmp),
        [],
        `${n}: strict lockstep violations (join sync group, logon pong, Queue-0 input log)`,
      )
    } else {
      // Null-safe non-regression gate on BOTH S2C packets and unit state.
      requireThat(
        !hasDivergenceRegressed(entry.dllFirstDivergence, actualPktDiv),
        `${n}: first packet divergence regressed (manifest ${describeValue(entry.dllFirstDivergence)}, actual ${describeValue(actualPktDiv)})`,
      )
      requireThat(
        !hasDivergenceRegressed(entry.dllFirstStateDivergence, actualStateDiv),
        `${n}: first unit-state divergence regressed (manifest ${describeValue(entry.dllFirstStateDivergence)}, actual ${describeValue(actualStateDiv)})`,
      )
      if (actualPktDiv === null) {
        requireSame(cmp.matchingFrames, cmp.framesCompared, `${n}: matching vs compared frames`)
      }
    }
  }

  return {
    actualPktDiv,
    actualStateDiv,
    matchingFrames: cmp.matchingFrames,
    framesCompared: cmp.framesCompared,
  }
}

/**
 * Verify that `BOT_SHARD_GROUPS` is an exact disjoint partition of `ALL_BOT_RECORDING_GROUP_IDS`
 * and that every recording in a bot manifest maps to exactly one shard (preventing any
 * committed bot recording from silently falling through un-tested).
 */
export function assertBotShardExhaustivenessAndDisjointness(
  recordings: readonly PlayRecordingManifestEntry[],
): void {
  const shardEntries = Object.entries(BOT_SHARD_GROUPS) as Array<
    [BotShardId, readonly BotRecordingGroupId[]]
  >
  const seenGroupToShard = new Map<string, BotShardId>()
  for (const [shardId, groups] of shardEntries) {
    for (const group of groups) {
      requireThat(!seenGroupToShard.has(group), `Duplicate group "${group}" across BOT_SHARD_GROUPS`)
      requireSame(groupToActShard(group), shardId, `groupToActShard("${group}")`)
      seenGroupToShard.set(group, shardId)
    }
  }
  requireSameList(
    [...seenGroupToShard.keys()].sort(),
    [...ALL_BOT_RECORDING_GROUP_IDS].sort(),
    'BOT_SHARD_GROUPS groups vs ALL_BOT_RECORDING_GROUP_IDS',
  )

  for (const entry of recordings) {
    requireThat(
      typeof entry.group === 'string' && entry.group.length > 0,
      `Bot recording "${entry.name}" must specify a catalog group so a sharded Vitest file executes it`,
    )
    const matchingShards = shardEntries
      .filter(([, groups]) => groups.includes(entry.group as BotRecordingGroupId))
      .map(([shardId]) => shardId)
    requireThat(
      matchingShards.length === 1,
      `Bot recording "${entry.name}" (group="${String(entry.group)}") must belong to exactly one shard`,
    )
    requireSame(
      groupToActShard(entry.group!),
      matchingShards[0],
      `groupToActShard for "${entry.name}"`,
    )
  }
}

/**
 * The two test-runner entry points a suite needs. The calling `*.test.ts` passes its own
 * `describe` / `it`, so this module stays free of any test-runner import.
 */
export interface PlayRecordingSuiteRunner {
  describe(title: string, body: () => void): void
  it(name: string, body: () => void | Promise<void>, timeoutMs?: number): void
}

export interface RegisterPlayRecordingSuiteOptions {
  readonly title: string
  readonly dir: string
  readonly mode: PlayRecordingDirectoryMode
  /** Optional catalog group filter for sharded bot suites (e.g. `BOT_SHARD_GROUPS.act1`). */
  readonly groupFilter?: readonly string[] | undefined
  /**
   * Whether to run `auditPlayRecordingDirectory(dir, mode)` inside this suite.
   * Defaults to `true` when `groupFilter` is omitted, `false` for sharded bot files
   * (where `play-recordings-113c.test.ts` runs the full directory & shard audit once).
   */
  readonly runDirectoryAudit?: boolean | undefined
}

/** Directory + manifest integrity audit of one play-recording directory. */
export function assertPlayRecordingDirectoryAudit(
  dir: string,
  mode: PlayRecordingDirectoryMode,
): void {
  const manifest = readPlayRecordingManifest(dir)
  const audit = auditPlayRecordingDirectory(dir, mode)
  requireSameList(audit.errors, [], `${mode} play-recording directory audit errors`)
  if (mode !== 'manual') return
  const names = manifest.recordings.map((r) => r.name).sort()
  requireSameList(names, [...audit.bundleNames], 'manifest names vs .d2play.json bundles on disk')
  requireSameList(names, [...audit.traceNames], 'manifest names vs .dll-trace.ndjson.gz on disk')
  requireSame(
    new Set(manifest.recordings.map((r) => r.issue)).size,
    names.length,
    'manual recordings must each have a unique tracking issue',
  )
  for (const r of manifest.recordings) {
    requireSame(
      r.dllFramesCompared,
      r.frames - PLAY_RECORDING_FIRST_LOCKSTEP_FRAME + 1,
      `${r.name}: dllFramesCompared`,
    )
    requireThat(r.dllMatchingFrames > 0, `${r.name}: dllMatchingFrames must be positive`)
    requireThat(
      r.dllMatchingFrames <= r.dllFramesCompared,
      `${r.name}: dllMatchingFrames must not exceed dllFramesCompared`,
    )
  }
}

export function registerPlayRecordingSuite(
  runner: PlayRecordingSuiteRunner,
  options: RegisterPlayRecordingSuiteOptions,
): void {
  const { title, dir, mode, groupFilter } = options
  const runDirectoryAudit = options.runDirectoryAudit ?? groupFilter === undefined
  const manifest = readPlayRecordingManifest(dir)
  const groupSet = groupFilter !== undefined ? new Set<string>(groupFilter) : null
  const entries =
    groupSet === null
      ? manifest.recordings
      : manifest.recordings.filter((entry) => entry.group !== undefined && groupSet.has(entry.group))

  runner.describe(title, () => {
    if (runDirectoryAudit) {
      runner.it(
        mode === 'manual'
          ? 'manifest lists exactly the fixtures on disk, one tracking issue each'
          : 'bot manifest lists non-blocked fixtures on disk and satisfies K7/K8 schema invariants',
        () => {
          assertPlayRecordingDirectoryAudit(dir, mode)
        },
      )
    }

    if (entries.length === 0 && groupFilter !== undefined) {
      runner.it(`has no committed recordings for groups [${groupFilter.join(', ')}] yet`, () => {
        requireSame(entries.length, 0, 'entries in an empty shard')
      })
      return
    }

    for (const entry of entries) {
      const issueLabel = entry.issue !== undefined ? ` (#${entry.issue})` : ''
      const statusLabel =
        mode === 'bot' && entry.outcome === 'blocked'
          ? `blocked (${entry.cellId ?? entry.name})`
          : entry.dllFirstDivergence === null && entry.dllFirstStateDivergence === null
            ? 'full lockstep'
            : `first divergence pkt=${entry.dllFirstDivergence === null ? 'none' : `F${entry.dllFirstDivergence}`} state=${entry.dllFirstStateDivergence === null ? 'none' : `F${entry.dllFirstStateDivergence}`}`
      runner.it(
        `${entry.name}${issueLabel}: ${mode === 'bot' && entry.outcome === 'blocked' ? statusLabel : `kernel replay is byte-identical; real DLL ${statusLabel}`}`,
        async () => {
          await assertPlayRecordingEntry(dir, mode, entry)
        },
        entry.frames >= 30_000 ? 300_000 : 120_000,
      )
    }
  })
}
