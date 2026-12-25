/**
 * Centralized HUD/UI image resolver delegating to `D2rUiAssetsService` when enabled
 * (`src/client/ui/d2r-ui-image-resolver.ts`).
 */

import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from './d2r-ui-service.ts'

export function resolveHudImage(
  images: ReadonlyMap<string, HTMLImageElement>,
  key: string,
  service?: D2rUiAssetsService | null,
): HTMLImageElement | undefined {
  const svc = service === undefined ? getGlobalD2rUiAssetsService() : service
  if (svc !== null && svc.isActive()) {
    const normKey = key === 'textslid' ? 'textSlid' : key === 'loadingDoorLocal' ? 'loadingDoor' : key
    if (normKey === 'questsAtlas') {
      const hd = svc.resolveAtlasImage('quests')
      if (hd !== null) return hd
    } else if (normKey === 'portraitsAtlas') {
      const hd = svc.resolveAtlasImage('portraits')
      if (hd !== null) return hd
    } else if (normKey !== 'itemsAtlas' && normKey !== 'levelEntryTitles') {
      const hd = svc.resolveUiSheet(normKey)
      if (hd !== null) return hd
    }
  }
  return images.get(key)
}

export function createResolvedHudImagesMap(
  images: ReadonlyMap<string, HTMLImageElement>,
  service?: D2rUiAssetsService | null,
): ReadonlyMap<string, HTMLImageElement> {
  const svc = service === undefined ? getGlobalD2rUiAssetsService() : service
  if (svc === null || !svc.isActive()) return images
  return {
    get: (key: string) => resolveHudImage(images, key, svc),
    has: (key: string) => images.has(key),
    get size() {
      return images.size
    },
    entries: () => images.entries(),
    keys: () => images.keys(),
    values: () => images.values(),
    forEach: (cb, thisArg) => {
      images.forEach((_v, k) => {
        cb.call(thisArg, resolveHudImage(images, k, svc)!, k, images)
      })
    },
    [Symbol.iterator]: () => images[Symbol.iterator](),
  }
}
