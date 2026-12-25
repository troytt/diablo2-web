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

import { CANONICAL_QUEST_STATE_TABLES } from '../../common/data/canonical-quest-data.ts'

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

/** Quest Log descriptor row of A2Q6 The Seven Tombs (`QUEST_LOG_DESCRIPTORS[14]`). */
export const A2Q6_QUEST_LOG_ROW = 14
/** A2Q6 state-table page index that shows the True Tomb symbol (`[rec + 0x265] == 7`, `D2Client.dll` `0x6facf477`). */
export const A2Q6_TRUE_TOMB_PAGE_SLOT = 7
/** TBL key of that page (`[rec + 0x5] == 0x3a0`, `D2Client.dll` `0x6facf46c`): "The Symbol of the True Tomb of Tal Rasha." */
export const A2Q6_TRUE_TOMB_TEXT_KEY = 'qstsa2q61a'
/** `invps.dc6`: 7 frames of 102x93, one per Tal Rasha tomb (`D2Client.dll` `0x6facda26`). */
export const INVPS_FRAME_W = 102
export const INVPS_FRAME_H = 93
/**
 * `invps.dc6` bottom-left anchor relative to the quest panel origin: `x = [0x6fbcb9a0] + 0x6e`,
 * `y = [0x6fbcb9a4] + screenH - 0x6e` (`D2Client.dll` `0x6facf5bd..0x6facf5dd`) = `(110, 370)` in 800x600.
 */
export const INVPS_DRAW_REL_X = 0x6e
export const INVPS_DRAW_REL_BOTTOM_Y = 370

/**
 * Port of `D2Client.dll` `0x6facf46c..0x6facf480` + `0x6facf589..0x6facf5b5` (Issue #1008):
 * returns the `invps.dc6` frame to draw in the Quest Log text box, or `null` when no symbol is drawn.
 *
 * The symbol is drawn only when the selected quest is A2Q6 (selected slot `[0x6fbd23f9] == 5` on the Act II tab)
 * and its current page is state-table slot 7 (`qstsa2q61a`). The frame is the server tomb offset
 * (`S2C 0x50` type 1, `0x6facc740` -> `[0x6fbd23e8]`), replaced by `0` when `< 0` or `> 6`.
 */
export function trueTombSymbolFrame113c(
  questId: string,
  page: QuestLogPage | null | undefined,
  tombOffset: number | null | undefined,
): number | null {
  if (questId !== 'a2q6') return null
  if (page?.text.key !== A2Q6_TRUE_TOMB_TEXT_KEY) return null
  const offset = (tombOffset ?? 0) | 0
  return offset < 0 || offset > 6 ? 0 : offset
}

export interface QuestSelectRequest {
  readonly seq: number
  readonly act: number
  readonly local: number
}

/**
 * Stateful client Quest Log & Quest Alert controller (`D2Client.dll` `0x6fbd23d8..0x6fbd3395`).
 */
/** Disjoint high client-only unit ID base for Baal throne chickens (`0x6FACE070`), avoiding collision with server monster IDs `1..N`. */
export const BAAL_THRONE_CLIENT_MONSTER_UNIT_ID_BASE_113C = 0x7f110000

/** `D2Client.dll 0x6FB02425`: SpecialQuestEvent 13 (Diablo killed) arms a 90-second (`0x5A`) endgame countdown. */
export const ENDGAME_COUNTDOWN_DIABLO_KILL_SEC_113C = 0x5a
/** `D2Client.dll 0x6FB02E08`: banner deferred while dying Diablo (`mode != 0x0C`) and `deadline - 70 > now`. */
export const ENDGAME_COUNTDOWN_DEFER_THRESHOLD_SEC_113C = 0x46
/** `D2Client.dll 0x6FB02E36`: `string.tbl` index `0x13E9` (`5097`) for the closing countdown banner. */
export const ENDGAME_COUNTDOWN_TBL_ID_113C = 0x13e9
/** Verified `d2data.mpq` `data\\local\\lng\\eng\\string.tbl[5097]` format string. */
export const ENDGAME_COUNTDOWN_DEFAULT_TEXT_ENG_113C = '%d Seconds Until Game Ends'
export const ENDGAME_COUNTDOWN_DEFAULT_TEXT_CHI_113C = '距離遊戲結束還有 %d 秒'
/** `D2Client.dll 0x6FB02E84`: constant baseline Y (`0x177` = 375) of the endgame countdown banner. */
export const ENDGAME_COUNTDOWN_DRAW_Y_113C = 0x177
/** `D2Client.dll 0x6FB02E54`: `D2Win.#10184` font index `0x0D` (`13`, `fontingamechat`). */
export const ENDGAME_COUNTDOWN_FONT_ID_113C = 0x0d
/** `D2Client.dll 0x6FB02E80`: `D2Win.#10150` color index `0x09` (`9`, `yellow`). */
export const ENDGAME_COUNTDOWN_COLOR_ID_113C = 0x09

/** Snapshot payload synced from `QuestLogState` + `ClientWorld` into `HudManager.endgameQuestState113c`. */
export interface EndgameQuestHudState113c {
  readonly countdownDeadlineSec: number
  readonly countdownSec: number
  readonly classicEndgameCompleted: boolean
  readonly classicEndgameTitleFlag: boolean
  readonly classicEndgameTitleBits: number
  readonly expansionDiabloCompleted: boolean
  readonly baalQuestCompletedFlag: boolean
  readonly diabloDeathUnitId: number
  readonly diabloStillDying: boolean
}

/**
 * `D2Client.dll 0x6FB02D90..0x6FB02E13`: returns visible remaining seconds for the endgame countdown banner,
 * or `0` when inactive, expired (`deadline <= now`), or deferred while Diablo (`[0x6FBA2134]`) is still in a
 * non-`MONMODE_DEAD` (`!= 0x0C`) mode and `deadline - 70 > now` (`0x6FB02E08..0x6FB02E0D`).
 */
export function computeVisibleEndgameCountdownSec113c(
  deadlineSec: number,
  nowSec: number,
  diabloDeathUnitId = -1,
  diabloStillDying = false,
): number {
  if (!Number.isFinite(deadlineSec) || !Number.isFinite(nowSec)) return 0
  const deadline = Math.trunc(deadlineSec)
  const now = Math.floor(nowSec)
  if (deadline <= 0 || deadline <= now) return 0
  if (
    diabloDeathUnitId !== -1 &&
    diabloStillDying &&
    deadline - ENDGAME_COUNTDOWN_DEFER_THRESHOLD_SEC_113C > now
  ) {
    return 0
  }
  return deadline - now
}

