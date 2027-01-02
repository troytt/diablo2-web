import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ACT1_GROUP_IDS,
  ACT1_GROUP_LEVEL_PARTITION,
  ACT1_PRESET_BOSS_HOME_LEVELS,
  ACT1_VALID_QUEST_WORD_INDICES,
  ACT1_WAYPOINT_AREA_IDS,
  BOT_GOAL_KINDS as ACT1_BOT_GOAL_KINDS,
  PINNED_K7_PREREQ_SAVES,
  type Act1GroupId,
  type BotGoalKind as Act1BotGoalKind,
} from './act1-catalog-schema.ts'
import {
  ACT5_SCRIPTED_WAVE_AND_DESTRUCTIBLE_CLASSES,
  ACT_NORMAL_LEVEL_RANGES,
  ALL_ACT_SCOPES,
  EXCLUDED_HELL_ONLY_LEVEL_IDS,
  type ActCatalogData,
  type ActScope,
} from './extract-act-catalog-data.ts'

export type Act2GroupId = 'A2G1' | 'A2G2' | 'A2G3' | 'A2G4' | 'A2G5'
export type Act3GroupId = 'A3G1' | 'A3G2' | 'A3G3' | 'A3G4'
export type Act4GroupId = 'A4G1' | 'A4G2'
export type Act5GroupId = 'A5G1' | 'A5G2' | 'A5G3' | 'A5G4' | 'A5G5'
export type CowGroupId = 'COW'

export type CatalogGroupId =
  | Act1GroupId
  | Act2GroupId
  | Act3GroupId
  | Act4GroupId
  | Act5GroupId
  | CowGroupId

export type ActShardId = 'act1' | 'act2' | 'act3' | 'act4' | 'act5' | 'cow'

export const K9_RECORDING_GROUP_IDS = [
  'K9-SKILLS',
  'K9-EXP',
  'K9-CORE',
  'K9-QUESTS',
  'K9-DIFF',
  'K9-RULES',
  'K9-A5NMH',
  'K9-UBERS',
  'K9-MP',
  'K9-LONG',
  'K9-T3',
  'MP-CORE',
  'MP-WORLD',
] as const
export type K9RecordingGroupId = (typeof K9_RECORDING_GROUP_IDS)[number]
export type BotRecordingGroupId = CatalogGroupId | K9RecordingGroupId
export type K9ShardId =
  | 'k9-skills'
  | 'k9-exp'
  | 'k9-core'
  | 'k9-quests'
  | 'k9-diff'
  | 'k9-rules'
  | 'k9-a5nmh'
  | 'k9-ubers'
  | 'k9-mp'
  | 'k9-long'
  | 'k9-t3'
  | 'mp-core'
  | 'mp-world'
export type BotShardId = ActShardId | K9ShardId

export const ACT_GROUP_IDS_BY_SCOPE: Readonly<Record<ActScope, readonly CatalogGroupId[]>> = {
  1: ACT1_GROUP_IDS,
  2: ['A2G1', 'A2G2', 'A2G3', 'A2G4', 'A2G5'],
  3: ['A3G1', 'A3G2', 'A3G3', 'A3G4'],
  4: ['A4G1', 'A4G2'],
  5: ['A5G1', 'A5G2', 'A5G3', 'A5G4', 'A5G5'],
  cow: ['COW'],
} as const

export const ALL_CATALOG_GROUP_IDS: readonly CatalogGroupId[] = [
  ...ACT_GROUP_IDS_BY_SCOPE[1],
  ...ACT_GROUP_IDS_BY_SCOPE[2],
  ...ACT_GROUP_IDS_BY_SCOPE[3],
  ...ACT_GROUP_IDS_BY_SCOPE[4],
  ...ACT_GROUP_IDS_BY_SCOPE[5],
  ...ACT_GROUP_IDS_BY_SCOPE.cow,
]

export const ALL_BOT_RECORDING_GROUP_IDS: readonly BotRecordingGroupId[] = [
  ...ALL_CATALOG_GROUP_IDS,
  ...K9_RECORDING_GROUP_IDS,
]

export const CATALOG_FILENAMES_BY_SCOPE: Readonly<Record<ActScope, string>> = {
  1: 'act1-normal-catalog.json',
  2: 'act2-normal-catalog.json',
  3: 'act3-normal-catalog.json',
  4: 'act4-normal-catalog.json',
  5: 'act5-normal-catalog.json',
  cow: 'cow-normal-catalog.json',
} as const

/**
 * Exact 132-level pairwise-disjoint partition across all 23 Normal-difficulty catalog groups
 * (`G1..G6`, `A2G1..A2G5`, `A3G1..A3G4`, `A4G1..A4G2`, `A5G1..A5G5`, `COW`).
 * Zero gaps, zero cross-group overlaps; excludes Hell-only `L133..L136`.
 */
export const GROUP_LEVEL_PARTITION: Readonly<Record<CatalogGroupId, readonly number[]>> = {
  // Act 1 (38 levels: 1..38)
  ...ACT1_GROUP_LEVEL_PARTITION,
  // Act 2 (35 levels: 40..74)
  A2G1: [40, 41, 47, 48, 49, 55, 59],
  A2G2: [42, 43, 56, 57, 60, 62, 63, 64],
  A2G3: [44, 45, 50, 51, 52, 53, 54, 58, 61, 65],
  A2G4: [74, 46],
  A2G5: [66, 67, 68, 69, 70, 71, 72, 73],
  // Act 3 (28 levels: 75..102)
  A3G1: [75, 76, 84, 85],
  A3G2: [77, 78, 86, 87, 88, 89, 90, 91],
  A3G3: [79, 80, 81, 82, 83, 92, 93, 94, 95, 96, 97, 98, 99],
  A3G4: [100, 101, 102],
  // Act 4 (6 levels: 103..108)
  A4G1: [103, 104, 105, 106, 107],
  A4G2: [108],
  // Act 5 (24 levels: 109..132)
  A5G1: [109, 110, 111, 112, 125, 126],
  A5G2: [113, 114, 115, 116, 117, 127],
  A5G3: [121, 122, 123, 124],
  A5G4: [118, 119, 120],
  A5G5: [128, 129, 130, 131, 132],
  // Cow Level (1 level: 39)
  COW: [39],
} as const

