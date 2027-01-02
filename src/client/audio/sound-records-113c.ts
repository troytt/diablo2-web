/**
 * The 1.13c D2Client sound-record layer and the D2sound output math it drives.
 *
 * D2Client keeps a pool of 200 sound records (0x59 bytes each at 0x6fbbf2f8). PlaySound 0x6fb38a70
 * fills one and returns a handle; SoundUpdate 0x6fb38dd0 (once per SoundTick 0x6fb0f020, after the
 * ambient manager) starts, fades, stops and frees records and pushes each playing one to its
 * channel through UpdateChannel 0x6fb0d1d0; Fn_6fb0d080 (right after SoundUpdate) retires the
 * one-shots whose buffer has ended; then the clock `[0x6fbcc268]` advances.
 *
 * Decision for the port: the logic never looks at WebAudio. Handles, timers, fades and RNG draws
 * are identical whether the AudioContext exists, is suspended or muted; only the audible output
 * goes through {@link SoundVoiceBackend}.
 *
 * Implemented 1.13c binary mechanics (`D2Client.dll`, `D2sound.dll`, `D2Common.dll` 1.13c; the
 * reverse-engineering notes are in `kb/audio/sound-records-113c.md`):
 * - 200-record pool (AllocRec 0x6fb37d80 scans `0x6fbbf2f8..0x6fbc3880` step `0x59`; new records are
 *   prepended to the active list `[0x6fbcbf30]`, D2sound #10034) and the 25 Hz `SoundTick` clock.
 * - Active-list bubble sort 0x6fb38e00..0x6fb38e6c: priority desc, dist² asc, start desc, address desc.
 * - `pickVariant` 0x6fb0ee70 with the 2-slot `recent` anti-repeat history of the requested row.
 * - StartSound 0x6fb0d7a0: the variant pick is stored in the record at once (0x6fb0d7dd); the same-id
 *   `< 2`-tick debounce compares the SCHEDULED start ticks unsigned, `(u32)(rec.start − other.start) < 2`,
 *   against the earliest-start playing channel of that id (FindChannel 0x6fb0cc10), skipped when that
 *   record is flagged stop, and blocks iff `other.priority ≥ rec.priority` (0x6fb0d7e4–0x6fb0d808);
 *   `recent` is updated right after it (0x6fb0d82e–0x6fb0d837), before the sample check.
 * - 16 channels = 4 stereo (flags 1) + 12 mono 2D (flags 0) (init 0x6fb0d577); a record uses the
 *   partition of its row's `Stereo` (0x6fb0d87c–0x6fb0d8a7) and AllocChannel 0x6fb0ce70 only looks at
 *   that partition: a free channel first, else the victim min priority → max dist² → min start → min
 *   address, stolen iff `request.priority > victim.priority`, or equal and `victim.address < request.address`
 *   (0x6fb0cf14–0x6fb0cf33).
 * - Defer Inst / Stop Inst 0x6fb39214..0x6fb392ac: FindGroupConflict 0x6fb37c30 (same groupBase, playing,
 *   earliest start, unit-filtered) when either flag is set; FindSpeechConflict 0x6fb37bd0 (ids
 *   2934..4656) whenever the record has exactly one unit, regardless of the flags; a Defer row without
 *   units at a non-zero position skips the check; on a conflict Stop Inst flags ONE conflicting record
 *   stop and frees it, otherwise the NEW record is flagged stop and freed (0x6fb3929e–0x6fb392ac).
 * - Compound 0x6fb38ac8 → 0x6fb37fe0: the first active record of the same groupBase with stop == 0 and
 *   `Compound < 0` or `(u32)(now − start) ≤ Compound` is reused.
 * - `+80` local-player boost 0x6fb38b72 `add byte ptr [esi+0x3c],0x50`: a byte add (wraps), applied to
 *   new and Compound-reused records.
 * - SetSoundPos 0x6fb38ba0: `pos = (x, y, z + 640)` on any record (no unit check, no channel update).
 * - Unit positions 0x6fb37f30 in screen coordinates `(Δcx, 2·Δcy, 640)` from D2Common #10628 client
 *   coordinates (`cx = (X32 − Y32) >> 1`, `cy = (X32 + Y32) >> 2`, `X32 = ⌊subtile·32⌋`), with the
 *   sound-2599 (`object_river`) projection; Tracking 0x6fb38f6f re-syncs to the closest unit.
 * - Sample starts: a non-streamed buffer always starts at position 0 (D2sound #10005 / #10069) and its
 *   saved position is 0 (#10032 returns 0 without a stream), so only streamed rows resume; `nBlocks == 1`
 *   rows loop from `Block 1` (StartSound 0x6fb0d8d4–0x6fb0d8e4, #10050).
 * - Fade 0x6fb38230 is ignored for records with two or more units (0x6fb38266 → 0x6fb37e90).
 * - soloDuck (70 % floor) and pauseDuck 0x6fb39449..0x6fb3957e; UpdateChannel 0x6fb0d1d0 output.
 *
 * Sample facts (PROJECT.md override iv): the record layer never synthesizes a duration. The facts of the
 * ORIGINAL 1.13c WAV (frames / sample rate / channels) are injected through `sampleFacts`; a missing source
 * or a missing entry for a played sound throws; `none.wav` rows (1.13c: LoadSound 0x6fb0ebc0 fails, row
 * +0x81 = 1, StartSound returns 0 at 0x6fb0d867) and source-declared unavailable samples fail the start
 * explicitly and are counted (`unavailableCounts()`).
 */

