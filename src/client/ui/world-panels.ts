/**
 * Diablo II v1.13c World & Extended UI Panels host facade (`src/client/ui/world-panels.ts`).
 *
 * Implements `WorldPanelsContext`, preserving all public fields, getters/setters, and
 * re-exports while delegating logic to `./world-panels/*` and `./panels/*`.
 */

import { getInventoryGoldLimit, getStashGoldLimit, STASH_GOLD_CAP } from '../../common/items/inventory-model.ts'
import type { UpgradeVerdict } from '../../common/items/item-comparison.ts'
import type { VendorTabId } from '../../common/items/vendor-types.ts'
import type { TownNpcServiceDescriptor } from '../../common/units/npc-table.ts'
import { getTblLang, type TblLang } from '../i18n/lang.ts'
import type { KeyBindingsConfig } from '../settings/client-settings.ts'
import { clampQuestActTab113c } from '../world/quest-log-state.ts'
import { D2FontRenderer, type D2ColorCode, type D2FontName } from './font.ts'
import {
  canPlayerUseUiItem,
  GRID_ITEM_BG_BLUE,
  GRID_ITEM_BG_GREEN,
  GRID_ITEM_BG_RED,
  resolveGridItemBackgroundFill,
  type GridPlacement,
  type InventoryPanel,
  type PlayerItemRequirementContext,
  type UiInventoryItem,
} from './inventory.ts'
import {
  drawEscapeMenuImpl,
  drawItemTooltipImpl,
  drawMonsterTargetBarImpl,
  type EscapeMenuRowIndex,
  type MonsterTargetHudInfo,
} from './panels/escape-monster-tooltip.ts'
import type {
  AutomapOptionsRowId,
  ControlsButtonId,
  EscapeMenuScreen,
  EscapeMenuSettingsPatch,
  EscapeMenuSettingsSnapshot,
} from './panels/escape-options-menu.ts'
import {
  assertHireDialogFontImpl,
  drawHireConfirmDialogImpl,
  drawHireMercDialogImpl,
  drawHireScrollbarImpl,
  drawMercenaryPanelImpl,
  drawNpcConfirmDialogImpl,
  drawNpcTransactionErrorModalImpl,
  handleHireMercClickImpl,
  handleHireMercMoveImpl,
  handleHireWheelImpl,
  handleNpcConfirmClickImpl,
  handleNpcConfirmMoveImpl,
  handleNpcTransactionErrorClickImpl,
  handleNpcTransactionErrorMoveImpl,
  isPointInHireMercDialogImpl,
  type NpcConfirmDialogState113c,
  type NpcConfirmDialogType113c,
  type NpcTransactionErrorModalState113c,
} from './panels/hireling-panel.ts'
import {
  drawActTabsImpl,
  drawLeftDockPanelImpl,
  drawUseItemPanelImpl,
  drawWrappedTextImpl,
  handleLeftDockClickImpl,
  handleMouseMoveImpl,
  renderActiveLeftPanelImpl,
} from './panels/left-dock-renderer.ts'
import {
  buildNpcMenuOptions,
  buildNpcTalkSubmenuOptions,
  clickNpcMenuOptionImpl,
  closeNpcSpeechImpl,
  drawNpcMenuImpl,
  getNpcMenuLayoutImpl,
  handleNpcMenuClickImpl,
  handleNpcMenuMoveImpl,
  handleNpcSpeechKeyDownImpl,
  handleNpcSpeechWheelImpl,
  isPointInNpcMenuImpl,
  openNpcMenuByNameImpl,
  openNpcMenuImpl,
  openNpcSpeechImpl,
  openStandaloneSpeechImpl,
  setLanguageImpl,
  type NpcMenuActionId,
  type NpcMenuContext,
  type NpcMenuOption,
  type NpcMenuState,
  type NpcSpeechState,
} from './panels/npc-dialog-menu.ts'
import {
  computeNpcMenuAnchor,
  resolveVendorButtonLayout,
  VENDOR_BUTTON_SPECS,
  VENDOR_STATUS_DURATION_MS,
  type VendorButtonKind,
  type VendorTradeState,
  type WorldPanelType,
} from './panels/panel-layout-constants.ts'
import {
  drawPartyPanelImpl,
  drawPendingTradeModalImpl,
  drawTradePanelImpl,
  getOrderedPartyRosterImpl,
  getPendingTradeModalLayoutImpl,
  handleActiveLeftPanelClickImpl,
  handlePartyPanelClickImpl,
  handlePendingTradeModalClickImpl,
  hitTestPartyControlImpl,
  isLocalPlayerInPartyImpl,
  isMemberInAnyPartyImpl,
  isMemberInLocalPartyImpl,
  resolvePartyActionCode,
  resolvePartyHoverTooltipLinesImpl,
  type HoveredPartyControl,
} from './panels/party-trade-panel.ts'
import {
  applyServerQuestFlagsImpl,
  applyServerQuestStateImpl,
  getActWaypoints,
  getQuestDisplayTextImpl,
  getQuestSpeechKeyImpl,
  isWaypointUnlockedImpl,
  lookupQuestStringImpl,
  resolveCanonicalQuestStateTextImpl,
  resolveRawQuestStatePrefixImpl,
  setUnlockedWaypointsImpl,
  type QuestEntry,
  type QuestTblLookup,
  type WaypointEntry,
} from './panels/quest-waypoint-data.ts'
import {
  autoPlaceInCubeImpl,
  autoPlaceInStashImpl,
  canFitInCubeImpl,
  canPlaceInCubeImpl,
  canPlaceInStashImpl,
  clearVendorShopImpl,
  clickCubeCellImpl,
  clickStashCellImpl,
  getCubeOverlapsImpl,
  getStashOverlapsImpl,
  getVendorButtonFrameImpl,
  hitTestCubeButtonImpl,
  hitTestVendorButtonSlotImpl,
  pollVendorTabLockExpiryImpl,
  quickTransferFromCubeImpl,
  quickTransferFromStashImpl,
  quickTransferToCubeImpl,
  quickTransferToStashImpl,
  selectVendorTabImpl,
  setVendorShopImpl,
  transmuteCubeImpl,
} from './panels/stash-cube-vendor-state.ts'
import type {
  CanGoToActPredicate,
  EscapeMenuFallbackSettings,
  HudHireCandidateView,
  HudMercEquipmentView,
  HudPartyMemberView,
  WorldPanelsContext,
} from './world-panels-context.ts'
import {
  assertValidWorldPanelUiImage,
  createOrLoadWorldPanelUiImage,
  drawWorldPanelItemSprite,
  getCachedWorldPanelImage,
  getOptionalCachedWorldPanelImage,
  getWorldPanelsItemsAtlasImage,
} from './world-panels/world-panels-assets.ts'
import {
  buildWorldPanelsSnapshot,
  cancelWorldPanelsCloseButton,
  confirmWorldPanelsQuestReward,
  createDefaultEscapeMenuFallbackSettings,
  dismissNpcConfirmDialogsImpl,
  ensureNpcGossipRotationForGameImpl,
  getQuestDisplayStateImpl,
  getWorldPanelsEffectivePlayerContext,
  isQuestActTabVisibleImpl,
  openNpcConfirmDialogImpl,
  openNpcTransactionErrorModalImpl,
  openWorldPanelsBarkscroll,
  openWorldPanelsRecipeScroll,
  prepareWorldPanelsRecipeScrollText,
  releaseWorldPanelsCloseButton,
  releaseWorldPanelsWaypointButton,
  renderWorldPanelsUnified,
  resetWorldPanelsContainerHoverState113c,
  setWorldPanelsNpcMenu,
  setWorldPanelsPlayerContext,
  visibleActTabCountImpl,
} from './world-panels/world-panels-init.ts'

