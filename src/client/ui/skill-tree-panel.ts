/**
 * Diablo II v1.13c In-Game Skill Tree Panel (`Spells\skltree_*_back.dc6`).
 *
 * Anchored in the Right-Half 800x600 Dock (`800BorderFrame.dc6` frames 5..9 at x=400, y=0;
 * 320x432 skill tree + vertical tab bar at x=400, y=60, hotkey `T`).
 * Uses the extracted `public/skills/bg_<cls>_<tab>.png` (256x432) and `icon_<id>.png` (48x48)
 * assets, with authentic 3-column × 6-row grid positioning (`SkillRow`, `SkillColumn`),
 * point allocation, prerequisite checks, and rich hover tooltips.
 */

import type { D2FontRenderer, D2ColorCode } from './font.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import { SKILLS_CATALOG, onSkillsCatalogHydrated } from '../../common/data/skills-catalog.ts'
import { lookupTbl, requireTbl, type TblLang } from '../i18n/lang.ts'
import {
  buildTooltipViewModel,
  type TooltipViewModel,
  type SkillCalcState,
} from '../../common/skills/skill-calc-engine.ts'
import {
  getSkillName,
  formatDamageTypeEn,
  getSkillMaxLevel,
  type FormattedTooltipLine,
} from '../../common/skills/skills-meta.ts'
import { reportMissingArt } from '../config/missing-art.ts'
import { buildSkillTooltipLines } from '../../common/skills/skill-tooltip-builder.ts'
import { PanelCloseButton } from './close-button.ts'
import type { D2rSkillIconTint } from '../../common/ui/d2r-ui-assets.ts'
import {
  getGlobalD2rUiAssetsService,
  type D2rUiAssetsService,
  type ResolvedD2rSkillPanel,
} from './d2r-ui-service.ts'
import { drawResolvedSkillIcon } from './skill-icon-renderer.ts'

export {
  getSkillName,
  formatDamageTypeEn,
  getSkillMaxLevel,
  type FormattedTooltipLine,
}

export interface SkillNodeDef {
  readonly skillId: number
  readonly tab: 0 | 1 | 2 // 0 = Fire, 1 = Lightning, 2 = Cold
  readonly row: 1 | 2 | 3 | 4 | 5 | 6
  readonly col: 1 | 2 | 3
  readonly reqLevel: number
  readonly prereqs: readonly number[]
  readonly nameEn: string
  readonly nameZh: string
  readonly descZh: string
  readonly baseMana: number
  readonly baseDmgMin: number
  readonly baseDmgMax: number
}

export const SKILL_PANEL_ORIGIN = { x: 400, y: 60, width: 320, height: 432 } as const

/**
 * Authentic D2 v1.13c (`skltree_*_back.DC6` frames 6, 10, 14) 32x32 Close Button socket X offsets
 * per class and tab `[tab0, tab1, tab2]` relative to `SKILL_PANEL_ORIGIN.x` (Y offset is always +385).
 */
export const SKILL_CLOSE_BTN_OFFSET_X: Record<CharacterClassCode, readonly [number, number, number]> = {
  ama: [171, 101, 16],
  sor: [16, 16, 171],
  nec: [16, 171, 16],
  pal: [16, 101, 16],
  bar: [171, 16, 171],
  dru: [171, 171, 171],
  ass: [101, 171, 16],
}

export const SKILL_CLOSE_BTN_BOUNDS = { x: 400 + 171, y: 60 + 385, w: 32, h: 32 } as const

/** Authentic D2Client.dll 1.13c ground truth grid offsets inside panel (ox=400, oy=60). */
export const SKILL_TREE_COL_OFFSETS_X = [15, 84, 153] as const
export const SKILL_TREE_ROW_OFFSETS_Y = [14, 82, 150, 218, 287, 355] as const

export interface SkillPanelRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface SkillPanelLayoutGeometry {
  readonly mode: '113c' | 'd2r'
  readonly panelRect: SkillPanelRect
  readonly treeBgRect: SkillPanelRect | null
  readonly tabBgRect: SkillPanelRect
  readonly tabHitRects: readonly [SkillPanelRect, SkillPanelRect, SkillPanelRect]
  readonly tabTextRects: readonly [SkillPanelRect, SkillPanelRect, SkillPanelRect]
  readonly titleRect: SkillPanelRect | null
  readonly counterRect: SkillPanelRect | null
  readonly closeRect: SkillPanelRect | null
  readonly iconSize: number
  readonly socketOffset: SkillPanelRect | null
  readonly scale: number
  readonly getNodeRect: (row: number, col: number) => SkillPanelRect
}

const RIGHT_DOCK_WIDTH = 400
const D2R_PANEL_MAX_HEIGHT = 490
const D2R_PANEL_TOP_Y = 2
const RIGHT_DOCK_X = 400

function mapSkillShadeToHdTint(shade: 0 | 1 | 3 | 4 | 5): D2rSkillIconTint {
  if (shade === 1) return 'red'
  if (shade === 3) return 'shade3'
  if (shade === 4) return 'gold'
  if (shade === 5) return 'dim'
  return 'none'
}

/**
 * Pure single-source-of-truth layout resolver shared by `draw()`, hit testing,
 * close button bounds, and tooltip placement.
 * - `hdPanel === null`: exact vanilla v1.13c vertical-tab layout (`320x432` at `x=400, y=60`).
 * - `hdPanel !== null`: authentic D2R horizontal 3-Tab layout scaled to fit `400x553` right dock.
 */
export function resolveSkillPanelLayout(
  hdPanel: ResolvedD2rSkillPanel | null,
  characterClass: CharacterClassCode | null,
  activeTab: 0 | 1 | 2,
): SkillPanelLayoutGeometry {
  if (hdPanel === null) {
    const closeRect: SkillPanelRect | null =
      characterClass === null
        ? null
        : {
            x: SKILL_PANEL_ORIGIN.x + SKILL_CLOSE_BTN_OFFSET_X[characterClass][activeTab],
            y: SKILL_PANEL_ORIGIN.y + 385,
            w: 32,
            h: 32,
          }
    const tabHitRects: [SkillPanelRect, SkillPanelRect, SkillPanelRect] = [
      { x: SKILL_PANEL_ORIGIN.x + 230, y: 60 + 95, w: 90, h: 100 },
      { x: SKILL_PANEL_ORIGIN.x + 230, y: 60 + 195, w: 90, h: 100 },
      { x: SKILL_PANEL_ORIGIN.x + 230, y: 60 + 295, w: 90, h: 137 },
    ]
    return {
      mode: '113c',
      panelRect: { x: SKILL_PANEL_ORIGIN.x, y: SKILL_PANEL_ORIGIN.y, w: SKILL_PANEL_ORIGIN.width, h: SKILL_PANEL_ORIGIN.height },
      treeBgRect: null,
      tabBgRect: { x: SKILL_PANEL_ORIGIN.x, y: SKILL_PANEL_ORIGIN.y, w: 256, h: 432 },
      tabHitRects,
      tabTextRects: tabHitRects,
      titleRect: null,
      counterRect: null,
      closeRect,
      iconSize: 48,
      socketOffset: null,
      scale: 1,
      getNodeRect: (row: number, col: number): SkillPanelRect => {
        const colIdx = Math.max(0, Math.min(2, col - 1))
        const rowIdx = Math.max(0, Math.min(5, row - 1))
        return {
          x: SKILL_PANEL_ORIGIN.x + (SKILL_TREE_COL_OFFSETS_X[colIdx] ?? (15 + colIdx * 69)),
          y: SKILL_PANEL_ORIGIN.y + (SKILL_TREE_ROW_OFFSETS_Y[rowIdx] ?? (14 + rowIdx * 68)),
          w: 48,
          h: 48,
        }
      },
    }
  }

  const l = hdPanel.layout
  // Fit strictly inside 400x490 at y=2 (bottom <= 492, matching vanilla skill panel bottom)
  // so the bottom `Skill Choices Remaining` counter never collides with the mana orb crest.
  const scale = Math.min(RIGHT_DOCK_WIDTH / l.canvasW, D2R_PANEL_MAX_HEIGHT / l.canvasH)
  const panelW = Math.round(l.canvasW * scale)
  const panelH = Math.round(l.canvasH * scale)
  const panelX = RIGHT_DOCK_X + Math.round((RIGHT_DOCK_WIDTH - panelW) / 2)
  const panelY = D2R_PANEL_TOP_Y
  const mapRect = (r: SkillPanelRect): SkillPanelRect => ({
    x: panelX + r.x * scale,
    y: panelY + r.y * scale,
    w: r.w * scale,
    h: r.h * scale,
  })
  const iconSize = l.iconSize * scale
  return {
    mode: 'd2r',
    panelRect: { x: panelX, y: panelY, w: panelW, h: panelH },
    treeBgRect: mapRect(l.treeBgRect),
    tabBgRect: mapRect(l.tabBgRect),
    tabHitRects: [mapRect(l.tabRects[0]), mapRect(l.tabRects[1]), mapRect(l.tabRects[2])],
    tabTextRects: [mapRect(l.tabTextRects[0]), mapRect(l.tabTextRects[1]), mapRect(l.tabTextRects[2])],
    titleRect: mapRect(l.titleRect),
    counterRect: mapRect(l.counterRect),
    closeRect: mapRect(l.cancelRect),
    iconSize,
    socketOffset: {
      x: l.socketRect.x * scale,
      y: l.socketRect.y * scale,
      w: l.socketRect.w * scale,
      h: l.socketRect.h * scale,
    },
    scale,
    getNodeRect: (row: number, col: number): SkillPanelRect => {
      const colIdx = Math.max(0, Math.min(2, col - 1))
      const rowIdx = Math.max(0, Math.min(5, row - 1))
      return {
        x: panelX + l.skillCols[colIdx]! * scale,
        y: panelY + l.skillRows[rowIdx]! * scale,
        w: iconSize,
        h: iconSize,
      }
    },
  }
}

