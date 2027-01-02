import type { HudTradeItemView, WorldPanelsContext } from '../../world-panels-context.ts'
import type { D2FontRenderer } from '../../font.ts'
import {
  drawCursorFootprintPreview113c,
  drawGridItemBackdropCells113c,
  resolveGridItemTintIndex113c,
  type InventoryPanel,
  type UiInventoryItem,
} from '../../inventory.ts'
import { requireTbl } from '../../../i18n/lang.ts'
import { reportMissingArt } from '../../../config/missing-art.ts'
import { drawStoneBoxFrame } from '../npc-dialog-menu.ts'

/**
 * Layout of the 1.13c Trade Invitation / Waiting stone modal (`D2Client.dll` `0x6FB099E0` / `0x6FB09AC0`):
 * Anchored top-center at `(screenWidth / 2, 100)` (`push 0x64; push 0x140` at `0x6FB09A0B` / `0x6FB09AE4`).
 * - `pendingModal === 'wait'`: TBL `#0x0FCB` (`strWaitingForOtherPlayer`) + Cancel `#0x0D48` (`0x4F 0x02`)
 * - `pendingModal === 'request'`: verbatim TBL `#0x0FCA` (`string#4042`) + OK `#0x0D49` (`0x4F 0x03`) + Cancel `#0x0D48` (`0x4F 0x02`)
 */
export function getPendingTradeModalLayoutImpl(
  this: WorldPanelsContext,
  screenWidth: number = this.viewportWidth,
  _screenHeight: number = this.viewportHeight,
): {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly ok: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly cancel: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly waitCancel: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
} {
  const w = 260
  const h = 110
  const x = Math.round(screenWidth / 2 - w / 2)
  const y = 100
  return {
    x,
    y,
    w,
    h,
    ok: { x: x + 30, y: y + h - 34, w: 80, h: 22 },
    cancel: { x: x + w - 110, y: y + h - 34, w: 80, h: 22 },
    waitCancel: { x: x + Math.round((w - 80) / 2), y: y + h - 34, w: 80, h: 22 },
  }
}

export function handlePendingTradeModalClickImpl(
  this: WorldPanelsContext,
  mx: number,
  my: number,
  onClickButton?: ((buttonId: number, complement?: number) => void) | null,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): boolean {
  const mode = this.trade?.pendingModal
  if (mode !== 'wait' && mode !== 'request') return false
  const l = this.getPendingTradeModalLayout(screenWidth, screenHeight)
  const inRect = (r: { x: number; y: number; w: number; h: number }) =>
    mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h
  const insideBox = mx >= l.x && mx <= l.x + l.w && my >= l.y && my <= l.y + l.h
  const fire = onClickButton ?? this.onTradeButtonClick ?? this.onClickButton
  const cancelPendingTrade113c = () => {
    // D2Client.dll 0x6FB098A0 (wait) & 0x6FB09910 (request): play UI sound 2, destroy modal,
    // transition tradeState = 7 with GetTickCount() timestamp (awaiting S2C 0x77 0x0C), send C2S 0x4F 0x02.
    this.onPlayUiSound?.(2)
    if (this.trade) {
      this.trade.pendingModal = null
      this.trade.tradeState = 7
      this.trade.cancelPending = true
      this.trade.cancelStartedAtMs = Date.now()
    }
    fire?.(0x02, 0)
  }
  if (mode === 'wait') {
    // D2Client.dll 0x6FB099E0 (`0x6FB09A01..0x6FB09A06`, `0x6FB09A52`): BOTH Cancel and outside-click bind 0x6FB098A0.
    if (inRect(l.waitCancel) || inRect(l.cancel) || !insideBox) {
      cancelPendingTrade113c()
      return true
    }
    return true
  }
  // mode === 'request' (`0x6FB09AC0`)
  if (inRect(l.ok)) {
    // D2Client.dll 0x6FB09980: play UI sound 2, destroy modal, set tradeState = 3, send C2S 0x4F 0x03.
    this.onPlayUiSound?.(2)
    if (this.trade) {
      this.trade.pendingModal = null
      this.trade.tradeState = 3
    }
    fire?.(0x03, 0)
    return true
  }
  // D2Client.dll 0x6FB09AC0 (`0x6FB09ADA..0x6FB09ADF`, `0x6FB09B53`): BOTH Cancel and outside-click bind 0x6FB09910.
  if (inRect(l.cancel) || !insideBox) {
    cancelPendingTrade113c()
    return true
  }
  return true
}

