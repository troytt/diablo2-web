import type {
  NpcConfirmDialogState113c,
  NpcConfirmDialogType113c,
  NpcTransactionErrorModalState113c,
  WorldPanelsContext,
} from '../world-panels-context.ts'
import { D2FontRenderer, type D2ColorCode } from '../font.ts'
import { formatInt32WithCommas113c } from '../../../common/ui/d2lang-text-113c.ts'
import { GRID_ITEM_BG_GREEN, GRID_ITEM_BG_RED, canPlayerUseUiItem, classifyHandSlotItem, getInventoryLayout, isUiItemUnidentified, type InventoryPanel, type PlayerItemRequirementContext, type UiInventoryItem } from '../inventory.ts'
import { requireTbl } from '../../i18n/lang.ts'
import {
  hirelingPassesItemClassRestriction113c,
  resolveHirelingSlotPreviewTint113c,
  type HirelingSlotPreviewInput113c,
} from '../../../common/items/hireling-equip-preview-113c.ts'
import {
  getItemBaseEquipMeta113c,
  getItemTypeEquipMeta113c,
  resolveValidBodySlotsForType113c,
} from '../../../common/items/equip-req-113c.ts'
import { getEffectiveItemReqClass } from '../../../common/items/item-bridge.ts'
import { getTownNpcDescriptorByHcIdx } from '../../../common/units/npc-table.ts'
import { HIRELING_RECORDS, formatHirelingCandidateLines, resolveHirelingName } from '../../../common/units/hireling-table.ts'
import { reportMissingArt } from '../../config/missing-art.ts'
import { HIRE_DIALOG_WIDTH, HIRE_DIALOG_HEIGHT, HIRE_LIST_Y_OFFSET, HIRE_VISIBLE_CANDIDATES, HIRE_ROW_HEIGHT, HIRE_SLIDER_X_OFFSET, HIRE_SLIDER_Y_OFFSET, HIRE_TRACK_SEGMENTS, HIRE_CONFIRM_WIDTH, HIRE_CONFIRM_HEIGHT, STONE_BOX_BG_FILL, BUTTON_HOVER_BOX_PAD_X, BUTTON_HOVER_BOX_MIN_W, BUTTON_HOVER_BOX_H, BUTTON_HOVER_TEXT_OFFSET_Y, computeNpcMenuAnchor } from './panel-layout-constants.ts'
import { drawStoneBoxFrame } from './npc-dialog-menu.ts'

export type {
  NpcConfirmDialogState113c,
  NpcConfirmDialogType113c,
  NpcTransactionErrorModalState113c,
}


export const NPC_CONFIRM_PROMPT_TBL_KEYS_113C: Readonly<Record<NpcConfirmDialogType113c, string>> = {
  1: 'VerifyTransaction5', // 0x0D14 Buy
  2: 'VerifyTransaction4', // 0x0D13 Sell
  3: 'VerifyTransaction8', // 0x0D17 Repair
  4: 'VerifyTransaction7', // 0x0D16 Identify
  5: 'VerifyTransaction9', // 0x0D18 Replace Mercenary
}

export function computeNpcConfirmDialogRect113c(
  anchorX: number | undefined,
  anchorY: number | undefined,
  confirmW: number,
  confirmH: number,
  screenWidth: number,
  screenHeight: number,
): { x: number; y: number; w: number; h: number } {
  // D2Client.dll 0x6FAF752E..0x6FAF7553 -> 0x6FB53E40 -> 0x6FB53580:
  // Cursor-anchored centered on (mouseX, mouseY) and clamped to viewport with 10px margin and 48px bottom bar pad.
  let cx =
    anchorX !== undefined
      ? Math.round(anchorX - confirmW / 2)
      : Math.floor((screenWidth - confirmW) / 2)
  let cy =
    anchorY !== undefined
      ? Math.round(anchorY - confirmH / 2)
      : Math.floor(screenHeight / 2) - 110
  cx = Math.max(10, Math.min(screenWidth - confirmW - 10, cx))
  cy = Math.max(10, Math.min(screenHeight - 48 - confirmH, cy))
  return { x: cx, y: cy, w: confirmW, h: confirmH }
}

/**
 * `D2Client.dll 0x6FB53E40(x, y, w=0, h=0)`: auto-size NPC transaction confirmation stone box
 * width to fit the longest `font16` line cleanly inside the stone frame (never overflowing 300 px).
 */
export function resolveNpcConfirmDialogWidth113c(
  font: D2FontRenderer | null | undefined,
  lines: readonly string[],
  screenWidth: number,
): number {
  let maxTextW = 0
  for (const line of lines) {
    if (!line) continue
    const measured =
      font && typeof (font as { measureText?: (t: string, f?: string) => number }).measureText === 'function'
        ? font.measureText(line, 'font16')
        : line.length * 10
    if (Number.isFinite(measured) && measured > maxTextW) {
      maxTextW = measured
    }
  }
  const desired = Math.max(HIRE_CONFIRM_WIDTH, Math.ceil(maxTextW) + 36)
  return Math.min(Math.max(HIRE_CONFIRM_WIDTH, screenWidth - 16), desired)
}

/**
 * Test if a point falls within the 1.13c centered Mercenary Hire dialog (0x6faf9440)
 * or the Replace Mercenary confirmation dialog (0x6faf7500).
 */
export function isPointInHireMercDialogImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): boolean {
  if (this._activePanel !== 'hire' && !this.replaceMercConfirmOpen) return false
  const dialogX = Math.floor((screenWidth - HIRE_DIALOG_WIDTH) / 2)
  const dialogY = Math.floor(screenHeight / 2) - 195
  const inHireDialog =
    logicalX >= dialogX &&
    logicalX <= dialogX + HIRE_DIALOG_WIDTH &&
    logicalY >= dialogY &&
    logicalY <= dialogY + HIRE_DIALOG_HEIGHT
  if (this.replaceMercConfirmOpen) {
    const validFont = this.font ?? this.defaultFont
    const confirmW = resolveNpcConfirmDialogWidth113c(
      validFont,
      [requireTbl('VerifyTransaction9', this.lang)],
      screenWidth,
    )
    const rect = computeNpcConfirmDialogRect113c(
      this.replaceMercConfirmAnchor?.x,
      this.replaceMercConfirmAnchor?.y,
      confirmW,
      HIRE_CONFIRM_HEIGHT,
      screenWidth,
      screenHeight,
    )
    const inConfirmDialog =
      logicalX >= rect.x &&
      logicalX <= rect.x + rect.w &&
      logicalY >= rect.y &&
      logicalY <= rect.y + rect.h
    return inConfirmDialog || inHireDialog
  }
  return inHireDialog
}
/**
 * Handle mouse hover movement over the Mercenary Hire dialog and its scrollable candidate list.
 */