/** Allowed waypoint `startWaypointAreaId` values per Act scope (`WAYPOINT_AREA_IDS_113C`). */
export const WAYPOINT_AREA_IDS_BY_SCOPE: Readonly<Record<ActScope, readonly number[]>> = {
  1: ACT1_WAYPOINT_AREA_IDS,
  2: [40, 48, 42, 57, 43, 44, 52, 74, 46],
  3: [75, 76, 77, 78, 79, 80, 81, 83, 101],
  4: [103, 106, 107],
  5: [109, 111, 112, 113, 115, 123, 117, 118, 129],
  // Cow Portal is transmuted from L1 Rogue Encampment.
  cow: [1],
} as const

/** Valid `Woo!` quest word indices per Act scope (`D2Game.dll 0x6FD2DBF0`). */
export const VALID_QUEST_WORD_INDICES_BY_SCOPE: Readonly<Record<ActScope, readonly number[]>> = {
  1: ACT1_VALID_QUEST_WORD_INDICES,
  2: [9, 10, 11, 12, 13, 14, 15],
  3: [17, 18, 19, 20, 21, 22, 23],
  4: [25, 26, 27, 28],
  5: [35, 36, 37, 38, 39, 40],
  cow: [4, 40],
} as const

/**
 * Canonical home levels for preset bosses, SuperUniques, and scripted encounter classes whose
 * `MonStats.txt` `hcIdx` may not appear in that level's `Levels.txt` `mon`/`umon` columns.
 */
export const PRESET_BOSS_HOME_LEVELS_BY_SCOPE: Readonly<
  Record<ActScope, ReadonlyMap<number, readonly number[]>>
> = {
  1: ACT1_PRESET_BOSS_HOME_LEVELS,
  2: new Map([
    [9, [44]],
    [31, [54]],
    [75, [61]],
    [83, [60]],
    [92, [43]],
    [97, [48]],
    [103, [66, 67, 68, 69, 70, 71, 72]],
    [211, [73]], // Duriel
    [229, [49]], // Radament
    [250, [74]], // The Summoner
    [284, [64]], // Coldworm the Burrower
  ]),
  3: new Map([
    [47, [94]],
    [125, [85]],
    [129, [78, 79]],
    [138, [92]],
    [242, [102]], // Mephisto
    [281, [91]],
    [345, [83]], // Ismail Vilehand / Toorc Icefist
    [346, [83, 102]], // Geleb Flamefinger / Wyand Voidfinger
    [347, [102]], // Bremm Sparkfist / Maffer Dragonhand
  ]),
  4: new Map([
    [243, [108]], // Diablo
    [256, [105]], // Izual
    [306, [108]], // Grand Vizier of Chaos
    [312, [108]], // Lord De Seis
    [362, [108]], // Infector of Souls
    [409, [107]], // Hephasto the Armorer
  ]),
  5: new Map([
    [62, [131]], // Baal Wave 1 (Colenzo / fallenshaman5)
    [105, [131]], // Baal Wave 2 (Achmel / unraveler5)
    [434, [111]], // Prison Door (A5Q2)
    [435, [110, 111, 112]], // Barricade Tower
    [440, [121]], // Pindleskin (Nihlathak's Temple)
    [443, [112]], // Thresh Socket (Arreat Plateau)
    [479, [110]], // Shenk the Overseer (Bloody Foothills)
    [494, [110]], // Dac Farren (Bloody Foothills)
    [526, [124]], // Nihlathak (Halls of Vaught)
    [540, [120]], // Talic (Arreat Summit)
    [541, [120]], // Madawc (Arreat Summit)
    [542, [120]], // Korlic (Arreat Summit)
    [543, [131]], // Baal on Throne (Throne of Destruction)
    [544, [132]], // Baal Crab (Worldstone Chamber)
    [545, [128, 129, 130]], // Baal Taunt (WSK L1..L3 Def 1074..1077 Baal Prev * DS1 preset)
    [557, [131]], // Baal Wave 3 (Bartuc / baalhighpriest)
    [558, [131]], // Baal Wave 4 (Ventar / venomlord)
    [562, [132]], // Baal Tentacle (Worldstone Chamber)
    [571, [131]], // Baal Wave 5 (Lister / baalminion1)
  ]),
  cow: new Map([
    [391, [39]], // Hell Bovine / The Cow King
  ]),
}

export type MultiActBotGoalKind =
  | Act1BotGoalKind
  | 'quest-a2q1-radaments-lair'
  | 'quest-a2q2-horadric-staff'
  | 'quest-a2q3-tainted-sun'
  | 'quest-a2q4-arcane-sanctuary'
  | 'quest-a2q5-the-summoner'
  | 'quest-a2q6-seven-tombs-and-act3'
  | 'quest-a3q1-golden-bird'
  | 'quest-a3q2-blade-of-old-religion'
  | 'quest-a3q3-khalims-will'
  | 'quest-a3q4-lam-esens-tome'
  | 'quest-a3q5-blackened-temple'
  | 'quest-a3q6-mephisto-and-act4'
  | 'quest-a4q1-fallen-angel'
  | 'quest-a4q2-hells-forge'
  | 'quest-a4q3-diablo-and-act5'
  | 'quest-a5q1-siege-on-harrogath'
  | 'quest-a5q2-rescue-on-mt-arreat'
  | 'quest-a5q3-prison-of-ice'
  | 'quest-a5q4-betrayal-of-harrogath'
  | 'quest-a5q5-rite-of-passage'
  | 'quest-a5q6-eve-of-destruction'
  | 'quest-cow-portal'

export const MULTI_ACT_BOT_GOAL_KINDS: readonly MultiActBotGoalKind[] = [
  ...ACT1_BOT_GOAL_KINDS,
  'quest-a2q1-radaments-lair',
  'quest-a2q2-horadric-staff',
  'quest-a2q3-tainted-sun',
  'quest-a2q4-arcane-sanctuary',
  'quest-a2q5-the-summoner',
  'quest-a2q6-seven-tombs-and-act3',
  'quest-a3q1-golden-bird',
  'quest-a3q2-blade-of-old-religion',
  'quest-a3q3-khalims-will',
  'quest-a3q4-lam-esens-tome',
  'quest-a3q5-blackened-temple',
  'quest-a3q6-mephisto-and-act4',
  'quest-a4q1-fallen-angel',
  'quest-a4q2-hells-forge',
  'quest-a4q3-diablo-and-act5',
  'quest-a5q1-siege-on-harrogath',
  'quest-a5q2-rescue-on-mt-arreat',
  'quest-a5q3-prison-of-ice',
  'quest-a5q4-betrayal-of-harrogath',
  'quest-a5q5-rite-of-passage',
  'quest-a5q6-eve-of-destruction',
  'quest-cow-portal',
]

