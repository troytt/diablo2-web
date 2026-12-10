/**
 * Act 5 Normal Goal Scripts (`[K8b-4]` / `#2081`, extensible through `K8b-8`) wiring `BotDriver`
 * C2S-only primitives and Act 5 level connectivity to the multi-Act goal registry
 * (`tools/oracle/bot/goal-registry.ts`).
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Reads live state exclusively through `kernel-observer.ts`
 *    (zero memory writes, zero RNG consumption, zero lazy room allocation).
 * 2. **C2S-Only Actions**: Drives `LocalKernelD2gsAdapter113c` exclusively via `BotDriver` /
 *    `primitives.ts` legal 1.13c C2S packet helpers.
 * 3. **Determinism**: Zero `Math.random()`, zero `Date.now()`, zero `performance.now()`,
 *    deterministic tie-breaking throughout.
 * 4. **Strict Budget & Boundary Discipline**: Respects `driver.maxFrames` (`cell.maxFrames`),
 *    emits `C2S 0x40` (`checkpointQuestLog()`) at start, intermediate quest transitions, and
 *    completion for authoritative `S2C 0x28` + `S2C 0x52` trace evidence, and keeps `A5G1`
 *    strictly inside `L109, L110, L111, L112, L125, L126` (never entering `L113..L124` or
 *    `L127..L132`).
 */

import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
  encodeInteractWithEntity,
  encodeNpcQuestMessage,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeSpendSkillPoint,
  type SkillHand,
} from './c2s-encoders.ts'
import {
  registerCatalogGoalRunner,
  type CatalogGoalRunSummary,
} from './goal-registry.ts'
import {
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  isPlayerWaypointUnlocked,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
} from './kernel-observer.ts'
import { bucketKey, chebyshevDist, distSq, findPath, hasClearLine } from './pathfinder.ts'
import {
  interactWithNpcService,
  useRedOrSpecialPortal,
} from './primitives.ts'

/** Canonical Act 5 town NPC, destructible, & boss class IDs (`hcIdx`) verified from 1.13c `MonStats.txt`. */
export const ACT5_NPC_AND_BOSS_IDS = {
  LARZUK: 511, // 0x1FF larzuk
  ANYA_TOWN: 512, // 0x200 drehya
  MALAH: 513, // 0x201 malah
  NIHLATHAK_TOWN: 514, // 0x202 nihlathak
  QUAL_KEHK: 515, // 0x203 qual-kehk
  CAIN_TOWN: 520, // 0x208 cain6
  BARRICADE_DOOR_1: 432, // barricadedoor1 (Align=0, killable=1, resF=0, resC=50)
  BARRICADE_DOOR_2: 433, // barricadedoor2 (Align=0, killable=1, resF=0, resC=50)
  PRISON_DOOR: 434, // 0x1B2 prisondoor (A5Q2, Align=0, killable=1)
  BARRICADE_TOWER: 435, // barricadetower (Align=0, killable=1, resF=0, resC=50)
  BARRICADE_WALL_1: 524, // barricadewall1 (Align=0, killable=1, resF=0, resC=50)
  BARRICADE_WALL_2: 525, // barricadewall2 (Align=0, killable=1, resF=0, resC=50)
  FROZEN_ANYA_MONSTER: 527, // 0x20F drehyaiced (A5Q3 thawed Anya NPC monster)
  BONESAW_BREAKER: 437, // reanimatedhorde2 (SU#48 Glacial Trail L115)
  THRESH_SOCKET: 443, // siegebeast3 (SU#52 Arreat Plateau L112)
  FROZENSTEIN: 449, // snowyeti4 (SU#60 Frozen River L114)
  SHENK: 479, // overseer1 (SU#43 Siege Boss, Bloody Foothills L110)
  DAC_FARREN: 494, // imp3 (SU#49 Bloody Foothills L110)
  BLOODLORD_4: 509, // bloodlord4 (umon-only in L125, L126, L129)
  BLOODLORD_5: 510, // bloodlord5 (umon in L127 Infernal Pit)
  FROZEN_HORROR_3: 503, // frozenhorror3 (umon in L116 Drifter Cavern)
} as const

/** Destructible stationary monster-typed barricades/doors in Act 5 outdoor siege/ridge areas. */
const ACT5_BARRICADE_DOOR_CLASS_SET: ReadonlySet<number> = new Set([
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_DOOR_1,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_DOOR_2,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_WALL_1,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_WALL_2,
])

const ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET: ReadonlySet<number> = new Set([
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_DOOR_1,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_DOOR_2,
  ACT5_NPC_AND_BOSS_IDS.PRISON_DOOR,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_TOWER,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_WALL_1,
  ACT5_NPC_AND_BOSS_IDS.BARRICADE_WALL_2,
])

const ACT5_SUICIDE_MINION_CLASS_SET: ReadonlySet<number> = new Set([
  461, 462, 463, 464, 465, 466, 467, 468,
])

/** Act 5 Ice Cave monsters with 75% Normal cold resistance (`MonStats.txt ResCo=75, ResFi=0`). */
const ACT5_COLD_RESIST_CLASS_SET: ReadonlySet<number> = new Set([
  446, 447, 449, 501, 502, 503,
])

/** Canonical Act 5 quest & landmark object class IDs verified from 1.13c `Objects.txt`. */
export const ACT5_QUEST_OBJECT_IDS = {
  TOWN_PORTAL: 59,
  RED_PORTAL: 60, // InitFn=12 (L111<->L125, L112<->L126, L117<->L127, L109->L121)
  RESCUE_PORTAL: 189, // A5Q2 barbarian rescue portal / A5Q3 Anya rescue visual portal
  HARROGATH_WAYPOINT: 429,
  HARROGATH_TOWN_GATE: 449, // OperateFn=61 (L109 -> L110 gate)
  ANYA_TOWN_START: 459, // InitFn=66 (L109 Drehya Start In Town)
  ANYA_OUTSIDE_START: 460, // InitFn=67 (L114 Drehya Start Outside Town -> spawns Obj 558)
  CAGED_WUSSIE: 473, // InitFn=62 (L111 A5Q2 prison pen anchor)
  WILDERNESS_WAYPOINT: 496, // L111, L112, L117 waypoints
  ICE_CAVE_WAYPOINT: 511, // L113, L115, L118 waypoints
  FROZEN_ANYA: 558, // fana (InitFn=74, OperateFn=67 — L114 Frozen Anya quest object!)
} as const

/** Canonical Act 5 `LvlPrest.txt` `Def` IDs verified from 1.13c MPQ `LvlPrest.txt`. */
export const ACT5_LVL_PREST_IDS = {
  TOWN: 863,
  SIEGE_TO_TOWN: 865,
  SIEGE_STRIP_1: 866,
  SIEGE_DAC_FARREN_STRIP: 871, // strip06.ds1 (Dac Farren SU#49 around x=4440..4520)
  SIEGE_TO_BARRICADE: 879, // stripseigebar.ds1 (Shenk SU#43 at x=3800..3880)
  BARRICADE_TO_SIEGE: 880, // siege2barricade.ds1 (L111 WP + Eldritch)
  BARRICADE_TO_CAVE_N: 913, // NorthEntrance_Dirt.ds1 (L112 Thresh Socket + L113 Warp 71)
  BARRICADE_TO_CAVE_W: 914, // WestEntrance_Dirt.ds1 (L112 Thresh Socket + L113 Warp 71)
  BARRICADE_PRISON_MIN: 931, // SharpToothAA.ds1
  BARRICADE_PRISON_MAX: 938, // SharpToothDC.ds1
  BARRICADE_WP_DIRT: 953, // SiegeWaypoint1.ds1 (L112 WP)
  BARRICADE_WP_SNOW: 954, // SnowWaypoint1.ds1 (L117 WP)
  BARRICADE_HELL_PORTAL_N: 955, // hellwrpN.ds1 (L111->L125, L112->L126, L117->L127)
  BARRICADE_HELL_PORTAL_W: 956, // hellwrpW.ds1 (L111->L125, L112->L126, L117->L127)
  BARRICADE_FROM_CAVE_SNOW_N: 983, // NorthExit_Snow.ds1 (L117 -> L115 Warp 72)
  BARRICADE_FROM_CAVE_SNOW_W: 984, // WestExit_Snow.ds1 (L117 -> L115 Warp 72)
  ICE_PREV_MIN: 1018, // IceWback01..IceNback01 (Warp 73 back)
  ICE_PREV_MAX: 1021,
  ICE_NEXT_MIN: 1022, // IceWahead01..IceNahead01 (Warp 74 ahead)
  ICE_NEXT_MAX: 1025,
  ICE_DOWN_MIN: 1026, // IceWdown01..IceNdown01 (Warp 75 to L114 / L116)
  ICE_DOWN_MAX: 1029,
  ICE_THEME_MIN: 1030, // IceWtheme..IceNtheme (L115 Bonesaw Breaker SU#48)
  ICE_THEME_MAX: 1033,
  ICE_WP_MIN: 1034, // IceNway..IceWway (L113, L115, L118 WP)
  ICE_WP_MAX: 1037,
  ICE_RIVER_A: 1038, // RiverIce01.ds1 (L114 Frozen Anya / Frozenstein)
  ICE_RIVER_B: 1039, // RiverIce05.ds1
  ICE_POOL_A: 1040, // poolroom01a.ds1
  ICE_POOL_B: 1041, // poolroom01.ds1
} as const

/**
 * Canonical Act 5 quest NPC scroll IDs (`C2S 0x31`) verified directly from `D2Game.dll`:
 * - `ACT5Q1_NpcIntroAndRewardLarzuk_6FC7B4F0`: Larzuk (`0x1FF`) `0x4E6D` intro / `0x4E7A` reward (`w35 |= 0x0020`).
 * - `ACT5Q2_OnQualKehkScrollCallback_6FC7C9E0`: Qual-Kehk (`0x203`) `0x4E80` intro / `0x4E8E` runes (`w36 |= 0x0001`).
 * - `ACT5Q3_OnMalahOrAnyaScrollCallback_6FC7F5E0`:
 *   - `0x4EA3`: Frozen Anya found (`C2S 0x31 target=0xFFFFFFFF` -> `fState=4`, `bStatus=3`).
 *   - `0x4E9F`: Malah (`0x201`) thawing potion (`ice `, `bStatus=4`).
 *   - `0x4EA4`: Malah (`0x201`) Scroll of Resistance (`tr2 `, `w37 |= 0x0100`, spawns Town Anya `0x200` & Red Portal).
 *   - `0x4EA8`: Town Anya (`0x200`) class rare (`w37 |= 0x0601`, clears bit 1).
 */
export const ACT5_QUEST_SCROLL_IDS = {
  A5Q1_LARZUK_INTRO: 0x4e6d,
  A5Q1_LARZUK_REWARD: 0x4e7a,
  A5Q2_QUAL_KEHK_INTRO: 0x4e80,
  A5Q2_QUAL_KEHK_REWARD: 0x4e8e,
  A5Q3_MALAH_INTRO: 0x4e94,
  A5Q3_MALAH_POTION: 0x4e9f,
  A5Q3_FOUND_ANYA: 0x4ea3,
  A5Q3_MALAH_RESIST_SCROLL: 0x4ea4,
  A5Q3_ANYA_RARE_REWARD: 0x4ea8,
} as const

/** Fixed `L109` Harrogath preset landmark coordinates (`Expansion/Town/townWest.ds1`). */
const L109_LANDMARKS = {
  SPAWN: { x: 5098, y: 5023 },
  LARZUK: { x: 5144, y: 5037 },
  MALAH: { x: 5082, y: 5030 },
  PORTAL_PAD: { x: 5112, y: 5052 },
  WAYPOINT: { x: 5114, y: 5069 },
  CAIN: { x: 5078, y: 5088 },
  QUAL_KEHK: { x: 5057, y: 5078 },
  TOWN_GATE: { x: 5026, y: 5094 },
  ANYA_TOWN: { x: 5107, y: 5114 }, // Obj 459 preset in townWest.ds1
} as const

/** Canonical Act 5 waypoint levels (`WAYPOINT_AREA_IDS_113C[30..38]`). */
const ACT5_WAYPOINT_LEVEL_SET: ReadonlySet<number> = new Set([
  109, 111, 112, 113, 115, 123, 117, 118, 129,
])
const ACT5_WAYPOINT_CANDIDATES: readonly number[] = [109, 111, 112, 113, 115, 123, 117, 118, 129]

/** Act 5 Group `A5G2` levels (`L113..L117, L127`) used to gate A5G2-specific bot tuning away from `A5G1`. */
const ACT5_A5G2_LEVEL_SET: ReadonlySet<number> = new Set([113, 114, 115, 116, 117, 127])
function isA5G2Level(levelId: number): boolean {
  return ACT5_A5G2_LEVEL_SET.has(levelId)
}

const LEFT_HAND_COMBAT_SKILL_IDS: ReadonlySet<number> = new Set([
  0, 96, 97, 106, 111, 112, 116, 144, 152,
])

const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set([
  98, 99, 100, 102, 103, 104, 105, 108, 109, 110, 113, 114, 115, 118, 119, 120, 122, 123, 124, 125,
])

const HEAL_POTION_CODES: ReadonlySet<string> = new Set([
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])

const MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])

type Act5EdgeKind = 'outdoor' | 'red-portal' | 'warp'

export interface Act5LevelEdge {
  readonly to: number
  readonly kind: Act5EdgeKind
}

/**
 * Act 5 Normal `A5G1` + `A5G2` level connectivity graph verified directly from 1.13c `Levels.txt`:
 * - `A5G1`: `L109 <-> L110 <-> L111 <-> L112`, `L111 <-> L125`, `L112 <-> L126`
 * - `A5G2`: `L113 <-> L114`, `L113 <-> L115`, `L115 <-> L116`, `L115 <-> L117`, `L117 <-> L127`
 * Intentionally omits `L112 <-> L113` and `L117 <-> L118` so `A5G1` and `A5G2` stay strictly
 * disjoint and neither group can wander into `A5G3..A5G5`.
 */
const ACT5_LEVEL_GRAPH: ReadonlyMap<number, readonly Act5LevelEdge[]> = new Map([
  [109, [{ to: 110, kind: 'outdoor' }]],
  [
    110,
    [
      { to: 109, kind: 'outdoor' },
      { to: 111, kind: 'outdoor' },
    ],
  ],
  [
    111,
    [
      { to: 110, kind: 'outdoor' },
      { to: 112, kind: 'outdoor' },
      { to: 125, kind: 'red-portal' },
    ],
  ],
  [
    112,
    [
      { to: 111, kind: 'outdoor' },
      { to: 126, kind: 'red-portal' },
    ],
  ],
  [125, [{ to: 111, kind: 'red-portal' }]],
  [126, [{ to: 112, kind: 'red-portal' }]],
  [
    113,
    [
      { to: 114, kind: 'warp' },
      { to: 115, kind: 'warp' },
    ],
  ],
  [114, [{ to: 113, kind: 'warp' }]],
  [
    115,
    [
      { to: 113, kind: 'warp' },
      { to: 116, kind: 'warp' },
      { to: 117, kind: 'warp' },
    ],
  ],
  [116, [{ to: 115, kind: 'warp' }]],
  [
    117,
    [
      { to: 115, kind: 'warp' },
      { to: 127, kind: 'red-portal' },
    ],
  ],
  [127, [{ to: 117, kind: 'red-portal' }]],
])

const FINAL_CHECKPOINT_RESERVE_FRAMES = 6

function budgetLeft(driver: BotDriver, reserve = FINAL_CHECKPOINT_RESERVE_FRAMES): number {
  const usableCeiling = Math.max(0, driver.maxFrames - reserve)
  return Math.max(0, usableCeiling - driver.frame)
}

function capBudget(
  driver: BotDriver,
  want: number,
  reserve = FINAL_CHECKPOINT_RESERVE_FRAMES,
): number {
  return Math.min(Math.max(0, want | 0), budgetLeft(driver, reserve))
}

function safeStepFrames(
  driver: BotDriver,
  frames: number,
  stopWhen?: () => boolean,
  reserve = FINAL_CHECKPOINT_RESERVE_FRAMES,
): number {
  const allowed = capBudget(driver, frames, reserve)
  if (allowed <= 0) return 0
  return driver.stepFrames(allowed, stopWhen)
}

function safeCheckpointQuestLog(driver: BotDriver, state: { questCheckpoints: number }): boolean {
  if (driver.frame + 3 > driver.maxFrames) return false
  driver.checkpointQuestLog()
  state.questCheckpoints += 1
  return true
}

function recordVisitedLevel(visited: number[], areaId: number): void {
  const lvl = areaId | 0
  if (lvl > 0 && !visited.includes(lvl)) {
    visited.push(lvl)
  }
}

function safeSelectSkill(driver: BotDriver, hand: SkillHand, skillId: number): void {
  if (driver.frame + 2 > driver.maxFrames) return
  driver.selectSkill(hand, skillId)
}

function resolveLearnedSkillPlan(
  driver: BotDriver,
  cell: ActCatalogCell,
  primarySkillId?: number,
): {
  readonly primarySkillId: number | undefined
  readonly offensiveSkills: readonly number[]
  readonly auraSkills: readonly number[]
} {
  const plr = driver.observePlayer()
  const learnedSet = new Set<number>()
  for (let i = 0; i < plr.learnedSkills.length; i++) {
    const sk = plr.learnedSkills[i]!
    if (sk.level > 0 && sk.itemGuid === 0xffffffff) {
      learnedSet.add(sk.skillId)
    }
  }

  const auraSkills: number[] = []
  const offensiveSkills: number[] = []

  if (primarySkillId !== undefined && learnedSet.has(primarySkillId)) {
    if (PALADIN_AURA_SKILL_IDS.has(primarySkillId)) {
      auraSkills.push(primarySkillId)
    } else {
      offensiveSkills.push(primarySkillId)
    }
  }

  for (let i = 0; i < cell.expectedSkills.length; i++) {
    const skId = cell.expectedSkills[i]!
    if (!learnedSet.has(skId)) continue
    if (PALADIN_AURA_SKILL_IDS.has(skId)) {
      if (!auraSkills.includes(skId)) auraSkills.push(skId)
    } else if (!offensiveSkills.includes(skId)) {
      offensiveSkills.push(skId)
    }
  }

  const resolvedPrimary =
    primarySkillId !== undefined && learnedSet.has(primarySkillId)
      ? primarySkillId
      : offensiveSkills.length > 0
        ? offensiveSkills[0]
        : undefined

  return { primarySkillId: resolvedPrimary, offensiveSkills, auraSkills }
}

function primeInitialSkills(
  driver: BotDriver,
  plan: ReturnType<typeof resolveLearnedSkillPlan>,
): void {
  if (plan.auraSkills.length > 0) {
    safeSelectSkill(driver, 'right', plan.auraSkills[0]!)
  }
  if (plan.primarySkillId !== undefined) {
    const hand: SkillHand = LEFT_HAND_COMBAT_SKILL_IDS.has(plan.primarySkillId) ? 'left' : 'right'
    if (hand === 'left' || plan.auraSkills.length === 0) {
      safeSelectSkill(driver, hand, plan.primarySkillId)
    }
  }
}

/** Shortest deterministic BFS path across `ACT5_LEVEL_GRAPH` from `fromArea` to `toArea`. */
export function findAct5LevelPath(
  fromArea: number,
  toArea: number,
  forbiddenAreas?: ReadonlySet<number>,
): readonly Act5LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: Act5LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT5_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      if (forbiddenAreas !== undefined && edge.to !== goal && forbiddenAreas.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: Act5LevelEdge[] = []
        let node = goal
        while (node !== start) {
          const step = prev.get(node)!
          rev.push(step.edge)
          node = step.from
        }
        rev.reverse()
        return rev
      }
      queue.push(edge.to)
    }
  }

  return null
}

