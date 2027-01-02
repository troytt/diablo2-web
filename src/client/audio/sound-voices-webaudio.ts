/**
 * Diablo II v1.13c Web Audio Voice Backend (`src/client/audio/sound-voices-webaudio.ts`, #944 F9).
 *
 * Implements `SoundVoiceBackend` on top of Web Audio API nodes:
 * - Each active voice creates one `AudioBufferSourceNode` routed through per-voice L/R `GainNode`s
 *   and a 2-channel `ChannelMergerNode` into the SFX bus `GainNode`.
 * - `offsetFrames` is converted to seconds using the **source** WAV sample rate (`22,050 Hz`),
 *   not `AudioBuffer.sampleRate` (`48,000 Hz`), so stolen/resumed voices restart at the exact
 *   1.13c frame offset (`D2Client.dll` `0x6fb0d2d0`).
 * - In 3D/EAX sound mode (`D2sound.#10059 == 2`), `0x6fb0cf90` (`D2sound.#10058`) configures a
 *   `ConvolverNode` wet reverb bus keyed by `SoundEnviron.txt` preset parameters (`#1758`), and
 *   `StartSound` (`0x6fb0d8fb..0x6fb0d921` -> `D2sound.#10026`) routes non-stereo voices whose
 *   `Sounds.txt` row has `Reverb = 1` (`reverb: true`) through the wet reverb send (`1.0f` vs `0.0f`).
 */

import { SOUNDS_113C } from '../../common/audio/sounds-113c.ts'
import {
  scaleSoundEnvironEaxPreset113c,
  type SoundEnvironEaxPreset113c,
} from './sound-environ-113c.ts'
import type { SoundVoiceBackend } from './sound-records-113c.ts'

export interface WebAudioOutputBus113c {
  readonly ctx: AudioContext
  readonly node: GainNode
}

export interface ResolvedVoiceBuffer113c {
  readonly buffer: AudioBuffer
  readonly sourceSampleRate: number
}

const SOUND_CHANNEL_POOL_SIZE = 16

interface PooledChannelStrip {
  readonly slot: number
  readonly leftGain: GainNode
  readonly rightGain: GainNode
  readonly merger: ChannelMergerNode
  readonly splitter: ChannelSplitterNode | null
  readonly reverbSendGain: GainNode | null
  reverbConvolver: ConvolverNode | null
  inUse: boolean
  deferredCount: number
  appliedLeft: number
  appliedRight: number
  appliedReverb: number
}

interface ActiveVoiceNodes {
  readonly voice: number
  readonly soundId: number
  readonly source: AudioBufferSourceNode
  readonly splitter: ChannelSplitterNode | null
  readonly leftGain: GainNode
  readonly rightGain: GainNode
  readonly merger: ChannelMergerNode
  readonly reverbSendGain: GainNode | null
  readonly strip: PooledChannelStrip | null
  readonly hasReverbPath: boolean
  appliedLeft: number
  appliedRight: number
  appliedReverb: number
}

interface ContextReverbBus {
  readonly ctx: AudioContext
  readonly busNode: GainNode
  readonly convolver: ConvolverNode
  readonly wetGain: GainNode
  readonly impulseCache: Map<string, AudioBuffer>
  activePresetKey: string
  wetConnected: boolean
}

function eaxPresetCacheKey113c(preset: SoundEnvironEaxPreset113c, envIdx: number): string {
  return `${envIdx}:${preset.eaxEnviron}:${preset.eaxDecayTime}:${preset.eaxDecayHF}:${preset.eaxReflectDelay}:${preset.eaxRevDelay}:${preset.eaxEnvDiff}`
}

/** Converts EAX millibels (`-10000..2000`) to linear amplitude (`0` at `-10000`). */
export function eaxMillibelsToGain113c(mb: number): number {
  if (!Number.isFinite(mb) || mb <= -10000) return 0
  return 10 ** (Math.min(2000, mb) / 2000)
}

/**
 * Computes the wet reverb return gain for a `SoundEnvironEaxPreset113c` (`0x6fb0cf90`).
 * Allows positive `eaxReverb` millibel boosts (22 `SoundEnviron.txt` rows have `+83..+441 mB`).
 */
export function computeEaxWetReverbGain113c(preset: SoundEnvironEaxPreset113c | null): number {
  if (preset === null || preset.eaxEnviron <= 0 || preset.eaxRoomVol <= -10000) {
    return 0
  }
  const combinedMb = preset.eaxRoomVol + preset.eaxReverb
  return eaxMillibelsToGain113c(combinedMb)
}

/**
 * Generates a deterministic stereo impulse response `AudioBuffer` for `ConvolverNode`
 * parameterized by the `SoundEnviron.txt` EAX preset (`eaxEnviron`, `eaxDecayTime`,
 * `eaxDecayHF`, `eaxReflectDelay`, `eaxRevDelay`, `eaxEnvDiff`).
 */
