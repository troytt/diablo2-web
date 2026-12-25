/**
 * Act 2 Normal Goal Scripts (`[K8a-3]` / `#2069`) wiring `BotDriver` and `primitives.ts` to
 * Act 2 catalog goals (`visit-and-clear-levels`, `quest-a2q1-radaments-lair`, and future
 * `A2G2..A2G5` quest goals) via `goal-registry.ts`.
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Inspects live state exclusively through `kernel-observer.ts`
 *    (zero memory writes, zero RNG consumption, zero lazy room allocation, zero VA hits).
 * 2. **C2S-Only Actions**: Drives `LocalKernelD2gsAdapter113c` exclusively via `BotDriver`
 *    and `c2s-encoders.ts` legal 1.13c client-to-server packets.
 * 3. **Determinism**: Zero `Math.random()`, zero `Date.now()`, zero `performance.now()`,
 *    deterministic tie-breaking throughout.
 * 4. **Strict Budget Discipline**: Respects `driver.maxFrames` (`cell.maxFrames`) and emits
 *    `C2S 0x40` (`checkpointQuestLog()`) at start, intermediate quest state transitions, and
 *    completion for authoritative DLL `S2C 0x28` evidence.
 */

import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_INV_PAGE_INVENTORY,
  encodeC2sPlaceCursorInBuffer,
  encodeNpcQuestMessage,
  encodeRightSkillOnLocation,
  type SkillHand,
} from './c2s-encoders.ts'
import {
  registerCatalogGoalRunner,
  type CatalogGoalRunSummary,
} from './goal-registry.ts'
import {
  PLAYER_MOVE_COLLIDE_MASK_113C,
  isPlayerWaypointUnlocked,
  observeTrueTalRashaTombLevelId,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  type LoadedCollisionWorld,
  type ObservedMonster,
  type ObservedPoint,
  type ObservedRoom2,
} from './kernel-observer.ts'
import { chebyshevDist, distSq, findPath } from './pathfinder.ts'
import {
  findFreeInventoryGridSlot,
  interactWithNpcService,
  placeHoradricStaffInOrifice,
  transmuteInCube,
  useRedOrSpecialPortal,
} from './primitives.ts'

/** Canonical Act 2 NPC & boss class IDs (`hcIdx`) verified from 1.13c `MonStats.txt`. */
export const ACT2_NPC_AND_BOSS_IDS = {
  WARRIV: 175,
  ATMA: 176, // 0xB0
  DROGNAN: 177, // 0xB1
  FARA: 178,
  GREIZ: 198,
  ELZIX: 199,
  JERHYN: 201, // 0xC9
  LYSANDER: 202,
  MESHIF: 210, // 0xD2
  DURIEL: 211,
  RADAMENT: 229, // 0xE5
  CAIN: 244, // 0xF4
  SUMMONER: 250,
  TYRAEL: 251, // 0xFB
  MAGGOT_QUEEN: 284,
} as const

/** Canonical Act 2 quest NPC scroll IDs (`C2S 0x31`) verified from `D2Game.dll`. */
export const ACT2_QUEST_SCROLL_IDS = {
  A2Q1_ATMA_INTRO: 0x130,
  A2Q1_ATMA_REWARD: 0x14e,
  /** Drognan Tainted Sun intro (`D2Game.dll:0x6FD241F8` grp[0], advances `pQuest+0x0c` 1 -> 2). */
  A2Q3_DROGNAN_INTRO: 0x15c,
  /** Drognan Tainted Sun completion (`D2Game.dll:0x6FD241F8` grp[3] & `0x6FCE6B30`, sets `w11 & 0x0001`). */
  A2Q3_DROGNAN_COMPLETE: 0x173,
  A2Q4_DROGNAN_HAREM: 0x175,
  A2Q4_JERHYN_HAREM: 0x179,
  A2Q4_HORAZON_JOURNAL: 0x18c,
  /** Act 2 Quest 5 (The Summoner) town completion scrolls (`D2Game.dll:0x6FD24FF8` grp[1] & `0x6FCE67C0`). */
  A2Q5_DROGNAN_COMPLETE: 0x1a6,
  A2Q5_ATMA_COMPLETE: 0x1ab,
  A2Q5_CAIN_COMPLETE: 0x1ad,
  A2Q6_TYRAEL_TALK: 0x12e,
  A2Q6_JERHYN_TALK: 0x1ba,
  A2Q6_MESHIF_TALK: 0x1c2,
} as const

/** Canonical Act 2 quest object class IDs verified from 1.13c `Objects.txt`. */
export const ACT2_QUEST_OBJECT_IDS = {
  TOWN_PORTAL: 59,
  PERM_PORTAL: 60,
  SEWER_TRAP_DOOR: 74,
  DURIEL_LAIR_PORTAL: 100,
  TAINTED_SUN_ALTAR: 149,
  HORADRIC_ORIFICE: 152,
  TYRAELS_DOOR: 153,
  LUT_GHOLEIN_WAYPOINT: 156,
  ARCANE_SANCTUARY_PORTAL: 298,
  HORADRIC_CUBE_CHEST: 354,
  HORADRIC_STAFF_CHEST: 356,
  HORAZONS_JOURNAL: 357,
} as const

/** Canonical Act 2 LvlWarp IDs (`LvlWarp.txt`) for disambiguating multi-entrance rooms. */
export const ACT2_LVL_WARP_IDS = {
  TOWN_TO_SEWER_TRAP: 19,
  TOWN_TO_SEWER_DOCK: 20,
  SEWER_DOCK_TO_TOWN: 21,
  SEWER_UP: 22,
  SEWER_DOWN: 23,
  TOWN_TO_HAREM: 24,
  HAREM_TO_TOWN: 25,
} as const

/** Canonical Act 2 quest landmark `LvlPrest.txt` `Def` IDs verified from 1.13c MPQ `LvlPrest.txt`. */
export const ACT2_RADAMENT_LAIR_PRESET_IDS: readonly number[] = [341, 342, 343, 344]
export const ACT2_HORADRIC_CUBE_ROOM_PRESET_IDS: readonly number[] = [456, 457, 458, 459]
export const ACT2_CLAW_VIPER_ALTAR_PRESET_IDS: readonly number[] = [480]
export const ACT2_MAGGOT_LAIR_TREASURE_PRESET_IDS: readonly number[] = [505, 506, 507, 508]
export const ACT2_ARCANE_SUMMONER_PRESET_IDS: readonly number[] = [525, 526, 527, 528]
export const ACT2_TAL_RASHA_ORIFICE_PRESET_IDS: readonly number[] = [460, 461, 462, 463]

/** Canonical Arcane Sanctuary (`L74`) teleporter pad object class IDs (`Objects.txt`, `OperateFn=27`, `0x6FC8BE40`). */
export const ACT2_ARCANE_TELEPORTER_PAD_IDS: readonly number[] = [192, 304, 305, 306]
const ACT2_ARCANE_TELEPORTER_PAD_SET: ReadonlySet<number> = new Set(ACT2_ARCANE_TELEPORTER_PAD_IDS)

/** SuperUnique preset classIds (`734 MonStats + suId`) in `Room2.presets`. */
const SUPERUNIQUE_RADAMENT_PRESET_CLASS_ID = 744
const SUPERUNIQUE_COLDWORM_PRESET_CLASS_ID = 749
const SUPERUNIQUE_SUMMONER_PRESET_CLASS_ID = 752

/** Canonical Lut Gholein (`L40`, `LvlPrest 301`) landmark offsets from `(l40.subX, l40.subY)`. */
const LUT_GHOLEIN_WAYPOINT_OFFSET_X = 69
const LUT_GHOLEIN_WAYPOINT_OFFSET_Y = 84
const LUT_GHOLEIN_DROGNAN_OFFSET_X = 88
const LUT_GHOLEIN_DROGNAN_OFFSET_Y = 28
const LUT_GHOLEIN_CAIN_OFFSET_X = 130
const LUT_GHOLEIN_CAIN_OFFSET_Y = 86
const LUT_GHOLEIN_FARA_OFFSET_X = 113
const LUT_GHOLEIN_FARA_OFFSET_Y = 83
const LUT_GHOLEIN_JERHYN_OFFSET_X = 140
const LUT_GHOLEIN_JERHYN_OFFSET_Y = 190
const LUT_GHOLEIN_PALACE_ENTRANCE_OFFSET_X = 71
const LUT_GHOLEIN_PALACE_ENTRANCE_OFFSET_Y = 148
const LUT_GHOLEIN_PALACE_DOOR_OFFSET_X = 75
const LUT_GHOLEIN_PALACE_DOOR_OFFSET_Y = 148
const LUT_GHOLEIN_MESHIF_OFFSET_X = 207
const LUT_GHOLEIN_MESHIF_OFFSET_Y = 72

/** Monster body collision flag (`COLLIDE_MONSTER` / unit footprint) in 1.13c collision masks. */
const COLLIDE_MONSTER_BIT_113C = 0x1000

/** Canonical Act 2 waypoint levels (`WAYPOINT_AREA_IDS_113C[9..17]`). */
export const ACT2_WAYPOINT_LEVEL_IDS: readonly number[] = [40, 48, 42, 57, 43, 44, 52, 74, 46]
const ACT2_WAYPOINT_LEVEL_SET: ReadonlySet<number> = new Set(ACT2_WAYPOINT_LEVEL_IDS)

/** Canonical Act 2 preset boss class IDs keyed by their `Levels.txt` area ID. */
const ACT2_PRESET_BOSS_BY_LEVEL: ReadonlyMap<number, number> = new Map([
  [49, ACT2_NPC_AND_BOSS_IDS.RADAMENT],
  [64, ACT2_NPC_AND_BOSS_IDS.MAGGOT_QUEEN],
  [73, ACT2_NPC_AND_BOSS_IDS.DURIEL],
  [74, ACT2_NPC_AND_BOSS_IDS.SUMMONER],
])

/** Right-hand passive Paladin auras (`Skills.txt` 98..125). */
const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set([
  98, 99, 100, 102, 103, 104, 105, 108, 109, 110, 113, 114, 115, 118, 119, 120, 122, 123, 124, 125,
])

/** Left-hand melee/primary skills. */
const LEFT_HAND_COMBAT_SKILL_IDS: ReadonlySet<number> = new Set([
  0, 96, 97, 106, 111, 112, 116, 144, 152,
])

export type Act2EdgeKind = 'outdoor' | 'warp'

export interface Act2LevelEdge {
  readonly to: number
  readonly kind: Act2EdgeKind
}

/**
 * Complete Act 2 Normal (`L40..L74`) level connectivity graph verified directly from
 * 1.13c `Levels.txt` (`DrlgType`, `Vis0..7`, `Warp0..7`).
 *
 * Portal-only transitions (`L54 -> L74` via `Obj 298`, `L74 -> L46` via `Obj 60`,
 * `L66..L72 -> L73` via `Obj 100`) are handled explicitly via `useRedOrSpecialPortal`.
 */
