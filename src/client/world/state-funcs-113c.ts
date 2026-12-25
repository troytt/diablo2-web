/**
 * Diablo II v1.13c Client State Set / Remove / Event / Allegiance / Transform Handlers (`src/client/world/state-funcs-113c.ts`).
 *
 * Implements the authoritative D2Client.dll state callback tables and core helpers:
 * - `0x6FB23760` `STATES_ClientSetState`: `notondead` fast-path, `noclear` statlist clear, `onsound`,
 *   unconditional `AddStateOverlays` (`0x6FB22C80`), dead-unit `hide` flag enforcement, `transform` refresh (`0x6FB234D0`).
 * - `0x6FB22530` `STATES_RunStateSetFunc`: `notondead` guard, unified `statesSetFuncTable` (`0x6FB92678`, 19 slots),
 *   and `States.txt` `cltevent` registration (`0x6FB50840`) carrying stat 350 (`modifierlist_skill`) / stat 351 (`modifierlist_level`).
 * - `0x6FB220B0` `STATES_RunStateRemFunc`: unified `statesRemFuncTable` (`0x6FB926F8`, 12 slots) invoked strictly BEFORE
 *   `ClearState` (`0x6FB23630`), plus `cltevent` node unlinking (`0x6FAD1440`).
 * - `0x6FB22610` `STATES_ApplyStateStat` -> `0x6FB559E0` (`UpdateMonsterAllegiance`) & `D2Common.#10819` (`UpdateAnimRate`).
 * - `0x6FAFC500` `SpawnBloodParticles`: exact `MonStats2.Bleed` (`0/1/2`), `stat 140` (`item_extrablood`), and 8-direction
 *   walkable offset table (`0x6FB85FFC` / `0x6FB85FDC`) spawning `blood1..bigblood2` (`#18..#21`).
 * - `0x6FB24210` `CltEventFunc[1]` (`chillingarmor` `hitbymissile`): consumes registered state-20 client event (stat 350/351),
 *   verifies `SUNIT_GetOwner`, `AreUnitsHostile` (`0x6FB562A0`), and `MissilesTxt.ReturnFire`.
 */

