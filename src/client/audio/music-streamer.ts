/**
 * Diablo II v1.13c Dual-Deck BGM & Quest Stinger Streamer (`src/client/audio/music-streamer.ts`, #945 F13).
 *
 * Ground truth (`D2Client.dll` `0x6faf54e0–0x6faf5962`):
 * - Uses two persistent `<audio>` elements (`Deck A` and `Deck B`) routed through
 *   `MediaElementAudioSourceNode -> deck fade GainNode -> musicGain -> masterGain -> destination`.
 * - Streams `.webm` Opus BGM files progressively via the browser media pipeline.
 * - Crossfades over `Fade Out` / `Fade In` ticks (25 Hz, default 35 ticks = 1.4 s when 0) when
 *   changing tracks, and preserves continuous playback without restarting when moving between
 *   adjacent levels that share the same `SoundEnviron.txt` `Song` ID.
 * - Supports `Block 1..3` section/loop offsets (22,050 Hz frame offsets converted to seconds).
 * - Supports quest resolution stinger overrides (`4685..4698`, `Loop = 0`) with automatic
 *   restoration of the interrupted looping BGM track when the stinger finishes.
 */

import {
  getMusicTrack113c,
  type MusicTrackMeta113c,
} from '../../common/audio/music-tracks-113c.ts'
import {
  SOUND_ENVIRON_113C,
  getSoundEnvironForLevel113c,
} from '../../common/audio/sound-environ-113c.ts'

export const MUSIC_OPTIONS_SOUND_ID_113C = 4668
export const MUSIC_TITLE_SOUND_ID_113C = 4699
export const MUSIC_ACT5_INTRO_SOUND_ID_113C = 4684
export const MUSIC_BGM_RANGE_113C: readonly [number, number] = [4657, 4684]
export const MUSIC_QUEST_STINGER_RANGE_113C: readonly [number, number] = [4685, 4698]
export const MUSIC_ROOM_DEBOUNCE_TICKS_113C = 75
export const MUSIC_RESUME_SCAN_TICKS_113C = 125
export const DEFAULT_CROSSFADE_TICKS_113C = 0
/**
 * Bounded 25 Hz tick backoff delays for retrying a failed browser `<audio>` network/decode load
 * (`NotSupportedError` / `MEDIA_ERR_SRC_NOT_SUPPORTED`): 2 s, 4 s, 8 s, 16 s (4 automatic retries).
 */
export const MUSIC_LOAD_RETRY_DELAYS_TICKS: readonly number[] = [50, 100, 200, 400]
/** Minimum 25 Hz ticks between gesture-driven (`unlock()`) reloads of a failed deck (1 s). */
export const MUSIC_UNLOCK_RELOAD_COOLDOWN_TICKS = 25

export interface MusicAudioElementLike {
  src: string
  loop: boolean
  preload: string
  volume: number
  muted: boolean
  currentTime: number
  readonly duration: number
  readonly paused: boolean
  readonly ended?: boolean | undefined
  readonly readyState?: number | undefined
  readonly error?: { readonly code?: number | undefined } | null | undefined
  play(): Promise<void>
  pause(): void
  load?(): void
  advance?(dtSec: number): void
  addEventListener(type: string, cb: (ev?: unknown) => void): void
  removeEventListener(type: string, cb: (ev?: unknown) => void): void
}

export interface MusicStreamerOptions {
  readonly ctx?: AudioContext | null | undefined
  readonly context?: AudioContext | null | undefined
  readonly getContext?: (() => AudioContext | null) | undefined
  readonly output?: AudioNode | null | undefined
  readonly outputNode?: AudioNode | null | undefined
  readonly musicGain?: GainNode | null | undefined
  readonly masterGain?: GainNode | null | undefined
  readonly getOutput?: (() => { readonly ctx: AudioContext; readonly node: AudioNode } | null) | undefined
  readonly createAudioElement?: ((src?: string) => MusicAudioElementLike) | undefined
  readonly getMusicVolume?: (() => number) | undefined
  readonly getSfxVolume?: (() => number) | undefined
  readonly getMasterVolume?: (() => number) | undefined
  readonly isMuted?: (() => boolean) | undefined
  /** `D2Client.dll 0x6FAF57EF -> 0x6FB55440`: returns true when `gpPlayer` is dead so delayed quest monologues are suppressed. */
  readonly isPlayerDead?: (() => boolean) | undefined
  /** Callback invoked when a scheduled quest-override speech fires at `overrideSpeechTick` (`0x6FAF5804`). */
  readonly onOverrideSpeech?: ((speechId: number) => void) | undefined
}

export interface QuestStingerOverrideOptions113c {
  readonly delayTicks?: number | undefined
  readonly durationTicks?: number | undefined
  /** Caller `ebx` resume-block index (`0` = restart at 0, `1..3` = `Block1..3`; boolean `false` -> `0`, `true` -> `1`). */
  readonly resumeBlock?: boolean | number | undefined
  readonly speechId?: number | undefined
  readonly speechDelayTicks?: number | undefined
  readonly enableSpeech?: boolean | undefined
  readonly onOverrideSpeech?: ((speechId: number) => void) | undefined
  readonly onEnded?: (() => void) | undefined
}

export interface PlayTrackOptions {
  readonly blockIndex?: number | undefined
  readonly randomBlock?: boolean | undefined
  readonly seed?: number | undefined
  readonly immediate?: boolean | undefined
  readonly loop?: boolean | undefined
  readonly onEnded?: (() => void) | undefined
}

interface DeckFadeState {
  readonly fromGain: number
  readonly toGain: number
  elapsedTicks: number
  readonly durationTicks: number
  readonly pauseOnComplete: boolean
}

