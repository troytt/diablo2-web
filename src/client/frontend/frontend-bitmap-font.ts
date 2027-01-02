/** Authentic Diablo II bitmap font measurement, glyph/CJK rendering, and line wrapping helpers. */

import { formatJoinGameDetailLines } from './flow/lobby-games-flow.ts'
import { isChiFrontendActive } from './flow/localization.ts'
import { normalizeFrontendColorIndex } from './frontend-constants.ts'
import type {
  FrontendColorIndex,
  FrontendFontName,
  FrontendRendererContext,
} from './frontend-context.ts'
import { wrapChatText113c } from '../../common/chat/chat-113c.ts'
import { wordWrap113c } from '../../common/ui/d2lang-text-113c.ts'

function getCjkFontPx(font: FrontendFontName, fallbackHeight: number): number {
  switch (font) {
    case 'font6':
      return 9
    case 'font8':
      return 11
    case 'font16':
      return 13
    case 'font24':
      return 18
    case 'font30':
      return 22
    case 'font42':
      return 30
    case 'fontexocet8':
      return 11
    case 'fontexocet10':
      return 13
    case 'fontformal10':
      return 11
    case 'fontformal11':
      return 12
    case 'fontformal12':
      return 13
    case 'fontridiculous':
      return 11
    default:
      return fallbackHeight
  }
}

function getCjkColorHex(color: FrontendColorIndex, isMultiplyButton: boolean): string {
  if (isMultiplyButton && color === 0) {
    // D2Win.dll Button_DrawText (0x6f8ef94e) draws fontexocet10 / fontridiculous with color=0
    // and blendMode=4 (multiply). In sky/pal.pl2, the glyph core is palette index 15 = #0c0c08,
    // producing engraved black text on stone buttons (matching ASCII "BATTLE.NET", "II", etc.).
    return '#0c0c08'
  }
  switch (color) {
    case 0:
      return '#d8d8d8' // sky/pal.pl2 c0 white (indices 31=#c4c4c4, 32=#f4f4f4)
    case 1:
      return '#c45454' // sky/pal.pl2 c1 red (index 32=#c45454)
    case 2:
      return '#18fc00' // sky/pal.pl2 c2 green (index 32=#18fc00)
    case 3:
      return '#6478d0' // sky/pal.pl2 c3 blue (index 32=#6478d0)
    case 4:
      return '#c0a080' // sky/pal.pl2 c4 gold (indices 31=#ac9c64, 32=#c0a080)
    case 5:
      return '#646464' // sky/pal.pl2 c5 gray (index 32=#646464)
    case 6:
      return '#000000' // sky/pal.pl2 c6 black (index 31=#000000)
    case 7:
      return '#d8b864' // sky/pal.pl2 c7 tan (index 32=#d8b864)
    case 8:
      return '#d08420' // sky/pal.pl2 c8 orange (index 32=#d08420)
    case 9:
      return '#fce874' // sky/pal.pl2 c9 yellow (index 32=#fce874)
    case 10:
      return '#186408' // sky/pal.pl2 c10 dark green (index 31=#186408)
    case 11:
      return '#a420fc' // sky/pal.pl2 c11 purple (index 31=#a420fc)
    case 12:
      return '#287c14' // sky/pal.pl2 c12 medium green (index 31=#287c14)
  }
}

/**
 * Measure pixel width of a single line of text in the specified D2 bitmap font
 * (`D2Win.dll` `0x6F8F1FB0`: any `0xFF` + 2 chars skipped, except `ÿm<X>`/`ÿM<X>` which adds width of `'m'`).
 * Fails fast if font metrics or glyph metrics are missing (`#709`).
 */
export function measureBitmapText(renderer: FrontendRendererContext, text: string, font: FrontendFontName): number {
  const meta = renderer.fontMetas[font]
  if (!meta) {
    throw new Error(`Missing bitmap font metrics for "${font}"`)
  }
  const cjkAdvance = getCjkFontPx(font, meta.lineHeight)
  let width = 0
  for (let i = 0; i < text.length; i++) {
    const rawCode = text.charCodeAt(i)
    if (rawCode === 0x0a) continue
    if (rawCode === 0xff) {
      const nextChar = text[i + 1]
      if (nextChar === 'm' || nextChar === 'M') {
        const gm = meta.glyphs[0x6d]
        if (gm) width += gm.width
      }
      i += 2
      continue
    }
    if (rawCode > 0xff) {
      width += cjkAdvance
      continue
    }
    const code = rawCode & 0xff
    const g = meta.glyphs[code]
    if (!g) {
      throw new Error(`Missing glyph metric for charCode ${code} in font "${font}"`)
    }
    width += g.width
  }
  return width
}

