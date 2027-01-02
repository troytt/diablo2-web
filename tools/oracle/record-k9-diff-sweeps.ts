#!/usr/bin/env npx tsx
/**
 * Shared P0 Multi-Class Nightmare & Hell Full-Level Sweep Recording Harness (`group: 'K9-DIFF'`).
 *
 * Covers all 36 P0 recordings (18 Nightmare + 18 Hell):
 * - 17 Act 1-4 groups (`g1..g6`, `a2g1..a2g5`, `a3g1..a3g4`, `a4g1..a4g2`) x 2 difficulties = 34,
 *   with `L39` (Moo Moo Farm / Secret Cow Level) included in both `g6` sweeps so Nightmare and
 *   Hell each reach `132 / 132` playable levels.
 * - `k9-diff-nm-a5-missing-sweep` (`L121` Nihlathak's Temple + `L131` 5 Baal waves + `L132` NM Baal).
 * - `k9-diff-hell-a5-missing-sweep` (`L119` Icy Cellar + `L121` Nihlathak's Temple).
 *
 * Enforces all invariants BEFORE invoking Wine:
 * 1. Every target level visited (and post-Wine verified in real-DLL F3+ `t0[7]`).
 * 2. Every combat level (all target levels except `{1, 20, 40, 50, 75, 103, 109}`) achieves
 *    `>= 1` hostile monster pack kill AND `>= 1` ground drop looted (`C2S 0x16`).
 * 3. Boss chambers: `L73` Duriel (`211`) killed + looted; `L132` Nightmare Baal (`544`) killed + looted.
 * 4. Every Hell (`d=2`) recording encounters `>= 1` monster with resistance `>= 100`
 *    (`stat 36/37/39/41/43/45 >= 100`).
 * 5. Assigned `charClass` casts its primary attack skill(s) (with live anti-immune switching in Hell).
 * 6. Hard capacity guards: `inputs.length <= 7500` (`< 8192`) and `oracleQueue0.length <= 400` (`< 512`).
 * 7. Zero-divergence manifest guard: ONLY writes/upserts `manifest.json` on strict zero-divergence;
 *    diverged runs emit diagnostics to stderr / `--divergence-out <dir>` and NEVER dirty `manifest.json`.
 *
 * Usage:
 *   npx tsx tools/oracle/record-k9-diff-sweeps.ts
 *     [--difficulty nm|hell|all] [--only <name[,name...]>] [--dry-run-ts]
 *     [--concurrency <N>] [--allow-diverged] [--skip-existing]
 *     [--divergence-out <dir>] [--out-dir <dir>]
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { CharClassId, LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import {
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  ACT2_TAL_RASHA_ORIFICE_PRESET_IDS,
  BotDriver,
  C2S_NPC_MENU_HIRE,
  C2S_NPC_MENU_TRADE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_TILE,
  HORADRIC_ORIFICE_CLASS_ID,
  DURIEL_LAIR_PORTAL_CLASS_ID,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeHireMercenary,
  encodeInteractWithEntity,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeMercItemAction,
  encodeMercRevive,
  encodeNpcBuyItem,
  encodeNpcCancel,
  encodeNpcRepairAll,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  encodeWalkToLocation,
  findBestFrontierTile,
  findFreeInventoryGridSlot,
  findNearestWalkableTile,
  findPath,
  hasClearLine,
  interactWithNpcService,
  isPlayerWaypointUnlocked,
  observeTrueTalRashaTombLevelId,
  placeHoradricStaffInOrifice,
  readActiveUnits,
  readActLevels,
  readGeneratedLevelRooms,
  readItemCode,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readUnitStat,
  transmuteInCube,
  type ObservedGroundItem,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
} from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { iterNdjsonLines } from './lib/ndjson-gzip-lines.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  readPlayRecordingManifest,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
} from './play-recording-manifest.ts'
import {
  buildHeadlessOracleEnv,
  createWinePrefixPool,
  type WinePrefixPool,
} from './wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const LOG = '[record-k9-diff-sweeps]'

/** Towns (5) + verified `Levels.txt` `MonDen=0` safe vestibules (`L20` Tower entrance, `L50` Harem L1). */
export const ZERO_MONSTER_LEVELS: ReadonlySet<number> = new Set([1, 20, 40, 50, 75, 103, 109])

/** Hard C2S input buffer cap (`d2oracle.c` `g_inputs[8192]`, guarded with safety margin). */
export const MAX_SAFE_INPUTS = 7_500
/** Hard Queue-0 input buffer cap (`d2host-113c.c` `MAX_Q0_INPUTS = 512`, guarded with margin). */
export const MAX_SAFE_QUEUE0 = 400

const DEFAULT_SEED = 12345

// Resistance stat IDs (`ItemStatCost.txt` / `combat-a1c-113c.ts`).
const STAT_DAMAGERESIST = 36
const STAT_MAGICRESIST = 37
const STAT_FIRERESIST = 39
const STAT_LIGHTRESIST = 41
const STAT_COLDRESIST = 43
const STAT_POISONRESIST = 45
const ALL_RESIST_STAT_IDS: readonly number[] = [
  STAT_DAMAGERESIST,
  STAT_MAGICRESIST,
  STAT_FIRERESIST,
  STAT_LIGHTRESIST,
  STAT_COLDRESIST,
  STAT_POISONRESIST,
]

// Boss / special NPC & object constants verified from 1.13c MPQ & `D2Game.dll`.
const BOSS_DURIEL_CLASS_ID = 211
const BOSS_BAAL_THRONE_CLASS_ID = 543
const BOSS_BAAL_CRAB_CLASS_ID = 544
const BOSS_BAAL_TAUNT_CLASS_ID = 545
const BOSS_BAAL_THRONE_WALK_CLASS_ID = 559
const NPC_ANYA_CLASS_ID = 512
const SCROLL_A5Q4_ANYA_INTRO = 0x4ea9
const OBJ_CAIRN_STONE_ALPHA = 17
const OBJ_RED_PORTAL = 60
const OBJ_TOWN_PORTAL = 59
const OBJ_A3_SEWER_STAIRS = 366
const OBJ_A3_SEWER_LEVER = 367
const OBJ_WORLDSTONE_PORTAL = 563
const L109_ANYA_ANCHOR: ObservedPoint = { x: 5103, y: 5112 }
const L131_THRONE_ANCHOR: ObservedPoint = { x: 15092, y: 5036 }
const L132_BAAL_ANCHOR: ObservedPoint = { x: 15134, y: 5900 }

const UNKILLABLE_OR_SKIP_MONSTERS: ReadonlySet<number> = new Set([
  BOSS_BAAL_THRONE_CLASS_ID,
  BOSS_BAAL_THRONE_WALK_CLASS_ID,
  BOSS_BAAL_TAUNT_CLASS_ID,
])

const POTION_HEAL_CODES: ReadonlySet<string> = new Set([
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])
const POTION_MANA_CODES: ReadonlySet<string> = new Set([
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])
const COMPACT_LOOT_PRIORITY_CODES: ReadonlySet<string> = new Set([
  'gld', 'rvl', 'rvs', 'hp5', 'hp4', 'mp5', 'mp4', 'tsc', 'isc', 'key',
])

export type SweepRouteOp =
  | { readonly kind: 'wp'; readonly to: number }
  | { readonly kind: 'outdoor'; readonly to: number }
  | { readonly kind: 'warp'; readonly to: number }
  | { readonly kind: 'sewer-l93' }
  | { readonly kind: 'tp-town'; readonly townAreaId: number }
  | { readonly kind: 'tristram-l38' }
  | { readonly kind: 'cow-l39' }
  | { readonly kind: 'a2g5-tombs-and-duriel' }
  | { readonly kind: 'anya-l121' }
  | { readonly kind: 'baal-waves-and-l132' }

export interface K9DiffSweepSpec {
  readonly name: string
  readonly group: 'K9-DIFF'
  readonly difficulty: 1 | 2
  readonly charClass: CharClassId
  readonly prereqSave: string
  readonly seed: number
  readonly maxFrames: number
  readonly targetLevels: readonly number[]
  readonly route: readonly SweepRouteOp[]
  readonly hireAct2Merc?: boolean | undefined
}

const ROUTE_G1: readonly SweepRouteOp[] = [
  { kind: 'outdoor', to: 2 },
  { kind: 'warp', to: 8 },
]
const ROUTE_G2: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 3 },
  { kind: 'warp', to: 9 },
  { kind: 'warp', to: 13 },
  { kind: 'warp', to: 9 },
  { kind: 'warp', to: 3 },
  { kind: 'outdoor', to: 17 },
  { kind: 'warp', to: 18 },
  { kind: 'warp', to: 17 },
  { kind: 'warp', to: 19 },
]
const ROUTE_G3: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 4 },
  { kind: 'tristram-l38' },
  { kind: 'warp', to: 10 },
  { kind: 'warp', to: 14 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 5 },
]
const ROUTE_G4: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 6 },
  { kind: 'warp', to: 11 },
  { kind: 'warp', to: 15 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 6 },
  { kind: 'warp', to: 20 },
  { kind: 'warp', to: 21 },
  { kind: 'warp', to: 22 },
  { kind: 'warp', to: 23 },
  { kind: 'warp', to: 24 },
  { kind: 'warp', to: 25 },
]
const ROUTE_G5: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 27 },
  { kind: 'outdoor', to: 26 },
  { kind: 'outdoor', to: 7 },
  { kind: 'warp', to: 12 },
  { kind: 'warp', to: 16 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 27 },
  { kind: 'outdoor', to: 28 },
  { kind: 'warp', to: 29 },
  { kind: 'warp', to: 30 },
  { kind: 'warp', to: 31 },
]
const ROUTE_G6: readonly SweepRouteOp[] = [
  { kind: 'cow-l39' },
  { kind: 'wp', to: 32 },
  { kind: 'outdoor', to: 33 },
  { kind: 'warp', to: 34 },
  { kind: 'warp', to: 35 },
  { kind: 'warp', to: 36 },
  { kind: 'warp', to: 37 },
]
const ROUTE_A2G3: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 44 },
  { kind: 'outdoor', to: 45 },
  { kind: 'warp', to: 58 },
  { kind: 'warp', to: 61 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 44 },
  { kind: 'warp', to: 65 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 52 },
  { kind: 'warp', to: 51 },
  { kind: 'warp', to: 50 },
  { kind: 'warp', to: 51 },
  { kind: 'warp', to: 52 },
  { kind: 'warp', to: 53 },
  { kind: 'warp', to: 54 },
]
const ROUTE_A2G4: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 74 },
  { kind: 'wp', to: 46 },
]
const ROUTE_A2G5: readonly SweepRouteOp[] = [
  { kind: 'a2g5-tombs-and-duriel' },
]
const ROUTE_A3G1: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 75 },
  { kind: 'outdoor', to: 76 },
  { kind: 'warp', to: 84 },
  { kind: 'warp', to: 76 },
  { kind: 'warp', to: 85 },
]
const ROUTE_A3G2: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 77 },
  { kind: 'wp', to: 78 },
  { kind: 'warp', to: 86 },
  { kind: 'warp', to: 87 },
  { kind: 'warp', to: 90 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 78 },
  { kind: 'warp', to: 88 },
  { kind: 'warp', to: 89 },
  { kind: 'warp', to: 91 },
]
const ROUTE_A3G4: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 101 },
  { kind: 'warp', to: 100 },
  { kind: 'warp', to: 101 },
  { kind: 'warp', to: 102 },
]
const ROUTE_A4G2: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 107 },
  { kind: 'outdoor', to: 108 },
]
const ROUTE_NM_A2G1: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 40 },
  { kind: 'warp', to: 47 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 48 },
  { kind: 'warp', to: 49 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'outdoor', to: 41 },
  { kind: 'warp', to: 55 },
  { kind: 'warp', to: 59 },
]
const ROUTE_NM_A2G2: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 42 },
  { kind: 'warp', to: 56 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 57 },
  { kind: 'warp', to: 60 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 43 },
  { kind: 'warp', to: 62 },
  { kind: 'warp', to: 63 },
  { kind: 'warp', to: 64 },
]
const ROUTE_NM_A3G3: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 79 },
  { kind: 'wp', to: 80 },
  { kind: 'warp', to: 94 },
  { kind: 'warp', to: 80 },
  { kind: 'warp', to: 95 },
  { kind: 'warp', to: 80 },
  { kind: 'warp', to: 92 },
  { kind: 'sewer-l93' },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 81 },
  { kind: 'warp', to: 96 },
  { kind: 'warp', to: 81 },
  { kind: 'warp', to: 97 },
  { kind: 'warp', to: 81 },
  { kind: 'outdoor', to: 82 },
  { kind: 'warp', to: 98 },
  { kind: 'warp', to: 82 },
  { kind: 'warp', to: 99 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 83 },
]
const ROUTE_NM_A4G1: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 103 },
  { kind: 'outdoor', to: 104 },
  { kind: 'tp-town', townAreaId: 103 },
  { kind: 'wp', to: 106 },
  { kind: 'outdoor', to: 105 },
  { kind: 'tp-town', townAreaId: 103 },
  { kind: 'wp', to: 106 },
  { kind: 'warp', to: 107 },
]
const ROUTE_NM_A5_MISSING: readonly SweepRouteOp[] = [
  { kind: 'anya-l121' },
  { kind: 'wp', to: 129 },
  { kind: 'warp', to: 130 },
  { kind: 'warp', to: 131 },
  { kind: 'baal-waves-and-l132' },
]
const ROUTE_G2_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 3 },
  { kind: 'warp', to: 9 },
  { kind: 'warp', to: 13 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 3 },
  { kind: 'outdoor', to: 17 },
  { kind: 'warp', to: 18 },
  { kind: 'warp', to: 17 },
  { kind: 'warp', to: 19 },
]
const ROUTE_G5_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 27 },
  { kind: 'outdoor', to: 26 },
  { kind: 'outdoor', to: 7 },
  { kind: 'warp', to: 12 },
  { kind: 'warp', to: 16 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 27 },
  { kind: 'outdoor', to: 28 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'wp', to: 29 },
  { kind: 'warp', to: 30 },
  { kind: 'warp', to: 31 },
]
const ROUTE_G6_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 32 },
  { kind: 'tp-town', townAreaId: 1 },
  { kind: 'cow-l39' },
  { kind: 'wp', to: 32 },
  { kind: 'outdoor', to: 33 },
  { kind: 'warp', to: 34 },
  { kind: 'warp', to: 35 },
  { kind: 'warp', to: 36 },
  { kind: 'warp', to: 37 },
]
const ROUTE_A2G1_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 40 },
  { kind: 'outdoor', to: 41 },
  { kind: 'warp', to: 55 },
  { kind: 'warp', to: 59 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 40 },
  { kind: 'warp', to: 47 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 48 },
  { kind: 'warp', to: 49 },
]
const ROUTE_A2G2_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 42 },
  { kind: 'warp', to: 56 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 57 },
  { kind: 'warp', to: 60 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 43 },
  { kind: 'warp', to: 62 },
  { kind: 'warp', to: 63 },
  { kind: 'warp', to: 64 },
]
const ROUTE_A2G3_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 44 },
  { kind: 'outdoor', to: 45 },
  { kind: 'warp', to: 58 },
  { kind: 'warp', to: 61 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 44 },
  { kind: 'warp', to: 65 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 52 },
  { kind: 'warp', to: 51 },
  { kind: 'warp', to: 50 },
  { kind: 'tp-town', townAreaId: 40 },
  { kind: 'wp', to: 52 },
  { kind: 'warp', to: 53 },
  { kind: 'warp', to: 54 },
]
const ROUTE_A3G2_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 77 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 78 },
  { kind: 'warp', to: 86 },
  { kind: 'warp', to: 87 },
  { kind: 'warp', to: 90 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 78 },
  { kind: 'warp', to: 88 },
  { kind: 'warp', to: 89 },
  { kind: 'warp', to: 91 },
]
const ROUTE_A3G3_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 79 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 80 },
  { kind: 'warp', to: 94 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 80 },
  { kind: 'warp', to: 95 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 80 },
  { kind: 'warp', to: 92 },
  { kind: 'sewer-l93' },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 81 },
  { kind: 'warp', to: 96 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 81 },
  { kind: 'warp', to: 97 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 81 },
  { kind: 'outdoor', to: 82 },
  { kind: 'warp', to: 98 },
  { kind: 'warp', to: 82 },
  { kind: 'warp', to: 99 },
  { kind: 'tp-town', townAreaId: 75 },
  { kind: 'wp', to: 83 },
]
const ROUTE_A4G1_HELL: readonly SweepRouteOp[] = [
  { kind: 'wp', to: 103 },
  { kind: 'outdoor', to: 104 },
  { kind: 'tp-town', townAreaId: 103 },
  { kind: 'wp', to: 106 },
  { kind: 'outdoor', to: 105 },
  { kind: 'tp-town', townAreaId: 103 },
  { kind: 'wp', to: 107 },
]
const ROUTE_HELL_A5_MISSING: readonly SweepRouteOp[] = [
  { kind: 'anya-l121' },
  { kind: 'wp', to: 118 },
  { kind: 'warp', to: 119 },
]

/**
 * All 36 P0 Nightmare & Hell full-level sweeps (`#2218`), with Hell class reassignments and
 * isolated sweeps tracked by standalone `src/server/` defect issues (`#2219`–`#2229`).
 */
export const K9_DIFF_SWEEP_SPECS: readonly K9DiffSweepSpec[] = [
  // ---- Nightmare (18) ----
  {
    name: 'k9-diff-nm-g1-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 0,
    prereqSave: 'k9-nm-ama-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 6_000,
    targetLevels: [1, 2, 8],
    route: ROUTE_G1,
  },
  {
    name: 'k9-diff-nm-g2-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 2,
    prereqSave: 'k9-nm-nec-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 9_000,
    targetLevels: [3, 9, 13, 17, 18, 19],
    route: ROUTE_G2,
  },
  {
    name: 'k9-diff-nm-g3-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 3,
    prereqSave: 'k9-nm-pal-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 11_000,
    targetLevels: [4, 5, 10, 14, 38],
    route: ROUTE_G3,
  },
  {
    name: 'k9-diff-nm-g4-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 4,
    prereqSave: 'k9-nm-bar-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 12_000,
    targetLevels: [6, 11, 15, 20, 21, 22, 23, 24, 25],
    route: ROUTE_G4,
  },
  {
    name: 'k9-diff-nm-g5-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 5,
    prereqSave: 'k9-nm-dru-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 12_000,
    targetLevels: [7, 12, 16, 26, 27, 28, 29, 30, 31],
    route: ROUTE_G5,
  },
  {
    name: 'k9-diff-nm-g6-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 6,
    prereqSave: 'k9-nm-ass-g6-cow.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 12_000,
    targetLevels: [32, 33, 34, 35, 36, 37, 39],
    route: ROUTE_G6,
  },
  {
    name: 'k9-diff-nm-a2g1-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 4,
    prereqSave: 'k9-nm-bar-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 18_000,
    targetLevels: [40, 41, 47, 48, 49, 55, 59],
    route: ROUTE_NM_A2G1,
  },
  {
    name: 'k9-diff-nm-a2g2-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 2,
    prereqSave: 'k9-nm-nec-a1-a5.d2s',
    seed: 12357,
    maxFrames: 26_000,
    targetLevels: [42, 43, 56, 57, 60, 62, 63, 64],
    route: ROUTE_NM_A2G2,
  },
  {
    name: 'k9-diff-nm-a2g3-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 1,
    prereqSave: 'k9-nm-sorc-a1-a5.d2s',
    seed: 12350,
    maxFrames: 18_000,
    targetLevels: [44, 45, 50, 51, 52, 53, 54, 58, 61, 65],
    route: ROUTE_A2G3,
  },
  {
    name: 'k9-diff-nm-a2g4-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 5,
    prereqSave: 'k9-nm-dru-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 6_000,
    targetLevels: [46, 74],
    route: ROUTE_A2G4,
  },
  {
    name: 'k9-diff-nm-a2g5-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 3,
    prereqSave: 'k9-nm-pal-a2g5-duriel.d2s',
    seed: 12346,
    maxFrames: 26_000,
    targetLevels: [66, 67, 68, 69, 70, 71, 72, 73],
    route: ROUTE_A2G5,
  },
  {
    name: 'k9-diff-nm-a3g1-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 4,
    prereqSave: 'k9-nm-bar-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 10_000,
    targetLevels: [75, 76, 84, 85],
    route: ROUTE_A3G1,
  },
  {
    name: 'k9-diff-nm-a3g2-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 6,
    prereqSave: 'k9-nm-ass-a1-a5.d2s',
    seed: 12348,
    maxFrames: 28_000,
    targetLevels: [77, 78, 86, 87, 88, 89, 90, 91],
    route: ROUTE_A3G2,
  },
  {
    name: 'k9-diff-nm-a3g3-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 1,
    prereqSave: 'k9-nm-sorc-a1-a5.d2s',
    seed: 12347,
    maxFrames: 24_000,
    targetLevels: [79, 80, 81, 82, 83, 92, 93, 94, 95, 96, 97, 98, 99],
    route: ROUTE_NM_A3G3,
  },
  {
    name: 'k9-diff-nm-a3g4-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 2,
    prereqSave: 'k9-nm-nec-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 14_000,
    targetLevels: [100, 101, 102],
    route: ROUTE_A3G4,
  },
  {
    name: 'k9-diff-nm-a4g1-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 0,
    prereqSave: 'k9-nm-ama-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 14_000,
    targetLevels: [103, 104, 105, 106, 107],
    route: ROUTE_NM_A4G1,
  },
  {
    name: 'k9-diff-nm-a4g2-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 5,
    prereqSave: 'k9-nm-dru-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 8_000,
    targetLevels: [108],
    route: ROUTE_A4G2,
  },
  {
    name: 'k9-diff-nm-a5-missing-sweep',
    group: 'K9-DIFF',
    difficulty: 1,
    charClass: 3,
    prereqSave: 'k9-nm-pal-a5-missing.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 22_000,
    targetLevels: [121, 132],
    route: ROUTE_NM_A5_MISSING,
  },

  // ---- Hell (18) ----
  {
    name: 'k9-diff-hell-g1-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 0,
    prereqSave: 'k9-hell-ama-a1-a5.d2s',
    seed: 22222,
    maxFrames: 6_000,
    targetLevels: [1, 2, 8],
    route: ROUTE_G1,
  },
  {
    name: 'k9-diff-hell-g2-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 2,
    prereqSave: 'k9-hell-nec-a1-a5.d2s',
    seed: 12345,
    maxFrames: 16_000,
    targetLevels: [3, 9, 13, 17, 18, 19],
    route: ROUTE_G2_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-g3-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 3,
    prereqSave: 'k9-hell-pal-a1-a5.d2s',
    seed: 22222,
    maxFrames: 10_000,
    targetLevels: [4, 5, 10, 14, 38],
    route: ROUTE_G3,
  },
  {
    name: 'k9-diff-hell-g4-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 14_000,
    targetLevels: [6, 11, 15, 20, 21, 22, 23, 24, 25],
    route: ROUTE_G4,
  },
  {
    name: 'k9-diff-hell-g5-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 5,
    prereqSave: 'k9-hell-dru-a1-a5.d2s',
    seed: 66666,
    maxFrames: 18_000,
    targetLevels: [7, 12, 16, 26, 27, 28, 29, 30, 31],
    route: ROUTE_G5_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-g6-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 6,
    prereqSave: 'k9-hell-ass-g6-cow.d2s',
    seed: 44444,
    maxFrames: 16_000,
    targetLevels: [32, 33, 34, 35, 36, 37, 39],
    route: ROUTE_G6_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a2g1-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Restored to Amazon (0) after #2225 (Dodge/Avoid/Evade) was resolved, providing the 2nd
    // primary/active-combat Hell Amazon recording (`g1` + `a2g1`, 7/7 classes >= 2 primary).
    charClass: 0,
    prereqSave: 'k9-hell-ama-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 16_000,
    targetLevels: [40, 41, 47, 48, 49, 55, 59],
    route: ROUTE_A2G1_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a2g2-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Reassigned to Sorceress (1) with Teleport (54) to traverse narrow 1-tile Maggot Lair tunnels (`L62..L64`);
    // Hell Necro already has >= 2 zero-divergence recordings (`k9-rules-hell-nec-curses-break`, `g2`, `mp-3p`, `mp-4p`).
    charClass: 1,
    prereqSave: 'k9-hell-sorc-a1-a5.d2s',
    seed: 20202,
    maxFrames: 34_000,
    targetLevels: [42, 43, 56, 57, 60, 62, 63, 64],
    route: ROUTE_A2G2_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a2g3-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Reassigned to Barbarian (4) to avoid Sorceress Frozen Orb/Teleport Hazard #2 room-deactivation
    // crashes across 10 Act 2 dungeons; Hell Sorceress already has 40+ zero-divergence recordings.
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: 23232,
    maxFrames: 24_000,
    targetLevels: [44, 45, 50, 51, 52, 53, 54, 58, 61, 65],
    route: ROUTE_A2G3_HELL,
  },
  {
    name: 'k9-diff-hell-a2g4-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 5,
    prereqSave: 'k9-hell-dru-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 8_000,
    targetLevels: [46, 74],
    route: ROUTE_A2G4,
  },
  {
    name: 'k9-diff-hell-a2g5-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 3,
    prereqSave: 'k9-hell-pal-a2g5-duriel.d2s',
    seed: 88888,
    maxFrames: 44_000,
    targetLevels: [66, 67, 68, 69, 70, 71, 72, 73],
    route: ROUTE_A2G5,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a3g1-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 10_000,
    targetLevels: [75, 76, 84, 85],
    route: ROUTE_A3G1,
  },
  {
    name: 'k9-diff-hell-a3g2-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Reassigned to solo Barbarian (4) (no Act 2 Merc).
    // Hell Assassin already has >= 2 zero-divergence P0 sweeps (`g6` incl. Cow L39 + `a3g4`).
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: 22222,
    maxFrames: 26_000,
    targetLevels: [77, 78, 86, 87, 88, 89, 90, 91],
    route: ROUTE_A3G2_HELL,
  },
  {
    name: 'k9-diff-hell-a3g3-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Reassigned to Barbarian (4) to avoid Sorceress Teleport Hazard #2 room-deactivation crashes across
    // 13 Act 3 dungeons; Hell Sorceress already has 40+ zero-divergence recordings.
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: 24680,
    maxFrames: 36_000,
    targetLevels: [79, 80, 81, 82, 83, 92, 93, 94, 95, 96, 97, 98, 99],
    route: ROUTE_A3G3_HELL,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a3g4-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 6,
    prereqSave: 'k9-hell-ass-a1-a5.d2s',
    seed: 22222,
    maxFrames: 12_000,
    targetLevels: [100, 101, 102],
    route: ROUTE_A3G4,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a4g1-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    // Kept as Barbarian (4) after #2225 was resolved; Hell Amazon 2/2 primary/active-combat
    // coverage is satisfied by `g1` + `a2g1`.
    charClass: 4,
    prereqSave: 'k9-hell-bar-a1-a5.d2s',
    seed: 13579,
    maxFrames: 16_000,
    targetLevels: [103, 104, 105, 106, 107],
    route: ROUTE_A4G1_HELL,
  },
  {
    name: 'k9-diff-hell-a4g2-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 5,
    prereqSave: 'k9-hell-dru-a1-a5.d2s',
    seed: 33333,
    maxFrames: 10_000,
    targetLevels: [108],
    route: ROUTE_A4G2,
    hireAct2Merc: true,
  },
  {
    name: 'k9-diff-hell-a5-missing-sweep',
    group: 'K9-DIFF',
    difficulty: 2,
    charClass: 4,
    prereqSave: 'k9-hell-bar-a5-missing.d2s',
    seed: DEFAULT_SEED,
    maxFrames: 12_000,
    targetLevels: [119, 121],
    route: ROUTE_HELL_A5_MISSING,
  },
]

const PRIMARY_ATTACK_SKILLS_BY_CLASS: Readonly<Record<CharClassId, readonly number[]>> = {
  0: [31, 16, 27, 26, 6], // Amazon: Freezing Arrow, Exploding Arrow, Immolation Arrow, Strafe, Magic Arrow
  1: [64, 47, 42], // Sorceress: Frozen Orb, Fire Ball, Static Field
  2: [84, 74, 92], // Necromancer: Bone Spear, Corpse Explosion, Poison Nova
  3: [112, 106, 97, 111], // Paladin: Blessed Hammer, Zeal, Smite, Vengeance
  4: [144, 152], // Barbarian: Concentrate, Berserk
  5: [245, 250, 244, 234], // Druid: Tornado, Hurricane, Volcano, Fissure
  6: [271, 276, 251], // Assassin: Lightning Sentry, Death Sentry, Fire Blast
}

interface ImmuneObservation {
  readonly levelId: number
  readonly unitId: number
  readonly classId: number
  readonly statId: number
  readonly resist: number
}

interface SweepTracker {
  readonly difficulty: 1 | 2
  readonly charClass: CharClassId
  readonly hireAct2Merc: boolean
  readonly targetSet: ReadonlySet<number>
  readonly visitedLevels: Set<number>
  readonly clearedLevels: Set<number>
  readonly killsByLevel: Map<number, number>
  readonly lootsByLevel: Map<number, number>
  readonly castSkills: Set<number>
  readonly immuneMonsters: ImmuneObservation[]
  readonly immuneSeenKeys: Set<string>
  buffedAtFrame: number
  hurricaneAtFrame: number
  lastCastFrame: number
  lastCastSkill: number
  lastNormalHealFrame: number
  lastRefillAttemptFrame: number
  lastPetSummonFrame: number
  lastCloakFrame: number
  lastMercHealFrame: number
  lastResistBuffFrame: number
  lastDecrepifyFrame: number
  inEmergencyRefill: boolean
  durielKilled: boolean
  baalKilled: boolean
}

export interface SweepDryRunSummary {
  readonly name: string
  readonly difficulty: 1 | 2
  readonly charClass: CharClassId
  readonly frames: number
  readonly inputs: number
  readonly queue0Inputs: number
  readonly visitedLevels: readonly number[]
  readonly killsByLevel: Readonly<Record<string, number>>
  readonly lootsByLevel: Readonly<Record<string, number>>
  readonly castSkills: readonly number[]
  readonly immuneCount: number
  readonly durielKilled: boolean
  readonly baalKilled: boolean
  readonly bundle: PlayRecordingBundle113c
}

function readItemQuantity(driver: BotDriver, itemUnitId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pItem = m.u32((pGame + 0x1720 + ((itemUnitId & 0x7f) << 2)) >>> 0) >>> 0
  while (pItem !== 0 && (m.u32((pItem + 0x0c) >>> 0) >>> 0) !== (itemUnitId >>> 0)) {
    pItem = m.u32((pItem + 0xe4) >>> 0) >>> 0
  }
  if (pItem === 0) return 0
  return readUnitStat(m, pItem, 70, 0) | 0
}

function readMonsterResist(driver: BotDriver, monUnitId: number, statId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pMon = m.u32((pGame + 0x1320 + ((monUnitId & 0x7f) << 2)) >>> 0) >>> 0
  while (pMon !== 0 && (m.u32((pMon + 0x0c) >>> 0) >>> 0) !== (monUnitId >>> 0)) {
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  if (pMon === 0) return 0
  return readUnitStat(m, pMon, statId, 0) | 0
}

function scanHellImmunities(driver: BotDriver, tracker: SweepTracker, areaId: number): void {
  const units = readActiveUnits(driver.adapter)
  for (let i = 0; i < units.monsters.length; i++) {
    const mon = units.monsters[i]!
    if (mon.levelId !== areaId || !mon.isHostile || mon.isNpc || mon.isDead) continue
    for (let s = 0; s < ALL_RESIST_STAT_IDS.length; s++) {
      const statId = ALL_RESIST_STAT_IDS[s]!
      const res = readMonsterResist(driver, mon.unitId, statId)
      if (res >= 100) {
        const key = `${areaId}:${mon.unitId}:${statId}`
        if (!tracker.immuneSeenKeys.has(key)) {
          tracker.immuneSeenKeys.add(key)
          tracker.immuneMonsters.push({
            levelId: areaId,
            unitId: mon.unitId,
            classId: mon.classId,
            statId,
            resist: res,
          })
        }
      }
    }
  }
}

function recordCurrentArea(driver: BotDriver, tracker: SweepTracker): number {
  const area = driver.currentAreaId | 0
  if (area > 0) {
    tracker.visitedLevels.add(area)
    if (!ZERO_MONSTER_LEVELS.has(area)) {
      scanHellImmunities(driver, tracker, area)
    }
  }
  return area
}

function budgetLeft(driver: BotDriver, reserve = 25): number {
  return Math.max(0, driver.maxFrames - reserve - driver.frame)
}

function hasActiveMissiles(driver: BotDriver): boolean {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  for (let b = 0; b < 128; b++) {
    if ((m.u32((pGame + 0x1920 + (b << 2)) >>> 0) >>> 0) !== 0) return true
  }
  return false
}

function shouldStopForHellHeal(driver: BotDriver, tracker: SweepTracker): boolean {
  if (tracker.difficulty !== 2) return false
  const p = driver.observePlayer()
  if (p.hp <= 0) return true
  if (p.maxHp <= 0) return false
  const hasRejuv = hasRejuvPotion(driver)
  if (hasRejuv && p.hp * 100 < p.maxHp * 70) return true
  const hasNorm = hasNormalHealPotion(driver)
  const canNorm =
    hasNorm &&
    (driver.frame - tracker.lastNormalHealFrame >= 60 ||
      (p.hp * 100 < p.maxHp * 65 && driver.frame - tracker.lastNormalHealFrame >= 16) ||
      (!hasRejuv && p.hp * 100 < p.maxHp * 55 && driver.frame - tracker.lastNormalHealFrame >= 10))
  return canNorm && p.hp * 100 < p.maxHp * 82
}

function countActiveMissiles(driver: BotDriver): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let count = 0
  for (let b = 0; b < 128; b++) {
    let pMis = m.u32((pGame + 0x1920 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pMis !== 0 && guard++ < 256) {
      count += 1
      pMis = m.u32((pMis + 0xe4) >>> 0) >>> 0
    }
  }
  return count
}

function waitForMissilesToSettle(driver: BotDriver, tracker: SweepTracker, maxWait?: number): void {
  if (tracker.difficulty === 2) {
    // In Hell, only wait while our OWN recent cast's missiles could still be alive (`lastCastFrame` window),
    // breaking immediately as soon as `countActiveMissiles === 0` so enemy blowdarts/arrows never stall us!
    const maxWindow = maxWait !== undefined ? maxWait : tracker.lastCastSkill === 64 ? 65 : 22
    const targetFrame = Math.min(driver.maxFrames - 20, tracker.lastCastFrame + maxWindow)
    while (driver.frame < targetFrame && countActiveMissiles(driver) > 0) {
      const before = driver.frame
      assertPlayerAlive(driver, `waitForMissilesToSettle(L${driver.currentAreaId})`)
      maintainVitals(driver, 82, 35, tracker)
      const step = Math.min(4, targetFrame - driver.frame)
      if (step <= 0) break
      driver.stepFrames(step, () => countActiveMissiles(driver) === 0 || shouldStopForHellHeal(driver, tracker))
      if (driver.frame === before) driver.stepFrames(1)
    }
    return
  }
  // NM: Wait only while any `UNIT_MISSILE` (`pGame+0x1920`) is actually live, avoiding room-deactivation crashes
  // (`SUNIT_FreeUnit113c` case 3) without wasting frames or freezing under continuous enemy missile fire.
  if (!hasActiveMissiles(driver)) return
  const cap = maxWait !== undefined ? maxWait : tracker.charClass === 1 ? 65 : 20
  const targetFrame = Math.min(driver.maxFrames - 20, driver.frame + cap)
  while (driver.frame < targetFrame && hasActiveMissiles(driver)) {
    maintainVitals(driver, 75, 35, tracker)
    const step = Math.min(4, targetFrame - driver.frame)
    if (step <= 0) break
    driver.stepFrames(step, () => !hasActiveMissiles(driver))
  }
}

function assertPlayerAlive(driver: BotDriver, context: string): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const rvlCount = inv.filter((i) => (i.isBelt || i.isInventory) && (i.code === 'rvl' || i.code === 'rvs')).length
    const hpCount = inv.filter((i) => (i.isBelt || i.isInventory) && POTION_HEAL_CODES.has(i.code) && i.code !== 'rvl' && i.code !== 'rvs').length
    throw new Error(
      `Player died during ${context} (area=L${plr.areaId}, F${driver.frame}, hp=${plr.hp}/${plr.maxHp}, rvl=${rvlCount}, hpPot=${hpCount})`,
    )
  }
}

