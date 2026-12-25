/**
 * Diablo II: Resurrected HD Static UI & Icons Contracts & Validators
 * (`src/common/ui/d2r-ui-assets.ts`).
 *
 * Pure deterministic module (zero DOM globals, zero `node:*` imports, zero WebGL/3D types).
 * Completely independent from the dynamic 3D models & VFX plugin (`d2r-hd-assets`).
 */

import { D2_COLORS_TXT_PALETTE } from '../units/char-appearance.ts'
import type { CharacterClassCode } from '../units/classes.ts'
import {
  asPlainObject,
  isValidD2rRelativeFile,
  requireFiniteNumber,
  requireNonEmptyString,
  requirePositiveInt,
  requireRelativeFile,
  requireSchema1,
} from './d2r-path-utils.ts'

export { isValidD2rRelativeFile }

export interface D2rUiRuntimeConfig {
  readonly enabled: boolean
  readonly itemIconsEnabled: boolean
  readonly skillIconsEnabled: boolean
  readonly skillPanelEnabled: boolean
  readonly hudEnabled: boolean
  readonly panelsEnabled: boolean
  readonly cursorsEnabled: boolean
  readonly portraitsEnabled: boolean
  readonly frontendEnabled: boolean
  readonly automapEnabled: boolean
  readonly assetBaseUrl?: string | undefined
}

export const DEFAULT_D2R_UI_CONFIG: D2rUiRuntimeConfig = Object.freeze({
  enabled: false,
  itemIconsEnabled: true,
  skillIconsEnabled: true,
  skillPanelEnabled: true,
  hudEnabled: true,
  panelsEnabled: true,
  cursorsEnabled: true,
  portraitsEnabled: true,
  frontendEnabled: true,
  automapEnabled: true,
})

export interface D2rUiCatalogLoadStatus {
  readonly state: 'idle' | 'loading' | 'ready' | 'error'
  readonly itemIconCount: number
  readonly skillIconCount: number
  readonly loadedSheets: number
  readonly availableSheets: number
  readonly failedAssets: number
  readonly error?: string | undefined
}

export interface D2rUiCatalogIndex {
  readonly schema: 1
  readonly version: string
  readonly generatedAt: string
  readonly itemIconsManifest?: string | undefined
  readonly skillIconsManifest?: string | undefined
  readonly skillPanelsManifest?: string | undefined
  readonly sheetsManifest?: string | undefined
  readonly cursorsManifest?: string | undefined
  readonly atlasesManifest?: string | undefined
  readonly automapManifest?: string | undefined
  readonly frontendManifest?: string | undefined
}

export interface D2rHdItemIconEntry {
  readonly page: number
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly precolored?: boolean | undefined
}

export interface D2rHdItemIconsManifest {
  readonly schema: 1
  readonly pages: readonly { readonly file: string; readonly width: number; readonly height: number }[]
  readonly rects: Readonly<Record<string, D2rHdItemIconEntry>>
}

export type D2rSkillIconTint = 'none' | 'red' | 'gold' | 'dim' | 'shade3' | 'shade4'

export interface D2rSkillPanelRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface D2rHdSkillPanelImageMeta {
  readonly file: string
  readonly width: number
  readonly height: number
  readonly frames?: number | undefined
}

export interface D2rHdSkillPanelsLayout {
  readonly canvasW: number
  readonly canvasH: number
  readonly treeBgRect: D2rSkillPanelRect
  readonly tabBgRect: D2rSkillPanelRect
  readonly tabRects: readonly [D2rSkillPanelRect, D2rSkillPanelRect, D2rSkillPanelRect]
  readonly tabTextRects: readonly [D2rSkillPanelRect, D2rSkillPanelRect, D2rSkillPanelRect]
  readonly skillCols: readonly [number, number, number]
  readonly skillRows: readonly [number, number, number, number, number, number]
  readonly iconSize: number
  readonly titleRect: D2rSkillPanelRect
  readonly counterRect: D2rSkillPanelRect
  readonly socketRect: D2rSkillPanelRect
  readonly cancelRect: D2rSkillPanelRect
}

