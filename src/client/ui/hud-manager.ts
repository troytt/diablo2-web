/**
 * Diablo II v1.13c Complete HUD & UI Orchestrator (`src/client/ui/hud-manager.ts`).
 *
 * Host facade implementing `HudContext` and coordinating:
 * - `./hud/hud-init.ts`: asset/manifest loading, wiring, class/locale sync, reset/refresh
 * - `./hud/hud-panel-coordinator.ts`: dock/panel policy gates, escape menu, wheel, close-all
 * - `./hud/hud-upgrade-verdict.ts`: upgrade-verdict cache, ground-item badges & loot filter
 * - `./hud-viewport-layout.ts`, `./hud-gold-dialog.ts`, `./hud-input-router.ts`, `./hud-world-overlays.ts`
 */

import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import type { GroundItemLabelBox } from '../../common/items/ground-items.ts'
import type { BuildProfile, UpgradeVerdict } from '../../common/items/item-comparison.ts'
import type { UiOpenPreCheckContext } from '../../common/ui/ui-policy-113c.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import {
  LevelEntryTitle113c,
  type LevelEntryTitleQuestSource,
} from '../../common/world/level-entry-title-113c.ts'
import { LEVEL_ENTRY_TITLE_KEY_BY_LEVEL } from '../../common/world/level-entry-titles-113c.ts'
import type { ItemData } from '../../netproto/index.ts'
import type { GameLang, TblLang } from '../i18n/lang.ts'
import type {
  GroundItemEnhancementsConfig,
  HudEnhancementsConfig,
  KeyBindingsConfig,
  ViewportResolution,
} from '../settings/client-settings.ts'
import {
  computeViewportAnchors,
  getViewportProfile,
  getViewportProfileBySize,
  isExtendedViewport,
  VIEWPORT_800x600,
  type ViewportAnchorMetrics,
  type ViewportProfile,
} from '../view/viewport-profile.ts'
import {
  computeVisibleEndgameCountdownSec113c,
  questAlertHit,
  questAlertRect,
  type EndgameQuestHudState113c,
  type QuestAlertRect,
} from '../world/quest-log-state.ts'
import { BeltHud } from './belt.ts'
import { CharacterSheetPanel, type BaseStatKey } from './character-sheet.ts'
import { ControlBarHud, type ControlBarState, type MiniPanelAction } from './control-bar.ts'
import { CursorController } from './cursor.ts'
import type { D2rUiAssetsService } from './d2r-ui-service.ts'
import { D2FontRenderer, type D2ColorCode, type D2FontName } from './font.ts'
import { GlobesHud } from './globes.ts'
import type { ItemInfoConfig } from './ground-item-info.ts'
import { SkillHotkeysHud } from './hotkeys.ts'
import type {
  HudBoundWindowEvent,
  HudCallbacks,
  HudCommandSink,
  HudContext,
  HudKeyDownInput,
  LeftPanelType,
  PublishedHudState,
} from './hud-context.ts'
import {
  cancelGoldDialog,
  confirmGoldDialog,
  drawGoldDialog,
  getGoldDialogLayout,
  goldDialogBalance,
  handleGoldDialogClick,
  openGoldDialog,
  setGoldDialogAmount,
  typeGoldDialogKey,
  type GoldDialogLayout,
  type GoldDialogMode,
  type GoldDialogState,
} from './hud-gold-dialog.ts'
import {
  bindHudWindowEvents,
  createControlBarReleaseCallbacks,
  disposeHudWindowEvents,
  drinkHudBeltSlot,
  forwardGridClick,
  forwardInventoryPanelClick,
  handleHudKeyDown,
  handleHudMouseDown,
  handleHudMouseMove,
  handleHudMouseUp,
  handleSkillAllocated,
  handleVendorInventoryClick,
  isPointInterceptedByHud,
  playHudCantCarrySound,
  playHudCantUseSound,
  playHudItemDropUiSound,
  playHudItemUseUiSound,
  triggerHudResurrect,
} from './hud-input-router.ts'
import {
  clientToLogical,
  computeHudSkillDamageString,
  getActiveHudDockingLayout,
  getHudCanvasRect,
  logicalToClient,
  toControlBarLocal,
  type DockingLayout,
  type GroundItemBeamDescriptor,
} from './hud-viewport-layout.ts'
import {
  ensureCanvas2DContext,
  getMercPortraitFrameX113c,
  hasVisibleTopLeftPortraits,
  hudRepaintUnchanged,
  renderChatInputBox,
  renderChatOverlay,
  renderCursor,
  renderCursorLayer,
  renderGroundItemBeams,
  renderHudFrame,
  renderOverheadSpeechBubbles,
  setCursorLayerActive,
  syncHudPublishedState,
} from './hud-world-overlays.ts'
import type { GroundLabelBadgeCacheEntry } from './hud/hud-host-context.ts'
import {
  buildHudControlBarState,
  createFallbackHudCanvas,
  createInitialEndgameQuestState113c,
  createInitialHudState,
  getHudEnhancementsImpl,
  initHudAssets,
  preloadHudForCharacterClass,
  refreshHudDisplayState,
  resetHudForInitUi,
  resolveHudLocalizedMercLabel,
  setHudCharacterClass,
  setHudEnhancementsImpl,
  setHudGroundItemEnhancementsImpl,
  setHudLang,
  syncHudBeltHotkeyLabels,
  syncHudCursorMode,
  syncHudPlayerContext,
  wireHudManagerInstance,
} from './hud/hud-init.ts'
import {
  activateHudEscapeMenuIndex,
  applyHudUiPolicyCloses113c,
  closeAllHudPanels,
  configureHudEscapeMenuSettings,
  dismissHudNpcMenu,
  getHudOpenUiIds113c,
  getHudUiOpenContext113c,
  handleHudClick,
  handleHudEscapeMenuClick,
  handleHudWheel,
  hideHudLeftPanelFromWorld,
  isUiBlockedInClassic113c,
  leaveHudLeftPanel,
  moveHudEscapeMenuSelection,
  openHudRecipeScroll113c,
  releaseReplacedHudServerPanel113c,
  requestHudOpenChatInput113c,
  resolveLoadingScreenPath113c,
  setHudLeftPanel,
  setHudRightPanelRaw,
  showHudCubePanel,
  showHudStashPanel,
  showHudVendorPanel,
  syncHudControlBarPanels,
  toggleHudBeltPopup113c,
  toggleHudEscapeMenu,
  toggleHudHelpOverlay,
  toggleHudLeftPanel,
  toggleHudPartyPortraits,
  toggleHudRightPanel,
  toggleHudSkillSpeedBar113c,
  syncHudEndgameQuestState113c,
} from './hud/hud-panel-coordinator.ts'
import {
  computeHudGroundLabelBadgesWidth,
  computeHudUpgradeVerdictFor,
  resolveHudGroundLabelBadges,
  resolveHudGroundUiItem,
  shouldHideHudGroundItem,
} from './hud/hud-upgrade-verdict.ts'
import { InventoryPanel, type UiInventoryItem } from './inventory.ts'
import type { ItemBadge } from './item-badges.ts'
import type { PotionShortageKind } from './potion-shortage-badge.ts'
import { SkillTreePanel } from './skill-tree-panel.ts'
import { ToastFeed } from './toasts.ts'
import { TouchControlsHud, type SkillWheelSlotDescriptor } from './touch-controls.ts'
import type {
  HudHireCandidateView,
  HudMercView,
  HudPartyMemberView,
  HudSummonPortraitView,
  HudTradeView,
} from './world-panels-context.ts'
import {
  WorldPanelsHud,
  enterEscapeMenuScreen,
  resolveEscapeMenuSettings,
  type EscapeMenuAction,
  type EscapeMenuRowIndex,
  type EscapeMenuScreen,
  type EscapeMenuSettingsPatch,
  type EscapeMenuSettingsSnapshot,
  type MonsterTargetHudInfo,
} from './world-panels.ts'
import { XpGainFeed, XpRateTracker } from './xp-bar.ts'

