/**
 * `#2107` (`[K9-13]`): Deterministic Multi-Client (`2+` Players) Replay, Oracle Comparison &
 * Scenario Builder for v1.13c real-DLL parity verification.
 *
 * Mirrors `tools/oracle/headless/d2host-113c.c` (`--clients N`, `gameType = 2`, Client 1
 * Frame-2 logon, Client `2..N` mid-game `C2S 0x68 -> C2S 0x6C -> C2S 0x6B` at `joinFrame >= 3`)
 * against `D2gsKernelBridge113c` + `LocalKernelD2gsAdapter113c` and compares EVERY client's full
 * S2C stream (`s2cPreByClient` + `s2cByClient` + `s2cPostByClient`) plus multi-player unit state
 * (`createUnitStateProbe`: `t0`, `t1`, `t3`, `t4`, `gs`, `st`, `dot`, `dmg`) with zero drops.
 */

import { gzipSync } from 'node:zlib'

import {
  bytesToHex,
  formatD2CapEntry,
  formatD2CapHeader,
  hexToBytes,
  parseD2CapJsonl,
  type CharClassId,
  type D2CapRecord,
  type ItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PLAY_RECORDING_EPOCH_ISO_113C,
  PLAY_RECORDING_FORMAT_113C,
  PlayRecorder113c,
  exportPlayRecording113c,
  isMultiClientPlayBundle113c,
  playRecordingBase64ToBytes,
  playRecordingBytesToBase64,
  type PlayRecordedClientSpec113c,
  type PlayRecordedInput113c,
  type PlayRecordingBundle113c,
  type PlayRecordingReplayMismatch113c,
  type PlayRecordingReplayOptions113c,
  type PlayRecordingReplayResult113c,
  type PlayRecordingScenario113c,
} from '../../src/server-host/index.ts'
import {
  stripMatchedStep9LogonPrefix113c,
  type OracleJoinOrderMismatch,
  type OracleLockstepDivergence,
  type OracleLockstepReport,
  type OracleQueue0Input,
} from './import-play-recording.ts'
import {
  iterNdjsonLines,
  type NdjsonLineSource,
} from './lib/ndjson-gzip-lines.ts'
import {
  expandOracle0x3eZeroTailPackets113c,
  normalizeS2cPacket113c,
} from './lib/s2c-normalizer.ts'

const MC_JOIN_DLL_FRAME = 2
const MC_FIRST_LOCKSTEP_FRAME = 3
const MC_INPUT_FRAME_OFFSET = 1
const S2C_PONG_OPCODE = 0x8f

/** `true` iff `bundle` is a multi-client (`2+` players) play recording bundle. */
export function isMultiClientBundle(bundle: PlayRecordingBundle113c): boolean {
  return isMultiClientPlayBundle113c(bundle)
}

/**
 * Compress bytes with deterministic gzip headers (`FLG = 0x00`, `MTIME = 0`, `OS = 0x03` Unix)
 * matching `gzip -n -9` so committed `.dll-trace.ndjson.gz` fixtures carry zero timestamps or
 * filenames.
 */
export function deterministicGzipSync(data: Buffer | Uint8Array): Buffer {
  const gz = gzipSync(data, { level: 9 })
  if (gz.byteLength < 10 || gz[0] !== 0x1f || gz[1] !== 0x8b) {
    throw new Error('deterministicGzipSync: invalid gzip magic header')
  }
  if (gz[3] !== 0x00) {
    throw new Error(
      `deterministicGzipSync: expected gzip FLG=0x00 (no FEXTRA/FNAME/FCOMMENT/FHCRC), got 0x${gz[3]!.toString(16)}`,
    )
  }
  gz[4] = 0x00 // MTIME byte 0
  gz[5] = 0x00 // MTIME byte 1
  gz[6] = 0x00 // MTIME byte 2
  gz[7] = 0x00 // MTIME byte 3
  gz[9] = 0x03 // OS: Unix
  return gz
}

/** Encode a 37-byte `C2S 0x68 GameLogon` packet matching `d2host-113c.c`. */
export function encodeC2s0x68Logon(
  charClass: number,
  charName: string,
  gameToken = 1,
  gameHash = 0xdeadbeef,
): Uint8Array {
  const pkt = new Uint8Array(37)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x68
  dv.setUint32(1, gameHash >>> 0, true)
  dv.setUint16(5, gameToken & 0xffff, true)
  pkt[7] = charClass & 0xff
  dv.setUint32(8, 0x0d, true) // 1.13c dwVersion
  dv.setUint32(12, 0xed5dcc50, true)
  dv.setUint32(16, 0x91a519b6, true)
  pkt[20] = 0 // locale English
  const maxChars = Math.min(15, charName.length)
  for (let i = 0; i < maxChars; i++) {
    pkt[21 + i] = charName.charCodeAt(i) & 0x7f
  }
  return pkt
}

/**
 * Split raw `.d2s` bytes into `<= maxChunk`-byte `C2S 0x6C CS_SAVE_CHUNK` packets matching
 * `D2Game:0x6FCEB0DB -> 0x6FC4AAC0` and `d2host-113c.c`
 * (`[0x6C, u8 nChunkLen, u32 LE nTotalSize, u8 data[nChunkLen]]`, `0 < nTotalSize < 0x2000`;
 * `dwSaveArg178 = 0` is pushed server-side at `0x6FC4AAC7` and never sent on the wire).
 */
export function encodeC2s0x6cSaveChunks(d2sBytes: Uint8Array, maxChunk = 255): Uint8Array[] {
  const total = d2sBytes.byteLength
  if (total === 0 || total >= 0x2000) {
    throw new Error(
      `encodeC2s0x6cSaveChunks: .d2s payload size ${total} is outside valid 1..0x1FFF range (D2Game:0x6FCEB0DB)`,
    )
  }
  const step = Math.max(1, Math.min(255, maxChunk | 0))
  const chunks: Uint8Array[] = []
  for (let off = 0; off < total; off += step) {
    const len = Math.min(step, total - off)
    const pkt = new Uint8Array(6 + len)
    const dv = new DataView(pkt.buffer)
    pkt[0] = 0x6c
    pkt[1] = len & 0xff
    dv.setUint32(2, total >>> 0, true)
    pkt.set(d2sBytes.subarray(off, off + len), 6)
    chunks.push(pkt)
  }
  return chunks
}

export interface MultiClientOracleQueue0Input extends OracleQueue0Input {
  readonly clientId: number
}