/**
 * Draw the centered 1.13c Trade Invitation / Waiting stone modal (`D2Client.dll` `0x6fb099e0`):
 * - `pendingModal === 'wait'` (`0x77 0x00`): `"Waiting for other player"` (`strParty9`, `#4104`) + Cancel (`0x4F 0x02`)
 * - `pendingModal === 'request'` (`0x77 0x01`): `"%s wants to trade with you"` (`strParty8`, `#4103`) + OK (`0x4F 0x03`) + Cancel (`0x4F 0x02`)
 */
export function drawPendingTradeModalImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  fontRenderer?: D2FontRenderer | null,
  boxPiecesOverride?: HTMLImageElement | null,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const mode = this.trade?.pendingModal
  if (mode !== 'wait' && mode !== 'request') return
  const font = fontRenderer ?? this.font ?? this.defaultFont
  const l = this.getPendingTradeModalLayout(screenWidth, screenHeight)
  const boxPiecesImg =
    boxPiecesOverride !== undefined ? boxPiecesOverride : this.getBoxPiecesImage()
  if (boxPiecesImg) {
    drawStoneBoxFrame(ctx, l.x, l.y, l.w, l.h, boxPiecesImg)
  } else {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.9)'
    ctx.fillRect(l.x, l.y, l.w, l.h)
    ctx.strokeStyle = '#6c5c40'
    ctx.strokeRect(l.x + 0.5, l.y + 0.5, l.w - 1, l.h - 1)
  }

  // D2Client.dll 0x6FB099E0 (`0x77 0x00`) & 0x6FB09AC0 (`0x77 0x01`):
  // Line 0 displays verbatim `D2LANG_GetStringByReferenceIndex(0x0fcb)` (`strWaitingForOtherPlayer`, #4043) for 'wait',
  // and verbatim `D2LANG_GetStringByReferenceIndex(0x0fca)` (`string#4042`) for 'request' (NO partnerName prepended).
  const rawPrompt =
    mode === 'wait'
      ? requireTbl('strWaitingForOtherPlayer', this.lang)
      : requireTbl('string#4042', this.lang)
  font.drawText(ctx, rawPrompt, l.x + Math.round(l.w / 2), l.y + 34, {
    font: 'font16',
    color: 'white',
    align: 'center',
  })

  const buttons =
    mode === 'wait'
      ? ([[l.waitCancel, 'lowercasecancel']] as const)
      : ([
          [l.ok, 'ok'],
          [l.cancel, 'lowercasecancel'],
        ] as const)
  ctx.strokeStyle = '#6c5c40'
  for (const [rect, key] of buttons) {
    ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1)
    font.drawText(ctx, requireTbl(key, this.lang), rect.x + Math.round(rect.w / 2), rect.y + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
}

/**
 * Draw the authentic Diablo II v1.13c Player-to-Player Trade Screen (`D2Client.dll` `UI_DrawTradeScreen` @ `0x6fb4a410`).
 *
 * Ground Truth References (`D2Client.dll` `0x6fb4a410..0x6fb4a6d8`):
 * - `0x6fb4a41e..0x6fb4a471`: `Panel\trade.dc6` 4-piece 320x432 background at `(ox, oy)`.
 * - `0x6fb4a476..0x6fb4a515`: Partner name at `(ox + 25, oy + 27)` and Self name at `(ox + 25, oy + 242)` (`font16` white, truncated to `<= 112px`).
 * - `0x6fb4a51a..0x6fb4a5e0`: Partner gold right-aligned at `(ox + 292, oy + 27)` and Self gold right-aligned at `(ox + 292, oy + 242)`.
 * - `0x6fb3c8b0` (`.data` `0x6fb81380`): `"Gold"` (`#2215`) centered at `(ox + 187, oy + 27)` and `(ox + 187, oy + 242)`.
 * - `0x6fb4a5e5..0x6fb4a600`: Partner accept indicator (`buysellbtn.dc6` frame 16/17 at `(ox + 275, oy + 170)`, `32x32`).
 * - `0x6fb4a605..0x6fb4a625`: Cancel button (`buysellbtn.dc6` frame 10/11 at `(ox + 275, oy + 384)`, `32x32`).
 * - `0x6fb4a62a..0x6fb4a644`: Self gold coin button (`goldcoinbtn.dc6` frame 0/1 at `(ox + 145, oy + 221)`, `20x18`).
 * - `0x6fb4a649..0x6fb4a6d4`: Self accept checkmark button (`buysellbtn.dc6` frame 16/17 at `(ox + 223, oy + 384)`, `32x32`; red lockout overlay when `acceptDisabled`).
 * - `inventory.txt` `Trade Page 1` / `Trade Page 2`: Partner 10x4 grid at `(ox + 18, oy + 36)` (`290x116`, `29x29` cells) and Self 10x4 grid at `(ox + 18, oy + 252)` (`290x116`, `29x29` cells).
 */
