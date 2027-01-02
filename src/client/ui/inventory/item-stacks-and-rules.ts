import {
  ASSASSIN_HAND_TO_HAND_CLAW_CODES,
  BARBARIAN_ONE_OR_TWO_HANDED_SWORD_CODES,
  CANONICAL_BOW_WEAPON_CODES,
  CANONICAL_CROSSBOW_WEAPON_CODES,
  CANONICAL_ONE_HANDED_WEAPON_CODES,
  CANONICAL_SHIELD_AND_OFFHAND_CODES,
  STRICT_TWO_HANDED_WEAPON_CODES,
  getEffectiveItemReqClass,
  itemToUiInventoryItem,
} from '../../../common/items/item-bridge.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type {
  CursorFootprintPreview113c,
  CursorItemGridPlacement,
  GridContainerKind113c,
  GridItemTintOptions113c,
  HandSlotItemCategory,
  PlayerItemRequirementContext,
} from './inventory-types.ts'
import type { D2ColorCode } from '../font.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../../../common/items/inventory-model.ts'
import { computeCursorItemGridPlacement, normalizeEquipSlotId } from './inventory-layout.ts'

/** Maximum scrolls held in a Tome of Town Portal (`tbk`) or Tome of Identify (`ibk`) per `Books.txt`. */
export const TOME_MAX_QUANTITY = 20

/** Maximum keys held in a Key stack (`key`) per `Misc.txt` (`maxstack = 12`). */
export const KEY_MAX_QUANTITY = 12

export function isTomeCode(code: string | undefined): code is 'tbk' | 'ibk' {
  const c = (code ?? '').trim().toLowerCase()
  return c === 'tbk' || c === 'ibk'
}

export function isKeyCode(code: string | undefined): code is 'key' {
  return (code ?? '').trim().toLowerCase() === 'key'
}

export function isScrollForTome(scrollCode: string | undefined, tomeCode: string | undefined): boolean {
  const sc = (scrollCode ?? '').trim().toLowerCase()
  const tc = (tomeCode ?? '').trim().toLowerCase()
  return (sc === 'tsc' && tc === 'tbk') || (sc === 'isc' && tc === 'ibk')
}

export function isKeyStackPair(cursorCode: string | undefined, targetCode: string | undefined): boolean {
  return isKeyCode(cursorCode) && isKeyCode(targetCode)
}

/**
 * Ground Truth (`data\global\excel\misc.txt` `useable === 1` in Diablo II v1.13c):
 * The exact 35 miscellaneous item codes that can be activated via right-click in the inventory.
 */
export const CANONICAL_MISC_USABLE_CODES: ReadonlySet<string> = new Set([
  'elx', 'hpo', 'mpo', 'hpf', 'mpf', 'vps', 'yps', 'rvs', 'rvl', 'wms',
  'tbk', 'ibk', 'tsc', 'isc', 'xyz', 'box', 'ass',
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5',
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5',
  'hrb', 'rps', 'rpl', 'bps', 'bpl', '0sc', 'trs', 'tr1', 'tr2', 'toa', 'bks', 'bkd',
])

export function isUsableRightClickItem(code: string | undefined): boolean {
  const c = (code ?? '').trim().toLowerCase()
  return CANONICAL_MISC_USABLE_CODES.has(c)
}

export function getTomeQuantity(item: UiInventoryItem): number {
  if (typeof item.quantity === 'number' && Number.isFinite(item.quantity)) {
    return Math.max(0, Math.trunc(item.quantity))
  }
  if (typeof item.rawItem?.quantity === 'number' && Number.isFinite(item.rawItem.quantity)) {
    return Math.max(0, Math.trunc(item.rawItem.quantity))
  }
  if ((isTomeCode(item.code) || isKeyCode(item.code)) && typeof item.rawItem?.stack === 'number' && Number.isFinite(item.rawItem.stack)) {
    return Math.max(0, Math.trunc(item.rawItem.stack))
  }
  const rawStatList = (item.rawItem as { readonly stats?: readonly { statId?: number; id?: number; value?: number }[] } | undefined)?.stats
  if (Array.isArray(rawStatList)) {
    const stat70 = rawStatList.find(s => (s.statId ?? s.id) === 70)?.value
    if (typeof stat70 === 'number' && Number.isFinite(stat70)) {
      return Math.max(0, Math.trunc(stat70))
    }
  }
  const baseMatch = /数量\s*[:：]\s*(\d+)|Quantity\s*[:：]\s*(\d+)/i.exec(item.baseNameZh ?? '')
  if (baseMatch) {
    return Math.max(0, Number(baseMatch[1] ?? baseMatch[2]))
  }
  for (const s of item.stats ?? []) {
    const statMatch = /数量\s*[:：]\s*(\d+)|Quantity\s*[:：]\s*(\d+)/i.exec(s.text)
    if (statMatch) {
      return Math.max(0, Number(statMatch[1] ?? statMatch[2]))
    }
  }
  return isTomeCode(item.code) ? TOME_MAX_QUANTITY : 1
}

