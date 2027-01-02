import type { WorldPanelsContext } from '../../world-panels-context.ts'
import { D2FontRenderer, type D2ColorCode } from '../../font.ts'
import { getLang } from '../../../i18n/lang.ts'
import { drawStoneBoxFrame } from '../npc-dialog-menu.ts'
import { STONE_BOX_BG_FILL } from '../panel-layout-constants.ts'
import {
  CONTROLS_ROW_HEIGHT,
  type ControlsMenuLayout,
  resolveEscapeMenuSettings,
  computeOptionsSubmenuLayout,
  computeControlsMenuLayout,
} from './options-layout.ts'

export function drawOptionsSubmenu(
  hud: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  hudWidth: number,
  hudHeight: number,
  nowMs: number,
  assets: {
    pentSpinImg: HTMLImageElement | null
    font?: D2FontRenderer | undefined
  },
): void {
  const screen = hud.escapeMenuScreen
  if (
    screen !== 'options' &&
    screen !== 'sound' &&
    screen !== 'automap' &&
    screen !== 'video'
  ) {
    return
  }
  const locale = getLang()
  const settings = resolveEscapeMenuSettings(hud)
  const layout = computeOptionsSubmenuLayout(
    screen,
    hudWidth,
    hudHeight,
    hud.optionsSubmenuSelectedIndex,
    nowMs,
    settings,
    locale,
  )
  const font = assets.font ?? new D2FontRenderer()

  // D2Client.dll 0x6FB15230: all Escape & Options menus render directly over the world with NO translucent backdrop box.
  if (layout.titleText && layout.titleY !== undefined) {
    font.drawText(ctx, layout.titleText, layout.centerX, layout.titleY + 31, {
      font: 'font30',
      color: 'white',
      align: 'center',
    })
  }

  for (const row of layout.rows) {
    // D2Client.dll 0x6FB15230 ([row + 0x04] != 0): skip expansion-only rows in Classic mode.
    if (row.expansionOnly && hud.gameExpansion === false) continue
    if (row.rowY === 0) continue
    const isSelected = row.index === layout.selectedIndex
    const rowColor: D2ColorCode = isSelected ? 'gold' : 'gold'
    const textY = row.rowY + Math.round(row.rowHeight / 2) + 9
    const rowDisabled = Boolean(row.disabled) || (screen === 'sound' && Boolean(settings.audioMuted) && Boolean(row.sliderBounds))

    ctx.save()
    // D2Client.dll 0x6FB15321..0x6FB15350: drawMode = 1 (50% translucency) when pfnIsEnabled() == 0.
    if (rowDisabled) {
      ctx.globalAlpha = 0.5
    }

    if (row.centered) {
      font.drawText(ctx, row.label, layout.centerX, textY, {
        font: 'font30',
        color: rowColor,
        align: 'center',
      })
      ctx.restore()
      continue
    }

    // Left label
    font.drawText(ctx, row.label, layout.centerX - 230, textY, {
      font: 'font30',
      color: rowColor,
      align: 'left',
    })

    // OptBar slider (`[centerX - 59 .. centerX + 229]`, dynamic ticks: 21 for Gamma/Sound/Music, 100 for Contrast)
    if (row.sliderBounds) {
      const sb = row.sliderBounds
      const ticks = Math.max(2, sb.steps ?? 21)
      const maxStep = ticks - 1
      const clampedStep = Math.max(0, Math.min(maxStep, sb.stepIndex))
      const innerSpan = Math.max(1, sb.width - 12)
      const sliderDisabled = rowDisabled
      // Track baseline
      ctx.fillStyle = 'rgba(18, 16, 12, 0.88)'
      ctx.fillRect(sb.left, row.rowY + 14, sb.width, 16)
      ctx.strokeStyle = 'rgba(140, 120, 75, 0.7)'
      ctx.strokeRect(sb.left + 0.5, row.rowY + 14.5, sb.width - 1, 15)

      const tickW = ticks > 30 ? Math.max(1, Math.floor(innerSpan / ticks)) : 4
      for (let t = 0; t < ticks; t++) {
        const tx = Math.round(sb.left + 4 + (t * innerSpan) / maxStep)
        const active = t <= clampedStep && !sliderDisabled
        ctx.fillStyle = active ? '#c7b377' : '#4a4436'
        ctx.fillRect(tx, row.rowY + 17, tickW, 10)
      }

      // Slider thumb
      const thumbX = Math.round(sb.left + 2 + (clampedStep * innerSpan) / maxStep)
      ctx.fillStyle = isSelected ? '#e8d28c' : '#b8a264'
      ctx.fillRect(thumbX - 2, row.rowY + 11, 8, 22)
      ctx.strokeStyle = '#18140c'
      ctx.strokeRect(thumbX - 1.5, row.rowY + 11.5, 7, 21)

      if (row.valueText) {
        font.drawText(ctx, row.valueText, sb.left - 12, row.rowY + 27, {
          font: 'font16',
          color: sliderDisabled ? 'gray' : 'white',
          align: 'right',
        })
      }
      ctx.restore()
      continue
    }

    if (row.valueText) {
      font.drawText(ctx, row.valueText, layout.centerX + 230, textY, {
        font: 'font30',
        color: 'white',
        align: 'right',
      })
    }
    ctx.restore()
  }

  if (assets.pentSpinImg) {
    const lp = layout.leftPent
    ctx.drawImage(
      assets.pentSpinImg,
      lp.frame.x,
      lp.frame.y,
      lp.frame.w,
      lp.frame.h,
      lp.x,
      lp.y,
      lp.frame.w,
      lp.frame.h,
    )
    const rp = layout.rightPent
    ctx.drawImage(
      assets.pentSpinImg,
      rp.frame.x,
      rp.frame.y,
      rp.frame.w,
      rp.frame.h,
      rp.x,
      rp.y,
      rp.frame.w,
      rp.frame.h,
    )
  }
}

