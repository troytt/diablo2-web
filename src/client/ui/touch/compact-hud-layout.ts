/**
 * Compact D2R mobile HUD & 6x2 skill wheel layout metrics and hit-testing.
 */

import { getAvailableSkillsForSide, isAuraSkill } from '../hotkeys.ts'
import {
  COMPACT_BELT_SLOT_GAP,
  COMPACT_BELT_SLOT_SIZE,
  COMPACT_HUD_HEIGHT,
  COMPACT_HUD_WIDTH,
  SKILL_WHEEL_ARC_ANGLES_DEG,
  SKILL_WHEEL_ARC_RADIUS,
  SKILL_WHEEL_MAIN_RADIUS,
  SKILL_WHEEL_SLOT_RADIUS,
  type CompactD2rHudMetrics,
  type CompactExtendedUtilityAction,
  type CompactHudHitResult,
  type CompactHudLayoutOptions,
  type CompactUtilityAction,
  type TouchHudContext,
  type WheelSkillPickerCellMetrics,
  type WheelSkillPickerMetrics,
} from './touch-types.ts'

/**
 * Compute pixel-exact geometry for the Phase 3 (#1383) D2R 524px Compact Center Bar,
 * Top-Right 6-in-1 Utility Bar (+ expandable secondary utility drawer), Bottom-Right 6x2 Skill Wheel,
 * and zero-occlusion Panel Context Strip (`y >= panelOffsetY + 556`) + Skill Bind Bar (`F1–F12`).
 */