/** Queue-0 inputs of a multi-client scenario mapped to real-DLL frames (`frame + 1`). */
export function oracleQueue0InputsForMultiClient(
  sc: PlayRecordingScenario113c,
): MultiClientOracleQueue0Input[] {
  const out: MultiClientOracleQueue0Input[] = []
  for (const i of sc.inputs) {
    if (i.queue !== 0) continue
    if (i.paused === true) {
      throw new Error(
        `Multi-client Queue-0 input ${i.c2s} at F${i.frame} was recorded while paused; unsupported`,
      )
    }
    const frame = i.frame + MC_INPUT_FRAME_OFFSET
    if (frame > sc.frames) continue
    out.push({
      frame,
      clientId: i.clientId ?? 1,
      c2s: i.c2s.toLowerCase(),
    })
  }
  return out
}

/** Build the multi-client Oracle scenario JSON consumed by `tools/oracle/run-headless-oracle.sh`. */
export function buildMultiClientOracleScenarioJson(
  bundle: PlayRecordingBundle113c,
  name: string,
  savePathsByClient: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const sc = bundle.scenario
  const clients = sc.clients
  if (!Array.isArray(clients) || clients.length < 2) {
    throw new Error(`buildMultiClientOracleScenarioJson(${name}): scenario has < 2 clients`)
  }
  const c1Save = savePathsByClient['1'] ?? clients.find((c) => c.clientId === 1)?.save
  if (!c1Save) {
    throw new Error(`buildMultiClientOracleScenarioJson(${name}): missing save path for client 1`)
  }
  const queue0 = oracleQueue0InputsForMultiClient(sc)
  return {
    name,
    description: sc.description,
    source: 'play-recording',
    seed: sc.seed,
    save: c1Save,
    difficulty: sc.difficulty,
    playersX: sc.playersX,
    areaId: sc.areaId,
    charClass: sc.charClass,
    charName: sc.charName,
    frames: sc.frames,
    oracleS2cOutOfFrame: true,
    oracleSnapshot: [2],
    clients: clients.map((cl) => ({
      clientId: cl.clientId,
      joinFrame: cl.joinFrame,
      charName: cl.charName,
      charClass: cl.charClass,
      save: savePathsByClient[String(cl.clientId)] ?? cl.save,
    })),
    ...(queue0.length > 0 ? { oracleQueue0: queue0 } : {}),
    inputs: sc.inputs
      .filter((i) => i.queue === 1)
      .map((i) => ({
        frame: i.frame + MC_INPUT_FRAME_OFFSET,
        clientId: i.clientId ?? 1,
        c2s: i.c2s,
        ...(i.paused === true ? { paused: true } : {}),
      })),
  }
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

export function formatHeadlessClientD2cap(
  name: string,
  charName: string,
  records: readonly { readonly frame: number; readonly bytes: Uint8Array }[],
): string {
  const lines: string[] = [
    formatD2CapHeader({
      format: 'd2cap-v1',
      createdAt: PLAY_RECORDING_EPOCH_ISO_113C,
      server: 'local-d2kern-113c',
      character: charName,
      scenario: name,
    }),
  ]
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]!
    lines.push(
      formatD2CapEntry({
        t: 1000 + rec.frame * 40,
        conn: 'game',
        dir: 's2c',
        raw: rec.bytes,
      }),
    )
  }
  return lines.join('\n') + '\n'
}

/**
 * Deterministically replay a multi-client (`2+` players) `PlayRecordingBundle113c` on a fresh
 * `LocalKernelD2gsAdapter113c` (`gameType = 2`) and verify every client's S2C stream
 * byte-for-byte against `bundle.d2capByClient` (and `bundle.d2cap` for Client 1).
 */