export function handleHireMercMoveImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  if (this._activePanel !== 'hire') return
  if (this.replaceMercConfirmOpen) {
    const validFont = this.font ?? this.defaultFont
    const confirmW = resolveNpcConfirmDialogWidth113c(
      validFont,
      [requireTbl('VerifyTransaction9', this.lang)],
      screenWidth,
    )
    const rect = computeNpcConfirmDialogRect113c(
      this.replaceMercConfirmAnchor?.x,
      this.replaceMercConfirmAnchor?.y,
      confirmW,
      HIRE_CONFIRM_HEIGHT,
      screenWidth,
      screenHeight,
    )
    const cx = rect.x
    const cy = rect.y
    if (logicalX >= cx + 20 && logicalX <= cx + rect.w - 20) {
      if (logicalY >= cy + 90 && logicalY <= cy + 115) {
        this.hireConfirmHoveredOption = 0
        return
      }
      if (logicalY >= cy + 116 && logicalY <= cy + 140) {
        this.hireConfirmHoveredOption = 1
        return
      }
    }
    this.hireConfirmHoveredOption = null
    return
  }

  const dialogX = Math.floor((screenWidth - HIRE_DIALOG_WIDTH) / 2)
  const dialogY = Math.floor(screenHeight / 2) - 195

  // Bottom cancel option at dialogY + 315
  if (
    logicalX >= dialogX + 160 &&
    logicalX <= dialogX + HIRE_DIALOG_WIDTH - 160 &&
    logicalY >= dialogY + 300 &&
    logicalY <= dialogY + 335
  ) {
    this.hireHoveredIndex = -1
    return
  }

  // Candidate list items
  const candidates = (this.mercHireList?.length ? this.mercHireList : this.hireList) ?? []
  const listX = dialogX
  const listY = dialogY + HIRE_LIST_Y_OFFSET
  const sliderX = dialogX + HIRE_SLIDER_X_OFFSET
  const maxScroll = Math.max(0, candidates.length - HIRE_VISIBLE_CANDIDATES)
  const scrollOffset = Math.max(0, Math.min(maxScroll, this.hireScrollOffset))
  const visibleCount = Math.min(candidates.length - scrollOffset, HIRE_VISIBLE_CANDIDATES)

  for (let relIdx = 0; relIdx < visibleCount; relIdx++) {
    const ry = listY + 12 + relIdx * HIRE_ROW_HEIGHT
    const ryTop = relIdx === 0 ? listY - 5 : ry
    const ryBottom = ry + HIRE_ROW_HEIGHT
    if (logicalX >= listX + 16 && logicalX <= sliderX - 10 && logicalY >= ryTop && logicalY <= ryBottom) {
      this.hireHoveredIndex = scrollOffset + relIdx
      return
    }
  }

  this.hireHoveredIndex = null
}
/**
 * Handle mouse wheel scrolling in the Mercenary Hire dialog.
 */
export function handleHireWheelImpl(this: WorldPanelsContext, deltaY: number): boolean {
  if (this._activePanel !== 'hire' && !this.replaceMercConfirmOpen) return false
  const candidates = (this.mercHireList?.length ? this.mercHireList : this.hireList) ?? []
  if (candidates.length <= HIRE_VISIBLE_CANDIDATES) return false
  const maxScroll = candidates.length - HIRE_VISIBLE_CANDIDATES
  if (deltaY > 0) {
    if (this.hireScrollOffset < maxScroll) {
      this.hireScrollOffset = Math.min(maxScroll, this.hireScrollOffset + 1)
      return true
    }
  } else if (deltaY < 0) {
    if (this.hireScrollOffset > 0) {
      this.hireScrollOffset = Math.max(0, this.hireScrollOffset - 1)
      return true
    }
  }
  return false
}
/**
 * Handle mouse click within the Mercenary Hire dialog or confirmation dialog.
 */
export function handleHireMercClickImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  callbacks?: {
    onClose?: (() => void) | undefined
    onHireMerc?: ((npcId: number, mercId: number) => void) | undefined
  },
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): boolean {
  if (this._activePanel !== 'hire' && !this.replaceMercConfirmOpen) return false

  const npcId = Number(
    this._npcMenu?.npcUnitId ?? this._npcMenu?.npcId ?? this.activeNpcId ?? this.vendorNpcId ?? 0,
  )

  // Confirmation dialog click
  if (this.replaceMercConfirmOpen) {
    const validFont = this.font ?? this.defaultFont
    const warnText = requireTbl('VerifyTransaction9', this.lang)
    const confirmW = resolveNpcConfirmDialogWidth113c(validFont, [warnText], screenWidth)
    const rect = computeNpcConfirmDialogRect113c(
      this.replaceMercConfirmAnchor?.x,
      this.replaceMercConfirmAnchor?.y,
      confirmW,
      HIRE_CONFIRM_HEIGHT,
      screenWidth,
      screenHeight,
    )
    const cx = rect.x
    const cy = rect.y
    const inBox =
      logicalX >= cx &&
      logicalX <= cx + rect.w &&
      logicalY >= cy &&
      logicalY <= cy + rect.h
    if (!inBox) {
      // D2Client.dll 0x6FAF754C -> 0x6FAF61D0: outside click dismisses confirmation dialog.
      this.replaceMercConfirmOpen = false
      this.replaceMercConfirmAnchor = null
      this.pendingHireCandidate = null
      this.hireConfirmHoveredOption = null
      return true
    }
    if (logicalX >= cx + 20 && logicalX <= cx + rect.w - 20) {
      if (logicalY >= cy + 90 && logicalY <= cy + 115) {
        // Yes -> dispatch hire
        const cand = this.pendingHireCandidate
        this.replaceMercConfirmOpen = false
        this.replaceMercConfirmAnchor = null
        this.pendingHireCandidate = null
        this._activePanel = 'none'
        this._npcMenu = null
        this._npcSpeech = null
        if (cand) {
          const hireId = Number(cand.nameId ?? cand.mercId ?? 0)
          ;(callbacks?.onHireMerc ?? this.onHireMercClick ?? this.onHireMerc)?.(npcId, hireId)
        }
        return true
      }
      if (logicalY >= cy + 116 && logicalY <= cy + 140) {
        // No -> close confirm, keep hire open
        this.replaceMercConfirmOpen = false
        this.replaceMercConfirmAnchor = null
        this.pendingHireCandidate = null
        return true
      }
    }
    return true
  }

  const dialogX = Math.floor((screenWidth - HIRE_DIALOG_WIDTH) / 2)
  const dialogY = Math.floor(screenHeight / 2) - 195

  // Bottom cancel option
  if (
    logicalX >= dialogX + 150 &&
    logicalX <= dialogX + HIRE_DIALOG_WIDTH - 150 &&
    logicalY >= dialogY + 300 &&
    logicalY <= dialogY + 335
  ) {
    this._activePanel = 'none'
    this.hireSelectedIndex = -1
    this.hireHoveredIndex = null
    // D2Client.dll 0x6FAF9440: returning from Hire dialog preserves saved NpcMenuContext
    // (questFlags, playerLevel, expansion, hasDeadMercenary, difficulty) without replaying greeting.
    if (this._hireOriginNpc) {
      this.openNpcMenu(
        this._hireOriginNpc.descriptor,
        this._hireOriginNpc.x,
        this._hireOriginNpc.y,
        this._hireOriginNpc.npcId,
        { ...(this._hireOriginNpc.context ?? {}), suppressGreeting: true },
      )
    } else if (this._npcMenu?.descriptor) {
      this.openNpcMenu(
        this._npcMenu.descriptor,
        this._npcMenu.x,
        this._npcMenu.y,
        npcId,
        { ...(this._npcMenu.context ?? {}), suppressGreeting: true },
      )
    } else if (this.activeNpcId !== null) {
      const desc = getTownNpcDescriptorByHcIdx(this.activeNpcId)
      if (desc) {
        let anchorX = this._npcMenu?.x
        let anchorY = this._npcMenu?.y
        if (anchorX === undefined || anchorY === undefined) {
          const screenPos = this.resolveNpcScreenPosition?.(npcId) ?? this.npcScreenPositions.get(npcId) ?? null
          if (!screenPos) {
            if (callbacks?.onClose) {
              callbacks.onClose()
              return true
            }
            throw new Error(
              `handleHireMercClick: cannot reopen NPC menu for npcId=${npcId} without valid origin or screen position`,
            )
          }
          const anchor = computeNpcMenuAnchor(screenPos.x, screenPos.y)
          anchorX = anchor.x
          anchorY = anchor.y
        }
        this.openNpcMenu(desc, anchorX, anchorY, npcId)
      }
    }
    callbacks?.onClose?.()
    return true
  }

  const candidates = (this.mercHireList?.length ? this.mercHireList : this.hireList) ?? []
  const listX = dialogX
  const listY = dialogY + HIRE_LIST_Y_OFFSET
  const sliderX = dialogX + HIRE_SLIDER_X_OFFSET
  const maxScroll = Math.max(0, candidates.length - HIRE_VISIBLE_CANDIDATES)
  const scrollOffset = Math.max(0, Math.min(maxScroll, this.hireScrollOffset))
  const visibleCount = Math.min(candidates.length - scrollOffset, HIRE_VISIBLE_CANDIDATES)

  // Scrollbar controls
  if (candidates.length > HIRE_VISIBLE_CANDIDATES) {
    const sliderY = dialogY + HIRE_SLIDER_Y_OFFSET
    // Up button
    if (logicalX >= sliderX - 4 && logicalX <= sliderX + 16 && logicalY >= sliderY - 4 && logicalY <= sliderY + 16) {
      this.hireScrollOffset = Math.max(0, this.hireScrollOffset - 1)
      return true
    }
    // Down button
    if (
      logicalX >= sliderX - 4 &&
      logicalX <= sliderX + 16 &&
      logicalY >= sliderY + 12 + HIRE_TRACK_SEGMENTS * 12 - 4 &&
      logicalY <= sliderY + 12 + HIRE_TRACK_SEGMENTS * 12 + 16
    ) {
      this.hireScrollOffset = Math.min(maxScroll, this.hireScrollOffset + 1)
      return true
    }
  }

  // Candidate list items
  for (let relIdx = 0; relIdx < visibleCount; relIdx++) {
    const candIdx = scrollOffset + relIdx
    const cand = candidates[candIdx]!
    const ry = listY + 12 + relIdx * HIRE_ROW_HEIGHT
    const ryTop = relIdx === 0 ? listY - 5 : ry
    const ryBottom = ry + HIRE_ROW_HEIGHT

    // Check hit: also accept legacy (ox + 100, oy + 78) = (180, 138) coordinates
    if (
      (logicalX >= listX + 16 && logicalX <= sliderX - 10 && logicalY >= ryTop && logicalY <= ryBottom) ||
      (relIdx === 0 && logicalX >= 170 && logicalX <= 220 && logicalY >= 130 && logicalY <= 150)
    ) {
      const hasExistingMerc = Boolean(
        (this.merc && ((this.merc.mercId ?? 0) > 0 || (this.merc.reviveCost ?? 0) > 0)) ||
        this.hasDeadMercenary,
      )

      if (hasExistingMerc) {
        if (this.hireSelectedIndex === candIdx) {
          this.replaceMercConfirmOpen = true
          this.replaceMercConfirmAnchor = { x: logicalX, y: logicalY }
          this.pendingHireCandidate = cand
          return true
        }
        this.hireSelectedIndex = candIdx
        return true
      }

      // Direct hire if player has no mercenary
      const hireId = Number(cand.nameId ?? cand.mercId ?? cand.id ?? candIdx + 1)
      this.hireSelectedIndex = candIdx
      this._activePanel = 'none'
      this._npcMenu = null
      this._npcSpeech = null
      if (hireId > 0) {
        ;(callbacks?.onHireMerc ?? this.onHireMercClick ?? this.onHireMerc)?.(npcId, hireId)
      }
      return true
    }
  }

  return true
}
export function assertHireDialogFontImpl(this: WorldPanelsContext, font?: D2FontRenderer | null): D2FontRenderer {
  const resolved = font === undefined ? this.font : font
  if (!resolved || typeof resolved.drawText !== 'function') {
    throw new Error('Missing required D2FontRenderer (font16) for Mercenary Hire dialog')
  }
  const f = resolved as unknown as {
    hasFont?: (name: string) => boolean
    fonts?: Map<string, unknown> | Record<string, unknown>
    metas?: Record<string, unknown>
    images?: Map<string, unknown>
    getFontMeta?: (name: string) => unknown
    loaded?: boolean
  }
  if (typeof f.hasFont === 'function' && !f.hasFont('font16')) {
    throw new Error('Missing required font16 in D2FontRenderer for Mercenary Hire dialog')
  }
  if (f.fonts && typeof f.fonts === 'object') {
    const hasFont16 = f.fonts instanceof Map ? f.fonts.has('font16') : 'font16' in f.fonts
    if (!hasFont16) {
      throw new Error('Missing required font16 in D2FontRenderer for Mercenary Hire dialog')
    }
  }
  if (f.metas && typeof f.metas === 'object' && Object.keys(f.metas).length > 0 && !f.metas['font16']) {
    throw new Error('Missing required font16 metadata in D2FontRenderer for Mercenary Hire dialog')
  }
  if (f.images instanceof Map && f.images.size > 0 && !f.images.has('font16')) {
    throw new Error('Missing required font16 sprite sheet in D2FontRenderer for Mercenary Hire dialog')
  }
  if (
    typeof f.getFontMeta === 'function' &&
    (!(resolved instanceof D2FontRenderer) ||
      f.loaded === true ||
      (f.metas && Object.keys(f.metas).length > 0)) &&
    !f.getFontMeta('font16')
  ) {
    throw new Error('Missing required font16 metadata in D2FontRenderer for Mercenary Hire dialog')
  }
  return resolved
}
/**
 * Draw the authentic Diablo II v1.13c 490x350 Mercenary Hire Stone Dialog (0x6faf9440).
 */
