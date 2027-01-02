import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { EquipSlotId, GridPlacement, UiInventoryItem } from '../../../common/items/inventory-model.ts'
import type { TblLang } from '../../i18n/lang.ts'

export type InventoryTxtBodySlotKey =
  | 'rArm'
  | 'torso'
  | 'lArm'
  | 'head'
  | 'neck'
  | 'rHand'
  | 'lHand'
  | 'belt'
  | 'feet'
  | 'gloves'

export interface InventoryTxtSlotRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

export interface InventoryTxtRow {
  readonly class: string
  readonly invLeft: number
  readonly invRight: number
  readonly invTop: number
  readonly invBottom: number
  readonly invWidth: number
  readonly invHeight: number
  readonly gridX: number
  readonly gridY: number
  readonly gridLeft: number
  readonly gridRight: number
  readonly gridTop: number
  readonly gridBottom: number
  readonly gridBoxWidth: number
  readonly gridBoxHeight: number
  readonly slots: Readonly<Record<InventoryTxtBodySlotKey, InventoryTxtSlotRect>>
}

export interface CursorItemGridPlacement {
  /** Top-left cell column computed by D2Client.dll 0x6fb44820 cursor-centered math. */
  readonly col: number
  /** Top-left cell row computed by D2Client.dll 0x6fb44820 cursor-centered math. */
  readonly row: number
  /** Raw cell column directly under the mouse hotspot (`Math.floor((mouseX - origin.x) / cellPx)`). */
  readonly rawCol: number
  /** Raw cell row directly under the mouse hotspot (`Math.floor((mouseY - origin.y) / cellPx)`). */
  readonly rawRow: number
  /** Whether `[col..col+w-1] x [row..row+h-1]` fits completely inside the container's `cols x rows`. */
  readonly inBounds: boolean
  /** All placed items overlapping the `[col..col+w-1] x [row..row+h-1]` footprint when `inBounds` is true. */
  readonly overlaps: readonly GridPlacement[]
  /** Placed item directly under `(rawCol, rawRow)` hotspot, if any. */
  readonly directHit: GridPlacement | null
}

export interface PlayerItemRequirementContext {
  readonly level: number
  readonly str: number
  readonly dex: number
  readonly classCode?: CharacterClassCode | undefined
  readonly gameDifficulty?: 0 | 1 | 2 | undefined
}

/**
 * Ground Truth (D2Common.dll 1.13c `ITEMS_CheckItemRequirements` #10244 & `ITEMS_CanEquipInHandSlots` @ 0x6fd73680):
 * Classifies an item targeting `weapon1` / `weapon2` into:
 * - `'one_handed_weapon'`: 1H weapons (`2handed == 0`)
 * - `'barbarian_1or2h_weapon'`: Two-handed swords with `1or2handed == 1` (`BARBARIAN_ONE_OR_TWO_HANDED_SWORD_CODES`), which Barbarian (`bar`) can wield 1H or 2H
 * - `'strict_two_handed_weapon'`: Strict 2H weapons (`2handed == 1 && 1or2handed != 1`: bows, crossbows, polearms, spears, staves, 2H axes, 2H hammers)
 * - `'offhand'`: Shields (`shie`, `ashd`), Necromancer Shrunken Heads (`head`), and Quivers (`bowq`, `xboq`)
 * - `'other'`: Non-hand items
 */
export type HandSlotItemCategory =
  | 'one_handed_weapon'
  | 'barbarian_1or2h_weapon'
  | 'strict_two_handed_weapon'
  | 'offhand'
  | 'other'

export interface GridItemTintOptions113c {
  readonly isHovered?: boolean | undefined
  readonly hasCursorItem?: boolean | undefined
  readonly vendorMode?: 'trade' | 'gamble' | undefined
  /**
   * `D2Client.dll 0x6FB31CB0` -> `D2Common.#10195` (`0x6FD884F0`): item has state 2.
   * Note: client `ItemData`/`UiInventoryItem` does not currently carry a per-item state set, so
   * live panel renderers omit this field unless a caller holds explicit per-item state.
   */
  readonly itemState2?: boolean | undefined
  /** `D2Client.dll 0x6FB31CB0`: player has `STATE_UNINTERRUPTABLE` (54 / `0x36`). */
  readonly uninterruptableState?: boolean | undefined
  /** Player quest record for `D2Client.dll 0x6FB3C370` (`ass` / `xyz` / `tr2`). */
  readonly questFlags?: ArrayLike<number> | undefined
}

