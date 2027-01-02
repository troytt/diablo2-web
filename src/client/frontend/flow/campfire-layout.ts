/** Campfire class descriptors, control specs, hero avatar animation state, and tick stepping. */

import {
  FRONTEND_MAX_CATCHUP_TICKS,
  FRONTEND_MAX_FRAME_DELTA_MS,
  FRONTEND_TICK_MS,
  type BnetFlowState,
  type CampfireAnimPhase,
  type CampfireClassId,
  type CampfireClassSlotState,
  type CampfireFrame0Bounds,
  type HeroAvatarAnimState,
  type HeroToken,
} from './types.ts'

export const CAMPFIRE_CLASS_ORDER: readonly CampfireClassId[] = [
  'am',
  'as',
  'ne',
  'ba',
  'pa',
  'so',
  'dz',
] as const

export const HERO_TOKENS: readonly HeroToken[] = [
  'am',
  'ai',
  'ne',
  'ba',
  'pa',
  'so',
  'dz',
] as const

/**
 * Canonical `.tbl` string IDs (`4007..4013`) for the 7 playable character classes (`D2Launch.dll` @ `0x6fa60c08`).
 */
export const CLASS_TBL_IDS: Readonly<
  Record<CampfireClassId, 4007 | 4008 | 4009 | 4010 | 4011 | 4012 | 4013>
> = {
  ba: 4007,
  pa: 4008,
  ne: 4009,
  so: 4010,
  am: 4011,
  dz: 4012,
  as: 4013,
} as const

/**
 * Canonical `D2Launch.dll` (`0x6fa63080`) Expansion campfire flame `D2WinAnimImage` control record:
 * `x = 345, y = 470, w = 110, h = 127, speed = 1, drawMode = 3 (DRAWMODE_MODULATE)`.
 */
export const CAMPFIRE_FLAME_CONTROL_SPEC = {
  va: 0x6fa63080,
  x: 345,
  y: 470,
  w: 110,
  h: 127,
  speed: 1,
  drawMode: 3,
} as const

/**
 * Canonical `D2Launch.dll` & `D2Multi.dll` control record table (`#711`).
 * Extracted from decompiled binary virtual addresses (`0x6fa61520`, `0x6fa6158c`, `0x6fa63080`, `0x6fa60c08`, `0x6fa68df8`, `0x6f9d2940`).
 */
export const D2LAUNCH_CONTROL_RECORDS = {
  mainMenuButtons: {
    singlePlayer: { x: 264, y: 290, w: 272, h: 35, tblId: 5106 },
    battleNet: { x: 264, y: 332, w: 272, h: 35, tblId: 5104 },
    gateway: { x: 264, y: 368, w: 272, h: 25 },
    otherMultiplayer: { x: 264, y: 400, w: 272, h: 35, tblId: 5107 },
    cinematics: { x: 264, y: 468, w: 272, h: 35, tblId: 5108 },
    credits: { x: 264, y: 508, w: 135, h: 25, tblId: 5109 },
    exitDiablo2: { x: 401, y: 508, w: 135, h: 25, tblId: 5110 },
  },
  bnetConnectingModal: {
    va: 0x6fa6158c,
    popupRect: { x: 230, y: 170, w: 340, h: 224 },
    titleCenter: { x: 400, y: 196, tblId: 5104 },
    statusText: { x: 250, y: 245, w: 300, h: 78, centerX: 400, centerY: 284 },
    cancelButton: { x: 336, y: 345, w: 128, h: 35, tblId: 5103 },
  },
  bnetLoginHeader: {
    va: 0x6fa61520,
    title: { x: 200, y: 210, w: 400, h: 24, centerX: 400, tblId: 5204 },
    instruction: { x: 200, y: 236, w: 400, h: 60, centerX: 400, tblId: 5205 },
  },
  campfireFlame: CAMPFIRE_FLAME_CONTROL_SPEC,
} as const