export function createEaxImpulseResponse113c(
  ctx: AudioContext,
  preset: SoundEnvironEaxPreset113c,
): AudioBuffer {
  const sampleRate = ctx.sampleRate > 0 ? ctx.sampleRate : 48_000
  const decaySec = Math.max(0.05, Math.min(8.0, preset.eaxDecayTime > 0 ? preset.eaxDecayTime : 1.0))
  const preDelaySec = Math.max(0, Math.min(0.3, (preset.eaxReflectDelay || 0) + (preset.eaxRevDelay || 0)))
  const totalSec = Math.min(8.5, preDelaySec + decaySec)
  const length = Math.max(64, Math.round(totalSec * sampleRate))
  const buffer = ctx.createBuffer(2, length, sampleRate)
  const preDelayFrames = Math.min(length - 1, Math.round(preDelaySec * sampleRate))
  const decayFrames = Math.max(1, length - preDelayFrames)
  const hfRatio = Math.max(0.1, Math.min(2.0, preset.eaxDecayHF > 0 ? preset.eaxDecayHF : 0.5))
  const diffusion = Math.max(0.1, Math.min(1.0, preset.eaxEnvDiff > 0 ? preset.eaxEnvDiff : 1.0))

  // Deterministic PRNG seeded from preset parameters so distinct environments with shared eaxEnviron get distinct IRs.
  let seed =
    ((preset.eaxEnviron * 0x45d9f3b) ^
      (Math.round(decaySec * 1000) * 0x119de1f3) ^
      (Math.round(preDelaySec * 10000) * 0x27d4eb2d) ^
      0x6fb0cf90) >>>
    0
  const nextSample = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed / 0x80000000) - 1.0
  }

  // -60 dB decay over decaySec (`10^(-3 * t)`) via multiplicative recurrence (avoids per-sample Math.pow).
  const decayStep = Math.pow(10, -3 / decayFrames)
  const lpAlpha = Math.max(0.05, Math.min(0.95, hfRatio * 0.5))
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch)
    let lpState = 0
    let env = diffusion
    for (let i = preDelayFrames; i < length; i += 1) {
      const raw = nextSample() * env
      env *= decayStep
      lpState = lpState + lpAlpha * (raw - lpState)
      data[i] = lpState
    }
  }
  return buffer
}

export class WebAudioSoundVoices implements SoundVoiceBackend {
  private readonly getOutput: () => WebAudioOutputBus113c | null
  private readonly getBuffer: (id: number) => ResolvedVoiceBuffer113c | undefined
  private readonly loadBuffer:
    | ((id: number) => Promise<ResolvedVoiceBuffer113c | undefined>)
    | undefined
  private readonly voices = new Map<number, ActiveVoiceNodes>()
  /** Raw un-occluded L/R gains for active pooled slots `0..15` (Float64 preserves exact JS numeric parity). */
  private readonly lastGainValues = new Float64Array(SOUND_CHANNEL_POOL_SIZE * 2)
  private readonly lastGainPresent = new Uint8Array(SOUND_CHANNEL_POOL_SIZE)
  private pooledLastGainCount = 0
  private readonly overflowLastGains = new Map<number, { left: number; right: number }>()
  private readonly pendingTokens = new Map<number, number>()
  private readonly voiceReverbMix = new Map<number, number>()
  private readonly voiceOcclusion = new Map<number, number>()
  private channelPool: PooledChannelStrip[] = []
  private poolCtx: AudioContext | null = null
  private poolBusNode: GainNode | null = null
  private reverbBusDirty = true
  private focusMuted = false
  private threeDSoundEnabled = false
  private currentEaxPreset: SoundEnvironEaxPreset113c | null = null
  private currentEaxEnvIdx = 0
  private reverbBus: ContextReverbBus | null = null
  private deferredStopTime: number | null = null
  private readonly deferredStoppedVoices = new Set<ActiveVoiceNodes>()

  constructor(
    output: () => WebAudioOutputBus113c | null,
    buffers: (id: number) => ResolvedVoiceBuffer113c | undefined,
    loadBuffer?: (id: number) => Promise<ResolvedVoiceBuffer113c | undefined>,
  ) {
    this.getOutput = output
    this.getBuffer = buffers
    this.loadBuffer = loadBuffer
  }

  setFocusMuted(muted: boolean): void {
    this.focusMuted = muted
  }

  isFocusMuted(): boolean {
    return this.focusMuted
  }

  /** Enables or disables 3D/EAX reverb routing (`D2sound.#10059 == 2`). */
  set3DSoundEnabled(enabled: boolean): void {
    this.threeDSoundEnabled = Boolean(enabled)
    this.reverbBusDirty = true
    if (!this.threeDSoundEnabled && this.reverbBus !== null) {
      this.reverbBus.wetGain.gain.value = 0
    } else if (this.threeDSoundEnabled && this.currentEaxPreset !== null) {
      this.syncReverbBusPreset()
    }
    for (const voice of this.voices.keys()) {
      this.syncVoiceDryGains(voice)
      this.syncVoiceReverbSend(voice)
    }
  }

