/**
 * @file src/server-host/room-controls/monster-filter.ts
 * Authoritative 1.13c monster eligibility classifiers derived from all 734 rows of
 * `MONSTATS_113C_ROWS` (`MonStats.txt`). Protects town NPCs, mercenaries, summons,
 * quest scenery/doors, bosses, and stationary traps/spawners from accidental deletion or
 * cow conversion.
 */

import { MONSTATS_113C_ROWS } from '../../common/units/monstats-113c-data.ts'

/** Canonical Diablo II v1.13c Hell Bovine (`hellbovine`, code `EC`, baseW `hth`). */
export const HELL_BOVINE_CLASS_ID_113C = 391

/** Canonical Diablo II v1.13c Act IV Boss Diablo (`diablo`, code `DI`). */
export const DIABLO_CLASS_ID_113C = 243

/**
 * Quest-critical bosses whose `MonStats.txt` `boss` flag is `0` in 1.13c, so they must be
 * explicitly protected from class transformation (`fun_all_cows` / future polymorph).
 */
export const NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C: ReadonlySet<number> = new Set<number>([
  402, // smith (Act 1 Tools of the Trade)
  409, // hephasto (Act 4 Hellforge)
  540, // ancientbarb1 (Act 5 Rite of Passage)
  541, // ancientbarb2 (Act 5 Rite of Passage)
  542, // ancientbarb3 (Act 5 Rite of Passage)
])

/**
 * Stationary, trap, nest, spawner, and ambient AIs that should never be turned into mobile
 * Hell Bovines so map mechanics and quest triggers never soft-lock.
 */
export const STATIONARY_OR_TRAP_MONSTER_AIS_113C: ReadonlySet<string> = new Set<string>([
  'Idle',
  'Npc',
  'Critter',
  'GargoyleTrap',
  'Trap-Melee',
  'DesertTurret',
  'Catapult',
  'Sarcophagus',
  'Tentacle',
  'EvilHole',
  'MosquitoNest',
  'MinionSpawner',
  'FoulCrowNest',
  'MaggotEgg',
  'TrappedSoul',
])

/**
 * Returns `true` iff `classId` is an enabled, killable, hostile (align === 0) non-NPC,
 * non-town, countable monster in 1.13c `MonStats.txt`.
 *
 * Automatically excludes town NPCs, interactable units, ambient critters, destructible
 * scenery/doors (`boneprison1..4`, `window1..2`, `trappedsoul1..2`, `barricadedoor1..2`,
 * `prisondoor`, `barricadewall1..2`), mercenaries, summons, and Act 5 Barbarian POWs.
 */
export function isHostileKillableClass113c(classId: number): boolean {
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTATS_113C_ROWS.length) {
    return false
  }
  const row = MONSTATS_113C_ROWS[classId]
  if (row === undefined) return false
  if (!row.enabled || !row.killable) return false
  if (row.npc || row.interact || row.inTown || row.neverCount) return false
  if (row.align !== 0) return false
  return true
}

/**
 * Returns `true` iff `classId` is eligible to be transformed into `targetClassId` by
 * swarm-morph controls (`fun_all_cows`, `fun_polymorph`, `fun_all_diablos`), covering
 * both existing live monsters and newly spawned monsters.
 *
 * Excludes everything excluded by `isHostileKillableClass113c`, plus:
 * - Already the requested `targetClassId`
 * - Act bosses (`row.boss`) and Prime Evils (`row.primeevil`)
 * - Non-boss quest bosses (`smith`, `hephasto`, `ancientbarb1..3`)
 * - Stationary traps, catapults, nests, tentacles, spawners, and ambient critters
 */
export function isPolymorphConvertibleClass113c(classId: number, targetClassId: number): boolean {
  if (classId === targetClassId) return false
  if (!isHostileKillableClass113c(classId)) return false
  const row = MONSTATS_113C_ROWS[classId]!
  if (row.boss || row.primeevil) return false
  if (NON_CONVERTIBLE_QUEST_BOSS_CLASS_IDS_113C.has(classId)) return false
  if (STATIONARY_OR_TRAP_MONSTER_AIS_113C.has(row.ai)) return false
  return true
}

/**
 * Returns `true` iff `classId` is eligible to be transformed into a Hell Bovine (`391`)
 * by `fun_all_cows` (both existing live monsters and newly spawned monsters).
 */
export function isCowConvertibleClass113c(classId: number): boolean {
  return isPolymorphConvertibleClass113c(classId, HELL_BOVINE_CLASS_ID_113C)
}

/**
 * Returns `true` iff `classId` is eligible to be transformed into Diablo (`243`)
 * by `fun_all_diablos` (both existing live monsters and newly spawned monsters).
 */
export function isDiabloConvertibleClass113c(classId: number): boolean {
  return isPolymorphConvertibleClass113c(classId, DIABLO_CLASS_ID_113C)
}