import {
  SOUNDS_113C,
  SOUNDS_ROW_COUNT_113C,
  getSounds113cRevision,
} from '../../common/audio/sounds-113c.ts'
import type { D2Rng } from '../../common/rng/d2-rng.ts'
import type { SoundEnvironEaxPreset113c } from './sound-environ-113c.ts'
import {
  attachUnit,
  bufferEnded,
  detachOneUnitFromRecord,
  fadeRecord,
  freeRecord,
  pickVariant,
  stopWithFade as stopWithFadeImpl,
  unitPosition,
  updateChannel,
  updateSoundRecords,
} from './sound-records-helpers.ts'
import {
  LOCAL_PLAYER_PRIORITY_BOOST_113C,
  LOCAL_SPEECH_SOUND_RANGE_113C,
  NO_UNIT_Z,
  SILENT_SOUND_VOICES,
  SOUND_MAX_CHANNELS,
  SOUND_POS_Z,
  SOUND_RECORD_POOL_SIZE,
  SOUND_STEREO_CHANNELS_113C,
  computeSoundOcclusion113c,
  defaultBakedSampleFacts113c,
  falloffMaxDist,
  normalizeRow,
  sameUnit,
  setPos,
} from './sound-records-tables.ts'
import type {
  NormalizedSoundRow113c,
  PlaySoundOptions,
  SoundChannel113c,
  SoundRecord,
  SoundRecordsContext,
  SoundRecordsOptions,
  SoundRecordView,
  SoundSampleFactsSource113c,
  SoundSampleUnavailable113c,
  SoundUnitRef113c,
  SoundVoiceBackend,
} from './sound-records-types.ts'

export {
  D9_UNSHIPPED_MONSTER_SOUND_IDS_113C,
  D9_UNSHIPPED_SOUND_IDS_113C,
  D9_UNSHIPPED_SOUND_IDS_SET_113C,
  D9_UNSHIPPED_SPEECH_IDS_113C,
  D9_UNSHIPPED_SPEECH_SOUND_IDS_113C,
  isUnshippedSoundId113c,
} from '../../common/audio/speech-index-113c.ts'
export {
  FALLOFF_MAX_DIST,
  FALLOFF_MAX_DIST_DEFAULT,
  FALLOFF_MIN_DIST,
  FALLOFF_MIN_DIST_DEFAULT,
  LOCAL_PLAYER_PRIORITY_BOOST_113C,
  LOCAL_SPEECH_SOUND_RANGE_113C,
  SILENT_SOUND_VOICES,
  SOUND_MAX_CHANNELS,
  SOUND_RECORD_POOL_SIZE,
  SOUND_STEREO_CHANNELS_113C,
  SOUND_TICKS_PER_SECOND,
  attenuationPan113c,
  channelOutput113c,
  computeSoundOcclusion113c,
  isPauseDuckExempt113c,
  unitClientCoords113c,
  unitSoundPosition113c,
} from './sound-records-tables.ts'
export type {
  ChannelInput113c,
  ChannelOutput113c,
  PlaySoundOptions,
  SoundRecordRowInput113c,
  SoundRecordView,
  SoundRecordsOptions,
  SoundSampleFacts113c,
  SoundSampleFactsSource113c,
  SoundSampleUnavailable113c,
  SoundUnitRef113c,
  SoundVoiceBackend,
  SoundsRow113c,
} from './sound-records-types.ts'

export class SoundRecords113c implements SoundRecordsContext {
  /** @internal */ readonly rng: D2Rng | undefined
  private readonly masterOf: () => number
  /** @internal */ musicVolumeOf: () => number
  /** @internal */ positionalBiasOf: () => number
  private isLosBlockedOf: ((unit: SoundUnitRef113c) => boolean) | undefined
  private isPlayerIndoorsOf: (() => boolean) | undefined
  /** @internal */ readonly pausedOf: () => boolean
  /** @internal */ readonly listenerPosOf: (() => { x: number; y: number }) | undefined
  private explicitListener: { x: number; y: number } | null = null
  /** @internal */ voicesValue: SoundVoiceBackend
  private readonly rows = new Map<number, NormalizedSoundRow113c>()
  private readonly rowCount: number
  /** @internal */ readonly sampleFactsOf: SoundSampleFactsSource113c | undefined
  /** @internal */ readonly sampleStateOf: ((soundId: number) => 'ready' | 'loading') | undefined
  /** @internal */ readonly onUnavailable: ((soundId: number, reason: SoundSampleUnavailable113c) => void) | undefined
  /** @internal */ readonly unavailable: Record<SoundSampleUnavailable113c, number> = { 'none.wav': 0, unshipped: 0, streamed: 0 }
  /** @internal */ readonly pool: (SoundRecord | null)[] = new Array<SoundRecord | null>(SOUND_RECORD_POOL_SIZE).fill(null)
  /** @internal */ readonly channels: readonly SoundChannel113c[] = Array.from({ length: SOUND_MAX_CHANNELS }, (_, index) => ({
    index,
    flags: index < SOUND_STEREO_CHANNELS_113C ? 1 : 0,
    record: null,
  }))
  /** Active list `[0x6fbcbf30]`. */
  /** @internal */ active: SoundRecord[] = []
  /** @internal */ readonly scratchFree: SoundRecord[] = []
  /** @internal */ readonly scratchFreeSet = new Set<SoundRecord>()
  /** Row +0x64 / +0x68 recent picks, by requested id; zeroed by the per-game table reload. */
  private readonly recent = new Map<number, [number, number]>()
  /** `[0x6fbcc268]` (u32) */
  /** @internal */ clock = 0
  /** `[0x6fbcbf38]` */
  private handleCounter = 0
  /** `[0x6fb91374]` / `[0x6fb91378]` (.data 100, never reset) and `[0x6fbcbf3c]` (bss). */
  /** @internal */ pauseDuckValue = 100
  /** @internal */ soloDuckValue = 100
  /** @internal */ lastDuckNow = 0
  /** @internal */ nextVoice = 1
  /** @internal */ externalSoloActive = false
  private soundModeValue: 0 | 1 | 2 = 0
  private readonly soundModeOf: (() => 0 | 1 | 2) | undefined
  private eaxPresetValue: SoundEnvironEaxPreset113c | null = null
  private eaxEnvIdxValue = 0
  /** @internal */ readonly voiceReverbMix = new Map<number, number>()
  private readonly usesGlobalSounds: boolean
  private syncedSoundsRev = -1