  is3DSoundEnabled(): boolean {
    return this.threeDSoundEnabled
  }

  /**
   * D2Client.dll 0x6fb0cf90 -> D2sound.#10058 (`0x6fabd306`):
   * Sets the active `SoundEnviron.txt` EAX preset for the wet `ConvolverNode` reverb bus.
   * Respects `threeDSoundEnabled` (`D2sound.#10059 == 2`) without flipping it unconditionally.
   */
  setEaxPreset(preset: SoundEnvironEaxPreset113c | null, envIdx = 0): void {
    this.currentEaxPreset = preset
    this.currentEaxEnvIdx = envIdx
    this.reverbBusDirty = true
    this.syncReverbBusPreset()
  }

  /** Convenience helper: scales `SOUND_ENVIRON_113C[envIdx]` via `0x6fb0cf90` and applies it. */
  setEaxEnvironmentByIndex(envIdx: number): void {
    if (!Number.isInteger(envIdx) || envIdx <= 0) {
      this.setEaxPreset(scaleSoundEnvironEaxPreset113c(0), 0)
      return
    }
    this.setEaxPreset(scaleSoundEnvironEaxPreset113c(envIdx), envIdx)
  }

  getEaxPreset(): SoundEnvironEaxPreset113c | null {
    return this.currentEaxPreset
  }

  getEaxEnvironmentIndex(): number {
    return this.currentEaxEnvIdx
  }

  /**
   * D2Client.dll 0x6fb0d8fb..0x6fb0d921 -> D2sound.#10026 (`0x6fabd33c`):
   * Sets the per-voice wet reverb send mix (`1.0` when `Reverb = 1`, `0.0` when `Reverb = 0`).
   */
  setReverbMix(voice: number, mix: number): void {
    const normalized = Number.isFinite(mix) && mix > 0 ? Math.min(1, mix) : 0
    this.voiceReverbMix.set(voice, normalized)
    this.syncVoiceReverbSend(voice)
  }

  /**
   * D2Client.dll 0x6fb0d1d0 -> D2sound.#10051 (`0x6F9B6CE0`) `SetOcclusion(sample, occlusion)`:
   * Stores per-voice occlusion (`0.0..1.0`) and applies EAX2 `DSPROPERTY_EAXBUFFER_OCCLUSION`
   * (`#10060(0.0, 1.0, 1.0 - occ)`) attenuation to the voice's dry gains (`leftGain`/`rightGain`),
   * which feeds both the direct bus and the downstream `merger -> reverbSendGain` wet send
   * equally (without double-attenuating `(1 - occ)^2`) when EAX2 (`soundMode == 2`) is active.
   */
  setOcclusion(voice: number, occlusion: number): void {
    const clamped = Number.isFinite(occlusion) ? Math.max(0, Math.min(1, occlusion)) : 0
    this.voiceOcclusion.set(voice, clamped)
    this.syncVoiceDryGains(voice)
    this.syncVoiceReverbSend(voice)
  }

  getVoiceOcclusion(voice: number): number {
    return this.voiceOcclusion.get(voice) ?? 0
  }

  /** Returns the current applied dry `GainNode` values for an active voice (diagnostic/testing). */
  getActiveVoiceDryGains(voice: number): { readonly left: number; readonly right: number } | null {
    const active = this.voices.get(voice)
    if (active === undefined) return null
    return {
      left: active.leftGain.gain.value,
      right: active.rightGain.gain.value,
    }
  }

  private computeEaxDryOcclusionScale(voice: number, soundId: number): number {
    if (!this.threeDSoundEnabled) return 1
    const row = SOUNDS_113C[soundId]
    if (row?.stereo) return 1
    const occ = this.voiceOcclusion.get(voice) ?? 0
    return Math.max(0, 1 - occ)
  }

  private applyDryGains(active: ActiveVoiceNodes, nextLeft: number, nextRight: number): void {
    if (active.strip !== null) {
      if (active.strip.appliedLeft !== nextLeft) {
        active.strip.leftGain.gain.value = nextLeft
        active.strip.appliedLeft = nextLeft
      }
      if (active.strip.appliedRight !== nextRight) {
        active.strip.rightGain.gain.value = nextRight
        active.strip.appliedRight = nextRight
      }
      return
    }
    if (active.appliedLeft !== nextLeft) {
      active.leftGain.gain.value = nextLeft
      active.appliedLeft = nextLeft
    }
    if (active.appliedRight !== nextRight) {
      active.rightGain.gain.value = nextRight
      active.appliedRight = nextRight
    }
  }