export function setTomeQuantity(item: UiInventoryItem, newQty: number): UiInventoryItem {
  const maxQty =
    item.maxQuantity ??
    (isTomeCode(item.code)
      ? TOME_MAX_QUANTITY
      : isKeyCode(item.code)
        ? KEY_MAX_QUANTITY
        : 99)
  const qty = Math.max(0, Math.min(maxQty, Math.trunc(newQty)))
  ;(item as { quantity?: number }).quantity = qty

  if (item.baseNameZh && /数量\s*[:：]\s*\d+/i.test(item.baseNameZh)) {
    ;(item as { baseNameZh: string }).baseNameZh = item.baseNameZh.replace(/数量\s*[:：]\s*\d+/gi, `数量: ${qty}`)
  } else if (isTomeCode(item.code) && item.baseNameZh && !item.stats?.some(s => /数量\s*[:：]\s*\d+/i.test(s.text))) {
    ;(item as { baseNameZh: string }).baseNameZh = `${item.baseNameZh} (数量: ${qty})`
  }

  if (item.baseNameEn && /Quantity\s*[:：]\s*\d+/i.test(item.baseNameEn)) {
    ;(item as { baseNameEn: string }).baseNameEn = item.baseNameEn.replace(/Quantity\s*[:：]\s*\d+/gi, `Quantity: ${qty}`)
  }

  if (Array.isArray(item.stats)) {
    const hasQtyLine = item.stats.some(s => /^(数量|Quantity)\s*[:：]\s*\d+/i.test(s.text))
    if (hasQtyLine) {
      ;(item as { stats: readonly { text: string; color?: D2ColorCode }[] }).stats = item.stats.map(s =>
        /^(数量|Quantity)\s*[:：]\s*\d+/i.test(s.text) ? { ...s, text: `数量: ${qty}` } : s,
      )
    }
  }

  if (Array.isArray(item.statsEn)) {
    const hasQtyLineEn = item.statsEn.some(s => /^(数量|Quantity)\s*[:：]\s*\d+/i.test(s.text))
    if (hasQtyLineEn) {
      ;(item as { statsEn: readonly { text: string; color?: D2ColorCode }[] }).statsEn = item.statsEn.map(s =>
        /^(数量|Quantity)\s*[:：]\s*\d+/i.test(s.text) ? { ...s, text: `Quantity: ${qty}` } : s,
      )
    }
  }

  if (item.rawItem) {
    ;(item.rawItem as { quantity?: number; stack?: number }).quantity = qty
    ;(item.rawItem as { quantity?: number; stack?: number }).stack = qty
  }

  return item
}

export function withTomeQuantity(item: UiInventoryItem, quantity: number): UiInventoryItem {
  const cloned: UiInventoryItem = {
    ...item,
    stats: [...item.stats],
    ...(item.statsEn ? { statsEn: [...item.statsEn] } : {}),
  }
  return setTomeQuantity(cloned, quantity)
}

export function isUiItemUnidentified(item: UiInventoryItem): boolean {
  return Boolean(
    item.identified === false ||
    item.isGambleMystery === true ||
    item.rawItem?.identified === false ||
    item.rawItem?.isGambleMystery === true ||
    (item.rawItem?.flags !== undefined && item.rawItem.flags.identified === false),
  )
}

/**
 * Ground Truth (D2Client.dll 1.13c @ 0x6fb3c600..0x6fb3c712, table `0x6fbbb330..0x6fbbb334`):
 * 5-entry tint palette passed to `D2gfx#10014` (`0x6fabd0ba`) with `eDrawMode = 0` (`DRAWMODE_TRANS25` = `0.25` alpha):
 * - Index 0 (`RGB(128, 0, 0)`, `0x6fb3c6b0`): red — requirements not met and the other red clauses of
 *   `0x6fb45ab8..0x6fb45b47`; blocked cursor footprint (`0x6fb3e58c`).
 * - Index 1 (`RGB(0, 128, 0)`, `0x6fb3c6be`): green — the hovered item while the cursor is empty
 *   (`0x6fb459f7..0x6fb45a35`); free cursor footprint (`0x6fb3e520`).
 * - Index 2 (`RGB(0, 0, 128)`, `0x6fb3c6d1`): blue — usable identified item (`0x6fb45b25`).
 * - Index 3 (`RGB(128, 128, 0)`, `0x6fb3c6e4`): yellow — the single item a held item would swap with
 *   (`0x6fb3e5c4`).
 * - Index 4 (`RGB(128, 64, 64)`, `0x6fb3c6fa`): unidentified item that meets requirements (`0x6fb45b10`).
 */
export const GRID_ITEM_BG_RED = 'rgba(128, 0, 0, 0.25)'

export const GRID_ITEM_BG_GREEN = 'rgba(0, 128, 0, 0.25)'

export const GRID_ITEM_BG_BLUE = 'rgba(0, 0, 128, 0.25)'

export const GRID_ITEM_BG_YELLOW = 'rgba(128, 128, 0, 0.25)'

export const GRID_ITEM_BG_UNIDENTIFIED = 'rgba(128, 64, 64, 0.25)'

/**
 * `D2Client.dll 0x6FB3C600..0x6FB3C6A3`: fills per-cell inventory backdrop tint rectangles
 * clipped strictly to `[0, screenW) x [0, screenH)` (`0x6FBA9E14`, `0x6FBA9E18`) using palette
 * `[0x6FBBB330 + tintIndex]` at `DRAWMODE_TRANS25` (`0.25` alpha).
 */
