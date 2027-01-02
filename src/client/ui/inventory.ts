/**
 * Diablo II v1.13c Inventory & Equipment Paperdoll Panel (`Panel\invchar6.dc6` frames 4..7).
 *
 * Implements:
 * - Right-Half 800x600 Gothic Border Frame (`800BorderFrame.dc6` frames 5..9 at x=400, y=0)
 * - 320x432 Inventory Panel anchored at (400, 60)
 * - 10x4 Inventory Grid (29x29 px per cell at local x=18, y=256)
 * - 10 Equipment Slots (`helm`, `amulet`, `weapon1`, `armor`, `weapon2`, `gloves`, `ring1`, `belt`, `ring2`, `boots`)
 * - Weapon Swap `I / II` Tabs (`invchar6Tab.dc6`, hotkey `W`)
 * - Full Cursor Pick-up (`cursorItem`), Grid Collision, Slot Type Validation, Swap-on-Place,
 *   Right-Click Quick Equip / Potion Consume, and Drop-to-Ground (`engine.ground`)
 */

import {
  CANONICAL_MISC_USABLE_CODES,
  KEY_MAX_QUANTITY,
  TOME_MAX_QUANTITY,
  areHandSlotItemsCompatible,
  canPlayerUseUiItem,
  classifyHandSlotItem,
  getItemQuiverType,
  getTomeQuantity,
  identifyUiItem,
  isItemAllowedInSlot,
  isKeyCode,
  isKeyStackPair,
  isScrollForTome,
  isTwoHandedForClass,
  isUiItemUnidentified,
  nextPlayerContextSeq,
  setTomeQuantity,
} from './inventory/item-stacks-and-rules.ts'
import type {
  CursorItemGridPlacement,
  EquippedSlotMap,
  IdentifyCursorSource,
  InventoryPanelDrawAssets,
  PlayerItemRequirementContext,
} from './inventory/inventory-types.ts'
import type { D2FontRenderer } from './font.ts'
import {
  EQUIP_SLOTS_ENTRIES,
  INV_CLOSE_BTN_BOUNDS,
  INV_GOLD_BTN_HIT,
  INV_GRID_ORIGIN,
  INV_PANEL_ORIGIN,
  computeCursorItemGridPlacement,
  normalizeEquipSlotId,
  resolveWeaponSwapTabClick,
} from './inventory/inventory-layout.ts'
import {
  getInventoryGoldLimit,
  type EquipSlotId,
  type GridPlacement,
  type UiInventoryItem,
} from '../../common/items/inventory-model.ts'
import type { Item } from '../../common/items/items.ts'
import { PanelCloseButton } from './close-button.ts'
import { getTblLang, type TblLang } from '../i18n/lang.ts'
import { applySocketToUiItem, canSocketUiItem } from './inventory/item-socketing.ts'
import { drawInventoryPanel } from './inventory/inventory-renderer.ts'

export {
  ETHEREAL_ITEM_ALPHA,
  getGoldFlippyKey,
  getGoldFlippyRect,
  getGoldInvKey113c,
  getGoldStackTier113c,
  isUiItemEthereal,
  normalizeItemCode,
  resolveGroundItemFlippyKey,
  resolveGroundItemSpriteRect,
  resolveItemSpriteKey,
  resolveItemSpriteRect,
  type ResolvableItem,
  type ResolvedItemSpriteKey,
} from '../../common/items/item-sprite-resolver.ts'
export { drawImageWithEtherealAlpha } from './item-icon-renderer.ts'
export type { SpriteRect } from '../../common/items/baked-ui-meta.ts'
export type { SocketTargetCategory } from '../../common/items/gems-data.ts'
export {
  ASSASSIN_HAND_TO_HAND_CLAW_CODES,
  BARBARIAN_ONE_OR_TWO_HANDED_SWORD_CODES,
  CANONICAL_BOW_WEAPON_CODES,
  CANONICAL_CLASS_SPECIFIC_ITEM_CODES,
  CANONICAL_CROSSBOW_WEAPON_CODES,
  CANONICAL_ONE_HANDED_WEAPON_CODES,
  CANONICAL_SHIELD_AND_OFFHAND_CODES,
  CANONICAL_VAR_INV_GFX,
  STRICT_TWO_HANDED_WEAPON_CODES,
  getEffectiveItemReqClass,
  itemToUiInventoryItem,
  resolveAllowedSlots,
  resolveItemInvFile,
} from '../../common/items/item-bridge.ts'
export {
  INV_COLS,
  INV_ROWS,
  STASH_GOLD_CAP,
  getInventoryGoldLimit,
  getStashGoldLimit,
  findFreeGridSlot,
  type EquipSlotId,
  type UiItemQuality,
  type UiInventoryItem,
  type GridPlacement,
} from '../../common/items/inventory-model.ts'
export type {
  InventoryTxtBodySlotKey,
  InventoryTxtSlotRect,
  InventoryTxtRow,
  CursorItemGridPlacement,
  PlayerItemRequirementContext,
  HandSlotItemCategory,
  GridItemTintOptions113c,
  CursorFootprintPreview113c,
  GridContainerKind113c,
  IdentifyCursorSource,
  ItemSocketDrawPosition,
} from './inventory/inventory-types.ts'
export {
  RAW_INVENTORY_TXT,
  parseInventoryTxt,
  INVENTORY_TXT_LAYOUTS,
  INVENTORY_TXT_BY_CLASS,
  getInventoryLayout,
  INV_PANEL_ORIGIN,
  INV_GRID_ORIGIN,
  EQUIP_SLOTS_LAYOUT,
  EQUIP_SLOTS_ENTRIES,
  EQUIP_SLOTS_KEYS,
  hasAnyOwnKey,
  WEAPON_SWAP_TABS_BOUNDS,
  resolveWeaponSwapTabClick,
  INV_CLOSE_BTN_BOUNDS,
  INV_GOLD_BTN_BOUNDS,
  INV_GOLD_BTN_HIT,
  INV_GOLD_BOX_RECESS,
  drawPanelGoldBox113c,
  computeCursorItemGridPlacement,
} from './inventory/inventory-layout.ts'
export {
  TOME_MAX_QUANTITY,
  KEY_MAX_QUANTITY,
  isTomeCode,
  isKeyCode,
  isScrollForTome,
  isKeyStackPair,
  CANONICAL_MISC_USABLE_CODES,
  isUsableRightClickItem,
  getTomeQuantity,
  setTomeQuantity,
  withTomeQuantity,
  isUiItemUnidentified,
  GRID_ITEM_BG_RED,
  GRID_ITEM_BG_GREEN,
  GRID_ITEM_BG_BLUE,
  GRID_ITEM_BG_YELLOW,
  GRID_ITEM_BG_UNIDENTIFIED,
  drawGridItemBackdropCells113c,
  nextPlayerContextSeq,
  isAssassinClawItem,
  classifyHandSlotItem,
  isTwoHandedForClass,
  getItemShootsQuiverType,
  getItemQuiverType,
  areHandSlotItemsCompatible,
  isItemAllowedInSlot,
  canPlayerUseUiItem,
  meetsUiItemRequirements113c,
  isQuestItemTintedRed113c,
  resolveGridItemTintIndex113c,
  gridItemTintCss113c,
  resolveGridItemBackgroundFill,
  isGridCursorSwapRejected113c,
  resolveCursorFootprintPreview113c,
  drawCursorFootprintPreview113c,
  resolvePaperdollSlotBackgroundFill,
  identifyUiItem,
} from './inventory/item-stacks-and-rules.ts'
export {
  isSocketableUiItem,
  resolveUiSocketTargetCategory,
  canSocketUiItem,
  applySocketToUiItem,
} from './inventory/item-socketing.ts'
export {
  GEMSOCKET_SPRITE_RECT,
  GEMSOCKET_ALPHA,
  D2_SOCKET_COORD_TABLE_113C,
  computeItemSocketPositions113c,
  drawItemSocketOverlay,
} from './inventory/socket-overlay.ts'

