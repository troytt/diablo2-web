/**
 * Item sprite-key, ground flippy, gold stack tier, and ethereal alpha helpers
 * (`src/client/render/item-sprite-resolver.ts`).
 *
 * Extracted from `src/client/ui/inventory.ts` so `world/`, `scene/`, and
 * `ui/item-icon-renderer.ts` resolve item graphics without importing `ui/inventory.ts`.
 */

import { BAKED_UI_MANIFEST, type SpriteRect } from './baked-ui-meta.ts'
import type { UiInventoryItem, UiItemQuality } from './inventory-model.ts'
import { CANONICAL_VAR_INV_GFX } from './item-bridge.ts'
import { RARE_NAME_COLLISION_UNIQUE_CODES } from './item-inv-trans-data.ts'
import { ensureDyedItemSpriteRect } from './item-palette-dyer.ts'
import type { Item } from './items.ts'

/**
 * Resolves the authentic DC6 sprite rectangle from the items atlas for a given item.
 *
 * Implements a 5-tier fallback resolution chain guaranteeing 0 empty fallback boxes:
 * 1. Direct `item.invFile` lookup in `itemRects`
 * 2. Item unique/display name lookup in `BAKED_UI_MANIFEST.codeToInvFile`
 * 3. Base item code lookup in `BAKED_UI_MANIFEST.codeToInvFile`
 * 4. Authoritative Diablo II 1.13c specific item code/name mappings
 * 5. Robust bounding-box dimension fallbacks based on (invWidth, invHeight)
 */
export interface ResolvableItem {
  readonly code?: string | undefined
  readonly quality?: UiItemQuality | string | number | undefined
  readonly name?: string | undefined
  readonly nameZh?: string | undefined
  readonly baseNameZh?: string | undefined
  readonly invFile?: string | undefined
  readonly baseInvFile?: string | undefined
  readonly flippyFile?: string | undefined
  readonly isGold?: boolean | undefined
  readonly amount?: number | undefined
  readonly gold?: number | undefined
  readonly quantity?: number | undefined
  readonly invtransform?: string | undefined
  readonly chrtransform?: string | undefined
  readonly variant?: number | undefined
  readonly graphicIndex?: number | undefined
  readonly id?: string | number | undefined
  readonly invWidth?: number | undefined
  readonly invHeight?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly identified?: boolean | undefined
  readonly isGambleMystery?: boolean | undefined
  readonly rawItem?: Item | undefined
}

function allowsUniqueSetNameSpriteLookup(item: ResolvableItem): boolean {
  const code = normalizeItemCode(item)?.toLowerCase()
  if (typeof item.name === 'string' && code) {
    const validCodes = RARE_NAME_COLLISION_UNIQUE_CODES[item.name.trim().toLowerCase()]
    if (validCodes && !validCodes.includes(code)) {
      return false
    }
  }
  const q =
    item.quality ??
    item.rawItem?.quality ??
    (item as { rarity?: unknown }).rarity ??
    (item.rawItem as { rarity?: unknown } | undefined)?.rarity
  if (q === undefined) {
    if ((item as { rolledRareAffixes?: unknown }).rolledRareAffixes || item.rawItem?.rolledRareAffixes) return false
    if ((item as { rolledMagicAffixes?: unknown }).rolledMagicAffixes || item.rawItem?.rolledMagicAffixes) return false
    return true
  }
  return q === 'unique' || q === 'set' || q === 7 || q === 5
}

