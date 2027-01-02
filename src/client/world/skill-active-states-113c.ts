/**
 * Diablo II v1.13c `SKILLS_UpdateActiveClientStates` (`D2Client.dll 0x6FB508E0`) and the 6 `States.txt`
 * `cltactivefunc` handlers (`SkillCltDoFunc[85..90]`):
 * - State `47` (`sanctuary`)   -> `CltDo[86]` (`0x6FADBB50`): Sanctuary undead bolt pulses (players & monsters)
 * - State `62` (`openwounds`)  -> `CltDo[85]` (`0x6FB79000`): Open Wounds 5-tick blood droplet (`0x6FAFC500`)
 * - State `88` (`shiverarmor`) -> `CltDo[87]` (`0x6FB24BE0`): Shiver Armor 10-tick lobbed `sparkle`
 * - State `143` (`attached`)   -> `CltDo[88]` (`0x6FB74960`): Attached unit position sync to owner
 * - State `144` (`hurricane`)  -> `CltDo[90]` (`0x6FB79BE0` + `0x6FB797D0`): Hurricane town-sound + 9 orbitals/tick
 * - State `150` (`vine_beast`) -> `CltDo[89]` (`0x6FB750F0`): Vine Attack neutral/walk pods (`cltcalc2 = 35`)
 */

import { SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../common/rng/d2-rng.ts'
import { getSkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import { getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { unitTypeFromId } from '../../netproto/index.ts'
import {
  spawnBloodParticles0x6FAFC500,
  areClientUnitsHostile0x6FB562A0,
  isUnitDead0x6FB55440,
  readStateListStatParam0,
} from './state-funcs-113c.ts'
import { COLD_STATE_ID_113C, addPredictedTimedState113c, hurricaneColdFrames113c } from './state-ids-113c.ts'
import type { ClientUnit } from './client-unit.ts'
import type { ClientWorldInternal } from './world-skill-state-tables.ts'

/** Exact v1.13c `States.txt` `cltactivefunc` table (`sgptDataTables->pCltActiveStates`). */
export const CLT_ACTIVE_STATE_FUNCS_113C: readonly {
  readonly stateId: number
  readonly cltActiveFunc: 85 | 86 | 87 | 88 | 89 | 90
  readonly defaultSkillId: number
}[] = Object.freeze([
  { stateId: 47, cltActiveFunc: 86, defaultSkillId: 119 }, // sanctuary
  { stateId: 62, cltActiveFunc: 85, defaultSkillId: 0 }, // openwounds
  { stateId: 88, cltActiveFunc: 87, defaultSkillId: 50 }, // shiverarmor
  { stateId: 143, cltActiveFunc: 88, defaultSkillId: 0 }, // attached
  { stateId: 144, cltActiveFunc: 90, defaultSkillId: 250 }, // hurricane
  { stateId: 150, cltActiveFunc: 89, defaultSkillId: 294 }, // vine_beast
])

/** Exact `D2Client.dll` `.rdata` tables `0x6FB86DAC` (X) and `0x6FB86D8C` (Y) for Hurricane (`0x6FB797D0`). */
export const HURRICANE_RING_DX_0x6FB86DAC: readonly number[] = Object.freeze([7, 5, 0, -5, -7, -5, 0, 5])
export const HURRICANE_RING_DY_0x6FB86D8C: readonly number[] = Object.freeze([0, 5, 7, 5, 0, -5, -7, -5])

/** Exact `D2Client.dll 0x6FB798BC..0x6FB798F3` Hurricane missile switch (`0 -> cltmissileb`, `1 -> cltmissilec`, `2 -> cltmissilea`). */
const HURRICANE_MISSILE_POOL_113C: readonly ['hurricanerock', 'hurricanetree', 'hurricaneswoosh'] = Object.freeze([
  'hurricanerock',
  'hurricanetree',
  'hurricaneswoosh',
])

/** Exact `D2Common.#10080` (`0x6FDCF5E0`) integer octagonal distance: `max(|dx|, |dy|) + (min(|dx|, |dy|) >> 1)`. */
export function d2OctagonalDistance0x6FDCF5E0(x1: number, y1: number, x2: number, y2: number): number {
  const adx = Math.abs(Math.floor(x2 + 0.5) - Math.floor(x1 + 0.5))
  const ady = Math.abs(Math.floor(y2 + 0.5) - Math.floor(y1 + 0.5))
  return adx >= ady ? adx + (ady >> 1) : ady + (adx >> 1)
}

function resolveUnitAreaId(world: ClientWorldInternal, unit: ClientUnit): number {
  if (world._revealedRooms.size > 0) {
    const resolved = world.resolveAreaFromRevealedRooms(unit.x, unit.y)
    if (resolved > 0) return resolved
  }
  return world.areaId
}

function resolveActiveStateSkillAndLevel(
  world: ClientWorldInternal,
  unit: ClientUnit,
  stateId: number,
  defaultSkillId: number,
): { readonly skillId: number; readonly skillLevel: number } {
  // D2Client 0x6FB5097B..0x6FB509B0: fetch ONLY stateId's own StatListEx (D2Common.#10871) and read
  // stat 350 (modifierlist_skill) & stat 351 (modifierlist_level) strictly from that list (#10680),
  // NEVER summing across other active states via unit.stats.get(350/351).
  const stateStats = unit.stats.getStateStats(stateId)
  const statSkill = readStateListStatParam0(stateStats, 350) ?? 0
  const statLevel = readStateListStatParam0(stateStats, 351) ?? 0
  const skillId = statSkill > 0 ? statSkill : defaultSkillId
  let skillLevel = statLevel > 0 ? statLevel : 1
  if (statLevel <= 0 && skillId > 0) {
    const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
    const fallback =
      (isSelf ? world._self.skills.get(skillId) : undefined) ??
      (stateId === 144 ? unit.hurricaneSkillLevel : undefined) ??
      unit.skills.get(skillId) ??
      unit.skillLevel ??
      1
    skillLevel = Math.max(1, fallback)
  }
  return { skillId, skillLevel }
}

/**
 * `SkillCltDoFunc[85]` (`0x6FB79000`, `States.txt` row `62` `openwounds`):
 * Global 5-tick gate (`gameTick > nextTick` -> `nextTick = gameTick + 5`) calling
 * `SpawnBloodParticles(unit, nCount = 1, bRandomChance = false)` (`0x6FAFC500`).
 */
export function runCltDo85OpenWounds0x6FB79000(
  world: ClientWorldInternal,
  unit: ClientUnit,
): boolean {
  const nextTick = (world._openWoundsNextTick as number | undefined) ?? -1
  if (world.frameCount > nextTick) {
    world._openWoundsNextTick = world.frameCount + 5
    spawnBloodParticles0x6FAFC500(world, unit, 1, false)
    return true
  }
  return false
}

/**
 * `SkillCltDoFunc[86]` (`0x6FADBB50`, `States.txt` row `47` `sanctuary`):
 * Works uniformly for BOTH players and monsters outside town every `perdelay = 50` ticks,
 * spawning `'sanctuarybolt'` (#57) and attaching `'cast_undead'` on living, hostile, non-boss undead
 * within `5 + (slvl - 1)` subtiles.
 */
export function runCltDo86Sanctuary0x6FADBB50(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  skillLevel: number,
): boolean {
  const unitArea = resolveUnitAreaId(world, unit)
  if (isTownLevel(unitArea)) return false
  if (world.frameCount % 50 !== 0) return false
  const slvl = Math.max(1, skillLevel)
  const radius = 5 + (slvl - 1)
  const effSkill = skillId > 0 ? skillId : 119

  for (const m of world._monsters.values()) {
    if (isUnitDead0x6FB55440(m)) continue
    if (!areClientUnitsHostile0x6FB562A0(world, unit, m)) continue
    const kind = getMonsterKindByClassId(m.classId)
    const isUndead =
      typeof (m as { isUndead?: unknown }).isUndead === 'boolean'
        ? (m as unknown as { isUndead: boolean }).isUndead
        : Boolean(kind?.isUndead)
    if (!isUndead) continue
    if (kind?.isBoss) continue
    if (Math.hypot(m.x - unit.x, m.y - unit.y) <= radius) {
      if (!m.overlays.some((o) => o.token === 'cast_undead')) {
        world.attachUnitOverlay(m, 'cast_undead', false)
      }
      const bolt = world.spawnMissileByKey('sanctuarybolt', m.x, m.y, m.x, m.y, {
        ownerType: unit.unitType,
        ownerId: unit.id,
        sourceSkillId: effSkill,
        skillLevel: slvl,
      })
      bolt.vx = 0
      bolt.vy = 0
    }
  }
  return true
}

/**
 * `SkillCltDoFunc[87]` (`0x6FB24BE0`, `States.txt` row `88` `shiverarmor`, `Skills.txt #50`):
 * `cltcalc1 = 10` (period), `cltcalc2 = 5` (radius), `cltcalc3 = 3` (height).
 * Increments `shiverArmorParam1`; whenever `(oldParam1 % 10) === 0`, rolls
 * `dx = RAND(11) - 5`, `dy = RAND(11) - 5`, `h = RAND(3)` on `unit.seed` and spawns a lobbed
 * `'sparkle'` missile (`0x6FB69A80`, `lob: true, lobClampRange: true, lobHeight: h`).
 */
export function runCltDo87ShiverArmor0x6FB24BE0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  skillLevel: number,
): boolean {
  const period = 10
  const radius = 5
  const heightMax = 3
  const oldParam1 = unit.shiverArmorParam1 ?? 0
  unit.shiverArmorParam1 = oldParam1 + 1
  if (oldParam1 % period !== 0) return false

  const span = 2 * radius + 1
  const dx = SEED_RollLimitedRandomNumber(unit.seed, span) - radius
  const dy = SEED_RollLimitedRandomNumber(unit.seed, span) - radius
  const lobHeight = SEED_RollLimitedRandomNumber(unit.seed, heightMax)
  const tx = Math.floor(unit.x) + dx
  const ty = Math.floor(unit.y) + dy
  world.spawnMissileByKey('sparkle', unit.x, unit.y, tx, ty, {
    ownerType: unit.unitType,
    ownerId: unit.id,
    sourceSkillId: skillId > 0 ? skillId : 50,
    skillLevel: Math.max(1, skillLevel),
    lob: true,
    lobClampRange: true,
    lobHeight,
  })
  return true
}

/**
 * `SkillCltDoFunc[88]` (`0x6FB74960`, `States.txt` row `143` `attached`):
 * Resolves the unit's owner (`SUNIT_GetOwner`) and synchronizes `(unit.x, unit.y)` to the owner (`D2Common.#11121`).
 */
export function runCltDo88Attached0x6FB74960(
  world: ClientWorldInternal,
  unit: ClientUnit,
): boolean {
  let owner: ClientUnit | undefined
  if (unit.ownerType !== undefined && unit.ownerId !== undefined) {
    owner = world.getUnit(unit.ownerType, unit.ownerId)
  } else if (unit.rawOwnerType !== undefined && unit.ownerId !== undefined) {
    owner = world.getUnit(unitTypeFromId(unit.rawOwnerType), unit.ownerId)
  } else if (unit.monsterOwnerId !== undefined) {
    owner = world.getUnit('monster', unit.monsterOwnerId)
  } else if (unit.playerOwnerId !== undefined) {
    owner = world.getUnit('player', unit.playerOwnerId)
  }
  if (!owner) return false
  unit.x = owner.x
  unit.y = owner.y
  if (unit.unitType === 'monster') {
    world.npcMotion.syncSkillDisplacement(unit.id, unit.x, unit.y)
  }
  return true
}

/**
 * `SkillCltDoFunc[89]` (`0x6FB750F0`, `States.txt` row `150` `vine_beast`, `Skills.txt #294` `cltcalc2 = 35`):
 * - Monster-only (`unitType === 'monster'`), strictly requires `STATE_VINE_BEAST (150)` in mode `1` (NEUTRAL) or `2` (WALK).
 * - Per-unit tick counter `oldParam1 >= 35` OR `dist(unit, savedXY) >= 35`, resetting counter & saved XY on spawn.
 * - Mode 1 (NEUTRAL): finds existing `'vine beast neutral'` (#468) owned by `unit` and triggers fade/explode,
 *   then spawns `'vine beast neutral'` copying caster direction and setting `UNITFLAG_DEAD (0x10000)`.
 * - Mode 2 (WALK): picks `cltmissilec + RAND(2)` (`'vine beast walk 1'` / `'vine beast walk 2'`) via `unit.seed`,
 *   copying caster direction and setting `UNITFLAG_DEAD (0x10000)`. Never fabricates `'vines trail'`.
 */
export function runCltDo89VineAttack0x6FB750F0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  skillLevel: number,
): boolean {
  if (unit.unitType !== 'monster') return false
  if (unit.mode !== 1 && unit.mode !== 2) return false
  const threshold = 35
  const oldParam1 = unit.vineActiveTickCounter ?? 0
  unit.vineActiveTickCounter = oldParam1 + 1
  const savedX = unit._vineSavedX ?? 0
  const savedY = unit._vineSavedY ?? 0
  const dist = d2OctagonalDistance0x6FDCF5E0(savedX, savedY, unit.x, unit.y)
  const triggered = oldParam1 >= threshold || dist >= threshold
  if (!triggered) return false

  unit.vineActiveTickCounter = 0
  unit._vineSavedX = unit.x
  unit._vineSavedY = unit.y

  const slvl = Math.max(1, skillLevel)
  const effSkill = skillId > 0 ? skillId : 294

  if (unit.mode === 1) {
    // 0x6FB75256 -> 0x6FB74290: explode/fade existing 'vine beast neutral' (#468) owned by this vine.
    for (const m of Array.from(world._units.values())) {
      if (
        m.unitType === 'missile' &&
        m.missileKey === 'vine beast neutral' &&
        m.ownerType === 'monster' &&
        m.ownerId === unit.id
      ) {
        world.triggerMissileImpact(m, m.x, m.y, false)
        world._units.delete(m.key)
      }
    }
    const pod = world.spawnMissileByKey('vine beast neutral', unit.x, unit.y, unit.x, unit.y, {
      ownerType: 'monster',
      ownerId: unit.id,
      sourceSkillId: effSkill,
      skillLevel: slvl,
      direction: unit.direction,
    })
    pod.vx = 0
    pod.vy = 0
    pod.flags = (pod.flags | 0x10000) >>> 0
    return true
  }

  // Mode 2 (WALK): 0x6FB75236..0x6FB7524C -> cltmissilec + RAND(2) ('vine beast walk 1' / 'vine beast walk 2').
  const walkKey = SEED_RollLimitedRandomNumber(unit.seed, 2) === 0 ? 'vine beast walk 1' : 'vine beast walk 2'
  const pod = world.spawnMissileByKey(walkKey, unit.x, unit.y, unit.x, unit.y, {
    ownerType: 'monster',
    ownerId: unit.id,
    sourceSkillId: effSkill,
    skillLevel: slvl,
    direction: unit.direction,
  })
  pod.vx = 0
  pod.vy = 0
  pod.flags = (pod.flags | 0x10000) >>> 0
  return true
}

/**
 * `D2Client.dll 0x6FB797D0` (`SpawnHurricaneOrbital`):
 * Exact RNG draw order on `unit.seed`:
 * 1) `idx = SEED_RollRandomNumber(unit.seed) & 7` (`0x6FB797D6..0x6FB797F7`) -> `.rdata 0x6FB86DAC`/`0x6FB86D8C`,
 * 2) `RAND(3)` (`0x6FB798AE..0x6FB798F3`) -> `['hurricanerock', 'hurricanetree', 'hurricaneswoosh']` (`0->b, 1->c, 2->a`),
 * 3) `alt = RAND(75)` (`0x6FB7999E`, `0..74`).
 * Spawns at `(cx + ox, cy + oy)` aimed tangentially at `(sx + oy, sy - ox)` with caster `(cx, cy)` in `(cltCountdown, cltCountdownY)`.
 */
function spawnHurricaneOrbital0x6FB797D0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  skillLevel: number,
): void {
  const idx = SEED_RollRandomNumber(unit.seed) & 7
  const ox = HURRICANE_RING_DX_0x6FB86DAC[idx]!
  const oy = HURRICANE_RING_DY_0x6FB86D8C[idx]!
  const cx = Math.floor(unit.x)
  const cy = Math.floor(unit.y)
  const sx = cx + ox
  const sy = cy + oy
  const mKey = HURRICANE_MISSILE_POOL_113C[SEED_RollLimitedRandomNumber(unit.seed, 3)]!
  const alt = SEED_RollLimitedRandomNumber(unit.seed, 75)
  const debris = world.spawnMissileByKey(mKey, sx, sy, sx + oy, sy - ox, {
    ownerType: unit.unitType,
    ownerId: unit.id,
    sourceSkillId: skillId,
    skillLevel,
    altitude: alt,
    originX: cx,
    originY: cy,
  })
  debris.cltCountdown = cx
  debris.cltCountdownY = cy
}