export interface ActGoalParams {
  readonly startWaypointAreaId?: number
  readonly clearRoomsPerLevel?: number
  readonly returnToTown?: boolean
  readonly primarySkillId?: number
  readonly claimAkaraReward?: boolean
  readonly claimKashyaReward?: boolean
  readonly claimAkaraRing?: boolean
  readonly talkToCainInTown?: boolean
  readonly readMoldyTome?: boolean
  readonly imbueItemCode?: string
  readonly travelToAct2?: boolean
  readonly claimReward?: boolean
  readonly travelToNextAct?: boolean
  readonly itemCode?: string
  readonly stage?: string
}

export interface ActQuestMilestoneExpectation {
  /** Authoritative Normal `Woo!` quest word index (`0..47`). */
  readonly questWordIndex: number
  /** Non-zero uint16 bitmask verified in DLL `S2C 0x28` / `0x29` player/game quest words. */
  readonly requiredBitsMask: number
  readonly milestoneId: string
  readonly description: string
}

export interface ActCatalogCell {
  readonly cellId: string
  readonly group: CatalogGroupId
  readonly title: string
  readonly prereqSave: string
  readonly seed: number
  readonly difficulty: 0
  readonly maxFrames: number
  readonly goal: MultiActBotGoalKind
  readonly targetLevels: readonly number[]
  readonly expectedMonsters: readonly number[]
  readonly expectedSkills: readonly number[]
  readonly expectedQuestMilestones: readonly ActQuestMilestoneExpectation[]
  readonly params?: ActGoalParams
}

export interface ActCatalogDocument {
  readonly schemaVersion: 1
  readonly act: ActScope
  readonly difficulty: 0
  readonly excludedLevels: readonly number[]
  readonly cells: readonly ActCatalogCell[]
}

export interface ValidateActCatalogOptions {
  /**
   * When `true`, additionally verifies full per-Act completeness across every group, every
   * level in `extractedData.levelIds`, and every Normal-spawnable hostile monster class in
   * `extractedData.allHostileMonsterIds` (excluding classes proven Normal-unspawnable in
   * `NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE`). Defaults to `false` to support
   * incremental group-by-group catalog authoring across issues.
   */
  readonly requireComplete?: boolean
}

export class ActCatalogValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ActCatalogValidationError'
  }
}

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PREREQ_SAVE_PATH_RE = /^tests\/fixtures\/oracle\/saves\/(?:k7\/|k8\/|k9\/)?[a-z0-9][a-z0-9-]*\.d2s$/
const ITEM_CODE_RE = /^[a-z0-9]{3,4}$/
const PINNED_K7_SAVE_SET = new Set<string>(PINNED_K7_PREREQ_SAVES)
const ALL_GROUP_SET = new Set<string>(ALL_CATALOG_GROUP_IDS)
const ALL_BOT_GROUP_SET = new Set<string>(ALL_BOT_RECORDING_GROUP_IDS)
const MULTI_ACT_GOAL_SET = new Set<string>(MULTI_ACT_BOT_GOAL_KINDS)
const HELL_ONLY_SET = new Set<number>(EXCLUDED_HELL_ONLY_LEVEL_IDS)

const GROUP_TO_SHARD_MAP: ReadonlyMap<string, BotShardId> = new Map([
  ...ACT_GROUP_IDS_BY_SCOPE[1].map((g): [string, BotShardId] => [g, 'act1']),
  ...ACT_GROUP_IDS_BY_SCOPE[2].map((g): [string, BotShardId] => [g, 'act2']),
  ...ACT_GROUP_IDS_BY_SCOPE[3].map((g): [string, BotShardId] => [g, 'act3']),
  ...ACT_GROUP_IDS_BY_SCOPE[4].map((g): [string, BotShardId] => [g, 'act4']),
  ...ACT_GROUP_IDS_BY_SCOPE[5].map((g): [string, BotShardId] => [g, 'act5']),
  ...ACT_GROUP_IDS_BY_SCOPE.cow.map((g): [string, BotShardId] => [g, 'cow']),
  ['K9-SKILLS', 'k9-skills'],
  ['K9-EXP', 'k9-exp'],
  ['K9-CORE', 'k9-core'],
  ['K9-QUESTS', 'k9-quests'],
  ['K9-DIFF', 'k9-diff'],
  ['K9-RULES', 'k9-rules'],
  ['K9-A5NMH', 'k9-a5nmh'],
  ['K9-UBERS', 'k9-ubers'],
  ['K9-MP', 'k9-mp'],
  ['K9-LONG', 'k9-long'],
  ['K9-T3', 'k9-t3'],
  ['MP-CORE', 'mp-core'],
  ['MP-WORLD', 'mp-world'],
])

/**
 * Quest milestones whose `requiredBitsMask` in `QUEST_CHAIN_DEFINITIONS` is an UNSOURCED
 * placeholder: no SPEC row, `kb/` document or ported kernel function ties that quest-word bit to
 * the milestone's event (several are Cain speech bits, see `QUEST_MILESTONE_MASK_SOURCES` in
 * `tools/oracle/report-parity-metrics.ts`). The schema needs a non-zero mask, so a number exists,
 * but nothing may use it as evidence:
 * - the metrics tool never credits these milestones from the mask;
 * - a catalog cell must not list them in `expectedQuestMilestones` (the batch runner judges
 *   those by raw mask), so `validateActCatalog` and `run-bot-parity-batch.ts` reject such a cell;
 * - `requireComplete` does not demand them, because a cell cannot express them yet.
 * Remove an id from this set only together with a sourced mask (1.13c disassembly in `kb/`).
 */
export const UNSOURCED_QUEST_MILESTONE_IDS: ReadonlySet<string> = new Set([
  'a2q2-acquire-cube',
  'a2q2-acquire-staff',
  'a2q2-acquire-amulet',
  'a3q1-meshif-bird',
  'a3q3-eye',
  'a3q3-brain',
  'a3q3-heart',
  'a3q3-flail-and-transmute',
  'a3q4-acquire-tome',
  'a4q2-kill-hephasto',
  'a4q2-place-soulstone',
  'a4q3-open-seals-bosses',
  'a5q3-find-anya',
  'a5q3-malah-potion',
  'a5q5-wake-ancients',
  'a5q6-clear-throne-waves',
])

/** Error text shared by every consumer that refuses an unsourced milestone mask. */
export function describeUnsourcedMilestoneMask(milestoneId: string): string {
  return `quest milestone "${milestoneId}" has no sourced quest-word mask (its requiredBitsMask is an unsourced placeholder) and cannot be referenced by a catalog cell or checked by mask; source the bit from 1.13c disassembly in kb/ first (UNSOURCED_QUEST_MILESTONE_IDS in tools/oracle/act-catalog-schema.ts)`
}

