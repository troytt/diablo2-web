/**
 * Diablo II v1.13c Character Stats Sheet (`Panel\invchar6.dc6` frames 0..3).
 *
 * Anchored in the Left-Half 800x600 Dock (`800BorderFrame.dc6` frames 0..4 at x=0, y=0;
 * 320x432 panel at x=80, y=60).
 * Displays character identity, level, XP, Strength / Dexterity / Vitality / Energy with
 * interactive red `+` allocation buttons (`Panel\Level.dc6` native 30x30 cells, vertically
 * centered on each attribute text row: steady lit frame 0 while stat points are unspent,
 * pressed cell 1 while held down; hidden entirely with 0 points, unlike the always-socketed
 * control bar buttons; the allocation request fires on mouse-up inside the button —
 * dragging off cancels it), the always-visible Remaining Stat Points section (two runtime
 * sunken D2Win slots below Energy: label banner + white counter socket),
 * combat ratings, life/mana/stamina, and Fire / Cold / Lightning / Poison resistances.
 */

import type { BaseStatKey } from '../../common/units/unit-types.ts'
import {
  CHAR_ADV_STATS_BTN_BOUNDS,
  CHAR_CLOSE_BTN_BOUNDS,
  CHAR_PANEL_ORIGIN,
  DAMAGE_ROW_BOUNDS,
  STAT_ALLOC_BUTTONS,
  STAT_BATCH5_BUTTONS,
  STAT_POINTS_BANNER_BOUNDS,
  STAT_POINTS_NUMBER_BOX_BOUNDS,
  STAT_ROW_BOUNDS,
  clampBatch5StatCount,
  createEmptyCharacterAttributes,
  doesSkillShowDamageRow,
  doesSkillUseAttackRating,
  drawStatPointsSunkenSlot,
  drawVanillaHoverTooltip,
  formatStatBasePlusBonus,
  formatVanillaHoverTooltipLines,
  resolveResistanceValueColor,
} from './character-sheet/character-sheet-layout.ts'
import type {
  CharSheetHoveredElement,
  CharacterSheetAttributes,
  DamageHandKey,
  StatGainTooltipLine,
} from './character-sheet/character-sheet-context.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import type { D2ColorCode, D2FontRenderer } from './font.ts'
import { LEVEL_BTN_CELL_SIZE, LevelPlusButton } from './level-button.ts'
import { PanelCloseButton } from './close-button.ts'
import { getTblLang, requireTbl, type TblLang } from '../i18n/lang.ts'
import { drawAdvancedStatsOverlay, drawAdvancedStatsQuestionButton } from './character-sheet/character-sheet-advanced.ts'
import { formatCharacterDamageTooltipLines, formatStatGainTooltipLines } from './character-sheet/character-sheet-tooltips.ts'
import { formatInt32WithCommas113c, formatUint32WithCommas113c } from '../../common/ui/d2lang-text-113c.ts'
import { getCharSheetSkillBlockName } from '../ui-model/character-sheet-helpers.ts'
import { reportMissingArt } from '../config/missing-art.ts'

export type { BaseStatKey, CharacterAttributes } from '../../common/units/unit-types.ts'
export {
  DEFAULT_LAST_MONSTER_CLASS_ID_113C,
  computeMonsterHoverCombatStats113c,
  getCharSheetSkillBlockName,
  shouldTrackDefenseMonster113c,
  shouldTrackHoveredMonster113c,
  type MonsterHoverCombatStats113c,
} from '../ui-model/character-sheet-helpers.ts'
export type {
  DamageHandKey,
  CharSheetHoveredElement,
  CharacterSheetAttributes,
  FormattedStatBasePlusBonus,
  StatGainTooltipLine,
  IasBreakpointEntry,
  IasBreakpointResult,
} from './character-sheet/character-sheet-context.ts'
export {
  doesSkillUseAttackRating,
  doesSkillShowDamageRow,
  computeCharSheetHitChancePct,
  computeCharacterBlockChancePct,
  resolveResistanceValueColor,
  formatStatBasePlusBonus,
  CHAR_PANEL_ORIGIN,
  CHAR_CLOSE_BTN_BOUNDS,
  CHAR_ADV_STATS_BTN_BOUNDS,
  CHAR_ADV_STATS_PANEL_BOUNDS,
  clampBatch5StatCount,
  STAT_ALLOC_BUTTONS,
  STAT_BATCH5_BUTTONS,
  STAT_ROW_BOUNDS,
  DAMAGE_ROW_BOUNDS,
  STAT_POINTS_BANNER_BOUNDS,
  STAT_POINTS_NUMBER_BOX_BOUNDS,
  drawStatPointsSunkenSlot,
  createEmptyCharacterAttributes,
} from './character-sheet/character-sheet-layout.ts'
export {
  formatStatGainNumber,
  formatStatGainTooltipLines,
  formatCharacterDamageTooltipLines,
} from './character-sheet/character-sheet-tooltips.ts'
export { computeFcrBreakpoints, computeFhrBreakpoints, computeIasBreakpoints } from './character-sheet/character-sheet-advanced.ts'

