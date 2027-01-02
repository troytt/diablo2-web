/**
 * Canonical Diablo II LoD v1.13c monster client-skill lookup tables extracted from MPQ binaries:
 * 1. `MonStats2.InfernoAnim` (`+0x109`, resolved via `MonStats.MonStatsEx` `+0x18`), read by
 *    `D2Client.dll 0x6FB06DA0` (called from `SkillCltDoFunc[56]` `0x6FB08B80`, `#193 DiabLight`).
 * 2. Component `0x0e` (`S7`) DCC frame `(offsetX, offsetY)` (`D2CMP #10002` / `#10069`), read by
 *    `D2Client.dll 0x6FB1A6B0` (called from `SkillCltDoFunc[74]` `0x6FB75050`, `#330 Imp Teleport`).
 *
 * Extracted from `Patch_D2.mpq` (`monstats.bin`, `monstats2.bin`) and `d2exp.mpq` (all 19 `S7` DCCs;
 * none overridden by `Patch_D2.mpq`).
 */

import { dir64ToDcc } from './character.ts'

const MONSTATS_RECORD_COUNT_113C = 734

/** Non-zero `MonStats2.InfernoAnim` (`+0x109`) values keyed by `MonStats.hcIdx` (36 rows). */
export const MONSTER_INFERNO_ANIM_113C: Readonly<Record<number, number>> = Object.freeze({
  243: 9,
  278: 11,
  279: 11,
  280: 11,
  281: 11,
  282: 11,
  333: 9,
  359: 11,
  360: 10,
  361: 10,
  362: 10,
  415: 9,
  492: 6,
  493: 6,
  494: 6,
  495: 6,
  496: 6,
  501: 9,
  502: 9,
  503: 9,
  504: 9,
  505: 9,
  544: 10,
  558: 10,
  570: 10,
  662: 11,
  663: 11,
  664: 11,
  686: 10,
  687: 10,
  688: 6,
  689: 6,
  705: 9,
  709: 10,
  712: 10,
  714: 6,
})

/**
 * Resolves `MonStats2.InfernoAnim` (`+0x109`) for `classId` (`D2Client 0x6FAB1260` + `0x6FB06DC2/0x6FB06DE3`).
 * Returns `undefined` when `classId` is outside `[0, 733]`; returns `0` when valid with no `InfernoAnim`.
 */
export function getMonsterInfernoAnim0x6FB06DA0(classId: number): number | undefined {
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTATS_RECORD_COUNT_113C) {
    return undefined
  }
  return Object.hasOwn(MONSTER_INFERNO_ANIM_113C, classId) ? MONSTER_INFERNO_ANIM_113C[classId] : 0
}

type S7Token113c = '64' | '65' | 'AC' | 'OX'

interface S7ModeConst113c {
  readonly dirs: number
  readonly fpd: number
  readonly x: number
  readonly y: number
}

interface S7ModeTable113c {
  readonly dirs: number
  readonly fpd: number
  readonly xy: readonly number[]
}

type S7ModeEntry113c = S7ModeConst113c | S7ModeTable113c

const MONSTER_S7_TOKEN_BY_CLASS_113C: Readonly<Record<number, S7Token113c>> = Object.freeze({
  435: 'AC', // barricadetower
  441: 'OX', // siegebeast1
  442: 'OX', // siegebeast2
  443: 'OX', // siegebeast3
  444: 'OX', // siegebeast4
  445: 'OX', // siegebeast5
  497: '65', // catapult1
  498: '64', // catapult2
  499: '64', // catapult3
})