function createEquippedSlotMap(): EquippedSlotMap {
  const map: EquippedSlotMap = {
    get: (slot: string) => map[normalizeEquipSlotId(slot)],
    set: (slot: string, val: UiInventoryItem | null | undefined) => {
      const norm = normalizeEquipSlotId(slot)
      if (val == null) delete map[norm]
      else map[norm] = val
      return map
    },
  }
  Object.defineProperty(map, 'get', {
    enumerable: false,
    writable: false,
    configurable: true,
  })
  Object.defineProperty(map, 'set', {
    enumerable: false,
    writable: false,
    configurable: true,
  })
  Object.defineProperty(map, 'head', {
    get: () => map.helm,
    set: (val: UiInventoryItem | null | undefined) => {
      if (val == null) delete map.helm
      else map.helm = val
    },
    enumerable: false,
    configurable: true,
  })
  Object.defineProperty(map, 'torso', {
    get: () => map.armor,
    set: (val: UiInventoryItem | null | undefined) => {
      if (val == null) delete map.armor
      else map.armor = val
    },
    enumerable: false,
    configurable: true,
  })
  return map
}

export class InventoryPanel {
  visible = false
  /**
   * Close `X` with 1.13c button semantics: mouse-down latches the depressed
   * `buysellbtn.dc6` cell 11, the panel closes on mouse-up landing back on the button.
   */
  readonly closeButton = new PanelCloseButton(() => INV_CLOSE_BTN_BOUNDS)
  /** Active weapon swap set: 0 = Weapon Set I, 1 = Weapon Set II. */
  weaponSwapSet: 0 | 1 = 0
  get activeWeaponSlot(): 0 | 1 {
    return this.weaponSwapSet
  }
  set activeWeaponSlot(val: 0 | 1) {
    this.weaponSwapSet = val
  }
  /** Equipped gear slots (empty until the server sends `0x9C`/`0x9D` equip events). */
  readonly equipped: EquippedSlotMap = createEquippedSlotMap()
  /** Secondary weapon swap slots (`Weapon Set II`). */
  readonly swapWeapons: { weapon1: UiInventoryItem | null; weapon2: UiInventoryItem | null } = {
    weapon1: null,
    weapon2: null,
  }
  /** 10x4 grid items (empty until the server sends inventory item events). */
  gridItems: GridPlacement[] = []
  /** Flat list of inventory items mirrored from `gridItems`. */
  get inventory(): readonly UiInventoryItem[] {
    return this.gridItems.map(g => g.item)
  }
  /** 16-slot belt mirror populated from server belt state. */
  belt: (UiInventoryItem | null)[] = new Array(16).fill(null)
  private _cursorItem: UiInventoryItem | null = null
  /** Last pointer position seen by `handleMouseMove` (`D2Client.dll [0x6fbcb828]` / `[0x6fbcb824]`). */
  lastMouse: { x: number; y: number } | null = null
  /** Last in-bounds cursor placement for `0x6FB446E4` / `0x6FB4470C` stale-cell retention. */
  lastValidFootprintPlacement: CursorItemGridPlacement | null = null
  /** `D2Client.dll 0x6FB3D2A2`: inventory gold coin button depressed (`[0x6FBCBE7C] != 0`) while held down. */
  pressedGoldButton = false
  /** `D2Client.dll 0x6FB31CB0`: player has `STATE_UNINTERRUPTABLE` (54 / `0x36`). */
  uninterruptableState = false
  /** Player quest record words for `D2Client.dll 0x6FB3C370` (`ass` / `xyz` / `tr2`). */
  questFlags: ArrayLike<number> | undefined = undefined
  /** Item currently held on the mouse cursor (`cursorItem`). */
  get cursorItem(): UiInventoryItem | null {
    return this._cursorItem
  }
  set cursorItem(val: UiInventoryItem | Item | null) {
    const next = val as UiInventoryItem | null
    if (this._cursorItem !== next) {
      this.lastValidFootprintPlacement = null
    }
    this._cursorItem = next
  }
  /** Active Identify targeting mode source (`ibk` or `isc`) initiated via Right-Click. */
  identifyCursorSource: IdentifyCursorSource | null = null
  /** Currently hovered item (either in a slot or in the 10x4 grid) for Tooltip rendering. */
  hoveredItem: { item: UiInventoryItem; x: number; y: number } | null = null
  /** Currently hovered inventory button (`gold` or `close`) for 1.13c hover tooltip (`0x6FB48350`). */
  hoveredButton: 'gold' | 'close' | null = null

