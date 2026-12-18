/**
 * Diablo II v1.13c generic object lights (#827) and the client object animation tick that drives them.
 *
 * | VA (D2Client.dll unless noted) | Function                                                                    |
 * |--------------------------------|-----------------------------------------------------------------------------|
 * | 0x6fad4920                     | SetObjectLight: the only function that creates, changes or frees unit+0x64  |
 * | 0x6fb58c20                     | LIGHT_Alloc: radius <= 0 → no light; clamp 18; current = target = r*8      |
 * | 0x6fb58be0                     | LIGHT_SetRadius: r <= 0 → no-op; clamp 18; writes the target (+0x1C) only   |
 * | 0x6fb58630                     | LIGHT_Free: immediate (objects never fade out)                              |
 * | 0x6fb59b50                     | LightUpdate: current radius moves ±8 (1 sub-tile) toward the target         |
 * | 0x6fad5660                     | object animation tick (25 Hz), incl. the client auto transition 1 → 2      |
 * | D2Common #10595 0x6fd835f0     | animation reset on a mode set (object branch 0x6fd8378d..0x6fd8381e)        |
 *
 * SetObjectLight has exactly five call sites, ported as the only callers of {@link setObjectLight}:
 * - 0x6fad564e: object init after S2C 0x51, `Lit[mode]`, unless the EnvEffect switch acted (online-session);
 * - 0x6fad538c / 0x6fad5311: the EnvEffect day/night switch 0x6fad5280 (env-effect.ts);
 * - 0x6fad57c5: the client auto transition 1 → 2 at the end of a one-shot mode-1 animation, `Lit[2]`
 *   ({@link tickObjectAnim});
 * - 0x6fad5af9: S2C 0x0E event 3 on a non-door, `Lit[packet mode]`, even when the mode is unchanged
 *   (ClientWorld `UnitMode`).
 * Mode changes made on the client by ClientFn 2/3/7/10/16, the door handlers and the class-189 2 → 3 → 4 steps never
 * touch the light.
 *
 * The light: radius `Lit >> 1` sub-tiles (clamp 18, never reached by shipped data), intensity 255, colour =
 * Objects.txt Red/Green/Blue captured when the light is allocated (never rewritten), light type 2. There is no flicker:
 * Objects.txt `Flicker` has no binfield in the 1.13c loader and dLightMap (0x6fb58000..0x6fb59f00) has no RNG.
 * Occlusion and the type-2 cache are the light grid's (#830, src/common/drlg/light-grid.ts): unit-drawables.ts hands
 * this light to it as a type-2 record each frame.
 */

import { SEED_RollLimitedRandomNumber, type D2SeedStrc } from '../../common/rng/d2-rng.ts'
import type { ObjectsTxtRecord113c } from '../../common/world/objects-txt-113c.ts'

/** Radius clamp of LIGHT_Alloc 0x6fb58c20 and LIGHT_SetRadius 0x6fb58be0, in sub-tiles. */
export const OBJECT_LIGHT_MAX_RADIUS = 18
/** Intensity SetObjectLight passes to LIGHT_Alloc (0x6fad496a). */
export const OBJECT_LIGHT_INTENSITY = 255
/** Largest animation speed #10595 stores (s16 at unit+0x4C). */
const MAX_ANIM_SPEED = 0x7fff
/** Class-specific frame stepping in 0x6fad5660. */
const REVERSE_LOOP_CLASS = 12
const CAIN_PORTAL_CLASS = 189

/** unit+0x64: the object's type-2 light (dLightMap struct of 0x34 bytes allocated by 0x6fb58c20). */
export interface ObjectLight113c {
  /** +0x1C target radius ×8, moved by LIGHT_SetRadius 0x6fb58be0. */
  targetR8: number
  /** +0x18 current radius ×8, eased by LightUpdate 0x6fb59b50; the drawn radius is `currentR8 >> 3`. */
  currentR8: number
  /** +0x25 red, set by LIGHT_Alloc only. */
  readonly red: number
  /** +0x26 green, set by LIGHT_Alloc only. */
  readonly green: number
  /** +0x27 blue, set by LIGHT_Alloc only. */
  readonly blue: number
}

