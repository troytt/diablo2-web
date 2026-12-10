import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ACT1_EXCLUDED_COW_LEVEL_ID,
  ACT1_NORMAL_MAX_LEVEL_ID,
  ACT1_NORMAL_MIN_LEVEL_ID,
  type Act1ExtractedCatalogData,
} from './extract-act1-catalog-data.ts'

export type Act1GroupId = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6'

export const ACT1_GROUP_IDS: readonly Act1GroupId[] = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6']

export type BotGoalKind =
  | 'visit-and-clear-levels'
  | 'quest-a1q1-den-of-evil'
  | 'quest-a1q2-blood-raven'
  | 'quest-a1q3-search-for-cain'
  | 'quest-a1q4-forgotten-tower'
  | 'quest-a1q5-tools-of-the-trade'
  | 'quest-a1q6-andariel-and-act2'

export const BOT_GOAL_KINDS: readonly BotGoalKind[] = [
  'visit-and-clear-levels',
  'quest-a1q1-den-of-evil',
  'quest-a1q2-blood-raven',
  'quest-a1q3-search-for-cain',
  'quest-a1q4-forgotten-tower',
  'quest-a1q5-tools-of-the-trade',
  'quest-a1q6-andariel-and-act2',
]

export interface VisitAndClearLevelsParams {
  readonly startWaypointAreaId?: number
  readonly clearRoomsPerLevel?: number
  readonly returnToTown?: boolean
  readonly primarySkillId?: number
}

export interface QuestA1Q1Params {
  readonly primarySkillId?: number
  readonly claimAkaraReward?: boolean
}

export interface QuestA1Q2Params {
  readonly startWaypointAreaId?: number
  readonly primarySkillId?: number
  readonly claimKashyaReward?: boolean
}

export interface QuestA1Q3Params {
  readonly startWaypointAreaId?: number
  readonly primarySkillId?: number
  readonly claimAkaraRing?: boolean
  readonly talkToCainInTown?: boolean
}

export interface QuestA1Q4Params {
  readonly startWaypointAreaId?: number
  readonly primarySkillId?: number
  readonly readMoldyTome?: boolean
}

export interface QuestA1Q5Params {
  readonly startWaypointAreaId?: number
  readonly primarySkillId?: number
  readonly imbueItemCode?: string
}

export interface QuestA1Q6Params {
  readonly startWaypointAreaId?: number
  readonly primarySkillId?: number
  readonly travelToAct2?: boolean
}

export type Act1GoalParams =
  | VisitAndClearLevelsParams
  | QuestA1Q1Params
  | QuestA1Q2Params
  | QuestA1Q3Params
  | QuestA1Q4Params
  | QuestA1Q5Params
  | QuestA1Q6Params

export interface Act1QuestMilestoneExpectation {
  /** Authoritative Normal `Woo!` quest word index (`1..7`, or `41` for Akara respec). */
  readonly questWordIndex: number
  /** Non-zero uint16 bitmask verified in DLL `S2C 0x28` / `0x29` player quest words. */
  readonly requiredBitsMask: number
  readonly milestoneId: string
  readonly description: string
}

export interface Act1CatalogCell {
  readonly cellId: string
  readonly group: Act1GroupId
  readonly title: string
  readonly prereqSave: string
  readonly seed: number
  readonly difficulty: 0
  readonly maxFrames: number
  readonly goal: BotGoalKind
  readonly targetLevels: readonly number[]
  readonly expectedMonsters: readonly number[]
  readonly expectedSkills: readonly number[]
  readonly expectedQuestMilestones: readonly Act1QuestMilestoneExpectation[]
  readonly params?: Act1GoalParams
}

export interface Act1CatalogDocument {
  readonly schemaVersion: 1
  readonly act: 1
  readonly difficulty: 0
  readonly excludedLevels: readonly number[]
  readonly cells: readonly Act1CatalogCell[]
}

export interface ValidateAct1CatalogOptions {
  /** Optional live 1.13c MPQ extraction for cross-checking monsters, NPC exclusions, and skill IDs. */
  readonly extractedData?: Act1ExtractedCatalogData
}

