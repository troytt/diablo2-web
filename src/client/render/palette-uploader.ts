/**
 * Hardware 256-color palette and incremental per-unit colormap row upload helpers
 * for {@link SpriteRenderer}.
 */
import type { Pl2, Pl2Transform } from '../../common/formats/pl2.ts'
import {
  DEFAULT_CHAMPION_TRANSFORM_113C,
  DEFAULT_COLD_TRANSFORM_113C,
  DEFAULT_INV_COLOR_VARIATIONS_113C,
  DEFAULT_POISON_TRANSFORM_113C,
  DEFAULT_UNIQUE_TRANSFORM_113C,
  PACKED_PALETTE_BIN_BYTES,
  decodePaletteBin,
  decodePl2,
  pl2ExpectedSize,
  synthesizeBrightenShift113c,
  synthesizeRedOnlyShift113c,
} from '../../common/formats/pl2.ts'
import { GAMMA_NEUTRAL_113C, buildFogGammaRamp113c } from '../../common/gfx/gamma-contrast-113c.ts'
import { PALETTE_ROW_STRIDE, extraColormapTables } from './colormap-rows.ts'
import type { PaletteTransformInput, SpriteRendererContext } from './renderer-context.ts'
import { PALETTE_ROWS, RendererError, initTextureParams } from './renderer-shaders.ts'

