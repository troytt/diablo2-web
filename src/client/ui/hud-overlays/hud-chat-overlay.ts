/**
 * Top-left chat/FPS stream overlay, in-game chat input box, and dedicated animated cursor layer rendering.
 */

import type { TblLang } from '../../i18n/lang.ts'
import { withD2rHdSheetDrawImage } from '../d2r-hd-sheet.ts'
import { createResolvedHudImagesMap } from '../d2r-ui-image-resolver.ts'
import { FONT_BASELINE_OFFSET, type D2ColorCode } from '../font.ts'
import type { HudContext } from '../hud-context.ts'
import { resolveHudD2rUiService } from './hud-repaint-dirty.ts'
import { computeDockingLayout, crispHudDpr } from '../hud-viewport-layout.ts'
import { hasAnyOwnKey, isUiItemEthereal, resolveItemSpriteRect } from '../inventory.ts'
import { LineGlide } from '../line-glide.ts'
import {
  CHAT_OVERLAY_LINE_HEIGHT,
  CHAT_OVERLAY_MAX_ACTIVE_LINES,
  D2_COLOR_INDEX_TO_NAME,
  computeChatOverlayLayout113c,
  wrapChatText113c,
} from '../../../common/chat/chat-113c.ts'
import { BAKED_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'

/**
 * D2Client.dll `0x6fb2b730` (`MSG_DrawChatOverlay`):
 * Renders the top-left active chat & event message stream (`10,000 ms` TTL, max 6 wrapped lines per message,
 * max 18 active lines total, portrait & left-panel avoidance, `15px` line height with translucent black rect).
 */
const chatOverlayGlides = new WeakMap<HudContext, LineGlide>()

const chatOverlayGlide = (hud: HudContext): LineGlide =>
  chatOverlayGlides.get(hud) ?? chatOverlayGlides.set(hud, new LineGlide()).get(hud)!

const isSpeechAutoScrolling = (speech: HudContext['worldPanels']['npcSpeech']): boolean =>
  speech?.autoScroll === true && (speech.scrollY ?? 0) < (speech.maxScrollY ?? 0)

export const isHudTextMoving = (hud: HudContext, nowMs: number): boolean =>
  isSpeechAutoScrolling(hud.worldPanels.npcSpeech) ||
  chatOverlayGlides.get(hud)?.isMoving(nowMs) === true ||
  hud.xpGains.isActive(nowMs)

/**
 * `D2Client.dll 0x6FB0AA21..0x6FB0ABD8` (`D2gfx.#10050` top-left pixel coordinates):
 * - `(10, 2)`: `"%d FPS  %d Skip"` (`0x6FB85844`)
 * - `(160, 2)`: `"Ping: %d"` (`0x6FB85838`)
 * - `(500, 2)`: `"Video: %s"` (`0x6FB857D0`)
 * - `(10, 0x78 + i * 0x0c)` when `[0x6FBCC2C8] == 0` (`/framerate`): extended cache/memory counters.
 * Win32 `GlobalMemoryStatus` `Phys`/`Page` rows (`y = 0x10`) are omitted because browsers do not expose them.
 */
export const FPS_OVERLAY_LAYOUT_113C = {
  fpsX: 10,
  fpsY: 2,
  pingX: 160,
  pingY: 2,
  videoX: 500,
  videoY: 2,
  extendedX: 10,
  extendedBaseY: 0x78,
  extendedStepY: 0x0c,
} as const

export function renderChatOverlay(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  screenWidth: number,
  nowMs: number,
): void {
  if (hud.showFps && !hud.worldPanels.escapeMenuOpen) {
    // D2Client.dll 0x6FB0AA21..0x6FB0ABD8: BOTH `/fps` (`[0x6FBCC2C8] = 1`) and `/framerate`
    // (`[0x6FBCC2C8] = 0`) draw `(10, 2)`, `(160, 2)`, and `(500, 2)` left-aligned; `[0x6FBCC2C8]`
    // is checked at `0x6FB0AB3B` solely to gate the extended diagnostics block at `y = 0x78..0xA8`.
    const baselineShift = FONT_BASELINE_OFFSET.font16
    const topBaselineY = FPS_OVERLAY_LAYOUT_113C.fpsY + baselineShift
    const opts = { font: 'font16', color: 'gold', align: 'left' } as const
    hud.font.drawText(ctx, `${hud.currentFps} FPS  ${hud.skippedFps} Skip`, FPS_OVERLAY_LAYOUT_113C.fpsX, topBaselineY, opts)
    hud.font.drawText(ctx, `Ping: ${hud.pingMs}`, FPS_OVERLAY_LAYOUT_113C.pingX, FPS_OVERLAY_LAYOUT_113C.pingY + baselineShift, opts)
    hud.font.drawText(ctx, `Video: ${hud.videoMode}`, FPS_OVERLAY_LAYOUT_113C.videoX, FPS_OVERLAY_LAYOUT_113C.videoY + baselineShift, opts)
    if (hud.fpsMode === 'full') {
      const s = hud.fpsExtendedStats
      const extLines = [
        `GFX Memory->${s?.gfxMemory ?? 0}`,
        `COF Memory->${s?.cofMemory ?? 0} of ${s?.cofMemoryMax ?? 0}`,
        `Sprite Cache Memory->${s?.spriteCacheMemory ?? 0} of ${s?.spriteCacheMemoryMax ?? 0}`,
        `Async Files->${s?.asyncFiles ?? 0}`,
        `CelData Cache Memory->${s?.celDataCacheMemory ?? 0} of ${s?.celDataCacheMemoryMax ?? 0}`,
      ]
      for (let i = 0; i < extLines.length; i += 1) {
        const y = FPS_OVERLAY_LAYOUT_113C.extendedBaseY + i * FPS_OVERLAY_LAYOUT_113C.extendedStepY + baselineShift
        hud.font.drawText(ctx, extLines[i]!, FPS_OVERLAY_LAYOUT_113C.extendedX, y, opts)
      }
    }
  }
  if (!hud.chatOverlayMessages || hud.chatOverlayMessages.length === 0) return
  if (hud.worldPanels.escapeMenuOpen) return
  // D2Client.dll 0x6FB2ECCC..0x6FB2ECDA: caller ONLY hides chat overlay when Message Log UI 0x18 is open
  // (NOT when both left and right panels are open during shop/stash/trade).
  if (hud.leftPanel === 'msg') return

  const activeMsgs = hud.chatOverlayMessages.filter(
    (m) => m.text && (m.expireAtMs === undefined || m.expireAtMs > nowMs),
  )
  if (activeMsgs.length === 0) return

  const layout = computeChatOverlayLayout113c({
    screenWidth,
    leftPanelOpen: hud.leftPanel !== 'none',
    rightPanelOpen: hud.rightPanel !== 'none',
    hasTopLeftPortraits: hud.hasVisibleTopLeftPortraits(),
  })

  const measureFn = (s: string) => hud.font.measureText(s, 'fontingamechat')
  const allLines = activeMsgs.flatMap((msg) =>
    wrapChatText113c(msg.text, measureFn, layout.maxWrapWidth, msg.color ?? 0).map((line, wrapIndex) => ({ ...line, key: `${msg.createdAtMs ?? ''}|${msg.text}|${wrapIndex}` })),
  )
  if (allLines.length === 0) return

  const visibleStart = Math.max(0, allLines.length - CHAT_OVERLAY_MAX_ACTIVE_LINES)
  const glide = chatOverlayGlide(hud).update(allLines.map((l) => l.key), visibleStart, allLines.length - visibleStart, CHAT_OVERLAY_LINE_HEIGHT, nowMs)
  const firstDrawn = Math.max(0, visibleStart - Math.ceil(Math.max(0, glide) / CHAT_OVERLAY_LINE_HEIGHT))

  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  ctx.save()
  if (glide !== 0) {
    ctx.beginPath()
    ctx.rect(0, layout.startY - 14, screenWidth, CHAT_OVERLAY_MAX_ACTIVE_LINES * CHAT_OVERLAY_LINE_HEIGHT + 2)
    ctx.clip()
  }
  for (let i = firstDrawn; i < allLines.length; i++) {
    const line = allLines[i]!
    const lineY = layout.startY + (i - visibleStart) * CHAT_OVERLAY_LINE_HEIGHT + glide
    const bgX = layout.startX - 5
    const bgY = lineY - 14
    const bgW = Math.max(20, line.width) + 10
    const bgH = 16
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
    ctx.fillRect(bgX, bgY, bgW, bgH)

    const colorName = (D2_COLOR_INDEX_TO_NAME[line.color] ?? 'white') as D2ColorCode
    hud.font.drawText(ctx, line.text, layout.startX, lineY, {
      font: 'fontingamechat',
      color: colorName,
      align: 'left',
      lang,
    })
  }
  ctx.restore()
}

/**
 * D2Client.dll `0x6fb20140` (`CHAT_DrawChatInputBox`) & `0x6fb1ef20` (`CHAT_DrawCursor`):
 * - Box rect: `left = 127` (`0x7f`), `top = screenHeight - 103` (`-0x67`),
 *   `right = screenWidth - 128` (`-0x80`, so `width = screenWidth - 255`),
 *   `bottom = top + 47` (`screenHeight - 56`, so `height = 47`).
 * - Drawn via `D2GFX_DrawFilledRect(127, screenHeight - 103, screenWidth - 128, screenHeight - 56, 0, 1)`
 *   (translucent black fill, no border stroke, no "Say:" prefix).
 * - Typed buffer word-wrapped in `fontingamechat` (`SetFont(13)` at `0x6FB2014E`, `0x6FB20CC6`, `color = 'white'`) to `maxWrapW = screenWidth - 265` (`-0x109`)
 *   across up to 3 lines (`lineIdx = 0..2`), drawn at `x = 131` (`0x83`), `y = screenHeight - 88 + lineIdx * 15`.
 * - Blinking underscore cursor `0x0D4C` (`"_"`, `500ms` ON / `100ms` OFF) drawn at
 *   `x = 131 + lastLineWidth`, `y = screenHeight - 88 + lastLineIdx * 15` in `fontingamechat` white.
 */
export function renderChatInputBox(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  screenWidth: number,
  screenHeight: number,
  nowMs: number,
): void {
  if (typeof document !== 'undefined') {
    const domInput = document.getElementById('d2-ingame-chat-input') as HTMLInputElement | null
    if (domInput && domInput.dataset.d2Synced === '1') {
      hud.chatInputOpen = !domInput.hidden
      hud.chatInputText = domInput.value
    }
  }
  // D2Client.dll 0x6FB20267..0x6FB20379: auto-close chat input UI & clear DOM edit box when disconnecting ([0x6FBCC3A4] != 0).
  if (hud.disconnecting) {
    const wasOpen = hud.chatInputOpen
    hud.chatInputOpen = false
    hud.chatInputText = ''
    if (wasOpen) {
      hud.onCloseChatInput?.()
    }
    return
  }
  if (!hud.chatInputOpen || hud.worldPanels.escapeMenuOpen) return

  const barOffsetX = screenWidth > 800 ? Math.floor((screenWidth - 800) / 2) : 0
  const boxLeft = barOffsetX + 127
  const boxTop = screenHeight - 103
  const boxRight = screenWidth - barOffsetX - 128
  const boxWidth = Math.max(120, boxRight - boxLeft)
  const boxHeight = 47

  ctx.save()
  // 0x6fb2025b: D2GFX_DrawFilledRect(127, screenHeight - 103, screenWidth - 128, screenHeight - 56, 0, 1)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
  ctx.fillRect(boxLeft, boxTop, boxWidth, boxHeight)
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath()
    ctx.rect(boxLeft, boxTop, boxWidth, boxHeight)
    ctx.clip()
  }

  const maxWrapW = Math.max(100, boxWidth - 10)
  const lang: TblLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  const measureFn = (s: string) => hud.font.measureText(s, 'fontingamechat')

  // D2Client.dll 0x6FB203D5..0x6FB20415: wrap EVERY line (including line 2) to boxWidth - 10,
  // and clip at edi >= 0x2D (3 lines max) so long input never overflows past the right edge of the box.
  const rawText = hud.chatInputText ?? ''
  const lines: string[] = []
  let rem = rawText
  for (let lineIdx = 0; lineIdx < 3; lineIdx++) {
    if (measureFn(rem) <= maxWrapW) {
      lines.push(rem)
      rem = ''
      break
    }
    let fitLen = 1
    while (fitLen < rem.length && measureFn(rem.slice(0, fitLen + 1)) <= maxWrapW) {
      fitLen++
    }
    const lastSpaceIdx = rem.lastIndexOf(' ', fitLen)
    if (lastSpaceIdx > 0) {
      lines.push(rem.slice(0, lastSpaceIdx))
      rem = rem.slice(lastSpaceIdx + 1)
    } else {
      lines.push(rem.slice(0, fitLen))
      rem = rem.slice(fitLen)
    }
  }
  if (lines.length === 0) {
    lines.push('')
  }

  const textX = boxLeft + 4
  const baseLine0Y = screenHeight - 88
  for (let i = 0; i < lines.length; i++) {
    const lineStr = lines[i]!
    if (lineStr.length > 0) {
      hud.font.drawText(ctx, lineStr, textX, baseLine0Y + i * 15, {
        font: 'fontingamechat',
        color: 'white',
        align: 'left',
        lang,
      })
    }
  }

  // 0x6fb1ef20 (`CHAT_DrawCursor`): 500ms ON (`0x1f4`) / 100ms OFF (`0x64`), `.tbl` `0x0D4C` ("_")
  const lastLineIdx = lines.length - 1
  const lastLineText = lines[lastLineIdx] ?? ''
  const lastLineWidth = lastLineText.length > 0 ? measureFn(lastLineText) : 0
  const cursorVisible = Math.floor(Math.max(0, nowMs)) % 600 < 500
  if (cursorVisible) {
    hud.font.drawText(ctx, '_', textX + lastLineWidth, baseLine0Y + lastLineIdx * 15, {
      font: 'fontingamechat',
      color: 'white',
      align: 'left',
      lang,
    })
  }
  ctx.restore()
}

