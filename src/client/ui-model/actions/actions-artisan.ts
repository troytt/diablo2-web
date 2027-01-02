/**
 * Artisan quest-reward windows, Horadric Orifice, quest log, and waypoint command actions.
 */

import type { ClientCommand } from '../../../netproto/index.ts'
import { lookupTbl } from '../../i18n/lang.ts'
import { UI_113C, decideUiOpen113c } from '../../../common/ui/ui-policy-113c.ts'
import { getActQuests } from '../../../common/world/quest-catalog.ts'
import type {
  HudModelContext,
  HudNpcSpeechCompat,
  HudWorldPanelsCompat,
  MutableNpcInteractionState,
} from '../hud-model-context.ts'

/**
 * Confirm button of the item-accept window (`D2Client.dll 0x6FB4F830`).
 *
 * Only state 2 acts (`0x6FB4F83E`). The binary then plays UI sound 2 (`ebx = 2` at `0x6FB4F839`,
 * `0x6FB4F84E`), creates the wait popup with TBL `0x0D19` (`0x6FB4F872..0x6FB4F8C3`), stores state 3
 * (`0x6FB4F8CF..0x6FB4F8D4`) and sends either the 17-byte C2S `0x44` `{player id, [0x6FBBB21C],
 * [0x6FBBB220], 3}` (mode 0, `0x6FB4F8DC..0x6FB4F917`) or the 13-byte C2S `0x38` through `0x6FAF5FB0`
 * (mode 1, `0x6FB4F926..0x6FB4F92C`). Nothing else happens locally: the window stays open and the item
 * is untouched until S2C `0x58` action 4 (back to state 2), 5 (Orifice done) or 6 / 7 (artisan done).
 */
export function confirmQuestRewardImpl(model: HudModelContext, itemId: number, explicitNpcId?: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0) return
  // State 3 is the locked wait: 0x6FB4F83E only lets state 2 through.
  if (model.world.itemAcceptState === 3) return
  const isOrifice =
    model.world.npcInteraction.window === 'orifice' ||
    model.world.npcInteraction.activeWindow === 'orifice' ||
    model.hudManager?.leftPanel === 'orifice' ||
    model.hudManager?.worldPanels?.activePanel === 'orifice'
  const npcId =
    explicitNpcId ||
    model.world.npcInteraction.npcId ||
    model.world.npcInteraction.infoNpcId ||
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ||
    model.hudManager?.worldPanels?.npcMenu?.npcId ||
    model.hudManager?.worldPanels?.activeNpcId ||
    model.hudManager?.worldPanels?.vendorNpcId ||
    0
  model.uiSound?.(2)
  model.pendingArtisanConfirmNpcId = !isOrifice && npcId > 0 ? npcId : null
  if (model.hudManager) {
    model.hudManager.worldPanels.itemAcceptWaiting = true
  }
  // Ensure world.npcInteraction.window reflects active artisan reward panel so noteOutgoingCommand
  // (`world-event-applier.ts:3074`) reliably transitions itemAcceptState -> 3 (`D2Client.dll 0x6FB4F8D4`)
  // even if the panel was opened without pre-seeding world.npcInteraction.window.
  if (!isOrifice) {
    const artisanKind =
      model.world.npcInteraction.window === 'imbue' ||
      model.world.npcInteraction.window === 'add_sockets' ||
      model.world.npcInteraction.window === 'personalize'
        ? model.world.npcInteraction.window
        : model.hudManager?.leftPanel === 'imbue' ||
            model.hudManager?.leftPanel === 'add_sockets' ||
            model.hudManager?.leftPanel === 'personalize'
          ? model.hudManager.leftPanel
          : model.hudManager?.worldPanels?.activePanel === 'imbue' ||
              model.hudManager?.worldPanels?.activePanel === 'add_sockets' ||
              model.hudManager?.worldPanels?.activePanel === 'personalize'
            ? model.hudManager.worldPanels.activePanel
            : null
    if (artisanKind) {
      ;(model.world.npcInteraction as MutableNpcInteractionState).window = artisanKind
      ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = artisanKind
      if (npcId > 0 && !model.world.npcInteraction.npcId) {
        ;(model.world.npcInteraction as MutableNpcInteractionState).npcId = npcId
      }
    }
  }
  const cmd: ClientCommand = isOrifice
    ? {
        type: 'StaffInOrifice',
        orificeObjectId: npcId >>> 0,
        staffItemId: itemId >>> 0,
        state: 3,
        playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
      }
    : {
        type: 'NpcEntityAction',
        action: 0,
        npcId: npcId >>> 0,
        complement: itemId >>> 0,
      }
  model.world.noteOutgoingCommand?.(cmd)
  model.emitCommand(cmd)
  model.hudManager?.syncPublishedState?.()
}