function maintainCombatVitals(
  driver: BotDriver,
  levelId: number,
  endFrame: number,
  skipLoot = false,
): void {
  if (levelId === 109 || driver.frame >= endFrame) return
  const isA5G2 =
    levelId === 113 ||
    levelId === 114 ||
    levelId === 115 ||
    levelId === 116 ||
    levelId === 117 ||
    levelId === 127

  if (isA5G2) {
    const tr = getBloodManaTracker(driver)
    const plr = driver.observePlayer()
    const hpPctNow = plr.maxHp > 0 ? (plr.hp * 100) / plr.maxHp : 100
    const mpPctNow = plr.maxMana > 0 ? (plr.mana * 100) / plr.maxMana : 100
    const items = readPlayerInventoryItems(driver.adapter)
    const potRank = (code: string): number => {
      switch (code) {
        case 'rvl': return 7
        case 'rvs': return 6
        case 'hp5': return 5
        case 'hp4': return 4
        case 'hp3': return 3
        case 'hp2': return 2
        case 'hp1': return 1
        default: return 0
      }
    }
    const bestHp = items
      .filter((it) => (it.isBelt || it.isInventory) && HEAL_POTION_CODES.has(it.code))
      .sort((a, b) => potRank(b.code) - potRank(a.code) || a.unitId - b.unitId)[0]
    const hpCd =
      hpPctNow < 30
        ? 12
        : hpPctNow < 50
          ? 24
          : 70
    const wantDrinkHp = bestHp !== undefined && hpPctNow < 72 && driver.frame - tr.lastHpPotFrame >= hpCd
    const mpCd = plr.mana < 15 ? 16 : 60
    const wantDrinkMp = (mpPctNow < 30 || plr.mana < 15) && driver.frame - tr.lastMpPotFrame >= mpCd

    if (wantDrinkHp && bestHp !== undefined) {
      if (bestHp.isInventory) {
        driver.useInventoryItem(bestHp.unitId)
      } else {
        driver.drinkPotionIfNeeded({ hpPct: 99, manaPct: 0, maxEndFrame: endFrame })
      }
      tr.lastHpPotFrame = driver.frame
    }
    if (wantDrinkMp && driver.frame < endFrame) {
      const beltMpItem = items.find((it) => it.isBelt && MANA_POTION_CODES.has(it.code))
      if (beltMpItem !== undefined) {
        driver.drinkPotionIfNeeded({ hpPct: 0, manaPct: 99, maxEndFrame: endFrame })
        tr.lastMpPotFrame = driver.frame
      } else {
        const invMp = items.find((it) => it.isInventory && MANA_POTION_CODES.has(it.code))
        if (invMp !== undefined) {
          driver.useInventoryItem(invMp.unitId)
          tr.lastMpPotFrame = driver.frame
        }
      }
    }
    if (driver.frame >= endFrame || skipLoot) return

    const curItems = readPlayerInventoryItems(driver.adapter)
    const totalHpPots = curItems.filter(
      (it) => (it.isBelt || it.isInventory) && HEAL_POTION_CODES.has(it.code),
    ).length
    const totalMpPots = curItems.filter(
      (it) => (it.isBelt || it.isInventory) && MANA_POTION_CODES.has(it.code),
    ).length
    const totalTsc = curItems.filter(
      (it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'),
    ).length
    const wantLootHp = totalHpPots < 9
    const wantLootMp = totalMpPots < 4 || plr.mana < 160
    const wantLootTsc = (levelId === 113 || levelId === 114) && totalTsc < 3
    if (wantLootHp || wantLootMp || wantLootTsc) {
      const pNow = driver.observePlayer()
      const units = readActiveUnits(driver.adapter)
      const lootGrid = readLoadedCollisionGrid(driver.adapter)
      const immediateDanger = units.monsters.some(
        (m) =>
          m.levelId === levelId &&
          m.isHostile &&
          m.isKillable &&
          !m.isDead &&
          !m.isNpc &&
          !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
          chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 10,
      )
      if (!immediateDanger) {
        const lootRank = (code: string): number => {
          if (wantLootTsc && code === 'tsc') return 9
          if (wantLootHp && HEAL_POTION_CODES.has(code)) return potRank(code) + 1
          if (wantLootMp && MANA_POTION_CODES.has(code)) {
            if (code === 'mp5') return 5
            if (code === 'mp4') return 4
            if (code === 'mp3') return 3
            return 2
          }
          return 0
        }
        const nearPot = units.groundItems
          .filter((g) => {
            if (g.levelId !== levelId || tr.failedPickupIds.has(g.unitId)) return false
            if (lootRank(g.code) <= 0 || distSq(pNow.x, pNow.y, g.x, g.y) > 18 * 18) return false
            const m = lootGrid.getMask(g.x, g.y)
            return m !== null && (m & PLAYER_MOVE_COLLIDE_MASK_113C) === 0
          })
          .sort(
            (a, b) =>
              lootRank(b.code) - lootRank(a.code) ||
              distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) ||
              a.unitId - b.unitId,
          )[0]
        if (nearPot !== undefined) {
          const picked = driver.pickupGroundItem(nearPot.code, {
            maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
          })
          if (!picked) {
            tr.failedPickupIds.add(nearPot.unitId)
          }
        }
      }
    }
    return
  }

  driver.drinkPotionIfNeeded({ hpPct: 82, manaPct: 35, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 80
  const needMana = plr.maxMana > 0 && plr.mana * 100 < plr.maxMana * 35
  const items = readPlayerInventoryItems(driver.adapter)

  if (needHp) {
    const invHp = items.find((it) => it.isInventory && HEAL_POTION_CODES.has(it.code))
    if (invHp !== undefined) {
      driver.useInventoryItem(invHp.unitId)
    }
  }
  if (needMana && driver.frame < endFrame) {
    const invMp = items.find((it) => it.isInventory && MANA_POTION_CODES.has(it.code))
    if (invMp !== undefined) {
      driver.useInventoryItem(invMp.unitId)
    }
  }
  if (driver.frame >= endFrame) return

  const beltHp = items.filter((it) => it.isBelt && HEAL_POTION_CODES.has(it.code)).length
  const beltMp = items.filter((it) => it.isBelt && MANA_POTION_CODES.has(it.code)).length
  const wantHpPot = beltHp < 4 || needHp
  const wantMpPot = beltMp < 2 || needMana || plr.mana < 140
  if (wantHpPot || wantMpPot) {
    const pNow = driver.observePlayer()
    const units = readActiveUnits(driver.adapter)
    const immediateDanger = units.monsters.some(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
        chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
    )
    if (!immediateDanger) {
      const nearPot = units.groundItems.find(
        (g) =>
          g.levelId === levelId &&
          ((wantHpPot && HEAL_POTION_CODES.has(g.code)) ||
            (wantMpPot && MANA_POTION_CODES.has(g.code))) &&
          distSq(pNow.x, pNow.y, g.x, g.y) <= 16 * 16,
      )
      if (nearPot !== undefined) {
        driver.pickupGroundItem(nearPot.code, {
          maxFrames: Math.min(40, Math.max(0, endFrame - driver.frame)),
        })
      }
    }
  }
}

/** Sorceress `Skills.txt` ids for the Telekinesis -> Teleport prerequisite chain. */
const SORC_SKILL_TELEKINESIS = 43
const SORC_SKILL_TELEPORT = 54
const SORC_SKILL_FROZEN_ARMOR = 40
/** Teleport mana cost is a flat 24 at every skill level (`Skills.txt` `mana=24`, `lvlmana=-1`, `minmana=1`); keep 1 spare. */
const TELEPORT_MIN_MANA = 25

/**
 * Spend unallocated skill points via legal `C2S 0x3B` (`SpendSkillPoint`) on Telekinesis (`43`)
 * then Teleport (`54`) when the character has not learned them yet. Returns whether Teleport is
 * castable afterwards.
 */
function ensureTeleportLearned(driver: BotDriver): boolean {
  const hasSkill = (id: number): boolean =>
    driver.observePlayer().learnedSkills.some((s) => s.skillId === id && s.level > 0)
  const chain = [SORC_SKILL_TELEKINESIS, SORC_SKILL_TELEPORT]
  for (let i = 0; i < chain.length; i++) {
    const id = chain[i]!
    if (hasSkill(id)) continue
    if (driver.observePlayer().skillPoints < 1 || driver.frame + 3 > driver.maxFrames) return false
    driver.sendC2S(encodeSpendSkillPoint(id))
    safeStepFrames(driver, 2)
  }
  return hasSkill(SORC_SKILL_TELEPORT)
}

function isPlayerDead(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.hp <= 0 || p.animMode === 0 || p.animMode === 17
}

/**
 * Death recovery exactly like a human client pressing Esc on the death screen: wait for
 * `PLRMODE_DEAD` (`0x11`), emit `C2S 0x41` (`ResurrectPlayer`, gated on that mode by
 * `D2Game:0x6FCF14B0`), and wait for the respawn in the Act 5 town (`L109`).
 */
function recoverFromDeath(driver: BotDriver, visited: number[], reserve: number): boolean {
  if (!isPlayerDead(driver)) return true
  safeStepFrames(driver, 60, () => driver.observePlayer().animMode === 17, reserve)
  if (driver.observePlayer().animMode !== 17 || budgetLeft(driver, reserve) < 10) return false
  driver.sendC2S(encodeResurrectPlayer())
  safeStepFrames(driver, 80, () => driver.currentAreaId === 109 && !isPlayerDead(driver), reserve)
  recordVisitedLevel(visited, driver.currentAreaId)
  return driver.currentAreaId === 109 && !isPlayerDead(driver)
}

/** Learn Frozen Armor (`40`, no prerequisite) with a spare skill point; it freezes melee attackers. */
function ensureFrozenArmorLearned(driver: BotDriver): boolean {
  const hasSkill = (): boolean =>
    driver.observePlayer().learnedSkills.some(
      (s) => s.skillId === SORC_SKILL_FROZEN_ARMOR && s.level > 0,
    )
  if (hasSkill()) return true
  if (driver.observePlayer().skillPoints < 1 || driver.frame + 3 > driver.maxFrames) return false
  driver.sendC2S(encodeSpendSkillPoint(SORC_SKILL_FROZEN_ARMOR))
  safeStepFrames(driver, 2)
  return hasSkill()
}

/** Self-cast Frozen Armor (`40`) via `C2S` right-skill-on-location at the player's own tile. */
function castFrozenArmor(driver: BotDriver, reserve: number): void {
  if (budgetLeft(driver, reserve) < 20) return
  const p = driver.observePlayer()
  if (p.mana < 12) return
  safeSelectSkill(driver, 'right', SORC_SKILL_FROZEN_ARMOR)
  driver.sendC2S(encodeRightSkillOnLocation(p.x, p.y))
  safeStepFrames(driver, 14, undefined, reserve)
}

function hasMobileHostileWithin(driver: BotDriver, levelId: number, radius: number): boolean {
  const p = driver.observePlayer()
  return readActiveUnits(driver.adapter).monsters.some(
    (m) =>
      m.levelId === levelId &&
      m.isHostile &&
      m.isKillable &&
      !m.isDead &&
      !m.isNpc &&
      !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
      chebyshevDist(p.x, p.y, m.x, m.y) <= radius,
  )
}

/**
 * Cast one Teleport (`54`) hop via `C2S` right-skill-on-location onto the loaded walkable tile
 * within `hopRange` subtiles that lies closest to `target` (skipping tiles hugged by hostiles).
 * Returns true when the player's position actually changed.
 */
function teleportHopToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  endFrame: number,
  hopRange = 22,
): boolean {
  const p = driver.observePlayer()
  if (p.mana < TELEPORT_MIN_MANA || driver.frame + 4 > endFrame) return false
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const hostiles = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
  )
  const curD = distSq(p.x, p.y, target.x, target.y)
  let best: ObservedPoint | null = null
  let bestScore = Number.MAX_SAFE_INTEGER
  for (let dy = -hopRange; dy <= hopRange; dy++) {
    for (let dx = -hopRange; dx <= hopRange; dx++) {
      if (dx * dx + dy * dy > hopRange * hopRange) continue
      const x = p.x + dx
      const y = p.y + dy
      const d = distSq(x, y, target.x, target.y)
      if (d >= curD || d >= bestScore) continue
      const mask = grid.getMask(x, y)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (findRoomAt(rooms2, x, y) === undefined) continue
      let crowded = false
      for (let i = 0; i < hostiles.length; i++) {
        if (chebyshevDist(x, y, hostiles[i]!.x, hostiles[i]!.y) <= 3) {
          crowded = true
          break
        }
      }
      if (crowded) continue
      best = { x, y }
      bestScore = d
    }
  }
  if (best === null) return false
  return castTeleportTo(driver, levelId, best, endFrame)
}

/** Cast Teleport (`54`) onto `dest` and report whether the player's position actually changed. */
function castTeleportTo(
  driver: BotDriver,
  levelId: number,
  dest: ObservedPoint,
  endFrame: number,
): boolean {
  const p = driver.observePlayer()
  if (p.mana < TELEPORT_MIN_MANA || driver.frame + 4 > endFrame) return false
  if (p.rightSkillId !== SORC_SKILL_TELEPORT) {
    safeSelectSkill(driver, 'right', SORC_SKILL_TELEPORT)
  }
  driver.sendC2S(encodeRightSkillOnLocation(dest.x, dest.y))
  const moved = (): boolean => {
    const q = driver.observePlayer()
    return q.areaId !== levelId || chebyshevDist(q.x, q.y, p.x, p.y) > 3
  }
  driver.stepFrames(Math.max(0, Math.min(18, endFrame - driver.frame)), moved)
  return moved()
}

/**
 * Evasive same-level traversal for under-geared characters: run along the frontier navigator
 * without fighting and Teleport (`54`) past any hostile pack that closes within `threatRadius`.
 */
function blinkOrRunToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly threatRadius?: number | undefined
  },
): boolean {
  return navigateSameLevelFrontier(driver, levelId, target, {
    stopWhen: opts.stopWhen,
    maxFrames: opts.maxFrames,
    engageBlockingMonsters: false,
    evadeThreatRadius: opts.threatRadius !== undefined ? opts.threatRadius : 8,
  })
}

function findRoomAt(rooms2: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) {
      return r
    }
  }
  return undefined
}

/**
 * Deterministically find a safe walkable kite tile `8..15` subtiles away from mobile hostile
 * monsters while staying strictly inside `levelId`.
 */
function findSafeKiteTile(
  driver: BotDriver,
  levelId: number,
  mobileHostiles: readonly ObservedMonster[],
  anchor?: ObservedPoint,
  retreatToward?: ObservedPoint,
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)

  const dirs: readonly (readonly [number, number])[] = [
    [1, 0], [1, 1], [0, 1], [-1, 1],
    [-1, 0], [-1, -1], [0, -1], [1, -1],
  ]
  const radii = [10, 15] as const
  const cands: Array<{ readonly x: number; readonly y: number; readonly score: number }> = []

  for (let ri = 0; ri < radii.length; ri++) {
    const rad = radii[ri]!
    for (let di = 0; di < dirs.length; di++) {
      const [dx, dy] = dirs[di]!
      const norm = Math.hypot(dx, dy)
      const cx = plr.x + Math.round((dx * rad) / norm)
      const cy = plr.y + Math.round((dy * rad) / norm)
      const mask = grid.getMask(cx, cy)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (grid.getLevelIdAt(cx, cy) !== levelId) continue
      const rm = findRoomAt(rooms2, cx, cy)
      if (rm === undefined) continue

      let minHostileDist = 100
      let walksIntoCloseHostile = false
      for (let hi = 0; hi < mobileHostiles.length; hi++) {
        const h = mobileHostiles[hi]!
        const d = Math.hypot(cx - h.x, cy - h.y)
        if (d < minHostileDist) minHostileDist = d
        const dhPlr = Math.hypot(h.x - plr.x, h.y - plr.y)
        if (dhPlr <= 11) {
          const dot = (cx - plr.x) * (h.x - plr.x) + (cy - plr.y) * (h.y - plr.y)
          if (dot > 0) walksIntoCloseHostile = true
        }
      }
      if (minHostileDist < 2) continue

      let score = Math.min(minHostileDist, 24) * 14
      if (minHostileDist < 9) score -= (9 - minHostileDist) * 28
      if (walksIntoCloseHostile) score -= 140
      if (anchor !== undefined) {
        const dAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dAnchor > 30) score -= (dAnchor - 30) * 2
        else if (dAnchor < 9) score -= (9 - dAnchor) * 3
      }
      if (retreatToward !== undefined) {
        const dPlrRet = Math.hypot(plr.x - retreatToward.x, plr.y - retreatToward.y)
        if (dPlrRet > 20) {
          const dCandRet = Math.hypot(cx - retreatToward.x, cy - retreatToward.y)
          score += (dPlrRet - dCandRet) * 14
        }
      }
      cands.push({ x: cx, y: cy, score })
    }
  }

  cands.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x)
  const maxChecks = Math.min(cands.length, 5)
  for (let i = 0; i < maxChecks; i++) {
    const c = cands[i]!
    const path = findPath(grid, { x: plr.x, y: plr.y }, { x: c.x, y: c.y }, {
      arrivalRadius: 2,
      maxNodes: 500,
    })
    if (path.reachedGoal) {
      return { x: c.x, y: c.y }
    }
  }

  // Narrow-corridor BFS fallback for Act 5 Ice Caves (`L113..L116`) and Infernal Pit (`L127`)
  // where 8-spoke fixed-radius circles land on river/cave walls: search reachable walkable tiles
  // within `chebyshevDist <= 14` and pick the tile maximizing clearance from all mobile hostiles.
  if (
    levelId === 113 ||
    levelId === 114 ||
    levelId === 115 ||
    levelId === 116 ||
    levelId === 127
  ) {
    const qx: number[] = [plr.x]
    const qy: number[] = [plr.y]
    const seen = new Set<number>([(plr.x & 0xffff) | ((plr.y & 0xffff) << 16)])
    const stepDirs: readonly (readonly [number, number])[] = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
    ]
    let head = 0
    let bestTile: ObservedPoint | null = null
    let bestScore = -1e9
    while (head < qx.length && head < 700) {
      const cx = qx[head]!
      const cy = qy[head]!
      head++
      for (let d = 0; d < 4; d++) {
        const nx = cx + stepDirs[d]![0]
        const ny = cy + stepDirs[d]![1]
        if (chebyshevDist(plr.x, plr.y, nx, ny) > 14) continue
        const key = (nx & 0xffff) | ((ny & 0xffff) << 16)
        if (seen.has(key)) continue
        const m = grid.getMask(nx, ny)
        if (m === null || (m & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        if (grid.getLevelIdAt(nx, ny) !== levelId) continue
        seen.add(key)
        qx.push(nx)
        qy.push(ny)
      }
      const dPlr = chebyshevDist(plr.x, plr.y, cx, cy)
      if (dPlr < 4) continue
      let minHostileDist = 100
      for (let hi = 0; hi < mobileHostiles.length; hi++) {
        const h = mobileHostiles[hi]!
        const d = Math.hypot(cx - h.x, cy - h.y)
        if (d < minHostileDist) minHostileDist = d
      }
      if (minHostileDist < 2.5) continue
      let score = Math.min(minHostileDist, 24) * 18 + Math.min(dPlr, 14) * 2
      if (retreatToward !== undefined) {
        const dPlrRet = Math.hypot(plr.x - retreatToward.x, plr.y - retreatToward.y)
        if (dPlrRet > 20) {
          const dTileRet = Math.hypot(cx - retreatToward.x, cy - retreatToward.y)
          score += (dPlrRet - dTileRet) * 14
        }
      } else if (anchor !== undefined) {
        const dPlrAnchor = Math.hypot(plr.x - anchor.x, plr.y - anchor.y)
        const dTileAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dTileAnchor < dPlrAnchor) {
          score += Math.min(14, dPlrAnchor - dTileAnchor) * 6
        }
      }
      if (
        score > bestScore ||
        (score === bestScore &&
          bestTile !== null &&
          (cy < bestTile.y || (cy === bestTile.y && cx < bestTile.x)))
      ) {
        bestScore = score
        bestTile = { x: cx, y: cy }
      }
    }
    if (bestTile !== null) return bestTile
  }
  return null
}

/**
 * Deterministically find the closest reachable walkable subtile within `minDist..maxDist` of
 * `target` that has unobstructed missile line-of-sight (`MISSILE_LOS_COLLIDE_MASK_113C`) to
 * `target`. Essential for `A5Q2` prison doors (`434:prisondoor`) and Act 5 ridge barricades so the
 * bot walks around to the open gate side rather than stalling behind a fence wall.
 */
function findReachableLosTile(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  minDist = 3,
  maxDist = 11,
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const cands: Array<{ readonly x: number; readonly y: number; readonly dPlr: number; readonly dTgt: number }> = []

  for (let dy = -maxDist; dy <= maxDist; dy += 2) {
    for (let dx = -maxDist; dx <= maxDist; dx += 2) {
      const dTgt = Math.max(Math.abs(dx), Math.abs(dy))
      if (dTgt < minDist || dTgt > maxDist) continue
      const cx = target.x + dx
      const cy = target.y + dy
      const mask = grid.getMask(cx, cy)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (grid.getLevelIdAt(cx, cy) !== levelId) continue
      if (!hasClearLine(grid, cx, cy, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)) continue
      cands.push({ x: cx, y: cy, dPlr: distSq(plr.x, plr.y, cx, cy), dTgt })
    }
  }

  cands.sort((a, b) => a.dPlr - b.dPlr || a.dTgt - b.dTgt || a.y - b.y || a.x - b.x)
  const limit = Math.min(cands.length, 24)
  for (let i = 0; i < limit; i++) {
    const c = cands[i]!
    const path = findPath(grid, { x: plr.x, y: plr.y }, { x: c.x, y: c.y }, {
      arrivalRadius: 1,
      maxNodes: 20000,
    })
    if (path.reachedGoal) {
      return { x: c.x, y: c.y }
    }
  }
  return null
}

/**
 * Deterministic Sorceress hit-and-kite combat helper for Act 5 Normal:
 * - Strictly targets `isHostile && isKillable && !isDead && !isNpc` (automatically ignoring
 *   friendly `act5barb1..4`, `act5pow`, and unkillable units).
 * - Uses **Fire Ball (`47`)** first on Act 5 wooden barricades/doors/towers (`432, 433, 434, 435,
 *   524, 525` which have `0%` Fire resist vs `50%` Cold resist) without needlessly kiting away from
 *   stationary structures.
 * - Uses **Frozen Orb (`64`)** + **Fire Ball (`47`)** / **Chain Lightning (`53`)** against mobile
 *   demons and bosses (Shenk `479`, Dac Farren `494`, Thresh Socket `443`, `509:bloodlord4`),
 *   kiting cleanly whenever a mobile enemy closes within `dist <= 8`.
 */
/** Per-driver persistent Blood Mana & potion cooldown tracker for Act 5 A5G2 combat. */
interface Act5BloodManaTracker {
  bloodManaUntilFrame: number
  lastCastFrame: number
  lastCastHp: number
  lastCastMana: number
  lastCastCostly: boolean
  lastHpPotFrame: number
  lastMpPotFrame: number
  failedPickupIds: Set<number>
}
const ACT5_BLOOD_MANA_TRACKERS = new WeakMap<BotDriver, Act5BloodManaTracker>()

function getBloodManaTracker(driver: BotDriver): Act5BloodManaTracker {
  let tr = ACT5_BLOOD_MANA_TRACKERS.get(driver)
  if (tr === undefined) {
    tr = {
      bloodManaUntilFrame: -1,
      lastCastFrame: -100,
      lastCastHp: -1,
      lastCastMana: -1,
      lastCastCostly: false,
      lastHpPotFrame: -200,
      lastMpPotFrame: -200,
      failedPickupIds: new Set<number>(),
    }
    ACT5_BLOOD_MANA_TRACKERS.set(driver, tr)
  }
  return tr
}

