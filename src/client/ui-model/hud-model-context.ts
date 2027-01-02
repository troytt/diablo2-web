/**
 * Strictly typed internal context contract shared between `HudModel` (`./hud-model.ts`)
 * and its companion modules (`./hud-world-sync.ts`, `./hud-command-actions.ts`, `./hud-item-adapter.ts`).
 *
 * Leaf module: never imports `hud-model.ts`, `hud-world-sync.ts`, `hud-command-actions.ts`,
 * or `hud-item-adapter.ts` (even via `import type`), and emits zero runtime code.
 * `HudModel implements HudModelContext` directly so `this` is passed with zero allocation overhead.
 */

import type { LocalMovementPredictor } from '../../common/path/movement-predictor.ts'
import type { PlayerClassToken } from '../../common/units/char-appearance.ts'
import type {
  CharacterSkinMinionSpec,
  CharacterSkinRuntimeConfig,
} from '../../common/units/character-skin.ts'
import type { HirelingCandidateDesc } from '../../common/units/hireling-table.ts'
import type { TownNpcServiceDescriptor } from '../../common/units/npc-table.ts'
import type {
  CharClassId,
  ClientCommand,
  Hand,
  ItemData,
  ItemStat,
} from '../../netproto/index.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import type { MinionPortraitDrawable } from '../render/character-skin-cache.ts'
import type { SkillHotkeysHud } from '../ui/hotkeys.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { GridPlacement, UiInventoryItem } from '../ui/inventory.ts'
import type { NpcSpeechState } from '../ui/panels/npc-dialog-menu.ts'
import type { WorldPanelsHud } from '../ui/world-panels.ts'
import type { HudMercView as WorldPanelsHudMercView } from '../ui/world-panels-context.ts'
import type { ClientUnit } from '../world/client-unit.ts'
import type { ClientWorld } from '../world/client-world.ts'
import type { SelfPlayerState } from '../world/self.ts'
import type { StatList } from '../world/stat-list.ts'
import type {
  MercenaryState,
  NpcInteractionState,
  NpcInteractionWindow,
  PartyMemberState,
  TradeSessionState,
} from '../world/world-skill-state-tables.ts'
import type { VendorPriceContext, VendorPriceFn, VendorRepairAllFn } from './vendor-price.ts'

/** Narrow read-only character/minion skin lookup injected from `session/`. */
export interface HudSkinServiceLike {
  getConfig(): CharacterSkinRuntimeConfig
  getSelectedSkinId(classToken: PlayerClassToken): string | null
  getSelectedMinionSpec(classToken: PlayerClassToken, minionKey: string): CharacterSkinMinionSpec | null
  getMinionPortraitImage(classToken: PlayerClassToken, minionKey: string): MinionPortraitDrawable | null
}

/** Pending `Shift+Click` batched `AddSkillPoint (0x3B)` allocation state. */
export interface PendingSkillBatch {
  skillId: number
  remaining: number
  lastSentAtMs: number
  nextSendAtMs: number
}

/** Pending per-column belt-use deduplication entry (`D2Client.dll 0x6FB31D04`, 12 frames = 480 ms). */
export interface PendingBeltUseEntry113c {
  readonly itemId: number
  readonly expiresAtMs: number
}

/** Cached `ItemData` -> `UiInventoryItem` conversion entry for O(1) identity/scalar fast-path hits. */
export interface UiItemCacheEntry {
  sig: string
  ui: UiInventoryItem
  rawRef: ItemData
  statsRef: readonly ItemStat[] | undefined
  statsLen: number
  socketChildrenRef: readonly ItemData[] | undefined
  socketChildrenLen: number
  playerLevel: number
  equippedSig: string
  curDurability: number | undefined
  maxDurability: number | undefined
  quantity: number | undefined
  identified: boolean | undefined
  rawFlags: number | undefined
  gridX: number | undefined
  gridY: number | undefined
  bodyLoc: number | undefined
}