  constructor(options?: SoundRecordsOptions) {
    this.rng = options?.rng
    this.masterOf = options?.master ?? (() => 100)
    this.musicVolumeOf = options?.musicVolume ?? (() => 50)
    this.positionalBiasOf = options?.positionalBias ?? (() => 50)
    this.isLosBlockedOf = options?.isLineOfSightBlocked
    this.isPlayerIndoorsOf = options?.isPlayerIndoors
    this.pausedOf = options?.paused ?? (() => false)
    this.listenerPosOf = options?.listenerPos
    this.voicesValue = options?.voices ?? SILENT_SOUND_VOICES
    this.usesGlobalSounds = options?.rows === undefined || options.rows === SOUNDS_113C
    if (this.usesGlobalSounds) {
      this.syncGlobalRows()
    } else {
      for (const row of options!.rows!) this.rows.set(row.id, normalizeRow(row))
    }
    this.rowCount = options?.rowCount ?? SOUNDS_ROW_COUNT_113C
    this.sampleFactsOf =
      options?.sampleFacts ??
      (options?.rows === undefined ? defaultBakedSampleFacts113c : undefined)
    this.sampleStateOf = options?.sampleState
    this.onUnavailable = options?.onUnavailable
    if (typeof options?.soundMode === 'function') {
      this.soundModeOf = options.soundMode
    } else if (options?.soundMode === 1 || options?.soundMode === 2) {
      this.soundModeValue = options.soundMode
    }
  }

  /** Creates a `SoundRecords113c` instance over all 4,699 rows of `SOUNDS_113C`. */
  static fromSounds113c(options: Omit<SoundRecordsOptions, 'rows'> = {}): SoundRecords113c {
    return new SoundRecords113c({ ...options, rows: SOUNDS_113C })
  }

  /** Sets the explicit listener world position `(x, y)` for coordinate-based playback and `setSoundPos`. */
  setListenerPosition(x: number, y: number): void {
    this.explicitListener = { x: Math.trunc(x), y: Math.trunc(y) }
  }

  /** Returns the current listener world position `(x, y)`. */
  getListenerPosition(): { x: number; y: number } {
    if (this.explicitListener !== null) return this.explicitListener
    if (this.listenerPosOf !== undefined) return this.listenerPosOf()
    return { x: 0, y: 0 }
  }

  /** Sound clock (`now` of PlaySound / Fade / SoundUpdate). */
  get now(): number {
    return this.clock
  }

  get pauseDuck(): number {
    return this.pauseDuckValue
  }

  get soloDuck(): number {
    return this.soloDuckValue
  }

  /** Sets the external Solo=1 state (`[0x6fb91378]` ramp target) so `update()` steps `soloDuck` by ±2/tick (`0x6fb39449..0x6fb3957e`). */
  setExternalSoloActive(active: boolean): void {
    this.externalSoloActive = Boolean(active)
  }

  /** Immediately activates or clears external Solo=1 ducking (70% floor) and updates active channels. */
  setSoloActive(active: boolean): void {
    this.externalSoloActive = Boolean(active)
    this.soloDuckValue = this.externalSoloActive ? 70 : 100
    for (const r of this.active) {
      if (r.state === 1) {
        updateChannel(this, r, this.row(r.id))
      }
    }
  }

  /** Sets Solo=1 ducking by boolean or percentage/ratio (`70` or `0.7`). */
  setSoloDuck(active: boolean | number): void {
    if (typeof active === 'number') {
      const pct = active > 1 ? Math.max(0, Math.min(100, Math.round(active))) : Math.max(0, Math.min(100, Math.round(active * 100)))
      this.externalSoloActive = pct < 100
      this.soloDuckValue = pct
      for (const r of this.active) {
        if (r.state === 1) {
          updateChannel(this, r, this.row(r.id))
        }
      }
    } else {
      this.setSoloActive(active)
    }
  }

  /** Returns the resolved sound ID of `handle` (after variant pick), or 0 if not found. */
  getRecordSoundId(handle: number): number {
    return this.find(handle)?.id ?? 0
  }

  /** Channels currently holding a record (`0..SOUND_MAX_CHANNELS`). */
  activeChannelCount(): number {
    let count = 0
    for (const ch of this.channels) if (ch.record !== null) count += 1
    return count
  }

  /** Starts that failed because the sample is unavailable, per reason (explicit, never synthesized). */
  unavailableCounts(): Readonly<Record<SoundSampleUnavailable113c, number>> {
    return { ...this.unavailable }
  }

