/**
 * Pure type-only host context extending `HudModelContext` and `HudCommandSink`
 * for extracted `HudModel` lifecycle/sync helpers (`hud-model-lifecycle.ts`).
 *
 * Leaf module: never imports `../hud-model.ts` and emits zero runtime code
 * (preserving Rule 15: zero upward value imports from `ui-model/`).
 */

import type { LocalMovementPredictor } from '../../../common/path/movement-predictor.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { TownNpcServiceDescriptor } from '../../../common/units/npc-table.ts'
import type {
  CharClassId,
  ClientCommand,
  Hand,
  ServerEvent,
} from '../../../netproto/index.ts'
import type { AutomapView } from '../../automap/automap-view.ts'
import type { HudCommandSink } from '../../ui/hud-context.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { ClientWorld } from '../../world/client-world.ts'
import type { HudModelContext, HudSkinServiceLike } from '../hud-model-context.ts'
import type { VendorPriceFn, VendorRepairAllFn } from '../vendor-price.ts'

export interface HudModelOptions {
  readonly world: ClientWorld
  readonly hudManager?: HudManager | null | undefined
  readonly predictor?: LocalMovementPredictor | null | undefined
  readonly automap?: AutomapView | null | undefined
  readonly skinService?: HudSkinServiceLike | null | undefined
  readonly onCommand?: ((cmd: ClientCommand, nowMs?: number) => void) | undefined
  /** Store price provider (D2Common #10107); required before a store opens. Production: `vendorPrice113c`. */
  readonly vendorPrice?: VendorPriceFn | undefined
  /** Repair-all cost provider (D2Common #10071); required before a store opens. Production: `vendorRepairAll113c`. */
  readonly vendorRepairAll?: VendorRepairAllFn | undefined
  /** Optional UI sound sink (e.g. sell sound 0xdd = 221 item_gold). */
  readonly playUiSound?: ((soundId: number) => void) | undefined
  /** Optional Automap overlay visibility provider (`minimap.visible`, `UI 0x0A`), distinct from reveal plugin mode. */
  readonly getAutomapVisible?: (() => boolean) | undefined
  /** Clock for the store click throttle (ms); defaults to `performance.now`. */
  readonly now?: (() => number) | undefined
}

export interface HudModelSnapshot {
  readonly charName: string
  /** `null` until the server assigns the class (MCP char list / `0x59` UnitAssign). */
  readonly charClass: CharClassId | null
  readonly classCode: CharacterClassCode | null
  readonly level: number
  readonly xp: number
  readonly hp: number
  readonly maxHp: number
  readonly mana: number
  readonly maxMana: number
  readonly stamina: number
  readonly maxStamina: number
  readonly str: number
  readonly dex: number
  readonly vit: number
  readonly ene: number
  readonly statPoints: number
  readonly skillPoints: number
  readonly gold: number
  readonly stashGold: number
  readonly leftSkillId: number
  readonly rightSkillId: number
  readonly isRunning: boolean
  readonly weaponSet: 0 | 1
  readonly inventoryCount: number
  readonly equippedCount: number
  readonly beltCount: number
  readonly stashCount: number
  readonly cubeCount: number
  readonly cursorItemId: number | null
  readonly unlockedWaypoints: readonly number[]
  /** Raw 32-bit `S2C 0x01 GameFlags` arena flags (`D2Client.dll [0x6fb9264c]`). */
  readonly arenaFlags: number
  /** Local player portal discovery bitmask (`S2C 0x5F`, `pPlayerData+0x2C`, `D2Common.#10073`/`#10187`). */
  readonly portalFlags: number
  readonly panels: Readonly<Record<string, boolean>>
}

export type HudTargetEventInput =
  | number
  | null
  | ServerEvent
  | {
      readonly type?: string | undefined
      readonly id?: number | undefined
      readonly unitId?: number | undefined
      readonly npcId?: number | undefined
      readonly npcUnitId?: number | undefined
      readonly unit?: { readonly id?: number | undefined } | undefined
    }

export type HudModelHostContext = HudModelContext &
  HudCommandSink & {
  /** @internal */
  unsubWorld: (() => void) | null
  /** @internal */
  boundHudInstance: HudManager | null
  /** @internal */
  pendingDirtyMask: number
  /** @internal */
  pendingTargetEventId: number | null
  /** @internal */
  pendingTargetAll: boolean
  /** @internal */
  hudBatchDepth: number
  suppressAutoSync: boolean
  readonly inSyncBatch: boolean
  onBncsChatCommand?: ((command: string) => void) | undefined

  /** @internal */
  handleAutoPartyEvent(ev: ServerEvent): void
  /** @internal */
  extractEventUnitId(ev: unknown): number | null
  /** @internal */
  syncPlayerQuestsFromWorld(): void
  /** @internal */
  notifySquelchToBncs(targetPlayerId: number, squelched: boolean): void
  /** @internal */
  bindHudCallbacks(hud: HudManager): void
  /** @internal */
  syncFromWorldImpl(hud: HudManager): void
  applyQuestEventToPlayerQuests(ev: ServerEvent): void
  clearArtisanWaitState(): void
  completeArtisanUi(uiId: 6 | 7, explicitNpcId?: number): void
  isFastPathMonsterEvent(ev: ServerEvent): boolean
  isFastPathMercOrPetEvent(ev: ServerEvent): 'merc' | 'pet' | null
  isFastPathVitalsEvent(ev: ServerEvent): boolean
  markDirty(mask: number, targetEventId?: number | null): void
  syncTargetMonsterFromWorld(evOrUnitId?: HudTargetEventInput): void
  syncMercAndPetsFromWorld(): void
  syncVitalsFromWorld(): void
  flushPendingHudSync(): void
  flushDeferredCombatStats(): boolean
  toggleAutomap(): void
  assignSkillHotkey(slot: number, hand: Hand, skillId: number, itemId?: number): void
  swapWeapons(): void
  mercItem(slot: number): void
  hireMerc(npcId: number, mercId: number): void
  partyAction(action: number, targetPlayerId: number): void
  setHostile(targetPlayerId: number, hostile: boolean | number, button?: number): boolean
  clickButton(buttonId: number, complement?: number): void
  confirmQuestReward(itemId: number, explicitNpcId?: number): void
  replayQuestSpeech(speechKey: string): void
  npcEntityAction(action: number, npcId: number, complement?: number): void
  handleNpcMenuAction(actionId: string, npcId?: number, descriptor?: TownNpcServiceDescriptor): void
  closeActiveNpcPanel(): void
}