export {
  STASH_GOLD_CAP, getInventoryGoldLimit, getStashGoldLimit,
  GRID_ITEM_BG_BLUE, GRID_ITEM_BG_GREEN, GRID_ITEM_BG_RED,
  canPlayerUseUiItem, resolveGridItemBackgroundFill,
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
export type { WorldPanelsContext }

export class WorldPanelsHud implements WorldPanelsContext {
  lang: TblLang = getTblLang()
  language: 'zh' | 'en' = getTblLang() === 'ENG' ? 'en' : 'zh'
  viewportWidth = 800
  viewportHeight = 600
  defaultFont = new D2FontRenderer()
  font: D2FontRenderer | null = null
  setFont(font: D2FontRenderer | null): void { this.font = font }
  npcScreenPositions = new Map<number, { x: number; y: number }>()
  resolveNpcScreenPosition: ((npcId: number) => { x: number; y: number } | null) | null = null
  /** @internal */
  _activePanel: WorldPanelType = 'none'
  isDead = false
  isHardcore?: boolean | undefined
  gameHardcore?: boolean | undefined
  canGoToAct?: CanGoToActPredicate | undefined
  cursorItem?: UiInventoryItem | null | undefined
  mercEquipped?: HudMercEquipmentView | null | undefined
  /** Kept as `any` for existing test/caller API compatibility; panels consume `WorldPanelsContext`. */
  merc: any = null
  hireList: readonly HudHireCandidateView[] = []
  mercHireList: readonly HudHireCandidateView[] = []
  hireScrollOffset = 0
  hireSelectedIndex = -1
  hireHoveredIndex: number | null = null
  replaceMercConfirmOpen = false
  replaceMercConfirmAnchor: { x: number; y: number } | null = null
  pendingHireCandidate: HudHireCandidateView | null = null
  hireConfirmHoveredOption: 0 | 1 | null = null
  npcConfirmDialog: NpcConfirmDialogState113c | null = null
  npcTransactionErrorModal: NpcTransactionErrorModalState113c | null = null
  hirelingTipPending = false
  /** @internal */
  _npcGossipSeedKey: string | null = null
  playerGold = 0
  hasDeadMercenary = false
  deadMercenaryReviveCost = 0
  partyMembers: HudPartyMemberView[] = []
  messageLogEntries: readonly { readonly kind?: string | undefined; readonly speaker?: string | undefined; readonly text: string; readonly color?: number | undefined; readonly font?: number | D2FontName | undefined; readonly createdAtMs?: number | undefined }[] = []
  messageLogScrollOffset = 0
  messageLogCloseHovered = false
  messageLogPressedArrow: 'up' | 'down' | null = null
  messageLogRepeatCounter = 0
  messageLogSelectedIndex = -1
  messageLogSelectable = false
  messageLogDefaultFont: D2FontName = 'fontingamechat'
  messageLogEntrySpacing = 2
  localPlayerId = 1
  localPlayerName = ''
  localPlayerClass: number | string = 1
  localPlayerLevel = 1
  localPartyId = 0xffff
  arenaFlags = 0
  hoveredPartyControl: HoveredPartyControl | null = null
  pressedPartyButton: { kind: 'leave' | 'partyBtn' | 'hostile' | 'loot' | 'mute' | 'ignore'; rowIndex?: number } | null = null
  /** Kept as `any` for existing test/caller API compatibility; panels consume `WorldPanelsContext`. */
  trade: any = null
  questRewardItem: UiInventoryItem | null = null
  activeNpcId: number | null = null
  hoveredMonster: MonsterTargetHudInfo | null = null

  // --- Callbacks ---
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
  onResurrect?: (() => void) | null | undefined
  onCloseNpc?: (() => void) | null | undefined
  onTradeAction?: ((action: number) => void) | null | undefined
  itemAcceptWaiting = false
  isInTown = false
  partySelfLevel: number | undefined = undefined
  itemAcceptClickStampMs = Number.NEGATIVE_INFINITY
  onMercEquipSlotClick: ((slot: number) => void) | null = null
  onHireMercClick: ((npcId: number, mercId: number) => void) | null = null
  onPartyActionClick: ((action: number, targetPlayerId: number) => void) | null = null
  onHostileToggleClick: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null = null
  onTradeButtonClick: ((buttonId: number, complement?: number) => void) | null = null
  onTradeGridClick: ((col: number, row: number, hitItem?: UiInventoryItem | null, isRightClick?: boolean) => void) | null = null
  onConfirmQuestRewardClick: ((itemId: number, npcId?: number) => void) | null = null
  onIneligibleArtisanItem: (() => void) | null = null
  onCloseActivePanel: (() => void) | null = null
  onNpcMenuAction: ((actionId: NpcMenuActionId, npcId: number, descriptor: TownNpcServiceDescriptor) => void) | null = null
  onNpcCancel: ((npcId: number) => void) | null = null
  onIdentifyAll: ((npcId: number, descriptor?: TownNpcServiceDescriptor) => void) | null = null
  onCloseNpcPanel: (() => void) | null = null
  onCloseNpcSpeech: (() => void) | null = null
  onPlayNpcSpeech: ((soundId: number) => void) | null = null

  // --- NPC menu, speech, quest, waypoint, escape & vendor state ---
  /** @internal */
  _npcMenu: NpcMenuState | null = null
  /** @internal */
  _hireOriginNpc: { descriptor: TownNpcServiceDescriptor; x: number; y: number; npcId: number; context?: NpcMenuContext | undefined } | null = null
  /** @internal */
  _npcSpeech: NpcSpeechState | null = null
  /** @internal */
  _speechOpenedDuringAction = false
  /** @internal */
  _npcGossipCursor = new Map<number, number>()
  selectedActTab = 1
  selectedQuestIdx = -1
  showWeaponDamageFormula = false
  showRuneNumbers = false
  showItemStatRanges = false
  onDefaultClose: (() => void) | null = null
  onDefaultWaypointTeleport: ((act: number, slug: string, levelId: number) => void) | null = null
  onReplayQuestSpeech: ((speechKey: string) => void) | null = null
  onQuestActTabSelected: ((act0: number) => number) | null = null
  onQuestSlotSelected: ((act0: number, slot: number) => void) | null = null
  onFlushQuestAnimations: ((act0: number) => void) | null = null
  onQuestAnimationAck: ((fidx: number) => void) | null = null
  onPlayUiSound: ((soundId: number) => void) | null = null
  hoveredQuestButton: 'speech' | 'close' | null = null
  pressedQuestButton: 'speech' | 'close' | null = null
  pressedQuestSlot: number | null = null
  questSpeaking = false
  readonly questAnimFrames = new Int32Array(6)
  readonly questAnimLastTickMs = new Float64Array(6)
  readonly questDisplayStates = new Map<string, 0 | 1 | 2 | 3>()
  pendingCloseRelease: { space: 'dock' | 'viewport'; contains: (x: number, y: number) => boolean; fire: () => void } | null = null
  pressedCloseKind: string | null = null
  pressedStashGoldButton = false
  vendorDefaultTabLockUntilMs = 0
  vendorTabRefreshPending = false
  stashGold = 0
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
  escapeMenuFallbackSettings: EscapeMenuFallbackSettings = createDefaultEscapeMenuFallbackSettings()
  getEscapeMenuSettings: (() => Partial<EscapeMenuSettingsSnapshot>) | null = null
  onUpdateEscapeMenuSettings: ((patch: EscapeMenuSettingsPatch) => void) | null = null
  onToggleEscapeMenuFullscreen: (() => void) | null = null
  onAutomapOptionChanged: ((rowId: AutomapOptionsRowId) => void) | null = null
  lastTooltipRect: { bx: number; by: number; boxW: number; boxH: number } | null = null
  activeVendorDescriptor: TownNpcServiceDescriptor | null = null
  vendorMode: 'trade' | 'gamble' = 'trade'
  activeVendorTab: VendorTabId = 'armor'
  vendorNpcId: number | null = null
  vendorRepairAllCost: number | null = null
  vendorCharLevel = 1
  vendorPlayerStats: PlayerItemRequirementContext = { level: 1, str: 0, dex: 0 }
  vendorTradeState: VendorTradeState = 'idle'
  hoveredVendorButtonSlot: 0 | 1 | 2 | 3 | null = null
  pressedMomentarySlot: 0 | 1 | 2 | 3 | null = null
  hoveredCubeButton: 'transmute' | 'close' | null = null
  pressedCubeButton: 'transmute' | 'close' | null = null
  activePlayerInventory: InventoryPanel | null = null
  vendorStatusMsg: { text: string; color: D2ColorCode; untilMs: number } | null = null
  hoveredVendorItem: { item: UiInventoryItem; x: number; y: number; col: number; row: number } | null = null
  vendorTabPlacements: Record<VendorTabId, GridPlacement[]> = { armor: [], weapons1: [], weapons2: [], misc: [] }
  gamblePlacements: GridPlacement[] = []
  playerContextSeq = 0
  barkscrollDeciphered = false
  cairnStoneOrder: readonly [number, number, number, number, number] | null = null
  barkscrollAnimFrame = 0
  barkscrollLastTickMs: number | null = null
  barkscrollSoundPlayedMask = 0
  recipeScrollText: string | null = null
  recipeScrollColor = 0
  questStatuses = new Map<string, 'completed' | 'active' | 'locked'>()
  tombOffset: number | null = null
  hasServerQuestState = false
  serverQuestFlags: number[] = []
  uninterruptableState = false
  lastValidStashFootprint: unknown = null
  lastValidCubeFootprint: unknown = null
  lastValidTradeFootprint: unknown = null
  serverGameQuestFlags: number[] = []
  serverQuestStatusBytes: number[] = []
  denMonstersRemaining = 0
  questBarbsRemaining = 0
  questTblLookup?: QuestTblLookup | undefined
  questStringTableChain?: { get(key: string): string | undefined } | null | undefined

  // --- Cached UI images ---
  cachedQuestsAtlasImg: HTMLImageElement | null = null
  cachedBoxPiecesImg: HTMLImageElement | null = null
  cachedTextSlidImg: HTMLImageElement | null = null
  cachedMiniConvertImg: HTMLImageElement | null = null
  cachedWaypointIconsImg: HTMLImageElement | null = null
  cachedItemsAtlasImg: HTMLImageElement | null = null
  cachedQuestTabsImg: HTMLImageElement | null = null
  cachedQuestTabsClassicImg: HTMLImageElement | null = null
  cachedQuestSocketsImg: HTMLImageElement | null = null
  cachedQuestLastImg: HTMLImageElement | null = null
  cachedScroinBgImg: HTMLImageElement | null = null
  cachedScroinRunesImg: HTMLImageElement | null = null
  cachedScroinGlowImg: HTMLImageElement | null = null
  cachedHoradricBgImg: HTMLImageElement | null = null
  cachedUpgradeBgImg: HTMLImageElement | null = null
  cachedInvpsImg: HTMLImageElement | null = null
  cachedRecipeScrollBgImg: HTMLImageElement | null = null
  cachedWaypointTabsImg: HTMLImageElement | null = null
  cachedWaypointTabsClassicImg: HTMLImageElement | null = null
  cachedMercBgImg: HTMLImageElement | null = null
  cachedInvArmorImg: HTMLImageElement | null = null
  cachedInvHelmGloveImg: HTMLImageElement | null = null
  cachedInvWeaponsImg: HTMLImageElement | null = null
  cachedBuySellBtnImg: HTMLImageElement | null = null
  cachedTradeBgImg: HTMLImageElement | null = null
  cachedGoldCoinBtnImg: HTMLImageElement | null = null
  cachedPartyBgImg: HTMLImageElement | null = null
  cachedPartyButtonsImg: HTMLImageElement | null = null
  cachedPartyBoxesImg: HTMLImageElement | null = null
  cachedPartyBarImg: HTMLImageElement | null = null

  // --- Container & waypoint state ---
  stashItems: GridPlacement[] = []
  hoveredStashItem: { item: UiInventoryItem; x: number; y: number } | null = null
  cubeItems: GridPlacement[] = []
  hoveredCubeItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredMercItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredMercBodyLoc: 1 | 3 | 4 | 5 | null = null
  lastMouse: { x: number; y: number } | null = null
  gameExpansion = true
  hoveredTradeItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredTradeButton: 'partnerAccept' | 'selfAccept' | 'cancel' | 'gold' | null = null
  pressedTradeButton: 'selfAccept' | 'cancel' | 'gold' | null = null
  hoveredStashButton: 'gold' | 'close' | null = null
  hoveredWaypointClose = false
  hoveredMercClose = false
  hoveredQuestRewardItem: { item: UiInventoryItem; x: number; y: number } | null = null
  hoveredWaypointIdx: number | null = null
  pressedWaypointIdx: number | null = null
  pendingWaypointRelease: { contains: (x: number, y: number) => boolean; fire: () => void } | null = null
  currentWaypointId: number | null = null
  currentLevelId: number | null = null
  waypointUnlockedOverrides = new Map<number, boolean>()
  hoveredUseItemButton: 0 | 1 | null = null
  pressedUseItemButton: 0 | 1 | null = null

  // --- Accessors & lifecycle helpers ---
  get activePanel(): WorldPanelType { return this._activePanel }
  set activePanel(val: WorldPanelType) { this._activePanel = val }
  get npcMenu(): NpcMenuState | null { return this._npcMenu }
  set npcMenu(val: NpcMenuState | null) { setWorldPanelsNpcMenu(this, val) }
  get npcSpeech(): NpcSpeechState | null { return this._npcSpeech }
  set npcSpeech(val: NpcSpeechState | null) { this._npcSpeech = val }
  get selectedWaypointAct(): number { return this.selectedActTab }
  set selectedWaypointAct(act: number) { this.selectedActTab = act }
  get selectedQuestAct(): number { return this.selectedActTab }
  set selectedQuestAct(act: number) { this.selectedActTab = act }
  get repairAllCost(): number { return this.vendorRepairAllCost ?? 0 }
  set repairAllCost(value: number | null) { this.vendorRepairAllCost = value }
  get repairCursorMode(): boolean { return this.vendorTradeState === 'repair' }
  set repairCursorMode(val: boolean) { this.vendorTradeState = val ? 'repair' : 'idle' }
  scrollMessageLog(deltaLines: number): void { this.messageLogScrollOffset = Math.max(0, this.messageLogScrollOffset + deltaLines) }
  ensureNpcGossipRotationForGame(seedLo: number, seedHi = 0): void { ensureNpcGossipRotationForGameImpl(this, seedLo, seedHi) }
  resetNpcGossipRotation(): void { this._npcGossipSeedKey = null; this._npcGossipCursor.clear() }
  openNpcConfirmDialog(opts: {
    readonly type: NpcConfirmDialogType113c
    readonly itemName?: string | undefined
    readonly cost?: number | undefined
    readonly anchorX?: number | undefined
    readonly anchorY?: number | undefined
    readonly onConfirm?: (() => void) | undefined
    readonly onCancel?: (() => void) | undefined
  }): void { openNpcConfirmDialogImpl(this, opts) }
  dismissNpcConfirmDialogs(): void { dismissNpcConfirmDialogsImpl(this) }
  openNpcTransactionErrorModal(text: string, opts?: {
      readonly anchorX?: number | undefined
      readonly anchorY?: number | undefined
      readonly fromShop?: boolean | undefined
      readonly onDismiss?: (() => void) | undefined
    }): void { openNpcTransactionErrorModalImpl(this, text, opts) }
  hasPendingCloseRelease(): boolean { return this.pendingCloseRelease !== null }
  latchCloseButton(kind: string, space: 'dock' | 'viewport', contains: (x: number, y: number) => boolean, fire: () => void): boolean {
    this.pendingCloseRelease = { space, contains, fire }; this.pressedCloseKind = kind; return true
  }
  releaseCloseButton(dockX: number, dockY: number, viewportX = dockX, viewportY = dockY): boolean { return releaseWorldPanelsCloseButton(this, dockX, dockY, viewportX, viewportY) }
  cancelCloseButton(): void { cancelWorldPanelsCloseButton(this) }
  resetQuestAnimTimers(): void { this.questAnimFrames.fill(0); this.questAnimLastTickMs.fill(0) }
  isQuestActTabVisible113c(act1Based: number): boolean { return isQuestActTabVisibleImpl(this, act1Based) }
  clampQuestActTab113c(act1Based: number): number { return clampQuestActTab113c(act1Based - 1, this.serverQuestFlags, this.gameExpansion) + 1 }
  getQuestDisplayState(quest: QuestEntry): 0 | 1 | 2 | 3 { return getQuestDisplayStateImpl(this, quest) }
  releaseWaypointButton(dockX: number, dockY: number): boolean { return releaseWorldPanelsWaypointButton(this, dockX, dockY) }
  visibleActTabCount(): number { return visibleActTabCountImpl(this) }
  getStashMaxGold(level?: number): number { return getStashGoldLimit(level) }
  setPlayerContext(ctx: Partial<PlayerItemRequirementContext>): void { setWorldPanelsPlayerContext(this, ctx) }
  getEffectivePlayerContext(): PlayerItemRequirementContext { return getWorldPanelsEffectivePlayerContext(this) }
  canPlayerUseVendorItem(item: UiInventoryItem): boolean { return canPlayerUseUiItem(item, this.getEffectivePlayerContext(), this.vendorMode) }
  releaseMomentaryVendorButton(): void { this.pressedMomentarySlot = null; this.pressedCubeButton = null }
  isVendorTabPresent(tabId: VendorTabId): boolean { return this.vendorMode !== 'gamble' && this.vendorTabPlacements[tabId].length > 0 }
  getActiveVendorButtonLayout(): readonly VendorButtonKind[] { return this.activeVendorDescriptor ? resolveVendorButtonLayout(this.activeVendorDescriptor.hcIdx, this.vendorMode) : [] }
  getActiveVendorCursorFrame(): number | null { return this.vendorTradeState === 'idle' ? null : VENDOR_BUTTON_SPECS[this.vendorTradeState].cursorFrame }
  showVendorStatus(text: string, color: D2ColorCode = 'gold', nowMs = performance.now()): void { this.vendorStatusMsg = { text, color, untilMs: nowMs + VENDOR_STATUS_DURATION_MS } }
  setNpcScreenPosition(npcId: number, x: number, y: number): void { this.npcScreenPositions.set(npcId, { x, y }) }
  openNpcMenuAtUnitScreen(descriptor: TownNpcServiceDescriptor, npcScreenX: number, npcScreenY: number, npcId: number | null = null, context?: NpcMenuContext): void {
    const anchor = computeNpcMenuAnchor(npcScreenX, npcScreenY); this.openNpcMenu(descriptor, anchor.x, anchor.y, npcId, context)
  }
  buildNpcMenuOptions(descriptor: TownNpcServiceDescriptor, context?: NpcMenuContext): readonly NpcMenuOption[] { return buildNpcMenuOptions(descriptor, context) }
  buildNpcTalkSubmenuOptions(descriptor: TownNpcServiceDescriptor, context?: NpcMenuContext): readonly NpcMenuOption[] { return buildNpcTalkSubmenuOptions(descriptor, context) }
  openBarkscroll(deciphered: boolean, stoneOrder?: readonly number[] | null): void { openWorldPanelsBarkscroll(this, deciphered, stoneOrder) }
  prepareRecipeScrollText(text?: string, color?: number): boolean { return prepareWorldPanelsRecipeScrollText(this, text, color) }
  openRecipeScroll(text?: string, color?: number): boolean { return openWorldPanelsRecipeScroll(this, text, color) }
  confirmQuestReward(arg0?: number | 'imbue' | 'add_sockets' | 'personalize' | 'orifice', arg1?: number): boolean { return confirmWorldPanelsQuestReward(this, arg0, arg1) }
  requireRepairAllCost(): number {
    if (this.vendorRepairAllCost === null) throw new Error('WorldPanelsHud: Repair All cost not provided (HudModel needs a VendorRepairAllFn)')
    return this.vendorRepairAllCost
  }
  getActiveVendorPlacements(): GridPlacement[] { return this.vendorMode === 'gamble' ? this.gamblePlacements : (this.vendorTabPlacements[this.activeVendorTab] ?? []) }
  getQuestStatus(quest: QuestEntry): 'completed' | 'active' | 'locked' { return this.questStatuses.get(quest.id) ?? quest.status }
  setQuestStatus(questId: string, status: 'completed' | 'active' | 'locked'): void {
    this.questStatuses.set(questId, status); this.questDisplayStates.set(questId, status === 'completed' ? 1 : status === 'active' ? 3 : 2)
  }
  setQuestTblLookup(lookup: QuestTblLookup | null | undefined): void { this.questTblLookup = lookup ?? undefined }
  setQuestStringTableChain(chain: { get(key: string): string | undefined } | null | undefined): void { this.questStringTableChain = chain ?? undefined }
  resetContainerHoverState113c(): void { resetWorldPanelsContainerHoverState113c(this) }
  setWaypointUnlocked(waypointId: number, unlocked: boolean): void { this.waypointUnlockedOverrides.set(waypointId, unlocked) }
  clearWaypointUnlockedOverrides(): void { this.waypointUnlockedOverrides.clear() }
  setCurrentWaypoint(waypointId: number | null, levelId?: number | null): void { this.currentWaypointId = waypointId; if (levelId !== undefined) this.currentLevelId = levelId }
  setCurrentLevel(levelId: number | null): void { this.currentLevelId = levelId }
  isCurrentWaypoint(wp: WaypointEntry): boolean {
    if (this.currentWaypointId !== null && this.currentWaypointId !== undefined && wp.waypointId === this.currentWaypointId) return true
    if (this.currentLevelId !== null && this.currentLevelId !== undefined && wp.levelId === this.currentLevelId) return true
    return false
  }
  getWaypointsForAct(act = this.selectedActTab): Array<WaypointEntry & { unlocked: boolean }> {
    return getActWaypoints(act).map((wp) => ({ ...wp, unlocked: this.isWaypointUnlocked(wp) }))
  }
  resolvePartyActionCode(member:
      | {
          readonly relationship?: number | string | undefined
          readonly partyState?: number | string | undefined
          readonly partyId?: number | undefined
        }
      | null
      | undefined): 0x06 | 0x07 | 0x08 | 0x09 { return resolvePartyActionCode(member) }

  // --- Lazy UI image getters & item sprite drawing ---
  createOrLoadUiImage(manifestUrl: string | undefined, keyName: string): HTMLImageElement { return createOrLoadWorldPanelUiImage(manifestUrl, keyName) }
  assertValidUiImage(img: HTMLImageElement | null | undefined, label: string): HTMLImageElement { return assertValidWorldPanelUiImage(img, label) }
  drawItemSprite(ctx: CanvasRenderingContext2D, item: UiInventoryItem, x: number, y: number, w: number, h: number, atlas?: HTMLImageElement | null, isHovered?: boolean): void { drawWorldPanelItemSprite(this, ctx, item, x, y, w, h, atlas, isHovered) }
  getQuestsAtlasImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedQuestsAtlasImg', 'questsAtlas') }
  getBoxPiecesImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedBoxPiecesImg', 'boxPieces') }
  getTextSlidImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedTextSlidImg', 'textslid') }
  getMiniConvertImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedMiniConvertImg', 'miniConvert') }
  getWaypointIconsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedWaypointIconsImg', 'waypointIcons') }
  getItemsAtlasImage(): HTMLImageElement { return getWorldPanelsItemsAtlasImage(this) }
  getQuestTabsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedQuestTabsImg', 'questTabs') }
  getClassicQuestTabsImage(): HTMLImageElement | null { return getOptionalCachedWorldPanelImage(this, 'cachedQuestTabsClassicImg', 'questTabsClassic') }
  getQuestSocketsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedQuestSocketsImg', 'questSockets') }
  getQuestLastImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedQuestLastImg', 'questLast') }
  getScroinBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedScroinBgImg', 'scroinBg') }
  getScroinRunesImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedScroinRunesImg', 'scroinRunes') }
  getScroinGlowImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedScroinGlowImg', 'scroinGlow') }
  getHoradricBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedHoradricBgImg', 'horadricBg') }
  getUpgradeBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedUpgradeBgImg', 'upgradeBg') }
  getInvpsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedInvpsImg', 'invps') }
  getRecipeScrollBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedRecipeScrollBgImg', 'recipeScrollBg') }
  getWaypointTabsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedWaypointTabsImg', 'waypointTabs') }
  getClassicWaypointTabsImage(): HTMLImageElement | null { return getOptionalCachedWorldPanelImage(this, 'cachedWaypointTabsClassicImg', 'waypointTabsClassic') }
  getMercBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedMercBgImg', 'mercBg') }
  getInvArmorImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedInvArmorImg', 'invArmor') }
  getInvHelmGloveImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedInvHelmGloveImg', 'invHelmGlove') }
  getInvWeaponsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedInvWeaponsImg', 'invWeapons') }
  getBuySellBtnImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedBuySellBtnImg', 'buySellBtn') }
  getTradeBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedTradeBgImg', 'tradeBg') }
  getGoldCoinBtnImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedGoldCoinBtnImg', 'goldCoinBtn') }
  getPartyBgImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedPartyBgImg', 'partyBg') }
  getPartyButtonsImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedPartyButtonsImg', 'partyButtons') }
  getPartyBoxesImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedPartyBoxesImg', 'partyBoxes') }
  getPartyBarImage(): HTMLImageElement { return getCachedWorldPanelImage(this, 'cachedPartyBarImg', 'partyBar') }

  // --- Delegated panel implementations ---
  hitTestCubeButton(...args: Parameters<typeof hitTestCubeButtonImpl>): ReturnType<typeof hitTestCubeButtonImpl> { return hitTestCubeButtonImpl.apply(this, args) }
  selectVendorTab(...args: Parameters<typeof selectVendorTabImpl>): ReturnType<typeof selectVendorTabImpl> { return selectVendorTabImpl.apply(this, args) }
  pollVendorTabLockExpiry(...args: Parameters<typeof pollVendorTabLockExpiryImpl>): ReturnType<typeof pollVendorTabLockExpiryImpl> { return pollVendorTabLockExpiryImpl.apply(this, args) }
  hitTestVendorButtonSlot(...args: Parameters<typeof hitTestVendorButtonSlotImpl>): ReturnType<typeof hitTestVendorButtonSlotImpl> { return hitTestVendorButtonSlotImpl.apply(this, args) }
  getVendorButtonFrame(...args: Parameters<typeof getVendorButtonFrameImpl>): ReturnType<typeof getVendorButtonFrameImpl> { return getVendorButtonFrameImpl.apply(this, args) }
  setLanguage(...args: Parameters<typeof setLanguageImpl>): ReturnType<typeof setLanguageImpl> { return setLanguageImpl.apply(this, args) }
  openNpcSpeech(...args: Parameters<typeof openNpcSpeechImpl>): ReturnType<typeof openNpcSpeechImpl> { return openNpcSpeechImpl.apply(this, args) }
  openStandaloneSpeech(...args: Parameters<typeof openStandaloneSpeechImpl>): ReturnType<typeof openStandaloneSpeechImpl> { return openStandaloneSpeechImpl.apply(this, args) }
  closeNpcSpeech(...args: Parameters<typeof closeNpcSpeechImpl>): ReturnType<typeof closeNpcSpeechImpl> { return closeNpcSpeechImpl.apply(this, args) }
  handleNpcSpeechWheel(...args: Parameters<typeof handleNpcSpeechWheelImpl>): ReturnType<typeof handleNpcSpeechWheelImpl> { return handleNpcSpeechWheelImpl.apply(this, args) }
  handleNpcSpeechKeyDown(...args: Parameters<typeof handleNpcSpeechKeyDownImpl>): ReturnType<typeof handleNpcSpeechKeyDownImpl> { return handleNpcSpeechKeyDownImpl.apply(this, args) }
  openNpcMenu(...args: Parameters<typeof openNpcMenuImpl>): ReturnType<typeof openNpcMenuImpl> { return openNpcMenuImpl.apply(this, args) }
  openNpcMenuByName(...args: Parameters<typeof openNpcMenuByNameImpl>): ReturnType<typeof openNpcMenuByNameImpl> { return openNpcMenuByNameImpl.apply(this, args) }
  clickNpcMenuOption(...args: Parameters<typeof clickNpcMenuOptionImpl>): ReturnType<typeof clickNpcMenuOptionImpl> { return clickNpcMenuOptionImpl.apply(this, args) }
  setVendorShop(...args: Parameters<typeof setVendorShopImpl>): ReturnType<typeof setVendorShopImpl> { return setVendorShopImpl.apply(this, args) }
  clearVendorShop(...args: Parameters<typeof clearVendorShopImpl>): ReturnType<typeof clearVendorShopImpl> { return clearVendorShopImpl.apply(this, args) }
  applyServerQuestFlags(...args: Parameters<typeof applyServerQuestFlagsImpl>): ReturnType<typeof applyServerQuestFlagsImpl> { return applyServerQuestFlagsImpl.apply(this, args) }
  applyServerQuestState(...args: Parameters<typeof applyServerQuestStateImpl>): ReturnType<typeof applyServerQuestStateImpl> { return applyServerQuestStateImpl.apply(this, args) }
  lookupQuestString(...args: Parameters<typeof lookupQuestStringImpl>): ReturnType<typeof lookupQuestStringImpl> { return lookupQuestStringImpl.apply(this, args) }
  resolveCanonicalQuestStateText(...args: Parameters<typeof resolveCanonicalQuestStateTextImpl>): ReturnType<typeof resolveCanonicalQuestStateTextImpl> { return resolveCanonicalQuestStateTextImpl.apply(this, args) }
  resolveRawQuestStatePrefix(...args: Parameters<typeof resolveRawQuestStatePrefixImpl>): ReturnType<typeof resolveRawQuestStatePrefixImpl> { return resolveRawQuestStatePrefixImpl.apply(this, args) }
  getQuestSpeechKey(...args: Parameters<typeof getQuestSpeechKeyImpl>): ReturnType<typeof getQuestSpeechKeyImpl> { return getQuestSpeechKeyImpl.apply(this, args) }
  getQuestDisplayText(...args: Parameters<typeof getQuestDisplayTextImpl>): ReturnType<typeof getQuestDisplayTextImpl> { return getQuestDisplayTextImpl.apply(this, args) }
  isWaypointUnlocked(...args: Parameters<typeof isWaypointUnlockedImpl>): ReturnType<typeof isWaypointUnlockedImpl> { return isWaypointUnlockedImpl.apply(this, args) }
  setUnlockedWaypoints(...args: Parameters<typeof setUnlockedWaypointsImpl>): ReturnType<typeof setUnlockedWaypointsImpl> { return setUnlockedWaypointsImpl.apply(this, args) }
  getStashOverlaps(...args: Parameters<typeof getStashOverlapsImpl>): ReturnType<typeof getStashOverlapsImpl> { return getStashOverlapsImpl.apply(this, args) }
  canPlaceInStash(...args: Parameters<typeof canPlaceInStashImpl>): ReturnType<typeof canPlaceInStashImpl> { return canPlaceInStashImpl.apply(this, args) }
  autoPlaceInStash(...args: Parameters<typeof autoPlaceInStashImpl>): ReturnType<typeof autoPlaceInStashImpl> { return autoPlaceInStashImpl.apply(this, args) }
  clickStashCell(...args: Parameters<typeof clickStashCellImpl>): ReturnType<typeof clickStashCellImpl> { return clickStashCellImpl.apply(this, args) }
  quickTransferToStash(...args: Parameters<typeof quickTransferToStashImpl>): ReturnType<typeof quickTransferToStashImpl> { return quickTransferToStashImpl.apply(this, args) }
  quickTransferFromStash(...args: Parameters<typeof quickTransferFromStashImpl>): ReturnType<typeof quickTransferFromStashImpl> { return quickTransferFromStashImpl.apply(this, args) }
  getCubeOverlaps(...args: Parameters<typeof getCubeOverlapsImpl>): ReturnType<typeof getCubeOverlapsImpl> { return getCubeOverlapsImpl.apply(this, args) }
  canPlaceInCube(...args: Parameters<typeof canPlaceInCubeImpl>): ReturnType<typeof canPlaceInCubeImpl> { return canPlaceInCubeImpl.apply(this, args) }
  canFitInCube(...args: Parameters<typeof canFitInCubeImpl>): ReturnType<typeof canFitInCubeImpl> { return canFitInCubeImpl.apply(this, args) }
  autoPlaceInCube(...args: Parameters<typeof autoPlaceInCubeImpl>): ReturnType<typeof autoPlaceInCubeImpl> { return autoPlaceInCubeImpl.apply(this, args) }
  clickCubeCell(...args: Parameters<typeof clickCubeCellImpl>): ReturnType<typeof clickCubeCellImpl> { return clickCubeCellImpl.apply(this, args) }
  transmuteCube(...args: Parameters<typeof transmuteCubeImpl>): ReturnType<typeof transmuteCubeImpl> { return transmuteCubeImpl.apply(this, args) }
  quickTransferToCube(...args: Parameters<typeof quickTransferToCubeImpl>): ReturnType<typeof quickTransferToCubeImpl> { return quickTransferToCubeImpl.apply(this, args) }
  quickTransferFromCube(...args: Parameters<typeof quickTransferFromCubeImpl>): ReturnType<typeof quickTransferFromCubeImpl> { return quickTransferFromCubeImpl.apply(this, args) }
  handleMouseMove(...args: Parameters<typeof handleMouseMoveImpl>): ReturnType<typeof handleMouseMoveImpl> { return handleMouseMoveImpl.apply(this, args) }
  getNpcMenuLayout(...args: Parameters<typeof getNpcMenuLayoutImpl>): ReturnType<typeof getNpcMenuLayoutImpl> { return getNpcMenuLayoutImpl.apply(this, args) }
  isPointInNpcMenu(...args: Parameters<typeof isPointInNpcMenuImpl>): ReturnType<typeof isPointInNpcMenuImpl> { return isPointInNpcMenuImpl.apply(this, args) }
  handleNpcMenuMove(...args: Parameters<typeof handleNpcMenuMoveImpl>): ReturnType<typeof handleNpcMenuMoveImpl> { return handleNpcMenuMoveImpl.apply(this, args) }
  handleNpcMenuClick(...args: Parameters<typeof handleNpcMenuClickImpl>): ReturnType<typeof handleNpcMenuClickImpl> { return handleNpcMenuClickImpl.apply(this, args) }
  handleLeftDockClick(...args: Parameters<typeof handleLeftDockClickImpl>): ReturnType<typeof handleLeftDockClickImpl> { return handleLeftDockClickImpl.apply(this, args) }
  drawLeftDockPanel(...args: Parameters<typeof drawLeftDockPanelImpl>): ReturnType<typeof drawLeftDockPanelImpl> { return drawLeftDockPanelImpl.apply(this, args) }
  drawNpcMenu(...args: Parameters<typeof drawNpcMenuImpl>): ReturnType<typeof drawNpcMenuImpl> { return drawNpcMenuImpl.apply(this, args) }
  isPointInHireMercDialog(...args: Parameters<typeof isPointInHireMercDialogImpl>): ReturnType<typeof isPointInHireMercDialogImpl> { return isPointInHireMercDialogImpl.apply(this, args) }
  handleHireMercMove(...args: Parameters<typeof handleHireMercMoveImpl>): ReturnType<typeof handleHireMercMoveImpl> { return handleHireMercMoveImpl.apply(this, args) }
  handleHireWheel(...args: Parameters<typeof handleHireWheelImpl>): ReturnType<typeof handleHireWheelImpl> { return handleHireWheelImpl.apply(this, args) }
  handleHireMercClick(...args: Parameters<typeof handleHireMercClickImpl>): ReturnType<typeof handleHireMercClickImpl> { return handleHireMercClickImpl.apply(this, args) }
  assertHireDialogFont(...args: Parameters<typeof assertHireDialogFontImpl>): ReturnType<typeof assertHireDialogFontImpl> { return assertHireDialogFontImpl.apply(this, args) }
  drawHireMercDialog(...args: Parameters<typeof drawHireMercDialogImpl>): ReturnType<typeof drawHireMercDialogImpl> { return drawHireMercDialogImpl.apply(this, args) }
  drawHireScrollbar(...args: Parameters<typeof drawHireScrollbarImpl>): ReturnType<typeof drawHireScrollbarImpl> { return drawHireScrollbarImpl.apply(this, args) }
  drawHireConfirmDialog(...args: Parameters<typeof drawHireConfirmDialogImpl>): ReturnType<typeof drawHireConfirmDialogImpl> { return drawHireConfirmDialogImpl.apply(this, args) }
  drawNpcConfirmDialog(...args: Parameters<typeof drawNpcConfirmDialogImpl>): ReturnType<typeof drawNpcConfirmDialogImpl> { return drawNpcConfirmDialogImpl.apply(this, args) }
  handleNpcConfirmMove(...args: Parameters<typeof handleNpcConfirmMoveImpl>): ReturnType<typeof handleNpcConfirmMoveImpl> { return handleNpcConfirmMoveImpl.apply(this, args) }
  handleNpcConfirmClick(...args: Parameters<typeof handleNpcConfirmClickImpl>): ReturnType<typeof handleNpcConfirmClickImpl> { return handleNpcConfirmClickImpl.apply(this, args) }
  drawNpcTransactionErrorModal(...args: Parameters<typeof drawNpcTransactionErrorModalImpl>): ReturnType<typeof drawNpcTransactionErrorModalImpl> { return drawNpcTransactionErrorModalImpl.apply(this, args) }
  handleNpcTransactionErrorMove(...args: Parameters<typeof handleNpcTransactionErrorMoveImpl>): ReturnType<typeof handleNpcTransactionErrorMoveImpl> { return handleNpcTransactionErrorMoveImpl.apply(this, args) }
  handleNpcTransactionErrorClick(...args: Parameters<typeof handleNpcTransactionErrorClickImpl>): ReturnType<typeof handleNpcTransactionErrorClickImpl> { return handleNpcTransactionErrorClickImpl.apply(this, args) }
  drawActTabs(...args: Parameters<typeof drawActTabsImpl>): ReturnType<typeof drawActTabsImpl> { return drawActTabsImpl.apply(this, args) }
  drawWrappedText(...args: Parameters<typeof drawWrappedTextImpl>): ReturnType<typeof drawWrappedTextImpl> { return drawWrappedTextImpl.apply(this, args) }
  drawMonsterTargetBar(...args: Parameters<typeof drawMonsterTargetBarImpl>): ReturnType<typeof drawMonsterTargetBarImpl> { return drawMonsterTargetBarImpl.apply(this, args) }
  drawItemTooltip(...args: Parameters<typeof drawItemTooltipImpl>): ReturnType<typeof drawItemTooltipImpl> { return drawItemTooltipImpl.apply(this, args) }
  drawEscapeMenu(...args: Parameters<typeof drawEscapeMenuImpl>): ReturnType<typeof drawEscapeMenuImpl> { return drawEscapeMenuImpl.apply(this, args) }
  getPendingTradeModalLayout(...args: Parameters<typeof getPendingTradeModalLayoutImpl>): ReturnType<typeof getPendingTradeModalLayoutImpl> { return getPendingTradeModalLayoutImpl.apply(this, args) }
  handlePendingTradeModalClick(...args: Parameters<typeof handlePendingTradeModalClickImpl>): ReturnType<typeof handlePendingTradeModalClickImpl> { return handlePendingTradeModalClickImpl.apply(this, args) }
  handleActiveLeftPanelClick(...args: Parameters<typeof handleActiveLeftPanelClickImpl>): ReturnType<typeof handleActiveLeftPanelClickImpl> { return handleActiveLeftPanelClickImpl.apply(this, args) }
  isMemberInLocalParty(...args: Parameters<typeof isMemberInLocalPartyImpl>): ReturnType<typeof isMemberInLocalPartyImpl> { return isMemberInLocalPartyImpl.apply(this, args) }
  isMemberInAnyParty(...args: Parameters<typeof isMemberInAnyPartyImpl>): ReturnType<typeof isMemberInAnyPartyImpl> { return isMemberInAnyPartyImpl.apply(this, args) }
  isLocalPlayerInParty(...args: Parameters<typeof isLocalPlayerInPartyImpl>): ReturnType<typeof isLocalPlayerInPartyImpl> { return isLocalPlayerInPartyImpl.apply(this, args) }
  getOrderedPartyRoster(...args: Parameters<typeof getOrderedPartyRosterImpl>): ReturnType<typeof getOrderedPartyRosterImpl> { return getOrderedPartyRosterImpl.apply(this, args) }
  hitTestPartyControl(...args: Parameters<typeof hitTestPartyControlImpl>): ReturnType<typeof hitTestPartyControlImpl> { return hitTestPartyControlImpl.apply(this, args) }
  resolvePartyHoverTooltipLines(...args: Parameters<typeof resolvePartyHoverTooltipLinesImpl>): ReturnType<typeof resolvePartyHoverTooltipLinesImpl> { return resolvePartyHoverTooltipLinesImpl.apply(this, args) }
  handlePartyPanelClick(...args: Parameters<typeof handlePartyPanelClickImpl>): ReturnType<typeof handlePartyPanelClickImpl> { return handlePartyPanelClickImpl.apply(this, args) }
  drawPartyPanel(...args: Parameters<typeof drawPartyPanelImpl>): ReturnType<typeof drawPartyPanelImpl> { return drawPartyPanelImpl.apply(this, args) }
  drawMercenaryPanel(...args: Parameters<typeof drawMercenaryPanelImpl>): ReturnType<typeof drawMercenaryPanelImpl> { return drawMercenaryPanelImpl.apply(this, args) }
  drawUseItemPanel(...args: Parameters<typeof drawUseItemPanelImpl>): ReturnType<typeof drawUseItemPanelImpl> { return drawUseItemPanelImpl.apply(this, args) }
  renderActiveLeftPanel(...args: Parameters<typeof renderActiveLeftPanelImpl>): ReturnType<typeof renderActiveLeftPanelImpl> { return renderActiveLeftPanelImpl.apply(this, args) }
  drawPendingTradeModal(...args: Parameters<typeof drawPendingTradeModalImpl>): ReturnType<typeof drawPendingTradeModalImpl> { return drawPendingTradeModalImpl.apply(this, args) }
  drawTradePanel(...args: Parameters<typeof drawTradePanelImpl>): ReturnType<typeof drawTradePanelImpl> { return drawTradePanelImpl.apply(this, args) }

  // --- Unified test render & snapshot ---
  render(ctx: CanvasRenderingContext2D, _font?: D2FontRenderer | null): void { renderWorldPanelsUnified(this, ctx, _font) }
  get snapshot() { return buildWorldPanelsSnapshot(this) }
}
