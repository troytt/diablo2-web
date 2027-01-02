import { AUTOMAP_UI_MANIFEST, type AutomapSpriteAtlasMeta, type AutomapSpriteKey } from '../../../common/items/baked-ui-meta.ts'
import type { AtlasHandle, SpriteRenderer } from '../../render/renderer.ts'
import type { MinimapContext } from './minimap-context.ts'
import { getGlobalD2rUiAssetsService } from '../d2r-ui-service.ts'
import { reportMissingArt } from '../../config/missing-art.ts'

/**
 * Loads baked automap PNG sprite sheets (`AUTOMAP_UI_MANIFEST`) into the `SpriteRenderer`.
 * Per `D2Client.dll 0x6FB0FB50` (`LoadDC6Sprites`), slot 3 (`ExTnMap`/`ExTnMapS`) is gated on `expansion`.
 */
export async function loadMinimapAtlases(
  mm: MinimapContext,
  renderer: SpriteRenderer,
  baseUrl = '',
  expansion: boolean = mm.expansion,
): Promise<number> {
  mm.expansion = expansion
  const entries = (
    Object.entries(AUTOMAP_UI_MANIFEST.atlases) as [
      AutomapSpriteKey,
      AutomapSpriteAtlasMeta,
    ][]
  ).filter(([sheetName]) => expansion || (sheetName !== 'ExTnMap' && sheetName !== 'ExTnMapS'))
  let loadedCount = 0

  await Promise.all(
    entries.map(async ([sheetName, meta]) => {
      const url =
        baseUrl && (!meta.image.startsWith('/') || baseUrl.startsWith('http') || baseUrl.startsWith('/'))
          ? `${baseUrl.replace(/\/+$/, '')}/${meta.image.replace(/^\/+/, '')}`
          : meta.image
      try {
        const res = await fetch(url)
        if (!res.ok) {
          const err = new Error(
            `Failed to load automap atlas ${sheetName} from ${url}: status ${res.status}`,
          )
          reportMissingArt('automap', sheetName, err.message)
          throw err
        }
        const blob = await res.blob()
        const bitmap = await createImageBitmap(blob, {
          premultiplyAlpha: 'none',
          colorSpaceConversion: 'none',
        })
        const handle = renderer.addAtlas(bitmap, meta.atlasWidth, meta.atlasHeight)
        bitmap.close()
        mm.atlases.set(sheetName, handle)
        loadedCount += 1
      } catch (err) {
        reportMissingArt('automap', sheetName, String(err))
        throw err
      }
    }),
  )

  return loadedCount
}

function releaseD2rAtlases(mm: MinimapContext): void {
  if (mm.d2rAtlases.size === 0) return
  const r = mm.d2rAtlasRenderer
  for (const entry of mm.d2rAtlases.values()) {
    try {
      r?.deleteAtlas(entry.raw)
    } catch {
      // Ignore renderer already disposed during teardown.
    }
  }
  mm.d2rAtlases.clear()
  mm.d2rAtlasPending.clear()
  mm.d2rAtlasRenderer = null
}

export function resolveAtlasHandle(
  mm: MinimapContext,
  renderer: SpriteRenderer,
  sheetName: AutomapSpriteKey,
  meta: AutomapSpriteAtlasMeta | undefined,
): AtlasHandle | null {
  const d2rUi = getGlobalD2rUiAssetsService()
  if (!d2rUi.isAutomapActive()) {
    releaseD2rAtlases(mm)
    return mm.atlases.get(sheetName) ?? null
  }
  if (mm.d2rAtlasRenderer !== null && mm.d2rAtlasRenderer !== renderer) {
    releaseD2rAtlases(mm)
  }
  const resolved = d2rUi.resolveAutomapAtlas(sheetName)
  if (resolved !== null && meta !== undefined) {
    const cached = mm.d2rAtlases.get(sheetName)
    if (cached && cached.source === resolved.source) {
      return cached.logical
    }
    const src = resolved.source
    if (!mm.d2rAtlasPending.has(sheetName) && typeof renderer.addAtlas === 'function') {
      mm.d2rAtlasPending.add(sheetName)
      mm.d2rAtlasRenderer = renderer
      const entry = resolved.entry
      const upload = async (): Promise<void> => {
        let bmp: ImageBitmap | null = null
        try {
          if (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap) {
            bmp = src
          } else if (typeof createImageBitmap === 'function') {
            bmp = await createImageBitmap(src as ImageBitmapSource, {
              premultiplyAlpha: 'none',
              colorSpaceConversion: 'none',
            })
          }
          if (!bmp || !d2rUi.isAutomapActive() || mm.d2rAtlasRenderer !== renderer) return
          const raw = renderer.addAtlas(bmp, entry.physW, entry.physH, { dedicated: true })
          const prev = mm.d2rAtlases.get(sheetName)
          if (prev) renderer.deleteAtlas(prev.raw)
          mm.d2rAtlases.set(sheetName, {
            raw,
            logical: {
              texture: raw.texture,
              width: meta.atlasWidth,
              height: meta.atlasHeight,
              offsetX: 0,
              offsetY: 0,
              invPageW: 1 / meta.atlasWidth,
              invPageH: 1 / meta.atlasHeight,
              backing: raw.backing,
              linearFiltered: raw.linearFiltered,
            },
            source: src,
          })
        } catch {
          // Fall back cleanly to vanilla 1.13c automap atlas on decode/upload failure.
        } finally {
          if (bmp && bmp !== src) bmp.close()
          mm.d2rAtlasPending.delete(sheetName)
        }
      }
      void upload()
    }
  }
  return mm.atlases.get(sheetName) ?? null
}
