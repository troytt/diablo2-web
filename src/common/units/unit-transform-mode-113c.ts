/**
 * Canonical Diablo II v1.13c unit transform and effective animation mode resolution.
 *
 * Mirrors:
 * - `D2Common.dll #10175` (`0x6FD7F1B0`): active skill sequence mode (`[unit+0x40]`) when `[unit+0x30] != NULL`
 *   on player/monster units, else base animation mode (`[unit+0x10]`).
 * - `D2Common.dll #10350` (`0x6FDA01E0`, helper `0x6FD9F780`, tables `0x6FDE3088` & `0x6FDE30D8`):
 *   - `gfxtype == 1` (player -> monster): maps `PlrMode` via `0x6FDE3088` and loops on `MonStats2.dwModeFlags`
 *     (`mDT..mRN`) using the exact `0x6FD9F844` / `0x6FD9F85C` fallback chain.
 *   - `gfxtype == 2` (monster -> player): maps `MonMode` via `0x6FDE30D8`, with the Assassin (`gfxclass == 6`)
 *     special rule (`0x6FDA02EC..0x6FDA030A`): `MONMODE_ATTACK1 (4)` -> `PLRMODE_KICK (12, 'kk')`.
 * - `D2Client.dll 0x6FAB1AF0` (`GetEffectiveAnimMode`): checks transform flag `(unit+0xc8 >> 3) & 1`,
 *   resolving `#10175` and `#10350`.
 */

import {
  MONSTATS_TXT_RECORD_COUNT,
  MONSTER_PATH_DATA,
  MONSTER_PATH_DATA_STRIDE,
} from '../path/monster-path-data.ts'

/** `D2Common.dll 0x6FDE3088`: 20-entry `PlrMode` (0..19) -> `MonMode` (0..15) table. */
export const PLAYER_TO_MONSTER_MODE_113C: readonly number[] = Object.freeze([
  0, // 0: DT -> 0 (DT)
  1, // 1: NU -> 1 (NU)
  2, // 2: WL -> 2 (WL)
  15, // 3: RN -> 15 (RN)
  3, // 4: GH -> 3 (GH)
  1, // 5: TN -> 1 (NU)
  2, // 6: TW -> 2 (WL)
  4, // 7: A1 -> 4 (A1)
  5, // 8: A2 -> 5 (A2)
  6, // 9: BL -> 6 (BL)
  7, // 10: SC -> 7 (SC)
  4, // 11: TH -> 4 (A1)
  11, // 12: KK -> 11 (S4)
  8, // 13: S1 -> 8 (S1)
  9, // 14: S2 -> 9 (S2)
  10, // 15: S3 -> 10 (S3)
  11, // 16: S4 -> 11 (S4)
  12, // 17: DD -> 12 (DD)
  14, // 18: SQ -> 14 (XX/SQ)
  13, // 19: KB -> 13 (KB)
])

/** `D2Common.dll 0x6FDE30D8`: 16-entry `MonMode` (0..15) -> `PlrMode` (0..19) table. */
export const MONSTER_TO_PLAYER_MODE_113C: readonly number[] = Object.freeze([
  0, // 0: DT -> 0 (DT)
  1, // 1: NU -> 1 (NU)
  2, // 2: WL -> 2 (WL)
  4, // 3: GH -> 4 (GH)
  7, // 4: A1 -> 7 (A1)  (overridden to 12 'kk' when gfxclass == 6 Assassin)
  8, // 5: A2 -> 8 (A2)
  9, // 6: BL -> 9 (BL)
  10, // 7: SC -> 10 (SC)
  13, // 8: S1 -> 13 (S1)
  14, // 9: S2 -> 14 (S2)
  15, // 10: S3 -> 15 (S3)
  16, // 11: S4 -> 16 (S4)
  17, // 12: DD -> 17 (DD)
  19, // 13: KB -> 19 (KB)
  18, // 14: XX -> 18 (SQ)
  3, // 15: RN -> 3 (RN)
])

