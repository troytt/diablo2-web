/**
 * Unit & integration tests for Unified 4x HD Item Icon Renderer (`src/client/ui/item-icon-renderer.ts`),
 * `resolveItemSpriteKey` (`src/client/ui/inventory.ts`), and UI draw sites #1–#5.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  InventoryPanel,
  drawItemSocketOverlay,
  resolveItemSpriteKey,
  resolveItemSpriteRect,
  type UiInventoryItem,
} from '../../../src/client/ui/inventory.ts'
import { drawResolvedItemIcon } from '../../../src/client/ui/item-icon-renderer.ts'
import { BeltHud, getBeltSlotBox, itemToBeltPotion } from '../../../src/client/ui/belt.ts'
import { TouchControlsHud, computeCompactD2rHudMetrics } from '../../../src/client/ui/touch-controls.ts'
import { WorldPanelsHud } from '../../../src/client/ui/world-panels.ts'
import { drawLeftDockPanelImpl, drawUseItemPanelImpl } from '../../../src/client/ui/panels/left-dock-renderer.ts'
import { BAKED_UI_MANIFEST } from '../../../src/common/items/baked-ui-meta.ts'
import { getTownNpcDescriptorByHcIdx } from '../../../src/common/units/npc-table.ts'
import { getGlobalD2rUiAssetsService, type D2rUiAssetsService, type ResolvedD2rHdIcon } from '../../../src/client/ui/d2r-ui-service.ts'
import { clearMissingArtEntries, getMissingArtEntries } from '../../../src/client/scene/world-renderer.ts'

type LeftDockAssets = Parameters<typeof drawLeftDockPanelImpl>[2]

function makeLeftDockAssets(overrides: Partial<LeftDockAssets> = {}): LeftDockAssets {
  return {
    borderLeftImg: null,
    questBgImg: null,
    waypointBgImg: null,
    stashBgImg: null,
    cubeBgImg: null,
    vendorBgImg: null,
    buySellBtnImg: null,
    ...overrides,
  }
}

interface DrawCallRecord {
  readonly source: unknown
  readonly sx: number
  readonly sy: number
  readonly sw: number
  readonly sh: number
  readonly dx: number
  readonly dy: number
  readonly dw: number
  readonly dh: number
  readonly alpha: number
  readonly imageSmoothingEnabled: boolean
  readonly imageSmoothingQuality: string
}

function createMockCanvasContext(options?: {
  initialSmooth?: boolean
  initialQuality?: ImageSmoothingQuality
  throwOnDraw?: boolean
}): {
  readonly ctx: CanvasRenderingContext2D
  readonly draws: DrawCallRecord[]
  readonly state: {
    globalAlpha: number
    imageSmoothingEnabled: boolean
    imageSmoothingQuality: ImageSmoothingQuality
  }
} {
  const draws: DrawCallRecord[] = []
  const alphaStack: number[] = []
  const state = {
    globalAlpha: 1,
    imageSmoothingEnabled: options?.initialSmooth ?? false,
    imageSmoothingQuality: options?.initialQuality ?? 'low',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
  }

  const ctx = {
    get globalAlpha() {
      return state.globalAlpha
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v
    },
    get imageSmoothingEnabled() {
      return state.imageSmoothingEnabled
    },
    set imageSmoothingEnabled(v: boolean) {
      state.imageSmoothingEnabled = v
    },
    get imageSmoothingQuality() {
      return state.imageSmoothingQuality
    },
    set imageSmoothingQuality(v: ImageSmoothingQuality) {
      state.imageSmoothingQuality = v
    },
    get fillStyle() {
      return state.fillStyle
    },
    set fillStyle(v: string) {
      state.fillStyle = v
    },
    get strokeStyle() {
      return state.strokeStyle
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v
    },
    get lineWidth() {
      return state.lineWidth
    },
    set lineWidth(v: number) {
      state.lineWidth = v
    },
    save: vi.fn(() => {
      alphaStack.push(state.globalAlpha)
    }),
    restore: vi.fn(() => {
      if (alphaStack.length > 0) {
        state.globalAlpha = alphaStack.pop()!
      }
    }),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    measureText: vi.fn((t: string) => ({ width: t.length * 8 })),
    drawImage: vi.fn(
      (
        source: unknown,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        dx: number,
        dy: number,
        dw: number,
        dh: number,
      ) => {
        if (options?.throwOnDraw) {
          throw new Error('simulated drawImage failure')
        }
        draws.push({
          source,
          sx,
          sy,
          sw,
          sh,
          dx,
          dy,
          dw,
          dh,
          alpha: state.globalAlpha,
          imageSmoothingEnabled: state.imageSmoothingEnabled,
          imageSmoothingQuality: state.imageSmoothingQuality,
        })
      },
    ),
  } as unknown as CanvasRenderingContext2D

  return { ctx, draws, state }
}

function makeUiItem(overrides: Partial<UiInventoryItem> = {}): UiInventoryItem {
  return {
    id: overrides.id ?? 'test-item-1',
    code: overrides.code ?? 'cap',
    invFile: overrides.invFile ?? 'invcap',
    name: overrides.name ?? 'Cap',
    nameZh: overrides.nameZh ?? '帽',
    baseNameZh: overrides.baseNameZh ?? '帽',
    quality: overrides.quality ?? 'normal',
    invWidth: overrides.invWidth ?? 2,
    invHeight: overrides.invHeight ?? 2,
    allowedSlots: overrides.allowedSlots ?? ['helm'],
    stats: overrides.stats ?? [],
    ...overrides,
  }
}

function makeFakeD2rService(
  active: boolean,
  resolver: (baseKey: string, dyeColor: string | null) => ResolvedD2rHdIcon | null,
): D2rUiAssetsService {
  return {
    isItemIconsActive: () => active,
    resolveHdItemIcon: vi.fn(resolver),
  } as unknown as D2rUiAssetsService
}

describe('Task 7: Unified 4x HD Item Icon Renderer & First 5 UI Surfaces', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('resolveItemSpriteKey', () => {
    it('returns base invfile key and dyeColor: null for unidentified uniques, ignoring uniqueinvfile/invtransform', () => {
      const unidUnique = makeUiItem({
        code: 'cap',
        name: "Biggin's Bonnet",
        quality: 'unique',
        invFile: 'invuap',
        baseInvFile: 'invcap',
        invtransform: 'cgrn',
        identified: false,
      })
      expect(resolveItemSpriteKey(unidUnique)).toEqual({
        baseKey: 'invcap',
        dyeColor: null,
      })

      const unidViaRawFlags = makeUiItem({
        code: 'uap',
        name: 'Harlequin Crest',
        quality: 'unique',
        invFile: 'invcap_cgrn',
        invtransform: 'cgrn',
        rawItem: {
          identified: false,
          flags: { identified: false },
          base: { name: 'Shako' },
        } as unknown as UiInventoryItem['rawItem'],
      })
      expect(resolveItemSpriteKey(unidViaRawFlags)).toEqual({
        baseKey: 'invcap',
        dyeColor: null,
      })
    })

    it('returns resolved key and dyeColor for identified unique/set items with invtransform', () => {
      const shako = makeUiItem({
        code: 'uap',
        name: 'Harlequin Crest',
        quality: 'unique',
        invFile: 'invcap',
        invtransform: 'cgrn',
        identified: true,
      })
      expect(resolveItemSpriteKey(shako)).toEqual({
        baseKey: 'invcap',
        dyeColor: 'cgrn',
      })

      const preSuffixedCap = makeUiItem({
        code: 'cap',
        name: 'Emerald Cap',
        quality: 'magic',
        invFile: 'invcap_cgrn',
        invtransform: 'cgrn',
        identified: true,
      })
      expect(resolveItemSpriteKey(preSuffixedCap)).toEqual({
        baseKey: 'invcap',
        dyeColor: 'cgrn',
      })
    })

    it('resolves tome/cube codes (tbk, ibk, box) cleanly', () => {
      expect(resolveItemSpriteKey(makeUiItem({ code: 'tbk', invFile: '' }))).toEqual({
        baseKey: 'invbbk',
        dyeColor: null,
      })
      expect(resolveItemSpriteKey(makeUiItem({ code: 'ibk', invFile: '' }))).toEqual({
        baseKey: 'invrbk',
        dyeColor: null,
      })
      expect(resolveItemSpriteKey(makeUiItem({ code: 'box', invFile: '' }))).toEqual({
        baseKey: 'invbox',
        dyeColor: null,
      })
      expect(resolveItemSpriteKey(makeUiItem({ code: 'tbk ', invFile: '' }))).toEqual({
        baseKey: 'invbbk',
        dyeColor: null,
      })
    })
  })

  describe('drawResolvedItemIcon', () => {
    const vanillaAtlas = { tag: 'vanilla-atlas' } as unknown as HTMLImageElement
    const vanillaRect = { x: 10, y: 20, w: 28, h: 28 }
    const hdSource112 = { tag: 'hd-page-1' } as unknown as HTMLImageElement

    it('fits a 112x112 HD icon inside a 28x28 logical slot without overflowing or distorting', () => {
      const { ctx, draws } = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      const svc = makeFakeD2rService(true, () => ({
        source: hdSource112,
        sx: 0,
        sy: 0,
        sw: 112,
        sh: 112,
      }))

      const ok = drawResolvedItemIcon(
        ctx,
        { baseKey: 'invgcr' },
        400,
        300,
        28,
        28,
        vanillaAtlas,
        vanillaRect,
        svc,
      )

      expect(ok).toBe(true)
      expect(draws).toHaveLength(1)
      expect(draws[0]!.source).toBe(hdSource112)
      expect(draws[0]!.sw).toBe(112)
      expect(draws[0]!.sh).toBe(112)
      expect(draws[0]!.dx).toBe(400)
      expect(draws[0]!.dy).toBe(300)
      expect(draws[0]!.dw).toBe(28)
      expect(draws[0]!.dh).toBe(28)
    })

    it('preserves aspect ratio for tall 112x336 weapons into 28x84 and wider 55x112 slots', () => {
      const { ctx, draws } = createMockCanvasContext()
      const svc = makeFakeD2rService(true, () => ({
        source: hdSource112,
        sx: 112,
        sy: 0,
        sw: 112,
        sh: 336,
      }))

      expect(
        drawResolvedItemIcon(ctx, { baseKey: 'invsd1' }, 10, 20, 28, 84, vanillaAtlas, { x: 0, y: 0, w: 28, h: 84 }, svc),
      ).toBe(true)
      expect(draws[0]!.dx).toBe(10)
      expect(draws[0]!.dy).toBe(20)
      expect(draws[0]!.dw).toBe(28)
      expect(draws[0]!.dh).toBe(84)

      expect(
        drawResolvedItemIcon(ctx, { baseKey: 'invsd1' }, 100, 50, 55, 112, vanillaAtlas, { x: 0, y: 0, w: 28, h: 84 }, svc),
      ).toBe(true)
      const second = draws[1]!
      expect(second.dh).toBe(112)
      expect(second.dw).toBeCloseTo(112 / 3, 5)
      expect(second.dx).toBeGreaterThanOrEqual(100)
      expect(second.dx + second.dw).toBeLessThanOrEqual(155)
      expect(second.dy).toBe(50)
      expect(second.dw / second.dh).toBeCloseTo(112 / 336, 5)
    })

    it('toggles imageSmoothingEnabled=true and imageSmoothingQuality="high" during HD draw and restores false even if drawImage throws', () => {
      const okCase = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      const svc = makeFakeD2rService(true, () => ({
        source: hdSource112,
        sx: 0,
        sy: 0,
        sw: 112,
        sh: 112,
      }))

      drawResolvedItemIcon(okCase.ctx, { baseKey: 'invgcr' }, 0, 0, 28, 28, vanillaAtlas, vanillaRect, svc)
      expect(okCase.draws[0]!.imageSmoothingEnabled).toBe(true)
      expect(okCase.draws[0]!.imageSmoothingQuality).toBe('high')
      expect(okCase.state.imageSmoothingEnabled).toBe(false)
      expect(okCase.state.imageSmoothingQuality).toBe('low')

      const errCase = createMockCanvasContext({
        initialSmooth: false,
        initialQuality: 'low',
        throwOnDraw: true,
      })
      expect(() =>
        drawResolvedItemIcon(errCase.ctx, { baseKey: 'invgcr' }, 0, 0, 28, 28, vanillaAtlas, vanillaRect, svc),
      ).toThrow(/simulated drawImage failure/)
      expect(errCase.state.imageSmoothingEnabled).toBe(false)
      expect(errCase.state.imageSmoothingQuality).toBe('low')
    })

    it('falls back to exact vanilla draw without altering imageSmoothingEnabled when disabled or HD icon is null', () => {
      const disabledCtx = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      const disabledSvc = makeFakeD2rService(false, () => ({
        source: hdSource112,
        sx: 0,
        sy: 0,
        sw: 112,
        sh: 112,
      }))

      expect(
        drawResolvedItemIcon(
          disabledCtx.ctx,
          { baseKey: 'invgcr' },
          50,
          60,
          28,
          28,
          vanillaAtlas,
          vanillaRect,
          disabledSvc,
        ),
      ).toBe(true)
      expect(disabledSvc.resolveHdItemIcon).not.toHaveBeenCalled()
      expect(disabledCtx.draws[0]!.source).toBe(vanillaAtlas)
      expect(disabledCtx.draws[0]!.sx).toBe(10)
      expect(disabledCtx.draws[0]!.sy).toBe(20)
      expect(disabledCtx.draws[0]!.dx).toBe(50)
      expect(disabledCtx.draws[0]!.dy).toBe(60)
      expect(disabledCtx.draws[0]!.dw).toBe(28)
      expect(disabledCtx.draws[0]!.dh).toBe(28)
      expect(disabledCtx.draws[0]!.imageSmoothingEnabled).toBe(false)
      expect(disabledCtx.draws[0]!.imageSmoothingQuality).toBe('low')

      const missingCtx = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      const missingSvc = makeFakeD2rService(true, () => null)
      expect(
        drawResolvedItemIcon(
          missingCtx.ctx,
          { baseKey: 'invgcr' },
          70,
          80,
          28,
          28,
          vanillaAtlas,
          vanillaRect,
          missingSvc,
        ),
      ).toBe(true)
      expect(missingCtx.draws[0]!.source).toBe(vanillaAtlas)
      expect(missingCtx.draws[0]!.imageSmoothingEnabled).toBe(false)

      expect(
        drawResolvedItemIcon(missingCtx.ctx, { baseKey: 'invgcr' }, 70, 80, 28, 28, null, null, missingSvc),
      ).toBe(false)
    })

    it('applies 0.5 ethereal alpha identically on HD icons and restores globalAlpha afterward', () => {
      const { ctx, draws, state } = createMockCanvasContext()
      const svc = makeFakeD2rService(true, () => ({
        source: hdSource112,
        sx: 0,
        sy: 0,
        sw: 112,
        sh: 112,
      }))

      const ethItem = makeUiItem({
        code: 'cap',
        invFile: 'invcap',
        ethereal: true,
      })

      expect(
        drawResolvedItemIcon(ctx, ethItem, 12, 24, 56, 56, vanillaAtlas, { x: 0, y: 0, w: 56, h: 56 }, svc),
      ).toBe(true)
      expect(draws).toHaveLength(1)
      expect(draws[0]!.source).toBe(hdSource112)
      expect(draws[0]!.alpha).toBe(0.5)
      expect(state.globalAlpha).toBe(1)
    })
  })

  describe('UI surface integration (#1-#5)', () => {
    it('routes drawItemSocketOverlay (both gemsocket ring and socketed gem) through drawResolvedItemIcon', () => {
      const hdGemSource = { tag: 'hd-gem' } as unknown as HTMLImageElement
      const hdSocketSource = { tag: 'hd-gemsocket' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'gemsocket') {
          return { source: hdSocketSource, sx: 0, sy: 0, sw: 112, sh: 112 }
        }
        if (baseKey === 'invgsra') {
          return { source: hdGemSource, sx: 0, sy: 0, sw: 112, sh: 112 }
        }
        return null
      })

      const rubyGem = makeUiItem({
        id: 'gem-1',
        code: 'gcr',
        invFile: 'invgsra',
        invWidth: 1,
        invHeight: 1,
      })
      const socketedSword = makeUiItem({
        id: 'sword-1',
        code: 'ssd',
        invFile: 'invssd',
        invWidth: 1,
        invHeight: 3,
        sockets: 2,
        socketedItems: [rubyGem],
      })

      const { ctx, draws } = createMockCanvasContext()
      const itemsAtlasImg = { tag: 'vanilla-atlas' } as unknown as HTMLImageElement
      const gemSocketImg = { tag: 'vanilla-gemsocket' } as unknown as HTMLImageElement

      drawItemSocketOverlay(
        ctx,
        socketedSword,
        400,
        300,
        29,
        87,
        {
          itemsAtlasImg,
          gemSocketImg,
          itemRects: BAKED_UI_MANIFEST.itemRects,
        },
        { isHovered: true },
      )

      expect(resolveSpy).toHaveBeenCalledWith('gemsocket', null)
      expect(resolveSpy).toHaveBeenCalledWith('invgsra', null)
      const hdSocketDraws = draws.filter((d) => d.source === hdSocketSource)
      const hdGemDraws = draws.filter((d) => d.source === hdGemSource)
      expect(hdSocketDraws).toHaveLength(2)
      expect(hdSocketDraws[0]!.dw).toBe(28)
      expect(hdSocketDraws[0]!.dh).toBe(28)
      expect(hdSocketDraws[0]!.alpha).toBe(0.25)
      expect(hdGemDraws).toHaveLength(1)
      expect(hdGemDraws[0]!.dw).toBe(28)
      expect(hdGemDraws[0]!.dh).toBe(28)
    })

    it('routes WorldPanelsHud.drawItemSprite through drawResolvedItemIcon', () => {
      const hdItemSource = { tag: 'hd-cap' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invcap') {
          return { source: hdItemSource, sx: 0, sy: 0, sw: 224, sh: 224 }
        }
        return null
      })

      const hud = new WorldPanelsHud()
      const { ctx, draws } = createMockCanvasContext()
      const cap = makeUiItem({ code: 'cap', invFile: 'invcap', invWidth: 2, invHeight: 2 })
      const vanillaAtlas = { tag: 'vanilla-atlas' } as unknown as HTMLImageElement

      hud.drawItemSprite(ctx, cap, 100, 120, 58, 58, vanillaAtlas, false)

      expect(resolveSpy).toHaveBeenCalledWith('invcap', null)
      expect(draws).toHaveLength(1)
      expect(draws[0]!.source).toBe(hdItemSource)
      const rect = resolveItemSpriteRect(cap, BAKED_UI_MANIFEST.itemRects)!
      expect(draws[0]!.dw).toBe(rect.w)
      expect(draws[0]!.dh).toBe(rect.h)
    })

    it('routes InventoryPanel grid/equipment, left-dock stash/cube/vendor, and useItem panel through drawResolvedItemIcon', () => {
      const hdCapSource = { tag: 'hd-cap' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invcap') {
          return { source: hdCapSource, sx: 0, sy: 0, sw: 224, sh: 224 }
        }
        return null
      })

      // Site #1: InventoryPanel (equipped + bag grid)
      const inv = new InventoryPanel()
      inv.visible = true
      const cap = makeUiItem({ id: 'cap-1', code: 'cap', invFile: 'invcap', invWidth: 2, invHeight: 2 })
      inv.equipped.helm = cap
      inv.gridItems = [{ item: cap, col: 0, row: 0 }]
      const invCanvas = createMockCanvasContext()
      const dummyImg = { tag: 'dummy', complete: true, naturalWidth: 64, naturalHeight: 64 } as unknown as HTMLImageElement
      const dummyFont = {
        drawText: vi.fn(),
        measureText: vi.fn(() => 20),
        renderedWidth: vi.fn(() => 20),
      } as any
      inv.draw(
        invCanvas.ctx,
        {
          borderRightImg: null,
          invSheetImg: null,
          invTab0Img: null,
          invTab1Img: null,
          buySellBtnImg: null,
          itemsAtlasImg: dummyImg,
          itemRects: BAKED_UI_MANIFEST.itemRects,
        },
        dummyFont,
      )
      expect(invCanvas.draws.filter((d) => d.source === hdCapSource)).toHaveLength(2)

      // Site #4: Stash, Cube, Vendor in drawLeftDockPanelImpl
      const hud = new WorldPanelsHud()
      const stashCanvas = createMockCanvasContext()
      hud.stashItems = [{ item: cap, col: 0, row: 0 }]
      drawLeftDockPanelImpl.call(
        hud,
        stashCanvas.ctx,
        'stash',
        makeLeftDockAssets({ itemsAtlasImg: dummyImg, stashBgImg: dummyImg }),
        dummyFont,
      )
      expect(stashCanvas.draws.some((d) => d.source === hdCapSource)).toBe(true)

      const cubeCanvas = createMockCanvasContext()
      hud.cubeItems = [{ item: cap, col: 0, row: 0 }]
      drawLeftDockPanelImpl.call(
        hud,
        cubeCanvas.ctx,
        'cube',
        makeLeftDockAssets({ itemsAtlasImg: dummyImg, cubeBgImg: dummyImg, miniConvertImg: dummyImg, buySellBtnImg: dummyImg }),
        dummyFont,
      )
      expect(cubeCanvas.draws.some((d) => d.source === hdCapSource)).toBe(true)

      const vendorCanvas = createMockCanvasContext()
      const akaraDesc = getTownNpcDescriptorByHcIdx(148)!
      hud.setVendorShop({
        npcId: 148,
        descriptor: akaraDesc,
        mode: 'trade',
        items: [{ storePage: 4, placement: { item: cap, col: 0, row: 0 } }],
      })
      drawLeftDockPanelImpl.call(
        hud,
        vendorCanvas.ctx,
        'vendor',
        makeLeftDockAssets({
          itemsAtlasImg: dummyImg,
          vendorBgImg: dummyImg,
          vendorTabsImg: dummyImg,
          buySellBtnImg: dummyImg,
        }),
        dummyFont,
      )
      expect(vendorCanvas.draws.some((d) => d.source === hdCapSource)).toBe(true)

      // Site #5: drawUseItemPanelImpl
      const useItemCanvas = createMockCanvasContext()
      hud.questRewardItem = cap
      drawUseItemPanelImpl.call(hud, useItemCanvas.ctx, 'imbue', dummyFont, {
        itemsAtlasImg: dummyImg,
        upgradeBgImg: dummyImg,
        buySellBtnImg: dummyImg,
      })
      expect(resolveSpy).toHaveBeenCalledWith('invcap', null)
      expect(useItemCanvas.draws.some((d) => d.source === hdCapSource)).toBe(true)
    })
  })

  describe('Task 8: UI surface integration (#6-#9: Hireling, Party Trade, Belt, Touch Controls)', () => {
    it('Site #6: hireling-panel draws HD item icons and preserves translucent phantom2H alpha via drawResolvedItemIcon', () => {
      const hdHelmSource = { tag: 'hd-helm' } as unknown as HTMLImageElement
      const hdBowSource = { tag: 'hd-bow' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invcap') {
          return { source: hdHelmSource, sx: 0, sy: 0, sw: 224, sh: 224 }
        }
        if (baseKey === 'invsbw') {
          return { source: hdBowSource, sx: 0, sy: 0, sw: 224, sh: 336 }
        }
        return null
      })

      const wp = new WorldPanelsHud()
      const dummyImg = { tag: 'dummy', complete: true, naturalWidth: 64, naturalHeight: 64 } as unknown as HTMLImageElement
      const dummyFont = {
        drawText: vi.fn(),
        measureText: vi.fn(() => 20),
        renderedWidth: vi.fn(() => 20),
      } as any

      const headCap = makeUiItem({ id: 'merc-helm', code: 'cap', invFile: 'invcap', invWidth: 2, invHeight: 2 })
      const bow2H = makeUiItem({
        id: 'merc-bow',
        code: 'sbw',
        invFile: 'invsbw',
        invWidth: 2,
        invHeight: 3,
        twoHanded: true,
        ethereal: true,
      })

      wp.merc = {
        mercId: 101,
        classId: 271,
        name: 'Kasim',
        level: 45,
        hp: 500,
        maxHp: 500,
        isDead: false,
        iconKey: 'roguehire',
        strength: 120,
        dexterity: 110,
        headItem: headCap,
        weaponItem: bow2H,
      } as any

      const { ctx, draws, state } = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      wp.drawMercenaryPanel(ctx, 80, 60, dummyFont, {
        mercBgImg: dummyImg,
        invArmorImg: dummyImg,
        invHelmGloveImg: dummyImg,
        invWeaponsImg: dummyImg,
        buySellBtnImg: dummyImg,
        itemsAtlasImg: dummyImg,
      })

      expect(resolveSpy).toHaveBeenCalledWith('invcap', null)
      expect(resolveSpy).toHaveBeenCalledWith('invsbw', null)
      const helmDraws = draws.filter((d) => d.source === hdHelmSource)
      const bowDraws = draws.filter((d) => d.source === hdBowSource)
      expect(helmDraws).toHaveLength(1)
      expect(helmDraws[0]!.alpha).toBe(1)
      // Main slot ethereal bow (alpha = 0.5) + phantom2H offhand slot (alpha = 0.45 * 0.5 = 0.225)
      expect(bowDraws).toHaveLength(2)
      expect(bowDraws[0]!.alpha).toBeCloseTo(0.5, 5)
      expect(bowDraws[1]!.alpha).toBeCloseTo(0.225, 5)
      expect(state.globalAlpha).toBe(1)
      expect(state.imageSmoothingEnabled).toBe(false)
    })

    it('Site #7: party-trade-panel draws HD icons in both partner and self trade grids via drawResolvedItemIcon', () => {
      const hdCapSource = { tag: 'hd-trade-cap' } as unknown as HTMLImageElement
      const hdSwordSource = { tag: 'hd-trade-sword' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invcap') {
          return { source: hdCapSource, sx: 0, sy: 0, sw: 224, sh: 224 }
        }
        if (baseKey === 'invssd') {
          return { source: hdSwordSource, sx: 0, sy: 0, sw: 112, sh: 336 }
        }
        return null
      })

      const wp = new WorldPanelsHud()
      const partnerCap = makeUiItem({ id: 'partner-cap', code: 'cap', invFile: 'invcap', invWidth: 2, invHeight: 2 })
      const selfSword = makeUiItem({ id: 'self-sword', code: 'ssd', invFile: 'invssd', invWidth: 1, invHeight: 3 })
      wp.trade = {
        active: true,
        partnerName: 'Partner',
        selfName: 'Self',
        partnerGold: 0,
        selfGold: 0,
        partnerAccepted: false,
        selfAccepted: false,
        partnerItems: [{ ...partnerCap, gridX: 0, gridY: 0 }],
        selfItems: [{ ...selfSword, gridX: 2, gridY: 0 }],
      } as any

      const dummyImg = { tag: 'dummy', complete: true, naturalWidth: 320, naturalHeight: 432 } as unknown as HTMLImageElement
      const dummyFont = {
        drawText: vi.fn(),
        measureText: vi.fn(() => 20),
        renderedWidth: vi.fn(() => 20),
      } as any

      const { ctx, draws, state } = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      wp.drawTradePanel(ctx, 80, 60, dummyFont, {
        borderLeftImg: dummyImg,
        tradeBgImg: dummyImg,
        tradeBtnImg: dummyImg,
        buySellBtnImg: dummyImg,
        goldCoinBtnImg: dummyImg,
        itemsAtlasImg: dummyImg,
      })

      expect(resolveSpy).toHaveBeenCalledWith('invcap', null)
      expect(resolveSpy).toHaveBeenCalledWith('invssd', null)
      expect(draws.some((d) => d.source === hdCapSource)).toBe(true)
      expect(draws.some((d) => d.source === hdSwordSource)).toBe(true)
      expect(state.imageSmoothingEnabled).toBe(false)
    })

    it('Site #8: belt.ts draws HD potion icons inside exact vanilla (dx, dy, rect.w, rect.h) bounds, restores imageSmoothingEnabled, and preserves missing-art fallback', () => {
      const hdPotSource = { tag: 'hd-potion' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      const activeSpy = vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invhp1') {
          return { source: hdPotSource, sx: 0, sy: 0, sw: 112, sh: 112 }
        }
        return null
      })

      const belt = new BeltHud()
      belt.setEquippedBelt('hbl')
      belt.lockedOpen = true
      const pot0 = itemToBeltPotion({ id: 'p0', code: 'hp1' })!
      const pot1 = itemToBeltPotion({ id: 'p1', code: 'hp1' })!
      belt.grid[0]![0] = pot0
      belt.grid[1]![2] = pot1

      const dummyImg = { tag: 'vanilla-atlas' } as unknown as HTMLImageElement
      const dummyFont = { drawText: vi.fn() } as any
      const rect = BAKED_UI_MANIFEST.itemRects.invhp1!

      const hdCase = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      belt.draw(
        hdCase.ctx,
        {
          popbeltImg: dummyImg,
          itemsAtlasImg: dummyImg,
          itemRects: BAKED_UI_MANIFEST.itemRects,
        },
        dummyFont,
      )

      expect(resolveSpy).toHaveBeenCalledWith('invhp1', null)
      const hdDraws = hdCase.draws.filter((d) => d.source === hdPotSource)
      expect(hdDraws).toHaveLength(2)

      const box0 = getBeltSlotBox(0, 0, false)
      const expectedDx0 = box0.x + Math.floor((29 - rect.w) / 2)
      const expectedDy0 = box0.y + Math.floor((29 - rect.h) / 2)
      expect(hdDraws[0]!.dx).toBe(expectedDx0)
      expect(hdDraws[0]!.dy).toBe(expectedDy0)
      expect(hdDraws[0]!.dw).toBe(rect.w)
      expect(hdDraws[0]!.dh).toBe(rect.h)
      expect(hdDraws[0]!.imageSmoothingEnabled).toBe(true)
      expect(hdCase.state.imageSmoothingEnabled).toBe(false)
      expect(hdCase.state.imageSmoothingQuality).toBe('low')

      const box1 = getBeltSlotBox(2, 1, false)
      expect(hdDraws[1]!.dx).toBe(box1.x + Math.floor((29 - rect.w) / 2))
      expect(hdDraws[1]!.dy).toBe(box1.y + Math.floor((29 - rect.h) / 2))
      expect(hdDraws[1]!.dw).toBe(rect.w)
      expect(hdDraws[1]!.dh).toBe(rect.h)

      // Missing rect + HD disabled: reports missing art identically to vanilla without drawing
      activeSpy.mockReturnValue(false)
      clearMissingArtEntries()
      const missingCase = createMockCanvasContext({ initialSmooth: false })
      belt.grid[1]![2] = null
      belt.grid[0]![0] = { ...pot0, invFile: '' }
      belt.draw(
        missingCase.ctx,
        {
          popbeltImg: dummyImg,
          itemsAtlasImg: dummyImg,
          itemRects: BAKED_UI_MANIFEST.itemRects,
        },
        dummyFont,
      )
      expect(missingCase.draws.filter((d) => d.source === dummyImg)).toHaveLength(3) // only popbelt rows
      expect(getMissingArtEntries().some((e) => e.category === 'ui-belt' && e.id === 'potion')).toBe(true)
    })

    it('Site #9: touch-controls.ts mobile belt slots render HD potion icons at scaled mobile dimensions without overflowing and restore imageSmoothingEnabled', () => {
      const hdPotSource = { tag: 'hd-mobile-potion' } as unknown as HTMLImageElement
      const globalSvc = getGlobalD2rUiAssetsService()
      const activeSpy = vi.spyOn(globalSvc, 'isItemIconsActive').mockReturnValue(true)
      const resolveSpy = vi.spyOn(globalSvc, 'resolveHdItemIcon').mockImplementation((baseKey) => {
        if (baseKey === 'invhp1') {
          return { source: hdPotSource, sx: 0, sy: 0, sw: 112, sh: 112 }
        }
        return null
      })

      const tc = new TouchControlsHud()
      const dummyFont = {
        drawText: vi.fn(),
        measureText: vi.fn(() => 20),
      } as any
      const dummyAtlas = { tag: 'vanilla-atlas', complete: true, naturalWidth: 256, naturalHeight: 256 } as unknown as HTMLImageElement
      const images = new Map<string, HTMLImageElement>([['itemsAtlas', dummyAtlas]])
      const m = computeCompactD2rHudMetrics(800, 600, { beltMaxRows: 2 })
      const beltSlot0 = m.beltSlots[0]!

      const hdCase = createMockCanvasContext({ initialSmooth: false, initialQuality: 'low' })
      tc.drawCompactD2rHudAndWheel(hdCase.ctx, dummyFont, {
        logicalWidth: 800,
        logicalHeight: 600,
        hp: 100,
        maxHp: 100,
        mana: 100,
        maxMana: 100,
        stamina: 100,
        maxStamina: 100,
        xpRatio: 0.5,
        isRunning: true,
        beltExpanded: true,
        showGroundLabels: false,
        unspentStatPoints: 0,
        unspentSkillPoints: 0,
        weaponSwapSet: 0,
        leftPanel: 'none',
        rightPanel: 'none',
        images,
        beltMaxRows: 2,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        belt: {
          maxRows: 2,
          getSlot: (col, row) => {
            if (col === 0 && row === 0) return { code: 'hp1', invFile: 'invhp1' }
            if (col === 0 && row === 1) return { code: 'hp1', invFile: 'invhp1' }
            return null
          },
        },
      })

      expect(resolveSpy).toHaveBeenCalledWith('invhp1', null)
      const hdDraws = hdCase.draws.filter((d) => d.source === hdPotSource)
      expect(hdDraws).toHaveLength(2)

      // Bottom row slot[0] must stay strictly within [beltSlot0.x, beltSlot0.x + beltSlot0.size]
      const d0 = hdDraws[0]!
      expect(d0.dx).toBeGreaterThanOrEqual(beltSlot0.x)
      expect(d0.dy).toBeGreaterThanOrEqual(beltSlot0.y)
      expect(d0.dx + d0.dw).toBeLessThanOrEqual(beltSlot0.x + beltSlot0.size)
      expect(d0.dy + d0.dh).toBeLessThanOrEqual(beltSlot0.y + beltSlot0.size)
      expect(d0.dw).toBe(d0.dh) // 112x112 aspect ratio preserved
      expect(d0.imageSmoothingEnabled).toBe(true)
      expect(hdCase.state.imageSmoothingEnabled).toBe(false)
      expect(hdCase.state.imageSmoothingQuality).toBe('low')

      // Even without itemRects or itemsAtlas, HD potion icon renders cleanly inside the mobile slot
      const noAtlasCase = createMockCanvasContext({ initialSmooth: false })
      tc.drawCompactD2rHudAndWheel(noAtlasCase.ctx, dummyFont, {
        logicalWidth: 800,
        logicalHeight: 600,
        hp: 100,
        maxHp: 100,
        mana: 100,
        maxMana: 100,
        stamina: 100,
        maxStamina: 100,
        xpRatio: 0.5,
        isRunning: true,
        beltExpanded: false,
        showGroundLabels: false,
        unspentStatPoints: 0,
        unspentSkillPoints: 0,
        weaponSwapSet: 0,
        leftPanel: 'none',
        rightPanel: 'none',
        images: new Map(),
        beltMaxRows: 1,
        belt: {
          maxRows: 1,
          getSlot: (col, row) => (col === 0 && row === 0 ? { code: 'hp1', invFile: 'invhp1' } : null),
        },
      })
      const noAtlasHdDraws = noAtlasCase.draws.filter((d) => d.source === hdPotSource)
      expect(noAtlasHdDraws).toHaveLength(1)
      expect(noAtlasHdDraws[0]!.dx).toBeGreaterThanOrEqual(beltSlot0.x)
      expect(noAtlasHdDraws[0]!.dy).toBeGreaterThanOrEqual(beltSlot0.y)
      expect(noAtlasHdDraws[0]!.dx + noAtlasHdDraws[0]!.dw).toBeLessThanOrEqual(beltSlot0.x + beltSlot0.size)
      expect(noAtlasHdDraws[0]!.dy + noAtlasHdDraws[0]!.dh).toBeLessThanOrEqual(beltSlot0.y + beltSlot0.size)
      expect(noAtlasCase.state.imageSmoothingEnabled).toBe(false)

      // Vanilla fallback when HD is disabled draws from itemsAtlas at exact vanilla rect size
      activeSpy.mockReturnValue(false)
      const vanillaCase = createMockCanvasContext({ initialSmooth: false })
      tc.drawCompactD2rHudAndWheel(vanillaCase.ctx, dummyFont, {
        logicalWidth: 800,
        logicalHeight: 600,
        hp: 100,
        maxHp: 100,
        mana: 100,
        maxMana: 100,
        stamina: 100,
        maxStamina: 100,
        xpRatio: 0.5,
        isRunning: true,
        beltExpanded: false,
        showGroundLabels: false,
        unspentStatPoints: 0,
        unspentSkillPoints: 0,
        weaponSwapSet: 0,
        leftPanel: 'none',
        rightPanel: 'none',
        images,
        beltMaxRows: 1,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        belt: {
          maxRows: 1,
          getSlot: (col, row) => (col === 0 && row === 0 ? { code: 'hp1', invFile: 'invhp1' } : null),
        },
      })
      const vanillaDraws = vanillaCase.draws.filter((d) => d.source === dummyAtlas)
      expect(vanillaDraws).toHaveLength(1)
      expect(vanillaDraws[0]!.dw).toBe(BAKED_UI_MANIFEST.itemRects.invhp1!.w)
      expect(vanillaDraws[0]!.dh).toBe(BAKED_UI_MANIFEST.itemRects.invhp1!.h)
      expect(vanillaCase.state.imageSmoothingEnabled).toBe(false)
    })
  })
})