export function closeHoradricOrificeImpl(model: HudModelContext, explicitOrificeId?: number): void {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): refuse cancel while state === 3.
  if (model.world?.itemAcceptState === 3) return
  // D2Client.dll 0x6FB4FDD8: PlaySound(1, 0, 0, 0, 0) on UseItem cancel.
  model.uiSound?.(1)
  const returnedSlotItem = model.hudManager?.worldPanels?.questRewardItem ?? null
  if (model.hudManager) {
    if (returnedSlotItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = returnedSlotItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid(returnedSlotItem)
      }
      model.hudManager.worldPanels.questRewardItem = null
    }
    model.hudManager.worldPanels.hoveredQuestRewardItem = null
  }
  const orificeId =
    explicitOrificeId ??
    model.world.npcInteraction.npcId ??
    model.hudManager?.worldPanels?.activeNpcId ??
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ??
    model.hudManager?.worldPanels?.npcMenu?.npcId ??
    null
  model.pendingArtisanConfirmNpcId = null
  ;(model.world.npcInteraction as MutableNpcInteractionState).window = 'none'
  ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = 'none'
  ;(model.world.npcInteraction as MutableNpcInteractionState).npcId = null
  if (model.hudManager) {
    model.hudManager.worldPanels.activeNpcId = null
    if (typeof model.hudManager.hideLeftPanelFromWorld === 'function') {
      model.hudManager.hideLeftPanelFromWorld('orifice')
    }
    if (model.hudManager.leftPanel === 'orifice') {
      model.hudManager.leftPanel = 'none'
    }
    if (model.hudManager.worldPanels.activePanel === 'orifice') {
      model.hudManager.worldPanels.activePanel = 'none'
    }
  }
  if (orificeId !== null && orificeId > 0) {
    const cmd: ClientCommand = {
      type: 'StaffInOrifice',
      orificeObjectId: orificeId >>> 0,
      staffItemId: 0,
      state: 2,
      playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
    }
    model.world.noteOutgoingCommand?.(cmd)
    model.emitCommand(cmd)
  }
  model.syncFromWorld?.()
  if (
    returnedSlotItem &&
    model.hudManager &&
    !model.hudManager.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    model.hudManager.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
    model.hudManager.syncPublishedState?.()
  }
}

export function closeActiveNpcPanelImpl(model: HudModelContext): void {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): never close or cancel in state 3.
  if (model.world?.itemAcceptState === 3) return
  const wasOrifice =
    model.world.npcInteraction.window === 'orifice' ||
    model.world.npcInteraction.activeWindow === 'orifice' ||
    model.hudManager?.leftPanel === 'orifice' ||
    model.hudManager?.worldPanels?.activePanel === 'orifice'
  const isObjectInteraction = model.world.npcInteraction.unitType === 2
  if (model.hudManager) {
    if (model.hudManager.worldPanels?.questRewardItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = model.hudManager.worldPanels.questRewardItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid(model.hudManager.worldPanels.questRewardItem)
      }
      model.hudManager.worldPanels.questRewardItem = null
    }
    model.hudManager.worldPanels.hoveredQuestRewardItem = null
  }
  const npcId =
    model.world.npcInteraction.npcId ??
    model.pendingArtisanConfirmNpcId ??
    model.world.awaitingArtisanConfirmNpcId ??
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ??
    model.hudManager?.worldPanels?.npcMenu?.npcId ??
    (model.hudManager?.worldPanels?.npcSpeech as HudNpcSpeechCompat | null | undefined)?.npcUnitId ??
    model.hudManager?.worldPanels?.npcSpeech?.npcId ??
    model.hudManager?.worldPanels?.activeNpcId ??
    null
  model.pendingArtisanConfirmNpcId = null
  if (
    model.world.waypointOpen ||
    model.activeWaypointUnitId !== null ||
    model.hudManager?.leftPanel === 'waypoint' ||
    model.hudManager?.worldPanels?.activePanel === 'waypoint'
  ) {
    model.closeWaypoint()
  }
  const wasUseItemArtisan =
    ITEM_ACCEPT_PANELS.has(model.world.npcInteraction.window) ||
    (model.world.npcInteraction.activeWindow !== undefined &&
      ITEM_ACCEPT_PANELS.has(model.world.npcInteraction.activeWindow)) ||
    ITEM_ACCEPT_PANELS.has(model.hudManager?.leftPanel as string) ||
    ITEM_ACCEPT_PANELS.has(model.hudManager?.worldPanels?.activePanel as string)
  if (wasOrifice) {
    closeHoradricOrificeImpl(model, npcId ?? undefined)
    model.hudManager?.closeAllPanels()
    return
  }
  if (wasUseItemArtisan) {
    // D2Client.dll 0x6FB4FDD8: PlaySound(1, 0, 0, 0, 0) on mode-1 artisan UseItem cancel.
    model.uiSound?.(1)
  }
  if (npcId !== null && npcId > 0 && !isObjectInteraction) {
    model.closeNpc(npcId)
  }
  model.hudManager?.closeAllPanels()
}

