/**
 * Diablo II v1.13c & Project Diablo 2 (D2GL) Font & Color Code Engine (`D2WinFont.cpp` + `glide3x.dll.d2gl`).
 *
 * Supports:
 * - Authentic `Woo!\x01` `.tbl` metric parsing (`data\local\font\latin\font*.tbl`)
 * - 12 canonical Diablo II color control sequences (`ÿc0`..`ÿc;` and `\xffc0`..`\xffc;`)
 * - PD2 D2GL HD Text (`hd_text = true`, `hd_text_scale = 1.0`) using vector fonts
 *   (`ExocetBlizzardMedium.otf`, `Formal436BT.ttf`, `Chi.ttf`) and `Data/assets/atlases/{default,chi}.txt`
 * - Pixel-accurate glyph blitting from DC6 font atlases (`font6`, `font8`, `font16`, `font30`, `fontexocet10`, `fontformal12`) in `'113c'` mode
 * - Seamless CJK (Chinese) fallback with 1px black drop-outline matching Exocet/Formal cap heights
 */

import {
  PD2_D2GL_INI_CONFIG,
  resolveD2GlFontStyle,
  type D2FontName,
  type D2GlFontStyleResolved,
} from '../../common/ui/pd2-d2gl.ts'
import type { UiDataMode } from '../../common/ui/pd2-sgd2freeres.ts'
import {
  normalizeD2LangCode113c,
  type D2LangCode113c,
  type D2LangSpec113c,
} from '../../common/ui/d2lang-text-113c.ts'

export type { D2FontName }

/**
 * Exact 14-slot `D2Win.dll` font table (`0x6F8FC588`, indexed `0..13` by `D2Win!#10184` `SetFont`).
 */
export const ALL_D2WIN_FONT_NAMES_113C: readonly D2FontName[] = [
  'font8', // 0
  'font16', // 1
  'font30', // 2
  'font42', // 3
  'fontformal10', // 4
  'fontformal12', // 5
  'font6', // 6
  'font24', // 7
  'fontformal11', // 8
  'fontexocet10', // 9
  'fontridiculous', // 10
  'fontexocet8', // 11
  'reallythelastsucker', // 12
  'fontingamechat', // 13
] as const

export type D2ColorCode =
  | 'white'
  | 'red'
  | 'green'
  | 'blue'
  | 'gold'
  | 'gray'
  | 'black'
  | 'tan'
  | 'orange'
  | 'yellow'
  | 'darkgreen'
  | 'purple'
  | 'brightgreen'

export const D2_COLOR_HEX: Record<D2ColorCode, string> = {
  white: '#ffffff',
  red: '#ff4d4d',
  green: '#00ff00',
  blue: '#6969ff',
  gold: '#c7b377', // authentic 1.13c pal.pl2 textRgb[4] (D2Win.dll 0x6F8F2940)
  gray: '#696969',
  black: '#000000',
  tan: '#d0c27d',
  orange: '#ffa800',
  yellow: '#ffff64',
  darkgreen: '#008000',
  purple: '#ae00ff',
  brightgreen: '#00c800',
}

/**
 * Authentic Diablo II v1.13c Act 1 pal.pl2 13 text colors (RGB triples).
 */
export const D2_PL2_TEXT_COLORS: Record<D2ColorCode, string> = {
  white: '#ffffff',
  red: '#ff4d4d',
  green: '#00ff00',
  blue: '#6969ff',
  gold: '#c7b377',
  gray: '#696969',
  black: '#000000',
  tan: '#d0c27d',
  orange: '#ffa800',
  yellow: '#ffff64',
  darkgreen: '#008000',
  purple: '#ae00ff',
  brightgreen: '#00c800',
}

export const D2_COLOR_INDEX_TO_NAME: readonly D2ColorCode[] = [
  'white',       // 0: '0'
  'red',         // 1: '1'
  'green',       // 2: '2'
  'blue',        // 3: '3'
  'gold',        // 4: '4'
  'gray',        // 5: '5'
  'black',       // 6: '6'
  'tan',         // 7: '7'
  'orange',      // 8: '8'
  'yellow',      // 9: '9'
  'darkgreen',   // 10: ':'
  'purple',      // 11: ';'
  'brightgreen', // 12: '<'
]

export const CODE_CHAR_TO_COLOR: Record<string, D2ColorCode> = {
  '0': 'white',
  '1': 'red',
  '2': 'green',
  '3': 'blue',
  '4': 'gold',
  '5': 'gray',
  '6': 'black',
  '7': 'tan',
  '8': 'orange',
  '9': 'yellow',
  ':': 'darkgreen',
  ';': 'purple',
  '<': 'brightgreen',
}

export interface FontGlyphMetric {
  readonly code: number
  readonly width: number
  readonly height: number
  readonly x: number
  readonly y: number
  readonly frameW: number
  readonly frameH: number
  /** Authentic `.tbl` 14-byte record `u16 frameIdx` (`[rec+8..9]`), used by `D2Win!#10162` `ÿm<X>`. */
  readonly frameIdx?: number
}

export interface FontAtlasMeta {
  readonly name: string
  readonly lineHeight: number
  readonly capHeight: number
  readonly atlasWidth: number
  readonly atlasHeight: number
  readonly glyphs: readonly FontGlyphMetric[]
  /** True when `.tbl` glyph codes are non-sequential or exceed 256 (`D2Win:0x6F8F2150` `BinarySearchGlyph`). */
  readonly sparseCodes?: boolean
}

export interface TextSpan {
  readonly text: string
  readonly color: D2ColorCode
}

export type D2FontLocale113c = D2LangSpec113c

/**
 * Authentic Diablo II v1.13c all 7 locale metric tuples (`D2Win.dll` `0x6F8F3110` `InitFontSystem`):
 * - `0..5` Latin (`ENG/ESP/DEU/FRA/POR/ITA`): `16 / 16 / 3` (direct glyph lookup)
 * - `6` `JPN`: `14 / 15 / 5` (binary search glyph lookup)
 * - `7` `KOR`: `16 / 17 / 5` (binary search glyph lookup)
 * - `8..9` `SIN/CHI`: `14 / 14 / 2` (binary search glyph lookup)
 * - `10` `POL`: `13 / 13 / 3` (binary search glyph lookup)
 * - `11` `RUS`: `16 / 17 / 3` (binary search glyph lookup)
 * - `12` `ENG_HAN`: `16 / 17 / 3` (direct glyph lookup)
 */
export const D2_FONT_METRICS_CONSTANTS = {
  latin: { lineAdvance: 16, lineMultiplier: 16, baselineConstant: 3, usesBinarySearch: false },
  jpn: { lineAdvance: 14, lineMultiplier: 15, baselineConstant: 5, usesBinarySearch: true },
  kor: { lineAdvance: 16, lineMultiplier: 17, baselineConstant: 5, usesBinarySearch: true },
  chi: { lineAdvance: 14, lineMultiplier: 14, baselineConstant: 2, usesBinarySearch: true },
  pol: { lineAdvance: 13, lineMultiplier: 13, baselineConstant: 3, usesBinarySearch: true },
  rus: { lineAdvance: 16, lineMultiplier: 17, baselineConstant: 3, usesBinarySearch: true },
  engHan: { lineAdvance: 16, lineMultiplier: 17, baselineConstant: 3, usesBinarySearch: false },
} as const

export interface D2FontLocaleTuple113c {
  readonly lineAdvance: number
  readonly lineMultiplier: number
  readonly baselineConstant: number
  readonly usesBinarySearch: boolean
}

export function resolveFontLocaleTuple113c(lang: D2FontLocale113c = 'ENG'): D2FontLocaleTuple113c {
  const code: D2LangCode113c = normalizeD2LangCode113c(lang)
  if (code <= 5) return D2_FONT_METRICS_CONSTANTS.latin
  if (code === 6) return D2_FONT_METRICS_CONSTANTS.jpn
  if (code === 7) return D2_FONT_METRICS_CONSTANTS.kor
  if (code === 8 || code === 9) return D2_FONT_METRICS_CONSTANTS.chi
  if (code === 10) return D2_FONT_METRICS_CONSTANTS.pol
  if (code === 11) return D2_FONT_METRICS_CONSTANTS.rus
  return D2_FONT_METRICS_CONSTANTS.engHan
}

export interface D2FontMetricsCalculation {
  readonly lineHeight: number
  readonly lineAdvance: number
  readonly baseline: number
}

export function computeFontMetrics113c(
  nHeight: number,
  lang: D2FontLocale113c = 'ENG',
): D2FontMetricsCalculation {
  const tuple = resolveFontLocaleTuple113c(lang)
  return {
    lineHeight: Math.trunc((tuple.lineMultiplier * nHeight) / 10),
    lineAdvance: Math.trunc((tuple.lineAdvance * nHeight) / 10),
    baseline: Math.trunc((tuple.baselineConstant * nHeight) / 10),
  }
}

/**
 * `D2Win.dll` `0x6F8F1E80` (`GetBlockHeight`, called by `#10177` `0x6F8F2700` `GetTextDimensions` &
 * `#10013` `0x6F8F2E90` `DrawFramedTextBg`):
 * Multiplies `nLines * blockHeightMult * nHeight` BEFORE truncating division by 10 (`0x66666667`).
 */
export function computeBlockHeight113c(
  nLines: number,
  nHeight: number,
  lang: D2FontLocale113c = 'ENG',
): number {
  const lines = Math.max(0, Math.trunc(nLines))
  if (lines === 0) return 0
  const tuple = resolveFontLocaleTuple113c(lang)
  return Math.trunc((lines * tuple.lineMultiplier * nHeight) / 10)
}

