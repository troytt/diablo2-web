/**
 * Single-Player "flight recorder" (`#2037`) for `LocalKernelD2gsAdapter113c`.
 *
 * A recorder is attached at adapter construction (opt-in, default off) and passively captures,
 * from frame `0` of the game:
 * 1. the initial `.d2s` bytes and `{ mapSeed, difficulty, playersX, areaId, charClass, charName }`;
 * 2. every inbound C2S packet with the exact 25fps kernel frame (`D2gsKernelBridge113c.frame`) at
 *    which it was enqueued, and its `D2Net` queue (`0` system / `1` game);
 * 3. the full bidirectional client-side packet stream in `d2cap-v1` form (`PacketTap`).
 *
 * The recorder only copies bytes it is handed. It owns no clock, consumes no random numbers, and
 * never touches kernel memory, so attaching it cannot perturb game frames or `D2SeedStrc` state.
 * Zero DOM / zero Node dependencies.
 */

import {
  bytesToHex,
  formatD2CapEntry,
  formatD2CapHeader,
  type PacketTap,
  type PacketTapEntry,
} from '../../netproto/index.ts'

export const PLAY_RECORDING_FORMAT_113C = 'd2play-v1' as const

/** Fixed `createdAt` used when the exporter supplies none (keeps exports byte-deterministic). */
export const PLAY_RECORDING_EPOCH_ISO_113C = '1970-01-01T00:00:00.000Z'

export interface PlayRecordingInit113c {
  readonly charName: string
  readonly charClass: number
  readonly difficulty: 0 | 1 | 2
  readonly mapSeed: number
  readonly playersX: number
  readonly areaId: number
  /** Initial `.d2s` bytes the game was booted from (copied on `begin`). */
  readonly d2s: Uint8Array
}

export interface PlayRecordedInput113c {
  /** `D2gsKernelBridge113c.frame` when the packet was enqueued (dispatched while `dwGameFrame === frame`). */
  readonly frame: number
  /** `D2Net` inbound queue: `0` = system (`0x68`/`0x6B`/`0x6D`/`0x69`), `1` = game. */
  readonly queue: 0 | 1
  /** Raw C2S packet bytes, lowercase hex. */
  readonly c2s: string
  /**
   * Present (`true`) when the game was paused at enqueue time: the packet was dispatched by a
   * frame-less inbound pump (`pumpInboundQueues`) instead of the next frame step.
   */
  readonly paused?: true | undefined
}

export interface PlayRecordingScenario113c {
  readonly name: string
  readonly description: string
  readonly seed: number
  /** Repository-relative `.d2s` path filled in by the CLI importer; bundle-relative file name here. */
  readonly save: string
  readonly difficulty: 0 | 1 | 2
  readonly playersX: number
  readonly areaId: number
  readonly charClass: number
  readonly charName: string
  /** Kernel frame at export time (number of frames stepped since boot). */
  readonly frames: number
  /** Post-handshake C2S inputs, in arrival order. */
  readonly inputs: readonly PlayRecordedInput113c[]
  /** Handshake-phase C2S inputs (sent by `D2gsSession` during adapter construction), for reference. */
  readonly handshakeInputs: readonly PlayRecordedInput113c[]
}

export interface PlayRecordingBundle113c {
  readonly format: typeof PLAY_RECORDING_FORMAT_113C
  readonly name: string
  readonly scenario: PlayRecordingScenario113c
  /** Initial `.d2s` bytes, base64. */
  readonly d2sBase64: string
  /** `d2cap-v1` JSONL text (header line + one record per packet). */
  readonly d2cap: string
}

export interface PlayRecordingExportOptions113c {
  /** Scenario / file base name (sanitized to `[a-z0-9-]`); defaults to `play-<charName>-<seed>`. */
  readonly name?: string | undefined
  readonly description?: string | undefined
  /** ISO timestamp for the `.d2cap` header; defaults to `PLAY_RECORDING_EPOCH_ISO_113C`. */
  readonly createdAt?: string | undefined
  /** Kernel frame at export time. */
  readonly frames: number
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export function playRecordingBytesToBase64(bytes: Uint8Array): string {
  let out = ''
  const n = bytes.length
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i]!
    const b1 = i + 1 < n ? bytes[i + 1]! : 0
    const b2 = i + 2 < n ? bytes[i + 2]! : 0
    out += BASE64_ALPHABET[b0 >> 2]!
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]!
    out += i + 1 < n ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]! : '='
    out += i + 2 < n ? BASE64_ALPHABET[b2 & 0x3f]! : '='
  }
  return out
}