/** Formats the `string.tbl` `0x13E9` (`5097`) endgame countdown banner (`D2Client.dll 0x6FB02E36..0x6FB02E4B`). */
export function formatEndgameCountdownText113c(
  remainingSec: number,
  lang: 'ENG' | 'CHI',
  template?: string | null,
): string {
  const sec = Math.max(0, Math.trunc(remainingSec))
  const fmt =
    template && template.includes('%d')
      ? template
      : lang === 'ENG'
        ? ENDGAME_COUNTDOWN_DEFAULT_TEXT_ENG_113C
        : ENDGAME_COUNTDOWN_DEFAULT_TEXT_CHI_113C
  return fmt.replace('%d', String(sec))
}

/** Builds the HUD endgame sync payload (`0x6FB021A0` / `0x6FB02420` / `0x6FB02600` / `0x6FB02D90`). */
export function buildEndgameQuestHudSyncState113c(
  questLog: QuestLogState,
  diabloMode: number | null,
): EndgameQuestHudState113c {
  return {
    countdownDeadlineSec: questLog.endgameCountdownDeadlineSec,
    countdownSec: questLog.endgameCountdownSec,
    classicEndgameCompleted: questLog.classicEndgameCompleted,
    classicEndgameTitleFlag: questLog.classicEndgameTitleFlag,
    classicEndgameTitleBits: questLog.classicEndgameTitleBits,
    expansionDiabloCompleted: questLog.expansionDiabloCompleted,
    baalQuestCompletedFlag: questLog.baalQuestCompletedFlag,
    diabloDeathUnitId: questLog.diabloDeathUnitId,
    diabloStillDying: questLog.diabloDeathUnitId !== -1 && diabloMode !== null && diabloMode !== 12,
  }
}

export class QuestLogState {
  /** `0x6fbd2496` (`41B` status byte array; `0x6fbd2495` in the binary precedes it with `0x52` opcode). */
  readonly statusBytes = new Uint8Array(QUEST_LOG_ROW_COUNT)
  /** `0x6fbd23d8`: `0` = idle, `1` = alert pending, `2` = quest log panel open. */
  alertState: 0 | 1 | 2 = 0
  /** UI `0x11` (`0x6fbaadc4`): whether the bottom-left "Quest Log" alert button is shown. */
  alertVisible = false
  /** `0x6fbd23f0`: whether the alert button is currently held down by the mouse. */
  alertPressed = false
  /** `0x6fbd23f4` (`5 × i32`, initialized to `-1`): per-act highlighted local quest index (`0..5`). */
  readonly highlights = new Int32Array([-1, -1, -1, -1, -1])
  /**
   * `D2Client.dll [0x6FBD23FD + act * 4]` (v1.13c): the quest slot last committed by a click in each
   * act tab. All five are initialised to -1 (`0x6FACCCB1..0x6FACCCC5`) and written on the icon
   * mouse-up commit (`0x6FACEE28..0x6FACEE2E`).
   */
  readonly rememberedSelection = new Int32Array([-1, -1, -1, -1, -1])
  /**
   * Expansion game on an expansion client: the capability call at `0x6FACDAAC` and the game flag
   * `[0x6FBC9854]` (`0x6FACDAB5`), mirrored by the world on S2C 0x01.
   */
  expansion = true
  /** `0x6fbd23e4`: Den of Evil remaining monster counter (`S2C 0x5D` `flags & 0x20` / `S2C 0x50` type 1). */
  den = 0
  /** `0x6fbd23e8`: Tal Rasha tomb offset (`S2C 0x50` type 1). */
  tombOffset = 0
  /** `0x6fbd23ec`: Rescue on Mount Arreat remaining soldiers (`S2C 0x5D` `q=0x20` / `S2C 0x50` type 1). */
  barbs = 0
  /** `0x6fbc3950..0x6fbc395b` (12B): full 6 u16 words copied by `S2C 0x50` type 4 (`0x6fb2acc0`). */
  cairnStoneWords: [number, number, number, number, number, number] | null = null
  /** First 5 stone indices derived from `cairnStoneWords` (`S2C 0x50` type 4 -> `0x6fb2acc0`). */
  cairnStoneOrder: [number, number, number, number, number] | null = null
  /** `0x6fbc3b14`: Cairn scroll display state zeroed by `S2C 0x50` type 4 (`0x6fb2ace3`). */
  cairnScrollState = 0
  /** `BYTE [0x6fbd339f]`: set to `true` by `S2C 0x50` type 36 (`0x6fb12e7f`, consumed by `0x6face070` to spawn class `0x95`). */
  baalThroneMonsterPending = false
  /** `DWORD [0x6fbd33a5]`: `u16@3` written by `S2C 0x50` type 36 (`0x6fb12e86`). */
  baalThroneMonsterArg = 0
  /** `BYTE [0x6fbd33a0]`: set to `true` once `0x6face070` spawns client-only class `0x95` monsters (checked by `0x6facd6e0`). */
  baalThroneMonsterSpawned = false
  /** `DWORD [0x6fbd33a1]`: v1.13c sequence GUID (`0x6fb8e834`) of the last client-only class `0x95` monster spawned by `0x6face070`. */
  baalThroneLastMonsterGuid = 0
  /** Disjoint `ClientWorld._units` ID of the last spawned client-only class `0x95` monster (prevents overwriting server `monster:1..N`). */
  baalThroneLastMonsterWorldUnitId = 0
  /** `DWORD [0x6fb8e834]`: monotonic client-side unit GUID allocator (initializes to `1` in `.data`, so first `inc` yields `2`). */
  private clientMonsterGuidSeq = 1
  /** Monster classes from `preloadedMonsterClasses` already dispatched to a consumer. */
  readonly consumedPreloadedMonsterClasses = new Set<number>()
  /** `BYTE [0x6fbcc29c]`: set to `true` by `S2C 0x50` type 2 (`0x6faf5ea1`) when `PopupHireling` pref is 0. */
  popupHirelingTip = false
  /** `DWORD [0x6fbaae0c]` (UI `0x23`): opened by `S2C 0x50` type 2 via `SetUIState(0x23, 0, 0)` on expansion while alive (`0x6faf5e78 -> 0x6fb727db..e6`). */
  mercIconOpen = false
  /** `cx` (`u16@3`) passed to `0x6faf5e50` on `S2C 0x50` type 2 (hired merc name ID). */
  lastHiredMercNameId: number | null = null
  /** `DWORD [0x6fbcc284]`: cleared to `0` by `S2C 0x50` type 2 (`0x6faf5e6e`). */
  hireListPendingFlag = 0
  /** `DWORD [0x6fbc9731]`: set to `1` by `S2C 0x50` type 3 (`0x6faf6623`) when `0x6faf6150()` returns an active NPC. */
  npcQuestSpecialFlag = 0
  /** `WORD [0x6fbc9735]`: set to `3` by `S2C 0x50` type 3 (`0x6faf6631`) when `0x6faf6150()` returns an active NPC. */
  npcQuestSpecialType = 0
  /** `DWORD [0x6fbcc3a4]`: set to `true` by `S2C 0x50` type 23 (`0x6fb12ec7`) and `S2C 0x5D` `flags&1, q=23` (`0x6face1ac`). */
  diabloQuestEventFlag = false
  /** `DWORD [0x6fbcc404]`: set to `true` by `S2C 0x50` type 23 (`0x6fb12ec2`). */
  gameExitFlag404 = false
  /** `DWORD [0x6fba8c9c]`: cleared to `0` by `S2C 0x50` type 23 (`0x6fb12eb8`). */
  gameLoopActiveFlag = 1
  /** `BYTE [0x6fbcc400]`: deferred Tainted Sun eclipse set by `S2C 0x5D` `flags&1, q=10` (`0x6faf385f`) when `gpAct == NULL`. */
  pendingEclipse = false
  /** `BYTE [0x6fbbf2f4]`: expansion Diablo kill completion flag (`S2C 0x5D` `flags&2, q=23`, `0x6face24e`). */
  expansionDiabloCompleted = false
  /** `BYTE [0x6fbbf2f0]`: classic Diablo endgame completion flag (`S2C 0x5D` `flags&2, q=23`, `0x6face263`). */
  classicEndgameCompleted = false
  /** `DWORD [0x6fbcc388]`: classic endgame flag set by `0x6faf2bd0` (`0x6faf2be6`). */
  classicEndgameTitleFlag = false
  /** `WORD [pGameInfo+0x1EB]`: title progression bits seeded from character flags and updated by `0x6faf2bd0` (`(prev & 0xe0ff) | ((diff + 1) << 10)`). */
  classicEndgameTitleBits = 0

