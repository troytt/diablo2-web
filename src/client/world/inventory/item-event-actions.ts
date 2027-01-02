/**
 * Early-returning S2C 0x9C/0x9D item-event action handlers
 * (`0x0B`, `0x0C`, `0x0A`, `0x11`, `0x05`, `0x0D`, `0x10`, `0x15`, `0x16`, `0x09`, `0x08`, `0x0F`, `0x01`, `0x12`).
 */

import type { ItemData, ItemContainer } from '../../../netproto/index.ts'
import type { ApplyItemEventOptions, InventoryManagerContext, ItemEventContext } from './inventory-types.ts'
import { ArmSlotMap, clearNoEquipFlag113c, getBodySlot, resolveWeaponClassEnum10332 } from './container-maps.ts'

/**
 * Handles terminal 1.13c item-event actions. Returns `true` if the action was
 * fully processed and `applyItemEventImpl` must return immediately.
 */
export function handleEarlyItemAction(
  ctx: InventoryManagerContext,
  action: number | string,
  item: ItemData,
  container: ItemContainer,
  options: ApplyItemEventOptions | undefined,
  evCtx: ItemEventContext,
): boolean {
  const { isPlayerOwnerType, isRemotePlayerOwner, isUnassignedSelfPlayerOwner, isRemoteOrUnassignedPlayer, isLocalPlayerOwner, isRemoteMercOwner, isLocalMercOwner, isOtherNonPlayerOwner, numericFlags, isDeleted } = evCtx
  // 0x9C actions 0x0B (AddToShop) & 0x0C (RemoveFromShop) — D2Client.dll 0x6FB34080:
  // - 0x6FB3409B: bInvPage == 0xFF (raw storePage === 0) -> early return.
  // - 0x6FB340A6: shop UI closed ([0x6FBC9721] == 0) -> early return.
  // - 0x6FB34145..0x6FB341D3 (0x0C): remove ONLY if item resides in NPC shop inventory (#10646);
  //   NEVER delete from player containers (equipment/inventory/stash/cube/belt/cursor/merc/sockets).
  // - 0x6FB34207..0x6FB342F4 (0x0B): update/insert inside shop ONLY; never steal a live player-owned item.
  // Unconditional on `action === 0x0b || action === 0x0c` so `location === 6` cannot bypass shop gates.
  if (action === 0x0b || action === 0x0c) {
    if (item.storePage === 0) {
      return true
    }
    if (options?.shopOpen === false) {
      return true
    }
    if (action === 0x0c) {
      ctx.removeShopItemById(item.id)
      return true
    }
    if (
      ctx.isHeldInLocalPlayerContainer(item.id) ||
      ctx.ground.has(item.id) ||
      ctx.tradePartner.has(item.id)
    ) {
      return true
    }
    const rawIdentified0b =
      item.identified !== undefined
        ? Boolean(item.identified)
        : ((item.rawFlags ?? 0) & 0x10) !== 0
    const storedShop: ItemData = {
      ...item,
      container: 'shop',
      identified: rawIdentified0b,
      isGambleMystery: !rawIdentified0b,
      ...(rawIdentified0b
        ? {
            flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : item.flags,
            rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
          }
        : {
            flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : item.flags,
            rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
          }),
    }
    ctx.shop.set(storedShop.id, storedShop)
    ctx.allById.set(storedShop.id, storedShop)
    ctx.syncEmbeddedSocketChildren(storedShop)
    return true
  }

  // 0x9C action 0x0A (D2Client.dll 0x6fb5e122 -> 0x6fb32320):
  // In-place item reload (stack/quantity/stat refresh via D2Common.#11145), NOT socketing.
  // On miss (#11145 error), removes item unit (0x6fb56ef0) without inserting into sockets.get(0).
  // On hit, replaces in its existing container and clears cursor (#10466(pInv, 0)) when
  // D2Common.#10197(D2Common.#10838(pItem), 0x8) == 0 (ITEM_FLAG_INSOCKET clear, 0x6fb323c9..0x6fb323dd).
  if (action === 0x0a) {
    if (isOtherNonPlayerOwner) {
      return true
    }
    if (isRemoteMercOwner) {
      const mercId = item.ownerId!
      const mercSlots = ctx.remoteEquipmentByMercId.get(mercId)
      if (mercSlots) {
        for (const [mSlot, existingRemote] of mercSlots.entries()) {
          if (existingRemote.id === item.id) {
            mercSlots.set(mSlot, {
              ...existingRemote,
              ...item,
              container: existingRemote.container,
              ownerType: item.ownerType ?? existingRemote.ownerType,
              ownerId: item.ownerId ?? existingRemote.ownerId,
              bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
              equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
            })
            break
          }
        }
      }
      return true
    }
    if (isRemoteOrUnassignedPlayer) {
      const playerId = item.ownerId
      const playerSlots = playerId ? ctx.remoteEquipmentByPlayerId.get(playerId) : undefined
      if (playerSlots) {
        for (const [pSlot, existingRemote] of playerSlots.entries()) {
          if (existingRemote.id === item.id) {
            const updatedRemote: ItemData = {
              ...existingRemote,
              ...item,
              container: existingRemote.container,
              ownerType: item.ownerType ?? existingRemote.ownerType,
              ownerId: item.ownerId ?? existingRemote.ownerId,
              bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
              equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
            }
            playerSlots.set(pSlot, updatedRemote)
            if (!ctx.isHeldInNonGroundContainer(item.id) && !ctx.ground.has(item.id)) {
              ctx.allById.set(item.id, updatedRemote)
            }
            break
          }
        }
      }
      return true
    }
    if (isLocalMercOwner) {
      if (ctx.hasMercItemId(item.id)) {
        const existingMerc = Map.prototype.get.call(ctx.merc, item.id) as ItemData | undefined
        if (existingMerc) {
          const updatedMerc: ItemData = {
            ...existingMerc,
            ...item,
            container: 'merc',
            ownerType: item.ownerType ?? existingMerc.ownerType,
            ownerId: item.ownerId ?? existingMerc.ownerId,
            bodyLoc: item.bodyLoc || existingMerc.bodyLoc,
            equippedSlot: item.equippedSlot || existingMerc.equippedSlot,
          }
          ctx.merc.set(item.id, updatedMerc)
          for (const [mSlot, mItem] of ctx.mercBySlot.entries()) {
            if (mItem.id === item.id) ctx.mercBySlot.set(mSlot, updatedMerc)
          }
          if (
            !ctx.isHeldInPlayerNonMercContainer(item.id) &&
            !ctx.ground.has(item.id) &&
            !ctx.tradePartner.has(item.id) &&
            !ctx.shop.has(item.id)
          ) {
            ctx.allById.set(item.id, updatedMerc)
          }
          ctx.revision++
          ctx.hudRevision++
        }
      }
      return true
    }
    if (!isLocalPlayerOwner) {
      return true
    }
    const remoteMercLoc = ctx.remoteEquipmentByMercItemId.get(item.id)
    if (remoteMercLoc && !ctx.allById.has(item.id) && item.ownerType === undefined) {
      const mercSlots = ctx.remoteEquipmentByMercId.get(remoteMercLoc.mercId)
      const existingRemote = mercSlots?.get(remoteMercLoc.slot)
      if (existingRemote) {
        mercSlots!.set(remoteMercLoc.slot, {
          ...existingRemote,
          ...item,
          container: existingRemote.container,
          ownerType: item.ownerType ?? existingRemote.ownerType,
          ownerId: item.ownerId ?? existingRemote.ownerId,
          bodyLoc: item.bodyLoc || existingRemote.bodyLoc,
          equippedSlot: item.equippedSlot || existingRemote.equippedSlot,
        })
      }
      return true
    }
    const existing = ctx.allById.get(item.id)
    if (!existing) {
      if (isLocalPlayerOwner) {
        ctx.removeItemById(item.id)
        ctx.deleteSocketChildren(item.id)
      }
      return true
    }
    const hasExplicitRawFlags = typeof item.rawFlags === 'number'
    const hasExplicitNumFlags = typeof item.flags === 'number'
    const nextIdentified =
      item.identified !== undefined
        ? Boolean(item.identified)
        : hasExplicitRawFlags
          ? ((item.rawFlags! & 0x10) !== 0)
          : Boolean(existing.identified)
    const baseRaw = hasExplicitRawFlags
      ? item.rawFlags!
      : hasExplicitNumFlags
        ? (item.flags as number)
        : (existing.rawFlags ?? 0)
    const nextRawFlags = (nextIdentified ? baseRaw | 0x10 : baseRaw & ~0x10) >>> 0
    const hasInSocketBit =
      hasExplicitRawFlags || hasExplicitNumFlags
        ? (nextRawFlags & 0x08) !== 0
        : (item.inSocket ?? existing.inSocket) === true || (nextRawFlags & 0x08) !== 0
    // D2Client.dll 0x6FB32320 -> D2Common.#11145: reload replaces item data in-place without
    // leaking stale optional affix/stat fields from `existing`; only structural container placement
    // falls back to `existing` when omitted on the incoming payload.
    const reloaded: ItemData = {
      ...item,
      container: existing.container,
      ownerType: item.ownerType ?? existing.ownerType,
      ownerId: item.ownerId ?? existing.ownerId,
      bodyLoc: item.bodyLoc || existing.bodyLoc,
      equippedSlot: item.equippedSlot || existing.equippedSlot,
      gridX: item.gridX ?? existing.gridX,
      gridY: item.gridY ?? existing.gridY,
      storePage: item.storePage ?? existing.storePage,
      worldX: item.worldX ?? existing.worldX,
      worldY: item.worldY ?? existing.worldY,
      x: item.x ?? existing.x,
      y: item.y ?? existing.y,
      identified: nextIdentified,
      inSocket: hasInSocketBit,
      rawFlags: nextRawFlags,
      ...(hasExplicitNumFlags
        ? { flags: (nextIdentified ? (item.flags as number) | 0x10 : (item.flags as number) & ~0x10) >>> 0 }
        : typeof existing.flags === 'number'
          ? { flags: nextRawFlags }
          : {}),
    }
    const id = reloaded.id
    if (ctx.inventory.has(id)) ctx.inventory.set(id, reloaded)
    if (ctx.stash.has(id)) ctx.stash.set(id, reloaded)
    if (ctx.cube.has(id)) ctx.cube.set(id, reloaded)
    if (ctx.belt.has(id)) {
      ctx.belt.set(id, reloaded)
      for (const [bSlot, bItem] of ctx.beltBySlot.entries()) {
        if (bItem.id === id) ctx.beltBySlot.set(bSlot, reloaded)
      }
    }
    if (ctx.equipment.has(id)) {
      ctx.equipment.set(id, reloaded)
      for (const [eSlot, eItem] of ctx.equipmentBySlot.entries()) {
        if (eItem.id === id) ctx.equipmentBySlot.set(eSlot, reloaded)
      }
    }
    if (ctx.hasMercItemId(id)) {
      ctx.merc.set(id, reloaded)
      for (const [mSlot, mItem] of ctx.mercBySlot.entries()) {
        if (mItem.id === id) ctx.mercBySlot.set(mSlot, reloaded)
      }
    }
    if (ctx.shop.has(id)) ctx.shop.set(id, reloaded)
    if (ctx.tradeSelf.has(id)) ctx.tradeSelf.set(id, reloaded)
    if (ctx.tradePartner.has(id)) ctx.tradePartner.set(id, reloaded)
    if (ctx.ground.has(id)) ctx.ground.set(id, reloaded)
    const remoteLoc = ctx.remoteEquipmentByItemId.get(id)
    if (remoteLoc && !ctx.isHeldInNonGroundContainer(id) && !ctx.ground.has(id)) {
      ctx.remoteEquipmentByPlayerId.get(remoteLoc.playerId)?.set(remoteLoc.slot, reloaded)
    }
    for (const [parentId, children] of ctx.sockets.entries()) {
      const idx = children.findIndex((c) => c.id === id)
      if (idx >= 0) {
        const nextChildren = [...children]
        nextChildren[idx] = reloaded
        ctx.sockets.set(parentId, nextChildren)
      }
    }
    if (ctx.cursor?.id === id) ctx.cursor = reloaded
    ctx.allById.set(id, reloaded)
    if (reloaded.container !== 'socket') {
      ctx.syncEmbeddedSocketChildren(reloaded)
    }
    if (!hasInSocketBit && isLocalPlayerOwner && ctx.cursor !== null) {
      // D2Client.dll 0x6FB323C9..0x6FB323DD: INVENTORY_SetCursorItem(pInv, NULL) (#10466)
      // detaches cursor WITHOUT calling FreeClientUnit on the held cursor item or its socket children.
      ctx.cursor = null
    }
    ctx.revision++
    ctx.hudRevision++
    return true
  }

  // 0x9D action 0x11 AutoUnequip (D2Client.dll 0x6fb5e923 -> 0x6fb35710):
  // Unequips from body slot; for non-local owners (remote player / local or remote merc) returns after unequip
  // (0x6fb358c8: cmp edi, gpPlayer; jne ret). For the local player: clears activeWeaponSlot4/5
  // ([0x6fbcbf58]/[0x6fbcbf5c]) on bodyLoc 4/5, places item into inventory page 0 (storePage 1)
  // via D2Common.#11107/#10405/#10058 (NEVER belt), and clears cursor via #10466(pInv, 0).
  if (action === 0x11) {
    const reqSlot = getBodySlot(item)
    if (isRemotePlayerOwner || isUnassignedSelfPlayerOwner) {
      ctx.removeRemotePlayerItem(item.id, item.ownerId, reqSlot)
      return true
    }
    if (isRemoteMercOwner) {
      ctx.removeRemoteMercItem(item.id, item.ownerId, reqSlot)
      return true
    }
    if (isLocalMercOwner) {
      ctx.removeLocalMercItem(item.id, reqSlot)
      return true
    }
    if (!isLocalPlayerOwner) {
      // D2Client.dll 0x6fb35879/0x6fb358c8 (`cmp edi, gpPlayer; jne ret`): non-{player,merc} owners
      // can never match gpPlayer, so never mutate local inventory, weapon slots, or cursor.
      return true
    }
    const prevEq = ctx.equipment.get(item.id) ?? (reqSlot > 0 ? ctx.equipmentBySlot.get(reqSlot) : undefined)
    // D2Client.dll 0x6FB3577C (`#10412` NULL -> return): never fabricate an inventory item on an empty bodyLoc slot.
    if (!prevEq) {
      return true
    }
    const unequipSlot = reqSlot || getBodySlot(prevEq)
    if (unequipSlot === 4) {
      ctx.activeWeaponSlot4 = 0
    } else if (unequipSlot === 5) {
      ctx.activeWeaponSlot5 = 0
    }
    ctx.removeItemById(item.id)
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    if (unequipSlot > 0 && ctx.equipmentBySlot.get(unequipSlot)?.id === item.id) {
      ctx.equipmentBySlot.delete(unequipSlot)
    }
    const isIdentified =
      item.identified !== undefined ? Boolean(item.identified) : (numericFlags & 0x10) !== 0
    const cleanedRaw = ((numericFlags & ~0x01) | (isIdentified ? 0x10 : 0)) >>> 0
    const nextRawFlags = (isIdentified ? cleanedRaw : cleanedRaw & ~0x10) >>> 0
    const storedInv: ItemData = {
      ...item,
      container: 'inventory',
      location: 0,
      storePage: 1,
      bodyLoc: 0,
      equippedSlot: 0,
      equipped: false,
      gridX: item.gridX ?? item.x,
      gridY: item.gridY ?? item.y,
      identified: isIdentified,
      rawFlags: nextRawFlags,
      ...(typeof item.flags === 'number'
        ? {
            flags: (isIdentified
              ? (item.flags & ~0x01) | 0x10
              : item.flags & ~0x11) >>> 0,
          }
        : {}),
    }
    ctx.inventory.set(storedInv.id, storedInv)
    ctx.allById.set(storedInv.id, storedInv)
    ctx.syncEmbeddedSocketChildren(storedInv)
    if (ctx.cursor !== null) {
      // D2Client.dll 0x6FB3593B: INVENTORY_SetCursorItem(pInv, 0) (#10466) detaches cursor WITHOUT
      // calling FreeClientUnit on an unrelated held cursor item or its socket children.
      ctx.cursor = null
    }
    return true
  }

  // 0x05 RemoveFromContainer (D2Client.dll 0x6fb344f0):
  // Container-scoped removal (inventory/stash/cube/tradeSelf/tradePartner/cursor); never removes items
  // exclusively in equipment/merc/shop/ground, and never allows remote players/mercs to delete local
  // items or hijack the local player's cursor.
  if (action === 0x05) {
    if (isRemoteMercOwner || isOtherNonPlayerOwner) {
      return true
    }
    if (container === 'tradePartner' || (ctx.tradePartner.has(item.id) && !ctx.isHeldInLocalPlayerContainer(item.id))) {
      if (isDeleted && ctx.tradePartner.delete(item.id)) {
        ctx.deleteIfUnheld(item.id)
      }
      return true
    }
    if (isLocalMercOwner) {
      ctx.removeLocalMercItem(item.id)
      return true
    }
    if (!isLocalPlayerOwner) {
      return true
    }
    if (isDeleted) {
      const removed = ctx.removeContainerGridOrCursorItem(item.id)
      if (removed !== undefined) {
        ctx.deleteIfUnheld(item.id)
      }
      return true
    }
    // Pickup from container grid to local player cursor (IFLAG_DELETED clear, D2Client.dll 0x6FB34582 #10646):
    // Strictly requires item membership in owner's container; never deletes ground/shop or fabricates cursor item.
    const removedFromGrid = ctx.removeContainerGridOrCursorItem(item.id)
    if (removedFromGrid === undefined) {
      return true
    }
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    const cursorItem05: ItemData = {
      ...item,
      container: 'cursor',
    }
    ctx.cursor = cursorItem05
    ctx.allById.set(item.id, cursorItem05)
    ctx.syncEmbeddedSocketChildren(cursorItem05)
    return true
  }

  // 0x9C action 0x0D HandleItemSwapInContainer (D2Client.dll 0x6FB35AA0 -> 0x6FB33D00 / 0x6FB33EC0):
  // Looks up existing item in the client item hash table (0x6FBBAE08, returning if absent) and
  // dispatches strictly on existing `pItem->dwAnimMode` ([eax+0x10]), NOT `pInv->pCursorItem`:
  // - in container grid (mode 0) -> 0x6FB33D00: remove from container, recreate if flags&0x01, move to cursor.
  // - on cursor (mode 4) -> 0x6FB33EC0: reject storePage === 0 (0xFF), place into container WITHOUT clearing cursor.
  // In D2Game.dll 0x6FCF7300 (C2S 0x1F), `#10050` appends `pTargetItem` (0x6FCF753B) before `pCursorItem`
  // (0x6FCF7624), and `D2Common.#10466` (0x6FD71790) overwrites `[pInv+0x20]` without freeing the displaced
  // cursor item or clearing its `dwAnimMode == 4`, so `existing0d.container === 'cursor'` must be accepted
  // even after `this.cursor` has already shifted to the swapped-out container item.
  if (action === 0x0d) {
    if (!isLocalPlayerOwner) {
      return true
    }
    const existing0d = ctx.allById.get(item.id)
    if (!existing0d) {
      return true
    }
    const existingInContainer =
      ctx.inventory.has(item.id) ||
      ctx.stash.has(item.id) ||
      ctx.cube.has(item.id) ||
      ctx.tradeSelf.has(item.id) ||
      ctx.tradePartner.has(item.id)
    if (existingInContainer) {
      ctx.removeContainerGridOrCursorItem(item.id)
      if ((numericFlags & 0x01) !== 0) {
        ctx.deleteSocketChildren(item.id)
      }
      ctx.remoteMercShadowedIds.delete(item.id)
      ctx.remotePlayerShadowedIds.delete(item.id)
      const cursor0d: ItemData = {
        ...item,
        container: 'cursor',
        location: 4,
        bodyLoc: 0,
        equippedSlot: 0,
      }
      ctx.cursor = cursor0d
      ctx.allById.set(item.id, cursor0d)
      ctx.syncEmbeddedSocketChildren(cursor0d)
      return true
    }
    if (ctx.cursor?.id === item.id || existing0d.container === 'cursor') {
      if (item.invPage === 0xff) {
        return true
      }
      const targetPage =
        item.storePage === 2
          ? 'tradePartner'
          : item.storePage === 3
            ? 'tradeSelf'
            : item.storePage === 4
              ? 'cube'
              : item.storePage === 5
                ? 'stash'
                : container === 'stash' || container === 'cube' || container === 'tradeSelf' || container === 'tradePartner'
                  ? container
                  : 'inventory'
      const stored0d: ItemData = {
        ...item,
        container: targetPage,
        location: 0,
      }
      if (targetPage === 'inventory') ctx.inventory.set(stored0d.id, stored0d)
      else if (targetPage === 'stash') ctx.stash.set(stored0d.id, stored0d)
      else if (targetPage === 'cube') ctx.cube.set(stored0d.id, stored0d)
      else if (targetPage === 'tradeSelf') ctx.tradeSelf.set(stored0d.id, stored0d)
      else if (targetPage === 'tradePartner') ctx.tradePartner.set(stored0d.id, stored0d)
      ctx.allById.set(stored0d.id, stored0d)
      ctx.syncEmbeddedSocketChildren(stored0d)
      return true
    }
    return true
  }

  // 0x9C action 0x10 HandleItemSwapInBelt (D2Client.dll 0x6FB32E10 -> 0x6FB32A00 / 0x6FB32B20):
  // Looks up existing item in the client item hash table (0x6FBBAE08, returning if absent) and
  // dispatches strictly on existing `pItem->dwAnimMode` ([eax+0x10]), NOT `pInv->pCursorItem`:
  // - in belt (mode 2) -> 0x6FB32A00: remove from belt, move to cursor.
  // - on cursor (mode 4) -> 0x6FB32B20: place into belt slot WITHOUT clearing cursor or deleting occupant.
  // In D2Game.dll 0x6FCF5A00 (C2S 0x25), `#10050` appends `pBeltItem` (0x6FCF5B53) before `pCursorItem`
  // (0x6FCF5BE0), so `existing10.container === 'cursor'` must be accepted after `this.cursor` shifts.
  if (action === 0x10) {
    if (!isLocalPlayerOwner) {
      return true
    }
    const existing10 = ctx.allById.get(item.id)
    if (!existing10) {
      return true
    }
    if (ctx.belt.has(item.id)) {
      ctx.removeBeltItem(item.id)
      ctx.remoteMercShadowedIds.delete(item.id)
      ctx.remotePlayerShadowedIds.delete(item.id)
      const cursor10: ItemData = {
        ...item,
        container: 'cursor',
        location: 4,
        bodyLoc: 0,
        equippedSlot: 0,
      }
      ctx.cursor = cursor10
      ctx.allById.set(item.id, cursor10)
      ctx.syncEmbeddedSocketChildren(cursor10)
      return true
    }
    if (ctx.cursor?.id === item.id || existing10.container === 'cursor') {
      const bSlot = item.gridX ?? item.x ?? 0
      const stored10: ItemData = {
        ...item,
        container: 'belt',
        location: 2,
      }
      ctx.belt.set(stored10.id, stored10)
      ctx.beltBySlot.set(bSlot, stored10)
      ctx.allById.set(stored10.id, stored10)
      ctx.syncEmbeddedSocketChildren(stored10)
      return true
    }
    return true
  }

  // 0x9D action 0x15 HandleItemUpdateStats (D2Client.dll 0x6FB34F00):
  // Player-only (0x6FB34F73: owner->type != 0 returns). Dispatches by bitstream location:
  // 0 (container, self only, storePage!=0), 1 (equipped, self/remote, slot must be occupied),
  // 2 (belt, self only), 4 (cursor, self only); locations 3/5/6 are no-ops.
  if (action === 0x15) {
    if (!isPlayerOwnerType) {
      return true
    }
    const loc = item.location
    if (loc === 3 || loc === 5 || loc === 6) {
      return true
    }
    if (loc === 1) {
      const slot = getBodySlot(item)
      if (slot <= 0) return true
      if (isRemoteOrUnassignedPlayer) {
        const pid = item.ownerId
        const playerSlots = pid ? ctx.remoteEquipmentByPlayerId.get(pid) : undefined
        const prevInSlot = playerSlots?.get(slot)
        if (!prevInSlot) return true
        const prevId = prevInSlot.id
        if (prevId !== item.id) {
          playerSlots!.delete(slot)
          ctx.releaseRemotePlayerItemIndex(prevId, pid, true)
          ctx.deleteIfUnheld(prevId)
        } else if (!ctx.isHeldByOtherRemotePlayer(item.id, pid)) {
          ctx.remotePlayerSockets.delete(item.id)
          if (
            !ctx.isHeldInNonGroundContainer(item.id) &&
            !ctx.ground.has(item.id) &&
            !ctx.remotePlayerShadowedIds.has(item.id)
          ) {
            ctx.deleteSocketChildren(item.id)
          }
        }
        const stored15Remote: ItemData = { ...item, container: 'equipment', location: 1 }
        playerSlots!.set(slot, stored15Remote)
        ctx.remoteEquipmentByItemId.set(stored15Remote.id, { playerId: pid!, slot })
        if (ctx.isHeldInLocalPlayerContainer(stored15Remote.id)) {
          ctx.remotePlayerShadowedIds.add(stored15Remote.id)
        } else {
          ctx.remotePlayerShadowedIds.delete(stored15Remote.id)
        }
        if (!ctx.isHeldInNonGroundContainer(stored15Remote.id) && !ctx.ground.has(stored15Remote.id)) {
          ctx.allById.set(stored15Remote.id, stored15Remote)
        }
        return true
      }
      const prevInSlot = ctx.equipmentBySlot.get(slot)
      if (!prevInSlot) return true
      const prevId = prevInSlot.id
      if (prevId !== item.id) {
        ctx.equipment.delete(prevId)
        ctx.equipmentBySlot.delete(slot)
        ctx.deleteSocketChildren(prevId)
        ctx.deleteIfUnheld(prevId)
      } else {
        ctx.deleteSocketChildren(item.id)
      }
      const stored15Eq: ItemData = { ...item, container: 'equipment', location: 1 }
      ctx.equipment.set(stored15Eq.id, stored15Eq)
      ctx.equipmentBySlot.set(slot, stored15Eq)
      ctx.allById.set(stored15Eq.id, stored15Eq)
      ctx.syncEmbeddedSocketChildren(stored15Eq)
      if (slot === 4) ctx.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored15Eq.code)
      else if (slot === 5) ctx.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored15Eq.code)
      if ((numericFlags & 0x08) === 0 && ctx.cursor !== null) {
        ctx.cursor = null
      }
      return true
    }
    if (!isLocalPlayerOwner) {
      return true
    }
    if (loc === 0) {
      if (item.invPage === 0xff) return true
      ctx.removeItemById(item.id)
      ctx.deleteSocketChildren(item.id)
      const targetCont =
        item.storePage === 2
          ? 'tradePartner'
          : item.storePage === 3
            ? 'tradeSelf'
            : item.storePage === 4
              ? 'cube'
              : item.storePage === 5
                ? 'stash'
                : container === 'stash' || container === 'cube' || container === 'tradeSelf' || container === 'tradePartner'
                  ? container
                  : 'inventory'
      const stored15Cont: ItemData = { ...item, container: targetCont, location: 0 }
      if (targetCont === 'inventory') ctx.inventory.set(stored15Cont.id, stored15Cont)
      else if (targetCont === 'stash') ctx.stash.set(stored15Cont.id, stored15Cont)
      else if (targetCont === 'cube') ctx.cube.set(stored15Cont.id, stored15Cont)
      else if (targetCont === 'tradeSelf') ctx.tradeSelf.set(stored15Cont.id, stored15Cont)
      else if (targetCont === 'tradePartner') ctx.tradePartner.set(stored15Cont.id, stored15Cont)
      ctx.allById.set(stored15Cont.id, stored15Cont)
      ctx.syncEmbeddedSocketChildren(stored15Cont)
      if (targetCont !== 'tradePartner' && ctx.cursor !== null) {
        ctx.cursor = null
      }
      return true
    }
    if (loc === 2) {
      const bSlot = item.gridX ?? item.x ?? 0
      ctx.removeItemById(item.id)
      ctx.deleteSocketChildren(item.id)
      const stored15Belt: ItemData = { ...item, container: 'belt', location: 2 }
      ctx.belt.set(stored15Belt.id, stored15Belt)
      ctx.beltBySlot.set(bSlot, stored15Belt)
      ctx.allById.set(stored15Belt.id, stored15Belt)
      ctx.syncEmbeddedSocketChildren(stored15Belt)
      return true
    }
    if (loc === 4) {
      ctx.removeItemById(item.id)
      ctx.deleteSocketChildren(item.id)
      const stored15Cur: ItemData = { ...item, container: 'cursor', location: 4 }
      ctx.cursor = stored15Cur
      ctx.allById.set(stored15Cur.id, stored15Cur)
      ctx.syncEmbeddedSocketChildren(stored15Cur)
      return true
    }
    return true
  }

  // 0x9D action 0x16 HandleItemCopyToCursor (D2Client.dll 0x6FB33790):
  // Frees existing item + socket children, forces STAT_QUANTITY (0x46 = 70) = 1 (0x6FB3381F..26),
  // never checks IFLAG_DELETED (0x20), and places on local player cursor only.
  if (action === 0x16) {
    if (!isLocalPlayerOwner) {
      return true
    }
    const reqSlot16 = getBodySlot(item)
    const prevEq16 = ctx.equipment.get(item.id)
    const unequipSlot16 = reqSlot16 || (prevEq16 ? getBodySlot(prevEq16) : 0)
    if (unequipSlot16 === 4) {
      ctx.activeWeaponSlot4 = 0
    } else if (unequipSlot16 === 5) {
      ctx.activeWeaponSlot5 = 0
    }
    ctx.removeItemById(item.id)
    ctx.deleteSocketChildren(item.id)
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    const baseStats16 = Array.isArray(item.stats) ? item.stats : []
    const hasQtyStat = baseStats16.some((s) => s.statId === 70)
    const clampedStats16 = hasQtyStat
      ? baseStats16.map((s) => (s.statId === 70 ? { ...s, value: 1 } : s))
      : [...baseStats16, { statId: 70, param: 0, value: 1 }]
    const cursorItem16: ItemData = {
      ...item,
      quantity: 1,
      stats: clampedStats16,
      container: 'cursor',
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
    }
    ctx.cursor = cursorItem16
    ctx.allById.set(item.id, cursorItem16)
    ctx.syncEmbeddedSocketChildren(cursorItem16)
    return true
  }

  // 0x9D action 0x09 HandleItemSwapBodyItem (D2Client.dll 0x6FB369E0):
  // Dispatches STRICTLY on IFLAG_SWITCHIN (0x40 -> 0x6FB35CF0) vs IFLAG_SWITCHOUT (0x80 -> 0x6FB34300);
  // when NEITHER flag is set, complete no-op (0x6FB36A2A). Non-player/non-local-merc owners are ignored;
  // local merc switchout removes only from merc slots without touching local cursor.
  if (action === 0x09) {
    const isSwitchIn = (numericFlags & 0x40) !== 0
    const isSwitchOut = !isSwitchIn && (numericFlags & 0x80) !== 0
    if (!isSwitchIn && !isSwitchOut) {
      return true
    }
    const reqSlot09 = getBodySlot(item)
    if (isLocalMercOwner) {
      if (isSwitchOut) {
        ctx.removeLocalMercItem(item.id, reqSlot09)
        return true
      }
      if (reqSlot09 > 0) {
        if (ctx.isHeldInPlayerNonMercContainer(item.id)) {
          return true
        }
        const prevInSlot = ctx.mercBySlot.get(reqSlot09)
        if (prevInSlot && prevInSlot.id !== item.id) {
          ctx.merc.delete(prevInSlot.id)
          ctx.mercBySlot.delete(reqSlot09)
          ctx.deleteIfUnheld(prevInSlot.id)
        }
        for (const [oldSlot, oldEq] of [...ctx.mercBySlot.entries()]) {
          if (oldSlot !== reqSlot09 && oldEq.id === item.id) {
            ctx.mercBySlot.delete(oldSlot)
          }
        }
        const stored09Merc: ItemData = {
          ...item,
          container: 'merc',
          location: 1,
          bodyLoc: reqSlot09,
          equippedSlot: reqSlot09,
        }
        ctx.merc.set(stored09Merc.id, stored09Merc)
        ctx.mercBySlot.set(reqSlot09, stored09Merc)
        if (
          !ctx.isHeldInPlayerNonMercContainer(stored09Merc.id) &&
          !ctx.ground.has(stored09Merc.id) &&
          !ctx.tradePartner.has(stored09Merc.id) &&
          !ctx.shop.has(stored09Merc.id)
        ) {
          ctx.allById.set(stored09Merc.id, stored09Merc)
        }
      }
      return true
    }
    if (!isPlayerOwnerType) {
      return true
    }
    if (isSwitchOut) {
      if (isRemoteOrUnassignedPlayer) {
        const pid = item.ownerId
        const playerSlots = pid ? ctx.remoteEquipmentByPlayerId.get(pid) : undefined
        const targetEq = reqSlot09 > 0 ? playerSlots?.get(reqSlot09) : undefined
        const targetId = targetEq ? targetEq.id : item.id
        ctx.removeRemotePlayerItem(targetId, pid, reqSlot09)
        return true
      }
      // Preserve equipment-scoping invariant: never steal or drop an item held in stash/inventory/etc.
      if (ctx.isHeldOutsideLocalEquipAndCursor(item.id) && !ctx.equipment.has(item.id)) {
        return true
      }
      // D2Client.dll 0x6FB3436B: look up equipped item by bodyLoc (#11139) first.
      const slotItem = reqSlot09 > 0 ? ctx.equipmentBySlot.get(reqSlot09) : ctx.equipment.get(item.id)
      const targetId = slotItem ? slotItem.id : item.id
      const removedEq = ctx.removeLocalEquipmentItem(targetId, reqSlot09)
      const isHeldElsewhere = ctx.isHeldOutsideLocalEquipAndCursor(targetId)
      const unequipSlot = (removedEq ? getBodySlot(removedEq) : 0) || reqSlot09
      if (removedEq !== undefined || (reqSlot09 > 0 && !isHeldElsewhere)) {
        if (unequipSlot === 4) {
          ctx.activeWeaponSlot4 = 0
        } else if (unequipSlot === 5) {
          ctx.activeWeaponSlot5 = 0
        }
      }
      if (removedEq === undefined && isHeldElsewhere) {
        return true
      }
      if ((numericFlags & 0x01) !== 0) {
        ctx.deleteSocketChildren(targetId)
      }
      ctx.remoteMercShadowedIds.delete(targetId)
      ctx.remotePlayerShadowedIds.delete(targetId)
      const cursorItem09: ItemData = {
        ...(removedEq ?? item),
        ...item,
        id: targetId,
        container: 'cursor',
        location: 4,
        bodyLoc: 0,
        equippedSlot: 0,
      }
      ctx.cursor = cursorItem09
      ctx.allById.set(targetId, cursorItem09)
      ctx.syncEmbeddedSocketChildren(cursorItem09)
      return true
    }
    // isSwitchIn (0x40 -> 0x6FB35CF0): equip into bodyLoc WITHOUT clearing cursor or moving occupant to cursor.
    if (reqSlot09 <= 0) {
      return true
    }
    if (isRemoteOrUnassignedPlayer) {
      const pid = item.ownerId
      if (!pid) return true
      let playerSlots = ctx.remoteEquipmentByPlayerId.get(pid)
      if (!playerSlots) {
        playerSlots = new ArmSlotMap()
        ctx.remoteEquipmentByPlayerId.set(pid, playerSlots)
      }
      const prevInSlot = playerSlots.get(reqSlot09)
      if (prevInSlot && prevInSlot.id !== item.id) {
        playerSlots.delete(reqSlot09)
        ctx.releaseRemotePlayerItemIndex(prevInSlot.id, pid, true)
        ctx.deleteIfUnheld(prevInSlot.id)
      }
      for (const [oldSlot, oldEq] of [...playerSlots.entries()]) {
        if (oldSlot !== reqSlot09 && oldEq.id === item.id) {
          playerSlots.delete(oldSlot)
        }
      }
      const stored09Remote: ItemData = { ...item, container: 'equipment', location: 1 }
      playerSlots.set(reqSlot09, stored09Remote)
      ctx.remoteEquipmentByItemId.set(stored09Remote.id, { playerId: pid, slot: reqSlot09 })
      if (ctx.isHeldInLocalPlayerContainer(stored09Remote.id)) {
        ctx.remotePlayerShadowedIds.add(stored09Remote.id)
      } else {
        ctx.remotePlayerShadowedIds.delete(stored09Remote.id)
      }
      if (!ctx.isHeldInNonGroundContainer(stored09Remote.id) && !ctx.ground.has(stored09Remote.id)) {
        ctx.allById.set(stored09Remote.id, stored09Remote)
      }
      return true
    }
    const prevCur09 = ctx.cursor
    if (prevCur09?.id !== item.id) {
      ctx.removeLocalEquipmentItem(item.id, reqSlot09)
    }
    const prevInSlot09 = ctx.equipmentBySlot.get(reqSlot09)
    if (prevInSlot09 && prevInSlot09.id !== item.id) {
      ctx.equipment.delete(prevInSlot09.id)
      ctx.equipmentBySlot.delete(reqSlot09)
      ctx.deleteIfUnheld(prevInSlot09.id)
    }
    const stored09: ItemData = {
      ...item,
      container: 'equipment',
      location: 1,
      bodyLoc: reqSlot09,
      equippedSlot: reqSlot09,
    }
    ctx.equipment.set(stored09.id, stored09)
    ctx.equipmentBySlot.set(reqSlot09, stored09)
    ctx.allById.set(stored09.id, stored09)
    ctx.syncEmbeddedSocketChildren(stored09)
    if (reqSlot09 === 4) ctx.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored09.code)
    else if (reqSlot09 === 5) ctx.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored09.code)
    return true
  }

  // 0x08 Unequip (D2Client.dll 0x6fb35ed0):
  // At 0x6fb35fee, D2Client strictly checks `cmp owner, gpPlayerUnit`.
  // For ANY non-local owner (remote players, remote mercs, AND local mercs), removes/frees ONLY from
  // that owner's equipment and NEVER touches the local player's cursor!
  // Only for gpPlayerUnit does it clear activeWeaponSlot4/5 (0x6fb3601c..0x6fb3602a), delete on
  // IFLAG_DELETED (0x20), else move to cursor and clear ITEMFLAG_NOEQUIP (0x4000, 0x6fb360ea..0x6fb36105).
  if (action === 0x08) {
    const reqSlot = getBodySlot(item)
    if (isRemoteOrUnassignedPlayer) {
      ctx.removeRemotePlayerItem(item.id, item.ownerId, reqSlot)
      return true
    }
    if (isRemoteMercOwner) {
      ctx.removeRemoteMercItem(item.id, item.ownerId, reqSlot)
      return true
    }
    if (isLocalMercOwner) {
      ctx.removeLocalMercItem(item.id, reqSlot)
      return true
    }
    if (!isLocalPlayerOwner) {
      return true
    }
    const removedEq = ctx.removeLocalEquipmentItem(item.id, reqSlot)
    const isHeldElsewhere = ctx.isHeldOutsideLocalEquipAndCursor(item.id)
    const unequipSlot = (removedEq ? getBodySlot(removedEq) : 0) || reqSlot
    if (removedEq !== undefined || (reqSlot > 0 && !isHeldElsewhere)) {
      if (unequipSlot === 4) {
        ctx.activeWeaponSlot4 = 0
      } else if (unequipSlot === 5) {
        ctx.activeWeaponSlot5 = 0
      }
    }
    if (isDeleted) {
      if (removedEq !== undefined) {
        ctx.deleteIfUnheld(item.id)
      }
      return true
    }
    if (removedEq === undefined && isHeldElsewhere) {
      return true
    }
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    const cursorItem: ItemData = {
      ...item,
      ...clearNoEquipFlag113c(item),
      container: 'cursor',
      location: 4,
      bodyLoc: 0,
      equippedSlot: 0,
    }
    ctx.cursor = cursorItem
    ctx.allById.set(item.id, cursorItem)
    ctx.syncEmbeddedSocketChildren(cursorItem)
    return true
  }

  // 0x0F RemoveFromBelt (D2Client.dll 0x6fb32c60):
  // Strictly targets gpPlayer's belt inventory (0x6fb32c81 / 0x6fb32d07 #10646); branches
  // strictly on IFLAG_DELETED (0x20 at 0x6FB32D8B): if set, frees unit; if clear, moves to cursor.
  if (action === 0x0f) {
    if (!isLocalPlayerOwner) {
      return true
    }
    const removedBelt = ctx.removeBeltItem(item.id)
    if (removedBelt === undefined) {
      return true
    }
    if (isDeleted) {
      ctx.deleteIfUnheld(item.id)
      return true
    }
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    const cursorBeltItem: ItemData = {
      ...item,
      container: 'cursor',
      location: 4,
    }
    ctx.cursor = cursorBeltItem
    ctx.allById.set(item.id, cursorBeltItem)
    ctx.syncEmbeddedSocketChildren(cursorBeltItem)
    return true
  }

  // Remaining cursor-placement actions (0x01 GroundToCursor, 0x12 ToCursor):
  // STRICTLY gated on `isLocalPlayerOwner` so non-local players and mercenaries can never hijack local cursor.
  // Note: 0x00 AddToGround (0x6FB34BB0), 0x02 DroppedToGround (0x6FB34990), and 0x04 PutInContainer (0x6FB34750)
  // NEVER call SetCursorItem even if malformed wire location === 4.
  // 0x6FB34B17 (`0x01` PickedFromGround): strictly verifies bitstream mode == 4 when provided.
  if (action === 0x01 && item.location !== undefined && item.location !== 4) {
    return true
  }
  if (action === 0x01 || action === 0x12) {
    if (!isLocalPlayerOwner) {
      return true
    }
    ctx.removeItemById(item.id)
    // D2Client.dll 0x6FB33A48 (0x12 ToCursor -> 0x6FB56EF0 -> 0x6FB32550): recursively free old socket children.
    if (action === 0x12) {
      ctx.deleteSocketChildren(item.id)
    }
    ctx.remoteMercShadowedIds.delete(item.id)
    ctx.remotePlayerShadowedIds.delete(item.id)
    const cursorItem: ItemData = {
      ...item,
      container: 'cursor',
    }
    ctx.cursor = cursorItem
    ctx.allById.set(item.id, cursorItem)
    ctx.syncEmbeddedSocketChildren(cursorItem)
    return true
  }

  return false
}