/**
 * Normal-difficulty `Levels.txt` monster `hcIdx` classes proven unspawnable anywhere in Normal
 * difficulty in real 1.13c `D2Game.dll` (every entry MUST cite a verified `kb/` disassembly proof).
 *
 * - Act 5 `[575, 580, 605]` (`575:sk_archer6`, `580:bighead6`, `605:quillrat6`): appear in Normal
 *   `Levels.txt` strictly in `L110` Bloody Foothills `mon5..7`, where `MonDen[Normal] = 0`
 *   (`D2Game.dll 0x6FC66D0E` skips room population), `nUMon = 0` (`0x6FCFF4D4` returns `NULL`),
 *   and zero `L110` DS1 / `MonPreset.txt` / `SuperUniques.txt` entries spawn them. See
 *   `kb/monsters/a5-l110-normal-monden0-113c.md`.
 *
 * Kept strictly separate from raw MPQ extraction (`extract-act-catalog-data.ts` retains raw `52`
 * Act 5 / `244` global `Levels.txt` denominators for full transparency), while:
 * - `validateActCatalog` rejects any cell that falsely lists an unspawnable class in
 *   `expectedMonsters`;
 * - `requireComplete: true` does not demand unspawnable classes.
 */
export const NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE: Readonly<
  Record<ActScope, ReadonlySet<number>>
> = {
  1: new Set(),
  2: new Set(),
  3: new Set(),
  4: new Set(),
  5: new Set([575, 580, 605]),
  cow: new Set(),
}

/** Error text for rejecting a proven Normal-unspawnable monster class in `expectedMonsters`. */
export function describeNormalUnspawnableMonster(scope: ActScope, hcIdx: number): string {
  return `monster hcIdx ${String(hcIdx)} is proven unspawnable in Normal difficulty for scope "${String(scope)}" (see NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE and kb/monsters/a5-l110-normal-monden0-113c.md) and is forbidden in expectedMonsters`
}

/**
 * Every quest milestone id a complete catalog of a scope must list in some cell's
 * `expectedQuestMilestones` (84 in total: 19 + 20 + 18 + 10 + 15 + 2). This is the id list of
 * `QUEST_CHAIN_DEFINITIONS` in `tools/oracle/report-parity-metrics.ts`; a test keeps the two equal.
 */
export const REQUIRED_QUEST_MILESTONE_IDS_BY_SCOPE: Readonly<Record<ActScope, readonly string[]>> = {
  1: [
    'a1q1-enter-den',
    'a1q1-clear-den',
    'a1q1-akara-reward',
    'a1q2-enter-burial-grounds',
    'a1q2-kill-blood-raven',
    'a1q2-kashya-reward',
    'a1q3-inifuss-scroll',
    'a1q3-akara-decode-scroll',
    'a1q3-cairn-stones-portal',
    'a1q3-rescue-cain-gibbet',
    'a1q3-akara-ring-and-cain-town',
    'a1q4-activate-tower',
    'a1q4-kill-countess-chest',
    'a1q5-pickup-malus',
    'a1q5-charsi-malus-turnin',
    'a1q5-charsi-imbue-reward',
    'a1q6-kill-andariel',
    'a1q6-warriv-talk-complete',
    'a1q6-warriv-travel-act2',
  ],
  2: [
    'a2q1-kill-radament',
    'a2q1-use-book',
    'a2q1-atma-reward',
    'a2q2-acquire-cube',
    'a2q2-acquire-staff',
    'a2q2-acquire-amulet',
    'a2q2-transmute-staff',
    'a2q2-open-orifice',
    'a2q3-enter-eclipse',
    'a2q3-smash-altar',
    'a2q3-drognan-complete',
    'a2q4-drognan-jerhyn',
    'a2q4-enter-arcane',
    'a2q4-horazons-journal',
    'a2q5-kill-summoner',
    'a2q5-town-complete',
    'a2q6-kill-duriel',
    'a2q6-talk-tyrael',
    'a2q6-talk-jerhyn',
    'a2q6-meshif-talk-and-sail',
  ],
  3: [
    'a3q1-jade-figurine',
    'a3q1-meshif-bird',
    'a3q1-alkor-potion',
    'a3q1-drink-potion',
    'a3q2-gidbinn-drop',
    'a3q2-ormus-ring',
    'a3q2-asheara-merc',
    'a3q3-eye',
    'a3q3-brain',
    'a3q3-heart',
    'a3q3-flail-and-transmute',
    'a3q3-smash-orb',
    'a3q4-acquire-tome',
    'a3q4-alkor-reward',
    'a3q5-kill-council',
    'a3q5-cain-complete',
    'a3q6-kill-mephisto',
    'a3q6-enter-act4-portal',
  ],
  4: [
    'a4q1-kill-izual',
    'a4q1-talk-ghost',
    'a4q1-tyrael-reward',
    'a4q2-kill-hephasto',
    'a4q2-place-soulstone',
    'a4q2-smash-forge',
    'a4q2-cain-complete',
    'a4q3-open-seals-bosses',
    'a4q3-kill-diablo',
    'a4q3-enter-act5',
  ],
  5: [
    'a5q1-kill-shenk',
    'a5q1-larzuk-socket',
    'a5q2-free-barbarians',
    'a5q2-qualkehk-runes',
    'a5q3-find-anya',
    'a5q3-malah-potion',
    'a5q3-thaw-anya',
    'a5q3-malah-scroll-and-anya-rare',
    'a5q4-kill-nihlathak',
    'a5q4-anya-personalize',
    'a5q5-wake-ancients',
    'a5q5-defeat-ancients',
    'a5q6-clear-throne-waves',
    'a5q6-kill-baal',
    'a5q6-destruction-end-portal',
  ],
  cow: [
    'cow-transmute-portal',
    'cow-enter-and-clear',
  ],
}

/**
 * Maps a validated bot recording group ID (`G1..G6`, `A2G1..A2G5`, `A3G1..A3G4`, `A4G1..A4G2`,
 * `A5G1..A5G5`, `COW`, `K9-SKILLS`, `K9-EXP`, `K9-CORE`, `K9-QUESTS`, `K9-DIFF`, `K9-RULES`,
 * `K9-A5NMH`, `K9-UBERS`, `K9-MP`, `K9-LONG`, `K9-T3`, `MP-CORE`, `MP-WORLD`) to its Vitest shard
 * identifier. Rejects invalid groups loudly.
 */