const CURSOR_LAYER_PAINTED_MARKER = '1'

interface CursorCanvasSizeCache {
  width: number
  height: number
  observed: boolean
}

interface CursorLayerScalarState {
  canvas: HTMLCanvasElement | null
  mouseX: number
  mouseY: number
  frameX: number
  frameY: number
  tradeMode: string
  heldItemId: string | number
  d2rIconRevision: number
  clientW: number
  clientH: number
  dpr: number
  profileW: number
  profileH: number
  maxRenderDpr: number
}

const cursorCanvasSizeCaches = new WeakMap<HTMLCanvasElement, CursorCanvasSizeCache>()
const cursorLayerStates = new WeakMap<HudContext, CursorLayerScalarState>()
const scratchCursorCssSize = { width: 0, height: 0 }

function readCursorCanvasCssSize(
  canvas: HTMLCanvasElement,
  forceRead: boolean,
): { readonly width: number; readonly height: number } {
  if (typeof ResizeObserver === 'undefined') {
    scratchCursorCssSize.width = canvas.clientWidth || 0
    scratchCursorCssSize.height = canvas.clientHeight || 0
    return scratchCursorCssSize
  }
  let entry = cursorCanvasSizeCaches.get(canvas)
  if (entry === undefined) {
    entry = {
      width: canvas.clientWidth || 0,
      height: canvas.clientHeight || 0,
      observed: false,
    }
    cursorCanvasSizeCaches.set(canvas, entry)
    try {
      const target = entry
      const observer = new ResizeObserver((entries) => {
        const last = entries[entries.length - 1]
        if (!last) return
        target.width = Math.round(last.contentRect.width)
        target.height = Math.round(last.contentRect.height)
        target.observed = true
      })
      observer.observe(canvas)
      entry.observed = true
    } catch {
      entry.observed = false
    }
    return entry
  }
  if (!entry.observed || forceRead) {
    entry.width = canvas.clientWidth || 0
    entry.height = canvas.clientHeight || 0
  }
  return entry
}

