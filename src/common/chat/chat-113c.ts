/**
 * Authentic Diablo II: Lord of Destruction v1.13c In-Game Chat & Message System
 * Ground-Truth Implementation (`D2Client.dll` `UI\Msg.cpp` `0x6fb2ac90..0x6fb2fbde`).
 *
 * Covers:
 * - Top-left real-time chat & event stream overlay (`0x6fb2b730` `MSG_DrawChatOverlay`,
 *   `0x6fb2d850` `MSG_AddChatLine`): 10,000 ms (`0x2710`) TTL, word-wrapping up to 6 lines
 *   per message, max 18 active lines (`0x12`), portrait-aware Y offset (`20` vs `95`),
 *   left-panel-aware X offset (`15` vs `screenWidth / 2 + 15`) and wrap width (`screenWidth - 70` vs `300`).
 * - Unit overhead speech bubbles (`!text`, `0x6fb2b470`, `0x6fb2dc00`, `0x6fb2ca40`, `0x6fb2af20`):
 *   10,000 ms (`0x2710`) TTL, 180px (`0xB4`) wrap width, centered box above unit head,
 *   and up to 16-rect overlap avoidance.
 * - `S2C 0x26` (`0x6fb2dee0` `MSG_Packet0x26_Chat`) & `S2C 0x5A` (`0x6fb2e200` `MSG_Packet0x5A_EventMessage`
 *   + `0x6fb2cfc0` `MSG_FormatPartyEventMessage`) multilingual `.tbl` string formatting.
 * - 1.13c in-game chat input bar command parser (`!text`, `%target msg`, `/w`, `/whisper`, `/msg`,
 *   `/r`, `/reply`, `/clear`, `/fps`, `/players N`).
 */

import { resolveTblKey } from '../data/canonical-tbl-strings.ts'
import { isLineBreak113c, KINSOKU_NO_LINE_START_113C } from '../ui/d2lang-text-113c.ts'

const STORM_WIN1252_CODEPOINT_TO_BYTE: ReadonlyMap<number, number> = new Map<number, number>([
  [0x20ac, 0x80],
  [0x0081, 0x81],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x008d, 0x8d],
  [0x017d, 0x8e],
  [0x008f, 0x8f],
  [0x0090, 0x90],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x009d, 0x9d],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
])

let cachedGbkFatalDecoder: TextDecoder | null | undefined

function getGbkFatalDecoder(): TextDecoder | null {
  if (cachedGbkFatalDecoder !== undefined) return cachedGbkFatalDecoder
  try {
    cachedGbkFatalDecoder = new TextDecoder('gbk', { fatal: true })
  } catch {
    cachedGbkFatalDecoder = null
  }
  return cachedGbkFatalDecoder
}

/**
 * Unwraps a `Storm.dll!#912` (`0x6fc25b50`) Windows-1252-widened GBK string (such as `"ÄãÊÇ£¿"`)
 * back into its decoded GBK text (`"你是？"`).
 */
export function unwrapStormWin1252GbkString(text: string): string {
  if (!text) return text
  const out = new Uint8Array(text.length)
  let hasNonAscii = false
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i)
    if (cp < 0x80) {
      out[i] = cp
    } else if (cp >= 0xa0 && cp <= 0xff) {
      out[i] = cp
      hasNonAscii = true
    } else {
      const mapped = STORM_WIN1252_CODEPOINT_TO_BYTE.get(cp)
      if (mapped === undefined) return text
      out[i] = mapped
      hasNonAscii = true
    }
  }
  if (!hasNonAscii) return text
  const decoder = getGbkFatalDecoder()
  if (!decoder) return text
  try {
    const decoded = decoder.decode(out)
    let gb2312 = 0
    let otherNonAscii = 0
    let i = 0
    while (i < out.length) {
      const b1 = out[i]!
      if (b1 < 0x80) {
        i++
        continue
      }
      if (i + 1 >= out.length) {
        otherNonAscii++
        break
      }
      const b2 = out[i + 1]!
      if (((b1 >= 0xa1 && b1 <= 0xa9) || (b1 >= 0xb0 && b1 <= 0xf7)) && b2 >= 0xa1 && b2 <= 0xfe) {
        gb2312++
      } else {
        otherNonAscii++
      }
      i += 2
    }
    if (gb2312 > 0 && otherNonAscii === 0) {
      return decoded
    }
  } catch {
    // Not a valid GBK sequence
  }
  return text
}

// ─── 1.13c Binary Ground-Truth Constants (`D2Client.dll` `UI\Msg.cpp`) ───────

/**
 * `D2Win.dll` `#10159` (`0x6F8F1880` `IsPrintableChar`):
 * Explicitly rejects `0xFF` (`'ÿ'`, inline color escape sentinel) and checks the 8-DWORD
 * printable bitmask at `0x6F8FC5C0`:
 *   - Permits Latin-1 `0x20..0x7E`, `0x91..0x92`, `0xA0..0xFE`.
 *   - Rejects C0 `0x00..0x1F`, DEL/C1 `0x7F..0x90`, `0x93..0x9F`, and `0xFF`.
 *   - Retains Unicode `>= 0x100` (CJK / IME characters).
 */
const D2WIN_PRINTABLE_MASK_113C = [
  0x00000000,
  0xffffffff,
  0xffffffff,
  0x7fffffff,
  0x00060000,
  0xffffffff,
  0xffffffff,
  0xffffffff,
] as const

export function isPrintableChar113c(chOrCode: string | number): boolean {
  const code = typeof chOrCode === 'number' ? chOrCode : chOrCode.length > 0 ? chOrCode.charCodeAt(0) : -1
  if (code < 0) return false
  if (code >= 0x100) return true
  if (code === 0xff) return false
  const word = D2WIN_PRINTABLE_MASK_113C[code >>> 5] ?? 0
  return ((word >>> (code & 31)) & 1) === 1
}

/**
 * Strips any character rejected by `D2Win.dll` `#10159` (`0x6F8F1880` `IsPrintableChar`),
 * preventing `0xFF` (`ÿc<N>`) color-escape spoofing and C0/C1 control-char injection
 * across in-game chat and frontend editboxes.
 */
export function sanitizePrintableText113c(text: string): string {
  if (!text) return ''
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const code = ch.charCodeAt(0)
    if (isPrintableChar113c(code)) {
      out += ch
    }
  }
  return out
}

/** `0x6fb2b7b1` (`CMP EDX, 0x2710`): Top-left chat stream line lifetime = 10,000 ms. */
export const CHAT_LINE_TTL_MS = 10_000
export const CHAT_OVERLAY_TTL_MS = CHAT_LINE_TTL_MS

/**
 * Lifetime of a unit overhead message in draw frames, `D2Common.dll #10454` (`0x6FD68280`):
 * `strlen == 0` creates nothing (`0x6FD68299`); a length of `0xFF` or more is cut to `0xFE`
 * (`0x6FD682A1..0x6FD682AF`); the struct stores `len * 8 + 0x7D` (`0x6FD682CE..0x6FD682D5`) and
 * `duration + startFrame` (`0x6FD682D7..0x6FD682DD`).
 */
export function overheadSpeechDurationFrames113c(byteLength: number): number {
  const len = byteLength >= 0xff ? 0xfe : byteLength
  return len * 8 + 0x7d
}

/**
 * The start frame is `[0x6FBC3ACE]`, which `D2Client.dll 0x6FB2EA90` increments once per call
 * (`0x6FB2EA92..0x6FB2EA9C`); its only caller is the UI draw pass (`0x6FB73D8C`). The message is freed
 * once that counter passes the stored end (`0x6FB2CA53..0x6FB2CA5E`). The unit is therefore drawn
 * frames. The 40 ms below is the nominal 25 frames per second of the game loop; the DLL itself holds no
 * millisecond value for this.
 */
export const OVERHEAD_SPEECH_FRAME_MS = 40

export function overheadSpeechTtlMs113c(byteLength: number): number {
  return overheadSpeechDurationFrames113c(byteLength) * OVERHEAD_SPEECH_FRAME_MS
}

/**
 * Byte length of an overhead chat line as `#10454` sees it (a narrow string). ASCII is exact. For other
 * characters this counts one byte up to U+00FF and two above, i.e. the Windows-1252 / double-byte form
 * the chat wire text is decoded from; that mapping is this client's, not something read from the DLL.
 */
export function overheadSpeechByteLength113c(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) n += text.charCodeAt(i) < 0x100 ? 1 : 2
  return n
}

/** `0x6fb2da7c` (`CMP EDI, 0x12`): Maximum active wrapped lines in top-left overlay = 18. */
export const CHAT_OVERLAY_MAX_ACTIVE_LINES = 18

/** `0x6fb2da4d`: Maximum wrapped lines generated by a single chat message = 6. */
export const CHAT_MESSAGE_MAX_WRAPPED_LINES = 6
export const CHAT_OVERLAY_MAX_LINES_PER_MESSAGE = CHAT_MESSAGE_MAX_WRAPPED_LINES

/** `0x6fb2db7e` (`CMP DWORD PTR [0x6fbb3870], 0x80`): Persistent Message Log capacity = 128. */
export const MESSAGE_LOG_MAX_ENTRIES = 128

/** Maximum visible wrapped lines inside the `M` Message Log panel viewport = 16. */
export const MSG_LOG_MAX_VISIBLE_LINES = 16

/** `0x6fb2b80f` (`MOV EBX, 0x0F`): Base X coordinate for top-left chat overlay = 15px. */
export const CHAT_OVERLAY_START_X = 15

/** `0x6fb2b83e` (`MOV EAX, 0x14`): Base Y coordinate when no top-left portraits exist = 20px. */
export const CHAT_OVERLAY_START_Y_NO_PORTRAITS = 20

/** `0x6fb2b843` (`MOV EAX, 0x5F`): Shifted Y coordinate below party/merc/summon portraits = 95px. */
export const CHAT_OVERLAY_START_Y_WITH_PORTRAITS = 95

/** `0x6fb2ba32` (`ADD EAX, 0x0F`): Vertical line advance per active chat line = 15px. */
export const CHAT_OVERLAY_LINE_HEIGHT_PX = 15
export const CHAT_OVERLAY_LINE_HEIGHT = CHAT_OVERLAY_LINE_HEIGHT_PX

/** `0x6fb2d987` (`LEA EAX, [ECX - 0x46]`): Full-screen chat wrap margin (`screenWidth - 70`). */
export const CHAT_OVERLAY_WRAP_MARGIN_PX = 70

/** `0x6fb2d97b` (`MOV EAX, 0x12C`): Chat wrap width when a left or right panel is open = 300px. */
export const CHAT_OVERLAY_PANEL_OPEN_WRAP_WIDTH_PX = 300

/** `0x6fb2ca8d` (`PUSH 0xB4`): Maximum text wrap width inside a unit overhead speech bubble = 180px. */
export const OVERHEAD_BUBBLE_MAX_WRAP_WIDTH_PX = 180
export const OVERHEAD_BUBBLE_MAX_WIDTH = OVERHEAD_BUBBLE_MAX_WRAP_WIDTH_PX

/** `0x6fb2ca40`: Vertical line advance inside a unit overhead speech bubble = 15px. */
export const OVERHEAD_BUBBLE_LINE_HEIGHT_PX = 15

