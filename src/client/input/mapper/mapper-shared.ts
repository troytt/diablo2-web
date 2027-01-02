/** Shared constants and pure targeting helpers for `CommandMapper` companion modules. */

import { SKILL_INPUT_FLAGS_113C } from '../../../common/data/input-tables-113c.ts'
import { OBJECTS_TXT_113C } from '../../../common/world/objects-txt-113c.ts'
import { UNIT_TYPE_TO_ID, type UnitRef } from '../../../netproto/index.ts'
import type { InteractableCandidateKind } from '../../ui/touch-controls.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import {
  skillHasTargetItem113c,
  TARGET_ALLY_SKILL_IDS_113C,
  TARGET_CORPSE_SKILL_IDS_113C,
  TARGET_PET_OR_ALLY_SKILL_IDS_113C,
  TARGET_PET_SKILL_IDS_113C,
} from '../click-rules-113c.ts'

export const CORPSE_TARGET_SKILL_IDS = new Set<number>(TARGET_CORPSE_SKILL_IDS_113C)

/**
 * `Skills.txt SearchEnemyNear=1` living-target player skills (`D2Client.dll 0x6FB01650`, radius `9` subtiles):
 * - #86 Attract, #88 Bone Prison, #121 Fist of the Heavens, #137 Taunt, #253 Psychic Hammer, #275 Dragon Flight.
 */
export const SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C: ReadonlySet<number> = new Set<number>([
  86, 88, 121, 137, 253, 275,
])

/**
 * `D2Client.dll 0x6FB01230` / `0x6FB012E0`: returns `true` when `door` is a closed (`mode === 0`)
 * `Objects.txt IsDoor != 0` object strictly separating `(playerX, playerY)` and `(other.x, other.y)`
 * along the Y axis (`Orientation === 1`) or X axis (`Orientation !== 1`).
 */
export function isClosedDoorSeparatingPlayerAndUnit113c(
  door: ClientUnit,
  other: ClientUnit,
  playerX: number,
  playerY: number,
): boolean {
  if (door.unitType !== 'object' || door.mode !== 0) return false
  const rec = OBJECTS_TXT_113C[door.classId]
  if (!rec || rec.isDoor === 0) return false
  if (rec.orientation === 1) {
    return (other.y > door.y && door.y > playerY) || (other.y < door.y && door.y < playerY)
  }
  return (other.x > door.x && door.x > playerX) || (other.x < door.x && door.x < playerX)
}

export const TARGET_PET_SKILL_IDS = new Set<number>(TARGET_PET_SKILL_IDS_113C)

export const TARGET_ALLY_SKILL_IDS = new Set<number>(TARGET_ALLY_SKILL_IDS_113C)

export const ALLY_OR_PET_TARGET_SKILL_IDS = new Set<number>(TARGET_PET_OR_ALLY_SKILL_IDS_113C)

export function canRightSkillTargetObjectOrItem(skillId: number): boolean {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId >= SKILL_INPUT_FLAGS_113C.length) {
    return false
  }
  return skillHasTargetItem113c(skillId)
}

/**
 * Returns true if `classId` (`MonStats.txt` `hcIdx`) is a player summon, pet, or trap:
 * - `289..292`: Clay, Blood, Iron, Fire Golem
 * - `351..353`: Hydra heads
 * - `356..357`: Decoy (Dopplezon), Valkyrie
 * - `363..364`: Necromancer Skeleton, Skeletal Mage
 * - `410..418`: Assassin Traps (`410..416`, including `wakeofdestruction` 410, `bladecreeper` 413) & Shadow Warrior/Master (`417..418`)
 * - `419..428`: Druid Raven, Spirit Wolf, Dire Wolf, Spirits, Vines, Grizzly
 */
export function isPlayerSummonClassId(classId: number): boolean {
  return (
    (classId >= 289 && classId <= 292) ||
    classId === 344 ||
    (classId >= 351 && classId <= 353) ||
    (classId >= 356 && classId <= 357) ||
    (classId >= 363 && classId <= 364) ||
    (classId >= 410 && classId <= 428)
  )
}

/**
 * Single source of truth for skill-hotkey keys *bindable* from the skill popup
 * (vanilla 1.13c: F1..F8 / SKILL9..SKILL16 `0x6faed300`..`0x6faed6d0`). Widen this regex
 * (and only this regex) to support more bindable keys — hotkey *execution* follows the
 * binding maps, not this regex, so already-bound keys keep working regardless of range changes.
 */
export const SKILL_HOTKEY_KEY_RE_113C = /^(?:F[1-8]|SKILL(?:9|1[0-6]))$/i

/** Touch `identifier`s are shifted by this offset so they never collide with the mouse pointer id. */
export const TOUCH_POINTER_ID_OFFSET = 1000

/** Joystick hold loop: re-issue a forward `Move` at least this often while the stick is held (#1966). */
export const TOUCH_JOYSTICK_REPEAT_MS = 45

/** Skill wheel press-and-hold repeat cadence (#1967). */
export const TOUCH_SKILL_REPEAT_MS = 200

/** Drag distance that converts a held skill wheel press into directional vector aiming (#1967). */
export const TOUCH_VECTOR_AIM_DRAG_PX = 18

/** Per-item cooldown for walk-over auto-pickup (#1967). */
export const TOUCH_AUTO_PICKUP_COOLDOWN_MS = 500

/** Stationary hold duration on a satellite skill slot (`arcIndex = 0..4`) that opens the Wheel Skill Picker Popup. */
export const TOUCH_SATELLITE_LONG_PRESS_MS = 400

export const D2_ITEM_QUALITY_NAMES: Readonly<Record<number, string>> = {
  1: 'low',
  2: 'normal',
  3: 'superior',
  4: 'magic',
  5: 'set',
  6: 'rare',
  7: 'unique',
  8: 'crafted',
}

export const TOUCH_KIND_TO_UNIT_TYPE: Readonly<Record<InteractableCandidateKind, ClientUnit['unitType']>> = {
  item: 'item',
  npc: 'monster',
  object: 'object',
  warp: 'tile',
}

export function unitToRef(unit: ClientUnit): UnitRef {
  return {
    unitType: UNIT_TYPE_TO_ID[unit.unitType],
    id: unit.id,
  }
}
