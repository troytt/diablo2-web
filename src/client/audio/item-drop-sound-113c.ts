/**
 * Item `dropsound` (`0x6fb31e40`) and `usesound` (`0x6fb31d70`) lookup.
 *
 * `0x6fb31e40` (`sGetItemDropSound`):
 * - Defaults `dropSfxFrame = 12` (`0x0c`).
 * - Reads `ItemsTxt.dropsound` (+0x124) and `ItemsTxt.dropsfxframe` (+0x128, if > 0) when `dropsound > 0`.
 * - For `quality === 7` (unique), overrides with `UniqueItemsTxt` (+0x84/+0x88) when `dropsound > 0`.
 * - For `quality === 5` (set), overrides with `SetItemsTxt` (+0x82/+0x86) when `dropsound > 0`.
 *
 * `0x6fb31d70` (`sGetItemUseSound`):
 * - Reads `ItemsTxt.usesound` (+0x126) ONLY when `ItemsTxt.dropsound` (+0x124) > 0.
 * - For `quality === 7` (unique), overrides with `UniqueItemsTxt.usesound` (+0x86) when `UniqueItemsTxt.dropsound` (+0x84) > 0.
 * - For `quality === 5` (set), overrides with `SetItemsTxt.usesound` (+0x84) when `SetItemsTxt.dropsound` (+0x82) > 0.
 */

import { getSoundIdByName113c } from '../../common/audio/sounds-113c.ts'
import { getEmbeddedDropTables } from '../../common/items/embedded-drop-tables.ts'

export interface ItemSoundOverrideDef113c {
  readonly dropsound?: string | undefined
  readonly dropsfxframe?: number | undefined
  readonly usesound?: string | undefined
}

/** Minimal item shape for 1.13c item drop/use sound resolution. */
export interface ItemDropSoundSource113c {
  readonly code?: string | undefined
  readonly dropSound?: string | undefined
  readonly dropsound?: string | undefined
  readonly dropSfxFrame?: number | undefined
  readonly dropsfxframe?: number | undefined
  readonly useSound?: string | undefined
  readonly usesound?: string | undefined
  readonly quality?: number | string | undefined
  readonly uniqueItemId?: number | undefined
  readonly uniqueId?: number | undefined
  readonly setItemId?: number | undefined
  readonly setId?: number | undefined
  readonly uniqueItemDef?: ItemSoundOverrideDef113c | undefined
  readonly setItemDef?: ItemSoundOverrideDef113c | undefined
  readonly uniqueName?: string | undefined
  readonly setItemName?: string | undefined
  readonly name?: string | undefined
  readonly rawItem?: {
    readonly uniqueItemDef?: ItemSoundOverrideDef113c | undefined
    readonly setItemDef?: ItemSoundOverrideDef113c | undefined
    readonly uniqueItemId?: number | undefined
    readonly uniqueId?: number | undefined
    readonly setItemId?: number | undefined
    readonly setId?: number | undefined
  } | undefined
}

function normalizeQualityNum(q: number | string | undefined): number {
  if (typeof q === 'number' && Number.isFinite(q)) return q
  if (typeof q === 'string') {
    const low = q.trim().toLowerCase()
    if (low === 'unique') return 7
    if (low === 'set') return 5
  }
  return 0
}

function lookupUniqueDefForSound(tables: any, item: ItemDropSoundSource113c, code: string): any {
  const preResolved = item.uniqueItemDef ?? item.rawItem?.uniqueItemDef
  if (preResolved) return preResolved
  const uniques = tables?.uniques
  if (!uniques) return undefined
  const uid = item.uniqueItemId ?? item.uniqueId ?? item.rawItem?.uniqueItemId ?? item.rawItem?.uniqueId
  if (typeof uid === 'number' && Number.isFinite(uid) && uid >= 0) {
    const byId = typeof uniques.getById === 'function' ? uniques.getById(uid) : uniques.all?.[uid]
    if (byId) return byId
  }
  const nameKey = item.uniqueName ?? item.name
  if (typeof nameKey === 'string' && nameKey.trim().length > 0 && typeof uniques.get === 'function') {
    const byName = uniques.get(nameKey.trim())
    if (byName) return byName
  }
  if (code) {
    const enabled =
      typeof uniques.getEnabledByCode === 'function'
        ? uniques.getEnabledByCode(code)
        : uniques.byCode?.get?.(code)
    if (Array.isArray(enabled) && enabled.length === 1) return enabled[0]
  }
  return undefined
}

function lookupSetDefForSound(tables: any, item: ItemDropSoundSource113c, code: string): any {
  const preResolved = item.setItemDef ?? item.rawItem?.setItemDef
  if (preResolved) return preResolved
  const setItems = tables?.sets?.items
  if (!setItems) return undefined
  const sid = item.setItemId ?? item.setId ?? item.rawItem?.setItemId ?? item.rawItem?.setId
  if (typeof sid === 'number' && Number.isFinite(sid) && sid >= 0) {
    const byId = typeof setItems.getById === 'function' ? setItems.getById(sid) : setItems.all?.[sid]
    if (byId) return byId
  }
  const nameKey = item.setItemName ?? item.name
  if (typeof nameKey === 'string' && nameKey.trim().length > 0 && typeof setItems.get === 'function') {
    const byName = setItems.get(nameKey.trim())
    if (byName) return byName
  }
  if (code && Array.isArray(setItems.entries)) {
    const byCode = setItems.entries.filter((s: any) => s?.item?.trim?.().toLowerCase() === code)
    if (byCode.length === 1) return byCode[0]
  }
  return undefined
}

