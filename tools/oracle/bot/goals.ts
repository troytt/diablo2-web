/**
 * Act 1 Normal Goal Scripts (`#2057`) wiring `#2055` `BotDriver` primitives to all 7
 * `BotGoalKind`s defined in `tools/oracle/act1-catalog-schema.ts`.
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Reads live state exclusively through `kernel-observer.ts`
 *    (zero memory writes, zero RNG consumption, zero lazy room allocation).
 * 2. **C2S-Only Actions**: Drives `LocalKernelD2gsAdapter113c` exclusively via `BotDriver`
 *    C2S packet primitives.
 * 3. **Determinism**: Zero `Math.random()`, zero `Date.now()`, zero `performance.now()`,
 *    deterministic tie-breaking throughout.
 * 4. **Strict Budget Discipline**: Respects `driver.maxFrames` (`cell.maxFrames`) without
 *    overrunning the watchdog and emits `C2S 0x40` (`checkpointQuestLog()`) checkpoints at
 *    start, key quest transitions, and completion for authoritative DLL `S2C 0x28` evidence.
 */

import type {
  Act1CatalogCell,
  QuestA1Q1Params,
  QuestA1Q2Params,
  QuestA1Q3Params,
  QuestA1Q4Params,
  QuestA1Q5Params,
  QuestA1Q6Params,
  VisitAndClearLevelsParams,
} from '../act1-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_MONSTER,
  encodeNpcCancel,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  type SkillHand,
} from './c2s-encoders.ts'
import {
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
import { chebyshevDist, distSq, findPath } from './pathfinder.ts'

/** Canonical Act 1 quest object class IDs verified from 1.13c `Objects.txt`. */
export const ACT1_QUEST_OBJECT_IDS = {
  MOLDY_TOME: 8,
  CAIRN_STONE_ALPHA: 17,
  CAIRN_STONE_BETA: 18,
  CAIRN_STONE_GAMMA: 19,
  CAIRN_STONE_DELTA: 20,
  CAIRN_STONE_LAMBDA: 21,
  CAIN_GIBBET: 26,
  INIFUSS_TREE: 30,
  TOWN_PORTAL: 59,
  PERM_PORTAL: 60,
  MALUS_STAND: 108,
  COUNTESS_CHEST: 371,
} as const

export const ACT1_CAIRN_STONE_IDS: readonly number[] = [
  ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_ALPHA,
  ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_BETA,
  ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_GAMMA,
  ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_DELTA,
  ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_LAMBDA,
]

/** Canonical Act 1 quest landmark `LvlPrest.txt` `Def` IDs verified from 1.13c MPQ `LvlPrest.txt`. */
export const ACT1_QUEST_LVL_PREST_IDS = {
  COUNTESS_ROOM: 159,
  CAIRN_STONES: 160,
  INIFUSS_TREE: 161,
  TOWER_TOME: 162,
  BARRACKS_FORGE_W: 202,
  BARRACKS_FORGE_E: 203,
  BARRACKS_FORGE_S: 204,
  BARRACKS_FORGE_N: 205,
} as const

export const ACT1_BARRACKS_FORGE_PRESET_IDS: readonly number[] = [
  ACT1_QUEST_LVL_PREST_IDS.BARRACKS_FORGE_W,
  ACT1_QUEST_LVL_PREST_IDS.BARRACKS_FORGE_E,
  ACT1_QUEST_LVL_PREST_IDS.BARRACKS_FORGE_S,
  ACT1_QUEST_LVL_PREST_IDS.BARRACKS_FORGE_N,
]

/** Canonical Act 1 NPC & quest boss class IDs (`hcIdx`) verified from 1.13c `MonStats.txt`. */
export const ACT1_NPC_AND_BOSS_IDS = {
  CAIN_TRISTRAM: 146,
  AKARA: 148,
  KASHYA: 150,
  CHARSI: 154,
  WARRIV: 155,
  ANDARIEL: 156,
  CAIN_TOWN: 265,
  BLOOD_RAVEN: 267,
  BONE_ASH: 276,
  GRISWOLD: 365,
  THE_SMITH: 402,
  COUNTESS_CLASS: 45,
} as const

/** Canonical Act 1 preset / SuperUnique boss class IDs keyed by their `Levels.txt` area ID. */
const ACT1_PRESET_BOSS_BY_LEVEL: ReadonlyMap<number, number> = new Map([
  [17, ACT1_NPC_AND_BOSS_IDS.BLOOD_RAVEN],
  [28, ACT1_NPC_AND_BOSS_IDS.THE_SMITH],
  [33, ACT1_NPC_AND_BOSS_IDS.BONE_ASH],
  [37, ACT1_NPC_AND_BOSS_IDS.ANDARIEL],
  [38, ACT1_NPC_AND_BOSS_IDS.GRISWOLD],
])

/** Canonical Act 1 quest NPC scroll IDs (`C2S 0x31`) verified from `D2Game.dll`. */
export const ACT1_QUEST_SCROLL_IDS = {
  A1Q1_AKARA_REWARD: 0x4c,
  A1Q2_KASHYA_REWARD: 0x5c,
  A1Q3_AKARA_DECODE: 0x70,
  A1Q3_AKARA_RING: 0x76,
  A1Q3_CAIN_TOWN: 0x7d,
  A1Q4_MOLDY_TOME: 0x7f,
  A1Q5_CHARSI_MALUS: 0xa3,
  A1Q6_WARRIV_COMPLETE: 0xb7,
} as const

/** Canonical Act 1 waypoint levels (`WAYPOINT_AREA_IDS_113C[0..8]`). */
const ACT1_WAYPOINT_LEVEL_SET: ReadonlySet<number> = new Set([1, 3, 4, 5, 6, 27, 29, 32, 35])

/** Right-hand passive Paladin auras (`Skills.txt` 98..125) that can stay active alongside left-hand attack. */
const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set([
  98, // Might
  99, // Prayer
  100, // Resist Fire
  102, // Holy Fire
  103, // Thorns
  104, // Defiance
  105, // Resist Cold
  108, // Blessed Aim
  109, // Cleansing
  110, // Resist Lightning
  113, // Concentration
  114, // Holy Freeze
  115, // Vigor
  118, // Holy Shock
  119, // Sanctuary
  120, // Meditation
  122, // Fanaticism
  123, // Conviction
  124, // Redemption
  125, // Salvation
])

/** Left-hand melee/primary skills (Paladin/Barbarian melee) that pair with right-hand auras. */
const LEFT_HAND_COMBAT_SKILL_IDS: ReadonlySet<number> = new Set([
  0, // Attack
  96, // Sacrifice
  97, // Smite
  106, // Zeal
  111, // Vengeance
  112, // Blessed Hammer
  116, // Conversion
  144, // Concentrate
  152, // Berserk
])

type Act1EdgeKind = 'outdoor' | 'warp'

interface Act1LevelEdge {
  readonly to: number
  readonly kind: Act1EdgeKind
}

/**
 * Complete Act 1 Normal (Levels 1..38) level connectivity graph verified directly from
 * 1.13c `Levels.txt` (`DrlgType`, `Vis0..7`, `Warp0..7`).
 *
 * `'outdoor'` edges cross level borders on foot via `navigateToAdjacentOutdoorLevel`.
 * `'warp'` edges transition via `UNIT_TILE` (`enterWarp({ destLevelId })`).
 */
const ACT1_LEVEL_GRAPH: ReadonlyMap<number, readonly Act1LevelEdge[]> = new Map([
  [1, [{ to: 2, kind: 'outdoor' }]],
  [
    2,
    [
      { to: 1, kind: 'outdoor' },
      { to: 3, kind: 'outdoor' },
      { to: 8, kind: 'warp' },
    ],
  ],
  [
    3,
    [
      { to: 2, kind: 'outdoor' },
      { to: 4, kind: 'outdoor' },
      { to: 17, kind: 'outdoor' },
      { to: 9, kind: 'warp' },
    ],
  ],
  [
    4,
    [
      { to: 3, kind: 'outdoor' },
      { to: 10, kind: 'warp' },
    ],
  ],
  [
    5,
    [
      { to: 6, kind: 'outdoor' },
      { to: 10, kind: 'warp' },
    ],
  ],
  [
    6,
    [
      { to: 5, kind: 'outdoor' },
      { to: 7, kind: 'outdoor' },
      { to: 11, kind: 'warp' },
      { to: 20, kind: 'warp' },
    ],
  ],
  [
    7,
    [
      { to: 6, kind: 'outdoor' },
      { to: 26, kind: 'outdoor' },
      { to: 12, kind: 'warp' },
    ],
  ],
  [8, [{ to: 2, kind: 'warp' }]],
  [
    9,
    [
      { to: 3, kind: 'warp' },
      { to: 13, kind: 'warp' },
    ],
  ],
  [
    10,
    [
      { to: 4, kind: 'warp' },
      { to: 5, kind: 'warp' },
      { to: 14, kind: 'warp' },
    ],
  ],
  [
    11,
    [
      { to: 6, kind: 'warp' },
      { to: 15, kind: 'warp' },
    ],
  ],
  [
    12,
    [
      { to: 7, kind: 'warp' },
      { to: 16, kind: 'warp' },
    ],
  ],
  [13, [{ to: 9, kind: 'warp' }]],
  [14, [{ to: 10, kind: 'warp' }]],
  [15, [{ to: 11, kind: 'warp' }]],
  [16, [{ to: 12, kind: 'warp' }]],
  [
    17,
    [
      { to: 3, kind: 'outdoor' },
      { to: 18, kind: 'warp' },
      { to: 19, kind: 'warp' },
    ],
  ],
  [18, [{ to: 17, kind: 'warp' }]],
  [19, [{ to: 17, kind: 'warp' }]],
  [
    20,
    [
      { to: 6, kind: 'warp' },
      { to: 21, kind: 'warp' },
    ],
  ],
  [
    21,
    [
      { to: 20, kind: 'warp' },
      { to: 22, kind: 'warp' },
    ],
  ],
  [
    22,
    [
      { to: 21, kind: 'warp' },
      { to: 23, kind: 'warp' },
    ],
  ],
  [
    23,
    [
      { to: 22, kind: 'warp' },
      { to: 24, kind: 'warp' },
    ],
  ],
  [
    24,
    [
      { to: 23, kind: 'warp' },
      { to: 25, kind: 'warp' },
    ],
  ],
  [25, [{ to: 24, kind: 'warp' }]],
  [
    26,
    [
      { to: 7, kind: 'outdoor' },
      { to: 27, kind: 'outdoor' },
    ],
  ],
  [
    27,
    [
      { to: 26, kind: 'outdoor' },
      { to: 28, kind: 'outdoor' },
    ],
  ],
  [
    28,
    [
      { to: 27, kind: 'outdoor' },
      { to: 29, kind: 'warp' },
    ],
  ],
  [
    29,
    [
      { to: 28, kind: 'warp' },
      { to: 30, kind: 'warp' },
    ],
  ],
  [
    30,
    [
      { to: 29, kind: 'warp' },
      { to: 31, kind: 'warp' },
    ],
  ],
  [
    31,
    [
      { to: 30, kind: 'warp' },
      { to: 32, kind: 'warp' },
    ],
  ],
  [
    32,
    [
      { to: 31, kind: 'warp' },
      { to: 33, kind: 'outdoor' },
    ],
  ],
  [
    33,
    [
      { to: 32, kind: 'outdoor' },
      { to: 34, kind: 'warp' },
    ],
  ],
  [
    34,
    [
      { to: 33, kind: 'warp' },
      { to: 35, kind: 'warp' },
    ],
  ],
  [
    35,
    [
      { to: 34, kind: 'warp' },
      { to: 36, kind: 'warp' },
    ],
  ],
  [
    36,
    [
      { to: 35, kind: 'warp' },
      { to: 37, kind: 'warp' },
    ],
  ],
  [37, [{ to: 36, kind: 'warp' }]],
])

export interface Act1GoalRunSummary {
  readonly cellId: string
  readonly goal: Act1CatalogCell['goal']
  readonly framesUsed: number
  readonly visitedLevels: readonly number[]
  readonly finalAreaId: number
  readonly questCheckpoints: number
  readonly notes: readonly string[]
}

const FINAL_CHECKPOINT_RESERVE_FRAMES = 6

/** Remaining frames before `driver.maxFrames - reserve`, clamped to `>= 0`. */
function budgetLeft(driver: BotDriver, reserve = FINAL_CHECKPOINT_RESERVE_FRAMES): number {
  const usableCeiling = Math.max(0, driver.maxFrames - reserve)
  return Math.max(0, usableCeiling - driver.frame)
}

/** Take a bounded sub-budget capped by both `want` and remaining frame budget. */
function capBudget(
  driver: BotDriver,
  want: number,
  reserve = FINAL_CHECKPOINT_RESERVE_FRAMES,
): number {
  return Math.min(Math.max(0, want | 0), budgetLeft(driver, reserve))
}

/** Step up to `frames` safely within `driver.maxFrames` without throwing watchdog errors. */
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

/**
 * Emit `C2S 0x40` (`RequestQuestLog`) safely only when at least 3 frames remain before
 * `driver.maxFrames`, preventing watchdog exceptions at cell end.
 */
function safeCheckpointQuestLog(driver: BotDriver, state: { questCheckpoints: number }): boolean {
  if (driver.frame + 3 > driver.maxFrames) return false
  driver.checkpointQuestLog()
  state.questCheckpoints += 1
  return true
}

/** Record current area in `visitedLevels` preserving visit order without duplicates. */
function recordVisitedLevel(visited: number[], areaId: number): void {
  const lvl = areaId | 0
  if (lvl > 0 && !visited.includes(lvl)) {
    visited.push(lvl)
  }
}

/**
 * Deterministically resolve learned combat & aura skills from `cell.expectedSkills` and
 * `primarySkillId` using pure read-only observation of `player.learnedSkills`.
 */
function resolveLearnedSkillPlan(
  driver: BotDriver,
  cell: Act1CatalogCell,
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

  return {
    primarySkillId: resolvedPrimary,
    offensiveSkills,
    auraSkills,
  }
}

/** Select a skill cleanly if sufficient frame budget remains. */
function safeSelectSkill(driver: BotDriver, hand: SkillHand, skillId: number): void {
  if (driver.frame + 2 > driver.maxFrames) return
  driver.selectSkill(hand, skillId)
}

/**
 * Briefly prime any learned right-hand aura (or primary combat skill) at cell start so
 * Paladin aura builds fight with active auras and record genuine `C2S 0x3C` selections.
 */
function primeInitialSkills(
  driver: BotDriver,
  plan: ReturnType<typeof resolveLearnedSkillPlan>,
): void {
  if (plan.auraSkills.length > 0) {
    safeSelectSkill(driver, 'right', plan.auraSkills[0]!)
  }
  if (plan.primarySkillId !== undefined) {
    const hand: SkillHand = LEFT_HAND_COMBAT_SKILL_IDS.has(plan.primarySkillId) ? 'left' : 'right'
    // Avoid overwriting an active right-hand aura if primary skill is left-hand melee.
    if (hand === 'left' || plan.auraSkills.length === 0) {
      safeSelectSkill(driver, hand, plan.primarySkillId)
    }
  }
}

/** Shortest deterministic BFS path across `ACT1_LEVEL_GRAPH` from `fromArea` to `toArea`. */
export function findAct1LevelPath(fromArea: number, toArea: number): readonly Act1LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: Act1LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT1_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: Act1LevelEdge[] = []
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

/** Return true when two `Room2` rectangles touch along an edge or corner (8-connected). */
function roomExRectsTouch(a: ObservedRoom2, b: ObservedRoom2): boolean {
  const ax0 = a.subX
  const ay0 = a.subY
  const ax1 = ax0 + a.subW
  const ay1 = ay0 + a.subH
  const bx0 = b.subX
  const by0 = b.subY
  const bx1 = bx0 + b.subW
  const by1 = by0 + b.subH
  return ax0 <= bx1 && bx0 <= ax1 && ay0 <= by1 && by0 <= ay1
}

/**
 * Deterministically navigate around U-bend cave/maze corridors until the destination `UNIT_TILE`
 * (`destLevelId`) loads in an active `Room1`. Walks strictly between currently loaded, A*-reachable
 * `Room2`s, prioritizing rooms bordering unpopulated `Room2`s closest to the warp `Room2`.
 */
function exploreMazeForWarp(
  driver: BotDriver,
  curLvl: number,
  destLevelId: number,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  const startFrame = driver.frame
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, startFrame + opts.maxFrames)
  const isWarpLoaded = (): boolean =>
    readActiveUnits(driver.adapter).warps.some(
      (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
    )
  if (isWarpLoaded()) return true

  const initRooms = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = initRooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  const wx = warpRoom !== undefined ? warpRoom.subX + (warpRoom.subW >> 1) : driver.observePlayer().x
  const wy = warpRoom !== undefined ? warpRoom.subY + (warpRoom.subH >> 1) : driver.observePlayer().y

  const visitedRooms = new Set<number>()
  for (let step = 0; step < 48 && driver.frame < endFrame; step++) {
    if (isWarpLoaded()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== curLvl) break
    const grid = readLoadedCollisionGrid(driver.adapter)
    const rooms = readGeneratedLevelRooms(driver.adapter, curLvl)
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)

    const candidates: Array<{
      readonly r: ObservedRoom2
      readonly pt: ObservedPoint
      readonly bordersUnpop: boolean
      readonly distWarp: number
      readonly distPlr: number
    }> = []

    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i]!
      if (visitedRooms.has(r.roomExPtr)) continue
      if (r.room1Ptr === 0) continue
      let bestPt: ObservedPoint | null = null
      let bestDist = Number.MAX_SAFE_INTEGER
      const cx = r.subX + (r.subW >> 1)
      const cy = r.subY + (r.subH >> 1)
      for (let y = r.subY + 4; y < r.subY + r.subH - 4; y += 4) {
        for (let x = r.subX + 4; x < r.subX + r.subW - 4; x += 4) {
          if (grid.isWalkable(x, y)) {
            const d = distSq(x, y, cx, cy)
            if (d < bestDist) {
              bestDist = d
              bestPt = { x, y }
            }
          }
        }
      }
      if (bestPt === null) {
        visitedRooms.add(r.roomExPtr)
        continue
      }
      const path = findPath(grid, { x: plr.x, y: plr.y }, bestPt, {
        arrivalRadius: 4,
        maxNodes: 8000,
        closedDoors,
        allowClosedDoors: true,
      })
      if (!path.reachedGoal) continue
      const bordersUnpop = rooms.some((o) => !o.isPopulated && roomExRectsTouch(r, o))
      candidates.push({
        r,
        pt: bestPt,
        bordersUnpop,
        distWarp: distSq(bestPt.x, bestPt.y, wx, wy),
        distPlr: distSq(bestPt.x, bestPt.y, plr.x, plr.y),
      })
    }

    if (candidates.length === 0) break
    candidates.sort((a, b) => {
      if (a.bordersUnpop !== b.bordersUnpop) return a.bordersUnpop ? -1 : 1
      return (
        a.distWarp - b.distWarp ||
        a.distPlr - b.distPlr ||
        a.r.subY - b.r.subY ||
        a.r.subX - b.r.subX
      )
    })

    const pick = candidates[0]!
    const hopBudget = Math.min(260, Math.max(0, endFrame - driver.frame))
    if (hopBudget <= 0) break
    const res = driver.walkTo(pick.pt.x, pick.pt.y, {
      arrivalRadius: 6,
      maxFrames: hopBudget,
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId,
      stopWhen: isWarpLoaded,
    })
    const pAfter = driver.observePlayer()
    const inside =
      pAfter.x >= pick.r.subX &&
      pAfter.x < pick.r.subX + pick.r.subW &&
      pAfter.y >= pick.r.subY &&
      pAfter.y < pick.r.subY + pick.r.subH
    if (res.reached || inside || res.framesUsed >= Math.min(240, hopBudget)) {
      visitedRooms.add(pick.r.roomExPtr)
    }
  }

  return isWarpLoaded()
}