/**
 * `SkillCltDoFunc[90]` (`0x6FB79BE0`, `States.txt` row `144` `hurricane`, `Skills.txt #250`):
 * - Runs for BOTH players and monsters!
 * - Stops `prgsound` (`druid_hurricane`) when entering town (`0x6FB79C32..0x6FB79C5B`) and restarts it
 *   when leaving town (`0x6FB79C60..0x6FB79C74`).
 * - Outside town, loops `cltcalc1 = 3` times EVERY tick calling `0x6FB797D0` 3 times per iteration (= 9 missiles/tick).
 */
export function runCltDo90Hurricane0x6FB79BE0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  skillId: number,
  skillLevel: number,
): boolean {
  const effSkill = skillId > 0 ? skillId : 250
  const slvl = Math.max(1, skillLevel)
  const row = getSkillClientRow113c(effSkill)
  const prgSound = row?.prgSound ?? 0
  const isSelf = unit.unitType === 'player' && (unit.id === world.selfId || world.selfId === 0)
  const unitArea = resolveUnitAreaId(world, unit)
  const inTown = isTownLevel(unitArea)

  if (inTown) {
    if (prgSound > 0 && unit.hurricaneSoundActive !== false) {
      world.pushSoundRequest({
        kind: 'unit-sound-stop',
        soundId: prgSound,
        skillId: effSkill,
        unitId: unit.id,
        unit: {
          unitType: unit.unitType,
          id: unit.id,
          x: unit.x,
          y: unit.y,
          ...(isSelf ? { isLocalPlayer: true } : {}),
        },
        x: unit.x,
        y: unit.y,
        local: isSelf,
      })
      unit.hurricaneSoundActive = false
    }
    return false
  }

  if (prgSound > 0 && !unit.hurricaneSoundActive) {
    world.pushSoundRequest({
      kind: 'sound',
      soundId: prgSound,
      skillId: effSkill,
      unitId: unit.id,
      unit: {
        unitType: unit.unitType,
        id: unit.id,
        x: unit.x,
        y: unit.y,
        ...(isSelf ? { isLocalPlayer: true } : {}),
      },
      x: unit.x,
      y: unit.y,
      local: isSelf,
    })
    unit.hurricaneSoundActive = true
  }

  // 0x6FB79C79..0x6FB79CB6: cltcalc1 = 3 outer iterations * 3 calls to 0x6FB797D0 = 9 orbitals/tick.
  for (let i = 0; i < 3; i++) {
    spawnHurricaneOrbital0x6FB797D0(world, unit, effSkill, slvl)
    spawnHurricaneOrbital0x6FB797D0(world, unit, effSkill, slvl)
    spawnHurricaneOrbital0x6FB797D0(world, unit, effSkill, slvl)
  }
  // Predicted cold-tint (States.txt 'cold' = 11, never 'convicted' = 29, Issue #1048) for hostile monsters within aurarangecalc = 9.
  if (world.frameCount % 5 === 0) {
    const coldFrames = hurricaneColdFrames113c(slvl)
    for (const m of world._monsters.values()) {
      if (isUnitDead0x6FB55440(m)) continue
      if (!areClientUnitsHostile0x6FB562A0(world, unit, m)) continue
      if (Math.hypot(m.x - unit.x, m.y - unit.y) <= 9) {
        addPredictedTimedState113c(m, COLD_STATE_ID_113C, world.frameCount + coldFrames)
      }
    }
  }
  return true
}

