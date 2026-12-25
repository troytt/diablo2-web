#!/usr/bin/env npx tsx
/**
 * `#2037`: import a `play.html` Single-Player play recording bundle (`*.d2play.json`).
 *
 * 1. Splits the bundle into `<name>.d2s`, `<name>.json` (Oracle scenario) and `<name>.d2cap`.
 * 2. `--verify-ts`: replays the recording on a fresh TS kernel (`LocalKernelD2gsAdapter113c` with
 *    the packed DRLG bundle) and requires a zero-divergence S2C stream.
 * 3. `--oracle`: runs the scenario on the real 1.13c DLLs under Wine
 *    (`tools/oracle/run-headless-oracle.sh`), stores `<name>.dll-trace.ndjson.gz` (deliberately not
 *    `*.oracle.ndjson.gz`, which is reserved for the K0-K6 golden scenario inventory) and requires the
 *    recorded S2C stream to be in exact per-frame lockstep with the DLL from frame 3 on.
 *
 * Usage:
 *   npx tsx tools/oracle/import-play-recording.ts <bundle.d2play.json>
 *     [--out-dir <dir>] [--name <name>] [--tiles <public/act-packs/tiles>] [--verify-ts] [--oracle]
 *     [--manifest-dir <dir> | --bot] [--issue <int>] [--cell-id <id>] [--group <G1..G6>]
 *     [--frozen-at <str>] [--allow-diverged]
 */

import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { constants as zlibConstants, gunzipSync } from 'node:zlib'