export * from './hud-viewport-layout.ts'
export * from './hud-gold-dialog.ts'
export * from './hud-input-router.ts'
export * from './hud-world-overlays.ts'
export { CHAR_PANEL_ORIGIN } from './character-sheet.ts'
export { INV_PANEL_ORIGIN, INV_GRID_ORIGIN } from './inventory.ts'
export { SKILL_PANEL_ORIGIN } from './skill-tree-panel.ts'
export {
  STASH_PANEL_ORIGIN, STASH_GRID_ORIGIN, CUBE_PANEL_ORIGIN, CUBE_GRID_ORIGIN,
  CUBE_TRANSMUTE_BTN_BOUNDS, CUBE_CLOSE_BTN_BOUNDS, VENDOR_PANEL_ORIGIN, VENDOR_GRID_ORIGIN,
  ESCAPE_MENU_ACTIONS, computeEscapeMenuLayout, computeOptionsSubmenuLayout,
  computeControlsMenuLayout, hitTestEscapeMenu,
  type EscapeMenuAction, type EscapeMenuRowIndex, type EscapeMenuScreen,
  type EscapeMenuSettingsPatch, type EscapeMenuSettingsSnapshot,
} from './world-panels.ts'
export { serverItemIdOf } from './hud-helpers.ts'
export { isUiBlockedInClassic113c, resolveLoadingScreenPath113c }
export type {
  HudBoundWindowEvent, HudCallbacks, HudCommandSink, HudContext,
  HudKeyDownInput, LeftPanelType, PublishedHudState,
}

export class HudManager implements HudContext {
  readonly font = new D2FontRenderer()
  readonly globes = new GlobesHud()
  readonly belt = new BeltHud()
  readonly hotkeys = new SkillHotkeysHud()
  readonly controlBar = new ControlBarHud()
  readonly inventory = new InventoryPanel()
  readonly charSheet = new CharacterSheetPanel()
  readonly skillTree = new SkillTreePanel()
  readonly worldPanels = Object.assign(new WorldPanelsHud(), { upgradeVerdictFor: (item: UiInventoryItem) => this.upgradeVerdictFor(item) })
  readonly cursor = new CursorController()
  readonly touchControls = new TouchControlsHud()

  enableIdleThrottle = false
  maxRenderDpr = 2
  /** @internal */
  lastHudFrameTiming: { mouseX: number; mouseY: number; drawMs: number } | null = null
  /** @internal */
  lastHudD2rIconRevision?: number | undefined
  d2rUiService?: D2rUiAssetsService | null | undefined

  /** @internal */
  _leftPanel: LeftPanelType = 'none'
  get leftPanel(): LeftPanelType { return this._leftPanel }
  set leftPanel(val: LeftPanelType) {
    const prev = this._leftPanel
    this._leftPanel = val
    this.charSheet.visible = val === 'char'
    this.syncControlBarPanels()
    if (prev !== 'quest' && val === 'quest') {
      this.worldPanels.selectedQuestIdx = this._commandSink?.onQuestLogOpened?.() ?? -1
      this._commandSink?.requestQuestData?.()
    } else if (prev === 'quest' && val !== 'quest') {
      this._commandSink?.onQuestLogClosed?.()
    }
  }