  private applyReverbGain(active: ActiveVoiceNodes, nextMix: number): void {
    if (active.reverbSendGain === null) return
    if (active.strip !== null) {
      if (active.strip.appliedReverb !== nextMix) {
        active.reverbSendGain.gain.value = nextMix
        active.strip.appliedReverb = nextMix
      }
      return
    }
    if (active.appliedReverb !== nextMix) {
      active.reverbSendGain.gain.value = nextMix
      active.appliedReverb = nextMix
    }
  }

  private clearLastGainForVoice(voice: number, strip: PooledChannelStrip | null): void {
    if (strip !== null) {
      const slot = strip.slot
      if (this.lastGainPresent[slot] !== 0) {
        this.lastGainPresent[slot] = 0
        this.pooledLastGainCount -= 1
      }
    }
    this.overflowLastGains.delete(voice)
  }

  private ensureChannelPool(out: WebAudioOutputBus113c): void {
    const { ctx, node: busNode } = out
    if (this.poolCtx === ctx && this.poolBusNode === busNode && this.channelPool.length > 0) {
      return
    }
    this.channelPool = []
    this.poolCtx = ctx
    this.poolBusNode = busNode
    this.lastGainPresent.fill(0)
    this.pooledLastGainCount = 0
    if (
      typeof (ctx as { createGain?: unknown }).createGain !== 'function' ||
      typeof (ctx as { createChannelMerger?: unknown }).createChannelMerger !== 'function'
    ) {
      return
    }
    const hasSplitter = typeof (ctx as { createChannelSplitter?: unknown }).createChannelSplitter === 'function'
    for (let slot = 0; slot < SOUND_CHANNEL_POOL_SIZE; slot += 1) {
      const leftGain = ctx.createGain()
      const rightGain = ctx.createGain()
      leftGain.gain.value = 0
      rightGain.gain.value = 0
      const merger = ctx.createChannelMerger(2)
      leftGain.connect(merger, 0, 0)
      rightGain.connect(merger, 0, 1)
      merger.connect(busNode)
      let splitter: ChannelSplitterNode | null = null
      if (hasSplitter) {
        splitter = ctx.createChannelSplitter(2)
        splitter.connect(leftGain, 0, 0)
        splitter.connect(rightGain, 1, 0)
      }
      const reverbSendGain = ctx.createGain()
      reverbSendGain.gain.value = 0
      merger.connect(reverbSendGain)
      this.channelPool.push({
        slot,
        leftGain,
        rightGain,
        merger,
        splitter,
        reverbSendGain,
        reverbConvolver: null,
        inUse: false,
        deferredCount: 0,
        appliedLeft: 0,
        appliedRight: 0,
        appliedReverb: 0,
      })
    }
  }

  private acquireChannelStrip(voice: number, out: WebAudioOutputBus113c): PooledChannelStrip | null {
    this.ensureChannelPool(out)
    if (this.channelPool.length === 0) return null
    const preferred = this.channelPool[voice & (SOUND_CHANNEL_POOL_SIZE - 1)]
    if (preferred !== undefined && !preferred.inUse && preferred.deferredCount === 0) {
      preferred.inUse = true
      return preferred
    }
    for (let i = 0; i < this.channelPool.length; i += 1) {
      const candidate = this.channelPool[i]!
      if (!candidate.inUse && candidate.deferredCount === 0) {
        candidate.inUse = true
        return candidate
      }
    }
    return null
  }

  private syncVoiceDryGains(voice: number): void {
    const active = this.voices.get(voice)
    if (active === undefined) return
    let rawLeft: number
    let rawRight: number
    if (active.strip !== null) {
      const slot = active.strip.slot
      if (this.lastGainPresent[slot] === 0) return
      rawLeft = this.lastGainValues[slot * 2]!
      rawRight = this.lastGainValues[slot * 2 + 1]!
    } else {
      const last = this.overflowLastGains.get(voice)
      if (last === undefined) return
      rawLeft = last.left
      rawRight = last.right
    }
    const occScale = this.computeEaxDryOcclusionScale(voice, active.soundId)
    this.applyDryGains(active, rawLeft * occScale, rawRight * occScale)
  }

  private syncVoiceReverbSend(voice: number): void {
    const active = this.voices.get(voice)
    if (active === undefined || !active.hasReverbPath || active.reverbSendGain === null) return
    // `merger` is downstream of `leftGain`/`rightGain`, so the wet send automatically inherits
    // the `(1 - occ)` EAX2 occlusion factor applied to `leftGain`/`rightGain`.
    const mix = this.threeDSoundEnabled ? (this.voiceReverbMix.get(voice) ?? 0) : 0
    this.applyReverbGain(active, mix)
  }

  getVoiceReverbMix(voice: number): number {
    return this.voiceReverbMix.get(voice) ?? 0
  }