const ITEM_ACCEPT_PANELS = new Set(['orifice', 'imbue', 'add_sockets', 'personalize'])

/**
 * Handle `S2C 0x58` `uiAction = 4` (`D2Client.dll 0x6fb5027b..0x6fb5029d`):
 * set item-accept state to 2 and destroy/clear the "please wait" widget (`[0x6fbbb224] = 0`).
 */
export function clearArtisanWaitStateImpl(model: HudModelContext): void {
  model.pendingArtisanConfirmNpcId = null
  if (model.hudManager) {
    model.hudManager.worldPanels.itemAcceptWaiting = false
  }
}

/**
 * Handle `S2C 0x58` `uiAction = 1` (`D2Client.dll 0x6fb502cf -> 0x6fb4f9e0`):
 * close any open item-accept UI (`orifice`, `imbue`, `add_sockets`, `personalize`) WITHOUT
 * terminating the underlying NPC interaction (only actions 6/7 call `0x6faf8150`).
 */
export function cancelOrificeUiFromServerImpl(model: HudModelContext): void {
  const returnedSlotItem = model.hudManager?.worldPanels?.questRewardItem ?? null
  if (model.hudManager) {
    if (returnedSlotItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = returnedSlotItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid?.(returnedSlotItem)
      }
      model.hudManager.worldPanels.questRewardItem = null
    }
    model.hudManager.worldPanels.hoveredQuestRewardItem = null
  }
  model.pendingArtisanConfirmNpcId = null
  const curWin = model.world.npcInteraction.window
  const curActiveWin = model.world.npcInteraction.activeWindow
  if (ITEM_ACCEPT_PANELS.has(curWin)) {
    ;(model.world.npcInteraction as MutableNpcInteractionState).window = 'none'
  }
  if (curActiveWin !== undefined && ITEM_ACCEPT_PANELS.has(curActiveWin)) {
    ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = 'none'
  }
  if (model.hudManager) {
    const leftPanel = model.hudManager.leftPanel
    const wpActive = model.hudManager.worldPanels.activePanel as string
    const wasItemAcceptOpen = ITEM_ACCEPT_PANELS.has(leftPanel) || ITEM_ACCEPT_PANELS.has(wpActive)
    if (wasItemAcceptOpen) {
      if (
        (leftPanel === 'orifice' ||
          leftPanel === 'imbue' ||
          leftPanel === 'add_sockets' ||
          leftPanel === 'personalize') &&
        typeof model.hudManager.hideLeftPanelFromWorld === 'function'
      ) {
        model.hudManager.hideLeftPanelFromWorld(leftPanel)
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.leftPanel as string)) {
        model.hudManager.leftPanel = 'none'
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.worldPanels.activePanel as string)) {
        model.hudManager.worldPanels.activePanel = 'none'
      }
      if (model.hudManager.rightPanel === 'inv') {
        model.hudManager.rightPanel = 'none'
        if (model.hudManager.inventory) {
          model.hudManager.inventory.visible = false
        }
      }
    }
  }
  model.syncFromWorld?.()
  if (
    returnedSlotItem &&
    model.hudManager &&
    !model.hudManager.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    model.hudManager.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
    model.hudManager.syncPublishedState?.()
  }
}