/** Options accepted by `HudModel.toUiItem` and `convertWorldItemToUiItem`. */
export interface ConvertWorldItemOptions {
  readonly unitLevel?: number | undefined
  readonly equippedItems?: readonly ItemData[] | undefined
  readonly equippedSig?: string | undefined
}

/** Resolved active player equipment slice and deterministic signature for set-bonus tooltips. */
export interface HudEquippedContext {
  readonly equippedItems: readonly ItemData[]
  readonly equippedSig: string
}

/** Minimal context slice required by `convertWorldItemToUiItem` (satisfied by `HudModelContext`). */
export interface HudItemAdapterContext {
  readonly world: {
    readonly self: {
      readonly level: number
      readonly stats: { readonly get: (id: number) => number | undefined }
    }
    readonly containers: {
      readonly sockets: ReadonlyMap<number, readonly ItemData[]>
    }
  }
  readonly uiItemCacheById: Map<string | number, UiItemCacheEntry>
  readonly uiItemCacheByRef: {
    get(key: ItemData): UiItemCacheEntry | undefined
    set(key: ItemData, value: UiItemCacheEntry): unknown
  }
  resolveEquippedContext(): HudEquippedContext
}

/** Mercenary `UiInventoryItem` variant preserving the numeric server `ItemData.id` in `equipment`. */
export type HudMercNumericItem = Omit<UiInventoryItem, 'id'> & { readonly id: number | string }

/** Paired canonical/alias mercenary equipment slot bag pushed to `HudManager.merc`. */
export interface HudMercEquipmentSlots<TItem = UiInventoryItem> {
  head: TItem | null
  helm: TItem | null
  torso: TItem | null
  armor: TItem | null
  rightHand: TItem | null
  weapon1: TItem | null
  leftHand: TItem | null
  weapon2: TItem | null
}

/** Mercenary object shape exposed on `world.merc` with optional legacy/test fields. */
export type HudMercView = Omit<MercenaryState, 'stats'> & {
  readonly unitId?: number | undefined
  readonly hcIdx?: number | undefined
  readonly mode?: number | undefined
  readonly level?: number | undefined
  readonly experience?: number | undefined
  readonly states?: ReadonlySet<number> | undefined
  readonly stats?: MercenaryState['stats'] | StatList | undefined
}

/** Minimal stat reader satisfied by `StatList`, `Map<number, number>`, or the empty merc fallback. */
export interface HudMercStatsLike {
  readonly combatRevision?: number | undefined
  readonly revision?: number | undefined
  has(statId: number): boolean
  get(statId: number): number | undefined
  getBase?: ((statId: number) => number) | undefined
  entries(): IterableIterator<[number, number]> | readonly ItemStat[]
}

/** Memoized mercenary HUD snapshot gate stored on `HudModel._mercSyncCache`. */
export interface HudMercSyncCache {
  readonly hud: HudManager
  readonly mercRaw: HudMercView | null
  readonly mUnit: ClientUnit | undefined
  readonly mercId: number
  readonly combatRev: number
  readonly hpStat: number | undefined
  readonly expStat: number | undefined
  readonly statesRev: number
  readonly lifePct: number
  readonly isDead: boolean
  readonly mode: number
  readonly classId: number
  readonly nameId: number | undefined
  readonly name: string | undefined
  readonly level: number | undefined
  readonly selfLevel: number
  readonly containersRev: number
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly lang: 'CHI' | 'ENG'
  readonly panelOpen: boolean
  readonly syncedMerc: WorldPanelsHudMercView | null
}

/** Legacy object-shaped item flags tolerated on synthetic test `ItemData` records. */
export interface HudItemFlagsLike {
  readonly identified?: boolean | undefined
  readonly ethereal?: boolean | undefined
  readonly socketed?: boolean | undefined
  readonly runeword?: boolean | undefined
  readonly gamble?: boolean | undefined
}

/** Legacy stat shape tolerated alongside canonical `ItemStat`. */
export type HudItemStatCompat = ItemStat & { readonly id?: number | undefined }

