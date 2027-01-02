/**
 * `Item` / `ItemEvent` / `ItemAction` / `WorldItemAction` event handler.
 */

import type { ItemData } from '../../../netproto/index.ts'
import { getSoundIdByName113c } from '../../../common/audio/sounds-113c.ts'
import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import { isItemInactive113c } from '../../../common/items/item-types.ts'
import { resolveGroundItemDisplay } from '../../../common/items/item-bridge.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { resolveGroundItemFlippyKey } from '../../../common/items/item-sprite-resolver.ts'
import { makeUnitKey } from '../client-unit.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { ItemEventInput } from './event-types.ts'
import {
  CHARM_ITEM_CODES_113C,
  clearItemTempState0x36,
  maybeCompleteNpcShopSellTx0x6FAF7AB0,
  pruneDeactivatedItemId,
  recalcUnitEquipment0x6FB32FE0,
} from './shared-item-helpers.ts'
import { resolveOwnMercId113c } from './shared-monster-helpers.ts'

/** `D2Client.dll 0x6faf7ca0`: buy-side pending NPC shop tx unlock (`result === 0`). */

function maybeCompleteNpcShopBuyTx0x6FAF7CA0(
  world: ClientWorldInternal,
  itemId: number,
  nowMs?: number,
): boolean {
  const pending = world._npcShopPendingTx
  if (!pending.awaitingRemoval || pending.result !== 0 || (itemId >>> 0) !== pending.itemId) {
    return false
  }
  const now = world.resolveEventNowMs(nowMs)
  const abortCount = world._npcShopAbortCount
  const lastAbort = world._npcShopLastAbortMs
  const elapsed =
    now >= lastAbort ? now - lastAbort : (Math.trunc(now) - Math.trunc(lastAbort)) >>> 0
  const delayMs =
    abortCount > 0 && elapsed <= 1000 ? (Math.min(abortCount, 10) + 30) * 500 : 100
  world._npcShopCooldownUntilMs = now + delayMs
  world._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
  world.clearNpcTransactionWait113c()
  world._npcShopRefreshSeq++
  return true
}

