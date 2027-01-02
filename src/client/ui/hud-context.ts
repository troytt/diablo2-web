/**
 * Pure type-only leaf context and shared HUD contracts for `HudManager` and its
 * extracted companion modules (`hud-viewport-layout.ts`, `hud-gold-dialog.ts`,
 * `hud-input-router.ts`, `hud-world-overlays.ts`).
 *
 * Must remain a type-only leaf for the `hud` cluster: never import `hud-manager.ts`,
 * `hud-input-router.ts`, `hud-world-overlays.ts`, `hud-gold-dialog.ts`, or
 * `hud-viewport-layout.ts`, and never emit runtime values or use `any`.
 */

import type { GroundItemLabelBox } from '../../common/items/ground-items.ts'
import type { UiOpenPreCheckContext } from '../../common/ui/ui-policy-113c.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import type { TownNpcServiceDescriptor } from '../../common/units/npc-table.ts'
import type {
  LevelEntryTitle113c,
  LevelEntryTitleQuestSource,
} from '../../common/world/level-entry-title-113c.ts'
import type { TblLang } from '../i18n/lang.ts'
import type {
  GroundItemEnhancementsConfig,
  KeyBindingsConfig,
} from '../settings/client-settings.ts'
import type { ViewportProfile } from '../view/viewport-profile.ts'
import type { QuestAlertRect } from '../world/quest-log-state.ts'
import type { BeltHud } from './belt.ts'
import type { BaseStatKey, CharacterSheetPanel } from './character-sheet.ts'
import type { ControlBarHud, ControlBarState, MiniPanelAction } from './control-bar.ts'
import type { BuySellCursorMode, CursorAnimation, CursorController, CursorState } from './cursor.ts'
import type { D2rUiAssetsService } from './d2r-ui-service.ts'
import type { D2ColorCode, D2FontRenderer } from './font.ts'
import type { GlobesHud } from './globes.ts'
import type { SkillHotkeysHud } from './hotkeys.ts'
import type { EquipSlotId, InventoryPanel, UiInventoryItem } from './inventory.ts'
import type { ItemBadge } from './item-badges.ts'
import type { AutomapHudFootprint } from './minimap.ts'
import type { PotionShortageKind } from './potion-shortage-badge.ts'
import type { SkillTreePanel } from './skill-tree-panel.ts'
import type { ToastFeed } from './toasts.ts'
import type {
  GoldQuickPreset,
  SkillWheelSlotDescriptor,
  TouchControlsHud,
} from './touch-controls.ts'
import type {
  EscapeMenuAction,
  EscapeMenuRowIndex,
  EscapeMenuScreen,
  HudMercView,
  HudPartyMemberView,
  HudSummonPortraitView,
  HudTradeView,
  LeftDockPanelKind,
  MessageLogEntry,
  MonsterTargetHudInfo,
  VendorTradeState,
} from './world-panels-context.ts'
import type { WorldPanelsHud } from './world-panels.ts'
import type { XpGainFeed, XpRateTracker } from './xp-bar.ts'

export interface GroundItemBeamDescriptor {
  readonly id: number
  readonly quality: 'unique' | 'set'
  readonly screenX: number
  readonly screenY: number
  readonly isHovered: boolean
}

export interface HudLayout {
  readonly uiScale: number
  readonly offsetX: number
  readonly offsetY: number
  readonly dpr: number
  readonly physicalScale: number
  readonly physicalOffsetX: number
  readonly physicalOffsetY: number
}