const S7_DCC_OFFSETS_113C: Readonly<Record<S7Token113c, Readonly<Record<number, S7ModeEntry113c>>>> =
  Object.freeze({
    '64': Object.freeze({
      0: Object.freeze({ dirs: 1, fpd: 20, x: -115, y: -63 }),
      1: Object.freeze({ dirs: 1, fpd: 14, x: -115, y: -63 }),
      4: Object.freeze({ dirs: 1, fpd: 27, xy: Object.freeze([
        -115, -63, -114, -60, -113, -57, -113, -54, -112, -51, -111, -48, -112, -50, -113, -53, -114, -58, -115, -65, -116, -77, -116, -94, -113, -114, -98, -143, -16, -203, 34, -236, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ]) }),
      12: Object.freeze({ dirs: 1, fpd: 1, x: -115, y: -63 }),
    }),
    '65': Object.freeze({
      0: Object.freeze({ dirs: 1, fpd: 20, x: 92, y: -63 }),
      1: Object.freeze({ dirs: 1, fpd: 14, x: 92, y: -63 }),
      4: Object.freeze({ dirs: 1, fpd: 27, xy: Object.freeze([
        92, -63, 92, -60, 92, -57, 91, -54, 91, -51, 90, -48, 91, -50, 91, -53, 92, -58, 93, -66, 93, -78, 93, -94, 89, -114, 74, -143, 38, -155, -18, -133, -26, -128, -31, -124, -33, -122, -31, -124, -23, -130, -2, -144, 24, -153, 52, -154, 80, -134, 93, -74, 93, -71,
      ]) }),
      12: Object.freeze({ dirs: 1, fpd: 1, x: 92, y: -63 }),
    }),
    'AC': Object.freeze({
      0: Object.freeze({ dirs: 1, fpd: 11, x: 0, y: -75 }),
      1: Object.freeze({ dirs: 1, fpd: 1, x: 0, y: -75 }),
      3: Object.freeze({ dirs: 1, fpd: 6, x: 0, y: -75 }),
      12: Object.freeze({ dirs: 1, fpd: 1, x: 0, y: -75 }),
    }),
    'OX': Object.freeze({
      0: Object.freeze({ dirs: 8, fpd: 10, xy: Object.freeze([
        22, -110, 17, -111, 0, -109, -32, -91, -66, -51, -87, 3, -96, 7, -103, 10, -103, 10, -103, 10,
        15, -97, 10, -102, -6, -111, -28, -111, -48, -93, -59, -60, -64, -63, 0, 0, 0, 0, 0, 0,
        -24, -100, -19, -105, 0, -112, 28, -111, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        -16, -112, -11, -114, 4, -110, 30, -91, 56, -47, 74, 10, 83, 14, 90, 17, 90, 17, 90, 17,
        0, 0, 5, -114, 3, -109, -1, -87, -7, -38, -11, 25, -11, 31, -11, 36, -11, 36, -11, 36,
        27, -103, 19, -106, -4, -109, -43, -101, -79, -74, 0, 0, -110, -33, -117, -33, -117, -33, -117, -33,
        -7, -95, -6, -102, -4, -112, 0, -114, 0, 0, 0, 0, 6, -71, 0, 0, 0, 0, 0, 0,
        -28, -107, -20, -110, 3, -112, 41, -101, 79, -70, 102, -26, 112, -26, 119, -26, 119, -26, 119, -26,
      ]) }),
      1: Object.freeze({ dirs: 8, fpd: 10, xy: Object.freeze([
        11, -90, 11, -90, 11, -91, 11, -91, 11, -91, 11, -91, 11, -91, 12, -91, 11, -90, 11, -90,
        11, -81, 11, -81, 11, -82, 12, -82, 11, -82, 12, -82, 11, -82, 12, -82, 11, -81, 11, -81,
        -14, -81, -13, -82, -14, -82, -14, -82, -14, -82, -14, -82, -14, -82, -14, -82, -13, -82, -14, -81,
        -13, -90, -13, -90, -14, -90, -14, -91, -14, -91, -14, -91, -14, -91, -14, -91, -14, -90, -14, -90,
        -1, -92, -1, -92, -1, -92, -1, -93, -1, -93, -1, -93, -1, -93, -1, -92, -1, -92, -1, -92,
        17, -86, 16, -86, 17, -86, 17, -87, 17, -87, 17, -87, 17, -87, 17, -86, 17, -86, 17, -86,
        -1, -79, -1, -80, -1, -80, -1, -80, -1, -80, -1, -80, -1, -80, -1, -80, -1, -80, -1, -80,
        -19, -85, -18, -86, -19, -86, -19, -87, -19, -87, -19, -87, -18, -87, -19, -86, -19, -86, -19, -85,
      ]) }),
      2: Object.freeze({ dirs: 8, fpd: 8, xy: Object.freeze([
        6, -89, 7, -91, 10, -92, 12, -89, 13, -86, 12, -90, 10, -92, 8, -91,
        13, -80, 12, -82, 9, -83, 7, -80, 7, -77, 7, -81, 9, -83, 12, -82,
        -12, -78, -13, -81, -16, -83, -18, -82, -19, -80, -18, -83, -16, -83, -13, -81,
        -18, -87, -17, -90, -14, -92, -12, -91, -11, -89, -12, -91, -14, -92, -17, -90,
        -7, -90, -6, -92, -2, -94, 1, -92, 2, -89, 1, -92, -2, -94, -5, -92,
        15, -85, 15, -87, 15, -87, 15, -84, 15, -82, 15, -85, 15, -87, 15, -87,
        2, -77, 0, -80, -3, -81, -7, -79, -8, -77, -6, -80, -3, -81, 0, -79,
        -20, -82, -20, -85, -20, -88, -20, -87, -20, -85, -20, -87, -20, -88, -20, -85,
      ]) }),
      3: Object.freeze({ dirs: 8, fpd: 4, xy: Object.freeze([
        19, -88, 18, -88, 15, -88, 12, -88,
        17, -73, 16, -74, 14, -76, 12, -78,
        -26, -74, -24, -75, -21, -76, -18, -78,
        -21, -89, -20, -89, -18, -89, -16, -88,
        0, -91, -1, -91, -1, -91, -2, -90,
        26, -80, 25, -81, 22, -82, 18, -83,
        -5, -70, -5, -71, -4, -73, -3, -76,
        -31, -82, -30, -82, -27, -83, -23, -83,
      ]) }),
      4: Object.freeze({ dirs: 8, fpd: 9, xy: Object.freeze([
        10, -88, 12, -87, 11, -87, 3, -85, -5, -83, -4, -84, -1, -85, 3, -86, 7, -87,
        9, -79, 9, -78, 7, -78, 2, -82, -3, -84, -2, -84, 1, -83, 4, -81, 8, -80,
        -16, -79, -18, -79, -17, -80, -8, -82, -1, -84, -2, -83, -5, -82, -9, -81, -13, -80,
        -14, -88, -14, -89, -12, -88, -7, -86, -2, -83, -4, -83, -6, -84, -10, -86, -13, -87,
        -2, -90, 0, -90, 1, -89, -2, -86, -4, -83, -4, -84, -4, -85, -3, -87, -3, -89,
        15, -83, 16, -83, 14, -82, 4, -83, -4, -84, -3, -84, 1, -84, 6, -84, 12, -84,
        -4, -77, -5, -77, -6, -77, -4, -81, -1, -84, -1, -84, -2, -82, -2, -80, -3, -78,
        -20, -84, -21, -84, -19, -85, -10, -84, -1, -83, -3, -83, -7, -83, -12, -83, -17, -83,
      ]) }),
      5: Object.freeze({ dirs: 8, fpd: 9, xy: Object.freeze([
        14, -96, 21, -106, 22, -113, -6, -89, -11, -75, -8, -77, -4, -80, 1, -83, 6, -86,
        11, -85, 12, -93, 11, -101, -6, -91, -10, -81, -7, -81, -3, -80, 2, -80, 7, -79,
        -20, -87, -28, -96, -29, -105, 1, -91, 6, -80, 3, -80, -2, -80, -7, -80, -12, -79,
        -16, -97, -16, -109, -15, -117, 1, -89, 5, -74, 2, -77, -3, -80, -7, -83, -12, -86,
        0, -98, 4, -110, 6, -118, -3, -88, -4, -73, -4, -76, -3, -80, -3, -84, -3, -87,
        19, -90, 25, -99, 25, -106, -7, -90, -14, -78, -9, -79, -3, -80, 4, -82, 10, -83,
        -6, -84, -10, -92, -12, -100, -3, -91, -2, -82, -2, -81, -2, -80, -2, -79, -3, -78,
        -24, -92, -30, -104, -30, -112, 2, -90, 9, -77, 4, -79, -2, -80, -9, -81, -16, -83,
      ]) }),
      12: Object.freeze({ dirs: 8, fpd: 1, xy: Object.freeze([
        -106, 13,
        -70, -63,
        77, -59,
        88, 20,
        -13, 39,
        -119, -31,
        5, -72,
        117, -24,
      ]) }),
    }),
  })