/**
 * Navigate deterministically from `driver.currentAreaId` to `destAreaId` using unlocked waypoints
 * when faster (from town or waypoint levels) and `ACT1_LEVEL_GRAPH` outdoor/warp steps otherwise.
 */
function navigateAct1ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 750
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct waypoint jump if we are currently on a waypoint level and destination WP is unlocked.
  if (
    ACT1_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    ACT1_WAYPOINT_LEVEL_SET.has(target) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    const jumped = driver.useWaypoint(target, {
      maxFrames: capBudget(driver, Math.max(stepCap, 500), reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === target) return true
  }

  // If we are in Rogue Encampment (L1) and destination is reached more quickly via an unlocked
  // waypoint (e.g., target L17 via L3 Cold Plains WP, target L28 via L27 Outer Cloister WP),
  // compute shortest waypoint shortcut first.
  const directPath = findAct1LevelPath(driver.currentAreaId, target)
  let chosenPath = directPath
  if (ACT1_WAYPOINT_LEVEL_SET.has(driver.currentAreaId)) {
    let bestWp: number | null = null
    let bestLen = directPath !== null ? directPath.length : Number.MAX_SAFE_INTEGER
    const wpCandidates = [3, 4, 5, 6, 27, 29, 32, 35]
    for (let i = 0; i < wpCandidates.length; i++) {
      const wpArea = wpCandidates[i]!
      if (wpArea === driver.currentAreaId) continue
      if (!isPlayerWaypointUnlocked(driver.adapter, wpArea)) continue
      const tail = findAct1LevelPath(wpArea, target)
      if (tail !== null && tail.length + 1 < bestLen) {
        bestLen = tail.length + 1
        bestWp = wpArea
        chosenPath = tail
      }
    }
    if (bestWp !== null && budgetLeft(driver, reserve) > 0) {
      const jumped = driver.useWaypoint(bestWp, {
        maxFrames: capBudget(driver, Math.max(stepCap, 500), reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!jumped) {
        chosenPath = findAct1LevelPath(driver.currentAreaId, target)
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
      moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
        maxFrames: edgeBudget,
        penetrateSubtiles: 10,
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    } else {
      const warpAlreadyLoaded = readActiveUnits(driver.adapter).warps.some(
        (w) => w.levelId === driver.currentAreaId && w.destLevelId === edge.to,
      )
      const firstWarpBudget = warpAlreadyLoaded ? edgeBudget : Math.min(edgeBudget, 350)
      moved = driver.enterWarp({ destLevelId: edge.to }, { maxFrames: firstWarpBudget })
    }
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!moved || driver.currentAreaId !== edge.to) {
      // If a warp Room2 wasn't directly reachable via straight-line walk (e.g., U-bend cave/maze
      // corridor), traverse reachable loaded rooms along unpopulated borders toward the warp Room2
      // until the destination `UNIT_TILE` loads in an active `Room1`, then enter the warp.
      if (edge.kind === 'warp' && budgetLeft(driver, reserve) > 40) {
        const curLvl = driver.currentAreaId
        const warpSearchBudget = capBudget(driver, Math.max(2400, stepCap), reserve)
        exploreMazeForWarp(driver, curLvl, edge.to, {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
          maxFrames: warpSearchBudget,
        })
        if (budgetLeft(driver, reserve) > 20) {
          moved = driver.enterWarp(
            { destLevelId: edge.to },
            { maxFrames: capBudget(driver, Math.max(500, stepCap), reserve) },
          )
          recordVisitedLevel(visited, driver.currentAreaId)
        }
      }
      if (!moved || driver.currentAreaId !== edge.to) {
        return false
      }
    }
  }

  return driver.currentAreaId === target
}

/**
 * Return cleanly to L1 Rogue Encampment via:
 * 1. Existing portal to L1 in the current area (e.g., Andariel's death portal),
 * 2. Current level's waypoint (`useWaypoint(1)`) if on an Act 1 waypoint level,
 * 3. Direct outdoor walk back to L1 if in L2 Blood Moor (adjacent to town),
 * 4. Casting a Town Portal scroll/tome (`tsc` / `tbk`) from inventory when deep in a dungeon,
 * 5. Walking back along `ACT1_LEVEL_GRAPH` (stopping at the first waypoint level if faster).
 */
function returnToRogueEncampment(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === 1) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // 1. Existing town portal in current level.
  const units = readActiveUnits(driver.adapter)
  const existingTp = units.objects.find(
    (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 1,
  )
  if (existingTp !== undefined) {
    const ok = driver.enterPortal(existingTp.unitId, {
      maxFrames: capBudget(driver, 250, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (ok && driver.currentAreaId === 1) return true
  }

  // 2. If in L38 Tristram, step through the red portal back to L4 Stony Field first.
  if (driver.currentAreaId === 38 && budgetLeft(driver, reserve) > 20) {
    const redPortal = readActiveUnits(driver.adapter).objects.find(
      (o) => o.isPortal && o.levelId === 38 && o.portalDestLevelId === 4,
    )
    if (redPortal !== undefined) {
      driver.enterPortal(redPortal.unitId, {
        maxFrames: capBudget(driver, 300, reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
    }
  }

  // 3. Current level waypoint -> L1 Rogue Encampment (avoids spending finite TP scrolls).
  if (
    driver.currentAreaId !== 1 &&
    ACT1_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    isPlayerWaypointUnlocked(driver.adapter, 1) &&
    budgetLeft(driver, reserve) > 20
  ) {
    const jumped = driver.useWaypoint(1, {
      maxFrames: capBudget(driver, 550, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === 1) return true
  }

  // 4. Directly adjacent to town (L2 Blood Moor): walk straight back on foot into L1.
  if (driver.currentAreaId === 2 && budgetLeft(driver, reserve) > 20) {
    const walkedHome = navigateAct1ToLevel(driver, 1, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
    })
    if (walkedHome) return true
  }

  // 5. Deep in a non-waypoint dungeon: use inventory Town Portal scroll (`tsc`) or tome (`tbk`).
  if (driver.currentAreaId !== 1 && budgetLeft(driver, reserve) > 30) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpItem !== undefined) {
      if (driver.useInventoryItem(tpItem.unitId)) {
        safeStepFrames(
          driver,
          12,
          () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 1,
            ),
          reserve,
        )
        const spawnedTp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 1,
        )
        if (spawnedTp !== undefined && budgetLeft(driver, reserve) > 10) {
          const entered = driver.enterPortal(spawnedTp.unitId, {
            maxFrames: capBudget(driver, 180, reserve),
          })
          recordVisitedLevel(visited, driver.currentAreaId)
          if (entered && driver.currentAreaId === 1) return true
        }
      }
    }
  }

  // 6. Walk back via `ACT1_LEVEL_GRAPH` (preferring nearest waypoint level to jump home if shorter).
  if (driver.currentAreaId !== 1 && budgetLeft(driver, reserve) > 20) {
    const directHome = findAct1LevelPath(driver.currentAreaId, 1)
    let nearestWp: number | null = null
    let nearestWpLen = directHome !== null ? directHome.length : Number.MAX_SAFE_INTEGER
    const wpCandidates = [3, 4, 5, 6, 27, 29, 32, 35]
    for (let i = 0; i < wpCandidates.length; i++) {
      const wpArea = wpCandidates[i]!
      if (wpArea === driver.currentAreaId) continue
      const p = findAct1LevelPath(driver.currentAreaId, wpArea)
      if (p !== null && p.length + 1 < nearestWpLen) {
        nearestWpLen = p.length + 1
        nearestWp = wpArea
      }
    }

    if (nearestWp !== null && isPlayerWaypointUnlocked(driver.adapter, 1)) {
      if (
        navigateAct1ToLevel(driver, nearestWp, visited, {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
        })
      ) {
        const jumped = driver.useWaypoint(1, {
          maxFrames: capBudget(driver, 550, reserve),
        })
        recordVisitedLevel(visited, driver.currentAreaId)
        if (jumped && driver.currentAreaId === 1) return true
      }
    }

    return navigateAct1ToLevel(driver, 1, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
    })
  }

  return driver.currentAreaId === 1
}

/** Locate a preset object (`unitType = 2`, `classId`) in the current level's `Room2`s. */
function findRoom2ObjectPresetPos(driver: BotDriver, levelId: number, classId: number): ObservedPoint | null {
  const room2s = readGeneratedLevelRooms(driver.adapter, levelId)
  for (let i = 0; i < room2s.length; i++) {
    const pre = room2s[i]!.presets.find((p) => p.unitType === 2 && p.classId === classId)
    if (pre !== undefined) {
      return { x: pre.x, y: pre.y }
    }
  }
  return null
}

/** Locate the center of an already-generated `DRLGTYPE_PRESET` Room2 by `LvlPrest.txt` `Def` ID. */
function findRoom2LevelPresetCenter(
  driver: BotDriver,
  levelId: number,
  levelPresetId: number,
): ObservedPoint | null {
  const room2s = readGeneratedLevelRooms(driver.adapter, levelId)
  for (let i = 0; i < room2s.length; i++) {
    const rm = room2s[i]!
    if (rm.levelPresetId === levelPresetId) {
      return { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
    }
  }
  return null
}

/** Locate a specific monster (`classId`) via active units or Room2 exploration, then kill it. */
function locateAndKillMonsterByClass(
  driver: BotDriver,
  bossClassId: number,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 1600
  const startFrame = driver.frame
  const levelId = driver.currentAreaId

  const findAliveBoss = (): ObservedMonster | undefined => {
    const units = readActiveUnits(driver.adapter)
    return units.monsters.find(
      (m) => m.levelId === levelId && m.classId === bossClassId && m.isHostile && !m.isDead,
    )
  }

  const findDeadBoss = (): ObservedMonster | undefined => {
    const units = readActiveUnits(driver.adapter)
    return units.monsters.find(
      (m) => m.levelId === levelId && m.classId === bossClassId && m.isDead,
    )
  }

  // If boss isn't active yet, check Room2 presets (`unitType = 1`) first.
  if (findAliveBoss() === undefined && findDeadBoss() === undefined) {
    const room2s = readGeneratedLevelRooms(driver.adapter, levelId)
    for (let i = 0; i < room2s.length; i++) {
      const pre = room2s[i]!.presets.find((p) => p.unitType === 1 && p.classId === bossClassId)
      if (pre !== undefined && budgetLeft(driver, reserve) > 0) {
        driver.walkTo(pre.x, pre.y, {
          arrivalRadius: 8,
          maxFrames: capBudget(driver, Math.min(450, maxFrames), reserve),
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
          stopWhen: () => findAliveBoss() !== undefined || findDeadBoss() !== undefined,
        })
        break
      }
    }
  }

  // If still not found, sweep generated Room2s deterministically until boss appears.
  if (
    findAliveBoss() === undefined &&
    findDeadBoss() === undefined &&
    driver.frame - startFrame < maxFrames &&
    budgetLeft(driver, reserve) > 0
  ) {
    const rem = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    driver.exploreCurrentLevel({
      maxFrames: rem,
      engageMonsters: true,
      primarySkillId: opts.primarySkillId,
      stopWhen: () => findAliveBoss() !== undefined || findDeadBoss() !== undefined,
    })
  }

  // Engage the boss until dead or budget exhausted (explicit iteration cap + frame-advance guard).
  let engageIter = 0
  while (
    engageIter++ < 32 &&
    driver.frame - startFrame < maxFrames &&
    budgetLeft(driver, reserve) > 0
  ) {
    const boss = findAliveBoss()
    if (boss === undefined) {
      return findDeadBoss() !== undefined
    }
    const rem = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    if (rem <= 0) break
    const frameBefore = driver.frame
    const plr = driver.observePlayer()
    if (chebyshevDist(plr.x, plr.y, boss.x, boss.y) > 14) {
      driver.walkTo(boss.x, boss.y, {
        arrivalRadius: 10,
        maxFrames: Math.min(250, rem),
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
        stopWhen: () => {
          const curBoss = findAliveBoss()
          if (curBoss === undefined) return true
          const pNow = driver.observePlayer()
          return chebyshevDist(pNow.x, pNow.y, curBoss.x, curBoss.y) <= 10
        },
      })
    }
    const remEngage = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    if (remEngage > 0 && findAliveBoss() !== undefined) {
      driver.engageMonsters({
        skillId: opts.primarySkillId,
        levelId,
        targetClassIds: [bossClassId],
        searchRadius: 80,
        maxFrames: Math.min(300, remEngage),
        stopWhen: () => findAliveBoss() === undefined,
      })
    }
    if (driver.frame === frameBefore) break
  }

  return findAliveBoss() === undefined && findDeadBoss() !== undefined
}

/**
 * Locate an object by `classId` in the current level (via active units, Room2 presets, or room
 * sweep), clear immediate nearby hostiles if requested, and operate it via `C2S 0x13`.
 */
function locateAndOperateQuestObject(
  driver: BotDriver,
  objectClassId: number,
  opts: {
    readonly clearNearbyMonsters?: boolean | undefined
    readonly primarySkillId?: number | undefined
    readonly waitForMode?: number | undefined
    readonly levelPresetId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): ObservedObject | null {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 900
  const startFrame = driver.frame
  const levelId = driver.currentAreaId

  const findObj = (): ObservedObject | undefined => {
    const units = readActiveUnits(driver.adapter)
    return units.objects.find((o) => o.levelId === levelId && o.classId === objectClassId)
  }

  if (findObj() === undefined) {
    const prePos =
      findRoom2ObjectPresetPos(driver, levelId, objectClassId) ??
      (opts.levelPresetId !== undefined
        ? findRoom2LevelPresetCenter(driver, levelId, opts.levelPresetId)
        : null)
    if (prePos !== null && budgetLeft(driver, reserve) > 0) {
      driver.walkTo(prePos.x, prePos.y, {
        arrivalRadius: 6,
        maxFrames: capBudget(driver, Math.min(550, maxFrames), reserve),
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
        stopWhen: () => findObj() !== undefined,
      })
    }
  }

  if (findObj() === undefined && driver.frame - startFrame < maxFrames && budgetLeft(driver, reserve) > 0) {
    const rem = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    driver.exploreCurrentLevel({
      maxFrames: rem,
      engageMonsters: true,
      primarySkillId: opts.primarySkillId,
      stopWhen: () => findObj() !== undefined,
    })
  }

  const obj = findObj()
  if (obj === undefined || budgetLeft(driver, reserve) <= 0) return null

  if (opts.clearNearbyMonsters === true) {
    const plr = driver.observePlayer()
    if (chebyshevDist(plr.x, plr.y, obj.x, obj.y) > 12) {
      driver.walkTo(obj.x, obj.y, {
        arrivalRadius: 10,
        maxFrames: capBudget(driver, 200, reserve),
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    }
    if (budgetLeft(driver, reserve) > 30) {
      driver.engageMonsters({
        skillId: opts.primarySkillId,
        levelId,
        searchRadius: 16,
        maxFrames: capBudget(driver, 180, reserve),
      })
    }
  }

  if (budgetLeft(driver, reserve) <= 0) return obj
  driver.operateObject(
    { unitId: obj.unitId },
    {
      maxFrames: capBudget(driver, 250, reserve),
      ...(opts.waitForMode !== undefined ? { waitForMode: opts.waitForMode } : {}),
    },
  )
  return findObj() ?? obj
}

/**
 * Goal 1: `visit-and-clear-levels`.
 * Optional start waypoint -> traverse every level in `cell.targetLevels` -> clear configured
 * rooms/monsters rotating learned skills from `cell.expectedSkills` -> optional return to town.
 */
function runVisitAndClearLevels(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as VisitAndClearLevelsParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  if (params.startWaypointAreaId !== undefined && driver.currentAreaId !== params.startWaypointAreaId) {
    const jumped = driver.useWaypoint(params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 550),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) {
      notes.push(`waypoint-jump-failed:${String(params.startWaypointAreaId)}`)
    }
  }

  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 2
  const reserveForTownReturn = params.returnToTown === true ? 320 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 1)
  const navTargets = combatTargets.length > 0 ? combatTargets : cell.targetLevels
  let skillCursor = 0

  for (let i = 0; i < navTargets.length && budgetLeft(driver, reserveForTownReturn) > 20; i++) {
    const targetLvl = navTargets[i]!
    const levelsRemaining = navTargets.length - i
    const arrived = navigateAct1ToLevel(driver, targetLvl, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTownReturn,
      stepMaxFrames: Math.max(250, Math.floor(budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining))),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== targetLvl) {
      notes.push(`level-not-reached:${String(targetLvl)}`)
      continue
    }

    if (targetLvl === 1) continue

    const perLevelBudget = Math.floor(
      budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining),
    )
    const levelEndFrame = Math.min(driver.maxFrames - reserveForTownReturn, driver.frame + perLevelBudget)

    // Clear `roomsPerLevel` populated rooms (and advance to another room between clears so we
    // encounter multiple monster packs & exercise all learned expected skills).
    for (let r = 0; r < roomsPerLevel && driver.frame < levelEndFrame; r++) {
      const remForRoom = Math.max(0, levelEndFrame - driver.frame)
      if (remForRoom <= 10) break

      // Rotate learned right-hand aura (if multiple) and learned offensive skills across rooms.
      if (skillPlan.auraSkills.length > 1) {
        const auraId = skillPlan.auraSkills[r % skillPlan.auraSkills.length]!
        safeSelectSkill(driver, 'right', auraId)
      }
      const chosenSkill =
        skillPlan.offensiveSkills.length > 0
          ? skillPlan.offensiveSkills[skillCursor++ % skillPlan.offensiveSkills.length]!
          : skillPlan.primarySkillId
      const chosenHand: SkillHand | undefined =
        chosenSkill !== undefined && LEFT_HAND_COMBAT_SKILL_IDS.has(chosenSkill)
          ? 'left'
          : chosenSkill !== undefined
            ? 'right'
            : undefined

      const clearRes = driver.clearRoom({
        skillId: chosenSkill,
        hand: chosenHand,
        levelId: targetLvl,
        maxFrames: Math.min(Math.floor(remForRoom / Math.max(1, roomsPerLevel - r)) + 40, remForRoom),
        findPopulatedRoomIfEmpty: true,
      })

      // If this room cleared cleanly and more rooms remain, step toward an unvisited distant Room2
      // so the next `clearRoom` activates fresh monster spawns in the level.
      if (r + 1 < roomsPerLevel && driver.frame < levelEndFrame - 30) {
        const plr = driver.observePlayer()
        const room2s = readGeneratedLevelRooms(driver.adapter, targetLvl)
        const distantRooms = room2s
          .filter((rm) => {
            const cx = rm.subX + (rm.subW >> 1)
            const cy = rm.subY + (rm.subH >> 1)
            return distSq(plr.x, plr.y, cx, cy) >= 22 * 22
          })
          .sort((a, b) => {
            const ad = distSq(plr.x, plr.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1))
            const bd = distSq(plr.x, plr.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1))
            return ad - bd || a.subY - b.subY || a.subX - b.subX
          })
        if (distantRooms.length > 0 && clearRes.remainingCount === 0) {
          const nextRm = distantRooms[r % distantRooms.length]!
          driver.walkTo(nextRm.subX + (nextRm.subW >> 1), nextRm.subY + (nextRm.subH >> 1), {
            arrivalRadius: 8,
            maxFrames: Math.min(120, Math.max(0, levelEndFrame - driver.frame)),
            engageBlockingMonsters: false,
            stopWhen: () =>
              readActiveUnits(driver.adapter).monsters.some(
                (m) => m.levelId === targetLvl && m.isHostile && chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, m.x, m.y) <= 18,
              ),
          })
        }
      }
    }

    // If this level hosts a canonical Act 1 preset boss listed in `cell.expectedMonsters`
    // (e.g., SuperUnique Bone Ash `276` in L33 Cathedral), locate and kill it cleanly before
    // advancing to the next level so its combat AI and death effects are differential-tested.
    const presetBossId = ACT1_PRESET_BOSS_BY_LEVEL.get(targetLvl)
    if (
      presetBossId !== undefined &&
      cell.expectedMonsters.includes(presetBossId) &&
      driver.frame < levelEndFrame - 20
    ) {
      const bossSkill =
        skillPlan.offensiveSkills.find((sk) => sk === 47) ??
        skillPlan.primarySkillId
      locateAndKillMonsterByClass(driver, presetBossId, {
        primarySkillId: bossSkill,
        reserveFrames: reserveForTownReturn,
        maxFrames: Math.max(0, levelEndFrame - driver.frame),
      })
    }
  }

  if (params.returnToTown === true && driver.currentAreaId !== 1) {
    const back = returnToRogueEncampment(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    })
    if (!back) {
      notes.push('return-to-town-incomplete')
    }
  }
  void state
}

/**
 * Goal 2: `quest-a1q1-den-of-evil`.
 * L1 Rogue Encampment -> L2 Blood Moor -> L8 Den of Evil -> clear all monsters until A1Q1
 * reward-pending (`word 1 & 0x0002`) -> return to L1 -> Akara (`148`, scroll `0x4C`).
 */
function runQuestA1Q1DenOfEvil(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q1Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const returnReserve = params.claimAkaraReward !== false ? 320 : FINAL_CHECKPOINT_RESERVE_FRAMES

  if (
    !navigateAct1ToLevel(driver, 8, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 700,
    })
  ) {
    notes.push('failed-to-enter-den-of-evil')
    return
  }

  safeCheckpointQuestLog(driver, state)

  const isDenCleared = (): boolean => (readPlayerQuestWord(driver.adapter, 1) & 0x0003) !== 0
  const RESURRECTOR_CLASS_IDS: readonly number[] = [58, 59, 60, 61, 62]
  const cleanupSkillId =
    skillPlan.offensiveSkills.includes(47)
      ? 47
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId
  const denSkillRotation: number[] =
    skillPlan.offensiveSkills.length > 0
      ? [
          ...skillPlan.offensiveSkills,
          ...(cleanupSkillId !== undefined
            ? [cleanupSkillId, cleanupSkillId, cleanupSkillId, cleanupSkillId, cleanupSkillId]
            : []),
        ]
      : skillPlan.primarySkillId !== undefined
        ? [skillPlan.primarySkillId]
        : []

  // Sweep all generated rooms in L8 Den of Evil (preferring unpopulated rooms first and
  // persisting visited Room2s across sub-passes) and engage every hostile monster until A1Q1
  // sets bit 1 (`QFLAG_REWARDPENDING`) or bit 0 (`QFLAG_REWARDGRANTED`).
  const visitedDenRooms = new Set<number>()
  let pass = 0
  while (!isDenCleared() && budgetLeft(driver, returnReserve) > 25 && pass < 6) {
    pass++
    driver.exploreCurrentLevel({
      maxFrames: capBudget(driver, 2800, returnReserve),
      engageMonsters: true,
      primarySkillId: cleanupSkillId,
      skillRotation: denSkillRotation,
      visitedRoomExPtrs: visitedDenRooms,
      preferUnpopulated: true,
      engageSearchRadius: 56,
      engageMaxFrames: 450,
      walkMaxFramesPerRoom: 95,
      priorityClassIds: RESURRECTOR_CLASS_IDS,
      stopWhen: isDenCleared,
    })
    if (isDenCleared()) break

    // Sweep any remaining live hostiles in active rooms.
    const remHostiles = readActiveUnits(driver.adapter).monsters.filter(
      (m) => m.levelId === 8 && m.isHostile,
    )
    if (remHostiles.length > 0 && budgetLeft(driver, returnReserve) > 20) {
      driver.engageMonsters({
        skillId: cleanupSkillId,
        levelId: 8,
        searchRadius: 120,
        priorityClassIds: RESURRECTOR_CLASS_IDS,
        maxFrames: capBudget(driver, 350, returnReserve),
        stopWhen: isDenCleared,
      })
    }
    if (isDenCleared()) break

    // If all rooms were visited once yet Den is not cleared, re-open any unpopulated Room2s
    // (or reset visitedDenRooms so deactivated rooms with stragglers reactivate on the next pass).
    const room2s = readGeneratedLevelRooms(driver.adapter, 8)
    let reopened = false
    for (let i = 0; i < room2s.length; i++) {
      const r = room2s[i]!
      if (!r.isPopulated) {
        visitedDenRooms.delete(r.roomExPtr)
        reopened = true
      }
    }
    if (!reopened && visitedDenRooms.size >= room2s.length) {
      visitedDenRooms.clear()
    }
    // Give the periodic Den-clear quest timer a few frames to fire once 0 hostiles remain.
    if (!isDenCleared()) {
      safeStepFrames(driver, 15, isDenCleared, returnReserve)
    }
  }

  // Wait briefly for the Den-clear celebration / quest flag sync (`0x2002`) before checkpointing.
  if (isDenCleared()) {
    safeStepFrames(
      driver,
      25,
      () => (readPlayerQuestWord(driver.adapter, 1) & 0x2002) === 0x2002,
      returnReserve,
    )
  }

  safeCheckpointQuestLog(driver, state)

  if (params.claimAkaraReward !== false) {
    const backHome = returnToRogueEncampment(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 120,
    })
    if (backHome && driver.currentAreaId === 1) {
      driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.AKARA, {
        scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q1_AKARA_REWARD],
        maxFrames: capBudget(driver, 250),
      })
    } else {
      notes.push('a1q1-failed-return-for-akara')
    }
  }
}

