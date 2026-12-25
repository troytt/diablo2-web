/**
 * Diablo II v1.13c World & Extended UI Panels:
 * 1. Quest Log Panel (`Menu\questbackground.dc6`, hotkey `Q`)
 * 2. Waypoint Teleport Panel (`Menu\waygatebackground.dc6`, hotkey `V` or clicking scene Waypoint)
 * 3. Private Stash (`Panel\TradeStash.dc6`, 6x8 grid) & Horadric Cube (`Panel\supertransmogrifier.dc6`, 3x4 grid)
 * 4. Town NPC Stone Interaction Menu (`npcmenu.cpp`) & Vendor Panel (`Panel\buysell.dc6`, `Panel\buyselltabs.dc6`, `Panel\buysellbtn.dc6`)
 * 5. Monster Target Top Plaque (`text.cpp`), Item Hover Tooltip (`showitems.cpp`),
 *    Ground `Alt` Item Labels, Area Entry Gothic Banner (`Font30`), and Escape Menu (`menupanel.dc6`).
 */


import type { UpgradeVerdict } from '../../common/items/item-comparison.ts'
import { D2FontRenderer, type D2ColorCode, type D2FontName } from './font.ts'
import { GRID_ITEM_BG_BLUE, GRID_ITEM_BG_GREEN, GRID_ITEM_BG_RED, canPlayerUseUiItem, drawItemSocketOverlay, nextPlayerContextSeq, resolveGridItemBackgroundFill, resolveItemSpriteRect, type GridPlacement, type InventoryPanel, type PlayerItemRequirementContext, type UiInventoryItem } from './inventory.ts'
import { drawResolvedItemIcon } from './item-icon-renderer.ts'
import type { Item } from '../../common/items/items.ts'
import { getTblLang, lookupTbl, type TblLang } from '../i18n/lang.ts'
import { STASH_GOLD_CAP, getInventoryGoldLimit, getStashGoldLimit } from '../../common/items/inventory-model.ts'
import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import { prepareDynamicItemsAtlas } from '../../common/items/item-palette-dyer.ts'
import { type TownNpcServiceDescriptor, getLocalizedNpcName } from '../../common/units/npc-table.ts'
import type { VendorTabId } from '../../common/items/vendor-generator.ts'
import { DRLG_GetActNoFromLevelId } from '../../common/drlg/drlg-drlg.ts'
import { isQuestActTabUnlocked113c, clampQuestActTab113c } from '../world/quest-log-state.ts'
import { type WorldPanelType, VENDOR_STATUS_DURATION_MS, ACT_TAB_LAYOUT, CLASSIC_WAYPOINT_TAB_LAYOUT, computeNpcMenuAnchor, type VendorButtonKind, type VendorTradeState, VENDOR_BUTTON_SPECS, resolveVendorButtonLayout, isEligibleArtisanItem } from './panels/panel-layout-constants.ts'
import { type QuestEntry, type QuestTblLookup, type WaypointEntry, questFlagWordIndex, ACT_QUESTS, ACT_WAYPOINTS, getActWaypoints, applyServerQuestFlagsImpl, applyServerQuestStateImpl, lookupQuestStringImpl, resolveCanonicalQuestStateTextImpl, resolveRawQuestStatePrefixImpl, getQuestSpeechKeyImpl, getQuestDisplayTextImpl, isWaypointUnlockedImpl, setUnlockedWaypointsImpl } from './panels/quest-waypoint-data.ts'
import { type NpcMenuActionId, type NpcMenuOption, type NpcMenuContext, initNpcGossipRotation113c, resolveNpcMenuHeaderText113c, buildNpcTalkSubmenuOptions, buildNpcMenuOptions, type NpcMenuState, type NpcSpeechState, setLanguageImpl, openNpcSpeechImpl, openStandaloneSpeechImpl, closeNpcSpeechImpl, handleNpcSpeechWheelImpl, handleNpcSpeechKeyDownImpl, openNpcMenuImpl, openNpcMenuByNameImpl, clickNpcMenuOptionImpl, getNpcMenuLayoutImpl, isPointInNpcMenuImpl, handleNpcMenuMoveImpl, handleNpcMenuClickImpl, drawNpcMenuImpl } from './panels/npc-dialog-menu.ts'
import { hitTestCubeButtonImpl, selectVendorTabImpl, pollVendorTabLockExpiryImpl, hitTestVendorButtonSlotImpl, getVendorButtonFrameImpl, setVendorShopImpl, clearVendorShopImpl, getStashOverlapsImpl, canPlaceInStashImpl, autoPlaceInStashImpl, clickStashCellImpl, quickTransferToStashImpl, quickTransferFromStashImpl, getCubeOverlapsImpl, canPlaceInCubeImpl, canFitInCubeImpl, autoPlaceInCubeImpl, clickCubeCellImpl, transmuteCubeImpl, quickTransferToCubeImpl, quickTransferFromCubeImpl } from './panels/stash-cube-vendor-state.ts'
import { handleMouseMoveImpl, handleLeftDockClickImpl, drawLeftDockPanelImpl, drawActTabsImpl, drawWrappedTextImpl, drawUseItemPanelImpl, renderActiveLeftPanelImpl } from './panels/left-dock-renderer.ts'
import { type NpcConfirmDialogType113c, type NpcConfirmDialogState113c, type NpcTransactionErrorModalState113c, isPointInHireMercDialogImpl, handleHireMercMoveImpl, handleHireWheelImpl, handleHireMercClickImpl, assertHireDialogFontImpl, drawHireMercDialogImpl, drawHireScrollbarImpl, drawHireConfirmDialogImpl, drawNpcConfirmDialogImpl, handleNpcConfirmMoveImpl, handleNpcConfirmClickImpl, drawNpcTransactionErrorModalImpl, handleNpcTransactionErrorMoveImpl, handleNpcTransactionErrorClickImpl, drawMercenaryPanelImpl } from './panels/hireling-panel.ts'
import { type HoveredPartyControl, resolvePartyActionCode, getPendingTradeModalLayoutImpl, handlePendingTradeModalClickImpl, handleActiveLeftPanelClickImpl, isMemberInLocalPartyImpl, isMemberInAnyPartyImpl, isLocalPlayerInPartyImpl, getOrderedPartyRosterImpl, hitTestPartyControlImpl, resolvePartyHoverTooltipLinesImpl, handlePartyPanelClickImpl, drawPartyPanelImpl, drawPendingTradeModalImpl, drawTradePanelImpl } from './panels/party-trade-panel.ts'
import { type EscapeMenuRowIndex, type MonsterTargetHudInfo, drawMonsterTargetBarImpl, drawItemTooltipImpl, drawEscapeMenuImpl } from './panels/escape-monster-tooltip.ts'
import {
  type AutomapFadeMode,
  type AutomapOptionsRowId,
  type AutomapSizeMode,
  type ControlsButtonId,
  type EscapeMenuScreen,
  type EscapeMenuSettingsPatch,
  type EscapeMenuSettingsSnapshot,
  type NpcSpeechMode,
} from './panels/escape-options-menu.ts'
import {
  createDefaultKeyBindings,
  DEFAULT_AUDIO_MUTED,
  DEFAULT_MASTER_VOLUME,
  DEFAULT_MUSIC_VOLUME,
  DEFAULT_NPC_SPEECH_MODE_113C,
  DEFAULT_VIEWPORT_RESOLUTION,
  type KeyBindingsConfig,
  type ViewportResolution,
} from '../settings/client-settings.ts'

export {
  STASH_GOLD_CAP,
  getInventoryGoldLimit,
  getStashGoldLimit,
  GRID_ITEM_BG_BLUE,
  GRID_ITEM_BG_GREEN,
  GRID_ITEM_BG_RED,
  canPlayerUseUiItem,
  resolveGridItemBackgroundFill,
  type PlayerItemRequirementContext,
}


export * from './panels/panel-layout-constants.ts'
export * from './panels/quest-waypoint-data.ts'
export * from './panels/npc-dialog-menu.ts'
export * from './panels/stash-cube-vendor-state.ts'
export * from './panels/left-dock-renderer.ts'
export * from './panels/hireling-panel.ts'
export * from './panels/party-trade-panel.ts'
export * from './panels/escape-monster-tooltip.ts'
export * from './panels/escape-options-menu.ts'

export class WorldPanelsHud {
  lang: TblLang = getTblLang()
  language: 'zh' | 'en' = getTblLang() === 'ENG' ? 'en' : 'zh'
  viewportWidth = 800
  viewportHeight = 600
  defaultFont = new D2FontRenderer()
  font: D2FontRenderer | null = null
  setFont(font: D2FontRenderer | null): void {
    this.font = font
  }
  npcScreenPositions = new Map<number, { x: number; y: number }>()
  resolveNpcScreenPosition: ((npcId: number) => { x: number; y: number } | null) | null = null
  _activePanel: WorldPanelType = 'none'
  isDead = false
  merc: any = null
  hireList: readonly any[] = []
  mercHireList: readonly any[] = []
  hireScrollOffset = 0
  hireSelectedIndex = -1
  hireHoveredIndex: number | null = null
  replaceMercConfirmOpen = false
  replaceMercConfirmAnchor: { x: number; y: number } | null = null
  pendingHireCandidate: any = null
  hireConfirmHoveredOption: 0 | 1 | null = null
  /** `D2Client.dll 0x6FAF7500` (`[0x6FBC9757]`): cursor-anchored transaction confirm modal (types 1..5). */
  npcConfirmDialog: NpcConfirmDialogState113c | null = null
  /** `D2Client.dll 0x6FAFB420`/`0x6FAFB5D0` (`[0x6FBC975B]`): S2C 0x2A red failure popup with Continue (`0x0D4B`). */
  npcTransactionErrorModal: NpcTransactionErrorModalState113c | null = null
  /** `D2Client.dll 0x6FB0AC00` (`[0x6FBCC29C]`): hireling tutorial tip flagged on S2C 0x2A result === 5. */
  hirelingTipPending = false
  /** Tracks which game seed initialized `_npcGossipCursor` (`0x6FAF6E00` `[0x6FBC9662]`). */
  private _npcGossipSeedKey: string | null = null
  playerGold = 0
  hasDeadMercenary = false
  deadMercenaryReviveCost = 0
  partyMembers: any[] = []
  messageLogEntries: readonly {
    readonly kind?: string | undefined
    readonly speaker?: string | undefined
    readonly text: string
    readonly color?: number | undefined
    readonly font?: number | D2FontName | undefined
    readonly createdAtMs?: number | undefined
  }[] = []
  messageLogScrollOffset = 0
  messageLogCloseHovered = false
  /** `D2Client.dll [ebx+0x180720]` / `[ebx+0x180724]`: currently held scrollbar arrow (`'up'` / `'down'`). */
  messageLogPressedArrow: 'up' | 'down' | null = null
  /** `D2Client.dll [ebx+0x18076e]`: per-frame auto-repeat counter (scrolls when `n != 0 && n % 10 != 0`). */
  messageLogRepeatCounter = 0
  /** `D2Client.dll [ebx+0x180738]`: selected entry index (highlighted blue `color = 3` when `messageLogSelectable`). */
  messageLogSelectedIndex = -1
  /** `D2Client.dll [ebx+0x18074a]`: enables selected-entry blue highlight (`0x6FB18154`). */
  messageLogSelectable = false
  /** `D2Client.dll [ebx+0x180744]`: default font when an entry carries `font === 0x0e` or omits `font`. */
  messageLogDefaultFont: D2FontName = 'fontingamechat'
  /** `D2Client.dll [ebx+0x18076a]`: extra pixel spacing between distinct entries (`2` in `0x6FB2C864`). */
  messageLogEntrySpacing = 2
  localPlayerId = 1
  localPlayerName = ''
  localPlayerClass: number | string = 1
  localPlayerLevel = 1
  localPartyId = 0xffff
  /** `S2C 0x01` 32-bit arena flags (`D2Client.dll [0x6fb9264c]`); bit `0x02` switches roster sort to `killCount` desc. */
  arenaFlags = 0
  hoveredPartyControl: HoveredPartyControl | null = null
  pressedPartyButton: {
    kind: 'leave' | 'partyBtn' | 'hostile' | 'loot' | 'mute' | 'ignore'
    rowIndex?: number
  } | null = null
  trade: any = null
  questRewardItem: UiInventoryItem | null = null
  activeNpcId: number | null = null
  hoveredMonster: MonsterTargetHudInfo | null = null