/**
 * Resolves the component `0x0e` (`S7`) DCC frame offset `(offsetX, offsetY)` for a monster
 * (`D2Client 0x6FB1A6B0` -> `D2CMP #10002` / `#10069`).
 * Returns `undefined` when the monster has no `S7` component, the mode has no `S7` DCC,
 * or `frame` is outside `[0, fpd - 1]` (`D2CMP 0x6FE1D152`).
 */
export function getMonsterMountOffsetS70x6FB1A6B0(
  classId: number,
  mode: number,
  dir64: number,
  frame: number,
): { readonly x: number; readonly y: number } | undefined {
  if (!Number.isInteger(classId) || !Object.hasOwn(MONSTER_S7_TOKEN_BY_CLASS_113C, classId)) {
    return undefined
  }
  const tok = MONSTER_S7_TOKEN_BY_CLASS_113C[classId]
  if (tok === undefined) return undefined
  const modes = S7_DCC_OFFSETS_113C[tok]
  if (!Number.isInteger(mode) || !Object.hasOwn(modes, mode)) return undefined
  const entry = modes[mode]
  if (entry === undefined) return undefined
  const f = Math.trunc(frame)
  if (f < 0 || f >= entry.fpd) return undefined
  if (!('xy' in entry)) {
    return { x: entry.x, y: entry.y }
  }
  const dccDir = entry.dirs === 1 ? 0 : dir64ToDcc(dir64, entry.dirs)
  const idx = (dccDir * entry.fpd + f) * 2
  const x = entry.xy[idx]
  const y = entry.xy[idx + 1]
  if (x === undefined || y === undefined) return undefined
  return { x, y }
}
