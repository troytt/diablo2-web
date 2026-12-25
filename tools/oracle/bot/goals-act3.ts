/**
 * Act 3 Normal Goal Scripts (`[K8a-8]` / `#2074`, extensible through `K8a-11`) wiring `BotDriver`
 * C2S-only primitives and Act 3 level connectivity to the multi-Act goal registry
 * (`tools/oracle/bot/goal-registry.ts`).
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Reads live state exclusively through `kernel-observer.ts`
 *    (zero memory writes, zero RNG consumption, zero lazy room allocation).
 * 2. **C2S-Only Actions**: Drives `LocalKernelD2gsAdapter113c` exclusively via `BotDriver` /
 *    `primitives.ts` legal 1.13c C2S packet helpers.
 * 3. **Determinism**: Zero `Math.random()`, zero `Date.now()`, zero `performance.now()`,
 *    deterministic tie-breaking throughout.
 * 4. **Strict Budget Discipline**: Respects `driver.maxFrames` (`cell.maxFrames`) and emits
 *    `C2S 0x40` (`checkpointQuestLog()`) at start, key quest transitions, and completion so
 *    real-DLL traces carry authoritative `S2C 0x28` + `S2C 0x52` quest snapshots.
 */

import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
  encodeInteractWithEntity,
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
  equipQuestWeaponAndOperateObject,
  transmuteInCube,
  useRedOrSpecialPortal,
} from './primitives.ts'

/** Canonical Act 3 town NPC & boss class IDs (`hcIdx`) verified from 1.13c `MonStats.txt`. */
export const ACT3_NPC_AND_BOSS_IDS = {
  CAIN_TOWN: 245, // 0xF5 cain3
  ASHEARA: 252, // 0xFC asheara
  HRATLI: 253, // 0xFD hratli
  ALKOR: 254, // 0xFE alkor
  ORMUS: 255, // 0xFF ormus
  MESHIF: 264, // 0x108 meshif2
  NATALYA: 297, // 0x129 natalya
  SSZARK_CLASS: 125, // arach3 (Sszark the Burning SU#21 in L85)
  COUNCIL_MEMBER_1: 345,
  COUNCIL_MEMBER_2: 346,
  COUNCIL_MEMBER_3: 347,
  MEPHISTO: 242,
} as const

/**
 * Canonical Act 3 quest object class IDs verified directly from 1.13c `Objects.txt` and the
 * `D2Game.dll` `OperateFn` table (`k2-w3b7-113c.ts`, `k2-w6b6-113c.ts`):
 * - `Obj 405`: `OperateFn = 57` (`0x6FD0A5F0`) Khalim's Heart Chest (`qhr` in L93)
 * - `Obj 406`: `OperateFn = 59` (`0x6FD0A390`) Khalim's Brain Chest (`qbr` in L91)
 * - `Obj 407`: `OperateFn = 58` (`0x6FD0A4C0`) Khalim's Eye Chest (`qey` in L85 Spider Cavern)
 */
export const ACT3_QUEST_OBJECT_IDS = {
  LAM_ESEN_TOME_STAND: 193,
  KURAST_DOCKS_WP: 237,
  GIDBINN_ALTAR: 252,
  MEPHISTO_BRIDGE: 341,
  ACT4_RED_PORTAL: 342,
  SEWER_STAIRS: 366,
  SEWER_LEVER: 367,
  DURANCE_STAIRS: 386,
  COMPELLING_ORB: 404,
  KHALIM_HEART_CHEST: 405,
  KHALIM_BRAIN_CHEST: 406,
  KHALIM_EYE_CHEST: 407,
} as const

/** Canonical Act 3 `LvlPrest.txt` `Def` IDs verified from 1.13c MPQ `LvlPrest.txt`. */
export const ACT3_LVL_PREST_IDS = {
  /** Jungle river corridor presets (`RivW..RivNSEoW`, `TransL`, `TravL`) are `530..574`. */
  JUNGLE_RIVER_MAX_DEF: 574,
  /** Flayer Jungle (`L78`) Pygmy village/clearing presets (`PygW..PygNS`) are `595..604`. */
  FLAYER_PYGMY_MIN_DEF: 595,
  FLAYER_PYGMY_MAX_DEF: 604,
  /** Spider Cavern (`L85`) Khalim's Eye chest quadrant presets (`LairNWMage.ds1`, `LairNECon.ds1`). */
  SPIDER_CHEST_NW: 663,
  SPIDER_CHEST_NE: 664,
  /** Flayer Dungeon L3 (`L91`) Khalim's Brain treasure room preset (`DungRm1B..6B.ds1`). */
  DUNGEON_BRAIN_TREASURE: 704,
} as const

/** Canonical Act 3 quest NPC scroll IDs (`C2S 0x31`) verified from `D2Game.dll` (`0x6FD08B60`). */
export const ACT3_QUEST_SCROLL_IDS = {
  A3Q1_CAIN_FIGURINE: 0x20f,
  A3Q1_MESHIF_TRADE: 0x211,
  A3Q1_CAIN_BIRD: 0x213,
  A3Q1_ALKOR_BIRD: 0x216,
  A3Q1_ALKOR_POTION: 0x21a,
  A3Q2_ORMUS_GIDBINN: 0x24b,
  A3Q2_ASHEARA_MERC: 0x24d,
  A3Q2_ORMUS_RING: 0x251,
  A3Q4_ALKOR_TOME: 0x234,
  A3Q5_CAIN_COMPLETE: 0x272,
} as const

/** Fixed `L75` Kurast Docks preset landmark anchors (verified from 1.13c `KurastDocktown.ds1`). */
const L75_LANDMARKS = {
  MESHIF: { x: 5114, y: 5164 },
  ORMUS: { x: 5120, y: 5086 },
  CAIN: { x: 5143, y: 5064 },
  WAYPOINT: { x: 5159, y: 5049 },
  NORTH_BRIDGE: { x: 5143, y: 5045 },
  ALKOR: { x: 5085, y: 5012 },
  ASHEARA: { x: 5034, y: 5092 },
} as const

/** Canonical Act 3 waypoint levels (`WAYPOINT_AREA_IDS_113C[18..26]`). */
const ACT3_WAYPOINT_LEVEL_SET: ReadonlySet<number> = new Set([75, 76, 77, 78, 79, 80, 81, 83, 101])

const ACT3_WAYPOINT_CANDIDATES: readonly number[] = [76, 77, 78, 79, 80, 81, 83, 101]

function isA3G3Area(levelId: number): boolean {
  return (levelId >= 79 && levelId <= 83) || (levelId >= 92 && levelId <= 99)
}

function isDuranceArea(levelId: number): boolean {
  return levelId >= 100 && levelId <= 102
}

const LEFT_HAND_COMBAT_SKILL_IDS: ReadonlySet<number> = new Set([
  0, 96, 97, 106, 111, 112, 116, 144, 152,
])

const PALADIN_AURA_SKILL_IDS: ReadonlySet<number> = new Set([
  98, 99, 100, 102, 103, 104, 105, 108, 109, 110, 113, 114, 115, 118, 119, 120, 122, 123, 124, 125,
])

type Act3EdgeKind = 'outdoor' | 'warp'

export interface Act3LevelEdge {
  readonly to: number
  readonly kind: Act3EdgeKind
}

/**
 * Complete Act 3 Normal (`L75..L102`) level connectivity graph verified directly from 1.13c
 * `Levels.txt` (`DrlgType`, `Vis0..7`, `Warp0..7`).
 */
const ACT3_LEVEL_GRAPH: ReadonlyMap<number, readonly Act3LevelEdge[]> = new Map([
  [75, [{ to: 76, kind: 'outdoor' }]],
  [
    76,
    [
      { to: 75, kind: 'outdoor' },
      { to: 77, kind: 'outdoor' },
      { to: 78, kind: 'outdoor' },
      { to: 84, kind: 'warp' },
      { to: 85, kind: 'warp' },
    ],
  ],
  [
    77,
    [
      { to: 76, kind: 'outdoor' },
      { to: 78, kind: 'outdoor' },
    ],
  ],
  [
    78,
    [
      { to: 76, kind: 'outdoor' },
      { to: 77, kind: 'outdoor' },
      { to: 79, kind: 'outdoor' },
      { to: 86, kind: 'warp' },
      { to: 88, kind: 'warp' },
    ],
  ],
  [
    79,
    [
      { to: 78, kind: 'outdoor' },
      { to: 80, kind: 'outdoor' },
    ],
  ],
  [
    80,
    [
      { to: 79, kind: 'outdoor' },
      { to: 81, kind: 'outdoor' },
      { to: 92, kind: 'warp' },
      { to: 94, kind: 'warp' },
      { to: 95, kind: 'warp' },
    ],
  ],
  [
    81,
    [
      { to: 80, kind: 'outdoor' },
      { to: 82, kind: 'outdoor' },
      { to: 92, kind: 'warp' },
      { to: 96, kind: 'warp' },
      { to: 97, kind: 'warp' },
    ],
  ],
  [
    82,
    [
      { to: 81, kind: 'outdoor' },
      { to: 83, kind: 'outdoor' },
      { to: 98, kind: 'warp' },
      { to: 99, kind: 'warp' },
    ],
  ],
  [
    83,
    [
      { to: 82, kind: 'outdoor' },
      { to: 100, kind: 'warp' },
    ],
  ],
  [84, [{ to: 76, kind: 'warp' }]],
  [85, [{ to: 76, kind: 'warp' }]],
  [
    86,
    [
      { to: 78, kind: 'warp' },
      { to: 87, kind: 'warp' },
    ],
  ],
  [
    87,
    [
      { to: 86, kind: 'warp' },
      { to: 90, kind: 'warp' },
    ],
  ],
  [90, [{ to: 87, kind: 'warp' }]],
  [
    88,
    [
      { to: 78, kind: 'warp' },
      { to: 89, kind: 'warp' },
    ],
  ],
  [
    89,
    [
      { to: 88, kind: 'warp' },
      { to: 91, kind: 'warp' },
    ],
  ],
  [91, [{ to: 89, kind: 'warp' }]],
  [
    92,
    [
      { to: 80, kind: 'warp' },
      { to: 81, kind: 'warp' },
      { to: 93, kind: 'warp' },
    ],
  ],
  [93, [{ to: 92, kind: 'warp' }]],
  [94, [{ to: 80, kind: 'warp' }]],
  [95, [{ to: 80, kind: 'warp' }]],
  [96, [{ to: 81, kind: 'warp' }]],
  [97, [{ to: 81, kind: 'warp' }]],
  [98, [{ to: 82, kind: 'warp' }]],
  [99, [{ to: 82, kind: 'warp' }]],
  [
    100,
    [
      { to: 83, kind: 'warp' },
      { to: 101, kind: 'warp' },
    ],
  ],
  [
    101,
    [
      { to: 100, kind: 'warp' },
      { to: 102, kind: 'warp' },
    ],
  ],
  [102, [{ to: 101, kind: 'warp' }]],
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

/** Shortest deterministic BFS path across `ACT3_LEVEL_GRAPH` from `fromArea` to `toArea`. */
export function findAct3LevelPath(fromArea: number, toArea: number): readonly Act3LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: Act3LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT3_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: Act3LevelEdge[] = []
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

const HEAL_POTION_CODES: ReadonlySet<string> = new Set([
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])

const MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])

function pickManaSafeSkill(
  driver: BotDriver,
  preferredSkillId: number | undefined,
): { readonly skillId: number | undefined; readonly castIntervalFrames: number } {
  const plr = driver.observePlayer()
  const hasSkill = (id: number): boolean =>
    plr.learnedSkills.some((s) => s.skillId === id && s.level > 0 && s.itemGuid === 0xffffffff)

  // If preferred skill is Frozen Orb (64) or player has abundant mana and knows 64, use Frozen Orb
  // (highest AoE damage-per-mana + 50% chill slows Flayers / Bone Fetishes) with 26-frame cast delay.
  if (preferredSkillId === 64 && hasSkill(64) && plr.mana >= 30) {
    return { skillId: 64, castIntervalFrames: 26 }
  }
  if (preferredSkillId === 53 && hasSkill(53) && plr.mana >= 24) {
    return { skillId: 53, castIntervalFrames: 14 }
  }
  if (preferredSkillId === 47 && hasSkill(47) && plr.mana >= 14) {
    return { skillId: 47, castIntervalFrames: 14 }
  }
  if (hasSkill(64) && plr.mana >= 34) {
    return { skillId: 64, castIntervalFrames: 26 }
  }
  if (hasSkill(47) && plr.mana >= 16) {
    return { skillId: 47, castIntervalFrames: 14 }
  }
  if (hasSkill(36) && plr.mana >= 4) {
    return { skillId: 36, castIntervalFrames: 12 }
  }
  return { skillId: preferredSkillId, castIntervalFrames: 12 }
}

function hasInventoryHealPotion(driver: BotDriver): boolean {
  return readPlayerInventoryItems(driver.adapter).some(
    (it) => it.isInventory && HEAL_POTION_CODES.has(it.code),
  )
}

function shouldBreakCombatToHeal(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return true
  return p.maxHp > 0 && p.hp * 100 < p.maxHp * 70 && hasInventoryHealPotion(driver)
}