function countHealPotions(driver: BotDriver): number {
  const items = readPlayerInventoryItems(driver.adapter)
  let count = 0
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if ((it.isBelt || it.isInventory) && (HEAL_TIER_RANK[it.code] ?? 0) >= 3) count += 1
  }
  return count
}

function hasNormalHealPotion(driver: BotDriver): boolean {
  const items = readPlayerInventoryItems(driver.adapter)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isBelt && !it.isInventory) continue
    const rank = HEAL_TIER_RANK[it.code] ?? 0
    if (rank >= 3 && it.code !== 'rvl' && it.code !== 'rvs') return true
  }
  return false
}

function hasRejuvPotion(driver: BotDriver): boolean {
  const items = readPlayerInventoryItems(driver.adapter)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isBelt && !it.isInventory) continue
    if (it.code === 'rvl' || it.code === 'rvs') return true
  }
  return false
}

/**
 * Exact shared predicate for both `maintainVitals` and `walkSafe` / `fightAndKillTarget` `stopWhen`:
 * guarantees `walkSafe` NEVER halts to heal unless `maintainVitals` will actually drink a potion!
 */
function canDrinkHealAtCurrentHp(
  hp: number,
  maxHp: number,
  hasNormal: boolean,
  hasAnyRejuv: boolean,
  normalHpPct = 72,
  rejuvHpPct = 65,
): boolean {
  if (maxHp <= 0 || hp <= 0) return false
  if (hasNormal && hp * 100 < maxHp * normalHpPct) return true
  if (hasAnyRejuv && hp * 100 < maxHp * rejuvHpPct) return true
  return false
}

function townAreaForLevel(levelId: number): number {
  if (levelId <= 39) return 1
  if (levelId <= 74) return 40
  if (levelId <= 102) return 75
  if (levelId <= 108) return 103
  return 109
}

function countNonRejuvHealPotions(driver: BotDriver): number {
  const items = readPlayerInventoryItems(driver.adapter)
  let count = 0
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isBelt && !it.isInventory) continue
    if (POTION_HEAL_CODES.has(it.code) && it.code !== 'rvl' && it.code !== 'rvs' && (HEAL_TIER_RANK[it.code] ?? 0) >= 3) {
      count += 1
    }
  }
  return count
}

function hasTownPortalScroll(driver: BotDriver): boolean {
  const items = readPlayerInventoryItems(driver.adapter)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isInventory) continue
    if (it.code === 'tsc') return true
    if (it.code === 'tbk' && readItemQuantity(driver, it.unitId) > 0) return true
  }
  return false
}

function hasLowDurabilityEquippedGear(driver: BotDriver): boolean {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  const items = readPlayerInventoryItems(driver.adapter)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isEquipped) continue
    let pItem = m.u32((pGame + 0x1720 + ((it.unitId & 0x7f) << 2)) >>> 0) >>> 0
    while (pItem !== 0 && (m.u32((pItem + 0x0c) >>> 0) >>> 0) !== (it.unitId >>> 0)) {
      pItem = m.u32((pItem + 0xe4) >>> 0) >>> 0
    }
    if (pItem === 0) continue
    const maxDur = readUnitStat(m, pItem, 73, 0) | 0
    if (maxDur <= 0) continue
    const dur = readUnitStat(m, pItem, 72, 0) | 0
    if (dur <= 3) return true
  }
  return false
}

function emergencyTownRefillIfOutOfPotions(
  driver: BotDriver,
  tracker: SweepTracker,
  hpPctThreshold = 72,
  minPotionsTrigger = 3,
): boolean {
  if (tracker.inEmergencyRefill) return false
  const area = driver.currentAreaId
  if (ZERO_MONSTER_LEVELS.has(area)) return false
  const isHell = tracker.difficulty === 2
  if (isHell) {
    if (driver.frame - tracker.lastRefillAttemptFrame < 200) return false
    if (!hasTownPortalScroll(driver)) return false
  } else {
    if (countHealPotions(driver) > minPotionsTrigger || budgetLeft(driver, 900) < 700) return false
  }
  const pots = countHealPotions(driver)
  const strongNonRejuv = isHell ? countNonRejuvHealPotions(driver) : pots
  const plr = driver.observePlayer()
  if (plr.maxHp <= 0 || plr.hp <= 0) return false
  const lowDur = isHell && hasLowDurabilityEquippedGear(driver)
  const hellRefillThresh = tracker.charClass === 3 ? 12 : 8
  // Trigger safe town pit-stop BETWEEN fights while holding <= threshold hp5s or when any gear durability <= 3!
  // Never loop-TP solely for a dead merc (in Act 3 L75, Asheara is off-screen so mercDead would loop every 350f!).
  const needRefill = isHell ? strongNonRejuv <= hellRefillThresh || lowDur : pots <= minPotionsTrigger
  if (!needRefill || budgetLeft(driver, 900) < 700) return false
  const effHpThreshold = isHell ? 100 : hpPctThreshold
  if (plr.hp * 100 >= plr.maxHp * effHpThreshold) return false

  // In Hell, avoid opening a proactive TP (`strongNonRejuv > 5`) while enemies stand right on top of us,
  // but when critically low (`strongNonRejuv <= 5`), open TP immediately rather than fighting until `hpPot=0`!
  if (isHell && strongNonRejuv > 5) {
    const closeEnemy = listTargetableHostiles(driver, area).some(
      (m) => chebyshevDist(plr.x, plr.y, m.x, m.y) <= 7,
    )
    if (closeEnemy) return false
  }

  tracker.lastRefillAttemptFrame = driver.frame
  tracker.inEmergencyRefill = true
  try {
    const townArea = townAreaForLevel(area)
    if (!returnToTownViaTp(driver, tracker, townArea, 450)) return false
    // Stay strictly in `townArea` — NEVER change Acts via WP while a Town Portal is open, because
    // Diablo II 1.13c destroys the active Town Portal on Act transitions!
    healAtTownIfNeeded(driver, 99, 95)
    if (isHell) {
      repairAllGearAtTownBlacksmith(driver)
    } else if (
      countHealPotions(driver) < 10 &&
      driver.currentAreaId !== 109 &&
      isPlayerWaypointUnlocked(driver.adapter, 109) &&
      budgetLeft(driver, 800) > 600
    ) {
      if (useWaypointRobust(driver, tracker, 109, 600)) {
        healAtTownIfNeeded(driver, 99, 95)
        refillPotionsAtTownVendor(driver, 16)
        useWaypointRobust(driver, tracker, townArea, 600)
      }
    }
    reviveHellMercInTownIfDead(driver, tracker)
    const targetPots = isHell ? 24 : 16
    refillPotionsAtTownVendor(driver, targetPots, tracker)
    if (driver.currentAreaId === townArea) {
      const hasTpLoaded = () =>
        readActiveUnits(driver.adapter).objects.some(
          (o) => o.levelId === townArea && o.classId === OBJ_TOWN_PORTAL,
        )
      if (!hasTpLoaded()) {
        const tpAnchor =
          townArea === 109
            ? { x: 5113, y: 5058 }
            : townArea === 103
              ? { x: 5045, y: 5038 }
              : townArea === 75
                ? { x: 5155, y: 5060 }
                : townArea === 40
                  ? (() => {
                      const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
                      return l40 !== undefined ? { x: l40.subX + 120, y: l40.subY + 100 } : null
                    })()
                  : getTownWaypointAnchor(driver, townArea)
        if (tpAnchor !== null) {
          walkSafe(driver, tracker, tpAnchor.x, tpAnchor.y, {
            arrivalRadius: 6,
            maxFrames: 250,
            clearBlockers: false,
            context: `walkToTownTpPad(L${townArea})`,
            stopWhen: hasTpLoaded,
          })
        }
      }
      usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, area, 500)
    }
    return driver.currentAreaId === area
  } finally {
    tracker.inEmergencyRefill = false
  }
}

const HEAL_TIER_RANK: Readonly<Record<string, number>> = {
  hp5: 5,
  hp4: 4,
  hp3: 3,
  hp2: 2,
  hp1: 1,
  rvs: 6,
  rvl: 7,
}
const MANA_TIER_RANK: Readonly<Record<string, number>> = {
  mp5: 5,
  mp4: 4,
  mp3: 3,
  mp2: 2,
  mp1: 1,
  rvs: 6,
  rvl: 7,
}

function hasHealPotion(driver: BotDriver, allowRejuv = true): boolean {
  const items = readPlayerInventoryItems(driver.adapter)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isBelt && !it.isInventory) continue
    if (!POTION_HEAL_CODES.has(it.code)) continue
    const isRejuv = it.code === 'rvl' || it.code === 'rvs'
    if (isRejuv && !allowRejuv) continue
    return true
  }
  return false
}

const lastNormalHealFrameByDriver = new WeakMap<BotDriver, number>()
const NORMAL_HEAL_COOLDOWN_FRAMES = 60

function canDrinkNormalHealNow(driver: BotDriver, emergency = false): boolean {
  const last = lastNormalHealFrameByDriver.get(driver)
  const cooldown = emergency ? 10 : NORMAL_HEAL_COOLDOWN_FRAMES
  return last === undefined || driver.frame - last >= cooldown
}

function maintainVitals(
  driver: BotDriver,
  minHpPct = 72,
  minMana = 35,
  tracker?: SweepTracker,
): void {
  if (budgetLeft(driver, 10) <= 0) return
  const plr = driver.observePlayer()
  const isHell = tracker?.difficulty === 2
  const effHpPct = isHell ? Math.max(minHpPct, 82) : minHpPct
  const effRejuvPct = isHell ? 70 : Math.min(minHpPct, 58)
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * effHpPct
  const needRejuvHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * effRejuvPct
  const needMana = plr.mana < minMana && plr.maxMana >= minMana

  // Check Hell Act 2 Mercenary (`classId === 338`) HP BEFORE early-returning on full player vitals!
  const canCheckMerc =
    isHell &&
    tracker !== undefined &&
    tracker.hireAct2Merc &&
    !ZERO_MONSTER_LEVELS.has(plr.areaId) &&
    driver.frame - tracker.lastMercHealFrame >= 55
  const injuredMerc = canCheckMerc
    ? readActiveUnits(driver.adapter).monsters.find(
        (mo) =>
          mo.levelId === plr.areaId &&
          mo.classId === 338 &&
          mo.isFriendly &&
          !mo.isDead &&
          mo.maxHp > 0 &&
          mo.hp * 100 < mo.maxHp * 68,
      )
    : undefined

  if (!needHp && !needMana && injuredMerc === undefined) return

  let items = readPlayerInventoryItems(driver.adapter)

  // Always heal critically low player (<56% HP) first, otherwise keep our Act 2 merc topped up via Shift+Belt hp5!
  if (injuredMerc !== undefined && !needRejuvHp && tracker !== undefined) {
    const mercBeltPot = items
      .filter((it) => it.isBelt && POTION_HEAL_CODES.has(it.code) && it.code !== 'rvl' && it.code !== 'rvs')
      .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))[0]
    if (mercBeltPot !== undefined) {
      tracker.lastMercHealFrame = driver.frame
      driver.sendC2S(encodeUseBeltItem(mercBeltPot.unitId, true))
      driver.stepFrames(2)
      if (!needHp && !needMana) return
      items = items.filter((it) => it.unitId !== mercBeltPot.unitId)
    }
  }

  if (!needHp && !needMana) return

  const charClass = driver.adapter.bridge.m.u32((plr.pUnit + 0x04) >>> 0) >>> 0
  const isMeleeClass = charClass === 3 || charClass === 4
  const needCriticalMana = !isMeleeClass && plr.mana < 15 && plr.maxMana >= minMana

  if (needHp) {
    if (!isHell) {
      const emergencyNormal = needRejuvHp && !hasRejuvPotion(driver)
      const allowNormalNow = canDrinkNormalHealNow(driver, emergencyNormal)
      // Sort across BOTH belt & inventory by tier rank so weak starting `hp1` belt potions NEVER
      // shadow strong `hp4`/`hp5`/`rvl` potions! Rate-limit slow-healing `hp4`/`hp5` (60f cooldown)
      // so `walkSafe` never drains 12 potions in 24 frames on a single scratch; `rvl`/`rvs` have 0 cooldown.
      const usableHeals = items
        .filter((it) => {
          if (!it.isBelt && !it.isInventory) return false
          if (!POTION_HEAL_CODES.has(it.code)) return false
          const isRejuv = it.code === 'rvl' || it.code === 'rvs'
          if (isRejuv) return needRejuvHp
          return allowNormalNow && (HEAL_TIER_RANK[it.code] ?? 0) >= 3
        })
        .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))
      const pot = usableHeals[0]
      if (pot !== undefined) {
        const isRejuv = pot.code === 'rvl' || pot.code === 'rvs'
        if (!isRejuv) lastNormalHealFrameByDriver.set(driver, driver.frame)
        if (pot.isBelt) {
          driver.sendC2S(encodeUseBeltItem(pot.unitId, false))
        } else {
          driver.sendC2S(encodeUseInventoryItem(pot.unitId, plr.x, plr.y))
        }
        driver.stepFrames(2)
        return
      }
    } else {
      if (needRejuvHp) {
        // In Hell, reserve instant-full-heal `rvl`/`rvs` (belt OR inventory) for burst hits <70% HP!
        const beltRejuv = items
          .filter((it) => it.isBelt && (it.code === 'rvl' || it.code === 'rvs'))
          .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))[0]
        if (beltRejuv !== undefined) {
          driver.sendC2S(encodeUseBeltItem(beltRejuv.unitId, false))
          driver.stepFrames(2)
          return
        }
        const invRejuvNow = items
          .filter((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
          .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))[0]
        if (invRejuvNow !== undefined) {
          driver.sendC2S(encodeUseInventoryItem(invRejuvNow.unitId, plr.x, plr.y))
          driver.stepFrames(2)
          return
        }
      }

      const normalCooldownReady =
        tracker === undefined ||
        driver.frame - tracker.lastNormalHealFrame >= 60 ||
        (plr.hp * 100 < plr.maxHp * 65 && driver.frame - tracker.lastNormalHealFrame >= 16) ||
        (!hasRejuvPotion(driver) &&
          plr.hp * 100 < plr.maxHp * 55 &&
          driver.frame - tracker.lastNormalHealFrame >= 10)

      if (normalCooldownReady) {
        const beltHeals = items
          .filter((it) => it.isBelt && POTION_HEAL_CODES.has(it.code) && (needRejuvHp || (it.code !== 'rvl' && it.code !== 'rvs')))
          .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))
        if (beltHeals.length > 0) {
          const chosen = beltHeals[0]!
          if (tracker !== undefined && chosen.code !== 'rvl' && chosen.code !== 'rvs') {
            tracker.lastNormalHealFrame = driver.frame
          }
          driver.sendC2S(encodeUseBeltItem(chosen.unitId, false))
          driver.stepFrames(2)
          return
        }
        const invNormalHp = items
          .filter((it) => it.isInventory && POTION_HEAL_CODES.has(it.code) && it.code !== 'rvl' && it.code !== 'rvs')
          .sort((a, b) => (HEAL_TIER_RANK[b.code] ?? 0) - (HEAL_TIER_RANK[a.code] ?? 0))[0]
        const invRejuv = needRejuvHp
          ? items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
          : undefined
        const pot = invNormalHp ?? invRejuv
        if (pot !== undefined) {
          if (tracker !== undefined && pot.code !== 'rvl' && pot.code !== 'rvs') {
            tracker.lastNormalHealFrame = driver.frame
          }
          driver.sendC2S(encodeUseInventoryItem(pot.unitId, plr.x, plr.y))
          driver.stepFrames(2)
          return
        }
      }
    }
  }

  if (needMana) {
    const beltMana = items
      .filter((it) => it.isBelt && POTION_MANA_CODES.has(it.code) && (needCriticalMana || (it.code !== 'rvl' && it.code !== 'rvs')))
      .sort((a, b) => (MANA_TIER_RANK[b.code] ?? 0) - (MANA_TIER_RANK[a.code] ?? 0))
    if (beltMana.length > 0) {
      driver.sendC2S(encodeUseBeltItem(beltMana[0]!.unitId, false))
      driver.stepFrames(2)
      return
    }
    const invNormalMp = items
      .filter((it) => it.isInventory && POTION_MANA_CODES.has(it.code) && it.code !== 'rvl' && it.code !== 'rvs')
      .sort((a, b) => (MANA_TIER_RANK[b.code] ?? 0) - (MANA_TIER_RANK[a.code] ?? 0))[0]
    const invRejuv = needCriticalMana
      ? items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
      : undefined
    const pot = invNormalMp ?? invRejuv
    if (pot !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(pot.unitId, plr.x, plr.y))
      driver.stepFrames(2)
    }
  }
}

const TOWN_MERC_NPC_BY_AREA: Readonly<Record<number, number>> = {
  1: 150, // Kashya
  40: 198, // Greiz
  75: 252, // Asheara
  103: 367, // Tyrael
  109: 515, // Qual-Kehk
}

function hasAliveAct2Merc(driver: BotDriver): boolean {
  return readActiveUnits(driver.adapter).monsters.some(
    (mo) => mo.classId === 338 && mo.isFriendly && !mo.isDead && mo.hp > 0,
  )
}

const TOWN_BLACKSMITH_BY_AREA: Readonly<Record<number, number>> = {
  1: 154, // Charsi
  40: 178, // Fara (healer + blacksmith right beside L40 plaza!)
  103: 257, // Halbu
  109: 511, // Larzuk
}