interface MusicDeckSlot {
  readonly label: 'A' | 'B'
  readonly element: MusicAudioElementLike
  sourceNode: MediaElementAudioSourceNode | null
  gainNode: GainNode | null
  trackId: number
  gainValue: number
  fade: DeckFadeState | null
  /**
   * True from `startDeck()` until the element's `play()` promise resolves, the deck is halted, or the
   * start is aborted (`AbortError`). It stays true after any other rejected `play()` (autoplay gate,
   * failed load): the song has been started as far as MusicTick is concerned and is waiting for
   * `unlock()`, not stopped.
   */
  startHeld: boolean
  /** Bumped by every `startDeck()` / `haltDeck()` so a superseded `play()` promise cannot touch the slot. */
  startToken: number
  /** True while the latest `play()` promise on this slot has not yet settled. */
  playInFlight: boolean
  /** True when the active track failed at the media/network layer (`NotSupportedError` or `element.error`). */
  loadFailed: boolean
  /** Number of automatic reload attempts already issued for the current failed load. */
  loadRetryCount: number
  /** Next `currentTick` at which an automatic reload will run, or `null` when idle/exhausted. */
  nextLoadRetryTick: number | null
  /** Last `currentTick` at which `reloadDeck()` ran for this slot, used to coalesce burst `unlock()` calls. */
  lastReloadTick: number | null
  /** Intended initial seek offset (seconds) preserved across deferred reload after a load failure. */
  targetSeekSec: number
  /** Cleanup callback for a pending `loadedmetadata`/`error` deferred seek (`D2sound!#10039`). */
  pendingSeekCleanup: (() => void) | null
  /** Bumped by `clearPendingSeek()` so a stale deferred seek callback cannot seek a newer/stopped track. */
  seekToken: number
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

function defaultCreateAudioElement(src = ''): MusicAudioElementLike {
  const g = globalThis as {
    Audio?: new (s?: string) => MusicAudioElementLike
    HTMLAudioElement?: new (s?: string) => MusicAudioElementLike
  }
  const Ctor = g.Audio ?? g.HTMLAudioElement
  if (typeof Ctor === 'function') {
    const el = new Ctor(src)
    el.preload = 'auto'
    return el
  }
  // Headless fallback if neither Audio nor HTMLAudioElement is installed globally
  let currentSrc = src
  let currentTime = 0
  let paused = true
  let ended = false
  const listeners = new Map<string, Set<(ev?: unknown) => void>>()
  return {
    get src(): string {
      return currentSrc
    },
    set src(v: string) {
      currentSrc = v
      currentTime = 0
      ended = false
    },
    loop: false,
    preload: 'auto',
    volume: 1,
    muted: false,
    get currentTime(): number {
      return currentTime
    },
    set currentTime(sec: number) {
      if (!Number.isFinite(sec) || sec < 0) {
        throw new RangeError(`HTMLAudioElement.currentTime: invalid value ${String(sec)}`)
      }
      currentTime = sec
    },
    duration: Number.NaN,
    get paused(): boolean {
      return paused
    },
    get ended(): boolean {
      return ended
    },
    play(): Promise<void> {
      paused = false
      ended = false
      return Promise.resolve()
    },
    pause(): void {
      paused = true
    },
    load(): void {
      /* no-op */
    },
    addEventListener(type: string, cb: (ev?: unknown) => void): void {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: (ev?: unknown) => void): void {
      listeners.get(type)?.delete(cb)
    },
  }
}

export class MusicStreamer {
  private readonly options: MusicStreamerOptions
  private readonly createAudioElementFn: (src?: string) => MusicAudioElementLike
  private deckA: MusicDeckSlot | null = null
  private deckB: MusicDeckSlot | null = null
  private activeDeck: MusicDeckSlot | null = null
  private activeTrackId = 0
  private boundContext: AudioContext | null = null
  private internalMasterGain: GainNode | null = null
  private internalMusicGain: GainNode | null = null
  private pendingResumeDeck: MusicDeckSlot | null = null
  private savedBgmState: {
    readonly soundId: number
    readonly resumeBlock: boolean
  } | null = null
  private stingerOnEnded: (() => void) | null = null
  private pendingQuestStinger: {
    readonly soundId: number
    readonly fireAtTick: number
    readonly durationTicks: number
    readonly endTick: number | null
    readonly resumeBlock: boolean
    readonly onEnded?: (() => void) | undefined
  } | null = null
  private pendingOverrideSpeech: {
    readonly speechId: number
    readonly fireAtTick: number
    readonly onFire?: ((speechId: number) => void) | undefined
  } | null = null
  private overrideSongId = 0
  private questStingerEndTick: number | null = null
  private bgmMuteUntilTick: number | null = null
  /** 28-entry per-song resume block marker table (`[0x6fbc75b8 + (song - 4657) * 4]`, #1755). */
  private readonly resumeBlockFrames = new Int32Array(28)
  private currentTick = 0
  private roomStampTick = 0
  private lastLevelId = -1
  private inGameSongId = 0
  private pendingRoomSongId: number | null = null
  private pendingRoomOpts: PlayTrackOptions | undefined = undefined
  private ticksSinceResumeScan = 0
  private lastSyncedGameTick: number | null = null

  /** D2sound.#10042 (`0x6F9B9B30`): default Music Volume = 50 (`0x32` -> `0.5`). */
  private musicVolume = 0.5
  private sfxVolume = 1
  private masterVolume = 1
  private muted = false
  private soloDuckRatio = 1

  constructor(options: MusicStreamerOptions = {}) {
    this.options = options
    this.createAudioElementFn = options.createAudioElement ?? defaultCreateAudioElement
    if (options.getMusicVolume) this.musicVolume = clamp01(options.getMusicVolume())
    if (options.getSfxVolume) this.sfxVolume = clamp01(options.getSfxVolume())
    if (options.getMasterVolume) this.masterVolume = clamp01(options.getMasterVolume())
    if (options.isMuted) this.muted = Boolean(options.isMuted())

    // If audio element constructor or factory is available at construction time, initialize the 2 decks immediately.
    const g = globalThis as { Audio?: unknown; HTMLAudioElement?: unknown }
    if (options.createAudioElement !== undefined || typeof g.Audio === 'function' || typeof g.HTMLAudioElement === 'function') {
      this.ensureDecks()
      this.ensureGraph()
    }
  }

  get soloDuck(): number {
    return Math.round(this.soloDuckRatio * 100)
  }

  getSoloDuck(): number {
    return this.soloDuckRatio
  }

  setSoloDuck(active: boolean | number): void {
    if (typeof active === 'number') {
      this.soloDuckRatio = active > 1 ? Math.max(0, Math.min(1, active / 100)) : Math.max(0, Math.min(1, active))
    } else {
      this.soloDuckRatio = active ? 0.7 : 1
    }
    this.applySettings()
  }

  setSoloActive(active: boolean): void {
    this.setSoloDuck(active)
  }

  get currentSongId(): number {
    return this.activeTrackId
  }

  get activeSongId(): number {
    return this.activeTrackId
  }

  get currentTrackId(): number {
    return this.activeTrackId
  }

  get songId(): number {
    return this.activeTrackId
  }

  getCurrentSongId(): number {
    return this.activeTrackId
  }

  getActiveSongId(): number {
    return this.activeTrackId
  }

  get bgmMutedUntilTick(): number | null {
    return this.bgmMuteUntilTick
  }

  get scheduledQuestStinger(): {
    readonly soundId: number
    readonly fireAtTick: number
    readonly durationTicks: number
    readonly resumeBlock: boolean
  } | null {
    if (this.pendingQuestStinger === null) return null
    return {
      soundId: this.pendingQuestStinger.soundId,
      fireAtTick: this.pendingQuestStinger.fireAtTick,
      durationTicks: this.pendingQuestStinger.durationTicks,
      resumeBlock: this.pendingQuestStinger.resumeBlock,
    }
  }

  get activeQuestStingerEndTick(): number | null {
    return this.questStingerEndTick
  }

  /**
   * `D2Client.dll 0x6FAF5788..0x6FAF5829`: true while a song override (`[0x6FBCC354] != 0`) or
   * timed BGM silence (`0x2C` code 37) has not yet reached `[0x6FBCC370]`.
   * Suppresses BGM auto-restart, area-entry speech, and resume-block scanning.
   */
  isOverrideActive(): boolean {
    if (this.questStingerEndTick !== null && this.currentTick < this.questStingerEndTick) {
      return true
    }
    if (this.bgmMuteUntilTick !== null && this.currentTick < this.bgmMuteUntilTick) {
      return true
    }
    if (this.pendingQuestStinger !== null) {
      return true
    }
    return false
  }

  private writeExplicitOverrideResumeMarker(songId: number, resumeBlockIdx: number): void {
    if (!this.isInGameBgmId(songId)) return
    const slotIdx = songId - MUSIC_BGM_RANGE_113C[0]
    if (resumeBlockIdx <= 0) {
      // 0x6faf55d4: xor edi, edi; mov [0x6fbc75b8 + esi*4], edi
      this.resumeBlockFrames[slotIdx] = 0
      return
    }
    // 0x6faf55ce: mov edi, DWORD PTR [edi + ebx*4 + 0x50] -> Sounds.txt Block1..3 (ebx = 1..3)
    const track = getMusicTrack113c(songId)
    if (track === undefined) {
      this.resumeBlockFrames[slotIdx] = 0
      return
    }
    const rawBlock =
      resumeBlockIdx === 1 ? track.block1 : resumeBlockIdx === 2 ? track.block2 : resumeBlockIdx === 3 ? track.block3 : 0
    this.resumeBlockFrames[slotIdx] = rawBlock > 0 && rawBlock < track.frames ? rawBlock : 0
  }

  private isPlayingTrack(soundId: number): boolean {
    if (soundId <= 0) return false
    const deck = this.activeDeck
    if (this.activeTrackId !== soundId || deck === null) return false
    // `IsSoundPlaying(curSong)` (callee `0x6FB37D20`, called from `0x6FAF5849..0x6FAF58A8`) only looks
    // the song id up in the sound-record list: a song is playing from the moment it is started until
    // its record is removed, whether or not it is audible yet.
    // An `HTMLMediaElement` stays `paused` while its `play()` is still settling or was refused by the
    // browser's autoplay gate, so a started-but-held deck counts as playing; `unlock()` resumes it.
    // Treating it as stopped made MusicTick re-source the element (aborting its fetch) every 25 Hz tick.
    return !deck.element.paused || deck.startHeld
  }

