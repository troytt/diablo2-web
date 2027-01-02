/**
 * Chat overlay, overhead speech bubbles, player-to-player trade, area, waypoints, and quest log sync.
 */

import { buildEndgameQuestHudSyncState113c } from '../../world/quest-log-state.ts'
import { resolveOverheadBubbleText113c } from '../../../common/chat/chat-113c.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import {
  VIEWPORT_800x600,
  computePanelCameraShift,
  panelDockWidth,
  subTileToScreen,
} from '../../view/viewport-profile.ts'
import type { ClientUnit } from '../../world/client-unit.ts'
import type { HudModelContext, HudTradeCompat } from '../hud-model-context.ts'
import type { ContainerSyncSnapshot, HudWorldSelf } from './sync-shared.ts'
import { hashQuestState, hashWaypointsSet } from './sync-fast-path.ts'
import { syncTradeContainersAndCommit } from './sync-containers.ts'

export function syncSocialTradeAndWorld(
  model: HudModelContext,
  hud: HudManager,
  self: HudWorldSelf,
  containers: ContainerSyncSnapshot,
  partyCount: number,
): void {
  // 5d-2. 1.13c Chat Overlay, Message Log (`M`), and Unit Overhead Speech Bubbles
  model.world.expireChatAndOverhead()
  hud.chatOverlayMessages = model.world.activeChatOverlayEntries
  hud.messageLogEntries = model.world.messageLogEntries
  hud.worldPanels.messageLogEntries = model.world.messageLogEntries
  // D2Client.dll [0x6FBC9854] (S2C 0x01 GameFlags): read by merc filter 0x6FB3C766,
  // hireling screen 0x6FAEAEE0, and SelectSkill10..16 (0x6FAEAB70..0x6FAEA9F0).
  hud.worldPanels.gameExpansion = model.world.expansion
  hud.hotkeys.gameExpansion = model.world.expansion !== false
  hud.isMultiplayerGame113c =
    model.world.gameType !== undefined ? model.world.gameType !== 0 : partyCount > 1
  const bubbleLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  // Keep ClientWorld.lang aligned with HUD language for CJK voice subtitles (D2Client.dll 0x6FB2C270).
  model.world.lang = bubbleLang
  const bothPanelsOpen = hud.leftPanel !== 'none' && hud.rightPanel !== 'none'
  const overheadBubbles: Array<{
    readonly unitType: string
    readonly unitId: number
    readonly unitKey: string
    readonly screenX: number
    readonly screenY: number
    readonly text: string
    readonly color?: number | undefined
  }> = []
  const trackedOverheadUnits: ReadonlySet<ClientUnit> | undefined = model.world.overheadUnits
  // D2Client.dll 0x6FB2DB0F..0x6FB2DB10 & 0x6FB2DC6F..0x6FB2DC70: skip overhead bubbles when both panels are open (side == 3).
  if (!bothPanelsOpen && (trackedOverheadUnits === undefined || trackedOverheadUnits.size > 0)) {
    const bubblePred = model.predictor
    const bpX = bubblePred ? (typeof bubblePred.x === 'number' ? bubblePred.x : bubblePred.getSnapshot().x) : 0
    const bpY = bubblePred ? (typeof bubblePred.x === 'number' ? bubblePred.y : bubblePred.getSnapshot().y) : 0
    const selfUnitForBubbles =
      model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
    const camSubXForBubbles =
      bpX !== 0 || bpY !== 0
        ? bpX
        : model.world.self.x !== 0 || model.world.self.y !== 0
          ? model.world.self.x
          : (selfUnitForBubbles?.x ?? 0)
    const camSubYForBubbles =
      bpX !== 0 || bpY !== 0
        ? bpY
        : model.world.self.x !== 0 || model.world.self.y !== 0
          ? model.world.self.y
          : (selfUnitForBubbles?.y ?? 0)
    const bubbleProfile = hud.viewportProfile ?? VIEWPORT_800x600
    const bubblePanelShiftX = computePanelCameraShift(
      hud.leftPanel !== 'none',
      hud.rightPanel !== 'none',
      panelDockWidth(bubbleProfile),
    )
    const overheadIter = trackedOverheadUnits ?? model.world.units.values()
    for (const unit of overheadIter) {
      if (unit.overheadText && unit.overheadText.length > 0 && !unit.dead) {
        const resolvedText = resolveOverheadBubbleText113c(
          unit.overheadText,
          unit.unitType,
          bubbleLang,
        )
        if (!resolvedText) continue
        const screenPos = subTileToScreen(
          unit.x,
          unit.y,
          camSubXForBubbles,
          camSubYForBubbles,
          bubbleProfile,
          bubblePanelShiftX,
        )
        // D2Client.dll 0x6FB2DC4C (-30 = -0x1E for players) & 0x6FB2DAEC (-10 = -0x0A for monsters/objects).
        const yOffset = unit.unitType === 'player' ? -30 : -10
        overheadBubbles.push({
          unitType: unit.unitType,
          unitId: unit.id,
          unitKey: `${unit.unitType}:${unit.id}`,
          screenX: screenPos.x,
          screenY: screenPos.y + yOffset,
          text: resolvedText,
          ...(unit.overheadColor !== undefined ? { color: unit.overheadColor } : {}),
        })
      }
    }
  }
  hud.overheadSpeechBubbles = overheadBubbles
  {
    // D2Client.dll 0x6FB2C8F0: S2C 0x27 object menu==3 banner ([0x6FBC3A60]).
    const banner = model.world.standaloneObjectBanner
    hud.standaloneObjectBanner = banner
      ? { seq: banner.seq, text: hud.lang === 'ENG' ? banner.textEn : banner.textZh }
      : null
  }

  // 5e. Player-to-player Trade state
  syncTradeContainersAndCommit(model, hud, self, containers)
  // D2Client.dll 0x6FB09830: poll 30-second (`0x7530` ms) trade-cancel timeout while tradeState === 7.
  if (model.world.pollTradeCancelTimeout113c?.(Date.now())) {
    model.emitCommand?.({ type: 'LeaveGame' })
  }
  const selfTradeItems = model.cachedSelfTradeItems
  const partnerTradeItems = model.cachedPartnerTradeItems
  const worldTrade = model.world.trade as HudTradeCompat
  const selfGold = Number(worldTrade.selfGold ?? worldTrade.myGold ?? 0) || 0
  const partnerGold = Number(model.world.trade.partnerGold ?? 0) || 0
  const selfAccepted = Boolean(worldTrade.selfAccepted ?? worldTrade.myAccepted)
  const partnerAccepted = Boolean(model.world.trade.partnerAccepted)
  const pendingModal = model.world.trade.pendingModal ?? null
  const tradeState = {
    ...model.world.trade,
    pendingModal,
    selfName: model.world.self.name || 'Player',
    selfGold,
    myGold: selfGold,
    partnerGold,
    selfAccepted,
    myAccepted: selfAccepted,
    partnerAccepted,
    selfItems: selfTradeItems,
    myItems: selfTradeItems,
    partnerItems: partnerTradeItems,
  }
  hud.trade = tradeState
  hud.worldPanels.trade = tradeState
  const tradeUiOpen = Boolean(model.world.trade.active || pendingModal)
  const tradeSessionActive = Boolean(model.world.trade.active)
  if (tradeSessionActive) {
    hud.leftPanel = 'trade'
    hud.worldPanels.activePanel = 'trade'
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
  } else if (pendingModal) {
    hud.leftPanel = 'trade'
    hud.worldPanels.activePanel = 'trade'
  } else if (model.prevTradeActive && (hud.leftPanel as string) === 'trade') {
    hud.leftPanel = 'none'
    hud.worldPanels.activePanel = 'none'
    if (model.prevTradeSessionActive) {
      // D2Client.dll 0x6FB09740 (0x6FB097AC..0x6FB097C3): when a trade completes (`bCompleted = 1`,
      // S2C 0x77 0x0D) while local player is alive (`mode != 0x11`), call SetUIState(0x01, 2, 0) to
      // open Inventory so received items are immediately visible; cancelled trades close Inventory.
      const selfUnitForTrade =
        model.world.selfId !== 0 ? model.world.getUnit('player', model.world.selfId) : undefined
      const playerAliveForTrade = !model.world.isSelfDead && selfUnitForTrade?.mode !== 17
      if (model.world.trade.lastCloseResult === 1 && playerAliveForTrade) {
        hud.rightPanel = 'inv'
        hud.inventory.visible = true
      } else {
        hud.rightPanel = 'none'
        hud.inventory.visible = false
      }
      if (hud.goldDialog?.mode === 2) {
        hud.goldDialog = null
      }
    }
    // D2Client.dll 0x6FB097C8..0x6FB097DB: close Chat Input UI 0x05 when open on trade close.
    if (hud.chatInputOpen) {
      hud.chatInputOpen = false
      hud.chatInputText = ''
      hud.onCloseChatInput?.()
    }
  }
  model.prevTradeActive = tradeUiOpen
  model.prevTradeSessionActive = tradeSessionActive

  // 6. Area, Waypoints & Quests
  if (model.world.areaId > 0) {
    hud.worldPanels.setCurrentLevel(model.world.areaId)
    if (model.prevAct !== model.world.act) {
      if (model.prevAct === -1) {
        hud.resetVitalSmoothers?.()
      }
      hud.worldPanels.selectedActTab = model.resolveActTabForArea(model.world.areaId, model.world.act)
      model.prevAct = model.world.act
    }
  }
  const waypointsHash = hashWaypointsSet(model.world.waypoints)
  if (
    model.lastSyncedWaypointsHudRef !== hud ||
    model.lastSyncedWaypointsHash !== waypointsHash ||
    hud.worldPanels.waypointUnlockedOverrides.size === 0
  ) {
    hud.worldPanels.setUnlockedWaypoints([...model.world.waypoints])
    model.lastSyncedWaypointsHudRef = hud
    model.lastSyncedWaypointsHash = waypointsHash
  }
  if (model.world.waypointMenuSeq !== model.handledWaypointMenuSeq) {
    model.handledWaypointMenuSeq = model.world.waypointMenuSeq
    if (model.world.waypointOpen && model.world.waypointUnitId !== null) {
      model.activeWaypointUnitId = model.world.waypointUnitId
      model.waypointPacketSent = false
      hud.worldPanels.selectedActTab = model.resolveActTabForArea(model.world.areaId, model.world.act)
      if (model.world.areaId > 0) {
        hud.worldPanels.setCurrentLevel(model.world.areaId)
      }
      if (hud.leftPanel !== 'waypoint') {
        hud.openLeftPanel('waypoint')
      }
    }
  } else if (model.activeWaypointUnitId !== null && !model.world.waypointOpen) {
    // `ClientWorld` dropped the waypoint menu (e.g. the player walked into another level with the
    // UI open). 1.13c closes the waypoint UI through `0x6fb5a380` on every path: unless 0x49 was
    // already sent (`0x6fbacdd5`), it sends `0x49 { [0x6fbacdcd] waypoint, level 0 }` — the stored
    // GUID survives level changes. Closing silently left D2Game's waypoint interact info set
    // (`SUNIT_SetInteractInfo` in the waypoint operate fn), so `PLAYER_IsBusy` kept refusing every
    // ground pick-up (0x16) and object operate (0x13) while walking still worked (#920).
    model.closeWaypoint()
  }
  const selReq = model.world.questLog.selectRequest
  let fallbackSelectAct: number | null = null
  if (selReq && selReq.seq !== model.handledQuestSelectSeq) {
    model.handledQuestSelectSeq = selReq.seq
    if (hud.worldPanels.selectedActTab - 1 === selReq.act) {
      if (selReq.local >= 0) {
        hud.worldPanels.selectedQuestIdx = selReq.local
      } else {
        // `0x6facda90` icon-animation-flag fallback (second half): the `S2C 0x52` reply after
        // `RequestQuestData` consumes the highlights and returns -1, which would clobber the
        // default selection made when the panel opened. Defer to after the status refresh and
        // re-select the act's first started, unfinished quest.
        fallbackSelectAct = selReq.act
      }
    }
  }
  const questStateHash = hashQuestState(model.world)
  if (
    model.lastSyncedQuestHudRef !== hud ||
    model.lastSyncedQuestStateHash !== questStateHash ||
    !hud.worldPanels.hasServerQuestState ||
    hud.worldPanels.questStatuses.size === 0 ||
    fallbackSelectAct !== null
  ) {
    hud.worldPanels.applyServerQuestState({
      quests: model.world.quests,
      gameQuests: model.world.gameQuests,
      questStatusBytes: model.world.questStatusBytes,
      denMonstersRemaining: model.world.denMonstersRemaining,
      questBarbsRemaining: model.world.questBarbsRemaining,
      tombOffset: model.world.questLog.tombOffset,
    })
    model.lastSyncedQuestHudRef = hud
    model.lastSyncedQuestStateHash = questStateHash
  }
  if (fallbackSelectAct !== null && hud.worldPanels.selectedActTab - 1 === fallbackSelectAct) {
    // D2Client.dll 0x6FACDBFC..0x6FACDC7F: animFlag/displayState==0 wins first, then remembered slot, then first active quest.
    const priority = model.world.questLog.findPriorityQuestSlot(
      fallbackSelectAct,
      model.world.quests,
      model.world.gameQuests,
      model.world.gameType !== 0,
    )
    hud.worldPanels.selectedQuestIdx =
      priority >= 0
        ? priority
        : model.world.questLog.resolveTabDefaultSelection(
            fallbackSelectAct,
            model.firstActiveQuestIndex(fallbackSelectAct),
          )
  }
  if (
    model.world.questLog.cairnStoneOrder !== null &&
    hud.worldPanels.cairnStoneOrder !== model.world.questLog.cairnStoneOrder
  ) {
    hud.worldPanels.cairnStoneOrder = model.world.questLog.cairnStoneOrder
    hud.worldPanels.barkscrollAnimFrame = 0
    hud.worldPanels.barkscrollLastTickMs = null
  }
  const diabloDeathId = model.world.questLog.diabloDeathUnitId
  const diabloUnit = diabloDeathId !== -1 ? model.world.getUnit('monster', diabloDeathId) : undefined
  const diabloMode =
    diabloUnit !== undefined && (diabloUnit.flags & 0x200000) === 0 ? diabloUnit.mode : null
  const nextEndgame = buildEndgameQuestHudSyncState113c(model.world.questLog, diabloMode)
  const prevEndgame = hud.endgameQuestState113c
  if (
    prevEndgame !== undefined &&
    (prevEndgame.countdownDeadlineSec !== nextEndgame.countdownDeadlineSec ||
      prevEndgame.countdownSec !== nextEndgame.countdownSec ||
      prevEndgame.classicEndgameCompleted !== nextEndgame.classicEndgameCompleted ||
      prevEndgame.classicEndgameTitleFlag !== nextEndgame.classicEndgameTitleFlag ||
      prevEndgame.classicEndgameTitleBits !== nextEndgame.classicEndgameTitleBits ||
      prevEndgame.expansionDiabloCompleted !== nextEndgame.expansionDiabloCompleted ||
      prevEndgame.baalQuestCompletedFlag !== nextEndgame.baalQuestCompletedFlag ||
      prevEndgame.diabloDeathUnitId !== nextEndgame.diabloDeathUnitId ||
      prevEndgame.diabloStillDying !== nextEndgame.diabloStillDying)
  ) {
    hud.syncEndgameQuestState113c?.(nextEndgame)
  }
}