/**
 * `D2Win.dll` `0x6F8F2150` (`BinarySearchGlyph`, installed in `[0x6F901508]` for JPN/KOR/SIN/CHI/POL/RUS):
 * Binary-searches sorted `.tbl` glyph records on `u16 code = [rec+0]`, capped at 1001 iterations
 * (`cmp ebx, 0x3e8; jg`), returning fallback record `31` (`+0x1b2 = 31*14`) on miss.
 */
export function binarySearchGlyph113c<T extends { readonly code: number }>(
  glyphs: readonly T[],
  code: number,
): T | undefined {
  if (glyphs.length === 0) return undefined
  let lo = 0
  let hi = glyphs.length - 1
  let iters = 0
  const target = code & 0xffff
  while (hi >= lo) {
    const mid = (lo + hi) >> 1
    const rec = glyphs[mid]!
    iters += 1
    if (rec.code === target) return rec
    if (target < rec.code) {
      hi = mid - 1
    } else {
      lo = mid + 1
    }
    if (iters > 0x3e8) break
  }
  return glyphs[31] ?? glyphs[0]
}

/**
 * `D2Win.dll` `0x6F8F21D0` (Latin direct lookup) vs `0x6F8F2150` (`BinarySearchGlyph`):
 * - For non-Latin / sparse / `>256`-glyph tables: binary searches on `u16 code`, falling back to record `31`.
 * - For Latin direct lookup: returns `glyphs[code]` for `code < 256`, falling back to record `0` for `code >= 256`.
 */
export function lookupGlyph113c(
  meta: FontAtlasMeta,
  code: number,
  lang: D2FontLocale113c = 'ENG',
): FontGlyphMetric | undefined {
  const tuple = resolveFontLocaleTuple113c(lang)
  if (tuple.usesBinarySearch || meta.sparseCodes || meta.glyphs.length > 256) {
    return binarySearchGlyph113c(meta.glyphs, code)
  }
  const u16 = code & 0xffff
  if (u16 < meta.glyphs.length && u16 < 256 && meta.glyphs[u16]?.code === u16) {
    return meta.glyphs[u16]
  }
  return meta.glyphs[0]
}

/**
 * Parse a `Woo!\x01` `.tbl` font metrics binary (`D2Win.dll` `0x6F8F2B40` `sInitFontCache` & `0x6F8F2150`):
 * Reads `u16 glyphCount = tbl[8..9]`, `nHeight = tbl[10]`, `nWidth = tbl[11]`, and all `glyphCount`
 * 14-byte glyph records including their `u16 code = rec[0..1]`.
 */
export function parseFontTblMetrics(
  tblBytes: Uint8Array,
  lang: D2FontLocale113c = 'ENG',
): {
  lineHeight: number
  capHeight: number
  nHeight: number
  nWidth: number
  glyphCount: number
  lineAdvance: number
  baseline: number
  codes: number[]
  widths: number[]
  heights: number[]
  frameIndices: number[]
  glyphs: FontGlyphMetric[]
  sparseCodes: boolean
} {
  if (tblBytes.length < 12) {
    throw new Error(`Font tbl too short: expected at least 12-byte header, got ${tblBytes.length}`)
  }
  const magic = new TextDecoder('latin1').decode(tblBytes.slice(0, 4))
  if (magic !== 'Woo!') {
    throw new Error(`Invalid font tbl signature: ${magic}`)
  }
  const glyphCount = tblBytes[8]! | (tblBytes[9]! << 8)
  const expectedMinBytes = 12 + glyphCount * 14
  if (tblBytes.length < expectedMinBytes || glyphCount === 0) {
    throw new Error(
      `Font tbl too short: expected at least ${expectedMinBytes} bytes (12 header + ${glyphCount}*14 characters), got ${tblBytes.length}`,
    )
  }
  const nHeight = tblBytes[10]!
  const nWidth = tblBytes[11]!
  const metrics = computeFontMetrics113c(nHeight, lang)
  const codes: number[] = []
  const widths: number[] = []
  const heights: number[] = []
  const frameIndices: number[] = []
  const glyphs: FontGlyphMetric[] = []
  let sparseCodes = glyphCount > 256
  for (let i = 0; i < glyphCount; i++) {
    const off = 12 + i * 14
    const code = tblBytes[off]! | (tblBytes[off + 1]! << 8)
    const width = tblBytes[off + 3]!
    const height = tblBytes[off + 4]!
    const frameIdx = tblBytes[off + 8]! | (tblBytes[off + 9]! << 8)
    if (code !== i) sparseCodes = true
    codes.push(code)
    widths.push(width)
    heights.push(height)
    frameIndices.push(frameIdx)
    glyphs.push({
      code,
      width,
      height,
      x: 0,
      y: 0,
      frameW: width,
      frameH: height,
      frameIdx,
    })
  }
  return {
    lineHeight: nHeight,
    capHeight: nWidth,
    nHeight,
    nWidth,
    glyphCount,
    lineAdvance: metrics.lineAdvance,
    baseline: metrics.baseline,
    codes,
    widths,
    heights,
    frameIndices,
    glyphs,
    sparseCodes,
  }
}

/**
 * Split a string containing Diablo II `ÿcX` color codes into colored spans
 * (`D2Win.dll` `0x6F8F2750` at `0x6F8F27F0..0x6F8F285C`).
 *
 * - Only `0xFF` (`'ÿ'` / `'\xff'`) introduces a colour escape; U+FFFD (`'\ufffd'`) is never a colour escape.
 * - `0xFF` followed by `'c'` + char `d` selects colour `d - '0'`, with `< 0` or `>= 13` resetting to `0` (`'white'`).
 * - Trailing `0xFF` + `'c'` at end-of-string (`ebx >= len` at `0x6F8F2821..0x6F8F2829`) resets to `0` (`'white'`).
 * - `0xFF` NOT followed by `'c'` (`0x6F8F284A`) rewinds 1 char and draws `0xFF` (`'ÿ'`) as a literal glyph.
 */
export function parseColoredText(input: string, defaultColor: D2ColorCode = 'white'): TextSpan[] {
  if (!input || typeof input !== 'string') {
    return []
  }
  if (!input.includes('\xff')) {
    return [{ text: input, color: defaultColor }]
  }
  const spans: TextSpan[] = []
  let currentColor: D2ColorCode = defaultColor
  let buf = ''
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (input.charCodeAt(i) === 0xff && input[i + 1] === 'c') {
      if (buf.length > 0) {
        spans.push({ text: buf, color: currentColor })
        buf = ''
      }
      if (i + 2 < input.length) {
        const idx = input.charCodeAt(i + 2) - 48
        currentColor = idx >= 0 && idx < 13 ? D2_COLOR_INDEX_TO_NAME[idx]! : 'white'
        i += 2
      } else {
        currentColor = 'white'
        i += 1
      }
      continue
    }
    buf += ch
  }
  if (buf.length > 0 || spans.length === 0) {
    spans.push({ text: buf, color: currentColor })
  }
  return spans
}

/**
 * Canonical 1.13c `.tbl` header `tbl[10]` (`nHeight`) values (`D2Win.dll` `0x6F8F1E60` `GetFontHeight`),
 * used as fallback before `meta.lineHeight` is loaded.
 */
export const FONT_TBL_NHEIGHT_113C: Record<D2FontName, number> = {
  font6: 7,
  font8: 14,
  fontexocet8: 13,
  fontexocet10: 10,
  fontformal10: 15,
  fontformal11: 16,
  fontformal12: 20,
  fontingamechat: 15,
  font16: 10,
  font24: 15,
  font30: 19,
  font42: 27,
  fontridiculous: 7,
  reallythelastsucker: 7,
}

export const FONT_PX_SIZE: Record<D2FontName, number> = {
  font6: 10,
  font8: 11,
  fontexocet8: 11,
  fontformal10: 11,
  fontingamechat: 12,
  fontformal11: 13,
  fontexocet10: 13,
  fontformal12: 14,
  font16: 16,
  font24: 22,
  font30: 26,
  font42: 33,
  fontridiculous: 12,
  reallythelastsucker: 10,
}

/**
 * Frame-relative alphabetic baseline row (`y_frame`) for each 1.13c DC6 font sheet
 * (`data\local\font\latin\font*.dc6`), aligning uppercase letters (`'A'`, `'O'`, `'T'`)
 * and digits (`'0'..'9'`) with `baseY = Math.round(y)`.
 */
export const FONT_BASELINE_OFFSET: Record<D2FontName, number> = {
  font6: 8,
  font8: 11,
  fontexocet8: 11,
  fontformal10: 15,
  fontexocet10: 13,
  font16: 13,
  font24: 19,
  fontingamechat: 16,
  fontformal11: 23,
  font30: 23,
  fontformal12: 25,
  font42: 32,
  fontridiculous: 11,
  reallythelastsucker: 9,
}

export const D2_EXOCET_FONT_STACK =
  '"D2GlExocetBlizzard", "D2Exocet", "Cinzel", "Times New Roman", "Liberation Serif", "Noto Serif", "SimSun", "NSimSun", "Songti SC", "Noto Serif SC", "D2GlChi", serif'

export const D2_FORMAL_FONT_STACK =
  '"D2GlFormal436BT", "D2Formal436", "Times New Roman", "Liberation Serif", "Noto Serif", "SimSun", "NSimSun", "Songti SC", "Noto Serif SC", "D2GlChi", serif'

/**
 * Authentic Diablo II v1.13c Act 1 `pal.pl2` text shift colors for CJK fallback rendering,
 * matching the DC6 bitmap glyph colors (`PL2_TEXT_SHIFTS` indices 31..32).
 */