/**
 * #940 R3: repaints the dedicated cursor layer (`#d2-cursor-canvas`) — sizing,
 * clear and docking transform mirror the HUD canvas paint in `render()`, then
 * the cursor sprite is drawn alone.
 */
export function renderCursorLayer(hud: HudContext, nowMs: number): void {
  const canvas = hud.cursorCanvas
  if (canvas === null) return
  // `syncCursorMode` first so a trade/identify flip enters the signature below.
  hud.syncCursorMode(nowMs)
  const cursorInfo = hud.cursor.getCurrentFrame(nowMs)
  const heldItem = hud.inventory.cursorItem
  const d2rSvcForRev = resolveHudD2rUiService(hud)
  const d2rIconRevision = d2rSvcForRev === null ? 0 : d2rSvcForRev.getUiRevision()
  const mouseX = hud.mouseX
  const mouseY = hud.mouseY
  const frameX = cursorInfo.frame?.x ?? -1
  const frameY = cursorInfo.frame?.y ?? -1
  const tradeMode = hud.cursor.tradeCursorMode ?? ''
  const heldItemId: string | number = heldItem === null ? '' : heldItem.id
  const profile = hud.viewportProfile
  const profileW = profile.width
  const profileH = profile.height
  const maxRenderDpr = hud.maxRenderDpr
  const hasWindow = typeof window !== 'undefined'
  const rawDeviceDpr = hasWindow && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1
  let prev = cursorLayerStates.get(hud)
  const dprChanged = prev !== undefined && prev.dpr !== rawDeviceDpr
  const size = readCursorCanvasCssSize(canvas, dprChanged)
  const clientW = size.width
  const clientH = size.height
  if (
    hud.lastCursorLayerSignature !== null &&
    prev !== undefined &&
    prev.canvas === canvas &&
    prev.mouseX === mouseX &&
    prev.mouseY === mouseY &&
    prev.frameX === frameX &&
    prev.frameY === frameY &&
    prev.tradeMode === tradeMode &&
    prev.heldItemId === heldItemId &&
    prev.d2rIconRevision === d2rIconRevision &&
    prev.clientW === clientW &&
    prev.clientH === clientH &&
    prev.dpr === rawDeviceDpr &&
    prev.profileW === profileW &&
    prev.profileH === profileH &&
    prev.maxRenderDpr === maxRenderDpr
  ) {
    return
  }
  if (prev === undefined) {
    prev = {
      canvas,
      mouseX,
      mouseY,
      frameX,
      frameY,
      tradeMode,
      heldItemId,
      d2rIconRevision,
      clientW,
      clientH,
      dpr: rawDeviceDpr,
      profileW,
      profileH,
      maxRenderDpr,
    }
    cursorLayerStates.set(hud, prev)
  } else {
    prev.canvas = canvas
    prev.mouseX = mouseX
    prev.mouseY = mouseY
    prev.frameX = frameX
    prev.frameY = frameY
    prev.tradeMode = tradeMode
    prev.heldItemId = heldItemId
    prev.d2rIconRevision = d2rIconRevision
    prev.clientW = clientW
    prev.clientH = clientH
    prev.dpr = rawDeviceDpr
    prev.profileW = profileW
    prev.profileH = profileH
    prev.maxRenderDpr = maxRenderDpr
  }
  hud.lastCursorLayerSignature = CURSOR_LAYER_PAINTED_MARKER
  const rawCtx = canvas.getContext('2d')
  if (!rawCtx) return
  const ctx = hud.ensureCanvas2DContext(rawCtx)
  const winW = hasWindow && window.innerWidth ? window.innerWidth : profileW
  const winH = hasWindow && window.innerHeight ? window.innerHeight : profileH
  const cssW = Math.max(320, clientW || winW)
  const cssH = Math.max(240, clientH || winH)
  const dpr = crispHudDpr(cssW, cssH, profile, maxRenderDpr)
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  } else {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, targetW, targetH)
  }
  if (canvas.style) {
    canvas.style.display = 'block'
  }
  const { uiScale, offsetX, offsetY } = computeDockingLayout(cssW, cssH, dpr, profile)
  ctx.imageSmoothingEnabled = false
  ctx.save()
  ctx.translate(Math.round(offsetX * dpr), Math.round(offsetY * dpr))
  ctx.scale(uiScale * dpr, uiScale * dpr)
  const origCursorImages = hud.images
  const useHdCursorUi = d2rSvcForRev !== null && d2rSvcForRev.isActive()
  if (useHdCursorUi) {
    hud.images = createResolvedHudImagesMap(origCursorImages, d2rSvcForRev) as Map<string, HTMLImageElement>
  }
  try {
    withD2rHdSheetDrawImage(ctx, useHdCursorUi, () => {
      hud.renderCursor(ctx, nowMs)
    })
  } finally {
    if (useHdCursorUi) hud.images = origCursorImages
  }
  ctx.restore()
}