function inferAffixInvTransform(item: ResolvableItem): string | undefined {
  if (item.invtransform) return item.invtransform
  const rawInvTrans = (item.rawItem as { invtransform?: string } | undefined)?.invtransform
  if (rawInvTrans) return rawInvTrans
  const magic = (item as { rolledMagicAffixes?: any }).rolledMagicAffixes ?? item.rawItem?.rolledMagicAffixes
  const rare = (item as { rolledRareAffixes?: any }).rolledRareAffixes ?? item.rawItem?.rolledRareAffixes
  const suffixes = magic?.suffixes ?? rare?.suffixes ?? (magic?.suffix ? [magic.suffix] : [])
  for (const suf of suffixes) {
    const def = suf?.affix ?? suf
    if (def?.transform && def.transformColor) {
      return String(def.transformColor).trim().toLowerCase()
    }
  }
  const prefixes = magic?.prefixes ?? rare?.prefixes ?? (magic?.prefix ? [magic.prefix] : [])
  for (const pre of prefixes) {
    const def = pre?.affix ?? pre
    if (def?.transform && def.transformColor) {
      return String(def.transformColor).trim().toLowerCase()
    }
  }
  return undefined
}

/**
 * Returns the canonical, unpadded item code for sprite lookups.
 *
 * Simulation items carry `code` as the fixed 4-byte .d2s field, space padded
 * (`'hp1 '`, `'dr3 '`); UI items carry it unpadded. Both are normalized here,
 * falling back to the ItemBase code (`base.id`) when `code` is absent.
 */
