/**
 * `HudManager` dock/panel coordination, D2Client.dll 1.13c UI policy gates,
 * escape menu actions, wheel dispatch, and cancelable-panel close orchestration.
 */

import { decideUiOpen113c, UI_113C, type UiOpenPreCheckContext } from '../../../common/ui/ui-policy-113c.ts'
import { matchesKeyBinding } from '../../settings/key-bindings.ts'
import type { LeftPanelType } from '../hud-context.ts'
import {
  ESCAPE_MENU_ACTIONS,
  enterEscapeMenuScreen,
  handleEscapeSubmenuMouseDown,
  handleEscapeSubmenuWheel,
  hitTestEscapeMenu,
  moveEscapeSubmenuSelection,
  navigateEscapeMenuBack,
  type EscapeMenuAction,
  type EscapeMenuRowIndex,
  type EscapeMenuSettingsPatch,
  type EscapeMenuSettingsSnapshot,
} from '../world-panels.ts'
import type { HudHostContext } from './hud-host-context.ts'

/**
 * Web left-dock panels -> D2Client.dll UI ids (see ui-policy-113c.ts).
 * `recipescroll` participates as UI `0x25` (`D2Client.dll 0x6FB47A70` column `+0x94`).
 */
const LEFT_PANEL_UI_113C: Partial<Record<Exclude<LeftPanelType, 'none'>, number>> = {
  char: UI_113C.character,
  quest: UI_113C.questLog,
  waypoint: UI_113C.waypoint,
  stash: UI_113C.stash,
  cube: UI_113C.cube,
  vendor: UI_113C.npcShop,
  trade: UI_113C.trade,
  party: UI_113C.party,
  msg: UI_113C.messageLog,
  merc: UI_113C.hireling,
  recipescroll: UI_113C.recipeScroll,
  imbue: UI_113C.anvil,
  add_sockets: UI_113C.anvil,
  personalize: UI_113C.anvil,
  orifice: UI_113C.anvil,
}

/**
 * `D2Client.dll 0x6FB727D0..0x6FB727F8` (`SetUIState`):
 * In Classic (`!expansion`), UIs `0x23` (merc portrait icon), `0x24` (`MERCINV`), and `0x25` (`recipescroll`)
 * are unconditionally blocked and return `0`.
 */
export function isUiBlockedInClassic113c(uiId: number, expansion: boolean): boolean {
  if (expansion) return false
  return uiId === 0x23 || uiId === 0x24 || uiId === 0x25
}

/**
 * `D2Client.dll 0x6FB71590..0x6FB715BE` (`LoadingsScreen`):
 * Non-English locales (`langCode !== 0`) select `DATA\LOCAL\UI\LoadingScreen`,
 * while English (`langCode === 0`) selects `DATA\GLOBAL\UI\Loading\Loadingscreen`.
 */
export function resolveLoadingScreenPath113c(langCode: number): string {
  return langCode !== 0 ? 'DATA\\LOCAL\\UI\\LoadingScreen' : 'DATA\\GLOBAL\\UI\\Loading\\Loadingscreen'
}

/** Left windows that carry the inventory grid as their right half. */
const COMPOSITE_INVENTORY_LEFT_PANELS: ReadonlySet<string> = new Set([
  'stash',
  'cube',
  'vendor',
  'trade',
  'imbue',
  'add_sockets',
  'personalize',
  'orifice',
])

/** Sync D2Client.dll 0x6FB13880 (left panel) & 0x6FB137B0 (right panel) state into ControlBarHud. */
export function syncHudControlBarPanels(host: HudHostContext): void {
  // D2Client.dll 0x6FB13880 (`IsLeftSideBlockingMiniPanel`): includes UI 0x03 (`hotkeys.openPopup !== null`, 0x6FB138D6)
  // and EXCLUDES UI 0x0E (anvil/use-item: `imbue`/`add_sockets`/`personalize`/`orifice`), `hire`, and UI 0x25 (`recipescroll`).
  const isUseItemAnvil =
    host._leftPanel === 'imbue' ||
    host._leftPanel === 'add_sockets' ||
    host._leftPanel === 'personalize' ||
    host._leftPanel === 'orifice'
  host.controlBar.leftPanelOpen =
    (host._leftPanel !== 'none' &&
      host._leftPanel !== 'hire' &&
      host._leftPanel !== 'recipescroll' &&
      !isUseItemAnvil) ||
    host.hotkeys.openPopup !== null
  // D2Client.dll 0x6FB137B0: includes UI 0x03 (skill speedbar, 0x6FB137F8) and expanded multi-row belt (0x6FB13807..0x6FB1382D).
  host.controlBar.rightPanelOpen =
    host._rightPanel !== 'none' ||
    host._leftPanel === 'msg' ||
    COMPOSITE_INVENTORY_LEFT_PANELS.has(host._leftPanel) ||
    host.hotkeys.openPopup !== null ||
    (host.belt.isExpanded && host.belt.maxRows > 1)
}

/**
 * `D2Client.dll 0x6FB0C3D0..0x6FB0C5A1`: cycles `[0x6FBCC284]` (`portraitDisplayMode113c`):
 * - Multiplayer (`[0x6FBCC394] != 0`): `0` (all) -> `1` (merc/summons only) -> `2` (all hidden) -> `0`
 * - Single-player (`[0x6FBCC394] == 0`): `0` (all) -> `2` (all hidden) -> `0`
 * Synchronizes `UI[0x23]` (`[0x6FBAAE0C]`, `portraitUiOpen113c`) through expansion/policy gates.
 */
