/**
 * UI, cutscene, chat, trade, and quest `ServerEvent` handlers
 * (`src/client/session/events/session-ev-ui.ts`).
 *
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import type { ServerEvent, UnitTypeId } from '../../../netproto/index.ts'
import { UI_113C, uiPolicy113c } from '../../../common/ui/ui-policy-113c.ts'
import { periodOfDayToSoundEnvironTod113c } from '../../audio/sound-environ-113c.ts'
import { isWithinNpcInteractTether113c } from '../../input/click-rules-113c.ts'
import { buildEndgameQuestHudSyncState113c } from '../../world/quest-log-state.ts'
import {
  CINEMATIC_COUNT_113C,
  CINEMATIC_GAME_COMPLETE_113C,
} from '../game-completion-113c.ts'
import type { SessionEventProcessorHost } from '../session-context.ts'
import { sendWireCommandWithoutWorldNote } from './session-chat.ts'

function syncHostEndgameQuestState113c(host: SessionEventProcessorHost): void {
  const diabloId = host.world.questLog.diabloDeathUnitId
  const diabloUnit = diabloId !== -1 ? host.world.getUnit('monster', diabloId) : undefined
  const diabloMode =
    diabloUnit !== undefined && (diabloUnit.flags & 0x200000) === 0 ? diabloUnit.mode : null
  host.hudManager.syncEndgameQuestState113c?.(
    buildEndgameQuestHudSyncState113c(host.world.questLog, diabloMode),
  )
}

export function prepareTradeAndQuestOpenUiState(
  host: SessionEventProcessorHost,
  ev: ServerEvent,
): void {
  if (
    ev.type === 'Trade' &&
    (ev.source === 0x77 || ev.source === undefined) &&
    (ev.action === 0x00 || ev.action === 0x01)
  ) {
    if (ev.action === 0x01) {
      // D2Client.dll 0x6fb0a108..0x6fb0a134: auto-reject incoming trade request when holding a cursor
      // item (#11017), pause/esc/popup dialog ([0x6fbcbc08]), or chat input ([0x6fbaad94]) is open.
      const blocked = Boolean(
        host.hudManager.chatInputOpen ||
          host.hudManager.escapeMenuOpen ||
          host.hudManager.goldDialog !== null ||
          host.hudManager.inventory?.cursorItem,
      )
      host.world.setTradeIncomingBlocked(blocked)
    }
    // D2Client.dll 0x6fb09f59..0x6fb09fc1 (0x00) / 0x6fb0a181..0x6fb0a1e1 (0x01):
    // check [0x6fbc3a68] (active NPC speech) and walk open UIs against desc[i]+0x5C (UI 0x17 trade).
    const openUis = host.hudManager.getOpenUiIds113c()
    if (host.hudManager.chatInputOpen && !openUis.includes(UI_113C.chat)) {
      openUis.push(UI_113C.chat)
    }
    const speechOpen = Boolean(host.hudManager.worldPanels?.npcSpeech)
    host.world.setPendingTradeOpenUiIds(
      openUis,
      (id) => {
        if (id === 0 || id === 19 || id === 35) return 0
        return uiPolicy113c(id, UI_113C.trade)
      },
      speechOpen,
    )
  }
  if (ev.type === 'QuestState' && (ev.kind === 'status' || ev.source === 0x5d)) {
    const openUis = host.hudManager.getOpenUiIds113c()
    if (host.hudManager.chatInputOpen && !openUis.includes(UI_113C.chat)) {
      openUis.push(UI_113C.chat)
    }
    host.world.setPendingQuestOpenUiIds(openUis, (id) => {
      if (id === 0 || id === 19 || id === 35) return 0
      return uiPolicy113c(id, UI_113C.questAlert)
    })
  }
}

export function handleCanGoToActEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'CanGoToAct' }>,
): void {
  // S2C 0x61 PlayCutscene (D2Client.dll 0x6fb5f940 -> 0x6fb399a0(pkt[1])): plays cinematic `pkt[1]`
  // from the 8-entry table at 0x6fb91314 (see game-completion-113c.ts); never unlocks act travel.
  // An index >= 8 is a FatalAssert (0x6fb399b3).
  const cutsceneId = ev.cutsceneId ?? ev.act
  if (cutsceneId >= CINEMATIC_COUNT_113C) {
    host.handleUnexpectedDisconnect(
      `S2C 0x61 cinematic index ${cutsceneId} >= ${CINEMATIC_COUNT_113C}: D2Client 0x6fb399b3 asserts`,
    )
    return
  }
  // D2Client.dll 0x6FB39A9B..0x6FB39AA5: tear down audio BEFORE cutscene playback
  // (`0x6FB0D110` StopAllChannels, `0x6FB385A0` StopAllRecords, `0x6FAF5520` MusicReset incl. resume markers).
  host.audioRuntime?.onCutsceneStart113c?.()
  // The Bink video (CINEMATIC_BINK_NAMES_113C) is not available in web form, so it is skipped.
  // After the video, D2Client clears `[0x6fbbf2f4]` (`0x6FB39E2C`) and sends C2S 0x48
  // CancelController (`0x6FB39E38`) to clear `pPlayerData->bBusy` (`+0x4c`) in D2Game.dll
  // (`0x6FCEB4E0`). Without this, `PLAYER_IsBusy` (`0x6FC57680`) stays 1.
  const hadExpansionDiabloCompleted = host.world.questLog.expansionDiabloCompleted
  const classicEnd = host.world.questLog.classicEndgameCompleted
  host.world.questLog.expansionDiabloCompleted = false
  host.sendCommand({ type: 'CancelController' })
  if (classicEnd || cutsceneId === CINEMATIC_GAME_COMPLETE_113C) {
    // 0x6FB39E3F..0x6FB39E64: clear `[0x6fbbf2f0]` and leave game. `cutsceneId === 7` (`D2X_OUT`)
    // additionally sets `[0x6fbcc3b0]` (expansion game completion) before `LeaveGame` (`0x6FAF2850`).
    // Classic Act 4 endgame leaves without setting `[0x6fbcc3b0]`; `leaveGame()` builds Classic
    // completion from `[0x6fbcc388]` (`classicEndgameTitleFlag`).
    host.world.questLog.classicEndgameCompleted = false
    if (cutsceneId === CINEMATIC_GAME_COMPLETE_113C) {
      host.completeGame()
    } else {
      void host.leaveGame?.()
    }
    return
  }
  if (hadExpansionDiabloCompleted) {
    syncHostEndgameQuestState113c(host)
  }
  host.hudModel.syncFromWorld()
}

export function handleOpenUiEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'OpenUi' }>,
  preOpenUiArtisanNpcId: number | null,
): void {
  if (ev.uiId === 0) {
    host.hudModel.openArtisanWindow('orifice', ev.unitId)
  } else if (ev.uiId === 1) {
    host.hudModel.cancelOrificeUiFromServer()
  } else if (ev.uiId === 4) {
    // D2Client.dll 0x6fb5027b..0x6fb5029d: clear artisan wait state ([0x6fbbb224]=0, state=2).
    host.hudModel.clearArtisanWaitState()
  } else if (ev.uiId === 5) {
    // world.apply(ev) already queued { soundId: extra !== 0 ? 5 : 3 }; pass playSound=false to avoid duplicate playback.
    host.hudModel.completeOrificeUi(ev.extra ?? 0, false)
  } else if (ev.uiId === 6 || ev.uiId === 7) {
    // D2Client.dll 0x6FB50300 -> 0x6FB502D4: S2C 0x58 actions 6 & 7 unconditionally call 0x6FB4F9E0
    // (close UI 0x0E + Inventory UI 0x01) followed by jmp 0x6FAF8150 (cancel NPC / C2S 0x30).
    host.hudModel.completeArtisanUi(ev.uiId, preOpenUiArtisanNpcId || ev.unitId)
  } else if (ev.uiId === 8) {
    host.hudModel.openArtisanWindow('personalize', ev.unitId)
  }
}

export function handleChatEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'Chat' }>,
): void {
  // D2Client.dll 0x6fb2f780 -> 0x6fb2fb63: unrecognized S2C 0x26 chatType values (outside {1,2,4,5,6,7}) return immediately.
  if (ev.kind === 'ignored') {
    return
  }
  // D2Client.dll 0x6fb2fb61 -> case 7: open recipe scroll UI 0x25 (0x6fb47a70)
  // Preserves wire color ev.color (pkt[8]), gates on expansion && !npcSpeech, and applies UI 0x25 policy matrix.
  if (ev.kind !== 'event' && ev.eventType === 7) {
    host.hudManager.openRecipeScroll113c(ev.text, ev.color)
  } else if (ev.kind === 'event' && ev.eventType === 0x12 && host.clientActLoaded) {
    // D2Client.dll 0x6fb2e601..0x6fb2e620 ("Diablo Walks the Earth"):
    // D2Common.#10358(gpAct, pRoom, 5, 0, 1) triggers eclipse lighting + env refresh.
    const envLevelId =
      host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ??
      host.world.areaId ??
      0
    host.environmentValue.initialize(envLevelId, 5, 0, true)
    host.envEffects.refresh(
      host.world.getUnitsByType('object'),
      host.environmentValue.period,
      performance.now(),
    )
    if (!host.hudManager?.tradeHallMode) {
      host.audioRuntime.setTimeOfDay(
        periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
      )
    }
  }
}

export function handleTradeEvent(
  host: SessionEventProcessorHost,
  preApplyNpcId: number | null,
): void {
  // D2Client.dll 0x6fb09f9a..0x6fb09fb4 / 0x6fb0a1ba..0x6fb0a1d4: apply UI 0x17 conflict closes/NPC cancel.
  const tradeUiFx = host.world.consumePendingTradeUiEffects()
  if (tradeUiFx) {
    if (tradeUiFx.uiCloseIds.length > 0) {
      host.hudManager.applyUiPolicyClosesForExternal113c(tradeUiFx.uiCloseIds)
    }
    if (tradeUiFx.uiCancelNpc) {
      const cancelNpcId = host.world.npcInteraction.npcId ?? preApplyNpcId
      if (cancelNpcId !== null) {
        host.hudModel.cancelNpcSession(cancelNpcId)
      }
    }
  }
  // D2Client.dll 0x6fb09ed0 protocol replies (wire-only; world.apply already set exact v1.13c state,
  // so 0x6fb09650 error-cancel preserves panelOpen, gold, trade items, _inventoryMode, and tradeState=7):
  // - 0x01 busy / invalid-state error-cancel / 0x02 non-zero state -> C2S 0x4F subcmd=2 (TradeCancel)
  // - 0x06 while trade UI open (0x6fb0a3e4) -> C2S 0x4F subcmd=8 (TradeGold, selfGold)
  const replies = host.world.drainPendingTradeReplies()
  for (const reply of replies) {
    sendWireCommandWithoutWorldNote(host, {
      type: 'ClickButton',
      buttonId: reply.buttonId,
      button: reply.buttonId,
      amount: reply.amount,
      complement: reply.amount,
    })
  }
}

export function handleQuestStateEvent(
  host: SessionEventProcessorHost,
  ev: Extract<ServerEvent, { readonly type: 'QuestState' }>,
  preApplyNpcId: number | null,
): void {
  if (ev.kind === 'item' || ev.source === 0x50) {
    const arr = ev.quests ?? ev.flags ?? []
    const itemQuestKind = (arr[0] ?? 0) & 0xffff
    const fx50 = host.world.consumePendingQuest50Effects()
    if (
      itemQuestKind === 1 &&
      typeof host.automapView.setStaffTombLevelOverride === 'function' &&
      (((host.world.quests[12] ?? 0) & 0x2001) !== 0 || (host.world.questTombOffset & 0xffff) > 0)
    ) {
      host.automapView.setStaffTombLevelOverride(66 + (host.world.questTombOffset & 0xffff))
    }
    // D2Client.dll 0x6fb2acc0 (type 4): only copies 12B to 0x6fbc3950 and zeroes [0x6fbc3b14];
    // does NOT auto-open barkscroll (opened when reading the scroll item).
    // D2Client.dll 0x6faf5e65..0x6faf5ea1 (type 2): SetUIState(0x23, 0, 0) OPENS expansion merc
    // portrait icon UI 0x23 (`world.questLog.mercIconOpen`, skipped on Classic / dead) and triggers
    // first-time hireling tutorial popup when `PopupHireling == 0` (`popupHirelingTip`).
    if (fx50?.openMercIconUi) {
      host.hudManager.setMercPortraitIconOpen113c?.(true)
    }
    if (fx50?.popupHirelingTip) {
      host.hudManager.showHirelingTutorialPopup113c?.()
    }
    // D2Client.dll 0x6face070: consume S2C 0x50 type 36 pending Baal throne class 0x95 client monsters.
    if (host.world.questLog.baalThroneMonsterPending) {
      host.world.spawnPendingBaalThroneClientMonsters113c()
    }
    if (fx50?.sendLeaveGame0x69) {
      // D2Client.dll 0x6fb12eae -> 0x6fac4660: send raw 1-byte C2S 0x69 LeaveGame via D2Net.#10024
      // without synchronously firing NpcCancel or wiping world/questLog flags; flags
      // [0x6fba8c9c]=0, [0x6fbcc404]=1, [0x6fbcc3a4]=1 are already recorded on world.questLog.
      sendWireCommandWithoutWorldNote(host, { type: 'LeaveGame' })
    }
  } else if (ev.kind === 'status' || ev.source === 0x5d) {
    const fx5d = host.world.consumePendingQuest5DEffects()
    if (fx5d?.triggerEclipse && host.clientActLoaded) {
      // D2Client.dll 0x6face1fa -> 0x6faf3830 -> D2Common.#10358(gpAct, pRoom, 5, 0, 1) (Tainted Sun eclipse).
      const envLevelId =
        host.syncActiveAreaFromPlayerPosition({ emitHudSync: false })?.areaId ??
        host.world.areaId ??
        0
      host.environmentValue.initialize(envLevelId, 5, 0, true)
      host.envEffects.refresh(
        host.world.getUnitsByType('object'),
        host.environmentValue.period,
        performance.now(),
      )
      if (!host.hudManager?.tradeHallMode) {
        host.audioRuntime.setTimeOfDay(
          periodOfDayToSoundEnvironTod113c(host.environmentValue.cycleIndex),
        )
      }
    }
    if (fx5d && fx5d.uiCloseIds.length > 0) {
      host.hudManager.applyUiPolicyClosesForExternal113c(fx5d.uiCloseIds)
    }
    if (fx5d?.uiCancelNpc) {
      const cancelNpcId = host.world.npcInteraction.npcId ?? preApplyNpcId
      if (cancelNpcId !== null) {
        host.hudModel.cancelNpcSession(cancelNpcId)
      }
    }
    // D2Client.dll 0x6face160 consumers:
    // (1) Duriel 0xD3 (or other) monster preload requests (`0x6fb1a0c0` -> `ClientWorld._monsterPreloadRequests`, drained by `main.ts`)
    const preloadClasses = host.world.questLog.drainPendingPreloadMonsterClasses113c()
    for (const clsId of preloadClasses) {
      host.world.requestMonsterPreload?.(clsId)
    }
    // (2) A4Q3 Diablo endgame countdown timer (`0x6fb021a0`) & Classic/LoD Diablo/Baal victory flags (`0x6faf2bd0`)
    if (host.world.questLog.classicEndgameTitleFlag) {
      host.onClassicEndgameTriggered?.()
    }
    if (
      host.world.questLog.endgameCountdownDeadlineSec > 0 ||
      host.world.questLog.classicEndgameCompleted ||
      host.world.questLog.expansionDiabloCompleted ||
      host.world.questLog.baalQuestCompletedFlag ||
      host.world.questLog.diabloDeathUnitId !== -1
    ) {
      syncHostEndgameQuestState113c(host)
    }
  }
  if (ev.kind === 'availability' || ev.source === 0x5e) {
    // S2C 0x5E handler 0x6fb5c090: the Den of Evil light reads byte 1 (A1Q1).
    if (ev.availabilityBytes === undefined) {
      throw new Error('S2C 0x5E GameQuestAvailability event without its 37 availability bytes')
    }
    host.questFx.onQuestAvailability(ev.availabilityBytes)
  } else if (ev.kind === 'special' || ev.source === 0x89) {
    const eventId = ev.specialEventId ?? ev.quests[0]
    if (eventId === undefined) {
      throw new Error('S2C 0x89 SpecialQuestEvent event without an event id')
    }
    host.questFx.onSpecialQuestEvent(eventId, {
      findStoneAlpha: () => host.findStoneAlphaNearLocalPlayer(),
      spawnCairnStones: (x, y) => {
        host.world.spawnCairnStonesController(x, y)
      },
      spawnDiabloAppearsIfInChaosSanctuary: () => {
        host.spawnDiabloAppearsIfInChaosSanctuary()
      },
      spawnHoradricStaffIfOrificeNear: () => {
        host.spawnHoradricStaffIfOrificeNear()
      },
      spawnHellforgeShowIfForgeNear: () => {
        host.spawnHellforgeShowIfForgeNear()
      },
      spawnTaintedSunShowIfAltarNear: () => {
        host.spawnTaintedSunShowIfAltarNear()
      },
      spawnAnyaRescueShowIfAnyaNear: () => {
        host.spawnAnyaRescueShowIfAnyaNear()
      },
      startNihlathakShowIfNear: () => {
        host.startNihlathakShowIfNear()
      },
      armWorldstoneShake: () => {
        host.world.armWorldstoneShake()
      },
      armEndgameCountdown: (durationSec) => {
        // D2Client.dll 0x6FB02420: unconditionally set [0x6FBCC2E8] = Fog.#10055() + 0x5A (90 s).
        const rawClockMs = (host.world as { readonly _worldClockMs?: number })._worldClockMs
        const nowMs = typeof rawClockMs === 'number' && rawClockMs > 0 ? rawClockMs : Date.now()
        host.world.questLog.setEndgameCountdownUnconditional113c(
          durationSec,
          Math.max(1, Math.floor(nowMs / 1000)),
        )
        syncHostEndgameQuestState113c(host)
      },
    })
  } else if (ev.source === 0x28 && ev.updateType !== undefined && ev.updateType !== 6) {
    // D2Client.dll 0x6fafb8a0: raw unit table lookup `(updateType, unitId)` with NO 0->1 fallback:
    // - If found (0..5) and within D2Game's 10-subtile tether (0x6fceb690, #1979): send C2S 0x2F(updateType, unitId).
    // - If NOT found (including unitId===0 and updateType>6!) (0x6fafb8ee..0x6fafb94b):
    //   clear all pending interactions/queued actions (pPlayerData+0x150..+0x15C) and send
    //   C2S 0x30(u32(pkt[6] = ev.timer), unitId).
    const rawType = ev.updateType
    const unitId = (ev.unitId ?? 0) >>> 0
    const foundUnit =
      rawType >= 0 && rawType <= 5
        ? host.world.getUnit(rawType as UnitTypeId, unitId)
        : undefined
    if (foundUnit) {
      const predSnap = host.predictor.getSnapshot()
      const selfX = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.x : host.world.self.x
      const selfY = predSnap.x !== 0 || predSnap.y !== 0 ? predSnap.y : host.world.self.y
      const inRange =
        rawType !== 1 || isWithinNpcInteractTether113c(selfX, selfY, foundUnit.x, foundUnit.y)
      if (inRange) {
        if (rawType === 1) {
          host.commandMapper.clearPendingNpcInteract(unitId)
        }
        host.forwardCommandToAdapter({
          type: 'NpcInit',
          target: { unitType: rawType as UnitTypeId, id: unitId },
        })
        // D2Client.dll 0x6FAFBA7A..0x6FAFBAA9 -> 0x6FAFBBEC (0x6FAF7B20):
        // If player is holding an item on cursor (`D2Common.#11017(Inv_GetCursorItem) != NULL`),
        // immediately cancel interaction via C2S 0x30 without opening speech or menu.
        if (
          rawType === 1 &&
          (host.world.containers.cursor !== null || host.hudManager.inventory.cursorItem !== null)
        ) {
          host.forwardCommandToAdapter({
            type: 'NpcCancel',
            target: { unitType: 1 as UnitTypeId, id: unitId },
            npcId: unitId,
          })
        }
      } else {
        host.commandMapper.clearAllPendingInteractions()
        const cancelType = ev.timer !== undefined ? ev.timer & 0xff : rawType
        host.forwardCommandToAdapter({
          type: 'NpcCancel',
          target: { unitType: cancelType as UnitTypeId, id: unitId },
          npcId: unitId,
        })
      }
    } else {
      host.commandMapper.clearAllPendingInteractions()
      const actionType = (ev.timer ?? 0) & 0xff
      // Wire-only C2S 0x30(u32(pkt[6]), unitId) so an unrelated active NPC session / _itemAcceptState
      // is not torn down; world.apply(ev) already executed 0x6faf6a60(unitId) cleanup.
      sendWireCommandWithoutWorldNote(host, {
        type: 'NpcCancel',
        target: { unitType: actionType as UnitTypeId, id: unitId },
        npcId: unitId,
      })
    }
  }
}
