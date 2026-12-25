/**
 * Diablo II v1.13c Complete HUD & UI Orchestrator (`src/ui/hud-manager.ts`).
 *
 * Coordinates:
 * - 800x600 Logical Viewport scaling onto the full-window `#d2-hud-canvas`
 * - Bottom 800px Control Panel (`control-bar.ts`), Life/Mana Globes (`globes.ts`),
 *   4x4 Belt (`belt.ts`), and Left/Right Skill Speedbar (`hotkeys.ts`)
 * - Left-Half Dock (`0..400, 0..553` + `800BorderFrame` Left):
 *   Character Sheet (`A`/`C`), Quest Log (`Q`), Waypoint Menu (`V`), Stash, Horadric Cube, Vendor
 * - Right-Half Dock (`400..800, 0..553` + `800BorderFrame` Right):
 *   Inventory & Equipment Paperdoll (`I`/`B`), Skill Tree (`T`)
 * - Top Monster Health Bar, Item Hover Tooltips, Ground `Alt` Item Labels, Area Entry Banner,
 *   and Authentic Hand Cursor (`CURSOR\ohand.dc6`) / Held `cursorItem` Sprite.
 *
 * Sub-modules:
 * - `hud-viewport-layout.ts`: Viewport & docking coordinate math, weapon/skill damage formatters
 * - `hud-gold-dialog.ts`: Gold drop / deposit / withdraw / trade modal dialog
 * - `hud-input-router.ts`: HUD hit-testing, keyboard shortcuts, mouse press/release & grid click routing
 * - `hud-world-overlays.ts`: Main HUD frame renderer, ground item beams, speech bubbles, chat & cursor layer
 */

import type { PotionShortageKind } from './potion-shortage-badge.ts'
import { D2FontRenderer, type D2ColorCode } from './font.ts'
import { formatKeyBindingCode, matchesKeyBinding } from '../settings/key-bindings.ts'
import type { GroundItemLabelBox } from '../../common/items/ground-items.ts'
import { GlobesHud } from './globes.ts'
import { BeltHud } from './belt.ts'
import { decideUiOpen113c, UI_113C, type UiOpenPreCheckContext } from './ui-policy-113c.ts'
import { SkillHotkeysHud } from './hotkeys.ts'
import { ControlBarHud, type MiniPanelAction } from './control-bar.ts'
import { TouchControlsHud } from './touch-controls.ts'
import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import { prepareDynamicItemsAtlas } from '../../common/items/item-palette-dyer.ts'
import { resolveHirelingName } from '../../common/units/hireling-table.ts'
import {
  computeVisibleEndgameCountdownSec113c,
  type EndgameQuestHudState113c,
} from '../world/quest-log-state.ts'
import {
  InventoryPanel,
  canPlayerUseUiItem,
  isUiItemUnidentified,
  type EquipSlotId,
  type UiInventoryItem,
} from './inventory.ts'
import { upgradeVerdict, type BuildProfile, type UpgradeVerdict } from '../../common/items/item-comparison.ts'
import { XpGainFeed, XpRateTracker } from './xp-bar.ts'
import { ToastFeed } from './toasts.ts'
import type { AutomapHudFootprint } from './minimap.ts'
import { onlineItemDataToUiInventoryItem } from '../../common/items/item-bridge.ts'
import type { ItemData } from '../../netproto/index.ts'
import { groundItemBadges, isLootHidden, type ItemInfoConfig } from './ground-item-info.ts'
import { badgesWidth, type ItemBadge } from './item-badges.ts'
import { D2_EXPERIENCE_TABLE_99 } from '../../common/skills/formulas.ts'
import { CharacterSheetPanel, type BaseStatKey } from './character-sheet.ts'
import { SkillTreePanel } from './skill-tree-panel.ts'
import {
  ESCAPE_MENU_ACTIONS,
  WorldPanelsHud,
  computeEscapeMenuLayout,
  enterEscapeMenuScreen,
  handleEscapeSubmenuMouseDown,
  handleEscapeSubmenuWheel,
  hitTestEscapeMenu,
  moveEscapeSubmenuSelection,
  navigateEscapeMenuBack,
  resolveEscapeMenuSettings,
  type EscapeMenuAction,
  type EscapeMenuRowIndex,
  type EscapeMenuScreen,
  type EscapeMenuSettingsPatch,
  type EscapeMenuSettingsSnapshot,
  type LeftDockPanelKind,
  type MonsterTargetHudInfo,
  type VendorTradeState,
} from './world-panels.ts'
import {
  CursorController,
  type BuySellCursorMode,
  type CursorAnimation,
  type CursorState,
} from './cursor.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import {
  getGameLang,
  setCurrentLang,
  toTblLang,
  type GameLang,
  type TblLang,
} from '../i18n/lang.ts'
import { setTooltipLocale } from '../../common/items/item-tooltip.ts'
import {
  computeViewportAnchors,
  getViewportProfile,
  getViewportProfileBySize,
  isExtendedViewport,
  VIEWPORT_800x600,
  type ViewportAnchorMetrics,
  type ViewportProfile,
} from '../view/viewport-profile.ts'
import type {
  GroundItemEnhancementsConfig,
  HudEnhancementsConfig,
  ViewportResolution,
} from '../settings/client-settings.ts'
import { questAlertHit, questAlertRect, type QuestAlertRect } from '../world/quest-log-state.ts'

import {
  clientToLogical,
  computeDockingLayout,
  computeHudSkillDamageString,
  getActiveHudDockingLayout,
  getHudCanvasRect,
  logicalToClient,
  toControlBarLocal,
  type DockingLayout,
  type GroundItemBeamDescriptor,
} from './hud-viewport-layout.ts'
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
  ensureCanvas2DContext,
  hasVisibleTopLeftPortraits,
  getMercPortraitFrameX113c,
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
import {
  LevelEntryTitle113c,
  type LevelEntryTitleQuestSource,
} from '../../common/world/level-entry-title-113c.ts'
import {
  LEVEL_ENTRY_TITLE_ATLAS,
  LEVEL_ENTRY_TITLE_KEY_BY_LEVEL,
} from '../../common/world/level-entry-titles-113c.ts'
import { SharedAssetPool } from '../multibox/shared-asset-pool.ts'

export * from './hud-viewport-layout.ts'
export * from './hud-gold-dialog.ts'
export * from './hud-input-router.ts'
export * from './hud-world-overlays.ts'

export { CHAR_PANEL_ORIGIN } from './character-sheet.ts'
export { INV_PANEL_ORIGIN, INV_GRID_ORIGIN } from './inventory.ts'
export { SKILL_PANEL_ORIGIN } from './skill-tree-panel.ts'
export {
  STASH_PANEL_ORIGIN,
  STASH_GRID_ORIGIN,
  CUBE_PANEL_ORIGIN,
  CUBE_GRID_ORIGIN,
  CUBE_TRANSMUTE_BTN_BOUNDS,
  CUBE_CLOSE_BTN_BOUNDS,
  VENDOR_PANEL_ORIGIN,
  VENDOR_GRID_ORIGIN,
  ESCAPE_MENU_ACTIONS,
  computeEscapeMenuLayout,
  computeOptionsSubmenuLayout,
  computeControlsMenuLayout,
  hitTestEscapeMenu,
  type EscapeMenuAction,
  type EscapeMenuRowIndex,
  type EscapeMenuScreen,
  type EscapeMenuSettingsPatch,
  type EscapeMenuSettingsSnapshot,
} from './world-panels.ts'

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
  confirmQuestReward?(itemId?: number): void
  closeActiveNpcPanel?(): void
  closeHoradricOrifice?(orificeObjectId?: number): void
  handleNpcMenuAction?(action: string, payload?: any): void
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

/** Parse the numeric server item id carried by a `UiInventoryItem` synced from `ClientWorld`; throws otherwise. */
export function serverItemIdOf(item: UiInventoryItem): number {
  const id = Number(item.id)
  if (!Number.isInteger(id) || id < 0) throw new Error(`HUD item "${item.id}" has no server item id`)
  return id
}

export class HudManager {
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

  /**
   * Idle 25fps throttle for the 2D HUD repaint (see {@link shouldRenderHudFrame}).
   * Off by default so tests forcing `render(t)` per mutation keep drawing every
   * call; the production main loop enables it.
   */
  enableIdleThrottle = false
  private lastHudFrameTiming: { mouseX: number; mouseY: number; drawMs: number } | null = null

  private _leftPanel: LeftPanelType = 'none'
  get leftPanel(): LeftPanelType {
    return this._leftPanel
  }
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

  private _rightPanel: 'none' | 'inv' | 'skill' = 'none'
  get rightPanel(): 'none' | 'inv' | 'skill' {
    return this._rightPanel
  }
  set rightPanel(val: 'none' | 'inv' | 'skill') {
    this._rightPanel = val
    this.inventory.visible = val === 'inv'
    this.skillTree.visible = val === 'skill'
    if (val !== 'skill') {
      this.skillTree.hoveredSkill = null
    }
    this.syncControlBarPanels()
  }

  /** Sync D2Client.dll 0x6FB13880 (left panel) & 0x6FB137B0 (right panel) state into ControlBarHud. */
  syncControlBarPanels(): void {
    // D2Client.dll 0x6FB13880 (`IsLeftSideBlockingMiniPanel`): includes UI 0x03 (`hotkeys.openPopup !== null`, 0x6FB138D6)
    // and EXCLUDES UI 0x0E (anvil/use-item: `imbue`/`add_sockets`/`personalize`/`orifice`), `hire`, and UI 0x25 (`recipescroll`).
    const isUseItemAnvil =
      this._leftPanel === 'imbue' ||
      this._leftPanel === 'add_sockets' ||
      this._leftPanel === 'personalize' ||
      this._leftPanel === 'orifice'
    this.controlBar.leftPanelOpen =
      (this._leftPanel !== 'none' &&
        this._leftPanel !== 'hire' &&
        this._leftPanel !== 'recipescroll' &&
        !isUseItemAnvil) ||
      this.hotkeys.openPopup !== null
    // D2Client.dll 0x6FB137B0: includes UI 0x03 (skill speedbar, 0x6FB137F8) and expanded multi-row belt (0x6FB13807..0x6FB1382D).
    this.controlBar.rightPanelOpen =
      this._rightPanel !== 'none' ||
      this._leftPanel === 'msg' ||
      COMPOSITE_INVENTORY_LEFT_PANELS.has(this._leftPanel) ||
      this.hotkeys.openPopup !== null ||
      (this.belt.isExpanded && this.belt.maxRows > 1)
  }
  isRunning = true
  itemInfo: ItemInfoConfig | null = null
  private altGroundLabels = false
  get showGroundLabels(): boolean {
    return this.altGroundLabels || Boolean(this.itemInfo?.alwaysShow)
  }
  set showGroundLabels(shown: boolean) {
    this.altGroundLabels = shown
  }
  /** Screen-space (800x600 viewport) ground item label boxes laid out for the current frame. */
  groundItemLabelBoxes: readonly GroundItemLabelBox[] = []
  /** Screen-space (logical viewport) Diablo III-style loot beams for Unique/Set ground items (Issue #957). */
  groundItemBeams: readonly GroundItemBeamDescriptor[] = []
  private groundItemEnhancements: GroundItemEnhancementsConfig = {
    showUniqueSetBeams: false,
    alwaysShowUniqueSetLabels: false,
  }
  /** Server-authoritative vitals (`0x18`/`0x95` + stats 6..11); 0 until the server sends them. */
  stamina = 0
  maxStamina = 0
  /** Bar blue state mask (`136 | 180`: Stamina Shrine or Stamina Potion, `D2Client.dll 0x6FAD7927`). */
  isStaminaBlue = false
  /** Tooltip blue state (`136` ONLY: Stamina Shrine, `D2Client.dll 0x6FAD79C7`). */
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

  /**
   * Level entry title ("Entering The Blood Moor", D2Client.dll 0x6fb6f0d0). Per client, not per game:
   * `g_nLastLevel` (0x6fbd3410) is never reset by the game init.
   */
  readonly levelEntryTitle = new LevelEntryTitle113c(LEVEL_ENTRY_TITLE_KEY_BY_LEVEL)
  /** `g_QuestAvail` reader for the title quest overrides (set by `OnlineSession`). */
  levelEntryQuestSource: LevelEntryTitleQuestSource | null = null
  /**
   * Local player's room level (`D2Common #10826(#10331(player))`), `null` with no player / room
   * (set by `OnlineSession`). Unwired HUDs fall back to `worldPanels.currentLevelId`.
   */
  levelEntryLevelSource: (() => number | null) | null = null

  /** Level id `0x6fb6f0d0` sees this frame. */
  resolveLevelEntryLevelId(): number | null {
    return this.levelEntryLevelSource !== null ? this.levelEntryLevelSource() : this.worldPanels.currentLevelId
  }

