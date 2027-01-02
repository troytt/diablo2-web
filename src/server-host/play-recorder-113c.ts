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
} from '../netproto/index.ts'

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

export interface PlayRecordedClientSpec113c {
  /** Deterministic `dwClientId` (`1..8`). Client `1` is the host/creator (`joinFrame = 2`). */
  readonly clientId: number
  /** Distinct character name in `D2Game.dll`. */
  readonly charName: string
  /** Character class ID (`0..6`). */
  readonly charClass: number
  /** Starting area ID (`1..136`). */
  readonly areaId: number
  /** DLL frame on which the client joins (`2` for Client 1; `>= 3` for Client `2..8`). */
  readonly joinFrame: number
  /** Repository-relative or bundle-relative `.d2s` filename. */
  readonly save: string
  /** Initial `.d2s` bytes encoded as base64. */
  readonly d2sBase64: string
}

export interface PlayRecordedInput113c {
  /** `D2gsKernelBridge113c.frame` when the packet was enqueued (dispatched while `dwGameFrame === frame`). */
  readonly frame: number
  /** `D2Net` inbound queue: `0` = system (`0x68`/`0x6B`/`0x6D`/`0x69`), `1` = game. */
  readonly queue: 0 | 1
  /** Raw C2S packet bytes, lowercase hex. */
  readonly c2s: string
  /** Optional target `dwClientId` (`1..8`, default `1`) for multi-client (`2+` player) recordings. */
  readonly clientId?: number | undefined
  /**
   * Present (`true`) when the game was paused at enqueue time: the packet was dispatched by a
   * frame-less inbound pump (`pumpInboundQueues`) instead of the next frame step.
   */
  readonly paused?: true | undefined
}

import {
  MAX_ORACLE_SPAWN_MONSTERS_113C,
  MAX_ORACLE_SPAWN_PORTALS_113C,
  type OracleSpawnMonsterSpec113c,
  type OracleSpawnPortalSpec113c,
} from '../server/game/pandemonium-world-event-113c.ts'
export {
  MAX_ORACLE_SPAWN_MONSTERS_113C,
  MAX_ORACLE_SPAWN_PORTALS_113C,
  type OracleSpawnMonsterSpec113c,
  type OracleSpawnPortalSpec113c,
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
  /** Optional 1.13c `D2GameStrc.bGameType` (`pGame + 0x6A`; omitted = `3` SP, `2` = Open TCP/IP MP). */
  readonly gameType?: 0 | 1 | 2 | 3 | undefined
  /** Optional multi-client roster (`2..8` players). Omitted for single-client recordings. */
  readonly clients?: readonly PlayRecordedClientSpec113c[] | undefined
  /** Optional deterministic `D2Game:0x6FCC24C0` portal spawn directives (`#2106`, OOF build only). */
  readonly oracleSpawnPortal?: readonly OracleSpawnPortalSpec113c[] | undefined
  /** Optional deterministic `D2Game:0x6FD0EF10` monster spawn directives (`#2106`, OOF build only). */
  readonly oracleSpawnMonster?: readonly OracleSpawnMonsterSpec113c[] | undefined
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
  /** `d2cap-v1` JSONL text (header line + one record per packet; Client 1 in multi-client bundles). */
  readonly d2cap: string
  /** Optional per-client `d2cap-v1` JSONL streams keyed by `String(clientId)` (`"1"`, `"2"`, ...) for multi-client bundles. */
  readonly d2capByClient?: Readonly<Record<string, string>> | undefined
}

/** `true` iff `bundle` is a multi-client (`2+` players) recording bundle. */
export function isMultiClientPlayBundle113c(bundle: PlayRecordingBundle113c): boolean {
  return Array.isArray(bundle.scenario.clients) && bundle.scenario.clients.length > 1
}