export class CharacterSheetPanel {
  visible = false
  lang: TblLang = getTblLang()
  /** `null` until the server assigns the character class. */
  classCode: CharacterClassCode | null = null
  attrs: CharacterSheetAttributes = createEmptyCharacterAttributes()
  showBasePlusBonusStats = false
  showStatGainTooltips = false
  showDamageFormulaTooltips = false
  showAdvancedStatsButton = false
  advancedStatsOpen = false
  advStatsBtnPressed = false
  hoveredStat: BaseStatKey | null = null
  hoveredDamageHand: DamageHandKey | null = null
  hoveredElement: CharSheetHoveredElement | null = null
  /**
   * Close `X` with 1.13c button semantics: mouse-down latches the depressed
   * `buysellbtn.dc6` cell 11, the sheet closes on mouse-up landing back on the button.
   */
  readonly closeButton = new PanelCloseButton(() => CHAR_CLOSE_BTN_BOUNDS)
  readonly strPlusButton = new LevelPlusButton('str', () => STAT_ALLOC_BUTTONS.str)
  readonly dexPlusButton = new LevelPlusButton('dex', () => STAT_ALLOC_BUTTONS.dex)
  readonly vitPlusButton = new LevelPlusButton('vit', () => STAT_ALLOC_BUTTONS.vit)
  readonly enePlusButton = new LevelPlusButton('ene', () => STAT_ALLOC_BUTTONS.ene)
  /** Enabled when mobile touch controls are active so players can batch-allocate +5 points without Shift. */
  touchBatchAllocEnabled = false
  private pressedBatch5Stat: BaseStatKey | null = null

  private readonly plusButtonEntries: readonly (readonly [BaseStatKey, LevelPlusButton])[] = [
    ['str', this.strPlusButton],
    ['dex', this.dexPlusButton],
    ['vit', this.vitPlusButton],
    ['ene', this.enePlusButton],
  ]

  /** Stat `+` button currently held down (mouse-down cell of `Panel\Level.dc6`), cleared on mouse-up. */
  get pressedStatKey(): BaseStatKey | null {
    const pressed = this.plusButtonEntries.find(([, b]) => b.isPressed)
    return pressed ? pressed[0] : null
  }

  private plusButtonFor(key: BaseStatKey): LevelPlusButton {
    return this.plusButtonEntries.find(([k]) => k === key)![1]!
  }

  handleMouseMove(localX: number, localY: number): void {
    if (!this.visible) {
      this.hoveredStat = null
      this.hoveredDamageHand = null
      this.hoveredElement = null
      return
    }
    const ox = CHAR_PANEL_ORIGIN.x
    const oy = CHAR_PANEL_ORIGIN.y
    const isOverlayOpen = this.showAdvancedStatsButton && this.advancedStatsOpen
    if (
      localX >= CHAR_CLOSE_BTN_BOUNDS.x &&
      localX <= CHAR_CLOSE_BTN_BOUNDS.x + CHAR_CLOSE_BTN_BOUNDS.w &&
      localY >= CHAR_CLOSE_BTN_BOUNDS.y &&
      localY <= CHAR_CLOSE_BTN_BOUNDS.y + CHAR_CLOSE_BTN_BOUNDS.h
    ) {
      this.hoveredElement = 'close'
    } else if (
      this.showAdvancedStatsButton &&
      localX >= CHAR_ADV_STATS_BTN_BOUNDS.x &&
      localX <= CHAR_ADV_STATS_BTN_BOUNDS.x + CHAR_ADV_STATS_BTN_BOUNDS.w &&
      localY >= CHAR_ADV_STATS_BTN_BOUNDS.y &&
      localY <= CHAR_ADV_STATS_BTN_BOUNDS.y + CHAR_ADV_STATS_BTN_BOUNDS.h
    ) {
      this.hoveredElement = 'advStats'
    } else if (
      !isOverlayOpen &&
      localX >= ox + 162 &&
      localX <= ox + 320 &&
      localY >= oy + 138 &&
      localY <= oy + 165
    ) {
      this.hoveredElement = doesSkillUseAttackRating(this.attrs.leftSkillId ?? 0) ? 'leftAr' : null
    } else if (
      !isOverlayOpen &&
      localX >= ox + 162 &&
      localX <= ox + 320 &&
      localY >= oy + 166 &&
      localY <= oy + 191
    ) {
      this.hoveredElement = doesSkillUseAttackRating(this.attrs.rightSkillId ?? 0) ? 'rightAr' : null
    } else if (
      !isOverlayOpen &&
      localX >= ox + 166 &&
      localX <= ox + 311 &&
      localY >= oy + 192 &&
      localY <= oy + 215
    ) {
      this.hoveredElement = 'defense'
    } else {
      this.hoveredElement = null
    }

    if (this.showStatGainTooltips && !isOverlayOpen) {
      let foundStat: BaseStatKey | null = null
      for (const [key, b] of Object.entries(STAT_ROW_BOUNDS) as [
        BaseStatKey,
        typeof STAT_ROW_BOUNDS[BaseStatKey],
      ][]) {
        if (localX >= b.x && localX <= b.x + b.w && localY >= b.y && localY <= b.y + b.h) {
          foundStat = key
          break
        }
      }
      this.hoveredStat = foundStat
    } else {
      this.hoveredStat = null
    }

    if (this.showDamageFormulaTooltips && !isOverlayOpen) {
      let foundHand: DamageHandKey | null = null
      for (const [hand, b] of Object.entries(DAMAGE_ROW_BOUNDS) as [
        DamageHandKey,
        typeof DAMAGE_ROW_BOUNDS[DamageHandKey],
      ][]) {
        if (localX >= b.x && localX <= b.x + b.w && localY >= b.y && localY <= b.y + b.h) {
          foundHand = hand
          break
        }
      }
      this.hoveredDamageHand = foundHand
    } else {
      this.hoveredDamageHand = null
    }
  }

  formatStatGainTooltipLines(statKey: BaseStatKey): StatGainTooltipLine[] {
    return formatStatGainTooltipLines(statKey, this.classCode, this.attrs, this.lang)
  }

  formatDamageTooltipLines(hand: DamageHandKey): StatGainTooltipLine[] {
    return formatCharacterDamageTooltipLines(hand, this.attrs, this.lang)
  }