export function drawControlsMenu(
  hud: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  hudWidth: number,
  hudHeight: number,
  nowMs: number,
  assets: {
    boxPiecesImg?: HTMLImageElement | null | undefined
    textSlidImg?: HTMLImageElement | null | undefined
    focus16Img?: HTMLImageElement | null | undefined
    btnMediumImg?: HTMLImageElement | null | undefined
    font?: D2FontRenderer | undefined
  },
): void {
  const locale = getLang()
  const isEn = locale === 'en'
  const font = assets.font ?? new D2FontRenderer()
  const bindings = hud.controlsDraftBindings ?? resolveEscapeMenuSettings(hud).keyBindings
  const layout = computeControlsMenuLayout(
    hudWidth,
    hudHeight,
    hud.controlsScrollOffset,
    bindings,
    locale,
  )

  // 1. Stone bordered table box
  if (assets.boxPiecesImg && assets.boxPiecesImg.width > 0) {
    drawStoneBoxFrame(
      ctx,
      layout.boxLeft,
      layout.boxTop,
      layout.boxWidth,
      layout.boxHeight,
      assets.boxPiecesImg,
    )
  } else {
    ctx.save()
    ctx.fillStyle = STONE_BOX_BG_FILL
    ctx.fillRect(layout.boxLeft, layout.boxTop, layout.boxWidth, layout.boxHeight)
    ctx.strokeStyle = '#948054'
    ctx.lineWidth = 2
    ctx.strokeRect(layout.boxLeft + 1, layout.boxTop + 1, layout.boxWidth - 2, layout.boxHeight - 2)
    ctx.restore()
  }

  // 2. Column headers & dividers
  const primaryCenterX = Math.trunc((layout.primaryColLeft + layout.primaryColRight) / 2)
  const secondaryCenterX = Math.trunc((layout.secondaryColLeft + layout.secondaryColRight) / 2)

  font.drawText(ctx, isEn ? 'CONFIGURE CONTROLS' : '設定控制項', layout.boxLeft + 18, layout.headerY, {
    font: 'font16',
    color: 'gold',
    align: 'left',
  })
  font.drawText(ctx, isEn ? 'Primary' : '主要按鍵', primaryCenterX, layout.headerY, {
    font: 'font16',
    color: 'gold',
    align: 'center',
  })
  font.drawText(ctx, isEn ? 'Secondary' : '次要按鍵', secondaryCenterX, layout.headerY, {
    font: 'font16',
    color: 'gold',
    align: 'center',
  })

  ctx.save()
  ctx.strokeStyle = 'rgba(148, 128, 84, 0.65)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(layout.listLeft, layout.listTop - 2.5)
  ctx.lineTo(layout.listRight, layout.listTop - 2.5)
  ctx.moveTo(layout.primaryColLeft + 0.5, layout.boxTop + 12)
  ctx.lineTo(layout.primaryColLeft + 0.5, layout.listBottom)
  ctx.moveTo(layout.secondaryColLeft + 0.5, layout.boxTop + 12)
  ctx.lineTo(layout.secondaryColLeft + 0.5, layout.listBottom)
  ctx.stroke()
  ctx.restore()

  // 3. Visible rows
  for (const row of layout.rows) {
    const isRowSelected = row.actionIndex === hud.controlsSelectedRow
    const textY = row.rowTop + 16

    if (isRowSelected) {
      ctx.save()
      ctx.fillStyle = 'rgba(199, 179, 119, 0.16)'
      ctx.fillRect(layout.listLeft, row.rowTop, layout.listRight - layout.listLeft, CONTROLS_ROW_HEIGHT)
      const colLeft =
        hud.controlsSelectedCol === 'primary' ? layout.primaryColLeft : layout.secondaryColLeft
      const colRight =
        hud.controlsSelectedCol === 'primary' ? layout.primaryColRight : layout.secondaryColRight
      ctx.strokeStyle = hud.controlsAwaitingBinding ? '#f5d76e' : 'rgba(199, 179, 119, 0.75)'
      ctx.lineWidth = 1
      ctx.strokeRect(colLeft + 1.5, row.rowTop + 1.5, colRight - colLeft - 3, CONTROLS_ROW_HEIGHT - 3)
      ctx.restore()
    }

    font.drawText(ctx, row.label, layout.listLeft + 6, textY, {
      font: 'font16',
      color: isRowSelected ? 'gold' : 'white',
      align: 'left',
    })

    const awaitingPrimary =
      isRowSelected && hud.controlsAwaitingBinding && hud.controlsSelectedCol === 'primary'
    const awaitingSecondary =
      isRowSelected && hud.controlsAwaitingBinding && hud.controlsSelectedCol === 'secondary'

    if (awaitingPrimary) {
      drawAwaitingFocusSpinner(ctx, font, assets.focus16Img ?? null, primaryCenterX, row.rowTop, nowMs, isEn)
    } else {
      font.drawText(ctx, row.primaryText, primaryCenterX, textY, {
        font: 'font16',
        color: row.primaryCode ? (isRowSelected && hud.controlsSelectedCol === 'primary' ? 'gold' : 'white') : 'gray',
        align: 'center',
      })
    }

    if (awaitingSecondary) {
      drawAwaitingFocusSpinner(ctx, font, assets.focus16Img ?? null, secondaryCenterX, row.rowTop, nowMs, isEn)
    } else {
      font.drawText(ctx, row.secondaryText, secondaryCenterX, textY, {
        font: 'font16',
        color: row.secondaryCode
          ? isRowSelected && hud.controlsSelectedCol === 'secondary'
            ? 'gold'
            : 'white'
          : 'gray',
        align: 'center',
      })
    }
  }

  // 4. Right scrollbar (`textSlid.png`)
  drawControlsScrollbar(ctx, layout.scrollbar, assets.textSlidImg ?? null)

  // 5. Bottom 3 stone buttons (`DEFAULT`, `ACCEPT`, `CANCEL`)
  for (const btn of layout.buttons) {
    const pressed = hud.controlsPressedButtonId === btn.id
    if (assets.btnMediumImg && assets.btnMediumImg.width >= 256) {
      const sx = pressed ? 128 : 0
      ctx.drawImage(
        assets.btnMediumImg,
        sx,
        0,
        128,
        35,
        btn.x,
        btn.y,
        btn.width,
        btn.height,
      )
    } else {
      ctx.save()
      ctx.fillStyle = pressed ? '#2b251c' : '#3d3528'
      ctx.fillRect(btn.x, btn.y, btn.width, btn.height)
      ctx.strokeStyle = '#948054'
      ctx.lineWidth = 2
      ctx.strokeRect(btn.x + 1, btn.y + 1, btn.width - 2, btn.height - 2)
      ctx.restore()
    }
    const labelOffsetX = pressed ? -2 : 0
    const labelOffsetY = pressed ? 2 : 0
    font.drawText(
      ctx,
      btn.label,
      btn.x + Math.trunc(btn.width / 2) + labelOffsetX,
      btn.y + 23 + labelOffsetY,
      {
        font: 'font16',
        color: 'gold',
        align: 'center',
      },
    )
  }
}