/** Upload newly registered per-unit colormap rows incrementally into the pre-allocated palette texture. */
export function reuploadPaletteForColormaps(ctx: SpriteRendererContext): void {
  if (ctx.disposed || ctx.lastPaletteRgb === null) return
  const gl = ctx.gl
  const extraTables = extraColormapTables()
  if (
    ctx.cachedBaseRgb !== null &&
    ctx.paletteStorageAllocated &&
    typeof gl.texSubImage2D === 'function' &&
    PALETTE_ROWS + extraTables.length <= ctx.paletteRowsAllocated
  ) {
    if (extraTables.length <= ctx.uploadedExtraColormapCount) return
    const baseRgb = ctx.cachedBaseRgb
    const ramp = ctx.cachedGammaRamp
    const scratch = ctx.paletteRowScratch
    scratch[0] = 0
    scratch[1] = 0
    scratch[2] = 0
    scratch[3] = 0
    ctx.bindTextureUnit(ctx.paletteUnit, ctx.paletteTexture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    for (let extra = ctx.uploadedExtraColormapCount; extra < extraTables.length; extra += 1) {
      const table = extraTables[extra]!
      for (let i = 1; i < 256; i += 1) {
        const targetIdx = (table[i] ?? i) * 3
        const dst = i * 4
        let r = baseRgb[targetIdx] ?? 0
        let g = baseRgb[targetIdx + 1] ?? 0
        let b = baseRgb[targetIdx + 2] ?? 0
        if (ramp !== null) {
          r = ramp[r] ?? 0
          g = ramp[g] ?? 0
          b = ramp[b] ?? 0
        }
        scratch[dst] = r
        scratch[dst + 1] = g
        scratch[dst + 2] = b
        scratch[dst + 3] = 255
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        PALETTE_ROWS + extra,
        256,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        scratch,
      )
    }
    ctx.uploadedExtraColormapCount = extraTables.length
    return
  }
  uploadPaletteInternal(ctx, ctx.lastPaletteRgb, ctx.lastPaletteTransforms, PALETTE_ROWS)
}

export function uploadPaletteInternal(
  ctx: SpriteRendererContext,
  rgb: Uint8Array,
  transforms: PaletteTransformInput | undefined,
  rowCount: number,
): void {
  if (ctx.disposed) return
  ctx.flush()
  const gl = ctx.gl

  let baseRgb = rgb
  let preResolvedRows: readonly Uint8Array[] | null = null
  const variationTables: Pl2Transform[] = [...DEFAULT_INV_COLOR_VARIATIONS_113C]

  if (rgb.byteLength >= pl2ExpectedSize()) {
    try {
      const pl2 = decodePl2(rgb)
      baseRgb = pl2.rgb
      variationTables[0] = pl2.hueVariations[107] ?? pl2.blueTones
      variationTables[1] = pl2.hueVariations[103] ?? pl2.greenTones
      variationTables[2] = DEFAULT_UNIQUE_TRANSFORM_113C
      variationTables[3] = DEFAULT_CHAMPION_TRANSFORM_113C
    } catch {
      // Fall back to treating as raw RGB
    }
  } else if (rgb.byteLength >= 768) {
    try {
      const decoded = decodePaletteBin(rgb)
      baseRgb = decoded.rgb
      if (rgb.byteLength >= PACKED_PALETTE_BIN_BYTES && !transforms) {
        preResolvedRows = decoded.rows
      }
      for (let idx = 0; idx < decoded.variations.length && idx < variationTables.length; idx += 1) {
        variationTables[idx] = decoded.variations[idx]!
      }
    } catch {
      // Fall back to treating as raw RGB
    }
  }

  if (transforms) {
    if (Array.isArray(transforms)) {
      for (let idx = 0; idx < transforms.length && idx < variationTables.length; idx += 1) {
        const table = transforms[idx]
        if (table) variationTables[idx] = table
      }
    } else if ('blueTones' in transforms && 'greenTones' in transforms) {
      const pl2 = transforms as Pl2
      variationTables[0] = pl2.hueVariations?.[107] ?? pl2.blueTones ?? DEFAULT_COLD_TRANSFORM_113C
      variationTables[1] = pl2.hueVariations?.[103] ?? pl2.greenTones ?? DEFAULT_POISON_TRANSFORM_113C
      variationTables[2] = DEFAULT_UNIQUE_TRANSFORM_113C
      variationTables[3] = DEFAULT_CHAMPION_TRANSFORM_113C
    } else {
      const tObj = transforms as {
        cold?: Pl2Transform
        poison?: Pl2Transform
        unique?: Pl2Transform
        champion?: Pl2Transform
        hueVariations?: readonly Pl2Transform[]
      }
      // D2Win.dll #10164 (0x6F8EEE50): States.txt cold=108 -> hueVariations[107], poison=104 -> hueVariations[103].
      if (tObj.cold ?? tObj.hueVariations?.[107]) {
        variationTables[0] = (tObj.cold ?? tObj.hueVariations?.[107])!
      }
      if (tObj.poison ?? tObj.hueVariations?.[103]) {
        variationTables[1] = (tObj.poison ?? tObj.hueVariations?.[103])!
      }
      if (tObj.unique) {
        variationTables[2] = tObj.unique
      }
      if (tObj.champion) {
        variationTables[3] = tObj.champion
      }
      if (tObj.hueVariations && tObj.hueVariations.length <= variationTables.length) {
        for (let idx = 4; idx < variationTables.length && idx < tObj.hueVariations.length; idx += 1) {
          const table = tObj.hueVariations[idx]
          if (table) variationTables[idx] = table
        }
      }
    }
  }

  if (baseRgb.byteLength >= 768) {
    ctx.brightenShift170 = synthesizeBrightenShift113c(baseRgb)
    ctx.redOnlyShift = synthesizeRedOnlyShift113c(baseRgb)
  }

  const fixedRows = Math.max(1, Math.min(PALETTE_ROWS, rowCount))
  const extraTables = fixedRows === PALETTE_ROWS ? extraColormapTables() : []
  const totalRows = fixedRows + extraTables.length
  const rgba = new Uint8Array(256 * totalRows * 4)
  if (preResolvedRows) {
    for (let row = 0; row < fixedRows; row += 1) {
      const rowRgb = preResolvedRows[row] ?? baseRgb
      for (let i = 1; i < 256; i += 1) {
        const dst = (256 * row + i) * 4
        rgba[dst] = rowRgb[i * 3] ?? 0
        rgba[dst + 1] = rowRgb[i * 3 + 1] ?? 0
        rgba[dst + 2] = rowRgb[i * 3 + 2] ?? 0
        rgba[dst + 3] = 255
      }
    }
  } else {
    for (let i = 1; i < 256; i += 1) {
      const r = baseRgb[i * 3] ?? 0
      const g = baseRgb[i * 3 + 1] ?? 0
      const b = baseRgb[i * 3 + 2] ?? 0

      // Row 0: Normal Act Palette
      const r0 = i * 4
      rgba[r0] = r
      rgba[r0 + 1] = g
      rgba[r0 + 2] = b
      rgba[r0 + 3] = 255

      // Rows 1..totalRows-1: Authentic 1.13c index-to-index remap tables
      for (let row = 1; row < fixedRows; row += 1) {
        const table = variationTables[row - 1] ?? DEFAULT_INV_COLOR_VARIATIONS_113C[row - 1]!
        const targetIdx = (table[i] ?? i) * 3
        const dst = (256 * row + i) * 4
        rgba[dst] = baseRgb[targetIdx] ?? 0
        rgba[dst + 1] = baseRgb[targetIdx + 1] ?? 0
        rgba[dst + 2] = baseRgb[targetIdx + 2] ?? 0
        rgba[dst + 3] = 255
      }
    }
  }

  // Per-unit colormap rows (#1516): index remap through the act palette, index 0 stays transparent.
  for (let extra = 0; extra < extraTables.length; extra += 1) {
    const table = extraTables[extra]!
    const row = fixedRows + extra
    for (let i = 1; i < 256; i += 1) {
      const targetIdx = (table[i] ?? i) * 3
      const dst = (256 * row + i) * 4
      rgba[dst] = baseRgb[targetIdx] ?? 0
      rgba[dst + 1] = baseRgb[targetIdx + 1] ?? 0
      rgba[dst + 2] = baseRgb[targetIdx + 2] ?? 0
      rgba[dst + 3] = 255
    }
  }

  let gammaRamp: Uint8Array | null = null
  if (ctx.gamma113c !== null && ctx.gamma113c !== GAMMA_NEUTRAL_113C) {
    gammaRamp = buildFogGammaRamp113c(ctx.gamma113c, ctx.contrast113c, 256, 255)
    for (let row = 0; row < totalRows; row += 1) {
      for (let i = 1; i < 256; i += 1) {
        const dst = (256 * row + i) * 4
        rgba[dst] = gammaRamp[rgba[dst] ?? 0] ?? 0
        rgba[dst + 1] = gammaRamp[rgba[dst + 1] ?? 0] ?? 0
        rgba[dst + 2] = gammaRamp[rgba[dst + 2] ?? 0] ?? 0
      }
    }
  }

  if (fixedRows === PALETTE_ROWS) {
    ctx.cachedBaseRgb = baseRgb
    ctx.cachedGammaRamp = gammaRamp
    ctx.uploadedExtraColormapCount = extraTables.length
  } else {
    ctx.cachedBaseRgb = null
    ctx.cachedGammaRamp = null
    ctx.uploadedExtraColormapCount = 0
  }

  if (typeof gl.texStorage2D === 'function' && typeof gl.texSubImage2D === 'function') {
    if (ctx.paletteStorageAllocated && totalRows > ctx.paletteRowsAllocated) {
      const contextLost = typeof gl.isContextLost === 'function' ? gl.isContextLost() : false
      ctx.clearBoundTexture(ctx.paletteTexture)
      if (!contextLost) {
        gl.deleteTexture(ctx.paletteTexture)
      }
      ctx.allocatedTextures.delete(ctx.paletteTexture)
      const newTex = gl.createTexture()
      if (newTex === null) throw new RendererError('palette texture allocation failed')
      ctx.paletteTexture = newTex
      ctx.allocatedTextures.add(newTex)
      initTextureParams(gl, newTex)
      ctx.boundTextures[ctx.activeTextureUnit] = newTex
      ctx.paletteStorageAllocated = false
    }
    ctx.bindTextureOnCurrentUnit(ctx.paletteTexture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    if (!ctx.paletteStorageAllocated) {
      const allocRows = Math.max(PALETTE_ROW_STRIDE, totalRows)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, allocRows)
      ctx.paletteStorageAllocated = true
      ctx.paletteRowsAllocated = allocRows
    }
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      256,
      totalRows,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    )
  } else {
    ctx.bindTextureOnCurrentUnit(ctx.paletteTexture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      256,
      totalRows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba,
    )
    ctx.paletteStorageAllocated = false
    ctx.paletteRowsAllocated = totalRows
  }
}