export const D2MULTI_CONTROL_RECORDS = {
  lobbyAvatar: {
    va: 0x6f9d2940,
    anchorX: 52,
    anchorY: 584,
  },
  channelTitle: {
    centerX: 224,
    y: 80,
  },
  chatGem: {
    x: 398,
    y: 474,
    w: 96,
    h: 96,
  },
} as const

/**
 * Canonical 1.13c `D2Launch.dll` (`0x6fa60c08` / `0x6fa68df8`) campfire class descriptors
 * and MPQ DC6 frame counts & frame-0 cel bounds.
 */
export const D2LAUNCH_CAMPFIRE_DESCRIPTORS: Readonly<
  Record<
    CampfireClassId,
    {
      readonly id: CampfireClassId
      readonly heroToken: HeroToken
      readonly classTblId: 4007 | 4008 | 4009 | 4010 | 4011 | 4012 | 4013
      readonly nameEn: string
      readonly anchorX: number
      readonly anchorY: number
      readonly frameCount: Readonly<Record<CampfireAnimPhase, number>>
      readonly frameRate: Readonly<Record<CampfireAnimPhase, number>>
      readonly frame0Bounds: Readonly<Record<CampfireAnimPhase, CampfireFrame0Bounds>>
    }
  >
> = {
  am: {
    id: 'am',
    heroToken: 'am',
    classTblId: 4011,
    nameEn: 'Amazon',
    anchorX: 100,
    anchorY: 337,
    frameCount: { nu1: 26, nu2: 26, fw: 54, nu3: 18, bw: 30 },
    frameRate: { nu1: 3, nu2: 3, fw: 1, nu3: 2, bw: 1 },
    frame0Bounds: {
      nu1: { w: 118, h: 198, anchorX: -75, anchorY: -118 },
      nu2: { w: 118, h: 198, anchorX: -75, anchorY: -118 },
      fw: { w: 124, h: 198, anchorX: -81, anchorY: -118 },
      nu3: { w: 121, h: 234, anchorX: -68, anchorY: -127 },
      bw: { w: 121, h: 233, anchorX: -67, anchorY: -127 },
    },
  },
  as: {
    id: 'as',
    heroToken: 'ai',
    classTblId: 4013,
    nameEn: 'Assassin',
    anchorX: 232,
    anchorY: 364,
    frameCount: { nu1: 31, nu2: 31, fw: 91, nu3: 31, bw: 51 },
    frameRate: { nu1: 3, nu2: 3, fw: 1, nu3: 2, bw: 1 },
    frame0Bounds: {
      nu1: { w: 51, h: 189, anchorX: -56, anchorY: -135 },
      nu2: { w: 51, h: 189, anchorX: -56, anchorY: -135 },
      fw: { w: 51, h: 189, anchorX: -56, anchorY: -135 },
      nu3: { w: 86, h: 187, anchorX: -41, anchorY: -120 },
      bw: { w: 86, h: 187, anchorX: -41, anchorY: -120 },
    },
  },
  ne: {
    id: 'ne',
    heroToken: 'ne',
    classTblId: 4009,
    nameEn: 'Necromancer',
    anchorX: 301,
    anchorY: 333,
    frameCount: { nu1: 12, nu2: 12, fw: 38, nu3: 12, bw: 28 },
    frameRate: { nu1: 3, nu2: 3, fw: 1, nu3: 2, bw: 1 },
    frame0Bounds: {
      nu1: { w: 58, h: 183, anchorX: -31, anchorY: -120 },
      nu2: { w: 58, h: 183, anchorX: -31, anchorY: -120 },
      fw: { w: 58, h: 183, anchorX: -31, anchorY: -120 },
      nu3: { w: 129, h: 233, anchorX: -51, anchorY: -131 },
      bw: { w: 129, h: 233, anchorX: -51, anchorY: -131 },
    },
  },
  ba: {
    id: 'ba',
    heroToken: 'ba',
    classTblId: 4007,
    nameEn: 'Barbarian',
    anchorX: 400,
    anchorY: 330,
    frameCount: { nu1: 16, nu2: 16, fw: 64, nu3: 26, bw: 19 },
    frameRate: { nu1: 2, nu2: 2, fw: 1, nu3: 1, bw: 1 },
    frame0Bounds: {
      nu1: { w: 86, h: 183, anchorX: -39, anchorY: -132 },
      nu2: { w: 86, h: 183, anchorX: -39, anchorY: -132 },
      fw: { w: 86, h: 183, anchorX: -39, anchorY: -132 },
      nu3: { w: 95, h: 201, anchorX: -50, anchorY: -134 },
      bw: { w: 95, h: 201, anchorX: -50, anchorY: -134 },
    },
  },
  pa: {
    id: 'pa',
    heroToken: 'pa',
    classTblId: 4008,
    nameEn: 'Paladin',
    anchorX: 521,
    anchorY: 339,
    frameCount: { nu1: 26, nu2: 26, fw: 80, nu3: 9, bw: 40 },
    frameRate: { nu1: 2, nu2: 2, fw: 1, nu3: 2, bw: 1 },
    frame0Bounds: {
      nu1: { w: 82, h: 179, anchorX: -35, anchorY: -127 },
      nu2: { w: 82, h: 179, anchorX: -35, anchorY: -127 },
      fw: { w: 84, h: 179, anchorX: -34, anchorY: -127 },
      nu3: { w: 131, h: 173, anchorX: -117, anchorY: -75 },
      bw: { w: 132, h: 173, anchorX: -117, anchorY: -75 },
    },
  },
  so: {
    id: 'so',
    heroToken: 'so',
    classTblId: 4010,
    nameEn: 'Sorceress',
    anchorX: 626,
    anchorY: 353,
    frameCount: { nu1: 32, nu2: 32, fw: 52, nu3: 12, bw: 30 },
    frameRate: { nu1: 2, nu2: 2, fw: 1, nu3: 1, bw: 1 },
    frame0Bounds: {
      nu1: { w: 89, h: 166, anchorX: -61, anchorY: -113 },
      nu2: { w: 89, h: 166, anchorX: -61, anchorY: -113 },
      fw: { w: 89, h: 166, anchorX: -61, anchorY: -113 },
      nu3: { w: 107, h: 209, anchorX: -52, anchorY: -135 },
      bw: { w: 107, h: 209, anchorX: -52, anchorY: -135 },
    },
  },
  dz: {
    id: 'dz',
    heroToken: 'dz',
    classTblId: 4012,
    nameEn: 'Druid',
    anchorX: 720,
    anchorY: 370,
    frameCount: { nu1: 21, nu2: 21, fw: 121, nu3: 21, bw: 40 },
    frameRate: { nu1: 2, nu2: 2, fw: 1, nu3: 2, bw: 1 },
    frame0Bounds: {
      nu1: { w: 87, h: 199, anchorX: -40, anchorY: -151 },
      nu2: { w: 87, h: 199, anchorX: -40, anchorY: -151 },
      fw: { w: 87, h: 199, anchorX: -40, anchorY: -151 },
      nu3: { w: 112, h: 241, anchorX: -75, anchorY: -163 },
      bw: { w: 112, h: 241, anchorX: -75, anchorY: -163 },
    },
  },
}