  /** Records a media/network load failure on `slot` and schedules the next bounded retry tick if budget remains. */
  private markLoadFailed(slot: MusicDeckSlot): void {
    slot.loadFailed = true
    slot.startHeld = true
    if (slot.nextLoadRetryTick === null) {
      const delay = MUSIC_LOAD_RETRY_DELAYS_TICKS[slot.loadRetryCount]
      slot.nextLoadRetryTick = delay !== undefined ? this.currentTick + delay : null
    }
    if (this.activeDeck === slot) {
      this.pendingResumeDeck = slot
    }
  }

  private clearLoadFailureState(slot: MusicDeckSlot): void {
    slot.loadFailed = false
    slot.loadRetryCount = 0
    slot.nextLoadRetryTick = null
    slot.lastReloadTick = null
    slot.targetSeekSec = 0
  }

  /** Re-sources and calls `load()` on a failed deck so a browser stuck on `MEDIA_ERR_SRC_NOT_SUPPORTED` retries cleanly. */
  private reloadDeck(slot: MusicDeckSlot): void {
    const track = getMusicTrack113c(slot.trackId)
    if (track === undefined) {
      this.haltDeck(slot)
      return
    }
    slot.loadFailed = false
    slot.nextLoadRetryTick = null
    slot.lastReloadTick = this.currentTick
    this.clearPendingSeek(slot)
    slot.element.src = track.url
    if (typeof slot.element.load === 'function') {
      slot.element.load()
    }
    if (slot.targetSeekSec > 0) {
      this.seekDeck(slot, slot.targetSeekSec)
    }
    this.syncDeckGain(slot)
    this.startDeck(slot)
  }

  private isTrackBusAudible(track: MusicTrackMeta113c, musicEnabled: boolean): boolean {
    if (track.musicVol) return musicEnabled
    return !this.muted && this.masterVolume > 0 && this.sfxVolume > 0
  }

  /** Starts `slot`'s element and tracks the `play()` promise so a held start is not mistaken for a stopped song. */
  private startDeck(slot: MusicDeckSlot): void {
    slot.startToken += 1
    const token = slot.startToken
    slot.startHeld = true
    slot.playInFlight = true
    const p = slot.element.play() as Promise<void> | undefined
    if (p === undefined || typeof p.then !== 'function') {
      slot.playInFlight = false
      slot.startHeld = false
      this.clearLoadFailureState(slot)
      return
    }
    p.then(
      () => {
        if (slot.startToken === token) {
          slot.playInFlight = false
          slot.startHeld = false
          this.clearLoadFailureState(slot)
          if (this.pendingResumeDeck === slot) {
            this.pendingResumeDeck = null
          }
        }
      },
      (err: unknown) => {
        if (slot.startToken !== token) return
        slot.playInFlight = false
        const errName = (err as { name?: unknown } | null)?.name
        // `AbortError`: the start was cancelled by a pause or reload of the element that did not go
        // through `haltDeck()`. Nothing is waiting to play any more, which is the removed-record case
        // of `0x6FB37D20`, so the deck reads as stopped and MusicTick restarts curSong.
        // `NotSupportedError` (or a non-`NotAllowedError` with `element.error`): keep the hold so
        // 25 Hz `MusicTick` does not storm, and arm bounded reload/backoff (or `unlock()` reload).
        // `NotAllowedError`: autoplay gate — keep the hold until `unlock()` calls `play()` in place.
        if (errName === 'AbortError') {
          slot.startHeld = false
        } else if (errName === 'NotSupportedError' || (errName !== 'NotAllowedError' && slot.element.error != null)) {
          this.markLoadFailed(slot)
          return
        }
        if (this.activeDeck === slot) {
          this.pendingResumeDeck = slot
        }
      },
    )
  }

  /** Pauses `slot`'s element and drops any held start, so the deck reads as stopped. */
  private haltDeck(slot: MusicDeckSlot): void {
    this.clearPendingSeek(slot)
    this.clearLoadFailureState(slot)
    slot.startToken += 1
    slot.startHeld = false
    slot.playInFlight = false
    slot.element.pause()
  }

  /** Removes any pending `loadedmetadata`/`error` deferred-seek listener on `slot` and invalidates its token. */
  private clearPendingSeek(slot: MusicDeckSlot): void {
    slot.seekToken += 1
    if (slot.pendingSeekCleanup !== null) {
      slot.pendingSeekCleanup()
      slot.pendingSeekCleanup = null
    }
  }

  private scheduleDeferredSeek(slot: MusicDeckSlot, seekSec: number): void {
    const el = slot.element
    const token = slot.seekToken
    const expectedTrackId = slot.trackId
    const applySeek = (): void => {
      if (slot.seekToken !== token || slot.trackId !== expectedTrackId) {
        el.removeEventListener('loadedmetadata', applySeek)
        el.removeEventListener('error', cancelSeek)
        return
      }
      this.clearPendingSeek(slot)
      try {
        el.currentTime = seekSec
      } catch {
        /* ignore if element remains unseekable after metadata */
      }
    }
    const cancelSeek = (): void => {
      if (slot.seekToken === token) {
        this.clearPendingSeek(slot)
      } else {
        el.removeEventListener('loadedmetadata', applySeek)
        el.removeEventListener('error', cancelSeek)
      }
    }
    el.addEventListener('loadedmetadata', applySeek)
    el.addEventListener('error', cancelSeek)
    slot.pendingSeekCleanup = () => {
      el.removeEventListener('loadedmetadata', applySeek)
      el.removeEventListener('error', cancelSeek)
    }
  }

  /**
   * `D2sound!#10039` (`0x6F9B66F0`, `OpenStream`): seeks `slot` to `seekSec` synchronously when
   * metadata is available (`readyState !== 0`), or defers a non-zero seek to `loadedmetadata` when
   * `readyState === 0` (`HAVE_NOTHING`) so `Block 1..3` resume/random offsets are not silently dropped.
   */
  private seekDeck(slot: MusicDeckSlot, seekSec: number): void {
    this.clearPendingSeek(slot)
    if (!Number.isFinite(seekSec) || seekSec < 0) return
    const el = slot.element
    if (el.readyState === 0) {
      if (seekSec > 0) {
        this.scheduleDeferredSeek(slot, seekSec)
      }
      return
    }
    try {
      el.currentTime = seekSec
    } catch {
      if (seekSec > 0) {
        this.scheduleDeferredSeek(slot, seekSec)
      }
    }
  }

  /**
   * `D2Client.dll 0x6FB382B4..0x6FB382D3` (`Fade`): arms a fade-out to 0 over `fadeOutTicks` without
   * restarting or extending an already-active fade-out that ends at or before `now + fadeOutTicks`.
   */
  private beginDeckFadeOut(slot: MusicDeckSlot, fadeOutTicks: number, fallbackGain: number): void {
    if (
      slot.fade !== null &&
      slot.fade.toGain === 0 &&
      slot.fade.pauseOnComplete &&
      slot.fade.durationTicks - slot.fade.elapsedTicks <= fadeOutTicks
    ) {
      return
    }
    const fromGain =
      slot.fade !== null
        ? slot.gainValue
        : slot.gainValue > 0
          ? slot.gainValue
          : fallbackGain
    slot.fade = {
      fromGain,
      toGain: 0,
      elapsedTicks: 0,
      durationTicks: fadeOutTicks,
      pauseOnComplete: true,
    }
  }

  private stopSoundById113c(soundId: number): void {
    if (soundId <= 0) return
    if (this.activeTrackId === soundId) {
      this.activeTrackId = 0
      this.activeDeck = null
    }
    if (this.deckA === null || this.deckB === null) return
    for (const slot of [this.deckA, this.deckB]) {
      if (slot.trackId === soundId) {
        slot.fade = null
        slot.gainValue = 0
        slot.trackId = 0
        this.syncDeckGain(slot)
        this.haltDeck(slot)
      }
    }
  }