const ACT2_LEVEL_GRAPH: ReadonlyMap<number, readonly Act2LevelEdge[]> = new Map([
  [
    40,
    [
      { to: 41, kind: 'outdoor' },
      { to: 47, kind: 'warp' },
      { to: 50, kind: 'warp' },
    ],
  ],
  [
    41,
    [
      { to: 40, kind: 'outdoor' },
      { to: 42, kind: 'outdoor' },
      { to: 55, kind: 'warp' },
    ],
  ],
  [
    42,
    [
      { to: 41, kind: 'outdoor' },
      { to: 43, kind: 'outdoor' },
      { to: 56, kind: 'warp' },
    ],
  ],
  [
    43,
    [
      { to: 42, kind: 'outdoor' },
      { to: 44, kind: 'outdoor' },
      { to: 62, kind: 'warp' },
    ],
  ],
  [
    44,
    [
      { to: 43, kind: 'outdoor' },
      { to: 45, kind: 'outdoor' },
      { to: 65, kind: 'warp' },
    ],
  ],
  [
    45,
    [
      { to: 44, kind: 'outdoor' },
      { to: 58, kind: 'warp' },
    ],
  ],
  [
    46,
    [
      { to: 66, kind: 'warp' },
      { to: 67, kind: 'warp' },
      { to: 68, kind: 'warp' },
      { to: 69, kind: 'warp' },
      { to: 70, kind: 'warp' },
      { to: 71, kind: 'warp' },
      { to: 72, kind: 'warp' },
    ],
  ],
  [
    47,
    [
      { to: 40, kind: 'warp' },
      { to: 48, kind: 'warp' },
    ],
  ],
  [
    48,
    [
      { to: 47, kind: 'warp' },
      { to: 49, kind: 'warp' },
    ],
  ],
  [49, [{ to: 48, kind: 'warp' }]],
  [
    50,
    [
      { to: 40, kind: 'warp' },
      { to: 51, kind: 'warp' },
    ],
  ],
  [
    51,
    [
      { to: 50, kind: 'warp' },
      { to: 52, kind: 'warp' },
    ],
  ],
  [
    52,
    [
      { to: 51, kind: 'warp' },
      { to: 53, kind: 'warp' },
    ],
  ],
  [
    53,
    [
      { to: 52, kind: 'warp' },
      { to: 54, kind: 'warp' },
    ],
  ],
  [54, [{ to: 53, kind: 'warp' }]],
  [
    55,
    [
      { to: 41, kind: 'warp' },
      { to: 59, kind: 'warp' },
    ],
  ],
  [
    56,
    [
      { to: 42, kind: 'warp' },
      { to: 57, kind: 'warp' },
    ],
  ],
  [
    57,
    [
      { to: 56, kind: 'warp' },
      { to: 60, kind: 'warp' },
    ],
  ],
  [
    58,
    [
      { to: 45, kind: 'warp' },
      { to: 61, kind: 'warp' },
    ],
  ],
  [59, [{ to: 55, kind: 'warp' }]],
  [60, [{ to: 57, kind: 'warp' }]],
  [61, [{ to: 58, kind: 'warp' }]],
  [
    62,
    [
      { to: 43, kind: 'warp' },
      { to: 63, kind: 'warp' },
    ],
  ],
  [
    63,
    [
      { to: 62, kind: 'warp' },
      { to: 64, kind: 'warp' },
    ],
  ],
  [64, [{ to: 63, kind: 'warp' }]],
  [65, [{ to: 44, kind: 'warp' }]],
  [66, [{ to: 46, kind: 'warp' }]],
  [67, [{ to: 46, kind: 'warp' }]],
  [68, [{ to: 46, kind: 'warp' }]],
  [69, [{ to: 46, kind: 'warp' }]],
  [70, [{ to: 46, kind: 'warp' }]],
  [71, [{ to: 46, kind: 'warp' }]],
  [72, [{ to: 46, kind: 'warp' }]],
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

  return {
    primarySkillId: resolvedPrimary,
    offensiveSkills,
    auraSkills,
  }
}

function safeSelectSkill(driver: BotDriver, hand: SkillHand, skillId: number): void {
  if (driver.frame + 2 > driver.maxFrames) return
  driver.selectSkill(hand, skillId)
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

/** Shortest deterministic BFS path across `ACT2_LEVEL_GRAPH` from `fromArea` to `toArea`. */
export function findAct2LevelPath(fromArea: number, toArea: number): readonly Act2LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: Act2LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT2_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: Act2LevelEdge[] = []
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
 * Pure read-only wrapper over `LoadedCollisionWorld` that ignores live monster body collision
 * (`0x1000`) during dungeon room-connectivity discovery so narrow 1-tile corridors (Maggot Lair
 * `L62..L64`, Halls of the Dead `L56/57/60`) plugged by Sand Maggots or Scarabs stay connected
 * while `BotDriver` walks up and clears the blocking pack via C2S combat.
 */
function createTerrainOnlyCollisionView(grid: LoadedCollisionWorld): LoadedCollisionWorld {
  return {
    rooms: grid.rooms,
    minX: grid.minX,
    minY: grid.minY,
    maxX: grid.maxX,
    maxY: grid.maxY,
    getMask(x: number, y: number): number | null {
      const m = grid.getMask(x, y)
      return m === null ? null : (m & ~COLLIDE_MONSTER_BIT_113C) >>> 0
    },
    getLevelIdAt(x: number, y: number): number | null {
      return grid.getLevelIdAt(x, y)
    },
    isWalkable(x: number, y: number, mask: number = PLAYER_MOVE_COLLIDE_MASK_113C): boolean {
      const m = grid.getMask(x, y)
      return m !== null && ((m & ~COLLIDE_MONSTER_BIT_113C) & mask) === 0
    },
  }
}

/**
 * Jump from the current Act 2 waypoint level to `destAreaId`. When standing in Lut Gholein
 * (`L40`), first walks toward `Obj 156` (`l40.subX + 69, l40.subY + 84`) so `Room1` loads the
 * town waypoint before `BotDriver.useWaypoint` interacts with it.
 */
function useAct2Waypoint(
  driver: BotDriver,
  destAreaId: number,
  opts: { readonly maxFrames: number; readonly reserveFrames?: number | undefined },
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const startFrame = driver.frame
  const endFrame = Math.min(driver.maxFrames - reserve, startFrame + Math.max(0, opts.maxFrames | 0))
  if (driver.currentAreaId === (destAreaId | 0)) return true
  if (driver.frame >= endFrame) return false

  if (driver.currentAreaId === 40) {
    const hasLoadedTownWp = (): boolean =>
      readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === 40)
    if (!hasLoadedTownWp()) {
      const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
      if (l40 !== undefined) {
        const wpX = l40.subX + LUT_GHOLEIN_WAYPOINT_OFFSET_X
        const wpY = l40.subY + LUT_GHOLEIN_WAYPOINT_OFFSET_Y
        const walkCap = Math.max(0, Math.min(420, endFrame - driver.frame - 80))
        if (walkCap > 0) {
          driver.walkTo(wpX, wpY, {
            arrivalRadius: 4,
            maxFrames: walkCap,
            allowedLevelIds: new Set([40]),
            engageBlockingMonsters: false,
            stopWhen: () => {
              const wp = readActiveUnits(driver.adapter).objects.find(
                (o) => o.isWaypoint && o.levelId === 40,
              )
              if (wp === undefined) return false
              const p = driver.observePlayer()
              return chebyshevDist(p.x, p.y, wp.x, wp.y) <= 8
            },
          })
        }
      }
    }
  }

  const rem = Math.max(0, endFrame - driver.frame)
  if (rem <= 0) return false
  return driver.useWaypoint(destAreaId, { maxFrames: rem })
}

/**
 * Deterministically traverse reachable loaded dungeon rooms along unpopulated borders biased
 * toward `targetPt` until `stopWhen()` returns `true`. Handles narrow 1-tile corridors (Maggot
 * Lair `L62..L64`, Halls of the Dead `L56/57/60`) by discovering terrain connectivity across
 * monster-plugged tunnels and clearing blocking packs via C2S combat.
 */
function exploreAct2MazeTowardPoint(
  driver: BotDriver,
  curLvl: number,
  targetPt: ObservedPoint,
  stopWhen: () => boolean,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
    readonly engageBlockingMonsters?: boolean | undefined
  },
): boolean {
  const startFrame = driver.frame
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, startFrame + opts.maxFrames)
  if (stopWhen()) return true

  const wx = targetPt.x
  const wy = targetPt.y
  const engageEnabled = opts.engageBlockingMonsters !== false
  const visitedAttempts = new Map<number, number>()
  let resetCount = 0

  for (let step = 0; step < 96 && driver.frame < endFrame; step++) {
    if (stopWhen()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== curLvl) break
    driver.drinkPotionIfNeeded({ hpPct: 75 })

    const rawGrid = readLoadedCollisionGrid(driver.adapter)
    const terrainGrid = createTerrainOnlyCollisionView(rawGrid)
    const rooms = readGeneratedLevelRooms(driver.adapter, curLvl)
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)

    const buildCandidates = () => {
      const out: Array<{
        readonly r: ObservedRoom2
        readonly pt: ObservedPoint
        readonly bordersUnpop: boolean
        readonly path: readonly ObservedPoint[]
        readonly distTarget: number
        readonly distPlr: number
      }> = []

      for (let i = 0; i < rooms.length; i++) {
        const r = rooms[i]!
        if ((visitedAttempts.get(r.roomExPtr) ?? 0) >= 3) continue
        if (r.room1Ptr === 0) continue

        const unpopNeighbors = rooms.filter((o) => !o.isPopulated && roomExRectsTouch(r, o))
        const bordersUnpop = unpopNeighbors.length > 0
        let anchorX = r.subX + (r.subW >> 1)
        let anchorY = r.subY + (r.subH >> 1)
        if (bordersUnpop) {
          unpopNeighbors.sort(
            (a, b) =>
              distSq(a.subX + (a.subW >> 1), a.subY + (a.subH >> 1), wx, wy) -
                distSq(b.subX + (b.subW >> 1), b.subY + (b.subH >> 1), wx, wy) ||
              a.subY - b.subY ||
              a.subX - b.subX,
          )
          const un = unpopNeighbors[0]!
          anchorX = Math.max(r.subX + 2, Math.min(r.subX + r.subW - 3, un.subX + (un.subW >> 1)))
          anchorY = Math.max(r.subY + 2, Math.min(r.subY + r.subH - 3, un.subY + (un.subH >> 1)))
        }

        let bestPt: ObservedPoint | null = null
        let bestDist = Number.MAX_SAFE_INTEGER
        for (let y = r.subY + 2; y < r.subY + r.subH - 2; y += 2) {
          for (let x = r.subX + 2; x < r.subX + r.subW - 2; x += 2) {
            if (terrainGrid.isWalkable(x, y)) {
              const d = distSq(x, y, anchorX, anchorY)
              if (d < bestDist) {
                bestDist = d
                bestPt = { x, y }
              }
            }
          }
        }
        if (bestPt === null) {
          visitedAttempts.set(r.roomExPtr, 3)
          continue
        }
        const tPath = findPath(terrainGrid, { x: plr.x, y: plr.y }, bestPt, {
          arrivalRadius: 4,
          maxNodes: 15000,
          closedDoors,
          allowClosedDoors: true,
        })
        if (!tPath.reachedGoal) continue
        out.push({
          r,
          pt: bestPt,
          bordersUnpop,
          path: tPath.path,
          distTarget: distSq(bestPt.x, bestPt.y, wx, wy),
          distPlr: distSq(bestPt.x, bestPt.y, plr.x, plr.y),
        })
      }
      return out
    }

    let candidates = buildCandidates()
    if (candidates.length === 0 && resetCount < 2) {
      resetCount++
      visitedAttempts.clear()
      candidates = buildCandidates()
    }
    if (candidates.length === 0) break

    candidates.sort((a, b) => {
      if (a.bordersUnpop !== b.bordersUnpop) return a.bordersUnpop ? -1 : 1
      return (
        a.distTarget - b.distTarget ||
        a.distPlr - b.distPlr ||
        a.r.subY - b.r.subY ||
        a.r.subX - b.r.subX
      )
    })

    const pick = candidates[0]!
    let walkTarget: ObservedPoint = pick.pt
    let blockedByMonAt: ObservedPoint | null = null
    for (let k = 3; k < pick.path.length; k++) {
      const cell = pick.path[k]!
      if (chebyshevDist(cell.x, cell.y, plr.x, plr.y) <= 2) continue
      const rawM = rawGrid.getMask(cell.x, cell.y)
      if (rawM !== null && (rawM & COLLIDE_MONSTER_BIT_113C) !== 0) {
        blockedByMonAt = cell
        walkTarget = pick.path[Math.max(0, k - 3)]!
        break
      }
    }

    const hopBudget = Math.min(260, Math.max(0, endFrame - driver.frame))
    if (hopBudget <= 0) break
    const res = driver.walkTo(walkTarget.x, walkTarget.y, {
      arrivalRadius: blockedByMonAt !== null ? 4 : 6,
      maxFrames: hopBudget,
      engageBlockingMonsters: engageEnabled,
      primarySkillId: opts.primarySkillId,
      stopWhen,
    })
    if (stopWhen()) return true
    const pAfter = driver.observePlayer()

    if (
      engageEnabled &&
      blockedByMonAt !== null &&
      chebyshevDist(pAfter.x, pAfter.y, blockedByMonAt.x, blockedByMonAt.y) <= 16
    ) {
      driver.engageMonsters({
        skillId: opts.primarySkillId,
        levelId: curLvl,
        searchRadius: 18,
        maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame)),
        stopWhen,
      })
      continue
    }

    const nearGoal = chebyshevDist(pAfter.x, pAfter.y, pick.pt.x, pick.pt.y) <= 8
    if ((res.reached && blockedByMonAt === null) || nearGoal) {
      visitedAttempts.set(pick.r.roomExPtr, 3)
    } else if (
      res.framesUsed >= Math.min(200, hopBudget) ||
      (pAfter.x === plr.x && pAfter.y === plr.y)
    ) {
      if (engageEnabled) {
        const close = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === curLvl &&
            m.isHostile &&
            chebyshevDist(pAfter.x, pAfter.y, m.x, m.y) <= 14,
        )
        if (close) {
          driver.engageMonsters({
            skillId: opts.primarySkillId,
            levelId: curLvl,
            searchRadius: 16,
            maxFrames: Math.min(160, Math.max(0, endFrame - driver.frame)),
            stopWhen,
          })
        }
      }
      visitedAttempts.set(pick.r.roomExPtr, (visitedAttempts.get(pick.r.roomExPtr) ?? 0) + 1)
    }
  }

  return stopWhen()
}

/**
 * Deterministically traverse reachable loaded dungeon rooms along unpopulated borders toward the
 * target warp `Room2` until its `UNIT_TILE` (`destLevelId`) loads in an active `Room1`.
 */
function exploreAct2MazeForWarp(
  driver: BotDriver,
  curLvl: number,
  destLevelId: number,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  const isWarpLoaded = (): boolean =>
    readActiveUnits(driver.adapter).warps.some(
      (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
    )
  if (isWarpLoaded()) return true

  const initRooms = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = initRooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  const targetPt: ObservedPoint =
    warpRoom !== undefined
      ? { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }
      : { x: driver.observePlayer().x, y: driver.observePlayer().y }

  return exploreAct2MazeTowardPoint(driver, curLvl, targetPt, isWarpLoaded, opts)
}

/**
 * Enter Lut Gholein's Sewer Dock stairs (`LvlWarp 20`, right northeast of Lut Gholein spawn)
 * rather than detouring across town to the closed Sewer Trapdoor (`LvlWarp 19`).
 */
function enterLutGholeinSewerDock(
  driver: BotDriver,
  opts: { readonly reserveFrames: number; readonly maxFrames: number },
): boolean {
  const findDockWarp = () =>
    readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === 40 && w.destLevelId === 47,
    )

  if (findDockWarp() === undefined) {
    const r40 = readGeneratedLevelRooms(driver.adapter, 40)
    const dockRoom = r40.find((r) =>
      r.warps.some((w) => w.warpId === ACT2_LVL_WARP_IDS.TOWN_TO_SEWER_DOCK && w.destLevelId === 47),
    )
    if (dockRoom !== undefined) {
      const tx = dockRoom.subX + (dockRoom.subW >> 1)
      const ty = dockRoom.subY + (dockRoom.subH >> 1)
      driver.walkTo(tx, ty, {
        arrivalRadius: 6,
        maxFrames: capBudget(driver, Math.min(opts.maxFrames, 300), opts.reserveFrames),
        stopWhen: () => {
          const loaded = findDockWarp()
          if (loaded === undefined) return false
          const pNow = driver.observePlayer()
          return chebyshevDist(pNow.x, pNow.y, loaded.x, loaded.y) <= 12
        },
      })
    }
  }

  const loaded = findDockWarp()
  if (loaded !== undefined && budgetLeft(driver, opts.reserveFrames) > 10) {
    return driver.enterWarp(loaded.unitId, {
      maxFrames: capBudget(driver, opts.maxFrames, opts.reserveFrames),
    })
  }
  return driver.enterWarp(
    { destLevelId: 47 },
    { maxFrames: capBudget(driver, opts.maxFrames, opts.reserveFrames) },
  )
}

/**
 * Navigate deterministically from `driver.currentAreaId` to `destAreaId` across Act 2 using
 * unlocked waypoints when faster and `ACT2_LEVEL_GRAPH` outdoor/warp steps otherwise.
 */