  onQuestMessage: ((npcId: number, messageId: number) => void) | null = null
  onPlayNpcMessage: ((classId: number, npcId: number) => void) | null = null
  onNpcEntityAction: ((action: number, npcId: number, complement?: number) => void) | null = null
  onHireMerc: ((npcId: number, mercId: number) => void) | null = null
  onResurrectMerc: ((npcId: number) => void) | null = null
  onMercItem: ((slot: number) => void) | null = null
  onPartyAction: ((action: number, targetPlayerId: number) => void) | null = null
  onHostile: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null = null
  onSetHostile: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null = null
  onSquelchToggle: ((targetPlayerId: number, squelched: boolean) => void) | null = null
  onIgnoreToggle: ((targetPlayerId: number, ignored: boolean) => void) | null = null
  onClearMessages: (() => void) | null = null
  onClickButton: ((buttonId: number, complement?: number) => void) | null = null
  onConfirmQuestReward: ((itemId: number, npcId?: number) => void) | null = null
  /**
   * Item-accept window is in state 3 (`[0x6FBBB214] == 3`): the confirm was sent and the wait popup
   * `[0x6FBBB224]` (TBL `0x0D19`) is up (`D2Client.dll 0x6FB4F872..0x6FB4F8D4`). Cleared by S2C `0x58`.
   */
  itemAcceptWaiting = false
  /** Local player is in a town level (party-screen hostile mask, `D2Client.dll 0x6FB262CE..0x6FB262E4`). */
  isInTown = false
  /** Level of the local roster entry (`roster+0x20`), undefined without one (`0x6FB2633C..0x6FB2634C`). */
  partySelfLevel: number | undefined = undefined
  /**
   * `[0x6FBBB228]`: tick of the last accepted left click in the item-accept window, also stamped when
   * the window opens. `0x6FB50320` drops a click that comes less than `0x190` ms after it
   * (`0x6FB5034C..0x6FB50357`) and restamps on every click it accepts (`0x6FB5035D..0x6FB5035F`).
   */
  itemAcceptClickStampMs = Number.NEGATIVE_INFINITY
  onMercEquipSlotClick: ((slot: number) => void) | null = null
  onHireMercClick: ((npcId: number, mercId: number) => void) | null = null
  onPartyActionClick: ((action: number, targetPlayerId: number) => void) | null = null
  onHostileToggleClick: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null = null
  onTradeButtonClick: ((buttonId: number, complement?: number) => void) | null = null
  onTradeGridClick:
    | ((col: number, row: number, hitItem?: UiInventoryItem | null, isRightClick?: boolean) => void)
    | null = null
  onConfirmQuestRewardClick: ((itemId: number, npcId?: number) => void) | null = null
  onIneligibleArtisanItem: (() => void) | null = null
  onCloseActivePanel: (() => void) | null = null
  onNpcMenuAction: ((actionId: NpcMenuActionId, npcId: number, descriptor: TownNpcServiceDescriptor) => void) | null = null
  onNpcCancel: ((npcId: number) => void) | null = null
  onIdentifyAll: ((npcId: number, descriptor?: TownNpcServiceDescriptor) => void) | null = null
  onCloseNpcPanel: (() => void) | null = null
  onCloseNpcSpeech: (() => void) | null = null
  onPlayNpcSpeech: ((soundId: number) => void) | null = null

  scrollMessageLog(deltaLines: number): void {
    this.messageLogScrollOffset = Math.max(0, this.messageLogScrollOffset + deltaLines)
  }

  _npcMenu: NpcMenuState | null = null
  _hireOriginNpc: { descriptor: TownNpcServiceDescriptor; x: number; y: number; npcId: number; context?: NpcMenuContext | undefined } | null = null
  _npcSpeech: NpcSpeechState | null = null
  _speechOpenedDuringAction = false
  _npcGossipCursor = new Map<number, number>()

  /** `D2Client.dll 0x6FAF6E00`: initialize per-game randomized gossip rotation once per game seed. */
  ensureNpcGossipRotationForGame(seedLo: number, seedHi = 0): void {
    const key = `${seedLo >>> 0}:${seedHi >>> 0}`
    if (this._npcGossipSeedKey === key) return
    this._npcGossipSeedKey = key
    initNpcGossipRotation113c(this._npcGossipCursor, seedLo, seedHi)
  }

  /** Reset per-game gossip rotation flag (`[0x6FBC9662] = 0`) on game reset. */
  resetNpcGossipRotation(): void {
    this._npcGossipSeedKey = null
    this._npcGossipCursor.clear()
  }

  /** `D2Client.dll 0x6FAF7500`: open cursor-anchored transaction confirmation modal (types 1..5). */
  openNpcConfirmDialog(opts: {
    readonly type: NpcConfirmDialogType113c
    readonly itemName?: string | undefined
    readonly cost?: number | undefined
    readonly anchorX?: number | undefined
    readonly anchorY?: number | undefined
    readonly onConfirm?: (() => void) | undefined
    readonly onCancel?: (() => void) | undefined
  }): void {
    this.npcConfirmDialog = {
      type: opts.type,
      itemName: opts.itemName,
      cost: opts.cost,
      anchorX: opts.anchorX,
      anchorY: opts.anchorY,
      hoveredOption: null,
      onConfirm: opts.onConfirm,
      onCancel: opts.onCancel,
    }
  }

  /** `D2Client.dll 0x6FAF8523..0x6FAF8567`: dismiss any open transaction confirm dialog. */
  dismissNpcConfirmDialogs(): void {
    if (this.replaceMercConfirmOpen) {
      this.replaceMercConfirmOpen = false
      this.replaceMercConfirmAnchor = null
      this.pendingHireCandidate = null
      this.hireConfirmHoveredOption = null
    }
    if (this.npcConfirmDialog) {
      const dlg = this.npcConfirmDialog
      this.npcConfirmDialog = null
      dlg.onCancel?.()
    }
  }

  /** `D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`: open red S2C 0x2A error popup with Continue (`0x0D4B`). */
  openNpcTransactionErrorModal(
    text: string,
    opts?: {
      readonly anchorX?: number | undefined
      readonly anchorY?: number | undefined
      readonly fromShop?: boolean | undefined
      readonly onDismiss?: (() => void) | undefined
    },
  ): void {
    this.npcTransactionErrorModal = {
      text,
      anchorX: opts?.anchorX,
      anchorY: opts?.anchorY,
      fromShop: Boolean(opts?.fromShop),
      hoveredContinue: false,
      onDismiss: opts?.onDismiss,
    }
  }

  get activePanel(): WorldPanelType {
    return this._activePanel
  }

  set activePanel(val: WorldPanelType) {
    this._activePanel = val
  }

  get npcMenu(): NpcMenuState | null {
    return this._npcMenu
  }

  set npcMenu(val: NpcMenuState | null) {
    if (val) {
      const unitId = val.npcUnitId ?? val.npcId ?? 0
      if (unitId > 0) this.activeNpcId = unitId
      if (val.npcUnitId === undefined) {
        this._npcMenu = { ...val, npcUnitId: unitId }
      } else {
        this._npcMenu = val
      }
    } else {
      this._npcMenu = null
    }
  }

  get npcSpeech(): NpcSpeechState | null {
    return this._npcSpeech
  }

  set npcSpeech(val: NpcSpeechState | null) {
    this._npcSpeech = val
  }

  selectedActTab = 1
  selectedQuestIdx = -1
  /**
   * NOT 1.13c: controlled by `plugins/hud-enhancements` (`showWeaponDamageFormula`).
   * Defaults to `false` (vanilla 1.13c item tooltip with no extra base white damage / formula lines).
   */
  showWeaponDamageFormula = false
  /**
   * NOT 1.13c: controlled by `plugins/hud-enhancements` (`showRuneNumbers`).
   * Defaults to `false` (vanilla 1.13c rune tooltip title without `(#1..#33)` suffix).
   */
  showRuneNumbers = false
  /**
   * NOT 1.13c: controlled by `plugins/hud-enhancements` (`showItemStatRanges`).
   * Defaults to `false` (vanilla 1.13c item tooltip without `[min-max]` variable stat range suffixes
   * on Set, Unique, and Runeword items).
   */
  showItemStatRanges = false
  onDefaultClose: (() => void) | null = null
  onDefaultWaypointTeleport: ((act: number, slug: string, levelId: number) => void) | null = null
  onReplayQuestSpeech: ((speechKey: string) => void) | null = null
  onQuestActTabSelected: ((act0: number) => number) | null = null
  /** D2Client.dll 0x6FACEE28: quest icon selection committed (act index 0..4, slot). */
  onQuestSlotSelected: ((act0: number, slot: number) => void) | null = null
  /** D2Client.dll 0x6FACCA00: flush `displayState === 0` quests on act-tab switch (`C2S 0x58`). */
  onFlushQuestAnimations: ((act0: number) => void) | null = null
  /** D2Client.dll 0x6FACF281..0x6FACF2A3: completion animation hit frame 25; set bit 12 and send `C2S 0x58`. */
  onQuestAnimationAck: ((fidx: number) => void) | null = null
  /** Optional 1.13c UI sound callback (Sounds.txt row index) for draw-time cues such as quest completion chime (`0x0E`). */
  onPlayUiSound: ((soundId: number) => void) | null = null
  hoveredQuestButton: 'speech' | 'close' | null = null
  pressedQuestButton: 'speech' | 'close' | null = null
  /** D2Client.dll 0x6FBD23F5: mouse-down latched quest icon slot (`0..5`), distinct from `selectedQuestIdx` (`0x6FBD23F9`). */
  pressedQuestSlot: number | null = null
  /** D2Client.dll 0x6FBD23F3: swallows Quest Log panel clicks while replayed speech is active. */
  questSpeaking = false
  /** D2Client.dll 0x6FBD3365: per-slot (`0..5`) completion animation frame counter (`0..25`). */
  readonly questAnimFrames = new Int32Array(6)
  /** D2Client.dll 0x6FBD337D: per-slot (`0..5`) last frame-advance timestamp (ms). */
  readonly questAnimLastTickMs = new Float64Array(6)
  /** D2Client.dll 0x6FACCE00 `[esi+0x266]`: per-quest display state (`0` animating, `1` done, `2` locked, `3` active). */
  readonly questDisplayStates = new Map<string, 0 | 1 | 2 | 3>()

  /**
   * Pending 1.13c close-button release. Mouse-down over any panel close `X` only
   * latches this (plus the depressed `buysellbtn.dc6` cell 11 via `pressedCloseKind`);
   * the close fires on mouse-up landing back inside the same button, releasing
   * elsewhere cancels it — same semantics as `LevelPlusButton` (commit c90742e1).
   */
  pendingCloseRelease: {
    /** Coordinate space the latch predicate expects: left-dock local or raw viewport logical. */
    space: 'dock' | 'viewport'
    /** Release-point test, mirroring the exact press hit-test of the latched button. */
    contains: (x: number, y: number) => boolean
    /** Close action captured at press time (fires only on an inside release). */
    fire: () => void
  } | null = null
  /** Which panel's close `X` is currently held down (drives `buysellbtn.dc6` frame 11 drawing). */
  pressedCloseKind: string | null = null

  /** Whether a panel close `X` is currently latched awaiting its mouse-up. */
  hasPendingCloseRelease(): boolean {
    return this.pendingCloseRelease !== null
  }

  /**
   * Latches a close button at mouse-down: consumes the press (returns `true`), shows
   * the depressed cell, and defers the close to `releaseCloseButton`.
   */
  latchCloseButton(
    kind: string,
    space: 'dock' | 'viewport',
    contains: (x: number, y: number) => boolean,
    fire: () => void,
  ): boolean {
    this.pendingCloseRelease = { space, contains, fire }
    this.pressedCloseKind = kind
    return true
  }

  /** `D2Client.dll 0x6FB3D2B3`: stash gold coin button depressed (`[0x6FBCBE80] != 0`) while held down. */
  pressedStashGoldButton = false
  /** `D2Client.dll 0x6FB412D1` / `0x6FB3F723` (`[0x6FBCBC4C]`): 500 ms vendor default-tab lock deadline (ms). */
  vendorDefaultTabLockUntilMs = 0
  /** `D2Client.dll 0x6FB49498` (`[0x6FBCBC54]`): deferred vendor tab refresh flag while locked. */
  vendorTabRefreshPending = false