function kiteAndEngageAct5(
  driver: BotDriver,
  levelId: number,
  opts: {
    readonly maxFrames: number
    readonly searchRadius?: number | undefined
    readonly primarySkillId?: number | undefined
    readonly targetClassIds?: readonly number[] | undefined
    readonly priorityClassIds?: readonly number[] | undefined
    readonly anchor?: ObservedPoint | undefined
    readonly retreatToward?: ObservedPoint | (() => ObservedPoint) | undefined
    readonly stopWhen?: (() => boolean) | undefined
    readonly reserveFrames?: number | undefined
  },
): { readonly killedOrCleared: boolean; readonly framesUsed: number } {
  const startFrame = driver.frame
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const endFrame = Math.min(driver.maxFrames - reserve, startFrame + Math.max(0, opts.maxFrames | 0))
  const searchRadius = opts.searchRadius !== undefined ? opts.searchRadius : 22
  const searchRadiusSq = searchRadius * searchRadius
  const targetSet =
    opts.targetClassIds !== undefined ? new Set<number>(opts.targetClassIds) : undefined
  const prioritySet =
    opts.priorityClassIds !== undefined ? new Set<number>(opts.priorityClassIds) : undefined

  const plrInit = driver.observePlayer()
  const hasSkill = (id: number): boolean =>
    plrInit.learnedSkills.some((s) => s.skillId === id && s.level > 0 && s.itemGuid === 0xffffffff)
  const hasOrb = hasSkill(64)
  const hasFireBall = hasSkill(47)
  const hasChainLit = hasSkill(53)
  const hasFireBolt = hasSkill(36)

  let lastOrbFrame = -100
  let lastCastFrame = -100
  let lastKiteFrame = -100
  const bm = getBloodManaTracker(driver)

  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }
    const p = driver.observePlayer()
    if (p.areaId !== levelId || p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
    }
    maintainCombatVitals(driver, levelId, endFrame)
    if (driver.frame >= endFrame) break

    const pNow = driver.observePlayer()
    // Detect `STATE_BLOOD_MANA` (cast ONLY by `471:succubus3` in `L113` and `473:succubus5` in
    // `L114` whenever `maxMana >= maxHp`): a costly spell (`47`/`53`/`64`) drained HP while Mana
    // did not decrease. Never confuse potion recovery (`rvs`/`mp5`) on non-Succubus packs for Blood
    // Mana, and while Blood Mana is active skip 24..30-cost `64`/`53` while keeping lv10 Fire Ball
    // (`47`, 14 cost, high DPS splash) so packs die quickly without self-draining 30 HP/cast.
    const hasSuccubusInLevel = levelId === 113 || levelId === 114
    if (bm.lastCastCostly && driver.frame > bm.lastCastFrame && bm.lastCastMana > 0) {
      if (hasSuccubusInLevel && pNow.mana >= bm.lastCastMana && pNow.hp <= bm.lastCastHp - 10) {
        bm.bloodManaUntilFrame = Math.max(bm.bloodManaUntilFrame, driver.frame + 220)
      } else if (pNow.mana <= bm.lastCastMana - 5) {
        bm.bloodManaUntilFrame = -1
      }
      bm.lastCastCostly = false
    }
    const isBloodManaActive = hasSuccubusInLevel && driver.frame < bm.bloodManaUntilFrame
    const grid = readLoadedCollisionGrid(driver.adapter)
    const allHostiles = readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        distSq(pNow.x, pNow.y, m.x, m.y) <= searchRadiusSq,
    )
    const hostiles =
      targetSet !== undefined
        ? allHostiles.filter((m) => targetSet.has(m.classId))
        : allHostiles
    if (hostiles.length === 0) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }

    hostiles.sort((a, b) => {
      const aSuic = ACT5_SUICIDE_MINION_CLASS_SET.has(a.classId) && chebyshevDist(pNow.x, pNow.y, a.x, a.y) <= 14 ? 0 : 1
      const bSuic = ACT5_SUICIDE_MINION_CLASS_SET.has(b.classId) && chebyshevDist(pNow.x, pNow.y, b.x, b.y) <= 14 ? 0 : 1
      if (aSuic !== bSuic) return aSuic - bSuic
      const aPrio = prioritySet !== undefined && prioritySet.has(a.classId) ? 0 : 1
      const bPrio = prioritySet !== undefined && prioritySet.has(b.classId) ? 0 : 1
      if (aPrio !== bPrio) return aPrio - bPrio
      // In L114 Frozen River, eliminate fragile nearby Succubi (`473`, ~280 HP, Blood Mana) within
      // 16 subtiles before brawling 2096-HP Frozenstein (`449`) so they cannot stack Blood Mana +
      // red-star volleys during the boss kite; among `449`s, focus-fire lowest HP so wounded Yetis
      // die instead of rotating behind siblings and regenerating.
      if (levelId === 114) {
        const aSuc = a.classId === 473 && chebyshevDist(pNow.x, pNow.y, a.x, a.y) <= 16 ? 0 : 1
        const bSuc = b.classId === 473 && chebyshevDist(pNow.x, pNow.y, b.x, b.y) <= 16 ? 0 : 1
        if (aSuc !== bSuc) return aSuc - bSuc
        if (
          a.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN &&
          b.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN &&
          chebyshevDist(pNow.x, pNow.y, a.x, a.y) <= 16 &&
          chebyshevDist(pNow.x, pNow.y, b.x, b.y) <= 16 &&
          a.hp !== b.hp
        ) {
          return a.hp - b.hp
        }
      }
      return distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId
    })

    const mobileHostiles = allHostiles.filter(
      (m) => !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId),
    )
    let nearestMobileDist = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < mobileHostiles.length; i++) {
      const d = chebyshevDist(pNow.x, pNow.y, mobileHostiles[i]!.x, mobileHostiles[i]!.y)
      if (d < nearestMobileDist) nearestMobileDist = d
    }

    const target =
      hostiles.find((m) =>
        hasClearLine(grid, pNow.x, pNow.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
      ) ?? hostiles[0]!
    const targetDist = chebyshevDist(pNow.x, pNow.y, target.x, target.y)
    const targetHasLos = hasClearLine(
      grid,
      pNow.x,
      pNow.y,
      target.x,
      target.y,
      MISSILE_LOS_COLLIDE_MASK_113C,
    )
    const isDestructibleTarget = ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(target.classId)

    const frameAtIterStart = driver.frame
    const ensureFrameProgress = (): boolean => {
      if (driver.frame > frameAtIterStart) return true
      return safeStepFrames(driver, 1, opts.stopWhen, reserve) > 0
    }

    // 1. Kite away if a mobile hostile closes inside melee danger (`<= 7` in tight Hell arenas
    //    `L125/L126/L127`, `<= 9` when Frozenstein `449` [Mana Burn + Cold Enchanted] is present,
    //    `<= 6` in Ice Caves `L113..L116`, `<= 5` in wide Act 5 outdoors), if Blood Mana has pushed
    //    HP low (`< 115`), or if we are out of mana. Enforce a short kite cooldown on A5G2 levels
    //    so fast packs never lock the bot in an infinite retreat loop without casting Fire Ball (`47`).
    const isHellArena = levelId === 125 || levelId === 126 || levelId === 127
    const isIceCave = levelId === 113 || levelId === 114 || levelId === 115 || levelId === 116
    const isA5G2Combat = isIceCave || levelId === 117 || levelId === 127
    const hasFrozensteinNear =
      levelId === 114 &&
      mobileHostiles.some((m) => m.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN)
    const meleeDangerDist = hasFrozensteinNear ? 9 : isHellArena ? 7 : isIceCave ? 6 : 5
    const needKiteForMana =
      hasFrozensteinNear && hasFireBall
        ? pNow.mana < 14
        : isIceCave
          ? pNow.mana < 4
          : pNow.mana < 14
    const kiteCooldownFrames = hasFrozensteinNear ? 12 : 24
    // Break infinite zero-cast kite stalls against Frozenstein (`449`): if `nearestMobileDist <= 7`
    // has prevented casting for >= 45 frames while we have mana and clear LOS, fire once!
    const justKitedWithoutCast =
      hasFrozensteinNear &&
      driver.frame - lastCastFrame >= 45 &&
      !needKiteForMana &&
      targetHasLos &&
      targetDist <= 18
    const kiteCooldownReady =
      !justKitedWithoutCast &&
      (!isA5G2Combat ||
        nearestMobileDist <= (hasFrozensteinNear ? 7 : 3) ||
        driver.frame - lastKiteFrame >= kiteCooldownFrames)
    if (
      ((nearestMobileDist <= meleeDangerDist && mobileHostiles.length > 0 && kiteCooldownReady) ||
        needKiteForMana)
    ) {
      // On A5G2 levels, only displace away from hostiles when one is actually threatening
      // (`<= meleeDangerDist + 2`); when regenerating mana with hostiles safely at range (`> 10`),
      // wait in place instead of sprinting blindly across the level into uncleared rooms!
      // Preserve exact A5G1 behavior on non-A5G2 levels so merged A5G1 cells regenerate identically.
      const shouldMoveToKite =
        mobileHostiles.length > 0 &&
        (!isA5G2Combat || !needKiteForMana || nearestMobileDist <= meleeDangerDist + 2)
      const kiteAnchor = hasFrozensteinNear ? undefined : opts.anchor ?? { x: target.x, y: target.y }
      const resolvedRetreat =
        typeof opts.retreatToward === 'function' ? opts.retreatToward() : opts.retreatToward
      const kitePt = shouldMoveToKite
        ? findSafeKiteTile(driver, levelId, mobileHostiles, kiteAnchor, resolvedRetreat)
        : null
      if (kitePt !== null && driver.frame + 4 < endFrame) {
        const fBeforeKite = driver.frame
        driver.walkTo(kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(hasFrozensteinNear ? 20 : 16, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([levelId]),
          stopWhen: () => {
            if (opts.stopWhen !== undefined && opts.stopWhen()) return true
            const pk = driver.observePlayer()
            return pk.hp <= 0 || pk.animMode === 0 || pk.animMode === 17
          },
        })
        const pAfterKite = driver.observePlayer()
        if (driver.frame > fBeforeKite && chebyshevDist(pAfterKite.x, pAfterKite.y, pNow.x, pNow.y) >= 2) {
          lastKiteFrame = driver.frame
          continue
        }
      }
      if (needKiteForMana) {
        if (safeStepFrames(driver, 10, opts.stopWhen, reserve) <= 0) break
        continue
      }
    }

    // 2. Reposition if target has no LOS or is outside spell range.
    if ((!targetHasLos || targetDist > 18) && driver.frame + 4 < endFrame) {
      const losTile =
        !targetHasLos && isDestructibleTarget
          ? findReachableLosTile(driver, levelId, { x: target.x, y: target.y }, 3, 11)
          : null
      const walkGoal = losTile ?? { x: target.x, y: target.y }
      const fBeforeWalk = driver.frame
      driver.walkTo(walkGoal.x, walkGoal.y, {
        arrivalRadius: losTile !== null ? 1 : isDestructibleTarget ? 5 : 10,
        maxFrames: Math.min(50, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: new Set<number>([levelId]),
        stopWhen: () => {
          if (opts.stopWhen !== undefined && opts.stopWhen()) return true
          const pw = driver.observePlayer()
          if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
          const wGrid = readLoadedCollisionGrid(driver.adapter)
          const liveM = readActiveUnits(driver.adapter).monsters.filter(
            (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
          )
          if (
            liveM.some(
              (m) =>
                !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
                chebyshevDist(pw.x, pw.y, m.x, m.y) <= 8,
            )
          ) {
            return true
          }
          const curT = liveM.find((m) => m.unitId === target.unitId)
          return (
            curT !== undefined &&
            chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= 16 &&
            hasClearLine(wGrid, pw.x, pw.y, curT.x, curT.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > fBeforeWalk) {
        continue
      }
    }

    // 3. Pick optimal spell:
    //    - Under Blood Mana (`471`/`473` Succubi curse), never cast expensive 24-30 cost spells
    //      that drain HP; use cheap Fire Bolt (`36`, 2.5 cost) when HP < 185 (or kite/wait if HP < 95).
    //    - Barricades/doors: Fire Ball 47 (0% fire res).
    //    - Ice Cave 75% cold-resist mobs (`446/447/449/501/502/503`): open with 1 Frozen Orb 64
    //      every ~60 frames to chill packs to 50% speed, then chain lv10 Fire Ball 47 (0% fire res)
    //      so Yetis/Frozen Horrors/Blood Lords melt before closing into melee!
    //    - Other demons & bosses: Frozen Orb 64 + Fire Ball 47 / Chain Lightning 53.
    const isColdResTarget = ACT5_COLD_RESIST_CLASS_SET.has(target.classId)
    const isColdImmuneTarget = target.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN
    const hasSuccubusNear = allHostiles.some((m) => m.classId === 471 || m.classId === 473)
    const orbReady =
      !(isA5G2Combat && isColdImmuneTarget) && hasOrb && driver.frame - lastOrbFrame >= 27 && pNow.mana >= 30
    const chillOrbReady = !isColdImmuneTarget && hasOrb && driver.frame - lastOrbFrame >= 60 && pNow.mana >= 35
    let chosenSkill: number | undefined
    if (isA5G2Combat && (isBloodManaActive || (hasSuccubusNear && pNow.hp < 195))) {
      // Under Blood Mana (or below 195 HP on Succubus levels `L113`/`L114`), never cast 30-cost
      // Frozen Orb or 25-cost Chain Lightning; fire lv10 Fire Ball (`47`, 14 cost, 100+ splash dmg)
      // to eliminate Succubi & packs fast without self-draining.
      if (hasFireBall && (isBloodManaActive ? pNow.hp >= 28 : pNow.mana >= 14)) {
        chosenSkill = 47
      } else if (hasFireBolt && (isBloodManaActive ? pNow.hp >= 8 : pNow.mana >= 4)) {
        chosenSkill = 36
      }
    } else if (isDestructibleTarget) {
      if (hasFireBall && pNow.mana >= 14) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 24) {
        chosenSkill = 53
      } else if (orbReady) {
        chosenSkill = 64
      } else if (hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (isA5G2Combat && isColdImmuneTarget) {
      if (hasFireBall && pNow.mana >= 14) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 24) {
        chosenSkill = 53
      } else if (!hasFireBall && hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (isA5G2Combat && isColdResTarget && opts.primarySkillId !== 53) {
      if (chillOrbReady && mobileHostiles.length >= 2) {
        chosenSkill = 64
      } else if (hasFireBall && pNow.mana >= 14) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 24) {
        chosenSkill = 53
      } else if (orbReady) {
        chosenSkill = 64
      } else if (hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (isA5G2Combat && opts.primarySkillId === 47 && hasFireBall && pNow.mana >= 14) {
      chosenSkill = 47
    } else if (opts.primarySkillId === 53 && hasChainLit && pNow.mana >= 26 && driver.frame - lastOrbFrame < 27) {
      chosenSkill = 53
    } else if (orbReady) {
      chosenSkill = 64
    } else if (hasFireBall && pNow.mana >= 14) {
      chosenSkill = 47
    } else if (hasChainLit && pNow.mana >= 24) {
      chosenSkill = 53
    } else if (hasFireBolt && pNow.mana >= 4) {
      chosenSkill = 36
    }

    if (chosenSkill === undefined) {
      if (safeStepFrames(driver, 8, opts.stopWhen, reserve) <= 0) break
      continue
    }

    if (driver.frame - lastCastFrame < 12) {
      if (!ensureFrameProgress()) break
      continue
    }

    if (pNow.rightSkillId !== chosenSkill) {
      safeSelectSkill(driver, 'right', chosenSkill)
    }
    if (driver.frame >= endFrame) break

    lastCastFrame = driver.frame
    bm.lastCastFrame = driver.frame
    bm.lastCastHp = pNow.hp
    bm.lastCastMana = pNow.mana
    bm.lastCastCostly = chosenSkill === 47 || chosenSkill === 53 || chosenSkill === 64
    if (chosenSkill === 64) lastOrbFrame = driver.frame
    driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
    safeStepFrames(
      driver,
      2,
      () =>
        (opts.stopWhen !== undefined && opts.stopWhen()) ||
        driver.observePlayer().hp <= 0,
      reserve,
    )
    // Immediate post-cast Blood Mana check so even a single cast before exiting `kiteAndEngageAct5`
    // latches `bloodManaUntilFrame` for the next call.
    if (bm.lastCastCostly && driver.frame > bm.lastCastFrame) {
      const pPost = driver.observePlayer()
      if (hasSuccubusInLevel && pPost.mana >= bm.lastCastMana && pPost.hp <= bm.lastCastHp - 10) {
        bm.bloodManaUntilFrame = Math.max(bm.bloodManaUntilFrame, driver.frame + 220)
        bm.lastCastCostly = false
      } else if (pPost.mana <= bm.lastCastMana - 5) {
        bm.bloodManaUntilFrame = -1
        bm.lastCastCostly = false
      }
    }
    safeStepFrames(
      driver,
      11,
      () =>
        (opts.stopWhen !== undefined && opts.stopWhen()) ||
        driver.observePlayer().hp <= 0 ||
        driver.observePlayer().animMode !== 10,
      reserve,
    )
    // Post-cast kite step ONLY in outdoor levels when mobile hostiles crowd within 7 subtiles;
    // in tight Hell arenas (`L125`/`L126`/`L127`) and Ice Caves (`L113..L116`), stay put and chain
    // Fire Ball while Frozen Orb chills.
    if (
      !isHellArena &&
      !isIceCave &&
      nearestMobileDist <= 7 &&
      mobileHostiles.length > 0 &&
      driver.frame + 6 < endFrame &&
      (opts.stopWhen === undefined || !opts.stopWhen())
    ) {
      const postKite = findSafeKiteTile(
        driver,
        levelId,
        mobileHostiles,
        opts.anchor ?? { x: target.x, y: target.y },
      )
      if (postKite !== null) {
        driver.walkTo(postKite.x, postKite.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(10, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([levelId]),
          stopWhen: () =>
            (opts.stopWhen !== undefined && opts.stopWhen()) ||
            driver.observePlayer().hp <= 0,
        })
      }
    }
    if (!ensureFrameProgress()) break
  }

  return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
}

/**
 * Find the closest reachable living Act 5 barricade door (`432`/`433`) or wall (`524`/`525`)
 * sitting between the player and `target` on `L110`/`L111`/`L112`, walk to an open-LOS firing
 * spot in front of it, and breach it with Fire Ball (`47`).
 */
function tryBreachAct5BarricadeToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  endFrame: number,
  stopWhen?: () => boolean,
  primarySkillId?: number,
): boolean {
  if (levelId !== 110 && levelId !== 111 && levelId !== 112 && levelId !== 117) return false
  if (driver.frame + 12 >= endFrame) return false

  const plr = driver.observePlayer()
  const dPlrToTarget = Math.hypot(plr.x - target.x, plr.y - target.y)
  const barricades = readActiveUnits(driver.adapter).monsters.filter((m) => {
    if (m.levelId !== levelId || m.isDead || !m.isHostile || !m.isKillable) return false
    if (!ACT5_BARRICADE_DOOR_CLASS_SET.has(m.classId)) return false
    const dPlr = Math.hypot(m.x - plr.x, m.y - plr.y)
    if (dPlr > 85) return false
    // Must lie generally toward `target` (closer to target than player, or right next to player).
    const dToTgt = Math.hypot(m.x - target.x, m.y - target.y)
    return dToTgt < dPlrToTarget + 20 || dPlr <= 24
  })
  if (barricades.length === 0) return false

  // Prefer barricade doors (`432`/`433`) over solid walls (`524`/`525`), then closest to player + target.
  barricades.sort((a, b) => {
    const aDoor = a.classId === 432 || a.classId === 433 ? 0 : 1
    const bDoor = b.classId === 432 || b.classId === 433 ? 0 : 1
    if (aDoor !== bDoor) return aDoor - bDoor
    const aScore = Math.hypot(a.x - plr.x, a.y - plr.y) + Math.hypot(a.x - target.x, a.y - target.y)
    const bScore = Math.hypot(b.x - plr.x, b.y - plr.y) + Math.hypot(b.x - target.x, b.y - target.y)
    return aScore - bScore || a.unitId - b.unitId
  })

  // Find the first candidate that already has a reachable open-LOS firing position on our side of the wall.
  let chosen: ObservedMonster | undefined
  let firingSpot: ObservedPoint | null = null
  const maxCheck = Math.min(barricades.length, 6)
  for (let i = 0; i < maxCheck; i++) {
    const cand = barricades[i]!
    const spot = findReachableLosTile(driver, levelId, { x: cand.x, y: cand.y }, 3, 14)
    if (spot !== null) {
      chosen = cand
      firingSpot = spot
      break
    }
  }
  if (chosen === undefined || firingSpot === null) return false

  const doorId = chosen.unitId
  const doorClass = chosen.classId
  const doorPos = { x: chosen.x, y: chosen.y }

  // Walk cleanly to `firingSpot` (stopping if mobile threats intercept us).
  if (chebyshevDist(plr.x, plr.y, firingSpot.x, firingSpot.y) > 2 && driver.frame + 8 < endFrame) {
    driver.walkTo(firingSpot.x, firingSpot.y, {
      arrivalRadius: 2,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      allowedLevelIds: new Set<number>([levelId]),
      stopWhen: () => {
        if (stopWhen !== undefined && stopWhen()) return true
        const pw = driver.observePlayer()
        if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
        const wGrid = readLoadedCollisionGrid(driver.adapter)
        const mobileThreat = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === levelId &&
            m.isHostile &&
            m.isKillable &&
            !m.isDead &&
            !m.isNpc &&
            !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
            chebyshevDist(pw.x, pw.y, m.x, m.y) <= 9,
        )
        if (mobileThreat) return true
        return (
          chebyshevDist(pw.x, pw.y, doorPos.x, doorPos.y) <= 14 &&
          hasClearLine(wGrid, pw.x, pw.y, doorPos.x, doorPos.y, MISSILE_LOS_COLLIDE_MASK_113C)
        )
      },
    })
  }

  // Clear any immediate mobile threats so we can safely blast the doorway open.
  const pBeforeBlast = driver.observePlayer()
  const closeMobile = readActiveUnits(driver.adapter).monsters.some(
    (m) =>
      m.levelId === levelId &&
      m.isHostile &&
      m.isKillable &&
      !m.isDead &&
      !m.isNpc &&
      !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
      chebyshevDist(pBeforeBlast.x, pBeforeBlast.y, m.x, m.y) <= 12,
  )
  if (closeMobile && driver.frame + 10 < endFrame) {
    kiteAndEngageAct5(driver, levelId, {
      searchRadius: 15,
      primarySkillId,
      anchor: doorPos,
      maxFrames: Math.min(80, Math.max(0, endFrame - driver.frame)),
      stopWhen,
      reserveFrames: 0,
    })
  }

  // Blast the barricade door open with Fire Ball (`47`, 0% fire resist).
  if (driver.frame + 6 < endFrame) {
    kiteAndEngageAct5(driver, levelId, {
      searchRadius: 20,
      targetClassIds: [doorClass],
      priorityClassIds: [doorClass],
      primarySkillId: 47,
      anchor: doorPos,
      maxFrames: Math.min(110, Math.max(0, endFrame - driver.frame)),
      stopWhen: () => {
        if (stopWhen !== undefined && stopWhen()) return true
        return !readActiveUnits(driver.adapter).monsters.some((m) => m.unitId === doorId && !m.isDead)
      },
      reserveFrames: 0,
    })
  }

  const breached = !readActiveUnits(driver.adapter).monsters.some(
    (m) => m.unitId === doorId && !m.isDead,
  )
  // Step briefly into the opened doorway gap so subsequent BFS starts past the wall.
  if (breached && driver.frame + 8 < endFrame) {
    const pDone = driver.observePlayer()
    const stepX = doorPos.x + Math.sign(target.x - pDone.x) * 4
    const stepY = doorPos.y + Math.sign(target.y - pDone.y) * 4
    driver.walkTo(stepX, stepY, {
      arrivalRadius: 3,
      maxFrames: Math.min(35, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      allowedLevelIds: new Set<number>([levelId]),
      stopWhen,
    })
  }
  return breached
}

/**
 * Deterministic same-level frontier navigator over the loaded walkable collision grid.
 * Automatically clears blocking Act 5 barricade doors (`432, 433`) / walls (`524, 525`) and
 * nearby hostiles while streaming rooms toward `target`.
 */
function navigateSameLevelFrontier(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly allowRoom?: ((r: ObservedRoom2) => boolean) | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadiusOverride?: number | undefined
    readonly primarySkillId?: number | undefined
    readonly bucketSize?: number | undefined
    readonly preferNearest?: boolean | undefined
    readonly isUnexploredRoom?: ((r: ObservedRoom2) => boolean) | undefined
    readonly kiteRetreatAnchor?: ObservedPoint | (() => ObservedPoint) | undefined
    /** When set, Teleport (`54`) along the planned path past hostiles closing within this radius. */
    readonly evadeThreatRadius?: number | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames, driver.frame + Math.max(0, opts.maxFrames | 0))
  const evadeRadius = opts.evadeThreatRadius
  let evadeRetryFrame = 0
  const wantsEvadeHop = (): boolean =>
    evadeRadius !== undefined &&
    driver.frame >= evadeRetryFrame &&
    driver.observePlayer().mana >= TELEPORT_MIN_MANA &&
    (hasMobileHostileWithin(driver, levelId, evadeRadius) ||
      (driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 60 &&
        hasMobileHostileWithin(driver, levelId, 25)))
  const visited = new Set<string>()
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const allowPt = (x: number, y: number): boolean => {
    const r = findRoomAt(rooms2, x, y)
    if (r === undefined) return false
    return opts.allowRoom === undefined || opts.allowRoom(r)
  }
  const bucketSz = opts.bucketSize !== undefined ? opts.bucketSize : 16
  const allowedLevels = new Set<number>([levelId])
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const

  let prevX = -1
  let prevY = -1
  let stalls = 0

  while (driver.frame < endFrame) {
    const iterStartFrame = driver.frame
    if (opts.stopWhen()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== levelId) return opts.stopWhen()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return false
    visited.add(bucketKey(plr.x, plr.y, bucketSz))

    const curTarget = typeof target === 'function' ? target() : target

    if (levelId !== 109) {
      maintainCombatVitals(driver, levelId, endFrame, opts.engageBlockingMonsters === false)
      if (opts.engageBlockingMonsters !== false && driver.frame < endFrame) {
        const losGrid = readLoadedCollisionGrid(driver.adapter)
        const engageRadius =
          opts.engageRadiusOverride !== undefined
            ? opts.engageRadiusOverride
            : levelId === 125 || levelId === 126 || levelId === 127
              ? 16
              : levelId === 113 || levelId === 114 || levelId === 115 || levelId === 116
                ? 15
                : 11
        const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === levelId &&
            m.isHostile &&
            m.isKillable &&
            !m.isDead &&
            !m.isNpc &&
            !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
            distSq(plr.x, plr.y, m.x, m.y) <= engageRadius * engageRadius &&
            (distSq(plr.x, plr.y, m.x, m.y) <= 6 * 6 ||
              hasClearLine(losGrid, plr.x, plr.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
        )
        if (nearbyHostile && plr.mana >= 20) {
          const hasBoss449 =
            levelId === 114 &&
            readActiveUnits(driver.adapter).monsters.some(
              (m) =>
                m.levelId === 114 &&
                m.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN &&
                !m.isDead &&
                distSq(plr.x, plr.y, m.x, m.y) <= (engageRadius + 6) * (engageRadius + 6),
            )
          const fightCap =
            hasBoss449
              ? 600
              : levelId === 125 || levelId === 126 || levelId === 127
                ? 240
                : levelId === 113 || levelId === 114 || levelId === 115 || levelId === 116
                  ? 220
                  : 120
          kiteAndEngageAct5(driver, levelId, {
            searchRadius: hasBoss449 ? 24 : engageRadius + 3,
            primarySkillId: opts.primarySkillId,
            anchor: { x: plr.x, y: plr.y },
            retreatToward: opts.kiteRetreatAnchor,
            maxFrames: Math.min(fightCap, Math.max(0, endFrame - driver.frame)),
            stopWhen: opts.stopWhen,
            reserveFrames: 0,
          })
          maintainCombatVitals(driver, levelId, endFrame)
          if (opts.stopWhen()) return true
          const pAfterFight = driver.observePlayer()
          if (pAfterFight.areaId !== levelId) return opts.stopWhen()
          if (pAfterFight.hp <= 0 || pAfterFight.animMode === 0 || pAfterFight.animMode === 17) {
            return false
          }
          // After finishing combat, continue from updated position without penalizing walk stalls.
          continue
        }
      }
    }

    const freshRooms2 =
      opts.isUnexploredRoom !== undefined ? readGeneratedLevelRooms(driver.adapter, levelId) : rooms2
    const grid = readLoadedCollisionGrid(driver.adapter)

    // Fast path: if `curTarget` is already directly reachable inside the loaded collision grid,
    // walk toward it directly rather than detouring to a frontier bucket.
    const directPath =
      opts.preferNearest !== true && allowPt(curTarget.x, curTarget.y)
        ? findPath(grid, { x: plr.x, y: plr.y }, { x: curTarget.x, y: curTarget.y }, {
            arrivalRadius: 5,
            maxNodes: 20000,
            allowedLevelIds: allowedLevels,
          })
        : null

    let goal: ObservedPoint | null = directPath !== null && directPath.reachedGoal ? curTarget : null

    if (goal === null) {
      const qx: number[] = [plr.x]
      const qy: number[] = [plr.y]
      const seen = new Set<number>([(plr.x & 0xffff) | ((plr.y & 0xffff) << 16)])
      let head = 0
      let bestFrontier: ObservedPoint | null = null
      let bestFrontierScore = Number.MAX_SAFE_INTEGER
      let bestUnvisited: ObservedPoint | null = null
      let bestUnvisitedScore = Number.MAX_SAFE_INTEGER

      while (head < qx.length && head < 32000) {
        const cx = qx[head]!
        const cy = qy[head]!
        head++
        let touchesUnloaded = false
        for (let d = 0; d < 4; d++) {
          const nx = cx + dirs[d]![0]
          const ny = cy + dirs[d]![1]
          const mask = grid.getMask(nx, ny)
          if (mask === null) {
            if (allowPt(nx, ny) && !visited.has(bucketKey(nx, ny, bucketSz))) {
              if (opts.isUnexploredRoom === undefined) {
                touchesUnloaded = true
              } else {
                const adjR = findRoomAt(freshRooms2, nx, ny)
                if (adjR !== undefined && opts.isUnexploredRoom(adjR)) {
                  touchesUnloaded = true
                }
              }
            }
            continue
          }
          if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
          if (grid.getLevelIdAt(nx, ny) !== levelId) continue
          if (!allowPt(nx, ny)) continue
          const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
          if (seen.has(k)) continue
          seen.add(k)
          qx.push(nx)
          qy.push(ny)
        }
        if (cx === plr.x && cy === plr.y) continue
        const bk = bucketKey(cx, cy, bucketSz)
        if (!visited.has(bk)) {
          const score =
            opts.preferNearest === true
              ? distSq(cx, cy, plr.x, plr.y)
              : distSq(cx, cy, curTarget.x, curTarget.y)
          if (touchesUnloaded) {
            if (
              score < bestFrontierScore ||
              (score === bestFrontierScore &&
                bestFrontier !== null &&
                (cy < bestFrontier.y || (cy === bestFrontier.y && cx < bestFrontier.x)))
            ) {
              bestFrontierScore = score
              bestFrontier = { x: cx, y: cy }
            }
          } else if (
            score < bestUnvisitedScore ||
            (score === bestUnvisitedScore &&
              bestUnvisited !== null &&
              (cy < bestUnvisited.y || (cy === bestUnvisited.y && cx < bestUnvisited.x)))
          ) {
            bestUnvisitedScore = score
            bestUnvisited = { x: cx, y: cy }
          }
        }
      }
      goal = bestFrontier ?? bestUnvisited
    }

    if (goal === null) {
      // On Act 5 ridge maps, a closed wooden barricade door (`432`/`433`) or wall (`524`/`525`)
      // can seal off the only corridor forward; blast it open and retry BFS!
      if (tryBreachAct5BarricadeToward(driver, levelId, curTarget, endFrame, opts.stopWhen, opts.primarySkillId)) {
        visited.clear()
        visited.add(bucketKey(driver.observePlayer().x, driver.observePlayer().y, bucketSz))
        continue
      }
      if (visited.size > 1) {
        visited.clear()
        visited.add(bucketKey(plr.x, plr.y, bucketSz))
        if (driver.stepFrames(1) <= 0) break
        continue
      }
      break
    }

    const walkStop =
      levelId !== 109 && opts.engageBlockingMonsters !== false
        ? () => {
            if (opts.stopWhen()) return true
            const pWalk = driver.observePlayer()
            if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
            const wGrid = readLoadedCollisionGrid(driver.adapter)
            const stopRad =
              opts.engageRadiusOverride !== undefined
                ? opts.engageRadiusOverride
                : levelId === 125 || levelId === 126 || levelId === 127
                  ? 14
                  : levelId === 113 || levelId === 114 || levelId === 115 || levelId === 116
                    ? 13
                    : 10
            return (
              pWalk.mana >= 20 &&
              readActiveUnits(driver.adapter).monsters.some(
                (m) =>
                  m.levelId === levelId &&
                  m.isHostile &&
                  m.isKillable &&
                  !m.isDead &&
                  !m.isNpc &&
                  !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
                  distSq(pWalk.x, pWalk.y, m.x, m.y) <= stopRad * stopRad &&
                  hasClearLine(wGrid, pWalk.x, pWalk.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
              )
            )
          }
        : evadeRadius !== undefined
          ? () => opts.stopWhen() || wantsEvadeHop()
          : opts.stopWhen

    if (wantsEvadeHop()) {
      // Hop along the planned walk path (cave corridors defeat straight-line landing picks). A
      // cast interrupted by hit recovery backs off to a short run burst before retrying.
      const hopPath = findPath(grid, { x: plr.x, y: plr.y }, goal, {
        arrivalRadius: 5,
        maxNodes: 20000,
        allowedLevelIds: allowedLevels,
      })
      let hopDest: ObservedPoint | null = null
      if (hopPath.reachedGoal) {
        const hostiles = readActiveUnits(driver.adapter).monsters.filter(
          (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
        )
        for (let i = hopPath.path.length - 1; i >= 0 && hopDest === null; i--) {
          const pt = hopPath.path[i]!
          const d = chebyshevDist(plr.x, plr.y, pt.x, pt.y)
          if (d > 20) continue
          if (d < 8) break
          if (!hostiles.some((m) => chebyshevDist(pt.x, pt.y, m.x, m.y) <= 3)) hopDest = pt
        }
      }
      if (hopDest !== null && castTeleportTo(driver, levelId, hopDest, endFrame)) {
        const pHop = driver.observePlayer()
        visited.add(bucketKey(pHop.x, pHop.y, bucketSz))
        prevX = pHop.x
        prevY = pHop.y
        stalls = 0
        continue
      }
      evadeRetryFrame = driver.frame + 14
    }

    const frameBeforeWalk = driver.frame
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 5,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      primarySkillId: opts.primarySkillId,
      allowedLevelIds: allowedLevels,
      stopWhen: walkStop,
    })

    const pNow = driver.observePlayer()
    visited.add(bucketKey(pNow.x, pNow.y, bucketSz))
    if (chebyshevDist(pNow.x, pNow.y, goal.x, goal.y) <= 5) {
      visited.add(bucketKey(goal.x, goal.y, bucketSz))
    }
    if (pNow.x === prevX && pNow.y === prevY) {
      stalls++
      if (
        stalls >= 2 &&
        tryBreachAct5BarricadeToward(driver, levelId, curTarget, endFrame, opts.stopWhen, opts.primarySkillId)
      ) {
        stalls = 0
        continue
      }
      if (driver.frame > frameBeforeWalk + 2) {
        visited.add(bucketKey(goal.x, goal.y, bucketSz))
        if (stalls >= 8) break
      } else if (stalls >= 10) {
        visited.add(bucketKey(goal.x, goal.y, bucketSz))
        break
      }
    } else {
      stalls = 0
      prevX = pNow.x
      prevY = pNow.y
    }
    if (driver.frame === iterStartFrame) {
      if (driver.stepFrames(1) <= 0) break
    }
  }

  return opts.stopWhen()
}

/** Walk cleanly inside `L109` Harrogath to a fixed landmark (Larzuk, Qual-Kehk, WP, Town Gate). */
function walkToHarrogathLandmark(
  driver: BotDriver,
  landmark: ObservedPoint,
  opts: {
    readonly stopWhen?: (() => boolean) | undefined
    readonly maxFrames?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly arrivalRadius?: number | undefined
  } = {},
): boolean {
  if (driver.currentAreaId !== 109) return false
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 320
  const arrRad = opts.arrivalRadius !== undefined ? opts.arrivalRadius : 6
  const reached = (): boolean => {
    if (opts.stopWhen !== undefined && opts.stopWhen()) return true
    const p = driver.observePlayer()
    return p.areaId === 109 && chebyshevDist(p.x, p.y, landmark.x, landmark.y) <= arrRad
  }
  if (reached()) return true
  return navigateSameLevelFrontier(driver, 109, landmark, {
    stopWhen: reached,
    maxFrames: capBudget(driver, maxFrames, reserve),
    engageBlockingMonsters: false,
  })
}

/**
 * Open Harrogath's western town gate (`Obj 449`, `OperateFn=61`) and walk into `L110` Bloody
 * Foothills.
 */
function openHarrogathGateAndExitToL110(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 600
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  if (driver.currentAreaId !== 109) return driver.currentAreaId === 110

  walkToHarrogathLandmark(driver, L109_LANDMARKS.TOWN_GATE, {
    maxFrames: Math.max(0, Math.min(340, endFrame - driver.frame)),
    reserveFrames: reserve,
    arrivalRadius: 5,
    stopWhen: () => {
      const gate = readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === 109 && o.classId === ACT5_QUEST_OBJECT_IDS.HARROGATH_TOWN_GATE,
      )
      if (gate === undefined) return false
      const p = driver.observePlayer()
      return chebyshevDist(p.x, p.y, gate.x, gate.y) <= 6
    },
  })

  const gate = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 109 && o.classId === ACT5_QUEST_OBJECT_IDS.HARROGATH_TOWN_GATE,
  )
  if (gate !== undefined && gate.animMode === 0 && driver.frame + 6 < endFrame) {
    driver.walkTo(gate.x + 3, gate.y, {
      arrivalRadius: 3,
      maxFrames: Math.min(60, Math.max(0, endFrame - driver.frame)),
      allowedLevelIds: new Set<number>([109]),
    })
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, gate.unitId))
    safeStepFrames(
      driver,
      14,
      () => {
        const gNow = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === gate.unitId)
        return gNow !== undefined && gNow.animMode !== 0
      },
      reserve,
    )
  }

  const crossed = driver.navigateToAdjacentOutdoorLevel(110, {
    maxFrames: Math.max(0, Math.min(240, endFrame - driver.frame)),
    penetrateSubtiles: 18,
    engageBlockingMonsters: true,
    primarySkillId: opts.primarySkillId,
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  return crossed && driver.observePlayer().areaId === 110
}

/** Find the center of a preset cluster (`LvlPrest` Def IDs) in `levelId`. */
function findPresetClusterCenter(
  driver: BotDriver,
  levelId: number,
  presetDefs: readonly number[],
): ObservedPoint | null {
  const defSet = new Set<number>(presetDefs)
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId).filter(
    (r) => r.levelPresetId !== null && defSet.has(r.levelPresetId),
  )
  if (rooms.length === 0) return null
  let sx = 0
  let sy = 0
  for (let i = 0; i < rooms.length; i++) {
    sx += rooms[i]!.subX + (rooms[i]!.subW >> 1)
    sy += rooms[i]!.subY + (rooms[i]!.subH >> 1)
  }
  return { x: Math.round(sx / rooms.length), y: Math.round(sy / rooms.length) }
}

/**
 * Group connected `LvlPrest 931..938` rooms in `L111` Frigid Highlands into the 3 distinct A5Q2
 * prison pen compound centers, ordered south-to-north (`y` descending, closest to `L111` WP first).
 */
function findL111PrisonPenCenters(driver: BotDriver): readonly ObservedPoint[] {
  const prisonRooms = readGeneratedLevelRooms(driver.adapter, 111).filter(
    (r) =>
      r.levelPresetId !== null &&
      r.levelPresetId >= ACT5_LVL_PREST_IDS.BARRICADE_PRISON_MIN &&
      r.levelPresetId <= ACT5_LVL_PREST_IDS.BARRICADE_PRISON_MAX,
  )
  if (prisonRooms.length === 0) return []

  // Connected-component clustering over adjacent 40x40 Room2s (each 16x16 SharpTooth DS1 = 2x2 Room2s).
  const visited = new Uint8Array(prisonRooms.length)
  const centers: ObservedPoint[] = []

  for (let i = 0; i < prisonRooms.length; i++) {
    if (visited[i] !== 0) continue
    visited[i] = 1
    const comp: ObservedRoom2[] = [prisonRooms[i]!]
    let head = 0
    while (head < comp.length) {
      const a = comp[head++]!
      for (let j = 0; j < prisonRooms.length; j++) {
        if (visited[j] !== 0) continue
        const b = prisonRooms[j]!
        if (Math.abs(a.subX - b.subX) <= 45 && Math.abs(a.subY - b.subY) <= 45) {
          visited[j] = 1
          comp.push(b)
        }
      }
    }
    let sx = 0
    let sy = 0
    for (let k = 0; k < comp.length; k++) {
      sx += comp[k]!.subX + (comp[k]!.subW >> 1)
      sy += comp[k]!.subY + (comp[k]!.subH >> 1)
    }
    centers.push({ x: Math.round(sx / comp.length), y: Math.round(sy / comp.length) })
  }

  // Deterministic order: closest to `L111` WP (highest Y = southernmost) first, then X descending.
  centers.sort((a, b) => b.y - a.y || b.x - a.x)
  return centers
}

/**
 * Navigate inside `L111` or `L112` to the Act 5 Hell Red Portal (`LvlPrest 955/956`, `Obj 60`)
 * and enter `L125` Abaddon or `L126` Pit of Acheron (or return from `L125`/`L126` via `Obj 60`).
 */
function traverseAct5RedPortal(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): boolean {
  const curLvl = driver.currentAreaId
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 1200
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  const findTargetPortal = (): ObservedObject | undefined => {
    const objs = readActiveUnits(driver.adapter).objects
    return (
      objs.find(
        (o) =>
          o.levelId === curLvl &&
          o.classId === ACT5_QUEST_OBJECT_IDS.RED_PORTAL &&
          o.portalDestLevelId === destAreaId,
      ) ??
      objs.find(
        (o) => o.levelId === curLvl && o.classId === ACT5_QUEST_OBJECT_IDS.RED_PORTAL,
      )
    )
  }

  // Locate the red portal preset room (on L111/L112/L117 it's LvlPrest 955/956; on L125/L126/L127
  // Obj 60 is right at the entrance room where the player spawned).
  if (findTargetPortal() === undefined && (curLvl === 111 || curLvl === 112 || curLvl === 117)) {
    const portalCenter = findPresetClusterCenter(driver, curLvl, [
      ACT5_LVL_PREST_IDS.BARRICADE_HELL_PORTAL_N,
      ACT5_LVL_PREST_IDS.BARRICADE_HELL_PORTAL_W,
    ])
    if (portalCenter !== null && driver.frame < endFrame) {
      navigateSameLevelFrontier(driver, curLvl, portalCenter, {
        stopWhen: () => {
          const pObj = findTargetPortal()
          if (pObj === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, pObj.x, pObj.y) <= 14
        },
        maxFrames: Math.max(0, endFrame - driver.frame - 120),
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    }
  }

  const portal = findTargetPortal()
  if (portal === undefined || driver.frame >= endFrame) return false

  // Walk close to portal and clear any adjacent threats so portal click isn't blocked.
  navigateSameLevelFrontier(driver, curLvl, { x: portal.x, y: portal.y }, {
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, portal.x, portal.y) <= 5,
    maxFrames: Math.min(220, Math.max(0, endFrame - driver.frame - 40)),
    engageBlockingMonsters: true,
    primarySkillId: opts.primarySkillId,
  })

  const entered = useRedOrSpecialPortal(driver, ACT5_QUEST_OBJECT_IDS.RED_PORTAL, destAreaId, {
    maxFrames: Math.max(0, endFrame - driver.frame),
    interactAttempts: 4,
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  return entered.ok && driver.currentAreaId === destAreaId
}

/**
 * Locate and traverse an Act 5 warp tile (`unitType=5`) from the current area to `destAreaId`
 * (e.g., `L113 <-> L114`, `L113 <-> L115`, `L115 <-> L116`, `L115 <-> L117`). Streams rooms
 * cleanly via `navigateSameLevelFrontier` toward the destination warp's `Room2` preset before
 * calling `driver.enterWarp`.
 */
function traverseAct5Warp(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
    readonly engageRadius?: number | undefined
    readonly rush?: boolean | undefined
  } = {},
): boolean {
  const rush = opts.rush === true
  const curLvl = driver.currentAreaId
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 1000
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  const findWarp = () =>
    readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === curLvl && w.destLevelId === destAreaId,
    )

  if (findWarp() === undefined && driver.frame < endFrame) {
    const rooms2 = readGeneratedLevelRooms(driver.adapter, curLvl)
    const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === destAreaId))
    let targetPt: ObservedPoint | null = null
    if (warpRoom !== undefined) {
      const warpEntry = warpRoom.warps.find((w) => w.destLevelId === destAreaId)
      const warpPreset =
        warpEntry !== undefined
          ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
          : warpRoom.presets.find((p) => p.unitType === 5)
      targetPt =
        warpPreset !== undefined
          ? { x: warpPreset.x, y: warpPreset.y }
          : { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }
    } else if (
      (curLvl === 113 && destAreaId === 114) ||
      (curLvl === 115 && destAreaId === 116)
    ) {
      targetPt = findPresetClusterCenter(driver, curLvl, [
        ACT5_LVL_PREST_IDS.ICE_DOWN_MIN,
        ACT5_LVL_PREST_IDS.ICE_DOWN_MIN + 1,
        ACT5_LVL_PREST_IDS.ICE_DOWN_MIN + 2,
        ACT5_LVL_PREST_IDS.ICE_DOWN_MAX,
      ])
    } else if (
      (curLvl === 114 && destAreaId === 113) ||
      (curLvl === 116 && destAreaId === 115) ||
      (curLvl === 115 && destAreaId === 113)
    ) {
      targetPt = findPresetClusterCenter(driver, curLvl, [
        ACT5_LVL_PREST_IDS.ICE_PREV_MIN,
        ACT5_LVL_PREST_IDS.ICE_PREV_MIN + 1,
        ACT5_LVL_PREST_IDS.ICE_PREV_MIN + 2,
        ACT5_LVL_PREST_IDS.ICE_PREV_MAX,
      ])
    } else if (
      (curLvl === 113 && destAreaId === 115) ||
      (curLvl === 115 && destAreaId === 117)
    ) {
      targetPt = findPresetClusterCenter(driver, curLvl, [
        ACT5_LVL_PREST_IDS.ICE_NEXT_MIN,
        ACT5_LVL_PREST_IDS.ICE_NEXT_MIN + 1,
        ACT5_LVL_PREST_IDS.ICE_NEXT_MIN + 2,
        ACT5_LVL_PREST_IDS.ICE_NEXT_MAX,
      ])
    } else if (curLvl === 117 && destAreaId === 115) {
      targetPt = findPresetClusterCenter(driver, curLvl, [
        ACT5_LVL_PREST_IDS.BARRICADE_FROM_CAVE_SNOW_N,
        ACT5_LVL_PREST_IDS.BARRICADE_FROM_CAVE_SNOW_W,
      ])
    }

    if (targetPt !== null && rush) {
      blinkOrRunToward(driver, curLvl, targetPt, {
        stopWhen: () => {
          const w = findWarp()
          if (w === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, w.x, w.y) <= 12
        },
        maxFrames: Math.max(0, endFrame - driver.frame - 100),
      })
    } else if (targetPt !== null) {
      navigateSameLevelFrontier(driver, curLvl, targetPt, {
        stopWhen: () => {
          const w = findWarp()
          if (w === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, w.x, w.y) <= 12
        },
        maxFrames: Math.max(0, endFrame - driver.frame - 100),
        engageBlockingMonsters: true,
        engageRadiusOverride: opts.engageRadius !== undefined ? opts.engageRadius : 8,
        primarySkillId: opts.primarySkillId,
      })
    }
  }

  const loadedWarp = findWarp()
  if (loadedWarp !== undefined && driver.frame + 20 < endFrame) {
    const p = driver.observePlayer()
    if (rush && chebyshevDist(p.x, p.y, loadedWarp.x, loadedWarp.y) > 8) {
      blinkOrRunToward(driver, curLvl, { x: loadedWarp.x, y: loadedWarp.y }, {
        stopWhen: () =>
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, loadedWarp.x, loadedWarp.y) <= 8,
        maxFrames: Math.min(240, Math.max(0, endFrame - driver.frame - 60)),
      })
    } else if (chebyshevDist(p.x, p.y, loadedWarp.x, loadedWarp.y) > 8) {
      navigateSameLevelFrontier(driver, curLvl, { x: loadedWarp.x, y: loadedWarp.y }, {
        stopWhen: () =>
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, loadedWarp.x, loadedWarp.y) <= 8,
        maxFrames: Math.min(240, Math.max(0, endFrame - driver.frame - 60)),
        engageBlockingMonsters: true,
        engageRadiusOverride: 8,
        primarySkillId: opts.primarySkillId,
      })
    }
    // Clear any hostile boss pack guarding the warp tile (e.g., preset `t1:803` beside Warp 75
    // in `L113`/`L115`) BEFORE entering `driver.enterWarp` so the player isn't ambushed on the
    // final non-combat walk onto the stairs.
    const pNear = driver.observePlayer()
    const warpGuard = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === curLvl &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        distSq(loadedWarp.x, loadedWarp.y, m.x, m.y) <= 18 * 18 &&
        distSq(pNear.x, pNear.y, m.x, m.y) <= 22 * 22,
    )
    if (warpGuard && !rush && driver.frame + 30 < endFrame) {
      kiteAndEngageAct5(driver, curLvl, {
        searchRadius: 22,
        primarySkillId: opts.primarySkillId,
        anchor: { x: loadedWarp.x, y: loadedWarp.y },
        maxFrames: Math.min(260, Math.max(0, endFrame - driver.frame - 30)),
        reserveFrames: 0,
      })
      maintainCombatVitals(driver, curLvl, endFrame)
    }
  }

  const moved = driver.enterWarp(
    { destLevelId: destAreaId },
    { maxFrames: Math.max(0, endFrame - driver.frame) },
  )
  recordVisitedLevel(visited, driver.currentAreaId)
  return moved && driver.currentAreaId === destAreaId
}