export function computeCompactD2rHudMetrics(
  logicalWidth: number = 1280,
  logicalHeight: number = 600,
  options?: CompactHudLayoutOptions,
): CompactD2rHudMetrics {
  const barWidth = COMPACT_HUD_WIDTH
  const barHeight = COMPACT_HUD_HEIGHT
  const isNarrow4x3 = logicalWidth < 960
  const barX = isNarrow4x3
    ? Math.max(8, Math.round((logicalWidth - barWidth) / 2) - 110)
    : Math.round((logicalWidth - barWidth) / 2)
  const barY = logicalHeight - barHeight

  // Authentic 1.13c 80x80 globe socket centers inside 117x104 Demon/Angel wings (`globes.ts:152-160`)
  const leftGlobe = { cx: barX + 69, cy: barY + 51, r: 40 }
  const rightGlobe = { cx: barX + barWidth - 71, cy: barY + 51, r: 40 }
  const consoleBox = { x: barX + 102, y: barY + 28, width: barWidth - 204, height: 74 }

  const beltStartX = consoleBox.x + 12
  const beltRow0Y = barY + 31
  const beltSlots = ([0, 1, 2, 3] as const).map((col) => ({
    col,
    x: beltStartX + col * (COMPACT_BELT_SLOT_SIZE + COMPACT_BELT_SLOT_GAP),
    y: beltRow0Y,
    size: COMPACT_BELT_SLOT_SIZE,
  }))

  const beltTotalW = 4 * COMPACT_BELT_SLOT_SIZE + 3 * COMPACT_BELT_SLOT_GAP
  const popbeltDrawer = {
    x: beltStartX - 8,
    y: beltRow0Y - 3 * (COMPACT_BELT_SLOT_SIZE + 4) - 22,
    width: beltTotalW + 16,
    height: 3 * (COMPACT_BELT_SLOT_SIZE + 4) + 20,
  }

  const utilColX = beltStartX + beltTotalW + 8
  const refillBtn = { x: utilColX, y: barY + 28, width: 56, height: 32 }
  const runBtn = { x: utilColX, y: barY + 64, width: 56, height: 32 }

  const rightInset = Math.max(0, Math.min(48, Math.round(options?.marginRightPx ?? 0)))
  const is640 = logicalWidth <= 640
  const wheelCx = isNarrow4x3
    ? logicalWidth - 114 - rightInset
    : logicalWidth - 134 - rightInset
  const wheelCy = logicalHeight - (is640 ? 146 : 122)
  const effectiveArcRadius = isNarrow4x3 ? 114 : SKILL_WHEEL_ARC_RADIUS
  const arcSlots = ([0, 1, 2, 3, 4] as const).map((arcIndex) => {
    const rad = (SKILL_WHEEL_ARC_ANGLES_DEG[arcIndex] * Math.PI) / 180
    return {
      arcIndex,
      cx: Math.round(wheelCx + Math.cos(rad) * effectiveArcRadius),
      cy: Math.round(wheelCy + Math.sin(rad) * effectiveArcRadius),
      r: SKILL_WHEEL_SLOT_RADIUS,
    }
  })

  // Dock [左手 1/2 / 右手 2/2] (l2Btn) right beside the upper-right of the main wheel button
  // in the natural right-thumb arc (`y = wheelCy - 40`, between arcSlots[4] and weaponSwapBtn)
  const l2BtnRect = {
    x: wheelCx + 44,
    y: wheelCy - 40,
    width: 66,
    height: 40,
  }
  const topArcY = Math.min(...arcSlots.map((s) => s.cy - s.r))
  const l2PreviewBar = {
    x: logicalWidth <= 640 ? Math.max(12, Math.round((logicalWidth - 224) / 2)) : Math.max(12, wheelCx - 118),
    y: Math.max(62, topArcY - 38),
    width: 224,
    height: 32,
    l2Btn: l2BtnRect,
  }

  // Zero-overlap placement on 640x480, narrow 800x600, and widescreen 1068x600 / 1280x720
  const weaponSwapBtn = { x: wheelCx + 44, y: wheelCy + 36, width: 66, height: 40 }
  const lootBtn = is640
    ? { cx: weaponSwapBtn.x + weaponSwapBtn.width / 2, cy: logicalHeight - 34, r: 30 }
    : isNarrow4x3
      ? { cx: wheelCx - 86, cy: wheelCy + 60, r: 30 }
      : { cx: wheelCx - 92, cy: wheelCy + 58, r: 30 }

  const utilDefinitions: readonly {
    action: CompactUtilityAction
    labelZh: string
    labelEn: string
  }[] = [
    { action: 'char', labelZh: '人物', labelEn: 'Char' },
    { action: 'inv', labelZh: '背包', labelEn: 'Inv' },
    { action: 'skill', labelZh: '技能', labelEn: 'Skills' },
    { action: 'automap', labelZh: '地图', labelEn: 'Map' },
    { action: 'altLabels', labelZh: '拾取显名', labelEn: 'Loot' },
    { action: 'menu', labelZh: '菜单', labelEn: 'Menu' },
  ]
  const utilBtnW = 48
  const utilBtnH = 44
  const utilBtnGap = 6
  const utilTotalW = utilDefinitions.length * utilBtnW + (utilDefinitions.length - 1) * utilBtnGap
  const utilBarX = logicalWidth - utilTotalW - 20 - rightInset
  const portraitRight = options?.portraitRight ?? 0
  const utilBarY = utilBarX - 58 < portraitRight ? 72 : 10
  const baseMoreX = Math.max(8, utilBarX - 8 - 46)
  const dockBelow = utilBarY === 10 && baseMoreX - 50 < portraitRight
  const gripW = 44
  const gripH = 44
  const startX = dockBelow ? baseMoreX : Math.max(4, baseMoreX - gripW - 6)
  const endX = logicalWidth - gripW - 6 - rightInset
  const slide = Math.max(0, Math.min(1, options?.utilitySlide ?? (options?.utilityBarCollapsed ? 1 : 0)))
  const utilityTravel = Math.max(1, endX - startX)
  const utilityOffset = Math.round((utilityTravel + (dockBelow ? 50 : 0)) * slide)
  const utilityGrip = {
    x: startX + Math.round(utilityTravel * slide),
    y: dockBelow ? Math.round((utilBarY + utilBtnH + 6) * (1 - slide) + 10 * slide) : utilBarY,
    width: gripW,
    height: gripH,
  }
  const topUtilityBar = {
    x: utilBarX - 8 + utilityOffset,
    y: utilBarY - 4,
    width: utilTotalW + 16,
    height: utilBtnH + 10,
    buttons: utilDefinitions.map((def, idx) => ({
      ...def,
      x: utilBarX + idx * (utilBtnW + utilBtnGap) + utilityOffset,
      y: utilBarY,
      width: utilBtnW,
      height: utilBtnH,
    })),
  }

  const moreUtilityBtn = {
    x: baseMoreX + utilityOffset,
    y: utilBarY,
    width: 42,
    height: utilBtnH,
  }

  const extDefs: readonly {
    action: CompactExtendedUtilityAction
    labelZh: string
    labelEn: string
  }[] = [
    { action: 'quest', labelZh: '任务', labelEn: 'Quests' },
    { action: 'merc', labelZh: '佣兵', labelEn: 'Merc' },
    { action: 'party', labelZh: '队伍', labelEn: 'Party' },
    { action: 'msg', labelZh: '日志', labelEn: 'Log' },
    { action: 'chat', labelZh: '聊天', labelEn: 'Chat' },
  ]
  const extBtnW = 56
  const extBtnH = 40
  const extGap = 6
  const extTotalW = extDefs.length * extBtnW + (extDefs.length - 1) * extGap
  const extDrawerX = Math.max(8, topUtilityBar.x + topUtilityBar.width - extTotalW - 12)
  const extDrawerY = topUtilityBar.y + topUtilityBar.height + 4
  const extendedUtilityDrawer = {
    x: extDrawerX,
    y: extDrawerY,
    width: extTotalW + 12,
    height: extBtnH + 10,
    buttons: extDefs.map((def, idx) => ({
      ...def,
      x: extDrawerX + 6 + idx * (extBtnW + extGap),
      y: extDrawerY + 5,
      width: extBtnW,
      height: extBtnH,
    })),
  }

  // Non-overlapping Panel Context Strip strictly below 1.13c 400x553 dock panels (`panelOffsetY + 555`)
  const panelOffsetY =
    options?.panelOffsetY ?? (logicalHeight > 600 ? Math.floor((logicalHeight - 600) / 2) : 0)
  const stripDefs: readonly {
    action: CompactUtilityAction | CompactExtendedUtilityAction
    labelZh: string
    labelEn: string
  }[] = [
    { action: 'char', labelZh: '人物', labelEn: 'Char' },
    { action: 'inv', labelZh: '背包', labelEn: 'Inv' },
    { action: 'skill', labelZh: '技能', labelEn: 'Skills' },
    { action: 'quest', labelZh: '任务', labelEn: 'Quests' },
    { action: 'merc', labelZh: '佣兵', labelEn: 'Merc' },
    { action: 'party', labelZh: '队伍', labelEn: 'Party' },
    { action: 'closePanels', labelZh: '返回战斗', labelEn: 'Resume' },
  ]
  const stripBtnW = 78
  const stripBtnH = 36
  const stripGap = 6
  const stripInnerW = stripDefs.length * stripBtnW + (stripDefs.length - 1) * stripGap
  const stripW = stripInnerW + 16
  const stripH = stripBtnH + 8
  const stripX = Math.max(8, Math.round((logicalWidth - stripW) / 2))
  const stripY = Math.min(logicalHeight - stripH - 1, panelOffsetY + 555)
  const panelContextStrip = {
    x: stripX,
    y: stripY,
    width: stripW,
    height: stripH,
    buttons: stripDefs.map((def, idx) => ({
      ...def,
      x: stripX + 8 + idx * (stripBtnW + stripGap),
      y: stripY + 4,
      width: stripBtnW,
      height: stripBtnH,
    })),
  }

  let wheelSkillPicker: WheelSkillPickerMetrics | null = null
  const pickerSlot = options?.wheelPickerSlotIndex
  if (
    pickerSlot !== null &&
    pickerSlot !== undefined &&
    Number.isInteger(pickerSlot) &&
    pickerSlot >= 0 &&
    pickerSlot <= 11
  ) {
    const side: 'left' | 'right' = pickerSlot < 6 ? 'left' : 'right'
    const keyLabel = `F${pickerSlot + 1}`
    const candidateSkills = getAvailableSkillsForSide(
      side,
      options?.availableSkills ?? [],
      options?.weaponEquipState,
    )
    const cols = Math.min(6, Math.max(4, Math.ceil(Math.sqrt(Math.max(1, candidateSkills.length)))))
    const rows = Math.max(1, Math.ceil(candidateSkills.length / cols))
    const cellSize = 46
    const cellGap = 6
    const padX = 12
    const headerH = 34
    const bottomPad = 12
    const gridW = cols * cellSize + (cols - 1) * cellGap
    const pickerW = Math.max(256, gridW + padX * 2)
    const pickerH = headerH + rows * cellSize + (rows - 1) * cellGap + bottomPad
    const pickerX = Math.max(
      12,
      Math.min(logicalWidth - pickerW - 16 - rightInset, Math.round(wheelCx - pickerW * 0.65)),
    )
    const pickerY = Math.max(
      64,
      Math.min(
        logicalHeight - pickerH - 116,
        Math.round(wheelCy - SKILL_WHEEL_ARC_RADIUS - pickerH + 24),
      ),
    )
    const clearBtn = {
      x: pickerX + pickerW - 100,
      y: pickerY + 5,
      width: 44,
      height: 24,
    }
    const closeBtn = {
      x: pickerX + pickerW - 50,
      y: pickerY + 5,
      width: 42,
      height: 24,
    }
    const cells: WheelSkillPickerCellMetrics[] = candidateSkills.map((sk, idx) => {
      const r = Math.floor(idx / cols)
      const c = idx % cols
      return {
        index: idx,
        skillId: sk.skillId,
        ...(sk.itemId !== undefined ? { itemId: sk.itemId } : {}),
        name: sk.name,
        ...(sk.nameZh !== undefined ? { nameZh: sk.nameZh } : {}),
        isAura: isAuraSkill(sk.skillId) || Boolean(sk.isAura),
        x: pickerX + padX + c * (cellSize + cellGap),
        y: pickerY + headerH + r * (cellSize + cellGap),
        width: cellSize,
        height: cellSize,
      }
    })
    wheelSkillPicker = {
      hotkeyIndex: pickerSlot,
      keyLabel,
      side,
      x: pickerX,
      y: pickerY,
      width: pickerW,
      height: pickerH,
      clearBtn,
      closeBtn,
      cells,
    }
  }

  return {
    logicalWidth,
    logicalHeight,
    barX,
    barY,
    barWidth,
    barHeight,
    leftGlobe,
    rightGlobe,
    consoleBox,
    beltSlots,
    popbeltDrawer,
    refillBtn,
    runBtn,
    wheel: {
      cx: wheelCx,
      cy: wheelCy,
      mainR: SKILL_WHEEL_MAIN_RADIUS,
      arcRadius: SKILL_WHEEL_ARC_RADIUS,
      slotR: SKILL_WHEEL_SLOT_RADIUS,
      arcSlots,
    },
    l2PreviewBar,
    lootBtn,
    weaponSwapBtn,
    topUtilityBar,
    moreUtilityBtn,
    utilityGrip,
    utilityTravel,
    extendedUtilityDrawer,
    panelContextStrip,
    wheelSkillPicker,
  }
}