  /**
   * Mouse-up: pops the close-button latch. Returns `true` (and runs the captured close
   * action) only when the release lands back inside the latched button; an outside
   * release cancels it (button pops back up, nothing fires).
   */
  releaseCloseButton(dockX: number, dockY: number, viewportX = dockX, viewportY = dockY): boolean {
    const latch = this.pendingCloseRelease
    this.pendingCloseRelease = null
    this.pressedCloseKind = null
    this.pressedUseItemButton = null
    this.pressedQuestButton = null
    this.pressedQuestSlot = null
    this.pressedPartyButton = null
    this.pressedStashGoldButton = false
    this.messageLogPressedArrow = null
    this.messageLogRepeatCounter = 0
    if (!latch) return false
    const x = latch.space === 'dock' ? dockX : viewportX
    const y = latch.space === 'dock' ? dockY : viewportY
    if (!latch.contains(x, y)) return false
    latch.fire()
    return true
  }

  /**
   * Drops any latched close button without firing it — used when the panel closes
   * through another path (hotkey / ESC) while its `X` is still held down.
   */
  cancelCloseButton(): void {
    this.pendingCloseRelease = null
    this.pressedCloseKind = null
    this.pressedUseItemButton = null
    this.pressedQuestButton = null
    this.pressedQuestSlot = null
    this.pressedPartyButton = null
    this.pendingWaypointRelease = null
    this.pressedWaypointIdx = null
    this.messageLogPressedArrow = null
    this.messageLogRepeatCounter = 0
  }

  /** `D2Client.dll 0x6FACCD89..0x6FACCDCB`: reset all 6 Quest Log completion animation slots. */
  resetQuestAnimTimers(): void {
    this.questAnimFrames.fill(0)
    this.questAnimLastTickMs.fill(0)
  }

  /**
   * `D2Client.dll 0x6FACF0BC..0x6FACF153`: whether Quest Log act tab `act1Based` (`1..5`) is drawn.
   * Act I and the currently selected tab are always drawn; Acts II..V independently test bit 0 of
   * quest records `7`, `15`, `23`, and `26 && gameExpansion`.
   */
  isQuestActTabVisible113c(act1Based: number): boolean {
    if (act1Based < 1 || act1Based > 5) return false
    if (act1Based === 5 && !this.gameExpansion) return false
    if (act1Based === this.selectedActTab || act1Based === 1) return true
    return isQuestActTabUnlocked113c(act1Based - 1, this.serverQuestFlags, this.gameExpansion)
  }

  /** `D2Client.dll 0x6FACCCD0..0x6FACCD84`: clamp a 1-based Quest Log act tab (`1..5`) down to an unlocked act. */
  clampQuestActTab113c(act1Based: number): number {
    return clampQuestActTab113c(act1Based - 1, this.serverQuestFlags, this.gameExpansion) + 1
  }

  /** `D2Client.dll 0x6FACCE00` `[esi+0x266]`: display state (`0` animating, `1` done, `2` locked, `3` active). */
  getQuestDisplayState(quest: QuestEntry): 0 | 1 | 2 | 3 {
    const explicit = this.questDisplayStates.get(quest.id)
    if (explicit !== undefined) return explicit
    const st = this.getQuestStatus(quest)
    if (st === 'completed') return 1
    if (st === 'active') return 3
    return 2
  }

  /**
   * Mouse-up over the waypoint panel: pops the waypoint-row latch. Returns `true` (and
   * runs the captured teleport) only when the release lands back on the pressed row;
   * releasing elsewhere cancels it (icon pops back up, nothing fires).
   */
  releaseWaypointButton(dockX: number, dockY: number): boolean {
    const latch = this.pendingWaypointRelease
    this.pendingWaypointRelease = null
    this.pressedWaypointIdx = null
    if (!latch) return false
    if (!latch.contains(dockX, dockY)) return false
    latch.fire()
    return true
  }

  /**
   * How many act tabs (1..N) the Quest Log and Waypoint panels may show (issue #933).
   *
   * 1.13c hides the `Act II..V` tabs until the player has reached those acts in the
   * current difficulty. The server has no dedicated "act reached" packet — `0x28/0x29`
   * only carry the flat 48-word quest bitfield — so visibility derives from what the
   * client already mirrors:
   * - the act the player currently stands in (`currentLevelId`, always visible), or
   * - any unlocked waypoint in the act (evidence the act was previously entered), or
   * - any non-zero quest-flag word in the act (a quest was started there).
   */
  visibleActTabCount(): number {
    let count = 1
    if (this.currentLevelId !== null && this.currentLevelId > 0) {
      count = Math.max(count, DRLG_GetActNoFromLevelId(this.currentLevelId) + 1)
    }
    for (const [actKey, list] of Object.entries(ACT_WAYPOINTS)) {
      const act = Number(actKey)
      if (act <= count) continue
      if (list.some(wp => this.isWaypointUnlocked(wp.waypointId))) count = act
    }
    for (const [actKey, quests] of Object.entries(ACT_QUESTS)) {
      const act = Number(actKey)
      if (act <= count) continue
      if (quests.some(q => (this.serverQuestFlags[questFlagWordIndex(q)] ?? 0) !== 0)) count = act
    }
    return Math.min(this.gameExpansion ? ACT_TAB_LAYOUT.count : CLASSIC_WAYPOINT_TAB_LAYOUT.count, count)
  }

  get selectedWaypointAct(): number {
    return this.selectedActTab
  }

  set selectedWaypointAct(act: number) {
    this.selectedActTab = act
  }

  get selectedQuestAct(): number {
    return this.selectedActTab
  }

  set selectedQuestAct(act: number) {
    this.selectedActTab = act
  }
  /** Server stat 15 (`goldbank`), written by `HudModel` only; 0 until received (absent stat = 0). */
  stashGold = 0
  /** Flat 2,500,000 (`D2Common.dll` #11060 @ `0x6FD7E9C0`); the level argument is ignored (issue #1668). */
  getStashMaxGold(level?: number): number {
    return getStashGoldLimit(level)
  }
  stashDepositAllEnabled = false
  showItemLevel = false
  showMonsterResists = false
  upgradeVerdictFor: (item: UiInventoryItem) => UpgradeVerdict | null = () => null
  cubeTransmuteCount = 0
  escapeMenuOpen = false
  escapeMenuSelectedIndex: EscapeMenuRowIndex = 2
  escapeMenuScreen: EscapeMenuScreen = 'main'
  optionsSubmenuSelectedIndex = 0
  soundDraggingSlider = false
  soundDraggingRowId: 'soundVolume' | 'musicVolume' | 'gamma' | 'contrast' = 'soundVolume'
  controlsScrollOffset = 0
  controlsSelectedRow = 0
  controlsSelectedCol: 'primary' | 'secondary' = 'primary'
  controlsAwaitingBinding = false
  controlsDraftBindings: KeyBindingsConfig | null = null
  controlsPressedButtonId: ControlsButtonId | null = null
  mediumButtonBlankMeta?: { frameW: number; frameH: number; frames: number } | undefined
  escapeMenuFallbackSettings: {
    masterVolume: number
    musicVolume?: number | undefined
    npcSpeech?: NpcSpeechMode | undefined
    audioMuted: boolean
    automapSize?: AutomapSizeMode | undefined
    automapFade?: AutomapFadeMode | undefined
    automapCenter?: boolean | undefined
    automapParty?: boolean | undefined
    automapNames?: boolean | undefined
    viewport: ViewportResolution
    worldRenderFps: 30 | 60
    gamma?: number | undefined
    contrast?: number | undefined
    keyBindings: KeyBindingsConfig
    fullscreenActive: boolean
    fullscreenSupported: boolean
  } = {
    masterVolume: DEFAULT_MASTER_VOLUME,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    npcSpeech: DEFAULT_NPC_SPEECH_MODE_113C,
    audioMuted: DEFAULT_AUDIO_MUTED,
    automapSize: 'full',
    automapFade: 'no',
    automapCenter: true,
    automapParty: true,
    automapNames: true,
    viewport: DEFAULT_VIEWPORT_RESOLUTION,
    worldRenderFps: 60,
    keyBindings: createDefaultKeyBindings(),
    fullscreenActive: false,
    fullscreenSupported: true,
  }
  getEscapeMenuSettings: (() => Partial<EscapeMenuSettingsSnapshot>) | null = null
  onUpdateEscapeMenuSettings: ((patch: EscapeMenuSettingsPatch) => void) | null = null
  onToggleEscapeMenuFullscreen: (() => void) | null = null
  onAutomapOptionChanged: ((rowId: AutomapOptionsRowId) => void) | null = null
  lastTooltipRect: { bx: number; by: number; boxW: number; boxH: number } | null = null

  activeVendorDescriptor: TownNpcServiceDescriptor | null = null
  vendorMode: 'trade' | 'gamble' = 'trade'
  activeVendorTab: VendorTabId = 'armor'
  /** Server unit id of the NPC whose store is open (`ClientWorld.npcInteraction.npcId`); `null` when closed. */
  vendorNpcId: number | null = null
  /**
   * "Repair all equipment: %d" total (patchstring 10095), computed by `HudModel` from its injected
   * `VendorRepairAllFn`; `null` when no repair-capable store is open.
   */
  vendorRepairAllCost: number | null = null

  get repairAllCost(): number {
    return this.vendorRepairAllCost ?? 0
  }

  set repairAllCost(value: number | null) {
    this.vendorRepairAllCost = value
  }
  /** Synced from the server character level by `HudManager.syncPlayerContext()`. */
  vendorCharLevel = 1
  vendorPlayerStats: PlayerItemRequirementContext = {
    level: 1,
    str: 0,
    dex: 0,
  }
  vendorTradeState: VendorTradeState = 'idle'
  hoveredVendorButtonSlot: 0 | 1 | 2 | 3 | null = null
  pressedMomentarySlot: 0 | 1 | 2 | 3 | null = null
  hoveredCubeButton: 'transmute' | 'close' | null = null
  pressedCubeButton: 'transmute' | 'close' | null = null
  activePlayerInventory: InventoryPanel | null = null
  vendorStatusMsg: { text: string; color: D2ColorCode; untilMs: number } | null = null
  hoveredVendorItem: { item: UiInventoryItem; x: number; y: number; col: number; row: number } | null = null
  vendorTabPlacements: Record<VendorTabId, GridPlacement[]> = {
    armor: [],
    weapons1: [],
    weapons2: [],
    misc: [],
  }
  gamblePlacements: GridPlacement[] = []
  playerContextSeq = 0

  setPlayerContext(ctx: Partial<PlayerItemRequirementContext>): void {
    const nextLevel = ctx.level !== undefined ? Math.max(1, ctx.level) : Math.max(1, this.vendorCharLevel)
    this.vendorCharLevel = nextLevel
    this.vendorPlayerStats = {
      level: nextLevel,
      str: ctx.str !== undefined ? Math.max(0, ctx.str) : this.vendorPlayerStats.str,
      dex: ctx.dex !== undefined ? Math.max(0, ctx.dex) : this.vendorPlayerStats.dex,
      classCode: ctx.classCode ?? this.vendorPlayerStats.classCode,
      gameDifficulty:
        ctx.gameDifficulty !== undefined ? ctx.gameDifficulty : this.vendorPlayerStats.gameDifficulty,
    }
    const seq = nextPlayerContextSeq()
    this.playerContextSeq = seq
    if (this.activePlayerInventory) {
      this.activePlayerInventory.playerContext = { ...this.vendorPlayerStats }
      this.activePlayerInventory.playerContextSeq = seq
    }
  }

  getEffectivePlayerContext(): PlayerItemRequirementContext {
    if (
      this.activePlayerInventory &&
      this.activePlayerInventory.playerContextSeq > this.playerContextSeq
    ) {
      return {
        ...this.activePlayerInventory.playerContext,
      }
    }
    return {
      ...this.vendorPlayerStats,
      level: Math.max(1, this.vendorCharLevel),
    }
  }

  canPlayerUseVendorItem(item: UiInventoryItem): boolean {
    return canPlayerUseUiItem(item, this.getEffectivePlayerContext(), this.vendorMode)
  }

  get repairCursorMode(): boolean {
    return this.vendorTradeState === 'repair'
  }

  set repairCursorMode(val: boolean) {
    this.vendorTradeState = val ? 'repair' : 'idle'
  }

  releaseMomentaryVendorButton(): void {
    this.pressedMomentarySlot = null
    this.pressedCubeButton = null
  }