/** Object animation state as D2Common #10595 sets it. */
export interface ObjectAnim113c {
  /** Mode the parameters were derived for (unit+0x10 at the last reset). */
  mode: number
  /** unit+0x44: current frame, 8.8 fixed point (int32). */
  frame8: number
  /** unit+0x4C: frames per 25 Hz game frame, 8.8 fixed point, 0..0x7FFF. */
  speed8: number
}

/** The ClientUnit fields the object light and animation paths read and write. */
export interface ObjectLightUnit {
  readonly id: number
  readonly classId: number
  readonly seed: D2SeedStrc
  mode: number
  objectLight: ObjectLight113c | null
  objectAnim?: ObjectAnim113c | undefined
  modeStartedAtMs?: number | undefined
  animStartedAtMs?: number | undefined
  modeUntilMs?: number | undefined
  modeDurationMs?: number | undefined
  modeElapsedMs?: number | undefined
  animStepSpeed256?: number | undefined
  animEffRate?: number | undefined
}

/**
 * Index of `mode` in the per-mode Objects.txt columns.
 *
 * @throws RangeError when `mode` is not an object mode (0..7).
 */
function modeIndex(record: ObjectsTxtRecord113c, mode: number): number {
  if (!Number.isInteger(mode) || mode < 0 || mode >= record.lit.length) {
    throw new RangeError(`Objects.txt '${record.name}': ${String(mode)} is not an object mode (0..${String(record.lit.length - 1)})`)
  }
  return mode
}

/**
 * Objects.txt `Lit[mode]` of a record.
 *
 * @throws RangeError when `mode` is not an object mode (0..7).
 */
export function objectLitForMode(record: ObjectsTxtRecord113c, mode: number): number {
  return record.lit[modeIndex(record, mode)]!
}

/**
 * SetObjectLight 0x6fad4920.
 *
 * - `Lit` 0 frees the light at once (LIGHT_Free 0x6fb58630; no fade-out).
 * - No light yet: LIGHT_Alloc 0x6fb58c20 with radius `min(Lit >> 1, 18)`; it refuses radius 0 (`Lit` 1), and a new
 *   light starts at full radius (current = target, no fade-in) with the record's colour.
 * - Existing light: LIGHT_SetRadius 0x6fb58be0 moves the target only (radius 0 is a no-op); the colour is kept.
 *
 * @param unit - the object.
 * @param record - the object's compiled Objects.txt record (colour source).
 * @param lit - `Lit[mode]` (u8).
 * @throws RangeError when `lit` is not a u8.
 */
export function setObjectLight(unit: ObjectLightUnit, record: ObjectsTxtRecord113c, lit: number): void {
  if (!Number.isInteger(lit) || lit < 0 || lit > 0xff) {
    throw new RangeError(`SetObjectLight: Lit ${String(lit)} of object ${String(unit.id)} is not 0..255`)
  }
  if (lit === 0) {
    unit.objectLight = null
    return
  }
  const radius = Math.min(lit >> 1, OBJECT_LIGHT_MAX_RADIUS)
  if (radius <= 0) return // Alloc refuses radius 0; SetRadius(0) is a no-op on an existing light
  if (unit.objectLight === null) {
    unit.objectLight = { targetR8: radius * 8, currentR8: radius * 8, red: record.red, green: record.green, blue: record.blue }
    return
  }
  unit.objectLight.targetR8 = radius * 8
}

/**
 * D2Common #10595 (`UNITS_UpdateAnimRateAndVelocity`, `0x6fd835f0`, object branch `0x6fd8378d..0x6fd8381e`):
 * restart the animation of the object's current mode.
 *
 * - `frame8 = Start[mode] << 8` (`unit+0x44`)
 * - `speed8 = FrameDelta[mode]` when `Sync != 0`, else
 *   `FrameDelta - (FrameDelta >> 4) + SEED_RollLimitedRandomNumber(&unit->pSeed, FrameDelta >> 3)`
 *   (`0x6fd837af..0x6fd837cf`, calling `0x6fd51100`); clamped to `0..0x7FFF` (`unit+0x4C`).
 *
 * @throws Error when `unit.seed` is missing or malformed.
 * @throws RangeError when the unit's mode is not an object mode (0..7).
 */