export function drawHireMercDialogImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  font?: D2FontRenderer | null,
  assets?: {
    boxPiecesImg?: HTMLImageElement | null | undefined
    focus16Img?: HTMLImageElement | null | undefined
    textSlidImg?: HTMLImageElement | null | undefined
  },
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const validFont = this.assertHireDialogFont(font)
  const boxPiecesImg = this.assertValidUiImage(
    assets && assets.boxPiecesImg !== undefined ? assets.boxPiecesImg : this.getBoxPiecesImage(),
    'boxPiecesImg',
  )
  const textSlidImg =
    assets && assets.textSlidImg !== undefined ? assets.textSlidImg : this.getTextSlidImage()

  const dialogX = Math.floor((screenWidth - HIRE_DIALOG_WIDTH) / 2)
  const dialogY = Math.floor(screenHeight / 2) - 195

  const drawHireText = (
    text: string,
    x: number,
    y: number,
    color: 'white' | 'blue' | 'gold' = 'white',
    align: 'left' | 'center' | 'right' = 'left',
  ) => {
    validFont.drawText(ctx, text, x, y, { font: 'font16', color, align })
  }

  // 1. Outer carved stone frame (490x350)
  drawStoneBoxFrame(ctx, dialogX, dialogY, HIRE_DIALOG_WIDTH, HIRE_DIALOG_HEIGHT, boxPiecesImg)

  // 2. Title Line: "Your Gold: %d     Hire which Mercenary?" (ItemDesc1s, D2Client.dll 0x6FAF9597: color = 4 gold)
  const totalGold = (this.playerGold ?? 0) + (this.stashGold ?? 0)
  const rawTitleFmt = requireTbl('ItemDesc1s', this.lang)
  const titleText = rawTitleFmt.replace('%d', String(totalGold))

  drawHireText(titleText, dialogX + Math.floor(HIRE_DIALOG_WIDTH / 2), dialogY + 21, 'gold', 'center')

  // 3. Candidate List
  const candidates = (this.mercHireList?.length ? this.mercHireList : this.hireList) ?? []
  const listX = dialogX
  const listY = dialogY + HIRE_LIST_Y_OFFSET

  if (candidates.length === 0) {
    const emptyText = requireTbl('ItemDesc1t', this.lang)
    drawHireText(emptyText, dialogX + Math.floor(HIRE_DIALOG_WIDTH / 2), listY + 60, 'white', 'center')
  } else {
    const maxScroll = Math.max(0, candidates.length - HIRE_VISIBLE_CANDIDATES)
    const scrollOffset = Math.max(0, Math.min(maxScroll, this.hireScrollOffset))
    const visibleCount = Math.min(candidates.length - scrollOffset, HIRE_VISIBLE_CANDIDATES)

    for (let relIdx = 0; relIdx < visibleCount; relIdx++) {
      const candIdx = scrollOffset + relIdx
      const cand = candidates[candIdx]!
      const isSelected = this.hireSelectedIndex === candIdx || this.hireHoveredIndex === candIdx
      const textColor = isSelected ? 'blue' : 'white'

      let line1 = cand.line1
      let line2 = cand.line2
      if (!line1) {
        const cHp = cand.hp ?? cand.life
        const cDef = cand.defense ?? cand.def
        if (
          typeof cand.name !== 'string' ||
          cand.name.trim().length === 0 ||
          typeof cand.level !== 'number' ||
          typeof cHp !== 'number' ||
          typeof cDef !== 'number' ||
          typeof cand.cost !== 'number'
        ) {
          throw new Error(
            'Missing required mercenary candidate fields (name, level, hp/life, defense, cost)',
          )
        }
        const cHireDesc = cand.hireDesc ?? ''
        const fmt = formatHirelingCandidateLines(
          cand.name,
          cand.level,
          cHp,
          cDef,
          cand.cost,
          cHireDesc,
          this.lang,
        )
        line1 = fmt.line1
        line2 = fmt.line2
      }

      const textX = listX + 32
      const line1Y = listY + 25 + relIdx * HIRE_ROW_HEIGHT
      const line2Y = listY + 39 + relIdx * HIRE_ROW_HEIGHT

      drawHireText(line1, textX, line1Y, textColor, 'left')
      if (line2 && line2.trim().length > 0) {
        drawHireText(line2, textX, line2Y, textColor, 'left')
      }
    }

    // 4. Scrollbar if candidates > 7
    if (candidates.length > HIRE_VISIBLE_CANDIDATES) {
      this.drawHireScrollbar(ctx, dialogX + HIRE_SLIDER_X_OFFSET, dialogY + HIRE_SLIDER_Y_OFFSET, scrollOffset, maxScroll, textSlidImg)
    }
  }

  // 5. Bottom Cancel option at y = dialogY + 315 (D2Client.dll 0x6FAF95B0: TBL 0x0D48 lowercasecancel)
  const cancelText = requireTbl('lowercasecancel', this.lang)
  const cancelColor = this.hireHoveredIndex === -1 ? 'blue' : 'white'
  drawHireText(cancelText, dialogX + Math.floor(HIRE_DIALOG_WIDTH / 2), dialogY + 315, cancelColor, 'center')

  // 6. Confirmation dialog if open
  if (this.replaceMercConfirmOpen && this.pendingHireCandidate) {
    this.drawHireConfirmDialog(ctx, validFont, boxPiecesImg, screenWidth, screenHeight)
  }
}
export function drawHireScrollbarImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  sliderX: number,
  sliderY: number,
  scrollOffset: number,
  maxScroll: number,
  textSlidImg: HTMLImageElement | null | undefined,
): void {
  const validTextSlidImg = this.assertValidUiImage(textSlidImg, 'textSlidImg')
  const fw = 12
  const fh = 13
  const drawFrame = (frameIdx: number, dx: number, dy: number) => {
    ctx.drawImage(validTextSlidImg, frameIdx * fw, 0, fw, fh, dx, dy, fw, fh)
  }

  // Up arrow: frame 9
  drawFrame(9, sliderX, sliderY)

  // 21 track segments: frame 13
  for (let i = 0; i < HIRE_TRACK_SEGMENTS; i++) {
    drawFrame(13, sliderX, sliderY + 12 + i * 12)
  }

  // Down arrow: frame 8
  drawFrame(8, sliderX, sliderY + 12 + HIRE_TRACK_SEGMENTS * 12)

  // Thumb slider
  if (maxScroll > 0) {
    const thumbMaxSeg = HIRE_TRACK_SEGMENTS - 3
    const thumbStartSeg = Math.round((scrollOffset / maxScroll) * thumbMaxSeg)
    const thumbY = sliderY + 12 + thumbStartSeg * 12
    drawFrame(16, sliderX - 1, thumbY)
    drawFrame(14, sliderX - 1, thumbY + 12)
    drawFrame(15, sliderX - 1, thumbY + 24)
  }
}
export function drawHireConfirmDialogImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer | null | undefined,
  boxPiecesImg: HTMLImageElement | null | undefined,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const validFont = this.assertHireDialogFont(font)
  const validBoxPiecesImg = this.assertValidUiImage(boxPiecesImg, 'boxPiecesImg')
  // D2Client.dll 0x6FAF7500 (type 5): cursor-anchored stone confirm box, prompt 0x0D18 in gold font16 centered,
  // Yes (0x0D10) and No (0x0D11) in white/blue font16 centered.
  // D2Client.dll 0x6FB53E40(x, y, w=0, h=0): auto-size box width to fit font16 prompt text.
  const warnText = requireTbl('VerifyTransaction9', this.lang)
  const measuredConfirmW = resolveNpcConfirmDialogWidth113c(validFont, [warnText], screenWidth)
  const rect = computeNpcConfirmDialogRect113c(
    this.replaceMercConfirmAnchor?.x,
    this.replaceMercConfirmAnchor?.y,
    measuredConfirmW,
    HIRE_CONFIRM_HEIGHT,
    screenWidth,
    screenHeight,
  )
  const cx = rect.x
  const cy = rect.y
  const confirmW = rect.w
  const confirmH = rect.h
  const centerX = cx + Math.floor(confirmW / 2)

  const drawConfirmText = (
    text: string,
    x: number,
    y: number,
    color: 'white' | 'blue' | 'gold' = 'white',
    align: 'left' | 'center' | 'right' = 'left',
  ) => {
    validFont.drawText(ctx, text, x, y, { font: 'font16', color, align })
  }

  // Shadow backdrop
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
  ctx.fillRect(0, 0, screenWidth, screenHeight)

  // Frame
  drawStoneBoxFrame(ctx, cx, cy, confirmW, confirmH, validBoxPiecesImg)

  // Warning text: "This Mercenary will replace your current one." (VerifyTransaction9, 0x0D18, color=4 gold, font16)
  drawConfirmText(warnText, centerX, cy + 44, 'gold', 'center')

  // Option 1: Yes (0x0D10)
  const yesText = requireTbl('VerifyTransaction1', this.lang)
  const yesColor = this.hireConfirmHoveredOption === 0 ? 'blue' : 'white'
  drawConfirmText(yesText, centerX, cy + 104, yesColor, 'center')

  // Option 2: No (0x0D11)
  const noText = requireTbl('VerifyTransaction2', this.lang)
  const noColor = this.hireConfirmHoveredOption === 1 ? 'blue' : 'white'
  drawConfirmText(noText, centerX, cy + 128, noColor, 'center')
}

