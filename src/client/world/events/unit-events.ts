/**
 * Unit remove, reassign, overlay, hover-text clear, mode-dispatch, and monster-special event handlers.
 */

import {
  MONSTATS_HCIDX_COUNT,
  unitTypeFromId,
  type UnitType,
  type UnitTypeId,
} from '../../../netproto/index.ts'
import { OVERLAY_TXT_ROWS } from '../../../common/data/overlay-txt-rows.ts'
import {
  D2Common_10214,
  PATH_SetFootprintCollisionMask,
  PATH_SetMoveTestCollisionMask,
} from '../../../common/path/index.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import { actOfLevel } from '../../../common/world/acts.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import {
  isSkillsTxtRow113c,
  skillHasWarp113c,
} from '../../../common/skills/skill-input-predicates-113c.ts'
import { makeUnitKey, type ClientUnit } from '../client-unit.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type {
  ServerEventOf,
  UnitHoverTextClearEventInput,
  UnitModeEventInput,
  UnitRemoveEventInput,
} from './event-types.ts'
import { findWorldItemById, pruneDeactivatedItemId } from './shared-item-helpers.ts'

 // 2531 (D2Client.dll 0x6fb76472)

const WARP_FADE_DURATION_MS_113C = 0x1f4

 // 500 ms (D2Client.dll 0x6fac0ea6)

const PLAYER_COLLISION_MASK_113C = 0x1c09

 // D2Common.#11164 (0x6fb5f6c2 / 0x6fb76104)

const MONSTER_FOOTPRINT_MASK_113C = 0x100

/**
 * `D2Client.dll 0x6FB5F687..0x6FB5F6EB`: refresh `pUnit->nAct` (`+0x18`) and player `0x1c09` / live monster `0x100` collision masks.
 */
function refreshUnitActAndCollisionOnReassign113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  fallbackAreaId: number,
): void {
  const areaId = world.resolveAreaFromRevealedRooms(unit.x, unit.y) || fallbackAreaId
  unit.act = areaId > 0 ? actOfLevel(areaId) - 1 : world.act
  if (unit.unitType === 'player') {
    unit.collisionMask = PLAYER_COLLISION_MASK_113C
    const pathUnit = world._playerPathUnits?.get(unit.id)
    if (pathUnit?.pDynamicPath) {
      D2Common_10214(pathUnit)
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, PLAYER_COLLISION_MASK_113C)
    }
  } else if (unit.unitType === 'monster' && unit.mode !== 0 && unit.mode !== 12) {
    unit.footprintCollisionMask = MONSTER_FOOTPRINT_MASK_113C
    const npcUnit = world.npcMotion.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      PATH_SetFootprintCollisionMask(npcUnit.pDynamicPath, MONSTER_FOOTPRINT_MASK_113C)
    }
  }
}