function maintainCombatVitals(driver: BotDriver, levelId: number, endFrame: number): void {
  if (levelId === 75 || driver.frame >= endFrame) return
  driver.drinkPotionIfNeeded({ hpPct: 82, manaPct: 38, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 80
  const needMana = plr.maxMana > 0 && plr.mana * 100 < plr.maxMana * 38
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

  // Opportunistically scoop dropped HP/MP/Rejuv potions nearby when belt or vitals need refills.
  const beltHp = items.filter((it) => it.isBelt && HEAL_POTION_CODES.has(it.code)).length
  const beltMp = items.filter((it) => it.isBelt && MANA_POTION_CODES.has(it.code)).length
  const wantHpPot = beltHp < 4 || needHp
  const wantMpPot = beltMp < 2 || needMana || plr.mana < 150
  if (wantHpPot || wantMpPot) {
    const pNow = driver.observePlayer()
    const nearPot = readActiveUnits(driver.adapter).groundItems.find(
      (g) =>
        g.levelId === levelId &&
        ((wantHpPot && HEAL_POTION_CODES.has(g.code)) ||
          (wantMpPot && MANA_POTION_CODES.has(g.code))) &&
        distSq(pNow.x, pNow.y, g.x, g.y) <= 18 * 18,
    )
    if (nearPot !== undefined) {
      driver.pickupGroundItem(nearPot.code, {
        maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
      })
    }
  }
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
 * Deterministic same-level frontier navigator over the loaded walkable collision grid.
 *
 * Unlike single-room sampling (which breaks when a 40x40 jungle `Room2` is split in half by a
 * river), this flood-fills strictly across connected walkable sub-tiles within `levelId`,
 * prefers tiles bordering unloaded `Room2`s biased toward `target`, and marks a bucket visited
 * ONLY once the player actually reaches it (preventing dead-end exit seal-off).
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
    readonly primarySkillId?: number | undefined
    readonly bucketSize?: number | undefined
    readonly preferNearest?: boolean | undefined
    readonly isUnexploredRoom?: ((r: ObservedRoom2) => boolean) | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames, driver.frame + Math.max(0, opts.maxFrames | 0))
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
    if (opts.stopWhen()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== levelId) return opts.stopWhen()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return false
    visited.add(bucketKey(plr.x, plr.y, bucketSz))

    if (levelId !== 75) {
      maintainCombatVitals(driver, levelId, endFrame)
      if (opts.engageBlockingMonsters !== false && driver.frame < endFrame) {
        const isA3G3Level = isA3G3Area(levelId)
        const isDurance = isDuranceArea(levelId)
        const isLateAct3 = isA3G3Level || isDurance
        const losGrid = readLoadedCollisionGrid(driver.adapter)
        const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === levelId &&
            m.isHostile &&
            !m.isDead &&
            !(isLateAct3 && ((m.classId >= 258 && m.classId <= 263) || (m.classId >= 351 && m.classId <= 353))) &&
            distSq(plr.x, plr.y, m.x, m.y) <= (isDurance ? 16 * 16 : 14 * 14) &&
            (distSq(plr.x, plr.y, m.x, m.y) <= 5 * 5 ||
              hasClearLine(losGrid, plr.x, plr.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
        )
        if (nearbyHostile) {
          if (isDurance) {
            const closeThreat = readActiveUnits(driver.adapter).monsters.find(
              (m) =>
                m.levelId === levelId &&
                m.isHostile &&
                !m.isDead &&
                !((m.classId >= 258 && m.classId <= 263) || (m.classId >= 351 && m.classId <= 353)) &&
                distSq(plr.x, plr.y, m.x, m.y) <= (m.classId === 216 ? 8 * 8 : 6 * 6),
            )
            if (closeThreat !== undefined) {
              const dx = plr.x - closeThreat.x
              const dy = plr.y - closeThreat.y
              const len = Math.max(1, Math.hypot(dx, dy))
              driver.walkTo(Math.round(plr.x + (dx / len) * 11), Math.round(plr.y + (dy / len) * 11), {
                arrivalRadius: 3,
                maxFrames: Math.min(26, Math.max(0, endFrame - driver.frame)),
                engageBlockingMonsters: false,
                allowedLevelIds: allowedLevels,
              })
              maintainCombatVitals(driver, levelId, endFrame)
            }
            // In Durance (`L100..102`), use short hit-and-move bursts (`<= 28` frames) preferring
            // Frozen Orb (`64`) / Chain Lightning (`53`) so Ghoul Lord Meteors never land on a
            // stationary Sorceress and Stygian Dolls (`216`) die safely outside explosion range.
            const durSkill = pickManaSafeSkill(driver, opts.primarySkillId === 47 ? 64 : opts.primarySkillId)
            driver.engageMonsters({
              levelId,
              searchRadius: 20,
              priorityClassIds: [216, 133, 134, 188],
              skillId: durSkill.skillId,
              castIntervalFrames: durSkill.castIntervalFrames,
              maxFrames: Math.min(durSkill.skillId === 64 ? 28 : 24, Math.max(0, endFrame - driver.frame)),
              stopWhen: () => {
                if (opts.stopWhen() || shouldBreakCombatToHeal(driver)) return true
                const pChk = driver.observePlayer()
                return readActiveUnits(driver.adapter).monsters.some(
                  (m) =>
                    m.levelId === levelId &&
                    m.isHostile &&
                    !m.isDead &&
                    m.classId === 216 &&
                    distSq(pChk.x, pChk.y, m.x, m.y) <= 6 * 6,
                )
              },
            })
            maintainCombatVitals(driver, levelId, endFrame)
            if (opts.stopWhen()) return true
            const pAfterFight = driver.observePlayer()
            if (pAfterFight.areaId !== levelId) return opts.stopWhen()
            if (pAfterFight.hp <= 0 || pAfterFight.animMode === 0 || pAfterFight.animMode === 17) return false
          } else {
            // On Kurast / Travincal / Sewers / Temples, prefer rapid zero-delay Fire Ball
            // (47) or Chain Lightning (53) when clearing close-range blockers so Extra Fast packs
            // cannot swarm the player during Frozen Orb's 26-frame cooldown.
            const rapidChoice =
              isLateAct3 && opts.primarySkillId === 64
                ? pickManaSafeSkill(driver, 47)
                : pickManaSafeSkill(driver, opts.primarySkillId)
            driver.engageMonsters({
              levelId,
              searchRadius: 16,
              skillId: rapidChoice.skillId,
              castIntervalFrames: rapidChoice.castIntervalFrames,
              maxFrames: Math.min(isLateAct3 ? 95 : 45, Math.max(0, endFrame - driver.frame)),
              stopWhen: () => opts.stopWhen() || shouldBreakCombatToHeal(driver),
            })
            maintainCombatVitals(driver, levelId, endFrame)
            if (opts.stopWhen()) return true
            const pAfterFight = driver.observePlayer()
            if (pAfterFight.areaId !== levelId) return opts.stopWhen()
            if (pAfterFight.hp <= 0 || pAfterFight.animMode === 0 || pAfterFight.animMode === 17) return false
          }
        }
      }
    }

    const curTarget = typeof target === 'function' ? target() : target
    const freshRooms2 =
      opts.isUnexploredRoom !== undefined ? readGeneratedLevelRooms(driver.adapter, levelId) : rooms2
    const grid = readLoadedCollisionGrid(driver.adapter)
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
        const score = opts.preferNearest === true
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

    const goal = bestFrontier ?? bestUnvisited
    if (goal === null) {
      if (visited.size > 1) {
        visited.clear()
        visited.add(bucketKey(plr.x, plr.y, bucketSz))
        continue
      }
      break
    }

    const walkStop =
      levelId !== 75 && opts.engageBlockingMonsters !== false
        ? () => {
            if (opts.stopWhen()) return true
            const pWalk = driver.observePlayer()
            if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
            const wGrid = readLoadedCollisionGrid(driver.adapter)
            return readActiveUnits(driver.adapter).monsters.some(
              (m) =>
                m.levelId === levelId &&
                m.isHostile &&
                !m.isDead &&
                distSq(pWalk.x, pWalk.y, m.x, m.y) <= 10 * 10 &&
                hasClearLine(wGrid, pWalk.x, pWalk.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
            )
          }
        : opts.stopWhen

    const frameBeforeWalk = driver.frame
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 5,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: opts.engageBlockingMonsters !== false,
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
      if (driver.frame > frameBeforeWalk + 2) {
        stalls++
        visited.add(bucketKey(goal.x, goal.y, bucketSz))
        if (stalls >= 8) break
      } else {
        // Immediate stopWhen trigger (enemy right in LOS): advance 1 frame if needed so loop makes progress.
        stalls++
        if (stalls >= 10) {
          visited.add(bucketKey(goal.x, goal.y, bucketSz))
          break
        }
      }
    } else {
      stalls = 0
      prevX = pNow.x
      prevY = pNow.y
    }
  }

  return opts.stopWhen()
}

/**
 * Two-stage jungle / indoor warp approach:
 * - On Act 3 jungle levels (`L76..L78`), if the target warp sits inside a side pocket (`Def > 574`),
 *   first follows the river corridor (`Def <= 574`) to the river block sharing the target pocket's
 *   Y band (avoiding unrelated dead-end pockets), then enters the target pocket until the `UNIT_TILE`
 *   is both loaded AND A*-reachable on the live collision grid.
 */
function navigateToWarpReachable(
  driver: BotDriver,
  destLevelId: number,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  const curLvl = driver.currentAreaId
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, driver.frame + opts.maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, curLvl)
  const matchingWarpRooms = rooms2.filter((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  if (matchingWarpRooms.length === 0) return false
  let warpRoom = matchingWarpRooms[0]!
  if (matchingWarpRooms.length > 1) {
    const plr0 = driver.observePlayer()
    matchingWarpRooms.sort((a, b) => {
      const da = distSq(plr0.x, plr0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1))
      const db = distSq(plr0.x, plr0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1))
      return da - db || a.subY - b.subY || a.subX - b.subX
    })
    warpRoom = matchingWarpRooms[0]!
  }

  const wx = warpRoom.subX + (warpRoom.subW >> 1)
  const wy = warpRoom.subY + (warpRoom.subH >> 1)
  const targetPrest = warpRoom.levelPresetId
  const isJungle = curLvl >= 76 && curLvl <= 78

  const isWarpReachable = (): boolean => {
    const warp = readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
    )
    if (warp === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: warp.x, y: warp.y },
      { arrivalRadius: 4, maxNodes: 8000 },
    ).reachedGoal
  }

  if (isWarpReachable() && !isA3G3Area(curLvl)) return true

  const startPlr = driver.observePlayer()
  const startPrest = findRoomAt(rooms2, startPlr.x, startPlr.y)?.levelPresetId ?? null

  const allowJungleRoom = (r: ObservedRoom2): boolean => {
    if (!isJungle) return true
    if (r.levelPresetId === null) return true
    return (
      r.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF ||
      r.levelPresetId === targetPrest ||
      (startPrest !== null && r.levelPresetId === startPrest)
    )
  }

  // Stage 1 (Jungle side pockets): travel along the river corridor until level with the target pocket.
  if (
    !isWarpReachable() &&
    isJungle &&
    targetPrest !== null &&
    targetPrest > ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF &&
    driver.frame < endFrame
  ) {
    const riverRooms = rooms2.filter(
      (r) =>
        r.levelPresetId !== null &&
        r.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF &&
        Math.abs(r.subY + (r.subH >> 1) - wy) <= 80,
    )
    if (riverRooms.length > 0) {
      let sumX = 0
      for (let i = 0; i < riverRooms.length; i++) {
        sumX += riverRooms[i]!.subX + (riverRooms[i]!.subW >> 1)
      }
      const riverTarget: ObservedPoint = {
        x: Math.round(sumX / riverRooms.length),
        y: wy,
      }
      const stage1Budget = Math.max(0, endFrame - driver.frame - 250)
      if (stage1Budget > 20) {
        navigateSameLevelFrontier(driver, curLvl, riverTarget, {
          stopWhen: () => {
            if (isWarpReachable()) return true
            const plr = driver.observePlayer()
            const curR = findRoomAt(rooms2, plr.x, plr.y)
            return (
              curR !== undefined &&
              (curR.levelPresetId === null ||
                curR.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF) &&
              Math.abs(plr.y - wy) <= 55
            )
          },
          maxFrames: stage1Budget,
          allowRoom: allowJungleRoom,
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
      }
    }
  }

  // Stage 2: walk directly into the target warp room until A* reaches the `UNIT_TILE`.
  if (!isWarpReachable() && driver.frame < endFrame) {
    navigateSameLevelFrontier(driver, curLvl, { x: wx, y: wy }, {
      stopWhen: isWarpReachable,
      maxFrames: Math.max(0, endFrame - driver.frame),
      allowRoom: allowJungleRoom,
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId,
    })
  }

  // Stage 3: on Kurast / Sewers / Temple levels (`A3G3`), walk directly up to the A*-reachable
  // warp tile with combat clearing enabled so `enterWarp` / `Obj 194` starts unobstructed. If a
  // tight temple corridor is pinched by breakable urns/barrels (`OperateFn=3`, `mode=0`), smash
  // the blocking container via `C2S 0x13` to clear its `COLLIDE_OBJECT` (`0x0400`) tile and retry.
  if (isWarpReachable() && isA3G3Area(curLvl) && driver.frame < endFrame) {
    const warp = readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
    )
    if (warp !== undefined) {
      for (let walkTry = 0; walkTry < 4 && driver.frame < endFrame; walkTry++) {
        const pNow = driver.observePlayer()
        if (chebyshevDist(pNow.x, pNow.y, warp.x, warp.y) <= 5) break
        const wRes = driver.walkTo(warp.x, warp.y, {
          arrivalRadius: 4,
          maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId === 64 ? 47 : opts.primarySkillId,
        })
        if (wRes.reached) break
        const pStuck = driver.observePlayer()
        const blockers = readActiveUnits(driver.adapter)
          .objects.filter(
            (o) =>
              o.levelId === curLvl &&
              o.animMode === 0 &&
              o.operateFn === 3 &&
              chebyshevDist(pStuck.x, pStuck.y, o.x, o.y) <= 5,
          )
          .sort(
            (a, b) =>
              distSq(pStuck.x, pStuck.y, a.x, a.y) - distSq(pStuck.x, pStuck.y, b.x, b.y) ||
              a.unitId - b.unitId,
          )
        if (blockers.length === 0) break
        for (let b = 0; b < Math.min(2, blockers.length) && driver.frame < endFrame; b++) {
          driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, blockers[b]!.unitId))
          safeStepFrames(driver, 8, undefined, opts.reserveFrames)
        }
      }
    }
  }

  return isWarpReachable()
}

/**
 * Unlock and descend the Act 3 Kurast Sewers L1 (`L92`) -> L2 (`L93`) stairs:
 * 1. Navigate to the Sewer Drain room (`LvlPrest 739..742`) hosting the `L93` warp.
 * 2. Operate `Obj 367` (`SEWER_LEVER`, `OperateFn=45` -> `0x6FD09F60`) via `C2S 0x13`.
 * 3. Wait for the 30-frame quest timer (`0x6FD09EA0`) to open `Obj 366` (`SEWER_STAIRS`) to mode 2.
 * 4. Operate `Obj 366` (`OperateFn=44` -> `0x6FD095E0`) via `C2S 0x13` to descend to `L93`.
 */
function descendKurastSewersL1ToL2(
  driver: BotDriver,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  if (driver.currentAreaId === 93) return true
  if (driver.currentAreaId !== 92) return false

  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, driver.frame + opts.maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 92)
  const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === 93))
  if (warpRoom === undefined) return false

  const target: ObservedPoint = {
    x: warpRoom.subX + (warpRoom.subW >> 1),
    y: warpRoom.subY + (warpRoom.subH >> 1),
  }

  const findStairs = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 92 && o.classId === ACT3_QUEST_OBJECT_IDS.SEWER_STAIRS,
    )
  const findLever = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 92 && o.classId === ACT3_QUEST_OBJECT_IDS.SEWER_LEVER,
    )

  const isDrainObjReachable = (): boolean => {
    const obj = findLever() ?? findStairs()
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 5, maxNodes: 8000 },
    ).reachedGoal
  }

  for (let navTry = 0; navTry < 8 && !isDrainObjReachable() && driver.frame < endFrame; navTry++) {
    const iterFrame = driver.frame
    maintainCombatVitals(driver, 92, endFrame)
    const plrCheck = driver.observePlayer()
    if (plrCheck.hp <= 0 || plrCheck.animMode === 0 || plrCheck.animMode === 17) break
    navigateSameLevelFrontier(driver, 92, target, {
      stopWhen: () => isDrainObjReachable() || shouldBreakCombatToHeal(driver),
      maxFrames: Math.max(0, endFrame - driver.frame - 220),
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId === 64 ? 47 : opts.primarySkillId,
      bucketSize: 16,
    })
    maintainCombatVitals(driver, 92, endFrame)
    if (driver.frame === iterFrame) {
      safeStepFrames(driver, 4, undefined, opts.reserveFrames)
    }
  }

  const anchorObj = findLever() ?? findStairs()
  if (anchorObj === undefined) return false

  // Clear immediate sewer guards around the lever and stairs before interacting.
  maintainCombatVitals(driver, 92, endFrame)
  const fightSkill = pickManaSafeSkill(driver, opts.primarySkillId === 64 ? 47 : opts.primarySkillId)
  driver.walkTo(anchorObj.x, anchorObj.y, {
    arrivalRadius: 4,
    maxFrames: Math.min(240, Math.max(0, endFrame - driver.frame)),
    engageBlockingMonsters: true,
    primarySkillId: fightSkill.skillId,
  })
  driver.engageMonsters({
    levelId: 92,
    searchRadius: 16,
    skillId: fightSkill.skillId,
    castIntervalFrames: fightSkill.castIntervalFrames,
    maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
    stopWhen: () => shouldBreakCombatToHeal(driver),
  })
  maintainCombatVitals(driver, 92, endFrame)

  // Step 1: If `Obj 366` stairs are not open (`mode === 2`), operate `Obj 367` Sewers Lever.
  for (let leverTry = 0; leverTry < 2 && driver.currentAreaId === 92 && driver.frame < endFrame; leverTry++) {
    const stairsCheck = findStairs()
    if (stairsCheck !== undefined && stairsCheck.animMode === 2) break
    const lever = findLever()
    if (lever === undefined) break
    if (lever.animMode === 0) {
      driver.walkTo(lever.x, lever.y, {
        arrivalRadius: 3,
        maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: true,
        primarySkillId: fightSkill.skillId,
      })
      driver.operateObject(
        { unitId: lever.unitId },
        {
          maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame)),
          waitForMode: 1,
        },
      )
    }
    // Wait through the 30-frame (`0x1e`) quest timer for `ACT3Q3_OpenSewerLeverObject_6FD09EA0`
    // to transition `Obj 366` stairs to mode 2.
    safeStepFrames(
      driver,
      54,
      () => {
        const st = findStairs()
        return st !== undefined && st.animMode === 2
      },
      opts.reserveFrames,
    )
  }

  // Step 2: Walk adjacent to opened `Obj 366` Sewers Stairs and send `C2S 0x13` to descend to `L93`.
  for (let attempt = 0; attempt < 4 && driver.currentAreaId === 92 && driver.frame < endFrame; attempt++) {
    const stairs = findStairs()
    if (stairs === undefined) break
    if (stairs.animMode !== 2) {
      safeStepFrames(driver, 20, () => findStairs()?.animMode === 2, opts.reserveFrames)
    }
    const freshStairs = findStairs()
    if (freshStairs === undefined || freshStairs.animMode !== 2) continue

    driver.walkTo(freshStairs.x, freshStairs.y, {
      arrivalRadius: 3,
      maxFrames: Math.min(140, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId,
    })
    if (driver.currentAreaId !== 92 || driver.frame >= endFrame) break
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, freshStairs.unitId))
    safeStepFrames(driver, 24, () => driver.currentAreaId === 93, opts.reserveFrames)
  }

  return Number(driver.currentAreaId) === 93
}

/**
 * Walk efficiently inside `L75` Kurast Docks toward a named town landmark (so distant town NPCs
 * like Alkor or Meshif load cleanly without spending 800 frames wandering dock canals).
 */
function walkToKurastDocksLandmark(
  driver: BotDriver,
  landmark: ObservedPoint,
  opts: {
    readonly stopWhen?: (() => boolean) | undefined
    readonly maxFrames?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): void {
  if (driver.currentAreaId !== 75) return
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 450
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + maxFrames)
  const allowedTown = new Set<number>([75])

  const plr = driver.observePlayer()
  if (opts.stopWhen !== undefined && opts.stopWhen()) return

  // If crossing from south docks (Meshif/Hratli, y > 5120) to north town (Alkor/Bridge, y < 5060)
  // or vice versa, step through the central dock hub near Ormus/Cain first so bridges load smoothly.
  if (
    (plr.y > 5120 && landmark.y < 5060) ||
    (plr.y < 5060 && landmark.y > 5120)
  ) {
    if (driver.frame < endFrame) {
      driver.walkTo(L75_LANDMARKS.ORMUS.x, L75_LANDMARKS.ORMUS.y, {
        arrivalRadius: 10,
        maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
        allowedLevelIds: allowedTown,
        stopWhen: opts.stopWhen,
      })
    }
    if (opts.stopWhen !== undefined && opts.stopWhen()) return
    if (landmark.y < 5060 && driver.frame < endFrame) {
      driver.walkTo(L75_LANDMARKS.NORTH_BRIDGE.x, L75_LANDMARKS.NORTH_BRIDGE.y, {
        arrivalRadius: 10,
        maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
        allowedLevelIds: allowedTown,
        stopWhen: opts.stopWhen,
      })
    }
  }

  if (opts.stopWhen !== undefined && opts.stopWhen()) return
  if (driver.frame < endFrame) {
    driver.walkTo(landmark.x, landmark.y, {
      arrivalRadius: 8,
      maxFrames: Math.max(0, endFrame - driver.frame),
      allowedLevelIds: allowedTown,
      stopWhen: opts.stopWhen,
    })
  }
}

/**
 * Navigate deterministically within Act 3 (`L75..L102`) from `driver.currentAreaId` to
 * `destAreaId` using unlocked waypoints when shorter and `ACT3_LEVEL_GRAPH` outdoor/warp steps
 * otherwise.
 */