import { unitTypeFromId, type ItemStat } from '../../netproto/index.ts'
import { OVERLAY_TXT_ROWS } from '../render/overlay-txt-rows.ts'
import { SEED_RollLimitedRandomNumber } from '../../common/rng/d2-rng.ts'
import { SKILL_CLIENT_ROWS_113C, type SkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import { STATE_OVERLAY_ROW_BY_ID_113C } from './state-cast-overlay-113c.ts'
import {
  clearBoneArmorOverlays113c,
  clearCycloneArmorOverlays113c,
  removeOverlayVariants0x6FB227F0,
  STATE_BONEARMOR,
  syncBoneArmorOverlays113c,
  syncCycloneArmorOverlays113c,
} from './bone-armor-overlays-113c.ts'
import { statePrgSoundStartRequest113c, statePrgSoundStopRequest113c } from './state-prgsound-113c.ts'
import type { ClientUnit, ClientUnitEventNode } from './client-unit.ts'
import type { ClientWorldInternal } from './world-skill-state-tables.ts'

/** Total v1.13c `States.txt` row count (`sgptDataTables+0xC4`). */
export const STATES_TXT_COUNT_113C = 185

/** `States.txt` `notondead` (+0x14 bit 0x80): rows 172 (`restinpeace`), 173 (`corpseexp`). */
export const STATE_NOTONDEAD_113C: ReadonlySet<number> = new Set([172, 173])

/** `States.txt` `transform` (+0x10 bit 0x08): rows 63, 93, 101, 119, 139, 140, 176, 177. */
export const STATE_TRANSFORM_113C: ReadonlySet<number> = new Set([63, 93, 101, 119, 139, 140, 176, 177])

/** `States.txt` `hide=1` rows: 1, 63, 99, 104, 107, 119, 154, 173, 184. */
export const STATE_HIDE_113C: ReadonlySet<number> = new Set([1, 63, 99, 104, 107, 119, 154, 173, 184])

/** `ItemStatCost.txt` `UpdateAnimRate` (+0x05 bit 0x02): stats 67 (`velocitypercent`), 68 (`attackrate`), 69 (`other_animrate`). */
export const UPDATE_ANIM_RATE_STATS_113C: ReadonlySet<number> = new Set([67, 68, 69])

/** `States.txt` `setfunc` (`+0x1A`) -> slot in `statesSetFuncTable` (`0x6FB92678`). */
export const STATE_SET_FUNC_SLOT_113C: Readonly<Record<number, number>> = Object.freeze({
  13: 3, // blaze
  14: 6, // bonearmor
  96: 15, // revive
  98: 4, // sourceunit
  99: 10, // redeemed
  117: 16, // maul
  120: 16, // feralrage
  121: 19, // skilldelay
  122: 1, // progressive_damage
  123: 1, // progressive_steal
  124: 1, // progressive_other
  125: 1, // progressive_fire
  126: 1, // progressive_cold
  127: 1, // progressive_lightning
  134: 9, // shrine_skill
  139: 14, // wolf
  140: 14, // bear
  142: 5, // changeclass
  143: 13, // attached
  144: 7, // hurricane
  146: 12, // invis
  150: 11, // vine_beast
  151: 8, // cyclonearmor
  153: 2, // cloak_of_shadows
  172: 17, // restinpeace
  173: 18, // corpseexp
})

/** `States.txt` `remfunc` (`+0x1C`) -> slot in `statesRemFuncTable` (`0x6FB926F8`). */
export const STATE_REM_FUNC_SLOT_113C: Readonly<Record<number, number>> = Object.freeze({
  14: 3, // bonearmor
  54: 7, // uninterruptable
  98: 2, // sourceunit
  110: 10, // pregnant
  117: 11, // maul
  120: 11, // feralrage
  121: 12, // skilldelay
  122: 1, // progressive_damage
  123: 1, // progressive_steal
  124: 1, // progressive_other
  125: 1, // progressive_fire
  126: 1, // progressive_cold
  127: 1, // progressive_lightning
  134: 6, // shrine_skill
  143: 9, // attached
  144: 4, // hurricane
  146: 8, // invis
  151: 5, // cyclonearmor
})

/** `States.txt` `cltevent` (`+0x30`) & `clteventfunc` (`+0x32`). Row 20 (`chillingarmor`): `hitbymissile` (3), func 1 (`0x6FB24210`). */
export const STATE_CLTEVENT_113C: Readonly<Record<number, { readonly eventType: number; readonly eventFunc: number }>> =
  Object.freeze({
    20: { eventType: 3, eventFunc: 1 },
  })

/** `D2Client.dll` `0x6FB85FFC` (`dx[8]`) and `0x6FB85FDC` (`dy[8]`) blood-spatter 8-direction offsets. */
const BLOOD_DIR8_DX_0x6FB85FFC: readonly number[] = [0, -1, -2, -1, 0, 1, 2, 1]
const BLOOD_DIR8_DY_0x6FB85FDC: readonly number[] = [2, 1, 0, -1, -2, -1, 0, 1]
const BLOOD_MISSILE_KEYS_18_TO_21: readonly string[] = ['blood1', 'blood2', 'bigblood1', 'bigblood2']

/**
 * Exact v1.13c `MonStats.txt[hcIdx].MonStatsEx -> MonStats2.txt.Bleed` (`0`, `1`, or `2`) for all 734 monsters.
 * Used by `D2Client.dll 0x6FAFC500` (`SpawnBloodParticles`, `[pMonStats2+0x11D]`).
 */
const MONSTER_BLEED_STR_113C =
  '0000011111111111111111112222211111111100000111111111111111111111111100000111111111111110000000000000' +
  '0000001111111111110000000000000111111111111111000000000020001111111111000000000000000022220000000000' +
  '0000001111020000022222222220102222022222222200022220000000000000000100000000001111100000001000000011' +
  '1111111111000111110000000000000002111100000000000000000011001110010000100111100000000000000000111111' +
  '1011100101000000000011000000211200000000000000222200011111111111111111111111111222220000000011111000' +
  '0111111111100000000000110000011111100000111220111111111100121111111000222200000011111111111111111111' +
  '1111111110111111112200000001111000111110001111110011110011111111111000022221111000111011110011111100' +
  '0000220222001010000111112000000100'

const SKILL_CLIENT_ROW_BY_ID: ReadonlyMap<number, SkillClientRow113c> = new Map(
  SKILL_CLIENT_ROWS_113C.map((row) => [row.id, row] as const),
)

const PROGRESSIVE_BASE_OVERLAY_BY_STATE: Readonly<Record<number, string>> = Object.freeze({
  122: 'progressive_damage_1',
  123: 'progressive_steal_1',
  124: 'progressive_other_1',
  125: 'progressive_fire_1',
  126: 'progressive_cold_1',
  127: 'progressive_lightning_1',
})

const PROGRESSIVE_SKILL_ID_BY_STATE: Readonly<Record<number, number>> = Object.freeze({
  122: 254,
  123: 265,
  124: 280,
  125: 259,
  126: 274,
  127: 269,
})

function clearProgressiveChargeCounts113c(unit: ClientUnit, stateId: number): void {
  const charges = (unit as unknown as { chargeCounts?: Map<number, number> | Record<number, number> }).chargeCounts
  if (!charges || typeof charges !== 'object') return
  const skillId = PROGRESSIVE_SKILL_ID_BY_STATE[stateId]
  if (charges instanceof Map) {
    charges.delete(stateId)
    if (skillId !== undefined) charges.delete(skillId)
  } else {
    delete (charges as Record<number | string, unknown>)[stateId]
    delete (charges as Record<number | string, unknown>)[String(stateId)]
    if (skillId !== undefined) {
      delete (charges as Record<number | string, unknown>)[skillId]
      delete (charges as Record<number | string, unknown>)[String(skillId)]
    }
  }
}

const OVERLAY_IDX_BY_NAME: ReadonlyMap<string, number> = new Map(
  OVERLAY_TXT_ROWS.map((row, idx) => [row.name.trim().toLowerCase(), idx] as const),
)

/** Returns `MonStats2.Bleed` (`0`, `1`, or `2`) for a v1.13c `MonStats.txt` `hcIdx` (`0..733`). */
export function getMonsterBleed113c(classId: number): number {
  if (!Number.isInteger(classId) || classId < 0 || classId >= MONSTER_BLEED_STR_113C.length) return 0
  return MONSTER_BLEED_STR_113C.charCodeAt(classId) - 48
}

/**
 * Exact `D2Client.dll 0x6FB237AD..0x6FB237D1` & `0x6FB2257D..0x6FB22592` dead-mode check for `States.txt` `notondead`:
 * true strictly when monster is in `MONMODE_DEAD` (`12`) or player is in `PLRMODE_DEAD` (`17`).
 */
export function isUnitInDeadMode113c(unit: Pick<ClientUnit, 'unitType' | 'mode'>): boolean {
  if (unit.unitType === 'monster') return unit.mode === 12
  if (unit.unitType === 'player') return unit.mode === 17
  return false
}

/**
 * Exact `D2Client.dll 0x6FB55440` (`UNIT_IsDead`): monster modes `0` (`DT`) / `12` (`DD`),
 * player modes `0` (`DT`) / `17` (`DD`), or explicit `unit.dead`.
 */
export function isUnitDead0x6FB55440(unit: Pick<ClientUnit, 'unitType' | 'mode' | 'dead'>): boolean {
  if (unit.unitType === 'monster') return unit.mode === 0 || unit.mode === 12 || unit.dead
  if (unit.unitType === 'player') return unit.mode === 0 || unit.mode === 17 || unit.dead
  return unit.dead
}

/** Reads `statId` with `param === 0` from a specific state's stat list (`D2Common.#10680`), returning `undefined` if absent. */
export function readStateListStatParam0(
  stateStats: readonly ItemStat[] | undefined,
  statId: number,
): number | undefined {
  if (!stateStats) return undefined
  for (let i = stateStats.length - 1; i >= 0; i--) {
    const st = stateStats[i]!
    if (st.statId === statId && (st.param ?? 0) === 0) {
      return st.value
    }
  }
  return undefined
}

/**
 * Evaluates `Skills.txt` `calc2` (`+0x13C`) for `StateSetFunc[16]` (`0x6FB22E40`, `#232 Feral Rage` & `#233 Maul`):
 * Both rows define `calc2 = lvl/par7 + par8` with `Param7 = 2`, `Param8 = 3` (`Math.trunc(lvl / 2) + 3`).
 */
export function evalMaulFeralRageCalc2_113c(skillId: number, skillLevel: number): number {
  const row = SKILL_CLIENT_ROW_BY_ID.get(skillId)
  if (skillId === 232 || skillId === 233) {
    // Skills.txt #232 Feral Rage & #233 Maul: calc2 = lvl/par7 + par8 with Param7 = 2, Param8 = 3
    // (neither row has client missile/overlay/sound columns so SKILL_CLIENT_ROW_BY_ID omits them).
    const par7 = row?.params[6] || 2
    const par8 = row?.params[7] ?? 3
    return Math.trunc(skillLevel / par7) + par8
  }
  if (!row) return 0
  const par7 = row.params[6] ?? 0
  const par8 = row.params[7] ?? 0
  if (par7 > 0) return Math.trunc(skillLevel / par7) + par8
  return 0
}

/**
 * `D2Client.dll 0x6FAFC500` (`SpawnBloodParticles(pUnit, nCount, bRandomChance)`):
 * - If `bRandomChance` is true, 1-in-25 gate via `unit.seed`.
 * - If monster in `MONMODE_GETHIT` (`3`), 1-in-3 gate via `unit.seed`.
 * - Overrides `nCount` with `stat 140` (`item_extrablood`) when non-zero.
 * - Looks up `MonStats[classId] -> MonStats2.Bleed` (`0..2`); returns if `0` or `nCount <= 0`.
 * - Spawns `nCount` blood missiles (`blood1`/`blood2` for bleed=1, `blood1..bigblood2` for bleed=2)
 *   at walkable 8-direction offsets (`0x6FB85FFC`/`0x6FB85FDC`) via `0x6FB60450`.
 */
export function spawnBloodParticles0x6FAFC500(
  world: ClientWorldInternal,
  unit: ClientUnit,
  nCount: number,
  bRandomChance: boolean,
): number {
  if (bRandomChance && SEED_RollLimitedRandomNumber(unit.seed, 25) !== 0) {
    return 0
  }
  if (unit.unitType === 'monster' && unit.mode === 3) {
    if (SEED_RollLimitedRandomNumber(unit.seed, 3) !== 0) {
      return 0
    }
  }
  const extraBlood = unit.stats.get(140)
  const count = extraBlood !== 0 ? extraBlood : nCount
  const bleed = getMonsterBleed113c(unit.classId)
  if (bleed <= 0 || count <= 0) return 0

  const baseX = Math.floor(unit.x)
  const baseY = Math.floor(unit.y)
  const numMissileChoices = bleed << 1 // 2 or 4
  let spawned = 0

  for (let i = 0; i < count; i++) {
    let startDir: number
    if (unit.moving) {
      const dir8 = ((unit.direction ?? 0) >> 3) & 7
      startDir = (dir8 + SEED_RollLimitedRandomNumber(unit.seed, 7) - 3) & 7
    } else {
      startDir = SEED_RollLimitedRandomNumber(unit.seed, 8) & 7
    }
    const stopDir = (startDir - 1) & 7
    let placedX: number | undefined
    let placedY: number | undefined
    for (let dir = startDir; dir !== stopDir; dir = (dir + 1) & 7) {
      const candX = baseX + BLOOD_DIR8_DX_0x6FB85FFC[dir]!
      const candY = baseY + BLOOD_DIR8_DY_0x6FB85FDC[dir]!
      if (world.isWalkableSubTile ? world.isWalkableSubTile(candX, candY) : true) {
        placedX = candX
        placedY = candY
        break
      }
    }
    if (placedX === undefined || placedY === undefined) {
      // 0x6FAFC71E: all 7 probed neighbor tiles blocked -> abort remaining particles.
      break
    }
    const pick = SEED_RollLimitedRandomNumber(unit.seed, numMissileChoices)
    const key = BLOOD_MISSILE_KEYS_18_TO_21[pick] ?? 'blood1'
    const missileId = 18 + pick
    const m = world.spawnMissileByKey(key, baseX, baseY, placedX, placedY, {
      classId: missileId,
      ownerType: unit.unitType,
      ownerId: unit.id,
      sourceSkillId: 0,
      skillLevel: 1,
    })
    if (!m.aborted) {
      spawned++
    }
  }
  return spawned
}

/**
 * `D2Client.dll 0x6FB22100..0x6FB22118` / `0x6FAD1440`:
 * Unlinks all client unit-event nodes matching `(ownerType, ownerId)` from `unit.clientUnitEvents`.
 */
export function removeClientUnitEvents0x6FAD1440(
  unit: ClientUnit,
  ownerType: number,
  ownerId: number,
): number {
  if (!unit.clientUnitEvents || unit.clientUnitEvents.length === 0) return 0
  const before = unit.clientUnitEvents.length
  unit.clientUnitEvents = unit.clientUnitEvents.filter(
    (n) => !(n.ownerType === ownerType && n.ownerId === ownerId),
  )
  return before - unit.clientUnitEvents.length
}

/**
 * `D2Client.dll 0x6FB225B7..0x6FB22603` -> `0x6FB50840`:
 * Registers a client unit-event node when `States.txt` has `wCltEvent >= 0` (row 20 `chillingarmor`)
 * AND the state currently carries an attached statlist (`D2Common.#10871 !== NULL`).
 */
export function registerStateClientEvent0x6FB50840(unit: ClientUnit, stateId: number): ClientUnitEventNode | undefined {
  const spec = STATE_CLTEVENT_113C[stateId]
  if (!spec) return undefined
  if (!unit.stats.hasStateStatList(stateId)) return undefined
  const stateStats = unit.stats.getStateStats(stateId)
  const skillId = readStateListStatParam0(stateStats, 350) ?? 0
  const skillLevel = readStateListStatParam0(stateStats, 351) ?? 0
  // Replace any existing node for the same (ownerType=1, ownerId=stateId, eventType).
  if (!unit.clientUnitEvents) {
    unit.clientUnitEvents = []
  }
  const existingIdx = unit.clientUnitEvents.findIndex(
    (n) => n.ownerType === 1 && n.ownerId === stateId && n.eventType === spec.eventType,
  )
  const node: ClientUnitEventNode = {
    eventType: spec.eventType,
    eventFunc: spec.eventFunc,
    ownerType: 1,
    ownerId: stateId,
    skillId,
    skillLevel,
  }
  if (existingIdx >= 0) {
    unit.clientUnitEvents[existingIdx] = node
  } else {
    unit.clientUnitEvents.push(node)
  }
  return node
}

/**
 * `D2Client.dll 0x6FB559E0` (`UpdateMonsterAllegiance`, called from `0x6FB22610` on `UNITSTAT_alignment = 172`):
 * Updates `unit.alignment`, tracks room good/friendly counter transitions (`2` <-> non-`2`),
 * and refreshes monster allegiance / collision flags (`D2Common.#10704`).
 */
export function updateMonsterAllegiance0x6FB559E0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  prevAlign: number,
  nextAlign: number,
): boolean {
  if (unit.unitType !== 'monster') return false
  const oldVal = prevAlign & 0xff
  const newVal = nextAlign & 0xff
  if (oldVal === newVal) return false
  unit.alignment = newVal
  if (newVal === 2) {
    // D2Common.#10345: entered MONALIGN_GOOD (friendly/converted/revived)
    world._roomFriendlyMonsterDelta = (world._roomFriendlyMonsterDelta ?? 0) + 1
  } else if (oldVal === 2) {
    // D2Common.#10184: left MONALIGN_GOOD
    world._roomFriendlyMonsterDelta = (world._roomFriendlyMonsterDelta ?? 0) - 1
  }
  // D2Common.#10704: refresh monster collision/allegiance flags on npcMotion
  const npcUnit = world.npcMotion.getUnit(unit.id)
  if (npcUnit) {
    npcUnit.alignment = newVal
  }
  return true
}