  /**
   * Seeds `WORD [pGameInfo + 0x1EB]` (`classicEndgameTitleBits`) from the active character's flags word
   * on game entry so `TriggerClassicEndgame` (`0x6faf2bd0`) preserves low flags (hardcore `0x04`, etc.)
   * and upper bits (`0xe000`) when writing `(cur & 0xe0ff) | ((difficulty + 1) << 10)`.
   */
  seedClassicEndgameFlags113c(flagsWord: number): void {
    this.classicEndgameTitleBits = flagsWord & 0xffff
  }
  /** `DWORD [0x6fbcc3ac]`: Baal quest completion flag (`S2C 0x5D` `flags&2, q=36`, `0x6face2cd`). */
  baalQuestCompletedFlag = false
  /** `DWORD [0x6fbcc2e8]`: endgame countdown deadline (`Fog.#10055() + dur`) set once by `0x6fb021a0` or unconditionally (`+0x5A`) by `0x6fb02420`. */
  endgameCountdownDeadlineSec = 0
  /** Duration in seconds recorded when `endgameCountdownDeadlineSec` was armed by `0x6fb021a0` / `0x6fb02420`. */
  endgameCountdownSec = 0
  /** `DWORD [0x6fba2134]`: Diablo `dwUnitId` recorded by `0x6fb02600` on MonUMod-22 `mode == 0` death (`-1` when unset/null; read by `0x6fb02d90`). */
  diabloDeathUnitId = -1
  /** Monster classes requested for preloading via `0x6fb1a0c0` (e.g. `0xD3` Duriel on `S2C 0x5D` `flags&1, q=13`). */
  readonly preloadedMonsterClasses = new Set<number>()
  /** `0x6FBD24C0`: last-seen sub-state byte per quest descriptor row (`0..40`). */
  readonly lastSeenSubStates = new Uint8Array(QUEST_LOG_ROW_COUNT)
  /** `0x6FBD3365`: per-slot (`0..5`) completion animation frame index (`0..25`). */
  readonly animFrames = new Int32Array(6)
  /** `0x6FBD337D`: per-slot (`0..5`) last frame-advance timestamp (`GetTickCount`). */
  readonly animLastTickMs = new Float64Array(6)
  /** `0x6FBD23F3`: whether replayed quest speech is currently active (swallows panel clicks). */
  speaking = false
  /** UI `0x0F` (`0x6fbaad98`): whether the Quest Log panel is currently open. */
  questPanelOpen = false
  /** `0x6fbd3395`: active 0-based act tab (`0..4`). */
  actTab = 0
  /** Monotonic selection update emitted by `0x5D` (while open) or `0x52`. */
  selectRequest: QuestSelectRequest | null = null
  private selectSeq = 0

  private pushSelectRequest(act: number, local: number): void {
    this.selectSeq++
    this.selectRequest = { seq: this.selectSeq, act, local }
  }