/**
 * Compute the dynamic frame-0 cel hit-test box for a campfire class slot in its current phase
 * per `D2Win.dll` `0x6f8f07c0` (`ANIMIMAGE_ShouldMouseInputBeHandled`):
 * `mouseX - offsetX in [ctrlX, ctrlX + w)` and `mouseY - offsetY in [ctrlY - h, ctrlY)`
 * -> `x = anchorX + f0.anchorX`, `y = anchorY + f0.anchorY`, `w = f0.w`, `h = f0.h`.
 */
export function getCampfireSlotHitBox(
  slot: Pick<CampfireClassSlotState, 'anchorX' | 'anchorY' | 'phase' | 'frame0Bounds'>,
): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
  const f0 = slot.frame0Bounds[slot.phase]
  return {
    x: slot.anchorX + f0.anchorX,
    y: slot.anchorY + f0.anchorY,
    w: f0.w,
    h: f0.h,
  }
}

export const CAMPFIRE_CLASS_SPECS: Readonly<
  Record<
    CampfireClassId,
    {
      readonly id: CampfireClassId
      readonly heroToken: HeroToken
      readonly classTblId: 4007 | 4008 | 4009 | 4010 | 4011 | 4012 | 4013
      readonly nameEn: string
      readonly anchorX: number
      readonly anchorY: number
      readonly hitBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
      readonly frameCount: Readonly<Record<CampfireAnimPhase, number>>
      /** 1.13c `D2Launch.dll` `@ 0x6fa60c08` per-mode tick multiplier (`durMs = rate * 40ms`). */
      readonly frameRate: Readonly<Record<CampfireAnimPhase, number>>
      readonly frame0Bounds: Readonly<Record<CampfireAnimPhase, CampfireFrame0Bounds>>
    }
  >
