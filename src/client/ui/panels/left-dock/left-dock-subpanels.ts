import type { WorldPanelsContext } from '../../world-panels-context.ts'
import type { D2FontRenderer, D2ColorCode, D2FontName } from '../../font.ts'
import { resolveItemSpriteRect, type InventoryPanel } from '../../inventory.ts'
import { drawResolvedItemIcon } from '../../item-icon-renderer.ts'
import { lookupTbl, requireTbl } from '../../../i18n/lang.ts'
import { BAKED_UI_MANIFEST } from '../../../../common/items/baked-ui-meta.ts'
import {
  D2_COLOR_INDEX_TO_NAME,
  resolveChatTblIndex,
  wrapChatText113c,
  type WrappedChatLine113c,
} from '../../../../common/chat/chat-113c.ts'
import { drawStoneBoxFrame } from '../npc-dialog-menu.ts'
import {
  type WorldPanelType,
  STONE_BOX_BG_FILL,
  ACT_TAB_LAYOUT,
  CLASSIC_WAYPOINT_TAB_LAYOUT,
  type UseItemPanelKind,
  isUseItemPanel,
  USE_ITEM_LAYOUT,
  USE_ITEM_INSTRUCTION_TBL,
  USE_ITEM_BUTTON_TBL,
  wrapUseItemText,
} from '../panel-layout-constants.ts'

export function drawActTabsImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  _font: D2FontRenderer,
  tabsImg?: HTMLImageElement | null,
  classicTabsImg?: HTMLImageElement | null,
): void {
  const validTabsImg = this.assertValidUiImage(tabsImg, 'actTabsImg')
  const useClassicSheet = Boolean(
    !this.gameExpansion &&
      classicTabsImg &&
      classicTabsImg.complete !== false &&
      (classicTabsImg.naturalWidth ?? 0) > 0,
  )
  const tabSheet = useClassicSheet ? classicTabsImg! : validTabsImg
  const tabFrameW = useClassicSheet ? CLASSIC_WAYPOINT_TAB_LAYOUT.frameWidth : ACT_TAB_LAYOUT.frameWidth
  const tabFrameH = useClassicSheet ? CLASSIC_WAYPOINT_TAB_LAYOUT.height : ACT_TAB_LAYOUT.height
  const tabOffsets = this.gameExpansion
    ? ACT_TAB_LAYOUT.offsets
    : CLASSIC_WAYPOINT_TAB_LAYOUT.offsets
  // 1.13c (`0x6FB5B0EF..0x6FB5B135`): only acts reached in this difficulty get a tab (max 4 in Classic, 5 in Expansion).
  const maxTabs = this.gameExpansion ? ACT_TAB_LAYOUT.count : CLASSIC_WAYPOINT_TAB_LAYOUT.count
  const visibleCount = Math.min(maxTabs, this.visibleActTabCount())
  if (this.selectedActTab > visibleCount) {
    this.selectedActTab = visibleCount
    this.selectedQuestIdx = -1
  }
  for (let i = 0; i < visibleCount; i++) {
    const act = i + 1
    const active = this.selectedActTab === act
    const frameIdx = active ? i * 2 : i * 2 + 1
    const sx = frameIdx * tabFrameW
    const tx = ox + (tabOffsets[i] ?? (ACT_TAB_LAYOUT.startXOffset + i * ACT_TAB_LAYOUT.strideX))
    ctx.drawImage(
      tabSheet,
      sx,
      0,
      tabFrameW,
      tabFrameH,
      tx,
      oy + ACT_TAB_LAYOUT.topYOffset,
      tabFrameW,
      tabFrameH,
    )
  }
}

