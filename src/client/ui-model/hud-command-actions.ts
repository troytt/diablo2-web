/**
 * HUD Command Actions (`src/client/ui-model/hud-command-actions.ts`).
 *
 * Implements `HudCommandSink` and NPC, inventory, belt, waypoint, quest, party, and artisan
 * command dispatchers operating on `HudModel` context.
 *
 * Zero imports from `src/netproto/{bncs,mcp,d2gs,crypto}/**` — consumes only `src/netproto/index.ts`.
 */

import { isTownLevel } from '../../common/world/scene-population.ts'
import {
  isNpcIntroMessageId,
  resolveNpcIntroMsgIdByTblKey,
} from '../../common/data/canonical-npc-dialog-table.ts'
import { doesNpcOwnIntroStringId113c } from '../../common/audio/npc-speech-113c.ts'
import {
  getTownNpcDescriptorByHcIdx,
  NPC_CANONICAL_INTRO_KEYS,
  type TownNpcServiceDescriptor,
} from '../../common/units/npc-table.ts'
import { ClickButtonId } from '../../netproto/index.ts'
import { resolveItemDropSoundId113c } from '../audio/item-drop-sound-113c.ts'
import type { ClientCommand, Hand, ItemData } from '../../netproto/index.ts'
import { lookupTbl, requireTbl } from '../i18n/lang.ts'
import { townPortalSource } from '../input/town-portal.ts'
import { resolveCubeQuestDifficultyMismatchHint113c } from '../world/quest-item-difficulty-qol.ts'
import { BELT_COLS } from '../ui/belt.ts'
import type { BaseStatKey } from '../ui/character-sheet.ts'
import { decideUiOpen113c, UI_113C } from '../ui/ui-policy-113c.ts'
import type { HudCommandSink } from '../ui/hud-manager.ts'
import type { EquipSlotId } from '../ui/inventory.ts'
import { GAMBLE_NPC_CLASS_IDS, getActQuests } from '../ui/world-panels.ts'
import { STAT_KEY_TO_D2_STAT_ID } from './hud-item-adapter.ts'
import { EQUIP_SLOT_TO_BODY_LOC } from './hud-skill-bonuses.ts'
import type { VendorPriceContext, VendorPriceFn, VendorRepairAllFn } from './vendor-price.ts'

export type { HudCommandSink }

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

const RED_TEXT = 1
const ARTISAN_NAMES: Readonly<Record<number, string>> = { 154: 'Charsi', 511: 'Larzuk', 512: 'Anya' }
const ARTISAN_WINDOWS = new Set(['imbue', 'add_sockets', 'personalize'])

const EQUIP_SLOT_ALIAS_MAP: Readonly<Record<string, number>> = {
  ...EQUIP_SLOT_TO_BODY_LOC,
  head: 1,
  neck: 2,
  torso: 3,
  rightHand: 4,
  leftHand: 5,
  rightRing: 6,
  leftRing: 7,
  feet: 9,
  hands: 10,
  altRightHand: 11,
  altLeftHand: 12,
} as const

const QUEST_ITEM_CODES = new Set([
  'box', 'leg', 'hfh', 'hst', 'msf', 'vip', 'j34', 'g34', 'xyz', 'g33', 'd33', 'bbb',
  'qey', 'qhr', 'qbr', 'qf1', 'qf2', 'mss', 'ice', 'tr1', 'tr2', 'bbr', 'bkd', 'bks',
  'hdm', 'ass', 'std', 'dhn', 'bey', 'mbr', 'toa', 'tes', 'ceh', 'bet', 'fed',
])

export function npcDescriptorImpl(model: any, npcId: number): TownNpcServiceDescriptor | undefined {
  return getTownNpcDescriptorByHcIdx(model.npcClassOf(npcId))
}

export function tryNpcDescriptorImpl(model: any, npcId: number): TownNpcServiceDescriptor | undefined {
  const unit = model.world.getUnit('monster', npcId)
  return unit ? getTownNpcDescriptorByHcIdx(unit.classId) : undefined
}

export function npcClassOfImpl(model: any, npcId: number): number {
  const unit = model.world.getUnit('monster', npcId)
  if (!unit) throw new Error(`HudModel: NPC unit #${npcId} is not in the world`)
  return unit.classId
}

export function priceContextImpl(model: any, npcId: number): VendorPriceContext {
  return { world: model.world, npcClass: model.npcClassOf(npcId) }
}

export function requireVendorPriceImpl(model: any): VendorPriceFn {
  if (!model.priceProvider) throw new Error('HudModel: no vendorPrice provider (HudModelOptions.vendorPrice)')
  return model.priceProvider
}

export function requireVendorRepairAllImpl(model: any): VendorRepairAllFn {
  if (!model.repairAllProvider) throw new Error('HudModel: no vendorRepairAll provider (HudModelOptions.vendorRepairAll)')
  return model.repairAllProvider
}

export function requireOpenStoreImpl(
  model: any,
  action: string,
): { npcId: number; gamble: boolean; ctx: VendorPriceContext } {
  const npc = model.world.npcInteraction
  if (npc.npcId === null || (npc.window !== 'trade' && npc.window !== 'gamble')) {
    throw new Error(`HudModel.${action}: no store window is open`)
  }
  return { npcId: npc.npcId, gamble: npc.window === 'gamble', ctx: model.priceContext(npc.npcId) }
}

export function isThrottledImpl(model: any, action: string): boolean {
  const t = model.now()
  const last = model.lastNpcActionAt.get(action)
  if (last !== undefined && t - last < NPC_TRADE_THROTTLE_MS) return true
  model.lastNpcActionAt.set(action, t)
  return false
}

export function requirePlayerItemImpl(model: any, itemId: number, action: string): ItemData {
  const c = model.world.containers
  const item = c.inventory.get(itemId) ?? c.equipment.get(itemId) ?? (c.cursor?.id === itemId ? c.cursor : undefined)
  if (!item) throw new Error(`HudModel.${action}: item #${itemId} is not carried by the player`)
  return item
}

export function playerItemModeImpl(model: any, item: ItemData): number {
  const c = model.world.containers
  if (c.cursor?.id === item.id || item.container === 'cursor' || item.location === 4) {
    return 4
  }
  if (c.equipment.has(item.id) || item.container === 'equipment' || item.location === 1) {
    return 1
  }
  return 0
}

export function findWorldItemImpl(model: any, itemId: number): ItemData | undefined {
  return (
    model.world.containers.allById.get(itemId) ??
    (model.world as any).items?.get?.(itemId) ??
    model.world.containers.inventory.get(itemId) ??
    model.world.containers.equipment.get(itemId) ??
    model.world.containers.stash.get(itemId) ??
    model.world.containers.cube.get(itemId) ??
    model.world.containers.tradeSelf?.get?.(itemId) ??
    model.world.containers.tradePartner?.get?.(itemId) ??
    (model.world.containers.cursor?.id === itemId ? model.world.containers.cursor : undefined)
  )
}

/**
 * Minimum spacing (ms) between consecutive `AddSkillPoint (0x3B)` packets in a `Shift+Click` +5 batch.
 * Must exceed `C2S_IDENTICAL_DEDUPE_DEFAULT_WINDOW_MS_113C` (`0xc8 = 200 ms`) because `0x3B` carries no
 * wire count byte and identical repeats inside 200 ms are dropped at `D2Client 0x6fac4446`.
 */
export const SKILL_BATCH_INTERVAL_MS = 205

export interface PendingSkillBatch {
  skillId: number
  remaining: number
  lastSentAtMs: number
  nextSendAtMs: number
}

export function allocateStatImpl(model: any, key: BaseStatKey, count?: number): boolean {
  const statId = STAT_KEY_TO_D2_STAT_ID[key]
  if (count !== undefined && count > 1) {
    model.emitCommand({ type: 'AddStatPoint', statId, count })
  } else {
    model.emitCommand({ type: 'AddStatPoint', statId })
  }
  return true
}

export function allocateSkillImpl(model: any, skillId: number, count?: number): boolean {
  const safeCount = count !== undefined && Number.isFinite(count) ? Math.max(1, Math.trunc(count)) : 1
  const pending = model.pendingSkillBatch as PendingSkillBatch | null | undefined
  if (pending && pending.remaining > 0) {
    if (safeCount > 1 || pending.skillId === skillId) {
      return false
    }
    const unspent = model.world?.self?.skillPoints
    if (typeof unspent === 'number' && unspent - pending.remaining <= 0) {
      return false
    }
  }
  const nowMs =
    typeof model.lastTickNowMs === 'number'
      ? model.lastTickNowMs
      : typeof model.now === 'function'
        ? model.now()
        : performance.now()
  if (model.world) {
    model.world.waitingForSkillUpdate = true
  }
  if (model.hudManager?.skillTree) {
    model.hudManager.skillTree.pendingAllocationLock = true
  }
  model.emitCommand({ type: 'AddSkillPoint', skillId }, nowMs)
  if (safeCount > 1) {
    model.pendingSkillBatch = {
      skillId,
      remaining: safeCount - 1,
      lastSentAtMs: nowMs,
      nextSendAtMs: nowMs + SKILL_BATCH_INTERVAL_MS,
    } satisfies PendingSkillBatch
  }
  return true
}

export function tickSkillBatchAllocationImpl(model: any, nowMs: number): void {
  model.lastTickNowMs = nowMs
  const batch = model.pendingSkillBatch as PendingSkillBatch | null | undefined
  if (!batch || batch.remaining <= 0) {
    model.pendingSkillBatch = null
    return
  }
  if (nowMs < batch.lastSentAtMs) {
    // Clock jumped backwards (e.g. deterministic test clock starting below performance.now()): rebase.
    batch.lastSentAtMs = nowMs
    batch.nextSendAtMs = nowMs + SKILL_BATCH_INTERVAL_MS
    return
  }
  if (nowMs < batch.nextSendAtMs) return
  const unspent = model.world?.self?.skillPoints
  if (typeof unspent === 'number' && unspent <= 0) {
    model.pendingSkillBatch = null
    return
  }
  const tree = model.hudManager?.skillTree
  if (tree && typeof tree.canAllocate === 'function' && !tree.canAllocate(batch.skillId)) {
    model.pendingSkillBatch = null
    return
  }
  model.emitCommand({ type: 'AddSkillPoint', skillId: batch.skillId }, nowMs)
  batch.remaining -= 1
  batch.lastSentAtMs = nowMs
  batch.nextSendAtMs = nowMs + SKILL_BATCH_INTERVAL_MS
  if (batch.remaining <= 0) {
    model.pendingSkillBatch = null
  }
}

function resolveChargedItemIdForSkill(model: any, skillId: number, itemId = 0xffffffff): number {
  const hotkeys = model.hudManager?.hotkeys as
    | { resolveSkillOwnerItemId?: (skillId: number, itemId?: number) => number | undefined }
    | undefined
  if (typeof hotkeys?.resolveSkillOwnerItemId === 'function') {
    // Issue #289: the player's own skill and an item's charged copy are separate owners. An explicit item GUID
    // stays on that item while it has charges; otherwise the learned skill wins (`0xFFFFFFFF`), and only a
    // skill that is not natively available falls back to a live charged copy.
    const requested = itemId === undefined || itemId === 0xffffffff ? undefined : itemId >>> 0
    return (hotkeys.resolveSkillOwnerItemId(skillId, requested) ?? 0xffffffff) >>> 0
  }
  if (itemId !== undefined && itemId !== 0xffffffff) return itemId >>> 0
  const available = model.hudManager?.hotkeys?.availableSkills as
    | readonly {
        readonly skillId: number
        readonly isItemSkill?: boolean
        readonly itemId?: number
        readonly charges?: number
      }[]
    | undefined
  if (available) {
    const itemEntry = available.find(
      (s) =>
        s.skillId === skillId &&
        s.isItemSkill &&
        (s.charges ?? 0) > 0 &&
        s.itemId !== undefined &&
        s.itemId !== 0xffffffff,
    )
    if (itemEntry?.itemId !== undefined) {
      return itemEntry.itemId >>> 0
    }
  }
  return 0xffffffff
}