export function groupToActShard(group: string): BotShardId {
  const shard = GROUP_TO_SHARD_MAP.get(group)
  if (shard === undefined) {
    throw new ActCatalogValidationError(
      `Invalid catalog group ${JSON.stringify(group)} (allowed: ${ALL_BOT_RECORDING_GROUP_IDS.join(', ')})`,
    )
  }
  return shard
}

export function isValidCatalogGroupId(group: string): group is CatalogGroupId {
  return ALL_GROUP_SET.has(group)
}

export function isValidBotRecordingGroupId(group: string): group is BotRecordingGroupId {
  return ALL_BOT_GROUP_SET.has(group)
}

export function actScopeToShard(scope: ActScope): ActShardId {
  return scope === 'cow' ? 'cow' : (`act${String(scope)}` as ActShardId)
}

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

const COMMON_QUEST_PARAM_KEYS = new Set<string>([
  'startWaypointAreaId',
  'clearRoomsPerLevel',
  'returnToTown',
  'primarySkillId',
  'claimReward',
  'travelToNextAct',
  'itemCode',
  'stage',
])

const GOAL_PARAM_ALLOWED_KEYS: ReadonlyMap<MultiActBotGoalKind, ReadonlySet<string>> = new Map([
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
  ['quest-a2q1-radaments-lair', COMMON_QUEST_PARAM_KEYS],
  ['quest-a2q2-horadric-staff', COMMON_QUEST_PARAM_KEYS],
  ['quest-a2q3-tainted-sun', COMMON_QUEST_PARAM_KEYS],
  ['quest-a2q4-arcane-sanctuary', COMMON_QUEST_PARAM_KEYS],
  ['quest-a2q5-the-summoner', COMMON_QUEST_PARAM_KEYS],
  ['quest-a2q6-seven-tombs-and-act3', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q1-golden-bird', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q2-blade-of-old-religion', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q3-khalims-will', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q4-lam-esens-tome', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q5-blackened-temple', COMMON_QUEST_PARAM_KEYS],
  ['quest-a3q6-mephisto-and-act4', COMMON_QUEST_PARAM_KEYS],
  ['quest-a4q1-fallen-angel', COMMON_QUEST_PARAM_KEYS],
  ['quest-a4q2-hells-forge', COMMON_QUEST_PARAM_KEYS],
  ['quest-a4q3-diablo-and-act5', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q1-siege-on-harrogath', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q2-rescue-on-mt-arreat', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q3-prison-of-ice', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q4-betrayal-of-harrogath', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q5-rite-of-passage', COMMON_QUEST_PARAM_KEYS],
  ['quest-a5q6-eve-of-destruction', COMMON_QUEST_PARAM_KEYS],
  ['quest-cow-portal', COMMON_QUEST_PARAM_KEYS],
])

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
      throw new ActCatalogValidationError(`${context}: unknown key "${key}"`)
    }
  }
}

function assertNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ActCatalogValidationError(`${context}: must be a non-empty string`)
  }
  return value
}

function assertBoolean(value: unknown, context: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ActCatalogValidationError(`${context}: must be a boolean`)
  }
  return value
}

function assertIntInRange(value: unknown, min: number, max: number, context: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ActCatalogValidationError(
      `${context}: must be an integer in [${String(min)}, ${String(max)}], got ${String(value)}`,
    )
  }
  return value
}

function isActScope(value: unknown): value is ActScope {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5 || value === 'cow'
}

function validatePrereqSaveSyntax(value: unknown, scope: ActScope, context: string): string {
  const savePath = assertNonEmptyString(value, context)
  if (!PREREQ_SAVE_PATH_RE.test(savePath)) {
    throw new ActCatalogValidationError(
      `${context}: invalid prereqSave "${savePath}" (must match tests/fixtures/oracle/saves/[k7/|k8/|k9/]<kebab-name>.d2s)`,
    )
  }
  if (
    scope === 1 &&
    savePath.startsWith('tests/fixtures/oracle/saves/k7/') &&
    !PINNED_K7_SAVE_SET.has(savePath)
  ) {
    throw new ActCatalogValidationError(
      `${context}: unpinned K7 save "${savePath}" (must be one of PINNED_K7_PREREQ_SAVES)`,
    )
  }
  return savePath
}