/**
 * Walk cleanly (fighting through any blocking hostiles if outside town) to the current Act 5
 * level's waypoint object (`Obj 429` / `496` / `511`) and jump to `destAreaId`.
 */
function walkToAct5WaypointAndUse(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
    readonly rush?: boolean | undefined
  } = {},
): boolean {
  const rush = opts.rush === true
  const curLvl = driver.currentAreaId
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 600
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  if (curLvl === 109) {
    walkToHarrogathLandmark(driver, L109_LANDMARKS.WAYPOINT, {
      maxFrames: Math.min(240, Math.max(0, endFrame - driver.frame)),
      reserveFrames: reserve,
    })
  } else {
    const findLoadedWp = (): ObservedObject | undefined =>
      readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === curLvl)
    if (findLoadedWp() === undefined && driver.frame < endFrame) {
      const rooms2 = readGeneratedLevelRooms(driver.adapter, curLvl)
      let wpTarget: ObservedPoint | null = null
      for (let i = 0; i < rooms2.length; i++) {
        const pre = rooms2[i]!.presets.find(
          (p) =>
            p.unitType === 2 &&
            (p.classId === ACT5_QUEST_OBJECT_IDS.HARROGATH_WAYPOINT ||
              p.classId === ACT5_QUEST_OBJECT_IDS.WILDERNESS_WAYPOINT ||
              p.classId === ACT5_QUEST_OBJECT_IDS.ICE_CAVE_WAYPOINT),
        )
        if (pre !== undefined) {
          wpTarget = { x: pre.x, y: pre.y }
          break
        }
      }
      if (wpTarget !== null && rush) {
        blinkOrRunToward(driver, curLvl, wpTarget, {
          stopWhen: () => {
            const w = findLoadedWp()
            if (w === undefined) return false
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, w.x, w.y) <= 10
          },
          maxFrames: Math.max(0, endFrame - driver.frame - 80),
        })
      } else if (wpTarget !== null) {
        navigateSameLevelFrontier(driver, curLvl, wpTarget, {
          stopWhen: () => {
            const w = findLoadedWp()
            if (w === undefined) return false
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, w.x, w.y) <= 10
          },
          maxFrames: Math.max(0, endFrame - driver.frame - 80),
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
      }
    }
    const loadedWp = findLoadedWp()
    if (loadedWp !== undefined && driver.frame < endFrame) {
      const p = driver.observePlayer()
      if (rush && chebyshevDist(p.x, p.y, loadedWp.x, loadedWp.y) > 8) {
        blinkOrRunToward(driver, curLvl, { x: loadedWp.x, y: loadedWp.y }, {
          stopWhen: () =>
            chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, loadedWp.x, loadedWp.y) <= 8,
          maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame - 40)),
        })
      } else if (chebyshevDist(p.x, p.y, loadedWp.x, loadedWp.y) > 8) {
        navigateSameLevelFrontier(driver, curLvl, { x: loadedWp.x, y: loadedWp.y }, {
          stopWhen: () =>
            chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, loadedWp.x, loadedWp.y) <= 8,
          maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame - 40)),
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
      }
    }
  }

  const jumped = driver.useWaypoint(destAreaId, {
    maxFrames: Math.max(0, endFrame - driver.frame),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  return jumped && driver.currentAreaId === destAreaId
}

/**
 * Navigate deterministically within Act 5 `A5G1` (`L109, L110, L111, L112, L125, L126`) using
 * unlocked waypoints when shorter and `ACT5_LEVEL_GRAPH` edges otherwise.
 */
function navigateAct5ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
    readonly preferDirectWalk?: boolean | undefined
    readonly forbiddenAreas?: ReadonlySet<number> | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 1600
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct waypoint jump when currently on an Act 5 waypoint level and destination WP is unlocked.
  if (
    opts.preferDirectWalk !== true &&
    ACT5_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    ACT5_WAYPOINT_LEVEL_SET.has(target) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    if (isA5G2Level(driver.currentAreaId) || isA5G2Level(target)) {
      const jumped = walkToAct5WaypointAndUse(driver, target, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: Math.max(stepCap, 400),
      })
      if (jumped && driver.currentAreaId === target) return true
    } else {
      if (driver.currentAreaId === 109) {
        walkToHarrogathLandmark(driver, L109_LANDMARKS.WAYPOINT, {
          maxFrames: capBudget(driver, 240, reserve),
          reserveFrames: reserve,
        })
      }
      const jumped = driver.useWaypoint(target, {
        maxFrames: capBudget(driver, Math.max(stepCap, 400), reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (jumped && driver.currentAreaId === target) return true
    }
  }

  const directPath = findAct5LevelPath(driver.currentAreaId, target, opts.forbiddenAreas)
  let chosenPath = directPath
  if (opts.preferDirectWalk !== true && ACT5_WAYPOINT_LEVEL_SET.has(driver.currentAreaId)) {
    let bestWp: number | null = null
    let bestLen = directPath !== null ? directPath.length : Number.MAX_SAFE_INTEGER
    for (let i = 0; i < ACT5_WAYPOINT_CANDIDATES.length; i++) {
      const wpArea = ACT5_WAYPOINT_CANDIDATES[i]!
      if (wpArea === driver.currentAreaId) continue
      if (opts.forbiddenAreas !== undefined && wpArea !== target && opts.forbiddenAreas.has(wpArea)) {
        continue
      }
      if (!isPlayerWaypointUnlocked(driver.adapter, wpArea)) continue
      const tail = findAct5LevelPath(wpArea, target, opts.forbiddenAreas)
      if (tail !== null && tail.length + 1 < bestLen) {
        bestLen = tail.length + 1
        bestWp = wpArea
        chosenPath = tail
      }
    }
    if (bestWp !== null && budgetLeft(driver, reserve) > 0) {
      let jumped: boolean
      if (isA5G2Level(driver.currentAreaId) || isA5G2Level(bestWp) || isA5G2Level(target)) {
        jumped = walkToAct5WaypointAndUse(driver, bestWp, visited, {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
          maxFrames: Math.max(stepCap, 400),
        })
      } else {
        if (driver.currentAreaId === 109) {
          walkToHarrogathLandmark(driver, L109_LANDMARKS.WAYPOINT, {
            maxFrames: capBudget(driver, 240, reserve),
            reserveFrames: reserve,
          })
        }
        jumped = driver.useWaypoint(bestWp, {
          maxFrames: capBudget(driver, Math.max(stepCap, 400), reserve),
        })
        recordVisitedLevel(visited, driver.currentAreaId)
      }
      if (!jumped) {
        chosenPath = findAct5LevelPath(driver.currentAreaId, target, opts.forbiddenAreas)
      }
    }
  }

  if (driver.currentAreaId === target) return true
  if (chosenPath === null) return false

  for (let i = 0; i < chosenPath.length && budgetLeft(driver, reserve) > 0; i++) {
    const edge = chosenPath[i]!
    const edgeBudget = capBudget(driver, stepCap, reserve)
    if (edgeBudget <= 0) break

    let moved = false
    if (edge.kind === 'outdoor') {
      if (driver.currentAreaId === 109 && edge.to === 110) {
        moved = openHarrogathGateAndExitToL110(driver, visited, {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
          maxFrames: Math.min(edgeBudget, 650),
        })
      } else {
        moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
          maxFrames: capBudget(driver, Math.min(edgeBudget, 900), reserve),
          penetrateSubtiles: 16,
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
        if (!moved && driver.currentAreaId !== edge.to && budgetLeft(driver, reserve) > 60) {
          const destRooms = readGeneratedLevelRooms(driver.adapter, edge.to)
          if (destRooms.length > 0) {
            let sx = 0
            let sy = 0
            for (let j = 0; j < destRooms.length; j++) {
              sx += destRooms[j]!.subX + (destRooms[j]!.subW >> 1)
              sy += destRooms[j]!.subY + (destRooms[j]!.subH >> 1)
            }
            const destCenter: ObservedPoint = {
              x: Math.round(sx / destRooms.length),
              y: Math.round(sy / destRooms.length),
            }
            navigateSameLevelFrontier(driver, driver.currentAreaId, destCenter, {
              stopWhen: () => driver.currentAreaId === edge.to,
              maxFrames: capBudget(driver, Math.min(500, edgeBudget), reserve),
              engageBlockingMonsters: true,
              primarySkillId: opts.primarySkillId,
            })
          }
          if (driver.currentAreaId !== edge.to && budgetLeft(driver, reserve) > 40) {
            moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
              maxFrames: capBudget(driver, Math.min(500, edgeBudget), reserve),
              penetrateSubtiles: 16,
              engageBlockingMonsters: true,
              primarySkillId: opts.primarySkillId,
            })
          } else {
            moved = driver.currentAreaId === edge.to
          }
        }
      }
    } else if (edge.kind === 'red-portal') {
      moved = traverseAct5RedPortal(driver, edge.to, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: edgeBudget,
      })
    } else {
      moved = traverseAct5Warp(driver, edge.to, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: edgeBudget,
      })
    }

    recordVisitedLevel(visited, driver.currentAreaId)
    if (!moved || driver.currentAreaId !== edge.to) {
      return false
    }
  }

  return driver.currentAreaId === target
}

