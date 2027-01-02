/**
 * HUD Model Bridge (`src/client/ui-model/hud-model.ts`).
 *
 * Host facade implementing `HudCommandSink` and `HudModelContext`, bridging `ClientWorld`
 * into `HudManager` and dispatching protocol-neutral `ClientCommand` actions.
 *
 * Companion modules:
 * - `./host/hud-model-host-context.ts`: pure type-only host context & snapshot/options types
 * - `./host/hud-model-lifecycle.ts`: dirty-mask coalescing, callback binding, lifecycle, snapshot
 * - `./hud-item-adapter.ts`, `./hud-world-sync.ts`, `./hud-command-actions.ts`
 */

import type { LocalMovementPredictor } from '../../common/path/movement-predictor.ts'
import type { TownNpcServiceDescriptor } from '../../common/units/npc-table.ts'
import type { CharClassId, ClientCommand, Hand, ItemData, ServerEvent } from '../../netproto/index.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import type { BaseStatKey } from '../ui/character-sheet.ts'
import type { HudCommandSink, HudManager } from '../ui/hud-manager.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../ui/inventory.ts'
import type { ClientWorld, NpcInteractionState } from '../world/client-world.ts'
import type { HudModelOptions, HudModelSnapshot, HudTargetEventInput } from './host/hud-model-host-context.ts'
import {
  attachHudModelManager,
  bindHudModelCallbacks,
  buildHudModelSnapshot,
  closeAllHudModelPanels,
  closeHudModelAutomap,
  disposeHudModel,
  extractHudEventUnitId,
  flushHudModelPendingSync,
  handleHudModelWorldChange,
  HUD_DIRTY_COMBAT,
  HUD_DIRTY_CONTAINERS,
  HUD_DIRTY_FULL,
  HUD_DIRTY_MERC,
  HUD_DIRTY_NONE,
  HUD_DIRTY_PARTY,
  HUD_DIRTY_PETS,
  HUD_DIRTY_SKILLS,
  HUD_DIRTY_TARGET,
  HUD_DIRTY_VITALS,
  markHudModelDirty,
  syncHudModelFromWorld,
  syncHudModelTargetMonsterFromWorld,
  toggleHudModelAutomap,
  toggleHudModelPanel,
} from './host/hud-model-lifecycle.ts'
import {
  activateSkillHotkeyImpl, allocateSkillImpl, allocateStatImpl, assignSkillHotkeyImpl,
  autoBeltItemImpl, buyFromNpcImpl, cancelNpcSessionImpl, cancelOrificeUiFromServerImpl,
  castTownPortalImpl, clearArtisanWaitStateImpl, clickButtonImpl, closeActiveNpcPanelImpl,
  closeCubeImpl, closeHoradricOrificeImpl, closeNpcImpl, closeStashImpl, closeWaypointImpl,
  completeArtisanUiImpl, completeOrificeUiImpl, confirmQuestRewardImpl, cycleBoundSkillsImpl,
  depositGoldImpl, dropGoldImpl, dropItemImpl, equipItemImpl, findWorldItemImpl,
  firstActiveQuestIndexImpl, handleNpcMenuActionImpl, hireMercImpl, identifyAllAtNpcImpl,
  identifyItemImpl, isThrottledImpl, itemToCubeImpl, mercItemImpl, npcClassOfImpl,
  npcEntityActionImpl, onQuestLogClosedImpl, onQuestLogOpenedImpl, openArtisanWindowImpl,
  openNpcGambleImpl, openNpcTradeImpl, partyActionImpl, pickupItemToCursorImpl,
  placeCursorItemImpl, playerItemModeImpl, playNpcMessageImpl, priceContextImpl,
  putBeltItemImpl, questMessageImpl, removeBeltItemImpl, repairAllAtNpcImpl,
  repairItemAtNpcImpl, replayQuestSpeechImpl, requestQuestDataImpl, requireOpenStoreImpl,
  requirePlayerItemImpl, requireVendorPriceImpl, requireVendorRepairAllImpl,
  resolveActTabForAreaImpl, resurrectImpl, resurrectMercImpl, scrollToBookImpl,
  selectSkillImpl, sellToNpcImpl, setHostileImpl, socketItemImpl, swap2HandedDualImpl,
  swap2HandedItemImpl, swapBeltItemImpl, swapContainerItemImpl, swapEquipItemImpl,
  swapWeaponsImpl, teleportToLevelImpl, teleportWaypointImpl, tickSkillBatchAllocationImpl,
  toggleRunWalkImpl, transmuteCubeImpl, tryNpcDescriptorImpl, unequipItemImpl,
  useBeltSlotImpl, useItemImpl, vendorBuyImpl, vendorRepairAllImpl, vendorRepairItemImpl,
  vendorSellImpl, withdrawGoldImpl, type PendingSkillBatch,
} from './hud-command-actions.ts'
import {
  computeEquippedDigestForWorld, computeHudContainersDigestForWorld, convertWorldItemToUiItem,
  getUnidentifiedItemCountInWorld, hasUnidentifiedItemsInWorld, resolveEquippedContextForModel,
  type UiItemCacheEntry,
} from './hud-item-adapter.ts'
import type {
  HudMercEquipmentSlots, HudMercNumericItem, HudMercSyncCache, HudModelContext,
  HudSkinServiceLike, PendingBeltUseEntry113c,
} from './hud-model-context.ts'
import { computeHudSkillDamageString } from './hud-skill-damage.ts'
import {
  applyQuestEventToPlayerQuestsImpl, decoratePlayerItemPricesImpl, flushDeferredCombatStatsForAttrs,
  handleAutoPartyEventImpl, isFastPathMercOrPetEventImpl, isFastPathMonsterEventImpl,
  isFastPathVitalsEventImpl, NPC_STATE_CLOSED, refreshHoveredItemsImpl,
  resolveNpcScreenPositionImpl, syncFromWorldImpl, syncHoveredMonsterTargetImpl,
  syncMercAndPetsFromWorldImpl, syncNpcInteractionImpl, syncVitalsFromWorldImpl,
} from './hud-world-sync.ts'
import { depositAllToStash, type StashDepositResult } from './stash-deposit.ts'
import type { VendorPriceContext, VendorPriceFn, VendorRepairAllFn } from './vendor-price.ts'

