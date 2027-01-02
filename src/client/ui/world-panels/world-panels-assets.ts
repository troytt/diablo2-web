/**
 * `WorldPanelsHud` lazy UI image loading, dynamic items-atlas preparation,
 * and grid item-sprite drawing helpers.
 */

import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import { prepareDynamicItemsAtlas } from '../../../common/items/item-palette-dyer.ts'
import {
  drawItemSocketOverlay,
  resolveItemSpriteRect,
  type UiInventoryItem,
} from '../inventory.ts'
import { drawResolvedItemIcon } from '../item-icon-renderer.ts'
import type {
  WorldPanelCachedImageKey,
  WorldPanelsHostContext,
} from './world-panels-host-context.ts'

export type BakedUiImageKey = keyof typeof BAKED_UI_MANIFEST.images

export function createOrLoadWorldPanelUiImage(manifestUrl: string | undefined, keyName: string): HTMLImageElement {
  if (!manifestUrl) {
    throw new Error(`Missing required BAKED_UI_MANIFEST.images.${keyName}`)
  }
  if (typeof Image !== 'undefined') {
    const img = new Image()
    img.src = manifestUrl
    return img
  }
  return {
    src: manifestUrl,
    complete: true,
    naturalWidth: 256,
    naturalHeight: 256,
    width: 256,
    height: 256,
  } as unknown as HTMLImageElement
}

export function assertValidWorldPanelUiImage(img: HTMLImageElement | null | undefined, label: string): HTMLImageElement {
  if (!img) {
    throw new Error(`Missing required UI image asset: ${label}`)
  }
  const maybeImg = img as { complete?: boolean; naturalWidth?: number; width?: number; src?: string }
  if (maybeImg.complete === false && !maybeImg.src) {
    throw new Error(`Unloaded UI image asset: ${label}`)
  }
  if (
    maybeImg.complete === true &&
    typeof maybeImg.naturalWidth === 'number' &&
    maybeImg.naturalWidth <= 0 &&
    !maybeImg.src
  ) {
    throw new Error(`Empty UI image asset: ${label}`)
  }
  return img
}

export function getCachedWorldPanelImage(
  host: WorldPanelsHostContext,
  cacheKey: WorldPanelCachedImageKey,
  manifestKey: BakedUiImageKey,
): HTMLImageElement {
  const existing = host[cacheKey]
  if (existing) return existing
  const img = host.createOrLoadUiImage(BAKED_UI_MANIFEST.images[manifestKey], manifestKey)
  host[cacheKey] = img
  return img
}

export function getOptionalCachedWorldPanelImage(
  host: WorldPanelsHostContext,
  cacheKey: WorldPanelCachedImageKey,
  manifestKey: BakedUiImageKey,
): HTMLImageElement | null {
  const existing = host[cacheKey]
  if (existing) return existing
  const url = BAKED_UI_MANIFEST.images[manifestKey]
  if (!url) return null
  const img = host.createOrLoadUiImage(url, manifestKey)
  host[cacheKey] = img
  return img
}

export function getWorldPanelsItemsAtlasImage(host: WorldPanelsHostContext): HTMLImageElement {
  if (host.cachedItemsAtlasImg) {
    if (
      !(host.cachedItemsAtlasImg as unknown as { __dynamicItemsAtlas?: boolean }).__dynamicItemsAtlas &&
      host.cachedItemsAtlasImg.complete &&
      host.cachedItemsAtlasImg.naturalWidth > 0 &&
      typeof HTMLImageElement !== 'undefined' &&
      host.cachedItemsAtlasImg instanceof HTMLImageElement
    ) {
      host.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
        host.cachedItemsAtlasImg,
        BAKED_UI_MANIFEST.itemRects,
        BAKED_UI_MANIFEST.atlasWidth,
        BAKED_UI_MANIFEST.atlasHeight,
      ) as unknown as HTMLImageElement
    }
    return host.cachedItemsAtlasImg
  }
  const img = host.createOrLoadUiImage(BAKED_UI_MANIFEST.images.itemsAtlas, 'itemsAtlas')
  if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) {
    if (img.complete && img.naturalWidth > 0) {
      host.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
        img,
        BAKED_UI_MANIFEST.itemRects,
        BAKED_UI_MANIFEST.atlasWidth,
        BAKED_UI_MANIFEST.atlasHeight,
      ) as unknown as HTMLImageElement
      return host.cachedItemsAtlasImg
    }
    img.addEventListener(
      'load',
      () => {
        host.cachedItemsAtlasImg = prepareDynamicItemsAtlas(
          img,
          BAKED_UI_MANIFEST.itemRects,
          BAKED_UI_MANIFEST.atlasWidth,
          BAKED_UI_MANIFEST.atlasHeight,
        ) as unknown as HTMLImageElement
      },
      { once: true },
    )
  }
  host.cachedItemsAtlasImg = img
  return img
}

export function drawWorldPanelItemSprite(
  host: WorldPanelsHostContext,
  ctx: CanvasRenderingContext2D,
  item: UiInventoryItem,
  x: number,
  y: number,
  w: number,
  h: number,
  atlas?: HTMLImageElement | null,
  isHovered?: boolean,
): void {
  const rect = resolveItemSpriteRect(item, BAKED_UI_MANIFEST.itemRects)
  const atlasImg = atlas !== undefined ? atlas : host.getItemsAtlasImage()
  let drawn = false
  if (rect) {
    const scale = Math.min(w / rect.w, h / rect.h, 1)
    const dw = Math.round(rect.w * scale)
    const dh = Math.round(rect.h * scale)
    const dx = x + Math.round((w - dw) / 2)
    const dy = y + Math.round((h - dh) / 2)
    drawn = drawResolvedItemIcon(ctx, item, dx, dy, dw, dh, atlasImg, rect)
  } else {
    drawn = drawResolvedItemIcon(ctx, item, x, y, w, h, atlasImg, null)
  }
  if (drawn) {
    drawItemSocketOverlay(
      ctx,
      item,
      x,
      y,
      w,
      h,
      {
        itemsAtlasImg: atlasImg,
        itemRects: BAKED_UI_MANIFEST.itemRects,
      },
      { isHovered },
    )
  } else {
    const itemName = String(item.name ?? item.code ?? 'Item')
    ctx.fillStyle = '#e8c26b'
    if (typeof ctx.fillText === 'function') {
      ctx.fillText(itemName, x + 8, y + Math.floor(h / 2))
    }
  }
}