/**
 * `D2Client.dll 0x6FB234D0` (`STATES_RefreshTransformUnit`):
 * Invoked by `SetState` (`0x6FB2387A`) and `ClearState` (`0x6FB2373D`) whenever `States.txt` `transform`
 * (`+0x10 bit 0x08`, states `63, 93, 101, 119, 139, 140, 176, 177`) toggles.
 * Resets cached component graphics, clears `UNITFLAG_SKSRVDOFUNC` (`0x40`) for living non-sequence units,
 * resets frame index (`[esi+0x44] = 0`), and refreshes unit light & anim speed (`#10819`).
 */
export function applyTransformRefresh0x6FB234D0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  isSelf: boolean,
): void {
  unit.transformRefreshSeq = (unit.transformRefreshSeq ?? 0) + 1
  unit.equipmentRecalcSeq = (unit.equipmentRecalcSeq ?? 0) + 1
  if (unit.unitType === 'player' && unit.mode === 18) {
    // 0x6FB234ED: PLRMODE_SEQUENCE (18) returns before resetting flags/anim.
    return
  }
  if (unit.unitType === 'player') {
    unit.flags = (unit.flags & ~0x40) >>> 0
  } else if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion.getUnit(unit.id)
    if (npcUnit) {
      npcUnit.dwFlags = (npcUnit.dwFlags & ~0x40) >>> 0
      npcUnit.wFrame = 0
    }
  }
  if (isSelf) {
    world.invalidatePlayerLightCache()
  }
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
  }
}