export interface PlayRecordingExportOptions113c {
  /** Scenario / file base name (sanitized to `[a-z0-9-]`); defaults to `play-<charName>-<seed>`. */
  readonly name?: string | undefined
  readonly description?: string | undefined
  /** ISO timestamp for the `.d2cap` header; defaults to `PLAY_RECORDING_EPOCH_ISO_113C`. */
  readonly createdAt?: string | undefined
  /** Kernel frame at export time. */
  readonly frames: number
  /** Optional deterministic `0x6FCC24C0` portal spawn directives to embed in the scenario. */
  readonly oracleSpawnPortal?: readonly OracleSpawnPortalSpec113c[] | undefined
  /** Optional deterministic `0x6FD0EF10` monster spawn directives to embed in the scenario. */
  readonly oracleSpawnMonster?: readonly OracleSpawnMonsterSpec113c[] | undefined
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
        ...(options.oracleSpawnPortal !== undefined && options.oracleSpawnPortal.length > 0
          ? { oracleSpawnPortal: options.oracleSpawnPortal.map((p) => ({ ...p })) }
          : {}),
        ...(options.oracleSpawnMonster !== undefined && options.oracleSpawnMonster.length > 0
          ? { oracleSpawnMonster: options.oracleSpawnMonster.map((m) => ({ ...m })) }
          : {}),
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
  if (
    sc.gameType !== undefined &&
    sc.gameType !== 0 &&
    sc.gameType !== 1 &&
    sc.gameType !== 2 &&
    sc.gameType !== 3
  ) {
    throw new Error('Play recording scenario has invalid gameType')
  }
  const allowedClientIds = new Set<number>([1])
  if (sc.clients !== undefined) {
    if (!Array.isArray(sc.clients) || sc.clients.length < 2 || sc.clients.length > 8) {
      throw new Error('Play recording scenario clients must be an array of 2..8 entries')
    }
    const seenIds = new Set<number>()
    const seenNames = new Set<string>()
    for (let i = 0; i < sc.clients.length; i++) {
      const cl = sc.clients[i] as Record<string, unknown>
      if (
        typeof cl !== 'object' ||
        cl === null ||
        !isU32(cl.clientId) ||
        cl.clientId < 1 ||
        cl.clientId > 8 ||
        typeof cl.charName !== 'string' ||
        cl.charName.length === 0 ||
        !isU32(cl.charClass) ||
        cl.charClass > 6 ||
        !isU32(cl.areaId) ||
        cl.areaId < 1 ||
        cl.areaId > 136 ||
        !isU32(cl.joinFrame) ||
        typeof cl.save !== 'string' ||
        cl.save.length === 0 ||
        typeof cl.d2sBase64 !== 'string' ||
        cl.d2sBase64.length === 0
      ) {
        throw new Error(`Play recording scenario clients[${i}] is malformed`)
      }
      if (cl.clientId === 1 && cl.joinFrame !== 2) {
        throw new Error(`Play recording scenario clients[${i}] clientId=1 must have joinFrame=2`)
      }
      if (cl.clientId > 1 && cl.joinFrame < 3) {
        throw new Error(
          `Play recording scenario clients[${i}] clientId=${cl.clientId} must have joinFrame>=3`,
        )
      }
      if (seenIds.has(cl.clientId)) {
        throw new Error(`Play recording scenario clients[${i}] duplicates clientId=${cl.clientId}`)
      }
      const lowerName = cl.charName.toLowerCase()
      if (seenNames.has(lowerName)) {
        throw new Error(`Play recording scenario clients[${i}] duplicates charName=${cl.charName}`)
      }
      seenIds.add(cl.clientId)
      seenNames.add(lowerName)
      allowedClientIds.add(cl.clientId)
    }
    if (!seenIds.has(1)) {
      throw new Error('Play recording scenario clients must include clientId=1')
    }
  }
  if (v.d2capByClient !== undefined) {
    if (typeof v.d2capByClient !== 'object' || v.d2capByClient === null || Array.isArray(v.d2capByClient)) {
      throw new Error('Play recording bundle d2capByClient must be a record of string -> string')
    }
    for (const [key, val] of Object.entries(v.d2capByClient as Record<string, unknown>)) {
      if (!/^[1-8]$/.test(key) || typeof val !== 'string') {
        throw new Error(`Play recording bundle d2capByClient[${JSON.stringify(key)}] is malformed`)
      }
    }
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
        (it.clientId !== undefined && (!isU32(it.clientId) || !allowedClientIds.has(it.clientId))) ||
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
  const isIntInRange = (n: unknown, lo: number, hi: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi
  const allowedPortalKeys = new Set([
    'frame',
    'destLevel',
    'dx',
    'dy',
    'portalClass',
    'directCoords',
  ])
  const allowedMonsterKeys = new Set(['frame', 'classId', 'dx', 'dy', 'maxRadius', 'flags'])
  if (sc.oracleSpawnPortal !== undefined) {
    if (
      !Array.isArray(sc.oracleSpawnPortal) ||
      sc.oracleSpawnPortal.length > MAX_ORACLE_SPAWN_PORTALS_113C
    ) {
      throw new Error(
        `Play recording scenario oracleSpawnPortal must be an array of at most ${MAX_ORACLE_SPAWN_PORTALS_113C} entries`,
      )
    }
    let prev = 2
    for (let i = 0; i < sc.oracleSpawnPortal.length; i++) {
      const sp = sc.oracleSpawnPortal[i] as Record<string, unknown>
      if (
        typeof sp !== 'object' ||
        sp === null ||
        Array.isArray(sp) ||
        !Object.keys(sp).every((k) => allowedPortalKeys.has(k)) ||
        !isIntInRange(sp.frame, 2, 0x7ffffffe) ||
        !isIntInRange(sp.destLevel, 1, 136) ||
        (sp.dx !== undefined && !isIntInRange(sp.dx, -256, 256)) ||
        (sp.dy !== undefined && !isIntInRange(sp.dy, -256, 256)) ||
        (sp.portalClass !== undefined && sp.portalClass !== 0x3b && sp.portalClass !== 0x3c) ||
        (sp.directCoords !== undefined && sp.directCoords !== 0 && sp.directCoords !== 1)
      ) {
        throw new Error(`Play recording scenario oracleSpawnPortal[${i}] is malformed`)
      }
      if (sp.frame < prev) {
        throw new Error(`Play recording scenario oracleSpawnPortal[${i}] frame goes backwards`)
      }
      prev = sp.frame
    }
  }
  if (sc.oracleSpawnMonster !== undefined) {
    if (
      !Array.isArray(sc.oracleSpawnMonster) ||
      sc.oracleSpawnMonster.length > MAX_ORACLE_SPAWN_MONSTERS_113C
    ) {
      throw new Error(
        `Play recording scenario oracleSpawnMonster must be an array of at most ${MAX_ORACLE_SPAWN_MONSTERS_113C} entries`,
      )
    }
    let prev = 2
    for (let i = 0; i < sc.oracleSpawnMonster.length; i++) {
      const sm = sc.oracleSpawnMonster[i] as Record<string, unknown>
      if (
        typeof sm !== 'object' ||
        sm === null ||
        Array.isArray(sm) ||
        !Object.keys(sm).every((k) => allowedMonsterKeys.has(k)) ||
        !isIntInRange(sm.frame, 2, 0x7ffffffe) ||
        !isIntInRange(sm.classId, 0, 733) ||
        !isIntInRange(sm.dx, -256, 256) ||
        !isIntInRange(sm.dy, -256, 256) ||
        (sm.maxRadius !== undefined &&
          (!isIntInRange(sm.maxRadius, -1, 64) || sm.maxRadius === 0)) ||
        (sm.flags !== undefined && !isIntInRange(sm.flags, 0, 0xffff))
      ) {
        throw new Error(`Play recording scenario oracleSpawnMonster[${i}] is malformed`)
      }
      if (sm.frame < prev) {
        throw new Error(`Play recording scenario oracleSpawnMonster[${i}] frame goes backwards`)
      }
      prev = sm.frame
    }
  }
  return value as PlayRecordingBundle113c
}