export function drawGridItemBackdropCells113c(
  ctx: CanvasRenderingContext2D,
  origin: { readonly x: number; readonly y: number; readonly cellPx: number },
  col: number,
  row: number,
  w: number,
  h: number,
  tintIndex: 0 | 1 | 2 | 3 | 4,
  screenW?: number,
  screenH?: number,
): void {
  const boundW = screenW ?? (ctx.canvas?.width && ctx.canvas.width > 0 ? ctx.canvas.width : Number.POSITIVE_INFINITY)
  const boundH = screenH ?? (ctx.canvas?.height && ctx.canvas.height > 0 ? ctx.canvas.height : Number.POSITIVE_INFINITY)
  ctx.fillStyle = gridItemTintCss113c(tintIndex)
  const cellPx = origin.cellPx
  for (let r = row; r < row + h; r++) {
    const cy = origin.y + r * cellPx
    if (cy < 0 || cy >= boundH) continue
    for (let c = col; c < col + w; c++) {
      const cx = origin.x + c * cellPx
      if (cx < 0 || cx >= boundW) continue
      ctx.fillRect(cx, cy, cellPx, cellPx)
    }
  }
}

let _playerContextSeqCounter = 0

export function nextPlayerContextSeq(): number {
  return ++_playerContextSeqCounter
}

interface LegacyHandItemBase {
  readonly id?: string | undefined
  readonly type?: string | undefined
  readonly oneOrTwoHanded?: boolean | undefined
  readonly twoHanded?: boolean | undefined
}

interface LegacyHandItemLike {
  readonly code?: string | undefined
  readonly rawItem?: UiInventoryItem['rawItem']
  readonly base?: LegacyHandItemBase | undefined
  readonly type?: string | undefined
}

function getHandItemBase(item: UiInventoryItem): LegacyHandItemBase | undefined {
  const legacy: LegacyHandItemLike = item
  return item.rawItem?.base ?? legacy.base
}

function getHandItemCode(item: UiInventoryItem): string {
  const legacy: LegacyHandItemLike = item
  return (item.code ?? item.rawItem?.base?.id ?? legacy.base?.id ?? '').trim().toLowerCase()
}

function getHandItemRawType(item: UiInventoryItem): string {
  const legacy: LegacyHandItemLike = item
  return (item.rawItem?.base?.type ?? legacy.base?.type ?? legacy.type ?? '').trim().toLowerCase()
}

export function isAssassinClawItem(item: UiInventoryItem): boolean {
  const code = getHandItemCode(item)
  if (code.length > 0 && ASSASSIN_HAND_TO_HAND_CLAW_CODES.has(code)) {
    return true
  }
  const rawType = getHandItemRawType(item)
  return rawType === 'h2h' || rawType === 'h2h2'
}

export function classifyHandSlotItem(item: UiInventoryItem): HandSlotItemCategory {
  if (
    Array.isArray(item.allowedSlots) &&
    !item.allowedSlots.includes('weapon1') &&
    !item.allowedSlots.includes('weapon2')
  ) {
    return 'other'
  }
  const code = getHandItemCode(item)
  const rawType = getHandItemRawType(item)

  // 1. Explicit off-hand / shield check (Shields, Paladin Shields, Necromancer Shrunken Heads, Quivers)
  if (
    (Array.isArray(item.allowedSlots) &&
      item.allowedSlots.includes('weapon2') &&
      !item.allowedSlots.includes('weapon1')) ||
    rawType === 'shie' ||
    rawType === 'shield' ||
    rawType === 'ashd' ||
    rawType === 'head' ||
    rawType === 'bowq' ||
    rawType === 'xboq' ||
    (code.length > 0 && CANONICAL_SHIELD_AND_OFFHAND_CODES.has(code))
  ) {
    return 'offhand'
  }

  // 2. Explicit boolean flags on UiInventoryItem or rawItem.base
  const rawBase = getHandItemBase(item)
  if (item.oneOrTwoHanded === true || rawBase?.oneOrTwoHanded === true) {
    return 'barbarian_1or2h_weapon'
  }
  if (item.twoHanded === true || rawBase?.twoHanded === true) {
    return 'strict_two_handed_weapon'
  }
  if (item.twoHanded === false && item.oneOrTwoHanded === false) {
    return 'one_handed_weapon'
  }

  // 3. Canonical 1.13c Weapons.txt / Armor.txt code lookup
  if (code.length > 0) {
    if (BARBARIAN_ONE_OR_TWO_HANDED_SWORD_CODES.has(code)) {
      return 'barbarian_1or2h_weapon'
    }
    if (STRICT_TWO_HANDED_WEAPON_CODES.has(code)) {
      return 'strict_two_handed_weapon'
    }
    if (CANONICAL_ONE_HANDED_WEAPON_CODES.has(code)) {
      return 'one_handed_weapon'
    }
  }

  // 4. ItemType fallback for custom test fixtures without weapon codes
  if (
    rawType === 'bow' ||
    rawType === 'abow' ||
    rawType === 'xbow' ||
    rawType === 'pole' ||
    rawType === 'spea' ||
    rawType === 'aspe' ||
    rawType === 'staf'
  ) {
    return 'strict_two_handed_weapon'
  }

  return 'one_handed_weapon'
}

/**
 * 1.13c ground truth: determine whether a hand slot weapon requires both hands for the player's class.
 */