/**
 * Resolves effective player owner & hostility per `D2Client.dll 0x6FB562A0` (`AreUnitsHostile`):
 * - Resolves pets/summons (`_pets` or `ownerType === 'player'`) to their player owner.
 * - Rejects self-hostility (same unit or same player owner).
 * - Player vs Player: hostile only if `testPlayerRelationBit(ownerA, ownerB, 3)` (`0x08` hostile).
 * - Player vs Monster: hostile iff monster is NOT friendly/non-hostile (and alignment !== 2).
 * - Monster vs Monster: hostile iff one is aligned good (`alignment === 2` / friendly) and the other is hostile.
 */
export function areClientUnitsHostile0x6FB562A0(
  world: ClientWorldInternal,
  unitA: ClientUnit | undefined,
  unitB: ClientUnit | undefined,
): boolean {
  if (!unitA || !unitB) return false
  if (unitA.unitType === unitB.unitType && unitA.id === unitB.id) return false

  const resolveEffective = (
    u: ClientUnit,
  ): { kind: 'player'; playerId: number } | { kind: 'monster'; friendly: boolean; unit: ClientUnit } => {
    if (u.unitType === 'player') {
      return { kind: 'player', playerId: u.id }
    }
    if (u.unitType === 'monster') {
      const pet = world._pets?.get(u.id)
      if (pet && pet.ownerId > 0) {
        return { kind: 'player', playerId: pet.ownerId }
      }
      if (u.ownerType === 'player' && u.ownerId !== undefined && u.ownerId > 0) {
        return { kind: 'player', playerId: u.ownerId }
      }
      const friendly = u.alignment === 2 || world.isFriendlyOrNonHostileMonster(u, true)
      return { kind: 'monster', friendly, unit: u }
    }
    if (u.ownerType === 'player' && u.ownerId !== undefined && u.ownerId > 0) {
      return { kind: 'player', playerId: u.ownerId }
    }
    return { kind: 'monster', friendly: false, unit: u }
  }

  const effA = resolveEffective(unitA)
  const effB = resolveEffective(unitB)

  if (effA.kind === 'player' && effB.kind === 'player') {
    if (effA.playerId === effB.playerId) return false
    if (typeof world.testPlayerRelationBit === 'function') {
      return (
        world.testPlayerRelationBit(effA.playerId, effB.playerId, 0x08) ||
        world.testPlayerRelationBit(effB.playerId, effA.playerId, 0x08)
      )
    }
    return false
  }
  if (effA.kind === 'player' && effB.kind === 'monster') {
    return !effB.friendly
  }
  if (effA.kind === 'monster' && effB.kind === 'player') {
    return !effA.friendly
  }
  // Monster vs Monster: hostile when alignments differ (good vs evil)
  if (effA.kind === 'monster' && effB.kind === 'monster') {
    return effA.friendly !== effB.friendly
  }
  return false
}

