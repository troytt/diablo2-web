/**
 * Diablo II v1.13c Objects.txt `ClientFn` handlers (D2Client.dll), issues #1518..#1522.
 *
 * The per-object 25 Hz update 0x6fad5b40 → 0x6fad4680 calls `ClientFn` (objects.bin +0x1B4, 1..18) through the
 * table at 0x6fba54e8 (1-based; `cmp al, 0x13`). `[unit+0xD4]` is the handlers' timer (0 for a new unit, 0x6fb57444)
 * and `[unit+0xC8]` an init flag. Ported here:
 *
 * | ClientFn | VA         | Objects                         | Behaviour                                                |
 * |----------|------------|---------------------------------|----------------------------------------------------------|
 * | 2        | 0x6fad4870 | 67..70 light rays 1R..4R        | random 0 → 1 (→ 2 by the one-shot anim) → 0 cycle         |
 * | 3        | 0x6fad4ae0 | (none in 1.13c)                 | ClientFn 2 + the object sound handler 0x6fad37e0          |
 * | 4        | 0x6fad4fa0 | 110                             | 7..12 s timer → mode 3 → 0 + mode sound (returns 0)      |
 * | 5        | 0x6fad4ed0 | 112                             | 23..33 s timer → mode 3/4 → 0 + mode sound (returns 0)   |
 * | 6        | 0x6fad4e30 | 114                             | 20..30 s timer → mode 3 → 0 + mode sound (returns 0)     |
 * | 7        | 0x6fad4da0 | 259 QS, 373 QT                  | mode 0 → 1 after 10 s, back to 0 after 4.5..7.5 s          |
 * | 9        | 0x6fad58f0 | 478 clientsmoke (OZ)            | removed once farther than 25 from the local player        |
 * | 10       | 0x6fad4d10 | 528 Shrub (2S)                  | mode 0 → 1 after 3 s, back to 0 after 2.5..7.5 s           |
 * | 13       | 0x6fad61f0 | 561 Act 5 Quest 39 trigger      | quest 39 bit 0 && !bit 4 && dist < 25 → stop+interact+mode 2 |
 * | 15       | 0x6fad5890 | 558 Frozen Anya (2N)            | every 500 ms: mode 0 → npcalert overlay (72) on, else off  |
 * | 16       | 0x6fad4cd0 | 563/569 Baal portals            | mode 1 at Start[1] → mode 2 + frame 0 + #10595           |
 * | 17       | 0x6fad5d30 | 567 Harrogath Zoo               | triggers Act 5 ambient zoo critters when active           |
 * | 18       | 0x6fad49e0 | 568 Keeper (7Z)                 | every 0..59 s: 10 % chance of Sounds 2505                  |
 *
 * Elsewhere: 14 (EnvEffect, env-effect.ts). 1 and 11 are empty (0x6fad46d0 / 0x6fad46e0).
 * 8 (orifice) and 12 (ancientsaltar) only preload monster art (0x6fb1a0c0), which the web client loads on demand.
 */

import { SEED_RollLimitedRandomNumber, SEED_RollRandomNumber, type D2SeedStrc } from '../../common/rng/d2-rng.ts'

/** Overlay.txt row 72 `npcalert` (NPCSpeechBalloon) added by ClientFn 15 (`mov eax, 0x48`). */
export const CLIENTFN_NPCALERT_OVERLAY = 72
/** Sounds.txt 2505 `barbarian_grunt_small_1` played by ClientFn 18 (`mov ebx, 0x9c9`). */
export const CLIENTFN_KEEPER_SOUND = 0x9c9
/** ClientFn 9 removal distance (`cmp eax, 0x19`) and check period (`cmp ecx, 0x3e8`). */
export const CLIENTFN_SMOKE_MAX_DISTANCE = 0x19
const CLIENTFN_SMOKE_PERIOD_MS = 0x3e8