export function isTwoHandedForClass(item: UiInventoryItem, classCode?: CharacterClassCode | null): boolean {
  const cat = classifyHandSlotItem(item)
  if (cat === 'strict_two_handed_weapon') return true
  if (cat === 'barbarian_1or2h_weapon') return classCode !== 'bar'
  return false
}

/**
 * Ground Truth (`D2Common.dll` `0x6fd74eb0` `ITEMS_GetItemShoots`, `ItemTypes.txt` `Shoots` at `+0x0c`):
 * Resolves the ammunition quiver type shot by `item`:
 * - Bows & Amazon Bows (`bow`, `abow`, `CANONICAL_BOW_WEAPON_CODES`) -> `'bowq'`
 * - Crossbows (`xbow`, `CANONICAL_CROSSBOW_WEAPON_CODES`) -> `'xboq'`
 * - All other items -> `null`
 */
export function getItemShootsQuiverType(item: UiInventoryItem | null | undefined): 'bowq' | 'xboq' | null {
  if (!item) return null
  const code = getHandItemCode(item)
  if (code.length > 0) {
    if (CANONICAL_BOW_WEAPON_CODES.has(code)) return 'bowq'
    if (CANONICAL_CROSSBOW_WEAPON_CODES.has(code)) return 'xboq'
  }
  const rawType = getHandItemRawType(item)
  if (rawType === 'bow' || rawType === 'abow') return 'bowq'
  if (rawType === 'xbow') return 'xboq'
  return null
}

/**
 * Ground Truth (`D2Common.dll` `0x6fd74e60` `ITEMS_GetItemQuiver`, `ItemTypes.txt` `Quiver` at `+0x0e`):
 * Resolves the ammunition quiver type of `item` when `item` is a quiver:
 * - Arrow Quivers (`aqv`, `bowq`, `mboq`) -> `'bowq'`
 * - Bolt Quivers (`cqv`, `xboq`, `mxbq`) -> `'xboq'`
 * - All non-quiver items -> `null`
 */
export function getItemQuiverType(item: UiInventoryItem | null | undefined): 'bowq' | 'xboq' | null {
  if (!item) return null
  const code = getHandItemCode(item)
  if (code === 'aqv') return 'bowq'
  if (code === 'cqv') return 'xboq'
  const rawType = getHandItemRawType(item)
  if (rawType === 'bowq' || rawType === 'mboq' || rawType === 'aqv') return 'bowq'
  if (rawType === 'xboq' || rawType === 'mxbq' || rawType === 'cqv') return 'xboq'
  return null
}

/**
 * Ground Truth (`D2Common.dll` `0x6fd6f980` `INVENTORY_AreItemsCompatibleInHands(pUnit, item1, item2)`):
 * Determines whether `item1` and `item2` can be equipped simultaneously in `weapon1` and `weapon2`:
 * 1. (`0x6fd6f990..0x6fd6f9c8`): BEFORE checking `ITEMS_Is2Handed`, checks `ITEMS_GetItemShoots`:
 *    if `item1` shoots `item2` (`bow`/`abow` + `bowq`/`aqv`, or `xbow` + `xboq`/`cqv`) or `item2` shoots `item1`,
 *    returns `true`!
 * 2. (`0x6fd6f9ce..0x6fd6f9e4`): Calls `ITEMS_GetItemQuiver`: if either `item1` or `item2` is a quiver (`bowq` / `xboq`)
 *    and was not matched by its corresponding launcher above, returns `false` (quivers cannot pair with melee weapons,
 *    shields, or mismatched bows/crossbows).
 * 3. (`0x6fd6f9ea..0x6fd6fa1b`): Calls `ITEMS_Is2Handed` & `ITEMS_CanUnitUse2HandedAs1Handed`:
 *    if either item requires 2 hands for `classCode`, returns `false`.
 * 4. (`0x6fd6fa1c..0x6fd6fabd`): Checks 1H weapon + shield/shrunken-head (rejecting two off-hands) and
 *    class dual-wielding (Barbarian `bar` any 1H/1or2H weapon, Assassin `ass` two `h2h`/`h2h2` claws).
 */
export function areHandSlotItemsCompatible(
  item1: UiInventoryItem,
  item2: UiInventoryItem,
  classCode?: CharacterClassCode | null,
): boolean {
  // 1. Shoots + Quiver pair (`0x6fd6f990..0x6fd6f9c8`) — checked BEFORE 2H weapon restriction!
  const shoots1 = getItemShootsQuiverType(item1)
  const shoots2 = getItemShootsQuiverType(item2)
  const quiver1 = getItemQuiverType(item1)
  const quiver2 = getItemQuiverType(item2)
  if ((shoots1 !== null && shoots1 === quiver2) || (shoots2 !== null && shoots2 === quiver1)) {
    return true
  }

  // 2. Unmatched quiver (`0x6fd6f9ce..0x6fd6f9e4`) cannot pair with any other item
  if (quiver1 !== null || quiver2 !== null) {
    return false
  }

  const cat1 = classifyHandSlotItem(item1)
  const cat2 = classifyHandSlotItem(item2)
  if (cat1 === 'other' || cat2 === 'other') {
    return false
  }

  // 3. 2H weapon check (`0x6fd6f9ea..0x6fd6fa1b`)
  if (isTwoHandedForClass(item1, classCode) || isTwoHandedForClass(item2, classCode)) {
    return false
  }

  // 4. Cannot equip two shields / off-hands simultaneously (`0x6fd6fa8a..0x6fd6faae`)
  if (cat1 === 'offhand' && cat2 === 'offhand') {
    return false
  }

  // 5. One 1H weapon + one shield/shrunken-head (`0x6fd6fa8a..0x6fd6fab8`)
  if (cat1 === 'offhand' || cat2 === 'offhand') {
    return true
  }

  // 6. Dual Wielding (`0x6fd6fa25..0x6fd6fa88`):
  // - Barbarian (`bar`) can dual-wield any 1H or 1or2handed sword
  // - Assassin (`ass`) can dual-wield two Hand-to-Hand (`h2h` / `h2h2`) claws
  if (classCode === 'bar') {
    return true
  }
  if (classCode === 'ass' && isAssassinClawItem(item1) && isAssassinClawItem(item2)) {
    return true
  }
  return false
}