function isClientSkillSelectable(model: any, skillId: number, itemId = 0xffffffff): boolean {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
    return false
  }
  if (skillId === 0) return true
  const self = model.world?.self
  const available = model.hudManager?.hotkeys?.availableSkills as
    | readonly {
        readonly skillId: number
        readonly level?: number
        readonly charges?: number
        readonly isItemSkill?: boolean
      }[]
    | undefined
  if (available && available.length > 0) {
    const match = available.find(
      (s) =>
        s.skillId === skillId &&
        (s.charges !== undefined ? s.charges > 0 : (s.level ?? 0) > 0),
    )
    if (match) return true
    if (
      self?.skillEntries?.has(skillId) ||
      self?.skillCharges?.has(skillId) ||
      self?.skillQuantities?.has(skillId) ||
      model.lastEquipmentChargedSkills?.has(skillId)
    ) {
      return false
    }
  }
  if (self?.skillCharges?.has(skillId) || self?.skillQuantities?.has(skillId)) {
    const ch = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
    if (ch > 0) return true
    const entry = self?.skillEntries?.get(skillId)
    const eff = entry ? (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0) : 0
    if (eff <= 0) return false
  }
  if (self?.skillEntries?.has(skillId)) {
    const entry = self.skillEntries.get(skillId)!
    const eff = (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)
    const charges = Math.max(self.skillCharges?.get(skillId) ?? 0, self.skillQuantities?.get(skillId) ?? 0)
    if (eff <= 0 && charges <= 0 && (itemId === undefined || itemId === 0xffffffff)) {
      return false
    }
  }
  return true
}

export function selectSkillImpl(model: any, hand: Hand, skillId: number, itemId = 0xffffffff): void {
  const resolvedItemId = resolveChargedItemIdForSkill(model, skillId, itemId)
  if (!isClientSkillSelectable(model, skillId, resolvedItemId)) return
  model.emitCommand({ type: 'SelectSkill', hand, skill: skillId, itemId: resolvedItemId })
}

export function assignSkillHotkeyImpl(
  model: any,
  slot: number,
  hand: Hand,
  skillId: number,
  itemId = 0xffffffff,
): void {
  if (!Number.isInteger(slot) || slot < 0 || slot > 15) return
  const isUnbind = skillId === 0xffff || skillId === 0x7fff || skillId < 0
  const resolvedItemId = isUnbind ? 0xffffffff : resolveChargedItemIdForSkill(model, skillId, itemId)
  if (!isUnbind && !isClientSkillSelectable(model, skillId, resolvedItemId)) return
  model.hadWorldSkillHotkeys = true
  model.world.assignSkillHotkey(slot, hand, skillId, resolvedItemId)
  if (model.hudManager?.hotkeys) {
    const key = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
    if (isUnbind) {
      model.hudManager.hotkeys.bindings.delete(key)
    } else {
      model.hudManager.hotkeys.bindHotkey(key, hand, skillId, resolvedItemId)
    }
  }
  model.emitCommand({ type: 'AssignSkillHotkey', slot, hand, skill: skillId, itemId: resolvedItemId })
}

export function activateSkillHotkeyImpl(model: any, slot: number): boolean {
  if (!Number.isInteger(slot) || slot < 0 || slot > 15) return false
  if (model.world?.isSelfDead || model.world?.isDead) return false
  const key = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
  const worldBinding = model.world.skillHotkeys.get(slot)
  if (worldBinding && worldBinding.skill >= 0 && worldBinding.skill !== 0xffff) {
    // D2Client.dll 0x6FAED5B0: return immediately without deleting slot when temporarily unavailable
    // (e.g. swapped off CtA / Teleport staff, 0 charges, temporary unequip).
    if (!isClientSkillSelectable(model, worldBinding.skill, worldBinding.itemId ?? 0xffffffff)) {
      return false
    }
    model.lastSelectedHotkeySlot = slot
    if (model.hudManager?.hotkeys) model.hudManager.hotkeys.lastSelectedSlot = slot
    model.selectSkill(worldBinding.hand, worldBinding.skill, worldBinding.itemId ?? 0xffffffff)
    return true
  }
  const hudBinding = model.hudManager?.hotkeys.bindings.get(key)
  if (hudBinding && hudBinding.skillId >= 0 && hudBinding.skillId !== 0xffff) {
    const resolvedItemId = hudBinding.itemId ?? 0xffffffff
    if (!isClientSkillSelectable(model, hudBinding.skillId, resolvedItemId)) {
      return false
    }
    model.lastSelectedHotkeySlot = slot
    if (model.hudManager?.hotkeys) model.hudManager.hotkeys.lastSelectedSlot = slot
    model.selectSkill(hudBinding.side, hudBinding.skillId, resolvedItemId)
    return true
  }
  return false
}

export function cycleBoundSkillsImpl(model: any, step: -1 | 1): boolean {
  // 0x6faea8e0 / 0x6faea8c0 / 0x6faed6d0: no skill cycling while the player is dead ([player+0x10] == 0x11).
  if (model.world?.isSelfDead || model.world?.isDead) return false
  const dir = step > 0 ? 1 : -1
  let count = Math.abs(step) || 1
  const currentRightSkill = model.world.self.rightSkill || model.hudManager?.hotkeys.rightSkillId || 0

  const resolveSlotBinding = (
    slot: number,
  ): { hand: Hand; skillId: number; itemId: number; key: string } | null => {
    const wb = model.world.skillHotkeys.get(slot)
    const key = slot < 8 ? `F${slot + 1}` : `SKILL${slot + 1}`
    const hb = model.hudManager?.hotkeys.bindings.get(key)
    const hand: Hand | undefined = wb?.hand ?? hb?.side
    const skillId = wb?.skill ?? hb?.skillId
    if (!hand || skillId === undefined || skillId < 0 || skillId === 0xffff || skillId === 0x7fff) {
      return null
    }
    return { hand, skillId, itemId: wb?.itemId ?? hb?.itemId ?? 0xffffffff, key }
  }

  let startSlot: number =
    typeof model.lastSelectedHotkeySlot === 'number'
      ? model.lastSelectedHotkeySlot & 0x0f
      : (model.hudManager?.hotkeys?.lastSelectedSlot ?? 0) & 0x0f
  const startEntry = resolveSlotBinding(startSlot)
  if (!startEntry || startEntry.hand !== 'right' || startEntry.skillId !== currentRightSkill) {
    for (let s = 0; s < 16; s++) {
      const e = resolveSlotBinding(s)
      if (e && e.hand === 'right' && e.skillId === currentRightSkill) {
        startSlot = s
        break
      }
    }
  }

  // 0x6FAED6D0: step edi = (startSlot + dir) mod 16 up to 16 times across right-hand slots ([0x6fbc9e20] == 0).
  let matchedSlot = -1
  let matchedEntry: { hand: Hand; skillId: number; itemId: number; key: string } | null = null
  let edi = startSlot + dir
  for (let ebx = 0; ebx < 16; ebx++) {
    if (edi < 0) edi = 15
    else if (edi >= 16) edi = 0
    const entry = resolveSlotBinding(edi)
    if (entry && entry.hand === 'right') {
      // D2Client.dll 0x6FAED6D0: skip temporarily unavailable slots WITHOUT deleting any binding.
      if (isClientSkillSelectable(model, entry.skillId, entry.itemId)) {
        matchedSlot = edi
        matchedEntry = entry
        count -= 1
        if (count === 0) break
      }
    }
    edi += dir
  }

  if (matchedSlot === -1 || !matchedEntry) return false
  model.lastSelectedHotkeySlot = matchedSlot
  if (model.hudManager?.hotkeys) model.hudManager.hotkeys.lastSelectedSlot = matchedSlot
  model.selectSkill('right', matchedEntry.skillId, matchedEntry.itemId)
  return true
}

export function autoBeltItemImpl(model: any, itemId: number): boolean {
  if (!Number.isFinite(itemId) || itemId <= 0) return false
  // 1.13c D2Client.dll 0x6fb46ff8 / 0x6fb47000: play item_pickup (235) and emit C2S 0x63 ItemToBelt.
  model.uiSound?.(235)
  model.hudManager?.onPlayUiSound?.(235)
  model.world.pushSoundRequest?.({ soundId: 235 })
  model.emitCommand({ type: 'ItemToBelt', itemId: itemId >>> 0 })
  return true
}

/** `D2Client.dll 0x6FB31D04` (`push 0xc` -> `0x6FB31A90`): 12-frame (480 ms at 25 fps) belt-use pending TTL. */
export const BELT_USE_PENDING_TTL_MS_113C = 480

interface PendingBeltUseEntry113c {
  readonly itemId: number
  readonly expiresAtMs: number
}

export function useBeltSlotImpl(model: any, slotIndex: number, shift = false): boolean {
  if (!Number.isFinite(slotIndex) || slotIndex < 0 || slotIndex >= 16) return false
  // D2Client.dll 0x6FAEC8E0..0x6FAEC9DD (`UseBeltSlot1..4`): blocked while player is dead (`mode == 0x11`).
  if (model.world?.isSelfDead || model.world?.self?.mode === 17) return false
  // D2Client.dll 0x6FAD9997..0x6FAD99A5: in Classic (`bExpansion == 0`), clear `shift = 0`.
  const effectiveShift = model.world?.expansion === false ? false : Boolean(shift)
  // D2Client.dll 0x6FAD99A8 (`D2Common.#11017`): reject belt use while holding a cursor item.
  if (
    model.world?.containers?.cursor != null ||
    model.hudManager?.inventory?.cursorItem != null
  ) {
    return false
  }
  // D2Client.dll 0x6FAD99B5 (`UI[9]` GameMenu): reject belt use while Escape menu is open.
  if (model.hudManager?.escapeMenuOpen) {
    return false
  }
  // D2Client.dll 0x6FAD99E8 (`D2Common.#10455(pInventory, col)`): look up ONLY exact `slotIndex`
  // (bottom row `0..3` for hotkeys 1..4), NEVER scanning upper rows `1..3` when row 0 is empty.
  const bySlot = model.world.containers.beltBySlot?.get(slotIndex)
  const beltItems: ItemData[] = [...model.world.containers.belt.values()]
  const getSlot = (it: ItemData): number => it.gridX ?? it.x ?? 0
  const beltItem = bySlot ?? beltItems.find((it) => getSlot(it) === slotIndex)
  if (!beltItem) return false
  // D2Client.dll 0x6FAD9A31..0x6FAD9A49 -> 0x6FB31CB0 / 0x6FB31CE0 (`push 0xc` = 12 frames = 480 ms):
  // per-column pending lock prevents duplicate C2S 0x26 for the same bottom-row item, expiring automatically
  // after 480 ms if the server rejects or drops the packet, or earlier once belt state changes / on InitUI.
  const nowMs = typeof model.now === 'function' ? model.now() : performance.now()
  if (slotIndex < BELT_COLS) {
    const pendingByCol: (PendingBeltUseEntry113c | null)[] = (model._pendingBeltUseByCol ??= [
      null,
      null,
      null,
      null,
    ])
    const pendingEntry = pendingByCol[slotIndex]
    if (pendingEntry !== null && pendingEntry !== undefined) {
      if (nowMs >= pendingEntry.expiresAtMs) {
        pendingByCol[slotIndex] = null
      } else if (pendingEntry.itemId === beltItem.id) {
        return false
      }
    }
  }
  if (effectiveShift) {
    // 1.13c D2Client.dll 0x6fad9a56..0x6fad9b0b:
    // Requires a living mercenary (`0x6fad9a6a`); mercenaries only accept healing ('healpotion')
    // and rejuvenation ('rejuvpotion') potions. Mana, Stamina, Antidote, and Thawing potions are
    // rejected with speech 0x55 ("I can't use that").
    const merc = model.world.merc ?? model.hudManager?.merc
    if (!merc || merc.isDead) {
      return false
    }
    const code = (beltItem.code ?? '').trim().toLowerCase()
    const isMercConsumable = /^(hp[1-5]|hpo|hpf|rvs|rvl)$/.test(code)
    const mercClassId = merc.classId ?? merc.hcIdx ?? 0
    if (!isMercConsumable) {
      const cantUseSoundId = mercClassId === 271 ? 4612 : 4616
      if (model.uiSound) model.uiSound(cantUseSoundId)
      else model.hudManager?.onPlayUiSound?.(cantUseSoundId)
      model.world.pushSoundRequest?.({ soundId: cantUseSoundId })
      return false
    }
    const thanksSoundId = mercClassId === 271 ? 4615 : 4625
    if (model.uiSound) model.uiSound(thanksSoundId)
    else model.hudManager?.onPlayUiSound?.(thanksSoundId)
    model.world.pushSoundRequest?.({ soundId: thanksSoundId })
    if (slotIndex < BELT_COLS) {
      const pendingByCol: (PendingBeltUseEntry113c | null)[] = (model._pendingBeltUseByCol ??= [
        null,
        null,
        null,
        null,
      ])
      pendingByCol[slotIndex] = {
        itemId: beltItem.id,
        expiresAtMs: nowMs + BELT_USE_PENDING_TTL_MS_113C,
      }
    }
    model.emitCommand({
      type: 'BeltUse',
      itemId: beltItem.id >>> 0,
      useOnMerc: 1,
    })
  } else {
    if (slotIndex < BELT_COLS) {
      const pendingByCol: (PendingBeltUseEntry113c | null)[] = (model._pendingBeltUseByCol ??= [
        null,
        null,
        null,
        null,
      ])
      pendingByCol[slotIndex] = {
        itemId: beltItem.id,
        expiresAtMs: nowMs + BELT_USE_PENDING_TTL_MS_113C,
      }
    }
    model.emitCommand({
      type: 'BeltUse',
      itemId: beltItem.id >>> 0,
      shift: false,
    })
  }
  return true
}