export {
  HUD_DIRTY_NONE, HUD_DIRTY_VITALS, HUD_DIRTY_TARGET, HUD_DIRTY_MERC, HUD_DIRTY_PETS,
  HUD_DIRTY_CONTAINERS, HUD_DIRTY_COMBAT, HUD_DIRTY_SKILLS, HUD_DIRTY_PARTY, HUD_DIRTY_FULL,
}
export * from '../world/hud-skill-bonuses.ts'
export * from './hud-item-adapter.ts'
export * from './hud-world-sync.ts'
export * from './hud-command-actions.ts'
export type { HudModelContext, HudModelOptions, HudModelSnapshot, HudSkinServiceLike }

export class HudModel implements HudCommandSink, HudModelContext {
  readonly world: ClientWorld
  hudManager: HudManager | null
  predictor: LocalMovementPredictor | null
  automap: AutomapView | null
  getAutomapVisible: (() => boolean) | null = null
  onCommand?: ((cmd: ClientCommand, nowMs?: number) => void) | undefined
  /** @internal */
  unsubWorld: (() => void) | null = null
  hoveredMonsterId: number | null = null
  lastHoveredMonsterClassId = 0x13
  lastDefenseMonsterClassId = 0x13
  escapeMenuOpen = false
  readonly skinService: HudSkinServiceLike | null
  readonly priceProvider: VendorPriceFn | null
  readonly repairAllProvider: VendorRepairAllFn | null
  readonly uiSound: ((soundId: number) => void) | null
  readonly now: () => number
  prevNpc: NpcInteractionState = NPC_STATE_CLOSED
  prevTradeActive = false
  prevTradeSessionActive = false
  prevAct = -1
  handledWaypointMenuSeq: number
  activeWaypointUnitId: number | null = null
  waypointPacketSent = true
  handledNpcTransactionSeq: number
  handledNpcShopRefreshSeq = 0
  pendingVendorBuySoundId = 0
  handledQuestSelectSeq: number
  readonly lastNpcActionAt = new Map<string, number>()
  lastNpcTransactionMessage: { readonly tblKey: string; readonly text: string } | null = null
  _playerQuests = new Uint16Array(48)
  readonly playedAutoQuestStringIds = new Set<number>()
  activeMenu: { title: string; options: Array<{ id: string; label: string; enabled: boolean }> } | null = null
  /** @internal */
  boundHudInstance: HudManager | null = null
  activeSyncEquippedItems: readonly ItemData[] | null = null
  activeSyncEquippedSig: string | null = null
  readonly uiItemCacheById = new Map<string | number, UiItemCacheEntry>()
  readonly uiItemCacheByRef = new WeakMap<ItemData, UiItemCacheEntry>()
  cachedEquippedRev = -1
  cachedEquippedDigest = 0
  cachedEquippedItems: readonly ItemData[] = []
  cachedEquippedSig = ''
  lastSyncedHudRef: HudManager | null = null
  lastSyncedContainersRev = -1
  lastSyncedContainersDigest = 0
  lastSyncedPlayerLevel = -1
  lastSyncedMercLevel = -1
  lastSyncedWeaponSet = -1
  lastSyncedArtisanOpen = false
  lastSyncedQuestRewardId: string | number | null = null
  lastSyncedStoreOpen = false
  lastSyncedVendorKey: string | null = null
  lastSyncedGridItemsRef: GridPlacement[] | null = null
  lastSyncedStashItemsRef: GridPlacement[] | null = null
  lastSyncedCubeItemsRef: GridPlacement[] | null = null
  lastSyncedCursorItemRef: UiInventoryItem | null = null
  lastSyncedWaypointsHudRef: HudManager | null = null
  lastSyncedWaypointsHash: number | undefined = undefined
  lastSyncedQuestHudRef: HudManager | null = null
  lastSyncedQuestStateHash: number | undefined = undefined
  cachedScrollCounts = new Map<number, number>()
  lastEquipmentChargedSkills = new Set<number>()
  lastItemGrantedSkills = new Set<number>()
  cachedHasUnidentifiedItems = false
  cachedMercEquipped: HudMercEquipmentSlots<HudMercNumericItem> | null = null
  cachedMercEquipment: HudMercEquipmentSlots<UiInventoryItem> | null = null
  _mercSyncCache: HudMercSyncCache | null = null
  _pendingBeltUseByCol: (PendingBeltUseEntry113c | number | null)[] | null = null
  cachedSelfTradeItems: UiInventoryItem[] = []
  cachedPartnerTradeItems: UiInventoryItem[] = []
  pendingArtisanConfirmNpcId: number | null = null
  pendingSkillBatch: PendingSkillBatch | null = null
  lastTickNowMs: number | null = null
  cachedHasShieldBlock = false
  cachedStandingBlockChance = 0
  cachedStandingDefense: number | undefined = undefined
  combatStatsDeferred = false
  hadWorldSkillHotkeys = false
  lastSelectedHotkeySlot: number | undefined = undefined
  lastConsumedGameFlagsInitUiSeq = 0
  lastCombatSyncedHudRef: HudManager | null = null
  lastCombatSyncedStatRev: number | undefined = undefined
  lastCombatSyncedCharClass: CharClassId | null | undefined = undefined
  lastCombatSyncedLevel: number | undefined = undefined
  lastCombatSyncedMaxLife: number | undefined = undefined
  lastCombatSyncedMaxMana: number | undefined = undefined
  lastCombatSyncedMaxStamina: number | undefined = undefined
  lastCombatSyncedWeaponSet: 0 | 1 | undefined = undefined
  lastCombatSyncedLeftSkill: number | undefined = undefined
  lastCombatSyncedRightSkill: number | undefined = undefined
  lastCombatSyncedDifficulty: number | undefined = undefined
  lastCombatSyncedRunning: boolean | undefined = undefined
  lastCombatSyncedLang: string | undefined = undefined
  lastCombatSyncedStatesSkillsHash: number | undefined = undefined
  lastCombatSyncedEqW1: UiInventoryItem | null | undefined = undefined
  lastCombatSyncedEqW2: UiInventoryItem | null | undefined = undefined
  /** @internal */
  pendingDirtyMask = 0
  /** @internal */
  pendingTargetEventId: number | null = null
  /** @internal */
  pendingTargetAll = false
  /** @internal */
  hudBatchDepth = 0
  suppressAutoSync = false
  onBncsChatCommand?: ((command: string) => void) | undefined
  private stashDepositRun: Promise<StashDepositResult> | null = null