  static computeStatTooltipPlacement(
    rowBounds: { x: number; y: number; w: number; h: number },
    lines: readonly StatGainTooltipLine[],
    font: D2FontRenderer,
    maxLocalX = 792,
  ): { x: number; y: number; w: number; h: number } {
    const maxLineWidth = lines.reduce((max, l) => {
      const w =
        typeof font?.measureText === 'function' ? font.measureText(l.text, l.font) : l.text.length * 8
      return Math.max(max, w)
    }, 0)
    const boxW = Math.max(190, maxLineWidth + 28)
    const boxH = lines.length * 17 + 20
    const rawX = rowBounds.x + rowBounds.w + 8
    const clampedX = Math.max(8, Math.min(maxLocalX - boxW, rawX))
    const rawY = Math.round(rowBounds.y + rowBounds.h / 2 - boxH / 2)
    const clampedY = Math.max(8, Math.min(552 - boxH, rawY))
    return { x: clampedX, y: clampedY, w: boxW, h: boxH }
  }

  drawStatTooltip(ctx: CanvasRenderingContext2D, font: D2FontRenderer, maxLocalX = 792): void {
    if (!this.visible || !this.showStatGainTooltips || !this.hoveredStat) return
    const lines = this.formatStatGainTooltipLines(this.hoveredStat)
    if (lines.length === 0) return
    const rowBounds = STAT_ROW_BOUNDS[this.hoveredStat]
    const placement = CharacterSheetPanel.computeStatTooltipPlacement(rowBounds, lines, font, maxLocalX)

    ctx.fillStyle = 'rgba(4, 4, 4, 0.94)'
    ctx.fillRect(placement.x, placement.y, placement.w, placement.h)
    ctx.strokeStyle = '#8c7244'
    ctx.lineWidth = 1
    ctx.strokeRect(placement.x + 0.5, placement.y + 0.5, placement.w - 1, placement.h - 1)

    lines.forEach((l, idx) => {
      const lineY = placement.y + 10 + 10 + idx * 17
      const lineX =
        l.align === 'left'
          ? placement.x + 14
          : l.align === 'right'
            ? placement.x + placement.w - 14
            : placement.x + Math.round(placement.w / 2)
      font.drawText(ctx, l.text, lineX, lineY, {
        font: l.font,
        color: l.color,
        align: l.align ?? 'center',
      })
    })
  }

  drawDamageTooltip(ctx: CanvasRenderingContext2D, font: D2FontRenderer, maxLocalX = 792): void {
    if (!this.visible || !this.showDamageFormulaTooltips || !this.hoveredDamageHand) return
    const lines = this.formatDamageTooltipLines(this.hoveredDamageHand)
    if (lines.length === 0) return
    const rowBounds = DAMAGE_ROW_BOUNDS[this.hoveredDamageHand]
    const placement = CharacterSheetPanel.computeStatTooltipPlacement(rowBounds, lines, font, maxLocalX)

    ctx.fillStyle = 'rgba(4, 4, 4, 0.94)'
    ctx.fillRect(placement.x, placement.y, placement.w, placement.h)
    ctx.strokeStyle = '#8c7244'
    ctx.lineWidth = 1
    ctx.strokeRect(placement.x + 0.5, placement.y + 0.5, placement.w - 1, placement.h - 1)

    lines.forEach((l, idx) => {
      const lineY = placement.y + 10 + 10 + idx * 17
      const lineX =
        l.align === 'left'
          ? placement.x + 14
          : l.align === 'right'
            ? placement.x + placement.w - 14
            : placement.x + Math.round(placement.w / 2)
      font.drawText(ctx, l.text, lineX, lineY, {
        font: l.font,
        color: l.color,
        align: l.align ?? 'center',
      })
    })
  }

  /**
   * Mouse-down inside the sheet: latches the pressed cell of the stat `+` buttons,
   * the close `X`, and the `?` Advanced Stats button (1.13c semantics — nothing fires until mouse-up).
   */
  handleMouseDown(logicalX: number, logicalY: number): boolean {
    if (!this.visible) return false
    if (logicalX > 400) return false

    // Close button — press only latches the depressed cell; the sheet closes on
    // mouse-up landing back on the button (see `handleMouseUp`).
    if (this.closeButton.contains(logicalX, logicalY)) {
      this.closeButton.press(logicalX, logicalY)
      return true
    }

    if (
      this.showAdvancedStatsButton &&
      logicalX >= CHAR_ADV_STATS_BTN_BOUNDS.x &&
      logicalX <= CHAR_ADV_STATS_BTN_BOUNDS.x + CHAR_ADV_STATS_BTN_BOUNDS.w &&
      logicalY >= CHAR_ADV_STATS_BTN_BOUNDS.y &&
      logicalY <= CHAR_ADV_STATS_BTN_BOUNDS.y + CHAR_ADV_STATS_BTN_BOUNDS.h
    ) {
      this.advStatsBtnPressed = true
      return true
    }

    if (this.showAdvancedStatsButton && this.advancedStatsOpen) {
      return true
    }

    // Stat allocation `+` buttons: latch only; `LevelPlusButton.press` self-gates on
    // lit cells (buttons hidden from drawing with 0 unspent points never latch).
    const lit = this.attrs.statPoints > 0
    for (const [, button] of this.plusButtonEntries) button.press(logicalX, logicalY, lit)
    this.pressedBatch5Stat = null
    if (this.touchBatchAllocEnabled && this.attrs.statPoints >= 2) {
      for (const key of ['str', 'dex', 'vit', 'ene'] as const) {
        const b5 = STAT_BATCH5_BUTTONS[key]
        if (
          logicalX >= b5.x &&
          logicalX <= b5.x + b5.w &&
          logicalY >= b5.y &&
          logicalY <= b5.y + b5.h
        ) {
          this.pressedBatch5Stat = key
          break
        }
      }
    }
    return true
  }

