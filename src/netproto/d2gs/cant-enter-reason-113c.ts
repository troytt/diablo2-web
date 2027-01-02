/**
 * Diablo II v1.13c S2C `0xB4` (`CantEnterGame` / `TimeoutReason`) reason-to-error mapping and
 * localized `.tbl` error strings.
 *
 * Ground Truth (`D2Client.dll` v1.13c, ImageBase `0x6FAB0000`, `d2data.mpq` / `Patch_D2.mpq`):
 * - Handler `0x6FB5CBF0` (`jump table 0x6FB5CD08` for `reason = 1..26`, default `9`):
 *   - `1..6`   -> error codes `0..5`
 *   - `7..21`  -> error codes `10..24`
 *   - `22`     -> error code `9`
 *   - `23..26` -> error codes `25..28`
 *   - `0` or `> 26` -> error code `9`
 * - `0x6FAF3550`: stores error code into `[0x6FBC9938]` (`< 0x1D`, else `9`).
 * - `0x6FAF3452..0x6FAF3495`: resolves `u16 strId = [0x6FBA4790 + errCode * 2]`, with expansion
 *   override `[ecx+0x1EB] & 0x20` mapping `errCode === 20 -> 0x5522 (21794)` and
 *   `errCode === 21 -> 0x5521 (21793)`.
 */

import { ProtocolError } from '../core/errors.ts'

/** 29-entry `u16` `.tbl` string ID table from `D2Client.dll @ 0x6FBA4790` (indices `0..28`). */
export const D2CLIENT_ERROR_STRING_IDS_0x6FBA4790: readonly number[] = Object.freeze([
  5365, //  0 (0x14F5)
  5366, //  1 (0x14F6)
  5367, //  2 (0x14F7)
  5368, //  3 (0x14F8)
  5369, //  4 (0x14F9)
  5371, //  5 (0x14FB)
  5370, //  6 (0x14FA)
  5357, //  7 (0x14ED)
  5358, //  8 (0x14EE)
  5372, //  9 (0x14FC)
  5373, // 10 (0x14FD)
  5374, // 11 (0x14FE)
  5375, // 12 (0x14FF)
  5376, // 13 (0x1500)
  5377, // 14 (0x1501)
  5378, // 15 (0x1502)
  5379, // 16 (0x1503)
  5380, // 17 (0x1504)
  5381, // 18 (0x1505)
  5360, // 19 (0x14F0)
  5364, // 20 (0x14F4)
  5363, // 21 (0x14F3)
  5362, // 22 (0x14F2)
  5361, // 23 (0x14F1)
  5359, // 24 (0x14EF)
  10101, // 25 (0x2775)
  10102, // 26 (0x2776)
  5370, // 27 (0x14FA)
  5371, // 28 (0x14FB)
])

/** Exact `D2Client.dll 0x6FB5CD08` jump-table mapping for `reason = 1..26` (indexed by `reason - 1`). */
const D2CLIENT_0XB4_JUMP_TABLE_0x6FB5CD08: readonly number[] = Object.freeze([
  0, //  reason  1 (0x01) -> 0x6FB5CC04 -> err 0
  1, //  reason  2 (0x02) -> 0x6FB5CC0B -> err 1
  2, //  reason  3 (0x03) -> 0x6FB5CC15 -> err 2
  3, //  reason  4 (0x04) -> 0x6FB5CC1F -> err 3
  4, //  reason  5 (0x05) -> 0x6FB5CC29 -> err 4
  5, //  reason  6 (0x06) -> 0x6FB5CC33 -> err 5
  10, // reason  7 (0x07) -> 0x6FB5CC3D -> err 10
  11, // reason  8 (0x08) -> 0x6FB5CC47 -> err 11
  12, // reason  9 (0x09) -> 0x6FB5CC51 -> err 12
  13, // reason 10 (0x0A) -> 0x6FB5CC5B -> err 13
  14, // reason 11 (0x0B) -> 0x6FB5CC65 -> err 14
  15, // reason 12 (0x0C) -> 0x6FB5CC6F -> err 15
  16, // reason 13 (0x0D) -> 0x6FB5CC79 -> err 16
  17, // reason 14 (0x0E) -> 0x6FB5CC83 -> err 17
  18, // reason 15 (0x0F) -> 0x6FB5CC8D -> err 18
  19, // reason 16 (0x10) -> 0x6FB5CC97 -> err 19
  20, // reason 17 (0x11) -> 0x6FB5CCA1 -> err 20
  21, // reason 18 (0x12) -> 0x6FB5CCAB -> err 21
  22, // reason 19 (0x13) -> 0x6FB5CCB5 -> err 22
  23, // reason 20 (0x14) -> 0x6FB5CCBF -> err 23
  24, // reason 21 (0x15) -> 0x6FB5CCC9 -> err 24
  9, //  reason 22 (0x16) -> 0x6FB5CCFB -> err 9
  25, // reason 23 (0x17) -> 0x6FB5CCDD -> err 25
  26, // reason 24 (0x18) -> 0x6FB5CCD3 -> err 26
  27, // reason 25 (0x19) -> 0x6FB5CCF1 -> err 27
  28, // reason 26 (0x1A) -> 0x6FB5CCE7 -> err 28
])