/** `0x6fb2cb1a`: Horizontal padding (`boxW = maxLineWidth + 20`) for unit overhead bubble. */
export const OVERHEAD_BUBBLE_PADDING_X = 20

/** `0x6fb2cb26`: Vertical padding (`boxH = lineCount * 15 + 6`) for unit overhead bubble. */
export const OVERHEAD_BUBBLE_PADDING_Y = 6

/** `0x6fb2cb38`: Vertical anchor offset above unit screen Y (`unitScreenY - 50`). */
export const OVERHEAD_BUBBLE_ANCHOR_OFFSET_Y = 50

/** `0x6fb2af34` (`CMP EDX, 0x10`): Max tracked overhead bubble rects for overlap avoidance = 16. */
export const OVERHEAD_BUBBLE_MAX_TRACKED_RECTS = 16

/** `0x6fb2b249` (`CMP EBX, 0x0A`): Maximum wrapped lines rendered inside an overhead speech bubble = 10. */
export const OVERHEAD_BUBBLE_MAX_LINES = 10

/** `0x6fb2dd59..0x6fb2dd60`: Maximum character length for unit overhead speech = 199 (`0xC7`). */
export const OVERHEAD_BUBBLE_MAX_CHARS_113C = 199

/**
 * `0x6fb2b240` (`MSG_DrawOverheadBubbleAt`, `0x6FB2B2CD: lea edx, [eax+ecx*1+0x12]`):
 * First line Y offset inside the overhead speech bubble = `18` (`0x12`).
 */
export const OVERHEAD_BUBBLE_BASELINE_OFFSET_Y = 18

/** 1.13c in-game chat editbox / buffer limit (`D2Client.dll 0x6FB20CA5..0x6FB20CB5`: 0xFF = 255). */
export const CHAT_INPUT_MAX_CHARS = 255

/** 1.13c Battle.net lobby chat editbox character limit (`D2Multi.dll 0x6f9de2c7` / `0x6f9dd8c1`, `0xC8` via `D2Win.dll #10202`). */
export const LOBBY_CHAT_INPUT_MAX_CHARS = 200

/** 1.13c Battle.net lobby slash-command history ring capacity (`D2Multi.dll 0x6f9db0c0` `0x0A`, buffer `0x6fa092b8`). */
export const LOBBY_CHAT_HISTORY_MAX_ENTRIES = 10

/** 1.13c numeric color index (0..12) to `D2ColorCode` name mapping. */
export const D2_COLOR_INDEX_TO_NAME: Readonly<Record<number, string>> = {
  0: 'white',
  1: 'red',
  2: 'green',
  3: 'blue',
  4: 'gold',
  5: 'gray',
  6: 'black',
  7: 'tan',
  8: 'orange',
  9: 'yellow',
  10: 'darkgreen',
  11: 'purple',
  12: 'darkgreen',
} as const

// ─── TBL Lookup & Printf Formatting ──────────────────────────────────────────

/**
 * Resolves a 1.13c global string table index (`D2Lang_10003` convention):
 * - `0 .. 9999`     -> `string#<index>` (`d2data.mpq`)
 * - `10000 .. 19999` -> `patchstring#<index - 10000>` (`Patch_D2.mpq`)
 * - `>= 20000`      -> `expansionstring#<index - 20000>` (`d2exp.mpq`)
 */
export function resolveChatTblIndex(globalIdx: number, lang: 'ENG' | 'CHI' = 'CHI'): string {
  let key: string
  if (globalIdx >= 20_000) {
    key = `expansionstring#${globalIdx - 20_000}`
  } else if (globalIdx >= 10_000) {
    key = `patchstring#${globalIdx - 10_000}`
  } else {
    key = `string#${globalIdx}`
  }
  return resolveTblKey(key, lang) ?? resolveTblKey(key, 'ENG') ?? ''
}

/**
 * Resolves unit overhead speech bubble text per `D2Client.dll`:
 * - `0x6fb2dc00` (`MSG_DrawPlayerOverhead`): Player overhead text prefixed with `0xFF, 0xFF` (`"ÿÿ<id>"`)
 *   resolves `D2Lang_GetStringByIndex(id)` (`1069..1295`, `21895..22037`, `10916`, `21894`).
 *   Otherwise player `!text` overhead chat is rendered as literal text.
 * - `0x6fb2daa0` (`MSG_DrawMonsterOrObjectOverhead`) & `D2Game.dll` `0x6fc8da80` (`OBJECTS_OperateFn_Shrine`):
 *   Monster (`unitType === 1` / `'monster'`) and Object (`unitType === 2` / `'object'`, e.g., Shrines sending
 *   `sprintf("%i", bInteractType + 3683)` = `"3683".."3705"`) store decimal `.tbl` string indices in `pHoverText`
 *   and resolve them via `atoi` + `D2Lang_GetStringByIndex(nStrId)` (`0 < nStrId < 0xFFFF`).
 */
/**
 * `D2Client.dll 0x6FB2DCF0..0x6FB2DD18`: exact 4-range whitelist for player overhead
 * `'ÿÿ<strId>'` (`0xFF 0xFF`) `.tbl` lookup (`D2Lang.#10003`):
 * - `[0x42D .. 0x50F]` (`1069 .. 1295`)
 * - `[0x5587 .. 0x5615]` (`21895 .. 22037`)
 * - `0x2AA4` (`10916`)
 * - `0x5586` (`21894`)
 */
export function isPlayerOverheadWhitelistedStrId113c(strId: number): boolean {
  return (
    (strId >= 0x42d && strId <= 0x50f) ||
    (strId >= 0x5587 && strId <= 0x5615) ||
    strId === 0x2aa4 ||
    strId === 0x5586
  )
}

export function resolveOverheadBubbleText113c(
  rawText: string,
  unitType?: string | number | undefined,
  lang: 'ENG' | 'CHI' = 'CHI',
): string {
  if (!rawText) return ''
  const trimmed = rawText.trim()
  if (!trimmed) return ''

  const cap199 = (s: string): string =>
    s.length > OVERHEAD_BUBBLE_MAX_CHARS_113C ? s.slice(0, OVERHEAD_BUBBLE_MAX_CHARS_113C) : s

  // 0x6fb2dc00: player voice-wheel / CJK voice subtitle ("ÿÿ<decimal>"), strictly 4-range whitelisted.
  if (
    trimmed.length > 2 &&
    (trimmed.charCodeAt(0) === 0xff || trimmed.charCodeAt(0) === 0xfffd) &&
    (trimmed.charCodeAt(1) === 0xff || trimmed.charCodeAt(1) === 0xfffd)
  ) {
    const idStr = trimmed.slice(2).trim()
    if (/^\d+$/.test(idStr)) {
      const strId = Number.parseInt(idStr, 10)
      if (isPlayerOverheadWhitelistedStrId113c(strId)) {
        const resolved = resolveChatTblIndex(strId, lang)
        return resolved ? cap199(resolved) : ''
      }
    }
  }

  // 0x6fb2daa0: monster (1) & object (2, e.g. Shrines) decimal .tbl string index
  const normUnit =
    typeof unitType === 'string' ? unitType.split(':')[0]!.trim().toLowerCase() : unitType
  const isPlayerUnit = normUnit === 0 || normUnit === 'player'
  if (!isPlayerUnit && /^\d+$/.test(trimmed)) {
    const strId = Number.parseInt(trimmed, 10)
    if (strId > 0 && strId < 0xffff) {
      const resolved = resolveChatTblIndex(strId, lang)
      if (resolved) return cap199(resolved)
    }
  }

  return cap199(trimmed)
}

/**
 * Formats a 1.13c `.tbl` printf template containing `%s` and/or `%d` placeholders.
 */
export function formatTblPrintf(template: string, ...args: Array<string | number>): string {
  let argIdx = 0
  return template.replace(/%[sd]/g, (token) => {
    if (argIdx >= args.length) return token
    const val = args[argIdx++]
    return val !== undefined ? String(val) : ''
  })
}

// ─── S2C 0x26 (`MSG_Packet0x26_Chat` `0x6fb2dee0`) ──────────────────────────

export interface Packet0x26FormatInput {
  readonly chatType: number
  readonly color?: number | undefined
  readonly senderName?: string | undefined
  readonly charName?: string | undefined
  readonly accountName?: string | undefined
  readonly message?: string | undefined
  readonly text?: string | undefined
  /**
   * Wire `pkt[3]` (unit type) of the S2C `0x26` packet. Needed for chat type 1, whose layout depends on
   * it (`D2Client.dll 0x6FB2F9ED..0x6FB2FB28`). Leave undefined only for lines that never came from a
   * `0x26` packet; those keep the plain `<name><0x0FD0><msg>` form.
   */
  readonly unitType?: number | undefined
}

export interface FormattedChat0x26 {
  readonly kind: 'say' | 'whisper' | 'overhead' | 'system'
  readonly text: string
  readonly color: number
  readonly sender: string
  readonly rawMessage: string
}

/**
 * Formats an incoming `S2C 0x26` chat packet per `D2Client.dll` `0x6fb2dee0` (`MSG_Packet0x26_Chat`).
 *
 * - `0x01` (Normal chat): `<nick><string#4048 (0x0FD0)><msg>` (`": "` in ENG, `"："` in CHI)
 * - `0x02` (Whisper from): `<nick><string#3654 (0x0E46)><msg>` (`" whispers: "` in ENG, `"耳語："` in CHI)
 * - `0x04` (System message): `<msg>`
 * - `0x05` (Overhead speech `!text`): sets unit overhead text only (does not append to chat log)
 * - `0x06` (Whisper to echo): `sprintf(string#3658 (0x0E4A), nick, msg)`
 */