export function swapEquipItemImpl(model: any, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swap2HandedItemImpl(model: any, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap2Handed', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swap2HandedDualImpl(model: any, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap2HandedDual', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swapContainerItemImpl(
  model: any,
  cursorItemId: number,
  targetItemId: number,
  x: number,
  y: number,
  _container?: number,
): void {
  if (
    !Number.isFinite(cursorItemId) ||
    cursorItemId <= 0 ||
    !Number.isFinite(targetItemId) ||
    targetItemId <= 0
  ) {
    return
  }
  if (x < 0 || y < 0) return
  model.emitCommand({
    type: 'SwapContainerItem',
    cursorItemId: cursorItemId >>> 0,
    targetItemId: targetItemId >>> 0,
    replacedItemId: targetItemId >>> 0,
    x: x >>> 0,
    y: y >>> 0,
  })
}

export function putBeltItemImpl(model: any, itemId: number, slot: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(slot) || slot < 0 || slot >= 16) return
  model.emitCommand({ type: 'BeltPut', itemId: itemId >>> 0, slot: slot >>> 0 })
}

export function removeBeltItemImpl(model: any, itemId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0) return
  model.emitCommand({ type: 'BeltRemove', itemId: itemId >>> 0 })
}

export function swapBeltItemImpl(model: any, cursorItemId: number, beltItemId: number): void {
  if (!Number.isFinite(cursorItemId) || cursorItemId <= 0 || !Number.isFinite(beltItemId) || beltItemId <= 0) return
  model.emitCommand({ type: 'BeltSwap', cursorItemId: cursorItemId >>> 0, beltItemId: beltItemId >>> 0 })
}

export function identifyItemImpl(model: any, itemId: number, scrollId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(scrollId) || scrollId <= 0) return
  model.emitCommand({ type: 'IdentifyItem', itemId: itemId >>> 0, scrollId: scrollId >>> 0 })
}

export function socketItemImpl(model: any, itemId: number, targetItemId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(targetItemId) || targetItemId <= 0) return
  const targetItem = model.findWorldItem(targetItemId)
  if (targetItem) {
    const maxSockets = (targetItem as any).sockets ?? targetItem.totalSockets ?? 0
    if (maxSockets > 0) {
      const used = model.world.containers.sockets.get(targetItemId)?.length ?? 0
      if (used >= maxSockets) return
    }
  }
  model.emitCommand({ type: 'SocketItem', itemId: itemId >>> 0, targetItemId: targetItemId >>> 0 })
}

export function scrollToBookImpl(model: any, scrollId: number, bookId: number): void {
  if (!Number.isFinite(scrollId) || scrollId <= 0 || !Number.isFinite(bookId) || bookId <= 0) return
  const scroll = model.findWorldItem(scrollId)
  const book = model.findWorldItem(bookId)
  if (scroll && book) {
    const sCode = scroll.code.trim()
    const bCode = book.code.trim()
    const compatible = (sCode === 'isc' && bCode === 'ibk') || (sCode === 'tsc' && bCode === 'tbk')
    if (!compatible) return
  }
  model.emitCommand({ type: 'ScrollToBook', scrollId: scrollId >>> 0, bookId: bookId >>> 0 })
}

export function playNpcMessageImpl(model: any, classId: number): void {
  if (!Number.isFinite(classId) || classId < 0) return
  const id = classId & 0xffff
  model.emitCommand({
    type: 'PlayNpcMessage',
    classId: id,
  })
}

export function questMessageImpl(model: any, npcId: number, messageId = 0): void {
  if (!Number.isFinite(npcId) || (npcId <= 0 && (npcId >>> 0) !== 0xffffffff)) return
  model.emitCommand({ type: 'QuestMessage', npcId: npcId >>> 0, messageId: messageId >>> 0 })
}

export function npcEntityActionImpl(model: any, action: number, npcId: number, complement = 0): void {
  if (!Number.isFinite(npcId) || npcId <= 0) return
  model.emitCommand({
    type: 'NpcEntityAction',
    action: action | 0,
    npcId: npcId >>> 0,
    complement: complement >>> 0,
  })
}

export function hireMercImpl(model: any, npcId: number, mercId: number): void {
  if (!Number.isFinite(npcId) || npcId <= 0 || !Number.isFinite(mercId) || mercId <= 0) return
  // Issue #994: Hiring a new mercenary (C2S 0x36 MercHire) replaces any existing mercenary
  // ("This Mercenary will replace your current one.") and destroys its inventory on D2GS without
  // sending per-item 0x9D Unequip packets. Clear client-side mercenary equipment & cached HUD state.
  model.world?.containers?.clearMerc?.()
  model.cachedMercEquipped = null
  model.cachedMercEquipment = null
  if (model.world?.merc) {
    model.world.merc.exp = undefined
    model.world.merc.stats?.clear?.()
  }
  model.emitCommand({ type: 'MercHire', npcId: npcId >>> 0, mercId: mercId >>> 0 })
  if (model.hudManager) {
    if (model.hudManager.leftPanel === 'hire') {
      model.hudManager.leftPanel = 'none'
    }
    const wp = model.hudManager.worldPanels as any
    if (wp?.activePanel === 'hire') {
      wp.activePanel = 'none'
    }
    if (wp) {
      wp.hoveredMercItem = null
    }
  }
  // D2Client.dll 0x6faf7570 / 0x6faf90f0 -> 0x6faf7b20: send C2S 0x30 NpcCancel when closing
  // the Hire dialog so D2Game SCMD_NpcCancel (0x6fced480) clears pPlayer->bInteracting;
  // otherwise SCMD_MercItem (0x6fcf0bc0 @ 0x6fcf0bea) rejects all subsequent C2S 0x61 MercItem packets.
  model.cancelNpcSession(npcId >>> 0)
}

export function resurrectMercImpl(model: any, npcId?: number): void {
  const resolvedNpcId =
    npcId ??
    model.world.npcInteraction.npcId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ??
    (model.hudManager?.worldPanels as any)?.activeNpcId ??
    0
  if (!Number.isFinite(resolvedNpcId) || resolvedNpcId <= 0) return
  model.emitCommand({ type: 'MercResurrect', npcId: resolvedNpcId >>> 0 })
  // D2Client.dll 0x6faf8dd0 -> 0x6faf8150 -> 0x6faf7b20: send C2S 0x30 NpcCancel after MercResurrect (0x62)
  // so D2Game SCMD_NpcCancel (0x6fced480) clears pPlayer->bInteracting.
  model.cancelNpcSession(resolvedNpcId >>> 0)
}

export function mercItemImpl(model: any, slot: number): void {
  if (!Number.isFinite(slot) || slot < 0 || slot > 12) return
  // D2Game.dll 0x6fcf0bc0 (@ 0x6fcf0bea): SCMD_MercItem aborts with return 3 if pPlayer->bInteracting != 0.
  // Ensure any lingering NPC session is cancelled via C2S 0x30 NpcCancel before sending C2S 0x61 MercItem.
  const activeNpcId =
    model.world.npcInteraction.npcId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ??
    null
  if (activeNpcId !== null && activeNpcId > 0) {
    model.cancelNpcSession(activeNpcId >>> 0)
  }
  // D2Game.dll 0x6fcefbc0 & 0x6fceece0: mercenary weapons (1H or 2H) always equip into bodyLoc 4 (rArm),
  // while 2H weapons render a phantom in slot 5 (lArm). When unequipping with an empty cursor from slot 5
  // and slot 5 has no independent offhand item (e.g. Act 3 shield), target slot 4 where the weapon resides.
  const hasCursor = Boolean(model.world.containers.cursor ?? model.hudManager?.inventory?.cursorItem)
  let resolvedSlot = slot & 0xffff
  if (!hasCursor && resolvedSlot === 5) {
    const wp = model.hudManager?.worldPanels as any
    const m = wp?.merc
    const eq = m?.equipped ?? m?.equipment ?? wp?.mercEquipped
    const hasOffhand = Boolean(
      model.world.containers.mercBySlot.get(5) ??
        m?.shieldItem ??
        m?.offhandItem ??
        eq?.leftHand ??
        eq?.weapon2,
    )
    const hasWeapon = Boolean(
      model.world.containers.mercBySlot.get(4) ??
        m?.weaponItem ??
        eq?.rightHand ??
        eq?.weapon1,
    )
    if (!hasOffhand && hasWeapon) {
      resolvedSlot = 4
    }
  }
  model.emitCommand({ type: 'MercItem', slot: resolvedSlot })
}

export function resurrectImpl(model: any): void {
  model.emitCommand({ type: 'Resurrect' })
}

export function partyActionImpl(model: any, action: number, targetPlayerId: number): void {
  const act = action & 0xff
  const resolvedTarget =
    act === 0x09 && (!Number.isFinite(targetPlayerId) || targetPlayerId <= 0)
      ? (model.world.selfId || 0) >>> 0
      : targetPlayerId
  if (!Number.isFinite(resolvedTarget) || (resolvedTarget <= 0 && act !== 0x09)) return
  model.emitCommand({ type: 'PartyAction', action: act, targetPlayerId: resolvedTarget >>> 0 })
}

/**
 * Wire value of C2S `0x5D` byte 1, as sent by `D2Client.dll`: 1 loot (`0x6FB4DFD0`, flag `0x01`),
 * 2 mute (`0x6FB4DF30`, flag `0x02`), 3 squelch (`0x6FB4DE90`, flag `0x04`), 4 hostile (`0x6FB4E520` ->
 * `0x6FAC4850`, flag `0x08`). `D2Game.dll` table `0x6FD1A3B0` uses the same index.
 */
export const RELATION_BUTTON_LOOT_113C = 1
export const RELATION_BUTTON_MUTE_113C = 2
export const RELATION_BUTTON_SQUELCH_113C = 3
export const RELATION_BUTTON_HOSTILE_113C = 4

export type HostileToggleRefusal113c = 'no-self-roster' | 'self-level' | 'not-in-town' | 'no-target' | 'target-level'

/**
 * Gates of the party-screen hostile button, in the order the binary applies them.
 *
 * Click handler `0x6FB27746..0x6FB2777A` (button type 1): the local roster entry must exist and its level
 * word `+0x20` must be at least 9 (`0x6FB2774B..0x6FB2775A`); the local player must have a room
 * (D2Common `#10331`) for which D2Common `#10057` is non-zero (`0x6FB27764..0x6FB2777A`).
 * Then `0x6FB4E520`: the target roster entry must exist (`0x6FB4E532`); unless the local relation towards
 * it already has bit 8 (`0x6FB4E56D..0x6FB4E573`), its level word must be at least 9
 * (`0x6FB4E575..0x6FB4E57A`).
 */
export function checkHostileToggle113c(input: {
  readonly selfLevel: number | undefined
  readonly inTown: boolean
  readonly targetLevel: number | undefined
  readonly alreadyHostile: boolean
}): HostileToggleRefusal113c | null {
  if (input.selfLevel === undefined) return 'no-self-roster'
  if (input.selfLevel < 9) return 'self-level'
  if (!input.inTown) return 'not-in-town'
  if (input.targetLevel === undefined) return 'no-target'
  if (!input.alreadyHostile && input.targetLevel < 9) return 'target-level'
  return null
}

