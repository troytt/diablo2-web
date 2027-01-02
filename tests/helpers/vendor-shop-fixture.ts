/**
 * Test fixture: fill a `WorldPanelsHud` store the way `HudModel.syncNpcInteraction` does after the
 * server streamed `0x9C AddToShop` items, using deterministic canonical base items without invoking
 * the retired legacy vendor generator.
 */
import { createDroppedItem } from '../../src/common/items/drop-tables.ts'
import { getEmbeddedDropTables } from '../../src/common/items/embedded-drop-tables.ts'
import { itemToUiInventoryItem } from '../../src/common/items/item-bridge.ts'
import { D2Rng } from '../../src/common/rng/d2-rng.ts'
import { getTownNpcDescriptorByName } from '../../src/common/units/npc-table.ts'
import type { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'

const FIXTURE_VENDOR_STOCK: ReadonlyArray<
  Readonly<{ storePage: number; code: string; col: number; row: number; buyCost: number }>
> = [
  { storePage: 1, code: 'cap', col: 0, row: 0, buyCost: 12 },
  { storePage: 1, code: 'buc', col: 2, row: 0, buyCost: 24 },
  { storePage: 2, code: 'ssd', col: 0, row: 0, buyCost: 45 },
  { storePage: 4, code: 'hp1', col: 0, row: 0, buyCost: 15 },
]

export function openGeneratedVendorShop(
  wp: WorldPanelsHud,
  npcName: string,
  mode: 'trade' | 'gamble' = 'trade',
  cLvl = 85,
  _difficulty: 0 | 1 | 2 = 0,
  npcId = 1,
): void {
  const descriptor = getTownNpcDescriptorByName(npcName)
  if (!descriptor || descriptor.vendorId === null) {
    throw new Error(`openGeneratedVendorShop: ${npcName} is not a vendor NPC`)
  }
  const tables = getEmbeddedDropTables()
  const items: {
    storePage: number
    placement: { item: ReturnType<typeof itemToUiInventoryItem>; col: number; row: number }
  }[] = []
  let seed = 100_000 + npcId * 100
  const isGamble = mode === 'gamble'
  for (const entry of FIXTURE_VENDOR_STOCK) {
    const base = tables.getBase(entry.code)
    if (!base) continue
    seed += 1
    const dropped = createDroppedItem(base, 'normal', {
      itemTypes: tables.itemTypes,
      ilvl: cLvl,
      dwInitSeed: seed,
      itemRng: new D2Rng(seed),
    })
    const uiItem = itemToUiInventoryItem(dropped, tables)
    items.push({
      storePage: isGamble ? 1 : entry.storePage,
      placement: {
        item: {
          ...uiItem,
          buyCost: entry.buyCost,
          ...(isGamble ? { isGambleMystery: true, identified: false } : {}),
        },
        col: entry.col,
        row: entry.row,
      },
    })
  }
  wp.setVendorShop({ npcId, descriptor, mode, items })
}