function navigateAct3ToLevel(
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
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 1800
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct waypoint jump when currently on a waypoint level and destination WP is unlocked.
  if (
    ACT3_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    ACT3_WAYPOINT_LEVEL_SET.has(target) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    if (driver.currentAreaId === 75) {
      walkToKurastDocksLandmark(driver, L75_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 350, reserve),
        reserveFrames: reserve,
        stopWhen: () => {
          const plr = driver.observePlayer()
          return readActiveUnits(driver.adapter).objects.some(
            (o) => o.isWaypoint && o.levelId === 75 && chebyshevDist(plr.x, plr.y, o.x, o.y) <= 18,
          )
        },
      })
    }
    const jumped = driver.useWaypoint(target, {
      maxFrames: capBudget(driver, Math.max(stepCap, 550), reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === target) return true
  }

  // Waypoint shortcut from any Act 3 waypoint level.
  const directPath = findAct3LevelPath(driver.currentAreaId, target)
  let chosenPath = directPath
  if (ACT3_WAYPOINT_LEVEL_SET.has(driver.currentAreaId)) {
    let bestWp: number | null = null
    let bestLen = directPath !== null ? directPath.length : Number.MAX_SAFE_INTEGER
    for (let i = 0; i < ACT3_WAYPOINT_CANDIDATES.length; i++) {
      const wpArea = ACT3_WAYPOINT_CANDIDATES[i]!
      if (wpArea === driver.currentAreaId) continue
      if (!isPlayerWaypointUnlocked(driver.adapter, wpArea)) continue
      const tail = findAct3LevelPath(wpArea, target)
      if (tail !== null && tail.length + 1 < bestLen) {
        bestLen = tail.length + 1
        bestWp = wpArea
        chosenPath = tail
      }
    }
    if (bestWp !== null && budgetLeft(driver, reserve) > 0) {
      if (driver.currentAreaId === 75) {
        walkToKurastDocksLandmark(driver, L75_LANDMARKS.WAYPOINT, {
          maxFrames: capBudget(driver, 350, reserve),
          reserveFrames: reserve,
          stopWhen: () => {
          const plr = driver.observePlayer()
          return readActiveUnits(driver.adapter).objects.some(
            (o) => o.isWaypoint && o.levelId === 75 && chebyshevDist(plr.x, plr.y, o.x, o.y) <= 18,
          )
        },
        })
      }
      const jumped = driver.useWaypoint(bestWp, {
        maxFrames: capBudget(driver, Math.max(stepCap, 550), reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!jumped) {
        chosenPath = findAct3LevelPath(driver.currentAreaId, target)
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
      if (driver.currentAreaId === 75 && edge.to === 76) {
        walkToKurastDocksLandmark(driver, L75_LANDMARKS.NORTH_BRIDGE, {
          maxFrames: capBudget(driver, 320, reserve),
          reserveFrames: reserve,
        })
      }
      moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
        maxFrames: capBudget(driver, Math.min(edgeBudget, 750), reserve),
        penetrateSubtiles: 10,
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    } else if (driver.currentAreaId === 92 && edge.to === 93) {
      moved = descendKurastSewersL1ToL2(driver, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: edgeBudget,
      })
    } else {
      const reachable = navigateToWarpReachable(driver, edge.to, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: Math.max(0, edgeBudget - 250),
      })
      if (reachable && budgetLeft(driver, reserve) > 15) {
        // Handle Kurast Temple trapdoor stairs (`Obj 194` / `OperateFn=47` -> `0x6FC8DFC0`)
        // sitting directly over temple warps (`L94..L99`): open mode `0 -> 1 -> 2` first, then
        // interact with the opened stairs object (`C2S 0x13`) to descend.
        const curLvlBeforeWarp = driver.currentAreaId
        const warpUnit = readActiveUnits(driver.adapter).warps.find(
          (w) => w.levelId === curLvlBeforeWarp && w.destLevelId === edge.to,
        )
        const trapStairObj =
          warpUnit !== undefined
            ? readActiveUnits(driver.adapter).objects.find(
                (o) =>
                  o.levelId === curLvlBeforeWarp &&
                  o.operateFn === 47 &&
                  distSq(o.x, o.y, warpUnit.x, warpUnit.y) <= 10 * 10,
              )
            : undefined
        if (trapStairObj !== undefined) {
          if (trapStairObj.animMode === 0) {
            driver.operateObject(
              { unitId: trapStairObj.unitId },
              { maxFrames: capBudget(driver, 180, reserve), waitForMode: 2 },
            )
            safeStepFrames(
              driver,
              36,
              () => {
                const fresh = readActiveUnits(driver.adapter).objects.find(
                  (o) => o.unitId === trapStairObj.unitId,
                )
                return fresh !== undefined && fresh.animMode === 2
              },
              reserve,
            )
          }
          for (let attempt = 0; attempt < 3 && driver.currentAreaId !== edge.to && budgetLeft(driver, reserve) > 10; attempt++) {
            driver.walkTo(trapStairObj.x, trapStairObj.y, {
              arrivalRadius: 3,
              maxFrames: capBudget(driver, 100, reserve),
              engageBlockingMonsters: true,
              primarySkillId: opts.primarySkillId,
            })
            if (driver.currentAreaId === edge.to) break
            driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, trapStairObj.unitId))
            safeStepFrames(driver, 24, () => driver.currentAreaId === edge.to, reserve)
          }
          moved = driver.currentAreaId === edge.to
        }
        if (!moved && budgetLeft(driver, reserve) > 15) {
          moved = driver.enterWarp(
            { destLevelId: edge.to },
            { maxFrames: capBudget(driver, 350, reserve) },
          )
        }
      }
    }
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!moved || driver.currentAreaId !== edge.to) {
      return false
    }
  }

  return driver.currentAreaId === target
}

/**
 * Return cleanly to `L75` Kurast Docks via existing town portal, current waypoint, inventory TP
 * scroll/tome (`tsc`/`tbk`), or walking back along `ACT3_LEVEL_GRAPH`.
 */
function returnToKurastDocks(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === 75) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // 1. Existing town portal in current level.
  const existingTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 75,
  )
  if (existingTp !== undefined) {
    const ok = driver.enterPortal(existingTp.unitId, {
      maxFrames: capBudget(driver, 240, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (ok && driver.currentAreaId === 75) return true
  }

  // 2. Inventory Town Portal scroll (`tsc`) or tome (`tbk`).
  if (driver.currentAreaId !== 75 && budgetLeft(driver, reserve) > 30) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpItem !== undefined) {
      if (driver.useInventoryItem(tpItem.unitId)) {
        safeStepFrames(
          driver,
          14,
          () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 75,
            ),
          reserve,
        )
        const spawnedTp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 75,
        )
        if (spawnedTp !== undefined && budgetLeft(driver, reserve) > 10) {
          const entered = driver.enterPortal(spawnedTp.unitId, {
            maxFrames: capBudget(driver, 220, reserve),
          })
          recordVisitedLevel(visited, driver.currentAreaId)
          if (entered && driver.currentAreaId === 75) return true
        }
      }
    }
  }

  // 3. Fallback: walk back along `ACT3_LEVEL_GRAPH`.
  return navigateAct3ToLevel(driver, 75, visited, {
    primarySkillId: opts.primarySkillId,
    reserveFrames: reserve,
    stepMaxFrames: 800,
  })
}

/**
 * Explore multiple jungle or dungeon pockets in the current Act 3 level to activate and fight
 * across all active `MONREG` monster pools while rotating `skillPlan` skills.
 */
function sweepAct3CombatLevel(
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

  let skillCursor = 0
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  // Build deterministic patrol targets spread across river/dungeon rooms.
  const patrolTargets: ObservedPoint[] = []
  if (levelId >= 76 && levelId <= 78) {
    // Advance progressively northward along the river corridor (`Def <= 574`), visiting multiple
    // macro-blocks so all 3 `MONREG` jungle monster pools spawn reliably.
    const riverRooms = rooms2.filter(
      (r) => r.levelPresetId === null || r.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF,
    )
    const yBuckets = new Map<number, ObservedRoom2[]>()
    for (let i = 0; i < riverRooms.length; i++) {
      const r = riverRooms[i]!
      const band = Math.floor(r.subY / 160) * 160
      const list = yBuckets.get(band)
      if (list !== undefined) list.push(r)
      else yBuckets.set(band, [r])
    }
    const sortedBands = [...yBuckets.keys()].sort((a, b) => b - a)
    for (let i = 0; i < sortedBands.length; i++) {
      const bandRooms = yBuckets.get(sortedBands[i]!)!
      let sx = 0
      let sy = 0
      for (let j = 0; j < bandRooms.length; j++) {
        sx += bandRooms[j]!.subX + (bandRooms[j]!.subW >> 1)
        sy += bandRooms[j]!.subY + (bandRooms[j]!.subH >> 1)
      }
      patrolTargets.push({ x: Math.round(sx / bandRooms.length), y: Math.round(sy / bandRooms.length) })
    }
  } else {
    // Dungeon levels (`L84`, `L85`, etc.): spread targets across quadrants of `Room2`s.
    const sorted = rooms2
      .slice()
      .sort((a, b) => a.subY - b.subY || a.subX - b.subX)
    const step = Math.max(1, Math.floor(sorted.length / Math.max(1, roomsPerLevel)))
    for (let i = 0; i < sorted.length; i += step) {
      const r = sorted[i]!
      patrolTargets.push({ x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) })
    }
  }

  const startPlr = driver.observePlayer()
  const startPrest = findRoomAt(rooms2, startPlr.x, startPlr.y)?.levelPresetId ?? null

  for (let r = 0; r < roomsPerLevel && driver.frame < levelEndFrame; r++) {
    const rem = Math.max(0, levelEndFrame - driver.frame)
    if (rem <= 15) break

    if (skillPlan.auraSkills.length > 1) {
      safeSelectSkill(driver, 'right', skillPlan.auraSkills[r % skillPlan.auraSkills.length]!)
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

    const perStepBudget = Math.min(Math.floor(rem / Math.max(1, roomsPerLevel - r)) + 40, rem)

    // Move to the next macro-band / room target first (using jungle-aware frontier on L76..78).
    if (r < patrolTargets.length) {
      const pt = patrolTargets[r]!
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, pt.x, pt.y) > 20) {
        navigateSameLevelFrontier(driver, levelId, pt, {
          stopWhen: () => {
            recordSeen()
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 24
          },
          maxFrames: Math.min(Math.floor(perStepBudget * 0.65), Math.max(0, levelEndFrame - driver.frame)),
          allowRoom:
            levelId >= 76 && levelId <= 78
              ? (rm) =>
                  rm.levelPresetId === null ||
                  rm.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF ||
                  (startPrest !== null && rm.levelPresetId === startPrest)
              : undefined,
          engageBlockingMonsters: true,
          primarySkillId: chosenSkill,
        })
      }
    }

    const fightRem = Math.max(0, levelEndFrame - driver.frame)
    if (fightRem > 15) {
      maintainCombatVitals(driver, levelId, levelEndFrame)
      if (isA3G3Area(levelId) || isDuranceArea(levelId)) {
        // On A3G3 Kurast / Sewers / Temple and A3G4 Durance levels, fight in bounded vitals-checked
        // chunks with elemental rotation and melee-surround / Stygian-Doll kiting so Fire-resistant,
        // Extra-Fast, or exploding-doll packs never burst down the Sorceress while standing still.
        const isDurance = isDuranceArea(levelId)
        const chunkEnd = Math.min(
          levelEndFrame,
          driver.frame + Math.max(140, Math.floor(perStepBudget * 0.55)),
        )
        for (let c = 0; c < 4 && driver.frame < chunkEnd; c++) {
          const iterStart = driver.frame
          maintainCombatVitals(driver, levelId, levelEndFrame)
          const pCur = driver.observePlayer()
          if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) break
          const nearMelee = readActiveUnits(driver.adapter).monsters.find(
            (m) =>
              m.levelId === levelId &&
              m.isHostile &&
              !m.isDead &&
              distSq(pCur.x, pCur.y, m.x, m.y) <= (isDurance && m.classId === 216 ? 7 * 7 : 4 * 4),
          )
          if (
            nearMelee !== undefined &&
            ((isDurance && nearMelee.classId === 216) || pCur.hp * 100 < pCur.maxHp * 85)
          ) {
            const dx = pCur.x - nearMelee.x
            const dy = pCur.y - nearMelee.y
            const len = Math.max(1, Math.hypot(dx, dy))
            driver.walkTo(Math.round(pCur.x + (dx / len) * 9), Math.round(pCur.y + (dy / len) * 9), {
              arrivalRadius: 3,
              maxFrames: Math.min(24, Math.max(0, chunkEnd - driver.frame)),
              engageBlockingMonsters: false,
            })
            maintainCombatVitals(driver, levelId, levelEndFrame)
          }
          const rotSkill =
            skillPlan.offensiveSkills.length > 0
              ? skillPlan.offensiveSkills[(skillCursor + c) % skillPlan.offensiveSkills.length]!
              : chosenSkill
          const rotHand: SkillHand | undefined =
            rotSkill !== undefined && LEFT_HAND_COMBAT_SKILL_IDS.has(rotSkill)
              ? 'left'
              : rotSkill !== undefined
                ? 'right'
                : undefined
          const safeChoice = pickManaSafeSkill(driver, rotSkill)
          const cadence = safeChoice.skillId === 47 ? 10 : safeChoice.castIntervalFrames
          const engaged = driver.engageMonsters({
            levelId,
            searchRadius: 22,
            skillId: safeChoice.skillId,
            hand: rotHand,
            castIntervalFrames: cadence,
            maxFrames: Math.min(isDurance ? 28 : 68, Math.max(0, chunkEnd - driver.frame)),
            stopWhen: () => {
              if (shouldBreakCombatToHeal(driver)) return true
              if (!isDurance) return false
              const pChk = driver.observePlayer()
              return readActiveUnits(driver.adapter).monsters.some(
                (m) =>
                  m.levelId === levelId &&
                  m.isHostile &&
                  !m.isDead &&
                  m.classId === 216 &&
                  distSq(pChk.x, pChk.y, m.x, m.y) <= 7 * 7,
              )
            },
          })
          maintainCombatVitals(driver, levelId, levelEndFrame)
          if (isDurance && driver.frame < chunkEnd) {
            // Sidestep after each Durance volley to dodge Ghoul Lord Meteors & approaching Dolls.
            const pSidestep = driver.observePlayer()
            const nearest = readActiveUnits(driver.adapter).monsters.find(
              (m) => m.levelId === levelId && m.isHostile && !m.isDead && distSq(pSidestep.x, pSidestep.y, m.x, m.y) <= 14 * 14,
            )
            if (nearest !== undefined) {
              const dx = pSidestep.x - nearest.x
              const dy = pSidestep.y - nearest.y
              const len = Math.max(1, Math.hypot(dx, dy))
              driver.walkTo(
                Math.round(pSidestep.x + (dx / len) * 7),
                Math.round(pSidestep.y + (dy / len) * 7),
                {
                  arrivalRadius: 2,
                  maxFrames: Math.min(20, Math.max(0, chunkEnd - driver.frame)),
                  engageBlockingMonsters: false,
                },
              )
            }
          }
          recordSeen()
          if (engaged.killedCount === 0 && engaged.framesUsed <= 4 && driver.frame === iterStart) break
        }
      } else {
        const safeChoice = pickManaSafeSkill(driver, chosenSkill)
        driver.clearRoom({
          skillId: safeChoice.skillId,
          hand: chosenHand,
          castIntervalFrames: safeChoice.castIntervalFrames,
          levelId,
          maxFrames: Math.min(Math.max(120, Math.floor(perStepBudget * 0.5)), Math.max(0, levelEndFrame - driver.frame)),
          findPopulatedRoomIfEmpty: true,
        })
        maintainCombatVitals(driver, levelId, levelEndFrame)
        recordSeen()
      }
    }
  }
}

/**
 * Goal: `visit-and-clear-levels` for Act 3 Normal (`L75..L102`).
 */
function runAct3VisitAndClearLevels(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  _state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  if (params.startWaypointAreaId !== undefined && driver.currentAreaId !== params.startWaypointAreaId) {
    if (driver.currentAreaId === 75) {
      walkToKurastDocksLandmark(driver, L75_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 350),
        stopWhen: () => {
          const plr = driver.observePlayer()
          return readActiveUnits(driver.adapter).objects.some(
            (o) => o.isWaypoint && o.levelId === 75 && chebyshevDist(plr.x, plr.y, o.x, o.y) <= 18,
          )
        },
      })
    }
    const jumped = driver.useWaypoint(params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 550),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) {
      notes.push(`waypoint-jump-failed:${String(params.startWaypointAreaId)}`)
    }
  }

  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 3
  const reserveForTownReturn = params.returnToTown === true ? 360 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 75)
  const navTargets = combatTargets.length > 0 ? combatTargets : cell.targetLevels

  for (let i = 0; i < navTargets.length && budgetLeft(driver, reserveForTownReturn) > 20; i++) {
    const targetLvl = navTargets[i]!
    const levelsRemaining = navTargets.length - i
    const arrived = navigateAct3ToLevel(driver, targetLvl, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTownReturn,
      stepMaxFrames: Math.min(1800, budgetLeft(driver, reserveForTownReturn)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== targetLvl) {
      notes.push(`level-not-reached:${String(targetLvl)}`)
      continue
    }

    if (targetLvl === 75) continue

    const isLastLevel = i === navTargets.length - 1
    // When traversing through `L78` purely as the waypoint staging area for Swampy Pit / Flayer
    // Dungeon, proceed straight to the dungeon warp (dedicated L78 cells sweep Flayer Jungle).
    if (!isLastLevel && targetLvl === 78) continue
    // When traversing through `L76` purely en route to a dungeon (`L84` / `L85`), keep the
    // Spider Forest clear concise so ample budget remains for the dungeon sweep itself.
    const roomsHere = !isLastLevel && targetLvl === 76 ? Math.min(roomsPerLevel, 2) : roomsPerLevel
    const perLevelBudget = Math.floor(
      budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining),
    )
    const levelEndFrame = Math.min(
      driver.maxFrames - reserveForTownReturn,
      driver.frame + (isLastLevel ? perLevelBudget : Math.min(perLevelBudget, 700)),
    )

    sweepAct3CombatLevel(
      driver,
      targetLvl,
      roomsHere,
      skillPlan,
      levelEndFrame,
      cell.expectedMonsters,
    )
  }

  if (params.returnToTown === true && driver.currentAreaId !== 75) {
    const back = returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    })
    if (!back) {
      notes.push('return-to-town-incomplete')
    }
  }
}

/**
 * Locate Khalim's Eye Chest (`Obj 407`, `OperateFn=58` -> `0x6FD0A4C0`) inside `L85` Spider Cavern
 * by navigating toward the `LvlPrest` 663/664 chest quadrant until `Obj 407` is both loaded and
 * A*-reachable.
 */
function locateKhalimEyeChestInL85(
  driver: BotDriver,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): ObservedObject | null {
  if (driver.currentAreaId !== 85) return null
  const r85 = readGeneratedLevelRooms(driver.adapter, 85)
  const chestRooms = r85.filter(
    (rm) =>
      rm.levelPresetId === ACT3_LVL_PREST_IDS.SPIDER_CHEST_NW ||
      rm.levelPresetId === ACT3_LVL_PREST_IDS.SPIDER_CHEST_NE,
  )
  let target: ObservedPoint
  if (chestRooms.length > 0) {
    let minX = Number.MAX_SAFE_INTEGER
    let maxX = Number.MIN_SAFE_INTEGER
    let minY = Number.MAX_SAFE_INTEGER
    let maxY = Number.MIN_SAFE_INTEGER
    for (let i = 0; i < chestRooms.length; i++) {
      const rm = chestRooms[i]!
      if (rm.subX < minX) minX = rm.subX
      if (rm.subX + rm.subW > maxX) maxX = rm.subX + rm.subW
      if (rm.subY < minY) minY = rm.subY
      if (rm.subY + rm.subH > maxY) maxY = rm.subY + rm.subH
    }
    target = { x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 }
  } else {
    const plr = driver.observePlayer()
    target = { x: plr.x, y: plr.y }
  }

  const findChest = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 85 && o.classId === ACT3_QUEST_OBJECT_IDS.KHALIM_EYE_CHEST,
    )

  const isChestReachable = (): boolean => {
    const obj = findChest()
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 4, maxNodes: 8000 },
    ).reachedGoal
  }

  navigateSameLevelFrontier(driver, 85, target, {
    stopWhen: isChestReachable,
    maxFrames: capBudget(driver, opts.maxFrames, opts.reserveFrames),
    engageBlockingMonsters: true,
    primarySkillId: opts.primarySkillId,
  })

  return findChest() ?? null
}