/**
 * Handle `S2C 0x58` `uiAction = 5` (`D2Client.dll 0x6fb5029e..0x6fb502cf`):
 * unconditionally calls `D2Common.#10466(pInv, NULL)` to clear the cursor item BEFORE checking `extra`,
 * plays UI sound `extra !== 0 ? 5 : 3`, and closes the item-accept panel via `0x6fb4f9e0` without ending
 * NPC interaction (`0x6faf8150` is only called by actions 6/7).
 */
export function completeOrificeUiImpl(model: HudModelContext, extra = 0, playSound = true): void {
  model.world.containers?.clearCursor?.()
  if (playSound) {
    model.uiSound?.(extra !== 0 ? 5 : 3)
  }
  model.pendingArtisanConfirmNpcId = null
  const curWin = model.world.npcInteraction.window
  const curActiveWin = model.world.npcInteraction.activeWindow
  const hadWorldItemAccept =
    ITEM_ACCEPT_PANELS.has(curWin) || (curActiveWin !== undefined && ITEM_ACCEPT_PANELS.has(curActiveWin))
  if (ITEM_ACCEPT_PANELS.has(curWin)) {
    ;(model.world.npcInteraction as MutableNpcInteractionState).window = 'none'
  }
  if (curActiveWin !== undefined && ITEM_ACCEPT_PANELS.has(curActiveWin)) {
    ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = 'none'
  }
  model.lastSyncedCursorItemRef = null
  if (model.hudManager) {
    model.hudManager.worldPanels.questRewardItem = null
    model.hudManager.worldPanels.hoveredQuestRewardItem = null
    const leftPanel = model.hudManager.leftPanel
    const wpActive = model.hudManager.worldPanels.activePanel as string
    const wasItemAcceptOpen =
      hadWorldItemAccept || ITEM_ACCEPT_PANELS.has(leftPanel) || ITEM_ACCEPT_PANELS.has(wpActive)
    if (model.hudManager.inventory) {
      model.hudManager.inventory.cursorItem = null
    }
    if (wasItemAcceptOpen) {
      if (
        (leftPanel === 'orifice' ||
          leftPanel === 'imbue' ||
          leftPanel === 'add_sockets' ||
          leftPanel === 'personalize') &&
        typeof model.hudManager.hideLeftPanelFromWorld === 'function'
      ) {
        model.hudManager.hideLeftPanelFromWorld(leftPanel)
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.leftPanel as string)) {
        model.hudManager.leftPanel = 'none'
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.worldPanels.activePanel as string)) {
        model.hudManager.worldPanels.activePanel = 'none'
      }
      if (model.hudManager.rightPanel === 'inv') {
        model.hudManager.rightPanel = 'none'
        if (model.hudManager.inventory) {
          model.hudManager.inventory.visible = false
        }
      }
    }
  }
  model.syncFromWorld?.()
  model.hudManager?.syncPublishedState?.()
}

export function completeArtisanUiImpl(model: HudModelContext, _uiId: 6 | 7, explicitNpcId?: number): void {
  const cancelNpcId =
    explicitNpcId ||
    model.pendingArtisanConfirmNpcId ||
    model.world.awaitingArtisanConfirmNpcId ||
    model.world.npcInteraction.npcId ||
    model.hudManager?.worldPanels?.activeNpcId ||
    model.hudManager?.worldPanels?.npcMenu?.npcUnitId ||
    model.hudManager?.worldPanels?.npcMenu?.npcId ||
    0
  model.pendingArtisanConfirmNpcId = null
  ;(model.world.npcInteraction as MutableNpcInteractionState).window = 'none'
  ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = 'none'
  ;(model.world.npcInteraction as MutableNpcInteractionState).npcId = null
  if (model.hudManager) {
    const wp = model.hudManager.worldPanels
    wp.questRewardItem = null
    wp.hoveredQuestRewardItem = null
    wp.npcMenu = null
    wp.npcSpeech = null
    wp.activeNpcId = null
    if (
      model.hudManager.leftPanel === 'imbue' ||
      model.hudManager.leftPanel === 'add_sockets' ||
      model.hudManager.leftPanel === 'personalize' ||
      model.hudManager.leftPanel === 'orifice'
    ) {
      model.hudManager.leftPanel = 'none'
    }
    if (
      wp.activePanel === 'imbue' ||
      wp.activePanel === 'add_sockets' ||
      wp.activePanel === 'personalize' ||
      wp.activePanel === 'orifice'
    ) {
      wp.activePanel = 'none'
    }
    // D2Client.dll 0x6FB502D4 -> 0x6FB4F9E0 -> 0x6FB4FA7B UI_SetState(0x0E, 1, 0):
    // closes composite UI 0x0E INCLUDING Inventory (leaving any cursor item untouched).
    if (model.hudManager.rightPanel === 'inv') {
      model.hudManager.rightPanel = 'none'
      if (model.hudManager.inventory) {
        model.hudManager.inventory.visible = false
      }
    }
  }
  if (cancelNpcId > 0) {
    model.closeNpc(cancelNpcId)
  } else if (model.hudManager) {
    model.syncFromWorld()
  }
}

