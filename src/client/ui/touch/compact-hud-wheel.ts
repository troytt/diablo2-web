/**
 * Bottom-right D2R 6x2 skill wheel, LT/L2 bank switcher, context [A], and skill picker renderer.
 */

import type { D2FontRenderer } from '../font.ts'
import { isAuraSkill } from '../hotkeys.ts'
import {
  drawMobileNineSlice,
  drawMobileSprite,
  drawMobileSpriteFit,
  isMobileHudAtlasReady,
} from '../mobile-hud-sprites.ts'
import {
  drawD2CircularStoneSocket,
  drawD2StoneButton,
  drawD2StonePanelBox,
  isD2ImgReady,
} from './stone-primitives.ts'
import type { TouchControlsContext } from './touch-context.ts'
import type { CompactD2rHudMetrics, CompactD2rHudState } from './touch-types.ts'

type CompactHudMobileColor = 'white' | 'gold' | 'gray' | 'blue' | 'red'

interface CompactHudRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface CompactHudWheelDrawArgs {
  readonly ctx: CanvasRenderingContext2D
  readonly font: D2FontRenderer
  readonly state: CompactD2rHudState
  readonly m: CompactD2rHudMetrics
  readonly mobileAtlas: HTMLImageElement | undefined
  readonly isZh: boolean
  readonly lang: string
  readonly nowMs: number
  readonly isBank2: boolean
  readonly ctrlPnl: HTMLImageElement | undefined
  readonly miniPanelImg: HTMLImageElement | undefined
  readonly btnMediumImg: HTMLImageElement | undefined
  readonly levelSocketImg: HTMLImageElement | undefined
  readonly levelBtnImg: HTMLImageElement | undefined
  readonly gemSocketImg: HTMLImageElement | undefined
  readonly invSheetImg: HTMLImageElement | undefined
  readonly invTab0Img: HTMLImageElement | undefined
  readonly cursorHandImg: HTMLImageElement | undefined
  readonly drawMobileLabel: (
    text: string,
    x: number,
    y: number,
    color: CompactHudMobileColor,
    align?: 'left' | 'center' | 'right',
  ) => void
  readonly caption: (
    rect: CompactHudRect,
    text: string,
    color: CompactHudMobileColor,
    yOffset: number,
  ) => void
  readonly drawIronKeyFallback: (rect: CompactHudRect, active: boolean) => void
  readonly drawSkillSlotIcon: (
    cx: number,
    cy: number,
    r: number,
    skillId: number,
    lowMana: boolean,
    onCooldown: boolean,
  ) => void
}