/**
 * Party-screen relation buttons. `button` is the wire value (see the constants above).
 *
 * Hostile (4): the binary toggles; the `hostile` argument is not used. After the gates it flips relation
 * bit 8 locally (`0x6FB4E57C..0x6FB4E584` -> `0x6FB4DCC0`) and sends C2S `0x5D` `{4, new state, target}`
 * (`0x6FB4E589..0x6FB4E599`). Returns whether a packet was sent.
 *
 * When the new state is hostile and the target shares the local party id, also drops the local
 * roster entry out of the party without a packet (`0x6FB4E59E..0x6FB4E5C7 -> 0x6FB4E120`).
 */
export function setHostileImpl(
  model: any,
  targetPlayerId: number,
  _hostile: boolean | number,
  button: number = RELATION_BUTTON_HOSTILE_113C,
): boolean {
  if (!Number.isFinite(targetPlayerId) || targetPlayerId <= 0) return false
  const world = model.world
  const selfId: number = world.selfId ?? 0
  // Guard self-targeting so programmatic calls cannot flip self-to-self relation bits or emit C2S 0x5D.
  if (selfId !== 0 && targetPlayerId === selfId) return false
  if (button === RELATION_BUTTON_HOSTILE_113C) {
    const selfRoster = world.party.get(selfId)
    const targetRoster = world.party.get(targetPlayerId)
    const refusal = checkHostileToggle113c({
      selfLevel: selfRoster?.charLevel,
      inTown: isTownLevel(world.areaId),
      targetLevel: targetRoster?.charLevel,
      alreadyHostile: world.testPlayerRelationBit(selfId, targetPlayerId, 0x08),
    })
    if (refusal !== null) return false
    const nowHostile = world.toggleSelfRelationFlag113c(targetPlayerId, 0x08)
    model.emitCommand({
      type: 'Hostile',
      targetPlayerId: targetPlayerId >>> 0,
      hostile: nowHostile,
      button: RELATION_BUTTON_HOSTILE_113C,
    })
    // D2Client.dll 0x6FB4E59E..0x6FB4E5C7 -> 0x6FB4E120: declaring hostile on a teammate leaves party
    // locally (partyId = 0xFFFF, partyState = 1, resort) with no extra C2S 0x5E packet.
    if (
      nowHostile &&
      selfRoster !== undefined &&
      targetRoster !== undefined &&
      targetRoster.partyId !== undefined &&
      targetRoster.partyId !== 0xffff &&
      targetRoster.partyId === selfRoster.partyId
    ) {
      world.leaveLocalPartyOnHostile113c()
    }
    model.syncFromWorld?.()
    return true
  }
  // D2Client.dll 0x6FB4DFD0 (loot, btn 1, bit 0x01), 0x6FB4DF30 (mute, btn 2, bit 0x02),
  // 0x6FB4DE90 (squelch, btn 3, bit 0x04) -> 0x6FB4DCC0 -> 0x6FAC43E0 (C2S 0x5D).
  const relationMask =
    button === RELATION_BUTTON_LOOT_113C
      ? 0x01
      : button === RELATION_BUTTON_MUTE_113C
        ? 0x02
        : button === RELATION_BUTTON_SQUELCH_113C
          ? 0x04
          : 0
  if (relationMask === 0) return false
  // D2Client.dll 0x6FB4DFD0/DF30/DE90 require a non-null roster pointer `esi`;
  // 0x6FB273D9 restricts loot (button 1) to Hardcore (`[pGameInfo+0x1EB] & 4`).
  if (!world.party?.has(targetPlayerId)) return false
  if (button === RELATION_BUTTON_LOOT_113C && !Boolean(world.hardcore)) return false
  const nextState =
    typeof world.toggleSelfRelationFlag113c === 'function'
      ? world.toggleSelfRelationFlag113c(targetPlayerId, relationMask)
      : Boolean(_hostile)
  model.emitCommand({
    type: 'Hostile',
    targetPlayerId: targetPlayerId >>> 0,
    hostile: nextState,
    button,
  })
  model.syncFromWorld?.()
  return true
}

export function clickButtonImpl(model: any, buttonId: number, complement = 0): void {
  const btn = buttonId & 0xffff
  const trade = model.world?.trade
  if (trade) {
    // D2Client.dll 0x6fb09600 / 0x6fb095c0 / 0x6fb09740:
    // Local trade button clicks mutate client state immediately because D2Game.dll (0x6fc90750)
    // only sends S2C 0x77 0x05 (PartnerAccepted) to the partner, not 0x77 0x04 back to self.
    if (btn === 0x02) {
      // D2Client.dll 0x6FB09650 (0x6FB0967B..0x6FB09695): when tradeState != 7, set cancel-pending
      // flag [0x6FBC77F8]=1, snapshot timestamp [0x6FBC77F4] for 30s timeout (0x6FB09830), and move
      // to state 7 awaiting server S2C 0x77 0x0C without destroying trade items/gold immediately.
      trade.pendingModal = null
      if (trade.tradeState !== 7) {
        trade.cancelPending = true
        trade.cancelStartedAtMs = Date.now()
        trade.tradeState = 7
      }
    } else if (btn === 0x03) {
      // D2Client.dll 0x6fb0999b: target accepts incoming invitation -> [0x6fbcc2cc]=3, request dialog closed.
      trade.pendingModal = null
      trade.panelOpen = true
      trade.tradeState = 3
    } else if (btn === 0x04) {
      // D2Client.dll 0x6FB09600 (0x6FB0961B / 0x6FB0963C): Accept stores tradeState = 7 unconditionally,
      // clears [0x6FBC77F4] = 0xFFFFFFFF (cancelStartedAtMs = undefined), and sends C2S 0x4F {0x04, ...}.
      if (trade.acceptDisabled || trade.tradeState === 7) {
        return
      }
      trade.selfAccepted = true
      trade.tradeState = 7
      trade.cancelPending = false
      trade.cancelStartedAtMs = undefined
    } else if (btn === 0x07) {
      // D2Client.dll 0x6FB095C0 (0x6FB095E9): unconditionally reset tradeState to 3 until S2C 0x77 confirms.
      trade.selfAccepted = false
      trade.tradeState = 3
    } else if (btn === 0x08) {
      // D2Client.dll 0x6fb096a8..0x6fb096b5: ignore local TradeGold updates while tradeState is 4, 5, or 6.
      if (trade.tradeState === 4 || trade.tradeState === 5 || trade.tradeState === 6) {
        return
      }
      trade.selfGold = complement >>> 0
      trade.selfAccepted = false
      trade.partnerAccepted = false
    }
  }
  model.emitCommand({
    type: 'ClickButton',
    button: btn,
    buttonId: btn,
    complement: complement >>> 0,
    amount: complement >>> 0,
  })
}

/**
 * Confirm button of the item-accept window (`D2Client.dll 0x6FB4F830`).
 *
 * Only state 2 acts (`0x6FB4F83E`). The binary then plays UI sound 2 (`ebx = 2` at `0x6FB4F839`,
 * `0x6FB4F84E`), creates the wait popup with TBL `0x0D19` (`0x6FB4F872..0x6FB4F8C3`), stores state 3
 * (`0x6FB4F8CF..0x6FB4F8D4`) and sends either the 17-byte C2S `0x44` `{player id, [0x6FBBB21C],
 * [0x6FBBB220], 3}` (mode 0, `0x6FB4F8DC..0x6FB4F917`) or the 13-byte C2S `0x38` through `0x6FAF5FB0`
 * (mode 1, `0x6FB4F926..0x6FB4F92C`). Nothing else happens locally: the window stays open and the item
 * is untouched until S2C `0x58` action 4 (back to state 2), 5 (Orifice done) or 6 / 7 (artisan done).
 */
export function confirmQuestRewardImpl(model: any, itemId: number, explicitNpcId?: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0) return
  // State 3 is the locked wait: 0x6FB4F83E only lets state 2 through.
  if (model.world.itemAcceptState === 3) return
  const isOrifice =
    model.world.npcInteraction.window === 'orifice' ||
    model.world.npcInteraction.activeWindow === 'orifice' ||
    model.hudManager?.leftPanel === 'orifice' ||
    (model.hudManager?.worldPanels as any)?.activePanel === 'orifice'
  const npcId =
    explicitNpcId ||
    model.world.npcInteraction.npcId ||
    model.world.npcInteraction.infoNpcId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ||
    (model.hudManager?.worldPanels as any)?.activeNpcId ||
    (model.hudManager?.worldPanels as any)?.vendorNpcId ||
    0
  model.uiSound?.(2)
  model.pendingArtisanConfirmNpcId = !isOrifice && npcId > 0 ? npcId : null
  if (model.hudManager) {
    ;(model.hudManager.worldPanels as any).itemAcceptWaiting = true
  }
  // Ensure world.npcInteraction.window reflects active artisan reward panel so noteOutgoingCommand
  // (`world-event-applier.ts:3074`) reliably transitions itemAcceptState -> 3 (`D2Client.dll 0x6FB4F8D4`)
  // even if the panel was opened without pre-seeding world.npcInteraction.window.
  if (!isOrifice) {
    const artisanKind =
      model.world.npcInteraction.window === 'imbue' ||
      model.world.npcInteraction.window === 'add_sockets' ||
      model.world.npcInteraction.window === 'personalize'
        ? model.world.npcInteraction.window
        : model.hudManager?.leftPanel === 'imbue' ||
            model.hudManager?.leftPanel === 'add_sockets' ||
            model.hudManager?.leftPanel === 'personalize'
          ? model.hudManager.leftPanel
          : (model.hudManager?.worldPanels as any)?.activePanel === 'imbue' ||
              (model.hudManager?.worldPanels as any)?.activePanel === 'add_sockets' ||
              (model.hudManager?.worldPanels as any)?.activePanel === 'personalize'
            ? (model.hudManager.worldPanels as any).activePanel
            : null
    if (artisanKind) {
      ;(model.world.npcInteraction as any).window = artisanKind
      ;(model.world.npcInteraction as any).activeWindow = artisanKind
      if (npcId > 0 && !model.world.npcInteraction.npcId) {
        ;(model.world.npcInteraction as any).npcId = npcId
      }
    }
  }
  const cmd: ClientCommand = isOrifice
    ? {
        type: 'StaffInOrifice',
        orificeObjectId: npcId >>> 0,
        staffItemId: itemId >>> 0,
        state: 3,
        playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
      }
    : {
        type: 'NpcEntityAction',
        action: 0,
        npcId: npcId >>> 0,
        complement: itemId >>> 0,
      }
  model.world.noteOutgoingCommand?.(cmd)
  model.emitCommand(cmd)
  model.hudManager?.syncPublishedState?.()
}

export function closeHoradricOrificeImpl(model: any, explicitOrificeId?: number): void {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): refuse cancel while state === 3.
  if (model.world?.itemAcceptState === 3) return
  // D2Client.dll 0x6FB4FDD8: PlaySound(1, 0, 0, 0, 0) on UseItem cancel.
  model.uiSound?.(1)
  const returnedSlotItem = (model.hudManager?.worldPanels as any)?.questRewardItem ?? null
  if (model.hudManager) {
    if (returnedSlotItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = returnedSlotItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid(returnedSlotItem)
      }
      ;(model.hudManager.worldPanels as any).questRewardItem = null
    }
    ;(model.hudManager.worldPanels as any).hoveredQuestRewardItem = null
  }
  const orificeId =
    explicitOrificeId ??
    model.world.npcInteraction.npcId ??
    (model.hudManager?.worldPanels as any)?.activeNpcId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ??
    null
  model.pendingArtisanConfirmNpcId = null
  ;(model.world.npcInteraction as any).window = 'none'
  ;(model.world.npcInteraction as any).activeWindow = 'none'
  ;(model.world.npcInteraction as any).npcId = null
  if (model.hudManager) {
    ;(model.hudManager.worldPanels as any).activeNpcId = null
    if (typeof model.hudManager.hideLeftPanelFromWorld === 'function') {
      model.hudManager.hideLeftPanelFromWorld('orifice')
    }
    if (model.hudManager.leftPanel === 'orifice') {
      model.hudManager.leftPanel = 'none'
    }
    if ((model.hudManager.worldPanels as any).activePanel === 'orifice') {
      ;(model.hudManager.worldPanels as any).activePanel = 'none'
    }
  }
  if (orificeId !== null && orificeId > 0) {
    const cmd: ClientCommand = {
      type: 'StaffInOrifice',
      orificeObjectId: orificeId >>> 0,
      staffItemId: 0,
      state: 2,
      playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
    }
    model.world.noteOutgoingCommand?.(cmd)
    model.emitCommand(cmd)
  }
  model.syncFromWorld?.()
  if (
    returnedSlotItem &&
    model.hudManager &&
    !model.hudManager.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    model.hudManager.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
    model.hudManager.syncPublishedState?.()
  }
}