export function pointInRect(
  x: number,
  y: number,
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

function pointInCircle(x: number, y: number, cx: number, cy: number, r: number): boolean {
  return Math.hypot(x - cx, y - cy) <= r
}

/**
 * Hit-test the Phase 3 D2R Compact Center Bar, 6x2 Skill Wheel, Top-Right Utility Bar,
 * or non-overlapping Panel Context Strip when `options.context === 'panel'`.
 */
export function hitTestCompactD2rHud(
  x: number,
  y: number,
  logicalWidth: number,
  logicalHeight: number,
  beltExpanded: boolean = false,
  activeBank: 0 | 1 = 0,
  options?: CompactHudLayoutOptions,
): CompactHudHitResult | null {
  const context: TouchHudContext = options?.context ?? 'world'
  if (context === 'menu' || context === 'dialog') {
    return null
  }
  const m = computeCompactD2rHudMetrics(logicalWidth, logicalHeight, options)

  if (context === 'panel') {
    for (const btn of m.panelContextStrip.buttons) {
      if (pointInRect(x, y, btn)) {
        if (
          btn.action === 'char' ||
          btn.action === 'inv' ||
          btn.action === 'skill' ||
          btn.action === 'automap' ||
          btn.action === 'altLabels' ||
          btn.action === 'menu'
        ) {
          return { kind: 'utilityAction', action: btn.action }
        }
        return { kind: 'extendedUtilityAction', action: btn.action }
      }
    }
    if (pointInRect(x, y, m.panelContextStrip)) {
      return { kind: 'compactBarChrome' }
    }
    return null
  }

  // 0. Wheel Skill Picker Popup (when open for a satellite slot)
  if (m.wheelSkillPicker !== null) {
    const picker = m.wheelSkillPicker
    if (pointInRect(x, y, picker.closeBtn)) {
      return { kind: 'wheelSkillPickerClose' }
    }
    if (pointInRect(x, y, picker.clearBtn)) {
      return {
        kind: 'wheelSkillPickerClear',
        hotkeyIndex: picker.hotkeyIndex,
        side: picker.side,
      }
    }
    for (const cell of picker.cells) {
      if (pointInRect(x, y, cell)) {
        return {
          kind: 'wheelSkillPickerSelect',
          hotkeyIndex: picker.hotkeyIndex,
          side: picker.side,
          skillId: cell.skillId,
          ...(cell.itemId !== undefined ? { itemId: cell.itemId } : {}),
        }
      }
    }
    if (pointInRect(x, y, picker)) {
      return { kind: 'compactBarChrome' }
    }
  }

  const bankOffset = activeBank === 1 ? 6 : 0

  // 1. Top-Right 6-in-1 Utility Bar + Collapse/Expand Grip + More Toggle + Extended Drawer
  if (options?.utilityMoving) {
    if (
      pointInRect(x, y, m.utilityGrip) ||
      pointInRect(x, y, m.topUtilityBar) ||
      pointInRect(x, y, m.moreUtilityBtn)
    ) {
      return { kind: 'compactBarChrome' }
    }
  } else if (pointInRect(x, y, m.utilityGrip)) {
    return { kind: 'utilityBarToggle' }
  } else if (!options?.utilityBarCollapsed) {
    for (const btn of m.topUtilityBar.buttons) {
      if (pointInRect(x, y, btn)) {
        return { kind: 'utilityAction', action: btn.action }
      }
    }
    if (pointInRect(x, y, m.moreUtilityBtn)) {
      return { kind: 'moreUtilityToggle' }
    }
    if (options?.utilityMenuExpanded && pointInRect(x, y, m.extendedUtilityDrawer)) {
      for (const btn of m.extendedUtilityDrawer.buttons) {
        if (pointInRect(x, y, btn)) {
          return { kind: 'extendedUtilityAction', action: btn.action }
        }
      }
      return { kind: 'compactBarChrome' }
    }
  }

  // 2. Popbelt Expanded Drawer (rows 1..maxRows-1)
  if (beltExpanded) {
    const maxExtraRows = Math.max(1, Math.min(3, (options?.beltMaxRows ?? 4) - 1))
    const dynamicDrawerY =
      m.beltSlots[0]!.y - maxExtraRows * (COMPACT_BELT_SLOT_SIZE + 4) - 22
    const dynamicDrawer = {
      x: m.popbeltDrawer.x,
      y: dynamicDrawerY,
      width: m.popbeltDrawer.width,
      height: m.beltSlots[0]!.y - dynamicDrawerY - 2,
    }
    if (pointInRect(x, y, dynamicDrawer)) {
      const beltStartX = m.beltSlots[0]!.x
      const beltRow0Y = m.beltSlots[0]!.y
      for (const r of [1, 2, 3] as const) {
        if (r > maxExtraRows) continue
        const cellY = beltRow0Y - r * (COMPACT_BELT_SLOT_SIZE + 4)
        for (const c of [0, 1, 2, 3] as const) {
          const cellX = beltStartX + c * (COMPACT_BELT_SLOT_SIZE + COMPACT_BELT_SLOT_GAP)
          if (
            x >= cellX &&
            x <= cellX + COMPACT_BELT_SLOT_SIZE &&
            y >= cellY &&
            y <= cellY + COMPACT_BELT_SLOT_SIZE
          ) {
            return { kind: 'popbeltCell', col: c, row: r }
          }
        }
      }
      return { kind: 'compactBarChrome' }
    }
  }

  // 3. L2 Bank Switcher Pill Button
  if (pointInRect(x, y, m.l2PreviewBar.l2Btn)) {
    return { kind: 'l2BankSwitch' }
  }

  // 4. Primary Skill Wheel Slot (F6 in Bank 0 -> hotkeyIndex 5; F12 in Bank 1 -> hotkeyIndex 11)
  if (pointInCircle(x, y, m.wheel.cx, m.wheel.cy, m.wheel.mainR + 4)) {
    return { kind: 'primarySkill', hotkeyIndex: bankOffset + 5 }
  }

  // 5. 5 Satellite Arc Skill Slots (F1..F5 in Bank 0 -> 0..4; F7..F11 in Bank 1 -> 6..10)
  for (const slot of m.wheel.arcSlots) {
    if (pointInCircle(x, y, slot.cx, slot.cy, slot.r + 3)) {
      return {
        kind: 'wheelSkill',
        arcIndex: slot.arcIndex,
        hotkeyIndex: bankOffset + slot.arcIndex,
      }
    }
  }

  // 6. Dedicated Context Loot / Interact Button ([A])
  if (pointInCircle(x, y, m.lootBtn.cx, m.lootBtn.cy, m.lootBtn.r + 2)) {
    return { kind: 'contextLootInteract' }
  }

  // 7. Weapon Swap Button ([W 武器 I/II])
  if (pointInRect(x, y, m.weaponSwapBtn)) {
    return { kind: 'weaponSwap' }
  }

  // 8. Enlarged 4x1 Belt Slots
  for (const b of m.beltSlots) {
    if (x >= b.x && x <= b.x + b.size && y >= b.y && y <= b.y + b.size) {
      return { kind: 'beltSlot', col: b.col }
    }
  }

  // 9. Belt Auto-Refill & Run/Walk Toggle Buttons
  if (pointInRect(x, y, m.refillBtn)) {
    return { kind: 'beltAutoRefill' }
  }
  if (pointInRect(x, y, m.runBtn)) {
    return { kind: 'runToggle' }
  }

  // 10. Life & Mana Globes
  if (pointInCircle(x, y, m.leftGlobe.cx, m.leftGlobe.cy, m.leftGlobe.r)) {
    return { kind: 'lifeGlobe' }
  }
  if (pointInCircle(x, y, m.rightGlobe.cx, m.rightGlobe.cy, m.rightGlobe.r)) {
    return { kind: 'manaGlobe' }
  }

  // 11. Any remaining part of the 524px Compact Center Bar
  if (
    x >= m.barX &&
    x <= m.barX + m.barWidth &&
    y >= m.barY + 24 &&
    y <= m.barY + m.barHeight
  ) {
    return { kind: 'compactBarChrome' }
  }

  return null
}