  /** Returns `true` when `voice` is actively routed into the wet `ConvolverNode` reverb send. */
  isVoiceReverbActive(voice: number): boolean {
    const active = this.voices.get(voice)
    return (
      active !== undefined &&
      active.reverbSendGain !== null &&
      active.reverbSendGain.gain.value > 0
    )
  }

  /** Returns the active `ConvolverNode` when the EAX reverb bus has been instantiated. */
  getConvolverNode(): ConvolverNode | null {
    return this.reverbBus?.convolver ?? null
  }

  /**
   * Returns the EAX wet `ConvolverNode` when 3D/EAX mode (`soundMode == 2`) and a valid room preset
   * are active, allowing streamed `Reverb = 1` audio (e.g., `SpeechStreamer`) to tap the shared EAX bus.
   */
  getActiveReverbConvolver(outOverride?: WebAudioOutputBus113c): ConvolverNode | null {
    if (!this.threeDSoundEnabled) return null
    const preset = this.currentEaxPreset
    if (preset === null || preset.eaxEnviron <= 0 || preset.eaxRoomVol <= -10000) {
      return null
    }
    const out = outOverride ?? this.getOutput()
    if (out === null) return null
    return this.ensureReverbBus(out)?.convolver ?? null
  }

  /** Diagnostic map sizes for leak verification (`D2Sound:0x6F9B6980`). */
  getTrackedMapSizes(): {
    readonly voices: number
    readonly lastGains: number
    readonly pendingTokens: number
    readonly voiceReverbMix: number
    readonly voiceOcclusion: number
  } {
    return {
      voices: this.voices.size,
      lastGains: this.pooledLastGainCount + this.overflowLastGains.size,
      pendingTokens: this.pendingTokens.size,
      voiceReverbMix: this.voiceReverbMix.size,
      voiceOcclusion: this.voiceOcclusion.size,
    }
  }

  start(voice: number, soundId: number, loop: boolean, offsetFrames: number, loopStartFrames = 0): void {
    const preconfiguredMix = this.voiceReverbMix.get(voice)
    const preconfiguredOcc = this.voiceOcclusion.get(voice)
    this.stop(voice)
    // #1363: When focus-muted in background instance, skip creating WebAudio nodes for
    // transient one-shot SFX (!loop) to save CPU/WebAudio graph overhead while keeping
    // looping ambient/environment voices alive for seamless focus restoration.
    // Do NOT re-insert preconfigured metadata until committed to playing or queueing async load.
    if (this.focusMuted && !loop) return
    const out = this.getOutput()
    if (out === null) return
    const resolved = this.getBuffer(soundId)
    if (resolved !== undefined) {
      if (preconfiguredMix !== undefined) this.voiceReverbMix.set(voice, preconfiguredMix)
      if (preconfiguredOcc !== undefined) this.voiceOcclusion.set(voice, preconfiguredOcc)
      this.startWithResolved(voice, soundId, loop, offsetFrames, loopStartFrames, out, resolved)
      return
    }
    if (this.loadBuffer === undefined) return

    if (preconfiguredMix !== undefined) this.voiceReverbMix.set(voice, preconfiguredMix)
    if (preconfiguredOcc !== undefined) this.voiceOcclusion.set(voice, preconfiguredOcc)
    const token = (this.pendingTokens.get(voice) ?? 0) + 1
    this.pendingTokens.set(voice, token)
    void this.loadBuffer(soundId)
      .then((loaded) => {
        if (this.pendingTokens.get(voice) !== token) return
        this.pendingTokens.delete(voice)
        if (loaded === undefined) {
          this.overflowLastGains.delete(voice)
          this.voiceReverbMix.delete(voice)
          this.voiceOcclusion.delete(voice)
          return
        }
        const currentOut = this.getOutput()
        if (currentOut === null) {
          this.overflowLastGains.delete(voice)
          this.voiceReverbMix.delete(voice)
          this.voiceOcclusion.delete(voice)
          return
        }
        this.startWithResolved(voice, soundId, loop, offsetFrames, loopStartFrames, currentOut, loaded)
      })
      .catch(() => {
        if (this.pendingTokens.get(voice) === token) {
          this.pendingTokens.delete(voice)
          this.overflowLastGains.delete(voice)
          this.voiceReverbMix.delete(voice)
          this.voiceOcclusion.delete(voice)
        }
      })
  }

  private resolveEffectiveReverbMix(voice: number, soundId: number): number {
    if (!this.threeDSoundEnabled) return 0
    const preset = this.currentEaxPreset
    if (preset === null || preset.eaxEnviron <= 0 || preset.eaxRoomVol <= -10000) {
      return 0
    }
    const explicit = this.voiceReverbMix.get(voice)
    if (explicit !== undefined) {
      return explicit
    }
    const row = SOUNDS_113C[soundId]
    if (row === undefined || row.stereo || !row.reverb) {
      return 0
    }
    return 1
  }