/**
 * #940 R3: shows/clears the dedicated cursor layer.
 */
export function setCursorLayerActive(hud: HudContext, active: boolean): void {
  const canvas = hud.cursorCanvas
  if (canvas === null) return
  if (active) return
  hud.lastCursorLayerSignature = null
  const rawCtx = canvas.getContext('2d')
  if (rawCtx) {
    rawCtx.setTransform(1, 0, 0, 1, 0, 0)
    rawCtx.clearRect(0, 0, canvas.width, canvas.height)
  }
  if (canvas.style) {
    canvas.style.display = 'none'
  }
}

/**
 * #1970: on touch there is no hovering pointer, so the gauntlet cursor is hidden unless it
 * carries meaning (held item, identify / trade / repair cursor modes).
 */
export function isTouchCursorHidden(hud: HudContext): boolean {
  return (
    hud.touchControls.enabled &&
    !hud.inventory.cursorItem &&
    !hud.inventory.isIdentifyMode() &&
    hud.pendingIdentifyScrollId === null &&
    hud.worldPanels.vendorTradeState === 'idle'
  )
}

/**
 * Renders the authentic animated hand cursor, `buysell.dc6` trade/repair/identify cursor, or held cursorItem at cursor hotspot.
 */
export function renderCursor(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  nowMs: number = performance.now(),
): void {
  hud.syncCursorMode(nowMs)
  if (isTouchCursorHidden(hud)) return
  const cursorAtlas = hud.images.get('cursorAtlas') ?? hud.images.get('cursorHand') ?? null
  const heldItem = hud.inventory.cursorItem
    ? {
        atlas: hud.images.get('itemsAtlas') ?? null,
        rect:
          resolveItemSpriteRect(
            hud.inventory.cursorItem,
            hasAnyOwnKey(hud.itemRects) ? hud.itemRects : BAKED_UI_MANIFEST.itemRects,
          ) ?? null,
        ethereal: isUiItemEthereal(hud.inventory.cursorItem),
        item: hud.inventory.cursorItem,
      }
    : null

  hud.cursor.render(
    ctx,
    cursorAtlas,
    nowMs,
    heldItem && heldItem.atlas && heldItem.rect
      ? {
          atlas: heldItem.atlas,
          rect: heldItem.rect,
          ethereal: heldItem.ethereal,
          item: heldItem.item,
        }
      : null,
  )
}