  private resumeSavedBgm(): void {
    const saved = this.savedBgmState
    this.savedBgmState = null
    if (saved === null) return
    this.playTrack(saved.soundId, saved.resumeBlock ? undefined : { blockIndex: 0 })
  }

  getDecks(): readonly [MusicAudioElementLike, MusicAudioElementLike] {
    const [a, b] = this.ensureDecks()
    return [a.element, b.element]
  }

  private ensureDecks(): [MusicDeckSlot, MusicDeckSlot] {
    if (this.deckA !== null && this.deckB !== null) {
      return [this.deckA, this.deckB]
    }
    const elA = this.createAudioElementFn()
    const elB = this.createAudioElementFn()
    elA.preload = 'auto'
    elB.preload = 'auto'
    const slotA: MusicDeckSlot = {
      label: 'A',
      element: elA,
      sourceNode: null,
      gainNode: null,
      trackId: 0,
      gainValue: 0,
      fade: null,
      startHeld: false,
      startToken: 0,
      playInFlight: false,
      loadFailed: false,
      loadRetryCount: 0,
      nextLoadRetryTick: null,
      lastReloadTick: null,
      targetSeekSec: 0,
      pendingSeekCleanup: null,
      seekToken: 0,
    }
    const slotB: MusicDeckSlot = {
      label: 'B',
      element: elB,
      sourceNode: null,
      gainNode: null,
      trackId: 0,
      gainValue: 0,
      fade: null,
      startHeld: false,
      startToken: 0,
      playInFlight: false,
      loadFailed: false,
      loadRetryCount: 0,
      nextLoadRetryTick: null,
      lastReloadTick: null,
      targetSeekSec: 0,
      pendingSeekCleanup: null,
      seekToken: 0,
    }
    elA.addEventListener('ended', () => this.handleDeckEnded(slotA))
    elB.addEventListener('ended', () => this.handleDeckEnded(slotB))
    this.deckA = slotA
    this.deckB = slotB
    return [slotA, slotB]
  }

  private resolveContext(): AudioContext | null {
    return (
      this.options.ctx ??
      this.options.context ??
      this.options.getContext?.() ??
      this.options.getOutput?.()?.ctx ??
      null
    )
  }

  private resolveOutputNode(ctx: AudioContext): AudioNode {
    const explicitOut =
      this.options.output ??
      this.options.outputNode ??
      this.options.musicGain ??
      this.options.getOutput?.()?.node
    if (explicitOut !== undefined && explicitOut !== null) {
      return explicitOut
    }
    if (this.internalMusicGain !== null && this.boundContext === ctx) {
      return this.internalMusicGain
    }
    const master = this.options.masterGain ?? ctx.createGain()
    if (this.options.masterGain === undefined || this.options.masterGain === null) {
      master.connect(ctx.destination)
    }
    const music = ctx.createGain()
    music.connect(master)
    this.internalMasterGain = master
    this.internalMusicGain = music
    return music
  }

  private ensureGraph(): void {
    const ctx = this.resolveContext()
    if (ctx === null) return
    const [slotA, slotB] = this.ensureDecks()
    if (this.boundContext === ctx && slotA.sourceNode !== null && slotB.sourceNode !== null) {
      return
    }
    const outputNode = this.resolveOutputNode(ctx)
    this.boundContext = ctx
    for (const slot of [slotA, slotB]) {
      const gain = ctx.createGain()
      gain.gain.value = slot.gainValue
      gain.connect(outputNode)
      slot.gainNode = gain
      if (typeof ctx.createMediaElementSource === 'function') {
        const srcNode = ctx.createMediaElementSource(slot.element as unknown as HTMLMediaElement)
        srcNode.connect(gain)
        slot.sourceNode = srcNode
      }
    }
  }

  private computeTrackTargetGain(track: MusicTrackMeta113c): number {
    this.refreshVolumesFromOptions()
    if (this.muted) return 0
    const rowGain = Math.max(0, Math.min(1, track.volume / 255))
    const busGain = track.musicVol ? this.musicVolume : this.sfxVolume
    return rowGain * busGain * this.masterVolume
  }

  private refreshVolumesFromOptions(): void {
    if (this.options.getMusicVolume) this.musicVolume = clamp01(this.options.getMusicVolume())
    if (this.options.getSfxVolume) this.sfxVolume = clamp01(this.options.getSfxVolume())
    if (this.options.getMasterVolume) this.masterVolume = clamp01(this.options.getMasterVolume())
    if (this.options.isMuted) this.muted = Boolean(this.options.isMuted())
  }

  private syncDeckGain(slot: MusicDeckSlot): void {
    const effective = this.muted ? 0 : Math.max(0, Math.min(1, slot.gainValue * this.soloDuckRatio))
    if (slot.gainNode !== null) {
      slot.gainNode.gain.value = effective
    }
    if (slot.sourceNode !== null && slot.gainNode !== null) {
      slot.element.volume = effective === 0 ? 0 : 1
    } else {
      slot.element.volume = effective
    }
  }

  private isMusicEnabled(): boolean {
    this.refreshVolumesFromOptions()
    return !this.muted && this.musicVolume > 0 && this.masterVolume > 0
  }

  private isQuestStingerId(soundId: number): boolean {
    return (
      soundId >= MUSIC_QUEST_STINGER_RANGE_113C[0] &&
      soundId <= MUSIC_QUEST_STINGER_RANGE_113C[1]
    )
  }

  private isInGameBgmId(soundId: number): boolean {
    return soundId >= MUSIC_BGM_RANGE_113C[0] && soundId <= MUSIC_BGM_RANGE_113C[1]
  }

  /**
   * Computes the next `Block 1..3` frame offset (`0x6faf5917–0x6faf5940`) strictly greater than
   * `currentTimeSec * sampleRate`, or `0` if none is greater (#1755).
   */
  computeNextBlockFrames(soundId: number, currentTimeSec: number): number {
    if (!this.isInGameBgmId(soundId)) return 0
    const track = getMusicTrack113c(soundId)
    if (track === undefined) return 0
    const posFrames = Math.floor(
      Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0) * track.sampleRate,
    )
    for (const b of [track.block1, track.block2, track.block3]) {
      if (b > 0 && b < track.frames && b > posFrames) {
        return b
      }
    }
    return 0
  }

  getResumeBlockFrames(soundId: number): number {
    if (!this.isInGameBgmId(soundId)) return 0
    return this.resumeBlockFrames[soundId - MUSIC_BGM_RANGE_113C[0]] ?? 0
  }

  private updateResumeMarkerForDeck(slot: MusicDeckSlot): void {
    if (!this.isInGameBgmId(slot.trackId)) return
    const nextBlock = this.computeNextBlockFrames(slot.trackId, slot.element.currentTime)
    this.resumeBlockFrames[slot.trackId - MUSIC_BGM_RANGE_113C[0]] = nextBlock
  }

  private resolveSeekSeconds(track: MusicTrackMeta113c, opts?: PlayTrackOptions): number {
    const validBlocks = [track.block1, track.block2, track.block3].filter(
      (b) => b >= 0 && b < track.frames,
    )
    if (opts?.blockIndex !== undefined) {
      if (typeof opts.blockIndex === 'number' && Number.isFinite(opts.blockIndex)) {
        const idx = Math.floor(opts.blockIndex)
        if (idx >= 1 && idx <= validBlocks.length) {
          return validBlocks[idx - 1]! / track.sampleRate
        }
      }
      return 0
    }
    if (opts?.randomBlock === true && validBlocks.length > 0) {
      const pick = Math.abs(Math.trunc(opts.seed ?? 0)) % (validBlocks.length + 1)
      if (pick >= 1 && pick <= validBlocks.length) {
        return validBlocks[pick - 1]! / track.sampleRate
      }
    }
    if (this.isInGameBgmId(track.id)) {
      const resumeFrames = this.resumeBlockFrames[track.id - MUSIC_BGM_RANGE_113C[0]] ?? 0
      if (resumeFrames > 0 && resumeFrames < track.frames) {
        return resumeFrames / track.sampleRate
      }
    }
    return 0
  }