/** Exact 7 pinned K7 prerequisite save paths shared with `#2054` (validated syntactically, never via `fs.existsSync`). */
export const PINNED_K7_PREREQ_SAVES: readonly string[] = [
  'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-coldplains.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-stony-darkwood.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-blackmarsh.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-outercloister-jail.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-wp-innercloister-cata2.d2s',
  'tests/fixtures/oracle/saves/k7/k7-a1-q6-andariel-done.d2s',
]

/** Authoritative Act 1 Normal 9 waypoint area IDs (`WAYPOINT_AREA_IDS_113C[0..8]`). */
export const ACT1_WAYPOINT_AREA_IDS: readonly number[] = [1, 3, 4, 5, 6, 27, 29, 32, 35]

/** Exact 38-level G1..G6 partition (`1..38`, zero gaps, zero overlaps, excluding L39). */
export const ACT1_GROUP_LEVEL_PARTITION: Readonly<Record<Act1GroupId, readonly number[]>> = {
  G1: [1, 2, 8],
  G2: [3, 9, 13, 17, 18, 19],
  G3: [4, 10, 14, 5, 38],
  G4: [6, 11, 15, 20, 21, 22, 23, 24, 25],
  G5: [7, 12, 16, 26, 27, 28, 29, 30, 31],
  G6: [32, 33, 34, 35, 36, 37],
}

/** Valid Act 1 `Woo!` quest word indices verified from `D2Game.dll` `0x6FD2DBF0`. */
export const ACT1_VALID_QUEST_WORD_INDICES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 41]

/**
 * Canonical home levels for Act 1 preset bosses & SuperUniques whose class may not appear
 * in that floor's `Levels.txt` `mon`/`umon` columns (e.g. Blood Raven in L17, The Countess
 * `corruptrogue3` in L25, The Smith in L28, Bone Ash in L33, Andariel in L37, Griswold in L38).
 */
export const ACT1_PRESET_BOSS_HOME_LEVELS: ReadonlyMap<number, readonly number[]> = new Map([
  [0, [18]],    // Bonebreak (Crypt)
  [5, [8]],     // Corpsefire (Den of Evil)
  [11, [30]],   // Pitspawn Fouldog (Jail Level 2)
  [20, [4]],    // Rakanishu (Stony Field)
  [24, [5]],    // Treehead Woodfist (Dark Wood)
  [45, [25]],   // The Countess (Tower Cellar Level 5)
  [58, [3]],    // Bishibosh (Cold Plains)
  [66, [27]],   // Flamespike the Crawler (Outer Cloister)
  [156, [37]],  // Andariel (Catacombs Level 4)
  [160, [9]],   // Coldcrow (Cave Level 1)
  [267, [17]],  // Blood Raven (Burial Grounds)
  [276, [33]],  // Bone Ash (Cathedral)
  [365, [38]],  // Griswold (Tristram)
  [402, [28]],  // The Smith (Barracks)
])

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PREREQ_SAVE_PATH_RE = /^tests\/fixtures\/oracle\/saves\/(?:k7\/)?[a-z0-9][a-z0-9-]*\.d2s$/
const IMBUE_ITEM_CODE_RE = /^[a-z0-9]{3,4}$/

const PINNED_K7_SAVE_SET = new Set<string>(PINNED_K7_PREREQ_SAVES)
const ACT1_GROUP_SET = new Set<string>(ACT1_GROUP_IDS)
const BOT_GOAL_SET = new Set<string>(BOT_GOAL_KINDS)
const ACT1_WAYPOINT_SET = new Set<number>(ACT1_WAYPOINT_AREA_IDS)
const ACT1_QUEST_WORD_SET = new Set<number>(ACT1_VALID_QUEST_WORD_INDICES)

const ROOT_ALLOWED_KEYS = new Set<string>([
  'schemaVersion',
  'act',
  'difficulty',
  'excludedLevels',
  'cells',
])

const CELL_ALLOWED_KEYS = new Set<string>([
  'cellId',
  'group',
  'title',
  'prereqSave',
  'seed',
  'difficulty',
  'maxFrames',
  'goal',
  'targetLevels',
  'expectedMonsters',
  'expectedSkills',
  'expectedQuestMilestones',
  'params',
])

const MILESTONE_ALLOWED_KEYS = new Set<string>([
  'questWordIndex',
  'requiredBitsMask',
  'milestoneId',
  'description',
])

