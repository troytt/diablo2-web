/**
 * Compact D2R center bar (demon/angel globes + belt), top-right utility bar, and panel strip renderer.
 */

import type { D2FontRenderer } from '../font.ts'
import type { HotkeySkillEntry } from '../hotkeys.ts'
import { drawResolvedItemIcon } from '../item-icon-renderer.ts'
import {
  drawMobileNineSlice,
  drawMobileOrb,
  drawMobileSprite,
  drawMobileSpriteFit,
  isMobileHudAtlasReady,
  type MobileHudSpriteKey,
} from '../mobile-hud-sprites.ts'
import { drawResolvedSkillIcon } from '../skill-icon-renderer.ts'
import { computeCompactD2rHudMetrics } from './compact-hud-layout.ts'
import { drawCompactD2rSkillWheel } from './compact-hud-wheel.ts'
import { drawD2StoneButton, drawD2StonePanelBox, isD2ImgReady } from './stone-primitives.ts'
import type { TouchControlsContext } from './touch-context.ts'
import {
  COMPACT_BELT_SLOT_GAP,
  COMPACT_BELT_SLOT_SIZE,
  type CompactD2rHudState,
  type TouchHudContext,
} from './touch-types.ts'

/**
 * Draw the Phase 3 (#1383) D2R 524px Compact Center Bar (1.13c Demon/Angel Gargoyle Island + 4x1/4x4 Belt),
 * Top-Right Utility Bar, and Bottom-Right 6x2 Skill Wheel (`F1–F6` / `F7–F12` + `LT/L2` + Context `[A]`),
 * or the zero-occlusion Panel Context Strip (`y >= panelOffsetY + 555`) when panels are open.
 */