  /**
   * Handle `S2C 0x5D` (`D2Client.dll 0x6fb5f8f0 -> 0x6face160`), including all 5 client event branches
   * and the `alertState === 0` UI conflict table walk (`0x6face42e..0x6face483`, jump table `0x6face5d4`).
   * Returns structured side effects for `ClientWorld` / `OnlineSession` to execute.
   */
  apply5D(
    questId: number,
    alertFlags: number,
    filterStatus: number,
    extraSigned: number,
    context: {
      readonly denQuestWord: number
      readonly playerDeadOrDying: boolean
      readonly expansion?: boolean | undefined
      readonly difficulty?: number | undefined
      readonly hasLoadedAct?: boolean | undefined
      readonly nowSec?: number | undefined
      /** Currently open 1.13c UI IDs (`0x6fbaad80`). */
      readonly openUiIds?: Iterable<number> | undefined
      /** Optional policy resolver `desc[openUi][0x11]` (`+0x44`); defaults to verified `0x6fb8d538[i]+0x44`. */
      readonly uiConflictPolicy?: ((openUiId: number) => number) | undefined
      /** `BYTE [0x6FBD23F3]` (`bSpeaking`): suppresses selected-quest switch while replay speech is active (`0x6FACE523`). */
      readonly bSpeaking?: boolean | undefined
    },
  ): Quest5DSideEffects {
    const q = questId & 0xff
    const flags = alertFlags & 0xff
    const state = filterStatus & 0xff
    const s16 = (extraSigned << 16) >> 16
    const soundIds: number[] = []
    const uiCloseIds: number[] = []
    let chatTblId: number | undefined
    let clearMonsterSelectableClassId: number | undefined
    let preloadMonsterClassId: number | undefined
    let triggerEclipse = false
    let startEndgameCountdownSec: number | undefined
    let uiCancelNpc = false
    let abortedByUiConflict = false

    const result = (): Quest5DSideEffects => ({
      soundIds,
      uiCloseIds,
      uiCancelNpc,
      abortedByUiConflict,
      triggerEclipse,
      ...(chatTblId !== undefined ? { chatTblId } : {}),
      ...(clearMonsterSelectableClassId !== undefined ? { clearMonsterSelectableClassId } : {}),
      ...(preloadMonsterClassId !== undefined ? { preloadMonsterClassId } : {}),
      ...(startEndgameCountdownSec !== undefined ? { startEndgameCountdownSec } : {}),
    })

    // 1. flags & 0x01 -> jump table 0x6face554 (idx table 0x6face574 for q - 3 in 0..30), return.
    if ((flags & 0x01) !== 0) {
      switch (q) {
        case 3: // 0x6face1ba: "The Horadric Malus has been returned to the Monastery."
          chatTblId = 0x0e7c
          break
        case 4: // 0x6face1d2: 0x6fb553a0(0x6facc920) clear UNITFLAG_SELECTABLE (0x2) on monster class 0x92
          clearMonsterSelectableClassId = 0x92
          break
        case 10: // 0x6face1fa -> 0x6faf3830: D2Common.#10358(gpAct, pRoom, 5, 0, 1) or [0x6fbcc400]=1
          if (context.hasLoadedAct) {
            triggerEclipse = true
          } else {
            this.pendingEclipse = true
          }
          break
        case 13: // 0x6face198: 0x6fb1a0c0(0xD3, 1) preload Duriel
          this.preloadedMonsterClasses.add(0xd3)
          preloadMonsterClassId = 0xd3
          break
        case 15: // 0x6face1e2: "The minions of Diablo have taken back Lam Esen's Tome."
          chatTblId = 0x0e7e
          break
        case 23: // 0x6face1aa: [0x6fbcc3a4] = 1
          this.diabloQuestEventFlag = true
          break
        case 33: // 0x6face205: 0x6fb38a70(0xED)
          soundIds.push(0xed)
          break
        default:
          break
      }
      return result()
    }

    // 2. flags & 0x02 -> jump table 0x6face594 (idx table 0x6face5b0 for q - 4 in 0..32), return.
    if ((flags & 0x02) !== 0) {
      switch (q) {
        case 4: // 0x6face26b
          soundIds.push(0xf1)
          break
        case 8:
        case 15:
        case 18:
        case 22:
        case 35: // 0x6face2b3
          soundIds.push(0x07)
          break
        case 23: // 0x6face243: expansion vs classic endgame completion
          if (context.expansion !== false) {
            this.expansionDiabloCompleted = true
          } else {
            // 0x6faf2bd0: [0x6fbcc388]=1, [pGameInfo+0x1EB] = (cur & 0xe0ff) | ((diff + 1) << 10); then [0x6fbbf2f0]=1
            const diff = (context.difficulty ?? 0) & 0xff
            this.classicEndgameTitleFlag = true
            this.classicEndgameTitleBits =
              ((this.classicEndgameTitleBits & 0xe0ff) | (((diff + 1) << 10) & 0xffff)) & 0xffff
            this.classicEndgameCompleted = true
          }
          break
        case 32: // 0x6face283
          soundIds.push(0xd9)
          break
        case 33: // 0x6face29b
          soundIds.push(0xf3)
          break
        case 36: // 0x6face2cb: [0x6fbcc3ac] = 1
          this.baalQuestCompletedFlag = true
          break
        default:
          break
      }
      return result()
    }

    // 3. flags === 0x10 -> quest sound triggers (0x6face2db..0x6face32e), return.
    if (flags === 0x10) {
      if (q === 10) {
        soundIds.push(0x998, 0x9aa)
      } else if (q === 33) {
        soundIds.push(s16)
      }
      return result()
    }

    // 4. flags & 0x20 -> counter / unit-flag / Diablo countdown updates (0x6face32f..0x6face42b).
    if ((flags & 0x20) !== 0) {
      if (q === 0x20) {
        this.barbs = s16
        // Fall through to common path.
      } else if (q === 0x21) {
        // 0x6face38c: 0x6fb553a0(0x6facc900) clear UNITFLAG_SELECTABLE (0x2) on monster class 0x20F
        clearMonsterSelectableClassId = 0x20f
        return result()
      } else {
        // Den of Evil counter branch (0x6face39c..0x6face42b)
        if ((context.denQuestWord & 0x0001) !== 0 || (context.denQuestWord & 0x0002) !== 0) {
          return result()
        }
        this.den = s16
        const row1 = questLogRowIndex(1)
        if (s16 > 5 || s16 < 0) {
          this.den = 666
          if (row1 >= 0) this.statusBytes[row1] = state
          return result()
        }
        if (s16 !== 5) {
          if (row1 >= 0) this.statusBytes[row1] = state
          return result()
        }
        if (q === 0x17) {
          // 0x6face407..0x6face42b -> 0x6fb021a0(max(1, s16)): arm endgame countdown timer once while [0x6fbcc2e8]==0.
          const dur = s16 < 1 ? 1 : s16
          startEndgameCountdownSec = dur
          this.armEndgameCountdownOnce113c(dur, Math.max(1, Math.floor(context.nowSec ?? 1)))
          return result()
        }
        // When s16 === 5 and q !== 0x17, fall through to common path (pops the Quest Alert button).
      }
    }

    // 5. Common path (0x6face344)
    if (this.alertState !== 0) {
      if (!this.questPanelOpen) return result()
      const row = questLogRowIndex(q)
      if (row < 0) return result()
      this.statusBytes[row] = state
      const desc = QUEST_LOG_DESCRIPTORS[row]!
      const isSpeaking = context.bSpeaking ?? this.speaking
      // D2Client.dll 0x6FACE523: mov cl, BYTE PTR ds:0x6fbd23f3; skip selection update while speech plays.
      if (desc.act === this.actTab && !isSpeaking) {
        this.pushSelectRequest(desc.act, desc.local)
      }
      return result()
    }

    // 6. Common path when alertState === 0 (0x6face42e..0x6face4fc):
    // Walk open UI descriptors 0..37, dispatching desc[i]+0x44 (column 0x11) via jump table 0x6face5d4:
    //   0 = coexist, 1 = close UI i, 2/3/>4 = abort without showing alert, 4 = cancel NPC interaction.
    const openSet = new Set<number>()
    if (context.openUiIds) {
      for (const id of context.openUiIds) openSet.add(id)
    }
    if (this.questPanelOpen) openSet.add(0x0f)
    if (this.alertVisible) openSet.add(0x11)
    const resolveConflict = context.uiConflictPolicy ?? defaultQuestAlertUiConflict0x6FB8D538
    const sortedOpen = [...openSet].sort((a, b) => a - b)
    for (const uiId of sortedOpen) {
      const policy = resolveConflict(uiId)
      if (policy === 0) {
        continue
      } else if (policy === 1) {
        uiCloseIds.push(uiId)
      } else if (policy === 4) {
        uiCancelNpc = true
      } else {
        // policy 2, 3, or >4 -> jump to 0x6face4fc (abort before setting alertVisible / alertState)
        abortedByUiConflict = true
        return result()
      }
    }
    if (!context.playerDeadOrDying) {
      this.alertVisible = true
    }
    const row = questLogRowIndex(q)
    if (row >= 0) {
      const desc = QUEST_LOG_DESCRIPTORS[row]!
      if (desc.act >= 0 && desc.act < this.highlights.length) {
        this.highlights[desc.act] = desc.local
      }
    }
    this.alertState = 1
    return result()
  }