export function openArtisanWindowImpl(
  model: HudModelContext,
  kind: 'imbue' | 'add_sockets' | 'personalize' | 'orifice',
  npcId?: number,
  options?: { readonly preserveNpcMenu?: boolean | undefined },
): void {
  model.pendingArtisanConfirmNpcId = null
  const hud = model.hudManager
  const wp = hud?.worldPanels as HudWorldPanelsCompat | undefined
  const resolvedNpcId =
    npcId ||
    model.world.npcInteraction.npcId ||
    wp?.npcMenu?.npcUnitId ||
    wp?.npcMenu?.npcId ||
    wp?.activeNpcId ||
    0

  if (hud && wp) {
    // D2Client.dll 0x6FAFBD4D: the NPC-menu caller closes UI[8] (NPC menu) BEFORE calling
    // 0x6FB4FF70 (without clearing npcSpeech). Policy row 8 col 0x0E is 3 (refuse), so the
    // UI-policy walk runs after closing the menu on artisan clicks (not on orifice opens).
    if (kind !== 'orifice' && !options?.preserveNpcMenu) {
      wp.npcMenu = null
    }
    const openUis = (
      typeof hud.getOpenUiIds113c === 'function' ? (hud.getOpenUiIds113c() as number[]) : []
    ).filter((u) => u !== UI_113C.inventory && u !== UI_113C.anvil)
    // D2Client.dll 0x6FB50028 (speech gate [0x6FBC3A68]) + column +0x38 (UI_113C.anvil = 0x0E) policy walk.
    const baseCtx = typeof hud.getUiOpenContext113c === 'function' ? hud.getUiOpenContext113c() : {}
    const decision = decideUiOpen113c(openUis, UI_113C.anvil, {
      ...baseCtx,
      speechActive: wp.npcSpeech != null,
    })
    // D2Client.dll 0x6FB50040..0x6FB50091: apply earlier policy-1 closes before aborting on refusal.
    for (const uiToClose of decision.close) {
      if (uiToClose === UI_113C.skillTree && hud.rightPanel === 'skill') hud.rightPanel = 'none'
      else if (uiToClose === UI_113C.skillSpeedBar && hud.hotkeys) hud.hotkeys.openPopup = null
      else if (uiToClose === UI_113C.gameMenu) wp.escapeMenuOpen = false
      else if (uiToClose === UI_113C.help) hud.helpOverlayOpen = false
      else if (uiToClose === UI_113C.chat) {
        const wasChatOpen = Boolean(hud.chatInputOpen)
        hud.chatInputOpen = false
        hud.chatInputText = ''
        if (wasChatOpen) hud.onCloseChatInput?.()
      } else if (uiToClose === UI_113C.questAlert && hud.questAlert) {
        if (typeof hud.hideQuestAlert113c === 'function') {
          hud.hideQuestAlert113c()
        } else {
          hud.questAlert.alertVisible = false
          hud.questAlert.alertPressed = false
        }
      } else if (uiToClose === UI_113C.npcMenu) wp.npcMenu = null
      else if (uiToClose === UI_113C.waypoint) wp.waypointOpen = false
      else if (
        uiToClose === UI_113C.character ||
        uiToClose === UI_113C.questLog ||
        uiToClose === UI_113C.party ||
        uiToClose === UI_113C.hireling
      ) {
        hud.leftPanel = 'none'
      }
    }
    if (!decision.allowed) {
      // D2Client.dll 0x6FB501B5: auto-cancel when blocked (mode 0: C2S 0x44 state 2; mode 1: C2S 0x30).
      if (resolvedNpcId > 0) {
        if (kind === 'orifice') {
          const cmd: ClientCommand = {
            type: 'StaffInOrifice',
            orificeObjectId: resolvedNpcId >>> 0,
            staffItemId: 0,
            state: 2,
            playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
          }
          model.world.noteOutgoingCommand?.(cmd)
          model.emitCommand(cmd)
        } else {
          const cancelCmd: ClientCommand = {
            type: 'NpcCancel',
            target: { unitType: 1, id: resolvedNpcId >>> 0 },
            npcId: resolvedNpcId >>> 0,
          }
          model.world.noteOutgoingCommand?.(cancelCmd)
          model.emitCommand(cancelCmd)
        }
      }
      return
    }
  }

  ;(model.world.npcInteraction as MutableNpcInteractionState).window = kind
  ;(model.world.npcInteraction as MutableNpcInteractionState).activeWindow = kind
  if (resolvedNpcId > 0) {
    ;(model.world.npcInteraction as MutableNpcInteractionState).npcId = resolvedNpcId
  }
  // D2Client.dll 0x6FB4FF70: [0x6FBBB214] = 1 (0x6FB4FF7E), click stamp [0x6FBBB228] = GetTickCount()
  // (0x6FB4FF88..0x6FB4FF8E) and inventory mode [0x6FBCBC34] = 0x13 (0x6FB4FFED). Mode 0 (Orifice) gets
  // the same from the S2C 0x58 action 0 handler in ClientWorld; mode 1 enters through 0x6FB50230.
  model.world.noteItemAcceptWindowOpened?.()
  if (hud && wp) {
    wp.itemAcceptWaiting = false
    wp.itemAcceptClickStampMs = performance.now()
    hud.leftPanel = kind
    wp.activePanel = kind
    wp.npcMenu = null
    if (resolvedNpcId > 0) {
      wp.activeNpcId = resolvedNpcId
    }
    if (hud.rightPanel !== 'inv') {
      // The anvil-style window carries its own inventory half (not the inventory UI 1).
      hud.setRightPanelRaw('inv')
    }
    hud.inventory.visible = true
  }
}