/** Legacy rolled-property shape hashed in container digests. */
interface HudRolledPropLike {
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly value?: number | undefined
}

/** Optional legacy fields read on `ItemData` records in item adapters and actions. */
export type HudItemCompat = ItemData & {
  readonly sockets?: number | undefined
  readonly runewordId?: number | undefined
  readonly variant?: number | undefined
  readonly buyCost?: number | undefined
  readonly sellCost?: number | undefined
  readonly rarePrefixId?: number | undefined
  readonly rareSuffixId?: number | undefined
  readonly stack?: number | undefined
  readonly rolledProps?: readonly (HudRolledPropLike | null | undefined)[] | undefined
}

/** Optional legacy fields attached to `UiInventoryItem` during HUD conversion. */
export type HudUiItemCompat = UiInventoryItem & {
  gridX?: number | undefined
  gridY?: number | undefined
  readonly col?: number | undefined
  readonly row?: number | undefined
  readonly subType?: string | undefined
}

/** Mutable view over `NpcInteractionState` for in-place window transitions owned by `ui-model`. */
export interface MutableNpcInteractionState {
  npcId: number | null
  window: NpcInteractionWindow
  activeWindow?: NpcInteractionWindow | undefined
  cubeOpen?: boolean | undefined
}

/** Optional dynamic/legacy fields on `WorldPanelsHud` not yet declared in `src/client/ui/`. */
export type HudWorldPanelsCompat = WorldPanelsHud & {
  gameHardcore?: boolean | undefined
  isHardcore?: boolean | undefined
  deadMercenaryName?: string | undefined
  hasUnidentifiedItems?: boolean | undefined
  waypointOpen?: boolean | undefined
  hireMercPanel?: { readonly open: boolean; readonly candidates: readonly HirelingCandidateDesc[] } | undefined
  hoveredItem?: { item: UiInventoryItem; x: number; y: number } | null | undefined
  hoveredMercItem?: { item: UiInventoryItem; x: number; y: number } | null | undefined
  mercEquipped?: HudMercEquipmentSlots<UiInventoryItem> | null | undefined
}

/** Optional legacy field on `NpcSpeechState` read when resolving the active NPC unit id. */
export type HudNpcSpeechCompat = NpcSpeechState & {
  readonly npcUnitId?: number | null | undefined
}

/** Optional legacy/private language fields on `HudManager` read via an `object` view. */
export interface HudManagerCompat {
  readonly language?: string | undefined
  readonly _lang?: string | undefined
}

/** Private callback bag shape read from `HudManager` when closing the Automap overlay. */
export interface HudManagerCallbacksCompat {
  readonly callbacks?: { readonly onCloseAutomap?: (() => void) | undefined } | undefined
}

/** Optional dynamic field on `SkillHotkeysHud` tracking the last activated hotkey slot. */
export type HudHotkeysCompat = SkillHotkeysHud & {
  lastSelectedSlot?: number | undefined
}

/** Optional legacy fields on `ClientWorld` read by `ui-model` compatibility guards. */
export type HudClientWorldCompat = ClientWorld & {
  readonly items?: ReadonlyMap<number, ItemData> | undefined
  readonly npcInitWantsInteract?: boolean | undefined
  readonly respecAvailable?: boolean | undefined
}

/** Optional legacy fields on `SelfPlayerState` read by `ui-model` compatibility guards. */
export type HudSelfCompat = SelfPlayerState & {
  readonly skillPoints?: number | undefined
  readonly classId?: number | null | undefined
}

/** Optional legacy fields on `TradeSessionState` read by `ui-model` compatibility guards. */
export type HudTradeCompat = Readonly<TradeSessionState> & {
  readonly myGold?: number | undefined
  readonly myAccepted?: boolean | undefined
}

/** Optional legacy fields on `ClientUnit` read when populating hover character-sheet flags. */
export type HudUnitCompat = ClientUnit & {
  readonly isHireling?: boolean | undefined
  readonly isMerc?: boolean | undefined
  readonly monsterTypeFlags?: number | undefined
}