/**
 * Goal 3: `quest-a1q2-blood-raven`.
 * WP to L3 Cold Plains -> navigate outdoor to L17 Burial Grounds -> kill Blood Raven (`267`) ->
 * return to L1 -> talk to Kashya (`150`, scroll `0x5C`).
 */
function runQuestA1Q2BloodRaven(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q2Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimKashyaReward !== false ? 550 : FINAL_CHECKPOINT_RESERVE_FRAMES

  const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 3
  if (driver.currentAreaId !== startWp && isPlayerWaypointUnlocked(driver.adapter, startWp)) {
    driver.useWaypoint(startWp, { maxFrames: capBudget(driver, 550, returnReserve) })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  if (
    !navigateAct1ToLevel(driver, 17, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 1200,
    })
  ) {
    notes.push('failed-to-enter-burial-grounds')
    return
  }

  safeCheckpointQuestLog(driver, state)

  const isBloodRavenDone = (): boolean => (readPlayerQuestWord(driver.adapter, 2) & 0x0003) !== 0
  locateAndKillMonsterByClass(driver, ACT1_NPC_AND_BOSS_IDS.BLOOD_RAVEN, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: returnReserve,
    maxFrames: capBudget(driver, 1800, returnReserve),
  })

  // Wait for Blood Raven's lightning death animation to set word 2 bit 1 | bit 13 (`0x2002`).
  if ((readPlayerQuestWord(driver.adapter, 2) & 0x2002) !== 0x2002) {
    safeStepFrames(
      driver,
      75,
      () => (readPlayerQuestWord(driver.adapter, 2) & 0x2002) === 0x2002,
      returnReserve,
    )
  }
  void isBloodRavenDone
  safeCheckpointQuestLog(driver, state)

  if (params.claimKashyaReward !== false) {
    const backHome = returnToRogueEncampment(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 120,
    })
    if (backHome && driver.currentAreaId === 1) {
      driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.KASHYA, {
        scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q2_KASHYA_REWARD],
        maxFrames: capBudget(driver, 250),
      })
    } else {
      notes.push('a1q2-failed-return-for-kashya')
    }
  }
}