/** CSS `env(safe-area-inset-*)` values in CSS pixels for mobile notch / Dynamic Island / Home Indicator. */
export interface SafeAreaInsets {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

/** Logical viewport safe bounds after projecting CSS safe-area insets into logical HUD space. */
export interface SafeAreaHudBounds {
  readonly insetsCss: SafeAreaInsets
  readonly insetTopLogical: number
  readonly insetRightLogical: number
  readonly insetBottomLogical: number
  readonly insetLeftLogical: number
  readonly safeLeftLogical: number
  readonly safeRightLogical: number
  readonly safeTopLogical: number
  readonly safeBottomLogical: number
  readonly safeWidthLogical: number
  readonly safeHeightLogical: number
}

export interface DockingLayout extends HudLayout {
  marginW: number
  leftDockX: number
  rightDockX: number
  channelLeft: number
  channelRight: number
  channelWidthLogical: number
  channelWidthCss: number
  isWidescreen: boolean
  barOffsetX?: number
  barOffsetY?: number
  panelOffsetY?: number
}

export type GoldDialogMode = 0 | 2 | 3 | 4

export interface GoldDialogRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface GoldDialogState {
  mode: GoldDialogMode
  amount: number
  fresh: boolean
}

export interface GoldDialogLayout {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly ok: GoldDialogRect
  readonly cancel: GoldDialogRect
  readonly amountBox?: GoldDialogRect | undefined
  readonly presets?:
    | readonly {
        readonly preset: GoldQuickPreset
        readonly label: string
        readonly rect: GoldDialogRect
      }[]
    | undefined
}

export interface LoadingDoorFrameRect113c {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export type LeftPanelType =
  | LeftDockPanelKind
  | 'merc'
  | 'hire'
  | 'party'
  | 'msg'
  | 'trade'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'

export interface PublishedHudState {
  ready: boolean
  dc6DecodeFailures: number
  decodedDc6Count: number
  cursorState: CursorState
  cursorTradeMode?: BuySellCursorMode | null
  cursorAnimation?: CursorAnimation
  cursorFrameIndex?: number
  assetsLoaded: {
    ctrlPnl: boolean
    globes: boolean
    borders: boolean
    invSheet: boolean
    charSheet: boolean
    skillTree: boolean
    font: boolean
    itemsAtlas: boolean
    questsAtlas: boolean
    escapeMenu?: boolean
  }
  leftPanel: LeftPanelType
  rightPanel: 'none' | 'inv' | 'skill'
  beltExpanded: boolean
  beltPotionsCount: number
  miniPanelOpen: boolean
  isRunning: boolean
  showGroundLabels: boolean
  cursorItem: string | null
  equippedSlots: string[]
  bagItemsCount: number
  weaponSwapSet: 0 | 1
  leftSkillId: number
  rightSkillId: number
  characterLevel: number
  statPoints: number
  skillPoints: number
  hp: number
  maxHp: number
  mana: number
  maxMana: number
  stamina: number
  maxStamina: number
  docking: DockingLayout
  viewportProfile?: ViewportProfile
  activeVendor?: string | null
  vendorMode?: 'trade' | 'gamble'
  vendorTradeState?: VendorTradeState
  vendorTab?: string
  vendorItemsCount?: number
  npcMenuOpen?: boolean
  escapeMenuOpen?: boolean
  escapeMenuSelectedIndex?: EscapeMenuRowIndex
  escapeMenuScreen?: EscapeMenuScreen
}

/**
 * Server-authoritative HUD command sink (online mode: `HudModel`). Every method only emits a `ClientCommand`;
 * the HUD never mutates gameplay state locally while a sink is attached.
 */
export interface HudCommandSink {
  readonly world?: unknown
  allocateStat(key: BaseStatKey, count?: number): boolean
  allocateSkill(skillId: number, count?: number): boolean
  selectSkill(hand: 'left' | 'right', skillId: number, itemId?: number): void
  assignSkillHotkey?(slot: number, hand: 'left' | 'right', skillId: number, itemId?: number): void
  activateSkillHotkey?(slot: number): boolean
  cycleBoundSkills?(step: -1 | 1): boolean
  useBeltSlot(col: number, shiftToMerc?: boolean): boolean
  autoBeltItem?(itemId: number): boolean | void
  onAutoBeltItem?(itemId: number): boolean | void
  swapWeapons(): void
  pickupItemToCursor(itemId: number): void
  /** `buffer`: `0` = inventory, `3` = cube, `4` = stash. */
  placeCursorItem(itemId: number, col: number, row: number, buffer: number): void
  equipItem(itemId: number, slot: EquipSlotId): void
  unequipItem(slot: EquipSlotId): void
  swapEquipItem?(cursorItemId: number, slot: EquipSlotId): void
  onSwapEquipItem?(cursorItemId: number, slot: EquipSlotId): void
  swap2HandedItem?(cursorItemId: number, slot: EquipSlotId): void
  onSwap2HandedItem?(cursorItemId: number, slot: EquipSlotId): void
  swap2HandedDual?(cursorItemId: number, slot: EquipSlotId): void
  onSwap2HandedDual?(cursorItemId: number, slot: EquipSlotId): void
  swapContainerItem?(cursorItemId: number, targetItemId: number, col: number, row: number, buffer: number): void
  putBeltItem?(cursorItemId: number, slotIndex: number): void
  removeBeltItem?(itemId: number): void
  swapBeltItem?(cursorItemId: number, beltItemId: number): void
  identifyItem?(targetItemId: number, scrollItemId: number): void
  socketItem?(cursorItemId: number, targetItemId: number): void
  scrollToBook?(scrollItemId: number, bookItemId: number): void
  dropItem(itemId: number): void
  dropGold(amount: number): void
  useItem(itemId: number): void
  transmuteCube(): void
  teleportToLevel(destAreaId: number): void
  closeWaypoint?(): void
  /** NPC menu "trade" / "trade/repair": `0x38` action 1. */
  openNpcTrade(npcId: number): void
  /** NPC menu "gamble": `0x38` action 2 (Gheed, Elzix, Alkor, Jamella, Anya, Nihlathak). */
  openNpcGamble(npcId: number): void
  /** NPC menu "Identify Items" (Deckard Cain): `0x34`. */
  identifyAllAtNpc(npcId: number): void
  /** Close the NPC menu / store: `0x30 NpcCancel`. The server sends nothing back. */
  closeNpc(npcId: number): void
  /** Store grid click on a shop item: `0x32 NpcBuy` (gamble flag from the open window). */
  vendorBuy(itemId: number, shiftFill: boolean): void
  /** Sell a player item: `0x33 NpcSell`. */
  vendorSell(itemId: number): void
  /** Repair one item: `0x35 NpcRepair`. */
  vendorRepairItem(itemId: number): void
  /** Repair all equipped items: `0x35` with field4 = 0x80000000. */
  vendorRepairAll(): void
  /** Gold dialog mode 3: `0x4F` button 0x14. */
  depositGold(amount: number): void
  depositAllToStash?(): Promise<unknown>
  /** Gold dialog mode 4: `0x4F` button 0x13. */
  withdrawGold(amount: number): void
  /** Stash panel closed: `0x4F` button 0x12 (no reply). */
  closeStash(): void
  /** Horadric Cube panel closed: `0x4F` button 0x17 (`TRADEBTN_CLOSECUBE`, no reply). */
  closeCube?(): void
  /** Drop held cursor item onto Horadric Cube item icon (`0x2A ItemToCubeIndirect`). */
  itemToCube?(itemId: number, cubeId: number): void
  questMessage?(npcId: number, messageId: number): void
  npcEntityAction?(actionType: number, entityId: number, complement: number): void
  hireMerc?(npcId: number, mercListIndex: number): void
  resurrectMerc?(npcId: number): void
  mercItem?(bodyLoc: number): void
  resurrect?(): void
  partyAction?(action: number, playerUnitId: number): void
  setHostile?(playerUnitId: number, hostile: boolean, button?: number): void
  hostile?(playerUnitId: number, flag: number | boolean, button?: number): void
  clickButton?(buttonId: number, complement?: number): void
  requestQuestData?(): void
  onQuestLogOpened?(): number
  onQuestLogClosed?(): void
  confirmQuestReward?(itemId?: number, explicitNpcId?: number): void
  closeActiveNpcPanel?(): void
  closeHoradricOrifice?(orificeObjectId?: number): void
  handleNpcMenuAction?(
    action: string,
    npcId?: number,
    descriptor?: TownNpcServiceDescriptor,
  ): void
  onResurrect?(): void
  onSwapContainerItem?(cursorItemId: number, targetItemId: number, col: number, row: number, buffer: number): void
  onPutBeltItem?(cursorItemId: number, slotIndex: number): void
  onRemoveBeltItem?(itemId: number): void
  onSwapBeltItem?(cursorItemId: number, beltItemId: number): void
  onUseBeltSlot?(slotIndex: number, shiftToMerc?: boolean): boolean | void
  onIdentifyItem?(targetItemId: number, scrollItemId: number): void
  onSocketItem?(cursorItemId: number, targetItemId: number): void
  onScrollToBook?(scrollItemId: number, bookItemId: number): void
  onItemToCube?(itemId: number, cubeId: number): void
  onUseInventoryItem?(itemId: number, x?: number, y?: number): void
}

export interface HudCallbacks {
  onToggleAutomap: () => void
  onWaypointTeleport: (act: number, slug: string, levelId?: number) => void
  onToggleAutomapMode?: (() => void) | undefined
  onAutomapCenter?: (() => void) | undefined
  onCycleAutomapFade?: (() => void) | undefined
  onToggleAutomapParty?: (() => void) | undefined
  onToggleAutomapNames?: (() => void) | undefined
  onResetAutomapPan?: (() => void) | undefined
  onClearScreenAutomapCenter?: (() => void) | undefined
  onCloseAutomap?: (() => void) | undefined
  onSetAutomapCenter?: ((enabled: boolean) => void) | undefined
  onPanAutomap?: ((dx: number, dy: number) => boolean) | undefined
  onRunWalkToggle?: ((running: boolean) => void) | undefined
  onToggleMessageLog?: (() => void) | undefined
  onRenderAutomapOverlay?:
    | ((
        ctx: CanvasRenderingContext2D,
        font: D2FontRenderer,
        logicalWidth: number,
        logicalHeight: number,
        reservedTopCss?: number,
      ) => AutomapHudFootprint | null | void)
    | undefined
  onCastTownPortal?: ((source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void) | undefined
  onDropItemToGround?: ((item: UiInventoryItem, mousePos?: { x: number; y: number }) => void) | undefined
  onDropGoldToGround?: ((amount: number, mousePos?: { x: number; y: number }) => void) | undefined
  onEscapeMenuAction?: ((action: EscapeMenuAction) => void) | undefined
  onPlayUiSound?: ((soundId: number) => void) | undefined
}

export type HudKeyDownInput =
  | KeyboardEvent
  | { key: string; preventDefault?: () => void; target?: unknown }
  | string

export type HudBoundWindowEvent = [
  Window | HTMLCanvasElement,
  string,
  EventListener,
  (boolean | AddEventListenerOptions | undefined)?,
]

export interface HudChatOverlayMessage {
  readonly kind?: string | undefined
  readonly speaker?: string | undefined
  readonly text: string
  readonly color?: number | undefined
  readonly createdAtMs?: number | undefined
  readonly expireAtMs?: number | undefined
}

export interface HudOverheadSpeechBubble {
  readonly unitType?: string | undefined
  readonly unitId?: number | undefined
  readonly unitKey?: string | undefined
  readonly text: string
  readonly color?: number | undefined
  readonly screenX: number
  readonly screenY: number
  readonly expireAtMs?: number | undefined
}

export interface HudHoveredNpcLabel {
  readonly text: string
  readonly screenX: number
  readonly screenY: number
  readonly color?: D2ColorCode
  readonly hpRatio128?: number
  readonly category?: 'npc' | 'object' | 'player' | 'merc' | 'decoy' | 'warp'
}

export interface HudFpsExtendedStats {
  readonly gfxMemory?: number | undefined
  readonly cofMemory?: number | undefined
  readonly cofMemoryMax?: number | undefined
  readonly spriteCacheMemory?: number | undefined
  readonly spriteCacheMemoryMax?: number | undefined
  readonly asyncFiles?: number | undefined
  readonly celDataCacheMemory?: number | undefined
  readonly celDataCacheMemoryMax?: number | undefined
}

export interface HudQuestAlertState {
  alertVisible: boolean
  alertPressed: boolean
  pressAlert(inside: boolean): boolean
  releaseAlert(inside: boolean): boolean
  hideAlert?(): void
}

/**
 * Strictly typed contract implemented directly by `HudManager` (passing `this` with zero
 * wrapper/proxy allocation) and consumed by `hud-viewport-layout.ts`, `hud-gold-dialog.ts`,
 * `hud-input-router.ts`, and `hud-world-overlays.ts`.
 */
export interface HudContext {
  readonly font: D2FontRenderer
  readonly globes: GlobesHud
  readonly belt: BeltHud
  readonly hotkeys: SkillHotkeysHud
  readonly controlBar: ControlBarHud
  readonly inventory: InventoryPanel
  readonly charSheet: CharacterSheetPanel
  readonly skillTree: SkillTreePanel
  readonly worldPanels: WorldPanelsHud
  readonly cursor: CursorController
  readonly touchControls: TouchControlsHud