/** Optional legacy fields on `PartyMemberState` tolerated during roster synchronization. */
export type HudPartyMemberCompat = Omit<PartyMemberState, 'partyState'> & {
  readonly playerId?: number | undefined
  readonly name?: string | undefined
  readonly level?: number | undefined
  readonly partyState?: number | string | undefined
  readonly relationship?: string | undefined
  readonly lootAllowed?: boolean | undefined
}

/** Previous HUD party row read to preserve stable name/class/level across partial updates. */
export interface HudPrevPartyEntry {
  readonly unitId?: number | undefined
  readonly playerId?: number | undefined
  readonly charName?: string | undefined
  readonly name?: string | undefined
  readonly charClass?: number | undefined
  readonly charLevel?: number | undefined
  readonly level?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly areaId?: number | undefined
  readonly levelId?: number | undefined
}

/** Narrow party event shape accepted by `handleAutoPartyEventImpl`. */
export interface AutoPartyEventLike {
  readonly type?: string | undefined
  readonly source?: number | undefined
  readonly kind?: string | undefined
  readonly isPlayer?: boolean | undefined
  readonly unitId?: number | undefined
  readonly playerId?: number | undefined
  readonly id?: number | undefined
  readonly otherId?: number | undefined
  readonly targetId?: number | undefined
  readonly charName?: string | undefined
  readonly relation?: number | undefined
  readonly partyState?: number | string | undefined
  readonly partyId?: number | undefined
}

/** Active menu descriptor exposed by `HudModel.activeMenu`. */
interface HudActiveMenuState {
  title: string
  options: Array<{ id: string; label: string; enabled: boolean }>
}

/** Active store descriptor returned by `HudModel.requireOpenStore`. */
interface HudOpenStoreInfo {
  npcId: number
  gamble: boolean
  ctx: VendorPriceContext
}

/**
 * Full internal context contract implemented directly by `HudModel`.
 * Companion functions in `hud-world-sync.ts`, `hud-command-actions.ts`, and `hud-item-adapter.ts`
 * take `HudModelContext` (or the narrower `HudItemAdapterContext`) instead of `any`.
 */
export interface HudModelContext extends HudItemAdapterContext {
  readonly world: ClientWorld
  hudManager: HudManager | null
  readonly hud: HudManager | null
  predictor: LocalMovementPredictor | null
  automap: AutomapView | null
  getAutomapVisible: (() => boolean) | null
  readonly skinService: HudSkinServiceLike | null

  lastHoveredMonsterClassId: number
  lastDefenseMonsterClassId: number
  pendingVendorBuySoundId: number
  lastNpcTransactionMessage: { readonly tblKey: string; readonly text: string } | null
  activeMenu: HudActiveMenuState | null