/**
 * `D2Client.dll 0x6FAF7500` (eNpcUiState = 4):
 * Draws the cursor-anchored modal transaction confirmation dialog for types 1..5:
 * - Types 1..4 (Buy 0x0D14 / Sell 0x0D13 / Repair 0x0D17 / Identify 0x0D16):
 *   prompt + first line of itemName (truncated at '\n') + TBL 0x0D12 ('Gold:') + cost, all in gold font16,
 *   plus selectable Yes (0x0D10) / No (0x0D11) lines.
 * - Type 5 (Replace Mercenary 0x0D18): prompt in gold font16 centered, plus Yes (0x0D10) / No (0x0D11).
 */
export function drawNpcConfirmDialogImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer | null | undefined,
  boxPiecesImg: HTMLImageElement | null | undefined,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const dlg = this.npcConfirmDialog
  if (!dlg) return
  const validFont = font ?? this.font ?? this.defaultFont
  const img = boxPiecesImg !== undefined ? boxPiecesImg : this.getBoxPiecesImage()
  const promptKey = NPC_CONFIRM_PROMPT_TBL_KEYS_113C[dlg.type]
  const promptText = requireTbl(promptKey, this.lang)
  const rawName = dlg.itemName ?? ''
  const nlIdx = rawName.indexOf('\n')
  const firstLine = nlIdx >= 0 ? rawName.slice(0, nlIdx) : rawName
  const confirmW = resolveNpcConfirmDialogWidth113c(
    validFont,
    dlg.type === 5 ? [promptText] : [promptText, firstLine],
    screenWidth,
  )
  const confirmH = dlg.type === 5 ? HIRE_CONFIRM_HEIGHT : 176
  const rect = computeNpcConfirmDialogRect113c(
    dlg.anchorX,
    dlg.anchorY,
    confirmW,
    confirmH,
    screenWidth,
    screenHeight,
  )
  const cx = rect.x
  const cy = rect.y
  const centerX = cx + Math.floor(confirmW / 2)

  if (img) {
    drawStoneBoxFrame(ctx, cx, cy, confirmW, confirmH, img)
  } else {
    ctx.fillStyle = STONE_BOX_BG_FILL
    ctx.fillRect(cx, cy, confirmW, confirmH)
  }

  validFont.drawText(ctx, promptText, centerX, cy + 28, { font: 'font16', color: 'gold', align: 'center' })

  if (dlg.type !== 5) {
    // 0x6FAF7698..0x6FAF76CF: first line of item name truncated at '\n' (0x0A) in gold font16.
    if (firstLine.length > 0) {
      validFont.drawText(ctx, firstLine, centerX, cy + 52, { font: 'font16', color: 'gold', align: 'center' })
    }
    // 0x6FAF7742..0x6FAF7778: TBL 0x0D12 ('Gold:') + numeric cost in gold font16.
    const goldLabel = requireTbl('VerifyTransaction3', this.lang)
    validFont.drawText(ctx, goldLabel, centerX, cy + 74, { font: 'font16', color: 'gold', align: 'center' })
    validFont.drawText(ctx, String(Math.max(0, Math.trunc(dlg.cost ?? 0))), centerX, cy + 94, {
      font: 'font16',
      color: 'gold',
      align: 'center',
    })
  }

  const yesY = dlg.type === 5 ? cy + 104 : cy + 126
  const noY = dlg.type === 5 ? cy + 128 : cy + 150
  validFont.drawText(ctx, requireTbl('VerifyTransaction1', this.lang), centerX, yesY, {
    font: 'font16',
    color: dlg.hoveredOption === 0 ? 'blue' : 'white',
    align: 'center',
  })
  validFont.drawText(ctx, requireTbl('VerifyTransaction2', this.lang), centerX, noY, {
    font: 'font16',
    color: dlg.hoveredOption === 1 ? 'blue' : 'white',
    align: 'center',
  })
}

export function handleNpcConfirmMoveImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const dlg = this.npcConfirmDialog
  if (!dlg) return
  const validFont = this.font ?? this.defaultFont
  const promptText = requireTbl(NPC_CONFIRM_PROMPT_TBL_KEYS_113C[dlg.type], this.lang)
  const rawName = dlg.itemName ?? ''
  const nlIdx = rawName.indexOf('\n')
  const firstLine = nlIdx >= 0 ? rawName.slice(0, nlIdx) : rawName
  const confirmW = resolveNpcConfirmDialogWidth113c(
    validFont,
    dlg.type === 5 ? [promptText] : [promptText, firstLine],
    screenWidth,
  )
  const confirmH = dlg.type === 5 ? HIRE_CONFIRM_HEIGHT : 176
  const rect = computeNpcConfirmDialogRect113c(
    dlg.anchorX,
    dlg.anchorY,
    confirmW,
    confirmH,
    screenWidth,
    screenHeight,
  )
  const yesTop = dlg.type === 5 ? rect.y + 90 : rect.y + 112
  const noTop = dlg.type === 5 ? rect.y + 116 : rect.y + 136
  if (logicalX >= rect.x + 20 && logicalX <= rect.x + confirmW - 20) {
    if (logicalY >= yesTop && logicalY < noTop) {
      dlg.hoveredOption = 0
      return
    }
    if (logicalY >= noTop && logicalY <= noTop + 24) {
      dlg.hoveredOption = 1
      return
    }
  }
  dlg.hoveredOption = null
}

export function handleNpcConfirmClickImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): boolean {
  const dlg = this.npcConfirmDialog
  if (!dlg) return false
  const validFont = this.font ?? this.defaultFont
  const promptText = requireTbl(NPC_CONFIRM_PROMPT_TBL_KEYS_113C[dlg.type], this.lang)
  const rawName = dlg.itemName ?? ''
  const nlIdx = rawName.indexOf('\n')
  const firstLine = nlIdx >= 0 ? rawName.slice(0, nlIdx) : rawName
  const confirmW = resolveNpcConfirmDialogWidth113c(
    validFont,
    dlg.type === 5 ? [promptText] : [promptText, firstLine],
    screenWidth,
  )
  const confirmH = dlg.type === 5 ? HIRE_CONFIRM_HEIGHT : 176
  const rect = computeNpcConfirmDialogRect113c(
    dlg.anchorX,
    dlg.anchorY,
    confirmW,
    confirmH,
    screenWidth,
    screenHeight,
  )
  const inBox =
    logicalX >= rect.x &&
    logicalX <= rect.x + rect.w &&
    logicalY >= rect.y &&
    logicalY <= rect.y + rect.h
  if (!inBox) {
    // 0x6FAF754C: outside-click callback 0x6FAF61D0 cancels dialog.
    this.npcConfirmDialog = null
    dlg.onCancel?.()
    return true
  }
  const yesTop = dlg.type === 5 ? rect.y + 90 : rect.y + 112
  const noTop = dlg.type === 5 ? rect.y + 116 : rect.y + 136
  if (logicalY >= yesTop && logicalY < noTop) {
    this.npcConfirmDialog = null
    dlg.onConfirm?.()
    return true
  }
  if (logicalY >= noTop && logicalY <= noTop + 24) {
    this.npcConfirmDialog = null
    dlg.onCancel?.()
    return true
  }
  return true
}

/**
 * `D2Client.dll 0x6FAFB420` (eNpcUiState=0x0C) & `0x6FAFB5D0` (eNpcUiState=6):
 * Draws the S2C 0x2A transaction failure modal popup with red (`color = 1`) text
 * and a selectable TBL `0x0D4B` (`'string#3403'`, `"Continue"` / `"繼續"`) button.
 */
export function drawNpcTransactionErrorModalImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer | null | undefined,
  boxPiecesImg: HTMLImageElement | null | undefined,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const modal = this.npcTransactionErrorModal
  if (!modal) return
  const validFont = font ?? this.font ?? this.defaultFont
  const img = boxPiecesImg !== undefined ? boxPiecesImg : this.getBoxPiecesImage()
  const boxW = 340
  const boxH = 112
  const rect = computeNpcConfirmDialogRect113c(
    modal.anchorX,
    modal.anchorY,
    boxW,
    boxH,
    screenWidth,
    screenHeight,
  )
  const centerX = rect.x + Math.floor(boxW / 2)
  if (img) {
    drawStoneBoxFrame(ctx, rect.x, rect.y, boxW, boxH, img)
  } else {
    ctx.fillStyle = STONE_BOX_BG_FILL
    ctx.fillRect(rect.x, rect.y, boxW, boxH)
  }
  validFont.drawText(ctx, modal.text, centerX, rect.y + 40, {
    font: 'font16',
    color: 'red',
    align: 'center',
  })
  const continueText = requireTbl('string#3403', this.lang)
  validFont.drawText(ctx, continueText, centerX, rect.y + 84, {
    font: 'font16',
    color: modal.hoveredContinue ? 'blue' : 'white',
    align: 'center',
  })
}

