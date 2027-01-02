/**
 * Canonical 1.13c client-side Quest Log & Quest Alert state machine.
 *
 * Verified against `D2Client.dll` (1.13c):
 * - `0x6fba8188` (`41 × 16B` quest descriptor table: `{ b0, b1, local, act, stateTablePtr, questId, fidx }`)
 * - `0x6facc890` (`questLogRowIndex`: linear scan of `0x6fba8188` by `+0x08` `questId`)
 * - `0x6face160` (`S2C 0x5D` quest status / alert handler; `0x6facc940` highlight setter)
 * - `0x6facdd50` (`S2C 0x52` 41-byte quest status array copy + `selectForActTab(actTab, 1)`)
 * - `0x6facc740` (`S2C 0x50` quest item/counter sync: `type === 1` -> Den, Tal Rasha tomb offset, Mount Arreat barbs)
 * - `0x6facda90` (`selectForActTab(act, resetHighlights)`)
 * - `0x6face940` / `0x6face7e0` / `0x6facddf0` (Quest Log panel open / close / act-tab click)
 * - `0x6face5f0` / `0x6facdd90` / `0x6facf900` / `0x6facd840` / `0x6facc980` / `0x6fba9e20` / `0x6fb7dca0`
 *   (UI `0x11` bottom-left "Quest Log" alert button draw, press, release, hit-test, and resolution-dependent rect table)
 * - `0x6facce00..0x6facd6dc` (Quest Log page text & NPC speech key builder)
 */

import { CANONICAL_QUEST_STATE_TABLES } from '../data/canonical-quest-data.ts'

export const QUEST_LOG_ROW_COUNT = 41

/**
 * `D2Client.dll` `0x6fba7990` (`g_aszQuestIconFiles`, 27 entries):
 * MPQ DC6 quest icon filenames (`data\global\ui\MENU\<name>.dc6`) indexed by descriptor `+0x01` (`b1 = 0..26`).
 */
export const QUEST_ICON_FILES_113C: readonly string[] = [
  'a1q1',
  'a1q2',
  'a1q3',
  'a1q4',
  'a1q5',
  'a1q6',
  'a2q1',
  'a2q2',
  'a2q3',
  'a2q4',
  'a2q5',
  'a2q6',
  'a3q1',
  'a3q2',
  'a3q3',
  'a3q4',
  'a3q5',
  'a3q6',
  'a4q1',
  'a4q2',
  'a4q3',
  'a5q1',
  'a5q2',
  'a5q3',
  'a5q4',
  'a5q5',
  'a5q6',
]

export interface QuestLogDescriptor {
  readonly row: number
  readonly questId: number
  readonly act: number
  readonly local: number
  readonly b1: number
  readonly hasTable: boolean
  readonly rp: number
}

/**
 * All 41 rows of `D2Client.dll` `0x6fba8188` (`j = 0..40`, matching the 41 status bytes in `S2C 0x52`
 * and the first 41 word indices in `S2C 0x28` / `0x29`).
 * `+0x01` (`b1`) indexes `QUEST_ICON_FILES_113C` (`0..26`) for playable quests (`hasTable === true`),
 * or `0xff` for sentinel / travel / filler rows (`hasTable === false`).
 */