/**
 * 1.13c ground truth: checks if an item's allowedSlots includes slotId (with either-hand allowance for weapon1/weapon2).
 */
export function isItemAllowedInSlot(item: UiInventoryItem, rawSlotId: EquipSlotId | string): boolean {
  const slotId = normalizeEquipSlotId(rawSlotId)
  if (Array.isArray(item.allowedSlots) && !item.allowedSlots.includes(slotId)) {
    const isHandSlot = slotId === 'weapon1' || slotId === 'weapon2'
    const allowsEitherHand =
      item.allowedSlots.includes('weapon1') || item.allowedSlots.includes('weapon2')
    if (!(isHandSlot && allowsEitherHand)) {
      return false
    }
  }
  return true
}

/**
 * Ground Truth (D2Client.dll 1.13c @ 0x6fb45ab8..0x6fb45b54 & D2Common.dll @ 0x6fd76db0 `ITEMS_CheckItemRequirements` #10244):
 * Checks whether the player meets all requirements to equip/use an item in a vendor or inventory grid:
 * 1. Gamble mode or Unidentified (`bIdentified == 0` at `0x6fd76e23` / `0x6fd77006`) -> false (Red)
 * 2. Broken durability (`durability.max > 0 && durability.current <= 0`) -> false (Red)
 * 3. Empty Tome (`tbk` / `ibk` with `quantity <= 0` at `0x6fd77072`) -> false (Red)
 * 4. Class restriction (`0x6fd74280` `ITEMS_GetClassOfClassSpecificItem` #10202) -> false if `effectiveReqClass !== player.classCode` (Red)
 * 5. Level requirement (`0x6fd76fc7`) -> false if `player.level < item.reqLevel` (Red)
 * 6. Strength requirement (`0x6fd76eab`) -> false if `player.str < item.reqStr` (Red)
 * 7. Dexterity requirement (`0x6fd76f83`) -> false if `player.dex < item.reqDex` (Red)
 */
export function canPlayerUseUiItem(
  item: UiInventoryItem,
  player: PlayerItemRequirementContext,
  vendorMode: 'trade' | 'gamble' = 'trade',
): boolean {
  if (vendorMode === 'gamble' || isUiItemUnidentified(item)) {
    return false
  }
  return meetsUiItemRequirements113c(item, player)
}

/**
 * The `D2Common #10244` part of {@link canPlayerUseUiItem}: durability, tome quantity, class, level,
 * strength, dexterity. It does not look at the identified flag; the grid draw tests that flag
 * separately at `D2Client.dll 0x6fb45afa..0x6fb45b10`.
 */
export function meetsUiItemRequirements113c(
  item: UiInventoryItem,
  player: PlayerItemRequirementContext,
): boolean {
  if (item.durability !== undefined && item.durability.max > 0 && item.durability.current <= 0) {
    return false
  }
  const code = (item.code ?? '').trim().toLowerCase()
  if ((code === 'tbk' || code === 'ibk') && getTomeQuantity(item) <= 0) {
    return false
  }
  const effectiveReqClass = getEffectiveItemReqClass(item)
  if (effectiveReqClass !== undefined && player.classCode !== undefined && effectiveReqClass !== player.classCode) {
    return false
  }
  if (item.reqLevel !== undefined && item.reqLevel > 0 && player.level < item.reqLevel) {
    return false
  }
  if (item.reqStr !== undefined && item.reqStr > 0 && player.str < item.reqStr) {
    return false
  }
  if (item.reqDex !== undefined && item.reqDex > 0 && player.dex < item.reqDex) {
    return false
  }
  return true
}

/**
 * Ground Truth (D2Client.dll 1.13c @ 0x6fb459f7..0x6fb45b58, grid item pass of `0x6fb458a0`):
 * tint index for one grid item.
 *
 * - `0x6fb459f7..0x6fb45a35`: the item equal to the hovered item `[0x6fbcbc38]` while `[0x6fbcbc28]`
 *   (mouse inside the grid) is set gets index 1 (green). The hover routine `0x6fb445d0` only stores a
 *   hovered item on its empty-cursor path (`0x6fb44618` -> `0x6fb4473a..0x6fb447df`); with an item on
 *   the cursor it clears `[0x6fbcbc38]` (`0x6fb44729`), so a held item never turns a grid item green.
 *   The index-0 alternative at `0x6fb45a12` needs cursor mode `[0x6fbcb864] == 8`, which only
 *   `0x6fac6030` can store, and nothing in the DLL references `0x6fac6030`.
 * - `0x6fb45ab8..0x6fb45acd`: `D2Common #10244` fails -> index 0 (red).
 * - `0x6fb45afa..0x6fb45b10`: item flag `0x10` (identified) clear -> index 4.
 * - `0x6fb45b25`: otherwise index 2 (blue).
 *
 * `vendorMode === 'gamble'` keeps the earlier behaviour (red) and was not re-derived here.
 */
