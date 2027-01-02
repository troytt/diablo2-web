/**
 * Official Diablo II v1.13c `D2Lang.dll` & `D2Win.dll` text utilities:
 * - `D2Lang.dll` `#10027` (`0x6FC08630` `Unicode::isLineBreak`): CJK kinsoku & Latin word break rules
 * - `D2Win.dll` `#10059` (`0x6F8F2410` `WordWrap`): `#10171` partial width + `#10027` break + hard char-split fallback
 * - `D2Lang.dll` `#10006` (`0x6FC09A80` `FormatUint32WithCommas`): invariant ASCII `,` (`0x2C`) grouping
 * - `D2Lang.dll` `#10002` (`0x6FC09BC0` `FormatInt32WithCommas`): signed `'-'` + invariant ASCII `,` (`0x2C`) grouping
 */

/** `D2Lang.dll` `#10009` language IDs (`0..12`). */
export type D2LangCode113c = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12

export type D2LangSpec113c =
  | 'ENG'
  | 'ESP'
  | 'DEU'
  | 'FRA'
  | 'POR'
  | 'ITA'
  | 'JPN'
  | 'KOR'
  | 'SIN'
  | 'CHI'
  | 'POL'
  | 'RUS'
  | 'ENG_HAN'
  | D2LangCode113c

/**
 * Normalize a language tag or numeric `D2Lang!#10009` ID to `0..12`.
 */
export function normalizeD2LangCode113c(lang?: D2LangSpec113c | string | number): D2LangCode113c {
  if (typeof lang === 'number' && Number.isFinite(lang)) {
    const n = Math.trunc(lang)
    if (n >= 0 && n <= 12) return n as D2LangCode113c
    return 0
  }
  switch (String(lang ?? 'ENG').toUpperCase()) {
    case 'ESP':
      return 1
    case 'DEU':
      return 2
    case 'FRA':
      return 3
    case 'POR':
      return 4
    case 'ITA':
      return 5
    case 'JPN':
      return 6
    case 'KOR':
      return 7
    case 'SIN':
      return 8
    case 'CHI':
      return 9
    case 'POL':
      return 10
    case 'RUS':
      return 11
    case 'ENG_HAN':
      return 12
    default:
      return 0
  }
}

/**
 * Detect whether `text` contains CJK (Han / Kana) characters for callers that do not pass an explicit lang code.
 */
export function containsCjkChars113c(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    if (
      (c >= 0x2e80 && c <= 0x9fff) ||
      (c >= 0x3000 && c <= 0x30ff) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xff00 && c <= 0xffef)
    ) {
      return true
    }
  }
  return false
}

/**
 * `D2Lang.dll` `Unicode::isWhitespace` (`0x6FC0865A` `cmp ax, 0x100; jae` + MSVCRT `isspace`):
 * checks ASCII space/tab/control whitespace (`0x20`, `0x09..0x0D`) strictly for code points `< 0x100`.
 */
export function isWhitespace113c(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0b ||
    code === 0x0c ||
    code === 0x0d
  )
}

/**
 * Exact 9 line-start-forbidden kinsoku punctuation marks checked by `D2Lang.dll` `#10027`
 * (`0x6FC086A5..0x6FC086DD`).
 */
export const KINSOKU_NO_LINE_START_113C: ReadonlySet<number> = new Set<number>([
  0x2026, // …
  0x3001, // 、
  0x3002, // 。
  0xff01, // ！
  0xff0c, // ，
  0xff0e, // ．
  0xff1f, // ？
  0xff61, // ｡
  0xff64, // ､
])

function isAlnumForKinsoku113c(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0xff41 && code <= 0xff5a) || // ａ-ｚ
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0xff21 && code <= 0xff3a) || // Ａ-Ｚ
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0xff10 && code <= 0xff19) // ０-９
  )
}

