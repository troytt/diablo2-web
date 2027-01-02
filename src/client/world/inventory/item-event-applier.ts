/**
 * Primary `ClientInventoryManager.applyItemEvent` dispatcher and container placement logic.
 */

import type { ItemContainer, ItemData } from '../../../netproto/index.ts'
import type { ApplyItemEventOptions, InventoryManagerContext, ItemEventContext } from './inventory-types.ts'
import { ArmSlotMap, getBodySlot, getOppositeHandSlot, getSwapCounterpartSlot, isValidIndirectSwapSlot, resolveWeaponClassEnum10332 } from './container-maps.ts'
import { handleEarlyItemAction } from './item-event-actions.ts'

export function applyItemEventImpl(
  ctx: InventoryManagerContext,
  action: number | string,
  item: ItemData,
  container: ItemContainer,
  selfId?: number,
  options?: ApplyItemEventOptions,
): void {
  ctx.revision++
  if (action === 'remove' || action === 'sell') {
    ctx.removeItemById(item.id)
    ctx.deleteSocketChildren(item.id)
    return
  }
  const isPlayerOwnerType =
    item.ownerType === undefined || item.ownerType === 0 || item.ownerType === 'player'
  const isRemotePlayerOwner =
    (item.ownerType === 0 || item.ownerType === 'player') &&
    item.ownerId !== undefined &&
    item.ownerId !== 0 &&
    selfId !== undefined &&
    selfId !== 0 &&
    item.ownerId !== selfId
  const isUnassignedSelfPlayerOwner =
    (item.ownerType === 0 || item.ownerType === 'player') &&
    item.ownerId !== undefined &&
    item.ownerId !== 0 &&
    selfId === 0
  // Strictly matches D2Client.dll `cmp owner, gpPlayerUnit` (`0x6FB35FEE`, `0x6FB36311`, `0x6FB3670F`, `0x6FB358C8`):
  // NEVER evaluates true when gpPlayerUnit is unassigned (selfId === 0 with explicit ownerId), for remote
  // players, for mercenaries (`ownerType === 1`), or for other non-player owners.
  const isRemoteOrUnassignedPlayer = isRemotePlayerOwner || isUnassignedSelfPlayerOwner
  const isLocalPlayerOwner = isPlayerOwnerType && !isRemoteOrUnassignedPlayer
  const isMercOwnerType = item.ownerType === 1 || item.ownerType === 'monster'
  const isItemOwnerType = item.ownerType === 4 || item.ownerType === 'item'
  const effectiveSelfMercId =
    options?.selfMercId !== undefined ? options.selfMercId : ctx._selfMercId
  const isRemoteMercOwner =
    isMercOwnerType &&
    item.ownerId !== undefined &&
    item.ownerId !== 0 &&
    (effectiveSelfMercId === 0 || item.ownerId !== effectiveSelfMercId)
  const isLocalMercOwner = isMercOwnerType && !isRemoteMercOwner
  const isOtherNonPlayerOwner = !isPlayerOwnerType && !isMercOwnerType

  const numericFlags =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  const isDeleted =
    (numericFlags & 0x20) !== 0 ||
    Boolean(
      typeof item.flags === 'object' &&
        item.flags !== null &&
        (item.flags as { deleted?: boolean }).deleted,
    )

  const evCtx: ItemEventContext = {
    isPlayerOwnerType,
    isRemotePlayerOwner,
    isUnassignedSelfPlayerOwner,
    isRemoteOrUnassignedPlayer,
    isLocalPlayerOwner,
    isMercOwnerType,
    isItemOwnerType,
    effectiveSelfMercId,
    isRemoteMercOwner,
    isLocalMercOwner,
    isOtherNonPlayerOwner,
    numericFlags,
    isDeleted,
  }
  if (handleEarlyItemAction(ctx, action, item, container, options, evCtx)) {
    return
  }

  // 0x9D action 0x17 HandleItemWeaponSwitch (D2Client.dll 0x6FB369B0 -> 0x6FB35B30):
  // - 0x6FB35B5E (`cmpl $0x0, (%edi)`): strictly player (`ownerType === 0`) ONLY — never mercenaries (`ownerType === 1`).
  // - 0x6FB35B9B (`ITEMS_CheckItemFlag(item, 0x01)`): requires `ITEM_FLAG_EQUIPPED (0x01)`.
  if (action === 0x17) {
    if (!isPlayerOwnerType || (numericFlags & 0x01) === 0) {
      return
    }
  }
  // 0x9D action 0x14 HandleItemMoveToBodyLoc (D2Client.dll 0x6FB354E0):
  // For gpPlayer (0x6FB3555C..0x6FB35599), requires existing item in local player's container (#10646);
  // returns early if absent.
  if (action === 0x14 && isLocalPlayerOwner) {
    const existsInLocalInv =
      ctx.inventory.has(item.id) ||
      ctx.cursor?.id === item.id ||
      ctx.stash.has(item.id) ||
      ctx.cube.has(item.id) ||
      ctx.tradeSelf.has(item.id) ||
      ctx.belt.has(item.id) ||
      ctx.equipment.has(item.id)
    if (!existsInLocalInv) {
      return
    }
  }

  const isBodyEquipAction =
    action === 0x06 ||
    action === 0x07 ||
    action === 0x08 ||
    action === 0x09 ||
    action === 0x14 ||
    action === 0x17
  let effectiveContainer = container
  if (isMercOwnerType && (effectiveContainer === 'equipment' || isBodyEquipAction)) {
    effectiveContainer = 'merc'
  } else if (isRemoteOrUnassignedPlayer && isBodyEquipAction) {
    // Force remote-player body-equip actions into isolated `equipment` regardless of malformed
    // wire `location` (e.g. `loc=3` ground or `loc=6` socket) so they never touch local containers.
    effectiveContainer = 'equipment'
  } else if (effectiveContainer === 'trade') {
    // Per D2Common.dll 0x6fd7c158 and D2Game.dll 0x6fc91b00:
    // - storePage === 2 (bInvPage = 1) is the partner's trade offer grid (sent via S2C 0x9C action=0x04 with no ownerId header).
    // - storePage === 3 (bInvPage = 2) is the local player's self trade offer grid.
    // Also support explicit remote ownerId on S2C 0x9D packets.
    if (
      (item.ownerId !== undefined && selfId !== undefined && item.ownerId !== selfId) ||
      (item.storePage === 2 && (item.ownerId === undefined || item.ownerId === 0 || item.ownerId === selfId))
    ) {
      effectiveContainer = 'tradePartner'
    } else {
      effectiveContainer = 'tradeSelf'
    }
  }

  // 0x9C action 0x04 HandleItemPutInContainer (D2Client.dll 0x6FB34750):
  // Rejects bInvPage == 0xFF (wire location === 0 && storePage === 0, or malformed location === 4 && storePage === 0)
  // at 0x6FB348F8 before mutating any container or allById.
  if (
    action === 0x04 &&
    ((item.location === 0 && item.invPage === 0xff) ||
      (item.location === 4 && (item.storePage === 0 || item.invPage === 0xff)))
  ) {
    return
  }
  // 0x9D action 0x07 HandleItemIndirectSwapBodyItem (D2Client.dll 0x6FB361A0, jump table 0x6FB36518):
  // Early-returns when bodyLoc is outside {4, 5, 11, 12} (entries 2..6 for 6..10 jump to 0x6FB364F1).
  if (action === 0x07 && effectiveContainer !== 'socket') {
    const slot07 = getBodySlot(item)
    if (!isValidIndirectSwapSlot(slot07)) {
      return
    }
  }

  // Remote mercenary / non-local monster isolation (D2Client.dll 0x6FB36540 -> 0x6FB54E20):
  // Handle ALL containers (including malformed `loc=3` ground and `loc=6` socket on `0x9D`) here so
  // a remote merc NEVER touches local `merc`, `mercBySlot`, `cursor`, `equipment`, `ground`, `allById`, or `sockets`.
  if (isRemoteMercOwner) {
    if (effectiveContainer === 'merc' || effectiveContainer === 'equipment') {
      const mercId = item.ownerId!
      const prevRemote = ctx.removeRemoteMercItem(item.id, mercId, 0, false)
      const rawIdRemote =
        item.identified !== undefined
          ? Boolean(item.identified)
          : ((item.rawFlags ?? 0) & 0x10) !== 0
      const storedRemote: ItemData = {
        ...item,
        container: 'merc',
        identified: rawIdRemote,
        ...(rawIdRemote
          ? {
              flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : item.flags,
              rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
            }
          : {
              flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : item.flags,
              rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
            }),
      }
      const slot = getBodySlot(storedRemote) || (prevRemote ? getBodySlot(prevRemote) : 0)
      if (slot > 0) {
        let mercSlots = ctx.remoteEquipmentByMercId.get(mercId)
        if (!mercSlots) {
          mercSlots = new Map<number, ItemData>()
          ctx.remoteEquipmentByMercId.set(mercId, mercSlots)
        }
        if (action === 0x07) {
          const oppositeSlot = getOppositeHandSlot(slot)
          if (oppositeSlot > 0) {
            const oppItem = mercSlots.get(oppositeSlot)
            if (oppItem && oppItem.id !== storedRemote.id) {
              mercSlots.delete(oppositeSlot)
              ctx.releaseRemoteMercItemIndex(oppItem.id, mercId, true)
            }
          }
        }
        const prevInSlot = mercSlots.get(slot)
        if (prevInSlot && prevInSlot.id !== storedRemote.id) {
          mercSlots.delete(slot)
          ctx.releaseRemoteMercItemIndex(prevInSlot.id, mercId, true)
        }
        mercSlots.set(slot, storedRemote)
        ctx.remoteEquipmentByMercItemId.set(storedRemote.id, { mercId, slot })
        if (ctx.isHeldInLocalPlayerContainer(storedRemote.id)) {
          ctx.remoteMercShadowedIds.add(storedRemote.id)
        } else {
          ctx.remoteMercShadowedIds.delete(storedRemote.id)
        }
        const embedded = (storedRemote as { socketedItems?: readonly ItemData[] }).socketedItems
        if (Array.isArray(embedded) && embedded.length > 0) {
          ctx.remoteMercSockets.set(
            storedRemote.id,
            embedded.map((c) => ({ ...c, ownerType: 4, ownerId: storedRemote.id, location: 6, container: 'socket', inSocket: true })),
          )
        }
      } else {
        ctx.releaseRemoteMercItemIndex(storedRemote.id, mercId, true)
      }
    }
    return
  }

  // Remote / unassigned player with malformed `loc=3` ground or `loc=6` socket on owned packet:
  // never delete/overwrite local player containers or `sockets` (real socket children carry `ownerType === 4`).
  if (isRemoteOrUnassignedPlayer) {
    if (effectiveContainer === 'socket') {
      return
    }
    if (effectiveContainer === 'ground' && (item.opcode === 0x9d || ctx.isHeldInLocalPlayerContainer(item.id))) {
      return
    }
  }

  // Non-{player,merc} owners:
  // - Only `ownerType === 4` (item) may carry `socket` children (`0x9D 0x13`).
  // - Objects, missiles, tiles, or invalid owner types cannot mutate local private containers, `sockets`,
  //   or collide-delete local items via `ground`.
  if (isOtherNonPlayerOwner) {
    if (effectiveContainer === 'socket') {
      if (!isItemOwnerType) {
        return
      }
    } else if (effectiveContainer === 'ground') {
      if (item.opcode === 0x9d || ctx.isHeldInLocalPlayerContainer(item.id)) {
        return
      }
    } else if (effectiveContainer !== 'tradePartner') {
      return
    }
  }

  // Local mercenary: only `merc` equipment (and non-colliding non-0x9D `ground`) permitted;
  // never populate player private containers and never alias/steal a live player non-merc item ID.
  if (isLocalMercOwner) {
    if (effectiveContainer === 'merc') {
      if (ctx.isHeldInPlayerNonMercContainer(item.id)) {
        return
      }
    } else if (
      effectiveContainer !== 'ground' ||
      item.opcode === 0x9d ||
      ctx.isHeldInPlayerNonMercContainer(item.id)
    ) {
      return
    }
  }

  // Socket child placement (`0x9D 0x13`, `location === 6`):
  // Keep remote-merc children strictly in `remoteMercSockets` (including when parent ID shadows a local item),
  // keep remote-player colliding parents/children in `remotePlayerSockets` (never calling `removeItemById` on
  // a live local player item), and refuse to steal a live local item into a non-local/unknown parent.
  if (effectiveContainer === 'socket') {
    const parentId = item.ownerId ?? 0
    const isRemoteMercParent = ctx.remoteEquipmentByMercItemId.has(parentId)
    const isRemotePlayerParent = ctx.remoteEquipmentByItemId.has(parentId)
    const isLocalParent =
      ctx.isDirectlyInPlayerNonMercContainer(parentId) || ctx.hasMercItemId(parentId)
    const storedChild: ItemData = { ...item, container: 'socket', location: 6, inSocket: true }
    if (isRemoteMercParent && (!isLocalParent || ctx.remoteMercShadowedIds.has(parentId))) {
      const prev = ctx.remoteMercSockets.get(parentId) ?? []
      ctx.remoteMercSockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
      return
    }
    if (isRemotePlayerParent && (!isLocalParent || ctx.remotePlayerShadowedIds.has(parentId))) {
      if (
        isLocalParent ||
        ctx.isHeldInNonGroundContainer(storedChild.id) ||
        ctx.ground.has(storedChild.id)
      ) {
        const prev = ctx.remotePlayerSockets.get(parentId) ?? []
        ctx.remotePlayerSockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
      } else {
        const prev = ctx.sockets.get(parentId) ?? []
        ctx.sockets.set(parentId, [...prev.filter((x) => x.id !== storedChild.id), storedChild])
        ctx.allById.set(storedChild.id, storedChild)
        ctx.hudRevision++
      }
      return
    }
    if (
      !isLocalParent &&
      (ctx.isHeldInNonGroundContainer(storedChild.id) ||
        ctx.ground.has(storedChild.id) ||
        ctx.remoteEquipmentByItemId.has(storedChild.id))
    ) {
      return
    }
    // D2Client.dll 0x6FB338B5 (0x9D action 0x13 AddToSocket): require host item exists (never insert under key 0).
    if (action === 0x13 && (parentId <= 0 || (!isLocalParent && !ctx.allById.has(parentId)))) {
      return
    }
  }

  // Protect live local player / ground / shop / tradePartner items from colliding tradePartner / shop IDs.
  if (
    effectiveContainer === 'tradePartner' &&
    (ctx.isHeldInLocalPlayerContainer(item.id) ||
      ctx.ground.has(item.id) ||
      ctx.shop.has(item.id))
  ) {
    return
  }
  if (
    effectiveContainer === 'shop' &&
    (ctx.isHeldInLocalPlayerContainer(item.id) ||
      ctx.ground.has(item.id) ||
      ctx.tradePartner.has(item.id))
  ) {
    return
  }
  if (effectiveContainer === 'shop' && (item.storePage === 0 || options?.shopOpen === false)) {
    return
  }

  const isRemotePlayerPrivate =
    isRemoteOrUnassignedPlayer &&
    effectiveContainer !== 'tradePartner' &&
    effectiveContainer !== 'socket' &&
    effectiveContainer !== 'ground' &&
    effectiveContainer !== 'shop'

  let prevItem: ItemData | undefined
  if (isRemotePlayerPrivate) {
    prevItem = ctx.removeRemotePlayerItem(item.id, item.ownerId, 0, false)
  } else if (isLocalMercOwner && effectiveContainer === 'merc') {
    // Remove only from local merc slots (preserving socket children of same item and never stealing player gear).
    prevItem = ctx.removeLocalMercItem(item.id, 0, false)
  } else if (effectiveContainer === 'shop') {
    prevItem = ctx.shop.get(item.id)
    ctx.shop.delete(item.id)
  } else if (effectiveContainer === 'tradePartner') {
    prevItem = ctx.tradePartner.get(item.id)
    ctx.tradePartner.delete(item.id)
  } else {
    // Remove previous placement of this item ID before placing into target container
    prevItem = ctx.removeItemById(item.id)
    if (
      (action === 0x04 && (numericFlags & 0x01) !== 0) ||
      (action === 0x02 && (numericFlags & 0x01) !== 0) ||
      action === 0x03
    ) {
      ctx.deleteSocketChildren(item.id)
    }
  }

  const rawIdentified =
    item.identified !== undefined
      ? Boolean(item.identified)
      : typeof item.rawFlags === 'number'
        ? (item.rawFlags & 0x10) !== 0
        : typeof item.flags === 'number'
          ? (item.flags & 0x10) !== 0
          : effectiveContainer === 'equipment' || effectiveContainer === 'merc'
  // D2Client.dll 0x6FB333F0 / 0x6FB335C0 / 0x6FB34750: NEVER forge IFLAG_IDENTIFIED (0x10) locally
  // for items leaving a shop or gamble mystery; identification arrives from the server after C2S 0x37.
  const isIdentified = rawIdentified
  const stored: ItemData = {
    ...item,
    container: effectiveContainer,
    identified: isIdentified,
    ...(effectiveContainer === 'shop' && !isIdentified
      ? { isGambleMystery: true }
      : { isGambleMystery: false }),
    ...(isIdentified
      ? {
          flags: typeof item.flags === 'number' ? ((item.flags | 0x10) >>> 0) : item.flags,
          rawFlags: (((item.rawFlags ?? 0) | 0x10) >>> 0),
        }
      : {
          flags: typeof item.flags === 'number' ? ((item.flags & ~0x10) >>> 0) : item.flags,
          rawFlags: (((item.rawFlags ?? 0) & ~0x10) >>> 0),
        }),
  }
  if (isRemotePlayerPrivate) {
    if (effectiveContainer === 'equipment') {
      const slot = getBodySlot(stored)
      if (slot > 0 && stored.ownerId) {
        let playerSlots = ctx.remoteEquipmentByPlayerId.get(stored.ownerId)
        if (!playerSlots) {
          playerSlots = new ArmSlotMap()
          ctx.remoteEquipmentByPlayerId.set(stored.ownerId, playerSlots)
        }
        // 0x07 IndirectlySwapBodyItem (D2Client.dll 0x6fb361a0, jump table 0x6fb36518: 4<->5, 11<->12):
        // Removes the incompatible item in the opposite hand slot before equipping `stored` into `slot`.
        if (action === 0x07) {
          const oppositeSlot = getOppositeHandSlot(slot)
          if (oppositeSlot > 0) {
            const oppItem = playerSlots.get(oppositeSlot)
            if (oppItem && oppItem.id !== stored.id) {
              playerSlots.delete(oppositeSlot)
              ctx.releaseRemotePlayerItemIndex(oppItem.id, stored.ownerId, true)
              ctx.deleteIfUnheld(oppItem.id)
            }
          }
        }
        const prevInSlot = playerSlots.get(slot)
        if (prevInSlot && prevInSlot.id !== stored.id) {
          const counterpartSlot = action === 0x17 ? getSwapCounterpartSlot(slot) : 0
          if (counterpartSlot > 0 && !playerSlots.has(counterpartSlot)) {
            const displaced: ItemData = {
              ...prevInSlot,
              bodyLoc: counterpartSlot,
              equippedSlot: counterpartSlot,
            }
            playerSlots.set(counterpartSlot, displaced)
            ctx.remoteEquipmentByItemId.set(displaced.id, {
              playerId: stored.ownerId,
              slot: counterpartSlot,
            })
            if (!ctx.isHeldInNonGroundContainer(displaced.id) && !ctx.ground.has(displaced.id)) {
              ctx.allById.set(displaced.id, displaced)
            }
          } else {
            playerSlots.delete(slot)
            ctx.releaseRemotePlayerItemIndex(prevInSlot.id, stored.ownerId, true)
            ctx.deleteIfUnheld(prevInSlot.id)
          }
        }
        playerSlots.set(slot, stored)
        ctx.remoteEquipmentByItemId.set(stored.id, { playerId: stored.ownerId, slot })
        if (ctx.isHeldInLocalPlayerContainer(stored.id)) {
          ctx.remotePlayerShadowedIds.add(stored.id)
        } else {
          ctx.remotePlayerShadowedIds.delete(stored.id)
        }
        if (!ctx.isHeldInNonGroundContainer(stored.id) && !ctx.ground.has(stored.id)) {
          ctx.allById.set(stored.id, stored)
        }
      } else {
        ctx.releaseRemotePlayerItemIndex(stored.id, stored.ownerId, true)
      }
    } else {
      ctx.releaseRemotePlayerItemIndex(stored.id, stored.ownerId, true)
    }
    return
  }

  if (
    !(
      isLocalMercOwner &&
      (ctx.isHeldInPlayerNonMercContainer(stored.id) ||
        ctx.ground.has(stored.id) ||
        ctx.tradePartner.has(stored.id) ||
        ctx.shop.has(stored.id))
    )
  ) {
    ctx.allById.set(stored.id, stored)
  }
  if (
    effectiveContainer === 'inventory' ||
    effectiveContainer === 'stash' ||
    effectiveContainer === 'cube' ||
    effectiveContainer === 'belt' ||
    effectiveContainer === 'equipment' ||
    effectiveContainer === 'cursor' ||
    effectiveContainer === 'tradeSelf' ||
    effectiveContainer === 'merc'
  ) {
    ctx.remoteMercShadowedIds.delete(stored.id)
    ctx.remotePlayerShadowedIds.delete(stored.id)
  }

  switch (effectiveContainer) {
    case 'ground':
      ctx.ground.set(stored.id, stored)
      break
    case 'cursor':
      if (isLocalPlayerOwner) {
        ctx.cursor = stored
      }
      break
    case 'inventory':
      ctx.inventory.set(stored.id, stored)
      break
    case 'stash':
      ctx.stash.set(stored.id, stored)
      break
    case 'cube':
      ctx.cube.set(stored.id, stored)
      break
    case 'equipment': {
      const slot = getBodySlot(stored)
      if (slot > 0) {
        // 0x07 IndirectlySwapBodyItem (D2Client.dll 0x6fb361a0, jump table 0x6fb36518: 4<->5, 11<->12):
        // For gpPlayerUnit only (0x6fb36311), clears weapon slot 4/5 and moves opposite-hand item to cursor.
        if (action === 0x07) {
          const oppositeSlot = getOppositeHandSlot(slot)
          if (oppositeSlot > 0) {
            const oppItem = ctx.equipmentBySlot.get(oppositeSlot)
            if (oppItem && oppItem.id !== stored.id) {
              ctx.equipmentBySlot.delete(oppositeSlot)
              ctx.equipment.delete(oppItem.id)
              if (oppositeSlot === 4) ctx.activeWeaponSlot4 = 0
              else if (oppositeSlot === 5) ctx.activeWeaponSlot5 = 0
              const cursorOppItem: ItemData = {
                ...oppItem,
                container: 'cursor',
                location: 4,
                bodyLoc: 0,
                equippedSlot: 0,
              }
              ctx.cursor = cursorOppItem
              ctx.allById.set(oppItem.id, cursorOppItem)
            }
          }
        }
        const prevInSlot = ctx.equipmentBySlot.get(slot)
        if (prevInSlot && prevInSlot.id !== stored.id) {
          const counterpartSlot = action === 0x17 ? getSwapCounterpartSlot(slot) : 0
          if (counterpartSlot > 0 && !ctx.equipmentBySlot.has(counterpartSlot)) {
            const displaced: ItemData = {
              ...prevInSlot,
              bodyLoc: counterpartSlot,
              equippedSlot: counterpartSlot,
            }
            ctx.equipmentBySlot.set(counterpartSlot, displaced)
            ctx.equipment.set(displaced.id, displaced)
            ctx.allById.set(displaced.id, displaced)
            if (counterpartSlot === 4) {
              ctx.activeWeaponSlot4 = resolveWeaponClassEnum10332(displaced.code)
            } else if (counterpartSlot === 5) {
              ctx.activeWeaponSlot5 = resolveWeaponClassEnum10332(displaced.code)
            }
          } else {
            ctx.equipment.delete(prevInSlot.id)
            ctx.deleteIfUnheld(prevInSlot.id)
          }
        }
        ctx.equipmentBySlot.set(slot, stored)
        // D2Client.dll 0x6FB31B70 -> D2Common.#10332 (0x6FD72470): store weapon-class enum for slots 4/5,
        // and zero slot 4/5 when a weapon vacates it (e.g. 0x17 switching into empty slot 11/12, 0x6FB351A7/B4).
        // Note: 0x9D action 0x14 (0x6FB354E0 MoveToBodyLoc) NEVER calls 0x6FB31B70 (`[0x6FBCBF58/5C]`).
        if (action !== 0x14) {
          const prevEqSlot = prevItem?.container === 'equipment' ? getBodySlot(prevItem) : 0
          if (prevEqSlot === 4 && slot !== 4 && !ctx.equipmentBySlot.has(4)) {
            ctx.activeWeaponSlot4 = 0
          } else if (prevEqSlot === 5 && slot !== 5 && !ctx.equipmentBySlot.has(5)) {
            ctx.activeWeaponSlot5 = 0
          }
          if (slot === 4) {
            ctx.activeWeaponSlot4 = resolveWeaponClassEnum10332(stored.code)
          } else if (slot === 5) {
            ctx.activeWeaponSlot5 = resolveWeaponClassEnum10332(stored.code)
          }
        }
      }
      ctx.equipment.set(stored.id, stored)
      // D2Client.dll 0x6FB36720..0x6FB3673D: for gpPlayer 0x9D action 0x06, detach cursor when !(flags & 0x08).
      if (action === 0x06 && (numericFlags & 0x08) === 0 && ctx.cursor !== null) {
        const prevCursorId = ctx.cursor.id
        ctx.cursor = null
        ctx.deleteIfUnheld(prevCursorId)
      }
      break
    }
    case 'belt': {
      const bSlot = stored.gridX ?? stored.x ?? 0
      const prevInSlot = ctx.beltBySlot.get(bSlot)
      if (prevInSlot && prevInSlot.id !== stored.id) {
        ctx.belt.delete(prevInSlot.id)
        ctx.deleteIfUnheld(prevInSlot.id)
      }
      ctx.belt.set(stored.id, stored)
      ctx.beltBySlot.set(bSlot, stored)
      // D2Client.dll 0x6FB33C33 / 0x6FB33C9A (0x9C action 0x0E PutInBelt):
      // unconditionally detach cursor (#10466(pInv, 0)) and stamp quick-slot byte [x+0x6FBCC484]=1 for x < 4.
      if (action === 0x0e && isLocalPlayerOwner) {
        if (ctx.cursor !== null) {
          ctx.cursor = null
        }
        if (bSlot >= 0 && bSlot < 4) {
          ctx.beltQuickSlotFlags[bSlot] = 1
        }
      }
      break
    }
    case 'merc': {
      // Local player's own mercenary (ownerId === selfMercId or ownerless).
      // D2Client.dll 0x6FB36311 (0x07), 0x6FB34437 (0x09), 0x6FB36540 (0x06): merc is NOT gpPlayerUnit,
      // so displaced merc items NEVER overwrite local `this.cursor` and always clean up socket children.
      const mSlot = getBodySlot(stored)
      if (mSlot > 0) {
        if (action === 0x07) {
          const oppositeSlot = getOppositeHandSlot(mSlot)
          if (oppositeSlot > 0) {
            const oppItem = ctx.mercBySlot.get(oppositeSlot)
            if (oppItem && oppItem.id !== stored.id) {
              ctx.mercBySlot.delete(oppositeSlot)
              ctx.merc.delete(oppItem.id)
              ctx.deleteIfUnheld(oppItem.id)
            }
          }
        }
        const prevInSlot = ctx.mercBySlot.get(mSlot)
        if (prevInSlot && prevInSlot.id !== stored.id) {
          ctx.merc.delete(prevInSlot.id)
          ctx.deleteIfUnheld(prevInSlot.id)
        }
        ctx.mercBySlot.set(mSlot, stored)
      }
      ctx.merc.set(stored.id, stored)
      break
    }
    case 'shop':
      ctx.shop.set(stored.id, stored)
      break
    case 'tradeSelf':
      ctx.tradeSelf.set(stored.id, stored)
      break
    case 'tradePartner':
      ctx.tradePartner.set(stored.id, stored)
      break
    case 'socket': {
      const parentId = stored.ownerId ?? 0
      const prev = ctx.sockets.get(parentId) ?? []
      const nextKids = [...prev.filter(x => x.id !== stored.id), stored]
      ctx.sockets.set(parentId, nextKids)
      // D2Client.dll 0x6FB33967..0x6FB339AF (0x9D action 0x13 AddToSocket):
      // update host usedSockets/socketedChildCount and clear local cursor when !(flags & 0x08).
      const hostItem = parentId > 0 ? ctx.allById.get(parentId) : undefined
      if (hostItem) {
        const nextCount = Math.max(hostItem.usedSockets ?? 0, nextKids.length)
        ;(hostItem as { usedSockets?: number; socketedChildCount?: number }).usedSockets = nextCount
        ;(hostItem as { usedSockets?: number; socketedChildCount?: number }).socketedChildCount = Math.max(
          hostItem.socketedChildCount ?? 0,
          nextKids.length,
        )
      }
      if (
        action === 0x13 &&
        !item.inSocket &&
        (numericFlags & 0x08) === 0 &&
        (ctx.isDirectlyInPlayerNonMercContainer(parentId) || ctx.hasMercItemId(parentId)) &&
        ctx.cursor !== null
      ) {
        ctx.cursor = null
      }
      ctx.hudRevision++
      break
    }
    default:
      ctx.inventory.set(stored.id, stored)
      break
  }
  if (effectiveContainer !== 'socket') {
    ctx.syncEmbeddedSocketChildren(stored)
  }
  // D2Client.dll 0x6FB32660 (called by 0x6FB34750 0x9C action 0x04):
  // For gpPlayerUnit, when bInvPage != 1 (not partner trade offer), detaches cursor (#10466(pInv, 0))
  // without freeing a different held item; partner trade (storePage === 2) preserves cursor.
  if (
    action === 0x04 &&
    isLocalPlayerOwner &&
    effectiveContainer !== 'tradePartner' &&
    effectiveContainer !== 'socket' &&
    ctx.cursor !== null
  ) {
    ctx.cursor = null
  }
}
