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
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

import { parseD2CapJsonl } from '../../src/netproto/index.ts'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { UNITS_GetX113c, UNITS_GetY113c } from '../../src/d2kern-113c/common/unit.ts'
import {
  registerFrameDmgObserver113c,
  registerFrameDotObserver113c,
} from '../../src/d2kern-113c/game/frame-observers-113c.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  sanitizePlayRecordingName113c,
  type LocalKernelD2gsAdapter113c,
  type PlayRecordingBundle113c,
} from '../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  diffFullFrameSnapshot113c,
  sampleFrameFromMemory113c,
  type FullSnapshotDivergenceKind113c,
} from './lib/kernel-frame-sampler.ts'
import {
  expandOracle0x3eZeroTailPackets113c,
  normalizeS2cPacket113c,
} from './lib/s2c-normalizer.ts'
import {
  parseTrace,
  type TraceDmgEvent,
  type TraceDotEvent,
} from './lib/trace-diff.ts'
import {
  MANUAL_PLAY_RECORDINGS_DIR,
  PLAY_RECORDING_MANIFEST_FILENAME,
  computePlayRecordingOutcome,
  isBotManifestDir,
  readPlayRecordingManifest,
  resolvePlayRecordingDir,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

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

/** Oracle scenario JSON consumed by `tools/oracle/run-headless-oracle.sh`. */
export function buildOracleScenarioJson(
  bundle: PlayRecordingBundle113c,
  name: string,
  savePath: string,
): Record<string, unknown> {
  const sc = bundle.scenario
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
    // The headless host needs the frame-2 snapshot for `ReplayKernel113c`-style replays.
    oracleSnapshot: [2],
    inputs: sc.inputs.map((i) => ({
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
 * S2C opcodes `d2oracle` cannot observe: its `CLIENTS_QueuePacket` hook is only armed between
 * `on_pre_frame` and `on_frame`, while `0x8F Pong` and the `0x6FC4D500 -> 0x6FC4BE20` client-sync
 * cadence (`0x95`/`0x96`/`0x18..0x1C`) are queued outside the frame update. None of these opcodes
 * occurs in any real-DLL golden trace in the repository.
 */
export const ORACLE_INVISIBLE_S2C_OPCODES: ReadonlySet<number> = new Set([
  0x8f, 0x95, 0x96, 0x18, 0x19, 0x1a, 0x1b, 0x1c,
])

/**
 * `0x6FCABE10` (gold `0x19` / `0x1D..0x1F` with stat `0x0E`) is only called from `0x6FCEC030`, whose
 * only callers are the out-of-frame client-sync cadence (`0x6FC4BE20`) and the join sync
 * (`0x6FC6BEF2`). `d2oracle` therefore never sees these gold updates; at most one unmatched
 * out-of-frame gold stat-`0x0E` packet per frame may be dropped (matching the single post-frame
 * `0x6FCEC030` sync per client per frame), while matched in-frame packets are accounted by
 * multiplicity and any 2nd+ excess unmatched gold packet fails strict lockstep.
 */
function isOutOfFrameGoldSetAttribute(hex: string): boolean {
  const lower = hex.toLowerCase()
  const op = lower.slice(0, 2)
  return (op === '1d' || op === '1e' || op === '1f') && lower.slice(2, 4) === '0e'
}

/**
 * Re-export of the unified v1.13c S2C padding normalizer (`tools/oracle/lib/s2c-normalizer.ts`)
 * covering all 7 disassembly-proven uninitialized stack padding masks (`0x21`, `0x22`, `0x2605`,
 * `0x27`, `0x2A`, `0x50`, `0x82`).
 */
export { normalizeS2cPacket113c as normalizeLockstepPacket } from './lib/s2c-normalizer.ts'

/** First DLL frame of the strict lockstep window (the frame after the join burst, as in K5/K6). */
export const PLAY_RECORDING_FIRST_LOCKSTEP_FRAME = 3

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

export interface OracleLockstepReport {
  readonly firstFrame: number
  readonly lastFrame: number
  readonly framesCompared: number
  readonly matchingFrames: number
  readonly oraclePackets: number
  readonly recordingPackets: number
  /** First frame in `[firstFrame, lastFrame]` whose S2C packets differ, or `null` on full lockstep. */
  readonly firstDivergence: OracleLockstepDivergence | null
  /** Join burst (DLL frame `2`): observable `GAME_UpdateGameFrame` packets emitted by the DLL. */
  readonly joinOraclePackets: number
  /** Join burst (DLL frame `2`): count of normalized DLL packets missing from the recording. */
  readonly joinOraclePacketsMissingFromRecording: number
  /** Join burst (DLL frame `2`): normalized DLL packets missing from the recording (in oracle order). */
  readonly joinOracleMissingPackets: readonly string[]
  /**
   * Join burst (DLL frame `2`): `true` iff the normalized DLL Frame-2 stream equals the exact
   * contiguous suffix of the Frame-2 recording (after stripping `ORACLE_INVISIBLE_S2C_OPCODES`).
   */
  readonly joinOracleOrderMatches: boolean
  /** First DLL Frame-2 packet index where exact contiguous suffix equality failed, or `null` on match. */
  readonly joinFirstOrderMismatch: OracleJoinOrderMismatch | null
}

/**
 * Compare the real 1.13c DLL S2C stream against the recorded browser session frame by frame.
 * Frames `>= PLAY_RECORDING_FIRST_LOCKSTEP_FRAME` are compared strictly (exact packets, exact
 * order, after dropping `ORACLE_INVISIBLE_S2C_OPCODES` from the recording). Frame `2` (join burst)
 * is checked strictly for both zero missing normalized DLL packets and exact contiguous suffix
 * equality of `joinOracle` against the Frame-2 recording (since `d2oracle` does not see the pre-F2
 * `0x6B` packets emitted ahead of `GAME_UpdateGameFrame`).
 */
export function compareOracleWithRecording(
  oracleNdjson: string,
  d2capText: string,
  lastFrame: number,
): OracleLockstepReport {
  const oracle = new Map<number, string[]>()
  const lines = oracleNdjson.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line.length === 0) continue
    const row = JSON.parse(line) as { frame: number; s2c?: unknown }
    oracle.set(row.frame, Array.isArray(row.s2c) ? (row.s2c as string[]) : [])
  }
  const recording = new Map<number, string[]>()
  const cap = parseD2CapJsonl(d2capText)
  for (const r of cap.records) {
    if (r.conn !== 'game' || r.dir !== 's2c') continue
    const opcode = Number.parseInt(r.hex.slice(0, 2), 16)
    if (ORACLE_INVISIBLE_S2C_OPCODES.has(opcode)) continue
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
  let firstDivergence: OracleLockstepDivergence | null = null
  for (let f = firstFrame; f <= lastFrame; f++) {
    const rawOracle = oracle.get(f)
    if (rawOracle === undefined) {
      throw new Error(`Real DLL trace has no frame ${f} (trace ends early)`)
    }
    const oracleGoldCounts = new Map<string, number>()
    for (const hex of rawOracle) {
      const lower = hex.toLowerCase()
      if (isOutOfFrameGoldSetAttribute(lower)) {
        oracleGoldCounts.set(lower, (oracleGoldCounts.get(lower) ?? 0) + 1)
      }
    }
    let droppedOutOfFrameGold = 0
    const filteredRecording: string[] = []
    for (const hex of recording.get(f) ?? []) {
      const lower = hex.toLowerCase()
      if (!isOutOfFrameGoldSetAttribute(lower)) {
        filteredRecording.push(hex)
        continue
      }
      const remaining = oracleGoldCounts.get(lower) ?? 0
      if (remaining > 0) {
        oracleGoldCounts.set(lower, remaining - 1)
        filteredRecording.push(hex)
      } else if (droppedOutOfFrameGold === 0) {
        droppedOutOfFrameGold = 1
      } else {
        filteredRecording.push(hex)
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

  const rawJoinOracle = oracle.get(PLAY_RECORDING_JOIN_DLL_FRAME) ?? []
  const joinOracle = expandOracle0x3eZeroTailPackets113c(rawJoinOracle.map(normalizeS2cPacket113c))
  const joinRecording = (recording.get(PLAY_RECORDING_JOIN_DLL_FRAME) ?? []).map(
    normalizeS2cPacket113c,
  )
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
  // following the pre-F2 `0x6B` handshake/join packets stripped of `ORACLE_INVISIBLE_S2C_OPCODES`).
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

  return {
    firstFrame,
    lastFrame,
    framesCompared: Math.max(0, lastFrame - firstFrame + 1),
    matchingFrames,
    oraclePackets,
    recordingPackets,
    firstDivergence,
    joinOraclePackets: joinOracle.length,
    joinOraclePacketsMissingFromRecording: joinMissingPackets.length,
    joinOracleMissingPackets: joinMissingPackets,
    joinOracleOrderMatches,
    joinFirstOrderMismatch,
  }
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
  oracleNdjson: string,
): Map<number, { readonly t0: string[]; readonly t1: string[] }> {
  const out = new Map<number, { t0: string[]; t1: string[] }>()
  const lines = oracleNdjson.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim()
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
export function createUnitStateProbe(oracleText: string): UnitStateProbe113c {
  const trace = parseTrace(oracleText)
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
      const expected = trace.frames.get(frame)
      if (expected === undefined) {
        throw new Error(`Real DLL trace has no frame ${frame}`)
      }
      const actual = sampleFrameFromMemory113c(adapter.bridge.m, adapter.bridge.pGame, trace.header, {
        includeStates: true,
        dot,
        dmg,
      })
      const diff = diffFullFrameSnapshot113c(expected, actual, trace.header)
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
  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  writeFileSync(
    scenarioPath,
    JSON.stringify(buildOracleScenarioJson(bundle, name, repoRelativeOrAbsolute(d2sPath)), null, 2) +
      '\n',
  )
  writeFileSync(d2capPath, bundle.d2cap)
  console.log(
    `${LOG} ${name}: ${bundle.scenario.frames} frames, ${bundle.scenario.inputs.length} inputs -> ${repoRelativeOrAbsolute(outDir)}`,
  )

  let oracleTracePath: string | null = null
  let oracleText: string | null = null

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
    writeFileSync(oracleTracePath, gzipSync(rawTraceBytes, { level: 9 }))
    // Only the gzipped trace is kept, whether or not the lockstep gate below passes.
    rmSync(rawTrace)
    rmSync(`${rawTrace}.d`, { recursive: true, force: true })
    oracleText = rawTraceBytes.toString('utf8')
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
    oracleText = gunzipSync(readFileSync(existingTrace)).toString('utf8')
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
    const probe = oracleText !== null ? createUnitStateProbe(oracleText) : null
    const res = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap: createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
      ...(probe !== null
        ? {
            onBeforeReplay: probe.onBeforeReplay,
            onFrame: probe.onFrame,
            onAfterReplay: probe.onAfterReplay,
          }
        : {}),
    })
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

  if (oracleText !== null) {
    const joinFrame = bundle.scenario.handshakeInputs[0]?.frame
    if (joinFrame !== PLAY_RECORDING_JOIN_KERNEL_FRAME) {
      throw new Error(
        `Recording joined at kernel frame ${String(joinFrame)}; real-DLL lockstep needs a full-DRLG Single Player recording that joins at frame ${PLAY_RECORDING_JOIN_KERNEL_FRAME}`,
      )
    }
    const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
    console.log(
      `${LOG} real DLL lockstep F${cmp.firstFrame}..F${cmp.lastFrame}: ${cmp.matchingFrames}/${cmp.framesCompared} frames identical (${cmp.oraclePackets} DLL / ${cmp.recordingPackets} recorded S2C packets)`,
    )
    console.log(
      `${LOG} join burst (F2): ${cmp.joinOraclePackets - cmp.joinOraclePacketsMissingFromRecording}/${cmp.joinOraclePackets} DLL packets present in the recording (order=${cmp.joinOracleOrderMatches ? 'exact' : 'MISMATCH'})`,
    )
    if (options.allowDiverged !== true) {
      if (cmp.joinOraclePacketsMissingFromRecording !== 0 || !cmp.joinOracleOrderMatches) {
        const missingSample = cmp.joinOracleMissingPackets.slice(0, 8).join(' | ') || '<none>'
        const orderInfo =
          cmp.joinFirstOrderMismatch === null
            ? 'exact'
            : cmp.joinFirstOrderMismatch.actualHex === null
              ? `suffix shorter than oracle (${cmp.joinFirstOrderMismatch.recordingCount} < ${cmp.joinFirstOrderMismatch.oracleCount})`
              : `suffix mismatch at oracle[${cmp.joinFirstOrderMismatch.oracleIndex}] expected=${cmp.joinFirstOrderMismatch.expectedHex} actual=${cmp.joinFirstOrderMismatch.actualHex}`
        throw new Error(
          `Real DLL F2 join burst diverged: missing=${cmp.joinOraclePacketsMissingFromRecording}/${cmp.joinOraclePackets} (${missingSample}), order=${orderInfo}`,
        )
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
