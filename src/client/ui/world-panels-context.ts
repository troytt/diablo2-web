/**
 * Pure type-only leaf context and shared panel/HUD view contracts for `WorldPanelsHud`
 * and its extracted helpers under `src/client/ui/panels/*.ts`.
 *
 * Must remain a type-only leaf: never import `world-panels.ts`, `panels/*.ts`, or `hud-*.ts`,
 * and never emit runtime values or use `any`.
 */

import type { UpgradeVerdict } from '../../common/items/item-comparison.ts'
import type { Item } from '../../common/items/items.ts'
import type { CubeTransmuteResult } from '../../common/items/runeword-socket.ts'
import type { VendorTabId } from '../../common/items/vendor-types.ts'
import type { TownNpcServiceDescriptor } from '../../common/units/npc-table.ts'
import type { QuestEntry } from '../../common/world/quest-catalog.ts'
import type { TblLang } from '../i18n/lang.ts'
import type { MinionPortraitDrawable } from '../render/character-skin-cache.ts'
import type { KeyBindingsConfig, ViewportResolution } from '../settings/client-settings.ts'
import type { D2ColorCode, D2FontName, D2FontRenderer } from './font.ts'
import type {
  GridPlacement,
  InventoryPanel,
  PlayerItemRequirementContext,
  UiInventoryItem,
} from './inventory.ts'

export type CanGoToActPredicate =
  | ((act: number) => boolean)
  | ReadonlySet<number>
  | ArrayLike<number | boolean>

export type HudMercItemView = UiInventoryItem | (Omit<UiInventoryItem, 'id'> & { readonly id: number | string })

export interface HudMercEquipmentView<TItem = UiInventoryItem> {
  head?: TItem | null | undefined
  helm?: TItem | null | undefined
  torso?: TItem | null | undefined
  armor?: TItem | null | undefined
  body?: TItem | null | undefined
  rightHand?: TItem | null | undefined
  leftHand?: TItem | null | undefined
  weapon?: TItem | null | undefined
  weapon1?: TItem | null | undefined
  weapon2?: TItem | null | undefined
  shield?: TItem | null | undefined
  offhand?: TItem | null | undefined
}

export interface HudMercView {
  mercId?: number | undefined
  unitId?: number | undefined
  ownerId?: number | undefined
  classId?: number | undefined
  hcIdx?: number | undefined
  nameId?: number | undefined
  seed?: number | undefined
  name?: string | undefined
  nameEn?: string | undefined
  nameZh?: string | undefined
  typeName?: string | undefined
  skillName?: string | undefined
  skill?: string | undefined
  hireDesc?: string | undefined
  iconKey?: string | undefined
  level?: number | undefined
  exp?: number | undefined
  experience?: number | undefined
  nextExp?: number | undefined
  nextLevelXp?: number | undefined
  hp?: number | undefined
  maxHp?: number | undefined
  life?: number | undefined
  maxLife?: number | undefined
  lifePct?: number | undefined
  lifePctScale?: 100 | 128 | undefined
  isDead?: boolean | undefined
  alive?: boolean | undefined
  mode?: number | undefined
  areaId?: number | undefined
  reviveCost?: number | undefined
  deadNameId?: number | undefined
  reviveNameId?: number | undefined
  str?: number | undefined
  strength?: number | undefined
  dex?: number | undefined
  dexterity?: number | undefined
  defense?: number | undefined
  def?: number | undefined
  minDamage?: number | undefined
  maxDamage?: number | undefined
  damageMin?: number | undefined
  damageMax?: number | undefined
  fireResist?: number | undefined
  coldResist?: number | undefined
  lightResist?: number | undefined
  poisonResist?: number | undefined
  strColor?: D2ColorCode | undefined
  strengthColor?: D2ColorCode | undefined
  dexColor?: D2ColorCode | undefined
  dexterityColor?: D2ColorCode | undefined
  hpColor?: D2ColorCode | undefined
  damageColor?: D2ColorCode | undefined
  defenseColor?: D2ColorCode | undefined
  fireResistColor?: D2ColorCode | undefined
  coldResistColor?: D2ColorCode | undefined
  lightResistColor?: D2ColorCode | undefined
  poisonResistColor?: D2ColorCode | undefined
  headItem?: UiInventoryItem | null | undefined
  bodyItem?: UiInventoryItem | null | undefined
  armorItem?: UiInventoryItem | null | undefined
  weaponItem?: UiInventoryItem | null | undefined
  shieldItem?: UiInventoryItem | null | undefined
  offhandItem?: UiInventoryItem | null | undefined
  equipped?: HudMercEquipmentView | null | undefined
  equipment?: HudMercEquipmentView<HudMercItemView> | null | undefined
  stats?:
    | { has(statId: number): boolean; get(statId: number): number | undefined }
    | Readonly<Record<string, number>>
    | undefined
  hireList?: readonly HudHireCandidateView[] | undefined
}

export interface HudHireCandidateView {
  readonly mercId?: number | undefined
  readonly id?: number | undefined
  readonly unitId?: number | undefined
  readonly nameId?: number | undefined
  readonly seed?: number | undefined
  readonly name?: string | undefined
  readonly nameEn?: string | undefined
  readonly nameZh?: string | undefined
  readonly classId?: number | undefined
  readonly hcIdx?: number | undefined
  readonly classCode?: string | undefined
  readonly level?: number | undefined
  readonly hp?: number | undefined
  readonly life?: number | undefined
  readonly maxHp?: number | undefined
  readonly defense?: number | undefined
  readonly def?: number | undefined
  readonly cost?: number | undefined
  readonly str?: number | undefined
  readonly strength?: number | undefined
  readonly dex?: number | undefined
  readonly dexterity?: number | undefined
  readonly damageMin?: number | undefined
  readonly damageMax?: number | undefined
  readonly fireResist?: number | undefined
  readonly coldResist?: number | undefined
  readonly lightResist?: number | undefined
  readonly poisonResist?: number | undefined
  readonly resists?: number | undefined
  readonly hireDesc?: string | undefined
  readonly skillName?: string | undefined
  readonly skill?: string | undefined
  readonly subType?: string | undefined
  readonly line1?: string | undefined
  readonly line2?: string | undefined
  readonly exp?: number | undefined
  readonly version?: number | undefined
  readonly difficulty?: number | undefined
}