function repairAllGearAtTownBlacksmith(driver: BotDriver): void {
  if (budgetLeft(driver, 300) < 180) return
  const area = driver.currentAreaId
  const smithCid = TOWN_BLACKSMITH_BY_AREA[area]
  if (smithCid === undefined) return
  const isLoaded = readActiveUnits(driver.adapter).npcs.some(
    (n) => n.levelId === area && n.classId === smithCid,
  )
  // Always repair at Fara (L40), Larzuk (L109), or any already-loaded blacksmith so Shako/armor never breaks!
  if (!isLoaded && area !== 40 && area !== 109) return
  const opened = driver.talkToNpc(smithCid, {
    menuOption: C2S_NPC_MENU_TRADE,
    closeAfter: false,
    maxFrames: Math.min(220, budgetLeft(driver, 40)),
  })
  if (!opened) return
  const pNow = driver.observePlayer()
  const npcUid = pNow.interactUnitId
  try {
    if (npcUid !== 0 && budgetLeft(driver, 20) >= 6) {
      driver.sendC2S(encodeNpcRepairAll(npcUid))
      driver.stepFrames(4)
    }
  } finally {
    const pEnd = driver.observePlayer()
    if (pEnd.isInteracting && pEnd.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pEnd.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }
}

function reviveHellMercInTownIfDead(driver: BotDriver, tracker: SweepTracker): boolean {
  if (tracker.difficulty !== 2 || !tracker.hireAct2Merc) return false
  if (budgetLeft(driver, 400) < 250) return false
  if (hasAliveAct2Merc(driver)) return true

  const area = driver.currentAreaId
  const npcCid = TOWN_MERC_NPC_BY_AREA[area]
  if (npcCid === undefined) return false

  // Only walk to the local merc NPC if already loaded in this town (avoids wandering across Act 3/5),
  // except L40 Greiz / L103 Tyrael / L1 Kashya which are right beside the WP/plaza.
  const isLoaded = readActiveUnits(driver.adapter).npcs.some(
    (n) => n.levelId === area && n.classId === npcCid,
  )
  if (!isLoaded && area !== 40 && area !== 1 && area !== 103) return false

  const opened = driver.talkToNpc(npcCid, {
    closeAfter: false,
    maxFrames: Math.min(280, budgetLeft(driver, 40)),
  })
  if (!opened) return false
  const pNow = driver.observePlayer()
  const npcUid = pNow.interactUnitId
  try {
    if (npcUid === 0) return false
    driver.sendC2S(encodeMercRevive(npcUid))
    driver.stepFrames(6)
    return hasAliveAct2Merc(driver)
  } finally {
    const pEnd = driver.observePlayer()
    if (pEnd.isInteracting && pEnd.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pEnd.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }
}

const MERC_WEP_CODES: ReadonlySet<string> = new Set([
  'spr', 'tri', 'brn', 'spt', 'pik', 'bar', 'vou', 'scy', 'pax', 'hal', 'wsc',
  '9sr', '9tr', '9br', '9st', '9p9', '9b7', '9vo', '9s8', '9pa', '9h9', '9wc',
  '7sr', '7tr', '7br', '7st', '7b7', '7vo', '7pa', '7h7',
])
const MERC_ARM_CODES: ReadonlySet<string> = new Set([
  'qui', 'lea', 'hla', 'stu', 'rng', 'scl', 'chn', 'brs', 'spl', 'plt', 'fld', 'gth', 'ful', 'aar', 'ltp',
  'xui', 'xea', 'xla', 'xtu', 'xng', 'xcl', 'xhn', 'xrs', 'xpl', 'xlt', 'xld', 'xth', 'xul', 'xtp',
  'uui', 'uea', 'ula', 'utu', 'ung', 'ucl', 'uhn', 'urs', 'upl', 'ult', 'utp',
])
const MERC_HELM_CODES: ReadonlySet<string> = new Set([
  'cap', 'skp', 'hlm', 'fhl', 'ghm', 'crn', 'msk', 'bhm',
  'xap', 'xkp', 'xlm', 'xhl', 'xhm', 'xrn', 'xsk', 'xh9',
  'uap', 'ukp', 'ulm', 'uhl', 'uhm', 'urn', 'usk', 'uh9',
])

/**
 * Equip our Hell Act 2 Desert Mercenary (`classId === 338`) with Larzuk's best Spear/Polearm,
 * Body Armor, and Helm in Harrogath (`L109`) via `C2S 0x61` (`encodeMercItemAction`) so he deals
 * ~600+ damage and tanks Hell packs reliably (verified real-DLL zero-divergence!).
 */
function equipHellAct2MercAtLarzuk(driver: BotDriver, tracker: SweepTracker): void {
  if (tracker.difficulty !== 2 || !tracker.hireAct2Merc) return
  if (!hasAliveAct2Merc(driver) || budgetLeft(driver, 1_500) < 600) return
  if (driver.currentAreaId !== 109) {
    if (!isPlayerWaypointUnlocked(driver.adapter, 109)) return
    if (!useWaypointRobust(driver, tracker, 109, 800) || driver.currentAreaId !== 109) return
  }

  const opened = driver.talkToNpc(511, {
    menuOption: C2S_NPC_MENU_TRADE,
    closeAfter: false,
    maxFrames: Math.min(300, budgetLeft(driver, 40)),
  })
  if (!opened) return

  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  const larzukUid = driver.observePlayer().interactUnitId
  let boughtWepId = 0
  let boughtArmId = 0
  let boughtHelmId = 0
  try {
    if (larzukUid === 0) return
    // Repair all starting gear (`uap 11/12`, `ulc 8/12`, `zlb 8/22`, `xkp 9/18`) while already at Larzuk!
    driver.sendC2S(encodeNpcRepairAll(larzukUid))
    driver.stepFrames(4)
    let pNpc = m.u32((pGame + 0x1320 + ((larzukUid & 0x7f) << 2)) >>> 0) >>> 0
    while (pNpc !== 0 && (m.u32((pNpc + 0x0c) >>> 0) >>> 0) !== (larzukUid >>> 0)) {
      pNpc = m.u32((pNpc + 0xe4) >>> 0) >>> 0
    }
    const pInv = pNpc !== 0 ? (m.u32((pNpc + 0x60) >>> 0) >>> 0) : 0
    if (pInv === 0) return

    let bestWep: { uid: number; maxD: number } | null = null
    let bestArm: { uid: number; def: number } | null = null
    let bestHelm: { uid: number; def: number } | null = null
    let pCur = m.u32((pInv + 0x0c) >>> 0) >>> 0
    let guard = 0
    while (pCur !== 0 && guard++ < 400) {
      if ((m.u32(pCur) >>> 0) === 4) {
        const cid = m.u32((pCur + 0x04) >>> 0) >>> 0
        const uid = m.u32((pCur + 0x0c) >>> 0) >>> 0
        const code = readItemCode(m, cid).trim()
        const maxD = readUnitStat(m, pCur, 24, 0)
        const def = readUnitStat(m, pCur, 31, 0)
        if (MERC_WEP_CODES.has(code) && (bestWep === null || maxD > bestWep.maxD)) {
          bestWep = { uid, maxD }
        } else if (MERC_ARM_CODES.has(code) && (bestArm === null || def > bestArm.def)) {
          bestArm = { uid, def }
        } else if (MERC_HELM_CODES.has(code) && (bestHelm === null || def > bestHelm.def)) {
          bestHelm = { uid, def }
        }
      }
      const pData = m.u32((pCur + 0x14) >>> 0) >>> 0
      if (pData === 0) break
      pCur = m.u32((pData + 0x64) >>> 0) >>> 0
    }

    const seenIds = new Set(readPlayerInventoryItems(driver.adapter).map((i) => i.unitId))
    const buyOne = (storeUid: number): number => {
      driver.sendC2S(encodeNpcBuyItem(larzukUid, storeUid))
      driver.stepFrames(4)
      const fresh = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && !seenIds.has(i.unitId),
      )
      if (fresh !== undefined) {
        seenIds.add(fresh.unitId)
        return fresh.unitId
      }
      return 0
    }
    if (bestWep !== null) boughtWepId = buyOne(bestWep.uid)
    if (bestArm !== null) boughtArmId = buyOne(bestArm.uid)
    if (bestHelm !== null) boughtHelmId = buyOne(bestHelm.uid)
  } finally {
    const pEnd = driver.observePlayer()
    if (pEnd.isInteracting && pEnd.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pEnd.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }

  for (const [itemId, bodyLoc] of [
    [boughtWepId, 4],
    [boughtArmId, 3],
    [boughtHelmId, 1],
  ] as const) {
    if (itemId === 0 || budgetLeft(driver, 20) < 10) continue
    driver.sendC2S(encodePickupInventoryToCursor(itemId))
    driver.stepFrames(2)
    driver.sendC2S(encodeMercItemAction(bodyLoc))
    driver.stepFrames(3)
  }
}

function hireHellAct2MercAtGreiz(driver: BotDriver, tracker: SweepTracker): boolean {
  if (!isPlayerWaypointUnlocked(driver.adapter, 40) && driver.currentAreaId !== 40) return false
  if (driver.currentAreaId !== 40) {
    if (!useWaypointRobust(driver, tracker, 40, 800) || driver.currentAreaId !== 40) return false
  }
  const opened = driver.talkToNpc(198, {
    menuOption: C2S_NPC_MENU_HIRE,
    closeAfter: false,
    maxFrames: Math.min(350, budgetLeft(driver, 60)),
  })
  if (!opened) return false
  const pNow = driver.observePlayer()
  const npcUid = pNow.interactUnitId
  try {
    if (npcUid === 0) return false
    const m = driver.adapter.bridge.m
    const pNpcCtrl = m.u32((driver.adapter.bridge.pGame + 0x1d24) >>> 0) >>> 0
    const pTable = pNpcCtrl !== 0 ? (m.u32((pNpcCtrl + 4) >>> 0) >>> 0) : 0
    let hireId = 0
    for (let idx = 0; idx < 64 && pTable !== 0 && hireId === 0; idx++) {
      const pSlot = (pTable + idx * 0x44) >>> 0
      if ((m.u32(pSlot) >>> 0) === 198) {
        const pArr = m.u32((pSlot + 0x10) >>> 0) >>> 0
        for (let j = 0; j < 20 && pArr !== 0; j++) {
          const entry = (pArr + j * 0x10) >>> 0
          const id = m.u16(entry)
          const hired = m.u32((entry + 8) >>> 0)
          if (id !== 0 && hired === 0) {
            hireId = id
            break
          }
        }
      }
    }
    if (hireId === 0) return false
    driver.sendC2S(encodeHireMercenary(npcUid, hireId))
    driver.stepFrames(6)
    return readActiveUnits(driver.adapter).monsters.some(
      (mo) => mo.classId === 338 && mo.isFriendly && !mo.isDead,
    )
  } finally {
    const pEnd = driver.observePlayer()
    if (pEnd.isInteracting && pEnd.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pEnd.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }
}

const TOWN_HEALER_CLASS_BY_AREA: Readonly<Record<number, number>> = {
  1: 148, // Akara
  40: 178, // Fara
  75: 255, // Ormus
  103: 405, // Jamella
  109: 513, // Malah
}

const TOWN_POTION_VENDOR_BY_AREA: Readonly<Record<number, number>> = {
  1: 148, // Akara (hp5/mp5/tsc)
  40: 177, // Drognan (hp5/mp5/tsc right in Lut Gholein — no Act-hop needed!)
  75: 255, // Ormus (hp5/mp5/tsc)
  103: 405, // Jamella (hp5/mp5/tsc)
  109: 513, // Malah (hp5/mp5/tsc right beside L109 WP!)
}

const BUY_HEAL_POTION_PRIORITY: readonly string[] = ['hp5', 'hp4', 'hp3', 'hp2', 'hp1']

function readNpcStorePotionGuid(
  driver: BotDriver,
  npcUnitId: number,
  priorityCodes: readonly string[],
): number | null {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pNpc = m.u32((pGame + 0x1320 + ((npcUnitId & 0x7f) << 2)) >>> 0) >>> 0
  while (pNpc !== 0 && (m.u32((pNpc + 0x0c) >>> 0) >>> 0) !== (npcUnitId >>> 0)) {
    pNpc = m.u32((pNpc + 0xe4) >>> 0) >>> 0
  }
  if (pNpc === 0) return null
  const pInv = m.u32((pNpc + 0x60) >>> 0) >>> 0
  if (pInv === 0 || (m.u32(pInv) >>> 0) !== 0x01020304) return null

  const foundByCode = new Map<string, number>()
  let pCur = m.u32((pInv + 0x0c) >>> 0) >>> 0
  let guard = 0
  while (pCur !== 0 && guard++ < 512) {
    if ((m.u32(pCur) >>> 0) === 4) {
      const cid = m.u32((pCur + 0x04) >>> 0) >>> 0
      const uid = m.u32((pCur + 0x0c) >>> 0) >>> 0
      const code = readItemCode(m, cid).trim()
      if (!foundByCode.has(code)) foundByCode.set(code, uid)
    }
    const pData = m.u32((pCur + 0x14) >>> 0) >>> 0
    if (pData === 0) break
    pCur = m.u32((pData + 0x64) >>> 0) >>> 0
  }

  for (let i = 0; i < priorityCodes.length; i++) {
    const uid = foundByCode.get(priorityCodes[i]!)
    if (uid !== undefined) return uid
  }
  return null
}

function walkToTownNpcIfUnloaded(driver: BotDriver, area: number, npcCid: number): void {
  const isLoaded = () =>
    readActiveUnits(driver.adapter).npcs.some((n) => n.levelId === area && n.classId === npcCid)
  if (isLoaded()) return
  const anchor =
    area === 40
      ? getTownWaypointAnchor(driver, 40)
      : area === 109
        ? { x: 5082, y: 5030 }
        : getTownWaypointAnchor(driver, area)
  if (anchor !== null && budgetLeft(driver, 40) > 80) {
    driver.walkTo(anchor.x, anchor.y, {
      arrivalRadius: 6,
      maxFrames: Math.min(300, budgetLeft(driver, 40)),
      engageBlockingMonsters: false,
      stopWhen: isLoaded,
    })
  }
}

function refillPotionsAtTownVendor(
  driver: BotDriver,
  minPotions = 14,
  tracker?: SweepTracker,
): void {
  const isHellRefill = minPotions >= 20
  const area = driver.currentAreaId
  const vendorCid = TOWN_POTION_VENDOR_BY_AREA[area]
  if (vendorCid === undefined) return

  // In Hell, clear any weak starting `hp1`/`hp2` potions from the belt BEFORE `shiftFill` `hp5`,
  // so all 16 belt slots fill with `hp5` Super Healing Potions instead of leaving 4 slots wasted!
  if (isHellRefill && budgetLeft(driver, 60) >= 160) {
    const weakBeltPots = readPlayerInventoryItems(driver.adapter).filter(
      (it) => it.isBelt && (it.code === 'hp1' || it.code === 'hp2'),
    )
    for (let i = 0; i < weakBeltPots.length && budgetLeft(driver, 40) >= 6; i++) {
      driver.sendC2S(encodeUseBeltItem(weakBeltPots[i]!.unitId, false))
      driver.stepFrames(2)
    }
  }

  const invItems = readPlayerInventoryItems(driver.adapter)
  const strongPots = invItems.filter(
    (it) =>
      (it.isBelt || it.isInventory) &&
      it.code !== 'rvl' &&
      it.code !== 'rvs' &&
      (HEAL_TIER_RANK[it.code] ?? 0) >= 3,
  ).length
  const tbkInit = invItems.find((i) => i.isInventory && i.code === 'tbk')
  const needTbkRefill = tbkInit !== undefined && readItemQuantity(driver, tbkInit.unitId) < 10
  const vendorHasResistPots = vendorCid === 148 || vendorCid === 405 || vendorCid === 513
  const needResistBuffs =
    isHellRefill &&
    vendorHasResistPots &&
    tracker !== undefined &&
    (tracker.lastResistBuffFrame < 0 || driver.frame - tracker.lastResistBuffFrame >= 3_000)
  if ((strongPots >= minPotions && !needTbkRefill && !needResistBuffs) || budgetLeft(driver, 60) < 160) {
    return
  }

  walkToTownNpcIfUnloaded(driver, area, vendorCid)
  const opened = driver.talkToNpc(vendorCid, {
    menuOption: C2S_NPC_MENU_TRADE,
    closeAfter: false,
    maxFrames: Math.min(240, budgetLeft(driver, 40)),
  })
  if (!opened) return

  const plr = driver.observePlayer()
  const npcUid = plr.interactUnitId
  let boughtResistPots = false
  try {
    if (npcUid !== 0 && budgetLeft(driver, 25) >= 12) {
      const potUid = readNpcStorePotionGuid(driver, npcUid, BUY_HEAL_POTION_PRIORITY)
      if (potUid !== null) {
        driver.sendC2S(encodeNpcBuyItem(npcUid, potUid, { shiftFill: true }))
        driver.stepFrames(4)
        const maxExtra =
          tracker?.charClass === 4
            ? 4
            : minPotions > 16
              ? Math.min(8, minPotions - 16)
              : 4
        for (
          let extra = 0;
          extra < maxExtra && countNonRejuvHealPotions(driver) < minPotions && budgetLeft(driver, 25) >= 6;
          extra++
        ) {
          const nextPotUid = readNpcStorePotionGuid(driver, npcUid, BUY_HEAL_POTION_PRIORITY)
          if (nextPotUid === null) break
          driver.sendC2S(encodeNpcBuyItem(npcUid, nextPotUid))
          driver.stepFrames(3)
        }
      }
      // Also top up Tome of Town Portal (`tbk`) back to 20/20 scrolls via `shiftFill` on `tsc`!
      const tbk = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'tbk')
      if (tbk !== undefined && readItemQuantity(driver, tbk.unitId) < 14 && budgetLeft(driver, 25) >= 8) {
        const tscUid = readNpcStorePotionGuid(driver, npcUid, ['tsc'])
        if (tscUid !== null) {
          driver.sendC2S(encodeNpcBuyItem(npcUid, tscUid, { shiftFill: true }))
          driver.stepFrames(4)
        }
      }
      // In Hell, buy 6x Thawing (`wms`: +50% Cold Res, +10% Max Cold) and 6x Antidote (`yps`: +50% Poison Res,
      // +10% Max Poison) stacking for 180s (4,500 frames) — verified zero-divergence vs real 1.13c DLL!
      if (needResistBuffs && budgetLeft(driver, 40) >= 60) {
        const tables = driver.adapter.bridge.tables
        const getSize = (code: string) => {
          const meta = tables.getItemBaseMeta(code.trim())
          return { invWidth: meta?.invWidth ?? 1, invHeight: meta?.invHeight ?? 1 }
        }
        for (const rCode of ['wms', 'yps'] as const) {
          for (let k = 0; k < 6 && budgetLeft(driver, 30) >= 12; k++) {
            const curInv = readPlayerInventoryItems(driver.adapter)
            if (findFreeInventoryGridSlot(curInv, rCode, getSize) === null) break
            const rUid = readNpcStorePotionGuid(driver, npcUid, [rCode])
            if (rUid === null) break
            driver.sendC2S(encodeNpcBuyItem(npcUid, rUid))
            driver.stepFrames(2)
            boughtResistPots = true
          }
        }
      }
    }
  } finally {
    const pNow = driver.observePlayer()
    if (pNow.isInteracting && pNow.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pNow.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }

  if (boughtResistPots && tracker !== undefined) {
    const pDrink = driver.observePlayer()
    const resistItems = readPlayerInventoryItems(driver.adapter).filter(
      (it) => it.isInventory && (it.code === 'wms' || it.code === 'yps'),
    )
    for (let i = 0; i < resistItems.length && budgetLeft(driver, 20) >= 4; i++) {
      driver.sendC2S(encodeUseInventoryItem(resistItems[i]!.unitId, pDrink.x, pDrink.y))
      driver.stepFrames(2)
    }
    tracker.lastResistBuffFrame = driver.frame
  }
}

function drinkResistPotionsAtLysanderInL40(driver: BotDriver, tracker: SweepTracker): void {
  if (tracker.difficulty !== 2 || driver.currentAreaId !== 40) return
  if (budgetLeft(driver, 250) < 180) return
  walkToTownNpcIfUnloaded(driver, 40, 202)
  const opened = driver.talkToNpc(202, {
    menuOption: C2S_NPC_MENU_TRADE,
    closeAfter: false,
    maxFrames: Math.min(240, budgetLeft(driver, 40)),
  })
  if (!opened) return
  const npcUid = driver.observePlayer().interactUnitId
  let bought = false
  try {
    if (npcUid !== 0) {
      const tables = driver.adapter.bridge.tables
      const getSize = (code: string) => {
        const meta = tables.getItemBaseMeta(code.trim())
        return { invWidth: meta?.invWidth ?? 1, invHeight: meta?.invHeight ?? 1 }
      }
      for (const rCode of ['wms', 'yps'] as const) {
        for (let k = 0; k < 6 && budgetLeft(driver, 30) >= 12; k++) {
          const curInv = readPlayerInventoryItems(driver.adapter)
          if (findFreeInventoryGridSlot(curInv, rCode, getSize) === null) break
          const rUid = readNpcStorePotionGuid(driver, npcUid, [rCode])
          if (rUid === null) break
          driver.sendC2S(encodeNpcBuyItem(npcUid, rUid))
          driver.stepFrames(2)
          bought = true
        }
      }
    }
  } finally {
    const pEnd = driver.observePlayer()
    if (pEnd.isInteracting && pEnd.interactUnitId !== 0 && budgetLeft(driver, 10) >= 3) {
      driver.sendC2S(encodeNpcCancel(pEnd.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
  }
  if (bought) {
    const pDrink = driver.observePlayer()
    const resistItems = readPlayerInventoryItems(driver.adapter).filter(
      (it) => it.isInventory && (it.code === 'wms' || it.code === 'yps'),
    )
    for (let i = 0; i < resistItems.length && budgetLeft(driver, 20) >= 4; i++) {
      driver.sendC2S(encodeUseInventoryItem(resistItems[i]!.unitId, pDrink.x, pDrink.y))
      driver.stepFrames(2)
    }
    tracker.lastResistBuffFrame = driver.frame
  }
}

function healAtTownIfNeeded(driver: BotDriver, minHpPct = 90, minManaPct = 75): void {
  const area = driver.currentAreaId
  const healerCid = TOWN_HEALER_CLASS_BY_AREA[area]
  if (healerCid === undefined || budgetLeft(driver, 40) < 120) return
  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.maxMana > 0 && plr.mana * 100 < plr.maxMana * minManaPct
  if (needHp || needMana) {
    walkToTownNpcIfUnloaded(driver, area, healerCid)
    driver.talkToNpc(healerCid, { maxFrames: Math.min(260, budgetLeft(driver, 30)) })
  }
  refillPotionsAtTownVendor(driver, 14)
}

function ensureClassBuffs(driver: BotDriver, tracker: SweepTracker, force = false): void {
  if (budgetLeft(driver, 40) < 30) return
  const area = driver.currentAreaId
  if (ZERO_MONSTER_LEVELS.has(area)) return

  const elapsed = driver.frame - tracker.buffedAtFrame
  const isHell = tracker.difficulty === 2
  const buffInterval = isHell
    ? tracker.charClass === 2
      ? 120
      : tracker.charClass === 5
        ? 350
        : 1_800
    : 600
  const needGeneralBuff = force || tracker.buffedAtFrame === 0 || elapsed >= buffInterval
  const plr = driver.observePlayer()
  const learned = new Set(plr.learnedSkills.filter((s) => s.level > 0).map((s) => s.skillId))
  const hasFriendlyPet = isHell
    ? readActiveUnits(driver.adapter).monsters.some(
        (m) => m.levelId === area && m.isFriendly && !m.isDead && !m.isNpc && m.classId !== 338,
      )
    : true
  const wantPetSummon =
    isHell &&
    !hasFriendlyPet &&
    plr.mana >= 30 &&
    driver.frame - tracker.lastPetSummonFrame >= 120 &&
    (tracker.charClass === 2 || tracker.charClass === 5 || tracker.charClass === 6)

  if (needGeneralBuff || wantPetSummon) {
    if (tracker.charClass === 1 && learned.has(40)) {
      driver.selectSkill('right', 40) // Frozen Armor
      driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
      driver.stepFrames(10)
    } else if (tracker.charClass === 2) {
      if (needGeneralBuff && learned.has(68)) {
        driver.selectSkill('right', 68) // Bone Armor
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(10)
      }
      // Note: Skip summoning Clay Golem (75 / class 289) in Hell when Act 2 Merc is hired — `class 289`
      // takes 4x damage in Kernel vs Oracle (`k9-diff-hell-g2-sweep F8826`, tracked in #2228).
      if ((!isHell || !tracker.hireAct2Merc) && wantPetSummon && learned.has(75)) {
        tracker.lastPetSummonFrame = driver.frame
        driver.selectSkill('right', 75) // Clay Golem tank
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(12)
      }
    } else if (tracker.charClass === 3) {
      if (learned.has(117)) {
        driver.selectSkill('right', 117) // Holy Shield
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(12)
      }
      if (tracker.difficulty === 1) {
        if (learned.has(115)) {
          driver.selectSkill('right', 115) // Vigor aura (avoids Concentration+Hammer src/server divergence)
        }
      } else if (isHell && learned.has(122)) {
        driver.selectSkill('right', 122) // Fanaticism aura (avoids Hammer+Conc ED mismatch)
      } else if (learned.has(113)) {
        driver.selectSkill('right', 113) // Concentration aura
      }
    } else if (tracker.charClass === 4) {
      for (const shoutId of [155, 149, 138] as const) {
        if (!learned.has(shoutId)) continue
        driver.selectSkill('right', shoutId)
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(12)
      }
    } else if (tracker.charClass === 5) {
      if (needGeneralBuff && learned.has(235)) {
        driver.selectSkill('right', 235) // Cyclone Armor
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(12)
      }
      // Note: Skip summoning Oak Sage (226 / class 424) in NM (`src/server/` pet-targeting divergence at L29)
      // and in Hell when Act 2 Merc is hired (tracked in #2226).
      if (
        tracker.difficulty !== 1 &&
        (!isHell || !tracker.hireAct2Merc) &&
        (needGeneralBuff || wantPetSummon) &&
        learned.has(226)
      ) {
        tracker.lastPetSummonFrame = driver.frame
        driver.selectSkill('right', 226) // Oak Sage
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(12)
      }
    } else if (tracker.charClass === 6) {
      if (needGeneralBuff && learned.has(258)) {
        driver.selectSkill('right', 258) // Burst of Speed
        driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
        driver.stepFrames(10)
      }
      // Note: Do not summon Shadow Master (279) in Hell — its Mind Blast stun (`state 21`) triggers
      // a 1-frame `MONMODE_GETHIT` duration divergence on stunned monsters (tracked in #2222).
    }
    if (needGeneralBuff) tracker.buffedAtFrame = driver.frame
  }

  // Druid Hurricane lasts ~10-20s (250-500f); refresh periodically for passive Cold AoE.
  if (
    tracker.charClass === 5 &&
    learned.has(250) &&
    (tracker.hurricaneAtFrame === 0 || driver.frame - tracker.hurricaneAtFrame >= 300)
  ) {
    const pNow = driver.observePlayer()
    driver.selectSkill('right', 250)
    driver.sendC2S(encodeRightSkillOnLocation(pNow.x, pNow.y))
    tracker.castSkills.add(250)
    driver.stepFrames(12)
    tracker.hurricaneAtFrame = driver.frame
  }

  // Hell Assassin Cloak of Shadows (264): blinds nearby Hell packs (Cows, Dolls, Fetishes) for ~8s!
  if (
    isHell &&
    tracker.charClass === 6 &&
    learned.has(264) &&
    plr.mana >= 18 &&
    driver.frame - tracker.lastCloakFrame >= 200
  ) {
    const nearbyHostile = listTargetableHostiles(driver, area).some(
      (m) => chebyshevDist(plr.x, plr.y, m.x, m.y) <= 22,
    )
    if (nearbyHostile) {
      tracker.lastCloakFrame = driver.frame
      driver.selectSkill('right', 264)
      driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
      driver.stepFrames(10)
    }
  }
}

function listTargetableHostiles(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  const avoidScarabFirst = (areaId >= 62 && areaId <= 64) || (areaId >= 66 && areaId <= 72)
  return readActiveUnits(driver.adapter)
    .monsters.filter(
      (m) =>
        m.levelId === areaId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        m.hp > 0 &&
        !UNKILLABLE_OR_SKIP_MONSTERS.has(m.classId),
    )
    .sort((a, b) => {
      if (avoidScarabFirst) {
        const aScarab = a.classId >= 91 && a.classId <= 95 ? 1 : 0
        const bScarab = b.classId >= 91 && b.classId <= 95 ? 1 : 0
        if (aScarab !== bScarab) return aScarab - bScarab
      }
      return distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId
    })
}

interface AttackChoice {
  readonly hand: 'left' | 'right'
  readonly skillId: number
  readonly mode: 'unit' | 'loc' | 'self-loc'
  readonly maxRange: number
  readonly waitFrames: number
  readonly needsLos: boolean
  readonly rightAuraId?: number | undefined
}

function chooseAttackSkill(
  driver: BotDriver,
  tracker: SweepTracker,
  mon: ObservedMonster,
  volleyIndex: number,
  stalledVolleys: number,
): AttackChoice {
  const physRes = readMonsterResist(driver, mon.unitId, STAT_DAMAGERESIST)
  const magicRes = readMonsterResist(driver, mon.unitId, STAT_MAGICRESIST)
  const fireRes = readMonsterResist(driver, mon.unitId, STAT_FIRERESIST)
  const lightRes = readMonsterResist(driver, mon.unitId, STAT_LIGHTRESIST)
  const coldRes = readMonsterResist(driver, mon.unitId, STAT_COLDRESIST)
  const poisonRes = readMonsterResist(driver, mon.unitId, STAT_POISONRESIST)

  const plr = driver.observePlayer()
  const learned = new Set(plr.learnedSkills.filter((s) => s.level > 0).map((s) => s.skillId))

  switch (tracker.charClass) {
    case 0: {
      // Amazon (Bow): Freezing Arrow (Cold) -> Exploding Arrow (Lv20 Fire, 11f, zero delay!) in Hell
      // (or Immolation Arrow in NM) -> Strafe (Phys) -> Magic Arrow (0-ammo fallback).
      const inv = readPlayerInventoryItems(driver.adapter)
      const equippedQuiver = inv.find((it) => it.isEquipped && it.code === 'aqv')
      const hasArrows =
        equippedQuiver !== undefined && readItemQuantity(driver, equippedQuiver.unitId) > 2
      if (!hasArrows) {
        return { hand: 'right', skillId: 6, mode: 'unit', maxRange: 14, waitFrames: 12, needsLos: true }
      }
      if (coldRes < 100 && stalledVolleys < 2 && learned.has(31)) {
        return { hand: 'right', skillId: 31, mode: 'unit', maxRange: 14, waitFrames: 12, needsLos: true }
      }
      if (tracker.difficulty === 2 && fireRes < 100 && stalledVolleys < 4 && learned.has(16)) {
        return { hand: 'right', skillId: 16, mode: 'unit', maxRange: 14, waitFrames: 11, needsLos: true }
      }
      if (fireRes < 100 && stalledVolleys < 4 && learned.has(27)) {
        return { hand: 'right', skillId: 27, mode: 'loc', maxRange: 13, waitFrames: 26, needsLos: true }
      }
      if (physRes < 100 && learned.has(26)) {
        return { hand: 'right', skillId: 26, mode: 'unit', maxRange: 13, waitFrames: 18, needsLos: true }
      }
      return { hand: 'right', skillId: 6, mode: 'unit', maxRange: 14, waitFrames: 12, needsLos: true }
    }

    case 1: {
      // In Hell, open close-range (`<= 9`) non-Cold-Immune encounters with Glacial Spike (55) to freeze the
      // melee pack solid with 1 single missile, then melt with fast Fire Ball (47) (12f, 1 missile -> NO 65f
      // Frozen Orb Teleport lockout!), switching to Frozen Orb (64) vs Fire Immunes!
      if (tracker.difficulty === 2) {
        if (
          volleyIndex === 0 &&
          coldRes < 100 &&
          learned.has(55) &&
          chebyshevDist(plr.x, plr.y, mon.x, mon.y) <= 9
        ) {
          return { hand: 'right', skillId: 55, mode: 'unit', maxRange: 12, waitFrames: 12, needsLos: true }
        }
        if (fireRes < 100 && stalledVolleys < 2 && learned.has(47)) {
          return { hand: 'right', skillId: 47, mode: 'unit', maxRange: 14, waitFrames: 12, needsLos: true }
        }
        if (coldRes < 100 && learned.has(64)) {
          return { hand: 'right', skillId: 64, mode: 'loc', maxRange: 14, waitFrames: 25, needsLos: true }
        }
        return { hand: 'right', skillId: 47, mode: 'unit', maxRange: 14, waitFrames: 12, needsLos: true }
      }
      // Sorceress (NM): Static Field opener on high-HP targets, then fast Fire Ball (12f) / Frozen Orb anti-immune.
      if (volleyIndex === 0 && mon.maxHp > 600 && lightRes < 100 && learned.has(42)) {
        return { hand: 'right', skillId: 42, mode: 'loc', maxRange: 9, waitFrames: 11, needsLos: false }
      }
      if (fireRes < 100 && stalledVolleys < 2 && learned.has(47)) {
        return { hand: 'right', skillId: 47, mode: 'unit', maxRange: 13, waitFrames: 12, needsLos: true }
      }
      if (coldRes < 100 && learned.has(64)) {
        return { hand: 'right', skillId: 64, mode: 'loc', maxRange: 12, waitFrames: 27, needsLos: true }
      }
      return { hand: 'right', skillId: 47, mode: 'unit', maxRange: 13, waitFrames: 12, needsLos: true }
    }

    case 2: {
      // Necromancer: Bone Spear (Magic) -> Corpse Explosion / Poison Nova when Magic Immune.
      if (magicRes < 100 && stalledVolleys < 3 && learned.has(84)) {
        return { hand: 'right', skillId: 84, mode: 'unit', maxRange: 13, waitFrames: 12, needsLos: true }
      }
      if (poisonRes < 100 && learned.has(92)) {
        return { hand: 'right', skillId: 92, mode: 'loc', maxRange: 9, waitFrames: 16, needsLos: false }
      }
      return { hand: 'right', skillId: 84, mode: 'unit', maxRange: 13, waitFrames: 12, needsLos: true }
    }

    case 3: {
      // Paladin hybrid:
      // - Smite (97) for Act Bosses (Duriel 211 / Baal 544): never misses + Goblin Toe 25% Crushing Blow!
      // - Lv20 Blessed Hammer (112) + Lv20 Concentration (113) for AoE pack & Baal wave clearing (mana >= 25, not Magic Immune).
      // - Zeal (106) + Concentration (113) when mana < 25 (Lightsabre mana leech refills mana in 1-2 swings!)
      //   or vs Magic Immunes / stalled targets.
      // - Vengeance (111) vs dual Phys+Magic immunes.
      const nmSafeAura = (preferFanat: boolean): number => {
        if (tracker.difficulty === 1) {
          if (preferFanat && learned.has(122)) return 122
          if (learned.has(115)) return 115
          return learned.has(122) ? 122 : 113
        }
        return preferFanat && learned.has(122) ? 122 : 113
      }
      const isActBoss = mon.classId === BOSS_DURIEL_CLASS_ID || mon.classId === BOSS_BAAL_CRAB_CLASS_ID
      if (isActBoss && learned.has(97)) {
        return {
          hand: 'left',
          skillId: 97, // Smite (2 mana, never misses, stuns target, Goblin Toe 25% Crushing Blow!)
          mode: 'unit',
          maxRange: 2,
          waitFrames: 11,
          needsLos: false,
          rightAuraId: nmSafeAura(true),
        }
      }
      // In Hell, `k9-hell-pal-a2g5-duriel.d2s` is equipped with Lightsabre (ITD + Lightning Absorb) +
      // Dracul's Grasp (Life Tap!) + Goblin Toe (25% CB) + String of Ears (LL + 15% DR): prioritize
      // Zeal (106) + Fanaticism (122) for massive life-leech sustain, switching to Blessed Hammer (112) +
      // Vigor (115) vs Physical Immunes (`physRes >= 100`) and Vengeance (111) vs dual Phys+Magic Immunes!
      if (tracker.difficulty === 2 && physRes < 100 && stalledVolleys < 3 && learned.has(106)) {
        return {
          hand: 'left',
          skillId: 106, // Zeal (5 rapid swings with Life Tap + Crushing Blow + Lightsabre ITD!)
          mode: 'unit',
          maxRange: 2,
          waitFrames: 14,
          needsLos: false,
          rightAuraId: learned.has(122) ? 122 : 115,
        }
      }
      if (magicRes < 100 && plr.mana >= 25 && learned.has(112)) {
        return {
          hand: 'left',
          skillId: 112, // Blessed Hammer AoE (stand directly South of target so spiral hits frame 1!)
          mode: 'self-loc',
          maxRange: 3,
          waitFrames: 11,
          needsLos: false,
          // Avoid Blessed Hammer + Concentration 50% ED mismatch in both NM & Hell (tracked in #2223).
          rightAuraId: tracker.difficulty === 2 && learned.has(115) ? 115 : nmSafeAura(false),
        }
      }
      if (physRes < 100 && learned.has(106)) {
        return {
          hand: 'left',
          skillId: 106, // Zeal (2 mana, 5 rapid swings with Lightsabre ML + String of Ears LL!)
          mode: 'unit',
          maxRange: 2,
          waitFrames: 14,
          needsLos: false,
          rightAuraId: tracker.difficulty === 2 && learned.has(122) ? 122 : nmSafeAura(true),
        }
      }
      return {
        hand: 'left',
        skillId: learned.has(111) ? 111 : 97,
        mode: 'unit',
        maxRange: 2,
        waitFrames: 12,
        needsLos: false,
        rightAuraId: tracker.difficulty === 2 && learned.has(122) ? 122 : nmSafeAura(true),
      }
    }

    case 4: {
      // Barbarian: Berserk (100% Magic) vs Physical Immunes, Concentrate otherwise!
      if ((physRes >= 100 || stalledVolleys >= 2) && magicRes < 100 && learned.has(152)) {
        return { hand: 'left', skillId: 152, mode: 'unit', maxRange: 2, waitFrames: 12, needsLos: false }
      }
      return { hand: 'left', skillId: 144, mode: 'unit', maxRange: 2, waitFrames: 12, needsLos: false }
    }

    case 5: {
      // Druid: Tornado (Phys) -> Volcano (Fire+Phys) / Fissure (Fire) vs Physical Immunes (plus active Hurricane Cold!).
      if ((physRes >= 100 || stalledVolleys >= 2) && fireRes < 100) {
        if (learned.has(244)) {
          return { hand: 'right', skillId: 244, mode: 'loc', maxRange: 10, waitFrames: 30, needsLos: false }
        }
        if (learned.has(234)) {
          return { hand: 'right', skillId: 234, mode: 'loc', maxRange: 10, waitFrames: 26, needsLos: false }
        }
      }
      return { hand: 'right', skillId: 245, mode: 'loc', maxRange: 2, waitFrames: 14, needsLos: true }
    }

    case 6: {
      // Assassin: Lightning Sentry (Lightning) + Death Sentry (CE) -> Fire Blast (Fire) vs Light Immunes!
      const isHellAss = tracker.difficulty === 2
      if ((lightRes >= 100 || stalledVolleys >= 2) && fireRes < 100 && learned.has(251)) {
        return { hand: 'right', skillId: 251, mode: 'loc', maxRange: isHellAss ? 13 : 11, waitFrames: 12, needsLos: true }
      }
      // Lay 2 Lightning Sentries then 1 Death Sentry (corpse explosion clears pack & drops loot fast!).
      const useDeathSentry = volleyIndex >= 2 && volleyIndex % 3 === 2 && learned.has(276)
      return {
        hand: 'right',
        skillId: useDeathSentry ? 276 : 271,
        mode: 'loc',
        maxRange: isHellAss ? 14 : 11,
        waitFrames: 14,
        needsLos: false,
      }
    }
  }
}

function tryLootGroundDropInArea(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  maxRadius = 36,
  endFrame = driver.maxFrames - 20,
  allowGuarded = false,
): boolean {
  const plr = driver.observePlayer()
  const inv = readPlayerInventoryItems(driver.adapter)
  const tables = driver.adapter.bridge.tables
  const getSize = (code: string) => {
    const meta = tables.getItemBaseMeta(code.trim())
    return {
      invWidth: meta !== undefined ? meta.invWidth : 1,
      invHeight: meta !== undefined ? meta.invHeight : 1,
    }
  }

  const beltCount = inv.filter((it) => it.isBelt).length
  const candidates: Array<{ readonly item: ObservedGroundItem; readonly score: number }> = []
  const units = readActiveUnits(driver.adapter)
  const grid = readLoadedCollisionGrid(driver.adapter)
  const closedDoors = units.objects.filter((o) => o.isClosedDoor)
  const liveHostiles = tracker.difficulty === 2 ? listTargetableHostiles(driver, areaId) : []
  for (let i = 0; i < units.groundItems.length; i++) {
    const g = units.groundItems[i]!
    if (g.levelId !== areaId) continue
    const d = chebyshevDist(plr.x, plr.y, g.x, g.y)
    if (d > maxRadius) continue
    const code = g.code.trim()
    const isGold = code === 'gld'
    const isBeltPot = (POTION_HEAL_CODES.has(code) || POTION_MANA_CODES.has(code)) && beltCount < 16
    const fitsInv = isGold || isBeltPot || findFreeInventoryGridSlot(inv, code, getSize) !== null
    if (!fitsInv) continue
    // Skip drops trapped behind dungeon walls/grates (e.g. Flayer Dungeon 3 L91, Travincal L83)
    // so we immediately kill another reachable monster instead of walking into walls!
    if (
      tracker.difficulty === 2 &&
      d > 4 &&
      !findPath(grid, { x: plr.x, y: plr.y }, { x: g.x, y: g.y }, {
        arrivalRadius: 3,
        maxNodes: 4000,
        closedDoors,
        allowClosedDoors: true,
      }).reachedGoal
    ) {
      continue
    }
    let guardCount = 0
    if (tracker.difficulty === 2) {
      for (let hi = 0; hi < liveHostiles.length; hi++) {
        if (chebyshevDist(g.x, g.y, liveHostiles[hi]!.x, liveHostiles[hi]!.y) <= 5) {
          guardCount += 1
        }
      }
      // Avoid suiciding a squishy caster into >= 2 living Hell monsters just to grab a drop;
      // 1,998 HP Barbarian (4) and final fallback (`allowGuarded`) can loot directly!
      if (!allowGuarded && tracker.charClass !== 4 && guardCount >= 2) continue
    }
    const sz = getSize(code)
    const isCompact = sz.invWidth * sz.invHeight <= 2
    const prio = isGold ? 0 : COMPACT_LOOT_PRIORITY_CODES.has(code) ? 1 : isCompact ? 2 : 3
    candidates.push({ item: g, score: guardCount * 5000 + prio * 1000 + d })
  }
  if (candidates.length === 0) return false
  candidates.sort((a, b) => a.score - b.score || a.item.unitId - b.item.unitId)

  // Hell Assassin: refresh Cloak of Shadows (264) before stepping in to loot near enemies!
  if (
    tracker.difficulty === 2 &&
    tracker.charClass === 6 &&
    liveHostiles.some((m) => chebyshevDist(plr.x, plr.y, m.x, m.y) <= 14) &&
    plr.mana >= 18 &&
    driver.frame - tracker.lastCloakFrame >= 160 &&
    plr.learnedSkills.some((s) => s.skillId === 264 && s.level > 0) &&
    driver.frame + 16 < endFrame
  ) {
    tracker.lastCloakFrame = driver.frame
    driver.selectSkill('right', 264)
    driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
    driver.stepFrames(Math.min(10, endFrame - driver.frame))
  }

  for (let c = 0; c < Math.min(6, candidates.length) && driver.frame < endFrame; c++) {
    const item = candidates[c]!.item
    if (tracker.charClass === 1 && driver.frame + 60 < endFrame) {
      // Clear immediate hostiles crowding the player or drop before fragile Sorceress walks onto it.
      for (let t = 0; t < 4 && driver.frame + 40 < endFrame; t++) {
        const pCur = driver.observePlayer()
        const nearThreat = listTargetableHostiles(driver, areaId).find(
          (m) =>
            chebyshevDist(item.x, item.y, m.x, m.y) <= 8 ||
            chebyshevDist(pCur.x, pCur.y, m.x, m.y) <= 7,
        )
        if (nearThreat === undefined) break
        fightAndKillTarget(driver, tracker, areaId, nearThreat, Math.min(endFrame, driver.frame + 120), 14)
      }
    }
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, item.x, item.y) > (allowGuarded ? 2 : 4)) {
      walkSafe(driver, tracker, item.x, item.y, {
        arrivalRadius: allowGuarded ? 2 : 3,
        maxFrames: Math.min(allowGuarded ? 150 : 120, endFrame - driver.frame),
        clearBlockers: allowGuarded || (areaId >= 62 && areaId <= 64),
        context: `loot(L${areaId})`,
      })
    }
    if (driver.frame >= endFrame) break
    driver.sendC2S(encodePickupGroundItem(item.unitId, false))
    driver.stepFrames(Math.min(28, endFrame - driver.frame), () => {
      if (shouldStopForHellHeal(driver, tracker)) return true
      return !readActiveUnits(driver.adapter).groundItems.some((g) => g.unitId === item.unitId)
    })
    if (tracker.difficulty === 2) maintainVitals(driver, 86, 35, tracker)
    const gone = !readActiveUnits(driver.adapter).groundItems.some((g) => g.unitId === item.unitId)
    if (driver.currentAreaId === areaId && gone) {
      tracker.lootsByLevel.set(areaId, (tracker.lootsByLevel.get(areaId) ?? 0) + 1)
      return true
    }
  }
  return false
}

function findOrWalkToHostile(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  _visitedRooms: Set<number>,
  endFrame: number,
  preferredClassId?: number,
): ObservedMonster | null {
  const pickNearest = (): ObservedMonster | null => {
    const list = listTargetableHostiles(driver, areaId)
    if (list.length === 0) return null
    if (preferredClassId !== undefined) {
      const pref = list.find((m) => m.classId === preferredClassId)
      if (pref !== undefined) return pref
    }
    return list[0] ?? null
  }

  scanHellImmunities(driver, tracker, areaId)
  const immediate = pickNearest()
  if (immediate !== null) return immediate

  // Try warp room (e.g., Claw Viper Temple entrance in L45 Valley of Snakes), center room, and far room.
  const rooms = readGeneratedLevelRooms(driver.adapter, areaId)
  const plr = driver.observePlayer()
  if (tracker.difficulty !== 2) {
    const goals: ObservedPoint[] = []
    const warpRoom = rooms.find((r) => r.warps.length > 0)
    if (warpRoom !== undefined) {
      goals.push({ x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) })
    }
    const sortedByDist = rooms
      .slice()
      .sort(
        (a, b) =>
          distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)) -
          distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)),
      )
    if (sortedByDist.length > 0) {
      const mid = sortedByDist[sortedByDist.length >> 1]!
      goals.push({ x: mid.subX + (mid.subW >> 1), y: mid.subY + (mid.subH >> 1) })
      const far = sortedByDist[0]!
      goals.push({ x: far.subX + (far.subW >> 1), y: far.subY + (far.subH >> 1) })
    } else {
      goals.push({ x: plr.x + 80, y: plr.y + 80 })
    }
    for (let g = 0; g < goals.length && driver.frame < endFrame; g++) {
      exploreMazeForTarget(
        driver,
        tracker,
        areaId,
        goals[g]!,
        () => pickNearest() !== null,
        Math.min(600, Math.max(0, endFrame - driver.frame)),
      )
      scanHellImmunities(driver, tracker, areaId)
      const hit = pickNearest()
      if (hit !== null) return hit
    }
    return pickNearest()
  }

  // For small fixed-courtyard levels in Hell (e.g. L32 Inner Cloister, L45 Valley of Snakes), sweep every room
  // center so monster packs tucked in far alcoves are guaranteed to populate and be found!
  if (rooms.length > 0 && rooms.length <= 24) {
    const sweepRooms = rooms
      .filter((r) => r.subW >= 20 && r.subH >= 20)
      .sort(
        (a, b) =>
          distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
          distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
      )
    for (let ri = 0; ri < sweepRooms.length && driver.frame < endFrame; ri++) {
      const r = sweepRooms[ri]!
      walkSafe(driver, tracker, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 8,
        maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame)),
        stopWhen: () => pickNearest() !== null,
        context: `smallAreaSweep(L${areaId})`,
      })
      const hit = pickNearest()
      if (hit !== null) {
        scanHellImmunities(driver, tracker, areaId)
        return hit
      }
    }
  }

  const specialRoom =
    areaId === 83
      ? rooms.find((r) => r.warps.some((w) => w.destLevelId === 100)) ??
        rooms.find((r) => r.presets.some((p) => p.unitType === 2 && p.classId === 404))
      : undefined
  const farRoom =
    specialRoom ??
    rooms
      .slice()
      .sort(
        (a, b) =>
          distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)) -
          distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)),
      )[0]
  const goalPt: ObservedPoint =
    farRoom !== undefined
      ? { x: farRoom.subX + (farRoom.subW >> 1), y: farRoom.subY + (farRoom.subH >> 1) }
      : { x: plr.x + 80, y: plr.y + 80 }
  exploreMazeForTarget(
    driver,
    tracker,
    areaId,
    goalPt,
    () => pickNearest() !== null,
    Math.min(2_600, Math.max(0, endFrame - driver.frame)),
  )
  scanHellImmunities(driver, tracker, areaId)
  return pickNearest()
}

