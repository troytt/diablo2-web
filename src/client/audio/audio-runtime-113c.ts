/**
 * Diablo II v1.13c Session Audio Runtime (`src/client/audio/audio-runtime-113c.ts`, #944 F9).
 *
 * Owns:
 * - Lazy Web Audio graph (`voices -> sfxGain -> masterGain -> destination`, `musicGain -> masterGain`)
 *   created on first user gesture (`unlock()`).
 * - Exactly ONE session `SoundRecords113c` record layer (`records`, override v).
 * - Monotonic 25 Hz `soundTick(gameTick)` driver (`update() + endTick()` once per new game tick,
 *   no catch-up loop on tick jumps, throws on tick regression).
 * - Settings bridge: `masterVolume` (0..1) -> `Math.round(v * 100)` in `SoundRecords113c`;
 *   `muted` -> `masterGain.gain.value = 0 | 1` ONLY (record layer, timers, and RNG unaffected).
 * - Background pack prefetch (`prefetchBackground()`, D4).
 */

import {
  MonsterSoundController113c,
  getMonsterPackIdsForAct113c,
  resolveMonsterEventSoundId113c,
  type MonsterSoundEvent113c,
  type PlayMonsterSoundOptions113c,
} from '../../common/audio/mon-sounds-113c.ts'
import {
  SFX_PACKS_113C,
  getSfxPackEntry113c,
  isSfxPackIndex113cHydrated,
} from '../../common/audio/sfx-pack-index-113c.ts'
import {
  SkillSoundController113c,
  getSkillPackIdsForClasses113c,
} from '../../common/audio/skill-sounds-113c.ts'
import { SOUNDS_113C } from '../../common/audio/sounds-113c.ts'
import { SOUND_ENVIRON_113C } from '../../common/audio/sound-environ-113c.ts'
import { isUnshippedSoundId113c } from '../../common/audio/speech-index-113c.ts'
import { D2Rng } from '../../common/rng/d2-rng.ts'
import {
  MUSIC_QUEST_STINGER_RANGE_113C,
  MusicStreamer,
  type QuestStingerOverrideOptions113c,
} from './music-streamer.ts'
import { SfxChunkLoader } from './sfx-chunk-loader.ts'
import {
  SoundEnviron113c,
  type WeatherAudioStateInput113c,
} from './sound-environ-113c.ts'
import {
  LOCAL_SPEECH_SOUND_RANGE_113C,
  SoundRecords113c,
  type PlaySoundOptions,
  type SoundSampleFacts113c,
  type SoundUnitRef113c,
  type SoundVoiceBackend,
} from './sound-records-113c.ts'
import { WebAudioSoundVoices, type ResolvedVoiceBuffer113c, type WebAudioOutputBus113c } from './sound-voices-webaudio.ts'
import { SpeechStreamer } from './speech-streamer.ts'
import {
  AreaEntrySpeechController113c,
  type AreaEntrySpeechContext113c,
} from './d2gs-play-sound-113c.ts'

/** `D2Client.dll 0x6FAF4E38` / `0x6FAF5153` -> `D2sound!#10023(0xB4)`: 180 ms global fade-out on game exit. */
export const GLOBAL_EXIT_FADE_OUT_MS_113C = 180

export interface AudioRuntimeSettingsSource113c {
  masterVolume(): number
  muted(): boolean
  musicVolume?(): number
  positionalBias?(): number
  npcSpeech?(): 0 | 1 | 2 | 'audioAndText' | 'audioOnly' | 'textOnly'
  optionsMusic?(): boolean
  threeDSound?(): boolean
  soundMode?(): 0 | 1 | 2
}

export interface AudioRuntime113cOptions {
  readonly rng?: D2Rng | undefined
  readonly listenerPos?: (() => { readonly x: number; readonly y: number }) | undefined
  readonly loader?: SfxChunkLoader | undefined
  readonly settings?: AudioRuntimeSettingsSource113c | undefined
  readonly paused?: (() => boolean) | undefined
  readonly records?: SoundRecords113c | undefined
  readonly voices?: SoundVoiceBackend | undefined
  readonly sampleFacts?: ((id: number) => SoundSampleFacts113c | undefined) | undefined
  readonly areaSpeechContext?: (() => AreaEntrySpeechContext113c) | undefined
  readonly soundMode?: (() => 0 | 1 | 2) | (0 | 1 | 2) | undefined
  readonly threeDSound?: (() => boolean) | boolean | undefined
  readonly onCjkSubtitle?: ((code: number, speechSoundId?: number) => void) | undefined
  readonly isPlayerDead?: (() => boolean) | undefined
  readonly isLineOfSightBlocked?: ((unit: SoundUnitRef113c) => boolean) | undefined
}

export interface AudioRuntimePlayOptions113c extends PlaySoundOptions {
  readonly volume?: number | undefined
  readonly unitType?: SoundUnitRef113c['unitType'] | undefined
  readonly unitId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly isLocalPlayer?: boolean | undefined
  readonly npcDialog?: boolean | undefined
}

export interface WorldSoundRequest113c {
  readonly kind?: string | undefined
  readonly soundId?: number | undefined
  readonly speechSoundId?: number | undefined
  readonly stingerSoundId?: number | undefined
  readonly stingerDelayTicks?: number | undefined
  readonly stingerDurationTicks?: number | undefined
  readonly muteBgmDurationTicks?: number | undefined
  readonly resumeBlock?: boolean | undefined
  readonly cjkSubtitleCode?: number | undefined
  readonly eventCode?: number | undefined
  readonly skillId?: number | undefined
  readonly missileId?: number | string | undefined
  readonly entityId?: number | undefined
  readonly charclass?: string | number | undefined
  readonly flag?: number | undefined
  readonly prog?: boolean | undefined
  readonly local?: boolean | undefined
  readonly isLocalPlayer?: boolean | undefined
  readonly unit?: SoundUnitRef113c | null | undefined
  readonly unitId?: number | undefined
  readonly unitType?: SoundUnitRef113c['unitType'] | string | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly volume?: number | undefined
  readonly volumeOverride?: number | undefined
  readonly delayTicks?: number | undefined
  readonly a2?: number | undefined
  readonly a3?: number | undefined
  readonly forceStop?: boolean | undefined
}

function clampMasterVolume100(volume01: number): number {
  if (!Number.isFinite(volume01)) return 100
  const clamped = Math.max(0, Math.min(1, volume01))
  return Math.round(clamped * 100)
}

function clampMusicVolume100(volume01: number): number {
  if (!Number.isFinite(volume01)) return 50
  const clamped = Math.max(0, Math.min(1, volume01))
  return Math.round(clamped * 100)
}

function normalizeUnitRef(options?: AudioRuntimePlayOptions113c): SoundUnitRef113c | null | undefined {
  if (options === undefined) return undefined
  if (options.unit !== undefined) {
    if (options.unit === null) return null
    const u = options.unit
    if (u.getPos !== undefined || (u.x !== undefined && u.y !== undefined)) {
      if (options.isLocalPlayer !== undefined && u.isLocalPlayer === undefined) {
        return { ...u, isLocalPlayer: options.isLocalPlayer }
      }
      return u
    }
    return {
      ...u,
      x: u.x ?? options.x ?? 0,
      y: u.y ?? options.y ?? 0,
      ...(u.isLocalPlayer !== undefined
        ? { isLocalPlayer: u.isLocalPlayer }
        : options.isLocalPlayer !== undefined
          ? { isLocalPlayer: options.isLocalPlayer }
          : {}),
    }
  }
  if (options.unitType !== undefined && options.unitId !== undefined) {
    return {
      unitType: options.unitType,
      id: options.unitId,
      x: options.x ?? 0,
      y: options.y ?? 0,
      ...(options.isLocalPlayer !== undefined ? { isLocalPlayer: options.isLocalPlayer } : {}),
    }
  }
  return undefined
}