> = {
  am: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.am,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.am.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.am.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.am.frame0Bounds,
    }),
  },
  as: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.as,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.as.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.as.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.as.frame0Bounds,
    }),
  },
  ne: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.ne,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ne.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ne.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ne.frame0Bounds,
    }),
  },
  ba: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.ba,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ba.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ba.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ba.frame0Bounds,
    }),
  },
  pa: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.pa,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.pa.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.pa.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.pa.frame0Bounds,
    }),
  },
  so: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.so,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.so.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.so.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.so.frame0Bounds,
    }),
  },
  dz: {
    ...D2LAUNCH_CAMPFIRE_DESCRIPTORS.dz,
    hitBox: getCampfireSlotHitBox({
      anchorX: D2LAUNCH_CAMPFIRE_DESCRIPTORS.dz.anchorX,
      anchorY: D2LAUNCH_CAMPFIRE_DESCRIPTORS.dz.anchorY,
      phase: 'nu1',
      frame0Bounds: D2LAUNCH_CAMPFIRE_DESCRIPTORS.dz.frame0Bounds,
    }),
  },
}

/**
 * 1.13c `D2Launch.dll` `@ 0x6fa60c08` campfire per-class, per-phase rate table (`durMs = rate * 40ms`).
 */
export const CAMPFIRE_ANIM_RATES: Readonly<
  Record<CampfireClassId, Readonly<Record<CampfireAnimPhase, number>>>
> = {
  am: D2LAUNCH_CAMPFIRE_DESCRIPTORS.am.frameRate,
  as: D2LAUNCH_CAMPFIRE_DESCRIPTORS.as.frameRate,
  ne: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ne.frameRate,
  ba: D2LAUNCH_CAMPFIRE_DESCRIPTORS.ba.frameRate,
  pa: D2LAUNCH_CAMPFIRE_DESCRIPTORS.pa.frameRate,
  so: D2LAUNCH_CAMPFIRE_DESCRIPTORS.so.frameRate,
  dz: D2LAUNCH_CAMPFIRE_DESCRIPTORS.dz.frameRate,
}

/**
 * 1.13c Town Neutral (`TN` `HTH`) COF `frameCount` (`framesPerDir`) and 8.8 fixed-point `animRate` values
 * (`D2Win.dll` `@ 0x6f8ec48b`, `0x6f8ee836`):
 * - `am`, `so`, `ne`, `ba`: `80` (16 frames, ~7.8125 fps)
 * - `pa`: `128` (16 frames, 12.5 fps)
 * - `dz`: `96` (10 frames, 9.375 fps)
 * - `ai` (`as`): `64` (12 frames, 6.25 fps)
 */
export const HERO_TN_ANIM_SPECS: Readonly<
  Record<HeroToken, { readonly frameCount: number; readonly animRate: number }>
> = {
  am: { frameCount: 16, animRate: 80 },
  ai: { frameCount: 12, animRate: 64 },
  ne: { frameCount: 16, animRate: 80 },
  ba: { frameCount: 16, animRate: 80 },
  pa: { frameCount: 16, animRate: 128 },
  so: { frameCount: 16, animRate: 80 },
  dz: { frameCount: 10, animRate: 96 },
}

