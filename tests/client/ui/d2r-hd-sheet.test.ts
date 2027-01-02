import { describe, expect, it, vi } from 'vitest'
import { registerD2rHdSheet, withD2rHdSheetDrawImage } from '../../../src/client/ui/d2r-hd-sheet.ts'

describe('d2r-hd-sheet drawImage bridge', () => {
  it('scales 3-arg, 5-arg, and 9-arg drawImage calls for registered 2x sheets and preserves vanilla sprites', () => {
    const drawSpy = vi.fn()
    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      drawImage: drawSpy,
    } as unknown as CanvasRenderingContext2D

    const hdImg = { tag: 'hd' } as unknown as HTMLImageElement
    const vanillaImg = { tag: 'vanilla' } as unknown as HTMLImageElement
    registerD2rHdSheet(hdImg, { scaleX: 2, scaleY: 2, logicalW: 100, logicalH: 50, physW: 200, physH: 100 })

    // Disabled -> zero wrapping
    withD2rHdSheetDrawImage(ctx, false, () => {
      ctx.drawImage(hdImg, 10, 20)
    })
    expect(drawSpy).toHaveBeenLastCalledWith(hdImg, 10, 20)

    // Enabled -> HD scaled, smoothing restored, vanilla untouched
    withD2rHdSheetDrawImage(ctx, true, () => {
      ctx.drawImage(hdImg, 10, 20)
      expect(ctx.imageSmoothingEnabled).toBe(false)
      ctx.drawImage(hdImg, 5, 6, 80, 40)
      ctx.drawImage(hdImg, 16, 0, 16, 20, 100, 200, 16, 20)
      ctx.drawImage(vanillaImg, 3, 4)
    })
    expect(drawSpy).toHaveBeenNthCalledWith(2, hdImg, 0, 0, 200, 100, 10, 20, 100, 50)
    expect(drawSpy).toHaveBeenNthCalledWith(3, hdImg, 0, 0, 200, 100, 5, 6, 80, 40)
    expect(drawSpy).toHaveBeenNthCalledWith(4, hdImg, 32, 0, 32, 40, 100, 200, 16, 20)
    expect(drawSpy).toHaveBeenNthCalledWith(5, vanillaImg, 3, 4)
    expect(ctx.drawImage).toBe(drawSpy)
  })
})