/**
 * Goal: `quest-a3q1-golden-bird` (all 4 milestones on fresh `w20 === 0` save):
 * 1. `a3q1-jade-figurine`: `L75 -> L76 -> L85` Spider Cavern -> kill Sszark / first Act 3 unique
 *    boss -> pick up `j34` Jade Figurine from ground (`w20 & 0x0040`).
 * 2. `a3q1-meshif-bird`: Return to `L75` Kurast Docks -> Meshif (`264` / `0x108`) scroll `0x211`
 *    trades `j34` -> `g34` Golden Bird.
 * 3. `a3q1-alkor-potion`: Alkor (`254` / `0xFE`) scrolls `0x216` (`w20 & 0x0002`) then `0x21A`
 *    -> grants `xyz` Potion of Life + `w20 & 0x2021` + `C2S 0x40` checkpoint.
 * 4. `a3q1-drink-potion`: Use `xyz` via `C2S 0x20` (`+20` max HP, clears `w20 & 0x0020`) + final
 *    `C2S 0x40` checkpoint.
 */
function runQuestA3Q1GoldenBird(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 1100 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Boss-killing skill: prefer Frozen Orb (64) or Chain Lightning (53) against Fire-Enchanted Sszark.
  const bossSkillId =
    skillPlan.offensiveSkills.includes(64)
      ? 64
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId

  const hasJadeInInv = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'j34')
  const hasJadeOnGround = (): boolean =>
    readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'j34')

  const tryPickJade = (): boolean => {
    if (hasJadeInInv()) return true
    if (!hasJadeOnGround()) return false
    const picked = driver.pickupGroundItem('j34', {
      maxFrames: capBudget(driver, 220, returnReserve),
    })
    return picked !== null || hasJadeInInv()
  }

  // Enter L85 Spider Cavern via L75 -> L76 so Sszark the Burning (SU#21) is guaranteed.
  if (
    !navigateAct3ToLevel(driver, 85, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 2100,
    })
  ) {
    notes.push('a3q1-failed-enter-l85')
    return
  }

  tryPickJade()

  // Locate the chest/Sszark quadrant in L85 and defeat Sszark + nearby spiders until `j34` drops.
  if (!hasJadeInInv() && driver.currentAreaId === 85) {
    const chest = locateKhalimEyeChestInL85(driver, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      maxFrames: 1200,
    })

    const anchor: ObservedPoint =
      chest !== null ? { x: chest.x, y: chest.y } : driver.observePlayer()

    // Engage Sszark (`classId=125`) and nearby hostiles around the chest quadrant.
    for (let round = 0; round < 3 && !hasJadeInInv() && !hasJadeOnGround() && budgetLeft(driver, returnReserve) > 40; round++) {
      const spiders = readActiveUnits(driver.adapter).monsters.filter(
        (m) => m.levelId === 85 && m.isHostile && !m.isDead && m.classId === ACT3_NPC_AND_BOSS_IDS.SSZARK_CLASS,
      )
      const nearestBoss: ObservedMonster | undefined = spiders.sort(
        (a, b) =>
          distSq(anchor.x, anchor.y, a.x, a.y) - distSq(anchor.x, anchor.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )[0]
      if (nearestBoss !== undefined) {
        driver.walkTo(nearestBoss.x, nearestBoss.y, {
          arrivalRadius: 10,
          maxFrames: capBudget(driver, 220, returnReserve),
          engageBlockingMonsters: true,
          primarySkillId: bossSkillId,
          stopWhen: hasJadeOnGround,
        })
      }
      driver.engageMonsters({
        levelId: 85,
        searchRadius: 42,
        skillId: bossSkillId,
        targetClassIds: [ACT3_NPC_AND_BOSS_IDS.SSZARK_CLASS],
        maxFrames: capBudget(driver, 420, returnReserve),
        stopWhen: hasJadeOnGround,
      })
      if (!hasJadeOnGround() && budgetLeft(driver, returnReserve) > 40) {
        driver.engageMonsters({
          levelId: 85,
          searchRadius: 36,
          skillId: skillPlan.primarySkillId,
          maxFrames: capBudget(driver, 240, returnReserve),
          stopWhen: hasJadeOnGround,
        })
      }
    }

    safeStepFrames(driver, 10, hasJadeOnGround, returnReserve)
    if (!tryPickJade()) {
      notes.push('a3q1-jade-figurine-not-picked')
      return
    }
  }

  safeCheckpointQuestLog(driver, state)
  if (params.claimReward === false) return

  // Return to L75 Kurast Docks via TP.
  if (
    !returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 750,
    })
  ) {
    notes.push('a3q1-failed-return-to-l75')
    return
  }

  // Step 2: Trade Jade Figurine (`j34`) to Meshif (`264`) -> Golden Bird (`g34`, scroll `0x211`).
  walkToKurastDocksLandmark(driver, L75_LANDMARKS.MESHIF, {
    maxFrames: capBudget(driver, 380, 380),
    reserveFrames: 380,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.MESHIF &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const meshifOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.MESHIF, {
    scrollIds: [ACT3_QUEST_SCROLL_IDS.A3Q1_MESHIF_TRADE],
    maxFrames: capBudget(driver, 240, 320),
  })
  if (!meshifOk) {
    notes.push('a3q1-meshif-talk-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)

  // Step 3: Turn in Golden Bird (`g34`) to Alkor (`254`, scrolls `0x216` -> `0x21A`) -> `xyz` + `w20 & 0x2021`.
  walkToKurastDocksLandmark(driver, L75_LANDMARKS.ALKOR, {
    maxFrames: capBudget(driver, 480, 120),
    reserveFrames: 120,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.ALKOR &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const alkorOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ALKOR, {
    scrollIds: [ACT3_QUEST_SCROLL_IDS.A3Q1_ALKOR_BIRD, ACT3_QUEST_SCROLL_IDS.A3Q1_ALKOR_POTION],
    maxFrames: capBudget(driver, 240, 40),
  })
  if (!alkorOk) {
    notes.push('a3q1-alkor-talk-failed')
    return
  }
  // Emit `C2S 0x40` BEFORE drinking `xyz` so `S2C 0x28` explicitly records `w20 & 0x2021` (bit 5 SET).
  safeCheckpointQuestLog(driver, state)

  // Step 4: Drink Potion of Life (`xyz`) via `C2S 0x20` (`+20` max HP, clears `w20` bit 5).
  const hasPotion = readPlayerInventoryItems(driver.adapter).some(
    (it) => it.isInventory && it.code === 'xyz',
  )
  if (!hasPotion) {
    notes.push('a3q1-potion-missing')
    return
  }
  const drank = driver.useInventoryItem('xyz')
  if (!drank) {
    notes.push('a3q1-drink-potion-failed')
    return
  }
  safeStepFrames(
    driver,
    6,
    () => (readPlayerQuestWord(driver.adapter, 20) & 0x0020) === 0,
  )
}

/**
 * Locate the Gidbinn Altar (`Obj 252`, `ACT3Q2_OperateGidbinnAltar_6FD09C80_113c`) inside `L78`
 * Flayer Jungle by visiting the Flayer Village / Pygmy clearings (`LvlPrest 595..604`, checking
 * the clearing containing the `L88` Flayer Dungeon warp first, then any remaining Pygmy clearings)
 * until `Obj 252` is loaded and A*-reachable.
 */
function locateGidbinnAltarInL78(
  driver: BotDriver,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): ObservedObject | null {
  if (driver.currentAreaId !== 78) return null
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, driver.frame + opts.maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 78)

  const findAltar = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 78 && o.classId === ACT3_QUEST_OBJECT_IDS.GIDBINN_ALTAR,
    )

  const isAltarReachable = (): boolean => {
    const obj = findAltar()
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 4, maxNodes: 8000 },
    ).reachedGoal
  }

  if (isAltarReachable()) return findAltar() ?? null

  // Group Pygmy clearings (`595..604`) by levelPresetId and compute their centroids.
  const clearingGroups = new Map<number, ObservedRoom2[]>()
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (
      r.levelPresetId !== null &&
      r.levelPresetId >= ACT3_LVL_PREST_IDS.FLAYER_PYGMY_MIN_DEF &&
      r.levelPresetId <= ACT3_LVL_PREST_IDS.FLAYER_PYGMY_MAX_DEF
    ) {
      const list = clearingGroups.get(r.levelPresetId)
      if (list !== undefined) list.push(r)
      else clearingGroups.set(r.levelPresetId, [r])
    }
  }

  // Order candidate clearings:
  // 1) Clearing with L88 Flayer Dungeon warp (Flayer Village hosts Gidbinn Altar in 1.13c),
  // 2) Clearings without L86 warp,
  // 3) Remaining Pygmy clearings.
  const candidatePrests = [...clearingGroups.keys()].sort((a, b) => {
    const ra = clearingGroups.get(a)!
    const rb = clearingGroups.get(b)!
    const score = (rs: readonly ObservedRoom2[]): number => {
      if (rs.some((r) => r.warps.some((w) => w.destLevelId === 88))) return 0
      if (rs.some((r) => r.warps.some((w) => w.destLevelId === 86))) return 2
      return 1
    }
    return score(ra) - score(rb) || a - b
  })

  for (let idx = 0; idx < candidatePrests.length && driver.frame < endFrame; idx++) {
    if (isAltarReachable()) break
    const targetPrest = candidatePrests[idx]!
    const groupRooms = clearingGroups.get(targetPrest)!
    let minX = Number.MAX_SAFE_INTEGER
    let maxX = Number.MIN_SAFE_INTEGER
    let minY = Number.MAX_SAFE_INTEGER
    let maxY = Number.MIN_SAFE_INTEGER
    for (let i = 0; i < groupRooms.length; i++) {
      const r = groupRooms[i]!
      if (r.subX < minX) minX = r.subX
      if (r.subX + r.subW > maxX) maxX = r.subX + r.subW
      if (r.subY < minY) minY = r.subY
      if (r.subY + r.subH > maxY) maxY = r.subY + r.subH
    }
    const targetCenter: ObservedPoint = { x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 }
    const plr0 = driver.observePlayer()
    const startPrest = findRoomAt(rooms2, plr0.x, plr0.y)?.levelPresetId ?? null
    const allowClearing = (r: ObservedRoom2): boolean =>
      r.levelPresetId === null ||
      r.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF ||
      r.levelPresetId === targetPrest ||
      (startPrest !== null && r.levelPresetId === startPrest)

    // Stage 1: follow the river corridor until level with the target clearing's Y band.
    const riverRooms = rooms2.filter(
      (r) =>
        r.levelPresetId !== null &&
        r.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF &&
        Math.abs(r.subY + (r.subH >> 1) - targetCenter.y) <= 80,
    )
    if (riverRooms.length > 0 && driver.frame < endFrame) {
      let sx = 0
      for (let i = 0; i < riverRooms.length; i++) {
        sx += riverRooms[i]!.subX + (riverRooms[i]!.subW >> 1)
      }
      const riverPt: ObservedPoint = { x: Math.round(sx / riverRooms.length), y: targetCenter.y }
      navigateSameLevelFrontier(driver, 78, riverPt, {
        stopWhen: () => {
          if (isAltarReachable()) return true
          const p = driver.observePlayer()
          const curR = findRoomAt(rooms2, p.x, p.y)
          return (
            curR !== undefined &&
            (curR.levelPresetId === null ||
              curR.levelPresetId <= ACT3_LVL_PREST_IDS.JUNGLE_RIVER_MAX_DEF) &&
            Math.abs(p.y - targetCenter.y) <= 55
          )
        },
        maxFrames: Math.min(450, Math.max(0, endFrame - driver.frame)),
        allowRoom: allowClearing,
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    }

    // Stage 2: sweep into the clearing's center and corners until `Obj 252` is loaded & reachable.
    const sweepPoints: readonly ObservedPoint[] = [
      targetCenter,
      { x: minX + ((maxX - minX) >> 2), y: minY + ((maxY - minY) >> 2) },
      { x: maxX - ((maxX - minX) >> 2), y: minY + ((maxY - minY) >> 2) },
      { x: minX + ((maxX - minX) >> 2), y: maxY - ((maxY - minY) >> 2) },
      { x: maxX - ((maxX - minX) >> 2), y: maxY - ((maxY - minY) >> 2) },
    ]
    for (let s = 0; s < sweepPoints.length && !isAltarReachable() && driver.frame < endFrame; s++) {
      const pt = sweepPoints[s]!
      navigateSameLevelFrontier(driver, 78, pt, {
        stopWhen: () => {
          if (isAltarReachable()) return true
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 14
        },
        maxFrames: Math.min(260, Math.max(0, endFrame - driver.frame)),
        allowRoom: allowClearing,
        engageBlockingMonsters: true,
        primarySkillId: opts.primarySkillId,
      })
    }
  }

  return findAltar() ?? null
}

/**
 * Goal: `quest-a3q2-blade-of-old-religion` (Word 19, full 3/3 quest chain):
 * 1. `a3q2-gidbinn-drop`: WP `L75 -> L78` Flayer Jungle -> locate & operate `Obj 252` Gidbinn
 *    Altar -> stay near altar through the 7-tick quest timer (`0x6FD08F30`) -> defeat spawned
 *    Gidbinn boss pack -> pick up `g33` from ground (`w19 & 0x0200`) -> `C2S 0x40`.
 * 2. `a3q2-ormus-ring`: Return to `L75` Kurast Docks -> Ormus (`255`) scrolls `0x24B` (`w19 &
 *    0x0040`, removes `g33`) then `0x251` (grants rare ring `rin` + `w19 & 0x0100`) -> `C2S 0x40`.
 * 3. `a3q2-asheara-merc`: Walk to Asheara (`252`) -> scroll `0x24D` (grants free Iron Wolf merc
 *    + sets `w19 & 0x0080` AND completes `w19 & 0x2001` because Ormus bit 8 is set) -> `C2S 0x40`.
 */
function runQuestA3Q2BladeOfOldReligion(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 1150 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const bossSkillId =
    skillPlan.offensiveSkills.includes(64)
      ? 64
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId

  const hasGidbinnInInv = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'g33')
  const hasGidbinnOnGround = (): boolean =>
    readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'g33')

  const tryPickGidbinn = (): boolean => {
    if (hasGidbinnInInv()) return true
    if (!hasGidbinnOnGround()) return false
    const picked = driver.pickupGroundItem('g33', {
      maxFrames: capBudget(driver, 220, returnReserve),
    })
    return picked !== null || hasGidbinnInInv()
  }

  // Step 1: Travel from L75 Kurast Docks to L78 Flayer Jungle via WP.
  if (
    !navigateAct3ToLevel(driver, 78, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 1200,
    })
  ) {
    notes.push('a3q2-failed-enter-l78')
    return
  }

  // Locate `Obj 252` Gidbinn Altar inside L78 Flayer Village.
  const altar = locateGidbinnAltarInL78(driver, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: returnReserve,
    maxFrames: 1600,
  })
  if (altar === null) {
    notes.push('a3q2-gidbinn-altar-not-found')
    return
  }

  // Clear immediate guards around the Gidbinn Altar before operating it.
  maintainCombatVitals(driver, 78, driver.maxFrames - returnReserve)
  const preAltarSkill = pickManaSafeSkill(driver, bossSkillId)
  driver.walkTo(altar.x, altar.y, {
    arrivalRadius: 10,
    maxFrames: capBudget(driver, 200, returnReserve),
    engageBlockingMonsters: true,
    primarySkillId: preAltarSkill.skillId,
  })
  driver.engageMonsters({
    levelId: 78,
    searchRadius: 22,
    skillId: preAltarSkill.skillId,
    castIntervalFrames: preAltarSkill.castIntervalFrames,
    maxFrames: capBudget(driver, 280, returnReserve),
  })
  maintainCombatVitals(driver, 78, driver.maxFrames - returnReserve)

  // Record existing active monster IDs before triggering the 7-tick altar ambush timer.
  const preAltarMonsterIds = new Set<number>(
    readActiveUnits(driver.adapter).monsters.map((m) => m.unitId),
  )

  // Operate `Obj 252` Gidbinn Altar (`ACT3Q2_OperateGidbinnAltar_6FD09C80_113c`).
  driver.operateObject(
    { unitId: altar.unitId },
    {
      maxFrames: capBudget(driver, 200, returnReserve),
      waitForMode: 1,
    },
  )

  // Stay near the altar through the 7-tick timer (`0x6FD08F30` requires a player in an adjacent
  // room!) until the Gidbinn ambush boss pack spawns, then burst down the boss (`407` / unique)
  // and guards using rapid Fire Ball (47) + frequent vital checks until `g33` drops.
  const waitEndFrame = Math.min(
    driver.maxFrames - returnReserve,
    driver.frame + 500,
  )
  let ambushDetected = false
  while (driver.frame < waitEndFrame && !hasGidbinnOnGround() && !hasGidbinnInInv()) {
    maintainCombatVitals(driver, 78, waitEndFrame)
    const pCur = driver.observePlayer()
    if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) break
    const rapidBurstSkill =
      pCur.mana >= 16 && pCur.learnedSkills.some((s) => s.skillId === 47 && s.level > 0)
        ? { skillId: 47, castIntervalFrames: 9 }
        : pickManaSafeSkill(driver, bossSkillId)
    const activeMons = readActiveUnits(driver.adapter).monsters.filter(
      (m) => m.levelId === 78 && m.isHostile && !m.isDead,
    )
    const newNearby = activeMons.filter(
      (m) => !preAltarMonsterIds.has(m.unitId) && distSq(altar.x, altar.y, m.x, m.y) <= 36 * 36,
    )
    const anyNearAltar = activeMons.filter(
      (m) => distSq(altar.x, altar.y, m.x, m.y) <= 26 * 26,
    )
    if (newNearby.length > 0) {
      ambushDetected = true
    }
    if (newNearby.length > 0 || anyNearAltar.length > 0) {
      const targetMon = (newNearby.length > 0 ? newNearby : anyNearAltar).sort(
        (a, b) =>
          (a.classId === 407 ? 0 : 1) - (b.classId === 407 ? 0 : 1) ||
          distSq(altar.x, altar.y, a.x, a.y) - distSq(altar.x, altar.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )[0]!
      if (chebyshevDist(pCur.x, pCur.y, targetMon.x, targetMon.y) > 12) {
        driver.walkTo(targetMon.x, targetMon.y, {
          arrivalRadius: 10,
          maxFrames: Math.min(40, Math.max(0, waitEndFrame - driver.frame)),
          engageBlockingMonsters: true,
          primarySkillId: rapidBurstSkill.skillId,
          stopWhen: () => hasGidbinnOnGround() || shouldBreakCombatToHeal(driver),
        })
      }
      driver.engageMonsters({
        levelId: 78,
        searchRadius: 32,
        priorityClassIds: [407],
        skillId: rapidBurstSkill.skillId,
        castIntervalFrames: rapidBurstSkill.castIntervalFrames,
        maxFrames: Math.min(30, Math.max(0, waitEndFrame - driver.frame)),
        stopWhen: () => hasGidbinnOnGround() || shouldBreakCombatToHeal(driver),
      })
    } else {
      // Keep player near the altar room while waiting for the 7-tick timer to fire.
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, altar.x, altar.y) > 10) {
        driver.walkTo(altar.x, altar.y, {
          arrivalRadius: 6,
          maxFrames: Math.min(60, Math.max(0, waitEndFrame - driver.frame)),
          engageBlockingMonsters: true,
          primarySkillId: bossSkillId,
          stopWhen: hasGidbinnOnGround,
        })
      } else {
        safeStepFrames(
          driver,
          15,
          () =>
            hasGidbinnOnGround() ||
            readActiveUnits(driver.adapter).monsters.some(
              (m) =>
                m.levelId === 78 &&
                m.isHostile &&
                !m.isDead &&
                (!preAltarMonsterIds.has(m.unitId) || distSq(altar.x, altar.y, m.x, m.y) <= 22 * 22),
            ),
          returnReserve,
        )
      }
    }
  }

  // If the boss pack spawned slightly farther from the altar, do a wider sweep before giving up.
  if (!hasGidbinnOnGround() && !hasGidbinnInInv() && budgetLeft(driver, returnReserve) > 40) {
    if (!ambushDetected) {
      notes.push('a3q2-ambush-not-detected-near-altar')
    }
    driver.engageMonsters({
      levelId: 78,
      searchRadius: 48,
      skillId: bossSkillId,
      maxFrames: capBudget(driver, 360, returnReserve),
      stopWhen: hasGidbinnOnGround,
    })
  }

  safeStepFrames(driver, 10, hasGidbinnOnGround, returnReserve)
  if (!tryPickGidbinn()) {
    notes.push('a3q2-gidbinn-not-picked')
    return
  }

  // Checkpoint after picking up `g33` so `S2C 0x28` records `w19 & 0x0220`.
  safeCheckpointQuestLog(driver, state)
  if (params.claimReward === false) return

  // Heal up & clear any surviving ambush fetishes around the player before opening a Town Portal.
  maintainCombatVitals(driver, 78, driver.maxFrames - 750)
  const postPickSkill = pickManaSafeSkill(driver, bossSkillId)
  driver.engageMonsters({
    levelId: 78,
    searchRadius: 16,
    skillId: postPickSkill.skillId,
    castIntervalFrames: postPickSkill.castIntervalFrames,
    maxFrames: capBudget(driver, 180, 750),
    stopWhen: () => shouldBreakCombatToHeal(driver),
  })
  maintainCombatVitals(driver, 78, driver.maxFrames - 750)

  // Return to L75 Kurast Docks via TP.
  if (
    !returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 750,
    })
  ) {
    notes.push('a3q2-failed-return-to-l75')
    return
  }

  // Step 2: Deliver Gidbinn (`g33`) to Ormus (`255`) via scrolls `0x24B` then `0x251` -> rare ring
  // (`rin`) + `w19 & 0x0140`.
  walkToKurastDocksLandmark(driver, L75_LANDMARKS.ORMUS, {
    maxFrames: capBudget(driver, 380, 420),
    reserveFrames: 420,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.ORMUS &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const ormusOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ORMUS, {
    scrollIds: [
      ACT3_QUEST_SCROLL_IDS.A3Q2_ORMUS_GIDBINN,
      ACT3_QUEST_SCROLL_IDS.A3Q2_ORMUS_RING,
    ],
    maxFrames: capBudget(driver, 240, 320),
  })
  if (!ormusOk) {
    notes.push('a3q2-ormus-talk-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)

  // Step 3: Talk to Asheara (`252`) via scroll `0x24D` -> free Iron Wolf merc + `w19 & 0x0080`
  // AND because Ormus bit 8 (`0x0100`) is already set, `ACT3Q2_OnNpcSpeechComplete_6FD09600_113c`
  // simultaneously completes `w19 & 0x2001` (so final `S2C 0x28` carries `w19 & 0x2181`!).
  walkToKurastDocksLandmark(driver, L75_LANDMARKS.ASHEARA, {
    maxFrames: capBudget(driver, 420, 120),
    reserveFrames: 120,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.ASHEARA &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const ashearaOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ASHEARA, {
    scrollIds: [ACT3_QUEST_SCROLL_IDS.A3Q2_ASHEARA_MERC],
    maxFrames: capBudget(driver, 240, 20),
  })
  if (!ashearaOk) {
    notes.push('a3q2-asheara-talk-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Locate Khalim's Brain Chest (`Obj 406`, `OperateFn=59` -> `0x6FD0A390`) inside `L91` Flayer
 * Dungeon Level 3 (`DungRm1B..6B.ds1`, `LvlPrest 704`) by navigating across the compact treasure
 * room until `Obj 406` is loaded and A*-reachable.
 */
function locateKhalimBrainChestInL91(
  driver: BotDriver,
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): ObservedObject | null {
  if (driver.currentAreaId !== 91) return null
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, driver.frame + opts.maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 91)

  const findChest = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 91 && o.classId === ACT3_QUEST_OBJECT_IDS.KHALIM_BRAIN_CHEST,
    )

  const isChestReachable = (): boolean => {
    const obj = findChest()
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 4, maxNodes: 8000 },
    ).reachedGoal
  }

  if (isChestReachable()) return findChest() ?? null

  // Run a single persistent frontier flood-fill across `L91` biased toward the NW corner
  // (`minX, minY`) — because `visited` persists across the entire search, it systematically
  // expands every reachable corridor without backtracking until `Obj 406` is loaded and reachable.
  // Sweep the 5x5 treasure map clockwise around its perimeter (NE -> NW -> SE -> SW -> Center)
  // so U-shaped dungeon walls (like `DungRm3B.ds1`, where SW -> NE -> NW reaches the chest
  // alcove) are traversed smoothly without getting trapped in a local minimum.
  let minX = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER
  for (let i = 0; i < rooms2.length; i++) {
    const rm = rooms2[i]!
    if (rm.subX < minX) minX = rm.subX
    if (rm.subX + rm.subW > maxX) maxX = rm.subX + rm.subW
    if (rm.subY < minY) minY = rm.subY
    if (rm.subY + rm.subH > maxY) maxY = rm.subY + rm.subH
  }
  const perimeterTargets: readonly ObservedPoint[] =
    rooms2.length > 0
      ? [
          { x: maxX - 18, y: minY + 18 }, // NE
          { x: minX + 18, y: minY + 18 }, // NW
          { x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 }, // Center
          { x: maxX - 18, y: maxY - 18 }, // SE
          { x: minX + 18, y: maxY - 18 }, // SW
        ]
      : [driver.observePlayer()]

  for (let i = 0; i < perimeterTargets.length && !isChestReachable() && driver.frame < endFrame; i++) {
    const pt = perimeterTargets[i]!
    navigateSameLevelFrontier(driver, 91, pt, {
      stopWhen: () => {
        if (isChestReachable()) return true
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 24
      },
      maxFrames: Math.min(1300, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId,
      bucketSize: 16,
      isUnexploredRoom: (rm) => rm.presets.length === 0,
    })
  }

  return findChest() ?? null
}

/**
 * Goal: `quest-a3q3-khalims-will` (supports `params.stage === 'eye'` for `A3G1` and
 * `params.stage === 'brain'` for `A3G2`; future K8a-10 stages extend cleanly here):
 * - `stage === 'eye'` (default in `A3G1`): `L75 -> L76 -> L85` Spider Cavern -> clear guards ->
 *   operate `Obj 407` Khalim's Eye Chest -> pick up `qey` from ground in `L85` -> `C2S 0x40`.
 * - `stage === 'brain'` (`A3G2`): `L75 -> L78 -> L88 -> L89 -> L91` Flayer Dungeon L3 -> clear
 *   Witch Doctor Endugu & guards -> operate `Obj 406` Khalim's Brain Chest -> pick up `qbr` from
 *   ground in `L91` -> `C2S 0x40`.
 */
function runQuestA3Q3KhalimsWill(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const stage = params.stage ?? 'eye'
  const reserve = params.returnToTown === true ? 360 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const bossSkillId =
    skillPlan.offensiveSkills.includes(64)
      ? 64
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId

  if (stage === 'brain') {
    if (
      !navigateAct3ToLevel(driver, 91, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: reserve,
        stepMaxFrames: 1800,
      })
    ) {
      notes.push('a3q3-failed-enter-l91')
      return
    }

    const chest = locateKhalimBrainChestInL91(driver, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserve,
      maxFrames: 2100,
    })
    if (chest === null) {
      notes.push('a3q3-brain-chest-not-found')
      return
    }

    // `locateKhalimBrainChestInL91` already verified an A* path exists to `Obj 406`; walk
    // directly along that A* path while proactively clearing Witch Doctor Endugu (`SU#22`,
    // `classId=281`) and Fetish guards from ranged distance (`<= 13` tiles) before entering
    // Endugu's close-range Inferno.
    const approachEnd = Math.min(driver.maxFrames - reserve, driver.frame + 1300)
    while (driver.frame < approachEnd) {
      const pCur = driver.observePlayer()
      if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) break
      maintainCombatVitals(driver, 91, approachEnd)
      const losGrid = readLoadedCollisionGrid(driver.adapter)
      const closeThreat = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 91 &&
          m.isHostile &&
          !m.isDead &&
          distSq(pCur.x, pCur.y, m.x, m.y) <= 14 * 14 &&
          (distSq(pCur.x, pCur.y, m.x, m.y) <= 6 * 6 ||
            hasClearLine(losGrid, pCur.x, pCur.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
      )
      if (closeThreat) {
        const fightSkill = pickManaSafeSkill(driver, bossSkillId)
        driver.engageMonsters({
          levelId: 91,
          searchRadius: 16,
          skillId: fightSkill.skillId,
          castIntervalFrames: fightSkill.castIntervalFrames,
          maxFrames: Math.min(45, Math.max(0, approachEnd - driver.frame)),
          stopWhen: () => shouldBreakCombatToHeal(driver),
        })
        maintainCombatVitals(driver, 91, approachEnd)
        continue
      }
      if (chebyshevDist(pCur.x, pCur.y, chest.x, chest.y) <= 7) break
      const walkSkill = pickManaSafeSkill(driver, bossSkillId)
      driver.walkTo(chest.x, chest.y, {
        arrivalRadius: 5,
        maxFrames: Math.min(180, Math.max(0, approachEnd - driver.frame)),
        engageBlockingMonsters: true,
        primarySkillId: walkSkill.skillId,
        stopWhen: () => {
          if (shouldBreakCombatToHeal(driver)) return true
          const pw = driver.observePlayer()
          const wg = readLoadedCollisionGrid(driver.adapter)
          return readActiveUnits(driver.adapter).monsters.some(
            (m) =>
              m.levelId === 91 &&
              m.isHostile &&
              !m.isDead &&
              distSq(pw.x, pw.y, m.x, m.y) <= 12 * 12 &&
              hasClearLine(wg, pw.x, pw.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
          )
        },
      })
    }
    maintainCombatVitals(driver, 91, driver.maxFrames - reserve)
    const brainSkill = pickManaSafeSkill(driver, bossSkillId)
    driver.engageMonsters({
      levelId: 91,
      searchRadius: 22,
      skillId: brainSkill.skillId,
      castIntervalFrames: brainSkill.castIntervalFrames,
      maxFrames: capBudget(driver, 360, reserve),
      stopWhen: () => shouldBreakCombatToHeal(driver),
    })
    maintainCombatVitals(driver, 91, driver.maxFrames - reserve)

    // Operate `Obj 406` Khalim's Brain Chest (`OperateFn=59` -> `0x6FD0A390`) by classId
    // (because `room(10000,11700)` may have unloaded and re-spawned `Obj 406` with a fresh
    // `unitId` while traversing the corridor!) and pick up `qbr`.
    driver.operateObject(
      { classId: ACT3_QUEST_OBJECT_IDS.KHALIM_BRAIN_CHEST },
      {
        maxFrames: capBudget(driver, 240, reserve),
        waitForMode: 2,
      },
    )
    safeStepFrames(
      driver,
      18,
      () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'qbr'),
      reserve,
    )
    const picked = driver.pickupGroundItem('qbr', {
      maxFrames: capBudget(driver, 220, reserve),
    })
    if (
      picked === null &&
      !readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'qbr')
    ) {
      notes.push('a3q3-brain-pickup-failed')
    }
    safeCheckpointQuestLog(driver, state)

    if (params.returnToTown === true && driver.currentAreaId !== 75) {
      returnToKurastDocks(driver, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
      })
    }
    return
  }

  if (stage === 'heart-and-orb') {
    const orbReserve = 420
    // Phase 1 (`a3q3-heart`): WP `L75 -> L80 -> L92` Sewers L1 -> operate `Obj 367` lever ->
    // open & enter `Obj 366` stairs -> `L93` Sewers L2 -> operate `Obj 405` Khalim's Heart Chest
    // (`OperateFn=57 -> 0x6FD0A5F0`) -> pick up `qhr`.
    if (
      !navigateAct3ToLevel(driver, 93, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 1800,
        stepMaxFrames: 1800,
      })
    ) {
      notes.push('a3q3-failed-enter-l93')
      return
    }

    // Locate `Obj 405` Khalim's Heart Chest inside compact `L93` Sewers L2 (`18x22`).
    const findHeartChest = (): ObservedObject | undefined =>
      readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === 93 && o.classId === ACT3_QUEST_OBJECT_IDS.KHALIM_HEART_CHEST,
      )
    const r93 = readGeneratedLevelRooms(driver.adapter, 93)
    const heartPreset = r93
      .flatMap((r) => r.presets)
      .find((p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === ACT3_QUEST_OBJECT_IDS.KHALIM_HEART_CHEST)
    let heartTarget: ObservedPoint = heartPreset ?? driver.observePlayer()
    if (heartPreset === undefined && r93.length > 0) {
      let sx = 0
      let sy = 0
      for (let i = 0; i < r93.length; i++) {
        sx += r93[i]!.subX + (r93[i]!.subW >> 1)
        sy += r93[i]!.subY + (r93[i]!.subH >> 1)
      }
      heartTarget = { x: Math.round(sx / r93.length), y: Math.round(sy / r93.length) }
    }

    if (findHeartChest() === undefined && budgetLeft(driver, 1800) > 40) {
      navigateSameLevelFrontier(driver, 93, heartTarget, {
        stopWhen: () => findHeartChest() !== undefined,
        maxFrames: capBudget(driver, 600, 1800),
        engageBlockingMonsters: true,
        primarySkillId: bossSkillId,
        bucketSize: 12,
      })
    }

    const heartChest = findHeartChest()
    if (heartChest === null || heartChest === undefined) {
      notes.push('a3q3-heart-chest-not-found')
      return
    }

    maintainCombatVitals(driver, 93, driver.maxFrames - 1800)
    // Engage `L93` treasure-room guards from safe ranged distance (`arrivalRadius: 14`) with
    // elemental rotation (`64`/`47`/`53`) and melee-surround kiting so a Mana-Burn unique pack
    // guarding `Obj 405` cannot burst down the Sorceress before she opens the chest.
    const l93ClearEnd = Math.min(driver.maxFrames - 1800, driver.frame + 750)
    driver.walkTo(heartChest.x, heartChest.y, {
      arrivalRadius: 14,
      maxFrames: Math.min(180, Math.max(0, l93ClearEnd - driver.frame)),
      engageBlockingMonsters: true,
      primarySkillId: 47,
    })
    const l93Skills: readonly number[] = [64, 47, 53]
    for (let wave = 0; wave < 10 && driver.frame < l93ClearEnd; wave++) {
      const iterStart = driver.frame
      maintainCombatVitals(driver, 93, l93ClearEnd)
      const p93 = driver.observePlayer()
      if (p93.hp <= 0 || p93.animMode === 0 || p93.animMode === 17) break
      const nearHostiles = readActiveUnits(driver.adapter).monsters.filter(
        (m) => m.levelId === 93 && m.isHostile && !m.isDead && distSq(heartChest.x, heartChest.y, m.x, m.y) <= 24 * 24,
      )
      if (nearHostiles.length === 0) break
      const closeThreat = nearHostiles.find((m) => distSq(p93.x, p93.y, m.x, m.y) <= 6 * 6)
      if (closeThreat !== undefined) {
        const dx = p93.x - closeThreat.x
        const dy = p93.y - closeThreat.y
        const len = Math.max(1, Math.hypot(dx, dy))
        driver.walkTo(Math.round(p93.x + (dx / len) * 10), Math.round(p93.y + (dy / len) * 10), {
          arrivalRadius: 3,
          maxFrames: Math.min(26, Math.max(0, l93ClearEnd - driver.frame)),
          engageBlockingMonsters: false,
        })
        maintainCombatVitals(driver, 93, l93ClearEnd)
      }
      const skChoice = pickManaSafeSkill(driver, l93Skills[wave % l93Skills.length]!)
      driver.engageMonsters({
        levelId: 93,
        searchRadius: 24,
        skillId: skChoice.skillId,
        castIntervalFrames: skChoice.skillId === 47 ? 10 : skChoice.castIntervalFrames,
        maxFrames: Math.min(70, Math.max(0, l93ClearEnd - driver.frame)),
        stopWhen: () => shouldBreakCombatToHeal(driver),
      })
      maintainCombatVitals(driver, 93, l93ClearEnd)
      if (driver.frame === iterStart) {
        safeStepFrames(driver, 4, undefined, 1800)
      }
    }
    driver.walkTo(heartChest.x, heartChest.y, {
      arrivalRadius: 5,
      maxFrames: capBudget(driver, 180, 1800),
      engageBlockingMonsters: true,
      primarySkillId: 47,
    })
    maintainCombatVitals(driver, 93, driver.maxFrames - 1800)

    driver.operateObject(
      { classId: ACT3_QUEST_OBJECT_IDS.KHALIM_HEART_CHEST },
      {
        maxFrames: capBudget(driver, 220, 1800),
        waitForMode: 2,
      },
    )
    safeStepFrames(
      driver,
      18,
      () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'qhr'),
      1800,
    )
    const pickedHeart = driver.pickupGroundItem('qhr', {
      maxFrames: capBudget(driver, 220, 1800),
    })
    if (
      pickedHeart === null &&
      !readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'qhr')
    ) {
      notes.push('a3q3-heart-pickup-failed')
      return
    }
    safeCheckpointQuestLog(driver, state)

    // Phase 2 (`a3q3-flail-and-transmute`): Return to `L75` via TP -> WP `L83` Travincal ->
    // defeat High Council -> pick up `qf1` Khalim's Flail -> Cube transmute
    // `qey + qbr + qhr + qf1 -> qf2` (`transmuteInCube`).
    if (
      !returnToKurastDocks(driver, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: 1400,
      })
    ) {
      notes.push('a3q3-failed-return-l75-after-heart')
      return
    }

    // Top off HP and Mana at Ormus (`255`) in `L75` Kurast Docks (right next to the TP pad and
    // en route to the `L75` Waypoint) so Travincal High Council begins at 100% vitals!
    walkToKurastDocksLandmark(driver, L75_LANDMARKS.ORMUS, {
      maxFrames: capBudget(driver, 220, 1400),
      reserveFrames: 1400,
      stopWhen: () => {
        const p = driver.observePlayer()
        return readActiveUnits(driver.adapter).npcs.some(
          (n) =>
            n.levelId === 75 &&
            n.classId === ACT3_NPC_AND_BOSS_IDS.ORMUS &&
            chebyshevDist(p.x, p.y, n.x, n.y) <= 16,
        )
      },
    })
    driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ORMUS, {
      maxFrames: capBudget(driver, 160, 1400),
    })

    if (
      !navigateAct3ToLevel(driver, 83, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: orbReserve,
        stepMaxFrames: 800,
      })
    ) {
      notes.push('a3q3-failed-enter-l83')
      return
    }

    const councilOk = clearTravincalHighCouncil(driver, {
      bossSkillId,
      reserveFrames: orbReserve,
      maxFrames: 3800,
    })
    if (!councilOk) {
      notes.push('a3q3-council-clear-incomplete')
    }

    safeStepFrames(
      driver,
      18,
      () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'qf1'),
      orbReserve,
    )
    const groundFlail = readActiveUnits(driver.adapter).groundItems.find(
      (it) => it.levelId === 83 && it.code === 'qf1',
    )
    if (groundFlail !== undefined) {
      driver.walkTo(groundFlail.x, groundFlail.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, 240, orbReserve),
        engageBlockingMonsters: true,
        primarySkillId: 47,
      })
    }
    const pickedFlail = driver.pickupGroundItem('qf1', {
      maxFrames: capBudget(driver, 300, orbReserve),
    })
    if (
      pickedFlail === null &&
      !readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'qf1')
    ) {
      notes.push('a3q3-flail-pickup-failed')
      return
    }

    // Clear any immediate stragglers near the Compelling Orb so Cube transmute + equip aren't interrupted.
    maintainCombatVitals(driver, 83, driver.maxFrames - orbReserve)
    const preCubeSkill = pickManaSafeSkill(driver, bossSkillId)
    driver.engageMonsters({
      levelId: 83,
      searchRadius: 20,
      skillId: preCubeSkill.skillId,
      castIntervalFrames: preCubeSkill.castIntervalFrames,
      maxFrames: capBudget(driver, 260, orbReserve),
      stopWhen: () => shouldBreakCombatToHeal(driver),
    })
    maintainCombatVitals(driver, 83, driver.maxFrames - orbReserve)

    const cubeRes = transmuteInCube(driver, ['qey', 'qbr', 'qhr', 'qf1'], {
      expectedOutputCodes: ['qf2'],
      extractOutputsToInventory: true,
      waitFramesAfterTransmute: 8,
      maxFrames: capBudget(driver, 220, 220),
    })
    if (!cubeRes.ok) {
      notes.push('a3q3-cube-transmute-failed')
      return
    }
    safeCheckpointQuestLog(driver, state)

    // Phase 3 (`a3q3-smash-orb`): Walk adjacent to `Obj 404` Compelling Orb, equip `qf2` into
    // `bodyLoc=4`, emit 2x `C2S 0x13` (`0x6FD0A140` -> `w18 & 0x2001` + `S2C 0x89 0x0A` +
    // opens `Obj 386` Durance stairs), and restore original weapon (`sst`).
    const orbObj = readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 83 && o.classId === ACT3_QUEST_OBJECT_IDS.COMPELLING_ORB,
    )
    if (orbObj !== undefined) {
      driver.walkTo(orbObj.x, orbObj.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, 180, 120),
        engageBlockingMonsters: true,
        primarySkillId: bossSkillId,
      })
    }

    const orbRes = equipQuestWeaponAndOperateObject(
      driver,
      'qf2',
      ACT3_QUEST_OBJECT_IDS.COMPELLING_ORB,
      2,
      {
        waitFramesBetweenClicks: 14,
        restoreOriginalWeapon: true,
        maxFrames: capBudget(driver, 260, 20),
      },
    )
    if (!orbRes.ok) {
      notes.push('a3q3-smash-orb-failed')
    }
    safeStepFrames(
      driver,
      54,
      () => {
        const w18 = readPlayerQuestWord(driver.adapter, 18)
        const duranceStairs = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 83 && o.classId === ACT3_QUEST_OBJECT_IDS.DURANCE_STAIRS,
        )
        return (w18 & 0x2001) === 0x2001 && duranceStairs !== undefined && duranceStairs.animMode === 2
      },
    )
    safeCheckpointQuestLog(driver, state)
    return
  }

  if (stage !== 'eye') {
    notes.push(`a3q3-unsupported-stage:${stage}`)
    return
  }

  if (
    !navigateAct3ToLevel(driver, 85, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 2100,
    })
  ) {
    notes.push('a3q3-failed-enter-l85')
    return
  }

  const chest = locateKhalimEyeChestInL85(driver, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: reserve,
    maxFrames: 1200,
  })
  if (chest === null) {
    notes.push('a3q3-eye-chest-not-found')
    return
  }

  // Clear immediate monsters guarding `Obj 407` Khalim's Eye Chest (including Sszark).
  driver.walkTo(chest.x, chest.y, {
    arrivalRadius: 8,
    maxFrames: capBudget(driver, 220, reserve),
    engageBlockingMonsters: true,
    primarySkillId: bossSkillId,
  })
  driver.engageMonsters({
    levelId: 85,
    searchRadius: 22,
    skillId: bossSkillId,
    maxFrames: capBudget(driver, 340, reserve),
  })

  // Operate `Obj 407` Khalim's Eye Chest (`OperateFn=58` -> `0x6FD0A4C0`) and pick up `qey`.
  driver.operateObject(
    { unitId: chest.unitId },
    {
      maxFrames: capBudget(driver, 240, reserve),
      waitForMode: 2,
    },
  )
  safeStepFrames(
    driver,
    18,
    () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'qey'),
    reserve,
  )
  const picked = driver.pickupGroundItem('qey', {
    maxFrames: capBudget(driver, 220, reserve),
  })
  if (
    picked === null &&
    !readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'qey')
  ) {
    notes.push('a3q3-eye-pickup-failed')
  }
  safeCheckpointQuestLog(driver, state)

  if (params.returnToTown === true && driver.currentAreaId !== 75) {
    returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    })
  }
}

