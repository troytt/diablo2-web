/**
 * Shared types and internal host context for {@link SoundRecords113c}.
 * Pure type-only leaf module with zero imports from `src/client/**`, breaking the
 * `sound-environ-113c <-> sound-records-113c` type cycle.
 */
import type { D2Rng } from '../../common/rng/d2-rng.ts'

export type { SoundsRow113c } from '../../common/audio/sounds-113c.ts'

/** Structural match for `SoundEnvironEaxPreset113c` (13 scaled `D2sound.#10058` fields). */
interface SoundEnvironEaxPresetLike113c {
  readonly eaxEnviron: number
  readonly eaxEnvSize: number
  readonly eaxEnvDiff: number
  readonly eaxRoomVol: number
  readonly eaxRoomHF: number
  readonly eaxDecayTime: number
  readonly eaxDecayHF: number
  readonly eaxReflect: number
  readonly eaxReflectDelay: number
  readonly eaxReverb: number
  readonly eaxRevDelay: number
  readonly eaxRoomRoll: number
  readonly eaxAirAbsorb: number
}

/** A channel as the WebAudio side plays it (one `voice` id per started playback). */
export interface SoundVoiceBackend {
  /**
   * A channel starts `soundId`'s sample at `offsetFrames` (looped for Loop rows; a looped buffer restarts at
   * `loopStartFrames`), silent until `setGains`.
   */
  start(voice: number, soundId: number, loop: boolean, offsetFrames: number, loopStartFrames: number): void
  /** The DirectSound volume / pan of the channel as linear left / right amplitudes. */
  setGains(voice: number, left: number, right: number): void
  /** The channel stops (StopChannel, end of buffer, StopAll). */
  stop(voice: number): void
  /**
   * D2Client.dll 0x6fb0d8fb..0x6fb0d921 -> D2sound.#10026 (`0x6fabd33c`):
   * Sets the per-channel EAX wet reverb send mix (`1.0f` when `Sounds.txt` `Reverb != 0`, `0.0f` when `Reverb == 0`)
   * on non-stereo EAX channels (`soundMode == 2 && !Stereo`, channel flag `0x4`).
   */
  setReverbMix?(voice: number, mix: number): void
  /**
   * D2Client.dll 0x6fb0d1d0 -> D2sound.#10051 (`0x6F9B6CE0`) `SetOcclusion(sample, occlusion)`:
   * Pushes the record's smoothed wall/indoor occlusion float (`0.0..1.0`) before `SetVolume`.
   */
  setOcclusion?(voice: number, occlusion: number): void
  /**
   * D2Client.dll 0x6fb0cf90 -> D2sound.#10058 (`0x6fabd306`):
   * Applies the active `SoundEnviron.txt` EAX preset (scaled by `0.001f`) to the wet reverb convolver bus.
   */
  setEaxPreset?(preset: SoundEnvironEaxPresetLike113c | null, envIdx?: number): void
}

/** Attached unit reference for unit-bound sounds (PlaySound `unit` argument, 0x6fb38b26). */
export interface SoundUnitRef113c {
  readonly unitType?: 'player' | 'monster' | 'object' | 'missile' | string | number | undefined
  readonly id: number
  /** The unit is the local player (`unit == [0x6fbcbbfc]`, PlaySound 0x6fb38b6a): +80 priority. */
  readonly isLocalPlayer?: boolean | undefined
  /** Sub-tile position (D2Common #10628 derives the client coordinates from it). */
  x?: number | undefined
  y?: number | undefined
  /** `false` once the client removed the unit (port detection of the unit-free path, see `update()`). */
  alive?: boolean | undefined
  /** Live sub-tile position; `null` once the unit is gone. */
  readonly getPos?: (() => { x: number; y: number } | null) | undefined
}

export interface PlaySoundOptions {
  /** Attached unit (or `null` / `undefined` for non-unit sounds). */
  readonly unit?: SoundUnitRef113c | null | undefined
  /** PlaySound `delay` (arg 2): `start = now + delay`. */
  readonly delayTicks?: number | undefined
  /** PlaySound `a2` (rec+0x38): bit 0 skips the variant pick (0x6fb0d7d1), bit 1 the fade-in (0x6fb392bd). */
  readonly a2?: number | undefined
  /** PlaySound `a3` (rec+0x24): start position of a streamed row (D2sound #10039). */
  readonly a3?: number | undefined
  /**
   * Port hold: keeps the record pending in state 0 until `setAsyncReady(handle)`. The faithful Async Only
   * mechanism is the `sampleState` option (row +0x86 load state, 0x6fb3932a–0x6fb3934e).
   */
  readonly asyncPending?: boolean | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly local?: boolean | undefined
  readonly volume?: number | undefined
  readonly overrideVol?: number | undefined
  /** Pre-selected single variant ID (used by async loader so `r.id` remains `soundId` until `StartSound`). */
  readonly prePickedVariantId?: number | undefined
}