/**
 * Expansion `expansionstring.tbl` CHI entries for Druid & Assassin skill tree tabs (`StrSklTree26`..`StrSklTree34`),
 * corresponding to `ModStre8w`..`ModStre9b` in `canonical-tbl-strings.ts`.
 */
const EXPANSION_SKILL_TREE_CHI_TBL: Readonly<Record<string, string>> = {
  StrSklTree26: '召喚',
  StrSklTree27: '變形',
  StrSklTree28: '技能',
  StrSklTree29: '元素',
  StrSklTree30: '陷阱',
  StrSklTree31: '影子',
  StrSklTree32: '訓練',
  StrSklTree33: '武學',
  StrSklTree34: '藝術',
}

export function resolveSkillTreeTbl(key: string, lang: TblLang): string {
  if (!key) return ''
  const v = lookupTbl(key, lang)
  if (v !== undefined) return v
  if (lang === 'CHI' && key in EXPANSION_SKILL_TREE_CHI_TBL) {
    return EXPANSION_SKILL_TREE_CHI_TBL[key]!
  }
  return requireTbl(key, lang)
}

export interface SkillTreeTabInfo {
  readonly tab: 0 | 1 | 2
  readonly titleKey: string
  readonly subKey: string
  readonly titleZh: string
  readonly subZh: string
  readonly titleEn: string
  readonly subEn: string
  readonly y: number
}

function makeSkillTab(tab: 0 | 1 | 2, titleKey: string, subKey: string, y: number): SkillTreeTabInfo {
  return {
    tab,
    titleKey,
    subKey,
    get titleEn() { return resolveSkillTreeTbl(titleKey, 'ENG') },
    get subEn() { return subKey ? resolveSkillTreeTbl(subKey, 'ENG') : '' },
    get titleZh() { return resolveSkillTreeTbl(titleKey, 'CHI') },
    get subZh() { return subKey ? resolveSkillTreeTbl(subKey, 'CHI') : '' },
    y,
  }
}

export const CLASS_VERTICAL_TABS: Record<CharacterClassCode, readonly SkillTreeTabInfo[]> = {
  ama: [
    makeSkillTab(2, 'StrSklTree6', 'StrSklTree7', 95),
    makeSkillTab(1, 'StrSklTree8', 'StrSklTree9', 195),
    makeSkillTab(0, 'StrSklTree10', 'StrSklTree11', 295),
  ],
  sor: [
    makeSkillTab(2, 'StrSklTree23', 'StrSklTree5', 95),
    makeSkillTab(1, 'StrSklTree24', 'StrSklTree5', 195),
    makeSkillTab(0, 'StrSklTree25', 'StrSklTree5', 295),
  ],
  nec: [
    makeSkillTab(2, 'StrSklTree16', 'StrSklTree5', 95),
    makeSkillTab(1, 'StrSklTree17', 'StrSklTree18', 195),
    makeSkillTab(0, 'StrSklTree19', '', 295),
  ],
  pal: [
    makeSkillTab(2, 'StrSklTree12', 'StrSklTree13', 95),
    makeSkillTab(1, 'StrSklTree14', 'StrSklTree13', 195),
    makeSkillTab(0, 'StrSklTree15', 'StrSklTree4', 295),
  ],
  bar: [
    makeSkillTab(2, 'StrSklTree20', '', 95),
    makeSkillTab(1, 'StrSklTree21', 'StrSklTree22', 195),
    makeSkillTab(0, 'StrSklTree21', 'StrSklTree4', 295),
  ],
  dru: [
    makeSkillTab(2, 'StrSklTree29', 'StrSklTree4', 95),
    makeSkillTab(1, 'StrSklTree27', 'StrSklTree28', 195),
    makeSkillTab(0, 'StrSklTree26', 'StrSklTree4', 295),
  ],
  ass: [
    makeSkillTab(2, 'StrSklTree33', 'StrSklTree34', 95),
    makeSkillTab(1, 'StrSklTree31', 'StrSklTree32', 195),
    makeSkillTab(0, 'StrSklTree30', '', 295),
  ],
}

const classSkillTreesBacking: Record<CharacterClassCode, SkillNodeDef[]> = { ama: [], sor: [], nec: [], pal: [], bar: [], dru: [], ass: [] }
function refreshClassSkillTrees(): void {
  for (const list of Object.values(classSkillTreesBacking)) list.length = 0
  for (const s of SKILLS_CATALOG) {
    const list = classSkillTreesBacking[s.classCode]
    if (!list) continue
    list.push({
      skillId: s.id, tab: s.tabIndex as 0 | 1 | 2, row: s.row as 1 | 2 | 3 | 4 | 5 | 6, col: s.col as 1 | 2 | 3,
      reqLevel: s.reqlevel, prereqs: s.reqskills, nameEn: s.name, nameZh: s.nameZh,
      descZh: s.shortDescZh || s.longDescZh || '', baseMana: s.mana, baseDmgMin: s.minDam, baseDmgMax: s.maxDam,
    })
  }
}
refreshClassSkillTrees()
onSkillsCatalogHydrated(refreshClassSkillTrees)

export const CLASS_SKILL_TREES: Record<CharacterClassCode, readonly SkillNodeDef[]> = classSkillTreesBacking

export interface SkillSocketLabel {
  readonly text: string
  readonly font: 'font6' | 'font8' | 'font16' | 'fontformal10'
  readonly color: D2ColorCode
  /** `D2Client.dll 0x6FB28A48`: `sub ebx, 4` horizontal shift when `totalLevel > 9`. */
  readonly xShift?: number
}

/**
 * Formats the skill level stone socket label (`D2Client.dll 0x6FB289DD..0x6FB28A8C`):
 * - Returns `null` only when `hard === 0 && total === 0` (0-hard-point staffmod bonuses ARE shown).
 * - Color from `D2Common.#11146`: `bonus > 0` -> `'blue'` (3), `bonus < 0` -> `'red'` (1), `0` -> `'white'` (0).
 * - Font in vanilla 1.13c: `total > 9` -> `'fontformal10'` (font 4, `xShift = -4`), else `'font16'` (font 1, `xShift = 0`).
 * - When `showBasePlusBonus === true` (plugin mode): `hard+bonus` in `'font6'`.
 */
export function formatSkillSocketLabel(
  hard: number,
  bonus: number,
  showBasePlusBonus = false,
): SkillSocketLabel | null {
  const total = hard + bonus
  if (hard === 0 && total === 0) return null
  const color: D2ColorCode = bonus > 0 ? 'blue' : bonus < 0 ? 'red' : 'white'
  if (showBasePlusBonus) {
    return {
      text: `${hard}${bonus >= 0 ? `+${bonus}` : String(bonus)}`,
      font: 'font6',
      color,
    }
  }
  if (total > 9) {
    return { text: String(total), font: 'fontformal10', color, xShift: -4 }
  }
  return { text: String(total), font: 'font16', color, xShift: 0 }
}

/**
 * Authentic Diablo II v1.13c `data\global\palette\ACT1\pal.pl2` `textShifts[5]` (`nColor = 5`,
 * dark-gray `RGB(105, 105, 105)` palette remap table used by `D2Client.dll` `0x6FB28820`
 * `SKILLTREE_DrawSkillIcon` -> `D2Gdi.dll` `0x6F876580`).
 *
 * Encodes all 254 non-zero `ACT1/pal.pl2` palette entries (`indices 1..254`, 6 bytes each:
 * `[r, g, b, dr, dg, db]`) so baked skill icons (`public/skills/icon_<id>.png`) remap pixel-for-pixel
 * identically to 1.13c `gpPalette->textShifts[5]`.
 */
const ACT1_PL2_TEXT_SHIFT_1_B64 =
  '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'

const ACT1_PL2_TEXT_SHIFT_3_B64 =
  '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'