  enableIdleThrottle: boolean
  maxRenderDpr: number
  lastHudFrameTiming: { mouseX: number; mouseY: number; drawMs: number } | null
  lastHudD2rIconRevision?: number | undefined
  d2rUiService?: D2rUiAssetsService | null | undefined

  leftPanel: LeftPanelType
  rightPanel: 'none' | 'inv' | 'skill'
  isRunning: boolean
  showGroundLabels: boolean
  groundItemLabelBoxes: readonly GroundItemLabelBox[]
  groundItemBeams: readonly GroundItemBeamDescriptor[]
  groundItemBeamsRenderedExternally: boolean
  groundItemEnhancements: GroundItemEnhancementsConfig

  stamina: number
  maxStamina: number
  isStaminaBlue: boolean
  isStaminaShrine: boolean | undefined
  hp: number
  maxHp: number
  mana: number
  maxMana: number
  poisoned: boolean
  healthPotActive: boolean
  potionLifePercent: number
  manaPotActive: boolean
  potionManaPercent: number

  readonly levelEntryTitle: LevelEntryTitle113c
  levelEntryQuestSource: LevelEntryTitleQuestSource | null

  isDead: boolean
  selfMode: number | undefined
  isHardcore: boolean
  difficulty: number
  goldLost: number
  uninterruptableState: boolean
  simFrame: number | undefined
  beltHotkeyLabels: readonly [string, string, string, string]
  tradeHallMode: boolean
  tradeHallIdleHint: {
    readonly title: string
    readonly subtitle?: string | undefined
  } | null
  merc: HudMercView | null
  partyMembers: HudPartyMemberView[]
  summonPortraits: HudSummonPortraitView[]
  chatOverlayMessages: readonly HudChatOverlayMessage[]
  messageLogEntries: readonly MessageLogEntry[]
  standaloneObjectBanner: { readonly seq: number; readonly text: string } | null
  standaloneObjectBannerShownSeq: number
  standaloneObjectBannerExpireAtMs: number
  overheadSpeechBubbles: readonly HudOverheadSpeechBubble[]
  showFps: boolean
  fpsMode: 'compact' | 'full' | undefined
  portraitDisplayMode113c: 0 | 1 | 2
  showPartyPortraits: boolean
  helpOverlayOpen: boolean
  chatInputOpen: boolean
  disconnecting: boolean
  onToggleChatInput: (() => void) | null
  onCloseChatInput: (() => void) | null
  onTouchLootInteract:
    | ((target: { readonly id: number; readonly kind: 'item' | 'npc' | 'object' | 'warp' }) => void)
    | null
  chatInputText: string
  showXpBar: boolean
  readonly xpRate: XpRateTracker
  readonly xpGains: XpGainFeed
  readonly toasts: ToastFeed
  lowLifeWarning: boolean
  autoCombatBadge: { readonly on: boolean; readonly key: string } | null
  potionShortage: PotionShortageKind | null
  currentFps: number
  skippedFps: number
  videoMode: string
  fpsExtendedStats: HudFpsExtendedStats | null
  pingMs: number
  trade: HudTradeView | null
  pendingIdentifyScrollId: number | null
  cursorTargetMode: 5 | 6
  cursorTargetIcon: number
  cursorTargetItemId: number | null
  cursorTargetSkillId: number