  /**
   * `D2Client.dll 0x6FB6E38D..0x6FB6E3D5`: resets Inventory/Stash hover & footprint placement state
   * (`hoveredItem = null`, `hoveredButton = null`, `lastValidFootprintPlacement = null`).
   */
  resetHoverAndGridState113c(): void {
    this.hoveredItem = null
    this.hoveredButton = null
    this.lastValidFootprintPlacement = null
  }
  /** Whether the Private Stash is currently open on the left dock (`strBankGoldDeposit` vs `strDropGoldHowMuch`). */
  stashOpen = false
  lang: TblLang = getTblLang()
  private _playerLevel = 1
  _playerLevelExplicitlySet = false
  /** Player character level for authentic inventory gold capacity calculation. */
  get playerLevel(): number {
    return this._playerLevel
  }
  set playerLevel(val: number) {
    this._playerLevel = val
    this._playerLevelExplicitlySet = true
  }
  /**
   * Player character requirement context (`level`, `str`, `dex`, `classCode`) for
   * 1.13c equipment validation (`ITEMS_CheckItemRequirements` & `ITEMS_CanEquipInHandSlots`).
   */
  playerContext: PlayerItemRequirementContext = {
    level: 1,
    str: 0,
    dex: 0,
  }
  /** Monotonic sequence counter for syncing `playerContext` with `WorldPanelsHud`. */
  playerContextSeq = 0

  updatePlayerContext(ctx: Partial<PlayerItemRequirementContext>): void {
    this.setPlayerContext(ctx)
  }

  setPlayerContext(ctx: Partial<PlayerItemRequirementContext>): void {
    this.playerContext = {
      level: ctx.level !== undefined ? Math.max(1, ctx.level) : this.playerContext.level,
      str: ctx.str !== undefined ? Math.max(0, ctx.str) : this.playerContext.str,
      dex: ctx.dex !== undefined ? Math.max(0, ctx.dex) : this.playerContext.dex,
      classCode: ctx.classCode !== undefined ? ctx.classCode : this.playerContext.classCode,
      gameDifficulty:
        ctx.gameDifficulty !== undefined ? ctx.gameDifficulty : this.playerContext.gameDifficulty,
    }
    this.playerContextSeq = nextPlayerContextSeq()
  }

  /** Server stat 14 (`gold`); 0 until received (D2GS omits zero-valued stats). */
  private _gold = 0

  /** Authentic 1.13c inventory gold capacity: playerLevel * 10,000. */
  get maxGold(): number {
    return getInventoryGoldLimit(this.playerLevel)
  }

  /** Player gold in inventory. */
  get gold(): number {
    return this._gold
  }