export function drawWrappedTextImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  maxLines = 10,
  fontName: D2FontName = 'fontformal12',
  color: D2ColorCode = 'white',
): void {
  const paragraphs = text.split(/\r?\n/)
  let curY = y
  let linesDrawn = 0

  for (const p of paragraphs) {
    if (linesDrawn >= maxLines) break
    const rawTokens = p.match(/\s*[\x21-\xff]+|\s*[^\s\x21-\xff]/g) ?? []
    let line = ''
    for (const rawToken of rawTokens) {
      const trimmed = rawToken.trimStart()
      const candidate = line ? `${line}${rawToken.startsWith(' ') ? ' ' : ''}${trimmed}` : trimmed
      if (line && font.measureText(candidate, fontName) > maxW) {
        if (linesDrawn + 1 >= maxLines) {
          const truncated = line.slice(0, Math.max(0, line.length - 2)) + '...'
          font.drawText(ctx, truncated, x, curY, { font: fontName, color })
          return
        }
        font.drawText(ctx, line, x, curY, { font: fontName, color })
        linesDrawn++
        curY += lineH
        line = trimmed
      } else {
        line = candidate
      }
      while (line && font.measureText(line, fontName) > maxW && line.length > 1) {
        let splitIdx = 1
        while (splitIdx < line.length && font.measureText(line.slice(0, splitIdx + 1), fontName) <= maxW) {
          splitIdx++
        }
        if (linesDrawn + 1 >= maxLines) {
          const truncated = line.slice(0, Math.max(1, splitIdx - 2)) + '...'
          font.drawText(ctx, truncated, x, curY, { font: fontName, color })
          return
        }
        font.drawText(ctx, line.slice(0, splitIdx), x, curY, { font: fontName, color })
        linesDrawn++
        curY += lineH
        line = line.slice(splitIdx)
      }
    }
    if (line && linesDrawn < maxLines) {
      font.drawText(ctx, line, x, curY, { font: fontName, color })
      linesDrawn++
      curY += lineH
    }
  }
}

/**
 * D2Client.dll `useitem.cpp` draw (`0x6fb4f460` + item `0x6fb4fb00`), see {@link USE_ITEM_LAYOUT}.
 * Coordinates are absolute (left-dock local) screen coordinates.
 */
