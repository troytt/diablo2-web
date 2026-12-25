/**
 * Diablo II v1.13c Footstep & Monster Neutral Sound Scheduler (`src/client/audio/footstep-113c.ts`).
 *
 * Implements:
 * - `0x6FAD3C00`: Per-frame unit footstep scheduler (`stepUnitFootstep113c`, `isMonsterFootstepMode113c`,
 *   `computeFootstepVolume113c`, `FsPrb` gating `FootstepLayer` only)
 * - `0x6FB395D0`: Circular frame distance helper (`footstepCircularDistance113c`, `isFootstepStepFrame113c`)
 * - `0x6FAD2FB0` & `0x6FAD26A0`: Terrain material (`SoundEnviron.txt` `Material1` / tile material `1..6`)
 *   and running (`+24`) footstep sound variant selector (`resolveFootstepSoundId113c`, `resolvePlayerFootstepSoundId113c`)
 * - `0x6FAD3905..0x6FAD3A20`: Per-frame monster Neutral sound eligibility & global/unit cooldown rules
 *   (`isMonsterNeutralSoundMode113c`)
 */

import { PLAYER_SOUND_TABLE_0x6FBA7694 } from './d2gs-play-sound-113c.ts'
import { resolveLevelSoundEnviron113c } from './sound-environ-113c.ts'
import { resolveEffectiveUnitGfx113c } from '../../common/units/unit-transform-mode-113c.ts'

/**
 * D2Client.dll 0x6FAD3050 jump table (`material - 2`, `0..4` -> `material 2..6`):
 * - `1` (Dirt)          -> `+0`
 * - `2` (Indoor Stone)  -> `+4`
 * - `3` (Outdoor Stone) -> `+8`
 * - `4` (Sand)          -> `+12` (`0x0c`)
 * - `5` (Snow)          -> `+16` (`0x10`, `0x6FAD305C -> 0x6FAD303A`)
 * - `6` (Wood)          -> `+20` (`0x14`, `0x6FAD3060 -> 0x6FAD3035`)
 */
export const FOOTSTEP_MATERIAL_OFFSET_113C: Readonly<Record<number, number>> = {
  1: 0,
  2: 4,
  3: 8,
  4: 12,
  5: 16,
  6: 20,
}

/**
 * D2Client.dll `0x6FAD1E80` (called from `0x6FAD26A0` `GetFootstepMaterial`):
 * Decodes DT1 floor tile `materialFlags` into footstep material `1..6` (0 = fallback to `SoundEnviron.material1`):
 * - `0x20` -> `1` (dirt)
 * - `0x08` -> `2` (indoor stone)
 * - `0x10` -> `3` (outdoor stone)
 * - `0x40` -> `4` (sand)
 * - `0x80` -> `6` (wood)
 * - `0x400` -> `5` (snow)
 */
export function decodeDt1TileFootstepMaterial0x6FAD1E80(materialFlags: number): number {
  const f = materialFlags >>> 0
  if ((f & 0x400) !== 0) return 5
  if ((f & 0x80) !== 0) return 6
  if ((f & 0x40) !== 0) return 4
  if ((f & 0x10) !== 0) return 3
  if ((f & 0x08) !== 0) return 2
  if ((f & 0x20) !== 0) return 1
  return 0
}

export interface SoundUnitIdentity113c {
  readonly unitType: 'player' | 'monster' | 'object' | 'missile' | 'item' | 'tile'
  readonly classId: number
  readonly mode: number
  readonly transformed: boolean
}

function remapPlayerModeToMonsterSoundMode113c(plrMode: number): number {
  switch (plrMode) {
    case 0:
      return 0 // DT
    case 1:
    case 5:
      return 1 // NU
    case 2:
    case 6:
      return 2 // WL
    case 3:
      return 15 // RN
    case 4:
      return 3 // GH
    case 7:
      return 4 // A1
    case 8:
      return 5 // A2
    case 9:
      return 6 // BL
    case 10:
      return 7 // SC
    case 17:
      return 12 // DD
    case 18:
      return 14 // SQ
    case 19:
      return 13 // KB
    default:
      return plrMode
  }
}

/**
 * `D2Client.dll 0x6FAD23D0` (`sGetSndUnitMode`), `0x6FAD2430` (`sGetSndUnitType`), `0x6FAD2490` (`sGetSndUnitClassId`):
 * Applies `D2Common.#10175` + `#10350` (`GetStateTransformGfx`, gated on `dwUnitType == 0` at `0x6FAD24C0`) so
 * shapeshifted players remap `(unitType, classId, mode)` via `states.bin` (`139 -> 430 wolf`, `140 -> 431 bear`,
 * `176 -> 135 vampire5`, `177 -> 212 bonefetish1`).
 */