export function replayMultiClientPlayRecording113c(
  bundle: PlayRecordingBundle113c,
  options: PlayRecordingReplayOptions113c = {},
): PlayRecordingReplayResult113c {
  const sc = bundle.scenario
  const clients = sc.clients
  if (!Array.isArray(clients) || clients.length < 2) {
    throw new Error(
      `replayMultiClientPlayRecording113c(${bundle.name}): expected scenario.clients.length >= 2`,
    )
  }
  const sortedClients = [...clients].sort((a, b) => a.clientId - b.clientId)
  const c1Spec = sortedClients.find((c) => c.clientId === 1)
  if (c1Spec !== undefined && c1Spec.d2sBase64 !== undefined && c1Spec.d2sBase64 !== bundle.d2sBase64) {
    throw new Error(
      `replayMultiClientPlayRecording113c(${bundle.name}): clients[clientId=1].d2sBase64 does not match bundle.d2sBase64`,
    )
  }
  if (
    bundle.d2capByClient !== undefined &&
    bundle.d2capByClient['1'] !== undefined &&
    bundle.d2capByClient['1'] !== bundle.d2cap
  ) {
    throw new Error(
      `replayMultiClientPlayRecording113c(${bundle.name}): d2capByClient['1'] does not match bundle.d2cap`,
    )
  }
  const extraClients = sortedClients
    .filter((c) => c.clientId > 1)
    .sort((a, b) => a.joinFrame - b.joinFrame || a.clientId - b.clientId)

  const replayRecorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: sc.charName,
    d2s: playRecordingBase64ToBytes(bundle.d2sBase64),
    difficulty: sc.difficulty,
    gameType: sc.gameType ?? 2,
    mapSeed: sc.seed,
    playersX: sc.playersX,
    playRecorder: replayRecorder,
    ...(options.resolveAreaBootstrap !== undefined
      ? { resolveAreaBootstrap: options.resolveAreaBootstrap }
      : {}),
    ...(options.tables !== undefined ? { tables: options.tables } : {}),
  })

  const extraS2cByClient = new Map<number, Array<{ readonly frame: number; readonly bytes: Uint8Array }>>()
  for (const cl of extraClients) {
    extraS2cByClient.set(cl.clientId, [])
  }
  const unsubS2c = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.queue !== 1) return
    const bucket = extraS2cByClient.get(pkt.clientId)
    if (bucket !== undefined) {
      bucket.push({ frame: pkt.frame, bytes: pkt.bytes.slice() })
    }
  })

  const joinedClientIds = new Set<number>([adapter.handle.clientId])
  let extraJoinCursor = 0
  const inputs = sc.inputs
  let cursor = 0
  let framesStepped = 0

  const joinClientsForNextFrame = (nextFrame: number): void => {
    while (
      extraJoinCursor < extraClients.length &&
      extraClients[extraJoinCursor]!.joinFrame <= nextFrame
    ) {
      const cl = extraClients[extraJoinCursor]!
      if (cl.joinFrame < nextFrame) {
        throw new Error(
          `Multi-client replay clientId=${cl.clientId} joinFrame=${cl.joinFrame} is behind nextFrame=${nextFrame}`,
        )
      }
      adapter.bridge.registerHeadlessClient(cl.clientId, {
        defaultCharName: cl.charName,
        defaultCharClass: cl.charClass as CharClassId,
        wireFormat: 'uncompressed',
        deferJoinTick: true,
        logonComplete: true,
      })
      const logonPkt = encodeC2s0x68Logon(cl.charClass, cl.charName, 1, sc.seed)
      if (!adapter.bridge.feedC2SPacket(cl.clientId, logonPkt)) {
        throw new Error(`Multi-client replay failed to enqueue 0x68 for client ${cl.clientId}`)
      }
      const saveChunks = encodeC2s0x6cSaveChunks(playRecordingBase64ToBytes(cl.d2sBase64))
      for (const chunk of saveChunks) {
        if (!adapter.bridge.feedC2SPacket(cl.clientId, chunk)) {
          throw new Error(`Multi-client replay failed to enqueue 0x6C for client ${cl.clientId}`)
        }
      }
      if (!adapter.bridge.feedC2SPacket(cl.clientId, new Uint8Array([0x6b]))) {
        throw new Error(`Multi-client replay failed to enqueue 0x6B for client ${cl.clientId}`)
      }
      joinedClientIds.add(cl.clientId)
      extraJoinCursor++
    }
  }

  const feedDue = (): void => {
    const frame = adapter.bridge.frame
    while (cursor < inputs.length && inputs[cursor]!.frame <= frame) {
      const input = inputs[cursor]!
      if (input.frame < frame) {
        throw new Error(
          `Multi-client replay input[${cursor}] is stamped F${input.frame} but kernel is at F${frame}`,
        )
      }
      if (input.paused === true) {
        throw new Error(
          `Multi-client replay input[${cursor}] at F${input.frame} sets paused=true (multiplayer games cannot pause)`,
        )
      }
      const cid = input.clientId ?? 1
      if (!joinedClientIds.has(cid)) {
        throw new Error(
          `Multi-client replay input[${cursor}] at F${input.frame} targets clientId=${cid} before join`,
        )
      }
      if (!adapter.bridge.feedC2SPacket(cid, hexToBytes(input.c2s))) {
        throw new Error(
          `Multi-client replay input[${cursor}] (F${input.frame}, cid=${cid}) was rejected by D2Net`,
        )
      }
      cursor++
    }
  }

  options.onBeforeReplay?.(adapter)
  try {
    options.onFrame?.(adapter)
    while (adapter.bridge.frame < sc.frames) {
      const nextFrame = adapter.bridge.frame + 1
      joinClientsForNextFrame(nextFrame)
      feedDue()
      const before = adapter.bridge.frame
      adapter.bridge.stepFrame()
      if (adapter.bridge.frame <= before) {
        throw new Error(`Multi-client replay kernel frame did not advance past F${before}`)
      }
      framesStepped++
      options.onFrame?.(adapter)
    }
    feedDue()
  } finally {
    unsubS2c()
    options.onAfterReplay?.(adapter)
  }

  if (extraJoinCursor !== extraClients.length) {
    throw new Error(
      `Multi-client replay has ${extraClients.length - extraJoinCursor} clients with joinFrame > F${sc.frames}`,
    )
  }
  if (cursor !== inputs.length) {
    throw new Error(
      `Multi-client replay has ${inputs.length - cursor} inputs stamped after F${sc.frames}`,
    )
  }

  const c1Export = exportPlayRecording113c(adapter, { name: bundle.name })
  const finalD2s = adapter.exportD2s()
  const actualD2capByClient: Record<string, string> = {
    '1': c1Export.d2cap,
  }
  for (const cl of extraClients) {
    actualD2capByClient[String(cl.clientId)] = formatHeadlessClientD2cap(
      bundle.name,
      cl.charName,
      extraS2cByClient.get(cl.clientId) ?? [],
    )
  }

  const replayed: PlayRecordingBundle113c = {
    format: PLAY_RECORDING_FORMAT_113C,
    name: bundle.name,
    scenario: bundle.scenario,
    d2sBase64: bundle.d2sBase64,
    d2cap: c1Export.d2cap,
    d2capByClient: actualD2capByClient,
  }

  let firstMismatch: PlayRecordingReplayMismatch113c | null = null
  let totalExpected = 0
  let totalActual = 0
  let bytesCompared = 0

  const expectedMap: Readonly<Record<string, string>> = bundle.d2capByClient ?? {
    '1': bundle.d2cap,
  }
  for (const cl of sortedClients) {
    const key = String(cl.clientId)
    const expectedText = key === '1' ? (expectedMap['1'] ?? bundle.d2cap) : expectedMap[key]
    const actualText = actualD2capByClient[key]!
    const expected = expectedText !== undefined ? gameS2cRecords(expectedText) : []
    const actual = gameS2cRecords(actualText)
    totalExpected += expected.length
    totalActual += actual.length
    if (firstMismatch === null) {
      const n = Math.min(expected.length, actual.length)
      for (let i = 0; i < n; i++) {
        const e = expected[i]!
        const a = actual[i]!
        if (e.t !== a.t || e.hex !== a.hex) {
          firstMismatch = {
            kind: 's2c-record',
            index: i,
            expected: `cid=${key} t=${e.t} ${e.hex}`,
            actual: `cid=${key} t=${a.t} ${a.hex}`,
          }
          break
        }
        bytesCompared += e.hex.length >> 1
      }
      if (firstMismatch === null && expected.length !== actual.length) {
        const e = expected[n]
        const a = actual[n]
        firstMismatch = {
          kind: 's2c-count',
          index: n,
          expected: e === undefined ? `cid=${key} <none>` : `cid=${key} t=${e.t} ${e.hex}`,
          actual: a === undefined ? `cid=${key} <none>` : `cid=${key} t=${a.t} ${a.hex}`,
        }
      }
    }
  }

  return {
    framesStepped,
    inputsFed: cursor,
    s2cPacketsExpected: totalExpected,
    s2cPacketsActual: totalActual,
    s2cBytesCompared: bytesCompared,
    firstMismatch,
    finalD2s,
    replayed,
  }
}

function isGoldSetAttribute(hex: string): boolean {
  const lower = hex.toLowerCase()
  const op = lower.slice(0, 2)
  return (op === '1d' || op === '1e' || op === '1f') && lower.slice(2, 4) === '0e'
}

function isJoinSyncVitalsPacket(hex: string): boolean {
  const op = hex.slice(0, 2).toLowerCase()
  return op === '95' || op === '18' || op === '96'
}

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
      error: `${side}: expected exactly 1 join vitals packet (0x95 / 0x18 / 0x96), found ${vitals.length}`,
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

function parseD2capS2cByFrame(d2capText: string): Map<number, string[]> {
  const out = new Map<number, string[]>()
  const cap = parseD2CapJsonl(d2capText)
  for (const r of cap.records) {
    if (r.conn !== 'game' || r.dir !== 's2c') continue
    const k = (r.t - 1000) / 40
    if (!Number.isInteger(k) || k < 0) {
      throw new Error(`.d2cap S2C record has a non-frame timestamp t=${r.t}`)
    }
    const list = out.get(k)
    if (list === undefined) out.set(k, [r.hex])
    else list.push(r.hex)
  }
  return out
}

