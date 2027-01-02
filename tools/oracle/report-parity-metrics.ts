#!/usr/bin/env npx tsx
/**
 * `#2059`: Automated K7 real-DLL parity metrics reporter and `docs/oracle/coverage.md` updater.
 *
 * Strictly grounds every content coverage metric in real 1.13c DLL execution traces
 * (`*.dll-trace.ndjson.gz`, F3+ lockstep window) from zero-divergence recordings ONLY
 * (`outcome !== 'blocked' && dllFirstDivergence === null && dllFirstStateDivergence === null`).
 * Never derives coverage from recording filenames or catalog expectation lists.
 *
 * 3-Tier Metrics Architecture:
 * - Tier 1: Recording-level zero-divergence rate & frame-level match rate (Manual, Bot, Combined)
 *           plus Act 1 Normal catalog cell status (`zero-divergence` / `diverged` / `blocked` / `unrun`).
 * - Tier 2: Separate 4-dimension content coverage from verified zero-divergence DLL traces (F3+):
 *     1. Levels   — distinct `t0[7]` (`areaId`) -> Act 1 Normal `X / 38` (1..38 excl. L39) & Global `X / 136`.
 *     2. Monsters — distinct `t1[1]` (`classId`/`hcIdx`), strictly excluding `MonStats.txt` `npc === 1`
 *                   -> Act 1 `Levels.txt` `X / 56`, Preset Bosses `X / 5` (combined `X / 61`), Global `X / 644`.
 *     3. Skills   — `in` records (`rc === 0`): `C2S 0x3C` (`rawField = u32LE @+1`, `bLeft = rawField >>> 31`,
 *                   `skillId = rawField & 0x7FFFFFFF`) + cast packets (`C2S 0x05..0x0A` left, `0x0C..0x11` right),
 *                   reporting both `selected` and `cast` against `150` classic / `210` LoD / `357` total.
 *     4. Quests   — Option A (S2C packet evidence, zero `d2oracle.c` hook risk): parses `0x28` (QuestInfo 103B),
 *                   `0x29` (GameQuestLog 97B), `0x5D` (QuestStatus 6B), `0x50` (QuestItemState 15B),
 *                   `0x52` (QuestHistory 42B), `0x61` (CanGoToAct 2B), `0x89` (SpecialQuestEvent 2B),
 *                   and Act 2 arrival (`t0[7] === 40` / `S2C 0x03` `act=1, areaId=40`). Reports full Act 1
 *                   quest chains (`X / 6`, requiring ALL milestones through reward/Act 2) and milestones (`X / 19`).
 * - Tier 3: Real-DLL function coverage floor via `tools/oracle/k6/audit-dll-coverage.py --json`
 *           (fails loudly if combined `D2Common + D2Game` drops below `4,416 / 4,810` / `91.80%`,
 *           ratcheted in `#2126` after closing SP-reachable unreached functions to `0`).
 *
 * Usage:
 *   npx tsx tools/oracle/report-parity-metrics.ts
 *     [--json] [--write-docs] [--check] [--skip-k7-baseline-check]
 *     [--manual-dir <dir>] [--bot-dir <dir>] [--catalog <path>] [--docs <path>] [--mpq-dir <dir>]
 *
 *   --skip-k7-baseline-check
 *     Explicit opt-in for synthetic fixture doc-sync tests only: skips the K7 baseline
 *     recording/coverage floor and VA-trace checks while still enforcing coverage doc sync and
 *     the Tier 3 DLL function coverage floor. Without this flag, `--check` ALWAYS enforces the
 *     full K7 baseline + VA-trace invariants even when `--manual-dir` / `--bot-dir` are overridden.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  iterNdjsonLines,
  readGzipBufferSync,
  type NdjsonLineSource,
} from './lib/ndjson-gzip-lines.ts'

import {
  DEFAULT_NODE_MPQ_DIR,
  getSharedMountedArchives,
  mountNodeArchives,
} from '../../src/baker/mpq-archive-source.ts'
import { numberCell, parseTable, textCell } from '../../src/common/items/tables.ts'
import { MONAI_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import {
  decodeD2gsItemPacket,
  getDefault113cItemDataTables,
  readD2sSave113c,
  type ItemDataTables,
} from '../../src/netproto/index.ts'
import {
  ACT1_GROUP_IDS,
  DEFAULT_ACT1_CATALOG_PATH,
  loadAndValidateAct1Catalog,
  type Act1CatalogDocument,
  type Act1QuestMilestoneExpectation,
} from './act1-catalog-schema.ts'
import {
  ACT_GROUP_IDS_BY_SCOPE,
  describeUnsourcedMilestoneMask,
  discoverExistingActCatalogPaths,
  loadAndValidateActCatalog,
  type ActCatalogCell,
  type ActCatalogDocument,
  type CatalogGroupId,
  UNSOURCED_QUEST_MILESTONE_IDS,
} from './act-catalog-schema.ts'
import {
  ACT1_EXCLUDED_COW_LEVEL_ID,
  ACT1_NORMAL_MAX_LEVEL_ID,
  ACT1_NORMAL_MIN_LEVEL_ID,
  extractAct1CatalogData,
  type Act1ExtractedCatalogData,
} from './extract-act1-catalog-data.ts'
import {
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  loadAndValidateAct5GuestCatalog,
} from './act5-guest-catalog-schema.ts'
import {
  ACT_NORMAL_LEVEL_RANGES,
  ALL_ACT_SCOPES,
  extractAct5GuestMonsterPool,
  extractAllNormalCatalogData,
  type Act5GuestMonsterPoolData,
  type ActScope,
  type NormalWorldCatalogData,
} from './extract-act-catalog-data.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  MANUAL_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  writeFileAtomic,
  type PlayRecordingManifest,
  type PlayRecordingManifestEntry,
  assertDocumentedExceptionsProven,
  isDocumentedExceptionEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')

export const DEFAULT_COVERAGE_DOC_PATH = join(REPO_ROOT, 'docs/oracle/coverage.md')
export const DEFAULT_SCENARIO_UNREACHED_PATH = join(
  REPO_ROOT,
  'docs/oracle/k6-coverage/scenario-unreached.json',
)
export const K7_METRICS_START_MARKER = '<!-- K7-METRICS:START -->'
export const K7_METRICS_END_MARKER = '<!-- K7-METRICS:END -->'

/** Read live `spReachableCount` from `docs/oracle/k6-coverage/scenario-unreached.json`. */
export function readScenarioUnreachedSpReachableCount(
  filePath = DEFAULT_SCENARIO_UNREACHED_PATH,
): number {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
    readonly spReachableCount?: unknown
  }
  if (typeof parsed.spReachableCount !== 'number' || !Number.isFinite(parsed.spReachableCount)) {
    throw new Error(`Malformed spReachableCount in ${filePath}`)
  }
  return parsed.spReachableCount
}

/** First DLL frame of the strict lockstep window (matches `PLAY_RECORDING_FIRST_LOCKSTEP_FRAME`). */
export const PARITY_METRICS_FIRST_FRAME = 3

/** Total playable levels in 1.13c `Levels.txt` (`1..136`). */
export const GLOBAL_LEVEL_COUNT_113C = 136

/** Total Normal-playable levels in 1.13c (`L1..L132`, excluding Hell-only `L133..L136`). */
export const GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C = 132

/** Valid 1.13c LoD player character class IDs (`0` Ama .. `6` Ass). */
export type PlayerCharClassId113c = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** Canonical ordered list of all 7 LoD player character class IDs (`0..6`). */
export const ALL_PLAYER_CHAR_CLASS_IDS_113C: readonly PlayerCharClassId113c[] = [
  0, 1, 2, 3, 4, 5, 6,
]

/** Short display labels for each LoD player character class ID (`0..6`). */
export const PLAYER_CHAR_CLASS_LABELS_113C: Readonly<Record<PlayerCharClassId113c, string>> = {
  0: 'Ama',
  1: 'Sor',
  2: 'Nec',
  3: 'Pal',
  4: 'Bar',
  5: 'Dru',
  6: 'Ass',
}

/**
 * Minimum verified F3+ lockstep frames (`framesScanned`) required for a recording to qualify as a
 * 30-minute long run (`25 fps * 1800 s = 45,000` frames, crossing 5 native 8,192-frame periodic
 * save ticks).
 */
export const LONG_RECORDING_MIN_FRAMES_113C = 45_000

/** Total quests across Acts 1..5 in 1.13c (`6 + 6 + 6 + 3 + 6`). */
export const GLOBAL_QUEST_COUNT_113C = 27

/** Act 2..5 town area IDs used for inter-Act transition evidence. */
export const ACT2_TOWN_LEVEL_ID = 40
export const ACT3_TOWN_LEVEL_ID = 75
export const ACT4_TOWN_LEVEL_ID = 103
export const ACT5_TOWN_LEVEL_ID = 109

/**
 * Hard floor for Tier 3 real-DLL scenario-executed functions (ratcheted from `4,161 / 4,810 = 86.50%`
 * after closing Issue `#2126` with 78 verified zero-divergence `K9-T3` recordings and `spReachableCount = 0`).
 * `Math.ceil(4810 * 0.918) = 4416` (`91.81%`; `4415 / 4810 = 91.79%`), strictly enforcing both
 * `>= 4,416` and `>= 91.80%`. (`K7_BASELINE_FLOORS` remains untouched.)
 */
export const DLL_COVERAGE_FLOOR_EXECUTED = 4416
export const DLL_COVERAGE_FLOOR_TOTAL = 4810
export const DLL_COVERAGE_FLOOR_PCT = 91.8

/** Classic 5 character class codes in `Skills.txt`. */
const CLASSIC_SKILL_CLASSES: ReadonlySet<string> = new Set(['ama', 'sor', 'nec', 'pal', 'bar'])
/** All 7 LoD character class codes in `Skills.txt`. */
const LOD_SKILL_CLASSES: ReadonlySet<string> = new Set([
  'ama',
  'sor',
  'nec',
  'pal',
  'bar',
  'dru',
  'ass',
])

/**
 * All 18 MPQ-reachable Expansion summon/trap `MonStats.txt` `hcIdx` classes (`410..413`, `415..428`).
 * `414:invisopet` and `429..431` (`eagle`/`wolf`/`bear`) are proven non-spawnable as `UNIT_MONSTER`
 * in unmodded 1.13c (`kb/monsters/d2game-expansion-summons-414-429-431-113c.md`).
 */
export const REACHABLE_EXPANSION_SUMMON_CLASS_IDS = [
  410, 411, 412, 413, 415, 416, 417, 418, 419, 420, 421, 422, 423, 424, 425, 426, 427, 428,
] as const

/**
 * All 11 MPQ-reachable Expansion summon/trap `MonAI.txt` indices (`101, 102, 104..112`).
 * `103:InvisoPet` is referenced only by unreachable `414:invisopet`
 * (`kb/monsters/d2game-expansion-summons-414-429-431-113c.md`).
 */
export const REACHABLE_EXPANSION_MONAI_IDS = [
  101, 102, 104, 105, 106, 107, 108, 109, 110, 111, 112,
] as const

export interface DeprecatedMonsterGroup113c {
  readonly key: string
  readonly label: string
  readonly ids: readonly number[]
  readonly proof: string
}

/**
 * Exhaustively verified deprecated / cut / client-only / structurally unreachable `MonStats.txt`
 * non-NPC rows (`enabled = 1 && npc = 0`, 112 of 644 total):
 * - Groups `D1..G` (93): 0 references in `Levels.txt` (`mon/nmon/umon/cmon/smon`),
 *   `SuperUniques.txt`, `Skills.txt` (`summon`), `Hireling.txt`, item `reanimate`, all `2,077`
 *   unique DS1 files, and `D2Game.dll` direct-constant spawn sites
 *   (`kb/monsters/d2game-deprecated-unreachable-monsters-113c.md`).
 * - Group `C_client_only_critters` (14, `#2124`): ambient critters (`AI = Idle`); `Levels.bin`
 *   `cmon1..4` (`+0xCC..+0xD2`) is read exclusively by `D2Client:0x6FAC8370` (0 of 16 `D2Game.dll`
 *   `#10014` callers access `+0xCC..+0xE3`), `D2Game:0x6FC66FC0` unconditionally rejects
 *   `MonStats2 bit 0x0D` (`critter = 1`, blocking all 22 DS1 placements of `149:chicken`), and
 *   `157/158/227/320` have 0 DS1 placements and 0 `D2Game.dll` spawn sites
 *   (`kb/monsters/d2game-client-only-critters-113c.md`).
 * - Group `H_unreachable_dynamic_transforms` (4, `#2122`, `467, 551, 553, 566`): 0 `Levels.txt` /
 *   `SuperUniques.txt` / `Hireling.txt` / DS1 placements; `566:baaltentacle5` bounded out by
 *   `D2Common.#10751` (`0x6FD6AA00`) arg6 `nDiff in {0,1,2}` (`max 565`, all 4 `D2Game` callers
 *   verified); `467:suicideminion7` sole morph `0x6FC2D850` requires `459:minion7` (only `L129`,
 *   `MonLvl1Ex = 40`, no Overseer/Nihlathak overlap; Revive/Confuse/Attract closed by
 *   `0x6FC38079` `align == 2` skip, `0x6FC35C99 -> D2Common.#10666 0x6FDD4D30`, and Nihlathak
 *   `boss = 1` `#11085`); `551:painworm1` (sole `Skills[300].summon` / `0x6FC42B34 push 0x227`) &
 *   `553:painworm3` unreachable via `D2Common.#10581` (`0x6FD6A770`, difficulty-independent
 *   `Levels.bin[+0x16] = MonLvl1Ex + 1`: 0/136 levels have `35`, Defiler levels `L123/124/128/130`
 *   yield `552/554/555`; cross-level closed by `#11085`, `0x6FC2C15A`, and death state `0x68`
 *   `corpse_nodraw` rejected by `#10444`)
 *   (`kb/monsters/d2game-unreachable-dynamic-monsters-467-551-553-566-113c.md`).
 * - Group `I_disabled_ds1_preset_flag1` (1, `#2123`, `574:worldstoneeffect`): sole placement
 *   across all `2,077` DS1 files (`wstone01.ds1 (137,135)`) bakes `dwFlags = 1` ->
 *   `D2Common:0x6FD5B9FF` ORs into `pPreset+0x1C` -> `0x6FD59F00` copies verbatim (0 clear sites)
 *   -> `D2Game:0x6FD0147C`/`0x6FD0153C` unconditionally skip bit 0
 *   (`kb/monsters/d2game-unreachable-presets-537-539-574-113c.md`).
 *
 * Listed separately and excluded from the headline effective Tier 2 percentage (`644 - 112 = 532`).
 * All `#2122`, `#2123`, and `#2124` non-NPC monster classes are now closed (`532 / 532 = 100.00%`).
 */
export const DEPRECATED_NON_NPC_MONSTER_GROUPS_113C: readonly DeprecatedMonsterGroup113c[] = [
  {
    key: 'D1_unplaced_secondary',
    label: 'D1. 未摆放次级实体（`#2109` 全量 2,077 DS1 = 0）',
    ids: [321, 354, 358, 484, 485, 486, 487, 488, 489, 490, 491, 523, 535, 536],
    proof: 'kb/monsters/d2game-secondary-entities-reachability-113c.md',
  },
  {
    key: 'D2_unspawnable_expansion_summons',
    label: 'D2. 不可生成资料片召唤行',
    ids: [414, 429, 430, 431],
    proof: 'kb/monsters/d2game-expansion-summons-414-429-431-113c.md',
  },
  {
    key: 'E_cut_special_families',
    label: 'E. 零引用废弃特殊怪物族（Gorgon/MaggotQueen2..5/QuillBear/Turret/Catapult4 等）',
    ids: [
      34, 35, 36, 37, 285, 286, 287, 288, 313, 314, 315, 316, 317, 332, 348, 349, 350, 355, 500,
      519, 560, 572, 573,
    ],
    proof: 'kb/monsters/d2game-deprecated-unreachable-monsters-113c.md',
  },
  {
    key: 'F_unpooled_classic_lod_variants',
    label: 'F. 未入 `Levels.txt` 刷怪池的经典 / LoD 备用色板变体',
    ids: [
      33, 49, 67, 73, 76, 89, 116, 119, 121, 123, 130, 145, 168, 169, 209, 212, 213, 241, 274, 275,
      278, 282, 375, 379, 380, 396, 400, 444, 445, 448, 460, 468, 474, 477, 504, 505, 550,
    ],
    proof: 'kb/monsters/d2game-deprecated-unreachable-monsters-113c.md',
  },
  {
    key: 'G_unpooled_act5_guest_variants',
    label: 'G. 未入 `Levels.txt` `nmon` 的 Act 5 客串怪备用变体',
    ids: [577, 581, 582, 583, 584, 585, 591, 592, 593, 599, 601, 604, 627, 657, 663],
    proof: 'kb/monsters/d2game-deprecated-unreachable-monsters-113c.md',
  },
  {
    key: 'C_client_only_critters',
    label: 'C. 客户端环境小动物 / 零引用小动物（`#2124`；`cmon` 仅 `D2Client` 读取，`bit0D` 服务端拒绝）',
    ids: [149, 151, 157, 158, 159, 227, 268, 269, 283, 318, 319, 320, 339, 556],
    proof: 'kb/monsters/d2game-client-only-critters-113c.md',
  },
  {
    key: 'H_unreachable_dynamic_transforms',
    label: 'H. 不可达动态派生变体（`#2122`；`nDiff` 上界 / `align==2` 禁鞭 / `MonLvl1Ex+1` 断档）',
    ids: [467, 551, 553, 566],
    proof: 'kb/monsters/d2game-unreachable-dynamic-monsters-467-551-553-566-113c.md',
  },
  {
    key: 'I_disabled_ds1_preset_flag1',
    label: 'I. DS1 `dwFlags=1` 永久禁用预设（`#2123`；`0x6FD5B9FF -> 0x6FD0153C` 跳过）',
    ids: [574],
    proof: 'kb/monsters/d2game-unreachable-presets-537-539-574-113c.md',
  },
] as const

const TRACKED_OPEN_MONSTER_ISSUE_BUCKETS_113C = [
  {
    issue: '#2122',
    label: '#2122 A 类',
    ids: new Set<number>([180, 183, 465, 467, 551, 553, 564, 565, 566, 680, 681]),
  },
  {
    issue: '#2123',
    label: '#2123 B 类',
    ids: new Set<number>([234, 392, 393, 574]),
  },
] as const

function formatActiveMissingMonsterSummary(missingIds: readonly number[]): {
  readonly consoleText: string
  readonly tableCellNote: string
  readonly auditTotalNote: string
  readonly bulletHeader: string
} {
  if (missingIds.length === 0) {
    return {
      consoleText: '0 active uncovered (#2122/#2123/#2124 closed)',
      tableCellNote: '活跃未覆盖 0（#2122/#2123/#2124 全部闭环）',
      auditTotalNote: '活跃未覆盖 0（#2122/#2123/#2124 全部闭环）',
      bulletHeader: '0 类，#2122/#2123/#2124 全部闭环',
    }
  }
  const activeIssues: string[] = []
  const breakdown: string[] = []
  let accounted = 0
  for (const bucket of TRACKED_OPEN_MONSTER_ISSUE_BUCKETS_113C) {
    const count = missingIds.filter((id) => bucket.ids.has(id)).length
    if (count > 0) {
      activeIssues.push(bucket.issue)
      breakdown.push(`${bucket.label} ${String(count)}`)
      accounted += count
    }
  }
  const other = missingIds.length - accounted
  if (other > 0) {
    breakdown.push(`其余 ${String(other)}`)
  }
  const issueRef = activeIssues.join('/')
  return {
    consoleText: `${String(missingIds.length)} active uncovered${issueRef ? `: ${issueRef}` : ''}`,
    tableCellNote: `剩余 ${fmtInt(missingIds.length)}${issueRef ? ` 见 ${issueRef}` : ''}`,
    auditTotalNote: `未覆盖 ${fmtInt(missingIds.length)}${breakdown.length > 0 ? `：${breakdown.join(' / ')}` : ''}`,
    bulletHeader: `${String(missingIds.length)} 类${issueRef ? `，见 ${issueRef}` : ''}`,
  }
}

export const DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C: readonly number[] = [
  ...new Set(DEPRECATED_NON_NPC_MONSTER_GROUPS_113C.flatMap((g) => g.ids)),
].sort((a, b) => a - b)

/**
 * Unplaced / cut / parse-time-remapped `enabled = 1 && npc = 1` rows (`0` `D2Game.dll` spawn sites):
 * - `185, 272, 377, 378` (4): `0` placements across all `2,077` unique DS1 files (`272:rogue3` is
 *   the sole referencer of `MonAI 62:TownRogue`; `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md`).
 *   Note: `270:rogue2` (`MonAI 60:GoodNpcRanged`, `D2Game:0x6FC39740`) was reclassified as reachable
 *   via the Act 1 ambient wilderness spawn chain (`0x6FC4CBE0 -> 0x6FC67820 -> 0x6FC67660 ->
 *   0x6FD2F3FC[0]={0,1} / 0x6FD2F408[0]=0x10E -> 0x6FD0FDB0(8)`) and is live-covered by
 *   `k9-t2-rogue2-monai60-l32` (`mapSeed=2027539`).
 * - `537, 538, 539` (3, `#2125`, `ancientstatue1..3`): sole placements in `MtnTop.ds1` (`id=24..26`,
 *   `act0=4`) are unconditionally remapped to `UNIT_OBJECT 476..474` (`0x3F5 - edi`) by
 *   `D2Common:0x6FD5B947..0x6FD5B96B` at DS1 parse time; sole referencers of `MonAI 132:AncientStatue`
 *   (`kb/monsters/d2game-unreachable-presets-537-539-574-113c.md`).
 */
export const DEPRECATED_NPC_MONSTER_CLASS_IDS_113C = [
  185, 272, 377, 378, 537, 538, 539,
] as const

/**
 * Expected deprecated / unreachable `MonAI.txt` rows (7 of 144 enabled-referenced rows) whose every
 * referencing `MonStats.txt` row belongs to the excluded sets above. Effective `MonAI` denominator:
 * `137` (non-NPC: `128`, since `32:Npc` is referenced only by covered town NPCs once `535/536` are
 * excluded, `60:GoodNpcRanged` is referenced solely by live-covered ambient NPC `270:rogue2`, and
 * `132:AncientStatue` is referenced solely by excluded NPC rows `537..539`).
 */
export const DEPRECATED_MONAI_IDS_113C = [62, 75, 82, 87, 88, 103, 132] as const

const DEPRECATED_NON_NPC_MONSTER_ID_SET: ReadonlySet<number> = new Set(
  DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C,
)
const DEPRECATED_NPC_MONSTER_ID_SET: ReadonlySet<number> = new Set(
  DEPRECATED_NPC_MONSTER_CLASS_IDS_113C,
)
const ALL_DEPRECATED_MONSTER_ID_SET: ReadonlySet<number> = new Set([
  ...DEPRECATED_NON_NPC_MONSTER_CLASS_IDS_113C,
  ...DEPRECATED_NPC_MONSTER_CLASS_IDS_113C,
])

interface SkillSelectabilitySummary {
  readonly classicSelectableCount: number
  readonly classicCastableCount: number
  readonly lodSelectableCount: number
  readonly lodCastableCount: number
  readonly nonCastableSkillIds: ReadonlySet<number>
}

const cachedSkillSelectabilityByMpqDir = new Map<string, SkillSelectabilitySummary>()

function getSkillSelectabilitySummary(mpqDir: string): SkillSelectabilitySummary {
  const key = mpqDir || DEFAULT_NODE_MPQ_DIR
  const cached = cachedSkillSelectabilityByMpqDir.get(key)
  if (cached !== undefined) return cached

  const archives =
    key === DEFAULT_NODE_MPQ_DIR ? getSharedMountedArchives(key) : mountNodeArchives(key)
  const skillsTable = parseTable(archives.readText('data\\global\\excel\\Skills.txt'))

  let classicSelectableCount = 0
  let classicCastableCount = 0
  let lodSelectableCount = 0
  let lodCastableCount = 0
  const nonCastableSkillIds = new Set<number>()

  for (const row of skillsTable.rows) {
    const skillName = textCell(row, 'skill').trim()
    if (!skillName || skillName === 'Expansion') continue
    const id = numberCell(row, 'Id', -1)
    if (id < 0) continue
    const isPassive = numberCell(row, 'passive', 0) === 1
    const isAura = numberCell(row, 'aura', 0) === 1
    if (isPassive || isAura) {
      nonCastableSkillIds.add(id)
    }
    const cc = textCell(row, 'charclass').trim().toLowerCase()
    if (!LOD_SKILL_CLASSES.has(cc)) continue
    if (!isPassive) {
      lodSelectableCount += 1
      if (CLASSIC_SKILL_CLASSES.has(cc)) classicSelectableCount += 1
      if (!isAura) {
        lodCastableCount += 1
        if (CLASSIC_SKILL_CLASSES.has(cc)) classicCastableCount += 1
      }
    }
  }

  const summary: SkillSelectabilitySummary = {
    classicSelectableCount,
    classicCastableCount,
    lodSelectableCount,
    lodCastableCount,
    nonCastableSkillIds,
  }
  cachedSkillSelectabilityByMpqDir.set(key, summary)
  return summary
}

const MONAI_INDEX_BY_NAME = new Map<string, number>(MONAI_113C_ROWS.map((r) => [r.ai, r.index]))
const MONAI_INDEX_BY_LOWER = new Map<string, number>(
  MONAI_113C_ROWS.map((r) => [r.ai.toLowerCase(), r.index]),
)
const MONAI_NAME_BY_INDEX = new Map<number, string>(MONAI_113C_ROWS.map((r) => [r.index, r.ai]))

function resolveMonAiIndexByName(aiName: string): number | undefined {
  if (!aiName) return undefined
  return MONAI_INDEX_BY_NAME.get(aiName) ?? MONAI_INDEX_BY_LOWER.get(aiName.toLowerCase())
}

/**
 * Verified from `D2Game.dll:0x6FD1A078` (`kb/network/d2gs-c2s-dispatch-and-sizes-113c.md`):
 * - `0x05..0x0A` dispatch left-hand skills (`0x0B` is 1-byte noop, NOT a skill cast).
 * - `0x0C..0x11` dispatch right-hand skills (`0x11` is `RepeatShiftRightSkillOnUnit`).
 */
const LEFT_SKILL_CAST_OPCODES: ReadonlySet<number> = new Set([0x05, 0x06, 0x07, 0x08, 0x09, 0x0a])
const RIGHT_SKILL_CAST_OPCODES: ReadonlySet<number> = new Set([0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11])

/**
 * All 82 functional C2S handlers in `D2Game.dll:0x6FD1A078` (`0x00..0x66`, 103 slots minus
 * 12 NULL slots, 5 always-reject stubs `0x2C/0x2D/0x39/0x45/0x52`, and 4 always-noop stubs
 * `0x2E/0x42/0x43/0x66`; `kb/network/d2gs-c2s-dispatch-and-sizes-113c.md`).
 */
export const FUNCTIONAL_C2S_OPCODES_113C: readonly number[] = [
  0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10,
  0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20,
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34,
  0x35, 0x36, 0x37, 0x38, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x44, 0x46, 0x47, 0x48,
  0x49, 0x4b, 0x4c, 0x4d, 0x4f, 0x50, 0x51, 0x53, 0x54, 0x58, 0x59, 0x5d, 0x5e, 0x5f, 0x60, 0x61,
  0x62, 0x63,
] as const

/** The 2 multiplayer-only functional C2S opcodes (`0x5D` PartyRelationToggle, `0x5E` PartyRelationAction). */
export const MULTIPLAYER_ONLY_C2S_OPCODES_113C: readonly number[] = [0x5d, 0x5e] as const

/**
 * All 122 server-reachable S2C opcodes in `0x00..0xAF` (`LIST` in
 * `kb/network/d2gs-s2c-reachable-opcodes-113c.md`: 114 single-player/general + 8 mp-only).
 */
export const REACHABLE_S2C_OPCODES_113C: readonly number[] = [
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
  0x10, 0x11, 0x15, 0x16, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23,
  0x26, 0x27, 0x28, 0x29, 0x2a, 0x2c, 0x3e, 0x3f, 0x42, 0x47, 0x48, 0x4c, 0x4d, 0x4e, 0x4f, 0x50,
  0x51, 0x52, 0x53, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60, 0x61, 0x62, 0x63,
  0x65, 0x67, 0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a,
  0x7b, 0x7c, 0x7d, 0x7e, 0x7f, 0x81, 0x82, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f, 0x90, 0x91,
  0x92, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f, 0xa0, 0xa1, 0xa2,
  0xa3, 0xa4, 0xa5, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xaf,
] as const

/** The 8 multiplayer-only server-reachable S2C opcodes (`kb/network/d2gs-s2c-reachable-opcodes-113c.md`). */
export const MULTIPLAYER_ONLY_S2C_OPCODES_113C: readonly number[] = [
  0x10, 0x5c, 0x78, 0x79, 0x8b, 0x8c, 0x90, 0x92,
] as const

/**
 * Disassembly-proven excluded functional C2S or F3+ S2C opcode group (`SPEC.md` §3.1.B).
 * Raw denominators (`82` C2S, `122` S2C, `114` SP S2C) remain completely untouched; effective
 * metrics are computed strictly by set intersection against `BASE \ EXCLUDED` (never >100%).
 */
export interface ExcludedOpcodeGroup113c {
  readonly key: string
  readonly category:
    | 'constant_error_stub'
    | 'strictly_unreachable'
    | 'special_config'
    | 'out_of_window'
  readonly label: string
  readonly opcodes: readonly number[]
  readonly proof: string
  readonly probeFixture?: string
}

/**
 * Functional C2S opcodes in `FUNCTIONAL_C2S_OPCODES_113C` (`82`) excluded from the effective
 * accepted (`rc === 0`) denominator (`82 - 1 = 81`; SP `80 - 1 = 79`), with fail-closed
 * regression enforcement in `checkK7BaselineFloors`.
 */
export const EXCLUDED_C2S_OPCODE_GROUPS_113C: readonly ExcludedOpcodeGroup113c[] = [
  {
    key: 'c2s_constant_error_stub',
    category: 'constant_error_stub',
    label: '恒返回错误码桩处理器（`0x6FCED4F0` 恒返 `3`/非零，不可能 `rc===0`）',
    opcodes: [0x22],
    proof: 'kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md',
  },
] as const

export const EXCLUDED_C2S_OPCODES_113C: readonly number[] = [
  ...new Set(EXCLUDED_C2S_OPCODE_GROUPS_113C.flatMap((g) => g.opcodes)),
].sort((a, b) => a - b)

/**
 * Reachable S2C opcodes in `REACHABLE_S2C_OPCODES_113C` (`122`; SP `114`) excluded from the
 * default-config F3+ lockstep effective denominator (`122 - 4 = 118`; SP `114 - 4 = 110`).
 * Zero strictly-unreachable S2C opcodes remain: `S2C 0x6A` (`NPCAction`) is live-covered in
 * `k9-t2-s2c-0x6a-block-target` via `D2Common.#11129` + Phase-1 missile block + Phase-2 Taunt.
 * All 8 `MULTIPLAYER_ONLY_S2C_OPCODES_113C` (including `0x10` `PlayerMoveToTarget` and `0x5C`
 * `PlayerLeaveGame` in `mp-move-target-and-leave-0x10-0x5c`) are live-covered in verified
 * zero-divergence F3+ traces, achieving `118 / 118 (100.00%)` combined effective S2C coverage.
 */
export const EXCLUDED_S2C_F3_OPCODE_GROUPS_113C: readonly ExcludedOpcodeGroup113c[] = [
  {
    key: 's2c_special_config_probed',
    category: 'special_config',
    label: '非默认注册表开关（`PlayerPos=1`，已由真实 DLL 探针验证）',
    opcodes: [0x16],
    proof: 'kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md',
    probeFixture: 'tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz',
  },
  {
    key: 's2c_out_of_f3_window',
    category: 'out_of_window',
    label: '单人 F3+ 锁步窗外（`0xAF` D2Net 握手前、`0x7B` F2 加入突发、`0x06` 断连销毁）',
    opcodes: [0x06, 0x7b, 0xaf],
    proof: 'kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md',
  },
] as const

export const EXCLUDED_S2C_F3_OPCODES_113C: readonly number[] = [
  ...new Set(EXCLUDED_S2C_F3_OPCODE_GROUPS_113C.flatMap((g) => g.opcodes)),
].sort((a, b) => a - b)

const FUNCTIONAL_C2S_OPCODE_SET = new Set<number>(FUNCTIONAL_C2S_OPCODES_113C)
const MULTIPLAYER_ONLY_C2S_SET = new Set<number>(MULTIPLAYER_ONLY_C2S_OPCODES_113C)
const SINGLE_PLAYER_C2S_OPCODES_113C = FUNCTIONAL_C2S_OPCODES_113C.filter(
  (op) => !MULTIPLAYER_ONLY_C2S_SET.has(op),
)
const SINGLE_PLAYER_C2S_SET = new Set<number>(SINGLE_PLAYER_C2S_OPCODES_113C)
const EXCLUDED_C2S_OPCODE_SET = new Set<number>(EXCLUDED_C2S_OPCODES_113C)
const EFFECTIVE_C2S_OPCODES_113C = FUNCTIONAL_C2S_OPCODES_113C.filter(
  (op) => !EXCLUDED_C2S_OPCODE_SET.has(op),
)
const EFFECTIVE_C2S_OPCODE_SET = new Set<number>(EFFECTIVE_C2S_OPCODES_113C)
const EFFECTIVE_SINGLE_PLAYER_C2S_OPCODES_113C = SINGLE_PLAYER_C2S_OPCODES_113C.filter(
  (op) => !EXCLUDED_C2S_OPCODE_SET.has(op),
)
const EFFECTIVE_SINGLE_PLAYER_C2S_SET = new Set<number>(EFFECTIVE_SINGLE_PLAYER_C2S_OPCODES_113C)

const REACHABLE_S2C_OPCODE_SET = new Set<number>(REACHABLE_S2C_OPCODES_113C)
const MULTIPLAYER_ONLY_S2C_SET = new Set<number>(MULTIPLAYER_ONLY_S2C_OPCODES_113C)
const SINGLE_PLAYER_S2C_OPCODES_113C = REACHABLE_S2C_OPCODES_113C.filter(
  (op) => !MULTIPLAYER_ONLY_S2C_SET.has(op),
)
const SINGLE_PLAYER_S2C_SET = new Set<number>(SINGLE_PLAYER_S2C_OPCODES_113C)
const EXCLUDED_S2C_F3_OPCODE_SET = new Set<number>(EXCLUDED_S2C_F3_OPCODES_113C)
const S2C_STRICTLY_UNREACHABLE_OR_SPECIAL_SET = new Set<number>(
  EXCLUDED_S2C_F3_OPCODE_GROUPS_113C.filter(
    (g) => g.category === 'strictly_unreachable' || g.category === 'special_config',
  ).flatMap((g) => g.opcodes),
)
const EFFECTIVE_S2C_F3_OPCODES_113C = REACHABLE_S2C_OPCODES_113C.filter(
  (op) => !EXCLUDED_S2C_F3_OPCODE_SET.has(op),
)
const EFFECTIVE_S2C_F3_OPCODE_SET = new Set<number>(EFFECTIVE_S2C_F3_OPCODES_113C)
const EFFECTIVE_SINGLE_PLAYER_S2C_F3_OPCODES_113C = SINGLE_PLAYER_S2C_OPCODES_113C.filter(
  (op) => !EXCLUDED_S2C_F3_OPCODE_SET.has(op),
)
const EFFECTIVE_SINGLE_PLAYER_S2C_F3_SET = new Set<number>(
  EFFECTIVE_SINGLE_PLAYER_S2C_F3_OPCODES_113C,
)

// ============================================================================
// S2C Quest & Skill Packet Parsers (1.13c Wire Ground Truth)
// ============================================================================

export interface ParsedQuestWordsSnapshot {
  readonly frame: number
  readonly source: 0x28 | 0x29
  readonly words: readonly number[]
}

export interface ParsedQuestStatus5D {
  readonly frame: number
  readonly questId: number
  readonly alertFlags: number
  readonly filterStatus: number
  readonly extra: number
}

export interface ParsedQuestItemState50 {
  readonly frame: number
  readonly questId: number
  readonly words: readonly number[]
}

export interface ParsedQuestHistory52 {
  readonly frame: number
  readonly statusBytes: readonly number[]
}

export interface ParsedCanGoToAct61 {
  readonly frame: number
  readonly act: number
}

export interface ParsedSpecialQuestEvent89 {
  readonly frame: number
  readonly specialEventId: number
}

export interface ParsedLoadAct03 {
  readonly frame: number
  readonly act: number
  readonly mapSeed: number
  readonly areaId: number
  readonly objectSeed: number
}

export interface ParsedAssignSkill23 {
  readonly unitType: number
  readonly unitId: number
  readonly hand: 'left' | 'right'
  readonly skillId: number
  readonly itemId: number
}

export interface ParsedSelectSkill3C {
  readonly hand: 'left' | 'right'
  readonly skillId: number
  readonly itemGuid: number
}

export interface TraceInitialState {
  /** Normal/NM/Hell `Woo!` 48 × u16LE quest words from `.d2s` before frame 3. */
  readonly initialQuestWords?: readonly number[] | null
  /** Initial active left-hand skill from `.d2s` before frame 3. */
  readonly initialLeftSkill?: number | null
  /** Initial active right-hand skill from `.d2s` before frame 3. */
  readonly initialRightSkill?: number | null
  /**
   * Lower-case item codes of every item stored in the `.d2s` before frame 3 (inventory, cube,
   * stash, belt, equipped). A quest item listed here was seeded by the prerequisite save, so the
   * trace can never prove its acquisition.
   */
  readonly initialItemCodes?: readonly string[] | null
  /** Recording scenario difficulty (`0` Normal, `1` Nightmare, `2` Hell; default `0`). */
  readonly difficulty?: 0 | 1 | 2
  /** Recording scenario `/players 1..8` setting (`default 1`). */
  readonly playersX?: number
  /**
   * Client count declared by `.d2play.json` `scenario.clients.length` (or `1` when a bundle is
   * loaded without `scenario.clients`). Left `undefined` when no bundle is loaded.
   */
  readonly scenarioClientCount?: number
}

export interface TraceQuestEvidence {
  readonly questWords28: readonly ParsedQuestWordsSnapshot[]
  readonly questWords29: readonly ParsedQuestWordsSnapshot[]
  readonly questStatus5D: readonly ParsedQuestStatus5D[]
  readonly questItemState50: readonly ParsedQuestItemState50[]
  readonly questHistory52: readonly ParsedQuestHistory52[]
  readonly canGoToAct61: readonly ParsedCanGoToAct61[]
  readonly specialQuestEvent89: readonly ParsedSpecialQuestEvent89[]
  readonly loadAct03: readonly ParsedLoadAct03[]
  /** True when the player transitioned from an Act 1 level (`1..38`) to L40 Lut Gholein or received `S2C 0x03(act=1, areaId=40)` in F3+. */
  readonly act2ArrivalTransition: boolean
  readonly firstAct2ArrivalFrame: number | null
  /** True when the player transitioned from an Act 2 level (`40..74`) to L75 Kurast Docks or received `S2C 0x03(act=2, areaId=75)` in F3+. */
  readonly act3ArrivalTransition: boolean
  readonly firstAct3ArrivalFrame: number | null
  /** True when the player transitioned from an Act 3 level (`75..102`) to L103 Pandemonium Fortress or received `S2C 0x03(act=3, areaId=103)` in F3+. */
  readonly act4ArrivalTransition: boolean
  readonly firstAct4ArrivalFrame: number | null
  /** True when the player transitioned from an Act 4 level (`103..108`) to L109 Harrogath or received `S2C 0x03(act=4, areaId=109)` in F3+. */
  readonly act5ArrivalTransition: boolean
  readonly firstAct5ArrivalFrame: number | null
  /** True when `S2C 0x61 0x07` (Destruction's End game completion cinematic) was emitted in F3+. */
  readonly normalCompletion61: boolean
  readonly firstNormalCompletionFrame: number | null
  /** Sorted distinct quest item codes decoded from `S2C 0x9C` / `0x9D` packets in F3+. */
  readonly observedQuestItemCodes: readonly string[]
  /** Sorted distinct quest item codes removed (`action === 0x05`) in `S2C 0x9C` / `0x9D` in F3+. */
  readonly removedQuestItemCodes: readonly string[]
  /** Sorted distinct stat IDs observed in `S2C 0x1D`/`0x1E`/`0x1F` in F3+. */
  readonly observedStatUpdateIds: readonly number[]
  /** Sorted distinct `classId:mode` object states observed via `S2C 0x51` / `0x0E` in F3+. */
  readonly observedObjectModes: readonly string[]
  /**
   * Quest item codes picked up from the ground in F3+: an item unit whose FIRST F3+ item packet
   * puts it on the ground (`S2C 0x9C` action `0x00` AddToGround / `0x02` DropToGround / `0x03`
   * OnGround) and which the player later takes (`0x04` PutInContainer or `0x01` GroundToCursor).
   * Codes already stored in the `.d2s` are excluded. A pre-seeded item that is moved around starts
   * with a removal (`0x05`) or cursor packet, so it never qualifies.
   */
  readonly groundAcquiredQuestItemCodes: readonly string[]
  /**
   * Quest item codes created directly in a player container in F3+ (NPC hand-out via
   * `QUESTS_CreateItem` `0x6FC95DF0`, Horadric Cube output): an item unit whose FIRST F3+ item
   * packet is `S2C 0x9C` action `0x04` PutInContainer. Codes already stored in the `.d2s` are
   * excluded.
   */
  readonly grantedQuestItemCodes: readonly string[]
  /**
   * Quest item codes with a unit whose LAST F3+ item packet removes it from its container
   * (`action 0x05`) and that never shows up again: handed to an NPC, consumed, or transmuted.
   * On its own this cannot be told apart from an item left on the cursor at the end of the trace;
   * it is only used together with a hand-out, a transmute input or an accepted `C2S 0x20`.
   */
  readonly consumedQuestItemCodes: readonly string[]
  /**
   * Quest item codes used via an accepted (`rc === 0`) `C2S 0x20` UseInventoryItem on that exact
   * item unit, after which the unit is removed (`action 0x05`) and never shows up again
   * (`ITEMS_UseInventoryItem_6FCF9BF0` -> `ITEMS_ConsumeGridItemAndNotify9D_6FCF39B0`).
   */
  readonly usedQuestItemCodes: readonly string[]
  /** Sorted distinct quest scroll ids of accepted (`rc === 0`) `C2S 0x31` QuestMessage inputs in F3+. */
  readonly acceptedQuestScrollIds: readonly number[]
  /** Number of accepted (`rc === 0`) `C2S 0x4F` inputs with button `0x18` (Cube Transmute) in F3+. */
  readonly acceptedCubeTransmuteCount: number
  /**
   * Sorted distinct monster class ids seen dying or dead in `t1` in F3+ (`t1[2]` monster mode
   * `0` MONMODE_DEATH or `12` MONMODE_DEAD) after the same unit was seen in another mode.
   */
  readonly killedMonsterClassIds: readonly number[]
  /**
   * Sorted distinct `classId:from>to` object mode changes of one object unit in F3+ (`S2C 0x51`
   * assignment followed by `S2C 0x0E` state updates). Unlike `observedObjectModes`, an object that
   * is merely seen in some mode produces no entry.
   */
  readonly objectModeTransitions: readonly string[]
}

export interface TraceRecordingEvidence {
  readonly recordingName: string
  readonly framesScanned: number
  /** Scenario difficulty (`0` Normal, `1` Nightmare, `2` Hell). */
  readonly difficulty: 0 | 1 | 2
  /** Scenario `/players 1..8` count (`1..8`). */
  readonly playersX: number
  /**
   * Sorted distinct player `classId`s (`0..6`: Ama/Sor/Nec/Pal/Bar/Dru/Ass) observed in F3+
   * real-DLL `t0[1]` rows. Strictly from real-DLL F3+ trace frames (never spoofed from filenames).
   */
  readonly observedPlayerClassIds: readonly number[]
  /**
   * Primary player `classId` (`0..6`) observed in F3+ real-DLL `t0` row with `uid === 1`
   * (or the first observed F3+ `t0[1]` row if `uid === 1` is absent; `null` on empty traces).
   * Distinguishes active primary/SP class ownership from idle MP bystander clients.
   */
  readonly primaryPlayerClassId: PlayerCharClassId113c | null
  /**
   * True iff this trace is authoritatively multi-client: real-DLL trace header `clients >= 2`
   * (`d2oracle.c:2103`) AND/OR `>= 2` distinct client keys observed in F3+ `s2cPreByClient` /
   * `s2cByClient` / `s2cPostByClient`, cross-checked against `scenario.clients.length >= 2` when
   * a bundle is loaded. Never derived from distinct `t0[0]` unit IDs (which false-positive on SP
   * death corpses).
   */
  readonly isMultiClientTrace: boolean
  /**
   * Authoritative observed client count (`0` on empty trace, `1` on single-client traces including
   * SP corpse recordings, `>= 2` on verified multi-client traces).
   */
  readonly observedClientCount: number
  readonly levelIds: readonly number[]
  readonly rawMonsterClassIds: readonly number[]
  readonly selectedSkillIds: readonly number[]
  readonly castSkillIds: readonly number[]
  readonly totalSelectSkillPackets: number
  readonly totalCastSkillPackets: number
  readonly unattributedCastPackets: number
  /** Sorted distinct accepted (`rc === 0`) F3+ C2S opcodes observed in `in[]`. */
  readonly acceptedC2sOpcodes: readonly number[]
  /** Sorted distinct F3+ S2C opcodes observed across `s2cPre ∪ s2c ∪ s2cPost`. */
  readonly observedS2cOpcodes: readonly number[]
  readonly initialQuestWords: readonly number[] | null
  /** Lower-case item codes stored in the `.d2s` before frame 3, or `null` without a bundle. */
  readonly initialItemCodes: readonly string[] | null
  readonly quest: TraceQuestEvidence
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || (hex.length & 1) !== 0) return null
  const out = new Uint8Array(hex.length >>> 1)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) return null
    out[i] = byte
  }
  return out
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8)) & 0xffff
}

function readI16LE(bytes: Uint8Array, offset: number): number {
  const u = readU16LE(bytes, offset)
  return (u & 0x8000) !== 0 ? u - 0x10000 : u
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  )
}

/**
 * Decode `C2S 0x3C` (`SelectSkill`, 9B) per `D2Game.dll:0x6FCEF480` (`c2s-packet-113c.ts:1935-1938`):
 * `rawField = u32LE @+1`, `bLeft = rawField >>> 31`, `skillId = rawField & 0x7FFFFFFF`, `itemGuid = u32LE @+5`.
 */
export function parseC2S3CSelectSkillHex(hex: string): ParsedSelectSkill3C | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length !== 9 || bytes[0] !== 0x3c) return null
  const rawField = readU32LE(bytes, 1)
  const itemGuid = readU32LE(bytes, 5)
  const bLeft = rawField >>> 31
  const skillId = (rawField & 0x7fffffff) >>> 0
  return {
    hand: bLeft !== 0 ? 'left' : 'right',
    skillId,
    itemGuid,
  }
}

/** Decode `S2C 0x23` (`AssignSkill`, 13B, `D2Client.dll:0x6FB5C780`). */
export function parseS2C23AssignSkillHex(hex: string): ParsedAssignSkill23 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 13 || bytes[0] !== 0x23) return null
  const unitType = bytes[1]!
  const unitId = readU32LE(bytes, 2)
  const handByte = bytes[6]!
  const skillId = readU16LE(bytes, 7)
  const itemId = readU32LE(bytes, 9)
  return {
    unitType,
    unitId,
    hand: handByte === 0 ? 'right' : 'left',
    skillId,
    itemId,
  }
}

/** Decode `S2C 0x28` (`QuestInfo`, 103B: 48 × u16LE player quest words at bytes `7..102`). */
export function parseS2C28QuestInfoHex(hex: string, frame: number): ParsedQuestWordsSnapshot | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 103 || bytes[0] !== 0x28) return null
  const words: number[] = []
  for (let w = 0; w < 48; w++) {
    words.push(readU16LE(bytes, 7 + w * 2))
  }
  return { frame, source: 0x28, words }
}

/** Decode `S2C 0x29` (`GameQuestLog`, 97B: 48 × u16LE game quest words at bytes `1..96`). */
export function parseS2C29GameQuestLogHex(hex: string, frame: number): ParsedQuestWordsSnapshot | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 97 || bytes[0] !== 0x29) return null
  const words: number[] = []
  for (let w = 0; w < 48; w++) {
    words.push(readU16LE(bytes, 1 + w * 2))
  }
  return { frame, source: 0x29, words }
}

/** Decode `S2C 0x5D` (`QuestStatus`, 6B: `(questId, alertFlags, filterStatus, i16LE extra)`). */
export function parseS2C5DQuestStatusHex(hex: string, frame: number): ParsedQuestStatus5D | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 6 || bytes[0] !== 0x5d) return null
  return {
    frame,
    questId: bytes[1]!,
    alertFlags: bytes[2]!,
    filterStatus: bytes[3]!,
    extra: readI16LE(bytes, 4),
  }
}

/** Decode `S2C 0x50` (`QuestItemState`, 15B: `u16LE questId @+1` + 6 × `u16LE` words `@+3..+14`). */
export function parseS2C50QuestItemStateHex(hex: string, frame: number): ParsedQuestItemState50 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 15 || bytes[0] !== 0x50) return null
  const questId = readU16LE(bytes, 1)
  const words: number[] = []
  for (let i = 0; i < 6; i++) {
    words.push(readU16LE(bytes, 3 + i * 2))
  }
  return { frame, questId, words }
}

/** Decode `S2C 0x52` (`QuestHistory`, 42B: 41 × `u8` status bytes `@+1..+41`). */
export function parseS2C52QuestHistoryHex(hex: string, frame: number): ParsedQuestHistory52 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 42 || bytes[0] !== 0x52) return null
  const statusBytes: number[] = []
  for (let i = 0; i < 41; i++) {
    statusBytes.push(bytes[1 + i]!)
  }
  return { frame, statusBytes }
}

/** Decode `S2C 0x61` (`CanGoToAct`, 2B: `u8 act @+1`). */
export function parseS2C61CanGoToActHex(hex: string, frame: number): ParsedCanGoToAct61 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 2 || bytes[0] !== 0x61) return null
  return { frame, act: bytes[1]! }
}

/** Decode `S2C 0x89` (`SpecialQuestEvent`, 2B: `u8 specialEventId @+1`). */
export function parseS2C89SpecialQuestEventHex(
  hex: string,
  frame: number,
): ParsedSpecialQuestEvent89 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 2 || bytes[0] !== 0x89) return null
  return { frame, specialEventId: bytes[1]! }
}

/** Decode `S2C 0x03` (`LoadAct`, 12B: `u8 act @+1, u32LE mapSeed @+2, u16LE areaId @+6, u32LE objectSeed @+8`). */
export function parseS2C03LoadActHex(hex: string, frame: number): ParsedLoadAct03 | null {
  const bytes = hexToBytes(hex)
  if (bytes === null || bytes.length < 12 || bytes[0] !== 0x03) return null
  return {
    frame,
    act: bytes[1]!,
    mapSeed: readU32LE(bytes, 2),
    areaId: readU16LE(bytes, 6),
    objectSeed: readU32LE(bytes, 8),
  }
}

function sortNumsAsc(values: Iterable<number>): number[] {
  return [...values].sort((a, b) => a - b)
}

function extractInEntry(
  entry: unknown,
): { readonly rc: number; readonly hex: string; readonly clientId: number } | null {
  if (Array.isArray(entry) && entry.length >= 2) {
    const rc = entry[0]
    const hex = entry[1]
    const rawCid = entry.length >= 3 ? entry[2] : 1
    const clientId =
      typeof rawCid === 'number' && Number.isInteger(rawCid) && rawCid >= 1 ? rawCid : 1
    if (typeof rc === 'number' && typeof hex === 'string') {
      return { rc, hex, clientId }
    }
    return null
  }
  if (typeof entry === 'object' && entry !== null) {
    const rec = entry as Record<string, unknown>
    const rawCid = rec.clientId
    const clientId =
      typeof rawCid === 'number' && Number.isInteger(rawCid) && rawCid >= 1 ? rawCid : 1
    if (typeof rec.rc === 'number' && typeof rec.hex === 'string') {
      return { rc: rec.rc, hex: rec.hex, clientId }
    }
  }
  return null
}

/**
 * Multi-client (`#2107`) S2C row aggregation helper: flattens both single-client arrays
 * (`s2cPre`, `s2c`, `s2cPost`) and multi-client per-client maps (`s2cPreByClient`, `s2cByClient`,
 * `s2cPostByClient`) in deterministic clientId order.
 */
function collectAllRowS2cPackets(row: {
  readonly s2cPre?: unknown
  readonly s2c?: unknown
  readonly s2cPost?: unknown
  readonly s2cPreByClient?: unknown
  readonly s2cByClient?: unknown
  readonly s2cPostByClient?: unknown
}): unknown[] {
  const out: unknown[] = []
  const appendPhase = (singleArr: unknown, mapObj: unknown): void => {
    if (typeof mapObj === 'object' && mapObj !== null && !Array.isArray(mapObj)) {
      const keys = Object.keys(mapObj as Record<string, unknown>).sort(
        (a, b) => Number(a) - Number(b),
      )
      for (const k of keys) {
        const arr = (mapObj as Record<string, unknown>)[k]
        if (Array.isArray(arr)) out.push(...arr)
      }
      return
    }
    if (Array.isArray(singleArr)) out.push(...singleArr)
  }
  appendPhase(row.s2cPre, row.s2cPreByClient)
  appendPhase(row.s2c, row.s2cByClient)
  appendPhase(row.s2cPost, row.s2cPostByClient)
  return out
}

function collectInFrameRowS2cByClient(row: {
  readonly s2c?: unknown
  readonly s2cByClient?: unknown
}): Array<{ readonly clientId: number; readonly hex: string }> {
  const out: Array<{ readonly clientId: number; readonly hex: string }> = []
  if (typeof row.s2cByClient === 'object' && row.s2cByClient !== null && !Array.isArray(row.s2cByClient)) {
    const keys = Object.keys(row.s2cByClient as Record<string, unknown>).sort(
      (a, b) => Number(a) - Number(b),
    )
    for (const k of keys) {
      const cid = Number.parseInt(k, 10)
      if (!Number.isInteger(cid) || cid < 1) continue
      const arr = (row.s2cByClient as Record<string, unknown>)[k]
      if (!Array.isArray(arr)) continue
      for (const rawHex of arr) {
        if (typeof rawHex === 'string') out.push({ clientId: cid, hex: rawHex })
      }
    }
    return out
  }
  if (Array.isArray(row.s2c)) {
    for (const rawHex of row.s2c) {
      if (typeof rawHex === 'string') out.push({ clientId: 1, hex: rawHex })
    }
  }
  return out
}

const TRACKED_QUEST_ITEM_CODES: ReadonlySet<string> = new Set([
  'ass',
  'box',
  'msf',
  'vip',
  'hst',
  'j34',
  'g34',
  'xyz',
  'g33',
  'qey',
  'qbr',
  'qhr',
  'qf1',
  'qf2',
  'bbb',
  'hfh',
  'mss',
  'ice',
  'tr2',
  'leg',
  'tbk',
])

/** `S2C 0x9C` / `0x9D` item actions (`src/netproto/d2gs/items/item-types.ts` `resolveItemContainer`). */
const ITEM_ACTION_GROUND_TO_CURSOR_113C = 0x01
const ITEM_ACTION_PUT_IN_CONTAINER_113C = 0x04
const ITEM_ACTION_REMOVE_FROM_CONTAINER_113C = 0x05
/** `0x00` AddToGround, `0x02` DropToGround, `0x03` OnGround. */
const ITEM_ACTIONS_GROUND_ORIGIN_113C: ReadonlySet<number> = new Set([0x00, 0x02, 0x03])
/** Monster modes in `t1[2]`: `0` = MONMODE_DEATH (dying), `12` = MONMODE_DEAD (corpse). */
const MONMODE_DEATH_113C = 0
const MONMODE_DEAD_113C = 12

let cachedItemDataTables: ItemDataTables | null = null
function getCached113cItemDataTables(): ItemDataTables {
  if (cachedItemDataTables === null) {
    cachedItemDataTables = getDefault113cItemDataTables()
  }
  return cachedItemDataTables
}

/**
 * Extract raw F3+ DLL-trace evidence (levels, monster class IDs, skill selections/casts, and S2C
 * quest packets) from an uncompressed `d2oracle/1` NDJSON trace source (`string`, `Buffer`,
 * `Uint8Array`, or `Iterable<string>`).
 */
export function extractTraceEvidence(
  ndjsonSource: NdjsonLineSource,
  recordingName: string,
  initial?: TraceInitialState,
): TraceRecordingEvidence {
  const levelSet = new Set<number>()
  const playerClassIdSet = new Set<number>()
  let primaryPlayerClassId: PlayerCharClassId113c | null = null
  let firstObservedPlayerClassId: PlayerCharClassId113c | null = null
  const s2cClientIdSet = new Set<number>()
  let headerClientCount = 0
  const monsterSet = new Set<number>()
  const selectedSkillSet = new Set<number>()
  const castSkillSet = new Set<number>()
  const acceptedC2sOpcodeSet = new Set<number>()
  const observedS2cOpcodeSet = new Set<number>()

  const questWords28: ParsedQuestWordsSnapshot[] = []
  const questWords29: ParsedQuestWordsSnapshot[] = []
  const questStatus5D: ParsedQuestStatus5D[] = []
  const questItemState50: ParsedQuestItemState50[] = []
  const questHistory52: ParsedQuestHistory52[] = []
  const canGoToAct61: ParsedCanGoToAct61[] = []
  const specialQuestEvent89: ParsedSpecialQuestEvent89[] = []
  const loadAct03: ParsedLoadAct03[] = []
  const observedQuestItemSet = new Set<string>()
  const removedQuestItemSet = new Set<string>()
  const observedStatUpdateSet = new Set<number>()
  const observedObjectModeSet = new Set<string>()
  const objectClassByUnitId = new Map<number, number>()
  const objectModeByUnitId = new Map<number, number>()
  const objectModeTransitionSet = new Set<string>()
  // Per item unit: code plus the chronological list of F3+ item packet actions.
  const questItemUnits = new Map<number, { code: string; actions: number[]; frames: number[] }>()
  const acceptedUseItemInputs: { readonly frame: number; readonly itemUnitId: number }[] = []
  const acceptedQuestScrollIdSet = new Set<number>()
  let acceptedCubeTransmuteCount = 0
  const monsterLastModeByUnitId = new Map<number, number>()
  const killedMonsterClassSet = new Set<number>()
  const initialItemCodeSet: ReadonlySet<string> | null =
    initial?.initialItemCodes !== undefined && initial.initialItemCodes !== null
      ? new Set(initial.initialItemCodes.map((c) => c.trim().toLowerCase()))
      : null

  const activeLeftSkillByClient = new Map<number, number | null>([
    [1, initial?.initialLeftSkill !== undefined ? initial.initialLeftSkill : null],
  ])
  const activeRightSkillByClient = new Map<number, number | null>([
    [1, initial?.initialRightSkill !== undefined ? initial.initialRightSkill : null],
  ])

  let framesScanned = 0
  let totalSelectSkillPackets = 0
  let totalCastSkillPackets = 0
  let unattributedCastPackets = 0
  let sawAct1LevelBeforeAct2 = false
  let act2ArrivalTransition = false
  let firstAct2ArrivalFrame: number | null = null
  let sawAct2LevelBeforeAct3 = false
  let act3ArrivalTransition = false
  let firstAct3ArrivalFrame: number | null = null
  let sawAct3LevelBeforeAct4 = false
  let act4ArrivalTransition = false
  let firstAct4ArrivalFrame: number | null = null
  let sawAct4LevelBeforeAct5 = false
  let act5ArrivalTransition = false
  let firstAct5ArrivalFrame: number | null = null
  let normalCompletion61 = false
  let firstNormalCompletionFrame: number | null = null

  for (const rawLine of iterNdjsonLines(ndjsonSource)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const row = JSON.parse(line) as {
      readonly schema?: unknown
      readonly clients?: unknown
      readonly frame?: unknown
      readonly t0?: unknown
      readonly t1?: unknown
      readonly in?: unknown
      readonly s2cPre?: unknown
      readonly s2c?: unknown
      readonly s2cPost?: unknown
      readonly s2cPreByClient?: unknown
      readonly s2cByClient?: unknown
      readonly s2cPostByClient?: unknown
    }
    if (row.schema !== undefined) {
      if (
        typeof row.clients === 'number' &&
        Number.isInteger(row.clients) &&
        row.clients >= 1
      ) {
        headerClientCount = Math.max(headerClientCount, row.clients)
      }
      continue
    }
    if (typeof row.frame !== 'number' || !Number.isInteger(row.frame)) continue
    const frame = row.frame
    if (frame < PARITY_METRICS_FIRST_FRAME) continue

    framesScanned += 1

    // 1. Player class IDs (`t0[1]`) and levels (`t0[7]`) from F3+ player rows
    if (Array.isArray(row.t0)) {
      for (const playerRow of row.t0) {
        if (!Array.isArray(playerRow) || playerRow.length <= 1) continue
        const playerClassId = playerRow[1]
        if (
          typeof playerClassId === 'number' &&
          Number.isInteger(playerClassId) &&
          playerClassId >= 0 &&
          playerClassId <= 6
        ) {
          playerClassIdSet.add(playerClassId)
          const cls = playerClassId as PlayerCharClassId113c
          if (firstObservedPlayerClassId === null) {
            firstObservedPlayerClassId = cls
          }
          if (primaryPlayerClassId === null && playerRow[0] === 1) {
            primaryPlayerClassId = cls
          }
        }
        if (playerRow.length <= 7) continue
        const areaId = playerRow[7]
        if (typeof areaId === 'number' && Number.isInteger(areaId) && areaId >= 1) {
          levelSet.add(areaId)
          if (areaId >= ACT1_NORMAL_MIN_LEVEL_ID && areaId <= ACT1_NORMAL_MAX_LEVEL_ID) {
            sawAct1LevelBeforeAct2 = true
          } else if (areaId === ACT2_TOWN_LEVEL_ID && sawAct1LevelBeforeAct2) {
            act2ArrivalTransition = true
            if (firstAct2ArrivalFrame === null) firstAct2ArrivalFrame = frame
          }
          if (areaId >= 40 && areaId <= 74) {
            sawAct2LevelBeforeAct3 = true
          } else if (areaId === ACT3_TOWN_LEVEL_ID && sawAct2LevelBeforeAct3) {
            act3ArrivalTransition = true
            if (firstAct3ArrivalFrame === null) firstAct3ArrivalFrame = frame
          }
          if (areaId >= 75 && areaId <= 102) {
            sawAct3LevelBeforeAct4 = true
          } else if (areaId === ACT4_TOWN_LEVEL_ID && sawAct3LevelBeforeAct4) {
            act4ArrivalTransition = true
            if (firstAct4ArrivalFrame === null) firstAct4ArrivalFrame = frame
          }
          if (areaId >= 103 && areaId <= 108) {
            sawAct4LevelBeforeAct5 = true
          } else if (areaId === ACT5_TOWN_LEVEL_ID && sawAct4LevelBeforeAct5) {
            act5ArrivalTransition = true
            if (firstAct5ArrivalFrame === null) firstAct5ArrivalFrame = frame
          }
        }
      }
    }

    // 1b. Authoritative per-client S2C map keys (`s2cPreByClient` / `s2cByClient` / `s2cPostByClient`)
    //     for F3+ multi-client detection without `t0[0]` corpse false positives.
    for (const byClient of [row.s2cPreByClient, row.s2cByClient, row.s2cPostByClient]) {
      if (typeof byClient === 'object' && byClient !== null && !Array.isArray(byClient)) {
        for (const [k, arr] of Object.entries(byClient as Record<string, unknown>)) {
          if (!Array.isArray(arr)) continue
          const cid = Number.parseInt(k, 10)
          if (Number.isInteger(cid) && cid >= 1 && String(cid) === k) {
            s2cClientIdSet.add(cid)
          }
        }
      }
    }

    // 2. Monster class IDs from `t1[1]` (NPC filtering applied at aggregation against MonStats.txt)
    if (Array.isArray(row.t1)) {
      for (const monRow of row.t1) {
        if (!Array.isArray(monRow) || monRow.length <= 1) continue
        const classId = monRow[1]
        if (typeof classId === 'number' && Number.isInteger(classId) && classId >= 0) {
          monsterSet.add(classId)
          const unitId = monRow[0]
          const mode = monRow[2]
          if (typeof unitId === 'number' && typeof mode === 'number') {
            const prevMode = monsterLastModeByUnitId.get(unitId)
            const isDeadMode = mode === MONMODE_DEATH_113C || mode === MONMODE_DEAD_113C
            const wasAlive =
              prevMode !== undefined &&
              prevMode !== MONMODE_DEATH_113C &&
              prevMode !== MONMODE_DEAD_113C
            if (isDeadMode && wasAlive) {
              killedMonsterClassSet.add(classId)
            }
            monsterLastModeByUnitId.set(unitId, mode)
          }
        }
      }
    }

    // 2b. Per-client pre-frame `S2C 0x23` (`AssignSkill`, e.g. peer joinFrame `C2S 0x6B` sync)
    //     runs in `p_RecvPackets()` BEFORE `on_pre_frame` C2S inputs (`row.in`), so update
    //     hand-skill trackers prior to Step 3 attribution.
    if (
      typeof row.s2cPreByClient === 'object' &&
      row.s2cPreByClient !== null &&
      !Array.isArray(row.s2cPreByClient)
    ) {
      for (const [k, arr] of Object.entries(row.s2cPreByClient as Record<string, unknown>)) {
        const cid = Number.parseInt(k, 10)
        if (!Number.isInteger(cid) || cid < 1 || !Array.isArray(arr)) continue
        for (const rawHex of arr) {
          if (typeof rawHex !== 'string' || !rawHex.startsWith('23')) continue
          const assign = parseS2C23AssignSkillHex(rawHex)
          if (assign !== null && assign.unitType === 0) {
            if (assign.hand === 'left') activeLeftSkillByClient.set(cid, assign.skillId)
            else activeRightSkillByClient.set(cid, assign.skillId)
          }
        }
      }
    }

    // 3. C2S skill selections (`0x3C`) and casts (`0x05..0x0A`, `0x0C..0x11`) with `rc === 0`
    //    `d2oracle.c` dispatches `in` in `on_pre_frame` before S2C packets are logged for this frame.
    if (Array.isArray(row.in)) {
      for (const rawIn of row.in) {
        const parsedIn = extractInEntry(rawIn)
        if (parsedIn === null || parsedIn.rc !== 0) continue
        if (parsedIn.hex.length < 2) continue
        const op = Number.parseInt(parsedIn.hex.slice(0, 2), 16)
        if (Number.isNaN(op)) continue
        acceptedC2sOpcodeSet.add(op)

        if (op === 0x3c) {
          const sel = parseC2S3CSelectSkillHex(parsedIn.hex)
          if (sel !== null) {
            totalSelectSkillPackets += 1
            selectedSkillSet.add(sel.skillId)
            if (sel.hand === 'left') {
              activeLeftSkillByClient.set(parsedIn.clientId, sel.skillId)
            } else {
              activeRightSkillByClient.set(parsedIn.clientId, sel.skillId)
            }
          }
        } else if (LEFT_SKILL_CAST_OPCODES.has(op)) {
          totalCastSkillPackets += 1
          const activeLeft = activeLeftSkillByClient.get(parsedIn.clientId) ?? null
          if (activeLeft !== null) {
            castSkillSet.add(activeLeft)
          } else {
            unattributedCastPackets += 1
          }
        } else if (RIGHT_SKILL_CAST_OPCODES.has(op)) {
          totalCastSkillPackets += 1
          const activeRight = activeRightSkillByClient.get(parsedIn.clientId) ?? null
          if (activeRight !== null) {
            castSkillSet.add(activeRight)
          } else {
            unattributedCastPackets += 1
          }
        } else if (op === 0x20 || op === 0x31 || op === 0x4f) {
          const inBytes = hexToBytes(parsedIn.hex)
          if (inBytes === null) continue
          if (op === 0x20 && inBytes.length === 13) {
            // `C2S 0x20` UseInventoryItem: [0x20, u32LE itemUnitId, u32LE x, u32LE y]
            acceptedUseItemInputs.push({ frame, itemUnitId: readU32LE(inBytes, 1) })
          } else if (op === 0x31 && inBytes.length === 9) {
            // `C2S 0x31` QuestMessage: [0x31, u32LE targetGuid, u32LE scrollId]
            acceptedQuestScrollIdSet.add(readU32LE(inBytes, 5))
          } else if (op === 0x4f && inBytes.length === 7 && readU16LE(inBytes, 1) === 0x18) {
            // `C2S 0x4F` TradeButton: [0x4F, u16LE buttonId, u16LE goldHi, u16LE goldLo]; 0x18 = Transmute
            acceptedCubeTransmuteCount += 1
          }
        }
      }
    }

    // 4a. Observable F3+ S2C opcodes across all `#2098` & `#2107` phase buckets
    // (`s2cPre ∪ s2c ∪ s2cPost` or `s2cPreByClient ∪ s2cByClient ∪ s2cPostByClient`)
    const allRowS2c = collectAllRowS2cPackets(row)
    for (const rawHex of allRowS2c) {
      if (typeof rawHex !== 'string' || rawHex.length < 2) continue
      const op = Number.parseInt(rawHex.slice(0, 2), 16)
      if (!Number.isNaN(op)) observedS2cOpcodeSet.add(op)
    }

    // 4b. S2C quest packets + S2C `0x23` (`AssignSkill`) hand tracker + `0x03` (`LoadAct`)
    const inFrameS2cEntries = collectInFrameRowS2cByClient(row)
    if (inFrameS2cEntries.length > 0) {
      for (const { clientId: pktClientId, hex: rawHex } of inFrameS2cEntries) {
        if (rawHex.length < 2) continue
        const op = Number.parseInt(rawHex.slice(0, 2), 16)
        if (Number.isNaN(op)) continue

        if (op === 0x23) {
          const assign = parseS2C23AssignSkillHex(rawHex)
          if (assign !== null && assign.unitType === 0) {
            if (assign.hand === 'left') activeLeftSkillByClient.set(pktClientId, assign.skillId)
            else activeRightSkillByClient.set(pktClientId, assign.skillId)
          }
        } else if (op === 0x28) {
          const snap = parseS2C28QuestInfoHex(rawHex, frame)
          if (snap !== null) questWords28.push(snap)
        } else if (op === 0x29) {
          const snap = parseS2C29GameQuestLogHex(rawHex, frame)
          if (snap !== null) questWords29.push(snap)
        } else if (op === 0x5d) {
          const qs = parseS2C5DQuestStatusHex(rawHex, frame)
          if (qs !== null) questStatus5D.push(qs)
        } else if (op === 0x50) {
          const qi = parseS2C50QuestItemStateHex(rawHex, frame)
          if (qi !== null) questItemState50.push(qi)
        } else if (op === 0x52) {
          const qh = parseS2C52QuestHistoryHex(rawHex, frame)
          if (qh !== null) questHistory52.push(qh)
        } else if (op === 0x61) {
          const cg = parseS2C61CanGoToActHex(rawHex, frame)
          if (cg !== null) {
            canGoToAct61.push(cg)
            if (cg.act === 7) {
              normalCompletion61 = true
              if (firstNormalCompletionFrame === null) firstNormalCompletionFrame = frame
            }
          }
        } else if (op === 0x89) {
          const se = parseS2C89SpecialQuestEventHex(rawHex, frame)
          if (se !== null) specialQuestEvent89.push(se)
        } else if (op === 0x03) {
          const la = parseS2C03LoadActHex(rawHex, frame)
          if (la !== null) {
            loadAct03.push(la)
            if (la.act === 1 && la.areaId === ACT2_TOWN_LEVEL_ID) {
              act2ArrivalTransition = true
              if (firstAct2ArrivalFrame === null) firstAct2ArrivalFrame = frame
            } else if (la.act === 2 && la.areaId === ACT3_TOWN_LEVEL_ID) {
              act3ArrivalTransition = true
              if (firstAct3ArrivalFrame === null) firstAct3ArrivalFrame = frame
            } else if (la.act === 3 && la.areaId === ACT4_TOWN_LEVEL_ID) {
              act4ArrivalTransition = true
              if (firstAct4ArrivalFrame === null) firstAct4ArrivalFrame = frame
            } else if (la.act === 4 && la.areaId === ACT5_TOWN_LEVEL_ID) {
              act5ArrivalTransition = true
              if (firstAct5ArrivalFrame === null) firstAct5ArrivalFrame = frame
            }
          }
        } else if (op === 0x1d || op === 0x1e || op === 0x1f) {
          const bytes = hexToBytes(rawHex)
          if (bytes !== null && bytes.length >= 3) {
            observedStatUpdateSet.add(bytes[1]!)
          }
        } else if (op === 0x51) {
          const bytes = hexToBytes(rawHex)
          if (bytes !== null && bytes.length >= 14 && bytes[1] === 2) {
            const unitId = readU32LE(bytes, 2)
            const classId = readU16LE(bytes, 6)
            const mode = bytes[12]!
            objectClassByUnitId.set(unitId, classId)
            observedObjectModeSet.add(`${String(classId)}:${String(mode)}`)
            const prevMode = objectModeByUnitId.get(unitId)
            if (prevMode !== undefined && prevMode !== mode) {
              objectModeTransitionSet.add(`${String(classId)}:${String(prevMode)}>${String(mode)}`)
            }
            objectModeByUnitId.set(unitId, mode)
          }
        } else if (op === 0x0e) {
          const bytes = hexToBytes(rawHex)
          if (bytes !== null && bytes.length >= 12 && bytes[1] === 2) {
            const unitId = readU32LE(bytes, 2)
            const mode = bytes[7]!
            const classId = objectClassByUnitId.get(unitId)
            if (classId !== undefined) {
              observedObjectModeSet.add(`${String(classId)}:${String(mode)}`)
              const prevMode = objectModeByUnitId.get(unitId)
              if (prevMode !== undefined && prevMode !== mode) {
                objectModeTransitionSet.add(
                  `${String(classId)}:${String(prevMode)}>${String(mode)}`,
                )
              }
              objectModeByUnitId.set(unitId, mode)
            }
          }
        } else if (op === 0x9c || op === 0x9d) {
          const bytes = hexToBytes(rawHex)
          if (bytes !== null && bytes.length >= (op === 0x9c ? 8 : 13) && bytes[2] === bytes.length) {
            try {
              const item = decodeD2gsItemPacket(bytes, getCached113cItemDataTables())
              const code = item.code.trim().toLowerCase()
              if (TRACKED_QUEST_ITEM_CODES.has(code)) {
                observedQuestItemSet.add(code)
                if (item.action === 0x05) {
                  removedQuestItemSet.add(code)
                }
                const unit = questItemUnits.get(item.id)
                if (unit === undefined) {
                  questItemUnits.set(item.id, { code, actions: [item.action], frames: [frame] })
                } else {
                  unit.actions.push(item.action)
                  unit.frames.push(frame)
                }
              }
            } catch {
              // Ignore synthetic/non-quest item packets that fail full bitstream decode.
            }
          }
        }
      }
    }
  }

  // Derive per-code quest item evidence from each item unit's own packet history.
  const groundAcquiredSet = new Set<string>()
  const grantedSet = new Set<string>()
  const consumedSet = new Set<string>()
  const usedSet = new Set<string>()
  for (const [itemUnitId, unit] of questItemUnits) {
    const seededBySave = initialItemCodeSet !== null && initialItemCodeSet.has(unit.code)
    const first = unit.actions[0]!
    const last = unit.actions[unit.actions.length - 1]!
    if (!seededBySave) {
      if (ITEM_ACTIONS_GROUND_ORIGIN_113C.has(first)) {
        const pickedUp = unit.actions
          .slice(1)
          .some((a) => a === ITEM_ACTION_PUT_IN_CONTAINER_113C || a === ITEM_ACTION_GROUND_TO_CURSOR_113C)
        if (pickedUp) groundAcquiredSet.add(unit.code)
      } else if (first === ITEM_ACTION_PUT_IN_CONTAINER_113C) {
        grantedSet.add(unit.code)
      }
    }
    if (last === ITEM_ACTION_REMOVE_FROM_CONTAINER_113C) {
      consumedSet.add(unit.code)
      const lastFrame = unit.frames[unit.frames.length - 1]!
      const usedByInput = acceptedUseItemInputs.some(
        (u) => u.itemUnitId === itemUnitId && u.frame <= lastFrame,
      )
      if (usedByInput) usedSet.add(unit.code)
    }
  }

  const difficulty: 0 | 1 | 2 =
    initial?.difficulty === 1 || initial?.difficulty === 2 ? initial.difficulty : 0
  const rawPlayersX = initial?.playersX
  const playersX =
    typeof rawPlayersX === 'number' &&
    Number.isInteger(rawPlayersX) &&
    rawPlayersX >= 1 &&
    rawPlayersX <= 8
      ? rawPlayersX
      : 1

  const rawTraceClientCount = Math.max(headerClientCount, s2cClientIdSet.size)
  const traceHasMultiClientEvidence =
    framesScanned > 0 && (headerClientCount >= 2 || s2cClientIdSet.size >= 2)
  const bundleAllowsMultiClient =
    initial?.scenarioClientCount === undefined || initial.scenarioClientCount >= 2
  const isMultiClientTrace = traceHasMultiClientEvidence && bundleAllowsMultiClient
  const observedClientCount = isMultiClientTrace
    ? rawTraceClientCount
    : framesScanned > 0
      ? 1
      : 0

  return {
    recordingName,
    framesScanned,
    difficulty,
    playersX,
    observedPlayerClassIds: sortNumsAsc(playerClassIdSet),
    primaryPlayerClassId: primaryPlayerClassId ?? firstObservedPlayerClassId,
    isMultiClientTrace,
    observedClientCount,
    levelIds: sortNumsAsc(levelSet),
    rawMonsterClassIds: sortNumsAsc(monsterSet),
    selectedSkillIds: sortNumsAsc(selectedSkillSet),
    castSkillIds: sortNumsAsc(castSkillSet),
    totalSelectSkillPackets,
    totalCastSkillPackets,
    unattributedCastPackets,
    acceptedC2sOpcodes: sortNumsAsc(acceptedC2sOpcodeSet),
    observedS2cOpcodes: sortNumsAsc(observedS2cOpcodeSet),
    initialQuestWords:
      initial?.initialQuestWords !== undefined && initial.initialQuestWords !== null
        ? [...initial.initialQuestWords]
        : null,
    initialItemCodes: initialItemCodeSet !== null ? [...initialItemCodeSet].sort() : null,
    quest: {
      questWords28,
      questWords29,
      questStatus5D,
      questItemState50,
      questHistory52,
      canGoToAct61,
      specialQuestEvent89,
      loadAct03,
      act2ArrivalTransition,
      firstAct2ArrivalFrame,
      act3ArrivalTransition,
      firstAct3ArrivalFrame,
      act4ArrivalTransition,
      firstAct4ArrivalFrame,
      act5ArrivalTransition,
      firstAct5ArrivalFrame,
      normalCompletion61,
      firstNormalCompletionFrame,
      observedQuestItemCodes: [...observedQuestItemSet].sort(),
      removedQuestItemCodes: [...removedQuestItemSet].sort(),
      observedStatUpdateIds: sortNumsAsc(observedStatUpdateSet),
      observedObjectModes: [...observedObjectModeSet].sort(),
      groundAcquiredQuestItemCodes: [...groundAcquiredSet].sort(),
      grantedQuestItemCodes: [...grantedSet].sort(),
      consumedQuestItemCodes: [...consumedSet].sort(),
      usedQuestItemCodes: [...usedSet].sort(),
      acceptedQuestScrollIds: sortNumsAsc(acceptedQuestScrollIdSet),
      acceptedCubeTransmuteCount,
      killedMonsterClassIds: sortNumsAsc(killedMonsterClassSet),
      objectModeTransitions: [...objectModeTransitionSet].sort(),
    },
  }
}

/**
 * Load initial `.d2s` quest words and active left/right skills from `<dir>/<name>.d2play.json`
 * when present. Fails loudly if a present `.d2play.json` is corrupt.
 */
export function loadInitialStateFromBundle(dir: string, name: string): TraceInitialState {
  const bundlePath = join(dir, `${name}.d2play.json`)
  if (!existsSync(bundlePath)) {
    return {}
  }
  const parsed = JSON.parse(readFileSync(bundlePath, 'utf8')) as {
    readonly d2sBase64?: unknown
    readonly scenario?: {
      readonly difficulty?: unknown
      readonly playersX?: unknown
      readonly clients?: unknown
    }
  }
  if (typeof parsed.d2sBase64 !== 'string' || parsed.d2sBase64.length === 0) {
    throw new Error(`Recording bundle ${bundlePath} is missing d2sBase64`)
  }
  const d2sBytes = new Uint8Array(Buffer.from(parsed.d2sBase64, 'base64'))
  const save = readD2sSave113c(d2sBytes)
  const diffRaw = parsed.scenario?.difficulty
  const diff: 0 | 1 | 2 = diffRaw === 1 || diffRaw === 2 ? diffRaw : 0
  const rawPlayersX = parsed.scenario?.playersX
  const playersX =
    typeof rawPlayersX === 'number' &&
    Number.isInteger(rawPlayersX) &&
    rawPlayersX >= 1 &&
    rawPlayersX <= 8
      ? rawPlayersX
      : 1
  const scenarioClientCount =
    Array.isArray(parsed.scenario?.clients) && parsed.scenario.clients.length >= 1
      ? parsed.scenario.clients.length
      : 1
  const questWords = Array.from(save.quests[diff]!)
  const activeWep = save.activeWeapon === 1 ? 1 : 0
  const initialLeftSkill =
    activeWep === 1 ? save.leftRightSkills[2] : save.leftRightSkills[0]
  const initialRightSkill =
    activeWep === 1 ? save.leftRightSkills[3] : save.leftRightSkills[1]
  const initialItemCodes = [
    ...new Set(save.items.map((it) => it.code.trim().toLowerCase())),
  ].sort()
  return {
    initialQuestWords: questWords,
    initialItemCodes,
    initialLeftSkill: Number.isInteger(initialLeftSkill) ? initialLeftSkill : null,
    initialRightSkill: Number.isInteger(initialRightSkill) ? initialRightSkill : null,
    difficulty: diff,
    playersX,
    scenarioClientCount,
  }
}

// ============================================================================
// Quest Milestone & Full-Chain Evaluation (Option A — S2C Packet Evidence)
// ============================================================================

export type QuestMilestoneEvidenceKind =
  | 'word-bitmask'
  | 'word-bitmask+decode-proof'
  | 'word-bitmask+act2-arrival'
  | 'act2-arrival'
  | 'word-bitmask+act-arrival'
  | 'act-arrival'
  | 'word-bitmask+special-event'
  | 'special-event'
  | 'word-bitmask-clear'
  | 'item-evidence'
  | 'status-evidence'
  | 'npc-scroll-evidence'
  | 'encounter-evidence'
  | 'completion-61-07'
  | 'word-bitmask+completion-61-07'

export interface QuestMilestoneVerification {
  readonly milestoneId: string
  readonly questCode: string
  readonly questWordIndex: number
  readonly requiredBitsMask: number
  readonly description: string
  readonly verified: boolean
  readonly verifiedByRecordings: readonly string[]
  readonly evidenceKinds: readonly QuestMilestoneEvidenceKind[]
}

export interface QuestChainVerification {
  readonly questCode: string
  readonly actScope?: ActScope
  readonly goal: string
  readonly title: string
  readonly totalMilestones: number
  readonly verifiedMilestones: number
  readonly fullyVerified: boolean
  readonly milestones: readonly QuestMilestoneVerification[]
}

export interface CatalogQuestChainDef {
  readonly questCode: string
  readonly actScope?: ActScope
  readonly goal: string
  readonly title: string
  readonly milestones: readonly QuestMilestoneDefinition[]
}

/** A quest milestone definition: the catalog expectation plus the status of its mask. */
export interface QuestMilestoneDefinition extends Act1QuestMilestoneExpectation {
  /**
   * `true` when `requiredBitsMask` is an unsourced placeholder (see
   * `UNSOURCED_QUEST_MILESTONE_IDS`): the value only satisfies the non-zero schema rule and is
   * never evidence of the milestone.
   */
  readonly maskUnsourced?: true
}

const QUEST_GOAL_TO_CODE: ReadonlyMap<string, string> = new Map([
  ['quest-a1q1-den-of-evil', 'A1Q1'],
  ['quest-a1q2-blood-raven', 'A1Q2'],
  ['quest-a1q3-search-for-cain', 'A1Q3'],
  ['quest-a1q4-forgotten-tower', 'A1Q4'],
  ['quest-a1q5-tools-of-the-trade', 'A1Q5'],
  ['quest-a1q6-andariel-and-act2', 'A1Q6'],
  ['quest-a2q1-radaments-lair', 'A2Q1'],
  ['quest-a2q2-horadric-staff', 'A2Q2'],
  ['quest-a2q3-tainted-sun', 'A2Q3'],
  ['quest-a2q4-arcane-sanctuary', 'A2Q4'],
  ['quest-a2q5-the-summoner', 'A2Q5'],
  ['quest-a2q6-seven-tombs-and-act3', 'A2Q6'],
  ['quest-a3q1-golden-bird', 'A3Q1'],
  ['quest-a3q2-blade-of-old-religion', 'A3Q2'],
  ['quest-a3q3-khalims-will', 'A3Q3'],
  ['quest-a3q4-lam-esens-tome', 'A3Q4'],
  ['quest-a3q5-blackened-temple', 'A3Q5'],
  ['quest-a3q6-mephisto-and-act4', 'A3Q6'],
  ['quest-a4q1-fallen-angel', 'A4Q1'],
  ['quest-a4q2-hells-forge', 'A4Q2'],
  ['quest-a4q3-diablo-and-act5', 'A4Q3'],
  ['quest-a5q1-siege-on-harrogath', 'A5Q1'],
  ['quest-a5q2-rescue-on-mt-arreat', 'A5Q2'],
  ['quest-a5q3-prison-of-ice', 'A5Q3'],
  ['quest-a5q4-betrayal-of-harrogath', 'A5Q4'],
  ['quest-a5q5-rite-of-passage', 'A5Q5'],
  ['quest-a5q6-eve-of-destruction', 'A5Q6'],
  ['quest-cow-portal', 'COW'],
])

/**
 * Canonical 1.13c Normal quest chain definitions across all 27 main quests (82 milestones:
 * 19 Act 1 + 20 Act 2 + 18 Act 3 + 10 Act 4 + 15 Act 5) plus Secret Cow Level Portal (2 milestones)
 * = 84 total milestones, strictly grounded in `D2Game.dll 0x6FD2DBF0` `Woo!` words and Option A
 * S2C packet evidence rules.
 */
export const QUEST_CHAIN_DEFINITIONS: readonly CatalogQuestChainDef[] = [
  // ---- Act 1 (6 quests, 19 milestones) ----
  {
    questCode: 'A1Q1',
    actScope: 1,
    goal: 'quest-a1q1-den-of-evil',
    title: 'Den of Evil',
    milestones: [
      {
        questWordIndex: 1,
        requiredBitsMask: 0x0010,
        milestoneId: 'a1q1-enter-den',
        description: 'Enter Level 8 Den of Evil (word 1 bit 4 = 0x0010)',
      },
      {
        questWordIndex: 1,
        requiredBitsMask: 0x2002,
        milestoneId: 'a1q1-clear-den',
        description: 'Clear all monsters in Den of Evil (word 1 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 1,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q1-akara-reward',
        description: 'Claim Akara +1 skill point reward (word 1 bits 0+13 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A1Q2',
    actScope: 1,
    goal: 'quest-a1q2-blood-raven',
    title: "Sisters' Burial Grounds",
    milestones: [
      {
        questWordIndex: 2,
        requiredBitsMask: 0x0010,
        milestoneId: 'a1q2-enter-burial-grounds',
        description: 'Enter Level 17 Burial Grounds (word 2 bit 4 = 0x0010)',
      },
      {
        questWordIndex: 2,
        requiredBitsMask: 0x2002,
        milestoneId: 'a1q2-kill-blood-raven',
        description: 'Kill Blood Raven (word 2 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 2,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q2-kashya-reward',
        description: 'Claim Kashya Rogue Scout merc reward (word 2 bits 0+13 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A1Q3',
    actScope: 1,
    goal: 'quest-a1q3-search-for-cain',
    title: 'The Search for Cain',
    milestones: [
      {
        questWordIndex: 4,
        requiredBitsMask: 0x0008,
        milestoneId: 'a1q3-inifuss-scroll',
        description: 'Obtain Scroll of Inifuss from Dark Wood (word 4 bit 3 = 0x0008)',
      },
      {
        questWordIndex: 4,
        requiredBitsMask: 0x0008,
        milestoneId: 'a1q3-akara-decode-scroll',
        description: 'Decode Scroll of Inifuss at Akara (word 4 bit 3 + S2C 0x50/0x52/0x5D proof)',
      },
      {
        questWordIndex: 4,
        requiredBitsMask: 0x0010,
        milestoneId: 'a1q3-cairn-stones-portal',
        description: 'Activate Cairn Stones and open Tristram portal (word 4 bit 4 = 0x0010)',
      },
      {
        questWordIndex: 4,
        requiredBitsMask: 0x2002,
        milestoneId: 'a1q3-rescue-cain-gibbet',
        description: 'Rescue Deckard Cain from Gibbet in Tristram (word 4 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 4,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q3-akara-ring-and-cain-town',
        description: 'Claim Akara ring reward and talk to Cain in town (word 4 bits 0+13 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A1Q4',
    actScope: 1,
    goal: 'quest-a1q4-forgotten-tower',
    title: 'The Forgotten Tower',
    milestones: [
      {
        questWordIndex: 5,
        requiredBitsMask: 0x0004,
        milestoneId: 'a1q4-activate-tower',
        description: 'Read Moldy Tome or enter Forgotten Tower (word 5 bit 2 = 0x0004)',
      },
      {
        questWordIndex: 5,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q4-kill-countess-chest',
        description: 'Kill The Countess and trigger tower chest burst (word 5 bits 0+13 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A1Q5',
    actScope: 1,
    goal: 'quest-a1q5-tools-of-the-trade',
    title: 'Tools of the Trade',
    milestones: [
      {
        questWordIndex: 3,
        requiredBitsMask: 0x0040,
        milestoneId: 'a1q5-pickup-malus',
        description: 'Pick up Horadric Malus in Barracks (word 3 bit 6 = 0x0040)',
      },
      {
        questWordIndex: 3,
        requiredBitsMask: 0x2002,
        milestoneId: 'a1q5-charsi-malus-turnin',
        description: 'Return Horadric Malus to Charsi (word 3 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 3,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q5-charsi-imbue-reward',
        description: 'Complete Charsi Imbue reward (word 3 bits 0+13 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A1Q6',
    actScope: 1,
    goal: 'quest-a1q6-andariel-and-act2',
    title: 'Sisters to the Slaughter + Travel East',
    milestones: [
      {
        questWordIndex: 6,
        requiredBitsMask: 0x2002,
        milestoneId: 'a1q6-kill-andariel',
        description: 'Kill Andariel in Catacombs L4 (word 6 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 6,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q6-warriv-talk-complete',
        description: 'Complete Warriv dialogue in Rogue Encampment (word 6 bits 0+13 = 0x2001)',
      },
      {
        questWordIndex: 7,
        requiredBitsMask: 0x2001,
        milestoneId: 'a1q6-warriv-travel-act2',
        description: 'Travel east via Warriv to L40 Lut Gholein (word 7 = 0x2001 / Act 2 arrival)',
      },
    ],
  },
  // ---- Act 2 (6 quests, 20 milestones) ----
  {
    questCode: 'A2Q1',
    actScope: 2,
    goal: 'quest-a2q1-radaments-lair',
    title: "Radament's Lair",
    milestones: [
      {
        questWordIndex: 9,
        requiredBitsMask: 0x2022,
        milestoneId: 'a2q1-kill-radament',
        description: 'Kill Radament (229) in Sewers L3 (word 9 bits 1+5+13 = 0x2022 + drops ass)',
      },
      {
        questWordIndex: 9,
        requiredBitsMask: 0x0020,
        milestoneId: 'a2q1-use-book',
        description: 'Consume Book of Skill (ass, C2S 0x20: clears word 9 bit 5 + grants +1 skill)',
      },
      {
        questWordIndex: 9,
        requiredBitsMask: 0x0001,
        milestoneId: 'a2q1-atma-reward',
        description: 'Talk to Atma (scroll 0x14E) to complete A2Q1 (word 9 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A2Q2',
    actScope: 2,
    goal: 'quest-a2q2-horadric-staff',
    title: 'The Horadric Staff',
    milestones: [
      {
        questWordIndex: 10,
        requiredBitsMask: 0x0010,
        milestoneId: 'a2q2-acquire-cube',
        maskUnsourced: true,
        description: 'Acquire Horadric Cube (box) from Obj 354 in L60 Halls of the Dead L3 (item evidence; no quest-word bit)',
      },
      {
        questWordIndex: 10,
        requiredBitsMask: 0x0020,
        milestoneId: 'a2q2-acquire-staff',
        maskUnsourced: true,
        description: 'Acquire Staff of Kings (msf) from Obj 356 in L64 Maggot Lair L3 (item evidence; no quest-word bit)',
      },
      {
        questWordIndex: 10,
        requiredBitsMask: 0x0040,
        milestoneId: 'a2q2-acquire-amulet',
        maskUnsourced: true,
        description: 'Acquire Amulet of the Viper (vip) from Obj 149 in L61 Claw Viper Temple L2 (item evidence; no quest-word bit)',
      },
      {
        questWordIndex: 10,
        requiredBitsMask: 0x0800,
        milestoneId: 'a2q2-transmute-staff',
        description: 'Transmute msf + vip in Horadric Cube (C2S 0x4F 0x18 -> hst; D2Game 0x6FC92D3E/0x6FCE6CA0 sets w10 bit 11 = 0x0800)',
      },
      {
        questWordIndex: 10,
        requiredBitsMask: 0x2001,
        milestoneId: 'a2q2-open-orifice',
        description: 'Insert Horadric Staff into Obj 152 Orifice (C2S 0x44 -> w10 & 0x2001 + S2C 0x89 0x03)',
      },
    ],
  },
  {
    questCode: 'A2Q3',
    actScope: 2,
    goal: 'quest-a2q3-tainted-sun',
    title: 'Tainted Sun',
    milestones: [
      {
        questWordIndex: 11,
        requiredBitsMask: 0x0004,
        milestoneId: 'a2q3-enter-eclipse',
        description: 'Enter L44 Lost City and trigger Tainted Sun darkness',
      },
      {
        questWordIndex: 11,
        requiredBitsMask: 0x2002,
        milestoneId: 'a2q3-smash-altar',
        description: 'Operate Obj 149 Tainted Sun Altar in L61 (word 11 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 11,
        requiredBitsMask: 0x0001,
        milestoneId: 'a2q3-drognan-complete',
        description: 'Talk to Drognan (scroll 0x15C) to complete A2Q3 (word 11 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A2Q4',
    actScope: 2,
    goal: 'quest-a2q4-arcane-sanctuary',
    title: 'Arcane Sanctuary',
    milestones: [
      {
        questWordIndex: 12,
        requiredBitsMask: 0x000c,
        milestoneId: 'a2q4-drognan-jerhyn',
        description: 'Talk to Drognan (0x175 -> w12 bit 2) and Jerhyn (0x179 -> w12 bit 3) to unlock Harem entrance (D2Game 0x6FCE85A0/0x6FCE3550 sets w12 bits 2+3 = 0x000C)',
      },
      {
        questWordIndex: 12,
        requiredBitsMask: 0x0020,
        milestoneId: 'a2q4-enter-arcane',
        description: 'Walk L40 -> L50..L54 -> Obj 298 -> L74 Arcane Sanctuary (word 12 bit 5 = 0x0020)',
      },
      {
        questWordIndex: 12,
        requiredBitsMask: 0x2001,
        milestoneId: 'a2q4-horazons-journal',
        description: "Operate Obj 357 Horazon's Journal + C2S 0x31 0x18C (word 12 = 0x2001 + Obj 60)",
      },
    ],
  },
  {
    questCode: 'A2Q5',
    actScope: 2,
    goal: 'quest-a2q5-the-summoner',
    title: 'The Summoner',
    milestones: [
      {
        questWordIndex: 13,
        requiredBitsMask: 0x2002,
        milestoneId: 'a2q5-kill-summoner',
        description: 'Kill The Summoner (250) in L74 Arcane Sanctuary (word 13 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 13,
        requiredBitsMask: 0x0001,
        milestoneId: 'a2q5-town-complete',
        description: 'Complete A2Q5 via Canyon portal / town NPC scroll (word 13 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A2Q6',
    actScope: 2,
    goal: 'quest-a2q6-seven-tombs-and-act3',
    title: 'The Seven Tombs + Sail to Act 3',
    milestones: [
      {
        questWordIndex: 14,
        requiredBitsMask: 0x0020,
        milestoneId: 'a2q6-kill-duriel',
        description: "Kill Duriel (211) in L73 Tal Rasha's Chamber (word 14 bit 5 = 0x0020)",
      },
      {
        questWordIndex: 14,
        requiredBitsMask: 0x2008,
        milestoneId: 'a2q6-talk-tyrael',
        description: 'Talk to Tyrael in L73 (scroll 0x12E -> word 14 bits 3+13 = 0x2008)',
      },
      {
        questWordIndex: 14,
        requiredBitsMask: 0x0010,
        milestoneId: 'a2q6-talk-jerhyn',
        description: 'Talk to Jerhyn (scroll 0x1BA -> word 14 bit 4 = 0x0010)',
      },
      {
        questWordIndex: 15,
        requiredBitsMask: 0x2001,
        milestoneId: 'a2q6-meshif-talk-and-sail',
        description: 'Talk to Meshif (0x1C2) and sail east to L75 Kurast Docks (w15 & 0x2001 + S2C 0x61 0x03)',
      },
    ],
  },
  // ---- Act 3 (6 quests, 18 milestones) ----
  {
    questCode: 'A3Q1',
    actScope: 3,
    goal: 'quest-a3q1-golden-bird',
    title: 'The Golden Bird',
    milestones: [
      {
        questWordIndex: 20,
        requiredBitsMask: 0x0040,
        milestoneId: 'a3q1-jade-figurine',
        description: 'Obtain Jade Figurine (j34) from first Act 3 boss kill (pickup sets word 20 bit 6 = 0x0040)',
      },
      {
        questWordIndex: 20,
        requiredBitsMask: 0x0010,
        milestoneId: 'a3q1-meshif-bird',
        maskUnsourced: true,
        description: 'Trade Jade Figurine to Meshif (scroll 0x211 -> Golden Bird g34; item evidence; no quest-word bit)',
      },
      {
        questWordIndex: 20,
        requiredBitsMask: 0x2021,
        milestoneId: 'a3q1-alkor-potion',
        description: 'Turn in Golden Bird to Alkor (0x216 -> 0x21A -> xyz + word 20 = 0x2021)',
      },
      {
        questWordIndex: 20,
        requiredBitsMask: 0x0020,
        milestoneId: 'a3q1-drink-potion',
        description: 'Drink Potion of Life (xyz, C2S 0x20: clears word 20 bit 5 + grants +20 max HP)',
      },
    ],
  },
  {
    questCode: 'A3Q2',
    actScope: 3,
    goal: 'quest-a3q2-blade-of-old-religion',
    title: 'Blade of the Old Religion',
    milestones: [
      {
        questWordIndex: 19,
        requiredBitsMask: 0x0200,
        milestoneId: 'a3q2-gidbinn-drop',
        description: 'Operate Obj 252 in L78, defeat ambush, and pick up Gidbinn (g33, word 19 bit 9 = 0x0200)',
      },
      {
        questWordIndex: 19,
        requiredBitsMask: 0x2101,
        milestoneId: 'a3q2-ormus-ring',
        description: 'Deliver Gidbinn to Ormus (0x24B -> 0x251 -> rare ring + word 19 = 0x2101)',
      },
      {
        questWordIndex: 19,
        requiredBitsMask: 0x0080,
        milestoneId: 'a3q2-asheara-merc',
        description: 'Talk to Asheara (scroll 0x24D) for Iron Wolf merc reward (word 19 bit 7 = 0x0080)',
      },
    ],
  },
  {
    questCode: 'A3Q3',
    actScope: 3,
    goal: 'quest-a3q3-khalims-will',
    title: "Khalim's Will",
    milestones: [
      {
        questWordIndex: 18,
        requiredBitsMask: 0x0008,
        milestoneId: 'a3q3-eye',
        maskUnsourced: true,
        description: "Acquire Khalim's Eye (qey) from Obj 405 in L85 Spider Cavern (item evidence; no quest-word bit)",
      },
      {
        questWordIndex: 18,
        requiredBitsMask: 0x0010,
        milestoneId: 'a3q3-brain',
        maskUnsourced: true,
        description: "Acquire Khalim's Brain (qbr) from Obj 406 in L91 Flayer Dungeon L3 (item evidence; no quest-word bit)",
      },
      {
        questWordIndex: 18,
        requiredBitsMask: 0x0020,
        milestoneId: 'a3q3-heart',
        maskUnsourced: true,
        description: "Operate Obj 367 lever in L92 and acquire Khalim's Heart (qhr) from Obj 407 in L93 (item evidence; no quest-word bit)",
      },
      {
        questWordIndex: 18,
        requiredBitsMask: 0x0080,
        milestoneId: 'a3q3-flail-and-transmute',
        maskUnsourced: true,
        description: "Acquire Khalim's Flail (qf1) and Cube transmute qey+qbr+qhr+qf1 -> qf2 (item evidence; no quest-word bit)",
      },
      {
        questWordIndex: 18,
        requiredBitsMask: 0x2001,
        milestoneId: 'a3q3-smash-orb',
        description: 'Equip qf2 and 2x operate Obj 404 Compelling Orb (w18 & 0x2001 + S2C 0x89 0x0A)',
      },
    ],
  },
  {
    questCode: 'A3Q4',
    actScope: 3,
    goal: 'quest-a3q4-lam-esens-tome',
    title: "Lam Esen's Tome",
    milestones: [
      {
        questWordIndex: 17,
        requiredBitsMask: 0x0004,
        milestoneId: 'a3q4-acquire-tome',
        maskUnsourced: true,
        description: "Operate Obj 193 in L94 Ruined Temple and pick up Lam Esen's Tome (bbb; item evidence; no quest-word bit)",
      },
      {
        questWordIndex: 17,
        requiredBitsMask: 0x2001,
        milestoneId: 'a3q4-alkor-reward',
        description: 'Deliver tome to Alkor (scroll 0x234 -> +5 stat points + word 17 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A3Q5',
    actScope: 3,
    goal: 'quest-a3q5-blackened-temple',
    title: 'The Blackened Temple',
    milestones: [
      {
        questWordIndex: 21,
        requiredBitsMask: 0x2010,
        milestoneId: 'a3q5-kill-council',
        description: 'Defeat Travincal High Council in L83 (word 21 = 0x2010 or 0x2001)',
      },
      {
        questWordIndex: 21,
        requiredBitsMask: 0x2001,
        milestoneId: 'a3q5-cain-complete',
        description: 'Complete A3Q5 with Cain (scroll 0x272) or Ormus (word 21 = 0x2001)',
      },
    ],
  },
  {
    questCode: 'A3Q6',
    actScope: 3,
    goal: 'quest-a3q6-mephisto-and-act4',
    title: 'The Guardian + Act 4 Portal',
    milestones: [
      {
        questWordIndex: 22,
        requiredBitsMask: 0x2001,
        milestoneId: 'a3q6-kill-mephisto',
        description: 'Kill Mephisto (242) in L102 Durance L3 (drops mss + word 22 = 0x2001 + Obj 342)',
      },
      {
        questWordIndex: 23,
        requiredBitsMask: 0x2001,
        milestoneId: 'a3q6-enter-act4-portal',
        description: 'Enter Obj 342 Red Portal to L103 Pandemonium Fortress (w23 & 0x2001 + S2C 0x61 0x04)',
      },
    ],
  },
  // ---- Act 4 (3 quests, 10 milestones) ----
  {
    questCode: 'A4Q1',
    actScope: 4,
    goal: 'quest-a4q1-fallen-angel',
    title: 'The Fallen Angel',
    milestones: [
      {
        questWordIndex: 25,
        requiredBitsMask: 0x2002,
        milestoneId: 'a4q1-kill-izual',
        description: 'Kill Izual (256) in L105 Plains of Despair (spawns izualghost + word 25 = 0x2002)',
      },
      {
        questWordIndex: 25,
        requiredBitsMask: 0x0020,
        milestoneId: 'a4q1-talk-ghost',
        description: "Talk to Izual's Spirit (406, scroll 0x2A3 -> word 25 bit 5 = 0x0020)",
      },
      {
        questWordIndex: 25,
        requiredBitsMask: 0x0001,
        milestoneId: 'a4q1-tyrael-reward',
        description: 'Claim Tyrael +2 skill points reward (scroll 0x2A4 -> word 25 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A4Q2',
    actScope: 4,
    goal: 'quest-a4q2-hells-forge',
    title: "Hell's Forge",
    milestones: [
      {
        questWordIndex: 27,
        requiredBitsMask: 0x0004,
        milestoneId: 'a4q2-kill-hephasto',
        maskUnsourced: true,
        description: 'Kill Hephasto the Armorer (409) in L107 and acquire Hellforge Hammer (hfh; kill + item evidence; no quest-word bit)',
      },
      {
        questWordIndex: 27,
        requiredBitsMask: 0x0008,
        milestoneId: 'a4q2-place-soulstone',
        maskUnsourced: true,
        description: "Place Mephisto's Soulstone (mss) onto Obj 376 Hellforge (mode 0 -> 1 -> 2; object-mode evidence; no quest-word bit)",
      },
      {
        questWordIndex: 27,
        requiredBitsMask: 0x2002,
        milestoneId: 'a4q2-smash-forge',
        description: 'Equip hfh and 3x smash Obj 376 Hellforge (word 27 = 0x2002 + S2C 0x89 0x0E)',
      },
      {
        questWordIndex: 27,
        requiredBitsMask: 0x0001,
        milestoneId: 'a4q2-cain-complete',
        description: 'Talk to Deckard Cain (scroll 0x2A8) to complete A4Q2 (word 27 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A4Q3',
    actScope: 4,
    goal: 'quest-a4q3-diablo-and-act5',
    title: "Terror's End + Act 5 Portal",
    milestones: [
      {
        questWordIndex: 26,
        requiredBitsMask: 0x0004,
        milestoneId: 'a4q3-open-seals-bosses',
        maskUnsourced: true,
        description: 'Open all 5 Chaos Seals (Obj 392..396), defeat 3 seal bosses, and spawn Diablo (243; kill + spawn evidence; no quest-word bit)',
      },
      {
        questWordIndex: 26,
        requiredBitsMask: 0x2001,
        milestoneId: 'a4q3-kill-diablo',
        description: 'Kill Diablo (243) in L108 Chaos Sanctuary (Expansion word 26 = 0x2001)',
      },
      {
        questWordIndex: 28,
        requiredBitsMask: 0x2001,
        milestoneId: 'a4q3-enter-act5',
        description: 'Talk to Tyrael in L103 and enter Obj 566 Harrogath Portal to L109 (w28 & 0x2001 + S2C 0x61 0x05)',
      },
    ],
  },
  // ---- Act 5 (6 quests, 15 milestones) ----
  {
    questCode: 'A5Q1',
    actScope: 5,
    goal: 'quest-a5q1-siege-on-harrogath',
    title: 'Siege on Harrogath',
    milestones: [
      {
        questWordIndex: 35,
        requiredBitsMask: 0x2002,
        milestoneId: 'a5q1-kill-shenk',
        description: 'Kill Shenk the Overseer (479, SU#42) in L110 (word 35 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 35,
        requiredBitsMask: 0x0001,
        milestoneId: 'a5q1-larzuk-socket',
        description: 'Complete Larzuk socket reward (0x4E7A + C2S 0x38 -> word 35 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A5Q2',
    actScope: 5,
    goal: 'quest-a5q2-rescue-on-mt-arreat',
    title: 'Rescue on Mount Arreat',
    milestones: [
      {
        questWordIndex: 36,
        requiredBitsMask: 0x2002,
        milestoneId: 'a5q2-free-barbarians',
        description: 'Destroy all 3 prison doors (434) in L111 (w36 & 0x2002 + tier bit 0x0020/0x0040/0x0080)',
      },
      {
        questWordIndex: 36,
        requiredBitsMask: 0x0001,
        milestoneId: 'a5q2-qualkehk-runes',
        description: 'Claim Qual-Kehk rune reward (scroll 0x4E8E -> Ral/Ort/Tal + word 36 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A5Q3',
    actScope: 5,
    goal: 'quest-a5q3-prison-of-ice',
    title: 'Prison of Ice',
    milestones: [
      {
        questWordIndex: 37,
        requiredBitsMask: 0x0010,
        milestoneId: 'a5q3-find-anya',
        maskUnsourced: true,
        description: 'Interact with Frozen Anya (Obj 558, unitType=2) in L114 Frozen River + scroll 0x4EA3 (S2C 0x5D status 3 evidence; no quest-word bit)',
      },
      {
        questWordIndex: 37,
        requiredBitsMask: 0x0020,
        milestoneId: 'a5q3-malah-potion',
        maskUnsourced: true,
        description: "Obtain Malah's Potion (ice) via Malah scroll 0x4E9F (item / quest-status evidence; no quest-word bit)",
      },
      {
        questWordIndex: 37,
        requiredBitsMask: 0x2002,
        milestoneId: 'a5q3-thaw-anya',
        description: 'Thaw Frozen Anya (Obj 558) with ice potion (word 37 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 37,
        requiredBitsMask: 0x0701,
        milestoneId: 'a5q3-malah-scroll-and-anya-rare',
        description: 'Claim Malah Scroll of Resistance (0x4EA4 -> 0x0100 + tr2) and Anya rare (0x4EA8 -> 0x0601)',
      },
    ],
  },
  {
    questCode: 'A5Q4',
    actScope: 5,
    goal: 'quest-a5q4-betrayal-of-harrogath',
    title: 'Betrayal of Harrogath',
    milestones: [
      {
        questWordIndex: 38,
        requiredBitsMask: 0x2002,
        milestoneId: 'a5q4-kill-nihlathak',
        description: 'Kill Nihlathak (526) in L124 Halls of Vaught (word 38 bits 1+13 = 0x2002)',
      },
      {
        questWordIndex: 38,
        requiredBitsMask: 0x0001,
        milestoneId: 'a5q4-anya-personalize',
        description: 'Complete Anya personalization reward (0x4EB4 + C2S 0x38 -> word 38 bit 0 = 0x0001)',
      },
    ],
  },
  {
    questCode: 'A5Q5',
    actScope: 5,
    goal: 'quest-a5q5-rite-of-passage',
    title: 'Rite of Passage',
    milestones: [
      {
        questWordIndex: 39,
        requiredBitsMask: 0x0010,
        milestoneId: 'a5q5-wake-ancients',
        maskUnsourced: true,
        description: 'Operate Obj 546 Ancients Altar + C2S 0x31 0x4E22 in L120 -> awaken 540..542 (spawn evidence; no quest-word bit)',
      },
      {
        questWordIndex: 39,
        requiredBitsMask: 0x2001,
        milestoneId: 'a5q5-defeat-ancients',
        description: 'Defeat all 3 Ancients in L120 (word 39 = 0x2001 + unlocks Obj 547)',
      },
    ],
  },
  {
    questCode: 'A5Q6',
    actScope: 5,
    goal: 'quest-a5q6-eve-of-destruction',
    title: 'Eve of Destruction',
    milestones: [
      {
        questWordIndex: 40,
        requiredBitsMask: 0x0004,
        milestoneId: 'a5q6-clear-throne-waves',
        maskUnsourced: true,
        description: 'Defeat all 5 sequential Baal Throne waves in L131 (62, 105, 557, 558, 571; kill + Obj 563 / L132 evidence; no quest-word bit)',
      },
      {
        questWordIndex: 40,
        requiredBitsMask: 0x2001,
        milestoneId: 'a5q6-kill-baal',
        description: 'Kill Baal (544:baalcrab) in L132 Worldstone Chamber (word 40 = 0x2001)',
      },
      {
        questWordIndex: 40,
        requiredBitsMask: 0x0400,
        milestoneId: 'a5q6-destruction-end-portal',
        description: "Enter Obj 565 Destruction's End portal (S2C 0x61 0x07 / word 40 bit 10 = 0x0400)",
      },
    ],
  },
  // ---- Cow Level Portal (2 milestones) ----
  {
    questCode: 'COW',
    actScope: 'cow',
    goal: 'quest-cow-portal',
    title: 'Secret Cow Level Portal (L39 Moo Moo Farm)',
    milestones: [
      {
        questWordIndex: 4,
        requiredBitsMask: 0x0800,
        milestoneId: 'cow-transmute-portal',
        description: 'Cube leg + tbk in L1 -> spawns Obj 60 red portal to L39 + sets global word 4 bit 11 (0x0800)',
      },
      {
        questWordIndex: 4,
        requiredBitsMask: 0x0400,
        milestoneId: 'cow-enter-and-clear',
        description: 'Enter L39 Moo Moo Farm and kill the Cow King (sets player word 4 bit 10 = 0x0400)',
      },
    ],
  },
]

/** Where a milestone's `requiredBitsMask` comes from. */
export type QuestMilestoneMaskSourceKind = 'k7' | 'spec' | 'kernel' | 'kb' | 'none'

export interface QuestMilestoneMaskSource {
  /**
   * - `k7`: Act 1 mask carried over from the K7 pilot catalog, proven by its zero-divergence recordings.
   * - `spec`: stated for this milestone in the K8 specification §2.3 quest table.
   * - `kernel`: written (or cleared) by the named ported `D2Game.dll` function for this milestone's event.
   * - `kb`: documented for this milestone's event in the named `kb/` file.
   * - `none`: no source ties this bit to the milestone's event. The catalog schema requires a
   *   non-zero mask, so the value stays as a placeholder, but `evaluateMilestoneOnTrace` never
   *   credits the milestone from it.
   */
  readonly source: QuestMilestoneMaskSourceKind
  /** Repo-relative file for `kernel` / `kb` / `k7`; spec section label for `spec`; absent for `none`. */
  readonly ref?: string
  /** Function name inside `ref` for `kernel` sources. */
  readonly symbol?: string
  readonly note: string
}

const KERNEL_GAME_DIR = 'src/server/game'
const SPEC_QUEST_TABLE_REF = 'K8 specification §2.3'

const NON_SPEC_MASK_SOURCES: Readonly<Record<string, QuestMilestoneMaskSource>> = {
  'a2q1-use-book': {
    source: 'kernel',
    ref: `${KERNEL_GAME_DIR}/k2-w7b4-113c.ts`,
    symbol: 'ITEMS_UseInventoryItem_6FCF9BF0_113c',
    note: "using 'ass' clears (9, 5), adds stat 5 and consumes the item; credited on the bit CLEAR",
  },
  'a2q2-acquire-cube': {
    source: 'none',
    note: 'w10 bit 4 is set by Cain (0xF4) speech 0x150 in ACT2Q2_OnNpcSpeechComplete_6FCE7DC0, not by taking the cube',
  },
  'a2q2-acquire-staff': {
    source: 'none',
    note: 'w10 bit 5 is set by Cain (0xF4) speech 0x151 in ACT2Q2_OnNpcSpeechComplete_6FCE7DC0, not by taking the staff',
  },
  'a2q2-acquire-amulet': {
    source: 'none',
    note: 'w10 bit 6 is set by Cain (0xF4) speech 0x152 in ACT2Q2_OnNpcSpeechComplete_6FCE7DC0, not by taking the amulet',
  },
  'a2q2-transmute-staff': {
    source: 'kb',
    ref: 'kb/quests/d2game-unsourced-quest-milestones-audit-113c.md',
    note: "Cube transmute of 'hst ' (0x6FC92D29 -> 0x6FCE6CA0 -> 0x6FCE6D08) directly calls QUESTRECORD_SetQuestState(pRec, 0x0A, 0x0B), setting w10 bit 11 (0x0800); verified in a2g5-a2q2-a2q6-true-tomb-duriel-act3",
  },
  'a2q3-enter-eclipse': {
    source: 'kernel',
    ref: `${KERNEL_GAME_DIR}/k2-w5b4-113c.ts`,
    symbol: 'ACT2Q3_UnitIterate_SyncQuestProgress_6FCE3750_113c',
    note: 'sets (0x0b, 2) once the game quest sequence is >= 1 (quest started)',
  },
  'a2q4-drognan-jerhyn': {
    source: 'kb',
    ref: 'kb/quests/d2game-unsourced-quest-milestones-audit-113c.md',
    note: 'ACT2Q4_OnNpcSpeechComplete_6FCE85A0: Drognan (0xB1) scroll 0x175 -> 0x6FCE5D10 sets w12 bit 2 (0x0004); Jerhyn (0xC9) scroll 0x179 -> 0x6FCE3550 sets w12 bit 3 (0x0008); combined mask 0x000C verified in a2g3-a2q4-harem-palace-arcane',
  },
  'a3q1-jade-figurine': {
    source: 'kernel',
    ref: `${KERNEL_GAME_DIR}/k2-w8b4-113c.ts`,
    symbol: 'ACT3Q1_OnQuestItemPickedUp_6FD07640_113c',
    note: 'the quest item pickup handler sets (0x14, 6)',
  },
  'a3q1-meshif-bird': {
    source: 'none',
    note: 'w20 bit 4 is set by Cain (0xF5) speech 0x213 in ACT3Q1_OnNpcSpeechComplete_6FD08B60, not by the Meshif trade',
  },
  'a3q1-drink-potion': {
    source: 'kernel',
    ref: `${KERNEL_GAME_DIR}/k2-w7b4-113c.ts`,
    symbol: 'ITEMS_UseInventoryItem_6FCF9BF0_113c',
    note: "using 'xyz' clears (0x14, 5), adds stat 7 and consumes the item; credited on the bit CLEAR",
  },
  'a3q2-gidbinn-drop': {
    source: 'kernel',
    ref: `${KERNEL_GAME_DIR}/k2-w8b4-113c.ts`,
    symbol: 'ACT3Q2_OnGidbinnPickedUp_6FD07770_113c',
    note: "picking up 'g33' sets (0x13, 9)",
  },
  'a3q3-eye': {
    source: 'none',
    note: 'w18 bits 2..7 are set by Cain (0xF5) speeches 0x21F..0x224 in ACT3Q3_OnNpcSpeechComplete_6FD07940, not by taking the relic',
  },
  'a3q3-brain': {
    source: 'none',
    note: 'w18 bits 2..7 are set by Cain (0xF5) speeches 0x21F..0x224 in ACT3Q3_OnNpcSpeechComplete_6FD07940, not by taking the relic',
  },
  'a3q3-heart': {
    source: 'none',
    note: 'w18 bits 2..7 are set by Cain (0xF5) speeches 0x21F..0x224 in ACT3Q3_OnNpcSpeechComplete_6FD07940, not by taking the relic',
  },
  'a3q3-flail-and-transmute': {
    source: 'none',
    note: 'w18 bits 2..7 are set by Cain (0xF5) speeches 0x21F..0x224 in ACT3Q3_OnNpcSpeechComplete_6FD07940, not by the transmute',
  },
  'a3q4-acquire-tome': {
    source: 'none',
    note: "audited in kb/quests/d2game-unsourced-quest-milestones-audit-113c.md: pickup handler 0x6FD07AF0 ('bbb ') writes 0 quest bits; w17 bit 2 in 0x6FD05370 fires only on optional Alkor intro 0x225 / leaving L75 afterward",
  },
  'a4q2-kill-hephasto': {
    source: 'none',
    note: "audited in kb/quests/d2game-unsourced-quest-milestones-audit-113c.md: Hephasto death 0x6FCDA810 drops 'hfh ' with 0 quest-bit writes; w27 bits 2/5/3 in 0x6FCD8E80 mirror optional Cain intro / leaving L103",
  },
  'a4q2-place-soulstone': {
    source: 'none',
    note: "audited in kb/quests/d2game-unsourced-quest-milestones-audit-113c.md: Obj 376 OperateFn 0x6FCDB8D0 mode 0 consumes 'mss ' and sends S2C 0x5D only (0 quest-bit writes); w27 bits 2/5/3 in 0x6FCD8E80 mirror optional Cain intro",
  },
  'a4q3-open-seals-bosses': {
    source: 'none',
    note: 'audited in kb/quests/d2game-unsourced-quest-milestones-audit-113c.md: Seal OperateFn 52 (0x6FCDBF30) and Diablo spawn write 0 quest bits; w26 bits 2/3/4 in 0x6FCD9290 fire on Tyrael intro / leaving L103 / entering L108 before seals',
  },
  'a5q3-find-anya': {
    source: 'none',
    note: 'Obj 558 OperateFn 67 (0x6FC7CD50) + scroll 0x4EA3 (0x6FC7FAC5) advance per-game fState=4 and send S2C 0x5D 21 00 03 without setting any bit on w37 (verified in D2Game.dll; w37 bit 4 is never written)',
  },
  'a5q3-malah-potion': {
    source: 'none',
    note: 'Malah scroll 0x4E9F (0x6FC7F692) grants ice and sends S2C 0x5D 21 00 04 without setting any bit on w37 (w37 bit 5 is never written)',
  },
  'a5q5-wake-ancients': {
    source: 'none',
    note: 'w39 bit 4 is set on message 0x4EC9 in ACT5Q5_NpcIntroAndScrolls_6FC7F200, not by the altar scroll 0x4E22',
  },
  'a5q6-clear-throne-waves': {
    source: 'none',
    note: 'audited in kb/quests/d2game-unsourced-quest-milestones-audit-113c.md: wave clears & Obj 563 retreat write 0 quest bits; w40 bits 2/3 in 0x6FC77320 fire only on quest activation / leaving L109 / entering L131/L132 before waves',
  },
}

/**
 * Source of every milestone's quest-word mask in `QUEST_CHAIN_DEFINITIONS` (84 entries).
 * Act 1 masks come from the K7 catalog; a mask without an explicit entry above is the one the
 * K8 specification §2.3 states for that milestone.
 */
export const QUEST_MILESTONE_MASK_SOURCES: Readonly<Record<string, QuestMilestoneMaskSource>> =
  Object.fromEntries(
    QUEST_CHAIN_DEFINITIONS.flatMap((chain) =>
      chain.milestones.map((ms): [string, QuestMilestoneMaskSource] => {
        const explicit = NON_SPEC_MASK_SOURCES[ms.milestoneId]
        if (explicit !== undefined) return [ms.milestoneId, explicit]
        if (chain.actScope === 1) {
          return [
            ms.milestoneId,
            {
              source: 'k7',
              ref: 'tools/oracle/act1-normal-catalog.json',
              note: 'K7 Act 1 pilot mask, proven by zero-divergence recordings',
            },
          ]
        }
        return [
          ms.milestoneId,
          {
            source: 'spec',
            ref: SPEC_QUEST_TABLE_REF,
            note: `${chain.questCode} row of the quest table`,
          },
        ]
      }),
    ),
  )

/**
 * Thrown whenever a catalog cell or raw-bitmask evaluator references a quest milestone whose
 * numeric `requiredBitsMask` is an ungrounded placeholder (no 1.13c DLL/SPEC/kb source).
 */
export class UngroundedQuestMilestoneMaskError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UngroundedQuestMilestoneMaskError'
  }
}

/**
 * Canonical set of quest milestone IDs whose numeric `requiredBitsMask` is an ungrounded
 * placeholder (`QUEST_MILESTONE_MASK_SOURCES[id].source === 'none'`, 16 entries). Never valid for
 * raw bitmask checks in `run-bot-parity-batch.ts` or bitmask credit in `evaluateMilestoneOnTrace`;
 * must be verified via Option A trace evidence (`evaluateMilestoneOnTrace`) instead.
 */
export const UNGROUNDED_QUEST_MILESTONE_IDS: ReadonlySet<string> = new Set(
  Object.entries(QUEST_MILESTONE_MASK_SOURCES)
    .filter(([, src]) => src.source === 'none')
    .map(([milestoneId]) => milestoneId),
)

/**
 * Lookup from `"<questWordIndex>:<requiredBitsMask>"` to the ungrounded milestone IDs using that
 * placeholder `(word, mask)` pair. Used to reject aliased/renamed entries attempting to check a
 * raw placeholder mask under a different `milestoneId` while preserving known grounded milestones
 * that happen to share a bit.
 */
export const UNGROUNDED_QUEST_MILESTONE_MASKS: ReadonlyMap<string, readonly string[]> = (() => {
  const byMask = new Map<string, string[]>()
  for (const chain of QUEST_CHAIN_DEFINITIONS) {
    for (const ms of chain.milestones) {
      if (!UNGROUNDED_QUEST_MILESTONE_IDS.has(ms.milestoneId)) continue
      const key = `${String(ms.questWordIndex)}:${String(ms.requiredBitsMask)}`
      const list = byMask.get(key)
      if (list !== undefined) {
        list.push(ms.milestoneId)
      } else {
        byMask.set(key, [ms.milestoneId])
      }
    }
  }
  for (const list of byMask.values()) {
    list.sort()
  }
  return byMask
})()

export type QuestMilestoneMaskRef =
  | string
  | Pick<Act1QuestMilestoneExpectation, 'milestoneId' | 'questWordIndex' | 'requiredBitsMask'>

/**
 * Returns `true` iff `milestoneOrId` identifies a known quest milestone in
 * `QUEST_MILESTONE_MASK_SOURCES` whose `requiredBitsMask` is grounded (`source !== 'none'`).
 */
export function isQuestMilestoneMaskGrounded(milestoneOrId: QuestMilestoneMaskRef): boolean {
  const milestoneId = typeof milestoneOrId === 'string' ? milestoneOrId : milestoneOrId.milestoneId
  if (
    UNGROUNDED_QUEST_MILESTONE_IDS.has(milestoneId) ||
    UNSOURCED_QUEST_MILESTONE_IDS.has(milestoneId)
  ) {
    return false
  }
  const src = QUEST_MILESTONE_MASK_SOURCES[milestoneId]
  return src !== undefined && src.source !== 'none'
}

/**
 * Fails loudly with `UngroundedQuestMilestoneMaskError` if `milestoneOrId` references an
 * ungrounded/placeholder quest milestone mask (either by milestone ID or via an unregistered
 * milestone reusing an ungrounded `(questWordIndex, requiredBitsMask)` placeholder pair).
 * Known grounded milestones (all 19 Act 1 K7 + 49 grounded Acts 2–5 & Cow milestones) pass cleanly.
 */
export function assertQuestMilestoneMaskGrounded(
  milestoneOrId: QuestMilestoneMaskRef,
  context?: string,
): void {
  const prefix = context !== undefined && context.length > 0 ? `${context}: ` : ''
  if (typeof milestoneOrId === 'string') {
    if (
      UNGROUNDED_QUEST_MILESTONE_IDS.has(milestoneOrId) ||
      UNSOURCED_QUEST_MILESTONE_IDS.has(milestoneOrId)
    ) {
      throw new UngroundedQuestMilestoneMaskError(
        `${prefix}${describeUnsourcedMilestoneMask(milestoneOrId)}; verify via Option A trace evidence in evaluateMilestoneOnTrace instead of raw bitmask matching`,
      )
    }
    if (QUEST_MILESTONE_MASK_SOURCES[milestoneOrId] === undefined) {
      throw new UngroundedQuestMilestoneMaskError(
        `${prefix}unknown quest milestone "${milestoneOrId}" has no grounded mask source in QUEST_MILESTONE_MASK_SOURCES`,
      )
    }
    return
  }

  const { milestoneId, questWordIndex, requiredBitsMask } = milestoneOrId
  if (
    UNGROUNDED_QUEST_MILESTONE_IDS.has(milestoneId) ||
    UNSOURCED_QUEST_MILESTONE_IDS.has(milestoneId)
  ) {
    throw new UngroundedQuestMilestoneMaskError(
      `${prefix}${describeUnsourcedMilestoneMask(milestoneId)}; verify via Option A trace evidence in evaluateMilestoneOnTrace instead of raw bitmask matching`,
    )
  }
  if (QUEST_MILESTONE_MASK_SOURCES[milestoneId] !== undefined) {
    return
  }
  const placeholderKey = `${String(questWordIndex)}:${String(requiredBitsMask)}`
  const placeholderIds = UNGROUNDED_QUEST_MILESTONE_MASKS.get(placeholderKey)
  if (placeholderIds !== undefined) {
    const maskHex = `0x${requiredBitsMask.toString(16).padStart(4, '0')}`
    throw new UngroundedQuestMilestoneMaskError(
      `${prefix}quest milestone "${milestoneId}" references ungrounded placeholder mask (questWordIndex=${String(questWordIndex)}, requiredBitsMask=${maskHex}) matching [${placeholderIds.join(', ')}] and cannot be checked by raw bitmask; verify via Option A trace evidence in evaluateMilestoneOnTrace instead`,
    )
  }
}

interface WorldAcquisitionMilestoneRule {
  /** Lower-case quest item code that must enter the world and be picked up in this trace. */
  readonly code: string
  readonly wordIdx: number
  /** Level the item is acquired in per SPEC §2.3. */
  readonly levelId?: number
  /** Quest-word bit the pickup handler itself sets, when one exists (`kernel` mask source). */
  readonly pickupBitMask?: number
  /** Monster class that must be killed in this trace for the item to drop. */
  readonly requiredKilledClassId?: number
}

const WORLD_ACQUISITION_MILESTONE_RULES: Readonly<Record<string, WorldAcquisitionMilestoneRule>> = {
  'a2q2-acquire-cube': { code: 'box', wordIdx: 10, levelId: 60 },
  'a2q2-acquire-staff': { code: 'msf', wordIdx: 10, levelId: 64 },
  'a2q2-acquire-amulet': { code: 'vip', wordIdx: 10, levelId: 61 },
  'a3q1-jade-figurine': { code: 'j34', wordIdx: 20, pickupBitMask: 0x0040 },
  'a3q2-gidbinn-drop': { code: 'g33', wordIdx: 19, levelId: 78, pickupBitMask: 0x0200 },
  'a3q3-eye': { code: 'qey', wordIdx: 18, levelId: 85 },
  'a3q3-brain': { code: 'qbr', wordIdx: 18, levelId: 91 },
  'a3q3-heart': { code: 'qhr', wordIdx: 18, levelId: 93 },
  'a3q4-acquire-tome': { code: 'bbb', wordIdx: 17, levelId: 94 },
  'a4q2-kill-hephasto': { code: 'hfh', wordIdx: 27, levelId: 107, requiredKilledClassId: 409 },
}

interface CubeTransmuteMilestoneRule {
  readonly outputCode: string
  readonly ingredientCodes: readonly string[]
  /** Ingredients that must additionally be picked up from the ground in this trace. */
  readonly groundAcquiredCodes: readonly string[]
  readonly wordIdx: number
  /** Quest-word bit the transmute handler itself sets, when one exists (`kb`/`kernel` mask source). */
  readonly transmuteBitMask?: number
}

const CUBE_TRANSMUTE_MILESTONE_RULES: Readonly<Record<string, CubeTransmuteMilestoneRule>> = {
  'a2q2-transmute-staff': {
    outputCode: 'hst',
    ingredientCodes: ['msf', 'vip'],
    groundAcquiredCodes: [],
    wordIdx: 10,
    transmuteBitMask: 0x0800,
  },
  // SPEC §2.3: the Travincal Council drops `qf1`, so the flail must be picked up in this trace.
  'a3q3-flail-and-transmute': {
    outputCode: 'qf2',
    ingredientCodes: ['qey', 'qbr', 'qhr', 'qf1'],
    groundAcquiredCodes: ['qf1'],
    wordIdx: 18,
  },
}

/** Session-only quest record bits (bits 13..14) cleared on `.d2s` save by `D2Common:0x6FD7D140`. */
const QUEST_SESSION_BITS_MASK = 0x6000
/** Persistent quest reward-granted / completion bit (`QFLAG_REWARDGRANTED`). */
const QUEST_REWARD_GRANTED_BIT = 0x0001

/**
 * Groups all quest cells in a catalog by `questCode` and deduplicates milestones by `milestoneId`,
 * so splitting a quest across multiple catalog cells preserves exact quest denominators without
 * emitting duplicate quest chain rows.
 */
export function extractCatalogQuestChains(
  catalog: Act1CatalogDocument | ActCatalogDocument,
): readonly CatalogQuestChainDef[] {
  const byCode = new Map<
    string,
    {
      readonly questCode: string
      readonly actScope: ActScope
      readonly goal: string
      readonly titles: string[]
      readonly seenMilestoneIds: Set<string>
      readonly milestones: Act1QuestMilestoneExpectation[]
    }
  >()
  for (const cell of catalog.cells) {
    const code = QUEST_GOAL_TO_CODE.get(cell.goal)
    if (code === undefined) continue
    let bucket = byCode.get(code)
    if (bucket === undefined) {
      bucket = {
        questCode: code,
        actScope: catalog.act,
        goal: cell.goal,
        titles: [cell.title],
        seenMilestoneIds: new Set<string>(),
        milestones: [],
      }
      byCode.set(code, bucket)
    } else if (!bucket.titles.includes(cell.title)) {
      bucket.titles.push(cell.title)
    }
    for (const ms of cell.expectedQuestMilestones) {
      if (!bucket.seenMilestoneIds.has(ms.milestoneId)) {
        bucket.seenMilestoneIds.add(ms.milestoneId)
        bucket.milestones.push(ms)
      }
    }
  }
  const chains: CatalogQuestChainDef[] = [...byCode.values()].map((b) => ({
    questCode: b.questCode,
    actScope: b.actScope,
    goal: b.goal,
    title: b.titles.join(' + '),
    milestones: b.milestones,
  }))
  chains.sort((a, b) => (a.questCode < b.questCode ? -1 : a.questCode > b.questCode ? 1 : 0))
  return chains
}

/**
 * Returns `true` when `initWords[questWordIndex]` already marks the quest/milestone as completed
 * prior to frame 3, accounting for `D2Common:0x6FD7D140` clearing session bits 13–14 (`0x6000`)
 * when serializing `.d2s` saves (leaving persistent `0x0001` `QFLAG_REWARDGRANTED` or `0x8002`
 * `QFLAG_COMPLETEDBEFORE | QFLAG_REWARDPENDING`, whereas catalog masks include bit 13 e.g.
 * `0x2001` / `0x2002`).
 */
export function isPreCompletedInInitialSave(
  initWords: readonly number[] | null,
  questWordIndex: number,
  requiredBitsMask: number,
): boolean {
  if (initWords === null) return false
  const initVal = initWords[questWordIndex] ?? 0
  if ((initVal & QUEST_REWARD_GRANTED_BIT) !== 0) {
    return true
  }
  const stripped = requiredBitsMask & ~QUEST_SESSION_BITS_MASK
  const persistentMask = stripped !== 0 ? stripped : requiredBitsMask
  return (initVal & persistentMask) === persistentMask
}

function isSpecificBitPreSetInInitialSave(
  initWords: readonly number[] | null,
  questWordIndex: number,
  bitMask: number,
): boolean {
  if (initWords === null) return false
  const initVal = initWords[questWordIndex] ?? 0
  return (initVal & bitMask) === bitMask
}

function hasBitmaskTransitionInSnapshots(
  snapshots: readonly ParsedQuestWordsSnapshot[],
  questWordIndex: number,
  requiredBitsMask: number,
): boolean {
  let sawUnset = false
  for (const snap of snapshots) {
    const val = snap.words[questWordIndex] ?? 0
    if ((val & requiredBitsMask) === requiredBitsMask) {
      if (sawUnset) return true
    } else {
      sawUnset = true
    }
  }
  return false
}

function hasQuestWordBitClearTransition(
  trace: TraceRecordingEvidence,
  questWordIndex: number,
  bitMask: number,
): boolean {
  const snaps28 = trace.quest.questWords28
  if (snaps28.length === 0) return false
  let sawSet =
    trace.initialQuestWords !== null &&
    ((trace.initialQuestWords[questWordIndex] ?? 0) & bitMask) === bitMask
  for (const snap of snaps28) {
    const val = snap.words[questWordIndex] ?? 0
    if ((val & bitMask) === bitMask) {
      sawSet = true
    } else if (sawSet) {
      return true
    }
  }
  return false
}

/**
 * Checks whether a single zero-divergence trace proves a bitmask transition `(word[w] & mask) === mask`
 * from a pre-completion state (either `.d2s` initial quest words lacking `mask` after accounting
 * for `D2Common:0x6FD7D140` session-bit normalization, or an earlier F3+ `0x28` / `0x29` snapshot
 * of the same packet stream lacking `mask` followed by a later snapshot holding `mask` — keeping
 * `0x28` player and `0x29` game streams strictly separate so a fresh game `0x29 = 0` cannot mask a
 * pre-completed save's `0x28`).
 */
function hasQuestWordBitmaskTransition(
  trace: TraceRecordingEvidence,
  questWordIndex: number,
  requiredBitsMask: number,
  opts?: { readonly ignoreBit0PreCompletion?: boolean },
): boolean {
  const snaps28 = trace.quest.questWords28
  const snaps29 = trace.quest.questWords29
  if (snaps28.length === 0 && snaps29.length === 0) return false

  const initWords = trace.initialQuestWords
  if (initWords !== null) {
    const preCompleted =
      opts?.ignoreBit0PreCompletion === true
        ? isSpecificBitPreSetInInitialSave(
            initWords,
            questWordIndex,
            (requiredBitsMask & ~QUEST_SESSION_BITS_MASK) || requiredBitsMask,
          )
        : isPreCompletedInInitialSave(initWords, questWordIndex, requiredBitsMask)
    if (preCompleted) {
      return false
    }
    for (const snap of snaps28) {
      if (((snap.words[questWordIndex] ?? 0) & requiredBitsMask) === requiredBitsMask) {
        return true
      }
    }
    for (const snap of snaps29) {
      if (((snap.words[questWordIndex] ?? 0) & requiredBitsMask) === requiredBitsMask) {
        return true
      }
    }
    return false
  }

  // Standalone trace without `.d2s` baseline: require an explicit unset -> set transition within
  // the `0x28` player stream itself or within the `0x29` game stream itself.
  return (
    hasBitmaskTransitionInSnapshots(snaps28, questWordIndex, requiredBitsMask) ||
    hasBitmaskTransitionInSnapshots(snaps29, questWordIndex, requiredBitsMask)
  )
}

function hasSpecialQuestEvent(trace: TraceRecordingEvidence, eventId: number): boolean {
  return trace.quest.specialQuestEvent89.some((e) => e.specialEventId === eventId)
}

function hasQuestHistoryMinStatus(
  trace: TraceRecordingEvidence,
  wordIndex: number,
  minStatus: number,
  protocolQuestId?: number,
): boolean {
  for (const p52 of trace.quest.questHistory52) {
    const st = p52.statusBytes[wordIndex] ?? 0
    if (st >= minStatus && st !== 0x0c) return true
  }
  if (protocolQuestId !== undefined) {
    for (const p5d of trace.quest.questStatus5D) {
      if (p5d.questId === protocolQuestId && p5d.filterStatus >= minStatus && p5d.filterStatus !== 0x0c) {
        return true
      }
    }
  }
  return false
}

function evaluateInterActArrival(
  trace: TraceRecordingEvidence,
  questWordIndex: number,
  requiredBitsMask: number,
  arrivalTransition: boolean,
  firstArrivalFrame: number | null,
  expectedCanGoToAct: number | null,
  legacyAct2Kind = false,
): QuestMilestoneEvidenceKind | null {
  if (isPreCompletedInInitialSave(trace.initialQuestWords, questWordIndex, requiredBitsMask)) {
    return null
  }
  if (trace.initialQuestWords === null && trace.quest.questWords28.length > 0) {
    const first28 = trace.quest.questWords28[0]!
    const firstWord = first28.words[questWordIndex] ?? 0
    if ((firstWord & QUEST_REWARD_GRANTED_BIT) !== 0) {
      const emittedBeforeArrival = firstArrivalFrame === null || first28.frame < firstArrivalFrame
      const missingSessionBit13 = (firstWord & 0x2000) === 0
      if (emittedBeforeArrival || missingSessionBit13) {
        return null
      }
    }
  }
  const hasWordBit = hasQuestWordBitmaskTransition(trace, questWordIndex, requiredBitsMask)
  const hasAct61 =
    expectedCanGoToAct !== null && trace.quest.canGoToAct61.some((p) => p.act === expectedCanGoToAct)
  const hasArrival = arrivalTransition || hasAct61
  if (hasWordBit && hasArrival) {
    return legacyAct2Kind ? 'word-bitmask+act2-arrival' : 'word-bitmask+act-arrival'
  }
  if (hasWordBit) return 'word-bitmask'
  if (hasArrival) return legacyAct2Kind ? 'act2-arrival' : 'act-arrival'
  return null
}

/**
 * In-trace advance of a quest's log status to `minStatus` or beyond (`0x0c` = closed is ignored):
 * - an `S2C 0x5D` QuestUpdate for `protocolQuestId` carrying such a status (the DLL sends `0x5D`
 *   when the state changes), or
 * - an `S2C 0x52` QuestLog (answer to `C2S 0x40`) below `minStatus` followed by a later one at or
 *   above it.
 * A single `0x52` that already shows the status proves nothing about this trace, because the save
 * may have started there.
 */
function hasQuestStatusAdvance(
  trace: TraceRecordingEvidence,
  wordIndex: number,
  minStatus: number,
  protocolQuestId: number,
): boolean {
  for (const p5d of trace.quest.questStatus5D) {
    if (
      p5d.questId === protocolQuestId &&
      p5d.filterStatus >= minStatus &&
      p5d.filterStatus !== 0x0c
    ) {
      return true
    }
  }
  let sawBelow = false
  for (const p52 of trace.quest.questHistory52) {
    const st = p52.statusBytes[wordIndex] ?? 0
    if (st === 0x0c) continue
    if (st < minStatus) {
      sawBelow = true
    } else if (sawBelow) {
      return true
    }
  }
  return false
}

/**
 * `true` when the trace proves the quest of `questWordIndex` was neither completed (bit 0) nor
 * reward-pending (bit 1) when the recording started: from the `.d2s` quest words, or, without a
 * bundle, from the first F3+ `S2C 0x28` snapshot. Unknown start state is not "open".
 */
function isQuestKnownOpenAtStart(trace: TraceRecordingEvidence, questWordIndex: number): boolean {
  if (trace.initialQuestWords !== null) {
    return ((trace.initialQuestWords[questWordIndex] ?? 0) & 0x0003) === 0
  }
  const first28 = trace.quest.questWords28[0]
  if (first28 === undefined) return false
  return ((first28.words[questWordIndex] ?? 0) & 0x0003) === 0
}

/**
 * Reviewer `#2056` distinctness proof for `a1q3-akara-decode-scroll`:
 * Picking up `'bks '` already sets `word[4] bit 3 (0x0008)`. Decoding `'bks '` -> `'bkd '` at
 * Akara (`0x6FC86CE0` scroll `0x70`) advances `pQuest+0x0b` to `3` (`S2C 0x52` byte `1+4` >= 3 or
 * `S2C 0x5D` `questId=4, filterStatus>=3`), enables `S2C 0x50` with `questId=4` (Cairn Stone order),
 * and enables Cairn Stones activation (`word[4] & 0x0010`).
 */
function hasA1Q3ScrollDecodeDistinctProof(trace: TraceRecordingEvidence): boolean {
  for (const p50 of trace.quest.questItemState50) {
    if (p50.questId === 4) return true
  }
  if (hasQuestHistoryMinStatus(trace, 4, 3, 4)) {
    return true
  }
  if (hasQuestWordBitmaskTransition(trace, 4, 0x0010)) {
    return true
  }
  return false
}

/**
 * Evaluate whether a single zero-divergence trace satisfies a catalog quest milestone.
 * Returns the evidence kind when verified, or `null` when not proven.
 */
export function evaluateMilestoneOnTrace(
  trace: TraceRecordingEvidence,
  milestone: Act1QuestMilestoneExpectation,
): QuestMilestoneEvidenceKind | null {
  const { milestoneId, questWordIndex, requiredBitsMask } = milestone

  // ---- Act 1 Special Cases (preserved verbatim for K7 compatibility) ----
  if (milestoneId === 'a1q3-akara-decode-scroll') {
    const hasWordBit = hasQuestWordBitmaskTransition(trace, questWordIndex, requiredBitsMask)
    if (hasWordBit && hasA1Q3ScrollDecodeDistinctProof(trace)) {
      return 'word-bitmask+decode-proof'
    }
    return null
  }

  if (questWordIndex === 7) {
    return evaluateInterActArrival(
      trace,
      7,
      requiredBitsMask,
      trace.quest.act2ArrivalTransition,
      trace.quest.firstAct2ArrivalFrame,
      null,
      true,
    )
  }

  // ---- Inter-Act Transitions (Acts 2 -> 3, 3 -> 4, 4 -> 5) ----
  if (milestoneId === 'a2q6-meshif-talk-and-sail' || questWordIndex === 15) {
    return evaluateInterActArrival(
      trace,
      15,
      requiredBitsMask,
      trace.quest.act3ArrivalTransition,
      trace.quest.firstAct3ArrivalFrame,
      3,
    )
  }
  if (milestoneId === 'a3q6-enter-act4-portal' || questWordIndex === 23) {
    return evaluateInterActArrival(
      trace,
      23,
      requiredBitsMask,
      trace.quest.act4ArrivalTransition,
      trace.quest.firstAct4ArrivalFrame,
      4,
    )
  }
  if (milestoneId === 'a4q3-enter-act5' || questWordIndex === 28) {
    return evaluateInterActArrival(
      trace,
      28,
      requiredBitsMask,
      trace.quest.act5ArrivalTransition,
      trace.quest.firstAct5ArrivalFrame,
      5,
    )
  }

  // ---- A5Q6 Destruction's End Portal (SPEC C9: accept S2C 0x61 0x07 directly) ----
  if (milestoneId === 'a5q6-destruction-end-portal') {
    if (isSpecificBitPreSetInInitialSave(trace.initialQuestWords, 40, 0x0400)) {
      return null
    }
    const has6107 = trace.quest.normalCompletion61
    const hasWordBit = hasQuestWordBitmaskTransition(trace, 40, 0x0400, {
      ignoreBit0PreCompletion: true,
    })
    if (hasWordBit && has6107) return 'word-bitmask+completion-61-07'
    if (has6107) return 'completion-61-07'
    if (hasWordBit) return 'word-bitmask'
    return null
  }

  // ---- Consumable Quest Rewards (`ass` Book of Skill, `xyz` Potion of Life) ----
  // `ITEMS_UseInventoryItem_6FCF9BF0` (accepted `C2S 0x20`) clears the pending bit, adds the stat
  // and consumes the item. Lifting the item to the cursor (`C2S 0x19`) does none of that.
  if (milestoneId === 'a2q1-use-book') {
    if (hasQuestWordBitClearTransition(trace, 9, 0x0020)) return 'word-bitmask-clear'
    if (
      trace.quest.usedQuestItemCodes.includes('ass') &&
      trace.quest.observedStatUpdateIds.includes(5)
    ) {
      return 'item-evidence'
    }
    return null
  }
  if (milestoneId === 'a3q1-drink-potion') {
    if (hasQuestWordBitClearTransition(trace, 20, 0x0020)) return 'word-bitmask-clear'
    if (
      trace.quest.usedQuestItemCodes.includes('xyz') &&
      trace.quest.observedStatUpdateIds.includes(7)
    ) {
      return 'item-evidence'
    }
    return null
  }

  // ---- SpecialQuestEvent `S2C 0x89` + Bitmask Milestones ----
  if (milestoneId === 'a2q2-open-orifice') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 10, 0x2001)) return null
    const hasBit = hasQuestWordBitmaskTransition(trace, 10, 0x2001)
    const has89 = hasSpecialQuestEvent(trace, 0x03)
    if (hasBit && has89) return 'word-bitmask+special-event'
    if (hasBit) return 'word-bitmask'
    if (has89) return 'special-event'
    return null
  }
  if (milestoneId === 'a3q3-smash-orb') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 18, 0x2001)) return null
    const hasBit = hasQuestWordBitmaskTransition(trace, 18, 0x2001)
    const has89 = hasSpecialQuestEvent(trace, 0x0a)
    if (hasBit && has89) return 'word-bitmask+special-event'
    if (hasBit) return 'word-bitmask'
    if (has89) return 'special-event'
    return null
  }
  if (milestoneId === 'a4q2-smash-forge') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 27, 0x2002)) return null
    const hasBit = hasQuestWordBitmaskTransition(trace, 27, 0x2002)
    const has89 = hasSpecialQuestEvent(trace, 0x0e)
    if (hasBit && has89) return 'word-bitmask+special-event'
    if (hasBit) return 'word-bitmask'
    if (has89) return 'special-event'
    return null
  }

  // ---- Quest Item Acquisition From The World (SPEC §2.3: object / drop in a given level) ----
  // Credit needs the item to enter the world in this trace (ground-origin item unit that the
  // player then picks up) in the level SPEC §2.3 names. An item seeded by the prerequisite save,
  // or one that is only moved between containers / cursor, never qualifies. Where a quest-word
  // bit is set by the pickup handler itself, that bit transition is accepted as well.
  const worldAcquisition = WORLD_ACQUISITION_MILESTONE_RULES[milestoneId]
  if (worldAcquisition !== undefined) {
    const { code, wordIdx, levelId, pickupBitMask, requiredKilledClassId } = worldAcquisition
    if ((trace.initialItemCodes ?? []).includes(code)) return null
    if (isPreCompletedInInitialSave(trace.initialQuestWords, wordIdx, pickupBitMask ?? 0x0001)) {
      return null
    }
    if (pickupBitMask !== undefined && hasQuestWordBitmaskTransition(trace, wordIdx, pickupBitMask)) {
      return 'word-bitmask'
    }
    if (
      trace.quest.groundAcquiredQuestItemCodes.includes(code) &&
      (levelId === undefined || trace.levelIds.includes(levelId)) &&
      (requiredKilledClassId === undefined ||
        trace.quest.killedMonsterClassIds.includes(requiredKilledClassId))
    ) {
      return 'item-evidence'
    }
    return null
  }

  // ---- Horadric Cube Transmutes (SPEC §2.3: `C2S 0x4F wButton=0x18`) ----
  // Credit needs either the grounded transmute bitmask transition (e.g. `w10` bit 11 = `0x0800`
  // set directly by `0x6FC92D3E -> 0x6FCE6CA0` when transmuting `'hst '`) or an accepted transmute
  // input, every ingredient consumed, and the output created as a new item unit not in the save.
  const transmute = CUBE_TRANSMUTE_MILESTONE_RULES[milestoneId]
  if (transmute !== undefined) {
    if ((trace.initialItemCodes ?? []).includes(transmute.outputCode)) return null
    if (
      isPreCompletedInInitialSave(
        trace.initialQuestWords,
        transmute.wordIdx,
        transmute.transmuteBitMask ?? 0x0001,
      )
    ) {
      return null
    }
    if (
      transmute.transmuteBitMask !== undefined &&
      hasQuestWordBitmaskTransition(trace, transmute.wordIdx, transmute.transmuteBitMask)
    ) {
      return 'word-bitmask'
    }
    if (
      trace.quest.acceptedCubeTransmuteCount > 0 &&
      trace.quest.grantedQuestItemCodes.includes(transmute.outputCode) &&
      transmute.ingredientCodes.every((c) => trace.quest.consumedQuestItemCodes.includes(c)) &&
      transmute.groundAcquiredCodes.every((c) =>
        trace.quest.groundAcquiredQuestItemCodes.includes(c),
      )
    ) {
      return 'item-evidence'
    }
    return null
  }

  // A3Q1: Meshif takes the Jade Figurine and hands out the Golden Bird (SPEC §2.3, scroll 0x211).
  if (milestoneId === 'a3q1-meshif-bird') {
    if ((trace.initialItemCodes ?? []).includes('g34')) return null
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 20, 0x0001)) return null
    if (
      trace.quest.consumedQuestItemCodes.includes('j34') &&
      (trace.quest.grantedQuestItemCodes.includes('g34') ||
        trace.quest.groundAcquiredQuestItemCodes.includes('g34'))
    ) {
      return 'item-evidence'
    }
    return null
  }

  // A5Q3: Malah hands out the thawing potion (scroll 0x4E9F) only after Frozen Anya was found;
  // quest status 4 = `qstsa5q33` (`kb/quests/d2game-quest-item-grant-pickup-113c.md` §2).
  if (milestoneId === 'a5q3-malah-potion') {
    if ((trace.initialItemCodes ?? []).includes('ice')) return null
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 37, 0x0003)) return null
    if (
      trace.quest.grantedQuestItemCodes.includes('ice') ||
      trace.quest.groundAcquiredQuestItemCodes.includes('ice')
    ) {
      return 'item-evidence'
    }
    if (hasQuestStatusAdvance(trace, 37, 4, 0x21)) return 'status-evidence'
    return null
  }

  // A5Q3: finding Frozen Anya (`Obj 558` OperateFn 67 `0x6FC7CD50` + scroll `0x4EA3` `0x6FC7FAC5`)
  // advances per-game `fState=4` and sends `S2C 0x5D 21 00 03` (`qstsa5q32`) without setting any
  // bit on word 37 (`kb/quests/d2game-quest-item-grant-pickup-113c.md` §2).
  if (milestoneId === 'a5q3-find-anya') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 37, 0x0003)) return null
    if (hasQuestStatusAdvance(trace, 37, 3, 0x21)) return 'status-evidence'
    return null
  }

  // A4Q2: placing the Soulstone drives Obj 376 from mode 0 to 1 and 2 (SPEC §2.3). Only a mode
  // change of the forge seen in this trace counts; a forge merely assigned in mode 1/2 does not.
  if (milestoneId === 'a4q2-place-soulstone') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 27, 0x0003)) return null
    if (
      trace.quest.objectModeTransitions.includes('376:0>1') ||
      trace.quest.objectModeTransitions.includes('376:0>2')
    ) {
      return 'encounter-evidence'
    }
    if (hasQuestWordBitmaskTransition(trace, 27, 0x2002) || hasSpecialQuestEvent(trace, 0x0e)) {
      return 'special-event'
    }
    return null
  }

  // ---- Zone / Encounter / Reward-Tier Multi-Act Milestones ----
  // A2Q3: the milestone is entering L44 while the quest is still open (SPEC §2.3); the bit is the
  // "sequence >= 1" state written by `ACT2Q3_UnitIterate_SyncQuestProgress_6FCE3750`.
  if (milestoneId === 'a2q3-enter-eclipse') {
    if (!isQuestKnownOpenAtStart(trace, 11)) return null
    if (hasQuestWordBitmaskTransition(trace, 11, requiredBitsMask)) return 'word-bitmask'
    if (trace.levelIds.includes(44)) return 'encounter-evidence'
    return null
  }

  // A2Q4: Drognan (0x175) sets w12 bit 2 (0x0004) via 0x6FCE8889 -> 0x6FCE5D10 and Jerhyn (0x179)
  // sets w12 bit 3 (0x0008) via 0x6FCE88C9 -> 0x6FCE3550 (combined grounded mask 0x000C; bit 2
  // alone never qualifies). Also accepts direct scroll + Harem L50 evidence when no 0x28 is present.
  if (milestoneId === 'a2q4-drognan-jerhyn') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 12, 0x000c)) return null
    if (!isQuestKnownOpenAtStart(trace, 12)) return null
    if (hasQuestWordBitmaskTransition(trace, 12, 0x000c)) {
      return 'word-bitmask'
    }
    if (
      trace.quest.acceptedQuestScrollIds.includes(0x175) &&
      trace.quest.acceptedQuestScrollIds.includes(0x179) &&
      trace.levelIds.includes(50)
    ) {
      return 'npc-scroll-evidence'
    }
    return null
  }

  if (milestoneId === 'a3q2-asheara-merc') {
    if (hasQuestWordBitmaskTransition(trace, 19, 0x0080, { ignoreBit0PreCompletion: true })) {
      return 'word-bitmask'
    }
    return null
  }

  if (milestoneId === 'a3q5-kill-council') {
    if (
      hasQuestWordBitmaskTransition(trace, 21, 0x2010) ||
      hasQuestWordBitmaskTransition(trace, 21, 0x2001)
    ) {
      return 'word-bitmask'
    }
    return null
  }

  // A4Q3: all three seal bosses killed in this trace and Diablo (243) spawned in L108.
  if (milestoneId === 'a4q3-open-seals-bosses') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 26, 0x0003)) return null
    if (
      trace.levelIds.includes(108) &&
      trace.rawMonsterClassIds.includes(243) &&
      [306, 312, 362].every((c) => trace.quest.killedMonsterClassIds.includes(c))
    ) {
      return 'encounter-evidence'
    }
    return null
  }

  // SPEC C8: A5Q2 Pen 3 sets w36 & 0x2002 plus ONE of reward tier bits 0x0020 (15), 0x0040 (14), 0x0080 (12-13)
  if (milestoneId === 'a5q2-free-barbarians') {
    if (
      hasQuestWordBitmaskTransition(trace, 36, 0x2022) ||
      hasQuestWordBitmaskTransition(trace, 36, 0x2042) ||
      hasQuestWordBitmaskTransition(trace, 36, 0x2082)
    ) {
      return 'word-bitmask'
    }
    return null
  }

  // A5Q5: the three Ancients (540..542) exist as monsters only after the altar awakens them
  // (statues are 537..539, `kb/monsters/d2game-spirit-trappedsoul-idle-align-ai-113c.md`).
  if (milestoneId === 'a5q5-wake-ancients') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 39, 0x0003)) return null
    if (
      trace.levelIds.includes(120) &&
      trace.rawMonsterClassIds.includes(540) &&
      trace.rawMonsterClassIds.includes(541) &&
      trace.rawMonsterClassIds.includes(542)
    ) {
      return 'encounter-evidence'
    }
    return null
  }

  // A5Q6: all five wave classes killed in this trace AND the post-wave signal SPEC §2.3 names
  // (Baal leaves through Obj 563: its mode changes, or the player reaches L132 behind it).
  // Seeing wave 5 spawn proves nothing about clearing it.
  if (milestoneId === 'a5q6-clear-throne-waves') {
    if (isPreCompletedInInitialSave(trace.initialQuestWords, 40, 0x0003)) return null
    const allWavesKilled = [62, 105, 557, 558, 571].every((c) =>
      trace.quest.killedMonsterClassIds.includes(c),
    )
    const portalOpened =
      trace.levelIds.includes(132) ||
      trace.quest.objectModeTransitions.some((t) => t.startsWith('563:'))
    if (trace.levelIds.includes(131) && allWavesKilled && portalOpened) {
      return 'encounter-evidence'
    }
    return null
  }

  // ---- Cow Portal Milestones (Word 4 bits 10/11 — must NOT collide with A1Q3 Word 4 bit 0!) ----
  if (milestoneId === 'cow-transmute-portal') {
    if (isSpecificBitPreSetInInitialSave(trace.initialQuestWords, 4, 0x0800)) return null
    if (hasQuestWordBitmaskTransition(trace, 4, 0x0800, { ignoreBit0PreCompletion: true })) {
      return 'word-bitmask'
    }
    // Without the bit: an accepted transmute that consumed both ingredients, followed by the
    // player reaching L39 through the portal it spawned in L1.
    if (
      !isSpecificBitPreSetInInitialSave(trace.initialQuestWords, 4, 0x0400) &&
      trace.quest.acceptedCubeTransmuteCount > 0 &&
      trace.quest.consumedQuestItemCodes.includes('leg') &&
      trace.quest.consumedQuestItemCodes.includes('tbk') &&
      trace.levelIds.includes(1) &&
      trace.levelIds.includes(39)
    ) {
      return 'item-evidence'
    }
    return null
  }

  // SPEC §2.3: the Cow King kill sets the player's `w4 & 0x0400`. Entering L39 or seeing a
  // Hell Bovine is not a kill, and the Cow King shares class 391 with every other cow.
  if (milestoneId === 'cow-enter-and-clear') {
    if (isSpecificBitPreSetInInitialSave(trace.initialQuestWords, 4, 0x0400)) return null
    if (hasQuestWordBitmaskTransition(trace, 4, 0x0400, { ignoreBit0PreCompletion: true })) {
      return 'word-bitmask'
    }
    return null
  }

  // Every remaining milestone is credited by its quest-word bits only. A milestone whose mask
  // has no source (`UNGROUNDED_QUEST_MILESTONE_IDS` / `QUEST_MILESTONE_MASK_SOURCES`) must have
  // been handled by a grounded Option A trace rule above and can never earn bitmask credit here.
  if (
    UNGROUNDED_QUEST_MILESTONE_IDS.has(milestoneId) ||
    UNSOURCED_QUEST_MILESTONE_IDS.has(milestoneId) ||
    QUEST_MILESTONE_MASK_SOURCES[milestoneId]?.source === 'none'
  ) {
    return null
  }
  if (hasQuestWordBitmaskTransition(trace, questWordIndex, requiredBitsMask)) {
    return 'word-bitmask'
  }
  return null
}

// ============================================================================
// Tier 1 / Tier 2 / Tier 3 Aggregated Metrics Types
// ============================================================================

export interface RecordingParityTier {
  readonly totalRecordings: number
  readonly zeroDivergenceCount: number
  readonly divergedCount: number
  readonly blockedCount: number
  readonly recordingZeroDivergencePct: number | null
  readonly framesCompared: number
  readonly matchingFrames: number
  readonly frameMatchPct: number | null
}

export interface GroupCatalogStatus {
  readonly group: CatalogGroupId
  readonly totalCells: number
  readonly zeroDivergenceCells: number
  readonly divergedCells: number
  readonly blockedCells: number
  readonly unrunCells: number
  /** Diverged / blocked cells that are documented exceptions (subset of the two counts above). */
  readonly exceptedCells: number
}

/** One documented exception (Q2 rule), listed by name so it is never mistaken for coverage. */
export interface DocumentedExceptionSummary {
  readonly name: string
  readonly source: 'manual' | 'bot'
  readonly cellId: string | null
  readonly group: string | null
  readonly outcome: 'diverged' | 'blocked'
  readonly issue: number
  readonly exceptionKbProof: string
  readonly exceptionReason: string
}

export interface BotCatalogProgress {
  readonly loadedScopes: readonly ActScope[]
  readonly totalCells: number
  readonly zeroDivergenceCells: number
  readonly divergedCells: number
  readonly blockedCells: number
  readonly unrunCells: number
  /** Diverged / blocked cells that are documented exceptions (subset of the two counts above). */
  readonly exceptedCells: number
  readonly catalogZeroDivergencePct: number
  readonly byGroup: readonly GroupCatalogStatus[]
  readonly extraBotRecordingsOutsideCatalog: readonly string[]
}

export interface ActLevelCoverageSummary {
  readonly scope: ActScope
  readonly coveredIds: readonly number[]
  readonly coveredCount: number
  readonly denominator: number
  readonly pct: number
  readonly missingIds: readonly number[]
}

export interface LevelCoverageMetrics {
  readonly observedAllIds: readonly number[]
  readonly act1NormalCoveredIds: readonly number[]
  readonly act1NormalCoveredCount: number
  readonly act1NormalDenominator: number
  readonly act1NormalPct: number
  readonly act1NormalMissingIds: readonly number[]
  readonly globalNormalPlayableCoveredIds: readonly number[]
  readonly globalNormalPlayableCoveredCount: number
  readonly globalNormalPlayableDenominator: number
  readonly globalNormalPlayablePct: number
  readonly globalNormalPlayableMissingIds: readonly number[]
  readonly globalCoveredIds: readonly number[]
  readonly globalCoveredCount: number
  readonly globalDenominator: number
  readonly globalPct: number
  readonly excludedCowLevelObserved: boolean
  readonly act2TownObserved: boolean
  readonly byAct: Readonly<Record<ActScope, ActLevelCoverageSummary>>
}

export interface ActMonsterCoverageSummary {
  readonly scope: ActScope
  readonly levelsTxtCoveredIds: readonly number[]
  readonly levelsTxtCoveredCount: number
  readonly levelsTxtDenominator: number
  readonly levelsTxtPct: number
  readonly levelsTxtMissingIds: readonly number[]
  readonly presetBossCoveredIds: readonly number[]
  readonly presetBossCoveredCount: number
  readonly presetBossDenominator: number
  readonly presetBossPct: number
  readonly presetBossMissingIds: readonly number[]
  readonly combinedHostileCoveredCount: number
  readonly combinedHostileDenominator: number
  readonly combinedHostilePct: number
}

export interface MonAiCoverageMetrics {
  readonly coveredIds: readonly number[]
  readonly coveredNames: readonly string[]
  readonly coveredCount: number
  readonly usedDenominator: number
  readonly totalMonAiRows: number
  readonly pct: number
  readonly reachableCoveredCount: number
  readonly reachableDenominator: number
  readonly reachablePct: number
  readonly reachableMissingIds: readonly number[]
  readonly reachableMissingNames: readonly string[]
  readonly deprecatedIds: readonly number[]
  readonly deprecatedNames: readonly string[]
  readonly deprecatedCount: number
  readonly deprecatedObservedIds: readonly number[]
  readonly unreferencedIds: readonly number[]
  readonly unreferencedNames: readonly string[]
  readonly nonNpcCoveredCount: number
  readonly nonNpcUsedDenominator: number
  readonly nonNpcPct: number
  readonly nonNpcReachableCoveredCount: number
  readonly nonNpcReachableDenominator: number
  readonly nonNpcReachablePct: number
  readonly nonNpcReachableMissingIds: readonly number[]
  readonly nonNpcReachableMissingNames: readonly string[]
  readonly nonNpcDeprecatedIds: readonly number[]
  readonly nonNpcNpcOnlyAfterExclusionIds: readonly number[]
  readonly expansionCoveredIds: readonly number[]
  readonly expansionCoveredNames: readonly string[]
  readonly expansionCoveredCount: number
  readonly expansionDenominator: number
  readonly expansionPct: number
  readonly expansionSummonClassesCoveredIds: readonly number[]
  readonly expansionSummonClassesCoveredCount: number
  readonly expansionSummonClassesDenominator: number
  readonly expansionSummonClassesPct: number
}

export interface MonsterCoverageMetrics {
  readonly act1LevelsTxtCoveredIds: readonly number[]
  readonly act1LevelsTxtCoveredCount: number
  readonly act1LevelsTxtDenominator: number
  readonly act1LevelsTxtPct: number
  readonly act1LevelsTxtMissingIds: readonly number[]
  readonly act1PresetBossCoveredIds: readonly number[]
  readonly act1PresetBossCoveredCount: number
  readonly act1PresetBossDenominator: number
  readonly act1PresetBossPct: number
  readonly act1PresetBossMissingIds: readonly number[]
  readonly act1CombinedHostileCoveredIds: readonly number[]
  readonly act1CombinedHostileCoveredCount: number
  readonly act1CombinedHostileDenominator: number
  readonly act1CombinedHostilePct: number
  readonly globalNormalLevelsTxtCoveredIds: readonly number[]
  readonly globalNormalLevelsTxtCoveredCount: number
  readonly globalNormalLevelsTxtDenominator: number
  readonly globalNormalLevelsTxtPct: number
  readonly globalNormalLevelsTxtMissingIds: readonly number[]
  readonly globalPresetBossSlotsCoveredCount: number
  readonly globalPresetBossSlotsDenominator: number
  readonly globalPresetBossSlotsPct: number
  readonly globalEnabledNonNpcCoveredIds: readonly number[]
  readonly globalEnabledNonNpcCoveredCount: number
  readonly globalEnabledNonNpcDenominator: number
  readonly globalEnabledNonNpcPct: number
  readonly globalReachableNonNpcCoveredIds: readonly number[]
  readonly globalReachableNonNpcCoveredCount: number
  readonly globalReachableNonNpcDenominator: number
  readonly globalReachableNonNpcPct: number
  readonly globalReachableNonNpcMissingIds: readonly number[]
  readonly deprecatedNonNpcIds: readonly number[]
  readonly deprecatedNonNpcCount: number
  readonly deprecatedNonNpcObservedIds: readonly number[]
  readonly deprecatedNpcIds: readonly number[]
  readonly deprecatedNpcObservedIds: readonly number[]
  readonly globalEnabledTotalRows: number
  readonly globalNpcRowsExcluded: number
  readonly globalMonStatsTotalRows: number
  readonly excludedNpcIdsObserved: readonly number[]
  readonly byAct: Readonly<Record<ActScope, ActMonsterCoverageSummary>>
  readonly monAi: MonAiCoverageMetrics
}

export interface SkillCoverageMetrics {
  readonly selectedAllIds: readonly number[]
  readonly selectedClassicIds: readonly number[]
  readonly selectedLodIds: readonly number[]
  readonly selectedClassicCount: number
  readonly classicDenominator: number
  readonly selectedClassicPct: number
  readonly classicSelectableDenominator: number
  readonly selectedClassicSelectablePct: number
  readonly selectedLodCount: number
  readonly lodDenominator: number
  readonly selectedLodPct: number
  readonly lodSelectableDenominator: number
  readonly selectedLodSelectablePct: number
  readonly selectedAllCount: number
  readonly totalSkillsTxtDenominator: number
  readonly castAllIds: readonly number[]
  readonly castClassicIds: readonly number[]
  readonly castLodIds: readonly number[]
  readonly castClassicCount: number
  readonly castClassicPct: number
  readonly classicCastableDenominator: number
  readonly castClassicCastablePct: number
  readonly castLodCount: number
  readonly castLodPct: number
  readonly lodCastableDenominator: number
  readonly castLodCastablePct: number
  readonly castAllCount: number
  readonly totalSelectPackets: number
  readonly totalCastPackets: number
  readonly unattributedCastPackets: number
  readonly selectedByClass: Readonly<Record<string, number>>
  readonly castByClass: Readonly<Record<string, number>>
}

export interface QuestS2CPacketCounts {
  readonly pkt28QuestInfo: number
  readonly pkt29GameQuestLog: number
  readonly pkt5DQuestStatus: number
  readonly pkt50QuestItemState: number
  readonly pkt52QuestHistory: number
  readonly pkt61CanGoToAct: number
  readonly pkt89SpecialQuestEvent: number
  readonly pkt03LoadAct: number
}

export interface ActQuestCoverageSummary {
  readonly scope: ActScope
  readonly verifiedFullQuestsCount: number
  readonly questDenominator: number
  readonly questPct: number
  readonly verifiedMilestonesCount: number
  readonly milestoneDenominator: number
  readonly milestonePct: number
}

export interface QuestCoverageMetrics {
  readonly verifiedFullQuestsCount: number
  readonly act1QuestDenominator: number
  readonly act1QuestPct: number
  readonly globalVerifiedFullQuestsCount: number
  readonly globalQuestDenominator: number
  readonly globalQuestPct: number
  readonly verifiedMilestonesCount: number
  readonly act1MilestoneDenominator: number
  readonly act1MilestonePct: number
  readonly globalVerifiedMilestonesCount: number
  readonly globalMilestoneDenominator: number
  readonly globalMilestonePct: number
  readonly cowPortalVerified: boolean
  readonly cowPortalVerifiedMilestonesCount: number
  readonly cowPortalMilestoneDenominator: number
  readonly totalWithCowVerifiedMilestonesCount: number
  readonly totalWithCowMilestoneDenominator: number
  readonly totalWithCowMilestonePct: number
  readonly chains: readonly QuestChainVerification[]
  readonly allChains: readonly QuestChainVerification[]
  readonly byAct: Readonly<Record<ActScope, ActQuestCoverageSummary>>
  readonly s2cPacketCounts: QuestS2CPacketCounts
}

export interface ProtocolCoverageMetrics {
  readonly c2sFunctionalCoveredOpcodes: readonly number[]
  readonly c2sFunctionalCoveredCount: number
  readonly c2sFunctionalDenominator: number
  readonly c2sFunctionalPct: number
  readonly c2sFunctionalMissingOpcodes: readonly number[]
  readonly c2sSinglePlayerCoveredCount: number
  readonly c2sSinglePlayerDenominator: number
  readonly c2sSinglePlayerPct: number
  readonly c2sExcludedOpcodes: readonly number[]
  readonly c2sExcludedObservedOpcodes: readonly number[]
  readonly c2sEffectiveCoveredCount: number
  readonly c2sEffectiveDenominator: number
  readonly c2sEffectivePct: number
  readonly c2sEffectiveMissingOpcodes: readonly number[]
  readonly c2sSinglePlayerEffectiveCoveredCount: number
  readonly c2sSinglePlayerEffectiveDenominator: number
  readonly c2sSinglePlayerEffectivePct: number
  readonly c2sSinglePlayerEffectiveMissingOpcodes: readonly number[]
  readonly c2sAllAcceptedOpcodes: readonly number[]
  readonly s2cReachableCoveredOpcodes: readonly number[]
  readonly s2cReachableCoveredCount: number
  readonly s2cReachableDenominator: number
  readonly s2cReachablePct: number
  readonly s2cReachableMissingOpcodes: readonly number[]
  readonly s2cSinglePlayerCoveredCount: number
  readonly s2cSinglePlayerDenominator: number
  readonly s2cSinglePlayerPct: number
  readonly s2cExcludedF3Opcodes: readonly number[]
  readonly s2cExcludedF3ObservedOpcodes: readonly number[]
  readonly s2cStrictlyUnreachableObservedOpcodes: readonly number[]
  readonly s2cEffectiveF3CoveredCount: number
  readonly s2cEffectiveF3Denominator: number
  readonly s2cEffectiveF3Pct: number
  readonly s2cEffectiveF3MissingOpcodes: readonly number[]
  readonly s2cSinglePlayerEffectiveF3CoveredCount: number
  readonly s2cSinglePlayerEffectiveF3Denominator: number
  readonly s2cSinglePlayerEffectiveF3Pct: number
  readonly s2cSinglePlayerEffectiveF3MissingOpcodes: readonly number[]
  readonly s2cAllObservedOpcodes: readonly number[]
}

export interface DifficultyCoverageRow {
  readonly difficulty: 0 | 1 | 2
  readonly label: 'Normal (d=0)' | 'Nightmare (d=1)' | 'Hell (d=2)'
  readonly recordingCount: number
  readonly framesScanned: number
  readonly observedLevelIds: readonly number[]
  readonly observedLevelCount: number
  readonly observedNonNpcMonsterIds: readonly number[]
  readonly observedNonNpcMonsterCount: number
  readonly exercisedPlayersX: readonly number[]
  /** Sorted subset of `observedLevelIds` in `1..132` (excluding Hell-only Ubers `133..136`). */
  readonly observedNormalPlayableLevelIds: readonly number[]
  /** Count of observed Normal-playable levels (`L1..L132`, out of `132`). */
  readonly observedNormalPlayableLevelCount: number
  /** Sorted Normal-playable level IDs (`1..132`) missing in this difficulty. */
  readonly missingNormalPlayableLevelIds: readonly number[]
  /** Verified zero-divergence recording count observing each player `classId` (`0..6`) in F3+ `t0[1]`. */
  readonly charClassRecordingCounts: Readonly<Record<PlayerCharClassId113c, number>>
  /** Number of player character classes (`0..6`) with `>= 2` verified recordings in this difficulty. */
  readonly charClassesWithMin2Count: number
  /** Verified zero-divergence recording count where each `classId` (`0..6`) is the primary client (`t0[uid=1]`). */
  readonly primaryCharClassRecordingCounts: Readonly<Record<PlayerCharClassId113c, number>>
  /** Number of player character classes (`0..6`) with `>= 2` primary-client verified recordings in this difficulty. */
  readonly primaryCharClassesWithMin2Count: number
  /** Maximum `framesScanned` (F3+) observed in a single verified recording for this difficulty. */
  readonly maxRecordingFramesScanned: number
  /** Count of verified recordings with `framesScanned >= LONG_RECORDING_MIN_FRAMES_113C` (`45,000`). */
  readonly longRecordingCount: number
  /** Count of verified recordings where authoritative `isMultiClientTrace === true`. */
  readonly multiClientRecordingCount: number
}

export interface DifficultyPlayersCoverageMetrics {
  readonly byDifficulty: readonly [
    DifficultyCoverageRow,
    DifficultyCoverageRow,
    DifficultyCoverageRow,
  ]
  readonly exercisedPlayersX: readonly number[]
  readonly recordingsByPlayersX: Readonly<Record<number, number>>
}

export interface Act5GuestMonsterCoverageMetrics {
  readonly nmRecordingCount: number
  readonly hellRecordingCount: number
  readonly activeLevelCoveredIds: readonly number[]
  readonly activeLevelCoveredCount: number
  readonly activeLevelDenominator: number
  readonly activeLevelPct: number
  readonly missingActiveLevelIds: readonly number[]
  readonly nmonCoveredIds: readonly number[]
  readonly nmonCoveredCount: number
  readonly nmonDenominator: number
  readonly nmonPct: number
  readonly missingNmonIds: readonly number[]
  readonly l110UnlockedCoveredIds: readonly number[]
  readonly l110UnlockedCoveredCount: number
  readonly l110UnlockedDenominator: number
  readonly missingL110UnlockedIds: readonly number[]
  readonly guestMinionCoveredIds: readonly number[]
  readonly guestMinionCoveredCount: number
  readonly guestMinionDenominator: number
  readonly missingGuestMinionIds: readonly number[]
  readonly requiredCoveredIds: readonly number[]
  readonly requiredCoveredCount: number
  readonly requiredDenominator: number
  readonly requiredPct: number
  readonly missingRequiredIds: readonly number[]
  readonly complete: boolean
}

export interface PandemoniumWorldEventCoverageMetrics {
  readonly hellRecordingCount: number
  readonly levelCoveredIds: readonly number[]
  readonly levelCoveredCount: number
  readonly levelDenominator: number
  readonly levelPct: number
  readonly missingLevelIds: readonly number[]
  readonly classCoveredIds: readonly number[]
  readonly classCoveredCount: number
  readonly classDenominator: number
  readonly classPct: number
  readonly missingClassIds: readonly number[]
  readonly bossObservedIds: readonly number[]
  readonly bossObservedCount: number
  readonly bossKilledIds: readonly number[]
  readonly bossKilledCount: number
  readonly bossDenominator: number
  readonly missingBossKilledIds: readonly number[]
  readonly summonClassCoveredIds: readonly number[]
  readonly summonClassCoveredCount: number
  readonly summonClassDenominator: number
  readonly missingSummonClassIds: readonly number[]
  readonly monAiCoveredIds: readonly number[]
  readonly monAiCoveredCount: number
  readonly monAiDenominator: number
  readonly missingMonAiIds: readonly number[]
  readonly complete: boolean
}

export interface ContentCoverageSlice {
  readonly verifiedRecordingCount: number
  readonly verifiedRecordingNames: readonly string[]
  readonly levels: LevelCoverageMetrics
  readonly monsters: MonsterCoverageMetrics
  readonly skills: SkillCoverageMetrics
  readonly quests: QuestCoverageMetrics
  readonly protocol: ProtocolCoverageMetrics
  readonly difficultyPlayers: DifficultyPlayersCoverageMetrics
  readonly act5Guests: Act5GuestMonsterCoverageMetrics
  readonly pandemoniumWorldEvent: PandemoniumWorldEventCoverageMetrics
}

export interface DivergedSupplementalSlice {
  readonly divergedRecordingCount: number
  readonly divergedRecordingNames: readonly string[]
  readonly act1LevelIdsObserved: readonly number[]
  readonly act1HostileMonsterIdsObserved: readonly number[]
  readonly selectedSkillIdsObserved: readonly number[]
  readonly castSkillIdsObserved: readonly number[]
}

export interface DllFunctionCoverageTier {
  readonly d2CommonExecuted: number
  readonly d2CommonTotal: number
  readonly d2CommonPct: number
  readonly d2CommonRegisteredUnreached: number
  readonly d2GameExecuted: number
  readonly d2GameTotal: number
  readonly d2GamePct: number
  readonly d2GameRegisteredUnreached: number
  readonly combinedExecuted: number
  readonly combinedTotal: number
  readonly combinedPct: number
  readonly floorExecuted: number
  readonly floorPct: number
  readonly floorPassed: boolean
}

export interface ParityMetricsReport {
  readonly schemaVersion: 1
  readonly tier1: {
    readonly manual: RecordingParityTier
    readonly bot: RecordingParityTier
    readonly combined: RecordingParityTier
    readonly botCatalog: BotCatalogProgress
    /**
     * Every documented exception across both manifests. Excepted recordings are diverged or
     * blocked: they never feed Tier 2 coverage and are reported here, apart from ordinary
     * divergences.
     */
    readonly documentedExceptions: readonly DocumentedExceptionSummary[]
  }
  readonly tier2: {
    readonly manual: ContentCoverageSlice
    readonly bot: ContentCoverageSlice
    readonly combined: ContentCoverageSlice
    readonly divergedSupplemental: DivergedSupplementalSlice
  }
  readonly tier3: DllFunctionCoverageTier
}

export interface ComputeParityMetricsOptions {
  readonly manualDir?: string
  readonly botDir?: string
  readonly catalogPath?: string
  readonly mpqDir?: string
  readonly extractedData?: Act1ExtractedCatalogData
  readonly worldData?: NormalWorldCatalogData
  readonly act5GuestPool?: Act5GuestMonsterPoolData
  readonly catalog?: Act1CatalogDocument
  /** Optional explicit list of per-Act catalogs to aggregate across (overrides auto-discovery). */
  readonly catalogs?: readonly (Act1CatalogDocument | ActCatalogDocument)[]
  /** Optional override for Tier 3 DLL function coverage (used by unit tests). */
  readonly dllCoverageOverride?: DllFunctionCoverageTier
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0
  return Math.round((numerator * 10000) / denominator) / 100
}

export function isVerifiedZeroDivergenceEntry(entry: PlayRecordingManifestEntry): boolean {
  return (
    entry.outcome !== 'blocked' &&
    entry.dllFirstDivergence === null &&
    entry.dllFirstStateDivergence === null
  )
}

function computeRecordingParityTier(
  recordings: readonly PlayRecordingManifestEntry[],
): RecordingParityTier {
  let zeroDivergenceCount = 0
  let divergedCount = 0
  let blockedCount = 0
  let framesCompared = 0
  let matchingFrames = 0

  for (const entry of recordings) {
    if (entry.outcome === 'blocked') {
      blockedCount += 1
      continue
    }
    framesCompared += entry.dllFramesCompared
    matchingFrames += entry.dllMatchingFrames
    if (isVerifiedZeroDivergenceEntry(entry)) {
      zeroDivergenceCount += 1
    } else {
      divergedCount += 1
    }
  }

  const totalRecordings = recordings.length
  return {
    totalRecordings,
    zeroDivergenceCount,
    divergedCount,
    blockedCount,
    recordingZeroDivergencePct:
      totalRecordings > 0 ? roundPct(zeroDivergenceCount, totalRecordings) : null,
    framesCompared,
    matchingFrames,
    frameMatchPct: framesCompared > 0 ? roundPct(matchingFrames, framesCompared) : null,
  }
}

export function computeBotCatalogProgress(
  botManifest: PlayRecordingManifest,
  catalogsInput: Act1CatalogDocument | ActCatalogDocument | readonly (Act1CatalogDocument | ActCatalogDocument)[],
): BotCatalogProgress {
  const catalogs: readonly (Act1CatalogDocument | ActCatalogDocument)[] = Array.isArray(catalogsInput)
    ? catalogsInput
    : [catalogsInput]

  const allCells: ActCatalogCell[] = []
  const loadedScopes: ActScope[] = []
  const groupOrder: CatalogGroupId[] = []
  const seenGroups = new Set<CatalogGroupId>()

  for (const cat of catalogs) {
    const scope = cat.act as ActScope
    if (!loadedScopes.includes(scope)) {
      loadedScopes.push(scope)
    }
    const scopeGroups = ACT_GROUP_IDS_BY_SCOPE[scope] ?? ACT1_GROUP_IDS
    for (const g of scopeGroups) {
      if (!seenGroups.has(g)) {
        seenGroups.add(g)
        groupOrder.push(g)
      }
    }
    for (const cell of cat.cells) {
      allCells.push(cell as ActCatalogCell)
    }
  }

  // A cellId identifies exactly one cell across every loaded catalog. Without this a recording
  // of one Act would satisfy a same-named cell of another Act (`run-bot-parity-batch --act all`
  // enforces the same rule before it runs anything).
  const cellGroupById = new Map<string, CatalogGroupId>()
  for (const cell of allCells) {
    const prevGroup = cellGroupById.get(cell.cellId)
    if (prevGroup !== undefined) {
      throw new Error(
        `computeBotCatalogProgress: cellId "${cell.cellId}" appears in more than one catalog cell (groups "${prevGroup}" and "${cell.group}"); cellIds must be unique across all loaded catalogs`,
      )
    }
    cellGroupById.set(cell.cellId, cell.group)
  }

  const byCellId = new Map<string, PlayRecordingManifestEntry>()
  const extraBotRecordingsOutsideCatalog: string[] = []

  for (const entry of botManifest.recordings) {
    const key = entry.cellId ?? entry.name
    const cellGroup = cellGroupById.get(key)
    // A recording counts for a cell only when it was recorded for that cell's own group.
    if (cellGroup === undefined || (entry.group !== undefined && entry.group !== cellGroup)) {
      extraBotRecordingsOutsideCatalog.push(entry.name)
      continue
    }
    byCellId.set(key, entry)
  }
  extraBotRecordingsOutsideCatalog.sort()

  const groupBuckets = new Map<CatalogGroupId, ActCatalogCell[]>()
  for (const g of groupOrder) {
    groupBuckets.set(g, [])
  }
  for (const cell of allCells) {
    const bucket = groupBuckets.get(cell.group)
    if (bucket !== undefined) {
      bucket.push(cell)
    } else {
      groupBuckets.set(cell.group, [cell])
      groupOrder.push(cell.group)
    }
  }

  let zeroDivergenceCells = 0
  let divergedCells = 0
  let blockedCells = 0
  let unrunCells = 0
  let exceptedCells = 0
  const byGroup: GroupCatalogStatus[] = []

  for (const group of groupOrder) {
    const cells = groupBuckets.get(group) ?? []
    let gZero = 0
    let gDiv = 0
    let gBlocked = 0
    let gUnrun = 0
    let gExcepted = 0
    for (const cell of cells) {
      const entry = byCellId.get(cell.cellId)
      if (entry !== undefined && isDocumentedExceptionEntry(entry) && !isVerifiedZeroDivergenceEntry(entry)) {
        gExcepted += 1
      }
      if (entry === undefined) {
        gUnrun += 1
      } else if (entry.outcome === 'blocked') {
        gBlocked += 1
      } else if (isVerifiedZeroDivergenceEntry(entry)) {
        gZero += 1
      } else {
        gDiv += 1
      }
    }
    zeroDivergenceCells += gZero
    divergedCells += gDiv
    blockedCells += gBlocked
    unrunCells += gUnrun
    exceptedCells += gExcepted
    byGroup.push({
      group,
      totalCells: cells.length,
      zeroDivergenceCells: gZero,
      divergedCells: gDiv,
      blockedCells: gBlocked,
      unrunCells: gUnrun,
      exceptedCells: gExcepted,
    })
  }

  return {
    loadedScopes,
    totalCells: allCells.length,
    zeroDivergenceCells,
    divergedCells,
    blockedCells,
    unrunCells,
    exceptedCells,
    catalogZeroDivergencePct: roundPct(zeroDivergenceCells, allCells.length),
    byGroup,
    extraBotRecordingsOutsideCatalog,
  }
}

function collectDocumentedExceptions(
  manifest: PlayRecordingManifest,
  source: 'manual' | 'bot',
): DocumentedExceptionSummary[] {
  const out: DocumentedExceptionSummary[] = []
  for (const entry of manifest.recordings) {
    if (!isDocumentedExceptionEntry(entry) || isVerifiedZeroDivergenceEntry(entry)) continue
    out.push({
      name: entry.name,
      source,
      cellId: entry.cellId ?? null,
      group: entry.group ?? null,
      outcome: entry.outcome === 'blocked' ? 'blocked' : 'diverged',
      issue: entry.issue ?? 0,
      exceptionKbProof: entry.exceptionKbProof ?? '',
      exceptionReason: entry.exceptionReason ?? '',
    })
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return out
}

function loadTraceEvidenceForEntry(
  dir: string,
  entry: PlayRecordingManifestEntry,
): TraceRecordingEvidence {
  const tracePath = join(dir, `${entry.name}.dll-trace.ndjson.gz`)
  if (!existsSync(tracePath)) {
    throw new Error(`Missing real-DLL trace for non-blocked recording "${entry.name}": ${tracePath}`)
  }
  const ndjsonBuf = readGzipBufferSync(tracePath)
  const initial = loadInitialStateFromBundle(dir, entry.name)
  return extractTraceEvidence(ndjsonBuf, entry.name, initial)
}

function evaluateQuestChainsOnTraces(
  traces: readonly TraceRecordingEvidence[],
  chainDefs: readonly CatalogQuestChainDef[],
): {
  readonly chainResults: readonly QuestChainVerification[]
  readonly verifiedFullQuestsCount: number
  readonly verifiedMilestonesCount: number
  readonly totalMilestonesCount: number
} {
  const chainResults: QuestChainVerification[] = []
  let verifiedFullQuestsCount = 0
  let verifiedMilestonesCount = 0
  let totalMilestonesCount = 0

  for (const chain of chainDefs) {
    const milestoneResults: QuestMilestoneVerification[] = []
    let chainVerifiedMilestones = 0

    for (const ms of chain.milestones) {
      totalMilestonesCount += 1
      const verifiedBy: string[] = []
      const evidenceKindSet = new Set<QuestMilestoneEvidenceKind>()
      for (const t of traces) {
        const kind = evaluateMilestoneOnTrace(t, ms)
        if (kind !== null) {
          verifiedBy.push(t.recordingName)
          evidenceKindSet.add(kind)
        }
      }
      verifiedBy.sort()
      const verified = verifiedBy.length > 0
      if (verified) {
        chainVerifiedMilestones += 1
        verifiedMilestonesCount += 1
      }
      milestoneResults.push({
        milestoneId: ms.milestoneId,
        questCode: chain.questCode,
        questWordIndex: ms.questWordIndex,
        requiredBitsMask: ms.requiredBitsMask,
        description: ms.description,
        verified,
        verifiedByRecordings: verifiedBy,
        evidenceKinds: [...evidenceKindSet].sort() as QuestMilestoneEvidenceKind[],
      })
    }

    const fullyVerified =
      chain.milestones.length > 0 && chainVerifiedMilestones === chain.milestones.length
    if (fullyVerified) {
      verifiedFullQuestsCount += 1
    }

    chainResults.push({
      questCode: chain.questCode,
      ...(chain.actScope !== undefined ? { actScope: chain.actScope } : {}),
      goal: chain.goal,
      title: chain.title,
      totalMilestones: chain.milestones.length,
      verifiedMilestones: chainVerifiedMilestones,
      fullyVerified,
      milestones: milestoneResults,
    })
  }

  return {
    chainResults,
    verifiedFullQuestsCount,
    verifiedMilestonesCount,
    totalMilestonesCount,
  }
}

function aggregateContentCoverage(
  traces: readonly TraceRecordingEvidence[],
  extracted: Act1ExtractedCatalogData,
  worldData: NormalWorldCatalogData,
  act1QuestChains: readonly CatalogQuestChainDef[],
  act5GuestPool: Act5GuestMonsterPoolData,
): ContentCoverageSlice {
  const allLevels = new Set<number>()
  const allRawMonsters = new Set<number>()
  const selectedAllSkills = new Set<number>()
  const castAllSkills = new Set<number>()
  const acceptedC2sOpcodes = new Set<number>()
  const observedS2cOpcodes = new Set<number>()

  let totalSelectPackets = 0
  let totalCastPackets = 0
  let unattributedCastPackets = 0

  let pkt28QuestInfo = 0
  let pkt29GameQuestLog = 0
  let pkt5DQuestStatus = 0
  let pkt50QuestItemState = 0
  let pkt52QuestHistory = 0
  let pkt61CanGoToAct = 0
  let pkt89SpecialQuestEvent = 0
  let pkt03LoadAct = 0

  for (const t of traces) {
    for (const lvl of t.levelIds) allLevels.add(lvl)
    for (const mon of t.rawMonsterClassIds) allRawMonsters.add(mon)
    for (const sk of t.selectedSkillIds) selectedAllSkills.add(sk)
    for (const sk of t.castSkillIds) castAllSkills.add(sk)
    for (const op of t.acceptedC2sOpcodes) acceptedC2sOpcodes.add(op)
    for (const op of t.observedS2cOpcodes) observedS2cOpcodes.add(op)
    totalSelectPackets += t.totalSelectSkillPackets
    totalCastPackets += t.totalCastSkillPackets
    unattributedCastPackets += t.unattributedCastPackets
    pkt28QuestInfo += t.quest.questWords28.length
    pkt29GameQuestLog += t.quest.questWords29.length
    pkt5DQuestStatus += t.quest.questStatus5D.length
    pkt50QuestItemState += t.quest.questItemState50.length
    pkt52QuestHistory += t.quest.questHistory52.length
    pkt61CanGoToAct += t.quest.canGoToAct61.length
    pkt89SpecialQuestEvent += t.quest.specialQuestEvent89.length
    pkt03LoadAct += t.quest.loadAct03.length
  }

  // Dimension 1: Levels (Act 1 + Per-Act + Global Normal 1..132 + Global 1..136)
  const act1LevelSet = new Set<number>(extracted.levelIds)
  const act1NormalCoveredIds = sortNumsAsc(
    [...allLevels].filter((id) => act1LevelSet.has(id)),
  )
  const act1CoveredSet = new Set<number>(act1NormalCoveredIds)
  const act1NormalMissingIds = extracted.levelIds.filter((id) => !act1CoveredSet.has(id))

  const normalPlayableSet = new Set<number>(worldData.allNormalLevelIds)
  const globalNormalPlayableCoveredIds = sortNumsAsc(
    [...allLevels].filter((id) => normalPlayableSet.has(id)),
  )
  const normalPlayableCoveredSet = new Set<number>(globalNormalPlayableCoveredIds)
  const globalNormalPlayableMissingIds = worldData.allNormalLevelIds.filter(
    (id) => !normalPlayableCoveredSet.has(id),
  )

  const globalCoveredIds = sortNumsAsc(
    [...allLevels].filter((id) => id >= 1 && id <= GLOBAL_LEVEL_COUNT_113C),
  )

  const levelsByActEntries = ALL_ACT_SCOPES.map((scope): [ActScope, ActLevelCoverageSummary] => {
    const scopeData = worldData.byScope[scope]
    const scopeSet = new Set<number>(scopeData.levelIds)
    const coveredIds = sortNumsAsc([...allLevels].filter((id) => scopeSet.has(id)))
    const coveredSet = new Set<number>(coveredIds)
    const missingIds = scopeData.levelIds.filter((id) => !coveredSet.has(id))
    return [
      scope,
      {
        scope,
        coveredIds,
        coveredCount: coveredIds.length,
        denominator: scopeData.levelIds.length,
        pct: roundPct(coveredIds.length, scopeData.levelIds.length),
        missingIds,
      },
    ]
  })
  const levelsByAct = Object.fromEntries(levelsByActEntries) as Record<
    ActScope,
    ActLevelCoverageSummary
  >

  const levels: LevelCoverageMetrics = {
    observedAllIds: sortNumsAsc(allLevels),
    act1NormalCoveredIds,
    act1NormalCoveredCount: act1NormalCoveredIds.length,
    act1NormalDenominator: extracted.levelIds.length,
    act1NormalPct: roundPct(act1NormalCoveredIds.length, extracted.levelIds.length),
    act1NormalMissingIds,
    globalNormalPlayableCoveredIds,
    globalNormalPlayableCoveredCount: globalNormalPlayableCoveredIds.length,
    globalNormalPlayableDenominator: worldData.allNormalLevelIds.length,
    globalNormalPlayablePct: roundPct(
      globalNormalPlayableCoveredIds.length,
      worldData.allNormalLevelIds.length,
    ),
    globalNormalPlayableMissingIds,
    globalCoveredIds,
    globalCoveredCount: globalCoveredIds.length,
    globalDenominator: GLOBAL_LEVEL_COUNT_113C,
    globalPct: roundPct(globalCoveredIds.length, GLOBAL_LEVEL_COUNT_113C),
    excludedCowLevelObserved: allLevels.has(ACT1_EXCLUDED_COW_LEVEL_ID),
    act2TownObserved: allLevels.has(ACT2_TOWN_LEVEL_ID),
    byAct: levelsByAct,
  }

  // Dimension 2: Monsters (strictly excluding MonStats.txt npc === 1)
  const excludedNpcIdsObserved = sortNumsAsc(
    [...allRawMonsters].filter((id) => extracted.townNpcClassIdSet.has(id)),
  )
  const nonNpcMonsters = new Set<number>(
    [...allRawMonsters].filter((id) => !extracted.townNpcClassIdSet.has(id)),
  )
  const act1LevelsTxtSet = new Set<number>(extracted.act1LevelsTxtMonsterIds)
  const act1PresetBossSet = new Set<number>(extracted.act1PresetBossIds)
  const act1AllHostileSet = new Set<number>(extracted.act1AllHostileMonsterIds)

  const act1LevelsTxtCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => act1LevelsTxtSet.has(id)),
  )
  const act1LevelsTxtCoveredSet = new Set<number>(act1LevelsTxtCoveredIds)
  const act1LevelsTxtMissingIds = extracted.act1LevelsTxtMonsterIds.filter(
    (id) => !act1LevelsTxtCoveredSet.has(id),
  )

  const act1PresetBossCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => act1PresetBossSet.has(id)),
  )
  const act1PresetBossCoveredSet = new Set<number>(act1PresetBossCoveredIds)
  const act1PresetBossMissingIds = extracted.act1PresetBossIds.filter(
    (id) => !act1PresetBossCoveredSet.has(id),
  )

  const act1CombinedHostileCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => act1AllHostileSet.has(id)),
  )

  const globalNormalLevelsTxtSet = new Set<number>(worldData.globalNormalLevelsTxtMonsterIds)
  const globalNormalLevelsTxtCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => globalNormalLevelsTxtSet.has(id)),
  )
  const globalNormalLevelsTxtCoveredSet = new Set<number>(globalNormalLevelsTxtCoveredIds)
  const globalNormalLevelsTxtMissingIds = worldData.globalNormalLevelsTxtMonsterIds.filter(
    (id) => !globalNormalLevelsTxtCoveredSet.has(id),
  )

  let globalPresetBossSlotsCoveredCount = 0
  const monstersByActEntries = ALL_ACT_SCOPES.map(
    (scope): [ActScope, ActMonsterCoverageSummary] => {
      const scopeData = worldData.byScope[scope]
      const lSet = new Set<number>(scopeData.levelsTxtMonsterIds)
      const bSet = new Set<number>(scopeData.presetBossIds)
      const lCov = sortNumsAsc([...nonNpcMonsters].filter((id) => lSet.has(id)))
      const lCovSet = new Set<number>(lCov)
      const lMiss = scopeData.levelsTxtMonsterIds.filter((id) => !lCovSet.has(id))
      const bCov = sortNumsAsc([...nonNpcMonsters].filter((id) => bSet.has(id)))
      const bCovSet = new Set<number>(bCov)
      const bMiss = scopeData.presetBossIds.filter((id) => !bCovSet.has(id))
      globalPresetBossSlotsCoveredCount += bCov.length
      const combinedCov = lCov.length + bCov.length
      const combinedDen = scopeData.levelsTxtMonsterIds.length + scopeData.presetBossIds.length
      return [
        scope,
        {
          scope,
          levelsTxtCoveredIds: lCov,
          levelsTxtCoveredCount: lCov.length,
          levelsTxtDenominator: scopeData.levelsTxtMonsterIds.length,
          levelsTxtPct: roundPct(lCov.length, scopeData.levelsTxtMonsterIds.length),
          levelsTxtMissingIds: lMiss,
          presetBossCoveredIds: bCov,
          presetBossCoveredCount: bCov.length,
          presetBossDenominator: scopeData.presetBossIds.length,
          presetBossPct: roundPct(bCov.length, scopeData.presetBossIds.length),
          presetBossMissingIds: bMiss,
          combinedHostileCoveredCount: combinedCov,
          combinedHostileDenominator: combinedDen,
          combinedHostilePct: roundPct(combinedCov, combinedDen),
        },
      ]
    },
  )
  const monstersByAct = Object.fromEntries(monstersByActEntries) as Record<
    ActScope,
    ActMonsterCoverageSummary
  >

  const globalEnabledNonNpcCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => extracted.globalEnabledNonNpcMonsterIdSet.has(id)),
  )
  const deprecatedNonNpcIds = sortNumsAsc(
    [...extracted.globalEnabledNonNpcMonsterIdSet].filter((id) =>
      DEPRECATED_NON_NPC_MONSTER_ID_SET.has(id),
    ),
  )
  const deprecatedNonNpcObservedIds = sortNumsAsc(
    [...nonNpcMonsters].filter(
      (id) =>
        extracted.globalEnabledNonNpcMonsterIdSet.has(id) &&
        DEPRECATED_NON_NPC_MONSTER_ID_SET.has(id),
    ),
  )
  const deprecatedNpcIds = sortNumsAsc(
    [...extracted.monsterByHcIdx.entries()]
      .filter(([hcIdx, mon]) => mon.enabled && mon.npc && DEPRECATED_NPC_MONSTER_ID_SET.has(hcIdx))
      .map(([hcIdx]) => hcIdx),
  )
  const deprecatedNpcObservedIds = sortNumsAsc(
    [...allRawMonsters].filter((id) => DEPRECATED_NPC_MONSTER_ID_SET.has(id)),
  )
  const globalReachableNonNpcIdSet = new Set<number>(
    [...extracted.globalEnabledNonNpcMonsterIdSet].filter(
      (id) => !DEPRECATED_NON_NPC_MONSTER_ID_SET.has(id),
    ),
  )
  const globalReachableNonNpcCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => globalReachableNonNpcIdSet.has(id)),
  )
  const globalReachableNonNpcMissingIds = sortNumsAsc(
    [...globalReachableNonNpcIdSet].filter((id) => !nonNpcMonsters.has(id)),
  )

  // Resolve live `MonAI` coverage via `MonStats.txt` `AI` column -> `MonAI.txt` (`144` used AIs;
  // `137` effective after excluding deprecated/unreachable `MonStats` rows, `128` non-NPC effective).
  const usedMonAiIdSet = new Set<number>()
  const nonNpcUsedMonAiIdSet = new Set<number>()
  const reachableMonAiIdSet = new Set<number>()
  const nonNpcReachableMonAiIdSet = new Set<number>()
  for (const [hcIdx, mon] of extracted.monsterByHcIdx.entries()) {
    if (!mon.enabled || !mon.ai) continue
    const aiIdx = resolveMonAiIndexByName(mon.ai)
    if (aiIdx === undefined) continue
    usedMonAiIdSet.add(aiIdx)
    if (!ALL_DEPRECATED_MONSTER_ID_SET.has(hcIdx)) reachableMonAiIdSet.add(aiIdx)
    if (!mon.npc) {
      nonNpcUsedMonAiIdSet.add(aiIdx)
      if (!DEPRECATED_NON_NPC_MONSTER_ID_SET.has(hcIdx)) nonNpcReachableMonAiIdSet.add(aiIdx)
    }
  }
  const observedMonAiIdSet = new Set<number>()
  const observedNonNpcMonAiIdSet = new Set<number>()
  const observedReachableMonAiIdSet = new Set<number>()
  const observedNonNpcReachableMonAiIdSet = new Set<number>()
  for (const hcIdx of allRawMonsters) {
    const mon = extracted.monsterByHcIdx.get(hcIdx)
    if (mon === undefined || !mon.enabled || !mon.ai) continue
    const aiIdx = resolveMonAiIndexByName(mon.ai)
    if (aiIdx === undefined) continue
    if (usedMonAiIdSet.has(aiIdx)) observedMonAiIdSet.add(aiIdx)
    if (reachableMonAiIdSet.has(aiIdx)) observedReachableMonAiIdSet.add(aiIdx)
    if (!mon.npc && nonNpcUsedMonAiIdSet.has(aiIdx)) observedNonNpcMonAiIdSet.add(aiIdx)
    if (!mon.npc && nonNpcReachableMonAiIdSet.has(aiIdx)) {
      observedNonNpcReachableMonAiIdSet.add(aiIdx)
    }
  }
  const aiName = (idx: number): string => MONAI_NAME_BY_INDEX.get(idx) ?? String(idx)
  const monAiCoveredIds = sortNumsAsc(observedMonAiIdSet)
  const monAiCoveredNames = monAiCoveredIds.map(aiName)
  const monAiReachableMissingIds = sortNumsAsc(
    [...reachableMonAiIdSet].filter((idx) => !observedReachableMonAiIdSet.has(idx)),
  )
  const monAiDeprecatedIds = sortNumsAsc(
    [...usedMonAiIdSet].filter((idx) => !reachableMonAiIdSet.has(idx)),
  )
  const monAiDeprecatedSet = new Set<number>(monAiDeprecatedIds)
  const monAiDeprecatedObservedIds = monAiCoveredIds.filter((idx) => monAiDeprecatedSet.has(idx))
  const monAiUnreferencedIds = sortNumsAsc(
    MONAI_113C_ROWS.map((r) => r.index).filter((idx) => !usedMonAiIdSet.has(idx)),
  )
  const nonNpcReachableMissingIds = sortNumsAsc(
    [...nonNpcReachableMonAiIdSet].filter((idx) => !observedNonNpcReachableMonAiIdSet.has(idx)),
  )
  const nonNpcDeprecatedIds = sortNumsAsc(
    [...nonNpcUsedMonAiIdSet].filter(
      (idx) => !nonNpcReachableMonAiIdSet.has(idx) && monAiDeprecatedSet.has(idx),
    ),
  )
  const nonNpcNpcOnlyAfterExclusionIds = sortNumsAsc(
    [...nonNpcUsedMonAiIdSet].filter(
      (idx) => !nonNpcReachableMonAiIdSet.has(idx) && reachableMonAiIdSet.has(idx),
    ),
  )
  const reachableExpMonAiSet = new Set<number>(REACHABLE_EXPANSION_MONAI_IDS)
  const expansionMonAiCoveredIds = monAiCoveredIds.filter((idx) => reachableExpMonAiSet.has(idx))
  const expansionMonAiCoveredNames = expansionMonAiCoveredIds.map(aiName)
  const reachableExpSummonSet = new Set<number>(REACHABLE_EXPANSION_SUMMON_CLASS_IDS)
  const expansionSummonClassesCoveredIds = sortNumsAsc(
    [...nonNpcMonsters].filter((id) => reachableExpSummonSet.has(id)),
  )

  const monAi: MonAiCoverageMetrics = {
    coveredIds: monAiCoveredIds,
    coveredNames: monAiCoveredNames,
    coveredCount: monAiCoveredIds.length,
    usedDenominator: usedMonAiIdSet.size,
    totalMonAiRows: MONAI_113C_ROWS.length,
    pct: roundPct(monAiCoveredIds.length, usedMonAiIdSet.size),
    reachableCoveredCount: observedReachableMonAiIdSet.size,
    reachableDenominator: reachableMonAiIdSet.size,
    reachablePct: roundPct(observedReachableMonAiIdSet.size, reachableMonAiIdSet.size),
    reachableMissingIds: monAiReachableMissingIds,
    reachableMissingNames: monAiReachableMissingIds.map(aiName),
    deprecatedIds: monAiDeprecatedIds,
    deprecatedNames: monAiDeprecatedIds.map(aiName),
    deprecatedCount: monAiDeprecatedIds.length,
    deprecatedObservedIds: monAiDeprecatedObservedIds,
    unreferencedIds: monAiUnreferencedIds,
    unreferencedNames: monAiUnreferencedIds.map(aiName),
    nonNpcCoveredCount: observedNonNpcMonAiIdSet.size,
    nonNpcUsedDenominator: nonNpcUsedMonAiIdSet.size,
    nonNpcPct: roundPct(observedNonNpcMonAiIdSet.size, nonNpcUsedMonAiIdSet.size),
    nonNpcReachableCoveredCount: observedNonNpcReachableMonAiIdSet.size,
    nonNpcReachableDenominator: nonNpcReachableMonAiIdSet.size,
    nonNpcReachablePct: roundPct(
      observedNonNpcReachableMonAiIdSet.size,
      nonNpcReachableMonAiIdSet.size,
    ),
    nonNpcReachableMissingIds,
    nonNpcReachableMissingNames: nonNpcReachableMissingIds.map(aiName),
    nonNpcDeprecatedIds,
    nonNpcNpcOnlyAfterExclusionIds,
    expansionCoveredIds: expansionMonAiCoveredIds,
    expansionCoveredNames: expansionMonAiCoveredNames,
    expansionCoveredCount: expansionMonAiCoveredIds.length,
    expansionDenominator: REACHABLE_EXPANSION_MONAI_IDS.length,
    expansionPct: roundPct(expansionMonAiCoveredIds.length, REACHABLE_EXPANSION_MONAI_IDS.length),
    expansionSummonClassesCoveredIds,
    expansionSummonClassesCoveredCount: expansionSummonClassesCoveredIds.length,
    expansionSummonClassesDenominator: REACHABLE_EXPANSION_SUMMON_CLASS_IDS.length,
    expansionSummonClassesPct: roundPct(
      expansionSummonClassesCoveredIds.length,
      REACHABLE_EXPANSION_SUMMON_CLASS_IDS.length,
    ),
  }

  const monsters: MonsterCoverageMetrics = {
    act1LevelsTxtCoveredIds,
    act1LevelsTxtCoveredCount: act1LevelsTxtCoveredIds.length,
    act1LevelsTxtDenominator: extracted.act1LevelsTxtMonsterIds.length,
    act1LevelsTxtPct: roundPct(
      act1LevelsTxtCoveredIds.length,
      extracted.act1LevelsTxtMonsterIds.length,
    ),
    act1LevelsTxtMissingIds,
    act1PresetBossCoveredIds,
    act1PresetBossCoveredCount: act1PresetBossCoveredIds.length,
    act1PresetBossDenominator: extracted.act1PresetBossIds.length,
    act1PresetBossPct: roundPct(
      act1PresetBossCoveredIds.length,
      extracted.act1PresetBossIds.length,
    ),
    act1PresetBossMissingIds,
    act1CombinedHostileCoveredIds,
    act1CombinedHostileCoveredCount: act1CombinedHostileCoveredIds.length,
    act1CombinedHostileDenominator: extracted.act1AllHostileMonsterIds.length,
    act1CombinedHostilePct: roundPct(
      act1CombinedHostileCoveredIds.length,
      extracted.act1AllHostileMonsterIds.length,
    ),
    globalNormalLevelsTxtCoveredIds,
    globalNormalLevelsTxtCoveredCount: globalNormalLevelsTxtCoveredIds.length,
    globalNormalLevelsTxtDenominator: worldData.globalNormalLevelsTxtMonsterIds.length,
    globalNormalLevelsTxtPct: roundPct(
      globalNormalLevelsTxtCoveredIds.length,
      worldData.globalNormalLevelsTxtMonsterIds.length,
    ),
    globalNormalLevelsTxtMissingIds,
    globalPresetBossSlotsCoveredCount,
    globalPresetBossSlotsDenominator: worldData.globalPresetBossSlotsCount,
    globalPresetBossSlotsPct: roundPct(
      globalPresetBossSlotsCoveredCount,
      worldData.globalPresetBossSlotsCount,
    ),
    globalEnabledNonNpcCoveredIds,
    globalEnabledNonNpcCoveredCount: globalEnabledNonNpcCoveredIds.length,
    globalEnabledNonNpcDenominator: extracted.globalMonStatsSummary.enabledNonNpcRows,
    globalEnabledNonNpcPct: roundPct(
      globalEnabledNonNpcCoveredIds.length,
      extracted.globalMonStatsSummary.enabledNonNpcRows,
    ),
    globalReachableNonNpcCoveredIds,
    globalReachableNonNpcCoveredCount: globalReachableNonNpcCoveredIds.length,
    globalReachableNonNpcDenominator: globalReachableNonNpcIdSet.size,
    globalReachableNonNpcPct: roundPct(
      globalReachableNonNpcCoveredIds.length,
      globalReachableNonNpcIdSet.size,
    ),
    globalReachableNonNpcMissingIds,
    deprecatedNonNpcIds,
    deprecatedNonNpcCount: deprecatedNonNpcIds.length,
    deprecatedNonNpcObservedIds,
    deprecatedNpcIds,
    deprecatedNpcObservedIds,
    globalEnabledTotalRows: extracted.globalMonStatsSummary.enabledRows,
    globalNpcRowsExcluded: extracted.globalMonStatsSummary.npcRows,
    globalMonStatsTotalRows: extracted.globalMonStatsSummary.totalRows,
    excludedNpcIdsObserved,
    byAct: monstersByAct,
    monAi,
  }

  // Dimension 3: Skills (filtered against valid Skills.txt rows; classic / LoD / all)
  const selectability = getSkillSelectabilitySummary(extracted.mpqDir)
  const validSelectedAll = sortNumsAsc(
    [...selectedAllSkills].filter((id) => extracted.validSkillIdSet.has(id)),
  )
  // Exclude passive and aura skills from cast counts so accepted no-op cast packets
  // (e.g. C2S 0x0D while a Paladin aura is bound to right-click) match the castable denominator (#2241).
  const validCastAll = sortNumsAsc(
    [...castAllSkills].filter(
      (id) => extracted.validSkillIdSet.has(id) && !selectability.nonCastableSkillIds.has(id),
    ),
  )

  const classifySkillIds = (
    ids: readonly number[],
  ): {
    readonly classic: number[]
    readonly lod: number[]
    readonly byClass: Record<string, number>
  } => {
    const classic: number[] = []
    const lod: number[] = []
    const byClass: Record<string, number> = {
      ama: 0,
      sor: 0,
      nec: 0,
      pal: 0,
      bar: 0,
      dru: 0,
      ass: 0,
      generic: 0,
    }
    for (const id of ids) {
      const rec = extracted.skillById.get(id)
      const cc = rec !== undefined && rec.charClass.length > 0 ? rec.charClass : 'generic'
      if (CLASSIC_SKILL_CLASSES.has(cc)) classic.push(id)
      if (LOD_SKILL_CLASSES.has(cc)) lod.push(id)
      byClass[cc] = (byClass[cc] ?? 0) + 1
    }
    return { classic, lod, byClass }
  }

  const selGrouped = classifySkillIds(validSelectedAll)
  const castGrouped = classifySkillIds(validCastAll)

  const skills: SkillCoverageMetrics = {
    selectedAllIds: validSelectedAll,
    selectedClassicIds: selGrouped.classic,
    selectedLodIds: selGrouped.lod,
    selectedClassicCount: selGrouped.classic.length,
    classicDenominator: extracted.skillsSummary.classicPlayerSkills,
    selectedClassicPct: roundPct(
      selGrouped.classic.length,
      extracted.skillsSummary.classicPlayerSkills,
    ),
    classicSelectableDenominator: selectability.classicSelectableCount,
    selectedClassicSelectablePct: roundPct(
      selGrouped.classic.length,
      selectability.classicSelectableCount,
    ),
    selectedLodCount: selGrouped.lod.length,
    lodDenominator: extracted.skillsSummary.allPlayerSkills,
    selectedLodPct: roundPct(selGrouped.lod.length, extracted.skillsSummary.allPlayerSkills),
    lodSelectableDenominator: selectability.lodSelectableCount,
    selectedLodSelectablePct: roundPct(selGrouped.lod.length, selectability.lodSelectableCount),
    selectedAllCount: validSelectedAll.length,
    totalSkillsTxtDenominator: extracted.skillsSummary.totalRows,
    castAllIds: validCastAll,
    castClassicIds: castGrouped.classic,
    castLodIds: castGrouped.lod,
    castClassicCount: castGrouped.classic.length,
    castClassicPct: roundPct(
      castGrouped.classic.length,
      extracted.skillsSummary.classicPlayerSkills,
    ),
    classicCastableDenominator: selectability.classicCastableCount,
    castClassicCastablePct: roundPct(
      castGrouped.classic.length,
      selectability.classicCastableCount,
    ),
    castLodCount: castGrouped.lod.length,
    castLodPct: roundPct(castGrouped.lod.length, extracted.skillsSummary.allPlayerSkills),
    lodCastableDenominator: selectability.lodCastableCount,
    castLodCastablePct: roundPct(castGrouped.lod.length, selectability.lodCastableCount),
    castAllCount: validCastAll.length,
    totalSelectPackets,
    totalCastPackets,
    unattributedCastPackets,
    selectedByClass: selGrouped.byClass,
    castByClass: castGrouped.byClass,
  }

  // Dimension 4: Quests — preserve exact Act 1 catalog chains AND evaluate all 27 quests + Cow Portal (84 milestones)
  const act1Eval = evaluateQuestChainsOnTraces(traces, act1QuestChains)
  const act1ChainByCode = new Map<string, CatalogQuestChainDef>(
    act1QuestChains.map((ch) => [ch.questCode, { ...ch, actScope: 1 }]),
  )
  const allChainDefs: CatalogQuestChainDef[] = QUEST_CHAIN_DEFINITIONS.map((def) => {
    if (def.actScope === 1) {
      return act1ChainByCode.get(def.questCode) ?? def
    }
    return def
  })
  const allEval = evaluateQuestChainsOnTraces(traces, allChainDefs)

  const mainChains = allEval.chainResults.filter((ch) => ch.actScope !== 'cow')
  const cowChain = allEval.chainResults.find((ch) => ch.actScope === 'cow')

  const globalVerifiedFullQuestsCount = mainChains.filter((ch) => ch.fullyVerified).length
  const globalVerifiedMilestonesCount = mainChains.reduce(
    (sum, ch) => sum + ch.verifiedMilestones,
    0,
  )
  const globalMilestoneDenominator = mainChains.reduce((sum, ch) => sum + ch.totalMilestones, 0)
  const cowPortalVerified = cowChain?.fullyVerified ?? false
  const cowPortalVerifiedMilestonesCount = cowChain?.verifiedMilestones ?? 0
  const cowPortalMilestoneDenominator = cowChain?.totalMilestones ?? 2
  const totalWithCowVerifiedMilestonesCount =
    globalVerifiedMilestonesCount + cowPortalVerifiedMilestonesCount
  const totalWithCowMilestoneDenominator =
    globalMilestoneDenominator + cowPortalMilestoneDenominator

  const questsByActEntries = ALL_ACT_SCOPES.map((scope): [ActScope, ActQuestCoverageSummary] => {
    const scopeChains = allEval.chainResults.filter((ch) => ch.actScope === scope)
    const verQuests = scopeChains.filter((ch) => ch.fullyVerified).length
    const verMs = scopeChains.reduce((s, ch) => s + ch.verifiedMilestones, 0)
    const totMs = scopeChains.reduce((s, ch) => s + ch.totalMilestones, 0)
    return [
      scope,
      {
        scope,
        verifiedFullQuestsCount: verQuests,
        questDenominator: scopeChains.length,
        questPct: roundPct(verQuests, scopeChains.length),
        verifiedMilestonesCount: verMs,
        milestoneDenominator: totMs,
        milestonePct: roundPct(verMs, totMs),
      },
    ]
  })
  const questsByAct = Object.fromEntries(questsByActEntries) as Record<
    ActScope,
    ActQuestCoverageSummary
  >

  const quests: QuestCoverageMetrics = {
    verifiedFullQuestsCount: act1Eval.verifiedFullQuestsCount,
    act1QuestDenominator: act1QuestChains.length,
    act1QuestPct: roundPct(act1Eval.verifiedFullQuestsCount, act1QuestChains.length),
    globalVerifiedFullQuestsCount,
    globalQuestDenominator: GLOBAL_QUEST_COUNT_113C,
    globalQuestPct: roundPct(globalVerifiedFullQuestsCount, GLOBAL_QUEST_COUNT_113C),
    verifiedMilestonesCount: act1Eval.verifiedMilestonesCount,
    act1MilestoneDenominator: act1Eval.totalMilestonesCount,
    act1MilestonePct: roundPct(act1Eval.verifiedMilestonesCount, act1Eval.totalMilestonesCount),
    globalVerifiedMilestonesCount,
    globalMilestoneDenominator,
    globalMilestonePct: roundPct(globalVerifiedMilestonesCount, globalMilestoneDenominator),
    cowPortalVerified,
    cowPortalVerifiedMilestonesCount,
    cowPortalMilestoneDenominator,
    totalWithCowVerifiedMilestonesCount,
    totalWithCowMilestoneDenominator,
    totalWithCowMilestonePct: roundPct(
      totalWithCowVerifiedMilestonesCount,
      totalWithCowMilestoneDenominator,
    ),
    chains: act1Eval.chainResults,
    allChains: allEval.chainResults,
    byAct: questsByAct,
    s2cPacketCounts: {
      pkt28QuestInfo,
      pkt29GameQuestLog,
      pkt5DQuestStatus,
      pkt50QuestItemState,
      pkt52QuestHistory,
      pkt61CanGoToAct,
      pkt89SpecialQuestEvent,
      pkt03LoadAct,
    },
  }

  // Dimension 5: Protocol Opcodes (Functional C2S raw / 82, effective / 81; Observable F3+ S2C across s2cPre ∪ s2c ∪ s2cPost raw / 122, effective / 118, SP effective / 110)
  const c2sFunctionalCoveredOpcodes = sortNumsAsc(
    [...acceptedC2sOpcodes].filter((op) => FUNCTIONAL_C2S_OPCODE_SET.has(op)),
  )
  const c2sFunctionalCoveredSet = new Set<number>(c2sFunctionalCoveredOpcodes)
  const c2sFunctionalMissingOpcodes = FUNCTIONAL_C2S_OPCODES_113C.filter(
    (op) => !c2sFunctionalCoveredSet.has(op),
  )
  const c2sSinglePlayerCoveredCount = c2sFunctionalCoveredOpcodes.filter((op) =>
    SINGLE_PLAYER_C2S_SET.has(op),
  ).length
  const c2sExcludedObservedOpcodes = sortNumsAsc(
    [...acceptedC2sOpcodes].filter((op) => EXCLUDED_C2S_OPCODE_SET.has(op)),
  )
  const c2sEffectiveCoveredOpcodes = c2sFunctionalCoveredOpcodes.filter((op) =>
    EFFECTIVE_C2S_OPCODE_SET.has(op),
  )
  const c2sEffectiveMissingOpcodes = EFFECTIVE_C2S_OPCODES_113C.filter(
    (op) => !c2sFunctionalCoveredSet.has(op),
  )
  const c2sSinglePlayerEffectiveCoveredCount = c2sFunctionalCoveredOpcodes.filter((op) =>
    EFFECTIVE_SINGLE_PLAYER_C2S_SET.has(op),
  ).length
  const c2sSinglePlayerEffectiveMissingOpcodes = EFFECTIVE_SINGLE_PLAYER_C2S_OPCODES_113C.filter(
    (op) => !c2sFunctionalCoveredSet.has(op),
  )

  const s2cReachableCoveredOpcodes = sortNumsAsc(
    [...observedS2cOpcodes].filter((op) => REACHABLE_S2C_OPCODE_SET.has(op)),
  )
  const s2cReachableCoveredSet = new Set<number>(s2cReachableCoveredOpcodes)
  const s2cReachableMissingOpcodes = REACHABLE_S2C_OPCODES_113C.filter(
    (op) => !s2cReachableCoveredSet.has(op),
  )
  const s2cSinglePlayerCoveredCount = s2cReachableCoveredOpcodes.filter((op) =>
    SINGLE_PLAYER_S2C_SET.has(op),
  ).length
  const s2cExcludedF3ObservedOpcodes = sortNumsAsc(
    [...observedS2cOpcodes].filter((op) => EXCLUDED_S2C_F3_OPCODE_SET.has(op)),
  )
  const s2cStrictlyUnreachableObservedOpcodes = sortNumsAsc(
    [...observedS2cOpcodes].filter((op) => S2C_STRICTLY_UNREACHABLE_OR_SPECIAL_SET.has(op)),
  )
  const s2cEffectiveF3CoveredOpcodes = s2cReachableCoveredOpcodes.filter((op) =>
    EFFECTIVE_S2C_F3_OPCODE_SET.has(op),
  )
  const s2cEffectiveF3MissingOpcodes = EFFECTIVE_S2C_F3_OPCODES_113C.filter(
    (op) => !s2cReachableCoveredSet.has(op),
  )
  const s2cSinglePlayerEffectiveF3CoveredCount = s2cReachableCoveredOpcodes.filter((op) =>
    EFFECTIVE_SINGLE_PLAYER_S2C_F3_SET.has(op),
  ).length
  const s2cSinglePlayerEffectiveF3MissingOpcodes =
    EFFECTIVE_SINGLE_PLAYER_S2C_F3_OPCODES_113C.filter((op) => !s2cReachableCoveredSet.has(op))

  const protocol: ProtocolCoverageMetrics = {
    c2sFunctionalCoveredOpcodes,
    c2sFunctionalCoveredCount: c2sFunctionalCoveredOpcodes.length,
    c2sFunctionalDenominator: FUNCTIONAL_C2S_OPCODES_113C.length,
    c2sFunctionalPct: roundPct(
      c2sFunctionalCoveredOpcodes.length,
      FUNCTIONAL_C2S_OPCODES_113C.length,
    ),
    c2sFunctionalMissingOpcodes,
    c2sSinglePlayerCoveredCount,
    c2sSinglePlayerDenominator: SINGLE_PLAYER_C2S_OPCODES_113C.length,
    c2sSinglePlayerPct: roundPct(
      c2sSinglePlayerCoveredCount,
      SINGLE_PLAYER_C2S_OPCODES_113C.length,
    ),
    c2sExcludedOpcodes: [...EXCLUDED_C2S_OPCODES_113C],
    c2sExcludedObservedOpcodes,
    c2sEffectiveCoveredCount: c2sEffectiveCoveredOpcodes.length,
    c2sEffectiveDenominator: EFFECTIVE_C2S_OPCODES_113C.length,
    c2sEffectivePct: roundPct(
      c2sEffectiveCoveredOpcodes.length,
      EFFECTIVE_C2S_OPCODES_113C.length,
    ),
    c2sEffectiveMissingOpcodes,
    c2sSinglePlayerEffectiveCoveredCount,
    c2sSinglePlayerEffectiveDenominator: EFFECTIVE_SINGLE_PLAYER_C2S_OPCODES_113C.length,
    c2sSinglePlayerEffectivePct: roundPct(
      c2sSinglePlayerEffectiveCoveredCount,
      EFFECTIVE_SINGLE_PLAYER_C2S_OPCODES_113C.length,
    ),
    c2sSinglePlayerEffectiveMissingOpcodes,
    c2sAllAcceptedOpcodes: sortNumsAsc(acceptedC2sOpcodes),
    s2cReachableCoveredOpcodes,
    s2cReachableCoveredCount: s2cReachableCoveredOpcodes.length,
    s2cReachableDenominator: REACHABLE_S2C_OPCODES_113C.length,
    s2cReachablePct: roundPct(
      s2cReachableCoveredOpcodes.length,
      REACHABLE_S2C_OPCODES_113C.length,
    ),
    s2cReachableMissingOpcodes,
    s2cSinglePlayerCoveredCount,
    s2cSinglePlayerDenominator: SINGLE_PLAYER_S2C_OPCODES_113C.length,
    s2cSinglePlayerPct: roundPct(
      s2cSinglePlayerCoveredCount,
      SINGLE_PLAYER_S2C_OPCODES_113C.length,
    ),
    s2cExcludedF3Opcodes: [...EXCLUDED_S2C_F3_OPCODES_113C],
    s2cExcludedF3ObservedOpcodes,
    s2cStrictlyUnreachableObservedOpcodes,
    s2cEffectiveF3CoveredCount: s2cEffectiveF3CoveredOpcodes.length,
    s2cEffectiveF3Denominator: EFFECTIVE_S2C_F3_OPCODES_113C.length,
    s2cEffectiveF3Pct: roundPct(
      s2cEffectiveF3CoveredOpcodes.length,
      EFFECTIVE_S2C_F3_OPCODES_113C.length,
    ),
    s2cEffectiveF3MissingOpcodes,
    s2cSinglePlayerEffectiveF3CoveredCount,
    s2cSinglePlayerEffectiveF3Denominator: EFFECTIVE_SINGLE_PLAYER_S2C_F3_OPCODES_113C.length,
    s2cSinglePlayerEffectiveF3Pct: roundPct(
      s2cSinglePlayerEffectiveF3CoveredCount,
      EFFECTIVE_SINGLE_PLAYER_S2C_F3_OPCODES_113C.length,
    ),
    s2cSinglePlayerEffectiveF3MissingOpcodes,
    s2cAllObservedOpcodes: sortNumsAsc(observedS2cOpcodes),
  }

  const difficultyPlayers = computeDifficultyPlayersCoverage(
    traces,
    extracted.townNpcClassIdSet,
    extracted.globalEnabledNonNpcMonsterIdSet,
  )
  const act5Guests = computeAct5GuestMonsterCoverage(traces, act5GuestPool)
  const pandemoniumWorldEvent = computePandemoniumWorldEventCoverage(traces, extracted.monsterByHcIdx)

  return {
    verifiedRecordingCount: traces.length,
    verifiedRecordingNames: traces.map((t) => t.recordingName).sort(),
    levels,
    monsters,
    skills,
    quests,
    protocol,
    difficultyPlayers,
    act5Guests,
    pandemoniumWorldEvent,
  }
}

const DIFFICULTY_LABELS_113C: readonly [
  'Normal (d=0)',
  'Nightmare (d=1)',
  'Hell (d=2)',
] = ['Normal (d=0)', 'Nightmare (d=1)', 'Hell (d=2)']

/**
 * Compute Difficulty (`0` Normal / `1` Nightmare / `2` Hell) & `/players 1..8` coverage matrix
 * strictly from verified zero-divergence F3+ DLL traces and their paired bundle scenarios.
 */
export function computeDifficultyPlayersCoverage(
  traces: readonly TraceRecordingEvidence[],
  townNpcClassIdSet: ReadonlySet<number>,
  globalEnabledNonNpcMonsterIdSet?: ReadonlySet<number>,
): DifficultyPlayersCoverageMetrics {
  const buckets = ([0, 1, 2] as const).map((difficulty) => ({
    difficulty,
    label: DIFFICULTY_LABELS_113C[difficulty],
    recordingCount: 0,
    framesScanned: 0,
    levelSet: new Set<number>(),
    monsterSet: new Set<number>(),
    playersSet: new Set<number>(),
    charClassCounts: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 } as Record<
      PlayerCharClassId113c,
      number
    >,
    primaryCharClassCounts: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 } as Record<
      PlayerCharClassId113c,
      number
    >,
    maxRecordingFramesScanned: 0,
    longRecordingCount: 0,
    multiClientRecordingCount: 0,
  }))
  const allPlayersSet = new Set<number>()
  const recordingsByPlayersX: Record<number, number> = {}

  for (const t of traces) {
    const diff = t.difficulty === 1 || t.difficulty === 2 ? t.difficulty : 0
    const px =
      Number.isInteger(t.playersX) && t.playersX >= 1 && t.playersX <= 8 ? t.playersX : 1
    const bucket = buckets[diff]!
    bucket.recordingCount += 1
    bucket.framesScanned += t.framesScanned
    if (t.framesScanned > bucket.maxRecordingFramesScanned) {
      bucket.maxRecordingFramesScanned = t.framesScanned
    }
    if (t.framesScanned >= LONG_RECORDING_MIN_FRAMES_113C) {
      bucket.longRecordingCount += 1
    }
    if (t.isMultiClientTrace) {
      bucket.multiClientRecordingCount += 1
    }
    const seenClassesInRec = new Set<number>(t.observedPlayerClassIds)
    for (const cls of ALL_PLAYER_CHAR_CLASS_IDS_113C) {
      if (seenClassesInRec.has(cls)) {
        bucket.charClassCounts[cls] += 1
      }
    }
    if (t.primaryPlayerClassId !== null) {
      bucket.primaryCharClassCounts[t.primaryPlayerClassId] += 1
    }
    bucket.playersSet.add(px)
    allPlayersSet.add(px)
    recordingsByPlayersX[px] = (recordingsByPlayersX[px] ?? 0) + 1
    for (const lvl of t.levelIds) {
      if (lvl >= 1 && lvl <= GLOBAL_LEVEL_COUNT_113C) bucket.levelSet.add(lvl)
    }
    for (const cid of t.rawMonsterClassIds) {
      if (
        !townNpcClassIdSet.has(cid) &&
        (globalEnabledNonNpcMonsterIdSet === undefined ||
          globalEnabledNonNpcMonsterIdSet.has(cid))
      ) {
        bucket.monsterSet.add(cid)
      }
    }
  }

  const rows = buckets.map((b): DifficultyCoverageRow => {
    const observedLevelIds = sortNumsAsc(b.levelSet)
    const observedNormalPlayableLevelIds = observedLevelIds.filter(
      (lvl) => lvl >= 1 && lvl <= GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C,
    )
    const normalPlayableSet = new Set<number>(observedNormalPlayableLevelIds)
    const missingNormalPlayableLevelIds: number[] = []
    for (let lvl = 1; lvl <= GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C; lvl++) {
      if (!normalPlayableSet.has(lvl)) missingNormalPlayableLevelIds.push(lvl)
    }
    const charClassRecordingCounts: Readonly<Record<PlayerCharClassId113c, number>> = {
      0: b.charClassCounts[0],
      1: b.charClassCounts[1],
      2: b.charClassCounts[2],
      3: b.charClassCounts[3],
      4: b.charClassCounts[4],
      5: b.charClassCounts[5],
      6: b.charClassCounts[6],
    }
    let charClassesWithMin2Count = 0
    for (const cls of ALL_PLAYER_CHAR_CLASS_IDS_113C) {
      if (charClassRecordingCounts[cls] >= 2) charClassesWithMin2Count += 1
    }
    const primaryCharClassRecordingCounts: Readonly<Record<PlayerCharClassId113c, number>> = {
      0: b.primaryCharClassCounts[0],
      1: b.primaryCharClassCounts[1],
      2: b.primaryCharClassCounts[2],
      3: b.primaryCharClassCounts[3],
      4: b.primaryCharClassCounts[4],
      5: b.primaryCharClassCounts[5],
      6: b.primaryCharClassCounts[6],
    }
    let primaryCharClassesWithMin2Count = 0
    for (const cls of ALL_PLAYER_CHAR_CLASS_IDS_113C) {
      if (primaryCharClassRecordingCounts[cls] >= 2) primaryCharClassesWithMin2Count += 1
    }
    const observedNonNpcMonsterIds = sortNumsAsc(b.monsterSet)
    const exercisedPlayersX = sortNumsAsc(b.playersSet)
    return {
      difficulty: b.difficulty,
      label: b.label,
      recordingCount: b.recordingCount,
      framesScanned: b.framesScanned,
      observedLevelIds,
      observedLevelCount: observedLevelIds.length,
      observedNonNpcMonsterIds,
      observedNonNpcMonsterCount: observedNonNpcMonsterIds.length,
      exercisedPlayersX,
      observedNormalPlayableLevelIds,
      observedNormalPlayableLevelCount: observedNormalPlayableLevelIds.length,
      missingNormalPlayableLevelIds,
      charClassRecordingCounts,
      charClassesWithMin2Count,
      primaryCharClassRecordingCounts,
      primaryCharClassesWithMin2Count,
      maxRecordingFramesScanned: b.maxRecordingFramesScanned,
      longRecordingCount: b.longRecordingCount,
      multiClientRecordingCount: b.multiClientRecordingCount,
    }
  }) as [DifficultyCoverageRow, DifficultyCoverageRow, DifficultyCoverageRow]

  return {
    byDifficulty: rows,
    exercisedPlayersX: sortNumsAsc(allPlayersSet),
    recordingsByPlayersX,
  }
}

/**
 * `#2105` (`[K9-11]`): Compute Act 5 Nightmare & Hell guest monster coverage strictly from
 * verified zero-divergence F3+ real-DLL traces recorded at `difficulty === 1` (NM) or `2` (Hell).
 * Covers all 143 spawnable Act 5 `nmon1..10` classes (incl. Normal-unspawnable `L110`
 * `[575, 580, 605]` and Blizzard first-match `617:cr_lancer8`, excl. `isSpawn=0` `[540..542]`)
 * plus all 7 guest-monster minion classes (`[642..644, 671..672, 699..700]`) = `150` total.
 */
export function computeAct5GuestMonsterCoverage(
  traces: readonly TraceRecordingEvidence[],
  guestPool: Act5GuestMonsterPoolData,
): Act5GuestMonsterCoverageMetrics {
  let nmRecordingCount = 0
  let hellRecordingCount = 0
  const nmHellLevels = new Set<number>()
  const nmHellMonsters = new Set<number>()
  for (const t of traces) {
    if (t.difficulty !== 1 && t.difficulty !== 2) continue
    if (t.difficulty === 1) nmRecordingCount += 1
    else hellRecordingCount += 1
    for (const lvl of t.levelIds) nmHellLevels.add(lvl)
    for (const cid of t.rawMonsterClassIds) {
      if (!guestPool.townNpcClassIdSet.has(cid)) nmHellMonsters.add(cid)
    }
  }
  const split = (ids: readonly number[], seen: ReadonlySet<number>) => {
    const covered: number[] = []
    const missing: number[] = []
    for (const id of ids) {
      if (seen.has(id)) covered.push(id)
      else missing.push(id)
    }
    return { covered, missing }
  }
  const lv = split(guestPool.activeLevelIds, nmHellLevels)
  const nmon = split(guestPool.spawnableAct5NmonIds, nmHellMonsters)
  const l110 = split(guestPool.normalUnspawnableUnlockedIds, nmHellMonsters)
  const minions = split(guestPool.guestMinionIds, nmHellMonsters)
  const req = split(guestPool.allRequiredGuestMonsterIds, nmHellMonsters)
  return {
    nmRecordingCount,
    hellRecordingCount,
    activeLevelCoveredIds: lv.covered,
    activeLevelCoveredCount: lv.covered.length,
    activeLevelDenominator: guestPool.activeLevelIds.length,
    activeLevelPct: roundPct(lv.covered.length, guestPool.activeLevelIds.length),
    missingActiveLevelIds: lv.missing,
    nmonCoveredIds: nmon.covered,
    nmonCoveredCount: nmon.covered.length,
    nmonDenominator: guestPool.spawnableAct5NmonIds.length,
    nmonPct: roundPct(nmon.covered.length, guestPool.spawnableAct5NmonIds.length),
    missingNmonIds: nmon.missing,
    l110UnlockedCoveredIds: l110.covered,
    l110UnlockedCoveredCount: l110.covered.length,
    l110UnlockedDenominator: guestPool.normalUnspawnableUnlockedIds.length,
    missingL110UnlockedIds: l110.missing,
    guestMinionCoveredIds: minions.covered,
    guestMinionCoveredCount: minions.covered.length,
    guestMinionDenominator: guestPool.guestMinionIds.length,
    missingGuestMinionIds: minions.missing,
    requiredCoveredIds: req.covered,
    requiredCoveredCount: req.covered.length,
    requiredDenominator: guestPool.allRequiredGuestMonsterIds.length,
    requiredPct: roundPct(req.covered.length, guestPool.allRequiredGuestMonsterIds.length),
    missingRequiredIds: req.missing,
    complete:
      nmRecordingCount > 0 &&
      hellRecordingCount > 0 &&
      lv.missing.length === 0 &&
      req.missing.length === 0,
  }
}

export const PANDEMONIUM_LEVEL_IDS_113C: readonly number[] = [133, 134, 135, 136]
export const PANDEMONIUM_BOSS_CLASS_IDS_113C: readonly number[] = [
  333, 704, 705, 706, 707, 708, 709,
]
export const PANDEMONIUM_SUMMON_CLASS_IDS_113C: readonly number[] = [
  710, 711, 725, 726, 727, 728, 729, 730, 731, 732, 733,
]
export const PANDEMONIUM_ALL_CLASS_IDS_113C: readonly number[] = [
  333,
  704, 705, 706, 707, 708, 709, 710, 711, 712, 713,
  714, 715, 716, 717, 718, 719, 720, 721, 722, 723,
  724, 725, 726, 727, 728, 729, 730, 731, 732, 733,
]
export const PANDEMONIUM_MONAI_IDS_113C: readonly number[] = [144, 145, 146, 147]

/**
 * `#2106` (`[K9-12]`): Compute Hell Pandemonium Event (`L133..L136`, 6 Uber Bosses, 11 summons) &
 * World Event Diablo Clone (`333`) coverage strictly from verified zero-divergence F3+ real-DLL
 * traces recorded at `difficulty === 2` (Hell).
 */
export function computePandemoniumWorldEventCoverage(
  traces: readonly TraceRecordingEvidence[],
  monsterByHcIdx?: ReadonlyMap<number, { readonly enabled: boolean; readonly ai: string }>,
): PandemoniumWorldEventCoverageMetrics {
  let hellRecordingCount = 0
  const hellLevels = new Set<number>()
  const hellMonsters = new Set<number>()
  const hellKilled = new Set<number>()
  for (const t of traces) {
    if (t.difficulty !== 2) continue
    hellRecordingCount += 1
    for (const lvl of t.levelIds) hellLevels.add(lvl)
    for (const cid of t.rawMonsterClassIds) hellMonsters.add(cid)
    for (const cid of t.quest.killedMonsterClassIds) hellKilled.add(cid)
  }
  const hellMonAi = new Set<number>()
  // D2Game.dll .data gpAiTable @ 0x6FD2F088..0x6FD2F0B8 / MonAI.txt:
  //   [144]=UberIzual (706), [145]=UberBaal (709), [146]=UberMephisto (704), [147]=UberDiablo (705)
  const fallbackAiByClass = new Map<number, number>([
    [706, 144],
    [709, 145],
    [704, 146],
    [705, 147],
  ])
  for (const cid of hellMonsters) {
    if (monsterByHcIdx !== undefined) {
      const mon = monsterByHcIdx.get(cid)
      if (mon !== undefined && mon.enabled && mon.ai) {
        const aiIdx = resolveMonAiIndexByName(mon.ai)
        if (aiIdx !== undefined) hellMonAi.add(aiIdx)
      }
    } else {
      const aiIdx = fallbackAiByClass.get(cid)
      if (aiIdx !== undefined) hellMonAi.add(aiIdx)
    }
  }
  const split = (ids: readonly number[], seen: ReadonlySet<number>) => {
    const covered: number[] = []
    const missing: number[] = []
    for (const id of ids) {
      if (seen.has(id)) covered.push(id)
      else missing.push(id)
    }
    return { covered, missing }
  }
  const lv = split(PANDEMONIUM_LEVEL_IDS_113C, hellLevels)
  const cls = split(PANDEMONIUM_ALL_CLASS_IDS_113C, hellMonsters)
  const bossObs = split(PANDEMONIUM_BOSS_CLASS_IDS_113C, hellMonsters)
  const bossKill = split(PANDEMONIUM_BOSS_CLASS_IDS_113C, hellKilled)
  const summ = split(PANDEMONIUM_SUMMON_CLASS_IDS_113C, hellMonsters)
  const ai = split(PANDEMONIUM_MONAI_IDS_113C, hellMonAi)
  return {
    hellRecordingCount,
    levelCoveredIds: lv.covered,
    levelCoveredCount: lv.covered.length,
    levelDenominator: PANDEMONIUM_LEVEL_IDS_113C.length,
    levelPct: roundPct(lv.covered.length, PANDEMONIUM_LEVEL_IDS_113C.length),
    missingLevelIds: lv.missing,
    classCoveredIds: cls.covered,
    classCoveredCount: cls.covered.length,
    classDenominator: PANDEMONIUM_ALL_CLASS_IDS_113C.length,
    classPct: roundPct(cls.covered.length, PANDEMONIUM_ALL_CLASS_IDS_113C.length),
    missingClassIds: cls.missing,
    bossObservedIds: bossObs.covered,
    bossObservedCount: bossObs.covered.length,
    bossKilledIds: bossKill.covered,
    bossKilledCount: bossKill.covered.length,
    bossDenominator: PANDEMONIUM_BOSS_CLASS_IDS_113C.length,
    missingBossKilledIds: bossKill.missing,
    summonClassCoveredIds: summ.covered,
    summonClassCoveredCount: summ.covered.length,
    summonClassDenominator: PANDEMONIUM_SUMMON_CLASS_IDS_113C.length,
    missingSummonClassIds: summ.missing,
    monAiCoveredIds: ai.covered,
    monAiCoveredCount: ai.covered.length,
    monAiDenominator: PANDEMONIUM_MONAI_IDS_113C.length,
    missingMonAiIds: ai.missing,
    complete:
      hellRecordingCount > 0 &&
      lv.missing.length === 0 &&
      cls.missing.length === 0 &&
      bossKill.missing.length === 0 &&
      ai.missing.length === 0,
  }
}

function aggregateDivergedSupplemental(
  divergedTraces: readonly TraceRecordingEvidence[],
  extracted: Act1ExtractedCatalogData,
): DivergedSupplementalSlice {
  const act1LevelSet = new Set<number>(extracted.levelIds)
  const act1HostileSet = new Set<number>(extracted.act1AllHostileMonsterIds)
  const lvlSet = new Set<number>()
  const monSet = new Set<number>()
  const selectability = getSkillSelectabilitySummary(extracted.mpqDir)
  const selSkillSet = new Set<number>()
  const castSkillSet = new Set<number>()

  for (const t of divergedTraces) {
    for (const id of t.levelIds) {
      if (act1LevelSet.has(id)) lvlSet.add(id)
    }
    for (const id of t.rawMonsterClassIds) {
      if (!extracted.townNpcClassIdSet.has(id) && act1HostileSet.has(id)) monSet.add(id)
    }
    for (const id of t.selectedSkillIds) {
      if (extracted.validSkillIdSet.has(id)) selSkillSet.add(id)
    }
    for (const id of t.castSkillIds) {
      if (extracted.validSkillIdSet.has(id) && !selectability.nonCastableSkillIds.has(id)) {
        castSkillSet.add(id)
      }
    }
  }

  return {
    divergedRecordingCount: divergedTraces.length,
    divergedRecordingNames: divergedTraces.map((t) => t.recordingName).sort(),
    act1LevelIdsObserved: sortNumsAsc(lvlSet),
    act1HostileMonsterIdsObserved: sortNumsAsc(monSet),
    selectedSkillIdsObserved: sortNumsAsc(selSkillSet),
    castSkillIdsObserved: sortNumsAsc(castSkillSet),
  }
}

// ============================================================================
// Tier 3 — Real-DLL Function Coverage Audit Runner
// ============================================================================

export function runDllFunctionCoverageAudit(repoRoot = REPO_ROOT): DllFunctionCoverageTier {
  const auditScript = join(repoRoot, 'tools/oracle/k6/audit-dll-coverage.py')
  const run = spawnSync('python3', ['-B', auditScript, '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (run.status !== 0) {
    throw new Error(
      `audit-dll-coverage.py failed (rc=${String(run.status)}): ${(run.stderr || run.stdout).slice(-2000)}`,
    )
  }
  const parsed = JSON.parse(run.stdout) as {
    readonly d2Common?: {
      readonly total?: unknown
      readonly scenarioExecuted?: unknown
      readonly scenarioPct?: unknown
      readonly registeredUnreached?: unknown
    }
    readonly d2Game?: {
      readonly total?: unknown
      readonly scenarioExecuted?: unknown
      readonly scenarioPct?: unknown
      readonly registeredUnreached?: unknown
    }
  }
  const c = parsed.d2Common
  const g = parsed.d2Game
  if (
    c === undefined ||
    g === undefined ||
    typeof c.total !== 'number' ||
    typeof c.scenarioExecuted !== 'number' ||
    typeof c.registeredUnreached !== 'number' ||
    typeof g.total !== 'number' ||
    typeof g.scenarioExecuted !== 'number' ||
    typeof g.registeredUnreached !== 'number'
  ) {
    throw new Error('Malformed JSON output from tools/oracle/k6/audit-dll-coverage.py --json')
  }

  const combinedExecuted = c.scenarioExecuted + g.scenarioExecuted
  const combinedTotal = c.total + g.total
  const combinedPct = roundPct(combinedExecuted, combinedTotal)
  const d2CommonPct = roundPct(c.scenarioExecuted, c.total)
  const d2GamePct = roundPct(g.scenarioExecuted, g.total)
  const floorPassed =
    combinedExecuted >= DLL_COVERAGE_FLOOR_EXECUTED && combinedPct >= DLL_COVERAGE_FLOOR_PCT

  return {
    d2CommonExecuted: c.scenarioExecuted,
    d2CommonTotal: c.total,
    d2CommonPct,
    d2CommonRegisteredUnreached: c.registeredUnreached,
    d2GameExecuted: g.scenarioExecuted,
    d2GameTotal: g.total,
    d2GamePct,
    d2GameRegisteredUnreached: g.registeredUnreached,
    combinedExecuted,
    combinedTotal,
    combinedPct,
    floorExecuted: DLL_COVERAGE_FLOOR_EXECUTED,
    floorPct: DLL_COVERAGE_FLOOR_PCT,
    floorPassed,
  }
}

export function assertDllCoverageFloor(tier3: DllFunctionCoverageTier): void {
  if (!tier3.floorPassed) {
    throw new Error(
      `Real-DLL function coverage floor violated: ${String(tier3.combinedExecuted)} / ${String(tier3.combinedTotal)} (${tier3.combinedPct.toFixed(2)}%) is below required floor >= ${String(tier3.floorExecuted)} (${tier3.floorPct.toFixed(2)}%)`,
    )
  }
}

// ============================================================================
// Full Parity Metrics Computation
// ============================================================================

/**
 * Auto-discovers and validates all sibling Normal multi-Act catalogs (`act2..5-normal-catalog.json`,
 * `cow-normal-catalog.json`) in `catalogDir`, enforcing `{ requireComplete: true }` across every
 * sibling scope (Acts 2–5 and Cow alongside Act 1).
 */
export function loadDefaultSiblingActCatalogs(
  catalogDir: string,
  worldData: NormalWorldCatalogData,
): ActCatalogDocument[] {
  const siblingPaths = discoverExistingActCatalogPaths(catalogDir)
  const catalogs: ActCatalogDocument[] = []
  for (const item of siblingPaths) {
    if (item.scope === 1) continue
    catalogs.push(
      loadAndValidateActCatalog(item.path, item.scope, worldData.byScope[item.scope], {
        requireComplete: true,
      }),
    )
  }
  return catalogs
}

export function computeParityMetrics(options?: ComputeParityMetricsOptions): ParityMetricsReport {
  const manualDir = resolve(options?.manualDir ?? MANUAL_PLAY_RECORDINGS_DIR)
  const botDir = resolve(options?.botDir ?? BOT_PLAY_RECORDINGS_DIR)
  const catalogPath = resolve(options?.catalogPath ?? DEFAULT_ACT1_CATALOG_PATH)

  const extracted = options?.extractedData ?? extractAct1CatalogData(options?.mpqDir)
  const worldData = options?.worldData ?? extractAllNormalCatalogData(options?.mpqDir)
  const act5GuestPool = options?.act5GuestPool ?? extractAct5GuestMonsterPool(options?.mpqDir)

  let loadedCatalogs: (Act1CatalogDocument | ActCatalogDocument)[]
  let act1Catalog: Act1CatalogDocument | ActCatalogDocument

  if (options?.catalogs !== undefined && options.catalogs.length > 0) {
    loadedCatalogs = [...options.catalogs]
    const foundA1 = loadedCatalogs.find((c) => c.act === 1)
    act1Catalog =
      foundA1 ??
      options.catalog ??
      loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH, { extractedData: extracted })
  } else if (options?.catalog !== undefined) {
    act1Catalog = options.catalog
    loadedCatalogs = [options.catalog]
  } else {
    const primaryAct1 = loadAndValidateAct1Catalog(catalogPath, { extractedData: extracted })
    act1Catalog = primaryAct1
    loadedCatalogs = [primaryAct1]
    // Auto-discover any existing sibling multi-Act catalogs (`act2..5-normal-catalog.json`,
    // `cow-normal-catalog.json`) when running with the default Act 1 catalog path.
    if (catalogPath === DEFAULT_ACT1_CATALOG_PATH) {
      loadedCatalogs.push(...loadDefaultSiblingActCatalogs(dirname(catalogPath), worldData))
    }
  }

  const act1QuestChains = extractCatalogQuestChains(act1Catalog)

  const manualManifest = readPlayRecordingManifest(manualDir)
  const botManifest = readPlayRecordingManifest(botDir)
  // A documented exception needs a reason, a tracked issue and a kb/ proof that exists on disk.
  assertDocumentedExceptionsProven(manualManifest)
  assertDocumentedExceptionsProven(botManifest)
  const documentedExceptions = [
    ...collectDocumentedExceptions(manualManifest, 'manual'),
    ...collectDocumentedExceptions(botManifest, 'bot'),
  ]

  const manualTier1 = computeRecordingParityTier(manualManifest.recordings)
  const botTier1 = computeRecordingParityTier(botManifest.recordings)
  const combinedTier1 = computeRecordingParityTier([
    ...manualManifest.recordings,
    ...botManifest.recordings,
  ])
  const botCatalog = computeBotCatalogProgress(botManifest, loadedCatalogs)

  const manualVerifiedTraces: TraceRecordingEvidence[] = []
  const botVerifiedTraces: TraceRecordingEvidence[] = []
  const divergedTraces: TraceRecordingEvidence[] = []

  for (const entry of manualManifest.recordings) {
    if (entry.outcome === 'blocked') continue
    const trace = loadTraceEvidenceForEntry(manualDir, entry)
    if (isVerifiedZeroDivergenceEntry(entry)) {
      manualVerifiedTraces.push(trace)
    } else {
      divergedTraces.push(trace)
    }
  }

  for (const entry of botManifest.recordings) {
    if (entry.outcome === 'blocked') continue
    const trace = loadTraceEvidenceForEntry(botDir, entry)
    if (isVerifiedZeroDivergenceEntry(entry)) {
      botVerifiedTraces.push(trace)
    } else {
      divergedTraces.push(trace)
    }
  }

  const manualCoverage = aggregateContentCoverage(
    manualVerifiedTraces,
    extracted,
    worldData,
    act1QuestChains,
    act5GuestPool,
  )
  const botCoverage = aggregateContentCoverage(
    botVerifiedTraces,
    extracted,
    worldData,
    act1QuestChains,
    act5GuestPool,
  )
  const combinedCoverage = aggregateContentCoverage(
    [...manualVerifiedTraces, ...botVerifiedTraces],
    extracted,
    worldData,
    act1QuestChains,
    act5GuestPool,
  )
  const divergedSupplemental = aggregateDivergedSupplemental(divergedTraces, extracted)

  const tier3 = options?.dllCoverageOverride ?? runDllFunctionCoverageAudit()

  return {
    schemaVersion: 1,
    tier1: {
      manual: manualTier1,
      bot: botTier1,
      combined: combinedTier1,
      botCatalog,
      documentedExceptions,
    },
    tier2: {
      manual: manualCoverage,
      bot: botCoverage,
      combined: combinedCoverage,
      divergedSupplemental,
    },
    tier3,
  }
}

// ============================================================================
// Formatting (Console + Deterministic Markdown Block for `docs/oracle/coverage.md`)
// ============================================================================

function fmtInt(n: number): string {
  return n.toLocaleString('en-US')
}

function fmtPct(pct: number | null): string {
  return pct === null ? '—' : `${pct.toFixed(2)}%`
}

function fmtRatio(num: number, den: number, pct: number): string {
  return `${fmtInt(num)} / ${fmtInt(den)} (${pct.toFixed(2)}%)`
}

function actScopeDisplayLabel(scope: ActScope): string {
  if (scope === 'cow') return 'Cow (L39)'
  const [lo, hi] = ACT_NORMAL_LEVEL_RANGES[scope]
  return `Act ${String(scope)} (L${String(lo)}..L${String(hi)})`
}

export function formatParityMetricsConsole(report: ParityMetricsReport): string {
  const lines: string[] = []
  const { tier1, tier2, tier3 } = report

  lines.push('=== K7/K8 Real-DLL Parity Metrics Report (#2059 / #2067) ===')
  lines.push('')
  lines.push('--- Tier 1: Recording-Level & Frame-Level Real-DLL Parity ---')
  lines.push(
    `  Manual   : ${fmtInt(tier1.manual.zeroDivergenceCount)} / ${fmtInt(tier1.manual.totalRecordings)} zero-divergence (${fmtPct(tier1.manual.recordingZeroDivergencePct)}) | frames ${fmtInt(tier1.manual.matchingFrames)} / ${fmtInt(tier1.manual.framesCompared)} (${fmtPct(tier1.manual.frameMatchPct)}) | diverged=${String(tier1.manual.divergedCount)} blocked=${String(tier1.manual.blockedCount)}`,
  )
  lines.push(
    `  Bot      : ${fmtInt(tier1.bot.zeroDivergenceCount)} / ${fmtInt(tier1.bot.totalRecordings)} zero-divergence (${fmtPct(tier1.bot.recordingZeroDivergencePct)}) | frames ${fmtInt(tier1.bot.matchingFrames)} / ${fmtInt(tier1.bot.framesCompared)} (${fmtPct(tier1.bot.frameMatchPct)}) | diverged=${String(tier1.bot.divergedCount)} blocked=${String(tier1.bot.blockedCount)}`,
  )
  lines.push(
    `  Combined : ${fmtInt(tier1.combined.zeroDivergenceCount)} / ${fmtInt(tier1.combined.totalRecordings)} zero-divergence (${fmtPct(tier1.combined.recordingZeroDivergencePct)}) | frames ${fmtInt(tier1.combined.matchingFrames)} / ${fmtInt(tier1.combined.framesCompared)} (${fmtPct(tier1.combined.frameMatchPct)})`,
  )
  lines.push(
    `  Catalog  : ${fmtInt(tier1.botCatalog.zeroDivergenceCells)} / ${fmtInt(tier1.botCatalog.totalCells)} zero-divergence (${tier1.botCatalog.catalogZeroDivergencePct.toFixed(2)}%) | diverged=${String(tier1.botCatalog.divergedCells)} blocked=${String(tier1.botCatalog.blockedCells)} unrun=${String(tier1.botCatalog.unrunCells)} documented-exceptions=${String(tier1.botCatalog.exceptedCells)} | scopes=[${tier1.botCatalog.loadedScopes.join(',')}]`,
  )

  lines.push('')
  lines.push('--- Tier 2: 4-Dimension Content Coverage (Zero-Divergence DLL Traces F3+ ONLY) ---')
  const c = tier2.combined
  const m = tier2.manual
  const b = tier2.bot
  lines.push(
    `  Levels   (Act 1 Normal 1..38)    : combined ${fmtRatio(c.levels.act1NormalCoveredCount, c.levels.act1NormalDenominator, c.levels.act1NormalPct)} | manual ${fmtRatio(m.levels.act1NormalCoveredCount, m.levels.act1NormalDenominator, m.levels.act1NormalPct)} | bot ${fmtRatio(b.levels.act1NormalCoveredCount, b.levels.act1NormalDenominator, b.levels.act1NormalPct)}`,
  )
  lines.push(
    `  Levels   (Normal Playable / 132) : combined ${fmtRatio(c.levels.globalNormalPlayableCoveredCount, c.levels.globalNormalPlayableDenominator, c.levels.globalNormalPlayablePct)} | Global 1..136 ${fmtRatio(c.levels.globalCoveredCount, c.levels.globalDenominator, c.levels.globalPct)}`,
  )
  lines.push(
    `  Monsters (Act 1 Levels.txt)      : combined ${fmtRatio(c.monsters.act1LevelsTxtCoveredCount, c.monsters.act1LevelsTxtDenominator, c.monsters.act1LevelsTxtPct)} | manual ${fmtRatio(m.monsters.act1LevelsTxtCoveredCount, m.monsters.act1LevelsTxtDenominator, m.monsters.act1LevelsTxtPct)} | bot ${fmtRatio(b.monsters.act1LevelsTxtCoveredCount, b.monsters.act1LevelsTxtDenominator, b.monsters.act1LevelsTxtPct)}`,
  )
  lines.push(
    `  Monsters (Normal Union / 244)    : combined ${fmtRatio(c.monsters.globalNormalLevelsTxtCoveredCount, c.monsters.globalNormalLevelsTxtDenominator, c.monsters.globalNormalLevelsTxtPct)} | preset/scripted bosses ${fmtRatio(c.monsters.globalPresetBossSlotsCoveredCount, c.monsters.globalPresetBossSlotsDenominator, c.monsters.globalPresetBossSlotsPct)}`,
  )
  const missingMonText = formatActiveMissingMonsterSummary(
    c.monsters.globalReachableNonNpcMissingIds,
  )
  lines.push(
    `  Monsters (Global Non-NPC)        : combined ${fmtRatio(c.monsters.globalReachableNonNpcCoveredCount, c.monsters.globalReachableNonNpcDenominator, c.monsters.globalReachableNonNpcPct)} (${String(c.monsters.deprecatedNonNpcCount)} deprecated/unreachable/client-only listed separately from ${String(c.monsters.globalEnabledNonNpcDenominator)} raw enabled non-NPC; ${missingMonText.consoleText}; ${String(c.monsters.excludedNpcIdsObserved.length)} observed town NPCs excluded)`,
  )
  lines.push(
    `  Monsters (Act 5 NM/Hell Guests)  : combined ${fmtRatio(c.act5Guests.requiredCoveredCount, c.act5Guests.requiredDenominator, c.act5Guests.requiredPct)} (nmon ${String(c.act5Guests.nmonCoveredCount)}/${String(c.act5Guests.nmonDenominator)} incl. L110 [575,580,605] ${String(c.act5Guests.l110UnlockedCoveredCount)}/${String(c.act5Guests.l110UnlockedDenominator)}; minions ${String(c.act5Guests.guestMinionCoveredCount)}/${String(c.act5Guests.guestMinionDenominator)}; lvls ${String(c.act5Guests.activeLevelCoveredCount)}/${String(c.act5Guests.activeLevelDenominator)}; NM=${String(c.act5Guests.nmRecordingCount)} Hell=${String(c.act5Guests.hellRecordingCount)})`,
  )
  const pw = c.pandemoniumWorldEvent
  lines.push(
    `  Pandemonium / DClone (Hell)      : classes ${fmtRatio(pw.classCoveredCount, pw.classDenominator, pw.classPct)} | lvls L133..L136 ${fmtRatio(pw.levelCoveredCount, pw.levelDenominator, pw.levelPct)} | bosses killed ${String(pw.bossKilledCount)}/${String(pw.bossDenominator)} (seen ${String(pw.bossObservedCount)}/${String(pw.bossDenominator)}) | summons ${String(pw.summonClassCoveredCount)}/${String(pw.summonClassDenominator)} | MonAI[144..147] ${String(pw.monAiCoveredCount)}/${String(pw.monAiDenominator)}`,
  )
  lines.push(
    `  MonAI    (MonStats.AI / ${String(c.monsters.monAi.reachableDenominator)})     : combined ${fmtRatio(c.monsters.monAi.reachableCoveredCount, c.monsters.monAi.reachableDenominator, c.monsters.monAi.reachablePct)} | non-NPC ${fmtRatio(c.monsters.monAi.nonNpcReachableCoveredCount, c.monsters.monAi.nonNpcReachableDenominator, c.monsters.monAi.nonNpcReachablePct)} (${String(c.monsters.monAi.deprecatedCount)} deprecated excluded separately from ${String(c.monsters.monAi.usedDenominator)} raw used; missing: ${c.monsters.monAi.reachableMissingIds.map((id, i) => `${String(id)}:${c.monsters.monAi.reachableMissingNames[i] ?? ''}`).join(', ') || 'none'}) | Expansion AI ${fmtRatio(c.monsters.monAi.expansionCoveredCount, c.monsters.monAi.expansionDenominator, c.monsters.monAi.expansionPct)} | Expansion summons ${fmtRatio(c.monsters.monAi.expansionSummonClassesCoveredCount, c.monsters.monAi.expansionSummonClassesDenominator, c.monsters.monAi.expansionSummonClassesPct)}`,
  )
  lines.push(
    `  Skills   (Classic 5-Class / 150) : selected ${fmtRatio(c.skills.selectedClassicCount, c.skills.classicDenominator, c.skills.selectedClassicPct)} (${fmtRatio(c.skills.selectedClassicCount, c.skills.classicSelectableDenominator, c.skills.selectedClassicSelectablePct)} selectable) | cast ${fmtRatio(c.skills.castClassicCount, c.skills.classicDenominator, c.skills.castClassicPct)} (${fmtRatio(c.skills.castClassicCount, c.skills.classicCastableDenominator, c.skills.castClassicCastablePct)} active)`,
  )
  lines.push(
    `  Skills   (LoD 7-Class / 210)     : selected ${fmtRatio(c.skills.selectedLodCount, c.skills.lodDenominator, c.skills.selectedLodPct)} (${fmtRatio(c.skills.selectedLodCount, c.skills.lodSelectableDenominator, c.skills.selectedLodSelectablePct)} selectable) | cast ${fmtRatio(c.skills.castLodCount, c.skills.lodDenominator, c.skills.castLodPct)} (${fmtRatio(c.skills.castLodCount, c.skills.lodCastableDenominator, c.skills.castLodCastablePct)} active) | all Skills.txt: selected=${String(c.skills.selectedAllCount)} cast=${String(c.skills.castAllCount)}`,
  )
  lines.push(
    `  Quests   (Act 1 / Global 27)     : Act 1 ${fmtRatio(c.quests.verifiedFullQuestsCount, c.quests.act1QuestDenominator, c.quests.act1QuestPct)} | Global ${fmtRatio(c.quests.globalVerifiedFullQuestsCount, c.quests.globalQuestDenominator, c.quests.globalQuestPct)} | milestones ${fmtRatio(c.quests.totalWithCowVerifiedMilestonesCount, c.quests.totalWithCowMilestoneDenominator, c.quests.totalWithCowMilestonePct)} (incl. Cow ${String(c.quests.cowPortalVerifiedMilestonesCount)}/${String(c.quests.cowPortalMilestoneDenominator)})`,
  )
  lines.push(
    `  Protocol (Functional C2S / ${String(c.protocol.c2sEffectiveDenominator)})   : effective ${fmtRatio(c.protocol.c2sEffectiveCoveredCount, c.protocol.c2sEffectiveDenominator, c.protocol.c2sEffectivePct)} (SP ${fmtRatio(c.protocol.c2sSinglePlayerEffectiveCoveredCount, c.protocol.c2sSinglePlayerEffectiveDenominator, c.protocol.c2sSinglePlayerEffectivePct)}; raw ${fmtRatio(c.protocol.c2sFunctionalCoveredCount, c.protocol.c2sFunctionalDenominator, c.protocol.c2sFunctionalPct)}, ${String(c.protocol.c2sExcludedOpcodes.length)} excl) | manual ${fmtRatio(m.protocol.c2sEffectiveCoveredCount, m.protocol.c2sEffectiveDenominator, m.protocol.c2sEffectivePct)} | bot ${fmtRatio(b.protocol.c2sEffectiveCoveredCount, b.protocol.c2sEffectiveDenominator, b.protocol.c2sEffectivePct)}`,
  )
  lines.push(
    `  Protocol (Observable F3+ S2C/${String(c.protocol.s2cEffectiveF3Denominator)}): effective ${fmtRatio(c.protocol.s2cEffectiveF3CoveredCount, c.protocol.s2cEffectiveF3Denominator, c.protocol.s2cEffectiveF3Pct)} (SP ${fmtRatio(c.protocol.s2cSinglePlayerEffectiveF3CoveredCount, c.protocol.s2cSinglePlayerEffectiveF3Denominator, c.protocol.s2cSinglePlayerEffectiveF3Pct)}; raw ${fmtRatio(c.protocol.s2cReachableCoveredCount, c.protocol.s2cReachableDenominator, c.protocol.s2cReachablePct)}, SP raw ${fmtRatio(c.protocol.s2cSinglePlayerCoveredCount, c.protocol.s2cSinglePlayerDenominator, c.protocol.s2cSinglePlayerPct)}, ${String(c.protocol.s2cExcludedF3Opcodes.length)} excl) | manual ${fmtRatio(m.protocol.s2cEffectiveF3CoveredCount, m.protocol.s2cEffectiveF3Denominator, m.protocol.s2cEffectiveF3Pct)} | bot ${fmtRatio(b.protocol.s2cEffectiveF3CoveredCount, b.protocol.s2cEffectiveF3Denominator, b.protocol.s2cEffectiveF3Pct)}`,
  )
  const dp = c.difficultyPlayers
  const dpSummary = dp.byDifficulty
    .map(
      (r) =>
        `${r.label}: rec=${String(r.recordingCount)} f=${fmtInt(r.framesScanned)} lvls=${String(r.observedLevelCount)} mons=${String(r.observedNonNpcMonsterCount)} px=[${r.exercisedPlayersX.join(',')}]`,
    )
    .join(' | ')
  lines.push(
    `  Diff & /players (F3+ verified)   : ${dpSummary} | all playersX=[${dp.exercisedPlayersX.join(',')}]`,
  )
  const dpDepthSummary = dp.byDifficulty
    .map(
      (r) =>
        `${r.label}: L1..132=${String(r.observedNormalPlayableLevelCount)}/${String(GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C)} cls>=2=${String(r.charClassesWithMin2Count)}/7 mp=${String(r.multiClientRecordingCount)} maxF=${fmtInt(r.maxRecordingFramesScanned)} long=${String(r.longRecordingCount)}`,
    )
    .join(' | ')
  lines.push(`  Diff Depth (L132/cls/mp/45kf)    : ${dpDepthSummary}`)
  if (tier2.divergedSupplemental.divergedRecordingCount > 0) {
    lines.push(
      `  Diverged (supplemental, NOT verified): ${String(tier2.divergedSupplemental.divergedRecordingCount)} recordings, ${String(tier2.divergedSupplemental.act1LevelIdsObserved.length)} Act 1 levels, ${String(tier2.divergedSupplemental.act1HostileMonsterIdsObserved.length)} Act 1 hostile monsters`,
    )
  }

  lines.push('')
  lines.push('--- Tier 3: Real-DLL Function Coverage Floor (audit-dll-coverage.py) ---')
  lines.push(
    `  D2Common : ${fmtRatio(tier3.d2CommonExecuted, tier3.d2CommonTotal, tier3.d2CommonPct)} (registered unreached: ${fmtInt(tier3.d2CommonRegisteredUnreached)})`,
  )
  lines.push(
    `  D2Game   : ${fmtRatio(tier3.d2GameExecuted, tier3.d2GameTotal, tier3.d2GamePct)} (registered unreached: ${fmtInt(tier3.d2GameRegisteredUnreached)})`,
  )
  lines.push(
    `  Combined : ${fmtRatio(tier3.combinedExecuted, tier3.combinedTotal, tier3.combinedPct)} | floor >= ${fmtInt(tier3.floorExecuted)} (${tier3.floorPct.toFixed(2)}%) -> ${tier3.floorPassed ? 'PASS' : 'FAIL'}`,
  )

  return lines.join('\n')
}

/**
 * Render the deterministic Markdown block placed between `K7_METRICS_START_MARKER` and
 * `K7_METRICS_END_MARKER` in `docs/oracle/coverage.md`. Contains zero wall-clock timestamps so
 * `--check` is strictly reproducible across runs.
 */
export function renderCoverageMarkdownSection(
  report: ParityMetricsReport,
  options?: {
    readonly scenarioUnreachedPath?: string
    readonly deferredFloors?: readonly DifficultyDepthDeferredFloor[]
  },
): string {
  const { tier1, tier2, tier3 } = report
  const m = tier2.manual
  const b = tier2.bot
  const c = tier2.combined
  const missingMonMd = formatActiveMissingMonsterSummary(
    c.monsters.globalReachableNonNpcMissingIds,
  )
  const spReachableCount = readScenarioUnreachedSpReachableCount(options?.scenarioUnreachedPath)
  const lines: string[] = []

  lines.push(K7_METRICS_START_MARKER)
  lines.push('## 10. K7/K8 自动化真 DLL 对拍度量（`#2059` / `#2067`）')
  lines.push('')
  lines.push(
    '> 本节由 `npx tsx tools/oracle/report-parity-metrics.ts --write-docs` 从真实 1.13c DLL trace（`*.dll-trace.ndjson.gz`，F3+ 锁步窗口）自动计算生成；一致性校验命令：`npx tsx tools/oracle/report-parity-metrics.ts --check`。',
  )
  lines.push(
    '> **历史档案区分**：上文 §1–§8 为 **2026-11-05 历史档案基线**（M23 收尾 `cb807325`，14 个 K0/P5 `.oracle.ndjson.gz` 场景，当时尚无 13 份 `#2037` 手动录制）。下表按 K7/K8 严格 DLL trace 口径重算了 **K7 试点前基线（`main` @ `62d02495` 13 份手动录制：13/13 零分歧、20,596/20,596 帧、关卡 3/38、第一幕怪物 3/56 + 0/5、全局非 NPC 16/644、经典技能 106/150 选用 / 86/150 施法、任务 0/6 [0/19]、真 DLL 函数覆盖 3,516/4,810 = 73.10%）**，并与当前机器人录制及全五幕 + 奶牛关普通难度进度并列展示。',
  )
  lines.push(
    '> **任务证据采集决策（Option A — 零 Hook 风险）**：全 27 条主线任务（82 个里程碑）+ 秘密奶牛关传送门（2 个里程碑，共 84 个里程碑）直接解析真实 DLL 在 `s2c[]` 中发出的原版任务与物品封包（`0x28` 玩家任务字、`0x29` 局内任务字、`0x5D` 状态、`0x50` 任务物品状态、`0x52` 任务历史、`0x61` 切幕/通关、`0x89` 特殊事件、`0x03` 切幕加载、`0x9C/0x9D` 任务物品、`0x51/0x0E` 任务机关状态，及 `t0[7]`/`t1[1]` 关卡与 Boss 状态），配合合法 `C2S 0x40` 检查点，不修改 `d2oracle.c` 钩子格式。',
  )
  lines.push('')
  lines.push('### 10.1 Tier 1 — 录制级与帧级真 DLL 对拍率')
  lines.push('')
  lines.push('| 录制集 | 零分歧 / 总录制 | 录制零分歧率 | 分歧 | 阻塞 | 帧级完全一致 / 对比帧（F3+） | 帧级一致率 |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|')
  lines.push(
    `| 手动录制（\`recordings/\`，试点前基线） | ${fmtInt(tier1.manual.zeroDivergenceCount)} / ${fmtInt(tier1.manual.totalRecordings)} | ${fmtPct(tier1.manual.recordingZeroDivergencePct)} | ${fmtInt(tier1.manual.divergedCount)} | ${fmtInt(tier1.manual.blockedCount)} | ${fmtInt(tier1.manual.matchingFrames)} / ${fmtInt(tier1.manual.framesCompared)} | ${fmtPct(tier1.manual.frameMatchPct)} |`,
  )
  lines.push(
    `| 机器人录制（\`bot-recordings/\`） | ${fmtInt(tier1.bot.zeroDivergenceCount)} / ${fmtInt(tier1.bot.totalRecordings)} | ${fmtPct(tier1.bot.recordingZeroDivergencePct)} | ${fmtInt(tier1.bot.divergedCount)} | ${fmtInt(tier1.bot.blockedCount)} | ${fmtInt(tier1.bot.matchingFrames)} / ${fmtInt(tier1.bot.framesCompared)} | ${fmtPct(tier1.bot.frameMatchPct)} |`,
  )
  lines.push(
    `| **合计（Manual + Bot）** | **${fmtInt(tier1.combined.zeroDivergenceCount)} / ${fmtInt(tier1.combined.totalRecordings)}** | **${fmtPct(tier1.combined.recordingZeroDivergencePct)}** | ${fmtInt(tier1.combined.divergedCount)} | ${fmtInt(tier1.combined.blockedCount)} | **${fmtInt(tier1.combined.matchingFrames)} / ${fmtInt(tier1.combined.framesCompared)}** | **${fmtPct(tier1.combined.frameMatchPct)}** |`,
  )
  lines.push('')
  lines.push(
    `**已加载普通难度目录执行进度（` +
      `${fmtInt(tier1.botCatalog.zeroDivergenceCells)} / ${fmtInt(tier1.botCatalog.totalCells)} = ${tier1.botCatalog.catalogZeroDivergencePct.toFixed(2)}%` +
      `，已加载范围：${tier1.botCatalog.loadedScopes.map((s) => (s === 'cow' ? 'Cow' : `Act ${String(s)}`)).join(', ')}）**：零分歧 ${fmtInt(tier1.botCatalog.zeroDivergenceCells)}、分歧 ${fmtInt(tier1.botCatalog.divergedCells)}、阻塞 ${fmtInt(tier1.botCatalog.blockedCells)}、未运行 ${fmtInt(tier1.botCatalog.unrunCells)}；其中已登记例外（exception，不计入覆盖）${fmtInt(tier1.botCatalog.exceptedCells)}。`,
  )
  lines.push('')
  lines.push('| 分组 | 目录单元数 | 零分歧 | 分歧 | 阻塞 | 未运行 | 其中已登记例外 |')
  lines.push('|---|---:|---:|---:|---:|---:|---:|')
  for (const g of tier1.botCatalog.byGroup) {
    lines.push(
      `| ${g.group} | ${fmtInt(g.totalCells)} | ${fmtInt(g.zeroDivergenceCells)} | ${fmtInt(g.divergedCells)} | ${fmtInt(g.blockedCells)} | ${fmtInt(g.unrunCells)} | ${fmtInt(g.exceptedCells)} |`,
    )
  }
  lines.push('')
  lines.push(
    `**已登记例外（documented exceptions）：${fmtInt(tier1.documentedExceptions.length)}**。例外单元属于分歧或阻塞，**不计入任何覆盖率**，也不同于未说明的普通分歧；每条必须同时具备 \`exceptionReason\`、磁盘上存在的 \`kb/\` 反汇编证明（\`exceptionKbProof\`）与 Gitea issue。`,
  )
  if (tier1.documentedExceptions.length > 0) {
    lines.push('')
    lines.push('| 例外录制 | 来源 | 分组 | 状态 | Gitea issue | `kb/` 证明 | 原因 |')
    lines.push('|---|---|---|---|---:|---|---|')
    for (const ex of tier1.documentedExceptions) {
      lines.push(
        `| \`${ex.name}\` | ${ex.source} | ${ex.group ?? '—'} | EXCEPTION（${ex.outcome}） | #${String(ex.issue)} | \`${ex.exceptionKbProof}\` | ${ex.exceptionReason.replace(/\|/g, '\\|')} |`,
      )
    }
  }
  lines.push('')
  lines.push('### 10.2 Tier 2 — 四维内容覆盖率（仅计入零分歧真 DLL Trace F3+ 证据）')
  lines.push('')
  lines.push(
    '> 严格校验门禁：仅当 `outcome !== "blocked" && dllFirstDivergence === null && dllFirstStateDivergence === null` 时才计入已验证覆盖率；绝不以录制文件名或目录预期字段推断覆盖。',
  )
  lines.push('')
  lines.push(
    `| 维度 | 2026-11-05 历史档案（K0/P5） | 手动录制（${fmtInt(tier1.manual.totalRecordings)} 份，试点前基线） | 机器人录制（Bot） | **当前合并（Manual ∪ Bot）** | 分母与口径 |`,
  )
  lines.push('|---|---|---|---|---|---|')
  lines.push(
    `| 关卡 — 第一幕普通（` +
      '`L1..L38`' +
      `） | 2 / 39（含 L39 口径） | ${fmtRatio(m.levels.act1NormalCoveredCount, m.levels.act1NormalDenominator, m.levels.act1NormalPct)} | ${fmtRatio(b.levels.act1NormalCoveredCount, b.levels.act1NormalDenominator, b.levels.act1NormalPct)} | **${fmtRatio(c.levels.act1NormalCoveredCount, c.levels.act1NormalDenominator, c.levels.act1NormalPct)}** | 38（\`t0[7]\`，排除 L39 奶牛关） |`,
  )
  lines.push(
    `| 关卡 — 全局普通可玩（\`L1..L132\`） | 2 / 132 (1.52%) | ${fmtRatio(m.levels.globalNormalPlayableCoveredCount, m.levels.globalNormalPlayableDenominator, m.levels.globalNormalPlayablePct)} | ${fmtRatio(b.levels.globalNormalPlayableCoveredCount, b.levels.globalNormalPlayableDenominator, b.levels.globalNormalPlayablePct)} | **${fmtRatio(c.levels.globalNormalPlayableCoveredCount, c.levels.globalNormalPlayableDenominator, c.levels.globalNormalPlayablePct)}** | 132（全五幕 + L39；排除地狱专属 L133..L136） |`,
  )
  lines.push(
    `| 关卡 — 全局（\`1..136\`） | 2 / 136 (1.47%) | ${fmtRatio(m.levels.globalCoveredCount, m.levels.globalDenominator, m.levels.globalPct)} | ${fmtRatio(b.levels.globalCoveredCount, b.levels.globalDenominator, b.levels.globalPct)} | **${fmtRatio(c.levels.globalCoveredCount, c.levels.globalDenominator, c.levels.globalPct)}** | 136（全五幕 \`Levels.txt\`） |`,
  )
  lines.push(
    `| 怪物类 — 第一幕 \`Levels.txt\`（非 NPC） | 3 / 57（旧口径含奶牛） | ${fmtRatio(m.monsters.act1LevelsTxtCoveredCount, m.monsters.act1LevelsTxtDenominator, m.monsters.act1LevelsTxtPct)} | ${fmtRatio(b.monsters.act1LevelsTxtCoveredCount, b.monsters.act1LevelsTxtDenominator, b.monsters.act1LevelsTxtPct)} | **${fmtRatio(c.monsters.act1LevelsTxtCoveredCount, c.monsters.act1LevelsTxtDenominator, c.monsters.act1LevelsTxtPct)}** | 56（\`t1[1]\` 排除 \`npc=1\`） |`,
  )
  lines.push(
    `| 怪物类 — 第一幕预设 Boss（非 NPC） | 0 / 5 (0.00%) | ${fmtRatio(m.monsters.act1PresetBossCoveredCount, m.monsters.act1PresetBossDenominator, m.monsters.act1PresetBossPct)} | ${fmtRatio(b.monsters.act1PresetBossCoveredCount, b.monsters.act1PresetBossDenominator, b.monsters.act1PresetBossPct)} | **${fmtRatio(c.monsters.act1PresetBossCoveredCount, c.monsters.act1PresetBossDenominator, c.monsters.act1PresetBossPct)}** | 5（血鸟/铁匠/格里斯沃德/骨灰/安达利尔） |`,
  )
  lines.push(
    `| 怪物类 — 全局普通 \`Levels.txt\` 并集（非 NPC） | 3 / 244 (1.23%) | ${fmtRatio(m.monsters.globalNormalLevelsTxtCoveredCount, m.monsters.globalNormalLevelsTxtDenominator, m.monsters.globalNormalLevelsTxtPct)} | ${fmtRatio(b.monsters.globalNormalLevelsTxtCoveredCount, b.monsters.globalNormalLevelsTxtDenominator, b.monsters.globalNormalLevelsTxtPct)} | **${fmtRatio(c.monsters.globalNormalLevelsTxtCoveredCount, c.monsters.globalNormalLevelsTxtDenominator, c.monsters.globalNormalLevelsTxtPct)}** | 244（\`L1..L132\` \`mon ∪ umon\` 非 NPC） |`,
  )
  lines.push(
    `| 怪物类 — 分幕预设/脚本 Boss 槽位 | 0 / 23 (0.00%) | ${fmtRatio(m.monsters.globalPresetBossSlotsCoveredCount, m.monsters.globalPresetBossSlotsDenominator, m.monsters.globalPresetBossSlotsPct)} | ${fmtRatio(b.monsters.globalPresetBossSlotsCoveredCount, b.monsters.globalPresetBossSlotsDenominator, b.monsters.globalPresetBossSlotsPct)} | **${fmtRatio(c.monsters.globalPresetBossSlotsCoveredCount, c.monsters.globalPresetBossSlotsDenominator, c.monsters.globalPresetBossSlotsPct)}** | 23（Act 1:5 / Act 2:4 / Act 3:4 / Act 4:3 / Act 5:7） |`,
  )
  lines.push(
    `| 怪物类 — 全局有效非 NPC（不含废弃） | 14 / 703（旧口径含 6 NPC） | ${fmtRatio(m.monsters.globalReachableNonNpcCoveredCount, m.monsters.globalReachableNonNpcDenominator, m.monsters.globalReachableNonNpcPct)} | ${fmtRatio(b.monsters.globalReachableNonNpcCoveredCount, b.monsters.globalReachableNonNpcDenominator, b.monsters.globalReachableNonNpcPct)} | **${fmtRatio(c.monsters.globalReachableNonNpcCoveredCount, c.monsters.globalReachableNonNpcDenominator, c.monsters.globalReachableNonNpcPct)}** | ${fmtInt(c.monsters.globalReachableNonNpcDenominator)}（\`MonStats.txt\` ${fmtInt(c.monsters.globalEnabledNonNpcDenominator)} 启用非 NPC − ${fmtInt(c.monsters.deprecatedNonNpcCount)} 废弃/仅客户端/不可达；排除类见下表另列，不计入百分比；${missingMonMd.tableCellNote}） |`,
  )
  lines.push(
    `| 怪物类 — Act 5 NM/Hell Guest Monsters（\`K9-A5NMH\`） | — | ${fmtRatio(m.act5Guests.requiredCoveredCount, m.act5Guests.requiredDenominator, m.act5Guests.requiredPct)} | ${fmtRatio(b.act5Guests.requiredCoveredCount, b.act5Guests.requiredDenominator, b.act5Guests.requiredPct)} | **${fmtRatio(c.act5Guests.requiredCoveredCount, c.act5Guests.requiredDenominator, c.act5Guests.requiredPct)}** | 150（\`L110..L131\` \`nmon\` ${String(c.act5Guests.nmonCoveredCount)}/${String(c.act5Guests.nmonDenominator)} 含 \`L110 [575,580,605]\` ${String(c.act5Guests.l110UnlockedCoveredCount)}/${String(c.act5Guests.l110UnlockedDenominator)} & \`617:cr_lancer8\`、排除 \`540..542\` + 7 客座随从 ${String(c.act5Guests.guestMinionCoveredCount)}/${String(c.act5Guests.guestMinionDenominator)}；20 关 ${String(c.act5Guests.activeLevelCoveredCount)}/${String(c.act5Guests.activeLevelDenominator)}；仅计 \`d∈{1,2}\` 零分歧 F3+） |`,
  )
  const mpw = m.pandemoniumWorldEvent
  const bpw = b.pandemoniumWorldEvent
  const cpw = c.pandemoniumWorldEvent
  lines.push(
    `| 地狱红门 & 地表暗黑（\`K9-UBERS\`，\`#2106\`） | — | ${fmtRatio(mpw.classCoveredCount, mpw.classDenominator, mpw.classPct)} | ${fmtRatio(bpw.classCoveredCount, bpw.classDenominator, bpw.classPct)} | **${fmtRatio(cpw.classCoveredCount, cpw.classDenominator, cpw.classPct)}** | 31 类（\`{333, 704..733}\` 含 \`723:cr_lancer8\`；关卡 \`L133..L136\` ${String(cpw.levelCoveredCount)}/${String(cpw.levelDenominator)}；7 Boss 实杀 ${String(cpw.bossKilledCount)}/${String(cpw.bossDenominator)}；11 召唤物 ${String(cpw.summonClassCoveredCount)}/${String(cpw.summonClassDenominator)}；\`MonAI[144..147]\` ${String(cpw.monAiCoveredCount)}/${String(cpw.monAiDenominator)}；仅计 \`d=2\` 零分歧 F3+） |`,
  )
  const monAiMissingCount = c.monsters.monAi.reachableMissingIds.length
  const monAiTableNote =
    monAiMissingCount === 0
      ? '活跃未覆盖 0；#2125 已清零'
      : `剩余 ${fmtInt(monAiMissingCount)} 见 #2125`
  const monAiBulletNote =
    monAiMissingCount === 0
      ? '活跃未覆盖 0；#2125 已清零'
      : `剩余未覆盖：${c.monsters.monAi.reachableMissingIds.map((id, i) => `\`${String(id)}:${c.monsters.monAi.reachableMissingNames[i] ?? ''}\``).join('、')}，追踪见 #2125`
  lines.push(
    `| 怪物 AI — \`MonAI.txt\`（\`MonStats.AI\`，不含废弃） | — | ${fmtRatio(m.monsters.monAi.reachableCoveredCount, m.monsters.monAi.reachableDenominator, m.monsters.monAi.reachablePct)} | ${fmtRatio(b.monsters.monAi.reachableCoveredCount, b.monsters.monAi.reachableDenominator, b.monsters.monAi.reachablePct)} | **${fmtRatio(c.monsters.monAi.reachableCoveredCount, c.monsters.monAi.reachableDenominator, c.monsters.monAi.reachablePct)}** | ${fmtInt(c.monsters.monAi.reachableDenominator)}（${fmtInt(c.monsters.monAi.usedDenominator)} 启用引用 − ${fmtInt(c.monsters.monAi.deprecatedCount)} 废弃/不可达，排除类另列不计入百分比；非 NPC ${fmtRatio(c.monsters.monAi.nonNpcReachableCoveredCount, c.monsters.monAi.nonNpcReachableDenominator, c.monsters.monAi.nonNpcReachablePct)}；资料片召唤/陷阱 AI ${fmtRatio(c.monsters.monAi.expansionCoveredCount, c.monsters.monAi.expansionDenominator, c.monsters.monAi.expansionPct)}；${monAiTableNote}） |`,
  )
  lines.push(
    `| 技能 — 经典 5 职业（\`0x3C\` 选用 / 实发施法） | 21 / 150 (14.00%) | ${fmtRatio(m.skills.selectedClassicCount, m.skills.classicDenominator, m.skills.selectedClassicPct)} / ${fmtRatio(m.skills.castClassicCount, m.skills.classicDenominator, m.skills.castClassicPct)} | ${fmtRatio(b.skills.selectedClassicCount, b.skills.classicDenominator, b.skills.selectedClassicPct)} / ${fmtRatio(b.skills.castClassicCount, b.skills.classicDenominator, b.skills.castClassicPct)} | **${fmtRatio(c.skills.selectedClassicCount, c.skills.classicDenominator, c.skills.selectedClassicPct)}** / **${fmtRatio(c.skills.castClassicCount, c.skills.classicDenominator, c.skills.castClassicPct)}** | 150（可选 ${fmtRatio(c.skills.selectedClassicCount, c.skills.classicSelectableDenominator, c.skills.selectedClassicSelectablePct)}；可施放主动 ${fmtRatio(c.skills.castClassicCount, c.skills.classicCastableDenominator, c.skills.castClassicCastablePct)}） |`,
  )
  lines.push(
    `| 技能 — LoD 7 职业（\`0x3C\` 选用 / 实发施法） | 21 / 210 (10.00%) | ${fmtRatio(m.skills.selectedLodCount, m.skills.lodDenominator, m.skills.selectedLodPct)} / ${fmtRatio(m.skills.castLodCount, m.skills.lodDenominator, m.skills.castLodPct)} | ${fmtRatio(b.skills.selectedLodCount, b.skills.lodDenominator, b.skills.selectedLodPct)} / ${fmtRatio(b.skills.castLodCount, b.skills.lodDenominator, b.skills.castLodPct)} | **${fmtRatio(c.skills.selectedLodCount, c.skills.lodDenominator, c.skills.selectedLodPct)}** / **${fmtRatio(c.skills.castLodCount, c.skills.lodDenominator, c.skills.castLodPct)}** | 210（可选 ${fmtRatio(c.skills.selectedLodCount, c.skills.lodSelectableDenominator, c.skills.selectedLodSelectablePct)}；可施放主动 ${fmtRatio(c.skills.castLodCount, c.skills.lodCastableDenominator, c.skills.castLodCastablePct)}；全表选用 ${fmtInt(c.skills.selectedAllCount)} / 施法 ${fmtInt(c.skills.castAllCount)}） |`,
  )
  lines.push(
    `| 任务 — 第一幕全任务链（含奖励/切幕） | 0 / 6 (0.00%) | ${fmtRatio(m.quests.verifiedFullQuestsCount, m.quests.act1QuestDenominator, m.quests.act1QuestPct)} | ${fmtRatio(b.quests.verifiedFullQuestsCount, b.quests.act1QuestDenominator, b.quests.act1QuestPct)} | **${fmtRatio(c.quests.verifiedFullQuestsCount, c.quests.act1QuestDenominator, c.quests.act1QuestPct)}** | 6（第一幕全里程碑通过） |`,
  )
  lines.push(
    `| 任务 — 全局五幕全任务链（\`A1..A5\`） | 0 / 27 (0.00%) | ${fmtRatio(m.quests.globalVerifiedFullQuestsCount, m.quests.globalQuestDenominator, m.quests.globalQuestPct)} | ${fmtRatio(b.quests.globalVerifiedFullQuestsCount, b.quests.globalQuestDenominator, b.quests.globalQuestPct)} | **${fmtRatio(c.quests.globalVerifiedFullQuestsCount, c.quests.globalQuestDenominator, c.quests.globalQuestPct)}** | 27（+ 奶牛传送门 ${c.quests.cowPortalVerified ? 'PASS' : 'PENDING'}） |`,
  )
  lines.push(
    `| 任务 — 全局关键里程碑（含奶牛传送门） | 0 / 84 (0.00%) | ${fmtRatio(m.quests.totalWithCowVerifiedMilestonesCount, m.quests.totalWithCowMilestoneDenominator, m.quests.totalWithCowMilestonePct)} | ${fmtRatio(b.quests.totalWithCowVerifiedMilestonesCount, b.quests.totalWithCowMilestoneDenominator, b.quests.totalWithCowMilestonePct)} | **${fmtRatio(c.quests.totalWithCowVerifiedMilestonesCount, c.quests.totalWithCowMilestoneDenominator, c.quests.totalWithCowMilestonePct)}** | 84（第一幕 19 + 2–5 幕 63 + 奶牛 2） |`,
  )
  const fmtHexOp = (op: number): string => `0x${op.toString(16).toUpperCase().padStart(2, '0')}`
  const s2cEffMissList =
    c.protocol.s2cEffectiveF3MissingOpcodes.length > 0
      ? c.protocol.s2cEffectiveF3MissingOpcodes.map(fmtHexOp).join(', ')
      : '无'
  lines.push(
    `| 协议 — 功能 C2S 封包（\`rc = 0\`，F3+，不含恒错桩） | 6 / 82 (7.32%) | ${fmtRatio(m.protocol.c2sEffectiveCoveredCount, m.protocol.c2sEffectiveDenominator, m.protocol.c2sEffectivePct)} | ${fmtRatio(b.protocol.c2sEffectiveCoveredCount, b.protocol.c2sEffectiveDenominator, b.protocol.c2sEffectivePct)} | **${fmtRatio(c.protocol.c2sEffectiveCoveredCount, c.protocol.c2sEffectiveDenominator, c.protocol.c2sEffectivePct)}** | ${fmtInt(c.protocol.c2sEffectiveDenominator)}（\`D2Game:0x6FD1A078\` 原始 ${fmtRatio(c.protocol.c2sFunctionalCoveredCount, c.protocol.c2sFunctionalDenominator, c.protocol.c2sFunctionalPct)} − ${String(c.protocol.c2sExcludedOpcodes.length)} 排除 \`0x22\`；单人有效 ${fmtRatio(c.protocol.c2sSinglePlayerEffectiveCoveredCount, c.protocol.c2sSinglePlayerEffectiveDenominator, c.protocol.c2sSinglePlayerEffectivePct)}，原始 ${fmtRatio(c.protocol.c2sSinglePlayerCoveredCount, c.protocol.c2sSinglePlayerDenominator, c.protocol.c2sSinglePlayerPct)}） |`,
  )
  lines.push(
    `| 协议 — 可观测 F3+ S2C 封包（\`s2cPre ∪ s2c ∪ s2cPost\`，单人有效） | — | ${fmtRatio(m.protocol.s2cSinglePlayerEffectiveF3CoveredCount, m.protocol.s2cSinglePlayerEffectiveF3Denominator, m.protocol.s2cSinglePlayerEffectiveF3Pct)} | ${fmtRatio(b.protocol.s2cSinglePlayerEffectiveF3CoveredCount, b.protocol.s2cSinglePlayerEffectiveF3Denominator, b.protocol.s2cSinglePlayerEffectiveF3Pct)} | **${fmtRatio(c.protocol.s2cSinglePlayerEffectiveF3CoveredCount, c.protocol.s2cSinglePlayerEffectiveF3Denominator, c.protocol.s2cSinglePlayerEffectiveF3Pct)}** | ${fmtInt(c.protocol.s2cSinglePlayerEffectiveF3Denominator)}（单人原始 ${fmtRatio(c.protocol.s2cSinglePlayerCoveredCount, c.protocol.s2cSinglePlayerDenominator, c.protocol.s2cSinglePlayerPct)} − ${String(c.protocol.s2cExcludedF3Opcodes.length)} 排除；**含多人有效 ${fmtRatio(c.protocol.s2cEffectiveF3CoveredCount, c.protocol.s2cEffectiveF3Denominator, c.protocol.s2cEffectiveF3Pct)}**，原始 ${fmtRatio(c.protocol.s2cReachableCoveredCount, c.protocol.s2cReachableDenominator, c.protocol.s2cReachablePct)}，\`kb/network/d2gs-s2c-reachable-opcodes-113c.md\`；未覆盖有效项：${s2cEffMissList}） |`,
  )
  lines.push('')
  lines.push('#### 分幕与全局普通难度覆盖汇总（Manual ∪ Bot，零分歧 F3+）')
  lines.push('')
  lines.push('| 幕次范围 | 关卡（Normal） | `Levels.txt` 怪物（非 NPC） | 预设/脚本 Boss | 全任务链 | 里程碑 |')
  lines.push('|---|---:|---:|---:|---:|---:|')
  for (const scope of ALL_ACT_SCOPES) {
    const lv = c.levels.byAct[scope]
    const mo = c.monsters.byAct[scope]
    const qu = c.quests.byAct[scope]
    const bossCell =
      mo.presetBossDenominator > 0
        ? fmtRatio(mo.presetBossCoveredCount, mo.presetBossDenominator, mo.presetBossPct)
        : '—'
    const questCell =
      scope === 'cow'
        ? `${qu.verifiedFullQuestsCount > 0 ? 'PASS' : 'PENDING'} (Portal)`
        : fmtRatio(qu.verifiedFullQuestsCount, qu.questDenominator, qu.questPct)
    lines.push(
      `| ${actScopeDisplayLabel(scope)} | ${fmtRatio(lv.coveredCount, lv.denominator, lv.pct)} | ${fmtRatio(mo.levelsTxtCoveredCount, mo.levelsTxtDenominator, mo.levelsTxtPct)} | ${bossCell} | ${questCell} | ${fmtRatio(qu.verifiedMilestonesCount, qu.milestoneDenominator, qu.milestonePct)} |`,
    )
  }
  lines.push(
    `| **全局普通合计（\`L1..L132\` / \`136\`）** | **${fmtRatio(c.levels.globalNormalPlayableCoveredCount, c.levels.globalNormalPlayableDenominator, c.levels.globalNormalPlayablePct)}** | **${fmtRatio(c.monsters.globalNormalLevelsTxtCoveredCount, c.monsters.globalNormalLevelsTxtDenominator, c.monsters.globalNormalLevelsTxtPct)}** | **${fmtRatio(c.monsters.globalPresetBossSlotsCoveredCount, c.monsters.globalPresetBossSlotsDenominator, c.monsters.globalPresetBossSlotsPct)}** | **${fmtRatio(c.quests.globalVerifiedFullQuestsCount, c.quests.globalQuestDenominator, c.quests.globalQuestPct)}** | **${fmtRatio(c.quests.totalWithCowVerifiedMilestonesCount, c.quests.totalWithCowMilestoneDenominator, c.quests.totalWithCowMilestonePct)}** |`,
  )
  lines.push('')
  lines.push('#### 难度与 `/players` 覆盖矩阵（Manual ∪ Bot，零分歧 F3+）')
  lines.push('')
  lines.push('| 难度 | 零分歧录制数 | F3+ 帧数 | 观测关卡数 | 观测非 NPC 怪物类 | 已覆盖 `playersX` |')
  lines.push('|---|---:|---:|---:|---:|---|')
  for (const row of c.difficultyPlayers.byDifficulty) {
    const pxCell =
      row.exercisedPlayersX.length > 0
        ? row.exercisedPlayersX.map((n) => `\`${String(n)}\``).join(', ')
        : '—'
    lines.push(
      `| ${row.label} | ${fmtInt(row.recordingCount)} | ${fmtInt(row.framesScanned)} | ${fmtInt(row.observedLevelCount)} | ${fmtInt(row.observedNonNpcMonsterCount)} | ${pxCell} |`,
    )
  }
  const allPxCell =
    c.difficultyPlayers.exercisedPlayersX.length > 0
      ? c.difficultyPlayers.exercisedPlayersX
          .map(
            (n) =>
              `\`/players ${String(n)}\` (${fmtInt(c.difficultyPlayers.recordingsByPlayersX[n] ?? 0)})`,
          )
          .join('、')
      : '—'
  lines.push(
    `| **合计（跨难度）** | **${fmtInt(c.verifiedRecordingCount)}** | **${fmtInt(c.difficultyPlayers.byDifficulty.reduce((s, r) => s + r.framesScanned, 0))}** | **${fmtInt(c.levels.globalCoveredCount)}** | **${fmtInt(c.monsters.globalEnabledNonNpcCoveredCount)}** | ${allPxCell} |`,
  )
  lines.push('')
  lines.push('#### 按难度深度覆盖审计（关卡 / 职业 / 多人 / 长局，Manual ∪ Bot，零分歧 F3+）')
  lines.push('')
  lines.push(
    '| 难度 | 普通可玩关卡（`L1..L132`） | 职业录制数（`Ama/Sor/Nec/Pal/Bar/Dru/Ass`，F3+ `t0[1]`） | `>= 2` 职业数 | 多人录制数（权威 Trace） | 单局最大 F3+ 帧数 | 长局录制数（`>= 45,000f`） |',
  )
  lines.push('|---|---:|---|---:|---:|---:|---:|')
  for (const row of c.difficultyPlayers.byDifficulty) {
    const normalPct = roundPct(
      row.observedNormalPlayableLevelCount,
      GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C,
    )
    const clsCell = `\`${ALL_PLAYER_CHAR_CLASS_IDS_113C.map((cls) => String(row.charClassRecordingCounts[cls])).join(' / ')}\``
    lines.push(
      `| ${row.label} | ${fmtRatio(row.observedNormalPlayableLevelCount, GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C, normalPct)} | ${clsCell} | ${String(row.charClassesWithMin2Count)} / 7 | ${fmtInt(row.multiClientRecordingCount)} | ${fmtInt(row.maxRecordingFramesScanned)} | ${fmtInt(row.longRecordingCount)} |`,
    )
  }
  const primaryClsSummary = c.difficultyPlayers.byDifficulty
    .map(
      (row) =>
        `${row.label} \`${ALL_PLAYER_CHAR_CLASS_IDS_113C.map((cls) => String(row.primaryCharClassRecordingCounts[cls])).join(' / ')}\` (${String(row.primaryCharClassesWithMin2Count)}/7)`,
    )
    .join('、')
  lines.push('')
  lines.push(
    `- **主客户端职业录制数（\`Ama/Sor/Nec/Pal/Bar/Dru/Ass\`，F3+ \`t0[uid=1]\`）**：${primaryClsSummary}。`,
  )
  const deferredFloors = options?.deferredFloors ?? DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C
  if (deferredFloors.length > 0) {
    lines.push('')
    lines.push(
      `> **按难度门禁延后项（受未修复 \`src/server/\` 分歧阻塞，共 ${fmtInt(deferredFloors.length)} 项）**：`,
    )
    for (const df of deferredFloors) {
      lines.push(
        `> - **${DIFFICULTY_LABELS_113C[df.difficulty]} / \`${df.dimension}\`**：目标 ${df.target}，当前零分歧基线 ${df.achievedBaseline}（阻塞追踪 #${String(df.issue)} — ${df.reason}）`,
      )
    }
  }
  lines.push('')
  lines.push(
    `- **已验证关卡 ID（第一幕普通）**：${c.levels.act1NormalCoveredIds.length > 0 ? c.levels.act1NormalCoveredIds.map((id) => `L${String(id)}`).join(', ') : '无'}（尚缺 ${String(c.levels.act1NormalMissingIds.length)} 关）。`,
  )
  lines.push(
    `- **已排除城镇 NPC 观测审计**：F3+ trace 共观测到 ${String(c.monsters.excludedNpcIdsObserved.length)} 类 \`npc=1\` 城镇 NPC（${c.monsters.excludedNpcIdsObserved.length > 0 ? c.monsters.excludedNpcIdsObserved.map((id) => String(id)).join(', ') : '无'}），已全部从怪物覆盖率排除。`,
  )
  lines.push(
    `- **已验证技能分职业统计（选用 / 施法）**：ama ${String(c.skills.selectedByClass.ama ?? 0)}/${String(c.skills.castByClass.ama ?? 0)}、sor ${String(c.skills.selectedByClass.sor ?? 0)}/${String(c.skills.castByClass.sor ?? 0)}、nec ${String(c.skills.selectedByClass.nec ?? 0)}/${String(c.skills.castByClass.nec ?? 0)}、pal ${String(c.skills.selectedByClass.pal ?? 0)}/${String(c.skills.castByClass.pal ?? 0)}（含被动光环）、bar ${String(c.skills.selectedByClass.bar ?? 0)}/${String(c.skills.castByClass.bar ?? 0)}、dru ${String(c.skills.selectedByClass.dru ?? 0)}/${String(c.skills.castByClass.dru ?? 0)}、ass ${String(c.skills.selectedByClass.ass ?? 0)}/${String(c.skills.castByClass.ass ?? 0)}、generic ${String(c.skills.selectedByClass.generic ?? 0)}/${String(c.skills.castByClass.generic ?? 0)}（未归属施法封包：${String(c.skills.unattributedCastPackets)}）。`,
  )
  lines.push(
    `- **资料片召唤/陷阱与 \`MonAI\` 覆盖**：已验证有效 \`MonAI\` ${fmtRatio(c.monsters.monAi.reachableCoveredCount, c.monsters.monAi.reachableDenominator, c.monsters.monAi.reachablePct)}（非 NPC ${fmtRatio(c.monsters.monAi.nonNpcReachableCoveredCount, c.monsters.monAi.nonNpcReachableDenominator, c.monsters.monAi.nonNpcReachablePct)}；全表 ${String(c.monsters.monAi.totalMonAiRows)} 行 = ${String(c.monsters.monAi.reachableDenominator)} 有效 + ${String(c.monsters.monAi.deprecatedCount)} 废弃/不可达另列 + ${String(c.monsters.monAi.unreferencedIds.length)} 未被启用怪物引用；${monAiBulletNote}）；资料片可达召唤/陷阱类 ${fmtRatio(c.monsters.monAi.expansionSummonClassesCoveredCount, c.monsters.monAi.expansionSummonClassesDenominator, c.monsters.monAi.expansionSummonClassesPct)}、资料片可达 \`MonAI\` ${fmtRatio(c.monsters.monAi.expansionCoveredCount, c.monsters.monAi.expansionDenominator, c.monsters.monAi.expansionPct)}（${c.monsters.monAi.expansionCoveredNames.length > 0 ? c.monsters.monAi.expansionCoveredNames.join(', ') : '无'}）。`,
  )
  lines.push('')
  lines.push('#### 已排除废弃 / 不可达类审计（另列，不计入总百分比）')
  lines.push('')
  lines.push(
    '> 全部排除项均经 1.13c MPQ 全表、全量 `2,077` 份 DS1 解码（`LvlPrest` + `LvlSub`）与原生 DLL 反汇编逐行证实：`D1..G`（93 类）为 0 MPQ 引用 / 0 DS1 摆放 / 0 `D2Game.dll` 直接常量刷怪；`C`（14 类小动物，`#2124`）的 `Levels.bin cmon1..4` 仅由 `D2Client:0x6FAC8370` 读取（`D2Game.dll` 全部 16 处 `#10014` 零访问），且 `D2Game:0x6FC66FC0` 拒绝 `MonStats2 bit 0x0D`（拦下 `149:chicken` 全部 22 处 DS1 摆放）；`H`（4 类动态派生变体，`#2122`）均无 `Levels.txt` / DS1 摆放——`566:baaltentacle5` 受 `D2Common.#10751` arg6 `nDiff∈{0,1,2}` 封顶于 `565`，`467:suicideminion7` 唯一变形点 `0x6FC2D850` 需 `459:minion7`（仅 `L129` `MonLvl1Ex=40`）与鞭挞者共存且被 `0x6FC38079`（`align==2` 禁放 Skill #295）与 `D2Common.#10666` (`0x6FDD4D30`) 封堵跨阵营/复活，`551:painworm1`（仅由 `Skills[300].summon` / `0x6FC42B34 push 0x227` 作为基类传入 `D2Common.#10581`）与 `553:painworm3` 因 `#10581` 无视难度按 `Levels.bin[+0x16]=MonLvl1Ex+1` 查表（136 关中无 `35`，Defiler 关卡 `L123/124/128/130` 恒产 `552/554/555`，且 `#11085`、`0x6FC2C15A` 与死亡态 `0x68 corpse_nodraw` 封堵跨关）永不生成；`I`（1 类 `574:worldstoneeffect`，`#2123`）唯一 DS1 摆放 `wstone01.ds1 (137,135)` 写死 `dwFlags=1`，经 `D2Common:0x6FD5B9FF -> 0x6FD59F00` 透传且零清位，被 `D2Game:0x6FD0147C/0x6FD0153C` 恒跳过。每组均对应独立 `kb/monsters/` 证明文档（见下表）。门禁采用 fail-closed：若任意排除 ID 在真实 DLL trace 中出现，`--check` 立即失败。',
  )
  lines.push('')
  lines.push('| 维度 / 分组 | 数量 | 实测观测 | ID 清单 | 证据文档 |')
  lines.push('|---|---:|---:|---|---|')
  for (const grp of DEPRECATED_NON_NPC_MONSTER_GROUPS_113C) {
    const grpSet = new Set<number>(grp.ids)
    const obs = c.monsters.deprecatedNonNpcObservedIds.filter((id) => grpSet.has(id)).length
    lines.push(
      `| 非 NPC 怪物 — ${grp.label} | ${String(grp.ids.length)} | ${String(obs)} | \`${grp.ids.join(', ')}\` | \`${grp.proof}\` |`,
    )
  }
  lines.push(
    `| **非 NPC 怪物排除合计** | **${String(c.monsters.deprecatedNonNpcCount)}** | **${String(c.monsters.deprecatedNonNpcObservedIds.length)}** | 原始 ${fmtInt(c.monsters.globalEnabledNonNpcDenominator)} 启用非 NPC − ${String(c.monsters.deprecatedNonNpcCount)} 排除 = **${fmtInt(c.monsters.globalReachableNonNpcDenominator)} 有效分母**（${missingMonMd.auditTotalNote}） | 见各分组 \`kb/monsters/\` 证明文档 |`,
  )
  lines.push(
    `| 废弃 / 不可达 NPC 行（\`npc=1\`） | ${String(c.monsters.deprecatedNpcIds.length)} | ${String(c.monsters.deprecatedNpcObservedIds.length)} | \`${c.monsters.deprecatedNpcIds.join(', ')}\`（\`185, 272, 377, 378\` 为 0 DS1，其中 \`272\` 对应 \`MonAI 62\`；\`270:rogue2\` / \`MonAI 60\` 已证由 Act 1 环境刷怪链 \`0x6FC4CBE0→0x6FC67820→0x6FC67660\` 可达并由 \`k9-t2-rogue2-monai60-l32\` 实测覆盖；\`537..539\` 仅 \`MtnTop.ds1\` 3 处摆放，被 \`D2Common:0x6FD5B947\` 解析期无条件重映射为 \`UNIT_OBJECT 476..474\`，对应 \`MonAI 132\`） | \`kb/monsters/d2game-deprecated-unreachable-monsters-113c.md\`, \`kb/monsters/d2game-unreachable-presets-537-539-574-113c.md\` |`,
  )
  const depAiList = c.monsters.monAi.deprecatedIds
    .map((id, i) => `\`${String(id)}:${c.monsters.monAi.deprecatedNames[i] ?? ''}\``)
    .join(', ')
  const unrefAiList = c.monsters.monAi.unreferencedIds
    .map((id, i) => `\`${String(id)}:${c.monsters.monAi.unreferencedNames[i] ?? ''}\``)
    .join(', ')
  const npcOnlyAfterExcl = c.monsters.monAi.nonNpcNpcOnlyAfterExclusionIds
    .map((id) => `\`${String(id)}:${MONAI_NAME_BY_INDEX.get(id) ?? String(id)}\``)
    .join(', ')
  lines.push(
    `| **废弃 / 不可达 \`MonAI\`（启用怪物全已排除）** | **${String(c.monsters.monAi.deprecatedCount)}** | **${String(c.monsters.monAi.deprecatedObservedIds.length)}** | ${depAiList}（非 NPC 另移出仅剩城镇 NPC 引用的 ${npcOnlyAfterExcl}，有效分母 ${String(c.monsters.monAi.reachableDenominator)} / 非 NPC ${String(c.monsters.monAi.nonNpcReachableDenominator)}；另 ${String(c.monsters.monAi.unreferencedIds.length)} 行未被启用怪物引用：${unrefAiList}） | \`kb/monsters/d2game-deprecated-unreachable-monsters-113c.md\`, \`kb/monsters/d2game-unreachable-presets-537-539-574-113c.md\` |`,
  )
  lines.push('')
  lines.push(
    `- **未覆盖有效非 NPC 怪物（${missingMonMd.bulletHeader}）**：${c.monsters.globalReachableNonNpcMissingIds.length > 0 ? c.monsters.globalReachableNonNpcMissingIds.map((id) => String(id)).join(', ') : '无'}；Tier 3 单人可达未覆盖函数（\`${fmtInt(spReachableCount)}\`）追踪见 #2126。`,
  )
  lines.push(
    `- **任务 S2C 封包观测计数（零分歧 F3+）**：\`0x28\`=${fmtInt(c.quests.s2cPacketCounts.pkt28QuestInfo)}、\`0x29\`=${fmtInt(c.quests.s2cPacketCounts.pkt29GameQuestLog)}、\`0x5D\`=${fmtInt(c.quests.s2cPacketCounts.pkt5DQuestStatus)}、\`0x50\`=${fmtInt(c.quests.s2cPacketCounts.pkt50QuestItemState)}、\`0x52\`=${fmtInt(c.quests.s2cPacketCounts.pkt52QuestHistory)}、\`0x61\`=${fmtInt(c.quests.s2cPacketCounts.pkt61CanGoToAct)}、\`0x89\`=${fmtInt(c.quests.s2cPacketCounts.pkt89SpecialQuestEvent)}、\`0x03\`=${fmtInt(c.quests.s2cPacketCounts.pkt03LoadAct)}。`,
  )
  lines.push(
    `- **协议封包覆盖明细（零分歧 F3+）**：功能 C2S 有效 **${fmtRatio(c.protocol.c2sEffectiveCoveredCount, c.protocol.c2sEffectiveDenominator, c.protocol.c2sEffectivePct)}**（单人有效 ${fmtRatio(c.protocol.c2sSinglePlayerEffectiveCoveredCount, c.protocol.c2sSinglePlayerEffectiveDenominator, c.protocol.c2sSinglePlayerEffectivePct)}；原始 ${fmtRatio(c.protocol.c2sFunctionalCoveredCount, c.protocol.c2sFunctionalDenominator, c.protocol.c2sFunctionalPct)}，排除恒错桩 ${c.protocol.c2sExcludedOpcodes.map(fmtHexOp).join(', ')}，活跃未覆盖：${c.protocol.c2sEffectiveMissingOpcodes.length > 0 ? c.protocol.c2sEffectiveMissingOpcodes.map(fmtHexOp).join(', ') : '无'}）；可观测 F3+ S2C（含 \`#2098\` \`s2cPre\`/\`s2cPost\` 帧外封包，\`0x6A\` 已实测覆盖）单人有效 **${fmtRatio(c.protocol.s2cSinglePlayerEffectiveF3CoveredCount, c.protocol.s2cSinglePlayerEffectiveF3Denominator, c.protocol.s2cSinglePlayerEffectiveF3Pct)}**（原始 ${fmtRatio(c.protocol.s2cSinglePlayerCoveredCount, c.protocol.s2cSinglePlayerDenominator, c.protocol.s2cSinglePlayerPct)}，单人活跃未覆盖：${c.protocol.s2cSinglePlayerEffectiveF3MissingOpcodes.length > 0 ? c.protocol.s2cSinglePlayerEffectiveF3MissingOpcodes.map(fmtHexOp).join(', ') : '无'}）、含多人有效 **${fmtRatio(c.protocol.s2cEffectiveF3CoveredCount, c.protocol.s2cEffectiveF3Denominator, c.protocol.s2cEffectiveF3Pct)}**（原始 ${fmtRatio(c.protocol.s2cReachableCoveredCount, c.protocol.s2cReachableDenominator, c.protocol.s2cReachablePct)}，排除 ${c.protocol.s2cExcludedF3Opcodes.map(fmtHexOp).join(', ')}，剩余仅多人专属：${s2cEffMissList}）。`,
  )
  lines.push('')
  lines.push('#### 已排除 / 分类协议操作码审计（另列，不计入有效百分比）')
  lines.push('')
  lines.push(
    '> 原始分母（C2S `82` / SP `80`、S2C `122` / SP `114`）保持不变；有效分子严格按 `observed ∩ (BASE \\ EXCLUDED)` 计算（永不虚高 >100%）。`S2C 0x6A`（`NPCAction`）已通过 `D2Common.#11129` + Phase-1 弓箭格挡 + Phase-2 野蛮人嘲讽在 `k9-t2-s2c-0x6a-block-target` 零分歧实测命中，不属排除项。`MULTIPLAYER_ONLY_S2C_OPCODES_113C` 全部 8 项（含 `0x10` 与 `0x5C`）均保持在单人范围外并计入含多人有效分母 `118` 内。门禁采用 fail-closed：若 `C2S 0x22`（`rc=0`）或 `S2C 0x16`（`strictly_unreachable`/`special_config`）在默认配置 F3+ 真实 DLL trace 中出现，`--check` 立即失败。',
  )
  lines.push('')
  lines.push('| 方向 / 分组 | 类别 | 数量 | 默认 F3+ 实测 | 操作码 | 证据文档 / 探针 |')
  lines.push('|---|---|---:|---:|---|---|')
  for (const grp of EXCLUDED_C2S_OPCODE_GROUPS_113C) {
    const grpSet = new Set<number>(grp.opcodes)
    const obs = c.protocol.c2sExcludedObservedOpcodes.filter((op) => grpSet.has(op)).length
    const proofCell = grp.probeFixture
      ? `\`${grp.proof}\`（探针：\`${grp.probeFixture}\`）`
      : `\`${grp.proof}\``
    lines.push(
      `| C2S — ${grp.label} | \`${grp.category}\` | ${String(grp.opcodes.length)} | ${String(obs)} | \`${grp.opcodes.map(fmtHexOp).join(', ')}\` | ${proofCell} |`,
    )
  }
  for (const grp of EXCLUDED_S2C_F3_OPCODE_GROUPS_113C) {
    const grpSet = new Set<number>(grp.opcodes)
    const obs = c.protocol.s2cExcludedF3ObservedOpcodes.filter((op) => grpSet.has(op)).length
    const proofCell = grp.probeFixture
      ? `\`${grp.proof}\`（探针：\`${grp.probeFixture}\`）`
      : `\`${grp.proof}\``
    lines.push(
      `| S2C — ${grp.label} | \`${grp.category}\` | ${String(grp.opcodes.length)} | ${String(obs)} | \`${grp.opcodes.map(fmtHexOp).join(', ')}\` | ${proofCell} |`,
    )
  }
  const mpOnlyS2cMissing = MULTIPLAYER_ONLY_S2C_OPCODES_113C.filter(
    (op) => !c.protocol.s2cReachableCoveredOpcodes.includes(op),
  )
  lines.push(
    `| S2C — 多人专属未覆盖（不在单人分母 \`110\`，保留于含多人 \`118\`） | \`mp_only_open\` | ${String(mpOnlyS2cMissing.length)} | 0 | \`${mpOnlyS2cMissing.length > 0 ? mpOnlyS2cMissing.map(fmtHexOp).join(', ') : '无'}\` | \`kb/network/d2gs-s2c-reachable-opcodes-113c.md\`（\`MULTIPLAYER_ONLY_S2C_OPCODES_113C\`，共 ${String(MULTIPLAYER_ONLY_S2C_OPCODES_113C.length)} 项） |`,
  )
  lines.push(
    `| **协议排除合计** | — | **${String(c.protocol.c2sExcludedOpcodes.length + c.protocol.s2cExcludedF3Opcodes.length)}** | **${String(c.protocol.c2sExcludedObservedOpcodes.length + c.protocol.s2cExcludedF3ObservedOpcodes.length)}** | C2S: ${fmtInt(c.protocol.c2sFunctionalDenominator)} − ${String(c.protocol.c2sExcludedOpcodes.length)} = **${fmtInt(c.protocol.c2sEffectiveDenominator)}**（SP **${fmtInt(c.protocol.c2sSinglePlayerEffectiveDenominator)}**）；S2C: ${fmtInt(c.protocol.s2cReachableDenominator)} − ${String(c.protocol.s2cExcludedF3Opcodes.length)} = **${fmtInt(c.protocol.s2cEffectiveF3Denominator)}**（SP **${fmtInt(c.protocol.s2cSinglePlayerEffectiveF3Denominator)}**） | fail-closed 观测：C2S=${String(c.protocol.c2sExcludedObservedOpcodes.length)}，S2C 不可达/特配=${String(c.protocol.s2cStrictlyUnreachableObservedOpcodes.length)} |`,
  )
  lines.push('')
  lines.push('#### 全五幕 27 条主线任务链 + 奶牛关传送门验证明细（84 里程碑）')
  lines.push('')
  lines.push('| 任务 | 全任务链验证 | 已验证里程碑 | 里程碑状态 |')
  lines.push('|---|---|---:|---|')
  for (const chain of c.quests.allChains) {
    const msSummary = chain.milestones
      .map((ms) => `${ms.verified ? 'PASS' : 'PENDING'} \`${ms.milestoneId}\``)
      .join('；')
    lines.push(
      `| ${chain.questCode} | ${chain.fullyVerified ? '**PASS**' : 'PENDING'} | ${fmtInt(chain.verifiedMilestones)} / ${fmtInt(chain.totalMilestones)} | ${msSummary} |`,
    )
  }

  if (tier2.divergedSupplemental.divergedRecordingCount > 0) {
    lines.push('')
    lines.push(
      `> **补充观测（来自 ${fmtInt(tier2.divergedSupplemental.divergedRecordingCount)} 份分歧录制，不计入上方已验证覆盖率）**：观测到第一幕关卡 ${fmtInt(tier2.divergedSupplemental.act1LevelIdsObserved.length)} 个、第一幕敌对怪物 ${fmtInt(tier2.divergedSupplemental.act1HostileMonsterIdsObserved.length)} 类、技能选用 ${fmtInt(tier2.divergedSupplemental.selectedSkillIdsObserved.length)} 个。`,
    )
  }

  lines.push('')
  lines.push('### 10.3 Tier 3 — 真 DLL 函数覆盖率底线（`tools/oracle/k6/audit-dll-coverage.py`）')
  lines.push('')
  lines.push('| 模块 | 真实 DLL 场景执行函数 | Manifest 总计 | 覆盖率 | 已登记未达 | 底线要求 |')
  lines.push('|---|---:|---:|---:|---:|---|')
  lines.push(
    `| ` +
      '`D2Common.dll`' +
      ` | ${fmtInt(tier3.d2CommonExecuted)} | ${fmtInt(tier3.d2CommonTotal)} | ${tier3.d2CommonPct.toFixed(2)}% | ${fmtInt(tier3.d2CommonRegisteredUnreached)} | — |`,
  )
  lines.push(
    `| ` +
      '`D2Game.dll`' +
      ` | ${fmtInt(tier3.d2GameExecuted)} | ${fmtInt(tier3.d2GameTotal)} | ${tier3.d2GamePct.toFixed(2)}% | ${fmtInt(tier3.d2GameRegisteredUnreached)} | — |`,
  )
  lines.push(
    `| **合计（D2Common + D2Game）** | **${fmtInt(tier3.combinedExecuted)}** | **${fmtInt(tier3.combinedTotal)}** | **${tier3.combinedPct.toFixed(2)}%** | ${fmtInt(tier3.d2CommonRegisteredUnreached + tier3.d2GameRegisteredUnreached)} | **>= ${fmtInt(tier3.floorExecuted)} (${tier3.floorPct.toFixed(2)}%) — ${tier3.floorPassed ? 'PASS' : 'FAIL'}** |`,
  )
  lines.push(K7_METRICS_END_MARKER)

  return lines.join('\n')
}

/**
 * Pure helper to splice or append the `<!-- K7-METRICS:START --> .. <!-- K7-METRICS:END -->`
 * section into a Markdown document idempotently. Rejects malformed/partial markers loudly.
 */
export function applyK7MetricsSectionToMarkdown(docText: string, renderedSection: string): string {
  const startIdx = docText.indexOf(K7_METRICS_START_MARKER)
  const endIdx = docText.indexOf(K7_METRICS_END_MARKER)
  if ((startIdx === -1) !== (endIdx === -1)) {
    throw new Error(
      `Malformed K7 metrics markers in coverage doc: found start=${String(startIdx)}, end=${String(endIdx)}`,
    )
  }
  if (startIdx !== -1 && endIdx < startIdx) {
    throw new Error(
      `Malformed K7 metrics markers in coverage doc: end marker precedes start marker`,
    )
  }
  if (startIdx !== -1) {
    const secondStart = docText.indexOf(K7_METRICS_START_MARKER, startIdx + 1)
    const secondEnd = docText.indexOf(K7_METRICS_END_MARKER, endIdx + 1)
    if (secondStart !== -1 || secondEnd !== -1) {
      throw new Error('Duplicate K7 metrics markers found in coverage doc')
    }
    const before = docText.slice(0, startIdx)
    const after = docText.slice(endIdx + K7_METRICS_END_MARKER.length)
    return `${before}${renderedSection}${after}`
  }
  return `${docText.trimEnd()}\n\n${renderedSection}\n`
}

// ============================================================================
// K7 Baseline Invariants (`--check`): the baseline is a floor, not only a doc-sync target
// ============================================================================

/** The 13 K7 manual recordings whose zero-divergence state must never regress. */
export const K7_BASELINE_MANUAL_RECORDING_NAMES: readonly string[] = [
  'ama-bow',
  'ama-jav',
  'bar-combat-1',
  'bar-combat-2',
  'bar-warcry',
  'nec-curse',
  'nec-pb',
  'nec-sommon',
  'pal-deffensive',
  'pal-offensive',
  'sor-fire',
  'sor-ice',
  'sor-light',
]

/** Aggregate floors of the K7 Act 1 baseline and of retained skill coverage. */
export const K7_BASELINE_FLOORS = {
  act1Levels: 38,
  act1FullQuests: 6,
  act1QuestMilestones: 19,
  act1LevelsTxtMonsters: 56,
  act1PresetBosses: 5,
  classicSkillsSelected: 107,
  classicSkillsCast: 87,
} as const

export interface K7BaselineCheckResult {
  /**
   * `false` ONLY when explicitly skipped via `--skip-k7-baseline-check` (`skip: true`).
   * Without that explicit opt-in, the K7 baseline invariants are ALWAYS enforced, even when
   * `--manual-dir` and/or `--bot-dir` are overridden.
   */
  readonly applicable: boolean
  readonly violations: readonly string[]
}

export interface K7BaselineCheckInput {
  readonly manualManifest: PlayRecordingManifest
  readonly botManifest: PlayRecordingManifest
  /** The 28 K7 Act 1 bot cells (`cellId`s of `act1-normal-catalog.json`). */
  readonly botBaselineCellIds: readonly string[]
  /**
   * Explicit opt-in (`--skip-k7-baseline-check`): when `true`, skips the K7 baseline recording
   * and aggregate floor checks for synthetic fixture doc-sync tests only. Defaults to `false`.
   */
  readonly skip?: boolean
}

/**
 * Enforce the K7 baseline as a hard floor, independent of what the coverage doc says and
 * independent of whether `--manual-dir` / `--bot-dir` were overridden:
 * - all 41 K7 baseline recordings (13 manual + 28 Act 1 bot cells) must be present and
 *   zero-divergence;
 * - Act 1 stays at 38 / 38 levels, 6 / 6 quests (19 / 19 milestones), 56 / 56 `Levels.txt`
 *   monsters and 5 / 5 preset bosses;
 * - retained skills stay at >= 107 classic selected and >= 87 classic cast.
 *
 * Skipped ONLY when `input.skip === true` (`--skip-k7-baseline-check`).
 */
export function checkK7BaselineInvariants(
  report: ParityMetricsReport,
  input: K7BaselineCheckInput,
): K7BaselineCheckResult {
  if (input.skip === true) {
    return { applicable: false, violations: [] }
  }

  const manualByName = new Map(input.manualManifest.recordings.map((e) => [e.name, e]))
  const botByCell = new Map(input.botManifest.recordings.map((e) => [e.cellId ?? e.name, e]))

  const violations: string[] = []
  const describe = (e: PlayRecordingManifestEntry): string =>
    e.outcome === 'blocked'
      ? 'blocked'
      : `first S2C divergence ${e.dllFirstDivergence === null ? 'none' : `F${String(e.dllFirstDivergence)}`}, first unit-state divergence ${e.dllFirstStateDivergence === null ? 'none' : `F${String(e.dllFirstStateDivergence)}`}`

  for (const name of K7_BASELINE_MANUAL_RECORDING_NAMES) {
    const entry = manualByName.get(name)
    if (entry === undefined) {
      violations.push(`K7 baseline manual recording "${name}" is missing from the manifest`)
    } else if (!isVerifiedZeroDivergenceEntry(entry)) {
      violations.push(
        `K7 baseline manual recording "${name}" is no longer zero-divergence (${describe(entry)})`,
      )
    }
  }
  for (const cellId of input.botBaselineCellIds) {
    const entry = botByCell.get(cellId)
    if (entry === undefined) {
      violations.push(`K7 baseline bot cell "${cellId}" is missing from the manifest`)
    } else if (!isVerifiedZeroDivergenceEntry(entry)) {
      violations.push(
        `K7 baseline bot cell "${cellId}" is no longer zero-divergence (${describe(entry)})`,
      )
    }
  }

  const c = report.tier2.combined
  const act1Quests = c.quests.byAct[1]
  const act1Monsters = c.monsters.byAct[1]
  const floor = (label: string, actual: number, min: number): void => {
    if (actual < min) {
      violations.push(`${label} regressed to ${String(actual)} (floor ${String(min)})`)
    }
  }
  floor('Act 1 Normal levels', c.levels.act1NormalCoveredCount, K7_BASELINE_FLOORS.act1Levels)
  floor('Act 1 full quest chains', act1Quests.verifiedFullQuestsCount, K7_BASELINE_FLOORS.act1FullQuests)
  floor(
    'Act 1 quest milestones',
    act1Quests.verifiedMilestonesCount,
    K7_BASELINE_FLOORS.act1QuestMilestones,
  )
  floor(
    'Act 1 Levels.txt monsters',
    c.monsters.act1LevelsTxtCoveredCount,
    K7_BASELINE_FLOORS.act1LevelsTxtMonsters,
  )
  floor(
    'Act 1 preset bosses',
    act1Monsters.presetBossCoveredCount,
    K7_BASELINE_FLOORS.act1PresetBosses,
  )
  floor(
    'Retained classic skills selected',
    c.skills.selectedClassicCount,
    K7_BASELINE_FLOORS.classicSkillsSelected,
  )
  floor(
    'Retained classic skills cast',
    c.skills.castClassicCount,
    K7_BASELINE_FLOORS.classicSkillsCast,
  )
  if (c.monsters.deprecatedNonNpcObservedIds.length > 0) {
    violations.push(
      `Deprecated non-NPC monster(s) unexpectedly observed in real-DLL trace: [${c.monsters.deprecatedNonNpcObservedIds.join(', ')}] — remove from DEPRECATED_NON_NPC_MONSTER_GROUPS_113C`,
    )
  }
  if (c.monsters.deprecatedNpcObservedIds.length > 0) {
    violations.push(
      `Deprecated NPC monster(s) unexpectedly observed in real-DLL trace: [${c.monsters.deprecatedNpcObservedIds.join(', ')}] — remove from DEPRECATED_NPC_MONSTER_CLASS_IDS_113C`,
    )
  }
  if (c.monsters.monAi.deprecatedObservedIds.length > 0) {
    violations.push(
      `Deprecated MonAI(s) unexpectedly observed in real-DLL trace: [${c.monsters.monAi.deprecatedObservedIds.join(', ')}] — revisit deprecated monster exclusions`,
    )
  }
  if (c.protocol.c2sExcludedObservedOpcodes.length > 0) {
    const hexList = c.protocol.c2sExcludedObservedOpcodes
      .map((op) => `0x${op.toString(16).toUpperCase().padStart(2, '0')}`)
      .join(', ')
    violations.push(
      `Excluded functional C2S opcode(s) unexpectedly accepted (rc=0) in real-DLL trace: [${hexList}] — remove from EXCLUDED_C2S_OPCODE_GROUPS_113C`,
    )
  }
  if (c.protocol.s2cStrictlyUnreachableObservedOpcodes.length > 0) {
    const hexList = c.protocol.s2cStrictlyUnreachableObservedOpcodes
      .map((op) => `0x${op.toString(16).toUpperCase().padStart(2, '0')}`)
      .join(', ')
    violations.push(
      `Excluded strictly-unreachable/special-config S2C opcode(s) unexpectedly observed in real-DLL F3+ trace: [${hexList}] — remove from EXCLUDED_S2C_F3_OPCODE_GROUPS_113C`,
    )
  }
  return { applicable: true, violations }
}

export interface Act5GuestCoverageGateInput {
  readonly botManifest: PlayRecordingManifest
  readonly catalogPath?: string
  readonly guestPool?: Act5GuestMonsterPoolData
  readonly skip?: boolean
}

export interface Act5GuestCoverageGateResult {
  readonly applicable: boolean
  readonly violations: readonly string[]
}

/**
 * `#2105` (`[K9-11]`): Strict `requireComplete: true` gate for Act 5 Nightmare & Hell guest
 * monster coverage (`act5-nm-hell-guest-catalog.json` + zero-divergence F3+ real-DLL evidence
 * for all 143 spawnable `nmon` incl. `L110 [575,580,605]` + all 7 guest minions = 150 classes).
 */
export function checkAct5GuestCoverageGate(
  report: ParityMetricsReport,
  input: Act5GuestCoverageGateInput,
): Act5GuestCoverageGateResult {
  if (input.skip === true) {
    return { applicable: false, violations: [] }
  }
  const violations: string[] = []
  const catalogPath = resolve(input.catalogPath ?? DEFAULT_ACT5_GUEST_CATALOG_PATH)
  let catalogCells: readonly { readonly cellId: string }[] = []
  try {
    const doc = loadAndValidateAct5GuestCatalog(catalogPath, input.guestPool, {
      requireComplete: true,
    })
    catalogCells = doc.cells
  } catch (err) {
    violations.push(
      `Act 5 NM/Hell guest catalog validation failed: ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  const botByCell = new Map(input.botManifest.recordings.map((e) => [e.cellId ?? e.name, e]))
  for (const cell of catalogCells) {
    const entry = botByCell.get(cell.cellId)
    if (entry === undefined) {
      violations.push(`Act 5 NM/Hell guest cell "${cell.cellId}" is missing from bot manifest`)
    } else if (!isVerifiedZeroDivergenceEntry(entry)) {
      violations.push(
        `Act 5 NM/Hell guest cell "${cell.cellId}" is not zero-divergence (outcome=${entry.outcome}, s2c=${String(entry.dllFirstDivergence)}, state=${String(entry.dllFirstStateDivergence)})`,
      )
    }
  }

  const g = report.tier2.combined.act5Guests
  if (g.nmRecordingCount === 0) {
    violations.push('Act 5 NM/Hell guest gate: zero verified Nightmare (difficulty=1) traces')
  }
  if (g.hellRecordingCount === 0) {
    violations.push('Act 5 NM/Hell guest gate: zero verified Hell (difficulty=2) traces')
  }
  if (g.missingActiveLevelIds.length > 0) {
    violations.push(
      `Act 5 NM/Hell guest gate: missing ${String(g.missingActiveLevelIds.length)} active levels in zero-div NM/Hell F3+ traces [${g.missingActiveLevelIds.join(', ')}]`,
    )
  }
  if (g.missingNmonIds.length > 0) {
    violations.push(
      `Act 5 NM/Hell guest gate: missing ${String(g.missingNmonIds.length)} spawnable Act 5 nmon classes in zero-div NM/Hell F3+ traces [${g.missingNmonIds.join(', ')}]`,
    )
  }
  if (g.missingL110UnlockedIds.length > 0) {
    violations.push(
      `Act 5 NM/Hell guest gate: missing L110 unlocked classes in zero-div NM/Hell F3+ traces [${g.missingL110UnlockedIds.join(', ')}]`,
    )
  }
  if (g.missingGuestMinionIds.length > 0) {
    violations.push(
      `Act 5 NM/Hell guest gate: missing ${String(g.missingGuestMinionIds.length)} guest minion classes in zero-div NM/Hell F3+ traces [${g.missingGuestMinionIds.join(', ')}]`,
    )
  }
  return { applicable: true, violations }
}

export const REQUIRED_PANDEMONIUM_RECORDING_NAMES_113C: readonly string[] = [
  'k9-uber-l133-matrons-den',
  'k9-uber-l134-forgotten-sands',
  'k9-uber-l135-furnace-of-pain',
  'k9-uber-l136-uber-tristram',
  'k9-uber-diabloclone-annihilus',
]

export interface PandemoniumWorldEventGateInput {
  readonly botManifest: PlayRecordingManifest
  readonly skip?: boolean
}

export interface PandemoniumWorldEventGateResult {
  readonly applicable: boolean
  readonly violations: readonly string[]
}

/**
 * `#2106` (`[K9-12]`): Enforce Hell Pandemonium (`L133..L136`, 6 Uber bosses + 11 summons) &
 * World Event Diablo Clone (`333`) completeness across verified zero-divergence Hell F3+ traces.
 */
export function checkPandemoniumWorldEventGate(
  report: ParityMetricsReport,
  input: PandemoniumWorldEventGateInput,
): PandemoniumWorldEventGateResult {
  if (input.skip === true) {
    return { applicable: false, violations: [] }
  }
  const violations: string[] = []
  const botByName = new Map(input.botManifest.recordings.map((e) => [e.cellId ?? e.name, e]))
  for (const name of REQUIRED_PANDEMONIUM_RECORDING_NAMES_113C) {
    const entry = botByName.get(name)
    if (entry === undefined) {
      violations.push(`Pandemonium/DClone gate: recording "${name}" is missing from bot manifest`)
    } else if (!isVerifiedZeroDivergenceEntry(entry)) {
      violations.push(
        `Pandemonium/DClone gate: recording "${name}" is not zero-divergence (outcome=${entry.outcome}, s2c=${String(entry.dllFirstDivergence)}, state=${String(entry.dllFirstStateDivergence)})`,
      )
    }
  }
  const pw = report.tier2.combined.pandemoniumWorldEvent
  if (pw.hellRecordingCount === 0) {
    violations.push('Pandemonium/DClone gate: zero verified Hell (difficulty=2) traces')
  }
  if (pw.missingLevelIds.length > 0) {
    violations.push(
      `Pandemonium/DClone gate: missing levels [${pw.missingLevelIds.join(', ')}]`,
    )
  }
  if (pw.missingClassIds.length > 0) {
    violations.push(
      `Pandemonium/DClone gate: missing ${String(pw.missingClassIds.length)} classes [${pw.missingClassIds.join(', ')}]`,
    )
  }
  if (pw.missingBossKilledIds.length > 0) {
    violations.push(
      `Pandemonium/DClone gate: missing boss kills [${pw.missingBossKilledIds.join(', ')}]`,
    )
  }
  if (pw.missingSummonClassIds.length > 0) {
    violations.push(
      `Pandemonium/DClone gate: missing summon classes [${pw.missingSummonClassIds.join(', ')}]`,
    )
  }
  if (pw.missingMonAiIds.length > 0) {
    violations.push(
      `Pandemonium/DClone gate: missing MonAI IDs [${pw.missingMonAiIds.join(', ')}]`,
    )
  }
  return { applicable: true, violations }
}

export const REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C: readonly string[] = [
  // Existing 5 multi-client traces (4 K9-MP + 1 K9-LONG HC)
  'k9-mp-party-xp-loot-tp',
  'k9-mp-trade-window',
  'k9-mp-hostile-pvp-ear',
  'k9-mp-chat-whisper-quest-share',
  'k9-long-hardcore-party-loot',
  // MP-CORE (7)
  'mp-move-target-and-leave-0x10-0x5c',
  'mp-3p-party-lifecycle-split',
  'mp-3p-hostile-pvp-unhostile-corpse',
  'mp-trade-edge-cases-socket-cube',
  'mp-3p-aura-warcry-merc-summon',
  'mp-4p-scaling-loot-contention',
  'mp-8p-full-room-lifecycle',
  // MP-WORLD (11: 7 base + 4 high-difficulty NM/Hell)
  'mp-2p-act1-boss-cain-andariel',
  'mp-2p-act2-radament-staff-duriel',
  'mp-2p-act3-council-mephisto',
  'mp-2p-act4-izual-diablo',
  'mp-2p-act5-shenk-ancients-baal',
  'mp-3p-hell-combat-immune-xp',
  'mp-2p-cross-act-tp-wp-restrictions',
  'mp-2p-nm-act-boss-run',
  'mp-2p-hell-act-boss-run',
  'mp-4p-hell-scaling-loot',
  'mp-8p-hell-full-room',
]

export interface MultiplayerGoldenGateInput {
  readonly botManifest: PlayRecordingManifest
  readonly botDir: string
  readonly skip?: boolean
}

export interface MultiplayerGoldenGateResult {
  readonly applicable: boolean
  readonly violations: readonly string[]
  readonly verifiedMpCount: number
  readonly clientCounts: readonly number[]
  readonly difficulties: readonly number[]
  readonly acts: readonly number[]
}

/**
 * Permanent Multiplayer Golden Gate:
 * - Requires combined effective F3+ S2C coverage = `118 / 118 (100.00%)` with all 8 MP-only
 *   opcodes (explicitly including `0x10` `PlayerMoveToTarget` and `0x5C` `PlayerLeaveGame`)
 *   live-covered in verified zero-divergence F3+ real-DLL traces.
 * - Requires all 23 canonical multi-client golden recordings (`4 K9-MP + 1 K9-LONG HC + 7 MP-CORE + 11 MP-WORLD`)
 *   to be present and zero-divergence, spanning `{2, 3, 4, 8}` clients, `{Normal (0), Nightmare (1), Hell (2)}`
 *   difficulties, and all 5 Acts (`0..4`).
 */
export function checkMultiplayerGoldenGate(
  report: ParityMetricsReport,
  input: MultiplayerGoldenGateInput,
): MultiplayerGoldenGateResult {
  if (input.skip === true) {
    return {
      applicable: false,
      violations: [],
      verifiedMpCount: 0,
      clientCounts: [],
      difficulties: [],
      acts: [],
    }
  }
  const violations: string[] = []
  const fmtOp = (op: number): string => `0x${op.toString(16).toUpperCase().padStart(2, '0')}`
  const proto = report.tier2.combined.protocol
  if (proto.s2cEffectiveF3CoveredCount !== proto.s2cEffectiveF3Denominator) {
    violations.push(
      `Multiplayer Golden gate: combined effective F3+ S2C coverage is ${String(proto.s2cEffectiveF3CoveredCount)}/${String(proto.s2cEffectiveF3Denominator)} (missing: ${proto.s2cEffectiveF3MissingOpcodes.map(fmtOp).join(', ')})`,
    )
  }
  const coveredS2cSet = new Set<number>(proto.s2cReachableCoveredOpcodes)
  const mpOnlyMissing = MULTIPLAYER_ONLY_S2C_OPCODES_113C.filter((op) => !coveredS2cSet.has(op))
  if (mpOnlyMissing.length > 0) {
    violations.push(
      `Multiplayer Golden gate: MP-only S2C opcodes missing from verified zero-div F3+ traces: ${mpOnlyMissing.map(fmtOp).join(', ')}`,
    )
  }
  for (const requiredOp of [0x10, 0x5c] as const) {
    if (!coveredS2cSet.has(requiredOp)) {
      violations.push(
        `Multiplayer Golden gate: required MP S2C opcode ${fmtOp(requiredOp)} not live-covered in zero-div F3+ traces`,
      )
    }
  }

  const botByName = new Map(input.botManifest.recordings.map((e) => [e.cellId ?? e.name, e]))
  for (const name of REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C) {
    const entry = botByName.get(name)
    if (entry === undefined) {
      violations.push(`Multiplayer Golden gate: recording "${name}" is missing from bot manifest`)
    } else if (!isVerifiedZeroDivergenceEntry(entry)) {
      violations.push(
        `Multiplayer Golden gate: recording "${name}" is not zero-divergence (outcome=${entry.outcome}, s2c=${String(entry.dllFirstDivergence)}, state=${String(entry.dllFirstStateDivergence)})`,
      )
    }
  }

  let verifiedMpCount = 0
  const clientCountSet = new Set<number>()
  const difficultySet = new Set<number>()
  const actSet = new Set<number>()

  for (const entry of input.botManifest.recordings) {
    if (!isVerifiedZeroDivergenceEntry(entry)) continue
    const bundlePath = join(input.botDir, `${entry.name}.d2play.json`)
    if (!existsSync(bundlePath)) continue
    let raw: {
      scenario?: {
        difficulty?: number
        clients?: readonly { readonly clientId: number }[]
      }
      d2cap?: string
      d2capByClient?: Record<string, string>
    }
    try {
      raw = JSON.parse(readFileSync(bundlePath, 'utf8')) as typeof raw
    } catch {
      continue
    }
    const clients = raw.scenario?.clients
    if (!Array.isArray(clients) || clients.length < 2) continue
    verifiedMpCount++
    clientCountSet.add(clients.length)
    if (typeof raw.scenario?.difficulty === 'number') {
      difficultySet.add(raw.scenario.difficulty)
    }
    const capStreams: string[] = []
    if (typeof raw.d2cap === 'string') capStreams.push(raw.d2cap)
    if (raw.d2capByClient !== undefined) {
      for (const s of Object.values(raw.d2capByClient)) {
        if (typeof s === 'string') capStreams.push(s)
      }
    }
    for (const cap of capStreams) {
      for (const m of cap.matchAll(/"dir":"s2c"[^}]*"hex":"03([0-9a-fA-F]{2})/g)) {
        const act = Number.parseInt(m[1]!, 16)
        if (act >= 0 && act <= 4) actSet.add(act)
      }
    }
  }

  if (verifiedMpCount < REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C.length) {
    violations.push(
      `Multiplayer Golden gate: verified multi-client recording count ${String(verifiedMpCount)} < ${String(REQUIRED_MULTIPLAYER_GOLDEN_RECORDING_NAMES_113C.length)}`,
    )
  }
  for (const reqClients of [2, 3, 4, 8] as const) {
    if (!clientCountSet.has(reqClients)) {
      violations.push(
        `Multiplayer Golden gate: missing verified ${String(reqClients)}-player recording (observed: [${[...clientCountSet].sort((a, b) => a - b).join(', ')}])`,
      )
    }
  }
  for (const reqDiff of [0, 1, 2] as const) {
    if (!difficultySet.has(reqDiff)) {
      violations.push(
        `Multiplayer Golden gate: missing verified multi-client difficulty=${String(reqDiff)} recording`,
      )
    }
  }
  for (let reqAct = 0; reqAct < 5; reqAct++) {
    if (!actSet.has(reqAct)) {
      violations.push(
        `Multiplayer Golden gate: missing verified multi-client Act ${String(reqAct + 1)} coverage`,
      )
    }
  }

  return {
    applicable: true,
    violations,
    verifiedMpCount,
    clientCounts: [...clientCountSet].sort((a, b) => a - b),
    difficulties: [...difficultySet].sort((a, b) => a - b),
    acts: [...actSet].sort((a, b) => a - b),
  }
}

// ============================================================================
// Per-Difficulty Coverage Depth Anti-Regression Gate (#2218)
// ============================================================================

export interface DifficultyDepthFloorConfig {
  /** Minimum verified Normal-playable levels (`L1..L132`) observed in this difficulty. */
  readonly minNormalPlayableLevels: number
  /** `/players` levels that MUST be exercised in zero-divergence traces for this difficulty. */
  readonly requiredPlayersX: readonly number[]
  /** Minimum verified recording count per player `charClass` (`0..6`) observed in F3+ `t0[1]`. */
  readonly minRecordingsPerCharClass: Readonly<Record<PlayerCharClassId113c, number>>
  /** Minimum verified long recordings (`framesScanned >= LONG_RECORDING_MIN_FRAMES_113C`). */
  readonly minLongRecordings: number
  /** Minimum verified authoritative multi-client recordings (`isMultiClientTrace === true`). */
  readonly minMultiClientRecordings: number
}

export type DifficultyDepthDeferredDimension =
  | 'normalPlayableLevels'
  | 'playersX'
  | 'charClassRecordings'
  | 'longRecordings'
  | 'multiClientRecordings'

export interface DifficultyDepthDeferredFloor {
  readonly difficulty: 0 | 1 | 2
  readonly dimension: DifficultyDepthDeferredDimension
  readonly target: string
  readonly achievedBaseline: string
  readonly issue: number
  readonly reason: string
}

/**
 * Per-difficulty (`0` Normal, `1` Nightmare, `2` Hell) anti-regression floors enforced by
 * `checkDifficultyDepthGate` and `report-parity-metrics.ts --check`.
 *
 * Ratcheted to the completed `#2218` zero-divergence corpus (`384 / 384` recordings,
 * `1,077,226 / 1,077,226` F3+ frames): full
 * `132 / 132` Normal-playable levels on Normal, Nightmare, and Hell (`136 / 136` on Hell incl.
 * Hell-only Ubers `L133..L136`), `requiredPlayersX: [1, 4, 8]`, `>= 2` recordings per
 * `charClass 0..6` (including `>= 2` primary/active-combat per class on Hell after `a2g1` Amazon
 * replacement), `minLongRecordings: 1` (`>= 45,000` F3+ frames), and `minMultiClientRecordings: 1`
 * across all 3 difficulties.
 */
export const DIFFICULTY_DEPTH_FLOORS_113C: Readonly<
  Record<0 | 1 | 2, DifficultyDepthFloorConfig>
> = {
  0: {
    minNormalPlayableLevels: 132,
    requiredPlayersX: [1, 4, 8],
    minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
    minLongRecordings: 1,
    minMultiClientRecordings: 1,
  },
  1: {
    minNormalPlayableLevels: 132,
    requiredPlayersX: [1, 4, 8],
    minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
    minLongRecordings: 1,
    minMultiClientRecordings: 1,
  },
  2: {
    minNormalPlayableLevels: 132,
    requiredPlayersX: [1, 4, 8],
    minRecordingsPerCharClass: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
    minLongRecordings: 1,
    minMultiClientRecordings: 1,
  },
}

/**
 * Explicit ledger of any per-difficulty depth floor deferred below full target solely because of
 * an unfixed `src/server/` divergence tracked in a standalone Gitea issue. Empty when unblocked.
 */
export const DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C: readonly DifficultyDepthDeferredFloor[] = []

export interface DifficultyDepthGateOptions {
  /**
   * Explicit opt-in (`--skip-k7-baseline-check`): when `true`, skips per-difficulty depth floor
   * enforcement for synthetic fixture doc-sync tests only. Defaults to `false`.
   */
  readonly skip?: boolean
  /** Optional custom floor map override (defaults to `DIFFICULTY_DEPTH_FLOORS_113C`). */
  readonly floors?: Readonly<Record<0 | 1 | 2, DifficultyDepthFloorConfig>>
}

export interface DifficultyDepthGateResult {
  readonly applicable: boolean
  readonly violations: readonly string[]
}

/**
 * Non-throwing evaluator for per-difficulty depth anti-regression floors (`L1..L132`, `/players`,
 * `charClass 0..6`, `>= 45,000f` long runs, and authoritative multi-client traces).
 * Skipped ONLY when `options?.skip === true`.
 */
export function evaluateDifficultyDepthGate(
  report: ParityMetricsReport,
  options?: DifficultyDepthGateOptions,
): DifficultyDepthGateResult {
  if (options?.skip === true) {
    return { applicable: false, violations: [] }
  }
  const floors = options?.floors ?? DIFFICULTY_DEPTH_FLOORS_113C
  const violations: string[] = []
  const byDifficulty = report.tier2.combined.difficultyPlayers.byDifficulty

  for (const diff of [0, 1, 2] as const) {
    const floor = floors[diff]
    const row = byDifficulty[diff]
    if (row === undefined || row.difficulty !== diff) {
      violations.push(
        `Difficulty depth gate [${DIFFICULTY_LABELS_113C[diff]}]: missing DifficultyCoverageRow for difficulty=${String(diff)}`,
      )
      continue
    }

    if (row.observedNormalPlayableLevelCount < floor.minNormalPlayableLevels) {
      const missingPreview = row.missingNormalPlayableLevelIds.slice(0, 10).join(', ')
      const ellipsis = row.missingNormalPlayableLevelIds.length > 10 ? ', ...' : ''
      violations.push(
        `Difficulty depth gate [${row.label}]: normal playable levels (L1..L132) regressed to ${String(row.observedNormalPlayableLevelCount)}/${String(GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C)} (floor ${String(floor.minNormalPlayableLevels)}; missing: [${missingPreview}${ellipsis}])`,
      )
    }

    const exercisedPxSet = new Set<number>(row.exercisedPlayersX)
    const missingPx = floor.requiredPlayersX.filter((px) => !exercisedPxSet.has(px))
    if (missingPx.length > 0) {
      violations.push(
        `Difficulty depth gate [${row.label}]: missing required /players setting(s) [${missingPx.join(', ')}] (observed: [${row.exercisedPlayersX.join(', ')}])`,
      )
    }

    for (const cls of ALL_PLAYER_CHAR_CLASS_IDS_113C) {
      const minCount = floor.minRecordingsPerCharClass[cls]
      const actualCount = row.charClassRecordingCounts[cls]
      if (actualCount < minCount) {
        violations.push(
          `Difficulty depth gate [${row.label}]: charClass ${String(cls)} (${PLAYER_CHAR_CLASS_LABELS_113C[cls]}) verified recording count regressed to ${String(actualCount)} (floor ${String(minCount)})`,
        )
      }
    }

    if (row.longRecordingCount < floor.minLongRecordings) {
      violations.push(
        `Difficulty depth gate [${row.label}]: long recordings (>= ${fmtInt(LONG_RECORDING_MIN_FRAMES_113C)} F3+ frames) regressed to ${String(row.longRecordingCount)} (floor ${String(floor.minLongRecordings)}; max observed ${fmtInt(row.maxRecordingFramesScanned)} frames)`,
      )
    }

    if (row.multiClientRecordingCount < floor.minMultiClientRecordings) {
      violations.push(
        `Difficulty depth gate [${row.label}]: multi-client recordings regressed to ${String(row.multiClientRecordingCount)} (floor ${String(floor.minMultiClientRecordings)})`,
      )
    }
  }

  return { applicable: true, violations }
}

/**
 * Enforce per-difficulty coverage depth anti-regression floors across Normal (`d=0`), Nightmare
 * (`d=1`), and Hell (`d=2`). Throws a descriptive `Error` listing every failing difficulty and
 * dimension when any floor is violated. Skips cleanly ONLY when `options?.skip === true`.
 */
export function checkDifficultyDepthGate(
  report: ParityMetricsReport,
  options?: DifficultyDepthGateOptions,
): DifficultyDepthGateResult {
  const result = evaluateDifficultyDepthGate(report, options)
  if (result.violations.length > 0) {
    throw new Error(
      `Difficulty depth gate failed (${String(result.violations.length)} violation(s)):\n- ${result.violations.join('\n- ')}`,
    )
  }
  return result
}

export interface VaTraceIntegrityResult {
  readonly ok: boolean
  readonly violationCount: number
  readonly detail: string
}

/**
 * Run `python3 -B tools/oracle/callgraph/instrument-va-trace.py --check --json` and require
 * `ok: true` with 0 violations (the VA-trace invariant of the parity gate).
 */
export function runVaTraceIntegrityCheck(repoRoot = REPO_ROOT): VaTraceIntegrityResult {
  const script = join(repoRoot, 'tools/oracle/callgraph/instrument-va-trace.py')
  const run = spawnSync('python3', ['-B', script, '--check', '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (run.error !== undefined) {
    return { ok: false, violationCount: -1, detail: `could not run VA-trace check: ${run.error.message}` }
  }
  let parsed: { ok?: unknown; violations?: unknown } | null = null
  try {
    parsed = JSON.parse(run.stdout) as { ok?: unknown; violations?: unknown }
  } catch {
    parsed = null
  }
  if (parsed === null) {
    return {
      ok: false,
      violationCount: -1,
      detail: `VA-trace check produced no JSON report (exit ${String(run.status)})`,
    }
  }
  const violationCount = Array.isArray(parsed.violations) ? parsed.violations.length : -1
  const ok = run.status === 0 && parsed.ok === true && violationCount === 0
  return {
    ok,
    violationCount,
    detail: ok
      ? 'VA-trace integrity: ok, 0 violations'
      : `VA-trace integrity check failed (exit ${String(run.status)}, ok=${String(parsed.ok)}, violations=${String(violationCount)})`,
  }
}

export interface CoverageDocCheckResult {
  readonly upToDate: boolean
  readonly hasMarkers: boolean
  readonly expectedSection: string
  readonly actualSection: string | null
  readonly reason: string | null
}

export function checkCoverageDocSync(
  docText: string,
  report: ParityMetricsReport,
): CoverageDocCheckResult {
  const expectedSection = renderCoverageMarkdownSection(report)
  const startIdx = docText.indexOf(K7_METRICS_START_MARKER)
  const endIdx = docText.indexOf(K7_METRICS_END_MARKER)
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return {
      upToDate: false,
      hasMarkers: false,
      expectedSection,
      actualSection: null,
      reason: `Missing or malformed ${K7_METRICS_START_MARKER} .. ${K7_METRICS_END_MARKER} markers`,
    }
  }
  const secondStart = docText.indexOf(K7_METRICS_START_MARKER, startIdx + 1)
  const secondEnd = docText.indexOf(K7_METRICS_END_MARKER, endIdx + 1)
  if (secondStart !== -1 || secondEnd !== -1) {
    return {
      upToDate: false,
      hasMarkers: false,
      expectedSection,
      actualSection: null,
      reason: 'Duplicate K7 metrics markers detected',
    }
  }
  const actualSection = docText.slice(startIdx, endIdx + K7_METRICS_END_MARKER.length)
  if (actualSection !== expectedSection) {
    return {
      upToDate: false,
      hasMarkers: true,
      expectedSection,
      actualSection,
      reason: 'K7 metrics section in docs/oracle/coverage.md is stale (run with --write-docs to refresh)',
    }
  }
  return {
    upToDate: true,
    hasMarkers: true,
    expectedSection,
    actualSection,
    reason: null,
  }
}

export function writeCoverageDocMetrics(
  docsPath: string,
  report: ParityMetricsReport,
): { readonly changed: boolean; readonly docsPath: string } {
  const absPath = resolve(docsPath)
  const current = readFileSync(absPath, 'utf8')
  const rendered = renderCoverageMarkdownSection(report)
  const updated = applyK7MetricsSectionToMarkdown(current, rendered)
  const changed = updated !== current
  if (changed) {
    writeFileAtomic(absPath, updated)
  }
  return { changed, docsPath: absPath }
}

// ============================================================================
// CLI Entry Point
// ============================================================================

export interface ReportParityMetricsCliOptions {
  readonly asJson: boolean
  readonly writeDocs: boolean
  readonly check: boolean
  /**
   * Explicit opt-in (`--skip-k7-baseline-check`) for synthetic fixture doc-sync tests only:
   * skips K7 baseline floor and VA-trace checks while still enforcing coverage doc sync and
   * Tier 3 DLL function coverage floor.
   */
  readonly skipK7BaselineCheck: boolean
  readonly manualDir: string
  readonly botDir: string
  readonly catalogPath: string
  readonly act5GuestCatalogPath?: string
  readonly docsPath: string
  readonly mpqDir?: string
}

export function parseReportParityMetricsCli(argv: readonly string[]): ReportParityMetricsCliOptions {
  let asJson = false
  let writeDocs = false
  let check = false
  let skipK7BaselineCheck = false
  let manualDir = MANUAL_PLAY_RECORDINGS_DIR
  let botDir = BOT_PLAY_RECORDINGS_DIR
  let catalogPath = DEFAULT_ACT1_CATALOG_PATH
  let act5GuestCatalogPath: string | undefined
  let docsPath = DEFAULT_COVERAGE_DOC_PATH
  let mpqDir: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const requireValue = (flag: string): string => {
      const next = argv[++i]
      if (next === undefined || next.length === 0) {
        throw new Error(`${flag} requires a value`)
      }
      return next
    }
    if (arg === '--json') asJson = true
    else if (arg === '--write-docs') writeDocs = true
    else if (arg === '--check') check = true
    else if (arg === '--skip-k7-baseline-check') skipK7BaselineCheck = true
    else if (arg === '--manual-dir') manualDir = resolve(requireValue(arg))
    else if (arg === '--bot-dir') botDir = resolve(requireValue(arg))
    else if (arg === '--catalog') catalogPath = resolve(requireValue(arg))
    else if (arg === '--act5-guest-catalog') act5GuestCatalogPath = resolve(requireValue(arg))
    else if (arg === '--docs') docsPath = resolve(requireValue(arg))
    else if (arg === '--mpq-dir') mpqDir = resolve(requireValue(arg))
    else throw new Error(`Unknown CLI flag: ${arg}`)
  }

  if (writeDocs && check) {
    throw new Error('Cannot specify both --write-docs and --check')
  }

  return {
    asJson,
    writeDocs,
    check,
    skipK7BaselineCheck,
    manualDir,
    botDir,
    catalogPath,
    ...(act5GuestCatalogPath !== undefined ? { act5GuestCatalogPath } : {}),
    docsPath,
    ...(mpqDir !== undefined ? { mpqDir } : {}),
  }
}

function displayPath(absPath: string): string {
  const rel = relative(REPO_ROOT, absPath)
  return rel.startsWith('..') || isAbsolute(rel) ? absPath : rel.split('\\').join('/')
}

export function runReportParityMetricsCli(argv: readonly string[]): number {
  const opts = parseReportParityMetricsCli(argv)
  const report = computeParityMetrics({
    manualDir: opts.manualDir,
    botDir: opts.botDir,
    catalogPath: opts.catalogPath,
    ...(opts.mpqDir !== undefined ? { mpqDir: opts.mpqDir } : {}),
  })

  assertDllCoverageFloor(report.tier3)

  const botManifestForGate = readPlayRecordingManifest(opts.botDir)
  const baseline = checkK7BaselineInvariants(report, {
    manualManifest: readPlayRecordingManifest(opts.manualDir),
    botManifest: botManifestForGate,
    botBaselineCellIds: loadAndValidateAct1Catalog(DEFAULT_ACT1_CATALOG_PATH).cells.map(
      (cell) => cell.cellId,
    ),
    skip: opts.skipK7BaselineCheck,
  })
  const act5GuestGate = checkAct5GuestCoverageGate(report, {
    botManifest: botManifestForGate,
    ...(opts.act5GuestCatalogPath !== undefined ? { catalogPath: opts.act5GuestCatalogPath } : {}),
    guestPool: extractAct5GuestMonsterPool(opts.mpqDir),
    skip: opts.skipK7BaselineCheck,
  })
  const pandemoniumGate = checkPandemoniumWorldEventGate(report, {
    botManifest: botManifestForGate,
    skip: opts.skipK7BaselineCheck,
  })
  const mpGoldenGate = checkMultiplayerGoldenGate(report, {
    botManifest: botManifestForGate,
    botDir: opts.botDir,
    skip: opts.skipK7BaselineCheck,
  })
  const difficultyDepthGate = evaluateDifficultyDepthGate(report, {
    skip: opts.skipK7BaselineCheck,
  })

  if (opts.writeDocs) {
    const res = writeCoverageDocMetrics(opts.docsPath, report)
    // Writing the doc never hides a regression: `--check` fails on these regardless of the doc.
    for (const v of baseline.violations) {
      console.error(`[report-parity-metrics] WARNING (K7 baseline, --check will fail): ${v}`)
    }
    for (const v of act5GuestGate.violations) {
      console.error(`[report-parity-metrics] WARNING (Act 5 NM/Hell guest gate, --check will fail): ${v}`)
    }
    for (const v of pandemoniumGate.violations) {
      console.error(`[report-parity-metrics] WARNING (Pandemonium/DClone gate, --check will fail): ${v}`)
    }
    for (const v of mpGoldenGate.violations) {
      console.error(`[report-parity-metrics] WARNING (Multiplayer Golden gate, --check will fail): ${v}`)
    }
    for (const v of difficultyDepthGate.violations) {
      console.error(`[report-parity-metrics] WARNING (Difficulty depth gate, --check will fail): ${v}`)
    }
    if (opts.asJson) {
      console.log(JSON.stringify({ ...report, docsUpdated: res.changed }, null, 2))
    } else {
      console.log(formatParityMetricsConsole(report))
      console.log('')
      console.log(
        `[report-parity-metrics] ${res.changed ? 'updated' : 'unchanged'}: ${displayPath(res.docsPath)}`,
      )
    }
    return 0
  }

  if (opts.check) {
    if (!existsSync(opts.docsPath)) {
      throw new Error(`Coverage doc does not exist: ${opts.docsPath}`)
    }
    const docText = readFileSync(opts.docsPath, 'utf8')
    const sync = checkCoverageDocSync(docText, report)
    // Cheapest checks first: short-circuit before launching the slow VA-trace audit when doc
    // sync, K7 baseline, Act 5 NM/Hell guest gate, Pandemonium/DClone gate, Multiplayer Golden
    // gate, or per-difficulty depth gate already failed.
    const baselineOk = baseline.violations.length === 0
    const act5GuestOk = act5GuestGate.violations.length === 0
    const pandemoniumOk = pandemoniumGate.violations.length === 0
    const mpGoldenOk = mpGoldenGate.violations.length === 0
    const difficultyDepthOk = difficultyDepthGate.violations.length === 0
    const vaTrace: VaTraceIntegrityResult | null =
      sync.upToDate &&
      baselineOk &&
      act5GuestOk &&
      pandemoniumOk &&
      mpGoldenOk &&
      difficultyDepthOk &&
      baseline.applicable
        ? runVaTraceIntegrityCheck()
        : null
    const vaTraceOk = vaTrace === null || vaTrace.ok
    const passed =
      sync.upToDate &&
      baselineOk &&
      act5GuestOk &&
      pandemoniumOk &&
      mpGoldenOk &&
      difficultyDepthOk &&
      vaTraceOk
    if (opts.asJson) {
      console.log(
        JSON.stringify(
          {
            ...report,
            docsCheck: {
              upToDate: sync.upToDate,
              hasMarkers: sync.hasMarkers,
              reason: sync.reason,
            },
            baselineCheck: {
              applicable: baseline.applicable,
              skipped: opts.skipK7BaselineCheck,
              violations: baseline.violations,
            },
            act5GuestCheck: {
              applicable: act5GuestGate.applicable,
              skipped: opts.skipK7BaselineCheck,
              violations: act5GuestGate.violations,
            },
            pandemoniumWorldEventCheck: {
              applicable: pandemoniumGate.applicable,
              skipped: opts.skipK7BaselineCheck,
              violations: pandemoniumGate.violations,
            },
            multiplayerGoldenCheck: {
              applicable: mpGoldenGate.applicable,
              skipped: opts.skipK7BaselineCheck,
              verifiedMpCount: mpGoldenGate.verifiedMpCount,
              clientCounts: mpGoldenGate.clientCounts,
              difficulties: mpGoldenGate.difficulties,
              acts: mpGoldenGate.acts,
              violations: mpGoldenGate.violations,
            },
            difficultyDepthCheck: {
              applicable: difficultyDepthGate.applicable,
              skipped: opts.skipK7BaselineCheck,
              violations: difficultyDepthGate.violations,
              deferredFloors: DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C,
            },
            vaTraceCheck:
              vaTrace === null
                ? null
                : { ok: vaTrace.ok, violationCount: vaTrace.violationCount, detail: vaTrace.detail },
            checkPassed: passed,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(formatParityMetricsConsole(report))
      console.log('')
      console.log(
        `[report-parity-metrics] --check ${sync.upToDate ? 'PASS' : 'FAIL'}: ${sync.reason ?? 'docs/oracle/coverage.md matches live metrics'}`,
      )
      if (!baseline.applicable) {
        console.log(
          '[report-parity-metrics] --check K7 baseline floor SKIPPED (--skip-k7-baseline-check explicitly set; VA-trace check also skipped)',
        )
      } else if (baselineOk) {
        console.log(
          '[report-parity-metrics] --check K7 baseline PASS: 41 baseline recordings zero-divergence, Act 1 38/38 levels, 6/6 quests (19/19 milestones), 56/56 monsters + 5/5 preset bosses, skills >= 107 selected / >= 87 cast',
        )
      } else {
        for (const v of baseline.violations) {
          console.log(`[report-parity-metrics] --check K7 baseline FAIL: ${v}`)
        }
      }
      if (act5GuestGate.applicable) {
        if (act5GuestOk) {
          const g = report.tier2.combined.act5Guests
          console.log(
            `[report-parity-metrics] --check Act 5 NM/Hell guest gate PASS: ${String(g.requiredCoveredCount)}/${String(g.requiredDenominator)} required guests (nmon ${String(g.nmonCoveredCount)}/${String(g.nmonDenominator)}, L110 [575,580,605] ${String(g.l110UnlockedCoveredCount)}/${String(g.l110UnlockedDenominator)}, minions ${String(g.guestMinionCoveredCount)}/${String(g.guestMinionDenominator)}), ${String(g.activeLevelCoveredCount)}/${String(g.activeLevelDenominator)} levels (NM=${String(g.nmRecordingCount)}, Hell=${String(g.hellRecordingCount)})`,
          )
        } else {
          for (const v of act5GuestGate.violations) {
            console.log(`[report-parity-metrics] --check Act 5 NM/Hell guest gate FAIL: ${v}`)
          }
        }
      }
      if (pandemoniumGate.applicable) {
        if (pandemoniumOk) {
          const pw = report.tier2.combined.pandemoniumWorldEvent
          console.log(
            `[report-parity-metrics] --check Pandemonium/DClone gate PASS: ${String(pw.levelCoveredCount)}/${String(pw.levelDenominator)} levels (L133..L136), ${String(pw.classCoveredCount)}/${String(pw.classDenominator)} classes, ${String(pw.bossKilledCount)}/${String(pw.bossDenominator)} boss kills, ${String(pw.summonClassCoveredCount)}/${String(pw.summonClassDenominator)} summons, ${String(pw.monAiCoveredCount)}/${String(pw.monAiDenominator)} MonAI[144..147] (Hell=${String(pw.hellRecordingCount)})`,
          )
        } else {
          for (const v of pandemoniumGate.violations) {
            console.log(`[report-parity-metrics] --check Pandemonium/DClone gate FAIL: ${v}`)
          }
        }
      }
      if (mpGoldenGate.applicable) {
        if (mpGoldenOk) {
          const pr = report.tier2.combined.protocol
          console.log(
            `[report-parity-metrics] --check Multiplayer Golden gate PASS: ${String(mpGoldenGate.verifiedMpCount)} verified MP traces, clients={${mpGoldenGate.clientCounts.join(',')}}, diffs={${mpGoldenGate.difficulties.join(',')}}, acts={${mpGoldenGate.acts.map((a) => a + 1).join(',')}}, S2C=${String(pr.s2cEffectiveF3CoveredCount)}/${String(pr.s2cEffectiveF3Denominator)} (100.00%, 0x10 & 0x5C live-covered)`,
          )
        } else {
          for (const v of mpGoldenGate.violations) {
            console.log(`[report-parity-metrics] --check Multiplayer Golden gate FAIL: ${v}`)
          }
        }
      }
      if (difficultyDepthGate.applicable) {
        if (difficultyDepthOk) {
          const dpSummary = report.tier2.combined.difficultyPlayers.byDifficulty
            .map(
              (r) =>
                `d=${String(r.difficulty)} L132=${String(r.observedNormalPlayableLevelCount)}/${String(GLOBAL_NORMAL_PLAYABLE_LEVEL_COUNT_113C)} px=[${r.exercisedPlayersX.join(',')}] cls>=2=${String(r.charClassesWithMin2Count)}/7 mp=${String(r.multiClientRecordingCount)} long=${String(r.longRecordingCount)}`,
            )
            .join('; ')
          console.log(
            `[report-parity-metrics] --check Difficulty depth gate PASS: ${dpSummary} (deferred=${String(DIFFICULTY_DEPTH_DEFERRED_FLOORS_113C.length)})`,
          )
        } else {
          for (const v of difficultyDepthGate.violations) {
            console.log(`[report-parity-metrics] --check Difficulty depth gate FAIL: ${v}`)
          }
        }
      }
      if (vaTrace !== null) {
        console.log(
          `[report-parity-metrics] --check VA-trace ${vaTrace.ok ? 'PASS' : 'FAIL'}: ${vaTrace.detail}`,
        )
      } else if (baseline.applicable) {
        console.log(
          '[report-parity-metrics] --check VA-trace: not run (an earlier check already failed)',
        )
      }
    }
    return passed ? 0 : 1
  }

  if (opts.asJson) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatParityMetricsConsole(report))
  }
  return 0
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  try {
    process.exitCode = runReportParityMetricsCli(process.argv.slice(2))
  } catch (err: unknown) {
    console.error(
      '[report-parity-metrics] FAIL:',
      err instanceof Error ? err.message : String(err),
    )
    process.exitCode = 1
  }
}