/** ClientFn 13 (Act 5 Quest 39 trigger class 561) activation distance (`cmp eax, 0x19` at 0x6FAD6250). */
export const CLIENTFN_QUEST39_TRIGGER_DISTANCE = 0x19
/** ClientFn 13 quest index (`push 0x27` = 39 at 0x6FAD621B). */
export const CLIENTFN_QUEST39_ID = 0x27

/** The object fields the handlers read and write. */
export interface ClientFnObject {
  readonly classId: number
  mode: number
  readonly seed: D2SeedStrc
  /** `[unit+0xD4]`, 0 for a new unit. */
  clientFnTimer: number
  /** `[unit+0xC8]`, 0 for a new unit. */
  clientFnInit: number
  /** Optional current fixed-point animation frame (`[unit+0x44]`, 8.8) for ClientFn 4/5/6/16. */
  readonly objectAnim?: { frame8: number; mode: number } | undefined
}

export type ClientFnEffect =
  | { readonly kind: 'setMode'; readonly mode: number; readonly resetAnim?: boolean | undefined }
  | { readonly kind: 'addOverlay'; readonly overlay: number }
  | { readonly kind: 'removeOverlay'; readonly overlay: number }
  | { readonly kind: 'removeUnit' }
  | { readonly kind: 'playSound'; readonly soundId: number }
  | { readonly kind: 'modeSound' }
  | { readonly kind: 'suppressModeSound' }
  | { readonly kind: 'autoInteractQuest39' }
  | { readonly kind: 'harrogathZooAmbient'; readonly count: number }

export interface ClientFnContext {
  /** GetTickCount() of the frame. */
  readonly nowMs: number
  /** D2Common #10522 distance between the object and the local player (0x6fabc190). */
  distanceToLocalPlayer(): number
  /** Optional Objects.txt record for ClientFn 4/5/6/16 frame bounds. */
  readonly record?: {
    readonly frameCnt: readonly number[]
    readonly start: readonly number[]
  } | undefined
  /** Optional quest flag reader (`D2Common #10174`) for ClientFn 13 (quest 39 bit 0 & bit 4). */
  getQuestBit?(questId: number, bit: number): boolean
  /** Optional busy-gate validator (`0x6FAD9F30`) for ClientFn 13. */
  canInterruptPlayer?(): boolean
  /** Optional Harrogath Zoo global enable flag (`[0x6FBD339F]`, default true) for ClientFn 17. */
  readonly harrogathZooEnabled?: boolean | undefined
}

/** `[unit+0x20]` LCG roll, low 32 bits (`mul 0x6ac690c5; add hi`). */
function ensureSeed(unit: ClientFnObject): D2SeedStrc {
  if (!unit.seed || typeof unit.seed.lo !== 'number' || typeof unit.seed.hi !== 'number') {
    const fallback: D2SeedStrc = { lo: 1, hi: 666 }
    ;(unit as { seed?: D2SeedStrc }).seed = fallback
    return fallback
  }
  return unit.seed
}

function roll(seed: D2SeedStrc): number {
  return SEED_RollRandomNumber(seed) >>> 0
}

/** 0x6fab2dc0: `max > min ? min + RAND(seed, max - min) : min`. */
function randRange(seed: D2SeedStrc, min: number, max: number): number {
  return max > min ? min + SEED_RollLimitedRandomNumber(seed, max - min) : min
}

function lightRayCycle(unit: ClientFnObject, out: ClientFnEffect[]): void {
  const seed = ensureSeed(unit)
  if (unit.clientFnInit === 0) {
    unit.clientFnTimer = roll(seed) & 0x3f
    unit.clientFnInit = 1
  }
  if ((unit.clientFnTimer & 0x3f) === 0 && unit.mode !== 1) {
    out.push({ kind: 'setMode', mode: 1 })
    unit.mode = 1
  }
  unit.clientFnTimer += 1
  if (unit.mode === 2) {
    unit.clientFnTimer += roll(seed) & 0x3f
    out.push({ kind: 'setMode', mode: 0 })
    unit.mode = 0
  }
}