function disengageAndRegenIfLowHp(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  endFrame: number,
): boolean {
  if (tracker.difficulty !== 2 || ZERO_MONSTER_LEVELS.has(areaId)) return false
  const p0 = driver.observePlayer()
  if (p0.hp <= 0 || p0.maxHp <= 0) return false
  if (hasRejuvPotion(driver) || p0.hp * 100 >= p0.maxHp * 62 || !hasNormalHealPotion(driver)) {
    return false
  }
  const initialHostiles = listTargetableHostiles(driver, areaId)
  const initialClose = initialHostiles.find((m) => chebyshevDist(p0.x, p0.y, m.x, m.y) <= 10)
  // For non-Teleport classes, NEVER stop freezing/killing monsters to turn around and walk for 18 frames
  // without potions while hostiles are within 10 subtiles — only pause to regen when already at safe range!
  const sorcSmallDungeon = readGeneratedLevelRooms(driver.adapter, areaId).length <= 24
  const sorcCanTeleNow =
    tracker.charClass === 1 &&
    p0.mana >= 30 &&
    (sorcSmallDungeon ||
      !(
        driver.frame < tracker.lastCastFrame + (tracker.lastCastSkill === 64 ? 65 : 40) &&
        countActiveMissiles(driver) > 0
      ))
  if (initialClose !== undefined && !sorcCanTeleNow) {
    return false
  }
  const regenEnd = Math.min(endFrame, driver.frame + 90)
  maintainVitals(driver, 90, 35, tracker)
  let disengaged = false
  for (let iter = 0; iter < 5 && driver.frame < regenEnd; iter++) {
    assertPlayerAlive(driver, `regenDisengage(L${areaId})`)
    maintainVitals(driver, 90, 35, tracker)
    const pNow = driver.observePlayer()
    if (pNow.hp * 100 >= pNow.maxHp * 84) return disengaged

    const allHostiles = listTargetableHostiles(driver, areaId)
    const closeThreat = allHostiles.find((m) => chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 10)
    if (closeThreat !== undefined) {
      const canTele =
        tracker.charClass === 1 &&
        pNow.mana >= 30 &&
        (sorcSmallDungeon ||
          !(
            driver.frame < tracker.lastCastFrame + (tracker.lastCastSkill === 64 ? 65 : 40) &&
            countActiveMissiles(driver) > 0
          ))
      if (!canTele) break
      disengaged = true
      const dx = pNow.x - closeThreat.x
      const dy = pNow.y - closeThreat.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const ux = dx / len
      const uy = dy / len
      const gridK = readLoadedCollisionGrid(driver.adapter)
      const dirs: readonly [number, number][] = [
        [ux, uy],
        [ux * 0.5 - uy * 0.866, ux * 0.866 + uy * 0.5],
        [ux * 0.5 + uy * 0.866, -ux * 0.866 + uy * 0.5],
        [-uy, ux],
        [uy, -ux],
      ]
      let escTile: ObservedPoint | null = null
      let bestScore = -1_000_000
      for (const hopDist of [13, 10]) {
        if (escTile !== null) break
        for (let di = 0; di < dirs.length; di++) {
          const [vx, vy] = dirs[di]!
          const cand = findNearestWalkableTile(
            gridK,
            Math.round(pNow.x + vx * hopDist),
            Math.round(pNow.y + vy * hopDist),
            { maxRadius: 2 },
          )
          if (cand === null || chebyshevDist(pNow.x, pNow.y, cand.x, cand.y) < 5) continue
          let minD = 999
          let crowd = 0
          for (let hi = 0; hi < allHostiles.length; hi++) {
            const d = chebyshevDist(cand.x, cand.y, allHostiles[hi]!.x, allHostiles[hi]!.y)
            if (d < minD) minD = d
            if (d <= 9) crowd += 1
          }
          const score = minD * 14 - crowd * 18
          if (score > bestScore) {
            bestScore = score
            escTile = cand
          }
        }
      }
      if (escTile === null) break
      driver.selectSkill('right', 54)
      driver.sendC2S(encodeRightSkillOnLocation(escTile.x, escTile.y))
      driver.stepFrames(Math.min(11, regenEnd - driver.frame), () => shouldStopForHellHeal(driver, tracker))
      continue
    }

    // Safe distance (>12 subtiles from all hostiles): wait 10f chunks letting `hp5` heal back to >=84%!
    const before = driver.frame
    driver.stepFrames(Math.min(10, regenEnd - driver.frame), () => {
      const pCheck = driver.observePlayer()
      if (pCheck.hp <= 0 || pCheck.hp * 100 >= pCheck.maxHp * 84) return true
      return listTargetableHostiles(driver, areaId).some(
        (m) => chebyshevDist(pCheck.x, pCheck.y, m.x, m.y) <= 12,
      )
    })
    if (driver.frame === before) driver.stepFrames(1)
  }
  return disengaged
}

function fightAndKillTarget(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  initialTarget: ObservedMonster,
  endFrame: number,
  maxVolleys = 18,
  shouldAbortEarly?: () => boolean,
): boolean {
  let lastHp = initialTarget.hp
  let stalledVolleys = 0
  let trapWaitTicks = 0
  const maxStallBeforeGiveUp =
    initialTarget.classId === BOSS_DURIEL_CLASS_ID || initialTarget.classId === BOSS_BAAL_CRAB_CLASS_ID
      ? 24
      : 6

  for (let volley = 0; volley < maxVolleys && driver.frame < endFrame; volley++) {
    if (volley > 0 && shouldAbortEarly !== undefined && shouldAbortEarly()) {
      return false
    }
    maintainVitals(driver, 68, 35, tracker)
    const isActBossTarget =
      initialTarget.classId === BOSS_DURIEL_CLASS_ID ||
      initialTarget.classId === BOSS_BAAL_CRAB_CLASS_ID
    if (tracker.difficulty === 2 && !isActBossTarget) {
      disengageAndRegenIfLowHp(driver, tracker, areaId, endFrame)
      // If running critically low on `hp5` (`<= 5`) while stuck in melee (`closeEnemy <= 7`), sprint 12 subtiles
      // away from the nearest enemy so `emergencyTownRefillIfOutOfPotions` can open a safe TP!
      if (
        !tracker.inEmergencyRefill &&
        countNonRejuvHealPotions(driver) <= 5 &&
        hasTownPortalScroll(driver) &&
        driver.frame - tracker.lastRefillAttemptFrame >= 200 &&
        budgetLeft(driver, 900) >= 700
      ) {
        const pLow = driver.observePlayer()
        const nearestLow = listTargetableHostiles(driver, areaId)[0]
        if (nearestLow !== undefined && chebyshevDist(pLow.x, pLow.y, nearestLow.x, nearestLow.y) <= 7) {
          const dx = pLow.x - nearestLow.x
          const dy = pLow.y - nearestLow.y
          const len = Math.max(1, Math.hypot(dx, dy))
          const gEsc = readLoadedCollisionGrid(driver.adapter)
          const escPt = findNearestWalkableTile(
            gEsc,
            Math.round(pLow.x + (dx / len) * 12),
            Math.round(pLow.y + (dy / len) * 12),
            { maxRadius: 4 },
          )
          if (escPt !== null) {
            setTravelAura(driver, tracker)
            walkSafe(driver, tracker, escPt.x, escPt.y, {
              arrivalRadius: 3,
              maxFrames: Math.min(28, endFrame - driver.frame),
              clearBlockers: false,
              skipBuffs: true,
              context: `lowPotDisengage(L${areaId})`,
            })
          }
        }
      }
      emergencyTownRefillIfOutOfPotions(driver, tracker, 55)
    }
    ensureClassBuffs(driver, tracker)

    const pCheck = driver.observePlayer()
    if (
      !isActBossTarget &&
      volley > 0 &&
      countHealPotions(driver) <= 1 &&
      pCheck.maxHp > 0 &&
      pCheck.hp * 100 < pCheck.maxHp * 60
    ) {
      return false
    }

    const fresh = readActiveUnits(driver.adapter).monsters.find(
      (m) => m.unitId === initialTarget.unitId,
    )
    if (fresh === undefined || fresh.isDead || fresh.hp <= 0) {
      return true
    }

    if (volley > 0) {
      if (fresh.hp >= lastHp) stalledVolleys += 1
      else stalledVolleys = 0
    }
    lastHp = fresh.hp
    if (stalledVolleys >= maxStallBeforeGiveUp) {
      return false
    }

    const choice = chooseAttackSkill(driver, tracker, fresh, volley, stalledVolleys)
    const plr = driver.observePlayer()
    const dist = chebyshevDist(plr.x, plr.y, fresh.x, fresh.y)
    const grid = choice.needsLos ? readLoadedCollisionGrid(driver.adapter) : null
    const losOk =
      grid === null ||
      hasClearLine(grid, plr.x, plr.y, fresh.x, fresh.y, MISSILE_LOS_COLLIDE_MASK_113C)
    // Canonical 1.13c Hammerdin positioning: Blessed Hammer spirals from North-West of the Paladin,
    // so standing directly South (`y + 1..2`) of a stalled target guarantees immediate frame-1 hits!
    const needHammerReposition =
      choice.skillId === 112 && stalledVolleys >= 1 && (plr.y < fresh.y || Math.abs(plr.x - fresh.x) > 2)

    if (dist > choice.maxRange || !losOk || needHammerReposition) {
      // If a closed door sits nearby blocking LoS (`!losOk`), open it directly before shooting into it!
      if (!losOk) {
        const closedDoor = readActiveUnits(driver.adapter)
          .objects.filter((o) => o.levelId === areaId && o.isClosedDoor && chebyshevDist(plr.x, plr.y, o.x, o.y) <= 8)
          .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y))[0]
        if (closedDoor !== undefined) {
          walkSafe(driver, tracker, closedDoor.x, closedDoor.y, {
            arrivalRadius: 2,
            maxFrames: Math.min(45, endFrame - driver.frame),
            clearBlockers: false,
            travelAura: false,
            context: `openDoor(L${areaId})`,
          })
          if (driver.frame < endFrame) {
            driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, closedDoor.unitId))
            driver.stepFrames(Math.min(8, endFrame - driver.frame))
          }
        }
      }
      const destX = choice.skillId === 112 ? fresh.x : fresh.x
      const destY = choice.skillId === 112 ? fresh.y + 2 : fresh.y
      const hellRangedRadius =
        tracker.difficulty === 2 && choice.maxRange >= 8
          ? !losOk
            ? 7
            : Math.max(5, choice.maxRange - 2)
          : !losOk
            ? 2
            : Math.max(1, Math.min(choice.maxRange - 1, 5))
      walkSafe(driver, tracker, destX, destY, {
        arrivalRadius: choice.skillId === 112 ? 1 : hellRangedRadius,
        maxFrames: Math.min(choice.skillId === 112 ? 35 : 90, endFrame - driver.frame),
        clearBlockers: false,
        travelAura: false,
        defensiveWalk: tracker.difficulty === 2 && tracker.charClass === 3,
        context: `approach(L${areaId})`,
        stopWhen: () => {
          const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === fresh.unitId)
          if (cur === undefined || cur.isDead || cur.hp <= 0) return true
          const pNow = driver.observePlayer()
          if (choice.skillId === 112 && needHammerReposition) {
            return chebyshevDist(pNow.x, pNow.y, cur.x, cur.y + 2) <= 1
          }
          const dNow = chebyshevDist(pNow.x, pNow.y, cur.x, cur.y)
          if (dNow > choice.maxRange) return false
          if (!choice.needsLos) return true
          const gNow = readLoadedCollisionGrid(driver.adapter)
          return hasClearLine(gNow, pNow.x, pNow.y, cur.x, cur.y, MISSILE_LOS_COLLIDE_MASK_113C)
        },
      })
    }

    const afterWalk = readActiveUnits(driver.adapter).monsters.find(
      (m) => m.unitId === initialTarget.unitId,
    )
    if (afterWalk === undefined || afterWalk.isDead || afterWalk.hp <= 0) {
      return true
    }

    // Hell Necromancer (`cls=2`): open with Lower Resist (91) vs Magic Immunes (boosts Poison Nova!)
    // or Decrepify (87) (-50% speed, -50% damage, -50% Phys Res) vs normal/Physical packs!
    if (
      tracker.difficulty === 2 &&
      tracker.charClass === 2 &&
      volley === 0 &&
      driver.frame + 16 < endFrame
    ) {
      const pDec = driver.observePlayer()
      const targetMagicImm = readMonsterResist(driver, afterWalk.unitId, STAT_MAGICRESIST) >= 100
      const curseId =
        targetMagicImm && pDec.learnedSkills.some((s) => s.skillId === 91 && s.level > 0)
          ? 91
          : 87
      if (
        pDec.mana >= 15 &&
        pDec.learnedSkills.some((s) => s.skillId === curseId && s.level > 0) &&
        chebyshevDist(pDec.x, pDec.y, afterWalk.x, afterWalk.y) <= 15
      ) {
        driver.selectSkill('right', curseId)
        driver.sendC2S(encodeRightSkillOnLocation(afterWalk.x, afterWalk.y))
        driver.stepFrames(Math.min(10, endFrame - driver.frame), () => shouldStopForHellHeal(driver, tracker))
        maintainVitals(driver, 68, 35, tracker)
      }
    }

    // Note: Do not cast Barbarian War Cry (154) in Hell — `STATE_STUNNED` (`state 21`) triggers a 1-frame
    // `MONMODE_GETHIT` duration divergence on stunned monsters in `src/server/` (`a3g2 seed=66666 F1362`,
    // tracked in #2222, same class of bug as Shadow Master Mind Blast stun).
    if (choice.rightAuraId !== undefined) {
      driver.selectSkill('right', choice.rightAuraId)
    }
    driver.selectSkill(choice.hand, choice.skillId)
    tracker.castSkills.add(choice.skillId)
    tracker.lastCastFrame = driver.frame
    tracker.lastCastSkill = choice.skillId

    const pCast = driver.observePlayer()
    if (choice.hand === 'left') {
      if (choice.mode === 'self-loc') {
        driver.sendC2S(encodeLeftSkillOnLocation(pCast.x, pCast.y))
      } else {
        driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, afterWalk.unitId))
      }
    } else {
      if (choice.mode === 'unit') {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, afterWalk.unitId))
      } else {
        driver.sendC2S(encodeRightSkillOnLocation(afterWalk.x, afterWalk.y))
      }
    }

    // For Assassin traps, after placing 3 traps let them fire before laying another (shorter in Hell so we keep kiting!).
    const isTrap = choice.skillId === 271 || choice.skillId === 276
    const isHell = tracker.difficulty === 2
    const trapWaitLen = isHell ? 16 : 36
    const stepLen = isTrap && volley >= 2 && trapWaitTicks++ % 2 === 0 ? trapWaitLen : choice.waitFrames
    const hasNormPot = hasNormalHealPotion(driver)
    const hasRejuvPot = hasRejuvPotion(driver)
    const stopNormalPct = isHell ? 82 : 72
    const stopRejuvPct = isHell ? 70 : 58
    driver.stepFrames(Math.min(stepLen, endFrame - driver.frame), () => {
      const pNow = driver.observePlayer()
      const canNorm =
        hasNormPot &&
        (isHell
          ? driver.frame - tracker.lastNormalHealFrame >= 60 ||
            (pNow.hp * 100 < pNow.maxHp * 65 && driver.frame - tracker.lastNormalHealFrame >= 16) ||
            (!hasRejuvPot &&
              pNow.hp * 100 < pNow.maxHp * 55 &&
              driver.frame - tracker.lastNormalHealFrame >= 10)
          : canDrinkNormalHealNow(driver))
      if (
        pNow.hp <= 0 ||
        canDrinkHealAtCurrentHp(pNow.hp, pNow.maxHp, canNorm, hasRejuvPot, stopNormalPct, stopRejuvPct)
      ) {
        return true
      }
      const mNow = readActiveUnits(driver.adapter).monsters.find(
        (m) => m.unitId === initialTarget.unitId,
      )
      return mNow === undefined || mNow.isDead || mNow.hp <= 0
    })
    maintainVitals(driver, isHell ? 68 : 72, 35, tracker)

    // Hell ranged kiting (`0` Ama, `1` Sor, `2` Nec, `6` Ass): only kite when a hostile closes within
    // `<= 4` subtiles (<= 6 for Teleporting Sorc!) and ONLY to a genuinely reachable, safer tile (`minD >= 6`)!
    if (
      isHell &&
      (tracker.charClass === 0 ||
        tracker.charClass === 1 ||
        tracker.charClass === 2 ||
        tracker.charClass === 6) &&
      driver.frame + 16 < endFrame
    ) {
      const pKite = driver.observePlayer()
      const allHostiles = listTargetableHostiles(driver, areaId)
      const sorcSmall =
        tracker.charClass === 1 && readGeneratedLevelRooms(driver.adapter, areaId).length <= 24
      const sorcCanTeleKite =
        tracker.charClass === 1 &&
        pKite.mana >= 30 &&
        (sorcSmall ||
          !(
            driver.frame < tracker.lastCastFrame + (tracker.lastCastSkill === 64 ? 65 : 40) &&
            countActiveMissiles(driver) > 0
          ))
      const triggerDist = sorcCanTeleKite ? 6 : 4
      const threat = allHostiles.find((m) => chebyshevDist(pKite.x, pKite.y, m.x, m.y) <= triggerDist)
      if (threat !== undefined) {
        const dx = pKite.x - threat.x
        const dy = pKite.y - threat.y
        const len = Math.max(1, Math.hypot(dx, dy))
        const ux = dx / len
        const uy = dy / len
        const hopDist = sorcCanTeleKite ? 12 : 7
        const gridK = readLoadedCollisionGrid(driver.adapter)
        const dirs: readonly [number, number][] = [
          [ux, uy],
          [ux * 0.5 - uy * 0.866, ux * 0.866 + uy * 0.5],
          [ux * 0.5 + uy * 0.866, -ux * 0.866 + uy * 0.5],
          [-uy, ux],
          [uy, -ux],
        ]
        let kiteTile: ObservedPoint | null = null
        let bestScore = -1_000_000
        for (let di = 0; di < dirs.length; di++) {
          const [vx, vy] = dirs[di]!
          const cand = findNearestWalkableTile(
            gridK,
            Math.round(pKite.x + vx * hopDist),
            Math.round(pKite.y + vy * hopDist),
            { maxRadius: 2 },
          )
          if (cand === null || chebyshevDist(pKite.x, pKite.y, cand.x, cand.y) < 4) continue
          if (!sorcCanTeleKite) {
            const pRes = findPath(gridK, { x: pKite.x, y: pKite.y }, cand, {
              arrivalRadius: 2,
              maxNodes: 300,
            })
            if (!pRes.reachedGoal || pRes.waypoints.length > 12) continue
          }
          let minD = 999
          let crowd = 0
          for (let hi = 0; hi < allHostiles.length; hi++) {
            const h = allHostiles[hi]!
            const d = chebyshevDist(cand.x, cand.y, h.x, h.y)
            if (d < minD) minD = d
            if (d <= 8) crowd += 1
          }
          if (minD < 6) continue
          const score = minD * 12 - crowd * 15
          if (score > bestScore) {
            bestScore = score
            kiteTile = cand
          }
        }
        if (kiteTile !== null) {
          if (sorcCanTeleKite) {
            driver.selectSkill('right', 54)
            driver.sendC2S(encodeRightSkillOnLocation(kiteTile.x, kiteTile.y))
            driver.stepFrames(Math.min(11, endFrame - driver.frame), () => shouldStopForHellHeal(driver, tracker))
            maintainVitals(driver, 68, 35, tracker)
          } else {
            walkSafe(driver, tracker, kiteTile.x, kiteTile.y, {
              arrivalRadius: 2,
              maxFrames: Math.min(12, endFrame - driver.frame),
              clearBlockers: false,
              travelAura: false,
              skipBuffs: true,
              context: `kite(L${areaId})`,
            })
          }
        }
      }
    }

    // Necromancer bonus: if a nearby corpse exists and primary target still alive, detonate Corpse Explosion (74)!
    if (tracker.charClass === 2 && driver.frame + 16 < endFrame) {
      const deadCorpse = readActiveUnits(driver.adapter).monsters.find(
        (m) =>
          m.levelId === areaId &&
          m.isDead &&
          !m.isNpc &&
          chebyshevDist(afterWalk.x, afterWalk.y, m.x, m.y) <= 8,
      )
      if (deadCorpse !== undefined) {
        const stillAlive = readActiveUnits(driver.adapter).monsters.find(
          (m) => m.unitId === initialTarget.unitId && !m.isDead && m.hp > 0,
        )
        if (stillAlive !== undefined) {
          driver.selectSkill('right', 74)
          tracker.castSkills.add(74)
          driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, deadCorpse.unitId))
          driver.stepFrames(Math.min(12, endFrame - driver.frame))
        }
      }
    }
  }

  const finalCheck = readActiveUnits(driver.adapter).monsters.find(
    (m) => m.unitId === initialTarget.unitId,
  )
  return finalCheck === undefined || finalCheck.isDead || finalCheck.hp <= 0
}

/**
 * Satisfy the combat-level invariant on `areaId`:
 * kill `>= 1` hostile pack (aiming for `>= 2` kills) AND loot `>= 1` ground drop (`C2S 0x16`).
 */
function ensureCombatAndLootOnLevel(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  maxFramesBudget = 2_000,
): void {
  recordCurrentArea(driver, tracker)
  if (ZERO_MONSTER_LEVELS.has(areaId)) {
    tracker.clearedLevels.add(areaId)
    return
  }
  if (!tracker.targetSet.has(areaId) || tracker.clearedLevels.has(areaId)) {
    return
  }

  const hellFloorBudget = areaId === 62 || areaId === 91 ? 5_600 : 2_800
  const effBudget = tracker.difficulty === 2 ? Math.max(maxFramesBudget, hellFloorBudget) : maxFramesBudget
  const endFrame = Math.min(driver.maxFrames - 30, driver.frame + effBudget)
  ensureClassBuffs(driver, tracker)
  const visitedRooms = new Set<number>()
  const countedDeadIds = new Set<number>()

  // Hell Sorceress (`cls=1`) entry-stair ambush escape (e.g. L94 Ruined Temple Battlemaid Sarina, L58 Vipers):
  // if >= 2 hostiles are within 10 subtiles (or any hostile <= 6 subtiles) on entry, Teleport 14 subtiles first!
  if (tracker.difficulty === 2 && tracker.charClass === 1 && driver.frame + 20 < endFrame) {
    const pEnt = driver.observePlayer()
    const entHostiles = listTargetableHostiles(driver, areaId)
    const swarm = entHostiles.filter((m) => chebyshevDist(pEnt.x, pEnt.y, m.x, m.y) <= 10)
    const immediateDanger = entHostiles.some((m) => chebyshevDist(pEnt.x, pEnt.y, m.x, m.y) <= 6)
    if ((swarm.length >= 2 || immediateDanger) && pEnt.mana >= 30) {
      const gridE = readLoadedCollisionGrid(driver.adapter)
      let bestEsc: ObservedPoint | null = null
      let bestEscMin = -1
      for (const [ox, oy] of [[14, 0], [-14, 0], [0, 14], [0, -14], [11, 11], [-11, 11], [11, -11], [-11, -11]] as const) {
        const cand = findNearestWalkableTile(gridE, pEnt.x + ox, pEnt.y + oy, { maxRadius: 3 })
        if (cand === null) continue
        let minD = 999
        for (const h of entHostiles) {
          const d = chebyshevDist(cand.x, cand.y, h.x, h.y)
          if (d < minD) minD = d
        }
        if (minD > bestEscMin) {
          bestEscMin = minD
          bestEsc = cand
        }
      }
      if (bestEsc !== null && bestEscMin >= 8) {
        driver.selectSkill('right', 54)
        driver.sendC2S(encodeRightSkillOnLocation(bestEsc.x, bestEsc.y))
        driver.stepFrames(Math.min(11, endFrame - driver.frame), () => shouldStopForHellHeal(driver, tracker))
        maintainVitals(driver, 68, 35, tracker)
      }
    }
  }

  // Snapshot already-dead monsters (if any) so we only count fresh kills on this level.
  for (const m of readActiveUnits(driver.adapter).monsters) {
    if (m.levelId === areaId && m.isDead) countedDeadIds.add(m.unitId)
  }

  const syncKills = (): number => {
    let added = 0
    for (const m of readActiveUnits(driver.adapter).monsters) {
      if (
        m.levelId === areaId &&
        !m.isNpc &&
        !m.isFriendly &&
        m.isKillable &&
        m.isDead &&
        !countedDeadIds.has(m.unitId)
      ) {
        countedDeadIds.add(m.unitId)
        added += 1
      }
    }
    if (added > 0) {
      tracker.killsByLevel.set(areaId, (tracker.killsByLevel.get(areaId) ?? 0) + added)
    }
    return tracker.killsByLevel.get(areaId) ?? 0
  }

  const skippedTargetIds = new Set<number>()
  const refillThreshold = tracker.charClass === 1 ? 8 : 4
  for (let round = 0; round < 24 && driver.frame < endFrame; round++) {
    const kills = syncKills()
    const loots = tracker.lootsByLevel.get(areaId) ?? 0
    if (kills >= 1 && loots >= 1) {
      tracker.clearedLevels.add(areaId)
      scavengeHealPotionsIfLow(driver, tracker, areaId, endFrame)
      waitForMissilesToSettle(driver, tracker)
      if (countHealPotions(driver) <= refillThreshold) {
        emergencyTownRefillIfOutOfPotions(driver, tracker, 101, refillThreshold)
      }
      return
    }

    // If we already have a kill, try picking up any drop on the ground first!
    if (kills >= 1 && loots === 0) {
      if (tryLootGroundDropInArea(driver, tracker, areaId, 48, endFrame)) {
        tracker.clearedLevels.add(areaId)
        scavengeHealPotionsIfLow(driver, tracker, areaId, endFrame)
        waitForMissilesToSettle(driver, tracker)
        if (countHealPotions(driver) <= refillThreshold) {
          emergencyTownRefillIfOutOfPotions(driver, tracker, 101, refillThreshold)
        }
        return
      }
    }

    // Find next alive hostile (in Hell, prefer non-immune normal mobs before immune/high-HP bosses!).
    const rawHostile = findOrWalkToHostile(driver, tracker, areaId, visitedRooms, endFrame)
    let target = rawHostile
    if (tracker.difficulty === 2 && target !== null) {
      const primaryResistStatByClass: Readonly<Record<CharClassId, number>> = {
        0: STAT_COLDRESIST,
        1: STAT_FIRERESIST,
        2: STAT_MAGICRESIST,
        3: STAT_DAMAGERESIST,
        4: STAT_DAMAGERESIST,
        5: STAT_DAMAGERESIST,
        6: STAT_LIGHTRESIST,
      }
      const primStat = primaryResistStatByClass[tracker.charClass]
      const plr = driver.observePlayer()
      const allLive = listTargetableHostiles(driver, areaId)
      const gRank = readLoadedCollisionGrid(driver.adapter)
      const doorsRank = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
      const avoidScarab = (areaId >= 42 && areaId <= 45) || (areaId >= 56 && areaId <= 72)
      const ranked = allLive
        .filter((m) => !skippedTargetIds.has(m.unitId))
        .filter(
          (m) =>
            tracker.charClass === 1 ||
            chebyshevDist(plr.x, plr.y, m.x, m.y) <= 6 ||
            findPath(gRank, { x: plr.x, y: plr.y }, { x: m.x, y: m.y }, {
              arrivalRadius: 4,
              maxNodes: 4000,
              closedDoors: doorsRank,
              allowClosedDoors: true,
            }).reachedGoal,
        )
        .sort((a, b) => {
          if (avoidScarab) {
            const aSc = a.classId >= 91 && a.classId <= 95 ? 1 : 0
            const bSc = b.classId >= 91 && b.classId <= 95 ? 1 : 0
            if (aSc !== bSc) return aSc - bSc
          }
          const aImm = readMonsterResist(driver, a.unitId, primStat) >= 100 ? 1 : 0
          const bImm = readMonsterResist(driver, b.unitId, primStat) >= 100 ? 1 : 0
          if (aImm !== bImm) return aImm - bImm
          const aDist = chebyshevDist(plr.x, plr.y, a.x, a.y)
          const bDist = chebyshevDist(plr.x, plr.y, b.x, b.y)
          let aCrowd = 0
          let bCrowd = 0
          for (let ci = 0; ci < allLive.length; ci++) {
            const o = allLive[ci]!
            if (chebyshevDist(a.x, a.y, o.x, o.y) <= 7) aCrowd++
            if (chebyshevDist(b.x, b.y, o.x, o.y) <= 7) bCrowd++
          }
          // Prefer nearby isolated normal mobs over densely surrounded or high-HP Unique/Champion packs!
          const aScore =
            (aDist <= 24 ? 0 : 1000) +
            aDist * 10 +
            aCrowd * 35 +
            Math.min(150, Math.floor(a.maxHp / 400))
          const bScore =
            (bDist <= 24 ? 0 : 1000) +
            bDist * 10 +
            bCrowd * 35 +
            Math.min(150, Math.floor(b.maxHp / 400))
          return aScore - bScore || a.unitId - b.unitId
        })
      target = ranked[0] ?? target
    } else if (target !== null && skippedTargetIds.has(target.unitId)) {
      const alt = listTargetableHostiles(driver, areaId).find((m) => !skippedTargetIds.has(m.unitId))
      target = alt ?? target
    }
    if (target === null) break

    const earlyAbortIfMercScoredKillAndDrop =
      tracker.difficulty === 2 && kills === 0
        ? () => {
            if (syncKills() < 1) return false
            if ((tracker.lootsByLevel.get(areaId) ?? 0) >= 1) return true
            const pCheck = driver.observePlayer()
            return readActiveUnits(driver.adapter).groundItems.some(
              (g) => g.levelId === areaId && chebyshevDist(pCheck.x, pCheck.y, g.x, g.y) <= 18,
            )
          }
        : undefined
    const died = fightAndKillTarget(
      driver,
      tracker,
      areaId,
      target,
      endFrame,
      42,
      earlyAbortIfMercScoredKillAndDrop,
    )
    if (died) {
      // Count shattered/despawned cold kills even if no corpse remains in `units.monsters`.
      if (!countedDeadIds.has(target.unitId)) {
        countedDeadIds.add(target.unitId)
        tracker.killsByLevel.set(areaId, (tracker.killsByLevel.get(areaId) ?? 0) + 1)
      }
    } else {
      skippedTargetIds.add(target.unitId)
    }
    // Wait 6 frames (10 for Assassin traps) for death drops to land on the ground, then loot!
    driver.stepFrames(Math.min(tracker.charClass === 6 ? 10 : 6, endFrame - driver.frame))
    syncKills()
    if ((tracker.killsByLevel.get(areaId) ?? 0) >= 1) {
      tryLootGroundDropInArea(driver, tracker, areaId, 36, endFrame)
    }
  }

  syncKills()
  if ((tracker.killsByLevel.get(areaId) ?? 0) >= 1 && (tracker.lootsByLevel.get(areaId) ?? 0) === 0) {
    if (tracker.difficulty === 2) {
      const lootFallbackEnd = Math.min(driver.maxFrames - 20, Math.max(endFrame, driver.frame + 320))
      if (!tryLootGroundDropInArea(driver, tracker, areaId, 48, lootFallbackEnd, false)) {
        tryLootGroundDropInArea(driver, tracker, areaId, 120, lootFallbackEnd, true)
      }
    } else {
      tryLootGroundDropInArea(driver, tracker, areaId, 48, endFrame)
    }
  }
  scavengeHealPotionsIfLow(driver, tracker, areaId, endFrame)
  waitForMissilesToSettle(driver, tracker)
  if ((tracker.killsByLevel.get(areaId) ?? 0) >= 1 && (tracker.lootsByLevel.get(areaId) ?? 0) >= 1) {
    tracker.clearedLevels.add(areaId)
  }
  if (countHealPotions(driver) <= refillThreshold) {
    emergencyTownRefillIfOutOfPotions(driver, tracker, 101, refillThreshold)
  }
}