export interface ClientLockstepReport {
  readonly clientId: number
  readonly joinFrame: number
  readonly oraclePackets: number
  readonly recordingPackets: number
  readonly outOfFrameOraclePackets: number
  readonly joinOraclePackets: number
  readonly joinOraclePacketsMissingFromRecording: number
  readonly joinOracleMissingPackets: readonly string[]
  readonly joinOracleOrderMatches: boolean
  readonly joinFirstOrderMismatch: OracleJoinOrderMismatch | null
  readonly joinHandshakePongs: number
  readonly joinHandshakePongIsLast: boolean
  readonly joinPreOraclePackets: number
  readonly joinPreRecordingPackets: number
  readonly joinPreMatches: boolean
  readonly joinPreMismatch: string | null
  readonly joinSyncOraclePackets: readonly string[]
  readonly joinSyncRecordingPackets: readonly string[]
  readonly joinSyncMatches: boolean
  readonly joinSyncMismatch: string | null
  readonly firstDivergence: OracleLockstepDivergence | null
}

export interface MultiClientOracleLockstepReport extends OracleLockstepReport {
  readonly clients: number
  readonly firstDivergenceClientId: number | null
  readonly byClient: Readonly<Record<string, ClientLockstepReport>>
}

export interface CompareMultiClientOracleOptions {
  readonly expectedQueue0?: readonly OracleQueue0Input[] | undefined
}

/**
 * Compare a multi-client (`clients >= 2`, `"s2cOutOfFrame": true`) real 1.13c DLL trace against
 * every client's recorded `.d2cap` stream.
 *
 * Per-client rules:
 * - Client `1` (`joinFrame = 2`): exact `#2098` Frame-2 join-burst suffix + `0x6FCEC030` join
 *   sync + 1 logon pong, and 100% strict zero-drop `[...pre, ...inFrame, ...post]` on `F3..lastFrame`
 *   (including every other client's join frame).
 * - Client `k >= 2` (`joinFrame = J >= 3`):
 *   - `frame < J`: both oracle and TS recording must be empty (`[]`).
 *   - `frame === J`: exact contiguous suffix equality for `inFrame + post`, exact `0x6FCEC030`
 *     join sync group match inside `pre`, and `0` logon pongs (headless join).
 *   - `frame > J`: 100% strict zero-drop `[...pre, ...inFrame, ...post]` equality.
 */