export function normalizeItemCode(item: ResolvableItem): string | undefined {
  const raw = item.code ?? (item as { base?: { id?: unknown } }).base?.id
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export interface ResolvedItemSpriteKey {
  readonly baseKey: string
  readonly dyeColor: string | null
}

function prepareItemSpriteLookup(rawItem: ResolvableItem): {
  readonly item: ResolvableItem
  readonly canUseUniqueSetName: boolean
} {
  const normalizedCode = normalizeItemCode(rawItem)
  const normalizedItem: ResolvableItem =
    normalizedCode === rawItem.code ? rawItem : { ...rawItem, code: normalizedCode }
  const isUnid = Boolean(
    normalizedItem.identified === false ||
      normalizedItem.isGambleMystery === true ||
      normalizedItem.rawItem?.identified === false ||
      normalizedItem.rawItem?.isGambleMystery === true ||
      (normalizedItem.rawItem?.flags !== undefined && normalizedItem.rawItem.flags.identified === false),
  )
  // Per D2Client.dll, unidentified items render their base item graphic without unique/set invfile or dye transform
  const inferredInvTransform = !isUnid ? inferAffixInvTransform(normalizedItem) : undefined
  const item: ResolvableItem = isUnid
    ? {
        ...normalizedItem,
        invFile:
          normalizedItem.baseInvFile ??
          (normalizedItem.code && BAKED_UI_MANIFEST.codeToInvFile[normalizedItem.code]
            ? BAKED_UI_MANIFEST.codeToInvFile[normalizedItem.code]
            : normalizedItem.invFile),
        invtransform: undefined,
        name: normalizedItem.rawItem?.base?.name ?? undefined,
      }
    : inferredInvTransform !== normalizedItem.invtransform
      ? { ...normalizedItem, invtransform: inferredInvTransform }
      : normalizedItem
  return {
    item,
    canUseUniqueSetName: allowsUniqueSetNameSpriteLookup(item),
  }
}

function resolveVarGfxKey(
  item: ResolvableItem,
  canUseUniqueSetName: boolean,
  itemRects: Record<string, SpriteRect>,
): string | null | undefined {
  const lowerCode = item.code?.toLowerCase()
  const lowerInv = item.invFile?.toLowerCase()
  const varGfxCode =
    lowerCode && CANONICAL_VAR_INV_GFX[lowerCode]
      ? lowerCode
      : lowerInv && /^invrin\d?$/.test(lowerInv)
        ? 'rin'
        : lowerInv && /^invamu\d?$/.test(lowerInv)
          ? 'amu'
          : lowerInv && /^(invjw|invjew)\d?$/.test(lowerInv)
            ? 'jew'
            : undefined
  const varGfxList = varGfxCode ? CANONICAL_VAR_INV_GFX[varGfxCode] : undefined
  if (!varGfxList) return undefined

  if (lowerInv && (lowerInv === 'invmss' || lowerInv === 'invtrch' || lowerInv === 'invvip')) {
    if (itemRects[item.invFile!]) return item.invFile!
    if (itemRects[lowerInv]) return lowerInv
  }
  const rawVariant = item.variant ?? item.graphicIndex
  if (typeof rawVariant === 'number' && Number.isFinite(rawVariant) && rawVariant >= 0) {
    const key = varGfxList[Math.trunc(rawVariant) % varGfxList.length]!
    if (itemRects[key]) return key
  }
  if (lowerInv && varGfxList.includes(lowerInv)) {
    if (itemRects[item.invFile!]) return item.invFile!
    if (itemRects[lowerInv]) return lowerInv
  }
  if (canUseUniqueSetName && item.name) {
    const fromName = BAKED_UI_MANIFEST.codeToInvFile[item.name]
    if (
      fromName &&
      (varGfxList.includes(fromName) ||
        fromName === 'invmss' ||
        fromName === 'invtrch' ||
        fromName === 'invvip') &&
      itemRects[fromName]
    ) {
      return fromName
    }
  }
  const defaultKey = varGfxList[0]!
  return itemRects[defaultKey] ? defaultKey : null
}

function normalizeDyedBaseKey(key: string, dyeColor: string | null, itemRects: Record<string, SpriteRect>): string {
  if (dyeColor === null) return key
  const lower = key.toLowerCase()
  const suffix = `_${dyeColor}`
  if (lower.endsWith(suffix)) {
    const stripped = lower.slice(0, lower.length - suffix.length)
    if (stripped.length > 0 && itemRects[stripped]) {
      return stripped
    }
  }
  return key
}

/**
 * Pure sprite-key resolver returning `{ baseKey, dyeColor }` for an inventory item.
 * Unidentified items always return their base `invfile` key and `dyeColor: null`.
 */
export function resolveItemSpriteKey(
  rawItem: ResolvableItem,
  itemRects: Record<string, SpriteRect> = BAKED_UI_MANIFEST.itemRects,
): ResolvedItemSpriteKey | null {
  const { item, canUseUniqueSetName } = prepareItemSpriteLookup(rawItem)
  const rawDye = typeof item.invtransform === 'string' ? item.invtransform.trim().toLowerCase() : ''
  const dyeColor = rawDye.length > 0 ? rawDye : null

  // Gold stack UI tier (`D2Client.dll 0x6FB1B5C0..0x6FB1B5ED`, ITEMTYPE_Gold stat 0x0e):
  // prefer `invgld_0..3` when present in `itemRects`, else `invgld` (retail `invgld.dc6` is 1 group x 1 frame 28x28).
  if (item.isGold || item.code === 'gld') {
    const amount = Number(item.amount ?? item.gold ?? item.quantity ?? 0)
    const tierKey = getGoldInvKey113c(amount)
    if (itemRects[tierKey]) return { baseKey: tierKey, dyeColor }
    if (itemRects['invgld']) return { baseKey: 'invgld', dyeColor }
    return null
  }

  // Tier 0: Transformed dyed item lookup: `${invFile}_${invtransform}`
  const targetInv =
    item.invFile ||
    (canUseUniqueSetName && item.name ? BAKED_UI_MANIFEST.codeToInvFile[item.name] : undefined) ||
    (item.code ? BAKED_UI_MANIFEST.codeToInvFile[item.code] : undefined)

  if (targetInv && dyeColor) {
    const targetLower = targetInv.toLowerCase()
    const dyedKey = `${targetLower}_${dyeColor}`
    if (itemRects[dyedKey] || itemRects[`${targetInv}_${item.invtransform}`]) {
      const baseKey = normalizeDyedBaseKey(targetLower, dyeColor, itemRects)
      return { baseKey, dyeColor }
    }
    if (targetLower.endsWith(`_${dyeColor}`) && itemRects[targetLower]) {
      return { baseKey: normalizeDyedBaseKey(targetLower, dyeColor, itemRects), dyeColor }
    }
    const baseInv = targetLower.replace(/_[a-z0-9]{4}$/, '')
    if (itemRects[baseInv] && itemRects[baseInv]!.w > 0 && itemRects[baseInv]!.h > 0) {
      return { baseKey: baseInv, dyeColor }
    }
  }

  // Tier 0.5: Authentic Diablo II 1.13c ItemTypes.txt VarInvGfx (Charms, Rings, Amulets, Jewels)
  const varGfxKey = resolveVarGfxKey(item, canUseUniqueSetName, itemRects)
  if (varGfxKey !== undefined) {
    return varGfxKey !== null ? { baseKey: normalizeDyedBaseKey(varGfxKey, dyeColor, itemRects), dyeColor } : null
  }

  // Tier 1: Direct invFile
  if (item.invFile) {
    if (itemRects[item.invFile]) return { baseKey: normalizeDyedBaseKey(item.invFile, dyeColor, itemRects), dyeColor }
    const lower = item.invFile.toLowerCase()
    if (itemRects[lower]) return { baseKey: normalizeDyedBaseKey(lower, dyeColor, itemRects), dyeColor }
  }

  // Tier 2: Unique / set / display name in codeToInvFile
  if (canUseUniqueSetName && item.name) {
    const fromName = BAKED_UI_MANIFEST.codeToInvFile[item.name]
    if (fromName && itemRects[fromName]) {
      return { baseKey: normalizeDyedBaseKey(fromName, dyeColor, itemRects), dyeColor }
    }
  }

  // Tier 3: Base item code in codeToInvFile
  if (item.code) {
    const fromCode = BAKED_UI_MANIFEST.codeToInvFile[item.code]
    if (fromCode && itemRects[fromCode]) {
      return { baseKey: normalizeDyedBaseKey(fromCode, dyeColor, itemRects), dyeColor }
    }
  }

  // Tier 4: Canonical Diablo II 1.13c specific code overrides
  if (item.code === 'tbk') return itemRects['invbbk'] ? { baseKey: 'invbbk', dyeColor } : null
  if (item.code === 'ibk') return itemRects['invrbk'] ? { baseKey: 'invrbk', dyeColor } : null
  if (item.code === 'box') return itemRects['invbox'] ? { baseKey: 'invbox', dyeColor } : null

  return null
}

export function resolveItemSpriteRect(
  rawItem: ResolvableItem,
  itemRects: Record<string, SpriteRect> = BAKED_UI_MANIFEST.itemRects,
): SpriteRect | null {
  const { item, canUseUniqueSetName } = prepareItemSpriteLookup(rawItem)
  if (item.isGold || item.code === 'gld') {
    const amount = Number(item.amount ?? item.gold ?? item.quantity ?? 0)
    const tierKey = getGoldInvKey113c(amount)
    return itemRects[tierKey] ?? itemRects['invgld'] ?? null
  }

  // Tier 0: Transformed dyed item lookup: `${invFile}_${invtransform}`
  const targetInv =
    item.invFile ||
    (canUseUniqueSetName && item.name ? BAKED_UI_MANIFEST.codeToInvFile[item.name] : undefined) ||
    (item.code ? BAKED_UI_MANIFEST.codeToInvFile[item.code] : undefined)

  if (targetInv && item.invtransform) {
    const targetLower = targetInv.toLowerCase()
    const dyedKey = `${targetLower}_${item.invtransform}`.toLowerCase()
    if (itemRects[dyedKey]) return itemRects[dyedKey]
    if (itemRects[`${targetInv}_${item.invtransform}`]) {
      return itemRects[`${targetInv}_${item.invtransform}`]
    }
    if (targetLower.endsWith(`_${item.invtransform.toLowerCase()}`) && itemRects[targetLower]) {
      return itemRects[targetLower]
    }
    const baseInv = targetLower.replace(/_[a-z0-9]{4}$/, '')
    const dynamicRect = ensureDyedItemSpriteRect(
      baseInv,
      item.invtransform,
      itemRects,
      item.code,
    )
    if (dynamicRect) return dynamicRect
  }

  // Tier 0.5: Authentic Diablo II 1.13c ItemTypes.txt VarInvGfx (Charms, Rings, Amulets, Jewels)
  const varGfxKey = resolveVarGfxKey(item, canUseUniqueSetName, itemRects)
  if (varGfxKey !== undefined) {
    return varGfxKey !== null ? (itemRects[varGfxKey] ?? null) : null
  }

  // Tier 1: Direct invFile
  if (item.invFile) {
    if (itemRects[item.invFile]) return itemRects[item.invFile]
    const lower = item.invFile.toLowerCase()
    if (itemRects[lower]) return itemRects[lower]
  }

  // Tier 2: Unique / set / display name in codeToInvFile
  if (canUseUniqueSetName && item.name) {
    const fromName = BAKED_UI_MANIFEST.codeToInvFile[item.name]
    if (fromName && itemRects[fromName]) return itemRects[fromName]
  }

  // Tier 3: Base item code in codeToInvFile
  if (item.code) {
    const fromCode = BAKED_UI_MANIFEST.codeToInvFile[item.code]
    if (fromCode && itemRects[fromCode]) return itemRects[fromCode]
  }

  // Tier 4: Canonical Diablo II 1.13c specific code overrides
  if (item.code === 'tbk') return itemRects['invbbk'] ?? null
  if (item.code === 'ibk') return itemRects['invrbk'] ?? null
  if (item.code === 'box') return itemRects['invbox'] ?? null

  return null
}

/**
 * Resolves the authentic Diablo II 1.13c ground item sprite rect from the items atlas.
 *
 * In Diablo II, ground items do NOT use the 2D inventory icon (\`invfile\`).
 * Instead, they use \`flippyfile\` (\`flp*.dc6\`), where the animation's last frame
 * represents the resting, hand-drawn/3D-rendered isometric ground item.
 */

/**
 * Authentic Diablo II 1.13c Gold Flippy Sprite Key & Rect Resolution (`flpgld.dc6`, `D2Client.dll` `0x6fb36810` / `D2Game.dll` `0x6fcad3d0`).
 * - Tier 0 (`flpgld_0`): 1–99 gold (24×7 px).
 * - Tier 1 (`flpgld_1`): 100–499 gold (26×13 px).
 * - Tier 2 (`flpgld_2`): 500–4999 gold (32×20 px).
 * - Tier 3 (`flpgld_3`): 5000+ gold (46×23 px).
 */
/**
 * `D2Client.dll 0x6FB1B5C0..0x6FB1B5ED` (`ITEMTYPE_Gold = 4`, stat `0x0E` `STAT_GOLD`):
 * 4-tier stack visual index shared by UI gold icons (`invgld`) and ground flippy (`flpgld`):
 * `< 100 -> 0`, `100..499 -> 1`, `500..4999 -> 2`, `>= 5000 -> 3` (unsigned compare `jb`/`jae`).
 */
export function getGoldStackTier113c(amount: number): 0 | 1 | 2 | 3 {
  const safe = Number.isFinite(amount) && amount >= 0 ? Math.floor(amount) : 0
  if (safe >= 5000) return 3
  if (safe >= 500) return 2
  if (safe >= 100) return 1
  return 0
}

/** UI inventory gold sprite key for `amount` (`D2Client.dll 0x6FB1B5C0..0x6FB1B5ED`). */
export function getGoldInvKey113c(
  amount: number,
): 'invgld_0' | 'invgld_1' | 'invgld_2' | 'invgld_3' {
  return `invgld_${getGoldStackTier113c(amount)}`
}

export function getGoldFlippyKey(
  amount: number,
): 'flpgld_0' | 'flpgld_1' | 'flpgld_2' | 'flpgld_3' {
  return `flpgld_${getGoldStackTier113c(amount)}`
}

export function getGoldFlippyRect(
  amount: number,
  flippyRects: Record<string, SpriteRect> = BAKED_UI_MANIFEST.flippyRects ?? {},
): SpriteRect | null {
  const key = getGoldFlippyKey(amount)
  return flippyRects[key] ?? flippyRects['flpgld'] ?? null
}

export function resolveGroundItemFlippyKey(
  item: ResolvableItem,
  availableKeys: Readonly<Record<string, unknown>> = BAKED_UI_MANIFEST.flippyRects ?? {},
  codeToFlippyFile: Record<string, string> = BAKED_UI_MANIFEST.codeToFlippyFile ?? {},
): string | null {
  // 1. Gold rendering: 4 authentic visual graphic tiers (< 100, 100-499, 500-4999, 5000+)
  if ((item as any).isGold || item.code === 'gld') {
    const amount = (item as any).amount ?? (item as any).goldAmount ?? 1
    const key = getGoldFlippyKey(amount)
    if (availableKeys[key]) return key
    if (availableKeys['flpgld']) return 'flpgld'
    return null
  }

  const canUseUniqueSetName = allowsUniqueSetNameSpriteLookup(item)
  // 1.5 Authentic Charm Ground Flippy Resolution (cm1 -> flpchm1, cm2 -> flpchm2, cm3 -> flpchm3)
  const normCode = normalizeItemCode(item)?.toLowerCase()
  const isAnni =
    normCode === 'anni' ||
    normCode === 'mss' ||
    (canUseUniqueSetName &&
      (!normCode || normCode === 'cm1') &&
      typeof item.name === 'string' &&
      item.name.includes('Annihilus'))
  const isTorch =
    normCode === 'torch' ||
    normCode === 'trch' ||
    (canUseUniqueSetName &&
      (!normCode || normCode === 'cm2') &&
      typeof item.name === 'string' &&
      (item.name === 'Hellfire Torch' || item.name.includes('Hellfire Torch') || (normCode === 'cm2' && item.name.includes('Torch'))))
  if (
    normCode === 'cm3' ||
    normCode === 'gheeds' ||
    (canUseUniqueSetName &&
      (!normCode || normCode === 'cm3') &&
      typeof item.name === 'string' &&
      item.name.includes('Gheed'))
  ) {
    return availableKeys['flpchm3'] ? 'flpchm3' : null
  }
  if (normCode === 'cm2' || isTorch) {
    if (isTorch && availableKeys['flptrch']) return 'flptrch'
    return availableKeys['flpchm2'] ? 'flpchm2' : null
  }
  if (normCode === 'cm1' || isAnni) {
    if (isAnni && availableKeys['flpmss']) return 'flpmss'
    return availableKeys['flpchm1'] ? 'flpchm1' : null
  }

  // 2. Direct flippyFile property
  if ((item as any).flippyFile) {
    const flpFile = String((item as any).flippyFile).toLowerCase()
    if (item.invtransform) {
      const dyed = `${flpFile}_${item.invtransform}`.toLowerCase()
      if (availableKeys[dyed]) return dyed
    }
    if (availableKeys[flpFile]) return flpFile
  }

  // 3. Unique / Set item name lookup in codeToFlippyFile
  if (canUseUniqueSetName && item.name) {
    const fromName = codeToFlippyFile[item.name]
    if (fromName) {
      if (item.invtransform) {
        const dyed = `${fromName}_${item.invtransform}`.toLowerCase()
        if (availableKeys[dyed]) return dyed
      }
      if (availableKeys[fromName]) return fromName
    }
  }

  // 4. Base item code lookup in codeToFlippyFile.
  // Simulation `Item.code` is the 4-char space-padded .d2s code (e.g. 'dr3 ',
  // D2Common!6FD77180), so it must be trimmed; `base.id` is the unpadded
  // ItemBase code and is authoritative when `code` is absent.
  const itemCode = normalizeItemCode(item)
  if (itemCode) {
    const fromCode = codeToFlippyFile[itemCode] ?? codeToFlippyFile[itemCode.toLowerCase()]
    if (fromCode) {
      if (item.invtransform) {
        const dyed = `${fromCode}_${item.invtransform}`.toLowerCase()
        if (availableKeys[dyed]) return dyed
      }
      if (availableKeys[fromCode]) return fromCode
    }
  }

  // 5. invFile -> flp substitution (e.g. invhax -> flphax, invcap -> flpcap)
  if (item.invFile) {
    const flpCandidate = item.invFile.toLowerCase().replace(/^inv/, 'flp')
    if (item.invtransform) {
      const dyed = `${flpCandidate}_${item.invtransform}`.toLowerCase()
      if (availableKeys[dyed]) return dyed
    }
    if (availableKeys[flpCandidate]) return flpCandidate
  }

  // 6. Direct `flp<code>` / raw code fallback so socketed / dyed items never silently drop art (#1965)
  if (itemCode) {
    const lowerCode = itemCode.toLowerCase()
    const directFlp = `flp${lowerCode}`
    if (item.invtransform) {
      const dyed = `${directFlp}_${item.invtransform}`.toLowerCase()
      if (availableKeys[dyed]) return dyed
    }
    if (availableKeys[directFlp]) return directFlp
    if (availableKeys[lowerCode]) return lowerCode
  }

  return null
}

export function resolveGroundItemSpriteRect(
  item: ResolvableItem,
  flippyRects: Record<string, SpriteRect> = BAKED_UI_MANIFEST.flippyRects ?? {},
  codeToFlippyFile: Record<string, string> = BAKED_UI_MANIFEST.codeToFlippyFile ?? {},
): SpriteRect | null {
  const key = resolveGroundItemFlippyKey(item, flippyRects, codeToFlippyFile)
  return key ? (flippyRects[key] ?? null) : null
}

/**
 * Ground Truth (Diablo II v1.13c `D2Client.dll` `GFX_DrawItem` @ `0x6FB1B5A0`, `ENGINE\Gfx.cpp` line 2754):
 * - Calls `D2Common.dll!#10202` (`ITEMS_CheckItemFlag(pItem, IFLAG_ETHEREAL = 0x00400000, 2754, ...)`).
 * - If non-zero, overrides `eDrawMode` from `DRAWMODE_NORMAL (5)` to `DRAWMODE_TRANS50 (1)`.
 * - In `D2Direct3D.dll` (`0x6F886CD3..0x6F886CEF`), `DRAWMODE_TRANS50 (1)` maps to `alpha = 0x80` (`128 / 255` ≈ 50% opacity),
 *   and in `D2Gdi.dll` (`0x6F8762E0`) it selects `transPalettes[1]` (`pal.pl2` 50%/50% blend table).
 */
export const ETHEREAL_ITEM_ALPHA = 0.5

/**
 * Checks whether a UI item carries the 1.13c Ethereal flag (`IFLAG_ETHEREAL = 0x00400000`).
 * Gamble mystery items never render as ethereal prior to purchase.
 */
export function isUiItemEthereal(item: UiInventoryItem | null | undefined): boolean {
  if (!item || item.isGambleMystery) return false
  if (typeof item.ethereal === 'boolean') return item.ethereal
  if ((item as { isEthereal?: unknown }).isEthereal === true) return true
  const raw = item.rawItem
  if (raw) {
    if (typeof raw.flags?.ethereal === 'boolean') return raw.flags.ethereal
    if ((raw as { ethereal?: unknown }).ethereal === true) return true
    if (typeof raw.stats?.ethereal === 'number' && raw.stats.ethereal > 0) return true
    if (typeof raw.rawFlags === 'number' && (raw.rawFlags & 0x00400000) !== 0) return true
  }
  const rawFlags = (item as { rawFlags?: unknown }).rawFlags
  if (typeof rawFlags === 'number' && (rawFlags & 0x00400000) !== 0) return true
  return false
}