function setTravelAura(driver: BotDriver, tracker: SweepTracker): void {
  if (tracker.charClass !== 3) return
  if (ZERO_MONSTER_LEVELS.has(driver.currentAreaId)) return
  const plr = driver.observePlayer()
  if (plr.learnedSkills.some((s) => s.skillId === 115 && s.level > 0)) {
    driver.selectSkill('right', 115) // Vigor (+FRW for safe maze/outdoor traversal)
  }
}

interface WalkSafeOptions {
  readonly arrivalRadius?: number | undefined
  readonly maxFrames?: number | undefined
  readonly stopWhen?: (() => boolean) | undefined
  readonly clearBlockers?: boolean | undefined
  readonly travelAura?: boolean | undefined
  readonly skipBuffs?: boolean | undefined
  readonly defensiveWalk?: boolean | undefined
  readonly context?: string | undefined
}

/**
 * Survival-hardened walk wrapper:
 * - Never delegates to `BotDriver.walkTo`'s default `engageBlockingMonsters: true` (basic melee).
 * - Immediately interrupts walking whenever HP drops below 72% so `maintainVitals` drinks a belt
 *   or inventory rejuvenation/healing potion mid-stride, then resumes.
 * - Re-applies class defensive buffs + Paladin Vigor aura, and clears body-blocking doorway mobs
 *   using the class's real combat skill if progress stalls.
 */
function walkSafe(
  driver: BotDriver,
  tracker: SweepTracker,
  targetX: number,
  targetY: number,
  options: WalkSafeOptions = {},
): { readonly reached: boolean; readonly framesUsed: number; readonly clearedBlocker: boolean } {
  const startFrame = driver.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 300
  const endFrame = Math.min(driver.maxFrames - 15, startFrame + Math.max(0, budget | 0))
  const arrivalRadius = options.arrivalRadius !== undefined ? options.arrivalRadius : 4
  const clearBlockers = options.clearBlockers !== false
  const useTravelAura = options.travelAura !== false
  const ctx = options.context ?? `walkSafe(L${driver.currentAreaId})`

  let stallCount = 0
  let blockerClears = 0
  let iters = 0
  while (driver.frame < endFrame && iters++ < 60) {
    const frameAtIterStart = driver.frame
    assertPlayerAlive(driver, ctx)
    maintainVitals(driver, tracker.difficulty === 2 ? 68 : 72, 35, tracker)
    if (!options.skipBuffs) {
      emergencyTownRefillIfOutOfPotions(
        driver,
        tracker,
        tracker.difficulty === 2 ? 55 : 72,
        3,
      )
      ensureClassBuffs(driver, tracker)
    }
    if (useTravelAura) setTravelAura(driver, tracker)

    if (options.stopWhen !== undefined && options.stopWhen()) {
      return { reached: true, framesUsed: driver.frame - startFrame, clearedBlocker: blockerClears > 0 }
    }
    const pBefore = driver.observePlayer()
    if (chebyshevDist(pBefore.x, pBefore.y, targetX, targetY) <= arrivalRadius) {
      return { reached: true, framesUsed: driver.frame - startFrame, clearedBlocker: blockerClears > 0 }
    }

    // Nightmare Sorceress Teleport (`54`) traversal: hop cleanly over Viper/Doll packs & walls!
    // Only during navigation (`useTravelAura`, never combat `approach`), and wait for any live
    // missiles to expire first so room deactivation never triggers `SUNIT_FreeUnit113c` case 3!
    if (
      useTravelAura &&
      tracker.difficulty === 1 &&
      tracker.charClass === 1 &&
      !ZERO_MONSTER_LEVELS.has(pBefore.areaId) &&
      pBefore.mana >= 30 &&
      endFrame - driver.frame >= 14 &&
      chebyshevDist(pBefore.x, pBefore.y, targetX, targetY) >= 8 &&
      pBefore.learnedSkills.some((s) => s.skillId === 54 && s.level > 0)
    ) {
      waitForMissilesToSettle(driver, tracker, 90)
      const tpGrid = readLoadedCollisionGrid(driver.adapter)
      const tpDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
      const tpPath = findPath(tpGrid, { x: pBefore.x, y: pBefore.y }, { x: targetX, y: targetY }, {
        arrivalRadius,
        maxNodes: 16000,
        closedDoors: tpDoors,
        allowClosedDoors: true,
      })
      let tpDest: ObservedPoint | null = null
      for (let pi = tpPath.path.length - 1; pi >= 0; pi--) {
        const pt = tpPath.path[pi]!
        const d = chebyshevDist(pBefore.x, pBefore.y, pt.x, pt.y)
        if (d >= 4 && d <= 15 && tpGrid.isWalkable(pt.x, pt.y)) {
          tpDest = pt
          break
        }
      }
      if (tpDest !== null) {
        driver.selectSkill('right', 54)
        driver.sendC2S(encodeRightSkillOnLocation(tpDest.x, tpDest.y))
        driver.stepFrames(Math.min(12, endFrame - driver.frame), () => {
          const pCur = driver.observePlayer()
          return pCur.hp <= 0 || (options.stopWhen !== undefined && options.stopWhen())
        })
        assertPlayerAlive(driver, ctx)
        const pAfterTp = driver.observePlayer()
        if (chebyshevDist(pBefore.x, pBefore.y, pAfterTp.x, pAfterTp.y) >= 3) {
          stallCount = 0
          continue
        }
      }
    }

    // Narrow 2-subtile Maggot Lair tunnels (`L62..L64`): proactively clear blocking monsters
    // in front of the player instead of spending 85 frames bumping into a packed Scarab/Maggot line.
    if (
      clearBlockers &&
      blockerClears < 20 &&
      pBefore.areaId >= 62 &&
      pBefore.areaId <= 64 &&
      clearImmediateBlocker(driver, tracker, pBefore.areaId, Math.min(endFrame, driver.frame + 240), 6)
    ) {
      blockerClears += 1
      stallCount = 0
      continue
    }

    const chunk = Math.min(85, endFrame - driver.frame)
    if (chunk <= 0) break
    // Hell Sorceress (`cls=1`): Teleport (`54`) past Hell packs & walls instead of walking on foot,
    // avoiding teleporting away while our own recent missile could still be active in a deactivating room
    // (small `<= 24`-room temples like L94..L99, L58, L61 never deactivate rooms so Teleport stays instant!).
    const sorcSmallWalkArea =
      tracker.charClass === 1 && readGeneratedLevelRooms(driver.adapter, pBefore.areaId).length <= 24
    const sorcOwnMissileWindow =
      !sorcSmallWalkArea &&
      driver.frame < tracker.lastCastFrame + (tracker.lastCastSkill === 64 ? 65 : 40) &&
      countActiveMissiles(driver) > 0
    if (
      tracker.difficulty === 2 &&
      tracker.charClass === 1 &&
      stallCount === 0 &&
      !ZERO_MONSTER_LEVELS.has(pBefore.areaId) &&
      pBefore.mana >= 30 &&
      !sorcOwnMissileWindow &&
      chebyshevDist(pBefore.x, pBefore.y, targetX, targetY) >= 8 &&
      endFrame - driver.frame >= 14
    ) {
      const grid = readLoadedCollisionGrid(driver.adapter)
      const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
      const pathRes = findPath(grid, { x: pBefore.x, y: pBefore.y }, { x: targetX, y: targetY }, {
        arrivalRadius,
        maxNodes: 8000,
        closedDoors,
        allowClosedDoors: true,
      })
      const curTargetDist = chebyshevDist(pBefore.x, pBefore.y, targetX, targetY)
      let hopTile: ObservedPoint | null = null
      if (pathRes.waypoints.length >= 2) {
        // Strictly follow valid A* path waypoints (never blind straight-line jumps into walled Kurast huts!)
        for (let wi = pathRes.waypoints.length - 1; wi >= 0; wi--) {
          const wp = pathRes.waypoints[wi]!
          const d = chebyshevDist(pBefore.x, pBefore.y, wp.x, wp.y)
          if (d >= 5 && d <= 18 && chebyshevDist(wp.x, wp.y, targetX, targetY) <= curTargetDist - 2) {
            hopTile = wp
            break
          }
        }
      }
      if (hopTile !== null) {
        driver.selectSkill('right', 54) // Teleport
        driver.sendC2S(encodeRightSkillOnLocation(hopTile.x, hopTile.y))
        driver.stepFrames(Math.min(11, endFrame - driver.frame), () => {
          if (shouldStopForHellHeal(driver, tracker)) return true
          return options.stopWhen !== undefined && options.stopWhen()
        })
        const pTele = driver.observePlayer()
        if (chebyshevDist(pBefore.x, pBefore.y, pTele.x, pTele.y) >= 3) {
          stallCount = 0
          continue
        }
      }
    }

    // Hell Necromancer (`cls=2`): proactively cast Decrepify (`87`: -50% speed, -50% damage) on any hostile
    // closing within `<= 11` subtiles while traversing dungeons!
    if (
      tracker.difficulty === 2 &&
      tracker.charClass === 2 &&
      !options.skipBuffs &&
      !ZERO_MONSTER_LEVELS.has(pBefore.areaId) &&
      pBefore.mana >= 15 &&
      driver.frame - tracker.lastDecrepifyFrame >= 80 &&
      endFrame - driver.frame >= 14 &&
      pBefore.learnedSkills.some((s) => s.skillId === 87 && s.level > 0)
    ) {
      const threatNec = listTargetableHostiles(driver, pBefore.areaId).find(
        (m) => chebyshevDist(pBefore.x, pBefore.y, m.x, m.y) <= 11,
      )
      if (threatNec !== undefined) {
        tracker.lastDecrepifyFrame = driver.frame
        driver.selectSkill('right', 87)
        driver.sendC2S(encodeRightSkillOnLocation(threatNec.x, threatNec.y))
        driver.stepFrames(Math.min(10, endFrame - driver.frame), () => shouldStopForHellHeal(driver, tracker))
        maintainVitals(driver, 68, 35, tracker)
      }
    }

    const isHell = tracker.difficulty === 2
    const hasNormPot = hasNormalHealPotion(driver)
    const hasRejuvPot = hasRejuvPotion(driver)
    const stopNormalPct = isHell ? 82 : 72
    const stopRejuvPct = isHell ? 70 : 58
    const curPotCount = countHealPotions(driver)
    const curStrongNonRejuv = isHell ? countNonRejuvHealPotions(driver) : curPotCount
    const canEmergencyTp =
      !options.skipBuffs &&
      !tracker.inEmergencyRefill &&
      !ZERO_MONSTER_LEVELS.has(pBefore.areaId) &&
      (isHell
        ? driver.frame - tracker.lastRefillAttemptFrame >= 200 && hasTownPortalScroll(driver)
        : curPotCount <= 3) &&
      budgetLeft(driver, 900) >= 700
    const outOfPotsForTp = isHell
      ? curStrongNonRejuv <= (tracker.charClass === 3 ? 12 : 8)
      : curPotCount <= 3
    let triggeredHealStop = false
    const walkStopPredicate = (): boolean => {
      const pNow = driver.observePlayer()
      if (pNow.hp <= 0) {
        triggeredHealStop = true
        return true
      }
      const canNorm =
        hasNormPot &&
        (isHell
          ? driver.frame - tracker.lastNormalHealFrame >= 60 ||
            (pNow.hp * 100 < pNow.maxHp * 65 && driver.frame - tracker.lastNormalHealFrame >= 16) ||
            (!hasRejuvPot &&
              pNow.hp * 100 < pNow.maxHp * 55 &&
              driver.frame - tracker.lastNormalHealFrame >= 10)
          : canDrinkNormalHealNow(driver))
      if (canDrinkHealAtCurrentHp(pNow.hp, pNow.maxHp, canNorm, hasRejuvPot, stopNormalPct, stopRejuvPct)) {
        triggeredHealStop = true
        return true
      }
      if (
        canEmergencyTp &&
        outOfPotsForTp &&
        pNow.maxHp > 0 &&
        pNow.hp * 100 < pNow.maxHp * (isHell ? 100 : 65) &&
        (!isHell ||
          curStrongNonRejuv <= 5 ||
          !listTargetableHostiles(driver, pNow.areaId).some(
            (m) => chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
          ))
      ) {
        triggeredHealStop = true
        return true
      }
      return options.stopWhen !== undefined && options.stopWhen()
    }

    if (options.defensiveWalk === true) {
      const defEnd = Math.min(endFrame, driver.frame + chunk)
      let defStuck = 0
      let defLastX = -1
      let defLastY = -1
      while (driver.frame < defEnd) {
        if (walkStopPredicate()) break
        const pW = driver.observePlayer()
        if (chebyshevDist(pW.x, pW.y, targetX, targetY) <= arrivalRadius) break
        if (pW.x === defLastX && pW.y === defLastY) {
          if (++defStuck >= 2) break
        } else {
          defStuck = 0
          defLastX = pW.x
          defLastY = pW.y
        }
        const gridW = readLoadedCollisionGrid(driver.adapter)
        const closedDoorsW = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
        const pathW = findPath(gridW, { x: pW.x, y: pW.y }, { x: targetX, y: targetY }, {
          arrivalRadius: Math.max(1, arrivalRadius - 1),
          closedDoors: closedDoorsW,
          allowClosedDoors: true,
          waypointMaxStep: 10,
        })
        if (pathW.doorsAlongPath.length > 0) {
          const nextDoor = pathW.doorsAlongPath[0]!
          if (chebyshevDist(pW.x, pW.y, nextDoor.x, nextDoor.y) <= 4) {
            driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, nextDoor.unitId))
            driver.stepFrames(Math.min(5, defEnd - driver.frame), walkStopPredicate)
            continue
          }
        }
        const nextWp = pathW.waypoints.find((w) => w.x !== pW.x || w.y !== pW.y)
        if (nextWp === undefined) break
        driver.sendC2S(encodeWalkToLocation(nextWp.x, nextWp.y))
        driver.stepFrames(Math.min(6, defEnd - driver.frame), walkStopPredicate)
      }
    } else {
      driver.walkTo(targetX, targetY, {
        arrivalRadius,
        maxFrames: chunk,
        engageBlockingMonsters: false,
        stopWhen: walkStopPredicate,
      })
    }

    assertPlayerAlive(driver, ctx)
    if (triggeredHealStop) {
      maintainVitals(driver, isHell ? 68 : 72, 35, tracker)
      emergencyTownRefillIfOutOfPotions(driver, tracker, isHell ? 55 : 72, 3)
      if (!isHell && driver.frame > frameAtIterStart) continue
    }
    if (options.stopWhen !== undefined && options.stopWhen()) {
      return { reached: true, framesUsed: driver.frame - startFrame, clearedBlocker: blockerClears > 0 }
    }
    const pAfter = driver.observePlayer()
    if (chebyshevDist(pAfter.x, pAfter.y, targetX, targetY) <= arrivalRadius) {
      return { reached: true, framesUsed: driver.frame - startFrame, clearedBlocker: blockerClears > 0 }
    }

    const moved = chebyshevDist(pBefore.x, pBefore.y, pAfter.x, pAfter.y)
    if (moved <= 2) {
      const isNarrowMaggot = tracker.difficulty === 2 && (pAfter.areaId === 62 || pAfter.areaId === 63)
      const maxBlockerClears = tracker.difficulty !== 2 ? 8 : isNarrowMaggot ? 10 : 2
      const clearRadius = tracker.difficulty !== 2 ? 7 : isNarrowMaggot ? 6 : 4
      const clearBudget = tracker.difficulty !== 2 ? 240 : isNarrowMaggot ? 160 : 90
      if (clearBlockers && blockerClears < maxBlockerClears && !ZERO_MONSTER_LEVELS.has(pAfter.areaId)) {
        if (
          clearImmediateBlocker(
            driver,
            tracker,
            pAfter.areaId,
            Math.min(endFrame, driver.frame + clearBudget),
            clearRadius,
          )
        ) {
          blockerClears += 1
          stallCount = 0
          continue
        }
      }
      stallCount += 1
      if (stallCount >= 2 || driver.frame === frameAtIterStart) {
        break
      }
    } else {
      stallCount = 0
    }
  }

  const pFinal = driver.observePlayer()
  const reached =
    (options.stopWhen !== undefined && options.stopWhen()) ||
    chebyshevDist(pFinal.x, pFinal.y, targetX, targetY) <= arrivalRadius
  return { reached, framesUsed: driver.frame - startFrame, clearedBlocker: blockerClears > 0 }
}

function navigateL107ToL108Safe(
  driver: BotDriver,
  tracker: SweepTracker,
  maxFrames = 3_200,
): boolean {
  if (driver.currentAreaId === 108) return true
  const endFrame = Math.min(driver.maxFrames - 25, driver.frame + maxFrames)
  const target: ObservedPoint = { x: 7794, y: 5555 }
  const allowedLevels = new Set<number>([107, 108])
  const rooms107 = readGeneratedLevelRooms(driver.adapter, 107)
  const rooms108 = readGeneratedLevelRooms(driver.adapter, 108)
  const isPlayableUnloaded = (x: number, y: number): boolean => {
    for (const r of rooms107) {
      if (x >= r.subX && x < r.subX + r.subW && y >= r.subY && y < r.subY + r.subH) {
        return r.levelPresetId !== 836
      }
    }
    for (const r of rooms108) {
      if (x >= r.subX && x < r.subX + r.subW && y >= r.subY && y < r.subY + r.subH) {
        return r.levelPresetId !== 836
      }
    }
    return false
  }
  const visited = new Set<string>()
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const

  while (driver.frame < endFrame) {
    assertPlayerAlive(driver, 'navigateL107ToL108Safe')
    maintainVitals(driver, 72, 35)
    ensureClassBuffs(driver, tracker)
    const pNow = driver.observePlayer()
    if (pNow.areaId === 108 && pNow.y <= 5575) return true
    if (!allowedLevels.has(pNow.areaId)) return driver.currentAreaId === 108
    visited.add(`${Math.floor(pNow.x / 16)},${Math.floor(pNow.y / 16)}`)

    // Clear body-blocking bridge monsters (`cls=72` etc.) on the narrow 5-tile causeway before stepping!
    const bridgeBlocker = listTargetableHostiles(driver, pNow.areaId).find(
      (m) => chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 9,
    )
    if (bridgeBlocker !== undefined) {
      fightAndKillTarget(driver, tracker, pNow.areaId, bridgeBlocker, Math.min(endFrame, driver.frame + 360), 36)
      continue
    }

    const grid = readLoadedCollisionGrid(driver.adapter)
    const qx: number[] = [pNow.x]
    const qy: number[] = [pNow.y]
    const qDist: number[] = [0]
    const qParent: number[] = [-1]
    const seen = new Set<number>([(pNow.x & 0xffff) | ((pNow.y & 0xffff) << 16)])
    let head = 0
    let bestTargetIdx = -1
    let bestTargetDistSq = Number.MAX_SAFE_INTEGER
    let bestFrontierIdx = -1
    let bestFrontierScore = Number.MAX_SAFE_INTEGER
    let bestUnvisIdx = -1
    let bestUnvisScore = Number.MAX_SAFE_INTEGER

    while (head < qx.length && head < 45000) {
      const cx = qx[head]!
      const cy = qy[head]!
      const cd = qDist[head]!
      let touchesUnloaded = false
      for (let d = 0; d < 4; d++) {
        const nx = cx + dirs[d]![0]
        const ny = cy + dirs[d]![1]
        if (grid.getMask(nx, ny) === null) {
          if (isPlayableUnloaded(nx, ny)) touchesUnloaded = true
          continue
        }
        if (!grid.isWalkable(nx, ny)) continue
        const nLvl = grid.getLevelIdAt(nx, ny)
        if (nLvl === null || !allowedLevels.has(nLvl)) continue
        const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
        if (seen.has(k)) continue
        seen.add(k)
        qx.push(nx)
        qy.push(ny)
        qDist.push(cd + 1)
        qParent.push(head)
      }
      const dSqT = distSq(cx, cy, target.x, target.y)
      if (dSqT < bestTargetDistSq) {
        bestTargetDistSq = dSqT
        bestTargetIdx = head
      }
      if (head > 0) {
        const bk = `${Math.floor(cx / 16)},${Math.floor(cy / 16)}`
        if (!visited.has(bk)) {
          const score = Math.sqrt(dSqT) + cd * 0.08
          if (touchesUnloaded) {
            if (score < bestFrontierScore) {
              bestFrontierScore = score
              bestFrontierIdx = head
            }
          } else if (score < bestUnvisScore) {
            bestUnvisScore = score
            bestUnvisIdx = head
          }
        }
      }
      head++
    }

    const chosenIdx =
      bestTargetIdx >= 0 && bestTargetDistSq <= 10 * 10
        ? bestTargetIdx
        : bestFrontierIdx >= 0
          ? bestFrontierIdx
          : bestUnvisIdx >= 0
            ? bestUnvisIdx
            : bestTargetIdx
    if (chosenIdx <= 0) {
      if (clearImmediateBlocker(driver, tracker, pNow.areaId, endFrame, 8)) continue
      break
    }

    // Reconstruct path and walk in ~20-subtile hops along the causeway.
    const chain: ObservedPoint[] = []
    for (let cur = chosenIdx; cur >= 0; cur = qParent[cur]!) {
      chain.push({ x: qx[cur]!, y: qy[cur]! })
    }
    chain.reverse()
    const hopIdx = Math.min(chain.length - 1, 20)
    const hop = chain[hopIdx]!
    walkSafe(driver, tracker, hop.x, hop.y, {
      arrivalRadius: 3,
      maxFrames: Math.min(180, endFrame - driver.frame),
      stopWhen: () => driver.currentAreaId === 108 && driver.observePlayer().y <= 5575,
      context: 'bridgeL107ToL108',
    })
    const pAfterHop = driver.observePlayer()
    if (chebyshevDist(pAfterHop.x, pAfterHop.y, hop.x, hop.y) <= 8) {
      visited.add(`${Math.floor(hop.x / 16)},${Math.floor(hop.y / 16)}`)
    }
  }
  return driver.currentAreaId === 108
}

function navigateOutdoorSafe(
  driver: BotDriver,
  tracker: SweepTracker,
  destAreaId: number,
  maxFrames = 2_600,
): boolean {
  const targetLvl = destAreaId | 0
  if (driver.currentAreaId === targetLvl) return true
  if (driver.currentAreaId === 107 && targetLvl === 108) {
    return navigateL107ToL108Safe(driver, tracker, Math.max(maxFrames, 3_200))
  }
  const endFrame = Math.min(driver.maxFrames - 25, driver.frame + maxFrames)
  const actLevels = readActLevels(driver.adapter)
  const startLvl = driver.currentAreaId
  const srcBox = actLevels.find((l) => l.levelId === startLvl)
  const destBox = actLevels.find((l) => l.levelId === targetLvl)
  if (destBox === undefined) {
    return driver.navigateToAdjacentOutdoorLevel(targetLvl, {
      maxFrames: Math.min(maxFrames, endFrame - driver.frame),
      engageBlockingMonsters: false,
    })
  }

  // Build persistent border sweep waypoints along the shared border segment between `srcBox` and `destBox`.
  const borderWaypoints: ObservedPoint[] = []
  if (startLvl === 107 && targetLvl === 108) {
    // River of Flame (`L107`) connects to Chaos Sanctuary (`L108`) solely at the central bridge (`x≈7795, y≈5600`).
    // Use a single bridge-exit goal so `findBestFrontierTile` navigates cleanly around the S-curve lava bend!
    borderWaypoints.push({ x: 7795, y: 5605 })
  } else if (srcBox !== undefined) {
    const plr0 = driver.observePlayer()
    const sx0 = srcBox.subX
    const sy0 = srcBox.subY
    const sx1 = srcBox.subX + srcBox.subW
    const sy1 = srcBox.subY + srcBox.subH
    const dx0 = destBox.subX
    const dy0 = destBox.subY
    const dx1 = destBox.subX + destBox.subW
    const dy1 = destBox.subY + destBox.subH
    const overlapX0 = Math.max(sx0, dx0)
    const overlapX1 = Math.min(sx1, dx1)
    const overlapY0 = Math.max(sy0, dy0)
    const overlapY1 = Math.min(sy1, dy1)
    const STEP = 36

    const buildSweep = (pts: readonly ObservedPoint[]) => {
      let nearestIdx = 0
      let bestD = Number.MAX_SAFE_INTEGER
      for (let i = 0; i < pts.length; i++) {
        const d = distSq(plr0.x, plr0.y, pts[i]!.x, pts[i]!.y)
        if (d < bestD) {
          bestD = d
          nearestIdx = i
        }
      }
      if (nearestIdx <= pts.length - 1 - nearestIdx) {
        for (let i = nearestIdx; i >= 0; i--) borderWaypoints.push(pts[i]!)
        for (let i = nearestIdx + 1; i < pts.length; i++) borderWaypoints.push(pts[i]!)
      } else {
        for (let i = nearestIdx; i < pts.length; i++) borderWaypoints.push(pts[i]!)
        for (let i = nearestIdx - 1; i >= 0; i--) borderWaypoints.push(pts[i]!)
      }
    }

    if (startLvl === 107 && targetLvl === 108) {
      // River of Flame -> Chaos Sanctuary uses the narrow `LvlPrest 855/856` causeway (`x ~ 7794`).
      borderWaypoints.push(
        { x: 7794, y: 5830 },
        { x: 7794, y: 5750 },
        { x: 7794, y: 5670 },
        { x: 7794, y: 5575 },
      )
    } else if (overlapX1 - overlapX0 >= 20 && (Math.abs(sy0 - dy1) <= 20 || Math.abs(sy1 - dy0) <= 20)) {
      const borderY = Math.abs(sy0 - dy1) <= 20 ? sy0 + 14 : sy1 - 14
      const raw: ObservedPoint[] = []
      for (let x = overlapX0 + 16; x <= overlapX1 - 16; x += STEP) raw.push({ x, y: borderY })
      if (raw.length === 0) raw.push({ x: (overlapX0 + overlapX1) >> 1, y: borderY })
      buildSweep(raw)
    } else if (
      overlapY1 - overlapY0 >= 20 &&
      (Math.abs(sx0 - dx1) <= 20 || Math.abs(sx1 - dx0) <= 20)
    ) {
      const borderX = Math.abs(sx0 - dx1) <= 20 ? sx0 + 14 : sx1 - 14
      const raw: ObservedPoint[] = []
      for (let y = overlapY0 + 16; y <= overlapY1 - 16; y += STEP) raw.push({ x: borderX, y })
      if (raw.length === 0) raw.push({ x: borderX, y: (overlapY0 + overlapY1) >> 1 })
      buildSweep(raw)
    }
  }

  const visitedBuckets = new Set<string>()
  let borderCursor = 0
  let prevX = -1
  let prevY = -1
  let stallRounds = 0
  let waypointHops = 0

  while (driver.frame < endFrame) {
    assertPlayerAlive(driver, `navigateOutdoorSafe(L${startLvl}->L${targetLvl})`)
    maintainVitals(driver, 68, 35, tracker)
    ensureClassBuffs(driver, tracker)
    setTravelAura(driver, tracker)

    const plr = driver.observePlayer()
    if (plr.areaId === targetLvl) {
      // Step 8 subtiles further inside `targetLvl` so player is cleanly past the border.
      const grid = readLoadedCollisionGrid(driver.adapter)
      const destCx = destBox.subX + (destBox.subW >> 1)
      const destCy = destBox.subY + (destBox.subH >> 1)
      const dx = destCx - plr.x
      const dy = destCy - plr.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const tx = Math.round(plr.x + (dx / len) * 8)
      const ty = Math.round(plr.y + (dy / len) * 8)
      const walkTile = findNearestWalkableTile(grid, tx, ty, { maxRadius: 8, requiredLevelId: targetLvl })
      if (walkTile !== null && (walkTile.x !== plr.x || walkTile.y !== plr.y)) {
        walkSafe(driver, tracker, walkTile.x, walkTile.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(60, endFrame - driver.frame),
          context: `penetrateOutdoor(L${targetLvl})`,
        })
      }
      return driver.currentAreaId === targetLvl
    }

    const grid = readLoadedCollisionGrid(driver.adapter)
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
    const biasX = Math.max(destBox.subX + 16, Math.min(destBox.subX + Math.max(16, destBox.subW - 16), plr.x))
    const biasY = Math.max(destBox.subY + 16, Math.min(destBox.subY + Math.max(16, destBox.subH - 16), plr.y))
    const biasTarget: ObservedPoint = { x: biasX, y: biasY }

    let stepGoal: ObservedPoint | null = null
    let walkingBorderWaypoint = false
    if (grid.rooms.some((r) => r.levelId === targetLvl)) {
      const bfsHit = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
        biasTarget,
        closedDoors,
        preferLevelId: targetLvl,
        maxNodes: 20000,
      })
      if (bfsHit !== null && grid.getLevelIdAt(bfsHit.x, bfsHit.y) === targetLvl) {
        stepGoal = bfsHit
      }
    }

    if (stepGoal === null && borderCursor < borderWaypoints.length) {
      while (
        borderCursor < borderWaypoints.length &&
        chebyshevDist(plr.x, plr.y, borderWaypoints[borderCursor]!.x, borderWaypoints[borderCursor]!.y) <= 16
      ) {
        borderCursor++
        waypointHops = 0
      }
      if (borderCursor < borderWaypoints.length) {
        const bp = borderWaypoints[borderCursor]!
        // When the border waypoint is >35 subtiles away (in unloaded rooms, possibly behind desert ruins),
        // route via `findBestFrontierTile` biased toward `bp` so BFS goes cleanly around walls!
        if (chebyshevDist(plr.x, plr.y, bp.x, bp.y) > 35) {
          const frontier = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
            biasTarget: bp,
            visitedBuckets,
            bucketSize: 14,
            closedDoors,
            preferLevelId: targetLvl,
            maxNodes: 20000,
          })
          stepGoal = frontier ?? bp
        } else {
          stepGoal = bp
        }
        walkingBorderWaypoint = true
      }
    }

    if (stepGoal === null) {
      visitedBuckets.add(`${Math.floor(plr.x / 14)},${Math.floor(plr.y / 14)}`)
      stepGoal = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
        biasTarget,
        visitedBuckets,
        bucketSize: 14,
        closedDoors,
        preferLevelId: targetLvl,
        maxNodes: 20000,
      })
    }

    if (stepGoal === null) {
      if (visitedBuckets.size > 1) {
        visitedBuckets.clear()
        visitedBuckets.add(`${Math.floor(plr.x / 14)},${Math.floor(plr.y / 14)}`)
        stepGoal = biasTarget
      } else {
        break
      }
    }

    const targetLoadedAtStart = grid.rooms.some((r) => r.levelId === targetLvl)
    const res = walkSafe(driver, tracker, stepGoal.x, stepGoal.y, {
      arrivalRadius: walkingBorderWaypoint ? 8 : 3,
      maxFrames: Math.min(walkingBorderWaypoint ? 200 : 120, endFrame - driver.frame),
      stopWhen: () => {
        if (driver.currentAreaId === targetLvl) return true
        // Interrupt border sweep only when a NEW `targetLvl` room loads (avoids aborting on frame 0
        // when `targetLvl` was already loaded across a wall, e.g., L26 Monastery Gate -> L7).
        if (walkingBorderWaypoint && !targetLoadedAtStart) {
          const g = readLoadedCollisionGrid(driver.adapter)
          if (g.rooms.some((r) => r.levelId === targetLvl)) return true
        }
        return false
      },
      context: `outdoorStep(L${startLvl}->L${targetLvl})`,
    })

    const pAfter = driver.observePlayer()
    const moved = chebyshevDist(plr.x, plr.y, pAfter.x, pAfter.y)
    if (walkingBorderWaypoint && borderCursor < borderWaypoints.length) {
      const bp = borderWaypoints[borderCursor]!
      waypointHops++
      const nearBp = chebyshevDist(pAfter.x, pAfter.y, bp.x, bp.y) <= 18
      if (nearBp || (moved <= 3 && stallRounds >= 1) || waypointHops >= 8) {
        borderCursor++
        waypointHops = 0
      } else if (moved <= 3) {
        visitedBuckets.add(`${Math.floor(stepGoal.x / 14)},${Math.floor(stepGoal.y / 14)}`)
      }
    }

    if (moved <= 2 && pAfter.x === prevX && pAfter.y === prevY) {
      stallRounds++
      visitedBuckets.add(`${Math.floor(stepGoal.x / 14)},${Math.floor(stepGoal.y / 14)}`)
      if (stallRounds >= 8 && borderCursor >= borderWaypoints.length) break
    } else {
      stallRounds = 0
      prevX = pAfter.x
      prevY = pAfter.y
    }
  }

  // Fallback for outdoor levels split by long walls/ruins: use Room2-graph BFS toward `destBox`!
  if (driver.currentAreaId !== targetLvl && driver.frame + 120 < endFrame) {
    const borderGoal =
      borderWaypoints[0] ?? {
        x: destBox.subX + (destBox.subW >> 1),
        y: destBox.subY + (destBox.subH >> 1),
      }
    const isDestLoaded = () =>
      driver.currentAreaId === targetLvl ||
      readLoadedCollisionGrid(driver.adapter).rooms.some((r) => r.levelId === targetLvl)
    exploreMazeForTarget(
      driver,
      tracker,
      startLvl,
      borderGoal,
      isDestLoaded,
      Math.max(0, endFrame - driver.frame - 160),
    )
    if (driver.currentAreaId !== targetLvl && driver.frame < endFrame) {
      const grid = readLoadedCollisionGrid(driver.adapter)
      const pNow = driver.observePlayer()
      const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
      const hit = findBestFrontierTile(grid, { x: pNow.x, y: pNow.y }, {
        biasTarget: borderGoal,
        closedDoors,
        preferLevelId: targetLvl,
        maxNodes: 20000,
      })
      if (hit !== null) {
        walkSafe(driver, tracker, hit.x, hit.y, {
          arrivalRadius: 2,
          maxFrames: Math.min(200, endFrame - driver.frame),
          stopWhen: () => driver.currentAreaId === targetLvl,
          context: `crossOutdoorBorder(L${startLvl}->L${targetLvl})`,
        })
      }
    }
  }
  return driver.currentAreaId === targetLvl
}

