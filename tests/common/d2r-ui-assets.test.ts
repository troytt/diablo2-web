import { describe, expect, it } from 'vitest'
import { INTENTIONALLY_UNCACHED_PUBLIC_DIRS } from '../../src/common/pack-contract/index.ts'
import {
  DEFAULT_D2R_UI_CONFIG,
  isValidD2rRelativeFile,
  validateD2rUiCatalogIndex,
  validateD2rUiCursorsManifest,
  validateD2rUiSheetsManifest,
} from '../../src/common/ui/d2r-ui-assets.ts'

describe('d2r-ui-assets contracts', () => {
  it('defaults to disabled and registers d2r-ui/ as intentionally uncached', () => {
    expect(DEFAULT_D2R_UI_CONFIG.enabled).toBe(false)
    expect(INTENTIONALLY_UNCACHED_PUBLIC_DIRS).toContain('d2r-ui/')
  })

  it('rejects unsafe relative paths', () => {
    expect(isValidD2rRelativeFile('sheets/ctrlPnl.webp')).toBe(true)
    expect(isValidD2rRelativeFile('../secret.webp')).toBe(false)
    expect(isValidD2rRelativeFile('/abs.webp')).toBe(false)
    expect(isValidD2rRelativeFile('a\\b.webp')).toBe(false)
    expect(isValidD2rRelativeFile('https://x/a.webp')).toBe(false)
  })

  it('validates catalog index, sheets manifest, and rejects mismatched phys/logical scale', () => {
    const idx = validateD2rUiCatalogIndex({
      schema: 1,
      version: '1.0.0',
      generatedAt: '2026-12-18T00:00:00Z',
      itemIconsManifest: 'icons/items-hd.json',
      sheetsManifest: 'sheets/manifest.json',
    })
    expect(idx.sheetsManifest).toBe('sheets/manifest.json')

    const sm = validateD2rUiSheetsManifest({
      schema: 1,
      sheets: {
        ctrlPnl: { file: 'ctrlPnl.webp', group: 'hud', logicalW: 800, logicalH: 104, physW: 1600, physH: 208, scaleX: 2, scaleY: 2 },
      },
    })
    expect(sm.sheets.ctrlPnl?.scaleX).toBe(2)

    expect(() =>
      validateD2rUiSheetsManifest({
        schema: 1,
        sheets: {
          bad: { file: 'bad.webp', group: 'hud', logicalW: 100, logicalH: 100, physW: 300, physH: 200, scaleX: 2, scaleY: 2 },
        },
      }),
    ).toThrow(/phys/)

    const cm = validateD2rUiCursorsManifest({
      schema: 1,
      cursors: {
        ohand: { file: 'ohand.webp', width: 128, height: 128, drawW: 32, drawH: 32, frames: [{ x: 0, y: 0, w: 128, h: 128, hotspotX: 2, hotspotY: 2 }] },
      },
    })
    expect(cm.cursors.ohand?.frames).toHaveLength(1)
  })
})