export function resolveSndUnitIdentity113c(unit: {
  readonly unitType: 'player' | 'monster' | 'object' | 'missile' | 'item' | 'tile'
  readonly classId: number
  readonly mode: number
  readonly states?: { has(stateId: number): boolean } | undefined
}): SoundUnitIdentity113c {
  if (unit.unitType === 'player' && unit.states) {
    const eff = resolveEffectiveUnitGfx113c({
      unitType: 'player',
      classId: unit.classId,
      mode: unit.mode,
      states: unit.states,
    })
    if (eff.transformed && eff.unitType === 'monster') {
      return {
        unitType: 'monster',
        classId: eff.classId,
        mode: remapPlayerModeToMonsterSoundMode113c(unit.mode),
        transformed: true,
      }
    }
  }
  return {
    unitType: unit.unitType,
    classId: unit.classId,
    mode: unit.mode,
    transformed: false,
  }
}

/**
 * `D2Client.dll 0x6FAD3CF9..0x6FAD3D14` (`mul 0xAAAAAAAB; shr edx, 1` -> `floor(2 * stepTicks / 3)`):
 * Minimum debounce ticks between consecutive footsteps (skipped when `fsCnt <= 1`, or when `stepTicks` is non-finite/<= 0).
 */
export function computeFootstepDebounceTicks113c(stepTicks: number, fsCnt = 2): number {
  if (!Number.isFinite(stepTicks) || stepTicks <= 0 || fsCnt <= 1) return 0
  return Math.floor((Math.trunc(stepTicks) * 2) / 3)
}

/** D2Client.dll 0x6FAD3045: running footstep variant offset (`+0x18` = `+24`). */
export const FOOTSTEP_RUN_OFFSET_113C = 24

/**
 * D2Client.dll 0x6FAD26A0: resolves the effective footstep material (`1..6`) for a unit.
 * Uses the tile material (`1..6`) if present on the current/adjacent floor tile; otherwise falls back
 * to `SoundEnviron.txt` `Material1` (`+0x1c`) of the unit's current `areaId`.
 */
export function resolveFootstepMaterial113c(areaId: number, tileMaterial?: number): number {
  if (tileMaterial !== undefined && Number.isInteger(tileMaterial) && tileMaterial >= 1 && tileMaterial <= 6) {
    return tileMaterial
  }
  const env = resolveLevelSoundEnviron113c(areaId)
  if (env.material1 >= 1 && env.material1 <= 6) {
    return env.material1
  }
  return 1
}

/**
 * D2Client.dll 0x6FAD2FB0: resolves the terrain-material and walk/run adjusted footstep `Sounds.txt` ID
 * from a base dirt-walk footstep ID (`2720` light, `2768` medium, `2816` heavy).
 */
export function resolveFootstepSoundId113c(
  baseSoundId: number,
  areaId: number,
  running: boolean,
  tileMaterial?: number,
): number {
  if (baseSoundId <= 0) return 0
  const mat = resolveFootstepMaterial113c(areaId, tileMaterial)
  const matOffset = FOOTSTEP_MATERIAL_OFFSET_113C[mat] ?? 0
  const runOffset = running ? FOOTSTEP_RUN_OFFSET_113C : 0
  return baseSoundId + matOffset + runOffset
}

/**
 * D2Client.dll 0x6FAD2FB0 (player branch): resolves a player's footstep sound ID from
 * `PLAYER_SOUND_TABLE_0x6FBA7694[classId].taunt1` (`+0x28`), terrain material, and mode (`3` = run).
 */
export function resolvePlayerFootstepSoundId113c(
  classId: number,
  mode: number,
  areaId: number,
  tileMaterial?: number,
): number {
  const clsIdx = classId >= 0 && classId <= 6 ? classId : 0
  const baseSoundId = PLAYER_SOUND_TABLE_0x6FBA7694[clsIdx]?.taunt1 ?? 2720
  return resolveFootstepSoundId113c(baseSoundId, areaId, mode === 3, tileMaterial)
}