function levelIdToAct113c(levelId: number): number {
  if (!Number.isInteger(levelId) || levelId < 1 || levelId > 136) return 0
  if (levelId <= 39) return 1
  if (levelId <= 74) return 2
  if (levelId <= 102) return 3
  if (levelId <= 108) return 4
  return 5
}

export class AudioRuntime113c {
  readonly records: SoundRecords113c
  readonly loader: SfxChunkLoader
  readonly musicStreamer: MusicStreamer
  readonly speechStreamer: SpeechStreamer
  readonly soundEnviron: SoundEnviron113c
  readonly skillSounds: SkillSoundController113c
  readonly monsterSounds: MonsterSoundController113c
  readonly areaSpeech: AreaEntrySpeechController113c
  private readonly ownsLoader: boolean
  private readonly voices: WebAudioSoundVoices
  /** `D2Client.dll [0x6FBCBF40]` (`soundchaosdebug` toggle, `0x6FB38D00`). */
  private soundChaosDebug = false
  private soundChaosRng = 0x12345678
  private readonly settings: AudioRuntimeSettingsSource113c

  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private sfxGain: GainNode | null = null
  private musicGain: GainNode | null = null
  private exitFadeTimer: ReturnType<typeof setTimeout> | null = null
  private readonly deferredPreloadTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private exitFadeToken = 0
  private focusMuted = false
  private lastGameTick: number | null = null
  private sessionEpoch = 0
  private readonly inFlightHandles = new Set<number>()
  private readonly decodedPendingQueue: {
    readonly handle: number
    readonly priority: number
  }[] = []
  private inFlightAsyncCount = 0
  private readonly onCjkSubtitleCb: ((code: number, speechSoundId?: number) => void) | undefined

  constructor(options: AudioRuntime113cOptions = {}) {
    this.onCjkSubtitleCb = options.onCjkSubtitle
    const rng = options.rng ?? new D2Rng(0x6fb0e8e1, 0x00000113)
    this.settings = options.settings ?? {
      masterVolume: () => 1.0,
      musicVolume: () => 0.5,
      positionalBias: () => 50,
      npcSpeech: () => 2,
      optionsMusic: () => true,
      muted: () => false,
    }
    this.ownsLoader = options.loader === undefined
    this.loader =
      options.loader ??
      new SfxChunkLoader({
        getContext: () => this.ctx,
      })
    this.musicStreamer = new MusicStreamer({
      getContext: () => this.ctx,
      getOutput: () => {
        if (this.ctx === null || this.musicGain === null) return null
        return { ctx: this.ctx, node: this.musicGain }
      },
      getMasterVolume: () => this.settings.masterVolume(),
      getMusicVolume: () => this.getMusicVolume01(),
      isMuted: () => this.isEffectiveMuted(),
      isPlayerDead: options.isPlayerDead,
    })
    this.voices = new WebAudioSoundVoices(
      (): WebAudioOutputBus113c | null => {
        if (this.ctx === null || this.sfxGain === null) return null
        return { ctx: this.ctx, node: this.sfxGain }
      },
      (id: number): ResolvedVoiceBuffer113c | undefined => {
        const buffer = this.loader.getCachedBuffer(id)
        if (buffer === undefined) return undefined
        const entry = getSfxPackEntry113c(id)
        return {
          buffer,
          sourceSampleRate: entry?.sampleRate ?? 22_050,
        }
      },
      async (id: number): Promise<ResolvedVoiceBuffer113c | undefined> => {
        const buffer = await this.loader.loadSoundBuffer(id, this.ctx)
        if (buffer === null) return undefined
        const entry = getSfxPackEntry113c(id)
        return {
          buffer,
          sourceSampleRate: entry?.sampleRate ?? 22_050,
        }
      },
    )
    this.records =
      options.records ??
      SoundRecords113c.fromSounds113c({
        rng,
        master: () => clampMasterVolume100(this.settings.masterVolume()),
        musicVolume: () => clampMusicVolume100(this.getMusicVolume01()),
        positionalBias: () => this.getPositionalBias100(),
        isLineOfSightBlocked: options.isLineOfSightBlocked,
        isPlayerIndoors: () => {
          const envIdx = this.soundEnviron?.envIndex ?? 0
          return (SOUND_ENVIRON_113C[envIdx]?.indoors ?? 0) !== 0
        },
        paused: options.paused ?? (() => false),
        listenerPos: options.listenerPos ?? (() => ({ x: 0, y: 0 })),
        voices: options.voices ?? this.voices,
        sampleFacts:
          options.sampleFacts ??
          ((id: number): SoundSampleFacts113c | undefined => {
            if (isUnshippedSoundId113c(id)) {
              return { kind: 'unavailable', reason: 'unshipped' }
            }
            const entry = getSfxPackEntry113c(id)
            if (entry !== undefined) {
              return {
                kind: 'pcm',
                sampleRate: entry.sampleRate,
                frames: entry.frames,
                channels: entry.channels,
              }
            }
            const row = SOUNDS_113C[id]
            if (row === undefined) return undefined
            if (row.stream) return { kind: 'unavailable', reason: 'streamed' }
            return { kind: 'unavailable', reason: 'unshipped' }
          }),
      })
    this.speechStreamer = new SpeechStreamer({
      records: this.records,
      musicStreamer: this.musicStreamer,
      getMasterVolume: () => this.settings.masterVolume(),
      isMuted: () => this.isEffectiveMuted(),
      isNpcAudioDisabled: () => this.isNpcSpeechAudioDisabled(),
      getReverbBus: () => ({
        ctx: this.ctx,
        output: this.sfxGain,
        convolver: this.voices.getActiveReverbConvolver(),
      }),
      listenerPos: options.listenerPos,
      rng,
    })
    this.soundEnviron = new SoundEnviron113c({
      records: this.records,
      rng,
      preloadAct: (act: number) => this.scheduleDeferredPreload(`amb:${String(act)}`, () => this.preloadAmbientAct(act)),
      preloadPack: (packId: string) => this.scheduleDeferredPreload(`pack:${packId}`, () => this.loader.prefetch(packId)),
    })
    this.skillSounds = new SkillSoundController113c({
      records: this.records,
      rng,
    })
    this.monsterSounds = new MonsterSoundController113c({
      records: this.records,
      rng,
    })
    this.areaSpeech = new AreaEntrySpeechController113c({
      getContext: options.areaSpeechContext,
      isSpeechPlaying: () => this.isSpeechPlaying(),
      onPlaySpeech: (resolved) => {
        this.drainWorldRequests([resolved])
      },
    })
    if (options.soundMode !== undefined) {
      const m = typeof options.soundMode === 'function' ? options.soundMode() : options.soundMode
      this.setSoundMode(m)
    } else if (options.threeDSound !== undefined) {
      const en = typeof options.threeDSound === 'function' ? options.threeDSound() : options.threeDSound
      this.set3DSound(en)
    } else if (typeof this.settings.soundMode === 'function') {
      this.setSoundMode(this.settings.soundMode())
    } else if (typeof this.settings.threeDSound === 'function') {
      this.set3DSound(this.settings.threeDSound())
    }
  }