/**
 * Return cleanly to `L109` Harrogath via existing Town Portal, inventory `tsc`/`tbk`, or nearby
 * waypoint (`L111` / `L112`).
 */
function returnToHarrogath(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === 109) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // 1. Existing Town Portal in current area.
  const existingTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 109,
  )
  if (existingTp !== undefined) {
    const ok = driver.enterPortal(existingTp.unitId, {
      maxFrames: capBudget(driver, 220, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (ok && driver.currentAreaId === 109) return true
  }

  // 2. Inventory Town Portal scroll (`tsc`) or tome (`tbk`).
  if (driver.currentAreaId !== 109 && budgetLeft(driver, reserve) > 30) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpItem !== undefined) {
      if (driver.useInventoryItem(tpItem.unitId)) {
        safeStepFrames(
          driver,
          14,
          () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 109,
            ),
          reserve,
        )
        const spawnedTp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 109,
        )
        if (spawnedTp !== undefined && budgetLeft(driver, reserve) > 10) {
          const entered = driver.enterPortal(spawnedTp.unitId, {
            maxFrames: capBudget(driver, 220, reserve),
          })
          recordVisitedLevel(visited, driver.currentAreaId)
          if (entered && driver.currentAreaId === 109) return true
        }
      }
    }
  }

  // 3. Fallback: if on L110 near Shenk (west end), step west to L111 WP -> L109.
  if (driver.currentAreaId === 110 && isPlayerWaypointUnlocked(driver.adapter, 111)) {
    const p = driver.observePlayer()
    if (p.x < 4050) {
      const to111 = navigateAct5ToLevel(driver, 111, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        stepMaxFrames: 500,
      })
      if (to111 && driver.observePlayer().areaId === 111 && budgetLeft(driver, reserve) > 40) {
        const wpObj = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 111 && o.isWaypoint,
        )
        if (wpObj !== undefined) {
          navigateSameLevelFrontier(driver, 111, { x: wpObj.x, y: wpObj.y }, {
            stopWhen: () =>
              chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, wpObj.x, wpObj.y) <= 10,
            maxFrames: capBudget(driver, 250, reserve),
            engageBlockingMonsters: true,
            primarySkillId: opts.primarySkillId,
          })
        }
        const jumped = driver.useWaypoint(109, { maxFrames: capBudget(driver, 250, reserve) })
        recordVisitedLevel(visited, driver.currentAreaId)
        if (jumped && driver.observePlayer().areaId === 109) return true
      }
    }
  }

  // 3b. A5G2 sublevel/waypoint return: climb out to parent waypoint level (`114->113`, `116->115`,
  //     `127->117`) and jump via its waypoint back to `L109` Harrogath.
  const parentWpBySublevel: Readonly<Record<number, number>> = {
    114: 113,
    116: 115,
    127: 117,
  }
  const parentWp = parentWpBySublevel[driver.currentAreaId]
  if (parentWp !== undefined && budgetLeft(driver, reserve) > 40) {
    const reachedParent = navigateAct5ToLevel(driver, parentWp, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 900,
    })
    if (reachedParent && driver.currentAreaId === parentWp && budgetLeft(driver, reserve) > 40) {
      const jumped = walkToAct5WaypointAndUse(driver, 109, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: 650,
      })
      if (jumped && driver.currentAreaId === 109) return true
    }
  }

  if (
    isA5G2Level(driver.currentAreaId) &&
    ACT5_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    driver.currentAreaId !== 109 &&
    isPlayerWaypointUnlocked(driver.adapter, 109) &&
    budgetLeft(driver, reserve) > 40
  ) {
    const jumped = walkToAct5WaypointAndUse(driver, 109, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
      maxFrames: 650,
    })
    if (jumped && driver.currentAreaId === 109) return true
  }

  // 4. General fallback: navigate back along ACT5_LEVEL_GRAPH.
  return navigateAct5ToLevel(driver, 109, visited, {
    primarySkillId: opts.primarySkillId,
    reserveFrames: reserve,
    stepMaxFrames: 700,
  })
}

/**
 * Deterministically build spatially distributed patrol targets across a level's `Room2`s, inserting
 * special Act 5 boss landmarks (Dac Farren `LvlPrest 871` in `L110`, Thresh Socket `LvlPrest
 * 913/914` in `L112`) first when those boss classes are listed in `expectedMonsters`.
 */
function buildAct5PatrolTargets(
  driver: BotDriver,
  levelId: number,
  targetCount: number,
  expectedMonsters: readonly number[],
): readonly ObservedPoint[] {
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  if (rooms2.length === 0) return []

  const priorityTargets: ObservedPoint[] = []

  // In L110 Bloody Foothills: sweep west along the central siege corridor (`y ~ 5110`), hitting
  // Dac Farren (`LvlPrest 871`) and multiple siege strips (`866..878`) to encounter both `MonReg`
  // classes cleanly.
  if (levelId === 110) {
    const plr = driver.observePlayer()
    if (expectedMonsters.includes(ACT5_NPC_AND_BOSS_IDS.DAC_FARREN)) {
      const dacPt = findPresetClusterCenter(driver, 110, [ACT5_LVL_PREST_IDS.SIEGE_DAC_FARREN_STRIP])
      if (dacPt !== null) {
        // Step through intermediate strips east -> west toward Dac Farren so frontier BFS stays smooth.
        if (plr.x > dacPt.x + 160) {
          priorityTargets.push({ x: 4820, y: 5115 }, { x: 4660, y: 5115 })
        }
        priorityTargets.push({ x: dacPt.x, y: 5108 })
      }
    }
    if (plr.x < 4100) {
      // Entered L110 from L111 WP (west end): patrol east from Shenk's platform across western strips.
      priorityTargets.push(
        { x: 3860, y: 5115 },
        { x: 3980, y: 5115 },
        { x: 4100, y: 5115 },
        { x: 4220, y: 5115 },
        { x: 4340, y: 5115 },
      )
    } else {
      // Entered L110 from L109 Harrogath Gate (east end): patrol west across eastern/middle strips.
      priorityTargets.push(
        { x: 4860, y: 5115 },
        { x: 4720, y: 5115 },
        { x: 4580, y: 5115 },
        { x: 4480, y: 5110 },
        { x: 4340, y: 5115 },
        { x: 4200, y: 5115 },
      )
    }
    return priorityTargets.slice(0, Math.max(targetCount, priorityTargets.length))
  }

  // In L112 Arreat Plateau: if Thresh Socket (`443`) is expected, march steadily west across the
  // plateau via intermediate stepping targets to the Crystalline Passage entrance (`LvlPrest
  // 913/914`) — NEVER touching `Warp 71` (`L113`)!
  if (levelId === 112 && expectedMonsters.includes(ACT5_NPC_AND_BOSS_IDS.THRESH_SOCKET)) {
    const cavePt = findPresetClusterCenter(driver, 112, [
      ACT5_LVL_PREST_IDS.BARRICADE_TO_CAVE_N,
      ACT5_LVL_PREST_IDS.BARRICADE_TO_CAVE_W,
    ])
    if (cavePt !== null) {
      const plr = driver.observePlayer()
      const dx = cavePt.x - plr.x
      const dy = cavePt.y - plr.y
      const steps = Math.max(1, Math.min(4, Math.ceil(Math.hypot(dx, dy) / 140)))
      for (let s = 1; s < steps; s++) {
        priorityTargets.push({
          x: Math.round(plr.x + (dx * s) / steps),
          y: Math.round(plr.y + (dy * s) / steps),
        })
      }
      priorityTargets.push(cavePt)
    }
  }

  // In L115 Glacial Trail: visit Bonesaw Breaker's Ice Theme preset room (`LvlPrest 1030..1033`)
  // early so both Bonesaw Breaker (`437`) and surrounding Ice Cave packs spawn cleanly.
  if (levelId === 115) {
    const themePt = findPresetClusterCenter(driver, 115, [
      ACT5_LVL_PREST_IDS.ICE_THEME_MIN,
      ACT5_LVL_PREST_IDS.ICE_THEME_MIN + 1,
      ACT5_LVL_PREST_IDS.ICE_THEME_MIN + 2,
      ACT5_LVL_PREST_IDS.ICE_THEME_MAX,
    ])
    if (themePt !== null) {
      priorityTargets.push(themePt)
    }
  }

  // Coarse spatial buckets ordered by deterministic greedy nearest-neighbor tour from player.
  const bucketSize =
    levelId === 125 || levelId === 126 || levelId === 127
      ? 60
      : levelId === 113 || levelId === 114 || levelId === 115 || levelId === 116
        ? 64
        : 80
  const buckets = new Map<string, { sx: number; sy: number; n: number; bx: number; by: number }>()
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    const cx = r.subX + (r.subW >> 1)
    const cy = r.subY + (r.subH >> 1)
    const bx = Math.floor(cx / bucketSize)
    const by = Math.floor(cy / bucketSize)
    const k = `${String(bx)}:${String(by)}`
    const prev = buckets.get(k)
    if (prev !== undefined) {
      prev.sx += cx
      prev.sy += cy
      prev.n += 1
    } else {
      buckets.set(k, { sx: cx, sy: cy, n: 1, bx, by })
    }
  }

  const cells = [...buckets.values()].map((b) => ({
    x: Math.round(b.sx / b.n),
    y: Math.round(b.sy / b.n),
    bx: b.bx,
    by: b.by,
  }))
  const plr = driver.observePlayer()
  const ordered: ObservedPoint[] = [...priorityTargets]
  const used = new Set<number>()
  let curX = priorityTargets.length > 0 ? priorityTargets[priorityTargets.length - 1]!.x : plr.x
  let curY = priorityTargets.length > 0 ? priorityTargets[priorityTargets.length - 1]!.y : plr.y
  while (used.size < cells.length) {
    let bestIdx = -1
    let bestD = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < cells.length; i++) {
      if (used.has(i)) continue
      const c = cells[i]!
      const d = distSq(curX, curY, c.x, c.y)
      if (
        d < bestD ||
        (d === bestD &&
          bestIdx >= 0 &&
          (c.y < cells[bestIdx]!.y || (c.y === cells[bestIdx]!.y && c.x < cells[bestIdx]!.x)))
      ) {
        bestD = d
        bestIdx = i
      }
    }
    if (bestIdx < 0) break
    used.add(bestIdx)
    const chosen = cells[bestIdx]!
    ordered.push({ x: chosen.x, y: chosen.y })
    curX = chosen.x
    curY = chosen.y
  }

  const limit = Math.max(targetCount, priorityTargets.length + 2)
  if (ordered.length <= limit) return ordered
  const out: ObservedPoint[] = [...priorityTargets]
  const rest = ordered.slice(priorityTargets.length)
  const restSlots = Math.max(1, limit - out.length)
  const stride = rest.length / restSlots
  for (let i = 0; i < restSlots; i++) {
    out.push(rest[Math.min(rest.length - 1, Math.floor(i * stride))]!)
  }
  return out
}

/**
 * Explore and clear an Act 5 combat level (`L110, L111, L112, L125, L126`), rotating expected
 * skills and tracking all `expectedMonsters` observed in `t1`.
 */