  private handleDeckEnded(slot: MusicDeckSlot): void {
    const track = getMusicTrack113c(slot.trackId)
    if (track !== undefined && slot.element.loop) {
      this.seekDeck(slot, 0)
      this.startDeck(slot)
      return
    }
    this.haltDeck(slot)
    if (this.isQuestStingerId(slot.trackId)) {
      if (slot !== this.activeDeck) return
      const cb = this.stingerOnEnded
      this.stingerOnEnded = null
      if (cb !== null) {
        cb()
      }
      // 0x6faf581d..0x6faf5829: when an explicit duration override (`[0x6fbcc370]`) is active,
      // wait until `currentTick >= questStingerEndTick` before resuming BGM; only resume
      // immediately on deck-ended when no timed override end tick was armed.
      if (this.questStingerEndTick === null) {
        if (this.savedBgmState !== null) {
          this.resumeSavedBgm()
        }
      }
      return
    }
    if (slot !== this.activeDeck) return
  }

  /**
   * `0x6fb388b0` (`#1756`, `#1757`): Fades out all active looping BGM records (`4657..4684`).
   * Never touches quest stingers (`4685..4698`), and uses `Fade Out == 0` -> immediate stop without
   * an invented 35-tick fallback.
   */
  fadeOutBgm(immediate = false, preserveResumeMarker = false): void {
    this.pendingResumeDeck = null
    if (this.activeDeck !== null && !this.isQuestStingerId(this.activeDeck.trackId)) {
      this.activeTrackId = 0
      this.activeDeck = null
    }
    if (this.deckA === null || this.deckB === null) return
    for (const slot of [this.deckA, this.deckB]) {
      if (this.isQuestStingerId(slot.trackId)) continue
      if (slot.trackId <= 0) continue
      const wasPlaying = !slot.element.paused && !slot.loadFailed
      if (!preserveResumeMarker && wasPlaying && slot.element.currentTime > 0) {
        this.updateResumeMarkerForDeck(slot)
      }
      const track = getMusicTrack113c(slot.trackId)
      const fadeOutTicks = track !== undefined && track.fadeOut > 0 ? track.fadeOut : 0
      if (!immediate && wasPlaying && fadeOutTicks > 0) {
        const fallbackGain = track !== undefined ? this.computeTrackTargetGain(track) : 0
        this.beginDeckFadeOut(slot, fadeOutTicks, fallbackGain)
      } else {
        slot.fade = null
        slot.gainValue = 0
        this.syncDeckGain(slot)
        this.haltDeck(slot)
      }
    }
  }

  playTrack(soundId: number, opts?: PlayTrackOptions): boolean {
    if (typeof soundId !== 'number' || !Number.isInteger(soundId)) {
      return false
    }
    const track = getMusicTrack113c(soundId)
    if (track === undefined) {
      return false
    }

    const [slotA, slotB] = this.ensureDecks()
    this.ensureGraph()

    // Same-Song continuity: if already playing or held pending autoplay/load on this exact track,
    // do not restart or swap decks.
    if (
      this.activeTrackId === soundId &&
      this.activeDeck !== null &&
      (!this.activeDeck.element.paused || this.activeDeck.startHeld)
    ) {
      if (opts?.blockIndex !== undefined) {
        const seekSec = this.resolveSeekSeconds(track, opts)
        this.activeDeck.targetSeekSec = seekSec
        this.seekDeck(this.activeDeck, seekSec)
      }
      return true
    }

    this.pendingResumeDeck = null
    const prevDeck = this.activeDeck
    const wasPlaying = prevDeck !== null && !prevDeck.element.paused && !prevDeck.loadFailed
    const incomingDeck = prevDeck === slotA ? slotB : slotA

    if (!incomingDeck.element.paused || incomingDeck.startHeld) {
      this.haltDeck(incomingDeck)
    }

    if (prevDeck !== null && prevDeck !== incomingDeck) {
      if (wasPlaying) {
        if (prevDeck.element.currentTime > 0 && !this.isQuestStingerId(soundId)) {
          this.updateResumeMarkerForDeck(prevDeck)
        }
        if (opts?.immediate === true) {
          prevDeck.fade = null
          prevDeck.gainValue = 0
          this.syncDeckGain(prevDeck)
          this.haltDeck(prevDeck)
        } else if (this.isQuestStingerId(prevDeck.trackId)) {
          // 0x6fb388b0 (#1757): quest stingers (4685..4698) are never faded by BGM selection
          prevDeck.fade = null
        } else {
          const prevTrack = getMusicTrack113c(prevDeck.trackId)
          const fadeOutTicks =
            prevTrack !== undefined && prevTrack.fadeOut > 0 ? prevTrack.fadeOut : 0
          if (fadeOutTicks > 0) {
            this.beginDeckFadeOut(prevDeck, fadeOutTicks, this.computeTrackTargetGain(prevTrack ?? track))
          } else {
            prevDeck.fade = null
            prevDeck.gainValue = 0
            this.syncDeckGain(prevDeck)
            this.haltDeck(prevDeck)
          }
        }
      } else {
        prevDeck.fade = null
        prevDeck.gainValue = 0
        this.syncDeckGain(prevDeck)
        this.haltDeck(prevDeck)
      }
    }

    const targetGain = this.computeTrackTargetGain(track)
    incomingDeck.fade = null
    incomingDeck.trackId = soundId
    this.clearPendingSeek(incomingDeck)
    this.clearLoadFailureState(incomingDeck)
    incomingDeck.element.src = track.url
    incomingDeck.element.loop = opts?.loop ?? track.loop
    const seekSec = this.resolveSeekSeconds(track, opts)
    incomingDeck.targetSeekSec = seekSec
    this.seekDeck(incomingDeck, seekSec)

    const usedResumeMarker =
      opts?.blockIndex === undefined &&
      opts?.randomBlock !== true &&
      this.isInGameBgmId(soundId) &&
      seekSec > 0
    if (opts?.immediate === true || (!wasPlaying && !usedResumeMarker) || track.fadeIn <= 0) {
      incomingDeck.gainValue = targetGain
      this.syncDeckGain(incomingDeck)
    } else {
      const fadeInTicks = track.fadeIn
      incomingDeck.gainValue = 0
      this.syncDeckGain(incomingDeck)
      incomingDeck.fade = {
        fromGain: 0,
        toGain: targetGain,
        elapsedTicks: 0,
        durationTicks: fadeInTicks,
        pauseOnComplete: false,
      }
    }

    this.activeDeck = incomingDeck
    this.activeTrackId = soundId
    if (this.isInGameBgmId(soundId)) {
      this.ticksSinceResumeScan = 0
      if (this.inGameSongId !== 0) {
        this.inGameSongId = soundId
        this.pendingRoomSongId = null
        this.pendingRoomOpts = undefined
      }
    }
    if (opts?.onEnded !== undefined) {
      this.stingerOnEnded = opts.onEnded
    }

    this.startDeck(incomingDeck)
    return true
  }

  playSong(soundId: number, opts?: PlayTrackOptions): boolean {
    return this.playTrack(soundId, opts)
  }

  playMusic(soundId: number, opts?: PlayTrackOptions): boolean {
    return this.playTrack(soundId, opts)
  }

  play(soundId: number, opts?: PlayTrackOptions): boolean {
    return this.playTrack(soundId, opts)
  }

  playOptionsMusic(): boolean {
    this.inGameSongId = 0
    this.lastLevelId = -1
    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.savedBgmState = null
    this.stingerOnEnded = null
    this.pendingQuestStinger = null
    this.pendingOverrideSpeech = null
    this.overrideSongId = 0
    this.questStingerEndTick = null
    this.bgmMuteUntilTick = null
    return this.playTrack(MUSIC_OPTIONS_SOUND_ID_113C)
  }