  /** @internal */
  _rightPanel: 'none' | 'inv' | 'skill' = 'none'
  get rightPanel(): 'none' | 'inv' | 'skill' { return this._rightPanel }
  set rightPanel(val: 'none' | 'inv' | 'skill') {
    this._rightPanel = val
    this.inventory.visible = val === 'inv'
    this.skillTree.visible = val === 'skill'
    if (val !== 'skill') this.skillTree.hoveredSkill = null
    this.syncControlBarPanels()
  }

  syncControlBarPanels(): void { syncHudControlBarPanels(this) }
  isRunning = true
  itemInfo: ItemInfoConfig | null = null
  private altGroundLabels = false
  get showGroundLabels(): boolean { return this.altGroundLabels || Boolean(this.itemInfo?.alwaysShow) }
  set showGroundLabels(shown: boolean) { this.altGroundLabels = shown }
  groundItemLabelBoxes: readonly GroundItemLabelBox[] = []
  groundItemBeams: readonly GroundItemBeamDescriptor[] = []
  groundItemBeamsRenderedExternally = false
  /** @internal */
  groundItemEnhancements: GroundItemEnhancementsConfig = { showUniqueSetBeams: false, alwaysShowUniqueSetLabels: false }

  stamina = 0
  maxStamina = 0
  isStaminaBlue = false
  isStaminaShrine: boolean | undefined = undefined
  hp = 0
  maxHp = 0
  mana = 0
  maxMana = 0
  poisoned = false
  healthPotActive = false
  potionLifePercent = 0
  manaPotActive = false
  potionManaPercent = 0

  readonly levelEntryTitle = new LevelEntryTitle113c(LEVEL_ENTRY_TITLE_KEY_BY_LEVEL)
  levelEntryQuestSource: LevelEntryTitleQuestSource | null = null
  levelEntryLevelSource: (() => number | null) | null = null
  resolveLevelEntryLevelId(): number | null { return this.levelEntryLevelSource !== null ? this.levelEntryLevelSource() : this.worldPanels.currentLevelId }

  isDead = false
  selfMode: number | undefined = undefined
  isHardcore = false
  difficulty = 0
  goldLost = 0
  uninterruptableState = false
  simFrame: number | undefined = undefined
  beltHotkeyLabels: readonly [string, string, string, string] = ['1', '2', '3', '4']
  tradeHallMode = false
  tradeHallIdleHint: { readonly title: string; readonly subtitle?: string | undefined } | null = null
  merc: HudMercView | null = null
  hireList: readonly HudHireCandidateView[] = []
  mercHireList: readonly HudHireCandidateView[] = []
  partyMembers: HudPartyMemberView[] = []
  summonPortraits: HudSummonPortraitView[] = []
  chatOverlayMessages: readonly { readonly kind?: string | undefined; readonly speaker?: string | undefined; readonly text: string; readonly color?: number | undefined; readonly createdAtMs?: number | undefined; readonly expireAtMs?: number | undefined }[] = []
  messageLogEntries: readonly { readonly kind?: string | undefined; readonly speaker?: string | undefined; readonly text: string; readonly color?: number | undefined; readonly font?: number | D2FontName | undefined; readonly createdAtMs?: number | undefined }[] = []
  standaloneObjectBanner: { readonly seq: number; readonly text: string } | null = null
  standaloneObjectBannerShownSeq = 0
  standaloneObjectBannerExpireAtMs = 0
  overheadSpeechBubbles: readonly { readonly unitType?: string | undefined; readonly unitId?: number | undefined; readonly unitKey?: string | undefined; readonly text: string; readonly color?: number | undefined; readonly screenX: number; readonly screenY: number; readonly expireAtMs?: number | undefined }[] = []

  showFps = false
  fpsMode: 'compact' | 'full' | undefined = undefined
  onSoundChaosDebug: (() => void) | null = null
  soundChaosDebug = false
  automapOpen = false
  autoMapPos: 0 | 1 = 0
  portraitDisplayMode113c: 0 | 1 | 2 = 0
  portraitUiOpen113c = false
  isMultiplayerGame113c = false
  get showPartyPortraits(): boolean { return this.portraitDisplayMode113c !== 2 }
  set showPartyPortraits(val: boolean) {
    this.portraitDisplayMode113c = val ? 0 : 2
    this.portraitUiOpen113c = val && this.worldPanels.gameExpansion !== false
  }
  helpOverlayOpen = false
  chatInputOpen = false
  disconnecting = false
  onToggleChatInput: (() => void) | null = null
  onCloseChatInput: (() => void) | null = null
  onTouchLootInteract: ((target: { readonly id: number; readonly kind: 'item' | 'npc' | 'object' | 'warp' }) => void) | null = null
  chatInputText = ''
  showXpBar = false
  readonly xpRate = new XpRateTracker()
  readonly xpGains = new XpGainFeed()
  readonly toasts = new ToastFeed()
  lowLifeWarning = false
  upgradeHints = false
  resolveGroundItem: ((unitId: number) => ItemData | undefined) | null = null
  resolveBuild: (() => BuildProfile) | null = null
  /** @internal */
  readonly groundUiItems = new WeakMap<ItemData, UiInventoryItem>()
  /** @internal */
  upgradeVerdicts = new Map<UiInventoryItem, UpgradeVerdict | null>()
  /** @internal */
  upgradeMarkersKey = ''
  /** @internal */
  readonly groundLabelBadgeCache = new WeakMap<ItemData, GroundLabelBadgeCacheEntry>()
  autoCombatBadge: { readonly on: boolean; readonly key: string } | null = null
  potionShortage: PotionShortageKind | null = null
  currentFps = 0
  skippedFps = 0
  videoMode = 'WebGL2'
  fpsExtendedStats: { readonly gfxMemory?: number | undefined; readonly cofMemory?: number | undefined; readonly cofMemoryMax?: number | undefined; readonly spriteCacheMemory?: number | undefined; readonly spriteCacheMemoryMax?: number | undefined; readonly asyncFiles?: number | undefined; readonly celDataCacheMemory?: number | undefined; readonly celDataCacheMemoryMax?: number | undefined } | null = null
  pingMs = 0
  trade: HudTradeView | null = null
  pendingIdentifyScrollId: number | null = null
  cursorTargetMode: 5 | 6 = 5
  cursorTargetIcon = 0
  cursorTargetItemId: number | null = null
  cursorTargetSkillId = 0xffff
  clearCursorTargetState(): void {
    this.cursorTargetMode = 5; this.cursorTargetIcon = 0; this.cursorTargetItemId = null; this.cursorTargetSkillId = 0xffff
  }