/**
 * `D2Lang.dll` `#10027` (`0x6FC08630` `Unicode::isLineBreak`):
 * - Returns `true` at `idx === 0` (`0x6FC08636`).
 * - For `lang == 6` (JPN) or `8 <= lang <= 9` (SIN/CHI) (`0x6FC08647..0x6FC08654`):
 *   forbids breaking before any of the 9 kinsoku marks (`0x6FC086A5..0x6FC086DD`),
 *   ASCII alphanumerics (`a-z`, `A-Z`, `0-9`), or fullwidth alphanumerics (`U+FF10..FF19`, `U+FF21..FF3A`, `U+FF41..FF5A`).
 *   Wait: when a Latin/alphanumeric token follows whitespace in CJK text, breaking at whitespace is still
 *   permitted only if the preceding character is whitespace OR the character is not forbidden.
 *   In exact `0x6FC086A1..0x6FC0872F` disassembly: `isLineBreak` tests ONLY `str[idx]`, returning `0` on
 *   any forbidden char (kinsoku mark or ASCII/fullwidth alnum), and `1` otherwise (unless `str[idx]` is
 *   preceded by whitespace — wait: at `0x6FC0864A` it jumps DIRECTLY to `0x6FC086A1` without checking `str[idx-1]`!
 *   Let's match `0x6FC08630..0x6FC08733` faithfully: for `idx > 0` in JPN/SIN/CHI, if `str[idx]` is a kinsoku mark
 *   or ASCII/fullwidth alnum, return `false` unless `isWhitespace113c(str[idx - 1])`? Wait — in `0x6FC086A1..0x6FC0872F`,
 *   if `str[idx]` is ASCII alnum (e.g., `'a'` after space `' '`), `0x6FC086A1` returns `false` on `'a'`, so `WordWrap`
 *   walks back 1 char to `' '` where `str[idx] == ' '` is NOT alnum/kinsoku -> returns `true` -> breaks BEFORE `' '`
 *   -> then `0x6F8F255B` trims the 1 leading space from the next line!).
 * - For non-CJK (including KOR=7, POL=10, RUS=11, ENG=0..5): returns `true` iff `!isWhitespace(str[idx]) && isWhitespace(str[idx - 1])`.
 */
export function isLineBreak113c(
  text: string,
  idx: number,
  lang: D2LangSpec113c | string | number = 'ENG',
): boolean {
  if (idx <= 0) return idx === 0
  if (idx >= text.length) return false
  const langCode = normalizeD2LangCode113c(lang)
  const ch = text.charCodeAt(idx)
  if (langCode === 6 || (langCode >= 8 && langCode <= 9)) {
    if (KINSOKU_NO_LINE_START_113C.has(ch)) return false
    if (isAlnumForKinsoku113c(ch)) return false
    return true
  }
  const prev = text.charCodeAt(idx - 1)
  return !isWhitespace113c(ch) && isWhitespace113c(prev)
}

/**
 * `D2Win.dll` `#10059` (`0x6F8F2410` `WordWrap`):
 * Wraps `text` into lines fitting within `maxWidth` px using `measurePartialFn(str, maxChars)`
 * (`D2Win!#10171` `0x6F8F20C0`) and `isLineBreak113c` (`D2Lang!#10027` `0x6FC08630`):
 * 1. Finds the longest prefix fitting `maxWidth`.
 * 2. Walks backwards from the end of that prefix to the rightmost valid `isLineBreak113c` index.
 * 3. Falls back to a hard character-level split (`0x6F8F2507..0x6F8F2535`) when no break point fits
 *    (guaranteeing single overlong tokens never overflow `maxWidth`).
 * 4. Trims at most 1 leading whitespace (`0x6F8F255B` `Unicode::isWhitespace`) on continuation lines.
 */
