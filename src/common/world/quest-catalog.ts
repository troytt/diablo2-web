/**
 * Pure canonical Diablo II quest catalog shared between `ui-model/` and `ui/`.
 */

import {
  CANONICAL_QUESTS_BY_ACT,
  onCanonicalQuestDataHydrated,
  type CanonicalQuestItem,
  type CanonicalQuestStage,
} from '../data/canonical-quest-data.ts'

export interface QuestEntry {
  readonly id: string
  readonly act: number
  readonly index: number
  readonly b1: number
  readonly iconKey: string
  readonly titleEn: string
  readonly titleZh: string
  readonly titleKey: string
  readonly status: 'completed' | 'active' | 'locked'
  readonly description: string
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

/**
 * Static quest catalog entries start as `locked`; the live status comes exclusively from the server
 * quest-flag block (`0x29` GameQuestLog / `0x28` QuestInfo) via `WorldPanelsHud.applyServerQuestFlags()`.
 */
export function createQuestEntry(item: CanonicalQuestItem): QuestEntry {
  return {
    ...item,
    status: 'locked',
    description: `${item.objectiveZh} (目标: ${item.rewardSummaryZh})`,
  }
}

const actQuests1: QuestEntry[] = []
const actQuests2: QuestEntry[] = []
const actQuests3: QuestEntry[] = []
const actQuests4: QuestEntry[] = []
const actQuests5: QuestEntry[] = []
const allQuestsBacking: QuestEntry[] = []

function rebuildQuestCatalog(): void {
  const buckets = [actQuests1, actQuests2, actQuests3, actQuests4, actQuests5] as const
  allQuestsBacking.length = 0
  for (let i = 0; i < 5; i += 1) {
    const bucket = buckets[i]!
    bucket.length = 0
    for (const item of CANONICAL_QUESTS_BY_ACT[i + 1] ?? []) {
      const entry = createQuestEntry(item)
      bucket.push(entry)
      allQuestsBacking.push(entry)
    }
  }
}

rebuildQuestCatalog()
onCanonicalQuestDataHydrated(rebuildQuestCatalog)

export const ACT_QUESTS: Readonly<Record<number, readonly QuestEntry[]>> = {
  1: actQuests1,
  2: actQuests2,
  3: actQuests3,
  4: actQuests4,
  5: actQuests5,
}

export function getActQuests(act: number): readonly QuestEntry[] {
  const quests = ACT_QUESTS[act]
  if (!quests) {
    throw new Error(`Invalid quest act index: ${act} (expected 1..5)`)
  }
  return quests
}

/** Flat list of all 27 canonical Diablo II quests across Acts 1..5. */
export const ALL_QUESTS: readonly QuestEntry[] = allQuestsBacking