export function compareMultiClientOracleWithRecording(
  oracleNdjson: NdjsonLineSource,
  d2capByClientOrBundle: PlayRecordingBundle113c | Readonly<Record<string, string>>,
  scenario: PlayRecordingScenario113c,
  options: CompareMultiClientOracleOptions = {},
): MultiClientOracleLockstepReport {
  const clients = scenario.clients
  if (!Array.isArray(clients) || clients.length < 2) {
    throw new Error('compareMultiClientOracleWithRecording requires scenario.clients.length >= 2')
  }
  const sortedClients = [...clients].sort((a, b) => a.clientId - b.clientId)
  const isBundleArg = (
    v: PlayRecordingBundle113c | Readonly<Record<string, string>>,
  ): v is PlayRecordingBundle113c =>
    typeof v.format === 'string' && typeof v.d2cap === 'string' && 'scenario' in v
  if (
    isBundleArg(d2capByClientOrBundle) &&
    d2capByClientOrBundle.d2capByClient !== undefined &&
    d2capByClientOrBundle.d2capByClient['1'] !== undefined &&
    d2capByClientOrBundle.d2capByClient['1'] !== d2capByClientOrBundle.d2cap
  ) {
    throw new Error(
      `compareMultiClientOracleWithRecording(${d2capByClientOrBundle.name}): d2capByClient['1'] does not match bundle.d2cap`,
    )
  }
  const d2capMap: Readonly<Record<string, string>> = isBundleArg(d2capByClientOrBundle)
    ? (d2capByClientOrBundle.d2capByClient ?? { '1': d2capByClientOrBundle.d2cap })
    : d2capByClientOrBundle

  const lineIter = iterNdjsonLines(oracleNdjson)
  const firstLine = lineIter.next()
  const headerLine = firstLine.done ? '' : firstLine.value.trim()
  const parsedHeader =
    headerLine.length > 0
      ? (JSON.parse(headerLine) as { s2cOutOfFrame?: unknown; clients?: unknown })
      : {}
  const s2cOutOfFrame = parsedHeader.s2cOutOfFrame === true
  if (!s2cOutOfFrame) {
    throw new Error(
      'Multi-client real DLL trace lacks "s2cOutOfFrame": true and cannot be compared',
    )
  }
  if (parsedHeader.clients !== sortedClients.length) {
    throw new Error(
      `Multi-client real DLL trace header clients=${String(parsedHeader.clients)} does not match scenario clients=${sortedClients.length}`,
    )
  }

  type ClientRowBuckets = {
    readonly pre: readonly string[]
    readonly inFrame: readonly string[]
    readonly post: readonly string[]
  }
  const oracleByFrame = new Map<number, Map<number, ClientRowBuckets>>()
  const queue0Inputs: Array<OracleQueue0Input & { readonly clientId?: number | undefined }> = []

  const extractBucket = (obj: unknown, key: string): readonly string[] => {
    if (typeof obj !== 'object' || obj === null) return []
    const arr = (obj as Record<string, unknown>)[key]
    if (arr === undefined) return []
    if (!Array.isArray(arr) || arr.some((h) => typeof h !== 'string')) {
      throw new Error(`Multi-client real DLL trace has malformed S2C bucket for clientId=${key}`)
    }
    return arr as string[]
  }
  const knownClientKeys = new Set(sortedClients.map((c) => String(c.clientId)))
  const validateClientMap = (obj: unknown, field: string, frame: number, required: boolean): void => {
    if (obj === undefined) {
      if (required) {
        throw new Error(`Multi-client real DLL trace frame ${frame} is missing required "${field}"`)
      }
      return
    }
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
      throw new Error(`Multi-client real DLL trace frame ${frame} has malformed "${field}" map`)
    }
    for (const k of Object.keys(obj as Record<string, unknown>)) {
      if (!knownClientKeys.has(k)) {
        throw new Error(
          `Multi-client real DLL trace frame ${frame} "${field}" contains unexpected client key "${k}"`,
        )
      }
    }
  }

  for (const rawLine of lineIter) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const row = JSON.parse(line) as {
      frame: number
      s2cPreByClient?: unknown
      s2cByClient?: unknown
      s2cPostByClient?: unknown
      s2cOverflow?: unknown
      q0?: unknown
    }
    if (row.s2cOverflow !== undefined) {
      throw new Error(
        `Multi-client real DLL trace frame ${row.frame} carries "s2cOverflow": trace is incomplete`,
      )
    }
    validateClientMap(row.s2cPreByClient, 's2cPreByClient', row.frame, false)
    validateClientMap(row.s2cByClient, 's2cByClient', row.frame, row.frame >= MC_JOIN_DLL_FRAME)
    validateClientMap(row.s2cPostByClient, 's2cPostByClient', row.frame, false)
    const perClient = new Map<number, ClientRowBuckets>()
    for (const cl of sortedClients) {
      const k = String(cl.clientId)
      perClient.set(cl.clientId, {
        pre: extractBucket(row.s2cPreByClient, k),
        inFrame: extractBucket(row.s2cByClient, k),
        post: extractBucket(row.s2cPostByClient, k),
      })
    }
    oracleByFrame.set(row.frame, perClient)
    if (row.q0 !== undefined) {
      if (!Array.isArray(row.q0)) {
        throw new Error(`Multi-client real DLL trace frame ${row.frame} has a malformed "q0" log`)
      }
      for (const entry of row.q0 as unknown[]) {
        if (typeof entry === 'string') {
          queue0Inputs.push({ frame: row.frame, c2s: entry.toLowerCase() })
        } else if (
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'number' &&
          typeof entry[1] === 'string'
        ) {
          queue0Inputs.push({ frame: row.frame, clientId: entry[0], c2s: entry[1].toLowerCase() })
        } else {
          throw new Error(`Multi-client real DLL trace frame ${row.frame} has a malformed "q0" entry`)
        }
      }
    }
  }

  const recordingByClient = new Map<number, Map<number, string[]>>()
  for (const cl of sortedClients) {
    const k = String(cl.clientId)
    const text = d2capMap[k]
    if (text === undefined) {
      throw new Error(`Multi-client recording bundle is missing d2capByClient[${JSON.stringify(k)}]`)
    }
    recordingByClient.set(cl.clientId, parseD2capS2cByFrame(text))
  }

  const firstFrame = MC_FIRST_LOCKSTEP_FRAME
  const lastFrame = scenario.frames
  const isPong = (hex: string): boolean => Number.parseInt(hex.slice(0, 2), 16) === S2C_PONG_OPCODE

  // Track voluntary mid-game `C2S 0x69` (`LeaveGame`) frames per client (`queue === 0`, `c2s === '69'`).
  // Per `kb/network/d2game-nonrealm-leavegame-0x69-6fc4dc70-113c.md`, `D2Game:0x6FC4DD3B` flushes
  // `pClient` (`0x05`, `0x06`) to `D2Net.#10002` BEFORE calling `0x6FC6B7F0` teardown; any subsequent
  // `0x6FCAA3E0` calls targeting the already-unlinked `pRemoved` (e.g. `PARTY_LeaveParty` `0x75`/`0x8D`)
  // are freed without flushing at `0x6FC6BC50` and never transmitted over `D2Net.#10002`.
  const leaveFrameByCid = new Map<number, number>()
  for (const inp of scenario.inputs) {
    if (inp.queue === 0 && inp.c2s.toLowerCase() === '69') {
      const cid = inp.clientId ?? 1
      const dllFrame = inp.frame + MC_INPUT_FRAME_OFFSET
      if (dllFrame <= lastFrame && !leaveFrameByCid.has(cid)) {
        leaveFrameByCid.set(cid, dllFrame)
      }
    }
  }

  const perClientStats = new Map<
    number,
    {
      oraclePackets: number
      recordingPackets: number
      outOfFrameOraclePackets: number
      joinOraclePackets: number
      joinOracleMissingPackets: string[]
      joinFirstOrderMismatch: OracleJoinOrderMismatch | null
      joinHandshakePongs: number
      joinHandshakePongIsLast: boolean
      joinPreOraclePackets: number
      joinPreRecordingPackets: number
      joinPreMismatch: string | null
      joinSyncOraclePackets: readonly string[]
      joinSyncRecordingPackets: readonly string[]
      joinSyncMismatch: string | null
      firstDivergence: OracleLockstepDivergence | null
    }
  >()

  // Evaluate each client's join frame (`2` for Client 1, `joinFrame >= 3` for Client 2..N).
  for (const cl of sortedClients) {
    const cid = cl.clientId
    const jf = cl.joinFrame
    const frameMap = oracleByFrame.get(jf)
    const joinRow = frameMap?.get(cid)
    const rawJoinOracle = joinRow === undefined ? [] : [...joinRow.inFrame, ...joinRow.post]
    const joinOracle = expandOracle0x3eZeroTailPackets113c(
      rawJoinOracle.map(normalizeS2cPacket113c),
    )
    const fullJoinRec = recordingByClient.get(cid)!.get(jf) ?? []
    const joinHandshakePongs = fullJoinRec.filter(isPong).length
    const joinHandshakePongIsLast =
      fullJoinRec.length > 0 && isPong(fullJoinRec[fullJoinRec.length - 1]!)
    // Only Client 1 uses `D2gsSession` (which sends the logon ping `0x6D -> 0x8F`).
    const rawJoinRec =
      cid === 1
        ? fullJoinRec.filter((hex) => !isPong(hex))
        : [...fullJoinRec]
    const joinRec = expandOracle0x3eZeroTailPackets113c(rawJoinRec.map(normalizeS2cPacket113c))

    const pool = new Map<string, number>()
    for (const hex of joinRec) {
      pool.set(hex, (pool.get(hex) ?? 0) + 1)
    }
    const missing: string[] = []
    for (const hex of joinOracle) {
      const left = pool.get(hex) ?? 0
      if (left > 0) pool.set(hex, left - 1)
      else missing.push(hex)
    }

    const suffixStart = joinRec.length - joinOracle.length
    let firstOrderMismatch: OracleJoinOrderMismatch | null = null
    if (suffixStart < 0) {
      firstOrderMismatch = {
        oracleIndex: 0,
        expectedHex: joinOracle[0]!,
        actualHex: null,
        recordingCount: joinRec.length,
        oracleCount: joinOracle.length,
      }
    } else {
      for (let i = 0; i < joinOracle.length; i++) {
        const expectedHex = joinOracle[i]!
        const actualHex = joinRec[suffixStart + i]!
        if (actualHex !== expectedHex) {
          firstOrderMismatch = {
            oracleIndex: i,
            expectedHex,
            actualHex,
            recordingCount: joinRec.length,
            oracleCount: joinOracle.length,
          }
          break
        }
      }
    }

    const joinPre =
      joinRow === undefined
        ? []
        : expandOracle0x3eZeroTailPackets113c(joinRow.pre.map(normalizeS2cPacket113c))
    const rawTsPre = suffixStart >= 0 ? joinRec.slice(0, suffixStart) : []
    // Client 1 strips ONLY a matched 4-packet Step-9 logon prefix `[AF, 01, 00, 02]` (because
    // `d2host-113c-oof.exe` runs Client 1 Step 9 in `S2C_PHASE_OFF`). Client 2..N uses 0-strip
    // exact equality against `s2cPreByClient[cid]` (which includes `[01, 00, 02]`).
    const tsPre = cid === 1 ? stripMatchedStep9LogonPrefix113c(rawTsPre) : rawTsPre
    const joinPreMismatch =
      suffixStart < 0
        ? `cid=${cid} F${jf} recording stream is shorter than oracle suffix (${joinRec.length} < ${joinOracle.length})`
        : compareJoinPreSequence(joinPre, tsPre, `cid=${cid} F${jf} s2cPre`)
    const dllGroup = extractJoinSyncGroup(joinPre, `real DLL cid=${cid} F${jf} s2cPre`)
    const tsGroup = extractJoinSyncGroup(tsPre, `recording cid=${cid} F${jf} prefix`)
    let joinSyncMismatch: string | null = null
    if (dllGroup.error !== null) joinSyncMismatch = dllGroup.error
    else if (tsGroup.error !== null) joinSyncMismatch = tsGroup.error
    else if (
      dllGroup.group.length !== tsGroup.group.length ||
      dllGroup.group.some((hex, i) => hex !== tsGroup.group[i])
    ) {
      joinSyncMismatch = `cid=${cid} F${jf} join sync group differs: real DLL [${dllGroup.group.join(' | ')}] vs recording [${tsGroup.group.join(' | ')}]`
    }

    let firstDivOnJoin: OracleLockstepDivergence | null = null
    if (
      cid > 1 &&
      (missing.length > 0 ||
        firstOrderMismatch !== null ||
        joinPreMismatch !== null ||
        joinSyncMismatch !== null)
    ) {
      firstDivOnJoin = {
        frame: jf,
        oracle: [...joinPre, ...joinOracle],
        recording:
          suffixStart >= 0
            ? [...tsPre, ...joinRec.slice(suffixStart)]
            : [...joinRec],
      }
    }

    perClientStats.set(cid, {
      oraclePackets: 0,
      recordingPackets: 0,
      outOfFrameOraclePackets:
        cid > 1 && joinRow !== undefined ? joinRow.post.length + joinPre.length : 0,
      joinOraclePackets: joinOracle.length,
      joinOracleMissingPackets: missing,
      joinFirstOrderMismatch: firstOrderMismatch,
      joinHandshakePongs,
      joinHandshakePongIsLast,
      joinPreOraclePackets: joinPre.length,
      joinPreRecordingPackets: tsPre.length,
      joinPreMismatch,
      joinSyncOraclePackets: dllGroup.group,
      joinSyncRecordingPackets: tsGroup.group,
      joinSyncMismatch,
      firstDivergence: firstDivOnJoin,
    })
  }

  let matchingFrames = 0
  let totalOraclePackets = 0
  let totalRecordingPackets = 0
  let totalOutOfFrameOraclePackets = 0
  let firstDivergence: OracleLockstepDivergence | null = null
  let firstDivergenceClientId: number | null = null

  for (let f = firstFrame; f <= lastFrame; f++) {
    const frameMap = oracleByFrame.get(f)
    if (frameMap === undefined) {
      throw new Error(`Multi-client real DLL trace has no frame ${f} (trace ends early)`)
    }
    let allClientsMatchFrame = true
    for (const cl of sortedClients) {
      const cid = cl.clientId
      const stats = perClientStats.get(cid)!
      const row = frameMap.get(cid)!
      if (cid > 1 && f === cl.joinFrame) {
        // Already checked via join-frame full `s2cPre` + exact suffix + join sync group above.
        // Account symmetrically for the full join burst (`s2cPre` + `s2c` + `s2cPost`) on both
        // `byClient[cid]` and aggregate totals so `oraclePackets === recordingPackets` whenever
        // zero divergence holds.
        const joinOk =
          stats.joinOracleMissingPackets.length === 0 &&
          stats.joinFirstOrderMismatch === null &&
          stats.joinPreMismatch === null &&
          stats.joinSyncMismatch === null &&
          stats.joinHandshakePongs === 0
        const comparedOracle = stats.joinOraclePackets + stats.joinPreOraclePackets
        const comparedRecording =
          stats.joinOraclePackets -
          stats.joinOracleMissingPackets.length +
          stats.joinPreRecordingPackets
        stats.oraclePackets += comparedOracle
        stats.recordingPackets += comparedRecording
        totalOraclePackets += comparedOracle
        totalRecordingPackets += comparedRecording
        totalOutOfFrameOraclePackets += stats.outOfFrameOraclePackets
        if (!joinOk) {
          allClientsMatchFrame = false
          if (firstDivergence === null) {
            firstDivergence = stats.firstDivergence ?? {
              frame: f,
              oracle: [...stats.joinSyncOraclePackets],
              recording: [...stats.joinSyncRecordingPackets],
            }
            firstDivergenceClientId = cid
          }
        }
        continue
      }

      let effectivePre = row.pre
      const leaveFrame = leaveFrameByCid.get(cid)
      if (leaveFrame !== undefined && f === leaveFrame) {
        const idx06 = row.pre.findIndex((hex) => hex.toLowerCase() === '06')
        if (idx06 >= 0) {
          effectivePre = row.pre.slice(0, idx06 + 1)
        }
      }
      const rawOracle = [...effectivePre, ...row.inFrame, ...row.post]
      const o = expandOracle0x3eZeroTailPackets113c(rawOracle.map(normalizeS2cPacket113c))
      const c = expandOracle0x3eZeroTailPackets113c(
        (recordingByClient.get(cid)!.get(f) ?? []).map(normalizeS2cPacket113c),
      )
      const oofCount = effectivePre.length + row.post.length
      stats.oraclePackets += o.length
      stats.recordingPackets += c.length
      stats.outOfFrameOraclePackets += oofCount
      totalOraclePackets += o.length
      totalRecordingPackets += c.length
      totalOutOfFrameOraclePackets += oofCount

      const preJoinViolation = cid > 1 && f < cl.joinFrame && (o.length > 0 || c.length > 0)
      const postLeaveViolation =
        leaveFrame !== undefined && f > leaveFrame && (o.length > 0 || c.length > 0)
      const matches =
        !preJoinViolation &&
        !postLeaveViolation &&
        o.length === c.length &&
        o.every((hex, i) => hex === c[i])
      if (!matches) {
        allClientsMatchFrame = false
        if (stats.firstDivergence === null) {
          stats.firstDivergence = { frame: f, oracle: o, recording: c }
        }
        if (firstDivergence === null) {
          firstDivergence = { frame: f, oracle: o, recording: c }
          firstDivergenceClientId = cid
        }
      }
    }
    if (allClientsMatchFrame) {
      matchingFrames++
    }
  }

  // Aggregate per-client reports into top-level OracleLockstepReport (strictly fail-closed).
  const byClient: Record<string, ClientLockstepReport> = {}
  let totalJoinOraclePackets = 0
  const allJoinMissing: string[] = []
  let allJoinOrderMatches = true
  let firstOrderMismatch: OracleJoinOrderMismatch | null = null
  let totalJoinPreOraclePackets = 0
  let totalJoinPreRecordingPackets = 0
  let firstJoinPreMismatch: string | null = null
  const allJoinSyncOracle: string[] = []
  const allJoinSyncRecording: string[] = []
  let firstJoinSyncMismatch: string | null = null
  let unexpectedHeadlessPong = false

  for (const cl of sortedClients) {
    const cid = cl.clientId
    const s = perClientStats.get(cid)!
    const orderMatches = s.joinFirstOrderMismatch === null
    const preMatches = s.joinPreMismatch === null
    const syncMatches = s.joinSyncMismatch === null
    byClient[String(cid)] = {
      clientId: cid,
      joinFrame: cl.joinFrame,
      oraclePackets: s.oraclePackets,
      recordingPackets: s.recordingPackets,
      outOfFrameOraclePackets: s.outOfFrameOraclePackets,
      joinOraclePackets: s.joinOraclePackets,
      joinOraclePacketsMissingFromRecording: s.joinOracleMissingPackets.length,
      joinOracleMissingPackets: s.joinOracleMissingPackets,
      joinOracleOrderMatches: orderMatches,
      joinFirstOrderMismatch: s.joinFirstOrderMismatch,
      joinHandshakePongs: s.joinHandshakePongs,
      joinHandshakePongIsLast: s.joinHandshakePongIsLast,
      joinPreOraclePackets: s.joinPreOraclePackets,
      joinPreRecordingPackets: s.joinPreRecordingPackets,
      joinPreMatches: preMatches,
      joinPreMismatch: s.joinPreMismatch,
      joinSyncOraclePackets: s.joinSyncOraclePackets,
      joinSyncRecordingPackets: s.joinSyncRecordingPackets,
      joinSyncMatches: syncMatches,
      joinSyncMismatch: s.joinSyncMismatch,
      firstDivergence: s.firstDivergence,
    }
    totalJoinOraclePackets += s.joinOraclePackets
    allJoinMissing.push(...s.joinOracleMissingPackets)
    if (!orderMatches) {
      allJoinOrderMatches = false
      if (firstOrderMismatch === null) firstOrderMismatch = s.joinFirstOrderMismatch
    }
    totalJoinPreOraclePackets += s.joinPreOraclePackets
    totalJoinPreRecordingPackets += s.joinPreRecordingPackets
    if (!preMatches && firstJoinPreMismatch === null) {
      firstJoinPreMismatch = s.joinPreMismatch
    }
    allJoinSyncOracle.push(...s.joinSyncOraclePackets)
    allJoinSyncRecording.push(...s.joinSyncRecordingPackets)
    if (!syncMatches && firstJoinSyncMismatch === null) {
      firstJoinSyncMismatch = s.joinSyncMismatch
    }
    if (cid > 1 && s.joinHandshakePongs !== 0) {
      unexpectedHeadlessPong = true
    }
  }

  const c1Stats = perClientStats.get(1)!
  let queue0InputsMatchScenario: boolean | null = null
  if (options.expectedQueue0 !== undefined) {
    const expected = options.expectedQueue0 as readonly (OracleQueue0Input & {
      readonly clientId?: number | undefined
    })[]
    queue0InputsMatchScenario =
      expected.length === queue0Inputs.length &&
      expected.every((e, i) => {
        const actual = queue0Inputs[i]! as OracleQueue0Input & {
          readonly clientId?: number | undefined
        }
        if (e.clientId !== undefined && !knownClientKeys.has(String(e.clientId))) return false
        const cidOk =
          e.clientId === undefined ||
          actual.clientId === undefined ||
          e.clientId === actual.clientId
        return cidOk && e.frame === actual.frame && e.c2s.toLowerCase() === actual.c2s
      })
  }

  return {
    firstFrame,
    lastFrame,
    framesCompared: Math.max(0, lastFrame - firstFrame + 1),
    matchingFrames,
    oraclePackets: totalOraclePackets,
    recordingPackets: totalRecordingPackets,
    s2cOutOfFrame,
    outOfFrameOraclePackets: totalOutOfFrameOraclePackets,
    droppedInvisibleRecordingPackets: 0,
    firstDivergence,
    joinOraclePackets: totalJoinOraclePackets,
    joinOraclePacketsMissingFromRecording: allJoinMissing.length,
    joinOracleMissingPackets: allJoinMissing,
    joinOracleOrderMatches: allJoinOrderMatches,
    joinFirstOrderMismatch: firstOrderMismatch,
    joinHandshakePongs: unexpectedHeadlessPong ? c1Stats.joinHandshakePongs + 1 : c1Stats.joinHandshakePongs,
    joinHandshakePongIsLast: !unexpectedHeadlessPong && c1Stats.joinHandshakePongIsLast,
    joinPreOraclePackets: totalJoinPreOraclePackets,
    joinPreRecordingPackets: totalJoinPreRecordingPackets,
    joinPreMatches: firstJoinPreMismatch === null,
    joinPreMismatch: firstJoinPreMismatch,
    joinSyncOraclePackets: allJoinSyncOracle,
    joinSyncRecordingPackets: allJoinSyncRecording,
    joinSyncMatches: firstJoinSyncMismatch === null,
    joinSyncMismatch: firstJoinSyncMismatch,
    queue0Inputs,
    queue0InputsMatchScenario,
    clients: sortedClients.length,
    firstDivergenceClientId,
    byClient,
  }
}