export function navigateAct2ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
    /** When `false`, strictly walks `ACT2_LEVEL_GRAPH` edges without taking waypoint shortcuts. */
    readonly allowWaypoints?: boolean | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 750
  const allowWaypoints = opts.allowWaypoints !== false
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct waypoint jump if currently on an Act 2 waypoint level and target WP is unlocked.
  if (
    allowWaypoints &&
    ACT2_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    ACT2_WAYPOINT_LEVEL_SET.has(target) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    const jumped = useAct2Waypoint(driver, target, {
      maxFrames: capBudget(driver, Math.max(stepCap, 700), reserve),
      reserveFrames: reserve,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === target) return true
  }

  const directPath = findAct2LevelPath(driver.currentAreaId, target)
  let chosenPath = directPath
  if (allowWaypoints && ACT2_WAYPOINT_LEVEL_SET.has(driver.currentAreaId)) {
    let bestWp: number | null = null
    let bestLen = directPath !== null ? directPath.length : Number.MAX_SAFE_INTEGER
    for (let i = 0; i < ACT2_WAYPOINT_LEVEL_IDS.length; i++) {
      const wpArea = ACT2_WAYPOINT_LEVEL_IDS[i]!
      if (wpArea === driver.currentAreaId) continue
      if (!isPlayerWaypointUnlocked(driver.adapter, wpArea)) continue
      const tail = findAct2LevelPath(wpArea, target)
      if (tail !== null && tail.length + 1 < bestLen) {
        bestLen = tail.length + 1
        bestWp = wpArea
        chosenPath = tail
      }
    }
    if (bestWp !== null && budgetLeft(driver, reserve) > 0) {
      const jumped = useAct2Waypoint(driver, bestWp, {
        maxFrames: capBudget(driver, Math.max(stepCap, 700), reserve),
        reserveFrames: reserve,
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!jumped) {
        chosenPath = findAct2LevelPath(driver.currentAreaId, target)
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
      // When Lut Gholein (L40) exits NORTH into L41 Rocky Waste (`l41.subY < l40.subY`),
      // stage via the northwest town plaza toward the North Gate (`subX+74, subY+12`) so the
      // bot does not walk east behind the walled tavern courtyard before scanning west.
      if (driver.currentAreaId === 40 && edge.to === 41) {
        const actLvls = readActLevels(driver.adapter)
        const l40 = actLvls.find((l) => l.levelId === 40)
        const l41 = actLvls.find((l) => l.levelId === 41)
        if (l40 !== undefined && l41 !== undefined && l41.subY < l40.subY) {
          const stagePts: readonly ObservedPoint[] = [
            { x: l40.subX + 80, y: l40.subY + 95 },
            { x: l40.subX + 74, y: l40.subY + 12 },
          ]
          for (let s = 0; s < stagePts.length && driver.currentAreaId === 40 && budgetLeft(driver, reserve) > 40; s++) {
            const pt = stagePts[s]!
            driver.walkTo(pt.x, pt.y, {
              arrivalRadius: 8,
              maxFrames: capBudget(driver, 220, reserve),
              stopWhen: () => driver.currentAreaId === 41,
            })
          }
        }
      }
      if (driver.currentAreaId === edge.to) {
        moved = true
      } else {
        moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
          maxFrames: capBudget(driver, edgeBudget, reserve),
          penetrateSubtiles: 10,
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
      }
    } else if (driver.currentAreaId === 40 && edge.to === 47) {
      moved = enterLutGholeinSewerDock(driver, {
        reserveFrames: reserve,
        maxFrames: edgeBudget,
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
      if (edge.kind === 'warp' && budgetLeft(driver, reserve) > 40) {
        const curLvl = driver.currentAreaId
        const warpSearchBudget = capBudget(driver, Math.max(2400, stepCap), reserve)
        exploreAct2MazeForWarp(driver, curLvl, edge.to, {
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
 * Return cleanly to `L40` Lut Gholein via:
 * 1. Existing town portal to `L40` in current area,
 * 2. Current level waypoint (`useWaypoint(40)`) when on an Act 2 WP level,
 * 3. Direct outdoor walk back to `L40` if in `L41` Rocky Waste,
 * 4. Casting a Town Portal scroll/tome (`tsc` / `tbk`) from inventory when deep in a dungeon,
 * 5. Walking back along `ACT2_LEVEL_GRAPH`.
 */
export function returnToLutGholein(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === 40) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // 1. Existing town portal to L40 in current area.
  const existingTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 40,
  )
  if (existingTp !== undefined) {
    const ok = driver.enterPortal(existingTp.unitId, {
      maxFrames: capBudget(driver, 250, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (ok && driver.currentAreaId === 40) return true
  }

  // 2. Current level waypoint -> L40 Lut Gholein.
  if (
    driver.currentAreaId !== 40 &&
    ACT2_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    isPlayerWaypointUnlocked(driver.adapter, 40) &&
    budgetLeft(driver, reserve) > 20
  ) {
    const jumped = driver.useWaypoint(40, {
      maxFrames: capBudget(driver, 550, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === 40) return true
  }

  // 3. Directly adjacent to town (L41 Rocky Waste): walk straight back into L40.
  if (driver.currentAreaId === 41 && budgetLeft(driver, reserve) > 20) {
    const walkedHome = navigateAct2ToLevel(driver, 40, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
    })
    if (walkedHome) return true
  }

  // 4. Deep in a non-waypoint dungeon: use inventory Town Portal scroll (`tsc`) or tome (`tbk`).
  if (driver.currentAreaId !== 40 && budgetLeft(driver, reserve) > 30) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpItem !== undefined) {
      if (driver.useInventoryItem(tpItem.unitId)) {
        safeStepFrames(
          driver,
          12,
          () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 40,
            ),
          reserve,
        )
        const spawnedTp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 40,
        )
        if (spawnedTp !== undefined && budgetLeft(driver, reserve) > 10) {
          const entered = driver.enterPortal(spawnedTp.unitId, {
            maxFrames: capBudget(driver, 180, reserve),
          })
          recordVisitedLevel(visited, driver.currentAreaId)
          if (entered && driver.currentAreaId === 40) return true
        }
      }
    }
  }

  // 5. Fallback: walk back along `ACT2_LEVEL_GRAPH`.
  if (driver.currentAreaId !== 40 && budgetLeft(driver, reserve) > 20) {
    return navigateAct2ToLevel(driver, 40, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
    })
  }

  return driver.currentAreaId === 40
}

/** Locate a specific monster (`classId`) in the current Act 2 level via presets/rooms, then kill it. */
function locateAndKillAct2MonsterByClass(
  driver: BotDriver,
  bossClassId: number,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 2000
  const startFrame = driver.frame
  const levelId = driver.currentAreaId

  const findAliveBoss = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === levelId && m.classId === bossClassId && m.isHostile && !m.isDead,
    )

  const findDeadBoss = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === levelId && m.classId === bossClassId && m.isDead,
    )

  const extraPresetClassIds: readonly number[] =
    bossClassId === ACT2_NPC_AND_BOSS_IDS.RADAMENT
      ? [SUPERUNIQUE_RADAMENT_PRESET_CLASS_ID]
      : bossClassId === ACT2_NPC_AND_BOSS_IDS.MAGGOT_QUEEN
        ? [SUPERUNIQUE_COLDWORM_PRESET_CLASS_ID]
        : bossClassId === ACT2_NPC_AND_BOSS_IDS.SUMMONER
          ? [SUPERUNIQUE_SUMMONER_PRESET_CLASS_ID]
          : []
  const bossRoomPresetIds: readonly number[] =
    bossClassId === ACT2_NPC_AND_BOSS_IDS.RADAMENT
      ? ACT2_RADAMENT_LAIR_PRESET_IDS
      : bossClassId === ACT2_NPC_AND_BOSS_IDS.MAGGOT_QUEEN
        ? ACT2_MAGGOT_LAIR_TREASURE_PRESET_IDS
        : bossClassId === ACT2_NPC_AND_BOSS_IDS.SUMMONER
          ? ACT2_ARCANE_SUMMONER_PRESET_IDS
          : []

  // Locate the boss room's coordinates via `Room2.presets` (matching monster classId OR SuperUnique
  // preset classId `734 + suId`) or canonical `LvlPrest.txt` room preset ID, then traverse U-bend
  // maze corridors cleanly via `exploreAct2MazeTowardPoint` until the boss spawns in `Room1`.
  if (findAliveBoss() === undefined && findDeadBoss() === undefined) {
    const room2s = readGeneratedLevelRooms(driver.adapter, levelId)
    let targetRoomPt: ObservedPoint | null = null
    for (let i = 0; i < room2s.length && targetRoomPt === null; i++) {
      const rm = room2s[i]!
      const pre = rm.presets.find(
        (p) =>
          p.unitType === 1 &&
          (p.classId === bossClassId || extraPresetClassIds.includes(p.classId)),
      )
      if (pre !== undefined) {
        targetRoomPt = { x: pre.x, y: pre.y }
        break
      }
      if (rm.levelPresetId !== null && bossRoomPresetIds.includes(rm.levelPresetId)) {
        targetRoomPt = { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
      }
    }

    if (targetRoomPt !== null && budgetLeft(driver, reserve) > 25) {
      const rem = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
      exploreAct2MazeTowardPoint(
        driver,
        levelId,
        targetRoomPt,
        () => findAliveBoss() !== undefined || findDeadBoss() !== undefined,
        {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
          maxFrames: Math.min(1600, rem),
        },
      )
    }
  }

  // Deterministic room sweep (persisting visited rooms & preferring unpopulated rooms for U-bend mazes).
  const visitedRooms = new Set<number>()
  let sweepPass = 0
  while (
    findAliveBoss() === undefined &&
    findDeadBoss() === undefined &&
    sweepPass++ < 4 &&
    driver.frame - startFrame < maxFrames &&
    budgetLeft(driver, reserve) > 25
  ) {
    const rem = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    driver.exploreCurrentLevel({
      maxFrames: rem,
      engageMonsters: true,
      primarySkillId: opts.primarySkillId,
      visitedRoomExPtrs: visitedRooms,
      preferUnpopulated: true,
      walkMaxFramesPerRoom: 110,
      engageMaxFrames: 200,
      priorityClassIds: [bossClassId],
      stopWhen: () => findAliveBoss() !== undefined || findDeadBoss() !== undefined,
    })
    if (findAliveBoss() !== undefined || findDeadBoss() !== undefined) break
    const allRoom2s = readGeneratedLevelRooms(driver.adapter, levelId)
    let reopened = false
    for (let i = 0; i < allRoom2s.length; i++) {
      if (!allRoom2s[i]!.isPopulated) {
        visitedRooms.delete(allRoom2s[i]!.roomExPtr)
        reopened = true
      }
    }
    if (!reopened && visitedRooms.size >= allRoom2s.length) {
      visitedRooms.clear()
    }
  }

  const isBossReachable = (): boolean => {
    const curBoss = findAliveBoss()
    if (curBoss === undefined) return true
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, curBoss.x, curBoss.y) <= 10) return true
    const grid = readLoadedCollisionGrid(driver.adapter)
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
    const path = findPath(grid, { x: pNow.x, y: pNow.y }, { x: curBoss.x, y: curBoss.y }, {
      arrivalRadius: 8,
      maxNodes: 8000,
      closedDoors,
      allowClosedDoors: true,
    })
    return path.reachedGoal
  }

  let engageIter = 0
  while (
    engageIter++ < 36 &&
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
    // If the boss is loaded in an adjacent room across a dungeon wall (U-bend corridor through
    // unpopulated Room2s), traverse reachable maze corridors until an A* path to the boss opens!
    if (!isBossReachable()) {
      exploreAct2MazeTowardPoint(
        driver,
        levelId,
        { x: boss.x, y: boss.y },
        isBossReachable,
        {
          primarySkillId: opts.primarySkillId,
          reserveFrames: reserve,
          maxFrames: Math.min(1200, rem),
        },
      )
    }
    const curBossAfterMaze = findAliveBoss()
    if (curBossAfterMaze === undefined) {
      return findDeadBoss() !== undefined
    }
    const remWalk = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    const pNowBeforeWalk = driver.observePlayer()
    if (remWalk > 0 && chebyshevDist(pNowBeforeWalk.x, pNowBeforeWalk.y, curBossAfterMaze.x, curBossAfterMaze.y) > 13) {
      driver.walkTo(curBossAfterMaze.x, curBossAfterMaze.y, {
        arrivalRadius: 12,
        maxFrames: Math.min(200, remWalk),
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
        stopWhen: () => {
          const curBoss = findAliveBoss()
          if (curBoss === undefined) return true
          const pNow = driver.observePlayer()
          return chebyshevDist(pNow.x, pNow.y, curBoss.x, curBoss.y) <= 13
        },
      })
    }
    driver.drinkPotionIfNeeded({ hpPct: 75 })
    const remEngage = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
    if (remEngage > 0 && findAliveBoss() !== undefined) {
      // Clear immediate melee blockers around the player first (prioritizing the boss itself)
      // so the bot is never surrounded and killed while tunnel-visioned on `targetClassIds`.
      const pForFight = driver.observePlayer()
      const closeCrowd = readActiveUnits(driver.adapter).monsters.filter(
        (m) =>
          m.levelId === levelId &&
          m.isHostile &&
          m.classId !== bossClassId &&
          chebyshevDist(pForFight.x, pForFight.y, m.x, m.y) <= 10,
      )
      if (closeCrowd.length >= 2) {
        driver.engageMonsters({
          skillId: opts.primarySkillId,
          levelId,
          priorityClassIds: [bossClassId],
          searchRadius: 16,
          maxFrames: Math.min(180, remEngage),
          stopWhen: () => findAliveBoss() === undefined,
        })
      }
      driver.drinkPotionIfNeeded({ hpPct: 75 })
      const remBoss = Math.min(maxFrames - (driver.frame - startFrame), budgetLeft(driver, reserve))
      if (remBoss > 0 && findAliveBoss() !== undefined) {
        driver.engageMonsters({
          skillId: opts.primarySkillId,
          levelId,
          targetClassIds: [bossClassId],
          priorityClassIds: [bossClassId],
          searchRadius: 80,
          maxFrames: Math.min(260, remBoss),
          stopWhen: () => findAliveBoss() === undefined,
        })
      }
    }
    if (driver.frame === frameBefore) break
  }

  return findAliveBoss() === undefined && findDeadBoss() !== undefined
}

/**
 * Goal: `visit-and-clear-levels` for Act 2 (`L40..L74`).
 * Optional start waypoint -> visit every level in `cell.targetLevels` -> clear configured
 * rooms rotating learned skills from `cell.expectedSkills` -> optional return to `L40`.
 */
function runAct2VisitAndClearLevels(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  if (params.startWaypointAreaId !== undefined && driver.currentAreaId !== params.startWaypointAreaId) {
    const jumped = useAct2Waypoint(driver, params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 750),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) {
      notes.push(`waypoint-jump-failed:${String(params.startWaypointAreaId)}`)
    }
  }

  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 2
  const reserveForTownReturn = params.returnToTown === true ? 350 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 40)
  const navTargets = combatTargets.length > 0 ? combatTargets : cell.targetLevels
  let skillCursor = 0

  for (let i = 0; i < navTargets.length && budgetLeft(driver, reserveForTownReturn) > 20; i++) {
    const targetLvl = navTargets[i]!
    const levelsRemaining = navTargets.length - i
    const arrived = navigateAct2ToLevel(driver, targetLvl, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTownReturn,
      stepMaxFrames: Math.max(
        350,
        Math.floor(budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining)),
      ),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== targetLvl) {
      notes.push(`level-not-reached:${String(targetLvl)}`)
      continue
    }

    if (targetLvl === 40) continue

    const perLevelBudget = Math.floor(
      budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining),
    )
    const levelEndFrame = Math.min(driver.maxFrames - reserveForTownReturn, driver.frame + perLevelBudget)

    for (let r = 0; r < roomsPerLevel && driver.frame < levelEndFrame; r++) {
      const remForRoom = Math.max(0, levelEndFrame - driver.frame)
      if (remForRoom <= 10) break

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
        maxFrames: Math.min(
          Math.floor(remForRoom / Math.max(1, roomsPerLevel - r)) + 40,
          remForRoom,
        ),
        findPopulatedRoomIfEmpty: true,
      })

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
                (m) =>
                  m.levelId === targetLvl &&
                  m.isHostile &&
                  chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, m.x, m.y) <= 18,
              ),
          })
        }
      }
    }

    const presetBossId = ACT2_PRESET_BOSS_BY_LEVEL.get(targetLvl)
    if (
      presetBossId !== undefined &&
      cell.expectedMonsters.includes(presetBossId) &&
      driver.frame < levelEndFrame - 20
    ) {
      const bossSkill =
        skillPlan.offensiveSkills.find((sk) => sk === 47) ?? skillPlan.primarySkillId
      locateAndKillAct2MonsterByClass(driver, presetBossId, {
        primarySkillId: bossSkill,
        reserveFrames: reserveForTownReturn,
        maxFrames: Math.max(0, levelEndFrame - driver.frame),
      })
    }
  }

  if (params.returnToTown === true && driver.currentAreaId !== 40) {
    const back = returnToLutGholein(driver, visited, {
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
 * Goal: `quest-a2q1-radaments-lair` (Act 2 Quest 1 — `Woo!` Word 9, `D2Game:0x6FCE7B40`).
 *
 * Full 3-milestone chain:
 * 1. `a2q1-kill-radament`: Descend `L40 -> L47 -> L48 -> L49`, kill `229:radament` -> sets
 *    `w9 & 0x2022` (bits 1+5+13) and drops Book of Skill (`'ass '`) on the ground. Emits
 *    `C2S 0x40` checkpoint BEFORE using `'ass '` so `S2C 0x28` records `w9 & 0x2022`.
 * 2. `a2q1-use-book`: Pick up `'ass '` from ground (`9c/00 -> 9c/04`), consume via `C2S 0x20`
 *    (`+1` skill stat 5, clears bit 5 `0x0020`). Emits `C2S 0x40` checkpoint so `S2C 0x28`
 *    records the bit 5 clear transition!
 * 3. `a2q1-atma-reward`: Return to `L40` Lut Gholein, locate Atma (`176 = 0xB0`), send scroll
 *    `0x14E` -> sets `w9 & 0x0001`. Final `C2S 0x40` checkpoint records `w9 & 0x0001`.
 */
function runQuestA2Q1RadamentsLair(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 550 : 120

  // Descend L40 -> L47 -> L48 -> L49.
  const descentChain = [47, 48, 49]
  for (let i = 0; i < descentChain.length && budgetLeft(driver, returnReserve) > 20; i++) {
    const dest = descentChain[i]!
    const arrived = navigateAct2ToLevel(driver, dest, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 1200,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== dest) {
      notes.push(`a2q1-descent-stopped-before:${String(dest)}`)
      return
    }
  }

  if (driver.currentAreaId !== 49) return

  // Locate and kill Radament (`229:radament`) in Sewers L3.
  const isRadamentFlagSet = (): boolean => (readPlayerQuestWord(driver.adapter, 9) & 0x2022) === 0x2022
  const hasBookOnGround = (): boolean =>
    readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'ass')
  const hasBookInInv = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'ass')

  const killed = locateAndKillAct2MonsterByClass(driver, ACT2_NPC_AND_BOSS_IDS.RADAMENT, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: returnReserve,
    maxFrames: capBudget(driver, 2200, returnReserve),
  })
  if (!killed && !isRadamentFlagSet()) {
    notes.push('a2q1-radament-not-killed')
    return
  }

  // Wait for `w9 & 0x2022`, Book of Skill (`'ass '`) drop, and timer `0x6FCE6010` (12 frames).
  safeStepFrames(driver, 20, () => isRadamentFlagSet() && hasBookOnGround(), returnReserve)
  safeStepFrames(driver, 15, undefined, returnReserve)
  // Checkpoint BEFORE consuming `'ass '` so `S2C 0x28` proves `w9 & 0x2022` (bit 5 SET).
  safeCheckpointQuestLog(driver, state)

  // Clear immediate nearby hostiles if any are standing on the Book of Skill drop.
  if (hasBookOnGround() && budgetLeft(driver, returnReserve) > 40) {
    const book = readActiveUnits(driver.adapter).groundItems.find((it) => it.code === 'ass')
    if (book !== undefined) {
      const nearby = readActiveUnits(driver.adapter).monsters.some(
        (m) => m.levelId === 49 && m.isHostile && chebyshevDist(book.x, book.y, m.x, m.y) <= 8,
      )
      if (nearby) {
        driver.engageMonsters({
          skillId: skillPlan.primarySkillId,
          levelId: 49,
          searchRadius: 14,
          maxFrames: capBudget(driver, 160, returnReserve),
        })
      }
    }
  }

  // Pick up `'ass '` from ground (`9c/00 -> 9c/04`).
  if (hasBookOnGround() && !hasBookInInv() && budgetLeft(driver, returnReserve) > 20) {
    const picked = driver.pickupGroundItem('ass', {
      maxFrames: capBudget(driver, 220, returnReserve),
    })
    if (!picked) {
      notes.push('a2q1-pickup-book-failed')
    }
  }

  // Consume Book of Skill (`'ass '`) via `C2S 0x20` (`+1` skill stat 5, clears bit 5 `0x0020`).
  const bookInInv = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && it.code === 'ass',
  )
  if (bookInInv !== undefined && budgetLeft(driver, returnReserve) > 10) {
    driver.useInventoryItem(bookInInv.unitId)
    safeStepFrames(
      driver,
      8,
      () => (readPlayerQuestWord(driver.adapter, 9) & 0x0020) === 0,
      returnReserve,
    )
    // Checkpoint AFTER consuming `'ass '` so `S2C 0x28` proves bit 5 CLEAR transition!
    safeCheckpointQuestLog(driver, state)
  } else {
    notes.push('a2q1-book-missing-in-inventory')
  }

  if (params.claimReward === false) return

  // Return to L40 Lut Gholein (casts `tsc` TP from L49 or walks back).
  const backHome = returnToLutGholein(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 260,
  })
  if (!backHome) {
    notes.push('a2q1-failed-return-to-lut-gholein')
    return
  }

  // Talk to Atma (`176 = 0xB0`) with scroll `0x14E` -> sets `w9 & 0x0001`.
  const talkedAtma = driver.talkToNpc(ACT2_NPC_AND_BOSS_IDS.ATMA, {
    scrollIds: [ACT2_QUEST_SCROLL_IDS.A2Q1_ATMA_REWARD],
    maxFrames: capBudget(driver, 420, FINAL_CHECKPOINT_RESERVE_FRAMES),
  })
  if (!talkedAtma) {
    notes.push('a2q1-atma-talk-failed')
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Goal: `quest-a2q2-horadric-staff` (Act 2 Quest 2 — `Woo!` Word 10, `D2Game:0x6FCE7ED0`).
 *
 * Stage-driven execution across `A2G2` (Milestones 1–2) and later `A2G5` (Milestones 4–5):
 * - `stage: 'acquire-cube'`: WP -> `L57` Halls of the Dead L2 -> descend to `L60` L3 -> locate
 *   Cube room (`LvlPrest 456..459`), clear immediate guardians, operate `Obj 354` (`0x6FCEA050`)
 *   -> drops `'box '` -> pick up from ground (`9c/00 -> 9c/04` in `L60`).
 * - `stage: 'acquire-staff'`: WP -> `L43` Far Oasis -> descend `L62 -> L63 -> L64` Maggot Lair
 *   L1–L3 -> locate Coldworm treasure chamber (`LvlPrest 505..508`), engage & kill Coldworm the
 *   Burrower (`284:maggotqueen1`), operate `Obj 356` (`0x6FCEA170`) -> drops `'msf '` -> pick up
 *   from ground (`9c/00 -> 9c/04` in `L64`).
 */
function runQuestA2Q2HoradricStaff(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const stage = params.stage ?? 'acquire-cube'
  const reserve = FINAL_CHECKPOINT_RESERVE_FRAMES + 4

  if (params.startWaypointAreaId !== undefined && driver.currentAreaId !== params.startWaypointAreaId) {
    const jumped = useAct2Waypoint(driver, params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 750, reserve),
      reserveFrames: reserve,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) {
      notes.push(`a2q2-waypoint-jump-failed:${String(params.startWaypointAreaId)}`)
      return
    }
  }

  const locateAndOpenQuestChest = (cfg: {
    readonly targetLevelId: number
    readonly chestObjectClassId: number
    readonly roomPresetIds: readonly number[]
    readonly itemCode: string
    readonly guardianBossClassId?: number | undefined
  }): void => {
    const findChest = () =>
      readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === cfg.targetLevelId && o.classId === cfg.chestObjectClassId,
      )
    const hasItemOnGround = (): boolean =>
      readActiveUnits(driver.adapter).groundItems.some((it) => it.code === cfg.itemCode)
    const hasItemInInv = (): boolean =>
      readPlayerInventoryItems(driver.adapter).some(
        (it) => it.isInventory && it.code === cfg.itemCode,
      )

    if (findChest() === undefined && budgetLeft(driver, reserve) > 40) {
      const room2s = readGeneratedLevelRooms(driver.adapter, cfg.targetLevelId)
      let targetPt: ObservedPoint | null = null
      for (let i = 0; i < room2s.length; i++) {
        const rm = room2s[i]!
        const objPre = rm.presets.find(
          (p) => p.unitType === 2 && p.classId === cfg.chestObjectClassId,
        )
        if (objPre !== undefined) {
          targetPt = { x: objPre.x, y: objPre.y }
          break
        }
        if (rm.levelPresetId !== null && cfg.roomPresetIds.includes(rm.levelPresetId)) {
          targetPt = { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
        }
      }
      if (targetPt === null) {
        const p = driver.observePlayer()
        targetPt = { x: p.x, y: p.y }
      }
      exploreAct2MazeTowardPoint(
        driver,
        cfg.targetLevelId,
        targetPt,
        () => findChest() !== undefined,
        {
          primarySkillId: skillPlan.primarySkillId,
          reserveFrames: reserve,
          maxFrames: capBudget(driver, 2200, reserve),
        },
      )
    }

    const chest = findChest()
    if (chest === undefined) {
      notes.push(`a2q2-chest-not-found:${String(cfg.chestObjectClassId)}`)
      return
    }

    // Before approaching a guardian boss room (`Coldworm` in L64), top up via belt potion /
    // safe mana regen at the entry corridor so the Sorceress has enough mana for 5+ Fire Balls
    // (`47`, 9.5 mana each) and does not stall out of mana inside the boss chamber.
    if (cfg.guardianBossClassId !== undefined && budgetLeft(driver, reserve) > 120) {
      driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 55 })
      const hasImmediateThreat = (): boolean => {
        const pNow = driver.observePlayer()
        return readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === cfg.targetLevelId &&
            m.isHostile &&
            !m.isDead &&
            chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 14,
        )
      }
      if (driver.observePlayer().mana < 65 && !hasImmediateThreat()) {
        safeStepFrames(
          driver,
          Math.min(480, Math.max(0, budgetLeft(driver, reserve) - 600)),
          () => driver.observePlayer().mana >= 65 || hasImmediateThreat(),
          reserve,
        )
      }
    }

    // Approach chest chamber and clear guardian boss + immediate room pack so pickup is clean.
    // When a Cold-Immune guardian boss (Coldworm, ColdRes=115, FireRes=0) guards the chest,
    // engage from standoff range with Fire Ball (`47`) if learned so Frozen Orb (`64`) does not
    // drain mana against a Cold-Immune boss.
    const bossSkillId =
      cfg.guardianBossClassId !== undefined &&
      driver.observePlayer().learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
        ? 47
        : skillPlan.primarySkillId

    if (budgetLeft(driver, reserve) > 40) {
      driver.walkTo(chest.x, chest.y, {
        arrivalRadius: cfg.guardianBossClassId !== undefined ? 14 : 6,
        maxFrames: capBudget(driver, 420, reserve),
        engageBlockingMonsters: true,
        primarySkillId: bossSkillId,
      })
    }

    if (cfg.guardianBossClassId !== undefined && budgetLeft(driver, reserve) > 40) {
      const bossId = cfg.guardianBossClassId
      const isBossAlive = (): boolean =>
        readActiveUnits(driver.adapter).monsters.some(
          (m) => m.levelId === cfg.targetLevelId && m.classId === bossId && m.isHostile && !m.isDead,
        )
      if (isBossAlive()) {
        driver.engageMonsters({
          skillId: bossSkillId,
          levelId: cfg.targetLevelId,
          priorityClassIds: [bossId],
          searchRadius: 24,
          maxFrames: capBudget(driver, 420, reserve),
          stopWhen: () => !isBossAlive(),
        })
      }
      if (isBossAlive() && budgetLeft(driver, reserve) > 40) {
        locateAndKillAct2MonsterByClass(driver, bossId, {
          primarySkillId: bossSkillId,
          reserveFrames: reserve,
          maxFrames: capBudget(driver, 400, reserve),
        })
      }
      driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 35 })
    } else if (budgetLeft(driver, reserve) > 40) {
      driver.engageMonsters({
        skillId: skillPlan.primarySkillId,
        levelId: cfg.targetLevelId,
        searchRadius: 16,
        maxFrames: capBudget(driver, 280, reserve),
      })
    }

    // Operate quest chest (`C2S 0x13`) -> drops quest item onto ground.
    const liveChest = findChest() ?? chest
    if (!hasItemOnGround() && !hasItemInInv() && budgetLeft(driver, reserve) > 20) {
      const operated = driver.operateObject(liveChest.unitId, {
        maxFrames: capBudget(driver, 280, reserve),
        waitForMode: 2,
      })
      if (!operated) {
        notes.push(`a2q2-operate-chest-failed:${String(cfg.chestObjectClassId)}`)
      }
      safeStepFrames(driver, 15, () => hasItemOnGround(), reserve)
    }

    // Clear any leftover hostile sitting directly on top of the dropped quest item.
    const drop = readActiveUnits(driver.adapter).groundItems.find((it) => it.code === cfg.itemCode)
    if (drop !== undefined && budgetLeft(driver, reserve) > 30) {
      const crowded = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === cfg.targetLevelId &&
          m.isHostile &&
          chebyshevDist(drop.x, drop.y, m.x, m.y) <= 5,
      )
      if (crowded) {
        driver.engageMonsters({
          skillId: bossSkillId,
          levelId: cfg.targetLevelId,
          searchRadius: 12,
          maxFrames: capBudget(driver, 120, reserve),
        })
      }
    }

    driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 35 })

    // Pick up quest item from ground (`9c/00 -> 9c/04` in `cfg.targetLevelId`).
    if (hasItemOnGround() && !hasItemInInv() && budgetLeft(driver, reserve) > 20) {
      const picked = driver.pickupGroundItem(cfg.itemCode, {
        maxFrames: capBudget(driver, 260, reserve),
      })
      if (picked === null) {
        notes.push(`a2q2-pickup-failed:${cfg.itemCode}`)
      }
    }
    if (!hasItemInInv()) {
      notes.push(`a2q2-item-missing-in-inv:${cfg.itemCode}`)
    }
    safeCheckpointQuestLog(driver, state)
  }

  if (stage === 'acquire-cube') {
    const descent = [57, 60]
    for (let i = 0; i < descent.length && budgetLeft(driver, reserve) > 20; i++) {
      const dest = descent[i]!
      if (driver.currentAreaId === dest) {
        recordVisitedLevel(visited, dest)
        continue
      }
      const arrived = navigateAct2ToLevel(driver, dest, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: reserve,
        stepMaxFrames: 1600,
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!arrived || driver.currentAreaId !== dest) {
        notes.push(`a2q2-cube-descent-stopped-before:${String(dest)}`)
        return
      }
    }
    if (driver.currentAreaId !== 60) return
    locateAndOpenQuestChest({
      targetLevelId: 60,
      chestObjectClassId: ACT2_QUEST_OBJECT_IDS.HORADRIC_CUBE_CHEST,
      roomPresetIds: ACT2_HORADRIC_CUBE_ROOM_PRESET_IDS,
      itemCode: 'box',
    })
    return
  }

  if (stage === 'acquire-staff') {
    const descent = [43, 62, 63, 64]
    for (let i = 0; i < descent.length && budgetLeft(driver, reserve) > 20; i++) {
      const dest = descent[i]!
      if (driver.currentAreaId === dest) {
        recordVisitedLevel(visited, dest)
        continue
      }
      const arrived = navigateAct2ToLevel(driver, dest, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: reserve,
        stepMaxFrames: dest === 62 ? 1200 : 1800,
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!arrived || driver.currentAreaId !== dest) {
        notes.push(`a2q2-staff-descent-stopped-before:${String(dest)}`)
        return
      }
    }
    if (driver.currentAreaId !== 64) return
    // Recover mana at the safe L64 entrance stairs before pushing into Coldworm's chamber,
    // so Fire Ball (`47`) kills Coldworm & Scarabs in one clean burst without running OOM.
    driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 60 })
    const hasL64EntryThreat = (): boolean => {
      const pNow = driver.observePlayer()
      return readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 64 &&
          m.isHostile &&
          !m.isDead &&
          chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 14,
      )
    }
    if (driver.observePlayer().mana < 110 && !hasL64EntryThreat() && budgetLeft(driver, reserve) > 1200) {
      safeStepFrames(
        driver,
        Math.min(750, Math.max(0, budgetLeft(driver, reserve) - 1200)),
        () => driver.observePlayer().mana >= 110 || hasL64EntryThreat(),
        reserve,
      )
    }
    locateAndOpenQuestChest({
      targetLevelId: 64,
      chestObjectClassId: ACT2_QUEST_OBJECT_IDS.HORADRIC_STAFF_CHEST,
      roomPresetIds: ACT2_MAGGOT_LAIR_TREASURE_PRESET_IDS,
      itemCode: 'msf',
      guardianBossClassId: ACT2_NPC_AND_BOSS_IDS.MAGGOT_QUEEN,
    })
    return
  }

  if (stage === 'transmute-and-orifice') {
    runTransmuteStaffAndOpenOrifice(driver, cell, visited, state, notes, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserve,
    })
    return
  }

  notes.push(`a2q2-unsupported-stage:${stage}`)
}