/**
 * Shared Travincal High Council combat routine for `A3Q5` (`quest-a3q5-blackened-temple`) and
 * `A3Q3` (`stage: 'heart-and-orb'`). Walks from `L83` WP to the Travincal temple (`L100` warp
 * room / `Obj 404` Compelling Orb), kills all `345:councilmember1` & `346:councilmember2`
 * councilors and minions until `w21 & 0x2010` triggers (or all councilors in `L83` are dead).
 */
function clearTravincalHighCouncil(
  driver: BotDriver,
  opts: {
    readonly bossSkillId: number | undefined
    readonly reserveFrames: number
    readonly maxFrames: number
  },
): boolean {
  if (driver.currentAreaId !== 83) return false
  const endFrame = Math.min(driver.maxFrames - opts.reserveFrames, driver.frame + opts.maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 83)
  const templeRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === 100))
  const templeAnchor: ObservedPoint =
    templeRoom !== undefined
      ? { x: templeRoom.subX + (templeRoom.subW >> 1), y: templeRoom.subY + (templeRoom.subH >> 1) }
      : { x: 5140, y: 1820 }

  const findAliveCouncil = (): ObservedMonster[] =>
    readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === 83 &&
        m.isHostile &&
        !m.isDead &&
        (m.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_1 ||
          m.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2),
    )

  const isCouncilQuestSatisfied = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 21) & 0x2010) === 0x2010 ||
    (readPlayerQuestWord(driver.adapter, 21) & 0x2001) === 0x2001

  // Walk from Travincal WP directly to the temple courtyard/archway (ignoring moat tentacles) so
  // the Council members have clear missile line-of-sight.
  const templeEntry: ObservedPoint = { x: templeAnchor.x + 6, y: templeAnchor.y + 18 }
  navigateSameLevelFrontier(driver, 83, templeEntry, {
    stopWhen: () => {
      if (isCouncilQuestSatisfied()) return true
      const plr = driver.observePlayer()
      return chebyshevDist(plr.x, plr.y, templeEntry.x, templeEntry.y) <= 10
    },
    maxFrames: Math.min(700, Math.max(0, endFrame - driver.frame)),
    engageBlockingMonsters: true,
    primarySkillId: 47,
    bucketSize: 16,
  })

  const isHydraClass = (classId: number): boolean =>
    classId === 351 || classId === 352 || classId === 353

  const healAtOrmusViaTravWp = (): boolean => {
    if (driver.currentAreaId !== 83 || endFrame - driver.frame < 420) return false
    // Walk toward L83 WP (`Obj 237`) via frontier before jumping to L75.
    const l83Rooms = readGeneratedLevelRooms(driver.adapter, 83)
    const wpPre = l83Rooms.flatMap((r) => r.presets).find((p) => p.unitType === 2 && p.classId === 237)
    const wpPt: ObservedPoint = wpPre ?? { x: 5058, y: 1903 }
    navigateSameLevelFrontier(driver, 83, wpPt, {
      stopWhen: () => {
        const p = driver.observePlayer()
        return readActiveUnits(driver.adapter).objects.some(
          (o) => o.isWaypoint && o.levelId === 83 && chebyshevDist(p.x, p.y, o.x, o.y) <= 10,
        )
      },
      maxFrames: Math.min(280, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      bucketSize: 16,
    })
    const jumpedTown = driver.useWaypoint(75, {
      maxFrames: Math.min(360, Math.max(0, endFrame - driver.frame)),
    })
    if (!jumpedTown || Number(driver.currentAreaId) !== 75) return false
    walkToKurastDocksLandmark(driver, L75_LANDMARKS.ORMUS, {
      maxFrames: Math.min(220, Math.max(0, endFrame - driver.frame)),
      reserveFrames: opts.reserveFrames,
      stopWhen: () => {
        const p = driver.observePlayer()
        return readActiveUnits(driver.adapter).npcs.some(
          (n) =>
            n.levelId === 75 &&
            n.classId === ACT3_NPC_AND_BOSS_IDS.ORMUS &&
            chebyshevDist(p.x, p.y, n.x, n.y) <= 16,
        )
      },
    })
    driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ORMUS, {
      maxFrames: Math.min(140, Math.max(0, endFrame - driver.frame)),
    })
    walkToKurastDocksLandmark(driver, L75_LANDMARKS.WAYPOINT, {
      maxFrames: Math.min(220, Math.max(0, endFrame - driver.frame)),
      reserveFrames: opts.reserveFrames,
      stopWhen: () => {
        const p = driver.observePlayer()
        return readActiveUnits(driver.adapter).objects.some(
          (o) => o.isWaypoint && o.levelId === 75 && chebyshevDist(p.x, p.y, o.x, o.y) <= 16,
        )
      },
    })
    driver.useWaypoint(83, {
      maxFrames: Math.min(360, Math.max(0, endFrame - driver.frame)),
    })
    if (driver.currentAreaId === 83 && driver.frame < endFrame) {
      navigateSameLevelFrontier(driver, 83, templeEntry, {
        stopWhen: () =>
          isCouncilQuestSatisfied() ||
          chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, templeEntry.x, templeEntry.y) <= 12,
        maxFrames: Math.min(500, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: true,
        primarySkillId: 47,
        bucketSize: 16,
      })
    }
    return driver.currentAreaId === 83
  }

  // Systematically hunt every Council member (`345` Ismail/Toorc + `346` Geleb + minions)
  // with strict LOS verification, elemental matchup (`47` vs 345, `53`/`64` vs 346), Hydra
  // avoidance (`351..353`), and WP-Ormus emergency heal fallback.
  let emptyLoops = 0
  let volleyIdx = 0
  let dodgeIdx = 0
  let healTrips = 0
  let loopIters = 0
  let noProgressIters = 0
  const dodgeAnchors: readonly ObservedPoint[] = [
    { x: templeAnchor.x + 24, y: templeAnchor.y + 18 }, // East courtyard
    { x: templeAnchor.x - 22, y: templeAnchor.y + 20 }, // West courtyard
    { x: templeAnchor.x + 6, y: templeAnchor.y + 32 }, // South plaza
    { x: templeAnchor.x + 2, y: templeAnchor.y - 6 }, // North inner temple
  ]
  while (driver.frame < endFrame && !isCouncilQuestSatisfied() && loopIters < 600) {
    loopIters++
    const iterStartFrame = driver.frame
    maintainCombatVitals(driver, 83, endFrame)
    const plr = driver.observePlayer()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) break

    // Emergency WP heal at Ormus (at most 2 trips) if low HP/mana with no potions remaining.
    const invNow = readPlayerInventoryItems(driver.adapter)
    const hasAnyHealPot = invNow.some(
      (it) => (it.isBelt || it.isInventory) && HEAL_POTION_CODES.has(it.code),
    )
    if (
      healTrips < 2 &&
      ((plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 48 && !hasAnyHealPot) || plr.mana < 28) &&
      endFrame - driver.frame > 650
    ) {
      healTrips++
      healAtOrmusViaTravWp()
      if (driver.frame === iterStartFrame) safeStepFrames(driver, 2, undefined, opts.reserveFrames)
      continue
    }

    const unitsNow = readActiveUnits(driver.adapter)
    const allHostiles = unitsNow.monsters.filter((m) => m.levelId === 83 && m.isHostile && !m.isDead)
    const nearHydras = unitsNow.monsters.filter(
      (m) =>
        m.levelId === 83 &&
        !m.isDead &&
        isHydraClass(m.classId) &&
        distSq(plr.x, plr.y, m.x, m.y) <= 13 * 13,
    )
    const alive = allHostiles.filter(
      (m) =>
        m.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_1 ||
        m.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2,
    )

    // Dodge heavy Hydra clusters (`>= 9` nearby heads, or `>= 6` when below 75% HP) so stationary
    // Hydras never burn down the Sorceress while Council members follow into open ground.
    if (
      nearHydras.length >= 9 ||
      (nearHydras.length >= 6 && plr.hp * 100 < plr.maxHp * 75)
    ) {
      const dodgePt = dodgeAnchors[dodgeIdx++ % dodgeAnchors.length]!
      driver.walkTo(dodgePt.x, dodgePt.y, {
        arrivalRadius: 4,
        maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
      })
      maintainCombatVitals(driver, 83, endFrame)
      if (driver.frame === iterStartFrame) safeStepFrames(driver, 4, undefined, opts.reserveFrames)
      continue
    }

    const veryCloseHostile = allHostiles.find(
      (m) => !isHydraClass(m.classId) && distSq(plr.x, plr.y, m.x, m.y) <= 5 * 5,
    )
    if (veryCloseHostile !== undefined && plr.hp * 100 < plr.maxHp * 75) {
      const dx = plr.x - veryCloseHostile.x
      const dy = plr.y - veryCloseHostile.y
      const len = Math.max(1, Math.hypot(dx, dy))
      driver.walkTo(Math.round(plr.x + (dx / len) * 10), Math.round(plr.y + (dy / len) * 10), {
        arrivalRadius: 3,
        maxFrames: Math.min(24, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
      })
      maintainCombatVitals(driver, 83, endFrame)
    }

    if (alive.length > 0) {
      emptyLoops = 0
      const pCur = driver.observePlayer()
      const losGrid = readLoadedCollisionGrid(driver.adapter)
      const inLos = alive.filter(
        (m) =>
          distSq(pCur.x, pCur.y, m.x, m.y) <= 18 * 18 &&
          hasClearLine(losGrid, pCur.x, pCur.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
      )
      const pool = inLos.length > 0 ? inLos : alive
      pool.sort(
        (a, b) =>
          distSq(pCur.x, pCur.y, a.x, a.y) - distSq(pCur.x, pCur.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )
      const targetMon = pool[0]!
      if (inLos.length === 0) {
        // Move closer until we have a genuine unobstructed line-of-sight to a Council member.
        driver.walkTo(targetMon.x, targetMon.y, {
          arrivalRadius: 7,
          maxFrames: Math.min(80, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          stopWhen: () => {
            if (isCouncilQuestSatisfied()) return true
            const pw = driver.observePlayer()
            const wg = readLoadedCollisionGrid(driver.adapter)
            return findAliveCouncil().some(
              (m) =>
                distSq(pw.x, pw.y, m.x, m.y) <= 14 * 14 &&
                hasClearLine(wg, pw.x, pw.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
            )
          },
        })
        if (driver.frame === iterStartFrame) safeStepFrames(driver, 4, undefined, opts.reserveFrames)
        continue
      }

      const preferSkill =
        targetMon.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2
          ? volleyIdx % 2 === 0
            ? 64
            : 53
          : 47
      volleyIdx++
      const safeChoice = pickManaSafeSkill(driver, preferSkill)
      const cadence = safeChoice.skillId === 47 ? 10 : safeChoice.skillId === 53 ? 12 : safeChoice.castIntervalFrames
      driver.engageMonsters({
        levelId: 83,
        searchRadius: 20,
        targetClassIds: [
          ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_1,
          ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2,
        ],
        priorityClassIds: [targetMon.classId],
        skillId: safeChoice.skillId,
        castIntervalFrames: cadence,
        maxFrames: Math.min(68, Math.max(0, endFrame - driver.frame)),
        stopWhen: () => {
          if (isCouncilQuestSatisfied() || shouldBreakCombatToHeal(driver)) return true
          const pNow = driver.observePlayer()
          const uNow = readActiveUnits(driver.adapter)
          const hCount = uNow.monsters.filter(
            (m) => m.levelId === 83 && !m.isDead && isHydraClass(m.classId) && distSq(pNow.x, pNow.y, m.x, m.y) <= 12 * 12,
          ).length
          if (hCount >= 9 || (hCount >= 6 && pNow.hp * 100 < pNow.maxHp * 75)) return true
          return false
        },
      })
    } else {
      emptyLoops++
      if (emptyLoops > 5) break
      const pt = dodgeAnchors[(emptyLoops - 1) % dodgeAnchors.length]!
      driver.walkTo(pt.x, pt.y, {
        arrivalRadius: 6,
        maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: true,
        primarySkillId: 47,
        stopWhen: () => isCouncilQuestSatisfied() || findAliveCouncil().length > 0,
      })
    }
    if (driver.frame === iterStartFrame) {
      noProgressIters++
      safeStepFrames(driver, 4, undefined, opts.reserveFrames)
      if (noProgressIters >= 8) break
    } else {
      noProgressIters = 0
    }
  }

  return isCouncilQuestSatisfied()
}

/**
 * Goal: `quest-a3q4-lam-esens-tome` (Word 17, full 2/2 quest chain):
 * 1. `a3q4-acquire-tome`: WP `L75 -> L80` Kurast Bazaar -> enter `L94` Ruined Temple -> defeat
 *    Battlemaid Sarina & guards -> operate `Obj 193` Lam Esen's Tome Stand (`0x6FD094C0`) ->
 *    pick up `bbb` Lam Esen's Tome -> `C2S 0x40`.
 * 2. `a3q4-alkor-reward`: Return to `L75` Kurast Docks -> walk to Alkor (`254` / `0xFE`) ->
 *    scroll `0x234` (`0x6FD08FE0`) -> consumes `bbb`, grants `+5` stat points & `w17 & 0x2001` ->
 *    `C2S 0x40`.
 */
function runQuestA3Q4LamEsensTome(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 900 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const bossSkillId =
    skillPlan.offensiveSkills.includes(47)
      ? 47
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId

  if (
    !navigateAct3ToLevel(driver, 94, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 1200,
    })
  ) {
    notes.push('a3q4-failed-enter-l94')
    return
  }

  const r94 = readGeneratedLevelRooms(driver.adapter, 94)
  const standPreset = r94
    .flatMap((r) => r.presets)
    .find(
      (p) =>
        p.unitType === C2S_UNIT_TYPE_OBJECT &&
        p.classId === ACT3_QUEST_OBJECT_IDS.LAM_ESEN_TOME_STAND,
    )
  const findStand = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 94 && o.classId === ACT3_QUEST_OBJECT_IDS.LAM_ESEN_TOME_STAND,
    )
  const isStandReachable = (): boolean => {
    const obj = findStand()
    if (obj === undefined) return false
    const plr = driver.observePlayer()
    return findPath(
      readLoadedCollisionGrid(driver.adapter),
      { x: plr.x, y: plr.y },
      { x: obj.x, y: obj.y },
      { arrivalRadius: 4, maxNodes: 8000 },
    ).reachedGoal
  }

  const target: ObservedPoint = standPreset ?? driver.observePlayer()
  if (!isStandReachable() && budgetLeft(driver, returnReserve) > 30) {
    navigateSameLevelFrontier(driver, 94, target, {
      stopWhen: isStandReachable,
      maxFrames: capBudget(driver, 1100, returnReserve),
      engageBlockingMonsters: true,
      primarySkillId: bossSkillId,
      bucketSize: 12,
    })
  }

  const stand = findStand()
  if (stand === undefined) {
    notes.push('a3q4-tome-stand-not-found')
    return
  }

  // Clear Battlemaid Sarina (SU#24, `47:corruptrogue5`) and temple guards around `Obj 193` from
  // safe ranged distance (`arrivalRadius: 15`) with `[64, 47, 53]` rotation and melee kiting so
  // Frozen Orb chills Extra-Fast Sarina's pack while Fire Ball / Chain Lightning clear them safely.
  const l94End = Math.min(driver.maxFrames - returnReserve, driver.frame + 760)
  maintainCombatVitals(driver, 94, l94End)
  driver.walkTo(stand.x, stand.y, {
    arrivalRadius: 15,
    maxFrames: Math.min(200, Math.max(0, l94End - driver.frame)),
    engageBlockingMonsters: true,
    primarySkillId: 64,
  })
  const l94Skills: readonly number[] = [64, 47, 53]
  for (let wave = 0; wave < 10 && driver.frame < l94End; wave++) {
    const iterStart = driver.frame
    maintainCombatVitals(driver, 94, l94End)
    const p94 = driver.observePlayer()
    if (p94.hp <= 0 || p94.animMode === 0 || p94.animMode === 17) break
    const nearHostiles = readActiveUnits(driver.adapter).monsters.filter(
      (m) => m.levelId === 94 && m.isHostile && !m.isDead && distSq(stand.x, stand.y, m.x, m.y) <= 24 * 24,
    )
    if (nearHostiles.length === 0) break
    const closeThreat = nearHostiles.find((m) => distSq(p94.x, p94.y, m.x, m.y) <= 5 * 5)
    if (closeThreat !== undefined) {
      const dx = p94.x - closeThreat.x
      const dy = p94.y - closeThreat.y
      const len = Math.max(1, Math.hypot(dx, dy))
      driver.walkTo(Math.round(p94.x + (dx / len) * 9), Math.round(p94.y + (dy / len) * 9), {
        arrivalRadius: 3,
        maxFrames: Math.min(24, Math.max(0, l94End - driver.frame)),
        engageBlockingMonsters: false,
      })
      maintainCombatVitals(driver, 94, l94End)
    }
    const skChoice = pickManaSafeSkill(driver, l94Skills[wave % l94Skills.length]!)
    driver.engageMonsters({
      levelId: 94,
      searchRadius: 24,
      skillId: skChoice.skillId,
      castIntervalFrames: skChoice.skillId === 47 ? 10 : skChoice.castIntervalFrames,
      maxFrames: Math.min(68, Math.max(0, l94End - driver.frame)),
      stopWhen: () => shouldBreakCombatToHeal(driver),
    })
    maintainCombatVitals(driver, 94, l94End)
    if (driver.frame === iterStart) {
      safeStepFrames(driver, 4, undefined, returnReserve)
    }
  }
  driver.walkTo(stand.x, stand.y, {
    arrivalRadius: 4,
    maxFrames: capBudget(driver, 180, returnReserve),
    engageBlockingMonsters: true,
    primarySkillId: 47,
  })
  maintainCombatVitals(driver, 94, driver.maxFrames - returnReserve)

  // Operate `Obj 193` Lam Esen's Tome Stand (`OperateFn=28 -> 0x6FD094C0`) and pick up `bbb`.
  driver.operateObject(
    { classId: ACT3_QUEST_OBJECT_IDS.LAM_ESEN_TOME_STAND },
    {
      maxFrames: capBudget(driver, 200, returnReserve),
      waitForMode: 2,
    },
  )
  safeStepFrames(
    driver,
    18,
    () => readActiveUnits(driver.adapter).groundItems.some((it) => it.code === 'bbb'),
    returnReserve,
  )
  const pickedTome = driver.pickupGroundItem('bbb', {
    maxFrames: capBudget(driver, 220, returnReserve),
  })
  if (
    pickedTome === null &&
    !readPlayerInventoryItems(driver.adapter).some((it) => it.isInventory && it.code === 'bbb')
  ) {
    notes.push('a3q4-tome-pickup-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)

  if (params.claimReward === false) return

  if (
    !returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 500,
    })
  ) {
    notes.push('a3q4-failed-return-l75')
    return
  }

  walkToKurastDocksLandmark(driver, L75_LANDMARKS.ALKOR, {
    maxFrames: capBudget(driver, 380, 120),
    reserveFrames: 120,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.ALKOR &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const alkorOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.ALKOR, {
    scrollIds: [ACT3_QUEST_SCROLL_IDS.A3Q4_ALKOR_TOME],
    maxFrames: capBudget(driver, 240, 20),
  })
  if (!alkorOk) {
    notes.push('a3q4-alkor-talk-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Goal: `quest-a3q5-blackened-temple` (Word 21, full 2/2 quest chain):
 * 1. `a3q5-kill-council`: WP `L75 -> L83` Travincal -> kill all Travincal High Council members
 *    (`345:councilmember1` Ismail Vilehand & Toorc Icefist, `346:councilmember2` Geleb
 *    Flamefinger, plus minions) -> `w21 & 0x2010` -> `C2S 0x40` checkpoint BEFORE Cain talk.
 * 2. `a3q5-cain-complete`: Return to `L75` Kurast Docks -> Deckard Cain (`245` / `0xF5`) scroll
 *    `0x272` (`0x6FD089A0`) -> clears bit 4, sets bit 0 (`w21 & 0x2001`) -> `C2S 0x40`.
 */
function runQuestA3Q5BlackenedTemple(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const returnReserve = params.claimReward !== false ? 850 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const bossSkillId =
    skillPlan.offensiveSkills.includes(64)
      ? 64
      : skillPlan.offensiveSkills.includes(53)
        ? 53
        : skillPlan.primarySkillId

  if (
    !navigateAct3ToLevel(driver, 83, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: returnReserve,
      stepMaxFrames: 800,
    })
  ) {
    notes.push('a3q5-failed-enter-l83')
    return
  }

  const councilDone = clearTravincalHighCouncil(driver, {
    bossSkillId,
    reserveFrames: returnReserve,
    maxFrames: Math.max(0, budgetLeft(driver, returnReserve)),
  })
  if (!councilDone) {
    notes.push('a3q5-council-not-cleared')
    return
  }

  // Emit `C2S 0x40` BEFORE returning to Cain so `S2C 0x28` records `w21 & 0x2010` (`a3q5-kill-council`).
  safeCheckpointQuestLog(driver, state)
  if (params.claimReward === false) return

  if (
    !returnToKurastDocks(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 420,
    })
  ) {
    notes.push('a3q5-failed-return-l75')
    return
  }

  walkToKurastDocksLandmark(driver, L75_LANDMARKS.CAIN, {
    maxFrames: capBudget(driver, 300, 120),
    reserveFrames: 120,
    stopWhen: () => {
      const plr = driver.observePlayer()
      return readActiveUnits(driver.adapter).npcs.some(
        (n) =>
          n.levelId === 75 &&
          n.classId === ACT3_NPC_AND_BOSS_IDS.CAIN_TOWN &&
          chebyshevDist(plr.x, plr.y, n.x, n.y) <= 18,
      )
    },
  })
  const cainOk = driver.talkToNpc(ACT3_NPC_AND_BOSS_IDS.CAIN_TOWN, {
    scrollIds: [ACT3_QUEST_SCROLL_IDS.A3Q5_CAIN_COMPLETE],
    maxFrames: capBudget(driver, 240, 20),
  })
  if (!cainOk) {
    notes.push('a3q5-cain-talk-failed')
    return
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Goal: `quest-a3q6-mephisto-and-act4` (`Woo!` Word 22 & Word 23, full 2/2 quest chain):
 * 1. `a3q6-kill-mephisto`: WP `L75 -> L101` Durance L2 -> descend to `L102` Durance L3 -> engage
 *    Bremm Sparkfist's Council (`347:councilmember3`), Blood Lords (`134:vampire4`), and Wyand
 *    (`346:councilmember2`) -> navigate to Mephisto's sanctum (`242:mephisto`) -> kill Mephisto
 *    (`D2Game 0x6FD09A10` sets `w22 & 0x2001`, drops `mss `, activates `Obj 342` Hell Gate, and
 *    enables `Obj 341` Bone Bridge proximity timer `0x6FD09960`) -> `C2S 0x40` checkpoint.
 * 2. `a3q6-enter-act4-portal`: Approach `Obj 341` Bone Bridge inside its Room1 (distance `< 18`)
 *    -> wait for `Obj 341` to raise (`animMode 0 -> 1 -> 2`, clearing moat collision) and `Obj 342`
 *    to reach `animMode === 2` -> cross bridge and `C2S 0x13` on `Obj 342` (`OperateFn=46` ->
 *    `0x6FC8CD40` -> `0x6FC566C0` sets `w23 & 0x2001`, emits `S2C 0x61 0x04` + `S2C 0x03 act=3
 *    areaId=103`, warps to `L103` Pandemonium Fortress) -> `C2S 0x48` (`ClearPlayerIntro`) ->
 *    `C2S 0x40` checkpoint.
 */
function runQuestA3Q6MephistoAndAct4(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const portalReserve = params.travelToNextAct !== false ? 520 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // 1. Navigate L75 -> WP L101 -> stairs down into L102 Durance of Hate L3.
  if (
    !navigateAct3ToLevel(driver, 102, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: portalReserve,
      stepMaxFrames: 1600,
    })
  ) {
    notes.push('a3q6-failed-enter-l102')
    return
  }

  const isMephistoQuestDone = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 22) & 0x2001) === 0x2001

  const r102 = readGeneratedLevelRooms(driver.adapter, 102)
  const mephPreset = r102
    .flatMap((r) => r.presets)
    .find((p) => p.unitType === 1 && p.classId === ACT3_NPC_AND_BOSS_IDS.MEPHISTO)
  const bridgePreset = r102
    .flatMap((r) => r.presets)
    .find((p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === ACT3_QUEST_OBJECT_IDS.MEPHISTO_BRIDGE)
  const portalPreset = r102
    .flatMap((r) => r.presets)
    .find((p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === ACT3_QUEST_OBJECT_IDS.ACT4_RED_PORTAL)

  const findAliveMephisto = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 102 && m.classId === ACT3_NPC_AND_BOSS_IDS.MEPHISTO && !m.isDead && m.hp > 0,
    )
  const findBridgeObj = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 102 && o.classId === ACT3_QUEST_OBJECT_IDS.MEPHISTO_BRIDGE,
    )
  const findAct4PortalObj = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 102 && o.classId === ACT3_QUEST_OBJECT_IDS.ACT4_RED_PORTAL,
    )

  const isHydraOrAmbient = (classId: number): boolean =>
    (classId >= 258 && classId <= 263) || (classId >= 351 && classId <= 353) || classId === 401

  // 2. Engage and finish Bremm Sparkfist's Council (`347:councilmember3`) & Blood Lords
  //    (`134:vampire4`) in the open central hall of L102 BEFORE entering the north corridor so
  //    Bremm can never flank from behind while engaging Wyand (`346`).
  const bremmEnd = Math.min(driver.maxFrames - portalReserve, driver.frame + 1100)
  const centralHallTarget: ObservedPoint = { x: 17642, y: 8068 }
  driver.walkTo(centralHallTarget.x, centralHallTarget.y, {
    arrivalRadius: 16,
    maxFrames: Math.min(240, Math.max(0, bremmEnd - driver.frame)),
    engageBlockingMonsters: true,
    primarySkillId: 64,
    stopWhen: () =>
      readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 102 &&
          !m.isDead &&
          m.isHostile &&
          (m.classId === ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_3 || m.classId === 134) &&
          distSq(driver.observePlayer().x, driver.observePlayer().y, m.x, m.y) <= 18 * 18,
      ),
  })

  const hallSkills: readonly number[] = [64, 47, 53]
  for (let wave = 0; wave < 24 && driver.frame < bremmEnd; wave++) {
    const iterStart = driver.frame
    maintainCombatVitals(driver, 102, bremmEnd)
    const plr = driver.observePlayer()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) {
      notes.push('a3q6-died-in-council-hall')
      return
    }
    const hallThreats = readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === 102 &&
        m.isHostile &&
        !m.isDead &&
        !isHydraOrAmbient(m.classId) &&
        m.x >= 17612 &&
        m.y >= 8038 &&
        m.y <= 8096,
    )
    if (hallThreats.length === 0) break

    hallThreats.sort(
      (a, b) =>
        distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId,
    )
    const nearest = hallThreats[0]!
    const dNearest = Math.hypot(plr.x - nearest.x, plr.y - nearest.y)
    if (dNearest > 19) {
      driver.walkTo(nearest.x, nearest.y, {
        arrivalRadius: 14,
        maxFrames: Math.min(40, Math.max(0, bremmEnd - driver.frame)),
        engageBlockingMonsters: false,
      })
    }

    const skChoice = pickManaSafeSkill(driver, hallSkills[wave % hallSkills.length]!)
    driver.engageMonsters({
      levelId: 102,
      searchRadius: 24,
      priorityClassIds: [ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_3, 134, ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2],
      skillId: skChoice.skillId,
      castIntervalFrames: skChoice.skillId === 47 ? 10 : skChoice.castIntervalFrames,
      maxFrames: Math.min(skChoice.skillId === 64 ? 26 : 22, Math.max(0, bremmEnd - driver.frame)),
      stopWhen: () => shouldBreakCombatToHeal(driver),
    })
    maintainCombatVitals(driver, 102, bremmEnd)
    const pStrafe = driver.observePlayer()
    if (distSq(pStrafe.x, pStrafe.y, nearest.x, nearest.y) <= 10 * 10) {
      const dx = pStrafe.x - nearest.x
      const dy = pStrafe.y - nearest.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const sign = wave % 2 === 0 ? 1 : -1
      const strafeX = Math.round(pStrafe.x + (dx / len) * 6 + (-dy / len) * 5 * sign)
      const strafeY = Math.round(pStrafe.y + (dy / len) * 6 + (dx / len) * 5 * sign)
      driver.walkTo(strafeX, strafeY, {
        arrivalRadius: 3,
        maxFrames: Math.min(20, Math.max(0, bremmEnd - driver.frame)),
        engageBlockingMonsters: false,
      })
    }
    maintainCombatVitals(driver, 102, bremmEnd)
    if (driver.frame === iterStart) {
      safeStepFrames(driver, 4, undefined, portalReserve)
    }
  }

  // 2b. Clear Wyand Voidfinger (`346:councilmember2`) in the north wing around `(17618, 8034)`
  //     without hiking into the optional far-north `y=8005` Blood Lord alcove, entering Mephisto's
  //     west sanctum at full HP/Mana.
  const wyandEnd = Math.min(driver.maxFrames - portalReserve, driver.frame + 650)
  maintainCombatVitals(driver, 102, wyandEnd)
  driver.walkTo(17618, 8034, {
    arrivalRadius: 6,
    maxFrames: Math.min(200, Math.max(0, wyandEnd - driver.frame)),
    engageBlockingMonsters: true,
    primarySkillId: 64,
    stopWhen: () =>
      readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === 102 &&
          !m.isDead &&
          m.isHostile &&
          !isHydraOrAmbient(m.classId) &&
          m.classId !== ACT3_NPC_AND_BOSS_IDS.MEPHISTO &&
          m.y < 8052 &&
          distSq(driver.observePlayer().x, driver.observePlayer().y, m.x, m.y) <= 20 * 20,
      ),
  })
  for (let wave = 0; wave < 12 && driver.frame < wyandEnd; wave++) {
    const iterStart = driver.frame
    maintainCombatVitals(driver, 102, wyandEnd)
    const plr = driver.observePlayer()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) {
      notes.push('a3q6-died-in-north-wing')
      return
    }
    const northThreats = readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === 102 &&
        m.isHostile &&
        !m.isDead &&
        !isHydraOrAmbient(m.classId) &&
        m.classId !== ACT3_NPC_AND_BOSS_IDS.MEPHISTO &&
        m.y >= 8020 &&
        m.y < 8052 &&
        m.x >= 17580 &&
        m.x <= 17642,
    )
    if (northThreats.length === 0) break
    const nearest = northThreats[0]!
    if (distSq(plr.x, plr.y, nearest.x, nearest.y) <= 8 * 8) {
      driver.walkTo(17628, 8038, {
        arrivalRadius: 4,
        maxFrames: Math.min(22, Math.max(0, wyandEnd - driver.frame)),
        engageBlockingMonsters: false,
      })
      maintainCombatVitals(driver, 102, wyandEnd)
    }
    const skChoice = pickManaSafeSkill(driver, wave % 2 === 0 ? 64 : 47)
    driver.engageMonsters({
      levelId: 102,
      searchRadius: 24,
      priorityClassIds: [ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_2, ACT3_NPC_AND_BOSS_IDS.COUNCIL_MEMBER_3, 134],
      skillId: skChoice.skillId,
      castIntervalFrames: skChoice.skillId === 47 ? 10 : skChoice.castIntervalFrames,
      maxFrames: Math.min(24, Math.max(0, wyandEnd - driver.frame)),
      stopWhen: () => shouldBreakCombatToHeal(driver),
    })
    maintainCombatVitals(driver, 102, wyandEnd)
    if (driver.frame === iterStart) {
      safeStepFrames(driver, 4, undefined, portalReserve)
    }
  }

  // 3. Long-range Frozen Orb sweet-spot perimeter kite inside Mephisto's open west sanctum
  //    (`x = 17536..17584`, `y = 8044..8088`):
  //    In `AI_ThinkMephistoBoss` (`D2Game.dll:0x6FCA5B60`), whenever `nDist > 0x14` (`20`),
  //    Mephisto unconditionally enters `nextAction = 4` (approach/walk only — zero spells cast!).
  //    Sweet-spotting Frozen Orb (`64`) exclusively at `21.5 <= d <= 26.5` explodes the orb right
  //    on Mephisto for maximum nova shard damage (~500–1,200/cast) while keeping him chilled (-50%
  //    speed) and outside his 20-tile spell trigger, then leaves us right beside `Obj 341` Bridge!
  const sanctumAnchors: readonly ObservedPoint[] = [
    { x: 17580, y: 8044 }, // NE
    { x: 17582, y: 8068 }, // E (bridge peninsula)
    { x: 17580, y: 8088 }, // SE
    { x: 17556, y: 8088 }, // S
    { x: 17536, y: 8084 }, // SW
    { x: 17536, y: 8048 }, // NW
    { x: 17558, y: 8044 }, // N
  ]

  // Helper: minimum distance from point M to segment A->B so kiting never cuts across Mephisto!
  const pointToSegDist = (
    mx: number,
    my: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): number => {
    const abx = bx - ax
    const aby = by - ay
    const abLenSq = abx * abx + aby * aby
    if (abLenSq <= 1e-6) return Math.hypot(mx - ax, my - ay)
    const t = Math.max(0, Math.min(1, ((mx - ax) * abx + (my - ay) * aby) / abLenSq))
    return Math.hypot(mx - (ax + t * abx), my - (ay + t * aby))
  }

  // Walk smoothly into the north-east entrance of the west sanctum (`(17574, 8044)`) until Mephisto is spotted.
  if (!isMephistoQuestDone() && budgetLeft(driver, portalReserve) > 80) {
    for (const entryPt of [
      { x: 17586, y: 8036 },
      { x: 17574, y: 8046 },
    ]) {
      if (isMephistoQuestDone()) break
      const legBudget = capBudget(driver, 200, portalReserve)
      if (legBudget <= 15) break
      maintainCombatVitals(driver, 102, driver.maxFrames - portalReserve)
      driver.walkTo(entryPt.x, entryPt.y, {
        arrivalRadius: 4,
        maxFrames: legBudget,
        engageBlockingMonsters: true,
        primarySkillId: 64,
        stopWhen: () => {
          const m = findAliveMephisto()
          if (m === undefined) return false
          const p = driver.observePlayer()
          return Math.hypot(p.x - m.x, p.y - m.y) <= 27
        },
      })
    }
  }

  const mephFightEnd = Math.min(driver.maxFrames - portalReserve, driver.frame + 2600)
  let noProgress = 0
  while (driver.frame < mephFightEnd && !isMephistoQuestDone()) {
    const iterStart = driver.frame
    maintainCombatVitals(driver, 102, mephFightEnd)
    const plr = driver.observePlayer()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) {
      notes.push('a3q6-died-fighting-mephisto')
      return
    }

    const meph = findAliveMephisto()
    if (meph === undefined) {
      safeStepFrames(driver, 12, isMephistoQuestDone, portalReserve)
      if (isMephistoQuestDone()) break
      driver.walkTo(17568, 8058, {
        arrivalRadius: 5,
        maxFrames: Math.min(100, Math.max(0, mephFightEnd - driver.frame)),
        engageBlockingMonsters: false,
        stopWhen: () => isMephistoQuestDone() || findAliveMephisto() !== undefined,
      })
    } else {
      const dMeph = Math.hypot(plr.x - meph.x, plr.y - meph.y)

      // Check for stray non-Mephisto monsters ONLY when Mephisto is safely >= 22 tiles away.
      const strayNear =
        dMeph >= 22 && plr.mana >= 12
          ? readActiveUnits(driver.adapter).monsters.find(
              (m) =>
                m.levelId === 102 &&
                m.isHostile &&
                !m.isDead &&
                !isHydraOrAmbient(m.classId) &&
                m.classId !== ACT3_NPC_AND_BOSS_IDS.MEPHISTO &&
                Math.hypot(plr.x - m.x, plr.y - m.y) <= 14,
            )
          : undefined

      if (dMeph < 22) {
        // Kite FIRST whenever Mephisto gets within 22 tiles — pick the perimeter anchor with
        // maximum path clearance from Mephisto so we never cut across his front.
        let bestAnchor = sanctumAnchors[0]!
        let bestScore = -1e9
        for (const a of sanctumAnchors) {
          const dFromMeph = Math.hypot(a.x - meph.x, a.y - meph.y)
          const dFromPlr = Math.hypot(a.x - plr.x, a.y - plr.y)
          if (dFromPlr < 6) continue
          const segClear = pointToSegDist(meph.x, meph.y, plr.x, plr.y, a.x, a.y)
          const score = dFromMeph * 1.8 + segClear * 3.0 - dFromPlr * 0.35
          if (score > bestScore) {
            bestScore = score
            bestAnchor = a
          }
        }
        driver.walkTo(bestAnchor.x, bestAnchor.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(48, Math.max(0, mephFightEnd - driver.frame)),
          engageBlockingMonsters: false,
          stopWhen: () => {
            if (isMephistoQuestDone()) return true
            const mNow = findAliveMephisto()
            if (mNow === undefined) return true
            const pNow = driver.observePlayer()
            return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) >= 26
          },
        })
      } else if (strayNear !== undefined) {
        const skStray = pickManaSafeSkill(driver, plr.mana >= 28 ? 64 : 47)
        driver.engageMonsters({
          levelId: 102,
          searchRadius: 18,
          targetClassIds: [strayNear.classId],
          priorityClassIds: [strayNear.classId],
          skillId: skStray.skillId,
          castIntervalFrames: skStray.castIntervalFrames,
          maxFrames: Math.min(18, Math.max(0, mephFightEnd - driver.frame)),
          stopWhen: () => {
            if (shouldBreakCombatToHeal(driver)) return true
            const mNow = findAliveMephisto()
            const pNow = driver.observePlayer()
            return mNow !== undefined && Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 21.5
          },
        })
      } else if (dMeph > 26.5) {
        // Close smoothly into Frozen Orb sweet spot (`22..25` tiles, still > 20 cast threshold!).
        // Use small `arrivalRadius: 4` and let `stopWhen` cut off at Euclidean `<= 24.5` so
        // `walkTo` never returns in 0 frames on a Chebyshev/Euclidean mismatch!
        driver.walkTo(meph.x, meph.y, {
          arrivalRadius: 4,
          maxFrames: Math.min(36, Math.max(0, mephFightEnd - driver.frame)),
          engageBlockingMonsters: false,
          stopWhen: () => {
            if (isMephistoQuestDone()) return true
            const mNow = findAliveMephisto()
            if (mNow === undefined) return true
            const pNow = driver.observePlayer()
            return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) <= 24.5
          },
        })
      } else {
        // Sweet spot (`22 <= dMeph <= 26.5`): EXCLUSIVELY cast Frozen Orb (`64`) when `mana >= 28`!
        const pBeforeCast = driver.observePlayer()
        if (pBeforeCast.hp > 0 && !isMephistoQuestDone()) {
          if (pBeforeCast.mana < 28) {
            safeStepFrames(
              driver,
              24,
              () => {
                if (isMephistoQuestDone()) return true
                const mNow = findAliveMephisto()
                const pNow = driver.observePlayer()
                return (
                  pNow.mana >= 28 ||
                  (mNow !== undefined && Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 22)
                )
              },
              portalReserve,
            )
          } else {
            driver.engageMonsters({
              levelId: 102,
              searchRadius: 32,
              castRange: 30,
              targetClassIds: [ACT3_NPC_AND_BOSS_IDS.MEPHISTO],
              priorityClassIds: [ACT3_NPC_AND_BOSS_IDS.MEPHISTO],
              skillId: 64,
              castIntervalFrames: 28,
              maxFrames: Math.min(14, Math.max(0, mephFightEnd - driver.frame)),
              stopWhen: () => {
                if (isMephistoQuestDone() || shouldBreakCombatToHeal(driver)) return true
                const mNow = findAliveMephisto()
                const pNow = driver.observePlayer()
                return mNow !== undefined && Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 21.5
              },
            })
            safeStepFrames(
              driver,
              22,
              () => {
                if (isMephistoQuestDone()) return true
                const mNow = findAliveMephisto()
                const pNow = driver.observePlayer()
                return mNow !== undefined && Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 22
              },
              portalReserve,
            )
          }
        }
      }
      maintainCombatVitals(driver, 102, mephFightEnd)
    }

    // Unconditional anti-stall guard (NEVER skipped by `continue`): guarantee >= 1 frame progress!
    if (driver.frame === iterStart) {
      noProgress++
      safeStepFrames(driver, 4, isMephistoQuestDone, portalReserve)
      if (noProgress >= 12) break
    } else {
      noProgress = 0
    }
  }

  // Wait briefly for Mephisto death completion (`w22 & 0x2001`), Soulstone (`mss`) drop, and
  // `Obj 342` Hell Gate opening animation (`mode 0 -> 1 -> 2`).
  safeStepFrames(driver, 24, isMephistoQuestDone, portalReserve)
  if (!isMephistoQuestDone()) {
    notes.push('a3q6-mephisto-not-killed')
    return
  }

  // Emit `C2S 0x40` right after Mephisto dies so `S2C 0x28` records `w22 & 0x2001` (`a3q6-kill-mephisto`).
  safeCheckpointQuestLog(driver, state)

  if (params.travelToNextAct === false) return

  // 4. Walk from east bank around the north walkway `(17580, 8034)` down onto the west-side
  //    peninsula `(17588, 8070)` right in front of `Obj 341` Bone Bridge (`(17599, 8070)` inside
  //    Room1 `(17580..17620, 8040..8080)`, distance `11 < 18`) so `ACT3Q5_OnStairsProximityTimer`
  //    (`0x6FD09960`) raises the bone bridge (`animMode 0 -> 1 -> 2` and clears bridge collision),
  //    and wait for `Obj 342` Hell Gate to reach `animMode === 2`.
  const bridgePt: ObservedPoint = findBridgeObj() ?? bridgePreset ?? { x: 17599, y: 8070 }
  const portalPt: ObservedPoint = findAct4PortalObj() ?? portalPreset ?? { x: 17602, y: 8069 }

  const pBeforeBridge = driver.observePlayer()
  if (pBeforeBridge.x >= 17594) {
    for (const wp of [
      { x: 17602, y: 8034 },
      { x: 17576, y: 8034 },
      { x: 17576, y: 8068 },
    ]) {
      if (budgetLeft(driver, FINAL_CHECKPOINT_RESERVE_FRAMES) <= 20) break
      driver.walkTo(wp.x, wp.y, {
        arrivalRadius: 4,
        maxFrames: capBudget(driver, 180, FINAL_CHECKPOINT_RESERVE_FRAMES),
        engageBlockingMonsters: false,
      })
    }
  }
  const bridgeApproachPt: ObservedPoint = {
    x: Math.max(17582, bridgePt.x - 10),
    y: bridgePt.y,
  }
  const approachEnd = Math.min(driver.maxFrames - FINAL_CHECKPOINT_RESERVE_FRAMES, driver.frame + 260)
  maintainCombatVitals(driver, 102, approachEnd)
  driver.walkTo(bridgeApproachPt.x, bridgeApproachPt.y, {
    arrivalRadius: 3,
    maxFrames: Math.max(0, approachEnd - driver.frame),
    engageBlockingMonsters: false,
  })

  // Wait up to 96 frames (4 x 24-frame timer cycles) for `Obj 341` to reach `animMode === 2`
  // (bridge raised & walkable) AND `Obj 342` to reach `animMode === 2` (Hell Gate open).
  safeStepFrames(
    driver,
    96,
    () => {
      const b = findBridgeObj()
      const pObj = findAct4PortalObj()
      return (
        b !== undefined &&
        b.animMode === 2 &&
        pObj !== undefined &&
        pObj.animMode === 2
      )
    },
    FINAL_CHECKPOINT_RESERVE_FRAMES,
  )

  const bridgeAfterWait = findBridgeObj()
  if (bridgeAfterWait === undefined || bridgeAfterWait.animMode !== 2) {
    // Nudge slightly closer to the bridge lip in case the player stood just outside Room1.
    driver.walkTo(bridgePt.x - 5, bridgePt.y, {
      arrivalRadius: 3,
      maxFrames: capBudget(driver, 80),
      engageBlockingMonsters: false,
    })
    safeStepFrames(
      driver,
      72,
      () => {
        const b = findBridgeObj()
        const pObj = findAct4PortalObj()
        return b !== undefined && b.animMode === 2 && pObj !== undefined && pObj.animMode === 2
      },
      FINAL_CHECKPOINT_RESERVE_FRAMES,
    )
  }

  // 5. Cross the raised bone bridge to `Obj 342` Hell Gate Red Portal and enter Act 4 (`L103`),
  //    emitting `C2S 0x48` (`ClearPlayerIntro`) after arrival so `pPlayerData+0x4C` (`bBusy`) clears.
  const portalRes = useRedOrSpecialPortal(driver, ACT3_QUEST_OBJECT_IDS.ACT4_RED_PORTAL, 103, {
    maxFrames: capBudget(driver, 240, FINAL_CHECKPOINT_RESERVE_FRAMES),
    clearIntroAfterActChange: true,
    interactAttempts: 4,
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  if (!portalRes.ok || driver.currentAreaId !== 103) {
    notes.push(`a3q6-enter-act4-portal-failed:area=${String(driver.currentAreaId)},portal=${String(portalPt.x)},${String(portalPt.y)}`)
    return
  }
  safeCheckpointQuestLog(driver, state)
}

/**
 * Execute an Act 3 Normal catalog cell goal deterministically via `BotDriver`.
 * Always emits `C2S 0x40` quest-log checkpoints at start & finish so real-DLL traces carry
 * authoritative `S2C 0x28` + `S2C 0x52` quest snapshots.
 */
export function runAct3CatalogGoal(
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
      runAct3VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a3q1-golden-bird':
      runQuestA3Q1GoldenBird(driver, cell, visited, state, notes)
      break
    case 'quest-a3q2-blade-of-old-religion':
      runQuestA3Q2BladeOfOldReligion(driver, cell, visited, state, notes)
      break
    case 'quest-a3q3-khalims-will':
      runQuestA3Q3KhalimsWill(driver, cell, visited, state, notes)
      break
    case 'quest-a3q4-lam-esens-tome':
      runQuestA3Q4LamEsensTome(driver, cell, visited, state, notes)
      break
    case 'quest-a3q5-blackened-temple':
      runQuestA3Q5BlackenedTemple(driver, cell, visited, state, notes)
      break
    case 'quest-a3q6-mephisto-and-act4':
      runQuestA3Q6MephistoAndAct4(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(`Act 3 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`)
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

// Register all implemented Act 3 goal runners in the multi-Act goal registry.
registerCatalogGoalRunner(3, 'visit-and-clear-levels', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q1-golden-bird', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q2-blade-of-old-religion', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q3-khalims-will', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q4-lam-esens-tome', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q5-blackened-temple', runAct3CatalogGoal)
registerCatalogGoalRunner(3, 'quest-a3q6-mephisto-and-act4', runAct3CatalogGoal)