export function drawTradePanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  fontRenderer?: D2FontRenderer | null,
  assets?: {
    borderLeftImg?: HTMLImageElement | null | undefined
    boxPiecesImg?: HTMLImageElement | null | undefined
    tradeBgImg?: HTMLImageElement | null | undefined
    tradeBtnImg?: HTMLImageElement | null | undefined
    buySellBtnImg?: HTMLImageElement | null | undefined
    goldCoinBtnImg?: HTMLImageElement | null | undefined
    itemsAtlasImg?: HTMLImageElement | null | undefined
    inventory?: InventoryPanel | null | undefined
  },
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const font = fontRenderer ?? this.font ?? this.defaultFont

  // If waiting for trade invitation response before the trade window opens, render only the centered stone modal
  if (
    (this.trade?.pendingModal === 'wait' || this.trade?.pendingModal === 'request') &&
    !this.trade?.active
  ) {
    this.drawPendingTradeModal(ctx, font, assets?.boxPiecesImg, screenWidth, screenHeight)
    return
  }

  // 1. 800x600 decorative left border frame
  if (screenWidth > 640 && assets?.borderLeftImg) {
    ctx.drawImage(assets.borderLeftImg, 0, 0)
  }

  // 2. `Panel\trade.dc6` 320x432 stitched background at (ox, oy)
  const tradeBgImg =
    assets && assets.tradeBgImg !== undefined ? assets.tradeBgImg : this.getTradeBgImage()
  if (tradeBgImg) {
    ctx.drawImage(tradeBgImg, ox, oy, 320, 432)
  } else {
    reportMissingArt('ui-panel', 'trade', 'Missing trade panel background trade.dc6')
  }

  const buySellBtnImg =
    assets && assets.buySellBtnImg !== undefined
      ? assets.buySellBtnImg
      : this.getBuySellBtnImage()
  const goldCoinBtnImg =
    assets && assets.goldCoinBtnImg !== undefined
      ? assets.goldCoinBtnImg
      : this.getGoldCoinBtnImage()
  const itemsAtlasImg =
    assets && assets.itemsAtlasImg !== undefined
      ? assets.itemsAtlasImg
      : this.getItemsAtlasImage()

  // 3. Partner & Self names (D2Client.dll 0x6fb4a476..0x6fb4a515: font16 white, truncated to <= 112px)
  const truncate112 = (raw: string): string => {
    let s = raw
    while (s.length > 1 && font.measureText(s, 'font16') > 112) {
      s = s.slice(0, -1)
    }
    return s
  }
  const isEn = this.lang === 'ENG' || this.language === 'en'
  const partnerName = truncate112(
    String(this.trade?.partnerName || (isEn ? 'Partner' : '交易對象')),
  )
  const selfName = truncate112(
    String(this.trade?.selfName || (isEn ? 'Player' : '玩家')),
  )
  font.drawText(ctx, partnerName, ox + 25, oy + 27, {
    font: 'font16',
    color: 'white',
    align: 'left',
  })
  font.drawText(ctx, selfName, ox + 25, oy + 242, {
    font: 'font16',
    color: 'white',
    align: 'left',
  })

  // 4. "Gold" labels (#2215) & gold amounts (D2Client.dll 0x6fb3c8b0 & 0x6fb4a51a..0x6fb4a5e0)
  const labelFont = this.lang === 'CHI' ? 'font8' : 'font6'
  const goldLabel = requireTbl('Gold', this.lang)
  font.drawText(ctx, goldLabel, ox + 187, oy + 27, {
    font: labelFont,
    color: 'white',
    align: 'center',
  })
  font.drawText(ctx, goldLabel, ox + 187, oy + 242, {
    font: labelFont,
    color: 'white',
    align: 'center',
  })

  const partnerGold = Math.max(0, Math.floor(Number(this.trade?.partnerGold ?? 0) || 0))
  const selfGold = Math.max(
    0,
    Math.floor(Number(this.trade?.selfGold ?? this.trade?.myGold ?? 0) || 0),
  )
  font.drawText(ctx, String(partnerGold), ox + 292, oy + 27, {
    font: 'font16',
    color: 'white',
    align: 'right',
  })
  font.drawText(ctx, String(selfGold), ox + 292, oy + 242, {
    font: 'font16',
    color: 'white',
    align: 'right',
  })

  // 5. Self gold coin button (`goldcoinbtn.dc6` frame 0/1, 20x18 at ox + 145, oy + 221)
  if (goldCoinBtnImg) {
    const coinFrame = this.pressedTradeButton === 'gold' ? 1 : 0
    ctx.drawImage(goldCoinBtnImg, 0, coinFrame * 18, 20, 18, ox + 145, oy + 221, 20, 18)
  }

  // 6. Partner 10x4 grid (ox + 18, oy + 36) & Self 10x4 grid (ox + 18, oy + 252), 29x29 cells
  const playerCtx = this.getEffectivePlayerContext()
  const tradeCursorItem = this.activePlayerInventory?.cursorItem ?? null
  const drawTradeGridItems = (
    gridOriginX: number,
    gridOriginY: number,
    items: readonly HudTradeItemView[] | undefined,
  ) => {
    if (!items) return
    for (const rawIt of items) {
      const it: UiInventoryItem = rawIt
      const gx = Math.max(0, Math.min(9, Number(rawIt.gridX ?? rawIt.col ?? 0)))
      const gy = Math.max(0, Math.min(3, Number(rawIt.gridY ?? rawIt.row ?? 0)))
      const gw = Math.max(1, Number(it.invWidth ?? rawIt.w ?? 1))
      const gh = Math.max(1, Number(it.invHeight ?? rawIt.h ?? 1))
      const cellX = gridOriginX + gx * 29
      const cellY = gridOriginY + gy * 29
      const cellW = gw * 29
      const cellH = gh * 29
      const isHovered =
        this.hoveredTradeItem?.item === it ||
        (this.hoveredTradeItem?.item?.id !== undefined &&
          String(this.hoveredTradeItem.item.id) ===
            String(rawIt.id ?? rawIt.itemId))
      const tintIdx = resolveGridItemTintIndex113c(it, playerCtx, {
        isHovered,
        hasCursorItem: tradeCursorItem !== null,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        { x: gridOriginX, y: gridOriginY, cellPx: 29 },
        gx,
        gy,
        gw,
        gh,
        tintIdx,
        this.viewportWidth,
        this.viewportHeight,
      )
      this.drawItemSprite(ctx, it, cellX, cellY, cellW, cellH, itemsAtlasImg, isHovered)
    }
  }
  drawTradeGridItems(ox + 18, oy + 36, this.trade?.partnerItems)
  drawTradeGridItems(ox + 18, oy + 252, this.trade?.selfItems ?? this.trade?.myItems)
  // D2Client.dll 0x6fb45b96..0x6fb45c26: held-item placement preview on the local trade page only
  // (the partner page leaves at 0x6fb45b99).
  drawCursorFootprintPreview113c(
    ctx,
    this.lastMouse,
    { x: ox + 18, y: oy + 252, cols: 10, rows: 4, cellPx: 29 },
    tradeCursorItem,
    ((this.trade?.selfItems ?? this.trade?.myItems ?? []) as readonly any[]).map(rawIt => ({
      item: rawIt as UiInventoryItem,
      col: Math.max(0, Math.min(9, Number(rawIt.gridX ?? rawIt.col ?? 0))),
      row: Math.max(0, Math.min(3, Number(rawIt.gridY ?? rawIt.row ?? 0))),
    })),
    this.lastValidTradeFootprint as never,
    {
      container: 'trade',
      onValidPlacement: (p) => { this.lastValidTradeFootprint = p },
    },
  )

  // 7. Partner accept indicator (`buysellbtn.dc6` frame 16/17 at ox + 275, oy + 170),
  //    Self accept button (`buysellbtn.dc6` frame 16/17 at ox + 223, oy + 384),
  //    and Cancel [X] button (`buysellbtn.dc6` frame 10/11 at ox + 275, oy + 384)
  //    D2Client.dll 0x6fb4a262..0x6fb4a370:
  //    - Partner accepted (`g_bPartnerAccepted != 0`): frame 17 tinted green (`colorTint = 2`, `0x6fabd0e4`).
  //    - Self accept disabled (`g_bAcceptDisabled != 0`): frame 16 tinted red (`colorTint = 1`, `0x6fabd0e4`).
  //    - Self accepted (`g_bSelfAccepted != 0`): frame 17 tinted green (`colorTint = 2`, `0x6fabd0e4`).
  const partnerAccepted = Boolean(this.trade?.partnerAccepted)
  const selfAccepted = Boolean(this.trade?.selfAccepted ?? this.trade?.myAccepted)
  if (buySellBtnImg) {
    const partnerFrame = partnerAccepted ? 17 : 16
    ctx.drawImage(buySellBtnImg, partnerFrame * 32, 0, 32, 32, ox + 275, oy + 170, 32, 32)

    const selfFrame = !this.trade?.acceptDisabled && selfAccepted ? 17 : 16
    ctx.drawImage(buySellBtnImg, selfFrame * 32, 0, 32, 32, ox + 223, oy + 384, 32, 32)

    const cancelFrame = this.pressedTradeButton === 'cancel' ? 11 : 10
    ctx.drawImage(buySellBtnImg, cancelFrame * 32, 0, 32, 32, ox + 275, oy + 384, 32, 32)
  }

  if (partnerAccepted) {
    ctx.fillStyle = 'rgba(0, 200, 0, 0.42)'
    ctx.fillRect(ox + 275, oy + 170, 32, 32)
  }

  // D2Client.dll 0x6fb4a2d3..0x6fb4a370: red lockout overlay when `acceptDisabled`, or green tint when `selfAccepted`
  if (this.trade?.acceptDisabled) {
    ctx.fillStyle = 'rgba(180, 0, 0, 0.55)'
    ctx.fillRect(ox + 223, oy + 384, 32, 32)
  } else if (selfAccepted) {
    ctx.fillStyle = 'rgba(0, 200, 0, 0.42)'
    ctx.fillRect(ox + 223, oy + 384, 32, 32)
  }

  // 8. Button hover tooltips (D2Client.dll 0x6fb09810: cancel #4130, accept #4131, gold #4046 strTradeGoldHowMuch)
  if (this.hoveredTradeButton === 'cancel') {
    const tip = requireTbl('string#4130', this.lang)
    const w = font.measureText(tip, 'font16')
    const bx = ox + 291 - Math.trunc(w / 2) - 6
    const by = oy + 358
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(bx, by, w + 12, 22)
    font.drawText(ctx, tip, ox + 291, by + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  } else if (this.hoveredTradeButton === 'selfAccept') {
    const tip = requireTbl('string#4131', this.lang)
    const w = font.measureText(tip, 'font16')
    const bx = ox + 239 - Math.trunc(w / 2) - 6
    const by = oy + 358
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(bx, by, w + 12, 22)
    font.drawText(ctx, tip, ox + 239, by + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  } else if (this.hoveredTradeButton === 'gold') {
    const tip = requireTbl('strTradeGoldHowMuch', this.lang)
    const w = font.measureText(tip, 'font16')
    const bx = ox + 100 - Math.trunc(w / 2) - 6
    const by = oy + 195
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(bx, by, w + 12, 22)
    font.drawText(ctx, tip, ox + 100, by + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  } else if (this.hoveredTradeButton === 'partnerAccept' && this.trade?.partnerAccepted) {
    const tip = requireTbl('string#4131', this.lang)
    const w = font.measureText(tip, 'font16')
    const bx = ox + 291 - Math.trunc(w / 2) - 6
    const by = oy + 144
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillRect(bx, by, w + 12, 22)
    font.drawText(ctx, tip, ox + 291, by + 16, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }

  if (this.trade?.pendingModal === 'wait' || this.trade?.pendingModal === 'request') {
    this.drawPendingTradeModal(ctx, font, assets?.boxPiecesImg, screenWidth, screenHeight)
  }
}