/**
 * Walk toward a known Lut Gholein (`L40`) town NPC offset so its `Room1` loads before invoking
 * `BotDriver.talkToNpc` (avoids wide town searches when NPCs like Drognan sit outside spawn ring).
 */
function walkAndTalkToLutGholeinNpc(
  driver: BotDriver,
  npcClassId: number,
  offsetX: number,
  offsetY: number,
  scrollIds: readonly number[],
  opts: { readonly maxFrames: number; readonly reserveFrames: number },
): boolean {
  if (driver.currentAreaId !== 40) return false
  const startFrame = driver.frame
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, startFrame + opts.maxFrames)
  const findNpc = () =>
    readActiveUnits(driver.adapter).npcs.find(
      (n) => n.levelId === 40 && n.classId === npcClassId,
    )

  const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
  if (l40 !== undefined && endFrame - driver.frame > 40) {
    const targetX = l40.subX + offsetX
    const targetY = l40.subY + offsetY
    const pNow = driver.observePlayer()
    const loadedNpc = findNpc()
    const alreadyClose =
      loadedNpc !== undefined && chebyshevDist(pNow.x, pNow.y, loadedNpc.x, loadedNpc.y) <= 8
    if (!alreadyClose) {
      // When returning via Town Portal onto the Lut Gholein TP pad (`subX+128, subY+53`), a
      // central courtyard building wall blocks the straight diagonal NW to Drognan
      // (`subX+88, subY+28`). Stage south onto the open central plaza diagonal
      // (`subX+125, subY+68` -> `subX+107, subY+50`) before walking directly to Drognan.
      if (
        npcClassId === ACT2_NPC_AND_BOSS_IDS.DROGNAN &&
        pNow.x >= l40.subX + 112 &&
        pNow.y <= l40.subY + 62
      ) {
        const plazaPts: readonly ObservedPoint[] = [
          { x: l40.subX + 125, y: l40.subY + 68 },
          { x: l40.subX + 107, y: l40.subY + 50 },
        ]
        for (let s = 0; s < plazaPts.length && endFrame - driver.frame > 60; s++) {
          const pt = plazaPts[s]!
          driver.walkTo(pt.x, pt.y, {
            arrivalRadius: 5,
            maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame - 60)),
            allowedLevelIds: new Set([40]),
            engageBlockingMonsters: false,
          })
        }
      }
      driver.walkTo(targetX, targetY, {
        arrivalRadius: 6,
        maxFrames: Math.min(560, Math.max(0, endFrame - driver.frame - 260)),
        allowedLevelIds: new Set([40]),
        engageBlockingMonsters: false,
        stopWhen: () => {
          const n = findNpc()
          if (n === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, n.x, n.y) <= 8
        },
      })
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const rem = Math.max(0, endFrame - driver.frame)
    if (rem < 10) return false
    if (
      driver.talkToNpc(npcClassId, {
        scrollIds,
        maxFrames: rem,
      })
    ) {
      return true
    }
  }
  return false
}

/**
 * Goal: `quest-a2q3-tainted-sun` (Act 2 Quest 3 — `Woo!` Word 11, `D2Game:0x6FCE7480`).
 *
 * Full 3-milestone A2Q3 chain + A2Q2 Milestone 3 (`a2q2-acquire-amulet`):
 * 1. `a2q3-enter-eclipse`: Enter `L44` Lost City with `w11` open -> schedules & fires eclipse
 *    timer (`0x6FCE6AF0`), setting `w11 & 0x0004` (`C2S 0x40` checkpoint emitted).
 * 2. `a2q3-smash-altar` + `a2q2-acquire-amulet`: Traverse `L44 -> L45 -> L58 -> L61`, locate &
 *    operate `Obj 149` Tainted Sun Altar (`0x6FCE76B0`) -> sets `w11 & 0x2002` + drops `'vip '`
 *    Viper Amulet -> emit `C2S 0x40` checkpoint -> pick up `'vip '` from ground (`9c/00 -> 9c/04`).
 * 3. `a2q3-drognan-complete`: Return to `L40` Lut Gholein (inventory `tsc` Town Portal), talk to
 *    Drognan (`177 = 0xB1`) with completion scroll `0x173` (`D2Game:0x6FD241F8` grp[3] &
 *    `0x6FCE6B30`) -> sets `w11 & 0x0001` -> emit `C2S 0x40` checkpoint.
 */