export function resetObjectAnim(unit: ObjectLightUnit, record: ObjectsTxtRecord113c): void {
  if (!unit.seed || typeof unit.seed.lo !== 'number' || typeof unit.seed.hi !== 'number') {
    throw new Error(`resetObjectAnim: object ${String(unit.id)} is missing a valid D2SeedStrc unit.seed`)
  }
  const mode = modeIndex(record, unit.mode)
  const frameDelta = record.frameDelta[mode]!
  const speed =
    record.sync !== 0
      ? frameDelta
      : frameDelta - (frameDelta >> 4) + SEED_RollLimitedRandomNumber(unit.seed, frameDelta >> 3)
  unit.objectAnim = {
    mode,
    frame8: record.start[mode]! << 8,
    speed8: Math.min(Math.max(speed, 0), MAX_ANIM_SPEED),
  }
}

/** A client-side mode change restarts the port's draw clocks (1.13c: GfxRefresh 0x6fb1a220). */
function restartModeClocks(unit: ObjectLightUnit, nowMs: number): void {
  unit.modeStartedAtMs = nowMs
  unit.animStartedAtMs = nowMs
  unit.modeElapsedMs = 0
  unit.modeUntilMs = undefined
  unit.modeDurationMs = undefined
  unit.animStepSpeed256 = undefined
  unit.animEffRate = undefined
}

import { CANONICAL_113C_OBJECTS } from '../../common/world/objects-meta.ts'

/** 1.13c Objects.txt `Parm7` non-zero rows (`0x6FAD5701..0x6FAD5720`): ambient critter burst on mode 1 -> 2. */
export const OBJECT_PARM7_CRITTER_113C: Readonly<Record<number, number>> = Object.freeze({
  223: 255, // cocoon -> 4x minispider (0x153 = 339)
  224: 255,
  244: 254, // ratnest -> 4x rat (0x97 = 151)
  246: 254,
  466: 255, // evilurn -> 4x minispider
})

/** 1.13c Objects.txt sparkly chest classes that carry Overlay #71 (`0x47 multigleam`) in mode 0 (removed on mode 1 -> 2). */
export const SPARKLY_CHEST_CLASS_IDS_113C = new Set<number>([354, 355, 356, 397, 405, 406, 407, 455])

/** 1.13c Objects.txt `IsAttackable0 != 0` class IDs (`0x6FAD5531`: `dwFlags |= 0x04`). */
export const OBJECT_IS_ATTACKABLE_SET_113C = new Set<number>([
  4, 7, 9, 11, 46, 52, 94, 95, 142, 143, 149, 208, 209, 376, 380,
  381, 383, 384, 404, 443, 444, 445, 467, 468, 469, 470, 471, 508, 518, 535,
])

/** 1.13c Objects.txt `OrderFlag0..7 == 1` per-mode bitmasks (`0x6FAD5593`: `dwFlags |= 0x100000`). */
export const OBJECT_ORDER_FLAG1_MASK_113C: Readonly<Record<number, number>> = Object.freeze({
  40: 1, 41: 1, 42: 1, 43: 1, 44: 1, 67: 3, 68: 3, 69: 3, 70: 3, 82: 1,
  95: 2, 196: 7, 261: 7, 341: 1, 348: 1, 349: 1, 350: 1, 366: 1, 419: 4,
  443: 2, 444: 2, 445: 2, 454: 4, 467: 2, 468: 2, 469: 2, 470: 2, 471: 2, 518: 2, 535: 2,
})

/** 1.13c Objects.txt `OrderFlag2 != 0` class IDs (`0x6FAD56F7`: `dwFlags |= 0x100000` on mode 1 -> 2). */
const OBJECT_ORDER_FLAG2_113C = new Set<number>([
  13, 14, 15, 16, 23, 24, 25, 27, 47, 62, 63, 64, 91, 92, 98, 99,
  153, 196, 261, 290, 291, 292, 293, 294, 295, 419, 454,
])