export function toggleHudPartyPortraits(host: HudHostContext, isMultiplayer?: boolean): boolean {
  const mp = isMultiplayer ?? host.isMultiplayerGame113c
  const cur = host.portraitDisplayMode113c
  if (cur === 0) {
    if (mp) {
      host.portraitDisplayMode113c = 1
      if (host.worldPanels.gameExpansion !== false) {
        const decision = decideUiOpen113c(
          host.getOpenUiIds113c(),
          UI_113C.portraitStrip,
          host.getUiOpenContext113c(),
        )
        host.applyUiPolicyCloses113c(decision.close, true)
        if (decision.cancelNpc) host.dismissNpcMenu()
        if (decision.allowed) host.portraitUiOpen113c = true
      }
    } else {
      host.portraitDisplayMode113c = 2
      host.portraitUiOpen113c = false
    }
  } else if (cur === 1) {
    if (mp) {
      host.portraitDisplayMode113c = 2
      host.portraitUiOpen113c = false
    } else {
      host.portraitDisplayMode113c = 0
      if (host.worldPanels.gameExpansion !== false) {
        host.portraitUiOpen113c = true
      }
    }
  } else {
    host.portraitDisplayMode113c = 0
    if (host.worldPanels.gameExpansion !== false) {
      const decision = decideUiOpen113c(
        host.getOpenUiIds113c(),
        UI_113C.portraitStrip,
        host.getUiOpenContext113c(),
      )
      host.applyUiPolicyCloses113c(decision.close, true)
      if (decision.cancelNpc) host.dismissNpcMenu()
      if (decision.allowed) host.portraitUiOpen113c = true
    }
  }
  host.syncPublishedState()
  return host.showPartyPortraits
}

export function toggleHudHelpOverlay(host: HudHostContext): boolean {
  if (host.isSelfDeadUiLocked113c()) return host.helpOverlayOpen
  if (host.helpOverlayOpen) {
    host.armUiReopenGuard113c()
    host.helpOverlayOpen = false
    host.syncPublishedState()
    return false
  }
  const decision = decideUiOpen113c(host.getOpenUiIds113c(), UI_113C.help, host.getUiOpenContext113c())
  host.applyUiPolicyCloses113c(decision.close, true)
  if (decision.cancelNpc) host.dismissNpcMenu()
  if (!decision.allowed) {
    host.syncPublishedState()
    return false
  }
  host.armUiReopenGuard113c()
  host.helpOverlayOpen = true
  host.syncPublishedState()
  return true
}