/** 1.13c `PlrMode.txt` tokens indexed by player mode (`0..19`). */
export const PLAYER_MODE_TOKENS_113C: readonly string[] = Object.freeze([
  'dt', 'nu', 'wl', 'rn', 'gh', 'tn', 'tw', 'a1', 'a2', 'bl',
  'sc', 'tp', 'kk', 's1', 's2', 's3', 's4', 'dd', 'sq', 'kb',
])

/** 1.13c `MonMode.txt` tokens indexed by monster mode (`0..15`). */
export const MONSTER_MODE_TOKENS_113C: readonly string[] = Object.freeze([
  'dt', 'nu', 'wl', 'gh', 'a1', 'a2', 'bl', 'sc',
  's1', 's2', 's3', 's4', 'dd', 'gh', 'xx', 'rn',
])

/** All 7 `States.txt` rows with non-zero `gfxtype` (1 = monster, 2 = player). */
export interface StateTransformGfx113c {
  readonly stateId: number
  readonly gfxType: 1 | 2
  readonly gfxClass: number
  readonly token: string
}

export const STATE_TRANSFORM_GFX_113C: readonly StateTransformGfx113c[] = Object.freeze([
  { stateId: 63, gfxType: 2, gfxClass: 0, token: 'am' }, // dopplezon
  { stateId: 93, gfxType: 2, gfxClass: 0, token: 'am' }, // valkyrie
  { stateId: 119, gfxType: 2, gfxClass: 6, token: 'ai' }, // shadowwarrior
  { stateId: 139, gfxType: 1, gfxClass: 430, token: '40' }, // wolf
  { stateId: 140, gfxType: 1, gfxClass: 431, token: 'tg' }, // bear
  { stateId: 176, gfxType: 1, gfxClass: 135, token: 'va' }, // monsterset (vampire)
  { stateId: 177, gfxType: 1, gfxClass: 212, token: 'fk' }, // delerium (bonefetish)
])

const MORPH_MONSTER_CLASS_BY_TOKEN_113C: Readonly<Record<string, number>> = Object.freeze({
  '40': 430, // wolf
  tg: 431, // bear
  va: 135, // vampire5
  fk: 212, // bonefetish1
})

/** Resolve a player-to-monster morph token (`40`/`tg`/`va`/`fk`) to its 1.13c MonStats hcIdx. */
export function resolveMorphMonsterClassId113c(token: string | undefined): number | undefined {
  if (!token) return undefined
  return MORPH_MONSTER_CLASS_BY_TOKEN_113C[token.trim().toLowerCase()]
}

/** Resolve a `States.txt` transform descriptor from a state set (matching `D2Common.#10350` scan order). */
export function resolveUnitStateTransform113c(
  hasState: (stateId: number) => boolean,
): StateTransformGfx113c | undefined {
  for (let i = 0; i < STATE_TRANSFORM_GFX_113C.length; i++) {
    const entry = STATE_TRANSFORM_GFX_113C[i]!
    if (hasState(entry.stateId)) {
      return entry
    }
  }
  return undefined
}

/** Return `MonStats2.dwModeFlags` (`mDT..mRN`, bits `0..15`) for `monClassId`, or `undefined` if OOB. */
export function getMonStats2ModeFlags113c(monClassId: number): number | undefined {
  if (!Number.isInteger(monClassId) || monClassId < 0 || monClassId >= MONSTATS_TXT_RECORD_COUNT) {
    return undefined
  }
  return MONSTER_PATH_DATA[monClassId * MONSTER_PATH_DATA_STRIDE + 12]!
}

/**
 * Single fallback step of `D2Common.dll 0x6FD9F780` (`0x6FD9F844` / `0x6FD9F85C`):
 * - `1` (`NU`) -> terminates (returns `1`)
 * - `5` (`A2`) -> `4` (`A1`)
 * - `6` (`BL`) -> `3` (`GH`)
 * - `7` (`SC`) -> `4` (`A1`)
 * - `9, 10, 11` (`S2..S4`) -> `8` (`S1`)
 * - `15` (`RN`) -> `2` (`WL`)
 * - all others (`0, 2, 3, 4, 8, 12, 13, 14`, OOB) -> `1` (`NU`)
 */