  getVoiceBackend(): WebAudioSoundVoices {
    return this.voices
  }

  getSoundMode(): 0 | 1 | 2 {
    return this.soundEnviron.soundMode
  }

  setSoundMode(mode: 0 | 1 | 2): void {
    const normalized: 0 | 1 | 2 = mode === 2 ? 2 : mode === 1 ? 1 : 0
    this.voices.set3DSoundEnabled(normalized === 2)
    this.records.setSoundMode(normalized)
    this.soundEnviron.setSoundMode(normalized)
  }

  is3DSound(): boolean {
    return this.getSoundMode() === 2
  }

  set3DSound(enabled: boolean): void {
    this.setSoundMode(enabled ? 2 : 0)
  }

  get areaEntrySpeech(): AreaEntrySpeechController113c {
    return this.areaSpeech
  }

  setAreaSpeechContextProvider(provider: (() => AreaEntrySpeechContext113c) | undefined): void {
    this.areaSpeech.setContextProvider(provider)
  }

  isSpeechPlaying(): boolean {
    return this.records.isSpeechPlaying() || this.speechStreamer.isPlaying()
  }

  get music(): MusicStreamer {
    return this.musicStreamer
  }

  get speech(): SpeechStreamer {
    return this.speechStreamer
  }

  get environ(): SoundEnviron113c {
    return this.soundEnviron
  }

  get monsters(): MonsterSoundController113c {
    return this.monsterSounds
  }

  getContext(): AudioContext | null {
    return this.ctx
  }