function waitPortalCooldownSafe(
  driver: BotDriver,
  tracker: SweepTracker,
  endFrame: number,
  context: string,
): void {
  while (driver.frame < endFrame) {
    assertPlayerAlive(driver, context)
    maintainVitals(driver, 75, 35, tracker)
    const plr = driver.observePlayer()
    if (plr.portalCooldownRemainingMs <= 0) break
    const waitChunk = Math.min(12, Math.ceil(plr.portalCooldownRemainingMs / 40) + 1, endFrame - driver.frame)
    if (waitChunk <= 0) break
    driver.stepFrames(waitChunk)
  }
}

function usePortalSafe(
  driver: BotDriver,
  tracker: SweepTracker,
  portalClassId: number,
  destAreaId: number,
  maxFrames = 600,
): boolean {
  const startArea = driver.currentAreaId
  if (destAreaId > 0 && startArea === destAreaId) return true
  const endFrame = Math.min(driver.maxFrames - 20, driver.frame + maxFrames)

  const findPortal = (): ObservedObject | undefined => {
    const plr = driver.observePlayer()
    const matches = readActiveUnits(driver.adapter).objects.filter(
      (o) =>
        o.levelId === startArea &&
        o.classId === portalClassId &&
        (destAreaId <= 0 || o.portalDestLevelId === destAreaId || o.portalDestLevelId === 0),
    )
    if (matches.length === 0) return undefined
    matches.sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
    return matches[0]
  }

  let portal = findPortal()
  if (portal === undefined) return false

  const isEmergencyFieldTp = portalClassId === OBJ_TOWN_PORTAL && !ZERO_MONSTER_LEVELS.has(startArea)
  const isDurielPortal = portalClassId === DURIEL_LAIR_PORTAL_CLASS_ID
  const resolvePortalWalkPt = (pObj: ObservedObject): ObservedPoint => {
    if (!isDurielPortal) return { x: pObj.x, y: pObj.y }
    const g = readLoadedCollisionGrid(driver.adapter)
    return findNearestWalkableTile(g, pObj.x, pObj.y, { maxRadius: 6 }) ?? { x: pObj.x, y: pObj.y }
  }
  const initPortalGoal = resolvePortalWalkPt(portal)
  walkSafe(driver, tracker, initPortalGoal.x, initPortalGoal.y, {
    arrivalRadius: isDurielPortal ? 2 : 3,
    maxFrames: Math.min(isDurielPortal ? 500 : 350, endFrame - driver.frame),
    clearBlockers: portalClassId !== OBJ_TOWN_PORTAL && !isEmergencyFieldTp && !isDurielPortal,
    context: `walkToPortal(L${startArea}->L${destAreaId})`,
  })

  // Wait for newly-cast Town Portal (`59`) or crumbling Duriel Lair wall (`100`) to finish opening (`animMode === 2`)!
  if (portalClassId === OBJ_TOWN_PORTAL || portalClassId === DURIEL_LAIR_PORTAL_CLASS_ID) {
    const openWaitMax = portalClassId === DURIEL_LAIR_PORTAL_CLASS_ID ? 150 : 45
    const openWaitEnd = Math.min(endFrame, driver.frame + openWaitMax)
    while (driver.frame < openWaitEnd) {
      const curP = findPortal()
      if (curP === undefined || curP.animMode === 2) break
      assertPlayerAlive(driver, `waitPortalOpen(L${startArea}->L${destAreaId})`)
      maintainVitals(driver, 75, 35, tracker)
      driver.stepFrames(Math.min(6, openWaitEnd - driver.frame), () => {
        const p = findPortal()
        return p === undefined || p.animMode === 2
      })
    }
  }

  waitPortalCooldownSafe(driver, tracker, endFrame, `portalCooldown(L${startArea}->L${destAreaId})`)
  if (portalClassId !== OBJ_TOWN_PORTAL) {
    waitForMissilesToSettle(driver, tracker)
  }

  // In Hell with an Act 2 Merc, let an in-progress merc attack/Jab (`animMode 4/5/7..11/14`) finish before
  // clicking a Town Portal so `src/server/` does not emit a stale `S2C 0x4D` or leave `mode=14` in town!
  const waitMercIdleBeforeTownWarp = (): void => {
    if (
      tracker.difficulty !== 2 ||
      !tracker.hireAct2Merc ||
      portalClassId !== OBJ_TOWN_PORTAL ||
      ZERO_MONSTER_LEVELS.has(startArea)
    ) {
      return
    }
    const mercWaitEnd = Math.min(endFrame, driver.frame + 30)
    while (driver.frame < mercWaitEnd) {
      const pMerc = driver.observePlayer()
      if (pMerc.maxHp > 0 && pMerc.hp * 100 < pMerc.maxHp * 60) break
      const merc = readActiveUnits(driver.adapter).monsters.find(
        (mo) => mo.levelId === startArea && mo.classId === 338 && mo.isFriendly && !mo.isDead,
      )
      if (merc === undefined || merc.animMode === 1 || merc.animMode === 2 || merc.animMode === 15) break
      assertPlayerAlive(driver, `waitMercIdleBeforeTp(L${startArea}->L${destAreaId})`)
      maintainVitals(driver, 82, 35, tracker)
      // Step 1 frame at a time so we catch the exact 1-frame `mode 14 -> mode 1` window between Jabs!
      driver.stepFrames(1)
    }
  }

  const isArrived = () =>
    destAreaId > 0 ? driver.currentAreaId === destAreaId : driver.currentAreaId !== startArea

  const maxPortalAttempts = portalClassId === DURIEL_LAIR_PORTAL_CLASS_ID ? 10 : 6
  for (let attempt = 0; attempt < maxPortalAttempts && !isArrived() && driver.frame < endFrame; attempt++) {
    assertPlayerAlive(driver, `usePortalSafe(L${startArea}->L${destAreaId})`)
    maintainVitals(driver, 75, 35, tracker)
    portal = findPortal()
    if (portal === undefined) break
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, portal.x, portal.y) > (isDurielPortal ? 3 : 2)) {
      const pGoal = resolvePortalWalkPt(portal)
      walkSafe(driver, tracker, pGoal.x, pGoal.y, {
        arrivalRadius: 1,
        maxFrames: Math.min(isDurielPortal ? 180 : 80, endFrame - driver.frame),
        clearBlockers: portalClassId !== OBJ_TOWN_PORTAL && !isEmergencyFieldTp && !isDurielPortal && attempt >= 1,
        context: `reapproachPortal(L${startArea}->L${destAreaId})`,
      })
    }
    if (driver.frame >= endFrame) break
    waitMercIdleBeforeTownWarp()
    if (driver.frame >= endFrame) break
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
    if (tracker.difficulty === 2) {
      driver.stepFrames(Math.min(18, endFrame - driver.frame), () => {
        if (isArrived()) return true
        return shouldStopForHellHeal(driver, tracker)
      })
    } else {
      const waitEnd = Math.min(endFrame, driver.frame + 18)
      while (driver.frame < waitEnd && !isArrived()) {
        maintainVitals(driver, 75, 35, tracker)
        driver.stepFrames(Math.min(4, waitEnd - driver.frame), isArrived)
      }
    }
    if (isArrived()) return true
    if (tracker.difficulty === 2) maintainVitals(driver, 86, 35, tracker)
  }
  return isArrived()
}

function getTownWaypointAnchor(driver: BotDriver, areaId: number): ObservedPoint | null {
  if (areaId === 40) {
    const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
    if (l40 !== undefined) return { x: l40.subX + 69, y: l40.subY + 84 }
  } else if (areaId === 75) {
    return { x: 5159, y: 5049 }
  } else if (areaId === 103) {
    return { x: 5044, y: 5019 }
  } else if (areaId === 109) {
    return { x: 5114, y: 5069 }
  }
  return null
}

function useWaypointRobust(
  driver: BotDriver,
  tracker: SweepTracker,
  destAreaId: number,
  maxFrames = 900,
): boolean {
  if (driver.currentAreaId === destAreaId) return true
  const endFrame = Math.min(driver.maxFrames - 20, driver.frame + maxFrames)
  const curArea = driver.currentAreaId
  const findLoadedWp = () =>
    readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === curArea)

  if (findLoadedWp() === undefined) {
    const anchor = getTownWaypointAnchor(driver, curArea)
    if (anchor !== null && driver.frame < endFrame) {
      walkSafe(driver, tracker, anchor.x, anchor.y, {
        arrivalRadius: 5,
        maxFrames: Math.min(450, endFrame - driver.frame),
        context: `townWpAnchor(L${curArea})`,
        stopWhen: () => {
          const wp = findLoadedWp()
          if (wp === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, wp.x, wp.y) <= 12
        },
      })
    } else if (!ZERO_MONSTER_LEVELS.has(curArea) && driver.frame < endFrame) {
      const rooms = readGeneratedLevelRooms(driver.adapter, curArea)
      for (const r of rooms) {
        const wpPre = r.presets.find(
          (p) =>
            p.unitType === 2 &&
            (p.classId === 119 ||
              p.classId === 145 ||
              p.classId === 156 ||
              p.classId === 157 ||
              p.classId === 237 ||
              p.classId === 238 ||
              p.classId === 288 ||
              p.classId === 323 ||
              p.classId === 324 ||
              p.classId === 398 ||
              p.classId === 402 ||
              p.classId === 429 ||
              p.classId === 494 ||
              p.classId === 496 ||
              p.classId === 511 ||
              p.classId === 539),
        )
        if (wpPre !== undefined) {
          walkSafe(driver, tracker, wpPre.x, wpPre.y, {
            arrivalRadius: 4,
            maxFrames: Math.min(450, endFrame - driver.frame),
            context: `fieldWpPreset(L${curArea})`,
            stopWhen: () => findLoadedWp() !== undefined,
          })
          break
        }
      }
    }
  }

  const pInit = driver.observePlayer()
  if (pInit.isInteracting && pInit.interactUnitId !== 0 && pInit.interactType === C2S_UNIT_TYPE_MONSTER) {
    driver.sendC2S(encodeNpcCancel(pInit.interactUnitId, C2S_UNIT_TYPE_MONSTER))
    driver.stepFrames(2)
  }

  const loadedWp = findLoadedWp()
  if (loadedWp !== undefined && driver.frame < endFrame) {
    walkSafe(driver, tracker, loadedWp.x, loadedWp.y, {
      arrivalRadius: tracker.difficulty === 2 ? 1 : 3,
      maxFrames: Math.min(250, endFrame - driver.frame),
      context: `approachWp(L${curArea})`,
    })
  }
  waitPortalCooldownSafe(driver, tracker, endFrame, `wpCooldown(L${curArea}->L${destAreaId})`)
  if (driver.useWaypoint(destAreaId, { maxFrames: Math.max(200, endFrame - driver.frame) })) {
    return true
  }
  if (tracker.difficulty === 2 && driver.currentAreaId === curArea && driver.frame + 60 < endFrame) {
    const pRetry = driver.observePlayer()
    if (
      pRetry.isInteracting &&
      pRetry.interactUnitId !== 0 &&
      pRetry.interactType === C2S_UNIT_TYPE_MONSTER
    ) {
      driver.sendC2S(encodeNpcCancel(pRetry.interactUnitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(2)
    }
    const wp2 = findLoadedWp()
    if (wp2 !== undefined) {
      walkSafe(driver, tracker, wp2.x, wp2.y, {
        arrivalRadius: 1,
        maxFrames: Math.min(120, endFrame - driver.frame),
        context: `reapproachWp(L${curArea})`,
      })
    }
    return driver.useWaypoint(destAreaId, { maxFrames: Math.max(150, endFrame - driver.frame) })
  }
  return false
}

function roomRectsTouch(a: ObservedRoom2, b: ObservedRoom2): boolean {
  return (
    a.subX <= b.subX + b.subW + 2 &&
    a.subX + a.subW + 2 >= b.subX &&
    a.subY <= b.subY + b.subH + 2 &&
    a.subY + a.subH + 2 >= b.subY
  )
}

function clearImmediateBlocker(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  endFrame: number,
  radius = 8,
): boolean {
  const plr = driver.observePlayer()
  const blocker = listTargetableHostiles(driver, areaId).find(
    (m) => chebyshevDist(plr.x, plr.y, m.x, m.y) <= radius,
  )
  if (blocker === undefined) return false
  fightAndKillTarget(
    driver,
    tracker,
    areaId,
    blocker,
    Math.min(endFrame, driver.frame + (tracker.difficulty === 2 ? 260 : 240)),
    tracker.difficulty === 2 ? 16 : 14,
  )
  if (tracker.difficulty !== 2 && tracker.charClass === 1) {
    waitForMissilesToSettle(driver, tracker)
  }
  return true
}

function computeRoom2DistancesToGoal(
  rooms: readonly ObservedRoom2[],
  goalPoint: ObservedPoint,
): Map<number, number> {
  const dist = new Map<number, number>()
  const queue: ObservedRoom2[] = []
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (
      goalPoint.x >= r.subX &&
      goalPoint.x < r.subX + r.subW &&
      goalPoint.y >= r.subY &&
      goalPoint.y < r.subY + r.subH
    ) {
      dist.set(r.roomExPtr, 0)
      queue.push(r)
    }
  }
  if (queue.length === 0 && rooms.length > 0) {
    let best = rooms[0]!
    let bestD = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!
      const d = distSq(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), goalPoint.x, goalPoint.y)
      if (d < bestD) {
        bestD = d
        best = r
      }
    }
    dist.set(best.roomExPtr, 0)
    queue.push(best)
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!
    const d = dist.get(cur.roomExPtr)!
    for (let i = 0; i < rooms.length; i++) {
      const nb = rooms[i]!
      if (dist.has(nb.roomExPtr)) continue
      if (roomRectsTouch(cur, nb)) {
        dist.set(nb.roomExPtr, d + 1)
        queue.push(nb)
      }
    }
  }
  return dist
}

function computeRoom2DistancesToTargets(
  rooms: readonly ObservedRoom2[],
  targetRoomPtrs: ReadonlySet<number>,
): Map<number, number> {
  const dist = new Map<number, number>()
  const queue: ObservedRoom2[] = []
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (targetRoomPtrs.has(r.roomExPtr)) {
      dist.set(r.roomExPtr, 0)
      queue.push(r)
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!
    const d = dist.get(cur.roomExPtr)!
    for (let i = 0; i < rooms.length; i++) {
      const nb = rooms[i]!
      if (dist.has(nb.roomExPtr)) continue
      if (roomRectsTouch(cur, nb)) {
        dist.set(nb.roomExPtr, d + 1)
        queue.push(nb)
      }
    }
  }
  return dist
}

function exploreMazeForTarget(
  driver: BotDriver,
  tracker: SweepTracker,
  curLvl: number,
  goalPoint: ObservedPoint,
  isTargetLoaded: () => boolean,
  maxFrames: number,
): boolean {
  const endFrame = Math.min(driver.maxFrames - 30, driver.frame + maxFrames)
  const visitedRooms = new Set<number>()
  const roomFailCount = new Map<number, number>()
  const backtrackCount = new Map<number, number>()
  const frontierBuckets = new Set<string>()
  const initialRooms = readGeneratedLevelRooms(driver.adapter, curLvl)
  const roomHopsToGoal = computeRoom2DistancesToGoal(initialRooms, goalPoint)
  let resets = 0

  for (let step = 0; step < 260 && driver.frame < endFrame; step++) {
    assertPlayerAlive(driver, `exploreMazeForTarget(L${curLvl})`)
    if (isTargetLoaded()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== curLvl) break
    maintainVitals(driver, 68, 30, tracker)
    ensureClassBuffs(driver, tracker)
    const grid = readLoadedCollisionGrid(driver.adapter)
    const rooms = readGeneratedLevelRooms(driver.adapter, curLvl)
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)

    // Always mark the room we are currently standing inside as visited so we don't oscillate in place.
    const curRoom = rooms.find(
      (r) =>
        plr.x >= r.subX &&
        plr.x < r.subX + r.subW &&
        plr.y >= r.subY &&
        plr.y < r.subY + r.subH,
    )
    if (curRoom !== undefined) {
      visitedRooms.add(curRoom.roomExPtr)
    }

    const findReachablePt = (r: ObservedRoom2): ObservedPoint | null => {
      // Sample center + 4 quadrants so wall-split rooms (Sewers, Tombs, Maggot Lair, Pit, Durance, Flayer)
      // never get wrongly rejected when the geometric center sits on the far side of a wall!
      const anchors: readonly ObservedPoint[] = [
        { x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) },
        { x: r.subX + (r.subW >> 2), y: r.subY + (r.subH >> 2) },
        { x: r.subX + ((r.subW * 3) >> 2), y: r.subY + (r.subH >> 2) },
        { x: r.subX + (r.subW >> 2), y: r.subY + ((r.subH * 3) >> 2) },
        { x: r.subX + ((r.subW * 3) >> 2), y: r.subY + ((r.subH * 3) >> 2) },
      ]
      const stepStride = curLvl >= 62 && curLvl <= 64 ? 2 : 4
      for (let a = 0; a < anchors.length; a++) {
        const anc = anchors[a]!
        let bestPt: ObservedPoint | null = null
        let bestDist = Number.MAX_SAFE_INTEGER
        for (let y = r.subY + stepStride; y < r.subY + r.subH - stepStride; y += stepStride) {
          for (let x = r.subX + stepStride; x < r.subX + r.subW - stepStride; x += stepStride) {
            if (!grid.isWalkable(x, y)) continue
            const d = distSq(x, y, anc.x, anc.y)
            if (d < bestDist) {
              bestDist = d
              bestPt = { x, y }
            }
          }
        }
        if (bestPt === null) continue
        const path = findPath(grid, { x: plr.x, y: plr.y }, bestPt, {
          arrivalRadius: 4,
          maxNodes: 16000,
          closedDoors,
          allowClosedDoors: true,
        })
        if (path.reachedGoal) return bestPt
      }
      return null
    }

    const goalRoom = rooms.find(
      (r) =>
        goalPoint.x >= r.subX &&
        goalPoint.x < r.subX + r.subW &&
        goalPoint.y >= r.subY &&
        goalPoint.y < r.subY + r.subH,
    )
    const goalIsPopulated = goalRoom !== undefined && goalRoom.isPopulated

    let pick: { readonly r: ObservedRoom2 | null; readonly pt: ObservedPoint } | null = null
    let isBacktrack = false

    // Priority 1: Room2-graph shortest-hop exploration with 5-quadrant reachability sampling
    // (handles wall-split rooms cleanly while preserving Room2-graph global direction).
    const candidates: Array<{
      readonly r: ObservedRoom2
      readonly pt: ObservedPoint
      readonly bordersUnpop: boolean
      readonly roomHops: number
      readonly distGoal: number
      readonly distPlr: number
    }> = []

    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!
      if (visitedRooms.has(r.roomExPtr) || r.room1Ptr === 0 || r.levelPresetId === 836) continue
      const bestPt = findReachablePt(r)
      if (bestPt === null) continue
      const bordersUnpop = rooms.some((o) => !o.isPopulated && roomRectsTouch(r, o))
      candidates.push({
        r,
        pt: bestPt,
        bordersUnpop,
        roomHops: roomHopsToGoal.get(r.roomExPtr) ?? 999,
        distGoal: distSq(bestPt.x, bestPt.y, goalPoint.x, goalPoint.y),
        distPlr: distSq(bestPt.x, bestPt.y, plr.x, plr.y),
      })
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        if (!goalIsPopulated && a.bordersUnpop !== b.bordersUnpop) {
          return a.bordersUnpop ? -1 : 1
        }
        return (
          a.roomHops - b.roomHops ||
          a.distGoal - b.distGoal ||
          a.distPlr - b.distPlr ||
          a.r.subY - b.r.subY ||
          a.r.subX - b.r.subX
        )
      })
      pick = candidates[0]!
    } else {
      // Priority 2: Door-aware collision-grid frontier BFS before dead-end backtracking.
      frontierBuckets.add(`${Math.floor(plr.x / 12)},${Math.floor(plr.y / 12)}`)
      const frontier = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
        biasTarget: goalPoint,
        visitedBuckets: frontierBuckets,
        bucketSize: 12,
        closedDoors,
        maxNodes: 28000,
      })
      if (frontier !== null) {
        pick = { r: null, pt: frontier }
        frontierBuckets.add(`${Math.floor(frontier.x / 12)},${Math.floor(frontier.y / 12)}`)
      } else {
        // Priority 3: Dead-end backtrack toward unvisited Room2s (capped at uses < 4).
        const unvisitedPtrs = new Set(
          rooms.filter((r) => !visitedRooms.has(r.roomExPtr)).map((r) => r.roomExPtr),
        )
        if (unvisitedPtrs.size > 0) {
          const hopsToUnvisited = computeRoom2DistancesToTargets(rooms, unvisitedPtrs)
          const backCands: Array<{
            readonly r: ObservedRoom2
            readonly pt: ObservedPoint
            readonly hopsUnvis: number
            readonly uses: number
            readonly roomHops: number
          }> = []
          for (let i = 0; i < rooms.length; i++) {
            const r = rooms[i]!
            if (
              r.room1Ptr === 0 ||
              r.levelPresetId === 836 ||
              (curRoom !== undefined && r.roomExPtr === curRoom.roomExPtr)
            ) {
              continue
            }
            const uses = backtrackCount.get(r.roomExPtr) ?? 0
            if (uses >= 4) continue
            const bestPt = findReachablePt(r)
            if (bestPt === null) continue
            backCands.push({
              r,
              pt: bestPt,
              hopsUnvis: hopsToUnvisited.get(r.roomExPtr) ?? 999,
              uses,
              roomHops: roomHopsToGoal.get(r.roomExPtr) ?? 999,
            })
          }
          backCands.sort(
            (a, b) =>
              a.uses - b.uses ||
              a.hopsUnvis - b.hopsUnvis ||
              a.roomHops - b.roomHops ||
              a.r.subY - b.r.subY ||
              a.r.subX - b.r.subX,
          )
          if (backCands.length > 0) {
            pick = backCands[0]!
            isBacktrack = true
          }
        }
      }
    }

    if (pick === null) {
      if (clearImmediateBlocker(driver, tracker, curLvl, endFrame, 10)) continue
      if (resets < 2) {
        resets += 1
        visitedRooms.clear()
        roomFailCount.clear()
        backtrackCount.clear()
        frontierBuckets.clear()
        continue
      }
      break
    }

    const hopBudget = Math.min(260, Math.max(0, endFrame - driver.frame))
    if (hopBudget <= 0) break
    const res = walkSafe(driver, tracker, pick.pt.x, pick.pt.y, {
      arrivalRadius: 6,
      maxFrames: hopBudget,
      stopWhen: isTargetLoaded,
      context: `exploreMaze(L${curLvl})`,
    })
    const pAfter = driver.observePlayer()
    if (pick.r !== null) {
      const inside =
        pAfter.x >= pick.r.subX &&
        pAfter.x < pick.r.subX + pick.r.subW &&
        pAfter.y >= pick.r.subY &&
        pAfter.y < pick.r.subY + pick.r.subH
      if (isBacktrack) {
        backtrackCount.set(pick.r.roomExPtr, (backtrackCount.get(pick.r.roomExPtr) ?? 0) + 1)
      } else if (res.reached || inside) {
        visitedRooms.add(pick.r.roomExPtr)
      } else {
        const fails = (roomFailCount.get(pick.r.roomExPtr) ?? 0) + 1
        roomFailCount.set(pick.r.roomExPtr, fails)
        // If we cleared a doorway/tunnel blocker, allow more retries before blacklisting a corridor room!
        const maxFails = res.clearedBlocker ? (curLvl >= 62 && curLvl <= 64 ? 20 : 6) : 3
        if (fails >= maxFails) {
          visitedRooms.add(pick.r.roomExPtr)
        }
      }
    }
  }
  return isTargetLoaded()
}

function enterWarpRobust(
  driver: BotDriver,
  tracker: SweepTracker,
  destLevelId: number,
  maxFrames = 2_800,
): boolean {
  if (driver.currentAreaId === destLevelId) return true
  const curLvl = driver.currentAreaId
  const endFrame = Math.min(driver.maxFrames - 20, driver.frame + maxFrames)
  const findLoadedWarp = () =>
    readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
    )
  const isWarpLoaded = () => findLoadedWarp() !== undefined

  if (!isWarpLoaded() && driver.frame < endFrame) {
    const rooms = readGeneratedLevelRooms(driver.adapter, curLvl)
    const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
    const warpEntry = warpRoom?.warps.find((w) => w.destLevelId === destLevelId)
    const warpPreset =
      warpRoom !== undefined
        ? warpEntry !== undefined
          ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
          : warpRoom.presets.find((p) => p.unitType === 5)
        : undefined
    const goalPt: ObservedPoint =
      warpPreset !== undefined
        ? { x: warpPreset.x, y: warpPreset.y }
        : warpRoom !== undefined
          ? { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }
          : driver.observePlayer()

    // Try a direct safe walk toward the warp Room2 first (works immediately on open/outdoor levels).
    walkSafe(driver, tracker, goalPt.x, goalPt.y, {
      arrivalRadius: 6,
      maxFrames: Math.min(450, Math.max(0, endFrame - driver.frame - 200)),
      stopWhen: isWarpLoaded,
      context: `directWarpWalk(L${curLvl}->L${destLevelId})`,
    })

    // If still not loaded (maze dungeon), systematically explore frontier rooms toward `goalPt`.
    if (!isWarpLoaded() && driver.currentAreaId === curLvl && driver.frame < endFrame) {
      exploreMazeForTarget(
        driver,
        tracker,
        curLvl,
        goalPt,
        isWarpLoaded,
        Math.max(0, endFrame - driver.frame - 250),
      )
    }
  }

  let warp = findLoadedWarp()
  if (warp === undefined) return driver.currentAreaId === destLevelId

  // Open any closed trapdoor/stair warp object in the warp's room (`0x6FC8BCB0`) before entering!
  const stairObj = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isStairWarpObject && o.roomPtr === warp!.roomPtr && o.animMode === 0,
  )
  if (stairObj !== undefined && driver.frame < endFrame) {
    walkSafe(driver, tracker, stairObj.x, stairObj.y, {
      arrivalRadius: 3,
      maxFrames: Math.min(180, endFrame - driver.frame),
      context: `openStairTrapdoor(L${curLvl}->L${destLevelId})`,
    })
    if (driver.frame < endFrame) {
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, stairObj.unitId))
      driver.stepFrames(Math.min(25, endFrame - driver.frame), () => {
        const cur = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === stairObj.unitId)
        return cur !== undefined && cur.animMode === 2
      })
    }
  }

  walkSafe(driver, tracker, warp.x, warp.y, {
    arrivalRadius: 3,
    maxFrames: Math.min(700, endFrame - driver.frame),
    context: `walkToWarp(L${curLvl}->L${destLevelId})`,
  })
  // If the warp tile loaded across a dungeon wall/pillar (e.g. Claw Viper Temple L58 or Tal Rasha Tomb L70),
  // route around the wall via Room2-graph exploration until within 8 subtiles of the warp!
  const pAfterDirectWarp = driver.observePlayer()
  if (
    driver.currentAreaId === curLvl &&
    chebyshevDist(pAfterDirectWarp.x, pAfterDirectWarp.y, warp.x, warp.y) > 6 &&
    driver.frame + 80 < endFrame
  ) {
    exploreMazeForTarget(
      driver,
      tracker,
      curLvl,
      { x: warp.x, y: warp.y },
      () => {
        const me = driver.observePlayer()
        return me.areaId !== curLvl || chebyshevDist(me.x, me.y, warp!.x, warp!.y) <= 8
      },
      Math.min(curLvl >= 62 && curLvl <= 64 ? 6_000 : 3_000, endFrame - driver.frame - 80),
    )
    if (driver.currentAreaId === curLvl && driver.frame < endFrame) {
      walkSafe(driver, tracker, warp.x, warp.y, {
        arrivalRadius: 2,
        maxFrames: Math.min(250, endFrame - driver.frame),
        context: `walkToWarpAfterMaze(L${curLvl}->L${destLevelId})`,
      })
    }
  }
  waitForMissilesToSettle(driver, tracker)

  for (let attempt = 0; attempt < 5 && driver.currentAreaId === curLvl && driver.frame < endFrame; attempt++) {
    assertPlayerAlive(driver, `interactWarp(L${curLvl}->L${destLevelId})`)
    maintainVitals(driver, 75, 35, tracker)
    warp = findLoadedWarp() ?? warp
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, warp.x, warp.y) > 2) {
      walkSafe(driver, tracker, warp.x, warp.y, {
        arrivalRadius: 1,
        maxFrames: Math.min(110, endFrame - driver.frame),
        context: `reapproachWarp(L${curLvl}->L${destLevelId})`,
      })
    }
    if (driver.frame >= endFrame) break
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_TILE, warp.unitId))
    if (tracker.difficulty === 2) {
      driver.stepFrames(Math.min(25, endFrame - driver.frame), () => {
        if (driver.currentAreaId === destLevelId) return true
        return shouldStopForHellHeal(driver, tracker)
      })
    } else {
      const warpWaitEnd = Math.min(endFrame, driver.frame + 25)
      while (driver.frame < warpWaitEnd && driver.currentAreaId !== destLevelId) {
        maintainVitals(driver, 75, 35, tracker)
        driver.stepFrames(Math.min(4, warpWaitEnd - driver.frame), () => driver.currentAreaId === destLevelId)
      }
    }
    if (driver.currentAreaId === destLevelId) return true
    if (tracker.difficulty === 2) maintainVitals(driver, 86, 35, tracker)
    if (!ZERO_MONSTER_LEVELS.has(curLvl)) {
      clearImmediateBlocker(driver, tracker, curLvl, endFrame, 6)
    }
  }
  return driver.currentAreaId === destLevelId
}

function returnToTownViaTp(
  driver: BotDriver,
  tracker: SweepTracker,
  townAreaId: number,
  maxFrames = 450,
): boolean {
  if (driver.currentAreaId === townAreaId) return true
  const endFrame = Math.min(driver.maxFrames - 20, driver.frame + maxFrames)
  const items = readPlayerInventoryItems(driver.adapter)
  const tbk = items.find(
    (it) =>
      it.isInventory &&
      (it.code === 'tsc' || (it.code === 'tbk' && readItemQuantity(driver, it.unitId) > 0)),
  )
  if (tbk === undefined) return false

  const startArea = driver.currentAreaId
  waitPortalCooldownSafe(driver, tracker, endFrame, `tpCooldown(L${startArea}->L${townAreaId})`)
  const plr = driver.observePlayer()
  const safeToSettle =
    tracker.difficulty === 2
      ? !listTargetableHostiles(driver, startArea).some((m) => chebyshevDist(plr.x, plr.y, m.x, m.y) <= 10)
      : !tracker.inEmergencyRefill
  if (safeToSettle) {
    waitForMissilesToSettle(driver, tracker)
  }
  const findTp = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === startArea && o.classId === OBJ_TOWN_PORTAL,
    )
  const retryOffsets: readonly (readonly [number, number])[] = [
    [0, 0],
    [4, 4],
    [-4, 4],
    [4, -4],
    [-4, -4],
    [8, 0],
    [-8, 0],
    [0, 8],
    [0, -8],
  ]
  for (let tpTry = 0; tpTry < retryOffsets.length && findTp() === undefined && driver.frame < endFrame; tpTry++) {
    if (tpTry > 0) {
      // Cramped room (e.g. L60/L61/L90): step 4 subtiles to an open tile and retry TP!
      const [ox, oy] = retryOffsets[tpTry]!
      const pRetry = driver.observePlayer()
      const gRetry = readLoadedCollisionGrid(driver.adapter)
      const openTile = findNearestWalkableTile(gRetry, pRetry.x + ox, pRetry.y + oy, { maxRadius: 4 })
      if (openTile !== null) {
        walkSafe(driver, tracker, openTile.x, openTile.y, {
          arrivalRadius: 2,
          maxFrames: Math.min(35, endFrame - driver.frame),
          clearBlockers: false,
          context: `tpRetryStep(L${startArea})`,
        })
      }
    }
    const curItems = readPlayerInventoryItems(driver.adapter)
    const curTbk = curItems.find(
      (it) =>
        it.isInventory &&
        (it.code === 'tsc' || (it.code === 'tbk' && readItemQuantity(driver, it.unitId) > 0)),
    )
    if (curTbk === undefined) break
    const plrCast = driver.observePlayer()
    driver.sendC2S(encodeUseInventoryItem(curTbk.unitId, plrCast.x, plrCast.y))
    // Wait for Town Portal to spawn AND finish opening (`animMode === 2`), drinking potions in 3f chunks!
    const tpOpenEnd = Math.min(endFrame, driver.frame + 45)
    while (driver.frame < tpOpenEnd) {
      const before = driver.frame
      assertPlayerAlive(driver, `waitTpSpawn(L${startArea}->L${townAreaId})`)
      maintainVitals(driver, 82, 35, tracker)
      const curTp = findTp()
      if (curTp !== undefined && curTp.animMode === 2) break
      driver.stepFrames(Math.min(3, tpOpenEnd - driver.frame), () => {
        const tp = findTp()
        if (tp !== undefined && tp.animMode === 2) return true
        return shouldStopForHellHeal(driver, tracker)
      })
      if (driver.frame === before) driver.stepFrames(1)
    }
  }
  if (findTp() === undefined) return false
  return usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, townAreaId, Math.max(150, endFrame - driver.frame))
}