export interface HudPartyMemberView {
  readonly unitId?: number | undefined
  readonly playerId?: number | undefined
  readonly charName?: string | undefined
  readonly name?: string | undefined
  readonly displayName?: string | undefined
  readonly nameSuffix?: string | undefined
  readonly nameSuffix2?: string | undefined
  readonly charClass?: number | string | undefined
  readonly classId?: number | undefined
  readonly classCode?: string | undefined
  readonly charLevel?: number | undefined
  readonly level?: number | undefined
  readonly partyId?: number | undefined
  readonly partyState?: number | string | undefined
  readonly relationship?: number | string | undefined
  readonly relation?: number | undefined
  readonly lifePct?: number | undefined
  readonly killCount?: number | undefined
  readonly areaId?: number | undefined
  readonly levelId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly at?: { readonly x: number; readonly y: number } | undefined
  hostile?: boolean | undefined
  readonly incomingHostile?: boolean | undefined
  lootPermit?: boolean | undefined
  lootPermitted?: boolean | undefined
  lootAllowed?: boolean | undefined
  readonly incomingLootPermit?: boolean | undefined
  muted?: boolean | undefined
  deafened?: boolean | undefined
  squelched?: boolean | undefined
  ignored?: boolean | undefined
  readonly isSelf?: boolean | undefined
  readonly portraitIcon?: string | undefined
  readonly rosterWord44?: number | undefined
  readonly portalLocalId?: number | undefined
  readonly portalRemoteId?: number | undefined
  readonly corpseIds?: readonly number[] | undefined
}

export interface HudSummonPortraitView {
  readonly unitId?: number | undefined
  readonly petType?: number | undefined
  readonly classId?: number | undefined
  readonly count?: number | undefined
  readonly lifePct?: number | undefined
  readonly drawHp?: boolean | undefined
  readonly iconKey?: string | undefined
  readonly iconType?: number | string | undefined
  readonly label?: string | undefined
  readonly customSkinKey?: string | undefined
  readonly customPortrait?: MinionPortraitDrawable | undefined
}

export type HudTradeItemView = UiInventoryItem & {
  gridX?: number | undefined
  col?: number | undefined
  gridY?: number | undefined
  row?: number | undefined
  w?: number | undefined
  h?: number | undefined
  itemId?: number | string | undefined
}

export interface HudTradeView {
  active?: boolean | undefined
  lastAction?: number | undefined
  tradeState?: number | undefined
  panelOpen?: boolean | undefined
  lastCloseResult?: 0 | 1 | null | undefined
  pendingModal?: 'wait' | 'request' | null | undefined
  partnerId?: number | undefined
  partnerName?: string | undefined
  selfName?: string | undefined
  cancelPending?: boolean | undefined
  cancelStartedAtMs?: number | undefined
  partnerGold?: number | undefined
  selfGold?: number | undefined
  myGold?: number | undefined
  selfAccepted?: boolean | undefined
  myAccepted?: boolean | undefined
  partnerAccepted?: boolean | undefined
  acceptDisabled?: boolean | undefined
  selfItems?: readonly HudTradeItemView[] | undefined
  myItems?: readonly HudTradeItemView[] | undefined
  partnerItems?: readonly HudTradeItemView[] | undefined
}

export interface MessageLogEntry {
  readonly kind?: string | undefined
  readonly speaker?: string | undefined
  readonly text: string
  readonly color?: number | undefined
  readonly font?: number | D2FontName | undefined
  readonly createdAtMs?: number | undefined
}

export type LeftDockPanelKind =
  | 'none'
  | 'char'
  | 'quest'
  | 'waypoint'
  | 'stash'
  | 'cube'
  | 'vendor'
  | 'merc'
  | 'hire'
  | 'party'
  | 'msg'
  | 'trade'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'
  | 'orifice'
  | 'barkscroll'
  | 'recipescroll'

export type WorldPanelType = LeftDockPanelKind

export type VendorButtonKind = 'blank' | 'buy' | 'sell' | 'repair' | 'repairAll' | 'close'
export type VendorTradeState = 'idle' | 'buy' | 'sell' | 'repair'

export type UseItemPanelKind = 'imbue' | 'add_sockets' | 'personalize' | 'orifice'

export type QuestTblLookup = (key: string) => string | undefined

export interface QuestDisplayText {
  readonly title: string
  readonly titleKey: string
  readonly body: string
  readonly status: 'completed' | 'active' | 'locked'
  readonly statusTag: string
  readonly rewardText: string
}

export interface WaypointEntry {
  readonly act: number
  readonly index: number
  readonly waypointId: number
  readonly levelId: number
  readonly levelNameKey: string
  readonly slug: string
  readonly nameEn: string
  readonly nameZh: string
  readonly unlocked: boolean
}

export type NpcMenuActionId =
  | 'talk'
  | 'talk_intro'
  | 'introduction'
  | 'talk_gossip'
  | 'gossip'
  | 'talk_quest'
  | `talk_quest:${number}`
  | 'talk_back'
  | 'trade'
  | 'trade_repair'
  | 'gamble'
  | 'identify'
  | 'hire'
  | 'resurrect'
  | 'travel_east'
  | 'travel_west'
  | 'travel_harrogath'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'
  | 'respec'
  | 'confirm_respec'
  | 'cancel'

