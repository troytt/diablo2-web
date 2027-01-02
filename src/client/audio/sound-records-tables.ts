/**
 * Static constants, row normalization, output/attenuation math, and record-position
 * helpers for {@link SoundRecords113c}.
 */
import { SFX_PACK_INDEX_113C } from '../../common/audio/sfx-pack-index-113c.ts'
import { SOUNDS_113C } from '../../common/audio/sounds-113c.ts'
import type {
  ChannelInput113c,
  ChannelOutput113c,
  NormalizedSoundRow113c,
  SoundRecord,
  SoundRecordRowInput113c,
  SoundSampleFacts113c,
  SoundUnitRef113c,
  SoundVoiceBackend,
} from './sound-records-types.ts'

/** Records in the pool (0x6fbbf2f8–0x6fbc3880, stride 0x59). */
export const SOUND_RECORD_POOL_SIZE = 200
/** Physical channels in D2Client (0x6fbc75c0..0x6fbc77c0, stride 0x20). */
export const SOUND_MAX_CHANNELS = 16
/** Channels 0..3 are stereo channels (flags 1); channels 4..15 are 2D mono channels (flags 0) (0x6fb0d577). */
export const SOUND_STEREO_CHANNELS_113C = 4
/** Ticks per second of the sound clock (one SoundTick per 40 ms game frame). */
export const SOUND_TICKS_PER_SECOND = 25
/** Local speech sound id range checked by FindSpeechConflict 0x6fb37bd0 / SoundUpdate 0x6fb39236 (`0x0B76..0x1230`). */
export const LOCAL_SPEECH_SOUND_RANGE_113C: readonly [number, number] = [2934, 4656] as const
/** Local player priority boost in PlaySound (`add byte ptr [esi+0x3c], 0x50` at 0x6fb38b72; a byte add). */
export const LOCAL_PLAYER_PRIORITY_BOOST_113C = 80

/** SoundUpdate / UpdateChannel maxDist per Falloff (jump tables 0x6fb39590 / 0x6fb0dcc4; Falloff > 4 → 700). */
export const FALLOFF_MAX_DIST = [400, 700, 1000, 1500, 2000] as const
export const FALLOFF_MAX_DIST_DEFAULT = 700
/** UpdateChannel minDist per Falloff (0x6fb0dce0, jump table 0x6fb0dd30; Falloff > 4 → 60). */
export const FALLOFF_MIN_DIST = [60, 60, 200, 400, 2000] as const
export const FALLOFF_MIN_DIST_DEFAULT = 60
/** SetPos 0x6fb38350 clamps x / y to ±2000 (0x6fb87574 / 0x6fb87548) for dist². */
const DIST_CLAMP = 2000
/** SetSoundPos 0x6fb38ba0 adds 640.0f (0x6fb87584) to z; 0x6fb37f30 stores z = 640.0f (0x44200000). */
export const SOUND_POS_Z = 640
/** PlaySound without a unit: SetPos(0, 0, 320.0f) (0x6fb38b4d–0x6fb38b65). */
export const NO_UNIT_Z = 320
/** SoundUpdate 0x6fb39297: a record restarted from a saved position fades in over 3 ticks. */
export const RESUME_FADE_TICKS = 3
/** Sound 0xa27 (`object_river`) gets the river projection in 0x6fb37f54–0x6fb37fa2. */
const OBJECT_RIVER_SOUND_ID = 0xa27
/** Unit type numbers of the 1.13c unit structs (player, monster, object, missile, item, tile). */
const UNIT_TYPE_NAMES = ['player', 'monster', 'object', 'missile', 'item', 'tile'] as const

const F32_0P003125 = Math.fround(0.003125) // 0x6fb87580
const F32_0P8 = Math.fround(0.8) // D2sound 0x6f9c09a0
export const F32_0P05 = Math.fround(0.05)
const F32_1EM4 = Math.fround(1e-4)
const F32_MINUS_0P4 = Math.fround(-0.4) // 0x6fb87564
const F32_0P5 = Math.fround(0.5) // 0x6fb87568
const F32_MINUS_2 = Math.fround(-2) // 0x6fb8756c

/** No output (tests, or before a backend exists). */
export const SILENT_SOUND_VOICES: SoundVoiceBackend = {
  start() {},
  setGains() {},
  stop() {},
}