  ctx: CanvasRenderingContext2D | null
  onWeaponSwitch?: (() => void) | undefined
  onMercEquipSlotClick?: ((slot: number) => void) | undefined
  onHireMercClick?: ((npcId: number, mercId: number) => void) | undefined
  onPartyActionClick?: ((action: number, targetPlayerId: number) => void) | undefined
  onHostileToggleClick?: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | undefined
  onSquelchToggle?: ((targetPlayerId: number, squelched: boolean) => void) | undefined
  onIgnoreToggle?: ((targetPlayerId: number, ignored: boolean) => void) | undefined
  onClearMessages?: (() => void) | undefined
  onTradeButtonClick?: ((buttonId: number, complement?: number) => void) | undefined
  onConfirmQuestRewardClick?: ((itemId: number, npcId?: number) => void) | undefined
  onEscapeMenuAction?: ((action: EscapeMenuAction) => void) | undefined
  onPlayUiSound?: ((soundId: number) => void) | undefined
  onTouchSkillCast?: ((slot: SkillWheelSlotDescriptor) => void) | undefined
  onToggleAutomapMode?: (() => void) | undefined
  onAutomapCenter?: (() => void) | undefined
  onResetAutomapPan?: (() => void) | undefined
  onCycleAutomapFade?: (() => void) | undefined
  onToggleAutomapParty?: (() => void) | undefined
  onToggleAutomapNames?: (() => void) | undefined
  onClearScreenAutomapCenter?: (() => void) | undefined
  onMercSpeech?: ((speechId: number) => void) | undefined