function validateMilestone(
  raw: unknown,
  expectedScope: ActScope,
  validQuestWordSet: ReadonlySet<number>,
  context: string,
  seenMilestoneIds: Set<string>,
): ActQuestMilestoneExpectation {
  if (!isPlainRecord(raw)) {
    throw new ActCatalogValidationError(`${context}: milestone must be an object`)
  }
  assertAllowedKeys(raw, MILESTONE_ALLOWED_KEYS, context)

  const questWordIndex = assertIntInRange(raw.questWordIndex, 0, 47, `${context}.questWordIndex`)
  if (!validQuestWordSet.has(questWordIndex)) {
    throw new ActCatalogValidationError(
      `${context}.questWordIndex: ${String(questWordIndex)} is not a valid quest word for scope "${String(expectedScope)}" (allowed: ${VALID_QUEST_WORD_INDICES_BY_SCOPE[expectedScope].join(', ')})`,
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
    throw new ActCatalogValidationError(
      `${context}.milestoneId: "${milestoneId}" must be lowercase kebab-case`,
    )
  }
  if (seenMilestoneIds.has(milestoneId)) {
    throw new ActCatalogValidationError(
      `${context}.milestoneId: duplicate milestoneId "${milestoneId}"`,
    )
  }
  if (UNSOURCED_QUEST_MILESTONE_IDS.has(milestoneId)) {
    throw new ActCatalogValidationError(
      `${context}.milestoneId: ${describeUnsourcedMilestoneMask(milestoneId)}`,
    )
  }
  seenMilestoneIds.add(milestoneId)

  const description = assertNonEmptyString(raw.description, `${context}.description`)
  return { questWordIndex, requiredBitsMask, milestoneId, description }
}

function validateGoalParams(
  goal: MultiActBotGoalKind,
  rawParams: unknown,
  expectedScope: ActScope,
  expectedSkillSet: ReadonlySet<number>,
  context: string,
): ActGoalParams | undefined {
  if (rawParams === undefined) return undefined
  if (!isPlainRecord(rawParams)) {
    throw new ActCatalogValidationError(`${context}.params: must be an object when provided`)
  }
  const allowed = GOAL_PARAM_ALLOWED_KEYS.get(goal)
  if (!allowed) {
    throw new ActCatalogValidationError(`${context}.params: no param allowlist for goal "${goal}"`)
  }
  assertAllowedKeys(rawParams, allowed, `${context}.params (${goal})`)

  const allowedWaypoints = new Set<number>(WAYPOINT_AREA_IDS_BY_SCOPE[expectedScope])
  const out: Record<string, unknown> = {}

  if (rawParams.startWaypointAreaId !== undefined) {
    const wpAreaId = assertIntInRange(
      rawParams.startWaypointAreaId,
      1,
      132,
      `${context}.params.startWaypointAreaId`,
    )
    if (!allowedWaypoints.has(wpAreaId)) {
      throw new ActCatalogValidationError(
        `${context}.params.startWaypointAreaId: ${String(wpAreaId)} is not a valid waypoint area ID for scope "${String(expectedScope)}" (allowed: ${WAYPOINT_AREA_IDS_BY_SCOPE[expectedScope].join(', ')})`,
      )
    }
    out.startWaypointAreaId = wpAreaId
  }
  if (rawParams.clearRoomsPerLevel !== undefined) {
    out.clearRoomsPerLevel = assertIntInRange(
      rawParams.clearRoomsPerLevel,
      1,
      64,
      `${context}.params.clearRoomsPerLevel`,
    )
  }
  if (rawParams.primarySkillId !== undefined) {
    const skillId = assertIntInRange(
      rawParams.primarySkillId,
      0,
      356,
      `${context}.params.primarySkillId`,
    )
    if (!expectedSkillSet.has(skillId)) {
      throw new ActCatalogValidationError(
        `${context}.params.primarySkillId: skill ${String(skillId)} must be included in expectedSkills`,
      )
    }
    out.primarySkillId = skillId
  }
  for (const boolKey of [
    'returnToTown',
    'claimAkaraReward',
    'claimKashyaReward',
    'claimAkaraRing',
    'talkToCainInTown',
    'readMoldyTome',
    'travelToAct2',
    'claimReward',
    'travelToNextAct',
  ] as const) {
    if (rawParams[boolKey] !== undefined) {
      out[boolKey] = assertBoolean(rawParams[boolKey], `${context}.params.${boolKey}`)
    }
  }
  for (const codeKey of ['imbueItemCode', 'itemCode'] as const) {
    if (rawParams[codeKey] !== undefined) {
      const code = assertNonEmptyString(rawParams[codeKey], `${context}.params.${codeKey}`)
      if (!ITEM_CODE_RE.test(code)) {
        throw new ActCatalogValidationError(
          `${context}.params.${codeKey}: "${code}" must be a 3-4 character lowercase alphanumeric item code`,
        )
      }
      out[codeKey] = code
    }
  }
  if (rawParams.stage !== undefined) {
    const stage = assertNonEmptyString(rawParams.stage, `${context}.params.stage`)
    if (!KEBAB_ID_RE.test(stage)) {
      throw new ActCatalogValidationError(
        `${context}.params.stage: "${stage}" must be lowercase kebab-case`,
      )
    }
    out.stage = stage
  }

  return out as ActGoalParams
}

function validateCell(
  raw: unknown,
  index: number,
  expectedScope: ActScope,
  allowedScopeGroups: ReadonlySet<string>,
  validQuestWordSet: ReadonlySet<number>,
  seenCellIds: Set<string>,
  seenMilestoneIds: Set<string>,
  levelToOwnerGroup: Map<number, CatalogGroupId>,
  extractedData?: ActCatalogData,
): ActCatalogCell {
  const baseCtx = `cells[${String(index)}]`
  if (!isPlainRecord(raw)) {
    throw new ActCatalogValidationError(`${baseCtx}: cell must be an object`)
  }
  assertAllowedKeys(raw, CELL_ALLOWED_KEYS, baseCtx)

  const cellId = assertNonEmptyString(raw.cellId, `${baseCtx}.cellId`)
  if (!KEBAB_ID_RE.test(cellId)) {
    throw new ActCatalogValidationError(
      `${baseCtx}.cellId: "${cellId}" must be lowercase kebab-case`,
    )
  }
  if (seenCellIds.has(cellId)) {
    throw new ActCatalogValidationError(`${baseCtx}.cellId: duplicate cellId "${cellId}"`)
  }
  seenCellIds.add(cellId)
  const ctx = `cell "${cellId}"`

  const rawGroup = assertNonEmptyString(raw.group, `${ctx}.group`)
  if (!allowedScopeGroups.has(rawGroup)) {
    throw new ActCatalogValidationError(
      `${ctx}.group: invalid group "${rawGroup}" for scope "${String(expectedScope)}" (allowed: ${ACT_GROUP_IDS_BY_SCOPE[expectedScope].join(', ')})`,
    )
  }
  const group = rawGroup as CatalogGroupId

  const title = assertNonEmptyString(raw.title, `${ctx}.title`)
  const prereqSave = validatePrereqSaveSyntax(raw.prereqSave, expectedScope, `${ctx}.prereqSave`)
  const seed = assertIntInRange(raw.seed, 1, 0xffffffff, `${ctx}.seed`)
  const difficulty = assertIntInRange(raw.difficulty, 0, 0, `${ctx}.difficulty`) as 0
  const maxFrames = assertIntInRange(raw.maxFrames, 1, 100000, `${ctx}.maxFrames`)

  const rawGoal = assertNonEmptyString(raw.goal, `${ctx}.goal`)
  if (!MULTI_ACT_GOAL_SET.has(rawGoal)) {
    throw new ActCatalogValidationError(
      `${ctx}.goal: invalid goal "${rawGoal}" (allowed: ${MULTI_ACT_BOT_GOAL_KINDS.join(', ')})`,
    )
  }
  const goal = rawGoal as MultiActBotGoalKind

  if (!Array.isArray(raw.targetLevels) || raw.targetLevels.length === 0) {
    throw new ActCatalogValidationError(`${ctx}.targetLevels: must be a non-empty array`)
  }
  const [minLvl, maxLvl] = ACT_NORMAL_LEVEL_RANGES[expectedScope]
  const allowedGroupLevels = new Set<number>(GROUP_LEVEL_PARTITION[group])
  const seenLevelSet = new Set<number>()
  const targetLevels: number[] = []
  for (let i = 0; i < raw.targetLevels.length; i++) {
    const rawLevel = raw.targetLevels[i]
    if (typeof rawLevel === 'number' && HELL_ONLY_SET.has(rawLevel)) {
      throw new ActCatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: Level ${String(rawLevel)} is Hell-only and excluded from Normal scope`,
      )
    }
    if (expectedScope === 1 && rawLevel === 39) {
      throw new ActCatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: Level 39 (Moo Moo Farm) belongs to scope "cow", not Act 1`,
      )
    }
    const lvlId = assertIntInRange(rawLevel, minLvl, maxLvl, `${ctx}.targetLevels[${String(i)}]`)
    if (!allowedGroupLevels.has(lvlId)) {
      throw new ActCatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: level ${String(lvlId)} does not belong to group ${group} (allowed: ${GROUP_LEVEL_PARTITION[group].join(', ')})`,
      )
    }
    const priorOwner = levelToOwnerGroup.get(lvlId)
    if (priorOwner !== undefined && priorOwner !== group) {
      throw new ActCatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: level ${String(lvlId)} already owned by group ${priorOwner} (cross-group level overlap forbidden)`,
      )
    }
    levelToOwnerGroup.set(lvlId, group)
    if (seenLevelSet.has(lvlId)) {
      throw new ActCatalogValidationError(
        `${ctx}.targetLevels[${String(i)}]: duplicate level ${String(lvlId)}`,
      )
    }
    seenLevelSet.add(lvlId)
    targetLevels.push(lvlId)
  }

  if (!Array.isArray(raw.expectedMonsters)) {
    throw new ActCatalogValidationError(`${ctx}.expectedMonsters: must be an array`)
  }
  const seenMonsterSet = new Set<number>()
  const expectedMonsters: number[] = []
  const actHostileSet = extractedData ? new Set<number>(extractedData.allHostileMonsterIds) : null
  if (actHostileSet && expectedScope === 5) {
    for (const extraId of ACT5_SCRIPTED_WAVE_AND_DESTRUCTIBLE_CLASSES) {
      actHostileSet.add(extraId)
    }
  }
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
    const bossHomeLevels = PRESET_BOSS_HOME_LEVELS_BY_SCOPE[expectedScope]
    for (const [bossHcIdx, homeLevels] of bossHomeLevels.entries()) {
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
      throw new ActCatalogValidationError(
        `${ctx}.expectedMonsters[${String(i)}]: duplicate monster hcIdx ${String(hcIdx)}`,
      )
    }
    if (NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE[expectedScope].has(hcIdx)) {
      throw new ActCatalogValidationError(
        `${ctx}.expectedMonsters[${String(i)}]: ${describeNormalUnspawnableMonster(expectedScope, hcIdx)}`,
      )
    }
    if (extractedData) {
      if (extractedData.townNpcClassIdSet.has(hcIdx)) {
        const npcRec = extractedData.monsterByHcIdx.get(hcIdx)
        throw new ActCatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: town NPC hcIdx ${String(hcIdx)} (${npcRec ? npcRec.id : 'npc'}) is forbidden in expectedMonsters`,
        )
      }
      if (!actHostileSet!.has(hcIdx)) {
        throw new ActCatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: monster hcIdx ${String(hcIdx)} is not in scope "${String(expectedScope)}" Normal hostile classes`,
        )
      }
      if (!validMonstersForCellLevels!.has(hcIdx)) {
        throw new ActCatalogValidationError(
          `${ctx}.expectedMonsters[${String(i)}]: monster hcIdx ${String(hcIdx)} does not spawn in targetLevels [${targetLevels.join(', ')}]`,
        )
      }
    }
    seenMonsterSet.add(hcIdx)
    expectedMonsters.push(hcIdx)
  }

  if (!Array.isArray(raw.expectedSkills) || raw.expectedSkills.length === 0) {
    throw new ActCatalogValidationError(`${ctx}.expectedSkills: must be a non-empty array`)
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
      throw new ActCatalogValidationError(
        `${ctx}.expectedSkills[${String(i)}]: duplicate skillId ${String(skillId)}`,
      )
    }
    if (extractedData && !extractedData.validSkillIdSet.has(skillId)) {
      throw new ActCatalogValidationError(
        `${ctx}.expectedSkills[${String(i)}]: skillId ${String(skillId)} does not exist in Skills.txt`,
      )
    }
    seenSkillSet.add(skillId)
    expectedSkills.push(skillId)
  }

  if (!Array.isArray(raw.expectedQuestMilestones)) {
    throw new ActCatalogValidationError(`${ctx}.expectedQuestMilestones: must be an array`)
  }
  const expectedQuestMilestones: ActQuestMilestoneExpectation[] = []
  for (let i = 0; i < raw.expectedQuestMilestones.length; i++) {
    expectedQuestMilestones.push(
      validateMilestone(
        raw.expectedQuestMilestones[i],
        expectedScope,
        validQuestWordSet,
        `${ctx}.expectedQuestMilestones[${String(i)}]`,
        seenMilestoneIds,
      ),
    )
  }

  const params = validateGoalParams(goal, raw.params, expectedScope, seenSkillSet, ctx)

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
 * Strictly validates a Normal-difficulty per-Act content cell catalog document across any Act scope
 * (`1 | 2 | 3 | 4 | 5 | 'cow'`). Enforces zero unknown keys, exact per-group level disjointness,
 * valid `prereqSave` syntax, valid skills/monsters/quest words, and optional full-Act completeness
 * (`opts.requireComplete === true`).
 */