export function normalizeRow(row: SoundRecordRowInput113c): NormalizedSoundRow113c {
  return {
    id: row.id,
    sound: row.sound,
    fileName: row.fileName,
    isNoneWav: row.fileName.trim().toLowerCase() === 'none.wav',
    volume: row.volume,
    groupSize: row.groupSize,
    groupBase: row.groupBase,
    loop: Boolean(row.loop),
    fadeIn: row.fadeIn,
    fadeOut: row.fadeOut,
    deferInst: Boolean(row.deferInst),
    stopInst: Boolean(row.stopInst),
    duration: row.duration,
    compound: row.compound ?? 0,
    reverb: Boolean(row.reverb),
    falloff: row.falloff,
    asyncOnly: Boolean(row.asyncOnly),
    priority: row.priority,
    stream: Boolean(row.stream),
    stereo: typeof row.stereo === 'boolean' ? (row.stereo ? 1 : 0) : (row.stereo ?? 0),
    tracking: Boolean(row.tracking),
    solo: Boolean(row.solo),
    musicVol: Boolean(row.musicVol),
    block1: row.block1 ?? -1,
    nBlocks: row.nBlocks,
  }
}

/** C signed integer division (truncates toward zero). */
export function tdiv(a: number, b: number): number {
  return Math.trunc(a / b)
}

/** D2sound 0x6f9b8830(0, hi, v): `2000*log10(v/hi)` with the -10000 / 0 clamps, truncated. */
function dsMb(v: number, hi: number): number {
  if (!(v > F32_1EM4)) return -10000
  if (!(hi - F32_1EM4 > v)) return 0
  return Math.trunc(2000 * Math.log10(v / hi))
}

/** DirectSound linear gain of a millibel value; DSBVOLUME_MIN / DSBPAN extremes (-10000) are silence. */
function amp(mb: number): number {
  return mb <= -10000 ? 0 : 10 ** (mb / 2000)
}

/** D2sound #10047 (0x6f9b8b50): distance attenuation and pan from the scaled position. */
export function attenuationPan113c(x: number, y: number, z: number): { att: number; pan: number } {
  const X = Math.fround(x * F32_0P003125)
  const Y = Math.fround(y * F32_0P003125)
  const Z = Math.fround(z * F32_0P003125)
  const d = Math.sqrt(X * X + Y * Y + Z * Z)
  const L = Math.fround(d < 2 ? 0 : (6 * Math.log(Math.min(d, 100) * 0.5)) / Math.log(2))
  const att = Math.max(0, Math.min(255, Math.trunc(255 / 10 ** (L * F32_0P05))))
  const pan = Math.max(0, Math.min(255, Math.trunc(X * 127 * F32_0P8 + 128)))
  return { att, pan }
}

/**
 * `D2Client.dll 0x6FB38440` (`ComputeOcclusion(soundId, unit)`):
 * - Returns `0.0` when `Sounds.txt` `Falloff == 4` (`0x6fb38462..0x6fb38466`).
 * - When `groupBase == 0xCA` (`202`, thunder), returns `0.5` if `SoundEnviron[playerEnv].Indoors != 0`, else `0.0` (`0x6fb38468..0x6fb3849a`).
 * - Otherwise queries LOS blockage (`D2Common.#10839(gpPlayer, unit, 0x2)`): returns `0.5` if blocked, `0.0` if clear (`0x6fb3849c..0x6fb384bb`).
 */
export function computeSoundOcclusion113c(
  row: { readonly falloff: number; readonly groupBase: number },
  unit: SoundUnitRef113c | null,
  isPlayerIndoors: boolean,
  isLosBlocked: boolean,
): number {
  if (row.falloff === 4) return 0
  if (row.groupBase === 0xca) {
    return isPlayerIndoors ? F32_0P5 : 0
  }
  if (unit !== null && isLosBlocked) {
    return F32_0P5
  }
  return 0
}

/**
 * UpdateChannel `0x6fb0d1d0` + D2sound `#10008` (`0x6f9b6e20` volume + `(1 - occlusion)`),
 * Music Vol scaling (`0x6fb0d242..0x6fb0d267`), Positional Bias (`0x6fb0d307..0x6fb0d3d4`),
 * and `#10047` / `#10028` (attenuation and pan).
 */