import { parseD2CapJsonl } from '../../src/netproto/index.ts'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { UNITS_GetX113c, UNITS_GetY113c } from '../../src/server/common/unit.ts'
import {
  registerFrameDmgObserver113c,
  registerFrameDotObserver113c,
} from '../../src/server/game/frame-observers-113c.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  sanitizePlayRecordingName113c,
  type LocalKernelD2gsAdapter113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  diffFullFrameSnapshot113c,
  sampleFrameFromMemory113c,
  type FullSnapshotDivergenceKind113c,
} from './lib/kernel-frame-sampler.ts'
import {
  iterNdjsonLines,
  readGzipBufferSync,
  type NdjsonLineSource,
} from './lib/ndjson-gzip-lines.ts'
import {
  expandOracle0x3eZeroTailPackets113c,
  normalizeS2cPacket113c,
} from './lib/s2c-normalizer.ts'
import type {
  TraceDmgEvent,
  TraceDotEvent,
  TraceFrame,
  TraceHeader,
} from './lib/trace-diff.ts'
import {
  PLAY_RECORDING_MANIFEST_FILENAME,
  MANUAL_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  isBotManifestDir,
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'
import {
  buildMultiClientOracleScenarioJson,
  compareMultiClientOracleWithRecording,
  deterministicGzipSync,
  isMultiClientBundle,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from './multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const LOG = '[import-play-recording]'

export interface ImportPlayRecordingOptions {
  readonly bundlePath: string
  readonly outDir?: string | undefined
  readonly name?: string | undefined
  readonly tilesDir?: string | undefined
  readonly verifyTs?: boolean | undefined
  readonly oracle?: boolean | undefined
  /** Optional target manifest directory (or `'manual'` / `'bot'`) for copying fixtures and upserting `manifest.json`. */
  readonly manifestDir?: string | undefined
  /** Shorthand for `manifestDir: 'bot'` (`tests/fixtures/oracle/play/bot-recordings`). */
  readonly bot?: boolean | undefined
  /** Optional positive integer Gitea issue number for the upserted manifest entry. */
  readonly issue?: number | undefined
  /** Optional K7 catalog cell ID for bot manifest entries. */
  readonly cellId?: string | undefined
  /** Optional K7 group (`G1`..`G6`) for bot manifest entries. */
  readonly group?: string | undefined
  /** Optional ISO timestamp or git SHA when inputs were frozen. */
  readonly frozenAt?: string | undefined
  /** When true, allow importing/upserting a recording with S2C packet or unit-state divergence instead of throwing. */
  readonly allowDiverged?: boolean | undefined
}

export interface ImportedPlayRecording {
  readonly name: string
  readonly outDir: string
  readonly d2sPath: string
  readonly scenarioPath: string
  readonly d2capPath: string
  readonly oracleTracePath: string | null
  readonly frames: number
  readonly inputs: number
  readonly manifestPath?: string | null
  readonly manifestEntry?: PlayRecordingManifestEntry | null
}

/** One Queue-0 (`D2Net.#10035`) C2S input of an oracle scenario (`oracleQueue0` / trace key `q0`). */
export interface OracleQueue0Input {
  /** DLL frame whose `D2Game.#10040` (`RecvPackets`) dispatches the packet. */
  readonly frame: number
  /** Raw C2S packet bytes, lowercase hex. */
  readonly c2s: string
}

/**
 * Queue-0 inputs of a recording as the real DLL host must receive them (`oracleQueue0`).
 *
 * - `scenario.inputs` entries with `queue === 0` (in-game system packets, e.g. `C2S 0x6D` Ping)
 *   are dispatched by `D2Game.#10040` -> `0x6FCEAF30` at the start of the next server tick, so an
 *   input recorded at kernel frame `n` is DLL frame `n + PLAY_RECORDING_INPUT_FRAME_OFFSET`, the
 *   same mapping as gameplay inputs. Feeding them through the gameplay queue would be wrong: the
 *   Queue-1 dispatcher (`0x6FCEC550`) does not handle them and the DLL would never answer.
 * - An input stamped with the recording's last kernel frame has no following tick on either side
 *   (the TS kernel never dispatched it either) and is therefore not part of the scenario.
 * - `scenario.handshakeInputs` (logon `0x68` / `0x6B` and the session's logon ping) are modelled by
 *   the host's own Steps 9-11 and never appear here.
 */
export function oracleQueue0InputsFromScenario(
  sc: PlayRecordingBundle113c['scenario'],
): OracleQueue0Input[] {
  const out: OracleQueue0Input[] = []
  for (const i of sc.inputs) {
    if (i.queue !== 0) continue
    if (i.paused === true) {
      throw new Error(
        `Queue-0 input ${i.c2s} at F${i.frame} was recorded while paused; the real DLL host cannot replay a frame-less Queue-0 dispatch`,
      )
    }
    const frame = i.frame + PLAY_RECORDING_INPUT_FRAME_OFFSET
    if (frame > sc.frames) continue
    out.push({ frame, c2s: i.c2s.toLowerCase() })
  }
  return out
}

/**
 * Oracle scenario JSON consumed by `tools/oracle/run-headless-oracle.sh`.
 *
 * Every play-recording scenario explicitly turns on out-of-frame S2C capture
 * (`oracleS2cOutOfFrame: true`): the run then uses the capture build of the hook and host and the
 * trace header advertises `"s2cOutOfFrame": true`. Scenarios without the key (K1-K6 goldens) keep
 * the in-frame-only schema.
 */
export function buildOracleScenarioJson(
  bundle: PlayRecordingBundle113c,
  name: string,
  savePath: string,
): Record<string, unknown> {
  const sc = bundle.scenario
  const queue0 = oracleQueue0InputsFromScenario(sc)
  const oracleSpawnPortal = (sc.oracleSpawnPortal ?? []).map((sp, i) => {
    const shiftedFrame = sp.frame + PLAY_RECORDING_INPUT_FRAME_OFFSET
    if (shiftedFrame > sc.frames) {
      throw new RangeError(
        `oracleSpawnPortal[${i}] shifted frame ${shiftedFrame} (kernel ${sp.frame} + ${PLAY_RECORDING_INPUT_FRAME_OFFSET}) exceeds scenario.frames (${sc.frames})`,
      )
    }
    return {
      frame: shiftedFrame,
      destLevel: sp.destLevel,
      dx: sp.dx ?? 0,
      dy: sp.dy ?? 0,
      portalClass: sp.portalClass ?? 0x3c,
      directCoords: sp.directCoords ?? 0,
    }
  })
  const oracleSpawnMonster = (sc.oracleSpawnMonster ?? []).map((sm, i) => {
    const shiftedFrame = sm.frame + PLAY_RECORDING_INPUT_FRAME_OFFSET
    if (shiftedFrame > sc.frames) {
      throw new RangeError(
        `oracleSpawnMonster[${i}] shifted frame ${shiftedFrame} (kernel ${sm.frame} + ${PLAY_RECORDING_INPUT_FRAME_OFFSET}) exceeds scenario.frames (${sc.frames})`,
      )
    }
    return {
      frame: shiftedFrame,
      classId: sm.classId,
      dx: sm.dx,
      dy: sm.dy,
      maxRadius: sm.maxRadius ?? 4,
      flags: sm.flags ?? 0,
    }
  })
  return {
    name,
    description: sc.description,
    source: 'play-recording',
    seed: sc.seed,
    save: savePath,
    difficulty: sc.difficulty,
    playersX: sc.playersX,
    areaId: sc.areaId,
    charClass: sc.charClass,
    charName: sc.charName,
    frames: sc.frames,
    oracleS2cOutOfFrame: true,
    // The headless host needs the frame-2 snapshot for `ReplayKernel113c`-style replays.
    oracleSnapshot: [2],
    ...(queue0.length > 0 ? { oracleQueue0: queue0 } : {}),
    ...(oracleSpawnPortal.length > 0 ? { oracleSpawnPortal } : {}),
    ...(oracleSpawnMonster.length > 0 ? { oracleSpawnMonster } : {}),
    inputs: sc.inputs
      .filter((i) => i.queue === 1)
      .map((i) => ({
        frame: i.frame + PLAY_RECORDING_INPUT_FRAME_OFFSET,
        c2s: i.c2s,
        ...(i.paused === true ? { paused: true } : {}),
      })),
  }
}

/**
 * Frame mapping between a recording and the real 1.13c DLL host (`d2host-113c.exe`).
 *
 * A full-DRLG Single Player game follows the `Game.exe` logon order and joins at kernel frame `2`,
 * the frame the DLL host logs the join in; from then on the kernel frame equals the DLL's
 * `dwGameFrame`. The bridge dispatches a C2S enqueued at frame `n` at the start of step
 * `n -> n + 1`, which is how the DLL host applies a scenario input labelled `n + 1`. Hence, for a
 * recording that joined at frame `2`:
 * - an input recorded at kernel frame `n` is fed to the DLL as scenario frame `n + 1`;
 * - a `.d2cap` S2C record stamped `t = 1000 + 40 * k` belongs to DLL frame `k`;
 * - a recording exported at kernel frame `N` needs `N` DLL frames.
 */
export const PLAY_RECORDING_JOIN_KERNEL_FRAME = 2
export const PLAY_RECORDING_INPUT_FRAME_OFFSET = 1
export const PLAY_RECORDING_JOIN_DLL_FRAME = 2

/**
 * Pre-`#2098` opcode filter for traces recorded WITHOUT out-of-frame capture (no
 * `"s2cOutOfFrame": true` in the `d2oracle/1` header). It is applied only when the caller passes
 * `legacyInFrameOnlyTrace: true`, which exists for synthetic unit tests of the lockstep rules.
 * No tool passes it: a play trace recorded without out-of-frame capture is rejected outright.
 */
const LEGACY_ORACLE_INVISIBLE_S2C_OPCODES: ReadonlySet<number> = new Set([
  0x8f, 0x95, 0x96, 0x18, 0x19, 0x1a, 0x1b, 0x1c,
])

/**
 * `0x6FCABE10` (gold `0x19` / `0x1D..0x1F` with stat `0x0E`) is only called from `0x6FCEC030`,
 * whose only callers are the out-of-frame client-sync cadence (`0x6FC4BEB2`) and the join sync
 * (`0x6FC6BEF2`).
 */
function isGoldSetAttribute(hex: string): boolean {
  const lower = hex.toLowerCase()
  const op = lower.slice(0, 2)
  return (op === '1d' || op === '1e' || op === '1f') && lower.slice(2, 4) === '0e'
}

/**
 * Re-export of the unified v1.13c S2C padding normalizer (`tools/oracle/lib/s2c-normalizer.ts`)
 * covering all 8 disassembly-proven uninitialized stack padding masks (`0x21`, `0x22`, `0x2605`,
 * `0x27`, `0x2A`, `0x50`, `0x58`, `0x82`).
 */
export { normalizeS2cPacket113c as normalizeLockstepPacket } from './lib/s2c-normalizer.ts'

/** First DLL frame of the strict lockstep window (the frame after the join burst, as in K5/K6). */
export const PLAY_RECORDING_FIRST_LOCKSTEP_FRAME = 3

/** `S2C 0x8F` Pong: `8f` + 32 zero bytes (`D2Game:0x6FC6A780`, queued at `0x6FC6A8D7`). */
const S2C_PONG_OPCODE = 0x8f

/**
 * Vitals packet that opens every `0x6FCEC030` sync group (`0x6FCEC172..0x6FCEC27C`, mutually
 * exclusive): `0x18` (`0x6FCAB8C0`), `0x95` (`0x6FCAB7F0`) or `0x96` (`0x6FCAB750`).
 */
function isJoinSyncVitalsPacket(hex: string): boolean {
  const op = hex.slice(0, 2).toLowerCase()
  return op === '95' || op === '18' || op === '96'
}

/**
 * Packets `D2Game:0x6FCEC030` can emit: the vitals packet, the gold delta (`0x6FCABE10`: `0x19` or
 * `0x1D..0x1F` with stat `0x0E`) and the experience delta (`0x6FCABDA0`: `0x1A` / `0x1B` / `0x1C`).
 */
function isJoinSyncClassPacket(hex: string): boolean {
  const op = hex.slice(0, 2).toLowerCase()
  return (
    isJoinSyncVitalsPacket(hex) ||
    op === '19' ||
    op === '1a' ||
    op === '1b' ||
    op === '1c' ||
    isGoldSetAttribute(hex)
  )
}

/**
 * Strip `D2gsSession`'s 4-packet Step-9 logon reply (`[0xAF, 0x01, 0x00, 0x02]`) ONLY when the
 * recording prefix begins with that exact 4-opcode sequence. `d2host-113c-oof.exe` executes
 * Client 1's Step-9 create/logon in `S2C_PHASE_OFF`, so those 4 packets are absent from Client 1's
 * real-DLL Frame-2 `s2cPre`; synthetic unit tests that omit Step-9 logon packets stay untouched.
 */
export function stripMatchedStep9LogonPrefix113c(packets: readonly string[]): readonly string[] {
  if (
    packets.length >= 4 &&
    packets[0]!.slice(0, 2).toLowerCase() === 'af' &&
    packets[1]!.slice(0, 2).toLowerCase() === '01' &&
    packets[2]!.slice(0, 2).toLowerCase() === '00' &&
    packets[3]!.slice(0, 2).toLowerCase() === '02'
  ) {
    return packets.slice(4)
  }
  return packets
}

/**
 * Recognizes the exact 4-packet Anya Act 5 Q3 Scroll of Resistance stat sync emitted by
 * `D2Game:0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000` (`1d27..`, `1d29..`, `1d2b..`, `1d2d..`)
 * immediately between `0x6FCEC030` (`0x6FC6BEF2`) and `0x03 LoadAct` (`0x6FC4E402`).
 */
function isAnyaScrollResistTail(packets: readonly string[], startIdx: number): boolean {
  if (startIdx < 0 || startIdx + 4 !== packets.length) return false
  const expectedPrefixes = ['1d27', '1d29', '1d2b', '1d2d']
  for (let i = 0; i < 4; i++) {
    const hex = packets[startIdx + i]!.toLowerCase()
    if (hex.length !== 6 || !hex.startsWith(expectedPrefixes[i]!)) {
      return false
    }
  }
  return true
}

function compareJoinPreSequence(
  oraclePre: readonly string[],
  recordingPre: readonly string[],
  label: string,
): string | null {
  const n = Math.min(oraclePre.length, recordingPre.length)
  for (let i = 0; i < n; i++) {
    if (oraclePre[i] !== recordingPre[i]) {
      return `${label} differs at index ${i}: expected=${oraclePre[i]} actual=${recordingPre[i]} (oracle=${oraclePre.length}, recording=${recordingPre.length})`
    }
  }
  if (oraclePre.length !== recordingPre.length) {
    return `${label} length mismatch: expected=${oraclePre.length} actual=${recordingPre.length} (next expected=${oraclePre[n] ?? '<none>'} actual=${recordingPre[n] ?? '<none>'})`
  }
  return null
}

/**
 * Extract the `0x6FC6BEF2 -> 0x6FCEC030(pPlayer, pPlayer, bForce = 1)` join sync group from a
 * pre-Frame-2 packet list: the packets from the (single) vitals packet up to, not including,
 * `0x03 LoadAct` (the next emission, `0x6FC4E402 -> 0x6FC4BF90 -> 0x6FCBD610`), excluding any
 * optional trailing 4-packet Anya Scroll of Resistance block (`0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000`).
 * Fails closed: more or fewer than one vitals packet, a missing `0x03`, or any packet in the group
 * that `0x6FCEC030` cannot emit is reported as an error instead of being skipped.
 */
function extractJoinSyncGroup(
  packets: readonly string[],
  side: string,
): { readonly group: readonly string[]; readonly error: string | null } {
  const vitals: number[] = []
  for (let i = 0; i < packets.length; i++) {
    if (isJoinSyncVitalsPacket(packets[i]!)) vitals.push(i)
  }
  if (vitals.length !== 1) {
    return {
      group: [],
      error: `${side}: expected exactly 1 join vitals packet (0x95 / 0x18 / 0x96) before Frame 2, found ${vitals.length}`,
    }
  }
  const start = vitals[0]!
  let end = -1
  for (let i = start + 1; i < packets.length; i++) {
    if (packets[i]!.slice(0, 2).toLowerCase() === '03') {
      end = i
      break
    }
  }
  if (end < 0) {
    return { group: [], error: `${side}: no 0x03 LoadAct after the join vitals packet` }
  }
  let group = packets.slice(start, end)
  if (group.length >= 5 && isAnyaScrollResistTail(group, group.length - 4)) {
    group = group.slice(0, group.length - 4)
  }
  const foreign = group.find((hex) => !isJoinSyncClassPacket(hex))
  if (foreign !== undefined) {
    return {
      group,
      error: `${side}: packet ${foreign} between the join vitals packet and 0x03 is not a 0x6FCEC030 packet`,
    }
  }
  return { group, error: null }
}

export interface OracleLockstepDivergence {
  readonly frame: number
  readonly oracle: readonly string[]
  readonly recording: readonly string[]
}

export interface OracleJoinOrderMismatch {
  readonly oracleIndex: number
  readonly expectedHex: string
  readonly actualHex: string | null
  readonly recordingCount: number
  readonly oracleCount: number
}

export interface CompareOracleWithRecordingOptions {
  /**
   * Explicit opt-in for traces recorded WITHOUT out-of-frame capture (header lacks
   * `"s2cOutOfFrame": true`): compare in-frame `s2c` only and drop the recording's out-of-frame
   * opcode classes. For synthetic unit tests of the lockstep rules only; without it such a trace
   * throws. Passing it together with a trace that does advertise the capture throws as well.
   */
  readonly legacyInFrameOnlyTrace?: boolean | undefined
  /**
   * Queue-0 inputs the scenario asked the host to inject (`oracleQueue0InputsFromScenario`). When
   * given, the trace's `q0` input log must list exactly these `(frame, bytes)` pairs.
   */
  readonly expectedQueue0?: readonly OracleQueue0Input[] | undefined
}

export interface OracleLockstepReport {
  readonly firstFrame: number
  readonly lastFrame: number
  readonly framesCompared: number
  readonly matchingFrames: number
  readonly oraclePackets: number
  readonly recordingPackets: number
  /** `true` iff the `d2oracle/1` trace header advertises `"s2cOutOfFrame": true` (`#2098`). */
  readonly s2cOutOfFrame: boolean
  /** Count of out-of-frame (`s2cPre` + `s2cPost`) real-DLL packets compared in `[firstFrame, lastFrame]`. */
  readonly outOfFrameOraclePackets: number
  /**
   * Count of F3+ recording S2C packets dropped by the legacy filter. Always `0` on a trace with
   * out-of-frame capture; non-zero only under `legacyInFrameOnlyTrace`.
   */
  readonly droppedInvisibleRecordingPackets: number
  /** First frame in `[firstFrame, lastFrame]` whose S2C packets differ, or `null` on full lockstep. */
  readonly firstDivergence: OracleLockstepDivergence | null
  /** Join burst (DLL frame `2`): observable `GAME_UpdateGameFrame` packets emitted by the DLL. */
  readonly joinOraclePackets: number
  /** Join burst (DLL frame `2`): count of normalized DLL packets missing from the recording. */
  readonly joinOraclePacketsMissingFromRecording: number
  /** Join burst (DLL frame `2`): normalized DLL packets missing from the recording (in oracle order). */
  readonly joinOracleMissingPackets: readonly string[]
  /**
   * Join burst (DLL frame `2`): `true` iff the normalized DLL Frame-2 stream (`s2c` + `s2cPost`)
   * equals the exact contiguous suffix of the Frame-2 recording once the session's logon pong
   * (see `joinHandshakePongs`) is set aside.
   */
  readonly joinOracleOrderMatches: boolean
  /** First DLL Frame-2 packet index where exact contiguous suffix equality failed, or `null` on match. */
  readonly joinFirstOrderMismatch: OracleJoinOrderMismatch | null
  /**
   * Number of `S2C 0x8F` packets in the Frame-2 recording. `D2gsSession` sends exactly one
   * `C2S 0x6D` right after `0x6B` during logon and the kernel answers it before the first tick, so
   * a sound recording has exactly one, and it is the last Frame-2 packet. The DLL host performs no
   * logon ping, so this one packet has no real-DLL counterpart; every other `0x8F` is compared.
   */
  readonly joinHandshakePongs: number
  /** `true` iff the last Frame-2 recording packet is an `S2C 0x8F`. */
  readonly joinHandshakePongIsLast: boolean
  /** Real-DLL Frame-2 `s2cPre` (Step-11 join burst) packet count. */
  readonly joinPreOraclePackets: number
  /** Recording pre-Frame-2 Step-11 packet count (after stripping a matched Step-9 `[AF, 01, 00, 02]` prefix on Client 1). */
  readonly joinPreRecordingPackets: number
  /**
   * `true` iff `!legacyInFrameOnlyTrace` and the full normalized recording Step-11 prefix equals
   * real-DLL Frame-2 `s2cPre` packet for packet (count, order, and normalized bytes).
   */
  readonly joinPreMatches: boolean
  /** Why `joinPreMatches` is `false`, or `null`. */
  readonly joinPreMismatch: string | null
  /** Real-DLL join sync group (`0x6FC6BEF2 -> 0x6FCEC030`), normalized, in emission order. */
  readonly joinSyncOraclePackets: readonly string[]
  /** TS join sync group found in the pre-Frame-2 part of the recording, normalized. */
  readonly joinSyncRecordingPackets: readonly string[]
  /**
   * `true` iff both `0x6FCEC030` join sync groups were found without error and are equal packet for
   * packet. Always `false` under `legacyInFrameOnlyTrace`.
   */
  readonly joinSyncMatches: boolean
  /** Why `joinSyncMatches` is `false`, or `null`. */
  readonly joinSyncMismatch: string | null
  /** Queue-0 inputs the host logged in the trace (`q0` row key), in trace order. */
  readonly queue0Inputs: readonly OracleQueue0Input[]
  /** `null` when no expectation was given; otherwise whether `queue0Inputs` equals it exactly. */
  readonly queue0InputsMatchScenario: boolean | null
}

/**
 * Compare the real 1.13c DLL S2C stream against the recorded browser session frame by frame.
 *
 * - The trace must have been recorded with out-of-frame capture (`"s2cOutOfFrame": true`); every
 *   F3+ frame (`>= PLAY_RECORDING_FIRST_LOCKSTEP_FRAME`) compares `[...s2cPre, ...s2c, ...s2cPost]`
 *   against the full, unfiltered recording packet list. A trace without the header flag throws
 *   unless the caller opts into `legacyInFrameOnlyTrace` (synthetic tests only).
 * - Frame `2` (join burst): `s2c` + `s2cPost` must equal the exact contiguous suffix of the Frame-2
 *   recording (`#2097`); the `0x6FCEC030` join sync group inside `s2cPre` must equal the TS one
 *   (`joinSync*`); the logon pong is counted and located (`joinHandshakePong*`).
 * - A row carrying `"s2cOverflow": true` (the hook dropped a packet) throws.
 *
 * The report states facts; `strictLockstepViolations` turns it into the acceptance verdict.
 */
export function compareOracleWithRecording(
  oracleNdjson: NdjsonLineSource,
  d2capText: string,
  lastFrame: number,
  options: CompareOracleWithRecordingOptions = {},
): OracleLockstepReport {
  const lineIter = iterNdjsonLines(oracleNdjson)
  const firstLine = lineIter.next()
  const headerLine = firstLine.done ? '' : firstLine.value.trim()
  const parsedHeader =
    headerLine.length > 0 ? (JSON.parse(headerLine) as { s2cOutOfFrame?: unknown }) : {}
  const s2cOutOfFrame = parsedHeader.s2cOutOfFrame === true
  const legacy = options.legacyInFrameOnlyTrace === true
  if (!s2cOutOfFrame && !legacy) {
    throw new Error(
      'Real DLL trace lacks "s2cOutOfFrame": true: it was recorded without out-of-frame S2C capture and cannot be compared (re-record it through a play-recording tool, which sets oracleS2cOutOfFrame)',
    )
  }
  if (s2cOutOfFrame && legacy) {
    throw new Error(
      'legacyInFrameOnlyTrace was requested for a trace that advertises "s2cOutOfFrame": true',
    )
  }

  const oracle = new Map<
    number,
    {
      readonly pre: readonly string[]
      readonly inFrame: readonly string[]
      readonly post: readonly string[]
    }
  >()
  const queue0Inputs: OracleQueue0Input[] = []
  for (const rawLine of lineIter) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const row = JSON.parse(line) as {
      frame: number
      s2c?: unknown
      s2cPre?: unknown
      s2cPost?: unknown
      s2cOverflow?: unknown
      q0?: unknown
    }
    if (row.s2cOverflow !== undefined) {
      throw new Error(
        `Real DLL trace frame ${row.frame} carries "s2cOverflow": the hook dropped S2C packets, the trace is incomplete`,
      )
    }
    oracle.set(row.frame, {
      pre: Array.isArray(row.s2cPre) ? (row.s2cPre as string[]) : [],
      inFrame: Array.isArray(row.s2c) ? (row.s2c as string[]) : [],
      post: Array.isArray(row.s2cPost) ? (row.s2cPost as string[]) : [],
    })
    if (row.q0 !== undefined) {
      if (!Array.isArray(row.q0) || row.q0.some((h) => typeof h !== 'string')) {
        throw new Error(`Real DLL trace frame ${row.frame} has a malformed "q0" input log`)
      }
      for (const hex of row.q0 as string[]) {
        queue0Inputs.push({ frame: row.frame, c2s: hex.toLowerCase() })
      }
    }
  }

  const recording = new Map<number, string[]>()
  const cap = parseD2CapJsonl(d2capText)
  for (const r of cap.records) {
    if (r.conn !== 'game' || r.dir !== 's2c') continue
    const k = (r.t - 1000) / 40
    if (!Number.isInteger(k) || k < 0) {
      throw new Error(`.d2cap S2C record has a non-frame timestamp t=${r.t}`)
    }
    const frame = k
    const list = recording.get(frame)
    if (list === undefined) recording.set(frame, [r.hex])
    else list.push(r.hex)
  }

  const firstFrame = PLAY_RECORDING_FIRST_LOCKSTEP_FRAME
  let matchingFrames = 0
  let oraclePackets = 0
  let recordingPackets = 0
  let outOfFrameOraclePackets = 0
  let droppedInvisibleRecordingPackets = 0
  let firstDivergence: OracleLockstepDivergence | null = null
  for (let f = firstFrame; f <= lastFrame; f++) {
    const frameRow = oracle.get(f)
    if (frameRow === undefined) {
      throw new Error(`Real DLL trace has no frame ${f} (trace ends early)`)
    }
    let rawOracle: readonly string[]
    let filteredRecording: string[]
    if (!legacy) {
      rawOracle = [...frameRow.pre, ...frameRow.inFrame, ...frameRow.post]
      outOfFrameOraclePackets += frameRow.pre.length + frameRow.post.length
      // Zero-drop F3+ lockstep (`#2098`): every recording packet on F3+ must match the real DLL.
      filteredRecording = [...(recording.get(f) ?? [])]
    } else {
      rawOracle = frameRow.inFrame
      const oracleGoldCounts = new Map<string, number>()
      for (const hex of rawOracle) {
        const lower = hex.toLowerCase()
        if (isGoldSetAttribute(lower)) {
          oracleGoldCounts.set(lower, (oracleGoldCounts.get(lower) ?? 0) + 1)
        }
      }
      let droppedOutOfFrameGold = 0
      filteredRecording = []
      for (const hex of recording.get(f) ?? []) {
        const opcode = Number.parseInt(hex.slice(0, 2), 16)
        if (LEGACY_ORACLE_INVISIBLE_S2C_OPCODES.has(opcode)) {
          droppedInvisibleRecordingPackets++
          continue
        }
        const lower = hex.toLowerCase()
        if (!isGoldSetAttribute(lower)) {
          filteredRecording.push(hex)
          continue
        }
        const remaining = oracleGoldCounts.get(lower) ?? 0
        if (remaining > 0) {
          oracleGoldCounts.set(lower, remaining - 1)
          filteredRecording.push(hex)
        } else if (droppedOutOfFrameGold === 0) {
          droppedOutOfFrameGold = 1
          droppedInvisibleRecordingPackets++
        } else {
          filteredRecording.push(hex)
        }
      }
    }
    // `D2Game:0x6FCAB010` queues fixed 34-byte (`0x22`) `S2C 0x3E` buffers zero-filled after `bLen`
    // (`pkt[+1]`); expand only those explicit `0x3E` + `0x00`-tail packets to match client framing,
    // then require strict element-by-element packet equality (never generic concat).
    const o = expandOracle0x3eZeroTailPackets113c(rawOracle.map(normalizeS2cPacket113c))
    const c = filteredRecording.map(normalizeS2cPacket113c)
    oraclePackets += o.length
    recordingPackets += c.length
    if (o.length === c.length && o.every((hex, i) => hex === c[i])) {
      matchingFrames++
    } else if (firstDivergence === null) {
      firstDivergence = { frame: f, oracle: o, recording: c }
    }
  }

  const joinRow = oracle.get(PLAY_RECORDING_JOIN_DLL_FRAME)
  const rawJoinOracle =
    joinRow === undefined ? [] : legacy ? joinRow.inFrame : [...joinRow.inFrame, ...joinRow.post]
  const joinOracle = expandOracle0x3eZeroTailPackets113c(rawJoinOracle.map(normalizeS2cPacket113c))
  // `D2gsSession` sends its logon `C2S 0x6D` right after `0x6B` (`src/netproto/d2gs/session.ts`),
  // and the kernel answers it before the first tick: the pong is stamped `t = 1080` (Frame 2), after
  // `0x5A`. It is set aside here and judged on its own (`joinHandshakePongs`,
  // `joinHandshakePongIsLast`); no `0x8F` is ever set aside on F3+.
  const fullJoinRecording = recording.get(PLAY_RECORDING_JOIN_DLL_FRAME) ?? []
  const isPong = (hex: string): boolean => Number.parseInt(hex.slice(0, 2), 16) === S2C_PONG_OPCODE
  const joinHandshakePongs = fullJoinRecording.filter(isPong).length
  const joinHandshakePongIsLast =
    fullJoinRecording.length > 0 && isPong(fullJoinRecording[fullJoinRecording.length - 1]!)
  const rawJoinRecording = fullJoinRecording.filter((hex) => {
    const opcode = Number.parseInt(hex.slice(0, 2), 16)
    return legacy ? !LEGACY_ORACLE_INVISIBLE_S2C_OPCODES.has(opcode) : opcode !== S2C_PONG_OPCODE
  })
  const joinRecording = rawJoinRecording.map(normalizeS2cPacket113c)
  const joinPool = new Map<string, number>()
  for (const hex of joinRecording) {
    joinPool.set(hex, (joinPool.get(hex) ?? 0) + 1)
  }
  const joinMissingPackets: string[] = []
  for (const hex of joinOracle) {
    const left = joinPool.get(hex) ?? 0
    if (left > 0) joinPool.set(hex, left - 1)
    else joinMissingPackets.push(hex)
  }
  // Verify `joinOracle` equals the exact contiguous suffix of `joinRecording` (immediately
  // following the pre-F2 `0x6B` handshake/join packets).
  // Unlike a loose subsequence scan, exact suffix matching rejects duplicated, interleaved,
  // trailing extra, dropped, mutated, swapped, and pre-`0x03`-shadowed F2 packets.
  const suffixStart = joinRecording.length - joinOracle.length
  let joinFirstOrderMismatch: OracleJoinOrderMismatch | null = null
  if (suffixStart < 0) {
    joinFirstOrderMismatch = {
      oracleIndex: 0,
      expectedHex: joinOracle[0]!,
      actualHex: null,
      recordingCount: joinRecording.length,
      oracleCount: joinOracle.length,
    }
  } else {
    for (let i = 0; i < joinOracle.length; i++) {
      const expectedHex = joinOracle[i]!
      const actualHex = joinRecording[suffixStart + i]!
      if (actualHex !== expectedHex) {
        joinFirstOrderMismatch = {
          oracleIndex: i,
          expectedHex,
          actualHex,
          recordingCount: joinRecording.length,
          oracleCount: joinOracle.length,
        }
        break
      }
    }
  }
  const joinOracleOrderMatches = joinFirstOrderMismatch === null

  // Full Step-11 `s2cPre` sequence & `0x6FC6BEF2 -> 0x6FCEC030` (`bForce = 1`) join sync group:
  // real-DLL Frame-2 `s2cPre` vs the pre-Frame-2 part of the recording (everything ahead of the
  // strictly compared Frame-2 suffix, stripping ONLY a matched 4-packet Step-9 logon prefix
  // `[0xAF, 0x01, 0x00, 0x02]` on Client 1).
  const joinPre =
    joinRow === undefined
      ? []
      : expandOracle0x3eZeroTailPackets113c(joinRow.pre.map(normalizeS2cPacket113c))
  let joinPreRecordingPackets = 0
  let joinPreMismatch: string | null = null
  let joinSyncOraclePackets: readonly string[] = []
  let joinSyncRecordingPackets: readonly string[] = []
  let joinSyncMismatch: string | null = null
  if (legacy) {
    joinPreMismatch = 'trace has no out-of-frame capture (legacyInFrameOnlyTrace)'
    joinSyncMismatch = 'trace has no out-of-frame capture (legacyInFrameOnlyTrace)'
  } else {
    const rawTsPre = suffixStart >= 0 ? joinRecording.slice(0, suffixStart) : []
    const tsPre = stripMatchedStep9LogonPrefix113c(rawTsPre)
    joinPreRecordingPackets = tsPre.length
    if (suffixStart < 0) {
      joinPreMismatch = `recording Frame-2 stream is shorter than oracle suffix (${joinRecording.length} < ${joinOracle.length})`
    } else {
      joinPreMismatch = compareJoinPreSequence(joinPre, tsPre, 'F2 s2cPre')
    }
    const dllGroup = extractJoinSyncGroup(joinPre, 'real DLL Frame-2 s2cPre')
    const tsGroup = extractJoinSyncGroup(tsPre, 'recording before Frame 2')
    joinSyncOraclePackets = dllGroup.group
    joinSyncRecordingPackets = tsGroup.group
    if (dllGroup.error !== null) joinSyncMismatch = dllGroup.error
    else if (tsGroup.error !== null) joinSyncMismatch = tsGroup.error
    else if (
      dllGroup.group.length !== tsGroup.group.length ||
      dllGroup.group.some((hex, i) => hex !== tsGroup.group[i])
    ) {
      joinSyncMismatch = `join sync group differs: real DLL [${dllGroup.group.join(' | ')}] vs recording [${tsGroup.group.join(' | ')}]`
    }
  }

  let queue0InputsMatchScenario: boolean | null = null
  if (options.expectedQueue0 !== undefined) {
    const expected = options.expectedQueue0
    queue0InputsMatchScenario =
      expected.length === queue0Inputs.length &&
      expected.every(
        (e, i) => e.frame === queue0Inputs[i]!.frame && e.c2s.toLowerCase() === queue0Inputs[i]!.c2s,
      )
  }

  return {
    firstFrame,
    lastFrame,
    framesCompared: Math.max(0, lastFrame - firstFrame + 1),
    matchingFrames,
    oraclePackets,
    recordingPackets,
    s2cOutOfFrame,
    outOfFrameOraclePackets,
    droppedInvisibleRecordingPackets,
    firstDivergence,
    joinOraclePackets: joinOracle.length,
    joinOraclePacketsMissingFromRecording: joinMissingPackets.length,
    joinOracleMissingPackets: joinMissingPackets,
    joinOracleOrderMatches,
    joinFirstOrderMismatch,
    joinHandshakePongs,
    joinHandshakePongIsLast,
    joinPreOraclePackets: joinPre.length,
    joinPreRecordingPackets,
    joinPreMatches: joinPreMismatch === null,
    joinPreMismatch,
    joinSyncOraclePackets,
    joinSyncRecordingPackets,
    joinSyncMatches: joinSyncMismatch === null,
    joinSyncMismatch,
    queue0Inputs,
    queue0InputsMatchScenario,
  }
}

/**
 * `true` iff the gzipped `d2oracle/1` trace at `tracePath` was recorded with out-of-frame S2C
 * capture. Reads only the header line (first deflate block of the file).
 */
export function playTraceHasOutOfFrameCapture(tracePath: string): boolean {
  const fd = openSync(tracePath, 'r')
  let head: Buffer
  try {
    const buf = Buffer.alloc(64 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    head = buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
  const text = gunzipSync(head, { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString('utf8')
  const eol = text.indexOf('\n')
  if (eol < 0) {
    throw new Error(`${tracePath}: no complete d2oracle/1 header line in the first 64 KiB`)
  }
  const header = JSON.parse(text.slice(0, eol)) as { schema?: unknown; s2cOutOfFrame?: unknown }
  if (header.schema !== 'd2oracle/1') {
    throw new Error(`${tracePath}: not a d2oracle/1 trace`)
  }
  return header.s2cOutOfFrame === true
}

/**
 * Everything a committed / freshly recorded play recording must satisfy beyond "no F3+ divergence"
 * (`report.firstDivergence`), as human-readable violations. Empty means the Frame-2 join burst,
 * the logon pong, the Queue-0 input log and the capture mode are all sound. Every tool that
 * accepts a recording as zero-divergence requires this list to be empty.
 */
export function strictLockstepViolations(report: OracleLockstepReport): string[] {
  const out: string[] = []
  if (!report.s2cOutOfFrame) {
    out.push('trace was recorded without out-of-frame S2C capture ("s2cOutOfFrame": true missing)')
  }
  if (report.droppedInvisibleRecordingPackets !== 0) {
    out.push(`${report.droppedInvisibleRecordingPackets} recording packets were dropped uncompared`)
  }
  if (report.joinOraclePacketsMissingFromRecording !== 0 || !report.joinOracleOrderMatches) {
    const m = report.joinFirstOrderMismatch
    const order =
      m === null
        ? 'exact'
        : m.actualHex === null
          ? `suffix shorter than oracle (${m.recordingCount} < ${m.oracleCount})`
          : `suffix mismatch at oracle[${m.oracleIndex}] expected=${m.expectedHex} actual=${m.actualHex}`
    const missingSample = report.joinOracleMissingPackets.slice(0, 8).join(' | ') || '<none>'
    out.push(
      `Real DLL F2 join burst diverged: missing=${report.joinOraclePacketsMissingFromRecording}/${report.joinOraclePackets} (${missingSample}), order=${order}`,
    )
  }
  if (!report.joinPreMatches) {
    out.push(`F2 join s2cPre burst (Step 11): ${report.joinPreMismatch ?? 'mismatch'}`)
  }
  if (!report.joinSyncMatches) {
    out.push(`F2 join sync group (0x6FCEC030): ${report.joinSyncMismatch ?? 'mismatch'}`)
  }
  if (report.joinHandshakePongs !== 1 || !report.joinHandshakePongIsLast) {
    out.push(
      `F2 logon pong: expected exactly one S2C 0x8F as the last Frame-2 packet, found ${report.joinHandshakePongs}${report.joinHandshakePongIsLast ? '' : ' (not last)'}`,
    )
  }
  if (report.queue0InputsMatchScenario === null) {
    out.push('Queue-0 input log was not checked against the scenario (expectedQueue0 missing)')
  } else if (!report.queue0InputsMatchScenario) {
    out.push(
      `Queue-0 inputs logged by the host [${report.queue0Inputs.map((q) => `F${q.frame}:${q.c2s}`).join(', ')}] do not match the scenario`,
    )
  }
  return out
}

export type OracleUnitStateDivergenceKind = FullSnapshotDivergenceKind113c

export interface OracleUnitStateDivergence {
  readonly frame: number
  readonly kind: OracleUnitStateDivergenceKind
  readonly unitType: 0 | 1 | 3 | 4 | null
  readonly field?: string | undefined
  readonly unitId?: number | null | undefined
  readonly oracle: readonly string[]
  readonly kernel: readonly string[]
}

export interface UnitStateProbe113c {
  readonly onBeforeReplay: (adapter: LocalKernelD2gsAdapter113c) => void
  readonly onFrame: (adapter: LocalKernelD2gsAdapter113c) => void
  readonly onAfterReplay: (adapter: LocalKernelD2gsAdapter113c) => void
  readonly dispose: () => void
  readonly finish: () => OracleUnitStateDivergence | null
  readonly first: () => OracleUnitStateDivergence | null
}

/** `frame -> { t0, t1 }` rows (`id,class,mode,x,y,seedLo,seedHi`) of a `d2oracle` trace. */
export function parseOracleUnitRows(
  oracleNdjson: NdjsonLineSource,
): Map<number, { readonly t0: string[]; readonly t1: string[] }> {
  const out = new Map<number, { t0: string[]; t1: string[] }>()
  const lineIter = iterNdjsonLines(oracleNdjson)
  lineIter.next() // skip header line
  for (const rawLine of lineIter) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const row = JSON.parse(line) as { frame: number; t0?: number[][]; t1?: number[][] }
    const key = (rows: number[][] | undefined): string[] =>
      (rows ?? []).map((r) => r.slice(0, 7).join(',')).sort()
    out.set(row.frame, { t0: key(row.t0), t1: key(row.t1) })
  }
  return out
}

/**
 * Compares one frame of kernel unit rows with the DLL's. The S2C lockstep only sees what is sent;
 * a unit that is in another mode / position / RNG state can stay invisible for many frames.
 */
export function compareOracleUnitRows(
  oracle: { readonly t0: readonly string[]; readonly t1: readonly string[] } | undefined,
  frame: number,
  kernelPlayers: readonly string[],
  kernelMonsters: readonly string[],
): OracleUnitStateDivergence | null {
  if (oracle === undefined) throw new Error(`Real DLL trace has no frame ${frame}`)
  const same = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i])
  const kp = [...kernelPlayers].sort()
  if (!same(oracle.t0, kp)) {
    return { frame, kind: 't0', unitType: 0, oracle: oracle.t0, kernel: kp }
  }
  const km = [...kernelMonsters].sort()
  if (!same(oracle.t1, km)) {
    return { frame, kind: 't1', unitType: 1, oracle: oracle.t1, kernel: km }
  }
  return null
}

/** `id,class,mode,x,y,seedLo,seedHi` of every unit of `unitType` in the game's unit hash. */
export function collectKernelUnitRows(
  adapter: LocalKernelD2gsAdapter113c,
  unitType: 0 | 1,
): string[] {
  const m = adapter.bridge.m
  const base = (adapter.bridge.pGame + (unitType === 0 ? 0x1120 : 0x1320)) >>> 0
  const out: string[] = []
  for (let bucket = 0; bucket < 128; bucket++) {
    let p = m.u32((base + bucket * 4) >>> 0) >>> 0
    let guard = 0
    while (p !== 0 && guard++ < 4096) {
      out.push(
        [
          m.u32((p + 0x0c) >>> 0),
          m.u32((p + 0x04) >>> 0),
          m.u32((p + 0x10) >>> 0),
          UNITS_GetX113c(m, p),
          UNITS_GetY113c(m, p),
          m.u32((p + 0x20) >>> 0),
          m.u32((p + 0x24) >>> 0),
        ].join(','),
      )
      p = m.u32((p + 0xe4) >>> 0) >>> 0
    }
  }
  return out
}

/**
 * Full-snapshot probe (`t0`, `t1`, `t3`, `t4`, `gs`, `st`, `dot`, `dmg`) that records the first
 * state divergence from the real 1.13c DLL from frame 3 on.
 *
 * Wire `{ onBeforeReplay: probe.onBeforeReplay, onFrame: probe.onFrame, onAfterReplay: probe.onAfterReplay }`
 * into `replayPlayRecording113c` so the per-frame `dot`/`dmg` observer hooks are armed before F3
 * and unconditionally uninstalled in `finally`.
 */
export function createUnitStateProbe(oracleSource: NdjsonLineSource): UnitStateProbe113c {
  const lineIter = iterNdjsonLines(oracleSource)
  const bufferedFrames = new Map<number, TraceFrame>()
  let header: TraceHeader | null = null
  let iterExhausted = false

  // Eagerly parse and validate the `d2oracle/1` header line (preserving `parseTrace` error semantics).
  while (header === null) {
    const next = lineIter.next()
    if (next.done) {
      iterExhausted = true
      break
    }
    const line = next.value.trim()
    if (line.length === 0) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (typeof obj.schema === 'string') {
      header = obj as unknown as TraceHeader
      break
    }
    if (typeof obj.frame === 'number' && obj.frame >= PLAY_RECORDING_FIRST_LOCKSTEP_FRAME) {
      bufferedFrames.set(obj.frame, obj as unknown as TraceFrame)
    }
  }
  if (header === null) {
    throw new Error('trace has no d2oracle header line')
  }
  if (header.schema !== 'd2oracle/1') {
    throw new Error(`unsupported trace schema ${header.schema}`)
  }
  const traceHeader: TraceHeader = header

  const readTraceFrame = (targetFrame: number): TraceFrame | undefined => {
    const hit = bufferedFrames.get(targetFrame)
    if (hit !== undefined) {
      bufferedFrames.delete(targetFrame)
      return hit
    }
    // Discard any stale buffered frames earlier than `targetFrame` (d2oracle emits ascending frames).
    for (const k of bufferedFrames.keys()) {
      if (k < targetFrame) bufferedFrames.delete(k)
    }
    // If we already buffered a frame strictly past `targetFrame`, `targetFrame` is missing.
    for (const k of bufferedFrames.keys()) {
      if (k > targetFrame) return undefined
    }
    while (!iterExhausted) {
      const next = lineIter.next()
      if (next.done) {
        iterExhausted = true
        break
      }
      const line = next.value.trim()
      if (line.length === 0) continue
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (typeof obj.frame !== 'number') continue
      if (obj.frame < targetFrame) continue
      if (obj.frame === targetFrame) {
        return obj as unknown as TraceFrame
      }
      if (obj.frame > targetFrame) {
        if (obj.frame >= PLAY_RECORDING_FIRST_LOCKSTEP_FRAME) {
          bufferedFrames.set(obj.frame, obj as unknown as TraceFrame)
        }
        return undefined
      }
    }
    return undefined
  }

  let first: OracleUnitStateDivergence | null = null
  let armed = false
  let frameDot: TraceDotEvent[] = []
  let frameDmg: TraceDmgEvent[] = []

  const dispose = (): void => {
    armed = false
    registerFrameDotObserver113c(null)
    registerFrameDmgObserver113c(null)
    frameDot = []
    frameDmg = []
    bufferedFrames.clear()
    if (!iterExhausted) {
      iterExhausted = true
      lineIter.return?.()
    }
  }

  return {
    onBeforeReplay: () => {
      frameDot = []
      frameDmg = []
      registerFrameDotObserver113c((ev) => {
        frameDot.push([ev[0], ev[1], ev[2], ev[3]])
      })
      registerFrameDmgObserver113c((ev) => {
        frameDmg.push({
          att: [ev.att[0], ev.att[1]],
          def: [ev.def[0], ev.def[1]],
          hp: [ev.hp[0], ev.hp[1]],
          ret: ev.ret,
          raw: [...ev.raw],
        })
      })
      armed = true
    },
    onFrame: (adapter) => {
      const dot = frameDot
      const dmg = frameDmg
      frameDot = []
      frameDmg = []
      const frame = adapter.bridge.frame
      if (first !== null || frame < PLAY_RECORDING_FIRST_LOCKSTEP_FRAME) return
      if (!armed) {
        throw new Error(
          `createUnitStateProbe: onBeforeReplay was not invoked before lockstep frame F${frame}`,
        )
      }
      const expected = readTraceFrame(frame)
      if (expected === undefined) {
        throw new Error(`Real DLL trace has no frame ${frame}`)
      }
      const actual = sampleFrameFromMemory113c(adapter.bridge.m, adapter.bridge.pGame, traceHeader, {
        includeStates: true,
        dot,
        dmg,
      })
      const diff = diffFullFrameSnapshot113c(expected, actual, traceHeader)
      if (diff !== null) {
        first = diff
      }
    },
    onAfterReplay: () => {
      dispose()
    },
    dispose,
    finish: () => {
      dispose()
      return first
    },
    first: () => first,
  }
}

function repoRelativeOrAbsolute(path: string): string {
  const rel = relative(REPO_ROOT, path)
  return rel.startsWith('..') || isAbsolute(rel) ? path : rel.split('\\').join('/')
}

export async function importPlayRecording(
  options: ImportPlayRecordingOptions,
): Promise<ImportedPlayRecording> {
  if (options.bot === true && options.manifestDir !== undefined) {
    throw new Error('Cannot specify both --bot and --manifest-dir')
  }
  if (
    options.issue !== undefined &&
    (!Number.isInteger(options.issue) || options.issue <= 0)
  ) {
    throw new Error(`--issue must be a positive integer (got ${String(options.issue)})`)
  }
  const targetManifestDir =
    options.bot === true
      ? resolvePlayRecordingDir('bot')
      : options.manifestDir !== undefined
        ? resolvePlayRecordingDir(options.manifestDir)
        : null
  const isManualTarget =
    targetManifestDir !== null && resolve(targetManifestDir) === MANUAL_PLAY_RECORDINGS_DIR
  if (isManualTarget) {
    if (options.issue === undefined) {
      throw new Error(
        `Manual manifest ${repoRelativeOrAbsolute(targetManifestDir)} requires --issue <positive-int>`,
      )
    }
    if (
      options.cellId !== undefined ||
      options.group !== undefined ||
      options.frozenAt !== undefined
    ) {
      throw new Error(
        `Manual manifest ${repoRelativeOrAbsolute(targetManifestDir)} does not accept bot-only fields (--cell-id/--group/--frozen-at)`,
      )
    }
  }

  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(options.bundlePath), 'utf8')),
  )
  const name =
    options.name !== undefined ? sanitizePlayRecordingName113c(options.name) : bundle.name
  const outDir = resolve(
    options.outDir !== undefined
      ? options.outDir
      : join(REPO_ROOT, 'tests/fixtures/oracle/play', name),
  )
  mkdirSync(outDir, { recursive: true })

  const d2sPath = join(outDir, `${name}.d2s`)
  const scenarioPath = join(outDir, `${name}.json`)
  const d2capPath = join(outDir, `${name}.d2cap`)
  const multiClient = isMultiClientBundle(bundle)
  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  if (multiClient && bundle.scenario.clients !== undefined) {
    const savePathsByClient: Record<string, string> = {
      '1': repoRelativeOrAbsolute(d2sPath),
    }
    for (const cl of bundle.scenario.clients) {
      if (cl.clientId === 1) continue
      const clD2sPath = join(outDir, `${name}-c${cl.clientId}.d2s`)
      writeFileSync(clD2sPath, playRecordingBase64ToBytes(cl.d2sBase64))
      savePathsByClient[String(cl.clientId)] = repoRelativeOrAbsolute(clD2sPath)
    }
    writeFileSync(
      scenarioPath,
      JSON.stringify(buildMultiClientOracleScenarioJson(bundle, name, savePathsByClient), null, 2) +
        '\n',
    )
  } else {
    writeFileSync(
      scenarioPath,
      JSON.stringify(buildOracleScenarioJson(bundle, name, repoRelativeOrAbsolute(d2sPath)), null, 2) +
        '\n',
    )
  }
  writeFileSync(d2capPath, bundle.d2cap)
  console.log(
    `${LOG} ${name}: ${bundle.scenario.frames} frames, ${bundle.scenario.inputs.length} inputs -> ${repoRelativeOrAbsolute(outDir)}`,
  )

  let oracleTracePath: string | null = null
  let oracleSource: Buffer | null = null

  if (options.oracle === true) {
    const rawTrace = join(outDir, `${name}.dll-trace.ndjson`)
    const run = spawnSync(
      join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'),
      [scenarioPath, rawTrace],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    if (run.status !== 0 || !existsSync(rawTrace)) {
      throw new Error(
        `Real 1.13c DLL run failed (rc=${String(run.status)}):\n${run.stderr.slice(-4000)}`,
      )
    }
    oracleTracePath = `${rawTrace}.gz`
    const rawTraceBytes = readFileSync(rawTrace)
    writeFileSync(oracleTracePath, deterministicGzipSync(rawTraceBytes))
    // Only the gzipped trace is kept, whether or not the lockstep gate below passes.
    rmSync(rawTrace)
    rmSync(`${rawTrace}.d`, { recursive: true, force: true })
    oracleSource = rawTraceBytes
  } else if (targetManifestDir !== null) {
    const manifestTraceCandidate = join(targetManifestDir, `${name}.dll-trace.ndjson.gz`)
    const outTraceCandidate = join(outDir, `${name}.dll-trace.ndjson.gz`)
    const existingTrace = existsSync(manifestTraceCandidate)
      ? manifestTraceCandidate
      : existsSync(outTraceCandidate)
        ? outTraceCandidate
        : null
    if (existingTrace === null) {
      throw new Error(
        `Manifest upsert into ${repoRelativeOrAbsolute(targetManifestDir)} requires --oracle or an existing ${name}.dll-trace.ndjson.gz`,
      )
    }
    oracleTracePath = existingTrace
    oracleSource = readGzipBufferSync(existingTrace)
  }

  let stateDiv: OracleUnitStateDivergence | null = null
  if (options.verifyTs === true || targetManifestDir !== null) {
    const tilesDir = resolve(
      options.tilesDir !== undefined ? options.tilesDir : join(REPO_ROOT, 'public/act-packs/tiles'),
    )
    if (!existsSync(join(tilesDir, 'index.json'))) {
      throw new Error(`Missing packed tiles at ${tilesDir} (pass --tiles <public/act-packs/tiles>)`)
    }
    const mapService = await loadMapServiceFromDir(tilesDir)
    if (mapService.getDrlgBundleData() === null) {
      throw new Error(`Packed tiles at ${tilesDir} carry no DRLG bundle`)
    }
    const probe = oracleSource !== null ? createUnitStateProbe(oracleSource) : null
    const replayOpts = {
      resolveAreaBootstrap: createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
      ...(probe !== null
        ? {
            onBeforeReplay: probe.onBeforeReplay,
            onFrame: probe.onFrame,
            onAfterReplay: probe.onAfterReplay,
          }
        : {}),
    }
    const res = multiClient
      ? replayMultiClientPlayRecording113c(bundle, replayOpts)
      : replayPlayRecording113c(bundle, replayOpts)
    if (res.firstMismatch !== null) {
      throw new Error(`TS kernel replay diverged: ${JSON.stringify(res.firstMismatch)}`)
    }
    if (probe !== null) {
      stateDiv = probe.finish()
    }
    console.log(
      `${LOG} TS kernel replay: ${res.framesStepped} frames, ${res.s2cPacketsActual} S2C packets, ${res.s2cBytesCompared} bytes, zero divergence`,
    )
  }

  let manifestPath: string | null = null
  let manifestEntry: PlayRecordingManifestEntry | null = null

  if (oracleSource !== null) {
    const joinFrame = bundle.scenario.handshakeInputs[0]?.frame
    if (joinFrame !== PLAY_RECORDING_JOIN_KERNEL_FRAME) {
      throw new Error(
        `Recording joined at kernel frame ${String(joinFrame)}; real-DLL lockstep needs a full-DRLG Single Player recording that joins at frame ${PLAY_RECORDING_JOIN_KERNEL_FRAME}`,
      )
    }
    const cmp = multiClient
      ? compareMultiClientOracleWithRecording(oracleSource, bundle, bundle.scenario, {
          expectedQueue0: oracleQueue0InputsForMultiClient(bundle.scenario),
        })
      : compareOracleWithRecording(oracleSource, bundle.d2cap, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
    console.log(
      `${LOG} real DLL lockstep F${cmp.firstFrame}..F${cmp.lastFrame}: ${cmp.matchingFrames}/${cmp.framesCompared} frames identical (${cmp.oraclePackets} DLL / ${cmp.recordingPackets} recorded S2C packets)`,
    )
    console.log(
      `${LOG} join burst (F2): ${cmp.joinOraclePackets - cmp.joinOraclePacketsMissingFromRecording}/${cmp.joinOraclePackets} DLL packets present in the recording (order=${cmp.joinOracleOrderMatches ? 'exact' : 'MISMATCH'}), join sync group ${cmp.joinSyncMatches ? `${cmp.joinSyncOraclePackets.length} packets identical` : 'MISMATCH'}`,
    )
    if (options.allowDiverged !== true) {
      const violations = strictLockstepViolations(cmp)
      if (violations.length > 0) {
        throw new Error(`Real DLL lockstep rejected:\n  ${violations.join('\n  ')}`)
      }
      if (cmp.firstDivergence !== null) {
        const d = cmp.firstDivergence
        throw new Error(
          `Real DLL lockstep diverged at F${d.frame}:\n  DLL:       ${d.oracle.join(' | ') || '<none>'}\n  recording: ${d.recording.join(' | ') || '<none>'}`,
        )
      }
      if (stateDiv !== null) {
        const only = (a: readonly string[], b: readonly string[]): string =>
          a
            .filter((v) => !b.includes(v))
            .slice(0, 3)
            .join(' | ')
        const fieldSuffix = stateDiv.field !== undefined ? `:${stateDiv.field}` : ''
        const idSuffix = stateDiv.unitId != null ? ` id=${stateDiv.unitId}` : ''
        throw new Error(
          `Real DLL unit-state diverged at F${stateDiv.frame} (${stateDiv.kind}${fieldSuffix}${idSuffix}):\n  DLL:    ${only(stateDiv.oracle, stateDiv.kernel) || '<none>'}\n  kernel: ${only(stateDiv.kernel, stateDiv.oracle) || '<none>'}`,
        )
      }
    }
    if (oracleTracePath !== null) {
      console.log(`${LOG} real 1.13c DLL trace: ${repoRelativeOrAbsolute(oracleTracePath)}`)
    }

    if (targetManifestDir !== null) {
      const dllFirstDivergence = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
      const dllFirstStateDivergence = stateDiv === null ? null : stateDiv.frame
      const isBotTarget =
        !isManualTarget &&
        (options.bot === true ||
          isBotManifestDir(targetManifestDir) ||
          options.cellId !== undefined ||
          options.group !== undefined ||
          options.frozenAt !== undefined ||
          options.issue === undefined)
      const validatedEntry = validatePlayRecordingManifestEntry(
        {
          name,
          ...(options.issue !== undefined ? { issue: options.issue } : {}),
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence,
          dllFirstStateDivergence,
          ...(isBotTarget
            ? { outcome: computePlayRecordingOutcome(dllFirstDivergence, dllFirstStateDivergence) }
            : {}),
          ...(options.cellId !== undefined ? { cellId: options.cellId } : {}),
          ...(options.group !== undefined ? { group: options.group } : {}),
          ...(options.frozenAt !== undefined ? { frozenAt: options.frozenAt } : {}),
        },
        'import manifest entry',
      )
      const targetManifestPath = join(targetManifestDir, PLAY_RECORDING_MANIFEST_FILENAME)
      if (existsSync(targetManifestPath)) {
        const existingManifest = readPlayRecordingManifest(targetManifestDir)
        if (isManualTarget && validatedEntry.issue !== undefined) {
          const conflicting = existingManifest.recordings.find(
            (r) => r.name !== validatedEntry.name && r.issue === validatedEntry.issue,
          )
          if (conflicting !== undefined) {
            throw new Error(
              `Manual manifest ${repoRelativeOrAbsolute(targetManifestDir)} already assigns issue #${validatedEntry.issue} to ${conflicting.name}`,
            )
          }
        }
      }

      const destBundlePath = join(targetManifestDir, `${name}.d2play.json`)
      const bundleToWrite: PlayRecordingBundle113c =
        name === bundle.name ? bundle : { ...bundle, name }
      writeFileAtomic(destBundlePath, JSON.stringify(bundleToWrite))
      const destTracePath = join(targetManifestDir, `${name}.dll-trace.ndjson.gz`)
      if (oracleTracePath !== null && resolve(oracleTracePath) !== resolve(destTracePath)) {
        writeFileAtomic(destTracePath, readFileSync(oracleTracePath))
      }
      upsertPlayRecordingManifestEntry(targetManifestDir, validatedEntry)
      manifestPath = targetManifestPath
      manifestEntry = validatedEntry
      console.log(`${LOG} manifest updated: ${repoRelativeOrAbsolute(manifestPath)}`)
    }
  }

  return {
    name,
    outDir,
    d2sPath,
    scenarioPath,
    d2capPath,
    oracleTracePath,
    frames: bundle.scenario.frames,
    inputs: bundle.scenario.inputs.length,
    ...(manifestPath !== null ? { manifestPath, manifestEntry } : {}),
  }
}

export function parseImportPlayRecordingCli(argv: readonly string[]): ImportPlayRecordingOptions {
  let bundlePath: string | undefined
  let outDir: string | undefined
  let name: string | undefined
  let tilesDir: string | undefined
  let verifyTs = false
  let oracle = false
  let manifestDir: string | undefined
  let bot = false
  let issue: number | undefined
  let cellId: string | undefined
  let group: string | undefined
  let frozenAt: string | undefined
  let allowDiverged = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const value = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${flag} requires a value`)
      return v
    }
    if (arg === '--out-dir') outDir = value(arg)
    else if (arg === '--name') name = value(arg)
    else if (arg === '--tiles') tilesDir = value(arg)
    else if (arg === '--verify-ts') verifyTs = true
    else if (arg === '--oracle') oracle = true
    else if (arg === '--manifest-dir') manifestDir = value(arg)
    else if (arg === '--bot') bot = true
    else if (arg === '--issue') {
      const raw = value(arg)
      if (!/^[1-9][0-9]*$/.test(raw)) {
        throw new Error(`--issue must be a positive integer (got ${JSON.stringify(raw)})`)
      }
      issue = Number.parseInt(raw, 10)
    } else if (arg === '--cell-id') cellId = value(arg)
    else if (arg === '--group') group = value(arg)
    else if (arg === '--frozen-at') frozenAt = value(arg)
    else if (arg === '--allow-diverged') allowDiverged = true
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else if (bundlePath === undefined) bundlePath = arg
    else throw new Error(`Unexpected argument ${arg}`)
  }
  if (bot && manifestDir !== undefined) {
    throw new Error('Cannot specify both --bot and --manifest-dir')
  }
  if (bundlePath === undefined) {
    throw new Error(
      'Usage: import-play-recording.ts <bundle.d2play.json> [--out-dir <dir>] [--name <name>] [--tiles <dir>] [--verify-ts] [--oracle] [--manifest-dir <dir> | --bot] [--issue <int>] [--cell-id <id>] [--group <G1..G6>] [--frozen-at <str>] [--allow-diverged]',
    )
  }
  return {
    bundlePath,
    outDir,
    name,
    tilesDir,
    verifyTs,
    oracle,
    ...(manifestDir !== undefined ? { manifestDir } : {}),
    ...(bot ? { bot } : {}),
    ...(issue !== undefined ? { issue } : {}),
    ...(cellId !== undefined ? { cellId } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(frozenAt !== undefined ? { frozenAt } : {}),
    ...(allowDiverged ? { allowDiverged } : {}),
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  importPlayRecording(parseImportPlayRecordingCli(process.argv.slice(2))).then(
    () => process.exit(0),
    (err) => {
      console.error(`${LOG} FAIL:`, err instanceof Error ? err.message : err)
      process.exit(1)
    },
  )
}
