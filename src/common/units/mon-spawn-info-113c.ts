/**
 * Canonical Diablo II LoD v1.13c `MonStats.txt` spawn metadata read by `D2Common.#11086`
 * (`UNITS_GetSpawnedMonsterOrSkillSummonInfo`, `0x6FD6A3D0`).
 *
 * Includes every row whose `spawn` column is non-empty (52 rows):
 * - `spawnId`: `MonStats.txt` `hcIdx` of the `spawn` monster (`pMonStats+0x20`, `int16`)
 * - `spawnX`: signed X sub-tile offset (`pMonStats+0x22`, `int8`)
 * - `spawnY`: signed Y sub-tile offset (`pMonStats+0x23`, `int8`)
 * - `spawnMode`: initial `MonMode` index `0..15` (`pMonStats+0x24`, `int8`; `1` = `NU`, `8` = `S1`)
 */

export interface MonsterSpawnInfo113c {
  readonly spawnId: number
  readonly spawnX: number
  readonly spawnY: number
  readonly spawnMode: number
}

const RAW_MONSTER_SPAWN_INFO_113C: Record<number, MonsterSpawnInfo113c> = {
  68: { spawnId: 190, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot1 -> maggotegg1 (S1)
  69: { spawnId: 191, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot2 -> maggotegg2 (S1)
  70: { spawnId: 192, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot3 -> maggotegg3 (S1)
  71: { spawnId: 193, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot4 -> maggotegg4 (S1)
  72: { spawnId: 194, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot5 -> maggotegg5 (S1)
  190: { spawnId: 180, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg1 -> maggotbaby1 (S1)
  191: { spawnId: 181, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg2 -> maggotbaby2 (S1)
  192: { spawnId: 182, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg3 -> maggotbaby3 (S1)
  193: { spawnId: 183, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg4 -> maggotbaby4 (S1)
  194: { spawnId: 184, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg5 -> maggotbaby5 (S1)
  206: { spawnId: 15, spawnX: 0, spawnY: 3, spawnMode: 1 }, // crownest1 -> foulcrow1 (NU)
  207: { spawnId: 16, spawnX: 0, spawnY: 3, spawnMode: 1 }, // crownest2 -> foulcrow2 (NU)
  208: { spawnId: 17, spawnX: 0, spawnY: 3, spawnMode: 1 }, // crownest3 -> foulcrow3 (NU)
  209: { spawnId: 18, spawnX: 0, spawnY: 3, spawnMode: 1 }, // crownest4 -> foulcrow4 (NU)
  228: { spawnId: 96, spawnX: 0, spawnY: 2, spawnMode: 1 }, // sarcophagus -> mummy1 (NU)
  267: { spawnId: 6, spawnX: 0, spawnY: 0, spawnMode: 8 }, // bloodraven -> zombie2 (S1)
  284: { spawnId: 68, spawnX: 8, spawnY: 0, spawnMode: 8 }, // maggotqueen1 -> sandmaggot1 (S1)
  285: { spawnId: 69, spawnX: 8, spawnY: 0, spawnMode: 8 }, // maggotqueen2 -> sandmaggot2 (S1)
  286: { spawnId: 70, spawnX: 8, spawnY: 0, spawnMode: 8 }, // maggotqueen3 -> sandmaggot3 (S1)
  287: { spawnId: 71, spawnX: 8, spawnY: 0, spawnMode: 8 }, // maggotqueen4 -> sandmaggot4 (S1)
  288: { spawnId: 72, spawnX: 8, spawnY: 0, spawnMode: 8 }, // maggotqueen5 -> sandmaggot5 (S1)
  298: { spawnId: 301, spawnX: 0, spawnY: 0, spawnMode: 1 }, // vilemother1 -> vilechild1 (NU)
  299: { spawnId: 302, spawnX: 0, spawnY: 0, spawnMode: 1 }, // vilemother2 -> vilechild2 (NU)
  300: { spawnId: 303, spawnX: 0, spawnY: 0, spawnMode: 1 }, // vilemother3 -> vilechild3 (NU)
  321: { spawnId: 19, spawnX: 0, spawnY: 0, spawnMode: 1 }, // evilhole1 -> fallen1 (NU)
  322: { spawnId: 19, spawnX: 0, spawnY: 0, spawnMode: 1 }, // evilhole2 -> fallen1 (NU)
  323: { spawnId: 19, spawnX: 0, spawnY: 0, spawnMode: 1 }, // evilhole3 -> fallen1 (NU)
  324: { spawnId: 19, spawnX: 0, spawnY: 0, spawnMode: 1 }, // evilhole4 -> fallen1 (NU)
  325: { spawnId: 19, spawnX: 0, spawnY: 0, spawnMode: 1 }, // evilhole5 -> fallen1 (NU)
  334: { spawnId: 114, spawnX: -2, spawnY: -2, spawnMode: 1 }, // suckernest1 -> mosquito1 (NU)
  335: { spawnId: 115, spawnX: -2, spawnY: -2, spawnMode: 1 }, // suckernest2 -> mosquito2 (NU)
  336: { spawnId: 116, spawnX: -2, spawnY: -2, spawnMode: 1 }, // suckernest3 -> mosquito3 (NU)
  337: { spawnId: 117, spawnX: -2, spawnY: -2, spawnMode: 1 }, // suckernest4 -> mosquito4 (NU)
  484: { spawnId: 453, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner1 -> minion1 (NU)
  485: { spawnId: 454, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner2 -> minion2 (NU)
  486: { spawnId: 455, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner3 -> minion3 (NU)
  487: { spawnId: 456, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner4 -> minion4 (NU)
  488: { spawnId: 457, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner5 -> minion5 (NU)
  489: { spawnId: 458, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner6 -> minion6 (NU)
  490: { spawnId: 459, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner7 -> minion7 (NU)
  491: { spawnId: 460, spawnX: 0, spawnY: 3, spawnMode: 1 }, // minionspawner8 -> minion8 (NU)
  528: { spawnId: 492, spawnX: 2, spawnY: 5, spawnMode: 1 }, // evilhut -> imp1 (NU)
  537: { spawnId: 540, spawnX: 0, spawnY: 2, spawnMode: 1 }, // ancientstatue1 -> ancientbarb1 (NU)
  538: { spawnId: 541, spawnX: 0, spawnY: 2, spawnMode: 1 }, // ancientstatue2 -> ancientbarb2 (NU)
  539: { spawnId: 542, spawnX: 0, spawnY: 2, spawnMode: 1 }, // ancientstatue3 -> ancientbarb3 (NU)
  675: { spawnId: 677, spawnX: 0, spawnY: 0, spawnMode: 1 }, // vilemother4 -> vilechild4 (NU)
  676: { spawnId: 678, spawnX: 0, spawnY: 0, spawnMode: 1 }, // vilemother5 -> vilechild5 (NU)
  679: { spawnId: 681, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot6 -> maggotegg6 (S1)
  681: { spawnId: 680, spawnX: 0, spawnY: 0, spawnMode: 8 }, // maggotegg6 -> maggotbaby6 (S1)
  710: { spawnId: 687, spawnX: 0, spawnY: 3, spawnMode: 1 }, // demonspawner -> megademon5 (NU)
  711: { spawnId: 712, spawnX: 0, spawnY: 0, spawnMode: 1 }, // demonhole -> megademon6 (NU)
  716: { spawnId: 681, spawnX: 0, spawnY: 0, spawnMode: 8 }, // sandmaggot7 -> maggotegg6 (S1)
}

export const MONSTER_SPAWN_INFO_113C: Readonly<Record<number, MonsterSpawnInfo113c>> = Object.freeze(
  RAW_MONSTER_SPAWN_INFO_113C,
)

/**
 * Returns the `MonStats.txt` spawn row for monster `hcIdx`, or `undefined` when `spawn` is empty
 * (`D2Common.#11086` `0x6FD6A42E` returns `-1`).
 */
export function getMonsterSpawnInfo113c(hcIdx: number): MonsterSpawnInfo113c | undefined {
  if (!Number.isInteger(hcIdx) || hcIdx < 0) return undefined
  return Object.hasOwn(MONSTER_SPAWN_INFO_113C, hcIdx) ? MONSTER_SPAWN_INFO_113C[hcIdx] : undefined
}
