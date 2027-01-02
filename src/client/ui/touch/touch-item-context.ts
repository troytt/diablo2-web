/**
 * Phase 4 touch panel item inspection, comparison card, context action bar, and batch stat helpers.
 */

import { isAutoBeltablePotion } from '../belt.ts'
import type { BaseStatKey } from '../character-sheet.ts'
import type { D2FontRenderer } from '../font.ts'
import { isUsableRightClickItem, type EquipSlotId, type UiInventoryItem } from '../inventory.ts'
import { pointInRect } from './compact-hud-layout.ts'
import { drawD2StoneButton, drawD2StonePanelBox } from './stone-primitives.ts'
import type { TouchControlsContext } from './touch-context.ts'
import type {
  SelectedItemContextOverlayContext,
  TouchActionBarLayout,
  TouchContextActionButton,
  TouchContextActionKind,
  TouchContextActionSpec,
  TouchSelectedPanelItem,
} from './touch-types.ts'

/**
 * Resolve the currently equipped counterpart item for side-by-side `[已穿戴] vs [当前选中]` comparison.
 */
export function resolveEquippedComparisonCounterpart(
  selectedItem: UiInventoryItem,
  equipped: Partial<Record<EquipSlotId, UiInventoryItem>>,
): UiInventoryItem | null {
  if (!selectedItem.allowedSlots || selectedItem.allowedSlots.length === 0) {
    return null
  }
  for (const slot of selectedItem.allowedSlots) {
    const eq = equipped[slot]
    if (eq && eq.id !== selectedItem.id) {
      return eq
    }
  }
  return null
}

/**
 * Build context-sensitive one-tap action buttons (`[穿戴/替换]`, `[使用/鉴定]`, `[装入腰带]`,
 * `[存入箱子]`, `[放入方块]`, `[购买/出售]`, `[给佣兵]`, `[丢弃]`) for a tap-selected item.
 */
export function buildTouchContextActions(
  selected: TouchSelectedPanelItem,
  context: {
    readonly leftPanel: string
    readonly rightPanel: string
    readonly vendorMode?: 'trade' | 'gamble' | undefined
  },
): TouchContextActionSpec[] {
  const actions: TouchContextActionSpec[] = []
  const { item, source } = selected

  if (source === 'vendor') {
    actions.push({
      action: 'buy',
      labelZh: context.vendorMode === 'gamble' ? '赌博购买' : '购买',
      labelEn: context.vendorMode === 'gamble' ? 'Gamble' : 'Buy',
    })
    return actions
  }

  if (context.leftPanel === 'vendor' && source === 'inv') {
    actions.push({ action: 'sell', labelZh: '出售', labelEn: 'Sell' })
  }

  if (source === 'equip') {
    actions.push({ action: 'unequip', labelZh: '卸下至背包', labelEn: 'Unequip' })
  } else if (item.allowedSlots && item.allowedSlots.length > 0) {
    actions.push({ action: 'equip', labelZh: '穿戴/替换', labelEn: 'Equip' })
  }

  if (isUsableRightClickItem(item.code ?? '')) {
    actions.push({ action: 'use', labelZh: '使用/鉴定', labelEn: 'Use' })
  }

  if (isAutoBeltablePotion(item)) {
    actions.push({ action: 'putBelt', labelZh: '装入腰带', labelEn: 'Belt' })
  }

  if (context.leftPanel === 'stash') {
    if (source === 'inv') {
      actions.push({ action: 'toStash', labelZh: '存入箱子', labelEn: 'To Stash' })
    } else if (source === 'stash') {
      actions.push({ action: 'toBag', labelZh: '取出至背包', labelEn: 'To Bag' })
    }
  }

  if (context.leftPanel === 'cube') {
    if (source === 'inv') {
      actions.push({ action: 'toCube', labelZh: '放入方块', labelEn: 'To Cube' })
    } else if (source === 'cube') {
      actions.push({ action: 'toBag', labelZh: '取出至背包', labelEn: 'To Bag' })
    }
  }

  if (context.leftPanel === 'merc' && source === 'inv' && item.allowedSlots.length > 0) {
    actions.push({ action: 'equipMerc', labelZh: '给佣兵穿戴', labelEn: 'Equip Merc' })
  }

  actions.push({ action: 'drop', labelZh: '丢弃', labelEn: 'Drop' })
  return actions
}