export function handleUnitRemove(world: ClientWorldInternal, ev: UnitRemoveEventInput): void {
  const uId = Number(ev.id ?? ev.unitId ?? ev.unit?.id ?? 0)
  const uTypeRaw = ev.unitType ?? ev.unit?.unitType ?? 0
  const typeName = unitTypeFromId(uTypeRaw)
  const key = makeUnitKey(uTypeRaw, uId)
  const removedUnit = world._units.get(key)
  // D2Client.dll 0x6FB5CA40..0x6FB5CA9B (Packet 0x0A RemoveUnit, Issue #1710):
  // When bUnitType == 1 (UNIT_MONSTER), walks g_pRosterPetList (0x6FBCC4D4) for
  // dwPetType == 7 && dwOwnerId == selfId and returns immediately without checking isDead/UNITFLAG_DEAD.
  if (typeName === 'monster' && world.isOwnRosterMercUnitId(uId)) {
    if (uId !== 0) {
      world._containers.removeMercEquipment(uId)
    }
    return
  }
  const removedMonsterClassId =
    typeName === 'monster' ? (removedUnit?.classId ?? ev.classId) : undefined
  if (typeName === 'item') {
    const priorItem = removedUnit?.itemData ?? findWorldItemById(world._containers, uId, world)
    world._containers.removeGroundItemById(uId)
    pruneDeactivatedItemId(world, uId, priorItem?.ownerType, priorItem?.ownerId)
    // D2Client.dll 0x6FB56EF0 -> 0x6FB3D370: clear hovered/selected item UI references on item removal.
    if (world._cursorTargetState.itemId === uId) {
      world._cursorTargetState = { ...world._cursorTargetState, itemId: 0 }
    }
  }
  if (typeName === 'player' && uId !== 0) {
    const wasSelfRemoved = uId === world.selfId
    if (wasSelfRemoved) {
      // D2Client.dll 0x6FB56EF0 -> 0x6FB56D60 -> 0x6FB70250: detach local controlled player UI state & zero gpPlayer.
      world._controlledUnit = null
      world._waitingForSkillUpdate = false
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      world.selfId = 0
      world._self.unitId = 0
      world._self.states.clear()
      world._self.stats.clear()
      world._predictedSelfAuraState = null
    } else {
      world._containers.removePlayerEquipment(uId)
    }
    world._playerPathUnits.delete(uId)
    world._setBonusStatesByPlayerId.delete(uId)
    if (removedUnit) {
      // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach all handles, fade loops, keep live one-shots playing.
      world.pushSoundRequest({
        kind: 'unit-loop-stop',
        unit: { unitType: 'player', id: uId, x: removedUnit.x, y: removedUnit.y, ...(wasSelfRemoved ? { isLocalPlayer: true } : {}) },
        x: removedUnit.x,
        y: removedUnit.y,
      })
      world.pushSoundRequest({
        kind: 'unit-sounds-detach',
        unit: { unitType: 'player', id: uId, x: removedUnit.x, y: removedUnit.y, ...(wasSelfRemoved ? { isLocalPlayer: true } : {}) },
        x: removedUnit.x,
        y: removedUnit.y,
        forceStop: false,
      })
    }
  }
  if (typeName === 'monster') {
    if (uId !== 0) {
      world._containers.removeMercEquipment(uId)
    }
    if (uId !== 0 && world._npcInteraction.unitType !== 2 && world._npcInteraction.npcId === uId) {
      world.npcMotion.setNpcInteractionLock(uId, false)
      world._s2cReplayShopOpen = false
      world._containers.clearShop()
      world._pendingWantsInteractUnitIds.delete(uId)
      world._npcInteraction = {
        ...world._npcInteraction,
        npcId: null,
        infoNpcId: null,
        unitType: undefined,
        window: 'none',
        activeWindow: 'none',
        npcInfoRaw: undefined,
        npcTalkRaw: undefined,
        messages: undefined,
        allMessages: undefined,
        hadWantsInteract: undefined,
      }
    }
    if (removedUnit) {
      if (world._merc && world._merc.mercId === uId) {
        for (const st of removedUnit.stats.entries()) {
          world._merc.stats.set(st.statId, st.value)
          if (st.statId === 13) {
            world._merc.exp = st.value
          }
        }
      } else if (world._pendingMercStats.has(uId)) {
        const pendingMap = world._pendingMercStats.get(uId)!
        for (const st of removedUnit.stats.entries()) {
          pendingMap.set(st.statId, st.value)
        }
      }
    }
    world._monsters.delete(uId)
    world.npcMotion.removeMonster(uId)
    if (removedUnit) {
      // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach handles, fade loops, keep live one-shots playing.
      world.pushSoundRequest({
        kind: 'unit-loop-stop',
        unit: { unitType: 'monster', id: uId, x: removedUnit.x, y: removedUnit.y },
        x: removedUnit.x,
        y: removedUnit.y,
      })
      world.pushSoundRequest({
        kind: 'unit-sounds-detach',
        unit: { unitType: 'monster', id: uId, x: removedUnit.x, y: removedUnit.y },
        x: removedUnit.x,
        y: removedUnit.y,
        forceStop: false,
      })
    }
    // D2Client.dll 0x6FB5CA40 (S2C 0x0A RemoveGroundUnit) unlinks the world unit from
    // g_pClientUnitTable[1] when its room unloads, but NEVER deletes entries from
    // g_pRosterPetList (0x6FBCC4D4, this._pets); server roster pets are removed exclusively
    // by S2C 0x7A SummonAction (action = 0, 0x6FB5C720 -> 0x6FAD1840). Only synthetic
    // client-only summons (uId >= 900000) are cleaned up here.
    if (uId >= 900000) {
      world._pets.delete(uId)
    }
  }
  if (typeName === 'object') {
    if (uId !== 0 && world._npcInteraction.unitType === 2 && world._npcInteraction.npcId === uId) {
      world.clearObjectNpcInteraction(uId)
    }
    if (removedUnit?.classId === 267 && world._npcInteraction.stashOpen) {
      if (world._inventoryMode === 0x0c || world._inventoryMode === 0x0d) {
        world._inventoryMode = 0
      }
      world._npcInteraction = { ...world._npcInteraction, stashOpen: false }
    }
    world.clearObjectCollisionFootprint(key)
    world._portals.delete(uId)
    if (removedUnit) {
      // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach handles while letting live one-shots finish.
      world.pushSoundRequest({
        kind: 'unit-sounds-detach',
        unit: { unitType: 'object', id: uId, x: removedUnit.x, y: removedUnit.y },
        x: removedUnit.x,
        y: removedUnit.y,
        forceStop: false,
      })
    }
  }
  if (typeName === 'missile' && removedUnit) {
    world.pushSoundRequest({
      kind: 'unit-sounds-detach',
      unit: { unitType: 'missile', id: uId, x: removedUnit.x, y: removedUnit.y },
      x: removedUnit.x,
      y: removedUnit.y,
      forceStop: false,
    })
  }
  if (removedUnit) {
    // D2Client.dll 0x6FB5CA40 -> 0x6FB5AF30 (D2CLIENT_RemoveClientUnit -> D2CLIENT_FreeUnitPacketList):
    // Free all pending nodes in unit+0xD8 when the unit is removed.
    removedUnit.clearQueuedPackets()
  }
  world._units.delete(key)
  if (removedMonsterClassId !== undefined && isTownNpcHcIdx(removedMonsterClassId)) {
    world.reconcileNpcPlaceholderObjects(removedMonsterClassId)
  }
}