export interface MultiClientScriptClientConfig {
  readonly clientId: number
  readonly joinFrame: number
  readonly charName: string
  readonly charClass: number
  readonly areaId?: number | undefined
  readonly saveName: string
  readonly d2sBytes: Uint8Array
}

export interface MultiClientScriptContext {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly frame: number
  /** Queue a C2S packet from `clientId` on the current kernel frame (dispatched on next tick `frame + 1`). */
  sendC2s(clientId: number, bytes: Uint8Array, queue?: 0 | 1): void
  /** Read a client's current player unit pointer (`0` if not joined yet). */
  getPlayerPtr(clientId: number): number
  /** Read a client's player unit ID (`0` if not joined yet). */
  getPlayerUnitId(clientId: number): number
}

export interface RecordMultiClientScenarioConfig {
  readonly name: string
  readonly description: string
  readonly seed: number
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly playersX?: number | undefined
  readonly frames: number
  readonly clients: readonly MultiClientScriptClientConfig[]
  readonly resolveAreaBootstrap: LocalAreaBootstrapResolver
  readonly tables?: ItemDataTables | undefined
  /** Invoked at each kernel frame `2..frames-1` right after any client joins due for `frame + 1` and before `stepFrame()`. */
  readonly onTick?: ((ctx: MultiClientScriptContext) => void) | undefined
}

