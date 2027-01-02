// =============================================================================
// MusicStreamer held-deck boundary suite (MusicTick auto-restart, D2Client.dll 0x6FAF5849..0x6FAF58A8)
//
// A deck is "held" from the moment the song is started until the browser lets the element run:
// the autoplay gate refused `play()` (NotAllowedError) or the start is still settling. While held,
// `IsSoundPlaying(curSong)` must read true so MusicTick does not re-source the element every tick,
// yet track changes, mute/unmute, song overrides, `stop()` and `unlock()` must keep working and a
// superseded `play()` promise must never touch the deck that replaced it.
// =============================================================================

import { beforeEach, describe, expect, it } from 'vitest'
import {
  MUSIC_LOAD_RETRY_DELAYS_TICKS,
  MUSIC_UNLOCK_RELOAD_COOLDOWN_TICKS,
  MusicStreamer,
} from '../../src/client/audio/music-streamer.ts'
import { getMusicTrack113c } from '../../src/common/audio/music-tracks-113c.ts'
import { getSoundEnvironForLevel113c } from '../../src/common/audio/sound-environ-113c.ts'
import { FakeAudioContext, FakeHTMLAudioElement } from './e2e/webaudio-fake.ts'

type GateMode =
  /** `play()` flips `paused` to false and resolves. */
  | 'allowed'
  /** Autoplay gate: `paused` stays true and the promise rejects with NotAllowedError. */
  | 'blocked'
  /** `paused` stays true and the promise is settled by the test (`settle`). */
  | 'deferred'
  /** `paused` flips to false at once (as a real element does) and the promise is settled by the test. */
  | 'started-deferred'
  /** Network/decode failure: `paused` flips to false, `error.code = 4`, and `play()` rejects with NotSupportedError. */
  | 'load-failed'

interface Settle {
  resolve(): void
  reject(name: string): void
}

class HeldDeckElement extends FakeHTMLAudioElement {
  static mode: GateMode = 'allowed'
  readonly settle: Settle[] = []
  error: { code: number } | null = null

  override load(): void {
    super.load()
    this.error = null
    this.paused = true
  }

  override play(): Promise<void> {
    this.playCalls += 1
    const mode = HeldDeckElement.mode
    if (mode === 'allowed') {
      this.error = null
      this.paused = false
      return Promise.resolve()
    }
    if (mode === 'blocked') {
      const err = new Error('play() failed because the user did not interact with the document first')
      err.name = 'NotAllowedError'
      return Promise.reject(err)
    }
    if (mode === 'load-failed') {
      this.paused = false
      this.error = { code: 4 }
      const err = new Error('The element has no supported sources.')
      err.name = 'NotSupportedError'
      return Promise.reject(err)
    }
    if (mode === 'started-deferred') this.paused = false
    return new Promise<void>((resolve, reject) => {
      this.settle.push({
        resolve: () => {
          this.paused = false
          resolve()
        },
        reject: (name: string) => {
          const err = new Error(name)
          err.name = name
          reject(err)
        },
      })
    })
  }
}

const TOWN_LEVEL = 1
const TOWN_SONG = getSoundEnvironForLevel113c(TOWN_LEVEL).song
/** First level whose SoundEnviron song differs from the town song. */
const WILD_LEVEL = ((): number => {
  for (let l = 2; l <= 136; l += 1) if (getSoundEnvironForLevel113c(l).song !== TOWN_SONG) return l
  throw new Error('no level with a different song')
})()
const WILD_SONG = getSoundEnvironForLevel113c(WILD_LEVEL).song
const QUEST_STINGER_ID = 4685

