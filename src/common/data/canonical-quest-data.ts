/**
 * Canonical Diablo II v1.13c Quest Data.
 * Ground-truth strings extracted directly from Blizzard's string.tbl,
 * expansionstring.tbl, and patchstring.tbl.
 *
 * Pure deterministic types and in-place hydration holder. Entry points load the
 * companion `canonical-quest-data.json` payload and call `hydrateCanonicalQuestData()`.
 */

export interface CanonicalQuestStage {
  readonly key: string
  readonly stage: number
  readonly textEn: string
  readonly textZh: string
}

export interface CanonicalQuestItem {
  readonly id: string
  readonly act: number
  readonly index: number
  readonly b1: number
  readonly iconKey: string
  readonly titleKey: string
  readonly titleEn: string
  readonly titleZh: string
  readonly objectiveKey: string
  readonly objectiveEn: string
  readonly objectiveZh: string
  readonly completedKey: string
  readonly completedEn: string
  readonly completedZh: string
  readonly rewardSummaryEn: string
  readonly rewardSummaryZh: string
  readonly stages: readonly CanonicalQuestStage[]
}

export interface CanonicalQuestStateSlot {
  readonly speech: string
  readonly text: string
}

export interface CanonicalQuestDataPayload {
  readonly quests: readonly CanonicalQuestItem[]
  readonly stateTables: Readonly<Record<string, readonly CanonicalQuestStateSlot[]>>
  readonly tblStrings: Readonly<Record<string, { readonly zh: string; readonly en: string }>>
}

const questDataBacking: CanonicalQuestItem[] = []
const questByIdBacking: Record<string, CanonicalQuestItem> = {}
const questsByAct1: CanonicalQuestItem[] = []
const questsByAct2: CanonicalQuestItem[] = []
const questsByAct3: CanonicalQuestItem[] = []
const questsByAct4: CanonicalQuestItem[] = []
const questsByAct5: CanonicalQuestItem[] = []
const questStateTablesBacking: Record<number, readonly CanonicalQuestStateSlot[]> = {}
const questTblStringsBacking: Record<string, { readonly zh: string; readonly en: string }> = {}
const hydrateListeners = new Set<() => void>()
let questDataHydrated = false

export const CANONICAL_QUEST_DATA: readonly CanonicalQuestItem[] = questDataBacking

export const CANONICAL_QUEST_BY_ID: Readonly<Record<string, CanonicalQuestItem>> = questByIdBacking

export const CANONICAL_QUESTS_BY_ACT: Readonly<Record<number, readonly CanonicalQuestItem[]>> = {
  1: questsByAct1,
  2: questsByAct2,
  3: questsByAct3,
  4: questsByAct4,
  5: questsByAct5,
}

/**
 * Canonical 1.13c Quest State Tables (`D2Client.dll` `0x6fba8188`, 27 active quests keyed by `bitIdx`).
 * Each table has 16 slots (`0..15`): slot 0 stores `{ speech: titleKey, text: completedSpeechKey }`,
 * and slots `1..15` store `{ speech, text }` for server status byte `1..15` (`0x52` QuestHistory).
 */
export const CANONICAL_QUEST_STATE_TABLES: Readonly<Record<number, readonly CanonicalQuestStateSlot[]>> =
  questStateTablesBacking

/**
 * Canonical 1.13c Quest Log `.tbl` Strings (`string.tbl`, `expansionstring.tbl`, `patchstring.tbl`).
 */
export const CANONICAL_QUEST_TBL_STRINGS: Readonly<Record<string, { readonly zh: string; readonly en: string }>> =
  questTblStringsBacking

export function isCanonicalQuestDataHydrated(): boolean {
  return questDataHydrated
}

export function onCanonicalQuestDataHydrated(listener: () => void): () => void {
  hydrateListeners.add(listener)
  return () => {
    hydrateListeners.delete(listener)
  }
}

export function hydrateCanonicalQuestData(payload: CanonicalQuestDataPayload): void {
  questDataBacking.length = 0
  for (const key of Object.keys(questByIdBacking)) {
    delete questByIdBacking[key]
  }
  questsByAct1.length = 0
  questsByAct2.length = 0
  questsByAct3.length = 0
  questsByAct4.length = 0
  questsByAct5.length = 0
  for (let i = 0; i < payload.quests.length; i += 1) {
    const q = payload.quests[i]!
    questDataBacking.push(q)
    questByIdBacking[q.id] = q
    if (q.act === 1) questsByAct1.push(q)
    else if (q.act === 2) questsByAct2.push(q)
    else if (q.act === 3) questsByAct3.push(q)
    else if (q.act === 4) questsByAct4.push(q)
    else if (q.act === 5) questsByAct5.push(q)
  }
  for (const key of Object.keys(questStateTablesBacking)) {
    delete questStateTablesBacking[Number(key)]
  }
  for (const [key, value] of Object.entries(payload.stateTables)) {
    questStateTablesBacking[Number(key)] = value
  }
  for (const key of Object.keys(questTblStringsBacking)) {
    delete questTblStringsBacking[key]
  }
  for (const [key, value] of Object.entries(payload.tblStrings)) {
    questTblStringsBacking[key] = value
  }
  questDataHydrated = true
  for (const listener of hydrateListeners) {
    listener()
  }
}