function sweepAct5CombatLevel(
  driver: BotDriver,
  levelId: number,
  roomsPerLevel: number,
  skillPlan: ReturnType<typeof resolveLearnedSkillPlan>,
  levelEndFrame: number,
  expectedMonsters: readonly number[],
): void {
  const seenExpected = new Set<number>()
  const expectedSet = new Set<number>(expectedMonsters)
  const recordSeen = (): void => {
    const mons = readActiveUnits(driver.adapter).monsters
    for (let i = 0; i < mons.length; i++) {
      const m = mons[i]!
      if (m.levelId === levelId && expectedSet.has(m.classId)) {
        seenExpected.add(m.classId)
      }
    }
  }
  recordSeen()

  // Dedicated boss-hunt phase for L112 Thresh Socket (`443:siegebeast3`, `LvlPrest 913/914`):
  // march straight west to the Crystalline Passage cave entrance without burning budget on eastern
  // buckets, and NEVER touch `Warp 71` (`L113`).
  if (
    levelId === 112 &&
    expectedMonsters.includes(ACT5_NPC_AND_BOSS_IDS.THRESH_SOCKET) &&
    !seenExpected.has(ACT5_NPC_AND_BOSS_IDS.THRESH_SOCKET) &&
    driver.frame < levelEndFrame
  ) {
    const cavePt = findPresetClusterCenter(driver, 112, [
      ACT5_LVL_PREST_IDS.BARRICADE_TO_CAVE_N,
      ACT5_LVL_PREST_IDS.BARRICADE_TO_CAVE_W,
    ])
    if (cavePt !== null) {
      const huntBudget = Math.min(
        Math.floor((levelEndFrame - driver.frame) * 0.8),
        Math.max(0, levelEndFrame - driver.frame),
      )
      const findThresh = (): ObservedMonster | undefined =>
        readActiveUnits(driver.adapter).monsters.find(
          (m) => m.levelId === 112 && m.classId === ACT5_NPC_AND_BOSS_IDS.THRESH_SOCKET && !m.isDead,
        )
      navigateSameLevelFrontier(
        driver,
        112,
        () => {
          const t = findThresh()
          return t !== undefined ? { x: t.x, y: t.y } : cavePt
        },
        {
          stopWhen: () => {
            recordSeen()
            const t = findThresh()
            const p = driver.observePlayer()
            if (t !== undefined) return chebyshevDist(p.x, p.y, t.x, t.y) <= 18
            return chebyshevDist(p.x, p.y, cavePt.x, cavePt.y) <= 18
          },
          maxFrames: huntBudget,
          engageBlockingMonsters: true,
          primarySkillId: skillPlan.primarySkillId,
        },
      )
      recordSeen()
      const tNow = findThresh()
      if (tNow !== undefined && driver.frame < levelEndFrame) {
        kiteAndEngageAct5(driver, 112, {
          searchRadius: 24,
          priorityClassIds: [ACT5_NPC_AND_BOSS_IDS.THRESH_SOCKET],
          primarySkillId: skillPlan.primarySkillId,
          anchor: { x: tNow.x, y: tNow.y },
          maxFrames: Math.min(180, Math.max(0, levelEndFrame - driver.frame)),
          reserveFrames: 0,
        })
        recordSeen()
      }
    }
  }

  const entranceAnchor: ObservedPoint | undefined =
    levelId === 125 || levelId === 126 || levelId === 127
      ? { x: driver.observePlayer().x, y: driver.observePlayer().y }
      : undefined
  let skillCursor = 0
  const patrolTargets = buildAct5PatrolTargets(
    driver,
    levelId,
    Math.max(roomsPerLevel, 6),
    expectedMonsters,
  )

  for (let r = 0; r < patrolTargets.length && driver.frame < levelEndFrame; r++) {
    const rem = Math.max(0, levelEndFrame - driver.frame)
    if (rem <= 15) break

    if (skillPlan.auraSkills.length > 1) {
      safeSelectSkill(driver, 'right', skillPlan.auraSkills[r % skillPlan.auraSkills.length]!)
    }
    const chosenSkill =
      skillPlan.offensiveSkills.length > 0
        ? skillPlan.offensiveSkills[skillCursor++ % skillPlan.offensiveSkills.length]!
        : skillPlan.primarySkillId

    const perStepBudget = Math.min(Math.floor(rem / Math.max(1, patrolTargets.length - r)) + 80, rem)
    const pt = patrolTargets[r]!

    const plr = driver.observePlayer()
    if (chebyshevDist(plr.x, plr.y, pt.x, pt.y) > 16) {
      navigateSameLevelFrontier(driver, levelId, pt, {
        stopWhen: () => {
          recordSeen()
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 20
        },
        maxFrames: Math.min(Math.floor(perStepBudget * 0.7), Math.max(0, levelEndFrame - driver.frame)),
        engageBlockingMonsters: true,
        primarySkillId: chosenSkill,
      })
    }

    recordSeen()
    if (driver.frame < levelEndFrame) {
      const pAfter = driver.observePlayer()
      const hasNearby = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === levelId &&
          m.isHostile &&
          m.isKillable &&
          !m.isDead &&
          !m.isNpc &&
          distSq(pAfter.x, pAfter.y, m.x, m.y) <= 22 * 22,
      )
      if (hasNearby) {
        kiteAndEngageAct5(driver, levelId, {
          searchRadius: 22,
          primarySkillId: chosenSkill,
          priorityClassIds: expectedMonsters,
          anchor: entranceAnchor,
          maxFrames: Math.min(levelId === 125 || levelId === 126 || levelId === 127 ? 240 : 130, Math.max(0, levelEndFrame - driver.frame)),
          reserveFrames: 0,
        })
        recordSeen()
      }
    }

    // Early stop once we've rotated through all skills, visited >= roomsPerLevel checkpoints, and
    // observed every expected monster class for this level.
    const allSeen = expectedMonsters.length === 0 || expectedMonsters.every((c) => seenExpected.has(c))
    if (allSeen && r + 1 >= Math.min(roomsPerLevel, 3) && skillCursor >= skillPlan.offensiveSkills.length) {
      break
    }
  }
}

/**
 * Goal runner for `visit-and-clear-levels` across Act 5 `A5G1` (`L109, L110, L111, L112, L125, L126`).
 */
function runAct5VisitAndClearLevels(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 4
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const targetLevelSet = new Set<number>(cell.targetLevels)
  const forbiddenAreas = new Set<number>()
  for (const lvl of [109, 110, 111, 112, 125, 126, 113, 114, 115, 116, 117, 127]) {
    if (!targetLevelSet.has(lvl) && lvl !== params.startWaypointAreaId) {
      // Allow transit through intermediate parent levels (`L111` for `L125`, `L112` for `L126`,
      // `L113` for `L114`, `L115` for `L116`, `L117` for `L127`), while avoiding unrelated siblings.
      if (lvl === 111 && targetLevelSet.has(125)) continue
      if (lvl === 112 && targetLevelSet.has(126)) continue
      if (lvl === 110 && targetLevelSet.has(111)) continue
      if (lvl === 113 && targetLevelSet.has(114)) continue
      if (lvl === 115 && targetLevelSet.has(116)) continue
      if (lvl === 117 && targetLevelSet.has(127)) continue
      if (lvl === 109) continue
      forbiddenAreas.add(lvl)
    }
  }

  // Optional initial waypoint jump (e.g., `L111` or `L112`).
  if (
    params.startWaypointAreaId !== undefined &&
    params.startWaypointAreaId !== driver.currentAreaId &&
    budgetLeft(driver) > 30
  ) {
    const wpOk = navigateAct5ToLevel(driver, params.startWaypointAreaId, visited, {
      primarySkillId: skillPlan.primarySkillId,
      stepMaxFrames: 500,
    })
    notes.push(`wp:${String(params.startWaypointAreaId)}:${wpOk ? 'ok' : 'fail'}`)
  }

  const returnReserve = params.returnToTown === true ? 220 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 109)
  const needsTown = cell.targetLevels.includes(109)
  if (needsTown) {
    recordVisitedLevel(visited, 109)
  }

  // If targeting ONLY `L110` (with or without `L109`) and `startWaypointAreaId` was NOT set to `L111`,
  // walk cleanly out Harrogath Town Gate (`Obj 449`) into `L110` so `L110` cells stay strictly off `L111`.
  const preferDirectL110Walk =
    combatTargets.length === 1 && combatTargets[0] === 110 && params.startWaypointAreaId === undefined

  for (let i = 0; i < combatTargets.length && budgetLeft(driver, returnReserve) > 20; i++) {
    const targetLvl = combatTargets[i]!
    const remainingTargets = combatTargets.length - i
    const totalAvail = budgetLeft(driver, returnReserve)
    const slice = Math.floor(totalAvail / remainingTargets)
    const levelEndFrame = Math.min(driver.maxFrames - returnReserve, driver.frame + slice)

    if (driver.currentAreaId !== targetLvl) {
      const isRedPortalSublevel = targetLvl === 125 || targetLvl === 126 || targetLvl === 127
      const isCaveSublevel = targetLvl === 114 || targetLvl === 116
      const navFraction =
        isRedPortalSublevel && combatTargets.length === 1
          ? 0.72
          : isCaveSublevel && combatTargets.length === 1
            ? 0.65
            : 0.55
      const navBudget = Math.min(
        Math.floor(slice * navFraction) + 200,
        Math.max(0, levelEndFrame - driver.frame),
      )
      const arrived = navigateAct5ToLevel(driver, targetLvl, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: returnReserve,
        stepMaxFrames: navBudget,
        preferDirectWalk: preferDirectL110Walk && targetLvl === 110,
        forbiddenAreas,
      })
      if (!arrived || driver.currentAreaId !== targetLvl) {
        notes.push(`nav-failed:L${String(targetLvl)}:at=L${String(driver.currentAreaId)}`)
        continue
      }
    }

    recordVisitedLevel(visited, targetLvl)
    const sweepEnd = Math.min(levelEndFrame, driver.maxFrames - returnReserve)
    if (driver.frame < sweepEnd) {
      sweepAct5CombatLevel(
        driver,
        targetLvl,
        roomsPerLevel,
        skillPlan,
        sweepEnd,
        cell.expectedMonsters,
      )
    }
    safeCheckpointQuestLog(driver, state)
  }

  if (params.returnToTown === true && driver.currentAreaId !== 109 && budgetLeft(driver) > 25) {
    const back = returnToHarrogath(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
    })
    notes.push(`return-l109:${back ? 'ok' : 'fail'}`)
  }
}

/**
 * Full 2-milestone `A5Q1` Siege on Harrogath (`Woo!` Word 35, `dwQuestId = 31`):
 * 1. `a5q1-kill-shenk`: Warp `L109 -> L111` WP, step east across `L111 -> L110` border directly
 *    onto Shenk's platform (`LvlPrest 879`, `x=3800..3880`), kill Shenk (`479:overseer1`, SU#42)
 *    -> `w35 & 0x2002` + catapult death event.
 * 2. `a5q1-larzuk-socket`: Return to `L109` Harrogath, talk to Larzuk (`511` / `0x1FF`) with
 *    scroll `0x4E7A` (`w35 & 0x0020`), pick white socketable `cap` to cursor (`C2S 0x19`), emit
 *    `C2S 0x38 (menuOption=0, npcGuid, capGuid)`, close (`C2S 0x30`) -> sockets `cap` + `w35 & 0x0001`.
 */
function runQuestA5Q1SiegeOnHarrogath(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const socketItemCode = params.itemCode !== undefined ? params.itemCode : 'cap'
  const reserveForTurnIn = params.claimReward !== false ? 550 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Step 1: Jump via L111 WP (only ~40 subtiles west of Shenk!) and cross east into L110.
  const wpTarget = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 111
  if (driver.currentAreaId !== wpTarget && driver.currentAreaId !== 110) {
    const ok = navigateAct5ToLevel(driver, wpTarget, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: 450,
    })
    if (!ok) {
      notes.push(`a5q1-failed-wp:L${String(wpTarget)}`)
      return
    }
  }

  if (driver.currentAreaId !== 110 && budgetLeft(driver, reserveForTurnIn) > 40) {
    const crossed = navigateAct5ToLevel(driver, 110, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: 500,
    })
    if (!crossed || driver.currentAreaId !== 110) {
      notes.push(`a5q1-failed-enter-l110:at=L${String(driver.currentAreaId)}`)
      return
    }
  }

  // Step 2: Locate and kill Shenk the Overseer (`479:overseer1`, SU#42) on `LvlPrest 879`.
  const shenkCenter =
    findPresetClusterCenter(driver, 110, [ACT5_LVL_PREST_IDS.SIEGE_TO_BARRICADE]) ?? {
      x: 3860,
      y: 5115,
    }
  const isShenkDone = (): boolean => (readPlayerQuestWord(driver.adapter, 35) & 0x2002) === 0x2002
  const findLivingShenk = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) =>
        m.levelId === 110 &&
        m.classId === ACT5_NPC_AND_BOSS_IDS.SHENK &&
        m.isHostile &&
        !m.isDead,
    )

  // Sweep Shenk's western ridge (`x=3800..3960, y=5060..5180`) until Shenk spawns & dies.
  const shenkWaypoints: readonly ObservedPoint[] = [
    shenkCenter,
    { x: 3870, y: 5115 },
    { x: 3915, y: 5115 },
    { x: 3870, y: 5075 },
    { x: 3870, y: 5155 },
  ]
  let wpIdx = 0
  while (!isShenkDone() && budgetLeft(driver, reserveForTurnIn) > 40) {
    const iterStartFrame = driver.frame
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      notes.push('a5q1-player-died')
      return
    }
    const shenk = findLivingShenk()
    if (shenk === undefined) {
      const targetPt = shenkWaypoints[wpIdx % shenkWaypoints.length]!
      wpIdx++
      navigateSameLevelFrontier(driver, 110, targetPt, {
        stopWhen: () =>
          isShenkDone() ||
          findLivingShenk() !== undefined ||
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, targetPt.x, targetPt.y) <= 14,
        maxFrames: capBudget(driver, 260, reserveForTurnIn),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
      })
      if (driver.frame === iterStartFrame) {
        if (safeStepFrames(driver, 2, () => isShenkDone(), reserveForTurnIn) <= 0) break
      }
      continue
    }

    if (chebyshevDist(p.x, p.y, shenk.x, shenk.y) > 16) {
      navigateSameLevelFrontier(driver, 110, { x: shenk.x, y: shenk.y }, {
        stopWhen: () => {
          if (isShenkDone()) return true
          const cur = findLivingShenk()
          if (cur === undefined) return true
          const pw = driver.observePlayer()
          return chebyshevDist(pw.x, pw.y, cur.x, cur.y) <= 14
        },
        maxFrames: capBudget(driver, 220, reserveForTurnIn),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
      })
    }

    if (!isShenkDone() && budgetLeft(driver, reserveForTurnIn) > 20) {
      const curShenk = findLivingShenk()
      if (curShenk !== undefined) {
        kiteAndEngageAct5(driver, 110, {
          searchRadius: 28,
          priorityClassIds: [ACT5_NPC_AND_BOSS_IDS.SHENK],
          primarySkillId: skillPlan.primarySkillId,
          anchor: { x: curShenk.x, y: curShenk.y },
          maxFrames: capBudget(driver, 260, reserveForTurnIn),
          stopWhen: () => isShenkDone(),
          reserveFrames: reserveForTurnIn,
        })
      }
    }
    maintainCombatVitals(driver, 110, driver.maxFrames - reserveForTurnIn)
    if (driver.frame === iterStartFrame) {
      if (safeStepFrames(driver, 2, () => isShenkDone(), reserveForTurnIn) <= 0) break
    }
  }

  // Wait briefly for Shenk's death catapult bombardment & quest flags to settle, then checkpoint.
  if (isShenkDone()) {
    safeStepFrames(driver, 20, undefined, reserveForTurnIn)
    safeCheckpointQuestLog(driver, state)
    notes.push(`a5q1-shenk-killed:w35=0x${readPlayerQuestWord(driver.adapter, 35).toString(16)}`)
  } else {
    notes.push(`a5q1-shenk-incomplete:w35=0x${readPlayerQuestWord(driver.adapter, 35).toString(16)}`)
  }

  // Step 3: Return to L109 Harrogath and claim Larzuk socket reward (`0x4E7A` + `C2S 0x38` on `cap`).
  if (params.claimReward !== false && isShenkDone() && budgetLeft(driver) > 40) {
    const returned = returnToHarrogath(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 180,
    })
    if (returned && driver.observePlayer().areaId === 109 && budgetLeft(driver) > 25) {
      walkToHarrogathLandmark(driver, L109_LANDMARKS.LARZUK, {
        maxFrames: capBudget(driver, 260),
      })
      const larzukRes = interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.LARZUK, {
        scrollIds: [ACT5_QUEST_SCROLL_IDS.A5Q1_LARZUK_REWARD],
        cursorItemCode: socketItemCode,
        serviceMenuOption: 0,
        closeAfter: true,
        maxFrames: capBudget(driver, 260),
      })
      safeStepFrames(driver, 6)
      safeCheckpointQuestLog(driver, state)
      const w35Final = readPlayerQuestWord(driver.adapter, 35)
      if (larzukRes.ok && (w35Final & 0x0001) !== 0) {
        notes.push(`a5q1-larzuk-socketed:${socketItemCode}:w35=0x${w35Final.toString(16)}`)
      } else {
        notes.push(`a5q1-larzuk-incomplete:ok=${String(larzukRes.ok)}:w35=0x${w35Final.toString(16)}`)
      }
    } else {
      notes.push('a5q1-failed-return-l109')
    }
  }
}

/**
 * Full 2-milestone `A5Q2` Rescue on Mount Arreat (`Woo!` Word 36, `dwQuestId = 32`):
 * 1. `a5q2-free-barbarians`: Warp `L109 -> L111` Frigid Highlands, locate all 3 prison compounds
 *    (`LvlPrest 931..938`), destroy all 3 `434:prisondoor` gates while keeping POWs alive ->
 *    `w36 & 0x2002` + reward tier bit (`0x0020`/`0x0040`/`0x0080`).
 * 2. `a5q2-qualkehk-runes`: Return to `L109` Harrogath, talk to Qual-Kehk (`515` / `0x203`) with
 *    scroll `0x4E8E` -> grants Ral/Ort/Tal (`r08, r09, r07`) + `w36 & 0x0001`.
 */