/**
 * Ground Truth (`D2Client.dll 0x6FB3C370..0x6FB3C3DB`, called from `0x6FB45B2F` for quest items):
 * returns `true` when the quest reward consumable must be tinted red (index 0):
 * - `'ass'` (`0x20737361`, Book of Skill): red when quest 9 bit 5 is clear.
 * - `'xyz'` (`0x207A7978`, Potion of Life): red when quest 20 (0x14) bit 5 is clear.
 * - `'tr2'` (`0x20327274`, Scroll of Resistance): red when quest 37 (0x25) bit 8 is clear OR bit 7 is set.
 */
export function isQuestItemTintedRed113c(
  code: string | undefined,
  questFlags: ArrayLike<number> | undefined,
): boolean {
  if (!code || !questFlags) return false
  const c = code.trim()
  if (c === 'ass') return ((questFlags[9] ?? 0) & (1 << 5)) === 0
  if (c === 'xyz') return ((questFlags[20] ?? 0) & (1 << 5)) === 0
  if (c === 'tr2') {
    const q37 = questFlags[37] ?? 0
    return (q37 & (1 << 8)) === 0 || (q37 & (1 << 7)) !== 0
  }
  return false
}

export function resolveGridItemTintIndex113c(
  item: UiInventoryItem,
  player: PlayerItemRequirementContext,
  options?: GridItemTintOptions113c,
): 0 | 1 | 2 | 4 {
  if (options?.isHovered && !options?.hasCursorItem) {
    return 1
  }
  if (options?.vendorMode === 'gamble') {
    return 0
  }
  if (!meetsUiItemRequirements113c(item, player)) {
    return 0
  }
  const itemRec = item as { rawFlags?: unknown; flags?: unknown }
  const rawFlags =
    typeof itemRec.rawFlags === 'number'
      ? itemRec.rawFlags
      : typeof itemRec.flags === 'number'
        ? itemRec.flags
        : typeof item.rawItem?.rawFlags === 'number'
          ? item.rawItem.rawFlags
          : 0
  const decodedFlags = item.rawItem?.flags as { broken?: boolean } | undefined
  const flags = rawFlags | (decodedFlags?.broken === true ? 0x100 : 0)
  // 0x6FB45AD9: item flag 0x04 -> tint 0 (red).
  if ((flags & 0x04) !== 0) {
    return 0
  }
  // 0x6FB45AE7 -> 0x6FB31CB0: item state 2 or player STATE_UNINTERRUPTABLE (54) -> tint 0 (red).
  if (options?.itemState2 || options?.uninterruptableState) {
    return 0
  }
  // 0x6FB45AF1 -> D2Common.#11006 (`0x6FD73EF0`): (flags & 0x4100) !== 0 (broken | 0x4000) -> tint 0 (red).
  if ((flags & 0x4100) !== 0) {
    return 0
  }
  // 0x6FB45AFA..0x6FB45B10: item flag 0x10 (identified) clear -> tint 4.
  if (isUiItemUnidentified(item)) {
    return 4
  }
  // 0x6FB45B14..0x6FB45B38: quest consumable gated by 0x6FB3C370 -> tint 0 (red).
  if (isQuestItemTintedRed113c(item.code, options?.questFlags)) {
    return 0
  }
  return 2
}

const GRID_ITEM_TINT_CSS_113C: Readonly<Record<0 | 1 | 2 | 3 | 4, string>> = {
  0: GRID_ITEM_BG_RED,
  1: GRID_ITEM_BG_GREEN,
  2: GRID_ITEM_BG_BLUE,
  3: GRID_ITEM_BG_YELLOW,
  4: GRID_ITEM_BG_UNIDENTIFIED,
}

export function gridItemTintCss113c(index: 0 | 1 | 2 | 3 | 4): string {
  return GRID_ITEM_TINT_CSS_113C[index]
}

export function resolveGridItemBackgroundFill(
  item: UiInventoryItem,
  player: PlayerItemRequirementContext,
  options?: GridItemTintOptions113c,
): string {
  return gridItemTintCss113c(resolveGridItemTintIndex113c(item, player, options))
}

/**
 * `D2Common.#10967` (`0x6fd6f040`, called from `D2Client.dll 0x6FB3E520` with `bDisallowBox = 1`)
 * and the cube-nesting rule (`stash-cube-vendor-state.ts`): returns true when the held item cannot
 * be placed or swapped into `container` (e.g. putting the Horadric Cube `'box'` inside itself).
 */
export function isGridCursorSwapRejected113c(
  container: GridContainerKind113c | undefined,
  cursorItem: Pick<UiInventoryItem, 'code'> | null | undefined,
): boolean {
  const code = cursorItem?.code?.trim()
  return container === 'cube' && (code === 'box' || code === 'cube')
}