/**
 * `D2Win.dll` `#10055` (`0x6F8F2080` `GetRawWidthN`): sums glyph widths for up to `maxChars`
 * skipping ONLY `'\n'` (`0x0A`) and NOT stripping `'ÿc'`/`'ÿm'` escapes.
 */
export function measureBitmapTextRawN113c(renderer: FrontendRendererContext, text: string, maxChars: number, font: FrontendFontName): number {
  if (!text || maxChars <= 0) return 0
  const meta = renderer.fontMetas[font]
  if (!meta) return 0
  const cjkAdvance = getCjkFontPx(font, meta.lineHeight)
  const limit = Math.min(maxChars, text.length)
  let width = 0
  for (let i = 0; i < limit; i++) {
    const rawCode = text.charCodeAt(i)
    if (rawCode === 0x0a) continue
    if (rawCode > 0xff) {
      width += cjkAdvance
      continue
    }
    const g = meta.glyphs[rawCode & 0xff] ?? meta.glyphs[0]
    if (g) width += g.width
  }
  return width
}

/**
 * `D2Win.dll` `#10028` (`0x6F8F2B20` `GetRawWidth`): raw width without stripping `'ÿc'`/`'ÿm'`.
 */
export function measureBitmapTextRaw113c(renderer: FrontendRendererContext, text: string, font: FrontendFontName): number {
  return renderer.measureBitmapTextRawN113c(text, text.length, font)
}

/**
 * `D2Win.dll` `#10171` (`0x6F8F20C0` `GetWidthPartial`): skips `ÿc0..ÿc6` only when `i + 3 < maxChars`.
 */
export function measureBitmapTextPartial113c(renderer: FrontendRendererContext, text: string, maxChars: number, font: FrontendFontName): number {
  if (!text || maxChars <= 0) return 0
  const meta = renderer.fontMetas[font]
  if (!meta) return 0
  const cjkAdvance = getCjkFontPx(font, meta.lineHeight)
  const limit = Math.min(maxChars, text.length)
  let width = 0
  for (let i = 0, ebx = 3; i < limit; i++, ebx++) {
    const rawCode = text.charCodeAt(i)
    if (rawCode === 0x0a) continue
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
    if (rawCode > 0xff) {
      width += cjkAdvance
      continue
    }
    const g = meta.glyphs[rawCode & 0xff] ?? meta.glyphs[0]
    if (g) width += g.width
  }
  return width
}

/**
 * Draw a single line or multi-line (`\n`) string using pre-baked colored DC6 bitmap font atlases.
 * Fails fast if font metrics or atlas image are missing (`#709`).
 */
