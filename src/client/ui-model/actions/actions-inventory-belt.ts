/**
 * Stat/skill allocation, hotkey, belt, equipment, inventory, cursor, stash, and cube command actions.
 */

import { ClickButtonId } from '../../../netproto/index.ts'
import type { ClientCommand, Hand, ItemData } from '../../../netproto/index.ts'
import { townPortalSource } from '../../../common/items/town-portal.ts'
import { resolveCubeQuestDifficultyMismatchHint113c } from '../../world/quest-item-difficulty-qol.ts'
import { BELT_COLS } from '../../../common/items/belt-model.ts'
import type { BaseStatKey } from '../../ui/character-sheet.ts'
import type { EquipSlotId } from '../../ui/inventory.ts'
import { STAT_KEY_TO_D2_STAT_ID } from '../hud-item-adapter.ts'
import { EQUIP_SLOT_TO_BODY_LOC } from '../../world/hud-skill-bonuses.ts'
import type {
  HudHotkeysCompat,
  HudItemCompat,
  HudMercView,
  HudModelContext,
  HudSelfCompat,
  HudWorldPanelsCompat,
  PendingBeltUseEntry113c,
  PendingSkillBatch,
} from '../hud-model-context.ts'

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

/**
 * Minimum spacing (ms) between consecutive `AddSkillPoint (0x3B)` packets in a `Shift+Click` +5 batch.
 * Must exceed `C2S_IDENTICAL_DEDUPE_DEFAULT_WINDOW_MS_113C` (`0xc8 = 200 ms`) because `0x3B` carries no
 * wire count byte and identical repeats inside 200 ms are dropped at `D2Client 0x6fac4446`.
 */
export const SKILL_BATCH_INTERVAL_MS = 205

export function allocateStatImpl(model: HudModelContext, key: BaseStatKey, count?: number): boolean {
  const statId = STAT_KEY_TO_D2_STAT_ID[key]
  if (count !== undefined && count > 1) {
    model.emitCommand({ type: 'AddStatPoint', statId, count })
  } else {
    model.emitCommand({ type: 'AddStatPoint', statId })
  }
  return true
}