/**
 * `D2Client.dll 0x6FB24210` (`CltEventFunc[1]`, `States.txt` row 20 `chillingarmor` `cltevent=hitbymissile`):
 * 1. Requires a registered `hitbymissile` (`eventType=3`, `eventFunc=1`) client unit event on `hitUnit`
 *    (populated from state 20's statlist stats 350/351 by `0x6FB22530 -> 0x6FB50840`).
 * 2. Resolves `attacker = SUNIT_GetOwner(missile)` (`0x6FB560D0`); returns false if null.
 * 3. Checks `AreUnitsHostile(attacker, hitUnit)` (`0x6FB562A0`); returns false if non-hostile.
 * 4. Checks `MissilesTxt.ReturnFire` (`+0x05 bit 0x02`) via `isReturnFire`.
 * 5. Reads `SkillsTxt[node.skillId].cltmissilea` & `cltoverlaya`, spawns retaliation missile aimed at
 *    `(attacker.x, attacker.y)` with `sourceSkillId = node.skillId`, `skillLevel = node.skillLevel`,
 *    and attaches `cltoverlaya` (`chillarmor_hit`) on `hitUnit`.
 */
export function runChillingArmorCltEvent0x6FB24210(
  world: ClientWorldInternal,
  hitUnit: ClientUnit,
  missile: ClientUnit,
  isReturnFire: boolean,
): boolean {
  if (!isReturnFire) return false
  const events = hitUnit.clientUnitEvents
  if (!events || events.length === 0) return false
  const node = events.find((e) => e.eventType === 3 && e.eventFunc === 1)
  if (!node) return false

  // 0x6FB2423B: SUNIT_GetOwner(missile) -> must resolve to an actual unit
  const attacker =
    missile.ownerType !== undefined && missile.ownerId !== undefined
      ? world.getUnit(missile.ownerType, missile.ownerId)
      : undefined
  if (!attacker) return false

  // 0x6FB24254: AreUnitsHostile(attacker, hitUnit)
  if (!areClientUnitsHostile0x6FB562A0(world, attacker, hitUnit)) return false

  // 0x6FB24278..0x6FB242A7: resolve SkillsTxt[node.skillId].cltmissilea
  const skillRow = SKILL_CLIENT_ROW_BY_ID.get(node.skillId)
  if (!skillRow || !skillRow.cltMissileA) return false

  world.spawnMissileByKey(skillRow.cltMissileA, hitUnit.x, hitUnit.y, attacker.x, attacker.y, {
    ownerType: hitUnit.unitType,
    ownerId: hitUnit.id,
    sourceSkillId: node.skillId,
    skillLevel: node.skillLevel,
  })
  // 0x6FB242F9..0x6FB24327: SkillsTxt[node.skillId].cltoverlaya -> AddOverlay(type 2 ONCE)
  if (skillRow.cltOverlayA) {
    world.attachUnitOverlay(hitUnit, skillRow.cltOverlayA, false)
  }
  return true
}

/** Helper removing a named set of overlay tokens from `unit.overlays`. */
function stripUnitOverlaysByPrefixOrList(unit: ClientUnit, tokens: ReadonlySet<string>): void {
  if (unit.overlays.length === 0) return
  unit.overlays = unit.overlays.filter((o) => !tokens.has(o.token.toLowerCase()))
}

/**
 * Unified `D2Client.dll 0x6FB22530` (`STATES_RunStateSetFunc`) dispatch across all 19 active slots
 * in `statesSetFuncTable` (`0x6FB92678`), followed by `States.txt` `cltevent` registration (`0x6FB50840`).
 */