  /**
   * D2Client.dll `0x6fb3b600` (Transmute button) & `0x6fb3b650` (Cube Close button):
   * - Transmute: `relX ∈ [144, 184]`, `relY ∈ [257, 297]` (`x ∈ [224, 264]`, `y ∈ [317, 357]`)
   * - Close: `relX ∈ [275, 315]`, `relY ∈ [380, 420]` (`x ∈ [355, 395]`, `y ∈ [440, 480]`)
   */
  hitTestCubeButton(...args: Parameters<typeof hitTestCubeButtonImpl>): ReturnType<typeof hitTestCubeButtonImpl> {
    return (hitTestCubeButtonImpl as any).apply(this, args)
  }

  isVendorTabPresent(tabId: VendorTabId): boolean {
    if (this.vendorMode === 'gamble') {
      return false
    }
    return this.vendorTabPlacements[tabId].length > 0
  }

  /**
   * D2Client.dll `0x6fb3f710` (`0x6fb3f7a1–0x6fb3f873`):
   * If requested tab is empty, cycle forward `(idx + 1) % 4` up to 4 tries to find a non-empty tab.
   */
  selectVendorTab(...args: Parameters<typeof selectVendorTabImpl>): ReturnType<typeof selectVendorTabImpl> {
    return (selectVendorTabImpl as any).apply(this, args)
  }

  /** `D2Client.dll 0x6FB49480..0x6FB494BA`: clear expired 500 ms vendor default-tab lock and flush deferred refresh. */
  pollVendorTabLockExpiry(...args: Parameters<typeof pollVendorTabLockExpiryImpl>): ReturnType<typeof pollVendorTabLockExpiryImpl> {
    return (pollVendorTabLockExpiryImpl as any).apply(this, args)
  }

  /**
   * D2Client.dll `0x6fb4c27a` (mousedown) & `0x6fb3f260` (hover):
   * Open intervals `relX ∈ (tableX, tableX + 45)`, `relY ∈ (371, 415)`, enabled slots only.
   */
  hitTestVendorButtonSlot(...args: Parameters<typeof hitTestVendorButtonSlotImpl>): ReturnType<typeof hitTestVendorButtonSlotImpl> {
    return (hitTestVendorButtonSlotImpl as any).apply(this, args)
  }

  getActiveVendorButtonLayout(): readonly VendorButtonKind[] {
    if (!this.activeVendorDescriptor) {
      return []
    }
    return resolveVendorButtonLayout(this.activeVendorDescriptor.hcIdx, this.vendorMode)
  }

  getVendorButtonFrame(...args: Parameters<typeof getVendorButtonFrameImpl>): ReturnType<typeof getVendorButtonFrameImpl> {
    return (getVendorButtonFrameImpl as any).apply(this, args)
  }

  /**
   * Returns the active `buysell.dc6` cursor frame index per D2Client.dll `0x6fb475e1` / `0x6fbbb238` (+0x10),
   * or `null` when `vendorTradeState === 'idle'`.
   */
  getActiveVendorCursorFrame(): number | null {
    if (this.vendorTradeState === 'idle') return null
    return VENDOR_BUTTON_SPECS[this.vendorTradeState].cursorFrame
  }

  showVendorStatus(text: string, color: D2ColorCode = 'gold', nowMs = performance.now()): void {
    this.vendorStatusMsg = { text, color, untilMs: nowMs + VENDOR_STATUS_DURATION_MS }
  }

  setNpcScreenPosition(npcId: number, x: number, y: number): void {
    this.npcScreenPositions.set(npcId, { x, y })
  }

  openNpcMenuAtUnitScreen(
    descriptor: TownNpcServiceDescriptor,
    npcScreenX: number,
    npcScreenY: number,
    npcId: number | null = null,
    context?: NpcMenuContext,
  ): void {
    const anchor = computeNpcMenuAnchor(npcScreenX, npcScreenY)
    this.openNpcMenu(descriptor, anchor.x, anchor.y, npcId, context)
  }

  /**
   * D2Client.dll `0x6fba3ba0` (`gNpcMenuTable`) + `0x6faf8c50` (`NPCMENU_Open`):
   * Uses official 1.13c `.tbl` string IDs:
   * - `3381` (`talk`): `交談` (`talk`)
   * - `4020` (`identify`): `辨視物品` (`Identify Items`)
   * - `3334` (`trade` with `canRepair`): `交易/修理` (`trade/repair`)
   * - `3396` (`trade` without `canRepair`): `交易` (`trade`)
   * - `3398` (`gamble`): `賭博` (`gamble`)
   * - `4142` (`cancel`): `取消` (`cancel`)
   */
  buildNpcMenuOptions(descriptor: TownNpcServiceDescriptor, context?: NpcMenuContext): readonly NpcMenuOption[] {
    return buildNpcMenuOptions(descriptor, context)
  }

  buildNpcTalkSubmenuOptions(
    descriptor: TownNpcServiceDescriptor,
    context?: NpcMenuContext,
  ): readonly NpcMenuOption[] {
    return buildNpcTalkSubmenuOptions(descriptor, context)
  }

  setLanguage(...args: Parameters<typeof setLanguageImpl>): ReturnType<typeof setLanguageImpl> {
    return (setLanguageImpl as any).apply(this, args)
  }

  openNpcSpeech(...args: Parameters<typeof openNpcSpeechImpl>): ReturnType<typeof openNpcSpeechImpl> {
    return (openNpcSpeechImpl as any).apply(this, args)
  }

  openStandaloneSpeech(...args: Parameters<typeof openStandaloneSpeechImpl>): ReturnType<typeof openStandaloneSpeechImpl> {
    return (openStandaloneSpeechImpl as any).apply(this, args)
  }

  barkscrollDeciphered = false
  cairnStoneOrder: readonly [number, number, number, number, number] | null = null
  barkscrollAnimFrame = 0
  barkscrollLastTickMs: number | null = null
  /** Bitmask of the 5 runes that have already emitted sound `0x0A6F` (2671 `shrine_portal`, `0x6FB2CDC7`). */
  barkscrollSoundPlayedMask = 0

  /**
   * D2Client.dll `0x6fb2cf10` (`BARKSCROLL_OpenUndeciphered`) & `0x6fb2cf50` (`BARKSCROLL_OpenDeciphered`):
   * Opens the Scroll of Inifuss left-dock panel (`scroin.dc6`).
   */
  openBarkscroll(deciphered: boolean, stoneOrder?: readonly number[] | null): void {
    this.barkscrollDeciphered = deciphered
    if (stoneOrder && stoneOrder.length >= 5) {
      this.cairnStoneOrder = [
        stoneOrder[0]! | 0,
        stoneOrder[1]! | 0,
        stoneOrder[2]! | 0,
        stoneOrder[3]! | 0,
        stoneOrder[4]! | 0,
      ]
    } else if (!this.cairnStoneOrder) {
      this.cairnStoneOrder = [0, 1, 2, 3, 4]
    }
    this.barkscrollAnimFrame = 0
    this.barkscrollLastTickMs = null
    this.barkscrollSoundPlayedMask = 0
    this._activePanel = 'barkscroll'
  }

  recipeScrollText: string | null = null
  /** `D2Client.dll 0x6FB47A85` (`[0x6FBCBEF4]`): wire color (`pkt[8]`) saved when S2C 0x26 type 7 opens UI 0x25. */
  recipeScrollColor = 0

  /**
   * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`):
   * Updates stored scroll text & wire color (`[0x6FBCBEF4]`) without mutating `_activePanel`,
   * returning `true` iff Expansion (`[0x6FBC9854] != 0`) is active and no scrolling speech (`[0x6FBC3A68]`) is open.
   */
  prepareRecipeScrollText(text?: string, color?: number): boolean {
    const raw =
      text && text.trim().length > 0
        ? text.trim()
        : this.lookupQuestString('a2q2scroll', this.lang) ??
          this.resolveCanonicalQuestStateText('A2Q2EarlyReturnScrollCain', this.lang)
    const resolved = raw.replace(/^\d+\r?\n/, '').trim()
    this.recipeScrollText = resolved.length > 0 ? resolved : null
    if (color !== undefined && Number.isFinite(color)) {
      this.recipeScrollColor = color & 0xff
    }
    return Boolean(this.gameExpansion) && this._npcSpeech === null
  }

  /**
   * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`, drawn by `0x6FB3E770`):
   * Saves text & wire color (`[0x6FBCBEF4]`), gates opening on Expansion (`[0x6FBC9854] != 0`, `0x6FB47A9B`)
   * AND no active scrolling speech (`[0x6FBC3A68] == 0`, `0x6FB47AD3`). Returns `true` if opened.
   */
  openRecipeScroll(text?: string, color?: number): boolean {
    if (!this.prepareRecipeScrollText(text, color)) {
      return false
    }
    this._activePanel = 'recipescroll'
    return true
  }

  closeNpcSpeech(...args: Parameters<typeof closeNpcSpeechImpl>): ReturnType<typeof closeNpcSpeechImpl> {
    return (closeNpcSpeechImpl as any).apply(this, args)
  }

  handleNpcSpeechWheel(...args: Parameters<typeof handleNpcSpeechWheelImpl>): ReturnType<typeof handleNpcSpeechWheelImpl> {
    return (handleNpcSpeechWheelImpl as any).apply(this, args)
  }

  handleNpcSpeechKeyDown(...args: Parameters<typeof handleNpcSpeechKeyDownImpl>): ReturnType<typeof handleNpcSpeechKeyDownImpl> {
    return (handleNpcSpeechKeyDownImpl as any).apply(this, args)
  }

  openNpcMenu(...args: Parameters<typeof openNpcMenuImpl>): ReturnType<typeof openNpcMenuImpl> {
    return (openNpcMenuImpl as any).apply(this, args)
  }

  openNpcMenuByName(...args: Parameters<typeof openNpcMenuByNameImpl>): ReturnType<typeof openNpcMenuByNameImpl> {
    return (openNpcMenuByNameImpl as any).apply(this, args)
  }

  clickNpcMenuOption(...args: Parameters<typeof clickNpcMenuOptionImpl>): ReturnType<typeof clickNpcMenuOptionImpl> {
    return (clickNpcMenuOptionImpl as any).apply(this, args)
  }

  confirmQuestReward(arg0?: number | 'imbue' | 'add_sockets' | 'personalize' | 'orifice', arg1?: number): boolean {
    const itemId = typeof arg0 === 'number' ? arg0 : arg1
    const qItem = this.questRewardItem as { id?: string | number; itemId?: number } | null
    const resolvedId =
      itemId ??
      (qItem ? Number(qItem.id ?? qItem.itemId ?? 0) : 0)
    if (!resolvedId || resolvedId <= 0 || Number.isNaN(resolvedId)) return false

    const panel =
      typeof arg0 === 'string'
        ? arg0
        : (this._activePanel === 'imbue' ||
          this._activePanel === 'add_sockets' ||
          this._activePanel === 'personalize' ||
          this._activePanel === 'orifice'
            ? this._activePanel
            : null)
    if (panel && qItem && !isEligibleArtisanItem(panel, qItem as any)) {
      return false
    }

    const npcId = this._npcMenu?.npcUnitId ?? this._npcMenu?.npcId ?? this.activeNpcId ?? this.vendorNpcId ?? 0
    // D2Client.dll 0x6FB4F830: state 3 ignores a second confirm (0x6FB4F83E), and the confirm itself
    // neither clears the slot nor closes the window; S2C 0x58 does that.
    if (this.itemAcceptWaiting) return false
    if (this.onConfirmQuestReward) {
      this.onConfirmQuestReward(resolvedId, npcId)
    } else {
      this.onNpcEntityAction?.(0, npcId, resolvedId)
    }
    return true
  }