export interface NpcMenuOption {
  readonly id: NpcMenuActionId
  readonly strIdx?: number
  readonly label: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface NpcTalkQuestTopic {
  readonly stringId: number
  readonly menu?: number | undefined
  readonly label?: string | undefined
  readonly labelZh?: string | undefined
  readonly labelEn?: string | undefined
  readonly text?: string | undefined
  readonly textZh?: string | undefined
  readonly textEn?: string | undefined
}

export interface NpcMenuContext {
  readonly hasUnidentifiedItems?: boolean | undefined
  readonly unidentifiedItemCount?: number | undefined
  readonly hasMerc?: boolean | undefined
  readonly hasDeadMercenary?: boolean | undefined
  readonly deadMercenaryReviveCost?: number | undefined
  readonly deadMercenaryName?: string | undefined
  readonly includeQuestRewards?: boolean | undefined
  readonly legacyTradeId?: boolean | undefined
  readonly playerLevel?: number | undefined
  readonly playerClass?: number | undefined
  readonly act?: number | undefined
  readonly suppressGreeting?: boolean | undefined
  readonly returnGreeting?: boolean | undefined
  readonly questFlags?: ArrayLike<number> | undefined
  readonly questMessages?: readonly NpcTalkQuestTopic[] | undefined
  readonly introPlayed?: boolean | undefined
  readonly canGoToAct?: CanGoToActPredicate | undefined
  /** Expansion game (S2C 0x01 GameFlags; D2Client `0x6fbc9854`). Gates Tyrael's Travel to Harrogath. */
  readonly expansion?: boolean | undefined
  /** Game difficulty (`0 = Normal, 1 = Nightmare, 2 = Hell`; D2Client `[0x6FBCC390]`). Gates Akara Respec fallback (`0x6FAF8F48`). */
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly respecAvailable?: boolean | undefined
  readonly npcScreenX?: number | undefined
  readonly npcScreenY?: number | undefined
  readonly onCancel?: (() => void) | undefined
}

export interface NpcDialogLayout {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly headerY: number
  readonly optionYs: readonly number[]
}

export interface NpcMenuState {
  /** Server unit id of the NPC (from `NpcInit`); `null` for menus opened without a server unit. */
  npcId: number | null
  npcUnitId?: number | undefined
  npcName: string
  x: number
  y: number
  dialogLines: readonly string[]
  talking: boolean
  // 'respec': Akara confirm submenu (D2Client.dll 0x6fafa2a0 -> 0x6faf9c80), kept across per-frame menu sync.
  submenu?: 'main' | 'talk' | 'respec' | undefined
  primaryOptions?: readonly NpcMenuOption[] | undefined
  questMessages?: readonly NpcTalkQuestTopic[] | undefined
  returnToSubmenu?: 'main' | 'talk' | 'respec' | undefined
  descriptor?: TownNpcServiceDescriptor | undefined
  options?: readonly NpcMenuOption[] | undefined
  hoveredOptionIdx?: number | null | undefined
  context?: NpcMenuContext | undefined
}

export interface NpcSpeechState {
  npcId: number
  npcUnitId?: number | undefined
  descriptor?: TownNpcServiceDescriptor | undefined
  title: string
  npcName: string
  text: string
  lines: readonly string[]
  topic: 'intro' | 'gossip' | 'quest'
  stringId?: number | undefined
  gossipIndex?: number | undefined
  scrollY?: number | undefined
  maxScrollY?: number | undefined
  lastScrollTimeMs?: number | undefined
  autoScroll?: boolean | undefined
  /** D2Client.dll 0x6FB2C11A / 0x6FB2C138: per-speech scroll rate word parsed from TBL line 0. */
  scrollRate?: number | undefined
  /** `D2Client.dll 0x6FB2D200`: standalone scroll mode (`0` = object scroll at y=12; `1` = quest-log replay at left-dock `(ox, oy+261)`). */
  standaloneMode?: 0 | 1 | undefined
  onClose?: (() => void) | undefined
}

export type NpcConfirmDialogType113c = 1 | 2 | 3 | 4 | 5

export interface NpcConfirmDialogState113c {
  readonly type: NpcConfirmDialogType113c
  readonly itemName?: string | undefined
  readonly cost?: number | undefined
  readonly anchorX?: number | undefined
  readonly anchorY?: number | undefined
  hoveredOption: 0 | 1 | null
  readonly onConfirm?: (() => void) | undefined
  readonly onCancel?: (() => void) | undefined
}

export interface NpcTransactionErrorModalState113c {
  readonly text: string
  readonly anchorX?: number | undefined
  readonly anchorY?: number | undefined
  readonly fromShop: boolean
  hoveredContinue: boolean
  readonly onDismiss?: (() => void) | undefined
}

export type HoveredPartyControl =
  | { readonly kind: 'close'; readonly centerX: number; readonly anchorY: number }
  | { readonly kind: 'leave'; readonly centerX: number; readonly anchorY: number }
  | {
      readonly kind: 'partyBtn' | 'hostile' | 'loot' | 'mute' | 'ignore' | 'name'
      readonly rowIndex: number
      readonly member: HudPartyMemberView
      readonly centerX: number
      readonly anchorY: number
    }

export type EscapeMenuRowIndex = 0 | 1 | 2
export type EscapeMenuAction = 'options' | 'saveAndExit' | 'returnToGame'

export interface MonsterTargetHudInfo {
  readonly unitId?: number | undefined
  readonly name: string
  readonly nameKey?: string | undefined
  /** Optional skin-overridden localized display name (bypasses .tbl string lookup). */
  readonly customDisplayName?: { readonly zh: string; readonly en: string } | undefined
  readonly hcIdx?: number | undefined
  readonly nameSeed?: number | undefined
  readonly hp: number
  readonly maxHp: number
  readonly rank?: 'normal' | 'champion' | 'unique' | 'superunique' | 'minion' | 'boss' | undefined
  readonly isBoss?: boolean | undefined
  readonly isUndead?: boolean | undefined
  readonly isDemon?: boolean | undefined
  readonly descStr?: string | undefined
  readonly descKey?: string | undefined
  readonly modifiers?: readonly string[] | undefined
  readonly resists?: {
    readonly physical?: number | undefined
    readonly magic?: number | undefined
    readonly fire?: number | undefined
    readonly lightning?: number | undefined
    readonly cold?: number | undefined
    readonly poison?: number | undefined
  } | undefined
  readonly resistances?: {
    readonly physical?: number | undefined
    readonly magic?: number | undefined
    readonly fire?: number | undefined
    readonly lightning?: number | undefined
    readonly cold?: number | undefined
    readonly poison?: number | undefined
  } | undefined
  /** `D2Client.dll 0x6FB70986`: `true` when hovering a dead monster corpse (`mode === 12`) outside town. */
  readonly isCorpse?: boolean | undefined
  /** Legacy compatibility fields */
  readonly affixes?: readonly string[] | undefined
  readonly subType?: string | undefined
}

export type EscapeMenuScreen = 'main' | 'options' | 'sound' | 'video' | 'automap' | 'controls'
export type AutomapOptionsRowId =
  | 'automapSize'
  | 'automapFade'
  | 'automapCenter'
  | 'automapParty'
  | 'automapNames'
  | 'previousMenu'
export type NpcSpeechMode = 'audioAndText' | 'audioOnly' | 'textOnly'
export type AutomapSizeMode = 'full' | 'mini'
export type AutomapFadeMode = 'no' | 'center' | 'yes'
export type ControlsButtonId = 'default' | 'accept' | 'cancel'

export interface EscapeMenuSettingsSnapshot {
  readonly masterVolume: number
  readonly musicVolume?: number | undefined
  readonly soundMode?: 0 | 1 | 2 | undefined
  readonly positionalBias?: number | undefined
  readonly npcSpeech?: NpcSpeechMode | undefined
  readonly optionsMusic?: boolean | undefined
  readonly audioMuted: boolean
  readonly viewport: ViewportResolution
  readonly worldRenderFps: 0 | 30 | 60
  readonly gamma?: number | undefined
  readonly contrast?: number | undefined
  readonly keyBindings: KeyBindingsConfig
  readonly fullscreenActive: boolean
  readonly fullscreenSupported: boolean
  readonly automapSize?: AutomapSizeMode
  readonly automapFade?: AutomapFadeMode
  readonly automapCenter?: boolean
  readonly automapParty?: boolean
  readonly automapNames?: boolean
}

export interface EscapeMenuSettingsPatch {
  readonly masterVolume?: number
  readonly musicVolume?: number
  readonly soundMode?: 0 | 1 | 2
  readonly positionalBias?: number
  readonly npcSpeech?: NpcSpeechMode
  readonly optionsMusic?: boolean
  readonly audioMuted?: boolean
  readonly viewport?: ViewportResolution
  readonly worldRenderFps?: 0 | 30 | 60
  readonly gamma?: number
  readonly contrast?: number
  readonly keyBindings?: KeyBindingsConfig
  readonly automapSize?: AutomapSizeMode
  readonly automapFade?: AutomapFadeMode
  readonly automapCenter?: boolean
  readonly automapParty?: boolean
  readonly automapNames?: boolean
}

export interface EscapeMenuFallbackSettings {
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
  worldRenderFps: 0 | 30 | 60
  gamma?: number | undefined
  contrast?: number | undefined
  keyBindings: KeyBindingsConfig
  fullscreenActive: boolean
  fullscreenSupported: boolean
}

export interface ActiveLeftPanelInventoryLike {
  cursorItem: UiInventoryItem | null
  autoPlaceInGrid?(item: UiInventoryItem): boolean
}

export interface ActiveLeftPanelCallbacks {
  onClose?: (() => void) | undefined
  onMercItem?: ((slot: number) => void) | undefined
  onHireMerc?: ((npcId: number, mercId: number) => void) | undefined
  onPartyAction?: ((action: number, targetPlayerId: number) => void) | undefined
  onSetHostile?: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | undefined
  onSquelchToggle?: ((targetPlayerId: number, squelched: boolean) => void) | undefined
  onIgnoreToggle?: ((targetPlayerId: number, ignored: boolean) => void) | undefined
  onClearMessages?: (() => void) | undefined
  onClickButton?: ((buttonId: number, complement?: number) => void) | undefined
  onOpenTradeGoldDialog?: (() => void) | undefined
  onTradeGridClick?:
    | ((col: number, row: number, hitItem?: UiInventoryItem | null, isRightClick?: boolean) => void)
    | undefined
  onConfirmQuestReward?: ((itemId: number, npcId?: number) => void) | undefined
  onIneligibleItem?: (() => void) | undefined
  inventory?: ActiveLeftPanelInventoryLike | undefined
}

export interface LeftDockClickCallbacks {
  onClose?: () => void
  onWaypointTeleport?:
    | ((act: number, slug: string, levelId: number) => void)
    | ((levelId: number) => void)
  onOpenCube?: () => void
  onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
  inventory?: InventoryPanel
  isShiftClick?: boolean
  isRightClick?: boolean
  onTransmute?: () => void
  onContainerGridClick?: (
    container: 'stash' | 'cube',
    col: number,
    row: number,
    hitItem: UiInventoryItem | null,
    isRightClick: boolean,
  ) => void
  onQuickTransferToInventory?: (
    item: UiInventoryItem,
    targetCol: number,
    targetRow: number,
  ) => void
  onStashGoldButton?: () => void
  onStashDepositAll?: () => void
  onVendorBuy?: (item: UiInventoryItem, shiftFill: boolean) => void
  onVendorSell?: (item: UiInventoryItem) => void
  onVendorRepairAll?: () => void
  onPlayUiSound?: (soundId: number) => void
  onMercItem?: ((slot: number) => void) | undefined
  onPartyAction?: (action: number, targetPlayerId: number) => void
  onSetHostile?: (targetPlayerId: number, hostile: boolean, button?: number) => void
  viewportWidth?: number | undefined
  viewportHeight?: number | undefined
  viewportAnchorX?: number | undefined
  viewportAnchorY?: number | undefined
}

export interface LeftDockDrawAssets {
  borderLeftImg: HTMLImageElement | null
  questBgImg: HTMLImageElement | null
  waypointBgImg: HTMLImageElement | null
  stashBgImg: HTMLImageElement | null
  cubeBgImg: HTMLImageElement | null
  vendorBgImg: HTMLImageElement | null
  vendorTabsImg?: HTMLImageElement | null
  buySellBtnImg: HTMLImageElement | null
  goldCoinBtnImg?: HTMLImageElement | null
  miniConvertImg?: HTMLImageElement | null
  questsAtlasImg?: HTMLImageElement | null
  questSocketsImg?: HTMLImageElement | null
  questLastImg?: HTMLImageElement | null
  scroinBgImg?: HTMLImageElement | null
  scroinRunesImg?: HTMLImageElement | null
  scroinGlowImg?: HTMLImageElement | null
  horadricBgImg?: HTMLImageElement | null
  upgradeBgImg?: HTMLImageElement | null
  invpsImg?: HTMLImageElement | null
  recipeScrollBgImg?: HTMLImageElement | null
  mercBgImg?: HTMLImageElement | null
  invArmorImg?: HTMLImageElement | null
  invHelmGloveImg?: HTMLImageElement | null
  invWeaponsImg?: HTMLImageElement | null
  partyBgImg?: HTMLImageElement | null
  partyButtonsImg?: HTMLImageElement | null
  partyBoxesImg?: HTMLImageElement | null
  partyBarImg?: HTMLImageElement | null
  nowMs?: number
  itemsAtlasImg?: HTMLImageElement | null
  waypointTabsImg?: HTMLImageElement | null
  waypointTabsClassicImg?: HTMLImageElement | null
  waypointIconsImg?: HTMLImageElement | null
  questTabsImg?: HTMLImageElement | null
  questTabsClassicImg?: HTMLImageElement | null
  inventory?: InventoryPanel | null
}

export interface RenderActiveLeftPanelAssets {
  borderLeftImg?: HTMLImageElement | null | undefined
  boxPiecesImg?: HTMLImageElement | null | undefined
  focus16Img?: HTMLImageElement | null | undefined
  textSlidImg?: HTMLImageElement | null | undefined
  horadricBgImg?: HTMLImageElement | null | undefined
  upgradeBgImg?: HTMLImageElement | null | undefined
  buySellBtnImg?: HTMLImageElement | null | undefined
  mercBgImg?: HTMLImageElement | null | undefined
  invArmorImg?: HTMLImageElement | null | undefined
  invHelmGloveImg?: HTMLImageElement | null | undefined
  invWeaponsImg?: HTMLImageElement | null | undefined
  tradeBgImg?: HTMLImageElement | null | undefined
  tradeBtnImg?: HTMLImageElement | null | undefined
  goldCoinBtnImg?: HTMLImageElement | null | undefined
  partyBgImg?: HTMLImageElement | null | undefined
  partyButtonsImg?: HTMLImageElement | null | undefined
  partyBoxesImg?: HTMLImageElement | null | undefined
  partyBarImg?: HTMLImageElement | null | undefined
  itemsAtlasImg?: HTMLImageElement | null | undefined
  inventory?: InventoryPanel | null | undefined
}

export interface PendingTradeModalLayout {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly ok: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly cancel: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly waitCancel: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
}

/**
 * Strictly typed contract implemented directly by `WorldPanelsHud` and consumed by
 * `src/client/ui/panels/*.ts` without importing `world-panels.ts`.
 */
export interface WorldPanelsContext {
  lang: TblLang
  language: 'zh' | 'en'
  viewportWidth: number
  viewportHeight: number
  defaultFont: D2FontRenderer
  font: D2FontRenderer | null
  npcScreenPositions: Map<number, { x: number; y: number }>
  resolveNpcScreenPosition: ((npcId: number) => { x: number; y: number } | null) | null
  _activePanel: WorldPanelType
  activePanel: WorldPanelType
  isDead: boolean
  isHardcore?: boolean | undefined
  gameHardcore?: boolean | undefined
  canGoToAct?: CanGoToActPredicate | undefined
  cursorItem?: UiInventoryItem | null | undefined
  mercEquipped?: HudMercEquipmentView | null | undefined
  merc: HudMercView | null
  hireList: readonly HudHireCandidateView[]
  mercHireList: readonly HudHireCandidateView[]
  hireScrollOffset: number
  hireSelectedIndex: number
  hireHoveredIndex: number | null
  replaceMercConfirmOpen: boolean
  replaceMercConfirmAnchor: { x: number; y: number } | null
  pendingHireCandidate: HudHireCandidateView | null
  hireConfirmHoveredOption: 0 | 1 | null
  npcConfirmDialog: NpcConfirmDialogState113c | null
  npcTransactionErrorModal: NpcTransactionErrorModalState113c | null
  hirelingTipPending: boolean
  playerGold: number
  hasDeadMercenary: boolean
  deadMercenaryReviveCost: number
  partyMembers: HudPartyMemberView[]
  messageLogEntries: readonly MessageLogEntry[]
  messageLogScrollOffset: number
  messageLogCloseHovered: boolean
  messageLogPressedArrow: 'up' | 'down' | null
  messageLogRepeatCounter: number
  messageLogSelectedIndex: number
  messageLogSelectable: boolean
  messageLogDefaultFont: D2FontName
  messageLogEntrySpacing: number
  localPlayerId: number
  localPlayerName: string
  localPlayerClass: number | string
  localPlayerLevel: number
  localPartyId: number
  arenaFlags: number
  hoveredPartyControl: HoveredPartyControl | null
  pressedPartyButton: {
    kind: 'leave' | 'partyBtn' | 'hostile' | 'loot' | 'mute' | 'ignore'
    rowIndex?: number
  } | null
  trade: HudTradeView | null
  questRewardItem: UiInventoryItem | null
  activeNpcId: number | null
  hoveredMonster: MonsterTargetHudInfo | null