export const D2_CJK_RENDER_COLORS: Record<D2ColorCode, string> = {
  white: '#d8d8d8',
  red: '#c45454',
  green: '#18fc00',
  blue: '#6478d0',
  gold: '#c0a080',
  gray: '#646464',
  black: '#000000',
  tan: '#d8b864',
  orange: '#d08420',
  yellow: '#fce874',
  darkgreen: '#186408',
  purple: '#a420fc',
  brightgreen: '#18fc00',
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const num = parseInt(clean, 16)
  if (Number.isNaN(num)) return [232, 228, 220]
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff]
}

function normalizeDc6CharCode(rawCode: number): number {
  return rawCode
}

/**
 * Runtime Diablo II Font Manager supporting both bitmap DC6 glyphs and CJK fallback.
/**
 * Authentic Diablo II 1.13c Act 1 pal.pl2 13-color text remap tables.
 * Maps base font atlas RGB colors (indices 2..32) to their shifted RGB palette colors.
 */
const PL2_TEXT_SHIFTS: Record<D2ColorCode, Record<number, readonly [number, number, number]>> = {
  white: {
    789512: [12, 12, 8],
    1314832: [20, 16, 16],
    1841160: [28, 24, 8],
    1842204: [28, 28, 28],
    2630684: [40, 36, 28],
    2892816: [44, 36, 16],
    2894892: [44, 44, 44],
    3684408: [56, 56, 56],
    3945496: [60, 52, 24],
    3946544: [60, 56, 48],
    4735008: [72, 64, 32],
    4737096: [72, 72, 72],
    5523496: [84, 72, 40],
    5787720: [88, 80, 72],
    5789784: [88, 88, 88],
    6576180: [100, 88, 52],
    6579300: [100, 100, 100],
    7627836: [116, 100, 60],
    8156272: [124, 116, 112],
    8684676: [132, 132, 132],
    9206864: [140, 124, 80],
    10262676: [156, 152, 148],
    11312228: [172, 156, 100],
    12895428: [196, 196, 196],
    16041068: [244, 196, 108],
    16053492: [244, 244, 244],
  },
  red: {
    789512: [8, 4, 4],
    1314832: [24, 8, 4],
    1841160: [24, 8, 4],
    1842204: [24, 8, 4],
    2630684: [44, 16, 8],
    2892816: [44, 16, 8],
    2894892: [44, 16, 8],
    3684408: [64, 20, 12],
    3945496: [64, 20, 12],
    3946544: [64, 20, 12],
    4735008: [64, 20, 12],
    4737096: [64, 20, 12],
    5523496: [92, 28, 20],
    5787720: [92, 28, 20],
    5789784: [92, 28, 20],
    6576180: [92, 28, 20],
    6579300: [92, 28, 20],
    7627836: [112, 36, 24],
    8156272: [128, 40, 24],
    8684676: [136, 48, 36],
    9206864: [136, 48, 36],
    10262676: [156, 52, 36],
    11312228: [176, 68, 52],
    12895428: [176, 68, 52],
    16041068: [196, 84, 84],
    16053492: [196, 84, 84],
  },
  green: {
    789512: [4, 4, 4],
    1314832: [8, 8, 4],
    1841160: [4, 36, 16],
    1842204: [4, 36, 16],
    2630684: [4, 36, 16],
    2892816: [4, 36, 16],
    2894892: [4, 36, 16],
    3684408: [4, 36, 16],
    3945496: [4, 36, 16],
    3946544: [4, 36, 16],
    4735008: [24, 72, 12],
    4737096: [24, 72, 12],
    5523496: [24, 72, 12],
    5787720: [24, 100, 8],
    5789784: [24, 100, 8],
    6576180: [24, 100, 8],
    6579300: [24, 100, 8],
    7627836: [24, 100, 8],
    8156272: [24, 100, 8],
    8684676: [24, 100, 8],
    9206864: [24, 100, 8],
    10262676: [40, 124, 20],
    11312228: [52, 156, 28],
    12895428: [24, 252, 0],
    16041068: [24, 252, 0],
    16053492: [24, 252, 0],
  },
  blue: {
    789512: [8, 8, 8],
    1314832: [12, 12, 12],
    1841160: [12, 12, 40],
    1842204: [12, 12, 40],
    2630684: [12, 12, 40],
    2892816: [12, 12, 40],
    2894892: [12, 12, 40],
    3684408: [24, 24, 72],
    3945496: [24, 24, 72],
    3946544: [24, 24, 72],
    4735008: [24, 24, 72],
    4737096: [24, 24, 72],
    5523496: [24, 24, 72],
    5787720: [24, 24, 72],
    5789784: [24, 24, 72],
    6576180: [40, 60, 100],
    6579300: [40, 60, 100],
    7627836: [40, 40, 120],
    8156272: [40, 40, 120],
    8684676: [48, 48, 148],
    9206864: [48, 48, 148],
    10262676: [48, 48, 148],
    11312228: [80, 80, 172],
    12895428: [80, 80, 172],
    16041068: [100, 120, 208],
    16053492: [100, 120, 208],
  },
  gold: {
    789512: [8, 8, 4],
    1314832: [12, 12, 8],
    1841160: [20, 20, 16],
    1842204: [20, 20, 16],
    2630684: [28, 28, 20],
    2892816: [36, 28, 16],
    2894892: [36, 28, 16],
    3684408: [40, 36, 28],
    3945496: [48, 40, 32],
    3946544: [48, 40, 32],
    4735008: [56, 48, 40],
    4737096: [56, 48, 40],
    5523496: [68, 52, 40],
    5787720: [68, 52, 40],
    5789784: [68, 52, 40],
    6576180: [84, 72, 40],
    6579300: [84, 72, 40],
    7627836: [96, 76, 60],
    8156272: [100, 88, 52],
    8684676: [100, 88, 52],
    9206864: [116, 100, 60],
    10262676: [124, 100, 80],
    11312228: [140, 124, 80],
    12895428: [148, 128, 100],
    16041068: [192, 160, 128],
    16053492: [192, 160, 128],
  },
  gray: {
    789512: [4, 4, 4],
    1314832: [8, 8, 8],
    1841160: [12, 12, 12],
    1842204: [12, 12, 12],
    2630684: [16, 16, 16],
    2892816: [20, 16, 16],
    2894892: [20, 16, 16],
    3684408: [24, 24, 24],
    3945496: [24, 24, 24],
    3946544: [24, 24, 24],
    4735008: [28, 28, 28],
    4737096: [28, 28, 28],
    5523496: [32, 32, 32],
    5787720: [36, 36, 36],
    5789784: [36, 36, 36],
    6576180: [40, 40, 40],
    6579300: [40, 40, 40],
    7627836: [48, 48, 48],
    8156272: [52, 52, 52],
    8684676: [56, 56, 56],
    9206864: [56, 56, 56],
    10262676: [64, 64, 64],
    11312228: [72, 72, 72],
    12895428: [80, 80, 80],
    16041068: [100, 100, 100],
    16053492: [100, 100, 100],
  },
  black: {
    789512: [0, 0, 0],
    1314832: [0, 0, 0],
    1841160: [0, 0, 0],
    1842204: [0, 0, 0],
    2630684: [0, 0, 0],
    2892816: [0, 0, 0],
    2894892: [0, 0, 0],
    3684408: [0, 0, 0],
    3945496: [0, 0, 0],
    3946544: [0, 0, 0],
    4735008: [0, 0, 0],
    4737096: [0, 0, 0],
    5523496: [0, 0, 0],
    5787720: [0, 0, 0],
    5789784: [0, 0, 0],
    6576180: [0, 0, 0],
    6579300: [0, 0, 0],
    7627836: [0, 0, 0],
    8156272: [0, 0, 0],
    8684676: [0, 0, 0],
    9206864: [0, 0, 0],
    10262676: [0, 0, 0],
    11312228: [0, 0, 0],
    12895428: [0, 0, 0],
    16041068: [0, 0, 0],
    16053492: [0, 0, 0],
  },
  tan: {
    789512: [8, 8, 4],
    1314832: [12, 12, 8],
    1841160: [20, 20, 16],
    1842204: [20, 20, 16],
    2630684: [28, 28, 20],
    2892816: [36, 32, 24],
    2894892: [36, 32, 24],
    3684408: [48, 40, 32],
    3945496: [48, 40, 32],
    3946544: [48, 40, 32],
    4735008: [56, 48, 40],
    4737096: [56, 48, 40],
    5523496: [72, 64, 32],
    5787720: [76, 60, 48],
    5789784: [76, 60, 48],
    6576180: [84, 72, 40],
    6579300: [84, 72, 40],
    7627836: [100, 88, 52],
    8156272: [100, 88, 52],
    8684676: [116, 100, 60],
    9206864: [116, 100, 60],
    10262676: [140, 124, 80],
    11312228: [140, 124, 80],
    12895428: [172, 156, 100],
    16041068: [216, 184, 100],
    16053492: [216, 184, 100],
  },
  orange: {
    789512: [16, 4, 0],
    1314832: [24, 8, 4],
    1841160: [24, 16, 8],
    1842204: [24, 16, 8],
    2630684: [44, 16, 8],
    2892816: [40, 32, 12],
    2894892: [40, 32, 12],
    3684408: [56, 40, 16],
    3945496: [56, 40, 16],
    3946544: [56, 40, 16],
    4735008: [76, 32, 12],
    4737096: [76, 32, 12],
    5523496: [92, 36, 8],
    5787720: [92, 36, 8],
    5789784: [92, 36, 8],
    6576180: [112, 72, 8],
    6579300: [112, 72, 8],
    7627836: [112, 72, 8],
    8156272: [112, 72, 8],
    8684676: [140, 72, 16],
    9206864: [140, 72, 16],
    10262676: [164, 72, 20],
    11312228: [188, 96, 28],
    12895428: [208, 132, 32],
    16041068: [208, 132, 32],
    16053492: [208, 132, 32],
  },
  yellow: {
    789512: [12, 12, 8],
    1314832: [16, 20, 8],
    1841160: [28, 24, 8],
    1842204: [28, 24, 8],
    2630684: [44, 36, 16],
    2892816: [48, 40, 20],
    2894892: [48, 40, 20],
    3684408: [60, 52, 24],
    3945496: [60, 52, 24],
    3946544: [60, 52, 24],
    4735008: [72, 64, 32],
    4737096: [72, 64, 32],
    5523496: [84, 72, 40],
    5787720: [84, 72, 40],
    5789784: [84, 72, 40],
    6576180: [100, 88, 52],
    6579300: [100, 88, 52],
    7627836: [112, 132, 56],
    8156272: [112, 132, 56],
    8684676: [112, 132, 56],
    9206864: [132, 152, 72],
    10262676: [156, 132, 72],
    11312228: [184, 156, 84],
    12895428: [216, 184, 100],
    16041068: [252, 232, 116],
    16053492: [252, 232, 116],
  },
  darkgreen: {
    789512: [0, 0, 0],
    1314832: [4, 4, 4],
    1841160: [8, 8, 4],
    1842204: [8, 8, 4],
    2630684: [8, 8, 4],
    2892816: [8, 8, 4],
    2894892: [8, 8, 4],
    3684408: [4, 36, 16],
    3945496: [4, 36, 16],
    3946544: [4, 36, 16],
    4735008: [4, 36, 16],
    4737096: [4, 36, 16],
    5523496: [4, 36, 16],
    5787720: [4, 36, 16],
    5789784: [4, 36, 16],
    6576180: [4, 36, 16],
    6579300: [4, 36, 16],
    7627836: [4, 36, 16],
    8156272: [24, 72, 12],
    8684676: [24, 72, 12],
    9206864: [24, 72, 12],
    10262676: [24, 72, 12],
    11312228: [24, 100, 8],
    12895428: [24, 100, 8],
    16041068: [24, 100, 8],
    16053492: [24, 100, 8],
  },
  purple: {
    789512: [8, 4, 4],
    1314832: [12, 12, 12],
    1841160: [12, 12, 40],
    1842204: [12, 12, 40],
    2630684: [12, 12, 40],
    2892816: [12, 12, 40],
    2894892: [12, 12, 40],
    3684408: [56, 20, 68],
    3945496: [56, 20, 68],
    3946544: [56, 20, 68],
    4735008: [56, 20, 68],
    4737096: [56, 20, 68],
    5523496: [56, 20, 68],
    5787720: [56, 20, 68],
    5789784: [56, 20, 68],
    6576180: [76, 16, 128],
    6579300: [76, 16, 128],
    7627836: [76, 16, 128],
    8156272: [76, 16, 128],
    8684676: [76, 16, 128],
    9206864: [76, 16, 128],
    10262676: [76, 16, 128],
    11312228: [76, 16, 128],
    12895428: [164, 32, 252],
    16041068: [164, 32, 252],
    16053492: [164, 32, 252],
  },
  brightgreen: {
    789512: [4, 4, 4],
    1314832: [8, 8, 4],
    1841160: [8, 8, 4],
    1842204: [8, 8, 4],
    2630684: [4, 36, 16],
    2892816: [4, 36, 16],
    2894892: [4, 36, 16],
    3684408: [4, 36, 16],
    3945496: [4, 36, 16],
    3946544: [4, 36, 16],
    4735008: [4, 36, 16],
    4737096: [4, 36, 16],
    5523496: [24, 72, 12],
    5787720: [24, 72, 12],
    5789784: [24, 72, 12],
    6576180: [24, 72, 12],
    6579300: [24, 72, 12],
    7627836: [24, 100, 8],
    8156272: [24, 100, 8],
    8684676: [24, 100, 8],
    9206864: [24, 100, 8],
    10262676: [24, 100, 8],
    11312228: [24, 100, 8],
    12895428: [40, 124, 20],
    16041068: [24, 252, 0],
    16053492: [24, 252, 0],
  },
}