  ctx: CanvasRenderingContext2D | null = null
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
  onTouchSkillCast?: ((slot: SkillWheelSlotDescriptor) => void) | undefined
  onToggleAutomapMode?: (() => void) | undefined
  onAutomapCenter?: (() => void) | undefined
  onResetAutomapPan?: (() => void) | undefined
  onCycleAutomapFade?: (() => void) | undefined
  onToggleAutomapParty?: (() => void) | undefined
  onToggleAutomapNames?: (() => void) | undefined
  onClearScreenAutomapCenter?: (() => void) | undefined
  onMercSpeech?: ((speechId: number) => void) | undefined
  onEscapeMenuAction?: ((action: EscapeMenuAction) => void) | undefined
  onPlayUiSound?: ((soundId: number) => void) | undefined

  mouseX = 400
  mouseY = 300
  targetMonster: MonsterTargetHudInfo | null = null
  hoveredNpcLabel: { readonly text: string; readonly screenX: number; readonly screenY: number; readonly color?: D2ColorCode; readonly hpRatio128?: number; readonly category?: 'npc' | 'object' | 'player' | 'merc' | 'decoy' | 'warp' } | null = null

  /** @internal */
  images = new Map<string, HTMLImageElement>()
  /** @internal */
  loadingDoorFrames: { loadingDoor?: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[]; loadingDoorLocal?: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[] } = {}
  /** @internal */
  itemRects: Record<string, { x: number; y: number; w: number; h: number }> = {}
  /** @internal */
  portraitRects: Record<string, { x: number; y: number; w: number; h: number }> = BAKED_UI_MANIFEST.portraitRects ?? {}
  /** @internal */
  decodedDc6Count = 415
  /** @internal */
  dc6DecodeFailures = 0
  /** @internal */
  eventsBound = false
  /** @internal */
  inputFocused = true
  /** @internal */
  readonly boundWindowEvents: HudBoundWindowEvent[] = []
  hudRevision = -1
  /** @internal */
  lastFullHudRepaintMs = -Infinity
  /** @internal */
  lastIdleRepaintSignature: string | null = null
  /** @internal */
  lastCursorLayerSignature: string | null = null
  /** @internal */
  readonly cursorCanvas: HTMLCanvasElement | null
  /** @internal */
  readonly hudCanvas: HTMLCanvasElement
  get canvas(): HTMLCanvasElement { return this.hudCanvas }
  /** @internal */
  readonly callbacks: HudCallbacks
  readonly state: PublishedHudState = createInitialHudState()

  currentClass: CharacterClassCode | null = null
  /** @internal */
  _commandSink: HudCommandSink | null = null
  /** @internal */
  _lang: TblLang = 'CHI'
  goldDialog: GoldDialogState | null = null
  questAlert: { alertVisible: boolean; alertPressed: boolean; pressAlert(inside: boolean): boolean; releaseAlert(inside: boolean): boolean; hideAlert?(): void } | null = null
  questLogClosedAtMs = Number.NEGATIVE_INFINITY
  mercPortraitIconOpen113c = false
  hirelingTutorialPopupVisible113c = false
  onDismissHirelingPopup: (() => void) | null = null
  endgameQuestState113c: EndgameQuestHudState113c = createInitialEndgameQuestState113c()
  actLoadingOverlay113c: { active: boolean; frame: number; progress: number; act: number } = { active: false, frame: 0, progress: 0, act: 0 }
  uiReopenGuardUntilMs = -Infinity
  viewportProfile: ViewportProfile = VIEWPORT_800x600
  /** @internal */
  cachedCanvasRect: DOMRect | null = null
  /** @internal */
  cachedCanvasRectKey = ''
  /** @internal */
  activeRenderDockingLayout: DockingLayout | null = null

  constructor(
    hudCanvas?: HTMLCanvasElement | null,
    callbacks?: Partial<HudCallbacks>,
    cursorCanvas?: HTMLCanvasElement | null,
  ) {
    this.belt.bindEquippedBeltSource(() => this.inventory.equipped.belt ?? null)
    this.controlBar.smoother = this.globes.smoother
    this.syncBeltHotkeyLabels()
    this.cursorCanvas = cursorCanvas ?? null
    this.hudCanvas = hudCanvas ?? createFallbackHudCanvas(() => this.viewportProfile)
    this.callbacks = {
      ...callbacks,
      onToggleAutomap: callbacks?.onToggleAutomap ?? (() => {}),
      onWaypointTeleport: callbacks?.onWaypointTeleport ?? (() => {}),
    }
    this.onEscapeMenuAction = callbacks?.onEscapeMenuAction
    this.onPlayUiSound = callbacks?.onPlayUiSound
    wireHudManagerInstance(this)
  }