  private ensureReverbBus(out: WebAudioOutputBus113c): ContextReverbBus | null {
    const { ctx, node: busNode } = out
    if (typeof (ctx as { createConvolver?: unknown }).createConvolver !== 'function') {
      return null
    }
    if (
      this.reverbBus !== null &&
      this.reverbBus.ctx === ctx &&
      this.reverbBus.busNode === busNode &&
      this.reverbBus.wetConnected &&
      !this.reverbBusDirty
    ) {
      return this.reverbBus
    }
    if (this.reverbBus === null || this.reverbBus.ctx !== ctx || this.reverbBus.busNode !== busNode) {
      const convolver = ctx.createConvolver()
      const wetGain = ctx.createGain()
      wetGain.gain.value = 0
      convolver.connect(wetGain)
      wetGain.connect(busNode)
      this.reverbBus = {
        ctx,
        busNode,
        convolver,
        wetGain,
        impulseCache: new Map<string, AudioBuffer>(),
        activePresetKey: '',
        wetConnected: true,
      }
    }
    this.syncReverbBusPreset(out)
    return this.reverbBus
  }

  private syncReverbBusPreset(outOverride?: WebAudioOutputBus113c): void {
    const preset = this.currentEaxPreset
    if (!this.threeDSoundEnabled || preset === null || preset.eaxEnviron <= 0 || preset.eaxRoomVol <= -10000) {
      if (this.reverbBus !== null) {
        this.reverbBus.wetGain.gain.value = 0
        this.reverbBus.activePresetKey = ''
        if (this.reverbBus.wetConnected) {
          try {
            this.reverbBus.wetGain.disconnect()
          } catch {
            // Ignore if already disconnected
          }
          this.reverbBus.wetConnected = false
        }
        if (preset === null) {
          try {
            this.reverbBus.convolver.buffer = null
          } catch {
            // Ignore engines disallowing null buffer reset
          }
          this.reverbBus.impulseCache.clear()
        }
      }
      return
    }
    const out = outOverride ?? this.getOutput()
    if (out === null) return
    if (typeof (out.ctx as { createConvolver?: unknown }).createConvolver !== 'function') {
      return
    }
    if (
      this.reverbBus === null ||
      this.reverbBus.ctx !== out.ctx ||
      this.reverbBus.busNode !== out.node
    ) {
      const convolver = out.ctx.createConvolver()
      const wetGain = out.ctx.createGain()
      convolver.connect(wetGain)
      wetGain.connect(out.node)
      this.reverbBus = {
        ctx: out.ctx,
        busNode: out.node,
        convolver,
        wetGain,
        impulseCache: new Map<string, AudioBuffer>(),
        activePresetKey: '',
        wetConnected: true,
      }
    } else if (!this.reverbBus.wetConnected) {
      this.reverbBus.wetGain.connect(out.node)
      this.reverbBus.wetConnected = true
    }
    const bus = this.reverbBus
    const presetKey = eaxPresetCacheKey113c(preset, this.currentEaxEnvIdx)
    if (bus.activePresetKey !== presetKey) {
      let ir = bus.impulseCache.get(presetKey)
      if (ir === undefined) {
        ir = createEaxImpulseResponse113c(bus.ctx, preset)
        bus.impulseCache.set(presetKey, ir)
      }
      bus.convolver.buffer = ir
      bus.activePresetKey = presetKey
    }
    bus.wetGain.gain.value = computeEaxWetReverbGain113c(preset)
    this.reverbBusDirty = false
  }