describe('MusicStreamer held deck boundaries (MusicTick auto-restart, 0x6FAF5849)', () => {
  let elements: HeldDeckElement[]
  let streamer: MusicStreamer

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
  }
  const ticks = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      streamer.tick(1)
      await flush()
    }
  }
  const starts = (): number => elements.reduce((n, el) => n + el.playCalls, 0)
  const loads = (): number => elements.reduce((n, el) => n + el.srcHistory.length, 0)
  const running = (): HeldDeckElement[] => elements.filter((el) => !el.paused)
  const totalReloadCalls = (): number => elements.reduce((n, el) => n + el.loadCalls, 0)
  const urlOf = (songId: number): string => getMusicTrack113c(songId)!.url

  beforeEach(() => {
    HeldDeckElement.mode = 'allowed'
    elements = []
    streamer = new MusicStreamer({
      ctx: new FakeAudioContext() as unknown as AudioContext,
      createAudioElement: (src?: string) => {
        const el = new HeldDeckElement(src ?? '')
        elements.push(el)
        return el
      },
    })
  })

  it('uses two distinct songs for the area-change cases', () => {
    expect(TOWN_SONG).not.toBe(WILD_SONG)
    expect(urlOf(TOWN_SONG)).not.toBe(urlOf(WILD_SONG))
  })

  it('area change while blocked: the new area song is sourced once and unlock() starts that song, in place', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(100)
    expect([starts(), loads()]).toEqual([1, 1])

    streamer.onEnterArea(WILD_LEVEL)
    await ticks(200) // past the 75-tick room debounce
    expect(streamer.getActiveSongId()).toBe(WILD_SONG)
    expect([starts(), loads()]).toEqual([2, 2])
    expect(running().length).toBe(0)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(200)
    expect([starts(), loads()]).toEqual([3, 2])
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(WILD_SONG))
    expect(streamer.getActiveSongId()).toBe(WILD_SONG)
  })

  it('repeated area changes while blocked cost one start per change, never one per tick', async () => {
    HeldDeckElement.mode = 'blocked'
    for (let i = 0; i < 10; i += 1) {
      streamer.onEnterArea(i % 2 === 0 ? TOWN_LEVEL : WILD_LEVEL)
      await ticks(80)
    }
    expect([starts(), loads()]).toEqual([10, 10])
    expect(streamer.getActiveSongId()).toBe(WILD_SONG)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(300)
    expect([starts(), loads()]).toEqual([11, 10])
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(WILD_SONG))
  })

  it('unlock() before any track, twice in a row, and while still gated never reloads a source', async () => {
    streamer.unlock()
    streamer.unlock()
    await ticks(10)
    expect([starts(), loads()]).toEqual([0, 0])

    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(50)
    streamer.unlock()
    await flush()
    streamer.unlock()
    await flush()
    await ticks(200)
    expect(loads()).toBe(1)
    expect(starts()).toBe(3) // the initial start plus one retry per unlock(); none from MusicTick
    expect(running().length).toBe(0)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    streamer.unlock()
    await flush()
    await ticks(200)
    expect(loads()).toBe(1)
    expect(starts()).toBe(4)
    expect(running().length).toBe(1)
  })

  it('a superseded play() promise can neither release nor poison the deck that replaced it', async () => {
    HeldDeckElement.mode = 'deferred'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(5)
    streamer.onEnterArea(WILD_LEVEL, { immediate: true })
    await ticks(5)
    streamer.onEnterArea(TOWN_LEVEL, { immediate: true })
    await ticks(5)
    const [deckA, deckB] = elements as [HeldDeckElement, HeldDeckElement]
    expect(deckA.settle.length).toBe(2)
    expect(deckB.settle.length).toBe(1)
    expect([starts(), loads()]).toEqual([3, 3])

    // The first start of deck A and the start of deck B were superseded: the browser aborts them.
    deckA.settle[0]!.reject('AbortError')
    deckB.settle[0]!.reject('AbortError')
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([3, 3])
    expect(streamer.getActiveSongId()).toBe(TOWN_SONG)

    // The live start settles: the deck is simply playing, still no extra start.
    deckA.settle[1]!.resolve()
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([3, 3])
    expect(running()).toEqual([deckA])

    // Once it has really started, a song that stops on its own is restarted exactly once.
    deckA.paused = true
    await ticks(100)
    expect([starts(), loads()]).toEqual([4, 4])
    expect(streamer.getActiveSongId()).toBe(TOWN_SONG)
  })

  it('mute/unmute cycles while blocked restart the song once per unmute', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(100)
    for (let cycle = 1; cycle <= 2; cycle += 1) {
      streamer.setMuted(true)
      await ticks(100)
      expect(streamer.getActiveSongId()).toBe(0)
      expect(starts()).toBe(cycle)
      streamer.setMuted(false)
      await ticks(100)
      expect([starts(), loads()]).toEqual([cycle + 1, cycle + 1])
      expect(streamer.getActiveSongId()).toBe(TOWN_SONG)
    }
    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([4, 3])
    expect(running().length).toBe(1)
  })

  it('timed BGM mute and timed quest stinger over a held song: one restart at expiry, unlock() resumes in place', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(20)
    streamer.muteBgmForTicks(100)
    await ticks(400)
    expect([starts(), loads()]).toEqual([2, 2])
    expect(streamer.getActiveSongId()).toBe(TOWN_SONG)

    streamer.playQuestStinger(QUEST_STINGER_ID, { durationTicks: 100 })
    await ticks(400)
    // one start for the (held) stinger, one for the song restarted when the override expired
    expect([starts(), loads()]).toEqual([4, 4])
    expect(streamer.getActiveSongId()).toBe(TOWN_SONG)
    expect(streamer.isOverrideActive()).toBe(false)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(50)
    expect([starts(), loads()]).toEqual([5, 4])
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(TOWN_SONG))
  })

  it('a playing song that stops while the gate is closed is restarted once, held, then resumed by unlock()', async () => {
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(50)
    expect([starts(), loads()]).toEqual([1, 1])

    HeldDeckElement.mode = 'blocked'
    running()[0]!.paused = true
    await ticks(300)
    expect([starts(), loads()]).toEqual([2, 2])
    expect(running().length).toBe(0)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([3, 2])
    expect(running().length).toBe(1)
  })

  it('crossfade into a blocked start: the outgoing deck fades out, the incoming one is held once', async () => {
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(50)
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(WILD_LEVEL)
    await ticks(400)
    expect([starts(), loads()]).toEqual([2, 2])
    expect(running().length).toBe(0)
    expect(streamer.getActiveSongId()).toBe(WILD_SONG)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([3, 2])
    expect(running().map((el) => el.src)).toEqual([urlOf(WILD_SONG)])
  })

  it('game-tick jumps, rewinds and bare soundTick() calls do not re-source a held song', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    for (let t = 0; t < 5000; t += 37) {
      streamer.soundTick(t)
      await flush()
    }
    streamer.soundTick(3)
    await flush()
    streamer.soundTick()
    await flush()
    expect([starts(), loads()]).toEqual([1, 1])
  })

  it('stop() drops a held song: MusicTick and unlock() start nothing afterwards', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.playTitleMusic()
    await ticks(100)
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(100)
    expect([starts(), loads()]).toEqual([2, 2])

    streamer.stop()
    await ticks(100)
    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    await ticks(100)
    expect([starts(), loads()]).toEqual([2, 2])
    expect(streamer.getActiveSongId()).toBe(0)
    expect(running().length).toBe(0)

    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(100)
    expect([starts(), loads()]).toEqual([3, 3])
    expect(running().length).toBe(1)
  })

  it('a start that was aborted before it began (element stopped, play() rejected AbortError) is restarted by MusicTick exactly once', async () => {
    // The element reports `paused === false` as soon as play() is called; before playback begins it
    // is paused from outside the streamer, so the browser rejects the play() promise with AbortError.
    // curSong != 0 && musicEnabled && !IsSoundPlaying(curSong) -> MusicTick restarts it exactly once.
    HeldDeckElement.mode = 'started-deferred'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(50)
    const deck = elements.find((el) => el.settle.length > 0)!
    deck.paused = true
    deck.settle[0]!.reject('AbortError')
    await flush()

    HeldDeckElement.mode = 'allowed'
    await ticks(200)
    expect(running().length).toBe(1)
    expect([starts(), loads()]).toEqual([2, 2])
  })

  // ---------------------------------------------------------------------------
  // #2213 Defect 1 (M2): re-requesting the song of a held deck is a no-op
  // ---------------------------------------------------------------------------

  it('re-requesting the song of a held deck is a no-op, as it is for a playing deck (#2213)', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.onEnterArea(TOWN_LEVEL)
    await ticks(10)
    for (let i = 0; i < 20; i += 1) {
      streamer.playLevelMusic(TOWN_LEVEL)
      await ticks(1)
    }
    expect([starts(), loads()]).toEqual([1, 1])
  })

  it('re-requesting title or options music while held pending autoplay does not re-source the deck (#2213)', async () => {
    HeldDeckElement.mode = 'blocked'
    streamer.playTitleMusic()
    await flush()
    streamer.playTitleMusic()
    streamer.playFrontendMusic()
    await ticks(20)
    expect([starts(), loads()]).toEqual([1, 1])

    streamer.playOptionsMusic()
    await flush()
    streamer.playOptionsMusic()
    await ticks(20)
    expect([starts(), loads()]).toEqual([2, 2])
  })

  it('re-requesting the same song while play() is still deferred (in-flight) does not re-source (#2213)', async () => {
    HeldDeckElement.mode = 'deferred'
    streamer.playLevelMusic(TOWN_LEVEL)
    for (let i = 0; i < 5; i += 1) {
      streamer.playLevelMusic(TOWN_LEVEL)
      streamer.playTrack(TOWN_SONG)
    }
    expect([starts(), loads()]).toEqual([1, 1])
  })

  // ---------------------------------------------------------------------------
  // #2213 Defect 2 (M3): bounded backoff reload and gesture recovery after load failure
  // ---------------------------------------------------------------------------

  it('retries a failed load (NotSupportedError, paused=false, error.code=4) on bounded backoff and stops once exhausted (#2213)', async () => {
    HeldDeckElement.mode = 'load-failed'
    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([1, 1, 0])

    for (let i = 0; i < MUSIC_LOAD_RETRY_DELAYS_TICKS.length; i += 1) {
      const delay = MUSIC_LOAD_RETRY_DELAYS_TICKS[i]!
      await ticks(delay - 1)
      expect([starts(), loads(), totalReloadCalls()]).toEqual([1 + i, 1 + i, i])
      await ticks(1)
      expect([starts(), loads(), totalReloadCalls()]).toEqual([2 + i, 2 + i, 1 + i])
    }

    // After exhausting MUSIC_LOAD_RETRY_DELAYS_TICKS, no further automatic retries happen.
    await ticks(2000)
    const maxAttempts = 1 + MUSIC_LOAD_RETRY_DELAYS_TICKS.length
    expect([starts(), loads(), totalReloadCalls()]).toEqual([maxAttempts, maxAttempts, MUSIC_LOAD_RETRY_DELAYS_TICKS.length])
  })

  it('automatically recovers via reload once the transient network failure clears (#2213)', async () => {
    HeldDeckElement.mode = 'load-failed'
    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([1, 1, 0])

    // Unblock before the first backoff tick fires.
    HeldDeckElement.mode = 'allowed'
    await ticks(MUSIC_LOAD_RETRY_DELAYS_TICKS[0]!)
    expect([starts(), loads(), totalReloadCalls()]).toEqual([2, 2, 1])
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(WILD_SONG))
    expect(running()[0]!.error).toBeNull()

    // Further ticks do not reload again.
    await ticks(500)
    expect([starts(), loads(), totalReloadCalls()]).toEqual([2, 2, 1])
  })

  it('unlock() reloads a failed deck once per cooldown window even when called in a 5-call gesture burst (#2213)', async () => {
    HeldDeckElement.mode = 'load-failed'
    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([1, 1, 0])

    // 5 rapid unlock() calls on the same tick while still blocked -> only 1 reload, not 5.
    for (let i = 0; i < 5; i += 1) {
      streamer.unlock()
      await flush()
    }
    expect([starts(), loads(), totalReloadCalls()]).toEqual([2, 2, 1])

    // Still inside cooldown: another unlock() does nothing.
    await ticks(MUSIC_UNLOCK_RELOAD_COOLDOWN_TICKS - 1)
    streamer.unlock()
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([2, 2, 1])

    // Past cooldown and unblocked: unlock() reloads cleanly and plays.
    HeldDeckElement.mode = 'allowed'
    await ticks(1)
    streamer.unlock()
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([3, 3, 2])
    expect(running().length).toBe(1)
    expect(running()[0]!.error).toBeNull()
  })

  it('unlock() can still recover a failed deck after automatic retry budget is exhausted (#2213)', async () => {
    HeldDeckElement.mode = 'load-failed'
    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    const totalBackoff = MUSIC_LOAD_RETRY_DELAYS_TICKS.reduce((a, b) => a + b, 0)
    await ticks(totalBackoff + 100)
    const maxAttempts = 1 + MUSIC_LOAD_RETRY_DELAYS_TICKS.length
    expect(starts()).toBe(maxAttempts)

    HeldDeckElement.mode = 'allowed'
    streamer.unlock()
    await flush()
    expect([starts(), loads(), totalReloadCalls()]).toEqual([maxAttempts + 1, maxAttempts + 1, MUSIC_LOAD_RETRY_DELAYS_TICKS.length + 1])
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(WILD_SONG))
  })

  it('cancels pending load retries on stop() or switching to another track (#2213)', async () => {
    HeldDeckElement.mode = 'load-failed'
    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    await ticks(10)
    streamer.stop()
    await ticks(500)
    expect([starts(), loads(), totalReloadCalls()]).toEqual([1, 1, 0])

    streamer.playLevelMusic(WILD_LEVEL)
    await flush()
    await ticks(10)
    HeldDeckElement.mode = 'allowed'
    streamer.playLevelMusic(TOWN_LEVEL)
    await ticks(100) // past 75-tick debounce
    await ticks(500)
    expect(running().length).toBe(1)
    expect(running()[0]!.src).toBe(urlOf(TOWN_SONG))
    expect(totalReloadCalls()).toBe(0)
  })
})