/**
 * Authentic Diablo II v1.13c per-act (`ACT2..ACT5`) `pal.pl2` `textShifts` RGB deltas relative to
 * Act 1 (`PL2_TEXT_SHIFTS`), extracted directly from official v1.13c `data/global/palette/ACT2..5/pal.pl2`
 * (`D2Win.dll` `0x6F8F2940` `DrawTextMultiLine`).
 */
export const PL2_TEXT_SHIFTS_ACT_OVERRIDES_113C: Readonly<
  Record<2 | 3 | 4 | 5, Partial<Record<D2ColorCode, Readonly<Record<number, readonly [number, number, number]>>>>>
> = {
  2: {
    green: { 1314832: [12, 12, 8] },
    gold: {
      789512: [8, 8, 8], 1841160: [20, 16, 16], 1842204: [20, 16, 16], 2630684: [32, 24, 20],
      4735008: [60, 52, 36], 4737096: [60, 52, 36], 5787720: [72, 64, 44], 5789784: [72, 64, 44],
      6576180: [80, 68, 48], 6579300: [80, 68, 48], 7627836: [88, 76, 52], 8684676: [104, 92, 68],
      9206864: [112, 100, 72], 10262676: [128, 112, 72], 11312228: [136, 116, 76], 12895428: [156, 136, 92],
      16041068: [184, 168, 124], 16053492: [184, 168, 124],
    },
    tan: {
      789512: [8, 8, 8], 1841160: [20, 16, 16], 1842204: [20, 16, 16], 2630684: [36, 28, 16],
      2892816: [36, 28, 24], 2894892: [36, 28, 24], 4735008: [60, 52, 36], 4737096: [60, 52, 36],
      5523496: [72, 64, 44], 5787720: [72, 64, 44], 5789784: [72, 64, 44], 6576180: [88, 76, 52],
      6579300: [88, 76, 52], 8156272: [96, 88, 64], 8684676: [104, 92, 68], 9206864: [112, 100, 72],
      10262676: [128, 112, 72], 12895428: [160, 140, 100], 16041068: [196, 180, 136], 16053492: [196, 180, 136],
    },
    yellow: { 1314832: [24, 16, 8] },
    darkgreen: {
      1841160: [4, 4, 4], 1842204: [4, 4, 4], 2630684: [12, 12, 8], 2892816: [12, 12, 8], 2894892: [12, 12, 8],
    },
    brightgreen: { 1314832: [4, 4, 4], 1841160: [12, 12, 8], 1842204: [12, 12, 8] },
  },
  3: {
    green: { 789512: [4, 12, 0], 1314832: [4, 12, 0], 1841160: [12, 24, 4], 1842204: [12, 24, 4] },
    gold: {
      789512: [8, 8, 8], 1841160: [24, 20, 12], 1842204: [24, 20, 12], 2630684: [32, 24, 20],
      4735008: [52, 48, 32], 4737096: [52, 48, 32],
    },
    tan: {
      789512: [8, 8, 8], 1314832: [20, 16, 8], 1841160: [24, 20, 12], 1842204: [24, 20, 12],
      2630684: [36, 28, 16], 2892816: [36, 36, 20], 2894892: [36, 36, 20],
    },
    orange: {
      789512: [12, 8, 0], 1314832: [20, 16, 0], 1841160: [24, 20, 4], 1842204: [24, 20, 4],
      2630684: [32, 28, 4], 2892816: [32, 28, 4], 2894892: [32, 28, 4],
    },
    yellow: { 1314832: [20, 16, 8] },
    darkgreen: {
      789512: [4, 4, 0], 1314832: [4, 12, 0], 1841160: [4, 12, 0], 1842204: [4, 12, 0],
      2630684: [4, 12, 0], 2892816: [4, 12, 0], 2894892: [4, 12, 0], 3684408: [12, 24, 4],
      3945496: [12, 24, 4], 3946544: [12, 24, 4],
    },
    brightgreen: {
      789512: [4, 12, 0], 1314832: [4, 12, 0], 1841160: [4, 12, 0], 1842204: [4, 12, 0],
      2630684: [12, 24, 4], 2892816: [12, 24, 4], 2894892: [12, 24, 4],
    },
  },
  4: {
    green: {
      789512: [4, 4, 0], 6576180: [0, 124, 0], 6579300: [0, 124, 0], 7627836: [0, 124, 0],
      8156272: [0, 124, 0], 8684676: [0, 124, 0], 9206864: [0, 124, 0], 10262676: [0, 124, 0], 11312228: [0, 124, 0],
    },
    gold: { 1841160: [20, 16, 12], 1842204: [20, 16, 12], 2630684: [32, 24, 20] },
    tan: { 1314832: [16, 16, 12], 2630684: [36, 28, 16], 3684408: [44, 40, 32] },
    orange: {
      8684676: [152, 88, 8], 9206864: [152, 88, 8], 10262676: [164, 104, 12], 11312228: [164, 104, 12],
      12895428: [184, 132, 20], 16041068: [232, 156, 32], 16053492: [232, 156, 32],
    },
    yellow: { 1314832: [24, 16, 8] },
    darkgreen: {
      789512: [4, 4, 0], 1314832: [4, 4, 0], 1841160: [4, 4, 0], 1842204: [4, 4, 0],
      16041068: [0, 124, 0], 16053492: [0, 124, 0],
    },
    brightgreen: {
      789512: [4, 4, 0], 8684676: [0, 124, 0], 9206864: [0, 124, 0], 10262676: [0, 124, 0],
      11312228: [0, 124, 0], 12895428: [0, 124, 0],
    },
  },
  5: {
    red: { 16041068: [248, 56, 100], 16053492: [248, 56, 100] },
    green: {
      1314832: [12, 12, 8], 2630684: [0, 52, 0], 2892816: [0, 52, 0], 2894892: [0, 52, 0],
      3684408: [0, 52, 0], 3945496: [0, 52, 0], 3946544: [0, 52, 0], 4735008: [0, 52, 0],
      4737096: [0, 52, 0], 7627836: [0, 132, 0], 8156272: [0, 132, 0], 8684676: [0, 132, 0],
      9206864: [0, 132, 0], 10262676: [0, 132, 0], 11312228: [12, 196, 28], 12895428: [12, 196, 28],
    },
    blue: { 16041068: [92, 112, 228], 16053492: [92, 112, 228] },
    gold: {
      789512: [8, 8, 8], 1841160: [20, 16, 16], 1842204: [20, 16, 16], 2630684: [32, 24, 20],
      2892816: [36, 32, 20], 2894892: [36, 32, 20], 4735008: [52, 48, 32], 4737096: [52, 48, 32],
    },
    tan: {
      789512: [8, 8, 8], 1841160: [20, 16, 16], 1842204: [20, 16, 16], 2630684: [36, 32, 20],
      2892816: [36, 32, 20], 2894892: [36, 32, 20],
    },
    yellow: { 1314832: [24, 16, 8] },
    darkgreen: {
      1841160: [4, 4, 4], 1842204: [4, 4, 4], 2630684: [12, 12, 8], 2892816: [12, 12, 8],
      2894892: [12, 12, 8], 4735008: [0, 52, 0], 4737096: [0, 52, 0], 5523496: [0, 52, 0],
      5787720: [0, 52, 0], 5789784: [0, 52, 0], 6576180: [0, 52, 0], 6579300: [0, 52, 0],
      7627836: [0, 52, 0], 8156272: [0, 52, 0], 8684676: [0, 52, 0], 9206864: [0, 52, 0],
      10262676: [0, 52, 0], 16041068: [0, 132, 0], 16053492: [0, 132, 0],
    },
    brightgreen: {
      1314832: [4, 4, 4], 1841160: [12, 12, 8], 1842204: [12, 12, 8], 3684408: [0, 52, 0],
      3945496: [0, 52, 0], 3946544: [0, 52, 0], 4735008: [0, 52, 0], 4737096: [0, 52, 0],
      5523496: [0, 52, 0], 5787720: [0, 52, 0], 5789784: [0, 52, 0], 6576180: [0, 52, 0],
      6579300: [0, 52, 0], 9206864: [0, 132, 0], 10262676: [0, 132, 0], 11312228: [0, 132, 0],
      12895428: [0, 132, 0], 16041068: [12, 196, 28], 16053492: [12, 196, 28],
    },
  },
}

