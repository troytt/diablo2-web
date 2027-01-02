import type { OverlayTxtRow } from '../../common/data/overlay-txt-row-type.ts'
import { OVERLAY_TXT_ROWS } from '../../common/data/overlay-txt-rows.ts'
import { STATE_OVERLAYS, STATE_PGSV_OVERLAYS } from '../../common/data/overlays-meta.ts'
import { STATES_TXT_COLOR_SHIFT_ROWS_113C } from '../../common/data/state-light-and-overlay-loop.ts'
import {
  DEFAULT_RED_TRANSFORM_113C,
  DEFAULT_REVIVE_TRANSFORM_113C,
  getRedTransformForAct113c,
  getReviveTransformForAct113c,
} from '../../common/formats/pl2.ts'
import { missileTransToDrawBlend, overlayTransToDrawBlend } from '../../common/gfx/draw-mode.ts'
import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import {
  CANONICAL_113C_MISSILES,
  getMissileTxtData,
  isMissilesDataHydrated,
  MISSILE_CLASS_ID_TO_KEY,
  onMissilesDataHydrated,
} from '../../common/skills/missiles-data.ts'
import type { StatListReaderLike } from '../../common/units/char-anim-speed.ts'
import { assertDir64, dir64FromPoints, dir64ToDcc } from '../../common/units/direction.ts'
import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { resolveUnitStateTransformFromStates113c } from '../../common/units/unit-transform-mode-113c.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import { colormapPaletteRow } from '../render/colormap-rows.ts'
import { evalMaulFeralRageCalc2_113c } from '../world/state-funcs-113c.ts'
import type {
  DrawableBlendMode,
  OverlayMeta,
  RenderableUnitInput,
  SceneEntityDrawable,
  SceneMissileDrawable,
  SceneOverlayDrawable,
  SceneUnitDrawable,
  StateColorShift,
} from './drawable-types.ts'

/**
 * `States.txt` `aura=1` states that render type-8 sequential cycling aura overlays
 * (`D2Client.dll 0x6FB1B52A..0x6FB1B539 -> 0x6FB18AE0`): overlays belonging to the SAME
 * `stateId` share active/phase, while distinct aura `stateId`s cycle sequentially one at a time.
 */
export const AURA_CYCLE_STATES_113C: ReadonlySet<number> = new Set([
  3, 4, 5, 8, 26, 28, 29, 32, 33, 34, 35, 36, 37, 40, 41, 42, 43,
  45, 46, 47, 48, 49, 50, 51, 147, 148, 149, 157,
])

/**
 * `D2Client.dll 0x6FB56180` (`IsUnitDrawUnder`) + `0x6FB2A94B..0x6FB2A967` (`dwFlags & 0x100000`):
 * Classifies entities that belong in Wall2's draw-under cell list `[cell+0x10]` (`0x6FB2A260`),
 * drawn ahead of standing units `[cell+0x18]` (`0x6FB2A500`) in the same cell.
 */
export function isUnitDrawUnder113c(d: SceneEntityDrawable): boolean {
  if (d.drawableKind === 'missile') {
    return Boolean(d.groundLayer) || (typeof d.flags === 'number' && (d.flags & 0x100000) !== 0)
  }
  if (d.drawableKind === 'overlay') {
    return Boolean(d.attachedDrawUnder)
  }
  if (typeof d.flags === 'number' && (d.flags & 0x100000) !== 0) {
    return true
  }
  if (d.unitKind === 'item') {
    return d.mode === undefined || d.mode === 3
  }
  if (d.unitKind === 'player') {
    return d.mode === 17 || d.isCorpse
  }
  if (d.unitKind === 'monster') {
    if (hasMonStats2Flag(d.classId, MONSTATS2_FLAGINDEX.UNFLATDEAD)) {
      return false
    }
    return d.mode === 12 || d.isCorpse
  }
  if (d.unitKind === 'object') {
    const rec = OBJECTS_TXT_113C[d.classId]
    if (!rec) return false
    if ((rec.drawUnder & 0x2) !== 0) return true
    if (d.mode === 2 && (rec.drawUnder & 0x1) !== 0) return true
    return false
  }
  return false
}

type MissileTxtEntry = NonNullable<ReturnType<typeof getMissileTxtData>>

/**
 * Missiles.txt `Trans` -> {@link DrawableBlendMode}.
 *
 * D2Client 0x6FB1CF32-0x6FB1CF4C remaps the column to a D2gfx eDrawMode (0/empty -> 5 NORMAL, 1 -> 3 additive
 * ONE/ONE, 2 -> 4 multiply ZERO/SRC_COLOR, D2MOO name BURN) before D2gfx #10041; see
 * {@link missileTransToDrawMode} and kb/render/d2gfx-draw-mode-113c.md.
 */
export function transToBlendMode(trans: number | undefined): DrawableBlendMode {
  return missileTransToDrawBlend(trans ?? 0)
}

/**
 * Overlay.txt `Trans` -> {@link DrawableBlendMode}.
 *
 * The column IS the D2gfx eDrawMode: D2Client 0x6FB1B11D `movzx ecx, byte [ebx+0x7C]` -> 0x6FB1B12E `push ecx` ->
 * D2gfx #10041 (same at 0x6FB1B2B2/0x6FB1B2D0). 0 trans25, 1 trans50, 2 trans75, 3 additive, 4 multiply ('burn'),
 * 5 normal (energyshield, fetishdeath1, durieldead_*), 6/7/>=8 normal (tentacleheadbloodripple = 8).
 */