/**
 * Execute a scripted multi-client scenario on the TS kernel (`LocalKernelD2gsAdapter113c`,
 * `gameType = 2`) and emit a self-contained `PlayRecordingBundle113c` with `clients` and
 * `d2capByClient` populated for all participants.
 */
export function recordMultiClientBundle113c(
  cfg: RecordMultiClientScenarioConfig,
): {
  readonly bundle: PlayRecordingBundle113c
  readonly adapter: LocalKernelD2gsAdapter113c
} {
  const sorted = [...cfg.clients].sort((a, b) => a.clientId - b.clientId)
  const c1 = sorted.find((c) => c.clientId === 1)
  if (c1 === undefined || c1.joinFrame !== 2) {
    throw new Error('recordMultiClientBundle113c requires clientId=1 with joinFrame=2')
  }
  const extra = sorted
    .filter((c) => c.clientId > 1)
    .sort((a, b) => a.joinFrame - b.joinFrame || a.clientId - b.clientId)
  if (extra.length === 0) {
    throw new Error('recordMultiClientBundle113c requires at least 2 clients')
  }
  for (const cl of extra) {
    if (cl.joinFrame < 3) {
      throw new Error(
        `recordMultiClientBundle113c: clientId=${cl.clientId} must have joinFrame >= 3 (got ${cl.joinFrame})`,
      )
    }
  }

  const difficulty: 0 | 1 | 2 = cfg.difficulty ?? 0
  const playersX = cfg.playersX ?? 1
  const recorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: c1.charName,
    d2s: c1.d2sBytes,
    difficulty,
    gameType: 2,
    mapSeed: cfg.seed,
    playersX,
    playRecorder: recorder,
    resolveAreaBootstrap: cfg.resolveAreaBootstrap,
    ...(cfg.tables !== undefined ? { tables: cfg.tables } : {}),
  })

  const extraS2cByClient = new Map<number, Array<{ readonly frame: number; readonly bytes: Uint8Array }>>()
  const handlesByClient = new Map<number, { getPlayerPtr(): number; getPlayerUnitId(): number }>()
  handlesByClient.set(1, adapter.handle)
  for (const cl of extra) {
    extraS2cByClient.set(cl.clientId, [])
  }
  const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.queue !== 1) return
    const bucket = extraS2cByClient.get(pkt.clientId)
    if (bucket !== undefined) {
      bucket.push({ frame: pkt.frame, bytes: pkt.bytes.slice() })
    }
  })

  const recordedInputs: PlayRecordedInput113c[] = []
  let extraCursor = 0

  try {
    while (adapter.bridge.frame < cfg.frames) {
      const curFrame = adapter.bridge.frame
      const nextFrame = curFrame + 1
      while (extraCursor < extra.length && extra[extraCursor]!.joinFrame === nextFrame) {
        const cl = extra[extraCursor]!
        const handle = adapter.bridge.registerHeadlessClient(cl.clientId, {
          defaultCharName: cl.charName,
          defaultCharClass: cl.charClass as CharClassId,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        handlesByClient.set(cl.clientId, handle)
        adapter.bridge.feedC2SPacket(
          cl.clientId,
          encodeC2s0x68Logon(cl.charClass, cl.charName, 1, cfg.seed),
        )
        for (const chunk of encodeC2s0x6cSaveChunks(cl.d2sBytes)) {
          adapter.bridge.feedC2SPacket(cl.clientId, chunk)
        }
        adapter.bridge.feedC2SPacket(cl.clientId, new Uint8Array([0x6b]))
        extraCursor++
      }

      if (cfg.onTick !== undefined) {
        cfg.onTick({
          adapter,
          frame: curFrame,
          sendC2s: (clientId: number, bytes: Uint8Array, queue?: 0 | 1) => {
            const op = bytes[0]!
            const resolvedQueue: 0 | 1 = queue ?? (op >= 0x67 && op <= 0x70 ? 0 : 1)
            if (!adapter.bridge.feedC2SPacket(clientId, bytes)) {
              throw new Error(
                `recordMultiClientBundle113c: D2Net rejected C2S 0x${op.toString(16)} for cid=${clientId} at F${curFrame}`,
              )
            }
            recordedInputs.push({
              frame: curFrame,
              queue: resolvedQueue,
              clientId,
              c2s: bytesToHex(bytes),
            })
          },
          getPlayerPtr: (clientId: number) => handlesByClient.get(clientId)?.getPlayerPtr() ?? 0,
          getPlayerUnitId: (clientId: number) =>
            handlesByClient.get(clientId)?.getPlayerUnitId() ?? 0,
        })
      }

      adapter.bridge.stepFrame()
    }
  } finally {
    unsub()
  }

  const c1Bundle = exportPlayRecording113c(adapter, {
    name: cfg.name,
    description: cfg.description,
  })
  const d2capByClient: Record<string, string> = {
    '1': c1Bundle.d2cap,
  }
  for (const cl of extra) {
    d2capByClient[String(cl.clientId)] = formatHeadlessClientD2cap(
      cfg.name,
      cl.charName,
      extraS2cByClient.get(cl.clientId) ?? [],
    )
  }

  const clientSpecs: PlayRecordedClientSpec113c[] = sorted.map((cl) => ({
    clientId: cl.clientId,
    charName: cl.charName,
    charClass: cl.charClass,
    areaId: cl.areaId ?? 1,
    joinFrame: cl.joinFrame,
    save: cl.saveName,
    d2sBase64: playRecordingBytesToBase64(cl.d2sBytes),
  }))

  const bundle: PlayRecordingBundle113c = {
    format: PLAY_RECORDING_FORMAT_113C,
    name: cfg.name,
    scenario: {
      name: cfg.name,
      description: cfg.description,
      seed: cfg.seed >>> 0,
      save: c1.saveName,
      difficulty,
      playersX,
      areaId: c1.areaId ?? 1,
      charClass: c1.charClass,
      charName: c1.charName,
      gameType: 2,
      clients: clientSpecs,
      frames: cfg.frames,
      inputs: recordedInputs,
      handshakeInputs: c1Bundle.scenario.handshakeInputs,
    },
    d2sBase64: c1Bundle.d2sBase64,
    d2cap: c1Bundle.d2cap,
    d2capByClient,
  }

  return { bundle, adapter }
}