export function channelOutput113c(input: ChannelInput113c): ChannelOutput113c {
  let baseVol = input.vol
  if (input.musicVolRow === true) {
    const mVol = input.musicVol !== undefined ? Math.max(0, Math.min(100, Math.trunc(input.musicVol))) : 50
    baseVol = tdiv(mVol * baseVol, 100) // 0x6fb0d242..0x6fb0d267
  }
  let v = tdiv(input.master * baseVol, 100) // 0x6fb0d269..0x6fb0d288
  if (input.pauseDuck !== 100 && !input.pauseExempt) v = tdiv(input.pauseDuck * v, 100) // 0x6fb0d2ba
  if (input.soloDuck !== 100 && !input.soloRow) v = tdiv(input.soloDuck * v, 100) // 0x6fb0d2eb
  // 0x6fb0d307..0x6fb0d3d4: Positional Bias (`D2sound.#10067`, 0..100, default 50) in soundMode 1 or 2
  const mode = input.soundMode ?? 0
  const bias = input.positionalBias ?? 50
  const is3D = input.is3DChannel ?? (!input.stereoChannel && mode >= 1)
  if ((mode === 1 || mode === 2) && bias !== 50) {
    const delta = tdiv(2 * bias - 100, 3)
    if (delta > 0) {
      // 0x6fb0d345..0x6fb0d38e: checks `ch->hSample != NULL` (applies to all active channels)
      const attBias = tdiv(delta * 255, 50)
      v = tdiv((255 - attBias) * v, 255)
    } else if (is3D && delta < 0) {
      // 0x6fb0d392..0x6fb0d3d4: checks `(ch->flags & 2) != 0` (all non-stereo channels in soundMode 1/2)
      const attBias = tdiv(delta * 255, 50)
      v = tdiv((255 + attBias) * v, 255)
    }
  }
  const fx = Math.fround(input.x)
  const fy = Math.fround(input.y)
  const d = Math.sqrt(fx * fx + fy * fy)
  if (d > input.minDist) v = Math.trunc(((input.maxDist - d) * v) / (input.maxDist - input.minDist)) // 0x6fb0d428..0x6fb0d450
  let v2 = tdiv(input.volume * v, 255) // 0x6fb0d45d..0x6fb0d4a3
  const occ =
    input.occlusion !== undefined && Number.isFinite(input.occlusion)
      ? Math.max(0, Math.min(1, input.occlusion))
      : 0
  // D2sound.#10008 (0x6f9b6e50..0x6f9b6e71): skips software 2D `(1 - occ)` scaling ONLY when
  // `(ch->flags & 4) && soundMode == 2` because EAX2 `#10051 SetOcclusion` attenuates both dry & wet.
  const skip2dOcc = is3D && mode === 2
  if (input.stereoChannel === true) {
    // 0x6fb0d4a5: a stereo channel skips #10047 / #10028 (no attenuation, pan left at the buffer's centre).
    if (!skip2dOcc && occ > 0) {
      v2 = Math.trunc((1 - occ) * v2) // D2sound.#10008 0x6f9b6e5f..0x6f9b6e71
    }
    const volMb = dsMb(v2, 255)
    const both = amp(volMb)
    return { v, att: 255, pan: 128, v2, volMb, panMb: 0, left: both, right: both }
  }
  const { att, pan } = attenuationPan113c(input.x, input.y, input.z)
  v2 = tdiv(att * v2, 255) // 0x6fb0d4cc..0x6fb0d4e6
  if (!skip2dOcc && occ > 0) {
    v2 = Math.trunc((1 - occ) * v2) // D2sound.#10008 0x6f9b6e5f..0x6f9b6e71
  }
  const volMb = dsMb(v2, 255) // #10008 0x6f9b6e20: v' = v2 * 255 / 255
  let panMb = 0
  let left = amp(volMb)
  let right = left
  if (pan > 128) {
    panMb = -dsMb(255 - pan, 127) // #10028 0x6f9b6d80: positive → left attenuated
    left *= amp(-panMb)
  } else if (pan < 128) {
    panMb = dsMb(pan, 127) // negative → right attenuated
    right *= amp(panMb)
  }
  return { v, att, pan, v2, volMb, panMb, left, right }
}

/** UpdateChannel's pause-duck exemption (0x6fb0d293–0x6fb0d2b8): ids 1–15, 52–71, 0x1231–0x125a. */
export function isPauseDuckExempt113c(id: number): boolean {
  return (id >= 1 && id <= 15) || (id >= 52 && id <= 71) || (id >= 0x1231 && id <= 0x125a)
}

/**
 * D2Common #10628 (0x6fd7ffe0) client coordinates of a unit at sub-tile `(x, y)`.
 * Dynamic paths (players, monsters, missiles): `X32 = precise >> 11 = ⌊x·32⌋`, `cx = (X32 − Y32) >> 1`,
 * `cy = (X32 + Y32) >> 2` (D2Common 0x6fd5da71–0x6fd5da93). Static paths (objects, items, tiles) store
 * `16·(x − y)` / `8·(x + y)` (0x6fd7ff0e–0x6fd7ff22), the same values for integer sub-tiles.
 */