export function overlayTransToBlendMode(trans: number): DrawableBlendMode {
  return overlayTransToDrawBlend(trans)
}

let artlessMissileDrawableFilter: ((missileKey: string) => boolean) | null = null

let artlessOverlayDrawableFilter: ((overlayToken: string) => boolean) | null = null

/**
 * Opt-in hook for replacement VFX providers: missiles whose Missiles.txt row has no sprite (`CelFile` 'null')
 * normally produce no drawable. A provider that binds its own effect to such a key (e.g. D2R `lightningbolt`)
 * installs a predicate so those missiles still emit a drawable with `celFile: 'null'` (never drawn by the
 * vanilla renderer). Pass `null` to restore the default 1.13c behaviour.
 */
export function setArtlessMissileDrawableFilter(filter: ((missileKey: string) => boolean) | null): void {
  artlessMissileDrawableFilter = filter
}

/**
 * Opt-in hook for replacement VFX providers: overlays whose Overlay.txt row has no sprite (`Filename` 'null',
 * e.g. `convictionfront`) normally produce no drawable. A provider that binds its own effect to such a token
 * installs a predicate so those overlays still emit a `SceneOverlayDrawable` (never drawn by the vanilla
 * renderer). Pass `null` to restore the default 1.13c behaviour.
 */
export function setArtlessOverlayDrawableFilter(filter: ((overlayToken: string) => boolean) | null): void {
  artlessOverlayDrawableFilter = filter
}

export function isArtlessOverlayDrawableAllowed(normToken: string | undefined): boolean {
  return (
    normToken !== undefined &&
    normToken.length > 0 &&
    artlessOverlayDrawableFilter !== null &&
    artlessOverlayDrawableFilter(normToken)
  )
}

export function isArtlessMissileDrawableAllowed(missileKey: string): boolean {
  return artlessMissileDrawableFilter !== null && artlessMissileDrawableFilter(missileKey)
}

/**
 * 1.13c `Missiles.txt` row id (D2GS missile unit classId) -> missile key, derived from
 * `CANONICAL_113C_MISSILES` (exactly the Missiles.txt rows).
 * Ids without art data are absent: callers must treat them as unknown, never substitute another missile.
 */
const missileIdToKeyBacking: Record<number, string> = {}
function rebuildMissileIdToKey(): void {
  for (const key of Object.keys(missileIdToKeyBacking)) {
    delete missileIdToKeyBacking[Number(key)]
  }
  for (const [key, m] of Object.entries(CANONICAL_113C_MISSILES)) {
    missileIdToKeyBacking[m.id] = key
  }
}
if (isMissilesDataHydrated()) {
  rebuildMissileIdToKey()
}
onMissilesDataHydrated(rebuildMissileIdToKey)
export const MISSILE_ID_TO_KEY: Readonly<Record<number, string>> = missileIdToKeyBacking

/**
 * Canonical 1.13c `Overlay.txt` / `States.txt` visual metadata for common combat/buff overlays.
 * State 1 (Freeze) and State 2 (Poison) only apply STATE_COLOR_SHIFTS and have NO overlays.
 * Overlay lights are not here: they are the overlay.bin row of the token (`overlayLightRow`).
 */
export const OVERLAY_METADATA: Readonly<Record<number, OverlayMeta>> = {
  3: { overlayId: 3, token: 'aura_resistfire', totalFrames: 20, yOffset: 0 },
  4: { overlayId: 4, token: 'aura_resistcold', totalFrames: 20, yOffset: 0 },
  5: { overlayId: 5, token: 'aura_resistlight', totalFrames: 20, yOffset: 0 },
  8: { overlayId: 8, token: 'aura_resistall_front', totalFrames: 20, yOffset: 0 },
  9: { overlayId: 9, token: 'curseamplifydamage', totalFrames: 24, yOffset: -60 },
  10: { overlayId: 10, token: 'frozenarmor', totalFrames: 24, yOffset: 0 },
  19: { overlayId: 19, token: 'curseweaken', totalFrames: 24, yOffset: -60 },
  20: { overlayId: 20, token: 'chillarmor', totalFrames: 24, yOffset: 0 },
  23: { overlayId: 23, token: 'cursedimvision', totalFrames: 24, yOffset: -60 },
  28: { overlayId: 28, token: 'convictionback', totalFrames: 21, yOffset: 0 },
  30: { overlayId: 30, token: 'energyshield', totalFrames: 8, yOffset: 0 },
  32: { overlayId: 32, token: 'battleorders', totalFrames: 20, yOffset: 0 },
  33: { overlayId: 33, token: 'aura_might_front', totalFrames: 15, yOffset: 0 },
  49: { overlayId: 49, token: 'fanaticismfront', totalFrames: 30, yOffset: -1 },
  51: { overlayId: 51, token: 'battlecommand', totalFrames: 20, yOffset: 0 },
  55: { overlayId: 55, token: 'curseironmaiden', totalFrames: 29, yOffset: -60 },
  56: { overlayId: 56, token: 'curseterror', totalFrames: 20, yOffset: -60 },
  57: { overlayId: 57, token: 'curseattract', totalFrames: 24, yOffset: -60 },
  58: { overlayId: 58, token: 'cursereversevampire', totalFrames: 24, yOffset: -60 },
  59: { overlayId: 59, token: 'curseconfuse', totalFrames: 24, yOffset: -60 },
  60: { overlayId: 60, token: 'cursedecrepify', totalFrames: 24, yOffset: -60 },
  61: { overlayId: 61, token: 'curselowerresist', totalFrames: 29, yOffset: -60 },
  88: { overlayId: 88, token: 'shiverarmor', totalFrames: 24, yOffset: 0 },
  134: { overlayId: 134, token: 'energyshield', totalFrames: 8, yOffset: 0 },
}