export function drawBitmapText(
  renderer: FrontendRendererContext,
  text: string,
  x: number,
  y: number,
  options: {
    font?: FrontendFontName
    color?: FrontendColorIndex | number
    align?: 'left' | 'center' | 'right'
    vAlign?: 'top' | 'middle'
    lineGap?: number
    blendMode?: GlobalCompositeOperation
    /** Image key of a font atlas baked with another palette (same glyph layout as `fonts/<font>-c<color>.png`). */
    atlasKey?: string
  } = {},
): void {
  const font = options.font ?? 'font16'
  let activeColor: FrontendColorIndex = normalizeFrontendColorIndex(options.color)
  const align = options.align ?? 'left'
  const vAlign = options.vAlign ?? 'top'
  const meta = renderer.fontMetas[font]
  let atlas = renderer.images.get(options.atlasKey ?? `fonts/${font}-c${activeColor}.png`)
  if (!meta || !atlas) {
    throw new Error(
      `Missing bitmap font atlas or metrics for "${font}" color ${activeColor}${options.atlasKey ? ` (${options.atlasKey})` : ''}`,
    )
  }

  const lines = text.split('\n')
  const frameH = meta.glyphs[65]?.frameH || meta.lineHeight
  const stepY = options.lineGap ?? Math.max(meta.lineHeight, Math.round(frameH * 0.78))
  const totalBlockH = frameH + (lines.length - 1) * stepY
  let curY = vAlign === 'middle' ? Math.round(y - totalBlockH / 2) : Math.round(y)
  const cjkAdvance = getCjkFontPx(font, meta.lineHeight)
  const isMultiplyBtn = options.blendMode === 'multiply'

  if (options.blendMode) {
    renderer.ctx.save()
    renderer.ctx.globalCompositeOperation = options.blendMode
  }

  let hasCjk = false
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0xff) {
      hasCjk = true
      break
    }
  }
  const cjkCanFill = hasCjk && typeof renderer.ctx.fillText === 'function'
  let cjkPrimaryFill = cjkCanFill ? getCjkColorHex(activeColor, isMultiplyBtn) : ''
  const cjkMidOffset = font === 'fontformal12' ? 20 : Math.round(frameH * 0.54)
  if (cjkCanFill) {
    renderer.ctx.save()
    renderer.ctx.font = `bold ${cjkAdvance}px "SimSun", "NSimSun", "Songti SC", "Noto Serif SC", "Microsoft YaHei", sans-serif`
    renderer.ctx.textAlign = 'left'
    renderer.ctx.textBaseline = 'middle'
  }

  for (const line of lines) {
    const lineW = renderer.measureBitmapText(line, font)
    let curX = Math.round(x)
    if (align === 'center') curX = Math.round(x - lineW / 2)
    else if (align === 'right') curX = Math.round(x - lineW)

    for (let i = 0; i < line.length; i++) {
      const rawCode = line.charCodeAt(i)
      if (rawCode === 0xff && line[i + 1] === 'c') {
        if (i + 2 < line.length) {
          activeColor = normalizeFrontendColorIndex(line.charCodeAt(i + 2) - 48)
          i += 2
        } else {
          activeColor = 0
          i += 1
        }
        if (!options.atlasKey) {
          const nextAtlas = renderer.images.get(`fonts/${font}-c${activeColor}.png`)
          if (!nextAtlas) {
            throw new Error(
              `Missing bitmap font atlas or metrics for "${font}" color ${activeColor}`,
            )
          }
          atlas = nextAtlas
        }
        if (cjkCanFill) {
          cjkPrimaryFill = getCjkColorHex(activeColor, isMultiplyBtn)
        }
        continue
      }
      if (rawCode > 0xff) {
        if (cjkCanFill) {
          const ch = line[i]!
          const midY = curY + cjkMidOffset
          if (options.blendMode) {
            renderer.ctx.globalCompositeOperation = 'source-over'
          }
          if (isMultiplyBtn) {
            // Emulate fontexocet10/fontridiculous bottom-right 1px highlight (index 31=#c4c4c4)
            // with engraved black interior (index 15=#0c0c08) on stone buttons
            renderer.ctx.shadowColor = 'rgba(220, 216, 208, 0.35)'
            renderer.ctx.shadowOffsetX = 1
            renderer.ctx.shadowOffsetY = 1
            renderer.ctx.shadowBlur = 0
            renderer.ctx.fillStyle = cjkPrimaryFill
            renderer.ctx.fillText(ch, curX, midY)
          } else {
            renderer.ctx.fillStyle = '#080604'
            renderer.ctx.fillText(ch, curX + 1, midY + 1)
            renderer.ctx.fillStyle = cjkPrimaryFill
            renderer.ctx.fillText(ch, curX, midY)
          }
          if (options.blendMode) {
            renderer.ctx.globalCompositeOperation = options.blendMode
          }
        }
        curX += cjkAdvance
        continue
      }
      const code = rawCode & 0xff
      const g = meta.glyphs[code]
      if (!g) {
        throw new Error(`Missing glyph metric for charCode ${code} in font "${font}"`)
      }
      if (code !== 32 && g.frameW > 0 && g.frameH > 0) {
        renderer.ctx.drawImage(atlas, g.x, g.y, g.frameW, g.frameH, curX, curY, g.frameW, g.frameH)
      }
      curX += g.width
    }
    curY += stepY
  }

  if (cjkCanFill) {
    renderer.ctx.restore()
  }
  if (options.blendMode) {
    renderer.ctx.restore()
  }
}