/** 1.13c Objects.txt `BlocksLight0..7` bitmasks for all 25 door classes (`0x6FAD51B1..0x6FAD51C2`). */
const DOOR_BLOCKS_LIGHT_MASK_113C: Readonly<Record<number, number>> = Object.freeze({
  13: 0xff, 14: 0xff, 15: 0xcb, 16: 0xcb, 23: 0xcb, 24: 0xca, 25: 0xcb,
  27: 0xcb, 47: 0xcb, 62: 0xcb, 63: 0xcb, 64: 0xcb, 75: 0xcb,
  91: 0x80, 92: 0x80, 98: 0x80, 99: 0x80, 229: 0x00, 230: 0x01,
  290: 0xff, 291: 0xff, 292: 0xff, 293: 0xff, 294: 0xff, 295: 0xff,
})

/**
 * 1.13c Objects.txt `BlocksLight0..7` non-zero class bitmasks (`0x6FAD5572`: bit `0x20` is set when `BlocksLight[mode] == 0`).
 * Classes absent from this map have `BlocksLight[mode] == 0` for all 8 modes.
 */
const OBJECT_BLOCKS_LIGHT_MASK_113C: Readonly<Record<number, number>> = Object.freeze({
  0:255,1:255,2:255,3:255,4:251,5:255,6:255,7:251,8:15,9:251,11:251,13:255,14:255,15:203,16:203,17:255,18:255,19:255,20:255,21:255,22:255,23:203,24:202,25:203,26:15,27:203,29:7,30:255,31:255,32:1,33:255,34:255,35:255,36:255,37:255,38:192,39:255,46:251,47:203,48:255,49:255,50:255,51:255,52:251,53:255,54:255,55:255,56:255,57:255,58:255,62:203,63:203,64:203,65:255,66:255,75:203,77:255,79:255,80:255,81:255,83:255,84:255,85:255,86:255,87:255,88:255,89:255,90:255,91:128,92:128,93:15,94:248,95:248,96:15,97:255,98:128,99:128,100:128,101:254,102:254,104:255,105:255,106:255,107:255,108:1,109:255,116:252,117:7,119:255,120:255,123:255,124:255,125:15,126:15,127:15,128:15,129:129,133:255,134:255,135:255,136:7,137:7,139:7,140:7,141:7,142:7,143:7,144:7,145:255,146:7,147:7,148:7,149:255,153:128,154:255,156:255,157:255,159:7,164:255,165:255,166:255,167:255,168:255,170:255,172:255,173:255,174:7,175:7,176:7,177:7,178:255,181:15,182:7,183:15,184:255,185:15,186:15,187:15,188:15,190:255,191:255,192:248,193:7,194:15,195:15,197:255,198:7,199:255,200:255,201:255,202:255,203:15,204:15,205:15,206:255,207:15,208:251,209:251,210:15,211:15,213:15,214:15,215:15,216:15,217:15,218:15,219:15,220:15,221:15,222:15,223:15,224:15,225:15,226:255,227:15,228:15,230:1,231:255,232:255,233:15,234:15,235:15,236:15,237:255,238:255,239:15,240:15,241:15,242:15,243:15,244:15,245:15,246:15,247:15,248:15,249:15,250:15,251:255,252:255,255:254,256:15,257:15,258:15,260:7,262:255,263:255,264:255,265:255,267:7,270:224,271:224,272:224,275:255,276:255,277:255,278:255,279:255,280:255,281:255,282:255,283:15,284:255,285:15,286:15,287:15,288:255,289:15,290:255,291:255,292:255,293:255,294:255,295:255,299:255,300:255,301:7,302:7,303:255,304:248,305:248,306:248,307:6,308:6,309:6,310:6,311:6,312:6,313:6,314:7,315:7,316:7,317:7,319:255,320:255,321:255,322:7,323:255,324:255,325:255,326:7,327:255,328:255,329:15,330:15,331:15,332:15,333:15,334:15,335:15,336:15,337:1,338:1,339:1,340:1,341:15,342:15,343:255,344:255,354:15,355:15,356:15,357:15,360:15,361:255,362:15,363:15,364:15,365:255,366:192,367:192,368:255,370:255,371:255,372:15,374:15,378:255,379:255,380:255,381:255,382:255,383:255,384:255,385:255,386:15,387:15,388:15,389:15,390:15,391:15,392:255,393:255,394:255,395:255,396:255,397:15,398:255,400:15,402:255,403:15,404:15,405:15,406:15,407:15,408:15,410:7,411:255,412:255,413:255,414:255,415:255,416:255,417:255,418:255,419:251,420:255,421:255,422:255,423:255,424:255,425:255,426:7,427:255,428:255,429:248,430:255,431:255,432:255,433:255,434:255,435:255,436:255,437:255,438:255,439:255,440:255,441:255,442:254,443:249,444:249,445:249,446:255,447:255,448:255,449:255,450:255,451:255,452:7,453:7,454:251,455:15,456:255,457:255,458:255,463:15,464:255,465:255,466:15,467:249,468:249,469:249,470:249,471:249,472:255,473:15,474:31,475:31,476:31,477:15,479:255,480:255,481:255,482:255,483:255,484:255,485:15,486:15,487:15,488:255,489:255,490:255,491:255,492:255,493:7,494:248,495:255,496:252,497:255,498:7,499:255,500:15,501:255,502:255,503:255,504:255,505:255,506:255,507:255,508:255,509:255,510:255,511:255,512:255,513:7,514:255,515:255,516:15,517:15,518:249,519:7,520:255,521:255,522:255,523:254,524:15,525:15,526:15,527:255,528:255,529:15,530:15,531:15,532:15,533:15,534:15,535:249,536:255,537:255,538:255,539:255,540:15,541:15,542:254,543:254,544:15,545:15,546:255,547:248,548:255,549:255,550:255,551:255,552:255,553:255,554:255,555:255,556:15,558:255,559:255,560:255,563:248,564:248,565:248,566:248,567:255,568:255,569:248,570:1,
})