/**
 * Resolve the authentic v1.13c per-act `pal.pl2` `textShifts` RGB triple for `color` and base Act-1 `rgbKey`.
 */
export function resolvePl2TextShiftRgb113c(
  color: D2ColorCode,
  rgbKey: number,
  act: number = 1,
): readonly [number, number, number] | undefined {
  const actNum = Math.max(1, Math.min(5, Math.trunc(act || 1)))
  if (actNum >= 2 && actNum <= 5) {
    const ov = PL2_TEXT_SHIFTS_ACT_OVERRIDES_113C[actNum as 2 | 3 | 4 | 5][color]?.[rgbKey]
    if (ov) return ov
  }
  return PL2_TEXT_SHIFTS[color]?.[rgbKey]
}

/** Size of one `DATA\GLOBAL\UI\Font\MonsterIndicators.dc6` frame (13 frames of 15x15). */
export const MONSTER_INDICATOR_CELL_SIZE_113C = 15
export const MONSTER_INDICATOR_FRAME_COUNT_113C = 13

/**
 * `font6` tinted atlases used by the first in-game panels (character sheet, hireling, party trade,
 * minimap). Under D2GL HD text `font6` keeps the DC6 blit path, so each first-use color would
 * otherwise run a synchronous `getImageData`/`putImageData` pass in the middle of a render frame
 * (Issue #1315). Build them while the loading screen is still up instead.
 */
const FONT6_PREWARM_COLORS: readonly D2ColorCode[] = ['white', 'blue', 'gold', 'black', 'red', 'tan']

/**
 * Runtime Diablo II Font Manager supporting PD2 D2GL HD Text (`hd_text = true`, `ExocetBlizzardMedium.otf` /
 * `Formal436BT.ttf` / `Chi.ttf`), 1.13c bitmap DC6 glyphs, and CJK fallback.
 */
export class D2FontRenderer {
  private metas: Record<string, FontAtlasMeta> = {}
  private images = new Map<string, HTMLImageElement | HTMLCanvasElement>()
  private tintedCache = new Map<string, HTMLCanvasElement>()
  private monsterIndicatorsImage: HTMLImageElement | HTMLCanvasElement | null = null
  private activeAct: 1 | 2 | 3 | 4 | 5 = 1
  private dataMode: UiDataMode
  private hdText: boolean
  private hdTextScale: number
  loaded = false

  constructor(
    modeOrOptions?:
      | UiDataMode
      | {
          readonly dataMode?: UiDataMode
          readonly hdText?: boolean
          readonly hdTextScale?: number
        },
  ) {
    if (typeof modeOrOptions === 'string') {
      this.dataMode = modeOrOptions
      this.hdText = modeOrOptions === 'pd2' ? PD2_D2GL_INI_CONFIG.features.hdText : false
      this.hdTextScale = PD2_D2GL_INI_CONFIG.features.hdTextScale
    } else {
      this.dataMode = modeOrOptions?.dataMode ?? 'pd2'
      this.hdText =
        modeOrOptions?.hdText ?? (this.dataMode === 'pd2' ? PD2_D2GL_INI_CONFIG.features.hdText : false)
      this.hdTextScale = modeOrOptions?.hdTextScale ?? PD2_D2GL_INI_CONFIG.features.hdTextScale
    }
  }

  /** Active data/presentation mode (`'pd2'` by default, `'113c'` for vanilla 1.13c). */
  getDataMode(): UiDataMode {
    return this.dataMode
  }

  /** Switch data/presentation mode (`'pd2'` enables D2GL HD Text by default; `'113c'` uses bitmap DC6 glyphs). */
  setDataMode(mode: UiDataMode): void {
    this.dataMode = mode
    this.hdText = mode === 'pd2' ? PD2_D2GL_INI_CONFIG.features.hdText : false
  }

  /** Whether D2GL HD Text (`hd_text = true`) vector typography is active. */
  isHdTextEnabled(): boolean {
    return this.hdText
  }

  /** Enable or disable D2GL HD Text (`hd_text` in `d2gl.ini`). */
  setHdText(enabled: boolean): void {
    this.hdText = enabled
  }

  /** Current D2GL HD Text scale multiplier (`hd_text_scale` in `d2gl.ini`, default `1.0`). */
  getHdTextScale(): number {
    return this.hdTextScale
  }