  constructor(options: HudModelOptions) {
    this.world = options.world
    this.hudManager = options.hudManager ?? null
    this.predictor = options.predictor ?? null
    this.automap = options.automap ?? null
    this.skinService = options.skinService ?? null
    this.getAutomapVisible = options.getAutomapVisible ?? null
    this.onCommand = options.onCommand
    this.priceProvider = options.vendorPrice ?? null
    this.repairAllProvider = options.vendorRepairAll ?? null
    this.uiSound = options.playUiSound ?? null
    this.now = options.now ?? (() => performance.now())
    this.handledWaypointMenuSeq = this.world.waypointMenuSeq
    this.handledNpcTransactionSeq = this.world.lastNpcTransaction?.seq ?? 0
    this.handledQuestSelectSeq = this.world.questLog.selectRequest?.seq ?? 0
    this.syncPlayerQuestsFromWorld()
    if (this.hudManager) this.bindHudCallbacks(this.hudManager)
    this.unsubWorld = this.world.onChange((ev) => handleHudModelWorldChange(this, ev))
  }

  // --- Batching, dirty mask & lifecycle ---
  resetTrackedMonsters(): void { this.lastHoveredMonsterClassId = 0x13; this.lastDefenseMonsterClassId = 0x13 }
  /** @internal */
  handleAutoPartyEvent(ev: ServerEvent): void { handleAutoPartyEventImpl(this, ev) }
  /** @internal */
  extractEventUnitId(ev: unknown): number | null { return extractHudEventUnitId(ev) }
  isFastPathMonsterEvent(ev:
      | {
          readonly type?: string | undefined
          readonly kind?: string | undefined
          readonly unitType?: unknown
          readonly id?: number | undefined
          readonly unitId?: number | undefined
          readonly npcId?: number | undefined
          readonly npcUnitId?: number | undefined
          readonly isSelf?: boolean | undefined
          readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
        }
      | undefined): boolean { return isFastPathMonsterEventImpl(this, ev) }
  isFastPathVitalsEvent(ev:
      | {
          readonly type?: string | undefined
          readonly stat?: number | undefined
          readonly value?: number | undefined
          readonly life?: number | undefined
          readonly at?: { readonly x?: number | undefined; readonly y?: number | undefined } | undefined
          readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
        }
      | undefined): boolean { return isFastPathVitalsEventImpl(this, ev) }
  isFastPathMercOrPetEvent(ev:
      | {
          readonly type?: string | undefined
          readonly unitType?: unknown
          readonly id?: number | undefined
          readonly unitId?: number | undefined
          readonly unit?: { readonly unitType?: unknown; readonly id?: number | undefined } | undefined
        }
      | undefined): 'merc' | 'pet' | null { return isFastPathMercOrPetEventImpl(this, ev) }
  beginSyncBatch(): void { this.hudBatchDepth += 1 }
  endSyncBatch(): void {
    if (this.hudBatchDepth > 0) this.hudBatchDepth -= 1
    if (this.hudBatchDepth === 0) this.flushPendingHudSync()
  }
  get inSyncBatch(): boolean { return this.hudBatchDepth > 0 }
  get batchDepth(): number { return this.hudBatchDepth }
  get dirtyMask(): number { return this.pendingDirtyMask }
  markDirty(mask: number, targetEventId?: number | null): void { markHudModelDirty(this, mask, targetEventId) }
  flushPendingHudSync(): void { flushHudModelPendingSync(this) }
  flushDeferredCombatStats(): boolean {
    const flushed = flushDeferredCombatStatsForAttrs(this.hudManager?.charSheet?.attrs)
    if (flushed) this.combatStatsDeferred = false
    return flushed
  }
  syncMercAndPetsFromWorld(): void { syncMercAndPetsFromWorldImpl(this) }
  syncVitalsFromWorld(): void { syncVitalsFromWorldImpl(this) }
  get playerQuests(): Uint16Array { return this._playerQuests }
  /** @internal */
  syncPlayerQuestsFromWorld(): void {
    const wq = this.world.quests
    if (this._playerQuests.length !== wq.length) this._playerQuests = new Uint16Array(wq.length)
    this._playerQuests.set(wq)
  }
  applyQuestEventToPlayerQuests(ev: {
    readonly type?: string | undefined
    readonly source?: number | undefined
    readonly updateType?: number | undefined
    readonly unitId?: number | undefined
    readonly quests?: ArrayLike<number> | undefined
    readonly flags?: ArrayLike<number> | number | undefined
  }): void { applyQuestEventToPlayerQuestsImpl(this, ev) }
  get hud(): HudManager | null { return this.hudManager }
  set hud(hudManager: HudManager | null) { this.attachHudManager(hudManager) }
  /** @internal */
  notifySquelchToBncs(targetPlayerId: number, squelched: boolean): void {
    const charName = this.world.party.get(targetPlayerId)?.charName?.trim()
    if (!charName || !this.onBncsChatCommand) return
    this.onBncsChatCommand(`${squelched ? '/squelch' : '/unsquelch'} ${charName}`)
  }
  /** @internal */
  bindHudCallbacks(hud: HudManager): void { bindHudModelCallbacks(this, hud) }
  dispose(): void { disposeHudModel(this) }
  attachHudManager(hudManager: HudManager | null): void { attachHudModelManager(this, hudManager) }