/**
 * `D2Client.dll 0x6FAD5490` (`AllocObjectData`) & `0x6FAD59F0` (`ObjectSetMode`):
 * computes 1.13c object `dwFlags` (`unit+0xC4`) bits:
 * - `0x02` (`UNITFLAG_SELECTABLE`): `Objects.bin Selectable[mode] != 0`
 * - `0x04` (`UNITFLAG_ATTACKABLE`): `Objects.bin IsAttackable0 != 0` (set on init)
 * - `0x20` (`UNITFLAG_NO_SHADOW` / transparent light): `Objects.bin BlocksLight[mode] == 0`
 * - `0x100000`: `Objects.bin OrderFlag[mode] == 1`
 */
export function applyObjectUnitFlags0x6FAD5490(
  classId: number,
  mode: number,
  baseFlags: number,
  includeAttackable: boolean,
): number {
  const m = Number.isInteger(mode) && mode >= 0 && mode < 8 ? mode : 0
  let flags = baseFlags >>> 0
  const meta = CANONICAL_113C_OBJECTS[classId]
  if (meta !== undefined) {
    if (((meta.selectableMask >>> m) & 1) !== 0) flags = (flags | 0x02) >>> 0
    else flags = (flags & ~0x02) >>> 0
  }
  if (includeAttackable) {
    if (OBJECT_IS_ATTACKABLE_SET_113C.has(classId)) flags = (flags | 0x04) >>> 0
    else flags = (flags & ~0x04) >>> 0
  }
  const blMask = OBJECT_BLOCKS_LIGHT_MASK_113C[classId] ?? 0
  const blocksLight = ((blMask >>> m) & 1) !== 0
  if (!blocksLight) flags = (flags | 0x20) >>> 0
  else flags = (flags & ~0x20) >>> 0
  const of1Mask = OBJECT_ORDER_FLAG1_MASK_113C[classId] ?? 0
  if (((of1Mask >>> m) & 1) !== 0) flags = (flags | 0x100000) >>> 0
  else flags = (flags & ~0x100000) >>> 0
  return flags >>> 0
}

export interface DoorSetModeResult113c {
  readonly modeChanged: boolean
  readonly effectiveMode: number
  readonly clearCollision: boolean
  readonly addCollision: boolean
}

export interface ObjectAnimStepEffects113c {
  readonly transitionedToMode2: boolean
  readonly doorFinalizedMode?: number | undefined
  readonly removeOverlayId?: number | undefined
  readonly spawnCritterClassId?: number | undefined
  readonly spawnCritterCount?: number | undefined
}