export function handleHudClick(
  host: HudHostContext,
  logicalX: number,
  logicalY: number,
  button = 0,
  modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
): void {
  const clientPt = host.logicalToClient(logicalX, logicalY)
  const fakeEvent = {
    button,
    clientX: clientPt.x,
    clientY: clientPt.y,
    _logicalX: logicalX,
    _logicalY: logicalY,
    shiftKey: Boolean(modifiers?.shiftKey),
    ctrlKey: Boolean(modifiers?.ctrlKey),
    altKey: Boolean(modifiers?.altKey),
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as MouseEvent
  // Press only — the release arrives separately via the window `mouseup` listener
  // (`handleHudMouseUp`), which carries the real release coordinates so buttons
  // latched here fire only when released back inside their rect.
  host.handleHudMouseDown(fakeEvent)
}

/**
 * Release any server-backed left panel (`stash`, `cube`, `vendor`, `waypoint`, etc.) that is
 * being replaced by `incoming` so `D2Game` clears `pPlayer->bInteract` (`+0x6C`).
 */
export function releaseReplacedHudServerPanel113c(host: HudHostContext, incoming: Exclude<LeftPanelType, 'none'>): void {
  const prev = host.leftPanel
  if (prev !== 'none' && prev !== incoming) {
    host.leftPanel = 'none'
    host.worldPanels.activePanel = 'none'
    host.leaveLeftPanel(prev)
  }
}

/** Server opened a store (`ClientWorld.npcInteraction.window`): show the vendor panel with the inventory. */
export function showHudVendorPanel(host: HudHostContext): void {
  if (!host.worldPanels.activeVendorDescriptor) {
    throw new Error('HudManager.showVendorPanel: no store set (WorldPanelsHud.setVendorShop)')
  }
  host.releaseReplacedServerPanel113c('vendor')
  host.worldPanels.npcMenu = null
  host.leftPanel = 'vendor'
  host.charSheet.visible = false
  if (host.rightPanel !== 'inv') host.setRightPanelRaw('inv')
  host.syncPublishedState()
}

/** Server opened the stash (S2C 0x77 action 0x10): show the stash panel with the inventory. */
export function showHudStashPanel(host: HudHostContext): void {
  host.releaseReplacedServerPanel113c('stash')
  host.leftPanel = 'stash'
  host.worldPanels.activePanel = 'stash'
  host.charSheet.visible = false
  if (host.rightPanel !== 'inv') host.setRightPanelRaw('inv')
  host.syncPublishedState()
}

/**
 * Server opened the Horadric Cube (S2C 0x77 action 0x15, `D2Client.dll` `0x6FB48070`):
 * Enforces the three 1.13c guards before setting UI 0x1A open:
 * (1) Active NPC speech (`0x6FBC3A68`) blocks opening;
 * (2) Policy column `+0x68` (UI 0x1A) refuses when blocking panels (npcMenu/vendor/anvil/trade/stash/cube) are open
 *     and closes compatible panels without forcibly canceling blocking server panels;
 * (3) Refuses when the local player is dead (`0x6FB55440`).
 */
export function showHudCubePanel(host: HudHostContext): boolean {
  if (host.worldPanels.npcSpeech) return false
  if (host.isDead) return false
  const decision = decideUiOpen113c(host.getOpenUiIds113c(), UI_113C.cube, host.getUiOpenContext113c())
  // 0x6FB71A80 in-order walk: closes/cancels preceding a refusal are still applied.
  host.applyUiPolicyCloses113c(decision.close, true)
  if (decision.cancelNpc) host.dismissNpcMenu()
  if (!decision.allowed) {
    host.syncPublishedState()
    return false
  }
  host.leftPanel = 'cube'
  host.worldPanels.activePanel = 'cube'
  host.charSheet.visible = false
  if (host.rightPanel !== 'inv') host.setRightPanelRaw('inv')
  host.syncPublishedState()
  return true
}

/**
 * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`):
 * Atomically validates Expansion (`[0x6FBC9854] != 0`), `!npcSpeech` (`[0x6FBC3A68] == 0`), alive state,
 * and UI policy column `0x25` (`0x6FB8D538`) BEFORE mutating `leftPanel` or `worldPanels.activePanel`.
 */
export function openHudRecipeScroll113c(host: HudHostContext, text?: string, color?: number): boolean {
  if (!host.worldPanels.prepareRecipeScrollText(text, color)) return false
  if (host.isSelfDeadUiLocked113c()) return false
  const decision = decideUiOpen113c(
    host.getOpenUiIds113c(),
    UI_113C.recipeScroll,
    host.getUiOpenContext113c(),
  )
  host.applyUiPolicyCloses113c(decision.close, true)
  if (decision.cancelNpc) host.dismissNpcMenu()
  if (!decision.allowed) {
    host.syncPublishedState()
    return false
  }
  host.leftPanel = 'recipescroll'
  host.worldPanels.activePanel = 'recipescroll'
  host.charSheet.visible = false
  host.syncPublishedState()
  return true
}

/** World state closed `kind` (already noted by `ClientWorld`): hide it without sending anything. */
export function hideHudLeftPanelFromWorld(
  host: HudHostContext,
  kind: 'vendor' | 'stash' | 'cube' | 'orifice' | 'waypoint' | 'hire' | 'imbue' | 'add_sockets' | 'personalize',
): void {
  if (host.leftPanel !== kind) return
  host.leftPanel = 'none'
  host.worldPanels.activePanel = 'none'
  if (kind === 'vendor') {
    host.worldPanels.vendorTradeState = 'idle'
    host.worldPanels.releaseMomentaryVendorButton()
  }
  if (kind === 'orifice') {
    if (host.worldPanels.questRewardItem) {
      if (!host.inventory.cursorItem) {
        host.inventory.cursorItem = host.worldPanels.questRewardItem
      } else {
        host.inventory.autoPlaceInGrid(host.worldPanels.questRewardItem)
      }
      host.worldPanels.questRewardItem = null
    }
    host.worldPanels.hoveredQuestRewardItem = null
    host.worldPanels.activeNpcId = null
  }
  if ((host.goldDialog?.mode === 3 || host.goldDialog?.mode === 4) && kind === 'stash') {
    host.goldDialog = null
  }
  if (host.rightPanel === 'inv' && !host.tradeHallMode && kind !== 'waypoint') {
    host.rightPanel = 'none'
    host.inventory.visible = false
  }
  host.syncPublishedState()
}

/** Dismiss the NPC menu and speech dialog, ending the interaction (`0x30 NpcCancel`). */
export function dismissHudNpcMenu(host: HudHostContext): void {
  const menu = host.worldPanels.npcMenu
  const speech = host.worldPanels.npcSpeech
  if (!menu && !speech) return
  // D2Client.dll 0x6FB6E2E0: closing NPC menu / speech arms the 100ms reopen guard.
  host.armUiReopenGuard113c()
  const npcId =
    menu?.npcId ??
    menu?.npcUnitId ??
    speech?.npcUnitId ??
    speech?.npcId ??
    host.worldPanels.activeNpcId ??
    null
  host.worldPanels.closeNpcSpeech()
  host.worldPanels.npcMenu = null
  host.worldPanels.npcSpeech = null
  if (npcId !== null && npcId > 0) {
    host._commandSink?.closeNpc(npcId)
  }
  host.syncPublishedState()
}

/** Leaving the vendor / stash / cube panel tells the server (`0x30` / `0x4F 0x12` / `0x4F 0x17`); other panels are local. */
export function leaveHudLeftPanel(host: HudHostContext, prev?: LeftPanelType): void {
  const target = prev ?? (host.leftPanel !== 'none' ? host.leftPanel : host.worldPanels.activePanel)
  // The panel is closing through another path (hotkey / ESC): a close `X` that is
  // still held down must not fire on the eventual mouse-up.
  host.worldPanels.cancelCloseButton()
  if (target === 'quest') {
    // D2Client.dll 0x6FACED42 (`[0x6FBD3399]`): record Quest Log close timestamp for 250ms (`0xFA`) reopen debounce.
    host.questLogClosedAtMs = performance.now()
  } else if (target === 'vendor') {
    const npcId = host.worldPanels.vendorNpcId
    host.worldPanels.clearVendorShop()
    if (npcId !== null) host.requireSink('closeVendor').closeNpc(npcId)
  } else if (target === 'stash') {
    if (host.goldDialog && host.goldDialog.mode !== 0) host.goldDialog = null
    host._commandSink?.closeStash()
  } else if (target === 'cube') {
    host._commandSink?.closeCube?.()
  } else if (target === 'waypoint') {
    host._commandSink?.closeWaypoint?.()
  } else if (
    target === 'hire' ||
    target === 'imbue' ||
    target === 'add_sockets' ||
    target === 'personalize' ||
    target === 'orifice'
  ) {
    if (
      target === 'imbue' ||
      target === 'add_sockets' ||
      target === 'personalize' ||
      target === 'orifice'
    ) {
      if (host.worldPanels.questRewardItem) {
        if (!host.inventory.cursorItem) {
          host.inventory.cursorItem = host.worldPanels.questRewardItem
        } else {
          host.inventory.autoPlaceInGrid(host.worldPanels.questRewardItem)
        }
        host.worldPanels.questRewardItem = null
      }
      host.worldPanels.hoveredQuestRewardItem = null
    }
    if (host._commandSink?.closeActiveNpcPanel) {
      host._commandSink.closeActiveNpcPanel()
    } else {
      host.worldPanels.onCloseNpc?.()
    }
  } else if (target === 'trade' && (host.trade?.active || host.trade?.pendingModal)) {
    if (typeof host.worldPanels.onTradeButtonClick === 'function') {
      host.worldPanels.onTradeButtonClick(2, 0)
    } else if (host._commandSink?.clickButton) {
      host._commandSink.clickButton(2, 0)
    } else {
      host.worldPanels.onTradeAction?.(2)
    }
  }
}

/** Consume endgame countdown & Diablo/Baal victory flags (`D2Client.dll 0x6FACE160` / `0x6FB02420` / `0x6FB02600`). */
export function syncHudEndgameQuestState113c(
  host: HudHostContext,
  state: {
    readonly countdownDeadlineSec: number
    readonly countdownSec: number
    readonly classicEndgameCompleted: boolean
    readonly classicEndgameTitleFlag: boolean
    readonly classicEndgameTitleBits: number
    readonly expansionDiabloCompleted: boolean
    readonly baalQuestCompletedFlag: boolean
    readonly diabloDeathUnitId?: number | undefined
    readonly diabloStillDying?: boolean | undefined
  },
): void {
  host.endgameQuestState113c = {
    countdownDeadlineSec: state.countdownDeadlineSec,
    countdownSec: state.countdownSec,
    classicEndgameCompleted: state.classicEndgameCompleted,
    classicEndgameTitleFlag: state.classicEndgameTitleFlag,
    classicEndgameTitleBits: state.classicEndgameTitleBits,
    expansionDiabloCompleted: state.expansionDiabloCompleted,
    baalQuestCompletedFlag: state.baalQuestCompletedFlag,
    diabloDeathUnitId: state.diabloDeathUnitId ?? -1,
    diabloStillDying: state.diabloStillDying ?? false,
  }
  host.syncPublishedState()
}

/**
 * Toggle a Left-Half Panel (`char`, `quest`, `waypoint`, `stash`, `cube`, `vendor`, `merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`, `barkscroll`, `recipescroll`).
 * Strictly follows D2Client.dll mutual exclusion on the Left Dock (`0..400`).
 */
export function toggleHudLeftPanel(host: HudHostContext, kind: Exclude<LeftPanelType, 'none'>, nowMs: number = performance.now()): void {
  if (host.isSelfDeadUiLocked113c()) return
  const prev = host.leftPanel
  if (prev === kind) {
    host.armUiReopenGuard113c(nowMs)
    host.leftPanel = 'none'
    host.worldPanels.activePanel = 'none'
    host.charSheet.visible = false
    host.worldPanels.vendorTradeState = 'idle'
    host.worldPanels.releaseMomentaryVendorButton()
    host.leaveLeftPanel(prev)
    if (prev === 'quest') {
      host.questLogClosedAtMs = nowMs
    }
  } else {
    // D2Client.dll 0x6FACE940..0x6FACEAAD (Quest Log open):
    // - Refuses while scrolling NPC speech (`[0x6FBC3A68] != 0`) is active.
    // - Enforces 250ms (`0xFA`) close-to-reopen cooldown against `[0x6FBD3399]` unless opening from `alertState == 1`.
    if (kind === 'quest') {
      if (host.worldPanels.npcSpeech) return
      const hasPendingAlert = Boolean(host.questAlert?.alertVisible)
      if (!hasPendingAlert && nowMs - host.questLogClosedAtMs < 0xfa) {
        return
      }
    }
    // D2Client.dll 0x6FB727D0..0x6FB727F8 (`SetUIState`): Classic blocks UI 0x23, 0x24 (`merc`), and 0x25 (`recipescroll`).
    const targetUiId = LEFT_PANEL_UI_113C[kind]
    if (targetUiId !== undefined && isUiBlockedInClassic113c(targetUiId, host.worldPanels.gameExpansion !== false)) {
      return
    }
    if (kind === 'vendor' && !host.worldPanels.activeVendorDescriptor) {
      throw new Error('Cannot open vendor panel without an active vendor session')
    }
    // D2Client.dll 0x6FB71A80: UI policy matrix (0x6FB8D538) decides whether `kind` may open and
    // which open UIs close first. Left-dock UIs being replaced are handled by the replacement below.
    const newUi = LEFT_PANEL_UI_113C[kind]
    if (newUi !== undefined) {
      const decision = decideUiOpen113c(host.getOpenUiIds113c(), newUi, host.getUiOpenContext113c(nowMs))
      host.applyUiPolicyCloses113c(decision.close, false)
      if (decision.cancelNpc) host.dismissNpcMenu()
      if (!decision.allowed) {
        host.syncPublishedState()
        return
      }
    }
    if (
      kind !== 'vendor' &&
      kind !== 'hire' &&
      kind !== 'imbue' &&
      kind !== 'add_sockets' &&
      kind !== 'personalize' &&
      kind !== 'orifice' &&
      (host.worldPanels.npcMenu || host.worldPanels.npcSpeech)
    ) {
      host.dismissNpcMenu()
    }
    host.armUiReopenGuard113c(nowMs)
    host.leftPanel = kind
    host.worldPanels.activePanel = kind === 'char' ? 'none' : kind
    if (prev !== 'none') host.leaveLeftPanel(prev)
    if (kind === 'quest') {
      // D2Client.dll 0x6FACEA9B -> 0x6FACDCC0/0x6FACCCD0: clamp initial Quest Log act tab via quest bits 7/15/23/26.
      host.worldPanels.selectedActTab = host.worldPanels.clampQuestActTab113c(host.worldPanels.selectedActTab)
    }
    if (kind === 'merc') {
      // D2Client.dll 0x6FB0CAB0..0x6FB0CAE7: opening Mercenary Inventory dismisses the tutorial popup & persists PopupHireling = 1.
      host.dismissHirelingTutorialPopup113c()
    }
    host.charSheet.visible = kind === 'char'
    if (kind === 'msg' && host.rightPanel !== 'none') {
      host.rightPanel = 'none'
      host.inventory.visible = false
      host.skillTree.visible = false
    }
    if (
      (kind === 'stash' ||
        kind === 'cube' ||
        kind === 'vendor' ||
        kind === 'trade' ||
        kind === 'imbue' ||
        kind === 'add_sockets' ||
        kind === 'personalize' ||
        kind === 'orifice') &&
      host.rightPanel !== 'inv'
    ) {
      // The trade/stash/cube/shop/anvil windows carry their own inventory half.
      host.setRightPanelRaw('inv')
    }
  }
  host.syncPublishedState()
}

export function setHudLeftPanel(host: HudHostContext, kind: LeftPanelType): void {
  if (kind === 'none') {
    const prev = host.leftPanel
    if (prev !== 'none') {
      host.leftPanel = 'none'
      host.worldPanels.activePanel = 'none'
      host.charSheet.visible = false
      host.leaveLeftPanel(prev)
      host.syncPublishedState()
    }
    return
  }
  if (host.leftPanel !== kind) {
    host.toggleLeftPanel(kind)
  }
}

/**
 * Toggle a Right-Half Panel (`inv` or `skill`).
 * Strictly follows D2Client.dll mutual exclusion on the Right Dock (`400..800`).
 */
export function toggleHudRightPanel(host: HudHostContext, kind: 'inv' | 'skill'): void {
  if (host.isSelfDeadUiLocked113c()) return
  // While a composite trade/stash/cube/shop/anvil window is open its inventory half is not the
  // inventory UI (1): pressing I is an *open* request that the policy matrix refuses.
  const composite = COMPOSITE_INVENTORY_LEFT_PANELS.has(host.leftPanel)
  if (host.rightPanel === kind && !composite) {
    host.armUiReopenGuard113c()
    host.rightPanel = 'none'
    host.inventory.visible = false
    host.skillTree.visible = false
  } else {
    const newUi = kind === 'inv' ? UI_113C.inventory : UI_113C.skillTree
    const decision = decideUiOpen113c(host.getOpenUiIds113c(), newUi, host.getUiOpenContext113c())
    host.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) host.dismissNpcMenu()
    if (!decision.allowed) {
      host.syncPublishedState()
      return
    }
    host.armUiReopenGuard113c()
    host.setRightPanelRaw(kind)
  }
  host.syncPublishedState()
}