export function drawCompactD2rSkillWheel(
  touch: TouchControlsContext,
  args: CompactHudWheelDrawArgs,
): void {
  const {
    ctx,
    font,
    state,
    m,
    mobileAtlas,
    isZh,
    lang,
    nowMs,
    isBank2,
    ctrlPnl,
    miniPanelImg,
    btnMediumImg,
    levelSocketImg,
    levelBtnImg,
    gemSocketImg,
    invSheetImg,
    invTab0Img,
    cursorHandImg,
    drawMobileLabel,
    caption,
    drawIronKeyFallback,
    drawSkillSlotIcon,
  } = args
  const hasMobileAtlas = isMobileHudAtlasReady(mobileAtlas)

  // 3. Bottom-Right D2R 6x2 Skill Wheel + Compact LT/L2 Switcher + Context [A] + Weapon Swap [W]
  const showBankPreview = isBank2 || touch.l2HeldPointers.size > 0
  if (showBankPreview) {
    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'panel', m.l2PreviewBar, 1, 0.36)
    } else {
      drawD2StonePanelBox(
        ctx,
        ctrlPnl,
        miniPanelImg,
        m.l2PreviewBar.x,
        m.l2PreviewBar.y,
        m.l2PreviewBar.width,
        m.l2PreviewBar.height,
        '#4fc3f7',
        'rgba(12, 10, 8, 0.88)',
        1.2,
      )
    }
    const inactiveBankOffset = isBank2 ? 0 : 6
    const miniStartX = m.l2PreviewBar.x + 22
    const miniCy = Math.round(m.l2PreviewBar.y + m.l2PreviewBar.height / 2)
    for (let i = 0; i < 6; i++) {
      const miniCx = miniStartX + i * 36
      const miniSlot = touch.resolveWheelSlot(inactiveBankOffset + i, state.hotkeys, lang)
      if (hasMobileAtlas) {
        drawMobileSpriteFit(ctx, mobileAtlas, 'skill', miniCx - 13, miniCy - 14, 26, 27)
        if (miniSlot.skillId >= 0) {
          drawSkillSlotIcon(miniCx, miniCy, 11, miniSlot.skillId, false, false)
          drawMobileSpriteFit(ctx, mobileAtlas, 'skillRim', miniCx - 13, miniCy - 14, 26, 27)
        } else {
          drawMobileSprite(ctx, mobileAtlas, 'plus', miniCx, miniCy, 10, 10, 0.45)
        }
      } else {
        drawD2CircularStoneSocket(
          ctx,
          ctrlPnl,
          gemSocketImg,
          miniCx,
          miniCy,
          13,
          'rgba(18, 15, 11, 0.92)',
        )
        drawSkillSlotIcon(miniCx, miniCy, 13, miniSlot.skillId, false, false)
        ctx.beginPath()
        ctx.arc(miniCx, miniCy, 13, 0, Math.PI * 2)
        ctx.strokeStyle = '#6c5834'
        ctx.lineWidth = 1.2
        ctx.stroke()
      }
    }
  }

  const rightAuraActive =
    state.hotkeys !== undefined &&
    state.hotkeys !== null &&
    state.hotkeys.rightSkillId > 0 &&
    isAuraSkill(state.hotkeys.rightSkillId)
  if (hasMobileAtlas) {
    drawMobileNineSlice(
      ctx,
      mobileAtlas,
      isBank2 || rightAuraActive ? 'pressed' : 'key',
      m.l2PreviewBar.l2Btn,
      1,
      0.45,
    )
  } else {
    drawIronKeyFallback(m.l2PreviewBar.l2Btn, isBank2 || rightAuraActive)
  }
  const handLabel = isBank2 ? (isZh ? '右手 2/2' : 'R-Hand 2/2') : isZh ? '左手 1/2' : 'L-Hand 1/2'
  caption(m.l2PreviewBar.l2Btn, handLabel, isBank2 ? 'blue' : 'white', 24)

  // 5 Satellite Arc Skill Slots (forged pewter bezel + live skill icon or cast-silver `+`)
  const bankOffset = isBank2 ? 6 : 0
  for (const arcSlot of m.wheel.arcSlots) {
    const slotHotkeyIndex = bankOffset + arcSlot.arcIndex
    const slotDesc = touch.resolveWheelSlot(slotHotkeyIndex, state.hotkeys, lang)
    const isPickerTarget = touch.wheelPickerSlotIndex === slotHotkeyIndex
    const lowMana =
      slotDesc.skillId >= 0 && state.hotkeys?.hasEnoughMana
        ? !state.hotkeys.hasEnoughMana(slotDesc.skillId)
        : false
    const onCooldown =
      slotDesc.skillId >= 0 && state.hotkeys?.isSkillOnCooldown
        ? state.hotkeys.isSkillOnCooldown(slotDesc.skillId, nowMs)
        : false
    if (hasMobileAtlas) {
      const sw = arcSlot.r * 2 + 2
      const sh = Math.round((sw * 187) / 181)
      const sx = arcSlot.cx - sw / 2
      const sy = arcSlot.cy - (sh - sw / 2)
      drawMobileSpriteFit(ctx, mobileAtlas, 'skill', sx, sy, sw, sh)
      if (slotDesc.skillId >= 0) {
        drawSkillSlotIcon(arcSlot.cx, arcSlot.cy, arcSlot.r - 3, slotDesc.skillId, lowMana, onCooldown)
        drawMobileSpriteFit(ctx, mobileAtlas, 'skillRim', sx, sy, sw, sh)
      } else {
        drawMobileSprite(ctx, mobileAtlas, 'plus', arcSlot.cx, arcSlot.cy, 17, 17, isPickerTarget ? 0.96 : 0.72)
      }
      if (isPickerTarget || lowMana || onCooldown || isBank2) {
        ctx.beginPath()
        ctx.arc(arcSlot.cx, arcSlot.cy, isPickerTarget || lowMana || onCooldown ? arcSlot.r - 1 : arcSlot.r - 3, 0, Math.PI * 2)
        ctx.strokeStyle = isPickerTarget
          ? '#e6c88a'
          : lowMana
            ? '#e05858'
            : onCooldown
              ? '#c4a86e'
              : 'rgba(154, 198, 236, 0.44)'
        ctx.lineWidth = isPickerTarget ? 2.4 : isBank2 && !lowMana && !onCooldown ? 1.2 : 1.5
        ctx.stroke()
      }
      drawMobileNineSlice(
        ctx,
        mobileAtlas,
        'key',
        { x: arcSlot.cx - 12, y: arcSlot.cy + arcSlot.r - 8, width: 24, height: 15 },
        1,
        0.32,
      )
      drawMobileLabel(slotDesc.keyLabel, arcSlot.cx, arcSlot.cy + arcSlot.r + 3, lowMana ? 'red' : 'white')
    } else {
      drawD2CircularStoneSocket(
        ctx,
        ctrlPnl,
        gemSocketImg,
        arcSlot.cx,
        arcSlot.cy,
        arcSlot.r,
        isPickerTarget ? 'rgba(64, 48, 22, 0.95)' : 'rgba(16, 13, 10, 0.92)',
      )
      if (slotDesc.skillId >= 0) {
        drawSkillSlotIcon(arcSlot.cx, arcSlot.cy, arcSlot.r, slotDesc.skillId, lowMana, onCooldown)
      } else if (isD2ImgReady(levelBtnImg)) {
        const plusFrame = isPickerTarget ? 0 : 2
        ctx.drawImage(
          levelBtnImg,
          plusFrame * 30,
          0,
          30,
          30,
          Math.round(arcSlot.cx - 14),
          Math.round(arcSlot.cy - 14),
          28,
          28,
        )
      } else {
        font.drawText(ctx, '+', arcSlot.cx, arcSlot.cy + 4, {
          font: 'font16',
          color: 'gold',
          align: 'center',
        })
      }
      ctx.beginPath()
      ctx.arc(arcSlot.cx, arcSlot.cy, arcSlot.r, 0, Math.PI * 2)
      ctx.strokeStyle = isPickerTarget
        ? '#ffd54f'
        : lowMana
          ? '#ef5350'
          : onCooldown
            ? '#ffd54f'
            : isBank2
              ? '#64b5f6'
              : '#c7a158'
      ctx.lineWidth = isPickerTarget ? 3 : 2.2
      ctx.stroke()

      // Small corner key badge at bottom rim (does not obscure icon center)
      ctx.fillStyle = 'rgba(10, 8, 6, 0.88)'
      ctx.fillRect(arcSlot.cx - 11, arcSlot.cy + arcSlot.r - 8, 22, 12)
      font.drawText(ctx, slotDesc.keyLabel, arcSlot.cx, arcSlot.cy + arcSlot.r + 1, {
        font: 'font6',
        color: lowMana ? 'red' : 'gold',
        align: 'center',
      })
    }
    if (slotDesc.charges !== undefined) {
      drawMobileLabel(`${slotDesc.charges}`, arcSlot.cx + arcSlot.r - 3, arcSlot.cy - arcSlot.r + 8, 'blue', 'right')
    }
  }

  // Center Primary Skill Slot (Page 1 = Left-Hand Skill, Page 2 = Right-Hand Skill / Active Aura)
  const primaryDesc = touch.resolveWheelSlot(bankOffset + 5, state.hotkeys, lang)
  const primaryIsAura = primaryDesc.skillId > 0 && isAuraSkill(primaryDesc.skillId)
  const primaryLowMana =
    primaryDesc.skillId >= 0 && state.hotkeys?.hasEnoughMana
      ? !state.hotkeys.hasEnoughMana(primaryDesc.skillId)
      : false
  const primaryCooldown =
    primaryDesc.skillId >= 0 && state.hotkeys?.isSkillOnCooldown
      ? state.hotkeys.isSkillOnCooldown(primaryDesc.skillId, nowMs)
      : false
  const primaryBadgeText = primaryIsAura
    ? isZh
      ? '光环 ON'
      : 'AURA ON'
    : isBank2
      ? isZh
        ? `右 ${primaryDesc.keyLabel}`
        : `R ${primaryDesc.keyLabel}`
      : isZh
        ? `左 ${primaryDesc.keyLabel}`
        : `L ${primaryDesc.keyLabel}`

  if (hasMobileAtlas) {
    const pd = m.wheel.mainR * 2 + 6
    const px = m.wheel.cx - pd / 2
    const py = m.wheel.cy - pd / 2
    drawMobileSpriteFit(ctx, mobileAtlas, 'primary', px, py, pd, pd)
    if (primaryDesc.skillId >= 0) {
      drawSkillSlotIcon(
        m.wheel.cx,
        m.wheel.cy,
        m.wheel.mainR - 8,
        primaryDesc.skillId,
        primaryLowMana,
        primaryCooldown,
      )
      drawMobileSpriteFit(ctx, mobileAtlas, 'primaryRim', px, py, pd, pd)
    } else {
      drawMobileSprite(ctx, mobileAtlas, 'plus', m.wheel.cx, m.wheel.cy, 22, 22, 0.72)
    }
    if (primaryIsAura || primaryLowMana) {
      ctx.beginPath()
      ctx.arc(m.wheel.cx, m.wheel.cy, m.wheel.mainR + 1, 0, Math.PI * 2)
      ctx.strokeStyle = primaryLowMana ? '#e05858' : 'rgba(154, 198, 236, 0.65)'
      ctx.lineWidth = 2
      ctx.stroke()
    }
    drawMobileNineSlice(
      ctx,
      mobileAtlas,
      'key',
      { x: m.wheel.cx - 22, y: m.wheel.cy + m.wheel.mainR - 7, width: 44, height: 16 },
      1,
      0.34,
    )
    drawMobileLabel(
      primaryBadgeText,
      m.wheel.cx,
      m.wheel.cy + m.wheel.mainR + 5,
      primaryLowMana ? 'red' : primaryIsAura ? 'blue' : 'gold',
    )
  } else {
    drawD2CircularStoneSocket(
      ctx,
      ctrlPnl,
      gemSocketImg,
      m.wheel.cx,
      m.wheel.cy,
      m.wheel.mainR,
      'rgba(20, 16, 12, 0.95)',
    )
    drawSkillSlotIcon(
      m.wheel.cx,
      m.wheel.cy,
      m.wheel.mainR,
      primaryDesc.skillId,
      primaryLowMana,
      primaryCooldown,
    )
    if (primaryIsAura) {
      ctx.beginPath()
      ctx.arc(m.wheel.cx, m.wheel.cy, m.wheel.mainR + 4, 0, Math.PI * 2)
      ctx.strokeStyle = '#4fc3f7'
      ctx.lineWidth = 2.2
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(m.wheel.cx, m.wheel.cy, m.wheel.mainR, 0, Math.PI * 2)
    ctx.strokeStyle = primaryLowMana ? '#ef5350' : primaryIsAura ? '#4fc3f7' : '#ffd54f'
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.fillStyle = 'rgba(10, 8, 6, 0.9)'
    ctx.fillRect(m.wheel.cx - 22, m.wheel.cy + m.wheel.mainR - 8, 44, 13)
    font.drawText(ctx, primaryBadgeText, m.wheel.cx, m.wheel.cy + m.wheel.mainR + 2, {
      font: 'font6',
      color: primaryLowMana ? 'red' : primaryIsAura ? 'blue' : 'gold',
      align: 'center',
    })
  }

  // Dedicated Context Interact / Loot Button ([A])
  const interactKind = touch.lockedInteractable?.kind ?? (touch.footLootQueue.length > 0 ? 'item' : null)
  const interactLabel =
    interactKind === 'npc'
      ? isZh
        ? '对话 A'
        : 'Talk A'
      : interactKind === 'object'
        ? isZh
          ? '开启 A'
          : 'Open A'
        : interactKind === 'warp'
          ? isZh
            ? '进入 A'
            : 'Enter A'
          : interactKind === 'item'
            ? isZh
              ? '拾取 A'
              : 'Loot A'
            : isZh
              ? '互动 A'
              : 'Act A'
  if (hasMobileAtlas) {
    const idiam = m.lootBtn.r * 2 + 2
    drawMobileSpriteFit(
      ctx,
      mobileAtlas,
      'interact',
      m.lootBtn.cx - idiam / 2,
      m.lootBtn.cy - idiam / 2,
      idiam,
      idiam,
    )
    drawMobileSprite(
      ctx,
      mobileAtlas,
      'palm',
      m.lootBtn.cx,
      m.lootBtn.cy - 2,
      24,
      28,
      interactKind !== null ? 1 : 0.88,
    )
    drawMobileNineSlice(
      ctx,
      mobileAtlas,
      interactKind !== null ? 'pressed' : 'key',
      { x: m.lootBtn.cx - 25, y: m.lootBtn.cy + 16, width: 50, height: 16 },
      1,
      0.34,
    )
    drawMobileLabel(interactLabel, m.lootBtn.cx, m.lootBtn.cy + 28, interactKind !== null ? 'gold' : 'white')
  } else {
    drawD2CircularStoneSocket(
      ctx,
      ctrlPnl,
      gemSocketImg,
      m.lootBtn.cx,
      m.lootBtn.cy,
      m.lootBtn.r,
      interactKind !== null ? 'rgba(93, 67, 24, 0.95)' : 'rgba(28, 22, 16, 0.92)',
    )
    if (isD2ImgReady(cursorHandImg)) {
      ctx.drawImage(
        cursorHandImg,
        0,
        0,
        Math.min(32, cursorHandImg.naturalWidth),
        Math.min(32, cursorHandImg.naturalHeight),
        Math.round(m.lootBtn.cx - 10),
        Math.round(m.lootBtn.cy - 18),
        20,
        20,
      )
    }
    ctx.beginPath()
    ctx.arc(m.lootBtn.cx, m.lootBtn.cy, m.lootBtn.r, 0, Math.PI * 2)
    ctx.strokeStyle = interactKind !== null ? '#ffd54f' : '#8d703b'
    ctx.lineWidth = 2.2
    ctx.stroke()
    font.drawText(
      ctx,
      interactLabel,
      m.lootBtn.cx,
      isD2ImgReady(cursorHandImg) ? m.lootBtn.cy + 13 : m.lootBtn.cy + 4,
      {
        font: 'font6',
        color: interactKind !== null ? 'gold' : 'white',
        align: 'center',
      },
    )
  }

  // Weapon Swap Button ([W I/II])
  if (hasMobileAtlas) {
    drawMobileNineSlice(
      ctx,
      mobileAtlas,
      state.weaponSwapSet === 1 ? 'pressed' : 'key',
      m.weaponSwapBtn,
      1,
      0.45,
    )
    caption(
      m.weaponSwapBtn,
      state.weaponSwapSet === 1 ? (isZh ? '副手 II' : 'Swap II') : isZh ? '主手 I' : 'Swap I',
      state.weaponSwapSet === 1 ? 'gold' : 'white',
      24,
    )
  } else {
    drawD2StoneButton(
      ctx,
      btnMediumImg,
      levelSocketImg,
      m.weaponSwapBtn.x,
      m.weaponSwapBtn.y,
      m.weaponSwapBtn.width,
      m.weaponSwapBtn.height,
      state.weaponSwapSet === 1,
      state.weaponSwapSet === 1 ? '#ffd54f' : '#8d703b',
      'rgba(28, 22, 16, 0.92)',
      1.4,
    )
    if (state.weaponSwapSet === 1 && isD2ImgReady(invTab0Img)) {
      ctx.drawImage(
        invTab0Img,
        2,
        1,
        62,
        20,
        m.weaponSwapBtn.x + 2,
        m.weaponSwapBtn.y + 2,
        m.weaponSwapBtn.width - 4,
        16,
      )
    } else if (state.weaponSwapSet === 0 && isD2ImgReady(invSheetImg)) {
      ctx.drawImage(
        invSheetImg,
        17,
        24,
        62,
        20,
        m.weaponSwapBtn.x + 2,
        m.weaponSwapBtn.y + 2,
        m.weaponSwapBtn.width - 4,
        16,
      )
    }
    font.drawText(
      ctx,
      state.weaponSwapSet === 1 ? (isZh ? '副手 II' : 'Swap II') : isZh ? '主手 I' : 'Swap I',
      Math.round(m.weaponSwapBtn.x + m.weaponSwapBtn.width / 2),
      Math.round(m.weaponSwapBtn.y + (isD2ImgReady(invSheetImg) ? 31 : 24)),
      {
        font: 'font6',
        color: 'gold',
        align: 'center',
      },
    )
  }

  // Wheel Skill Picker Popup (long-press any satellite button, or short-press an empty satellite button)
  if (m.wheelSkillPicker !== null) {
    const picker = m.wheelSkillPicker
    const currentDesc = touch.resolveWheelSlot(picker.hotkeyIndex, state.hotkeys, lang)
    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'panel', picker, 1, 0.4)
    } else {
      drawD2StonePanelBox(
        ctx,
        ctrlPnl,
        miniPanelImg,
        picker.x,
        picker.y,
        picker.width,
        picker.height,
        picker.side === 'right' ? '#4fc3f7' : '#ffd54f',
        'rgba(12, 10, 8, 0.96)',
        1.8,
      )
    }

    const headerTitle = isZh
      ? picker.side === 'left'
        ? `左手快捷键 (${picker.keyLabel})`
        : `右手快捷键 (${picker.keyLabel})`
      : picker.side === 'left'
        ? `Left Skill (${picker.keyLabel})`
        : `Right Skill (${picker.keyLabel})`
    drawMobileLabel(headerTitle, picker.x + 10, picker.y + 21, picker.side === 'right' ? 'blue' : 'gold', 'left')

    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'key', picker.clearBtn, 1, 0.36)
    } else {
      drawD2StoneButton(
        ctx,
        btnMediumImg,
        levelSocketImg,
        picker.clearBtn.x,
        picker.clearBtn.y,
        picker.clearBtn.width,
        picker.clearBtn.height,
        false,
        '#ef9a9a',
        'rgba(54, 24, 20, 0.95)',
        1.2,
      )
    }
    drawMobileLabel(isZh ? '清空' : 'Clear', picker.clearBtn.x + picker.clearBtn.width / 2, picker.clearBtn.y + 16, 'red')

    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'key', picker.closeBtn, 1, 0.36)
    } else {
      drawD2StoneButton(
        ctx,
        btnMediumImg,
        levelSocketImg,
        picker.closeBtn.x,
        picker.closeBtn.y,
        picker.closeBtn.width,
        picker.closeBtn.height,
        false,
        '#c7a158',
        'rgba(32, 26, 20, 0.95)',
        1.2,
      )
    }
    drawMobileLabel(isZh ? '关闭' : 'Close', picker.closeBtn.x + picker.closeBtn.width / 2, picker.closeBtn.y + 16, 'gold')

    for (const cell of picker.cells) {
      const isSelected = currentDesc.skillId === cell.skillId
      if (hasMobileAtlas) {
        drawMobileNineSlice(ctx, mobileAtlas, isSelected ? 'pressed' : 'key', cell, 1, 0.35)
      } else {
        ctx.fillStyle = isSelected ? 'rgba(68, 52, 22, 0.96)' : 'rgba(22, 18, 14, 0.94)'
        ctx.fillRect(cell.x, cell.y, cell.width, cell.height)
        if (isD2ImgReady(levelSocketImg)) {
          ctx.drawImage(levelSocketImg, 0, 0, 35, 36, cell.x, cell.y, cell.width, cell.height)
        }
        ctx.strokeStyle = isSelected ? '#ffd54f' : cell.isAura ? '#4fc3f7' : '#6c5834'
        ctx.lineWidth = isSelected ? 2 : 1.2
        ctx.strokeRect(cell.x, cell.y, cell.width, cell.height)
      }
      drawSkillSlotIcon(
        Math.round(cell.x + cell.width / 2),
        Math.round(cell.y + cell.height / 2 - 4),
        16,
        cell.skillId,
        false,
        false,
      )
      if (cell.isAura) {
        drawMobileLabel(isZh ? '光环' : 'AURA', cell.x + cell.width - 2, cell.y + 10, 'blue', 'right')
      }
      const cellLabel = (isZh ? cell.nameZh || cell.name : cell.name).slice(0, isZh ? 4 : 7)
      caption(cell, cellLabel, isSelected ? 'gold' : 'white', cell.height - 4)
    }
  }

}