export function playRecordingBase64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '')
  if (clean.length % 4 !== 0) {
    throw new Error(`Invalid base64 length ${clean.length}`)
  }
  let pad = 0
  if (clean.endsWith('==')) pad = 2
  else if (clean.endsWith('=')) pad = 1
  const out = new Uint8Array((clean.length / 4) * 3 - pad)
  let o = 0
  for (let i = 0; i < clean.length; i += 4) {
    let acc = 0
    for (let j = 0; j < 4; j++) {
      const ch = clean[i + j]!
      const v = ch === '=' ? 0 : BASE64_ALPHABET.indexOf(ch)
      if (v < 0) throw new Error(`Invalid base64 character at offset ${i + j}`)
      acc = (acc << 6) | v
    }
    if (o < out.length) out[o++] = (acc >> 16) & 0xff
    if (o < out.length) out[o++] = (acc >> 8) & 0xff
    if (o < out.length) out[o++] = acc & 0xff
  }
  return out
}

export function sanitizePlayRecordingName113c(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (cleaned.length === 0) {
    throw new Error(`Play recording name "${raw}" has no [a-z0-9] characters`)
  }
  return cleaned
}

/**
 * Passive, unbounded (never drops the head) recorder for one Single-Player game.
 * Implements `PacketTap` so it can be handed straight to `D2gsSession`.
 */
export class PlayRecorder113c implements PacketTap {
  private init: PlayRecordingInit113c | null = null
  private handshakeComplete = false
  private readonly handshakeInputs: PlayRecordedInput113c[] = []
  private readonly inputs: PlayRecordedInput113c[] = []
  private readonly capEntries: PacketTapEntry[] = []
  private c2sBytes = 0
  private capBytes = 0

  /** Snapshot the boot parameters. Must be called exactly once, before any packet is recorded. */
  begin(init: PlayRecordingInit113c): void {
    if (this.init !== null) {
      throw new Error('PlayRecorder113c.begin called twice')
    }
    this.init = { ...init, d2s: new Uint8Array(init.d2s) }
  }

  /** Mark the end of the `[0xAF, 0x01] -> 0x68 -> 0x6B` handshake performed during adapter construction. */
  markHandshakeComplete(): void {
    this.handshakeComplete = true
  }

  get started(): boolean {
    return this.init !== null
  }

  get inputCount(): number {
    return this.inputs.length
  }

  get packetCount(): number {
    return this.capEntries.length
  }

  /** Approximate retained payload size in bytes (C2S inputs + `.d2cap` packets). */
  get byteSize(): number {
    return this.c2sBytes + this.capBytes
  }

  /** Bridge hook: one inbound C2S packet enqueued while the kernel is at `frame`. */
  recordC2s(frame: number, queue: 0 | 1, packetBytes: Uint8Array, paused = false): void {
    const rec: PlayRecordedInput113c = {
      frame: frame >>> 0,
      queue,
      c2s: bytesToHex(packetBytes),
      ...(paused ? { paused: true as const } : {}),
    }
    if (this.handshakeComplete) this.inputs.push(rec)
    else this.handshakeInputs.push(rec)
    this.c2sBytes += packetBytes.byteLength
  }

  /** `PacketTap`: client-side logical packets from `D2gsSession` (both directions). */
  record(entry: PacketTapEntry): void {
    this.capEntries.push({
      t: entry.t,
      conn: entry.conn,
      dir: entry.dir,
      raw: new Uint8Array(entry.raw),
      ...(entry.packetId !== undefined ? { packetId: entry.packetId } : {}),
      ...(entry.packetName !== undefined ? { packetName: entry.packetName } : {}),
      ...(entry.isRawStreamChunk !== undefined ? { isRawStreamChunk: entry.isRawStreamChunk } : {}),
    })
    this.capBytes += entry.raw.byteLength
  }