function runQuestA5Q2RescueOnMtArreat(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const reserveForTurnIn = params.claimReward !== false ? 550 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Step 1: Warp to L111 Frigid Highlands.
  if (driver.currentAreaId !== 111) {
    const ok = navigateAct5ToLevel(driver, 111, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: 450,
    })
    if (!ok || driver.currentAreaId !== 111) {
      notes.push(`a5q2-failed-enter-l111:at=L${String(driver.currentAreaId)}`)
      return
    }
  }

  const isRescueDone = (): boolean => {
    const w36 = readPlayerQuestWord(driver.adapter, 36)
    return (w36 & 0x2002) === 0x2002 && (w36 & 0x00e0) !== 0
  }

  const findLivingPrisonDoorsNear = (center: ObservedPoint, radius: number): readonly ObservedMonster[] => {
    const rSq = radius * radius
    return readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === 111 &&
        m.classId === ACT5_NPC_AND_BOSS_IDS.PRISON_DOOR &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        distSq(center.x, center.y, m.x, m.y) <= rSq,
    )
  }

  // Step 2: Visit all 3 prison compounds (`LvlPrest 931..938`, ordered south-to-north) and break
  // each `434:prisondoor`.
  const penCenters = findL111PrisonPenCenters(driver)
  notes.push(`a5q2-pens-found:${String(penCenters.length)}`)

  let doorsBroken = 0
  for (let pi = 0; pi < penCenters.length && !isRescueDone() && budgetLeft(driver, reserveForTurnIn) > 40; pi++) {
    const pen = penCenters[pi]!
    const pStart = driver.observePlayer()
    if (pStart.hp <= 0 || pStart.animMode === 0 || pStart.animMode === 17) {
      notes.push('a5q2-player-died')
      return
    }

    // Navigate to this prison pen compound until its `434:prisondoor` loads within range.
    navigateSameLevelFrontier(
      driver,
      111,
      () => {
        const doors = findLivingPrisonDoorsNear(pen, 55)
        return doors.length > 0 ? { x: doors[0]!.x, y: doors[0]!.y } : pen
      },
      {
        stopWhen: () => {
          if (isRescueDone()) return true
          const doors = findLivingPrisonDoorsNear(pen, 55)
          if (doors.length > 0) {
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, doors[0]!.x, doors[0]!.y) <= 14
          }
          return chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, pen.x, pen.y) <= 18
        },
        maxFrames: capBudget(driver, 1250, reserveForTurnIn),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
      },
    )

    // Track both living and splash-killed `434:prisondoor` in this pen compound so even if a door
    // dies from Frozen Orb/Fire Ball splash during approach, we still step close enough for the
    // 5 `534:act5pow` soldiers to detect the player and trigger `ACT5Q2_RescueBarbarianSoldierGroup`.
    const findAnyPrisonDoorsNear = (center: ObservedPoint, radius: number): readonly ObservedMonster[] => {
      const rSq = radius * radius
      return readActiveUnits(driver.adapter).monsters.filter(
        (m) =>
          m.levelId === 111 &&
          m.classId === ACT5_NPC_AND_BOSS_IDS.PRISON_DOOR &&
          distSq(center.x, center.y, m.x, m.y) <= rSq,
      )
    }

    const hasRescuePortalNear = (pos: ObservedPoint): boolean =>
      readActiveUnits(driver.adapter).objects.some(
        (o) =>
          o.levelId === 111 &&
          o.classId === ACT5_QUEST_OBJECT_IDS.RESCUE_PORTAL &&
          distSq(o.x, o.y, pos.x, pos.y) <= 30 * 30,
      )

    let penDoorPos: ObservedPoint | null = null
    for (let attempt = 0; attempt < 5 && !isRescueDone() && budgetLeft(driver, reserveForTurnIn) > 25; attempt++) {
      const doors = findLivingPrisonDoorsNear(pen, 55)
      if (doors.length === 0) break
      const door = doors[0]!
      const doorUid = door.unitId
      penDoorPos = { x: door.x, y: door.y }
      const pCur = driver.observePlayer()
      if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) {
        notes.push('a5q2-player-died')
        return
      }

      // First clear any immediate mobile hostiles near the pen to protect both player and POWs.
      const penMobileThreats = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 111 &&
          m.isHostile &&
          m.isKillable &&
          !m.isDead &&
          !m.isNpc &&
          !ACT5_STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId) &&
          distSq(pCur.x, pCur.y, m.x, m.y) <= 16 * 16,
      )
      if (penMobileThreats) {
        kiteAndEngageAct5(driver, 111, {
          searchRadius: 18,
          primarySkillId: skillPlan.primarySkillId,
          anchor: { x: door.x, y: door.y },
          maxFrames: capBudget(driver, 120, reserveForTurnIn),
          stopWhen: () => isRescueDone(),
          reserveFrames: reserveForTurnIn,
        })
      }

      // Walk to an open-LOS tile directly facing `434:prisondoor` if LOS is currently blocked or too far.
      const pLos = driver.observePlayer()
      const curGrid = readLoadedCollisionGrid(driver.adapter)
      const hasDoorLos =
        chebyshevDist(pLos.x, pLos.y, door.x, door.y) <= 14 &&
        hasClearLine(curGrid, pLos.x, pLos.y, door.x, door.y, MISSILE_LOS_COLLIDE_MASK_113C)
      if (!hasDoorLos) {
        const openSpot = findReachableLosTile(driver, 111, { x: door.x, y: door.y }, 3, 11)
        const approachTarget = openSpot ?? { x: door.x, y: door.y }
        navigateSameLevelFrontier(driver, 111, approachTarget, {
          stopWhen: () => {
            if (isRescueDone()) return true
            const pw = driver.observePlayer()
            const gNow = readLoadedCollisionGrid(driver.adapter)
            return (
              chebyshevDist(pw.x, pw.y, door.x, door.y) <= 12 &&
              hasClearLine(gNow, pw.x, pw.y, door.x, door.y, MISSILE_LOS_COLLIDE_MASK_113C)
            )
          },
          maxFrames: capBudget(driver, 220, reserveForTurnIn),
          engageBlockingMonsters: true,
          primarySkillId: skillPlan.primarySkillId,
        })
      }

      kiteAndEngageAct5(driver, 111, {
        searchRadius: 20,
        priorityClassIds: [ACT5_NPC_AND_BOSS_IDS.PRISON_DOOR],
        primarySkillId: 47,
        anchor: { x: door.x, y: door.y },
        maxFrames: capBudget(driver, 200, reserveForTurnIn),
        stopWhen: () =>
          isRescueDone() ||
          !readActiveUnits(driver.adapter).monsters.some((m) => m.unitId === doorUid && !m.isDead),
        reserveFrames: reserveForTurnIn,
      })

      const stillAlive = readActiveUnits(driver.adapter).monsters.some(
        (m) => m.unitId === doorUid && !m.isDead,
      )
      if (!stillAlive) {
        break
      }
    }

    // Even if the pen's `434:prisondoor` was killed by spell splash during approach, walk right
    // up to the broken gate (`<= 3` subtiles) and wait up to 55 frames for `534:act5pow` soldiers
    // to wake from their 25-frame AI stall, detect the player, and fire
    // `ACT5Q2_RescueBarbarianSoldierGroup_6FC7B9B0`.
    const anyDoors = findAnyPrisonDoorsNear(pen, 55)
    const brokenDoor = anyDoors.find((d) => d.isDead)
    const rescuePos = brokenDoor !== undefined ? { x: brokenDoor.x, y: brokenDoor.y } : penDoorPos
    if (rescuePos !== null && !isRescueDone() && !hasRescuePortalNear(rescuePos)) {
      doorsBroken++
      const pChk = driver.observePlayer()
      if (chebyshevDist(pChk.x, pChk.y, rescuePos.x, rescuePos.y) > 4 && budgetLeft(driver, reserveForTurnIn) > 20) {
        driver.walkTo(rescuePos.x, rescuePos.y, {
          arrivalRadius: 3,
          maxFrames: capBudget(driver, 150, reserveForTurnIn),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([111]),
          stopWhen: () =>
            isRescueDone() ||
            hasRescuePortalNear(rescuePos) ||
            chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, rescuePos.x, rescuePos.y) <= 3,
        })
      }
      safeStepFrames(
        driver,
        55,
        () => isRescueDone() || (pi < penCenters.length - 1 && hasRescuePortalNear(rescuePos)),
        reserveForTurnIn,
      )
    } else if (brokenDoor !== undefined) {
      doorsBroken++
    }
  }

  // Wait up to 35 frames after the 3rd pen breaks for `ACT5Q2_UpdatePrisonDoorObjectTimer` to
  // finalize `w36 & 0x2002` + reward tier bit (`0x0020`/`0x0040`/`0x0080`)!
  if (!isRescueDone() && budgetLeft(driver, reserveForTurnIn) > 10) {
    safeStepFrames(driver, 45, () => isRescueDone(), reserveForTurnIn)
  }
  safeCheckpointQuestLog(driver, state)
  const w36After = readPlayerQuestWord(driver.adapter, 36)
  notes.push(`a5q2-doors-broken:${String(doorsBroken)}:w36=0x${w36After.toString(16)}`)

  // Step 3: Return to L109 Harrogath and claim Qual-Kehk's rune reward (`0x4E8E` -> Ral/Ort/Tal + `w36 & 0x0001`).
  if (params.claimReward !== false && isRescueDone() && budgetLeft(driver) > 40) {
    const returned = returnToHarrogath(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 180,
    })
    if (returned && driver.observePlayer().areaId === 109 && budgetLeft(driver) > 25) {
      walkToHarrogathLandmark(driver, L109_LANDMARKS.QUAL_KEHK, {
        maxFrames: capBudget(driver, 260),
      })
      const qkRes = interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.QUAL_KEHK, {
        scrollIds: [ACT5_QUEST_SCROLL_IDS.A5Q2_QUAL_KEHK_REWARD],
        closeAfter: true,
        maxFrames: capBudget(driver, 240),
      })
      safeStepFrames(driver, 6)
      safeCheckpointQuestLog(driver, state)
      const w36Final = readPlayerQuestWord(driver.adapter, 36)
      if (qkRes.ok && (w36Final & 0x0001) !== 0) {
        notes.push(`a5q2-qualkehk-completed:w36=0x${w36Final.toString(16)}`)
      } else {
        notes.push(`a5q2-qualkehk-incomplete:ok=${String(qkRes.ok)}:w36=0x${w36Final.toString(16)}`)
      }
    } else {
      notes.push('a5q2-failed-return-l109')
    }
  }
}

/**
 * Compute the deterministic corridor waypoint route from the `L114` Frozen River entrance (`Warp 73`)
 * to Frozen Anya (`Obj 460` / `Obj 558`) for all 4 `RiverIce` preset layouts (`Def 1038`), using
 * read-only `Room2` bounds `(minSubX, minSubY)` and the entrance warp's relative corner.
 */
function getL114FrozenAnyaRoute(driver: BotDriver): {
  readonly waypoints: readonly ObservedPoint[]
  readonly anyaAnchor: ObservedPoint
  readonly entrancePt: ObservedPoint
} | null {
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 114)
  if (rooms2.length === 0) return null

  let minX = Number.MAX_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (r.subX < minX) minX = r.subX
    if (r.subY < minY) minY = r.subY
  }

  // Locate entrance warp (`Warp 73 -> L113`) from `Room2` warps/presets or player entry position.
  const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === 113))
  const warpPre = warpRoom?.presets.find((p) => p.unitType === 5)
  const activeWarp = readActiveUnits(driver.adapter).warps.find(
    (w) => w.levelId === 114 && w.destLevelId === 113,
  )
  const plr = driver.observePlayer()
  const refX =
    activeWarp !== undefined
      ? activeWarp.x
      : warpPre !== undefined
        ? warpPre.x
        : warpRoom !== undefined
          ? warpRoom.subX + (warpRoom.subW >> 1)
          : plr.x
  const refY =
    activeWarp !== undefined
      ? activeWarp.y
      : warpPre !== undefined
        ? warpPre.y
        : warpRoom !== undefined
          ? warpRoom.subY + (warpRoom.subH >> 1)
          : plr.y
  const relX = refX - minX
  const relY = refY - minY

  const pt = (dx: number, dy: number): ObservedPoint => ({ x: minX + dx, y: minY + dy })
  const entrancePt: ObservedPoint = { x: refX, y: refY }

  if (relX > 200) {
    // Variant C (`warp=(290,86)` -> `anya=(56,51)`, ~470 subtiles)
    const anchor = pt(56, 51)
    return {
      waypoints: [pt(218, 130), pt(136, 164), pt(64, 150), pt(50, 108), anchor],
      anyaAnchor: anchor,
      entrancePt,
    }
  }
  if (relY < 45) {
    // Variant D (`warp=(100,11)` -> `anya=(51,266)`, ~725 subtiles)
    const anchor = pt(51, 266)
    return {
      waypoints: [pt(194, 59), pt(242, 191), pt(255, 254), pt(126, 285), anchor],
      anyaAnchor: anchor,
      entrancePt,
    }
  }
  if (relY <= 200) {
    // Variant B (`warp=(10,150)` -> `anya=(181,56)`, ~650 subtiles)
    const anchor = pt(181, 56)
    return {
      waypoints: [pt(130, 180), pt(210, 260), pt(242, 158), anchor],
      anyaAnchor: anchor,
      entrancePt,
    }
  }
  // Variant A (`warp=(5,275)` -> `anya=(46,66)`, C-loop around east end of Frozen River)
  const anchor = pt(46, 66)
  return {
    waypoints: [pt(153, 299), pt(224, 258), pt(294, 214), pt(295, 101), pt(228, 54), pt(135, 45), anchor],
    anyaAnchor: anchor,
    entrancePt,
  }
}

/**
 * Full 4-milestone `A5Q3` Prison of Ice (`Woo!` Word 37, `dwQuestId = 33`):
 * 1. `a5q3-find-anya`: Warp `L109 -> L113 -> L114` Frozen River, clear Frozenstein & guards around
 *    Frozen Anya (`Obj 558`, `unitType=2, OperateFn=67`), emit `C2S 0x13` on `Obj 558` AND
 *    `C2S 0x31 (0xFFFFFFFF, 0x4EA3)` -> sets `fState=4`, `status=3`.
 * 2. `a5q3-malah-potion`: Open Town Portal (`tsc`) beside Frozen Anya -> enter `L109`, talk to
 *    Malah (`513`) with scroll `0x4E9F` -> grants `'ice'` (`Malah's Potion`, `status=4`).
 * 3. `a5q3-thaw-anya`: Re-enter our Town Portal (`L109 -> L114`), emit `C2S 0x13` on `Obj 558` ->
 *    consumes `'ice'`, thaws Anya (`0x6FC7C480`), sets `w37 |= 0x2002`.
 * 4. `a5q3-malah-scroll-and-anya-rare`: Return to `L109` (`L114 -> L113 -> WP L109`, or dropped
 *    `tsc`), talk to Malah (`513`) with scroll `0x4EA4` -> sets `w37 |= 0x0100`, grants `'tr2'`
 *    (`Scroll of Resistance`), spawns Town Anya (`512`) & Red Portal; `C2S 0x20` consumes `'tr2'`
 *    (`+10` all res, `w37 |= 0x0080`); then talk to Town Anya (`512`) with scroll `0x4EA8` ->
 *    grants class rare & sets `w37 |= 0x0601` (clearing bit 1 -> `w37 & 0x0701 === 0x0701`).
 */