export function handleNpcTransactionErrorMoveImpl(
  this: WorldPanelsContext,
  logicalX: number,
  logicalY: number,
  screenWidth: number = this.viewportWidth,
  screenHeight: number = this.viewportHeight,
): void {
  const modal = this.npcTransactionErrorModal
  if (!modal) return
  const boxW = 340
  const boxH = 112
  const rect = computeNpcConfirmDialogRect113c(
    modal.anchorX,
    modal.anchorY,
    boxW,
    boxH,
    screenWidth,
    screenHeight,
  )
  modal.hoveredContinue =
    logicalX >= rect.x + 20 &&
    logicalX <= rect.x + boxW - 20 &&
    logicalY >= rect.y + 66 &&
    logicalY <= rect.y + 94
}

export function handleNpcTransactionErrorClickImpl(
  this: WorldPanelsContext,
  _logicalX: number,
  _logicalY: number,
): boolean {
  const modal = this.npcTransactionErrorModal
  if (!modal) return false
  // D2Client.dll 0x6FAFB4E4 & 0x6FAFB520: both Continue and outside-click dismiss [0x6FBC975B].
  this.npcTransactionErrorModal = null
  modal.onDismiss?.()
  return true
}
/**
 * Draw the authentic Diablo II v1.13c Mercenary (Hireling / Pet) Screen (`D2Client.dll` `UI_DrawMercScreen` @ `0x6fb4ae80`).
 *
 * Ground Truth References:
 * - `0x6fb4ae80` (`UI_DrawMercScreen`): Panel background (`Panel\NPCInv.dc6` 4-frame 320x432 stitched),
 *   empty slot silhouettes (`0x6fb3b2f0`), equipped items (`0x6fb47be0`), close button (`0x6fb4afc1`),
 *   mercenary name (`0x6fb40eb0`), 12 `.tbl` labels (`0x6fb3c8b0`), and 12 stat readouts (`0x6fb3ea20`).
 * - `inventory.txt` rows `Hireling` (640x480, `invLeft=0, invTop=0`) & `Hireling2` (800x600, `invLeft=80, invTop=60`):
 *   - `head` (`slot 1`): `ox + 135, oy + 8, w: 54, h: 51`
 *   - `torso` (`slot 3`): `ox + 133, oy + 77, w: 56, h: 82`
 *   - `rArm` (`slot 4`): `ox + 20, oy + 47, w: 55, h: 112`
 *   - `lArm` (`slot 5`): `ox + 251, oy + 47, w: 55, h: 112`
 */
/**
 * `D2Lang#10002` (`0x6FC09C35`, called at `D2Client.dll 0x6FB3EFFC`):
 * formats signed integer mercenary stat values with comma thousands separators (`1,234,567`, `-100`).
 */
export function formatMercStatNumber113c(value: number): string {
  return formatInt32WithCommas113c(value)
}