/** Row input accepted by `SoundRecords113c` (the generated `SoundsRow113c`, or test rows). */
export interface SoundRecordRowInput113c {
  readonly id: number
  readonly sound: string
  readonly fileName: string
  readonly volume: number
  readonly groupSize: number
  readonly groupBase: number
  readonly loop: boolean | number
  readonly fadeIn: number
  readonly fadeOut: number
  readonly deferInst?: boolean | number | undefined
  readonly stopInst?: boolean | number | undefined
  readonly duration: number
  readonly compound?: number | undefined
  readonly reverb: boolean | number
  readonly falloff: number
  readonly cache: boolean | number
  readonly asyncOnly: boolean | number
  readonly priority: number
  readonly stream?: boolean | number | undefined
  readonly stereo?: boolean | number | undefined
  readonly tracking?: boolean | number | undefined
  readonly solo: boolean | number
  readonly musicVol?: boolean | number | undefined
  readonly block1?: number | undefined
  readonly block2?: number | undefined
  readonly block3?: number | undefined
  readonly nBlocks: number
}

/** Normalized internal row representation. */
export interface NormalizedSoundRow113c {
  readonly id: number
  readonly sound: string
  readonly fileName: string
  readonly isNoneWav: boolean
  readonly volume: number
  readonly groupSize: number
  readonly groupBase: number
  readonly loop: boolean
  readonly fadeIn: number
  readonly fadeOut: number
  readonly deferInst: boolean
  readonly stopInst: boolean
  readonly duration: number
  readonly compound: number
  readonly reverb: boolean
  readonly falloff: number
  readonly asyncOnly: boolean
  readonly priority: number
  readonly stream: boolean
  readonly stereo: number
  readonly tracking: boolean
  readonly solo: boolean
  readonly musicVol: boolean
  readonly block1: number
  readonly nBlocks: number
}

/** Why a Sounds.txt row has no PCM to start (all explicit, counted, never synthesized). */
export type SoundSampleUnavailable113c =
  /** FileName `none.wav`: LoadSound 0x6fb0ebc0 fails to open it → row +0x81 = 1 → StartSound returns 0 (0x6fb0d867). */
  | 'none.wav'
  /** The WAV is absent from every 1.13c MPQ (D9; the list is baker-generated). */
  | 'unshipped'
  /** Stream = 1 row owned by the streaming path (music / speech), not by an SFX pack. */
  | 'streamed'

/** Facts of the ORIGINAL 1.13c WAV of a Sounds.txt row (frames / sample rate of the source PCM). */
export type SoundSampleFacts113c =
  | { readonly kind: 'pcm'; readonly sampleRate: number; readonly frames: number; readonly channels: 1 | 2 }
  | { readonly kind: 'unavailable'; readonly reason: SoundSampleUnavailable113c }

/** Sample facts source: `undefined` means "not provided" and fails fast when the sound is started. */
export type SoundSampleFactsSource113c = (soundId: number) => SoundSampleFacts113c | undefined

type PcmFacts113c = Extract<SoundSampleFacts113c, { kind: 'pcm' }>

/** Inputs of UpdateChannel 0x6fb0d1d0 (incl. Music Vol, Positional Bias, and Occlusion). */
export interface ChannelInput113c {
  /** Record volume rec+0x1c (0..255). */
  readonly vol: number
  /** Sounds.txt Volume. */
  readonly volume: number
  /** D2sound #10001 master volume (0..100). */
  readonly master: number
  /** D2sound #10011 music volume (0..100, default 50). Applied when `musicVolRow === true` (`0x6fb0d242..0x6fb0d267`). */
  readonly musicVol?: number | undefined
  /** Sounds.txt row byte `+0x53` (`Music Vol` != 0). */
  readonly musicVolRow?: boolean | undefined
  readonly pauseDuck: number
  readonly soloDuck: number
  /** The record's id is in 1–15, 52–71 or 0x1231–0x125a (no pause duck). */
  readonly pauseExempt: boolean
  /** Sounds.txt Solo of the record's row (no solo duck). */
  readonly soloRow: boolean
  /** Record position (rec+0xc / +0x10 / +0x14). */
  readonly x: number
  readonly y: number
  readonly z: number
  readonly minDist: number
  readonly maxDist: number
  /** The record plays on a stereo channel (flags 1): #10047 / #10028 are skipped (0x6fb0d4a5–0x6fb0d4c7). */
  readonly stereoChannel?: boolean | undefined
  /** Smoothed wall/indoor occlusion float (`[rec+0x20]`, `0.0..1.0`, `0x6FB38440` -> `#10051` / `#10008`). */
  readonly occlusion?: number | undefined
  /** D2sound.#10059 sound mode (`0` = 2D, `1` = 3D DS3D, `2` = 3D EAX2). */
  readonly soundMode?: 0 | 1 | 2 | undefined
  /** D2sound.#10067 Positional Bias (`0..100`, default `50`, `0x6FB0D307..0x6FB0D3D4`). */
  readonly positionalBias?: number | undefined
  /** True when channel uses 3D/EAX2 hardware path (`flags & 4 && soundMode == 2`, skips 2D `#10008` occlusion). */
  readonly is3DChannel?: boolean | undefined
}