export interface D2rHdSkillPanelsManifest {
  readonly schema: 1
  readonly shared: {
    readonly panelBg: D2rHdSkillPanelImageMeta
    readonly treeBg: D2rHdSkillPanelImageMeta
    readonly closeBtn: D2rHdSkillPanelImageMeta & { readonly frames: number }
  }
  readonly layout: D2rHdSkillPanelsLayout
  readonly classes: Readonly<Partial<Record<CharacterClassCode, { readonly tabs: readonly [string, string, string] }>>>
}

export type D2rUiSheetGroup = 'hud' | 'panels' | 'cursors' | 'portraits' | 'frontend'

export interface D2rUiSheetEntry {
  readonly file: string
  readonly group: D2rUiSheetGroup
  readonly logicalW: number
  readonly logicalH: number
  readonly physW: number
  readonly physH: number
  readonly scaleX: number
  readonly scaleY: number
}

export interface D2rUiSheetsManifest {
  readonly schema: 1
  readonly sheets: Readonly<Record<string, D2rUiSheetEntry>>
}

export type D2rUiCursorName = 'ohand' | 'orotate' | 'ppress' | 'protate' | 'buysell'

export interface D2rUiCursorFrameRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly hotspotX: number
  readonly hotspotY: number
}

export interface D2rUiCursorEntry {
  readonly file: string
  readonly width: number
  readonly height: number
  readonly drawW: number
  readonly drawH: number
  readonly frames: readonly D2rUiCursorFrameRect[]
}

export interface D2rUiCursorsManifest {
  readonly schema: 1
  readonly cursors: Readonly<Partial<Record<D2rUiCursorName, D2rUiCursorEntry>>>
}

export interface D2rUiAtlasesManifest {
  readonly schema: 1
  readonly quests?: D2rUiSheetEntry | undefined
  readonly portraits?: D2rUiSheetEntry | undefined
}

export interface D2rUiAutomapManifest {
  readonly schema: 1
  readonly atlases: Readonly<Record<string, D2rUiSheetEntry>>
}

export interface D2rUiFrontendManifest {
  readonly schema: 1
  readonly images: Readonly<Record<string, D2rUiSheetEntry>>
}

export const D2R_UI_COLOR_CODE_RGB: Readonly<Record<string, readonly [number, number, number]>> = Object.freeze(
  Object.fromEntries(
    D2_COLORS_TXT_PALETTE.map((entry) => [
      entry.code,
      Object.freeze([
        Number((entry.rgb[0] / 255).toFixed(4)),
        Number((entry.rgb[1] / 255).toFixed(4)),
        Number((entry.rgb[2] / 255).toFixed(4)),
      ] as const),
    ]),
  ),
)

const VALID_CLASS_CODES: readonly CharacterClassCode[] = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass']
const VALID_CLASS_CODE_SET = new Set<string>(VALID_CLASS_CODES)
const VALID_SHEET_GROUPS = new Set<D2rUiSheetGroup>(['hud', 'panels', 'cursors', 'portraits', 'frontend'])
const VALID_CURSOR_NAMES = new Set<D2rUiCursorName>(['ohand', 'orotate', 'ppress', 'protate', 'buysell'])

function optionalRelativeFile(obj: Record<string, unknown>, key: string, label: string): string | undefined {
  const raw = obj[key]
  if (raw === undefined || raw === null) return undefined
  return requireRelativeFile(raw, `${label}.${key}`)
}

export function validateD2rUiCatalogIndex(raw: unknown): D2rUiCatalogIndex {
  const label = 'D2R UI catalog index'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const version = requireNonEmptyString(obj.version, `${label}.version`)
  const generatedAt = requireNonEmptyString(obj.generatedAt, `${label}.generatedAt`)
  const itemIconsManifest = optionalRelativeFile(obj, 'itemIconsManifest', label)
  const skillIconsManifest = optionalRelativeFile(obj, 'skillIconsManifest', label)
  const skillPanelsManifest = optionalRelativeFile(obj, 'skillPanelsManifest', label)
  const sheetsManifest = optionalRelativeFile(obj, 'sheetsManifest', label)
  const cursorsManifest = optionalRelativeFile(obj, 'cursorsManifest', label)
  const atlasesManifest = optionalRelativeFile(obj, 'atlasesManifest', label)
  const automapManifest = optionalRelativeFile(obj, 'automapManifest', label)
  const frontendManifest = optionalRelativeFile(obj, 'frontendManifest', label)
  return {
    schema: 1,
    version,
    generatedAt,
    ...(itemIconsManifest !== undefined ? { itemIconsManifest } : {}),
    ...(skillIconsManifest !== undefined ? { skillIconsManifest } : {}),
    ...(skillPanelsManifest !== undefined ? { skillPanelsManifest } : {}),
    ...(sheetsManifest !== undefined ? { sheetsManifest } : {}),
    ...(cursorsManifest !== undefined ? { cursorsManifest } : {}),
    ...(atlasesManifest !== undefined ? { atlasesManifest } : {}),
    ...(automapManifest !== undefined ? { automapManifest } : {}),
    ...(frontendManifest !== undefined ? { frontendManifest } : {}),
  }
}