export function formatChatPacket0x26(
  input: Packet0x26FormatInput,
  lang: 'ENG' | 'CHI' = 'CHI',
): FormattedChat0x26 {
  const { chatType } = input
  const color = input.color ?? 0
  const senderName = (input.senderName ?? input.charName ?? '').trim()
  const accountName = (input.accountName ?? '').trim()
  const message = unwrapStormWin1252GbkString(input.message ?? input.text ?? '')
  switch (chatType) {
    case 0x01: {
      const colon = resolveChatTblIndex(0x0fd0, lang) || (lang === 'CHI' ? '：' : ': ')
      let text: string
      if (input.unitType === undefined) {
        text = senderName ? `${senderName}${colon}${message}` : message
      } else if (input.unitType === 0 || input.unitType === 1) {
        // 0x6FB2F9ED..0x6FB2F9FA -> 0x6FB2FB1D: pkt[3] 0 or 1 shows the message alone.
        text = message
      } else {
        // 0x6FB2FA00..0x6FB2FACF: with 0 < strlen(name) < 0x10 the line is the name in colour 4
        // followed by TBL 0x0FD0 + message in colour 0 (0x6FB6F5F0 puts TBL 0x0F9A + digit in front of a
        // non-empty string); otherwise the message alone (0x6FB2FAE1..0x6FB2FB0B).
        const nameLen = overheadSpeechByteLength113c(senderName)
        text =
          nameLen > 0 && nameLen < 0x10
            ? `${colorize113c(senderName, 4)}${colorize113c(`${colon}${message}`, 0)}`
            : message
      }
      return {
        kind: 'say',
        text,
        color,
        sender: senderName,
        rawMessage: message,
      }
    }
    case 0x02: {
      const displaySender = accountName
        ? `${senderName} (${accountName})`
        : formatBncsWhisperSender113c(senderName)
      const whisperInfix =
        resolveChatTblIndex(0x0e46, lang) || (lang === 'CHI' ? '耳語：' : ' whispers: ')
      return {
        kind: 'whisper',
        text: displaySender ? `${displaySender}${whisperInfix}${message}` : message,
        // 0x6FB2F991 / 0x6FB2F9C9: push 2; pkt[8] is not read for chat type 2.
        color: 2,
        sender: senderName,
        rawMessage: message,
      }
    }
    case 0x05: {
      return {
        kind: 'overhead',
        text: message,
        color,
        sender: senderName,
        rawMessage: message,
      }
    }
    case 0x06: {
      const displayTarget = accountName
        ? `${senderName} (${accountName})`
        : formatBncsWhisperSender113c(senderName)
      const tmpl =
        resolveChatTblIndex(0x0e4a, lang) ||
        (lang === 'CHI' ? 'ÿc0你的耳語對像是ÿc1%sÿc0：%s' : 'ÿc0You whispered to ÿc1%sÿc0: %s')
      return {
        kind: 'whisper',
        // 0x6FB2F8DD..0x6FB2F8F4: the whole formatted line goes through 0x6FB6E760 (drops every
        // TBL 0x0F9A prefix plus the one character after it) and is shown in colour 2.
        text: stripColorEscapes113c(formatTblPrintf(tmpl, displayTarget, message)),
        color: 2,
        sender: senderName,
        rawMessage: message,
      }
    }
    case 0x04: {
      // 0x6fb2f7ea: S2C 0x26 chatType == 0x04 (System / global broadcast message)
      return {
        kind: 'system',
        text: message,
        color: input.color ?? 4,
        sender: senderName,
        rawMessage: message,
      }
    }
    default: {
      return {
        kind: 'system',
        text: senderName ? `${senderName}: ${message}` : message,
        color,
        sender: senderName,
        rawMessage: message,
      }
    }
  }
}

// ─── S2C 0x5A (`MSG_Packet0x5A_EventMessage` `0x6fb2e200` & `0x6fb2cfc0`) ───

export interface Packet0x5AFormatInput {
  readonly eventType: number
  readonly color?: number | undefined
  readonly arg?: number | undefined
  readonly subType?: number | undefined
  readonly name1?: string | undefined
  readonly name2?: string | undefined
  /** Raw u16LE @0x18 (SuperUnique ID for event 0x06 subType 1, `D2Client.dll 0x6fb2e4c1`). */
  readonly name2Word?: number | undefined
  /** Optional local player roster display name (`0x6fb4d850`) to suppress self-join on event `0x02` (`0x6fb2e148`). */
  readonly localPlayerName?: string | undefined
  /** Optional player name looked up from roster+0x66 (`displayName ?? charName`) by `arg` for `eventType === 0x07`. */
  readonly resolvedPlayerName?: string | undefined
  /** True when the sender of `eventType === 0x07` has chat squelch bit `0x04` set from self (`0x6fb2d1b6`). */
  readonly senderSquelched?: boolean | undefined
  /** Optional killer name looked up from MonStats / SuperUniques / Objects.txt for `eventType === 0x06`. */
  readonly resolvedKillerName?: string | undefined
  /** Optional explicit infix TBL ID (`0x0E3F` monster/object vs `0x0E40` player/SuperUnique) for `eventType === 0x06`. */
  readonly killerMidTblId?: 0x0e3f | 0x0e40 | undefined
}

export interface FormattedEvent0x5A {
  readonly text: string
  readonly color: number
}

/**
 * Formats a `0x5A` event `0x07` party/hostility/corpse-loot relation message
 * per `D2Client.dll` `0x6fb2cfc0` (`MSG_FormatPartyEventMessage`, jump table `0x6fb2d1d4`).
 */
export function formatPartyRelationEvent0x5A(
  subType: number,
  playerName: string,
  lang: 'ENG' | 'CHI' = 'CHI',
  allowEmptyName = false,
): string {
  const name = allowEmptyName ? playerName : (playerName || 'Player')
  switch (subType) {
    case 1:
      // 0x277A = patchstring#106: "%s permits you to loot his corpse."
      return formatTblPrintf(resolveChatTblIndex(0x277a, lang) || '%s permits you to loot his corpse.', name)
    case 2:
      // 0x277B = patchstring#107: "%s permits you to loot her corpse."
      return formatTblPrintf(resolveChatTblIndex(0x277b, lang) || '%s permits you to loot her corpse.', name)
    case 3:
      // 0x0FBA = string#4026: " has expressed hostility towards you."
      return `${name}${resolveChatTblIndex(0x0fba, lang) || ' has expressed hostility towards you.'}`
    case 4:
      // 0x0FBB = string#4027: " is no longer hostile towards you."
      return `${name}${resolveChatTblIndex(0x0fbb, lang) || ' is no longer hostile towards you.'}`
    case 5:
      // 0x0FBC = string#4028: " invites you to ally against the forces of evil."
      return `${name}${resolveChatTblIndex(0x0fbc, lang) || ' invites you to ally against the forces of evil.'}`
    case 6:
      // 0x0FBD = string#4029: " has cancelled the party invite."
      return `${name}${resolveChatTblIndex(0x0fbd, lang) || ' has cancelled the party invite.'}`
    case 7:
      // 0x0FBE = string#4030: " has joined your party to fight the forces of evil."
      return `${name}${resolveChatTblIndex(0x0fbe, lang) || ' has joined your party to fight the forces of evil.'}`
    case 8:
      // 0x0FBF = string#4031: "You are now allied with "
      return `${resolveChatTblIndex(0x0fbf, lang) || 'You are now allied with '}${name}`
    case 9:
      // 0x0FC0 = string#4032: " has left your party."
      return `${name}${resolveChatTblIndex(0x0fc0, lang) || ' has left your party.'}`
    case 10:
      // 0x277C = patchstring#108: "%s no longer allows you to access his corpse."
      return formatTblPrintf(
        resolveChatTblIndex(0x277c, lang) || '%s no longer allows you to access his corpse.',
        name,
      )
    case 11:
      // 0x277D = patchstring#109: "%s no longer allows you to access her corpse."
      return formatTblPrintf(
        resolveChatTblIndex(0x277d, lang) || '%s no longer allows you to access her corpse.',
        name,
      )
    default:
      return ''
  }
}

/**
 * Formats an incoming `S2C 0x5A` event packet per `D2Client.dll` `0x6fb2dfb0`
 * (jump table `0x6fb2e68c`, `0x00..0x12`). Always preserves wire `color = pkt[2]` verbatim
 * (`0x6fb2e66e` / `0x6fb2e547`), suppresses silent events (`0x0C`, `0x0E`, `>0x12`, self-join `0x02`,
 * invalid/squelched `0x07`) by returning `text: ''`.
 */