export function closeActiveNpcPanelImpl(model: any): void {
  // D2Client.dll 0x6FB4FD70..0x6FB4FD82 (`UI_CloseItemAccept`): never close or cancel in state 3.
  if (model.world?.itemAcceptState === 3) return
  const wasOrifice =
    model.world.npcInteraction.window === 'orifice' ||
    model.world.npcInteraction.activeWindow === 'orifice' ||
    model.hudManager?.leftPanel === 'orifice' ||
    (model.hudManager?.worldPanels as any)?.activePanel === 'orifice'
  const isObjectInteraction = model.world.npcInteraction.unitType === 2
  if (model.hudManager) {
    if ((model.hudManager.worldPanels as any)?.questRewardItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = (model.hudManager.worldPanels as any).questRewardItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid((model.hudManager.worldPanels as any).questRewardItem)
      }
      ;(model.hudManager.worldPanels as any).questRewardItem = null
    }
    ;(model.hudManager.worldPanels as any).hoveredQuestRewardItem = null
  }
  const npcId =
    model.world.npcInteraction.npcId ??
    model.pendingArtisanConfirmNpcId ??
    (model.world as any).awaitingArtisanConfirmNpcId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ??
    (model.hudManager?.worldPanels as any)?.npcSpeech?.npcUnitId ??
    (model.hudManager?.worldPanels as any)?.npcSpeech?.npcId ??
    (model.hudManager?.worldPanels as any)?.activeNpcId ??
    null
  model.pendingArtisanConfirmNpcId = null
  if (
    model.world.waypointOpen ||
    model.activeWaypointUnitId !== null ||
    model.hudManager?.leftPanel === 'waypoint' ||
    (model.hudManager?.worldPanels as any)?.activePanel === 'waypoint'
  ) {
    model.closeWaypoint()
  }
  const wasUseItemArtisan =
    ITEM_ACCEPT_PANELS.has(model.world.npcInteraction.window) ||
    ITEM_ACCEPT_PANELS.has(model.world.npcInteraction.activeWindow) ||
    ITEM_ACCEPT_PANELS.has(model.hudManager?.leftPanel as string) ||
    ITEM_ACCEPT_PANELS.has((model.hudManager?.worldPanels as any)?.activePanel as string)
  if (wasOrifice) {
    closeHoradricOrificeImpl(model, npcId ?? undefined)
    model.hudManager?.closeAllPanels()
    return
  }
  if (wasUseItemArtisan) {
    // D2Client.dll 0x6FB4FDD8: PlaySound(1, 0, 0, 0, 0) on mode-1 artisan UseItem cancel.
    model.uiSound?.(1)
  }
  if (npcId !== null && npcId > 0 && !isObjectInteraction) {
    model.closeNpc(npcId)
  }
  model.hudManager?.closeAllPanels()
}

const ITEM_ACCEPT_PANELS = new Set(['orifice', 'imbue', 'add_sockets', 'personalize'])

/**
 * Handle `S2C 0x58` `uiAction = 4` (`D2Client.dll 0x6fb5027b..0x6fb5029d`):
 * set item-accept state to 2 and destroy/clear the "please wait" widget (`[0x6fbbb224] = 0`).
 */
export function clearArtisanWaitStateImpl(model: any): void {
  model.pendingArtisanConfirmNpcId = null
  if (model.hudManager) {
    ;(model.hudManager.worldPanels as any).itemAcceptWaiting = false
  }
}

/**
 * Handle `S2C 0x58` `uiAction = 1` (`D2Client.dll 0x6fb502cf -> 0x6fb4f9e0`):
 * close any open item-accept UI (`orifice`, `imbue`, `add_sockets`, `personalize`) WITHOUT
 * terminating the underlying NPC interaction (only actions 6/7 call `0x6faf8150`).
 */
export function cancelOrificeUiFromServerImpl(model: any): void {
  const returnedSlotItem = (model.hudManager?.worldPanels as any)?.questRewardItem ?? null
  if (model.hudManager) {
    if (returnedSlotItem) {
      if (!model.hudManager.inventory.cursorItem) {
        model.hudManager.inventory.cursorItem = returnedSlotItem
      } else {
        model.hudManager.inventory.autoPlaceInGrid?.(returnedSlotItem)
      }
      ;(model.hudManager.worldPanels as any).questRewardItem = null
    }
    ;(model.hudManager.worldPanels as any).hoveredQuestRewardItem = null
  }
  model.pendingArtisanConfirmNpcId = null
  const curWin = model.world.npcInteraction.window
  const curActiveWin = model.world.npcInteraction.activeWindow
  if (ITEM_ACCEPT_PANELS.has(curWin)) {
    ;(model.world.npcInteraction as any).window = 'none'
  }
  if (ITEM_ACCEPT_PANELS.has(curActiveWin)) {
    ;(model.world.npcInteraction as any).activeWindow = 'none'
  }
  if (model.hudManager) {
    const leftPanel = model.hudManager.leftPanel as string
    const wpActive = (model.hudManager.worldPanels as any).activePanel as string
    const wasItemAcceptOpen = ITEM_ACCEPT_PANELS.has(leftPanel) || ITEM_ACCEPT_PANELS.has(wpActive)
    if (wasItemAcceptOpen) {
      if (ITEM_ACCEPT_PANELS.has(leftPanel) && typeof model.hudManager.hideLeftPanelFromWorld === 'function') {
        model.hudManager.hideLeftPanelFromWorld(leftPanel)
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.leftPanel as string)) {
        model.hudManager.leftPanel = 'none'
      }
      if (ITEM_ACCEPT_PANELS.has((model.hudManager.worldPanels as any).activePanel as string)) {
        ;(model.hudManager.worldPanels as any).activePanel = 'none'
      }
      if (model.hudManager.rightPanel === 'inv') {
        model.hudManager.rightPanel = 'none'
        if (model.hudManager.inventory) {
          model.hudManager.inventory.visible = false
        }
      }
    }
  }
  model.syncFromWorld?.()
  if (
    returnedSlotItem &&
    model.hudManager &&
    !model.hudManager.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    model.hudManager.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
    model.hudManager.syncPublishedState?.()
  }
}

/**
 * Handle `S2C 0x58` `uiAction = 5` (`D2Client.dll 0x6fb5029e..0x6fb502cf`):
 * unconditionally calls `D2Common.#10466(pInv, NULL)` to clear the cursor item BEFORE checking `extra`,
 * plays UI sound `extra !== 0 ? 5 : 3`, and closes the item-accept panel via `0x6fb4f9e0` without ending
 * NPC interaction (`0x6faf8150` is only called by actions 6/7).
 */
export function completeOrificeUiImpl(model: any, extra = 0, playSound = true): void {
  model.world.containers?.clearCursor?.()
  if (playSound) {
    model.uiSound?.(extra !== 0 ? 5 : 3)
  }
  model.pendingArtisanConfirmNpcId = null
  const curWin = model.world.npcInteraction.window
  const curActiveWin = model.world.npcInteraction.activeWindow
  const hadWorldItemAccept = ITEM_ACCEPT_PANELS.has(curWin) || ITEM_ACCEPT_PANELS.has(curActiveWin)
  if (ITEM_ACCEPT_PANELS.has(curWin)) {
    ;(model.world.npcInteraction as any).window = 'none'
  }
  if (ITEM_ACCEPT_PANELS.has(curActiveWin)) {
    ;(model.world.npcInteraction as any).activeWindow = 'none'
  }
  model.lastSyncedCursorItemRef = null
  if (model.hudManager) {
    ;(model.hudManager.worldPanels as any).questRewardItem = null
    ;(model.hudManager.worldPanels as any).hoveredQuestRewardItem = null
    const leftPanel = model.hudManager.leftPanel as string
    const wpActive = (model.hudManager.worldPanels as any).activePanel as string
    const wasItemAcceptOpen =
      hadWorldItemAccept || ITEM_ACCEPT_PANELS.has(leftPanel) || ITEM_ACCEPT_PANELS.has(wpActive)
    if (model.hudManager.inventory) {
      model.hudManager.inventory.cursorItem = null
    }
    if (wasItemAcceptOpen) {
      if (
        ITEM_ACCEPT_PANELS.has(leftPanel) &&
        typeof model.hudManager.hideLeftPanelFromWorld === 'function'
      ) {
        model.hudManager.hideLeftPanelFromWorld(leftPanel)
      }
      if (ITEM_ACCEPT_PANELS.has(model.hudManager.leftPanel as string)) {
        model.hudManager.leftPanel = 'none'
      }
      if (ITEM_ACCEPT_PANELS.has((model.hudManager.worldPanels as any).activePanel as string)) {
        ;(model.hudManager.worldPanels as any).activePanel = 'none'
      }
      if (model.hudManager.rightPanel === 'inv') {
        model.hudManager.rightPanel = 'none'
        if (model.hudManager.inventory) {
          model.hudManager.inventory.visible = false
        }
      }
    }
  }
  model.syncFromWorld?.()
  model.hudManager?.syncPublishedState?.()
}

export function completeArtisanUiImpl(model: any, _uiId: 6 | 7, explicitNpcId?: number): void {
  const cancelNpcId =
    explicitNpcId ||
    model.pendingArtisanConfirmNpcId ||
    (model.world as any).awaitingArtisanConfirmNpcId ||
    model.world.npcInteraction.npcId ||
    (model.hudManager?.worldPanels as any)?.activeNpcId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ||
    0
  model.pendingArtisanConfirmNpcId = null
  ;(model.world.npcInteraction as any).window = 'none'
  ;(model.world.npcInteraction as any).activeWindow = 'none'
  ;(model.world.npcInteraction as any).npcId = null
  if (model.hudManager) {
    const wp = model.hudManager.worldPanels as any
    wp.questRewardItem = null
    wp.hoveredQuestRewardItem = null
    wp.npcMenu = null
    wp.npcSpeech = null
    wp.activeNpcId = null
    if (
      model.hudManager.leftPanel === 'imbue' ||
      model.hudManager.leftPanel === 'add_sockets' ||
      model.hudManager.leftPanel === 'personalize' ||
      model.hudManager.leftPanel === 'orifice'
    ) {
      model.hudManager.leftPanel = 'none'
    }
    if (
      wp.activePanel === 'imbue' ||
      wp.activePanel === 'add_sockets' ||
      wp.activePanel === 'personalize' ||
      wp.activePanel === 'orifice'
    ) {
      wp.activePanel = 'none'
    }
    // D2Client.dll 0x6FB502D4 -> 0x6FB4F9E0 -> 0x6FB4FA7B UI_SetState(0x0E, 1, 0):
    // closes composite UI 0x0E INCLUDING Inventory (leaving any cursor item untouched).
    if (model.hudManager.rightPanel === 'inv') {
      model.hudManager.rightPanel = 'none'
      if (model.hudManager.inventory) {
        model.hudManager.inventory.visible = false
      }
    }
  }
  if (cancelNpcId > 0) {
    model.closeNpc(cancelNpcId)
  } else if (model.hudManager) {
    model.syncFromWorld()
  }
}