  /**
   * Mouse-up: allocates only when the release lands back on the same pressed `+`
   * button — dragging off the button and releasing cancels the allocation. The close
   * `X` and `?` Advanced Stats buttons follow the same semantics.
   */
  handleMouseUp(
    logicalX: number,
    logicalY: number,
    onStatAllocated?: (key: BaseStatKey, count?: number) => void,
    shiftKey = false,
  ): boolean {
    let fired = false
    if (this.closeButton.release(logicalX, logicalY) && this.visible) {
      this.visible = false
      this.hoveredStat = null
      this.hoveredDamageHand = null
      this.advStatsBtnPressed = false
      this.pressedBatch5Stat = null
      fired = true
    }
    if (this.advStatsBtnPressed) {
      this.advStatsBtnPressed = false
      if (
        this.visible &&
        this.showAdvancedStatsButton &&
        logicalX >= CHAR_ADV_STATS_BTN_BOUNDS.x &&
        logicalX <= CHAR_ADV_STATS_BTN_BOUNDS.x + CHAR_ADV_STATS_BTN_BOUNDS.w &&
        logicalY >= CHAR_ADV_STATS_BTN_BOUNDS.y &&
        logicalY <= CHAR_ADV_STATS_BTN_BOUNDS.y + CHAR_ADV_STATS_BTN_BOUNDS.h
      ) {
        this.advancedStatsOpen = !this.advancedStatsOpen
        this.hoveredStat = null
        this.hoveredDamageHand = null
        fired = true
      }
    }
    if (!this.visible) {
      this.pressedBatch5Stat = null
      return fired
    }
    for (const [key, button] of this.plusButtonEntries) {
      if (button.release(logicalX, logicalY)) {
        // Server-authoritative: only request `AddStatPoint (0x3A)`; the new values arrive via 0x1D..0x1F.
        // Desktop `Shift+Click` allocates up to 5 points (`min(5, statPoints)`), sharing the batch helper with touch `[+5]`.
        const count = shiftKey
          ? clampBatch5StatCount(this.attrs.statPoints)
          : (this.attrs.statPoints > 0 ? 1 : 0)
        if (count > 1) {
          onStatAllocated?.(key, count)
          fired = true
        } else if (count === 1) {
          onStatAllocated?.(key)
          fired = true
        }
      }
    }
    if (this.pressedBatch5Stat !== null) {
      const batchKey = this.pressedBatch5Stat
      this.pressedBatch5Stat = null
      if (this.touchBatchAllocEnabled && this.attrs.statPoints >= 2) {
        const b5 = STAT_BATCH5_BUTTONS[batchKey]
        if (
          logicalX >= b5.x &&
          logicalX <= b5.x + b5.w &&
          logicalY >= b5.y &&
          logicalY <= b5.y + b5.h
        ) {
          const count = clampBatch5StatCount(this.attrs.statPoints)
          if (count > 0) {
            onStatAllocated?.(batchKey, count)
            fired = true
          }
        }
      }
    }
    return fired
  }