  onQuestMessage: ((npcId: number, messageId: number) => void) | null
  onPlayNpcMessage: ((classId: number, npcId: number) => void) | null
  onNpcEntityAction: ((action: number, npcId: number, complement?: number) => void) | null
  onHireMerc: ((npcId: number, mercId: number) => void) | null
  onResurrectMerc: ((npcId: number) => void) | null
  onMercItem: ((slot: number) => void) | null
  onPartyAction: ((action: number, targetPlayerId: number) => void) | null
  onHostile: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null
  onSetHostile: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null
  onSquelchToggle: ((targetPlayerId: number, squelched: boolean) => void) | null
  onIgnoreToggle: ((targetPlayerId: number, ignored: boolean) => void) | null
  onClearMessages: (() => void) | null
  onClickButton: ((buttonId: number, complement?: number) => void) | null
  onConfirmQuestReward: ((itemId: number, npcId?: number) => void) | null
  onResurrect?: (() => void) | null | undefined
  onCloseNpc?: (() => void) | null | undefined
  onTradeAction?: ((action: number) => void) | null | undefined

  itemAcceptWaiting: boolean
  isInTown: boolean
  partySelfLevel: number | undefined
  itemAcceptClickStampMs: number
  onMercEquipSlotClick: ((slot: number) => void) | null
  onHireMercClick: ((npcId: number, mercId: number) => void) | null
  onPartyActionClick: ((action: number, targetPlayerId: number) => void) | null
  onHostileToggleClick: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | null
  onTradeButtonClick: ((buttonId: number, complement?: number) => void) | null
  onTradeGridClick:
    | ((col: number, row: number, hitItem?: UiInventoryItem | null, isRightClick?: boolean) => void)
    | null
  onConfirmQuestRewardClick: ((itemId: number, npcId?: number) => void) | null
  onIneligibleArtisanItem: (() => void) | null
  onCloseActivePanel: (() => void) | null
  onNpcMenuAction: ((actionId: NpcMenuActionId, npcId: number, descriptor: TownNpcServiceDescriptor) => void) | null
  onNpcCancel: ((npcId: number) => void) | null
  onIdentifyAll: ((npcId: number, descriptor?: TownNpcServiceDescriptor) => void) | null
  onCloseNpcPanel: (() => void) | null
  onCloseNpcSpeech: (() => void) | null
  onPlayNpcSpeech: ((soundId: number) => void) | null