  private startWithResolved(
    voice: number,
    soundId: number,
    loop: boolean,
    offsetFrames: number,
    loopStartFrames: number,
    out: WebAudioOutputBus113c,
    resolved: ResolvedVoiceBuffer113c,
  ): void {
    const { ctx, node: busNode } = out
    const { buffer, sourceSampleRate } = resolved
    const rate = sourceSampleRate > 0 ? sourceSampleRate : 22_050
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = loop
    // D2Client 0x6FB0D7A0 -> D2sound.#10050 (`0x6F9B67F0` SetLoopStart): wrap looped SFX at Block 1
    // so intro attacks play only once (70 non-streamed looped SFX rows with nBlocks == 1, block1 > 0).
    if (loop && loopStartFrames > 0) {
      const rawLoopStartSec = loopStartFrames / rate
      source.loopStart =
        buffer.duration > 0
          ? Math.min(rawLoopStartSec, Math.max(0, buffer.duration - 1e-6))
          : rawLoopStartSec
      if (buffer.duration > 0) {
        source.loopEnd = buffer.duration
      }
    }

    const strip = this.acquireChannelStrip(voice, out)
    const prev = this.overflowLastGains.get(voice)
    if (strip !== null && prev !== undefined) {
      this.overflowLastGains.delete(voice)
      const slot = strip.slot
      this.lastGainValues[slot * 2] = prev.left
      this.lastGainValues[slot * 2 + 1] = prev.right
      if (this.lastGainPresent[slot] === 0) {
        this.lastGainPresent[slot] = 1
        this.pooledLastGainCount += 1
      }
    }
    const dryOccScale = this.computeEaxDryOcclusionScale(voice, soundId)
    // Start silent (0) until UpdateChannel -> setGains supplies authentic volume/pan (`0x6FB0D7A0`).
    const initLeft = prev !== undefined ? prev.left * dryOccScale : 0
    const initRight = prev !== undefined ? prev.right * dryOccScale : 0

    let leftGain: GainNode
    let rightGain: GainNode
    let merger: ChannelMergerNode
    let splitter: ChannelSplitterNode | null = null
    let reverbSendGain: GainNode | null = null
    let hasReverbPath = false
    const reverbMix = this.resolveEffectiveReverbMix(voice, soundId)
    this.voiceReverbMix.set(voice, reverbMix)

    if (strip !== null) {
      leftGain = strip.leftGain
      rightGain = strip.rightGain
      merger = strip.merger
      if (buffer.numberOfChannels >= 2 && strip.splitter !== null) {
        splitter = strip.splitter
        source.connect(splitter)
      } else {
        source.connect(leftGain)
        source.connect(rightGain)
      }
      if (strip.appliedLeft !== initLeft) {
        leftGain.gain.value = initLeft
        strip.appliedLeft = initLeft
      }
      if (strip.appliedRight !== initRight) {
        rightGain.gain.value = initRight
        strip.appliedRight = initRight
      }
      reverbSendGain = strip.reverbSendGain
      if (reverbMix > 0 && reverbSendGain !== null) {
        const bus = this.ensureReverbBus(out)
        if (bus !== null) {
          if (strip.reverbConvolver !== bus.convolver) {
            if (strip.reverbConvolver !== null) {
              try {
                reverbSendGain.disconnect()
              } catch {
                /* ignore */
              }
            }
            reverbSendGain.connect(bus.convolver)
            strip.reverbConvolver = bus.convolver
          }
          if (strip.appliedReverb !== reverbMix) {
            reverbSendGain.gain.value = reverbMix
            strip.appliedReverb = reverbMix
          }
          hasReverbPath = true
        }
      } else if (reverbSendGain !== null && strip.appliedReverb !== 0) {
        reverbSendGain.gain.value = 0
        strip.appliedReverb = 0
      }
    } else {
      leftGain = ctx.createGain()
      rightGain = ctx.createGain()
      leftGain.gain.value = initLeft
      rightGain.gain.value = initRight
      merger = ctx.createChannelMerger(2)
      if (buffer.numberOfChannels >= 2) {
        splitter = ctx.createChannelSplitter(2)
        source.connect(splitter)
        splitter.connect(leftGain, 0, 0)
        splitter.connect(rightGain, 1, 0)
      } else {
        source.connect(leftGain)
        source.connect(rightGain)
      }
      leftGain.connect(merger, 0, 0)
      rightGain.connect(merger, 0, 1)
      merger.connect(busNode)
      // #1758 (0x6fb0cf90 / 0x6fb0d8fb..0x6fb0d921 -> D2sound.#10026): Connect Reverb=1 voices to EAX ConvolverNode send.
      if (reverbMix > 0) {
        const bus = this.ensureReverbBus(out)
        if (bus !== null) {
          reverbSendGain = ctx.createGain()
          // `merger` is downstream of `leftGain`/`rightGain`, so EAX2 occlusion already scales the wet send.
          reverbSendGain.gain.value = reverbMix
          merger.connect(reverbSendGain)
          reverbSendGain.connect(bus.convolver)
          hasReverbPath = true
        }
      }
    }

    const rawOffsetSec = Math.max(0, offsetFrames) / rate
    const offsetSec =
      buffer.duration > 0 && !loop
        ? Math.min(rawOffsetSec, Math.max(0, buffer.duration - 1e-6))
        : rawOffsetSec

    const entry: ActiveVoiceNodes = {
      voice,
      soundId,
      source,
      splitter,
      leftGain,
      rightGain,
      merger,
      reverbSendGain,
      strip,
      hasReverbPath,
      appliedLeft: initLeft,
      appliedRight: initRight,
      appliedReverb: hasReverbPath ? reverbMix : 0,
    }
    this.voices.set(voice, entry)
    source.onended = () => {
      const current = this.voices.get(voice)
      if (current === entry) {
        this.voices.delete(voice)
        this.clearLastGainForVoice(voice, entry.strip)
        this.pendingTokens.delete(voice)
        this.voiceReverbMix.delete(voice)
        this.voiceOcclusion.delete(voice)
        this.disconnectNodes(entry, false)
      }
    }
    source.start(0, offsetSec)
  }