  /** @internal */
  hoveredMonsterId: number | null
  /** @internal */
  escapeMenuOpen: boolean
  /** @internal */
  readonly priceProvider: VendorPriceFn | null
  /** @internal */
  readonly repairAllProvider: VendorRepairAllFn | null
  /** @internal */
  readonly uiSound: ((soundId: number) => void) | null
  /** @internal */
  readonly now: () => number
  /** @internal */
  prevNpc: NpcInteractionState
  /** @internal */
  prevTradeActive: boolean
  /** @internal */
  prevTradeSessionActive: boolean
  /** @internal */
  prevAct: number
  /** @internal */
  handledWaypointMenuSeq: number
  /** @internal */
  activeWaypointUnitId: number | null
  /** @internal */
  waypointPacketSent: boolean
  /** @internal */
  handledNpcTransactionSeq: number
  /** @internal */
  handledNpcShopRefreshSeq: number
  /** @internal */
  handledQuestSelectSeq: number
  /** @internal */
  readonly lastNpcActionAt: Map<string, number>
  /** @internal */
  _playerQuests: Uint16Array
  /** @internal */
  readonly playedAutoQuestStringIds: Set<number>
  /** @internal */
  activeSyncEquippedItems: readonly ItemData[] | null
  /** @internal */
  activeSyncEquippedSig: string | null
  /** @internal */
  readonly uiItemCacheById: Map<string | number, UiItemCacheEntry>
  /** @internal */
  readonly uiItemCacheByRef: WeakMap<ItemData, UiItemCacheEntry>
  /** @internal */
  cachedEquippedRev: number
  /** @internal */
  cachedEquippedDigest: number
  /** @internal */
  cachedEquippedItems: readonly ItemData[]
  /** @internal */
  cachedEquippedSig: string
  /** @internal */
  lastSyncedHudRef: HudManager | null
  /** @internal */
  lastSyncedContainersRev: number
  /** @internal */
  lastSyncedContainersDigest: number
  /** @internal */
  lastSyncedPlayerLevel: number
  /** @internal */
  lastSyncedMercLevel: number
  /** @internal */
  lastSyncedWeaponSet: number
  /** @internal */
  lastSyncedArtisanOpen: boolean
  /** @internal */
  lastSyncedQuestRewardId: string | number | null
  /** @internal */
  lastSyncedStoreOpen: boolean
  /** @internal */
  lastSyncedVendorKey: string | null
  /** @internal */
  lastSyncedGridItemsRef: GridPlacement[] | null
  /** @internal */
  lastSyncedStashItemsRef: GridPlacement[] | null
  /** @internal */
  lastSyncedCubeItemsRef: GridPlacement[] | null
  /** @internal */
  lastSyncedCursorItemRef: UiInventoryItem | null
  /** @internal */
  lastSyncedWaypointsHudRef: HudManager | null
  /** @internal */
  lastSyncedWaypointsHash: number | undefined
  /** @internal */
  lastSyncedQuestHudRef: HudManager | null
  /** @internal */
  lastSyncedQuestStateHash: number | undefined
  /** @internal */
  cachedScrollCounts: Map<number, number>
  /** @internal */
  lastEquipmentChargedSkills: Set<number>
  /** @internal */
  lastItemGrantedSkills: Set<number>
  /** @internal */
  cachedHasUnidentifiedItems: boolean
  /** @internal */
  cachedMercEquipped: HudMercEquipmentSlots<HudMercNumericItem> | null
  /** @internal */
  cachedMercEquipment: HudMercEquipmentSlots<UiInventoryItem> | null
  /** @internal */
  _mercSyncCache: HudMercSyncCache | null
  /** @internal */
  _pendingBeltUseByCol: (PendingBeltUseEntry113c | number | null)[] | null
  /** @internal */
  cachedSelfTradeItems: UiInventoryItem[]
  /** @internal */
  cachedPartnerTradeItems: UiInventoryItem[]
  /** @internal */
  pendingArtisanConfirmNpcId: number | null
  /** @internal */
  pendingSkillBatch: PendingSkillBatch | null
  /** @internal */
  lastTickNowMs: number | null
  /** @internal */
  cachedHasShieldBlock: boolean
  /** @internal */
  cachedStandingBlockChance: number
  /** @internal */
  cachedStandingDefense: number | undefined
  /** @internal */
  combatStatsDeferred: boolean
  /** @internal */
  hadWorldSkillHotkeys: boolean
  /** @internal */
  lastSelectedHotkeySlot: number | undefined
  /** @internal */
  lastConsumedGameFlagsInitUiSeq: number
  /** @internal */
  lastCombatSyncedHudRef: HudManager | null
  /** @internal */
  lastCombatSyncedStatRev: number | undefined
  /** @internal */
  lastCombatSyncedCharClass: CharClassId | null | undefined
  /** @internal */
  lastCombatSyncedLevel: number | undefined
  /** @internal */
  lastCombatSyncedMaxLife: number | undefined
  /** @internal */
  lastCombatSyncedMaxMana: number | undefined
  /** @internal */
  lastCombatSyncedMaxStamina: number | undefined
  /** @internal */
  lastCombatSyncedWeaponSet: 0 | 1 | undefined
  /** @internal */
  lastCombatSyncedLeftSkill: number | undefined
  /** @internal */
  lastCombatSyncedRightSkill: number | undefined
  /** @internal */
  lastCombatSyncedDifficulty: number | undefined
  /** @internal */
  lastCombatSyncedRunning: boolean | undefined
  /** @internal */
  lastCombatSyncedLang: string | undefined
  /** @internal */
  lastCombatSyncedStatesSkillsHash: number | undefined
  /** @internal */
  lastCombatSyncedEqW1: UiInventoryItem | null | undefined
  /** @internal */
  lastCombatSyncedEqW2: UiInventoryItem | null | undefined