  /** Server-authoritative death / mercenary / party / trade state synced by `HudModel`. */
  isDead = false
  /** Local player unit mode (`[player+0x10]`; `17` = `PLRMODE_DEAD`, `0` = `PLRMODE_DEATH`, `0x6FB71B0D`). */
  selfMode: number | undefined = undefined
  /** `D2Client.dll 0x6FB6EFA4`: `[gameInfo+0x1EB] & 4` (Hardcore character). */
  isHardcore = false
  /** `D2Client.dll 0x6FBCC390`: `0` Normal, `1` Nightmare, `2` Hell. */
  difficulty = 0
  /** `D2Client.dll 0x6FB6EFCD`: `STAT_GOLDLOST` (`0xAF = 175`). */
  goldLost = 0
  /** `D2Client.dll 0x6FAD8FCC` / `0x6FB28CBA`: `STATE_UNINTERRUPTABLE` (`0x36 = 54`). */
  uninterruptableState = false
  /** `D2Client.dll 0x6FBC97F8`: 25 Hz global frame counter for `SmoothVitalStat` (`0x6FAD6B20`). */
  simFrame: number | undefined = undefined
  /** `D2Client.dll 0x6FAD9110`: configured bottom-row belt hotkey labels. */
  beltHotkeyLabels: readonly [string, string, string, string] = ['1', '2', '3', '4']
  /**
   * When `true` (Standalone Trade Hall `/trade.html`), `HudManager`:
   * - loads only the 16 Trade Hall panel/item/cursor images + fonts (`loadAssets(baseUrl, { tradeHallOnly: true })`)
   * - skips control bar, globes, belt, skill speedbar, portraits, and level-entry title rendering
   * - keeps the Right-Half Dock (`invchar6.dc6` Inventory) open alongside the Left-Half Dock (`stash` / `trade` / `cube`)
   * - blocks accidental `dropItem` onto the unrendered town ground when clicking outside panels with a `cursorItem`.
   */
  tradeHallMode = false
  /** Optional status text displayed on the Left-Half Dock when `tradeHallMode` is true and `leftPanel === 'none'`. */
  tradeHallIdleHint: {
    readonly title: string
    readonly subtitle?: string | undefined
  } | null = null
  merc: any = null
  hireList: readonly any[] = []
  mercHireList: readonly any[] = []
  partyMembers: any[] = []
  summonPortraits: any[] = []
  chatOverlayMessages: readonly {
    readonly kind?: string | undefined
    readonly speaker?: string | undefined
    readonly text: string
    readonly color?: number | undefined
    readonly createdAtMs?: number | undefined
    readonly expireAtMs?: number | undefined
  }[] = []
  messageLogEntries: readonly {
    readonly kind?: string | undefined
    readonly speaker?: string | undefined
    readonly text: string
    readonly color?: number | undefined
    readonly font?: number | import('./font.ts').D2FontName | undefined
    readonly createdAtMs?: number | undefined
  }[] = []
  /**
   * D2Client.dll `0x6FB2C8F0` standalone object banner (`[0x6FBC3A60]`), mirrored from the world by
   * the HUD sync. `seq` identifies one S2C 0x27 raise; the expiry is latched when a new `seq` is seen.
   */
  standaloneObjectBanner: { readonly seq: number; readonly text: string } | null = null
  standaloneObjectBannerShownSeq = 0
  standaloneObjectBannerExpireAtMs = 0
  overheadSpeechBubbles: readonly {
    readonly unitType?: string | undefined
    readonly unitId?: number | undefined
    readonly unitKey?: string | undefined
    readonly text: string
    readonly color?: number | undefined
    readonly screenX: number
    readonly screenY: number
    readonly expireAtMs?: number | undefined
  }[] = []
  showFps = false
  /** `D2Client.dll 0x6FB20819` (`/fps` compact) vs `0x6FB2091F` (`/framerate` full). */
  fpsMode: 'compact' | 'full' | undefined = undefined
  /** Optional hook invoked by bare `soundchaosdebug` (`D2Client.dll 0x6FB20ADB -> 0x6FB38D00`). */
  onSoundChaosDebug: (() => void) | null = null
  /** Mirrors `D2Client.dll [0x6FBCBF40]` (`soundchaosdebug` toggle). */
  soundChaosDebug = false
  /** Mirrors whether the automap overlay (`UI_113C.automap = 0x0A`) is currently visible. */
  automapOpen = false
  /** `D2Client.dll 0x6FBCC240`: `0` = top-right minimap (default), non-zero = top-left minimap. */
  autoMapPos: 0 | 1 = 0
  /**
   * `D2Client.dll [0x6FBCC284]` (`gPortraitDisplayMode`, `0x6FB0C3D0`):
   * - `0`: all portraits shown (party + merc + summons)
   * - `1`: multiplayer only — party portraits hidden, merc/summons shown (`0x6FB0C488`)
   * - `2`: all portraits hidden (`0x6FB0C403` / `0x6FB0C42A`)
   */
  portraitDisplayMode113c: 0 | 1 | 2 = 0
  /** `D2Client.dll [0x6FBAAE0C]` (`UI[0x23]` portrait strip expansion state). */
  portraitUiOpen113c = false
  /** `D2Client.dll [0x6FBCC394] != 0`: multiplayer game flag (enables 3-state `Z` portrait cycle). */
  isMultiplayerGame113c = false
  get showPartyPortraits(): boolean {
    return this.portraitDisplayMode113c !== 2
  }
  set showPartyPortraits(val: boolean) {
    this.portraitDisplayMode113c = val ? 0 : 2
    this.portraitUiOpen113c = val && this.worldPanels.gameExpansion !== false
  }
  helpOverlayOpen = false
  /** D2Client.dll `0x6fb20140` (`CHAT_DrawChatInputBox`): true while in-game chat input box is open. */
  chatInputOpen = false
  /** D2Client.dll `[0x6FBCC3A4]` (`gbDisconnecting`): true while leaving game / disconnecting session (`0x6FB20267`). */
  disconnecting = false
  /** Host hook toggling the real DOM chat input (soft keyboard on touch); set by `main.ts`. */
  onToggleChatInput: (() => void) | null = null
  /** Host hook hiding/clearing/blurring the real DOM chat input on policy close without submitting. */
  onCloseChatInput: (() => void) | null = null
  /** Touch context `[A]` / ground-label interaction hook; set by `CommandMapper` (#1967). */
  onTouchLootInteract:
    | ((target: { readonly id: number; readonly kind: 'item' | 'npc' | 'object' | 'warp' }) => void)
    | null = null
  /** D2Client.dll `0x6fb8a468` (`g_wszChatInputBuffer`): active typed string in in-game chat input box. */
  chatInputText = ''
  showXpBar = false
  readonly xpRate = new XpRateTracker()
  readonly xpGains = new XpGainFeed()
  readonly toasts = new ToastFeed()
  lowLifeWarning = false
  upgradeHints = false
  resolveGroundItem: ((unitId: number) => ItemData | undefined) | null = null
  resolveBuild: (() => BuildProfile) | null = null
  private readonly groundUiItems = new WeakMap<ItemData, UiInventoryItem>()
  private upgradeVerdicts = new Map<UiInventoryItem, UpgradeVerdict | null>()
  private upgradeMarkersKey = ''
  autoCombatBadge: { readonly on: boolean; readonly key: string } | null = null
  potionShortage: PotionShortageKind | null = null
  currentFps = 0
  /** `D2Client.dll [0x6FBC9810]`: average skipped frames/sec over the last 3000 ms window. */
  skippedFps = 0
  /** `D2Client.dll 0x6FB0AB2A`: renderer label displayed by `Video: %s`. */
  videoMode = 'WebGL2'
  /** Optional extended `/framerate` (`[0x6FBCC2C8] == 0`) memory/cache counters (`0x6FB0AB4B..0x6FB0ABD3`). */
  fpsExtendedStats: {
    readonly gfxMemory?: number | undefined
    readonly cofMemory?: number | undefined
    readonly cofMemoryMax?: number | undefined
    readonly spriteCacheMemory?: number | undefined
    readonly spriteCacheMemoryMax?: number | undefined
    readonly asyncFiles?: number | undefined
    readonly celDataCacheMemory?: number | undefined
    readonly celDataCacheMemoryMax?: number | undefined
  } | null = null
  pingMs = 0
  trade: any = null
  pendingIdentifyScrollId: number | null = null
  /** Generic S2C 0x3F cursor target mode (`D2Client.dll [0x6fbcb854]`: 5 idle, 6 targeting). */
  cursorTargetMode: 5 | 6 = 5
  /** Generic S2C 0x3F cursor target icon (`D2Client.dll [0x6fbcb858]`). */
  cursorTargetIcon = 0
  /** Generic S2C 0x3F cursor target item GUID (`D2Client.dll [0x6fbcb834]`). */
  cursorTargetItemId: number | null = null
  /** S2C 0x3F cursor target skillId (`0xFFFF` = item target, otherwise spell icon). */
  cursorTargetSkillId = 0xffff

  /** Resets S2C 0x3F cursor target fields to idle (`D2Client.dll 0x6fb36d2e..0x6fb36d44`). */
  clearCursorTargetState(): void {
    this.cursorTargetMode = 5
    this.cursorTargetIcon = 0
    this.cursorTargetItemId = null
    this.cursorTargetSkillId = 0xffff
  }

  /** Optional 2D rendering context override (used by headless/unit tests). */
  ctx: CanvasRenderingContext2D | null = null
  /** Optional weapon switch callback. */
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

  mouseX = 400
  mouseY = 300

  /** Optional target monster on top plaque. */
  targetMonster: MonsterTargetHudInfo | null = null
  /** Optional world-space overhead label for a hovered interactable NPC (`D2Client.dll` `0x6fb70920`). */
  hoveredNpcLabel: {
    readonly text: string
    readonly screenX: number
    readonly screenY: number
    /** Optional `D2Win.#10070` / `0x6FB70450` / `0x6FB707C0` overhead text color (`0` white, `1` red). */
    readonly color?: D2ColorCode
    /** Optional `0..128` HP ratio bar (`D2Client.dll 0x6FB70450` / `0x6FB707C0` / `0x6FB70390`). */
    readonly hpRatio128?: number
    /** Source unit category (`D2Client.dll 0x6FB70C82`/`0x6FB7102C`/`0x6FB707C3`) for `npcSpeech`/`npcMenu` gating. */
    readonly category?: 'npc' | 'object' | 'player' | 'merc' | 'decoy' | 'warp'
  } | null = null

  private images = new Map<string, HTMLImageElement>()
  private loadingDoorFrames: {
    loadingDoor?: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[]
    loadingDoorLocal?: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[]
  } = {}
  private itemRects: Record<string, { x: number; y: number; w: number; h: number }> = {}
  private portraitRects: Record<string, { x: number; y: number; w: number; h: number }> =
    (BAKED_UI_MANIFEST as any).portraitRects ?? {}
  private decodedDc6Count = 415
  private dc6DecodeFailures = 0
  private eventsBound = false
  private inputFocused = true
  /** #954: `[target, type, handler, options]` tuples registered by `bindEvents` for `dispose()`. */
  private readonly boundWindowEvents: [
    Window | HTMLCanvasElement,
    string,
    EventListener,
    (boolean | AddEventListenerOptions | undefined)?,
  ][] = []
  /** #940 R2: container revision mirrored by `HudModel.syncFromWorldImpl` (repaint skip-gate input). */
  hudRevision = -1
  /** #940 R2: last full 2D repaint timestamp (4Hz safety repaint anchor). */
  private lastFullHudRepaintMs = -Infinity
  /** #940 R2: signature of the last fully painted idle frame. */
  private lastIdleRepaintSignature: string | null = null
  /**
   * #940 R3: dedicated cursor layer. When present, the animated cursor is
   * composited on its own canvas above the HUD canvas every render frame, so
   * cursor animation no longer forces a full HUD repaint (it is excluded from
   * the skip signature). When absent (tests, headless harnesses) the cursor is
   * drawn into `hudCanvas` during full repaints, exactly as before.
   */
  private readonly cursorCanvas: HTMLCanvasElement | null

  /**
   * #940 R2 conservative repaint-skip test (idle throttle only).
   */
  private hudRepaintUnchanged(nowMs: number): boolean {
    return hudRepaintUnchanged(this, nowMs)
  }

  readonly state: PublishedHudState = {
    ready: false,
    dc6DecodeFailures: 0,
    decodedDc6Count: 415,
    cursorState: 'POINTING',
    cursorTradeMode: null,
    cursorAnimation: 'protate',
    cursorFrameIndex: 0,
    assetsLoaded: {
      ctrlPnl: false,
      globes: false,
      borders: false,
      invSheet: false,
      charSheet: false,
      skillTree: false,
      font: false,
      itemsAtlas: false,
      questsAtlas: false,
    },
    leftPanel: 'none',
    rightPanel: 'none',
    beltExpanded: false,
    beltPotionsCount: 0,
    miniPanelOpen: true,
    isRunning: true,
    showGroundLabels: false,
    cursorItem: null,
    equippedSlots: [],
    bagItemsCount: 0,
    weaponSwapSet: 0,
    leftSkillId: 0,
    rightSkillId: 0,
    characterLevel: 0,
    statPoints: 0,
    skillPoints: 0,
    hp: 0,
    maxHp: 0,
    mana: 0,
    maxMana: 0,
    stamina: 0,
    maxStamina: 0,
    docking: computeDockingLayout(800, 600, 1),
    vendorTradeState: 'idle',
  }

  /** `null` until the server assigns the character class (see `setCharacterClass`). */
  currentClass: CharacterClassCode | null = null
  private _commandSink: HudCommandSink | null = null

  /**
   * D2Client gold dialog: mode `0` drop (string 4033), `3` deposit (4049), `4` withdraw (4050).
   */
  goldDialog: GoldDialogState | null = null

  /**
   * 1.13c Quest Alert button state (`UI 0x11`, `D2Client.dll` `0x6fba9e20`, `0x6facc980`, `0x6facd840`, `0x6face5f0`).
   * Bound by `HudModel` to `ClientWorld.questLog`.
   */
  questAlert: {
    readonly alertVisible: boolean
    readonly alertPressed: boolean
    pressAlert(inside: boolean): boolean
    releaseAlert(inside: boolean): boolean
  } | null = null

  private getPanelModeBitmask(): number {
    return (this._leftPanel !== 'none' ? 2 : 0) | (this._rightPanel !== 'none' ? 1 : 0)
  }

  getQuestAlertBarLocalRect(): QuestAlertRect | null {
    if (!this.questAlert?.alertVisible) return null
    if (this.isDead || Boolean((this.worldPanels as any).isDead)) return null
    const panelMode = this.getPanelModeBitmask()
    if (panelMode === 3 || this._leftPanel === 'quest') return null
    const is640 = this.syncResolutionMode()
    return questAlertRect(is640 ? 640 : 800, panelMode, this._leftPanel === 'char')
  }

  hitTestQuestAlert(logicalX: number, logicalY: number): boolean {
    const rect = this.getQuestAlertBarLocalRect()
    if (!rect) return false
    if (isExtendedViewport(this.viewportProfile)) {
      const docking = this.getDockingLayout()
      const barPt = toControlBarLocal(logicalX, logicalY, docking)
      return questAlertHit(rect, barPt.x, barPt.y)
    }
    return questAlertHit(rect, logicalX, logicalY)
  }

  /**
   * Server-authoritative command sink (online: `HudModel`). When attached, HUD interactions only emit
   * `ClientCommand`s; all displayed state changes arrive back from the server through `HudModel.syncFromWorld()`.
   */
  get commandSink(): HudCommandSink | null {
    return this._commandSink
  }

  set commandSink(sink: HudCommandSink | null) {
    this._commandSink = sink
    this.hotkeys.onSelectSkill = sink ? (side, skillId, itemId) => sink.selectSkill(side, skillId, itemId) : undefined
  }

  /**
   * Apply the server-assigned character class (MCP character list / `0x59` UnitAssign classId) to every
   * class-dependent panel: skill tree layout, quickbar, character sheet and item requirement context.
   * Hard points, bonus levels and quickbar skills are cleared; `HudModel` rebuilds them from the server skill list.
   */
  setCharacterClass(classCode: CharacterClassCode): void {
    if (this.tradeHallMode) {
      this.currentClass = classCode
      this.charSheet.classCode = classCode
      this.inventory.updatePlayerContext({ classCode })
      this.syncPublishedState()
      return
    }
    if (this.currentClass === classCode && this.skillTree.characterClass === classCode) {
      this.hotkeys.preloadClassSkillIcons(classCode)
      return
    }
    this.currentClass = classCode
    this.charSheet.classCode = classCode
    this.skillTree.setClass(classCode)
    this.skillTree.hardPoints.clear()
    this.skillTree.bonusLevels.clear()
    this.hotkeys.setAvailableSkills([])
    this.hotkeys.preloadClassSkillIcons(classCode)
    this.inventory.updatePlayerContext({ classCode })
    this.syncPublishedState()
  }

  /**
   * Normalize a campfire class ID (`'am'`, `'so'`, `'ne'`, `'pa'`, `'ba'`, `'dz'`, `'as'`),
   * sprite token (`'ai'`), or 3-letter class code (`'ama'`, `'sor'`, `'nec'`, `'pal'`, `'bar'`, `'dru'`, `'ass'`)
   * and preload all 30 class skill icons, universal action/scroll icons, and 3 skill tree tab backgrounds.
   */
  preloadForCharacterClass(classOrToken: string): CharacterClassCode | null {
    const map: Readonly<Record<string, CharacterClassCode>> = {
      am: 'ama',
      ama: 'ama',
      amazon: 'ama',
      so: 'sor',
      sor: 'sor',
      sorceress: 'sor',
      ne: 'nec',
      nec: 'nec',
      necromancer: 'nec',
      pa: 'pal',
      pal: 'pal',
      paladin: 'pal',
      ba: 'bar',
      bar: 'bar',
      barbarian: 'bar',
      dz: 'dru',
      dr: 'dru',
      dru: 'dru',
      druid: 'dru',
      as: 'ass',
      ai: 'ass',
      ass: 'ass',
      assassin: 'ass',
    }
    const normalized = map[classOrToken.trim().toLowerCase()] ?? null
    if (normalized === null) return null
    this.setCharacterClass(normalized)
    return normalized
  }