export function createInitialHeroAvatarAnims(): Record<HeroToken, HeroAvatarAnimState> {
  const avatarAnims = {} as Record<HeroToken, HeroAvatarAnimState>
  for (const token of HERO_TOKENS) {
    const spec = HERO_TN_ANIM_SPECS[token]
    avatarAnims[token] = {
      heroToken: token,
      frameCount: spec.frameCount,
      animRate: spec.animRate,
      acc: 0,
      frameIndex: 0,
    }
  }
  return avatarAnims
}

export function resetHeroAvatarAnims(state: BnetFlowState): void {
  for (const token of HERO_TOKENS) {
    const anim = state.avatarAnims[token]
    anim.acc = 0
    anim.frameIndex = 0
  }
}

/**
 * Compute the current looping frame index for a `D2Win.dll` `AnimImage` control
 * (`0x6f8f0a50..0x6f8f0c3a`):
 * - Advances 1 frame every `rate` ticks (40ms * `rate` per frame).
 * - Wraps at `framesPerDir - 1` (`0x6f8f0ac6: lea eax, [ecx - 1]; cmp [esi + 0x5c], eax; jl ...; mov [esi + 0x5c], 0`).
 */
export function getAnimImageLoopFrame(tick: number, framesPerDir: number, rate = 1): number {
  const loopLen = Math.max(1, framesPerDir - 1)
  const stepRate = Math.max(1, rate | 0)
  return Math.floor(Math.max(0, tick) / stepRate) % loopLen
}

/**
 * Advance a single Character Selection / Lobby `TN` `HTH` hero avatar by 1 tick (40ms)
 * per `D2Win.dll` (`0x6f8ee81b..0x6f8ee850`):
 * - `acc += animRate` (8.8 fixed-point COF speed)
 * - `frame = acc >> 8`
 * - If `frame >= framesPerDir - 1`, wrap `acc = 0` (`frame = 0`).
 */
function stepHeroAvatarAnim(anim: HeroAvatarAnimState): void {
  const wrapFrame = Math.max(1, anim.frameCount - 1)
  const nextAcc = anim.acc + anim.animRate
  const nextFrame = nextAcc >> 8
  if (nextFrame >= wrapFrame) {
    anim.acc = 0
    anim.frameIndex = 0
  } else {
    anim.acc = nextAcc
    anim.frameIndex = nextFrame
  }
}

/**
 * Advance the front-end state machine by 1 tick (25fps = 40ms per tick).
 */
export function stepFlowTick(state: BnetFlowState): void {
  state.globalTick += 1
  state.stageTicks += 1

  for (const token of HERO_TOKENS) {
    stepHeroAvatarAnim(state.avatarAnims[token])
  }

  if (state.stage === 'bnet_connecting') {
    // BNCS connection status is driven by protocol handshake state (0x6fa6158c), not a fake timer.
    return
  }

  if (state.stage === 'char_create') {
    for (const id of CAMPFIRE_CLASS_ORDER) {
      const slot = state.campfireClasses[id]
      const count = Math.max(1, slot.frameCount[slot.phase] || 1)
      const rate = Math.max(1, slot.frameRate[slot.phase] || 1)
      slot.phaseTicks += 1
      if (slot.phaseTicks < rate) {
        continue
      }
      slot.phaseTicks = 0

      if (slot.phase === 'fw') {
        // Per D2Win.dll 0x6f8f09d7 (`lea eax, [ebp-0x2]; cmp ecx, eax; jl`),
        // one-shot animations terminate at `count - 2` (the last two frames are not displayed).
        const oneShotEnd = Math.max(1, count - 2)
        if (slot.frameIndex + 1 < oneShotEnd) {
          slot.frameIndex += 1
        } else {
          slot.phase = 'nu3'
          slot.frameIndex = 0
          slot.phaseTicks = 0
          slot.hitBox = getCampfireSlotHitBox(slot)
        }
      } else if (slot.phase === 'bw') {
        const oneShotEnd = Math.max(1, count - 2)
        if (slot.frameIndex + 1 < oneShotEnd) {
          slot.frameIndex += 1
        } else {
          slot.phase = state.hoveredClass === id ? 'nu2' : 'nu1'
          slot.frameIndex = 0
          slot.phaseTicks = 0
          slot.hitBox = getCampfireSlotHitBox(slot)
        }
      } else {
        // Looping phases (nu1, nu2, nu3) wrap at framesPerDir - 1 per D2Win_AnimImage_Draw (0x6f8f0ac6)
        const loopCount = Math.max(1, count - 1)
        slot.frameIndex = (slot.frameIndex + 1) % loopCount
      }
    }
    return
  }

  if (state.stage === 'door_loading') {
    // Step door animation from Frame 0 to Frame 9 (every 3 ticks = ~120ms per door frame, ~1.2s total)
    const targetFrame = Math.min(9, Math.floor(state.stageTicks / 3))
    state.doorFrame = targetFrame
    if (state.doorFrame >= 9 && state.stageTicks >= 30 && state.sceneReady) {
      state.stage = 'in_game'
      state.stageTicks = 0
      state.tickAccumulatorMs = 0
      state.lastFrameTimeMs = null
    }
  }
}