  mouseX: number
  mouseY: number
  targetMonster: MonsterTargetHudInfo | null
  hoveredNpcLabel: HudHoveredNpcLabel | null

  images: Map<string, HTMLImageElement>
  loadingDoorFrames: {
    loadingDoor?: readonly LoadingDoorFrameRect113c[]
    loadingDoorLocal?: readonly LoadingDoorFrameRect113c[]
  }
  itemRects: Record<string, { x: number; y: number; w: number; h: number }>
  portraitRects: Record<string, { x: number; y: number; w: number; h: number }>
  decodedDc6Count: number
  dc6DecodeFailures: number
  eventsBound: boolean
  readonly boundWindowEvents: HudBoundWindowEvent[]
  hudRevision: number
  lastFullHudRepaintMs: number
  lastIdleRepaintSignature: string | null
  lastCursorLayerSignature: string | null
  readonly cursorCanvas: HTMLCanvasElement | null
  readonly hudCanvas: HTMLCanvasElement
  readonly callbacks: HudCallbacks
  readonly state: PublishedHudState

  currentClass: CharacterClassCode | null
  commandSink: HudCommandSink | null
  goldDialog: GoldDialogState | null
  questAlert: HudQuestAlertState | null
  lang: TblLang
  readonly screenWidth: number
  readonly screenHeight: number
  escapeMenuOpen: boolean
  mercPortraitIconOpen113c: boolean
  hirelingTutorialPopupVisible113c: boolean
  actLoadingOverlay113c: {
    active: boolean
    frame: number
    progress: number
    act: number
  }
  viewportProfile: ViewportProfile
  cachedCanvasRect: DOMRect | null
  cachedCanvasRectKey: string
  activeRenderDockingLayout: DockingLayout | null

