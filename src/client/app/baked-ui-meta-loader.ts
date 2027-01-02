/**
 * Browser loader for the externalized baked UI metadata JSON asset.
 * Deduplicates concurrent calls and populates `BAKED_UI_MANIFEST` and
 * `AUTOMAP_UI_MANIFEST` in-place via `hydrateBakedUiManifest()`.
 */

import bakedUiMetaUrl from '../../common/items/baked-ui-meta.json?url'
import {
  hydrateBakedUiManifest,
  isBakedUiManifestHydrated,
  type BakedUiMetaPayload,
} from '../../common/items/baked-ui-meta.ts'

let loadPromise: Promise<void> | null = null

export function ensureBakedUiManifestLoaded(): Promise<void> {
  if (isBakedUiManifestHydrated()) return Promise.resolve()
  if (loadPromise !== null) return loadPromise
  loadPromise = (async (): Promise<void> => {
    const res = await fetch(bakedUiMetaUrl)
    if (!res.ok) {
      throw new Error(
        `Failed to load baked UI metadata (${String(res.status)} ${res.statusText})`,
      )
    }
    const payload = (await res.json()) as BakedUiMetaPayload
    hydrateBakedUiManifest(payload)
  })().catch((err: unknown) => {
    loadPromise = null
    throw err
  })
  return loadPromise
}