  playFrontendMusic(): boolean {
    return this.playTitleMusic()
  }

  playTitleMusic(): boolean {
    this.inGameSongId = 0
    this.lastLevelId = -1
    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.savedBgmState = null
    this.stingerOnEnded = null
    this.pendingQuestStinger = null
    this.pendingOverrideSpeech = null
    this.overrideSongId = 0
    this.questStingerEndTick = null
    this.bgmMuteUntilTick = null
    return this.playTrack(MUSIC_TITLE_SOUND_ID_113C)
  }

  playActIntroMusic(act: number): boolean {
    this.inGameSongId = 0
    this.lastLevelId = -1
    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.savedBgmState = null
    this.stingerOnEnded = null
    this.pendingQuestStinger = null
    this.pendingOverrideSpeech = null
    this.overrideSongId = 0
    this.questStingerEndTick = null
    this.bgmMuteUntilTick = null
    const targetId = act === 4 || act === 5 ? MUSIC_ACT5_INTRO_SOUND_ID_113C : MUSIC_OPTIONS_SOUND_ID_113C
    return this.playTrack(targetId)
  }

  playActIntro(act: number): boolean {
    return this.playActIntroMusic(act)
  }

  private applyRoomSongSelection(rawSong: number, opts?: PlayTrackOptions, levelId?: number): boolean {
    const song = this.isInGameBgmId(rawSong) ? rawSong : 0
    // D2Client.dll 0x6FAF5689..0x6FAF569B: stamp `roomStampTick` ([0x6fbcc340]) ONLY when level changes.
    if (levelId === undefined || levelId !== this.lastLevelId) {
      this.lastLevelId = levelId ?? -1
      this.roomStampTick = this.currentTick
    }
    this.pendingRoomSongId = song
    this.pendingRoomOpts = opts

    const musicEnabled = this.isMusicEnabled()
    const allowImmediate =
      this.inGameSongId === 0 ||
      !musicEnabled ||
      opts?.immediate === true ||
      opts?.blockIndex !== undefined ||
      song === this.inGameSongId

    if (!allowImmediate) {
      return true
    }

    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.inGameSongId = song
    this.ticksSinceResumeScan = 0

    if (song === 0 || !musicEnabled) {
      this.savedBgmState = null
      this.fadeOutBgm(opts?.immediate === true)
      return false
    }

    // D2Client.dll 0x6FAF581D..0x6FAF5829: while a timed BGM mute (code 37) or scheduled quest stinger window
    // is active (`nowTick < [0x6FBCC370]`), keep BGM muted and defer resumption until the window expires.
    if (this.isOverrideActive()) {
      this.savedBgmState = {
        soundId: song,
        resumeBlock: this.savedBgmState?.resumeBlock ?? false,
      }
      return true
    }

    this.savedBgmState = null
    this.stingerOnEnded = null
    const effectiveOpts =
      this.activeTrackId === MUSIC_TITLE_SOUND_ID_113C && opts?.immediate === undefined
        ? { ...opts, immediate: true }
        : opts
    return this.playTrack(song, effectiveOpts)
  }

  onEnterSoundEnviron(envIdx: number, opts?: PlayTrackOptions): boolean {
    const env = SOUND_ENVIRON_113C[envIdx] ?? SOUND_ENVIRON_113C[0]!
    return this.applyRoomSongSelection(env.song, opts)
  }

  onEnterArea(levelId: number, opts?: PlayTrackOptions): boolean {
    const env = getSoundEnvironForLevel113c(levelId)
    return this.applyRoomSongSelection(env.song, opts, levelId)
  }

  enterArea(levelId: number, opts?: PlayTrackOptions): boolean {
    return this.onEnterArea(levelId, opts)
  }

  setLevel(levelId: number, opts?: PlayTrackOptions): boolean {
    return this.onEnterArea(levelId, opts)
  }

  playLevelMusic(levelId: number, blockIndex?: number): boolean {
    return this.onEnterArea(levelId, blockIndex !== undefined ? { blockIndex } : undefined)
  }

  playQuestStinger(
    soundId: number,
    onEndedOrOpts?: (() => void) | QuestStingerOverrideOptions113c,
  ): boolean {
    const opts = typeof onEndedOrOpts === 'function' ? { onEnded: onEndedOrOpts } : (onEndedOrOpts ?? {})
    const isSilenceOverride = soundId === 0
    if (
      typeof soundId !== 'number' ||
      !Number.isInteger(soundId) ||
      (!isSilenceOverride && !this.isQuestStingerId(soundId))
    ) {
      return false
    }
    const track = isSilenceOverride ? undefined : getMusicTrack113c(soundId)
    if (!isSilenceOverride && track === undefined) return false

    const delayTicks =
      typeof opts.delayTicks === 'number' && Number.isFinite(opts.delayTicks) && opts.delayTicks > 0
        ? Math.trunc(opts.delayTicks)
        : 0
    const durationTicks =
      typeof opts.durationTicks === 'number' && Number.isFinite(opts.durationTicks) && opts.durationTicks > 0
        ? Math.trunc(opts.durationTicks)
        : 0
    const resumeBlockIdx =
      typeof opts.resumeBlock === 'number'
        ? Math.max(0, Math.trunc(opts.resumeBlock))
        : opts.resumeBlock === false
          ? 0
          : 1
    const resumeBlock = resumeBlockIdx > 0

    // D2Client.dll 0x6FAF559F..0x6FAF55EB: write explicit resume offset ONLY when BGM is actively playing
    // (`IsSoundPlaying(inGameSongId)`): ebx == 0 -> 0; ebx > 0 -> Sounds.txt[song].Block[ebx].
    if (
      this.activeDeck !== null &&
      !this.activeDeck.element.paused &&
      this.isInGameBgmId(this.activeTrackId)
    ) {
      this.writeExplicitOverrideResumeMarker(this.activeTrackId, resumeBlockIdx)
      this.savedBgmState = {
        soundId: this.activeTrackId,
        resumeBlock,
      }
      this.ticksSinceResumeScan = 0
    } else if (this.inGameSongId > 0 && this.isInGameBgmId(this.inGameSongId)) {
      this.savedBgmState = {
        soundId: this.inGameSongId,
        resumeBlock,
      }
    } else if (this.savedBgmState !== null) {
      this.savedBgmState = { soundId: this.savedBgmState.soundId, resumeBlock }
    }

    // D2Client.dll 0x6FAF561D..0x6FAF564A: arm delayed override speech when enableSpeech != 0 & speechId > 0.
    const speechId = typeof opts.speechId === 'number' && Number.isInteger(opts.speechId) && opts.speechId > 0 ? opts.speechId : 0
    const enableSpeech = opts.enableSpeech ?? speechId > 0
    const speechDelayTicks =
      typeof opts.speechDelayTicks === 'number' && Number.isFinite(opts.speechDelayTicks) && opts.speechDelayTicks > 0
        ? Math.trunc(opts.speechDelayTicks)
        : 0
    if (enableSpeech && speechId > 0) {
      this.pendingOverrideSpeech = {
        speechId,
        fireAtTick: this.currentTick + speechDelayTicks,
        ...(opts.onOverrideSpeech !== undefined ? { onFire: opts.onOverrideSpeech } : {}),
      }
    } else {
      this.pendingOverrideSpeech = null
    }

    const endTick = durationTicks > 0 ? this.currentTick + durationTicks : null
    this.stingerOnEnded = opts.onEnded ?? null
    this.overrideSongId = soundId

    if (isSilenceOverride) {
      // Timed silence (`0x6FAD3309` Countess `0x2C` code 37: songId=0, total=0x5DC=1500, ebx=0)
      this.pendingQuestStinger = null
      this.questStingerEndTick = endTick
      this.bgmMuteUntilTick = endTick
      this.fadeOutBgm(false, true)
      // Also silence any currently playing quest stinger so silence override takes effect immediately.
      if (this.activeDeck !== null && this.isQuestStingerId(this.activeDeck.trackId)) {
        this.activeDeck.fade = null
        this.activeDeck.gainValue = 0
        this.syncDeckGain(this.activeDeck)
        this.haltDeck(this.activeDeck)
        this.activeDeck = null
        this.activeTrackId = 0
      }
      return true
    }

    if (delayTicks > 0) {
      // D2Client.dll 0x6FAF55F2..0x6FAF564A: fade out BGM immediately at t0 (preserving explicit
      // resume marker written above), schedule stinger at t0 + delayTicks, and schedule end at t0 + durationTicks.
      this.pendingQuestStinger = {
        soundId,
        fireAtTick: this.currentTick + delayTicks,
        durationTicks,
        endTick,
        resumeBlock,
        ...(opts.onEnded !== undefined ? { onEnded: opts.onEnded } : {}),
      }
      this.questStingerEndTick = endTick
      this.fadeOutBgm(false, true)
      return true
    }

    this.pendingQuestStinger = null
    this.questStingerEndTick = endTick
    // Note: playTrack(stingerId) already fades out the previous BGM deck without overwriting
    // resumeBlockFrames (`!this.isQuestStingerId(soundId)` guard) and assigns the opposite deck.
    return this.playTrack(soundId, {
      loop: false,
      ...(opts.onEnded !== undefined ? { onEnded: opts.onEnded } : {}),
    })
  }