/**
 * 1.13c `D2Client.dll 0x6FAD5040` (`DoorSetMode(unit, nextMode, eventFlag)`):
 * - Intermediate mode `0 -> 2 => 1` (opening when `FrameCnt[1] != 1`) and `2 -> 0 => 3` (closing from
 *   `FrameCnt[3] - 0x100` when `FrameCnt[3] != 1`).
 * - Toggles `UNITFLAG_TARGETABLE (0x02)` from `eventFlag`.
 * - Updates LOS/light pass-through flag `0x20` from `Objects.bin BlocksLight[mode]`.
 * - Reports exact door collision clear (target modes 2/4/5) / re-add (2 -> 3).
 */
export function applyDoorSetMode0x6FAD5040(
  unit: ObjectLightUnit & { flags?: number },
  record: ObjectsTxtRecord113c,
  nextMode: number,
  eventFlag: number,
  nowMs: number,
): DoorSetModeResult113c {
  if (!Number.isInteger(nextMode) || nextMode < 0 || nextMode >= 8) {
    return { modeChanged: false, effectiveMode: unit.mode, clearCollision: false, addCollision: false }
  }
  const prevMode = unit.mode
  let effectiveMode = nextMode
  if (prevMode === 0 && nextMode === 2 && (record.frameCnt[1] ?? 1) !== 1) {
    effectiveMode = 1
  } else if (prevMode === 2 && nextMode === 0 && (record.frameCnt[3] ?? 1) !== 1) {
    effectiveMode = 3
  }
  unit.mode = effectiveMode
  resetObjectAnim(unit, record)
  if (effectiveMode === 3 && unit.objectAnim) {
    const fc3 = ((record.frameCnt[3] ?? 1) << 8) | 0
    unit.objectAnim.frame8 = Math.max(0, (fc3 - 0x100) | 0)
  }
  restartModeClocks(unit, nowMs)
  if (effectiveMode === 1 || effectiveMode === 3) {
    const frames = record.frameCnt[effectiveMode] || 15
    const delta = record.frameDelta[effectiveMode] || 200
    const durationMs = Math.ceil(((frames * 256) / delta) * 40)
    unit.modeDurationMs = durationMs
    unit.modeUntilMs = nowMs + durationMs
  }
  if (typeof unit.flags === 'number') {
    if (eventFlag !== 0) unit.flags = (unit.flags | 0x02) >>> 0
    else unit.flags = (unit.flags & ~0x02) >>> 0
    const blMask = DOOR_BLOCKS_LIGHT_MASK_113C[unit.classId] ?? 0
    const blocksLight = ((blMask >>> effectiveMode) & 1) !== 0
    if (blocksLight) unit.flags = (unit.flags | 0x20) >>> 0
    else unit.flags = (unit.flags & ~0x20) >>> 0
  }
  const clearCollision = nextMode === 2 || nextMode === 4 || nextMode === 5
  const addCollision = prevMode === 2 && effectiveMode === 3
  return { modeChanged: prevMode !== effectiveMode, effectiveMode, clearCollision, addCollision }
}

/**
 * 1.13c `D2Client.dll 0x6FAD5400` (`DoorAnim`): 25 Hz fixed-point door animation stepper.
 * - Mode 1 (opening): advances `frame8 += speed8`, clamps at `FrameCnt[1] - 0x100` -> finalizes to mode 2 + Selectable[2].
 * - Mode 3 (closing): decrements `frame8 -= speed8`, clamps at `0` -> finalizes to mode 0 + Selectable[0].
 */