  // --- Initialization, class, locale & enhancements ---
  get lang(): TblLang { return this._lang }
  set lang(val: TblLang) { this.setLang(val) }
  get commandSink(): HudCommandSink | null { return this._commandSink }
  set commandSink(sink: HudCommandSink | null) {
    this._commandSink = sink
    this.hotkeys.onSelectSkill = sink ? (side, skillId, itemId) => sink.selectSkill(side, skillId, itemId) : undefined
  }
  get screenWidth(): number { return this.viewportProfile.width }
  get screenHeight(): number { return this.viewportProfile.height }
  load(baseUrl = '/ui'): Promise<void> { return this.init(baseUrl) }
  init(baseUrl = '/ui', options?: { readonly tradeHallOnly?: boolean | undefined }): Promise<void> { return initHudAssets(this, baseUrl, options) }
  setCharacterClass(classCode: CharacterClassCode): void { setHudCharacterClass(this, classCode) }
  preloadForCharacterClass(classOrToken: string): CharacterClassCode | null { return preloadHudForCharacterClass(this, classOrToken) }
  /** @internal */
  resolveLocalizedMercLabel(merc: HudMercView | null | undefined, lang: TblLang = this._lang): string { return resolveHudLocalizedMercLabel(this, merc, lang) }
  setLang(lang: GameLang | TblLang): void { setHudLang(this, lang) }
  setHudEnhancements(patch: Partial<HudEnhancementsConfig>): void { setHudEnhancementsImpl(this, patch) }
  getHudEnhancements(): HudEnhancementsConfig { return getHudEnhancementsImpl(this) }
  setGroundItemEnhancements(patch: Partial<GroundItemEnhancementsConfig>): void { setHudGroundItemEnhancementsImpl(this, patch) }
  getGroundItemEnhancements(): GroundItemEnhancementsConfig { return { showUniqueSetBeams: this.groundItemEnhancements.showUniqueSetBeams, alwaysShowUniqueSetLabels: this.groundItemEnhancements.alwaysShowUniqueSetLabels } }
  resetForInitUi(): void { resetHudForInitUi(this) }
  resetVitalSmoothers(): void {
    this.globes.smoother.reset()
    if (this.controlBar.smoother !== this.globes.smoother) this.controlBar.smoother.reset()
  }
  syncBeltHotkeyLabels(): void { syncHudBeltHotkeyLabels(this) }
  refreshDisplayState(nowMs: number = performance.now()): void { refreshHudDisplayState(this, nowMs) }
  /** @internal */
  buildControlBarState(): ControlBarState { return buildHudControlBarState(this) }
  syncCursorMode(nowMs: number = this.cursor.lastNowMs): void { syncHudCursorMode(this, nowMs) }
  syncPlayerContext(): void { syncHudPlayerContext(this) }
  syncPublishedState(): void { this.syncControlBarPanels(); syncHudPublishedState(this) }
  /** @internal */
  syncResolutionMode(): boolean {
    const is640 = this.viewportProfile.id === '640x480'
    this.controlBar.is640 = is640; this.globes.is640 = is640; this.belt.is640 = is640; this.hotkeys.is640 = is640
    return is640
  }

  // --- Quest alert, act loading & endgame helpers ---
  hideQuestAlert113c(): void {
    const qa = this.questAlert
    if (!qa) return
    if (typeof qa.hideAlert === 'function') qa.hideAlert()
    else { qa.alertVisible = false; qa.alertPressed = false }
  }
  private getPanelModeBitmask(): number { return (this._leftPanel !== 'none' ? 2 : 0) | (this._rightPanel !== 'none' ? 1 : 0) }
  getQuestAlertBarLocalRect(): QuestAlertRect | null {
    if (!this.questAlert?.alertVisible || this.isDead || Boolean(this.worldPanels.isDead)) return null
    const panelMode = this.getPanelModeBitmask()
    if (panelMode === 3 || this._leftPanel === 'quest') return null
    return questAlertRect(this.syncResolutionMode() ? 640 : 800, panelMode, this._leftPanel === 'char')
  }
  hitTestQuestAlert(logicalX: number, logicalY: number): boolean {
    const rect = this.getQuestAlertBarLocalRect()
    if (!rect) return false
    if (isExtendedViewport(this.viewportProfile)) {
      const barPt = toControlBarLocal(logicalX, logicalY, this.getDockingLayout())
      return questAlertHit(rect, barPt.x, barPt.y)
    }
    return questAlertHit(rect, logicalX, logicalY)
  }
  setMercPortraitIconOpen113c(open: boolean): boolean {
    if (open && (isUiBlockedInClassic113c(0x23, this.worldPanels.gameExpansion !== false) || this.isSelfDeadUiLocked113c())) return false
    this.mercPortraitIconOpen113c = open; this.syncPublishedState(); return true
  }
  beginActLoadingScreen113c(act: number): void { this.actLoadingOverlay113c = { active: true, frame: 0, progress: 0, act: Math.trunc(act) }; this.syncPublishedState() }
  advanceActLoadingProgress113c(progress: number): void {
    if (!this.actLoadingOverlay113c.active) return
    const clamped = Math.max(0, Math.min(1, progress))
    this.actLoadingOverlay113c.progress = clamped; this.actLoadingOverlay113c.frame = Math.min(9, Math.floor(clamped * 9)); this.syncPublishedState()
  }
  finishActLoadingScreen113c(): void {
    if (!this.actLoadingOverlay113c.active) return
    this.actLoadingOverlay113c.progress = 1; this.actLoadingOverlay113c.frame = 9; this.actLoadingOverlay113c.active = false; this.syncPublishedState()
  }
  showHirelingTutorialPopup113c(): void { this.hirelingTutorialPopupVisible113c = true; this.syncPublishedState() }
  dismissHirelingTutorialPopup113c(): void {
    if (!this.hirelingTutorialPopupVisible113c) return
    this.hirelingTutorialPopupVisible113c = false; this.onDismissHirelingPopup?.(); this.syncPublishedState()
  }
  isPointInHirelingTutorialPopup113c(logicalX: number, logicalY: number): boolean {
    if (!this.hirelingTutorialPopupVisible113c) return false
    const cx = Math.trunc(this.viewportProfile.width / 2)
    return logicalX >= cx - 180 && logicalX <= cx + 180 && logicalY >= 72 && logicalY <= 104
  }
  syncEndgameQuestState113c(state: {
    readonly countdownDeadlineSec: number
    readonly countdownSec: number
    readonly classicEndgameCompleted: boolean
    readonly classicEndgameTitleFlag: boolean
    readonly classicEndgameTitleBits: number
    readonly expansionDiabloCompleted: boolean
    readonly baalQuestCompletedFlag: boolean
    readonly diabloDeathUnitId?: number | undefined
    readonly diabloStillDying?: boolean | undefined
  }): void { syncHudEndgameQuestState113c(this, state) }
  getEndgameCountdownRemainingSec113c(nowSec: number = Math.floor(Date.now() / 1000)): number {
    const st = this.endgameQuestState113c
    return computeVisibleEndgameCountdownSec113c(st.countdownDeadlineSec, nowSec, st.diabloDeathUnitId, st.diabloStillDying)
  }