  /**
   * Handle `S2C 0x52` (`0x6facdd50`): copy the 41 quest status bytes, clear `alertPressed`,
   * and run `selectForActTab(actTab, true)` (consuming highlights even if the panel is closed).
   */
  apply52(bytes: ArrayLike<number>): void {
    const len = Math.min(QUEST_LOG_ROW_COUNT, bytes.length)
    for (let i = 0; i < len; i++) {
      this.statusBytes[i] = (bytes[i] ?? 0) & 0xff
    }
    this.alertPressed = false
    const local = this.selectForActTab(this.actTab, true)
    this.pushSelectRequest(this.actTab, local)
  }

  /**
   * Handle `S2C 0x50` (`D2Client.dll 0x6fb5d4b0 -> 0x6fb12e60`, jump table `0x6fb12ed0` / index table `0x6fb12eec`):
   * - `type === 1` (`0x6facc740`): update `den` (`0x6fbd23e4`), `tombOffset` (`0x6fbd23e8`), `barbs` (`0x6fbd23ec`).
   * - `type === 2` (`0x6faf5e50`): clear `[0x6fbcc284]=0`, call `SetUIState(0x23, 0, 0)` (`edx=0` = OPEN expansion merc portrait icon `[0x6fbaae0c]`, skipped when `!expansion` per `0x6fb727db..e6` or dead per `0x6fb72883`), and set `popupHirelingTip` (`[0x6fbcc29c]=1`).
   * - `type === 3` (`0x6faf65f0`; `type === 6` shares fn & no-ops on `wType != 3`): when `0x6faf6150() != 0`, set `[0x6fbc9731]=1` & `[0x6fbc9735]=3`.
   * - `type === 4` (`0x6fb2acc0`; `type === 13` shares fn & no-ops on `wType != 4`): copy all 12B (6 u16 words) to `0x6fbc3950` and zero `[0x6fbc3b14]`; does NOT auto-open barkscroll.
   * - `type === 23` (`0x6fb12eae`): call `0x6fac4660` (C2S `0x69` LeaveGame), clear `[0x6fba8c9c]=0`, set `[0x6fbcc404]=1` & `[0x6fbcc3a4]=1`.
   * - `type === 36` (`0x6fb12e7b`): set `BYTE [0x6fbd339f]=1` and `DWORD [0x6fbd33a5]=u16@3` (client monster class `0x95` spawn in `0x6face070`); never touches `barbs`.
   */
  apply50(
    words: ArrayLike<number>,
    context?: {
      readonly hasInteractingNpc?: boolean | undefined
      readonly popupHirelingDisabled?: boolean | undefined
      readonly expansion?: boolean | undefined
      readonly playerDeadOrDying?: boolean | undefined
    },
  ): Quest50SideEffects {
    const type = (words[0] ?? 0) & 0xffff
    if (type === 1) {
      this.den = (words[1] ?? 0) & 0xffff
      this.tombOffset = (words[2] ?? 0) & 0xffff
      this.barbs = (words[3] ?? 0) & 0xffff
      return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: false }
    }
    if (type === 2) {
      this.lastHiredMercNameId = (words[1] ?? 0) & 0xffff
      this.hireListPendingFlag = 0
      // D2Client.dll 0x6faf5e65..0x6faf5e78 -> SetUIState(ecx=0x23, edx=0, 0):
      // edx===0 is OPEN; 0x6fb727db..0x6fb727e6 skips UI 0x23 on Classic (!expansion),
      // and 0x6fb72883..0x6fb72893 skips setting [0x6fbaae0c]=1 while the local player is dead/dying.
      const openMercIconUi = context?.expansion !== false && !context?.playerDeadOrDying
      if (openMercIconUi) {
        this.mercIconOpen = true
      }
      const popupHirelingTip = !context?.popupHirelingDisabled
      if (popupHirelingTip) {
        this.popupHirelingTip = true
      }
      return { openMercIconUi, popupHirelingTip, sendLeaveGame0x69: false }
    }
    if (type === 3) {
      if (context?.hasInteractingNpc) {
        this.npcQuestSpecialFlag = 1
        this.npcQuestSpecialType = 3
      }
      return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: false }
    }
    if (type === 4) {
      const w1 = (words[1] ?? 0) & 0xffff
      const w2 = (words[2] ?? 0) & 0xffff
      const w3 = (words[3] ?? 0) & 0xffff
      const w4 = (words[4] ?? 0) & 0xffff
      const w5 = (words[5] ?? 0) & 0xffff
      const w6 = (words[6] ?? 0) & 0xffff
      this.cairnStoneWords = [w1, w2, w3, w4, w5, w6]
      this.cairnStoneOrder = [w1, w2, w3, w4, w5]
      this.cairnScrollState = 0
      return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: false }
    }
    if (type === 23) {
      this.gameLoopActiveFlag = 0
      this.gameExitFlag404 = true
      this.diabloQuestEventFlag = true
      return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: true }
    }
    if (type === 36) {
      this.baalThroneMonsterPending = true
      this.baalThroneMonsterArg = (words[1] ?? 0) & 0xffff
      return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: false }
    }
    // Includes type === 6 (0x6faf65f0 checks wType == 3) and type === 13 (0x6fb2acc0 checks wType == 4).
    return { openMercIconUi: false, popupHirelingTip: false, sendLeaveGame0x69: false }
  }

  /**
   * `D2Client.dll` `0x6FACDA90` (v1.13c): select a quest for `act` (`0..4`).
   *
   * - `0x6FACDAAC..0x6FACDAC7`: in a non-expansion game `act == 4` returns at once with selection -1
   *   and without touching the highlights.
   * - `0x6FACDB3E..0x6FACDB85`: `highlights[act] != -1` selects it.
   * - otherwise (`0x6FACDC59..0x6FACDC7F`) the slot remembered for the act (`rememberedSelection`)
   *   wins, then the first quest of the act whose display state is 3 (started, unfinished), supplied
   *   by `fallbackScan` because the display states live in the world panels.
   * - `0x6FACDB4E..0x6FACDB78` / `0x6FACDC84..0x6FACDCA7`: with `reset`, all five highlights are set
   *   to -1 on both paths, whether or not `highlights[act]` was set.
   *
   * Not modelled: the scan's first priority, a quest whose icon-animation flag (`+0x263`) is set or
   * whose display state is 0 (`0x6FACDBFC..0x6FACDC13`); neither value exists in this port yet.
   */
  selectForActTab(
    act: number,
    reset: boolean,
    fallbackScan?: () => number,
    priorityScan?: () => number,
  ): number {
    if (!this.expansion && act === 4) return -1
    let selected = -1
    if (act >= 0 && act < this.highlights.length) {
      const h = this.highlights[act]!
      if (h !== -1) {
        selected = h
      } else {
        // `0x6FACDBFC..0x6FACDC13`: first quest with animFlag (+0x263) != 0 or displayState == 0 wins
        // over both `rememberedSelection[act]` and the first active (displayState == 3) quest.
        const priority = priorityScan ? priorityScan() : -1
        if (priority >= 0) {
          selected = priority
        } else {
          selected = this.resolveTabDefaultSelection(act, fallbackScan ? fallbackScan() : -1)
        }
      }
    } else if (fallbackScan) {
      selected = fallbackScan()
    }
    if (reset) {
      this.highlights.fill(-1)
    }
    return selected
  }

  /**
   * `D2Client.dll 0x6FACDB88..0x6FACDC13`: scan the act's quests using `buildQuestLogPage`,
   * updating `lastSeenSubStates` (`0x6FBD24C0`) and returning the first slot (`0..5`) whose
   * `animFlag` (`+0x263`) is non-zero or `displayState === 0`, or `-1` if none.
   */
  findPriorityQuestSlot(
    act0: number,
    playerWords: ArrayLike<number>,
    gameWords?: ArrayLike<number>,
    multiplayer = true,
  ): number {
    for (let row = 0; row < QUEST_LOG_DESCRIPTORS.length; row++) {
      const desc = QUEST_LOG_DESCRIPTORS[row]!
      if (!desc.hasTable || desc.act !== act0) continue
      const page = buildQuestLogPage({
        row,
        playerWords,
        gameWords,
        status: this.statusBytes[row] ?? 0,
        den: this.den,
        barbs: this.barbs,
        multiplayer,
      })
      if (!page) continue
      let animFlag = false
      if (page.tracksAnimFlag && page.subState !== undefined) {
        if ((page.subState & 0xff) !== this.lastSeenSubStates[row]!) {
          animFlag = true
        }
        this.lastSeenSubStates[row] = page.subState & 0xff
      } else if (page.subState !== undefined) {
        this.lastSeenSubStates[row] = page.subState & 0xff
      }
      if (animFlag || page.displayState === 0) {
        return desc.local
      }
    }
    return -1
  }

  /** `D2Client.dll 0x6FACCD89..0x6FACCDCB` / `0x6FACDCF8..0x6FACDD3A`: zero the 6 animation slots. */
  resetActAnimState(): void {
    this.animFrames.fill(0)
    this.animLastTickMs.fill(0)
  }

  /**
   * `D2Client.dll 0x6FACCA00` (guarded by `act0 < 5` per `0x6FACD8F0`): scan all displayed quests
   * in `act0` with `displayState === 0` (completed, `QUESTSTATE_BoxGrayed` bit 12 clear), set
   * bit 12 in `playerWords[fidx]` (`D2Common.#10003`), and return the `fidx` (`0x6FBA8194`) words
   * to send in 3-byte `C2S 0x58` (`QuestMessageSound`).
   */
  flushCompletingQuests(
    act0: number,
    playerWords: number[] | Uint16Array,
    gameWords?: ArrayLike<number>,
    multiplayer = true,
  ): number[] {
    if (act0 < 0 || act0 >= 5) return []
    const acked: number[] = []
    for (let row = 0; row < QUEST_LOG_DESCRIPTORS.length; row++) {
      const desc = QUEST_LOG_DESCRIPTORS[row]!
      if (!desc.hasTable || desc.act !== act0) continue
      const page = buildQuestLogPage({
        row,
        playerWords,
        gameWords,
        status: this.statusBytes[row] ?? 0,
        den: this.den,
        barbs: this.barbs,
        multiplayer,
      })
      if (page?.displayState === 0) {
        playerWords[row] = ((playerWords[row] ?? 0) | QUEST_STATE_BOX_GRAYED_MASK) & 0xffff
        acked.push(row)
      }
    }
    return acked
  }

  /** `0x6FACDC6C..0x6FACDC7F`: remembered slot of the act first, else the first display-state-3 quest. */
  resolveTabDefaultSelection(act: number, firstActive: number): number {
    const remembered =
      act >= 0 && act < this.rememberedSelection.length ? this.rememberedSelection[act]! : -1
    return remembered !== -1 ? remembered : firstActive
  }

  /** `0x6FACEE28..0x6FACEE35`: a quest icon click commits the slot and remembers it for the act. */
  rememberSelection(act: number, local: number): void {
    if (act >= 0 && act < this.rememberedSelection.length) {
      this.rememberedSelection[act] = local
    }
  }

  /**
   * Open the Quest Log panel (`0x6face940` / `0x6facea8c`).
   * Transitions `alertState` (`1 -> 0 -> 2` or `0 -> 2`), sets `questPanelOpen = true` and `actTab = act0`,
   * and returns the initial `selectedQuestIdx` from `selectForActTab(act0, false)` (without clearing highlights;
   * the subsequent `S2C 0x52` reply clears them via `selectForActTab(actTab, true)`).
   * `fallbackScan` implements the binary's omitted icon-animation-flag scan (`0x6facda90`) so a fresh
   * open with no pending highlight selects the first started, unfinished quest of the act.
   */
  openQuestLog(act0: number, fallbackScan?: () => number, priorityScan?: () => number): number {
    if (this.alertState === 1) {
      this.alertVisible = false
      this.alertPressed = false
      this.alertState = 0
    }
    this.alertState = 2
    this.questPanelOpen = true
    this.actTab = act0
    this.resetActAnimState()
    return this.selectForActTab(act0, false, fallbackScan, priorityScan)
  }

  /**
   * Close the Quest Log panel (`0x6face7e0`).
   */
  closeQuestLog(): void {
    this.questPanelOpen = false
    this.speaking = false
    if (this.alertState === 2) {
      this.alertState = 0
      this.alertPressed = false
    }
  }

  /**
   * Click an Act tab inside the open Quest Log panel (`0x6facddf0`).
   * `fallbackScan` / `priorityScan` mirror `0x6facda90`'s scan.
   */
  selectActTab(act0: number, fallbackScan?: () => number, priorityScan?: () => number): number {
    this.actTab = act0
    this.resetActAnimState()
    return this.selectForActTab(act0, true, fallbackScan, priorityScan)
  }

  /**
   * Mouse-down on UI `0x11` (`0x6facdd90`).
   * When `inside` is true, sets `alertPressed = true` and returns `true` (caller plays sound 4 and consumes the event).
   * When `inside` is false, clears `alertPressed = false` and returns `false`.
   */
  pressAlert(inside: boolean): boolean {
    if (inside) {
      this.alertPressed = true
      return true
    }
    this.alertPressed = false
    return false
  }

  /**
   * Mouse-up on UI `0x11` (`0x6facf900`).
   * When `inside && alertPressed`, hides the alert button (`alertVisible = false`), clears `alertPressed`,
   * and returns `true` so the caller opens the Quest Log (`0x6face940`).
   */
  releaseAlert(inside: boolean): boolean {
    if (inside && this.alertPressed) {
      this.alertVisible = false
      if (this.alertState === 1) {
        this.alertState = 0
      }
      this.alertPressed = false
      return true
    }
    this.alertPressed = false
    return false
  }

  /**
   * Player death/corpse check in UI `0x11` draw (`0x6face5f0` -> `0x6face606`):
   * when the alert is active and the player is dead/dying, hide the alert and reset `alertState === 1`.
   */
  notePlayerDead(): void {
    if (!this.alertVisible && this.alertState !== 1) return
    this.alertVisible = false
    if (this.alertState === 1) {
      this.alertPressed = false
      this.alertState = 0
    }
  }

  /**
   * `D2Client.dll` `0x6FACE070`: consumes `baalThroneMonsterPending` (`[0x6FBD339F] != 0`), advances
   * the local player's 64-bit LCG seed (`lo * 0x6AC690C5 + hi`), computes `count = (nextLo % 3) + 2`
   * (`2..4`), allocates client-side GUIDs via `[0x6FB8E834]` (wrapping `0xFFFFFFFF -> 0`), and returns
   * the exact client-only `UNIT_MONSTER` `classId = 0x95` (`149`, chicken) spawn descriptors at
   * `(x + (i & 1), y + (i & 1))`.
   */
  consumeBaalThroneMonsterSpawn113c(
    seed: { lo: number; hi: number },
    x: number,
    y: number,
  ): {
    readonly classId: 149
    readonly spawns: readonly { readonly guid: number; readonly worldUnitId: number; readonly x: number; readonly y: number }[]
  } | null {
    if (!this.baalThroneMonsterPending) return null
    const prod = BigInt(seed.lo >>> 0) * 0x6ac690c5n + BigInt(seed.hi >>> 0)
    const nextLo = Number(prod & 0xffffffffn) >>> 0
    const nextHi = Number((prod >> 32n) & 0xffffffffn) >>> 0
    seed.lo = nextLo
    seed.hi = nextHi
    const count = (nextLo % 3) + 2
    const baseX = Math.trunc(x)
    const baseY = Math.trunc(y)
    const spawns: { readonly guid: number; readonly worldUnitId: number; readonly x: number; readonly y: number }[] = []
    let lastGuid = 0
    let lastWorldUnitId = 0
    for (let i = 0; i < count; i += 1) {
      let nextGuid = (this.clientMonsterGuidSeq + 1) >>> 0
      if (nextGuid === 0xffffffff) nextGuid = 0
      this.clientMonsterGuidSeq = nextGuid
      lastGuid = nextGuid
      const worldUnitId = (BAAL_THRONE_CLIENT_MONSTER_UNIT_ID_BASE_113C + (nextGuid & 0xffff)) >>> 0
      lastWorldUnitId = worldUnitId
      const delta = i & 1
      spawns.push({ guid: nextGuid, worldUnitId, x: baseX + delta, y: baseY + delta })
    }
    this.baalThroneLastMonsterGuid = lastGuid
    this.baalThroneLastMonsterWorldUnitId = lastWorldUnitId
    this.baalThroneMonsterSpawned = true
    return { classId: 149, spawns }
  }

  /**
   * `D2Client.dll 0x6FB021A0`: arms `DWORD [0x6FBCC2E8]` once when `durationSec > 0` and the deadline is currently `0`.
   */
  armEndgameCountdownOnce113c(durationSec: number, nowSec: number): boolean {
    if (!Number.isFinite(durationSec) || !Number.isFinite(nowSec) || durationSec <= 0) return false
    const dur = Math.trunc(durationSec) | 0
    if (dur <= 0 || this.endgameCountdownDeadlineSec !== 0) return false
    const baseSec = Math.max(0, Math.floor(nowSec))
    this.endgameCountdownSec = dur
    this.endgameCountdownDeadlineSec = baseSec + dur
    return true
  }

  /**
   * `D2Client.dll 0x6FB02420` (SpecialQuestEvent 13, Diablo killed): unconditionally overwrites
   * `DWORD [0x6FBCC2E8]` with `Fog.#10055() + durationSec` (`0x5A` = 90 s).
   */
  setEndgameCountdownUnconditional113c(
    durationSec: number = ENDGAME_COUNTDOWN_DIABLO_KILL_SEC_113C,
    nowSec: number = Math.floor(Date.now() / 1000),
  ): void {
    const dur = Math.trunc(durationSec) | 0
    const baseSec = Math.max(0, Math.floor(nowSec))
    this.endgameCountdownSec = dur
    this.endgameCountdownDeadlineSec = baseSec + dur
  }

  /**
   * `D2Client.dll 0x6FB02600`: stores Diablo's `dwUnitId` into `DWORD [0x6FBA2134]` (`-1` when null/unset)
   * so `0x6FB02D90` can defer the countdown banner while Diablo is dying (`mode != 0x0C`) and `deadline - 70 > now`.
   */
  recordDiabloDeathUnitId113c(unitId: number | null | undefined): void {
    this.diabloDeathUnitId = unitId === null || unitId === undefined ? -1 : (unitId | 0)
  }

  /**
   * Returns visible remaining seconds for the `0x6FB021A0` / `0x6FB02420` endgame countdown (`0` when inactive,
   * expired, or deferred while Diablo is still dying and `deadline - 70 > now`, per `0x6FB02D90`).
   */
  getEndgameCountdownRemainingSec113c(nowSec: number, diabloStillDying = false): number {
    return computeVisibleEndgameCountdownSec113c(
      this.endgameCountdownDeadlineSec,
      nowSec,
      this.diabloDeathUnitId,
      diabloStillDying,
    )
  }

  /**
   * Drain newly queued monster class preloads from `preloadedMonsterClasses` (e.g. Duriel `0xD3`).
   */
  drainPendingPreloadMonsterClasses113c(): number[] {
    const out: number[] = []
    for (const cls of this.preloadedMonsterClasses) {
      if (!this.consumedPreloadedMonsterClasses.has(cls)) {
        this.consumedPreloadedMonsterClasses.add(cls)
        out.push(cls)
      }
    }
    return out
  }

  reset(): void {
    this.statusBytes.fill(0)
    this.alertState = 0
    this.alertVisible = false
    this.alertPressed = false
    this.highlights.fill(-1)
    this.rememberedSelection.fill(-1)
    this.expansion = true
    this.den = 0
    this.tombOffset = 0
    this.barbs = 0
    this.cairnStoneWords = null
    this.cairnStoneOrder = null
    this.cairnScrollState = 0
    this.baalThroneMonsterPending = false
    this.baalThroneMonsterArg = 0
    this.baalThroneMonsterSpawned = false
    this.baalThroneLastMonsterGuid = 0
    this.baalThroneLastMonsterWorldUnitId = 0
    this.clientMonsterGuidSeq = 1
    this.consumedPreloadedMonsterClasses.clear()
    this.popupHirelingTip = false
    this.mercIconOpen = false
    this.lastHiredMercNameId = null
    this.hireListPendingFlag = 0
    this.npcQuestSpecialFlag = 0
    this.npcQuestSpecialType = 0
    this.diabloQuestEventFlag = false
    this.gameExitFlag404 = false
    this.gameLoopActiveFlag = 1
    this.pendingEclipse = false
    this.expansionDiabloCompleted = false
    this.classicEndgameCompleted = false
    this.classicEndgameTitleFlag = false
    this.classicEndgameTitleBits = 0
    this.baalQuestCompletedFlag = false
    this.endgameCountdownDeadlineSec = 0
    this.endgameCountdownSec = 0
    this.diabloDeathUnitId = -1
    this.preloadedMonsterClasses.clear()
    this.lastSeenSubStates.fill(0)
    this.animFrames.fill(0)
    this.animLastTickMs.fill(0)
    this.speaking = false
    this.questPanelOpen = false
    this.actTab = 0
    this.selectRequest = null
    this.selectSeq = 0
  }
}