  /** Replaces the output backend (stops nothing; call between games or before the first). */
  setVoices(voices: SoundVoiceBackend): void {
    this.voicesValue = voices
  }

  /** D2sound.#10059 (`0x6fabd324`): returns current sound mode (`0` = 2D, `1` = 3D DirectSound3D, `2` = 3D EAX). */
  getSoundMode(): 0 | 1 | 2 {
    if (this.soundModeOf !== undefined) return this.soundModeOf()
    return this.soundModeValue
  }

  /** Sets `D2sound.#10059` sound mode (`0` = 2D, `1` = 3D DirectSound3D, `2` = 3D EAX). */
  setSoundMode(mode: 0 | 1 | 2): void {
    this.soundModeValue = mode === 2 ? 2 : mode === 1 ? 1 : 0
  }

  /** Convenience toggle for 3D/EAX sound mode (`true` -> mode `2`, `false` -> mode `0`). */
  set3DSound(enabled: boolean): void {
    this.setSoundMode(enabled ? 2 : 0)
  }

  /** Returns `true` when 3D/EAX sound mode (`D2sound.#10059 == 2`) is active. */
  is3DSound(): boolean {
    return this.getSoundMode() === 2
  }

  /** D2Client.dll 0x6fb0cf90 -> D2sound.#10058: applies the active `SoundEnviron.txt` EAX preset. */
  setEaxPreset(preset: SoundEnvironEaxPreset113c | null, envIdx = 0): void {
    this.eaxPresetValue = preset
    this.eaxEnvIdxValue = envIdx
    this.voicesValue.setEaxPreset?.(preset, envIdx)
  }

  /** Returns the currently active `SoundEnviron.txt` EAX preset (or `null` when none / 2D mode). */
  getEaxPreset(): SoundEnvironEaxPreset113c | null {
    return this.eaxPresetValue
  }

  /** Returns the `SoundEnv` index (`0..49`) of the currently active EAX preset. */
  getEaxEnvIndex(): number {
    return this.eaxEnvIdxValue
  }

  /** Returns `true` when `Sounds.txt` row `soundId` has `Reverb = 1` (`+0x4b`). */
  isReverbRow(soundId: number): boolean {
    return this.lookupRow(soundId)?.reverb === true
  }

  /** Sets `D2sound.#10011` music volume provider (`0..100`). */
  setMusicVolumeProvider(fn: () => number): void {
    this.musicVolumeOf = fn
  }

  /** Sets `D2sound.#10067` positional bias provider (`0..100`). */
  setPositionalBiasProvider(fn: () => number): void {
    this.positionalBiasOf = fn
  }

  /** Sets `D2Common.#10839(gpPlayer, unit, 2)` wall/LOS blockage checker (`0x6FB38440`). */
  setLineOfSightBlockedChecker(fn: ((unit: SoundUnitRef113c) => boolean) | undefined): void {
    this.isLosBlockedOf = fn
  }

  /** Sets `SoundEnviron[playerEnv].Indoors` checker (`0x6FB38440` thunder occlusion). */
  setPlayerIndoorsChecker(fn: (() => boolean) | undefined): void {
    this.isPlayerIndoorsOf = fn
  }

  /** Returns current `voiceReverbMix` map size (diagnostic for leak checks, `0x6FB380E0`). */
  getVoiceReverbMixMapSize(): number {
    return this.voiceReverbMix.size
  }

  /** Computes `D2Client.dll 0x6FB38440` (`ComputeOcclusion`) for `(row, unit)`. */
  computeOcclusionFor(row: NormalizedSoundRow113c, unit: SoundUnitRef113c | null): number {
    const indoors = this.isPlayerIndoorsOf?.() === true
    const blocked = unit !== null && this.isLosBlockedOf !== undefined ? this.isLosBlockedOf(unit) === true : false
    return computeSoundOcclusion113c(row, unit, indoors, blocked)
  }

  /** Deterministically picks a variant id for `id` using the same 1.13c RNG (`0x6FB0EE70`). */
  peekOrPickVariantId(id: number, a2 = 0): number {
    const row = this.lookupRow(id)
    if (!row || (a2 & 1) !== 0 || row.groupSize <= 1 || this.rng === undefined) return id
    return pickVariant(this, id)
  }

  /** Returns the EAX wet reverb send mix (`1.0` or `0.0`) assigned to `voice` at `StartSound` (`0x6fb0d903..0x6fb0d921`). */
  getVoiceReverbMix(voice: number): number {
    return this.voiceReverbMix.get(voice) ?? 0
  }

  private toRecordView(r: SoundRecord): SoundRecordView {
    const row = this.lookupRow(r.id)
    const maxDist = falloffMaxDist(row?.falloff ?? 0)
    const d = Math.hypot(r.x, r.y)
    let pan = 0
    let attenuationDb = 0
    if (!r.local && (r.x !== 0 || r.y !== 0)) {
      pan = r.x === 0 ? 0 : Math.max(-1, Math.min(1, r.x / 400))
      attenuationDb = d >= maxDist ? -100 : -((d / maxDist) * 60)
    }
    const delayRemainingTicks = Math.max(0, (r.start >>> 0) - (this.clock >>> 0))
    return {
      handle: r.handle,
      id: r.id,
      rootId: r.rootId,
      state: r.state,
      vol: r.vol,
      fading: r.fading,
      stop: r.stop,
      voice: r.voice,
      channel: r.channel,
      x: r.x,
      y: r.y,
      z: r.z,
      worldX: r.worldX,
      worldY: r.worldY,
      pan,
      attenuationDb,
      delayRemainingTicks,
      dist2: r.dist2,
      priority: r.priority,
      start: r.start,
      savedPos: r.savedPos,
      occlusion: r.occlusion,
      units: [...r.units],
      asyncPending: r.asyncPending,
    }
  }