export function stepMonsterModeFallback113c(monMode: number): number {
  switch (monMode) {
    case 1:
      return 1
    case 5:
    case 7:
      return 4
    case 6:
      return 3
    case 9:
    case 10:
    case 11:
      return 8
    case 15:
      return 2
    default:
      return 1
  }
}

/**
 * `D2Common.dll 0x6FD9F780` (`PlayerToMonsterMode`):
 * Maps `plrMode` (`0..19`) through `0x6FDE3088` and applies the exact `MonStats2` mode-presence
 * fallback loop when `monClassId` (or optional `availableClipKeys`) is supplied.
 */
export function playerToMonsterMode113c(
  plrMode: number,
  monClassId?: number,
  availableClipKeys?: Readonly<Record<string, unknown>>,
): number {
  let monMode =
    Number.isInteger(plrMode) && plrMode >= 0 && plrMode < PLAYER_TO_MONSTER_MODE_113C.length
      ? PLAYER_TO_MONSTER_MODE_113C[plrMode]!
      : 1
  const modeFlags = monClassId !== undefined ? getMonStats2ModeFlags113c(monClassId) : undefined
  if (modeFlags === undefined && availableClipKeys === undefined) {
    return monMode
  }
  for (let guard = 0; guard < 16; guard++) {
    const hasFlag = modeFlags === undefined ? true : ((modeFlags >>> monMode) & 1) !== 0
    const clipTok = MONSTER_MODE_TOKENS_113C[monMode] ?? 'nu'
    const hasClip = availableClipKeys === undefined ? true : availableClipKeys[clipTok] !== undefined
    if (hasFlag && hasClip) {
      return monMode
    }
    if (monMode === 1) {
      return 1
    }
    monMode = stepMonsterModeFallback113c(monMode)
  }
  return 1
}

/**
 * `D2Common.dll 0x6FDA02EC..0x6FDA031D` (`MonsterToPlayerMode`):
 * Maps `monMode` (`0..15`) through `0x6FDE30D8`, with the Assassin (`playerClassId === 6`)
 * special override `MONMODE_ATTACK1 (4)` -> `PLRMODE_KICK (12, 'kk')`.
 */
export function monsterToPlayerMode113c(monMode: number, playerClassId?: number): number {
  if (playerClassId === 6 && monMode === 4) {
    return 12
  }
  return Number.isInteger(monMode) && monMode >= 0 && monMode < MONSTER_TO_PLAYER_MODE_113C.length
    ? MONSTER_TO_PLAYER_MODE_113C[monMode]!
    : 1
}

export type EffectiveUnitTypeName113c = 'player' | 'monster' | 'object' | 'missile' | 'item' | 'tile'

/** `UNIT_COUNT` (`6`): returned by `D2Client.dll 0x6FAB1A80` (`GetEffectiveUnitType`) when `pUnit == NULL`. */
export const UNIT_COUNT_113C = 6

const UNIT_TYPE_ID_BY_NAME_113C: Readonly<Record<EffectiveUnitTypeName113c, number>> = Object.freeze({
  player: 0,
  monster: 1,
  object: 2,
  missile: 3,
  item: 4,
  tile: 5,
})

const UNIT_TYPE_NAME_BY_ID_113C: readonly (EffectiveUnitTypeName113c | undefined)[] = Object.freeze([
  'player',
  'monster',
  'object',
  'missile',
  'item',
  'tile',
])

export type UnitStatesLike113c =
  | { has(stateId: number): boolean }
  | ReadonlySet<number>
  | readonly number[]
  | Iterable<number>
  | undefined

function transformStateBit113c(s: number): number {
  switch (s) {
    case 63: return 1
    case 93: return 2
    case 119: return 4
    case 139: return 8
    case 140: return 16
    case 176: return 32
    case 177: return 64
    default: return 0
  }
}

function firstTransformFromMask113c(mask: number): StateTransformGfx113c | undefined {
  if (mask === 0) return undefined
  for (let i = 0; i < STATE_TRANSFORM_GFX_113C.length; i += 1) {
    if ((mask & (1 << i)) !== 0) return STATE_TRANSFORM_GFX_113C[i]
  }
  return undefined
}