function runQuestA5Q3PrisonOfIce(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const reserveForTurnIn = params.claimReward !== false ? 520 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const canTeleport = ensureTeleportLearned(driver)
  const hasFrozenArmor = canTeleport && ensureFrozenArmorLearned(driver)
  notes.push(`a5q3-teleport:${String(canTeleport)}:armor=${String(hasFrozenArmor)}`)

  const findFrozenAnyaObj = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 114 && o.classId === ACT5_QUEST_OBJECT_IDS.FROZEN_ANYA,
    )

  const hasInvCode = (code: string): boolean =>
    readPlayerInventoryItems(driver.adapter).some(
      (it) => it.isInventory && it.code.trim() === code,
    )

  const isThawed = (): boolean => (readPlayerQuestWord(driver.adapter, 37) & 0x2002) === 0x2002

  // Returns true once Obj 558's room is actively loaded AND zero living hostiles sit on Anya's
  // island or the narrow 2-tile approach bridge (within 42 subtiles of Obj 558).
  const isAnyaBridgeClear = (): boolean => {
    const liveObj = findFrozenAnyaObj()
    if (liveObj === undefined) return false
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, liveObj.x, liveObj.y) > 95) return false
    return !readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === 114 &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        chebyshevDist(m.x, m.y, liveObj.x, liveObj.y) <= 42,
    )
  }

  // Returns true once Obj 558 is loaded, the player is healthy, and a short walkable path onto
  // Anya's island exists: operating Obj 558 (`OperateFn 67`) only needs adjacency, so the bot
  // dashes past the Frozenstein pack (`449`) instead of grinding it down.
  const canDashToAnya = (): boolean => {
    const liveObj = findFrozenAnyaObj()
    if (liveObj === undefined) return false
    const p = driver.observePlayer()
    if (p.hp * 100 < p.maxHp * 70) return false
    if (chebyshevDist(p.x, p.y, liveObj.x, liveObj.y) > 60) return false
    const res = findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: p.x, y: p.y },
      { x: liveObj.x, y: liveObj.y },
      { arrivalRadius: 5, maxNodes: 20000, allowedLevelIds: new Set<number>([114]) },
    )
    return res.reachedGoal && res.path.length <= 110
  }

  // Step 1: Warp L109 -> L113 Crystalline Passage -> enter Warp 75 into L114 Frozen River.
  const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 113
  if (driver.currentAreaId !== startWp && driver.currentAreaId !== 114) {
    const wpOk = navigateAct5ToLevel(driver, startWp, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: 450,
    })
    if (!wpOk) {
      notes.push(`a5q3-failed-wp:L${String(startWp)}`)
      return
    }
  }

  if (hasFrozenArmor && driver.currentAreaId === 113) {
    castFrozenArmor(driver, reserveForTurnIn)
  }
  if (driver.currentAreaId !== 114 && budgetLeft(driver, reserveForTurnIn) > 40) {
    const inL114 = traverseAct5Warp(driver, 114, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      maxFrames: 2800,
      engageRadius: 8,
      rush: canTeleport,
    })
    if (!inL114 || driver.currentAreaId !== 114) {
      notes.push(`a5q3-failed-enter-l114:at=L${String(driver.currentAreaId)}`)
      return
    }
  }

  // Step 2: Navigate inside L114 Frozen River along the river corridor route to Frozen Anya
  // (`Obj 558` at `Obj 460` preset).
  const anyaRoute = getL114FrozenAnyaRoute(driver)
  if (anyaRoute === null) {
    notes.push('a5q3-missing-anya-anchor')
    return
  }
  const anyaAnchor = anyaRoute.anyaAnchor
  // Evasive approach: run the river corridor and Teleport past packs straight onto Anya's island.
  const blinkRouteToAnya = (reserve: number): void => {
    for (let wi = 0; wi < anyaRoute.waypoints.length && budgetLeft(driver, reserve) > 40; wi++) {
      const wpPt = anyaRoute.waypoints[wi]!
      const isLast = wi === anyaRoute.waypoints.length - 1
      blinkOrRunToward(
        driver,
        114,
        () => {
          const obj = findFrozenAnyaObj()
          return isLast && obj !== undefined ? { x: obj.x, y: obj.y } : wpPt
        },
        {
          stopWhen: () => {
            const p = driver.observePlayer()
            if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return true
            const obj = findFrozenAnyaObj()
            if (obj !== undefined && chebyshevDist(p.x, p.y, obj.x, obj.y) <= 6) return true
            return !isLast && chebyshevDist(p.x, p.y, wpPt.x, wpPt.y) <= 20
          },
          maxFrames: capBudget(driver, 900, reserve),
        },
      )
    }
  }
  if (canTeleport) {
    blinkRouteToAnya(reserveForTurnIn)
  }
  const retreatTrail: readonly ObservedPoint[] = [anyaRoute.entrancePt, ...anyaRoute.waypoints]
  let activeRetreatIdx = Math.max(1, retreatTrail.length - 4)
  let retreatAtEntrance = false
  const retreatCorridorPt = (): ObservedPoint => {
    const p = driver.observePlayer()
    if (!retreatAtEntrance) {
      while (
        activeRetreatIdx > 0 &&
        chebyshevDist(
          p.x,
          p.y,
          retreatTrail[activeRetreatIdx]!.x,
          retreatTrail[activeRetreatIdx]!.y,
        ) <= 18
      ) {
        activeRetreatIdx--
      }
      if (
        activeRetreatIdx === 0 &&
        chebyshevDist(p.x, p.y, retreatTrail[0]!.x, retreatTrail[0]!.y) <= 18
      ) {
        retreatAtEntrance = true
      }
      return retreatTrail[activeRetreatIdx]!
    }
    return retreatTrail[Math.min(1, retreatTrail.length - 1)]!
  }
  // When kiting Frozenstein carries us all the way back to the L114 entrance (`retreatAtEntrance`),
  // duck out Warp 73 -> L113 WP -> L109 Malah once to cure Blood Mana and restore full HP/MP/stamina
  // before finishing lone Frozenstein and strolling onto Anya's empty island.
  let didEntranceRefill = false
  const shouldDoEntranceRefill = (): boolean =>
    !didEntranceRefill &&
    retreatAtEntrance &&
    budgetLeft(driver, reserveForTurnIn) > 1200

  for (let wi = 0; wi < anyaRoute.waypoints.length && budgetLeft(driver, reserveForTurnIn) > 40; wi++) {
    const pCheck = driver.observePlayer()
    if (pCheck.hp <= 0 || pCheck.animMode === 0 || pCheck.animMode === 17) {
      notes.push('a5q3-player-died-in-l114')
      return
    }
    const existingObj = findFrozenAnyaObj()
    if (
      isAnyaBridgeClear() ||
      canDashToAnya() ||
      (existingObj !== undefined && chebyshevDist(pCheck.x, pCheck.y, existingObj.x, existingObj.y) <= 18)
    ) {
      break
    }
    const wpPt = anyaRoute.waypoints[wi]!
    const isFinal = wi === anyaRoute.waypoints.length - 1
    for (let retry = 0; retry < (isFinal ? 10 : 4) && budgetLeft(driver, reserveForTurnIn) > 40; retry++) {
      const pLoop = driver.observePlayer()
      if (pLoop.hp <= 0 || pLoop.animMode === 0 || pLoop.animMode === 17) {
        notes.push('a5q3-player-died-in-l114')
        return
      }
      const objNow = findFrozenAnyaObj()
      if (
        isAnyaBridgeClear() ||
        canDashToAnya() ||
        (objNow !== undefined && chebyshevDist(pLoop.x, pLoop.y, objNow.x, objNow.y) <= 18)
      ) {
        break
      }
      if (isFinal && shouldDoEntranceRefill()) {
        didEntranceRefill = true
        const wentTown = returnToHarrogath(driver, visited, {
          primarySkillId: skillPlan.primarySkillId,
          reserveFrames: reserveForTurnIn,
        })
        if (wentTown && driver.currentAreaId === 109) {
          walkToHarrogathLandmark(driver, L109_LANDMARKS.MALAH, {
            maxFrames: capBudget(driver, 220, reserveForTurnIn),
            reserveFrames: reserveForTurnIn,
          })
          interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.MALAH, {
            closeAfter: true,
            maxFrames: capBudget(driver, 120, reserveForTurnIn),
          })
          navigateAct5ToLevel(driver, 113, visited, {
            primarySkillId: skillPlan.primarySkillId,
            reserveFrames: reserveForTurnIn,
            stepMaxFrames: 300,
          })
          if (driver.observePlayer().areaId === 113) {
            traverseAct5Warp(driver, 114, visited, {
              primarySkillId: skillPlan.primarySkillId,
              reserveFrames: reserveForTurnIn,
              maxFrames: 700,
              engageRadius: 8,
            })
          }
          notes.push(`a5q3-entrance-malah-refill:f=${String(driver.frame)}`)
        }
        // Stand at the L114 entrance with full 279 HP / 303 MP and stunlock-blast lone Frozenstein
        // (`449`, ~1400 HP -> 7 lv10 Fire Balls @ >1/12 max HP trigger continuous hit recovery!)
        // before strolling down the completely cleared corridor to Obj 558.
        if (driver.currentAreaId === 114) {
          safeSelectSkill(driver, 'right', 47)
          const blastEnd = Math.min(driver.maxFrames - reserveForTurnIn, driver.frame + 180)
          while (driver.frame < blastEnd) {
            const pb = driver.observePlayer()
            if (pb.areaId !== 114 || pb.hp <= 0 || pb.mana < 14) break
            const live449 = readActiveUnits(driver.adapter).monsters.find(
              (m) =>
                m.levelId === 114 &&
                m.classId === ACT5_NPC_AND_BOSS_IDS.FROZENSTEIN &&
                !m.isDead &&
                chebyshevDist(pb.x, pb.y, m.x, m.y) <= 22,
            )
            if (live449 === undefined) break
            driver.sendC2S(encodeRightSkillOnLocation(live449.x, live449.y))
            safeStepFrames(
              driver,
              12,
              () =>
                driver.observePlayer().hp <= 0 ||
                !readActiveUnits(driver.adapter).monsters.some(
                  (m) => m.unitId === live449.unitId && !m.isDead,
                ),
              reserveForTurnIn,
            )
          }
          for (let fwi = 0; fwi < anyaRoute.waypoints.length && budgetLeft(driver, reserveForTurnIn) > 60; fwi++) {
            const pF = driver.observePlayer()
            if (pF.hp <= 0 || pF.animMode === 0 || pF.animMode === 17) break
            const oF = findFrozenAnyaObj()
            if (oF !== undefined && chebyshevDist(pF.x, pF.y, oF.x, oF.y) <= 6) break
            const fPt = anyaRoute.waypoints[fwi]!
            const isBridgeApproach = fwi === anyaRoute.waypoints.length - 2
            const isIsland = fwi === anyaRoute.waypoints.length - 1
            navigateSameLevelFrontier(driver, 114, fPt, {
              stopWhen: () => {
                const pf = driver.observePlayer()
                if (pf.hp <= 0 || pf.animMode === 0 || pf.animMode === 17) return true
                const ofLive = findFrozenAnyaObj()
                if (ofLive !== undefined && chebyshevDist(pf.x, pf.y, ofLive.x, ofLive.y) <= 6) return true
                if (isIsland) return false
                return chebyshevDist(pf.x, pf.y, fPt.x, fPt.y) <= (isBridgeApproach ? 10 : 24)
              },
              maxFrames: capBudget(driver, 550, reserveForTurnIn),
              engageBlockingMonsters: true,
              engageRadiusOverride: 10,
              primarySkillId: skillPlan.primarySkillId,
            })
          }
          break
        }
        continue
      }
      if (!isFinal && chebyshevDist(pLoop.x, pLoop.y, wpPt.x, wpPt.y) <= 28) break
      // If low on mana with zero mana potions and >= 2 Town Portal scrolls (keep 1 `tsc` reserved
      // for Obj 558), take a quick free Malah town refill (~85 frames).
      if (isFinal && pLoop.mana < 130 && budgetLeft(driver, reserveForTurnIn) > 350) {
        const invNow = readPlayerInventoryItems(driver.adapter)
        const mpPotsLeft = invNow.filter(
          (it) => (it.isBelt || it.isInventory) && MANA_POTION_CODES.has(it.code),
        ).length
        const tscLeft = invNow.filter((it) => it.isInventory && it.code.trim() === 'tsc').length
        const allowRefill = mpPotsLeft === 0 && tscLeft >= 1
        const dangerNear = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === 114 &&
            m.isHostile &&
            m.isKillable &&
            !m.isDead &&
            !m.isNpc &&
            chebyshevDist(pLoop.x, pLoop.y, m.x, m.y) <= 10,
        )
        if (allowRefill && !dangerNear) {
          const wentTown = returnToHarrogath(driver, visited, {
            primarySkillId: skillPlan.primarySkillId,
            reserveFrames: reserveForTurnIn,
          })
          if (wentTown && driver.currentAreaId === 109) {
            walkToHarrogathLandmark(driver, L109_LANDMARKS.MALAH, {
              maxFrames: capBudget(driver, 220, reserveForTurnIn),
              reserveFrames: reserveForTurnIn,
            })
            interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.MALAH, {
              closeAfter: true,
              maxFrames: capBudget(driver, 120, reserveForTurnIn),
            })
            walkToHarrogathLandmark(driver, L109_LANDMARKS.PORTAL_PAD, {
              maxFrames: capBudget(driver, 180, reserveForTurnIn),
              reserveFrames: reserveForTurnIn,
              stopWhen: () =>
                readActiveUnits(driver.adapter).objects.some(
                  (o) => o.isPortal && o.levelId === 109 && o.portalDestLevelId === 114,
                ),
            })
            const backTp = readActiveUnits(driver.adapter).objects.find(
              (o) => o.isPortal && o.levelId === 109 && o.portalDestLevelId === 114,
            )
            if (backTp !== undefined) {
              driver.enterPortal(backTp.unitId, {
                maxFrames: capBudget(driver, 160, reserveForTurnIn),
              })
              recordVisitedLevel(visited, driver.currentAreaId)
              notes.push(`a5q3-malah-refill:f=${String(driver.frame)}`)
            }
          }
        }
      }
      navigateSameLevelFrontier(
        driver,
        114,
        () => {
          const obj = findFrozenAnyaObj()
          return obj !== undefined ? { x: obj.x, y: obj.y } : wpPt
        },
        {
          stopWhen: () => {
            const obj = findFrozenAnyaObj()
            const p = driver.observePlayer()
            if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return true
            if (isAnyaBridgeClear() || canDashToAnya() || (isFinal && shouldDoEntranceRefill())) return true
            if (obj !== undefined && chebyshevDist(p.x, p.y, obj.x, obj.y) <= 18) return true
            if (isFinal && p.mana < 130 && budgetLeft(driver, reserveForTurnIn) > 350) {
              const invS = readPlayerInventoryItems(driver.adapter)
              const hasMp = invS.some(
                (it) => (it.isBelt || it.isInventory) && MANA_POTION_CODES.has(it.code),
              )
              const tscCnt = invS.filter((it) => it.isInventory && it.code.trim() === 'tsc').length
              if (!hasMp && tscCnt >= 1) {
                const closeMob = readActiveUnits(driver.adapter).monsters.some(
                  (m) =>
                    m.levelId === 114 &&
                    m.isHostile &&
                    m.isKillable &&
                    !m.isDead &&
                    !m.isNpc &&
                    chebyshevDist(p.x, p.y, m.x, m.y) <= 12,
                )
                if (!closeMob) return true
              }
            }
            return !isFinal && chebyshevDist(p.x, p.y, wpPt.x, wpPt.y) <= 26
          },
          maxFrames: capBudget(driver, isFinal ? 950 : 1200, reserveForTurnIn),
          engageBlockingMonsters: true,
          engageRadiusOverride: 10,
          primarySkillId: skillPlan.primarySkillId,
          kiteRetreatAnchor: isFinal ? retreatCorridorPt : undefined,
        },
      )
    }
  }

  // If Frozenstein kiting carried us back near the L114 entrance, sprint forward along remaining
  // river corridor waypoints (never walking backward!) to reload Obj 558 before approaching it.
  if (findFrozenAnyaObj() === undefined && budgetLeft(driver, 440) > 40) {
    for (let wi = 0; wi < anyaRoute.waypoints.length && budgetLeft(driver, 440) > 40; wi++) {
      const pCur = driver.observePlayer()
      if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) break
      const oCur = findFrozenAnyaObj()
      if (oCur !== undefined && chebyshevDist(pCur.x, pCur.y, oCur.x, oCur.y) <= 22) break
      const wpPt = anyaRoute.waypoints[wi]!
      if (
        wi < anyaRoute.waypoints.length - 1 &&
        chebyshevDist(wpPt.x, wpPt.y, anyaAnchor.x, anyaAnchor.y) >=
          chebyshevDist(pCur.x, pCur.y, anyaAnchor.x, anyaAnchor.y)
      ) {
        continue
      }
      navigateSameLevelFrontier(driver, 114, wpPt, {
        stopWhen: () => {
          const p = driver.observePlayer()
          if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return true
          const o = findFrozenAnyaObj()
          if (o !== undefined && chebyshevDist(p.x, p.y, o.x, o.y) <= 22) return true
          return wi < anyaRoute.waypoints.length - 1 && chebyshevDist(p.x, p.y, wpPt.x, wpPt.y) <= 24
        },
        maxFrames: capBudget(driver, 500, 440),
        engageBlockingMonsters: false,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
  }

  const anyaObj = findFrozenAnyaObj()
  if (anyaObj === undefined) {
    notes.push('a5q3-obj558-not-found')
    return
  }

  // Step 3: Walk adjacent to Frozen Anya (`Obj 558`, `unitType=2`), clear any stragglers around
  // the ice platform, then emit `C2S 0x13` on `Obj 558` AND `C2S 0x31 (0xFFFFFFFF, 0x4EA3)` ->
  // advances `fState=4`, `status=3` (`a5q3-find-anya`).
  const walkAdjacentToAnya = (reserve: number): boolean => {
    for (let pass = 0; pass < 4 && budgetLeft(driver, reserve) > 15; pass++) {
      const curObj = findFrozenAnyaObj() ?? anyaObj
      const p = driver.observePlayer()
      if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return false
      if (chebyshevDist(p.x, p.y, curObj.x, curObj.y) <= 6) return true
      const bridgeClear = true
      navigateSameLevelFrontier(driver, 114, { x: curObj.x, y: curObj.y }, {
        stopWhen: () => {
          const pNow = driver.observePlayer()
          if (pNow.hp <= 0 || pNow.animMode === 0 || pNow.animMode === 17) return true
          return chebyshevDist(pNow.x, pNow.y, curObj.x, curObj.y) <= 6
        },
        maxFrames: capBudget(driver, 260, reserve),
        engageBlockingMonsters: !bridgeClear,
        kiteRetreatAnchor: retreatCorridorPt,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
    const curObj = findFrozenAnyaObj() ?? anyaObj
    const pEnd = driver.observePlayer()
    return chebyshevDist(pEnd.x, pEnd.y, curObj.x, curObj.y) <= 8
  }
  const reachedAnya = walkAdjacentToAnya(440)
  if (!reachedAnya) {
    notes.push(`a5q3-failed-reach-obj558:dist=${String(chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, anyaObj.x, anyaObj.y))}`)
    return
  }

  const liveAnya1 = findFrozenAnyaObj()
  if (liveAnya1 === undefined) {
    notes.push('a5q3-obj558-lost-before-find')
    return
  }
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, liveAnya1.unitId))
  safeStepFrames(driver, 4, undefined, 420)
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, ACT5_QUEST_SCROLL_IDS.A5Q3_FOUND_ANYA))
  safeStepFrames(driver, 4, undefined, 420)
  safeCheckpointQuestLog(driver, state)
  notes.push(`a5q3-found-anya:w37=0x${readPlayerQuestWord(driver.adapter, 37).toString(16)}`)

  // Step 4: Return to L109 Harrogath (prefer inventory or nearby dropped `tsc` right beside
  // Anya so our TP stays anchored next to Obj 558 for instant return; otherwise reverse-walk the
  // cleared corridor back to Warp 73 -> L113 -> L113 WP -> L109).
  if (!hasInvCode('tsc') && budgetLeft(driver, 360) > 25) {
    const pDrop1 = driver.observePlayer()
    const nearTsc1 = readActiveUnits(driver.adapter).groundItems.find(
      (g) => g.levelId === 114 && g.code.trim() === 'tsc' && distSq(pDrop1.x, pDrop1.y, g.x, g.y) <= 24 * 24,
    )
    if (nearTsc1 !== undefined) {
      driver.pickupGroundItem('tsc', { maxFrames: capBudget(driver, 60, 360) })
    }
  }
  if (!hasInvCode('tsc') && driver.currentAreaId === 114 && budgetLeft(driver, 360) > 60) {
    for (let wi = anyaRoute.waypoints.length - 2; wi >= 0 && driver.currentAreaId === 114 && budgetLeft(driver, 360) > 40; wi--) {
      const wpPt = anyaRoute.waypoints[wi]!
      navigateSameLevelFrontier(driver, 114, wpPt, {
        stopWhen: () =>
          driver.currentAreaId !== 114 ||
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, wpPt.x, wpPt.y) <= 26,
        maxFrames: capBudget(driver, 600, 360),
        engageBlockingMonsters: false,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
  }
  const backToTown1 = returnToHarrogath(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 360,
  })
  if (!backToTown1 || driver.currentAreaId !== 109) {
    notes.push(`a5q3-failed-return-town-for-potion:at=L${String(driver.currentAreaId)}`)
    return
  }

  // Step 5: Talk to Malah (`513`) with scroll `0x4E9F` -> grants `'ice'` (`Malah's Potion`).
  walkToHarrogathLandmark(driver, L109_LANDMARKS.MALAH, {
    maxFrames: capBudget(driver, 220, 300),
    reserveFrames: 300,
  })
  const malahPotionRes = interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.MALAH, {
    scrollIds: [ACT5_QUEST_SCROLL_IDS.A5Q3_MALAH_POTION],
    closeAfter: true,
    maxFrames: capBudget(driver, 180, 280),
  })
  safeStepFrames(driver, 5, undefined, 280)
  // Pick up `'ice'` from ground if inventory happened to be full.
  if (!hasInvCode('ice') && budgetLeft(driver, 260) > 20) {
    driver.pickupGroundItem('ice', { maxFrames: capBudget(driver, 60, 260) })
    safeStepFrames(driver, 3, undefined, 260)
  }
  safeCheckpointQuestLog(driver, state)
  notes.push(`a5q3-malah-potion:ok=${String(malahPotionRes.ok)}:hasIce=${String(hasInvCode('ice'))}`)
  if (!hasInvCode('ice')) {
    return
  }

  // Step 6: Return to L114 Frozen River via our Harrogath Town Portal (fallback: L113 WP -> L114).
  const findTownPortalTo114 = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.isPortal && o.levelId === 109 && o.portalDestLevelId === 114,
    )

  if (findTownPortalTo114() === undefined && budgetLeft(driver, 240) > 20) {
    walkToHarrogathLandmark(driver, L109_LANDMARKS.PORTAL_PAD, {
      maxFrames: capBudget(driver, 160, 240),
      reserveFrames: 240,
      stopWhen: () => findTownPortalTo114() !== undefined,
    })
  }
  const tpTo114 = findTownPortalTo114()
  if (tpTo114 !== undefined && budgetLeft(driver, 220) > 20) {
    const tookTp = driver.enterPortal(tpTo114.unitId, {
      maxFrames: capBudget(driver, 160, 220),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    notes.push(`a5q3-tp-to-l114:${tookTp && driver.observePlayer().areaId === 114 ? 'ok' : 'fail'}`)
  }
  if (driver.observePlayer().areaId !== 114 && budgetLeft(driver, 200) > 60) {
    navigateAct5ToLevel(driver, 114, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 200,
      stepMaxFrames: 700,
    })
  }
  if (driver.observePlayer().areaId !== 114) {
    notes.push(`a5q3-failed-return-l114:at=L${String(driver.currentAreaId)}`)
    return
  }

  // Step 7: Walk adjacent to Obj 558 and emit `C2S 0x13` to thaw Frozen Anya (`w37 |= 0x2002`).
  if (findFrozenAnyaObj() === undefined) {
    for (let wi = 0; wi < anyaRoute.waypoints.length && budgetLeft(driver, 180) > 40; wi++) {
      const pCur7 = driver.observePlayer()
      if (pCur7.hp <= 0 || pCur7.animMode === 0 || pCur7.animMode === 17) break
      const oCur7 = findFrozenAnyaObj()
      if (oCur7 !== undefined && chebyshevDist(pCur7.x, pCur7.y, oCur7.x, oCur7.y) <= 6) break
      const wpPt = anyaRoute.waypoints[wi]!
      const isBridgeApp7 = wi === anyaRoute.waypoints.length - 2
      navigateSameLevelFrontier(driver, 114, wpPt, {
        stopWhen: () => {
          const obj = findFrozenAnyaObj()
          const p = driver.observePlayer()
          if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return true
          if (obj !== undefined && chebyshevDist(p.x, p.y, obj.x, obj.y) <= 6) return true
          return wi < anyaRoute.waypoints.length - 1 && chebyshevDist(p.x, p.y, wpPt.x, wpPt.y) <= (isBridgeApp7 ? 10 : 24)
        },
        maxFrames: capBudget(driver, 500, 180),
        engageBlockingMonsters: false,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
  }
  if (canTeleport) {
    const o7 = findFrozenAnyaObj()
    const p7 = driver.observePlayer()
    if (o7 !== undefined && chebyshevDist(p7.x, p7.y, o7.x, o7.y) > 6) {
      teleportHopToward(driver, 114, { x: o7.x, y: o7.y }, driver.maxFrames - 160)
    }
  }
  walkAdjacentToAnya(160)

  const liveAnya2 = findFrozenAnyaObj()
  if (liveAnya2 !== undefined && !isThawed()) {
    for (let attempt = 0; attempt < 3 && !isThawed() && budgetLeft(driver, 150) > 10; attempt++) {
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, liveAnya2.unitId))
      safeStepFrames(driver, 8, () => isThawed(), 150)
    }
  }
  // Wait briefly for `ACT5Q4_AdvanceObjectToMonsterSpawn_6FC7C480` timer steps to thaw Anya cleanly.
  if (isThawed() && !hasMobileHostileWithin(driver, 114, 16)) {
    safeStepFrames(driver, 25, () => hasMobileHostileWithin(driver, 114, 16), 130)
  }
  safeCheckpointQuestLog(driver, state)
  notes.push(`a5q3-thawed:w37=0x${readPlayerQuestWord(driver.adapter, 37).toString(16)}`)
  if (!isThawed()) {
    return
  }

  // Step 8: Return to L109 Harrogath (check for any nearby dropped `tsc` first to save frames;
  // otherwise follow `anyaRoute.waypoints` in reverse back to `Warp 73` -> `L113` -> `L113 WP` -> `L109`).
  if (params.claimReward === false) return
  if (!hasInvCode('tsc') && budgetLeft(driver, 120) > 25) {
    const pDrop = driver.observePlayer()
    const nearTsc = readActiveUnits(driver.adapter).groundItems.find(
      (g) => g.levelId === 114 && g.code.trim() === 'tsc' && distSq(pDrop.x, pDrop.y, g.x, g.y) <= 20 * 20,
    )
    if (nearTsc !== undefined) {
      driver.pickupGroundItem('tsc', { maxFrames: capBudget(driver, 50, 120) })
    }
  }
  const hasExitPortalHere = readActiveUnits(driver.adapter).objects.some(
    (o) => o.isPortal && o.levelId === 114 && o.portalDestLevelId === 109,
  )
  if (hasExitPortalHere) {
    // Our own Town Portal from the potion trip still stands beside Obj 558; `returnToHarrogath` takes it.
  } else if (canTeleport && !hasInvCode('tsc') && driver.observePlayer().areaId === 114 && budgetLeft(driver, 150) > 60) {
    // Evade back out along the river corridor, climb Warp 73 into L113, and take the L113
    // waypoint home without fighting the awakened packs.
    for (let wi = anyaRoute.waypoints.length - 2; wi >= 0 && driver.observePlayer().areaId === 114 && budgetLeft(driver, 150) > 40; wi--) {
      const wpPt = anyaRoute.waypoints[wi]!
      blinkOrRunToward(driver, 114, wpPt, {
        stopWhen: () =>
          driver.observePlayer().areaId !== 114 ||
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, wpPt.x, wpPt.y) <= 22,
        maxFrames: capBudget(driver, 750, 150),
      })
    }
    if (driver.observePlayer().areaId === 114 && budgetLeft(driver, 150) > 40) {
      traverseAct5Warp(driver, 113, visited, { reserveFrames: 150, maxFrames: 900, rush: true })
    }
    if (driver.observePlayer().areaId === 113 && budgetLeft(driver, 150) > 40) {
      walkToAct5WaypointAndUse(driver, 109, visited, { reserveFrames: 150, maxFrames: 900, rush: true })
    }
  } else if (!hasInvCode('tsc') && driver.observePlayer().areaId === 114 && budgetLeft(driver, 150) > 60) {
    for (let wi = anyaRoute.waypoints.length - 2; wi >= 0 && driver.observePlayer().areaId === 114 && budgetLeft(driver, 150) > 40; wi--) {
      const wpPt = anyaRoute.waypoints[wi]!
      navigateSameLevelFrontier(driver, 114, wpPt, {
        stopWhen: () =>
          driver.observePlayer().areaId !== 114 ||
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, wpPt.x, wpPt.y) <= 26,
        maxFrames: capBudget(driver, 750, 150),
        engageBlockingMonsters: false,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
  }

  if (isPlayerDead(driver)) {
    const revived = recoverFromDeath(driver, visited, 100)
    notes.push(`a5q3-death-recovery:${String(revived)}:f=${String(driver.frame)}`)
  }
  const backToTown2 =
    driver.currentAreaId === 109 ||
    returnToHarrogath(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 100,
    })
  if (!backToTown2 || driver.currentAreaId !== 109) {
    notes.push(`a5q3-failed-return-town-for-rewards:at=L${String(driver.currentAreaId)}`)
    return
  }

  // Step 9: Malah (`513`) scroll `0x4EA4` -> sets `w37 |= 0x0100`, grants `'tr2'` (`Scroll of
  // Resistance`), spawns Town Anya (`512`) & Red Portal; then `C2S 0x20` uses `'tr2'`.
  walkToHarrogathLandmark(driver, L109_LANDMARKS.MALAH, {
    maxFrames: capBudget(driver, 200, 60),
    reserveFrames: 60,
  })
  const malahScrollRes = interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.MALAH, {
    scrollIds: [ACT5_QUEST_SCROLL_IDS.A5Q3_MALAH_RESIST_SCROLL],
    closeAfter: true,
    maxFrames: capBudget(driver, 160, 50),
  })
  safeStepFrames(driver, 5, undefined, 50)
  if (!hasInvCode('tr2') && budgetLeft(driver, 45) > 15) {
    driver.pickupGroundItem('tr2', { maxFrames: capBudget(driver, 50, 45) })
    safeStepFrames(driver, 3, undefined, 45)
  }
  const tr2Item = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && it.code.trim() === 'tr2',
  )
  let usedTr2 = false
  if (tr2Item !== undefined && budgetLeft(driver, 40) > 5) {
    usedTr2 = driver.useInventoryItem(tr2Item.unitId)
    safeStepFrames(driver, 5, undefined, 40)
  }
  safeCheckpointQuestLog(driver, state)
  notes.push(
    `a5q3-malah-tr2:ok=${String(malahScrollRes.ok)}:usedTr2=${String(usedTr2)}:w37=0x${readPlayerQuestWord(driver.adapter, 37).toString(16)}`,
  )

  // Step 10: Locate Town Anya (`512`) in Harrogath and claim class rare via scroll `0x4EA8` ->
  // sets `w37 |= 0x0601` (clearing bit 1 -> `w37 & 0x0701 === 0x0701`).
  const findTownAnya = () =>
    readActiveUnits(driver.adapter).npcs.find(
      (n) => n.levelId === 109 && n.classId === ACT5_NPC_AND_BOSS_IDS.ANYA_TOWN,
    )
  const anyaLive = findTownAnya()
  const anyaGoalPt =
    anyaLive !== undefined ? { x: anyaLive.x, y: anyaLive.y } : L109_LANDMARKS.ANYA_TOWN
  walkToHarrogathLandmark(driver, anyaGoalPt, {
    maxFrames: capBudget(driver, 240),
    stopWhen: () => {
      const a = findTownAnya()
      if (a === undefined) return false
      const p = driver.observePlayer()
      return chebyshevDist(p.x, p.y, a.x, a.y) <= 6
    },
  })
  const anyaRareRes = interactWithNpcService(driver, ACT5_NPC_AND_BOSS_IDS.ANYA_TOWN, {
    scrollIds: [ACT5_QUEST_SCROLL_IDS.A5Q3_ANYA_RARE_REWARD],
    closeAfter: true,
    maxFrames: capBudget(driver, 200),
  })
  safeStepFrames(driver, 6)
  safeCheckpointQuestLog(driver, state)
  const w37Final = readPlayerQuestWord(driver.adapter, 37)
  if (anyaRareRes.ok && (w37Final & 0x0701) === 0x0701) {
    notes.push(`a5q3-complete:w37=0x${w37Final.toString(16)}`)
  } else {
    notes.push(`a5q3-incomplete:ok=${String(anyaRareRes.ok)}:w37=0x${w37Final.toString(16)}`)
  }
}

/**
 * Execute an Act 5 Normal catalog cell goal deterministically via `BotDriver`.
 * Always emits `C2S 0x40` quest-log checkpoints at start, key quest transitions, and finish so
 * real-DLL traces carry authoritative `S2C 0x28` + `S2C 0x52` quest snapshots.
 */
export function runAct5CatalogGoal(
  driver: BotDriver,
  cell: ActCatalogCell,
): CatalogGoalRunSummary {
  const startFrame = driver.frame
  const visited: number[] = []
  const notes: string[] = []
  const state = { questCheckpoints: 0 }

  safeStepFrames(driver, 1)
  recordVisitedLevel(visited, driver.currentAreaId)
  safeCheckpointQuestLog(driver, state)

  switch (cell.goal) {
    case 'visit-and-clear-levels':
      runAct5VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a5q1-siege-on-harrogath':
      runQuestA5Q1SiegeOnHarrogath(driver, cell, visited, state, notes)
      break
    case 'quest-a5q2-rescue-on-mt-arreat':
      runQuestA5Q2RescueOnMtArreat(driver, cell, visited, state, notes)
      break
    case 'quest-a5q3-prison-of-ice':
      runQuestA5Q3PrisonOfIce(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(`Act 5 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`)
  }

  recordVisitedLevel(visited, driver.currentAreaId)
  safeCheckpointQuestLog(driver, state)

  return {
    cellId: cell.cellId,
    goal: cell.goal,
    framesUsed: driver.frame - startFrame,
    visitedLevels: visited,
    finalAreaId: driver.currentAreaId,
    questCheckpoints: state.questCheckpoints,
    notes,
  }
}

// Register all implemented Act 5 A5G1 + A5G2 goal runners in the multi-Act goal registry.
registerCatalogGoalRunner(5, 'visit-and-clear-levels', runAct5CatalogGoal)
registerCatalogGoalRunner(5, 'quest-a5q1-siege-on-harrogath', runAct5CatalogGoal)
registerCatalogGoalRunner(5, 'quest-a5q2-rescue-on-mt-arreat', runAct5CatalogGoal)
registerCatalogGoalRunner(5, 'quest-a5q3-prison-of-ice', runAct5CatalogGoal)