export function validateD2rHdItemIconsManifest(raw: unknown): D2rHdItemIconsManifest {
  const label = 'D2R HD item icons manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  if (!Array.isArray(obj.pages)) {
    throw new Error(`Invalid ${label}.pages: expected array`)
  }
  const pages = obj.pages.map((rawPage, idx) => {
    const p = asPlainObject(rawPage, `${label}.pages[${String(idx)}]`)
    const file = requireRelativeFile(p.file, `${label}.pages[${String(idx)}].file`)
    const width = requirePositiveInt(p.width, `${label}.pages[${String(idx)}].width`)
    const height = requirePositiveInt(p.height, `${label}.pages[${String(idx)}].height`)
    return { file, width, height }
  })

  const rawRects = asPlainObject(obj.rects, `${label}.rects`)
  const rects: Record<string, D2rHdItemIconEntry> = {}
  for (const [rawKey, rawEntry] of Object.entries(rawRects)) {
    const key = requireNonEmptyString(rawKey, `${label}.rects key`)
    const entry = asPlainObject(rawEntry, `${label}.rects.${key}`)
    const page = requireFiniteNumber(entry.page, `${label}.rects.${key}.page`)
    const x = requireFiniteNumber(entry.x, `${label}.rects.${key}.x`)
    const y = requireFiniteNumber(entry.y, `${label}.rects.${key}.y`)
    const w = requireFiniteNumber(entry.w, `${label}.rects.${key}.w`)
    const h = requireFiniteNumber(entry.h, `${label}.rects.${key}.h`)
    if (!Number.isInteger(page) || page < 0 || page >= pages.length) {
      throw new Error(`Invalid ${label}.rects.${key}.page=${String(entry.page)}`)
    }
    if (x < 0 || y < 0 || w <= 0 || h <= 0) {
      throw new Error(`Invalid ${label}.rects.${key} coordinates`)
    }
    if (entry.precolored !== undefined && typeof entry.precolored !== 'boolean') {
      throw new Error(`Invalid ${label}.rects.${key}.precolored: expected boolean`)
    }
    rects[key] = {
      page,
      x,
      y,
      w,
      h,
      ...(entry.precolored !== undefined ? { precolored: entry.precolored } : {}),
    }
  }
  return { schema: 1, pages, rects }
}

function validateSkillPanelRect(raw: unknown, label: string): D2rSkillPanelRect {
  const obj = asPlainObject(raw, label)
  const x = requireFiniteNumber(obj.x, `${label}.x`)
  const y = requireFiniteNumber(obj.y, `${label}.y`)
  const w = requireFiniteNumber(obj.w, `${label}.w`)
  const h = requireFiniteNumber(obj.h, `${label}.h`)
  if (w <= 0 || h <= 0) {
    throw new Error(`Invalid ${label}: expected positive w/h`)
  }
  return { x, y, w, h }
}

function validateSkillPanelImageMeta(raw: unknown, label: string): D2rHdSkillPanelImageMeta {
  const obj = asPlainObject(raw, label)
  const file = requireRelativeFile(obj.file, `${label}.file`)
  const width = requirePositiveInt(obj.width, `${label}.width`)
  const height = requirePositiveInt(obj.height, `${label}.height`)
  let frames: number | undefined
  if (obj.frames !== undefined) {
    frames = requirePositiveInt(obj.frames, `${label}.frames`, 64)
  }
  return { file, width, height, ...(frames !== undefined ? { frames } : {}) }
}