/**
 * Show Belt (command 22, UI 0x1F) through `SetUIState(0x1F, 2)`:
 * `D2Client.dll 0x6FAEB300..0x6FAEB32A` verifies an `ITYPE_BELT` (`0x13`) item is equipped in
 * `bodyLoc=8` (`D2Common.#11139` + `D2Common.#10744`) BEFORE evaluating UI policy column `0x1F`
 * or toggling `UI[0x1F]`.
 */
export function toggleHudBeltPopup113c(host: HudHostContext): void {
  if (!host.belt.hasEquippedBelt()) return
  if (host.isSelfDeadUiLocked113c()) return
  if (host.belt.lockedOpen) {
    host.armUiReopenGuard113c()
    host.belt.lockedOpen = false
  } else {
    const decision = decideUiOpen113c(host.getOpenUiIds113c(), UI_113C.belt, host.getUiOpenContext113c())
    host.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) host.dismissNpcMenu()
    if (decision.allowed) {
      host.armUiReopenGuard113c()
      host.belt.lockedOpen = true
    }
  }
  host.syncControlBarPanels()
  host.syncPublishedState()
}

/** Skill Speed Bar (command 13, UI 3) through `SetUIState(3, 2)` with the UI policy on open. */
export function toggleHudSkillSpeedBar113c(host: HudHostContext, side: 'left' | 'right' = 'right'): void {
  if (host.isSelfDeadUiLocked113c()) return
  if (host.hotkeys.openPopup) {
    host.armUiReopenGuard113c()
    host.hotkeys.openPopup = null
  } else {
    const decision = decideUiOpen113c(
      host.getOpenUiIds113c(),
      UI_113C.skillSpeedBar,
      host.getUiOpenContext113c(),
    )
    host.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) host.dismissNpcMenu()
    if (decision.allowed) {
      host.armUiReopenGuard113c()
      host.hotkeys.openPopup = side
    }
  }
  host.syncControlBarPanels()
  host.syncPublishedState()
}