const GOAL_PARAM_ALLOWED_KEYS: ReadonlyMap<BotGoalKind, ReadonlySet<string>> = new Map([
  [
    'visit-and-clear-levels',
    new Set(['startWaypointAreaId', 'clearRoomsPerLevel', 'returnToTown', 'primarySkillId']),
  ],
  ['quest-a1q1-den-of-evil', new Set(['primarySkillId', 'claimAkaraReward'])],
  [
    'quest-a1q2-blood-raven',
    new Set(['startWaypointAreaId', 'primarySkillId', 'claimKashyaReward']),
  ],
  [
    'quest-a1q3-search-for-cain',
    new Set(['startWaypointAreaId', 'primarySkillId', 'claimAkaraRing', 'talkToCainInTown']),
  ],
  ['quest-a1q4-forgotten-tower', new Set(['startWaypointAreaId', 'primarySkillId', 'readMoldyTome'])],
  [
    'quest-a1q5-tools-of-the-trade',
    new Set(['startWaypointAreaId', 'primarySkillId', 'imbueItemCode']),
  ],
  [
    'quest-a1q6-andariel-and-act2',
    new Set(['startWaypointAreaId', 'primarySkillId', 'travelToAct2']),
  ],
])

const GROUP_ALLOWED_LEVELS: ReadonlyMap<Act1GroupId, ReadonlySet<number>> = new Map(
  ACT1_GROUP_IDS.map((g) => [g, new Set(ACT1_GROUP_LEVEL_PARTITION[g])]),
)

export class Act1CatalogValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Act1CatalogValidationError'
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Act1CatalogValidationError(`${context}: unknown key "${key}"`)
    }
  }
}

function assertNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Act1CatalogValidationError(`${context}: must be a non-empty string`)
  }
  return value
}

function assertBoolean(value: unknown, context: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Act1CatalogValidationError(`${context}: must be a boolean`)
  }
  return value
}

function assertIntInRange(value: unknown, min: number, max: number, context: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Act1CatalogValidationError(
      `${context}: must be an integer in [${String(min)}, ${String(max)}], got ${String(value)}`,
    )
  }
  return value
}

function validatePrereqSaveSyntax(value: unknown, context: string): string {
  const savePath = assertNonEmptyString(value, context)
  if (!PREREQ_SAVE_PATH_RE.test(savePath)) {
    throw new Act1CatalogValidationError(
      `${context}: invalid prereqSave "${savePath}" (must match tests/fixtures/oracle/saves/[k7/]<kebab-name>.d2s)`,
    )
  }
  if (savePath.startsWith('tests/fixtures/oracle/saves/k7/') && !PINNED_K7_SAVE_SET.has(savePath)) {
    throw new Act1CatalogValidationError(
      `${context}: unpinned K7 save "${savePath}" (must be one of PINNED_K7_PREREQ_SAVES)`,
    )
  }
  return savePath
}

function validateMilestone(
  raw: unknown,
  context: string,
  seenMilestoneIds: Set<string>,
): Act1QuestMilestoneExpectation {
  if (!isPlainRecord(raw)) {
    throw new Act1CatalogValidationError(`${context}: milestone must be an object`)
  }
  assertAllowedKeys(raw, MILESTONE_ALLOWED_KEYS, context)

  const questWordIndex = assertIntInRange(raw.questWordIndex, 1, 47, `${context}.questWordIndex`)
  if (!ACT1_QUEST_WORD_SET.has(questWordIndex)) {
    throw new Act1CatalogValidationError(
      `${context}.questWordIndex: ${String(questWordIndex)} is not an Act 1 Normal quest word (allowed: ${ACT1_VALID_QUEST_WORD_INDICES.join(', ')})`,
    )
  }
  const requiredBitsMask = assertIntInRange(
    raw.requiredBitsMask,
    1,
    0xffff,
    `${context}.requiredBitsMask`,
  )
  const milestoneId = assertNonEmptyString(raw.milestoneId, `${context}.milestoneId`)
  if (!KEBAB_ID_RE.test(milestoneId)) {
    throw new Act1CatalogValidationError(
      `${context}.milestoneId: "${milestoneId}" must be lowercase kebab-case`,
    )
  }
  if (seenMilestoneIds.has(milestoneId)) {
    throw new Act1CatalogValidationError(
      `${context}.milestoneId: duplicate milestoneId "${milestoneId}"`,
    )
  }
  seenMilestoneIds.add(milestoneId)

  const description = assertNonEmptyString(raw.description, `${context}.description`)
  return { questWordIndex, requiredBitsMask, milestoneId, description }
}