interface TblErrorText {
  readonly en: string
  readonly zh: string
}

/** Authentic v1.13c `.tbl` messages extracted from `d2data.mpq` / `Patch_D2.mpq` (`string.tbl`, `patchstring.tbl`, `expansionstring.tbl`). */
const D2CLIENT_ERROR_TEXT_BY_STR_ID: Readonly<Record<number, TblErrorText>> = Object.freeze({
  5357: {
    en: 'Your connection has been interrupted',
    zh: '你的連線被中斷了',
  },
  5358: {
    en: 'The Host of this game has left',
    zh: '這場遊戲的主控者已經離開了',
  },
  5359: {
    en: 'A dead hardcore character cannot join or create any games.',
    zh: '一個死亡的專家級人物無法加入或是開創任何遊戲。',
  },
  5360: {
    en: 'Versions do not match. Please log onto battle.net or go to http://www.blizzard.com/support/Diablo2 to get a patch',
    zh: '版本不合。請登錄到battle.net或是前往http://www.blizzard.com/support/Diablo2，把你的版本加以更新',
  },
  5361: {
    en: 'Unable to enter game. A hardcore character cannot join a game created by a normal character.',
    zh: '無法進入遊戲，一個專家級人物無法加入一個由普通人物開創的遊戲之中。',
  },
  5362: {
    en: 'Unable to enter game. A normal character cannot join a game created by a hardcore character.',
    zh: '無法進入遊戲，一個普通人物無法加入一個由專家級人物開創的遊戲之中。',
  },
  5363: {
    en: 'Unable to enter game. Your character must kill Diablo in Nightmare difficulty to play in a Hell game.',
    zh: '無法進入遊戲，你的人物必須在惡夢級的遊戲殺死暗黑破壞神，才能進入地獄級的遊戲中。',
  },
  5364: {
    en: 'Unable to enter game. Your character must kill Diablo to play in a Nightmare game.',
    zh: '無法進入遊戲，你的人物必須殺死暗黑破壞神，才能進入惡夢級的遊戲中。',
  },
  5365: {
    en: 'Unable to enter game. Bad character version',
    zh: '無法進入遊戲，損壞的人物版本',
  },
  5366: {
    en: 'Unable to enter game. Bad character quest data',
    zh: '無法進入遊戲，損壞的人物任務資料',
  },
  5367: {
    en: 'Unable to enter game. Bad character waypoint data',
    zh: '無法進入遊戲，損壞的人物傳送點資料',
  },
  5368: {
    en: 'Unable to enter game. Bad character stats data',
    zh: '無法進入遊戲，損壞的人物狀況資料',
  },
  5369: {
    en: 'Unable to enter game. Bad character skills data',
    zh: '無法進入遊戲，損壞的人物技能資料',
  },
  5370: {
    en: 'failed to join game',
    zh: '加入遊戲失敗',
  },
  5371: {
    en: 'Unable to enter game',
    zh: '無法進入遊戲',
  },
  5372: {
    en: 'unknown failure',
    zh: '不明的錯誤',
  },
  5373: {
    en: 'Unable to enter game, Bad inventory data',
    zh: '無法進入遊戲，損壞的物品區資料',
  },
  5374: {
    en: 'Unable to enter game, bad dead bodies',
    zh: '無法進入遊戲，損壞的死屍',
  },
  5375: {
    en: 'Unable to enter game, bad header',
    zh: '無法進入遊戲，損壞的檔頭',
  },
  5376: {
    en: 'Unable to enter game, bad hireables',
    zh: '無法進入遊戲，損壞的雇用資料',
  },
  5377: {
    en: 'Unable to enter game, bad intro data',
    zh: '無法進入遊戲，損壞的片頭資料',
  },
  5378: {
    en: 'Unable to enter game, bad item',
    zh: '無法進入遊戲，損壞的物品',
  },
  5379: {
    en: 'Unable to enter game, bad dead body item',
    zh: '無法進入遊戲，損壞的死屍物品',
  },
  5380: {
    en: 'Unable to enter game, generic bad file',
    zh: '無法進入遊戲，一般錯誤檔案',
  },
  5381: {
    en: 'Game is full',
    zh: '遊戲全滿',
  },
  10101: {
    en: 'Unable to enter game. A Diablo II character cannot join a game created by a Diablo II Expansion character.',
    zh: '無法進入遊戲。暗黑破壞神 II 的人物，無法加入由暗黑破壞神 II資料片之人物所建立的遊戲中。',
  },
  10102: {
    en: 'Unable to enter game. A Diablo II Expansion character cannot join a game created by a Diablo II character.',
    zh: '無法進入遊戲。一位暗黑破壞神II資料片的人物無法加入一個由暗黑破壞神II所開創的遊戲。',
  },
  21793: {
    en: 'Unable to enter game. Your character must kill Baal in Nightmare difficulty to play in a Hell game.',
    zh: '無法進入遊戲。你的人物必須殺死惡夢級的巴爾才能進入地獄級的遊戲。',
  },
  21794: {
    en: 'Unable to enter game. Your character must kill Baal to play in a Nightmare game.',
    zh: '無法進入遊戲。你的人物必須殺死巴爾才能進入惡夢級的遊戲。',
  },
})