/** Zero-allocation `States.txt` transform lookup (preserves `#10350` scan order without closures). */
export function resolveUnitStateTransformFromStates113c(
  states: UnitStatesLike113c,
): StateTransformGfx113c | undefined {
  if (states === undefined) return undefined
  if (Array.isArray(states)) {
    const len = states.length
    if (len === 0) return undefined
    let mask = 0
    for (let i = 0; i < len; i += 1) mask |= transformStateBit113c(states[i]!)
    return firstTransformFromMask113c(mask)
  }
  if (states instanceof Set) {
    if (states.size === 0) return undefined
    for (let i = 0; i < STATE_TRANSFORM_GFX_113C.length; i += 1) {
      const entry = STATE_TRANSFORM_GFX_113C[i]!
      if (states.has(entry.stateId)) return entry
    }
    return undefined
  }
  if (typeof (states as { has?: unknown }).has === 'function') {
    const setLike = states as { readonly size?: number; has(stateId: number): boolean }
    if (setLike.size === 0) return undefined
    for (let i = 0; i < STATE_TRANSFORM_GFX_113C.length; i += 1) {
      const entry = STATE_TRANSFORM_GFX_113C[i]!
      if (setLike.has(entry.stateId)) return entry
    }
    return undefined
  }
  let mask = 0
  for (const s of states as Iterable<number>) mask |= transformStateBit113c(s)
  return firstTransformFromMask113c(mask)
}

/** Zero-allocation predicate returning true when `states` contains any `States.txt` transform state. */
export function hasUnitStateTransform113c(states: UnitStatesLike113c): boolean {
  return resolveUnitStateTransformFromStates113c(states) !== undefined
}

/** Build a lookup predicate for any client/scene state container (`StateSet`, `Set`, array, iterable). */
export function makeStatePredicate113c(states: UnitStatesLike113c): ((stateId: number) => boolean) | undefined {
  if (states === undefined) return undefined
  if (states instanceof Set) {
    return (st: number) => states.has(st)
  }
  if (typeof (states as { has?: unknown }).has === 'function') {
    const setLike = states as { has(stateId: number): boolean }
    return (st: number) => setLike.has(st)
  }
  if (Array.isArray(states)) {
    return (st: number) => states.includes(st)
  }
  return (st: number) => {
    for (const s of states as Iterable<number>) {
      if (s === st) return true
    }
    return false
  }
}

export interface EffectiveUnitGfxInput113c {
  readonly unitType: EffectiveUnitTypeName113c | number
  readonly classId: number
  readonly mode?: number | undefined
  readonly activeSeqMode?: number | undefined
  readonly states?: UnitStatesLike113c
  readonly hasState?: ((stateId: number) => boolean) | undefined
  readonly transform?: StateTransformGfx113c | undefined
}

export interface EffectiveUnitGfx113c {
  readonly unitType: EffectiveUnitTypeName113c
  readonly unitTypeId: number
  readonly classId: number
  readonly mode: number
  readonly transformed: boolean
  readonly transform?: StateTransformGfx113c | undefined
}

/**
 * Resolve `D2Client.dll 0x6FAB1AF0` (`GetEffectiveAnimMode`):
 * 1. Consults active skill sequence mode (`D2Common.#10175`, `[unit+0x40]`) when present on player/monster units.
 * 2. Applies `D2Common.#10350` transform mode remapping when `transform` is active.
 */
export function getEffectiveAnimMode113c(opts: {
  readonly unitType: EffectiveUnitTypeName113c
  readonly mode: number
  readonly activeSeqMode?: number | undefined
  readonly transform?: StateTransformGfx113c | undefined
}): { readonly unitType: EffectiveUnitTypeName113c; readonly mode: number; readonly gfxClass?: number | undefined } {
  const baseMode =
    (opts.unitType === 'player' || opts.unitType === 'monster') && opts.activeSeqMode !== undefined
      ? opts.activeSeqMode
      : opts.mode
  const tx = opts.transform
  if (!tx) {
    return { unitType: opts.unitType, mode: baseMode }
  }
  if (tx.gfxType === 1) {
    // Player -> Monster transform (0x6FDA0320..0x6FDA034B)
    const mapped =
      opts.unitType === 'player' ? playerToMonsterMode113c(baseMode, tx.gfxClass) : baseMode
    return { unitType: 'monster', mode: mapped, gfxClass: tx.gfxClass }
  }
  // Monster -> Player disguise (0x6FDA02CF..0x6FDA031D)
  const mapped =
    opts.unitType === 'monster' ? monsterToPlayerMode113c(baseMode, tx.gfxClass) : baseMode
  return { unitType: 'player', mode: mapped, gfxClass: tx.gfxClass }
}