export function validateD2rHdSkillPanelsManifest(raw: unknown): D2rHdSkillPanelsManifest {
  const label = 'D2R HD skill panels manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)

  const rawShared = asPlainObject(obj.shared, `${label}.shared`)
  const panelBg = validateSkillPanelImageMeta(rawShared.panelBg, `${label}.shared.panelBg`)
  const treeBg = validateSkillPanelImageMeta(rawShared.treeBg, `${label}.shared.treeBg`)
  const closeBtnBase = validateSkillPanelImageMeta(rawShared.closeBtn, `${label}.shared.closeBtn`)
  const closeBtnFrames = closeBtnBase.frames ?? 1
  if (closeBtnFrames < 4) {
    throw new Error(`Invalid ${label}.shared.closeBtn.frames=${String(closeBtnFrames)} (expected >= 4)`)
  }

  const rawLayout = asPlainObject(obj.layout, `${label}.layout`)
  const canvasW = requireFiniteNumber(rawLayout.canvasW, `${label}.layout.canvasW`)
  const canvasH = requireFiniteNumber(rawLayout.canvasH, `${label}.layout.canvasH`)
  if (canvasW <= 0 || canvasH <= 0) {
    throw new Error(`Invalid ${label}.layout canvas dimensions`)
  }
  if (!Array.isArray(rawLayout.tabRects) || rawLayout.tabRects.length !== 3) {
    throw new Error(`Invalid ${label}.layout.tabRects: expected 3 rects`)
  }
  if (!Array.isArray(rawLayout.tabTextRects) || rawLayout.tabTextRects.length !== 3) {
    throw new Error(`Invalid ${label}.layout.tabTextRects: expected 3 rects`)
  }
  if (!Array.isArray(rawLayout.skillCols) || rawLayout.skillCols.length !== 3) {
    throw new Error(`Invalid ${label}.layout.skillCols: expected 3 numbers`)
  }
  if (!Array.isArray(rawLayout.skillRows) || rawLayout.skillRows.length !== 6) {
    throw new Error(`Invalid ${label}.layout.skillRows: expected 6 numbers`)
  }
  const iconSize = requireFiniteNumber(rawLayout.iconSize, 'layout.iconSize')
  if (iconSize <= 0) {
    throw new Error(`Invalid layout.iconSize=${String(rawLayout.iconSize)}`)
  }

  const layout: D2rHdSkillPanelsLayout = {
    canvasW,
    canvasH,
    treeBgRect: validateSkillPanelRect(rawLayout.treeBgRect, 'layout.treeBgRect'),
    tabBgRect: validateSkillPanelRect(rawLayout.tabBgRect, 'layout.tabBgRect'),
    tabRects: [
      validateSkillPanelRect(rawLayout.tabRects[0], 'layout.tabRects[0]'),
      validateSkillPanelRect(rawLayout.tabRects[1], 'layout.tabRects[1]'),
      validateSkillPanelRect(rawLayout.tabRects[2], 'layout.tabRects[2]'),
    ],
    tabTextRects: [
      validateSkillPanelRect(rawLayout.tabTextRects[0], 'layout.tabTextRects[0]'),
      validateSkillPanelRect(rawLayout.tabTextRects[1], 'layout.tabTextRects[1]'),
      validateSkillPanelRect(rawLayout.tabTextRects[2], 'layout.tabTextRects[2]'),
    ],
    skillCols: [
      requireFiniteNumber(rawLayout.skillCols[0], 'layout.skillCols[0]'),
      requireFiniteNumber(rawLayout.skillCols[1], 'layout.skillCols[1]'),
      requireFiniteNumber(rawLayout.skillCols[2], 'layout.skillCols[2]'),
    ],
    skillRows: [
      requireFiniteNumber(rawLayout.skillRows[0], 'layout.skillRows[0]'),
      requireFiniteNumber(rawLayout.skillRows[1], 'layout.skillRows[1]'),
      requireFiniteNumber(rawLayout.skillRows[2], 'layout.skillRows[2]'),
      requireFiniteNumber(rawLayout.skillRows[3], 'layout.skillRows[3]'),
      requireFiniteNumber(rawLayout.skillRows[4], 'layout.skillRows[4]'),
      requireFiniteNumber(rawLayout.skillRows[5], 'layout.skillRows[5]'),
    ],
    iconSize,
    titleRect: validateSkillPanelRect(rawLayout.titleRect, 'layout.titleRect'),
    counterRect: validateSkillPanelRect(rawLayout.counterRect, 'layout.counterRect'),
    socketRect: validateSkillPanelRect(rawLayout.socketRect, 'layout.socketRect'),
    cancelRect: validateSkillPanelRect(rawLayout.cancelRect, 'layout.cancelRect'),
  }

  const rawClasses = asPlainObject(obj.classes, `${label}.classes`)
  const classes: Partial<Record<CharacterClassCode, { readonly tabs: readonly [string, string, string] }>> = {}
  for (const [rawCls, rawEntry] of Object.entries(rawClasses)) {
    const cls = rawCls.trim().toLowerCase()
    if (!VALID_CLASS_CODE_SET.has(cls)) {
      throw new Error(`Invalid ${label}.classes key "${rawCls}"`)
    }
    const entry = asPlainObject(rawEntry, `${label}.classes.${cls}`)
    if (!Array.isArray(entry.tabs) || entry.tabs.length !== 3) {
      throw new Error(`Invalid ${label}.classes.${cls}.tabs: expected 3 relative files`)
    }
    classes[cls as CharacterClassCode] = {
      tabs: [
        requireRelativeFile(entry.tabs[0], `classes.${cls}.tabs[0]`),
        requireRelativeFile(entry.tabs[1], `classes.${cls}.tabs[1]`),
        requireRelativeFile(entry.tabs[2], `classes.${cls}.tabs[2]`),
      ],
    }
  }

  return {
    schema: 1,
    shared: { panelBg, treeBg, closeBtn: { ...closeBtnBase, frames: closeBtnFrames } },
    layout,
    classes,
  }
}