/**
 * Goal 4: `quest-a1q3-search-for-cain`.
 * WP to L5 Dark Wood -> Tree of Inifuss (`30`) -> pickup `'bks'` -> L1 Akara (`148`, `0x70`) ->
 * WP to L4 Stony Field -> activate all 5 Cairn Stones (`17..21`) -> wait for red portal (`60->38`) ->
 * enter L38 Tristram -> Cain's Gibbet (`26`) + engage Griswold (`365`) -> L1 -> Akara (`0x76`) &
 * Town Cain (`265`, `0x7D`).
 */
function runQuestA1Q3SearchForCain(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q3Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const hasInvCode = (code: string): boolean =>
    readPlayerInventoryItems(driver.adapter).some((it) => it.code === code)

  // Stage 1: L5 Dark Wood -> Tree of Inifuss -> Scroll of Inifuss (`bks`).
  const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 5
  if (!hasInvCode('bks') && !hasInvCode('bkd')) {
    if (driver.currentAreaId !== startWp && isPlayerWaypointUnlocked(driver.adapter, startWp)) {
      driver.useWaypoint(startWp, { maxFrames: capBudget(driver, 550, 1500) })
      recordVisitedLevel(visited, driver.currentAreaId)
    }
    if (driver.currentAreaId !== 5) {
      navigateAct1ToLevel(driver, 5, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 1500,
      })
    }

    if (driver.currentAreaId === 5) {
      locateAndOperateQuestObject(driver, ACT1_QUEST_OBJECT_IDS.INIFUSS_TREE, {
        clearNearbyMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
        levelPresetId: ACT1_QUEST_LVL_PREST_IDS.INIFUSS_TREE,
        reserveFrames: 1400,
        maxFrames: 900,
      })
      safeStepFrames(
        driver,
        25,
        () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'bks'),
        1300,
      )
      driver.pickupGroundItem('bks', { maxFrames: capBudget(driver, 200, 1200) })
      safeCheckpointQuestLog(driver, state)
    } else {
      notes.push('a1q3-failed-reach-dark-wood')
    }
  }

  // Stage 2: Return to L1 and have Akara decode `bks` -> `bkd` (`C2S 0x31` `0x70`).
  if (hasInvCode('bks') && !hasInvCode('bkd')) {
    if (
      returnToRogueEncampment(driver, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 1100,
      })
    ) {
      driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.AKARA, {
        scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q3_AKARA_DECODE],
        maxFrames: capBudget(driver, 360, 1000),
      })
      safeCheckpointQuestLog(driver, state)
    } else {
      notes.push('a1q3-failed-return-for-decode')
    }
  }

  // Stage 3: WP to L4 Stony Field -> activate all 5 Cairn Stones (`17..21`) -> wait for red portal.
  if (driver.currentAreaId !== 4 && driver.currentAreaId !== 38) {
    navigateAct1ToLevel(driver, 4, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 850,
      stepMaxFrames: 650,
    })
  }

  if (driver.currentAreaId === 4) {
    const findTristramPortal = (): ObservedObject | undefined =>
      readActiveUnits(driver.adapter).objects.find(
        (o) => o.isPortal && o.levelId === 4 && o.portalDestLevelId === 38,
      )

    if (findTristramPortal() === undefined) {
      // Walk to the Cairn Stones cluster (using StoneAlpha preset `17`, LvlPrest `160`, or exploring L4).
      const stonePos =
        findRoom2ObjectPresetPos(driver, 4, ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_ALPHA) ??
        findRoom2LevelPresetCenter(driver, 4, ACT1_QUEST_LVL_PREST_IDS.CAIRN_STONES)
      if (stonePos !== null) {
        driver.walkTo(stonePos.x, stonePos.y, {
          arrivalRadius: 8,
          maxFrames: capBudget(driver, 550, 750),
          engageBlockingMonsters: true,
          primarySkillId: skillPlan.primarySkillId,
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.levelId === 4 && o.classId === ACT1_QUEST_OBJECT_IDS.CAIRN_STONE_ALPHA,
            ),
        })
      } else {
        driver.exploreCurrentLevel({
          maxFrames: capBudget(driver, 550, 750),
          engageMonsters: true,
          primarySkillId: skillPlan.primarySkillId,
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.levelId === 4 && ACT1_CAIRN_STONE_IDS.includes(o.classId),
            ),
        })
      }

      // Clear Rakanishu & nearby guards around the Cairn Stones so clicks aren't blocked.
      if (budgetLeft(driver, 650) > 40) {
        driver.engageMonsters({
          skillId: skillPlan.primarySkillId,
          levelId: 4,
          searchRadius: 16,
          maxFrames: capBudget(driver, 220, 650),
        })
      }

      // Activate all 5 Cairn Stones (`17..21`) in deterministic rounds. Per `0x6FC864F0`,
      // clicking an out-of-order stone is a safe no-op, while clicking the next required stone
      // transitions its `animMode` from `0 -> 1`. At most 5 rounds (<= 15 clicks total) light all 5.
      for (let round = 0; round < 5 && budgetLeft(driver, 550) > 20; round++) {
        if (findTristramPortal() !== undefined) break
        const unlitStones = readActiveUnits(driver.adapter).objects.filter(
          (o) => o.levelId === 4 && ACT1_CAIRN_STONE_IDS.includes(o.classId) && o.animMode === 0,
        )
        if (unlitStones.length === 0) break
        unlitStones.sort((a, b) => a.classId - b.classId || a.unitId - b.unitId)
        for (let s = 0; s < unlitStones.length && budgetLeft(driver, 550) > 10; s++) {
          const stone = unlitStones[s]!
          driver.operateObject(
            { unitId: stone.unitId },
            { maxFrames: capBudget(driver, 80, 550) },
          )
        }
      }

      // Wait for the Cairn Stone lightning sequence to spawn the red portal (`portalDestLevelId=38`).
      safeStepFrames(driver, 220, () => findTristramPortal() !== undefined, 450)
      safeCheckpointQuestLog(driver, state)
    }

    const portal = findTristramPortal()
    if (portal !== undefined && budgetLeft(driver, 350) > 20) {
      driver.enterPortal(portal.unitId, { maxFrames: capBudget(driver, 220, 350) })
      recordVisitedLevel(visited, driver.currentAreaId)
    } else {
      notes.push('a1q3-tristram-portal-not-found')
    }
  }

  // Stage 4: L38 Tristram -> operate Cain's Gibbet (`26`) + engage Griswold (`365`).
  if (driver.currentAreaId === 38) {
    const isCainRescued = (): boolean => (readPlayerQuestWord(driver.adapter, 4) & 0x0003) !== 0

    locateAndOperateQuestObject(driver, ACT1_QUEST_OBJECT_IDS.CAIN_GIBBET, {
      clearNearbyMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 320,
      maxFrames: 600,
    })

    // Engage Griswold (hcIdx=365) if nearby while Cain's rescue portal timer ticks (~60 frames).
    if (budgetLeft(driver, 300) > 40) {
      locateAndKillMonsterByClass(driver, ACT1_NPC_AND_BOSS_IDS.GRISWOLD, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 300,
        maxFrames: 260,
      })
    }

    if (!isCainRescued()) {
      safeStepFrames(driver, 100, isCainRescued, 280)
    }
    safeCheckpointQuestLog(driver, state)
  }

  // Stage 5: Return to L1 -> Akara ring reward (`0x76`) & Town Cain (`265`, `0x7D`).
  if (params.claimAkaraRing !== false || params.talkToCainInTown !== false) {
    if (
      returnToRogueEncampment(driver, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 120,
      })
    ) {
      if (params.claimAkaraRing !== false) {
        driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.AKARA, {
          scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q3_AKARA_RING],
          maxFrames: capBudget(driver, 220),
        })
      }
      if (params.talkToCainInTown !== false && budgetLeft(driver) > 20) {
        const talkedTownCain = driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.CAIN_TOWN, {
          scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q3_CAIN_TOWN],
          cainIdentify: true,
          maxFrames: capBudget(driver, 220),
        })
        if (!talkedTownCain && budgetLeft(driver) > 20) {
          driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.CAIN_TRISTRAM, {
            scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q3_CAIN_TOWN],
            maxFrames: capBudget(driver, 180),
          })
        }
      }
    } else {
      notes.push('a1q3-failed-return-for-rewards')
    }
  }
}

