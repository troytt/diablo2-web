/**
 * Mercenary screen cursor-item eligibility preview (Diablo II v1.13c `D2Client.dll`).
 *
 * `0x6FB3E8E0` (called from the mercenary screen draw at `0x6FB4AFFB`, after the equipped-item pass
 * `0x6FB452A0`) walks the body-location table at `0x6FBCBD80` (stride `0x14`, 11 entries, index ==
 * body location). For every entry whose rectangle contains the mouse (`left <= x <= right`,
 * `top <= y <= bottom`, all inclusive, `0x6FB3E91B..0x6FB3E943`) and while an item is on the cursor
 * (`D2Common #11017`, `0x6FB3E8ED`), it fills `(left, top, left + width, top + height)` through
 * `0x6FB18970` with:
 *
 * - green (`[0x6FBBB331]`, `0x6FB3E9BD`) when all three hold:
 *   1. `D2Common #10217` (`0x6FD74C80`): the item type's `BodyLoc1` / `BodyLoc2` equals the slot;
 *   2. `0x6FB3C760`: the client mercenary item filter below;
 *   3. `D2Common #10244` (`0x6FD76DB0`): the mercenary meets the item requirements;
 * - red (`[0x6FBBB330]`, `0x6FB3E9E5`) otherwise.
 *
 * The slot being occupied or empty plays no part in the decision.
 */
import { itemTypeIsA } from './item-types.ts'

/** MonStats ids compared by `0x6FB3C760` (`0x6FB3C7E3..0x6FB3C867`). */
export const HIRELING_CLASS_ROGUE_113C = 0x10f
export const HIRELING_CLASS_ACT2_113C = 0x152
export const HIRELING_CLASS_ACT3_113C = 0x167
export const HIRELING_CLASS_ACT5_FIRST_113C = 0x230
export const HIRELING_CLASS_ACT5_SECOND_113C = 0x231

export interface HirelingItemFilterInput113c {
  /** Game expansion flag `[0x6FBC9854]`. */
  readonly expansion: boolean
  /** Item flag `0x10` (identified). */
  readonly identified: boolean
  /** Item flag `0x100` (broken). */
  readonly broken: boolean
  /** `Weapons.txt` / `Armor.txt` `type` and `type2` codes of the base item (empty entries ignored). */
  readonly typeCodes: readonly string[]
  /** `Weapons.txt` `2handed` (`D2Common #10326`, item record byte `+0x11C`). */
  readonly twoHanded: boolean
  /** MonStats id of the mercenary (`0x6FAD16D0`). */
  readonly mercClassId: number
  /** `D2Common #10244` result for this item against the mercenary. */
  readonly meetsRequirements: boolean
}

function isType(typeCodes: readonly string[], target: string): boolean {
  for (const code of typeCodes) {
    if (code && itemTypeIsA(code, target)) return true
  }
  return false
}

/**
 * `D2Client.dll 0x6FB3C760`. ItemTypes ids: 2 `shie`, 3 `tors`, 0x1B `bow`, 0x1C `axe`, 0x1E `swor`,
 * 0x21 `spea`, 0x22 `pole`, 0x25 `helm`, 0x47 `phlm` (compiled row ids; the `Expansion` marker row
 * of `ItemTypes.txt` is not counted).
 */
export function checkItemCanEquipToHireling113c(input: HirelingItemFilterInput113c): boolean {
  // 0x6FB3C766..0x6FB3C777: Classic games never accept.
  if (!input.expansion) return false
  // 0x6FB3C77B..0x6FB3C7B1: must be identified and not broken.
  if (!input.identified || input.broken) return false
  const t = input.typeCodes
  // 0x6FB3C7B3..0x6FB3C7D0: body armor or helm.
  let ok = isType(t, 'tors') || isType(t, 'helm')
  switch (input.mercClassId) {
    case HIRELING_CLASS_ROGUE_113C:
      // 0x6FB3C80F
      if (isType(t, 'bow')) ok = true
      break
    case HIRELING_CLASS_ACT2_113C:
      // 0x6FB3C7F8..0x6FB3C80A
      if (isType(t, 'spea') || isType(t, 'pole')) ok = true
      break
    case HIRELING_CLASS_ACT3_113C:
      // 0x6FB3C816..0x6FB3C83D
      if (isType(t, 'shie')) ok = true
      if (isType(t, 'swor') && !input.twoHanded) ok = true
      break
    case HIRELING_CLASS_ACT5_FIRST_113C:
      // 0x6FB3C877..0x6FB3C89E
      if (isType(t, 'axe') && !input.twoHanded) ok = true
      if (isType(t, 'phlm')) ok = true
      break
    case HIRELING_CLASS_ACT5_SECOND_113C:
      // 0x6FB3C869..0x6FB3C89E
      if (isType(t, 'swor')) ok = true
      if (isType(t, 'phlm')) ok = true
      break
    default:
      break
  }
  // 0x6FB3C83F..0x6FB3C856: a type match still fails without the requirements.
  return ok && input.meetsRequirements
}

export interface HirelingSlotPreviewInput113c extends HirelingItemFilterInput113c {
  /** `D2Common #10217`: the item type's body locations include the hovered slot. */
  readonly bodyLocMatches: boolean
}

export type HirelingSlotPreviewTint113c = 'green' | 'red'

/** `D2Client.dll 0x6FB3E949..0x6FB3E9E5`: tint for a hovered mercenary slot while holding an item. */
export function resolveHirelingSlotPreviewTint113c(
  input: HirelingSlotPreviewInput113c,
): HirelingSlotPreviewTint113c {
  if (!input.bodyLocMatches) return 'red'
  if (!checkItemCanEquipToHireling113c(input)) return 'red'
  if (!input.meetsRequirements) return 'red'
  return 'green'
}

/**
 * Class clause of `D2Common #10244` for a non-player unit (`0x6FD77028..0x6FD77062`): an item with
 * no class restriction passes; a Barbarian-only item passes for monster classes `0x230..0x231`;
 * every other class-restricted item fails.
 */
export function hirelingPassesItemClassRestriction113c(
  itemClass: string | undefined,
  mercClassId: number,
): boolean {
  if (itemClass === undefined) return true
  return (
    itemClass === 'bar' &&
    mercClassId >= HIRELING_CLASS_ACT5_FIRST_113C &&
    mercClassId <= HIRELING_CLASS_ACT5_SECOND_113C
  )
}
