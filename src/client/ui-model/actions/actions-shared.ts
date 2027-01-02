/**
 * Shared NPC/store/item lookup helpers and transaction constants for HUD command actions.
 */

import { getTownNpcDescriptorByHcIdx } from '../../../common/units/npc-table.ts'
import type { TownNpcServiceDescriptor } from '../../../common/units/npc-table.ts'
import type { ItemData } from '../../../netproto/index.ts'
import type { HudClientWorldCompat, HudModelContext } from '../hud-model-context.ts'
import type { VendorPriceContext, VendorPriceFn, VendorRepairAllFn } from '../vendor-price.ts'

/**
 * D2Client `0x6faf6f5c..0x6faf6fa5` Repair All button throttle (`0x7d0` = 2000 ms on `[0x6fbd3484]`).
 * Guarded by `mov eax, ds:0x6fbcbc90; test eax, eax; je 0x6faf6fac` (`g_bIsRepairAll`, set to 1
 * only at `0x6fb475c8..0x6fb475d9` for button `0x12`); buy (`0x32`), sell (`0x33`), and single-item
 * repair (`0x35` with `0x6fbcbc90 == 0`) jump to `0x6faf6fac` and bypass this cooldown (#1304).
 */
export const NPC_TRADE_THROTTLE_MS = 2000

/**
 * S2C `0x2A` NPCTransaction result -> `string.tbl` key of the message D2Client shows (indices 3356..3363).
 * Results 0 (buy), 1 (sell) and 2 (repair all) succeed silently; any other unknown code shows TransactionResults9.
 */
export function npcTransactionMessageKey(result: number): string | null {
  switch (result) {
    case 0:
    case 1:
    case 2:
    case 3:
    case 4:
    case 5:
    case 6:
      return null
    case 7:
    case 8:
      return 'TransactionResults6' // 3358
    case 10:
      return 'TransactionResults4' // 3356
    case 11:
      return 'TransactionResults8' // 3360
    case 12:
      return 'TransactionResults10' // 3362 (0x0D22)
    case 15:
      return 'TransactionResults11' // 3363 (0x0D23)
    case 16:
      return 'TransactionResults5' // 3357 (0x0D1D)
    default:
      // D2Client.dll 0x6FAFB59C[7] -> 0x6FAFB492 & 0x6FAFB86C[7] -> 0x6FAFB75E:
      // results 9, 13, 14, and unknown codes all map to TBL 0x0D21 ('TransactionResults9').
      return 'TransactionResults9' // 3361 (0x0D21)
  }
}

/** Sound D2Client plays on a successful sell (S2C 0x2A result 1, 0x6fafb606 -> 0xdd = 221 item_gold). */
export const NPC_SELL_SOUND_ID = 0xdd

/** `UnitType` id of monsters / NPCs in `UnitRef`. */
export const UNIT_TYPE_MONSTER = 1

export function npcDescriptorImpl(model: HudModelContext, npcId: number): TownNpcServiceDescriptor | undefined {
  return getTownNpcDescriptorByHcIdx(model.npcClassOf(npcId))
}

export function tryNpcDescriptorImpl(model: HudModelContext, npcId: number): TownNpcServiceDescriptor | undefined {
  const unit = model.world.getUnit('monster', npcId)
  return unit ? getTownNpcDescriptorByHcIdx(unit.classId) : undefined
}

export function npcClassOfImpl(model: HudModelContext, npcId: number): number {
  const unit = model.world.getUnit('monster', npcId)
  if (!unit) throw new Error(`HudModel: NPC unit #${npcId} is not in the world`)
  return unit.classId
}

export function priceContextImpl(model: HudModelContext, npcId: number): VendorPriceContext {
  return { world: model.world, npcClass: model.npcClassOf(npcId) }
}

export function requireVendorPriceImpl(model: HudModelContext): VendorPriceFn {
  if (!model.priceProvider) throw new Error('HudModel: no vendorPrice provider (HudModelOptions.vendorPrice)')
  return model.priceProvider
}

export function requireVendorRepairAllImpl(model: HudModelContext): VendorRepairAllFn {
  if (!model.repairAllProvider) throw new Error('HudModel: no vendorRepairAll provider (HudModelOptions.vendorRepairAll)')
  return model.repairAllProvider
}

export function requireOpenStoreImpl(
  model: HudModelContext,
  action: string,
): { npcId: number; gamble: boolean; ctx: VendorPriceContext } {
  const npc = model.world.npcInteraction
  if (npc.npcId === null || (npc.window !== 'trade' && npc.window !== 'gamble')) {
    throw new Error(`HudModel.${action}: no store window is open`)
  }
  return { npcId: npc.npcId, gamble: npc.window === 'gamble', ctx: model.priceContext(npc.npcId) }
}

export function isThrottledImpl(model: HudModelContext, action: string): boolean {
  const t = model.now()
  const last = model.lastNpcActionAt.get(action)
  if (last !== undefined && t - last < NPC_TRADE_THROTTLE_MS) return true
  model.lastNpcActionAt.set(action, t)
  return false
}

export function requirePlayerItemImpl(model: HudModelContext, itemId: number, action: string): ItemData {
  const c = model.world.containers
  const item = c.inventory.get(itemId) ?? c.equipment.get(itemId) ?? (c.cursor?.id === itemId ? c.cursor : undefined)
  if (!item) throw new Error(`HudModel.${action}: item #${itemId} is not carried by the player`)
  return item
}

export function playerItemModeImpl(model: HudModelContext, item: ItemData): number {
  const c = model.world.containers
  if (c.cursor?.id === item.id || item.container === 'cursor' || item.location === 4) {
    return 4
  }
  if (c.equipment.has(item.id) || item.container === 'equipment' || item.location === 1) {
    return 1
  }
  return 0
}

export function findWorldItemImpl(model: HudModelContext, itemId: number): ItemData | undefined {
  return (
    model.world.containers.allById.get(itemId) ??
    (model.world as HudClientWorldCompat).items?.get?.(itemId) ??
    model.world.containers.inventory.get(itemId) ??
    model.world.containers.equipment.get(itemId) ??
    model.world.containers.stash.get(itemId) ??
    model.world.containers.cube.get(itemId) ??
    model.world.containers.tradeSelf?.get?.(itemId) ??
    model.world.containers.tradePartner?.get?.(itemId) ??
    (model.world.containers.cursor?.id === itemId ? model.world.containers.cursor : undefined)
  )
}
