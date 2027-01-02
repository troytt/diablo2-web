/**
 * Party, relations, roster sorting, pet/merc ownership, and unit pruning helpers for `ClientWorld`.
 */

import { isTownNpcHcIdx } from '../../../common/units/npc-table.ts'
import { getNpcPlaceholderHcIdx } from '../../../common/world/objects-meta.ts'
import { type ClientUnit, makeUnitKey } from '../client-unit.ts'
import { type PartyMemberState, sortRosterMap0x6FB4DA70 } from '../world-skill-state-tables.ts'
import type { ClientWorldHostContext } from './world-host-context.ts'

/** Returns the directed 16-bit relation bitmask `srcId -> dstId` (`0x01`=loot, `0x04`=squelch, `0x08`=hostile; `0x6faffd90`). */
export function getPlayerRelationFlags(ctx: ClientWorldHostContext, srcId: number, dstId: number): number {
  if (srcId === dstId || srcId === 0xffffffff) return 0
  const canonicalSrc = ctx._party.has(srcId) ? srcId : ctx._corpses.get(srcId)
  if (canonicalSrc === undefined) return 0
  return ctx._playerRelations.get(canonicalSrc)?.get(dstId) ?? 0
}

/**
 * `D2Client.dll 0x6FB4DCC0`: flips `mask` in the local player's directed relation towards `dstId`
 * (`0x6FAFFE20` creates the entry, `0x6FAFFDD0` stores the inverse of the current test) before the
 * C2S `0x5D` goes out. Returns the new state of the bit.
 */
export function toggleSelfRelationFlag113c(ctx: ClientWorldHostContext, dstId: number, mask: number): boolean {
  const src = ctx.selfId
  if (src !== 0 && dstId === src) return false
  let row = ctx._playerRelations.get(src)
  if (row === undefined) {
    row = new Map<number, number>()
    ctx._playerRelations.set(src, row)
  }
  const cur = row.get(dstId) ?? 0
  const next = (cur & mask) !== 0 ? cur & ~mask : cur | mask
  row.set(dstId, next)
  const dstMember = ctx._party.get(dstId)
  if (dstMember !== undefined) {
    if ((mask & 0x01) !== 0) dstMember.lootPermit = (next & 0x01) !== 0
    if ((mask & 0x02) !== 0) dstMember.muted = (next & 0x02) !== 0
    if ((mask & 0x04) !== 0) dstMember.squelched = (next & 0x04) !== 0
    if ((mask & 0x08) !== 0) dstMember.hostile = (next & 0x08) !== 0
  }
  return (next & mask) !== 0
}

/**
 * `D2Client.dll 0x6FB4E120`: remove the local player's roster entry from its party directly
 * (`partyId = 0xFFFF`, `partyState = 1`, resort) with NO outbound packet. Tail-called from
 * `0x6FB4E520` (`0x6FB4E5C7`) when declaring hostile against a same-party teammate.
 */
export function leaveLocalPartyOnHostile113c(ctx: ClientWorldHostContext): void {
  if (ctx.selfId === 0) return
  const selfRoster = ctx._party.get(ctx.selfId)
  if (!selfRoster) return
  selfRoster.partyId = 0xffff
  selfRoster.partyState = 1
  ctx.sortRoster0x6FB4DA70()
}

/**
 * `D2Client.dll 0x6FB4D630`: look up roster entry by player unitId OR linked corpse GUID (`roster+0x38`).
 * Rejects only `0xFFFFFFFF` (`0` is a valid unitId).
 */
export function findRosterEntry(ctx: ClientWorldHostContext, unitId: number): PartyMemberState | undefined {
  const id = unitId >>> 0
  if (id === 0xffffffff) return undefined
  const direct = ctx._party.get(id)
  if (direct) return direct
  const ownerId = ctx._corpses.get(id)
  return ownerId !== undefined ? ctx._party.get(ownerId) : undefined
}

/**
 * `D2Client.dll 0x6FB4D850` (`Roster_GetPlayerDisplayName`): resolves `roster+0x66` (`displayName`,
 * i.e. `"%s {%s}"` when clan tag is non-empty, else `charName`) via `0x6FB4D630` (including corpse GUIDs),
 * falling back to `D2Common.#10920` (`playerUnit.name`) when absent from the roster.
 */