/**
 * Word-wrap text to `maxWidth` pixels and draw each line using `drawBitmapText`.
 */
export function drawWrappedBitmapText(
  renderer: FrontendRendererContext,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  options: {
    font?: FrontendFontName
    color?: FrontendColorIndex
    align?: 'left' | 'center'
    lineStep?: number
    /** Keep at most this many lines; the last kept line ends with '...' when text was cut. */
    maxLines?: number
  } = {},
): void {
  const font = options.font ?? 'font16'
  const lines = renderer.wrapText(text, maxWidth, font)
  if (options.maxLines !== undefined && lines.length > options.maxLines) {
    lines.length = Math.max(1, options.maxLines)
    lines[lines.length - 1] = `${lines[lines.length - 1]!} ...`
  }

  const meta = renderer.fontMetas[font]
  const step = options.lineStep ?? ((meta?.lineHeight ?? 14) + 3)
  for (let i = 0; i < lines.length; i++) {
    renderer.drawBitmapText(lines[i]!, x, y + i * step, {
      font,
      color: options.color ?? 0,
      align: options.align ?? 'center',
    })
  }
}

export function wrapText(renderer: FrontendRendererContext, text: string, maxWidth: number, font: FrontendFontName = 'font16'): string[] {
  const lang = isChiFrontendActive() ? 'CHI' : undefined
  return wordWrap113c(
    text,
    maxWidth,
    (str, maxChars) => renderer.measureBitmapTextPartial113c(str, maxChars, font),
    lang,
  )
}

export function getTermsWrappedLines(renderer: FrontendRendererContext): string[] {
  const raw = renderer.manifest ? (renderer.getLocalizedStrings().termsOfUseText ?? '') : ''
  if (!raw) return []
  return renderer.wrapText(raw, 515, 'fontformal12')
}

export function getWrappedLobbyChatLines(renderer: FrontendRendererContext): Array<{ readonly text: string; readonly color: FrontendColorIndex }> {
  const messages = renderer.state.chatMessages
  const entries = renderer.state.chatEntries
  const entryOffset = messages.length - entries.length
  const out: Array<{ readonly text: string; readonly color: FrontendColorIndex }> = []
  const measure = (s: string) =>
    renderer.measureBitmapText(s.replace(/\xffc[\s\S]/g, ''), 'fontformal11')
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    const entry = i >= entryOffset ? entries[i - entryOffset] : undefined
    const msgColor: FrontendColorIndex =
      entry && entry.text === msg && entry.color !== undefined
        ? normalizeFrontendColorIndex(entry.color)
        : 0
    const wrapped = wrapChatText113c(msg, measure, 344, msgColor, 6)
    if (wrapped.length === 0) {
      out.push({ text: msg, color: msgColor })
    } else {
      for (const w of wrapped) {
        out.push({ text: w.text, color: msgColor })
      }
    }
  }
  return out
}

export function getTermsMaxScrollLine(renderer: FrontendRendererContext): number {
  const lines = getTermsWrappedLines(renderer)
  const visibleLines = 18
  return Math.max(0, lines.length - visibleLines)
}

/**
 * Format and word-wrap the right-hand Game Details lines (`D2Multi.dll` `0x6f9e3280` & `0x6f9ea780`)
 * to fit inside the `w = 143` details box (`x = 609..752`) using `fontformal10`.
 */
export function getWrappedJoinGameDetailLines(renderer: FrontendRendererContext): readonly {
  readonly text: string
  readonly color: FrontendColorIndex
}[] {
  if (!renderer.state.selectedGameInfo || !renderer.manifest) return []
  const sRecord = renderer.getLocalizedStrings()
  const rawLines = formatJoinGameDetailLines(renderer.state.selectedGameInfo, sRecord)
  const wrapped: { readonly text: string; readonly color: FrontendColorIndex }[] = []
  const maxWidth = 140
  for (const entry of rawLines) {
    const color = normalizeFrontendColorIndex(entry.color)
    if (entry.text.length === 0) {
      wrapped.push({ text: '', color })
      continue
    }
    const entryLines = renderer.wrapText(entry.text, maxWidth, 'fontformal10')
    for (const ln of entryLines) {
      wrapped.push({ text: ln, color })
    }
  }
  return wrapped
}