export function unitClientCoords113c(x: number, y: number): { cx: number; cy: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`unitClientCoords113c: position (${String(x)}, ${String(y)})`)
  const x32 = Math.floor(x * 32)
  const y32 = Math.floor(y * 32)
  return { cx: (x32 - y32) >> 1, cy: (x32 + y32) >> 2 }
}

/**
 * 0x6fb37f30: the record position of a unit-attached sound relative to the local player, in screen
 * coordinates `(Δcx, 2·Δcy, 640)` (both through D2Common #10628). Sound 0xa27 (`object_river`) replaces the
 * unit's client coordinates by a projection of the listener (0x6fb37f54–0x6fb37fa2, x87 with the f32
 * constants −2.0 / 0.5 / −0.4 and `_ftol` truncation; exact in doubles for in-game coordinates).
 */
export function unitSoundPosition113c(
  unit: { readonly x: number; readonly y: number },
  listener: { readonly x: number; readonly y: number },
  soundId: number,
): { x: number; y: number; z: number } {
  const p = unitClientCoords113c(listener.x, listener.y)
  const u = unitClientCoords113c(unit.x, unit.y)
  let ucx = u.cx
  let ucy = u.cy
  if (soundId === OBJECT_RIVER_SOUND_ID) {
    const t = (p.cx * F32_MINUS_2 - u.cx * F32_0P5 + p.cy - u.cy) * F32_MINUS_0P4
    ucx = Math.trunc(t)
    ucy = Math.trunc(p.cx * F32_MINUS_2 - t * F32_MINUS_2 + p.cy)
  }
  return { x: ucx - p.cx, y: 2 * (ucy - p.cy), z: SOUND_POS_Z }
}

export function defaultBakedSampleFacts113c(soundId: number): SoundSampleFacts113c | undefined {
  const tuple = SFX_PACK_INDEX_113C[soundId]
  if (tuple !== undefined) {
    return {
      kind: 'pcm',
      sampleRate: tuple[3],
      frames: tuple[4],
      channels: tuple[5] === 2 ? 2 : 1,
    }
  }
  const sRow = SOUNDS_113C[soundId]
  if (sRow === undefined) {
    return undefined
  }
  if (sRow.stream) {
    return { kind: 'unavailable', reason: 'streamed' }
  }
  return { kind: 'unavailable', reason: 'unshipped' }
}

export function normalizeUnitType(t: SoundUnitRef113c['unitType']): string {
  if (typeof t === 'number') return UNIT_TYPE_NAMES[t] ?? `type${String(t)}`
  return t ?? ''
}

/** D2sound #10053 compares unit pointers; a port unit is identified by its type and id. */
export function sameUnit(a: SoundUnitRef113c, b: SoundUnitRef113c): boolean {
  return a === b || (a.id === b.id && normalizeUnitType(a.unitType) === normalizeUnitType(b.unitType))
}

export function unitPresent(u: SoundUnitRef113c): boolean {
  return u.alive !== false && (u.getPos === undefined || u.getPos() !== null)
}

/** SoundUpdate bubble sort 0x6fb38e00..0x6fb38e6c: priority desc, dist² asc, start desc (u32), record address desc. */
export function compareActive113c(a: SoundRecord, b: SoundRecord): number {
  return b.priority - a.priority || a.dist2 - b.dist2 || (b.start >>> 0) - (a.start >>> 0) || b.slot - a.slot
}

export function falloffMaxDist(falloff: number): number {
  return FALLOFF_MAX_DIST[falloff] ?? FALLOFF_MAX_DIST_DEFAULT
}

export function falloffMinDist(falloff: number): number {
  return FALLOFF_MIN_DIST[falloff] ?? FALLOFF_MIN_DIST_DEFAULT
}

/** SetPos 0x6fb38350: f32 position and dist² with x / y clamped to ±2000. */
export function setPos(r: SoundRecord, x: number, y: number, z: number): void {
  r.x = Math.fround(x)
  r.y = Math.fround(y)
  r.z = Math.fround(z)
  const cx = Math.max(-DIST_CLAMP, Math.min(DIST_CLAMP, r.x))
  const cy = Math.max(-DIST_CLAMP, Math.min(DIST_CLAMP, r.y))
  r.dist2 = Math.fround(cx * cx + cy * cy)
}