/** Shows a right-dock panel without consulting the UI policy (composite windows, internal flows). */
export function setHudRightPanelRaw(host: HudHostContext, kind: 'inv' | 'skill'): void {
  if (host.leftPanel === 'msg') {
    host.leftPanel = 'none'
    host.worldPanels.activePanel = 'none'
  }
  host.rightPanel = kind
  host.inventory.visible = kind === 'inv'
  host.skillTree.visible = kind === 'skill'
}

/** Build live `D2Client.dll 0x6FB71AC6..0x6FB71B8B` pre-matrix UI open gate context. */
export function getHudUiOpenContext113c(host: HudHostContext, nowMs: number = performance.now()): UiOpenPreCheckContext {
  return {
    popupActive: Boolean(
      host.goldDialog ||
        host.trade?.pendingModal === 'wait' ||
        host.trade?.pendingModal === 'request' ||
        host.worldPanels.itemAcceptWaiting,
    ),
    blockedUntilMs: host.uiReopenGuardUntilMs,
    nowMs,
    playerMode: host.selfMode,
    isHardcore: host.isHardcore,
    speechActive: Boolean(host.worldPanels.npcSpeech),
  }
}

/** D2Client.dll UI ids (`0x6FBAAD80` flags) of everything currently open in the web HUD. */
export function getHudOpenUiIds113c(host: HudHostContext): number[] {
  const ids: number[] = []
  const left = host.leftPanel
  if (left !== 'none') {
    const id = LEFT_PANEL_UI_113C[left]
    if (id !== undefined) ids.push(id)
  }
  if (host.rightPanel === 'inv' && !COMPOSITE_INVENTORY_LEFT_PANELS.has(left)) ids.push(UI_113C.inventory)
  if (host.rightPanel === 'skill') ids.push(UI_113C.skillTree)
  if (host.hotkeys.openPopup) ids.push(UI_113C.skillSpeedBar)
  if (host.chatInputOpen) ids.push(UI_113C.chat)
  if (host.automapOpen) ids.push(UI_113C.automap)
  if (host.showGroundLabels) ids.push(UI_113C.showItems)
  if (host.questAlert?.alertVisible) ids.push(UI_113C.questAlert)
  if (host.belt.lockedOpen) ids.push(UI_113C.belt)
  if (host.helpOverlayOpen) ids.push(UI_113C.help)
  if (host.worldPanels.npcMenu) ids.push(UI_113C.npcMenu)
  if (host.worldPanels.escapeMenuOpen) ids.push(UI_113C.gameMenu)
  return ids
}