/**
 * D2Client.dll 0x6FAD3C1D..0x6FAD3C74: monster modes that run the footstep scheduler:
 * - `classId === 110` (`vulture1`, `0x6FAD3C61..0x6FAD3C6B`): ONLY `mode === 8` (`MONMODE_SKILL1`), excludes `2`/`15`!
 * - `classId === 15` (`foulcrow1`): `mode === 1` (`MONMODE_NEUTRAL`) in addition to `2`/`15`
 * - All other monsters: `2` (`MONMODE_WALK`) and `15` (`MONMODE_RUN`)
 */
export function isMonsterFootstepMode113c(classId: number, mode: number): boolean {
  if (classId === 110) return mode === 8
  if (mode === 2 || mode === 15) return true
  if (classId === 15 && mode === 1) return true
  return false
}

/**
 * D2Client.dll 0x6FACC150 -> 0x6FAD3C00: player modes that run the footstep scheduler
 * (`2` = `PLRMODE_WALK`, `3` = `PLRMODE_RUN`, `6` = `PLRMODE_TWALK`).
 */
export function isPlayerFootstepMode113c(mode: number): boolean {
  return mode === 2 || mode === 3 || mode === 6
}

/**
 * D2Client.dll 0x6FB395D0: circular distance between `frame` and `offset` modulo `stepLen`.
 * Uses bitwise AND (`x & (stepLen - 1)`, unsigned Euclidean wrap into `[0, stepLen - 1]`) when
 * `(stepLen & (stepLen - 1)) === 0` (`0x6FB395D1..0x6FB395E1`), and signed `idiv` remainder
 * (`0x6FB395E3..0x6FB395EB`) for non-power-of-2 `stepLen`.
 */
export function footstepCircularDistance113c(frame: number, offset: number, stepLen: number): number {
  const n = Math.trunc(stepLen) | 0
  if (n <= 0) return 0
  const a = Math.trunc(frame) | 0
  const b = Math.trunc(offset) | 0
  const mask = n - 1
  const remA = (n & mask) === 0 ? a & mask : a % n
  const remB = (n & mask) === 0 ? b & mask : b % n
  const diff = remB - remA
  const d1 = Math.abs(diff)
  const d2 = Math.abs(diff - n)
  const d3 = Math.abs(-diff - n)
  return Math.min(d1, d2, d3)
}

/**
 * D2Client.dll 0x6FAD3D26..0x6FAD3D62: returns `true` when `frame` is a strict local minimum
 * of circular distance to `fsOff` (mod `stepLen`) compared to `frame + speed` and `frame - speed`.
 */
export function isFootstepStepFrame113c(
  frame: number,
  speed: number,
  fsOff: number,
  stepLen: number,
): boolean {
  if (speed === 0 || stepLen <= 0) return false
  const d0 = footstepCircularDistance113c(frame, fsOff, stepLen)
  const dNext = footstepCircularDistance113c(frame + speed, fsOff, stepLen)
  if (d0 >= dNext) return false
  const dPrev = footstepCircularDistance113c(frame - speed, fsOff, stepLen)
  return d0 < dPrev
}

/**
 * D2Client.dll 0x6FAD3DA1..0x6FAD3DDD:
 * - Base volume is `255` (`0xff`) for the local player (`unit == [0x6fbcbbfc]`), `200` (`0xc8`) for all other units.
 * - When `elapsedTicks > floor(1.5 * stepTicks)`, attenuates volume by `trunc((vol * 160) / 255)`
 *   (first step after a pause is softer: `160` for local player, `125` for other units).
 */
export function computeFootstepVolume113c(
  isLocalPlayer: boolean,
  elapsedTicks: number,
  stepTicks: number,
): number {
  const baseVol = isLocalPlayer ? 255 : 200
  const halfThreeStepTicks = (Math.max(0, Math.trunc(stepTicks)) * 3) >>> 1
  if (elapsedTicks > halfThreeStepTicks) {
    return Math.trunc((baseVol * 160) / 255)
  }
  return baseVol
}

/**
 * D2Client.dll 0x6FAD3925..0x6FAD3953: monster modes eligible to emit `MonSounds.txt` `Neutral`:
 * - `1` (`MONMODE_NEUTRAL`), `2` (`MONMODE_WALK`), `15` (`MONMODE_RUN`)
 * - `8` (`MONMODE_SKILL1`) when `classId === 110` (`vulture1`)
 * - `11` (`MONMODE_SKILL4`) when `classId === 136` (`batdemon1`)
 */
export function isMonsterNeutralSoundMode113c(classId: number, mode: number): boolean {
  if (mode === 1 || mode === 2 || mode === 15) return true
  if (classId === 110 && mode === 8) return true
  if (classId === 136 && mode === 11) return true
  return false
}