export function getPlayerDisplayName(ctx: ClientWorldHostContext, unitId: number): string | undefined {
  const entry = ctx.findRosterEntry(unitId)
  if (entry) {
    return entry.displayName ?? entry.charName
  }
  const unit = ctx.getUnit('player', unitId >>> 0)
  if (unit?.name && unit.name.length > 0) {
    return unit.name
  }
  return undefined
}

/**
 * `D2Client.dll 0x6FB4DA70` (`Roster_SortList`): rebuilds `this._party` Map order
 * (self first, local party first, other parties by ascending `u16` `partyId`, `0xFFFF` last;
 * within each bucket signed `killCount` desc when `(arenaFlags & 0x02) !== 0`, else bytewise `charName` asc)
 * and increments `_rosterSortSeq`.
 */
export function sortRoster0x6FB4DA70(ctx: ClientWorldHostContext): void {
  const hasSelf = ctx.selfId !== 0 || ctx._controlledUnit !== null
  const effectiveSelfId = hasSelf ? ctx.selfId >>> 0 : 0xffffffff
  const localPartyId = hasSelf ? ((ctx.findRosterEntry(effectiveSelfId)?.partyId ?? 0xffff) & 0xffff) : 0xffff
  sortRosterMap0x6FB4DA70(ctx._party, effectiveSelfId, localPartyId, ctx.arenaFlags)
  ctx._rosterSortSeq++
}

/** Tests whether any bit in `mask` is set in directed relation `srcId -> dstId` (`D2Client.dll 0x6faffd90`). */
export function testPlayerRelationBit(ctx: ClientWorldHostContext, srcId: number, dstId: number, mask: number): boolean {
  return (ctx.getPlayerRelationFlags(srcId, dstId) & mask) !== 0
}

/**
 * `D2Client.dll 0x6FAD1B10` (`RosterPets_IsPetHostileToLocal`):
 * Resolves `unitId` in `this._pets` (`g_pPetList`, `0x6FBCC4D4`) to `ownerId` (`0xFFFFFFFF` if absent).
 * Returns `true` (hostile) when `ownerId === 0xFFFFFFFF`; otherwise returns directed
 * `owner -> local` hostility bit `0x08` (`0x6FAFFD90(ownerId, localId, 0x08)`).
 */
export function isPetHostileToLocal0x6FAD1B10(ctx: ClientWorldHostContext, unitId: number): boolean {
  const pet = ctx._pets.get(unitId >>> 0)
  const ownerId = pet !== undefined ? (pet.ownerId >>> 0) : 0xffffffff
  if (ownerId === 0xffffffff || ownerId === 0) {
    return true
  }
  const localId = ctx.selfId >>> 0
  if (localId !== 0 && ownerId === localId) {
    return false
  }
  return (ctx.getPlayerRelationFlags(ownerId, localId) & 0x08) !== 0
}

function isSelfUnit(ctx: ClientWorldHostContext, u: ClientUnit): boolean {
  return u.unitType === 'player' && (u.id === ctx.selfId || (ctx.selfId === 0 && u.id === 1))
}

/**
 * D2Client.dll 0x6FB5CA4C..0x6FB5CA9B (S2C 0x0A) & 0x6FB5E687..0x6FB5E6BC (S2C 0xAC):
 * walks `g_pRosterPetList` (`0x6FBCC4D4`) for `dwPetType == 7 && dwOwnerId == selfId` and compares
 * `dwUnitId` WITHOUT checking `isDead` / `UNITFLAG_DEAD` (only S2C 0x7A action=0 removes the entry).
 */
export function isOwnRosterMercUnitId(ctx: ClientWorldHostContext, unitId: number): boolean {
  if (unitId === 0 || ctx.selfId === 0) return false
  const pet = ctx._pets.get(unitId)
  return pet !== undefined && pet.petType === 7 && pet.ownerId === ctx.selfId
}

/**
 * Checks whether a monster unit ID belongs to the local player's living mercenary.
 */