/**
 * `D2Client.dll 0x6FB71AC6..0x6FB71B8B`: check pre-matrix and conflict-matrix rules for opening
 * `UI_113C.chat` (`0x05`), applying policy-1 closes before returning whether chat may open.
 * Restores `uiReopenGuardUntilMs` when opening is allowed so closing a conflicting panel does
 * not block the immediately following host toggle call.
 */
export function requestHudOpenChatInput113c(host: HudHostContext, nowMs: number = performance.now()): boolean {
  const prevGuard = host.uiReopenGuardUntilMs
  const decision = decideUiOpen113c(
    host.getOpenUiIds113c(),
    UI_113C.chat,
    host.getUiOpenContext113c(nowMs),
  )
  host.applyUiPolicyCloses113c(decision.close, true)
  if (decision.cancelNpc) host.dismissNpcMenu()
  if (!decision.allowed) {
    host.syncPublishedState()
    return false
  }
  host.uiReopenGuardUntilMs = prevGuard
  return true
}

/**
 * Policy 1 (`SetUIState(i, 1)`) for every UI the matrix closes. `closeLeft` is false when the caller
 * is about to replace the left-dock panel itself.
 */
export function applyHudUiPolicyCloses113c(host: HudHostContext, close: readonly number[], closeLeft: boolean): void {
  for (const id of close) {
    if (id === UI_113C.inventory || id === UI_113C.skillTree) {
      host.rightPanel = 'none'
      host.inventory.visible = false
      host.skillTree.visible = false
    } else if (id === UI_113C.skillSpeedBar) {
      host.hotkeys.openPopup = null
    } else if (id === UI_113C.chat) {
      const wasOpen = host.chatInputOpen
      host.chatInputOpen = false
      host.chatInputText = ''
      if (wasOpen) {
        host.onCloseChatInput?.()
      }
    } else if (id === UI_113C.automap) {
      host.automapOpen = false
      host.callbacks.onCloseAutomap?.()
    } else if (id === UI_113C.showItems) {
      host.showGroundLabels = false
    } else if (id === UI_113C.questAlert) {
      host.hideQuestAlert113c()
    } else if (id === UI_113C.belt) {
      host.belt.lockedOpen = false
    } else if (id === UI_113C.help) {
      host.helpOverlayOpen = false
    } else if (id === UI_113C.npcMenu) {
      host.dismissNpcMenu()
    } else if (id === UI_113C.gameMenu) {
      host.escapeMenuOpen = false
    } else if (closeLeft && host.leftPanel !== 'none' && LEFT_PANEL_UI_113C[host.leftPanel] === id) {
      host.setLeftPanel('none')
    }
  }
}

/**
 * Bind external settings & fullscreen callbacks so the in-game Options menu
 * (Sound, Video, Configure Controls) stays synchronized with `ClientSettings` and `Toolbar`.
 */
export function configureHudEscapeMenuSettings(
  host: HudHostContext,
  callbacks: {
    getSettings?: () => Partial<EscapeMenuSettingsSnapshot>
    onUpdateSettings?: (patch: EscapeMenuSettingsPatch) => void
    onToggleFullscreen?: () => void
  },
): void {
  host.worldPanels.getEscapeMenuSettings = callbacks.getSettings ?? null
  host.worldPanels.onUpdateEscapeMenuSettings = (patch) => {
    if (patch.viewport !== undefined) {
      host.setViewportProfile(patch.viewport)
    }
    callbacks.onUpdateSettings?.(patch)
    if (patch.keyBindings !== undefined) {
      host.syncBeltHotkeyLabels()
    }
    host.syncPublishedState()
  }
  host.syncBeltHotkeyLabels()
  host.worldPanels.onToggleEscapeMenuFullscreen = () => {
    callbacks.onToggleFullscreen?.()
    host.syncPublishedState()
  }
}

/**
 * Toggle the authentic 1.13c In-Game Escape Menu (`D2Client.dll` `0x6fb15760` & `0x6fb15bc0`).
 * Opening the Escape menu closes any open panels and resets the default selection to row 2 (`Return to Game`).
 * When inside an Options submenu (`'options' | 'sound' | 'video' | 'controls'`), steps back one menu level.
 */