  /**
   * `D2Client.dll 0x6FAD3309 -> 0x6FAF5570(0, 0, durationTicks, speechId, 0, 0)` with `ebx=resumeBlock`:
   * Mutes active in-game BGM for `durationTicks` (e.g. `0x2C` code 37 = `0x5DC` = 1500 ticks) and resumes BGM afterward.
   */
  muteBgmForTicks(durationTicks: number, resumeBlock: boolean | number = false): void {
    const ticks = Number.isFinite(durationTicks) ? Math.trunc(durationTicks) : 0
    if (ticks <= 0) return
    this.playQuestStinger(0, { durationTicks: ticks, resumeBlock })
  }

  private stepOneTick(): void {
    this.currentTick += 1

    // 1. Step deck playback advances & fades (always runs every 25 Hz frame).
    if (this.deckA !== null && this.deckB !== null) {
      for (const slot of [this.deckA, this.deckB]) {
        if (!slot.element.paused && !slot.loadFailed && typeof slot.element.advance === 'function') {
          slot.element.advance(1 / 25)
        }
        if (slot.fade !== null) {
          slot.fade.elapsedTicks += 1
          if (slot.fade.elapsedTicks >= slot.fade.durationTicks) {
            const pauseOnComplete = slot.fade.pauseOnComplete
            slot.gainValue = slot.fade.toGain
            slot.fade = null
            this.syncDeckGain(slot)
            if (pauseOnComplete) {
              this.haltDeck(slot)
            }
          } else {
            const alpha = slot.fade.elapsedTicks / slot.fade.durationTicks
            slot.gainValue = slot.fade.fromGain + (slot.fade.toGain - slot.fade.fromGain) * alpha
            this.syncDeckGain(slot)
          }
        }
      }
    }

    // 2. Room-change song debounce (`0x6FAF574A`, 75 ticks) & mute/Song-0 fadeout (`0x6FAF576A..0x6FAF5782`).
    const musicEnabled = this.isMusicEnabled()
    if (this.pendingRoomSongId !== null) {
      if (
        this.inGameSongId === 0 ||
        !musicEnabled ||
        this.currentTick - this.roomStampTick >= MUSIC_ROOM_DEBOUNCE_TICKS_113C
      ) {
        const nextSong = this.pendingRoomSongId
        const nextOpts = this.pendingRoomOpts
        this.pendingRoomSongId = null
        this.pendingRoomOpts = undefined
        this.inGameSongId = nextSong
        this.ticksSinceResumeScan = 0
        if (nextSong === 0 || !musicEnabled) {
          this.savedBgmState = null
          this.fadeOutBgm(false)
        } else if (this.isOverrideActive()) {
          // Defer starting the new area's BGM until overrideEndTick elapses (`0x6FAF5829`).
          this.savedBgmState = {
            soundId: nextSong,
            resumeBlock: this.savedBgmState?.resumeBlock ?? false,
          }
        } else {
          this.savedBgmState = null
          this.stingerOnEnded = null
          const effectiveOpts =
            this.activeTrackId === MUSIC_TITLE_SOUND_ID_113C && nextOpts?.immediate === undefined
              ? { ...nextOpts, immediate: true }
              : nextOpts
          this.playTrack(nextSong, effectiveOpts)
        }
      }
    } else if (!musicEnabled && this.inGameSongId !== 0 && this.isPlayingTrack(this.inGameSongId)) {
      this.fadeOutBgm(false)
    }

    // 2a. Bounded automatic reload for an active deck stuck on a media/network load failure (#2213).
    // Poll `element.error` instead of holding a permanent `'error'` listener so `0x6F9B66F0` deferred-seek
    // listener accounting stays at 0 outside an active seek. Skip retry if a different room song is
    // already pending debounce so we never re-fetch an outgoing track.
    const active = this.activeDeck
    if (
      active !== null &&
      !active.loadFailed &&
      !active.playInFlight &&
      active.trackId > 0 &&
      active.element.error != null
    ) {
      this.markLoadFailed(active)
    }
    if (
      active !== null &&
      active.loadFailed &&
      !active.playInFlight &&
      active.trackId > 0 &&
      active.nextLoadRetryTick !== null &&
      this.currentTick >= active.nextLoadRetryTick &&
      (active.fade === null || !active.fade.pauseOnComplete) &&
      (this.pendingRoomSongId === null || this.pendingRoomSongId === active.trackId)
    ) {
      const retryTrack = getMusicTrack113c(active.trackId)
      if (retryTrack !== undefined && this.isTrackBusAudible(retryTrack, musicEnabled)) {
        active.loadRetryCount += 1
        this.reloadDeck(active)
      }
    }

    // 3. Song-override scheduler (`0x6FAF5788..0x6FAF5844`):
    //    (a) delayed override song (`0x6FAF5795..0x6FAF57C9`)
    if (this.pendingQuestStinger !== null && this.currentTick >= this.pendingQuestStinger.fireAtTick) {
      const pending = this.pendingQuestStinger
      this.pendingQuestStinger = null
      this.questStingerEndTick = pending.endTick
      this.stingerOnEnded = pending.onEnded ?? null
      this.overrideSongId = pending.soundId
      this.playTrack(pending.soundId, {
        loop: false,
        ...(pending.onEnded !== undefined ? { onEnded: pending.onEnded } : {}),
      })
    }

    //    (b) delayed override speech on gpPlayer ONLY when !IsUnitDead(gpPlayer) (`0x6FAF57D3..0x6FAF5813`)
    if (this.pendingOverrideSpeech !== null && this.currentTick >= this.pendingOverrideSpeech.fireAtTick) {
      const sp = this.pendingOverrideSpeech
      this.pendingOverrideSpeech = null
      const dead = this.options.isPlayerDead?.() === true
      if (!dead) {
        const cb = sp.onFire ?? this.options.onOverrideSpeech
        cb?.(sp.speechId)
      }
    }

    //    (c) early return while `currentTick < overrideEndTick` (`0x6FAF5823..0x6FAF5829: jb 0x6FAF595E`),
    //        suppressing BGM auto-restart and resume scanning until override expires.
    const activeEndTick = this.questStingerEndTick ?? this.bgmMuteUntilTick
    if (activeEndTick !== null && this.currentTick < activeEndTick) {
      return
    }

    //    (d) override expiry (`0x6FAF582F..0x6FAF5844`): clear active flag and explicitly stop `overrideSongId` (`0x6FB38930`).
    if (activeEndTick !== null && this.currentTick >= activeEndTick) {
      const expiredSongId = this.overrideSongId
      this.questStingerEndTick = null
      this.bgmMuteUntilTick = null
      this.pendingQuestStinger = null
      this.pendingOverrideSpeech = null
      this.overrideSongId = 0
      if (expiredSongId > 0) {
        if (this.isQuestStingerId(expiredSongId)) {
          const cb = this.stingerOnEnded
          this.stingerOnEnded = null
          if (cb !== null) cb()
        }
        this.stopSoundById113c(expiredSongId)
      }
      if (this.inGameSongId !== 0 && musicEnabled) {
        this.savedBgmState = null
        this.playTrack(this.inGameSongId)
      } else if (this.savedBgmState !== null && musicEnabled) {
        this.resumeSavedBgm()
      }
    }

    // 4. Unmute / periodic BGM auto-restart loop (`0x6FAF5849..0x6FAF58A8`):
    //    whenever `curSong != 0 && musicEnabled && !IsSoundPlaying(curSong)`, restart `curSong` from resume offset.
    if (
      this.inGameSongId !== 0 &&
      musicEnabled &&
      !this.isPlayingTrack(this.inGameSongId) &&
      !this.isQuestStingerId(this.activeTrackId)
    ) {
      this.playTrack(this.inGameSongId)
    }

    // 5. Resume block marker scan (`0x6FAF58E2..0x6FAF5958`): strictly `curTick > lastScanTick + 0x7d` (`> 125`, i.e. 126 ticks).
    if (
      this.activeDeck !== null &&
      !this.activeDeck.element.paused &&
      !this.activeDeck.loadFailed &&
      this.isInGameBgmId(this.activeTrackId)
    ) {
      this.ticksSinceResumeScan += 1
      if (this.ticksSinceResumeScan > MUSIC_RESUME_SCAN_TICKS_113C) {
        this.ticksSinceResumeScan = 0
        this.updateResumeMarkerForDeck(this.activeDeck)
      }
    }
  }