function validateGoalParams(
  goal: BotGoalKind,
  rawParams: unknown,
  expectedSkillSet: ReadonlySet<number>,
  context: string,
): Act1GoalParams | undefined {
  if (rawParams === undefined) return undefined
  if (!isPlainRecord(rawParams)) {
    throw new Act1CatalogValidationError(`${context}.params: must be an object when provided`)
  }
  const allowed = GOAL_PARAM_ALLOWED_KEYS.get(goal)
  if (!allowed) {
    throw new Act1CatalogValidationError(`${context}.params: no param allowlist for goal "${goal}"`)
  }
  assertAllowedKeys(rawParams, allowed, `${context}.params (${goal})`)

  const startWaypointAreaId =
    rawParams.startWaypointAreaId !== undefined
      ? (() => {
          const wpAreaId = assertIntInRange(
            rawParams.startWaypointAreaId,
            ACT1_NORMAL_MIN_LEVEL_ID,
            ACT1_NORMAL_MAX_LEVEL_ID,
            `${context}.params.startWaypointAreaId`,
          )
          if (!ACT1_WAYPOINT_SET.has(wpAreaId)) {
            throw new Act1CatalogValidationError(
              `${context}.params.startWaypointAreaId: ${String(wpAreaId)} is not a valid Act 1 waypoint area ID (allowed: ${ACT1_WAYPOINT_AREA_IDS.join(', ')})`,
            )
          }
          return wpAreaId
        })()
      : undefined
  const clearRoomsPerLevel =
    rawParams.clearRoomsPerLevel !== undefined
      ? assertIntInRange(rawParams.clearRoomsPerLevel, 1, 64, `${context}.params.clearRoomsPerLevel`)
      : undefined
  const returnToTown =
    rawParams.returnToTown !== undefined
      ? assertBoolean(rawParams.returnToTown, `${context}.params.returnToTown`)
      : undefined
  const primarySkillId =
    rawParams.primarySkillId !== undefined
      ? (() => {
          const skillId = assertIntInRange(
            rawParams.primarySkillId,
            0,
            356,
            `${context}.params.primarySkillId`,
          )
          if (!expectedSkillSet.has(skillId)) {
            throw new Act1CatalogValidationError(
              `${context}.params.primarySkillId: skill ${String(skillId)} must be included in expectedSkills`,
            )
          }
          return skillId
        })()
      : undefined
  const claimAkaraReward =
    rawParams.claimAkaraReward !== undefined
      ? assertBoolean(rawParams.claimAkaraReward, `${context}.params.claimAkaraReward`)
      : undefined
  const claimKashyaReward =
    rawParams.claimKashyaReward !== undefined
      ? assertBoolean(rawParams.claimKashyaReward, `${context}.params.claimKashyaReward`)
      : undefined
  const claimAkaraRing =
    rawParams.claimAkaraRing !== undefined
      ? assertBoolean(rawParams.claimAkaraRing, `${context}.params.claimAkaraRing`)
      : undefined
  const talkToCainInTown =
    rawParams.talkToCainInTown !== undefined
      ? assertBoolean(rawParams.talkToCainInTown, `${context}.params.talkToCainInTown`)
      : undefined
  const readMoldyTome =
    rawParams.readMoldyTome !== undefined
      ? assertBoolean(rawParams.readMoldyTome, `${context}.params.readMoldyTome`)
      : undefined
  const imbueItemCode =
    rawParams.imbueItemCode !== undefined
      ? (() => {
          const code = assertNonEmptyString(
            rawParams.imbueItemCode,
            `${context}.params.imbueItemCode`,
          )
          if (!IMBUE_ITEM_CODE_RE.test(code)) {
            throw new Act1CatalogValidationError(
              `${context}.params.imbueItemCode: "${code}" must be a 3-4 character lowercase alphanumeric item code`,
            )
          }
          return code
        })()
      : undefined
  const travelToAct2 =
    rawParams.travelToAct2 !== undefined
      ? assertBoolean(rawParams.travelToAct2, `${context}.params.travelToAct2`)
      : undefined

  switch (goal) {
    case 'visit-and-clear-levels':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(clearRoomsPerLevel !== undefined ? { clearRoomsPerLevel } : {}),
        ...(returnToTown !== undefined ? { returnToTown } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
      } satisfies VisitAndClearLevelsParams
    case 'quest-a1q1-den-of-evil':
      return {
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(claimAkaraReward !== undefined ? { claimAkaraReward } : {}),
      } satisfies QuestA1Q1Params
    case 'quest-a1q2-blood-raven':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(claimKashyaReward !== undefined ? { claimKashyaReward } : {}),
      } satisfies QuestA1Q2Params
    case 'quest-a1q3-search-for-cain':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(claimAkaraRing !== undefined ? { claimAkaraRing } : {}),
        ...(talkToCainInTown !== undefined ? { talkToCainInTown } : {}),
      } satisfies QuestA1Q3Params
    case 'quest-a1q4-forgotten-tower':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(readMoldyTome !== undefined ? { readMoldyTome } : {}),
      } satisfies QuestA1Q4Params
    case 'quest-a1q5-tools-of-the-trade':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(imbueItemCode !== undefined ? { imbueItemCode } : {}),
      } satisfies QuestA1Q5Params
    case 'quest-a1q6-andariel-and-act2':
      return {
        ...(startWaypointAreaId !== undefined ? { startWaypointAreaId } : {}),
        ...(primarySkillId !== undefined ? { primarySkillId } : {}),
        ...(travelToAct2 !== undefined ? { travelToAct2 } : {}),
      } satisfies QuestA1Q6Params
  }
}