export function validateD2rUiSheetEntry(raw: unknown, label: string): D2rUiSheetEntry {
  const obj = asPlainObject(raw, label)
  const file = requireRelativeFile(obj.file, `${label}.file`)
  const group = requireNonEmptyString(obj.group, `${label}.group`) as D2rUiSheetGroup
  if (!VALID_SHEET_GROUPS.has(group)) {
    throw new Error(`Invalid ${label}.group="${group}"`)
  }
  const logicalW = requirePositiveInt(obj.logicalW, `${label}.logicalW`)
  const logicalH = requirePositiveInt(obj.logicalH, `${label}.logicalH`)
  const physW = requirePositiveInt(obj.physW, `${label}.physW`)
  const physH = requirePositiveInt(obj.physH, `${label}.physH`)
  const scaleX = requireFiniteNumber(obj.scaleX, `${label}.scaleX`)
  const scaleY = requireFiniteNumber(obj.scaleY, `${label}.scaleY`)
  if (scaleX <= 0 || scaleX > 8 || scaleY <= 0 || scaleY > 8) {
    throw new Error(`Invalid ${label} scale (${String(scaleX)}, ${String(scaleY)})`)
  }
  if (Math.abs(logicalW * scaleX - physW) > 1 || Math.abs(logicalH * scaleY - physH) > 1) {
    throw new Error(
      `Invalid ${label}: phys (${String(physW)}x${String(physH)}) != logical (${String(logicalW)}x${String(logicalH)}) * scale (${String(scaleX)}x${String(scaleY)})`,
    )
  }
  return { file, group, logicalW, logicalH, physW, physH, scaleX, scaleY }
}

export function validateD2rUiSheetsManifest(raw: unknown): D2rUiSheetsManifest {
  const label = 'D2R UI sheets manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const rawSheets = asPlainObject(obj.sheets, `${label}.sheets`)
  const sheets: Record<string, D2rUiSheetEntry> = {}
  for (const [rawKey, rawEntry] of Object.entries(rawSheets)) {
    const key = requireNonEmptyString(rawKey, `${label}.sheets key`)
    sheets[key] = validateD2rUiSheetEntry(rawEntry, `${label}.sheets.${key}`)
  }
  return { schema: 1, sheets }
}