  tick(ticks = 1): void {
    const count = Number.isFinite(ticks) && ticks > 0 ? Math.max(1, Math.round(ticks)) : 1
    for (let i = 0; i < count; i += 1) {
      this.stepOneTick()
    }
  }

  soundTick(gameTick?: number): void {
    if (gameTick !== undefined && Number.isInteger(gameTick) && gameTick >= 0) {
      if (this.lastSyncedGameTick === null) {
        this.lastSyncedGameTick = gameTick
        this.stepOneTick()
        return
      }
      if (gameTick === this.lastSyncedGameTick) {
        return
      }
      if (gameTick < this.lastSyncedGameTick) {
        this.lastSyncedGameTick = gameTick
        this.stepOneTick()
        return
      }
      const delta = Math.min(gameTick - this.lastSyncedGameTick, 250)
      this.lastSyncedGameTick = gameTick
      for (let i = 0; i < delta; i += 1) {
        this.stepOneTick()
      }
      return
    }
    this.stepOneTick()
  }

  update(gameTick?: number): void {
    this.soundTick(gameTick)
  }

  unlock(): void {
    this.ensureGraph()
    this.applySettings()
    const deck =
      this.pendingResumeDeck !== null && this.pendingResumeDeck === this.activeDeck
        ? this.pendingResumeDeck
        : this.activeDeck !== null &&
            this.activeDeck.trackId > 0 &&
            (this.activeDeck.element.paused || this.activeDeck.loadFailed)
          ? this.activeDeck
          : null
    if (deck !== null) {
      if (deck.loadFailed) {
        if (deck.playInFlight) return
        if (
          deck.lastReloadTick !== null &&
          this.currentTick >= deck.lastReloadTick &&
          this.currentTick - deck.lastReloadTick < MUSIC_UNLOCK_RELOAD_COOLDOWN_TICKS
        ) {
          return
        }
        this.pendingResumeDeck = null
        deck.loadRetryCount = 0
        this.reloadDeck(deck)
        return
      }
      this.pendingResumeDeck = null
      this.startDeck(deck)
    }
  }

  onUnlock(): void {
    this.unlock()
  }

  applySettings(): void {
    this.refreshVolumesFromOptions()
    if (this.deckA === null || this.deckB === null) return
    for (const slot of [this.deckA, this.deckB]) {
      const track = getMusicTrack113c(slot.trackId)
      if (track !== undefined && slot === this.activeDeck && slot.fade === null && !slot.element.paused) {
        slot.gainValue = this.computeTrackTargetGain(track)
      }
      this.syncDeckGain(slot)
    }
  }

  setMusicVolume(v: number): void {
    this.musicVolume = clamp01(v)
    this.applySettings()
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = clamp01(v)
    this.applySettings()
  }

  setMasterVolume(v: number): void {
    this.masterVolume = clamp01(v)
    this.applySettings()
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted)
    this.applySettings()
  }

  private clearPlaybackState(): void {
    this.inGameSongId = 0
    this.lastLevelId = -1
    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.ticksSinceResumeScan = 0
    this.lastSyncedGameTick = null
    this.savedBgmState = null
    this.stingerOnEnded = null
    this.pendingQuestStinger = null
    this.pendingOverrideSpeech = null
    this.overrideSongId = 0
    this.questStingerEndTick = null
    this.bgmMuteUntilTick = null
    this.pendingResumeDeck = null
    this.activeTrackId = 0
    this.activeDeck = null
  }

  /**
   * `D2Client.dll 0x6FB388B0` (`StopMusic`): clears pending/current in-game song selection and
   * fades out active BGM using each track's `Sounds.txt` `Fade Out` (or stops immediately when
   * `immediate === true`).
   */
  stopMusic(immediate = false): void {
    this.inGameSongId = 0
    this.pendingRoomSongId = null
    this.pendingRoomOpts = undefined
    this.fadeOutBgm(immediate)
  }

  stop(): void {
    this.clearPlaybackState()
    if (this.deckA === null || this.deckB === null) return
    for (const slot of [this.deckA, this.deckB]) {
      slot.fade = null
      slot.gainValue = 0
      slot.trackId = 0
      this.syncDeckGain(slot)
      this.haltDeck(slot)
    }
  }

  /**
   * `D2Client.dll 0x6FAF5520` (`MusicReset`, called by `SoundGameInit` `0x6FB0EFC4` and
   * `ExitGamePlayCutScene` `0x6FB39AA5`): stops playback, resets tick/room stamps, and zeroes the
   * 28-entry per-song resume-marker table (`[0x6fbc75b8]`).
   */
  reset(): void {
    this.stop()
    this.resumeBlockFrames.fill(0)
    this.currentTick = 0
    this.roomStampTick = 0
  }

  /**
   * Clears logical playback state for `D2sound!#10023` global exit fade-out, pausing non-WebAudio or
   * idle decks immediately while keeping actively playing WebAudio-routed decks running until
   * `haltUnownedDecks()` runs at the end of the 180 ms `masterGain` ramp.
   */
  stopForGlobalFade(): boolean {
    this.clearPlaybackState()
    if (this.deckA === null || this.deckB === null) return false
    let deferred = false
    for (const slot of [this.deckA, this.deckB]) {
      slot.fade = null
      slot.trackId = 0
      this.clearPendingSeek(slot)
      if (slot.sourceNode !== null && slot.gainNode !== null && !slot.element.paused && slot.gainValue > 0) {
        deferred = true
      } else {
        slot.gainValue = 0
        this.syncDeckGain(slot)
        this.haltDeck(slot)
      }
    }
    return deferred
  }

  /** Halts any deck detached by `stopForGlobalFade()` (`trackId === 0` and not `activeDeck`). */
  haltUnownedDecks(): void {
    if (this.deckA === null || this.deckB === null) return
    for (const slot of [this.deckA, this.deckB]) {
      if (slot.trackId === 0 && slot !== this.activeDeck) {
        slot.fade = null
        slot.gainValue = 0
        this.syncDeckGain(slot)
        this.haltDeck(slot)
      }
    }
  }

  stopAll(): void {
    this.stop()
  }
}

export const MusicStreamer113c = MusicStreamer