export interface ChannelOutput113c {
  /** Volume after master / ducks / falloff. */
  readonly v: number
  /** D2sound #10047 attenuation (0..255) and pan (0..255, 128 = centre); 255 / 128 on a stereo channel. */
  readonly att: number
  readonly pan: number
  /** Value given to D2sound #10008. */
  readonly v2: number
  /** DirectSound volume and pan in millibels. */
  readonly volMb: number
  readonly panMb: number
  /** Linear amplitudes `10^(mB/2000)` (0 at -10000 mB); the side opposite the pan is attenuated. */
  readonly left: number
  readonly right: number
}

/** One pool record (field offsets of the 0x59-byte 1.13c record). */
export interface SoundRecord {
  /** Pool index; records lie at `0x6fbbf2f8 + slot·0x59`, so slot order is address order. */
  readonly slot: number
  /** Initial requested sound id before variant pick. */
  readonly rootId: number
  /** +4: Sounds id; StartSound replaces it with the variant pick. */
  id: number
  /** +8 */
  readonly handle: number
  /** +0xc / +0x10 / +0x14 (f32) and +0x18 dist² (f32, x / y clamped). */
  x: number
  y: number
  z: number
  dist2: number
  /** World coordinates (when played with `{ x, y }` or updated via `setSoundPos`). */
  worldX: number
  worldY: number
  local: boolean
  /** +0x1c, 0..255 */
  vol: number
  /** +0x24 */
  a3: number
  /** +0x28: attached units (D2sound list; #10034 prepends, no de-duplication). */
  units: SoundUnitRef113c[]
  /** +0x2c: the channel index (0..15), −1 = none. */
  channel: number
  /** Backend voice id of the channel's current playback, 0 = none. */
  voice: number
  /** +0x30: 0 pending, 1 playing, 2 stopped. */
  state: 0 | 1 | 2
  /** +0x34 (u32) */
  readonly start: number
  /** +0x38 */
  readonly a2: number
  /** +0x3c (byte) */
  priority: number
  /** +0x3d */
  stop: boolean
  /** +0x41: position saved by StopChannel (#10032: stream position, 0 for non-streamed buffers). */
  savedPos: number
  /** +0x45 / +0x49 / +0x4d / +0x51 / +0x55 */
  fading: boolean
  fsv: number
  ft: number
  fs: number
  fe: number
  /** Port: tick and frame offset the voice started at, and the facts of the playing sample. */
  playTick: number
  playOffset: number
  facts: PcmFacts113c | null
  /** `+0x20`: smoothed wall/indoor occlusion float (`0.0..0.5`, ramps ±0.05/tick, `0x6FB38440` / `0x6FB38DD0`). */
  occlusion: number
  /** Port hold (`PlaySoundOptions.asyncPending`). */
  asyncPending: boolean
  /** Pre-selected variant ID rolled by async loader before `StartSound`. */
  prePickedVariantId: number | undefined
}

/** A D2Client channel (`0x6fbc75c0 + 0x20·index`: handle, flags, record). */
export interface SoundChannel113c {
  readonly index: number
  /** +4: 1 = stereo channel, 0 = 2D mono channel (2D sound mode). */
  readonly flags: 0 | 1
  /** +8 */
  record: SoundRecord | null
}

