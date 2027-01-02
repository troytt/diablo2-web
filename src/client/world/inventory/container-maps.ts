/**
 * Client inventory container maps and 1.13c body-slot helpers.
 */

import type { ItemData } from '../../../netproto/index.ts'
import { resolveWeaponBase113c } from '../../../common/units/char-anim-speed.ts'
import {
  deriveWeaponGuidInBodyLocOrder113c,
  updateWeaponGuidOnInsert0x6FD70620,
  updateWeaponGuidOnRemoval0x6FD6FC70,
  type ArmInventory113c,
} from '../../../common/items/active-weapon-113c.ts'

export const CHARM_ITEM_CODES_113C = new Set(['cm1', 'cm2', 'cm3'])

/**
 * D2Common.#10332 (`0x6FD72470`, lookup table at `0x6FDEF028`, count 8 at `0x6FDEF020`),
 * called by `D2Client.dll 0x6FB31B70` to populate `[0x6FBCBF58]` / `[0x6FBCBF5C]` (active weapon slot 4/5).
 */
const WEAPON_CLASS_ENUM_10332: Readonly<Record<string, number>> = Object.freeze({
  bow: 1,
  '1hs': 2,
  '1ht': 3,
  stf: 4,
  '2hs': 5,
  '2ht': 6,
  xbw: 7,
  ht1: 12,
})

/** Resolves the 1.13c `D2Common.#10332` weapon-class enum stored in `[0x6FBCBF58]`/`[0x6FBCBF5C]`, or `0`. */
export function resolveWeaponClassEnum10332(code: string | undefined | null): number {
  const wclass = (resolveWeaponBase113c(code)?.wclass ?? '').trim().toLowerCase()
  return WEAPON_CLASS_ENUM_10332[wclass] ?? 0
}

const ITEM_FLAG_NOEQUIP_113C = 0x4000

export function clearNoEquipFlag113c(item: ItemData): Partial<ItemData> {
  const out: { rawFlags?: number; flags?: ItemData['flags'] } = {}
  if (typeof item.rawFlags === 'number' && (item.rawFlags & ITEM_FLAG_NOEQUIP_113C) !== 0) {
    out.rawFlags = (item.rawFlags & ~ITEM_FLAG_NOEQUIP_113C) >>> 0
  }
  if (typeof item.flags === 'number' && (item.flags & ITEM_FLAG_NOEQUIP_113C) !== 0) {
    out.flags = (item.flags & ~ITEM_FLAG_NOEQUIP_113C) >>> 0
  }
  return out
}

export function getBodySlot(item: ItemData): number {
  return item.bodyLoc || item.equippedSlot || (item as { equipSlot?: number }).equipSlot || 0
}

/**
 * D2Client.dll 0x6FB361A0 jump table 0x6FB36518 for bodyLoc 4..12:
 *   4 -> 5, 5 -> 4, 6..10 -> early return (0), 11 -> 5, 12 -> 4.
 */
export function getOppositeHandSlot(slot: number): number {
  return slot === 4 || slot === 11 ? 5 : slot === 5 || slot === 12 ? 4 : 0
}

export function isValidIndirectSwapSlot(slot: number): boolean {
  return slot === 4 || slot === 5 || slot === 11 || slot === 12
}

export function getSwapCounterpartSlot(slot: number): number {
  return slot === 4 ? 11 : slot === 11 ? 4 : slot === 5 ? 12 : slot === 12 ? 5 : 0
}

export class RevisionTrackedMap<K, V> extends Map<K, V> {
  private readonly onMutate: (() => void) | undefined

  constructor(onMutate?: () => void) {
    super()
    this.onMutate = onMutate
  }

  override set(key: K, value: V): this {
    super.set(key, value)
    this.onMutate?.()
    return this
  }

  override delete(key: K): boolean {
    const deleted = super.delete(key)
    if (deleted) {
      this.onMutate?.()
    }
    return deleted
  }

  override clear(): void {
    const hadEntries = this.size > 0
    super.clear()
    if (hadEntries) {
      this.onMutate?.()
    }
  }
}

/**
 * Body-location -> item map of one inventory that also maintains the v1.13c inventory weapon GUID
 * (`D2InventoryStrc +0x1C`): every arm (body location 4 / 5) insert runs `D2Common 0x6FD70620` and every arm
 * removal runs `D2Common 0x6FD6FC70`, exactly as the binary does when S2C item packets move arm items.
 * `D2Common #10641` (`0x6FD81B90`) needs that GUID to tell a dual wielder's composit weapon from the other one.
 */
export class ArmSlotMap extends RevisionTrackedMap<number, ItemData> {
  private guid = -1

  /** `pInventory+0x1C`; `-1` when no arm weapon owns it. */
  get weaponGuid(): number {
    return this.guid
  }

  override set(key: number, value: ItemData): this {
    if (key !== 4 && key !== 5) return super.set(key, value)
    const prev = super.get(key)
    const replaced = prev !== undefined && prev.id !== value.id
    if (prev !== undefined && replaced) {
      this.guid = updateWeaponGuidOnRemoval0x6FD6FC70(this.guid, prev, key, super.get(key === 4 ? 5 : 4))
    }
    super.set(key, value)
    if (prev === undefined || replaced) {
      this.guid = updateWeaponGuidOnInsert0x6FD70620(
        { rightArm: super.get(4), leftArm: super.get(5), weaponGuid: this.guid },
        value,
        key,
      )
    }
    return this
  }

  override delete(key: number): boolean {
    const prev = key === 4 || key === 5 ? super.get(key) : undefined
    const deleted = super.delete(key)
    if (deleted && prev !== undefined) {
      this.guid = updateWeaponGuidOnRemoval0x6FD6FC70(this.guid, prev, key, super.get(key === 4 ? 5 : 4))
    }
    return deleted
  }

  override clear(): void {
    super.clear()
    this.guid = -1
  }
}

/** Arm items + weapon GUID of a body-location map (`ArmSlotMap` history, else body-location insert order). */
export function readArmInventory113c(
  slots: ReadonlyMap<number, ItemData> | undefined,
): ArmInventory113c<ItemData> {
  const rightArm = slots?.get(4)
  const leftArm = slots?.get(5)
  const weaponGuid =
    slots instanceof ArmSlotMap ? slots.weaponGuid : deriveWeaponGuidInBodyLocOrder113c(rightArm, leftArm)
  return { rightArm, leftArm, weaponGuid }
}

export class MercContainerMap extends RevisionTrackedMap<number, ItemData> {
  private readonly bySlot: Map<number, ItemData>

  constructor(bySlot: Map<number, ItemData>, onMutate?: () => void) {
    super(onMutate)
    this.bySlot = bySlot
  }

  override get(key: number): ItemData | undefined {
    return super.get(key) ?? this.bySlot.get(key)
  }

  override has(key: number): boolean {
    return super.has(key) || this.bySlot.has(key)
  }
}