function runQuestA2Q3TaintedSun(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 950 : 120
  const wpStart = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 44

  // 1. Jump to L44 Lost City so A2Q3 eclipse timer starts cleanly.
  if (driver.currentAreaId !== wpStart) {
    const jumped = useAct2Waypoint(driver, wpStart, {
      maxFrames: capBudget(driver, 750, returnReserve),
      reserveFrames: returnReserve,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped || driver.currentAreaId !== wpStart) {
      notes.push(`a2q3-waypoint-jump-failed:${String(wpStart)}`)
      return
    }
  }

  let eclipseCheckpointed = false
  const maybeCheckpointEclipse = (): void => {
    if (!eclipseCheckpointed && (readPlayerQuestWord(driver.adapter, 11) & 0x0004) !== 0) {
      safeCheckpointQuestLog(driver, state)
      eclipseCheckpointed = true
    }
  }

  // 2. Traverse L44 -> L45 (Valley of Snakes) -> L58 (Claw Viper L1) -> L61 (Claw Viper L2).
  const descent = [45, 58, 61]
  for (let i = 0; i < descent.length && budgetLeft(driver, returnReserve) > 25; i++) {
    const dest = descent[i]!
    const arrived = navigateAct2ToLevel(driver, dest, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: dest === 61 ? 1800 : 1200,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    maybeCheckpointEclipse()
    if (!arrived || driver.currentAreaId !== dest) {
      notes.push(`a2q3-descent-stopped-before:${String(dest)}`)
      return
    }
  }

  if (driver.currentAreaId !== 61) return

  // Ensure eclipse bit (`w11 & 0x0004`) was observed & checkpointed before smashing the altar.
  if (!eclipseCheckpointed && budgetLeft(driver, returnReserve) > 40) {
    safeStepFrames(
      driver,
      360,
      () => (readPlayerQuestWord(driver.adapter, 11) & 0x0004) !== 0,
      returnReserve,
    )
    maybeCheckpointEclipse()
  }

  // 3. Locate Obj 149 Tainted Sun Altar in L61, clear surrounding Claw Vipers/Fangskin, and operate it.
  const findAltar = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 61 && o.classId === ACT2_QUEST_OBJECT_IDS.TAINTED_SUN_ALTAR,
    )
  const isAltarSmashed = (): boolean => (readPlayerQuestWord(driver.adapter, 11) & 0x2002) === 0x2002
  const hasVipOnGround = (): boolean =>
    readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'vip')
  const hasVipOwned = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some(
      (it) => (it.isInventory || it.isEquipped) && it.code === 'vip',
    )

  driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 50 })

  if (findAltar() === undefined && budgetLeft(driver, returnReserve) > 40) {
    const room2s = readGeneratedLevelRooms(driver.adapter, 61)
    let altarPt: ObservedPoint | null = null
    for (let i = 0; i < room2s.length; i++) {
      const rm = room2s[i]!
      const pre = rm.presets.find(
        (p) => p.unitType === 2 && p.classId === ACT2_QUEST_OBJECT_IDS.TAINTED_SUN_ALTAR,
      )
      if (pre !== undefined) {
        altarPt = { x: pre.x, y: pre.y }
        break
      }
      if (rm.levelPresetId !== null && ACT2_CLAW_VIPER_ALTAR_PRESET_IDS.includes(rm.levelPresetId)) {
        altarPt = { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
      }
    }
    if (altarPt !== null) {
      exploreAct2MazeTowardPoint(
        driver,
        61,
        altarPt,
        () => findAltar() !== undefined,
        {
          primarySkillId: skillPlan.primarySkillId,
          reserveFrames: returnReserve,
          maxFrames: capBudget(driver, 900, returnReserve),
        },
      )
    }
  }

  const altar = findAltar()
  if (altar === undefined) {
    notes.push('a2q3-altar-not-found')
    return
  }

  // Approach the altar clearing immediate threats (Fangskin & vipers) cleanly.
  if (budgetLeft(driver, returnReserve) > 40) {
    driver.walkTo(altar.x, altar.y, {
      arrivalRadius: 8,
      maxFrames: capBudget(driver, 360, returnReserve),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
  }
  driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 40 })
  if (budgetLeft(driver, returnReserve) > 40) {
    const nearbyHostiles = readActiveUnits(driver.adapter).monsters.some(
      (m) => m.levelId === 61 && m.isHostile && chebyshevDist(altar.x, altar.y, m.x, m.y) <= 12,
    )
    if (nearbyHostiles) {
      driver.engageMonsters({
        skillId: skillPlan.primarySkillId,
        levelId: 61,
        searchRadius: 16,
        maxFrames: capBudget(driver, 320, returnReserve),
      })
    }
  }
  driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 40 })

  // Operate Obj 149 Tainted Sun Altar -> `w11 & 0x2002` + drops `'vip '` Viper Amulet.
  const liveAltar = findAltar() ?? altar
  if (!isAltarSmashed() && budgetLeft(driver, returnReserve) > 25) {
    const operated = driver.operateObject(liveAltar.unitId, {
      maxFrames: capBudget(driver, 260, returnReserve),
    })
    if (!operated && !isAltarSmashed()) {
      notes.push('a2q3-operate-altar-failed')
    }
    safeStepFrames(
      driver,
      25,
      () => isAltarSmashed() && hasVipOnGround(),
      returnReserve,
    )
    // Allow timer `0x6FCE5E30` (10 ticks) to settle cleanly.
    safeStepFrames(driver, 15, undefined, returnReserve)
  }

  // Checkpoint BEFORE Drognan turn-in so `S2C 0x28` proves `w11 & 0x2002` (`a2q3-smash-altar`).
  safeCheckpointQuestLog(driver, state)

  // Pick up `'vip '` Viper Amulet from ground onto cursor (`C2S 0x16 toCursor=1` -> `9c/01`) and
  // place into a free inventory grid slot (`C2S 0x18 invPage=0` -> `9c/04`) so the empty amulet
  // slot does not auto-equip it directly via `9d/06` and Option A ground-origin pickup (`9c/00 ->
  // 9c/01/04` in L61) cleanly proves `a2q2-acquire-amulet`!
  if (hasVipOnGround() && !hasVipOwned() && budgetLeft(driver, returnReserve) > 30) {
    const vipDrop = readActiveUnits(driver.adapter).groundItems.find((it) => it.code === 'vip')
    if (vipDrop !== undefined) {
      const crowded = readActiveUnits(driver.adapter).monsters.some(
        (m) => m.levelId === 61 && m.isHostile && chebyshevDist(vipDrop.x, vipDrop.y, m.x, m.y) <= 5,
      )
      if (crowded) {
        driver.engageMonsters({
          skillId: skillPlan.primarySkillId,
          levelId: 61,
          searchRadius: 12,
          maxFrames: capBudget(driver, 120, returnReserve),
        })
      }
    }
    const pickedItem = driver.pickupGroundItem('vip', {
      toCursor: true,
      maxFrames: capBudget(driver, 240, returnReserve),
    })
    if (pickedItem === null) {
      notes.push('a2q3-pickup-vip-failed')
    } else if (driver.observePlayer().cursorItemUnitId === pickedItem.unitId) {
      const slot = findFreeInventoryGridSlot(
        readPlayerInventoryItems(driver.adapter),
        'vip',
        (code) => {
          const meta = driver.adapter.bridge.tables.getItemBaseMeta(code.trim())
          return {
            invWidth: meta !== undefined ? meta.invWidth : 1,
            invHeight: meta !== undefined ? meta.invHeight : 1,
          }
        },
      )
      if (slot !== null && budgetLeft(driver, returnReserve) > 5) {
        driver.sendC2S(
          encodeC2sPlaceCursorInBuffer(pickedItem.unitId, slot.x, slot.y, C2S_INV_PAGE_INVENTORY),
        )
        safeStepFrames(
          driver,
          6,
          () => driver.observePlayer().cursorItemUnitId === 0,
          returnReserve,
        )
      }
    }
  }
  if (!hasVipOwned()) {
    notes.push('a2q3-vip-missing-in-inv')
  }

  if (params.claimReward === false) return

  // 4. Return to L40 Lut Gholein (inventory `tsc` Town Portal).
  const backHome = returnToLutGholein(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 680,
  })
  if (!backHome || driver.observePlayer().areaId !== 40) {
    notes.push('a2q3-failed-return-to-lut-gholein')
    return
  }

  // 5. Talk to Drognan (`177 = 0xB1`) with completion scroll `0x173` -> sets `w11 & 0x0001`.
  const talkedDrognan = walkAndTalkToLutGholeinNpc(
    driver,
    ACT2_NPC_AND_BOSS_IDS.DROGNAN,
    LUT_GHOLEIN_DROGNAN_OFFSET_X,
    LUT_GHOLEIN_DROGNAN_OFFSET_Y,
    [ACT2_QUEST_SCROLL_IDS.A2Q3_DROGNAN_COMPLETE],
    {
      maxFrames: capBudget(driver, 1100, FINAL_CHECKPOINT_RESERVE_FRAMES),
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    },
  )
  if (!talkedDrognan) {
    notes.push('a2q3-drognan-talk-failed')
  }
  safeStepFrames(
    driver,
    8,
    () => (readPlayerQuestWord(driver.adapter, 11) & 0x0001) !== 0,
    FINAL_CHECKPOINT_RESERVE_FRAMES,
  )
  safeCheckpointQuestLog(driver, state)
}

/**
 * Goal: `quest-a2q4-arcane-sanctuary` (Act 2 Quest 4 — `Woo!` Word 12, `D2Game:0x6FCE9400`).
 *
 * Stage `'enter-arcane'` (`K8a-5` / `SPEC.md` §3.5 #3 Harem Traversal Guard):
 * 1. `a2q4-drognan-jerhyn`: In `L40` with `w12` open at start, talk to Drognan (`177`, `0x175`)
 *    to unlock Palace barrier `Obj 318` (`mode 0 -> 2`), then talk to Jerhyn (`201`, `0x179`).
 * 2. `a2q4-enter-arcane`: Strictly walk `L40 -> L50 (Harem L1) -> L51 (Harem L2) -> L52 (Palace
 *    Cellar L1) -> L53 (Palace Cellar L2) -> L54 (Palace Cellar L3)` with `allowWaypoints: false`
 *    (NEVER shortcutting via `L52` WP!), locate `Obj 298` Arcane Sanctuary Portal in `L54`, open
 *    (`mode 0 -> 2` if closed) and step through into `L74` Arcane Sanctuary -> sets `w12 & 0x0020`!
 */
function runQuestA2Q4ArcaneSanctuary(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const stage = params.stage ?? 'enter-arcane'
  const reserve = FINAL_CHECKPOINT_RESERVE_FRAMES + 4

  if (stage === 'horazons-journal') {
    runArcaneSummonerAndHorazonsJournal(driver, cell, visited, state, notes, {
      completeSummonerInTown: false,
    })
    return
  }

  if (stage !== 'enter-arcane') {
    notes.push(`a2q4-unsupported-stage:${stage}`)
    return
  }

  // Ensure we start in L40 Lut Gholein.
  if (driver.currentAreaId !== 40) {
    const back = returnToLutGholein(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserve,
    })
    if (!back) {
      notes.push('a2q4-not-in-lut-gholein')
      return
    }
  }

  // 1. Talk to Drognan (`177`, scroll `0x175`) -> opens Obj 318 palace barrier + sets `w12 & 0x0004`.
  const talkedDrognan = walkAndTalkToLutGholeinNpc(
    driver,
    ACT2_NPC_AND_BOSS_IDS.DROGNAN,
    LUT_GHOLEIN_DROGNAN_OFFSET_X,
    LUT_GHOLEIN_DROGNAN_OFFSET_Y,
    [ACT2_QUEST_SCROLL_IDS.A2Q4_DROGNAN_HAREM],
    {
      maxFrames: capBudget(driver, 520, reserve),
      reserveFrames: reserve,
    },
  )
  if (!talkedDrognan) {
    notes.push('a2q4-drognan-0x175-failed')
    return
  }

  // 2. Talk to Jerhyn (`201`, scroll `0x179`) -> sets `w12 & 0x0008`.
  const talkedJerhyn = walkAndTalkToLutGholeinNpc(
    driver,
    ACT2_NPC_AND_BOSS_IDS.JERHYN,
    LUT_GHOLEIN_JERHYN_OFFSET_X,
    LUT_GHOLEIN_JERHYN_OFFSET_Y,
    [ACT2_QUEST_SCROLL_IDS.A2Q4_JERHYN_HAREM],
    {
      maxFrames: capBudget(driver, 520, reserve),
      reserveFrames: reserve,
    },
  )
  if (!talkedJerhyn) {
    notes.push('a2q4-jerhyn-0x179-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)

  // 3. Stage up to Palace doorway (`L40 -> L50`) and strictly walk `L50 -> L51 -> L52 -> L53 -> L54`
  //    with `allowWaypoints: false` (SPEC §3.5 #3 Harem Traversal Guard).
  const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
  if (l40 !== undefined && budgetLeft(driver, reserve) > 40) {
    driver.walkTo(
      l40.subX + LUT_GHOLEIN_PALACE_DOOR_OFFSET_X,
      l40.subY + LUT_GHOLEIN_PALACE_DOOR_OFFSET_Y,
      {
        arrivalRadius: 6,
        maxFrames: capBudget(driver, 260, reserve),
        allowedLevelIds: new Set([40]),
        engageBlockingMonsters: false,
      },
    )
  }

  const haremChain = [50, 51, 52, 53, 54]
  for (let i = 0; i < haremChain.length && budgetLeft(driver, reserve) > 30; i++) {
    const dest = haremChain[i]!
    const arrived = navigateAct2ToLevel(driver, dest, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 1100,
      allowWaypoints: false,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== dest) {
      notes.push(`a2q4-harem-walk-stopped-before:${String(dest)}`)
      return
    }
  }

  if (driver.currentAreaId !== 54) return

  // 4. In L54 Palace Cellar L3: locate Obj 298 Arcane Sanctuary Portal (center chamber) AND
  //    explore maze corridors until a terrain path reaches Obj 298 (L54 is a 4x4 walled room
  //    grid so Obj 298 often loads across a wall before the doorway corridor is populated!),
  //    open it (`0 -> 2` if needed), and enter L74 Arcane Sanctuary -> sets `w12 & 0x0020`!
  const findArcanePortal = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 54 && o.classId === ACT2_QUEST_OBJECT_IDS.ARCANE_SANCTUARY_PORTAL,
    )

  const isArcanePortalReachable = (): boolean => {
    const portal = findArcanePortal()
    if (portal === undefined) return false
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, portal.x, portal.y) <= 8) return true
    const terrainGrid = createTerrainOnlyCollisionView(readLoadedCollisionGrid(driver.adapter))
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
    const path = findPath(terrainGrid, { x: pNow.x, y: pNow.y }, { x: portal.x, y: portal.y }, {
      arrivalRadius: 4,
      maxNodes: 15000,
      closedDoors,
      allowClosedDoors: true,
    })
    return path.reachedGoal
  }

  if (!isArcanePortalReachable() && budgetLeft(driver, reserve) > 40) {
    const l54 = readActLevels(driver.adapter).find((l) => l.levelId === 54)
    const loadedPortal = findArcanePortal()
    const centerPt: ObservedPoint =
      loadedPortal !== undefined
        ? { x: loadedPortal.x, y: loadedPortal.y }
        : l54 !== undefined
          ? { x: l54.subX + (l54.subW >> 1), y: l54.subY + (l54.subH >> 1) }
          : { x: driver.observePlayer().x, y: driver.observePlayer().y }
    exploreAct2MazeTowardPoint(
      driver,
      54,
      centerPt,
      isArcanePortalReachable,
      {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: reserve,
        maxFrames: capBudget(driver, 1500, reserve),
      },
    )
  }

  const portalObj = findArcanePortal()
  if (portalObj === undefined) {
    notes.push('a2q4-arcane-portal-not-found')
    return
  }

  // Approach portal clearing Fire Eye & guards blocking the center sanctuary tiles.
  if (budgetLeft(driver, reserve) > 40) {
    driver.walkTo(portalObj.x, portalObj.y, {
      arrivalRadius: 6,
      maxFrames: capBudget(driver, 360, reserve),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
  }
  driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 40 })
  if (budgetLeft(driver, reserve) > 40) {
    const guards = readActiveUnits(driver.adapter).monsters.some(
      (m) => m.levelId === 54 && m.isHostile && chebyshevDist(portalObj.x, portalObj.y, m.x, m.y) <= 10,
    )
    if (guards) {
      driver.engageMonsters({
        skillId: skillPlan.primarySkillId,
        levelId: 54,
        searchRadius: 14,
        maxFrames: capBudget(driver, 260, reserve),
      })
    }
  }

  // First click opens Obj 298 (`D2Game_6FC8D620` mode `0 -> 1 -> 2`) when animMode === 0.
  const livePortal = findArcanePortal() ?? portalObj
  if (livePortal.animMode === 0 && budgetLeft(driver, reserve) > 30) {
    driver.operateObject(livePortal.unitId, {
      maxFrames: capBudget(driver, 220, reserve),
      waitForMode: 2,
    })
  }

  // Second click enters Obj 298 -> L74 Arcane Sanctuary (`w12 & 0x0020`).
  if (driver.currentAreaId === 54 && budgetLeft(driver, reserve) > 20) {
    const entered = useRedOrSpecialPortal(
      driver,
      ACT2_QUEST_OBJECT_IDS.ARCANE_SANCTUARY_PORTAL,
      74,
      {
        maxFrames: capBudget(driver, 320, reserve),
      },
    )
    if (!entered.ok || driver.observePlayer().areaId !== 74) {
      notes.push('a2q4-enter-arcane-portal-failed')
    }
  }
  recordVisitedLevel(visited, driver.currentAreaId)
  safeStepFrames(
    driver,
    10,
    () => driver.currentAreaId === 74 && (readPlayerQuestWord(driver.adapter, 12) & 0x0020) !== 0,
    FINAL_CHECKPOINT_RESERVE_FRAMES,
  )
  safeCheckpointQuestLog(driver, state)
}

/**
 * Deterministically traverse `L74` Arcane Sanctuary along any of the 4 branches toward `targetPt`,
 * clearing narrow-stairway blockers and operating teleporter pads (`Obj 192, 304, 305, 306`,
 * `OperateFn=27`, `D2Game:0x6FC8BE40`) via `C2S 0x13` whenever the current island has no direct
 * walkable frontier closer to `targetPt`.
 */
function exploreAct2ArcaneTowardPoint(
  driver: BotDriver,
  targetPt: ObservedPoint,
  stopWhen: () => boolean,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  const startFrame = driver.frame
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, startFrame + opts.maxFrames)
  if (stopWhen()) return true

  const usedPadUnitIds = new Set<number>()
  const clearSkill = opts.primarySkillId
  for (let pass = 0; pass < 36 && driver.frame < endFrame; pass++) {
    if (stopWhen()) return true
    if (driver.currentAreaId !== 74) break

    driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 40 })
    const pStart = driver.observePlayer()
    if (pStart.hp <= 0) break

    const hasThreatWithin = (radius: number): boolean => {
      const pNow = driver.observePlayer()
      return readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 74 &&
          m.isHostile &&
          !m.isDead &&
          chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= radius,
      )
    }

    // Clear nearby monsters from standoff range BEFORE walking through narrow Arcane stairs,
    // preventing free melee hits from Goatmen/Wraiths and keeping HP high for The Summoner.
    if (hasThreatWithin(11) && pStart.mana >= 28 && endFrame - driver.frame > 40) {
      driver.engageMonsters({
        skillId: clearSkill,
        levelId: 74,
        searchRadius: 15,
        maxFrames: Math.min(160, Math.max(0, endFrame - driver.frame)),
        stopWhen: () => stopWhen() || !hasThreatWithin(12) || driver.observePlayer().mana < 28,
      })
      if (stopWhen()) return true
    }

    // Recover mana safely between hops when low so Wraiths (`40`, mana-draining) never catch
    // the caster out of mana on narrow Arcane Sanctuary stairs.
    const pAfterFight = driver.observePlayer()
    if (pAfterFight.hp <= 0) break
    if (pAfterFight.mana < 85 && !hasThreatWithin(13) && endFrame - driver.frame > 200) {
      safeStepFrames(
        driver,
        Math.min(200, endFrame - driver.frame - 120),
        () => driver.observePlayer().mana >= 135 || hasThreatWithin(12),
        opts.reserveFrames,
      )
    }

    const beforePos = driver.observePlayer()
    const remExplore = Math.min(240, Math.max(0, endFrame - driver.frame))
    if (remExplore <= 0) break

    const stopOnTargetOrAmbush = (): boolean =>
      stopWhen() || (driver.observePlayer().mana >= 30 && hasThreatWithin(9))

    exploreAct2MazeTowardPoint(driver, 74, targetPt, stopOnTargetOrAmbush, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: opts.reserveFrames,
      maxFrames: remExplore,
    })
    if (stopWhen()) return true
    if (driver.currentAreaId !== 74 || driver.frame >= endFrame - 20) break

    // If we stopped early because an ambush came into range, or made walkable progress toward
    // the Summoner arm, loop back to clear/walk cleanly before considering teleporter pads.
    const plr = driver.observePlayer()
    if (plr.hp <= 0) break
    if (
      hasThreatWithin(11) ||
      distSq(plr.x, plr.y, targetPt.x, targetPt.y) + 12 * 12 < distSq(beforePos.x, beforePos.y, targetPt.x, targetPt.y)
    ) {
      continue
    }

    // Check if an active Arcane Sanctuary teleporter pad (`Obj 192/304/305/306`, `operateFn=27`)
    // is reachable on the current island and has not been used yet.
    const terrainGrid = createTerrainOnlyCollisionView(readLoadedCollisionGrid(driver.adapter))
    const pads = readActiveUnits(driver.adapter)
      .objects.filter(
        (o) =>
          o.levelId === 74 &&
          (o.operateFn === 27 || ACT2_ARCANE_TELEPORTER_PAD_SET.has(o.classId)) &&
          !usedPadUnitIds.has(o.unitId),
      )
      .sort(
        (a, b) =>
          distSq(a.x, a.y, targetPt.x, targetPt.y) - distSq(b.x, b.y, targetPt.x, targetPt.y) ||
          distSq(a.x, a.y, plr.x, plr.y) - distSq(b.x, b.y, plr.x, plr.y) ||
          a.unitId - b.unitId,
      )

    let teleported = false
    for (let i = 0; i < pads.length && driver.frame < endFrame - 15; i++) {
      const pad = pads[i]!
      const path = findPath(terrainGrid, { x: plr.x, y: plr.y }, { x: pad.x, y: pad.y }, {
        arrivalRadius: 3,
        maxNodes: 10000,
      })
      if (!path.reachedGoal) continue

      const walkCap = Math.min(220, Math.max(0, endFrame - driver.frame - 15))
      if (walkCap > 0) {
        driver.walkTo(pad.x, pad.y, {
          arrivalRadius: 3,
          maxFrames: walkCap,
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
          stopWhen,
        })
      }
      if (stopWhen()) return true

      const preTp = driver.observePlayer()
      if (chebyshevDist(preTp.x, preTp.y, pad.x, pad.y) > 6) continue

      usedPadUnitIds.add(pad.unitId)
      const opCap = Math.min(40, Math.max(0, endFrame - driver.frame))
      if (opCap > 0) {
        driver.operateObject(pad.unitId, { maxFrames: opCap })
        safeStepFrames(
          driver,
          8,
          () => {
            const pNow = driver.observePlayer()
            return chebyshevDist(pNow.x, pNow.y, preTp.x, preTp.y) >= 8
          },
          opts.reserveFrames,
        )
      }
      const postTp = driver.observePlayer()
      if (chebyshevDist(postTp.x, postTp.y, preTp.x, preTp.y) >= 8) {
        // Also mark the landing paired pad right beneath us so we do not immediately bounce back.
        const landingPads = readActiveUnits(driver.adapter).objects.filter(
          (o) =>
            o.levelId === 74 &&
            (o.operateFn === 27 || ACT2_ARCANE_TELEPORTER_PAD_SET.has(o.classId)) &&
            chebyshevDist(o.x, o.y, postTp.x, postTp.y) <= 5,
        )
        for (let k = 0; k < landingPads.length; k++) {
          usedPadUnitIds.add(landingPads[k]!.unitId)
        }
        teleported = true
        break
      }
    }

    const afterPos = driver.observePlayer()
    if (!teleported && afterPos.x === beforePos.x && afterPos.y === beforePos.y) {
      break
    }
  }

  return stopWhen()
}