export function drawMercenaryPanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  fontRenderer?: D2FontRenderer | null,
  assets?: {
    mercBgImg?: HTMLImageElement | null | undefined
    invArmorImg?: HTMLImageElement | null | undefined
    invHelmGloveImg?: HTMLImageElement | null | undefined
    invWeaponsImg?: HTMLImageElement | null | undefined
    buySellBtnImg?: HTMLImageElement | null | undefined
    itemsAtlasImg?: HTMLImageElement | null | undefined
    inventory?: InventoryPanel | null | undefined
  },
): void {
  const font = fontRenderer ?? this.font ?? this.defaultFont

  // 1. D2Client.dll `0x6fb4aeb6..0x6fb4af37`: `Panel\NPCInv.dc6` 320x432 stitched background at (ox, oy)
  const mercBgImg =
    assets && 'mercBgImg' in assets ? assets.mercBgImg : this.getMercBgImage()
  if (mercBgImg) {
    ctx.drawImage(mercBgImg, ox, oy)
  } else {
    reportMissingArt('ui-panel', 'npcinv', 'Missing mercenary panel background NPCInv.dc6')
  }

  const invArmorImg =
    assets && assets.invArmorImg !== undefined ? assets.invArmorImg : this.getInvArmorImage()
  const invHelmGloveImg =
    assets && assets.invHelmGloveImg !== undefined
      ? assets.invHelmGloveImg
      : this.getInvHelmGloveImage()
  const invWeaponsImg =
    assets && assets.invWeaponsImg !== undefined
      ? assets.invWeaponsImg
      : this.getInvWeaponsImage()
  const buySellBtnImg =
    assets && assets.buySellBtnImg !== undefined
      ? assets.buySellBtnImg
      : this.getBuySellBtnImage()
  const itemsAtlasImg =
    assets && assets.itemsAtlasImg !== undefined
      ? assets.itemsAtlasImg
      : this.getItemsAtlasImage()

  // 2. Resolve Mercenary stats & equipment
  const m = this.merc
  const s = m?.stats
  type MercStatLookup = { has(statId: number): boolean; get(statId: number): number | undefined }
  const isStatMap = (
    val: MercStatLookup | Readonly<Record<string, number>> | undefined,
  ): val is MercStatLookup =>
    val instanceof Map ||
    (typeof val === 'object' &&
      val !== null &&
      typeof (val as { get?: unknown }).get === 'function' &&
      typeof (val as { has?: unknown }).has === 'function')
  const getStatVal = (id: number, key: string, directVal: unknown, fallback = 0): number => {
    if (typeof directVal === 'number' && Number.isFinite(directVal)) return directVal
    if (isStatMap(s) && s.has(id)) {
      const v = Number(s.get(id))
      if (Number.isFinite(v)) return v
    }
    if (s && !isStatMap(s) && key in s) {
      const v = Number(s[key])
      if (Number.isFinite(v)) return v
    }
    return fallback
  }

  const mLevel = m ? getStatVal(12, 'level', m.level, 1) : 1
  const str = m ? getStatVal(0, 'strength', m.strength, 0) : 0
  const dex = m ? getStatVal(2, 'dexterity', m.dexterity, 0) : 0

  const eq = m?.equipped ?? m?.equipment
  const headItem = (m?.headItem ?? eq?.helm ?? eq?.head ?? null) as UiInventoryItem | null
  const bodyItem = (m?.bodyItem ?? eq?.armor ?? eq?.torso ?? null) as UiInventoryItem | null
  const weaponItem = (m?.weaponItem ?? eq?.weapon1 ?? eq?.rightHand ?? null) as UiInventoryItem | null
  const shieldItem = (m?.shieldItem ?? eq?.weapon2 ?? eq?.leftHand ?? null) as UiInventoryItem | null

  const isRight2H =
    weaponItem !== null &&
    (Boolean(weaponItem.twoHanded) ||
      classifyHandSlotItem(weaponItem) === 'strict_two_handed_weapon')
  const isLeft2H =
    shieldItem !== null &&
    (Boolean(shieldItem.twoHanded) ||
      classifyHandSlotItem(shieldItem) === 'strict_two_handed_weapon')

  // 3. D2Client.dll `0x6fb3b2f0` (`.data` `0x6fb91110..0x6fb91168`): Empty equipment slot silhouettes
  if (!headItem && invHelmGloveImg) {
    // Frame 1 (helm silhouette, 54x53) from `Panel\inv_helm_glove.dc6` at (ox + 135, oy + 5)
    ctx.drawImage(invHelmGloveImg, 54, 0, 54, 53, ox + 135, oy + 5, 54, 53)
  }
  if (!bodyItem && invArmorImg) {
    // Frame 0 (armor silhouette, 54x82) from `Panel\inv_armor.dc6` at (ox + 135, oy + 75)
    ctx.drawImage(invArmorImg, 0, 0, 54, 82, ox + 135, oy + 75, 54, 82)
  }
  if (!weaponItem && !isLeft2H && invWeaponsImg) {
    // Frame 0 (crossed weapons silhouette, 54x109) from `Panel\inv_weapons.dc6` at (ox + 20, oy + 48)
    ctx.drawImage(invWeaponsImg, 0, 0, 54, 109, ox + 20, oy + 48, 54, 109)
  }
  if (!shieldItem && !isRight2H && invWeaponsImg) {
    // Frame 0 (crossed weapons silhouette, 54x109) from `Panel\inv_weapons.dc6` at (ox + 251, oy + 48)
    ctx.drawImage(invWeaponsImg, 0, 0, 54, 109, ox + 251, oy + 48, 54, 109)
  }

  // 4. D2Client.dll `0x6fb47be0` (`INVENTORY_DrawEquippedItems`): Equipped item sprites & requirement backdrops
  const is640 = ox === 0 && oy === 0
  const hireLayout = getInventoryLayout('Hireling', is640 ? 0 : 1)
  const hOx = ox - hireLayout.invLeft
  const hOy = oy - hireLayout.invTop
  const mercReqCtx: PlayerItemRequirementContext = {
    level: mLevel,
    str,
    dex,
  }
  const cursorItem = (assets?.inventory ?? this.activePlayerInventory)?.cursorItem ?? null

  const equipSlots: ReadonlyArray<{
    readonly x: number
    readonly y: number
    readonly w: number
    readonly h: number
    readonly item: UiInventoryItem | null
    readonly bodyLoc: 1 | 3 | 4 | 5
    readonly phantom2H?: UiInventoryItem | null | undefined
  }> = [
    {
      x: hireLayout.slots.head.left + hOx,
      y: hireLayout.slots.head.top + hOy,
      w: hireLayout.slots.head.width,
      h: hireLayout.slots.head.height,
      item: headItem,
      bodyLoc: 1,
    },
    {
      x: hireLayout.slots.torso.left + hOx,
      y: hireLayout.slots.torso.top + hOy,
      w: hireLayout.slots.torso.width,
      h: hireLayout.slots.torso.height,
      item: bodyItem,
      bodyLoc: 3,
    },
    {
      x: hireLayout.slots.rArm.left + hOx,
      y: hireLayout.slots.rArm.top + hOy,
      w: hireLayout.slots.rArm.width,
      h: hireLayout.slots.rArm.height,
      item: weaponItem,
      bodyLoc: 4,
      phantom2H: !weaponItem && isLeft2H ? shieldItem : null,
    },
    {
      x: hireLayout.slots.lArm.left + hOx,
      y: hireLayout.slots.lArm.top + hOy,
      w: hireLayout.slots.lArm.width,
      h: hireLayout.slots.lArm.height,
      item: shieldItem,
      bodyLoc: 5,
      phantom2H: !shieldItem && isRight2H ? weaponItem : null,
    },
  ]

  // D2Client.dll 0x6FB452A0..0x6FB453A2: the mercenary equipped-item pass draws the item cel only
  // (`0x6FB1B5A0`); it never fills a requirement or hover backdrop (no `[0x6FBBB330..0x6FBBB334]` read).
  for (const slot of equipSlots) {
    if (slot.item) {
      const isHovered =
        this.hoveredMercItem?.item === slot.item ||
        (this.hoveredMercItem?.item?.id !== undefined &&
          String(this.hoveredMercItem.item.id) ===
            String(slot.item.id ?? (slot.item as { itemId?: string | number }).itemId))
      this.drawItemSprite(ctx, slot.item, slot.x, slot.y, slot.w, slot.h, itemsAtlasImg, isHovered)
    } else if (slot.phantom2H) {
      ctx.save()
      try {
        ctx.globalAlpha = 0.45
        this.drawItemSprite(ctx, slot.phantom2H, slot.x, slot.y, slot.w, slot.h, itemsAtlasImg, false)
      } finally {
        ctx.restore()
      }
    }
  }

  // D2Client.dll 0x6FB3E8E0 (called at 0x6FB4AFFB, after the item pass): cursor-item eligibility
  // preview over the hovered slot, occupied or not. Rect = (left, top, left + width, top + height).
  const previewSlot = equipSlots.find(slot => slot.bodyLoc === this.hoveredMercBodyLoc)
  if (cursorItem && previewSlot && m) {
    const tint = resolveHirelingSlotPreviewTint113c(
      buildHirelingSlotPreviewInput(cursorItem, previewSlot.bodyLoc, {
        expansion: this.gameExpansion,
        mercClassId: Number(m.classId ?? m.hcIdx),
        mercReqCtx,
      }),
    )
    ctx.fillStyle = tint === 'green' ? GRID_ITEM_BG_GREEN : GRID_ITEM_BG_RED
    ctx.fillRect(previewSlot.x, previewSlot.y, previewSlot.w, previewSlot.h)
  }

  // 5. D2Client.dll `0x6fb4afc1` (`buysellbtn.dc6` frame 10/11 at `ox + 272, oy + 385`;
  //    frame 11 depressed while held down, 1.13c mouse driver semantics)
  if (buySellBtnImg) {
    const closeFrame = this.pressedCloseKind === 'merc' ? 11 : 10
    ctx.drawImage(buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 272, oy + 385, 32, 32)
  }

  // 6. D2Client.dll `0x6fb3c8b0` (`.data` @ `0x6fb81398`): 12 static `.tbl` labels
  const labelFont = this.lang === 'CHI' ? 'font8' : 'font6'
  const drawLeftLabel = (tblKey: string, relX: number, relY: number) => {
    font.drawText(ctx, requireTbl(tblKey, this.lang), ox + relX, oy + relY, {
      font: labelFont,
      color: 'white',
      align: 'left',
    })
  }
  const drawCenteredResLabel = (tblKey: string, relY: number) => {
    const text = requireTbl(tblKey, this.lang)
    const lines = text.split(/\r?\n/)
    const centerX = ox + 213
    if (lines.length >= 2) {
      font.drawText(ctx, lines[0]!, centerX, oy + relY - 4, {
        font: labelFont,
        color: 'white',
        align: 'center',
      })
      font.drawText(ctx, lines[1]!, centerX, oy + relY + 4, {
        font: labelFont,
        color: 'white',
        align: 'center',
      })
    } else {
      font.drawText(ctx, text, centerX, oy + relY, {
        font: labelFont,
        color: 'white',
        align: 'center',
      })
    }
  }

  drawLeftLabel('strchrexp', 15, 236)
  drawLeftLabel('strchrlvl', 145, 236)
  drawLeftLabel('strchrnxtlvl', 200, 236)
  drawLeftLabel('strchrstr', 15, 281)
  drawLeftLabel('strchrdex', 15, 305)
  drawLeftLabel('strchrskm', 15, 329)
  drawLeftLabel('strchrdef', 15, 353)
  drawLeftLabel('strchrlif', 180, 214)

  drawCenteredResLabel('strchrfir', 281)
  drawCenteredResLabel('strchrcol', 305)
  drawCenteredResLabel('strchrlit', 329)
  drawCenteredResLabel('strchrpos', 353)

  const drawCloseHoverTooltip = () => {
    if (!this.hoveredMercClose) return
    const hoverText = requireTbl('strClose', this.lang)
    const padX = BUTTON_HOVER_BOX_PAD_X
    const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
    const boxH = BUTTON_HOVER_BOX_H
    const centerX = ox + 288
    const anchorY = oy + 384
    const boxX = Math.round(centerX - boxW / 2)
    const boxY = anchorY - boxH
    ctx.fillStyle = STONE_BOX_BG_FILL
    ctx.fillRect(boxX, boxY, boxW, boxH)
    font.drawText(ctx, hoverText, centerX, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }

  if (!m) {
    drawCloseHoverTooltip()
    return
  }

  // 7. D2Client.dll `0x6fb40eb0`: Mercenary name in `font6` white at `(ox + 15, oy + 214)`, truncated to <= 160 px
  const rawMercClassId = Number(m.classId ?? m.hcIdx ?? 0)
  const normMercClassId = rawMercClassId === 560 ? 561 : rawMercClassId
  const tblMercName =
    typeof m.nameId === 'number' && m.nameId >= 0 && (normMercClassId > 0 || m.nameId >= 1000)
      ? resolveHirelingName(normMercClassId, m.nameId, this.lang)
      : ''
  const isRealMercName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
  const validTblMercName = isRealMercName(tblMercName) ? tblMercName : ''
  const validNameZh = isRealMercName(m.nameZh) ? m.nameZh : ''
  const validNameEn = isRealMercName(m.nameEn) ? m.nameEn : ''
  const validName = isRealMercName(m.name) ? m.name : ''
  const rawName = String(
    this.lang === 'CHI'
      ? (validNameZh || validTblMercName || validName || m.name || `佣兵 #${m.nameId ?? m.mercId ?? 0}`)
      : (validNameEn || validTblMercName || validName || m.name || `Merc #${m.nameId ?? m.mercId ?? 0}`),
  )
  let truncName = rawName
  while (truncName.length > 1 && font.measureText(truncName, 'font6') > 160) {
    truncName = truncName.slice(0, -1)
  }
  font.drawText(ctx, truncName, ox + 15, oy + 214, {
    font: 'font6',
    color: 'white',
    align: 'left',
  })

  // 8. D2Client.dll `0x6fb3ea20` (`.data` @ `0x6fb91210`): 12 dynamic stat readouts
  //    Font 0 (`font8`) by default (`0x6fb3ea2e`/`0x6fb3f001`), shrinking to Font 6 (`font6`) + `y += 1`
  //    on overflow (`0x6fb3f024..0x6fb3f03e`); integer stats formatted via D2Lang#10002 (`0x6fb3effc`).
  const maxLife = getStatVal(7, 'maxHp', m.maxLife ?? m.maxHp, 100)
  const rawLifePct = Number(m.lifePct ?? 128) || 0
  const lifePctScale =
    m.lifePctScale === 100 ? 100 : m.lifePctScale === 128 || rawLifePct > 100 ? 128 : 100
  const life = getStatVal(
    6,
    'hp',
    m.life ?? m.hp,
    Math.trunc((rawLifePct * maxLife) / lifePctScale),
  )
  const exp = Number(m.experience || m.exp || getStatVal(13, 'experience', undefined, 0)) || 0

  let nextExp = Number(m.nextExp ?? m.nextLevelXp ?? getStatVal(30, 'nextExp', undefined, 0)) || 0
  if (nextExp <= 0 && mLevel > 0 && mLevel < 98) {
    const mClassId = Number(m.classId ?? m.hcIdx ?? 271)
    const rec = HIRELING_RECORDS.find((r) => r.version === 100 && r.classId === mClassId)
    if (rec && rec.expPerLvl > 0) {
      nextExp = rec.expPerLvl * (mLevel + 2) * (mLevel + 1) * (mLevel + 1)
    }
  }

  const minDmg = getStatVal(21, 'damageMin', m.minDamage ?? m.damageMin, 0)
  const maxDmg = getStatVal(22, 'damageMax', m.maxDamage ?? m.damageMax, 0)
  const def = getStatVal(31, 'defense', m.defense, 0)
  const fr = getStatVal(39, 'fireResist', m.fireResist, 0)
  const cr = getStatVal(43, 'coldResist', m.coldResist, 0)
  const lr = getStatVal(41, 'lightResist', m.lightResist, 0)
  const pr = getStatVal(45, 'poisonResist', m.poisonResist, 0)

  const lifeColor = (m.hpColor ?? 'white') as D2ColorCode
  const strColor = (m.strengthColor ?? m.strColor ?? 'white') as D2ColorCode
  const dexColor = (m.dexterityColor ?? m.dexColor ?? 'white') as D2ColorCode
  const dmgColor = (m.damageColor ?? 'white') as D2ColorCode
  const defColor = (m.defenseColor ?? 'white') as D2ColorCode
  const resolveResColorFallback = (val: number, explicit?: unknown): D2ColorCode => {
    if (typeof explicit === 'string' && explicit.length > 0) return explicit as D2ColorCode
    if (val >= 75) return 'gold'
    if (val < 0) return 'red'
    return 'white'
  }
  const frColor = resolveResColorFallback(fr, m.fireResistColor)
  const crColor = resolveResColorFallback(cr, m.coldResistColor)
  const lrColor = resolveResColorFallback(lr, m.lightResistColor)
  const prColor = resolveResColorFallback(pr, m.poisonResistColor)

  const drawMercStatVal = (
    text: string,
    relX: number,
    relY: number,
    align: 'right' | 'center',
    maxW: number,
    color: D2ColorCode,
  ) => {
    const overflow = maxW > 0 && font.measureText(text, 'font8') > maxW
    const chosenFont = overflow ? 'font6' : 'font8'
    const drawY = oy + relY - (overflow ? 1 : 2)
    font.drawText(ctx, text, ox + relX, drawY, {
      font: chosenFont,
      color,
      align,
    })
  }

  drawMercStatVal(formatMercStatNumber113c(exp), 120, 254, 'right', 0, 'white')
  drawMercStatVal(formatMercStatNumber113c(mLevel), 175, 254, 'right', 0, 'white')
  drawMercStatVal(formatMercStatNumber113c(nextExp), 305, 254, 'right', 0, 'white')
  drawMercStatVal(`${life} / ${maxLife}`, 258, 215, 'center', 0, lifeColor)
  drawMercStatVal(formatMercStatNumber113c(str), 154, 282, 'right', 48, strColor)
  drawMercStatVal(formatMercStatNumber113c(dex), 154, 306, 'right', 48, dexColor)
  drawMercStatVal(`${minDmg}-${maxDmg}`, 154, 330, 'right', 48, dmgColor)
  drawMercStatVal(formatMercStatNumber113c(def), 154, 354, 'right', 48, defColor)
  drawMercStatVal(formatMercStatNumber113c(fr), 309, 282, 'right', 48, frColor)
  drawMercStatVal(formatMercStatNumber113c(cr), 309, 306, 'right', 48, crColor)
  drawMercStatVal(formatMercStatNumber113c(lr), 309, 330, 'right', 48, lrColor)
  drawMercStatVal(formatMercStatNumber113c(pr), 309, 354, 'right', 48, prColor)
  drawCloseHoverTooltip()
}

/**
 * Gathers the inputs of `D2Client.dll 0x6FB3E949..0x6FB3E99B` for a cursor item over a mercenary slot.
 * An item whose base or type row is unknown has no body location and no type, so it previews red.
 */
export function buildHirelingSlotPreviewInput(
  item: UiInventoryItem,
  bodyLoc: 1 | 3 | 4 | 5,
  ctx: {
    readonly expansion: boolean
    readonly mercClassId: number
    readonly mercReqCtx: PlayerItemRequirementContext
  },
): HirelingSlotPreviewInput113c {
  const base = getItemBaseEquipMeta113c((item.code ?? '').trim().toLowerCase())
  const typeMeta = base ? getItemTypeEquipMeta113c(base.type) : undefined
  const flags = item.rawItem?.flags as { readonly broken?: boolean } | undefined
  const broken =
    flags?.broken === true ||
    (item.durability !== undefined && item.durability.max > 0 && item.durability.current <= 0)
  // D2Common #10244 against the mercenary: level / strength / dexterity, then the class clause
  // (0x6FD77028..0x6FD77062).
  const meetsRequirements =
    canPlayerUseUiItem(item, { ...ctx.mercReqCtx, classCode: undefined }, 'trade') &&
    hirelingPassesItemClassRestriction113c(getEffectiveItemReqClass(item), ctx.mercClassId)
  return {
    expansion: ctx.expansion,
    identified: !isUiItemUnidentified(item),
    broken,
    typeCodes: base ? [base.type, base.type2] : [],
    twoHanded: base?.twoHanded === true,
    mercClassId: ctx.mercClassId,
    meetsRequirements,
    // D2Common #10217 (0x6FD74C80): slots 1/3/4/5 match on BodyLoc1 / BodyLoc2 equality.
    bodyLocMatches: resolveValidBodySlotsForType113c(typeMeta, false).includes(bodyLoc),
  }
}