  /** Records in active-list order (sorted by the last update; records played since are at the front). */
  records(): SoundRecordView[] {
    const out: SoundRecordView[] = new Array(this.active.length)
    for (let i = 0; i < this.active.length; i += 1) {
      out[i] = this.toRecordView(this.active[i]!)
    }
    return out
  }

  hasActive(handle: number): boolean {
    if (handle === 0) return false
    const active = this.active
    for (let i = 0; i < active.length; i += 1) {
      if (active[i]!.handle === handle) return true
    }
    return false
  }

  record(handle: number): SoundRecordView | undefined {
    if (handle === 0) return undefined
    const active = this.active
    for (let i = 0; i < active.length; i += 1) {
      const r = active[i]!
      if (r.handle === handle) return this.toRecordView(r)
    }
    return undefined
  }

  get activeCount(): number {
    return this.active.length
  }

  /** Returns the 2-slot recent variant pick history `[mostRecent, secondMostRecent]` for `id`. */
  recentOf(id: number): [number, number] {
    let recent = this.recent.get(id)
    if (recent === undefined) {
      recent = [0, 0]
      this.recent.set(id, recent)
    }
    return recent
  }

  /**
   * Per-game init 0x6fb0ef90 (with the StopAll 0x6fb38d20 of the previous game's exit): every record
   * freed, Sounds.txt reloaded (recent picks zeroed), handle counter and clock reset to 0.
   */
  gameInit(): void {
    this.stopAll()
    this.recent.clear()
    this.voiceReverbMix.clear()
    this.handleCounter = 0
    this.clock = 0
  }

  /** StopAll 0x6fb38d20 (game exit): every channel stopped and every record freed. */
  stopAll(): void {
    for (const r of this.active) freeRecord(this, r)
    this.active = []
    this.voiceReverbMix.clear()
  }

  /**
   * PlaySound 0x6fb38a70 (`unit`, `delay`, `a2`, `a3`).
   *
   * @returns the handle, or 0 when `id ≤ 0` (0x6fb38a81), the row's Volume is 0 (0x6fb38ab7) or the pool is
   *   full (AllocRec 0x6fb37d80). A `none.wav` row allocates a record like any other; its start fails in the
   *   first SoundUpdate. The return value never depends on master volume, mute or WebAudio.
   */
  play(id: number, options: PlaySoundOptions = {}): number {
    if (!Number.isInteger(id)) throw new Error(`SoundRecords113c.play: id ${String(id)}`)
    if (id <= 0) return 0 // 0x6fb38a81
    if (id >= this.rowCount) {
      throw new Error(`SoundRecords113c.play: id ${String(id)} ≥ ${String(this.rowCount)} (1.13c dereferences a NULL row)`)
    }
    const row = this.row(id)
    if (row.volume === 0) return 0 // 0x6fb38ab7
    const delay = options.delayTicks ?? 0
    if (!Number.isInteger(delay) || delay < 0) throw new Error(`SoundRecords113c.play: delay ${String(delay)}`)
    const a2 = options.a2 ?? 0
    const a3 = options.a3 ?? 0
    if (!Number.isInteger(a2) || !Number.isInteger(a3)) throw new Error(`SoundRecords113c.play: a2 ${String(a2)} / a3 ${String(a3)}`)
    const unit = options.unit ?? null
    const now = this.clock

    // Compound 0x6fb38ac8 → 0x6fb37fe0: reuse the first active record of the group (any state, stop == 0)
    // within `Compound` ticks (unsigned age) or without an age limit for a negative Compound.
    if (row.compound !== 0) {
      const existing = this.active.find((cand) => {
        if (this.row(cand.id).groupBase !== row.groupBase || cand.stop) return false
        return row.compound < 0 || ((now - cand.start) >>> 0) <= row.compound
      })
      if (existing !== undefined) {
        attachUnit(existing, unit) // jumps to 0x6fb38b6a
        return existing.handle
      }
    }

    const slot = this.pool.indexOf(null) // AllocRec 0x6fb37d80: first free record
    if (slot < 0) return 0
    this.handleCounter += 1
    const isLocal = Boolean(options.local ?? unit?.isLocalPlayer)
    const explicitVol = options.volume ?? options.overrideVol
    const initialVol =
      explicitVol !== undefined && Number.isFinite(explicitVol) && explicitVol > 0
        ? Math.max(0, Math.min(255, Math.trunc(explicitVol)))
        : 255
    const r: SoundRecord = {
      slot,
      rootId: id,
      id,
      handle: this.handleCounter,
      x: 0,
      y: 0,
      z: 0,
      dist2: 0,
      worldX: 0,
      worldY: 0,
      local: isLocal,
      vol: initialVol, // 0x6fb38b17
      a3, // 0x6fb38b14
      units: [],
      channel: -1,
      voice: 0,
      state: 0,
      start: (now + delay) >>> 0, // 0x6fb38b0a / 0x6fb38b11
      a2, // 0x6fb38b03
      priority: ((row.priority & 0xff) + (options.local === true && unit === null ? LOCAL_PLAYER_PRIORITY_BOOST_113C : 0)) & 0xff, // 0x6fb38b1e
      stop: false,
      savedPos: 0,
      fading: false,
      fsv: 0,
      ft: 0,
      fs: 0,
      fe: 0,
      playTick: 0,
      playOffset: 0,
      facts: null,
      // D2Client.dll 0x6FB38B0C..0x6FB38B65 -> 0x6FB38440: immediately initialize occlusion [rec+0x20] when unit != NULL
      occlusion: unit !== null ? this.computeOcclusionFor(row, unit) : 0,
      asyncPending: options.asyncPending ?? false,
      prePickedVariantId: options.prePickedVariantId,
    }
    if (unit !== null) {
      const p = unitPosition(this, unit, id) // 0x6fb38b26–0x6fb38b35
      r.worldX = unit.x !== undefined ? Math.trunc(unit.x) : p.x
      r.worldY = unit.y !== undefined ? Math.trunc(unit.y) : p.y
      setPos(r, p.x, p.y, p.z)
    } else if (
      options.x !== undefined &&
      options.y !== undefined &&
      Number.isFinite(options.x) &&
      Number.isFinite(options.y)
    ) {
      const wx = Math.trunc(options.x)
      const wy = Math.trunc(options.y)
      r.worldX = wx
      r.worldY = wy
      if (isLocal) {
        setPos(r, 0, 0, NO_UNIT_Z)
      } else if (this.explicitListener !== null) {
        setPos(r, wx - this.explicitListener.x, wy - this.explicitListener.y, SOUND_POS_Z)
      } else {
        setPos(r, wx, wy, SOUND_POS_Z)
      }
    } else {
      setPos(r, 0, 0, NO_UNIT_Z) // 0x6fb38b47–0x6fb38b65
    }
    this.pool[slot] = r
    this.active.unshift(r) // D2sound #10034 prepends to [0x6fbcbf30]
    attachUnit(r, unit)
    // D2Client.dll 0x6FB38A70: always leave state=0 (pending); variant pick and channel start run in SoundUpdate (0x6FB38DD0).
    return r.handle
  }