const ACT1_PL2_TEXT_SHIFT_4_B64 =
  'JAAAHBQQHBgIFBQQLCQQJBwQPDQYMCggXAAATDwwSEAgODAoVEgoRDQokAAAdGQ8jEgQdGQ8vAAAjHxQ0IQgrJxk9MRswKCAjHxQdGQ8rJxkjHxQDAwICAgEFBAQDAwIHBwcFBQQKCQcHBwULCwsJBwQPDgwMCggODg4KCQcSEhIODAoWFBIRDQoZFg0VEgoWFhYRDQodGQ8YEw8ZGRkVEgofHRwZFg0hISEZFg0nJiUfGRQxMTElIBk9PT0wKCACAQECAQEEAQADAwIGAgEFBAQGBAIFBAQHBQQFBQQJAwEHBQQIBgMHBQQIBgUHBQQLBAIJBwQJBwQHBQQKCAMHBwUOAgEKCQcMBwQJCAYMCgUJCAYQBQMMCggOCgQKCQcSAwEODAoOCgcKCQcTCAMODAoRCwUMCwkQCwgMCggWBAIRDQoSDQgODAoRDQoMCwkVCgcRDQoXBwUTDwwXCQITDwwVDgYRDQoVDgkRDQobBgQWEQ4aCwQVEgoXEQkTDwwcCQYWEQ4aDwkVEgofCwMZFg0ZEwsVEgocEgIWEQ4gCgYZFg0dFAoYEw8iDAkdGQ8bFBAWEQ4jDQMdGQ8cCBoWEQ4eFhEZFg0jEBAdGQ8hFwwZFg0nDQkfGRQpCgYfGRQpEgUfGRQjGRAdGQ8jHA4dGQ8jGhQdGQ8sEQ0jHxQtEwgjHxQmHBYdGQ8oHhAfGRQvGAcjHxQnIRIfGRQxFRUlIBkyGwglIBkrHxYjHxQsIhIjHxQyHxUlIBk4HAgrJxkuJxUjHxQ/CwAwKCAwIxwlIBkzJhQrJxk5IQwrJxk4HBwrJxk0Jh4rJxk+Ig8wKCA7KA4rJxk2LhkrJxk4KSErJxk8LREwKCA9MBMwKCA8LCMwKCA/NRcwKCA/LCwwKCABCQQAAAAFCQYDAwIIDwYHBQQGEgMFBAQAEQwAAAAGGQIFBAQJFwkHBQQOFwkKCQcCGxECAQEKHwUHBwUQHQ0MCggWHgwRDQoNJwcKCQccIQ4WEQ4SKA0ODAoWJBMRDQoRLwoMCwkhJhIZFg0YLhMTDwwGPwAFBAQdNxcYEw8jNB8dGQ8oPyIfGRQDAwoCAgEGBhIFBAQAABYAAAAOBREKCQcECRoDAwIKDxkHBwUKCh4HBwUTBCAODAoOEyEKCQcMDCUJCAYSGCMODAoOFygKCQcUFCsRDQoTGysODAoVHi8RDQoJGDYHBQQZHjQVEgoZJDgVEgogKDcZFg0pCD8fGRQhITwZFg0oKD8fGRQkLj8dGQ8WIyQRDQoaKCkVEgohMDEZFg0mNDUdGQ8qMz8jHxQzPT0rJxkwKCAlIBkxMColIBk4MSUrJxk/Oh0wKCAxPywlIBk/OSkwKCA/PzEwKCABAQEAAAACAgICAQEDAwMCAgEEBAQDAwIFBQUDAwIGBgYFBAQJBwYHBQQICAgHBQQJCQkHBQQKCgoHBwUMCggJCAYMDAwJCAYODAoKCQcNDQ0KCQcNDg8KCQcRDg0MCwkPDw8MCggTDwwODAoQEBAMCggREA8MCwkREREMCwkUEg8RDQoWEQ4RDQoTExMODAoYEw8TDwwNFhcKCQcUFBQRDQoVFRURDQoXFxcTDwwaFxQVEgoYGBgTDwwRHB0MCwkfGRQZFg0aGhoVEgobGxsWEQ4eGxgZFg0cHBwWEQ4dHR0YEw8fHx8ZFg0lIBkdGQ8kIR0dGQ8rIhwjHxQkJCQdGQ8nJSEfGRQgJS4ZFg0oKCgfGRQsKyYjHxQrKysjHxQuLi4jHxQzMzMrJxk2NjYrJxkzMz8rJxk5OTkrJxk/ACAwKCAEBQIDAwIFBwIDAwIFCAIDAwIGCQMFBAQICwMHBQQIDQYHBQQMDgcJCAYACBEAAAAGABoFBAQCAgECAQEFBQQDAwIGBgUFBAQHBwUFBQQHCAQFBQQJCAYHBQQJCgUHBQQKCggHBwULCgkJBwQICwwHBQQMCwkJCAYNDAoKCQcODQsKCQcMDxAJCAYQDw0MCggSEQ4ODAoUExERDQoXFhMTDwwYFxUTDwwaGRYVEgo'

const ACT1_PL2_TEXT_SHIFT_5_B64 =
  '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'

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = new Uint8Array(128)
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i
}

function buildAct1Pl2TextShiftMap(b64: string): ReadonlyMap<number, number> {
  let pad = 0
  if (b64.endsWith('==')) pad = 2
  else if (b64.endsWith('=')) pad = 1
  const outLen = ((b64.length * 3) >> 2) - pad
  const bytes = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < b64.length; i += 4) {
    const triple =
      ((B64_LOOKUP[b64.charCodeAt(i)] ?? 0) << 18) |
      ((B64_LOOKUP[b64.charCodeAt(i + 1)] ?? 0) << 12) |
      ((B64_LOOKUP[b64.charCodeAt(i + 2)] ?? 0) << 6) |
      (B64_LOOKUP[b64.charCodeAt(i + 3)] ?? 0)
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 16) & 0xff
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 8) & 0xff
    if (outIdx < outLen) bytes[outIdx++] = triple & 0xff
  }
  const map = new Map<number, number>()
  for (let i = 0; i + 5 < bytes.length; i += 6) {
    const src = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    const dst = (bytes[i + 3]! << 16) | (bytes[i + 4]! << 8) | bytes[i + 5]!
    map.set(src, dst)
  }
  return map
}

const ACT1_PL2_TEXT_SHIFT_1_MAP: ReadonlyMap<number, number> = buildAct1Pl2TextShiftMap(ACT1_PL2_TEXT_SHIFT_1_B64)
const ACT1_PL2_TEXT_SHIFT_3_MAP: ReadonlyMap<number, number> = buildAct1Pl2TextShiftMap(ACT1_PL2_TEXT_SHIFT_3_B64)
const ACT1_PL2_TEXT_SHIFT_4_MAP: ReadonlyMap<number, number> = buildAct1Pl2TextShiftMap(ACT1_PL2_TEXT_SHIFT_4_B64)
const ACT1_PL2_TEXT_SHIFT_5_MAP: ReadonlyMap<number, number> = buildAct1Pl2TextShiftMap(ACT1_PL2_TEXT_SHIFT_5_B64)

/** `ACT1/pal.pl2` `textRgb` anchor RGB for palette shifts 1 (red), 3 (blue), 4 (gold), 5 (dark gray). */
const ACT1_PL2_TEXT_SHIFT_ANCHORS: Readonly<Record<1 | 3 | 4 | 5, readonly [number, number, number]>> = {
  1: [255, 77, 77],
  3: [105, 105, 255],
  4: [199, 179, 119],
  5: [105, 105, 105],
}

/**
 * Remaps an RGB pixel through 1.13c `ACT1/pal.pl2` `textShifts[shade]` (`D2Gdi.dll 0x6F876580..0x6F87658F`).
 * Falls back to `textRgb[shade]` luminance scaling for non-palette synthetic colors.
 */
export function remapSkillIconPixelToTextShift(
  shade: 1 | 3 | 4 | 5,
  r: number,
  g: number,
  b: number,
): readonly [number, number, number] {
  const table =
    shade === 1
      ? ACT1_PL2_TEXT_SHIFT_1_MAP
      : shade === 3
        ? ACT1_PL2_TEXT_SHIFT_3_MAP
        : shade === 4
          ? ACT1_PL2_TEXT_SHIFT_4_MAP
          : ACT1_PL2_TEXT_SHIFT_5_MAP
  const key = ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)
  const mapped = table.get(key)
  if (mapped !== undefined) {
    return [(mapped >> 16) & 0xff, (mapped >> 8) & 0xff, mapped & 0xff]
  }
  const [ar, ag, ab] = ACT1_PL2_TEXT_SHIFT_ANCHORS[shade]
  const maxC = Math.max(r & 0xff, g & 0xff, b & 0xff)
  return [
    Math.round((maxC * ar) / 255),
    Math.round((maxC * ag) / 255),
    Math.round((maxC * ab) / 255),
  ]
}