/**
 * Unified v1.13c effective unit graphics resolver matching `D2Client.dll 0x6FAB1A80` (`GetEffectiveUnitType`),
 * `0x6FAB1AF0` (`GetEffectiveAnimMode`), `0x6FAB1B50` (`GetEffectiveClassId`), and `D2Common.#10175` + `#10350`
 * (`0x6FDA01E0`).
 *
 * Per `0x6FDA0240..0x6FDA024F`, state transforms apply only to `player` (`0`), `monster` (`1`), and
 * `missile` (`3`) units; `object`, `item`, and `tile` units pass through unchanged.
 */
export function resolveEffectiveUnitGfx113c(opts: EffectiveUnitGfxInput113c): EffectiveUnitGfx113c {
  const baseUnitType: EffectiveUnitTypeName113c =
    typeof opts.unitType === 'number'
      ? (UNIT_TYPE_NAME_BY_ID_113C[opts.unitType] ?? 'player')
      : opts.unitType
  const baseUnitTypeId =
    typeof opts.unitType === 'number' ? opts.unitType : UNIT_TYPE_ID_BY_NAME_113C[baseUnitType]
  const rawMode = opts.mode ?? 1
  const canTransform =
    baseUnitTypeId === 0 || baseUnitTypeId === 1 || baseUnitTypeId === 3
  let tx: StateTransformGfx113c | undefined
  if (canTransform) {
    if (opts.transform !== undefined) {
      tx = opts.transform
    } else if (opts.hasState !== undefined) {
      tx = resolveUnitStateTransform113c(opts.hasState)
    } else {
      tx = resolveUnitStateTransformFromStates113c(opts.states)
    }
  }
  if (tx === undefined) {
    const baseMode =
      (baseUnitType === 'player' || baseUnitType === 'monster') && opts.activeSeqMode !== undefined
        ? opts.activeSeqMode
        : rawMode
    return {
      unitType: baseUnitType,
      unitTypeId: baseUnitTypeId,
      classId: opts.classId,
      mode: baseMode,
      transformed: false,
    }
  }
  const anim = getEffectiveAnimMode113c({
    unitType: baseUnitType,
    mode: rawMode,
    activeSeqMode: opts.activeSeqMode,
    transform: tx,
  })
  return {
    unitType: anim.unitType,
    unitTypeId: UNIT_TYPE_ID_BY_NAME_113C[anim.unitType],
    classId: tx.gfxClass,
    mode: anim.mode,
    transformed: true,
    transform: tx,
  }
}

/**
 * `D2Client.dll 0x6FAB1A80` (`GetEffectiveUnitType`):
 * Returns `6` (`UNIT_COUNT_113C`) when `unit == null`; otherwise returns the effective numeric unit
 * type (`0` player, `1` monster, `2` object, `3` missile, `4` item, `5` tile) after `D2Common.#10350`.
 */
export function getEffectiveUnitType113c(unit: EffectiveUnitGfxInput113c | null | undefined): number {
  if (unit === null || unit === undefined) return UNIT_COUNT_113C
  return resolveEffectiveUnitGfx113c(unit).unitTypeId
}

/**
 * `D2Client.dll 0x6FAB1B50` (`GetEffectiveClassId`):
 * Returns `-1` when `unit == null`; otherwise returns the effective class/txtFileNo after `D2Common.#10350`.
 */
export function getEffectiveClassId113c(unit: EffectiveUnitGfxInput113c | null | undefined): number {
  if (unit === null || unit === undefined) return -1
  return resolveEffectiveUnitGfx113c(unit).classId
}