function soundIdOf(name: string | undefined): number {
  if (!name) return 0
  return getSoundIdByName113c(name) ?? 0
}

/**
 * `D2Client.dll 0x6fb31e40` (`sGetItemDropSound`): resolves both `soundId` and `dropSfxFrame` (default 12),
 * applying UniqueItems (`quality === 7`) and SetItems (`quality === 5`) overrides when their `dropsound > 0`.
 */
export function resolveItemDropSoundAndFrame113c(
  item: ItemDropSoundSource113c | null | undefined,
): { readonly soundId: number; readonly dropSfxFrame: number } {
  let dropSfxFrame = 12 // 0x6fb31e47: mov DWORD PTR [edi], 0xc
  if (!item) return { soundId: 0, dropSfxFrame }
  const code = (item.code ?? '').trim().toLowerCase()
  const qualityNum = normalizeQualityNum(item.quality)

  let soundId = 0
  let base: any
  let tables: any
  if (code === 'gld') {
    soundId = soundIdOf('item_gold')
  } else {
    try {
      tables = getEmbeddedDropTables() as any
      base =
        code && tables
          ? typeof tables.getBase === 'function'
            ? tables.getBase(code)
            : (tables.weapons?.get(code) ?? tables.armor?.get(code) ?? tables.misc?.get(code))
          : undefined
    } catch {
      // embedded drop tables not loaded (tests / early boot)
    }

    const baseDropId = soundIdOf(base?.dropsound)
    if (baseDropId > 0) {
      soundId = baseDropId
      if (typeof base?.dropsfxframe === 'number' && base.dropsfxframe > 0) {
        dropSfxFrame = base.dropsfxframe
      }
    }

    // 0x6fb31e8d..0x6fb31f51: Unique (quality == 7) / Set (quality == 5) override when dropsound > 0.
    if (qualityNum === 7 && tables) {
      const u = lookupUniqueDefForSound(tables, item, code)
      const uDropId = soundIdOf(u?.dropsound)
      if (uDropId > 0) {
        soundId = uDropId
        if (typeof u?.dropsfxframe === 'number' && u.dropsfxframe > 0) {
          dropSfxFrame = u.dropsfxframe
        }
      }
    } else if (qualityNum === 5 && tables) {
      const s = lookupSetDefForSound(tables, item, code)
      const sDropId = soundIdOf(s?.dropsound)
      if (sDropId > 0) {
        soundId = sDropId
        if (typeof s?.dropsfxframe === 'number' && s.dropsfxframe > 0) {
          dropSfxFrame = s.dropsfxframe
        }
      }
    }
  }

  // Fallback to explicit pre-resolved dropSound/dropSfxFrame when table lookup didn't resolve one.
  if (soundId === 0) {
    const explicit = item.dropSound ?? item.dropsound
    const explicitId = soundIdOf(explicit)
    if (explicitId > 0) {
      soundId = explicitId
    }
  }
  const explicitFrame = item.dropSfxFrame ?? item.dropsfxframe
  if (typeof explicitFrame === 'number' && explicitFrame > 0 && dropSfxFrame === 12) {
    dropSfxFrame = explicitFrame
  }

  return { soundId, dropSfxFrame }
}

/** Sounds.txt row of the item's `dropsound` (gold -> item_gold); 0 when the item has none. */
export function resolveItemDropSoundId113c(item: ItemDropSoundSource113c | null | undefined): number {
  return resolveItemDropSoundAndFrame113c(item).soundId
}

/**
 * `D2Client.dll 0x6fb31d70` (`sGetItemUseSound`):
 * - Reads `ItemsTxt.usesound` (+0x126) ONLY when `ItemsTxt.dropsound` (+0x124) > 0.
 * - Overrides with `UniqueItemsTxt.usesound` (+0x86) when `quality === 7 && UniqueItemsTxt.dropsound > 0`.
 * - Overrides with `SetItemsTxt.usesound` (+0x84) when `quality === 5 && SetItemsTxt.dropsound > 0`.
 */
export function resolveItemUseSoundId113c(
  itemOrCode: ItemDropSoundSource113c | string | null | undefined,
): number {
  if (!itemOrCode) return 0
  const item: ItemDropSoundSource113c =
    typeof itemOrCode === 'string' ? { code: itemOrCode } : itemOrCode
  const code = (item.code ?? '').trim().toLowerCase()
  if (!code) return 0
  const qualityNum = normalizeQualityNum(item.quality)

  let soundId = 0
  try {
    const tables = getEmbeddedDropTables() as any
    const base =
      typeof tables.getBase === 'function'
        ? tables.getBase(code)
        : (tables.weapons?.get(code) ?? tables.armor?.get(code) ?? tables.misc?.get(code))
    // 0x6fb31d89..0x6fb31d93: gate usesound on dropsound (+0x124) > 0
    if (soundIdOf(base?.dropsound) > 0) {
      soundId = soundIdOf(base?.usesound)
    }
    if (qualityNum === 7) {
      const u = lookupUniqueDefForSound(tables, item, code)
      if (soundIdOf(u?.dropsound) > 0) {
        soundId = soundIdOf(u?.usesound)
      }
    } else if (qualityNum === 5) {
      const s = lookupSetDefForSound(tables, item, code)
      if (soundIdOf(s?.dropsound) > 0) {
        soundId = soundIdOf(s?.usesound)
      }
    }
  } catch {
    // embedded drop tables not loaded
  }
  return soundId
}
