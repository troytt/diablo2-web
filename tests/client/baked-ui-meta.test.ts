import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  AUTOMAP_UI_MANIFEST,
  BAKED_UI_MANIFEST,
  hydrateBakedUiManifest,
  isBakedUiManifestHydrated,
  type BakedUiMetaPayload,
} from '../../src/common/items/baked-ui-meta.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PAYLOAD_PATH = resolve(__dirname, '../../src/common/items/baked-ui-meta.json')

describe('baked-ui-meta hydration', () => {
  it('populates AUTOMAP_UI_MANIFEST and BAKED_UI_MANIFEST in-place and links automapAtlases', () => {
    const payload = JSON.parse(readFileSync(PAYLOAD_PATH, 'utf8')) as BakedUiMetaPayload
    const automapRef = AUTOMAP_UI_MANIFEST
    const manifestRef = BAKED_UI_MANIFEST

    const sentinelPayload: BakedUiMetaPayload = {
      automap: {
        atlases: {
          ...payload.automap.atlases,
          MaxiMap: {
            ...payload.automap.atlases.MaxiMap,
            frameCount: 12345,
          },
        },
      },
      manifest: {
        ...payload.manifest,
        version: 'test-sentinel',
        atlasWidth: 4096,
      },
    }

    try {
      hydrateBakedUiManifest(sentinelPayload)
      expect(isBakedUiManifestHydrated()).toBe(true)
      expect(AUTOMAP_UI_MANIFEST).toBe(automapRef)
      expect(BAKED_UI_MANIFEST).toBe(manifestRef)
      expect(manifestRef.version).toBe('test-sentinel')
      expect(manifestRef.atlasWidth).toBe(4096)
      expect(automapRef.atlases.MaxiMap.frameCount).toBe(12345)
      expect(manifestRef.automapAtlases).toBe(automapRef.atlases)
    } finally {
      hydrateBakedUiManifest(payload)
    }

    expect(isBakedUiManifestHydrated()).toBe(true)
    expect(AUTOMAP_UI_MANIFEST).toBe(automapRef)
    expect(BAKED_UI_MANIFEST).toBe(manifestRef)
    expect(manifestRef.version).toBe('1.13c')
    expect(Object.keys(manifestRef.itemRects).length).toBeGreaterThan(100)
    expect(Object.keys(manifestRef.codeToInvFile).length).toBeGreaterThan(100)
    expect(automapRef.atlases.MaxiMap.frameCount).toBe(payload.automap.atlases.MaxiMap.frameCount)
    expect(manifestRef.automapAtlases).toBe(automapRef.atlases)
  })
})