  private _lang: TblLang = 'CHI'

  get lang(): TblLang {
    return this._lang
  }

  set lang(val: TblLang) {
    this.setLang(val)
  }

  private resolveLocalizedMercLabel(merc: any, lang: TblLang = this._lang): string {
    if (!merc) return lang === 'CHI' ? '佣兵' : 'Merc'
    const isRealMercName = (s: unknown): s is string =>
      typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
    const rawClassId = Number(merc.classId ?? merc.hcIdx ?? 0)
    const normClassId = rawClassId === 560 ? 561 : rawClassId
    const tblName =
      typeof merc.nameId === 'number' && merc.nameId >= 0 && (normClassId > 0 || merc.nameId >= 1000)
        ? resolveHirelingName(normClassId, merc.nameId, lang)
        : ''
    const validTblName = isRealMercName(tblName) ? tblName : ''
    const validNameZh = isRealMercName(merc.nameZh) ? merc.nameZh : ''
    const validNameEn = isRealMercName(merc.nameEn) ? merc.nameEn : ''
    const validName = isRealMercName(merc.name) ? merc.name : ''
    if (lang === 'CHI') {
      return String(validNameZh || validTblName || validName || merc.name || '佣兵')
    }
    return String(validNameEn || validTblName || validName || merc.name || 'Merc')
  }

  setLang(lang: GameLang | TblLang): void {
    const tbl = toTblLang(lang)
    this._lang = tbl
    setCurrentLang(tbl === 'ENG' ? 'en' : 'zh')
    setTooltipLocale(tbl === 'ENG' ? 'en' : 'zh')
    this.worldPanels.setLanguage(tbl)
    this.charSheet.lang = tbl
    this.skillTree.lang = tbl
    this.hotkeys.lang = tbl
    this.controlBar.lang = tbl
    this.globes.lang = tbl
    this.syncBeltHotkeyLabels()
    const isRealMercName = (s: unknown): s is string =>
      typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
    const syncMercObjLang = (m: any) => {
      if (!m || typeof m !== 'object') return
      const rawClassId = Number(m.classId ?? m.hcIdx ?? 0)
      const normClassId = rawClassId === 560 ? 561 : rawClassId
      if (typeof m.nameId === 'number' && m.nameId >= 0 && (normClassId > 0 || m.nameId >= 1000)) {
        if (!isRealMercName(m.nameEn)) {
          const en = resolveHirelingName(normClassId, m.nameId, 'ENG')
          if (isRealMercName(en)) {
            m.nameEn = en
          }
        }
        if (!isRealMercName(m.nameZh)) {
          const zh = resolveHirelingName(normClassId, m.nameId, 'CHI')
          if (isRealMercName(zh)) {
            m.nameZh = zh
          }
        }
      }
      if (!isRealMercName(m.nameEn) && isRealMercName(m.name) && m.name !== m.nameZh) {
        m.nameEn = m.name
      }
      if (isRealMercName(m.nameEn) || isRealMercName(m.nameZh)) {
        m.name = this.resolveLocalizedMercLabel(m, tbl)
      }
    }
    syncMercObjLang(this.merc)
    if (this.worldPanels.merc !== this.merc) {
      syncMercObjLang(this.worldPanels.merc)
    }
  }

  /** Optional callback invoked when an Escape menu row is activated ('options' | 'saveAndExit' | 'returnToGame'). */
  onEscapeMenuAction?: ((action: EscapeMenuAction) => void) | undefined
  /** Optional 1.13c UI sound callback (Sounds.txt row index). */
  onPlayUiSound?: ((soundId: number) => void) | undefined

  private playCantUseSound(): void {
    playHudCantUseSound(this)
  }

  private playCantCarrySound(): void {
    playHudCantCarrySound(this)
  }

  /** D2Client.dll 0x6fb31e40: play item dropsound when placing/equipping an item in a container/slot. */
  private playItemDropUiSound(item: UiInventoryItem | null | undefined): void {
    playHudItemDropUiSound(this, item)
  }

  /** D2Client.dll 0x6fb31d70: play item usesound when using an item (potion drink / scroll / tome). */
  private playItemUseUiSound(itemOrCode: UiInventoryItem | string | null | undefined): void {
    playHudItemUseUiSound(this, itemOrCode)
  }

  private readonly hudCanvas: HTMLCanvasElement
  get canvas(): HTMLCanvasElement {
    return this.hudCanvas
  }

  private readonly callbacks: {
    onToggleAutomap: () => void
    onWaypointTeleport: (act: number, slug: string, levelId?: number) => void
    onToggleAutomapMode?: () => void
    onCycleAutomapFade?: () => void
    onToggleAutomapParty?: () => void
    onToggleAutomapNames?: () => void
    onResetAutomapPan?: () => void
    onClearScreenAutomapCenter?: () => void
    onCloseAutomap?: () => void
    onSetAutomapCenter?: (enabled: boolean) => void
    onPanAutomap?: (dx: number, dy: number) => boolean
    onRenderAutomapOverlay?: (
      ctx: CanvasRenderingContext2D,
      font: D2FontRenderer,
      logicalWidth: number,
      logicalHeight: number,
    ) => AutomapHudFootprint | null | void
    onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
    onDropItemToGround?: (item: UiInventoryItem, mousePos?: { x: number; y: number }) => void
    onDropGoldToGround?: (amount: number, mousePos?: { x: number; y: number }) => void
    onEscapeMenuAction?: (action: EscapeMenuAction) => void
    onPlayUiSound?: (soundId: number) => void
  }
  constructor(
    hudCanvas?: HTMLCanvasElement | null,
    callbacks?: {
      onToggleAutomap?: () => void
      onWaypointTeleport?: (act: number, slug: string, levelId?: number) => void
      onToggleAutomapMode?: () => void
      onCycleAutomapFade?: () => void
      onToggleAutomapParty?: () => void
      onToggleAutomapNames?: () => void
      onResetAutomapPan?: () => void
      onClearScreenAutomapCenter?: () => void
      onCloseAutomap?: () => void
      onSetAutomapCenter?: (enabled: boolean) => void
      onPanAutomap?: (dx: number, dy: number) => boolean
      onRenderAutomapOverlay?: (
        ctx: CanvasRenderingContext2D,
        font: D2FontRenderer,
        logicalWidth: number,
        logicalHeight: number,
      ) => AutomapHudFootprint | null | void
      onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
      onDropItemToGround?: (item: UiInventoryItem, mousePos?: { x: number; y: number }) => void
      onDropGoldToGround?: (amount: number, mousePos?: { x: number; y: number }) => void
      onEscapeMenuAction?: (action: EscapeMenuAction) => void
      onPlayUiSound?: (soundId: number) => void
    },
    cursorCanvas?: HTMLCanvasElement | null,
  ) {
    // #913: belt rows (`Belts.txt numboxes / 4`) always follow the item in the belt body location.
    this.belt.bindEquippedBeltSource(() => this.inventory.equipped.belt ?? null)
    this.controlBar.smoother = this.globes.smoother
    this.syncBeltHotkeyLabels()
    this.cursorCanvas = cursorCanvas ?? null
    this.hudCanvas =
      hudCanvas ??
      ({
        width: 800,
        height: 600,
        clientWidth: 800,
        clientHeight: 600,
        style: { cursor: 'none', pointerEvents: 'none' },
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: this.viewportProfile.width,
          height: this.viewportProfile.height,
          right: this.viewportProfile.width,
          bottom: this.viewportProfile.height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
        getContext: () => null,
        addEventListener: () => {},
      } as unknown as HTMLCanvasElement)
    this.callbacks = {
      onToggleAutomap: () => {},
      onWaypointTeleport: () => {},
      ...callbacks,
    }
    this.onEscapeMenuAction = callbacks?.onEscapeMenuAction
    this.onPlayUiSound = callbacks?.onPlayUiSound
    this.worldPanels.onPlayUiSound = (soundId) => {
      this.onPlayUiSound?.(soundId)
    }
    this.setLang(getGameLang())
    this.worldPanels.activePlayerInventory = this.inventory
    this.worldPanels.onDefaultClose = () => {
      const prev = this.leftPanel
      this.leftPanel = 'none'
      ;(this.worldPanels as any).activePanel = 'none'
      if (prev !== 'none') this.leaveLeftPanel(prev)
      this.syncPublishedState()
    }
    this.worldPanels.onDefaultWaypointTeleport = (act, slug, levelId) => {
      if (this._commandSink) {
        this._commandSink.teleportToLevel(levelId)
      } else {
        this.callbacks.onWaypointTeleport(act, slug, levelId)
      }
    }
    this.worldPanels.onAutomapOptionChanged = (rowId) => {
      if (rowId === 'automapSize') {
        this.callbacks.onToggleAutomapMode?.()
      } else if (rowId === 'automapFade') {
        this.callbacks.onCycleAutomapFade?.()
      } else if (rowId === 'automapCenter') {
        const enabled =
          this.worldPanels.getEscapeMenuSettings?.().automapCenter ??
          this.worldPanels.escapeMenuFallbackSettings.automapCenter ??
          true
        if (this.callbacks.onSetAutomapCenter) {
          this.callbacks.onSetAutomapCenter(enabled)
        } else {
          this.callbacks.onResetAutomapPan?.()
        }
      } else if (rowId === 'automapParty') {
        this.callbacks.onToggleAutomapParty?.()
      } else if (rowId === 'automapNames') {
        this.callbacks.onToggleAutomapNames?.()
      }
    }
    this.hotkeys.bindSharedIconCache(this.skillTree.getSkillIconsMap())
    this.hotkeys.tooltipResolver = (skillId: number) => this.skillTree.getTooltipViewModel(skillId)
    if (this.hudCanvas && this.hudCanvas.style) {
      this.hudCanvas.style.cursor = 'none'
    }
    this.bindEvents()
  }

  /** Server authority: only requests `AddStatPoint`; attributes/vitals change when the server answers. */
  allocateStat(attr: 'strength' | 'dexterity' | 'vitality' | 'energy' | BaseStatKey, count?: number): boolean {
    const shortKey: BaseStatKey =
      attr === 'strength'
        ? 'str'
        : attr === 'dexterity'
        ? 'dex'
        : attr === 'vitality'
        ? 'vit'
        : attr === 'energy'
        ? 'ene'
        : attr
    if (this._commandSink) return this._commandSink.allocateStat(shortKey, count)
    return false
  }

  useBeltSlot(col: number, shiftToMerc = false): boolean {
    return this.drinkBeltSlot(col, shiftToMerc)
  }

  dropInventoryGold(amount: number, _mousePos?: { x: number; y: number }): number {
    // Server authority: request `0x50 DropGold`; gold stat and ground pile arrive from the server.
    this._commandSink?.dropGold(amount)
    return 0
  }

  get screenWidth(): number {
    return this.viewportProfile.width
  }

  get screenHeight(): number {
    return this.viewportProfile.height
  }

  /** Switch to the registered profile of exactly this logical size; throws for an unregistered size. */
  resize(width: number, height?: number): ViewportProfile {
    return this.setViewportProfile(getViewportProfileBySize(width, height))
  }

  setHudEnhancements(patch: Partial<HudEnhancementsConfig>): void {
    if (typeof patch.showBasePlusBonusStats === 'boolean') {
      this.charSheet.showBasePlusBonusStats = patch.showBasePlusBonusStats
    }
    if (typeof patch.showBasePlusBonusSkills === 'boolean') {
      this.skillTree.showBasePlusBonusSkills = patch.showBasePlusBonusSkills
      this.hotkeys.showBasePlusBonusSkills = patch.showBasePlusBonusSkills
    }
    if (typeof patch.showStatGainTooltips === 'boolean') {
      this.charSheet.showStatGainTooltips = patch.showStatGainTooltips
      if (!patch.showStatGainTooltips) {
        this.charSheet.hoveredStat = null
      }
    }
    if (typeof patch.showWeaponDamageFormula === 'boolean') {
      this.worldPanels.showWeaponDamageFormula = patch.showWeaponDamageFormula
      this.charSheet.showDamageFormulaTooltips = patch.showWeaponDamageFormula
      if (!patch.showWeaponDamageFormula) {
        this.charSheet.hoveredDamageHand = null
      }
    }
    if (typeof patch.showAdvancedStatsButton === 'boolean') {
      this.charSheet.showAdvancedStatsButton = patch.showAdvancedStatsButton
      if (!patch.showAdvancedStatsButton) {
        this.charSheet.advancedStatsOpen = false
      }
    }
    if (typeof patch.showRuneNumbers === 'boolean') {
      this.worldPanels.showRuneNumbers = patch.showRuneNumbers
    }
    if (typeof patch.showItemStatRanges === 'boolean') {
      this.worldPanels.showItemStatRanges = patch.showItemStatRanges
    }
  }

  getHudEnhancements(): HudEnhancementsConfig {
    return {
      showBasePlusBonusStats: this.charSheet.showBasePlusBonusStats,
      showBasePlusBonusSkills: this.skillTree.showBasePlusBonusSkills,
      showStatGainTooltips: this.charSheet.showStatGainTooltips,
      showWeaponDamageFormula: this.worldPanels.showWeaponDamageFormula,
      showAdvancedStatsButton: this.charSheet.showAdvancedStatsButton,
      showRuneNumbers: this.worldPanels.showRuneNumbers,
      showItemStatRanges: this.worldPanels.showItemStatRanges,
    }
  }

  setGroundItemEnhancements(patch: Partial<GroundItemEnhancementsConfig>): void {
    const nextBeams =
      typeof patch.showUniqueSetBeams === 'boolean'
        ? patch.showUniqueSetBeams
        : this.groundItemEnhancements.showUniqueSetBeams
    const nextLabels =
      typeof patch.alwaysShowUniqueSetLabels === 'boolean'
        ? patch.alwaysShowUniqueSetLabels
        : this.groundItemEnhancements.alwaysShowUniqueSetLabels
    this.groundItemEnhancements = {
      showUniqueSetBeams: nextBeams,
      alwaysShowUniqueSetLabels: nextLabels,
    }
    if (!nextBeams) {
      this.groundItemBeams = []
    }
  }

  getGroundItemEnhancements(): GroundItemEnhancementsConfig {
    return {
      showUniqueSetBeams: this.groundItemEnhancements.showUniqueSetBeams,
      alwaysShowUniqueSetLabels: this.groundItemEnhancements.alwaysShowUniqueSetLabels,
    }
  }

  load(baseUrl = '/ui'): Promise<void> {
    return this.init(baseUrl)
  }

  private syncResolutionMode(): boolean {
    const is640 = this.viewportProfile.id === '640x480'
    this.controlBar.is640 = is640
    this.globes.is640 = is640
    this.belt.is640 = is640
    this.hotkeys.is640 = is640
    return is640
  }