  _npcMenu: NpcMenuState | null
  npcMenu: NpcMenuState | null
  _hireOriginNpc: {
    descriptor: TownNpcServiceDescriptor
    x: number
    y: number
    npcId: number
    context?: NpcMenuContext | undefined
  } | null
  _npcSpeech: NpcSpeechState | null
  npcSpeech: NpcSpeechState | null
  _speechOpenedDuringAction: boolean
  _npcGossipCursor: Map<number, number>

  selectedActTab: number
  selectedQuestIdx: number
  showWeaponDamageFormula: boolean
  showRuneNumbers: boolean
  showItemStatRanges: boolean
  onDefaultClose: (() => void) | null
  onDefaultWaypointTeleport: ((act: number, slug: string, levelId: number) => void) | null
  onReplayQuestSpeech: ((speechKey: string) => void) | null
  onQuestActTabSelected: ((act0: number) => number) | null
  onQuestSlotSelected: ((act0: number, slot: number) => void) | null
  onFlushQuestAnimations: ((act0: number) => void) | null
  onQuestAnimationAck: ((fidx: number) => void) | null
  onPlayUiSound: ((soundId: number) => void) | null
  hoveredQuestButton: 'speech' | 'close' | null
  pressedQuestButton: 'speech' | 'close' | null
  pressedQuestSlot: number | null
  questSpeaking: boolean
  readonly questAnimFrames: Int32Array
  readonly questAnimLastTickMs: Float64Array
  readonly questDisplayStates: Map<string, 0 | 1 | 2 | 3>

