/**
 * `HudManager` item upgrade-verdict caching and ground-item badge / loot-filter helpers.
 */

import { onlineItemDataToUiInventoryItem } from '../../../common/items/item-bridge.ts'
import { upgradeVerdict, type UpgradeVerdict } from '../../../common/items/item-comparison.ts'
import type { ItemData } from '../../../netproto/index.ts'
import { groundItemBadges, isLootHidden } from '../ground-item-info.ts'
import {
  canPlayerUseUiItem,
  isUiItemUnidentified,
  type UiInventoryItem,
} from '../inventory.ts'
import { badgesWidth, type ItemBadge } from '../item-badges.ts'
import type { HudHostContext } from './hud-host-context.ts'

export function computeHudUpgradeVerdictFor(host: HudHostContext, item: UiInventoryItem): UpgradeVerdict | null {
  if (!host.upgradeHints) return null
  const context = host.inventory.playerContext
  const build = host.resolveBuild?.()
  const equipped = host.inventory.equipped
  let equipKey = ''
  for (const slot in equipped) {
    const entry = equipped[slot as keyof typeof equipped]
    equipKey += typeof entry === 'object' && entry !== null ? `${entry.id},` : '-,'
  }
  let buildKey = ''
  if (build) {
    buildKey = `${build.classIndex}:`
    if (build.skillPoints) {
      for (const [sid, pts] of build.skillPoints) {
        buildKey += `${sid}=${pts};`
      }
    }
  }
  const key = `${equipKey}|${host.inventory.playerContextSeq}:${context.level},${context.str},${context.dex},${context.classCode ?? ''},${context.gameDifficulty ?? ''}|${buildKey}`
  if (key !== host.upgradeMarkersKey) {
    host.upgradeVerdicts.clear()
    host.upgradeMarkersKey = key
  }
  if (!host.upgradeVerdicts.has(item)) {
    const unidentified = isUiItemUnidentified(item)
    const requirementsView = unidentified ? { ...item, identified: true, isGambleMystery: false, rawItem: undefined } : item
    host.upgradeVerdicts.set(item, upgradeVerdict(item, equipped, { canUse: canPlayerUseUiItem(requirementsView, context), unidentified, ...(build ? { build } : {}) }))
  }
  return host.upgradeVerdicts.get(item) ?? null
}

export function resolveHudGroundUiItem(host: HudHostContext, data: ItemData): UiInventoryItem {
  return host.groundUiItems.get(data) ?? host.groundUiItems.set(data, onlineItemDataToUiInventoryItem(data)).get(data)!
}

export function resolveHudGroundLabelBadges(host: HudHostContext, unitId: number): readonly ItemBadge[] {
  const data = host.resolveGroundItem?.(unitId)
  if (!data) return []
  const labelDetails = Boolean(host.itemInfo?.labelDetails)
  const upgradeHints = host.upgradeHints
  const verdict = upgradeHints ? host.upgradeVerdictFor(host.groundUiItem(data)) : null
  const markersKey = upgradeHints ? host.upgradeMarkersKey : ''
  const cached = host.groundLabelBadgeCache.get(data)
  if (
    cached !== undefined &&
    cached.markersKey === markersKey &&
    cached.upgradeHints === upgradeHints &&
    cached.labelDetails === labelDetails
  ) {
    return cached.badges
  }
  const details = labelDetails ? groundItemBadges(data) : []
  const badges: readonly ItemBadge[] = verdict
    ? details.length > 0
      ? [{ kind: 'upgrade', verdict }, ...details]
      : [{ kind: 'upgrade', verdict }]
    : details
  host.groundLabelBadgeCache.set(data, { markersKey, upgradeHints, labelDetails, badges })
  return badges
}

export function computeHudGroundLabelBadgesWidth(host: HudHostContext, unitId: number): number {
  return badgesWidth(host.groundLabelBadges(unitId), host.font)
}

export function shouldHideHudGroundItem(host: HudHostContext, unitId: number): boolean {
  const filter = host.itemInfo?.lootFilter ?? 'off'
  const data = filter === 'off' ? undefined : host.resolveGroundItem?.(unitId)
  return data !== undefined && isLootHidden(data, host.groundUiItem(data).allowedSlots.length > 0, filter)
}