export function requestQuestDataImpl(model: HudModelContext): void {
  model.emitCommand({ type: 'RequestQuestData' })
}

export function flushQuestAnimationsImpl(model: HudModelContext, act0: number): void {
  const world = model.world
  if (!world?.questLog || !world.quests) return
  const acked: number[] = world.questLog.flushCompletingQuests(
    act0,
    world.quests,
    world.gameQuests,
    world.gameType !== 0,
  )
  const wp = model.hudManager?.worldPanels
  for (const fidx of acked) {
    if (wp && fidx < wp.serverQuestFlags.length) {
      wp.serverQuestFlags[fidx] = ((wp.serverQuestFlags[fidx] ?? 0) | 0x1000) & 0xffff
    }
    model.emitCommand({ type: 'QuestMessageSound', questId: fidx })
  }
}

export function ackQuestAnimationImpl(model: HudModelContext, fidx: number): void {
  const world = model.world
  if (world?.quests && fidx >= 0 && fidx < world.quests.length) {
    world.quests[fidx] = ((world.quests[fidx] ?? 0) | 0x1000) & 0xffff
  }
  model.emitCommand({ type: 'QuestMessageSound', questId: fidx })
}

export function priorityQuestIndexImpl(model: HudModelContext, act0: number): number {
  const world = model.world
  if (!world?.questLog || !world.quests) return -1
  return world.questLog.findPriorityQuestSlot(
    act0,
    world.quests,
    world.gameQuests,
    world.gameType !== 0,
  )
}

