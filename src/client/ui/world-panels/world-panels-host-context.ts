/**
 * Pure type-only host context extending `WorldPanelsContext` for extracted
 * `WorldPanelsHud` helpers (`world-panels-assets.ts`, `world-panels-init.ts`).
 *
 * Leaf module: never imports `../world-panels.ts` and emits zero runtime code.
 */

import type { WorldPanelsContext } from '../world-panels-context.ts'

export type WorldPanelCachedImageKey =
  | 'cachedQuestsAtlasImg'
  | 'cachedBoxPiecesImg'
  | 'cachedTextSlidImg'
  | 'cachedMiniConvertImg'
  | 'cachedWaypointIconsImg'
  | 'cachedItemsAtlasImg'
  | 'cachedQuestTabsImg'
  | 'cachedQuestTabsClassicImg'
  | 'cachedQuestSocketsImg'
  | 'cachedQuestLastImg'
  | 'cachedScroinBgImg'
  | 'cachedScroinRunesImg'
  | 'cachedScroinGlowImg'
  | 'cachedHoradricBgImg'
  | 'cachedUpgradeBgImg'
  | 'cachedInvpsImg'
  | 'cachedRecipeScrollBgImg'
  | 'cachedWaypointTabsImg'
  | 'cachedWaypointTabsClassicImg'
  | 'cachedMercBgImg'
  | 'cachedInvArmorImg'
  | 'cachedInvHelmGloveImg'
  | 'cachedInvWeaponsImg'
  | 'cachedBuySellBtnImg'
  | 'cachedTradeBgImg'
  | 'cachedGoldCoinBtnImg'
  | 'cachedPartyBgImg'
  | 'cachedPartyButtonsImg'
  | 'cachedPartyBoxesImg'
  | 'cachedPartyBarImg'

export interface WorldPanelsHostContext extends WorldPanelsContext {
  /** @internal */
  _npcGossipSeedKey: string | null
  cachedQuestsAtlasImg: HTMLImageElement | null
  cachedBoxPiecesImg: HTMLImageElement | null
  cachedTextSlidImg: HTMLImageElement | null
  cachedMiniConvertImg: HTMLImageElement | null
  cachedWaypointIconsImg: HTMLImageElement | null
  cachedItemsAtlasImg: HTMLImageElement | null
  cachedQuestTabsImg: HTMLImageElement | null
  cachedQuestTabsClassicImg: HTMLImageElement | null
  cachedQuestSocketsImg: HTMLImageElement | null
  cachedQuestLastImg: HTMLImageElement | null
  cachedScroinBgImg: HTMLImageElement | null
  cachedScroinRunesImg: HTMLImageElement | null
  cachedScroinGlowImg: HTMLImageElement | null
  cachedHoradricBgImg: HTMLImageElement | null
  cachedUpgradeBgImg: HTMLImageElement | null
  cachedInvpsImg: HTMLImageElement | null
  cachedRecipeScrollBgImg: HTMLImageElement | null
  cachedWaypointTabsImg: HTMLImageElement | null
  cachedWaypointTabsClassicImg: HTMLImageElement | null
  cachedMercBgImg: HTMLImageElement | null
  cachedInvArmorImg: HTMLImageElement | null
  cachedInvHelmGloveImg: HTMLImageElement | null
  cachedInvWeaponsImg: HTMLImageElement | null
  cachedBuySellBtnImg: HTMLImageElement | null
  cachedTradeBgImg: HTMLImageElement | null
  cachedGoldCoinBtnImg: HTMLImageElement | null
  cachedPartyBgImg: HTMLImageElement | null
  cachedPartyButtonsImg: HTMLImageElement | null
  cachedPartyBoxesImg: HTMLImageElement | null
  cachedPartyBarImg: HTMLImageElement | null
  createOrLoadUiImage(manifestUrl: string | undefined, keyName: string): HTMLImageElement
  prepareRecipeScrollText(text?: string, color?: number): boolean
}