export function isOwnMercUnitId(ctx: ClientWorldHostContext, unitId: number): boolean {
  if (unitId === 0) return false
  if (ctx._merc && !ctx._merc.isDead && ctx._merc.mercId === unitId) {
    return true
  }
  const pet = ctx._pets.get(unitId)
  if (
    pet &&
    pet.petType === 7 &&
    !pet.isDead &&
    (pet.ownerId === ctx.selfId || (ctx.selfId === 0 && pet.ownerId === 1))
  ) {
    return true
  }
  return false
}

function isOwnMercUnit(ctx: ClientWorldHostContext, u: ClientUnit): boolean {
  return u.unitType === 'monster' && !u.dead && ctx.isOwnMercUnitId(u.id)
}

export function isOwnPetUnitId(ctx: ClientWorldHostContext, unitId: number): boolean {
  if (unitId === 0) return false
  const pet = ctx._pets.get(unitId)
  if (
    pet &&
    !pet.isDead &&
    (pet.ownerId === ctx.selfId || (ctx.selfId === 0 && pet.ownerId === 1))
  ) {
    return true
  }
  return false
}

/**
 * Resolves a known monster `classId` (`hcIdx`) from the local mercenary / roster pet table
 * (`0x81 AssignMerc` / `g_pRosterPetList`) when a monster unit is created or referenced by ID
 * before `0xAC AssignNPC` arrives.
 */
export function resolveKnownMonsterClassId(ctx: ClientWorldHostContext, id: number): number {
  if (id === 0) return 0
  if (ctx._merc && ctx._merc.mercId === id && ctx._merc.classId > 0) {
    return ctx._merc.classId
  }
  const pet = ctx._pets.get(id)
  if (pet && pet.classId > 0) {
    return pet.classId
  }
  return 0
}