  /**
   * `D2Client.dll 0x6FB0C3D0..0x6FB0C5A1`: cycles `[0x6FBCC284]` (`portraitDisplayMode113c`):
   * - Multiplayer (`[0x6FBCC394] != 0`): `0` (all) -> `1` (merc/summons only) -> `2` (all hidden) -> `0`
   * - Single-player (`[0x6FBCC394] == 0`): `0` (all) -> `2` (all hidden) -> `0`
   * Synchronizes `UI[0x23]` (`[0x6FBAAE0C]`, `portraitUiOpen113c`) through expansion/policy gates.
   */
  togglePartyPortraits(isMultiplayer?: boolean): boolean {
    const mp = isMultiplayer ?? this.isMultiplayerGame113c
    const cur = this.portraitDisplayMode113c
    if (cur === 0) {
      if (mp) {
        this.portraitDisplayMode113c = 1
        if (this.worldPanels.gameExpansion !== false) {
          const decision = decideUiOpen113c(
            this.getOpenUiIds113c(),
            UI_113C.portraitStrip,
            this.getUiOpenContext113c(),
          )
          this.applyUiPolicyCloses113c(decision.close, true)
          if (decision.cancelNpc) this.dismissNpcMenu()
          if (decision.allowed) this.portraitUiOpen113c = true
        }
      } else {
        this.portraitDisplayMode113c = 2
        this.portraitUiOpen113c = false
      }
    } else if (cur === 1) {
      if (mp) {
        this.portraitDisplayMode113c = 2
        this.portraitUiOpen113c = false
      } else {
        this.portraitDisplayMode113c = 0
        if (this.worldPanels.gameExpansion !== false) {
          this.portraitUiOpen113c = true
        }
      }
    } else {
      this.portraitDisplayMode113c = 0
      if (this.worldPanels.gameExpansion !== false) {
        const decision = decideUiOpen113c(
          this.getOpenUiIds113c(),
          UI_113C.portraitStrip,
          this.getUiOpenContext113c(),
        )
        this.applyUiPolicyCloses113c(decision.close, true)
        if (decision.cancelNpc) this.dismissNpcMenu()
        if (decision.allowed) this.portraitUiOpen113c = true
      }
    }
    this.syncPublishedState()
    return this.showPartyPortraits
  }