  exportBundle(options: PlayRecordingExportOptions113c): PlayRecordingBundle113c {
    const init = this.init
    if (init === null) {
      throw new Error('PlayRecorder113c.exportBundle called before begin')
    }
    const name = sanitizePlayRecordingName113c(
      options.name !== undefined
        ? options.name
        : `play-${init.charName}-${(init.mapSeed >>> 0).toString(16).padStart(8, '0')}`,
    )
    const createdAt =
      options.createdAt !== undefined ? options.createdAt : PLAY_RECORDING_EPOCH_ISO_113C
    const capLines: string[] = [
      formatD2CapHeader({
        format: 'd2cap-v1',
        createdAt,
        server: 'local-d2kern-113c',
        character: init.charName,
        scenario: name,
      }),
    ]
    for (let i = 0; i < this.capEntries.length; i++) {
      capLines.push(formatD2CapEntry(this.capEntries[i]!))
    }
    return {
      format: PLAY_RECORDING_FORMAT_113C,
      name,
      scenario: {
        name,
        description:
          options.description !== undefined
            ? options.description
            : 'Single-Player play.html recording (d2kern-113c)',
        seed: init.mapSeed >>> 0,
        save: `${name}.d2s`,
        difficulty: init.difficulty,
        playersX: init.playersX,
        areaId: init.areaId,
        charClass: init.charClass,
        charName: init.charName,
        frames: options.frames >>> 0,
        inputs: this.inputs.slice(),
        handshakeInputs: this.handshakeInputs.slice(),
      },
      d2sBase64: playRecordingBytesToBase64(init.d2s),
      d2cap: capLines.join('\n') + '\n',
    }
  }
}

/**
 * Export the self-contained play recording bundle (initial `.d2s` + Oracle scenario + `.d2cap`) of
 * a Single-Player game, covering frame `0` up to the game's current kernel frame. Throws when the
 * game was not started with a `PlayRecorder113c`.
 */
export function exportPlayRecording113c(
  game: { readonly playRecorder: unknown; readonly tickCount: number },
  options: Omit<PlayRecordingExportOptions113c, 'frames'> = {},
): PlayRecordingBundle113c {
  if (!(game.playRecorder instanceof PlayRecorder113c)) {
    throw new Error('Single-Player game was not started with play recording enabled')
  }
  return game.playRecorder.exportBundle({ ...options, frames: game.tickCount })
}

/** Strictly validate and narrow a parsed JSON value to `PlayRecordingBundle113c`. */
export function parsePlayRecordingBundle113c(value: unknown): PlayRecordingBundle113c {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Play recording bundle is not an object')
  }
  const v = value as Record<string, unknown>
  if (v.format !== PLAY_RECORDING_FORMAT_113C) {
    throw new Error(`Unsupported play recording format ${JSON.stringify(v.format)}`)
  }
  if (typeof v.name !== 'string' || sanitizePlayRecordingName113c(v.name) !== v.name) {
    throw new Error('Play recording bundle has an invalid name')
  }
  if (typeof v.d2sBase64 !== 'string' || typeof v.d2cap !== 'string') {
    throw new Error('Play recording bundle is missing d2sBase64 / d2cap')
  }
  const sc = v.scenario as Record<string, unknown> | null | undefined
  if (typeof sc !== 'object' || sc === null) {
    throw new Error('Play recording bundle is missing scenario')
  }
  const isU32 = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff
  if (!isU32(sc.seed) || !isU32(sc.frames) || !isU32(sc.areaId) || !isU32(sc.charClass)) {
    throw new Error('Play recording scenario has invalid seed / frames / areaId / charClass')
  }
  if (sc.difficulty !== 0 && sc.difficulty !== 1 && sc.difficulty !== 2) {
    throw new Error('Play recording scenario has invalid difficulty')
  }
  if (!isU32(sc.playersX) || sc.playersX < 1 || sc.playersX > 8) {
    throw new Error('Play recording scenario has invalid playersX')
  }
  if (typeof sc.charName !== 'string' || typeof sc.name !== 'string') {
    throw new Error('Play recording scenario has invalid charName / name')
  }
  const checkInputs = (list: unknown, label: string): void => {
    if (!Array.isArray(list)) throw new Error(`Play recording scenario ${label} is not an array`)
    let prev = 0
    for (let i = 0; i < list.length; i++) {
      const it = list[i] as Record<string, unknown>
      if (
        typeof it !== 'object' ||
        it === null ||
        !isU32(it.frame) ||
        (it.queue !== 0 && it.queue !== 1) ||
        typeof it.c2s !== 'string' ||
        it.c2s.length === 0 ||
        it.c2s.length % 2 !== 0 ||
        !/^[0-9a-f]+$/.test(it.c2s) ||
        (it.paused !== undefined && it.paused !== true)
      ) {
        throw new Error(`Play recording scenario ${label}[${i}] is malformed`)
      }
      if (it.frame < prev) {
        throw new Error(`Play recording scenario ${label}[${i}] frame goes backwards`)
      }
      prev = it.frame
    }
  }
  checkInputs(sc.inputs, 'inputs')
  checkInputs(sc.handshakeInputs, 'handshakeInputs')
  return value as PlayRecordingBundle113c
}