export interface SoundRecordsOptions {
  /** The local player's seed stream (unit +0x20 / +0x24, used by 0x6fb39640 and 0x6fb0ee70). Required for variant groups. */
  readonly rng?: D2Rng | undefined
  /** D2sound #10001 master volume, 0..100 (default 100). */
  readonly master?: (() => number) | undefined
  /** D2sound #10011 music volume, 0..100 (default 50). */
  readonly musicVolume?: (() => number) | undefined
  /** D2sound #10067 positional bias, 0..100 (default 50). */
  readonly positionalBias?: (() => number) | undefined
  /** D2Common.#10839(gpPlayer, unit, 0x2) wall/LOS occlusion predicate (`0x6FB38440`). */
  readonly isLineOfSightBlocked?: ((unit: SoundUnitRef113c) => boolean) | undefined
  /** SoundEnviron[playerEnv].Indoors predicate for thunder (`0xCA`) occlusion (`0x6FB38440`). */
  readonly isPlayerIndoors?: (() => boolean) | undefined
  /** The pause test of 0x6fb39449 (local game with a menu open); always false online (default). */
  readonly paused?: (() => boolean) | undefined
  /** The local player's sub-tile position (D2Common #10628 of `[0x6fbcbbfc]`). Required for unit-attached sounds. */
  readonly listenerPos?: (() => { x: number; y: number }) | undefined
  readonly voices?: SoundVoiceBackend | undefined
  readonly rows?: readonly SoundRecordRowInput113c[] | undefined
  readonly rowCount?: number | undefined
  /** Facts of the original WAV per Sounds.txt id. REQUIRED before any record reaches StartSound. */
  readonly sampleFacts?: SoundSampleFactsSource113c | undefined
  /** Load state of a sample (row +0x86): `'loading'` fails StartSound and keeps an Async Only record pending. Default: all resident. */
  readonly sampleState?: ((soundId: number) => 'ready' | 'loading') | undefined
  /** Called for every start that fails because the sample is unavailable (counts are always kept). */
  readonly onUnavailable?: ((soundId: number, reason: SoundSampleUnavailable113c) => void) | undefined
  /** D2sound.#10059 sound mode (`0` = 2D default, `1` = 3D DirectSound3D, `2` = 3D EAX). */
  readonly soundMode?: (() => 0 | 1 | 2) | (0 | 1 | 2) | undefined
}

/** Read-only view of a record, for tests and tools. */
export interface SoundRecordView {
  readonly handle: number
  readonly id: number
  readonly rootId: number
  readonly state: 0 | 1 | 2
  readonly vol: number
  readonly fading: boolean
  readonly stop: boolean
  readonly voice: number
  /** Channel index 0..15 (0..3 stereo partition), −1 = none. */
  readonly channel: number
  readonly x: number
  readonly y: number
  readonly z: number
  readonly worldX: number
  readonly worldY: number
  readonly pan: number
  readonly attenuationDb: number
  readonly delayRemainingTicks: number
  readonly dist2: number
  readonly priority: number
  readonly start: number
  readonly savedPos: number
  readonly occlusion: number
  readonly units: readonly SoundUnitRef113c[]
  readonly asyncPending: boolean
}

/** Minimal record-pool interface consumed by `SoundEnviron113c`. */
export interface SoundRecordsLike113c {
  getSoundMode(): 0 | 1 | 2
  setSoundMode(mode: 0 | 1 | 2): void
  setEaxPreset(preset: SoundEnvironEaxPresetLike113c | null, envIdx?: number): void
  play(id: number, options?: PlaySoundOptions): number
  setSoundPos(handle: number, x: number, y: number, z?: number): boolean
  record(handle: number): SoundRecordView | undefined
  fade(handle: number, duration: number, target: number): void
  setVolume(handle: number, vol: number): void
  getVolume(handle: number): number
  stop(handle: number): void
  stopImmediate(handle: number): void
  stopAmbienceExcept113c(keepId1: number, keepId2: number): void
  stopEventsExcept113c(keepId1: number, keepId2?: number): void
}

/**
 * Internal host interface satisfied directly by `SoundRecords113c` (`this`)
 * so extracted update/channel/conflict helpers allocate zero wrappers.
 */
export interface SoundRecordsContext {
  readonly rng: D2Rng | undefined
  musicVolumeOf: () => number
  positionalBiasOf: () => number
  readonly pausedOf: () => boolean
  readonly listenerPosOf: (() => { x: number; y: number }) | undefined
  voicesValue: SoundVoiceBackend
  readonly sampleFactsOf: SoundSampleFactsSource113c | undefined
  readonly sampleStateOf: ((soundId: number) => 'ready' | 'loading') | undefined
  readonly onUnavailable: ((soundId: number, reason: SoundSampleUnavailable113c) => void) | undefined
  readonly unavailable: Record<SoundSampleUnavailable113c, number>
  readonly pool: (SoundRecord | null)[]
  readonly channels: readonly SoundChannel113c[]
  active: SoundRecord[]
  readonly scratchFree: SoundRecord[]
  readonly scratchFreeSet: Set<SoundRecord>
  clock: number
  pauseDuckValue: number
  soloDuckValue: number
  lastDuckNow: number
  nextVoice: number
  externalSoloActive: boolean
  readonly voiceReverbMix: Map<number, number>
  getSoundMode(): 0 | 1 | 2
  computeOcclusionFor(row: NormalizedSoundRow113c, unit: SoundUnitRef113c | null): number
  recentOf(id: number): [number, number]
  master(): number
  row(id: number): NormalizedSoundRow113c
  stopWithFade(r: SoundRecord): void
}