function validateCell(
  raw: unknown,
  index: number,
  seenCellIds: Set<string>,
  seenMilestoneIds: Set<string>,
  extractedData?: Act1ExtractedCatalogData,
): Act1CatalogCell {
  const baseCtx = `cells[${String(index)}]`
  if (!isPlainRecord(raw)) {
    throw new Act1CatalogValidationError(`${baseCtx}: cell must be an object`)
  }
  assertAllowedKeys(raw, CELL_ALLOWED_KEYS, baseCtx)

  const cellId = assertNonEmptyString(raw.cellId, `${baseCtx}.cellId`)
  if (!KEBAB_ID_RE.test(cellId)) {
    throw new Act1CatalogValidationError(
      `${baseCtx}.cellId: "${cellId}" must be lowercase kebab-case`,
    )
  }
  if (seenCellIds.has(cellId)) {
    throw new Act1CatalogValidationError(`${baseCtx}.cellId: duplicate cellId "${cellId}"`)
  }
  seenCellIds.add(cellId)
  const ctx = `cell "${cellId}"`

  const rawGroup = assertNonEmptyString(raw.group, `${ctx}.group`)
  if (!ACT1_GROUP_SET.has(rawGroup)) {
    throw new Act1CatalogValidationError(
      `${ctx}.group: invalid group "${rawGroup}" (allowed: ${ACT1_GROUP_IDS.join(', ')})`,
    )
  }
  const group = rawGroup as Act1GroupId

  const title = assertNonEmptyString(raw.title, `${ctx}.title`)
  const prereqSave = validatePrereqSaveSyntax(raw.prereqSave, `${ctx}.prereqSave`)
  const seed = assertIntInRange(raw.seed, 1, 0xffffffff, `${ctx}.seed`)
  const difficulty = assertIntInRange(raw.difficulty, 0, 0, `${ctx}.difficulty`) as 0
  const maxFrames = assertIntInRange(raw.maxFrames, 1, 100000, `${ctx}.maxFrames`)

  const rawGoal = assertNonEmptyString(raw.goal, `${ctx}.goal`)
  if (!BOT_GOAL_SET.has(rawGoal)) {
    throw new Act1CatalogValidationError(
      `${ctx}.goal: invalid goal "${rawGoal}" (allowed: ${BOT_GOAL_KINDS.join(', ')})`,
    )
  }
  const goal = rawGoal as BotGoalKind

  if (!Array.isArray(raw.targetLevels) || raw.targetLevels.length === 0) {
    throw new Act1CatalogValidationError(`${ctx}.targetLevels: must be a non-empty array`)
  }
  const allowedGroupLevels = GROUP_ALLOWED_LEVELS.get(group)!
  const seenLevelSet = new Set<number>()
  const targetLevels: number[] = []
  for (let i = 0; i < raw.targetLevels.length; i++) {
    const rawLevel = raw.targetLevels[i]
    if (rawLevel === ACT1_EXCLUDED_COW_LEVEL_ID) {
      throw new Act1CatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: Level 39 (Moo Moo Farm / Cow Level) is explicitly excluded from K7 Act 1 Normal scope`,
      )
    }
    const lvlId = assertIntInRange(
      rawLevel,
      ACT1_NORMAL_MIN_LEVEL_ID,
      ACT1_NORMAL_MAX_LEVEL_ID,
      `${ctx}.targetLevels[${String(i)}]`,
    )
    if (!allowedGroupLevels.has(lvlId)) {
      throw new Act1CatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: level ${String(lvlId)} does not belong to group ${group} (allowed: ${ACT1_GROUP_LEVEL_PARTITION[group].join(', ')})`,
      )
    }
    if (seenLevelSet.has(lvlId)) {
      throw new Act1CatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: duplicate level ${String(lvlId)}`,
      )
    }
    seenLevelSet.add(lvlId)
    targetLevels.push(lvlId)
  }

  if (!Array.isArray(raw.expectedMonsters)) {
    throw new Act1CatalogValidationError(`${ctx}.expectedMonsters: must be an array`)
  }
  const seenMonsterSet = new Set<number>()
  const expectedMonsters: number[] = []
  const act1HostileSet = extractedData
    ? new Set<number>(extractedData.act1AllHostileMonsterIds)
    : null
  const validMonstersForCellLevels = extractedData ? new Set<number>() : null
  if (extractedData && validMonstersForCellLevels) {
    for (const lvlId of targetLevels) {
      const lvlRec = extractedData.levelById.get(lvlId)
      if (lvlRec) {
        for (const hcIdx of lvlRec.allClasses) {
          validMonstersForCellLevels.add(hcIdx)
        }
      }
    }
    for (const [bossHcIdx, homeLevels] of ACT1_PRESET_BOSS_HOME_LEVELS.entries()) {
      for (const homeLevel of homeLevels) {
        if (seenLevelSet.has(homeLevel)) {
          validMonstersForCellLevels.add(bossHcIdx)
          break
        }
      }
    }
  }

  for (let i = 0; i < raw.expectedMonsters.length; i++) {
    const hcIdx = assertIntInRange(
      raw.expectedMonsters[i],
      0,
      1023,
      `${ctx}.expectedMonsters[${String(i)}]`,
    )
    if (seenMonsterSet.has(hcIdx)) {
      throw new Act1CatalogValidationError(
        `${ctx}.expectedMonsters[${String(i)}]: duplicate monster hcIdx ${String(hcIdx)}`,
      )
    }
    if (extractedData) {
      if (extractedData.townNpcClassIdSet.has(hcIdx)) {
        const npcRec = extractedData.monsterByHcIdx.get(hcIdx)
        throw new Act1CatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: town NPC hcIdx ${String(hcIdx)} (${npcRec ? npcRec.id : 'npc'}) is forbidden in expectedMonsters`,
        )
      }
      if (!act1HostileSet!.has(hcIdx)) {
        throw new Act1CatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: monster hcIdx ${String(hcIdx)} is not in Act 1 Normal hostile classes`,
        )
      }
      if (!validMonstersForCellLevels!.has(hcIdx)) {
        throw new Act1CatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: monster hcIdx ${String(hcIdx)} does not spawn in targetLevels [${targetLevels.join(', ')}]`,
        )
      }
    }
    seenMonsterSet.add(hcIdx)
    expectedMonsters.push(hcIdx)
  }

  if (!Array.isArray(raw.expectedSkills) || raw.expectedSkills.length === 0) {
    throw new Act1CatalogValidationError(`${ctx}.expectedSkills: must be a non-empty array`)
  }
  const seenSkillSet = new Set<number>()
  const expectedSkills: number[] = []
  for (let i = 0; i < raw.expectedSkills.length; i++) {
    const skillId = assertIntInRange(
      raw.expectedSkills[i],
      0,
      356,
      `${ctx}.expectedSkills[${String(i)}]`,
    )
    if (seenSkillSet.has(skillId)) {
      throw new Act1CatalogValidationError(
        `${ctx}.expectedSkills[${String(i)}]: duplicate skillId ${String(skillId)}`,
      )
    }
    if (extractedData && !extractedData.validSkillIdSet.has(skillId)) {
      throw new Act1CatalogValidationError(
        `${ctx}.expectedSkills[${String(i)}]: skillId ${String(skillId)} does not exist in Skills.txt`,
      )
    }
    seenSkillSet.add(skillId)
    expectedSkills.push(skillId)
  }

  if (!Array.isArray(raw.expectedQuestMilestones)) {
    throw new Act1CatalogValidationError(`${ctx}.expectedQuestMilestones: must be an array`)
  }
  const expectedQuestMilestones: Act1QuestMilestoneExpectation[] = []
  for (let i = 0; i < raw.expectedQuestMilestones.length; i++) {
    expectedQuestMilestones.push(
      validateMilestone(
        raw.expectedQuestMilestones[i],
        `${ctx}.expectedQuestMilestones[${String(i)}]`,
        seenMilestoneIds,
      ),
    )
  }

  const params = validateGoalParams(goal, raw.params, seenSkillSet, ctx)

  return params !== undefined
    ? {
        cellId,
        group,
        title,
        prereqSave,
        seed,
        difficulty,
        maxFrames,
        goal,
        targetLevels,
        expectedMonsters,
        expectedSkills,
        expectedQuestMilestones,
        params,
      }
    : {
        cellId,
        group,
        title,
        prereqSave,
        seed,
        difficulty,
        maxFrames,
        goal,
        targetLevels,
        expectedMonsters,
        expectedSkills,
        expectedQuestMilestones,
      }
}