  resetTrackedMonsters(): void
  toUiItem(item: ItemData, options?: ConvertWorldItemOptions): UiInventoryItem
  hasUnidentifiedItems(): boolean
  getUnidentifiedItemCount(): number
  closeAutomap(): boolean
  syncFromWorld(): void
  resolveNpcScreenPosition(npcId: number, hud?: HudManager | null): { x: number; y: number } | null
  selectSkill(hand: Hand, skillId: number, itemId?: number): void
  playNpcMessage(classId: number): void
  questMessage(npcId: number, messageId?: number): void
  npcEntityAction(action: number, npcId: number, complement?: number): void
  resurrectMerc(npcId?: number): void
  openArtisanWindow(kind: 'imbue' | 'add_sockets' | 'personalize' | 'orifice', npcId?: number): void
  requestQuestData(): void
  teleportWaypoint(waypointUnitId: number, destAreaId: number): void
  closeWaypoint(): void
  buyFromNpc(p: { npcId: number; itemId: number; itemMode: number; gamble: boolean; shiftFill: boolean; cost: number }): void
  sellToNpc(p: { npcId: number; itemId: number; itemMode: number; cost: number }): void
  repairItemAtNpc(p: { npcId: number; itemId: number; itemMode: number; durability: number }): void
  repairAllAtNpc(npcId: number): void
  identifyAllAtNpc(npcId: number): void
  openNpcTrade(npcId: number): void
  openNpcGamble(npcId: number): void
  closeNpc(npcId: number): void
  cancelNpcSession(npcId?: number): void

  /** @internal */
  computeEquippedDigest(): number
  /** @internal */
  resolveEquippedContext(): HudEquippedContext
  /** @internal */
  computeHudContainersDigest(): number
  /** @internal */
  refreshHoveredItems(hud: HudManager): void
  /** @internal */
  computeSkillDamageString(skillId: number, hud: HudManager): string
  /** @internal */
  syncNpcInteraction(hud: HudManager): void
  /** @internal */
  decoratePlayerItemPrices(hud: HudManager, price: VendorPriceFn, ctx: VendorPriceContext, canRepair: boolean): void
  /** @internal */
  tryNpcDescriptor(npcId: number): TownNpcServiceDescriptor | undefined
  /** @internal */
  npcClassOf(npcId: number): number
  /** @internal */
  priceContext(npcId: number): VendorPriceContext
  /** @internal */
  requireVendorPrice(): VendorPriceFn
  /** @internal */
  requireVendorRepairAll(): VendorRepairAllFn
  /** @internal */
  requireOpenStore(action: string): HudOpenStoreInfo
  /** @internal */
  isThrottled(action: string): boolean
  /** @internal */
  requirePlayerItem(itemId: number, action: string): ItemData
  /** @internal */
  playerItemMode(item: ItemData): number
  /** @internal */
  findWorldItem(itemId: number): ItemData | undefined
  /** @internal */
  syncHoveredMonsterTarget(): void
  /** @internal */
  emitCommand(cmd: ClientCommand, nowMs?: number): void
  /** @internal */
  firstActiveQuestIndex(act0: number): number
  /** @internal */
  resolveActTabForArea(areaId: number, act0Based: number): number
}