export function handleUnitReassign(world: ClientWorldInternal, ev: ServerEventOf<'UnitReassign'>, nowMs?: number): void {
  // D2Client.dll 0x6FB5F664..0x6FB5F66D: lookup via 0x6FB54E20; NULL returns immediately (no phantom unit).
  const unit = world.getUnit(ev.unitType, ev.id)
  if (!unit) return
  const now = world.resolveEventNowMs(nowMs)
  // Never hijack selfId when selfId === 0 (0x6FB5F6EC compares directly against gpPlayer [0x6FBCBBFC]).
  const isSelfPlayer =
    unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  const isDeadPlayer =
    unit.unitType === 'player' &&
    (unit.dead ||
      unit.mode === 0 ||
      unit.mode === 17 ||
      (isSelfPlayer && (world._isSelfDead || world._self.isDead)))
  const isDeadMonster =
    unit.unitType === 'monster' && (unit.dead || unit.mode === 0 || unit.mode === 12)
  // D2Client.dll 0x6FB57E80..0x6FB57EBF: UNITFLAG_DEAD (0x10000), monster DT(0)/DD(12), or
  // player DT(0)/DD(17) skips teleportation completely and NEVER clears the dead flag.
  // Control still returns to 0x6FB5F687..0x6FB5F6EB to refresh nAct and collision masks.
  if (isDeadPlayer || isDeadMonster || unit.dead) {
    if (unit.unitType === 'monster') {
      world._monsters.set(unit.id, unit)
    }
    refreshUnitActAndCollisionOnReassign113c(world, unit, world.areaId)
    return
  }
  const roomAreaId = isSelfPlayer ? world.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) : 0
  const targetAreaId = roomAreaId > 0 ? roomAreaId : (ev.areaId ?? world.areaId)
  if (isSelfPlayer && targetAreaId > 0 && targetAreaId !== world.areaId) {
    world.areaId = targetAreaId
    world.syncPlayerTownModes()
  }
  // D2Client.dll 0x6FB57EDB..0x6FB57F23 -> 0x6FAC0EA0: when local player reassigns with
  // snap (u8@0xA) != 0 and the active used skill lacks the warp flag (skillHasWarp113c),
  // trigger the 500 ms (0x1F4) warp fade timer ([0x6FBCC554] = now + 500).
  if (isSelfPlayer && ev.snap) {
    const usedSkillId = (unit.castState ?? world._self.castState)?.skillId
    if (usedSkillId === undefined || !isSkillsTxtRow113c(usedSkillId) || !skillHasWarp113c(usedSkillId)) {
      world._warpFadeUntilMs = now + WARP_FADE_DURATION_MS_113C
    }
  }
  // 1.13c D2Client.dll 0x6FB5F640 -> 0x6FB57E20:
  // S2C 0x15 ReassignPlayer repositions the unit's DynamicPath and drops its walk/run path,
  // but does NOT clear an active cast/skill animation (mode 10 PLRMODE_CAST for Teleport #54,
  // mode 18 PLRMODE_SEQUENCE for Dragon Flight #275, etc.). Clearing castState on the action
  // frame prematurely unlocked the cast backswing across all 7 classes.
  const preserveActiveCast =
    unit.unitType === 'player' &&
    unit.castState !== undefined &&
    now < unit.castState.untilMs &&
    (!isTownLevel(targetAreaId) || isSkillAllowedInTown(unit.castState.skillId))
  if (!preserveActiveCast && unit.castState !== undefined) {
    world.clearUnitCastState(unit)
  }
  if (unit.unitType === 'monster') {
    world._monsters.set(unit.id, unit)
    unit.x = ev.at.x
    unit.y = ev.at.y
    unit.targetX = ev.at.x
    unit.targetY = ev.at.y
    unit.moving = false
    unit.moveMode = 'stop'
    unit.targetUnit = undefined
    const pet = world._pets.get(unit.id)
    if (pet) {
      if (pet.classId === 0 && unit.classId > 0) {
        ;(pet as { classId: number }).classId = unit.classId
      }
      unit.ownerType = 'player'
      unit.ownerId = pet.ownerId || world.selfId
    }
    if (!world.npcMotion.getUnit(ev.id)) {
      world.npcMotion.spawnMonster({
        unitId: unit.id,
        classId: unit.classId,
        x: ev.at.x,
        y: ev.at.y,
        mode: unit.mode,
        direction: unit.direction,
        lifePct: unit.lifePct,
        isDead: false,
      })
    } else {
      world.npcMotion.reassignMonster(ev.id, ev.at.x, ev.at.y)
    }
    refreshUnitActAndCollisionOnReassign113c(world, unit, world.areaId)
    return
  }
  unit.x = ev.at.x
  unit.y = ev.at.y
  unit.targetX = ev.at.x
  unit.targetY = ev.at.y
  unit.moving = false
  unit.moveMode = 'stop'
  unit.targetUnit = undefined
  // D2Client.dll 0x6FB57E20 -> 0x6FB57D50: post-warp neutral refresh (1 <-> 5) runs for BOTH local and remote
  // players ONLY when already in neutral/town-neutral (mode 1 or 5), never forcing walk/run/cast modes.
  const unitTargetArea =
    world.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) || targetAreaId || world.areaId
  if (isSelfPlayer) {
    world._self.x = ev.at.x
    world._self.y = ev.at.y
    world._self.targetX = ev.at.x
    world._self.targetY = ev.at.y
    if (targetAreaId > 0 && targetAreaId !== world.areaId) {
      world.areaId = targetAreaId
    }
    if (unit.lifePct <= 0 && world._self.life > 0) {
      unit.lifePct =
        world._self.maxLife > 0
          ? Math.max(1, Math.round((world._self.life / world._self.maxLife) * 128))
          : 128
    }
    if (!preserveActiveCast && (unit.mode === 1 || unit.mode === 5)) {
      unit.mode = isTownLevel(world.areaId) ? 5 : 1
    }
    world._self.mode = unit.mode
    world._self.moving = false
    world.syncPlayerTownModes()
    world.reconcileOwnMercOwnerAndPosition(world._self.x, world._self.y)
  } else if (unit.unitType === 'player' && (unit.mode === 1 || unit.mode === 5)) {
    unit.mode = isTownLevel(unitTargetArea) ? 5 : 1
  }
  refreshUnitActAndCollisionOnReassign113c(world, unit, targetAreaId)
}