  pendingCloseRelease: {
    space: 'dock' | 'viewport'
    contains: (x: number, y: number) => boolean
    fire: () => void
  } | null
  pressedCloseKind: string | null
  pressedStashGoldButton: boolean
  vendorDefaultTabLockUntilMs: number
  vendorTabRefreshPending: boolean

  stashGold: number
  stashDepositAllEnabled: boolean
  showItemLevel: boolean
  showMonsterResists: boolean
  upgradeVerdictFor: (item: UiInventoryItem) => UpgradeVerdict | null
  cubeTransmuteCount: number
  escapeMenuOpen: boolean
  escapeMenuSelectedIndex: EscapeMenuRowIndex
  escapeMenuScreen: EscapeMenuScreen
  optionsSubmenuSelectedIndex: number
  soundDraggingSlider: boolean
  soundDraggingRowId: 'soundVolume' | 'musicVolume' | 'gamma' | 'contrast'
  controlsScrollOffset: number
  controlsSelectedRow: number
  controlsSelectedCol: 'primary' | 'secondary'
  controlsAwaitingBinding: boolean
  controlsDraftBindings: KeyBindingsConfig | null
  controlsPressedButtonId: ControlsButtonId | null
  mediumButtonBlankMeta?: { frameW: number; frameH: number; frames: number } | undefined
  escapeMenuFallbackSettings: EscapeMenuFallbackSettings
  getEscapeMenuSettings: (() => Partial<EscapeMenuSettingsSnapshot>) | null
  onUpdateEscapeMenuSettings: ((patch: EscapeMenuSettingsPatch) => void) | null
  onToggleEscapeMenuFullscreen: (() => void) | null
  onAutomapOptionChanged: ((rowId: AutomapOptionsRowId) => void) | null
  lastTooltipRect: { bx: number; by: number; boxW: number; boxH: number } | null

  activeVendorDescriptor: TownNpcServiceDescriptor | null
  vendorMode: 'trade' | 'gamble'
  activeVendorTab: VendorTabId
  vendorNpcId: number | null
  vendorRepairAllCost: number | null
  vendorCharLevel: number
  vendorPlayerStats: PlayerItemRequirementContext
  vendorTradeState: VendorTradeState
  repairCursorMode: boolean
  hoveredVendorButtonSlot: 0 | 1 | 2 | 3 | null
  pressedMomentarySlot: 0 | 1 | 2 | 3 | null
  hoveredCubeButton: 'transmute' | 'close' | null
  pressedCubeButton: 'transmute' | 'close' | null
  activePlayerInventory: InventoryPanel | null
  vendorStatusMsg: { text: string; color: D2ColorCode; untilMs: number } | null
  hoveredVendorItem: { item: UiInventoryItem; x: number; y: number; col: number; row: number } | null
  vendorTabPlacements: Record<VendorTabId, GridPlacement[]>
  gamblePlacements: GridPlacement[]
  playerContextSeq: number

  barkscrollDeciphered: boolean
  cairnStoneOrder: readonly [number, number, number, number, number] | null
  barkscrollAnimFrame: number
  barkscrollLastTickMs: number | null
  barkscrollSoundPlayedMask: number
  recipeScrollText: string | null
  recipeScrollColor: number

  questStatuses: Map<string, 'completed' | 'active' | 'locked'>
  tombOffset: number | null
  hasServerQuestState: boolean
  serverQuestFlags: number[]
  uninterruptableState: boolean
  lastValidStashFootprint: unknown
  lastValidCubeFootprint: unknown
  lastValidTradeFootprint: unknown
  serverGameQuestFlags: number[]
  serverQuestStatusBytes: number[]
  denMonstersRemaining: number
  questBarbsRemaining: number
  questTblLookup?: QuestTblLookup | undefined
  questStringTableChain?: { get(key: string): string | undefined } | null | undefined

  stashItems: GridPlacement[]
  hoveredStashItem: { item: UiInventoryItem; x: number; y: number } | null
  cubeItems: GridPlacement[]
  hoveredCubeItem: { item: UiInventoryItem; x: number; y: number } | null
  hoveredMercItem: { item: UiInventoryItem; x: number; y: number } | null
  hoveredMercBodyLoc: 1 | 3 | 4 | 5 | null
  lastMouse: { x: number; y: number } | null
  gameExpansion: boolean
  hoveredTradeItem: { item: UiInventoryItem; x: number; y: number } | null
  hoveredTradeButton: 'partnerAccept' | 'selfAccept' | 'cancel' | 'gold' | null
  pressedTradeButton: 'selfAccept' | 'cancel' | 'gold' | null
  hoveredStashButton: 'gold' | 'close' | null
  hoveredWaypointClose: boolean
  hoveredMercClose: boolean
  hoveredQuestRewardItem: { item: UiInventoryItem; x: number; y: number } | null
  hoveredWaypointIdx: number | null
  pressedWaypointIdx: number | null
  pendingWaypointRelease: {
    contains: (x: number, y: number) => boolean
    fire: () => void
  } | null
  currentWaypointId: number | null
  currentLevelId: number | null
  waypointUnlockedOverrides: Map<number, boolean>
  hoveredUseItemButton: 0 | 1 | null
  pressedUseItemButton: 0 | 1 | null