let activeStateColorshiftAct113c: 1 | 2 | 3 | 4 | 5 = 1

/**
 * Update the active act (`1..5`) for per-act `D2Win #10164` (`0x6F8EEE50`) state color shifts
 * (`actN/pal.pl2` `hueVariations[99]` Red and `hueVariations[72]` Revive).
 */
export function setActiveActForStateColorshifts113c(act: number): void {
  const clamped = Math.max(1, Math.min(5, Math.trunc(act || 1))) as 1 | 2 | 3 | 4 | 5
  activeStateColorshiftAct113c = clamped
}

export function getActiveActForStateColorshifts113c(): 1 | 2 | 3 | 4 | 5 {
  return activeStateColorshiftAct113c
}

/**
 * Maps `States.txt` `colorshift` (`1..128`) to its hardware palette row (`D2Win #10164` `0x6F8EEE50`:
 * `hueVariations[colorshift - 1]` from the currently loaded act's `pal.pl2`).
 */
export function resolveStateColorshiftPaletteRow113c(
  colorshift: number,
  act: number = activeStateColorshiftAct113c,
): number {
  switch (colorshift) {
    case 108:
      return 1 // hueVariations[107] (pre-baked in palette.bin row 1)
    case 104:
      return 2 // hueVariations[103] (pre-baked in palette.bin row 2)
    case 100:
      return colormapPaletteRow(
        act === 1 ? DEFAULT_RED_TRANSFORM_113C : getRedTransformForAct113c(act),
      ) // actN/pal.pl2 hueVariations[99]
    case 73:
      return colormapPaletteRow(
        act === 1 ? DEFAULT_REVIVE_TRANSFORM_113C : getReviveTransformForAct113c(act),
      ) // actN/pal.pl2 hueVariations[72]
    default:
      return 0
  }
}

export const STATE_COLOR_SHIFTS: Readonly<Record<number, StateColorShift>> = Object.freeze(
  Object.fromEntries(
    STATES_TXT_COLOR_SHIFT_ROWS_113C.map((row) => [
      row.stateId,
      {
        stateId: row.stateId,
        priority: row.colorpri,
        colorShift: row.colorshift,
        lightRgb: row.lightRgb,
        paletteRow: resolveStateColorshiftPaletteRow113c(row.colorshift),
      },
    ]),
  ),
)

const PLAYER_CLASS_TOKENS: readonly string[] = ['AM', 'SO', 'NE', 'PA', 'BA', 'DZ', 'AI']

/** States.txt `hide=1` states that suppress corpse rendering (`#1 freeze, #63 dopplezon, #99 redeemed, #104 corpse_nodraw, #107 shatter, #119 shadowwarrior, #154 recycled, #173 corpseexp, #184 uberminion`). */
export const CORPSE_HIDE_STATES_113C: ReadonlySet<number> = new Set([1, 63, 99, 104, 107, 119, 154, 173, 184])

/** States.txt `nooverlays=1` states (`#14 bonearmor, #117 maul, #120 feralrage, #151 cyclonearmor`). */
export const STATE_NOOVERLAYS_113C: ReadonlySet<number> = new Set([14, 117, 120, 151])

/** States.txt `bonearmor` (14): `nooverlays=1` (overlays owned by StateSetFunc[6] 0x6FB23230). */
export const STATE_BONEARMOR_NOOVERLAYS = 14

export function statesIterHasAny(states: Iterable<number> | undefined, stateSet: ReadonlySet<number>): boolean {
  if (states === undefined) return false
  for (const s of states) {
    if (stateSet.has(s)) return true
  }
  return false
}

function safeUnitStates(unit: RenderableUnitInput): RenderableUnitInput['states'] {
  return (unit as { readonly hasStates?: boolean | undefined }).hasStates === false
    ? unit.activeStates
    : (unit.states ?? unit.activeStates)
}

function safeUnitStats(unit: RenderableUnitInput): RenderableUnitInput['stats'] {
  return (unit as { readonly hasStats?: boolean | undefined }).hasStats === false ? undefined : unit.stats
}