export function resolveCursorFootprintPreview113c(
  placement: CursorItemGridPlacement,
  cursorItem: Pick<UiInventoryItem, 'invWidth' | 'invHeight'>,
  lastValidPlacement?: CursorItemGridPlacement | null,
  options?: {
    readonly swapRejected?: boolean | undefined
    readonly placementRejected?: boolean | undefined
  },
): CursorFootprintPreview113c | null {
  // D2Client.dll 0x6FB446E4 / 0x6FB4470C: when the held item extends past the right/bottom edge,
  // 0x6FB445D0 leaves [0x6FB90EB8]/[0x6FB90EBC] unchanged so the previous valid cell remains drawn.
  const active = placement.inBounds ? placement : (lastValidPlacement?.inBounds ? lastValidPlacement : null)
  if (!active) return null
  const w = Math.max(1, Math.trunc(cursorItem.invWidth || 1))
  const h = Math.max(1, Math.trunc(cursorItem.invHeight || 1))
  if (options?.placementRejected) {
    return { tint: 0, col: active.col, row: active.row, w, h }
  }
  if (active.overlaps.length === 0) {
    return { tint: 1, col: active.col, row: active.row, w, h }
  }
  if (active.overlaps.length === 1) {
    const o = active.overlaps[0]!
    const isCube = o.item.code?.trim() === 'box'
    // D2Client.dll 0x6FB3E56E: even when D2Common.#10967 rejects a swap, 'box ' (0x20786F62, Horadric Cube)
    // still takes the yellow (tint 3) branch over the cube's cells.
    if (!options?.swapRejected || isCube) {
      return { tint: 3, col: o.col, row: o.row, w: o.item.invWidth, h: o.item.invHeight }
    }
    return { tint: 0, col: active.col, row: active.row, w, h }
  }
  return { tint: 0, col: active.col, row: active.row, w, h }
}

/**
 * Draws {@link resolveCursorFootprintPreview113c} when the mouse is inside the grid rectangle.
 * `0x6fb3c600` fills each cell at `left + col * cellW`, `top + row * cellH`, one cell in size
 * (`0x6fb3c630..0x6fb3c678`).
 */
export function drawCursorFootprintPreview113c(
  ctx: CanvasRenderingContext2D,
  mouse: { readonly x: number; readonly y: number } | null,
  origin: {
    readonly x: number
    readonly y: number
    readonly cols: number
    readonly rows: number
    readonly cellPx: number
  },
  cursorItem: Pick<UiInventoryItem, 'invWidth' | 'invHeight' | 'code'> | null,
  placedItems: readonly GridPlacement[],
  lastValidPlacement?: CursorItemGridPlacement | null,
  options?: {
    readonly container?: GridContainerKind113c | undefined
    readonly swapRejected?: boolean | undefined
    readonly placementRejected?: boolean | undefined
    readonly onValidPlacement?: ((placement: CursorItemGridPlacement | null) => void) | undefined
  },
): CursorFootprintPreview113c | null {
  if (!mouse || !cursorItem) {
    options?.onValidPlacement?.(null)
    return null
  }
  if (
    mouse.x < origin.x ||
    mouse.x >= origin.x + origin.cols * origin.cellPx ||
    mouse.y < origin.y ||
    mouse.y >= origin.y + origin.rows * origin.cellPx
  ) {
    options?.onValidPlacement?.(null)
    return null
  }
  const placement = computeCursorItemGridPlacement(mouse.x, mouse.y, origin, cursorItem, placedItems)
  if (placement.inBounds) {
    options?.onValidPlacement?.(placement)
  }
  const cubeNestedRejected = isGridCursorSwapRejected113c(options?.container, cursorItem)
  const preview = resolveCursorFootprintPreview113c(placement, cursorItem, lastValidPlacement, {
    swapRejected: options?.swapRejected ?? cubeNestedRejected,
    placementRejected: options?.placementRejected ?? cubeNestedRejected,
  })
  if (!preview) return null
  drawGridItemBackdropCells113c(ctx, origin, preview.col, preview.row, preview.w, preview.h, preview.tint)
  return preview
}

/**
 * Ground Truth (D2Client.dll 1.13c @ 0x6fb47be0 `INVENTORY_DrawEquippedItems`):
 * Paperdoll equipment slots do NOT draw a green background for normal usable equipped items
 * (the dark carved slot recess from `invchar6.dc6` shows through); a background fill is only
 * drawn when the equipped item fails requirements (`GRID_ITEM_BG_RED`) or when hovered
 * while holding a cursor item (`GRID_ITEM_BG_GREEN`).
 */
export function resolvePaperdollSlotBackgroundFill(
  item: UiInventoryItem,
  player: PlayerItemRequirementContext,
  options?: {
    readonly isHovered?: boolean | undefined
    readonly hasCursorItem?: boolean | undefined
  },
): string | null {
  if (options?.isHovered && options?.hasCursorItem) {
    return GRID_ITEM_BG_GREEN
  }
  if (!canPlayerUseUiItem(item, player, 'trade')) {
    return GRID_ITEM_BG_RED
  }
  return null
}