/**
 * Goal 5: `quest-a1q4-forgotten-tower`.
 * WP to L6 Black Marsh -> optional Moldy Tome (`8`, scroll `0x7F`) -> enter L20 Forgotten Tower ->
 * descend L21..L25 -> kill The Countess (`45`) -> wait for automatic Countess Chest (`371`) burst.
 */
function runQuestA1Q4ForgottenTower(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q4Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 6
  if (driver.currentAreaId !== startWp && isPlayerWaypointUnlocked(driver.adapter, startWp)) {
    driver.useWaypoint(startWp, { maxFrames: capBudget(driver, 550, 1200) })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  // Optional Moldy Tome (`Objects.txt 8`) in Black Marsh if preset in L6.
  if (params.readMoldyTome !== false && driver.currentAreaId === 6) {
    const tomePos = findRoom2ObjectPresetPos(driver, 6, ACT1_QUEST_OBJECT_IDS.MOLDY_TOME)
    const activeTome = readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 6 && o.classId === ACT1_QUEST_OBJECT_IDS.MOLDY_TOME,
    )
    if (tomePos !== null || activeTome !== undefined) {
      const operated = locateAndOperateQuestObject(driver, ACT1_QUEST_OBJECT_IDS.MOLDY_TOME, {
        clearNearbyMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 1200,
        maxFrames: 450,
      })
      if (operated !== null && budgetLeft(driver, 1200) > 4) {
        driver.sendC2S(
          encodeNpcQuestMessage(operated.unitId, ACT1_QUEST_SCROLL_IDS.A1Q4_MOLDY_TOME),
        )
        safeStepFrames(driver, 4, undefined, 1200)
      }
    }
  }

  // Descend L6 -> L20 -> L21 -> L22 -> L23 -> L24 -> L25.
  const descentChain = [20, 21, 22, 23, 24, 25]
  for (let i = 0; i < descentChain.length && budgetLeft(driver, 220) > 20; i++) {
    const dest = descentChain[i]!
    const arrived = navigateAct1ToLevel(driver, dest, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 220,
      stepMaxFrames: 550,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived) {
      notes.push(`a1q4-descent-stopped-before:${String(dest)}`)
      return
    }
    if (dest === 20) {
      safeCheckpointQuestLog(driver, state)
    }
  }

  if (driver.currentAreaId !== 25) return

  const isCountessDone = (): boolean => (readPlayerQuestWord(driver.adapter, 5) & 0x0001) !== 0

  // Locate & kill The Countess (`hcIdx=45`) in Tower Cellar Level 5.
  locateAndKillMonsterByClass(driver, ACT1_NPC_AND_BOSS_IDS.COUNTESS_CLASS, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 170,
    maxFrames: capBudget(driver, 1200, 170),
  })

  // If other Countess-class monsters were killed first and word 5 bit 0 isn't set yet,
  // sweep L25 rooms (especially the room holding Countess Chest `371`) until A1Q4 completes.
  if (!isCountessDone() && budgetLeft(driver, 170) > 30) {
    const chestPos = findRoom2ObjectPresetPos(driver, 25, ACT1_QUEST_OBJECT_IDS.COUNTESS_CHEST)
    if (chestPos !== null) {
      driver.walkTo(chestPos.x, chestPos.y, {
        arrivalRadius: 8,
        maxFrames: capBudget(driver, 300, 170),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
        stopWhen: isCountessDone,
      })
    }
    if (!isCountessDone()) {
      driver.exploreCurrentLevel({
        maxFrames: capBudget(driver, 500, 170),
        engageMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
        stopWhen: isCountessDone,
      })
    }
  }

  // Per `kb/quests/d2game-a1q4-countess-tower-chest-113c.md`, Countess Chest (`Objects.txt 371`)
  // has `OperateFn = 0` (non-clickable) and opens automatically `+150` frames after Countess dies
  // via `towerchestspawner` missile `#332` (`Range = 400`: chest opens at `+150`, 31 gold fountain
  // piles erupt across `+152..+392`, and `S2C 0x2C` quest stinger `0x5C` plays at `+399`).
  if (isCountessDone()) {
    safeStepFrames(
      driver,
      165,
      () => {
        const chest = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 25 && o.classId === ACT1_QUEST_OBJECT_IDS.COUNTESS_CHEST,
        )
        return chest !== undefined && chest.animMode !== 0
      },
      FINAL_CHECKPOINT_RESERVE_FRAMES,
    )
    // Wait out the remaining `250` frames of the 400-frame `towerchestspawner` gold fountain
    // eruption + `S2C 0x2C` `0x5C` quest stinger so the full burst is differential-tested.
    safeStepFrames(driver, 255, undefined, FINAL_CHECKPOINT_RESERVE_FRAMES)
  }
}