const TICK_EPSILON_MS = 1e-6

/**
 * Advance the front-end state machine by an elapsed frame delta `dtMs` using a fixed
 * 40ms (25fps) accumulator and a bounded catch-up clamp (`FRONTEND_MAX_FRAME_DELTA_MS = 200ms`).
 * Returns the number of 25fps ticks executed during this frame.
 */
export function stepFlowByDeltaMs(state: BnetFlowState, dtMs: number): number {
  if (!Number.isFinite(dtMs) || dtMs <= 0) {
    return 0
  }
  const clampedDelta = Math.min(dtMs, FRONTEND_MAX_FRAME_DELTA_MS)
  state.tickAccumulatorMs = Math.min(
    state.tickAccumulatorMs + clampedDelta,
    FRONTEND_MAX_FRAME_DELTA_MS,
  )
  let steps = 0
  while (
    state.tickAccumulatorMs + TICK_EPSILON_MS >= FRONTEND_TICK_MS &&
    steps < FRONTEND_MAX_CATCHUP_TICKS
  ) {
    state.tickAccumulatorMs = Math.max(0, state.tickAccumulatorMs - FRONTEND_TICK_MS)
    stepFlowTick(state)
    steps += 1
  }
  return steps
}

/**
 * Advance the front-end state machine from a `requestAnimationFrame` timestamp `nowMs` (in ms).
 * On the first frame (`state.lastFrameTimeMs === null`), anchors `lastFrameTimeMs = nowMs` without
 * advancing a tick; subsequent frames compute `nowMs - state.lastFrameTimeMs` and step fixed 40ms ticks.
 */
export function stepFlowFrame(state: BnetFlowState, nowMs: number): number {
  if (!Number.isFinite(nowMs)) {
    return 0
  }
  if (state.lastFrameTimeMs === null) {
    state.lastFrameTimeMs = nowMs
    return 0
  }
  const dtMs = nowMs - state.lastFrameTimeMs
  if (dtMs <= 0) {
    return 0
  }
  state.lastFrameTimeMs = nowMs
  return stepFlowByDeltaMs(state, dtMs)
}

export const CHAR_CLASS_ID_TO_CAMPFIRE: Readonly<Record<number, CampfireClassId>> = {
  0: 'am',
  1: 'so',
  2: 'ne',
  3: 'pa',
  4: 'ba',
  5: 'dz',
  6: 'as',
} as const

export const CAMPFIRE_TO_CHAR_CLASS_ID: Readonly<Record<CampfireClassId, 0 | 1 | 2 | 3 | 4 | 5 | 6>> = {
  am: 0,
  so: 1,
  ne: 2,
  pa: 3,
  ba: 4,
  dz: 5,
  as: 6,
} as const