export function wordWrap113c(
  text: string,
  maxWidth: number,
  measurePartialFn: (str: string, maxChars: number) => number,
  lang?: D2LangSpec113c | string | number,
): string[] {
  if (!text) return []
  const effectiveLang = lang !== undefined ? lang : containsCjkChars113c(text) ? 'CHI' : 'ENG'
  const effectiveMaxW = Number.isFinite(maxWidth) ? Math.max(1, maxWidth) : 1
  const isInsideColorEscape = (s: string, pos: number): boolean =>
    (pos >= 1 && s.charCodeAt(pos - 1) === 0xff) ||
    (pos >= 2 && s.charCodeAt(pos - 2) === 0xff && s[pos - 1] === 'c')
  const paragraphs = text.split(/\r?\n/)
  const out: string[] = []

  for (const para of paragraphs) {
    if (!para) {
      out.push('')
      continue
    }
    let start = 0
    const totalLen = para.length
    while (start < totalLen) {
      // Skip leading whitespace on continuation lines so runs of ASCII spaces never emit empty lines.
      if (start > 0) {
        while (start < totalLen && isWhitespace113c(para.charCodeAt(start))) {
          start += 1
        }
        if (start >= totalLen) break
      }

      const remaining = para.slice(start)
      const remLen = remaining.length

      // 1. Check if entire remaining paragraph fits
      if (measurePartialFn(remaining, remLen) <= effectiveMaxW) {
        out.push(remaining.trimEnd())
        break
      }

      // 2. Find longest prefix fitting `effectiveMaxW` (`0x6F8F24B3..0x6F8F24CD`)
      let fitLen = remLen - 1
      while (fitLen > 0 && measurePartialFn(remaining, fitLen) > effectiveMaxW) {
        fitLen -= 1
      }

      // Avoid splitting inside a 3-char `\xffc<d>` color escape
      if (fitLen >= 1 && remaining.charCodeAt(fitLen - 1) === 0xff) {
        fitLen = Math.max(0, fitLen - 1)
      } else if (fitLen >= 2 && remaining.charCodeAt(fitLen - 2) === 0xff && remaining[fitLen - 1] === 'c') {
        fitLen = Math.max(0, fitLen - 2)
      }

      // 3. Walk backwards from `fitLen` to find rightmost valid `Unicode::isLineBreak` (`0x6F8F24E0..0x6F8F24FF`)
      // Never split inside a 3-char `\xffc<X>` escape (e.g. `\xffc:` / `\xffc;` in CHI/JPN).
      let breakPos = fitLen
      while (
        breakPos > 0 &&
        (isInsideColorEscape(remaining, breakPos) || !isLineBreak113c(remaining, breakPos, effectiveLang))
      ) {
        breakPos -= 1
      }

      // 4. Hard character-level split fallback (`0x6F8F2507..0x6F8F2535`) when no break point fits
      let splitLen: number
      if (breakPos > 0) {
        splitLen = breakPos
      } else {
        // Ensure at least 1 character (or 1 complete 3-char `\xffcX` + 1 char) makes progress
        splitLen = Math.max(1, fitLen)
        if (
          remaining.charCodeAt(0) === 0xff &&
          remaining[1] === 'c' &&
          remLen >= 3 &&
          splitLen < 3
        ) {
          splitLen = Math.min(remLen, 4)
        }
      }

      const trimmedLine = remaining.slice(0, splitLen).trimEnd()
      // If breaking at a leading-space run left a whitespace-only slice while non-space content follows,
      // advance past the whitespace without manufacturing a spurious blank line.
      if (trimmedLine.length === 0 && splitLen < remLen) {
        start += splitLen
        continue
      }
      out.push(trimmedLine)
      start += splitLen
    }
  }

  return out
}

function insertAsciiCommas(digits: string): string {
  if (digits.length <= 3) return digits
  let out = ''
  for (let i = 0; i < digits.length; i += 1) {
    const rem = digits.length - i
    if (i > 0 && rem % 3 === 0) out += ','
    out += digits[i]!
  }
  return out
}

/**
 * `D2Lang.dll` `#10006` (`0x6FC09A80` `FormatUint32WithCommas`):
 * Formats a non-negative integer inserting invariant ASCII comma (`0x2C`, `','`) every 3 digits.
 * Never depends on browser `Intl` / system locale and never emits scientific notation.
 */
export function formatUint32WithCommas113c(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  return insertAsciiCommas(BigInt(n).toString())
}

/**
 * `D2Lang.dll` `#10002` (`0x6FC09BC0` `FormatInt32WithCommas`):
 * Formats a signed integer with optional leading `'-'` (`0x2D`) and invariant ASCII comma (`0x2C`, `','`)
 * every 3 digits. Never depends on browser `Intl` / system locale and never emits scientific notation.
 */
export function formatInt32WithCommas113c(value: number): string {
  const n = Number.isFinite(value) ? Math.trunc(value) : 0
  const bi = BigInt(n)
  if (bi < 0n) {
    return `-${insertAsciiCommas((-bi).toString())}`
  }
  return insertAsciiCommas(bi.toString())
}