/**
 * Execute Charsi's A1Q5 Imbue sequence in strict 1.13c packet order:
 * 1. Ensure Charsi (`154`) NPC interaction is open (`C2S 0x13` -> `C2S 0x2F` with `closeAfter: false`
 *    so `pInteract` has `nInteractState = 1` BEFORE picking the item onto cursor — `C2S 0x13` is
 *    rejected by `PLAYER_IsBusyWithCursorOrNpcInteract113c` (`0x6FC57680`) if cursor is non-empty!).
 * 2. Pick the normal white item onto the cursor via `C2S 0x19` (`pickupInventoryToCursor`) while
 *    still interacting with Charsi (`PLAYER_CanManipulateItemDuringInteractOrTrade_6FC588C0_113c`
 *    permits `C2S 0x19` when `MONSTER_CheckPlayerInteractUnlocked113c === 1`).
 * 3. Emit `C2S 0x38` (`encodeNpcMenuRequest(0, charsiUid, cursorUid)`) directly while interacting.
 * 4. Emit `C2S 0x30` (`encodeNpcCancel`) to close Charsi interaction cleanly.
 */
export function performCharsiImbue(
  driver: BotDriver,
  imbueItemCode: string,
  options: { readonly maxFrames?: number | undefined } = {},
): boolean {
  const code = imbueItemCode.trim()
  const maxFrames = options.maxFrames !== undefined ? options.maxFrames : 260
  const startFrame = driver.frame

  const getOpenCharsiUnitId = (): number | null => {
    const plr = driver.observePlayer()
    if (!plr.isInteracting || plr.interactType !== C2S_UNIT_TYPE_MONSTER) return null
    const charsi = readActiveUnits(driver.adapter).npcs.find(
      (n) =>
        n.classId === ACT1_NPC_AND_BOSS_IDS.CHARSI &&
        n.levelId === plr.areaId &&
        n.unitId === plr.interactUnitId,
    )
    return charsi !== undefined ? charsi.unitId : null
  }

  let charsiUid = getOpenCharsiUnitId()
  if (charsiUid === null) {
    const openBudget = capBudget(driver, Math.max(0, maxFrames - 20))
    if (openBudget <= 0) return false
    const opened = driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.CHARSI, {
      closeAfter: false,
      maxFrames: openBudget,
    })
    if (!opened) return false
    charsiUid = getOpenCharsiUnitId()
    if (charsiUid === null) return false
  }

  let imbued = false
  try {
    if (driver.frame - startFrame < maxFrames && budgetLeft(driver) > 8) {
      const cursorUid = driver.pickupInventoryToCursor(code)
      if (cursorUid !== null && driver.frame + 6 <= driver.maxFrames) {
        driver.sendC2S(encodeNpcMenuRequest(0, charsiUid, cursorUid))
        safeStepFrames(driver, 4)
        imbued = true
      }
    }
  } finally {
    const plrAfter = driver.observePlayer()
    if (
      plrAfter.isInteracting &&
      plrAfter.interactUnitId === charsiUid &&
      driver.frame + 2 <= driver.maxFrames
    ) {
      driver.sendC2S(encodeNpcCancel(charsiUid, C2S_UNIT_TYPE_MONSTER))
      safeStepFrames(driver, 2, undefined, 0)
    }
  }

  return imbued
}

