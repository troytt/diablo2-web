/**
 * Phase 6 mobile haptics, audio context unlock/visibility sync, adaptive DPR, thermal step, and soft keyboard attrs.
 */

// ============================================================================
// Phase 6 (#1386): Mobile WebAudio Unlock, Haptics, Adaptive DPR & Soft Keyboard
// ============================================================================

type MobileHapticPatternKind = 'tap' | 'rareDrop' | 'lowHpWarning'

const MOBILE_HAPTIC_PATTERNS: Readonly<
  Record<MobileHapticPatternKind, number | readonly number[]>
> = {
  tap: 10,
  rareDrop: [30, 50, 60],
  lowHpWarning: [45, 40, 45],
}

interface VibrateCapableNavigator {
  vibrate?: ((pattern: number | number[]) => boolean) | undefined
}

/**
 * Trigger multi-tier mobile haptic vibration (`tap` = 10ms, `rareDrop` = [30,50,60]ms,
 * `lowHpWarning` = [45,40,45]ms). Safely returns `false` on iOS Safari or desktop browsers
 * without `navigator.vibrate`.
 */
export function triggerMobileHaptic(
  kind: MobileHapticPatternKind,
  enabled: boolean = true,
  nav: VibrateCapableNavigator | null | undefined = typeof navigator !== 'undefined'
    ? (navigator as VibrateCapableNavigator)
    : null,
): boolean {
  if (!enabled || !nav || typeof nav.vibrate !== 'function') {
    return false
  }
  try {
    const pat = MOBILE_HAPTIC_PATTERNS[kind]
    return Boolean(nav.vibrate(Array.isArray(pat) ? [...pat] : (pat as number)))
  } catch {
    return false
  }
}

interface ResumableAudioContextLike {
  readonly state: 'suspended' | 'running' | 'closed' | 'interrupted' | string
  resume: () => Promise<void>
  suspend?: (() => Promise<void>) | undefined
}

/**
 * Unlock a `suspended` or `interrupted` WebAudio `AudioContext` on the first user touch/click gesture.
 */
export async function unlockMobileAudioContext(
  audioCtx: ResumableAudioContextLike | null | undefined,
): Promise<boolean> {
  if (!audioCtx) return false
  if (audioCtx.state === 'running') return true
  if (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') {
    try {
      await audioCtx.resume()
      return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Handle page visibility change (`document.hidden`) by suspending audio when backgrounded
 * and resuming when returning to foreground.
 */
export async function syncMobileAudioVisibility(
  audioCtx: ResumableAudioContextLike | null | undefined,
  isHidden: boolean,
): Promise<void> {
  if (!audioCtx) return
  try {
    if (isHidden) {
      if (audioCtx.state === 'running' && typeof audioCtx.suspend === 'function') {
        await audioCtx.suspend()
      }
    } else if (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') {
      await audioCtx.resume()
    }
  } catch {
    // Ignore autoplay/suspension errors in background tabs
  }
}

/**
 * Clamp `window.devicePixelRatio` on mobile/touch devices (`maxMobileDpr = 1.75` by default)
 * to prevent 3x Retina fill-rate throttling and battery overheating, while keeping desktop DPR (`2.0`) intact.
 */
export function clampMobileDevicePixelRatio(
  rawDpr: number,
  isTouchDevice: boolean,
  maxMobileDpr: number = 1.75,
): number {
  const safeRaw = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1
  const cap = isTouchDevice ? Math.max(1, Math.min(2, maxMobileDpr)) : 2
  return Math.max(1, Math.min(safeRaw, cap))
}

interface MobileThermalStepResult {
  readonly avgFrameMs: number
  readonly throttled: boolean
  readonly recommendedMaxDpr: number
  readonly recommendedFpsCap: 30 | 60
}

/**
 * Evaluate a sliding window of frame durations (`ms`) and step down DPR / FPS cap
 * when sustained frame time exceeds `25ms` (`< 40 FPS`).
 */
export function evaluateMobileThermalFrameStep(
  recentFrameDurationsMs: readonly number[],
  currentMaxDpr: number = 1.75,
): MobileThermalStepResult {
  if (recentFrameDurationsMs.length === 0) {
    return {
      avgFrameMs: 16.67,
      throttled: false,
      recommendedMaxDpr: currentMaxDpr,
      recommendedFpsCap: 60,
    }
  }
  let sum = 0
  for (const d of recentFrameDurationsMs) {
    sum += Math.max(0, d)
  }
  const avgFrameMs = sum / recentFrameDurationsMs.length
  if (avgFrameMs > 25) {
    const nextDpr = currentMaxDpr > 1.25 ? 1.25 : 1.0
    return {
      avgFrameMs,
      throttled: true,
      recommendedMaxDpr: nextDpr,
      recommendedFpsCap: 30,
    }
  }
  return {
    avgFrameMs,
    throttled: false,
    recommendedMaxDpr: currentMaxDpr,
    recommendedFpsCap: 60,
  }
}

export type GoldQuickPreset = '25%' | '50%' | '75%' | 'max'

export function resolveGoldQuickPresetAmount(
  preset: GoldQuickPreset,
  maxGold: number,
): number {
  const clampedMax = Math.max(0, Math.floor(maxGold))
  switch (preset) {
    case '25%':
      return Math.max(1, Math.floor(clampedMax * 0.25))
    case '50%':
      return Math.max(1, Math.floor(clampedMax * 0.5))
    case '75%':
      return Math.max(1, Math.floor(clampedMax * 0.75))
    case 'max':
      return clampedMax
  }
}

interface MobileSoftKeyboardInputAttrs {
  readonly type: 'text'
  readonly inputMode: 'numeric' | 'text'
  readonly pattern?: string | undefined
  readonly enterKeyHint: 'done' | 'send'
  readonly autoComplete: 'off'
}

export function buildMobileSoftKeyboardInputAttrs(
  kind: 'gold' | 'chat',
): MobileSoftKeyboardInputAttrs {
  if (kind === 'gold') {
    return {
      type: 'text',
      inputMode: 'numeric',
      pattern: '[0-9]*',
      enterKeyHint: 'done',
      autoComplete: 'off',
    }
  }
  return {
    type: 'text',
    inputMode: 'text',
    enterKeyHint: 'send',
    autoComplete: 'off',
  }
}