  syncControlBarPanels(): void
  resolveLevelEntryLevelId(): number | null
  clearCursorTargetState(): void
  getQuestAlertBarLocalRect(): QuestAlertRect | null
  hitTestQuestAlert(logicalX: number, logicalY: number): boolean
  resolveLocalizedMercLabel(merc: HudMercView | null | undefined, lang?: TblLang): string
  playCantUseSound(): void
  playCantCarrySound(): void
  playItemDropUiSound(item: UiInventoryItem | null | undefined): void
  playItemUseUiSound(itemOrCode: UiInventoryItem | string | null | undefined): void
  syncResolutionMode(): boolean
  togglePartyPortraits(isMultiplayer?: boolean): boolean
  toggleHelpOverlay(): boolean
  handleMouseMove(logicalX: number, logicalY: number): void
  handleClick(
    logicalX: number,
    logicalY: number,
    button?: number,
    modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
  ): void
  requireSink(action: string): HudCommandSink
  showCubePanel(): boolean
  openRecipeScroll113c(text?: string, color?: number): boolean
  dismissNpcMenu(): void
  leaveLeftPanel(prev?: LeftPanelType): void
  goldDialogBalance(mode: GoldDialogMode): number
  openGoldDialog(mode: GoldDialogMode): void
  setGoldDialogAmount(amount: number): void
  typeGoldDialogKey(key: string): void
  confirmGoldDialog(): void
  cancelGoldDialog(): void
  getGoldDialogLayout(): GoldDialogLayout
  handleGoldDialogClick(x: number, y: number): void
  drawGoldDialog(ctx: CanvasRenderingContext2D): void
  dismissHirelingTutorialPopup113c(): void
  isPointInHirelingTutorialPopup113c(logicalX: number, logicalY: number): boolean
  getEndgameCountdownRemainingSec113c(nowSec?: number): number
  toggleLeftPanel(kind: Exclude<LeftPanelType, 'none'>, nowMs?: number): void
  setLeftPanel(kind: LeftPanelType): void
  openLeftPanel(kind: Exclude<LeftPanelType, 'none'>): void
  toggleRightPanel(kind: 'inv' | 'skill'): void
  toggleBeltPopup113c(): void
  toggleSkillSpeedBar113c(side?: 'left' | 'right'): void
  armUiReopenGuard113c(nowMs?: number): void
  isChatOrMenuOpenBlocked113c(nowMs?: number): boolean
  getUiOpenContext113c(nowMs?: number): UiOpenPreCheckContext
  getOpenUiIds113c(): number[]
  requestOpenChatInput113c(nowMs?: number): boolean
  getActiveKeyBindings(): KeyBindingsConfig
  toggleEscapeMenu(options?: { readonly respectReopenGuard?: boolean; readonly nowMs?: number }): boolean
  moveEscapeMenuSelection(delta: -1 | 1): EscapeMenuRowIndex
  activateEscapeMenuIndex(index?: EscapeMenuRowIndex): EscapeMenuAction
  handleEscapeMenuClick(logicalX: number, logicalY: number): EscapeMenuAction | string | null
  handleWheel(deltaY: number): boolean
  closeAllPanels(options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  }): boolean
  invalidateCanvasRectCache(): void
  getCanvasRect(): DOMRect
  clientToLogical(clientX: number, clientY: number): { x: number; y: number }
  getDockingLayout(): DockingLayout
  isPointInMercPortrait(logicalX: number, logicalY: number): boolean
  isPointInterceptedByHud(logicalX: number, logicalY: number): boolean
  drinkBeltSlot(col: number, shiftToMerc?: boolean): boolean
  triggerResurrect(): void
  handleKeyDown(rawEvent: HudKeyDownInput): void
  isInputFocused(): boolean
  handleHudMouseUp(logicalX: number, logicalY: number, button?: number, shiftKey?: boolean): void
  controlBarReleaseCallbacks(): {
    onToggleRun: () => void
    onMiniPanelAction: (action: MiniPanelAction) => void
  }
  handleHudMouseDown(
    eOrX: MouseEvent | number,
    logicalY?: number,
    viewportW?: number,
    viewportH?: number,
  ): void
  handleVendorInventoryClick(
    x: number,
    y: number,
    isRightClick: boolean,
    isCtrlClick?: boolean,
    viewportX?: number,
    viewportY?: number,
  ): boolean
  forwardInventoryPanelClick(
    x: number,
    y: number,
    isRightClick: boolean,
    isShiftClick?: boolean,
  ): boolean
  forwardGridClick(
    buffer: number,
    col: number,
    row: number,
    hitItem: UiInventoryItem | null,
    isRightClick: boolean,
    isShiftClick?: boolean,
  ): void
  handleSkillAllocated(skillId: number, count?: number): void
  computeActiveSkillDmgString(skillId: number): string
  groundLabelBadges(unitId: number): readonly ItemBadge[]
  buildControlBarState(): ControlBarState
  syncCursorMode(nowMs?: number): void
  syncPlayerContext(): void
  syncPublishedState(): void
  ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D
  hudRepaintUnchanged(nowMs: number): boolean
  hasVisibleTopLeftPortraits(): boolean
  renderGroundItemBeams(ctx: CanvasRenderingContext2D, nowMs: number): void
  renderOverheadSpeechBubbles(ctx: CanvasRenderingContext2D, nowMs: number): void
  renderChatOverlay(ctx: CanvasRenderingContext2D, screenWidth: number, nowMs: number): void
  renderChatInputBox(
    ctx: CanvasRenderingContext2D,
    screenWidth: number,
    screenHeight: number,
    nowMs: number,
  ): void
  renderCursorLayer(nowMs: number): void
  setCursorLayerActive(active: boolean): void
  renderCursor(ctx: CanvasRenderingContext2D, nowMs?: number): void
}