export function openArtisanWindowImpl(
  model: any,
  kind: 'imbue' | 'add_sockets' | 'personalize' | 'orifice',
  npcId?: number,
  options?: { readonly preserveNpcMenu?: boolean | undefined },
): void {
  model.pendingArtisanConfirmNpcId = null
  const hud = model.hudManager
  const wp = hud?.worldPanels as any
  const resolvedNpcId =
    npcId ||
    model.world.npcInteraction.npcId ||
    wp?.npcMenu?.npcUnitId ||
    wp?.npcMenu?.npcId ||
    wp?.activeNpcId ||
    0

  if (hud && wp) {
    // D2Client.dll 0x6FAFBD4D: the NPC-menu caller closes UI[8] (NPC menu) BEFORE calling
    // 0x6FB4FF70 (without clearing npcSpeech). Policy row 8 col 0x0E is 3 (refuse), so the
    // UI-policy walk runs after closing the menu on artisan clicks (not on orifice opens).
    if (kind !== 'orifice' && !options?.preserveNpcMenu) {
      wp.npcMenu = null
    }
    const openUis = (
      typeof hud.getOpenUiIds113c === 'function' ? (hud.getOpenUiIds113c() as number[]) : []
    ).filter((u) => u !== UI_113C.inventory && u !== UI_113C.anvil)
    // D2Client.dll 0x6FB50028 (speech gate [0x6FBC3A68]) + column +0x38 (UI_113C.anvil = 0x0E) policy walk.
    const baseCtx = typeof hud.getUiOpenContext113c === 'function' ? hud.getUiOpenContext113c() : {}
    const decision = decideUiOpen113c(openUis, UI_113C.anvil, {
      ...baseCtx,
      speechActive: wp.npcSpeech != null,
    })
    // D2Client.dll 0x6FB50040..0x6FB50091: apply earlier policy-1 closes before aborting on refusal.
    for (const uiToClose of decision.close) {
      if (uiToClose === UI_113C.skillTree && hud.rightPanel === 'skill') hud.rightPanel = 'none'
      else if (uiToClose === UI_113C.skillSpeedBar && hud.hotkeys) hud.hotkeys.openPopup = null
      else if (uiToClose === UI_113C.gameMenu) wp.escapeMenuOpen = false
      else if (uiToClose === UI_113C.help) hud.helpOverlayOpen = false
      else if (uiToClose === UI_113C.chat) {
        const wasChatOpen = Boolean(hud.chatInputOpen)
        hud.chatInputOpen = false
        hud.chatInputText = ''
        if (wasChatOpen) hud.onCloseChatInput?.()
      } else if (uiToClose === UI_113C.questAlert && hud.questAlert) {
        hud.questAlert = { ...hud.questAlert, alertVisible: false }
      } else if (uiToClose === UI_113C.npcMenu) wp.npcMenu = null
      else if (uiToClose === UI_113C.waypoint) wp.waypointOpen = false
      else if (
        uiToClose === UI_113C.character ||
        uiToClose === UI_113C.questLog ||
        uiToClose === UI_113C.party ||
        uiToClose === UI_113C.hireling
      ) {
        hud.leftPanel = 'none'
      }
    }
    if (!decision.allowed) {
      // D2Client.dll 0x6FB501B5: auto-cancel when blocked (mode 0: C2S 0x44 state 2; mode 1: C2S 0x30).
      if (resolvedNpcId > 0) {
        if (kind === 'orifice') {
          const cmd: ClientCommand = {
            type: 'StaffInOrifice',
            orificeObjectId: resolvedNpcId >>> 0,
            staffItemId: 0,
            state: 2,
            playerUnitId: (model.world.selfId || 0xffffffff) >>> 0,
          }
          model.world.noteOutgoingCommand?.(cmd)
          model.emitCommand(cmd)
        } else {
          const cancelCmd: ClientCommand = {
            type: 'NpcCancel',
            target: { unitType: 1, id: resolvedNpcId >>> 0 },
            npcId: resolvedNpcId >>> 0,
          }
          model.world.noteOutgoingCommand?.(cancelCmd)
          model.emitCommand(cancelCmd)
        }
      }
      return
    }
  }

  ;(model.world.npcInteraction as any).window = kind
  ;(model.world.npcInteraction as any).activeWindow = kind
  if (resolvedNpcId > 0) {
    ;(model.world.npcInteraction as any).npcId = resolvedNpcId
  }
  // D2Client.dll 0x6FB4FF70: [0x6FBBB214] = 1 (0x6FB4FF7E), click stamp [0x6FBBB228] = GetTickCount()
  // (0x6FB4FF88..0x6FB4FF8E) and inventory mode [0x6FBCBC34] = 0x13 (0x6FB4FFED). Mode 0 (Orifice) gets
  // the same from the S2C 0x58 action 0 handler in ClientWorld; mode 1 enters through 0x6FB50230.
  model.world.noteItemAcceptWindowOpened?.()
  if (hud && wp) {
    wp.itemAcceptWaiting = false
    wp.itemAcceptClickStampMs = performance.now()
    hud.leftPanel = kind as any
    wp.activePanel = kind
    wp.npcMenu = null
    if (resolvedNpcId > 0) {
      wp.activeNpcId = resolvedNpcId
    }
    if (hud.rightPanel !== 'inv') {
      // The anvil-style window carries its own inventory half (not the inventory UI 1).
      hud.setRightPanelRaw('inv')
    }
    hud.inventory.visible = true
  }
}

export function handleNpcMenuActionImpl(
  model: any,
  actionId: string,
  npcId?: number,
  descriptor?: TownNpcServiceDescriptor,
): void {
  const resolvedNpcId =
    npcId ||
    model.world.npcInteraction.npcId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcUnitId ||
    (model.hudManager?.worldPanels as any)?.npcMenu?.npcId ||
    (model.hudManager?.worldPanels as any)?.activeNpcId ||
    0
  if (model.hudManager && resolvedNpcId > 0) {
    ;(model.hudManager.worldPanels as any).activeNpcId = resolvedNpcId
  }
  const resolvedDesc: TownNpcServiceDescriptor | undefined =
    descriptor ??
    (model.hudManager?.worldPanels as any)?.npcMenu?.descriptor ??
    (resolvedNpcId > 0 ? model.tryNpcDescriptor(resolvedNpcId) : undefined)

  if (actionId === 'talk_quest' || actionId.startsWith('talk_quest:')) {
    const parsedId = actionId.startsWith('talk_quest:')
      ? Number.parseInt(actionId.slice('talk_quest:'.length), 10)
      : Number.NaN
    const npcMessages =
      (resolvedNpcId > 0 ? model.world.getNpcMessages(resolvedNpcId) : undefined) ??
      model.world.npcInteraction.messages
    const firstMsg = npcMessages?.[0]
    const fallbackId = typeof firstMsg === 'number' ? firstMsg : (firstMsg?.stringId ?? 0)
    const msgId = Number.isFinite(parsedId)
      ? parsedId
      : fallbackId
    model.questMessage(resolvedNpcId, msgId)
    model.requestQuestData()
    return
  }

  switch (actionId) {
    case 'talk': {
      // D2Client.dll 0x6faf9dc0: clicking Talk only builds and displays the Talk submenu
      // (Introduction, Gossip, and active Quest topics); C2S 0x31 is sent when a topic is clicked.
      break
    }
    case 'talk_intro':
    case 'introduction': {
      if (resolvedDesc) {
        model.world.markNpcIntroPlayed(model.world.act, resolvedDesc.hcIdx)
        const npcMessages =
          (resolvedNpcId > 0 ? model.world.getNpcMessages(resolvedNpcId) : undefined) ??
          model.world.npcInteraction.messages
        const introMsg = npcMessages?.find(
          (m: any) =>
            m.stringId > 0 &&
            isNpcIntroMessageId(m.stringId) &&
            doesNpcOwnIntroStringId113c(resolvedDesc.hcIdx, m.stringId, model.world.act),
        )
        if (introMsg && resolvedNpcId > 0) {
          model.questMessage(resolvedNpcId, introMsg.stringId)
        } else {
          // No S2C 0x27 intro slot (e.g. Warriv on a fresh character): acknowledge the
          // greeting server-side with C2S 0x31 via the canonical intro msgId so D2GS stops
          // re-asserting S2C 0x8A. C2S 0x4D PlayNpcMessage does not clear the `!` flag.
          const introMsgId = resolveNpcIntroMsgIdByTblKey(
            NPC_CANONICAL_INTRO_KEYS[resolvedDesc.npcTxtKey] ?? resolvedDesc.npcTxtKey,
          )
          if (introMsgId !== undefined && resolvedNpcId > 0) {
            model.questMessage(resolvedNpcId, introMsgId)
          } else {
            model.playNpcMessage(resolvedDesc.hcIdx)
          }
        }
      }
      break
    }
    case 'talk_gossip':
    case 'gossip': {
      if (resolvedDesc) {
        model.playNpcMessage(resolvedDesc.hcIdx)
      }
      break
    }
    case 'identify': {
      model.identifyAllAtNpc(resolvedNpcId)
      break
    }
    case 'respec': {
      model.activeMenu = {
        title: model.activeMenu?.title ?? (resolvedDesc?.displayName ?? 'Akara'),
        options: [
          {
            id: 'confirm_respec',
            label: requireTbl('ResetStatSkillPoints', 'CHI'),
            enabled: true,
          },
          {
            id: 'cancel',
            label: requireTbl('lowercasecancel', 'CHI'),
            enabled: true,
          },
        ],
      }
      if (model.hudManager?.worldPanels) {
        const wp = model.hudManager.worldPanels as any
        if (wp.npcMenu) {
          wp.npcMenu = {
            ...wp.npcMenu,
            submenu: 'respec',
            options: [
              {
                id: 'confirm_respec',
                strIdx: 11168,
                label: requireTbl('ResetStatSkillPoints', wp.lang ?? 'CHI'),
                labelZh: requireTbl('ResetStatSkillPoints', 'CHI'),
                labelEn: requireTbl('ResetStatSkillPoints', 'ENG'),
              },
              {
                id: 'cancel',
                strIdx: 4142,
                label: requireTbl('lowercasecancel', wp.lang ?? 'CHI'),
                labelZh: requireTbl('lowercasecancel', 'CHI'),
                labelEn: requireTbl('lowercasecancel', 'ENG'),
              },
            ],
            hoveredOptionIdx: -1,
          }
        }
      }
      break
    }
    case 'confirm_respec': {
      // D2Client.dll 0x6faf90d0: send C2S 0x30 NpcCancel (0x6faf8150) first, then C2S 0x38 action 0,
      // complement 0. D2Game 0x6fce00c0 routes non-trade/gamble/hire actions by NPC class; Akara (0x94)
      // at 0x6fce0504 checks quest 1 bit 0 and quest 41 bits 0/1 before resetting (0x6fc82340).
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, 0)
      model.activeMenu = null
      if (model.hudManager?.worldPanels) {
        ;(model.hudManager.worldPanels as any).npcMenu = null
      }
      break
    }
    case 'hire': {
      model.npcEntityAction(3, resolvedNpcId, 0)
      ;(model.world.npcInteraction as any).window = 'hire'
      ;(model.world.npcInteraction as any).activeWindow = 'hire'
      if (model.hudManager) {
        model.hudManager.leftPanel = 'hire' as any
        ;(model.hudManager.worldPanels as any).activePanel = 'hire'
        ;(model.hudManager.worldPanels as any).npcMenu = null
      }
      break
    }
    case 'resurrect':
    case 'resurrect_merc': {
      model.resurrectMerc(resolvedNpcId)
      break
    }
    case 'travel_east': {
      const complement =
        resolvedDesc?.hcIdx === 210 || resolvedDesc?.npcTxtKey === 'meshif1' ? 75 : 40
      // D2Client.dll 0x6faf8750/0x6faf8810: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction (0x6faf8150 -> 0x6faf7b20)
      // so D2Game SCMD_NpcCancel (0x6fced480) can find the NPC in the current room and clear bInteracting.
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, complement)
      if (model.hudManager?.worldPanels) {
        ;(model.hudManager.worldPanels as any).npcMenu = null
      }
      break
    }
    case 'travel_west': {
      const complement =
        resolvedDesc?.hcIdx === 175 || resolvedDesc?.npcTxtKey === 'warriv2' ? 1 : 40
      // D2Client.dll 0x6faf87b0/0x6faf8870: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, complement)
      if (model.hudManager?.worldPanels) {
        ;(model.hudManager.worldPanels as any).npcMenu = null
      }
      break
    }
    case 'travel_harrogath': {
      // D2Client.dll 0x6faf88d0: send C2S 0x30 NpcCancel BEFORE C2S 0x38 EntityAction
      model.cancelNpcSession(resolvedNpcId)
      model.npcEntityAction(0, resolvedNpcId, 109)
      if (model.hudManager?.worldPanels) {
        ;(model.hudManager.worldPanels as any).npcMenu = null
      }
      break
    }
    case 'imbue':
    case 'add_sockets':
    case 'personalize': {
      model.openArtisanWindow(actionId as any, resolvedNpcId)
      break
    }
    case 'trade':
    case 'trade_repair': {
      if (model.priceProvider && model.repairAllProvider) {
        model.openNpcTrade(resolvedNpcId)
      } else {
        model.npcEntityAction(1, resolvedNpcId, 0)
      }
      break
    }
    case 'gamble': {
      if (model.priceProvider && model.repairAllProvider) {
        model.openNpcGamble(resolvedNpcId)
      } else {
        model.npcEntityAction(2, resolvedNpcId, 0)
      }
      break
    }
    case 'cancel': {
      if (resolvedNpcId > 0) model.closeNpc(resolvedNpcId)
      break
    }
  }
}