export function tickDoorAnim0x6FAD5400(
  unit: ObjectLightUnit & { flags?: number },
  record: ObjectsTxtRecord113c,
  nowMs: number,
): number | undefined {
  if (unit.mode !== 1 && unit.mode !== 3) return undefined
  if (unit.objectAnim === undefined || unit.objectAnim.mode !== unit.mode) {
    resetObjectAnim(unit, record)
    if (unit.mode === 3 && unit.objectAnim) {
      const fc3 = ((record.frameCnt[3] ?? 1) << 8) | 0
      unit.objectAnim.frame8 = Math.max(0, (fc3 - 0x100) | 0)
    }
  }
  const anim = unit.objectAnim!
  if (unit.mode === 1) {
    const fc1 = ((record.frameCnt[1] ?? 1) << 8) | 0
    const endFrame = Math.max(0, (fc1 - 0x100) | 0)
    anim.frame8 = (anim.frame8 + anim.speed8) | 0
    if (anim.frame8 >= endFrame) {
      anim.frame8 = endFrame
      unit.mode = 2
      resetObjectAnim(unit, record)
      restartModeClocks(unit, nowMs)
      // 0x6FAD51E0: refresh Selectable[2] & BlocksLight[2]
      if (typeof unit.flags === 'number') {
        const meta = CANONICAL_113C_OBJECTS[unit.classId]
        if (meta && ((meta.selectableMask >>> 2) & 1) !== 0) unit.flags = (unit.flags | 0x02) >>> 0
        else unit.flags = (unit.flags & ~0x02) >>> 0
        const blMask = DOOR_BLOCKS_LIGHT_MASK_113C[unit.classId] ?? 0
        if (((blMask >>> 2) & 1) !== 0) unit.flags = (unit.flags | 0x20) >>> 0
        else unit.flags = (unit.flags & ~0x20) >>> 0
      }
      return 2
    }
    return undefined
  }
  // mode === 3 (closing)
  anim.frame8 = (anim.frame8 - anim.speed8) | 0
  if (anim.frame8 <= 0) {
    anim.frame8 = 0
    unit.mode = 0
    resetObjectAnim(unit, record)
    restartModeClocks(unit, nowMs)
    if (typeof unit.flags === 'number') {
      const meta = CANONICAL_113C_OBJECTS[unit.classId]
      if (meta && (meta.selectableMask & 1) !== 0) unit.flags = (unit.flags | 0x02) >>> 0
      else unit.flags = (unit.flags & ~0x02) >>> 0
      const blMask = DOOR_BLOCKS_LIGHT_MASK_113C[unit.classId] ?? 0
      if ((blMask & 1) !== 0) unit.flags = (unit.flags | 0x20) >>> 0
      else unit.flags = (unit.flags & ~0x20) >>> 0
    }
    return 0
  }
  return undefined
}

/**
 * Full 1.13c `D2Client.dll 0x6FAD5660` (`ObjectAnimUpdate`) step returning detailed transition effects
 * (door finalization, sparkly chest multigleam removal, Parm7 critter spawn).
 */