export function allocateSkillImpl(model: HudModelContext, skillId: number, count?: number): boolean {
  const safeCount = count !== undefined && Number.isFinite(count) ? Math.max(1, Math.trunc(count)) : 1
  const pending = model.pendingSkillBatch as PendingSkillBatch | null | undefined
  if (pending && pending.remaining > 0) {
    if (safeCount > 1 || pending.skillId === skillId) {
      return false
    }
    const unspent = (model.world?.self as HudSelfCompat | undefined)?.skillPoints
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

export function tickSkillBatchAllocationImpl(model: HudModelContext, nowMs: number): void {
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
  const unspent = (model.world?.self as HudSelfCompat | undefined)?.skillPoints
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

function resolveChargedItemIdForSkill(model: HudModelContext, skillId: number, itemId = 0xffffffff): number {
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

function isClientSkillSelectable(model: HudModelContext, skillId: number, itemId = 0xffffffff): boolean {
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

export function selectSkillImpl(model: HudModelContext, hand: Hand, skillId: number, itemId = 0xffffffff): void {
  const resolvedItemId = resolveChargedItemIdForSkill(model, skillId, itemId)
  if (!isClientSkillSelectable(model, skillId, resolvedItemId)) return
  model.emitCommand({ type: 'SelectSkill', hand, skill: skillId, itemId: resolvedItemId })
}

export function assignSkillHotkeyImpl(
  model: HudModelContext,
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

export function activateSkillHotkeyImpl(model: HudModelContext, slot: number): boolean {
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
    if (model.hudManager?.hotkeys) (model.hudManager.hotkeys as HudHotkeysCompat).lastSelectedSlot = slot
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
    if (model.hudManager?.hotkeys) (model.hudManager.hotkeys as HudHotkeysCompat).lastSelectedSlot = slot
    model.selectSkill(hudBinding.side, hudBinding.skillId, resolvedItemId)
    return true
  }
  return false
}

export function cycleBoundSkillsImpl(model: HudModelContext, step: -1 | 1): boolean {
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
      : ((model.hudManager?.hotkeys as HudHotkeysCompat | undefined)?.lastSelectedSlot ?? 0) & 0x0f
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
  if (model.hudManager?.hotkeys) (model.hudManager.hotkeys as HudHotkeysCompat).lastSelectedSlot = matchedSlot
  model.selectSkill('right', matchedEntry.skillId, matchedEntry.itemId)
  return true
}

export function autoBeltItemImpl(model: HudModelContext, itemId: number): boolean {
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

export function useBeltSlotImpl(model: HudModelContext, slotIndex: number, shift = false): boolean {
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
    const pendingByCol: (PendingBeltUseEntry113c | number | null)[] = (model._pendingBeltUseByCol ??= [
      null,
      null,
      null,
      null,
    ])
    const pendingEntry = pendingByCol[slotIndex]
    if (pendingEntry !== null && pendingEntry !== undefined) {
      if (typeof pendingEntry === 'object' && nowMs >= pendingEntry.expiresAtMs) {
        pendingByCol[slotIndex] = null
      } else if ((typeof pendingEntry === 'number' ? pendingEntry : pendingEntry.itemId) === beltItem.id) {
        return false
      }
    }
  }
  if (effectiveShift) {
    // 1.13c D2Client.dll 0x6fad9a56..0x6fad9b0b:
    // Requires a living mercenary (`0x6fad9a6a`); mercenaries only accept healing ('healpotion')
    // and rejuvenation ('rejuvpotion') potions. Mana, Stamina, Antidote, and Thawing potions are
    // rejected with speech 0x55 ("I can't use that").
    const merc = (model.world.merc ?? model.hudManager?.merc) as HudMercView | null | undefined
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
      const pendingByCol: (PendingBeltUseEntry113c | number | null)[] = (model._pendingBeltUseByCol ??= [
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
      const pendingByCol: (PendingBeltUseEntry113c | number | null)[] = (model._pendingBeltUseByCol ??= [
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

export function swapEquipItemImpl(model: HudModelContext, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swap2HandedItemImpl(model: HudModelContext, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap2Handed', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swap2HandedDualImpl(model: HudModelContext, itemId: number, slot: EquipSlotId | string | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_ALIAS_MAP[slot]
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(bodyLoc) || bodyLoc! <= 0) return
  model.emitCommand({ type: 'ItemSwap2HandedDual', itemId: itemId >>> 0, slot: bodyLoc! >>> 0 })
}

export function swapContainerItemImpl(
  model: HudModelContext,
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

export function putBeltItemImpl(model: HudModelContext, itemId: number, slot: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(slot) || slot < 0 || slot >= 16) return
  model.emitCommand({ type: 'BeltPut', itemId: itemId >>> 0, slot: slot >>> 0 })
}

export function removeBeltItemImpl(model: HudModelContext, itemId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0) return
  model.emitCommand({ type: 'BeltRemove', itemId: itemId >>> 0 })
}

export function swapBeltItemImpl(model: HudModelContext, cursorItemId: number, beltItemId: number): void {
  if (!Number.isFinite(cursorItemId) || cursorItemId <= 0 || !Number.isFinite(beltItemId) || beltItemId <= 0) return
  model.emitCommand({ type: 'BeltSwap', cursorItemId: cursorItemId >>> 0, beltItemId: beltItemId >>> 0 })
}

export function identifyItemImpl(model: HudModelContext, itemId: number, scrollId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(scrollId) || scrollId <= 0) return
  model.emitCommand({ type: 'IdentifyItem', itemId: itemId >>> 0, scrollId: scrollId >>> 0 })
}

export function socketItemImpl(model: HudModelContext, itemId: number, targetItemId: number): void {
  if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(targetItemId) || targetItemId <= 0) return
  const targetItem = model.findWorldItem(targetItemId)
  if (targetItem) {
    const maxSockets = (targetItem as HudItemCompat).sockets ?? targetItem.totalSockets ?? 0
    if (maxSockets > 0) {
      const used = model.world.containers.sockets.get(targetItemId)?.length ?? 0
      if (used >= maxSockets) return
    }
  }
  model.emitCommand({ type: 'SocketItem', itemId: itemId >>> 0, targetItemId: targetItemId >>> 0 })
}

export function scrollToBookImpl(model: HudModelContext, scrollId: number, bookId: number): void {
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

export function swapWeaponsImpl(model: HudModelContext): void {
  // D2Client.dll 0x6FAEA9C0 -> 0x6FB40F60:
  // Abort if UI[0x0C] NPC shop, UI[0x17] trade, or UI[0x19] stash is open, or Classic
  // (`!Fog.#10227` clientExpansion at 0x6FB40F61 or `![0x6FBC9854]` expansion).
  const left = model.hudManager?.leftPanel
  if (left === 'vendor' || left === 'trade' || left === 'stash') return
  if (model.world?.expansion === false || model.world?.clientExpansion === false) return
  if (model.hudManager?.worldPanels) {
    ;(model.hudManager.worldPanels as HudWorldPanelsCompat).hoveredItem = null
  }
  // 0x6FB40F75..0x6FB40F82: `mov ebx,1; call 0x6FB38A70` plays sound 1, then 0x6FB40F8C..0x6FB40F91
  // sends the one-byte C2S 0x60. (0x6FB31CE0, called afterwards for the items in body locations 4 and
  // 5, queues a timed unit event with state 0x36 and callback 0x6FB31A90; it plays nothing.)
  model.hudManager?.onPlayUiSound?.(1)
  model.emitCommand({ type: 'SwapWeapons' })
}

export function toggleRunWalkImpl(model: HudModelContext): boolean {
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

export function dropGoldImpl(model: HudModelContext, amount: number): void {
  const unitId = model.world.selfId
  if (!unitId) throw new Error('HudModel.dropGold: self unit id not assigned yet')
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'DropGold', unitId, amount })
}

export function useItemImpl(model: HudModelContext, itemId: number): void {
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

export function castTownPortalImpl(model: HudModelContext): void {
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

export function pickupItemToCursorImpl(model: HudModelContext, itemId: number): void {
  model.emitCommand({ type: 'ItemToCursor', itemId })
  const { npcId, activeWindow } = model.world.npcInteraction
  if (
    npcId !== null &&
    activeWindow !== undefined &&
    ARTISAN_WINDOWS.has(activeWindow) &&
    ARTISAN_NAMES[model.world.getUnit('monster', npcId)?.classId ?? -1] !== undefined
  ) {
    reopenArtisan(model, npcId)
  }
}

function reopenArtisan(model: HudModelContext, npcId: number): void {
  const { window, activeWindow } = model.world.npcInteraction
  const [pending, panel] = [model.pendingArtisanConfirmNpcId, model.hudManager?.leftPanel]
  const target = { unitType: 1 as const, id: npcId }
  model.pendingArtisanConfirmNpcId = npcId
  const cmds: readonly ClientCommand[] = [
    { type: 'NpcCancel', target },
    { type: 'Interact', target },
    { type: 'NpcInit', target },
  ]
  cmds.forEach((command) => model.emitCommand(command))
  Object.assign(model.world.npcInteraction, { window, activeWindow })
  model.pendingArtisanConfirmNpcId = pending
  if (model.hudManager && panel !== undefined) model.hudManager.leftPanel = panel
}

export function placeCursorItemImpl(model: HudModelContext, itemId: number, col: number, row: number, buffer = 0): void {
  model.emitCommand({ type: 'ItemPlace', itemId, x: col, y: row, buffer })
}

export function equipItemImpl(model: HudModelContext, itemId: number, slot: EquipSlotId | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_TO_BODY_LOC[slot]
  model.emitCommand({ type: 'ItemEquip', itemId, slot: bodyLoc })
}

export function unequipItemImpl(model: HudModelContext, slot: EquipSlotId | number): void {
  const bodyLoc = typeof slot === 'number' ? slot : EQUIP_SLOT_TO_BODY_LOC[slot]
  model.emitCommand({ type: 'ItemUnequip', slot: bodyLoc })
}

export function dropItemImpl(model: HudModelContext, itemId: number): void {
  model.emitCommand({ type: 'ItemDrop', itemId })
}

export function transmuteCubeImpl(model: HudModelContext): void {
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

export function depositGoldImpl(model: HudModelContext, amount: number): void {
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'ClickButton', buttonId: ClickButtonId.DepositGold, amount })
}

export function withdrawGoldImpl(model: HudModelContext, amount: number): void {
  if (!Number.isInteger(amount) || amount <= 0) return
  model.emitCommand({ type: 'ClickButton', buttonId: ClickButtonId.WithdrawGold, amount })
}

export function closeStashImpl(model: HudModelContext): void {
  const cmd: ClientCommand = { type: 'ClickButton', buttonId: ClickButtonId.CloseStash, amount: 0 }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function closeCubeImpl(model: HudModelContext): void {
  const cmd: ClientCommand = { type: 'ClickButton', buttonId: ClickButtonId.CloseCube, amount: 0 }
  model.world.noteOutgoingCommand(cmd)
  model.emitCommand(cmd)
  model.syncFromWorld()
}

export function itemToCubeImpl(model: HudModelContext, itemId: number, cubeId: number): void {
  model.emitCommand({ type: 'ItemToCube', itemId: itemId >>> 0, cubeId: cubeId >>> 0 })
}