export function remapSkillIconPixelToTextShift5(
  r: number,
  g: number,
  b: number,
): readonly [number, number, number] {
  return remapSkillIconPixelToTextShift(5, r, g, b)
}

export class SkillTreePanel {
  static formatSkillSocketLabel = formatSkillSocketLabel
  visible = false
  /**
   * Close `X` in the active class/tab socket with 1.13c button semantics: mouse-down
   * latches the depressed `buysellbtn.dc6` cell 11, the tree closes on mouse-up landing
   * back on the button (rect follows the per-class/per-tab socket position).
   */
  readonly closeButton = new PanelCloseButton(() => this.getCloseButtonBounds())
  lang: TblLang = 'CHI'
  showBasePlusBonusSkills = false
  /** Active skill tab: 2 = Cold (Top), 1 = Lightning (Middle), 0 = Fire (Bottom) for Sorceress. */
  activeTab: 0 | 1 | 2 = 2
  /** `D2Client.dll 0x6FB288A3`: skill node currently held down (`btnState == 1`). */
  pressedSkillId: number | null = null
  /** Optional pressed-frame (`iconCel + 1`) overrides keyed by skillId. */
  pressedSkillIcons = new Map<number, HTMLImageElement>()
  /** `D2Client.dll 0x6FB28CBA`: `STATE_UNINTERRUPTABLE` (0x36 = 54) turns remaining-points counter red. */
  uninterruptableState = false
  /** `D2Client.dll 0x6FB28CC6`: pending-allocation lock `[0x6FBCBFB8]` turns remaining-points counter red. */
  pendingAllocationLock = false
  private readonly shadedSkillIcons = new Map<string, { source: HTMLImageElement; canvas: HTMLCanvasElement }>()
  /** Server stat 5 (`newskills`). */
  unspentSkillPoints = 0
  /**
   * Generic `+all skills` soft points used only by the offline skill calculator state.
   * Online, per-skill bonuses come from the server (`0x21` UpdateSkill bonus byte) via `bonusLevels`.
   */
  bonusAllSkills = 0
  /** `null` until the server assigns the character class (no implicit Sorceress default). */
  characterClass: CharacterClassCode | null = null
  /** Server character level (stat 12); 0 = not yet received. */
  characterLevel = 0
  /** Active game difficulty (`0 = Normal, 1 = Nightmare, 2 = Hell`), synced from `model.world.difficulty`. */
  difficulty: 0 | 1 | 2 = 0
  /** Non-passive elemental skill damage % (`stats 329..332, 357`) for skill-tree tooltip scaling. */
  equipElemMasteryPct: Partial<Record<'fire' | 'ltng' | 'cold' | 'pois' | 'mag', number>> = {}
  /** Active Concentration aura `%ED` (when state 42 is active) for `#112 Blessed Hammer` tree tooltips. */
  activeConcentrationEdPct = 0
  /** Hard (base) skill levels, rebuilt from the server skill list on every sync. */
  readonly hardPoints = new Map<number, number>()
  /** Per-skill bonus levels reported by the server (`0x21` bonus byte: +all/+class/+tab/+single). */
  readonly bonusLevels = new Map<number, number>()
  hoveredSkill: SkillNodeDef | null = null
  /** Optional explicit D2R UI service override (defaults to `getGlobalD2rUiAssetsService()`). */
  d2rUiService: D2rUiAssetsService | null | undefined = undefined
  private hoveredCloseBtn = false

  private tabBgs = new Map<number, HTMLImageElement>()
  private skillIcons = new Map<number, HTMLImageElement>()
  private dimmedSkillIcons = new Map<number, { source: HTMLImageElement; canvas: HTMLCanvasElement }>()
  private tabBgClass: CharacterClassCode | null = null

  constructor(initialClass?: CharacterClassCode) {
    if (initialClass) {
      this.setClass(initialClass)
    }
  }

  /** Register or override a skill icon image (used by runtime preloader and unit tests). */
  setSkillIcon(skillId: number, icon: HTMLImageElement): void {
    this.skillIcons.set(skillId, icon)
    this.dimmedSkillIcons.delete(skillId)
  }

  /** Underlying skill icon cache map (`skillId -> HTMLImageElement`), shared with `SkillHotkeysHud`. */
  getSkillIconsMap(): Map<number, HTMLImageElement> {
    return this.skillIcons
  }

  hasSkillIcon(skillId: number): boolean {
    return this.skillIcons.has(skillId)
  }

  getSkillIcon(skillId: number): HTMLImageElement | undefined {
    return this.skillIcons.get(skillId)
  }

  hasTabBackground(tab: 0 | 1 | 2): boolean {
    return this.tabBgs.has(tab) && this.tabBgClass === this.characterClass
  }

  /**
   * Authentic D2 v1.13c skill icon button/shade state (`D2Client.dll 0x6FB28AA0` / `0x6FB28C50` -> `0x6FB28820`):
   * - `unspentSkillPoints <= 0`: `totalLevel > 0` -> `btnState = pressed ? 1 : 0, shade = 0`; else `btnState = -1, shade = 5`.
   * - `unspentSkillPoints > 0`: `canAllocate(skillId)` -> `btnState = pressed ? 1 : 0, shade = 0`; else `btnState = -1, shade = 5`
   *   (even when `hard > 0`, e.g. maxed at 20 or `reqlevel + cur > charLevel`).
   * - Then `0x6FB28820`: hover -> `shade = 3`; `!inGame` -> `shade = 1`; `hard === 0 && bonus !== 0 && btnState !== -1` -> `shade = 3`.
   */
  resolveSkillIconState113c(skillId: number): { readonly btnState: -1 | 0 | 1; readonly shade: 0 | 1 | 3 | 5 } {
    const hard = this.getHardPoints(skillId)
    const eff = this.getEffectiveLevel(skillId)
    const bonus = eff - hard
    const node = this.getSkillTree().find(n => n.skillId === skillId)
    const isPressed = this.pressedSkillId === skillId
    let btnState: -1 | 0 | 1 = -1
    let shade: 0 | 1 | 3 | 5 = 5
    if (this.unspentSkillPoints <= 0) {
      if (eff > 0) {
        btnState = isPressed ? 1 : 0
        shade = 0
      }
    } else if (this.canAllocate(skillId)) {
      btnState = isPressed ? 1 : 0
      shade = 0
    }
    if (this.hoveredSkill?.skillId === skillId) {
      shade = 3
    }
    if ((node as { inGame?: boolean } | undefined)?.inGame === false) {
      shade = 1
    }
    if (hard === 0 && bonus !== 0 && btnState !== -1) {
      shade = 3
    }
    return { btnState, shade }
  }

  /**
   * Whether the skill icon is dimmed (`D2Client.dll 0x6FB28AA0` / `0x6FB28C50`).
   */
  isSkillDimmed(skillId: number): boolean {
    if (this.unspentSkillPoints <= 0) {
      return this.getEffectiveLevel(skillId) <= 0
    }
    return !this.canAllocate(skillId)
  }