export interface D2gs0xB4ErrorInfo {
  /** Raw wire `u32 @ 1` reason code from S2C `0xB4`. */
  readonly reason: number
  /** Internal `D2Client.dll [0x6FBC9938]` error code (`0..28`, default `9`). */
  readonly errorCode: number
  /** `.tbl` string ID resolved from `0x6FBA4790[errorCode]` (with expansion override for 20/21). */
  readonly stringId: number
  /** Authentic v1.13c English `.tbl` message. */
  readonly messageEn: string
  /** Authentic v1.13c Chinese `.tbl` message. */
  readonly messageZh: string
}

/**
 * Exact `D2Client.dll 0x6FB5CBF0` (`jump table 0x6FB5CD08`) + `0x6FAF356E` mapping from S2C `0xB4`
 * `u32 reason` to internal error code `[0x6FBC9938]` (`0..28`, default `9`).
 */
export function mapD2gs0xB4ReasonToErrorCode113c(reason: number): number {
  const u = reason >>> 0
  const idx = (u - 1) >>> 0
  if (idx > 0x19) return 9
  const code = D2CLIENT_0XB4_JUMP_TABLE_0x6FB5CD08[idx]!
  return code < 0x1d ? code : 9
}

/**
 * Resolve the `.tbl` string ID and localized messages for a `D2Client.dll [0x6FBC9938]` error code
 * (`0x6FAF3452..0x6FAF3495`), applying the expansion override (`0x6FAF346C..0x6FAF3495`) for codes 20/21.
 */
export function resolveD2ClientErrorCode113c(
  errorCode: number,
  options?: { readonly expansion?: boolean | undefined },
): { readonly errorCode: number; readonly stringId: number; readonly messageEn: string; readonly messageZh: string } {
  const normalized =
    Number.isInteger(errorCode) && errorCode >= 0 && errorCode < 0x1d ? errorCode : 9
  let stringId = D2CLIENT_ERROR_STRING_IDS_0x6FBA4790[normalized] ?? 5372
  if (options?.expansion) {
    if (normalized === 20) stringId = 0x5522 // 21794: kill Baal for Nightmare
    else if (normalized === 21) stringId = 0x5521 // 21793: kill Baal in Nightmare for Hell
  }
  const text = D2CLIENT_ERROR_TEXT_BY_STR_ID[stringId] ?? D2CLIENT_ERROR_TEXT_BY_STR_ID[5372]!
  return {
    errorCode: normalized,
    stringId,
    messageEn: text.en,
    messageZh: text.zh,
  }
}

/**
 * Resolve complete `D2Client.dll 0x6FB5CBF0` -> `0x6FAF3550` -> `0x6FAF3452` metadata for an S2C `0xB4`
 * `u32 reason` code.
 */
export function resolveD2gs0xB4ErrorInfo113c(
  reason: number,
  options?: { readonly expansion?: boolean | undefined },
): D2gs0xB4ErrorInfo {
  const u = reason >>> 0
  const errorCode = mapD2gs0xB4ReasonToErrorCode113c(u)
  const resolved = resolveD2ClientErrorCode113c(errorCode, options)
  return {
    reason: u,
    ...resolved,
  }
}

/**
 * Format an S2C `0xB4` (`CantEnterGame` / `TimeoutReason`) rejection into a `ProtocolError` carrying
 * the exact v1.13c mapped error code, `.tbl` message, and hex `reason=0xXX`.
 */
export function formatD2gsCantEnterError113c(
  reason: number,
  charName: string,
  options?: { readonly expansion?: boolean | undefined },
): ProtocolError {
  const info = resolveD2gs0xB4ErrorInfo113c(reason, options)
  const hex = `0x${info.reason.toString(16).padStart(2, '0')}`
  if (info.reason === 0x06) {
    // PvPGN / D2GS uses 0x06 (D2Client err 5 -> strId 5371 "Unable to enter game") for CHARLOCKED.
    return new ProtocolError(
      `该角色 "${charName}" 已经登录并处于游戏中，无法重复创建或加入房间 (${info.messageEn}: character is already in a game, reason=${hex})`,
      { proto: 'd2gs', packetId: 0xb4 },
    )
  }
  return new ProtocolError(
    `${info.messageZh} (${info.messageEn}, reason=${hex})`,
    { proto: 'd2gs', packetId: 0xb4 },
  )
}