  draw(
    ctx: CanvasRenderingContext2D,
    liveRuntime: {
      hp: number
      maxHp: number
      mana: number
      maxMana: number
      stamina: number
      maxStamina: number
      leftSkillDmg: string
      rightSkillDmg: string
    },
    assets: {
      borderLeftImg: HTMLImageElement | null
      charSheetImg: HTMLImageElement | null
      buySellBtnImg: HTMLImageElement | null
      levelBtnImg?: HTMLImageElement | null
      questLastImg?: HTMLImageElement | null
    },
    font: D2FontRenderer,
    skipTooltip = false,
  ): void {
    if (!this.visible) return
    const isEn = this.lang === 'ENG'

    // 1. Draw 800x600 Left Gothic Border (`800BorderFrame.dc6` frames 0..4) at (0, 0)
    if (assets.borderLeftImg) {
      ctx.drawImage(assets.borderLeftImg, 0, 0)
    }

    // 2. Draw 320x432 Character Sheet (`invchar6.dc6` frames 0..3) at (80, 60)
    const ox = CHAR_PANEL_ORIGIN.x
    const oy = CHAR_PANEL_ORIGIN.y
    if (assets.charSheetImg) {
      ctx.drawImage(assets.charSheetImg, ox, oy)
    } else {
      reportMissingArt('ui-panel', 'invchar6-char', 'Missing character sheet background invchar6.dc6')
    }

    // 3. Top Header: Character Name (x=12..181, mid=97) & Class (x=194..309, mid=252)
    font.drawText(ctx, this.attrs.name, ox + 97, oy + 21, {
      font: 'fontexocet10',
      color: 'gold',
      align: 'center',
    })
    font.drawText(ctx, isEn ? this.attrs.classNameEn : this.attrs.classNameZh, ox + 252, oy + 21, {
      font: 'fontexocet10',
      color: 'white',
      align: 'center',
    })

    // 4. Level (x=12..53, mid=33), Experience (x=66..181, mid=124), Next Level (x=194..309, mid=252)
    font.drawText(ctx, requireTbl('strchrlvl', this.lang), ox + 33, oy + 46, {
      font: isEn ? 'font6' : 'font8',
      color: 'tan',
      align: 'center',
    })
    font.drawText(ctx, String(this.attrs.level), ox + 33, oy + 62, {
      font: 'fontexocet10',
      color: 'white',
      align: 'center',
    })

    font.drawText(ctx, requireTbl('strchrexp', this.lang), ox + 124, oy + 46, {
      font: isEn ? 'font6' : 'font8',
      color: 'tan',
      align: 'center',
    })
    // D2Lang.#10006 (0x6FC09A80..0x6FC09B4B): invariant ASCII 0x2C (',') every 3 digits.
    font.drawText(ctx, formatUint32WithCommas113c(this.attrs.xp), ox + 124, oy + 62, {
      font: 'font6',
      color: 'white',
      align: 'center',
    })

    font.drawText(ctx, requireTbl('strchrnxtlvl', this.lang), ox + 252, oy + 46, {
      font: isEn ? 'font6' : 'font8',
      color: 'tan',
      align: 'center',
    })
    font.drawText(ctx, formatUint32WithCommas113c(this.attrs.nextLevelXp), ox + 252, oy + 62, {
      font: 'font6',
      color: 'white',
      align: 'center',
    })

    // 5. Four Primary Attributes (`Str`, `Dex`, `Vit`, `Ene`)
    const statRows: readonly {
      key: BaseStatKey
      label: string
      y: number
      val: number
      baseVal: number
    }[] = [
      { key: 'str', label: requireTbl('strchrstr', this.lang), y: 94, val: this.attrs.str, baseVal: this.attrs.baseStr ?? this.attrs.str },
      { key: 'dex', label: requireTbl('strchrdex', this.lang), y: 156, val: this.attrs.dex, baseVal: this.attrs.baseDex ?? this.attrs.dex },
      { key: 'vit', label: requireTbl('strchrvit', this.lang), y: 242, val: this.attrs.vit, baseVal: this.attrs.baseVit ?? this.attrs.vit },
      { key: 'ene', label: requireTbl('strchreng', this.lang), y: 304, val: this.attrs.ene, baseVal: this.attrs.baseEne ?? this.attrs.ene },
    ]
    for (const r of statRows) {
      font.drawText(ctx, r.label, ox + 18, oy + r.y, { font: 'font8', color: 'tan' })
      if (this.showBasePlusBonusStats) {
        const formatted = formatStatBasePlusBonus(r.val, r.baseVal)
        font.drawText(ctx, formatted.text, ox + 95, oy + r.y, {
          font: formatted.font,
          color: formatted.color,
          align: 'center',
        })
      } else {
        font.drawText(ctx, formatInt32WithCommas113c(r.val), ox + 95, oy + r.y, {
          font: 'fontexocet10',
          color: this.attrs[r.key + 'Color'] || 'white',
          align: 'center',
        })
      }
      if (this.attrs.statPoints > 0) {
        const b = STAT_ALLOC_BUTTONS[r.key]
        if (assets.levelBtnImg) {
          // Same native 30x30 `Panel\Level.dc6` cells as the control-bar `+` buttons,
          // vertically centered on this attribute's text row: steady lit red frame 0,
          // pressed cell 1 while this button is held down (gray frame 2 is never reached
          // here because the sheet hides the buttons with 0 unspent points).
          const frame = this.plusButtonFor(r.key).frame(this.attrs.statPoints)
          ctx.drawImage(
            assets.levelBtnImg,
            frame * LEVEL_BTN_CELL_SIZE,
            0,
            LEVEL_BTN_CELL_SIZE,
            LEVEL_BTN_CELL_SIZE,
            b.x,
            b.y,
            b.w,
            b.h,
          )
        } else {
          reportMissingArt('ui-button', 'level-btn', 'Missing stat allocation button Level.dc6')
        }
        if (this.touchBatchAllocEnabled && this.attrs.statPoints >= 2) {
          const b5 = STAT_BATCH5_BUTTONS[r.key]
          const batchCount = Math.min(5, Math.floor(this.attrs.statPoints))
          const isBatchPressed = this.pressedBatch5Stat === r.key
          drawStatPointsSunkenSlot(ctx, b5.x, b5.y, b5.w, b5.h)
          if (assets.levelBtnImg) {
            const batchFrame = isBatchPressed ? 1 : 0
            ctx.drawImage(
              assets.levelBtnImg,
              batchFrame * LEVEL_BTN_CELL_SIZE,
              0,
              LEVEL_BTN_CELL_SIZE,
              LEVEL_BTN_CELL_SIZE,
              b5.x + 2,
              b5.y + 1,
              26,
              26,
            )
          }
          ctx.fillStyle = 'rgba(10, 6, 4, 0.86)'
          ctx.fillRect(b5.x + 12, b5.y + 14, 20, 12)
          ctx.strokeStyle = isBatchPressed ? '#ffd54f' : '#a88438'
          ctx.lineWidth = 1
          ctx.strokeRect(b5.x + 12.5, b5.y + 14.5, 19, 11)
          font.drawText(ctx, `+${batchCount}`, b5.x + 22, b5.y + 24, {
            font: 'font6',
            color: 'gold',
            align: 'center',
          })
        }
      }
    }

    // Remaining Stat Points (`strchrstat` + `strchrrema`):
    // D2Client.dll 0x6FB6D02D..0x6FB6D037: skipped when stat(4) == 0.
    if (this.attrs.statPoints > 0) {
      drawStatPointsSunkenSlot(ctx, STAT_POINTS_BANNER_BOUNDS.x, STAT_POINTS_BANNER_BOUNDS.y, STAT_POINTS_BANNER_BOUNDS.w, STAT_POINTS_BANNER_BOUNDS.h)
      drawStatPointsSunkenSlot(ctx, STAT_POINTS_NUMBER_BOX_BOUNDS.x, STAT_POINTS_NUMBER_BOX_BOUNDS.y, STAT_POINTS_NUMBER_BOX_BOUNDS.w, STAT_POINTS_NUMBER_BOX_BOUNDS.h)
      const statPtsLabel = requireTbl('strchrstat', this.lang)
      const remLabel = requireTbl('strchrrema', this.lang)
      font.drawText(ctx, statPtsLabel, ox + 44, oy + 349, {
        font: 'font6',
        color: 'red',
        align: 'center',
      })
      font.drawText(ctx, remLabel, ox + 44, oy + 358, {
        font: 'font6',
        color: 'red',
        align: 'center',
      })
      font.drawText(ctx, String(this.attrs.statPoints), ox + 104, oy + 355, {
        font: 'fontexocet10',
        color: 'white',
        align: 'center',
      })
    }

    // 6. Combat Ratings (Left/Right Skill Damage, Left/Right Attack Rating, Defense), Stamina, Life, Mana
    const dmgLabel = requireTbl('strchrskm', this.lang)
    const leftId = this.attrs.leftSkillId ?? 0
    const rightId = this.attrs.rightSkillId ?? 0
    const leftSkillLabel = this.attrs.leftSkillName || getCharSheetSkillBlockName(leftId, this.lang)
    const rightSkillLabel = this.attrs.rightSkillName || getCharSheetSkillBlockName(rightId, this.lang)
    const leftDmgStr = liveRuntime.leftSkillDmg || this.attrs.leftSkillDmg || '1-2'
    const rightDmgStr = liveRuntime.rightSkillDmg || this.attrs.rightSkillDmg || '1-2'
    // 0x6FADFD30: the "Damage" row needs a descdam handler (0x6FBA5210) that produces a value; the handlers of
    // Throw / Left Hand Throw / Left Hand Swing produce nothing without the item they use (leftSkillBlockEmpty).
    const leftShowsDamage = doesSkillShowDamageRow(leftId) && this.attrs.leftSkillBlockEmpty !== true
    const rightShowsDamage = doesSkillShowDamageRow(rightId) && this.attrs.rightSkillBlockEmpty !== true

    font.drawText(ctx, leftSkillLabel, ox + 214, oy + 89, {
      font: isEn ? 'font6' : 'font8',
      color: 'tan',
      align: 'center',
    })
    if (leftShowsDamage) {
      font.drawText(ctx, dmgLabel, ox + 214, oy + 98, {
        font: isEn ? 'font6' : 'font8',
        color: 'tan',
        align: 'center',
      })
      if (this.attrs.leftSkillDmgTop && this.attrs.leftSkillDmgBottom) {
        // D2Client.dll 0x6FADD3C0: 2-line stacked centered readout in font6 for
        // dual-wield weapons (descdam = 1, 13, 19, 20) and weapon + attached
        // bolt/chain/explosion/poison cloud skills (descdam = 6, 17, 22, 23).
        font.drawText(ctx, this.attrs.leftSkillDmgTop, ox + 288, oy + 90, {
          font: 'font6',
          color: this.attrs.leftSkillDmgTopColor ?? this.attrs.leftSkillDmgColor ?? 'white',
          align: 'center',
        })
        font.drawText(ctx, this.attrs.leftSkillDmgBottom, ox + 288, oy + 100, {
          font: 'font6',
          color: this.attrs.leftSkillDmgBottomColor ?? this.attrs.leftSkillDmgColor ?? 'white',
          align: 'center',
        })
      } else {
        font.drawText(ctx, leftDmgStr, ox + 288, oy + 94, {
          font: 'font6',
          color: this.attrs.leftSkillDmgColor ?? 'white',
          align: 'center',
        })
      }
    }

    font.drawText(ctx, rightSkillLabel, ox + 214, oy + 113, {
      font: isEn ? 'font6' : 'font8',
      color: 'tan',
      align: 'center',
    })
    if (rightShowsDamage) {
      font.drawText(ctx, dmgLabel, ox + 214, oy + 122, {
        font: isEn ? 'font6' : 'font8',
        color: 'tan',
        align: 'center',
      })
      if (this.attrs.rightSkillDmgTop && this.attrs.rightSkillDmgBottom) {
        font.drawText(ctx, this.attrs.rightSkillDmgTop, ox + 288, oy + 114, {
          font: 'font6',
          color: this.attrs.rightSkillDmgTopColor ?? this.attrs.rightSkillDmgColor ?? 'white',
          align: 'center',
        })
        font.drawText(ctx, this.attrs.rightSkillDmgBottom, ox + 288, oy + 124, {
          font: 'font6',
          color: this.attrs.rightSkillDmgBottomColor ?? this.attrs.rightSkillDmgColor ?? 'white',
          align: 'center',
        })
      } else {
        font.drawText(ctx, rightDmgStr, ox + 288, oy + 118, {
          font: 'font6',
          color: this.attrs.rightSkillDmgColor ?? 'white',
          align: 'center',
        })
      }
    }

    // Three boxes next to Dexterity (y=138..159 Left AR, y=164..185 Right AR, y=192..213 Defense)
    // D2Client.dll 0x6FAE001B..0x6FAE0045: draws per-skill AR label for EACH skill slot displaying AR:
    // nSkillId == 0 (`Attack`) uses 0xFE1 (`string#4065`, `%s\nRating`); != 0 uses 0xFDF (`strchratr`, `%s\nAttack Rating`).
    const formatSkillArLabel = (skillName: string, skillId: number | null | undefined): [string, string] => {
      const tmpl = requireTbl(skillId === 0 ? 'string#4065' : 'strchratr', this.lang)
      const formatted = tmpl.includes('%s') ? tmpl.replace('%s', skillName) : `${skillName}\n${tmpl}`
      const parts = formatted.split('\n').map(s => s.trim()).filter((s) => s.length > 0)
      return [parts[0] ?? skillName, parts[1] ?? '']
    }
    // Box 1: Left-hand Attack Rating (y=138..159, baseline oy + 153) — gated by doesSkillUseAttackRating (0x6FADE350)
    const leftSkillUsesAr = doesSkillUseAttackRating(leftId) && this.attrs.leftSkillBlockEmpty !== true
    if (leftSkillUsesAr) {
      const [lArLine1, lArLine2] = formatSkillArLabel(leftSkillLabel, leftId)
      font.drawText(ctx, lArLine1, ox + 214, oy + 148, {
        font: isEn ? 'font6' : 'font8',
        color: 'tan',
        align: 'center',
      })
      if (lArLine2) {
        font.drawText(ctx, lArLine2, ox + 214, oy + 157, {
          font: isEn ? 'font6' : 'font8',
          color: 'tan',
          align: 'center',
        })
      }
      if (this.attrs.leftARTop !== undefined && this.attrs.leftARBottom !== undefined) {
        font.drawText(ctx, String(this.attrs.leftARTop), ox + 290, oy + 148, {
          font: 'font6',
          color: this.attrs.leftARColor || 'white',
          align: 'center',
        })
        font.drawText(ctx, String(this.attrs.leftARBottom), ox + 290, oy + 158, {
          font: 'font6',
          color: this.attrs.leftARColor || 'white',
          align: 'center',
        })
      } else {
        const leftAr = this.attrs.leftAttackRating ?? this.attrs.leftAR ?? this.attrs.attackRating
        font.drawText(ctx, String(leftAr), ox + 290, oy + 153, {
          font: 'font8',
          color: this.attrs.leftARColor || 'white',
          align: 'center',
        })
      }
    }
    // Box 2: Right-hand Attack Rating (y=164..185, baseline oy + 178) — gated by doesSkillUseAttackRating (0x6FADE350)
    const rightSkillUsesAr = doesSkillUseAttackRating(rightId) && this.attrs.rightSkillBlockEmpty !== true
    if (rightSkillUsesAr) {
      const [rArLine1, rArLine2] = formatSkillArLabel(rightSkillLabel, rightId)
      font.drawText(ctx, rArLine1, ox + 214, oy + 173, {
        font: isEn ? 'font6' : 'font8',
        color: 'tan',
        align: 'center',
      })
      if (rArLine2) {
        font.drawText(ctx, rArLine2, ox + 214, oy + 182, {
          font: isEn ? 'font6' : 'font8',
          color: 'tan',
          align: 'center',
        })
      }
      if (this.attrs.rightARTop !== undefined && this.attrs.rightARBottom !== undefined) {
        font.drawText(ctx, String(this.attrs.rightARTop), ox + 290, oy + 173, {
          font: 'font6',
          color: this.attrs.rightARColor || 'white',
          align: 'center',
        })
        font.drawText(ctx, String(this.attrs.rightARBottom), ox + 290, oy + 183, {
          font: 'font6',
          color: this.attrs.rightARColor || 'white',
          align: 'center',
        })
      } else {
        const rightAr = this.attrs.rightAttackRating ?? this.attrs.rightAR ?? this.attrs.attackRating
        font.drawText(ctx, String(rightAr), ox + 290, oy + 178, {
          font: 'font8',
          color: this.attrs.rightARColor || 'white',
          align: 'center',
        })
      }
    }
    // Box 3: Defense (y=192..213, baseline oy + 204)
    font.drawText(ctx, requireTbl('strchrdef', this.lang), ox + 166, oy + 204, {
      font: 'font8',
      color: 'tan',
    })
    font.drawText(ctx, String(this.attrs.defense), ox + 290, oy + 204, {
      font: 'font8',
      color: this.attrs.defenseColor || 'white',
      align: 'center',
    })

    // Stamina, Life, Mana — D2Client.dll 1.13c `UI_DrawCharSheet` (0x6fb6cea0) stat readout table
    // at 0x6fb8d6f0 (entries [7]..[13], stride = 16):
    //   [7] x1=232..267 (mid=250): statId=11 (STAT_MAXSTAMINA, blue when boosted / red when reduced)
    //   [8] x1=273..308 (mid=291): statId=10 (STAT_STAMINA, white)
    //   [9] x1=232..267 (mid=250): statId=7  (STAT_MAXHP, blue when boosted / red when reduced)
    //  [10] x1=273..308 (mid=291): statId=6  (STAT_HITPOINTS, white)
    //  [12] x1=232..267 (mid=250): statId=9  (STAT_MAXMANA, blue when boosted / red when reduced)
    //  [13] x1=273..308 (mid=291): statId=8  (STAT_MANA, white)
    // Authentic 1.13c draws Maximum in the LEFT box (ox + 251) and Current in the RIGHT box (ox + 291),
    // using arithmetic >> 8 (Math.floor, NOT Math.round), and clamps alive life [0, 1] -> 1 (0x6FB6D748..0x6FB6D777).
    const maxStam = Math.floor(this.attrs.maxStamina || liveRuntime.maxStamina)
    const curStam = Math.floor(liveRuntime.stamina)
    font.drawText(ctx, requireTbl('strchrstm', this.lang), ox + 166, oy + 242, {
      font: 'font8',
      color: 'tan',
    })
    font.drawText(ctx, `${maxStam}`, ox + 251, oy + 242, {
      font: 'font8',
      color: this.attrs.maxStaminaColor || 'white',
      align: 'center',
    })
    font.drawText(ctx, `${curStam}`, ox + 291, oy + 242, {
      font: 'font8',
      color: 'white',
      align: 'center',
    })

    const maxHp = Math.floor(this.attrs.maxHp || liveRuntime.maxHp)
    const rawCurHp = Math.floor(liveRuntime.hp)
    const curHp = !this.attrs.isDead && rawCurHp >= 0 && rawCurHp <= 1 ? 1 : rawCurHp
    font.drawText(ctx, requireTbl('strchrlif', this.lang), ox + 166, oy + 266, {
      font: 'font8',
      color: 'tan',
    })
    font.drawText(ctx, `${maxHp}`, ox + 251, oy + 266, {
      font: 'font8',
      color: this.attrs.maxHpColor || 'white',
      align: 'center',
    })
    font.drawText(ctx, `${curHp}`, ox + 291, oy + 266, {
      font: 'font8',
      color: 'white',
      align: 'center',
    })

    const maxMana = Math.floor(this.attrs.maxMana || liveRuntime.maxMana)
    const curMana = Math.floor(liveRuntime.mana)
    font.drawText(ctx, requireTbl('strchrman', this.lang), ox + 166, oy + 304, {
      font: 'font8',
      color: 'tan',
    })
    font.drawText(ctx, `${maxMana}`, ox + 251, oy + 304, {
      font: 'font8',
      color: this.attrs.maxManaColor || 'white',
      align: 'center',
    })
    font.drawText(ctx, `${curMana}`, ox + 291, oy + 304, {
      font: 'font8',
      color: 'white',
      align: 'center',
    })

    // 7. Four Elemental Resistances (`strchrfir`, `strchrcol`, `strchrlit`, `strchrpos`)
    const resRows = [
      { tblKey: 'strchrfir', y: 344, val: this.attrs.fireRes, maxCap: this.attrs.maxFireRes ?? 75, base: this.attrs.baseFireRes, colorStr: this.attrs.fireResColor },
      { tblKey: 'strchrcol', y: 368, val: this.attrs.coldRes, maxCap: this.attrs.maxColdRes ?? 75, base: this.attrs.baseColdRes, colorStr: this.attrs.coldResColor },
      { tblKey: 'strchrlit', y: 392, val: this.attrs.lightRes, maxCap: this.attrs.maxLightRes ?? 75, base: this.attrs.baseLightRes, colorStr: this.attrs.lightResColor },
      { tblKey: 'strchrpos', y: 416, val: this.attrs.poisRes, maxCap: this.attrs.maxPoisonRes ?? 75, base: this.attrs.basePoisonRes, colorStr: this.attrs.poisResColor },
    ] as const
    for (const res of resRows) {
      const rawLabel = requireTbl(res.tblKey, this.lang)
      const labelLines = rawLabel.split('\n').map(s => s.trim()).filter(line => line.length > 0)
      if (labelLines.length >= 2) {
        font.drawText(ctx, labelLines[0]!, ox + 222, oy + res.y - 4, {
          font: isEn ? 'font6' : 'font8',
          color: 'tan',
          align: 'center',
        })
        font.drawText(ctx, labelLines[1]!, ox + 222, oy + res.y + 4, {
          font: isEn ? 'font6' : 'font8',
          color: 'tan',
          align: 'center',
        })
      } else {
        font.drawText(ctx, labelLines[0] ?? rawLabel, ox + 222, oy + res.y, {
          font: isEn ? 'font6' : 'font8',
          color: 'tan',
          align: 'center',
        })
      }
      // D2Client.dll 0x6FB6D933..0x6FB6D95F: formats `%ld` without `%`, preserves blue (3) when capped,
      // applies gold (4) only when capped and not blue, and `test esi, esi; jge` (0x6FB6D95B) overrides
      // ANY negative resistance to red (1) AFTER the blue/gold checks.
      const resColor: D2ColorCode =
        res.val < 0 || res.colorStr === 'red'
          ? 'red'
          : res.colorStr === 'blue'
            ? 'blue'
            : resolveResistanceValueColor(res.val, res.maxCap, res.base)
      font.drawText(ctx, `${res.val}`, ox + 291, oy + res.y, {
        font: 'fontexocet10',
        color: resColor,
        align: 'center',
      })
    }

    // 8. Close Button (`buysellbtn.dc6` frame 10 raised / 11 pressed while held down)
    if (assets.buySellBtnImg) {
      ctx.drawImage(
        assets.buySellBtnImg,
        this.closeButton.frame() * 32,
        0,
        32,
        32,
        CHAR_CLOSE_BTN_BOUNDS.x,
        CHAR_CLOSE_BTN_BOUNDS.y,
        32,
        32,
      )
    }

    // 8b. Advanced Character Stats Button (`questlast.dc6` in sunken socket) & Overlay (`hud-enhancements`)
    if (this.showAdvancedStatsButton) {
      drawAdvancedStatsQuestionButton(this, ctx, assets, font)
      if (this.advancedStatsOpen) {
        drawAdvancedStatsOverlay(this, ctx, font, ox, oy)
      }
    }

    // 9. Canonical 1.13c Hover Tooltips (`0x6FB6C760` Defense/Block, `0x6FB6C8F0` Attack Rating, `0x6FB6CFD4` Close)
    if (this.hoveredElement !== null) {
      drawVanillaHoverTooltip(this, ctx, font, ox, oy)
    }

    // 10. Hover Tooltips for Primary Attribute 1-Point Gain and Damage Formula Breakdown
    if (this.showStatGainTooltips && this.hoveredStat && !skipTooltip) {
      this.drawStatTooltip(ctx, font)
    }
    if (this.showDamageFormulaTooltips && this.hoveredDamageHand && !skipTooltip) {
      this.drawDamageTooltip(ctx, font)
    }
  }

  /** @internal */ advStatsCompositeCache: {
    charSheetImg: HTMLImageElement
    questLastImg: HTMLImageElement
    frames: [HTMLCanvasElement | null, HTMLCanvasElement | null]
  } | null = null

  formatVanillaHoverTooltipLines(): string[] {
    return formatVanillaHoverTooltipLines(this)
  }
}