  set gold(value: number) {
    const safe = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0))
    this._gold = safe
  }

  isIdentifyMode(): boolean {
    return this.identifyCursorSource !== null
  }

  cancelIdentifyMode(): void {
    this.identifyCursorSource = null
  }

  /**
   * Enter Identify Cursor Mode from a Tome of Identify (`ibk`) or Scroll of Identify (`isc`).
   */
  startIdentifyMode(
    item: UiInventoryItem,
    container: 'inventory' | 'stash' | 'cube' | 'belt' = 'inventory',
  ): boolean {
    const code = (item.code ?? '').trim().toLowerCase()
    if (code === 'ibk') {
      if (getTomeQuantity(item) <= 0) return false
      this.identifyCursorSource = { container, itemId: item.id, code: 'ibk' }
      return true
    }
    if (code === 'isc') {
      this.identifyCursorSource = { container, itemId: item.id, code: 'isc' }
      return true
    }
    return false
  }

  /**
   * Consume 1 charge from the active `identifyCursorSource` (`ibk` decrements quantity, `isc` is removed)
   * and identify `targetItem` if it is currently unidentified.
   */
  applyIdentifyToItem(
    targetItem: UiInventoryItem,
    externalContainers?: {
      stashItems?: GridPlacement[]
      cubeItems?: GridPlacement[]
    },
  ): boolean {
    if (!this.identifyCursorSource) return false
    if (!isUiItemUnidentified(targetItem)) {
      this.identifyCursorSource = null
      return false
    }

    const src = this.identifyCursorSource
    const containerList =
      src.container === 'stash'
        ? externalContainers?.stashItems
        : src.container === 'cube'
        ? externalContainers?.cubeItems
        : this.gridItems

    if (!containerList) {
      this.identifyCursorSource = null
      return false
    }

    const srcIdx = containerList.findIndex(p => p.item.id === src.itemId)
    if (srcIdx === -1) {
      this.identifyCursorSource = null
      return false
    }

    const srcPlaced = containerList[srcIdx]!
    if (src.code === 'ibk') {
      const qty = getTomeQuantity(srcPlaced.item)
      if (qty <= 0) {
        this.identifyCursorSource = null
        return false
      }
      setTomeQuantity(srcPlaced.item, qty - 1)
    } else {
      const qty = srcPlaced.item.quantity ?? srcPlaced.item.rawItem?.quantity ?? 1
      if (qty > 1) {
        setTomeQuantity(srcPlaced.item, qty - 1)
      } else {
        containerList.splice(srcIdx, 1)
      }
    }

    identifyUiItem(targetItem, Math.max(1, this.playerContext.level || this.playerLevel || 1))
    if (this.hoveredItem && String(this.hoveredItem.item.id) === String(targetItem.id)) {
      this.hoveredItem = { ...this.hoveredItem, item: { ...targetItem } }
    }
    this.identifyCursorSource = null
    return true
  }

  toggleWeaponSwap(): void {
    const curW1 = this.equipped.weapon1 ?? null
    const curW2 = this.equipped.weapon2 ?? null
    if (this.swapWeapons.weapon1) this.equipped.weapon1 = this.swapWeapons.weapon1
    else delete this.equipped.weapon1
    if (this.swapWeapons.weapon2) this.equipped.weapon2 = this.swapWeapons.weapon2
    else delete this.equipped.weapon2
    this.swapWeapons.weapon1 = curW1
    this.swapWeapons.weapon2 = curW2
    this.weaponSwapSet = this.weaponSwapSet === 0 ? 1 : 0
  }

  /**
   * Check whether an item of `(w, h)` can be placed at `(col, row)` in the 10x4 grid.
   * Returns the list of overlapping `GridPlacement`s.
   */
  getGridOverlaps(col: number, row: number, w: number, h: number): GridPlacement[] {
    if (col < 0 || row < 0 || col + w > INV_GRID_ORIGIN.cols || row + h > INV_GRID_ORIGIN.rows) {
      throw new RangeError('Out of 10x4 grid bounds')
    }
    return this.gridItems.filter(p => {
      const ox = col < p.col + p.item.invWidth && col + w > p.col
      const oy = row < p.row + p.item.invHeight && row + h > p.row
      return ox && oy
    })
  }

  /**
   * Attempt to place an item into the first free `(col, row)` in the 10x4 grid.
   */
  autoPlaceInGrid(rawItem: UiInventoryItem | Item): boolean {
    const item = rawItem as UiInventoryItem
    if (isKeyCode(item.code)) {
      let remQty = Math.max(1, getTomeQuantity(item))
      for (const p of this.gridItems) {
        if (!isKeyCode(p.item.code)) continue
        const curQty = getTomeQuantity(p.item)
        const maxQty = p.item.maxQuantity ?? KEY_MAX_QUANTITY
        if (curQty < maxQty) {
          const addQty = Math.min(maxQty - curQty, remQty)
          setTomeQuantity(p.item, curQty + addQty)
          remQty -= addQty
          if (remQty <= 0) {
            return true
          }
        }
      }
      setTomeQuantity(item, remQty)
    }
    for (let col = 0; col <= INV_GRID_ORIGIN.cols - item.invWidth; col++) {
      for (let row = 0; row <= INV_GRID_ORIGIN.rows - item.invHeight; row++) {
        if (this.getGridOverlaps(col, row, item.invWidth, item.invHeight).length === 0) {
          this.gridItems.push({ item, col, row })
          return true
        }
      }
    }
    return false
  }

  /**
   * Handle left-click on a grid cell `(col, row)`:
   * - If `cursorItem` is null: pick up the item at `(col, row)` into `cursorItem`.
   * - If `cursorItem` is a Scroll (`tsc`/`isc`) and hits a matching Tome (`tbk`/`ibk`) with `quantity < 20`:
   *   stack the scroll into the tome (`quantity + 1`) and clear `cursorItem` (`Books.txt`).
   * - If `cursorItem` is a Gem, Rune, or Jewel and hits a socketed item with open sockets:
   *   socket 1 unit of `cursorItem` into the target item (`D2Game.dll` `0x6fc479c0`).
   * - If `cursorItem` is held: place it if 0 overlaps, or swap if exactly 1 overlap!
   */
  clickGridCell(col: number, row: number): boolean {
    if (col < 0 || row < 0 || col >= INV_GRID_ORIGIN.cols || row >= INV_GRID_ORIGIN.rows) {
      return false
    }
    if (!this.cursorItem) {
      const hit = this.gridItems.find(
        p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
      )
      if (!hit) {
        return false
      }
      this.gridItems = this.gridItems.filter(p => p !== hit)
      this.cursorItem = hit.item
      return true
    }

    // Check direct hit for Scroll-into-Tome stacking (`tsc` -> `tbk`, `isc` -> `ibk`), Key stacking (`key` -> `key`), or Socketing
    const directHit = this.gridItems.find(
      p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
    )
    if (
      directHit &&
      (isScrollForTome(this.cursorItem.code, directHit.item.code) ||
        isKeyStackPair(this.cursorItem.code, directHit.item.code))
    ) {
      const curQty = getTomeQuantity(directHit.item)
      const maxQty =
        directHit.item.maxQuantity ??
        (isKeyCode(directHit.item.code) ? KEY_MAX_QUANTITY : TOME_MAX_QUANTITY)
      if (curQty < maxQty) {
        const scrollQty = getTomeQuantity(this.cursorItem)
        const addQty = Math.min(maxQty - curQty, Math.max(1, scrollQty))
        setTomeQuantity(directHit.item, curQty + addQty)
        if (scrollQty > addQty) {
          setTomeQuantity(this.cursorItem, scrollQty - addQty)
        } else {
          this.cursorItem = null
        }
        return true
      }
    }
    if (directHit && canSocketUiItem(this.cursorItem, directHit.item)) {
      applySocketToUiItem(directHit.item, this.cursorItem)
      const qty = this.cursorItem.quantity ?? this.cursorItem.rawItem?.quantity ?? 1
      if (qty > 1) {
        setTomeQuantity(this.cursorItem, qty - 1)
      } else {
        this.cursorItem = null
      }
      return true
    }

    if (!directHit && (col + this.cursorItem.invWidth > INV_GRID_ORIGIN.cols || row + this.cursorItem.invHeight > INV_GRID_ORIGIN.rows)) {
      return false
    }

    const targetCol = Math.min(INV_GRID_ORIGIN.cols - this.cursorItem.invWidth, Math.max(0, col))
    const targetRow = Math.min(INV_GRID_ORIGIN.rows - this.cursorItem.invHeight, Math.max(0, row))
    const overlaps = this.getGridOverlaps(targetCol, targetRow, this.cursorItem.invWidth, this.cursorItem.invHeight)
    if (overlaps.length === 0) {
      this.gridItems.push({ item: this.cursorItem, col: targetCol, row: targetRow })
      this.cursorItem = null
      return true
    }
    if (overlaps.length === 1) {
      const single = overlaps[0]!
      if (
        isScrollForTome(this.cursorItem.code, single.item.code) ||
        isKeyStackPair(this.cursorItem.code, single.item.code)
      ) {
        const curQty = getTomeQuantity(single.item)
        const maxQty =
          single.item.maxQuantity ??
          (isKeyCode(single.item.code) ? KEY_MAX_QUANTITY : TOME_MAX_QUANTITY)
        if (curQty < maxQty) {
          const scrollQty = getTomeQuantity(this.cursorItem)
          const addQty = Math.min(maxQty - curQty, Math.max(1, scrollQty))
          setTomeQuantity(single.item, curQty + addQty)
          if (scrollQty > addQty) {
            setTomeQuantity(this.cursorItem, scrollQty - addQty)
          } else {
            this.cursorItem = null
          }
          return true
        }
      }
      if (canSocketUiItem(this.cursorItem, single.item)) {
        applySocketToUiItem(single.item, this.cursorItem)
        const qty = this.cursorItem.quantity ?? this.cursorItem.rawItem?.quantity ?? 1
        if (qty > 1) {
          setTomeQuantity(this.cursorItem, qty - 1)
        } else {
          this.cursorItem = null
        }
        return true
      }
      this.gridItems = this.gridItems.filter(p => p !== single)
      this.gridItems.push({ item: this.cursorItem, col: targetCol, row: targetRow })
      this.cursorItem = single.item
      return true
    }
    return false
  }

  /**
   * Ground Truth (D2Common.dll 1.13c `ITEMS_CheckItemRequirements` #10244 & `ITEMS_CanEquipInHandSlots` @ 0x6fd73680):
   * Validates whether `item` can be equipped into `slotId` given the current `playerContext` and currently equipped items:
   * 1. Must be identified and satisfy level (`reqLevel`), strength (`reqStr`), dexterity (`reqDex`), and class (`reqClass`) requirements.
   * 2. Must be allowed in `slotId`.
   * 3. Hand slot (`weapon1` / `weapon2`) rules when the opposite hand slot (`otherItem`) is occupied:
   *    - Strict 2H weapons (`strict_two_handed_weapon`) always occupy both hands and cannot be combined with any weapon or shield (for any class, including Barbarian).
   *    - Two shields/off-hands (`offhand` + `offhand`) cannot be equipped together.
   *    - Non-Barbarian (`classCode !== 'bar'`):
   *      - Can only equip 1 one-handed weapon + 1 shield/off-hand, OR 1 two-handed weapon (`strict_two_handed_weapon` or `barbarian_1or2h_weapon`).
   *      - Cannot dual-wield two weapons, and cannot pair a 2H sword (`barbarian_1or2h_weapon`) with a shield.
   *    - Barbarian (`classCode === 'bar'`):
   *      - Can dual-wield one-handed weapons (`one_handed_weapon`) and/or `1or2handed` two-handed swords (`barbarian_1or2h_weapon`).
   *      - Can pair a `1or2handed` two-handed sword (`barbarian_1or2h_weapon`) with a shield (`offhand`).
   */
  canEquipItemInSlot(item: UiInventoryItem, rawSlotId: EquipSlotId | string): boolean {
    const slotId = normalizeEquipSlotId(rawSlotId)
    if (isUiItemUnidentified(item)) {
      return false
    }
    if (Array.isArray(item.allowedSlots) && !item.allowedSlots.includes(slotId)) {
      const isHandSlot = slotId === 'weapon1' || slotId === 'weapon2'
      const allowsEitherHand =
        item.allowedSlots.includes('weapon1') || item.allowedSlots.includes('weapon2')
      if (!(isHandSlot && allowsEitherHand)) {
        return false
      }
    }
    if (!canPlayerUseUiItem(item, this.playerContext)) {
      return false
    }

    if (slotId === 'weapon1' || slotId === 'weapon2') {
      const incomingCat = classifyHandSlotItem(item)
      if (incomingCat === 'other' && Array.isArray(item.allowedSlots)) {
        return false
      }
      const otherSlotId: EquipSlotId = slotId === 'weapon1' ? 'weapon2' : 'weapon1'
      const otherItem = this.equipped[otherSlotId] ?? null
      if (!otherItem) {
        return true
      }
      return areHandSlotItemsCompatible(item, otherItem, this.playerContext.classCode)
    }

    return true
  }

  /**
   * Handle left-click on an equipment slot (`helm`, `weapon1`, `armor`, etc.).
   * Enforces Diablo II v1.13c item level/attribute/class requirements and weapon/shield hand-slot rules.
   * Holding a Gem, Rune, or Jewel and left-clicking an equipped socketed item sockets it directly.
   */
  clickEquipSlot(rawSlotId: EquipSlotId | string): boolean {
    const slotId = normalizeEquipSlotId(rawSlotId)
    const existing = this.equipped[slotId] ?? null
    if (!this.cursorItem) {
      if (!existing) {
        // 1.13c Case 4: clicking empty hand slot while 2H weapon is in opposite hand unequips the 2H weapon to cursor
        if (slotId === 'weapon1' || slotId === 'weapon2') {
          const otherSlotId: EquipSlotId = slotId === 'weapon1' ? 'weapon2' : 'weapon1'
          const otherItem = this.equipped[otherSlotId] ?? null
          if (otherItem && isTwoHandedForClass(otherItem, this.playerContext.classCode)) {
            delete this.equipped[otherSlotId]
            this.cursorItem = otherItem
            return true
          }
        }
        return false
      }
      delete this.equipped[slotId]
      this.cursorItem = existing
      return true
    }
    if (existing && canSocketUiItem(this.cursorItem, existing)) {
      applySocketToUiItem(existing, this.cursorItem)
      const qty = this.cursorItem.quantity ?? this.cursorItem.rawItem?.quantity ?? 1
      if (qty > 1) {
        setTomeQuantity(this.cursorItem, qty - 1)
      } else {
        this.cursorItem = null
      }
      return true
    }

    // 1.13c Case 2 (`D2Common.dll` `0x6fd70db0` & `0x6fd6f980` `INVENTORY_AreItemsCompatibleInHands`):
    // Clicking an empty hand slot (`!existing`) when the opposite hand slot has an incompatible item
    // (`!areHandSlotItemsCompatible`, e.g. 2H weapon + non-quiver, or Bow + Bolts) swaps the opposite hand's item to cursor.
    // When compatible (e.g. Bow + Arrows `aqv` or Crossbow + Bolts `cqv`), equips into `slotId` without unequipping `otherSlotId`!
    if (slotId === 'weapon1' || slotId === 'weapon2') {
      const otherSlotId: EquipSlotId = slotId === 'weapon1' ? 'weapon2' : 'weapon1'
      const otherItem = this.equipped[otherSlotId] ?? null
      if (
        !existing &&
        otherItem &&
        !areHandSlotItemsCompatible(this.cursorItem, otherItem, this.playerContext.classCode) &&
        (isTwoHandedForClass(otherItem, this.playerContext.classCode) ||
          isTwoHandedForClass(this.cursorItem, this.playerContext.classCode) ||
          getItemQuiverType(otherItem) !== null ||
          getItemQuiverType(this.cursorItem) !== null)
      ) {
        if (isUiItemUnidentified(this.cursorItem) || !canPlayerUseUiItem(this.cursorItem, this.playerContext)) {
          return false
        }
        if (!isItemAllowedInSlot(this.cursorItem, slotId)) {
          return false
        }
        delete this.equipped[otherSlotId]
        const swappedOut = otherItem
        this.equipped[slotId] = this.cursorItem
        this.cursorItem = swappedOut
        return true
      }
    }

    if (!this.canEquipItemInSlot(this.cursorItem, slotId)) {
      return false
    }
    this.equipped[slotId] = this.cursorItem
    this.cursorItem = existing
    return true
  }

  /**
   * Right-click use handler for usable items (`misc.txt` `useable === 1`) inside a container.
   */
  usePlacedItemByRightClick(
    placed: GridPlacement,
    container: 'inventory' | 'stash' | 'cube',
    containerList: GridPlacement[],
    callbacks?: {
      onOpenCube?: () => void
      onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
      onUseItem?: (item: UiInventoryItem, container: 'inventory' | 'stash' | 'cube') => boolean | void
    },
  ): boolean {
    if (this.cursorItem !== null) return false
    const code = (placed.item.code ?? '').trim().toLowerCase()
    if (!CANONICAL_MISC_USABLE_CODES.has(code)) return false
    if (code === 'box') {
      callbacks?.onOpenCube?.()
      return true
    }
    if (code === 'tbk') {
      const qty = getTomeQuantity(placed.item)
      if (qty <= 0) return false
      const castOk = callbacks?.onCastTownPortal?.('tbk', placed.item)
      if (castOk !== false) {
        setTomeQuantity(placed.item, qty - 1)
      }
      return true
    }
    if (code === 'tsc') {
      const castOk = callbacks?.onCastTownPortal?.('tsc', placed.item)
      if (castOk !== false) {
        const qty = placed.item.quantity ?? placed.item.rawItem?.quantity ?? 1
        if (qty > 1) {
          setTomeQuantity(placed.item, qty - 1)
        } else {
          const idx = containerList.indexOf(placed)
          if (idx !== -1) containerList.splice(idx, 1)
          if (this.hoveredItem?.item.id === placed.item.id) {
            this.hoveredItem = null
          }
        }
      }
      return true
    }
    if (code === 'ibk' || code === 'isc') {
      return this.startIdentifyMode(placed.item, container)
    }
    const usedOk = callbacks?.onUseItem?.(placed.item, container)
    const isNonConsumableScroll = code === 'bks' || code === 'bkd' || code === 'tr1'
    if (usedOk !== false && !isNonConsumableScroll) {
      const qty = placed.item.quantity ?? placed.item.rawItem?.quantity ?? 1
      if (qty > 1) {
        setTomeQuantity(placed.item, qty - 1)
      } else {
        const idx = containerList.indexOf(placed)
        if (idx !== -1) containerList.splice(idx, 1)
        if (this.hoveredItem?.item.id === placed.item.id) {
          this.hoveredItem = null
        }
      }
    }
    return true
  }

  getOppositeHandTwoHandedWeapon(slotId: EquipSlotId): UiInventoryItem | null {
    if (slotId !== 'weapon1' && slotId !== 'weapon2') return null
    if (this.equipped[slotId]) return null
    const otherSlot: EquipSlotId = slotId === 'weapon1' ? 'weapon2' : 'weapon1'
    const otherItem = this.equipped[otherSlot]
    if (otherItem && isTwoHandedForClass(otherItem, this.playerContext.classCode)) {
      return otherItem
    }
    return null
  }

  handleMouseMove(logicalX: number, logicalY: number): void {
    this.lastMouse = { x: logicalX, y: logicalY }
    this.hoveredItem = null
    this.hoveredButton = null
    if (!this.visible) return

    // Check Gold Coin Button & Close Button (`D2Client.dll 0x6FB48350`)
    if (
      logicalX >= INV_PANEL_ORIGIN.x + INV_GOLD_BTN_HIT.relX0 &&
      logicalX <= INV_PANEL_ORIGIN.x + INV_GOLD_BTN_HIT.relX1 &&
      logicalY >= INV_PANEL_ORIGIN.y + INV_GOLD_BTN_HIT.relY0 &&
      logicalY <= INV_PANEL_ORIGIN.y + INV_GOLD_BTN_HIT.relY1
    ) {
      this.hoveredButton = 'gold'
      return
    }
    if (
      logicalX >= INV_CLOSE_BTN_BOUNDS.x &&
      logicalX <= INV_CLOSE_BTN_BOUNDS.x + INV_CLOSE_BTN_BOUNDS.w &&
      logicalY >= INV_CLOSE_BTN_BOUNDS.y &&
      logicalY <= INV_CLOSE_BTN_BOUNDS.y + INV_CLOSE_BTN_BOUNDS.h
    ) {
      this.hoveredButton = 'close'
      return
    }

    // Check equipment slots (including 2H weapon in opposite hand slot per 0x6FB47BE0)
    for (const [slotId, rect] of EQUIP_SLOTS_ENTRIES) {
      if (logicalX >= rect.x && logicalX <= rect.x + rect.w && logicalY >= rect.y && logicalY <= rect.y + rect.h) {
        const eq = this.equipped[slotId] ?? this.getOppositeHandTwoHandedWeapon(slotId)
        if (eq) {
          this.hoveredItem = { item: eq, x: rect.x + rect.w / 2, y: rect.y }
        }
        return
      }
    }

    // Check 10x4 grid (`D2Client.dll 0x6FB445D0`: split cleanly on cursorItem != null vs empty cursor)
    if (
      logicalX >= INV_GRID_ORIGIN.x &&
      logicalX < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
      logicalY >= INV_GRID_ORIGIN.y &&
      logicalY < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
    ) {
      if (this.cursorItem) {
        // 0x6FB44614..0x6FB4472E: held item computes cursor-centered footprint and clears hovered item pointers.
        const placement = computeCursorItemGridPlacement(
          logicalX,
          logicalY,
          INV_GRID_ORIGIN,
          this.cursorItem,
          this.gridItems,
        )
        if (placement.inBounds) {
          this.lastValidFootprintPlacement = placement
        }
        this.hoveredItem = null
      } else {
        this.lastValidFootprintPlacement = null
        const col = Math.floor((logicalX - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
        const row = Math.floor((logicalY - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
        const hit = this.gridItems.find(
          p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
        )
        if (hit) {
          this.hoveredItem = {
            item: hit.item,
            x: INV_GRID_ORIGIN.x + (hit.col + hit.item.invWidth / 2) * INV_GRID_ORIGIN.cellPx,
            y: INV_GRID_ORIGIN.y + hit.row * INV_GRID_ORIGIN.cellPx,
          }
        }
      }
    } else {
      this.lastValidFootprintPlacement = null
    }
  }

  /**
   * Mouse-up over the panel: closes the inventory only when the release lands back on
   * the pressed close `X` — dragging off the button and releasing cancels the close.
   * The latch is always popped here so a panel re-closed via hotkey mid-hold can not
   * fire a stale close.
   */
  handleMouseUp(logicalX: number, logicalY: number): boolean {
    this.pressedGoldButton = false
    const triggered = this.closeButton.release(logicalX, logicalY) && this.visible
    if (triggered) this.visible = false
    return triggered
  }

  /**
   * Handle mouse click on the Inventory Panel (`400..720, 60..501`).
   *
   * Ground Truth (Diablo II v1.13c):
   * - `button === 0` (Left-Click):
   *   - In Identify Cursor Mode: identifies an unidentified item under the cursor (consuming 1 tome charge or scroll), or cancels Identify mode if clicking elsewhere.
   *   - In normal mode: picks up, places, swaps items in the 10x4 grid or equipment slots; stacks scrolls (`tsc`/`isc`) into matching tomes (`tbk`/`ibk`). Never uses `box` or `tbk`!
   * - `button === 2` (Right-Click):
   *   - In Identify Cursor Mode: cancels Identify mode.
   *   - In normal mode: uses usable items (`misc.txt` `useable === 1`: `box` opens Horadric Cube, `tbk`/`tsc` casts Town Portal and consumes 1 charge/scroll, `ibk`/`isc` enters Identify Cursor Mode, potions/usables consume 1 item). Never picks up or moves items onto the cursor!
   */
  handleClick(
    logicalX: number,
    logicalY: number,
    callbacks?: {
      onOpenCube?: () => void
      onCastTownPortal?: (source?: 'tbk' | 'tsc', item?: UiInventoryItem) => boolean | void
      onUseItem?: (item: UiInventoryItem, container: 'inventory' | 'stash' | 'cube') => boolean | void
      /** Inventory gold coin button pressed: open the gold dialog (drop, or deposit while the stash is open). */
      onGoldButton?: () => void
    },
    button: 0 | 2 = 0,
    externalContainers?: {
      stashItems?: GridPlacement[]
      cubeItems?: GridPlacement[]
    },
  ): boolean {
    if (!this.visible) return false
    if (logicalX < 400) return false

    // Active Identify Cursor Mode handling (`ibk` / `isc`)
    if (this.identifyCursorSource !== null) {
      if (button === 2) {
        this.cancelIdentifyMode()
        return true
      }

      // Left-Click on equipment slot in Identify Mode
      for (const [slotId, rect] of EQUIP_SLOTS_ENTRIES) {
        if (logicalX >= rect.x && logicalX <= rect.x + rect.w && logicalY >= rect.y && logicalY <= rect.y + rect.h) {
          const eq = this.equipped[slotId]
          if (eq && isUiItemUnidentified(eq)) {
            this.applyIdentifyToItem(eq, externalContainers)
          } else {
            this.cancelIdentifyMode()
          }
          return true
        }
      }

      // Left-Click on 10x4 grid in Identify Mode
      if (
        logicalX >= INV_GRID_ORIGIN.x &&
        logicalX < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
        logicalY >= INV_GRID_ORIGIN.y &&
        logicalY < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
      ) {
        const col = Math.floor((logicalX - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
        const row = Math.floor((logicalY - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
        const hit = this.gridItems.find(
          p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
        )
        if (hit && isUiItemUnidentified(hit.item)) {
          this.applyIdentifyToItem(hit.item, externalContainers)
        } else {
          this.cancelIdentifyMode()
        }
        return true
      }

      this.cancelIdentifyMode()
      return true
    }

    // Right-Click (`button === 2`): Use items only; NEVER pick up or move items onto cursor!
    if (button === 2) {
      if (
        logicalX >= INV_GRID_ORIGIN.x &&
        logicalX < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
        logicalY >= INV_GRID_ORIGIN.y &&
        logicalY < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
      ) {
        const col = Math.floor((logicalX - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
        const row = Math.floor((logicalY - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
        const hit = this.gridItems.find(
          p => col >= p.col && col < p.col + p.item.invWidth && row >= p.row && row < p.row + p.item.invHeight,
        )
        if (hit) {
          return this.usePlacedItemByRightClick(hit, 'inventory', this.gridItems, callbacks)
        }
      }
      return false
    }

    // Left-Click (`button === 0`): UI Buttons & Item Move / Pick Up / Place / Swap / Stack
    // 1. Close button — press only latches the depressed cell; the close fires on
    // mouse-up landing back on the button (see `handleMouseUp`).
    if (this.closeButton.contains(logicalX, logicalY)) {
      this.closeButton.press(logicalX, logicalY)
      return true
    }

    // 2. Weapon Swap `I / II` Tabs (sub-tabs I -> set 0, II -> set 1; clicking active tab is a no-op)
    const targetSwapSet = resolveWeaponSwapTabClick(logicalX, logicalY)
    if (targetSwapSet !== null) {
      if (this.weaponSwapSet !== targetSwapSet) {
        this.toggleWeaponSwap()
      }
      return true
    }

    // 3. Equipment slots
    for (const [slotId, rect] of EQUIP_SLOTS_ENTRIES) {
      if (logicalX >= rect.x && logicalX <= rect.x + rect.w && logicalY >= rect.y && logicalY <= rect.y + rect.h) {
        this.clickEquipSlot(slotId)
        return true
      }
    }

    // 4. 10x4 Bag Grid (Left-Click always moves/picks up/places/stacks; never opens cube or casts TP)
    if (
      logicalX >= INV_GRID_ORIGIN.x &&
      logicalX < INV_GRID_ORIGIN.x + INV_GRID_ORIGIN.cols * INV_GRID_ORIGIN.cellPx &&
      logicalY >= INV_GRID_ORIGIN.y &&
      logicalY < INV_GRID_ORIGIN.y + INV_GRID_ORIGIN.rows * INV_GRID_ORIGIN.cellPx
    ) {
      if (this.cursorItem) {
        const placement = computeCursorItemGridPlacement(
          logicalX,
          logicalY,
          INV_GRID_ORIGIN,
          this.cursorItem,
          this.gridItems,
        )
        if (
          placement.directHit &&
          (isScrollForTome(this.cursorItem.code, placement.directHit.item.code) ||
            canSocketUiItem(this.cursorItem, placement.directHit.item))
        ) {
          this.clickGridCell(placement.rawCol, placement.rawRow)
          return true
        }
        if (!placement.inBounds || placement.overlaps.length > 1) {
          return true
        }
        this.clickGridCell(placement.col, placement.row)
        return true
      }
      const col = Math.floor((logicalX - INV_GRID_ORIGIN.x) / INV_GRID_ORIGIN.cellPx)
      const row = Math.floor((logicalY - INV_GRID_ORIGIN.y) / INV_GRID_ORIGIN.cellPx)
      this.clickGridCell(col, row)
      return true
    }

    // 5. Gold coin button (D2Client inventory gold button hit rect, panel-relative x 83..103, y 392..410).
    //    D2 never drops/deposits locally: the button only opens the gold dialog; the amount is chosen there.
    if (
      logicalX >= INV_PANEL_ORIGIN.x + INV_GOLD_BTN_HIT.relX0 &&
      logicalX <= INV_PANEL_ORIGIN.x + INV_GOLD_BTN_HIT.relX1 &&
      logicalY >= INV_PANEL_ORIGIN.y + INV_GOLD_BTN_HIT.relY0 &&
      logicalY <= INV_PANEL_ORIGIN.y + INV_GOLD_BTN_HIT.relY1
    ) {
      if (button === 0) {
        this.pressedGoldButton = true
        if (this.gold > 0) callbacks?.onGoldButton?.()
      }
      return true
    }

    return true
  }

  draw(
    ctx: CanvasRenderingContext2D,
    assets: InventoryPanelDrawAssets,
    font: D2FontRenderer,
  ): void {
    drawInventoryPanel(this, ctx, assets, font)
  }
}