export function drawTouchCompactD2rHudAndWheel(
  touch: TouchControlsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  state: CompactD2rHudState,
): void {
  const hudContext: TouchHudContext = state.context ?? 'world'
  if (hudContext === 'menu' || hudContext === 'dialog') {
    return
  }
  const isZh = (state.lang ?? 'CHI') !== 'ENG'
  const lang = state.lang ?? 'CHI'
  const nowMs = state.nowMs ?? 0
  const beltMaxRows = Math.max(1, Math.min(4, state.beltMaxRows ?? state.belt?.maxRows ?? 4))
  const m = computeCompactD2rHudMetrics(state.logicalWidth, state.logicalHeight, {
    context: hudContext,
    panelOffsetY: state.panelOffsetY,
    leftPanel: state.leftPanel,
    rightPanel: state.rightPanel,
    utilityMenuExpanded: touch.utilityMenuExpanded,
    portraitRight: state.portraitRight,
    utilityBarCollapsed: touch.utilityBarCollapsed,
    utilitySlide: touch.utilitySlide,
    utilityMoving: touch.utilityMoving,
    beltMaxRows,
    marginRightPx: state.marginRightPx,
    wheelPickerSlotIndex: touch.wheelPickerSlotIndex,
    availableSkills: (state.hotkeys?.availableSkills ?? []) as readonly HotkeySkillEntry[],
    weaponEquipState: state.hotkeys?.weaponEquipState,
  })

  const mobileAtlas = state.images.get('mobileHudAtlas')
  const hasMobileAtlas = isMobileHudAtlasReady(mobileAtlas)

  const resolveMobileHex = (color: 'white' | 'gold' | 'gray' | 'blue' | 'red'): string | undefined => {
    if (!hasMobileAtlas) return undefined
    switch (color) {
      case 'white':
        return '#ebe1cc'
      case 'gold':
        return '#e6ce9c'
      case 'gray':
        return '#b5ada0'
      case 'blue':
        return '#b9d7f2'
      case 'red':
        return '#f07171'
    }
  }

  const drawMobileLabel = (
    text: string,
    x: number,
    y: number,
    color: 'white' | 'gold' | 'gray' | 'blue' | 'red',
    align: 'left' | 'center' | 'right' = 'center',
  ): void => {
    font.drawText(ctx, text, Math.round(x), Math.round(y), {
      font: 'font6',
      color,
      hexColor: resolveMobileHex(color),
      weight: hasMobileAtlas ? 'normal' : undefined,
      align,
    })
  }

  const caption = (
    rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    text: string,
    color: 'white' | 'gold' | 'gray' | 'blue' | 'red',
    yOffset: number,
  ): void => {
    const avail = Math.max(8, rect.width - 4)
    const measured =
      typeof font.renderedWidth === 'function'
        ? font.renderedWidth(ctx, text, 'font6', hasMobileAtlas ? 'normal' : undefined)
        : typeof font.measureText === 'function'
          ? font.measureText(text, 'font6')
          : text.length * 8
    const cx = rect.x + rect.width / 2
    const by = rect.y + yOffset
    if (measured > avail && measured > 0) {
      const s = Math.max(0.68, avail / measured)
      ctx.save()
      ctx.translate(Math.round(cx), Math.round(by))
      ctx.scale(s, s)
      drawMobileLabel(text, 0, 0, color)
      ctx.restore()
    } else {
      drawMobileLabel(text, cx, by, color)
    }
  }

  const utilitySpriteMap: Readonly<Record<string, MobileHudSpriteKey>> = {
    more: 'more',
    char: 'char',
    inv: 'inv',
    skill: 'skillbook',
    automap: 'automap',
    altLabels: 'altLabels',
    chat: 'chat',
    menu: 'menu',
    quest: 'quest',
    merc: 'merc',
    party: 'party',
    msg: 'msg',
  }

  const drawIronKeyFallback = (
    rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    active: boolean,
  ): void => {
    ctx.fillStyle = active ? 'rgba(54, 42, 24, 0.94)' : 'rgba(18, 16, 15, 0.92)'
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    ctx.strokeStyle = active ? '#cfaf70' : '#6c6358'
    ctx.lineWidth = 1.2
    ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1)
  }

  const ctrlPnl = state.images.get('ctrlPnl')
  const miniPanelImg = state.images.get('miniPanel')
  const miniPanelBtns = state.images.get('miniPanelBtns')
  const btnMediumImg = state.images.get('btnMedium')
  const levelSocketImg = state.images.get('levelSocket')
  const levelBtnImg = state.images.get('levelBtn')
  const gemSocketImg = state.images.get('gemSocket')
  const globeLife = state.images.get('globeLife')
  const globePoison = state.images.get('globePoison')
  const globeMana = state.images.get('globeMana')
  const overlapLeft = state.images.get('overlapLeft')
  const overlapRight = state.images.get('overlapRight')
  const itemsAtlas = state.images.get('itemsAtlas')
  const popbeltImg = state.images.get('popbelt')
  const runBtnImg = state.images.get('runBtn')
  const menuBtnImg = state.images.get('menuBtn')
  const buySellBtnImg = state.images.get('buySellBtn')
  const invSheetImg = state.images.get('invSheet')
  const invTab0Img = state.images.get('invTab0')
  const cursorHandImg = state.images.get('cursorHand')

  const drawMiniPanelIcon = (
    action: string,
    isActive: boolean,
    cx: number,
    topY: number,
    maxW = 24,
    maxH = 22,
  ): boolean => {
    const spriteKey = utilitySpriteMap[action]
    if (hasMobileAtlas && spriteKey) {
      drawMobileSprite(ctx, mobileAtlas, spriteKey, cx, topY + maxH / 2, maxW, maxH, isActive ? 1 : 0.92)
      return true
    }
    const iconGroupMap: Record<string, number> = {
      char: 0,
      inv: 1,
      skill: 2,
      party: 3,
      automap: 4,
      msg: 5,
      quest: 6,
      menu: 7,
    }
    const grp = iconGroupMap[action]
    if (grp === undefined || !isD2ImgReady(miniPanelBtns)) return false
    const frameIdx = grp * 2 + (isActive ? 1 : 0)
    ctx.drawImage(
      miniPanelBtns,
      frameIdx * 20,
      0,
      20,
      20,
      Math.round(cx - 10),
      Math.round(topY),
      20,
      20,
    )
    return true
  }

  const drawSkillSlotIcon = (
    cx: number,
    cy: number,
    r: number,
    skillId: number,
    lowMana: boolean,
    onCooldown: boolean,
  ) => {
    if (skillId < 0 || !state.hotkeys) return
    const iconImg =
      skillId === 0 && state.hotkeys.swordImage
        ? state.hotkeys.swordImage
        : state.hotkeys.getSkillIcon?.(skillId)
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, Math.max(4, r - 2), 0, Math.PI * 2)
    if (typeof ctx.clip === 'function') {
      ctx.clip()
    }
    const drawSize = Math.round(r * 1.92)
    const dx = Math.round(cx - drawSize / 2)
    const dy = Math.round(cy - drawSize / 2)
    let drewFallback = false
    const drewHd = drawResolvedSkillIcon(ctx, skillId, dx, dy, drawSize, drawSize, {
      variant: skillId === 0 ? 'sword' : 'default',
      fallbackDraw: () => {
        if (iconImg) {
          ctx.drawImage(iconImg, dx, dy, drawSize, drawSize)
          drewFallback = true
        }
      },
    })
    if (drewHd || drewFallback) {
      if (lowMana) {
        ctx.fillStyle = 'rgba(155, 18, 18, 0.52)'
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
      } else if (onCooldown) {
        ctx.fillStyle = 'rgba(8, 8, 14, 0.64)'
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2)
      }
    }
    ctx.restore()
  }

  // Panel Context Mode: zero occlusion over [0..400, panelOffsetY..panelOffsetY+553] & [W-400..W, panelOffsetY..panelOffsetY+553]
  if (hudContext === 'panel') {
    ctx.save()
    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'panel', m.panelContextStrip, 1, 0.4)
    } else {
      drawD2StonePanelBox(
        ctx,
        ctrlPnl,
        miniPanelImg,
        m.panelContextStrip.x,
        m.panelContextStrip.y,
        m.panelContextStrip.width,
        m.panelContextStrip.height,
        '#9c7e47',
        'rgba(10, 8, 6, 0.94)',
        1.6,
      )
    }
    for (const btn of m.panelContextStrip.buttons) {
      const isActive =
        (btn.action === 'char' && state.leftPanel === 'char') ||
        (btn.action === 'inv' && state.rightPanel === 'inv') ||
        (btn.action === 'skill' && state.rightPanel === 'skill') ||
        (btn.action === 'quest' && state.leftPanel === 'quest') ||
        (btn.action === 'merc' && state.leftPanel === 'merc') ||
        (btn.action === 'party' && state.leftPanel === 'party')
      const isResume = btn.action === 'closePanels'
      if (hasMobileAtlas) {
        drawMobileNineSlice(ctx, mobileAtlas, isActive || isResume ? 'pressed' : 'key', btn, 1, 0.4)
      } else {
        drawD2StoneButton(
          ctx,
          btnMediumImg,
          levelSocketImg,
          btn.x,
          btn.y,
          btn.width,
          btn.height,
          isActive || isResume,
          isResume ? '#ef9a9a' : isActive ? '#ffd54f' : '#7e653a',
          isResume
            ? 'rgba(58, 24, 18, 0.96)'
            : isActive
              ? 'rgba(64, 48, 22, 0.96)'
              : 'rgba(22, 18, 14, 0.94)',
          1.2,
        )
      }
      let hasIcon = drawMiniPanelIcon(btn.action, isActive, btn.x + 15, btn.y + 8, 18, 18)
      if (!hasIcon && isResume && !hasMobileAtlas && isD2ImgReady(buySellBtnImg)) {
        ctx.drawImage(buySellBtnImg, 10 * 32, 0, 32, 32, btn.x + 4, btn.y + 8, 20, 20)
        hasIcon = true
      }
      drawMobileLabel(
        isZh ? btn.labelZh : btn.labelEn,
        hasIcon ? btn.x + 49 : btn.x + btn.width / 2,
        btn.y + 22,
        isResume || isActive ? 'gold' : 'white',
      )
    }
    ctx.restore()
    return
  }

  const isBank2 = touch.activeSkillBank === 1

  const drawBeltPotionSprite = (
    x: number,
    y: number,
    size: number,
    pot: { readonly code?: string; readonly invFile?: string } | null | undefined,
  ) => {
    if (!pot?.code) return
    const invFile = pot.invFile ?? ''
    const rect = invFile ? (state.itemRects?.[invFile] ?? null) : null
    const scale = rect ? Math.min(size / rect.w, size / rect.h, 1) : 1
    const dw = rect ? Math.round(rect.w * scale) : Math.max(1, size - 8)
    const dh = rect ? Math.round(rect.h * scale) : Math.max(1, size - 8)
    const dstX = Math.round(x + (size - dw) / 2)
    const dstY = Math.round(y + (size - dh) / 2)
    if (
      drawResolvedItemIcon(
        ctx,
        { baseKey: invFile },
        dstX,
        dstY,
        dw,
        dh,
        itemsAtlas ?? null,
        rect,
      )
    ) {
      return
    }
    // Fallback solely for headless unit tests without loaded itemsAtlas
    const lc = pot.code.trim().toLowerCase()
    const fillColor = lc.startsWith('rv')
      ? '#8e24aa'
      : lc.startsWith('mp')
        ? '#1565c0'
        : lc.startsWith('hp')
          ? '#c62828'
          : '#f9a825'
    ctx.save()
    ctx.beginPath()
    ctx.arc(Math.round(x + size / 2), Math.round(y + size / 2 + 2), Math.round(size * 0.26), 0, Math.PI * 2)
    ctx.fillStyle = fillColor
    ctx.fill()
    ctx.strokeStyle = '#ffe082'
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.restore()
  }

  ctx.save()
  // 1. Top-Right Collapsible Utility Bar + Grip Handle + Secondary Utility Toggle ("⋯")
  const grip = m.utilityGrip
  if (hasMobileAtlas) {
    drawMobileNineSlice(ctx, mobileAtlas, touch.utilityMoving ? 'pressed' : 'grip', grip, 1, 0.42)
    drawMobileSprite(
      ctx,
      mobileAtlas,
      touch.utilityBarCollapsed ? 'expand' : 'collapse',
      grip.x + grip.width / 2,
      grip.y + 14,
      16,
      15,
      touch.utilityMoving ? 1 : 0.92,
    )
  } else {
    drawIronKeyFallback(grip, touch.utilityMoving)
    font.drawText(
      ctx,
      touch.utilityBarCollapsed ? '<<' : '>>',
      Math.round(grip.x + grip.width / 2),
      Math.round(grip.y + 18),
      { font: 'font6', color: 'gold', align: 'center' },
    )
  }
  caption(
    grip,
    touch.utilityBarCollapsed ? (isZh ? '拉出' : 'Show') : isZh ? '收起' : 'Hide',
    touch.utilityMoving ? 'gold' : 'white',
    38,
  )

  if (!touch.utilityBarCollapsed || touch.utilityMoving) {
    ctx.save()
    const clipLeft = Math.max(0, Math.min(m.moreUtilityBtn.x - 4, grip.x + grip.width + 1))
    if (touch.utilityMoving && typeof ctx.clip === 'function') {
      ctx.beginPath()
      ctx.rect(clipLeft, 0, Math.max(0, state.logicalWidth - clipLeft), state.logicalHeight)
      ctx.clip()
    }
    const railRect = {
      x: m.moreUtilityBtn.x - 4,
      y: m.topUtilityBar.y,
      width: m.topUtilityBar.x + m.topUtilityBar.width - (m.moreUtilityBtn.x - 4),
      height: m.topUtilityBar.height,
    }
    if (hasMobileAtlas) {
      drawMobileNineSlice(ctx, mobileAtlas, 'panel', railRect, 1, 0.42)
    } else {
      drawIronKeyFallback(railRect, false)
    }

    const drawRailCell = (
      rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
      active: boolean,
      withLeftDivider = true,
    ): void => {
      if (withLeftDivider) {
        ctx.fillStyle = 'rgba(138, 128, 114, 0.24)'
        ctx.fillRect(Math.round(rect.x - 3), Math.round(rect.y + 4), 1, Math.round(rect.height - 8))
      }
      if (active) {
        if (hasMobileAtlas) {
          drawMobileNineSlice(ctx, mobileAtlas, 'pressed', rect, 0.92, 0.36)
        } else {
          drawIronKeyFallback(rect, true)
        }
      }
    }

    for (const btn of m.topUtilityBar.buttons) {
      const isActive =
        (btn.action === 'char' && state.leftPanel === 'char') ||
        (btn.action === 'inv' && state.rightPanel === 'inv') ||
        (btn.action === 'skill' && state.rightPanel === 'skill') ||
        (btn.action === 'altLabels' && state.showGroundLabels)
      drawRailCell(btn, isActive)
      const drewIcon = drawMiniPanelIcon(btn.action, isActive, btn.x + btn.width / 2, btn.y + 3, 24, 21)
      if (!drewIcon && btn.action === 'altLabels') {
        if (isD2ImgReady(gemSocketImg)) {
          ctx.drawImage(
            gemSocketImg,
            0,
            0,
            28,
            28,
            Math.round(btn.x + btn.width / 2 - 10),
            btn.y + 4,
            20,
            20,
          )
        }
        drawMobileLabel('ALT', btn.x + btn.width / 2, btn.y + 18, isActive ? 'gold' : 'gray')
      }
      caption(btn, isZh ? btn.labelZh : btn.labelEn, isActive ? 'gold' : 'white', 38)
      const badgeCount =
        btn.action === 'char'
          ? state.unspentStatPoints
          : btn.action === 'skill'
            ? state.unspentSkillPoints
            : 0
      if (badgeCount > 0) {
        const text = `+${badgeCount}`
        const badgeWidth = Math.min(btn.width, font.measureText(text, 'font6') + 8)
        const bx = btn.x + btn.width - badgeWidth
        if (hasMobileAtlas) {
          drawMobileNineSlice(
            ctx,
            mobileAtlas,
            'key',
            { x: bx, y: btn.y - 9, width: badgeWidth, height: 15 },
            1,
            0.32,
          )
        } else {
          ctx.fillStyle = '#241b17'
          ctx.fillRect(bx, btn.y - 9, badgeWidth, 14)
          ctx.strokeStyle = '#90785b'
          ctx.lineWidth = 1
          ctx.strokeRect(bx + 0.5, btn.y - 8.5, badgeWidth - 1, 13)
        }
        drawMobileLabel(text, bx + badgeWidth / 2, btn.y + 2, 'white')
      }
    }

    const more = m.moreUtilityBtn
    drawRailCell(more, touch.utilityMenuExpanded, false)
    if (hasMobileAtlas) {
      drawMobileSprite(
        ctx,
        mobileAtlas,
        'more',
        more.x + more.width / 2,
        more.y + 14,
        24,
        10,
        touch.utilityMenuExpanded ? 1 : 0.92,
      )
    } else {
      ctx.fillStyle = touch.utilityMenuExpanded ? '#e2c08a' : '#c6bfb0'
      for (const offset of [-9, 0, 9]) {
        ctx.beginPath()
        ctx.arc(more.x + more.width / 2 + offset, more.y + 14, 2.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    caption(more, isZh ? '更多' : 'More', touch.utilityMenuExpanded ? 'gold' : 'white', 38)

    if (touch.utilityMenuExpanded && !touch.utilityMoving) {
      if (hasMobileAtlas) {
        drawMobileNineSlice(ctx, mobileAtlas, 'panel', m.extendedUtilityDrawer, 1, 0.4)
      } else {
        drawIronKeyFallback(m.extendedUtilityDrawer, false)
      }
      for (let idx = 0; idx < m.extendedUtilityDrawer.buttons.length; idx++) {
        const btn = m.extendedUtilityDrawer.buttons[idx]!
        drawRailCell(btn, false, idx > 0)
        drawMiniPanelIcon(btn.action, false, btn.x + btn.width / 2, btn.y + 3, 22, 20)
        caption(btn, isZh ? btn.labelZh : btn.labelEn, 'white', 35)
      }
    }
    ctx.restore()
  }

  // 2. Central 524px D2R Demon/Angel Compact Bar
  if (hasMobileAtlas) {
    drawMobileNineSlice(
      ctx,
      mobileAtlas,
      'panel',
      {
        x: m.consoleBox.x - 10,
        y: m.consoleBox.y - 2,
        width: m.consoleBox.width + 20,
        height: m.consoleBox.height + 4,
      },
      1,
      0.52,
    )
  } else {
    drawIronKeyFallback(m.consoleBox, false)
  }

  // Enlarged 4x1 Belt Slots
  for (const slot of m.beltSlots) {
    if (hasMobileAtlas) {
      drawMobileSpriteFit(ctx, mobileAtlas, 'socket', slot.x, slot.y, slot.size, slot.size)
    } else {
      ctx.fillStyle = '#0b0a0c'
      ctx.fillRect(slot.x, slot.y, slot.size, slot.size)
      ctx.strokeStyle = '#797166'
      ctx.lineWidth = 1
      ctx.strokeRect(slot.x + 0.5, slot.y + 0.5, slot.size - 1, slot.size - 1)
    }
    const pot = state.belt?.getSlot(slot.col, 0)
    drawBeltPotionSprite(slot.x, slot.y, slot.size, pot)
    if (hasMobileAtlas) {
      drawMobileLabel(String(slot.col + 1), slot.x + slot.size - 5, slot.y + slot.size - 5, 'white', 'right')
    } else {
      font.drawText(ctx, String(slot.col + 1), slot.x + 5, slot.y + slot.size - 4, {
        font: 'font6',
        color: 'gold',
        align: 'left',
      })
    }
  }

  // Expanded Popbelt Drawer respecting beltMaxRows (1..4)
  if (state.beltExpanded && beltMaxRows > 1) {
    const extraRows = beltMaxRows - 1
    const drawerY = m.beltSlots[0]!.y - extraRows * (COMPACT_BELT_SLOT_SIZE + 4) - 22
    const drawerH = extraRows * (COMPACT_BELT_SLOT_SIZE + 4) + 20
    if (hasMobileAtlas) {
      drawMobileNineSlice(
        ctx,
        mobileAtlas,
        'panel',
        { x: m.popbeltDrawer.x, y: drawerY, width: m.popbeltDrawer.width, height: drawerH },
        1,
        0.45,
      )
    } else {
      drawD2StonePanelBox(
        ctx,
        ctrlPnl,
        miniPanelImg,
        m.popbeltDrawer.x,
        drawerY,
        m.popbeltDrawer.width,
        drawerH,
        '#c7a158',
        'rgba(12, 9, 6, 0.95)',
        1.6,
      )
      if (isD2ImgReady(popbeltImg)) {
        ctx.save()
        ctx.globalAlpha = 0.45
        ctx.drawImage(
          popbeltImg,
          m.popbeltDrawer.x + 2,
          drawerY + 2,
          m.popbeltDrawer.width - 4,
          drawerH - 4,
        )
        ctx.restore()
      }
    }
    const beltStartX = m.beltSlots[0]!.x
    const beltRow0Y = m.beltSlots[0]!.y
    for (const r of [1, 2, 3] as const) {
      if (r > extraRows) continue
      const cellY = beltRow0Y - r * (COMPACT_BELT_SLOT_SIZE + 4)
      for (const c of [0, 1, 2, 3] as const) {
        const cellX = beltStartX + c * (COMPACT_BELT_SLOT_SIZE + COMPACT_BELT_SLOT_GAP)
        if (hasMobileAtlas) {
          drawMobileSpriteFit(ctx, mobileAtlas, 'socket', cellX, cellY, COMPACT_BELT_SLOT_SIZE, COMPACT_BELT_SLOT_SIZE)
        } else {
          ctx.fillStyle = 'rgba(8, 6, 5, 0.92)'
          ctx.fillRect(cellX, cellY, COMPACT_BELT_SLOT_SIZE, COMPACT_BELT_SLOT_SIZE)
          if (isD2ImgReady(levelSocketImg)) {
            ctx.drawImage(
              levelSocketImg,
              0,
              0,
              35,
              36,
              cellX,
              cellY,
              COMPACT_BELT_SLOT_SIZE,
              COMPACT_BELT_SLOT_SIZE,
            )
          }
          ctx.strokeStyle = '#6c5834'
          ctx.lineWidth = 1
          ctx.strokeRect(cellX, cellY, COMPACT_BELT_SLOT_SIZE, COMPACT_BELT_SLOT_SIZE)
        }
        const pot = state.belt?.getSlot(c, r)
        drawBeltPotionSprite(cellX, cellY, COMPACT_BELT_SLOT_SIZE, pot)
      }
    }
    drawMobileLabel(
      `▲ 4×${beltMaxRows} ${isZh ? '腰带' : 'Belt'}`,
      m.popbeltDrawer.x + m.popbeltDrawer.width / 2,
      drawerY + 13,
      'gold',
    )
  }

  // Refill & Run Buttons (56x32 forged-iron keys when atlas loaded; classic fallback otherwise)
  if (hasMobileAtlas) {
    drawMobileNineSlice(ctx, mobileAtlas, state.beltExpanded ? 'pressed' : 'key', m.refillBtn, 1, 0.4)
    drawMobileSprite(ctx, mobileAtlas, 'refill', m.refillBtn.x + 13, m.refillBtn.y + 16, 15, 18)
    caption(
      { x: m.refillBtn.x + 21, y: m.refillBtn.y, width: m.refillBtn.width - 22, height: m.refillBtn.height },
      isZh ? '补药' : 'Fill',
      state.beltExpanded ? 'gold' : 'white',
      20,
    )
  } else {
    drawD2StoneButton(
      ctx,
      btnMediumImg,
      levelSocketImg,
      m.refillBtn.x,
      m.refillBtn.y,
      m.refillBtn.width,
      m.refillBtn.height,
      false,
      '#8d703b',
      'rgba(28, 22, 16, 0.94)',
      1.2,
    )
    if (isD2ImgReady(menuBtnImg)) {
      ctx.drawImage(menuBtnImg, 0, 0, 15, 24, m.refillBtn.x + 3, m.refillBtn.y + 4, 13, 22)
      font.drawText(
        ctx,
        isZh ? '补药' : 'Fill',
        Math.round(m.refillBtn.x + 36),
        Math.round(m.refillBtn.y + 20),
        { font: 'font6', color: 'gold', align: 'center' },
      )
    } else {
      font.drawText(
        ctx,
        isZh ? '补腰带' : 'Refill',
        Math.round(m.refillBtn.x + m.refillBtn.width / 2),
        Math.round(m.refillBtn.y + 20),
        { font: 'font6', color: 'gold', align: 'center' },
      )
    }
  }

  if (hasMobileAtlas) {
    drawMobileNineSlice(ctx, mobileAtlas, state.isRunning ? 'pressed' : 'key', m.runBtn, 1, 0.4)
    drawMobileSprite(
      ctx,
      mobileAtlas,
      state.isRunning ? 'run' : 'walk',
      m.runBtn.x + 13,
      m.runBtn.y + 16,
      16,
      17,
    )
    caption(
      { x: m.runBtn.x + 21, y: m.runBtn.y, width: m.runBtn.width - 22, height: m.runBtn.height },
      isZh ? (state.isRunning ? '奔跑' : '行走') : state.isRunning ? 'Run' : 'Walk',
      state.isRunning ? 'gold' : 'white',
      20,
    )
  } else {
    drawD2StoneButton(
      ctx,
      btnMediumImg,
      levelSocketImg,
      m.runBtn.x,
      m.runBtn.y,
      m.runBtn.width,
      m.runBtn.height,
      state.isRunning,
      state.isRunning ? '#ffd54f' : '#6c5834',
      state.isRunning ? 'rgba(64, 48, 20, 0.95)' : 'rgba(20, 16, 12, 0.95)',
      1.2,
    )
    if (isD2ImgReady(runBtnImg)) {
      const runFrame = state.isRunning ? 2 : 0
      ctx.drawImage(runBtnImg, runFrame * 16, 0, 16, 20, m.runBtn.x + 4, m.runBtn.y + 6, 16, 20)
      font.drawText(
        ctx,
        isZh ? (state.isRunning ? '奔跑' : '行走') : state.isRunning ? 'Run' : 'Walk',
        Math.round(m.runBtn.x + 38),
        Math.round(m.runBtn.y + 20),
        { font: 'font6', color: state.isRunning ? 'gold' : 'white', align: 'center' },
      )
    } else {
      font.drawText(
        ctx,
        isZh ? (state.isRunning ? '奔跑' : '行走') : state.isRunning ? 'Run' : 'Walk',
        Math.round(m.runBtn.x + m.runBtn.width / 2),
        Math.round(m.runBtn.y + 20),
        { font: 'font6', color: state.isRunning ? 'gold' : 'white', align: 'center' },
      )
    }
  }

  // EXP & Stamina Bars (aligned under the 4x1 belt slots)
  const barTrackX = m.beltSlots[0]!.x
  const barTrackW = 4 * COMPACT_BELT_SLOT_SIZE + 3 * COMPACT_BELT_SLOT_GAP
  const expY = m.barY + 83
  const staY = m.barY + 91
  const hpRatio = state.maxHp > 0 ? Math.max(0, Math.min(1, state.hp / state.maxHp)) : 1
  const manaRatio = state.maxMana > 0 ? Math.max(0, Math.min(1, state.mana / state.maxMana)) : 1
  const staRatio =
    state.maxStamina > 0 ? Math.max(0, Math.min(1, state.stamina / state.maxStamina)) : 1

  const drawGauge = (y: number, h: number, ratio: number, fill: string, hi: string): void => {
    ctx.fillStyle = '#080808'
    ctx.fillRect(barTrackX, y, barTrackW, h)
    ctx.strokeStyle = '#5a5248'
    ctx.lineWidth = 1
    ctx.strokeRect(barTrackX + 0.5, y + 0.5, barTrackW - 1, h - 1)
    const fillW = Math.round((barTrackW - 2) * Math.max(0, Math.min(1, ratio)))
    if (fillW > 0) {
      ctx.fillStyle = fill
      ctx.fillRect(barTrackX + 1, y + 1, fillW, h - 2)
      ctx.fillStyle = hi
      ctx.fillRect(barTrackX + 1, y + 1, fillW, 1)
    }
    ctx.fillStyle = 'rgba(20, 17, 13, 0.72)'
    for (let step = 1; step < 8; step++) {
      ctx.fillRect(Math.round(barTrackX + (barTrackW * step) / 8), y + 1, 1, h - 2)
    }
  }
  drawGauge(expY, 5, state.xpRatio, hasMobileAtlas ? '#a26b31' : '#d4af37', '#efc477')
  drawGauge(staY, 6, staRatio, hasMobileAtlas ? '#888175' : '#e0a938', '#d8cab1')

  // Life & Mana Globes (forged iron filigree glass spheres when atlas is loaded; 1.13c fallback otherwise)
  const drawAuthenticWingAndGlobe = (isLife: boolean, ratio: number) => {
    const globe = isLife ? m.leftGlobe : m.rightGlobe
    const boundsX = globe.cx - 40
    const boundsY = globe.cy - 40
    const potActive = isLife ? state.healthPotActive : state.manaPotActive
    const potPct = isLife ? (state.potionLifePercent ?? 0) / 100 : (state.potionManaPercent ?? 0) / 100
    ctx.save()

    if (hasMobileAtlas) {
      drawMobileOrb(ctx, mobileAtlas, globe.cx, globe.cy, globe.r, isLife ? 'life' : 'mana', ratio, {
        poisoned: isLife && Boolean(state.poisoned),
        potActive,
        potRatio: potPct,
      })
    } else {
      // 1) Wing background (`800CtrlPnl7.dc6`) drawn FIRST behind liquid
      if (isD2ImgReady(ctrlPnl)) {
        if (isLife) {
          ctx.drawImage(ctrlPnl, 0, 0, 117, 104, m.barX, m.barY, 117, 104)
        } else {
          ctx.drawImage(ctrlPnl, 683, 0, 117, 104, m.barX + m.barWidth - 117, m.barY, 117, 104)
        }
      }

      // 2) Translucent dark socket bowl inside the 80x80 globe socket
      ctx.beginPath()
      ctx.arc(globe.cx, globe.cy, globe.r, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(8, 6, 5, 0.58)'
      ctx.fill()

      // 3) Optional 25%-alpha potion regeneration preview + bottom-up source-clipped 80x80 liquid
      const liquidImg = isLife ? (state.poisoned && globePoison ? globePoison : globeLife) : globeMana
      if (isD2ImgReady(liquidImg)) {
        if (potActive && potPct > ratio) {
          const prevH = Math.round(80 * Math.min(1, potPct))
          if (prevH > 0) {
            ctx.save()
            ctx.globalAlpha = 0.28
            ctx.drawImage(
              liquidImg,
              0,
              80 - prevH,
              80,
              prevH,
              boundsX,
              boundsY + (80 - prevH),
              80,
              prevH,
            )
            ctx.restore()
          }
        }
        const clipH = Math.round(80 * ratio)
        if (clipH > 0) {
          ctx.drawImage(
            liquidImg,
            0,
            80 - clipH,
            80,
            clipH,
            boundsX,
            boundsY + (80 - clipH),
            80,
            clipH,
          )
        }
      } else {
        ctx.save()
        ctx.beginPath()
        ctx.arc(globe.cx, globe.cy, globe.r, 0, Math.PI * 2)
        if (typeof ctx.clip === 'function') ctx.clip()
        const fillH = Math.round(80 * ratio)
        ctx.fillStyle = isLife ? (state.poisoned ? '#2e7d32' : '#b71c1c') : '#0d47a1'
        ctx.fillRect(boundsX, boundsY + (80 - fillH), 80, fillH)
        ctx.restore()
      }

      // 4) Glass highlight & gargoyle claw overlap (`overlap.dc6`) drawn ON TOP
      if (isLife && isD2ImgReady(overlapLeft)) {
        ctx.drawImage(overlapLeft, m.barX + 28, m.barY + 11)
      } else if (!isLife && isD2ImgReady(overlapRight)) {
        ctx.drawImage(overlapRight, m.barX + m.barWidth - 110, m.barY + 7)
      }
    }

    const showNumeric = isLife
      ? Boolean(state.showLifeText) || ratio < 0.999
      : Boolean(state.showManaText) || ratio < 0.999
    if (showNumeric) {
      drawMobileLabel(
        isLife ? `${state.hp}/${state.maxHp}` : `${state.mana}/${state.maxMana}`,
        globe.cx,
        m.barY - 3,
        'white',
      )
    }
    ctx.restore()
  }

  drawAuthenticWingAndGlobe(true, hpRatio)
  drawAuthenticWingAndGlobe(false, manaRatio)

  drawCompactD2rSkillWheel(touch, {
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
  })

  ctx.restore()
}