/**
 * Strictly validates an Act 1 Normal content cell catalog document.
 * Rejects any unknown field, missing required field, duplicate ID, L39 Cow Level,
 * invalid `prereqSave` syntax, or disallowed per-goal `params` key without silent defaults.
 */
export function validateAct1Catalog(
  raw: unknown,
  opts?: ValidateAct1CatalogOptions,
): Act1CatalogDocument {
  if (!isPlainRecord(raw)) {
    throw new Act1CatalogValidationError('Catalog root must be a plain JSON object')
  }
  assertAllowedKeys(raw, ROOT_ALLOWED_KEYS, 'catalog')

  const schemaVersion = assertIntInRange(raw.schemaVersion, 1, 1, 'catalog.schemaVersion') as 1
  const act = assertIntInRange(raw.act, 1, 1, 'catalog.act') as 1
  const difficulty = assertIntInRange(raw.difficulty, 0, 0, 'catalog.difficulty') as 0

  if (!Array.isArray(raw.excludedLevels) || raw.excludedLevels.length !== 1) {
    throw new Act1CatalogValidationError('catalog.excludedLevels: must be exactly [39]')
  }
  const excludedLvl = assertIntInRange(
    raw.excludedLevels[0],
    ACT1_EXCLUDED_COW_LEVEL_ID,
    ACT1_EXCLUDED_COW_LEVEL_ID,
    'catalog.excludedLevels[0]',
  )

  if (!Array.isArray(raw.cells) || raw.cells.length === 0) {
    throw new Act1CatalogValidationError('catalog.cells: must be a non-empty array')
  }

  const seenCellIds = new Set<string>()
  const seenMilestoneIds = new Set<string>()
  const cells: Act1CatalogCell[] = []
  for (let i = 0; i < raw.cells.length; i++) {
    cells.push(validateCell(raw.cells[i], i, seenCellIds, seenMilestoneIds, opts?.extractedData))
  }

  return {
    schemaVersion,
    act,
    difficulty,
    excludedLevels: [excludedLvl],
    cells,
  }
}

export const DEFAULT_ACT1_CATALOG_PATH = resolve(
  fileURLToPath(new URL('./act1-normal-catalog.json', import.meta.url)),
)

export function loadAndValidateAct1Catalog(
  catalogPath = DEFAULT_ACT1_CATALOG_PATH,
  opts?: ValidateAct1CatalogOptions,
): Act1CatalogDocument {
  const rawText = readFileSync(catalogPath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Act1CatalogValidationError(`Invalid JSON in ${catalogPath}: ${msg}`)
  }
  return validateAct1Catalog(parsed, opts)
}
