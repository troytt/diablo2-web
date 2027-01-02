/**
 * Deterministic TS-kernel replay of a `#2037` play recording bundle.
 *
 * Boots a fresh `LocalKernelD2gsAdapter113c` from the bundle's initial `.d2s` + boot parameters,
 * feeds every recorded post-handshake C2S packet at its recorded kernel frame, and compares the
 * regenerated client-side S2C packet stream against the bundle's `.d2cap` record by record.
 * Zero DOM / zero Node dependencies.
 */

import {
  hexToBytes,
  parseD2CapJsonl,
  type D2CapRecord,
  type ItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from './local-kernel-d2gs-adapter-113c.ts'
import {
  PlayRecorder113c,
  exportPlayRecording113c,
  isMultiClientPlayBundle113c,
  playRecordingBase64ToBytes,
  type PlayRecordedInput113c,
  type PlayRecordingBundle113c,
} from './play-recorder-113c.ts'

export interface PlayRecordingReplayOptions113c {
  /** Must be equivalent to the resolver the recorded game ran with (same map assets). */
  readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  readonly tables?: ItemDataTables | undefined
  /** Called immediately before the replay loop starts (e.g. to arm per-frame kernel observers). */
  readonly onBeforeReplay?: ((adapter: LocalKernelD2gsAdapter113c) => void) | undefined
  /** Called once after the join and once after every stepped frame (state inspection hooks). */
  readonly onFrame?: ((adapter: LocalKernelD2gsAdapter113c) => void) | undefined
  /** Called unconditionally in a `finally` block after the replay loop completes or throws. */
  readonly onAfterReplay?: ((adapter: LocalKernelD2gsAdapter113c) => void) | undefined
}

export interface PlayRecordingReplayMismatch113c {
  readonly kind: 's2c-record' | 's2c-count' | 'handshake-inputs' | 'inputs'
  /** Index into the S2C record list (for `s2c-*`) or the input list. */
  readonly index: number
  readonly expected: string
  readonly actual: string
}

export interface PlayRecordingReplayResult113c {
  readonly framesStepped: number
  readonly inputsFed: number
  readonly s2cPacketsExpected: number
  readonly s2cPacketsActual: number
  readonly s2cBytesCompared: number
  /** `null` when the replay reproduced the recording exactly. */
  readonly firstMismatch: PlayRecordingReplayMismatch113c | null
  /** `.d2s` exported from the replayed game at the final frame. */
  readonly finalD2s: Uint8Array
  /** The bundle today's kernel produces for the same save + inputs (used to re-record fixtures). */
  readonly replayed: PlayRecordingBundle113c
}

function gameS2cRecords(d2capText: string): D2CapRecord[] {
  const parsed = parseD2CapJsonl(d2capText)
  if (parsed.header === null) {
    throw new Error('Play recording .d2cap has no d2cap-v1 header')
  }
  const out: D2CapRecord[] = []
  for (let i = 0; i < parsed.records.length; i++) {
    const r = parsed.records[i]!
    if (r.conn === 'game' && r.dir === 's2c') out.push(r)
  }
  return out
}

function describeRecord(r: D2CapRecord | undefined): string {
  return r === undefined ? '<none>' : `t=${r.t} ${r.hex}`
}

function describeInput(r: PlayRecordedInput113c | undefined): string {
  return r === undefined
    ? '<none>'
    : `F${r.frame} q${r.queue}${r.paused === true ? ' paused' : ''} ${r.c2s}`
}

function firstInputMismatch(
  kind: 'handshake-inputs' | 'inputs',
  expected: readonly PlayRecordedInput113c[],
  actual: readonly PlayRecordedInput113c[],
): PlayRecordingReplayMismatch113c | null {
  const n = Math.max(expected.length, actual.length)
  for (let i = 0; i < n; i++) {
    const e = expected[i]
    const a = actual[i]
    if (
      e === undefined ||
      a === undefined ||
      e.frame !== a.frame ||
      e.queue !== a.queue ||
      e.c2s !== a.c2s ||
      (e.paused === true) !== (a.paused === true)
    ) {
      return { kind, index: i, expected: describeInput(e), actual: describeInput(a) }
    }
  }
  return null
}

export function replayPlayRecording113c(
  bundle: PlayRecordingBundle113c,
  options: PlayRecordingReplayOptions113c = {},
): PlayRecordingReplayResult113c {
  if (isMultiClientPlayBundle113c(bundle)) {
    throw new Error(
      `replayPlayRecording113c(${bundle.name}): multi-client bundle (${bundle.scenario.clients?.length ?? 0} clients) requires replayMultiClientPlayRecording113c`,
    )
  }
  const sc = bundle.scenario
  const replayRecorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: sc.charName,
    d2s: playRecordingBase64ToBytes(bundle.d2sBase64),
    difficulty: sc.difficulty,
    mapSeed: sc.seed,
    playersX: sc.playersX,
    playRecorder: replayRecorder,
    ...(options.resolveAreaBootstrap !== undefined
      ? { resolveAreaBootstrap: options.resolveAreaBootstrap }
      : {}),
    ...(options.tables !== undefined ? { tables: options.tables } : {}),
  })

  const clientId = adapter.handle.clientId
  if (sc.oracleSpawnPortal !== undefined) {
    for (const sp of sc.oracleSpawnPortal) {
      adapter.bridge.scheduleOracleSpawnPortal(sp)
    }
  }
  if (sc.oracleSpawnMonster !== undefined) {
    for (const sm of sc.oracleSpawnMonster) {
      adapter.bridge.scheduleOracleSpawnMonster(sm)
    }
  }
  let pausedForInput = false
  const setReplayPaused = (paused: boolean): void => {
    if (paused !== pausedForInput) {
      adapter.setPaused(paused)
      pausedForInput = paused
    }
  }
  const inputs = sc.inputs
  let cursor = 0
  let framesStepped = 0
  const feedDue = (): void => {
    const frame = adapter.bridge.frame
    while (cursor < inputs.length && inputs[cursor]!.frame <= frame) {
      const input = inputs[cursor]!
      if (input.frame < frame) {
        throw new Error(
          `Play recording input[${cursor}] is stamped F${input.frame} but the replay kernel is already at F${frame}`,
        )
      }
      // Mirror the recorded pause state so the replay recorder stamps the same `paused` flag.
      setReplayPaused(input.paused === true)
      if (!adapter.bridge.feedC2SPacket(clientId, hexToBytes(input.c2s))) {
        throw new Error(`Play recording input[${cursor}] (F${input.frame}) was rejected by D2Net`)
      }
      if (input.paused === true) {
        // Recorded while paused: dispatched by the paused tick's frame-less inbound pump.
        adapter.bridge.pumpInboundQueues()
      }
      cursor++
    }
    setReplayPaused(false)
  }
  options.onBeforeReplay?.(adapter)
  try {
    options.onFrame?.(adapter)
    while (adapter.bridge.frame < sc.frames) {
      feedDue()
      const before = adapter.bridge.frame
      adapter.bridge.stepFrame()
      if (adapter.bridge.frame <= before) {
        throw new Error(`Replay kernel frame did not advance past F${before}`)
      }
      framesStepped++
      options.onFrame?.(adapter)
    }
    // Inputs enqueued at the export frame itself were recorded but not yet stepped.
    feedDue()
  } finally {
    options.onAfterReplay?.(adapter)
  }
  if (cursor !== inputs.length) {
    throw new Error(
      `Play recording has ${inputs.length - cursor} inputs stamped after the final frame F${sc.frames}`,
    )
  }

  const replayed = exportPlayRecording113c(adapter, {
    name: bundle.name,
    ...(sc.oracleSpawnPortal !== undefined ? { oracleSpawnPortal: sc.oracleSpawnPortal } : {}),
    ...(sc.oracleSpawnMonster !== undefined ? { oracleSpawnMonster: sc.oracleSpawnMonster } : {}),
  })
  const finalD2s = adapter.exportD2s()

  let firstMismatch: PlayRecordingReplayMismatch113c | null =
    firstInputMismatch('handshake-inputs', sc.handshakeInputs, replayed.scenario.handshakeInputs) ??
    firstInputMismatch('inputs', sc.inputs, replayed.scenario.inputs)

  const expected = gameS2cRecords(bundle.d2cap)
  const actual = gameS2cRecords(replayed.d2cap)
  let bytesCompared = 0
  if (firstMismatch === null) {
    const n = Math.min(expected.length, actual.length)
    for (let i = 0; i < n; i++) {
      const e = expected[i]!
      const a = actual[i]!
      if (e.t !== a.t || e.hex !== a.hex) {
        firstMismatch = {
          kind: 's2c-record',
          index: i,
          expected: describeRecord(e),
          actual: describeRecord(a),
        }
        break
      }
      bytesCompared += e.hex.length >> 1
    }
    if (firstMismatch === null && expected.length !== actual.length) {
      firstMismatch = {
        kind: 's2c-count',
        index: n,
        expected: describeRecord(expected[n]),
        actual: describeRecord(actual[n]),
      }
    }
  }

  return {
    framesStepped,
    inputsFed: cursor,
    s2cPacketsExpected: expected.length,
    s2cPacketsActual: actual.length,
    s2cBytesCompared: bytesCompared,
    firstMismatch,
    finalD2s,
    replayed,
  }
}