  // --- Item adapter, snapshot & panel toggles ---
  /** @internal */
  computeEquippedDigest(): number { return computeEquippedDigestForWorld(this.world) }
  /** @internal */
  resolveEquippedContext(): { readonly equippedItems: readonly ItemData[]; readonly equippedSig: string } { return resolveEquippedContextForModel(this) }
  /** @internal */
  computeHudContainersDigest(): number { return computeHudContainersDigestForWorld(this.world) }
  toUiItem(item: ItemData, options?: {
      readonly unitLevel?: number | undefined
      readonly equippedItems?: readonly ItemData[] | undefined
      readonly equippedSig?: string | undefined
    }): UiInventoryItem { return convertWorldItemToUiItem(this, item, options) }
  hasUnidentifiedItems(): boolean { return hasUnidentifiedItemsInWorld(this.world) }
  getUnidentifiedItemCount(): number { return getUnidentifiedItemCountInWorld(this.world) }
  getSnapshot(): HudModelSnapshot { return buildHudModelSnapshot(this) }
  get isRunMode(): boolean { return this.hudManager ? this.hudManager.isRunning : (this.predictor?.getSnapshot().running ?? true) }
  get leftSkillId(): number { return this.world.self.leftSkill }
  get rightSkillId(): number { return this.world.self.rightSkill }
  sync(): void { this.syncFromWorld() }
  togglePanel(panel: string): boolean { return toggleHudModelPanel(this, panel) }
  closeAllPanels(options?: {
    readonly closeAutomap?: boolean | undefined
    readonly setUiArg?: boolean | undefined
  }): boolean { return closeAllHudModelPanels(this, options) }
  closeAutomap(): boolean { return closeHudModelAutomap(this) }
  toggleAutomap(): void { toggleHudModelAutomap(this) }
  syncFromWorld(): void { syncHudModelFromWorld(this) }
  /** @internal */
  syncFromWorldImpl(hud: HudManager): void { syncFromWorldImpl(this, hud) }
  /** @internal */
  refreshHoveredItems(hud: HudManager): void { refreshHoveredItemsImpl(hud) }
  /** @internal */
  computeSkillDamageString(skillId: number, hud: HudManager): string { return computeHudSkillDamageString(skillId, hud, this.world.self.skillEntries, this.world.self.states) }
  resolveNpcScreenPosition(npcId: number, hud: HudManager | null = this.hudManager): { x: number; y: number } | null { return resolveNpcScreenPositionImpl(this, npcId, hud) }
  /** @internal */
  syncNpcInteraction(hud: HudManager): void { syncNpcInteractionImpl(this, hud) }
  /** @internal */
  decoratePlayerItemPrices(hud: HudManager, price: VendorPriceFn, ctx: VendorPriceContext, canRepair: boolean): void { decoratePlayerItemPricesImpl(this, hud, price, ctx, canRepair) }
  /** @internal */
  tryNpcDescriptor(npcId: number): TownNpcServiceDescriptor | undefined { return tryNpcDescriptorImpl(this, npcId) }
  /** @internal */
  npcClassOf(npcId: number): number { return npcClassOfImpl(this, npcId) }
  /** @internal */
  priceContext(npcId: number): VendorPriceContext { return priceContextImpl(this, npcId) }
  /** @internal */
  requireVendorPrice(): VendorPriceFn { return requireVendorPriceImpl(this) }
  /** @internal */
  requireVendorRepairAll(): VendorRepairAllFn { return requireVendorRepairAllImpl(this) }
  /** @internal */
  requireOpenStore(action: string): { npcId: number; gamble: boolean; ctx: VendorPriceContext } { return requireOpenStoreImpl(this, action) }
  /** @internal */
  isThrottled(action: string): boolean { return isThrottledImpl(this, action) }
  /** @internal */
  requirePlayerItem(itemId: number, action: string): ItemData { return requirePlayerItemImpl(this, itemId, action) }
  /** @internal */
  playerItemMode(item: ItemData): number { return playerItemModeImpl(this, item) }
  /** @internal */
  findWorldItem(itemId: number): ItemData | undefined { return findWorldItemImpl(this, itemId) }
  setHoveredMonster(monsterUnitId: number | null): void {
    this.hoveredMonsterId = monsterUnitId; this.syncHoveredMonsterTarget(); this.hudManager?.syncPublishedState()
  }
  syncTargetMonsterFromWorld(evOrUnitId?: HudTargetEventInput): void { syncHudModelTargetMonsterFromWorld(this, evOrUnitId) }
  /** @internal */
  syncHoveredMonsterTarget(): void { syncHoveredMonsterTargetImpl(this) }
  /** @internal */
  emitCommand(cmd: ClientCommand, nowMs?: number): void { this.onCommand?.(cmd, nowMs) }
  tick(nowMs: number = this.now()): void { tickSkillBatchAllocationImpl(this, nowMs) }
  depositAllToStash(): Promise<StashDepositResult> {
    return (this.stashDepositRun ??= depositAllToStash(this, () => this.hudManager?.leftPanel === 'stash').finally(() => void (this.stashDepositRun = null)))
  }