  unlock(): void {
    if (this.ctx === null) {
      const g = globalThis as {
        AudioContext?: new () => AudioContext
        webkitAudioContext?: new () => AudioContext
      }
      const Ctor = g.AudioContext ?? g.webkitAudioContext
      if (Ctor === undefined) return
      const ctx = new Ctor()
      const masterGain = ctx.createGain()
      const sfxGain = ctx.createGain()
      const musicGain = ctx.createGain()
      sfxGain.connect(masterGain)
      musicGain.connect(masterGain)
      masterGain.connect(ctx.destination)
      this.ctx = ctx
      this.masterGain = masterGain
      this.sfxGain = sfxGain
      this.musicGain = musicGain
    }
    this.cancelPendingExitFade()
    this.applySettings()
    this.musicStreamer.unlock()
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      void this.ctx
        .resume()
        .then(() => {
          this.musicStreamer.unlock()
          this.applySettings()
        })
        .catch(() => {
          /* ignore browser autoplay rejection prior to gesture */
        })
    }
  }

  isFocusMuted(): boolean {
    return this.focusMuted
  }

  setFocusMuted(muted: boolean): void {
    if (this.focusMuted === muted) return
    this.focusMuted = muted
    this.voices.setFocusMuted(muted)
    this.applySettings()
  }

  isEffectiveMuted(): boolean {
    return this.settings.muted() || this.focusMuted
  }

  applySettings(): void {
    const muted = this.isEffectiveMuted()
    if (this.exitFadeTimer !== null && muted) {
      this.cancelPendingExitFade()
    }
    if (this.masterGain !== null && this.exitFadeTimer === null) {
      this.restoreMasterGainValue(muted ? 0 : 1)
    }
    if (typeof this.settings.soundMode === 'function') {
      this.setSoundMode(this.settings.soundMode())
    } else if (typeof this.settings.threeDSound === 'function') {
      this.set3DSound(this.settings.threeDSound())
    }
    this.musicStreamer.applySettings()
    if (
      !this.isOptionsMusicEnabled() &&
      (this.musicStreamer.currentTrackId === 4668 || this.musicStreamer.currentTrackId === 4699)
    ) {
      this.musicStreamer.stop()
    }
    this.speechStreamer.applySettings()
  }

  /**
   * Plays a high-priority background survival warning cue on this instance
   * when a non-focused multibox character takes damage or drops below 35% HP (#1363).
   * Uses authentic 1.13c `Sounds.txt` UI/warning sound IDs (`cursor_button_click` = 4,
   * `cursor_tone_1` = 14) via `SoundRecords113c`.
   */
  playBackgroundAlertCue(kind: 'damage' | 'hit' | 'low-hp' | 'dead' | 'death' = 'damage'): boolean {
    if (this.settings.muted()) return false
    const vol = Math.max(0, Math.min(1, this.settings.masterVolume()))
    if (vol <= 0) return false
    const prevFocusMuted = this.focusMuted
    if (prevFocusMuted) {
      this.setFocusMuted(false)
    }
    try {
      // 1.13c Sounds.txt ID 14 (`cursor_tone_1`) for low-hp/death, ID 4 (`cursor_button_click`) for damage
      const soundId = kind === 'damage' || kind === 'hit' ? 4 : 14
      return this.playBySoundId(soundId) > 0
    } finally {
      if (prevFocusMuted) {
        this.setFocusMuted(true)
      }
    }
  }

  playBySoundId(soundId: number, options?: AudioRuntimePlayOptions113c): number {
    return this.playSound(soundId, options)
  }

  dispose(): void {
    this.gameExit(true)
    if (this.ownsLoader) {
      this.loader.dispose()
    }
    if (this.ctx !== null) {
      try {
        if (typeof this.ctx.close === 'function') {
          void this.ctx.close().catch(() => {})
        }
      } catch {
        /* ignore */
      }
      this.ctx = null
      this.masterGain = null
      this.sfxGain = null
      this.musicGain = null
    }
  }

  /**
   * `D2Client.dll 0x6FB38D00..0x6FB38D1B` -> `0x6FB386F0`: toggle `soundchaosdebug`; when toggled
   * off, stops only active speech records in `0xB76..0x1230` plus the active speech stream.
   */
  toggleSoundChaosDebug(): boolean {
    this.soundChaosDebug = !this.soundChaosDebug
    if (!this.soundChaosDebug) {
      this.records.stopSpeechRecords113c()
      this.stopSpeech()
    }
    return this.soundChaosDebug
  }

  isSoundChaosDebugEnabled(): boolean {
    return this.soundChaosDebug
  }

  private restoreMasterGainValue(targetGain: number): void {
    if (this.masterGain === null) return
    const gainParam = this.masterGain.gain
    const now = this.ctx !== null && Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : 0
    gainParam.cancelScheduledValues?.(now)
    gainParam.setValueAtTime?.(targetGain, now)
    gainParam.value = targetGain
  }

  private cancelPendingExitFade(): void {
    this.exitFadeToken += 1
    if (this.exitFadeTimer !== null) {
      clearTimeout(this.exitFadeTimer)
      this.exitFadeTimer = null
      this.musicStreamer.haltUnownedDecks()
      this.voices.flushDeferredStops()
      this.restoreMasterGainValue(this.isEffectiveMuted() ? 0 : 1)
    }
  }

  /**
   * `D2sound!#10023` (`0x6F9B7510`, `FadeOutGlobalVolume(ms)`): schedules a non-blocking Web Audio
   * linear ramp on `masterGain` from its current value down to `0` over `durationMs` (default `180` ms,
   * `D2Client.dll 0x6FAF4E38` / `0x6FAF5153`). Returns `true` if a ramp was scheduled.
   */
  fadeOutGlobalVolume(durationMs = GLOBAL_EXIT_FADE_OUT_MS_113C): boolean {
    if (
      !Number.isFinite(durationMs) ||
      durationMs <= 0 ||
      this.ctx === null ||
      this.masterGain === null ||
      this.ctx.state === 'closed' ||
      this.isEffectiveMuted()
    ) {
      return false
    }
    const gainParam = this.masterGain.gain
    const startGain = Number.isFinite(gainParam.value) ? Math.max(0, Math.min(1, gainParam.value)) : 1
    if (startGain <= 0) {
      return false // D2sound!#10023 0x6f9b7555: curVol == 0 returns immediately
    }
    const now = Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : 0
    const fadeSec = durationMs / 1000
    gainParam.cancelScheduledValues?.(now)
    gainParam.setValueAtTime?.(startGain, now)
    gainParam.linearRampToValueAtTime?.(0, now + fadeSec)
    return true
  }

  /**
   * `D2Client.dll 0x6FB0EF90` (`SoundGameInit`): resets channel pool, active records, ambient state,
   * music state + 28-entry resume markers (`MusicReset` `0x6FAF5520`), area-speech flags, handle
   * counter, sound clock, and restores global volume scale (`D2sound!#10061(255)` `0x6FB0EFFE`).
   */
  gameInit(): void {
    this.cancelPendingExitFade()
    this.clearDeferredPreloads()
    this.soundChaosDebug = false
    this.sessionEpoch += 1
    this.lastGameTick = null
    this.decodedPendingQueue.length = 0
    this.inFlightHandles.clear()
    this.inFlightAsyncCount = 0
    this.lastCjkSubtitle = null
    this.musicStreamer.reset()
    this.speechStreamer.stop()
    this.skillSounds.stopAll()
    this.soundEnviron.reset()
    this.areaSpeech.reset(0)
    this.voices.flushDeferredStops()
    this.voices.stopAll()
    this.voices.setEaxPreset(null, 0)
    this.records.gameInit()
    this.restoreMasterGainValue(this.isEffectiveMuted() ? 0 : 1)
  }

  /**
   * `D2Client.dll 0x6FB39A9B..0x6FB39AA5` (`ExitGamePlayCutScene` audio teardown): stops all channels
   * (`0x6FB0D110`), stops all active records (`0x6FB385A0`), and calls `MusicReset` (`0x6FAF5520`,
   * clearing the 28-entry resume-marker table) without resetting `lastGameTick` or `records.clock`.
   */
  onCutsceneStart113c(): void {
    this.cancelPendingExitFade()
    this.sessionEpoch += 1
    this.decodedPendingQueue.length = 0
    this.inFlightHandles.clear()
    this.inFlightAsyncCount = 0
    this.musicStreamer.reset()
    this.speechStreamer.stop()
    this.skillSounds.stopAll()
    this.soundEnviron.stopAll()
    this.records.stopAll()
    this.voices.flushDeferredStops()
    this.voices.stopAll()
    this.voices.setEaxPreset(null, 0)
    this.restoreMasterGainValue(this.isEffectiveMuted() ? 0 : 1)
  }

  /**
   * `D2Client.dll 0x6FAF4E38` / `0x6FAF5153` -> `D2sound!#10023(180)` + `0x6FB0EF60` (`SoundGameExit`):
   * ramps `masterGain` smoothly to `0` over `180 ms` (non-blocking) while halting active voices at the
   * end of the ramp, then restores global volume (`D2sound!#10061(255)` `0x6FAF4E47`) for lobby/menu audio.
   * Pass `immediate = true` for `dispose()` teardown without scheduling a timer.
   */
  gameExit(immediate = false): void {
    this.cancelPendingExitFade()
    this.clearDeferredPreloads()
    this.soundChaosDebug = false
    this.sessionEpoch += 1
    this.lastGameTick = null
    this.decodedPendingQueue.length = 0
    this.inFlightHandles.clear()
    this.inFlightAsyncCount = 0
    this.lastCjkSubtitle = null
    this.areaSpeech.reset(0)

    const faded = !immediate && this.fadeOutGlobalVolume(GLOBAL_EXIT_FADE_OUT_MS_113C)
    if (faded && this.ctx !== null) {
      const now = Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : 0
      const stopAt = now + GLOBAL_EXIT_FADE_OUT_MS_113C / 1000
      this.musicStreamer.stopForGlobalFade()
      this.speechStreamer.stop()
      this.voices.setDeferredStopTime(stopAt)
      try {
        this.skillSounds.stopAll()
        this.soundEnviron.stopAll()
        this.records.stopAll()
        this.voices.stopAll()
      } finally {
        this.voices.setDeferredStopTime(null)
      }
      this.voices.setEaxPreset(null, 0)
      const token = this.exitFadeToken
      const timer = setTimeout(() => {
        if (this.exitFadeToken !== token) return
        this.exitFadeTimer = null
        this.musicStreamer.haltUnownedDecks()
        this.voices.flushDeferredStops()
        this.restoreMasterGainValue(this.isEffectiveMuted() ? 0 : 1)
      }, GLOBAL_EXIT_FADE_OUT_MS_113C)
      ;(timer as { unref?: () => void }).unref?.()
      this.exitFadeTimer = timer
      return
    }

    this.musicStreamer.stop()
    this.speechStreamer.stop()
    this.skillSounds.stopAll()
    this.soundEnviron.stopAll()
    this.records.stopAll()
    this.voices.flushDeferredStops()
    this.voices.stopAll()
    this.voices.setEaxPreset(null, 0)
  }

  /**
   * Pre-game / frontend 25 Hz audio tick (`main_menu`, `bnet_login`, `char_select`,
   * `char_create`, `bnet_lobby`, `door_loading`).
   * Drains async-decoded UI SFX (`cursor_button_click`), updates active UI sound records,
   * and advances `MusicStreamer` crossfades without mutating `this.lastGameTick`.
   */
  private getMusicVolume01(): number {
    if (typeof this.settings.musicVolume === 'function') {
      const v = this.settings.musicVolume()
      if (Number.isFinite(v)) return Math.max(0, Math.min(1, v))
    }
    return 0.5
  }

  private getPositionalBias100(): number {
    if (typeof this.settings.positionalBias === 'function') {
      const v = this.settings.positionalBias()
      if (Number.isFinite(v)) return Math.max(0, Math.min(100, Math.trunc(v)))
    }
    return 50
  }

  private isNpcSpeechAudioDisabled(): boolean {
    if (typeof this.settings.npcSpeech === 'function') {
      const mode = this.settings.npcSpeech()
      return mode === 1 || mode === 'textOnly'
    }
    return false
  }

  private isOptionsMusicEnabled(): boolean {
    if (typeof this.settings.optionsMusic === 'function') {
      return Boolean(this.settings.optionsMusic())
    }
    return true
  }

  private drainDecodedPendingQueue113c(): void {
    // D2Client.dll 0x6FB0ED90 (`AsyncLoadPoll`): release completed decoded handles immediately
    // without blocking on other in-flight fetches, sorted DESCENDING by priority (highest first).
    if (this.decodedPendingQueue.length === 0) return
    this.decodedPendingQueue.sort((a, b) => b.priority - a.priority || a.handle - b.handle)
    const batch = this.decodedPendingQueue.splice(0, 12)
    for (const item of batch) {
      this.records.setAsyncReady(item.handle)
    }
  }

  uiTick(ticks = 1): void {
    const count = Number.isFinite(ticks) && ticks > 0 ? Math.max(1, Math.round(ticks)) : 1
    for (let i = 0; i < count; i += 1) {
      this.musicStreamer.soundTick()
      this.speechStreamer.tick(1)
      this.drainDecodedPendingQueue113c()
      this.records.update()
      this.records.endTick()
    }
  }

  soundTick(gameTick: number): boolean {
    if (!Number.isInteger(gameTick) || gameTick < 0) {
      throw new Error(`AudioRuntime113c.soundTick: invalid gameTick ${String(gameTick)}`)
    }
    if (this.lastGameTick !== null) {
      if (gameTick < this.lastGameTick) {
        throw new Error(
          `AudioRuntime113c.soundTick: tick regression ${String(gameTick)} < ${String(this.lastGameTick)}`,
        )
      }
      if (gameTick === this.lastGameTick) {
        return false
      }
    }
    this.lastGameTick = gameTick
    // Exact 1.13c SoundTick order (`D2Client.dll 0x6FB0F020`):
    // 1. SoundEnvironTick (0x6faff860)
    this.soundEnviron.tick(gameTick)
    // 2. MusicTick + AreaSpeech + SpeechStreamer (0x6faf5660)
    this.musicStreamer.soundTick(gameTick)
    if (!this.musicStreamer.isOverrideActive()) {
      this.areaSpeech.tick(gameTick)
    }
    this.speechStreamer.tick(1)
    // 3. AsyncLoadPoll (0x6fb0ed90) — drains ready handles immediately without stalling on inFlightAsyncCount
    this.drainDecodedPendingQueue113c()
    // D2Client.dll 0x6FB38D90..0x6FB38DC4: when enabled, fire every 3rd tick in 0xB76..0x1230 (0x6BB entries).
    if (this.soundChaosDebug && gameTick % 3 === 0) {
      const [lo, hi] = LOCAL_SPEECH_SOUND_RANGE_113C
      const span = hi - lo + 1
      this.soundChaosRng = (Math.imul(this.soundChaosRng, 1664525) + 1013904223) >>> 0
      const randomSoundId = lo + (this.soundChaosRng % span)
      this.playBySoundId(randomSoundId)
    }
    // 4. SoundUpdate (0x6fb38dd0)
    this.records.update()
    // 5. PollFinishedChannels + clock++ (0x6fb0d080)
    this.records.endTick()
    return true
  }

  playTitleMusic(): boolean {
    if (!this.isOptionsMusicEnabled()) {
      return false
    }
    this.cancelPendingExitFade()
    return this.musicStreamer.playTitleMusic()
  }

  playOptionsMusic(): boolean {
    if (!this.isOptionsMusicEnabled()) {
      return false
    }
    this.cancelPendingExitFade()
    return this.musicStreamer.playOptionsMusic()
  }

  playLevelMusic(levelId: number, blockIndex?: number): boolean {
    this.cancelPendingExitFade()
    return this.musicStreamer.playLevelMusic(levelId, blockIndex)
  }

  private scheduleDeferredPreload(key: string, fn: () => void, delayMs = 1500): void {
    if (this.deferredPreloadTimers.has(key)) return
    const timer = setTimeout(() => {
      this.deferredPreloadTimers.delete(key)
      fn()
    }, delayMs)
    ;(timer as { unref?: () => void }).unref?.()
    this.deferredPreloadTimers.set(key, timer)
  }
  private clearDeferredPreloads(): void {
    for (const timer of this.deferredPreloadTimers.values()) clearTimeout(timer)
    this.deferredPreloadTimers.clear()
  }
  enterArea(levelId: number, tod?: number): boolean {
    this.enterLevel(levelId, tod)
    return this.musicStreamer.onEnterArea(levelId)
  }
  onEnterArea(levelId: number, tod?: number): boolean { return this.enterArea(levelId, tod) }
  enterLevel(levelId: number, tod?: number): void {
    const act = levelIdToAct113c(levelId)
    if (act >= 1 && act <= 5) this.scheduleDeferredPreload(`mon:${String(act)}`, () => this.preloadMonsterPacksForAct(act))
    this.soundEnviron.enterLevel(levelId, tod)
    this.areaSpeech.enterLevel(levelId, this.lastGameTick ?? 0)
  }

  setTimeOfDay(tod: number): void {
    this.soundEnviron.setTimeOfDay(tod)
  }

  setSnowing(snowing: boolean): void {
    this.soundEnviron.setSnowing(snowing)
  }

  setRaining(raining: boolean, targetVolume = 255, snowing?: boolean): void {
    this.soundEnviron.setRaining(raining, targetVolume, snowing)
  }

  setWeather(state: WeatherAudioStateInput113c | boolean, targetVolume?: number): void {
    this.soundEnviron.setWeather(state, targetVolume)
  }

  triggerThunder(rngOverride?: D2Rng): number {
    return this.soundEnviron.triggerThunder(rngOverride)
  }

  playThunder(rngOverride?: D2Rng): number {
    return this.soundEnviron.playThunder(rngOverride)
  }

  preloadAmbientAct(act: number): void {
    if (!Number.isInteger(act) || act < 1 || act > 5) return
    const prefix = `sfx-ambient-act${String(act)}`
    for (const pack of SFX_PACKS_113C) {
      if (pack.packId === prefix || pack.packId.startsWith(`${prefix}-`)) this.loader.prefetch(pack.packId)
    }
  }
  preloadMonsterPacksForAct(act: number): void {
    this.loader.prefetch('sfx-mon-global')
    for (const packId of getMonsterPackIdsForAct113c(act)) this.loader.prefetch(packId)
  }
  onActEnter(act: number): void {
    this.scheduleDeferredPreload(`mon:${String(act)}`, () => this.preloadMonsterPacksForAct(act))
  }
  setCurrentAct(act: number): void {
    this.scheduleDeferredPreload(`mon:${String(act)}`, () => this.preloadMonsterPacksForAct(act))
  }

  playMonsterSound(
    monId: string | number,
    event: MonsterSoundEvent113c,
    opts?: PlayMonsterSoundOptions113c,
  ): number {
    const soundId = resolveMonsterEventSoundId113c(monId, event, opts?.uhcIdx)
    if (soundId <= 0) return 0
    return this.playSound(soundId, {
      ...(opts?.unit !== undefined ? { unit: opts.unit } : {}),
      ...(opts?.x !== undefined ? { x: opts.x } : {}),
      ...(opts?.y !== undefined ? { y: opts.y } : {}),
      ...(opts?.local !== undefined ? { local: opts.local } : {}),
      ...(opts?.delayTicks !== undefined ? { delayTicks: opts.delayTicks } : {}),
    })
  }

  playSpeech(idOrName: number | string, options?: AudioRuntimePlayOptions113c): boolean {
    const resolvedUnit = normalizeUnitRef(options)
    return this.speechStreamer.play(idOrName, {
      ...(resolvedUnit !== undefined ? { unit: resolvedUnit } : {}),
      ...(options?.x !== undefined ? { x: options.x } : {}),
      ...(options?.y !== undefined ? { y: options.y } : {}),
      ...(options?.local !== undefined
        ? { local: options.local }
        : options?.isLocalPlayer !== undefined
          ? { local: options.isLocalPlayer, isLocalPlayer: options.isLocalPlayer }
          : {}),
      ...(options?.volume !== undefined ? { volume: options.volume } : {}),
      ...(options?.delayTicks !== undefined ? { delayTicks: options.delayTicks } : {}),
      ...(options?.a2 !== undefined ? { a2: options.a2 } : {}),
      ...(options?.npcDialog !== undefined ? { npcDialog: options.npcDialog } : {}),
    })
  }

  stopSpeech(): void {
    this.speechStreamer.stop()
  }

  onNpcDialogClose(): void {
    this.speechStreamer.onNpcDialogClose()
  }

  onEscCancel(): void {
    this.speechStreamer.onEscCancel()
  }

  preloadSkillPacksForClasses(classes: readonly unknown[]): void {
    for (const packId of getSkillPackIdsForClasses113c(classes)) {
      this.loader.prefetch(packId)
    }
  }

  setActivePlayerClasses(classes: readonly unknown[]): void {
    this.preloadSkillPacksForClasses(classes)
  }

  onSkillCastStart(ev: unknown): number {
    return this.skillSounds.onSkillCastStart(ev)
  }

  playSkillCastStart(ev: unknown): number {
    return this.skillSounds.playSkillCastStart(ev)
  }

  onAnimKeyframe(ev: unknown): number {
    return this.skillSounds.onAnimKeyframe(ev)
  }

  playSkillAnimKeyframe(ev: unknown): number {
    return this.skillSounds.playSkillAnimKeyframe(ev)
  }

  onMissileSpawn(ev: unknown): number {
    return this.skillSounds.onMissileSpawn(ev)
  }

  spawnMissileEmitter(ev: unknown): number {
    return this.skillSounds.spawnMissileEmitter(ev)
  }

  onMissileTick(evOrId: unknown, maybeX?: number, maybeY?: number): boolean {
    return this.skillSounds.onMissileTick(evOrId, maybeX, maybeY)
  }

  updateMissilePosition(evOrId: unknown, maybeX?: number, maybeY?: number): boolean {
    return this.skillSounds.updateMissilePosition(evOrId, maybeX, maybeY)
  }

  onMissileDestroy(ev: unknown): boolean {
    return this.skillSounds.onMissileDestroy(ev)
  }

  destroyMissileEmitter(ev: unknown): boolean {
    return this.skillSounds.destroyMissileEmitter(ev)
  }

  onMissileImpact(ev: unknown): number {
    return this.skillSounds.onMissileImpact(ev)
  }

  playMissileImpact(ev: unknown): number {
    return this.skillSounds.playMissileImpact(ev)
  }

  tick(gameTick: number): boolean {
    return this.soundTick(gameTick)
  }

  playActIntroMusic(act: number): boolean {
    this.cancelPendingExitFade()
    return this.musicStreamer.playActIntroMusic(act)
  }

  private lastCjkSubtitle: { readonly code: number; readonly speechSoundId?: number | undefined } | null = null

  get lastCjkSubtitleEvent(): { readonly code: number; readonly speechSoundId?: number | undefined } | null {
    return this.lastCjkSubtitle
  }

  recordCjkSubtitle(code: number, speechSoundId?: number): void {
    this.lastCjkSubtitle = { code, ...(speechSoundId !== undefined ? { speechSoundId } : {}) }
    this.onCjkSubtitleCb?.(code, speechSoundId)
  }

  playQuestStinger(
    soundId: number,
    onEndedOrOpts?: (() => void) | QuestStingerOverrideOptions113c,
  ): boolean {
    return this.musicStreamer.playQuestStinger(soundId, onEndedOrOpts)
  }

  muteBgmForTicks(durationTicks: number, resumeBlock: boolean | number = false): void {
    this.musicStreamer.muteBgmForTicks(durationTicks, resumeBlock)
  }

  stopMusic(immediate = false): void {
    this.records.stopMusicRecords113c()
    this.musicStreamer.stopMusic(immediate)
  }

  playUi(soundId: number): number {
    return this.playSound(soundId)
  }

  playSound(
    soundId: number,
    options?: AudioRuntimePlayOptions113c,
  ): number {
    if (!Number.isInteger(soundId) || soundId <= 0 || soundId >= SOUNDS_113C.length) {
      return 0
    }
    if (this.ownsLoader && soundId < 2934 && !isSfxPackIndex113cHydrated()) {
      return 0
    }
    this.cancelPendingExitFade()
    if (isUnshippedSoundId113c(soundId)) {
      return this.records.play(soundId)
    }
    const row = SOUNDS_113C[soundId]
    if (row === undefined || row.volume === 0) {
      return 0
    }
    if (row.stream && soundId >= 2934 && soundId <= 4656) {
      return this.playSpeech(soundId, options) ? 1 : 0
    }

    // D2Client.dll 0x6FB0EBC0 (`LoadSoundFile`): load ONLY the single rolled variant independently,
    // never waiting on `Promise.all` across all group siblings or cancelling on a sibling failure.
    // Defer variant RNG draw until AFTER `records.play` confirms a new record was allocated
    // (never burning RNG on coalesced/rejected plays and never stopping a coalesced playing sound).
    const rawA2 = options?.a2 ?? 0
    const groupSize = (rawA2 & 1) === 0 && row.groupSize > 1 ? row.groupSize : 1
    let allGroupCached = true
    for (let i = 0; i < groupSize; i += 1) {
      const vid = soundId + i
      if (getSfxPackEntry113c(vid) !== undefined && this.loader.getCachedBuffer(vid) === undefined) {
        allGroupCached = false
        break
      }
    }

    const resolvedUnit = normalizeUnitRef(options)
    const basePlayOpts: PlaySoundOptions = {
      ...(resolvedUnit !== undefined ? { unit: resolvedUnit } : {}),
      ...(options?.x !== undefined ? { x: options.x } : {}),
      ...(options?.y !== undefined ? { y: options.y } : {}),
      ...(options?.local !== undefined
        ? { local: options.local }
        : options?.isLocalPlayer !== undefined
          ? { local: options.isLocalPlayer }
          : {}),
      ...(options?.delayTicks !== undefined ? { delayTicks: options.delayTicks } : {}),
      ...(options?.a2 !== undefined ? { a2: options.a2 } : {}),
      ...(options?.a3 !== undefined ? { a3: options.a3 } : {}),
    }

    if (allGroupCached) {
      const handle =
        Object.keys(basePlayOpts).length === 0
          ? this.records.play(soundId)
          : this.records.play(soundId, basePlayOpts)
      if (handle > 0) {
        if (!resolvedUnit && !basePlayOpts.local && options?.x !== undefined && options?.y !== undefined) {
          this.records.setSoundPos(handle, Math.trunc(options.x), Math.trunc(options.y))
        }
        if (options?.volume !== undefined) {
          this.records.setVolume(handle, options.volume)
        }
      }
      return handle
    }

    const pendingOpts: PlaySoundOptions = {
      ...basePlayOpts,
      asyncPending: true,
    }
    const handle = this.records.play(soundId, pendingOpts)
    if (handle <= 0) {
      return 0
    }
    if (!resolvedUnit && !basePlayOpts.local && options?.x !== undefined && options?.y !== undefined) {
      this.records.setSoundPos(handle, Math.trunc(options.x), Math.trunc(options.y))
    }
    if (options?.volume !== undefined) {
      this.records.setVolume(handle, options.volume)
    }
    const recView = this.records.record(handle)
    // If `records.play` coalesced onto an already-playing or already-in-flight compound record,
    // do NOT roll RNG or launch a duplicate fetch that could stop the active sound on error.
    if (recView === undefined || !recView.asyncPending || this.inFlightHandles.has(handle)) {
      return handle
    }

    const pickedVariantId =
      groupSize > 1 ? this.records.peekOrPickVariantId(soundId, rawA2) : soundId
    if (groupSize > 1) {
      this.records.setPrePickedVariantId(handle, pickedVariantId)
    }
    const pickedEntry = getSfxPackEntry113c(pickedVariantId)
    const isPickedCached =
      pickedEntry === undefined ||
      this.loader.getCachedBuffer(pickedVariantId) !== undefined
    if (isPickedCached) {
      this.records.setAsyncReady(handle)
      return handle
    }

    const priority = recView.priority ?? (row.priority & 0xff)
    const epoch = this.sessionEpoch
    this.inFlightHandles.add(handle)
    this.inFlightAsyncCount += 1
    void (async () => {
      try {
        const buffer = await this.loader.loadSoundBuffer(pickedVariantId, this.ctx)
        if (this.sessionEpoch !== epoch) return
        if (buffer !== null) {
          this.decodedPendingQueue.push({ handle, priority })
        } else {
          this.records.stop(handle)
        }
      } catch {
        if (this.sessionEpoch !== epoch) return
        this.records.stop(handle)
      } finally {
        if (this.sessionEpoch === epoch) {
          this.inFlightHandles.delete(handle)
          this.inFlightAsyncCount = Math.max(0, this.inFlightAsyncCount - 1)
        }
      }
    })()
    return handle
  }

  /**
   * 0x6fad387c..0x6fad389e: checks `0x6fad25d0` (`isUnitSoundPlaying`) for `unit` and `soundId`;
   * starts the unit-attached loop sound only if the unit does not already have an active record in that group.
   * When the loop is already active (`0x6fb3ad30` `UpdateScreenShakeSound`), updates its volume in place.
   */
  startUnitLoopSound(
    soundId: number,
    options?: AudioRuntimePlayOptions113c,
  ): number {
    const resolvedUnit = normalizeUnitRef(options)
    if (resolvedUnit && this.records.isUnitSoundPlaying(resolvedUnit, soundId)) {
      if (options?.volume !== undefined) {
        this.records.setUnitSoundVolume(resolvedUnit, soundId, options.volume)
      }
      return 0
    }
    if (!resolvedUnit && this.records.isSoundGroupPlaying(soundId)) {
      if (options?.volume !== undefined) {
        this.records.setSoundGroupVolume(soundId, options.volume)
      }
      return 0
    }
    return this.playSound(soundId, options)
  }

  /**
   * 0x6fb38c20 (`DetachUnitFromSound(handle, unit, forceStop)`): detaches only the first matching
   * entry of `unit` from `handle`'s record, preserving duplicate Compound-reuse refcounts.
   */
  detachUnitFromSound(handle: number, unit: SoundUnitRef113c, forceStop = false): boolean {
    return this.records.detachUnitFromSound(handle, unit, forceStop)
  }

  /**
   * 0x6fad3120 (`DetachAllUnitSounds`) -> 0x6fb38c20(handle, unit, bForceStop):
   * detaches `unit` from all active sound records; when `forceStop` is true, also stops one-shots.
   */
  detachUnitSounds(unit: SoundUnitRef113c, forceStop = false): number {
    return this.records.detachUnitSounds(unit, forceStop)
  }

  /**
   * 0x6fad3070 → 0x6fb38c20(handle, unit, forceStop): detaches one matching entry of `unit` from
   * all active looping sound records and fades/stops any record left without attached units.
   */
  stopUnitLoopSound(unit: SoundUnitRef113c, forceStop = false): number {
    return this.records.stopUnitLoopSounds(unit, forceStop)
  }

  /**
   * 0x6fad25d0 + 0x6fb38c20 (used by SKILLS_CltDo45_Whirlwind 0x6fb76472 / 0x6fb7655d for
   * barbarian_whirlwind 2531): detaches one matching entry of `unit` from active records in
   * `soundId`'s variant group and fades/stops any record left without attached units.
   */
  stopUnitSound(unit: SoundUnitRef113c, soundId: number, forceStop = true): number {
    return this.records.stopUnitSound(unit, soundId, forceStop)
  }

  /**
   * StopSound 0x6fb38bf0 by `Sounds.txt` group id for unitless or local-player records (`0x6fb3ad30` `0x1c4`).
   */
  stopSoundById(soundId: number): number {
    return this.records.stopSoundById(soundId)
  }

  drainWorldRequests(requests: readonly WorldSoundRequest113c[]): number[] {
    const handles: number[] = []
    for (const req of requests) {
      if (req.kind === 'speech-stop' || req.kind === 'npc-cancel') {
        this.stopSpeech()
        continue
      }
      if (req.kind === 'unit-sounds-detach') {
        if (req.unit) {
          this.detachUnitSounds(req.unit, Boolean(req.forceStop))
        }
        continue
      }
      if (req.kind === 'unit-loop-stop') {
        if (req.unit) {
          this.stopUnitLoopSound(req.unit)
        }
        continue
      }
      if (req.kind === 'unit-sound-stop' || req.kind === 'skill-cast-stop') {
        const isLocalStop = Boolean(req.local ?? req.isLocalPlayer ?? req.unit?.isLocalPlayer)
        const resolvedUnit: SoundUnitRef113c | undefined =
          req.unit ??
          (req.unitId !== undefined
            ? {
                unitType: (req.unitType as SoundUnitRef113c['unitType']) ?? 'player',
                id: req.unitId,
                ...(isLocalStop ? { isLocalPlayer: true } : {}),
              }
            : undefined)
        const stopSid =
          req.soundId !== undefined && req.soundId > 0
            ? req.soundId
            : req.skillId === 151
              ? 2531
              : 0
        if (stopSid > 0) {
          if (resolvedUnit) {
            const stopped = this.stopUnitSound(
              isLocalStop && resolvedUnit.isLocalPlayer !== true
                ? { ...resolvedUnit, isLocalPlayer: true }
                : resolvedUnit,
              stopSid,
            )
            if (stopped === 0 && isLocalStop) {
              this.stopSoundById(stopSid)
            }
          } else {
            this.stopSoundById(stopSid)
          }
        }
        this.skillSounds.onSkillCastStop(req)
        continue
      }
      if (req.kind === 'unit-loop-start') {
        if (req.soundId === undefined || req.soundId <= 0) continue
        const h = this.startUnitLoopSound(req.soundId, {
          ...(req.unit !== undefined ? { unit: req.unit } : {}),
          x: req.x,
          y: req.y,
          ...(req.local !== undefined
            ? { local: req.local, isLocalPlayer: req.local }
            : req.isLocalPlayer !== undefined
              ? { local: req.isLocalPlayer, isLocalPlayer: req.isLocalPlayer }
              : {}),
          volume: req.volumeOverride ?? req.volume,
          delayTicks: req.delayTicks,
          a2: req.a2,
          a3: req.a3,
        })
        if (h > 0) handles.push(h)
        continue
      }
      if (req.muteBgmDurationTicks !== undefined && req.muteBgmDurationTicks > 0) {
        this.muteBgmForTicks(req.muteBgmDurationTicks, req.resumeBlock !== false)
      }
      const stingerId =
        req.stingerSoundId !== undefined &&
        req.stingerSoundId >= MUSIC_QUEST_STINGER_RANGE_113C[0] &&
        req.stingerSoundId <= MUSIC_QUEST_STINGER_RANGE_113C[1]
          ? req.stingerSoundId
          : req.soundId !== undefined &&
              req.soundId >= MUSIC_QUEST_STINGER_RANGE_113C[0] &&
              req.soundId <= MUSIC_QUEST_STINGER_RANGE_113C[1]
            ? req.soundId
            : undefined
      const stingerScheduleOpts =
        req.stingerDelayTicks !== undefined ||
        req.stingerDurationTicks !== undefined ||
        req.resumeBlock !== undefined
          ? {
              ...(req.stingerDelayTicks !== undefined ? { delayTicks: req.stingerDelayTicks } : {}),
              ...(req.stingerDurationTicks !== undefined ? { durationTicks: req.stingerDurationTicks } : {}),
              ...(req.resumeBlock !== undefined ? { resumeBlock: req.resumeBlock } : {}),
            }
          : undefined
      if (req.speechSoundId !== undefined && req.speechSoundId > 0) {
        const resolvedSpeechUnit: SoundUnitRef113c | undefined =
          req.unit ??
          (req.unitId !== undefined
            ? {
                unitType: (req.unitType as SoundUnitRef113c['unitType']) ?? 'player',
                id: req.unitId,
                ...(req.x !== undefined ? { x: req.x } : {}),
                ...(req.y !== undefined ? { y: req.y } : {}),
                ...(req.local !== undefined
                  ? { isLocalPlayer: req.local }
                  : req.isLocalPlayer !== undefined
                    ? { isLocalPlayer: req.isLocalPlayer }
                    : {}),
              }
            : undefined)
        const speechOpts = {
          ...(resolvedSpeechUnit !== undefined ? { unit: resolvedSpeechUnit } : {}),
          ...(req.x !== undefined ? { x: req.x } : {}),
          ...(req.y !== undefined ? { y: req.y } : {}),
          ...(req.local !== undefined
            ? { local: req.local, isLocalPlayer: req.local }
            : req.isLocalPlayer !== undefined
              ? { local: req.isLocalPlayer, isLocalPlayer: req.isLocalPlayer }
              : {}),
          ...(req.volumeOverride !== undefined || req.volume !== undefined
            ? { volume: req.volumeOverride ?? req.volume }
            : {}),
          ...(req.a2 !== undefined ? { a2: req.a2 } : {}),
        }
        // D2Client.dll 0x6FAD32A9..0x6FAD3470 -> 0x6FAF5570: when a quest stinger is paired with
        // delayed speech, CJK subtitle records immediately (`0x6FAD3460`) while MusicTick schedules
        // the audio speech at `speechDelayTicks` gated on `!IsUnitDead(gpPlayer)`.
        if (stingerId !== undefined && req.delayTicks !== undefined && req.delayTicks > 0) {
          const speechSid = req.speechSoundId
          if (req.cjkSubtitleCode !== undefined) {
            this.recordCjkSubtitle(req.cjkSubtitleCode, speechSid)
          }
          this.playQuestStinger(stingerId, {
            ...stingerScheduleOpts,
            speechId: speechSid,
            speechDelayTicks: req.delayTicks,
            enableSpeech: true,
            onOverrideSpeech: (sid) => {
              this.playSpeech(sid, speechOpts)
            },
          })
          handles.push(1)
          continue
        }
        if (stingerId !== undefined) {
          this.playQuestStinger(stingerId, stingerScheduleOpts)
        }
        if (req.cjkSubtitleCode !== undefined) {
          this.recordCjkSubtitle(req.cjkSubtitleCode, req.speechSoundId)
        }
        const ok = this.playSpeech(req.speechSoundId, {
          ...speechOpts,
          ...(req.delayTicks !== undefined ? { delayTicks: req.delayTicks } : {}),
        })
        if (ok) handles.push(1)
        continue
      }
      if (stingerId !== undefined) {
        this.playQuestStinger(stingerId, stingerScheduleOpts)
        continue
      }
      if (req.kind === 'skill-cast' && (req.soundId === undefined || req.soundId <= 0)) {
        const h = this.onSkillCastStart(req)
        if (h > 0) handles.push(h)
        continue
      }
      if (req.kind === 'skill-keyframe' && (req.soundId === undefined || req.soundId <= 0)) {
        const h = this.onAnimKeyframe(req)
        if (h > 0) handles.push(h)
        continue
      }
      if (req.kind === 'missile-spawn' && (req.soundId === undefined || req.soundId <= 0)) {
        const h = this.onMissileSpawn(req)
        if (h > 0) handles.push(h)
        continue
      }
      if (req.kind === 'missile-impact' && (req.soundId === undefined || req.soundId <= 0)) {
        const h = this.onMissileImpact(req)
        if (h > 0) handles.push(h)
        continue
      }
      if (req.soundId === undefined || req.soundId <= 0) continue
      const resolvedPlayUnit: SoundUnitRef113c | undefined =
        req.unit ??
        (req.unitId !== undefined
          ? {
              unitType: (req.unitType as SoundUnitRef113c['unitType']) ?? 'player',
              id: req.unitId,
              ...(req.x !== undefined ? { x: req.x } : {}),
              ...(req.y !== undefined ? { y: req.y } : {}),
              ...(req.local !== undefined
                ? { isLocalPlayer: req.local }
                : req.isLocalPlayer !== undefined
                  ? { isLocalPlayer: req.isLocalPlayer }
                  : {}),
            }
          : undefined)
      if (
        resolvedPlayUnit &&
        (req.skillId === 151 || (req.soundId >= 2531 && req.soundId <= 2534))
      ) {
        this.stopUnitSound(resolvedPlayUnit, 2531)
      }
      const h = this.playSound(req.soundId, {
        ...(resolvedPlayUnit !== undefined ? { unit: resolvedPlayUnit } : {}),
        x: req.x,
        y: req.y,
        ...(req.local !== undefined
          ? { local: req.local, isLocalPlayer: req.local }
          : req.isLocalPlayer !== undefined
            ? { local: req.isLocalPlayer, isLocalPlayer: req.isLocalPlayer }
            : {}),
        volume: req.volumeOverride ?? req.volume,
        delayTicks: req.delayTicks,
        a2: req.a2,
        a3: req.a3,
      })
      handles.push(h)
    }
    return handles
  }

  prefetchBackground(): void {
    for (const pack of SFX_PACKS_113C) {
      if (pack.tier === 'background') this.loader.prefetch(pack.packId)
    }
  }
}