export function validateActCatalog(
  raw: unknown,
  expectedScope: ActScope,
  extractedData?: ActCatalogData,
  opts?: ValidateActCatalogOptions,
): ActCatalogDocument {
  if (!isPlainRecord(raw)) {
    throw new ActCatalogValidationError('Catalog root must be a plain JSON object')
  }
  assertAllowedKeys(raw, ROOT_ALLOWED_KEYS, 'catalog')

  const schemaVersion = assertIntInRange(raw.schemaVersion, 1, 1, 'catalog.schemaVersion') as 1
  if (raw.act !== expectedScope) {
    throw new ActCatalogValidationError(
      `catalog.act: expected ${JSON.stringify(expectedScope)}, got ${JSON.stringify(raw.act)}`,
    )
  }
  const difficulty = assertIntInRange(raw.difficulty, 0, 0, 'catalog.difficulty') as 0

  if (extractedData !== undefined && extractedData.actScope !== expectedScope) {
    throw new ActCatalogValidationError(
      `extractedData.actScope (${String(extractedData.actScope)}) does not match expectedScope (${String(expectedScope)})`,
    )
  }

  if (!Array.isArray(raw.excludedLevels)) {
    throw new ActCatalogValidationError('catalog.excludedLevels: must be an array of level IDs')
  }
  const [minLvl, maxLvl] = ACT_NORMAL_LEVEL_RANGES[expectedScope]
  const excludedLevels: number[] = []
  const seenExcluded = new Set<number>()
  for (let i = 0; i < raw.excludedLevels.length; i++) {
    const lvl = assertIntInRange(
      raw.excludedLevels[i],
      1,
      136,
      `catalog.excludedLevels[${String(i)}]`,
    )
    if (lvl >= minLvl && lvl <= maxLvl) {
      throw new ActCatalogValidationError(
        `catalog.excludedLevels[${String(i)}]: cannot exclude in-scope level ${String(lvl)}`,
      )
    }
    if (seenExcluded.has(lvl)) {
      throw new ActCatalogValidationError(
        `catalog.excludedLevels[${String(i)}]: duplicate excluded level ${String(lvl)}`,
      )
    }
    seenExcluded.add(lvl)
    excludedLevels.push(lvl)
  }
  if (expectedScope === 1 && !seenExcluded.has(39)) {
    throw new ActCatalogValidationError(
      'catalog.excludedLevels: Act 1 catalog must explicitly include excluded level 39',
    )
  }

  if (!Array.isArray(raw.cells) || raw.cells.length === 0) {
    throw new ActCatalogValidationError('catalog.cells: must be a non-empty array')
  }

  const allowedScopeGroups = new Set<string>(ACT_GROUP_IDS_BY_SCOPE[expectedScope])
  const validQuestWordSet = new Set<number>(VALID_QUEST_WORD_INDICES_BY_SCOPE[expectedScope])
  const seenCellIds = new Set<string>()
  const seenMilestoneIds = new Set<string>()
  const levelToOwnerGroup = new Map<number, CatalogGroupId>()
  const cells: ActCatalogCell[] = []

  for (let i = 0; i < raw.cells.length; i++) {
    cells.push(
      validateCell(
        raw.cells[i],
        i,
        expectedScope,
        allowedScopeGroups,
        validQuestWordSet,
        seenCellIds,
        seenMilestoneIds,
        levelToOwnerGroup,
        extractedData,
      ),
    )
  }

  if (opts?.requireComplete === true) {
    const coveredGroups = new Set<CatalogGroupId>(cells.map((c) => c.group))
    const missingGroups = ACT_GROUP_IDS_BY_SCOPE[expectedScope].filter((g) => !coveredGroups.has(g))
    if (missingGroups.length > 0) {
      throw new ActCatalogValidationError(
        `Complete catalog for scope "${String(expectedScope)}" is missing groups: [${missingGroups.join(', ')}]`,
      )
    }
    const coveredLevels = new Set<number>()
    const coveredMonsters = new Set<number>()
    for (const cell of cells) {
      for (const lvl of cell.targetLevels) coveredLevels.add(lvl)
      for (const mon of cell.expectedMonsters) coveredMonsters.add(mon)
    }
    const expectedLevelIds =
      extractedData !== undefined
        ? extractedData.levelIds
        : Array.from({ length: maxLvl - minLvl + 1 }, (_v, idx) => minLvl + idx)
    const missingLevels = expectedLevelIds.filter((lvl) => !coveredLevels.has(lvl))
    if (missingLevels.length > 0) {
      throw new ActCatalogValidationError(
        `Complete catalog for scope "${String(expectedScope)}" is missing levels: [${missingLevels.join(', ')}]`,
      )
    }
    if (extractedData !== undefined) {
      const normalUnspawnable = NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE[expectedScope]
      const missingMonsters = extractedData.allHostileMonsterIds.filter(
        (id) => !coveredMonsters.has(id) && !normalUnspawnable.has(id),
      )
      if (missingMonsters.length > 0) {
        throw new ActCatalogValidationError(
          `Complete catalog for scope "${String(expectedScope)}" is missing hostile monster classes: [${missingMonsters.join(', ')}]`,
        )
      }
    }
    const coveredMilestones = new Set<string>()
    for (const cell of cells) {
      for (const ms of cell.expectedQuestMilestones) coveredMilestones.add(ms.milestoneId)
    }
    // Unsourced-mask milestones cannot be listed by a cell at all, so they are not demanded.
    const missingMilestones = REQUIRED_QUEST_MILESTONE_IDS_BY_SCOPE[expectedScope].filter(
      (id) => !coveredMilestones.has(id) && !UNSOURCED_QUEST_MILESTONE_IDS.has(id),
    )
    if (missingMilestones.length > 0) {
      throw new ActCatalogValidationError(
        `Complete catalog for scope "${String(expectedScope)}" is missing quest milestones: [${missingMilestones.join(', ')}]`,
      )
    }
  }

  return {
    schemaVersion,
    act: expectedScope,
    difficulty,
    excludedLevels,
    cells,
  }
}