export function onQuestLogOpenedImpl(model: HudModelContext): number {
  const tab =
    model.world.areaId > 0
      ? model.resolveActTabForArea(model.world.areaId, model.world.act)
      : Math.max(1, Math.min(5, model.world.act + 1))
  if (model.hudManager) {
    model.hudManager.worldPanels.selectedActTab = tab
    model.hudManager.worldPanels.resetQuestAnimTimers()
  }
  return model.world.questLog.openQuestLog(
    tab - 1,
    () => model.firstActiveQuestIndex(tab - 1),
    () => priorityQuestIndexImpl(model, tab - 1),
  )
}

export function firstActiveQuestIndexImpl(model: HudModelContext, act0: number): number {
  const wp = model.hudManager?.worldPanels
  if (!wp) return -1
  const quests = getActQuests(act0 + 1)
  for (let i = 0; i < quests.length; i++) {
    if (wp.getQuestStatus(quests[i]!) === 'active') return i
  }
  return -1
}

export function onQuestLogClosedImpl(model: HudModelContext): void {
  const wp = model.hudManager?.worldPanels
  const act0 = wp ? wp.selectedActTab - 1 : model.world.questLog.actTab
  // D2Client.dll 0x6FACE857 -> 0x6FACD8F0 -> 0x6FACCA00: flush displayState==0 quests when closing UI 0x0F.
  flushQuestAnimationsImpl(model, act0)
  if (wp) {
    wp.questSpeaking = false
    wp.cancelCloseButton()
  }
  model.world.questLog.speaking = false
  model.world.questLog.closeQuestLog()
}

export function replayQuestSpeechImpl(model: HudModelContext, speechKey: string): void {
  if (!model.hudManager || !speechKey || speechKey === 'qstsnull' || speechKey === 'NONE') return
  const wp = model.hudManager.worldPanels
  const bodyText = wp.lookupQuestString(speechKey, wp.lang) ?? lookupTbl(speechKey, wp.lang)
  if (!bodyText) return
  wp.questSpeaking = true
  model.world.questLog.speaking = true
  wp.openStandaloneSpeech('', bodyText, {
    tblKey: speechKey,
    mode: 1,
    onClose: () => {
      wp.questSpeaking = false
      model.world.questLog.speaking = false
    },
  })
}

export function resolveActTabForAreaImpl(areaId: number, act0Based: number): number {
  if (areaId >= 109) return 5
  if (areaId >= 103) return 4
  if (areaId >= 75) return 3
  if (areaId >= 40) return 2
  if (areaId >= 1) return 1
  return Math.max(1, Math.min(5, (act0Based >= 1 && act0Based <= 5 ? act0Based : act0Based + 1)))
}

export function teleportWaypointImpl(model: HudModelContext, waypointUnitId: number, destAreaId: number): void {
  model.waypointPacketSent = true
  model.activeWaypointUnitId = null
  model.world.clearWaypointInteraction()
  model.hudManager?.closeAllPanels()
  model.emitCommand({
    type: 'WaypointGo',
    waypointId: waypointUnitId,
    destAreaId,
  })
}

export function closeWaypointImpl(model: HudModelContext): void {
  const unitId = model.activeWaypointUnitId ?? model.world.waypointUnitId
  const shouldSendCancel = !model.waypointPacketSent && unitId !== null
  model.waypointPacketSent = true
  model.activeWaypointUnitId = null
  model.world.clearWaypointInteraction()
  if (model.hudManager) {
    if (model.hudManager.leftPanel === 'waypoint') {
      model.hudManager.setLeftPanel('none')
    }
    if (model.hudManager.worldPanels?.activePanel === 'waypoint') {
      model.hudManager.worldPanels.activePanel = 'none'
    }
  }
  if (shouldSendCancel && unitId !== null) {
    model.emitCommand({
      type: 'WaypointGo',
      waypointId: unitId,
      destAreaId: 0,
    })
  }
}

export function teleportToLevelImpl(model: HudModelContext, destAreaId: number): void {
  if (destAreaId === 0) {
    model.closeWaypoint()
    return
  }
  const unitId = model.world.waypointUnitId ?? model.activeWaypointUnitId
  if (unitId === null) {
    console.error('HudModel.teleportToLevel: no active waypoint unitId (0x63 WaypointMenu not open or expired)')
    model.waypointPacketSent = true
    model.activeWaypointUnitId = null
    if (model.hudManager?.leftPanel === 'waypoint') {
      model.hudManager.closeAllPanels()
    }
    return
  }
  model.teleportWaypoint(unitId, destAreaId)
}