export function swapWeaponsImpl(model: any): void {
  // D2Client.dll 0x6FAEA9C0 -> 0x6FB40F60:
  // Abort if UI[0x0C] NPC shop, UI[0x17] trade, or UI[0x19] stash is open, or Classic
  // (`!Fog.#10227` clientExpansion at 0x6FB40F61 or `![0x6FBC9854]` expansion).
  const left = model.hudManager?.leftPanel
  if (left === 'vendor' || left === 'trade' || left === 'stash') return
  if (model.world?.expansion === false || model.world?.clientExpansion === false) return
  if (model.hudManager?.worldPanels) {
    model.hudManager.worldPanels.hoveredItem = null
  }
  // 0x6FB40F75..0x6FB40F82: `mov ebx,1; call 0x6FB38A70` plays sound 1, then 0x6FB40F8C..0x6FB40F91
  // sends the one-byte C2S 0x60. (0x6FB31CE0, called afterwards for the items in body locations 4 and
  // 5, queues a timed unit event with state 0x36 and callback 0x6FB31A90; it plays nothing.)
  model.hudManager?.onPlayUiSound?.(1)
  model.emitCommand({ type: 'SwapWeapons' })
}

export function requestQuestDataImpl(model: any): void {
  model.emitCommand({ type: 'RequestQuestData' })
}

export function flushQuestAnimationsImpl(model: any, act0: number): void {
  const world = model.world
  if (!world?.questLog || !world.quests) return
  const acked: number[] = world.questLog.flushCompletingQuests(
    act0,
    world.quests,
    world.gameQuests,
    world.gameType !== 0,
  )
  const wp = model.hudManager?.worldPanels
  for (const fidx of acked) {
    if (wp && fidx < wp.serverQuestFlags.length) {
      wp.serverQuestFlags[fidx] = ((wp.serverQuestFlags[fidx] ?? 0) | 0x1000) & 0xffff
    }
    model.emitCommand({ type: 'QuestMessageSound', questId: fidx })
  }
}

export function ackQuestAnimationImpl(model: any, fidx: number): void {
  const world = model.world
  if (world?.quests && fidx >= 0 && fidx < world.quests.length) {
    world.quests[fidx] = ((world.quests[fidx] ?? 0) | 0x1000) & 0xffff
  }
  model.emitCommand({ type: 'QuestMessageSound', questId: fidx })
}

export function priorityQuestIndexImpl(model: any, act0: number): number {
  const world = model.world
  if (!world?.questLog || !world.quests) return -1
  return world.questLog.findPriorityQuestSlot(
    act0,
    world.quests,
    world.gameQuests,
    world.gameType !== 0,
  )
}

export function onQuestLogOpenedImpl(model: any): number {
  const tab =
    model.world.areaId > 0
      ? model.resolveActTabForArea(model.world.areaId, model.world.act)
      : Math.max(1, Math.min(5, model.world.act + 1))
  if (model.hudManager) {
    model.hudManager.worldPanels.selectedActTab = tab
    model.hudManager.worldPanels.resetQuestAnimTimers()
  }
  return model.world.questLog.openQuestLog(
    tab - 1,
    () => model.firstActiveQuestIndex(tab - 1),
    () => priorityQuestIndexImpl(model, tab - 1),
  )
}

export function firstActiveQuestIndexImpl(model: any, act0: number): number {
  const wp = model.hudManager?.worldPanels
  if (!wp) return -1
  const quests = getActQuests(act0 + 1)
  for (let i = 0; i < quests.length; i++) {
    if (wp.getQuestStatus(quests[i]!) === 'active') return i
  }
  return -1
}

export function onQuestLogClosedImpl(model: any): void {
  const wp = model.hudManager?.worldPanels
  const act0 = wp ? wp.selectedActTab - 1 : model.world.questLog.actTab
  // D2Client.dll 0x6FACE857 -> 0x6FACD8F0 -> 0x6FACCA00: flush displayState==0 quests when closing UI 0x0F.
  flushQuestAnimationsImpl(model, act0)
  if (wp) {
    wp.questSpeaking = false
    wp.cancelCloseButton()
  }
  model.world.questLog.speaking = false
  model.world.questLog.closeQuestLog()
}

export function replayQuestSpeechImpl(model: any, speechKey: string): void {
  if (!model.hudManager || !speechKey || speechKey === 'qstsnull' || speechKey === 'NONE') return
  const wp = model.hudManager.worldPanels
  const bodyText = wp.lookupQuestString(speechKey, wp.lang) ?? lookupTbl(speechKey, wp.lang)
  if (!bodyText) return
  wp.questSpeaking = true
  model.world.questLog.speaking = true
  wp.openStandaloneSpeech('', bodyText, {
    tblKey: speechKey,
    mode: 1,
    onClose: () => {
      wp.questSpeaking = false
      model.world.questLog.speaking = false
    },
  })
}

export function toggleRunWalkImpl(model: any): boolean {
  const next = model.hudManager
    ? !model.hudManager.isRunning
    : !(model.predictor?.getSnapshot().running ?? true)
  if (model.hudManager) {
    model.hudManager.isRunning = next
    model.hudManager.syncPublishedState()
  }
  if (model.predictor) {
    model.predictor.setRunning(next)
  }
  return next
}

export function resolveActTabForAreaImpl(areaId: number, act0Based: number): number {
  if (areaId >= 109) return 5
  if (areaId >= 103) return 4
  if (areaId >= 75) return 3
  if (areaId >= 40) return 2
  if (areaId >= 1) return 1
  return Math.max(1, Math.min(5, (act0Based >= 1 && act0Based <= 5 ? act0Based : act0Based + 1)))
}

export function teleportWaypointImpl(model: any, waypointUnitId: number, destAreaId: number): void {
  model.waypointPacketSent = true
  model.activeWaypointUnitId = null
  model.world.clearWaypointInteraction()
  model.hudManager?.closeAllPanels()
  model.emitCommand({
    type: 'WaypointGo',
    waypointId: waypointUnitId,
    destAreaId,
  })
}

export function closeWaypointImpl(model: any): void {
  const unitId = model.activeWaypointUnitId ?? model.world.waypointUnitId
  const shouldSendCancel = !model.waypointPacketSent && unitId !== null
  model.waypointPacketSent = true
  model.activeWaypointUnitId = null
  model.world.clearWaypointInteraction()
  if (model.hudManager) {
    if (model.hudManager.leftPanel === 'waypoint') {
      model.hudManager.setLeftPanel('none')
    }
    if ((model.hudManager.worldPanels as any)?.activePanel === 'waypoint') {
      ;(model.hudManager.worldPanels as any).activePanel = 'none'
    }
  }
  if (shouldSendCancel && unitId !== null) {
    model.emitCommand({
      type: 'WaypointGo',
      waypointId: unitId,
      destAreaId: 0,
    })
  }
}

export function teleportToLevelImpl(model: any, destAreaId: number): void {
  if (destAreaId === 0) {
    model.closeWaypoint()
    return
  }
  const unitId = model.world.waypointUnitId ?? model.activeWaypointUnitId
  if (unitId === null) {
    console.error('HudModel.teleportToLevel: no active waypoint unitId (0x63 WaypointMenu not open or expired)')
    model.waypointPacketSent = true
    model.activeWaypointUnitId = null
    if (model.hudManager?.leftPanel === 'waypoint') {
      model.hudManager.closeAllPanels()
    }
    return
  }
  model.teleportWaypoint(unitId, destAreaId)
}

export function dropGoldImpl(model: any, amount: number): void {
  const unitId = model.world.selfId
  if (!unitId) throw new Error('HudModel.dropGold: self unit id not assigned yet')
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'DropGold', unitId, amount })
}

export function useItemImpl(model: any, itemId: number): void {
  const item =
    model.world.containers.inventory.get(itemId) ??
    model.world.containers.cube.get(itemId) ??
    model.world.containers.stash.get(itemId)
  const code = (item?.code ?? '').trim().toLowerCase()
  if (code === 'bks') {
    if (model.hudManager) {
      model.hudManager.worldPanels.openBarkscroll(false, model.world.questLog.cairnStoneOrder)
      model.hudManager.setLeftPanel('barkscroll')
    }
    return
  }
  if (code === 'bkd') {
    if (model.hudManager) {
      model.hudManager.worldPanels.openBarkscroll(true, model.world.questLog.cairnStoneOrder)
      model.hudManager.setLeftPanel('barkscroll')
    }
    model.emitCommand({ type: 'SelectMainItem', itemId: itemId >>> 0 })
    return
  }
  if (code === 'tr1') {
    if (model.hudManager) {
      if (typeof model.hudManager.openRecipeScroll113c === 'function') {
        model.hudManager.openRecipeScroll113c()
      } else if (model.hudManager.worldPanels?.openRecipeScroll?.()) {
        model.hudManager.setLeftPanel('recipescroll')
      }
    }
    const self = model.world.self
    model.emitCommand({ type: 'ItemUse', itemId, at: { x: self.x, y: self.y } })
    return
  }
  if (code === '0sc' || code === 'trs') {
    model.emitCommand({ type: 'SelectMainItem', itemId: itemId >>> 0 })
    return
  }
  const self = model.world.self
  model.emitCommand({ type: 'ItemUse', itemId, at: { x: self.x, y: self.y } })
}

export function castTownPortalImpl(model: any): void {
  const invSource = model.world?.containers?.inventory
    ? townPortalSource(model.world.containers.inventory.values())
    : null
  if (invSource !== null) {
    const self = model.world.self
    model.emitCommand({
      type: 'ItemUse',
      itemId: invSource.id >>> 0,
      at: { x: self.x, y: self.y },
    })
    return
  }
  const beltSource = model.world?.containers?.belt
    ? townPortalSource(model.world.containers.belt.values())
    : null
  if (beltSource !== null) {
    model.emitCommand({
      type: 'BeltUse',
      itemId: beltSource.id >>> 0,
      shift: false,
    })
    return
  }
  model.emitCommand({ type: 'TownPortal' })
}

export function pickupItemToCursorImpl(model: any, itemId: number): void {
  model.emitCommand({ type: 'ItemToCursor', itemId })
  const { npcId, activeWindow } = model.world.npcInteraction
  if (ARTISAN_WINDOWS.has(activeWindow) && ARTISAN_NAMES[model.world.getUnit('monster', npcId)?.classId ?? -1] !== undefined) reopenArtisan(model, npcId)
}

function reopenArtisan(model: any, npcId: number): void {
  const { window, activeWindow } = model.world.npcInteraction
  const [pending, panel] = [model.pendingArtisanConfirmNpcId, model.hudManager?.leftPanel]
  const target = { unitType: 1, id: npcId }
  model.pendingArtisanConfirmNpcId = npcId
  ;[{ type: 'NpcCancel', target }, { type: 'Interact', target }, { type: 'NpcInit', target }].forEach((command) => model.emitCommand(command))
  Object.assign(model.world.npcInteraction, { window, activeWindow })
  model.pendingArtisanConfirmNpcId = pending
  if (model.hudManager) model.hudManager.leftPanel = panel
}

export function placeCursorItemImpl(model: any, itemId: number, col: number, row: number, buffer = 0): void {
  model.emitCommand({ type: 'ItemPlace', itemId, x: col, y: row, buffer })
}

export function equipItemImpl(model: any, itemId: number, slot: EquipSlotId | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_TO_BODY_LOC[slot]
  model.emitCommand({ type: 'ItemEquip', itemId, slot: bodyLoc })
}

export function unequipItemImpl(model: any, slot: EquipSlotId | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_TO_BODY_LOC[slot]
  model.emitCommand({ type: 'ItemUnequip', slot: bodyLoc })
}

export function dropItemImpl(model: any, itemId: number): void {
  model.emitCommand({ type: 'ItemDrop', itemId })
}

export function transmuteCubeImpl(model: any): void {
  model.emitCommand({ type: 'ClickButton', buttonId: ClickButtonId.Transmute, amount: 0 })
  const cubeMap = model.world?.containers?.cube
  if (cubeMap && typeof cubeMap.values === 'function') {
    const hint = resolveCubeQuestDifficultyMismatchHint113c({
      cubeItems: cubeMap.values(),
      gameDifficulty: model.world?.difficulty ?? 0,
      lang: model.hud?.lang ?? model.world?.lang,
    })
    if (hint !== null) {
      model.world?.emitQuestQolHint?.(hint)
      model.hud?.worldPanels?.showVendorStatus?.(hint, 'red')
    }
  }
}