export function handleUnitOverlay(world: ClientWorldInternal, ev: ServerEventOf<'UnitOverlay'>): void {
  // S2C 0x11, D2Client 0x6FB5DAA0: find the unit in the client unit table of wire type `rawUnitType`
  // (0x6fb5dab8 -> 0x6FB54E20). The server sends type 6 / id 0xFFFFFFFF when it has no unit; no client
  // table exists for it, so the lookup fails and the packet is ignored, as is any unknown unit (0x6fb5dac7).
  if (!Number.isInteger(ev.rawUnitType) || ev.rawUnitType < 0 || ev.rawUnitType > 5) return
  const unit = world.getUnit(ev.rawUnitType as UnitTypeId, ev.id)
  if (!unit) return
  // D2Client.dll 0x6fb5dad9: cmp edi, [sgptDataTables+0xbc0]; jge ret.
  if (
    !Number.isInteger(ev.overlayIndex) ||
    ev.overlayIndex < 0 ||
    ev.overlayIndex >= OVERLAY_TXT_ROWS.length
  ) {
    return
  }
  world.attachServerOverlay(unit, ev.overlayIndex)
  // D2Client.dll 0x6fb5daf2..0x6fb5db22: hardcoded unit sound triggers inline after 0x6fb1b300:
  // 0x97 (151 steallife) -> 0x18C (396 impact_steal_life); 0x98 (152 stealmana) -> 0x18D (397 impact_steal_mana).
  if (ev.overlayIndex === 0x97 || ev.overlayIndex === 0x98) {
    world.pushSoundRequest({
      soundId: ev.overlayIndex === 0x97 ? 0x18c : 0x18d,
      unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
      x: unit.x,
      y: unit.y,
    })
  }
}