/**
 * Goal 6: `quest-a1q5-tools-of-the-trade`.
 * WP to L27 Outer Cloister -> L28 Barracks -> kill The Smith (`402`) -> operate Malus Stand (`108`) ->
 * pickup Horadric Malus (`hdm`) -> return to L1 -> Charsi (`154`, scroll `0xA3`, keeping session
 * open) -> pick white normal item (`params.imbueItemCode`, e.g. `cap`) to cursor (`C2S 0x19`) ->
 * Charsi Imbue (`C2S 0x38` `menuOption = 0`) -> `C2S 0x30` close.
 */
function runQuestA1Q5ToolsOfTheTrade(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q5Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const imbueCode = params.imbueItemCode !== undefined ? params.imbueItemCode.trim() : 'cap'
  const returnReserve = 650

  const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 27
  if (driver.currentAreaId !== startWp && isPlayerWaypointUnlocked(driver.adapter, startWp)) {
    driver.useWaypoint(startWp, { maxFrames: capBudget(driver, 550, returnReserve) })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  if (
    !navigateAct1ToLevel(driver, 28, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 750,
    })
  ) {
    notes.push('a1q5-failed-enter-barracks')
    return
  }

  // Walk directly to the Barracks Forge room (`LvlPrest.txt` 202..205: Bar{W,E,S,N}Forge.ds1)
  // so D2Game populates the Forge Room1s, spawning The Smith (`402`) and Malus Stand (`108`).
  // Note: DS1 presets for the Forge are not populated on unvisited Room2s before approach.
  const forgeCenter = (() => {
    const r28 = readGeneratedLevelRooms(driver.adapter, 28)
    for (let i = 0; i < r28.length; i++) {
      const rm = r28[i]!
      if (rm.levelPresetId !== null && ACT1_BARRACKS_FORGE_PRESET_IDS.includes(rm.levelPresetId)) {
        return { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
      }
    }
    return null
  })()
  if (forgeCenter !== null && budgetLeft(driver, returnReserve) > 40) {
    driver.walkTo(forgeCenter.x, forgeCenter.y, {
      arrivalRadius: 8,
      maxFrames: capBudget(driver, 1100, returnReserve),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
      stopWhen: () => {
        const a = readActiveUnits(driver.adapter)
        return (
          a.monsters.some((m) => m.levelId === 28 && m.classId === ACT1_NPC_AND_BOSS_IDS.THE_SMITH) &&
          a.objects.some((o) => o.levelId === 28 && o.classId === ACT1_QUEST_OBJECT_IDS.MALUS_STAND)
        )
      },
    })
  }
  if (
    budgetLeft(driver, returnReserve) > 40 &&
    !readActiveUnits(driver.adapter).monsters.some(
      (m) => m.levelId === 28 && m.classId === ACT1_NPC_AND_BOSS_IDS.THE_SMITH,
    )
  ) {
    driver.exploreCurrentLevel({
      maxFrames: capBudget(driver, 700, returnReserve),
      engageMonsters: true,
      preferUnpopulated: true,
      walkMaxFramesPerRoom: 90,
      primarySkillId: skillPlan.primarySkillId,
      stopWhen: () =>
        readActiveUnits(driver.adapter).monsters.some(
          (m) => m.levelId === 28 && m.classId === ACT1_NPC_AND_BOSS_IDS.THE_SMITH,
        ),
    })
  }

  // Locate & kill The Smith (`402`), then operate Malus Stand (`108`) and pick up `hdm`.
  locateAndKillMonsterByClass(driver, ACT1_NPC_AND_BOSS_IDS.THE_SMITH, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: returnReserve,
    maxFrames: capBudget(driver, 900, returnReserve),
  })

  locateAndOperateQuestObject(driver, ACT1_QUEST_OBJECT_IDS.MALUS_STAND, {
    clearNearbyMonsters: true,
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: returnReserve,
    maxFrames: 700,
  })

  safeStepFrames(
    driver,
    20,
    () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'hdm'),
    returnReserve,
  )
  driver.pickupGroundItem('hdm', { maxFrames: capBudget(driver, 200, returnReserve) })
  safeCheckpointQuestLog(driver, state)

  // Return to L1 Rogue Encampment.
  if (
    !returnToRogueEncampment(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 180,
    })
  ) {
    notes.push('a1q5-failed-return-for-charsi')
    return
  }

  // Hand Horadric Malus to Charsi (`154`, `C2S 0x31` `0xA3`), keeping NPC interaction open so
  // `C2S 0x19` + `C2S 0x38` imbue runs while `nInteractState = 1` without triggering the
  // cursor-busy `C2S 0x13` guard (`0x6FC57680`).
  driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.CHARSI, {
    scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q5_CHARSI_MALUS],
    closeAfter: false,
    maxFrames: capBudget(driver, 240, 100),
  })
  safeCheckpointQuestLog(driver, state)

  // Move normal white item onto cursor (`C2S 0x19`), execute Charsi Imbue (`C2S 0x38` opt 0),
  // and close interaction (`C2S 0x30`).
  const imbued = performCharsiImbue(driver, imbueCode, {
    maxFrames: capBudget(driver, 220),
  })
  if (!imbued) {
    notes.push(`a1q5-imbue-item-missing:${imbueCode}`)
  }
}

