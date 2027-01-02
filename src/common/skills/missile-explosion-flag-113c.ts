/**
 * v1.13c `Missiles.txt` rows whose `Explosion` column is non-zero (`1`, or `2` on row `82` `fireexplosion`;
 * compiled `missiles.bin` flag dword `+0x04` bit 1, the flag the client unit filter `D2Client.dll 0x6FB51620`
 * tests at 0x6FB516F1..0x6FB5170B before accepting a missile unit).
 * 132 of the 684 rows carry it.
 */
export const MISSILE_EXPLOSION_IDS_113C: ReadonlySet<number> = new Set([
  18, 19, 20, 21, 29, 30, 33, 34, 42, 51, 52, 53, 54, 81, 82, 83, 84, 88, 89, 97, 103, 111, 112, 113, 115, 116,
  117, 134, 151, 152, 153, 154, 163, 164, 165, 173, 174, 191, 204, 216, 233, 250, 251, 253, 254, 256, 257,
  263, 265, 284, 291, 293, 294, 295, 296, 297, 298, 299, 302, 303, 304, 305, 306, 307, 311, 312, 313, 314,
  315, 316, 317, 318, 319, 342, 354, 359, 360, 361, 362, 368, 369, 373, 374, 375, 376, 377, 378, 380, 385,
  386, 388, 405, 407, 409, 412, 414, 416, 417, 419, 422, 426, 427, 428, 430, 435, 442, 445, 454, 466, 467,
  468, 481, 482, 496, 501, 519, 522, 529, 533, 541, 542, 551, 556, 560, 566, 576, 578, 579, 587, 588, 671,
  672,
])

/** `Missiles.txt` `Explosion` of row `missileId`; `undefined` when the id is outside the table (`0x6FAB1580`). */
export function missileExplosionFlag113c(missileId: number): boolean | undefined {
  if (!Number.isInteger(missileId) || missileId < 0 || missileId >= MISSILES_TXT_ROW_COUNT_113C) return undefined
  return MISSILE_EXPLOSION_IDS_113C.has(missileId)
}

/** Row count of v1.13c `Missiles.txt` (`[sgptDataTables + 0xB6C]`). */
export const MISSILES_TXT_ROW_COUNT_113C = 684