export function dispatchStateSetFunc0x6FB22530(
  world: ClientWorldInternal,
  unit: ClientUnit,
  stateId: number,
  isSelf: boolean,
  callbacks: {
    readonly applyChangeClass: (unit: ClientUnit, stateStats: readonly ItemStat[] | undefined) => void
    readonly applyRevive: (unit: ClientUnit) => void
  },
): void {
  if (!Number.isInteger(stateId) || stateId < 0 || stateId >= STATES_TXT_COUNT_113C) return
  // 0x6FB2256F..0x6FB22592: States.txt notondead (+0x14 bit 0x80) skips SetFunc on MONMODE_DEAD (12) / PLRMODE_DEAD (17).
  if (STATE_NOTONDEAD_113C.has(stateId) && isUnitInDeadMode113c(unit)) {
    return
  }

  const activeStateStats = unit.stats.getStateStats(stateId)
  const slot = STATE_SET_FUNC_SLOT_113C[stateId]

  switch (slot) {
    case 1: {
      // 0x6FB23410: States 122..127 progressive_*: verify pgsv, remove pgsvoverlay+0..2, read D2Common.#10973(stat=stateId+196).
      const baseName = PROGRESSIVE_BASE_OVERLAY_BY_STATE[stateId]
      if (baseName) {
        const prefix = baseName.slice(0, -1).toLowerCase()
        stripUnitOverlaysByPrefixOrList(unit, new Set([`${prefix}1`, `${prefix}2`, `${prefix}3`]))
        const statId = stateId + 196 // ItemStatCost 318..323
        const val = readStateListStatParam0(activeStateStats, statId) ?? unit.stats.get(statId)
        if (val >= 1 && val <= 3) {
          const baseIdx = OVERLAY_IDX_BY_NAME.get(baseName)
          const tok = baseIdx !== undefined ? OVERLAY_TXT_ROWS[baseIdx + val - 1]?.name.toLowerCase() : undefined
          if (tok) {
            world.attachUnitOverlay(unit, tok, true)
          }
        }
      }
      break
    }
    case 2:
      // 0x6FB223D0: state 153 cloak_of_shadows (ambient darkness handled in L2 questFx.onStateSetFunc)
      break
    case 3: {
      // 0x6FB22320: state 13 blaze — skip local player (`gpPlayer`), sync remote skill level from stat 350/351,
      // capping base level at GetMaxLevelForSkill (0x6FAB17B0, default 20) and recording overflow bonus (#11109).
      if (!isSelf && unit.stats.hasStateStatList(stateId)) {
        const eSkill = readStateListStatParam0(activeStateStats, 350)
        const nLevel = readStateListStatParam0(activeStateStats, 351)
        if (eSkill !== undefined && eSkill >= 0 && nLevel !== undefined && nLevel > 0) {
          const curLevel = unit.remoteSkillLevels?.get(eSkill) ?? unit.skills.get(eSkill) ?? 0
          if (curLevel !== nLevel) {
            const maxLvl = 20
            const base = nLevel > maxLvl ? maxLvl : nLevel
            const bonus = nLevel > maxLvl ? nLevel - maxLvl : 0
            if (!unit.remoteSkillLevels) unit.remoteSkillLevels = new Map()
            if (!unit.remoteSkillLevelSplit) unit.remoteSkillLevelSplit = new Map()
            unit.remoteSkillLevels.set(eSkill, nLevel)
            unit.remoteSkillLevelSplit.set(eSkill, { base, bonus })
            unit.skills.set(eSkill, nLevel)
            if (eSkill === 46 || eSkill === 187) {
              unit.blazeSkillLevel = nLevel
            }
          }
        }
      }
      break
    }
    case 4: {
      // 0x6FB22040: state 98 sourceunit — read stat 353 (< 6) & stat 354, bind owner via D2Common.#10069.
      if (unit.stats.hasStateStatList(stateId)) {
        const rawType = readStateListStatParam0(activeStateStats, 353) ?? 0
        if (rawType >= 0 && rawType < 6) {
          const ownerId = (readStateListStatParam0(activeStateStats, 354) ?? 0) >>> 0
          unit.rawOwnerType = rawType
          unit.ownerType = unitTypeFromId(rawType as 0 | 1 | 2 | 3 | 4 | 5)
          unit.ownerId = ownerId
        }
      }
      break
    }
    case 5: {
      // 0x6FB235B0: state 142 changeclass
      callbacks.applyChangeClass(unit, activeStateStats)
      break
    }
    case 6: {
      // 0x6FB23230: state 14 bonearmor
      syncBoneArmorOverlays113c(unit, () => world._nextOverlayId++)
      break
    }
    case 7: {
      // 0x6FB22C20: state 144 hurricane (Skills[stat 350].prgsound)
      const prgStart = statePrgSoundStartRequest113c(unit, stateId, activeStateStats)
      if (prgStart) {
        world.pushSoundRequest(prgStart)
        unit.hurricaneSoundActive = true
      }
      break
    }
    case 8: {
      // 0x6FB23000: state 151 cyclonearmor — requires attached statlist, computes tier 1..3 from stats 132/133 (param 0),
      // stores shortparam1 (355), rebuilds paired front+back overlays on upgrade and drops upper pairs on downgrade.
      syncCycloneArmorOverlays113c(unit, () => world._nextOverlayId++)
      break
    }
    case 9: {
      // 0x6FB21FC0: state 134 shrine_skill -> D2Common.#10418 (UpdateAllPassiveSkills)
      world._skillBonusRecalcSeq = (world._skillBonusRecalcSeq ?? 0) + 1
      world.updateAllPassiveSkills0x6FDA2AE0?.(unit, isSelf, false)
      break
    }
    case 10: {
      // 0x6FB239C0: state 99 redeemed — spawns Skills[124].cltmissilea ('redemption'), sets NODRAW (0x40000) & NOSHADOW (0x20).
      const skillRow = SKILL_CLIENT_ROW_BY_ID.get(124)
      const missileKey = skillRow?.cltMissileA || 'redemption'
      world.spawnMissileByKey(missileKey, unit.x, unit.y, unit.x, unit.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: 124,
        skillLevel: 1,
      })
      unit.clientNoDraw = true
      unit.flags = (unit.flags | 0x20) >>> 0
      ;(unit as unknown as { redeemed?: boolean }).redeemed = true
      if (unit.unitType === 'monster') {
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) npcUnit.dwFlags = (npcUnit.dwFlags | 0x20) >>> 0
      }
      break
    }
    case 11: {
      // 0x6FB22280: state 150 vine_beast — sets UNITFLAGEX_NODRAW (0x40000) ONLY (not 0x20).
      unit.clientNoDraw = true
      break
    }
    case 12: {
      // 0x6FB22260: state 146 invis — sets BOTH UNITFLAGEX_NODRAW (0x40000) and UNITFLAG_NOSHADOW (0x20).
      unit.clientNoDraw = true
      unit.flags = (unit.flags | 0x20) >>> 0
      if (unit.unitType === 'monster') {
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) npcUnit.dwFlags = (npcUnit.dwFlags | 0x20) >>> 0
      }
      break
    }
    case 13: {
      // 0x6FB22970: state 143 attached — allocates/zeroes 0x4C particle block (0x6FB77B00) and sets flag bit 0x10.
      unit.attachedFlags = 0x10
      unit.attachedOffset = { x: 0, y: 0, z: 0 }
      break
    }
    case 14: {
      // 0x6FB23AA0: states 139 wolf / 140 bear — HandleMessage(0x19, unit, {x, y}, 0) -> S1 (mode 13) + SetNewDirection(0).
      const ix = Math.floor(unit.x)
      const iy = Math.floor(unit.y)
      if (unit.unitType === 'player') {
        unit.mode = 13 // PLRMODE_SKILL1 (S1 morph animation, 0x6FAC9CC6)
        unit.moving = false
        unit.lastServerX = ix
        unit.lastServerY = iy
        unit.direction = 0
        unit.targetDirection = 0
        if (isSelf) {
          world._self.mode = 13
          world._self.moving = false
          world._self.direction = 0
        }
      } else {
        unit.direction = 0
        unit.targetDirection = 0
        if (unit.unitType === 'monster') {
          const npcUnit = world.npcMotion.getUnit(unit.id)
          if (npcUnit?.pDynamicPath) {
            npcUnit.dwDirection = 0
          }
        }
      }
      break
    }
    case 15: {
      // 0x6FB23560: state 96 revive — clear bit 0x40, set UNITFLAG_ISREVIVE (0x80000000) before collision
      // refresh, unconditionally force mode 1 (Neutral), and run D2Common.#10704 (`D2Common_10214`).
      if (unit.unitType === 'monster') {
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) {
          npcUnit.dwFlags = ((npcUnit.dwFlags & ~0x40) | 0x80000000) >>> 0
        }
      } else {
        unit.flags = ((unit.flags & ~0x40) | 0x80000000) >>> 0
      }
      callbacks.applyRevive(unit)
      break
    }
    case 16: {
      // 0x6FB22E40: states 117 maul / 120 feralrage — compute stage from stat 169/350/351 & Skills[eSkill].calc2.
      // When stat 350 is absent, D2Common.#10680 returns 0 (Attack, calc2 = 0 -> nMaxRaw = 0 -> no overlays).
      if (unit.stats.hasStateStatList(stateId)) {
        const nStack = readStateListStatParam0(activeStateStats, 169) ?? 0
        const eSkill = readStateListStatParam0(activeStateStats, 350) ?? 0
        const nSkillLvl = readStateListStatParam0(activeStateStats, 351) ?? 0
        const nMaxRaw = eSkill > 0 ? evalMaulFeralRageCalc2_113c(eSkill, nSkillLvl) : 0
        const prefix = stateId === 117 ? 'maul' : 'feralrage'
        const dropSet = new Set<string>()
        for (let i = 1; i <= 5; i++) {
          dropSet.add(`${prefix}${i}`)
          dropSet.add(`${prefix}${i}back`)
        }
        stripUnitOverlaysByPrefixOrList(unit, dropSet)
        if (stateId === 117) {
          ;(unit as unknown as { maulCharges?: number }).maulCharges = nStack
          unit.maulMaxCharges = nMaxRaw > 0 ? nMaxRaw : undefined
        } else {
          ;(unit as unknown as { feralRageCharges?: number }).feralRageCharges = nStack
          unit.feralRageMaxCharges = nMaxRaw > 0 ? nMaxRaw : undefined
        }
      }
      break
    }
    case 17: {
      // 0x6FB23930: state 172 restinpeace — spawns StatesTxt.missile ('redemption' #173), skill=0, level=1 (any unitType).
      world.spawnMissileByKey('redemption', unit.x, unit.y, unit.x, unit.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: 0,
        skillLevel: 1,
      })
      break
    }
    case 18: {
      // 0x6FB23890: state 173 corpseexp — FIRST SpawnBloodParticles(pUnit, 5, 0), THEN spawn 'corpseexplosion' (#115) unconditionally (no 1-tile dedup, any unitType).
      spawnBloodParticles0x6FAFC500(world, unit, 5, false)
      world.spawnMissileByKey('corpseexplosion', unit.x, unit.y, unit.x, unit.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: 0,
        skillLevel: 1,
      })
      break
    }
    case 19: {
      // 0x6FB21FA0: state 121 skilldelay -> clears client skill-delay prediction [0x6fbc985c] = 0 so server state 121 owns authority.
      world._clientSkillDelayUnitId = 0
      if (isSelf) {
        world._skillDelayUntilMs = 0
        world._skillDelayDurationMs = 0
      }
      break
    }
    default:
      break
  }

  // 0x6FB225B7..0x6FB22603: Register client unit event when States.txt wCltEvent >= 0 and statlist exists.
  if (STATE_CLTEVENT_113C[stateId] !== undefined) {
    registerStateClientEvent0x6FB50840(unit, stateId)
  }
}