  /**
   * SetSoundPos 0x6fb38ba0: finds the handle in the active list and sets `pos = (x, y, z + 640)` from the
   * integer arguments (`fild`). No unit check and no channel update (gains follow in the next update).
   *
   * @returns whether the handle was found (0 / unknown handles are ignored).
   */
  setSoundPos(handle: number, x: number, y: number, z = 0): boolean {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) {
      throw new Error(`SoundRecords113c.setSoundPos: integer coordinates required (${String(x)}, ${String(y)}, ${String(z)})`)
    }
    if (handle === 0) return false // 0x6fb38ba3
    const r = this.find(handle)
    if (r === undefined) return false
    r.worldX = x
    r.worldY = y
    if (this.explicitListener !== null) {
      setPos(r, x - this.explicitListener.x, y - this.explicitListener.y, z + SOUND_POS_Z)
    } else {
      setPos(r, x, y, z + SOUND_POS_Z)
    }
    return true
  }

  /** Alias of {@link setSoundPos}. */
  setPos(handle: number, x: number, y: number, z = 0): boolean {
    return this.setSoundPos(handle, x, y, z)
  }

  /** Releases a record held by `PlaySoundOptions.asyncPending` (port hold). */
  setAsyncReady(handle: number): void {
    const r = this.find(handle)
    if (r !== undefined) r.asyncPending = false
  }

  /** Stores a deferred single-variant pick for an async-pending record (`0x6FB0EBC0`). */
  setPrePickedVariantId(handle: number, variantId: number): void {
    const r = this.find(handle)
    if (r !== undefined) r.prePickedVariantId = variantId
  }

  /** SetVolume 0x6fb37ed0 (rec+0x1c). */
  setVolume(handle: number, vol: number): void {
    const r = this.find(handle)
    if (r !== undefined) r.vol = vol
  }

  /** GetVolume 0x6fb37f00: rec+0x1c, or 0 for an unknown handle. */
  getVolume(handle: number): number {
    return this.find(handle)?.vol ?? 0
  }

  /** Fade 0x6fb38230 (`a3` = 0 on every path the port uses). */
  fade(handle: number, duration: number, target: number): void {
    const r = this.find(handle)
    if (r === undefined) return
    fadeRecord(this, r, duration, target)
  }

  /** StopSound 0x6fb38bf0 → StopWithFade 0x6fb38550; no-op for h = 0 or an unknown handle. */
  stop(handle: number): void {
    if (handle === 0) return
    const r = this.find(handle)
    if (r === undefined) return
    this.stopWithFade(r)
  }

  /** Immediate stop (bypasses Fade Out so destroyed missile emitters free their record on the next update). */
  stopImmediate(handle: number): void {
    if (handle === 0) return
    const r = this.find(handle)
    if (r === undefined) return
    r.stop = true
    r.fading = false
  }

  /**
   * 0x6fb38810: stops via `StopWithFade` (0x6fb38550) every active ambience record in `52..71` (`0x34..0x47`)
   * whose raw `row.groupBase` (`[row+0x60]`) equals neither raw `keepId1` nor raw `keepId2`
   * (args are compared directly without normalizing through `groupBase`, `0x6fb38856` / `0x6fb3887d`).
   */
  stopAmbienceExcept113c(keepId1: number, keepId2: number): void {
    for (const r of this.active) {
      if (r.id < 52 || r.id > 71) continue
      const grp = this.row(r.id).groupBase
      if (grp === keepId1 || grp === keepId2) continue
      this.stopWithFade(r)
    }
  }

  /**
   * 0x6fb38770: stops via `StopWithFade` (0x6fb38550) every active environment event record in `72..201`
   * (`0x48..0xc9`) whose raw `row.groupBase` (`[row+0x60]`) equals neither raw `keepId1` nor raw `keepId2`
   * (args are NOT normalized through `groupBase`, `0x6fb387b6` / `0x6fb387dd` — preserves nested-group
   * semantics such as `event_lair_1` 138 where `row[138].groupBase === 134` and `row[139..142].groupBase === 138`).
   */
  stopEventsExcept113c(keepId1: number, keepId2 = 0): void {
    for (const r of this.active) {
      if (r.id < 72 || r.id > 201) continue
      const grp = this.row(r.id).groupBase
      if (grp === keepId1 || grp === keepId2) continue
      this.stopWithFade(r)
    }
  }

  /**
   * 0x6fb37b30: returns true when any active record with `state !== 2` has `id` in `2934..4656` (`0xb76..0x1230`).
   */
  isSpeechPlaying(): boolean {
    const [lo, hi] = LOCAL_SPEECH_SOUND_RANGE_113C
    for (const r of this.active) {
      if (r.state === 2) continue
      if (r.id >= lo && r.id <= hi) return true
    }
    return false
  }

  /**
   * D2Client.dll 0x6fb386f0..0x6fb3875e: stops via `StopWithFade` (0x6fb38550) every active speech
   * record strictly inside `2934..4656` (`0xb76..0x1230`), leaving unrelated SFX/ambience untouched.
   */
  stopSpeechRecords113c(): void {
    const [lo, hi] = LOCAL_SPEECH_SOUND_RANGE_113C
    for (const r of this.active) {
      if (r.id < lo || r.id > hi) continue
      this.stopWithFade(r)
    }
  }

  /**
   * D2Client.dll 0x6fb388b0..0x6fb3892f (`StopMusic`): stops via `StopWithFade` (0x6fb38550) every
   * active record in `musicRange` `4657..4684` (`[0x6fbcc25c..0x6fbcc260]`), leaving quest stingers
   * (`4685..4698`) and title music (`4699`) untouched.
   */
  stopMusicRecords113c(): void {
    for (const r of this.active) {
      if (r.id < 4657 || r.id > 4684) continue
      this.stopWithFade(r)
    }
  }

  /**
   * 0x6fad2623..0x6fad264c: resolves the variant group range `[groupBase, groupBase + leader.groupSize)`
   * using the GROUP LEADER row (`Sounds[groupBase]`) rather than the queried row, because non-leader
   * variant rows carry `groupSize = 1`.
   */
  private resolveSoundGroupRange(soundId: number): { readonly groupBase: number; readonly groupEnd: number } | null {
    const targetRow = this.lookupRow(soundId)
    if (targetRow === undefined) return null
    const groupBase = targetRow.groupBase
    const leaderRow = this.lookupRow(groupBase) ?? targetRow
    const groupEnd = groupBase + Math.max(1, leaderRow.groupSize)
    return { groupBase, groupEnd }
  }

  /**
   * 0x6fad25d0: returns true when `unit` already has an active, non-stopping record in `soundId`'s
   * variant group (`[groupBase, groupBase + leader.groupSize)`).
   */
  isUnitSoundPlaying(unit: SoundUnitRef113c, soundId: number): boolean {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return false
    const { groupBase, groupEnd } = range
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id >= groupBase && r.id < groupEnd && r.units.some((u) => sameUnit(u, unit))) {
        return true
      }
    }
    return false
  }

  /**
   * Returns true when any active, non-stopping unitless or local record exists in `soundId`'s
   * variant group (`[groupBase, groupBase + leader.groupSize)`).
   */
  isSoundGroupPlaying(soundId: number): boolean {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return false
    const { groupBase, groupEnd } = range
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id >= groupBase && r.id < groupEnd && (r.units.length === 0 || r.local)) {
        return true
      }
    }
    return false
  }

  /**
   * SetVolume 0x6fb37ed0 on active records in `soundId`'s variant group attached to `unit`
   * (used by `UpdateScreenShakeSound` 0x6fb3ad30 to modulate `0x1c4` without re-starting the loop).
   */
  setUnitSoundVolume(unit: SoundUnitRef113c, soundId: number, vol: number): boolean {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return false
    const { groupBase, groupEnd } = range
    const clamped = Math.max(0, Math.min(255, Math.trunc(vol)))
    let updated = false
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id >= groupBase && r.id < groupEnd && r.units.some((u) => sameUnit(u, unit))) {
        r.vol = clamped
        updated = true
      }
    }
    return updated
  }

  /**
   * SetVolume 0x6fb37ed0 on active unitless or local records in `soundId`'s variant group.
   */
  setSoundGroupVolume(soundId: number, vol: number): boolean {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return false
    const { groupBase, groupEnd } = range
    const clamped = Math.max(0, Math.min(255, Math.trunc(vol)))
    let updated = false
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id >= groupBase && r.id < groupEnd && (r.units.length === 0 || r.local)) {
        r.vol = clamped
        updated = true
      }
    }
    return updated
  }

  /**
   * D2Client.dll `0x6FB38C20` (`DetachUnitFromSound(handle, unit, forceStop)`): removes only the
   * FIRST matching entry of `unit` from `[rec+0x28]` via `D2sound!#10062` (`0x6f9b86c0`), preserving
   * duplicate Compound-reuse reference counts. When `[rec+0x28]` becomes empty, calls `StopWithFade`
   * (`0x6FB38550`) if `forceStop` is true or if the row is a loop not already fading to 0.
   */
  detachUnitFromSound(handle: number, unit: SoundUnitRef113c, forceStop = false): boolean {
    if (handle === 0) return false
    const r = this.find(handle)
    if (r === undefined) return false
    return detachOneUnitFromRecord(this, r, unit, forceStop)
  }

  /**
   * 0x6fad3120 (`DetachAllUnitSounds`) -> loops every handle in `[unit+0x78]` calling
   * `0x6fb38c20(handle, unit, bForceStop)` once per attachment (detaching all duplicate entries of
   * `unit` across all records when a unit is removed).
   *
   * @returns number of records from which `unit` was detached.
   */
  detachUnitSounds(unit: SoundUnitRef113c, forceStop = false): number {
    let detached = 0
    for (const r of this.active) {
      let removedAny = false
      while (detachOneUnitFromRecord(this, r, unit, forceStop)) {
        removedAny = true
      }
      if (removedAny) detached += 1
    }
    return detached
  }

  /**
   * 0x6fad3070 → 0x6fb38c20(handle, unit, forceStop): detaches one matching entry of `unit` from
   * every active looping sound record; each record left with no attached units is stopped via
   * `StopWithFade` (0x6fb38550) when `forceStop` is true or the loop is not already fading to 0.
   *
   * @returns number of records from which `unit` was detached.
   */
  stopUnitLoopSounds(unit: SoundUnitRef113c, forceStop = false): number {
    let detached = 0
    for (const r of this.active) {
      const row = this.row(r.id)
      if (!row.loop) continue
      if (detachOneUnitFromRecord(this, r, unit, forceStop)) {
        detached += 1
      }
    }
    return detached
  }

  /**
   * 0x6fad25d0 + 0x6fb38c20(handle, unit, forceStop): detaches one matching entry of `unit` from
   * active records in `soundId`'s variant group (`[groupBase, groupBase + leader.groupSize)`) and
   * stops/fades each record left with no attached units per `0x6fb38c98..0x6fb38cca`.
   */
  stopUnitSound(unit: SoundUnitRef113c, soundId: number, forceStop = true): number {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return 0
    const { groupBase, groupEnd } = range
    let stopped = 0
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id < groupBase || r.id >= groupEnd) continue
      if (detachOneUnitFromRecord(this, r, unit, forceStop)) {
        stopped += 1
      }
    }
    if (stopped === 0 && unit.isLocalPlayer === true) {
      return this.stopSoundById(soundId)
    }
    return stopped
  }

  /**
   * StopSound 0x6fb38bf0 by `Sounds.txt` group id for unitless or local-player records (e.g. screen shake
   * `0x1c4` `andariel_quake_loop` at `0x6fb3ad30 -> 0x6fb38bf0`).
   */
  stopSoundById(soundId: number): number {
    const range = this.resolveSoundGroupRange(soundId)
    if (range === null) return 0
    const { groupBase, groupEnd } = range
    let stopped = 0
    for (const r of this.active) {
      if (r.stop || r.state === 2) continue
      if (r.id < groupBase || r.id >= groupEnd) continue
      if (r.units.length > 0 && !r.local && !r.units.every((u) => u.isLocalPlayer === true)) continue
      r.units = []
      stopped += 1
      const keepsPlaying = r.fading && r.ft === 0
      if (!keepsPlaying) this.stopWithFade(r)
    }
    return stopped
  }

  /** SoundUpdate 0x6fb38dd0 at the current clock. */
  update(): void {
    updateSoundRecords(this)
  }

  /** @internal `0x6fb38550` (`StopWithFade`): delegates to `sound-records-helpers.ts`. */
  stopWithFade(r: SoundRecord): void {
    stopWithFadeImpl(this, r)
  }

  /** Fn_6fb0d080 (one-shot channels whose buffer ended → stopped, freed by the next update), then `[0x6fbcc268]++`. */
  endTick(): void {
    const now = this.clock
    for (const ch of this.channels) {
      const r = ch.record
      if (r === null || this.row(r.id).loop || !bufferEnded(r, now)) continue
      this.voiceReverbMix.delete(r.voice)
      this.voicesValue.stop(r.voice)
      ch.record = null
      r.channel = -1
      r.voice = 0
      r.state = 2
    }
    this.clock = (this.clock + 1) >>> 0
  }

  /** @internal */ master(): number {
    const m = this.masterOf()
    if (!Number.isInteger(m) || m < 0 || m > 100) throw new Error(`SoundRecords113c: master volume ${String(m)}`)
    return m
  }

  private syncGlobalRows(): void {
    const rev = getSounds113cRevision()
    if (this.syncedSoundsRev === rev) return
    this.rows.clear()
    for (let i = 0; i < SOUNDS_113C.length; i += 1) {
      const row = SOUNDS_113C[i]!
      this.rows.set(row.id, normalizeRow(row))
    }
    this.syncedSoundsRev = rev
  }

  private lookupRow(id: number): NormalizedSoundRow113c | undefined {
    if (this.usesGlobalSounds) this.syncGlobalRows()
    return this.rows.get(id)
  }

  /** @internal */ row(id: number): NormalizedSoundRow113c {
    const row = this.lookupRow(id)
    if (row === undefined) throw new Error(`SoundRecords113c: Sounds.txt row ${String(id)} is not baked (npm run bake -- sound-tables)`)
    return row
  }

  private find(handle: number): SoundRecord | undefined {
    return this.active.find((r) => r.handle === handle)
  }
}