  setGains(voice: number, left: number, right: number): void {
    const active = this.voices.get(voice)
    if (active !== undefined) {
      if (active.strip !== null) {
        const slot = active.strip.slot
        this.lastGainValues[slot * 2] = left
        this.lastGainValues[slot * 2 + 1] = right
        if (this.lastGainPresent[slot] === 0) {
          this.lastGainPresent[slot] = 1
          this.pooledLastGainCount += 1
        }
      } else {
        const existing = this.overflowLastGains.get(voice)
        if (existing !== undefined) {
          existing.left = left
          existing.right = right
        } else {
          this.overflowLastGains.set(voice, { left, right })
        }
      }
      const occScale = this.computeEaxDryOcclusionScale(voice, active.soundId)
      this.applyDryGains(active, left * occScale, right * occScale)
    } else if (this.pendingTokens.has(voice)) {
      const existing = this.overflowLastGains.get(voice)
      if (existing !== undefined) {
        existing.left = left
        existing.right = right
      } else {
        this.overflowLastGains.set(voice, { left, right })
      }
    }
  }

  /**
   * Schedules subsequent `stop()` calls to halt `AudioBufferSourceNode`s at `whenSec` (used during
   * `D2sound!#10023` 180 ms global exit fade-out so voices fade through `masterGain` without clicks).
   */
  setDeferredStopTime(whenSec: number | null): void {
    this.deferredStopTime = whenSec !== null && Number.isFinite(whenSec) && whenSec >= 0 ? whenSec : null
  }

  /** Immediately halts and disconnects any voices awaiting a deferred fade-out stop. */
  flushDeferredStops(): void {
    if (this.deferredStoppedVoices.size === 0) return
    for (const active of [...this.deferredStoppedVoices]) {
      this.deferredStoppedVoices.delete(active)
      try {
        active.source.onended = null
        active.source.stop()
      } catch {
        // Ignore if already stopped
      }
      this.disconnectNodes(active, true)
    }
  }

  stop(voice: number): void {
    // D2Sound:0x6F9B6980: only invalidate an in-flight async load; never insert unbounded keys for idle voices.
    if (this.pendingTokens.has(voice)) {
      this.pendingTokens.delete(voice)
    }
    const active = this.voices.get(voice)
    this.clearLastGainForVoice(voice, active?.strip ?? null)
    this.voiceReverbMix.delete(voice)
    this.voiceOcclusion.delete(voice)
    if (active === undefined) return
    this.voices.delete(voice)
    if (this.deferredStopTime !== null) {
      const stopAt = this.deferredStopTime
      if (active.strip !== null) {
        active.strip.inUse = false
        active.strip.deferredCount += 1
      }
      this.deferredStoppedVoices.add(active)
      active.source.onended = () => {
        if (this.deferredStoppedVoices.delete(active)) {
          this.disconnectNodes(active, true)
        }
      }
      try {
        active.source.stop(stopAt)
        return
      } catch {
        this.deferredStoppedVoices.delete(active)
        active.source.onended = null
        if (active.strip !== null) {
          active.strip.deferredCount = Math.max(0, active.strip.deferredCount - 1)
          active.strip.inUse = true
        }
      }
    } else {
      try {
        active.source.onended = null
        active.source.stop()
      } catch {
        // Ignore if already stopped
      }
    }
    this.disconnectNodes(active, false)
  }

  stopAll(): void {
    for (const voice of [...this.voices.keys()]) {
      this.stop(voice)
    }
    this.pendingTokens.clear()
    this.lastGainPresent.fill(0)
    this.pooledLastGainCount = 0
    this.overflowLastGains.clear()
    this.voiceReverbMix.clear()
    this.voiceOcclusion.clear()
  }

  private disconnectNodes(active: ActiveVoiceNodes, wasDeferred: boolean): void {
    try {
      active.source.disconnect()
    } catch {
      /* ignore */
    }
    if (active.strip !== null) {
      const strip = active.strip
      if (wasDeferred) {
        strip.deferredCount = Math.max(0, strip.deferredCount - 1)
      } else {
        strip.inUse = false
      }
      if (!strip.inUse && strip.deferredCount === 0 && strip.reverbSendGain !== null && strip.appliedReverb !== 0) {
        strip.reverbSendGain.gain.value = 0
        strip.appliedReverb = 0
      }
      return
    }
    if (active.splitter !== null) {
      try {
        active.splitter.disconnect()
      } catch {
        /* ignore */
      }
    }
    try {
      active.leftGain.disconnect()
    } catch {
      /* ignore */
    }
    try {
      active.rightGain.disconnect()
    } catch {
      /* ignore */
    }
    try {
      active.merger.disconnect()
    } catch {
      /* ignore */
    }
    if (active.reverbSendGain !== null) {
      try {
        active.reverbSendGain.disconnect()
      } catch {
        /* ignore */
      }
    }
  }
}