export function computeTouchActionBarLayout(
  selected: TouchSelectedPanelItem,
  actions: readonly TouchContextActionSpec[],
  equippedCounterpart: UiInventoryItem | null,
  logicalWidth: number = 800,
  logicalHeight: number = 600,
): TouchActionBarLayout {
  const count = Math.max(1, actions.length)
  const btnGap = count >= 5 ? 5 : 6
  const paddingX = 8
  const paddingY = 6
  const btnWidth =
    count >= 5
      ? Math.min(76, Math.floor((384 - paddingX * 2 - (count - 1) * btnGap) / count))
      : 76
  const btnHeight = 36
  const totalBtnsW = count * btnWidth + Math.max(0, count - 1) * btnGap
  const barWidth = totalBtnsW + paddingX * 2
  const barHeight = btnHeight + paddingY * 2

  const rawBarX = Math.round(selected.anchorX - barWidth / 2 + 16)
  const barX = Math.max(12, Math.min(logicalWidth - barWidth - 12, rawBarX))
  const rawBarY = selected.anchorY + 64
  const barY =
    rawBarY + barHeight <= logicalHeight - 60
      ? rawBarY
      : Math.max(12, selected.anchorY - barHeight - 8)

  const buttons: TouchContextActionButton[] = actions.map((spec, idx) => ({
    ...spec,
    x: barX + paddingX + idx * (btnWidth + btnGap),
    y: barY + paddingY,
    width: btnWidth,
    height: btnHeight,
  }))

  const cardW = 196
  const maxStatLines = Math.min(
    12,
    Math.max(selected.item.stats?.length ?? 0, equippedCounterpart?.stats?.length ?? 0),
  )
  const cardH = Math.max(68, 30 + maxStatLines * 13)
  const selectedCardX = Math.max(
    12,
    Math.min(logicalWidth - cardW - 12, barX),
  )
  const selectedCardY =
    barY - cardH - 6 >= 10
      ? barY - cardH - 6
      : Math.min(logicalHeight - cardH - 48, barY + barHeight + 6)
  const selectedCard = {
    x: selectedCardX,
    y: Math.max(10, selectedCardY),
    width: cardW,
    height: cardH,
  }

  const equippedCard = equippedCounterpart
    ? {
        x:
          selectedCardX >= cardW + 20
            ? selectedCardX - cardW - 8
            : Math.min(logicalWidth - cardW - 12, selectedCardX + cardW + 8),
        y: Math.max(10, selectedCardY),
        width: cardW,
        height: cardH,
      }
    : null

  return {
    barX,
    barY,
    barWidth,
    barHeight,
    buttons,
    selectedCard,
    equippedCard,
  }
}

export function hitTestTouchActionBar(
  x: number,
  y: number,
  layout: TouchActionBarLayout | null,
): TouchContextActionKind | null {
  if (!layout) return null
  for (const btn of layout.buttons) {
    if (pointInRect(x, y, btn)) {
      return btn.action
    }
  }
  return null
}

/**
 * Allocate `1` or up to `5` stat points in a single tap (`[+1]` / `[+5]` touch controls,
 * replacing PC `Shift + Left-Click` batch stat allocation).
 */
export function allocateStatPointsBatch(
  stat: BaseStatKey,
  requestedCount: 1 | 5,
  unspentPoints: number,
  allocateSingle: (stat: BaseStatKey) => void,
): number {
  const actual = Math.max(0, Math.min(requestedCount, Math.floor(unspentPoints)))
  for (let i = 0; i < actual; i++) {
    allocateSingle(stat)
  }
  return actual
}