export function toggleHudEscapeMenu(host: HudHostContext, options?: { readonly respectReopenGuard?: boolean; readonly nowMs?: number }): boolean {
  if (host.worldPanels.escapeMenuOpen) {
    const stillOpen = navigateEscapeMenuBack(host.worldPanels)
    if (!stillOpen) {
      // D2Client.dll 0x6FB72269 -> 0x6FB6E2E0: closing Escape Menu arms the 100ms reopen guard.
      host.armUiReopenGuard113c(options?.nowMs)
    }
    host.onPlayUiSound?.(2)
    host.syncPublishedState()
    return stillOpen
  }
  if (host.worldPanels.itemAcceptWaiting) {
    return false
  }
  if (options?.respectReopenGuard && host.isChatOrMenuOpenBlocked113c(options.nowMs)) {
    return false
  }
  // D2Client.dll 0x6FB16200..0x6FB1622B (mini-panel Menu button / direct Escape Menu toggle):
  // clears `[0x6FBAAD50]` before calling `0x6FB15760` so closing a dock panel (e.g. Party
  // `0x6FAEC0EA`) never blocks direct `toggleEscapeMenu()` / `togglePanel('escapeMenu')`, while
  // still enforcing `npcSpeech` (`0x6FB15A12`), dead resurrect (`0x6FB159B9`), and the
  // `0x6FB8D538` conflict matrix (`0x6FB15A30`). Keyboard Escape (`0x6FAEC880 -> 0x6FB1599C`)
  // checks `isChatOrMenuOpenBlocked113c(nowMs)` in `CommandMapper` before calling here.
  const openCtx = host.getUiOpenContext113c()
  const decision = decideUiOpen113c(
    host.getOpenUiIds113c(),
    UI_113C.gameMenu,
    { ...openCtx, blockedUntilMs: undefined },
  )
  if (decision.triggerResurrect) {
    host.triggerResurrect()
    if (decision.leaveGame) host.onEscapeMenuAction?.('saveAndExit')
    return false
  }
  host.applyUiPolicyCloses113c(decision.close, true)
  if (decision.cancelNpc) host.dismissNpcMenu()
  if (!decision.allowed) {
    host.syncPublishedState()
    return false
  }
  host.goldDialog = null
  host.pendingIdentifyScrollId = null
  host.clearCursorTargetState()
  host.worldPanels.escapeMenuOpen = true
  host.worldPanels.escapeMenuSelectedIndex = 2
  enterEscapeMenuScreen(host.worldPanels, 'main', 0)
  host.syncPublishedState()
  return true
}

/**
 * Move Escape menu selection up (`delta = -1`) or down (`delta = 1`) with wrap-around (`0x6fb14ee0` / `0x6fb14f50`).
 */
export function moveHudEscapeMenuSelection(host: HudHostContext, delta: -1 | 1): EscapeMenuRowIndex {
  if (host.worldPanels.escapeMenuScreen !== 'main') {
    moveEscapeSubmenuSelection(host.worldPanels, delta)
    host.onPlayUiSound?.(1)
    host.syncPublishedState()
    return host.worldPanels.escapeMenuSelectedIndex
  }
  const next = ((host.worldPanels.escapeMenuSelectedIndex + delta + 3) % 3) as EscapeMenuRowIndex
  host.worldPanels.escapeMenuSelectedIndex = next
  host.onPlayUiSound?.(1)
  host.syncPublishedState()
  return next
}

/**
 * Activate the Escape menu item at `index` (defaults to current `escapeMenuSelectedIndex`).
 */
export function activateHudEscapeMenuIndex(host: HudHostContext, index: EscapeMenuRowIndex = host.worldPanels.escapeMenuSelectedIndex): EscapeMenuAction {
  host.worldPanels.escapeMenuSelectedIndex = index
  host.onPlayUiSound?.(2)
  const action = ESCAPE_MENU_ACTIONS[index]
  if (action === 'options') {
    enterEscapeMenuScreen(host.worldPanels, 'options', 0)
  } else if (action === 'returnToGame' || action === 'saveAndExit') {
    host.worldPanels.escapeMenuOpen = false
    enterEscapeMenuScreen(host.worldPanels, 'main', 0)
  }
  host.syncPublishedState()
  host.onEscapeMenuAction?.(action)
  return action
}

/**
 * Hit-test and activate an Escape menu item at logical coordinates `(logicalX, logicalY)`.
 */
export function handleHudEscapeMenuClick(host: HudHostContext, logicalX: number, logicalY: number): EscapeMenuAction | string | null {
  if (host.worldPanels.escapeMenuScreen !== 'main') {
    const subAction = handleEscapeSubmenuMouseDown(
      host.worldPanels,
      logicalX,
      logicalY,
      host.viewportProfile.width,
      host.viewportProfile.height,
    )
    if (subAction !== null) {
      host.onPlayUiSound?.(2)
      host.syncPublishedState()
    }
    return subAction
  }
  const hit = hitTestEscapeMenu(logicalX, logicalY, host.viewportProfile.width, host.viewportProfile.height)
  if (hit === null) return null
  return host.activateEscapeMenuIndex(hit)
}

export function handleHudWheel(host: HudHostContext, deltaY: number): boolean {
  if (host.worldPanels.escapeMenuOpen && host.worldPanels.escapeMenuScreen === 'controls') {
    const handled = handleEscapeSubmenuWheel(host.worldPanels, deltaY)
    if (handled) host.syncPublishedState()
    return handled
  }
  if (
    host.worldPanels.npcMenu?.talking ||
    host.worldPanels.npcSpeech !== null
  ) {
    return host.worldPanels.handleNpcSpeechWheel(deltaY)
  }
  if (host.leftPanel === 'hire' || host.worldPanels.activePanel === 'hire') {
    return host.worldPanels.handleHireWheel(deltaY)
  }
  if (
    host.leftPanel === 'msg' &&
    host.mouseX >= 5 &&
    host.mouseX <= host.viewportProfile.width - 15 &&
    host.mouseY >= 30 &&
    host.mouseY <= host.viewportProfile.height - 100
  ) {
    if (deltaY !== 0) {
      host.worldPanels.scrollMessageLog(deltaY < 0 ? 1 : -1)
    }
    return true
  }
  if (deltaY === 0) return false
  // 0x6fae8c28: commands 39/40 (Select Previous/Next Skill) have dwAllowInModal = 0 in 0x6FBA4F10.
  if (
    host.leftPanel === 'vendor' ||
    host.leftPanel === 'stash' ||
    host.leftPanel === 'cube' ||
    host.worldPanels.npcMenu !== null ||
    host.worldPanels.npcSpeech !== null
  ) {
    return false
  }
  const wheelKey = deltaY < 0 ? 'WheelUp' : 'WheelDown'
  const kb = host.getActiveKeyBindings()
  let step: -1 | 1 | null = null
  if (matchesKeyBinding(kb, 'selectPreviousSkill', { key: wheelKey, code: wheelKey })) {
    step = -1
  } else if (matchesKeyBinding(kb, 'selectNextSkill', { key: wheelKey, code: wheelKey })) {
    step = 1
  }
  if (step === null) return false
  if (host._commandSink?.cycleBoundSkills) {
    return host._commandSink.cycleBoundSkills(step)
  }
  const cycled = host.hotkeys.cycleBoundSkills(step)
  if (cycled) {
    host.syncPublishedState()
    return true
  }
  return false
}