/**
 * Unified `D2Client.dll 0x6FB220B0` (`STATES_RunStateRemFunc`) dispatch across all 12 active slots
 * in `statesRemFuncTable` (`0x6FB926F8`), executed strictly BEFORE `ClearState` (`0x6FB23630`),
 * followed by formal `cltevent` unlinking (`0x6FAD1440`).
 */
export function dispatchStateRemFunc0x6FB220B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  stateId: number,
  isSelf: boolean,
): void {
  if (!Number.isInteger(stateId) || stateId < 0 || stateId >= STATES_TXT_COUNT_113C) return
  const activeStateStats = unit.stats.getStateStats(stateId)
  const slot = STATE_REM_FUNC_SLOT_113C[stateId]

  switch (slot) {
    case 1: {
      // 0x6FB22770: states 122..127 progressive_* — removes pgsvoverlay+0..2 (via 0x6FB19660) and clears cached chargeCounts.
      const baseName = PROGRESSIVE_BASE_OVERLAY_BY_STATE[stateId]
      if (baseName) {
        const baseIdx = OVERLAY_IDX_BY_NAME.get(baseName)
        if (baseIdx !== undefined) {
          for (let i = 0; i < 3; i++) {
            removeOverlayVariants0x6FB227F0(unit, baseIdx + i)
          }
        }
        const prefix = baseName.slice(0, -1).toLowerCase()
        stripUnitOverlaysByPrefixOrList(unit, new Set([`${prefix}1`, `${prefix}2`, `${prefix}3`]))
      }
      clearProgressiveChargeCounts113c(unit, stateId)
      break
    }
    case 2: {
      // 0x6FB22030: state 98 sourceunit -> D2Common.#10210(unit, 0) clears unit owner binding.
      unit.ownerType = undefined
      unit.rawOwnerType = undefined
      unit.ownerId = undefined
      unit.playerOwnerId = undefined
      unit.monsterOwnerId = undefined
      break
    }
    case 3: {
      // 0x6FB22A50: state 14 bonearmor -> drops bonearmor_cast/front/back/null overlays.
      clearBoneArmorOverlays113c(unit)
      break
    }
    case 4: {
      // 0x6FB22BB0: state 144 hurricane -> stops Skills[stat 350].prgsound while statlist is still attached.
      const prgStop = statePrgSoundStopRequest113c(unit, stateId, activeStateStats)
      if (prgStop) world.pushSoundRequest(prgStop)
      unit.hurricaneSoundActive = undefined
      break
    }
    case 5: {
      // 0x6FB229A0: state 151 cyclonearmor -> removes overlay1/2/3 AND overlay1+1/2+1/3+1 (all 6 front + back) via 0x6FB227F0.
      clearCycloneArmorOverlays113c(unit)
      break
    }
    case 6: {
      // 0x6FB21FB0: state 134 shrine_skill -> D2Common.#10418 (UpdateAllPassiveSkills) on removal.
      world._skillBonusRecalcSeq = (world._skillBonusRecalcSeq ?? 0) + 1
      world.updateAllPassiveSkills0x6FDA2AE0?.(unit, isSelf, true)
      break
    }
    case 7: {
      // 0x6FB22290: state 54 uninterruptable — for monster running skill #167 (Nest), clears skill params & tile collision bit 0x100.
      if (unit.unitType === 'monster' && unit.castState?.skillId === 167) {
        const cx = unit.castState.skillParam2 ?? unit.nestCollisionX ?? 0
        const cy = unit.castState.skillParam3 ?? unit.nestCollisionY ?? 0
        if (cx !== 0 || cy !== 0) {
          unit.castState.skillParam2 = 0
          unit.castState.skillParam3 = 0
          unit.nestCollisionX = 0
          unit.nestCollisionY = 0
          world.clearSubTileCollisionPattern113c?.(cx, cy, 1, 0x100, unit.x, unit.y)
        }
      }
      break
    }
    case 8: {
      // 0x6FB22240: state 146 invis — clears BOTH UNITFLAGEX_NODRAW (0x40000) and UNITFLAG_NOSHADOW (0x20).
      unit.clientNoDraw = false
      unit.flags = (unit.flags & ~0x20) >>> 0
      if (unit.unitType === 'monster') {
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) npcUnit.dwFlags = (npcUnit.dwFlags & ~0x20) >>> 0
      }
      break
    }
    case 9: {
      // 0x6FB22930: state 143 attached — clears bit 0x10 and zeroes attached offset (x, y, z).
      if (unit.attachedFlags !== undefined) {
        unit.attachedFlags = unit.attachedFlags & ~0x10
      }
      if (unit.attachedOffset) {
        unit.attachedOffset = { x: 0, y: 0, z: 0 }
      }
      break
    }
    case 10: {
      // 0x6FB22BA0 -> 0x6FAD0A60: state 110 pregnant — spawns monstercorpseexplode (#117) + 'pain worm appear' (#545) + sound 2458.
      for (const key of ['monstercorpseexplode', 'pain worm appear'] as const) {
        world.spawnMissileByKey(key, unit.x, unit.y, unit.x, unit.y, {
          ownerType: unit.unitType,
          ownerId: unit.id,
          sourceSkillId: 0,
          skillLevel: 1,
        })
      }
      world.pushSoundRequest({
        kind: 'unit-sound',
        soundId: 2458, // 0x99A necromancer_corpseexp_1
        unitType: unit.unitType,
        unitId: unit.id,
        x: unit.x,
        y: unit.y,
      })
      break
    }
    case 11: {
      // 0x6FB22700: states 117 maul / 120 feralrage — runs BEFORE ClearState, resets charges and drops overlay1..2 & overlay3..4.
      const isMaul = stateId === 117
      const prefix = isMaul ? 'maul' : 'feralrage'
      if (isMaul) {
        ;(unit as unknown as { maulCharges?: number }).maulCharges = 0
        unit.maulMaxCharges = undefined
      } else {
        ;(unit as unknown as { feralRageCharges?: number }).feralRageCharges = 0
        unit.feralRageMaxCharges = undefined
      }
      const dropSet = new Set<string>()
      for (let i = 1; i <= 5; i++) {
        dropSet.add(`${prefix}${i}`)
        dropSet.add(`${prefix}${i}back`)
      }
      stripUnitOverlaysByPrefixOrList(unit, dropSet)
      break
    }
    case 12: {
      // 0x6FB21FA0: state 121 skilldelay — runs BEFORE ClearState, clears client skill-delay lock & HUD timer.
      world._clientSkillDelayUnitId = 0
      if (isSelf) {
        world._skillDelayUntilMs = 0
        world._skillDelayDurationMs = 0
      }
      break
    }
    default:
      break
  }

  // State #158 bladeshield: drop orbiting blade-shield missile attachment.
  if (stateId === 158) {
    for (const u of Array.from(world._units.values())) {
      if (
        u.unitType === 'missile' &&
        u.missileKey === 'blade shield attachment' &&
        u.ownerType === unit.unitType &&
        u.ownerId === unit.id
      ) {
        world._units.delete(u.key)
      }
    }
  }

  // 0x6FB22100..0x6FB22118: if StatesTxt.wCltEvent >= 0 and statlist exists (or event registered), unlink client event node.
  if (STATE_CLTEVENT_113C[stateId] !== undefined) {
    removeClientUnitEvents0x6FAD1440(unit, 1, stateId)
  }
}

/** Returns true if `stateId` is an aura state (`States.txt` `aura=1`). */
export function isAuraState113c(stateId: number): boolean {
  return STATE_OVERLAY_ROW_BY_ID_113C.get(stateId)?.aura === true
}