const HERE = dirname(fileURLToPath(import.meta.url))

export function resolveCatalogPathForScope(scope: ActScope, oracleDir = HERE): string {
  return resolve(oracleDir, CATALOG_FILENAMES_BY_SCOPE[scope])
}

export interface DiscoveredActCatalogPath {
  readonly scope: ActScope
  readonly path: string
}

/**
 * Discovers all existing per-Act catalog JSON files (`act1..act5-normal-catalog.json`,
 * `cow-normal-catalog.json`) in `oracleDir` in canonical `ALL_ACT_SCOPES` order.
 */
export function discoverExistingActCatalogPaths(
  oracleDir = HERE,
): readonly DiscoveredActCatalogPath[] {
  const found: DiscoveredActCatalogPath[] = []
  for (const scope of ALL_ACT_SCOPES) {
    const absPath = join(resolve(oracleDir), CATALOG_FILENAMES_BY_SCOPE[scope])
    if (existsSync(absPath)) {
      found.push({ scope, path: absPath })
    }
  }
  return found
}

export function loadAndValidateActCatalog(
  catalogPath: string,
  expectedScope?: ActScope,
  extractedData?: ActCatalogData,
  opts?: ValidateActCatalogOptions,
): ActCatalogDocument {
  const absPath = resolve(catalogPath)
  const rawText = readFileSync(absPath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new ActCatalogValidationError(`Invalid JSON in ${absPath}: ${msg}`)
  }
  let scope = expectedScope
  if (scope === undefined) {
    if (!isPlainRecord(parsed) || !isActScope(parsed.act)) {
      throw new ActCatalogValidationError(
        `${absPath}: catalog.act must be one of 1 | 2 | 3 | 4 | 5 | "cow"`,
      )
    }
    scope = parsed.act
  }
  return validateActCatalog(parsed, scope, extractedData, opts)
}
