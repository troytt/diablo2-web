/**
 * `UnitAssign` event handler and self-unit state mirroring.
 */

import { unitTypeFromId, type CharClassId } from '../../../netproto/index.ts'
import { resolveUnitMonSoundRow113c } from '../../../common/audio/mon-sounds-113c.ts'
import { SEED_RollRandomNumber } from '../../../common/rng/d2-rng.ts'
import { resolveEquippedWeaponClass } from '../../../common/units/char-anim-speed.ts'
import { isSubmergeCapableMonsterHcIdx113c } from '../../../common/units/monai-113c.ts'
import { hasMonsterUMod, MON_UMOD } from '../../../common/units/monster-death-fx.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import { actOfLevel } from '../../../common/world/acts.ts'
import { getNpcPlaceholderHcIdx } from '../../../common/world/objects-meta.ts'
import {
  getObjectsTxtRecord113c,
  OBJECTS_TXT_113C,
} from '../../../common/world/objects-txt-113c.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { DEFAULT_SKILLS_113C } from '../../../common/units/default-skills-113c.ts'
import {
  applyClientMonsterInitOverlays113c,
  clearClientMonsterDeadModeOverlays113c,
  initClientMonsterSpecialTrajectory0x6FB570C0,
} from '../monster-overlays-113c.ts'
import { ClientUnit, makeUnitKey } from '../client-unit.ts'
import { applyObjectUnitFlags0x6FAD5490, resetObjectAnim } from '../object-light.ts'
import { playStateCastOverlay113c } from '../state-cast-overlay-113c.ts'
import { updateMonsterAllegiance0x6FB559E0 } from '../state-funcs-113c.ts'
import { DEAD_MERC_NAME_ID_NONE, type ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { UnitAssignEventInput } from './event-types.ts'
import {
  applyMonsterModifierEffects0x6FAD0F20,
  isHirelingMonsterClassId113c,
  resolveOwnMercId113c,
  seedMonsterInitStatsAndSkills0x6FAFD160,
} from './shared-monster-helpers.ts'
import {
  CHAR_CLASS_CODES_113C,
  clearRevivedCorpseMarks113c,
  clearUnitDeadFlag0x6FB56210,
  syncShrineInit0x6FAD46F0,
} from './shared-unit-helpers.ts'

/**
 * Mirrors a bound/replaced unit's states and stats (base + stateStats + attached shells) onto `world._self`.
 * When `replaceBaseStats` is true (e.g. `0x0B` control transfer or `0x59` full replacement), prior base stats
 * are cleared first; otherwise pre-`0x0B` `0x1D..0x1F` base stats already on `_self` are preserved.
 */
function mirrorUnitStatesAndStatsToSelf(
  world: ClientWorldInternal,
  unit: ClientUnit,
  replaceBaseStats: boolean,
): void {
  world._self.states.clear()
  for (const s of unit.states) {
    world._self.states.add(s)
  }
  if (replaceBaseStats) {
    world._self.stats.copyFrom(unit.stats)
    return
  }
  for (const st of unit.stats.entries()) {
    if (!world._self.stats.has(st.statId, st.param)) {
      world._self.stats.set(st.statId, st.value, st.param)
    }
  }
  world._self.stats.copyStateStatsFrom(unit.stats)
}

/** ItemStatCost ids whose 0xAC value adds onto the monster's base anim-rate stats (NpcMotion). */

const ASSIGN_ANIM_RATE_STATS: ReadonlySet<number> = new Set([67, 68, 69, 93, 96, 99, 102, 105])

export function handleUnitAssign(world: ClientWorldInternal, ev: UnitAssignEventInput, nowMs?: number): void {
  const rawUnitId = ev.id ?? ev.unitId
  const unitPayload =
    ev.unit ??
    (rawUnitId !== undefined && ev.unitType !== undefined
      ? {
          id: rawUnitId,
          unitType: ev.unitType,
          classId: ev.classId !== undefined ? Number(ev.classId) : -1,
          name: ev.name,
          x: ev.x ?? 0,
          y: ev.y ?? 0,
          mode: ev.mode,
          direction: ev.direction,
          lifePct: ev.lifePct,
        }
      : null)
  if (!unitPayload) {
    throw new Error('UnitAssign missing unit payload')
  }
  // S2C 0x0B GameHandshake (D2Client.dll 0x6fb5d6e0): strictly looks up an existing client unit
  // (returns without creating a phantom unit on miss), clears path direction (#10706(pPath, 0)),
  // writes controlled classId [0x6fbc991c] and gpPlayer [0x6fbcbbfc] (supporting control transfer
  // when selfId !== 0 and non-player unitTypes), and leaves unit.mode untouched.
  if (ev.source === 0x0b) {
    const existing = world.getUnit(unitPayload.unitType, unitPayload.id)
    if (!existing) {
      return
    }
    const switching =
      (world._controlledUnit !== null &&
        (world._controlledUnit.unitType !== existing.unitType ||
          world._controlledUnit.id !== existing.id)) ||
      (world.selfId !== 0 && world.selfId !== existing.id)
    if (world._controlledUnit !== null || world.selfId !== 0) {
      // 0x6fb5d70d -> 0x6fb70250 (UI_ShutdownOnGameLeave): detach previous controlled unit UI/trade/wait state.
      world._waitingForSkillUpdate = false
      if (switching) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        // 0x6FB702B8 -> 0x6FB09740 (Trade_CloseAndCleanup) & UI panel teardown on controlled-unit detach.
        world._trade.active = false
        world._trade.panelOpen = false
        world._trade.tradeState = 0
        world._trade.pendingModal = null
        world._trade.selfAccepted = false
        world._trade.partnerAccepted = false
        world._trade.acceptDisabled = false
        world._trade.selfGold = 0
        world._trade.partnerGold = 0
        world._containers.clearTrade()
        world._containers.clearShop()
        world._inventoryMode = 0
        world._waypointOpen = false
        world._waypointUnitId = null
        if (world._npcInteraction.npcId !== null) {
          world.npcMotion.setNpcInteractionLock(world._npcInteraction.npcId, false)
        }
        world._npcInteraction = {
          npcId: null,
          unitType: undefined,
          window: 'none',
          activeWindow: 'none',
          stashOpen: false,
          cubeOpen: false,
        }
      }
    }
    // 0x6fb5d712..0x6fb5d718: D2Common.#10706(pUnit->pPath, 0) resets unit direction to 0.
    existing.setDirection(0)
    // 0x6fb5d71d..0x6fb5d734: [0x6fbc991c] = (u8)dwClassId, [0x6fbcbbfc] = pUnit.
    world._controlledUnitClassId = existing.classId & 0xff
    world._controlledUnit = { unitType: existing.unitType, id: existing.id }
    world.selfId = existing.id
    world._self.unitId = existing.id
    world._containers.setSelfMercId(resolveOwnMercId113c(world))
    if (switching) {
      world._predictedSelfAuraState = null
    }
    mirrorUnitStatesAndStatsToSelf(world, existing, switching)
    if (existing.unitType === 'player') {
      if (existing.name) {
        world._self.name = existing.name
      }
      if (existing.classId >= 0 && existing.classId <= 6) {
        world._self.charClass = existing.classId as CharClassId
        if (switching || world._self.defaultSkills.size === 0) {
          world._self.defaultSkills.clear()
          const code = CHAR_CLASS_CODES_113C[existing.classId]!
          for (const id of DEFAULT_SKILLS_113C[code]) world._self.defaultSkills.set(id, 1)
        }
      }
      if (existing.x !== 0 || existing.y !== 0) {
        world._self.x = existing.x
        world._self.y = existing.y
        world._self.targetX = existing.x
        world._self.targetY = existing.y
      }
      const dead = existing.mode === 0 || existing.mode === 17
      world._isSelfDead = dead
      world._self.isDead = dead
      world._self.mode = existing.mode
      world._self.moving = existing.mode === 2 || existing.mode === 3 || existing.mode === 6
      world.reconcileOwnMercOwnerAndPosition(world._self.x, world._self.y)
    } else {
      if (existing.x !== 0 || existing.y !== 0) {
        world._self.x = existing.x
        world._self.y = existing.y
        world._self.targetX = existing.x
        world._self.targetY = existing.y
      }
      world._isSelfDead = existing.dead
      world._self.isDead = existing.dead
      world._self.mode = existing.mode
      world._self.moving = false
    }
    return
  }
  const assignUnitType = unitTypeFromId(unitPayload.unitType)
  const key = makeUnitKey(assignUnitType, unitPayload.id)
  let unit = world._units.get(key)
  // D2Client.dll 0x6FB57780 (0x6fb577e1..0x6fb5783f) & 0x6FB5E66B: validate monster classId in [0, 734)
  // BEFORE discarding an existing unit or inserting into _units, dropping invalid 0xAC cleanly with
  // zero half-initialized orphan entries. Sibling pre-insert guard for objects (0x6FB575C0, [0, 573)).
  if (assignUnitType === 'monster') {
    const cid = unitPayload.classId
    if (
      !Number.isInteger(cid) ||
      cid >= MONSTATS_113C_ROWS.length ||
      (cid < 0 && (ev.source === 0xac || !unit))
    ) {
      return
    }
  } else if (assignUnitType === 'object') {
    const cid = unitPayload.classId
    if (
      !Number.isInteger(cid) ||
      cid >= OBJECTS_TXT_113C.length ||
      (cid < 0 && (ev.source === 0x51 || !unit))
    ) {
      return
    }
    const objRecPre = cid >= 0 ? OBJECTS_TXT_113C[cid] : undefined
    const maxObjModes = objRecPre?.lit.length ?? 8
    if (
      unitPayload.mode !== undefined &&
      (!Number.isInteger(unitPayload.mode) || unitPayload.mode < 0 || unitPayload.mode >= maxObjModes)
    ) {
      return
    }
  }
  // D2Client.dll 0x6FB57780..0x6FB57888 (own hireling reuse) vs 0x6FB57360 (server unit replace):
  // For the local player's existing active hireling (petType==7), 1.13c reuses the existing unit + DynamicPath,
  // frees old overlays, and skips reallocating. For any other existing monster (including same-classId 0xAC),
  // object (0x51), player (0x59), or tile, 0x6FB57360 runs full teardown (0x6FB56EF0) and allocates a fresh unit.
  const reuseOwnHirelingUnit = Boolean(
    unit &&
      unit.unitType === 'monster' &&
      world.isOwnRosterMercUnitId(unit.id) &&
      (unitPayload.classId < 0 || unit.classId === unitPayload.classId),
  )
  const replacedMonsterUnit = Boolean(
    unit &&
      unit.unitType === 'monster' &&
      !reuseOwnHirelingUnit &&
      (ev.source === 0xac || (unitPayload.classId >= 0 && unit.classId !== unitPayload.classId)),
  )
  const replacedObjectUnit = Boolean(unit && unit.unitType === 'object' && ev.source === 0x51)
  const replacedPlayerUnit = Boolean(unit && unit.unitType === 'player' && ev.source === 0x59)
  const replacedTileUnit = Boolean(unit && unit.unitType === 'tile')
  const prevHadObjectLoopSound = Boolean(
    unit &&
      unit.unitType === 'object' &&
      ((unit.objectLoopSoundId ?? 0) > 0 || world._soundLoopObjectIds?.has(unit.id)),
  )
  const prevObjectPos =
    unit && unit.unitType === 'object' ? { x: unit.x, y: unit.y } : undefined
  if (reuseOwnHirelingUnit && unit) {
    // 0x6FB57830..0x6FB57888: reuse existing own-merc unit + DynamicPath, free gfx/overlays.
    unit.overlays = []
  } else if (replacedMonsterUnit && unit) {
    unit.clearQueuedPackets()
    world.npcMotion.removeMonster(unit.id)
    world._deadSoundUnitIds.delete(unit.id)
    if (unit.id !== 0 && world._npcInteraction.unitType !== 2 && world._npcInteraction.npcId === unit.id) {
      world._npcInteraction = {
        ...world._npcInteraction,
        npcId: null,
        infoNpcId: null,
        unitType: undefined,
        window: 'none',
        activeWindow: 'none',
      }
    }
    world.pushSoundRequest({
      kind: 'unit-loop-stop',
      unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
      x: unit.x,
      y: unit.y,
    })
    world.pushSoundRequest({
      kind: 'unit-sounds-detach',
      unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
      x: unit.x,
      y: unit.y,
      forceStop: false,
    })
    unit = undefined
  } else if (replacedObjectUnit && unit) {
    unit.clearQueuedPackets()
    world.clearObjectCollisionFootprint(key)
    world._soundLoopObjectIds?.delete(unit.id)
    if (unit.id !== 0 && world._npcInteraction.unitType === 2 && world._npcInteraction.npcId === unit.id) {
      world.clearObjectNpcInteraction(unit.id)
    }
    world.pushSoundRequest({
      kind: 'unit-sounds-detach',
      unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
      x: unit.x,
      y: unit.y,
      forceStop: false,
    })
    unit = undefined
  } else if (replacedPlayerUnit && unit) {
    const isLocalReplaced = world.selfId !== 0 && unit.id === world.selfId
    if (isLocalReplaced) {
      world._self.states.clear()
      world._self.stats.clear()
      world._predictedSelfAuraState = null
    }
    unit.clearQueuedPackets()
    world._playerPathUnits.delete(unit.id)
    world._setBonusStatesByPlayerId.delete(unit.id)
    world.pushSoundRequest({
      kind: 'unit-loop-stop',
      unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y, ...(isLocalReplaced ? { isLocalPlayer: true } : {}) },
      x: unit.x,
      y: unit.y,
    })
    world.pushSoundRequest({
      kind: 'unit-sounds-detach',
      unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y, ...(isLocalReplaced ? { isLocalPlayer: true } : {}) },
      x: unit.x,
      y: unit.y,
      forceStop: false,
    })
    unit = undefined
  } else if (replacedTileUnit && unit) {
    unit.clearQueuedPackets()
    unit = undefined
  }
  const existed = unit !== undefined
  const wasDeadBeforeAssign = unit?.dead ?? false
  const prevMode = unit?.mode
  if (!unit) {
    unit = new ClientUnit(unitPayload)
    // D2Client.dll 0x6FB5764E..0x6FB5766E: set expansion flag bit 25 (0x2000000) only when expansion is true; clear in Classic.
    unit.flagsEx = (world.expansion ? (unit.flagsEx | 0x2000000) : (unit.flagsEx & ~0x2000000)) >>> 0
    const spawnArea =
      unit.x !== 0 || unit.y !== 0
        ? world.resolveAreaFromRevealedRooms(unit.x, unit.y) || world.areaId
        : world.areaId
    unit.act = spawnArea > 0 ? Math.max(0, actOfLevel(spawnArea) - 1) : world.act
    world._units.set(key, unit)
  } else {
    unit.updateFromSnapshot(unitPayload)
    if (
      unit.unitType === 'monster' &&
      wasDeadBeforeAssign &&
      (unitPayload.lifePct ?? unit.lifePct) > 0 &&
      unitPayload.mode !== 0 &&
      unitPayload.mode !== 12
    ) {
      unit.dead = false
      unit.deathFxTriggered = false
      world._deadSoundUnitIds.delete(unit.id)
      clearRevivedCorpseMarks113c(unit)
    }
  }
  // D2Client.dll 0x6FB57780 (0x6FB57AC5..0x6FB57B5B -> 0x6FAD1B10): attach pet.ownerId from roster BEFORE
  // seedUnitFromActiveRoom -> initMonsterPaletteIndex so necroskeleton (363) / necromage (364) resolve friendly palette.
  if (unit.unitType === 'monster') {
    const prePet = world._pets.get(unit.id)
    if (prePet && (prePet.classId === 0 || unit.classId === 0 || prePet.classId === unit.classId)) {
      unit.ownerType = 'player'
      unit.ownerId = prePet.ownerId
      const ownerPlr = world.getUnit('player', prePet.ownerId)
      const explicitOwnerWClass =
        (ownerPlr as { weaponClass?: string } | undefined)?.weaponClass ??
        (ownerPlr as { wclass?: string } | undefined)?.wclass
      const ownerEquip =
        prePet.ownerId === world.selfId && world.selfId !== 0
          ? Array.from(world._containers.equipment.values())
          : Array.from(world.resolvePlayerActiveEquipment(prePet.ownerId, false) ?? [])
      const ownerWClass =
        explicitOwnerWClass ??
        (ownerEquip.length > 0 ? resolveEquippedWeaponClass(ownerEquip) : undefined)
      if (ownerWClass) {
        unit.ownerWeaponClass = ownerWClass
      }
    }
  }
  world.seedUnitFromActiveRoom(unit, existed)
  // D2Client.dll 0x6FAFD160 (MONSTER_InitClientStats, called from 0x6FB57780 S2C 0xAC monster creation):
  // STATLIST_SetUnitStat(pMonster, STAT_LEVEL = 12, pMonStatsTxt->nLevel[nDifficulty], 0).
  const hasSavedOwnMercLevel =
    unit.unitType === 'monster' &&
    world._merc !== null &&
    unit.id === world._merc.mercId &&
    world._merc.stats.has(12)
  if (!existed && unit.unitType === 'monster') {
    const monRow = MONSTATS_113C_ROWS[unit.classId]
    if (monRow) {
      const diffIdx = Math.max(0, Math.min(2, world.difficulty | 0)) as 0 | 1 | 2
      if (!hasSavedOwnMercLevel) {
        const baseMlvl = monRow.level[diffIdx] ?? 0
        if (baseMlvl > 0) {
          unit.stats.set(12, baseMlvl)
        }
      }
      // 0x6FAFD160: seed 6 difficulty resists (36,37,39,41,43,45), 8 skills, and fixed initial facings (Hydra/Valkyrie/etc.).
      seedMonsterInitStatsAndSkills0x6FAFD160(world, unit, true)
    }
    // 0x6FAFD428 -> 0x6FAD0F20: apply MonUMod init modifiers on S2C 0xAC creation (Stone Skin AC*2, resist bonuses, light, MonTeleport).
    if (unit.bossMods && unit.bossMods.length > 0 && unit.bossMods[0] !== 0) {
      applyMonsterModifierEffects0x6FAD0F20(world, unit, unit.bossMods)
    }
  }
  if (typeof unitPayload.level === 'number' && Number.isFinite(unitPayload.level) && unitPayload.level > 0) {
    unit.stats.set(12, Math.trunc(unitPayload.level))
  }
  // D2Client.dll 0x6fb5e678..0x6fb5e70b (S2C 0xAC monster init):
  // - Skip SetStat(7, 0x8000) / SetStat(6, life << 8) for local player's own hireling (#11104 + pet list 0x6fbcc4d4).
  // - Clear UNITFLAGEX_NODRAW (0x40000 at unit+0xc8) for hirelings assigned in mode 1 (MONMODE_NEUTRAL).
  // - Always initialize stat 0x148 (328) = (u16)(x + y) on the monster unit.
  if (unit.unitType === 'monster') {
    const isHirelingMon = isHirelingMonsterClassId113c(unit.classId)
    const isOwnMercFor0xAC = isHirelingMon && world.isOwnRosterMercUnitId(unit.id)
    if (!isOwnMercFor0xAC) {
      unit.stats.set(7 /* STAT_MAXHP */, 0x8000, 0)
      unit.stats.set(6 /* STAT_HITPOINTS */, ((unit.lifePct & 0xff) << 8) | 0, 0)
    }
    const resolvedAssignMode =
      unitPayload.mode !== undefined ? unitPayload.mode : unit.lifePct <= 0 ? 12 : 1
    if (isHirelingMon && resolvedAssignMode === 1) {
      unit.clientNoDraw = false
    }
    unit.stats.set(0x148, (Math.trunc(unit.x) + Math.trunc(unit.y)) & 0xffff, 0)
  }
  if (unit.unitType === 'player' && !existed) {
    // D2Client.dll 0x6fac924b..0x6fac926a (CreatePlayer via 0x59 AssignPlayer):
    // initialize base stats 68 (attackrate)=100, 67 (velocitypercent)=100, 69 (other_animrate)=100
    // before applying any optional synthetic snapshot stats.
    unit.stats.set(68, 100, 0)
    unit.stats.set(67, 100, 0)
    unit.stats.set(69, 100, 0)
  }
  // S2C 0xAC trailing stat list (D2Client.dll 0x6fb5e73c..0x6fb5e85a): each Send-Other stat is added to the
  // new monster's stat list (#10930 / #10442 / #10188), e.g. velocitypercent / attackrate / alignment / fade.
  // Anim-rate stats (67/68/69/93/96/99/102/105) are summed onto the base list by the motion layer
  // (NpcMotion.applyAssignStatList); the others (alignment 172, fade 181, ...) are stored as sent.
  if (unitPayload.stats) {
    for (const st of unitPayload.stats) {
      if (!ASSIGN_ANIM_RATE_STATS.has(st.statId)) {
        unit.stats.set(st.statId, st.value, st.param)
      }
    }
  }
  if (unitPayload.mode === undefined) {
    if (unit.unitType === 'player') {
      unit.mode = isTownLevel(world.areaId) ? 5 : 1
    } else if (unit.unitType === 'monster') {
      unit.mode = unit.lifePct <= 0 ? 12 : 1
    }
  }
  // Note: D2Client.dll 0x6fb5e648 passes 4-bit nMode verbatim (preserving S1=8, S2=9, etc. without clamping to 1).
  if (unit.unitType === 'object') {
    // S2C 0x51 object init (0x6fad5490): a new unit has no light (unit+0x64 = 0, 0x6fad54ad) and #10595 runs for
    // the packet mode (0x6fad556a). A 0x51 for an existing (type, id) replaces the unit (0x6fb57360), so the light
    // and packet queue restart too. The session then applies the EnvEffect switch or `Lit[mode]` (0x6fad564e).
    const objectRecord = getObjectsTxtRecord113c(unit.classId)
    unit.clearQueuedPackets()
    unit.objectLight = null
    // The replaced unit starts with zeroed ClientFn fields ([unit+0xD4] / [unit+0xC8], 0x6fb57444).
    unit.clientFnTimer = 0
    unit.clientFnInit = 0
    // The replaced unit has no handled sound mode yet (unit +0x70 = 0): 0x6fad37e0 plays no one-shot for it,
    // and replacing an existing object frees its prior sound handles (0x6fb57360 -> 0x6fb56d61 -> 0x6fad3120, #998).
    if (prevHadObjectLoopSound) {
      const stopX = prevObjectPos?.x ?? unit.x
      const stopY = prevObjectPos?.y ?? unit.y
      world.pushSoundRequest({
        kind: 'unit-loop-stop',
        unit: { unitType: 'object', id: unit.id, x: stopX, y: stopY },
        x: stopX,
        y: stopY,
      })
    }
    unit.objectSoundMode = undefined
    unit.objectLoopSoundId = undefined
    if (Number.isInteger(unit.mode) && unit.mode >= 0 && unit.mode < objectRecord.lit.length) {
      resetObjectAnim(unit, objectRecord)
    }
    // D2Client.dll 0x6FAD5490 (AllocObjectData): initialize 1.13c unit flags
    // 0x02 (Selectable[mode]), 0x04 (IsAttackable0), 0x20 (!BlocksLight[mode]), 0x100000 (OrderFlag[mode]==1),
    // without clobbering S2C 0x51 byte-13 interactType carried in unit.flags for shrines/portals.
    const allocObjFlags = applyObjectUnitFlags0x6FAD5490(
      unit.classId,
      unit.mode,
      unit.flags & ~0xff,
      true,
    )
    unit.objectUnitFlags = allocObjFlags
    if (unit.interactType === undefined && unit.flags === 0) {
      unit.flags = allocObjFlags
    }
    // D2Client.dll 0x6fb57605..0x6fb57622: bind Shrines.txt record (#10403/#10128) & run 0x6fad46f0 -> 0x6fad5950.
    syncShrineInit0x6FAD46F0(world, unit)
    // D2Client.dll 0x6FB575C0 & 0x6FAD55A9..0x6FAD55E6: initialize portal destination areaId from byte @0x0D
    // (interactType) on 0x51, or default from active level's Act (when areaId > 0) for class 59/60 portals.
    if (
      (unit.classId === 59 ||
        unit.classId === 60 ||
        unit.classId === 298 ||
        unit.classId === 342 ||
        unit.classId === 563 ||
        unit.classId === 569 ||
        objectRecord.operateFn === 23 ||
        objectRecord.operateFn === 26) &&
      unit.interactType !== undefined &&
      unit.interactType > 0
    ) {
      unit.portalAreaId = unit.interactType
    } else if (unit.classId === 59 && world.areaId > 0 && (!unit.portalAreaId || unit.portalAreaId <= 0)) {
      const actIdx = Math.max(0, Math.min(4, actOfLevel(world.areaId) - 1))
      unit.portalAreaId = ([1, 40, 75, 103, 109] as const)[actIdx] ?? 1
    } else if (unit.classId === 60 && world.areaId > 0 && (!unit.portalAreaId || unit.portalAreaId <= 0)) {
      unit.portalAreaId = world.areaId === 38 ? 4 : 38
    }
    // D2Client.dll 0x6FB57400 -> 0x6FAD5B70 (Objects.txt HasOverlay): post-insert looping object overlays:
    // (1) Overlay #71 (0x47, 'multigleam') in mode 0 on all 8 sparkly chests (354..356, 397, 405..407, 455);
    // (2) Overlay #182 (0xB6, 'horadric_light') on taintedsunaltar (149, mode 1) and orifice (152, any mode).
    if (
      unit.mode === 0 &&
      (unit.classId === 354 ||
        unit.classId === 355 ||
        unit.classId === 356 ||
        unit.classId === 397 ||
        unit.classId === 405 ||
        unit.classId === 406 ||
        unit.classId === 407 ||
        unit.classId === 455)
    ) {
      if (!unit.overlays.some((o) => o.token.toLowerCase() === 'multigleam')) {
        world.attachUnitOverlay(unit, 'multigleam', true)
      }
    } else if ((unit.classId === 149 && unit.mode === 1) || unit.classId === 152) {
      if (!unit.overlays.some((o) => o.token.toLowerCase() === 'horadric_light')) {
        world.attachUnitOverlay(unit, 'horadric_light', true)
      }
    }
    if (!existed || unit.mode !== prevMode || unit.modeStartedAtMs === undefined) {
      const objNow = world.resolveEventNowMs(nowMs)
      unit.modeStartedAtMs = objNow
      unit.animStartedAtMs = objNow
      unit.modeElapsedMs = 0
      if (unit.mode === 1 && objectRecord.isDoor !== 0) {
        // Doors only: DoorAnim 0x6fad5400 is not ported, so the port keeps its timed 1 → 2 for them. Every
        // other object leaves mode 1 through the 1.13c animation tick (tickObjectAnim).
        const objMeta = unit.objectMeta
        const opFrames = objMeta?.frameCnt?.[1] || 15
        const opDelta = objMeta?.frameDelta?.[1] || 200
        const durationMs = Math.ceil(((opFrames * 256) / opDelta) * 40)
        unit.modeDurationMs = durationMs
        unit.modeUntilMs = objNow + durationMs
      } else {
        unit.modeDurationMs = undefined
        unit.modeUntilMs = undefined
      }
    }
  }
  if (unit.unitType === 'object') {
    const placeholderHcIdx = getNpcPlaceholderHcIdx(unit.classId)
    if (placeholderHcIdx !== undefined) {
      unit.hidden = world.hasActiveMonsterNpc(placeholderHcIdx)
    }
    world.updateObjectCollisionFootprint(unit)
  }
  unit.moving = false
  unit.moveMode = 'stop'
  if (unit.unitType === 'monster') {
    world._monsters.set(unit.id, unit)
    if (unit.dead || unit.mode === 0 || unit.mode === 12 || unit.lifePct <= 0) {
      unit.deathFxTriggered = true
      if (unit.id > 0) {
        world._deadSoundUnitIds.add(unit.id)
      }
    } else if (!existed && !unit.dead && unit.mode !== 0 && unit.mode !== 12 && unit.lifePct > 0) {
      world._deadSoundUnitIds.delete(unit.id)
      // D2Client.dll 0x6FB57B99: calls 0x6FAD3170(unit, monRow.init) unconditionally (including town NPCs).
      const monRow = resolveUnitMonSoundRow113c(unit)
      if (monRow && monRow.init > 0) {
        world.pushSoundRequest({
          soundId: monRow.init,
          unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
      }
    }
    if (
      !unit.dead &&
      unit.tempSummonExpireTick === undefined &&
      hasMonsterUMod(unit, MON_UMOD.TEMPSUMMON)
    ) {
      unit.tempSummonExpireTick = world.frameCount + 500
    }
    if (isTownNpcHcIdx(unit.classId)) {
      world.reconcileNpcPlaceholderObjects(unit.classId)
    }
    if (world._pendingWantsInteractUnitIds.delete(unit.id)) {
      unit.wantsInteract = true
    }
    if (unit.id < 900000 && unit.classId >= 351 && unit.classId <= 353) {
      for (const m of world._monsters.values()) {
        if (m.id >= 920000 && m.classId >= 351 && m.classId <= 353) {
          world._units.delete(m.key)
          world._monsters.delete(m.id)
          world._pets.delete(m.id)
          world.npcMotion.removeMonster(m.id)
        }
      }
    }
    if (unit.id < 900000 && (unit.classId === 356 || unit.classId === 357)) {
      for (const m of world._monsters.values()) {
        if (m.id !== unit.id && m.classId === unit.classId && m.id >= 900000) {
          world._units.delete(m.key)
          world._monsters.delete(m.id)
          world._pets.delete(m.id)
          world.npcMotion.removeMonster(m.id)
        }
      }
      if (!unit.ownerType) unit.ownerType = 'player'
      if (!unit.ownerId) unit.ownerId = world.selfId || 1
      if (!unit.dead) {
        if (unit.classId === 356) {
          if (!unit.name) unit.name = 'Decoy'
          if (!unit.nameZh) unit.nameZh = '诱饵'
          unit.states.add(63)
          if (!existed && !unit.overlays.some((o) => o.token === 'dopllezon_appear')) {
            world.attachUnitOverlay(unit, 'dopllezon_appear', false)
          }
        } else if (unit.classId === 357) {
          if (!unit.name) unit.name = 'Valkyrie'
          if (!unit.nameZh) unit.nameZh = '女武神'
          unit.states.add(93)
          if (!existed) {
            playStateCastOverlay113c(world, unit, 93)
          }
          if (!unit.overlays.some((o) => o.token === 'valkyrie')) {
            world.attachUnitOverlay(unit, 'valkyrie', true)
          }
        }
      }
    }
    if (unit.dead) {
      if (existed && !wasDeadBeforeAssign) {
        unit.diedAtMs = world._timeMs
      }
      unit.lifePct = 0
      unit.moveMode = 'stop'
      unit.targetX = unit.x
      unit.targetY = unit.y
      unit.setDirection(unit.direction)
    } else {
      unit.diedAtMs = undefined
    }
    if (unit.classId === 0) {
      const knownClassId = world.resolveKnownMonsterClassId(unit.id)
      if (knownClassId > 0) {
        unit.classId = knownClassId
      }
    }
    if (
      unit.x === 0 &&
      unit.y === 0 &&
      (world.isOwnMercUnitId(unit.id) || world.isOwnPetUnitId(unit.id)) &&
      (world._self.x !== 0 || world._self.y !== 0)
    ) {
      unit.x = world._self.x
      unit.y = world._self.y
      unit.targetX = world._self.x
      unit.targetY = world._self.y
    }
    if (!reuseOwnHirelingUnit || !world.npcMotion.getUnit(unit.id)) {
      world.npcMotion.spawnMonster({
        unitId: unit.id,
        classId: unit.classId,
        x: unit.x,
        y: unit.y,
        mode: unit.mode,
        direction: unit.direction,
        lifePct: unit.lifePct,
        isDead: unit.dead,
        ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
      })
    } else if (unit.x !== 0 || unit.y !== 0) {
      const existingNpc = world.npcMotion.getUnit(unit.id)
      if (existingNpc) {
        existingNpc.lifeByte = unit.lifePct
      }
      world.npcMotion.reassignMonster(unit.id, unit.x, unit.y)
    }
    if (unit.mode === 14 && isSubmergeCapableMonsterHcIdx113c(unit.classId)) {
      // Pre-submerged water-pool monsters (`TE`/`TN`/`FD`) assigned directly in `MONMODE_SEQUENCE (14)`
      // start calmly underwater on the final sequence frame (`s1` frame `0`) rather than replaying a sink animation.
      const preSubmergedStartMs = world.resolveEventNowMs(nowMs) - 10_000
      unit.animStartedAtMs = preSubmergedStartMs
      unit.modeStartedAtMs = preSubmergedStartMs
    }
    if (unitPayload.stats) {
      // 0xAC Send-Other stats live in their own stat list (flag 0x40, D2Client.dll 0x6fb5e803..0x6fb5e841) on
      // top of the base list (stat67 = 75, stat68 = stat69 = 100 at 0x6fafd1ff..0x6fafd21e); unit stat reads
      // sum both lists, so the motion copies add the sent values.
      world.npcMotion.applyAssignStatList(unit.id, unitPayload.stats)
      for (const st of unitPayload.stats) {
        if (st.statId === 172 && (st.param ?? 0) === 0) {
          updateMonsterAllegiance0x6FB559E0(world, unit, unit.alignment ?? 4, st.value)
        }
      }
    }
    const pendingMercStats = world._pendingMercStats.get(unit.id)
    if (pendingMercStats) {
      for (const [statId, val] of pendingMercStats) {
        if (!unit.stats.has(statId)) {
          unit.stats.set(statId, val)
        }
      }
    }
    if (
      world._merc &&
      unit.id === world._merc.mercId &&
      !(world._merc.classId > 0 && unit.classId > 0 && world._merc.classId !== unit.classId)
    ) {
      if (world._merc.classId === 0 && unit.classId > 0) {
        world._merc.classId = unit.classId
      }
      for (const [statId, val] of world._merc.stats) {
        if (!unit.stats.has(statId)) {
          unit.stats.set(statId, val)
        }
      }
      for (const st of unit.stats.entries()) {
        if (st.statId === 0x148) continue
        world._merc.stats.set(st.statId, st.value)
        if (st.statId === 13) {
          world._merc.exp = st.value
        }
      }
      // D2Client.dll 0x6fb5e678..0x6fb5e6dc: 0xAC skips SetStat(7,0x8000)/SetStat(6,life<<8)
      // for the local player's own hireling, so never overwrite or delete stat 6 here.
      world._merc.lifePct = unit.lifePct
      world._merc.lifePctScale = 128
      if (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12) {
        world._merc.isDead = true
      } else if (world._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
        // A live 0xAC assign never clears the 0x9B dead-hireling record (`word [0x6fba23e8]`); only
        // `0x9B(0xFFFF)` does, so a stale pre-death life byte cannot hide NPC Resurrect.
        world._merc.isDead = false
        world._merc.reviveCost = 0
      }
      if (!world._pets.has(unit.id)) {
        world._pets.set(unit.id, {
          unitId: unit.id,
          petType: 7,
          classId: unit.classId,
          ownerId: world._merc.ownerId || world.selfId,
          lifePct: unit.lifePct,
          lifePctScale: 128,
          isDead: world._merc.isDead,
        })
      }
    }
    const pet = world._pets.get(unit.id)
    if (pet) {
      if (pet.classId > 0 && unit.classId > 0 && pet.classId !== unit.classId) {
        // Unit ID was reused by the server for an unrelated monster; evict stale pet entry.
        world._pets.delete(unit.id)
      } else {
        if (pet.classId === 0 && unit.classId > 0) {
          ;(pet as { classId: number }).classId = unit.classId
        }
        pet.lifePct = unit.lifePct
        pet.lifePctScale = 128
        if (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12) {
          pet.isDead = true
        } else {
          pet.isDead = false
        }
        // S2C 0x7A/0x81 roster (D2Client pet list 0x6FBCC4D4): pPet->dwOwnerId & hireling name/seed.
        unit.ownerType = 'player'
        unit.ownerId = pet.ownerId
        if (pet.petType === 7 || (world._merc !== null && world._merc.mercId === unit.id)) {
          if (pet.name !== undefined) unit.name = pet.name
          if (pet.nameZh !== undefined) unit.nameZh = pet.nameZh
          if (pet.arg0 !== undefined) unit.nameSeed = pet.arg0
          // D2Client.dll 0x6fb5e664 -> 0x6fb57780 -> 0x6fb57bdc -> 0x6fafef6d:
          // `or dword ptr [pUnit+0xc4], 0x202` for any petType === 7 hireling (local or remote)
          // on 0xAC unit creation (`0x81 -> 0xAC` and `0x0A -> 0xAC` ordering).
          unit.flags = (unit.flags | 0x202) >>> 0
          const hirelingMotion = world.npcMotion.getUnit(unit.id)
          if (hirelingMotion) {
            hirelingMotion.dwFlags = (hirelingMotion.dwFlags | 0x202) >>> 0
          }
        }
      }
    }
    // D2Client.dll 0x6FB570C0: runs unconditionally for every newly created monster (including 3D trajectories
    // for boneprison1..4, izualghost, tyrael3, and special overlays even in mode 0/DT).
    if (!existed) {
      const specialTraj = initClientMonsterSpecialTrajectory0x6FB570C0(unit)
      if (specialTraj.syncTyraelRoomMissile) {
        for (const other of world._units.values()) {
          if (other.unitType === 'missile' && other.classId === 625) {
            other.targetX = unit.x
            other.targetY = unit.y
          }
        }
      }
      applyClientMonsterInitOverlays113c(unit, () => world._nextOverlayId++)
      if (unit.mode === 12) {
        clearClientMonsterDeadModeOverlays113c(unit)
      }
    } else if ((prevMode === 0 || prevMode === 12) && !unit.dead && unit.lifePct > 0) {
      clearRevivedCorpseMarks113c(unit)
      applyClientMonsterInitOverlays113c(unit, () => world._nextOverlayId++)
    } else if (unit.mode === 12) {
      clearClientMonsterDeadModeOverlays113c(unit)
    }
  }

  const isSelfPlayer =
    unit.unitType === 'player' &&
    (world.selfId !== 0 ? unit.id === world.selfId : ev.isSelf === true)

  if (unit.unitType === 'player' && unit.classId >= 0 && unit.classId <= 6 && unit.defaultSkills.size === 0) {
    // D2Client 0x6FAC91E0 -> D2Common.#10506: every player unit (local and remote) gets Attack + CharStats Skill 1..10.
    const code = CHAR_CLASS_CODES_113C[unit.classId]!
    for (const id of DEFAULT_SKILLS_113C[code]) unit.defaultSkills.set(id, 1)
  }

  if (unit.unitType === 'player' && !existed) {
    // D2Client.dll 0x6FAC9310..0x6FAC9335: randomize initial remote player direction via LCG & 0x3F.
    if (!isSelfPlayer && unitPayload.direction === undefined) {
      const randDir = SEED_RollRandomNumber(unit.seed) & 0x3f
      unit.setDirection(randDir)
    }
    // D2Client.dll 0x6FAC91E0: dead-spawn player corpse collision footprint (pattern 5, mask 0x8000).
    if (unit.mode === 0 || unit.mode === 17) {
      unit.collisionPattern = 5
      unit.footprintCollisionMask = 0x8000
    }
    // D2Client.dll 0x6FAC90B0: refresh COF/components of nearby state-0x3F monsters on player spawn.
    for (const m of world._monsters.values()) {
      if (m.states.has(0x3f)) {
        m.componentRefreshSeq++
      }
    }
  }

  if (isSelfPlayer) {
    if (world.selfId === 0 && ev.isSelf === true) {
      world.selfId = unit.id
      world._self.unitId = unit.id
      world._containers.setSelfMercId(resolveOwnMercId113c(world))
    }
    mirrorUnitStatesAndStatsToSelf(world, unit, replacedPlayerUnit)
    if (unitPayload.name !== undefined) {
      world._self.name = unitPayload.name
    } else if (unit.name) {
      world._self.name = unit.name
    }
    if (unit.classId >= 0 && unit.classId <= 6) {
      world._self.charClass = unit.classId as CharClassId
      // D2Client 0x6FAC91E0 -> D2Common #10506: the new player unit gets Attack + CharStats Skill 1..10.
      if (world._self.defaultSkills.size === 0) {
        const code = CHAR_CLASS_CODES_113C[unit.classId]!
        for (const id of DEFAULT_SKILLS_113C[code]) world._self.defaultSkills.set(id, 1)
      }
    }
    if (replacedPlayerUnit || unit.x !== 0 || unit.y !== 0) {
      world._self.x = unit.x
      world._self.y = unit.y
      world._self.targetX = unit.x
      world._self.targetY = unit.y
    }
    if (unit.mode === 0 || unit.mode === 17) {
      world._isSelfDead = true
      world._self.isDead = true
    } else {
      world._isSelfDead = false
      world._self.isDead = false
      if ((unit.flags & 0x10000) !== 0) {
        clearUnitDeadFlag0x6FB56210(unit)
      }
    }
    world._self.mode = unit.mode
    world._self.moving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
    world.reconcileOwnMercOwnerAndPosition(world._self.x, world._self.y)
  }
  if (unit.unitType === 'player') {
    if (unit.mode !== 0 && unit.mode !== 17 && (unit.flags & 0x10000) !== 0) {
      clearUnitDeadFlag0x6FB56210(unit)
    }
    world.syncPlayerSetBonusStates(unit.id)
    const existingRoster = world._party.get(unit.id)
    if (existingRoster) {
      if (!existingRoster.charName && unit.name) {
        existingRoster.charName = unit.name
      }
      if (existingRoster.charClass === undefined && unit.classId >= 0 && unit.classId <= 6) {
        existingRoster.charClass = unit.classId
      }
      const statLvl = unit.stats.get(12)
      if (existingRoster.charLevel === undefined && statLvl !== undefined && statLvl > 0) {
        existingRoster.charLevel = statLvl
      }
      if (
        (existingRoster.areaId === undefined || existingRoster.areaId === 0) &&
        (unit.x !== 0 || unit.y !== 0)
      ) {
        const unitArea = world.resolveAreaFromRevealedRooms(unit.x, unit.y) || world.areaId
        if (unitArea > 0) {
          existingRoster.areaId = unitArea
          existingRoster.levelId = unitArea
        }
      }
    }
  }
}