export function validateD2rUiCursorsManifest(raw: unknown): D2rUiCursorsManifest {
  const label = 'D2R UI cursors manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const rawCursors = asPlainObject(obj.cursors, `${label}.cursors`)
  const cursors: Partial<Record<D2rUiCursorName, D2rUiCursorEntry>> = {}
  for (const [rawName, rawEntry] of Object.entries(rawCursors)) {
    const name = rawName.trim().toLowerCase() as D2rUiCursorName
    if (!VALID_CURSOR_NAMES.has(name)) {
      throw new Error(`Invalid ${label}.cursors key "${rawName}"`)
    }
    const e = asPlainObject(rawEntry, `${label}.cursors.${name}`)
    const file = requireRelativeFile(e.file, `${label}.cursors.${name}.file`)
    const width = requirePositiveInt(e.width, `${label}.cursors.${name}.width`)
    const height = requirePositiveInt(e.height, `${label}.cursors.${name}.height`)
    const drawW = requirePositiveInt(e.drawW, `${label}.cursors.${name}.drawW`, 256)
    const drawH = requirePositiveInt(e.drawH, `${label}.cursors.${name}.drawH`, 256)
    if (!Array.isArray(e.frames) || e.frames.length === 0) {
      throw new Error(`Invalid ${label}.cursors.${name}.frames: expected non-empty array`)
    }
    const frames = e.frames.map((rf, idx) => {
      const f = asPlainObject(rf, `${label}.cursors.${name}.frames[${String(idx)}]`)
      return {
        x: requireFiniteNumber(f.x, `${label}.cursors.${name}.frames[${String(idx)}].x`),
        y: requireFiniteNumber(f.y, `${label}.cursors.${name}.frames[${String(idx)}].y`),
        w: requirePositiveInt(f.w, `${label}.cursors.${name}.frames[${String(idx)}].w`),
        h: requirePositiveInt(f.h, `${label}.cursors.${name}.frames[${String(idx)}].h`),
        hotspotX: requireFiniteNumber(f.hotspotX, `${label}.cursors.${name}.frames[${String(idx)}].hotspotX`),
        hotspotY: requireFiniteNumber(f.hotspotY, `${label}.cursors.${name}.frames[${String(idx)}].hotspotY`),
      }
    })
    cursors[name] = { file, width, height, drawW, drawH, frames }
  }
  return { schema: 1, cursors }
}

export function validateD2rUiAtlasesManifest(raw: unknown): D2rUiAtlasesManifest {
  const label = 'D2R UI atlases manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const quests = obj.quests !== undefined ? validateD2rUiSheetEntry(obj.quests, `${label}.quests`) : undefined
  const portraits = obj.portraits !== undefined ? validateD2rUiSheetEntry(obj.portraits, `${label}.portraits`) : undefined
  return {
    schema: 1,
    ...(quests !== undefined ? { quests } : {}),
    ...(portraits !== undefined ? { portraits } : {}),
  }
}

export function validateD2rUiFrontendManifest(raw: unknown): D2rUiFrontendManifest {
  const label = 'D2R UI frontend manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const rawImages = asPlainObject(obj.images, `${label}.images`)
  const images: Record<string, D2rUiSheetEntry> = {}
  for (const [rawKey, rawEntry] of Object.entries(rawImages)) {
    const key = requireNonEmptyString(rawKey, `${label}.images key`)
    images[key] = validateD2rUiSheetEntry(rawEntry, `${label}.images.${key}`)
  }
  return { schema: 1, images }
}

export function validateD2rUiAutomapManifest(raw: unknown): D2rUiAutomapManifest {
  const label = 'D2R UI automap manifest'
  const obj = asPlainObject(raw, label)
  requireSchema1(obj, label)
  const rawAtlases = asPlainObject(obj.atlases, `${label}.atlases`)
  const atlases: Record<string, D2rUiSheetEntry> = {}
  for (const [rawKey, rawEntry] of Object.entries(rawAtlases)) {
    const key = requireNonEmptyString(rawKey, `${label}.atlases key`)
    atlases[key] = validateD2rUiSheetEntry(rawEntry, `${label}.atlases.${key}`)
  }
  return { schema: 1, atlases }
}