export function drawTouchSelectedItemContextOverlay(
  touch: TouchControlsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  context: SelectedItemContextOverlayContext,
): TouchActionBarLayout | null {
  if (!touch.selectedPanelItem) return null
  const isZh = (context.lang ?? 'CHI') !== 'ENG'
  const ctrlPnl = context.images?.get('ctrlPnl')
  const miniPanelImg = context.images?.get('miniPanel')
  const btnMediumImg = context.images?.get('btnMedium')
  const levelSocketImg = context.images?.get('levelSocket')
  const actions = buildTouchContextActions(touch.selectedPanelItem, {
    leftPanel: context.leftPanel,
    rightPanel: context.rightPanel,
    vendorMode: context.vendorMode,
  })
  const equippedCounterpart = resolveEquippedComparisonCounterpart(
    touch.selectedPanelItem.item,
    context.equipped,
  )
  const layout = computeTouchActionBarLayout(
    touch.selectedPanelItem,
    actions,
    equippedCounterpart,
    context.logicalWidth,
    context.logicalHeight,
  )

  const resolveQualityColor = (
    item: UiInventoryItem,
  ): 'gold' | 'green' | 'yellow' | 'blue' | 'gray' | 'white' | 'orange' => {
    switch (item.quality) {
      case 'unique':
        return 'gold'
      case 'set':
        return 'green'
      case 'rare':
        return 'yellow'
      case 'magic':
        return 'blue'
      case 'craft':
      case 'rune':
        return 'orange'
      default:
        return item.ethereal || (item.sockets ?? 0) > 0 ? 'gray' : 'white'
    }
  }

  const drawItemStatCard = (
    rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
    item: UiInventoryItem,
    badge: string,
    borderColor: string,
  ) => {
    drawD2StonePanelBox(
      ctx,
      ctrlPnl,
      miniPanelImg,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      borderColor,
      'rgba(10, 8, 6, 0.96)',
      1.6,
    )
    const displayName = isZh ? item.nameZh || item.name : item.name || item.nameZh || item.code
    font.drawText(ctx, `${badge} ${displayName}`, rect.x + 8, rect.y + 16, {
      font: 'font6',
      color: resolveQualityColor(item),
      align: 'left',
    })
    const stats = item.stats ?? []
    const maxLines = Math.min(stats.length, Math.max(1, Math.floor((rect.height - 24) / 13)))
    for (let i = 0; i < maxLines; i++) {
      const st = stats[i]
      if (!st) continue
      font.drawText(ctx, st.text, rect.x + 8, rect.y + 30 + i * 13, {
        font: 'font6',
        color: st.color ?? 'blue',
        align: 'left',
      })
    }
    if (!item.identified) {
      font.drawText(
        ctx,
        isZh ? '未鉴定' : 'Unidentified',
        rect.x + 8,
        rect.y + 30 + maxLines * 13,
        { font: 'font6', color: 'red', align: 'left' },
      )
    }
  }

  ctx.save()
  // 1. Highlight frame around tap-locked item slot
  ctx.strokeStyle = '#ffd54f'
  ctx.lineWidth = 2.4
  ctx.strokeRect(
    touch.selectedPanelItem.anchorX - 2,
    touch.selectedPanelItem.anchorY - 2,
    (touch.selectedPanelItem.item.invWidth || 1) * 29 + 4,
    (touch.selectedPanelItem.item.invHeight || 1) * 29 + 4,
  )

  // 2. Side-by-Side Comparison Cards ([已穿戴] vs [选中]) with full item stats
  if (layout.equippedCard && equippedCounterpart) {
    drawItemStatCard(
      layout.equippedCard,
      equippedCounterpart,
      isZh ? '[已穿戴]' : '[Equipped]',
      '#7e653a',
    )
  }

  drawItemStatCard(
    layout.selectedCard,
    touch.selectedPanelItem.item,
    isZh ? '[选中]' : '[Selected]',
    '#ffd54f',
  )

  // 3. Context Action Bar Buttons
  drawD2StonePanelBox(
    ctx,
    ctrlPnl,
    miniPanelImg,
    layout.barX,
    layout.barY,
    layout.barWidth,
    layout.barHeight,
    '#c7a158',
    'rgba(14, 11, 8, 0.96)',
    1.6,
  )

  for (const btn of layout.buttons) {
    const isDrop = btn.action === 'drop'
    drawD2StoneButton(
      ctx,
      btnMediumImg,
      levelSocketImg,
      btn.x,
      btn.y,
      btn.width,
      btn.height,
      false,
      isDrop ? '#ef5350' : '#ffd54f',
      isDrop ? 'rgba(68, 20, 20, 0.94)' : 'rgba(38, 30, 18, 0.94)',
      1.3,
    )
    font.drawText(
      ctx,
      isZh ? btn.labelZh : btn.labelEn,
      Math.round(btn.x + btn.width / 2),
      Math.round(btn.y + 22),
      {
        font: 'font6',
        color: isDrop ? 'red' : 'gold',
        align: 'center',
      },
    )
  }
  ctx.restore()
  return layout
}