function drawAwaitingFocusSpinner(
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  focus16Img: HTMLImageElement | null,
  centerX: number,
  rowTop: number,
  nowMs: number,
  isEn: boolean,
): void {
  if (focus16Img && focus16Img.width >= 160) {
    const frameIdx = Math.floor(Math.max(0, nowMs) / 60) & 7
    ctx.drawImage(focus16Img, frameIdx * 20, 0, 20, 20, centerX - 10, rowTop + 1, 20, 20)
  } else {
    font.drawText(ctx, isEn ? '<Press Key>' : '<請按鍵>', centerX, rowTop + 16, {
      font: 'font16',
      color: 'gold',
      align: 'center',
    })
  }
}

function drawControlsScrollbar(
  ctx: CanvasRenderingContext2D,
  sb: ControlsMenuLayout['scrollbar'],
  textSlidImg: HTMLImageElement | null,
): void {
  const frameW = 12
  const frameH = 13
  if (textSlidImg && textSlidImg.width >= frameW * 17) {
    // Up arrow (frame 9)
    ctx.drawImage(textSlidImg, 9 * frameW, 0, frameW, frameH, sb.x, sb.y, frameW, frameH)
    // Track tiles (frame 13)
    for (let ty = sb.trackTop; ty < sb.trackBottom; ty += frameH) {
      const h = Math.min(frameH, sb.trackBottom - ty)
      ctx.drawImage(textSlidImg, 13 * frameW, 0, frameW, h, sb.x, ty, frameW, h)
    }
    // Down arrow (frame 8)
    ctx.drawImage(textSlidImg, 8 * frameW, 0, frameW, frameH, sb.x, sb.downButtonTop, frameW, frameH)
    // Thumb (frame 16 active / 14 disabled)
    const thumbFrame = sb.maxScroll > 0 ? 16 : 14
    ctx.drawImage(textSlidImg, thumbFrame * frameW, 0, frameW, frameH, sb.x, sb.thumbY, frameW, frameH)
  } else {
    ctx.save()
    ctx.fillStyle = '#1b1812'
    ctx.fillRect(sb.x, sb.y, sb.width, sb.height)
    ctx.strokeStyle = '#7c6b46'
    ctx.strokeRect(sb.x + 0.5, sb.y + 0.5, sb.width - 1, sb.height - 1)
    ctx.fillStyle = '#c7b377'
    ctx.fillRect(sb.x + 1, sb.thumbY, sb.width - 2, frameH)
    ctx.restore()
  }
}