/**
 * Shared runner for `A2Q5` The Summoner (`Woo!` Word 13, `D2Game:0x6FCE7080`) and `A2Q4`
 * Milestone 3 Horazon's Journal (`Woo!` Word 12, `D2Game:0x6FCE9A80` + `0x6FCE85A0`):
 * 1. Warp to `L74` Arcane Sanctuary and traverse along the Summoner arm (`LvlPrest 525..528`),
 *    clearing stairs/walkways (and using teleporter pads `Obj 192/304/305/306` if on the
 *    teleporter arm).
 * 2. Kill `250:summoner` -> `w13 & 0x2002` + emit `C2S 0x40` checkpoint (`a2q5-kill-summoner`).
 * 3. Operate `Obj 357` Horazon's Journal (`C2S 0x13`) -> `w12 & 0x2001`, then while still in
 *    `Obj 357`'s `Room1`, emit `C2S 0x31 (0xFFFFFFFF, 0x18C)` -> spawns `Obj 60` red portal to
 *    `L46` Canyon of the Magi + emit `C2S 0x40` checkpoint (`a2q4-horazons-journal`).
 * 4. Step through `Obj 60` red portal into `L46` Canyon of the Magi.
 * 5. Return to `L40` Lut Gholein and talk to Deckard Cain (`244 = 0xF4`, scroll `0x1AD`) ->
 *    `w13 & 0x0001` + emit `C2S 0x40` checkpoint (`a2q5-town-complete`).
 */
function runArcaneSummonerAndHorazonsJournal(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
  opts: { readonly completeSummonerInTown: boolean },
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = opts.completeSummonerInTown ? 720 : 140
  const wpStart = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 74

  // 1. Jump to L74 Arcane Sanctuary via waypoint.
  if (driver.currentAreaId !== wpStart) {
    const jumped = useAct2Waypoint(driver, wpStart, {
      maxFrames: capBudget(driver, 750, returnReserve),
      reserveFrames: returnReserve,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped || driver.currentAreaId !== wpStart) {
      notes.push(`a2q5-waypoint-jump-failed:${String(wpStart)}`)
      return
    }
  }
  if (driver.currentAreaId !== 74) return

  // 2. Locate the Summoner platform (`LvlPrest 525..528`) in L74 and traverse toward it.
  const findAliveSummoner = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 74 && m.classId === ACT2_NPC_AND_BOSS_IDS.SUMMONER && m.isHostile && !m.isDead,
    )
  const findDeadSummoner = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 74 && m.classId === ACT2_NPC_AND_BOSS_IDS.SUMMONER && m.isDead,
    )
  const findHorazonsJournal = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 74 && o.classId === ACT2_QUEST_OBJECT_IDS.HORAZONS_JOURNAL,
    )
  const isSummonerQuestCredited = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 13) & 0x2002) === 0x2002 ||
    (readPlayerQuestWord(driver.adapter, 13) & 0x0001) !== 0
  const isJournalQuestCompleted = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 12) & 0x2001) === 0x2001
  const findCanyonPortal = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) =>
        o.levelId === 74 &&
        o.classId === ACT2_QUEST_OBJECT_IDS.PERM_PORTAL &&
        o.portalDestLevelId === 46,
    )

  const rooms74 = readGeneratedLevelRooms(driver.adapter, 74)
  const summonerRoom = rooms74.find(
    (r) => r.levelPresetId !== null && ACT2_ARCANE_SUMMONER_PRESET_IDS.includes(r.levelPresetId),
  )
  const targetPt: ObservedPoint =
    summonerRoom !== undefined
      ? { x: summonerRoom.subX + (summonerRoom.subW >> 1), y: summonerRoom.subY + (summonerRoom.subH >> 1) }
      : { x: driver.observePlayer().x, y: driver.observePlayer().y }

  const isSummonerOrJournalReachable = (): boolean => {
    const anchor = findAliveSummoner() ?? findHorazonsJournal()
    if (anchor === undefined) return false
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, anchor.x, anchor.y) <= 14) return true
    const terrainGrid = createTerrainOnlyCollisionView(readLoadedCollisionGrid(driver.adapter))
    const path = findPath(terrainGrid, { x: pNow.x, y: pNow.y }, { x: anchor.x, y: anchor.y }, {
      arrivalRadius: 10,
      maxNodes: 15000,
    })
    return path.reachedGoal
  }

  if (!isSummonerOrJournalReachable() && budgetLeft(driver, returnReserve) > 40) {
    exploreAct2ArcaneTowardPoint(driver, targetPt, isSummonerOrJournalReachable, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      maxFrames: capBudget(driver, 3400, returnReserve),
    })
  }

  // 3. Kill The Summoner (`250:summoner`) -> sets `w13 & 0x2002` + 3-tick taunt/alert timer.
  // Use fast-cast Fire Ball (`47`) when learned for immediate burst on the Summoner platform.
  const summonerSkillId = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
    ? 47
    : skillPlan.primarySkillId
  driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 45 })
  if (findDeadSummoner() === undefined && budgetLeft(driver, returnReserve) > 40) {
    const killed = locateAndKillAct2MonsterByClass(driver, ACT2_NPC_AND_BOSS_IDS.SUMMONER, {
      primarySkillId: summonerSkillId,
      reserveFrames: returnReserve,
      maxFrames: capBudget(driver, 1400, returnReserve),
    })
    if (!killed && !isSummonerQuestCredited()) {
      notes.push('a2q5-summoner-not-killed')
    }
  }
  safeStepFrames(driver, 15, () => isSummonerQuestCredited(), returnReserve)
  // Wait for 3-tick `ACT2Q5_TimerSummonerTauntAndAlert_6FCE5BE0` to settle cleanly.
  safeStepFrames(driver, 6, undefined, returnReserve)
  // Checkpoint BEFORE town completion so `S2C 0x28` proves `w13 & 0x2002` (`a2q5-kill-summoner`).
  safeCheckpointQuestLog(driver, state)

  // 4. Locate & operate Obj 357 Horazon's Journal -> `w12 & 0x2001`, then emit
  //    `C2S 0x31 (targetGuid=0xFFFFFFFF, scrollId=0x18C)` while in Obj 357's Room1 -> spawns Obj 60.
  const journal = findHorazonsJournal()
  if (journal === undefined) {
    notes.push('a2q4-horazons-journal-not-found')
    return
  }

  // Clear immediate monsters guarding Horazon's Journal dais before interacting.
  if (budgetLeft(driver, returnReserve) > 40) {
    driver.walkTo(journal.x, journal.y, {
      arrivalRadius: 6,
      maxFrames: capBudget(driver, 260, returnReserve),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
  }
  driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 40 })
  if (budgetLeft(driver, returnReserve) > 30) {
    const guards = readActiveUnits(driver.adapter).monsters.some(
      (m) => m.levelId === 74 && m.isHostile && chebyshevDist(journal.x, journal.y, m.x, m.y) <= 10,
    )
    if (guards) {
      driver.engageMonsters({
        skillId: skillPlan.primarySkillId,
        levelId: 74,
        searchRadius: 14,
        maxFrames: capBudget(driver, 220, returnReserve),
      })
    }
  }

  const liveJournal = findHorazonsJournal() ?? journal
  if (budgetLeft(driver, returnReserve) > 25) {
    const operated = driver.operateObject(liveJournal.unitId, {
      maxFrames: capBudget(driver, 220, returnReserve),
    })
    if (!operated && !isJournalQuestCompleted()) {
      notes.push('a2q4-operate-journal-failed')
    }
    safeStepFrames(driver, 10, () => isJournalQuestCompleted(), returnReserve)

    // Emit `C2S 0x31 (0xFFFFFFFF, 0x18C)` IMMEDIATELY while standing in `Obj 357`'s `Room1`
    // (`ACT2Q4_Callback01_NpcDeactivate_6FCE85A0` requires `pPlayerRoom === pQuestState->pRoom`).
    if (findCanyonPortal() === undefined && budgetLeft(driver, returnReserve) > 12) {
      driver.sendC2S(encodeNpcQuestMessage(0xffffffff, ACT2_QUEST_SCROLL_IDS.A2Q4_HORAZON_JOURNAL))
      safeStepFrames(driver, 12, () => findCanyonPortal() !== undefined, returnReserve)
    }
  }

  // Checkpoint so `S2C 0x28` proves `w12 & 0x2001` (`a2q4-horazons-journal`) and `S2C 0x50` tomb id.
  safeCheckpointQuestLog(driver, state)

  // Wait for Obj 60 opening animation (`animMode 1 -> 2`) and enter red portal into L46 Canyon of the Magi.
  if (findCanyonPortal() !== undefined && budgetLeft(driver, returnReserve) > 25) {
    safeStepFrames(
      driver,
      20,
      () => {
        const pObj = findCanyonPortal()
        return pObj !== undefined && pObj.animMode === 2
      },
      returnReserve,
    )
    const entered = useRedOrSpecialPortal(driver, ACT2_QUEST_OBJECT_IDS.PERM_PORTAL, 46, {
      maxFrames: capBudget(driver, 260, returnReserve),
    })
    recordVisitedLevel(visited, driver.observePlayer().areaId)
    if (!entered.ok || driver.observePlayer().areaId !== 46) {
      notes.push('a2q4-enter-canyon-portal-failed')
    }
  } else {
    notes.push('a2q4-canyon-portal-not-spawned')
  }

  if (!opts.completeSummonerInTown) return

  // 5. Return to L40 Lut Gholein (via L46 waypoint or inventory `tsc` Town Portal).
  const backHome = returnToLutGholein(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 420,
  })
  if (!backHome || driver.observePlayer().areaId !== 40) {
    notes.push('a2q5-failed-return-to-lut-gholein')
    return
  }

  // 6. Talk to Deckard Cain (`244 = 0xF4`, scroll `0x1AD`) in L40 -> sets `w13 & 0x0001`.
  const talkedCain = walkAndTalkToLutGholeinNpc(
    driver,
    ACT2_NPC_AND_BOSS_IDS.CAIN,
    LUT_GHOLEIN_CAIN_OFFSET_X,
    LUT_GHOLEIN_CAIN_OFFSET_Y,
    [ACT2_QUEST_SCROLL_IDS.A2Q5_CAIN_COMPLETE],
    {
      maxFrames: capBudget(driver, 620, FINAL_CHECKPOINT_RESERVE_FRAMES),
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    },
  )
  if (!talkedCain) {
    notes.push('a2q5-cain-talk-failed')
  }
  safeStepFrames(
    driver,
    8,
    () => (readPlayerQuestWord(driver.adapter, 13) & 0x0001) !== 0,
    FINAL_CHECKPOINT_RESERVE_FRAMES,
  )
  safeCheckpointQuestLog(driver, state)
}

/**
 * Goal: `quest-a2q5-the-summoner` (Act 2 Quest 5 — `Woo!` Word 13, `D2Game:0x6FCE7080` +
 * Act 2 Quest 4 Milestone 3 Horazon's Journal — `Woo!` Word 12, `D2Game:0x6FCE9A80`).
 */
function runQuestA2Q5TheSummoner(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  runArcaneSummonerAndHorazonsJournal(driver, cell, visited, state, notes, {
    completeSummonerInTown: params.claimReward !== false,
  })
}

/**
 * Shared runner for `A2Q2` Milestones 4–5 (Horadric Cube transmute `msf + vip -> hst` +
 * Horadric Orifice `Obj 152` activation -> `S2C 0x89 0x03` + `Obj 100` Duriel's Lair opening):
 * 1. Transmute `msf + vip -> hst` inside `box` (`C2S 0x19 -> 0x2A -> 0x20 -> 0x4F 0x18`),
 *    extract `hst` from Cube (`invPage=3`) back to inventory (`invPage=0`) WHILE Cube is open,
 *    and close Cube (`C2S 0x4F 0x17`) LAST.
 * 2. Jump via waypoint to `L46` Canyon of the Magi, read `observeTrueTalRashaTombLevelId(adapter)`
 *    (`L66..L72`), and enter the True Tomb.
 * 3. Traverse the True Tomb to the Orifice chamber (`Obj 152` / `LvlPrest 460..463`), clear
 *    immediate room guardians, and invoke `placeHoradricStaffInOrifice` (`C2S 0x13` FIRST ->
 *    `C2S 0x19` -> `C2S 0x44 (2, orificeObjId, staffGuid, 3)`), waiting for the 18-tick
 *    (`~380` frame) quest timer `0x6FCE94E0` to spawn `Obj 100` Duriel's Lair portal.
 */