/**
 * Goal 7: `quest-a1q6-andariel-and-act2`.
 * Handles both:
 * - Full chain: WP to L35 Catacombs L2 -> descend L36 -> L37 Catacombs L4 -> kill Andariel (`156`) ->
 *   wait for death fire pillars & town portal -> enter portal to L1 -> Warriv (`155`, scroll `0xB7`) ->
 *   Warriv `C2S 0x38` travel east to L40 Lut Gholein.
 * - Standalone Warriv Act 2 travel when `word 6 & 0x0001` is already set (e.g. `k7-a1-q6-andariel-done.d2s`).
 */
function runQuestA1Q6AndarielAndAct2(
  driver: BotDriver,
  cell: Act1CatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as QuestA1Q6Params
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const alreadyDoneWord6 = (readPlayerQuestWord(driver.adapter, 6) & 0x0001) !== 0
  const needsCatacombs = !alreadyDoneWord6 && cell.targetLevels.some((lvl) => lvl >= 34 && lvl <= 37)

  if (needsCatacombs) {
    const returnReserve = params.travelToAct2 !== false ? 550 : 300
    const startWp = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 35
    if (driver.currentAreaId !== startWp && isPlayerWaypointUnlocked(driver.adapter, startWp)) {
      driver.useWaypoint(startWp, { maxFrames: capBudget(driver, 550, returnReserve) })
      recordVisitedLevel(visited, driver.currentAreaId)
    }

    const descentLevels = [35, 36, 37].filter(
      (lvl) => cell.targetLevels.includes(lvl) || lvl === 37,
    )
    for (let i = 0; i < descentLevels.length && budgetLeft(driver, returnReserve) > 20; i++) {
      const dest = descentLevels[i]!
      const arrived = navigateAct1ToLevel(driver, dest, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: returnReserve,
        stepMaxFrames: 650,
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!arrived) {
        notes.push(`a1q6-descent-stopped-before:${String(dest)}`)
        return
      }
    }

    if (driver.currentAreaId === 37) {
      const isAndarielDeadDone = (): boolean =>
        (readPlayerQuestWord(driver.adapter, 6) & 0x0003) !== 0
      const hasTownPortal = (): boolean =>
        readActiveUnits(driver.adapter).objects.some(
          (o) => o.isPortal && o.levelId === 37 && o.portalDestLevelId === 1,
        )

      locateAndKillMonsterByClass(driver, ACT1_NPC_AND_BOSS_IDS.ANDARIEL, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: returnReserve,
        maxFrames: capBudget(driver, 1500, returnReserve),
      })

      // Wait for Andariel's death fire pillars and automatic town portal to spawn.
      // `ACT1Q6_TimerTickAndarielDeathSequence_6FC87C60_113c` spawns the return portal at
      // `nSignedTicks === 10` (9 timer fires * 40 frames = 341..360 frames after death) and
      // finalizes quest state `bQuestState = 3` + `S2C 0x5D` alert `0x06` at `nSignedTicks === 12`
      // (+80 frames later). Wait through both milestones so the full 400+ frame sequence is
      // differential-tested against real `D2Game.dll`.
      safeStepFrames(
        driver,
        400,
        () => isAndarielDeadDone() && hasTownPortal(),
        returnReserve,
      )
      if (isAndarielDeadDone() && hasTownPortal()) {
        safeStepFrames(driver, 85, undefined, returnReserve)
      }
      safeCheckpointQuestLog(driver, state)

      // Return to L1 Rogue Encampment via Andariel's portal (falling back to TP / walk).
      const backHome = returnToRogueEncampment(driver, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 180,
      })
      if (!backHome) {
        notes.push('a1q6-failed-return-for-warriv')
        return
      }

      // Talk to Warriv (`155`, scroll `0xB7`) to complete A1Q6 (`word 6 bit 0 = 0x0001`).
      driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.WARRIV, {
        scrollIds: [ACT1_QUEST_SCROLL_IDS.A1Q6_WARRIV_COMPLETE],
        maxFrames: capBudget(driver, 240, 100),
      })
      safeCheckpointQuestLog(driver, state)
    }
  } else if (driver.currentAreaId !== 1) {
    returnToRogueEncampment(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 120,
    })
  }

  // Travel east with Warriv (`C2S 0x38` `menuOption = 0`, `itemGuid = 0`) -> L40 Lut Gholein.
  if (
    params.travelToAct2 !== false &&
    driver.currentAreaId === 1 &&
    (readPlayerQuestWord(driver.adapter, 6) & 0x0001) !== 0 &&
    budgetLeft(driver) > 15
  ) {
    driver.talkToNpc(ACT1_NPC_AND_BOSS_IDS.WARRIV, {
      menuOption: 0,
      itemGuid: 0,
      closeAfter: false,
      maxFrames: capBudget(driver, 240),
    })
    safeStepFrames(driver, 20, () => driver.currentAreaId === 40)
    recordVisitedLevel(visited, driver.currentAreaId)
  }
}

/**
 * Execute the assigned Act 1 Normal catalog cell goal deterministically via `BotDriver`.
 * Always emits `C2S 0x40` quest-log checkpoints at start & finish so real-DLL traces carry
 * authoritative `S2C 0x28` quest snapshots.
 */
export function runAct1CatalogGoal(
  driver: BotDriver,
  cell: Act1CatalogCell,
): Act1GoalRunSummary {
  const startFrame = driver.frame
  const visited: number[] = []
  const notes: string[] = []
  const state = { questCheckpoints: 0 }

  // Step 1 initial settle frame (join happens at F2 -> F3 lockstep window begins cleanly).
  safeStepFrames(driver, 1)
  recordVisitedLevel(visited, driver.currentAreaId)
  safeCheckpointQuestLog(driver, state)

  switch (cell.goal) {
    case 'visit-and-clear-levels':
      runVisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a1q1-den-of-evil':
      runQuestA1Q1DenOfEvil(driver, cell, visited, state, notes)
      break
    case 'quest-a1q2-blood-raven':
      runQuestA1Q2BloodRaven(driver, cell, visited, state, notes)
      break
    case 'quest-a1q3-search-for-cain':
      runQuestA1Q3SearchForCain(driver, cell, visited, state, notes)
      break
    case 'quest-a1q4-forgotten-tower':
      runQuestA1Q4ForgottenTower(driver, cell, visited, state, notes)
      break
    case 'quest-a1q5-tools-of-the-trade':
      runQuestA1Q5ToolsOfTheTrade(driver, cell, visited, state, notes)
      break
    case 'quest-a1q6-andariel-and-act2':
      runQuestA1Q6AndarielAndAct2(driver, cell, visited, state, notes)
      break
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