  scrollMessageLog(deltaLines: number): void
  openNpcConfirmDialog(opts: {
    readonly type: NpcConfirmDialogType113c
    readonly itemName?: string | undefined
    readonly cost?: number | undefined
    readonly anchorX?: number | undefined
    readonly anchorY?: number | undefined
    readonly onConfirm?: (() => void) | undefined
    readonly onCancel?: (() => void) | undefined
  }): void
  dismissNpcConfirmDialogs(): void
  latchCloseButton(
    kind: string,
    space: 'dock' | 'viewport',
    contains: (x: number, y: number) => boolean,
    fire: () => void,
  ): boolean
  cancelCloseButton(): void
  resetQuestAnimTimers(): void
  isQuestActTabVisible113c(act1Based: number): boolean
  clampQuestActTab113c(act1Based: number): number
  getQuestDisplayState(quest: QuestEntry): 0 | 1 | 2 | 3
  visibleActTabCount(): number
  getEffectivePlayerContext(): PlayerItemRequirementContext
  hitTestCubeButton(logicalX: number, logicalY: number): 'transmute' | 'close' | null
  isVendorTabPresent(tabId: VendorTabId): boolean
  selectVendorTab(
    requestedTab: VendorTabId,
    options?: { readonly nowMs?: number | undefined; readonly ignoreLock?: boolean | undefined },
  ): void
  pollVendorTabLockExpiry(nowMs: number): void
  hitTestVendorButtonSlot(logicalX: number, logicalY: number): 0 | 1 | 2 | 3 | null
  getVendorButtonFrame(slot: 0 | 1 | 2 | 3, layout?: readonly VendorButtonKind[]): number
  buildNpcMenuOptions(descriptor: TownNpcServiceDescriptor, context?: NpcMenuContext): readonly NpcMenuOption[]
  buildNpcTalkSubmenuOptions(
    descriptor: TownNpcServiceDescriptor,
    context?: NpcMenuContext,
  ): readonly NpcMenuOption[]
  openNpcSpeech(
    descriptor: TownNpcServiceDescriptor,
    textOverride?: string,
    topic?: 'intro' | 'gossip' | 'quest',
    stringId?: number,
    onClose?: () => void,
  ): void
  closeNpcSpeech(): void
  openNpcMenu(
    arg0: number | TownNpcServiceDescriptor,
    arg1?: TownNpcServiceDescriptor | number,
    arg2?: number | NpcMenuContext | readonly NpcTalkQuestTopic[],
    arg3?: number | null,
    arg4?: NpcMenuContext | readonly NpcTalkQuestTopic[],
  ): void
  clickNpcMenuOption(optionId: string, context?: NpcMenuContext): boolean
  drawItemSprite(
    ctx: CanvasRenderingContext2D,
    item: UiInventoryItem,
    x: number,
    y: number,
    w: number,
    h: number,
    atlas?: HTMLImageElement | null,
    isHovered?: boolean,
  ): void
  requireRepairAllCost(): number
  getActiveVendorPlacements(): GridPlacement[]
  getQuestStatus(quest: QuestEntry): 'completed' | 'active' | 'locked'
  lookupQuestString(key: string, lang?: TblLang): string | undefined
  resolveCanonicalQuestStateText(key: string, lang?: TblLang): string
  resolveRawQuestStatePrefix(key: string, lang?: TblLang): string
  getQuestSpeechKey(quest: QuestEntry): string | null
  getQuestDisplayText(quest: QuestEntry, lang?: TblLang): QuestDisplayText
  assertValidUiImage(img: HTMLImageElement | null | undefined, label: string): HTMLImageElement
  getQuestsAtlasImage(): HTMLImageElement
  getBoxPiecesImage(): HTMLImageElement
  getTextSlidImage(): HTMLImageElement
  getMiniConvertImage(): HTMLImageElement
  getWaypointIconsImage(): HTMLImageElement
  getItemsAtlasImage(): HTMLImageElement
  getQuestTabsImage(): HTMLImageElement
  getClassicQuestTabsImage(): HTMLImageElement | null
  getQuestSocketsImage(): HTMLImageElement
  getQuestLastImage(): HTMLImageElement
  getScroinBgImage(): HTMLImageElement
  getScroinRunesImage(): HTMLImageElement
  getScroinGlowImage(): HTMLImageElement
  getHoradricBgImage(): HTMLImageElement
  getUpgradeBgImage(): HTMLImageElement
  getInvpsImage(): HTMLImageElement
  getRecipeScrollBgImage(): HTMLImageElement
  getWaypointTabsImage(): HTMLImageElement
  getClassicWaypointTabsImage(): HTMLImageElement | null
  getMercBgImage(): HTMLImageElement
  getInvArmorImage(): HTMLImageElement
  getInvHelmGloveImage(): HTMLImageElement
  getInvWeaponsImage(): HTMLImageElement
  getBuySellBtnImage(): HTMLImageElement
  getTradeBgImage(): HTMLImageElement
  getGoldCoinBtnImage(): HTMLImageElement
  getPartyBgImage(): HTMLImageElement
  getPartyButtonsImage(): HTMLImageElement
  getPartyBoxesImage(): HTMLImageElement
  getPartyBarImage(): HTMLImageElement
  isWaypointUnlocked(wpOrId: WaypointEntry | number): boolean
  isCurrentWaypoint(wp: WaypointEntry): boolean
  getStashOverlaps(col: number, row: number, w: number, h: number): GridPlacement[]
  canPlaceInStash(col: number, row: number, w: number, h: number): boolean
  autoPlaceInStash(rawItem: UiInventoryItem | Item): boolean
  clickStashCell(
    col: number,
    row: number,
    rawCursorItem: UiInventoryItem | Item | null,
  ): { handled: boolean; newCursorItem: UiInventoryItem | null; cursorItem: UiInventoryItem | null }
  quickTransferToStash(rawItem: UiInventoryItem | Item, fromInventory: InventoryPanel): boolean
  quickTransferFromStash(rawItem: UiInventoryItem | Item, toInventory: InventoryPanel): boolean
  getCubeOverlaps(col: number, row: number, w: number, h: number): GridPlacement[]
  canPlaceInCube(col: number, row: number, w: number, h: number): boolean
  autoPlaceInCube(item: UiInventoryItem): boolean
  clickCubeCell(
    col: number,
    row: number,
    cursorItem: UiInventoryItem | null,
  ): { handled: boolean; newCursorItem: UiInventoryItem | null }
  transmuteCube(): CubeTransmuteResult
  quickTransferToCube(item: UiInventoryItem, fromInventory: InventoryPanel): boolean
  quickTransferFromCube(item: UiInventoryItem, toInventory: InventoryPanel): boolean
  getNpcMenuLayout(
    font?: Pick<D2FontRenderer, 'measureText'> | null,
    viewportWidth?: number,
    viewportHeight?: number,
  ): NpcDialogLayout | null
  handleHireMercMove(logicalX: number, logicalY: number, screenWidth?: number, screenHeight?: number): void
  handleHireMercClick(
    logicalX: number,
    logicalY: number,
    callbacks?: {
      onClose?: (() => void) | undefined
      onHireMerc?: ((npcId: number, mercId: number) => void) | undefined
    },
    screenWidth?: number,
    screenHeight?: number,
  ): boolean
  assertHireDialogFont(font?: D2FontRenderer | null): D2FontRenderer
  drawHireMercDialog(
    ctx: CanvasRenderingContext2D,
    font?: D2FontRenderer | null,
    assets?: {
      boxPiecesImg?: HTMLImageElement | null | undefined
      focus16Img?: HTMLImageElement | null | undefined
      textSlidImg?: HTMLImageElement | null | undefined
    },
    screenWidth?: number,
    screenHeight?: number,
  ): void
  drawHireScrollbar(
    ctx: CanvasRenderingContext2D,
    sliderX: number,
    sliderY: number,
    scrollOffset: number,
    maxScroll: number,
    textSlidImg: HTMLImageElement | null | undefined,
  ): void
  drawHireConfirmDialog(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer | null | undefined,
    boxPiecesImg: HTMLImageElement | null | undefined,
    screenWidth?: number,
    screenHeight?: number,
  ): void
  drawActTabs(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    font: D2FontRenderer,
    tabsImg?: HTMLImageElement | null,
    classicTabsImg?: HTMLImageElement | null,
  ): void
  drawWrappedText(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    text: string,
    x: number,
    y: number,
    maxW: number,
    lineH: number,
    maxLines?: number,
    fontName?: D2FontName,
    color?: D2ColorCode,
  ): void
  resolvePartyActionCode(
    member:
      | {
          readonly relationship?: number | string | undefined
          readonly partyState?: number | string | undefined
          readonly partyId?: number | undefined
        }
      | null
      | undefined,
  ): 0x06 | 0x07 | 0x08 | 0x09
  getPendingTradeModalLayout(screenWidth?: number, screenHeight?: number): PendingTradeModalLayout
  handlePendingTradeModalClick(
    mx: number,
    my: number,
    onClickButton?: ((buttonId: number, complement?: number) => void) | null,
    screenWidth?: number,
    screenHeight?: number,
  ): boolean
  handleActiveLeftPanelClick(
    arg1: string | number,
    arg2: number,
    arg3?: number | ActiveLeftPanelCallbacks,
    isRightClick?: boolean,
    isShiftClick?: boolean,
    callbacksArg?: ActiveLeftPanelCallbacks,
    screenWidth?: number,
    screenHeight?: number,
  ): boolean
  isMemberInLocalParty(member: HudPartyMemberView | null | undefined): boolean
  isMemberInAnyParty(member: HudPartyMemberView | null | undefined): boolean
  isLocalPlayerInParty(): boolean
  getOrderedPartyRoster(): Array<{ member: HudPartyMemberView; groupKey: string }>
  hitTestPartyControl(mx: number, my: number, ox: number, oy: number): HoveredPartyControl | null
  resolvePartyHoverTooltipLines(ctrl: HoveredPartyControl): string[]
  handlePartyPanelClick(
    mx: number,
    my: number,
    ox: number,
    oy: number,
    callbacks?: {
      onClose?: (() => void) | undefined
      onPartyAction?: ((action: number, targetPlayerId: number) => void) | undefined
      onSetHostile?: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | undefined
      onSquelchToggle?: ((targetPlayerId: number, squelched: boolean) => void) | undefined
      onIgnoreToggle?: ((targetPlayerId: number, ignored: boolean) => void) | undefined
      inventory?: { cursorItem: UiInventoryItem | null } | undefined
    },
  ): boolean
  drawPartyPanel(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    fontRenderer?: D2FontRenderer | null,
    assets?: {
      partyBgImg?: HTMLImageElement | null | undefined
      partyButtonsImg?: HTMLImageElement | null | undefined
      partyBoxesImg?: HTMLImageElement | null | undefined
      partyBarImg?: HTMLImageElement | null | undefined
      buySellBtnImg?: HTMLImageElement | null | undefined
    },
  ): void
  drawMercenaryPanel(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    fontRenderer?: D2FontRenderer | null,
    assets?: {
      mercBgImg?: HTMLImageElement | null | undefined
      invArmorImg?: HTMLImageElement | null | undefined
      invHelmGloveImg?: HTMLImageElement | null | undefined
      invWeaponsImg?: HTMLImageElement | null | undefined
      buySellBtnImg?: HTMLImageElement | null | undefined
      itemsAtlasImg?: HTMLImageElement | null | undefined
      inventory?: InventoryPanel | null | undefined
    },
  ): void
  drawUseItemPanel(
    ctx: CanvasRenderingContext2D,
    panel: UseItemPanelKind,
    fontRenderer: D2FontRenderer | null | undefined,
    assets:
      | {
          horadricBgImg?: HTMLImageElement | null | undefined
          upgradeBgImg?: HTMLImageElement | null | undefined
          buySellBtnImg?: HTMLImageElement | null | undefined
          itemsAtlasImg?: HTMLImageElement | null | undefined
        }
      | undefined,
  ): void
  renderActiveLeftPanel(
    ctx: CanvasRenderingContext2D,
    panelOverride?: WorldPanelType,
    fontRenderer?: D2FontRenderer | null,
    assets?: RenderActiveLeftPanelAssets,
    screenWidth?: number,
    screenHeight?: number,
  ): void
  drawPendingTradeModal(
    ctx: CanvasRenderingContext2D,
    fontRenderer?: D2FontRenderer | null,
    boxPiecesOverride?: HTMLImageElement | null,
    screenWidth?: number,
    screenHeight?: number,
  ): void
  drawTradePanel(
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    fontRenderer?: D2FontRenderer | null,
    assets?: {
      borderLeftImg?: HTMLImageElement | null | undefined
      boxPiecesImg?: HTMLImageElement | null | undefined
      tradeBgImg?: HTMLImageElement | null | undefined
      tradeBtnImg?: HTMLImageElement | null | undefined
      buySellBtnImg?: HTMLImageElement | null | undefined
      goldCoinBtnImg?: HTMLImageElement | null | undefined
      itemsAtlasImg?: HTMLImageElement | null | undefined
      inventory?: InventoryPanel | null | undefined
    },
    screenWidth?: number,
    screenHeight?: number,
  ): void
}