function timedToggle(unit: ClientFnObject, nowMs: number, firstMs: number, minMs: number, maxMs: number, out: ClientFnEffect[]): void {
  if (unit.mode === 0) {
    if (unit.clientFnTimer >= nowMs) return
    unit.clientFnTimer = nowMs + firstMs
    out.push({ kind: 'setMode', mode: 1 })
    unit.mode = 1
    return
  }
  if (unit.clientFnTimer >= nowMs) return
  unit.clientFnTimer = nowMs + randRange(ensureSeed(unit), minMs, maxMs)
  out.push({ kind: 'setMode', mode: 0 })
  unit.mode = 0
}

function timedSpecialCycle(
  unit: ClientFnObject,
  ctx: ClientFnContext,
  minMs: number,
  maxMs: number,
  allowMode4: boolean,
  out: ClientFnEffect[],
): void {
  const seed = ensureSeed(unit)
  const timer = unit.clientFnTimer ?? 0
  if (timer < ctx.nowMs) {
    unit.clientFnTimer = ctx.nowMs + randRange(seed, minMs, maxMs)
    // D2Client.dll 0x6FAD4F27..0x6FAD4F3A: (roll & 1) == 0 -> mode 4, (roll & 1) != 0 -> mode 3.
    const nextMode = allowMode4 && (roll(seed) & 1) === 0 ? 4 : 3
    unit.mode = nextMode
    // D2Client.dll 0x6FAD4E64 / 0x6FAD4F08 / 0x6FAD4FD4: reset [esi+0x44] = Start[5] (BYTE PTR [ecx+0x12e]).
    const startFrame8 = (ctx.record?.start[5] ?? 0) << 8
    if (unit.objectAnim) {
      unit.objectAnim.mode = nextMode
      unit.objectAnim.frame8 = startFrame8
    }
    out.push({ kind: 'setMode', mode: nextMode })
  }
  if (unit.mode >= 3) {
    const fc = ctx.record ? ((ctx.record.frameCnt[unit.mode] ?? 1) << 8) : 0x100
    // Only snap back to mode 0 when objectAnim actually reaches the final frame (never same-tick when objectAnim is absent).
    const frame8 = unit.objectAnim ? unit.objectAnim.frame8 : 0
    if (unit.objectAnim && frame8 >= fc - 0x100) {
      unit.mode = 0
      out.push({ kind: 'setMode', mode: 0 })
    }
  }
  out.push({ kind: 'modeSound' })
  // 0x6FAD4EC3 / 0x6FAD4F90 / 0x6FAD5030: xor al, al (returns 0 to suppress caller 0x6FAD37E0 replay).
  out.push({ kind: 'suppressModeSound' })
}

/**
 * Run one object's ClientFn (`0x6FAD4680`, 19-entry table `0x6FBA54E8`, `0 < clientFn < 19`) for one 25 Hz frame;
 * returns the side effects for the caller to apply in order.
 */