  /** Update D2GL HD Text scale multiplier (`hd_text_scale` in `d2gl.ini`). */
  setHdTextScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error(`hdTextScale must be a positive finite number, got ${String(scale)}`)
    }
    this.hdTextScale = scale
  }

  /** Resolve the D2GL font style entry (`Data/assets/atlases/{default,chi}.txt`) for `font` and `lang`. */
  getD2GlFontStyle(font: D2FontName = 'font16', lang: 'ENG' | 'CHI' = 'ENG'): D2GlFontStyleResolved {
    return resolveD2GlFontStyle(font, lang, this.hdTextScale)
  }

  /** Current act (`1..5`) selecting the active `actN/pal.pl2` `textShifts` remap table (`D2Win:0x6F8F2940`). */
  getAct(): 1 | 2 | 3 | 4 | 5 {
    return this.activeAct
  }

  /** Switch active act (`1..5`) for per-act `pal.pl2` text tinting and invalidate cached tinted atlases. */
  setAct(act: number): void {
    const clamped = Math.max(1, Math.min(5, Math.trunc(act || 1))) as 1 | 2 | 3 | 4 | 5
    if (this.activeAct === clamped) return
    this.activeAct = clamped
    this.tintedCache.clear()
  }

  /** Register or inspect the `DATA\GLOBAL\UI\Font\MonsterIndicators.dc6` sprite strip (`D2Win:0x6F8F331B`). */
  setMonsterIndicatorsImage(img: HTMLImageElement | HTMLCanvasElement | null): void {
    this.monsterIndicatorsImage = img
  }

  getMonsterIndicatorsImage(): HTMLImageElement | HTMLCanvasElement | null {
    return this.monsterIndicatorsImage
  }

  /**
   * `D2Win.dll` `0x6F8F2B40` (`sInitFontCache`): on-demand load of a raw `.tbl` metrics file into the font cache.
   */
  loadFontTblMetrics113c(font: D2FontName, tblBytes: Uint8Array, lang: D2FontLocale113c = 'ENG'): FontAtlasMeta {
    const parsed = parseFontTblMetrics(tblBytes, lang)
    const meta: FontAtlasMeta = {
      name: font,
      lineHeight: parsed.nHeight,
      capHeight: parsed.nWidth,
      atlasWidth: 0,
      atlasHeight: 0,
      glyphs: parsed.glyphs,
      sparseCodes: parsed.sparseCodes,
    }
    this.metas[font] = meta
    return meta
  }

  /** Whether font metrics or atlases are loaded. */
  isLoaded(): boolean {
    return this.loaded || Object.keys(this.metas).length > 0
  }

  /** Whether the given font metric definition is available. */
  hasFont(font: D2FontName | string): boolean {
    return font in FONT_PX_SIZE
  }

  async load(baseUrl = '/ui/fonts'): Promise<void> {
    if (typeof window === 'undefined' && typeof location === 'undefined' && !baseUrl.includes('://')) {
      return
    }
    try {
      const res = await fetch(`${baseUrl}/metrics.json`)
      if (!res.ok) {
        throw new Error(`Failed to load font metrics from ${baseUrl}/metrics.json: HTTP ${res.status}`)
      }
      this.metas = (await res.json()) as Record<string, FontAtlasMeta>
      const names = Object.keys(this.metas)
      if (names.length === 0) {
        throw new Error(`Font metrics at ${baseUrl}/metrics.json contained no font definitions`)
      }
      await Promise.all(
        names.map(
          name =>
            new Promise<void>((resolve, reject) => {
              if (typeof Image === 'undefined') {
                resolve()
                return
              }
              const img = new Image()
              img.onload = () => {
                this.images.set(name, img)
                resolve()
              }
              img.onerror = () => {
                reject(new Error(`Failed to load font image: ${baseUrl}/${name}.png`))
              }
              img.src = `${baseUrl}/${name}.png`
            }),
        ),
      )
      this.loaded = this.images.size > 0
      this.prewarmTintedAtlases()
    } catch (err) {
      if (typeof window === 'undefined' && typeof location === 'undefined') {
        return
      }
      throw err
    }
  }

  /** Build the `font6` tinted atlases whose first render would otherwise stall a frame (Issue #1315). */
  private prewarmTintedAtlases(): void {
    if (typeof document === 'undefined' || !this.images.has('font6')) return
    for (const color of FONT6_PREWARM_COLORS) this.getTintedAtlas('font6', color)
  }

  /**
   * Register or override a loaded font atlas and metric table (used by tests and offline verifiers).
   */
  setFontAtlas(
    font: D2FontName,
    imageOrMeta: HTMLImageElement | HTMLCanvasElement | FontAtlasMeta,
    maybeImage?: HTMLImageElement | HTMLCanvasElement | FontAtlasMeta,
  ): void {
    if ('glyphs' in imageOrMeta && 'atlasWidth' in imageOrMeta) {
      this.metas[font] = imageOrMeta
      if (maybeImage && !('glyphs' in maybeImage)) {
        this.images.set(font, maybeImage)
      }
    } else {
      this.images.set(font, imageOrMeta)
      if (maybeImage && 'glyphs' in maybeImage) {
        this.metas[font] = maybeImage
      }
    }
    for (const k of [...this.tintedCache.keys()]) {
      if (k.startsWith(`${font}:`)) this.tintedCache.delete(k)
    }
    this.loaded = this.images.size > 0
  }

  getFontMeta(font: D2FontName): FontAtlasMeta | undefined {
    return this.metas[font]
  }

  private getTintedAtlas(font: D2FontName, color: D2ColorCode): HTMLCanvasElement | HTMLImageElement | null {
    const baseImg = this.images.get(font)
    if (!baseImg) return null
    const key = `${font}:${color}`
    const cached = this.tintedCache.get(key)
    if (cached) return cached
    if (typeof document === 'undefined') return baseImg
    const canvas = document.createElement('canvas')
    canvas.width = baseImg.width
    canvas.height = baseImg.height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return baseImg
    ctx.drawImage(baseImg, 0, 0)

    if (typeof ctx.getImageData === 'function' && typeof ctx.putImageData === 'function') {
      try {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const d = imgData.data
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3]!
          if (a === 0) continue
          if (color === 'black') {
            d[i] = 0
            d[i + 1] = 0
            d[i + 2] = 0
            continue
          }
          const rgbKey = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!
          const mapped = resolvePl2TextShiftRgb113c(color, rgbKey, this.activeAct)
          if (mapped) {
            d[i] = mapped[0]
            d[i + 1] = mapped[1]
            d[i + 2] = mapped[2]
          } else {
            const [tr, tg, tb] = parseHexRgb(D2_PL2_TEXT_COLORS[color] ?? D2_COLOR_HEX[color])
            const maxC = Math.max(d[i]!, d[i + 1]!, d[i + 2]!)
            const lum = maxC / 255
            d[i] = Math.round(tr * lum)
            d[i + 1] = Math.round(tg * lum)
            d[i + 2] = Math.round(tb * lum)
          }
        }
        ctx.putImageData(imgData, 0, 0)
        this.tintedCache.set(key, canvas)
        return canvas
      } catch {
        // Fall through to composite operation when canvas is tainted or mock lacks pixel data
      }
    }
    ctx.globalCompositeOperation = 'source-atop'
    ctx.fillStyle = D2_COLOR_HEX[color]
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.globalCompositeOperation = 'source-over'
    this.tintedCache.set(key, canvas)
    return canvas
  }

  /**
   * Return 1.13c `.tbl[10]` font height (`D2Win.dll` `0x6F8F1E60` `GetFontHeight`).
   */
  getFontHeight113c(font: D2FontName = 'font16'): number {
    return this.metas[font]?.lineHeight || FONT_TBL_NHEIGHT_113C[font]
  }

  /**
   * Compute 1.13c lineHeight, lineAdvance (`0x6F8F2ADB`), and baseline (`0x6F8F352A`)
   * from `tbl[10]` using truncating integer division (`D2Win.dll` `0x6F8F3110`).
   */
  getFontMetrics113c(font: D2FontName = 'font16', lang: D2FontLocale113c = 'ENG'): D2FontMetricsCalculation {
    return computeFontMetrics113c(this.getFontHeight113c(font), lang)
  }

  /**
   * Return 1.13c multi-line vertical step (`(lineAdvanceMult * tbl[10]) / 10` truncated at `0x6F8F2ADB`).
   */
  getLineAdvance113c(font: D2FontName = 'font16', lang: D2FontLocale113c = 'ENG'): number {
    return this.getFontMetrics113c(font, lang).lineAdvance
  }

  /**
   * `D2Win.dll` `0x6F8F1E80` (`GetBlockHeight`): `trunc(nLines * blockHeightMult * tbl[10] / 10)`
   * multiplying `nLines` BEFORE dividing by 10.
   */
  getBlockHeight113c(nLines: number, font: D2FontName = 'font16', lang: D2FontLocale113c = 'ENG'): number {
    return computeBlockHeight113c(nLines, this.getFontHeight113c(font), lang)
  }

  /**
   * `D2Win.dll` `#10177` (`0x6F8F2700` `GetTextDimensions`):
   * Returns `{ width: measureText(text, font), height: getBlockHeight113c(nLines, font, lang) }`.
   */
  getTextDimensions113c(
    text: string,
    font: D2FontName = 'font16',
    lang: D2FontLocale113c = 'ENG',
  ): { readonly width: number; readonly height: number } {
    if (!text) return { width: 0, height: 0 }
    let lineCount = 1
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 0x0a) lineCount += 1
    }
    return {
      width: this.measureText(text, font),
      height: this.getBlockHeight113c(lineCount, font, lang),
    }
  }

  private measureGlyphCode(
    code: number,
    _font: D2FontName,
    meta: FontAtlasMeta | undefined,
    pxSize: number,
    lang: D2FontLocale113c = 'ENG',
  ): number {
    const normalized = normalizeDc6CharCode(code)
    if (meta && meta.glyphs.length > 0) {
      if (meta.sparseCodes || meta.glyphs.length > 256) {
        const rec = binarySearchGlyph113c(meta.glyphs, normalized)
        if (rec) return rec.width
      } else if (normalized < 256) {
        const rec = meta.glyphs[normalized] ?? meta.glyphs[0]
        if (rec) return rec.width
      } else if (resolveFontLocaleTuple113c(lang).usesBinarySearch && meta.glyphs[31]) {
        // Hybrid web mode still uses pxSize for unbaked CJK glyphs on 256-entry Latin atlases
        return pxSize
      }
    }
    return normalized > 255 ? pxSize : Math.round(pxSize * 0.58)
  }

  /**
   * `D2Win.dll` `#10055` (`0x6F8F2080` `GetRawWidthN`):
   * Sums glyph width byte `[rec+3]` for up to `maxChars` UTF-16 code units,
   * skipping ONLY `'\n'` (`0x0A`) and NOT stripping `'ÿc'`/`'ÿm'` (`0xFF`) escapes.
   */
  measureRawWidthN113c(text: string, maxChars: number, font: D2FontName = 'font16'): number {
    if (!text || maxChars <= 0) return 0
    const meta = this.metas[font]
    const pxSize = FONT_PX_SIZE[font]
    const limit = Math.min(maxChars, text.length)
    let total = 0
    for (let i = 0; i < limit; i += 1) {
      const code = text.charCodeAt(i)
      if (code === 0x0a) continue
      total += this.measureGlyphCode(code, font, meta, pxSize)
    }
    return total
  }

  /**
   * `D2Win.dll` `#10028` (`0x6F8F2B20` `GetRawWidth`):
   * Calls `strlen` then tail-calls `#10055` `GetRawWidthN` without stripping `'ÿc'`/`'ÿm'`.
   */
  measureRawWidth113c(text: string, font: D2FontName = 'font16'): number {
    return this.measureRawWidthN113c(text, text.length, font)
  }

  /**
   * Measure pixel width of text using authentic font tbl widths (`D2Win.dll` `0x6F8F1F20` / `0x6F8F1FB0`).
   *
   * Per `0x6F8F1F56..0x6F8F1F8C` and `0x6F8F2011..0x6F8F204B`, any `0xFF` (`ÿ`) followed by 2 characters
   * is skipped as a 3-character escape with zero advance even without `'c'` (except `ÿm<X>` / `ÿM<X>`,
   * where `Unicode::strnicmp(&s[i+1], L"m", 1) == 0` adds the width of `'m'`).
   */
  measureText(text: string, font: D2FontName = 'font16'): number {
    if (!text) return 0
    const meta = this.metas[font]
    const pxSize = FONT_PX_SIZE[font]
    let maxLine = 0
    let curLine = 0
    for (let i = 0; i < text.length; i++) {
      const rawCode = text.charCodeAt(i)
      if (rawCode === 0x0a) {
        if (curLine > maxLine) maxLine = curLine
        curLine = 0
        continue
      }
      if (rawCode === 0xff) {
        const nextChar = text[i + 1]
        if (nextChar === 'm' || nextChar === 'M') {
          curLine += this.measureGlyphCode(0x6d, font, meta, pxSize)
        }
        i += 2
        continue
      }
      curLine += this.measureGlyphCode(rawCode, font, meta, pxSize)
    }
    return curLine > maxLine ? curLine : maxLine
  }

  /**
   * Partial/caret width up to `maxChars` (`D2Win.dll` `0x6F8F20C0`..`0x6F8F214A`).
   *
   * Unlike `0x6F8F1F20` / `0x6F8F1FB0`, `0x6F8F20C0` only skips `0xFF` + `'c'` + `'0'..'6'`
   * (`0x30 <= d < 0x37`) when `i + 3 < maxChars`; `ÿc7..ÿc<` and non-`'c'` sequences are
   * measured as literal glyphs.
   */
  measureTextPartial113c(text: string, maxChars: number, font: D2FontName = 'font16'): number {
    if (!text || maxChars <= 0) return 0
    const meta = this.metas[font]
    const pxSize = FONT_PX_SIZE[font]
    let total = 0
    for (let i = 0, ebx = 3; i < maxChars && i < text.length; i++, ebx++) {
      const rawCode = text.charCodeAt(i)
      if (rawCode === 0x0a) {
        continue
      }
      if (
        ebx < maxChars &&
        rawCode === 0xff &&
        text.charCodeAt(i + 1) === 0x63 &&
        text.charCodeAt(i + 2) >= 0x30 &&
        text.charCodeAt(i + 2) < 0x37
      ) {
        i += 2
        ebx += 2
        continue
      }
      total += this.measureGlyphCode(rawCode, font, meta, pxSize)
    }
    return total
  }

  renderedWidth(
    ctx: CanvasRenderingContext2D,
    text: string,
    font: D2FontName = 'font16',
    weight?: 'bold' | 'normal' | undefined,
  ): number {
    const spans = parseColoredText(text)
    if (typeof ctx.measureText !== 'function' || (weight === undefined && this.hasAnyBlitableGlyph(font, spans))) return this.measureText(text, font)
    const pxSize = this.hdText && this.hdTextScale !== 1 ? Math.max(1, Math.round(FONT_PX_SIZE[font] * this.hdTextScale)) : FONT_PX_SIZE[font]
    ctx.save()
    const isTitleFont = font === 'font16' || font === 'font30' || font === 'font42' || font === 'fontexocet10'
    const isFormalFont = font === 'fontformal10' || font === 'fontformal11' || font === 'fontformal12' || font === 'fontingamechat'
    const weightPrefix = weight !== undefined ? (weight === 'bold' ? 'bold ' : '') : isTitleFont ? 'bold ' : ''
    const stack = weight !== undefined ? D2_FORMAL_FONT_STACK : isFormalFont ? D2_FORMAL_FONT_STACK : D2_EXOCET_FONT_STACK
    ctx.font = `${weightPrefix}${pxSize}px ${stack}`
    const width = spans.reduce((sum, span) => sum + ctx.measureText(span.text).width, 0)
    ctx.restore()
    return Math.ceil(width)
  }

  private canBlitGlyph(meta: FontAtlasMeta, rawCode: number): boolean {
    const code = normalizeDc6CharCode(rawCode)
    const g = code < 256 ? meta.glyphs[code] : undefined
    if (!g) return false
    if (code !== 0x20 && code !== 0xa0 && (g.frameW <= 0 || g.frameH <= 0)) return false
    return true
  }

  private hasAnyBlitableGlyph(font: D2FontName, spans: readonly TextSpan[]): boolean {
    if (this.hdText && font !== 'font6') return false
    if (!this.loaded || !this.images.has(font)) return false
    const meta = this.metas[font]
    if (!meta) return false
    for (const span of spans) {
      for (let i = 0; i < span.text.length; i++) {
        const code = normalizeDc6CharCode(span.text.charCodeAt(i))
        if (code !== 0x20 && code !== 0xa0 && this.canBlitGlyph(meta, code)) {
          return true
        }
      }
    }
    return false
  }

  private resolveMonsterIndicatorFrameIndex(code: number, font: D2FontName): number {
    const meta = this.metas[font]
    const g = meta ? lookupGlyph113c(meta, code) : undefined
    const rawFrame = g?.frameIdx ?? code
    if (rawFrame >= 0 && rawFrame < MONSTER_INDICATOR_FRAME_COUNT_113C) return rawFrame
    return ((rawFrame % MONSTER_INDICATOR_FRAME_COUNT_113C) + MONSTER_INDICATOR_FRAME_COUNT_113C) % MONSTER_INDICATOR_FRAME_COUNT_113C
  }

  private drawMonsterIndicatorFrame(
    ctx: CanvasRenderingContext2D,
    code: number,
    font: D2FontName,
    x: number,
    baseY: number,
  ): number {
    const meta = this.metas[font]
    const pxSize = FONT_PX_SIZE[font]
    const adv = this.measureGlyphCode(0x6d, font, meta, pxSize)
    const img = this.monsterIndicatorsImage
    if (img && typeof ctx.drawImage === 'function') {
      const frameIdx = this.resolveMonsterIndicatorFrameIndex(code, font)
      const cell = MONSTER_INDICATOR_CELL_SIZE_113C
      ctx.drawImage(
        img,
        frameIdx * cell,
        0,
        cell,
        cell,
        Math.round(x),
        Math.round(baseY - cell + 2),
        cell,
        cell,
      )
    }
    return adv
  }

  /**
   * `D2Win.dll` `#10162` (`0x6F8F1C30` `DrawClippedText`, called by `D2Client:0x6FB2BD50..0x6FB2BE43`
   * for scrolling NPC speech):
   * - Clips vertically inside `clipRect` (`D2gfx!#10074`).
   * - Skips `'ÿc<X>'` WITHOUT changing the active text color (`0x6F8F1CC7..0x6F8F1CE7`).
   * - Draws inline `'ÿm<X>'` icon glyphs from `DATA\GLOBAL\UI\Font\MonsterIndicators.dc6` (`0x6F8F1CEE..0x6F8F1D35`).
   */
  drawClippedText113c(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    clipRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null,
    options: {
      font?: D2FontName
      color?: D2ColorCode
      align?: 'left' | 'center' | 'right'
      shadow?: boolean
      lang?: D2FontLocale113c
    } = {},
  ): void {
    const font = options.font ?? 'fontformal11'
    const color = options.color ?? 'white'
    const lang = options.lang ?? 'ENG'

    // Strip `ÿc<X>` without changing color (`0x6F8F1CC7`), splitting out `ÿm<X>` indicator tokens (`0x6F8F1CEE`)
    type ClippedSeg = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'indicator'; readonly code: number }
    const segs: ClippedSeg[] = []
    let buf = ''
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 0xff && i + 1 < text.length) {
        const tag = text[i + 1]!
        if (tag === 'c' || tag === 'C') {
          i += i + 2 < text.length ? 2 : 1
          continue
        }
        if (tag === 'm' || tag === 'M') {
          if (buf.length > 0) {
            segs.push({ kind: 'text', text: buf })
            buf = ''
          }
          const code = i + 2 < text.length ? text.charCodeAt(i + 2) : 0
          segs.push({ kind: 'indicator', code })
          i += i + 2 < text.length ? 2 : 1
          continue
        }
      }
      buf += text[i]!
    }
    if (buf.length > 0) segs.push({ kind: 'text', text: buf })

    ctx.save()
    if (clipRect && typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath()
      ctx.rect(clipRect.x, clipRect.y, clipRect.w, clipRect.h)
      ctx.clip()
    }
    let curX = Math.round(x)
    const align = options.align ?? 'left'
    if (align === 'center' || align === 'right') {
      const meta = this.metas[font]
      const pxSize = FONT_PX_SIZE[font]
      const indAdv = this.measureGlyphCode(0x6d, font, meta, pxSize)
      let totalW = 0
      for (const seg of segs) {
        totalW += seg.kind === 'indicator' ? indAdv : this.measureText(seg.text, font)
      }
      curX = align === 'center' ? Math.round(x - totalW / 2) : Math.round(x - totalW)
    }
    const drawLang: 'ENG' | 'CHI' = normalizeD2LangCode113c(lang) === 9 || normalizeD2LangCode113c(lang) === 8 ? 'CHI' : 'ENG'
    for (const seg of segs) {
      if (seg.kind === 'indicator') {
        curX += this.drawMonsterIndicatorFrame(ctx, seg.code, font, curX, Math.round(y))
      } else {
        this.drawText(ctx, seg.text, curX, y, {
          font,
          color,
          align: 'left',
          ...(options.shadow !== undefined ? { shadow: options.shadow } : {}),
          lang: drawLang,
        })
        curX += this.measureText(seg.text, font)
      }
    }
    ctx.restore()
  }

  /**
   * Draw text onto a CanvasRenderingContext2D using D2GL HD Text vector typography
   * (`ExocetBlizzardMedium.otf` / `Formal436BT.ttf` / `Chi.ttf`) in `'pd2'` mode (`hd_text = true`),
   * or genuine 1.13c DC6 bitmap glyphs for ASCII/Latin in `'113c'` mode (`hd_text = false`).
   */
  drawText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    options: {
      font?: D2FontName
      color?: D2ColorCode
      align?: 'left' | 'center' | 'right'
      shadow?: boolean
      lang?: 'ENG' | 'CHI'
      hexColor?: string | undefined
      weight?: 'bold' | 'normal' | undefined
    } = {},
  ): void {
    const font = options.font ?? 'font16'
    const defaultColor = options.color ?? 'white'
    const align = options.align ?? 'left'
    const shadow = options.shadow ?? false

    if (text.includes('\n')) {
      const lang = options.lang ?? 'ENG'
      const lineStep = this.getLineAdvance113c(font, lang)
      const lines = text.split('\n')
      let carryColor: D2ColorCode = defaultColor
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const lineText = lines[lineIdx]!
        const lineSpans = parseColoredText(lineText, carryColor)
        this.drawText(ctx, lineText, x, y + lineIdx * lineStep, {
          ...options,
          color: carryColor,
        })
        if (lineSpans.length > 0) {
          carryColor = lineSpans[lineSpans.length - 1]!.color
        }
      }
      return
    }

    // Handle inline `ÿm<X>` / `ÿM<X>` MonsterIndicators.dc6 icon tokens consistently with `measureText`
    if (text.includes('\xffm') || text.includes('\xffM')) {
      const spans = parseColoredText(text, defaultColor)
      const totalW = this.measureText(text, font)
      let curX = Math.round(
        align === 'center' ? x - totalW / 2 : align === 'right' ? x - totalW : x,
      )
      const baseY = Math.round(y)
      for (const span of spans) {
        let i = 0
        let segStart = 0
        while (i < span.text.length) {
          if (
            span.text.charCodeAt(i) === 0xff &&
            (span.text[i + 1] === 'm' || span.text[i + 1] === 'M')
          ) {
            if (i > segStart) {
              const part = span.text.slice(segStart, i)
              this.drawText(ctx, part, curX, baseY, { ...options, color: span.color, align: 'left' })
              curX += this.measureText(part, font)
            }
            const code = i + 2 < span.text.length ? span.text.charCodeAt(i + 2) : 0
            curX += this.drawMonsterIndicatorFrame(ctx, code, font, curX, baseY)
            i += i + 2 < span.text.length ? 3 : 2
            segStart = i
          } else {
            i += 1
          }
        }
        if (segStart < span.text.length) {
          const tail = span.text.slice(segStart)
          this.drawText(ctx, tail, curX, baseY, { ...options, color: span.color, align: 'left' })
          curX += this.measureText(tail, font)
        }
      }
      return
    }

    let curX = Math.round(x)
    const baseY = Math.round(y)

    const spans = parseColoredText(text, defaultColor)
    const basePxSize = FONT_PX_SIZE[font]
    const pxSize = this.hdText && this.hdTextScale !== 1
      ? Math.max(1, Math.round(basePxSize * this.hdTextScale))
      : basePxSize

    ctx.save()
    const isTitleFont = font === 'font16' || font === 'font30' || font === 'font42' || font === 'fontexocet10'
    const isFormalFont = font === 'fontformal10' || font === 'fontformal11' || font === 'fontformal12' || font === 'fontingamechat'
    const useCustomVector = options.hexColor !== undefined || options.weight !== undefined
    let vectorFontApplied = false
    const applyVectorFont = (): void => {
      if (vectorFontApplied) return
      vectorFontApplied = true
      const fontStack = useCustomVector || isFormalFont ? D2_FORMAL_FONT_STACK : D2_EXOCET_FONT_STACK
      const weightPrefix = options.weight !== undefined ? (options.weight === 'bold' ? 'bold ' : '') : isTitleFont ? 'bold ' : ''
      const nextFont = `${weightPrefix}${pxSize}px ${fontStack}`
      if (ctx.font !== nextFont) ctx.font = nextFont
      if (ctx.textBaseline !== 'alphabetic') ctx.textBaseline = 'alphabetic'
    }

    if (!useCustomVector && typeof ctx.drawImage === 'function' && this.hasAnyBlitableGlyph(font, spans)) {
      const meta = this.metas[font]!
      if (align !== 'left') {
        let hybridTotal = 0
        for (const span of spans) {
          let i = 0
          while (i < span.text.length) {
            const rawCode = span.text.charCodeAt(i)
            if (this.canBlitGlyph(meta, rawCode)) {
              const code = normalizeDc6CharCode(rawCode)
              hybridTotal += meta.glyphs[code]!.width
              i++
            } else {
              let j = i + 1
              while (j < span.text.length && !this.canBlitGlyph(meta, span.text.charCodeAt(j))) {
                j++
              }
              applyVectorFont()
              hybridTotal += ctx.measureText(span.text.slice(i, j)).width
              i = j
            }
          }
        }
        if (align === 'center') curX = Math.round(x - hybridTotal / 2)
        else if (align === 'right') curX = Math.round(x - hybridTotal)
      }

      const baselineOffset = options.lang === 'CHI'
        ? Math.round(FONT_BASELINE_OFFSET[font] * (14 / 16))
        : FONT_BASELINE_OFFSET[font]
      const dstY = baseY - baselineOffset
      const shadowAtlas = shadow ? this.getTintedAtlas(font, 'black') : null
      for (const span of spans) {
        const tinted = this.getTintedAtlas(font, span.color)
        let i = 0
        while (i < span.text.length) {
          const rawCode = span.text.charCodeAt(i)
          if (this.canBlitGlyph(meta, rawCode)) {
            const code = normalizeDc6CharCode(rawCode)
            const g = meta.glyphs[code]!
            const adv = g.width
            const gx = Math.round(curX)
            if (code !== 0x20 && code !== 0xa0 && g.frameW > 0 && g.frameH > 0 && tinted) {
              if (shadow && span.color !== 'black' && shadowAtlas) {
                ctx.drawImage(
                  shadowAtlas,
                  g.x,
                  g.y,
                  g.frameW,
                  g.frameH,
                  gx + 1,
                  dstY + 1,
                  g.frameW,
                  g.frameH,
                )
              }
              ctx.drawImage(
                tinted,
                g.x,
                g.y,
                g.frameW,
                g.frameH,
                gx,
                dstY,
                g.frameW,
                g.frameH,
              )
            }
            curX += adv
            i++
          } else {
            let j = i + 1
            while (j < span.text.length && !this.canBlitGlyph(meta, span.text.charCodeAt(j))) {
              j++
            }
            applyVectorFont()
            const cjkRun = span.text.slice(i, j)
            const rx = Math.round(curX)
            if (shadow) {
              ctx.fillStyle = '#000000'
              ctx.fillText(cjkRun, rx + 1, baseY + 1)
              ctx.fillText(cjkRun, rx - 1, baseY + 1)
              ctx.fillText(cjkRun, rx + 1, baseY - 1)
            }
            ctx.save()
            if (!shadow && span.color !== 'black') {
              ctx.shadowColor = '#080604'
              ctx.shadowOffsetX = 1
              ctx.shadowOffsetY = 1
              ctx.shadowBlur = 0
            }
            ctx.fillStyle = D2_CJK_RENDER_COLORS[span.color]
            ctx.fillText(cjkRun, rx, baseY)
            ctx.restore()
            curX += ctx.measureText(cjkRun).width
            i = j
          }
        }
      }
      ctx.restore()
      return
    }

    applyVectorFont()
    if (spans.length <= 1) {
      const span = spans[0] ?? { text, color: defaultColor }
      ctx.textAlign = align
      const anchorX = Math.round(x)
      if (shadow) {
        ctx.fillStyle = '#000000'
        ctx.fillText(span.text, anchorX + 1, baseY + 1)
        ctx.fillText(span.text, anchorX - 1, baseY + 1)
        ctx.fillText(span.text, anchorX + 1, baseY - 1)
      } else if (span.color !== 'black') {
        ctx.shadowColor = '#080604'
        ctx.shadowOffsetX = 1
        ctx.shadowOffsetY = 1
        ctx.shadowBlur = 0
      }
      ctx.fillStyle = options.hexColor ?? D2_COLOR_HEX[span.color]
      ctx.fillText(span.text, anchorX, baseY)
      ctx.restore()
      return
    }

    if (align !== 'left') {
      let measuredTotal = 0
      for (const s of spans) measuredTotal += ctx.measureText(s.text).width
      if (align === 'center') curX = Math.round(x - measuredTotal / 2)
      else if (align === 'right') curX = Math.round(x - measuredTotal)
    }

    for (const span of spans) {
      if (shadow) {
        ctx.fillStyle = '#000000'
        ctx.fillText(span.text, curX + 1, baseY + 1)
        ctx.fillText(span.text, curX - 1, baseY + 1)
        ctx.fillText(span.text, curX + 1, baseY - 1)
      }
      ctx.save()
      if (!shadow && span.color !== 'black') {
        ctx.shadowColor = '#080604'
        ctx.shadowOffsetX = 1
        ctx.shadowOffsetY = 1
        ctx.shadowBlur = 0
      }
      ctx.fillStyle = options.hexColor ?? D2_COLOR_HEX[span.color]
      ctx.fillText(span.text, curX, baseY)
      ctx.restore()
      curX += ctx.measureText(span.text).width
    }
    ctx.restore()
  }
}