export function resolveUnitToken(unit: RenderableUnitInput): string {
  const explicitToken = unit.token ?? unit.objectToken
  if (explicitToken && explicitToken.trim() !== '') {
    return explicitToken.trim()
  }
  if (unit.kind === 'player') {
    const tx = resolveUnitStateTransformFromStates113c(safeUnitStates(unit))
    if (tx !== undefined) {
      return tx.token.toUpperCase()
    }
    const token = PLAYER_CLASS_TOKENS[unit.classId]
    if (!token) throw new Error(`resolveUnitToken: unknown player class id ${unit.classId}`)
    return token
  }
  if (unit.kind === 'missile') {
    const key =
      unit.missileKey && CANONICAL_113C_MISSILES[unit.missileKey.toLowerCase()]
        ? unit.missileKey.toLowerCase()
        : (MISSILE_ID_TO_KEY[unit.classId] ?? MISSILE_CLASS_ID_TO_KEY[unit.classId])
    // Unknown missile ids keep an explicit unresolved token (like OBJ_/MON_) instead of borrowing another missile.
    return key ? getMissileTxtData(key).celFile : `MIS_${unit.classId}`
  }
  if (unit.kind === 'tile' || unit.kind === 'warp') {
    return `WRP_${unit.warpId ?? unit.classId}`
  }
  if (unit.kind === 'object') {
    return `OBJ_${unit.classId}`
  }
  if (unit.kind === 'item') {
    const code = unit.code || unit.itemCode || unit.name
    if (code && /^[a-z0-9]{3,4}$/i.test(code.trim())) {
      return code.trim().toLowerCase()
    }
    if (unit.itemCode && unit.itemCode.trim() !== '') {
      return unit.itemCode.trim().toLowerCase()
    }
    const mapped = (BAKED_UI_MANIFEST.itemClassIdToCode as Record<number, string | undefined> | undefined)?.[unit.classId]
    if (mapped) return mapped
    return `ITM_${unit.classId}`
  }
  if (unit.kind === 'monster') {
    const tx = resolveUnitStateTransformFromStates113c(safeUnitStates(unit))
    if (tx !== undefined) {
      return tx.token.toUpperCase()
    }
    if (
      unit.classId === 411 ||
      unit.classId === 412 ||
      unit.classId === 413 ||
      unit.classId === 415 ||
      unit.classId === 416
    ) {
      return '2T'
    }
    const monCode = MONSTATS_113C_ROWS[unit.classId]?.code?.trim()
    if (monCode) {
      return monCode.toUpperCase()
    }
    return `MON_${unit.classId}`
  }
  return `MON_${unit.classId}`
}

export function resolveMissileMetadata(
  classId: number,
  explicitToken?: string,
): { readonly key: string; readonly entry: MissileTxtEntry } | null {
  const tokenKey =
    explicitToken && explicitToken.trim() !== '' ? explicitToken.trim().toLowerCase() : undefined
  const key =
    tokenKey && CANONICAL_113C_MISSILES[tokenKey]
      ? tokenKey
      : (MISSILE_ID_TO_KEY[classId] ?? MISSILE_CLASS_ID_TO_KEY[classId])
  if (!key || !CANONICAL_113C_MISSILES[key]) return null
  return {
    key,
    entry: getMissileTxtData(key),
  }
}

export function computeMissileDir64(unit: RenderableUnitInput): number {
  if (unit.fixedDirection === true) {
    assertDir64(unit.direction ?? -1, `missile ${String(unit.id)} fixed direction`)
    return unit.direction as number
  }
  const fallbackDir64 =
    Number.isInteger(unit.direction) && (unit.direction ?? 0) >= 0 && (unit.direction ?? 0) < 64
      ? (unit.direction as number)
      : 0
  if (unit.vx !== undefined && unit.vy !== undefined && (Math.abs(unit.vx) > 1e-5 || Math.abs(unit.vy) > 1e-5)) {
    return dir64FromPoints(0, 0, unit.vx, unit.vy, fallbackDir64)
  }
  if (unit.targetX !== undefined && unit.targetY !== undefined) {
    return dir64FromPoints(unit.x, unit.y, unit.targetX, unit.targetY, fallbackDir64)
  }
  return fallbackDir64
}

export function computeMissileClipDirection(
  unit: RenderableUnitInput,
  numDirs: number,
): number {
  const validDirs = [1, 2, 4, 8, 16, 32, 64].includes(numDirs) ? numDirs : 16
  if (validDirs === 1) return 0
  if (unit.fixedDirection === true) {
    assertDir64(unit.direction ?? -1, `missile ${String(unit.id)} fixed direction`)
    return dir64ToDcc(unit.direction as number, validDirs)
  }
  const fallbackDir64 = Number.isInteger(unit.direction) && (unit.direction ?? 0) >= 0 && (unit.direction ?? 0) < 64
    ? (unit.direction as number)
    : 0
  if (unit.vx !== undefined && unit.vy !== undefined && (Math.abs(unit.vx) > 1e-5 || Math.abs(unit.vy) > 1e-5)) {
    const dir64 = dir64FromPoints(0, 0, unit.vx, unit.vy, fallbackDir64)
    return dir64ToDcc(dir64, validDirs)
  }
  if (unit.targetX !== undefined && unit.targetY !== undefined) {
    const dir64 = dir64FromPoints(unit.x, unit.y, unit.targetX, unit.targetY, fallbackDir64)
    return dir64ToDcc(dir64, validDirs)
  }
  if (Number.isInteger(unit.direction) && (unit.direction ?? 0) >= 0 && (unit.direction ?? 0) < 64) {
    return dir64ToDcc(unit.direction as number, validDirs)
  }
  return (((unit.direction ?? 0) % validDirs) + validDirs) % validDirs
}

/**
 * The dir64 facing of a player, monster, object or item. When `unit.direction` is provided by
 * the motion/world layer (`unit.direction !== undefined`), it is validated and passed through
 * directly so frame-by-frame turn transitions (`D2Common.#10603`) are never overwritten by the
 * destination angle. Only when `unit.direction === undefined` and `targetX`/`targetY` are given
 * does it fall back to `dir64FromPoints`.
 */