  drawItemSprite(
    ctx: CanvasRenderingContext2D,
    item: UiInventoryItem,
    x: number,
    y: number,
    w: number,
    h: number,
    atlas?: HTMLImageElement | null,
    isHovered?: boolean,
  ): void {
    const rect = resolveItemSpriteRect(item, BAKED_UI_MANIFEST.itemRects)
    const atlasImg = atlas !== undefined ? atlas : this.getItemsAtlasImage()
    let drawn = false
    if (rect) {
      const scale = Math.min(w / rect.w, h / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = x + Math.round((w - dw) / 2)
      const dy = y + Math.round((h - dh) / 2)
      drawn = drawResolvedItemIcon(ctx, item, dx, dy, dw, dh, atlasImg, rect)
    } else {
      drawn = drawResolvedItemIcon(ctx, item, x, y, w, h, atlasImg, null)
    }
    if (drawn) {
      drawItemSocketOverlay(
        ctx,
        item,
        x,
        y,
        w,
        h,
        {
          itemsAtlasImg: atlasImg,
          itemRects: BAKED_UI_MANIFEST.itemRects,
        },
        { isHovered },
      )
    } else {
      const itemName = String(item.name ?? item.code ?? 'Item')
      ctx.fillStyle = '#e8c26b'
      if (typeof ctx.fillText === 'function') {
        ctx.fillText(itemName, x + 8, y + Math.floor(h / 2))
      }
    }
  }

  /**
   * Show the store the server filled with `0x9C AddToShop` items (`ClientWorld.containers.shop`).
   * `pages`: one entry per shop item with its bitstream `storePage` (1..4 -> tab index 0..3, D2Client
   * 0x6fb91178 tab table). Re-applying the same store keeps the selected tab unless it became empty
   * (D2Client 0x6fb3f710 advances to the next non-empty tab).
   */
  setVendorShop(...args: Parameters<typeof setVendorShopImpl>): ReturnType<typeof setVendorShopImpl> {
    return (setVendorShopImpl as any).apply(this, args)
  }

  /** Forget the store (NpcCancel sent: D2Client frees the store units, the server sends no RemoveFromShop). */
  clearVendorShop(...args: Parameters<typeof clearVendorShopImpl>): ReturnType<typeof clearVendorShopImpl> {
    return (clearVendorShopImpl as any).apply(this, args)
  }

  /** Repair-all total set by `HudModel`; throws when the store has a Repair All button but no cost was provided. */
  requireRepairAllCost(): number {
    if (this.vendorRepairAllCost === null) {
      throw new Error('WorldPanelsHud: Repair All cost not provided (HudModel needs a VendorRepairAllFn)')
    }
    return this.vendorRepairAllCost
  }

  getActiveVendorPlacements(): GridPlacement[] {
    if (this.vendorMode === 'gamble') {
      return this.gamblePlacements
    }
    return this.vendorTabPlacements[this.activeVendorTab] ?? []
  }

  /** Runtime quest status overrides: questId -> 'completed' | 'active' | 'locked' */
  questStatuses = new Map<string, 'completed' | 'active' | 'locked'>()
  cachedQuestsAtlasImg: HTMLImageElement | null = null
  cachedBoxPiecesImg: HTMLImageElement | null = null
  cachedMiniConvertImg: HTMLImageElement | null = null
  cachedWaypointIconsImg: HTMLImageElement | null = null
  cachedItemsAtlasImg: HTMLImageElement | null = null
  cachedQuestTabsImg: HTMLImageElement | null = null
  cachedQuestTabsClassicImg: HTMLImageElement | null = null
  cachedQuestSocketsImg: HTMLImageElement | null = null
  cachedQuestLastImg: HTMLImageElement | null = null
  cachedWaypointTabsImg: HTMLImageElement | null = null

  getQuestStatus(quest: QuestEntry): 'completed' | 'active' | 'locked' {
    return this.questStatuses.get(quest.id) ?? quest.status
  }

  setQuestStatus(questId: string, status: 'completed' | 'active' | 'locked'): void {
    this.questStatuses.set(questId, status)
    this.questDisplayStates.set(questId, status === 'completed' ? 1 : status === 'active' ? 3 : 2)
  }

  /**
   * D2Client.dll `0x6fba81a6` (`[0x6fba81a4 + 2]`): Tal Rasha True Tomb symbol offset (`0..6`),
   * populated by `S2C 0x50` (`QuestMessage` messageType `0x16`).
   */
  tombOffset: number | null = null

  hasServerQuestState = false
  serverQuestFlags: number[] = []
  /** `D2Client.dll 0x6FB31CB0`: player has `STATE_UNINTERRUPTABLE` (54 / `0x36`). */
  uninterruptableState = false
  /** Last in-bounds cursor footprint placement per container grid (`0x6FB446E4` / `0x6FB4470C`). */
  lastValidStashFootprint: unknown = null
  lastValidCubeFootprint: unknown = null
  lastValidTradeFootprint: unknown = null
  serverGameQuestFlags: number[] = []
  serverQuestStatusBytes: number[] = []
  denMonstersRemaining = 0
  questBarbsRemaining = 0

  /**
   * Replace every quest status from the server quest-flag words (`ClientWorld.quests`):
   * bit 0 set = completed, any other bit set = active (started), 0 = locked (not started).
   */
  applyServerQuestFlags(...args: Parameters<typeof applyServerQuestFlagsImpl>): ReturnType<typeof applyServerQuestFlagsImpl> {
    return (applyServerQuestFlagsImpl as any).apply(this, args)
  }

  /**
   * Apply full 1.13c server quest state (`0x28` player quest flags, `0x29` game quest flags,
   * `0x52` 41-byte quest history status bytes, and `0x50` / `0x5D` Den of Evil & Mount Arreat counters)
   * per `D2Client.dll` `0x6facce00..0x6facd6dc` and `0x6fba8188`.
   */
  applyServerQuestState(...args: Parameters<typeof applyServerQuestStateImpl>): ReturnType<typeof applyServerQuestStateImpl> {
    return (applyServerQuestStateImpl as any).apply(this, args)
  }

  questTblLookup?: QuestTblLookup | undefined
  questStringTableChain?: { get(key: string): string | undefined } | null | undefined

  setQuestTblLookup(lookup: QuestTblLookup | null | undefined): void {
    this.questTblLookup = lookup ?? undefined
  }

  setQuestStringTableChain(chain: { get(key: string): string | undefined } | null | undefined): void {
    this.questStringTableChain = chain ?? undefined
  }

  lookupQuestString(...args: Parameters<typeof lookupQuestStringImpl>): ReturnType<typeof lookupQuestStringImpl> {
    return (lookupQuestStringImpl as any).apply(this, args)
  }

  resolveCanonicalQuestStateText(...args: Parameters<typeof resolveCanonicalQuestStateTextImpl>): ReturnType<typeof resolveCanonicalQuestStateTextImpl> {
    return (resolveCanonicalQuestStateTextImpl as any).apply(this, args)
  }

  /**
   * Look up the raw (untrimmed) TBL string for `appendCount` (`0x6facd2b6..0x6facd39a`:
   * e.g. `qstsa1q14` -> `"Monsters remaining: "` / `"剩下的怪物： "`, `qstsa1q13` -> `""`).
   */
  resolveRawQuestStatePrefix(...args: Parameters<typeof resolveRawQuestStatePrefixImpl>): ReturnType<typeof resolveRawQuestStatePrefixImpl> {
    return (resolveRawQuestStatePrefixImpl as any).apply(this, args)
  }

  /**
   * Resolve the NPC speech string key (`wSpeechStr`, `[esi+0x25f]`) for the currently selected quest
   * per `D2Client.dll` `0x6facce00..0x6facd6dc` and `0x6fba8188`.
   */
  getQuestSpeechKey(...args: Parameters<typeof getQuestSpeechKeyImpl>): ReturnType<typeof getQuestSpeechKeyImpl> {
    return (getQuestSpeechKeyImpl as any).apply(this, args)
  }

  getQuestDisplayText(...args: Parameters<typeof getQuestDisplayTextImpl>): ReturnType<typeof getQuestDisplayTextImpl> {
    return (getQuestDisplayTextImpl as any).apply(this, args)
  }

  createOrLoadUiImage(manifestUrl: string | undefined, keyName: string): HTMLImageElement {
    if (!manifestUrl) {
      throw new Error(`Missing required BAKED_UI_MANIFEST.images.${keyName}`)
    }
    if (typeof Image !== 'undefined') {
      const img = new Image()
      img.src = manifestUrl
      return img
    }
    return {
      src: manifestUrl,
      complete: true,
      naturalWidth: 256,
      naturalHeight: 256,
      width: 256,
      height: 256,
    } as unknown as HTMLImageElement
  }

  assertValidUiImage(img: HTMLImageElement | null | undefined, label: string): HTMLImageElement {
    if (!img) {
      throw new Error(`Missing required UI image asset: ${label}`)
    }
    const maybeImg = img as { complete?: boolean; naturalWidth?: number; width?: number; src?: string }
    if (maybeImg.complete === false && !maybeImg.src) {
      throw new Error(`Unloaded UI image asset: ${label}`)
    }
    if (
      maybeImg.complete === true &&
      typeof maybeImg.naturalWidth === 'number' &&
      maybeImg.naturalWidth <= 0 &&
      !maybeImg.src
    ) {
      throw new Error(`Empty UI image asset: ${label}`)
    }
    return img
  }

  getQuestsAtlasImage(): HTMLImageElement {
    if (this.cachedQuestsAtlasImg) return this.cachedQuestsAtlasImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.questsAtlas, 'questsAtlas')
    this.cachedQuestsAtlasImg = img
    return img
  }