/**
 * Master `SKILLS_UpdateActiveClientStates` (`D2Client.dll 0x6FB508E0`):
 * Invoked per-tick for BOTH players and monsters across all 6 `States.txt cltactivefunc` rows.
 */
export function updateActiveClientStates0x6FB508E0(
  world: ClientWorldInternal,
  unit: ClientUnit,
): void {
  if (unit.dead) return
  if (unit.unitType !== 'player' && unit.unitType !== 'monster') return
  const states = unit.states
  if (states.size === 0) return

  for (let i = 0; i < CLT_ACTIVE_STATE_FUNCS_113C.length; i++) {
    const entry = CLT_ACTIVE_STATE_FUNCS_113C[i]!
    if (!states.has(entry.stateId)) continue
    const { skillId, skillLevel } = resolveActiveStateSkillAndLevel(
      world,
      unit,
      entry.stateId,
      entry.defaultSkillId,
    )
    switch (entry.cltActiveFunc) {
      case 85:
        runCltDo85OpenWounds0x6FB79000(world, unit)
        break
      case 86:
        runCltDo86Sanctuary0x6FADBB50(world, unit, skillId, skillLevel)
        break
      case 87:
        runCltDo87ShiverArmor0x6FB24BE0(world, unit, skillId, skillLevel)
        break
      case 88:
        runCltDo88Attached0x6FB74960(world, unit)
        break
      case 89:
        runCltDo89VineAttack0x6FB750F0(world, unit, skillId, skillLevel)
        break
      case 90:
        runCltDo90Hurricane0x6FB79BE0(world, unit, skillId, skillLevel)
        break
    }
  }
}