export interface CursorFootprintPreview113c {
  readonly tint: 1 | 0 | 3
  readonly col: number
  readonly row: number
  readonly w: number
  readonly h: number
}

/**
 * Ground Truth (D2Client.dll 1.13c @ 0x6fb3e440, called after the item pass at 0x6fb45c26 while an
 * item is on the cursor): placement preview for the held item at grid cell `[0x6fb90eb8]`,
 * `[0x6fb90ebc]` (the cell computed by `0x6fb445d0`, i.e. {@link computeCursorItemGridPlacement}).
 *
 * - `0x6fb3e513..0x6fb3e537`: `D2Common #11148` accepts the cell -> index 1 over the held item's
 *   `w x h` footprint.
 * - `0x6fb3e554..0x6fb3e5e5`: `D2Common #10967` reports one item to swap with -> index 3 over that
 *   item's own cells.
 * - `0x6fb3e57a..0x6fb3e595`: otherwise index 0 over the held item's footprint.
 *
 * - `0x6fb3e56e`: `'box '` (Horadric Cube) stays index 3 even when `swapRejected` is set.
 * - `0x6fb446e4` / `0x6fb4470c`: when the footprint extends past the right/bottom edge, `lastValidPlacement`
 *   retains the previous valid cell.
 */
export type GridContainerKind113c = 'inv' | 'stash' | 'cube' | 'trade'

export interface IdentifyCursorSource {
  readonly container: 'inventory' | 'stash' | 'cube' | 'belt'
  readonly itemId: string
  readonly code: 'ibk' | 'isc'
}

export interface ItemSocketDrawPosition {
  /** Half-cell coordinate `gx` from `0x6FB80A98`. */
  readonly gx: number
  /** Half-cell coordinate `gy` from `0x6FB80A98`. */
  readonly gy: number
  /** `xLeft` (`esi` in `0x6FB451FC`). */
  readonly xLeft: number
  /** `yBottom` (`ebx` in `0x6FB45216`). */
  readonly yBottom: number
  /** Top-left X for `gemsocket.dc6` (`xLeft - 1` per `0x6FB45232`). */
  readonly socketFrameX: number
  /** Top-left Y for `gemsocket.dc6` (`yBottom - 28` per `0x6FB45231..0x6FB4523F`). */
  readonly socketFrameY: number
  /** Top-left X for socketed child item (`xLeft` per `0x6FB4525C`). */
  readonly childItemX: number
  /** Top-left Y for socketed child item (`yBottom - cellH` per `0x6FB45255..0x6FB4525B`). */
  readonly childItemY: number
}

/** Equipped gear slot record with non-enumerable `get`/`set`/`head`/`torso` aliases. */
export type EquippedSlotMap = Partial<Record<EquipSlotId | 'head' | 'torso', UiInventoryItem>> & {
  get: (slot: string) => UiInventoryItem | undefined
  set: (slot: string, item: UiInventoryItem | null | undefined) => unknown
}

/** Sprite assets passed to `InventoryPanel.draw`. */
export interface InventoryPanelDrawAssets {
  borderRightImg: HTMLImageElement | null
  invSheetImg: HTMLImageElement | null
  invTab0Img: HTMLImageElement | null
  invTab1Img: HTMLImageElement | null
  buySellBtnImg: HTMLImageElement | null
  goldCoinBtnImg?: HTMLImageElement | null
  gemSocketImg?: HTMLImageElement | null
  itemsAtlasImg: HTMLImageElement | null
  itemRects: Record<string, { x: number; y: number; w: number; h: number }>
}

/** Read/write view of `InventoryPanel` passed directly to `drawInventoryPanel`. */
export interface InventoryPanelDrawContext {
  readonly visible: boolean
  readonly weaponSwapSet: 0 | 1
  readonly equipped: EquippedSlotMap
  readonly hoveredItem: { item: UiInventoryItem; x: number; y: number } | null
  readonly playerContext: PlayerItemRequirementContext
  readonly cursorItem: UiInventoryItem | null
  readonly gridItems: readonly GridPlacement[]
  readonly uninterruptableState: boolean
  readonly questFlags: ArrayLike<number> | undefined
  readonly lastMouse: { x: number; y: number } | null
  lastValidFootprintPlacement: CursorItemGridPlacement | null
  readonly gold: number
  readonly pressedGoldButton: boolean
  readonly lang: TblLang
  readonly closeButton: { frame(): number }
  readonly hoveredButton: 'gold' | 'close' | null
  readonly stashOpen: boolean
  getOppositeHandTwoHandedWeapon(slotId: EquipSlotId): UiInventoryItem | null
}