  getBoxPiecesImage(): HTMLImageElement {
    if (this.cachedBoxPiecesImg) return this.cachedBoxPiecesImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.boxPieces, 'boxPieces')
    this.cachedBoxPiecesImg = img
    return img
  }

  cachedTextSlidImg: HTMLImageElement | null = null
  getTextSlidImage(): HTMLImageElement {
    if (this.cachedTextSlidImg) return this.cachedTextSlidImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.textslid, 'textslid')
    this.cachedTextSlidImg = img
    return img
  }

  getMiniConvertImage(): HTMLImageElement {
    if (this.cachedMiniConvertImg) return this.cachedMiniConvertImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.miniConvert, 'miniConvert')
    this.cachedMiniConvertImg = img
    return img
  }

  getWaypointIconsImage(): HTMLImageElement {
    if (this.cachedWaypointIconsImg) return this.cachedWaypointIconsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.waypointIcons, 'waypointIcons')
    this.cachedWaypointIconsImg = img
    return img
  }

  getItemsAtlasImage(): HTMLImageElement {
    if (this.cachedItemsAtlasImg) {
      if (
        !(this.cachedItemsAtlasImg as unknown as { __dynamicItemsAtlas?: boolean }).__dynamicItemsAtlas &&
        this.cachedItemsAtlasImg.complete &&
        this.cachedItemsAtlasImg.naturalWidth > 0 &&
        typeof HTMLImageElement !== 'undefined' &&
        this.cachedItemsAtlasImg instanceof HTMLImageElement
      ) {
        this.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
          this.cachedItemsAtlasImg,
          BAKED_UI_MANIFEST.itemRects,
          BAKED_UI_MANIFEST.atlasWidth,
          BAKED_UI_MANIFEST.atlasHeight,
        ) as unknown as HTMLImageElement
      }
      return this.cachedItemsAtlasImg
    }
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.itemsAtlas, 'itemsAtlas')
    if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) {
      if (img.complete && img.naturalWidth > 0) {
        this.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
          img,
          BAKED_UI_MANIFEST.itemRects,
          BAKED_UI_MANIFEST.atlasWidth,
          BAKED_UI_MANIFEST.atlasHeight,
        ) as unknown as HTMLImageElement
        return this.cachedItemsAtlasImg
      }
      img.addEventListener(
        'load',
        () => {
          this.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
            img,
            BAKED_UI_MANIFEST.itemRects,
            BAKED_UI_MANIFEST.atlasWidth,
            BAKED_UI_MANIFEST.atlasHeight,
          ) as unknown as HTMLImageElement
        },
        { once: true },
      )
    }
    this.cachedItemsAtlasImg = img
    return img
  }

  getQuestTabsImage(): HTMLImageElement {
    if (this.cachedQuestTabsImg) return this.cachedQuestTabsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.questTabs, 'questTabs')
    this.cachedQuestTabsImg = img
    return img
  }

  /** Optional Classic 4-act `questtabs.dc6` strip (`D2Client.dll 0x6FACD99F`, 8 × 78×30). */
  getClassicQuestTabsImage(): HTMLImageElement | null {
    if (this.cachedQuestTabsClassicImg) return this.cachedQuestTabsClassicImg
    const url = BAKED_UI_MANIFEST.images.questTabsClassic
    if (!url) return null
    const img = this.createOrLoadUiImage(url, 'questTabsClassic')
    this.cachedQuestTabsClassicImg = img
    return img
  }

  getQuestSocketsImage(): HTMLImageElement {
    if (this.cachedQuestSocketsImg) return this.cachedQuestSocketsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.questSockets, 'questSockets')
    this.cachedQuestSocketsImg = img
    return img
  }

  getQuestLastImage(): HTMLImageElement {
    if (this.cachedQuestLastImg) return this.cachedQuestLastImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.questLast, 'questLast')
    this.cachedQuestLastImg = img
    return img
  }

  cachedScroinBgImg: HTMLImageElement | null = null
  cachedScroinRunesImg: HTMLImageElement | null = null
  cachedScroinGlowImg: HTMLImageElement | null = null

  getScroinBgImage(): HTMLImageElement {
    if (this.cachedScroinBgImg) return this.cachedScroinBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.scroinBg, 'scroinBg')
    this.cachedScroinBgImg = img
    return img
  }

  getScroinRunesImage(): HTMLImageElement {
    if (this.cachedScroinRunesImg) return this.cachedScroinRunesImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.scroinRunes, 'scroinRunes')
    this.cachedScroinRunesImg = img
    return img
  }

  getScroinGlowImage(): HTMLImageElement {
    if (this.cachedScroinGlowImg) return this.cachedScroinGlowImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.scroinGlow, 'scroinGlow')
    this.cachedScroinGlowImg = img
    return img
  }

  cachedHoradricBgImg: HTMLImageElement | null = null
  cachedInvpsImg: HTMLImageElement | null = null
  cachedRecipeScrollBgImg: HTMLImageElement | null = null

  getHoradricBgImage(): HTMLImageElement {
    if (this.cachedHoradricBgImg) return this.cachedHoradricBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.horadricBg, 'horadricBg')
    this.cachedHoradricBgImg = img
    return img
  }

  cachedUpgradeBgImg: HTMLImageElement | null = null

  getUpgradeBgImage(): HTMLImageElement {
    if (this.cachedUpgradeBgImg) return this.cachedUpgradeBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.upgradeBg, 'upgradeBg')
    this.cachedUpgradeBgImg = img
    return img
  }

  getInvpsImage(): HTMLImageElement {
    if (this.cachedInvpsImg) return this.cachedInvpsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.invps, 'invps')
    this.cachedInvpsImg = img
    return img
  }

  getRecipeScrollBgImage(): HTMLImageElement {
    if (this.cachedRecipeScrollBgImg) return this.cachedRecipeScrollBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.recipeScrollBg, 'recipeScrollBg')
    this.cachedRecipeScrollBgImg = img
    return img
  }

  getWaypointTabsImage(): HTMLImageElement {
    if (this.cachedWaypointTabsImg) return this.cachedWaypointTabsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.waypointTabs, 'waypointTabs')
    this.cachedWaypointTabsImg = img
    return img
  }

  /** Optional Classic 4-act `waygatetabs.dc6` strip (`D2Client.dll 0x6FB5A447`, 8 × 78×30). */
  cachedWaypointTabsClassicImg: HTMLImageElement | null = null
  getClassicWaypointTabsImage(): HTMLImageElement | null {
    if (this.cachedWaypointTabsClassicImg) return this.cachedWaypointTabsClassicImg
    const url = BAKED_UI_MANIFEST.images.waypointTabsClassic
    if (!url) return null
    const img = this.createOrLoadUiImage(url, 'waypointTabsClassic')
    this.cachedWaypointTabsClassicImg = img
    return img
  }

  cachedMercBgImg: HTMLImageElement | null = null
  cachedInvArmorImg: HTMLImageElement | null = null
  cachedInvHelmGloveImg: HTMLImageElement | null = null
  cachedInvWeaponsImg: HTMLImageElement | null = null
  cachedBuySellBtnImg: HTMLImageElement | null = null

  getMercBgImage(): HTMLImageElement {
    if (this.cachedMercBgImg) return this.cachedMercBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.mercBg, 'mercBg')
    this.cachedMercBgImg = img
    return img
  }

  getInvArmorImage(): HTMLImageElement {
    if (this.cachedInvArmorImg) return this.cachedInvArmorImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.invArmor, 'invArmor')
    this.cachedInvArmorImg = img
    return img
  }

  getInvHelmGloveImage(): HTMLImageElement {
    if (this.cachedInvHelmGloveImg) return this.cachedInvHelmGloveImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.invHelmGlove, 'invHelmGlove')
    this.cachedInvHelmGloveImg = img
    return img
  }

  getInvWeaponsImage(): HTMLImageElement {
    if (this.cachedInvWeaponsImg) return this.cachedInvWeaponsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.invWeapons, 'invWeapons')
    this.cachedInvWeaponsImg = img
    return img
  }

  getBuySellBtnImage(): HTMLImageElement {
    if (this.cachedBuySellBtnImg) return this.cachedBuySellBtnImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.buySellBtn, 'buySellBtn')
    this.cachedBuySellBtnImg = img
    return img
  }

  cachedTradeBgImg: HTMLImageElement | null = null
  cachedGoldCoinBtnImg: HTMLImageElement | null = null

  getTradeBgImage(): HTMLImageElement {
    if (this.cachedTradeBgImg) return this.cachedTradeBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.tradeBg, 'tradeBg')
    this.cachedTradeBgImg = img
    return img
  }

  getGoldCoinBtnImage(): HTMLImageElement {
    if (this.cachedGoldCoinBtnImg) return this.cachedGoldCoinBtnImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.goldCoinBtn, 'goldCoinBtn')
    this.cachedGoldCoinBtnImg = img
    return img
  }

  cachedPartyBgImg: HTMLImageElement | null = null
  cachedPartyButtonsImg: HTMLImageElement | null = null
  cachedPartyBoxesImg: HTMLImageElement | null = null
  cachedPartyBarImg: HTMLImageElement | null = null

  getPartyBgImage(): HTMLImageElement {
    if (this.cachedPartyBgImg) return this.cachedPartyBgImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.partyBg, 'partyBg')
    this.cachedPartyBgImg = img
    return img
  }

  getPartyButtonsImage(): HTMLImageElement {
    if (this.cachedPartyButtonsImg) return this.cachedPartyButtonsImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.partyButtons, 'partyButtons')
    this.cachedPartyButtonsImg = img
    return img
  }

  getPartyBoxesImage(): HTMLImageElement {
    if (this.cachedPartyBoxesImg) return this.cachedPartyBoxesImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.partyBoxes, 'partyBoxes')
    this.cachedPartyBoxesImg = img
    return img
  }

  getPartyBarImage(): HTMLImageElement {
    if (this.cachedPartyBarImg) return this.cachedPartyBarImg
    const img = this.createOrLoadUiImage(BAKED_UI_MANIFEST.images.partyBar, 'partyBar')
    this.cachedPartyBarImg = img
    return img
  }

  stashItems: GridPlacement[] = []
  hoveredStashItem: { item: UiInventoryItem; x: number; y: number } | null = null
  cubeItems: GridPlacement[] = []
  hoveredCubeItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredMercItem: { item: UiInventoryItem; x: number; y: number } | null = null
  /** Mercenary body location under the mouse (`D2Client.dll 0x6FB3E91B..0x6FB3E943`), occupied or not. */
  hoveredMercBodyLoc: 1 | 3 | 4 | 5 | null = null
  /** Last pointer position seen by `handleMouseMove` (`D2Client.dll [0x6fbcb828]` / `[0x6fbcb824]`). */
  lastMouse: { x: number; y: number } | null = null
  /** Game expansion flag (`D2Client.dll [0x6FBC9854]`), mirrored from the world model. */
  gameExpansion = true
  hoveredTradeItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredTradeButton: 'partnerAccept' | 'selfAccept' | 'cancel' | 'gold' | null = null
  pressedTradeButton: 'selfAccept' | 'cancel' | 'gold' | null = null
  hoveredStashButton: 'gold' | 'close' | null = null

  /**
   * `D2Client.dll 0x6FB6E38D..0x6FB6E3D5`: clears Stash/container hover pointers when closing
   * Inventory (`0x01`) or Stash (`0x19`) via `CloseCancelableUI`.
   */
  resetContainerHoverState113c(): void {
    this.hoveredStashItem = null
    this.hoveredStashButton = null
    this.hoveredCubeItem = null
    this.hoveredCubeButton = null
    this.hoveredTradeItem = null
    this.hoveredTradeButton = null
    this.hoveredVendorItem = null
    this.hoveredVendorButtonSlot = null
    this.hoveredMercItem = null
    this.hoveredMercBodyLoc = null
    this.hoveredQuestRewardItem = null
  }
  hoveredWaypointClose = false
  hoveredMercClose = false
  hoveredQuestRewardItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredWaypointIdx: number | null = null
  /**
   * Waypoint row currently held down (1.13c semantics, issue #933): mouse-down latches
   * the depressed icon cell (`waypoint-icons.png` frame 1 current / 4 non-current); the
   * teleport fires on mouse-up landing back on the same row (`releaseWaypointButton`).
   */
  pressedWaypointIdx: number | null = null
  pendingWaypointRelease: {
    contains: (x: number, y: number) => boolean
    fire: () => void
  } | null = null

  /**
   * The waypoint that opened this menu or where the player currently stands.
   * Ground Truth (D2Client.dll 1.13c):
   * - 0x6fbacdd0: Current level ID
   * - 0x6fbacdd4: Current waypoint ID
   */
  currentWaypointId: number | null = null
  currentLevelId: number | null = null

  /** Runtime waypoint unlocked overrides: waypointId -> boolean */
  waypointUnlockedOverrides = new Map<number, boolean>()

  isWaypointUnlocked(...args: Parameters<typeof isWaypointUnlockedImpl>): ReturnType<typeof isWaypointUnlockedImpl> {
    return (isWaypointUnlockedImpl as any).apply(this, args)
  }

  setWaypointUnlocked(waypointId: number, unlocked: boolean): void {
    this.waypointUnlockedOverrides.set(waypointId, unlocked)
  }

  setUnlockedWaypoints(...args: Parameters<typeof setUnlockedWaypointsImpl>): ReturnType<typeof setUnlockedWaypointsImpl> {
    return (setUnlockedWaypointsImpl as any).apply(this, args)
  }

  clearWaypointUnlockedOverrides(): void {
    this.waypointUnlockedOverrides.clear()
  }

  setCurrentWaypoint(waypointId: number | null, levelId?: number | null): void {
    this.currentWaypointId = waypointId
    if (levelId !== undefined) {
      this.currentLevelId = levelId
    }
  }

  setCurrentLevel(levelId: number | null): void {
    this.currentLevelId = levelId
  }

  isCurrentWaypoint(wp: WaypointEntry): boolean {
    if (this.currentWaypointId !== null && this.currentWaypointId !== undefined) {
      if (wp.waypointId === this.currentWaypointId) return true
    }
    if (this.currentLevelId !== null && this.currentLevelId !== undefined) {
      if (wp.levelId === this.currentLevelId) return true
    }
    return false
  }

  getWaypointsForAct(act = this.selectedActTab): Array<WaypointEntry & { unlocked: boolean }> {
    return getActWaypoints(act).map((wp) => ({
      ...wp,
      unlocked: this.isWaypointUnlocked(wp),
    }))
  }

  /**
   * Check whether an item of (w, h) can be placed at (col, row) in the 6x8 stash grid.
   * Throws RangeError if placed out of bounds. Returns all overlapping GridPlacements.
   */
  getStashOverlaps(...args: Parameters<typeof getStashOverlapsImpl>): ReturnType<typeof getStashOverlapsImpl> {
    return (getStashOverlapsImpl as any).apply(this, args)
  }

  canPlaceInStash(...args: Parameters<typeof canPlaceInStashImpl>): ReturnType<typeof canPlaceInStashImpl> {
    return (canPlaceInStashImpl as any).apply(this, args)
  }

  autoPlaceInStash(...args: Parameters<typeof autoPlaceInStashImpl>): ReturnType<typeof autoPlaceInStashImpl> {
    return (autoPlaceInStashImpl as any).apply(this, args)
  }

  clickStashCell(...args: Parameters<typeof clickStashCellImpl>): ReturnType<typeof clickStashCellImpl> {
    return (clickStashCellImpl as any).apply(this, args)
  }

  quickTransferToStash(...args: Parameters<typeof quickTransferToStashImpl>): ReturnType<typeof quickTransferToStashImpl> {
    return (quickTransferToStashImpl as any).apply(this, args)
  }

  quickTransferFromStash(...args: Parameters<typeof quickTransferFromStashImpl>): ReturnType<typeof quickTransferFromStashImpl> {
    return (quickTransferFromStashImpl as any).apply(this, args)
  }

  /**
   * Check whether an item of (w, h) can be placed at (col, row) in the 3x4 Horadric Cube grid.
   */
  getCubeOverlaps(...args: Parameters<typeof getCubeOverlapsImpl>): ReturnType<typeof getCubeOverlapsImpl> {
    return (getCubeOverlapsImpl as any).apply(this, args)
  }

  canPlaceInCube(...args: Parameters<typeof canPlaceInCubeImpl>): ReturnType<typeof canPlaceInCubeImpl> {
    return (canPlaceInCubeImpl as any).apply(this, args)
  }

  /**
   * Ground Truth (`D2Client.dll` `0x6fb470b3..0x6fb47154` & `D2Common.dll` `D2Inventory.cpp:961`):
   * Returns `true` when `item` is not the Horadric Cube (`box`) and at least one free `(col, row)`
   * cell in the `3x4` Cube grid can accommodate `(invWidth, invHeight)`.
   */
  canFitInCube(...args: Parameters<typeof canFitInCubeImpl>): ReturnType<typeof canFitInCubeImpl> {
    return (canFitInCubeImpl as any).apply(this, args)
  }

  autoPlaceInCube(...args: Parameters<typeof autoPlaceInCubeImpl>): ReturnType<typeof autoPlaceInCubeImpl> {
    return (autoPlaceInCubeImpl as any).apply(this, args)
  }

  clickCubeCell(...args: Parameters<typeof clickCubeCellImpl>): ReturnType<typeof clickCubeCellImpl> {
    return (clickCubeCellImpl as any).apply(this, args)
  }

  /**
   * Executes Horadric Cube transmutation recipes (`CubeMain.txt`) on `this.cubeItems`.
   */
  transmuteCube(...args: Parameters<typeof transmuteCubeImpl>): ReturnType<typeof transmuteCubeImpl> {
    return (transmuteCubeImpl as any).apply(this, args)
  }

  quickTransferToCube(...args: Parameters<typeof quickTransferToCubeImpl>): ReturnType<typeof quickTransferToCubeImpl> {
    return (quickTransferToCubeImpl as any).apply(this, args)
  }

  quickTransferFromCube(...args: Parameters<typeof quickTransferFromCubeImpl>): ReturnType<typeof quickTransferFromCubeImpl> {
    return (quickTransferFromCubeImpl as any).apply(this, args)
  }

  handleMouseMove(...args: Parameters<typeof handleMouseMoveImpl>): ReturnType<typeof handleMouseMoveImpl> {
    return (handleMouseMoveImpl as any).apply(this, args)
  }

  getNpcMenuLayout(...args: Parameters<typeof getNpcMenuLayoutImpl>): ReturnType<typeof getNpcMenuLayoutImpl> {
    return (getNpcMenuLayoutImpl as any).apply(this, args)
  }

  isPointInNpcMenu(...args: Parameters<typeof isPointInNpcMenuImpl>): ReturnType<typeof isPointInNpcMenuImpl> {
    return (isPointInNpcMenuImpl as any).apply(this, args)
  }

  handleNpcMenuMove(...args: Parameters<typeof handleNpcMenuMoveImpl>): ReturnType<typeof handleNpcMenuMoveImpl> {
    return (handleNpcMenuMoveImpl as any).apply(this, args)
  }

  handleNpcMenuClick(...args: Parameters<typeof handleNpcMenuClickImpl>): ReturnType<typeof handleNpcMenuClickImpl> {
    return (handleNpcMenuClickImpl as any).apply(this, args)
  }

  handleLeftDockClick(...args: Parameters<typeof handleLeftDockClickImpl>): ReturnType<typeof handleLeftDockClickImpl> {
    return (handleLeftDockClickImpl as any).apply(this, args)
  }

  drawLeftDockPanel(...args: Parameters<typeof drawLeftDockPanelImpl>): ReturnType<typeof drawLeftDockPanelImpl> {
    return (drawLeftDockPanelImpl as any).apply(this, args)
  }

  /**
   * Draw Town NPC Stone Interaction Menu (`dialog.cpp` `0x6fb53840` + `npcmenu.cpp` `0x6faf8c50` + `boxpieces.dc6` `0x6fb6e4c0`).
   */
  drawNpcMenu(...args: Parameters<typeof drawNpcMenuImpl>): ReturnType<typeof drawNpcMenuImpl> {
    return (drawNpcMenuImpl as any).apply(this, args)
  }

  /**
   * Test if a point falls within the 1.13c centered Mercenary Hire dialog (0x6faf9440)
   * or the Replace Mercenary confirmation dialog (0x6faf7500).
   */
  isPointInHireMercDialog(...args: Parameters<typeof isPointInHireMercDialogImpl>): ReturnType<typeof isPointInHireMercDialogImpl> {
    return (isPointInHireMercDialogImpl as any).apply(this, args)
  }

  /**
   * Handle mouse hover movement over the Mercenary Hire dialog and its scrollable candidate list.
   */
  handleHireMercMove(...args: Parameters<typeof handleHireMercMoveImpl>): ReturnType<typeof handleHireMercMoveImpl> {
    return (handleHireMercMoveImpl as any).apply(this, args)
  }

  /**
   * Handle mouse wheel scrolling in the Mercenary Hire dialog.
   */
  handleHireWheel(...args: Parameters<typeof handleHireWheelImpl>): ReturnType<typeof handleHireWheelImpl> {
    return (handleHireWheelImpl as any).apply(this, args)
  }

  /**
   * Handle mouse click within the Mercenary Hire dialog or confirmation dialog.
   */
  handleHireMercClick(...args: Parameters<typeof handleHireMercClickImpl>): ReturnType<typeof handleHireMercClickImpl> {
    return (handleHireMercClickImpl as any).apply(this, args)
  }

  assertHireDialogFont(...args: Parameters<typeof assertHireDialogFontImpl>): ReturnType<typeof assertHireDialogFontImpl> {
    return (assertHireDialogFontImpl as any).apply(this, args)
  }

  /**
   * Draw the authentic Diablo II v1.13c 490x350 Mercenary Hire Stone Dialog (0x6faf9440).
   */
  drawHireMercDialog(...args: Parameters<typeof drawHireMercDialogImpl>): ReturnType<typeof drawHireMercDialogImpl> {
    return (drawHireMercDialogImpl as any).apply(this, args)
  }

  drawHireScrollbar(...args: Parameters<typeof drawHireScrollbarImpl>): ReturnType<typeof drawHireScrollbarImpl> {
    return (drawHireScrollbarImpl as any).apply(this, args)
  }

  drawHireConfirmDialog(...args: Parameters<typeof drawHireConfirmDialogImpl>): ReturnType<typeof drawHireConfirmDialogImpl> {
    return (drawHireConfirmDialogImpl as any).apply(this, args)
  }

  drawNpcConfirmDialog(...args: Parameters<typeof drawNpcConfirmDialogImpl>): ReturnType<typeof drawNpcConfirmDialogImpl> {
    return (drawNpcConfirmDialogImpl as any).apply(this, args)
  }

  handleNpcConfirmMove(...args: Parameters<typeof handleNpcConfirmMoveImpl>): ReturnType<typeof handleNpcConfirmMoveImpl> {
    return (handleNpcConfirmMoveImpl as any).apply(this, args)
  }

  handleNpcConfirmClick(...args: Parameters<typeof handleNpcConfirmClickImpl>): ReturnType<typeof handleNpcConfirmClickImpl> {
    return (handleNpcConfirmClickImpl as any).apply(this, args)
  }

  drawNpcTransactionErrorModal(...args: Parameters<typeof drawNpcTransactionErrorModalImpl>): ReturnType<typeof drawNpcTransactionErrorModalImpl> {
    return (drawNpcTransactionErrorModalImpl as any).apply(this, args)
  }

  handleNpcTransactionErrorMove(...args: Parameters<typeof handleNpcTransactionErrorMoveImpl>): ReturnType<typeof handleNpcTransactionErrorMoveImpl> {
    return (handleNpcTransactionErrorMoveImpl as any).apply(this, args)
  }

  handleNpcTransactionErrorClick(...args: Parameters<typeof handleNpcTransactionErrorClickImpl>): ReturnType<typeof handleNpcTransactionErrorClickImpl> {
    return (handleNpcTransactionErrorClickImpl as any).apply(this, args)
  }

  drawActTabs(...args: Parameters<typeof drawActTabsImpl>): ReturnType<typeof drawActTabsImpl> {
    return (drawActTabsImpl as any).apply(this, args)
  }

  drawWrappedText(...args: Parameters<typeof drawWrappedTextImpl>): ReturnType<typeof drawWrappedTextImpl> {
    return (drawWrappedTextImpl as any).apply(this, args)
  }

  /**
   * Draw Top-Center Monster Target Health Bar & 2-Line Subtext Plaque
   * (`D2Client.dll` `0x6FB70850`, `0x6FACFDD0`, `0x6FB6FCA0`, `0x6FB719B0`, `0x6FB71A20`, `D2Win.dll` `Ordinal_10070`).
   */
  drawMonsterTargetBar(...args: Parameters<typeof drawMonsterTargetBarImpl>): ReturnType<typeof drawMonsterTargetBarImpl> {
    return (drawMonsterTargetBarImpl as any).apply(this, args)
  }

  /**
   * Draw Canonical Diablo II Item Hover Tooltip (`showitems.cpp` `0x6fb47fd8` & `0x6fb49fe0`).
   * - All lines use uniform `font16`.
   * - Weapon speed line appears AFTER `Required Dexterity`, `Required Strength`, and `Required Level`.
   * - Tight box sizing (`maxW + 16`, `lines.length * 16 + 16`) with `STONE_BOX_BG_FILL` (`rgba(0, 0, 0, 0.85)`) and NO border stroke.
   */
  drawItemTooltip(...args: Parameters<typeof drawItemTooltipImpl>): ReturnType<typeof drawItemTooltipImpl> {
    return (drawItemTooltipImpl as any).apply(this, args)
  }

  /**
   * Draw the authentic Diablo II v1.13c In-Game Escape Menu (`D2Client.dll` `gmenu.cpp` `0x6fb15230..0x6fb15555`
   * & `D2Win.dll` `#10138` `0x6f8f17a0`):
   * - No background box or screen dimming: draws the 3 stitched DC6 banners (`Options.dc6`, `Exit.dc6`,
   *   `ReturnToGame.dc6`) directly over the game viewport.
   * - Draws counter-rotating 8-frame 3D pentagrams (`CURSOR\Pentspin.dc6`, 50ms/frame) flanking the selected row.
   */
  drawEscapeMenu(...args: Parameters<typeof drawEscapeMenuImpl>): ReturnType<typeof drawEscapeMenuImpl> {
    return (drawEscapeMenuImpl as any).apply(this, args)
  }

  resolvePartyActionCode(member: any): 0x06 | 0x07 | 0x08 | 0x09 {
    return resolvePartyActionCode(member)
  }

  /**
   * Layout of the centered 1.13c Trade Invitation / Waiting stone modal (`D2Client.dll` `0x6fb099e0`):
   * - `pendingModal === 'wait'`: `"Waiting for other player"` (`strParty9`) + centered `cancel` (`0x4F 0x02`)
   * - `pendingModal === 'request'`: `"%s wants to trade with you"` (`strParty8`) + `ok` (`0x4F 0x03`) + `cancel` (`0x4F 0x02`)
   */
  getPendingTradeModalLayout(...args: Parameters<typeof getPendingTradeModalLayoutImpl>): ReturnType<typeof getPendingTradeModalLayoutImpl> {
    return (getPendingTradeModalLayoutImpl as any).apply(this, args)
  }

  handlePendingTradeModalClick(...args: Parameters<typeof handlePendingTradeModalClickImpl>): ReturnType<typeof handlePendingTradeModalClickImpl> {
    return (handlePendingTradeModalClickImpl as any).apply(this, args)
  }

  /**
   * Handle mouse click on an active left-side dock panel (`merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`).
   */
  handleActiveLeftPanelClick(...args: Parameters<typeof handleActiveLeftPanelClickImpl>): ReturnType<typeof handleActiveLeftPanelClickImpl> {
    return (handleActiveLeftPanelClickImpl as any).apply(this, args)
  }

  /**
   * Determine whether a roster entry belongs to the local player's party (`D2Client.dll` `0x6fb25780`).
   */
  isMemberInLocalParty(...args: Parameters<typeof isMemberInLocalPartyImpl>): ReturnType<typeof isMemberInLocalPartyImpl> {
    return (isMemberInLocalPartyImpl as any).apply(this, args)
  }

  /**
   * Determine whether a roster entry is in any active party (`partyId !== 0xffff`; `0` is valid per `D2Client.dll 0x6fb4e5ae`).
   */
  isMemberInAnyParty(...args: Parameters<typeof isMemberInAnyPartyImpl>): ReturnType<typeof isMemberInAnyPartyImpl> {
    return (isMemberInAnyPartyImpl as any).apply(this, args)
  }

  /**
   * Determine whether the local player is currently in an active party (`D2Client.dll` `0x6fb255d0`).
   */
  isLocalPlayerInParty(...args: Parameters<typeof isLocalPlayerInPartyImpl>): ReturnType<typeof isLocalPlayerInPartyImpl> {
    return (isLocalPlayerInPartyImpl as any).apply(this, args)
  }

  /**
   * Return up to 7 other players grouped by party (`D2Client.dll` `0x6fb26790`):
   * 1. Members in local player's party (`'local'`)
   * 2. Members in other parties (`'party:<partyId>'`)
   * 3. Unpartied players (`'none'`)
   */
  getOrderedPartyRoster(...args: Parameters<typeof getOrderedPartyRosterImpl>): ReturnType<typeof getOrderedPartyRosterImpl> {
    return (getOrderedPartyRosterImpl as any).apply(this, args)
  }

  /**
   * Hit-test Party Screen controls (`D2Client.dll` `0x6fb261c0` & `0x6fb26b20`).
   */
  hitTestPartyControl(...args: Parameters<typeof hitTestPartyControlImpl>): ReturnType<typeof hitTestPartyControlImpl> {
    return (hitTestPartyControlImpl as any).apply(this, args)
  }

  /**
   * Build localized 1- or 2-line hover tooltip strings for Party Screen controls (`D2Client.dll` `0x6fb25d30` & `0x6fb26b20`).
   */
  resolvePartyHoverTooltipLines(...args: Parameters<typeof resolvePartyHoverTooltipLinesImpl>): ReturnType<typeof resolvePartyHoverTooltipLinesImpl> {
    return (resolvePartyHoverTooltipLinesImpl as any).apply(this, args)
  }

  /**
   * Handle mouse click inside the 1.13c Party Screen (`D2Client.dll` `0x6fb261c0`).
   * Note: Hostile box (`ox + 14`) is permanently disabled (PvP closed).
   */
  handlePartyPanelClick(...args: Parameters<typeof handlePartyPanelClickImpl>): ReturnType<typeof handlePartyPanelClickImpl> {
    return (handlePartyPanelClickImpl as any).apply(this, args)
  }

  /**
   * Draw the authentic Diablo II v1.13c Party Screen (`D2Client.dll` `PARTY_DrawPartyScreen` @ `0x6fb27250`).
   */
  drawPartyPanel(...args: Parameters<typeof drawPartyPanelImpl>): ReturnType<typeof drawPartyPanelImpl> {
    return (drawPartyPanelImpl as any).apply(this, args)
  }

  /**
   * Draw the authentic Diablo II v1.13c Mercenary (Hireling / Pet) Screen (`D2Client.dll` `UI_DrawMercScreen` @ `0x6fb4ae80`).
   *
   * Ground Truth References:
   * - `0x6fb4ae80` (`UI_DrawMercScreen`): Panel background (`Panel\NPCInv.dc6` 4-frame 320x432 stitched),
   *   empty slot silhouettes (`0x6fb3b2f0`), equipped items (`0x6fb47be0`), close button (`0x6fb4afc1`),
   *   mercenary name (`0x6fb40eb0`), 12 `.tbl` labels (`0x6fb3c8b0`), and 12 stat readouts (`0x6fb3ea20`).
   * - `inventory.txt` rows `Hireling` (640x480, `invLeft=0, invTop=0`) & `Hireling2` (800x600, `invLeft=80, invTop=60`):
   *   - `head` (`slot 1`): `ox + 135, oy + 8, w: 54, h: 51`
   *   - `torso` (`slot 3`): `ox + 133, oy + 77, w: 56, h: 82`
   *   - `rArm` (`slot 4`): `ox + 20, oy + 47, w: 55, h: 112`
   *   - `lArm` (`slot 5`): `ox + 251, oy + 47, w: 55, h: 112`
   */
  drawMercenaryPanel(...args: Parameters<typeof drawMercenaryPanelImpl>): ReturnType<typeof drawMercenaryPanelImpl> {
    return (drawMercenaryPanelImpl as any).apply(this, args)
  }

  /** Hovered useitem.cpp button (0 = confirm, 1 = close), maintained by `handleMouseMove`. */
  hoveredUseItemButton: 0 | 1 | null = null

  /**
   * D2Client.dll `useitem.cpp` draw (`0x6fb4f460` + item `0x6fb4fb00`), see {@link USE_ITEM_LAYOUT}.
   * Coordinates are absolute (left-dock local) screen coordinates.
   */
  drawUseItemPanel(...args: Parameters<typeof drawUseItemPanelImpl>): ReturnType<typeof drawUseItemPanelImpl> {
    return (drawUseItemPanelImpl as any).apply(this, args)
  }

  /** Pressed useitem.cpp button (`.data 0x6fb8ec86` pressed byte), set on mouse down over a button. */
  pressedUseItemButton: 0 | 1 | null = null

  /**
   * Render left-side panels (`merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`).
   */
  renderActiveLeftPanel(...args: Parameters<typeof renderActiveLeftPanelImpl>): ReturnType<typeof renderActiveLeftPanelImpl> {
    return (renderActiveLeftPanelImpl as any).apply(this, args)
  }

  /**
   * Draw the centered 1.13c Trade Invitation / Waiting stone modal (`D2Client.dll` `0x6fb099e0`):
   * - `pendingModal === 'wait'` (`0x77 0x00`): `"Waiting for other player"` (`strParty9`, `#4104`) + Cancel (`0x4F 0x02`)
   * - `pendingModal === 'request'` (`0x77 0x01`): `"%s wants to trade with you"` (`strParty8`, `#4103`) + OK (`0x4F 0x03`) + Cancel (`0x4F 0x02`)
   */
  drawPendingTradeModal(...args: Parameters<typeof drawPendingTradeModalImpl>): ReturnType<typeof drawPendingTradeModalImpl> {
    return (drawPendingTradeModalImpl as any).apply(this, args)
  }

  /**
   * Draw the authentic Diablo II v1.13c Player-to-Player Trade Screen (`D2Client.dll` `UI_DrawTradeScreen` @ `0x6fb4a410`).
   *
   * Ground Truth References (`D2Client.dll` `0x6fb4a410..0x6fb4a6d8`):
   * - `0x6fb4a41e..0x6fb4a471`: `Panel\trade.dc6` 4-piece 320x432 background at `(ox, oy)`.
   * - `0x6fb4a476..0x6fb4a515`: Partner name at `(ox + 25, oy + 27)` and Self name at `(ox + 25, oy + 242)` (`font16` white, truncated to `<= 112px`).
   * - `0x6fb4a51a..0x6fb4a5e0`: Partner gold right-aligned at `(ox + 292, oy + 27)` and Self gold right-aligned at `(ox + 292, oy + 242)`.
   * - `0x6fb3c8b0` (`.data` `0x6fb81380`): `"Gold"` (`#2215`) centered at `(ox + 187, oy + 27)` and `(ox + 187, oy + 242)`.
   * - `0x6fb4a5e5..0x6fb4a600`: Partner accept indicator (`buysellbtn.dc6` frame 16/17 at `(ox + 275, oy + 170)`, `32x32`).
   * - `0x6fb4a605..0x6fb4a625`: Cancel button (`buysellbtn.dc6` frame 10/11 at `(ox + 275, oy + 384)`, `32x32`).
   * - `0x6fb4a62a..0x6fb4a644`: Self gold coin button (`goldcoinbtn.dc6` frame 0/1 at `(ox + 145, oy + 221)`, `20x18`).
   * - `0x6fb4a649..0x6fb4a6d4`: Self accept checkmark button (`buysellbtn.dc6` frame 16/17 at `(ox + 223, oy + 384)`, `32x32`; red lockout overlay when `acceptDisabled`).
   * - `inventory.txt` `Trade Page 1` / `Trade Page 2`: Partner 10x4 grid at `(ox + 18, oy + 36)` (`290x116`, `29x29` cells) and Self 10x4 grid at `(ox + 18, oy + 252)` (`290x116`, `29x29` cells).
   */
  drawTradePanel(...args: Parameters<typeof drawTradePanelImpl>): ReturnType<typeof drawTradePanelImpl> {
    return (drawTradePanelImpl as any).apply(this, args)
  }

  /**
   * Convenience unified render entrypoint for headless/unit test verification.
   */
  render(ctx: CanvasRenderingContext2D, _font?: D2FontRenderer | null): void {
    const isEn = this.lang === 'ENG' || this.language === 'en'
    const fillTextSafe = (text: string, x: number, y: number, color = '#e8d090') => {
      ctx.fillStyle = color
      if (typeof ctx.fillText === 'function') {
        ctx.fillText(text, x, y)
      }
    }

    if (this._activePanel !== 'none') {
      this.renderActiveLeftPanel(ctx, this._activePanel, _font)
    }

    const npcSpeechMode =
      this.getEscapeMenuSettings?.().npcSpeech ?? this.escapeMenuFallbackSettings.npcSpeech
    const hideNpcSpeechText =
      npcSpeechMode === 'audioOnly' && this._npcSpeech?.standaloneMode === undefined
    if (this._npcSpeech && !hideNpcSpeechText) {
      ctx.fillStyle = 'rgba(12, 10, 8, 0.92)'
      ctx.fillRect(230, 140, 340, 156)
      ctx.strokeStyle = '#6c5838'
      ctx.strokeRect(230, 140, 340, 156)
      fillTextSafe(this._npcSpeech.npcName, 400, 164, '#e8c26b')
      for (let i = 0; i < this._npcSpeech.lines.length; i++) {
        fillTextSafe(this._npcSpeech.lines[i]!, 248, 190 + i * 18, '#ffffff')
      }
    } else if (this._npcMenu) {
      const menuOpts = this._npcMenu.options ?? []
      ctx.fillStyle = 'rgba(12, 10, 8, 0.92)'
      ctx.fillRect(300, 140, 200, 40 + menuOpts.length * 22)
      ctx.strokeStyle = '#6c5838'
      ctx.strokeRect(300, 140, 200, 40 + menuOpts.length * 22)
      const headerName = this._npcMenu.descriptor
        ? getLocalizedNpcName(this._npcMenu.descriptor, this.lang)
        : this._npcMenu.npcName
      fillTextSafe(headerName, 400, 162, '#e8c26b')
      for (let i = 0; i < menuOpts.length; i++) {
        const opt = menuOpts[i]!
        fillTextSafe(isEn ? opt.labelEn : opt.labelZh, 400, 186 + i * 21, '#ffffff')
      }
    }

    if (this.isDead) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.7)'
      ctx.fillRect(160, 220, 480, 120)
      fillTextSafe(
        lookupTbl('strYouHaveDied', this.lang) ?? (isEn ? 'YOU HAVE DIED' : '你已經死亡'),
        400,
        280,
        '#d02020',
      )
    }
  }

  get snapshot() {
    return {
      activePanel: this._activePanel,
      isDead: this.isDead,
      npcMenu: this._npcMenu
        ? {
            npcUnitId: this._npcMenu.npcUnitId ?? this._npcMenu.npcId ?? 0,
            npcHcIdx: this._npcMenu.descriptor?.hcIdx ?? 0,
            npcName: this._npcMenu.npcName,
            x: this._npcMenu.x,
            y: this._npcMenu.y,
            options: (this._npcMenu.options ?? []).map(o => o.id),
            talking: this._npcMenu.talking,
          }
        : null,
      npcSpeech: this._npcSpeech
        ? {
            npcHcIdx: this._npcSpeech.descriptor?.hcIdx ?? 0,
            text: this._npcSpeech.text,
            lines: this._npcSpeech.lines,
          }
        : null,
      merc: this.merc,
      mercHireList: this.mercHireList,
      partyMembers: this.partyMembers,
      trade: this.trade,
      questRewardItem: this.questRewardItem,
      language: this.language,
    }
  }
}