  // --- HUD user action -> ClientCommand dispatchers ---
  allocateStat(key: BaseStatKey, count?: number): boolean { return allocateStatImpl(this, key, count) }
  allocateSkill(skillId: number, count?: number): boolean { return allocateSkillImpl(this, skillId, count) }
  selectSkill(hand: Hand, skillId: number, itemId = 0xffffffff): void { selectSkillImpl(this, hand, skillId, itemId) }
  assignSkillHotkey(slot: number, hand: Hand, skillId: number, itemId = 0xffffffff): void { assignSkillHotkeyImpl(this, slot, hand, skillId, itemId) }
  activateSkillHotkey(slot: number): boolean { return activateSkillHotkeyImpl(this, slot) }
  cycleBoundSkills(step: -1 | 1): boolean { return cycleBoundSkillsImpl(this, step) }
  autoBeltItem(itemId: number): boolean { return autoBeltItemImpl(this, itemId) }
  onAutoBeltItem(itemId: number): boolean { return this.autoBeltItem(itemId) }
  useBeltSlot(slotIndex: number, shift = false): boolean { return useBeltSlotImpl(this, slotIndex, shift) }
  onUseBeltSlot(slotIndex: number, shift = false): boolean { return this.useBeltSlot(slotIndex, shift) }
  swapEquipItem(itemId: number, slot: EquipSlotId | string | number): void { swapEquipItemImpl(this, itemId, slot) }
  onSwapEquipItem(itemId: number, slot: EquipSlotId | string | number): void { this.swapEquipItem(itemId, slot) }
  swap2HandedItem(itemId: number, slot: EquipSlotId | string | number): void { swap2HandedItemImpl(this, itemId, slot) }
  onSwap2HandedItem(itemId: number, slot: EquipSlotId | string | number): void { this.swap2HandedItem(itemId, slot) }
  swap2HandedDual(itemId: number, slot: EquipSlotId | string | number): void { swap2HandedDualImpl(this, itemId, slot) }
  onSwap2HandedDual(itemId: number, slot: EquipSlotId | string | number): void { this.swap2HandedDual(itemId, slot) }
  swapContainerItem(cursorItemId: number, targetItemId: number, x: number, y: number, container?: number): void { swapContainerItemImpl(this, cursorItemId, targetItemId, x, y, container) }
  onSwapContainerItem(cursorItemId: number, targetItemId: number, x: number, y: number, container?: number): void { this.swapContainerItem(cursorItemId, targetItemId, x, y, container) }
  putBeltItem(itemId: number, slot: number): void { putBeltItemImpl(this, itemId, slot) }
  onPutBeltItem(itemId: number, slot: number): void { this.putBeltItem(itemId, slot) }
  removeBeltItem(itemId: number): void { removeBeltItemImpl(this, itemId) }
  onRemoveBeltItem(itemId: number): void { this.removeBeltItem(itemId) }
  swapBeltItem(cursorItemId: number, beltItemId: number): void { swapBeltItemImpl(this, cursorItemId, beltItemId) }
  onSwapBeltItem(cursorItemId: number, beltItemId: number): void { this.swapBeltItem(cursorItemId, beltItemId) }
  identifyItem(itemId: number, scrollId: number): void { identifyItemImpl(this, itemId, scrollId) }
  onIdentifyItem(itemId: number, scrollId: number): void { this.identifyItem(itemId, scrollId) }
  socketItem(itemId: number, targetItemId: number): void { socketItemImpl(this, itemId, targetItemId) }
  onSocketItem(itemId: number, targetItemId: number): void { this.socketItem(itemId, targetItemId) }
  scrollToBook(scrollId: number, bookId: number): void { scrollToBookImpl(this, scrollId, bookId) }
  onScrollToBook(scrollId: number, bookId: number): void { this.scrollToBook(scrollId, bookId) }
  playNpcMessage(classId: number): void { playNpcMessageImpl(this, classId) }
  questMessage(npcId: number, messageId = 0): void { questMessageImpl(this, npcId, messageId) }
  npcEntityAction(action: number, npcId: number, complement = 0): void { npcEntityActionImpl(this, action, npcId, complement) }
  hireMerc(npcId: number, mercId: number): void { hireMercImpl(this, npcId, mercId) }
  resurrectMerc(npcId?: number): void { resurrectMercImpl(this, npcId) }
  mercItem(slot: number): void { mercItemImpl(this, slot) }
  resurrect(): void { resurrectImpl(this) }
  onResurrect(): void { this.resurrect() }
  partyAction(action: number, targetPlayerId: number): void { partyActionImpl(this, action, targetPlayerId) }
  setHostile(targetPlayerId: number, hostile: boolean | number, button?: number): boolean { return setHostileImpl(this, targetPlayerId, hostile, button) }
  hostile(targetPlayerId: number, hostile: boolean | number, button?: number): boolean { return this.setHostile(targetPlayerId, hostile, button) }
  clickButton(buttonId: number, complement = 0): void { clickButtonImpl(this, buttonId, complement) }
  confirmQuestReward(itemId: number, explicitNpcId?: number): void { confirmQuestRewardImpl(this, itemId, explicitNpcId) }
  closeActiveNpcPanel(): void { closeActiveNpcPanelImpl(this) }
  closeHoradricOrifice(orificeObjectId?: number): void { closeHoradricOrificeImpl(this, orificeObjectId) }
  cancelOrificeUiFromServer(): void { cancelOrificeUiFromServerImpl(this) }
  clearArtisanWaitState(): void { clearArtisanWaitStateImpl(this) }
  completeOrificeUi(extra = 0, playSound = true): void { completeOrificeUiImpl(this, extra, playSound) }
  completeArtisanUi(uiId: 6 | 7, explicitNpcId?: number): void { completeArtisanUiImpl(this, uiId, explicitNpcId) }
  openArtisanWindow(kind: 'imbue' | 'add_sockets' | 'personalize' | 'orifice', npcId?: number): void { openArtisanWindowImpl(this, kind, npcId) }
  handleNpcMenuAction(actionId: string, npcId?: number, descriptor?: TownNpcServiceDescriptor): void { handleNpcMenuActionImpl(this, actionId, npcId, descriptor) }
  swapWeapons(): void { swapWeaponsImpl(this) }
  requestQuestData(): void { requestQuestDataImpl(this) }
  onQuestLogOpened(): number { return onQuestLogOpenedImpl(this) }
  /** @internal */
  firstActiveQuestIndex(act0: number): number { return firstActiveQuestIndexImpl(this, act0) }
  onQuestLogClosed(): void { onQuestLogClosedImpl(this) }
  replayQuestSpeech(speechKey: string): void { replayQuestSpeechImpl(this, speechKey) }
  toggleRunWalk(): boolean { return toggleRunWalkImpl(this) }
  /** @internal */
  resolveActTabForArea(areaId: number, act0Based: number): number { return resolveActTabForAreaImpl(areaId, act0Based) }
  teleportWaypoint(waypointUnitId: number, destAreaId: number): void { teleportWaypointImpl(this, waypointUnitId, destAreaId) }
  closeWaypoint(): void { closeWaypointImpl(this) }
  teleportToLevel(destAreaId: number): void { teleportToLevelImpl(this, destAreaId) }
  waypointTeleport(destAreaId: number): void { this.teleportToLevel(destAreaId) }
  dropGold(amount: number): void { dropGoldImpl(this, amount) }
  useItem(itemId: number): void { useItemImpl(this, itemId) }
  onUseInventoryItem(itemId: number): void { this.useItem(itemId) }
  castTownPortal(): void { castTownPortalImpl(this) }
  pickupItemToCursor(itemId: number): void { pickupItemToCursorImpl(this, itemId) }
  placeCursorItem(itemId: number, col: number, row: number, buffer = 0): void { placeCursorItemImpl(this, itemId, col, row, buffer) }
  equipItem(itemId: number, slot: EquipSlotId | number): void { equipItemImpl(this, itemId, slot) }
  unequipItem(slot: EquipSlotId | number): void { unequipItemImpl(this, slot) }
  dropItem(itemId: number): void { dropItemImpl(this, itemId) }
  transmuteCube(): void { transmuteCubeImpl(this) }
  buyFromNpc(p: { npcId: number; itemId: number; itemMode: number; gamble: boolean; shiftFill: boolean; cost: number }): void { buyFromNpcImpl(this, p) }
  sellToNpc(p: { npcId: number; itemId: number; itemMode: number; cost: number }): void { sellToNpcImpl(this, p) }
  repairItemAtNpc(p: { npcId: number; itemId: number; itemMode: number; durability: number }): void { repairItemAtNpcImpl(this, p) }
  repairAllAtNpc(npcId: number): void { repairAllAtNpcImpl(this, npcId) }
  identifyAllAtNpc(npcId: number): void { identifyAllAtNpcImpl(this, npcId) }
  openNpcTrade(npcId: number): void { openNpcTradeImpl(this, npcId) }
  openNpcGamble(npcId: number): void { openNpcGambleImpl(this, npcId) }
  closeNpc(npcId: number): void { closeNpcImpl(this, npcId) }
  cancelNpcSession(npcId?: number): void { cancelNpcSessionImpl(this, npcId) }
  vendorBuy(itemId: number, shiftFill: boolean): boolean { return vendorBuyImpl(this, itemId, shiftFill) }
  vendorSell(itemId: number): boolean { return vendorSellImpl(this, itemId) }
  vendorRepairItem(itemId: number): boolean { return vendorRepairItemImpl(this, itemId) }
  vendorRepairAll(): boolean { return vendorRepairAllImpl(this) }
  depositGold(amount: number): void { depositGoldImpl(this, amount) }
  withdrawGold(amount: number): void { withdrawGoldImpl(this, amount) }
  closeStash(): void { closeStashImpl(this) }
  closeCube(): void { closeCubeImpl(this) }
  itemToCube(itemId: number, cubeId: number): void { itemToCubeImpl(this, itemId, cubeId) }
  onItemToCube(itemId: number, cubeId: number): void { this.itemToCube(itemId, cubeId) }
}