export function formatEventPacket0x5A(
  input: Packet0x5AFormatInput,
  lang: 'ENG' | 'CHI' = 'CHI',
): FormattedEvent0x5A {
  const { eventType, resolvedPlayerName, resolvedKillerName } = input
  const color = input.color ?? 0
  const arg = input.arg ?? 0
  const subType = input.subType ?? 0
  const name1 = (input.name1 ?? '').slice(0, 15)
  const name2 = input.name2 ?? ''

  switch (eventType) {
    case 0x00: {
      // Dropped due to timeout (0x0E37 = string#3639)
      const suffix = resolveChatTblIndex(0x0e37, lang) || ' dropped due to timeout.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x01: {
      // Dropped due to errors (0x0E38 = string#3640)
      const suffix = resolveChatTblIndex(0x0e38, lang) || ' dropped due to errors.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x02: {
      // D2Client.dll 0x6fb2e148..0x6fb2e18b: if gpPlayer != NULL and strcmp(name1, localRosterName) == 0,
      // jump straight to 0x6fb2e66c with an empty message buffer (no self-join line displayed).
      if (input.localPlayerName !== undefined && input.localPlayerName.length > 0 && name1 === input.localPlayerName) {
        return { text: '', color }
      }
      // Joined our world (0x0E3B = string#3643 with account, 0x0E39 = string#3641 without account)
      if (name2) {
        const tmpl =
          resolveChatTblIndex(0x0e3b, lang) || "%s(%s) joined our world. Diablo's minions grow stronger."
        return { text: formatTblPrintf(tmpl, name1, name2), color }
      }
      const tmpl = resolveChatTblIndex(0x0e39, lang) || "%s joined our world. Diablo's minions grow stronger."
      return { text: formatTblPrintf(tmpl, name1), color }
    }
    case 0x03: {
      // Left our world (0x0E3C = string#3644 with account, 0x0E3A = string#3642 without account)
      if (name2) {
        const tmpl = resolveChatTblIndex(0x0e3c, lang) || "%s(%s) left our world. Diablo's minions weaken."
        return { text: formatTblPrintf(tmpl, name1, name2), color }
      }
      const tmpl = resolveChatTblIndex(0x0e3a, lang) || "%s left our world. Diablo's minions weaken."
      return { text: formatTblPrintf(tmpl, name1), color }
    }
    case 0x04: {
      // Is not in the game (0x0E3D = string#3645)
      const suffix = resolveChatTblIndex(0x0e3d, lang) || ' is not in the game.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x05: {
      // Is not logged in (0x0E3E = string#3646)
      const suffix = resolveChatTblIndex(0x0e3e, lang) || ' is not logged in.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x06: {
      // D2Client.dll 0x6fb2e3f5..0x6fb2e533: branch on subType (pkt[7]):
      // - 0 (player): non-empty name2 + TBL 0x0E40
      // - 1 (monster): pkt[0x18]==0 -> MonStats[arg] + TBL 0x0E3F; else SuperUniques[u16@0x18] + TBL 0x0E40
      // - 2 (object): arg==0x0B -> TBL 0x0C98 ('an Exploding Barrel'), else ObjectsTxt[arg] + TBL 0x0E3F
      // - missing row / other subType -> TBL 0x0E41 (' was slain.')
      let killer: string | undefined
      let midTbl: 0x0e3f | 0x0e40 = 0x0e3f
      if (subType === 0) {
        if (name2.length > 0) {
          killer = name2.slice(0, 15)
          midTbl = 0x0e40
        }
      } else if (subType === 1) {
        const rawWord = input.name2Word ?? (name2.length > 0 ? name2.charCodeAt(0) & 0xff : 0)
        midTbl = input.killerMidTblId ?? ((rawWord & 0xff) === 0 ? 0x0e3f : 0x0e40)
        if (resolvedKillerName && resolvedKillerName.length > 0) {
          killer = resolvedKillerName
        }
      } else if (subType === 2) {
        midTbl = 0x0e3f
        if (arg === 0x0b) {
          killer = resolveChatTblIndex(0x0c98, lang) || 'an Exploding Barrel'
        } else if (resolvedKillerName && resolvedKillerName.length > 0) {
          killer = resolvedKillerName
        }
      }
      if (killer) {
        const mid = resolveChatTblIndex(midTbl, lang) || ' was slain by '
        // 0x6fb2e45f..0x6fb2e468: drop message if (strlen(mid) + strlen(killer) + 0x10) >= 0x132.
        if (mid.length + killer.length + 0x10 >= 0x132) {
          return { text: '', color }
        }
        return { text: `${name1}${mid}${killer}`, color }
      }
      const suffix = resolveChatTblIndex(0x0e41, lang) || ' was slain.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x07: {
      // Party / hostility / corpse loot relation change (D2Client.dll 0x6fb2cfc0)
      if (subType < 1 || subType > 11) {
        return { text: '', color }
      }
      // 0x6fb2d174..0x6fb2d1c4: hostility messages (3, 4) bypass squelch; all other subTypes check bit 0x04.
      if (subType !== 3 && subType !== 4 && input.senderSquelched) {
        return { text: '', color }
      }
      const hasResolved = resolvedPlayerName !== undefined
      const targetName = hasResolved ? resolvedPlayerName.slice(0, 15) : (name1 || (arg ? `Player#${arg}` : ''))
      const text = formatPartyRelationEvent0x5A(subType, targetName, lang, hasResolved)
      return { text, color }
    }
    case 0x08: {
      // Player is busy (0x0FCC = string#4044)
      const suffix = resolveChatTblIndex(0x0fcc, lang) || ' is busy'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x09: {
      // Must wait a short time to trade (0x0FCF = string#4047)
      const text =
        resolveChatTblIndex(0x0fcf, lang) || 'You must wait a short time to trade with that player.'
      return { text, color }
    }
    case 0x0a: {
      // Item has been in your box (0x1026 = string#4134 / 0x1027 = string#4135)
      if (name1) {
        const suffix = resolveChatTblIndex(0x1026, lang) || ' has been in your box.'
        return { text: `${name1}${suffix}`, color }
      }
      const text = resolveChatTblIndex(0x1027, lang) || 'An item has been in your box.'
      return { text, color }
    }
    case 0x0b: {
      // D2Client.dll 0x6fb2e562..0x6fb2e593: TBL 0x069B (string#1691, strGuildMasterKicked) formatted with name1.
      const tmpl = resolveChatTblIndex(0x069b, lang)
      return { text: tmpl ? formatTblPrintf(tmpl, name1) : '', color }
    }
    case 0x0c:
    case 0x0e: {
      // D2Client.dll jump table 0x6fb2e68c: cases 0x0C and 0x0E jump directly to 0x6fb2e67c (return, no message).
      return { text: '', color }
    }
    case 0x0d: {
      // Player is not listening to you (0x0E44 = string#3652)
      const suffix = resolveChatTblIndex(0x0e44, lang) || ' is not listening to you.'
      return { text: `${name1}${suffix}`, color }
    }
    case 0x0f: {
      // Realm going down in %d minutes (0x0E43 = string#3651)
      const tmpl = resolveChatTblIndex(0x0e43, lang) || 'Realm is going down in %d minutes.'
      return { text: formatTblPrintf(tmpl, arg), color }
    }
    case 0x10: {
      // Must wait a short time to declare hostility (0x2A38 = patchstring#808)
      const text =
        resolveChatTblIndex(0x2a38, lang) ||
        'You must wait a short time to declare hostility with that player.'
      return { text, color }
    }
    case 0x11: {
      // %d Stones of Jordan Sold to Merchants (0x2AFC = patchstring#1004)
      const tmpl = resolveChatTblIndex(0x2afc, lang) || '%d Stones of Jordan Sold to Merchants'
      return { text: formatTblPrintf(tmpl, arg), color }
    }
    case 0x12: {
      // Diablo Walks the Earth (0x2AFD = patchstring#1005)
      const text = resolveChatTblIndex(0x2afd, lang) || 'Diablo Walks the Earth'
      return { text, color }
    }
    default: {
      // D2Client.dll 0x6fb2e02b..0x6fb2e02e: eventType > 0x12 returns immediately without displaying anything.
      return { text: '', color }
    }
  }
}

// ─── 1.13c In-Game Chat Input Command Parser ─────────────────────────────────

export type ParsedChatInput =
  | { readonly kind: 'noop' }
  | { readonly kind: 'say'; readonly text: string }
  | { readonly kind: 'overhead'; readonly text: string }
  | {
      readonly kind: 'whisper'
      readonly target: string
      readonly text: string
      /**
       * Set when the line came from `/msg`, `/m`, `/whisper`, `/w` (`D2Client.dll 0x6FB20500`), or
       * `/r`/`/reply` (`D2Multi.dll 0x6f9daf6a`): the lower-case command literal the binary puts into
       * `"%s %s %s"` (`0x6FB20652`) when the name is not in the game roster.
       */
      readonly command?: string | undefined
      /** True when parsed from `/r` or `/reply`. */
      readonly isReply?: boolean | undefined
    }
  | {
      readonly kind: 'bncs_command'
      readonly command: string
      readonly isAnnounce?: boolean | undefined
    }
  | { readonly kind: 'local_clear' }
  | { readonly kind: 'local_nopickup' }
  | { readonly kind: 'local_usage'; readonly text: string }
  | { readonly kind: 'local_fps'; readonly mode: 'compact' | 'full' }
  | { readonly kind: 'local_soundchaosdebug' }
  | {
      readonly kind: 'local_players'
      readonly count: number | null
      readonly valid: boolean
      readonly rawCount?: number
    }
  | {
      readonly kind: 'local_error'
      readonly errorKey: 'whisperUsage' | 'noReplyTarget' | 'announceUsage'
    }

/**
 * Parses raw text entered in the 1.13c in-game chat bar (`Enter` key) per
 * `D2Client.dll` `0x6fb207f0` & `0x6fb1ec30` (`UI\chat.cpp`) and `D2Multi.dll` `0x6f9db090`:
 * - Local commands (`/fps` -> compact `[0x6FBCC2C8]`, `/framerate` -> full `0x6FB0A5E0`,
 *   `/players` gated to `gameType ∈ {0, 1, 6, 8}` @ `0x6FB20A4D..0x6FB20AA7`,
 *   `/nopickup`, bare `soundchaosdebug` @ `0x6FB20ADB`, plus client `/clear`) run before prefix dispatch.
 * - Prefix table `0x6FB9285C` (stride 14): `'/'` (type 3, skipped when `gameType === 0`),
 *   `'!'` (type 0, allowed in SP), `'@'` (type 2, skipped when `gameType === 0`).
 * - When `gameType` is omitted (`undefined`), both local `/players` and `@`/`/` prefixes remain enabled
 *   for standalone parser callers without a live game-type header.
 */
export function parseInGameChatInput(
  rawInput: string,
  lastWhisperTarget?: string | null,
  gameType?: number,
): ParsedChatInput {
  const trimmed = sanitizePrintableText113c(rawInput).trim()
  if (!trimmed) {
    return { kind: 'noop' }
  }

  // 0. Local commands (`D2Client.dll 0x6FB207F0`, checked BEFORE prefix table 0x6FB9285C).
  if (/^soundchaosdebug$/i.test(trimmed)) {
    return { kind: 'local_soundchaosdebug' }
  }
  if (/^\/clear$/i.test(trimmed)) {
    return { kind: 'local_clear' }
  }
  if (/^\/fps$/i.test(trimmed)) {
    // D2Client.dll 0x6FB20819..0x6FB20866: compact FPS mode ([0x6FBCC2C8]).
    return { kind: 'local_fps', mode: 'compact' }
  }
  if (/^\/framerate$/i.test(trimmed)) {
    // D2Client.dll 0x6FB2091F..0x6FB2093A -> 0x6FB0A5E0: full framerate/memory/skip mode.
    return { kind: 'local_fps', mode: 'full' }
  }
  if (/^\/nopickup$/i.test(trimmed)) {
    // /nopickup (`0x6fb20aaa`): toggles the local no-pickup flag 0x6FBCC2F0, nothing is sent.
    return { kind: 'local_nopickup' }
  }
  if (/^\/players/i.test(trimmed)) {
    // D2Client.dll 0x6FB20A4B..0x6FB20AA7: `/players` is allowed only for gameType ∈ {0, 1, 6, 8}
    // (Single Player / Open / TCP-IP). On Battle.net (3) it falls through to normal chat/slash dispatch.
    if (isLocalPlayersAllowed113c(gameType)) {
      return { kind: 'local_players', count: clampPlayersCount113c(atoiC(trimmed.slice(8))), valid: true }
    }
  }

  // 1. Overhead speech bubble (`!text`, `0x6fb2dc00`, allowSP = 1 in 0x6FB9285C).
  if (trimmed.startsWith('!')) {
    const overheadText = trimmed.slice(1).trim().slice(0, CHAT_INPUT_MAX_CHARS)
    return { kind: 'overhead', text: overheadText }
  }

  // 2. Whisper shorthand `@target message`. Prefix table 0x6FB9285C (stride 14, read by 0x6FB1EC30)
  //    holds exactly "/" (type 3, allowSP=0), "!" (type 0, allowSP=1) and "@" (type 2, allowSP=0).
  //    0x6FB1EC8B..0x6FB1EC99: skip "@" and "/" when [0x6FBCC394] (gameType) == 0 (Single Player).
  if (trimmed.startsWith('@') && gameType !== 0) {
    const rest = trimmed.slice(1).trim()
    const spaceIdx = rest.search(/\s/)
    if (spaceIdx <= 0) {
      return { kind: 'local_error', errorKey: 'whisperUsage' }
    }
    const target = rest.slice(0, spaceIdx).trim()
    const msg = rest.slice(spaceIdx + 1).trim().slice(0, CHAT_INPUT_MAX_CHARS)
    if (!target || !msg) {
      return { kind: 'local_error', errorKey: 'whisperUsage' }
    }
    return { kind: 'whisper', target, text: msg }
  }

  // 3. Slash commands (`0x6fb2084d`: `w_flag = 3`, allowSP = 0 at 0x6FB1EC8B..0x6FB1EC99).
  if (trimmed.startsWith('/') && gameType !== 0) {

    // /r <msg> or /reply <msg>: normalize `CharName*AccountName` -> `*AccountName` and attach `command: '/w'`
    // so cross-game / `*account` replies route to BNCS `SID_CHATCOMMAND (0x0E)` (`D2Multi.dll 0x6f9daf6a`).
    const replyMatch = trimmed.match(/^(\/(?:reply|r))(?:\s+([\s\S]*))?$/i)
    if (replyMatch) {
      const msg = (replyMatch[2] ?? '').trim().slice(0, CHAT_INPUT_MAX_CHARS)
      if (!msg) {
        return {
          kind: 'local_usage',
          text: `<BattleNet>: Correct usage is: ${replyMatch[1]!.toLowerCase()} (message)`,
        }
      }
      const target = lastWhisperTarget ? extractBncsReplyTarget113c(lastWhisperTarget) : ''
      if (!target) {
        return { kind: 'local_error', errorKey: 'noReplyTarget' }
      }
      return { kind: 'whisper', target, text: msg, command: '/w', isReply: true }
    }

    // /w <target> <msg>, /whisper <target> <msg>, /msg <target> <msg>, /m <target> <msg> (`0x6fb20500`)
    const whisperCmdMatch = trimmed.match(/^(\/(?:whisper|msg|w|m))(?:\s+(\S+)(?:\s+([\s\S]*))?)?$/i)
    if (whisperCmdMatch) {
      const rawTarget = (whisperCmdMatch[2] ?? '').trim()
      // 0x6FB20684..0x6FB20696: the message is copied with strncpy(.., 0xFF) into the C2S 0x15 body.
      const msg = (whisperCmdMatch[3] ?? '').trim().slice(0, 0xff)
      if (!rawTarget || !msg) {
        // 0x6fb2059e: sprintf("<BattleNet>: Correct usage is: %s (name) (message)", command literal)
        return { kind: 'local_usage', text: whisperUsageText113c(whisperCmdMatch[1]!.toLowerCase()) }
      }
      const target = extractBncsReplyTarget113c(rawTarget)
      return { kind: 'whisper', target, text: msg, command: whisperCmdMatch[1]!.toLowerCase() }
    }

    // /help, /? (0x6fb20700): forwarded only without arguments; any argument prints the local usage line
    // "<BattleNet>: Correct usage is: %s" (0x6fb20786) and nothing is sent.
    const helpMatch = trimmed.match(/^(\/help|\/\?)(\s[\s\S]*)?$/i)
    if (helpMatch) {
      if ((helpMatch[2] ?? '').trim()) {
        return { kind: 'local_usage', text: `<BattleNet>: Correct usage is: ${helpMatch[1]!.toLowerCase()}` }
      }
      return { kind: 'bncs_command', command: helpMatch[1]! }
    }

    // /ann <msg> or /announce <msg> (BNCS / PvPGN server-wide global announcement via SID_CHATCOMMAND 0x0E)
    const announceMatch = trimmed.match(/^\/(?:ann|announce)(?:\s+([\s\S]*))?$/i)
    if (announceMatch) {
      const msg = (announceMatch[1] ?? '').trim()
      if (!msg) {
        return { kind: 'local_error', errorKey: 'announceUsage' }
      }
      return {
        kind: 'bncs_command',
        command: trimmed.slice(0, CHAT_INPUT_MAX_CHARS),
        isAnnounce: true,
      }
    }

    // All other '/' commands (`0x6fb20c1f..0x6fb20c37`: /whoami, /whois, /whereis, /friends, /f, /time, /channel, etc.)
    // are forwarded to BNCS via `pBnetCallbacks->vtable[+0x14]` -> `SID_CHATCOMMAND (0x0E)`.
    return {
      kind: 'bncs_command',
      command: trimmed.slice(0, CHAT_INPUT_MAX_CHARS),
    }
  }

  return { kind: 'say', text: trimmed.slice(0, CHAT_INPUT_MAX_CHARS) }
}

/** D2Client.dll 0x6fb2059e whisper usage line; `command` is the matched literal (/msg, /m, /whisper, /w). */
export function whisperUsageText113c(command: string): string {
  return `<BattleNet>: Correct usage is: ${command} (name) (message)`
}

/** C runtime `atoi`: optional leading whitespace and sign, then decimal digits; anything else -> 0. */
function atoiC(text: string): number {
  const m = /^[\t\n\v\f\r ]*([+-]?\d+)/.exec(text)
  return m ? parseInt(m[1]!, 10) : 0
}

/** `0x6fb20a83..0x6fb20ad9`: `n <= 1 -> 1`, `n >= 8 -> 8`. */
export function clampPlayersCount113c(n: number): number {
  return n <= 1 ? 1 : n >= 8 ? 8 : n
}

/**
 * `D2Client.dll 0x6FB20A4B..0x6FB20AA7` (gate at `0x6FB20A5F..0x6FB20A75`): local `/players` is
 * active only when `[0x6FBCC394]` (client `gameType`) is `0`, `1` (Single Player), `6`, or `8`
 * (host with in-process server). `undefined` stays allowed for standalone callers without an
 * attached game server.
 */
export function isLocalPlayersAllowed113c(gameType: number | undefined): boolean {
  return (
    gameType === undefined ||
    gameType === 0 ||
    gameType === 1 ||
    gameType === 6 ||
    gameType === 8
  )
}

/** Chat line the 1.13c client sends for `/players N` (`0x6fb20aa2` sprintf "players set to %d"). */
export function playersSetChatText113c(count: number): string {
  return `players set to ${count}`
}

/**
 * Extracts a valid `/players N` (`1..8`) count from an in-game chat command string,
 * or returns `null` if the string is not a valid `/players 1..8` command for `gameType`.
 */
export function extractPlayersCommandCount(rawInput: string, gameType?: number): number | null {
  const parsed = parseInGameChatInput(rawInput, undefined, gameType)
  if (parsed.kind === 'local_players' && parsed.valid && parsed.count !== null) {
    return parsed.count
  }
  return null
}

// ─── BNCS `SID_CHATEVENT (0x0F)` Formatting (`D2Client.dll` `0x6fb1fce0` `UI\chat.cpp`) ───

export interface BncsChatEventFormatInput {
  readonly kind:
    | 'showUser'
    | 'user'
    | 'join'
    | 'leave'
    | 'whisper'
    | 'talk'
    | 'broadcast'
    | 'channel'
    | 'userFlags'
    | 'flags'
    | 'whisperSent'
    | 'channelFull'
    | 'channelDoesNotExist'
    | 'channelRestricted'
    | 'info'
    | 'error'
    | 'emote'
    | 'unknown'
    | (string & {})
  readonly eventId?: number | undefined
  readonly username?: string | undefined
  readonly text: string
}

export interface FormattedBncsChatEvent113c {
  readonly kind: 'say' | 'whisper' | 'system'
  readonly eventType?: number | undefined
  readonly text: string
  readonly lobbyText: string
  readonly color: number
  readonly sender: string
  readonly rawMessage: string
  /** Set on `EID_CHANNEL (0x07)` so lobby UI can update the active channel title. */
  readonly channelName?: string | undefined
}

/**
 * Formats an incoming Battle.net `SID_CHATEVENT (0x0F)` packet for both the in-game chat overlay /
 * Message Log (`D2Client.dll` `0x6fb1fce0` `CHAT_OnBncsChatEvent`) and the Battle.net Lobby chat box
 * (`D2Multi.dll`).
 *
 * Returns `null` for non-message channel roster events (`user`, `join`, `leave`, `flags`).
 */
export function formatBncsChatEvent113c(
  event: BncsChatEventFormatInput,
  lang: 'ENG' | 'CHI' = 'CHI',
): FormattedBncsChatEvent113c | null {
  const rawText = unwrapStormWin1252GbkString((event.text ?? '').trim())
  const user = (event.username ?? '').trim()

  switch (event.kind) {
    case 'broadcast': {
      // EID_BROADCAST (0x06): Server-wide /ann (/announce) broadcast (`0x6fb1fef9`, color 4 Gold)
      if (!rawText) return null
      const lowerText = rawText.toLowerCase()
      const lowerUser = user.toLowerCase()
      const alreadyPrefixed =
        !user ||
        lowerUser === 'administrator' ||
        lowerUser === 'battle.net' ||
        lowerUser === 'battlenet' ||
        rawText.startsWith('<') ||
        rawText.startsWith('\xffc') ||
        lowerText.startsWith('announcement') ||
        lowerText.startsWith('broadcast') ||
        rawText.startsWith(`${user}:`) ||
        rawText.startsWith(`${user}：`)
      const text = alreadyPrefixed ? rawText : `<${user}> ${rawText}`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 4,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'info': {
      // EID_INFO (0x12): Server info / PvPGN /ann broadcast / /whoami / /time (`0x6fb1ffb4`)
      if (!rawText) return null
      return {
        kind: 'system',
        eventType: 0x04,
        text: rawText,
        lobbyText: rawText,
        color: 4,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'error': {
      // EID_ERROR (0x13, `D2Multi.dll 0x6f9e01e0`, color 1 Red)
      if (!rawText) return null
      return {
        kind: 'system',
        eventType: 0x04,
        text: rawText,
        lobbyText: rawText,
        color: 1,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'channelFull': {
      // EID_CHANNELFULL (0x0D, `D2Multi.dll 0x6f9e01a0` / `0x6f9e7698`, color 1 Red)
      if (!rawText) return null
      const text = `The channel "${rawText}" is full. If you are having problems using Battle.net commands, please click the Help button.`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 1,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'channelRestricted': {
      // EID_CHANNELRESTRICTED (0x0F, `D2Multi.dll 0x6f9e0160` / `0x6f9e7620`, color 1 Red)
      if (!rawText) return null
      const text = `The channel "${rawText}" is restricted. If you are having problems using Battle.net commands, please click the Help button.`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 1,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'channelDoesNotExist': {
      // EID_CHANNELDOESNOTEXIST (0x0E): keep raw channel name readable without triggering an auto-join loop.
      if (!rawText) return null
      const text = `The channel "${rawText}" does not exist.`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 1,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'whisper': {
      // EID_WHISPER (0x04): Incoming Battle.net whisper (`0x6fb1fe89`, color 2 Green)
      const fmt = formatChatPacket0x26(
        { chatType: 0x02, color: 2, senderName: user, message: rawText },
        lang,
      )
      return {
        kind: 'whisper',
        eventType: 0x02,
        text: fmt.text,
        lobbyText: fmt.text,
        color: 2,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'whisperSent': {
      // EID_WHISPERSENT (0x0A): Outgoing Battle.net whisper echo (`0x6fb1fedc`, color 2 Green)
      const fmt = formatChatPacket0x26(
        { chatType: 0x06, color: 2, senderName: user, message: rawText },
        lang,
      )
      return {
        kind: 'whisper',
        eventType: 0x06,
        text: fmt.text,
        lobbyText: fmt.text,
        color: 2,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'talk': {
      // EID_TALK (0x05): Channel public speech
      if (!rawText) return null
      const fmt = formatChatPacket0x26(
        { chatType: 0x01, color: 0, senderName: user, message: rawText },
        lang,
      )
      const lobbyText = user ? `<${user}> ${rawText}` : rawText
      return {
        kind: 'say',
        eventType: 0x01,
        text: fmt.text,
        lobbyText,
        color: 0,
        sender: user,
        rawMessage: rawText,
      }
    }
    case 'channel': {
      // EID_CHANNEL (0x07, `D2Multi.dll 0x6f9e11a0` / `0x6f9e7720`, color 5 Gray)
      if (!rawText) return null
      const text =
        lang === 'CHI' ? `你已加入頻道：${rawText}` : `You have joined channel: ${rawText}`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 5,
        sender: user,
        rawMessage: rawText,
        channelName: rawText,
      }
    }
    case 'emote': {
      // EID_EMOTE (0x17, `D2Multi.dll 0x6f9e00d0` / `0x6f9e7618` `"*%s %s*"`, color 5 Gray)
      if (!rawText) return null
      const text = user ? `*${user} ${rawText}*` : `*${rawText}*`
      return {
        kind: 'system',
        eventType: 0x04,
        text,
        lobbyText: text,
        color: 5,
        sender: user,
        rawMessage: rawText,
      }
    }
    default:
      return null
  }
}

/**
 * Formats a Battle.net whisper user string per `D2Client.dll 0x6FB1FE00..0x6FB1FE49` (`0x6FB84DAC` `"%s (*%s)"`):
 * - `"CharName*AccountName"` -> `"CharName (*AccountName)"`
 * - `"*AccountName"` or `"PlainName"` -> unchanged
 */
export function formatBncsWhisperSender113c(user: string): string {
  const trimmed = user.trim()
  if (!trimmed || trimmed.startsWith('*')) return trimmed
  const starIdx = trimmed.indexOf('*')
  if (starIdx <= 0 || starIdx + 1 >= trimmed.length) return trimmed
  return `${trimmed.slice(0, starIdx)} (*${trimmed.slice(starIdx + 1)})`
}

/**
 * Extracts a valid BNCS / D2GS whisper reply target from an incoming sender or outgoing target string
 * per `D2Multi.dll 0x6f9dadc0..0x6f9daf9e` (`strchr(user, '*')` -> `"*<account>"`).
 */
export function extractBncsReplyTarget113c(user: string): string {
  const trimmed = user.trim()
  if (!trimmed) return ''
  const starIdx = trimmed.indexOf('*')
  if (starIdx >= 0 && starIdx + 1 < trimmed.length) {
    return `*${trimmed.slice(starIdx + 1)}`
  }
  return trimmed
}

export type RewrittenLobbyChatCommand =
  | { readonly kind: 'noop' }
  | { readonly kind: 'send'; readonly text: string; readonly whisperTarget?: string | undefined }
  | { readonly kind: 'local_error'; readonly text: string; readonly color: 1 | 3 }

/**
 * Rewrites Battle.net Lobby chat input per `D2Multi.dll 0x6f9dadc0..0x6f9daf9e`:
 * - `/r` / `/reply` with no reply target -> `'Nobody to reply to!'` (`0x6f9dadfa` / `0x6f9e78a4`, color `1`)
 * - `/r` / `/reply` with a reply target but no message -> `'Correct usage is: /r (message)'` (`0x6f9daed3` / `0x6f9e7880`, color `1`)
 * - `/r <msg>` / `/reply <msg>` -> `/w <normalizedLastTarget> <msg>` (e.g. `/w *account <msg>`, `0x6f9daf6a`)
 * - `/w` / `/whisper` / `/m` / `/msg` -> normalizes `CharName*AccountName` -> `*AccountName`
 * - `/squelch` / `/unsquelch` / `/ignore` / `/unignore` -> normalizes `CharName*AccountName` -> `*AccountName` (`0x6f9dfdd4` / `0x6f9dfeb4`)
 */
export function rewriteLobbyChatCommand113c(
  rawInput: string,
  lastWhisperTarget?: string | null,
  _lang: 'ENG' | 'CHI' = 'CHI',
): RewrittenLobbyChatCommand {
  const trimmed = sanitizePrintableText113c(rawInput).trim().slice(0, LOBBY_CHAT_INPUT_MAX_CHARS)
  if (!trimmed) return { kind: 'noop' }

  const replyMatch = trimmed.match(/^(\/(?:reply|r))(?:\s+([\s\S]*))?$/i)
  if (replyMatch) {
    const cmdLiteral = replyMatch[1]!.toLowerCase()
    const target = lastWhisperTarget ? extractBncsReplyTarget113c(lastWhisperTarget) : ''
    if (!target) {
      return {
        kind: 'local_error',
        text: 'Nobody to reply to!',
        color: 1,
      }
    }
    const msg = (replyMatch[2] ?? '').trim()
    if (!msg) {
      return {
        kind: 'local_error',
        text: `Correct usage is: ${cmdLiteral} (message)`,
        color: 1,
      }
    }
    return {
      kind: 'send',
      text: `/w ${target} ${msg}`.slice(0, LOBBY_CHAT_INPUT_MAX_CHARS),
      whisperTarget: target,
    }
  }

  const whisperMatch = trimmed.match(/^(\/(?:whisper|msg|w|m))(?:\s+(\S+)(?:\s+([\s\S]*))?)?$/i)
  if (whisperMatch) {
    const cmdLiteral = whisperMatch[1]!.toLowerCase()
    const rawTarget = (whisperMatch[2] ?? '').trim()
    const msg = (whisperMatch[3] ?? '').trim()
    if (!rawTarget || !msg) {
      return {
        kind: 'local_error',
        text: whisperUsageText113c(cmdLiteral),
        color: 3,
      }
    }
    const target = extractBncsReplyTarget113c(rawTarget)
    return {
      kind: 'send',
      text: `${cmdLiteral} ${target} ${msg}`.slice(0, LOBBY_CHAT_INPUT_MAX_CHARS),
      whisperTarget: target,
    }
  }

  const socialMatch = trimmed.match(/^(\/(?:un)?(?:squelch|ignore))\s+(\S+)(\s[\s\S]*)?$/i)
  if (socialMatch) {
    const cmdLiteral = socialMatch[1]!.toLowerCase()
    const target = extractBncsReplyTarget113c(socialMatch[2]!)
    const trailing = (socialMatch[3] ?? '').trim()
    const text = trailing ? `${cmdLiteral} ${target} ${trailing}` : `${cmdLiteral} ${target}`
    return { kind: 'send', text: text.slice(0, LOBBY_CHAT_INPUT_MAX_CHARS) }
  }

  return { kind: 'send', text: trimmed }
}

/**
 * `D2Client.dll 0x6FB1EB70`: the character part of a Battle.net user string. A string that starts
 * with `*`, or has no `*`, is taken whole; otherwise the part before the first `*`.
 */
export function bncsUserCharacterName113c(user: string): string {
  if (user.startsWith('*')) return user
  const i = user.indexOf('*')
  return i < 0 ? user : user.slice(0, i)
}

/**
 * `D2Client.dll 0x6FB1EBB0`: the part after the first `*` when that part is not empty, else the
 * whole string.
 */
export function bncsUserAccountPart113c(s: string): string {
  const i = s.indexOf('*')
  return i >= 0 && i + 1 < s.length ? s.slice(i + 1) : s
}

/**
 * Byte table `0x6FB1FFE4` (index = event id - 1, 23 entries) selecting one of the three handlers of
 * jump table `0x6FB1FFD8`: 0 = `0x6FB1FFC8` (nothing shown), 1 = `0x6FB1FDBD` (whisper line),
 * 2 = `0x6FB1FEFF` (`<BattleNet>: ` line). Ids outside 1..23 go to handler 2 (`ja` at `0x6FB1FDA9`).
 */
export const IN_GAME_BNCS_CHAT_EVENT_HANDLER_113C: readonly (0 | 1 | 2)[] = [
  0, 0, 0, 1, 0, 1, 0, 2, 0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0,
]

/** Literal at `0x6FB84D9C`. */
export const IN_GAME_BNCS_CHAT_PREFIX_113C = '<BattleNet>: '

export interface InGameBncsChatLine113c {
  readonly text: string
  /** Colour passed to `0x6FB2D850`: 2 for the whisper line (`0x6FB1FEE8`), 3 for the other (`0x6FB1FFB4`). */
  readonly color: 2 | 3
}

/**
 * In-game display of a Battle.net `SID_CHATEVENT` (`D2Client.dll 0x6FB1FCE0`).
 *
 * - Handler 1 (`0x6FB1FDBD..0x6FB1FEFA`, ids 4, 6, 10): sender = character name, followed by
 *   ` (*account)` (format `0x6FB84DAC`) unless the name is empty or the user string starts with `*`
 *   (then format `0x6FB84DB8`, the name alone). The line is TBL `0x14D5` for id 10, else TBL `0x14D4`,
 *   formatted with (sender, text) and cut to `0x153` characters; colour 2.
 * - Handler 2 (`0x6FB1FEFF..0x6FB1FFC3`): `<BattleNet>: ` followed by the text; when the two together
 *   reach `0x154` characters the text is cut so the line is `0x153` characters; colour 3.
 * - Handler 0: `null`.
 */
export function formatInGameBncsChatEvent113c(
  eventId: number,
  username: string,
  text: string,
  lang: 'ENG' | 'CHI' = 'CHI',
): InGameBncsChatLine113c | null {
  const idx = (eventId - 1) >>> 0
  const handler = idx > 0x16 ? 2 : IN_GAME_BNCS_CHAT_EVENT_HANDLER_113C[idx]!
  if (handler === 0) return null
  if (handler === 1) {
    const name = bncsUserCharacterName113c(username)
    const sender =
      name === '' || name.startsWith('*') ? name : `${name} (*${bncsUserAccountPart113c(username)})`
    const tblId = eventId === 0x0a ? 0x14d5 : 0x14d4
    const template = resolveChatTblIndex(tblId, lang)
    if (!template) return null
    return { text: formatTblPrintf(template, sender, text).slice(0, 0x153), color: 2 }
  }
  const prefix = IN_GAME_BNCS_CHAT_PREFIX_113C
  const body = prefix.length + text.length >= 0x154 ? text.slice(0, 0x153 - prefix.length) : text
  return { text: prefix + body, color: 3 }
}

// ─── 1.13c Word-Wrapping & Inline Color State (`0x6fb2d850` / `0x6fb2ca40`) ──

const INLINE_COLOR_RE = /\xffc([0-9a-zA-Z:;/.+-])/g

/**
 * Extracts the last inline `ÿcX` (`\xffcX`) color escape present in `text`, if any.
 */
export function extractLastInlineColorCode(text: string): string | null {
  let lastCode: string | null = null
  INLINE_COLOR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_COLOR_RE.exec(text)) !== null) {
    lastCode = `\xffc${match[1]}`
  }
  return lastCode
}

/**
 * Splits a string into word/character tokens while keeping any `\xffcX` color escape attached
 * to the token it precedes, so color escapes are never split mid-sequence.
 */
function tokenizePreservingColorCodes(paragraph: string): string[] {
  const tokens: string[] = []
  let i = 0
  let pendingColor = ''
  while (i < paragraph.length) {
    if (
      paragraph.charCodeAt(i) === 0xff &&
      i + 2 < paragraph.length &&
      paragraph.charCodeAt(i + 1) === 0x63 // 'c'
    ) {
      pendingColor += paragraph.slice(i, i + 3)
      i += 3
      continue
    }

    const ch = paragraph[i]!
    const code = paragraph.charCodeAt(i)
    // Whitespace
    if (ch === ' ' || ch === '\t') {
      let ws = ch
      i++
      while (i < paragraph.length && (paragraph[i] === ' ' || paragraph[i] === '\t')) {
        ws += paragraph[i]
        i++
      }
      tokens.push(pendingColor + ws)
      pendingColor = ''
      continue
    }

    // CJK ideographs / fullwidth punctuation: obey D2Lang #10027 (0x6FC08630) kinsoku rules so
    // wrapped lines never start with the 9 forbidden marks or split fullwidth alphanumerics mid-word.
    if (code >= 0x2e80 || KINSOKU_NO_LINE_START_113C.has(code)) {
      let chunk = pendingColor + ch
      pendingColor = ''
      i++
      while (i < paragraph.length) {
        if (
          paragraph.charCodeAt(i) === 0xff &&
          i + 2 < paragraph.length &&
          paragraph.charCodeAt(i + 1) === 0x63
        ) {
          // Peek past inline color escape to see if following char is kinsoku-attached
          if (i + 3 < paragraph.length && !isLineBreak113c(paragraph, i + 3, 'CHI')) {
            chunk += paragraph.slice(i, i + 3)
            i += 3
            continue
          }
          break
        }
        if (isLineBreak113c(paragraph, i, 'CHI')) break
        chunk += paragraph[i]!
        i++
      }
      tokens.push(chunk)
      continue
    }

    // ASCII / Latin word run (consuming embedded \xffcX codes and any trailing kinsoku punctuation)
    let word = pendingColor
    pendingColor = ''
    while (i < paragraph.length) {
      if (
        paragraph.charCodeAt(i) === 0xff &&
        i + 2 < paragraph.length &&
        paragraph.charCodeAt(i + 1) === 0x63
      ) {
        word += paragraph.slice(i, i + 3)
        i += 3
        continue
      }
      const c = paragraph[i]!
      const cc = paragraph.charCodeAt(i)
      if (c === ' ' || c === '\t') break
      if (cc >= 0x2e80 && isLineBreak113c(paragraph, i, 'CHI')) break
      word += c
      i++
    }
    tokens.push(word)
  }
  if (pendingColor) {
    if (tokens.length > 0) {
      tokens[tokens.length - 1] += pendingColor
    } else {
      tokens.push(pendingColor)
    }
  }
  return tokens
}

/**
 * Splits a single overlong token at character boundaries so it fits within `maxWidthPx`,
 * never splitting a 3-byte `\xffcX` color escape.
 */
function splitLongTokenByWidth(
  token: string,
  maxWidthPx: number,
  measureFn: (s: string) => number,
): string[] {
  const chunks: string[] = []
  let current = ''
  let i = 0
  while (i < token.length) {
    let unit = ''
    if (
      token.charCodeAt(i) === 0xff &&
      i + 2 < token.length &&
      token.charCodeAt(i + 1) === 0x63
    ) {
      unit = token.slice(i, i + 3)
      i += 3
    } else {
      unit = token[i]!
      i++
    }
    const candidate = current + unit
    if (current.length > 0 && measureFn(candidate) > maxWidthPx) {
      chunks.push(current)
      const activeColor = extractLastInlineColorCode(current)
      current = (activeColor ?? '') + unit
    } else {
      current = candidate
    }
  }
  if (current) chunks.push(current)
  return chunks
}

export interface WrappedChatLine113c {
  readonly text: string
  readonly color: number
  readonly width: number
}

/**
 * Wraps chat or overhead text into lines fitting within `maxWidthPx` per `D2Client.dll`
 * `0x6fb2d850` (`MSG_AddChatLine`) and `0x6fb2ca40` (`MSG_DrawUnitOverheadBubble`).
 *
 * - Preserves active inline `ÿcX` (`\xffcX`) color codes across wrapped continuation lines.
 * - Caps output at `maxLines` (defaults to `CHAT_MESSAGE_MAX_WRAPPED_LINES = 6`).
 * - Supports both `(text, measureFn, maxWidthPx, baseColor, maxLines)` and
 *   `(text, maxWidthPx, measureFn, maxLines)` call signatures.
 */
export function wrapChatText113c(
  text: string,
  measureFnOrWidth: ((s: string) => number) | number,
  widthOrMeasureFn: number | ((s: string) => number),
  baseColorOrMaxLines: number = 0,
  explicitMaxLines?: number,
): WrappedChatLine113c[] {
  if (!text) return []
  const normalizedText = text.includes('\ufffdc')
    ? text.replace(/\ufffdc([0-9a-zA-Z:;<>/.+-])/g, '\xffc$1')
    : text
  const measureFn =
    typeof measureFnOrWidth === 'function'
      ? measureFnOrWidth
      : (widthOrMeasureFn as (s: string) => number)
  const maxWidthPx =
    typeof measureFnOrWidth === 'number' ? measureFnOrWidth : (widthOrMeasureFn as number)
  const baseColor = typeof measureFnOrWidth === 'function' ? baseColorOrMaxLines : 0
  const maxLines =
    explicitMaxLines ??
    (typeof measureFnOrWidth === 'number' && baseColorOrMaxLines > 0
      ? baseColorOrMaxLines
      : CHAT_MESSAGE_MAX_WRAPPED_LINES)

  const effectiveMaxW = Math.max(40, maxWidthPx)
  const paragraphs = normalizedText.split(/\r?\n/)
  const lines: string[] = []
  let carriedColor: string | null = null

  for (const rawPara of paragraphs) {
    if (lines.length >= maxLines) break
    const para: string = carriedColor ? `${carriedColor}${rawPara}` : rawPara
    if (measureFn(para) <= effectiveMaxW) {
      lines.push(para)
      carriedColor = extractLastInlineColorCode(para) ?? carriedColor
      continue
    }

    const tokens = tokenizePreservingColorCodes(para)
    let currentLine = ''

    for (const token of tokens) {
      if (lines.length >= maxLines) break
      const isWhitespace = /^\s+$/.test(token.replace(/\xffc[0-9a-zA-Z:;/.+-]/g, ''))
      if (!currentLine && isWhitespace) {
        const tokenColor = extractLastInlineColorCode(token)
        if (tokenColor) carriedColor = tokenColor
        continue
      }

      const candidate = currentLine + token
      if (measureFn(candidate) <= effectiveMaxW) {
        currentLine = candidate
        continue
      }

      if (currentLine) {
        lines.push(currentLine.trimEnd())
        carriedColor = extractLastInlineColorCode(currentLine) ?? carriedColor
        currentLine = ''
        if (lines.length >= maxLines) break
        if (isWhitespace) {
          const tokenColor = extractLastInlineColorCode(token)
          if (tokenColor) carriedColor = tokenColor
          continue
        }
      }

      const prefixedToken =
        carriedColor && !token.startsWith('\xffc') ? `${carriedColor}${token}` : token
      if (measureFn(prefixedToken) <= effectiveMaxW) {
        currentLine = prefixedToken
      } else {
        const subChunks = splitLongTokenByWidth(prefixedToken, effectiveMaxW, measureFn)
        for (let c = 0; c < subChunks.length; c++) {
          if (lines.length >= maxLines) break
          if (c < subChunks.length - 1) {
            lines.push(subChunks[c]!)
            carriedColor = extractLastInlineColorCode(subChunks[c]!) ?? carriedColor
          } else {
            currentLine = subChunks[c]!
          }
        }
      }
    }

    if (currentLine && lines.length < maxLines) {
      lines.push(currentLine.trimEnd())
      carriedColor = extractLastInlineColorCode(currentLine) ?? carriedColor
    }
  }

  return lines.slice(0, maxLines).map((lineText) => ({
    text: lineText,
    color: baseColor,
    width: measureFn(lineText),
  }))
}

// ─── Top-Left Chat Overlay Layout (`0x6fb2b730` `MSG_DrawChatOverlay`) ───────

export interface ChatOverlayLayoutInput {
  readonly screenWidth: number
  readonly hasTopLeftPortraits: boolean
  readonly leftPanelOpen: boolean
  readonly rightPanelOpen: boolean
}

export interface ChatOverlayLayout113c {
  readonly startX: number
  readonly startY: number
  readonly maxWrapWidth: number
  readonly maxWrapWidthPx: number
  readonly lineHeight: number
  readonly lineHeightPx: number
}

/**
 * Computes the 1.13c top-left chat overlay origin and wrap width per `0x6fb2b730` & `0x6fb2d850`:
 * - X origin = `15` (`0x0F`), or `Math.floor(screenWidth / 2) + 15` when a left panel is open (`0x6fb2b81f`).
 * - Y origin = `20` (`0x14`) when no top-left party/merc/summon portraits exist, or `95` (`0x5F`) when portraits exist (`0x6fb2b83e`).
 * - Max wrap width = `300` (`0x12C`) when either left or right panel is open (`0x6fb2d97b`),
 *   otherwise `screenWidth - 70` (`0x6fb2d987`).
 */
export function computeChatOverlayLayout113c(input: ChatOverlayLayoutInput): ChatOverlayLayout113c {
  const { screenWidth, hasTopLeftPortraits, leftPanelOpen, rightPanelOpen } = input
  // D2Client.dll 0x6FB2B777..0x6FB2B7A6:
  // side == 1 (right only): x = 15, wrap = 300px
  // side == 2 (left only):  x = sw/2 + 15, wrap = 300px
  // side == 0 or 3 (neither OR both): x = 15, wrap = sw - 70
  const side = (leftPanelOpen ? 2 : 0) | (rightPanelOpen ? 1 : 0)
  const startX =
    side === 2 ? Math.floor(screenWidth / 2) + CHAT_OVERLAY_START_X : CHAT_OVERLAY_START_X
  const startY = hasTopLeftPortraits
    ? CHAT_OVERLAY_START_Y_WITH_PORTRAITS
    : CHAT_OVERLAY_START_Y_NO_PORTRAITS
  const maxWrapWidthPx =
    side === 1 || side === 2
      ? CHAT_OVERLAY_PANEL_OPEN_WRAP_WIDTH_PX
      : Math.max(120, screenWidth - CHAT_OVERLAY_WRAP_MARGIN_PX)

  return {
    startX,
    startY,
    maxWrapWidth: maxWrapWidthPx,
    maxWrapWidthPx,
    lineHeight: CHAT_OVERLAY_LINE_HEIGHT_PX,
    lineHeightPx: CHAT_OVERLAY_LINE_HEIGHT_PX,
  }
}

// ─── Unit Overhead Speech Bubble Layout & Overlap Avoidance (`0x6fb2ca40`, `0x6fb2af20`) ──

export interface OverheadSpeechRect113c {
  x: number
  y: number
  w: number
  h: number
  width: number
  height: number
  left: number
  top: number
  right: number
  bottom: number
}

export type OverheadBubbleRect = OverheadSpeechRect113c

export interface OverheadBubbleLayout extends OverheadSpeechRect113c {
  readonly boxX: number
  readonly boxY: number
  readonly boxW: number
  readonly boxH: number
  readonly rect: OverheadSpeechRect113c
  readonly lines: readonly WrappedChatLine113c[]
  readonly lineWidths: readonly number[]
}

/**
 * Computes the initial bounding box and wrapped text lines for a unit overhead speech bubble
 * per `D2Client.dll` `0x6fb2ca40` (`MSG_DrawUnitOverheadBubble`).
 */
export function computeOverheadBubbleLayout113c(
  text: string,
  unitScreenX: number,
  unitScreenY: number,
  measureFn: (s: string) => number,
  baseColor = 0,
): OverheadBubbleLayout {
  const trimmed = text.trim()
  // D2Client.dll 0x6FB2B249: overhead bubble clamps line count at 10 (0x0A).
  const lines = trimmed
    ? wrapChatText113c(trimmed, measureFn, OVERHEAD_BUBBLE_MAX_WRAP_WIDTH_PX, baseColor, OVERHEAD_BUBBLE_MAX_LINES)
    : []
  const lineWidths = lines.map((line) => line.width)
  const maxLineWidth = lineWidths.length > 0 ? Math.max(1, ...lineWidths) : 0
  const width = Math.max(24, maxLineWidth + OVERHEAD_BUBBLE_PADDING_X)
  const height = lines.length * OVERHEAD_BUBBLE_LINE_HEIGHT_PX + OVERHEAD_BUBBLE_PADDING_Y

  // D2Client.dll 0x6FB2CABC..0x6FB2CACB: y = unitY - 50 - n*15 - 3 = unitY - 53 - n*15.
  const left = Math.round(unitScreenX - width / 2)
  const top = Math.round(unitScreenY - OVERHEAD_BUBBLE_ANCHOR_OFFSET_Y - lines.length * OVERHEAD_BUBBLE_LINE_HEIGHT_PX - 3)
  const bottom = top + height
  const right = left + width
  const rect: OverheadSpeechRect113c = {
    x: left,
    y: top,
    w: width,
    h: height,
    width,
    height,
    left,
    top,
    right,
    bottom,
  }

  return {
    ...rect,
    boxX: left,
    boxY: top,
    boxW: width,
    boxH: height,
    rect,
    lines,
    lineWidths,
  }
}

/**
 * D2Client.dll `0x6FB2C8F0` (v1.13c): standalone object banner raised by S2C 0x27 with
 * `unitType == 2` and `slot[0].menu == 3` (call at `0x6FB2DF54`).
 *
 * - text = D2Lang `#10003`(stringId) (`0x6FB2C926`), wrapped by D2Win `#10059` at `0xB4` = 180 px
 *   (`0x6FB2C951`) in font 13 (`0x6FB2C92B`);
 * - size from `0x6FB2BF60`: `w = widest line + 0x14`, `h = lines * 0xF + 6`;
 * - expiry `GetTickCount() + (wcslen(text) + 0x19) * 0xC8` ms (`0x6FB2C988..0x6FB2C99F`);
 * - position `x = 0x140 - (w >> 1)`, `y = 0x64 - (h >> 2)` (`0x6FB2C9B2..0x6FB2C9D9`). Both are
 *   literals; they are not scaled by the screen size.
 * - the drawer `0x6FB2B240` shows at most 10 lines (`0x6FB2B249..0x6FB2B24F`).
 */
export const STANDALONE_BANNER_MAX_LINES_113C = 10

export function standaloneBannerLifetimeMs113c(text: string): number {
  return (text.length + 0x19) * 0xc8
}

export interface StandaloneBannerLayout113c {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly lines: readonly WrappedChatLine113c[]
}

export function computeStandaloneBannerLayout113c(
  text: string,
  measureFn: (s: string) => number,
): StandaloneBannerLayout113c | null {
  if (!text) return null
  const lines = wrapChatText113c(
    text,
    measureFn,
    OVERHEAD_BUBBLE_MAX_WRAP_WIDTH_PX,
    0,
    STANDALONE_BANNER_MAX_LINES_113C,
  )
  if (lines.length === 0) return null
  let widest = 0
  for (const line of lines) if (line.width > widest) widest = line.width
  const width = (widest + 0x14) & 0xffff
  const height = (lines.length * 0xf + 6) & 0xffff
  return { x: 0x140 - (width >> 1), y: 0x64 - (height >> 2), width, height, lines }
}

/**
 * D2Client.dll `0x6FB2BAD0` (banner draw gate, called from `0x6FB2ED04`): with `[0x6FBCC414]`
 * (side panels: 1 right, 2 left, 3 both)
 * - 3: not drawn (`0x6FB2BAF0..0x6FB2BAF8`);
 * - 2: drawn only when `x >= screenW / 2 + 10` (`0x6FB2BAF9..0x6FB2BB0A`);
 * - 1: drawn only when `x <= screenW / 2 - 10` (`0x6FB2BB12..0x6FB2BB23`);
 * and `0x6FB2B26B..0x6FB2B283`: not drawn when `y < 0` or `y + h >= screenH`.
 */
export function isStandaloneBannerDrawn113c(
  layout: Pick<StandaloneBannerLayout113c, 'x' | 'y' | 'height'>,
  panelMode: number,
  screenWidth: number,
  screenHeight: number,
): boolean {
  const half = Math.trunc(screenWidth / 2)
  if (panelMode === 3) return false
  if (panelMode === 2 && layout.x < half + 10) return false
  if (panelMode === 1 && layout.x > half - 10) return false
  if (layout.y < 0) return false
  if (layout.height + layout.y >= screenHeight) return false
  return true
}

function normalizeOverheadRect(
  input: Partial<OverheadSpeechRect113c> & {
    x?: number
    y?: number
    w?: number
    h?: number
    width?: number
    height?: number
    left?: number
    top?: number
  },
): OverheadSpeechRect113c {
  const x = input.x ?? input.left ?? 0
  const y = input.y ?? input.top ?? 0
  const w = input.width ?? input.w ?? 0
  const h = input.height ?? input.h ?? 0
  return {
    x,
    y,
    w,
    h,
    width: w,
    height: h,
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
  }
}

function rectsOverlap(a: OverheadSpeechRect113c, b: OverheadSpeechRect113c): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/**
 * `D2Client.dll 0x6FB913DC..0x6FB913FF` (count `8` at `0x6FB913FC`): sign table read by
 * `0x6FB2AFE1` (`mov eax, [ebp*4 + 0x6fb913dc]`) for both `dx` and `dy` in the overhead
 * speech-bubble de-overlapper (`0x6FB2AF20`).
 */
export const OVERHEAD_BUBBLE_SIGN_TABLE_113C: readonly number[] = [1, 1, -1, 1, 1, -1, -1, -1]
/** `D2Client.dll 0x6FB2AFA2` / `0x6FB2AFB0`: X/Y search step sizes (`50`, `35`). */
export const OVERHEAD_BUBBLE_SEARCH_STEP_X_113C = 0x32
export const OVERHEAD_BUBBLE_SEARCH_STEP_Y_113C = 0x23
/** `D2Client.dll 0x6FB2AFFC` / `0x6FB2B002` / `0x6FB2B07A` / `0x6FB2B091`: search limit & test rect size (`400x280`). */
export const OVERHEAD_BUBBLE_SEARCH_LIMIT_X_113C = 0x190
export const OVERHEAD_BUBBLE_SEARCH_LIMIT_Y_113C = 0x118

/**
 * Resolves overhead speech-bubble rectangle overlap per `D2Client.dll 0x6FB2AF20..0x6FB2B11D`:
 * - Caps tracked rects at `16` (`0x10`, `0x6FB2AF28`), returning `null` when full.
 * - Accepts `candidate` immediately when `placedRects` is empty (`0x6FB2AF36`) or no tracked rect
 *   intersects it (`USER32!IntersectRect`, `0x6FB2AF8B`).
 * - On collision, runs the bounded 2D offset search (`dx = 50..350` step `50`, `dy = 35..245`
 *   step `35`, `i = 0..7` indexing `OVERHEAD_BUBBLE_SIGN_TABLE_113C[i]`) with a `400x280` test
 *   rect inside `[0, screenWidth] x [0, screenHeight]`, returning `null` if none fits.
 */
export function resolveOverheadBubbleOverlap113c(
  candidate: {
    x?: number
    y?: number
    w?: number
    h?: number
    width?: number
    height?: number
    left?: number
    top?: number
    right?: number
    bottom?: number
  },
  placedRects: Array<{
    x?: number
    y?: number
    w?: number
    h?: number
    width?: number
    height?: number
    left?: number
    top?: number
    right?: number
    bottom?: number
  }>,
  screenWidth = 800,
  screenHeight = 600,
): OverheadSpeechRect113c | null {
  // 0x6FB2AF28: cmp ebp, 0x10; jge return 0
  if (placedRects.length >= OVERHEAD_BUBBLE_MAX_TRACKED_RECTS) {
    return null
  }
  const cur = normalizeOverheadRect(candidate)
  // 0x6FB2AF36: first bubble stores unconditionally.
  if (placedRects.length === 0) {
    placedRects.push({ ...cur })
    return cur
  }
  const tracked = placedRects.map(normalizeOverheadRect)
  if (!tracked.some((other) => rectsOverlap(cur, other))) {
    placedRects.push({ ...cur })
    return cur
  }
  // 0x6FB2AFA2..0x6FB2B0A0: bounded 2D search with 400x280 (`0x190 x 0x118`) test rect.
  for (
    let dx = OVERHEAD_BUBBLE_SEARCH_STEP_X_113C;
    dx < OVERHEAD_BUBBLE_SEARCH_LIMIT_X_113C;
    dx += OVERHEAD_BUBBLE_SEARCH_STEP_X_113C
  ) {
    for (
      let dy = OVERHEAD_BUBBLE_SEARCH_STEP_Y_113C;
      dy < OVERHEAD_BUBBLE_SEARCH_LIMIT_Y_113C;
      dy += OVERHEAD_BUBBLE_SEARCH_STEP_Y_113C
    ) {
      for (let i = 0; i < OVERHEAD_BUBBLE_SIGN_TABLE_113C.length; i += 1) {
        const sign = OVERHEAD_BUBBLE_SIGN_TABLE_113C[i]!
        const left = cur.left + sign * dx
        const top = cur.top + sign * dy
        const right = left + OVERHEAD_BUBBLE_SEARCH_LIMIT_X_113C
        const bottom = top + OVERHEAD_BUBBLE_SEARCH_LIMIT_Y_113C
        if (left < 0 || right > screenWidth || top < 0 || bottom > screenHeight) {
          continue
        }
        const testRect: OverheadSpeechRect113c = {
          x: left,
          y: top,
          w: OVERHEAD_BUBBLE_SEARCH_LIMIT_X_113C,
          h: OVERHEAD_BUBBLE_SEARCH_LIMIT_Y_113C,
          width: OVERHEAD_BUBBLE_SEARCH_LIMIT_X_113C,
          height: OVERHEAD_BUBBLE_SEARCH_LIMIT_Y_113C,
          left,
          top,
          right,
          bottom,
        }
        if (!tracked.some((other) => rectsOverlap(other, testRect))) {
          placedRects.push({ ...testRect })
          return testRect
        }
      }
    }
  }
  return null
}

/**
 * `D2Client.dll 0x6FB2060A..0x6FB2063F`: `/msg`-family whispers walk the game roster (`[0x6FBCBC14]`,
 * next at `+0x80`) and compare the typed name with `roster+0x66` through a case-insensitive compare
 * (`0x6FB2062B`). A hit sends the in-game C2S `0x15` type 2 (`0x6FB20684`); a miss forwards
 * `"<command> <name> <message>"` to Battle.net (`0x6FB20641..0x6FB20671`).
 */
export function isWhisperTargetInGameRoster113c(target: string, rosterNames: Iterable<string>): boolean {
  const wanted = target.toLowerCase()
  for (const name of rosterNames) {
    if (name.toLowerCase() === wanted) return true
  }
  return false
}

/**
 * `D2Client.dll 0x6FB6F5F0`: an empty string is returned unchanged (`0x6FB6F5F6..0x6FB6F602`); otherwise
 * the result is TBL `0x0F9A` (the `\xffc` escape) + `'0' + colour` (`0x6FB6F65E`) + the string.
 */
export function colorize113c(text: string, color: number): string {
  if (text.length === 0) return text
  return `\xffc${String.fromCharCode(0x30 + color)}${text}`
}

/**
 * `D2Client.dll 0x6FB6E760`: removes every occurrence of TBL `0x0F9A` together with the single
 * character that follows it (`0x6FB6E7C0..0x6FB6E7DA`); an escape at the very end is left in place
 * (`0x6FB6E7C0..0x6FB6E7C5`).
 */
export function stripColorEscapes113c(text: string): string {
  let out = text
  let idx = out.indexOf('\xffc')
  while (idx !== -1) {
    if (idx + 2 >= out.length) break
    out = out.slice(0, idx) + out.slice(idx + 3)
    idx = out.indexOf('\xffc')
  }
  return out
}