  toggleHelpOverlay(): boolean {
    if (this.isSelfDeadUiLocked113c()) return this.helpOverlayOpen
    if (this.helpOverlayOpen) {
      this.armUiReopenGuard113c()
      this.helpOverlayOpen = false
      this.syncPublishedState()
      return false
    }
    const decision = decideUiOpen113c(this.getOpenUiIds113c(), UI_113C.help, this.getUiOpenContext113c())
    this.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) this.dismissNpcMenu()
    if (!decision.allowed) {
      this.syncPublishedState()
      return false
    }
    this.armUiReopenGuard113c()
    this.helpOverlayOpen = true
    this.syncPublishedState()
    return true
  }

  handleMouseMove(logicalX: number, logicalY: number): void {
    handleHudMouseMove(this, logicalX, logicalY)
  }

  handleClick(
    logicalX: number,
    logicalY: number,
    button = 0,
    modifiers?: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
  ): void {
    const clientPt = this.logicalToClient(logicalX, logicalY)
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
    this.handleHudMouseDown(fakeEvent)
  }

  async init(
    baseUrl = '/ui',
    options?: { readonly tradeHallOnly?: boolean | undefined },
  ): Promise<void> {
    if (options?.tradeHallOnly) {
      this.tradeHallMode = true
      this.rightPanel = 'inv'
      this.inventory.visible = true
    } else {
      this.hotkeys.preloadSkillIcons()
      this.skillTree.preloadAssets()
    }

    try {
      await this.font.load(`${baseUrl}/fonts`)
    } catch (err) {
      console.warn(`[HudManager] Failed to load font metrics from ${baseUrl}/fonts:`, err)
    }

    try {
      const mRes = await fetch(`${baseUrl}/manifest.json`)
      if (mRes.ok) {
        const manifest = (await mRes.json()) as any
        this.itemRects = manifest.itemRects
        if (manifest.portraitRects) {
          this.portraitRects = manifest.portraitRects
        }
        this.decodedDc6Count = manifest.decodedDc6Count
        this.dc6DecodeFailures = manifest.dc6DecodeFailures
      }
    } catch {
      // Keep default manifest metadata
    }

    const pool = SharedAssetPool.getGlobal()
    let loadingDoorLocalFile: string | undefined
    try {
      const feManifest = (await pool.fetchJson(`${baseUrl}/frontend/manifest.json`)) as {
        assets?: { mediumButtonBlank?: { width: number; height: number; frameCount: number } }
        animStrips?: {
          loadingDoor?: {
            file?: string
            frames?: readonly { x: number; y: number; w: number; h: number }[]
          }
          loadingDoorLocal?: {
            file?: string
            frames?: readonly { x: number; y: number; w: number; h: number }[]
          }
        }
      }
      const mbb = feManifest?.assets?.mediumButtonBlank
      if (mbb) {
        this.worldPanels.mediumButtonBlankMeta = {
          frameW: mbb.width,
          frameH: mbb.height,
          frames: mbb.frameCount,
        }
      }
      const globalDoorFrames = feManifest?.animStrips?.loadingDoor?.frames
      if (globalDoorFrames && globalDoorFrames.length > 0) {
        this.loadingDoorFrames.loadingDoor = globalDoorFrames
      }
      const localDoorStrip = feManifest?.animStrips?.loadingDoorLocal
      if (localDoorStrip?.file) {
        loadingDoorLocalFile = localDoorStrip.file
        if (localDoorStrip.frames && localDoorStrip.frames.length > 0) {
          this.loadingDoorFrames.loadingDoorLocal = localDoorStrip.frames
        }
      }
    } catch {
      // Fallback to default 128x35 2-frame mediumbuttonblank dimensions
    }

    const tradeHallImageFiles: Record<string, string> = {
      borderLeft: `${baseUrl}/border-left.png`,
      borderRight: `${baseUrl}/border-right.png`,
      invSheet: `${baseUrl}/inv-sheet.png`,
      invTab0: `${baseUrl}/inv-tab-0.png`,
      invTab1: `${baseUrl}/inv-tab-1.png`,
      stashBg: `${baseUrl}/stash-bg.png`,
      cubeBg: `${baseUrl}/cube-bg.png`,
      tradeBg: `${baseUrl}/trade-bg.png`,
      tradeBtn: `${baseUrl}/tradebtn.png`,
      buySellBtn: `${baseUrl}/buysellbtn.png`,
      goldCoinBtn: `${baseUrl}/goldcoinbtn.png`,
      boxPieces: `${baseUrl}/boxpieces.png`,
      cursorHand: `${baseUrl}/cursor-hand.png`,
      cursorAtlas: `${baseUrl}/cursor.png`,
      itemsAtlas: `${baseUrl}/items-atlas.png`,
      gemSocket: `${baseUrl}/gemsocket.png`,
      btnMedium: `${baseUrl}/frontend/btn-medium.png`,
      mediumButtonBlank: `${baseUrl}/frontend/btn-medium.png`,
    }

    const imageFiles: Record<string, string> = options?.tradeHallOnly
      ? tradeHallImageFiles
      : {
      ctrlPnl: `${baseUrl}/ctrlpnl-800.png`,
      ctrlPnl640: `${baseUrl}/ctrlpnl-640.png`,
      globeLife: `${baseUrl}/globe-life.png`,
      globeMana: `${baseUrl}/globe-mana.png`,
      globePoison: `${baseUrl}/globe-poison.png`,
      overlapLeft: `${baseUrl}/overlap-left.png`,
      overlapRight: `${baseUrl}/overlap-right.png`,
      borderLeft: `${baseUrl}/border-left.png`,
      borderRight: `${baseUrl}/border-right.png`,
      charSheet: `${baseUrl}/char-sheet.png`,
      ...(BAKED_UI_MANIFEST.images.charSheetClassic
        ? { charSheetClassic: `${baseUrl}/char-sheet-classic.png` }
        : {}),
      invSheet: `${baseUrl}/inv-sheet.png`,
      ...(BAKED_UI_MANIFEST.images.invSheetClassic
        ? { invSheetClassic: `${baseUrl}/inv-sheet-classic.png` }
        : {}),
      ...(BAKED_UI_MANIFEST.images.duroIcon
        ? { duroIcon: `${baseUrl}/duroicon.png` }
        : {}),
      ...(BAKED_UI_MANIFEST.images.invWarn
        ? { invWarn: `${baseUrl}/invwarn.png` }
        : {}),
      ...(BAKED_UI_MANIFEST.images.hostilePic
        ? { hostilePic: `${baseUrl}/hostilepic.png` }
        : {}),
      loadingDoor: `${baseUrl}/frontend/loading-door-strip.png`,
      ...(loadingDoorLocalFile
        ? { loadingDoorLocal: `${baseUrl}/frontend/${loadingDoorLocalFile}` }
        : {}),
      invTab0: `${baseUrl}/inv-tab-0.png`,
      invTab1: `${baseUrl}/inv-tab-1.png`,
      questBg: `${baseUrl}/quest-bg.png`,
      waypointBg: `${baseUrl}/waypoint-bg.png`,
      stashBg: `${baseUrl}/stash-bg.png`,
      cubeBg: `${baseUrl}/cube-bg.png`,
      vendorBg: `${baseUrl}/vendor-bg.png`,
      vendorTabs: `${baseUrl}/vendor-tabs.png`,
      popbelt: `${baseUrl}/popbelt.png`,
      miniPanel: `${baseUrl}/minipanel.png`,
      miniPanelSingle: `${baseUrl}/minipanel-s.png`,
      miniPanelBtns: `${baseUrl}/minipanel-btns.png`,
      deathHardcore: `${baseUrl}/death-hardcore.png`,
      deathInst: `${baseUrl}/death-inst.png`,
      runBtn: `${baseUrl}/runbutton.png`,
      menuBtn: `${baseUrl}/menubutton.png`,
      buySellBtn: `${baseUrl}/buysellbtn.png`,
      goldCoinBtn: `${baseUrl}/goldcoinbtn.png`,
      miniConvert: `${baseUrl}/miniconvert.png`,
      levelBtn: `${baseUrl}/level-btn.png`,
      levelSocket: `${baseUrl}/level-socket.png`,
      skillPoints: `${baseUrl}/skillpoints.png`,
      skillTabs: `${baseUrl}/skill-tree-tabs.png`,
      waypointTabs: `${baseUrl}/waypoint-tabs.png`,
      ...(BAKED_UI_MANIFEST.images.waypointTabsClassic
        ? { waypointTabsClassic: `${baseUrl}/waypoint-tabs-classic.png` }
        : {}),
      waypointIcons: `${baseUrl}/waypoint-icons.png`,
      questTabs: `${baseUrl}/quest-tabs.png`,
      ...(BAKED_UI_MANIFEST.images.questTabsClassic
        ? { questTabsClassic: `${baseUrl}/quest-tabs-classic.png` }
        : {}),
      questSockets: `${baseUrl}/questsockets.png`,
      questLast: `${baseUrl}/questlast.png`,
      genericSkills: `${baseUrl}/generic-skills.png`,
      cursorHand: `${baseUrl}/cursor-hand.png`,
      cursorAtlas: `${baseUrl}/cursor.png`,
      boxPieces: `${baseUrl}/boxpieces.png`,
      focus16: `${baseUrl}/focus16.png`,
      textSlid: `${baseUrl}/textslid.png`,
      escOptions: `${baseUrl}/esc-options.png`,
      escExit: `${baseUrl}/esc-exit.png`,
      escReturn: `${baseUrl}/esc-return.png`,
      pentSpin: `${baseUrl}/pentspin.png`,
      itemsAtlas: `${baseUrl}/items-atlas.png`,
      questsAtlas: `${baseUrl}/quests-atlas.png`,
      portraitsAtlas: `${baseUrl}/portraits-atlas.png`,
      scroinBg: `${baseUrl}/scroin.png`,
      scroinRunes: `${baseUrl}/scroin2.png`,
      scroinGlow: `${baseUrl}/scroin3.png`,
      horadricBg: `${baseUrl}/horadricback.png`,
      upgradeBg: `${baseUrl}/upgrade.png`,
      invps: `${baseUrl}/invps.png`,
      recipeScrollBg: `${baseUrl}/recipescroll.png`,
      mercBg: `${baseUrl}/merc-bg.png`,
      invArmor: `${baseUrl}/inv-armor.png`,
      invHelmGlove: `${baseUrl}/inv-helm-glove.png`,
      invWeapons: `${baseUrl}/inv-weapons.png`,
      tradeBg: `${baseUrl}/trade-bg.png`,
      tradeBtn: `${baseUrl}/tradebtn.png`,
      partyBg: `${baseUrl}/party-bg.png`,
      partyButtons: `${baseUrl}/partybuttons.png`,
      partyBoxes: `${baseUrl}/partyboxes.png`,
      partyBar: `${baseUrl}/partybar.png`,
      gemSocket: `${baseUrl}/gemsocket.png`,
      btnMedium: `${baseUrl}/frontend/btn-medium.png`,
      mediumButtonBlank: `${baseUrl}/frontend/btn-medium.png`,
      levelEntryTitles: `${baseUrl}/${LEVEL_ENTRY_TITLE_ATLAS.image}`,
      ...(BAKED_UI_MANIFEST.images.monsterIndicators
        ? { monsterIndicators: `${baseUrl}/fonts/monster-indicators.png` }
        : {}),
    }

    await Promise.all(
      Object.entries(imageFiles).map(async ([key, src]) => {
        const img = await pool.loadImage(src)
        if (img) {
          if (key === 'monsterIndicators') {
            this.font.setMonsterIndicatorsImage(img)
          }
          this.images.set(
            key,
            key === 'itemsAtlas'
              ? (prepareDynamicItemsAtlas(
                  img,
                  BAKED_UI_MANIFEST.itemRects,
                  BAKED_UI_MANIFEST.atlasWidth,
                  BAKED_UI_MANIFEST.atlasHeight,
                ) as unknown as HTMLImageElement)
              : img,
          )
        }
      }),
    )

    this.bindEvents()
    this.syncPublishedState()
    this.state.ready = true
  }

  openNpcMenuByName(name: string, screenX = 400, screenY = 220): boolean {
    const ok = this.worldPanels.openNpcMenuByName(name, screenX, screenY)
    if (ok) {
      this.syncPublishedState()
    }
    return ok
  }

  private requireSink(action: string): HudCommandSink {
    if (!this._commandSink) throw new Error(`HudManager.${action}: no server command sink attached`)
    return this._commandSink
  }

  /**
   * Release any server-backed left panel (`stash`, `cube`, `vendor`, `waypoint`, etc.) that is
   * being replaced by `incoming` so `D2Game` clears `pPlayer->bInteract` (`+0x6C`).
   */
  releaseReplacedServerPanel113c(incoming: Exclude<LeftPanelType, 'none'>): void {
    const prev = this.leftPanel
    if (prev !== 'none' && prev !== incoming) {
      this.leftPanel = 'none'
      ;(this.worldPanels as any).activePanel = 'none'
      this.leaveLeftPanel(prev)
    }
  }

  /** Server opened a store (`ClientWorld.npcInteraction.window`): show the vendor panel with the inventory. */
  showVendorPanel(): void {
    if (!this.worldPanels.activeVendorDescriptor) {
      throw new Error('HudManager.showVendorPanel: no store set (WorldPanelsHud.setVendorShop)')
    }
    this.releaseReplacedServerPanel113c('vendor')
    this.worldPanels.npcMenu = null
    this.leftPanel = 'vendor'
    this.charSheet.visible = false
    if (this.rightPanel !== 'inv') this.setRightPanelRaw('inv')
    this.syncPublishedState()
  }

  /** Server opened the stash (S2C 0x77 action 0x10): show the stash panel with the inventory. */
  showStashPanel(): void {
    this.releaseReplacedServerPanel113c('stash')
    this.leftPanel = 'stash'
    ;(this.worldPanels as any).activePanel = 'stash'
    this.charSheet.visible = false
    if (this.rightPanel !== 'inv') this.setRightPanelRaw('inv')
    this.syncPublishedState()
  }

  /**
   * Server opened the Horadric Cube (S2C 0x77 action 0x15, `D2Client.dll` `0x6FB48070`):
   * Enforces the three 1.13c guards before setting UI 0x1A open:
   * (1) Active NPC speech (`0x6FBC3A68`) blocks opening;
   * (2) Policy column `+0x68` (UI 0x1A) refuses when blocking panels (npcMenu/vendor/anvil/trade/stash/cube) are open
   *     and closes compatible panels without forcibly canceling blocking server panels;
   * (3) Refuses when the local player is dead (`0x6FB55440`).
   */
  showCubePanel(): boolean {
    if (this.worldPanels.npcSpeech) return false
    if (this.isDead) return false
    const decision = decideUiOpen113c(this.getOpenUiIds113c(), UI_113C.cube, this.getUiOpenContext113c())
    // 0x6FB71A80 in-order walk: closes/cancels preceding a refusal are still applied.
    this.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) this.dismissNpcMenu()
    if (!decision.allowed) {
      this.syncPublishedState()
      return false
    }
    this.leftPanel = 'cube'
    ;(this.worldPanels as any).activePanel = 'cube'
    this.charSheet.visible = false
    if (this.rightPanel !== 'inv') this.setRightPanelRaw('inv')
    this.syncPublishedState()
    return true
  }

  /**
   * D2Client.dll `0x6FB47A70` (`OpenRecipeScroll`, UI `0x25` `[0x6FBAAE14]`):
   * Atomically validates Expansion (`[0x6FBC9854] != 0`), `!npcSpeech` (`[0x6FBC3A68] == 0`), alive state,
   * and UI policy column `0x25` (`0x6FB8D538`) BEFORE mutating `leftPanel` or `worldPanels.activePanel`.
   */
  openRecipeScroll113c(text?: string, color?: number): boolean {
    if (!this.worldPanels.prepareRecipeScrollText(text, color)) return false
    if (this.isSelfDeadUiLocked113c()) return false
    const decision = decideUiOpen113c(
      this.getOpenUiIds113c(),
      UI_113C.recipeScroll,
      this.getUiOpenContext113c(),
    )
    this.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) this.dismissNpcMenu()
    if (!decision.allowed) {
      this.syncPublishedState()
      return false
    }
    this.leftPanel = 'recipescroll'
    ;(this.worldPanels as any).activePanel = 'recipescroll'
    this.charSheet.visible = false
    this.syncPublishedState()
    return true
  }

  /** World state closed `kind` (already noted by `ClientWorld`): hide it without sending anything. */
  hideLeftPanelFromWorld(kind: 'vendor' | 'stash' | 'cube' | 'orifice' | 'waypoint' | 'hire' | 'imbue' | 'add_sockets' | 'personalize'): void {
    if (this.leftPanel !== kind) return
    this.leftPanel = 'none'
    ;(this.worldPanels as any).activePanel = 'none'
    if (kind === 'vendor') {
      this.worldPanels.vendorTradeState = 'idle'
      this.worldPanels.releaseMomentaryVendorButton()
    }
    if (kind === 'orifice') {
      if (this.worldPanels.questRewardItem) {
        if (!this.inventory.cursorItem) {
          this.inventory.cursorItem = this.worldPanels.questRewardItem
        } else {
          this.inventory.autoPlaceInGrid(this.worldPanels.questRewardItem)
        }
        this.worldPanels.questRewardItem = null
      }
      this.worldPanels.hoveredQuestRewardItem = null
      ;(this.worldPanels as any).activeNpcId = null
    }
    if ((this.goldDialog?.mode === 3 || this.goldDialog?.mode === 4) && kind === 'stash') {
      this.goldDialog = null
    }
    if (this.rightPanel === 'inv' && !this.tradeHallMode && kind !== 'waypoint') {
      this.rightPanel = 'none'
      this.inventory.visible = false
    }
    this.syncPublishedState()
  }

  /** Dismiss the NPC menu and speech dialog, ending the interaction (`0x30 NpcCancel`). */
  dismissNpcMenu(): void {
    const menu = this.worldPanels.npcMenu
    const speech = this.worldPanels.npcSpeech
    if (!menu && !speech) return
    // D2Client.dll 0x6FB6E2E0: closing NPC menu / speech arms the 100ms reopen guard.
    this.armUiReopenGuard113c()
    const npcId =
      menu?.npcId ??
      (menu as any)?.npcUnitId ??
      (speech as any)?.npcUnitId ??
      (speech as any)?.npcId ??
      this.worldPanels.activeNpcId ??
      null
    this.worldPanels.closeNpcSpeech()
    this.worldPanels.npcMenu = null
    this.worldPanels.npcSpeech = null
    if (npcId !== null && npcId > 0) {
      this._commandSink?.closeNpc(npcId)
    }
    this.syncPublishedState()
  }

  /** Leaving the vendor / stash / cube panel tells the server (`0x30` / `0x4F 0x12` / `0x4F 0x17`); other panels are local. */
  leaveLeftPanel(prev?: LeftPanelType): void {
    const target = prev ?? (this.leftPanel !== 'none' ? this.leftPanel : (this.worldPanels.activePanel as any))
    // The panel is closing through another path (hotkey / ESC): a close `X` that is
    // still held down must not fire on the eventual mouse-up.
    this.worldPanels.cancelCloseButton()
    if (target === 'quest') {
      // D2Client.dll 0x6FACED42 (`[0x6FBD3399]`): record Quest Log close timestamp for 250ms (`0xFA`) reopen debounce.
      this.questLogClosedAtMs = performance.now()
    } else if (target === 'vendor') {
      const npcId = this.worldPanels.vendorNpcId
      this.worldPanels.clearVendorShop()
      if (npcId !== null) this.requireSink('closeVendor').closeNpc(npcId)
    } else if (target === 'stash') {
      if (this.goldDialog && this.goldDialog.mode !== 0) this.goldDialog = null
      this._commandSink?.closeStash()
    } else if (target === 'cube') {
      this._commandSink?.closeCube?.()
    } else if (target === 'waypoint') {
      this._commandSink?.closeWaypoint?.()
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
        if (this.worldPanels.questRewardItem) {
          if (!this.inventory.cursorItem) {
            this.inventory.cursorItem = this.worldPanels.questRewardItem
          } else {
            this.inventory.autoPlaceInGrid(this.worldPanels.questRewardItem)
          }
          this.worldPanels.questRewardItem = null
        }
        this.worldPanels.hoveredQuestRewardItem = null
      }
      if (this._commandSink?.closeActiveNpcPanel) {
        this._commandSink.closeActiveNpcPanel()
      } else {
        ;(this.worldPanels as any).onCloseNpc?.()
      }
    } else if (target === 'trade' && (this.trade?.active || this.trade?.pendingModal)) {
      if (typeof (this.worldPanels as any).onTradeButtonClick === 'function') {
        ;(this.worldPanels as any).onTradeButtonClick(2, 0)
      } else if (this._commandSink?.clickButton) {
        this._commandSink.clickButton(2, 0)
      } else {
        ;(this.worldPanels as any).onTradeAction?.(2)
      }
    }
  }

  /** Source balance the gold dialog clamps to: stash gold for withdraw, inventory gold otherwise. */
  goldDialogBalance(mode: GoldDialogMode): number {
    return goldDialogBalance(this, mode)
  }

  /** Open the gold dialog pre-filled with the whole source balance. */
  openGoldDialog(mode: GoldDialogMode): void {
    openGoldDialog(this, mode)
  }

  /** Set the typed amount, clamped to `0 .. source balance`. */
  setGoldDialogAmount(amount: number): void {
    setGoldDialogAmount(this, amount)
  }

  /** Digit / Backspace editing; the first digit after opening replaces the pre-filled amount. */
  typeGoldDialogKey(key: string): void {
    typeGoldDialogKey(this, key)
  }

  /** "ok": send the request for the clamped amount (nothing for 0) and close the dialog. */
  confirmGoldDialog(): void {
    confirmGoldDialog(this)
  }

  cancelGoldDialog(): void {
    cancelGoldDialog(this)
  }

  /** Gold dialog box (centered stone box: title, amount, ok / cancel). */
  getGoldDialogLayout(): GoldDialogLayout {
    return getGoldDialogLayout(this)
  }

  private handleGoldDialogClick(x: number, y: number): void {
    handleGoldDialogClick(this, x, y)
  }

  private drawGoldDialog(ctx: CanvasRenderingContext2D): void {
    drawGoldDialog(this, ctx)
  }

  /** `D2Client.dll 0x6FACED42` (`[0x6FBD3399]`): last Quest Log close timestamp for 250ms (`0xFA`) reopen cooldown. */
  questLogClosedAtMs = Number.NEGATIVE_INFINITY
  /** `D2Client.dll 0x6FAF5E69` (`SetUIState(0x23, 0, 0)`): mercenary portrait icon UI state. */
  mercPortraitIconOpen113c = false
  /** `D2Client.dll 0x6FAF5EA1` (`[0x6FBCC29C]`): first-time hireling tutorial popup active flag. */
  hirelingTutorialPopupVisible113c = false
  /** Optional persistence callback when the player dismisses the hireling tutorial popup (`PopupHireling = 1`). */
  onDismissHirelingPopup: (() => void) | null = null
  /** `D2Client.dll 0x6FACE160` (`0x6FB021A0` / `0x6FB02420` / `0x6FB02600` / `0x6FAF2BD0`): live A4Q3/Baal endgame countdown & title state. */
  endgameQuestState113c: EndgameQuestHudState113c = {
    countdownDeadlineSec: 0,
    countdownSec: 0,
    classicEndgameCompleted: false,
    classicEndgameTitleFlag: false,
    classicEndgameTitleBits: 0,
    expansionDiabloCompleted: false,
    baalQuestCompletedFlag: false,
    diabloDeathUnitId: -1,
    diabloStillDying: false,
  }

  /** `D2Client.dll 0x6FAF5E65..0x6FAF5E78` & `0x6FB727D0..0x6FB727F8`: open/close expansion merc portrait icon UI `0x23`. */
  setMercPortraitIconOpen113c(open: boolean): boolean {
    if (open && (isUiBlockedInClassic113c(0x23, this.worldPanels.gameExpansion !== false) || this.isSelfDeadUiLocked113c())) {
      return false
    }
    this.mercPortraitIconOpen113c = open
    this.syncPublishedState()
    return true
  }

  /** `D2Client.dll 0x6FB71580` (`LoadingsScreen`): in-game Wanderer-door act transition overlay state (`frames 0..9`). */
  actLoadingOverlay113c: {
    active: boolean
    frame: number
    progress: number
    act: number
  } = {
    active: false,
    frame: 0,
    progress: 0,
    act: 0,
  }

  beginActLoadingScreen113c(act: number): void {
    this.actLoadingOverlay113c = {
      active: true,
      frame: 0,
      progress: 0,
      act: Math.trunc(act),
    }
    this.syncPublishedState()
  }

  advanceActLoadingProgress113c(progress: number): void {
    if (!this.actLoadingOverlay113c.active) return
    const clamped = Math.max(0, Math.min(1, progress))
    this.actLoadingOverlay113c.progress = clamped
    this.actLoadingOverlay113c.frame = Math.min(9, Math.floor(clamped * 9))
    this.syncPublishedState()
  }

  finishActLoadingScreen113c(): void {
    if (!this.actLoadingOverlay113c.active) return
    this.actLoadingOverlay113c.progress = 1
    this.actLoadingOverlay113c.frame = 9
    this.actLoadingOverlay113c.active = false
    this.syncPublishedState()
  }

  /** `D2Client.dll 0x6FAF5EA1`: show the first-time hireling tutorial popup (`[0x6FBCC29C] = 1`). */
  showHirelingTutorialPopup113c(): void {
    this.hirelingTutorialPopupVisible113c = true
    this.syncPublishedState()
  }

  /** Dismiss the first-time hireling tutorial popup and notify settings persistence (`PopupHireling = 1`). */
  dismissHirelingTutorialPopup113c(): void {
    if (!this.hirelingTutorialPopupVisible113c) return
    this.hirelingTutorialPopupVisible113c = false
    this.onDismissHirelingPopup?.()
    this.syncPublishedState()
  }

  /** Hit-test the first-time hireling tutorial banner (`D2Client.dll 0x6FB0CAB0`). */
  isPointInHirelingTutorialPopup113c(logicalX: number, logicalY: number): boolean {
    if (!this.hirelingTutorialPopupVisible113c) return false
    const cx = Math.trunc(this.viewportProfile.width / 2)
    return logicalX >= cx - 180 && logicalX <= cx + 180 && logicalY >= 72 && logicalY <= 104
  }

  /** Consume endgame countdown & Diablo/Baal victory flags (`D2Client.dll 0x6FACE160` / `0x6FB02420` / `0x6FB02600`). */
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
  }): void {
    this.endgameQuestState113c = {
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
    this.syncPublishedState()
  }

  /**
   * Returns visible remaining endgame countdown seconds (`0` when inactive, expired, or deferred
   * while Diablo `[0x6FBA2134]` is still dying and `deadline - 70 > now`, per `0x6FB02D90`).
   */
  getEndgameCountdownRemainingSec113c(nowSec: number = Math.floor(Date.now() / 1000)): number {
    const st = this.endgameQuestState113c
    return computeVisibleEndgameCountdownSec113c(
      st.countdownDeadlineSec,
      nowSec,
      st.diabloDeathUnitId,
      st.diabloStillDying,
    )
  }

  /**
   * Toggle a Left-Half Panel (`char`, `quest`, `waypoint`, `stash`, `cube`, `vendor`, `merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`, `barkscroll`, `recipescroll`).
   * Strictly follows D2Client.dll mutual exclusion on the Left Dock (`0..400`).
   */
  toggleLeftPanel(kind: Exclude<LeftPanelType, 'none'>, nowMs: number = performance.now()): void {
    if (this.isSelfDeadUiLocked113c()) return
    const prev = this.leftPanel
    if (prev === kind) {
      this.armUiReopenGuard113c(nowMs)
      this.leftPanel = 'none'
      ;(this.worldPanels as any).activePanel = 'none'
      this.charSheet.visible = false
      this.worldPanels.vendorTradeState = 'idle'
      this.worldPanels.releaseMomentaryVendorButton()
      this.leaveLeftPanel(prev)
      if (prev === 'quest') {
        this.questLogClosedAtMs = nowMs
      }
    } else {
      // D2Client.dll 0x6FACE940..0x6FACEAAD (Quest Log open):
      // - Refuses while scrolling NPC speech (`[0x6FBC3A68] != 0`) is active.
      // - Enforces 250ms (`0xFA`) close-to-reopen cooldown against `[0x6FBD3399]` unless opening from `alertState == 1`.
      if (kind === 'quest') {
        if (this.worldPanels.npcSpeech) return
        const hasPendingAlert = Boolean(this.questAlert?.alertVisible)
        if (!hasPendingAlert && nowMs - this.questLogClosedAtMs < 0xfa) {
          return
        }
      }
      // D2Client.dll 0x6FB727D0..0x6FB727F8 (`SetUIState`): Classic blocks UI 0x23, 0x24 (`merc`), and 0x25 (`recipescroll`).
      const targetUiId = LEFT_PANEL_UI_113C[kind]
      if (targetUiId !== undefined && isUiBlockedInClassic113c(targetUiId, this.worldPanels.gameExpansion !== false)) {
        return
      }
      if (kind === 'vendor' && !this.worldPanels.activeVendorDescriptor) {
        throw new Error('Cannot open vendor panel without an active vendor session')
      }
      // D2Client.dll 0x6FB71A80: UI policy matrix (0x6FB8D538) decides whether `kind` may open and
      // which open UIs close first. Left-dock UIs being replaced are handled by the replacement below.
      const newUi = LEFT_PANEL_UI_113C[kind]
      if (newUi !== undefined) {
        const decision = decideUiOpen113c(this.getOpenUiIds113c(), newUi, this.getUiOpenContext113c(nowMs))
        this.applyUiPolicyCloses113c(decision.close, false)
        if (decision.cancelNpc) this.dismissNpcMenu()
        if (!decision.allowed) {
          this.syncPublishedState()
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
        ((this.worldPanels as any).npcMenu || (this.worldPanels as any).npcSpeech)
      ) {
        this.dismissNpcMenu()
      }
      this.armUiReopenGuard113c(nowMs)
      this.leftPanel = kind
      ;(this.worldPanels as any).activePanel = kind === 'char' ? 'none' : kind
      if (prev !== 'none') this.leaveLeftPanel(prev)
      if (kind === 'quest') {
        // D2Client.dll 0x6FACEA9B -> 0x6FACDCC0/0x6FACCCD0: clamp initial Quest Log act tab via quest bits 7/15/23/26.
        this.worldPanels.selectedActTab = this.worldPanels.clampQuestActTab113c(this.worldPanels.selectedActTab)
      }
      if (kind === 'merc') {
        // D2Client.dll 0x6FB0CAB0..0x6FB0CAE7: opening Mercenary Inventory dismisses the tutorial popup & persists PopupHireling = 1.
        this.dismissHirelingTutorialPopup113c()
      }
      this.charSheet.visible = kind === 'char'
      if (kind === 'msg' && this.rightPanel !== 'none') {
        this.rightPanel = 'none'
        this.inventory.visible = false
        this.skillTree.visible = false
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
        this.rightPanel !== 'inv'
      ) {
        // The trade/stash/cube/shop/anvil windows carry their own inventory half.
        this.setRightPanelRaw('inv')
      }
    }
    this.syncPublishedState()
  }

  setLeftPanel(kind: LeftPanelType): void {
    if (kind === 'none') {
      const prev = this.leftPanel
      if (prev !== 'none') {
        this.leftPanel = 'none'
        ;(this.worldPanels as any).activePanel = 'none'
        this.charSheet.visible = false
        this.leaveLeftPanel(prev)
        this.syncPublishedState()
      }
      return
    }
    if (this.leftPanel !== kind) {
      this.toggleLeftPanel(kind)
    }
  }

  openLeftPanel(kind: Exclude<LeftPanelType, 'none'>): void {
    this.setLeftPanel(kind)
  }

  /**
   * Toggle a Right-Half Panel (`inv` or `skill`).
   * Strictly follows D2Client.dll mutual exclusion on the Right Dock (`400..800`).
   */
  toggleRightPanel(kind: 'inv' | 'skill'): void {
    if (this.isSelfDeadUiLocked113c()) return
    // While a composite trade/stash/cube/shop/anvil window is open its inventory half is not the
    // inventory UI (1): pressing I is an *open* request that the policy matrix refuses.
    const composite = COMPOSITE_INVENTORY_LEFT_PANELS.has(this.leftPanel)
    if (this.rightPanel === kind && !composite) {
      this.armUiReopenGuard113c()
      this.rightPanel = 'none'
      this.inventory.visible = false
      this.skillTree.visible = false
    } else {
      const newUi = kind === 'inv' ? UI_113C.inventory : UI_113C.skillTree
      const decision = decideUiOpen113c(this.getOpenUiIds113c(), newUi, this.getUiOpenContext113c())
      this.applyUiPolicyCloses113c(decision.close, true)
      if (decision.cancelNpc) this.dismissNpcMenu()
      if (!decision.allowed) {
        this.syncPublishedState()
        return
      }
      this.armUiReopenGuard113c()
      this.setRightPanelRaw(kind)
    }
    this.syncPublishedState()
  }

  /**
   * Show Belt (command 22, UI 0x1F) through `SetUIState(0x1F, 2)`:
   * `D2Client.dll 0x6FAEB300..0x6FAEB32A` verifies an `ITYPE_BELT` (`0x13`) item is equipped in
   * `bodyLoc=8` (`D2Common.#11139` + `D2Common.#10744`) BEFORE evaluating UI policy column `0x1F`
   * or toggling `UI[0x1F]`.
   */
  toggleBeltPopup113c(): void {
    if (!this.belt.hasEquippedBelt()) return
    if (this.isSelfDeadUiLocked113c()) return
    if (this.belt.lockedOpen) {
      this.armUiReopenGuard113c()
      this.belt.lockedOpen = false
    } else {
      const decision = decideUiOpen113c(this.getOpenUiIds113c(), UI_113C.belt, this.getUiOpenContext113c())
      this.applyUiPolicyCloses113c(decision.close, true)
      if (decision.cancelNpc) this.dismissNpcMenu()
      if (decision.allowed) {
        this.armUiReopenGuard113c()
        this.belt.lockedOpen = true
      }
    }
    this.syncControlBarPanels()
    this.syncPublishedState()
  }

  /** Skill Speed Bar (command 13, UI 3) through `SetUIState(3, 2)` with the UI policy on open. */
  toggleSkillSpeedBar113c(side: 'left' | 'right' = 'right'): void {
    if (this.isSelfDeadUiLocked113c()) return
    if (this.hotkeys.openPopup) {
      this.armUiReopenGuard113c()
      this.hotkeys.openPopup = null
    } else {
      const decision = decideUiOpen113c(
        this.getOpenUiIds113c(),
        UI_113C.skillSpeedBar,
        this.getUiOpenContext113c(),
      )
      this.applyUiPolicyCloses113c(decision.close, true)
      if (decision.cancelNpc) this.dismissNpcMenu()
      if (decision.allowed) {
        this.armUiReopenGuard113c()
        this.hotkeys.openPopup = side
      }
    }
    this.syncControlBarPanels()
    this.syncPublishedState()
  }

  /** Shows a right-dock panel without consulting the UI policy (composite windows, internal flows). */
  setRightPanelRaw(kind: 'inv' | 'skill'): void {
    if (this.leftPanel === 'msg') {
      this.leftPanel = 'none'
      ;(this.worldPanels as any).activePanel = 'none'
    }
    this.rightPanel = kind
    this.inventory.visible = kind === 'inv'
    this.skillTree.visible = kind === 'skill'
  }

  /**
   * D2Client.dll `SetUIState` 0x6FB72790: opening (state 0, 0x6fb7287b) and toggling (state 2, 0x6fb7281e)
   * leave `0x6FBAAD80[ui]` untouched while the player unit is dead (`IsUnitDead` 0x6FB55440: player mode
   * 0 / 0x11 or unit flag 0x10000). Closing (state 1) is unaffected.
   */
  /**
   * D2Client.dll 0x6FB6E2E0: every panel toggle/close handler arms `0x6FBAAD50 = GetTickCount() + 100`;
   * `0x6FB71AEB` refuses to open the chat box (UI 5) or the game menu (UI 9) until that tick passes.
   */
  uiReopenGuardUntilMs = -Infinity

  armUiReopenGuard113c(nowMs: number = performance.now()): void {
    this.uiReopenGuardUntilMs = nowMs + 100
  }

  isChatOrMenuOpenBlocked113c(nowMs: number = performance.now()): boolean {
    return nowMs < this.uiReopenGuardUntilMs
  }

  isSelfDeadUiLocked113c(): boolean {
    return Boolean(this.isDead || (this.worldPanels as any).isDead)
  }

  /** Build live `D2Client.dll 0x6FB71AC6..0x6FB71B8B` pre-matrix UI open gate context. */
  getUiOpenContext113c(nowMs: number = performance.now()): UiOpenPreCheckContext {
    return {
      popupActive: Boolean(
        this.goldDialog ||
          this.trade?.pendingModal === 'wait' ||
          this.trade?.pendingModal === 'request' ||
          (this.worldPanels as any).itemAcceptWaiting,
      ),
      blockedUntilMs: this.uiReopenGuardUntilMs,
      nowMs,
      playerMode: this.selfMode,
      isHardcore: this.isHardcore,
      speechActive: Boolean(this.worldPanels.npcSpeech),
    }
  }

  /**
   * `D2Client.dll 0x6FB73540` (`InitUI`, tail-called by `S2C 0x01 GameFlags` handler `0x6FB5FA90`):
   * Resets all HUD panels, Help overlay, MiniPanel open default, 3-slot vital smoothers,
   * UI reopen guard & Quest Log cooldown, act loading overlay, hireling tutorial flag,
   * and reloads persistent `Show HP Text` / `Show MP Text` preferences (`0x6FAD7D60`).
   */
  resetForInitUi(): void {
    this.closeAllPanels()
    this.invalidateCanvasRectCache()
    this.handleHudMouseUp(-1, -1, 0)
    this.worldPanels.releaseMomentaryVendorButton()
    this.helpOverlayOpen = false
    this.controlBar.miniPanelOpen = true
    this.resetVitalSmoothers()
    this.uiReopenGuardUntilMs = -Infinity
    this.questLogClosedAtMs = Number.NEGATIVE_INFINITY
    this.hirelingTutorialPopupVisible113c = false
    this.mercPortraitIconOpen113c = false
    this.actLoadingOverlay113c = { active: false, frame: 0, progress: 0, act: 0 }
    this.endgameQuestState113c = {
      countdownDeadlineSec: 0,
      countdownSec: 0,
      classicEndgameCompleted: false,
      classicEndgameTitleFlag: false,
      classicEndgameTitleBits: 0,
      expansionDiabloCompleted: false,
      baalQuestCompletedFlag: false,
      diabloDeathUnitId: -1,
      diabloStillDying: false,
    }
    this.globes.restorePersistedTextPins113c()
    this.syncControlBarPanels()
    this.syncPublishedState()
  }

  /** D2Client.dll `0x6FB73540` (`InitUI`): reset life/mana/stamina vital smoothers on game join/reset. */
  resetVitalSmoothers(): void {
    this.globes.smoother.reset()
    if (this.controlBar.smoother !== this.globes.smoother) {
      this.controlBar.smoother.reset()
    }
  }

  /** D2Client.dll `0x6FAD9110` (`0x6FBCA2E4`): sync bottom-row belt hotkey labels from active keybindings. */
  syncBeltHotkeyLabels(): void {
    const kb = this.getActiveKeyBindings()
    const locale: 'en' | 'zh' = this._lang === 'ENG' ? 'en' : 'zh'
    const labelFor = (
      action: 'useBeltSlot1' | 'useBeltSlot2' | 'useBeltSlot3' | 'useBeltSlot4',
      fallback: string,
    ): string => {
      const slot = kb[action]
      if (!slot) return fallback
      const code = slot.primary ?? slot.secondary ?? null
      if (!code) return ''
      const formatted = formatKeyBindingCode(code, locale)
      return formatted &&
        formatted !== '—' &&
        formatted !== '-' &&
        formatted !== 'None' &&
        formatted !== '無' &&
        formatted !== 'Unbound' &&
        formatted !== '未绑定'
        ? formatted
        : ''
    }
    const next: readonly [string, string, string, string] = [
      labelFor('useBeltSlot1', '1'),
      labelFor('useBeltSlot2', '2'),
      labelFor('useBeltSlot3', '3'),
      labelFor('useBeltSlot4', '4'),
    ]
    if (
      next[0] !== this.beltHotkeyLabels[0] ||
      next[1] !== this.beltHotkeyLabels[1] ||
      next[2] !== this.beltHotkeyLabels[2] ||
      next[3] !== this.beltHotkeyLabels[3]
    ) {
      this.beltHotkeyLabels = next
    }
  }

  /** D2Client.dll UI ids (`0x6FBAAD80` flags) of everything currently open in the web HUD. */
  getOpenUiIds113c(): number[] {
    const ids: number[] = []
    const left = this.leftPanel
    if (left !== 'none') {
      const id = LEFT_PANEL_UI_113C[left]
      if (id !== undefined) ids.push(id)
    }
    if (this.rightPanel === 'inv' && !COMPOSITE_INVENTORY_LEFT_PANELS.has(left)) ids.push(UI_113C.inventory)
    if (this.rightPanel === 'skill') ids.push(UI_113C.skillTree)
    if (this.hotkeys.openPopup) ids.push(UI_113C.skillSpeedBar)
    if (this.chatInputOpen) ids.push(UI_113C.chat)
    if (this.automapOpen) ids.push(UI_113C.automap)
    if (this.showGroundLabels) ids.push(UI_113C.showItems)
    if (this.questAlert?.alertVisible) ids.push(UI_113C.questAlert)
    if (this.belt.lockedOpen) ids.push(UI_113C.belt)
    if (this.helpOverlayOpen) ids.push(UI_113C.help)
    if (this.worldPanels.npcMenu) ids.push(UI_113C.npcMenu)
    if (this.worldPanels.escapeMenuOpen) ids.push(UI_113C.gameMenu)
    return ids
  }

  /**
   * `D2Client.dll 0x6FB71AC6..0x6FB71B8B`: check pre-matrix and conflict-matrix rules for opening
   * `UI_113C.chat` (`0x05`), applying policy-1 closes before returning whether chat may open.
   * Restores `uiReopenGuardUntilMs` when opening is allowed so closing a conflicting panel does
   * not block the immediately following host toggle call.
   */
  requestOpenChatInput113c(nowMs: number = performance.now()): boolean {
    const prevGuard = this.uiReopenGuardUntilMs
    const decision = decideUiOpen113c(
      this.getOpenUiIds113c(),
      UI_113C.chat,
      this.getUiOpenContext113c(nowMs),
    )
    this.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) this.dismissNpcMenu()
    if (!decision.allowed) {
      this.syncPublishedState()
      return false
    }
    this.uiReopenGuardUntilMs = prevGuard
    return true
  }

  /** Close UIs selected by an external `0x6fb8d538` conflict walk (e.g. `S2C 0x5D` `0x6face471`). */
  applyUiPolicyClosesForExternal113c(close: readonly number[]): void {
    this.applyUiPolicyCloses113c(close, true)
  }

  /**
   * Policy 1 (`SetUIState(i, 1)`) for every UI the matrix closes. `closeLeft` is false when the caller
   * is about to replace the left-dock panel itself.
   */
  private applyUiPolicyCloses113c(close: readonly number[], closeLeft: boolean): void {
    for (const id of close) {
      if (id === UI_113C.inventory || id === UI_113C.skillTree) {
        this.rightPanel = 'none'
        this.inventory.visible = false
        this.skillTree.visible = false
      } else if (id === UI_113C.skillSpeedBar) {
        this.hotkeys.openPopup = null
      } else if (id === UI_113C.chat) {
        const wasOpen = this.chatInputOpen
        this.chatInputOpen = false
        this.chatInputText = ''
        if (wasOpen) {
          this.onCloseChatInput?.()
        }
      } else if (id === UI_113C.automap) {
        this.automapOpen = false
        this.callbacks.onCloseAutomap?.()
      } else if (id === UI_113C.showItems) {
        this.showGroundLabels = false
      } else if (id === UI_113C.questAlert) {
        if (this.questAlert) this.questAlert = { ...this.questAlert, alertVisible: false }
      } else if (id === UI_113C.belt) {
        this.belt.lockedOpen = false
      } else if (id === UI_113C.help) {
        this.helpOverlayOpen = false
      } else if (id === UI_113C.npcMenu) {
        this.dismissNpcMenu()
      } else if (id === UI_113C.gameMenu) {
        this.escapeMenuOpen = false
      } else if (closeLeft && this.leftPanel !== 'none' && LEFT_PANEL_UI_113C[this.leftPanel] === id) {
        this.setLeftPanel('none')
      }
    }
  }

  get escapeMenuOpen(): boolean {
    return this.worldPanels.escapeMenuOpen
  }

  set escapeMenuOpen(val: boolean) {
    if (val && !this.worldPanels.escapeMenuOpen) {
      this.worldPanels.escapeMenuSelectedIndex = 2
      enterEscapeMenuScreen(this.worldPanels, 'main', 0)
    } else if (!val) {
      enterEscapeMenuScreen(this.worldPanels, 'main', 0)
      this.worldPanels.controlsDraftBindings = null
    }
    this.worldPanels.escapeMenuOpen = val
    this.syncPublishedState()
  }

  get escapeMenuScreen(): EscapeMenuScreen {
    return this.worldPanels.escapeMenuScreen
  }

  set escapeMenuScreen(screen: EscapeMenuScreen) {
    enterEscapeMenuScreen(this.worldPanels, screen, 0)
    this.syncPublishedState()
  }

  get escapeMenuSelectedIndex(): EscapeMenuRowIndex {
    return this.worldPanels.escapeMenuSelectedIndex
  }

  set escapeMenuSelectedIndex(idx: EscapeMenuRowIndex) {
    this.worldPanels.escapeMenuSelectedIndex = idx
    this.syncPublishedState()
  }

  /**
   * Bind external settings & fullscreen callbacks so the in-game Options menu
   * (Sound, Video, Configure Controls) stays synchronized with `ClientSettings` and `Toolbar`.
   */
  configureEscapeMenuSettings(callbacks: {
    getSettings?: () => Partial<EscapeMenuSettingsSnapshot>
    onUpdateSettings?: (patch: EscapeMenuSettingsPatch) => void
    onToggleFullscreen?: () => void
  }): void {
    this.worldPanels.getEscapeMenuSettings = callbacks.getSettings ?? null
    this.worldPanels.onUpdateEscapeMenuSettings = (patch) => {
      if (patch.viewport !== undefined) {
        this.setViewportProfile(patch.viewport)
      }
      callbacks.onUpdateSettings?.(patch)
      if (patch.keyBindings !== undefined) {
        this.syncBeltHotkeyLabels()
      }
      this.syncPublishedState()
    }
    this.syncBeltHotkeyLabels()
    this.worldPanels.onToggleEscapeMenuFullscreen = () => {
      callbacks.onToggleFullscreen?.()
      this.syncPublishedState()
    }
  }

  getActiveKeyBindings() {
    return resolveEscapeMenuSettings(this.worldPanels).keyBindings
  }

  /**
   * Toggle the authentic 1.13c In-Game Escape Menu (`D2Client.dll` `0x6fb15760` & `0x6fb15bc0`).
   * Opening the Escape menu closes any open panels and resets the default selection to row 2 (`Return to Game`).
   * When inside an Options submenu (`'options' | 'sound' | 'video' | 'controls'`), steps back one menu level.
   */
  toggleEscapeMenu(options?: { readonly respectReopenGuard?: boolean; readonly nowMs?: number }): boolean {
    if (this.worldPanels.escapeMenuOpen) {
      const stillOpen = navigateEscapeMenuBack(this.worldPanels)
      if (!stillOpen) {
        // D2Client.dll 0x6FB72269 -> 0x6FB6E2E0: closing Escape Menu arms the 100ms reopen guard.
        this.armUiReopenGuard113c(options?.nowMs)
      }
      this.onPlayUiSound?.(2)
      this.syncPublishedState()
      return stillOpen
    }
    if ((this.worldPanels as any).itemAcceptWaiting) {
      return false
    }
    if (options?.respectReopenGuard && this.isChatOrMenuOpenBlocked113c(options.nowMs)) {
      return false
    }
    // D2Client.dll 0x6FB16200..0x6FB1622B (mini-panel Menu button / direct Escape Menu toggle):
    // clears `[0x6FBAAD50]` before calling `0x6FB15760` so closing a dock panel (e.g. Party
    // `0x6FAEC0EA`) never blocks direct `toggleEscapeMenu()` / `togglePanel('escapeMenu')`, while
    // still enforcing `npcSpeech` (`0x6FB15A12`), dead resurrect (`0x6FB159B9`), and the
    // `0x6FB8D538` conflict matrix (`0x6FB15A30`). Keyboard Escape (`0x6FAEC880 -> 0x6FB1599C`)
    // checks `isChatOrMenuOpenBlocked113c(nowMs)` in `CommandMapper` before calling here.
    const openCtx = this.getUiOpenContext113c()
    const decision = decideUiOpen113c(
      this.getOpenUiIds113c(),
      UI_113C.gameMenu,
      { ...openCtx, blockedUntilMs: undefined },
    )
    if (decision.triggerResurrect) {
      ;(this as any).triggerResurrect?.()
      if (decision.leaveGame) this.onEscapeMenuAction?.('saveAndExit')
      return false
    }
    this.applyUiPolicyCloses113c(decision.close, true)
    if (decision.cancelNpc) this.dismissNpcMenu()
    if (!decision.allowed) {
      this.syncPublishedState()
      return false
    }
    this.goldDialog = null
    this.pendingIdentifyScrollId = null
    this.clearCursorTargetState()
    this.worldPanels.escapeMenuOpen = true
    this.worldPanels.escapeMenuSelectedIndex = 2
    enterEscapeMenuScreen(this.worldPanels, 'main', 0)
    this.syncPublishedState()
    return true
  }

  /**
   * Move Escape menu selection up (`delta = -1`) or down (`delta = 1`) with wrap-around (`0x6fb14ee0` / `0x6fb14f50`).
   */
  moveEscapeMenuSelection(delta: -1 | 1): EscapeMenuRowIndex {
    if (this.worldPanels.escapeMenuScreen !== 'main') {
      moveEscapeSubmenuSelection(this.worldPanels, delta)
      this.onPlayUiSound?.(1)
      this.syncPublishedState()
      return this.worldPanels.escapeMenuSelectedIndex
    }
    const next = ((this.worldPanels.escapeMenuSelectedIndex + delta + 3) % 3) as EscapeMenuRowIndex
    this.worldPanels.escapeMenuSelectedIndex = next
    this.onPlayUiSound?.(1)
    this.syncPublishedState()
    return next
  }

  /**
   * Activate the Escape menu item at `index` (defaults to current `escapeMenuSelectedIndex`).
   */
  activateEscapeMenuIndex(index: EscapeMenuRowIndex = this.worldPanels.escapeMenuSelectedIndex): EscapeMenuAction {
    this.worldPanels.escapeMenuSelectedIndex = index
    this.onPlayUiSound?.(2)
    const action = ESCAPE_MENU_ACTIONS[index]
    if (action === 'options') {
      enterEscapeMenuScreen(this.worldPanels, 'options', 0)
    } else if (action === 'returnToGame' || action === 'saveAndExit') {
      this.worldPanels.escapeMenuOpen = false
      enterEscapeMenuScreen(this.worldPanels, 'main', 0)
    }
    this.syncPublishedState()
    this.onEscapeMenuAction?.(action)
    return action
  }

  /**
   * Hit-test and activate an Escape menu item at logical coordinates `(logicalX, logicalY)`.
   */
  handleEscapeMenuClick(logicalX: number, logicalY: number): EscapeMenuAction | string | null {
    if (this.worldPanels.escapeMenuScreen !== 'main') {
      const subAction = handleEscapeSubmenuMouseDown(
        this.worldPanels,
        logicalX,
        logicalY,
        this.viewportProfile.width,
        this.viewportProfile.height,
      )
      if (subAction !== null) {
        this.onPlayUiSound?.(2)
        this.syncPublishedState()
      }
      return subAction
    }
    const hit = hitTestEscapeMenu(logicalX, logicalY, this.viewportProfile.width, this.viewportProfile.height)
    if (hit === null) return null
    return this.activateEscapeMenuIndex(hit)
  }

  handleWheel(deltaY: number): boolean {
    if (this.worldPanels.escapeMenuOpen && this.worldPanels.escapeMenuScreen === 'controls') {
      const handled = handleEscapeSubmenuWheel(this.worldPanels, deltaY)
      if (handled) this.syncPublishedState()
      return handled
    }
    if (
      this.worldPanels.npcMenu?.talking ||
      this.worldPanels.npcSpeech !== null
    ) {
      return this.worldPanels.handleNpcSpeechWheel(deltaY)
    }
    if (this.leftPanel === 'hire' || (this.worldPanels as any).activePanel === 'hire') {
      return this.worldPanels.handleHireWheel(deltaY)
    }
    if (
      this.leftPanel === 'msg' &&
      this.mouseX >= 5 &&
      this.mouseX <= this.viewportProfile.width - 15 &&
      this.mouseY >= 30 &&
      this.mouseY <= this.viewportProfile.height - 100
    ) {
      if (deltaY !== 0) {
        this.worldPanels.scrollMessageLog(deltaY < 0 ? 1 : -1)
      }
      return true
    }
    if (deltaY === 0) return false
    // 0x6fae8c28: commands 39/40 (Select Previous/Next Skill) have dwAllowInModal = 0 in 0x6FBA4F10.
    if (
      this.leftPanel === 'vendor' ||
      this.leftPanel === 'stash' ||
      this.leftPanel === 'cube' ||
      this.worldPanels.npcMenu !== null ||
      this.worldPanels.npcSpeech !== null
    ) {
      return false
    }
    const wheelKey = deltaY < 0 ? 'WheelUp' : 'WheelDown'
    const kb = this.getActiveKeyBindings()
    let step: -1 | 1 | null = null
    if (matchesKeyBinding(kb, 'selectPreviousSkill', { key: wheelKey, code: wheelKey })) {
      step = -1
    } else if (matchesKeyBinding(kb, 'selectNextSkill', { key: wheelKey, code: wheelKey })) {
      step = 1
    }
    if (step === null) return false
    if (this._commandSink?.cycleBoundSkills) {
      return this._commandSink.cycleBoundSkills(step)
    }
    const cycled = this.hotkeys.cycleBoundSkills(step)
    if (cycled) {
      this.syncPublishedState()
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
  closeAllPanels(options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  }): boolean {
    // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): state 3 (`Waiting for confirmation...`)
    // blocks closing the item-accept panel or emitting `C2S 0x30 NpcCancel` until `S2C 0x58` resolves it.
    if ((this.worldPanels as any).itemAcceptWaiting) {
      return false
    }
    const closeAutomap = options?.closeAutomap === true
    const anyOpen =
      this.leftPanel !== 'none' ||
      this.rightPanel !== 'none' ||
      this.belt.lockedOpen ||
      this.hotkeys.openPopup !== null ||
      this.helpOverlayOpen ||
      this.showGroundLabels ||
      this.chatInputOpen ||
      (closeAutomap && this.automapOpen) ||
      this.worldPanels.npcMenu !== null ||
      this.worldPanels.npcSpeech !== null ||
      this.worldPanels.escapeMenuOpen ||
      this.goldDialog !== null ||
      this.worldPanels.npcConfirmDialog !== null ||
      this.worldPanels.npcTransactionErrorModal !== null ||
      this.worldPanels.replaceMercConfirmOpen ||
      this.inventory.isIdentifyMode() ||
      this.pendingIdentifyScrollId !== null ||
      this.cursorTargetMode === 6 ||
      this.hirelingTutorialPopupVisible113c
    const prevLeft = this.leftPanel
    const prevRight = this.rightPanel
    const prevChatOpen = this.chatInputOpen
    if (this.hirelingTutorialPopupVisible113c) {
      this.dismissHirelingTutorialPopup113c()
    }
    this.goldDialog = null
    this.worldPanels.dismissNpcConfirmDialogs()
    this.worldPanels.npcTransactionErrorModal = null
    this.pendingIdentifyScrollId = null
    this.clearCursorTargetState()
    this.dismissNpcMenu()
    this.leftPanel = 'none'
    if (prevLeft !== 'none') this.leaveLeftPanel(prevLeft)
    this.rightPanel = 'none'
    this.charSheet.visible = false
    this.inventory.visible = false
    this.inventory.cancelIdentifyMode()
    this.skillTree.visible = false
    this.belt.lockedOpen = false
    this.hotkeys.openPopup = null
    this.helpOverlayOpen = false
    // D2Client.dll 0x6FB809D8[0x0d] == 1 (ShowItems) and [0x05] == 1 (Chat Input)
    this.showGroundLabels = false
    if (prevChatOpen) {
      this.chatInputOpen = false
      this.chatInputText = ''
      this.onCloseChatInput?.()
    }
    if (closeAutomap) {
      this.automapOpen = false
      this.callbacks.onCloseAutomap?.()
    }
    // D2Client.dll 0x6FB6E38D..0x6FB6E3D5: closing Inventory (0x01) or Stash (0x19) resets 6 hover/grid dwords = -1 & 4 flags = 0.
    if (prevRight === 'inv' || prevLeft === 'stash') {
      this.inventory.resetHoverAndGridState113c()
      this.worldPanels.resetContainerHoverState113c()
    }
    this.worldPanels.npcMenu = null
    this.worldPanels.closeNpcSpeech()
    this.worldPanels.npcSpeech = null
    this.worldPanels.activePanel = 'none'
    if (this.worldPanels.questRewardItem) {
      if (!this.inventory.cursorItem) {
        this.inventory.cursorItem = this.worldPanels.questRewardItem
      } else {
        this.inventory.autoPlaceInGrid(this.worldPanels.questRewardItem)
      }
      this.worldPanels.questRewardItem = null
    }
    this.worldPanels.hoveredQuestRewardItem = null
    this.worldPanels.escapeMenuOpen = false
    enterEscapeMenuScreen(this.worldPanels, 'main', 0)
    this.worldPanels.controlsDraftBindings = null
    this.worldPanels.vendorTradeState = 'idle'
    this.worldPanels.releaseMomentaryVendorButton()
    if (anyOpen && options?.setUiArg !== false) {
      // D2Client.dll 0x6FB6E2E0: closing open panels with bSetUiArg != 0 (Escape / ClearScreen Phase 1)
      // arms the 100ms reopen guard; bSetUiArg == 0 (ClearScreen Phase 2 / S2C 0x62) does not.
      this.armUiReopenGuard113c()
    }
    this.syncControlBarPanels()
    this.syncPublishedState()
    return anyOpen
  }

  /**
   * Refresh HUD display, input focus, cursor, and pointer-event interception state without dropping
   * any item currently held on the cursor (`inventory.cursorItem`).
   */
  refreshDisplayState(nowMs: number = performance.now()): void {
    this.invalidateCanvasRectCache()
    this.setInputFocused(true)
    this.handleHudMouseUp(-1, -1, 0)
    this.worldPanels.releaseMomentaryVendorButton()
    this.hotkeys.openPopup = null
    this.belt.lockedOpen = false
    this.helpOverlayOpen = false
    this.goldDialog = null
    this.showGroundLabels = false
    this.escapeMenuOpen = false
    if (this.inventory.cursorItem === null) {
      this.pendingIdentifyScrollId = null
      this.clearCursorTargetState()
      this.inventory.cancelIdentifyMode()
      this.worldPanels.vendorTradeState = 'idle'
    }
    this.cursor.resetIdle(nowMs)
    this.syncCursorMode(nowMs)
    const intercept =
      this.isPointInterceptedByHud(this.mouseX, this.mouseY) ||
      this.inventory.cursorItem !== null ||
      this.worldPanels.vendorTradeState !== 'idle' ||
      this.inventory.isIdentifyMode() ||
      this.pendingIdentifyScrollId !== null
    if (this.hudCanvas?.style) {
      this.hudCanvas.style.pointerEvents = intercept ? 'auto' : 'none'
    }
    this.hudRevision += 1
    this.lastIdleRepaintSignature = null
    this.lastFullHudRepaintMs = -Infinity
    this.lastCursorLayerSignature = null
    this.syncPublishedState()
  }

  viewportProfile: ViewportProfile = VIEWPORT_800x600
  private cachedCanvasRect: DOMRect | null = null
  private cachedCanvasRectKey = ''
  private activeRenderDockingLayout: DockingLayout | null = null

  private invalidateCanvasRectCache(): void {
    this.cachedCanvasRect = null
    this.cachedCanvasRectKey = ''
  }

  private getCanvasRect(): DOMRect {
    return getHudCanvasRect(this)
  }

  getViewportProfile(): ViewportProfile {
    return this.viewportProfile
  }

  setViewportProfile(profileOrId: ViewportProfile | ViewportResolution): ViewportProfile {
    this.viewportProfile = getViewportProfile(profileOrId)
    this.worldPanels.viewportWidth = this.viewportProfile.width
    this.worldPanels.viewportHeight = this.viewportProfile.height
    this.touchControls.syncViewport(this.viewportProfile.width, this.viewportProfile.height)
    this.invalidateCanvasRectCache()
    this.syncResolutionMode()
    this.syncPublishedState()
    return this.viewportProfile
  }

  getViewportAnchors(): ViewportAnchorMetrics {
    return computeViewportAnchors(this.viewportProfile)
  }

  /**
   * Convert client CSS pixel coordinates into the active Diablo II logical viewport (`ViewportProfile` size).
   */
  clientToLogical(clientX: number, clientY: number): { x: number; y: number } {
    return clientToLogical(clientX, clientY, this.getCanvasRect(), 1, this.viewportProfile)
  }

  /**
   * Convert Diablo II logical viewport coordinates into client CSS pixel coordinates.
   */
  logicalToClient(logicalX: number, logicalY: number): { x: number; y: number } {
    return logicalToClient(logicalX, logicalY, this.getCanvasRect(), 1, this.viewportProfile)
  }

  /**
   * Returns current widescreen panel docking layout metrics.
   */
  getDockingLayout(): DockingLayout {
    return getActiveHudDockingLayout(this)
  }

  /**
   * Whether `(logicalX, logicalY)` hits the top-left 48x48 Mercenary portrait
   * (`D2Client.dll` `0x6FB0C991` / `0x6FB0C9A7`: drawn after the party portraits, 48x48 frame at `y = 16..64`).
   */
  isPointInMercPortrait(logicalX: number, logicalY: number): boolean {
    if (this.leftPanel !== 'none') return false
    if (this.portraitDisplayMode113c === 2) return false
    if (!this.merc || this.merc.isDead) return false
    const frameX = getMercPortraitFrameX113c(this)
    return logicalX >= frameX && logicalX <= frameX + 48 && logicalY >= 13 && logicalY <= 61
  }

  /**
   * Whether a logical `(x, y)` point hits an active HUD panel or control bar,
   * so scene clicks/walks underneath are suppressed.
   */
  isPointInterceptedByHud(logicalX: number, logicalY: number): boolean {
    return isPointInterceptedByHud(this, logicalX, logicalY)
  }

  drinkBeltSlot(col: number, shiftToMerc = false): boolean {
    return drinkHudBeltSlot(this, col, shiftToMerc)
  }

  drinkInventoryPotion(itemId: number, code: string): boolean {
    if (this.isDead || this.inventory.cursorItem !== null || this.escapeMenuOpen) {
      return false
    }
    const sink = this._commandSink
    if (!sink) return false
    this.playItemUseUiSound(code)
    if (sink.onUseInventoryItem) sink.onUseInventoryItem(itemId)
    else sink.useItem(itemId)
    return true
  }

  private triggerResurrect(): void {
    triggerHudResurrect(this)
  }

  handleKeyDown(
    rawEvent: KeyboardEvent | { key: string; preventDefault?: () => void; target?: any } | string,
  ): void {
    handleHudKeyDown(this, rawEvent)
  }

  isInputFocused(): boolean {
    return this.inputFocused
  }

  setInputFocused(focused: boolean): void {
    this.inputFocused = focused
    if (!focused) {
      this.cursor?.handleMouseUp?.()
      this.handleHudMouseUp(-1, -1, 0)
      this.worldPanels.releaseMomentaryVendorButton()
      if (this.showGroundLabels) {
        this.showGroundLabels = false
        this.syncPublishedState()
      }
    }
  }

  private bindEvents(): void {
    bindHudWindowEvents(this)
  }

  /**
   * #954: remove every DOM listener registered by `bindEvents` so a retired
   * HudManager (and the session graph it anchors) can actually be collected.
   */
  dispose(): void {
    disposeHudWindowEvents(this)
  }

  handleHudMouseUp(logicalX: number, logicalY: number, button = 0, shiftKey?: boolean): void {
    handleHudMouseUp(this, logicalX, logicalY, button, shiftKey)
  }

  private controlBarReleaseCallbacks(): {
    onToggleRun: () => void
    onMiniPanelAction: (action: MiniPanelAction) => void
  } {
    return createControlBarReleaseCallbacks(this)
  }

  handleHudMouseDown(
    eOrX: MouseEvent | number,
    logicalY?: number,
    _viewportW?: number,
    _viewportH?: number,
  ): void {
    handleHudMouseDown(this, eOrX, logicalY, _viewportW, _viewportH)
  }

  private handleVendorInventoryClick(
    x: number,
    y: number,
    isRightClick: boolean,
    isCtrlClick = false,
    viewportX: number = this.mouseX,
    viewportY: number = this.mouseY,
  ): boolean {
    return handleVendorInventoryClick(this, x, y, isRightClick, isCtrlClick, viewportX, viewportY)
  }

  private forwardInventoryPanelClick(
    x: number,
    y: number,
    isRightClick: boolean,
    isShiftClick = false,
  ): boolean {
    return forwardInventoryPanelClick(this, x, y, isRightClick, isShiftClick)
  }

  private forwardGridClick(
    buffer: number,
    col: number,
    row: number,
    hitItem: UiInventoryItem | null,
    isRightClick: boolean,
    isShiftClick = false,
  ): void {
    forwardGridClick(this, buffer, col, row, hitItem, isRightClick, isShiftClick)
  }

  private handleSkillAllocated(skillId: number, count?: number): void {
    handleSkillAllocated(this, skillId, count)
  }

  private computeActiveSkillDmgString(skillId: number): string {
    return computeHudSkillDamageString(skillId, this)
  }

  upgradeVerdictFor(item: UiInventoryItem): UpgradeVerdict | null {
    if (!this.upgradeHints) return null
    const context = this.inventory.playerContext
    const build = this.resolveBuild?.()
    const key = `${Object.values(this.inventory.equipped).map((e) => (typeof e === 'object' && e ? e.id : '-')).join(',')}|${JSON.stringify(context)}|${build?.classIndex}:${[...(build?.skillPoints ?? [])].join(';')}`
    if (key !== this.upgradeMarkersKey) [this.upgradeVerdicts, this.upgradeMarkersKey] = [new Map(), key]
    if (!this.upgradeVerdicts.has(item)) {
      const unidentified = isUiItemUnidentified(item)
      const requirementsView = unidentified ? { ...item, identified: true, isGambleMystery: false, rawItem: undefined } : item
      this.upgradeVerdicts.set(item, upgradeVerdict(item, this.inventory.equipped, { canUse: canPlayerUseUiItem(requirementsView, context), unidentified, ...(build ? { build } : {}) }))
    }
    return this.upgradeVerdicts.get(item) ?? null
  }

  setItemInfo(config: ItemInfoConfig | null): void {
    this.itemInfo = config
    this.worldPanels.showItemLevel = Boolean(config?.itemLevel)
  }

  private groundUiItem(data: ItemData): UiInventoryItem {
    return this.groundUiItems.get(data) ?? this.groundUiItems.set(data, onlineItemDataToUiInventoryItem(data)).get(data)!
  }

  groundLabelBadges(unitId: number): readonly ItemBadge[] {
    const data = this.resolveGroundItem?.(unitId)
    const verdict = data ? this.upgradeVerdictFor(this.groundUiItem(data)) : null
    return [...(verdict ? [{ kind: 'upgrade', verdict } as const] : []), ...(data && this.itemInfo?.labelDetails ? groundItemBadges(data) : [])]
  }

  groundLabelBadgesWidth(unitId: number): number {
    return badgesWidth(this.groundLabelBadges(unitId), this.font)
  }

  hidesGroundItem(unitId: number): boolean {
    const filter = this.itemInfo?.lootFilter ?? 'off'
    const data = filter === 'off' ? undefined : this.resolveGroundItem?.(unitId)
    return data !== undefined && isLootHidden(data, this.groundUiItem(data).allowedSlots.length > 0, filter)
  }

  private buildControlBarState() {
    return {
      level: this.charSheet.attrs.level,
      xp: this.charSheet.attrs.xp,
      currentLevelXp: D2_EXPERIENCE_TABLE_99[this.charSheet.attrs.level] ?? 0,
      nextLevelXp: this.charSheet.attrs.nextLevelXp,
      stamina: this.stamina,
      maxStamina: this.maxStamina,
      isRunning: this.isRunning,
      unspentStatPoints: this.charSheet.attrs.statPoints,
      unspentSkillPoints: this.skillTree.unspentSkillPoints,
      isStaminaBlue: this.isStaminaBlue,
      ...(this.isStaminaShrine !== undefined ? { isStaminaShrine: this.isStaminaShrine } : {}),
      ...(this.simFrame !== undefined ? { frame: this.simFrame } : {}),
    }
  }

  /**
   * Synchronizes the `CursorController` `buysell.dc6` override mode from active HUD states
   * (`inventory.isIdentifyMode()` or `worldPanels.vendorTradeState`).
   */
  syncCursorMode(nowMs: number = this.cursor.lastNowMs): void {
    const tradeMode: BuySellCursorMode | null =
      this.inventory.isIdentifyMode() || this.pendingIdentifyScrollId !== null
        ? 'identify'
        : this.leftPanel === 'vendor' && this.worldPanels.vendorTradeState !== 'idle'
          ? this.worldPanels.vendorTradeState
          : null
    this.cursor.setTradeCursorMode(tradeMode, nowMs)
  }

  syncPlayerContext(): void {
    // Not ready until the server assigns the class; requirement checks keep their neutral context.
    if (this.currentClass === null) return
    const level = Math.max(1, this.charSheet.attrs.level)
    const str = Math.max(0, this.charSheet.attrs.str)
    const dex = Math.max(0, this.charSheet.attrs.dex)
    const classCode = this.currentClass
    const invCtx = this.inventory.playerContext
    if (
      invCtx.level !== level ||
      invCtx.str !== str ||
      invCtx.dex !== dex ||
      invCtx.classCode !== classCode
    ) {
      this.inventory.setPlayerContext({ level, str, dex, classCode })
    }
    const wpCtx = this.worldPanels.vendorPlayerStats
    if (
      this.worldPanels.vendorCharLevel !== level ||
      wpCtx.level !== level ||
      wpCtx.str !== str ||
      wpCtx.dex !== dex ||
      wpCtx.classCode !== classCode
    ) {
      this.worldPanels.setPlayerContext({ level, str, dex, classCode })
    }
  }

  syncPublishedState(): void {
    this.syncControlBarPanels()
    syncHudPublishedState(this)
  }

  private ensureCanvas2DContext(rawCtx: CanvasRenderingContext2D): CanvasRenderingContext2D {
    return ensureCanvas2DContext(rawCtx)
  }

  /**
   * Tick stamina drain/recovery and draw the complete Diablo II HUD for the active `ViewportProfile`.
   */
  render(
    nowMs: number = performance.now(),
    playerMoving: boolean = false,
  ): void {
    renderHudFrame(this, nowMs, playerMoving)
  }

  /**
   * Returns true when any top-left portrait (mercenary, summon, or allied party member) is visible.
   */
  hasVisibleTopLeftPortraits(): boolean {
    return hasVisibleTopLeftPortraits(this)
  }

  /**
   * NOT 1.13c: Renders Diablo III-style vertical loot beams and 2:1 isometric base rings
   * for Unique and Set ground items when claimed by a plugin (Issue #957).
   */
  renderGroundItemBeams(ctx: CanvasRenderingContext2D, nowMs: number): void {
    renderGroundItemBeams(this, ctx, nowMs)
  }

  /**
   * D2Client.dll `0x6fb2ca40` (`MSG_DrawOverheadSpeech`) & `0x6fb2af20` (`MSG_ResolveOverheadOverlap`):
   * Renders speech bubbles above units with `overheadText`.
   */
  renderOverheadSpeechBubbles(ctx: CanvasRenderingContext2D, nowMs: number): void {
    renderOverheadSpeechBubbles(this, ctx, nowMs)
  }

  /**
   * D2Client.dll `0x6fb2b730` (`MSG_DrawChatOverlay`):
   * Renders the top-left active chat & event message stream.
   */
  renderChatOverlay(ctx: CanvasRenderingContext2D, screenWidth: number, nowMs: number): void {
    renderChatOverlay(this, ctx, screenWidth, nowMs)
  }

  /**
   * D2Client.dll `0x6fb20140` (`CHAT_DrawChatInputBox`) & `0x6fb1ef20` (`CHAT_DrawCursor`):
   * Renders the bottom in-game chat input box (`127 .. screenWidth - 128`, `screenHeight - 103 .. screenHeight - 56`)
   * with `font16` white word-wrapped text and blinking `_` cursor (`0x0D4C`).
   */
  renderChatInputBox(
    ctx: CanvasRenderingContext2D,
    screenWidth: number,
    screenHeight: number,
    nowMs: number,
  ): void {
    renderChatInputBox(this, ctx, screenWidth, screenHeight, nowMs)
  }

  private lastCursorLayerSignature: string | null = null

  private renderCursorLayer(nowMs: number): void {
    renderCursorLayer(this, nowMs)
  }

  /**
   * #940 R3: shows/clears the dedicated cursor layer.
   */
  setCursorLayerActive(active: boolean): void {
    setCursorLayerActive(this, active)
  }

  /**
   * Renders the authentic animated hand cursor, `buysell.dc6` trade/repair/identify cursor, or held cursorItem at cursor hotspot.
   */
  renderCursor(ctx: CanvasRenderingContext2D, nowMs: number = performance.now()): void {
    renderCursor(this, ctx, nowMs)
  }
}