export const QUEST_LOG_DESCRIPTORS: readonly QuestLogDescriptor[] = [
  // Act I (act 0)
  { row: 0, questId: 0x25, act: 0, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 1, questId: 0x01, act: 0, local: 0, b1: 0, hasTable: true, rp: 4 },
  { row: 2, questId: 0x02, act: 0, local: 1, b1: 1, hasTable: true, rp: 2 },
  { row: 3, questId: 0x03, act: 0, local: 4, b1: 2, hasTable: true, rp: 0xffff },
  { row: 4, questId: 0x04, act: 0, local: 2, b1: 3, hasTable: true, rp: 0xffff },
  { row: 5, questId: 0x05, act: 0, local: 3, b1: 4, hasTable: true, rp: 0xffff },
  { row: 6, questId: 0x06, act: 0, local: 5, b1: 5, hasTable: true, rp: 9 },
  { row: 7, questId: 0x25, act: 0, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  // Act II (act 1)
  { row: 8, questId: 0x25, act: 1, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 9, questId: 0x08, act: 1, local: 0, b1: 6, hasTable: true, rp: 2 },
  { row: 10, questId: 0x09, act: 1, local: 1, b1: 7, hasTable: true, rp: 0xffff },
  { row: 11, questId: 0x0a, act: 1, local: 2, b1: 8, hasTable: true, rp: 0xffff },
  { row: 12, questId: 0x0b, act: 1, local: 3, b1: 9, hasTable: true, rp: 0xffff },
  { row: 13, questId: 0x0c, act: 1, local: 4, b1: 10, hasTable: true, rp: 0xffff },
  { row: 14, questId: 0x0d, act: 1, local: 5, b1: 11, hasTable: true, rp: 4 },
  { row: 15, questId: 0x25, act: 1, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  // Act III (act 2)
  { row: 16, questId: 0x25, act: 2, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 17, questId: 0x0f, act: 2, local: 3, b1: 12, hasTable: true, rp: 0xffff },
  { row: 18, questId: 0x10, act: 2, local: 2, b1: 13, hasTable: true, rp: 0xffff },
  { row: 19, questId: 0x11, act: 2, local: 1, b1: 14, hasTable: true, rp: 0xffff },
  { row: 20, questId: 0x12, act: 2, local: 0, b1: 15, hasTable: true, rp: 4 },
  { row: 21, questId: 0x13, act: 2, local: 4, b1: 16, hasTable: true, rp: 3 },
  { row: 22, questId: 0x14, act: 2, local: 5, b1: 17, hasTable: true, rp: 4 },
  { row: 23, questId: 0x25, act: 2, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  // Act IV (act 3)
  { row: 24, questId: 0x25, act: 3, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 25, questId: 0x16, act: 3, local: 0, b1: 18, hasTable: true, rp: 0xffff },
  { row: 26, questId: 0x17, act: 3, local: 2, b1: 20, hasTable: true, rp: 0xffff },
  { row: 27, questId: 0x18, act: 3, local: 1, b1: 19, hasTable: true, rp: 0xffff },
  { row: 28, questId: 0x25, act: 3, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  // Unused filler rows (act 9)
  { row: 29, questId: 0x25, act: 9, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 30, questId: 0x25, act: 9, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 31, questId: 0x25, act: 9, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 32, questId: 0x25, act: 9, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 33, questId: 0x25, act: 9, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  // Act V (act 4)
  { row: 34, questId: 0x1e, act: 4, local: 0, b1: 0xff, hasTable: false, rp: 0xffff },
  { row: 35, questId: 0x1f, act: 4, local: 0, b1: 21, hasTable: true, rp: 0xffff },
  { row: 36, questId: 0x20, act: 4, local: 1, b1: 22, hasTable: true, rp: 0xffff },
  { row: 37, questId: 0x21, act: 4, local: 2, b1: 23, hasTable: true, rp: 0xffff },
  { row: 38, questId: 0x22, act: 4, local: 3, b1: 24, hasTable: true, rp: 0xffff },
  { row: 39, questId: 0x23, act: 4, local: 4, b1: 25, hasTable: true, rp: 3 },
  { row: 40, questId: 0x24, act: 4, local: 5, b1: 26, hasTable: true, rp: 0xffff },
]

/**
 * `D2Client.dll` `0x6facc890`: find the first descriptor row (`0..40`) whose `+0x08` `questId` matches `q`,
 * or `-1` if not found.
 */
export function questLogRowIndex(questId: number): number {
  for (let i = 0; i < QUEST_LOG_DESCRIPTORS.length; i++) {
    if (QUEST_LOG_DESCRIPTORS[i]!.questId === questId) return i
  }
  return -1
}

export interface QuestAlertRect {
  readonly entryIndex: 0 | 1 | 2 | 3
  readonly x1: number
  readonly x2: number
  readonly y1: number
  readonly y2: number
  readonly yText: number
}

/**
 * Base 640x480 rect table `0x6fba9e20` (`4 × 20B`, populated at startup by `0x6fb7dca0` when `W=640, H=480`).
 */
const QUEST_ALERT_BASE_RECTS: readonly Omit<QuestAlertRect, 'entryIndex'>[] = [
  { x1: 40, x2: 75, y1: 340, y2: 375, yText: 337 },
  { x1: 360, x2: 395, y1: 340, y2: 375, yText: 337 },
  { x1: 40, x2: 75, y1: 285, y2: 320, yText: 282 },
  { x1: 360, x2: 395, y1: 285, y2: 320, yText: 282 },
]

/**
 * Compute the UI `0x11` Quest Alert button rect for `640x480` or `800x600` per `D2Client.dll`
 * `0x6facc980` (entry selector) and `0x6face5f0` / `0x6facd840` (runtime `H - 480` and mode-2 `(W - 640) / 2` offsets).
 *
 * `panelMode`: `(leftPanelOpen ? 2 : 0) | (rightPanelOpen ? 1 : 0)` (`0x6fbcc414`).
 * `charOpen`: `leftPanel === 'char'` (UI `0x02`, `0x6fbaad88`).
 */
export function questAlertRect(width: 640 | 800, panelMode: number, charOpen: boolean): QuestAlertRect {
  const is800 = width === 800
  const height = is800 ? 600 : 480
  let entryIndex: 0 | 1 | 2 | 3
  if (panelMode === 2) {
    entryIndex = is800 || charOpen ? 1 : 3
  } else {
    entryIndex = is800 ? 0 : 2
  }
  const base = QUEST_ALERT_BASE_RECTS[entryIndex]!
  const dx = panelMode === 2 ? Math.trunc((width - 640) / 2) : 0
  const dy = height - 480
  return {
    entryIndex,
    x1: base.x1 + dx,
    x2: base.x2 + dx,
    y1: base.y1 + dy,
    y2: base.y2 + dy,
    yText: base.yText + dy,
  }
}

/**
 * `D2Client.dll` `0x6facd840`: strict bounding-box hit test (`x1 < x < x2 && y1 < y < y2`).
 */
export function questAlertHit(rect: QuestAlertRect, x: number, y: number): boolean {
  return x > rect.x1 && x < rect.x2 && y > rect.y1 && y < rect.y2
}

export type QuestLogPageText =
  | { readonly kind: 'tbl'; readonly key: string }
  | { readonly kind: 'appendCount'; readonly key: string; readonly count: number }
  | { readonly kind: 'printfCount'; readonly key: string; readonly count: number }

/** `QUESTSTATE_BoxGrayed` (bit 12 = `0x1000`): tested at `0x6FACD573`, set via `D2Common.#10003` at `0x6FACCA2A` / `0x6FACF298`. */
export const QUEST_STATE_BOX_GRAYED_BIT = 0x0c
export const QUEST_STATE_BOX_GRAYED_MASK = 1 << QUEST_STATE_BOX_GRAYED_BIT

/** `D2Client.dll 0x6FACF0D0..0x6FACF153`: per-tab Act unlock quest record indices (`D2Common.#10174(playerQuests, fidx, 0)`). */
export const QUEST_ACT_TAB_UNLOCK_FIDX_113C = [null, 7, 15, 23, 26] as const

/** `D2Client.dll 0x6FACF0D0..0x6FACF153`: whether Quest Log act tab `act0` (`0..4`) is unlocked (excluding current-tab bypass). */
export function isQuestActTabUnlocked113c(
  act0: number,
  playerWords: ArrayLike<number>,
  expansion: boolean,
): boolean {
  if (act0 === 0) return true
  if (act0 < 0 || act0 > 4) return false
  if (act0 === 4 && !expansion) return false
  const fidx = QUEST_ACT_TAB_UNLOCK_FIDX_113C[act0]!
  return (((playerWords[fidx] ?? 0) & 0x0001) !== 0)
}

/** `D2Client.dll 0x6FACCCD0..0x6FACCD84`: clamp requested Quest Log act tab `act0` down to the highest unlocked act. */
export function clampQuestActTab113c(
  act0: number,
  playerWords: ArrayLike<number>,
  expansion: boolean,
): number {
  let act = act0 >= 5 ? 0 : Math.max(0, Math.trunc(act0))
  if (act === 4 && !expansion) act = 3
  while (act > 0 && !isQuestActTabUnlocked113c(act, playerWords, expansion)) {
    act -= 1
  }
  return act
}

/**
 * `D2Client.dll 0x6FACCA60..0x6FACCACA`: Quest Log act-tab hit test on panel-relative `(relX, relY)`.
 * `relY ∈ [0, 0x1B]` (`0..27`), `relX ∈ [0, 0x13F]` (`0..319`), stride `0x40` (64) expansion or
 * `0x50` (80) classic with inclusive upper bound (`relX <= i * stride + stride`). Returns `0..4` or `-1`.
 */
export function hitTestQuestActTab113c(relX: number, relY: number, expansion: boolean): number {
  if (relY < 0 || relY > 0x1b || relX < 0 || relX > 0x13f) return -1
  const stride = expansion ? 0x40 : 0x50
  const count = expansion ? 5 : 4
  for (let i = 0; i < count; i++) {
    const start = i * stride
    if (relX >= start && relX <= start + stride) return i
  }
  return -1
}

export interface QuestLogPage {
  readonly text: QuestLogPageText
  readonly speechKey: string | null
  /**
   * `D2Client.dll 0x6FACCE00` `[esi+0x266]`:
   * - `0`: completed, `QUESTSTATE_BoxGrayed` (bit 12) clear -> play 25-frame completion animation (`0x6FACF26E`).
   * - `1`: completed, bit 12 set -> static frame 24 (`0x6FACF371`).
   * - `3`: active (`0x6FACF46C`).
   */
  readonly displayState?: 0 | 1 | 3
  /** `D2Client.dll 0x6FACCE00` `[esi+0x265]` / `0x6FBD24C0` resolved sub-state byte. */
  readonly subState?: number
  /** Whether `0x6FACCE00` sets `animFlag` (`+0x263`) when `subState` differs from `0x6FBD24C0[row]`. */
  readonly tracksAnimFlag?: boolean
}

function normalizeSpeechKey(key: string | undefined): string | null {
  if (!key || key === 'qstsnull' || key === 'NONE') return null
  return key
}

/**
 * Port of `D2Client.dll` `0x6facce00..0x6facd6dc`: resolve the Quest Log body text specification
 * and replayable NPC speech key for descriptor row `row` (`0..40`).
 *
 * Returns `null` when the quest page is unstarted / blank (mode 2 at `0x6facd6cc`, or out-of-range status).
 * Note: the binary's per-quest icon animation state (`0x6fbd24c0`) and page mode (`+0x266`) are not modelled here.
 */
export function buildQuestLogPage(params: {
  readonly row: number
  readonly playerWords: ArrayLike<number>
  readonly gameWords?: ArrayLike<number> | undefined
  readonly status: number
  readonly den: number
  readonly barbs: number
  readonly multiplayer?: boolean | undefined
}): QuestLogPage | null {
  const { row, playerWords, gameWords, den, barbs } = params
  const multiplayer = params.multiplayer ?? true
  const desc = QUEST_LOG_DESCRIPTORS[row]
  const table = CANONICAL_QUEST_STATE_TABLES[row]
  if (!desc || !desc.hasTable || !table) return null

  const pw = (playerWords[row] ?? 0) & 0xffff
  const gw = (gameWords?.[row] ?? 0) & 0xffff
  let s = params.status & 0xff

  const A = (pw & 0x0001) !== 0 // bit 0: reward granted (QUESTSTATEFLAG_PRIMARYGOALACHIEVED)
  const C = (pw & 0x0002) !== 0 // bit 1: reward pending (QUESTSTATEFLAG_REWARDPENDING)
  const B = (pw & 0x2000) !== 0 // bit 13: completed in current game (QUESTSTATEFLAG_COMPLETEDNOW)

  const completedDisplayState = (): 0 | 1 => ((pw & QUEST_STATE_BOX_GRAYED_MASK) !== 0 ? 1 : 0)
  const slotPage = (k: number, tracksAnimFlag = false): QuestLogPage => ({
    text: { kind: 'tbl', key: table[k]?.text ?? 'qstsnull' },
    speechKey: normalizeSpeechKey(table[k + 1]?.speech),
    displayState: 3,
    subState: k,
    tracksAnimFlag,
  })

  // 1. Row 35 (A5Q1 Siege on Harrogath, `0x6faccef7`): if C, force s=4 when s==0 and jump to NORMAL_S.
  let skipToNormalS = false
  if (row === 35 && C) {
    if (s === 0) s = 4
    skipToNormalS = true
  }

  if (!skipToNormalS) {
    // 2. Row 14 (A2Q6 Tal Rasha's Tomb / Duriel, `0x6faccf1d`)
    let enterGeneral = true
    let enterRpPath = false
    if (row === 14) {
      if (A) {
        enterGeneral = true
      } else if (B) {
        enterGeneral = false
        enterRpPath = true
      } else {
        const pw12 = (playerWords[12] ?? 0) & 0xffff
        if (((pw12 & 0x0001) !== 0 || (pw12 & 0x2000) !== 0) && s === 1) {
          return slotPage(7)
        }
        if ((pw & 0x0008) !== 0) {
          return slotPage(5)
        }
        if ((pw & 0x0010) !== 0) {
          return slotPage(6)
        }
        enterGeneral = false
        enterRpPath = false
      }
    }

    // 3. GENERAL (`0x6facd064`): check B (bit 13) and A (bit 0)
    if (enterGeneral) {
      if (B && A) {
        return {
          text: { kind: 'tbl', key: 'qstsComplete' },
          speechKey: normalizeSpeechKey(table[0]?.text),
          displayState: completedDisplayState(),
          subState: 0x0d,
          tracksAnimFlag: false,
        }
      }
      if (B && !A) {
        enterRpPath = true
      } else if (!B && A) {
        return {
          text: { kind: 'tbl', key: 'qstsprevious' },
          speechKey: normalizeSpeechKey(table[0]?.text),
          displayState: completedDisplayState(),
          subState: 0x0b,
          tracksAnimFlag: false,
        }
      }
    }

    // 4. RP_PATH (`0x6facd07c`): reward-pending slot via descriptor `rp`
    let skipPath18c = false
    if (enterRpPath) {
      if (desc.rp === 0xffff) {
        skipPath18c = false
      } else if (!C) {
        skipPath18c = true
      } else if (row === 25) {
        skipPath18c = false
      } else {
        return slotPage(desc.rp + 1, true)
      }
    }

    // 5. PATH18C (`0x6facd18c`): C (bit 1) && bit 15 -> slot 10 (or 5/6 for row 37)
    if (!skipPath18c && C && (pw & 0x8000) !== 0) {
      let k = 10
      if (row === 37) {
        if ((pw & 0x0100) !== 0 && (pw & 0x0200) === 0) {
          k = 6
        } else if ((pw & 0x0100) === 0) {
          k = 5
        }
      }
      const textKey = table[k]?.text
      if (!textKey || textKey === 'qstsnull') return null
      return slotPage(k)
    }

    // 6. NORMAL (`0x6facd281`): s == 0 -> S0
    if (s === 0) {
      const thankYouKey = multiplayer ? 'qstsThankYouComeAgainMulti' : 'qstsThankYouComeAgain'
      if ((gw & 0x2000) !== 0) {
        if (row === 21) {
          const pw21 = (playerWords[21] ?? 0) & 0xffff
          if ((pw21 & 0x0001) === 0 && (pw21 & 0x0010) !== 0) {
            return { text: { kind: 'tbl', key: 'qstsa3q53' }, speechKey: null, displayState: 3, subState: 0, tracksAnimFlag: false }
          }
        }
        if (B || C) return null
        return { text: { kind: 'tbl', key: thankYouKey }, speechKey: null, displayState: 3, subState: 0, tracksAnimFlag: false }
      }
      if ((gw & 0x8000) === 0) return null
      if (B || C) return null
      return { text: { kind: 'tbl', key: thankYouKey }, speechKey: null, displayState: 3, subState: 0, tracksAnimFlag: false }
    }
  }

  // 7. NORMAL_S (`0x6facd28d`): s != 0
  // Safety bound: each state table has 16 entries (0..15) and speech reads slot s + 1.
  if (s < 1 || s > 14) return null

  const titleKey = table[0]?.speech
  const speechKey = normalizeSpeechKey(table[s + 1]?.speech)

  const normalDisplayState: 0 | 1 | 3 = s === 0x0d ? completedDisplayState() : 3
  // Den of Evil (`titleKey === 'qstsa1q1'`, `0x6facd29e..0x6facd406`)
  if (titleKey === 'qstsa1q1') {
    const slotText = table[s]?.text ?? 'qstsnull'
    if (s === 3 || s === 4) {
      if (den > 1) {
        return {
          text: { kind: 'appendCount', key: s === 4 ? slotText : '', count: den },
          speechKey,
          displayState: normalDisplayState,
          subState: s,
          tracksAnimFlag: true,
        }
      }
      return {
        text: { kind: 'tbl', key: 'qstsa1q140' },
        speechKey,
        displayState: normalDisplayState,
        subState: s,
        tracksAnimFlag: true,
      }
    }
    return {
      text: { kind: 'tbl', key: slotText },
      speechKey,
      displayState: normalDisplayState,
      subState: s,
      tracksAnimFlag: true,
    }
  }

  // Other quests (`0x6facd40b..0x6facd554`)
  const multiCase = (!A && !B && !C && (gw & 0x2000) !== 0 && row !== 19) || (pw & 0x4000) !== 0
  if (multiCase) {
    return {
      text: {
        kind: 'tbl',
        key: multiplayer ? 'qstsThankYouComeAgainMulti' : 'qstsThankYouComeAgain',
      },
      speechKey,
      displayState: normalDisplayState,
      subState: s,
      tracksAnimFlag: true,
    }
  }

  let key = table[s]?.text ?? 'qstsnull'
  if (key === 'qstsother' && !multiplayer) {
    key = 'qstsThankYouComeAgain'
  }
  if (titleKey === 'qstsa5q2' && key === 'qstsa5q22') {
    if (barbs === 0) {
      return {
        text: { kind: 'tbl', key: 'qstsThankYouComeAgain' },
        speechKey,
        displayState: normalDisplayState,
        subState: s,
        tracksAnimFlag: true,
      }
    }
    return {
      text: { kind: 'printfCount', key: 'qstsa5q22', count: barbs },
      speechKey,
      displayState: normalDisplayState,
      subState: s,
      tracksAnimFlag: true,
    }
  }

  return {
    text: { kind: 'tbl', key },
    speechKey,
    displayState: normalDisplayState,
    subState: s,
    tracksAnimFlag: true,
  }
}