function executeTristramL38(driver: BotDriver, tracker: SweepTracker): void {
  const endFrame = Math.min(driver.maxFrames - 40, driver.frame + 1_800)
  const findTristramPortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 4 && o.classId === OBJ_RED_PORTAL && o.portalDestLevelId === 38,
    )

  if (findTristramPortal() === undefined) {
    // Walk to the Cairn Stones cluster (`LvlPrest 160` or StoneAlpha `Obj 17` preset) so
    // ACT1Q4_OnCairnStoneInit (`0x6FC87D20`) triggers and spawns Obj 60 Red Portal -> L38.
    const rooms = readGeneratedLevelRooms(driver.adapter, 4)
    const presetRoom = rooms.find((r) =>
      r.presets.some((p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === OBJ_CAIRN_STONE_ALPHA),
    )
    const cairnRoom = presetRoom ?? rooms.find((r) => r.levelPresetId === 160)
    if (cairnRoom !== undefined) {
      const pre = cairnRoom.presets.find(
        (p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === OBJ_CAIRN_STONE_ALPHA,
      )
      const tx = pre !== undefined ? pre.x : cairnRoom.subX + (cairnRoom.subW >> 1)
      const ty = pre !== undefined ? pre.y : cairnRoom.subY + (cairnRoom.subH >> 1)
      walkSafe(driver, tracker, tx, ty, {
        arrivalRadius: 5,
        maxFrames: Math.min(700, endFrame - driver.frame),
        stopWhen: () => findTristramPortal() !== undefined,
        context: 'walkToCairnStones(L4)',
      })
    }
    driver.stepFrames(Math.min(30, endFrame - driver.frame), () => findTristramPortal() !== undefined)
  }

  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 38, 500) || driver.currentAreaId !== 38) {
    throw new Error(`Failed to enter L38 Tristram from L4 (area=${driver.currentAreaId})`)
  }
  ensureCombatAndLootOnLevel(driver, tracker, 38, 1_000)

  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 4, 500)) {
    throw new Error(`Failed to exit L38 Tristram back to L4 (area=${driver.currentAreaId})`)
  }
  recordCurrentArea(driver, tracker)
}

function executeCowL39(driver: BotDriver, tracker: SweepTracker): void {
  if (driver.currentAreaId !== 1) {
    useWaypointRobust(driver, tracker, 1, 600)
  }
  recordCurrentArea(driver, tracker)

  const transmute = transmuteInCube(driver, ['leg', 'tbk'], {
    maxFrames: 300,
    extractOutputsToInventory: false,
    waitFramesAfterTransmute: 30,
  })
  if (!transmute.ok) {
    throw new Error(`Cow portal transmuteInCube failed in L1 (frame=${driver.frame})`)
  }

  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 39, 500) || driver.currentAreaId !== 39) {
    throw new Error(`Failed to enter L39 Moo Moo Farm (area=${driver.currentAreaId})`)
  }
  ensureCombatAndLootOnLevel(driver, tracker, 39, 1_400)

  // Return to L1 Rogue Encampment via red portal (or TP fallback) to continue WP L32 -> L37.
  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 1, 500)) {
    if (!returnToTownViaTp(driver, tracker, 1, 450)) {
      throw new Error(`Failed to return from L39 Moo Moo Farm to L1 (area=${driver.currentAreaId})`)
    }
  }
  recordCurrentArea(driver, tracker)
  if (tracker.difficulty === 2) {
    healAtTownIfNeeded(driver, 99, 95)
    reviveHellMercInTownIfDead(driver, tracker)
    if (
      countNonRejuvHealPotions(driver) < 20 &&
      isPlayerWaypointUnlocked(driver.adapter, 109) &&
      budgetLeft(driver, 2_000) > 800
    ) {
      if (useWaypointRobust(driver, tracker, 109, 600)) {
        healAtTownIfNeeded(driver, 99, 95)
        refillPotionsAtTownVendor(driver, 24)
      }
    }
  }
}

function executeSewerL93(driver: BotDriver, tracker: SweepTracker): void {
  const endFrame = Math.min(driver.maxFrames - 30, driver.frame + (tracker.difficulty === 2 ? 7_000 : 5_200))
  const rooms = readGeneratedLevelRooms(driver.adapter, 92)
  const warpRoom =
    rooms.find((r) => r.warps.some((w) => w.destLevelId === 93)) ??
    rooms.find((r) =>
      r.presets.some(
        (p) =>
          p.unitType === C2S_UNIT_TYPE_OBJECT &&
          (p.classId === OBJ_A3_SEWER_LEVER || p.classId === OBJ_A3_SEWER_STAIRS),
      ),
    )
  const findLever = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 92 && o.classId === OBJ_A3_SEWER_LEVER,
    )
  const findStairs = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 92 && o.classId === OBJ_A3_SEWER_STAIRS,
    )
  const isSewerTargetReachable = (): boolean => {
    const st = findStairs()
    const obj = findLever() ?? (st !== undefined && st.animMode === 2 ? st : undefined)
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 5, maxNodes: 16000 },
    ).reachedGoal
  }
  if (warpRoom !== undefined && !isSewerTargetReachable()) {
    const goalPt: ObservedPoint = {
      x: warpRoom.subX + (warpRoom.subW >> 1),
      y: warpRoom.subY + (warpRoom.subH >> 1),
    }
    exploreMazeForTarget(
      driver,
      tracker,
      92,
      goalPt,
      isSewerTargetReachable,
      Math.min(tracker.difficulty === 2 ? 6_000 : 4_400, endFrame - driver.frame),
    )
  }

  for (let lTry = 0; lTry < 4 && driver.currentAreaId === 92 && driver.frame < endFrame; lTry++) {
    const stNow = findStairs()
    if (stNow !== undefined && stNow.animMode === 2) break
    const lever = findLever()
    if (lever === undefined || lever.animMode !== 0) break
    walkSafe(driver, tracker, lever.x, lever.y, {
      arrivalRadius: 2,
      maxFrames: Math.min(260, endFrame - driver.frame),
      context: 'walkToSewerLever(L92)',
    })
    clearImmediateBlocker(driver, tracker, 92, endFrame, 6)
    const pLv = driver.observePlayer()
    if (chebyshevDist(pLv.x, pLv.y, lever.x, lever.y) > 2) {
      walkSafe(driver, tracker, lever.x, lever.y, {
        arrivalRadius: 1,
        maxFrames: Math.min(120, endFrame - driver.frame),
        context: 'reapproachSewerLever(L92)',
      })
    }
    if (driver.frame >= endFrame) break
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, lever.unitId))
    const leverWaitEnd = Math.min(endFrame, driver.frame + 55)
    while (driver.frame < leverWaitEnd) {
      const st = findStairs()
      if (st !== undefined && st.animMode === 2) break
      maintainVitals(driver, 75, 35, tracker)
      driver.stepFrames(Math.min(4, leverWaitEnd - driver.frame), () => {
        const s = findStairs()
        return s !== undefined && s.animMode === 2
      })
    }
  }

  for (let attempt = 0; attempt < 6 && driver.currentAreaId === 92 && driver.frame < endFrame; attempt++) {
    const stairs = findStairs()
    if (stairs === undefined) break
    walkSafe(driver, tracker, stairs.x, stairs.y, {
      arrivalRadius: 3,
      maxFrames: Math.min(450, endFrame - driver.frame),
      context: 'walkToSewerStairs(L92)',
    })
    const pSt = driver.observePlayer()
    if (driver.currentAreaId === 92 && chebyshevDist(pSt.x, pSt.y, stairs.x, stairs.y) > 5 && driver.frame + 60 < endFrame) {
      clearImmediateBlocker(driver, tracker, 92, endFrame, 8)
      exploreMazeForTarget(
        driver,
        tracker,
        92,
        { x: stairs.x, y: stairs.y },
        () => {
          const me = driver.observePlayer()
          return me.areaId !== 92 || chebyshevDist(me.x, me.y, stairs.x, stairs.y) <= 5
        },
        Math.min(800, endFrame - driver.frame),
      )
      walkSafe(driver, tracker, stairs.x, stairs.y, {
        arrivalRadius: 2,
        maxFrames: Math.min(200, endFrame - driver.frame),
        context: 'reapproachSewerStairs(L92)',
      })
    }
    waitForMissilesToSettle(driver, tracker)
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, stairs.unitId))
    driver.stepFrames(Math.min(25, endFrame - driver.frame), () => driver.currentAreaId === 93)
  }

  if (driver.currentAreaId !== 93) {
    const pEnd = driver.observePlayer()
    const lv = findLever()
    const st = findStairs()
    throw new Error(
      `Failed to descend Act 3 Sewers L92 -> L93 (area=${driver.currentAreaId}, F${driver.frame}, plr=(${pEnd.x},${pEnd.y}), lever=${lv ? `${lv.x},${lv.y},m${lv.animMode}` : 'none'}, stairs=${st ? `${st.x},${st.y},m${st.animMode}` : 'none'}, pots=${countHealPotions(driver)})`,
    )
  }
  ensureCombatAndLootOnLevel(driver, tracker, 93, 900)
}

function executeA2G5TombsAndDuriel(driver: BotDriver, tracker: SweepTracker): void {
  // Quick hop to Harrogath (L109) to equip our Hell Merc at Larzuk & fill 24 `hp5` potions at Malah (513)
  // before running all 7 Tal Rasha Tombs + Duriel!
  if (useWaypointRobust(driver, tracker, 109, 1_200) && driver.currentAreaId === 109) {
    if (tracker.difficulty === 2 && tracker.hireAct2Merc) {
      equipHellAct2MercAtLarzuk(driver, tracker)
    }
    refillPotionsAtTownVendor(driver, tracker.difficulty === 2 ? 24 : 16, tracker)
  }
  if (!useWaypointRobust(driver, tracker, 46, 1_200) || driver.currentAreaId !== 46) {
    throw new Error(`a2g5 failed to WP to L46 Canyon of the Magi (area=${driver.currentAreaId})`)
  }
  recordCurrentArea(driver, tracker)
  ensureClassBuffs(driver, tracker, true)

  const trueTomb = observeTrueTalRashaTombLevelId(driver.adapter)
  if (trueTomb === null || trueTomb < 66 || trueTomb > 72) {
    throw new Error(`Invalid true Tal Rasha tomb levelId=${String(trueTomb)}`)
  }

  let falseTombs = [66, 67, 68, 69, 70, 71, 72].filter((t) => t !== trueTomb)
  if (tracker.difficulty === 2) {
    // Greedy nearest-neighbor rim walk around Canyon of the Magi (`L46`) so we visit adjacent tomb
    // entrances sequentially instead of zig-zagging across the canyon 6 times!
    const l46Rooms = readGeneratedLevelRooms(driver.adapter, 46)
    const tombPt = new Map<number, ObservedPoint>()
    for (const r of l46Rooms) {
      for (const w of r.warps) {
        if (w.destLevelId >= 66 && w.destLevelId <= 72 && !tombPt.has(w.destLevelId)) {
          tombPt.set(w.destLevelId, { x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) })
        }
      }
    }
    const ordered: number[] = []
    const remaining = new Set(falseTombs)
    let curPt: ObservedPoint = driver.observePlayer()
    while (remaining.size > 0) {
      let bestT = -1
      let bestD = Infinity
      for (const t of remaining) {
        const pt = tombPt.get(t)
        const d = pt !== undefined ? distSq(curPt.x, curPt.y, pt.x, pt.y) : Infinity
        if (d < bestD || bestT === -1) {
          bestD = d
          bestT = t
        }
      }
      remaining.delete(bestT)
      ordered.push(bestT)
      curPt = tombPt.get(bestT) ?? curPt
    }
    falseTombs = ordered
  }
  for (const tomb of falseTombs) {
    if (
      !enterWarpRobust(driver, tracker, tomb, tracker.difficulty === 2 ? 4_500 : 1_500) ||
      driver.currentAreaId !== tomb
    ) {
      if (tracker.difficulty === 2 && driver.currentAreaId === 46 && returnToTownViaTp(driver, tracker, 40, 450)) {
        healAtTownIfNeeded(driver, 99, 90)
        repairAllGearAtTownBlacksmith(driver)
        reviveHellMercInTownIfDead(driver, tracker)
        refillPotionsAtTownVendor(driver, 24, tracker)
        if (useWaypointRobust(driver, tracker, 46, 1_200)) {
          enterWarpRobust(driver, tracker, tomb, 4_500)
        }
      }
      if (driver.currentAreaId !== tomb) {
        throw new Error(`a2g5 failed to enter false tomb L${tomb} (area=${driver.currentAreaId})`)
      }
    }
    const tombEntry = driver.observePlayer()
    ensureCombatAndLootOnLevel(driver, tracker, tomb, tracker.difficulty === 2 ? 900 : 1_800)
    // In Hell, if potions/HP/merc/durability need a town refresh, TP directly from inside the cleared
    // tomb to L40 instead of fighting back through tomb packs to the exit!
    const pClearedTomb = driver.observePlayer()
    const needDirectTpRefill =
      tracker.difficulty === 2 &&
      budgetLeft(driver, 4_500) > 1_000 &&
      (countNonRejuvHealPotions(driver) < 20 ||
        pClearedTomb.hp * 100 < pClearedTomb.maxHp * 85 ||
        (tracker.hireAct2Merc && !hasAliveAct2Merc(driver)) ||
        hasLowDurabilityEquippedGear(driver))
    if (needDirectTpRefill && returnToTownViaTp(driver, tracker, 40, 450)) {
      healAtTownIfNeeded(driver, 99, 90)
      repairAllGearAtTownBlacksmith(driver)
      reviveHellMercInTownIfDead(driver, tracker)
      refillPotionsAtTownVendor(driver, 24, tracker)
      if (driver.frame - tracker.lastResistBuffFrame >= 3_500) {
        drinkResistPotionsAtLysanderInL40(driver, tracker)
      }
      useWaypointRobust(driver, tracker, 46, 1_200)
      if (driver.currentAreaId === 46) continue
    }
    // Walk back toward the entrance room so the exit warp to L46 is loaded and unobstructed!
    walkSafe(driver, tracker, tombEntry.x, tombEntry.y, {
      arrivalRadius: 5,
      maxFrames: 450,
      context: `returnToTombExit(L${tomb})`,
      stopWhen: () =>
        readActiveUnits(driver.adapter).warps.some(
          (w) => w.levelId === tomb && w.destLevelId === 46,
        ),
    })
    const exitBudget = tracker.difficulty === 2 ? 1_200 : 1_800
    if (!enterWarpRobust(driver, tracker, 46, exitBudget) || driver.currentAreaId !== 46) {
      if (tracker.difficulty === 2) {
        // In Hell, fall back cleanly via TP -> Lut Gholein (L40) -> optional Malah refill -> WP L46
        // instead of stalling behind closed tomb doors or Physical Immune ghosts!
        if (returnToTownViaTp(driver, tracker, 40, 450)) {
          healAtTownIfNeeded(driver, 95, 90)
          repairAllGearAtTownBlacksmith(driver)
          reviveHellMercInTownIfDead(driver, tracker)
          refillPotionsAtTownVendor(driver, 24, tracker)
          useWaypointRobust(driver, tracker, 46, 1_200)
        }
      }
      if (driver.currentAreaId !== 46) {
        throw new Error(`a2g5 failed to exit tomb L${tomb} -> L46 (area=${driver.currentAreaId})`)
      }
    }
    const pAfterTomb = driver.observePlayer()
    if (
      (tracker.difficulty === 2
        ? countNonRejuvHealPotions(driver) < 20 ||
          countHealPotions(driver) < 6 ||
          pAfterTomb.hp * 100 < pAfterTomb.maxHp * 80 ||
          (tracker.hireAct2Merc && !hasAliveAct2Merc(driver))
        : countHealPotions(driver) < 12 || pAfterTomb.hp * 100 < pAfterTomb.maxHp * 85) &&
      budgetLeft(driver, 4_500) > 1_000
    ) {
      if (tracker.difficulty === 2) {
        // Always TP to L40 and refill directly at Fara + Greiz + Drognan (zero L109 Act-hop overhead!).
        if (returnToTownViaTp(driver, tracker, 40, 450)) {
          healAtTownIfNeeded(driver, 99, 90)
          repairAllGearAtTownBlacksmith(driver)
          reviveHellMercInTownIfDead(driver, tracker)
          refillPotionsAtTownVendor(driver, 24, tracker)
          useWaypointRobust(driver, tracker, 46, 1_200)
        }
      } else {
        if (useWaypointRobust(driver, tracker, 109, 700)) {
          healAtTownIfNeeded(driver, 99, 90)
          refillPotionsAtTownVendor(driver, 16)
          useWaypointRobust(driver, tracker, 46, 700)
        }
      }
    }
  }

  // Before entering True Tomb + Duriel, top up HP/Mana, revive merc, refill `hp5`, & drink 6x Thawing (`wms`)
  // + 6x Antidote (`yps`) at Lysander (L40) for +50% Cold Res +10% Max Cold Res vs Hell Duriel!
  const pBeforeTrueTomb = driver.observePlayer()
  if (
    (tracker.difficulty === 2 ||
      pBeforeTrueTomb.hp * 100 < pBeforeTrueTomb.maxHp * 85 ||
      countNonRejuvHealPotions(driver) < 10 ||
      countHealPotions(driver) < 10) &&
    budgetLeft(driver, 4_000) > 1_000
  ) {
    if (tracker.difficulty === 2) {
      if (returnToTownViaTp(driver, tracker, 40, 450)) {
        healAtTownIfNeeded(driver, 99, 90)
        repairAllGearAtTownBlacksmith(driver)
        reviveHellMercInTownIfDead(driver, tracker)
        refillPotionsAtTownVendor(driver, 24, tracker)
        drinkResistPotionsAtLysanderInL40(driver, tracker)
        useWaypointRobust(driver, tracker, 46, 1_200)
      }
    } else {
      if (useWaypointRobust(driver, tracker, 109, 700)) {
        healAtTownIfNeeded(driver, 99, 90)
        refillPotionsAtTownVendor(driver, 16)
        useWaypointRobust(driver, tracker, 46, 700)
      }
    }
  }

  // Enter True Tomb LAST, kill+loot a pack, place Horadric Staff into Orifice, open & kill Duriel!
  if (!enterWarpRobust(driver, tracker, trueTomb, tracker.difficulty === 2 ? 2_800 : 1_500) || driver.currentAreaId !== trueTomb) {
    if (tracker.difficulty === 2 && driver.currentAreaId === 46 && returnToTownViaTp(driver, tracker, 40, 450)) {
      healAtTownIfNeeded(driver, 99, 90)
      if (useWaypointRobust(driver, tracker, 46, 1_200)) {
        enterWarpRobust(driver, tracker, trueTomb, 2_800)
      }
    }
    if (driver.currentAreaId !== trueTomb) {
      throw new Error(`a2g5 failed to enter true tomb L${trueTomb} (area=${driver.currentAreaId})`)
    }
  }
  ensureCombatAndLootOnLevel(driver, tracker, trueTomb, 1_800)

  // Walk through maze rooms toward Orifice (Obj 152) if not yet loaded before placing staff.
  const findOrifice = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === trueTomb && o.classId === HORADRIC_ORIFICE_CLASS_ID,
    )
  if (findOrifice() === undefined) {
    const rooms = readGeneratedLevelRooms(driver.adapter, trueTomb)
    const orificeRoom =
      rooms.find((r) =>
        r.presets.some((p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === HORADRIC_ORIFICE_CLASS_ID),
      ) ??
      rooms.find(
        (r) => r.levelPresetId !== null && ACT2_TAL_RASHA_ORIFICE_PRESET_IDS.includes(r.levelPresetId),
      )
    const goalPt: ObservedPoint =
      orificeRoom !== undefined
        ? { x: orificeRoom.subX + (orificeRoom.subW >> 1), y: orificeRoom.subY + (orificeRoom.subH >> 1) }
        : driver.observePlayer()
    exploreMazeForTarget(driver, tracker, trueTomb, goalPt, () => findOrifice() !== undefined, 7_000)
  }

  // Walk right beside the Orifice and clear ALL adjacent guardians before invoking `placeHoradricStaffInOrifice`.
  const orificeObj = findOrifice()
  if (orificeObj === undefined) {
    throw new Error(`a2g5 Horadric Orifice Obj 152 not loaded in true tomb L${trueTomb} (frame=${driver.frame})`)
  }
  const orificeAnchor: ObservedPoint = { x: orificeObj.x, y: orificeObj.y }
  walkSafe(driver, tracker, orificeAnchor.x, orificeAnchor.y, {
    arrivalRadius: 3,
    maxFrames: 600,
    context: `approachOrifice(L${trueTomb})`,
  })
  const clearOrificeRoom = (budgetFrames: number, refPoint?: ObservedPoint): void => {
    const clearEnd = Math.min(driver.maxFrames - 400, driver.frame + budgetFrames)
    for (let k = 0; k < 6 && driver.frame < clearEnd; k++) {
      const ori = findOrifice()
      const refPt = refPoint ?? ori ?? orificeAnchor
      const threat = listTargetableHostiles(driver, trueTomb).find(
        (m) => chebyshevDist(refPt.x, refPt.y, m.x, m.y) <= 10,
      )
      if (threat === undefined) break
      fightAndKillTarget(driver, tracker, trueTomb, threat, clearEnd, 14)
    }
  }
  clearOrificeRoom(450)

  let insertedOk = false
  for (let tryOrifice = 0; tryOrifice < 2 && !insertedOk; tryOrifice++) {
    // If `clearOrificeRoom` triggered an emergency town pit-stop and left us in L40 town,
    // re-enter our open Town Portal back to the Orifice room before checking `findOrifice()`!
    if (driver.observePlayer().areaId === 40) {
      const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
      if (l40 !== undefined) {
        walkSafe(driver, tracker, l40.subX + 120, l40.subY + 100, {
          arrivalRadius: 6,
          maxFrames: 250,
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.levelId === 40 && o.classId === OBJ_TOWN_PORTAL,
            ),
          context: 'walkToL40TpBeforeOrifice',
        })
      }
      usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, trueTomb, 600)
    }
    if (findOrifice() === undefined && driver.currentAreaId === trueTomb) {
      walkSafe(driver, tracker, orificeAnchor.x, orificeAnchor.y, {
        arrivalRadius: 4,
        maxFrames: 300,
        stopWhen: () => findOrifice() !== undefined,
        context: `returnToOrifice(L${trueTomb})`,
      })
    }
    const liveOrifice = findOrifice()
    const staffItem = readPlayerInventoryItems(driver.adapter).find(
      (it) => it.isInventory && it.code.trim() === 'hst',
    )
    if (liveOrifice === undefined || staffItem === undefined) {
      throw new Error(
        `a2g5 missing live Orifice (${liveOrifice?.unitId ?? 'none'}) or Horadric Staff (${staffItem?.unitId ?? 'none'}) in L${trueTomb} (cur=L${driver.currentAreaId}, frame=${driver.frame})`,
      )
    }
    walkSafe(driver, tracker, liveOrifice.x, liveOrifice.y, {
      arrivalRadius: 2,
      maxFrames: 150,
      context: `stepToOrifice(L${trueTomb})`,
    })
    const orificeRes = placeHoradricStaffInOrifice(driver, liveOrifice.unitId, staffItem.unitId, {
      maxFrames: 600,
    })
    if (orificeRes.ok) {
      insertedOk = true
    } else {
      clearOrificeRoom(250)
    }
  }
  if (!insertedOk) {
    throw new Error(`a2g5 placeHoradricStaffInOrifice failed in L${trueTomb} (frame=${driver.frame})`)
  }

  // Defend Orifice chamber while the ~380-frame quest timer spawns `Obj 100` Duriel's Lair portal.
  const findDurielPortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === trueTomb && o.classId === DURIEL_LAIR_PORTAL_CLASS_ID,
    )
  const portalWaitEnd = Math.min(driver.maxFrames - 400, driver.frame + 550)
  while (findDurielPortal() === undefined && driver.frame < portalWaitEnd) {
    assertPlayerAlive(driver, `waitDurielPortal(L${trueTomb})`)
    maintainVitals(driver, 75, 35, tracker)
    const nearbyThreat = listTargetableHostiles(driver, trueTomb).find((m) => {
      const p = driver.observePlayer()
      return chebyshevDist(p.x, p.y, m.x, m.y) <= 8
    })
    if (nearbyThreat !== undefined) {
      fightAndKillTarget(driver, tracker, trueTomb, nearbyThreat, portalWaitEnd, 6)
    } else {
      driver.stepFrames(Math.min(15, portalWaitEnd - driver.frame), () => findDurielPortal() !== undefined)
    }
  }
  const durielPortalObj = findDurielPortal()
  if (durielPortalObj === undefined) {
    throw new Error(`a2g5 Duriel portal Obj 100 did not spawn in L${trueTomb} (frame=${driver.frame})`)
  }
  if (tracker.difficulty === 2) {
    // Clear immediate guardians crowding Duriel's Lair portal (`Obj 100`) before walking straight into it!
    clearOrificeRoom(500, { x: durielPortalObj.x, y: durielPortalObj.y })
  }

  if (!usePortalSafe(driver, tracker, DURIEL_LAIR_PORTAL_CLASS_ID, 73, tracker.difficulty === 2 ? 2_400 : 800)) {
    throw new Error(`a2g5 failed to enter L73 Tal Rasha's Chamber (area=${driver.currentAreaId})`)
  }
  recordCurrentArea(driver, tracker)
  ensureClassBuffs(driver, tracker, true)

  // Engage & kill Duriel (211) in L73!
  const durielEndFrame = Math.min(driver.maxFrames - 40, driver.frame + 3_500)
  const l73Level = readActLevels(driver.adapter).find((l) => l.levelId === 73)
  const findDuriel = () =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 73 && m.classId === BOSS_DURIEL_CLASS_ID && !m.isDead,
    )

  if (findDuriel() === undefined && l73Level !== undefined) {
    walkSafe(driver, tracker, l73Level.subX + 138, l73Level.subY + 205, {
      arrivalRadius: 6,
      maxFrames: Math.min(250, durielEndFrame - driver.frame),
      stopWhen: () => findDuriel() !== undefined,
      context: 'walkToDuriel(L73)',
    })
  }

  const duriel = findDuriel()
  if (duriel === undefined) {
    throw new Error(`a2g5 Duriel (211) not found in L73 (frame=${driver.frame})`)
  }
  const killed = fightAndKillTarget(
    driver,
    tracker,
    73,
    duriel,
    durielEndFrame,
    tracker.difficulty === 2 ? 200 : 120,
  )
  if (!killed) {
    throw new Error(`a2g5 failed to kill Duriel (211) in L73 (frame=${driver.frame})`)
  }
  tracker.durielKilled = true
  tracker.killsByLevel.set(73, (tracker.killsByLevel.get(73) ?? 0) + 1)

  // Step 8 frames for Duriel's death drops, then loot >= 1 drop!
  driver.stepFrames(Math.min(10, durielEndFrame - driver.frame))
  const looted = tryLootGroundDropInArea(driver, tracker, 73, 28, durielEndFrame)
  if (!looted) {
    throw new Error(`a2g5 killed Duriel (211) in L73 but failed to loot a drop (frame=${driver.frame})`)
  }
  tracker.clearedLevels.add(73)
}

function executeAnyaL121(driver: BotDriver, tracker: SweepTracker): void {
  if (driver.currentAreaId !== 109) {
    useWaypointRobust(driver, tracker, 109, 600)
  }
  recordCurrentArea(driver, tracker)

  const findAnyaPortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) =>
        o.levelId === 109 &&
        o.classId === OBJ_RED_PORTAL &&
        (o.portalDestLevelId === 121 || o.portalDestLevelId === 0),
    )

  if (findAnyaPortal() === undefined) {
    walkSafe(driver, tracker, L109_ANYA_ANCHOR.x, L109_ANYA_ANCHOR.y, {
      arrivalRadius: 6,
      maxFrames: 400,
      context: 'walkToAnya(L109)',
    })
    interactWithNpcService(driver, NPC_ANYA_CLASS_ID, {
      scrollIds: [SCROLL_A5Q4_ANYA_INTRO],
      maxFrames: 250,
    })
    driver.stepFrames(25, () => findAnyaPortal() !== undefined)
  }

  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 121, 500) || driver.currentAreaId !== 121) {
    throw new Error(`Failed to enter L121 Nihlathak's Temple via Anya portal (area=${driver.currentAreaId})`)
  }
  const l121Entry = driver.observePlayer()
  ensureCombatAndLootOnLevel(driver, tracker, 121, 2_000)
  assertPlayerAlive(driver, 'executeAnyaL121')

  // Walk safely back to L121 portal entry anchor (10068, 13308), wait cooldown, and exit via Obj 60.
  const findReturnPortal = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 121 && o.classId === OBJ_RED_PORTAL,
    )
  walkSafe(driver, tracker, l121Entry.x, l121Entry.y, {
    arrivalRadius: 4,
    maxFrames: 600,
    clearBlockers: true,
    context: 'returnToAnyaPortal(L121)',
    stopWhen: () => {
      const p = findReturnPortal()
      if (p === undefined) return false
      const me = driver.observePlayer()
      return chebyshevDist(me.x, me.y, p.x, p.y) <= 5
    },
  })

  if (!usePortalSafe(driver, tracker, OBJ_RED_PORTAL, 109, 700)) {
    if (!returnToTownViaTp(driver, tracker, 109, 600)) {
      throw new Error(`Failed to return from L121 to L109 Harrogath (area=${driver.currentAreaId})`)
    }
  }
  recordCurrentArea(driver, tracker)
  healAtTownIfNeeded(driver)
}

function scavengeHealPotionsIfLow(
  driver: BotDriver,
  tracker: SweepTracker,
  areaId: number,
  endFrame: number,
): void {
  if (countHealPotions(driver) >= 6 || driver.frame + 40 >= endFrame) return
  const plr = driver.observePlayer()
  const inv = readPlayerInventoryItems(driver.adapter)
  const beltCount = inv.filter((it) => it.isBelt).length
  const tables = driver.adapter.bridge.tables
  const getSize = (code: string) => {
    const meta = tables.getItemBaseMeta(code.trim())
    return { invWidth: meta?.invWidth ?? 1, invHeight: meta?.invHeight ?? 1 }
  }
  const pots = readActiveUnits(driver.adapter)
    .groundItems.filter((g) => {
      if (g.levelId !== areaId) return false
      const c = g.code.trim()
      if (!POTION_HEAL_CODES.has(c)) return false
      if (chebyshevDist(plr.x, plr.y, g.x, g.y) > 22) return false
      return beltCount < 16 || findFreeInventoryGridSlot(inv, c, getSize) !== null
    })
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y))

  for (let i = 0; i < Math.min(2, pots.length) && driver.frame < endFrame; i++) {
    const pot = pots[i]!
    walkSafe(driver, tracker, pot.x, pot.y, {
      arrivalRadius: 2,
      maxFrames: Math.min(70, endFrame - driver.frame),
      clearBlockers: false,
      context: `scavengePot(L${areaId})`,
    })
    if (driver.frame >= endFrame) break
    driver.sendC2S(encodePickupGroundItem(pot.unitId, false))
    driver.stepFrames(Math.min(12, endFrame - driver.frame), () => {
      return !readActiveUnits(driver.adapter).groundItems.some((g) => g.unitId === pot.unitId)
    })
  }
}