  private getShadedSkillIcon(
    skillId: number,
    icon: HTMLImageElement,
    shade: 1 | 3 | 4 | 5,
  ): HTMLCanvasElement | HTMLImageElement {
    if (shade === 5) return this.getDimmedSkillIcon(skillId, icon)
    const cacheKey = `${skillId}:${shade}`
    const cached = this.shadedSkillIcons.get(cacheKey)
    if (cached && cached.source === icon) return cached.canvas
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return icon
    const canvas = document.createElement('canvas')
    if (!canvas || typeof canvas.getContext !== 'function') return icon
    const w = icon.naturalWidth || icon.width || 48
    const h = icon.naturalHeight || icon.height || 48
    canvas.width = w
    canvas.height = h
    const octx = canvas.getContext('2d', { willReadFrequently: true })
    if (!octx) return icon
    octx.imageSmoothingEnabled = false
    octx.globalAlpha = 1.0
    octx.drawImage(icon, 0, 0, w, h)
    if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
      try {
        const imgData = octx.getImageData(0, 0, w, h)
        const d = imgData.data
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3]! === 0) continue
          const [dr, dg, db] = remapSkillIconPixelToTextShift(shade, d[i]!, d[i + 1]!, d[i + 2]!)
          d[i] = dr
          d[i + 1] = dg
          d[i + 2] = db
          d[i + 3] = 255
        }
        octx.putImageData(imgData, 0, 0)
        this.shadedSkillIcons.set(cacheKey, { source: icon, canvas })
        return canvas
      } catch {
        // Fall through when tainted
      }
    }
    const [ar, ag, ab] = ACT1_PL2_TEXT_SHIFT_ANCHORS[shade]
    octx.globalCompositeOperation = 'source-atop'
    octx.fillStyle = `rgb(${ar}, ${ag}, ${ab})`
    octx.fillRect(0, 0, w, h)
    octx.globalCompositeOperation = 'source-over'
    this.shadedSkillIcons.set(cacheKey, { source: icon, canvas })
    return canvas
  }

  private getDimmedSkillIcon(
    skillId: number,
    icon: HTMLImageElement,
  ): HTMLCanvasElement | HTMLImageElement {
    const cached = this.dimmedSkillIcons.get(skillId)
    if (cached && cached.source === icon) {
      return cached.canvas
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return icon
    }
    const canvas = document.createElement('canvas')
    if (!canvas || typeof canvas.getContext !== 'function') {
      return icon
    }
    const w = icon.naturalWidth || icon.width || 48
    const h = icon.naturalHeight || icon.height || 48
    canvas.width = w
    canvas.height = h
    const octx = canvas.getContext('2d', { willReadFrequently: true })
    if (!octx) {
      return icon
    }
    octx.imageSmoothingEnabled = false
    octx.globalAlpha = 1.0
    octx.drawImage(icon, 0, 0, w, h)

    if (typeof octx.getImageData === 'function' && typeof octx.putImageData === 'function') {
      try {
        const imgData = octx.getImageData(0, 0, w, h)
        const d = imgData.data
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3]!
          if (a === 0) continue
          const [dr, dg, db] = remapSkillIconPixelToTextShift5(d[i]!, d[i + 1]!, d[i + 2]!)
          d[i] = dr
          d[i + 1] = dg
          d[i + 2] = db
          d[i + 3] = 255
        }
        octx.putImageData(imgData, 0, 0)
        this.dimmedSkillIcons.set(skillId, { source: icon, canvas })
        return canvas
      } catch {
        // Fall through to opaque dark-gray fallback when canvas is tainted or mock lacks pixel data
      }
    }

    octx.globalCompositeOperation = 'source-atop'
    octx.fillStyle = '#696969'
    octx.fillRect(0, 0, w, h)
    octx.globalCompositeOperation = 'source-over'
    this.dimmedSkillIcons.set(skillId, { source: icon, canvas })
    return canvas
  }

  formatSkillTooltipLines(skillId: number): FormattedTooltipLine[] {
    const vm = this.getTooltipViewModel(skillId)
    if (!vm) return []
    const canAllocate = this.resolveSkillIconState113c(skillId).btnState !== -1
    const hasAnyHardSkillPoints = Array.from(this.hardPoints.values()).some((v) => v > 0)
    return SkillTreePanel.formatSkillTooltipLines(
      vm,
      this.lang,
      this.showBasePlusBonusSkills,
      { canAllocate, hasAnyHardSkillPoints, difficulty: this.difficulty },
    )
  }

  getSkillTree(): readonly SkillNodeDef[] {
    if (this.characterClass === null) return []
    const tree = CLASS_SKILL_TREES[this.characterClass]
    if (!tree) throw new Error(`SkillTreePanel: no skill tree for class '${this.characterClass}'`)
    return tree
  }

  getVerticalTabs(): readonly SkillTreeTabInfo[] {
    if (this.characterClass === null) return []
    const tabs = CLASS_VERTICAL_TABS[this.characterClass]
    if (!tabs) throw new Error(`SkillTreePanel: no tab layout for class '${this.characterClass}'`)
    return tabs
  }

  preloadAssets(): void {
    if (typeof Image === 'undefined') return
    if (this.characterClass === null) return
    for (const tab of [0, 1, 2]) {
      if (!this.tabBgs.has(tab) || this.tabBgClass !== this.characterClass) {
        const bg = new Image()
        bg.src = `/skills/bg_${this.characterClass}_${tab}.png`
        this.tabBgs.set(tab, bg)
      }
    }
    this.tabBgClass = this.characterClass
    for (const node of this.getSkillTree()) {
      if (!this.skillIcons.has(node.skillId)) {
        const icon = new Image()
        icon.src = `/skills/icon_${node.skillId}.png`
        this.skillIcons.set(node.skillId, icon)
      }
      if (!this.pressedSkillIcons.has(node.skillId)) {
        const pressed = new Image()
        pressed.src = `/skills/icon_${node.skillId}_active.png`
        this.pressedSkillIcons.set(node.skillId, pressed)
      }
    }
  }

  setClass(classCode: CharacterClassCode): void {
    this.characterClass = classCode
    const vTabs = this.getVerticalTabs()
    this.activeTab = vTabs[0]?.tab ?? 0
    this.preloadAssets()
  }

  loadProfile(
    classCode: CharacterClassCode,
    hardPoints: Map<number, number>,
    unspent: number,
    activeTab?: 0 | 1 | 2,
  ): void {
    this.characterClass = classCode
    this.hardPoints.clear()
    for (const [id, pts] of hardPoints.entries()) {
      this.hardPoints.set(id, pts)
    }
    this.unspentSkillPoints = unspent
    const vTabs = this.getVerticalTabs()
    this.activeTab = activeTab !== undefined ? activeTab : (vTabs[0]?.tab ?? 0)
    this.preloadAssets()
  }

  getHardPoints(skillId: number): number {
    return this.hardPoints.get(skillId) ?? 0
  }

  /** Server-reported bonus levels for `skillId` (0 when none). */
  getBonusLevels(skillId: number): number {
    return this.bonusLevels.get(skillId) ?? 0
  }

  getEffectiveLevel(skillId: number): number {
    const hard = this.getHardPoints(skillId)
    const specific = this.getBonusLevels(skillId)
    // D2Common.#10306: "+to all skills" applies only when the skill is in pSkillList (hard > 0 or staffmod/oskill grant).
    if (hard <= 0 && specific === 0) return 0
    return hard + specific + this.bonusAllSkills
  }

  /**
   * Formats the skill tree level socket label (`D2Client.dll 0x6FB289DD..0x6FB28A8C`).
   */
  formatSkillSocketLabel(skillId: number): string {
    const hard = this.getHardPoints(skillId)
    const eff = this.getEffectiveLevel(skillId)
    const label = formatSkillSocketLabel(hard, eff - hard, this.showBasePlusBonusSkills)
    return label ? label.text : ''
  }

  /** Skill calculator state; `null` while the class is not yet known. */
  getSkillCalcState(): SkillCalcState | null {
    if (this.characterClass === null) return null
    const hardPoints: Record<number, number> = {}
    for (const [id, pts] of this.hardPoints.entries()) {
      if (pts > 0) hardPoints[id] = pts
    }
    const specificSoftPoints: Record<number, number> = {}
    for (const [id, bonus] of this.bonusLevels.entries()) {
      // Equipment "+X to skill" grants apply at 0 hard points too (issue #848):
      // gating them on hardPoints hid the starting staff's +1 Firebolt from
      // skill tooltips as "0+0".
      if (bonus > 0) specificSoftPoints[id] = bonus
    }
    const hasEquipMastery = Object.values(this.equipElemMasteryPct).some((v) => typeof v === 'number' && v !== 0)
    return {
      classCode: this.characterClass,
      hardPoints,
      tabSoftPoints: { 0: 0, 1: 0, 2: 0 },
      allSkillsSoftPoints: this.bonusAllSkills,
      specificSoftPoints,
      ...(hasEquipMastery ? { equipElemMasteryPct: this.equipElemMasteryPct } : {}),
      ...(this.activeConcentrationEdPct > 0 ? { activeConcentrationEdPct: this.activeConcentrationEdPct } : {}),
    }
  }

  getTooltipViewModel(skillId: number): TooltipViewModel | null {
    const state = this.getSkillCalcState()
    if (!state) return null
    return buildTooltipViewModel(state, skillId, this.characterLevel, this.difficulty)
  }

  /**
   * Maximum number of hard points that can be added to `skillId` right now without
   * exceeding unspent skill points, `Skills.txt maxlvl` (20), or `reqlevel + cur` vs `charLevel`.
   */
  getMaxAllocatableCount(
    skillId: number,
    charLevel: number = this.characterLevel,
    maxlvlOverride?: number,
  ): number {
    if (this.unspentSkillPoints <= 0) return 0
    const node = this.getSkillTree().find(n => n.skillId === skillId)
    if (!node) return 0
    if (!node.prereqs.every(p => this.getHardPoints(p) > 0)) return 0
    const cur = this.getHardPoints(skillId)
    const maxLvl = getSkillMaxLevel(skillId, maxlvlOverride)
    if (cur >= maxLvl) return 0
    const levelCap = Math.floor(charLevel) - (node.reqLevel + cur) + 1
    if (levelCap <= 0) return 0
    // D2Client.dll 0x6FB28E06..0x6FB28E1F: Skills.txt skpoints cost (all v1.13c rows are empty/1; allow override).
    const costPerPoint = Math.max(1, (node as { skpointsCost?: number }).skpointsCost ?? 1)
    const affordable = Math.floor(this.unspentSkillPoints / costPerPoint)
    return Math.max(0, Math.min(affordable, maxLvl - cur, levelCap))
  }

  /**
   * Whether the 1.13c client would send `AddSkillPoint (0x3B)` for `skillId`: unspent points, class tree
   * membership, `Skills.txt reqlevel` (+1 per hard point) against the real character level, and prerequisites.
   */
  canAllocate(skillId: number, charLevel: number = this.characterLevel, maxlvlOverride?: number): boolean {
    return this.getMaxAllocatableCount(skillId, charLevel, maxlvlOverride) > 0
  }

  static nodeScreenPos(node: SkillNodeDef): { x: number; y: number; w: number; h: number } {
    const colIdx = Math.max(0, Math.min(2, node.col - 1))
    const rowIdx = Math.max(0, Math.min(5, node.row - 1))
    const x = SKILL_PANEL_ORIGIN.x + (SKILL_TREE_COL_OFFSETS_X[colIdx] ?? (15 + colIdx * 69))
    const y = SKILL_PANEL_ORIGIN.y + (SKILL_TREE_ROW_OFFSETS_Y[rowIdx] ?? (14 + rowIdx * 68))
    return { x, y, w: 48, h: 48 }
  }

  private getEffectiveD2rService(): D2rUiAssetsService | null {
    return this.d2rUiService === undefined ? getGlobalD2rUiAssetsService() : this.d2rUiService
  }

  private resolveActiveHdPanel(): ResolvedD2rSkillPanel | null {
    if (this.characterClass === null) return null
    const svc = this.getEffectiveD2rService()
    if (svc === null || !svc.isSkillPanelActive()) return null
    return svc.resolveHdSkillPanel(this.characterClass)
  }

  getActiveLayout(hdPanel?: ResolvedD2rSkillPanel | null): SkillPanelLayoutGeometry {
    const resolved = hdPanel === undefined ? this.resolveActiveHdPanel() : hdPanel
    return resolveSkillPanelLayout(resolved, this.characterClass, this.activeTab)
  }

  /** Close-button socket for the active class/tab (or D2R top-right close button); `null` while class is unknown. */
  getCloseButtonBounds(): { x: number; y: number; w: number; h: number } | null {
    if (this.characterClass === null) return null
    return this.getActiveLayout().closeRect
  }

  handleMouseMove(logicalX: number, logicalY: number): void {
    this.hoveredSkill = null
    this.hoveredCloseBtn = false
    if (!this.visible) return
    const layout = this.getActiveLayout()
    this.hoveredCloseBtn = this.closeButton.contains(logicalX, logicalY)
    const tabNodes = this.getSkillTree().filter(n => n.tab === this.activeTab)
    for (const node of tabNodes) {
      const r = layout.getNodeRect(node.row, node.col)
      if (logicalX >= r.x && logicalX <= r.x + r.w && logicalY >= r.y && logicalY <= r.y + r.h) {
        this.hoveredSkill = node
        return
      }
    }
  }

  handleClick(
    logicalX: number,
    logicalY: number,
    onSkillAllocated?: (skillId: number, count?: number) => void,
    shiftKey = false,
  ): boolean {
    if (!this.visible) return false
    if (logicalX < 400) return false

    const layout = this.getActiveLayout()

    // Close button — press only latches the depressed cell; the tree closes on mouse-up
    // landing back on the button (see `handleMouseUp`).
    if (this.closeButton.contains(logicalX, logicalY)) {
      this.closeButton.press(logicalX, logicalY)
      return true
    }

    const vTabs = this.getVerticalTabs()
    if (layout.mode === 'd2r') {
      for (let i = 0; i < 3; i += 1) {
        const tr = layout.tabHitRects[i]!
        if (logicalX >= tr.x && logicalX <= tr.x + tr.w && logicalY >= tr.y && logicalY <= tr.y + tr.h && vTabs[i]) {
          this.activeTab = vTabs[i]!.tab
          return true
        }
      }
    } else if (logicalX >= SKILL_PANEL_ORIGIN.x + 230 && logicalX <= SKILL_PANEL_ORIGIN.x + 320) {
      // Right vertical tabs (`x = 630..720`, full 90px tab column `ox + 230..320`)
      if (logicalY >= 60 + 95 && logicalY < 60 + 195 && vTabs[0]) {
        this.activeTab = vTabs[0].tab
        return true
      }
      if (logicalY >= 60 + 195 && logicalY < 60 + 295 && vTabs[1]) {
        this.activeTab = vTabs[1].tab
        return true
      }
      if (logicalY >= 60 + 295 && logicalY <= 60 + 432 && vTabs[2]) {
        this.activeTab = vTabs[2].tab
        return true
      }
    }

    // Skill nodes
    const tabNodes = this.getSkillTree().filter(n => n.tab === this.activeTab)
    for (const node of tabNodes) {
      const r = layout.getNodeRect(node.row, node.col)
      if (logicalX >= r.x && logicalX <= r.x + r.w && logicalY >= r.y && logicalY <= r.y + r.h) {
        const iconState = this.resolveSkillIconState113c(node.skillId)
        if (iconState.btnState !== -1) {
          this.pressedSkillId = node.skillId
        }
        // Server-authoritative: request `AddSkillPoint (0x3B)` only; levels arrive via 0x21/0x94.
        const maxAlloc = this.getMaxAllocatableCount(node.skillId)
        if (maxAlloc > 0) {
          const count = shiftKey ? Math.min(5, maxAlloc) : 1
          if (count > 1) {
            onSkillAllocated?.(node.skillId, count)
          } else {
            onSkillAllocated?.(node.skillId)
          }
        }
        return true
      }
    }

    return true
  }

  /**
   * Mouse-up over the tree: closes the panel only when the release lands back on the
   * pressed close `X` — dragging off the button and releasing cancels the close.
   */
  handleMouseUp(logicalX: number, logicalY: number): boolean {
    this.pressedSkillId = null
    const triggered = this.closeButton.release(logicalX, logicalY) && this.visible
    if (triggered) this.visible = false
    return triggered
  }

  draw(
    ctx: CanvasRenderingContext2D,
    assets: {
      borderRightImg: HTMLImageElement | null
      skillPointsImg: HTMLImageElement | null
      buySellBtnImg: HTMLImageElement | null
      skillTabsImg?: HTMLImageElement | null
    },
    font: D2FontRenderer,
    skipTooltip = false,
  ): void {
    if (!this.visible) return
    const d2rService = this.getEffectiveD2rService()
    const hdPanel = this.resolveActiveHdPanel()
    if (hdPanel !== null) {
      this.drawD2rPanel(ctx, hdPanel, font, skipTooltip, d2rService)
      return
    }
    if (this.skillIcons.size === 0 && this.characterClass !== null) {
      this.preloadAssets()
    }

    // 1. Draw 800x600 Right Gothic Border (`800BorderFrame.dc6` frames 5..9) at (400, 0)
    if (assets.borderRightImg) {
      ctx.drawImage(assets.borderRightImg, 400, 0)
    }

    const ox = SKILL_PANEL_ORIGIN.x
    const oy = SKILL_PANEL_ORIGIN.y

    // 2. Draw 256x432 Skill Tree Tab Background (`bg_sor_<tab>.png`)
    const bg = this.tabBgs.get(this.activeTab)
    const hasBg = Boolean(bg && bg.complete && bg.naturalWidth > 0)
    if (hasBg && bg) {
      ctx.drawImage(bg, ox, oy, 256, 432)
    } else {
      reportMissingArt(
        'ui-panel',
        `skltree_bg_${this.characterClass}_${this.activeTab}`,
        `Missing skill tree background for class=${this.characterClass} tab=${this.activeTab}`,
      )
    }

    // 3. Draw Right 64x432 Vertical Tab Column (`x = 656..720`)
    const verticalTabs = this.getVerticalTabs()
    const tabColIdx = verticalTabs.findIndex(vt => vt.tab === this.activeTab)
    const safeColIdx = tabColIdx >= 0 ? tabColIdx : 0

    const hasTabsImg = Boolean(
      assets.skillTabsImg && assets.skillTabsImg.complete && assets.skillTabsImg.naturalWidth > 0,
    )
    if (hasTabsImg && assets.skillTabsImg) {
      ctx.drawImage(assets.skillTabsImg, safeColIdx * 64, 0, 64, 432, ox + 256, oy, 64, 432)
    } else {
      reportMissingArt(
        'ui-panel',
        `skltree_tabs_${this.characterClass}`,
        `Missing skill tree vertical tabs image for class=${this.characterClass}`,
      )
    }

    const isEn = this.lang === 'ENG'

    // Remaining Skill Points Header Plaque (D2Client.dll 0x6FB52120..0x6FB52240: StrSklTree1 / StrSklTree2 / StrSklTree3)
    font.drawText(ctx, resolveSkillTreeTbl('StrSklTree1', this.lang), ox + 276, oy + 26, {
      font: 'font8',
      color: 'gold',
      align: 'center',
    })
    font.drawText(ctx, resolveSkillTreeTbl('StrSklTree2', this.lang), ox + 276, oy + 38, {
      font: 'font8',
      color: 'gold',
      align: 'center',
    })
    font.drawText(ctx, resolveSkillTreeTbl('StrSklTree3', this.lang), ox + 276, oy + 50, {
      font: 'font8',
      color: 'gold',
      align: 'center',
    })
    // D2Client.dll 0x6FB28CB1..0x6FB28CD8: remaining points are white (0) normally, red (1) only when
    // STATE_UNINTERRUPTABLE (0x36) is active or pending-allocation lock [0x6FBCBFB8] != 0.
    font.drawText(ctx, String(this.unspentSkillPoints), ox + 276, oy + 78, {
      font: 'font16',
      color: this.uninterruptableState || this.pendingAllocationLock ? 'red' : 'white',
      align: 'center',
    })

    // 3 Vertical Tabs for Active Class (90px column x=230..319, center ox + 275)
    for (const vt of verticalTabs) {
      const active = this.activeTab === vt.tab
      const title = isEn ? vt.titleEn : vt.titleZh
      const sub = isEn ? vt.subEn : vt.subZh
      if (sub) {
        font.drawText(ctx, title, ox + 275, oy + vt.y + 52, {
          font: 'fontexocet10',
          color: active ? 'gold' : 'tan',
          align: 'center',
        })
        font.drawText(ctx, sub, ox + 275, oy + vt.y + 72, {
          font: 'fontexocet10',
          color: active ? 'gold' : 'tan',
          align: 'center',
        })
      } else {
        font.drawText(ctx, title, ox + 275, oy + vt.y + 62, {
          font: 'fontexocet10',
          color: active ? 'gold' : 'tan',
          align: 'center',
        })
      }
    }

    // 4. Draw Skill Nodes & Level Sockets on Active Tab
    const tabNodes = this.getSkillTree().filter(n => n.tab === this.activeTab)
    for (const node of tabNodes) {
      const pos = SkillTreePanel.nodeScreenPos(node)
      const hard = this.getHardPoints(node.skillId)
      const eff = this.getEffectiveLevel(node.skillId)
      const icon = this.skillIcons.get(node.skillId)
      const { btnState, shade } = this.resolveSkillIconState113c(node.skillId)

      drawResolvedSkillIcon(ctx, node.skillId, pos.x, pos.y, 48, 48, {
        pressed: btnState === 1,
        tint: mapSkillShadeToHdTint(shade),
        d2rService,
        fallbackDraw: () => {
          if (icon && icon.complete && icon.naturalWidth > 0) {
            const pressedImg = btnState === 1 ? this.pressedSkillIcons.get(node.skillId) : undefined
            const baseImg = pressedImg && pressedImg.complete && pressedImg.naturalWidth > 0 ? pressedImg : icon
            const drawImg = shade !== 0 ? this.getShadedSkillIcon(node.skillId, baseImg, shade) : baseImg
            ctx.save()
            ctx.globalAlpha = 1.0
            ctx.drawImage(drawImg, pos.x, pos.y, 48, 48)
            ctx.restore()
          } else if (!icon || icon.complete) {
            reportMissingArt('ui-skill-icon', String(node.skillId), `Skill icon image missing for skillId=${node.skillId}`)
          }
        },
      })

      // Level socket (`D2Client.dll 0x6FB289DD..0x6FB28A8C`): drawn whenever hard != 0 || total != 0,
      // at (x + 48 + (total > 9 ? -4 : 0), yBottom + 12) using font16 (<=9) or fontformal10 (>9).
      const socketLabel = formatSkillSocketLabel(
        hard,
        eff - hard,
        this.showBasePlusBonusSkills,
      )
      if (socketLabel) {
        if (this.showBasePlusBonusSkills && socketLabel.text.length >= 3) {
          const textW =
            typeof font?.measureText === 'function'
              ? font.measureText(socketLabel.text, socketLabel.font)
              : socketLabel.text.length * 6
          const pillW = Math.max(20, textW + 6)
          ctx.fillStyle = 'rgba(6, 6, 6, 0.82)'
          ctx.fillRect(Math.round(pos.x + 51 - pillW / 2), pos.y + 49, pillW, 12)
        }
        const labelX = this.showBasePlusBonusSkills
          ? pos.x + 51
          : pos.x + 48 + (socketLabel.xShift ?? 0)
        const labelY = this.showBasePlusBonusSkills ? pos.y + 59 : pos.y + 48 + 12
        // D2Client.dll 0x6FB28A88..0x6FB28A90: `D2Win.#10150` (`DrawText`, left-aligned) at `ebx + 0x30`.
        font.drawText(ctx, socketLabel.text, labelX, labelY, {
          font: socketLabel.font,
          color: socketLabel.color,
          align: this.showBasePlusBonusSkills ? 'center' : 'left',
        })
      }
    }

    // 5. Close Button (`buysellbtn.dc6` frame 10 raised / 11 pressed while held down,
    //    in the authentic per-tab 32x32 DC6 stone socket)
    const closeBounds = this.getCloseButtonBounds()
    if (assets.buySellBtnImg && closeBounds) {
      ctx.drawImage(
        assets.buySellBtnImg,
        this.closeButton.frame() * 32,
        0,
        32,
        32,
        closeBounds.x,
        closeBounds.y,
        32,
        32,
      )
    }

    // 6. Hover Tooltip for Skill Node
    if (this.hoveredSkill && !skipTooltip) {
      this.drawSkillTooltip(ctx, font)
    }
  }

  private drawD2rPanel(
    ctx: CanvasRenderingContext2D,
    hdPanel: ResolvedD2rSkillPanel,
    font: D2FontRenderer,
    skipTooltip: boolean,
    d2rService: D2rUiAssetsService | null,
  ): void {
    const layout = this.getActiveLayout(hdPanel)
    const prevSmooth = ctx.imageSmoothingEnabled
    const prevQuality = ctx.imageSmoothingQuality
    try {
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'

      // 1. D2R panel outer stone frame (`panel_bg`) + inner tree background (`panel_skilltreebg`)
      ctx.drawImage(
        hdPanel.panelBg,
        layout.panelRect.x,
        layout.panelRect.y,
        layout.panelRect.w,
        layout.panelRect.h,
      )
      if (layout.treeBgRect) {
        ctx.drawImage(
          hdPanel.treeBg,
          layout.treeBgRect.x,
          layout.treeBgRect.y,
          layout.treeBgRect.w,
          layout.treeBgRect.h,
        )
      }

      // 2. Active horizontal-tab skill tree artwork (with baked prerequisite arrows & sockets)
      const activeTabImg = hdPanel.tabs[this.activeTab]
      ctx.drawImage(
        activeTabImg,
        layout.tabBgRect.x,
        layout.tabBgRect.y,
        layout.tabBgRect.w,
        layout.tabBgRect.h,
      )

      // 3. Top panel title ("Skills" / "技能")
      if (layout.titleRect) {
        const title = resolveSkillTreeTbl('StrSklTree4', this.lang)
        font.drawText(
          ctx,
          title,
          layout.titleRect.x + layout.titleRect.w / 2,
          layout.titleRect.y + layout.titleRect.h * 0.72,
          { font: 'font16', color: 'gold', align: 'center' },
        )
      }

      // 4. Three horizontal tab titles (left-to-right = CLASS_VERTICAL_TABS[0..2] = canonical tab 2, 1, 0)
      const isEn = this.lang === 'ENG'
      const verticalTabs = this.getVerticalTabs()
      for (let i = 0; i < 3; i += 1) {
        const vt = verticalTabs[i]
        const tr = layout.tabTextRects[i]
        if (!vt || !tr) continue
        const active = this.activeTab === vt.tab
        const color: D2ColorCode = active ? 'gold' : 'tan'
        const title = isEn ? vt.titleEn : vt.titleZh
        const sub = isEn ? vt.subEn : vt.subZh
        const cx = tr.x + tr.w / 2
        const combined = sub ? (isEn ? `${title} ${sub}` : `${title}${sub}`) : title
        const combinedW = typeof font?.measureText === 'function' ? font.measureText(combined, 'fontexocet8') : combined.length * 7
        if (!sub || combinedW <= tr.w - 4) {
          font.drawText(ctx, combined, cx, tr.y + tr.h * 0.68, {
            font: 'fontexocet8',
            color,
            align: 'center',
          })
        } else {
          font.drawText(ctx, title, cx, tr.y + tr.h * 0.42, {
            font: 'font8',
            color,
            align: 'center',
          })
          font.drawText(ctx, sub, cx, tr.y + tr.h * 0.84, {
            font: 'font8',
            color,
            align: 'center',
          })
        }
      }

      // 5. Bottom remaining skill points bar
      if (layout.counterRect) {
        const s1 = resolveSkillTreeTbl('StrSklTree1', this.lang)
        const s2 = resolveSkillTreeTbl('StrSklTree2', this.lang)
        const s3 = resolveSkillTreeTbl('StrSklTree3', this.lang)
        const label = isEn ? `${s1} ${s2} ${s3}: ` : `${s1}${s2}${s3}：`
        const countText = String(this.unspentSkillPoints)
        const labelW = typeof font?.measureText === 'function' ? font.measureText(label, 'fontformal10') : label.length * 7
        const countW = typeof font?.measureText === 'function' ? font.measureText(countText, 'font16') : countText.length * 9
        const totalW = labelW + countW
        const startX = layout.counterRect.x + (layout.counterRect.w - totalW) / 2
        const baseY = layout.counterRect.y + layout.counterRect.h * 0.72
        font.drawText(ctx, label, startX, baseY, {
          font: 'fontformal10',
          color: 'gold',
          align: 'left',
        })
        font.drawText(ctx, countText, startX + labelW, baseY, {
          font: 'font16',
          color: this.uninterruptableState || this.pendingAllocationLock ? 'red' : 'white',
          align: 'left',
        })
      }

      // 6. Skill nodes & counter socket badges
      if (this.skillIcons.size === 0 && this.characterClass !== null) {
        this.preloadAssets()
      }
      const tabNodes = this.getSkillTree().filter(n => n.tab === this.activeTab)
      for (const node of tabNodes) {
        const pos = layout.getNodeRect(node.row, node.col)
        const hard = this.getHardPoints(node.skillId)
        const eff = this.getEffectiveLevel(node.skillId)
        const icon = this.skillIcons.get(node.skillId)
        const { btnState, shade } = this.resolveSkillIconState113c(node.skillId)

        drawResolvedSkillIcon(ctx, node.skillId, pos.x, pos.y, pos.w, pos.h, {
          pressed: btnState === 1,
          tint: mapSkillShadeToHdTint(shade),
          d2rService,
          fallbackDraw: () => {
            if (icon && icon.complete && icon.naturalWidth > 0) {
              const pressedImg = btnState === 1 ? this.pressedSkillIcons.get(node.skillId) : undefined
              const baseImg = pressedImg && pressedImg.complete && pressedImg.naturalWidth > 0 ? pressedImg : icon
              const drawImg = shade !== 0 ? this.getShadedSkillIcon(node.skillId, baseImg, shade) : baseImg
              ctx.drawImage(drawImg, pos.x, pos.y, pos.w, pos.h)
            }
          },
        })

        if (this.hoveredSkill?.skillId === node.skillId) {
          ctx.save()
          ctx.strokeStyle = 'rgba(236, 200, 120, 0.7)'
          ctx.lineWidth = 1.5
          ctx.strokeRect(pos.x + 1, pos.y + 1, pos.w - 2, pos.h - 2)
          ctx.restore()
        }

        const socketLabel = formatSkillSocketLabel(hard, eff - hard, this.showBasePlusBonusSkills)
        if (socketLabel && layout.socketOffset) {
          const sx = pos.x + layout.socketOffset.x + layout.socketOffset.w / 2
          const sy = pos.y + layout.socketOffset.y + layout.socketOffset.h * 0.74
          const socketFont = this.showBasePlusBonusSkills
            ? 'font6'
            : eff > 9
              ? 'font8'
              : 'fontformal10'
          if (this.showBasePlusBonusSkills && socketLabel.text.length >= 3) {
            const textW =
              typeof font?.measureText === 'function'
                ? font.measureText(socketLabel.text, socketFont)
                : socketLabel.text.length * 5
            const pillW = Math.max(layout.socketOffset.w + 2, textW + 4)
            ctx.fillStyle = 'rgba(6, 6, 6, 0.84)'
            ctx.fillRect(Math.round(sx - pillW / 2), Math.round(pos.y + layout.socketOffset.y + 2), pillW, Math.round(layout.socketOffset.h - 3))
          }
          font.drawText(ctx, socketLabel.text, sx, sy, {
            font: socketFont,
            color: socketLabel.color,
            align: 'center',
          })
        }
      }

      // 7. D2R 4-state close button (`closebtn.webp`: 0=normal, 1=pressed, 2=disabled, 3=hover)
      if (layout.closeRect) {
        const frameIdx = this.closeButton.isPressed ? 1 : this.hoveredCloseBtn ? 3 : 0
        const fw = hdPanel.closeBtnWidth / hdPanel.closeBtnFrames
        const fh = hdPanel.closeBtnHeight
        ctx.drawImage(
          hdPanel.closeBtn,
          frameIdx * fw,
          0,
          fw,
          fh,
          layout.closeRect.x,
          layout.closeRect.y,
          layout.closeRect.w,
          layout.closeRect.h,
        )
      }
    } finally {
      ctx.imageSmoothingEnabled = prevSmooth
      if (prevQuality !== undefined) {
        ctx.imageSmoothingQuality = prevQuality
      }
    }

    if (this.hoveredSkill && !skipTooltip) {
      this.drawSkillTooltip(ctx, font)
    }
  }

  /**
   * Skill tree hover text, built exactly like D2Client.dll 0x6FAE3550 / 0x6FAE3B50 (see
   * `common/skills/skill-tooltip-builder.ts`).
   */
  static formatSkillTooltipLines(
    vm: TooltipViewModel,
    lang: TblLang = 'CHI',
    showBasePlusBonus = false,
    options?: {
      readonly canAllocate?: boolean | undefined
      readonly hasAnyHardSkillPoints?: boolean | undefined
      readonly difficulty?: number | undefined
    },
  ): FormattedTooltipLine[] {
    const soft = Math.max(0, vm.effectiveLevel - vm.hardPoints)
    return buildSkillTooltipLines({
      state: vm.state,
      skill: vm.skill,
      baseLevel: vm.hardPoints,
      effectiveLevel: vm.effectiveLevel,
      maxLevel: getSkillMaxLevel(vm.skill.id),
      reqLevel: vm.reqlevel,
      lang: lang === 'ENG' ? 'en' : 'zh',
      ...(options?.difficulty !== undefined ? { difficulty: options.difficulty } : {}),
      ...(options?.canAllocate !== undefined ? { canAllocate: options.canAllocate } : {}),
      ...(options?.hasAnyHardSkillPoints !== undefined
        ? { hasAnyHardSkillPoints: options.hasAnyHardSkillPoints }
        : {}),
      ...(showBasePlusBonus && vm.effectiveLevel > 0
        ? { levelText: `${vm.effectiveLevel} (${vm.hardPoints}+${soft})` }
        : {}),
    })
  }

  static computeTooltipPlacement(
    pos: { x: number; y: number; w: number; h: number },
    lines: readonly FormattedTooltipLine[],
    font: D2FontRenderer,
    minLocalX = 8,
  ): { x: number; y: number; w: number; h: number } {
    const maxLineWidth = lines.reduce((max, l) => {
      const w = typeof font?.measureText === 'function' ? font.measureText(l.text, l.font) : l.text.length * 8
      return Math.max(max, w)
    }, 0)
    const boxW = Math.max(240, maxLineWidth + 28)
    const boxH = lines.length * 17 + 24
    const rawX = pos.x - boxW - 8
    const clampedX = Math.max(minLocalX, Math.min(800 - boxW - 8, rawX))
    const rawY = Math.round(pos.y + 24 - boxH / 2)
    const clampedY = Math.max(8, Math.min(552 - boxH, rawY))
    return { x: clampedX, y: clampedY, w: boxW, h: boxH }
  }

  drawSkillTooltip(ctx: CanvasRenderingContext2D, font: D2FontRenderer, minLocalX = 8): void {
    if (!this.hoveredSkill) return
    const pos = this.getActiveLayout().getNodeRect(this.hoveredSkill.row, this.hoveredSkill.col)
    const vm = this.getTooltipViewModel(this.hoveredSkill.skillId)
    if (!vm) return

    // D2Client.dll 0x6FB2899C (`cmp [esp+0x89c], -1`) & 0x6FADC8C0 (any hard point invested).
    const canAllocate = this.resolveSkillIconState113c(this.hoveredSkill.skillId).btnState !== -1
    const hasAnyHardSkillPoints = Array.from(this.hardPoints.values()).some((v) => v > 0)
    const lines = SkillTreePanel.formatSkillTooltipLines(
      vm,
      this.lang,
      this.showBasePlusBonusSkills,
      { canAllocate, hasAnyHardSkillPoints },
    )
    if (lines.length === 0) return

    const placement = SkillTreePanel.computeTooltipPlacement(pos, lines, font, minLocalX)

    ctx.fillStyle = 'rgba(4, 4, 4, 0.94)'
    ctx.fillRect(placement.x, placement.y, placement.w, placement.h)
    ctx.strokeStyle = '#8c7244'
    ctx.lineWidth = 1
    ctx.strokeRect(placement.x + 0.5, placement.y + 0.5, placement.w - 1, placement.h - 1)

    lines.forEach((l, idx) => {
      const lineY = placement.y + 12 + 10 + idx * 17
      const lineX = l.align === 'center' ? placement.x + Math.round(placement.w / 2) : placement.x + 14
      font.drawText(ctx, l.text, lineX, lineY, {
        font: l.font,
        color: l.color,
        align: l.align ?? 'center',
      })
    })
  }
}