/**
 * Port of `D2Client.dll 0x6FB6E350` (`__stdcall CloseCancelableUI(BOOL bCloseAutomap, BOOL bSetUiArg)`):
 * Closes every open cancelable UI (`0x6FB809D8[id] == 1`, including `0x05` Chat Input, `0x0D` ShowItems
 * ground labels, `0x21` Help Overlay, side panels, NPC menus, Escape menu), plus Automap (`0x0A`) when
 * `options.closeAutomap === true`. Resets Inventory/Stash hover & grid slot state (`0x6FB6E38D..0x6FB6E3D5`)
 * whenever Inventory (`0x01`) or Stash (`0x19`) was closed.
 */
export function closeAllHudPanels(
  host: HudHostContext,
  options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  },
): boolean {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): state 3 (`Waiting for confirmation...`)
  // blocks closing the item-accept panel or emitting `C2S 0x30 NpcCancel` until `S2C 0x58` resolves it.
  if (host.worldPanels.itemAcceptWaiting) {
    return false
  }
  const closeAutomap = options?.closeAutomap === true
  const anyOpen =
    host.leftPanel !== 'none' ||
    host.rightPanel !== 'none' ||
    host.belt.lockedOpen ||
    host.hotkeys.openPopup !== null ||
    host.helpOverlayOpen ||
    host.showGroundLabels ||
    host.chatInputOpen ||
    (closeAutomap && host.automapOpen) ||
    host.worldPanels.npcMenu !== null ||
    host.worldPanels.npcSpeech !== null ||
    host.worldPanels.escapeMenuOpen ||
    host.goldDialog !== null ||
    host.worldPanels.npcConfirmDialog !== null ||
    host.worldPanels.npcTransactionErrorModal !== null ||
    host.worldPanels.replaceMercConfirmOpen ||
    host.inventory.isIdentifyMode() ||
    host.pendingIdentifyScrollId !== null ||
    host.cursorTargetMode === 6 ||
    host.hirelingTutorialPopupVisible113c
  const prevLeft = host.leftPanel
  const prevRight = host.rightPanel
  const prevChatOpen = host.chatInputOpen
  if (host.hirelingTutorialPopupVisible113c) {
    host.dismissHirelingTutorialPopup113c()
  }
  host.goldDialog = null
  host.worldPanels.dismissNpcConfirmDialogs()
  host.worldPanels.npcTransactionErrorModal = null
  host.pendingIdentifyScrollId = null
  host.clearCursorTargetState()
  host.dismissNpcMenu()
  host.leftPanel = 'none'
  if (prevLeft !== 'none') host.leaveLeftPanel(prevLeft)
  host.rightPanel = 'none'
  host.charSheet.visible = false
  host.inventory.visible = false
  host.inventory.cancelIdentifyMode()
  host.skillTree.visible = false
  host.belt.lockedOpen = false
  host.hotkeys.openPopup = null
  host.helpOverlayOpen = false
  // D2Client.dll 0x6FB809D8[0x0d] == 1 (ShowItems) and [0x05] == 1 (Chat Input)
  host.showGroundLabels = false
  if (prevChatOpen) {
    host.chatInputOpen = false
    host.chatInputText = ''
    host.onCloseChatInput?.()
  }
  if (closeAutomap) {
    host.automapOpen = false
    host.callbacks.onCloseAutomap?.()
  }
  // D2Client.dll 0x6FB6E38D..0x6FB6E3D5: closing Inventory (0x01) or Stash (0x19) resets 6 hover/grid dwords = -1 & 4 flags = 0.
  if (prevRight === 'inv' || prevLeft === 'stash') {
    host.inventory.resetHoverAndGridState113c()
    host.worldPanels.resetContainerHoverState113c()
  }
  host.worldPanels.npcMenu = null
  host.worldPanels.closeNpcSpeech()
  host.worldPanels.npcSpeech = null
  host.worldPanels.activePanel = 'none'
  if (host.worldPanels.questRewardItem) {
    if (!host.inventory.cursorItem) {
      host.inventory.cursorItem = host.worldPanels.questRewardItem
    } else {
      host.inventory.autoPlaceInGrid(host.worldPanels.questRewardItem)
    }
    host.worldPanels.questRewardItem = null
  }
  host.worldPanels.hoveredQuestRewardItem = null
  host.worldPanels.escapeMenuOpen = false
  enterEscapeMenuScreen(host.worldPanels, 'main', 0)
  host.worldPanels.controlsDraftBindings = null
  host.worldPanels.vendorTradeState = 'idle'
  host.worldPanels.releaseMomentaryVendorButton()
  if (anyOpen && options?.setUiArg !== false) {
    // D2Client.dll 0x6FB6E2E0: closing open panels with bSetUiArg != 0 (Escape / ClearScreen Phase 1)
    // arms the 100ms reopen guard; bSetUiArg == 0 (ClearScreen Phase 2 / S2C 0x62) does not.
    host.armUiReopenGuard113c()
  }
  host.syncControlBarPanels()
  host.syncPublishedState()
  return anyOpen
}