function runTransmuteStaffAndOpenOrifice(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
  },
): { readonly ok: boolean; readonly trueTombLevelId: number | null } {
  const reserve = opts.reserveFrames
  const params = (cell.params ?? {}) as ActGoalParams

  // 1. Transmute `msf + vip -> hst` in Horadric Cube (in safe town/WP area before combat).
  const findStaffInInv = () =>
    readPlayerInventoryItems(driver.adapter).find(
      (it) => it.isInventory && it.code.trim() === 'hst',
    )
  if (findStaffInInv() === undefined && budgetLeft(driver, reserve) > 40) {
    const xmute = transmuteInCube(driver, ['msf', 'vip'], {
      expectedOutputCodes: ['hst'],
      extractOutputsToInventory: true,
      waitFramesAfterTransmute: 8,
      maxFrames: capBudget(driver, 220, reserve),
    })
    if (!xmute.ok || findStaffInInv() === undefined) {
      notes.push('a2q2-transmute-staff-failed')
      return { ok: false, trueTombLevelId: null }
    }
    safeCheckpointQuestLog(driver, state)
  }

  // 2. Jump to L46 Canyon of the Magi (via WP) and read the True Tomb level ID (`L66..L72`).
  const wpStart = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 46
  if (driver.currentAreaId !== wpStart && !(driver.currentAreaId >= 66 && driver.currentAreaId <= 72)) {
    const jumped = useAct2Waypoint(driver, wpStart, {
      maxFrames: capBudget(driver, 750, reserve),
      reserveFrames: reserve,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped || driver.currentAreaId !== wpStart) {
      notes.push(`a2q6-waypoint-jump-failed:${String(wpStart)}`)
      return { ok: false, trueTombLevelId: null }
    }
  }

  const trueTomb = observeTrueTalRashaTombLevelId(driver.adapter)
  if (trueTomb === null) {
    notes.push('a2q6-true-tomb-unobserved')
    return { ok: false, trueTombLevelId: null }
  }

  // 3. Enter True Tal Rasha's Tomb (`L66..L72`) from L46.
  if (driver.currentAreaId !== trueTomb) {
    const enteredTomb = navigateAct2ToLevel(driver, trueTomb, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 1200,
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!enteredTomb || driver.currentAreaId !== trueTomb) {
      notes.push(`a2q6-enter-true-tomb-failed:${String(trueTomb)}`)
      return { ok: false, trueTombLevelId: trueTomb }
    }
  }

  // 4. Locate Horadric Orifice (`Obj 152` / `LvlPrest 460..463`) inside True Tomb.
  const findOrifice = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === trueTomb && o.classId === ACT2_QUEST_OBJECT_IDS.HORADRIC_ORIFICE,
    )
  const findDurielPortal = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === trueTomb && o.classId === ACT2_QUEST_OBJECT_IDS.DURIEL_LAIR_PORTAL,
    )

  const isOrificeReachable = (): boolean => {
    const ori = findOrifice()
    if (ori === undefined) return false
    const pNow = driver.observePlayer()
    if (chebyshevDist(pNow.x, pNow.y, ori.x, ori.y) <= 10) return true
    const terrainGrid = createTerrainOnlyCollisionView(readLoadedCollisionGrid(driver.adapter))
    const closedDoors = readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor)
    const path = findPath(terrainGrid, { x: pNow.x, y: pNow.y }, { x: ori.x, y: ori.y }, {
      arrivalRadius: 5,
      maxNodes: 15000,
      closedDoors,
      allowClosedDoors: true,
    })
    return path.reachedGoal
  }

  if (!isOrificeReachable() && budgetLeft(driver, reserve) > 40) {
    const room2s = readGeneratedLevelRooms(driver.adapter, trueTomb)
    let orificePt: ObservedPoint | null = null
    for (let i = 0; i < room2s.length; i++) {
      const rm = room2s[i]!
      const pre = rm.presets.find(
        (p) => p.unitType === 2 && p.classId === ACT2_QUEST_OBJECT_IDS.HORADRIC_ORIFICE,
      )
      if (pre !== undefined) {
        orificePt = { x: pre.x, y: pre.y }
        break
      }
      if (rm.levelPresetId !== null && ACT2_TAL_RASHA_ORIFICE_PRESET_IDS.includes(rm.levelPresetId)) {
        orificePt = { x: rm.subX + (rm.subW >> 1), y: rm.subY + (rm.subH >> 1) }
      }
    }
    if (orificePt === null) {
      const p = driver.observePlayer()
      orificePt = { x: p.x, y: p.y }
    }
    const hasFrozenOrb = driver
      .observePlayer()
      .learnedSkills.some((s) => s.skillId === 64 && s.level > 0)
    const hasFireBall = driver
      .observePlayer()
      .learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
    const mazeSkill = hasFrozenOrb ? 64 : hasFireBall ? 47 : opts.primarySkillId
    exploreAct2MazeTowardPoint(driver, trueTomb, orificePt, isOrificeReachable, {
      primarySkillId: mazeSkill,
      reserveFrames: reserve,
      maxFrames: capBudget(driver, 2400, reserve),
      engageBlockingMonsters: true,
    })
  }

  const orifice = findOrifice()
  if (orifice === undefined) {
    notes.push('a2q2-orifice-not-found')
    return { ok: false, trueTombLevelId: trueTomb }
  }

  // Approach Orifice chamber in safe standoff stages, prioritizing Unravelers (`103`) and
  // Apparitions (`41`) first and falling back from Frozen Orb (`64`) to low-cost Fire Ball (`47`,
  // 9.5 mana) so mana exhaustion never stops combat in the Orifice room.
  const learnedFrozenOrb = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 64 && s.level > 0)
  const learnedFireBall = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
  const learnedFireBolt = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 36 && s.level > 0)
  const selectRoomSkill = (mana: number): number | undefined => {
    if (learnedFrozenOrb && mana >= 30) return 64
    if (learnedFireBall && mana >= 11) return 47
    if (learnedFireBolt && mana >= 3) return 36
    return opts.primarySkillId
  }
  const roomMinMana = learnedFireBolt ? 3 : learnedFireBall ? 11 : 30
  const roomPriorityClasses: readonly number[] = [103, 41]

  for (let approach = 0; approach < 16 && budgetLeft(driver, reserve) > 40; approach++) {
    const pNow = driver.observePlayer()
    if (pNow.hp <= 0) {
      notes.push('a2q2-died-approaching-orifice')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 45 })
    const nearThreats = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === trueTomb &&
        m.isHostile &&
        !m.isDead &&
        (chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 15 ||
          chebyshevDist(orifice.x, orifice.y, m.x, m.y) <= 18),
    )
    if (nearThreats && pNow.mana >= roomMinMana) {
      driver.engageMonsters({
        skillId: selectRoomSkill(pNow.mana),
        levelId: trueTomb,
        priorityClassIds: roomPriorityClasses,
        searchRadius: 22,
        maxFrames: capBudget(driver, 220, reserve),
        stopWhen: () =>
          driver.observePlayer().mana < roomMinMana ||
          !readActiveUnits(driver.adapter).monsters.some(
            (m) =>
              m.levelId === trueTomb &&
              m.isHostile &&
              !m.isDead &&
              (chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, m.x, m.y) <= 15 ||
                chebyshevDist(orifice.x, orifice.y, m.x, m.y) <= 18),
          ),
      })
    }
    const pAfter = driver.observePlayer()
    if (pAfter.hp <= 0) {
      notes.push('a2q2-died-approaching-orifice')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    const stillCrowded = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === trueTomb &&
        m.isHostile &&
        !m.isDead &&
        chebyshevDist(orifice.x, orifice.y, m.x, m.y) <= 18,
    )
    if (chebyshevDist(pAfter.x, pAfter.y, orifice.x, orifice.y) <= 4 && !stillCrowded) {
      break
    }
    driver.walkTo(orifice.x, orifice.y, {
      arrivalRadius: 2,
      maxFrames: capBudget(driver, 180, reserve),
      engageBlockingMonsters: true,
      primarySkillId: selectRoomSkill(pAfter.mana),
      stopWhen: () => {
        const curP = driver.observePlayer()
        if (chebyshevDist(curP.x, curP.y, orifice.x, orifice.y) <= 3) return true
        return (
          curP.mana >= roomMinMana &&
          readActiveUnits(driver.adapter).monsters.some(
            (m) => m.levelId === trueTomb && m.isHostile && !m.isDead && chebyshevDist(curP.x, curP.y, m.x, m.y) <= 12,
          )
        )
      },
    })
  }
  driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 50 })

  // Settle out of any active cast/hit recovery animation (`mode=10`/`mode=4`) before `C2S 0x13`.
  safeStepFrames(
    driver,
    18,
    () => {
      const m = driver.observePlayer().animMode
      return m === 1 || m === 5
    },
    reserve,
  )

  // 5. Place Horadric Staff (`hst`) into `Obj 152` (`C2S 0x13` FIRST -> `C2S 0x19` -> `C2S 0x44`),
  //    then actively defend the Orifice chamber while the 18-tick (`~380` frame) quest timer
  //    `0x6FCE94E0` runs to spawn `Obj 100` Duriel's Lair (never standing AFK while packs wander in).
  //    Re-read live `Obj 152` after the approach loop in case the room reloaded with a fresh unitId.
  const liveOrifice = findOrifice()
  const staffItem = findStaffInInv()
  if (findDurielPortal() === undefined) {
    if (liveOrifice === undefined) {
      notes.push('a2q2-orifice-not-found')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    if (staffItem === undefined) {
      notes.push('a2q2-staff-missing-before-orifice')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    let inserted = placeHoradricStaffInOrifice(driver, liveOrifice.unitId, staffItem.unitId, {
      maxFrames: capBudget(driver, 420, reserve),
      waitFramesAfterInsert: 8,
    })
    if (!inserted.ok && findStaffInInv() !== undefined && driver.observePlayer().hp > 0 && budgetLeft(driver, reserve) > 40) {
      safeStepFrames(driver, 12, undefined, reserve)
      const retryOrifice = findOrifice()
      const retryStaff = findStaffInInv()
      if (retryOrifice !== undefined && retryStaff !== undefined) {
        inserted = placeHoradricStaffInOrifice(driver, retryOrifice.unitId, retryStaff.unitId, {
          maxFrames: capBudget(driver, 300, reserve),
          waitFramesAfterInsert: 8,
        })
      }
    }
    if (!inserted.ok) {
      notes.push('a2q2-place-staff-in-orifice-failed')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    // Checkpoint immediately after `C2S 0x44` so `w10 & 0x2001` is recorded right away.
    safeCheckpointQuestLog(driver, state)

    // Defend the Orifice room while the ~380-frame timer `0x6FCE94E0` spawns `Obj 100`.
    const portalWaitEnd = Math.min(driver.maxFrames - reserve, driver.frame + 480)
    for (let waitIter = 0; waitIter < 80 && findDurielPortal() === undefined && driver.frame < portalWaitEnd; waitIter++) {
      const frameBeforeWait = driver.frame
      driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 45 })
      const pNow = driver.observePlayer()
      if (pNow.hp <= 0) {
        notes.push('a2q2-died-waiting-for-duriel-portal')
        return { ok: false, trueTombLevelId: trueTomb }
      }
      const hasRoomThreat = (): boolean => {
        const cur = driver.observePlayer()
        return readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === trueTomb &&
            m.isHostile &&
            !m.isDead &&
            (chebyshevDist(cur.x, cur.y, m.x, m.y) <= 16 ||
              chebyshevDist(orifice.x, orifice.y, m.x, m.y) <= 18),
        )
      }
      if (hasRoomThreat() && pNow.mana >= roomMinMana) {
        driver.engageMonsters({
          skillId: selectRoomSkill(pNow.mana),
          levelId: trueTomb,
          priorityClassIds: roomPriorityClasses,
          searchRadius: 22,
          maxFrames: Math.min(80, Math.max(0, portalWaitEnd - driver.frame)),
          stopWhen: () =>
            findDurielPortal() !== undefined ||
            !hasRoomThreat() ||
            driver.observePlayer().mana < roomMinMana,
        })
      } else {
        const canFightLater = pNow.mana >= roomMinMana
        safeStepFrames(
          driver,
          Math.min(20, Math.max(0, portalWaitEnd - driver.frame)),
          () => findDurielPortal() !== undefined || (canFightLater && hasRoomThreat()),
          reserve,
        )
      }
      if (driver.frame === frameBeforeWait && driver.frame < portalWaitEnd) {
        safeStepFrames(
          driver,
          Math.min(15, Math.max(0, portalWaitEnd - driver.frame)),
          () => findDurielPortal() !== undefined,
          reserve,
        )
      }
      if (driver.frame === frameBeforeWait) break
    }
    if (findDurielPortal() === undefined) {
      notes.push('a2q2-duriel-portal-not-spawned')
      return { ok: false, trueTombLevelId: trueTomb }
    }
    // Brief settle so `Obj 100` spawn/mode packets settle cleanly.
    safeStepFrames(driver, 8, undefined, reserve)
  }

  // Checkpoint so `S2C 0x28` proves `w10 & 0x2001` (`a2q2-open-orifice`).
  safeCheckpointQuestLog(driver, state)
  return { ok: true, trueTombLevelId: trueTomb }
}

/**
 * Goal: `quest-a2q6-seven-tombs-and-act3` (Act 2 Quest 2 Milestones 4–5 + Act 2 Quest 6 Full
 * 4-Milestone Chain — `Woo!` Words 10, 14, 15, `D2Game:0x6FCE9F60`):
 * 1. `a2q2-transmute-staff` & `a2q2-open-orifice`: Transmute `msf + vip -> hst`, enter True
 *    Tal Rasha's Tomb (`L66..L72`), insert `hst` into `Obj 152` -> `w10 & 0x2001` + `S2C 0x89 0x03`
 *    + `Obj 100` Duriel's Lair entrance.
 * 2. `a2q6-kill-duriel`: Enter `Obj 100` -> `L73` Tal Rasha's Chamber -> kill `211:duriel` ->
 *    `w14 & 0x0020`, `Obj 153` Tyrael's Door opens (`mode 0 -> 1 -> 2`), emit `C2S 0x40` checkpoint.
 * 3. `a2q6-talk-tyrael`: Walk west through opened `Obj 153` to Tyrael (`251 = 0xFB`) -> scroll
 *    `0x12E` -> `w14 & 0x2008` + spawns Town Portal `Obj 59` -> emit `C2S 0x40` checkpoint
 *    BEFORE Jerhyn clears bit 3.
 * 4. `a2q6-talk-jerhyn`: Take Tyrael's TP `Obj 59` to `L40` Lut Gholein -> locate Jerhyn
 *    (`201 = 0xC9`, checking Palace entrance `(71, 148)` and south plaza `(140, 190)`) -> scroll
 *    `0x1BA` -> `w14 & 0x0010` -> emit `C2S 0x40` checkpoint BEFORE Meshif clears bit 4.
 * 5. `a2q6-meshif-talk-and-sail`: Walk to Meshif (`210 = 0xD2`, east dock `(207, 72)`) -> scroll
 *    `0x1C2` (`w14 & 0x2001`), then `C2S 0x38` (`menuOption=0, itemGuid=0`) -> sails to `L75`
 *    Kurast Docks (`w15 & 0x2001` + `S2C 0x61 0x03`) -> `C2S 0x48` ClearPlayerIntro -> final
 *    `C2S 0x40` checkpoint.
 */