export function identifyUiItem(item: UiInventoryItem, playerLevel?: number): UiInventoryItem {
  ;(item as { identified?: boolean; isGambleMystery?: boolean }).identified = true
  ;(item as { identified?: boolean; isGambleMystery?: boolean }).isGambleMystery = false

  if (item.rawItem) {
    item.rawItem.identified = true
    ;(item.rawItem as { isGambleMystery?: boolean }).isGambleMystery = false
    if (item.rawItem.flags) {
      ;(item.rawItem as { flags: typeof item.rawItem.flags }).flags = {
        ...item.rawItem.flags,
        identified: true,
        gamble: false,
      }
    }
    if (typeof item.rawItem.rawFlags === 'number') {
      ;(item.rawItem as { rawFlags: number }).rawFlags = (item.rawItem.rawFlags | 1) & ~0x8000
    }
    const effectiveLevel =
      playerLevel !== undefined && Number.isFinite(playerLevel) && playerLevel > 0
        ? Math.max(1, Math.trunc(playerLevel))
        : (item.rawItem as { charLevel?: number }).charLevel
    const rebuilt = itemToUiInventoryItem(item.rawItem, undefined, effectiveLevel)
    Object.assign(item, {
      invFile: rebuilt.invFile,
      ...(rebuilt.baseInvFile !== undefined ? { baseInvFile: rebuilt.baseInvFile } : {}),
      name: rebuilt.name,
      nameZh: rebuilt.nameZh,
      baseNameZh: rebuilt.baseNameZh,
      ...(rebuilt.baseNameEn !== undefined ? { baseNameEn: rebuilt.baseNameEn } : {}),
      quality: rebuilt.quality,
      stats: rebuilt.stats.filter(
        (s: { text: string; color?: D2ColorCode }) =>
          !s.text.includes('未辨识') && !s.text.includes('未鉴定') && !s.text.includes('Unidentified'),
      ),
      ...(rebuilt.statsEn !== undefined
        ? {
            statsEn: rebuilt.statsEn.filter(
              (s: { text: string; color?: D2ColorCode }) => !s.text.includes('Unidentified'),
            ),
          }
        : {}),
      ...(rebuilt.defense !== undefined ? { defense: rebuilt.defense } : {}),
      ...(rebuilt.baseDefense !== undefined ? { baseDefense: rebuilt.baseDefense } : {}),
      ...(rebuilt.oneHandDamage !== undefined ? { oneHandDamage: rebuilt.oneHandDamage } : {}),
      ...(rebuilt.twoHandDamage !== undefined ? { twoHandDamage: rebuilt.twoHandDamage } : {}),
      ...(rebuilt.throwDamage !== undefined ? { throwDamage: rebuilt.throwDamage } : {}),
      ...(rebuilt.damage !== undefined ? { damage: rebuilt.damage } : {}),
      ...(rebuilt.damageEn !== undefined ? { damageEn: rebuilt.damageEn } : {}),
      ...(rebuilt.reqLevel !== undefined ? { reqLevel: rebuilt.reqLevel } : {}),
      ...(rebuilt.reqStr !== undefined ? { reqStr: rebuilt.reqStr } : {}),
      ...(rebuilt.reqDex !== undefined ? { reqDex: rebuilt.reqDex } : {}),
      ...(rebuilt.reqClass !== undefined ? { reqClass: rebuilt.reqClass } : {}),
      ...(rebuilt.twoHanded !== undefined ? { twoHanded: rebuilt.twoHanded } : {}),
      ...(rebuilt.oneOrTwoHanded !== undefined ? { oneOrTwoHanded: rebuilt.oneOrTwoHanded } : {}),
      ...(rebuilt.durability !== undefined ? { durability: rebuilt.durability } : {}),
      ...(rebuilt.sockets !== undefined ? { sockets: rebuilt.sockets } : {}),
      ...(rebuilt.speedText !== undefined ? { speedText: rebuilt.speedText } : {}),
      ...(rebuilt.speedTextEn !== undefined ? { speedTextEn: rebuilt.speedTextEn } : {}),
      ...(rebuilt.invtransform !== undefined ? { invtransform: rebuilt.invtransform } : {}),
      ...(rebuilt.chrtransform !== undefined ? { chrtransform: rebuilt.chrtransform } : {}),
      ...(rebuilt.setPieces !== undefined ? { setPieces: rebuilt.setPieces } : {}),
      ...(rebuilt.setPiecesEn !== undefined ? { setPiecesEn: rebuilt.setPiecesEn } : {}),
      ...(rebuilt.setBonuses !== undefined ? { setBonuses: rebuilt.setBonuses } : {}),
      ...(rebuilt.setBonusesEn !== undefined ? { setBonusesEn: rebuilt.setBonusesEn } : {}),
      identified: true,
      isGambleMystery: false,
    })
    if (rebuilt.reqLevel === undefined) {
      delete (item as { reqLevel?: number }).reqLevel
    }
  } else {
    if (Array.isArray(item.stats)) {
      ;(item as { stats: readonly { text: string; color?: D2ColorCode }[] }).stats = item.stats.filter(
        s => !s.text.includes('未辨识') && !s.text.includes('未鉴定') && !s.text.includes('Unidentified'),
      )
    }
    if (Array.isArray(item.statsEn)) {
      ;(item as { statsEn: readonly { text: string; color?: D2ColorCode }[] }).statsEn = item.statsEn.filter(
        s => !s.text.includes('Unidentified'),
      )
    }
  }

  return item
}