  // --- Panel coordination, UI policy & escape menu ---
  openNpcMenuByName(name: string, screenX = 400, screenY = 220): boolean {
    const ok = this.worldPanels.openNpcMenuByName(name, screenX, screenY)
    if (ok) this.syncPublishedState()
    return ok
  }
  /** @internal */
  requireSink(action: string): HudCommandSink {
    if (!this._commandSink) throw new Error(`HudManager.${action}: no server command sink attached`)
    return this._commandSink
  }
  releaseReplacedServerPanel113c(incoming: Exclude<LeftPanelType, 'none'>): void { releaseReplacedHudServerPanel113c(this, incoming) }
  showVendorPanel(): void { showHudVendorPanel(this) }
  showStashPanel(): void { showHudStashPanel(this) }
  showCubePanel(): boolean { return showHudCubePanel(this) }
  openRecipeScroll113c(text?: string, color?: number): boolean { return openHudRecipeScroll113c(this, text, color) }
  hideLeftPanelFromWorld(kind: 'vendor' | 'stash' | 'cube' | 'orifice' | 'waypoint' | 'hire' | 'imbue' | 'add_sockets' | 'personalize'): void { hideHudLeftPanelFromWorld(this, kind) }
  dismissNpcMenu(): void { dismissHudNpcMenu(this) }
  leaveLeftPanel(prev?: LeftPanelType): void { leaveHudLeftPanel(this, prev) }
  togglePartyPortraits(isMultiplayer?: boolean): boolean { return toggleHudPartyPortraits(this, isMultiplayer) }
  toggleHelpOverlay(): boolean { return toggleHudHelpOverlay(this) }
  toggleLeftPanel(kind: Exclude<LeftPanelType, 'none'>, nowMs: number = performance.now()): void { toggleHudLeftPanel(this, kind, nowMs) }
  setLeftPanel(kind: LeftPanelType): void { setHudLeftPanel(this, kind) }
  openLeftPanel(kind: Exclude<LeftPanelType, 'none'>): void { this.setLeftPanel(kind) }
  toggleRightPanel(kind: 'inv' | 'skill'): void { toggleHudRightPanel(this, kind) }
  toggleBeltPopup113c(): void { toggleHudBeltPopup113c(this) }
  toggleSkillSpeedBar113c(side: 'left' | 'right' = 'right'): void { toggleHudSkillSpeedBar113c(this, side) }
  setRightPanelRaw(kind: 'inv' | 'skill'): void { setHudRightPanelRaw(this, kind) }
  armUiReopenGuard113c(nowMs: number = performance.now()): void { this.uiReopenGuardUntilMs = nowMs + 100 }
  isChatOrMenuOpenBlocked113c(nowMs: number = performance.now()): boolean { return nowMs < this.uiReopenGuardUntilMs }
  isSelfDeadUiLocked113c(): boolean { return Boolean(this.isDead || this.worldPanels.isDead) }
  getUiOpenContext113c(nowMs: number = performance.now()): UiOpenPreCheckContext { return getHudUiOpenContext113c(this, nowMs) }
  getOpenUiIds113c(): number[] { return getHudOpenUiIds113c(this) }
  requestOpenChatInput113c(nowMs: number = performance.now()): boolean { return requestHudOpenChatInput113c(this, nowMs) }
  applyUiPolicyClosesForExternal113c(close: readonly number[]): void { this.applyUiPolicyCloses113c(close, true) }
  /** @internal */
  applyUiPolicyCloses113c(close: readonly number[], closeLeft: boolean): void { applyHudUiPolicyCloses113c(this, close, closeLeft) }
  get escapeMenuOpen(): boolean { return this.worldPanels.escapeMenuOpen }
  set escapeMenuOpen(val: boolean) {
    if (val && !this.worldPanels.escapeMenuOpen) {
      this.worldPanels.escapeMenuSelectedIndex = 2; enterEscapeMenuScreen(this.worldPanels, 'main', 0)
    } else if (!val) {
      enterEscapeMenuScreen(this.worldPanels, 'main', 0); this.worldPanels.controlsDraftBindings = null
    }
    this.worldPanels.escapeMenuOpen = val; this.syncPublishedState()
  }
  get escapeMenuScreen(): EscapeMenuScreen { return this.worldPanels.escapeMenuScreen }
  set escapeMenuScreen(screen: EscapeMenuScreen) { enterEscapeMenuScreen(this.worldPanels, screen, 0); this.syncPublishedState() }
  get escapeMenuSelectedIndex(): EscapeMenuRowIndex { return this.worldPanels.escapeMenuSelectedIndex }
  set escapeMenuSelectedIndex(idx: EscapeMenuRowIndex) { this.worldPanels.escapeMenuSelectedIndex = idx; this.syncPublishedState() }
  configureEscapeMenuSettings(callbacks: {
    getSettings?: () => Partial<EscapeMenuSettingsSnapshot>
    onUpdateSettings?: (patch: EscapeMenuSettingsPatch) => void
    onToggleFullscreen?: () => void
  }): void { configureHudEscapeMenuSettings(this, callbacks) }
  getActiveKeyBindings(): KeyBindingsConfig { return resolveEscapeMenuSettings(this.worldPanels).keyBindings }
  toggleEscapeMenu(options?: { readonly respectReopenGuard?: boolean; readonly nowMs?: number }): boolean { return toggleHudEscapeMenu(this, options) }
  moveEscapeMenuSelection(delta: -1 | 1): EscapeMenuRowIndex { return moveHudEscapeMenuSelection(this, delta) }
  activateEscapeMenuIndex(index: EscapeMenuRowIndex = this.worldPanels.escapeMenuSelectedIndex): EscapeMenuAction { return activateHudEscapeMenuIndex(this, index) }
  handleEscapeMenuClick(logicalX: number, logicalY: number): EscapeMenuAction | string | null { return handleHudEscapeMenuClick(this, logicalX, logicalY) }
  handleWheel(deltaY: number): boolean { return handleHudWheel(this, deltaY) }
  closeAllPanels(options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  }): boolean { return closeAllHudPanels(this, options) }

  // --- Gold dialog & command helpers ---
  allocateStat(attr: 'strength' | 'dexterity' | 'vitality' | 'energy' | BaseStatKey, count?: number): boolean {
    const shortKey: BaseStatKey = attr === 'strength' ? 'str' : attr === 'dexterity' ? 'dex' : attr === 'vitality' ? 'vit' : attr === 'energy' ? 'ene' : attr
    return this._commandSink ? this._commandSink.allocateStat(shortKey, count) : false
  }
  useBeltSlot(col: number, shiftToMerc = false): boolean { return this.drinkBeltSlot(col, shiftToMerc) }
  dropInventoryGold(amount: number, _mousePos?: { x: number; y: number }): number { this._commandSink?.dropGold(amount); return 0 }
  goldDialogBalance(mode: GoldDialogMode): number { return goldDialogBalance(this, mode) }
  openGoldDialog(mode: GoldDialogMode): void { openGoldDialog(this, mode) }
  setGoldDialogAmount(amount: number): void { setGoldDialogAmount(this, amount) }
  typeGoldDialogKey(key: string): void { typeGoldDialogKey(this, key) }
  confirmGoldDialog(): void { confirmGoldDialog(this) }
  cancelGoldDialog(): void { cancelGoldDialog(this) }
  getGoldDialogLayout(): GoldDialogLayout { return getGoldDialogLayout(this) }
  /** @internal */
  handleGoldDialogClick(x: number, y: number): void { handleGoldDialogClick(this, x, y) }
  /** @internal */
  drawGoldDialog(ctx: CanvasRenderingContext2D): void { drawGoldDialog(this, ctx) }

  // --- Viewport, input, audio & focus ---
  resize(width: number, height?: number): ViewportProfile { return this.setViewportProfile(getViewportProfileBySize(width, height)) }
  /** @internal */
  invalidateCanvasRectCache(): void { this.cachedCanvasRect = null; this.cachedCanvasRectKey = '' }
  /** @internal */
  getCanvasRect(): DOMRect { return getHudCanvasRect(this) }
  getViewportProfile(): ViewportProfile { return this.viewportProfile }
  setViewportProfile(profileOrId: ViewportProfile | ViewportResolution): ViewportProfile {
    this.viewportProfile = getViewportProfile(profileOrId)
    this.worldPanels.viewportWidth = this.viewportProfile.width
    this.worldPanels.viewportHeight = this.viewportProfile.height
    this.touchControls.syncViewport(this.viewportProfile.width, this.viewportProfile.height)
    this.invalidateCanvasRectCache(); this.syncResolutionMode(); this.syncPublishedState()
    return this.viewportProfile
  }
  getViewportAnchors(): ViewportAnchorMetrics { return computeViewportAnchors(this.viewportProfile) }
  clientToLogical(clientX: number, clientY: number): { x: number; y: number } { return clientToLogical(clientX, clientY, this.getCanvasRect(), 1, this.viewportProfile) }
  logicalToClient(logicalX: number, logicalY: number): { x: number; y: number } { return logicalToClient(logicalX, logicalY, this.getCanvasRect(), 1, this.viewportProfile) }
  getDockingLayout(): DockingLayout { return getActiveHudDockingLayout(this) }
  isPointInMercPortrait(logicalX: number, logicalY: number): boolean {
    if (this.leftPanel !== 'none' || this.portraitDisplayMode113c === 2 || !this.merc || this.merc.isDead) return false
    const frameX = getMercPortraitFrameX113c(this)
    return logicalX >= frameX && logicalX <= frameX + 48 && logicalY >= 13 && logicalY <= 61
  }
  isPointInterceptedByHud(logicalX: number, logicalY: number): boolean { return isPointInterceptedByHud(this, logicalX, logicalY) }
  drinkBeltSlot(col: number, shiftToMerc = false): boolean { return drinkHudBeltSlot(this, col, shiftToMerc) }
  drinkInventoryPotion(itemId: number, code: string): boolean {
    if (this.isDead || this.inventory.cursorItem !== null || this.escapeMenuOpen) return false
    const sink = this._commandSink
    if (!sink) return false
    this.playItemUseUiSound(code)
    if (sink.onUseInventoryItem) sink.onUseInventoryItem(itemId); else sink.useItem(itemId)
    return true
  }
  /** @internal */
  playCantUseSound(): void { playHudCantUseSound(this) }
  /** @internal */
  playCantCarrySound(): void { playHudCantCarrySound(this) }
  /** @internal */
  playItemDropUiSound(item: UiInventoryItem | null | undefined): void { playHudItemDropUiSound(this, item) }
  /** @internal */
  playItemUseUiSound(itemOrCode: UiInventoryItem | string | null | undefined): void { playHudItemUseUiSound(this, itemOrCode) }
  /** @internal */
  triggerResurrect(): void { triggerHudResurrect(this) }
  handleMouseMove(logicalX: number, logicalY: number): void { handleHudMouseMove(this, logicalX, logicalY) }
  handleClick(logicalX: number, logicalY: number, button = 0, modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): void { handleHudClick(this, logicalX, logicalY, button, modifiers) }
  handleKeyDown(rawEvent: HudKeyDownInput): void { handleHudKeyDown(this, rawEvent) }
  isInputFocused(): boolean { return this.inputFocused }
  setInputFocused(focused: boolean): void {
    this.inputFocused = focused
    if (!focused) {
      this.cursor?.handleMouseUp?.(); this.handleHudMouseUp(-1, -1, 0); this.worldPanels.releaseMomentaryVendorButton()
      if (this.showGroundLabels) { this.showGroundLabels = false; this.syncPublishedState() }
    }
  }
  /** @internal */
  bindEvents(): void { bindHudWindowEvents(this) }
  dispose(): void { disposeHudWindowEvents(this) }
  handleHudMouseUp(logicalX: number, logicalY: number, button = 0, shiftKey?: boolean): void { handleHudMouseUp(this, logicalX, logicalY, button, shiftKey) }
  /** @internal */
  controlBarReleaseCallbacks(): { onToggleRun: () => void; onMiniPanelAction: (action: MiniPanelAction) => void } { return createControlBarReleaseCallbacks(this) }
  handleHudMouseDown(eOrX: MouseEvent | number, logicalY?: number, _viewportW?: number, _viewportH?: number): void { handleHudMouseDown(this, eOrX, logicalY, _viewportW, _viewportH) }
  /** @internal */
  handleVendorInventoryClick(x: number, y: number, isRightClick: boolean, isCtrlClick = false, viewportX: number = this.mouseX, viewportY: number = this.mouseY): boolean { return handleVendorInventoryClick(this, x, y, isRightClick, isCtrlClick, viewportX, viewportY) }
  /** @internal */
  forwardInventoryPanelClick(x: number, y: number, isRightClick: boolean, isShiftClick = false): boolean { return forwardInventoryPanelClick(this, x, y, isRightClick, isShiftClick) }
  /** @internal */
  forwardGridClick(buffer: number, col: number, row: number, hitItem: UiInventoryItem | null, isRightClick: boolean, isShiftClick = false): void { forwardGridClick(this, buffer, col, row, hitItem, isRightClick, isShiftClick) }
  /** @internal */
  handleSkillAllocated(skillId: number, count?: number): void { handleSkillAllocated(this, skillId, count) }
  /** @internal */
  computeActiveSkillDmgString(skillId: number): string { return computeHudSkillDamageString(skillId, this) }

  // --- Upgrade verdicts & ground item badges ---
  upgradeVerdictFor(item: UiInventoryItem): UpgradeVerdict | null { return computeHudUpgradeVerdictFor(this, item) }
  setItemInfo(config: ItemInfoConfig | null): void { this.itemInfo = config; this.worldPanels.showItemLevel = Boolean(config?.itemLevel) }
  /** @internal */
  groundUiItem(data: ItemData): UiInventoryItem { return resolveHudGroundUiItem(this, data) }
  groundLabelBadges(unitId: number): readonly ItemBadge[] { return resolveHudGroundLabelBadges(this, unitId) }
  groundLabelBadgesWidth(unitId: number): number { return computeHudGroundLabelBadgesWidth(this, unitId) }
  hidesGroundItem(unitId: number): boolean { return shouldHideHudGroundItem(this, unitId) }

  // --- Rendering & cursor layer ---
  /** @internal */
  hudRepaintUnchanged(nowMs: number): boolean { return hudRepaintUnchanged(this, nowMs) }
  /** @internal */
  ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D { return ensureCanvas2DContext(rawCtx) }
  render(nowMs: number = performance.now(), playerMoving = false): void { renderHudFrame(this, nowMs, playerMoving) }
  hasVisibleTopLeftPortraits(): boolean { return hasVisibleTopLeftPortraits(this) }
  renderGroundItemBeams(ctx: CanvasRenderingContext2D, nowMs: number): void { renderGroundItemBeams(this, ctx, nowMs) }
  renderOverheadSpeechBubbles(ctx: CanvasRenderingContext2D, nowMs: number): void { renderOverheadSpeechBubbles(this, ctx, nowMs) }
  renderChatOverlay(ctx: CanvasRenderingContext2D, screenWidth: number, nowMs: number): void { renderChatOverlay(this, ctx, screenWidth, nowMs) }
  renderChatInputBox(ctx: CanvasRenderingContext2D, screenWidth: number, screenHeight: number, nowMs: number): void { renderChatInputBox(this, ctx, screenWidth, screenHeight, nowMs) }
  /** @internal */
  renderCursorLayer(nowMs: number): void { renderCursorLayer(this, nowMs) }
  setCursorLayerActive(active: boolean): void { setCursorLayerActive(this, active) }
  renderCursor(ctx: CanvasRenderingContext2D, nowMs: number = performance.now()): void { renderCursor(this, ctx, nowMs) }
}