export function unitFacingDir64(
  unit: RenderableUnitInput,
  targetX: number | undefined,
  targetY: number | undefined,
  fromX = unit.x,
  fromY = unit.y,
): number {
  if (unit.direction !== undefined) {
    assertDir64(unit.direction, `unit ${String(unit.id)} direction`)
    return unit.direction
  }
  if (targetX === undefined || targetY === undefined) return 0
  return dir64FromPoints(fromX, fromY, targetX, targetY, 0)
}

/** Compiled overlay.bin rows by Overlay.txt name (the names are unique). */
export const OVERLAY_ROW_BY_NAME: ReadonlyMap<string, OverlayTxtRow> = new Map(
  OVERLAY_TXT_ROWS.map((row) => [row.name.trim().toLowerCase(), row] as const),
)

/** Overlay.txt row index (0-based) by lowercase Overlay.txt name. */
const OVERLAY_INDEX_BY_NAME: ReadonlyMap<string, number> = new Map(
  OVERLAY_TXT_ROWS.map((row, idx) => [row.name.trim().toLowerCase(), idx] as const),
)

const PROGRESSIVE_STATE_SKILL_IDS: Readonly<Record<number, number>> = {
  122: 254,
  123: 265,
  124: 280,
  125: 259,
  126: 274,
  127: 269,
}

function readKeyedNumber(bag: unknown, key: number | string): number | undefined {
  if (!bag || typeof bag !== 'object') return undefined
  if (bag instanceof Map) {
    const val = bag.get(key) ?? (typeof key === 'number' ? bag.get(String(key)) : undefined)
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined
  }
  if ('get' in bag && typeof (bag as { get: (k: unknown) => unknown }).get === 'function') {
    const val = (bag as { get: (k: unknown) => unknown }).get(key)
    if (typeof val === 'number' && Number.isFinite(val)) return val
  }
  const rec = bag as Record<string, unknown>
  const direct = rec[String(key)]
  return typeof direct === 'number' && Number.isFinite(direct) ? direct : undefined
}