/** Side effects produced by `S2C 0x50 QuestItemState` (`D2Client.dll 0x6fb12e60`). */
export interface Quest50SideEffects {
  /** `type === 2` (`0x6faf5e78 -> SetUIState(0x23, 0, 0)`): open expansion merc portrait icon UI `0x23`. */
  readonly openMercIconUi: boolean
  /** `type === 2` (`0x6faf5ea1` `[0x6fbcc29c]=1`): trigger first-time hireling tutorial popup when `PopupHireling == 0`. */
  readonly popupHirelingTip: boolean
  /** `type === 23` (`0x6fb12eae -> 0x6fac4660`): emit 1-byte `C2S 0x69` (`LeaveGame`). */
  readonly sendLeaveGame0x69: boolean
}

/** Side effects produced by `S2C 0x5D QuestStatus` (`D2Client.dll 0x6face160`). */
export interface Quest5DSideEffects {
  readonly soundIds: readonly number[]
  readonly chatTblId?: number | undefined
  readonly clearMonsterSelectableClassId?: number | undefined
  readonly preloadMonsterClassId?: number | undefined
  readonly triggerEclipse: boolean
  readonly startEndgameCountdownSec?: number | undefined
  /** Open UI IDs with `desc[ui]+0x44 === 1` to close (`0x6face471`). */
  readonly uiCloseIds: readonly number[]
  /** True when an open UI had `desc[ui]+0x44 === 4` (`0x6face45b -> 0x6faf7b20`). */
  readonly uiCancelNpc: boolean
  /** True when an open UI had `desc[ui]+0x44` in `{2, 3}` or `>4` (`0x6face4fc` abort). */
  readonly abortedByUiConflict: boolean
}

/**
 * Default column `0x11` (`+0x44`) from `D2Client.dll 0x6fb8d538[0..37]`:
 * `0x0F` (questLog) = 2, `0x11` (questAlert) = 3, `0x21` (help) = 2; all other static rows = 0.
 */
function defaultQuestAlertUiConflict0x6FB8D538(openUiId: number): number {
  if (openUiId === 0x0f || openUiId === 0x21) return 2
  if (openUiId === 0x11) return 3
  return 0
}