function removeNonSelfUnit(ctx: ClientWorldHostContext, u: ClientUnit): void {
  if (isSelfUnit(ctx, u)) return
  const removedMonsterClassId = u.unitType === 'monster' ? u.classId : undefined
  if (u.unitType === 'item') {
    ctx._containers.removeGroundItemById(u.id)
  } else if (u.unitType === 'player') {
    ctx._containers.removePlayerEquipment(u.id)
    ctx._playerPathUnits.delete(u.id)
    ctx._setBonusStatesByPlayerId.delete(u.id)
  } else if (u.unitType === 'monster') {
    if (u.id !== 0 && ctx._npcInteraction.unitType !== 2 && ctx._npcInteraction.npcId === u.id) {
      ctx.npcMotion.setNpcInteractionLock(u.id, false)
      ctx._containers.clearShop()
      ctx._pendingWantsInteractUnitIds.delete(u.id)
      ctx._npcInteraction = {
        ...ctx._npcInteraction,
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
    if (ctx._merc && ctx._merc.mercId === u.id) {
      for (const st of u.stats.entries()) {
        ctx._merc.stats.set(st.statId, st.value)
        if (st.statId === 13) {
          ctx._merc.exp = st.value
        }
      }
    } else if (ctx._pendingMercStats.has(u.id)) {
      const pendingMap = ctx._pendingMercStats.get(u.id)!
      for (const st of u.stats.entries()) {
        pendingMap.set(st.statId, st.value)
      }
    }
    ctx._monsters.delete(u.id)
    ctx.npcMotion.removeMonster(u.id)
    if (u.id >= 900000) {
      ctx._pets.delete(u.id)
    }
  } else if (u.unitType === 'object') {
    ctx.clearObjectCollisionFootprint(u.key)
    ctx.clearObjectNpcInteraction(u.id)
    if (u.classId === 267 && ctx._npcInteraction.stashOpen) {
      ctx._npcInteraction = { ...ctx._npcInteraction, stashOpen: false }
    }
  }
  u.clearQueuedPackets()
  ctx._units.delete(u.key)
  ctx._portals.delete(u.id)
  if (removedMonsterClassId !== undefined && isTownNpcHcIdx(removedMonsterClassId)) {
    ctx.reconcileNpcPlaceholderObjects(removedMonsterClassId)
  }
}

/**
 * Prunes non-self world units, revealed rooms, ground items, and blocked sub-tiles
 * when transitioning from an active area (`this.areaId !== 0`) via `LoadAct` (`0x03`).
 */
export function pruneNonSelfUnitsOnAreaTransition(ctx: ClientWorldHostContext): void {
  ctx._revealedRooms.clear()
  ctx._revealedRoomSeeds.clear()
  ctx._revealedRoomSpatialBuckets.clear()
  ctx._revealedRoomEntries.length = 0
  ctx._hasRevealedTownRoom = false
  ctx._revealedRoomsIndexRev = -1
  ctx._revealedRoomsSeedRev += 1
  ctx._revealedAreaIdsCache = null
  ctx._portals.clear()
  ctx._overrideSetBits.clear()
  ctx._overrideClearBits.clear()
  ctx._explicitBlockedBits.clear()
  ctx._dynamicSubTileCollisionBits.clear()
  ctx._objectCollisionFootprints.clear()
  ctx._staticPathUnits.clear()
  ctx._smoothingSnapKeys.clear()
  ctx._smoothingSnapKeysTick = -1
  ctx._collisionRevision++
  ctx._containers.clearGround()
  for (const u of Array.from(ctx._units.values())) {
    if (!isSelfUnit(ctx, u)) {
      removeNonSelfUnit(ctx, u)
    }
  }
  ctx._monsters.clear()
  ctx.npcMotion.clear()
}

/**
 * Prunes non-self units (especially dead corpses, monsters, objects, missiles, warps, and ground items)
 * whose sub-tile `(x, y)` lies inside the DRLG room `[tileX * 5, tileX * 5 + subW) × [tileY * 5, tileY * 5 + subH)`
 * (8×8, 12×12, 16×16, etc. floor-tiles) hidden by `RoomHide` (`0x08`) and is no longer
 * covered by any still-revealed room.
 */
export function pruneUnitsInHiddenRoom(ctx: ClientWorldHostContext, tileX: number, tileY: number, subW = 40, subH = 40): void {
  const minSubX = tileX * 5
  const minSubY = tileY * 5
  const maxSubX = minSubX + Math.max(40, subW)
  const maxSubY = minSubY + Math.max(40, subH)
  for (const u of Array.from(ctx._units.values())) {
    if (isSelfUnit(ctx, u) || isOwnMercUnit(ctx, u)) continue
    if (u.x === 0 && u.y === 0) continue
    if (u.x >= minSubX && u.x < maxSubX && u.y >= minSubY && u.y < maxSubY) {
      if (ctx.resolveAreaFromRevealedRooms(u.x, u.y) === 0) {
        removeNonSelfUnit(ctx, u)
      }
    }
  }
  for (const item of Array.from(ctx._containers.ground.values())) {
    if (item.x === 0 && item.y === 0) continue
    if (item.x >= minSubX && item.x < maxSubX && item.y >= minSubY && item.y < maxSubY) {
      if (ctx.resolveAreaFromRevealedRooms(item.x, item.y) === 0) {
        ctx._containers.removeGroundItemById(item.id)
        ctx._units.delete(makeUnitKey('item', item.id))
      }
    }
  }
}

/**
 * Prunes stale corpses, far-away transient missiles, ground items, and far-away non-self units
 * left behind in unrevealed rooms when walking/teleporting across area boundaries.
 * Units and items in still-revealed rooms (`unitRoomArea > 0`) within `maxDistanceSubTiles`
 * are preserved across area borders for seamless multi-level rendering.
 */
export function pruneStaleUnitsOutsideArea(ctx: ClientWorldHostContext, selfX: number, selfY: number, maxDistanceSubTiles = 180): number {
  let pruned = 0
  for (const u of Array.from(ctx._units.values())) {
    if (isSelfUnit(ctx, u) || isOwnMercUnit(ctx, u)) continue
    const dist = Math.hypot(u.x - selfX, u.y - selfY)
    // Dead monsters only: a player body (dead UNIT_PLAYER, Issue #922) lives on the server until picked up, and the
    // server does not re-send it (0x59 / 0x0D / 0x74) while its room stays active for this client.
    const isDeadMonster =
      u.unitType === 'monster' && (u.dead || u.mode === 0 || u.mode === 12 || u.lifePct <= 0)
    const unitRoomArea =
      ctx._revealedRooms.size > 0 ? ctx.resolveAreaFromRevealedRooms(u.x, u.y) : 0
    const unrevealedFar =
      ctx._revealedRooms.size > 0 &&
      unitRoomArea === 0 &&
      dist > 60 &&
      u.unitType !== 'tile'
    if (
      u.unitType === 'missile' ||
      dist > maxDistanceSubTiles ||
      unrevealedFar ||
      (isDeadMonster && dist > 80)
    ) {
      removeNonSelfUnit(ctx, u)
      pruned += 1
    }
  }
  for (const item of Array.from(ctx._containers.ground.values())) {
    const dist = Math.hypot(item.x - selfX, item.y - selfY)
    const itemRoomArea =
      ctx._revealedRooms.size > 0 ? ctx.resolveAreaFromRevealedRooms(item.x, item.y) : 0
    const unrevealedFar =
      ctx._revealedRooms.size > 0 && itemRoomArea === 0 && dist > 60
    if (dist > maxDistanceSubTiles || unrevealedFar) {
      ctx._containers.removeGroundItemById(item.id)
      ctx._units.delete(makeUnitKey('item', item.id))
      pruned += 1
    }
  }
  return pruned
}

/**
 * Returns true if there is an active (non-dead, non-corpse) dynamic monster/NPC with the given hcIdx.
 */
export function hasActiveMonsterNpc(ctx: ClientWorldHostContext, hcIdx: number): boolean {
  for (const m of ctx._monsters.values()) {
    if (m.classId === hcIdx && !m.dead && m.mode !== 12) {
      return true
    }
  }
  return false
}

/**
 * Reconciles visibility of static object placeholders (e.g. Objects.txt ID 121/122 for Jerhyn)
 * corresponding to the given dynamic NPC hcIdx (#900).
 */
export function reconcileNpcPlaceholderObjects(ctx: ClientWorldHostContext, hcIdx: number): void {
  const hasNpc = ctx.hasActiveMonsterNpc(hcIdx)
  const objects = ctx._units.objectUnits()
  for (let i = 0; i < objects.length; i += 1) {
    const u = objects[i]!
    const placeholderHcIdx = getNpcPlaceholderHcIdx(u.classId)
    if (placeholderHcIdx === hcIdx) {
      if (u.hidden !== hasNpc) {
        u.hidden = hasNpc
        ctx.updateObjectCollisionFootprint(u)
      }
    }
  }
}

export function reconcileOwnMercOwnerAndPosition(ctx: ClientWorldHostContext, selfX: number, selfY: number): void {
  if (ctx.selfId !== 0) {
    if (ctx._merc && ctx._merc.ownerId === 0) {
      ctx._merc.ownerId = ctx.selfId
    }
    for (const pet of ctx._pets.values()) {
      if (pet.ownerId === 0) {
        ;(pet as { ownerId: number }).ownerId = ctx.selfId
      }
    }
  }
  if (selfX === 0 && selfY === 0) return
  const mercId = ctx._merc?.mercId || ctx._self.mercId || 0
  if (mercId <= 0 || ctx._merc?.isDead) return
  const mercUnit = ctx._units.get(makeUnitKey('monster', mercId))
  if (!mercUnit || mercUnit.dead || mercUnit.mode === 0 || mercUnit.mode === 12) return
  if (
    (mercUnit.x === 0 && mercUnit.y === 0) ||
    Math.hypot(mercUnit.x - selfX, mercUnit.y - selfY) > 60
  ) {
    mercUnit.x = selfX
    mercUnit.y = selfY
    mercUnit.targetX = selfX
    mercUnit.targetY = selfY
    ctx._monsters.set(mercUnit.id, mercUnit)
    if (!ctx.npcMotion.getUnit(mercUnit.id)) {
      if (mercUnit.classId > 0) {
        ctx.npcMotion.spawnMonster({
          unitId: mercUnit.id,
          classId: mercUnit.classId,
          x: selfX,
          y: selfY,
          mode: mercUnit.mode,
          direction: mercUnit.direction,
          lifePct: mercUnit.lifePct,
          isDead: false,
          ...(mercUnit.velocityPercent !== undefined ? { stat67: mercUnit.velocityPercent } : {}),
        })
      }
    } else {
      ctx.npcMotion.reassignMonster(mercUnit.id, selfX, selfY)
    }
  }
}