export function runObjectClientFn113c(unit: ClientFnObject, clientFn: number, ctx: ClientFnContext): ClientFnEffect[] {
  const out: ClientFnEffect[] = []
  // D2Client.dll 0x6FAD468F: cmp al, 0x13 (19); bounds-check [1..18].
  if (!Number.isInteger(clientFn) || clientFn <= 0 || clientFn >= 19) {
    return out
  }
  switch (clientFn) {
    case 2:
      lightRayCycle(unit, out)
      break
    case 3:
      lightRayCycle(unit, out)
      out.push({ kind: 'modeSound' })
      break
    case 4:
      // 0x6FAD4FA0: randRange(0x1b58=7000, 0x2ee0=12000) ms -> mode 3 -> mode 0 on final frame + modeSound + return 0.
      timedSpecialCycle(unit, ctx, 0x1b58, 0x2ee0, false, out)
      break
    case 5:
      // 0x6FAD4ED0: randRange(0x59d8=23000, 0x80e8=33000) ms -> mode 3/4 -> mode 0 on final frame + modeSound + return 0.
      timedSpecialCycle(unit, ctx, 0x59d8, 0x80e8, true, out)
      break
    case 6:
      // 0x6FAD4E30: randRange(0x4e20=20000, 0x7530=30000) ms -> mode 3 -> mode 0 on final frame + modeSound + return 0.
      timedSpecialCycle(unit, ctx, 0x4e20, 0x7530, false, out)
      break
    case 7:
      timedToggle(unit, ctx.nowMs, 0x2710, 0x1194, 0x1d4c, out)
      break
    case 9: {
      if (unit.clientFnTimer !== 0) {
        if (ctx.nowMs - unit.clientFnTimer <= CLIENTFN_SMOKE_PERIOD_MS) break
        if (ctx.distanceToLocalPlayer() > CLIENTFN_SMOKE_MAX_DISTANCE) {
          out.push({ kind: 'removeUnit' })
          break
        }
      }
      unit.clientFnTimer = ctx.nowMs
      break
    }
    case 10:
      timedToggle(unit, ctx.nowMs, 0xbb8, 0x9c4, 0x1d4c, out)
      break
    case 13: {
      // 0x6FAD61F0 (class 561, Act 5 Quest 39 Arreat Summit trigger):
      // mode == 0, quest 39 bit 0 == 1 && bit 4 == 0, dist < 25, canInterruptPlayer() ->
      // stop player path, auto-interact with object, switch to mode 2.
      if (unit.mode !== 0) break
      const qBit0 = ctx.getQuestBit ? ctx.getQuestBit(CLIENTFN_QUEST39_ID, 0) : false
      const qBit4 = ctx.getQuestBit ? ctx.getQuestBit(CLIENTFN_QUEST39_ID, 4) : true
      if (!qBit0 || qBit4) break
      if (ctx.distanceToLocalPlayer() >= CLIENTFN_QUEST39_TRIGGER_DISTANCE) break
      if (ctx.canInterruptPlayer && !ctx.canInterruptPlayer()) break
      unit.mode = 2
      out.push({ kind: 'autoInteractQuest39' })
      out.push({ kind: 'setMode', mode: 2 })
      break
    }
    case 15:
      if (ctx.nowMs <= unit.clientFnTimer) break
      out.push(
        unit.mode === 0
          ? { kind: 'addOverlay', overlay: CLIENTFN_NPCALERT_OVERLAY }
          : { kind: 'removeOverlay', overlay: CLIENTFN_NPCALERT_OVERLAY },
      )
      unit.clientFnTimer = ctx.nowMs + 0x1f4
      break
    case 16: {
      // 0x6FAD4CD0 (Baal portals 563/569): in mode 1, when frame8 == (Start[1] << 8)
      // (or end of one-shot mode 1), transition to mode 2 and reset frame/anim speed (#10595).
      if (unit.mode !== 1) break
      const start1 = (ctx.record?.start[1] ?? 0) << 8
      const frame8 = unit.objectAnim?.frame8 ?? start1
      if (frame8 === start1) {
        unit.mode = 2
        if (unit.objectAnim) {
          unit.objectAnim.mode = 2
          unit.objectAnim.frame8 = 0
        }
        out.push({ kind: 'setMode', mode: 2, resetAnim: true })
      }
      break
    }
    case 17: {
      // 0x6FAD5D30 -> 0x6FACE070 (class 567 Harrogath Zoo): when [0x6FBD339F] is enabled and not yet spawned,
      // spawns 2 + (roll % 3) client-only chicken (classId 0x95 = 149) ambient units.
      if (ctx.harrogathZooEnabled === false || (unit.clientFnInit ?? 0) !== 0) break
      unit.clientFnInit = 1
      const count = 2 + (roll(ensureSeed(unit)) % 3)
      out.push({ kind: 'harrogathZooAmbient', count })
      break
    }
    case 18: {
      if (ctx.nowMs <= unit.clientFnTimer) break
      const seed = ensureSeed(unit)
      if (roll(seed) % 100 < 10) out.push({ kind: 'playSound', soundId: CLIENTFN_KEEPER_SOUND })
      unit.clientFnTimer = ctx.nowMs + (roll(seed) % 60) * 1000
      break
    }
    default:
      break
  }
  return out
}