function runQuestA2Q6SevenTombsAndAct3(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const travelToAct3 = params.travelToNextAct !== false
  const townReserve = travelToAct3 ? 1150 : 200

  // 1. Transmute `hst`, enter True Tomb, and open `Obj 100` Duriel's Lair entrance.
  const openRes = runTransmuteStaffAndOpenOrifice(driver, cell, visited, state, notes, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: townReserve + 500,
  })
  if (!openRes.ok) return

  // 2. If HP is depleted after clearing the True Tomb, pop a Town Portal (`tsc`) beside `Obj 100`,
  //    heal to 100% HP/Mana at Fara (`178`) in `L40` (free healer service), and return via our TP
  //    (Tyrael spawns a fresh `Obj 59` inside `L73`, so consuming `tsc` here is completely safe).
  const hasFireBall = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
  const hasFrozenOrb = driver
    .observePlayer()
    .learnedSkills.some((s) => s.skillId === 64 && s.level > 0)
  const durielFireSkillId = hasFireBall ? 47 : skillPlan.primarySkillId
  driver.drinkPotionIfNeeded({ hpPct: 90, manaPct: 65 })
  const hasTombThreat = (): boolean => {
    const pNow = driver.observePlayer()
    return readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === driver.currentAreaId &&
        m.isHostile &&
        !m.isDead &&
        chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 14,
    )
  }

  const pBeforeLair = driver.observePlayer()
  const trueTombArea = openRes.trueTombLevelId
  if (
    trueTombArea !== null &&
    pBeforeLair.areaId === trueTombArea &&
    pBeforeLair.hp * 100 < pBeforeLair.maxHp * 85 &&
    !hasTombThreat() &&
    budgetLeft(driver, townReserve + 900) > 500
  ) {
    const tpScroll = readPlayerInventoryItems(driver.adapter).find(
      (it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'),
    )
    if (tpScroll !== undefined && driver.useInventoryItem(tpScroll.unitId)) {
      safeStepFrames(
        driver,
        20,
        () =>
          readActiveUnits(driver.adapter).objects.some(
            (o) =>
              o.isPortal &&
              o.levelId === trueTombArea &&
              o.portalDestLevelId === 40 &&
              o.animMode === 2,
          ),
        townReserve + 700,
      )
      const tpToTown = readActiveUnits(driver.adapter).objects.find(
        (o) => o.isPortal && o.levelId === trueTombArea && o.portalDestLevelId === 40,
      )
      if (tpToTown !== undefined && driver.enterPortal(tpToTown.unitId, { maxFrames: capBudget(driver, 180, townReserve + 600) })) {
        if (driver.observePlayer().areaId === 40) {
          walkAndTalkToLutGholeinNpc(
            driver,
            ACT2_NPC_AND_BOSS_IDS.FARA,
            LUT_GHOLEIN_FARA_OFFSET_X,
            LUT_GHOLEIN_FARA_OFFSET_Y,
            [],
            {
              maxFrames: capBudget(driver, 300, townReserve + 450),
              reserveFrames: townReserve + 450,
            },
          )
          // Return through our Town Portal back to the True Tomb beside `Obj 100`.
          const findReturnTp = () =>
            readActiveUnits(driver.adapter).objects.find(
              (o) => o.isPortal && o.levelId === 40 && o.portalDestLevelId === trueTombArea,
            )
          let retTp = findReturnTp()
          if (retTp === undefined) {
            const l40Heal = readActLevels(driver.adapter).find((l) => l.levelId === 40)
            if (l40Heal !== undefined) {
              driver.walkTo(l40Heal.subX + 150, l40Heal.subY + 195, {
                arrivalRadius: 8,
                maxFrames: capBudget(driver, 260, townReserve + 400),
                allowedLevelIds: new Set([40]),
                engageBlockingMonsters: false,
                stopWhen: () => findReturnTp() !== undefined,
              })
            }
            retTp = findReturnTp()
          }
          if (retTp !== undefined) {
            const cdMs = driver.observePlayer().portalCooldownRemainingMs
            if (cdMs > 0) {
              safeStepFrames(driver, Math.ceil(cdMs / 40) + 2, undefined, townReserve + 350)
            }
            driver.enterPortal(retTp.unitId, {
              maxFrames: capBudget(driver, 260, townReserve + 350),
            })
          }
        }
      }
    }
  }

  if (driver.observePlayer().mana < 220 && !hasTombThreat() && budgetLeft(driver, townReserve + 500) > 250) {
    safeStepFrames(
      driver,
      Math.min(350, budgetLeft(driver, townReserve + 750)),
      () => driver.observePlayer().mana >= 240 || hasTombThreat(),
      townReserve + 500,
    )
  }

  // Enter `Obj 100` Duriel's Lair -> `L73`.
  if (driver.observePlayer().areaId !== 73 && budgetLeft(driver, townReserve + 200) > 30) {
    const entered = useRedOrSpecialPortal(
      driver,
      ACT2_QUEST_OBJECT_IDS.DURIEL_LAIR_PORTAL,
      73,
      {
        maxFrames: capBudget(driver, 360, townReserve + 150),
      },
    )
    recordVisitedLevel(visited, driver.observePlayer().areaId)
    if (!entered.ok || driver.observePlayer().areaId !== 73) {
      notes.push('a2q6-enter-duriel-lair-failed')
      return
    }
  }
  if (driver.observePlayer().areaId !== 73) return

  // 3. Engage and kill `211:duriel` in `L73` -> sets `w14 & 0x0020` and opens `Obj 153` Tyrael's Door.
  const isDurielQuestSet = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 14) & 0x0020) !== 0 ||
    (readPlayerQuestWord(driver.adapter, 14) & 0x0001) !== 0
  const findAliveDuriel = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 73 && m.classId === ACT2_NPC_AND_BOSS_IDS.DURIEL && m.isHostile && !m.isDead,
    )
  const findDeadDuriel = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 73 && m.classId === ACT2_NPC_AND_BOSS_IDS.DURIEL && m.isDead,
    )
  const findTyraelsDoor = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 73 && o.classId === ACT2_QUEST_OBJECT_IDS.TYRAELS_DOOR,
    )

  const l73Level = readActLevels(driver.adapter).find((l) => l.levelId === 73)
  // Clockwise walkable perimeter ring around Duriel's chamber (verified against L73 collision grid).
  const l73Ring: readonly ObservedPoint[] =
    l73Level !== undefined
      ? [
          { x: l73Level.subX + 127, y: l73Level.subY + 189 }, // 0: NW
          { x: l73Level.subX + 148, y: l73Level.subY + 189 }, // 1: NE
          { x: l73Level.subX + 148, y: l73Level.subY + 220 }, // 2: SE
          { x: l73Level.subX + 127, y: l73Level.subY + 220 }, // 3: SW
        ]
      : []

  // Select Frozen Orb (`64`) once on right hand (chills Duriel + deals ~500 multi-bolt dmg per
  // cast with Cold Mastery); fallback to Fire Ball (`47`) only if Frozen Orb is not learned.
  const durielOrbSkill = hasFrozenOrb ? 64 : durielFireSkillId
  if (durielOrbSkill !== undefined) {
    safeSelectSkill(driver, 'right', durielOrbSkill)
  }

  // Perimeter-orbit kite-and-cast loop: fire a single right-click Frozen Orb directly at Duriel
  // whenever off cast-delay (`>= 27` frames) and safely spaced, wait strictly for cast release
  // (`mode !== 10`), then immediately run to the next perimeter corner (never crossing Duriel).
  let ringIdx = 1 // Start moving NE from northern entrance (22638, 15693).
  let lastCastFrame = -100
  for (let step = 0; step < 90 && findDeadDuriel() === undefined && budgetLeft(driver, townReserve) > 40; step++) {
    const frameBeforeStep = driver.frame
    const duriel = findAliveDuriel()
    driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 45 })
    const pNow = driver.observePlayer()
    if (pNow.hp <= 0) {
      notes.push('a2q6-player-died-to-duriel')
      return
    }
    if (duriel === undefined) {
      // Walk south into chamber center if Duriel has not loaded into active Ring yet.
      const centerX = l73Level !== undefined ? l73Level.subX + 136 : pNow.x
      const centerY = l73Level !== undefined ? l73Level.subY + 206 : pNow.y + 12
      driver.walkTo(centerX, centerY, {
        arrivalRadius: 6,
        maxFrames: capBudget(driver, 100, townReserve),
        engageBlockingMonsters: false,
        stopWhen: () => findAliveDuriel() !== undefined || findDeadDuriel() !== undefined,
      })
      if (findAliveDuriel() === undefined) break
      continue
    }

    const distToDuriel = chebyshevDist(pNow.x, pNow.y, duriel.x, duriel.y)
    const castCooldown = hasFrozenOrb ? 27 : 12
    const minCastMana = hasFrozenOrb ? 28 : 11

    // Fire 1 clean orb whenever off cast delay and outside melee strike range (`dist >= 8`).
    if (
      durielOrbSkill !== undefined &&
      pNow.mana >= minCastMana &&
      driver.frame - lastCastFrame >= castCooldown &&
      distToDuriel >= 8 &&
      distToDuriel <= 28
    ) {
      if (pNow.rightSkillId !== durielOrbSkill) {
        safeSelectSkill(driver, 'right', durielOrbSkill)
      }
      lastCastFrame = driver.frame
      driver.sendC2S(encodeRightSkillOnLocation(duriel.x, duriel.y))
      // Step 2 frames to enter cast mode, then exit immediately once cast animation finishes.
      safeStepFrames(driver, 2, () => findAliveDuriel() === undefined || driver.observePlayer().hp <= 0, townReserve)
      safeStepFrames(
        driver,
        14,
        () =>
          findAliveDuriel() === undefined ||
          driver.observePlayer().hp <= 0 ||
          driver.observePlayer().animMode !== 10,
        townReserve,
      )
      if (findAliveDuriel() === undefined || driver.observePlayer().hp <= 0) continue
    }

    // Advance monotonically clockwise along the perimeter ring (never reversing straight into
    // Duriel unless the next clockwise corner itself is blocked by Duriel).
    if (l73Ring.length > 0) {
      const curP = driver.observePlayer()
      const curD = findAliveDuriel()
      if (curD === undefined || curP.hp <= 0) continue
      const targetCorner = l73Ring[ringIdx % l73Ring.length]!
      if (
        chebyshevDist(curP.x, curP.y, targetCorner.x, targetCorner.y) <= 5 ||
        chebyshevDist(targetCorner.x, targetCorner.y, curD.x, curD.y) <= 6
      ) {
        const cwIdx = (ringIdx + 1) % l73Ring.length
        const ccwIdx = (ringIdx + l73Ring.length - 1) % l73Ring.length
        const cwPt = l73Ring[cwIdx]!
        const cwMidClear = chebyshevDist(
          (curP.x + cwPt.x) >> 1,
          (curP.y + cwPt.y) >> 1,
          curD.x,
          curD.y,
        )
        // Prefer continuing clockwise unless Duriel is sitting directly on the clockwise edge.
        ringIdx =
          chebyshevDist(cwPt.x, cwPt.y, curD.x, curD.y) > 7 && cwMidClear > 5
            ? cwIdx
            : ccwIdx
      }
      const runTarget = l73Ring[ringIdx % l73Ring.length]!
      const runFrames = Math.max(10, Math.min(28, castCooldown - (driver.frame - lastCastFrame) + 2))
      driver.walkTo(runTarget.x, runTarget.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, runFrames, townReserve),
        engageBlockingMonsters: false,
        stopWhen: () => {
          const d = findAliveDuriel()
          if (d === undefined) return true
          const cur = driver.observePlayer()
          if (cur.hp <= 0) return true
          return (
            driver.frame - lastCastFrame >= castCooldown &&
            cur.mana >= minCastMana &&
            chebyshevDist(cur.x, cur.y, d.x, d.y) >= 10
          )
        },
      })
    }

    // Guarantee forward frame progress on every iteration (prevents any stalled loop).
    if (driver.frame === frameBeforeStep) {
      safeStepFrames(driver, 8, () => findAliveDuriel() === undefined || driver.observePlayer().hp <= 0, townReserve)
      if (driver.frame === frameBeforeStep) break
    }
  }

  if (findDeadDuriel() === undefined && !isDurielQuestSet()) {
    notes.push('a2q6-duriel-not-killed')
    return
  }

  // Wait for `w14 & 0x0020`, `Obj 153` Tyrael's Door (`mode 1 -> 2`), and 8-tick alert timer `0x6FCE58B0`.
  safeStepFrames(
    driver,
    50,
    () => {
      const door = findTyraelsDoor()
      return isDurielQuestSet() && (door === undefined || door.animMode === 2)
    },
    townReserve,
  )
  // Checkpoint BEFORE talking to Tyrael so `S2C 0x28` proves `w14 & 0x0020` (`a2q6-kill-duriel`).
  safeCheckpointQuestLog(driver, state)

  // 4. Walk west through opened `Obj 153` Tyrael's Door to Tyrael (`251 = 0xFB`) in `L73`.
  const findTyrael = () =>
    readActiveUnits(driver.adapter).npcs.find(
      (n) => n.levelId === 73 && n.classId === ACT2_NPC_AND_BOSS_IDS.TYRAEL,
    )
  if (findTyrael() === undefined && budgetLeft(driver, townReserve) > 40) {
    const room2s73 = readGeneratedLevelRooms(driver.adapter, 73)
    let tyraelPt: ObservedPoint | null = null
    for (let i = 0; i < room2s73.length; i++) {
      const pre = room2s73[i]!.presets.find(
        (p) => p.unitType === 1 && p.classId === ACT2_NPC_AND_BOSS_IDS.TYRAEL,
      )
      if (pre !== undefined) {
        tyraelPt = { x: pre.x, y: pre.y }
        break
      }
    }
    if (tyraelPt === null) {
      const door = findTyraelsDoor()
      if (door !== undefined) {
        tyraelPt = { x: door.x - 16, y: door.y }
      }
    }
    if (tyraelPt !== null) {
      driver.walkTo(tyraelPt.x, tyraelPt.y, {
        arrivalRadius: 5,
        maxFrames: capBudget(driver, 360, townReserve),
        engageBlockingMonsters: false,
        stopWhen: () => {
          const t = findTyrael()
          if (t === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, t.x, t.y) <= 8
        },
      })
    }
  }

  // Talk to Tyrael (`251`, scroll `0x12E`) -> sets `w14 & 0x2008` AND spawns Town Portal `Obj 59` to `L40`!
  const talkedTyrael = driver.talkToNpc(ACT2_NPC_AND_BOSS_IDS.TYRAEL, {
    scrollIds: [ACT2_QUEST_SCROLL_IDS.A2Q6_TYRAEL_TALK],
    maxFrames: capBudget(driver, 360, townReserve - 100),
  })
  if (!talkedTyrael) {
    notes.push('a2q6-tyrael-talk-failed')
    return
  }
  safeStepFrames(
    driver,
    25,
    () =>
      (readPlayerQuestWord(driver.adapter, 14) & 0x2008) === 0x2008 &&
      readActiveUnits(driver.adapter).objects.some(
        (o) => o.levelId === 73 && o.isPortal && o.portalDestLevelId === 40 && o.animMode === 2,
      ),
    townReserve - 150,
  )
  // Checkpoint IMMEDIATELY BEFORE talking to Jerhyn (Jerhyn clears bit 3 `0x0008`!).
  safeCheckpointQuestLog(driver, state)

  if (!travelToAct3 && params.claimReward === false) return

  // 5. Take Tyrael's Town Portal `Obj 59` back to `L40` Lut Gholein.
  const backToTown = returnToLutGholein(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 680,
  })
  if (!backToTown || driver.observePlayer().areaId !== 40) {
    notes.push('a2q6-return-to-lut-gholein-failed')
    return
  }

  // 6. Locate & talk to Jerhyn (`201 = 0xC9`) with scroll `0x1BA` -> sets `w14 & 0x0010` (clears bit 3).
  //    Jerhyn can stand at either the Palace entrance (`Obj 122`, off `71, 148`) or south plaza (`140, 190`).
  const isJerhynDone = (): boolean => (readPlayerQuestWord(driver.adapter, 14) & 0x0010) !== 0
  let talkedJerhyn = false
  const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
  const loadedJerhynNow = readActiveUnits(driver.adapter).npcs.find(
    (n) => n.levelId === 40 && n.classId === ACT2_NPC_AND_BOSS_IDS.JERHYN,
  )
  const jerhynSpots: readonly { readonly ox: number; readonly oy: number }[] =
    loadedJerhynNow !== undefined && l40 !== undefined
      ? [{ ox: loadedJerhynNow.x - l40.subX, oy: loadedJerhynNow.y - l40.subY }]
      : [
          { ox: LUT_GHOLEIN_PALACE_ENTRANCE_OFFSET_X, oy: LUT_GHOLEIN_PALACE_ENTRANCE_OFFSET_Y },
          { ox: LUT_GHOLEIN_JERHYN_OFFSET_X, oy: LUT_GHOLEIN_JERHYN_OFFSET_Y },
        ]
  for (let i = 0; i < jerhynSpots.length && !talkedJerhyn && budgetLeft(driver, 380) > 60; i++) {
    const spot = jerhynSpots[i]!
    talkedJerhyn = walkAndTalkToLutGholeinNpc(
      driver,
      ACT2_NPC_AND_BOSS_IDS.JERHYN,
      spot.ox,
      spot.oy,
      [ACT2_QUEST_SCROLL_IDS.A2Q6_JERHYN_TALK],
      {
        maxFrames: capBudget(driver, 420, 380),
        reserveFrames: 380,
      },
    )
  }
  if (!talkedJerhyn && !isJerhynDone()) {
    notes.push('a2q6-jerhyn-talk-failed')
    return
  }
  safeStepFrames(driver, 10, isJerhynDone, 360)
  // Checkpoint IMMEDIATELY BEFORE talking to Meshif (Meshif clears bit 4 `0x0010`!).
  safeCheckpointQuestLog(driver, state)

  // 7. Walk to Meshif (`210 = 0xD2`, East Dock `off=(207, 72)`), talk with scroll `0x1C2`
  //    (`w14 & 0x2001`), then emit `C2S 0x38 (menuOption=0, itemGuid=0)` -> sails east to `L75`
  //    Kurast Docks (`w15 & 0x2001` + `S2C 0x61 0x03`) + `C2S 0x48` ClearPlayerIntro!
  if (l40 !== undefined && budgetLeft(driver, 60) > 40) {
    const findMeshif = () =>
      readActiveUnits(driver.adapter).npcs.find(
        (n) => n.levelId === 40 && n.classId === ACT2_NPC_AND_BOSS_IDS.MESHIF,
      )
    if (findMeshif() === undefined) {
      // Stage through central plaza toward East Dock (`subX+207, subY+72`) to avoid courtyard walls.
      const pNow = driver.observePlayer()
      if (pNow.x < l40.subX + 120 && pNow.y > l40.subY + 110) {
        driver.walkTo(l40.subX + 125, l40.subY + 95, {
          arrivalRadius: 8,
          maxFrames: capBudget(driver, 260, 180),
          allowedLevelIds: new Set([40]),
          engageBlockingMonsters: false,
        })
      }
      driver.walkTo(l40.subX + LUT_GHOLEIN_MESHIF_OFFSET_X, l40.subY + LUT_GHOLEIN_MESHIF_OFFSET_Y, {
        arrivalRadius: 6,
        maxFrames: capBudget(driver, 520, 120),
        allowedLevelIds: new Set([40]),
        engageBlockingMonsters: false,
        stopWhen: () => findMeshif() !== undefined,
      })
    }
    const meshifNow = findMeshif()
    if (meshifNow !== undefined && budgetLeft(driver, 80) > 40) {
      driver.walkTo(meshifNow.x, meshifNow.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, 240, 80),
        allowedLevelIds: new Set([40]),
        engageBlockingMonsters: false,
      })
    }
  }

  // First talk to Meshif with scroll `0x1C2` to set `w14 & 0x2001` (completing A2Q6), then
  // emit `C2S 0x38 (menuOption=0)` via `interactWithNpcService` to sail east to Act 3 `L75`.
  let sailRes = interactWithNpcService(driver, ACT2_NPC_AND_BOSS_IDS.MESHIF, {
    scrollIds: [ACT2_QUEST_SCROLL_IDS.A2Q6_MESHIF_TALK],
    serviceMenuOption: travelToAct3 ? 0 : undefined,
    closeAfter: !travelToAct3,
    clearIntroAfterActChange: travelToAct3,
    maxFrames: capBudget(driver, 650, FINAL_CHECKPOINT_RESERVE_FRAMES),
  })
  if (!sailRes.ok && driver.observePlayer().areaId === 40 && budgetLeft(driver, 40) > 60) {
    sailRes = interactWithNpcService(driver, ACT2_NPC_AND_BOSS_IDS.MESHIF, {
      scrollIds: [ACT2_QUEST_SCROLL_IDS.A2Q6_MESHIF_TALK],
      serviceMenuOption: travelToAct3 ? 0 : undefined,
      closeAfter: !travelToAct3,
      clearIntroAfterActChange: travelToAct3,
      maxFrames: capBudget(driver, 400, FINAL_CHECKPOINT_RESERVE_FRAMES),
    })
  }
  if (!sailRes.ok) {
    notes.push('a2q6-meshif-talk-and-sail-failed')
  }
  if (travelToAct3) {
    safeStepFrames(
      driver,
      20,
      () => driver.observePlayer().areaId === 75,
      FINAL_CHECKPOINT_RESERVE_FRAMES,
    )
    const finalActArea = driver.observePlayer().areaId
    recordVisitedLevel(visited, finalActArea)
    if (finalActArea !== 75) {
      notes.push(`a2q6-did-not-arrive-act3:${String(finalActArea)}`)
    }
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Execute the assigned Act 2 Normal catalog cell goal deterministically via `BotDriver`.
 * Always emits `C2S 0x40` quest-log checkpoints at start & finish so real-DLL traces carry
 * authoritative `S2C 0x28` quest snapshots.
 */
export function runAct2CatalogGoal(
  driver: BotDriver,
  cell: ActCatalogCell,
): CatalogGoalRunSummary {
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
      runAct2VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a2q1-radaments-lair':
      runQuestA2Q1RadamentsLair(driver, cell, visited, state, notes)
      break
    case 'quest-a2q2-horadric-staff':
      runQuestA2Q2HoradricStaff(driver, cell, visited, state, notes)
      break
    case 'quest-a2q3-tainted-sun':
      runQuestA2Q3TaintedSun(driver, cell, visited, state, notes)
      break
    case 'quest-a2q4-arcane-sanctuary':
      runQuestA2Q4ArcaneSanctuary(driver, cell, visited, state, notes)
      break
    case 'quest-a2q5-the-summoner':
      runQuestA2Q5TheSummoner(driver, cell, visited, state, notes)
      break
    case 'quest-a2q6-seven-tombs-and-act3':
      runQuestA2Q6SevenTombsAndAct3(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(`runAct2CatalogGoal: unsupported Act 2 goal "${cell.goal}"`)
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

// Register Act 2 goal runners in `goal-registry.ts`.
registerCatalogGoalRunner(2, 'visit-and-clear-levels', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q1-radaments-lair', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q2-horadric-staff', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q3-tainted-sun', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q4-arcane-sanctuary', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q5-the-summoner', runAct2CatalogGoal)
registerCatalogGoalRunner(2, 'quest-a2q6-seven-tombs-and-act3', runAct2CatalogGoal)