function executeBaalWavesAndL132(driver: BotDriver, tracker: SweepTracker): void {
  if (driver.currentAreaId !== 131) {
    throw new Error(`Expected to be in L131 Throne of Destruction (area=${driver.currentAreaId})`)
  }
  recordCurrentArea(driver, tracker)
  ensureClassBuffs(driver, tracker, true)

  const throneEndFrame = Math.min(driver.maxFrames - 4_000, driver.frame + 13_000)
  // Walk to Throne chamber anchor (15092, 5036).
  walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, {
    arrivalRadius: 6,
    maxFrames: Math.min(1_200, throneEndFrame - driver.frame),
    context: 'walkToThrone(L131)',
  })

  const baalStillInThrone = (): boolean =>
    readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === 131 &&
        (m.classId === BOSS_BAAL_THRONE_CLASS_ID || m.classId === BOSS_BAAL_THRONE_WALK_CLASS_ID),
    )
  const findWorldstonePortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 131 && o.classId === OBJ_WORLDSTONE_PORTAL,
    )
  let seenBaalInThrone = false
  const isBaalDoneAndPortalUnlocked = (): boolean => {
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y) > 35) return false
    if (findWorldstonePortal() === undefined) return false
    if (baalStillInThrone()) {
      seenBaalInThrone = true
      return false
    }
    return seenBaalInThrone
  }

  // Clear Throne monsters and all 5 sequential Baal waves until Baal (543 -> 559) enters Obj 563!
  let idleLoops = 0
  let lastTpRefillFrame = -1000
  while (driver.frame < throneEndFrame) {
    const frameAtLoopStart = driver.frame
    assertPlayerAlive(driver, 'executeBaalWaves(L131)')
    maintainVitals(driver, 72, 35)
    ensureClassBuffs(driver, tracker)
    if (baalStillInThrone()) seenBaalInThrone = true

    const pNow = driver.observePlayer()
    if (
      countHealPotions(driver) <= 5 &&
      driver.frame - lastTpRefillFrame >= 120 &&
      driver.frame + 800 < throneEndFrame
    ) {
      lastTpRefillFrame = driver.frame
      // Step briefly south (at most 35 frames) while still holding 5 potions, then open TP cleanly!
      walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y + 28, {
        arrivalRadius: 6,
        maxFrames: Math.min(35, throneEndFrame - driver.frame),
        clearBlockers: false,
        context: 'retreatSafeTp(L131)',
      })
      if (returnToTownViaTp(driver, tracker, 109, 450)) {
        healAtTownIfNeeded(driver, 99, 95)
        refillPotionsAtTownVendor(driver, 16)
        // Walk back toward Harrogath TP pad `(5113, 5058)` so the TP object is guaranteed loaded.
        walkSafe(driver, tracker, 5113, 5058, {
          arrivalRadius: 6,
          maxFrames: 200,
          context: 'walkToHarrogathTpPad',
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.levelId === 109 && o.classId === OBJ_TOWN_PORTAL,
            ),
        })
        if (!usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, 131, 500) || driver.currentAreaId !== 131) {
          throw new Error(`Failed to re-enter L131 via TP after Harrogath refill (area=${driver.currentAreaId}, F${driver.frame})`)
        }
        // Immediately return north to the Throne chamber so Baal & Obj 563 reload!
        walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, {
          arrivalRadius: 8,
          maxFrames: Math.min(350, throneEndFrame - driver.frame),
          context: 'returnNorthToThrone(L131)',
        })
        continue
      }
    }

    const throneHostiles = listTargetableHostiles(driver, 131).filter(
      (m) => chebyshevDist(L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, m.x, m.y) <= 45,
    )
    if (throneHostiles.length > 0) {
      idleLoops = 0
      // Prioritize resurrectors (Wave 1 Fallen Shaman 62, Wave 2 Unraveler 105) FIRST so skeletons/fallen
      // are never infinitely revived while we fight their minions!
      const priorityTarget =
        throneHostiles.find((m) => m.classId === 62 || m.classId === 105) ?? throneHostiles[0]!
      fightAndKillTarget(driver, tracker, 131, priorityTarget, throneEndFrame, 45)
      if (driver.frame === frameAtLoopStart) driver.stepFrames(1)
      continue
    }

    // Between waves (ZERO monsters alive!), safely top up HP/Mana & refill belt to 16 `hp5` at Malah!
    scavengeHealPotionsIfLow(driver, tracker, 131, throneEndFrame)
    if (
      (countHealPotions(driver) < 12 || pNow.hp * 100 < pNow.maxHp * 75) &&
      driver.frame - lastTpRefillFrame >= 350 &&
      driver.frame + 900 < throneEndFrame
    ) {
      lastTpRefillFrame = driver.frame
      if (returnToTownViaTp(driver, tracker, 109, 450)) {
        healAtTownIfNeeded(driver, 99, 95)
        refillPotionsAtTownVendor(driver, 16)
        walkSafe(driver, tracker, 5113, 5058, {
          arrivalRadius: 6,
          maxFrames: 200,
          context: 'walkToHarrogathTpPadBetweenWaves',
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.levelId === 109 && o.classId === OBJ_TOWN_PORTAL,
            ),
        })
        if (!usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, 131, 500) || driver.currentAreaId !== 131) {
          throw new Error(`Failed to re-enter L131 after between-wave refill (area=${driver.currentAreaId}, F${driver.frame})`)
        }
        walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, {
          arrivalRadius: 8,
          maxFrames: Math.min(300, throneEndFrame - driver.frame),
          context: 'returnToThroneBetweenWaves(L131)',
        })
        continue
      }
    }

    if (isBaalDoneAndPortalUnlocked()) {
      // Baal has genuinely entered Obj 563 Worldstone Portal -> L132 is unlocked!
      break
    }

    // Stand near Throne anchor so Baal triggers the next wave.
    if (chebyshevDist(pNow.x, pNow.y, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y) > 8) {
      walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, {
        arrivalRadius: 5,
        maxFrames: Math.min(180, throneEndFrame - driver.frame),
        context: 'recenterThrone(L131)',
      })
    } else {
      driver.stepFrames(Math.min(35, throneEndFrame - driver.frame), () => {
        if (isBaalDoneAndPortalUnlocked()) return true
        return listTargetableHostiles(driver, 131).some(
          (m) => chebyshevDist(L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y, m.x, m.y) <= 45,
        )
      })
      idleLoops += 1
      if (idleLoops > 25) {
        // Widen search in case a stray wave minion wandered slightly farther from throne anchor.
        const stray = listTargetableHostiles(driver, 131)[0]
        if (stray !== undefined) {
          fightAndKillTarget(driver, tracker, 131, stray, throneEndFrame, 16)
          idleLoops = 0
        }
      }
    }
    if (driver.frame === frameAtLoopStart) driver.stepFrames(1)
  }

  if (!isBaalDoneAndPortalUnlocked()) {
    throw new Error(`Baal did not enter Obj 563 Worldstone Portal in L131 by F${driver.frame}`)
  }

  // Top up HP/Mana & refill belt with 16 `hp5` at Malah before fighting Nightmare Baal (544) in L132!
  const pBeforeBaal = driver.observePlayer()
  if (
    (countHealPotions(driver) < 8 || pBeforeBaal.hp * 100 < pBeforeBaal.maxHp * 85) &&
    budgetLeft(driver, 4_500) > 800
  ) {
    if (returnToTownViaTp(driver, tracker, 109, 450)) {
      healAtTownIfNeeded(driver, 99, 95)
      refillPotionsAtTownVendor(driver, 16)
      walkSafe(driver, tracker, 5113, 5058, {
        arrivalRadius: 6,
        maxFrames: 200,
        context: 'walkToHarrogathTpPadBeforeBaal',
        stopWhen: () =>
          readActiveUnits(driver.adapter).objects.some(
            (o) => o.levelId === 109 && o.classId === OBJ_TOWN_PORTAL,
          ),
      })
      usePortalSafe(driver, tracker, OBJ_TOWN_PORTAL, 131, 500)
    }
  }

  // Ensure Obj 563 Worldstone Portal is loaded before stepping into L132!
  if (findWorldstonePortal() === undefined) {
    walkSafe(driver, tracker, L131_THRONE_ANCHOR.x, L131_THRONE_ANCHOR.y - 20, {
      arrivalRadius: 6,
      maxFrames: 300,
      context: 'walkToObj563(L131)',
      stopWhen: () => findWorldstonePortal() !== undefined,
    })
  }
  if (!usePortalSafe(driver, tracker, OBJ_WORLDSTONE_PORTAL, 132, 600)) {
    throw new Error(`Failed to enter L132 Worldstone Chamber via Obj 563 (area=${driver.currentAreaId})`)
  }
  recordCurrentArea(driver, tracker)
  ensureClassBuffs(driver, tracker, true)

  const baalEndFrame = Math.min(driver.maxFrames - 40, driver.frame + 6_000)
  const findBaal = () =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 132 && m.classId === BOSS_BAAL_CRAB_CLASS_ID && !m.isDead,
    )

  if (findBaal() === undefined) {
    walkSafe(driver, tracker, L132_BAAL_ANCHOR.x, L132_BAAL_ANCHOR.y, {
      arrivalRadius: 6,
      maxFrames: Math.min(400, baalEndFrame - driver.frame),
      stopWhen: () => findBaal() !== undefined,
      context: 'walkToBaal(L132)',
    })
  }

  const baal = findBaal()
  if (baal === undefined) {
    throw new Error(`Baal (544) not found in L132 Worldstone Chamber (frame=${driver.frame})`)
  }
  const killed = fightAndKillTarget(driver, tracker, 132, baal, baalEndFrame, 180)
  if (!killed) {
    throw new Error(`Failed to kill Nightmare Baal (544) in L132 (frame=${driver.frame})`)
  }
  tracker.baalKilled = true
  tracker.killsByLevel.set(132, (tracker.killsByLevel.get(132) ?? 0) + 1)

  driver.stepFrames(Math.min(15, baalEndFrame - driver.frame))
  const looted = tryLootGroundDropInArea(driver, tracker, 132, 32, baalEndFrame)
  if (!looted) {
    throw new Error(`Killed Baal (544) in L132 but failed to loot a drop (frame=${driver.frame})`)
  }
  tracker.clearedLevels.add(132)
}

function executeSweepOp(driver: BotDriver, tracker: SweepTracker, op: SweepRouteOp): void {
  switch (op.kind) {
    case 'wp': {
      if (driver.currentAreaId !== op.to) {
        waitForMissilesToSettle(driver, tracker)
        const ok = useWaypointRobust(driver, tracker, op.to, 900)
        if (!ok || driver.currentAreaId !== op.to) {
          throw new Error(`WP jump to L${op.to} failed (cur=L${driver.currentAreaId}, F${driver.frame})`)
        }
      }
      ensureCombatAndLootOnLevel(driver, tracker, op.to)
      break
    }
    case 'outdoor': {
      if (driver.currentAreaId !== op.to) {
        waitForMissilesToSettle(driver, tracker)
        const ok = navigateOutdoorSafe(driver, tracker, op.to, 2_600)
        if (!ok || driver.currentAreaId !== op.to) {
          throw new Error(
            `Outdoor move to L${op.to} failed (cur=L${driver.currentAreaId}, F${driver.frame})`,
          )
        }
      }
      ensureCombatAndLootOnLevel(driver, tracker, op.to)
      break
    }
    case 'warp': {
      if (driver.currentAreaId !== op.to) {
        if (tracker.difficulty !== 2) {
          waitForMissilesToSettle(driver, tracker)
        }
        const warpBudget =
          tracker.difficulty === 2 ? (op.to === 63 || op.to === 64 ? 11_000 : 7_500) : 7_500
        const ok = enterWarpRobust(driver, tracker, op.to, warpBudget)
        if (!ok || driver.currentAreaId !== op.to) {
          const pFail = driver.observePlayer()
          const wFail = readActiveUnits(driver.adapter).warps.find(
            (w) => w.levelId === driver.currentAreaId && w.destLevelId === op.to,
          )
          throw new Error(
            `Warp to L${op.to} failed (cur=L${driver.currentAreaId}, F${driver.frame}, plr=(${pFail.x},${pFail.y}), warp=${wFail ? `${wFail.x},${wFail.y},d=${chebyshevDist(pFail.x, pFail.y, wFail.x, wFail.y)}` : 'unloaded'}, hp=${pFail.hp}/${pFail.maxHp}, pots=${countHealPotions(driver)})`,
          )
        }
      }
      ensureCombatAndLootOnLevel(driver, tracker, op.to)
      break
    }
    case 'sewer-l93':
      waitForMissilesToSettle(driver, tracker)
      executeSewerL93(driver, tracker)
      break
    case 'tp-town': {
      const ok = returnToTownViaTp(driver, tracker, op.townAreaId, 450)
      if (!ok && driver.currentAreaId !== op.townAreaId) {
        throw new Error(
          `TP return to town L${op.townAreaId} failed (cur=L${driver.currentAreaId}, F${driver.frame})`,
        )
      }
      recordCurrentArea(driver, tracker)
      healAtTownIfNeeded(driver)
      if (tracker.difficulty === 2) {
        repairAllGearAtTownBlacksmith(driver)
      }
      reviveHellMercInTownIfDead(driver, tracker)
      if (
        tracker.difficulty === 2 &&
        tracker.hireAct2Merc &&
        !hasAliveAct2Merc(driver) &&
        driver.currentAreaId !== 40 &&
        isPlayerWaypointUnlocked(driver.adapter, 40) &&
        budgetLeft(driver, 1_500) > 500
      ) {
        if (useWaypointRobust(driver, tracker, 40, 600)) {
          reviveHellMercInTownIfDead(driver, tracker)
        }
      }
      // In Hell, refill to 24x `hp5` + 20/20 `tbk` directly at the local Act town vendor (`Akara`/`Drognan`/`Ormus`/`Jamella`/`Malah`);
      // in Act 3 (`L75`, no local blacksmith), hop to `L109` for Larzuk repair + Malah refill!
      if (tracker.difficulty === 2) {
        if (
          driver.currentAreaId === 75 &&
          isPlayerWaypointUnlocked(driver.adapter, 109) &&
          budgetLeft(driver, 1_500) > 500
        ) {
          if (useWaypointRobust(driver, tracker, 109, 600)) {
            healAtTownIfNeeded(driver, 99, 95)
            repairAllGearAtTownBlacksmith(driver)
            refillPotionsAtTownVendor(driver, 24, tracker)
          }
        } else {
          refillPotionsAtTownVendor(driver, 24, tracker)
        }
      } else if (
        countNonRejuvHealPotions(driver) < 8 &&
        TOWN_POTION_VENDOR_BY_AREA[driver.currentAreaId] === undefined &&
        isPlayerWaypointUnlocked(driver.adapter, 109) &&
        budgetLeft(driver, 1_500) > 500
      ) {
        if (useWaypointRobust(driver, tracker, 109, 600)) {
          refillPotionsAtTownVendor(driver, 16)
        }
      }
      break
    }
    case 'tristram-l38':
      executeTristramL38(driver, tracker)
      break
    case 'cow-l39':
      executeCowL39(driver, tracker)
      break
    case 'a2g5-tombs-and-duriel':
      executeA2G5TombsAndDuriel(driver, tracker)
      break
    case 'anya-l121':
      executeAnyaL121(driver, tracker)
      break
    case 'baal-waves-and-l132':
      executeBaalWavesAndL132(driver, tracker)
      break
  }
}

/**
 * Execute one P0 sweep purely on the TS kernel, asserting all `SPEC.md` §5.1 pre-Wine invariants
 * (levels visited, combat pack kills + ground loot per combat level, boss kills, Hell immunities,
 * primary class skill usage, and hard input/Queue-0 capacity caps).
 */
export function runK9DiffSweepDryRun(
  spec: K9DiffSweepSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): SweepDryRunSummary {
  const savePath = join(K9_SAVES_DIR, spec.prereqSave)
  if (!existsSync(savePath)) {
    throw new Error(`Missing prereq save for ${spec.name}: ${savePath}`)
  }
  const d2s = new Uint8Array(readFileSync(savePath))
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.seed,
    difficulty: spec.difficulty,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: spec.maxFrames,
  })

  const tracker: SweepTracker = {
    difficulty: spec.difficulty,
    charClass: spec.charClass,
    hireAct2Merc: spec.difficulty === 2 && spec.hireAct2Merc === true,
    targetSet: new Set(spec.targetLevels),
    visitedLevels: new Set<number>(),
    clearedLevels: new Set<number>(),
    killsByLevel: new Map<number, number>(),
    lootsByLevel: new Map<number, number>(),
    castSkills: new Set<number>(),
    immuneMonsters: [],
    immuneSeenKeys: new Set<string>(),
    buffedAtFrame: 0,
    hurricaneAtFrame: 0,
    lastCastFrame: -100,
    lastCastSkill: 0,
    lastNormalHealFrame: -100,
    lastRefillAttemptFrame: -1000,
    lastPetSummonFrame: -1000,
    lastCloakFrame: -1000,
    lastMercHealFrame: -1000,
    lastResistBuffFrame: -10000,
    lastDecrepifyFrame: -1000,
    inEmergencyRefill: false,
    durielKilled: false,
    baalKilled: false,
  }

  driver.stepFrames(4)
  recordCurrentArea(driver, tracker)

  // Stock 16x `hp4`/`hp5` Healing Potions into belt at Harrogath Malah before multi-dungeon NM sweeps!
  if (
    spec.difficulty === 1 &&
    spec.route[0]?.kind === 'wp' &&
    countHealPotions(driver) < 16 &&
    isPlayerWaypointUnlocked(driver.adapter, 109) &&
    budgetLeft(driver, 3_000) > 1_000
  ) {
    if (useWaypointRobust(driver, tracker, 109, 700) && driver.currentAreaId === 109) {
      refillPotionsAtTownVendor(driver, 16)
    }
  }

  // Optional Hell Act 2 Desert Mercenary (`Greiz 198` in `L40`) — 1,550 HP / 75% AllRes tank!
  if (spec.difficulty === 2 && spec.hireAct2Merc === true && budgetLeft(driver, 2_000) > 800) {
    hireHellAct2MercAtGreiz(driver, tracker)
  }

  // For Hell (`d=2`) sweeps that start by WP/portal (not outdoor from L1), equip our Act 2 Merc at Larzuk
  // and pre-fill 16 belt + 8 inventory `hp5` Super Healing Potions at L109 Malah.
  if (
    spec.difficulty === 2 &&
    spec.route[0]?.kind !== 'outdoor' &&
    spec.route[0]?.kind !== 'a2g5-tombs-and-duriel' &&
    isPlayerWaypointUnlocked(driver.adapter, 109) &&
    budgetLeft(driver, 1_500) > 600
  ) {
    if (driver.currentAreaId === 109 || useWaypointRobust(driver, tracker, 109, 900)) {
      if (driver.currentAreaId === 109) {
        if (tracker.hireAct2Merc) {
          equipHellAct2MercAtLarzuk(driver, tracker)
        } else {
          repairAllGearAtTownBlacksmith(driver)
        }
        if (countNonRejuvHealPotions(driver) < 24 || tracker.lastResistBuffFrame < 0) {
          refillPotionsAtTownVendor(driver, 24, tracker)
        }
      }
    }
  }

  for (let i = 0; i < spec.route.length; i++) {
    executeSweepOp(driver, tracker, spec.route[i]!)
  }

  driver.stepFrames(Math.min(16, Math.max(0, spec.maxFrames - driver.frame)))
  const diffLabel = spec.difficulty === 1 ? 'Nightmare' : 'Hell'
  const exported = driver.finishAndExport(spec.name, {
    description: `P0 ${diffLabel} full-level sweep (${spec.name}, charClass=${spec.charClass}, levels=[${spec.targetLevels.join(',')}])`,
  })

  // ---- Pre-Wine Invariant Assertions (`SPEC.md` §5.1) ----
  const errors: string[] = []
  const missingLevels = spec.targetLevels.filter((lvl) => !tracker.visitedLevels.has(lvl))
  if (missingLevels.length > 0) {
    errors.push(`missing target levels: [${missingLevels.join(', ')}]`)
  }
  for (const lvl of spec.targetLevels) {
    if (ZERO_MONSTER_LEVELS.has(lvl)) continue
    const k = tracker.killsByLevel.get(lvl) ?? 0
    const l = tracker.lootsByLevel.get(lvl) ?? 0
    if (k < 1) errors.push(`L${lvl} has 0 hostile kills (expected >= 1)`)
    if (l < 1) errors.push(`L${lvl} has 0 looted drops (expected >= 1)`)
  }
  if (spec.targetLevels.includes(73) && !tracker.durielKilled) {
    errors.push('L73 Duriel (211) was not killed')
  }
  if (spec.targetLevels.includes(132) && !tracker.baalKilled) {
    errors.push('L132 Nightmare Baal (544) was not killed')
  }
  if (spec.difficulty === 2 && tracker.immuneMonsters.length < 1) {
    errors.push('Hell recording observed 0 monsters with resistance >= 100')
  }
  const expectedPrimary = PRIMARY_ATTACK_SKILLS_BY_CLASS[spec.charClass]
  if (!expectedPrimary.some((sid) => tracker.castSkills.has(sid))) {
    errors.push(
      `charClass=${spec.charClass} cast skills [${[...tracker.castSkills].join(',')}] missing primary attack skill from [${expectedPrimary.join(',')}]`,
    )
  }
  const inputCount = exported.bundle.scenario.inputs.length
  if (inputCount > MAX_SAFE_INPUTS) {
    errors.push(`inputs.length=${inputCount} exceeds safe cap ${MAX_SAFE_INPUTS} (d2oracle.c max 8192)`)
  }
  const q0Count = oracleQueue0InputsFromScenario(exported.bundle.scenario).length
  if (q0Count > MAX_SAFE_QUEUE0) {
    errors.push(`oracleQueue0.length=${q0Count} exceeds safe cap ${MAX_SAFE_QUEUE0} (d2host max 512)`)
  }
  if (errors.length > 0) {
    throw new Error(`${spec.name} failed pre-Wine invariants:\n  - ${errors.join('\n  - ')}`)
  }

  return {
    name: spec.name,
    difficulty: spec.difficulty,
    charClass: spec.charClass,
    frames: exported.bundle.scenario.frames,
    inputs: inputCount,
    queue0Inputs: q0Count,
    visitedLevels: [...tracker.visitedLevels].sort((a, b) => a - b),
    killsByLevel: Object.fromEntries(
      [...tracker.killsByLevel.entries()].sort(([a], [b]) => a - b).map(([k, v]) => [String(k), v]),
    ),
    lootsByLevel: Object.fromEntries(
      [...tracker.lootsByLevel.entries()].sort(([a], [b]) => a - b).map(([k, v]) => [String(k), v]),
    ),
    castSkills: [...tracker.castSkills].sort((a, b) => a - b),
    immuneCount: tracker.immuneMonsters.length,
    durielKilled: tracker.durielKilled,
    baalKilled: tracker.baalKilled,
    bundle: exported.bundle,
  }
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', rej)
    child.on('close', (code) => {
      res({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

function inspectTraceF3Levels(rawBytes: Buffer): Set<number> {
  const levels = new Set<number>()
  const iter = iterNdjsonLines(rawBytes)
  iter.next() // skip header
  for (const rawLine of iter) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    let row: { readonly frame?: unknown; readonly t0?: unknown }
    try {
      row = JSON.parse(line) as { readonly frame?: unknown; readonly t0?: unknown }
    } catch {
      continue
    }
    if (typeof row.frame !== 'number' || row.frame < 3) continue
    if (!Array.isArray(row.t0)) continue
    for (let i = 0; i < row.t0.length; i++) {
      const unit = row.t0[i]
      if (Array.isArray(unit) && typeof unit[7] === 'number' && unit[7] > 0) {
        levels.add(unit[7] | 0)
      }
    }
  }
  return levels
}

async function runWineOracleForSweep(
  spec: K9DiffSweepSpec,
  bundle: PlayRecordingBundle113c,
  pool: WinePrefixPool,
  workerIdx: number,
  scratchParent: string,
): Promise<{ readonly rawBytes: Buffer; readonly gzBytes: Buffer }> {
  mkdirSync(scratchParent, { recursive: true })
  const runScratch = mkdtempSync(join(scratchParent, `sweep-${spec.name}-`))
  const pfxTmpDir = join(runScratch, 'tmp')
  mkdirSync(pfxTmpDir, { recursive: true })
  const d2sPath = join(runScratch, `${spec.name}.d2s`)
  const scenarioPath = join(runScratch, `${spec.name}.scenario.json`)
  const rawTracePath = join(runScratch, `${spec.name}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    writeFileSync(
      scenarioPath,
      `${JSON.stringify(buildOracleScenarioJson(bundle, spec.name, d2sPath), null, 2)}\n`,
      'utf8',
    )
    const proc = await pool.withWorkerPrefix(workerIdx, (prefixDir) =>
      spawnAsync(
        'bash',
        [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath],
        REPO_ROOT,
        buildHeadlessOracleEnv(process.env, { oraclePrefix: prefixDir, tmpDir: pfxTmpDir }),
      ),
    )
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-1200)
      throw new Error(`Wine oracle failed for ${spec.name} (rc=${String(proc.code)}):\n${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    return { rawBytes, gzBytes }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(runScratch, { recursive: true, force: true })
  }
}

interface CliOptions {
  readonly difficulty: 'nm' | 'hell' | 'all'
  readonly only: readonly string[]
  readonly dryRunTs: boolean
  readonly concurrency: number
  readonly allowDiverged: boolean
  readonly skipExisting: boolean
  readonly divergenceOut: string | null
  readonly outDir: string
}

function parseCli(argv: readonly string[]): CliOptions {
  let difficulty: 'nm' | 'hell' | 'all' = 'all'
  const only: string[] = []
  let dryRunTs = false
  let concurrency = 2
  let allowDiverged = false
  let skipExisting = false
  let divergenceOut: string | null = null
  let outDir = BOT_PLAY_RECORDINGS_DIR

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (): string => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) throw new Error(`${arg} requires a value`)
      return v
    }
    if (arg === '--difficulty') {
      const val = nextVal()
      if (val !== 'nm' && val !== 'hell' && val !== 'all') {
        throw new Error(`Invalid --difficulty "${val}" (expected nm|hell|all)`)
      }
      difficulty = val
    } else if (arg === '--only') {
      const tokens = nextVal()
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
      if (tokens.length === 0) {
        throw new Error('--only requires at least one non-empty sweep name')
      }
      for (const s of tokens) {
        only.push(s)
      }
    } else if (arg === '--dry-run-ts') {
      dryRunTs = true
    } else if (arg === '--concurrency') {
      concurrency = Math.max(1, Math.min(6, Number.parseInt(nextVal(), 10) || 1))
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--skip-existing') {
      skipExisting = true
    } else if (arg === '--divergence-out') {
      divergenceOut = resolve(nextVal())
    } else if (arg === '--out-dir') {
      outDir = resolve(nextVal())
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npx tsx tools/oracle/record-k9-diff-sweeps.ts [options]',
          '  --difficulty nm|hell|all   Filter by difficulty (default: all)',
          '  --only <name[,name...]>    Filter to specific sweep names',
          '  --dry-run-ts               Run TS kernel sweep & assertions only (no Wine)',
          '  --concurrency <N>          Parallel Wine workers 1..6 (default: 2)',
          '  --allow-diverged           Do not exit non-zero on divergence (still never dirties manifest.json)',
          '  --skip-existing            Skip sweeps already zero-divergence in manifest.json',
          '  --divergence-out <dir>     Write divergence report + artifacts here on mismatch',
          '  --out-dir <dir>            Bot recordings directory (default: bot-recordings)',
        ].join('\n'),
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  return {
    difficulty,
    only,
    dryRunTs,
    concurrency,
    allowDiverged,
    skipExisting,
    divergenceOut,
    outDir,
  }
}

async function runMain(): Promise<void> {
  const opts = parseCli(process.argv.slice(2))
  const onlySet = opts.only.length > 0 ? new Set(opts.only) : null
  let selected = K9_DIFF_SWEEP_SPECS.filter((s) => {
    if (opts.difficulty === 'nm' && s.difficulty !== 1) return false
    if (opts.difficulty === 'hell' && s.difficulty !== 2) return false
    if (onlySet !== null && !onlySet.has(s.name)) return false
    return true
  })

  if (onlySet !== null) {
    const known = new Set(K9_DIFF_SWEEP_SPECS.map((s) => s.name))
    const unknown = [...onlySet].filter((n) => !known.has(n))
    if (unknown.length > 0) {
      throw new Error(`Unknown --only sweep name(s): ${unknown.join(', ')}`)
    }
  }

  if (opts.skipExisting && existsSync(join(opts.outDir, 'manifest.json'))) {
    const manifest = readPlayRecordingManifest(opts.outDir)
    const zeroDivNames = new Set(
      manifest.recordings
        .filter(
          (r) =>
            r.outcome === 'zero-divergence' &&
            r.dllFirstDivergence === null &&
            r.dllFirstStateDivergence === null,
        )
        .map((r) => r.name),
    )
    selected = selected.filter((s) => !zeroDivNames.has(s.name))
  }

  console.log(
    `${LOG} selected ${selected.length} sweep(s) (difficulty=${opts.difficulty}, dryRunTs=${opts.dryRunTs}, concurrency=${opts.concurrency})`,
  )
  if (selected.length === 0) return

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  if (mapService.getDrlgBundleData() === null) {
    throw new Error(`Packed tiles at ${TILES_DIR} carry no DRLG bundle`)
  }
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  // Stage 1: Run TS dry-runs and pre-Wine invariant checks sequentially (fast, deterministic).
  const dryRuns: Array<{ readonly spec: K9DiffSweepSpec; readonly summary: SweepDryRunSummary }> = []
  const dryRunErrors: string[] = []
  for (const spec of selected) {
    const t0 = Date.now()
    try {
      const summary = runK9DiffSweepDryRun(spec, resolveAreaBootstrap)
      const ms = Date.now() - t0
      console.log(
        `${LOG} [TS OK] ${spec.name} (d=${spec.difficulty}, cls=${spec.charClass}): frames=${summary.frames}, inputs=${summary.inputs}/${MAX_SAFE_INPUTS}, q0=${summary.queue0Inputs}, levels=${summary.visitedLevels.length} [${spec.targetLevels.join(',')}], immunes=${summary.immuneCount}, ${ms}ms`,
      )
      dryRuns.push({ spec, summary })
    } catch (err: unknown) {
      const ms = Date.now() - t0
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`${LOG} [TS FAIL] ${spec.name} (${ms}ms): ${msg}`)
      dryRunErrors.push(`${spec.name}: ${msg}`)
    }
  }
  if (dryRunErrors.length > 0) {
    throw new Error(
      `${dryRunErrors.length}/${selected.length} sweep(s) failed TS dry-run:\n${dryRunErrors.map((e) => `  - ${e}`).join('\n')}`,
    )
  }

  if (opts.dryRunTs) {
    console.log(`${LOG} --dry-run-ts passed cleanly for all ${dryRuns.length} sweep(s).`)
    return
  }

  // Stage 2: Bounded parallel Wine capture + strict zero-divergence verification.
  const scratchRoot = mkdtempSync(join(tmpdir(), 'k9-diff-sweeps-'))
  const workerCount = Math.min(opts.concurrency, dryRuns.length)
  let pool: WinePrefixPool | null = null
  let divergedCount = 0
  let zeroDivCount = 0

  try {
    pool = await createWinePrefixPool({
      size: workerCount,
      parentDir: scratchRoot,
    })
    const activePool = pool
    let cursor = 0
    const runWorker = async (workerIdx: number): Promise<void> => {
      while (true) {
        const idx = cursor++
        if (idx >= dryRuns.length) return
        const { spec, summary } = dryRuns[idx]!
        const bundle = summary.bundle
        const { rawBytes, gzBytes } = await runWineOracleForSweep(
          spec,
          bundle,
          activePool,
          workerIdx,
          scratchRoot,
        )

        // Inspect real-DLL F3+ t0[7] target levels (checked alongside divergence so
        // diverged runs still emit full packet/state diagnostics instead of aborting sibling workers).
        const f3Levels = inspectTraceF3Levels(rawBytes)
        const missingF3Levels = spec.targetLevels.filter((lvl) => !f3Levels.has(lvl))

        const expectedQueue0 = oracleQueue0InputsFromScenario(bundle.scenario)
        const cmp = compareOracleWithRecording(rawBytes, bundle.d2cap, bundle.scenario.frames, {
          expectedQueue0,
        })
        const probe = createUnitStateProbe(rawBytes)
        const replay = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        const stateDiv = probe.finish()
        const violations = strictLockstepViolations(cmp)

        const pktDivFrame = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
        const stateDivFrame = stateDiv === null ? null : stateDiv.frame
        const outcome = computePlayRecordingOutcome(pktDivFrame, stateDivFrame)
        const isZeroDiv =
          missingF3Levels.length === 0 &&
          replay.firstMismatch === null &&
          violations.length === 0 &&
          outcome === 'zero-divergence' &&
          pktDivFrame === null &&
          stateDivFrame === null &&
          cmp.matchingFrames === cmp.framesCompared

        if (isZeroDiv) {
          zeroDivCount += 1
          const entry = validatePlayRecordingManifestEntry(
            {
              name: spec.name,
              issue: 2218,
              frames: bundle.scenario.frames,
              inputs: bundle.scenario.inputs.length,
              dllFramesCompared: cmp.framesCompared,
              dllMatchingFrames: cmp.matchingFrames,
              dllFirstDivergence: null,
              dllFirstStateDivergence: null,
              outcome: 'zero-divergence',
              cellId: spec.name,
              group: spec.group,
              frozenAt: 'issue-2218',
            },
            `sweep manifest entry ${spec.name}`,
          )
          writeFileAtomic(join(opts.outDir, `${spec.name}.d2play.json`), JSON.stringify(bundle))
          writeFileAtomic(join(opts.outDir, `${spec.name}.dll-trace.ndjson.gz`), gzBytes)
          upsertPlayRecordingManifestEntry(opts.outDir, entry)
          console.log(
            `${LOG} [ZERO-DIV] ${spec.name}: ${cmp.matchingFrames}/${cmp.framesCompared} frames, inputs=${bundle.scenario.inputs.length}, gz=${gzBytes.byteLength}B -> upserted manifest.json`,
          )
        } else {
          divergedCount += 1
          const diag = {
            name: spec.name,
            group: spec.group,
            difficulty: spec.difficulty,
            playersX: 1,
            charClass: spec.charClass,
            mapSeed: spec.seed,
            prereqSave: spec.prereqSave,
            frames: bundle.scenario.frames,
            inputs: bundle.scenario.inputs.length,
            missingF3Levels,
            visitedF3Levels: [...f3Levels].sort((a, b) => a - b),
            replayFirstMismatch: replay.firstMismatch,
            strictLockstepViolations: violations,
            dllFirstDivergence: cmp.firstDivergence,
            dllFirstStateDivergence: stateDiv,
            reproCommand: `npx tsx tools/oracle/record-k9-diff-sweeps.ts --only ${spec.name} --allow-diverged`,
          }
          console.error(
            `${LOG} [DIVERGED] ${spec.name}: pkt=${pktDivFrame === null ? 'none' : `F${pktDivFrame}`} state=${stateDivFrame === null ? 'none' : `F${stateDivFrame}`} missingF3=[${missingF3Levels.join(',')}] violations=${violations.length} (NOT written to manifest.json)`,
          )
          console.error(JSON.stringify(diag, null, 2))
          if (opts.divergenceOut !== null) {
            mkdirSync(opts.divergenceOut, { recursive: true })
            writeFileSync(
              join(opts.divergenceOut, `${spec.name}.divergence.json`),
              `${JSON.stringify(diag, null, 2)}\n`,
              'utf8',
            )
            writeFileSync(join(opts.divergenceOut, `${spec.name}.d2play.json`), JSON.stringify(bundle))
            writeFileSync(join(opts.divergenceOut, `${spec.name}.dll-trace.ndjson.gz`), gzBytes)
          }
        }
      }
    }

    const settled = await Promise.allSettled(
      Array.from({ length: workerCount }, (_, idx) => runWorker(idx)),
    )
    const firstRejected = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected')
    if (firstRejected !== undefined) {
      throw firstRejected.reason
    }
  } finally {
    try {
      pool?.dispose()
    } finally {
      rmSync(scratchRoot, { recursive: true, force: true })
    }
  }

  console.log(`${LOG} DONE: zero-divergence=${zeroDivCount}, diverged=${divergedCount}`)
  if (divergedCount > 0 && !opts.allowDiverged) {
    process.exitCode = 1
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isMain) {
  runMain().catch((err: unknown) => {
    console.error(`${LOG} ERROR:`, err instanceof Error ? err.stack ?? err.message : String(err))
    process.exitCode = 1
  })
}