export function buyFromNpcImpl(
  model: any,
  p: { npcId: number; itemId: number; itemMode: number; gamble: boolean; shiftFill: boolean; cost: number },
): void {
  model.emitCommand({ type: 'NpcBuy', ...p })
}

export function sellToNpcImpl(
  model: any,
  p: { npcId: number; itemId: number; itemMode: number; cost: number },
): void {
  model.emitCommand({ type: 'NpcSell', ...p })
}

export function repairItemAtNpcImpl(
  model: any,
  p: { npcId: number; itemId: number; itemMode: number; durability: number },
): void {
  model.emitCommand({ type: 'NpcRepairItem', ...p })
}

export function repairAllAtNpcImpl(model: any, npcId: number): void {
  model.emitCommand({ type: 'NpcRepairAll', npcId })
}

export function identifyAllAtNpcImpl(model: any, npcId: number): void {
  model.emitCommand({ type: 'NpcIdentifyAll', npcId })
}

export function openNpcTradeImpl(model: any, npcId: number): void {
  model.requireVendorPrice()
  model.requireVendorRepairAll()
  // D2Client.dll 0x6FAF6150 & 0x6FAF8C80 (D2CLIENT_OpenNPCStore):
  // when the world is populated and the monster NPC unit is absent (unloaded via 0x0A / 0x08 RoomHide),
  // abort store opening and cancel stale session state cleanly (#2009).
  const worldHasUnits =
    model.world.selfId !== 0 || model.world.areaId !== 0 || model.world.units.size > 0
  if (worldHasUnits && !model.world.getUnit('monster', npcId)) {
    model.cancelNpcSession(npcId)
    return
  }
  model.emitCommand({ type: 'NpcOpenTrade', npcId })
  model.syncFromWorld()
}

export function openNpcGambleImpl(model: any, npcId: number): void {
  const worldHasUnits =
    model.world.selfId !== 0 || model.world.areaId !== 0 || model.world.units.size > 0
  if (worldHasUnits && !model.world.getUnit('monster', npcId)) {
    model.cancelNpcSession(npcId)
    return
  }
  const npcClass = model.npcClassOf(npcId)
  if (!GAMBLE_NPC_CLASS_IDS.has(npcClass)) throw new Error(`HudModel.openNpcGamble: NPC class ${npcClass} does not gamble`)
  model.requireVendorPrice()
  model.requireVendorRepairAll()
  model.emitCommand({ type: 'NpcOpenGamble', npcId })
  model.syncFromWorld()
}

export function closeNpcImpl(model: any, npcId: number): void {
  model.pendingArtisanConfirmNpcId = null
  const cmd: ClientCommand = { type: 'NpcCancel', target: { unitType: UNIT_TYPE_MONSTER, id: npcId } }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function cancelNpcSessionImpl(model: any, npcId?: number): void {
  const hud = model.hudManager
  const wp = hud?.worldPanels as any
  const npcInt = model.world.npcInteraction
  const targetNpcId =
    npcId ??
    (npcInt?.unitType !== 2 ? npcInt?.npcId : null) ??
    wp?.npcMenu?.npcUnitId ??
    wp?.npcMenu?.npcId ??
    (typeof wp?.npcSpeech?.npcId === 'number' && wp.npcSpeech.npcId > 0
      ? wp.npcSpeech.npcId
      : null) ??
    (hud?.leftPanel === 'vendor' ? wp?.vendorNpcId : null) ??
    wp?.activeNpcId ??
    0
  const closingPanel = hud?.leftPanel ?? 'none'
  const wasArtisanPanel =
    closingPanel === 'imbue' ||
    closingPanel === 'add_sockets' ||
    closingPanel === 'personalize'
  const hadSpeechToClose = Boolean(
    wp?.npcSpeech && (targetNpcId === 0 || wp.npcSpeech.npcId === targetNpcId),
  )
  let returnedSlotItem: any = null
  if (hud && wasArtisanPanel && wp?.questRewardItem) {
    if (!hud.inventory.cursorItem) {
      returnedSlotItem = wp.questRewardItem
      hud.inventory.cursorItem = wp.questRewardItem
    } else {
      hud.inventory.autoPlaceInGrid(wp.questRewardItem)
    }
    wp.questRewardItem = null
    wp.hoveredQuestRewardItem = null
  }
  if (targetNpcId > 0) {
    model.closeNpc(targetNpcId)
  }
  if (
    returnedSlotItem &&
    hud &&
    !hud.inventory.cursorItem &&
    !model.world.containers?.cursor
  ) {
    hud.inventory.cursorItem = returnedSlotItem
    model.lastSyncedCursorItemRef = returnedSlotItem
  }
  if (hud) {
    if (wp?.npcMenu) {
      wp.npcMenu = null
    }
    if (
      hadSpeechToClose ||
      (wp?.npcSpeech && (targetNpcId === 0 || wp.npcSpeech.npcId === targetNpcId))
    ) {
      if (wp) wp.npcSpeech = null
      wp?.onCloseNpcSpeech?.()
    }
    if (wp && (targetNpcId === 0 || wp.activeNpcId === targetNpcId)) {
      wp.activeNpcId = null
    }
    const keepInvOpenForCursor = wasArtisanPanel && Boolean(hud.inventory?.cursorItem)
    if (hud.leftPanel === 'vendor') {
      wp?.clearVendorShop?.()
      hud.hideLeftPanelFromWorld?.('vendor')
    } else if (
      hud.leftPanel === 'hire' ||
      hud.leftPanel === 'imbue' ||
      hud.leftPanel === 'add_sockets' ||
      hud.leftPanel === 'personalize'
    ) {
      hud.leftPanel = 'none'
      if (wp) wp.activePanel = 'none'
      if (hud.rightPanel === 'inv' && !keepInvOpenForCursor) {
        hud.rightPanel = 'none'
        if (hud.inventory) hud.inventory.visible = false
      }
      hud.syncPublishedState?.()
    } else if (keepInvOpenForCursor) {
      hud.rightPanel = 'inv'
      if (hud.inventory) hud.inventory.visible = true
      hud.syncPublishedState?.()
    }
  }
}

function isNpcShopTxBlocked0x6FAF7AB0(model: any): boolean {
  const pending = model.world?.npcShopPendingTx
  if (pending?.awaitingRemoval) return true
  const cooldownUntil = model.world?.npcShopCooldownUntilMs ?? 0
  if (cooldownUntil > 0) {
    const now = typeof model.now === 'function' ? model.now() : Date.now()
    if (now < cooldownUntil) return true
  }
  return false
}

export function vendorBuyImpl(model: any, itemId: number, shiftFill: boolean): boolean {
  const store = model.requireOpenStore('vendorBuy')
  // D2Client.dll 0x6FAF7AB0: enforce pending-tx lock ([0x6FBC978E]) and cooldown deadline ([0x6FBC974F]).
  if (isNpcShopTxBlocked0x6FAF7AB0(model)) return false
  const item = model.world.containers.shop.get(itemId)
  if (!item) throw new Error(`HudModel.vendorBuy: shop item #${itemId} not in the store`)
  const cost = model.requireVendorPrice()(item, store.gamble ? 2 : 0, store.ctx)
  // D2Client.dll 0x6faf6f5c..0x6faf6f6f: `g_bIsRepairAll` (`[0x6fbcbc90]`) is 0 for buy (`0x32`),
  // so `je 0x6faf6fac` bypasses the 2000 ms `[0x6fbd3484]` Repair-All throttle (#1304).
  // D2Client.dll 0x6faf709c..0x6faf70a1: the 0x32 buy request stores the store item's dropsound (0x6fb31e40)
  // in [0x6fbc9753]; the S2C 0x2A result-0 reply plays it and clears it (0x6fafb694..0x6fafb6ae) (#991).
  model.pendingVendorBuySoundId = resolveItemDropSoundId113c(item)
  model.buyFromNpc({
    npcId: store.npcId,
    itemId,
    itemMode: 0,
    gamble: store.gamble,
    shiftFill: store.gamble ? false : shiftFill,
    cost,
  })
  return true
}

export function vendorSellImpl(model: any, itemId: number): boolean {
  const store = model.requireOpenStore('vendorSell')
  // D2Client.dll 0x6FAF7AB0: enforce pending-tx lock ([0x6FBC978E]) and cooldown deadline ([0x6FBC974F]).
  if (isNpcShopTxBlocked0x6FAF7AB0(model)) return false
  const item = model.requirePlayerItem(itemId, 'vendorSell')
  const code = (item.code ?? '').trim().toLowerCase()
  if (item.isEar || QUEST_ITEM_CODES.has(code)) return false
  const cost = model.requireVendorPrice()(item, 1, store.ctx)
  if (cost <= 0) return false
  // D2Client.dll 0x6faf6f5c..0x6faf6f6f (`[0x6fbcbc90] == 0` -> `je 0x6faf6fac`) and 0x6fb46d5f
  // (cursor sell -> `0x33` directly): sell (`0x33`) bypasses the 2000 ms Repair-All throttle (#1304).
  const itemMode = model.playerItemMode(item)
  model.sellToNpc({ npcId: store.npcId, itemId, itemMode, cost })
  return true
}

/** Sounds.txt 15 `cursor_repair_item` (cursor\repair.wav). */
export const NPC_REPAIR_SOUND_ID = 15

export function vendorRepairItemImpl(model: any, itemId: number): boolean {
  const store = model.requireOpenStore('vendorRepairItem')
  const item = model.requirePlayerItem(itemId, 'vendorRepairItem')
  const isEth =
    Boolean(item.ethereal) ||
    ((item.rawFlags ?? 0) & 0x400000) !== 0 ||
    (typeof item.flags === 'number' && (item.flags & 0x400000) !== 0) ||
    (typeof item.flags === 'object' && Boolean((item.flags as any)?.ethereal))
  if (isEth) return false
  const curDur = item.curDurability ?? item.durability ?? 0
  const maxDur = item.maxDurability ?? 0
  if (maxDur <= 0 || curDur >= maxDur) return false
  // D2Client.dll 0x6faf6f36..0x6faf6f48: trade mode 3 (repair) plays cursor_repair_item (#991),
  // and at 0x6faf6f5c..0x6faf6f6f `g_bIsRepairAll` (`[0x6fbcbc90]`) is 0 for single-item repair,
  // so `je 0x6faf6fac` bypasses the 2000 ms Repair-All throttle (#1304).
  model.uiSound?.(NPC_REPAIR_SOUND_ID)
  const isCursor = model.world.containers.cursor?.id === itemId
  const itemMode = isCursor ? 4 : 0
  model.repairItemAtNpc({ npcId: store.npcId, itemId, itemMode, durability: curDur })
  return true
}

export function vendorRepairAllImpl(model: any): boolean {
  const store = model.requireOpenStore('vendorRepairAll')
  // D2Client.dll 0x6faf6f36..0x6faf6f48: trade mode 3 plays cursor_repair_item before the
  // 2000 ms Repair-All throttle (`0x6fbcbc90 != 0` -> `0x6faf6f71..0x6faf6fa5`, `0x7d0` ms on `[0x6fbd3484]`).
  model.uiSound?.(NPC_REPAIR_SOUND_ID)
  if (model.isThrottled('repair')) return false
  model.repairAllAtNpc(store.npcId)
  return true
}

export function depositGoldImpl(model: any, amount: number): void {
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'ClickButton', buttonId: ClickButtonId.DepositGold, amount })
}

export function withdrawGoldImpl(model: any, amount: number): void {
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'ClickButton', buttonId: ClickButtonId.WithdrawGold, amount })
}

export function closeStashImpl(model: any): void {
  const cmd: ClientCommand = { type: 'ClickButton', buttonId: ClickButtonId.CloseStash, amount: 0 }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function closeCubeImpl(model: any): void {
  const cmd: ClientCommand = { type: 'ClickButton', buttonId: ClickButtonId.CloseCube, amount: 0 }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function itemToCubeImpl(model: any, itemId: number, cubeId: number): void {
  model.emitCommand({ type: 'ItemToCube', itemId: itemId >>> 0, cubeId: cubeId >>> 0 })
}