function readStateStatListValue(unit: RenderableUnitInput, stateId: number, statId?: number): number | undefined {
  const raw = unit as unknown as Record<string, unknown>
  const unitStates = safeUnitStates(unit)
  const unitStats = safeUnitStats(unit)
  const stateStatsSources = [
    (unitStates as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(stateId),
    (unitStats as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(stateId),
    readKeyedNumber(raw.stateStats, stateId),
  ]
  for (const src of stateStatsSources) {
    if (typeof src === 'number' && Number.isFinite(src)) return src
    if (Array.isArray(src)) {
      for (const entry of src) {
        if (!entry || typeof entry !== 'object') continue
        const e = entry as { id?: number; statId?: number; stat?: number; param?: number; value?: number }
        const id = e.id ?? e.statId ?? e.stat
        if (statId !== undefined) {
          if (id !== statId) continue
          if ((e.param ?? 0) !== 0) continue
        }
        if (typeof e.param === 'number' && e.param > 0 && statId === undefined) {
          return e.param & 0x3f
        }
        if (typeof e.value === 'number' && Number.isFinite(e.value)) {
          return e.value
        }
      }
    } else if (src && typeof src === 'object') {
      if (statId !== undefined) {
        const v = readKeyedNumber(src, statId)
        if (v !== undefined) return v
      }
      const c = readKeyedNumber(src, 'charge') ?? readKeyedNumber(src, 'charges') ?? readKeyedNumber(src, 'progressive_charges')
      if (c !== undefined) return c
    }
  }
  return undefined
}

/**
 * Resolves the active overlay token(s) for `stateId` on `unit` per 1.13c `D2Client.dll` state setfuncs:
 * - `setfunc = 16` (`0x6FB22E40`, states `117` `maul` / `120` `feralrage`): picks 1 front (`wOverlay[0] + stage - 1`)
 *   and 1 back (`wOverlay[2] + stage - 1`) in `1..5` instead of all 4 `overlay1..4` endpoints simultaneously (#1071, #1072).
 * - `setfunc = 8` (`0x6FB23000`, state `151` `cyclonearmor`): picks 1 of `cyclonearmor1front..3front` by remaining
 *   absorb thirds (`STAT_BONEARMOR` 132 vs `STAT_BONEARMORMAX` 133) instead of all 3 layers (#1071).
 * - `setfunc = 1` (`0x6FB23410`, states `122..127` `progressive_*`): picks `pgsvoverlay + charges - 1` (`1..3`) (#1071).
 */
export function resolveStateOverlayTokens113c(
  unit: RenderableUnitInput,
  stateId: number,
): readonly string[] {
  const raw = unit as unknown as Record<string, unknown>

  // States 117 (maul) & 120 (feralrage): StateSetFunc[16] 0x6FB22E40 (stage 1..5 front + back)
  // Reads stat 169 (skill_frenzy), stat 350 (modifierlist_skill), stat 351 (modifierlist_level) from the
  // state's statlist, evaluates Skills[eSkill].calc2 (lvl/2 + 3), clamps BOTH nMax and nStack to range (=5),
  // computes nShown = trunc((nStack - 1) * range / nMax), and emits NO overlay when nMax <= 0 or nStack <= 0.
  if (stateId === 117 || stateId === 120) {
    const defaultSkillId = stateId === 117 ? 233 : 232
    const unitStates = safeUnitStates(unit)
    const unitStats = safeUnitStats(unit)
    const stateListFromStates = (unitStates as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(stateId)
    const stateListFromStats = (unitStats as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(stateId)
    const hasAttachedStateList =
      stateListFromStates !== undefined ||
      stateListFromStats !== undefined ||
      (unitStats as { hasStateStatList?: (id: number) => boolean } | undefined)?.hasStateStatList?.(stateId) === true

    const specificStage =
      stateId === 117
        ? (typeof raw.maulStage === 'number' ? raw.maulStage : undefined)
        : (typeof raw.feralRageStage === 'number' ? raw.feralRageStage : undefined)
    const specificCharges =
      stateId === 117
        ? (typeof raw.maulCharges === 'number' ? raw.maulCharges : undefined)
        : (typeof raw.feralRageCharges === 'number' ? raw.feralRageCharges : undefined)
    const stat169Stack = readStateStatListValue(unit, stateId, 169)
    const stat350Skill = readStateStatListValue(unit, stateId, 350)
    const stat351Level = readStateStatListValue(unit, stateId, 351)
    const syntheticCharges =
      typeof raw.charges === 'number'
        ? raw.charges
        : typeof raw.charge === 'number'
          ? raw.charge
          : (readKeyedNumber(raw.charges, stateId) ??
            readKeyedNumber(raw.charges, defaultSkillId) ??
            readKeyedNumber(raw.chargeCounts, stateId) ??
            readKeyedNumber(raw.chargeCounts, defaultSkillId) ??
            readKeyedNumber(raw.stateCharges, stateId))

    const baseTokens = STATE_OVERLAYS[stateId]
    if (!baseTokens || baseTokens.length < 3) return baseTokens ?? []
    const frontBaseIdx = OVERLAY_INDEX_BY_NAME.get(baseTokens[0]!.toLowerCase())
    const frontEndIdx = OVERLAY_INDEX_BY_NAME.get(baseTokens[1]!.toLowerCase())
    const backBaseIdx = OVERLAY_INDEX_BY_NAME.get(baseTokens[2]!.toLowerCase())
    const range =
      frontBaseIdx !== undefined && frontEndIdx !== undefined && frontEndIdx >= frontBaseIdx
        ? frontEndIdx - frontBaseIdx + 1
        : 5

    let nShown: number
    if (specificStage !== undefined) {
      if (specificStage <= 0) return []
      nShown = Math.min(range - 1, Math.floor(specificStage) - 1)
    } else {
      const rawStack = hasAttachedStateList
        ? (stat169Stack ?? 0)
        : (specificCharges ?? syntheticCharges)
      if (rawStack === undefined || rawStack <= 0) return []

      let rawMax: number
      if (hasAttachedStateList) {
        // D2Client 0x6FB22EA9..0x6FB22F06: when state statlist is attached, stat 350 (default 0 -> Skills[0] calc2=0)
        // governs nMax strictly; absent/0 stat 350 yields nMax = 0 -> [] (never invent fallback skill 233/232 or range 5).
        rawMax =
          stat350Skill !== undefined && stat350Skill > 0
            ? evalMaulFeralRageCalc2_113c(stat350Skill, stat351Level ?? 0)
            : 0
      } else {
        const unitMax =
          stateId === 117
            ? (typeof raw.maulMaxCharges === 'number' ? raw.maulMaxCharges : undefined)
            : (typeof raw.feralRageMaxCharges === 'number' ? raw.feralRageMaxCharges : undefined)
        rawMax = unitMax ?? range
      }
      if (rawMax <= 0) return []
      const clampedMax = Math.min(rawMax, range)
      const clampedStack = Math.min(Math.floor(rawStack), range)
      nShown = Math.trunc(((clampedStack - 1) * range) / clampedMax)
      if (nShown < 0 || nShown >= range) return []
    }

    const frontName =
      frontBaseIdx !== undefined
        ? OVERLAY_TXT_ROWS[frontBaseIdx + nShown]?.name.toLowerCase()
        : undefined
    const backName =
      backBaseIdx !== undefined
        ? OVERLAY_TXT_ROWS[backBaseIdx + nShown]?.name.toLowerCase()
        : undefined
    return [frontName ?? baseTokens[0]!, backName ?? baseTokens[2]!]
  }

  // State 151 (cyclonearmor): StateSetFunc[8] 0x6FB23000 (cumulative back+front layers by remaining absorb thirds)
  // Requires an attached state-151 statlist (`D2Common.#10871 !== NULL`); reads stats 132/133 (param 0) strictly from
  // state 151 (NEVER falling back to global unit.stats which may carry Bone Armor state 14 absorb).
  if (stateId === 151) {
    const stagePairs: ReadonlyArray<readonly [string, string]> = [
      ['cyclonearmor1back', 'cyclonearmor1front'],
      ['cyclonearmor2back', 'cyclonearmor2front'],
      ['cyclonearmor3back', 'cyclonearmor3front'],
    ]
    let idx: number
    if (typeof raw.cycloneArmorStage === 'number' && Number.isFinite(raw.cycloneArmorStage)) {
      idx = Math.min(2, Math.max(0, Math.floor(raw.cycloneArmorStage) - 1))
    } else if (
      typeof raw.cycloneArmorAbsorb === 'number' ||
      typeof raw.absorb === 'number' ||
      typeof raw.cycloneArmorMaxAbsorb === 'number' ||
      typeof raw.maxAbsorb === 'number'
    ) {
      const curAbsorb =
        (typeof raw.cycloneArmorAbsorb === 'number' ? raw.cycloneArmorAbsorb : undefined) ??
        (typeof raw.absorb === 'number' ? raw.absorb : 0)
      const maxAbsorb =
        (typeof raw.cycloneArmorMaxAbsorb === 'number' ? raw.cycloneArmorMaxAbsorb : undefined) ??
        (typeof raw.maxAbsorb === 'number' ? raw.maxAbsorb : 0)
      const third = Math.trunc(maxAbsorb / 3)
      idx = 2 - (curAbsorb < third ? 1 : 0) - (curAbsorb < third * 2 ? 1 : 0)
    } else {
      const unitStats = safeUnitStats(unit)
      const unitStates = safeUnitStates(unit)
      const statsHasStateApi =
        typeof (unitStats as { hasStateStatList?: unknown } | undefined)?.hasStateStatList === 'function' ||
        typeof (unitStats as { getStateStats?: unknown } | undefined)?.getStateStats === 'function'
      const statesHasStateApi =
        typeof (unitStates as { getStateStats?: unknown } | undefined)?.getStateStats === 'function'
      if (statsHasStateApi || statesHasStateApi) {
        const stateListFromStats = (unitStats as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(151)
        const stateListFromStates = (unitStates as { getStateStats?: (id: number) => unknown } | undefined)?.getStateStats?.(151)
        const hasState151List =
          (unitStats as { hasStateStatList?: (id: number) => boolean } | undefined)?.hasStateStatList?.(151) === true ||
          stateListFromStats !== undefined ||
          stateListFromStates !== undefined
        // 0x6FB23044: test edi, edi; je ret (no overlays when state 151 has no attached statlist).
        if (!hasState151List) return []
        const curAbsorb = readStateStatListValue(unit, 151, 132) ?? 0
        const maxAbsorb = readStateStatListValue(unit, 151, 133) ?? 0
        const third = Math.trunc(maxAbsorb / 3)
        idx = 2 - (curAbsorb < third ? 1 : 0) - (curAbsorb < third * 2 ? 1 : 0)
      } else {
        // Legacy test-only plain Map input without StatList API
        const curAbsorb = resolveUnitStat(unitStats, 132)
        const maxAbsorb = resolveUnitStat(unitStats, 133)
        if (curAbsorb === undefined && maxAbsorb === undefined) return []
        const cur = curAbsorb ?? 0
        const max = maxAbsorb ?? 0
        const third = Math.trunc(max / 3)
        idx = 2 - (cur < third ? 1 : 0) - (cur < third * 2 ? 1 : 0)
      }
    }
    const out: string[] = []
    for (let s = 0; s <= idx; s++) {
      const pair = stagePairs[s]!
      out.push(pair[0], pair[1])
    }
    return out
  }

  // States 122..127 (progressive_*): StateSetFunc[1] 0x6FB23410 (pgsvoverlay + nVal - 1)
  // ItemStatCost IDs are 318..323 (stateId + 196); emits NO overlay when !(1 <= nVal <= 3).
  const pgsvBase = STATE_PGSV_OVERLAYS[stateId]
  if (pgsvBase !== undefined) {
    const skillId = PROGRESSIVE_STATE_SKILL_IDS[stateId]
    const statId = stateId + 196 // 318..323 (progressive_damage..progressive_lightning)
    let chargeCount =
      typeof raw.charges === 'number'
        ? raw.charges
        : typeof raw.charge === 'number'
          ? raw.charge
          : (readKeyedNumber(raw.charges, stateId) ??
            (skillId !== undefined ? readKeyedNumber(raw.charges, skillId) : undefined) ??
            readKeyedNumber(raw.chargeCounts, stateId) ??
            (skillId !== undefined ? readKeyedNumber(raw.chargeCounts, skillId) : undefined) ??
            readKeyedNumber(raw.stateCharges, stateId) ??
            readStateStatListValue(unit, stateId, statId) ??
            resolveUnitStat(safeUnitStats(unit), statId))
    if (chargeCount === undefined && unit.overlays) {
      const prefix = pgsvBase.slice(0, -1).toLowerCase()
      for (const ov of unit.overlays) {
        const tok = ov.token?.toLowerCase() ?? ''
        if (tok.startsWith(prefix)) {
          const suffix = Number(tok.slice(prefix.length))
          if (suffix >= 1 && suffix <= 3) {
            chargeCount = suffix
          }
        }
      }
    }
    if (chargeCount === undefined) return []
    const stage = Math.floor(chargeCount)
    if (stage < 1 || stage > 3) return []
    const baseIdx = OVERLAY_INDEX_BY_NAME.get(pgsvBase.toLowerCase())
    if (baseIdx !== undefined) {
      const targetRow = OVERLAY_TXT_ROWS[baseIdx + stage - 1]
      if (targetRow) return [targetRow.name.toLowerCase()]
    }
    return [pgsvBase]
  }

  return STATE_OVERLAYS[stateId] ?? []
}

export function resolveUnitStat(
  stats: StatListReaderLike | ReadonlyMap<number, number> | Record<number, number> | undefined,
  statId: number,
): number | undefined {
  if (!stats) return undefined
  if ('get' in stats && typeof (stats as { get: (id: number) => number | undefined }).get === 'function') {
    return (stats as { get: (id: number) => number | undefined }).get(statId)
  }
  if (typeof stats === 'object' && statId in stats) {
    return (stats as Record<number, number>)[statId]
  }
  return undefined
}

/**
 * Meteor-family sub-missiles flown by `MISSMODE_CltDo09_MeteorCenter` (0x6FB68F00): `ClientSubMissile1/2` of
 * `meteorcenter` (101), `vampiremeteorcenter` and `royalstrikemeteorcenter` (same key set as the client stepper's
 * `isMeteor3D`, world-missile-stepper.ts).
 */
const METEOR_3D_TRAJECTORY_KEYS_113C: ReadonlySet<string> = new Set([
  'meteor',
  'meteortail',
  'vampiremeteor',
  'royalstrikemeteor',
  'royalstrikemeteortail',
])

/** `meteorcenter` CltParam3 (sliderate, 1/32 sub-tile per frame) and CltParam2 (fallrate, px per frame). */
const METEOR_SLIDE_RATE_113C = 15

const METEOR_FALL_RATE_113C = 25

/**
 * 1.13c path sub-tile of a Meteor-family sub-missile. CltDo09 spawns `meteor`/`meteortail` AT the target sub-tile
 * and gives them `UNIT_Set3DTrajectory(vx=+15, vz=-25, xOffset=-15*rem, zOffset=+25*rem)` (0x6FB77E30); the
 * offsets only move the screen projection (`D2Common_10132` 0x6FD9DB40), never the path position DrawGrid buckets
 * the unit by (kb/skills/missiles/d2client-meteor-cltdofunc-clthitfunc.md §3). The port stores the projected
 * position (`x = targetX - 15*rem/32`, `altitude = 25*rem`), so the path position is recovered as
 * `x + 15 * (altitude / 25) / 32`, snapped to the 1/32 sub-tile trajectory grid. `null` for every other missile
 * (path position = drawn position).
 */
export function meteor3dPathSubTile(
  missileKey: string,
  x: number,
  y: number,
  altitude: number,
): { readonly x: number; readonly y: number } | null {
  if (!METEOR_3D_TRAJECTORY_KEYS_113C.has(missileKey) || altitude <= 0) return null
  const rem = altitude / METEOR_FALL_RATE_113C
  return { x: Math.round((x + (METEOR_SLIDE_RATE_113C * rem) / 32) * 32) / 32, y }
}

/**
 * DrawGrid cell row (`cellX + cellY`) a scene entity is bucketed into by `DrawGrid_DrawAllCells` (0x6fb4ee90),
 * from its 1.13c path sub-tile. Shared by the entity sort below and the wall/entity interleave in world-renderer.
 */
export function sceneEntityCellDepth(d: SceneEntityDrawable): number {
  if (d.drawableKind === 'missile' && d.pathSubX !== undefined && d.pathSubY !== undefined) {
    return Math.floor(d.pathSubX / 5) + Math.floor(d.pathSubY / 5)
  }
  const sx = d.subX
  const sy = d.subY
  if (sx !== undefined && sy !== undefined) {
    return Math.floor(sx / 5) + Math.floor(sy / 5)
  }
  return Math.floor(d.sortY / 40)
}

function sceneEntityOverlayOrder(d: SceneEntityDrawable): number {
  return d.drawableKind === 'overlay' ? (d.preDraw ? 0 : 2) : 1
}

type DrawableWithCachedCellDepth = SceneEntityDrawable & { _cellDepth?: number | undefined }

export function compareSceneEntityDepth(a: SceneEntityDrawable, b: SceneEntityDrawable): number {
  const da = (a as DrawableWithCachedCellDepth)._cellDepth ?? sceneEntityCellDepth(a)
  const db = (b as DrawableWithCachedCellDepth)._cellDepth ?? sceneEntityCellDepth(b)
  return (
    da - db ||
    a.sortY - b.sortY ||
    sceneEntityOverlayOrder(a) - sceneEntityOverlayOrder(b) ||
    a.worldX - b.worldX
  )
}

/**
 * Partitions scene drawables into Pass 2.5 draw-under and Pass 3 standing lists,
 * precomputing `_cellDepth` once per drawable before sorting by {@link compareSceneEntityDepth}.
 */
export function partitionAndSortSceneDrawables(
  unitDrawables: readonly SceneUnitDrawable[],
  missileDrawables: readonly SceneMissileDrawable[],
  overlayDrawables: readonly SceneOverlayDrawable[],
): SceneEntityDrawable[] {
  const drawUnder: SceneEntityDrawable[] = []
  const standing: SceneEntityDrawable[] = []
  const pushList = (list: readonly SceneEntityDrawable[]): void => {
    for (let i = 0; i < list.length; i += 1) {
      const e = list[i]!
      ;(e as DrawableWithCachedCellDepth)._cellDepth = sceneEntityCellDepth(e)
      if (isUnitDrawUnder113c(e)) drawUnder.push(e)
      else standing.push(e)
    }
  }
  pushList(unitDrawables)
  pushList(missileDrawables)
  pushList(overlayDrawables)
  drawUnder.sort(compareSceneEntityDepth)
  standing.sort(compareSceneEntityDepth)
  const out: SceneEntityDrawable[] = new Array(drawUnder.length + standing.length)
  let outIdx = 0
  for (let i = 0; i < drawUnder.length; i += 1) out[outIdx++] = drawUnder[i]!
  for (let i = 0; i < standing.length; i += 1) out[outIdx++] = standing[i]!
  return out
}