export function handleItemWorldAction(world: ClientWorldInternal, ev: ItemEventInput, nowMs?: number): void {
  if (!ev.item && ev.action === 0x17) {
    if (world.clientExpansion && world.expansion) {
      world._self.weaponSet = world._self.weaponSet === 0 ? 1 : 0
      world.invalidatePlayerLightCache()
    }
    return
  }
  world.invalidatePlayerLightCache()
  if (ev.action === 'remove' || ev.action === 'sell') {
    const removedId = Number((ev as { itemId?: number }).itemId ?? ev.item?.id ?? 0) >>> 0
    if (removedId > 0) {
      const removePayload =
        ev.item ??
        ({
          id: removedId,
          code: String((ev as { code?: string }).code ?? ''),
          x: 0,
          y: 0,
        } as ItemData)
      world._containers.applyItemEvent(ev.action, removePayload, 'inventory', world.selfId)
      world._units.delete(makeUnitKey('item', removedId))
      pruneDeactivatedItemId(world, removedId, ev.ownerType, ev.ownerId)
      maybeCompleteNpcShopSellTx0x6FAF7AB0(world, removedId, nowMs)
      world.syncPlayerSetBonusStates(world.selfId)
    }
    return
  }
  if (
    !ev.item &&
    ev.itemId !== undefined &&
    typeof ev.code === 'string' &&
    ev.code.trim() !== ''
  ) {
    ev.item = {
      id: ev.itemId,
      code: ev.code,
      x: ev.x ?? 0,
      y: ev.y ?? 0,
    } as ItemData
  }
  if (!ev.item) {
    throw new Error(`${ev.type} missing item payload`)
  }
  // 0x9D action 0x17 ITEMACTION_WEAPONSWITCH (#765, PROJECT rule 24): one packet per item the
  // swap moved, carrying the item's NEW body loc (D2MOO D2Game `InvMode.cpp:178-181` ->
  // `SCmd.cpp:1588-1591`; full bitstream `SCmd.cpp:1456-1500`; socketed children re-sent right
  // after as 0x13 `SCmd.cpp:1501-1509`). It is placed like any equipment update below and
  // NEVER toggles the tab (only 0x97 does). Remote players' equipment is isolated in
  // `ClientInventoryManager.remoteEquipmentByPlayerId` (issue #879) so it never evicts local slots.
  const effectiveAction = ev.action ?? ev.item?.action ?? 0
  const isCursorImode =
    ev.item?.location === 4 &&
    effectiveAction !== 0x03 &&
    (ev.item.worldX === undefined || ev.item.worldX === 0) &&
    (ev.item.worldY === undefined || ev.item.worldY === 0)
  const defaultContainer =
    effectiveAction === 0x13 ||
    (effectiveAction !== 0x0a && (ev.item?.location === 6 || ev.item?.inSocket === true))
      ? 'socket'
      : effectiveAction === 0x11
        ? 'inventory'
        : effectiveAction === 0x01 ||
            effectiveAction === 0x12 ||
            effectiveAction === 0x16 ||
            isCursorImode
          ? 'cursor'
          : ev.type === 'WorldItemAction' ||
              effectiveAction === 0x00 ||
              effectiveAction === 0x02 ||
              effectiveAction === 0x03 ||
              ev.item?.location === 3 ||
              ev.item?.location === 5
            ? 'ground'
            : effectiveAction === 0x06 ||
                effectiveAction === 0x07 ||
                effectiveAction === 0x08 ||
                effectiveAction === 0x09 ||
                effectiveAction === 0x14 ||
                effectiveAction === 0x17 ||
                ev.item?.location === 1
              ? 'equipment'
              : 'inventory'
  let effectiveContainer =
    effectiveAction === 0x11
      ? 'inventory'
      : (ev.container ?? ev.item?.container ?? defaultContainer)
  if (
    isCursorImode &&
    (effectiveAction === 0x02 || effectiveAction === 0x00)
  ) {
    effectiveContainer = 'cursor'
    world._lastOptimisticImbuedItem = null
  } else if (
    ev.action === 'imbue' ||
    world._lastOptimisticImbuedItem?.id === ev.item.id
  ) {
    world._lastOptimisticImbuedItem = null
  }
  if (
    effectiveAction === 0x0f &&
    world._pendingBeltPickupItemIds.delete(ev.item.id >>> 0) &&
    (((ev.item.rawFlags ?? ev.item.flags ?? 0) & 0x20) === 0)
  ) {
    effectiveContainer = 'cursor'
  }
  let itemPayload = ev.item
  const itemOwnerType = itemPayload.ownerType
  const itemOwnerId = itemPayload.ownerId
  const selfMercId = resolveOwnMercId113c(world)
  world._containers.setSelfMercId(selfMercId)
  const isPlayerOwnerType =
    itemOwnerType === undefined || itemOwnerType === 0 || itemOwnerType === 'player'
  const isRemotePlayerItem =
    (itemOwnerType === 0 || itemOwnerType === 'player') &&
    itemOwnerId !== undefined &&
    itemOwnerId !== 0 &&
    world.selfId !== 0 &&
    itemOwnerId !== world.selfId
  const isLocalPlayerItem =
    isPlayerOwnerType &&
    (itemOwnerId === undefined || itemOwnerId === 0 || (world.selfId !== 0 && itemOwnerId === world.selfId))
  const isMercOwnerItem = itemOwnerType === 1 || itemOwnerType === 'monster'
  const isRemoteMercItem =
    isMercOwnerItem &&
    itemOwnerId !== undefined &&
    itemOwnerId !== 0 &&
    (selfMercId === 0 || itemOwnerId !== selfMercId)
  const isLocalMercItem = isMercOwnerItem && !isRemoteMercItem

  // D2Client.dll 0x6FB333F0 (0x9D) & 0x6FB335C0 (0x9C):
  // Inspect ITEMFLAG_BOUGHT (0x02): always clear bit 0x02 (#10977), and when bSendIdentRequest != 0
  // (0x04 PutInContainer, 0x0E PutInBelt, or local-player 0x06 Equip) && !(flags & 0x10) (IDENTIFIED),
  // queue C2S 0x37 IdentifyFromGamble(itemId) regardless of whether the gamble UI is still open.
  const preRawFlags =
    typeof itemPayload.rawFlags === 'number'
      ? itemPayload.rawFlags
      : typeof itemPayload.flags === 'number'
        ? itemPayload.flags
        : 0
  const hasBoughtFlag = (preRawFlags & 0x02) !== 0
  const preRawIdentified =
    itemPayload.identified !== undefined
      ? Boolean(itemPayload.identified)
      : (preRawFlags & 0x10) !== 0
  const bSendIdentRequest =
    effectiveAction === 0x04 ||
    effectiveAction === 0x0e ||
    (effectiveAction === 0x06 && isLocalPlayerItem)
  if (hasBoughtFlag) {
    const clearedRaw = (preRawFlags & ~0x02) >>> 0
    itemPayload = {
      ...itemPayload,
      rawFlags: clearedRaw,
      ...(typeof itemPayload.flags === 'number'
        ? { flags: ((itemPayload.flags & ~0x02) >>> 0) as typeof itemPayload.flags }
        : {}),
      ...((itemPayload as { isGambleMystery?: boolean }).isGambleMystery
        ? { isGambleMystery: false }
        : {}),
    } as typeof itemPayload
    if (bSendIdentRequest && !preRawIdentified) {
      if ((world._pendingGambleBuyCount ?? 0) > 0) {
        world._pendingGambleBuyCount--
      }
      world._pendingGambleIdentifyItemIds.push(itemPayload.id)
    }
  } else if (
    world._npcInteraction.window === 'gamble' &&
    effectiveContainer === 'inventory' &&
    (effectiveAction === 0x04 || effectiveAction === 0x15)
  ) {
    if (!preRawIdentified && effectiveAction === 0x04 && (world._pendingGambleBuyCount ?? 0) > 0) {
      world._pendingGambleBuyCount--
      world._pendingGambleIdentifyItemIds.push(itemPayload.id)
    }
    if ((itemPayload as { isGambleMystery?: boolean }).isGambleMystery) {
      itemPayload = { ...itemPayload, isGambleMystery: false } as typeof itemPayload
    }
  }
  const isShopWindowOpen =
    world._npcInteraction.window === 'trade' ||
    world._npcInteraction.window === 'gamble' ||
    world._npcInteraction.activeWindow === 'trade' ||
    world._npcInteraction.activeWindow === 'gamble'
  // D2Client.dll 0x6FB340A6 ([0x6FBC9721]): single shop-open flag authorizes both 0x0B & 0x0C.
  const shopOpen = isShopWindowOpen || world._s2cReplayShopOpen === true
  const wasEquippedBefore0x03 =
    effectiveAction === 0x03 &&
    (world._containers.equipment.has(itemPayload.id) ||
      Map.prototype.has.call(world._containers.merc, itemPayload.id))
  if (
    (effectiveAction === 0x11 || effectiveAction === 0x16) &&
    itemPayload.opcode === 0x9d &&
    itemOwnerId !== undefined &&
    itemOwnerId !== 0 &&
    !world.getUnit(itemOwnerType ?? 0, itemOwnerId) &&
    !world._containers.equipment.has(itemPayload.id) &&
    !Map.prototype.has.call(world._containers.merc, itemPayload.id) &&
    !world._containers.remoteEquipmentByPlayerId.has(itemOwnerId) &&
    !world._containers.remoteEquipmentByMercId.has(itemOwnerId)
  ) {
    // D2Client.dll 0x6fb3574c / 0x6fb337ce: owner unit missing -> return without fabricating item.
    return
  }
  const wasInShopBefore0x0c =
    effectiveAction === 0x0c && world._containers.shop.has(itemPayload.id)
  const wasLocalEquipBefore0x08 =
    effectiveAction === 0x08 && isLocalPlayerItem && world._containers.equipment.has(itemPayload.id)
  const wasBlockedNonEquip0x08 =
    effectiveAction === 0x08 &&
    isLocalPlayerItem &&
    !wasLocalEquipBefore0x08 &&
    world._containers.cursor?.id !== itemPayload.id &&
    (world._containers.isHeldInLocalPlayerContainer(itemPayload.id) ||
      world._containers.shop.has(itemPayload.id) ||
      world._containers.tradePartner.has(itemPayload.id) ||
      world._containers.ground.has(itemPayload.id))
  const wasInTradePartnerBefore0x05 =
    effectiveAction === 0x05 && world._containers.tradePartner.has(itemPayload.id)
  world._containers.applyItemEvent(effectiveAction, itemPayload, effectiveContainer, world.selfId, {
    selfMercId,
    shopOpen,
  })
  const isStillTracked = isRemoteMercItem
    ? Array.from(
        world._containers.remoteEquipmentByMercId.get(itemOwnerId)?.values() ?? [],
      ).some((eq) => eq.id === itemPayload.id)
    : isRemotePlayerItem
      ? Array.from(
          world._containers.remoteEquipmentByPlayerId.get(itemOwnerId)?.values() ?? [],
        ).some((eq) => eq.id === itemPayload.id)
      : world._containers.allById.has(itemPayload.id)
  const wasIgnoredShop0x0c =
    effectiveAction === 0x0c &&
    (!wasInShopBefore0x0c || !shopOpen || itemPayload.storePage === 0)
  if (!isStillTracked && !wasIgnoredShop0x0c) {
    pruneDeactivatedItemId(world, itemPayload.id, itemOwnerType, itemOwnerId)
    if (isLocalPlayerItem) {
      // D2Client.dll 0x6faf7cd0/7d00/7d30: full-bitstream 0x9C/0x9D removal of pending sold item triggers 0x6faf7ab0.
      maybeCompleteNpcShopSellTx0x6FAF7AB0(world, itemPayload.id, nowMs)
    }
  } else if (isStillTracked && !isItemInactive113c(itemPayload)) {
    pruneDeactivatedItemId(world, itemPayload.id, itemOwnerType, itemOwnerId)
  }
  const itemNumericFlags =
    typeof itemPayload.rawFlags === 'number'
      ? itemPayload.rawFlags
      : typeof itemPayload.flags === 'number'
        ? itemPayload.flags
        : 0
  const runEquipRecalc0x6FB32FE0 = (): void => {
    if (isLocalPlayerItem) {
      const selfUnitEq = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
      if (selfUnitEq) {
        recalcUnitEquipment0x6FB32FE0(world, selfUnitEq)
      } else {
        world.recalcSelfEquipment()
      }
    } else if (isRemotePlayerItem) {
      const remotePlayerUnit = world.getUnit('player', itemOwnerId)
      if (remotePlayerUnit) recalcUnitEquipment0x6FB32FE0(world, remotePlayerUnit)
    } else if (isLocalMercItem) {
      const mercUnitId = itemOwnerId || selfMercId
      const mercUnit = mercUnitId ? world.getUnit('monster', mercUnitId) : undefined
      if (mercUnit) recalcUnitEquipment0x6FB32FE0(world, mercUnit)
    } else if (isRemoteMercItem) {
      const remoteMercUnit = world.getUnit('monster', itemOwnerId)
      if (remoteMercUnit) recalcUnitEquipment0x6FB32FE0(world, remoteMercUnit)
    }
  }
  const canClearTempState0x36 =
    isLocalPlayerItem ||
    (isLocalMercItem && !world._containers.isHeldInPlayerNonMercContainer(itemPayload.id)) ||
    (isRemotePlayerItem && !world._containers.isHeldInLocalPlayerContainer(itemPayload.id))
  if (effectiveAction === 0x06) {
    // D2Client.dll 0x6fb36720..0x6fb3678b: unconditionally clear cursor target state (0x6fac62d0)
    // when !(flags & 0x08), clear state 0x36 (0x6fb31aa0), unlock buy tx (0x6faf7ca0), and
    // run RecalcEquippedItems (0x6fb32fe0 @ 0x6fb36757).
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    if (isLocalPlayerItem) {
      if ((itemNumericFlags & 0x08) === 0) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
      maybeCompleteNpcShopBuyTx0x6FAF7CA0(world, itemPayload.id, nowMs)
    }
    runEquipRecalc0x6FB32FE0()
  } else if (effectiveAction === 0x07) {
    // D2Client.dll 0x6FB361A0: IndirectSwapBodyItem (bodyLoc in {4,5,11,12}) -> recalc, clear state 0x36,
    // reset cursor target state, and reset living player neutral mode.
    const slot07 = itemPayload.bodyLoc || itemPayload.equippedSlot || 0
    if (slot07 === 4 || slot07 === 5 || slot07 === 11 || slot07 === 12) {
      if (canClearTempState0x36) {
        clearItemTempState0x36(world, itemPayload.id)
      }
      if (isLocalPlayerItem) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        const selfU07 = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
        if (selfU07 && !selfU07.dead && selfU07.mode !== 0 && selfU07.mode !== 17) {
          selfU07.moving = false
          selfU07.mode = isTownLevel(world.areaId) ? 5 : 1
          world._self.moving = false
          world._self.mode = selfU07.mode
        }
      }
      runEquipRecalc0x6FB32FE0()
    }
  } else if (effectiveAction === 0x08) {
    // D2Client.dll 0x6fb35fdf..0x6fb36105: run 0x6fb32fe0 on owner; only gpPlayer unlocks sell tx
    // (0x6faf7cd0), resets cursor target state (0x6fac62d0), and clears state 0x36 (0x6fb31aa0).
    if (!wasBlockedNonEquip0x08) {
      if (isLocalPlayerItem) {
        maybeCompleteNpcShopSellTx0x6FAF7AB0(world, itemPayload.id, nowMs)
        clearItemTempState0x36(world, itemPayload.id)
        if (world._containers.cursor?.id === itemPayload.id || wasLocalEquipBefore0x08) {
          world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        }
      }
      runEquipRecalc0x6FB32FE0()
    }
  } else if (effectiveAction === 0x09) {
    // D2Client.dll 0x6FB369E0 -> 0x6FB35CF0 (0x40) / 0x6FB34300 (0x80): player-only recalc + state 0x36.
    if (isPlayerOwnerType && (itemNumericFlags & 0xc0) !== 0) {
      if (canClearTempState0x36) {
        clearItemTempState0x36(world, itemPayload.id)
      }
      if (isLocalPlayerItem && (itemNumericFlags & 0x80) !== 0) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
      runEquipRecalc0x6FB32FE0()
    }
  } else if (effectiveAction === 0x0a) {
    // D2Client.dll 0x6fb3236b..0x6fb323fe:
    // - If reload missed (#11145 error), remove item unit (0x6fb56ef0).
    // - If !(flags & 0x08) (not INSOCKET), sync cursor target state (0x6FAC62D0).
    // - If cursor item remains non-null, run 0x6fb31aa0 on it.
    if (!world._containers.allById.has(itemPayload.id) && isLocalPlayerItem) {
      world._units.delete(makeUnitKey('item', itemPayload.id))
    } else if (isLocalPlayerItem) {
      if ((itemNumericFlags & 0x08) === 0) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
      if (world._containers.cursor !== null) {
        clearItemTempState0x36(world, world._containers.cursor.id)
      }
    }
  } else if (effectiveAction === 0x04) {
    // D2Client.dll 0x6FB34750 -> 0x6FB32660: partner trade plays drop sound without cursor reset;
    // non-partner detaches cursor target state, unlocks buy tx, triggers cube 'hst'/'qf2' quest,
    // clears state 0x36, and recalcs if an active charm entered inventory.
    if (
      !(
        (itemPayload.location === 0 && itemPayload.invPage === 0xff) ||
        (itemPayload.location === 4 && (itemPayload.storePage === 0 || itemPayload.invPage === 0xff))
      )
    ) {
      if (canClearTempState0x36) {
        clearItemTempState0x36(world, itemPayload.id)
      }
      const isPartnerOffer = effectiveContainer === 'tradePartner' || itemPayload.storePage === 2
      if (isPartnerOffer) {
        world.pushSoundRequest({
          soundId: 7,
          x: world._self.x,
          y: world._self.y,
        })
      } else if (isLocalPlayerItem) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        maybeCompleteNpcShopBuyTx0x6FAF7CA0(world, itemPayload.id, nowMs)
        const code04 = (itemPayload.code ?? '').trim().toLowerCase()
        if (itemPayload.storePage === 4 && (code04 === 'hst' || code04 === 'qf2')) {
          world._cubeQuestTriggerCount = (world._cubeQuestTriggerCount ?? 0) + 1
        }
        if (CHARM_ITEM_CODES_113C.has(code04)) {
          runEquipRecalc0x6FB32FE0()
        }
      }
    }
  } else if (effectiveAction === 0x0d) {
    // D2Client.dll 0x6FB35AA0 -> 0x6FB33D00 / 0x6FB33EC0: clear state 0x36, reset cursor target
    // on old-item-to-cursor, and recalc when a charm enters/leaves inventory.
    if (isLocalPlayerItem) {
      clearItemTempState0x36(world, itemPayload.id)
      if (world._containers.cursor?.id === itemPayload.id) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
      const code0d = (itemPayload.code ?? '').trim().toLowerCase()
      if (CHARM_ITEM_CODES_113C.has(code0d)) {
        runEquipRecalc0x6FB32FE0()
      }
    }
  } else if (effectiveAction === 0x0f || effectiveAction === 0x10) {
    // D2Client.dll 0x6FB32C60 (0x0F) / 0x6FB32E10 (0x10): clear state 0x36 & reset cursor target state.
    if (isLocalPlayerItem) {
      clearItemTempState0x36(world, itemPayload.id)
      if (
        effectiveAction === 0x0f ||
        world._containers.cursor?.id === itemPayload.id
      ) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
    }
  } else if (effectiveAction === 0x00 || effectiveAction === 0x01 || effectiveAction === 0x02 || effectiveAction === 0x03) {
    // D2Client.dll 0x6FB34BB0 (0x00) / 0x6FB34AF0 (0x01) / 0x6FB34990 (0x02) / 0x6FB36810 (0x03):
    // clear state 0x36 (0x6FB31AA0); reset cursor target state on 0x01/0x02; recalc when 0x03 replaced equipped item.
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    if ((effectiveAction === 0x01 || effectiveAction === 0x02) && isLocalPlayerItem) {
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
    }
    if (effectiveAction === 0x03 && wasEquippedBefore0x03) {
      runEquipRecalc0x6FB32FE0()
    }
  } else if (effectiveAction === 0x05) {
    // D2Client.dll 0x6FB344F0 (HandleItemRemoveFromContainer):
    // - Clear state 0x36 (0x6FB31AA0), run 0x6FAF7D00 sell unlock even on move-to-cursor.
    // - Partner trade removal (storePage === 2 / tradePartner) plays sound ID 1;
    //   non-partner deleted removal resets _cursorTargetState; charm removal triggers recalc.
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    const isPartner05 = effectiveContainer === 'tradePartner' || itemPayload.storePage === 2
    if (isPartner05) {
      // D2Client.dll 0x6FB3462E..0x6FB34704: partner-trade removal plays sound ID 1 ONLY inside IFLAG_DELETED (0x20).
      if (wasInTradePartnerBefore0x05 && (itemNumericFlags & 0x20) !== 0) {
        world.pushSoundRequest({ soundId: 1, x: world._self.x, y: world._self.y })
      }
    } else if (isLocalPlayerItem) {
      maybeCompleteNpcShopSellTx0x6FAF7AB0(world, itemPayload.id, nowMs)
      if (!isStillTracked || world._containers.cursor?.id === itemPayload.id) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      }
      const code05 = (itemPayload.code ?? '').trim().toLowerCase()
      if (CHARM_ITEM_CODES_113C.has(code05)) {
        runEquipRecalc0x6FB32FE0()
      }
    }
  } else if (effectiveAction === 0x0e) {
    // D2Client.dll 0x6FB33AD0 (0x9C action 0x0E PutInBelt):
    // bSendIdentRequest=1 on ITEMFLAG_BOUGHT (0x02), reset cursor target globals,
    // clear state 0x36 (0x6FB31AA0), and unlock pending shop buy (0x6FAF7AB0).
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    if (isLocalPlayerItem) {
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      maybeCompleteNpcShopBuyTx0x6FAF7CA0(world, itemPayload.id, nowMs)
      if ((itemNumericFlags & 0x02) !== 0 && !itemPayload.identified) {
        world._pendingGambleIdentifyItemIds.push(itemPayload.id)
      }
    }
  } else if (effectiveAction === 0x11) {
    // D2Client.dll 0x6fb3583c / 0x6fb358c8 / 0x6fb3594c / 0x6fb3595b: clear state 0x36, reset cursor
    // target state (0x6fac62d0), and refresh local player equipment via 0x6fb32fe0 ONLY when owner == gpPlayer.
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    if (isLocalPlayerItem) {
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      const selfUnit11 =
        world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
      if (selfUnit11) {
        recalcUnitEquipment0x6FB32FE0(world, selfUnit11)
      } else {
        world.recalcSelfEquipment()
      }
    }
  } else if (effectiveAction === 0x12) {
    // D2Client.dll 0x6FB339E0 (0x9C action 0x12 ToCursor): update cursor target globals
    // ([0x6FBCB834] = item, [0x6FBCB864] = 4 if item else 1).
    if (isLocalPlayerItem) {
      const cur12 = world._containers.cursor
      world._cursorTargetState = {
        itemId: cur12 ? cur12.id : 0,
        icon: 0,
        skillId: 0xffff,
        mode: 5,
        state: cur12 ? 4 : 1,
      }
    }
  } else if (effectiveAction === 0x13) {
    // D2Client.dll 0x6FB33880 (0x9D action 0x13 AddToSocket): reset cursor target state when !(flags & 0x08),
    // recalc equipped host item, and clear state 0x36 (0x6FB31AA0).
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    const hostId13 = Number(itemPayload.ownerId ?? 0)
    const hostEquippedLocal = hostId13 > 0 && world._containers.equipment.has(hostId13)
    if ((itemNumericFlags & 0x08) === 0 && (hostEquippedLocal || world._containers.isHeldInLocalPlayerContainer(hostId13))) {
      world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
    }
    if (hostEquippedLocal) {
      const selfUnit13 = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
      if (selfUnit13) recalcUnitEquipment0x6FB32FE0(world, selfUnit13)
      else world.recalcSelfEquipment()
    }
  } else if (effectiveAction === 0x14 || effectiveAction === 0x17) {
    if (canClearTempState0x36) {
      clearItemTempState0x36(world, itemPayload.id)
    }
    runEquipRecalc0x6FB32FE0()
  } else if (effectiveAction === 0x15) {
    // D2Client.dll 0x6FB34F00 (HandleItemUpdateStats): player-only; location 1 recalcs + detaches cursor
    // if !(flags & 0x08); location 2 belt attaches overlay 0x46 (70 itemgleam) when flags & 0x400;
    // location 0 non-partner detaches cursor target state.
    if (isPlayerOwnerType) {
      if (canClearTempState0x36) {
        clearItemTempState0x36(world, itemPayload.id)
      }
      if (itemPayload.location === 1) {
        if (isLocalPlayerItem && (itemNumericFlags & 0x08) === 0) {
          world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        }
        runEquipRecalc0x6FB32FE0()
      } else if (itemPayload.location === 0 && isLocalPlayerItem && itemPayload.storePage !== 2) {
        world._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
      } else if (itemPayload.location === 2 && isLocalPlayerItem && (itemNumericFlags & 0x400) !== 0) {
        const selfU15 = world.selfId !== 0 ? world.getUnit('player', world.selfId) : undefined
        if (selfU15) {
          world.attachServerOverlay(selfU15, 0x46)
        }
      }
    }
  } else if (effectiveAction === 0x16) {
    // D2Client.dll 0x6FB33790: sync cursor target globals on local player copy-to-cursor.
    if (isLocalPlayerItem && world._containers.cursor?.id === itemPayload.id) {
      world._cursorTargetState = { itemId: itemPayload.id, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
    }
  }
  if (isRemotePlayerItem) {
    world.syncPlayerSetBonusStates(itemOwnerId)
  } else if (!isRemoteMercItem) {
    world.syncPlayerSetBonusStates(world.selfId)
  }
  if (
    effectiveContainer === 'ground' &&
    world._containers.ground.has(ev.item.id)
  ) {
    const itemUnit = world.ensureUnit('item', ev.item.id)
    itemUnit.x = ev.item.worldX || ev.item.x || 0
    itemUnit.y = ev.item.worldY || ev.item.y || 0
    const trimmedCode = ev.item.code.trim()
    const goldStatVal = ev.item.stats?.find((s: { statId: number; value: number }) => s.statId === 14)?.value
    const goldAmt =
      ev.item.goldAmount ??
      (trimmedCode === 'gld' ? (ev.item.quantity ?? goldStatVal ?? 1) : undefined)
    itemUnit.goldAmount = goldAmt
    itemUnit.itemCode = trimmedCode
    itemUnit.itemQuality = ev.item.quality
    itemUnit.itemData = ev.item
    const uiItem = resolveGroundItemDisplay(
      ev.item,
      world._containers.sockets.get(ev.item.id),
    )
    itemUnit.flippyFile = uiItem.flippyFile
    itemUnit.invFile = uiItem.invFile
    itemUnit.invtransform = uiItem.invtransform
    itemUnit.name =
      trimmedCode === 'gld' && goldAmt !== undefined
        ? `${goldAmt} Gold`
        : (uiItem.name || ev.item.code)
    itemUnit.nameZh =
      trimmedCode === 'gld' && goldAmt !== undefined
        ? `${goldAmt} 金币`
        : (uiItem.nameZh || uiItem.baseNameZh || itemUnit.name)

    // D2Client.dll 0x6fb32820 / 0x6fb34bb0 / 0x6fb34990 / 0x6fb36810:
    // - Mode 5 (ev.item.location === 5) enters dropping mode + flippy/drop sound regardless of IFLAG_NEWITEM
    // - Action 0x02 / 'drop' (DropToGround) -> mode 5 (ITEMMODE_DROPPING)
    // - Action 0x00 / 'groundSpawn' (AddToGround) -> mode 5 if IFLAG_NEWITEM (0x2000) or location===5, else mode 3
    // - Action 0x03 (OnGround) -> honors bitstream location===5, else mode 3
    const rawFlags = ev.item.rawFlags ?? ev.item.flags ?? 0
    const isDropping =
      ev.item.location === 5 ||
      effectiveAction === 0x02 ||
      effectiveAction === 'drop' ||
      ((effectiveAction === 0x00 || effectiveAction === 'groundSpawn') &&
        ((rawFlags & 0x2000) !== 0 || ev.item.newItem === true))
    if (isDropping) {
      const now = world.resolveEventNowMs(nowMs)
      const flippyKey = resolveGroundItemFlippyKey(
        {
          isGold: trimmedCode === 'gld',
          amount: goldAmt ?? 1,
          code: trimmedCode,
          ...(uiItem.quality ? { quality: uiItem.quality } : {}),
          ...(itemUnit.name ? { name: itemUnit.name } : {}),
          ...(uiItem.flippyFile ? { flippyFile: uiItem.flippyFile } : {}),
          ...(uiItem.invFile ? { invFile: uiItem.invFile } : {}),
          ...(uiItem.invtransform ? { invtransform: uiItem.invtransform } : {}),
        },
        BAKED_UI_MANIFEST.flippyFrames,
        BAKED_UI_MANIFEST.codeToFlippyFile,
      )
      const flippyFrames = flippyKey ? BAKED_UI_MANIFEST.flippyFrames?.[flippyKey] : undefined
      const flippyFrameCount =
        flippyFrames && flippyFrames.length > 0 ? flippyFrames.length : 12
      const dropDurationMs = flippyFrameCount * 40
      itemUnit.mode = 5
      // D2Client.dll 0x6FB3288D: mode 5 (dropping) clears UNITFLAG_TARGETABLE (0x02) until landing.
      itemUnit.flags = (itemUnit.flags & ~0x02) >>> 0
      itemUnit.animStartedAtMs = now
      itemUnit.modeStartedAtMs = now
      itemUnit.modeDurationMs = dropDurationMs
      itemUnit.modeElapsedMs = 0
      itemUnit.modeUntilMs = now + dropDurationMs

      // D2Client.dll 0x6fb327c0 (`PlayItemFlippyAndScheduleDropSound` on mode 5):
      // 1. Immediate PlaySound(0xd8 = 216 /* item_flippy */, pItem, 0, 0, 0)
      world.pushSoundRequest({
        soundId: 216,
        unit: { unitType: 'item', id: itemUnit.id },
        x: itemUnit.x,
        y: itemUnit.y,
      })
      // 2. Scheduled landing sound: PlaySound(dropSoundId, pItem, dropSfxFrame, 0, 0) + SetSoundVolume(handle, 0xb4 = 180)
      const dropSoundId = uiItem.dropSound
        ? (getSoundIdByName113c(uiItem.dropSound) ?? 0)
        : trimmedCode === 'gld'
          ? 221
          : 0
      const dropSfxFrame =
        uiItem.dropSfxFrame !== undefined && uiItem.dropSfxFrame > 0
          ? Math.floor(uiItem.dropSfxFrame)
          : 12
      if (dropSoundId > 0) {
        world.pushSoundRequest({
          soundId: dropSoundId,
          unit: { unitType: 'item', id: itemUnit.id },
          x: itemUnit.x,
          y: itemUnit.y,
          delayTicks: dropSfxFrame,
          volume: 180,
          volumeOverride: 180,
        })
      }
    } else {
      itemUnit.mode = 3
      // D2Client.dll 0x6FB328C8: mode 3 (on ground) sets UNITFLAG_TARGETABLE (0x02).
      itemUnit.flags = (itemUnit.flags | 0x02) >>> 0
      itemUnit.animStartedAtMs = undefined
      itemUnit.modeStartedAtMs = undefined
      itemUnit.modeDurationMs = undefined
      itemUnit.modeElapsedMs = undefined
      itemUnit.modeUntilMs = undefined
    }
  } else {
    if (!world._containers.ground.has(ev.item.id)) {
      world._units.delete(makeUnitKey('item', ev.item.id))
    }
    if (effectiveContainer === 'socket') {
      const hostId = Number(itemPayload.ownerId ?? 0)
      const groundHost = hostId > 0 ? world._containers.ground.get(hostId) : undefined
      const groundUnit = hostId > 0 ? world.getUnit('item', hostId) : undefined
      if (groundHost && groundUnit) {
        const uiHost = resolveGroundItemDisplay(
          groundHost,
          world._containers.sockets.get(hostId),
        )
        groundUnit.flippyFile = uiHost.flippyFile
        groundUnit.invFile = uiHost.invFile
        groundUnit.invtransform = uiHost.invtransform
        if (groundUnit.itemCode !== 'gld') {
          groundUnit.name = uiHost.name || groundHost.code
          groundUnit.nameZh = uiHost.nameZh || uiHost.baseNameZh || groundUnit.name
        }
      }
    }
    if (
      effectiveContainer === 'cursor' &&
      effectiveAction !== 0x0a &&
      isLocalPlayerItem &&
      world._containers.cursor?.id === ev.item.id &&
      (ev.item.location === undefined || ev.item.location === 4)
    ) {
      // D2Client.dll 0x6fb328d9 (item mode 4 OnCursor -> PlaySound(0xeb = 235 /* item_pickup */, 0, 0, 0, 0))
      world.pushSoundRequest({ soundId: 235 })
    }
  }
}