export function tickObjectAnimWithEffects113c(
  unit: ObjectLightUnit & { flags?: number },
  record: ObjectsTxtRecord113c,
  nowMs: number,
): ObjectAnimStepEffects113c {
  if (record.isDoor !== 0) {
    const finalized = tickDoorAnim0x6FAD5400(unit, record, nowMs)
    return { transitionedToMode2: finalized === 2, doorFinalizedMode: finalized }
  }
  if (unit.mode === 0 && (record.frameCnt[0] ?? 1) === 0) {
    // Red Portals (565, 566) and other FrameCnt0=0 objects auto-promote from mode 0 -> mode 2.
    unit.mode = 2
    resetObjectAnim(unit, record)
    setObjectLight(unit, record, objectLitForMode(record, 2))
    restartModeClocks(unit, nowMs)
    return { transitionedToMode2: true }
  }
  if (unit.objectAnim === undefined || unit.objectAnim.mode !== unit.mode) resetObjectAnim(unit, record)
  const anim = unit.objectAnim!
  const mode = modeIndex(record, unit.mode)
  const fc = (record.frameCnt[mode]! << 8) | 0
  if (fc === 0x100) return { transitionedToMode2: false }
  const cycle = record.cycleAnim[mode]!
  if (cycle === 0 && anim.frame8 >= fc - 0x100) {
    if (unit.classId === CAIN_PORTAL_CLASS && (mode === 2 || mode === 3)) {
      // 0x6FAD56CC..0x6FAD56D9 -> 0x6FAD583A -> D2Common.#10595: mode++ AND reset animation speed.
      unit.mode = mode + 1
      resetObjectAnim(unit, record)
      restartModeClocks(unit, nowMs)
      return { transitionedToMode2: false }
    }
    if (mode !== 1) return { transitionedToMode2: false }
    unit.mode = 2 // 0x6fad56e7
    if (typeof unit.flags === 'number') {
      if (OBJECT_ORDER_FLAG2_113C.has(unit.classId)) {
        unit.flags = (unit.flags | 0x100000) >>> 0
      }
      const meta = CANONICAL_113C_OBJECTS[unit.classId]
      if (meta) {
        if (((meta.selectableMask >>> 2) & 1) !== 0) unit.flags = (unit.flags | 0x02) >>> 0
        else unit.flags = (unit.flags & ~0x02) >>> 0
      }
    }
    resetObjectAnim(unit, record)
    setObjectLight(unit, record, objectLitForMode(record, 2)) // 0x6fad57c5: Lit[2] (record +0x112)
    restartModeClocks(unit, nowMs)
    const parm7 = OBJECT_PARM7_CRITTER_113C[unit.classId] ?? 0
    const spawnCritterClassId = parm7 > 0 ? (parm7 === 0xff ? 0x153 : 0x97) : undefined
    const removeOverlayId = SPARKLY_CHEST_CLASS_IDS_113C.has(unit.classId) ? 0x47 : undefined
    return {
      transitionedToMode2: true,
      ...(removeOverlayId !== undefined ? { removeOverlayId } : {}),
      ...(spawnCritterClassId !== undefined ? { spawnCritterClassId, spawnCritterCount: 4 } : {}),
    }
  }
  // 0x6fad57f5: advance.
  if (unit.classId === REVERSE_LOOP_CLASS) {
    anim.frame8 = (anim.frame8 - anim.speed8) | 0
    if (anim.frame8 < 0) anim.frame8 = (anim.frame8 + fc) | 0
    return { transitionedToMode2: false }
  }
  if (unit.classId === CAIN_PORTAL_CLASS && mode === 3) {
    anim.frame8 = (anim.frame8 - anim.speed8) | 0
    if (anim.frame8 < 0) {
      // 0x6fad582b..0x6fad583a: mode 4, frame = Start[4] << 8, D2Common.#10595; no light.
      unit.mode = 4
      resetObjectAnim(unit, record)
      restartModeClocks(unit, nowMs)
    }
    return { transitionedToMode2: false }
  }
  anim.frame8 = (anim.frame8 + anim.speed8) | 0
  if (anim.frame8 >= fc) {
    anim.frame8 = cycle !== 0 ? ((record.start[mode]! << 8) - fc + anim.frame8) | 0 : (fc - 0x100) | 0
  }
  return { transitionedToMode2: false }
}

/**
 * One 25 Hz animation step of an object (0x6fad5660; run by the per-object update 0x6fad5b40 before its ClientFn).
 * @returns whether the auto transition 1 → 2 happened on this step.
 */
export function tickObjectAnim(unit: ObjectLightUnit & { flags?: number }, record: ObjectsTxtRecord113c, nowMs: number): boolean {
  if (record.isDoor !== 0) return false
  return tickObjectAnimWithEffects113c(unit, record, nowMs).transitionedToMode2
}

/**
 * LightUpdate 0x6fb59b50, radius part: the current radius moves one sub-tile (±8) toward the target per light-grid
 * build, and a value >= 0x100 is clamped to 0xF8 (unreachable for objects: their target is at most 18 × 8 = 0x90).
 */
export function easeObjectLight(light: ObjectLight113c): void {
  if (light.currentR8 !== light.targetR8) light.currentR8 += light.targetR8 > light.currentR8 ? 8 : -8
  if (light.currentR8 >= 0x100) light.currentR8 = 0xf8
}

/** LIGHT_GetRadius 0x6fb58710: the drawn radius in sub-tiles (`current >> 3`). */
export function objectLightRadius(light: ObjectLight113c): number {
  return light.currentR8 >> 3
}

/** What the scene draws for an object's light: drawn radius (sub-tiles) and the colour captured at allocation. */
export interface RenderableObjectLight {
  readonly radius: number
  readonly r: number
  readonly g: number
  readonly b: number
}

/** Snapshot of unit+0x64 for the scene, or `undefined` when the object has no light. */
export function objectLightRenderInput(light: ObjectLight113c | null): RenderableObjectLight | undefined {
  if (light === null) return undefined
  return { radius: objectLightRadius(light), r: light.red, g: light.green, b: light.blue }
}