export function drawUseItemPanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  panel: UseItemPanelKind,
  fontRenderer: D2FontRenderer | null | undefined,
  assets:
    | {
        horadricBgImg?: HTMLImageElement | null | undefined
        upgradeBgImg?: HTMLImageElement | null | undefined
        buySellBtnImg?: HTMLImageElement | null | undefined
        itemsAtlasImg?: HTMLImageElement | null | undefined
      }
    | undefined,
): void {
  if (!fontRenderer) throw new Error(`useitem panel '${panel}' requires a D2FontRenderer (font16)`)
  const L = USE_ITEM_LAYOUT

  // 1. Inset: menu\horadricback (mode 0) or menu\upgrade (mode 1), bottom-left anchored at (105, 270).
  const insetImg = this.assertValidUiImage(
    panel === 'orifice'
      ? assets?.horadricBgImg !== undefined
        ? assets.horadricBgImg
        : this.getHoradricBgImage()
      : assets?.upgradeBgImg !== undefined
        ? assets.upgradeBgImg
        : this.getUpgradeBgImage(),
    panel === 'orifice' ? 'horadricBgImg' : 'upgradeBgImg',
  )
  ctx.drawImage(insetImg, L.inset.x, L.inset.bottomY - L.inset.height, L.inset.width, L.inset.height)

  // 2. buysellbtn buttons (frame 16 checkmark / frame 10 close, +1 while pressed).
  const btnImg = this.assertValidUiImage(
    assets?.buySellBtnImg !== undefined ? assets.buySellBtnImg : this.getBuySellBtnImage(),
    'buySellBtnImg',
  )
  for (let i = 0; i < L.buttons.length; i++) {
    const b = L.buttons[i]!
    const frame = b.frame + (this.pressedUseItemButton === i ? 1 : 0)
    ctx.drawImage(btnImg, frame * 32, 0, 32, 32, b.drawX, b.drawY - 32, 32, 32)
  }

  // 3. Button hover label (D2GFX #10014 TRANS75 black box + font16 white text).
  const hovered = this.hoveredUseItemButton
  if (hovered !== null) {
    const b = L.buttons[hovered]!
    const label = requireTbl(USE_ITEM_BUTTON_TBL[panel][hovered], this.lang)
    const meta = fontRenderer.getFontMeta('font16')
    if (!meta) throw new Error('useitem button label requires font16 metrics (D2Win #10083 nHeight)')
    const w = fontRenderer.measureText(label, 'font16')
    const half = Math.trunc(w / 2)
    const x1 = b.drawX - half + 10
    const y1 = b.drawY - meta.lineHeight - 42
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(x1, y1, w + 12, meta.lineHeight + 6)
    fontRenderer.drawText(ctx, label, b.drawX - half + 16, b.drawY - 38, { font: 'font16', color: 'white' })
  }

  // 4. Mode-1 instruction text (Charsi / Larzuk / Anya), font16 gold, wrapped at 300 px.
  if (panel !== 'orifice') {
    const text = requireTbl(USE_ITEM_INSTRUCTION_TBL[panel], this.lang)
    const lines = wrapUseItemText(fontRenderer, text, L.text.wrapWidth)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const w = fontRenderer.measureText(line, 'font16')
      fontRenderer.drawText(ctx, line, L.text.centerX - Math.trunc(w / 2), L.text.firstBaselineY + i * L.text.lineStep, {
        font: 'font16',
        color: 'gold',
      })
    }
  }

  // 5. Placed item (`D2Client.dll 0x6FB4FB2D..0x6FB4FC18`): drawn ONLY when state === 2 (hidden during state 3
  //    confirmation wait), 1:1 at x = 167 - (w >> 1), y = 106 + (h < 112 ? (114 - h) >> 1 : 0) via DrawItemGfx
  //    with NO socket overlay.
  const item = this.questRewardItem
  if (item && !this.itemAcceptWaiting) {
    const rect = resolveItemSpriteRect(item, BAKED_UI_MANIFEST.itemRects)
    if (!rect) throw new Error(`useitem panel: no baked inventory sprite for item code '${item.code}'`)
    const atlasImg = this.assertValidUiImage(
      assets?.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
      'itemsAtlasImg',
    )
    const dx = L.item.centerX - (rect.w >> 1)
    const dy = L.item.top + (rect.h < L.item.tallThreshold ? (L.item.boxH - rect.h) >> 1 : 0)
    drawResolvedItemIcon(ctx, item, dx, dy, rect.w, rect.h, atlasImg, rect)
  }

  // 6. State 3: wait popup [0x6FBBB224] created by the confirm (D2Client.dll 0x6FB4F853..0x6FB4F8C3)
  //    via 0x6FB53E40(0x96, 0x82, cb=0x6FB4F430, ...) storing [esi+0x24]=150, [esi+0x28]=130, with the
  //    single line TBL 0x0D19 ("Waiting for confirmation of transaction...") and no button.
  if (this.itemAcceptWaiting) {
    const waitText = requireTbl('string#3353', this.lang)
    const measuredW =
      typeof fontRenderer.measureText === 'function' ? fontRenderer.measureText(waitText, 'font16') : waitText.length * 10
    const boxW = Math.min(Math.max(300, Math.ceil(measuredW) + 36), Math.max(300, this.viewportWidth - 16))
    const boxH = 72
    const boxX = Math.max(8, Math.min(Math.max(8, this.viewportWidth - boxW - 8), 150))
    const boxY = Math.max(8, Math.min(Math.max(8, this.viewportHeight - boxH - 8), 130))
    const boxPiecesImg = this.getBoxPiecesImage()
    if (boxPiecesImg) {
      drawStoneBoxFrame(ctx, boxX, boxY, boxW, boxH, boxPiecesImg)
    } else {
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
    }
    fontRenderer.drawText(ctx, waitText, boxX + Math.round(boxW / 2), boxY + Math.round(boxH / 2), {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
}

/**
 * Render left-side panels (`merc`, `hire`, `party`, `trade`, `imbue`, `add_sockets`, `personalize`, `orifice`).
 */
export function renderActiveLeftPanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  panelOverride?: WorldPanelType,
  fontRenderer?: D2FontRenderer | null,
  assets?: {
    borderLeftImg?: HTMLImageElement | null | undefined
    boxPiecesImg?: HTMLImageElement | null | undefined
    focus16Img?: HTMLImageElement | null | undefined
    textSlidImg?: HTMLImageElement | null | undefined
    horadricBgImg?: HTMLImageElement | null | undefined
    upgradeBgImg?: HTMLImageElement | null | undefined
    buySellBtnImg?: HTMLImageElement | null | undefined
    mercBgImg?: HTMLImageElement | null | undefined
    invArmorImg?: HTMLImageElement | null | undefined
    invHelmGloveImg?: HTMLImageElement | null | undefined
    invWeaponsImg?: HTMLImageElement | null | undefined
    tradeBgImg?: HTMLImageElement | null | undefined
    tradeBtnImg?: HTMLImageElement | null | undefined
    goldCoinBtnImg?: HTMLImageElement | null | undefined
    partyBgImg?: HTMLImageElement | null | undefined
    partyButtonsImg?: HTMLImageElement | null | undefined
    partyBoxesImg?: HTMLImageElement | null | undefined
    partyBarImg?: HTMLImageElement | null | undefined
    itemsAtlasImg?: HTMLImageElement | null | undefined
    inventory?: InventoryPanel | null | undefined
  },
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const panel = panelOverride ?? this._activePanel
  if (panel === 'none') return

  if (panel === 'hire') {
    this.drawHireMercDialog(ctx, fontRenderer, assets, screenWidth, screenHeight)
    return
  }

  if (panel === 'merc') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawMercenaryPanel(ctx, ox, oy, fontRenderer, assets)
    return
  }

  if (panel === 'trade') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawTradePanel(ctx, ox, oy, fontRenderer, assets, screenWidth, screenHeight)
    return
  }

  if (panel === 'party') {
    const ox = screenWidth <= 640 ? 0 : 80
    const oy = screenWidth <= 640 ? 0 : 60
    this.drawPartyPanel(ctx, ox, oy, fontRenderer, assets)
    return
  }

  if (panel === 'msg') {
    // D2Client.dll 0x6fb2c770 (`MSG_OpenMessageLog`) + 0x6fb53840 (`D2Dialog_Draw`) + 0x6fb17fd0 (`D2TextSlid_Draw`):
    // - Outer D2Dialog stone frame: `x = 5, y = 30, w = screenWidth - 20, h = screenHeight - 130`
    // - Line 0 Title: `.tbl` `0x0FC3` ("Message Log" / "訊息紀錄") centered at `y = 30 + 21 = 51` in `font16` gold (`color = 4`)
    // - Inner D2TextSlid box: `x = 5, y = 65, w = screenWidth - 20, h = screenHeight - 200`
    //   - Text entries wrapped to `boxW - 50` in `font16`, drawn at `x = 5 + 32 = 37`, baseline `y = 65 + 25 + i * 16`
    //   - Scrollbar (`textslid.dc6`): `sliderX = boxX + boxW - 18`, `sliderTopY = boxY + 3` (`68`)
    // - Line 1 Close: `.tbl` `0x1030` ("Close" / "關閉") centered at `y = 51 + (screenHeight - 165) = screenHeight - 114`
    //   in `font16`, `'blue'` (`3`) when hovered else `'white'` (`0`).
    const frameX = 5
    const frameY = 30
    const frameW = Math.max(320, screenWidth - 20)
    const frameH = Math.max(240, screenHeight - 130)
    const boxX = 5
    const boxY = 65
    const boxW = frameW
    const boxH = Math.max(160, screenHeight - 200)
    const isEn = this.lang === 'ENG' || this.language === 'en'

    const boxPiecesImg =
      assets && assets.boxPiecesImg !== undefined ? assets.boxPiecesImg : this.getBoxPiecesImage()
    const textSlidImg =
      assets && assets.textSlidImg !== undefined ? assets.textSlidImg : this.getTextSlidImage()

    if (boxPiecesImg) {
      drawStoneBoxFrame(ctx, frameX, frameY, frameW, frameH, boxPiecesImg, true)
      drawStoneBoxFrame(ctx, boxX, boxY, boxW, boxH, boxPiecesImg, false)
    } else {
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(frameX + 1, frameY, frameW - 2, frameH - 2)
      ctx.strokeStyle = '#6c5838'
      ctx.strokeRect(frameX, frameY, frameW, frameH)
      ctx.strokeRect(boxX, boxY, boxW, boxH)
    }

    const header =
      resolveChatTblIndex(0x0fc3, this.lang) ||
      lookupTbl('strpanel7', this.lang) ||
      (isEn ? 'Message Log' : '訊息紀錄')
    const closeLabel =
      resolveChatTblIndex(0x1030, this.lang) ||
      lookupTbl('strClose', this.lang) ||
      (isEn ? 'Close' : '關閉')
    const font = fontRenderer ?? this.font ?? this.defaultFont

    const drawMsgText = (
      text: string,
      x: number,
      y: number,
      colorCode: D2ColorCode = 'gold',
      align: 'left' | 'center' | 'right' = 'left',
      fontName: D2FontName = this.messageLogDefaultFont,
    ) => {
      if (font && typeof font.drawText === 'function') {
        font.drawText(ctx, text, x, y, {
          font: fontName,
          color: colorCode,
          align,
          lang: isEn ? 'ENG' : 'CHI',
        })
      } else if (typeof ctx.fillText === 'function') {
        ctx.fillText(text, x, y)
      }
    }

    const resolveEntryFont113c = (entryFont: number | D2FontName | undefined): D2FontName => {
      if (entryFont === undefined || entryFont === 0x0e) return this.messageLogDefaultFont
      if (typeof entryFont === 'string') return entryFont
      switch (entryFont) {
        case 0: return 'font8'
        case 1: return 'font16'
        case 2: return 'font30'
        case 3: return 'font42'
        case 6: return 'font6'
        case 8: return 'fontformal12'
        case 9: return 'fontformal10'
        case 10: return 'fontformal11'
        case 11: return 'fontexocet10'
        case 12: return 'fontexocet8'
        case 13: return 'fontingamechat'
        default: return this.messageLogDefaultFont
      }
    }

    // D2Client.dll 0x6FB2C7DF..0x6FB2C82C: Outer D2Dialog Title (0x0FC3) & Close (0x1030) inherit font16 (font 1),
    // while inner D2TextSlid entries default to font 0x0D (`fontingamechat`, `0x6FB2C860`).
    const centerX = frameX + Math.floor(frameW / 2)
    drawMsgText(header, centerX, frameY + 21, 'gold', 'center', 'font16')

    const maxWrapW = Math.max(160, boxW - 50)
    const defaultFontName = this.messageLogDefaultFont
    const allLines: Array<{ readonly line: WrappedChatLine113c; readonly entryIdx: number; readonly fontName: D2FontName }> = []
    const entryCount = Math.min(this.messageLogEntries.length, 0x80)
    for (let entryIdx = 0; entryIdx < entryCount; entryIdx += 1) {
      const entry = this.messageLogEntries[entryIdx]!
      const fontName = resolveEntryFont113c(entry.font)
      const measureFn = (s: string) =>
        font && typeof font.measureText === 'function' ? font.measureText(s, fontName) : s.length * 8
      const wrapped = wrapChatText113c(entry.text, measureFn, maxWrapW, entry.color ?? 0)
      for (const wLine of wrapped) {
        allLines.push({ line: wLine, entryIdx, fontName })
      }
    }

    // D2Client.dll 0x6FB17E59 (`[0x180766] = 14`), `0x6FB17E31` (`[0x18076A] = 2`), `0x6FB18187..0x6FB1819B`:
    // `y = boxY + 25 + lineIdx * 14 + entryIdx * entrySpacing` (equals `i * 16` for single-line entries).
    const lineStep = 14
    const entrySpacing = this.messageLogEntrySpacing
    const maxVisible = Math.max(1, Math.floor((boxH - 32) / Math.max(1, lineStep + entrySpacing)))
    const maxOffset = Math.max(0, allLines.length - maxVisible)
    const clampedOffset = Math.max(0, Math.min(maxOffset, this.messageLogScrollOffset))
    const startIdx = Math.max(0, allLines.length - maxVisible - clampedOffset)
    const visibleSlice = allLines.slice(startIdx, startIdx + maxVisible)

    const textX = boxX + 32
    const firstLineBaselineY = boxY + 25
    let entryTransitions = 0
    let prevEntryIdx = visibleSlice.length > 0 ? visibleSlice[0]!.entryIdx : -1
    for (let i = 0; i < visibleSlice.length; i++) {
      const item = visibleSlice[i]!
      if (i > 0 && item.entryIdx !== prevEntryIdx) {
        entryTransitions += 1
        prevEntryIdx = item.entryIdx
      }
      // D2Client.dll 0x6FB1814C..0x6FB18161: selected entry highlights blue (`color = 3`) when selectable.
      const isSelected = this.messageLogSelectable && this.messageLogSelectedIndex === item.entryIdx
      const colorName: D2ColorCode = isSelected
        ? 'blue'
        : ((D2_COLOR_INDEX_TO_NAME[item.line.color] ?? 'white') as D2ColorCode)
      const baselineY = firstLineBaselineY + i * lineStep + entryTransitions * entrySpacing
      drawMsgText(item.line.text, textX, baselineY, colorName, 'left', item.fontName || defaultFontName)
    }

    // D2Client.dll 0x6FB18047..0x6FB180F8 (`D2TextSlid_Draw` scrollbar using `textslid.dc6`):
    // Up arrow: `9` normal / `11` (`9 + 2`) pressed; Down arrow: `8` normal / `10` (`8 + 2`) pressed.
    const sliderX = boxX + boxW - 18
    const sliderTopY = boxY + 3
    const trackSegments = Math.max(1, Math.floor((boxH - 16) / 12) - 1)
    const downArrowY = sliderTopY + 12 + trackSegments * 12
    const upArrowFrame = this.messageLogPressedArrow === 'up' ? 11 : 9
    const downArrowFrame = this.messageLogPressedArrow === 'down' ? 10 : 8
    if (textSlidImg) {
      const fw = 12
      const fh = 13
      const drawSliderFrame = (frameIdx: number, dx: number, dy: number) => {
        ctx.drawImage(textSlidImg, frameIdx * fw, 0, fw, fh, dx, dy, fw, fh)
      }
      drawSliderFrame(upArrowFrame, sliderX, sliderTopY)
      for (let i = 0; i < trackSegments; i++) {
        drawSliderFrame(13, sliderX, sliderTopY + 12 + i * 12)
      }
      drawSliderFrame(downArrowFrame, sliderX, downArrowY)
      if (allLines.length > maxVisible) {
        const thumbMaxYOffset = Math.max(0, (trackSegments - 3) * 12)
        const thumbRatio = maxOffset > 0 ? startIdx / maxOffset : 1
        const thumbY = sliderTopY + 12 + Math.round(thumbRatio * thumbMaxYOffset)
        drawSliderFrame(16, sliderX - 1, thumbY)
        drawSliderFrame(14, sliderX - 1, thumbY + 12)
        drawSliderFrame(15, sliderX - 1, thumbY + 24)
      }
    }

    // D2Client.dll 0x6FB1832B..0x6FB18423: held-arrow auto-repeat while cursor stays inside arrow rect;
    // increments `[ebx+0x18076e]` and repeats when `counter !== 0 && counter % 10 !== 0`.
    if (this.messageLogPressedArrow !== null && this.lastMouse !== null) {
      const mx = this.lastMouse.x
      const my = this.lastMouse.y
      const inArrowX = mx > sliderX && mx < sliderX + 16
      const inUp = this.messageLogPressedArrow === 'up' && inArrowX && my > sliderTopY && my < sliderTopY + 12
      const inDown = this.messageLogPressedArrow === 'down' && inArrowX && my > downArrowY && my < downArrowY + 12
      if (inUp || inDown) {
        this.messageLogRepeatCounter = (this.messageLogRepeatCounter + 1) >>> 0
        if (this.messageLogRepeatCounter !== 0 && this.messageLogRepeatCounter % 10 !== 0) {
          this.scrollMessageLog(inUp ? 1 : -1)
        }
      }
    }

    // D2Client.dll 0x6fb2c801..0x6fb2c82c & 0x6fb2c8d8: Line 1 "Close" (`0x1030`) in font16 at `y = screenHeight - 114`
    const closeY = frameY + 21 + (screenHeight - 165)
    const closeColor: D2ColorCode = this.messageLogCloseHovered ? 'blue' : 'white'
    drawMsgText(closeLabel, centerX, closeY, closeColor, 'center', 'font16')
    return
  }

  if (isUseItemPanel(panel)) {
    this.drawUseItemPanel(ctx, panel, fontRenderer, assets)
    return
  }
}