export function handleUnitHoverTextClear(world: ClientWorldInternal, ev: UnitHoverTextClearEventInput): void {
  // S2C 0x76, D2Client 0x6FB5D370: look the unit up in the table of wire type `rawUnitType`; an unknown
  // unit (or type 6 / id 0xFFFFFFFF) is ignored. Only the overhead hover message (unit+0xA4) is freed —
  // mode, HP and ISDEAD are untouched, so a dead unit stays dead (Refs #916).
  const rawUnitType = Number(ev.rawUnitType ?? ev.unitType ?? -1)
  const rawUnitId = Number(ev.id ?? ev.unitId ?? 0)
  if (!Number.isInteger(rawUnitType) || rawUnitType < 0 || rawUnitType > 5) return
  const unit = world.getUnit(rawUnitType as UnitTypeId, rawUnitId)
  if (!unit) return
  unit.overheadText = undefined
  unit.overheadExpireMs = undefined
  unit.overheadColor = undefined
  ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
}

export function handleUnitMode(world: ClientWorldInternal, ev: UnitModeEventInput, nowMs?: number): void {
  const uId = Number(ev.id ?? ev.unitId ?? ev.unit?.id ?? 0)
  const uType: UnitType = ev.unitType ?? ev.unit?.unitType ?? 1
  if (
    !world._drainingQueuedUnitPacket &&
    (ev.source === 0x0e ||
      ev.eventCode !== undefined ||
      world.deferUnitPackets113c ||
      (ev as { deferToUnitQueue113c?: boolean }).deferToUnitQueue113c === true)
  ) {
    // S2C 0x0C, 0x0D, 0x0E, 0x69, 0x6A, 0x6B, 0x6C (D2Client 0x6fb5ce20 -> 0x6fb5bc60 / 0x6fb5bc40 -> 0x6fb5c630, #1708):
    // look up the existing unit via D2Client_FindUnit (0x6fb59600); if not found, drop the packet. Otherwise append
    // to the per-unit FIFO packet queue (unit+0xd8) to be drained at the end of the unit's 25 Hz tick
    // (0x6fadb1e0 -> 0x6fb5bc20).
    world.enqueueUnitPacket113c(uType, uId, ev)
    return
  }
  const existedBefore = world.getUnit(uType, uId) !== undefined
  // S2C 0x0C / 0x0D / 0x0E (D2Client.dll 0x6fb5cf0b..0x6fb5cf32): unknown unit is dropped without fabricating a phantom entity.
  const unit =
    ev.source === 0x0c || ev.source === 0x0d || ev.source === 0x0e
      ? world.getUnit(uType, uId)
      : world.ensureWorldOrGroundUnit(uType, uId)
  if (!unit) return
  if (!existedBefore && unit.unitType === 'monster' && ev.mode === 12) {
    unit.dead = true
    unit.deathFxTriggered = true
    if (unit.id > 0) {
      world._deadSoundUnitIds.add(unit.id)
    }
  }
  world.applyUnitModeImmediate(unit, ev, nowMs)
}

export function handleMonsterSpecial(world: ClientWorldInternal, ev: ServerEventOf<'MonsterSpecial'>): void {
  // S2C 0xA4 (D2Client.dll 0x6fb5d760): `cmp ebx, [MonStats count]; jge` then 0x6fb1a0c0(classId, 0)
  // preloads the monster's graphics; the port queues the id for the art cache.
  if (ev.classId >= 0 && ev.classId < MONSTATS_HCIDX_COUNT) {
    world._monsterPreloadRequests.push(ev.classId)
  }
}
