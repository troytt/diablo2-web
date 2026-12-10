/**
 * Act 4 Normal Goal Scripts (`[K8b-2]` / `#2079`, extensible through `K8b-3`) wiring `BotDriver`
 * C2S-only primitives and Act 4 level connectivity to the multi-Act goal registry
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
 *    completion for authoritative `S2C 0x28` + `S2C 0x52` trace evidence, and keeps `A4G1`
 *    navigation strictly out of `L108` Chaos Sanctuary (`LvlPrest 856` bridge guard).
 */

import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
  encodeInteractWithEntity,
  encodeRightSkillOnLocation,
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
  interactWithNpcService,
  useRedOrSpecialPortal,
} from './primitives.ts'

/** Canonical Act 4 town NPC & boss class IDs (`hcIdx`) verified from 1.13c `MonStats.txt`. */
export const ACT4_NPC_AND_BOSS_IDS = {
  CAIN_TOWN: 246, // 0xF6 cain4
  IZUAL: 256, // 0x100 izual (Plains of Despair L105 boss)
  HALBU: 257, // 0x101 halbu
  TYRAEL: 367, // 0x16F tyrael2
  JAMELLA: 405, // 0x195 jamella
  IZUAL_GHOST: 406, // 0x196 izualghost (spawned by ACT4Q1_TimerSpawnIzualSpirit_6FCDA960)
  HADRIEL: 408, // 0x198 hadriel (River of Flame L107 Bridge 1 NPC)
  HEPHASTO: 409, // 0x199 hephasto (River of Flame L107 SU#41)
  DIABLO: 243, // 0xF3 diablo (L108 Chaos Sanctuary — owned by A4G2)
} as const

/** Canonical Act 4 quest & landmark object class IDs verified from 1.13c `Objects.txt`. */
export const ACT4_QUEST_OBJECT_IDS = {
  TOWN_PORTAL: 59,
  CITY_RIVER_WAYPOINT: 238,
  DIABLO_START_POINT: 255, // InitFn=55 (ACT4Q3_OnSealObjectActivatedTriggerCheck_6FCDC220)
  HELLFORGE: 376, // OperateFn=49 (ACT4Q2_OnHellforgeObjectOperate_6FCDB8D0)
  CHAOS_SEAL_INFECTOR_BOSS: 392, // OperateFn=54 (ACT4Q3_OnSeal1Operate_6FCDC580)
  CHAOS_SEAL_INFECTOR_PLAIN: 393, // OperateFn=52 (ACT4Q3_OnDiabloSealOperate_6FCDBF30)
  CHAOS_SEAL_DE_SEIS_BOSS: 394, // OperateFn=55 (ACT4Q3_OnSeal3Operate_6FCDC510)
  CHAOS_SEAL_VIZIER_PLAIN: 395, // OperateFn=52 (ACT4Q3_OnDiabloSealOperate_6FCDBF30)
  CHAOS_SEAL_VIZIER_BOSS: 396, // OperateFn=56 (ACT4Q3_OnSeal5Operate_6FCDC4A0)
  FORTRESS_WAYPOINT: 398,
  HARROGATH_PORTAL: 566, // OperateFn=73 (ACT4Q3_OnDiabloDeathPortalWarpToAct5_6FCDB550)
} as const

/** Canonical Act 4 `LvlPrest.txt` `Def` IDs verified from 1.13c MPQ `LvlPrest.txt`. */
export const ACT4_LVL_PREST_IDS = {
  FORTRESS: 797,
  FORTRESS_TRANSITION: 798,
  MESA_WARP: 811, // L106 City of the Damned WP + stairs to L107
  IZUAL_PLATFORM: 822, // L105 Plains of Despair Izual preset (`Mid08X08Izual.ds1`)
  LAVA_WARP_MESA: 852, // L107 River of Flame stairs back to L106
  LAVA_FORGE_W: 853, // L107 Hellforge West (`ForgeW.ds1`)
  LAVA_FORGE_E: 854, // L107 Hellforge East (`ForgeE.ds1`)
  BRIDGE_WAYPOINT: 855, // L107 River of Flame WP + Hadriel (`BridgeLava.ds1`)
  BRIDGE_DIABLO: 856, // L107 bridge leading north to L108 (`Bridge1..4.ds1` — forbidden in A4G1)
  DIABLO_ENTRY: 857, // L108 Chaos Sanctuary entry hall (`Entry1.ds1`)
  DIABLO_WING_W: 858, // L108 West wing — Grand Vizier of Chaos (`WingW1/W2.ds1`)
  DIABLO_WING_E: 859, // L108 East wing — Infector of Souls (`WingE1/E2.ds1`)
  DIABLO_WING_S: 860, // L108 South hall (`WingS1/S2.ds1`)
  DIABLO_WING_N: 861, // L108 North wing — Lord De Seis (`WingN1/N2.ds1`)
  DIABLO_HEART: 862, // L108 Central star / Diablo spawn pentagram (`Heart.ds1`)
} as const

/**
 * Canonical Act 4 quest NPC scroll IDs (`C2S 0x31`) verified directly from `D2Game.dll`:
 * - `ACT4Q1_OnNpcMessage_6FCDA5E0`: Tyrael (`0x16F`) `0x29E` intro / `0x2A4` reward (`+2` skills),
 *   Izual's Spirit (`0x196`) `0x2A3` (`w25 |= 0x0020`).
 * - `ACT4Q2` (`0x6FCDAA50`): Cain (`0xF6`) `0x2A6` intro / `0x2A7` spare `mss` / `0x2A8` complete (`w27 |= 0x0001`).
 * - `ACT4Q3_OnScrollMessage_6FCDB250`: Tyrael (`0x16F`) `0x4E20` opens `Obj 566` Harrogath Red Portal
 *   in Expansion after Diablo dies (`w26 & 0x2001`).
 */
export const ACT4_QUEST_SCROLL_IDS = {
  A4Q1_TYRAEL_INTRO: 0x29e,
  A4Q1_IZUAL_GHOST: 0x2a3,
  A4Q1_TYRAEL_REWARD: 0x2a4,
  A4Q2_CAIN_INTRO: 0x2a6,
  A4Q2_CAIN_SOULSTONE: 0x2a7,
  A4Q2_CAIN_COMPLETE: 0x2a8,
  A4Q3_TYRAEL_OPEN_ACT5_PORTAL: 0x4e20,
} as const

/** Fixed `L103` Pandemonium Fortress preset landmark coordinates (`Act4/Fort/Fortress.ds1`). */
const L103_LANDMARKS = {
  TYRAEL: { x: 5020, y: 5020 },
  CAIN: { x: 5021, y: 5028 },
  WAYPOINT: { x: 5044, y: 5019 },
  HALBU: { x: 5083, y: 5023 },
  JAMELLA: { x: 5083, y: 5058 },
  EAST_STAIRS: { x: 5148, y: 5042 },
} as const

/** Canonical Act 4 waypoint levels (`WAYPOINT_AREA_IDS_113C[27..29]`). */
const ACT4_WAYPOINT_LEVEL_SET: ReadonlySet<number> = new Set([103, 106, 107])
const ACT4_WAYPOINT_CANDIDATES: readonly number[] = [103, 106, 107]

/**
 * Minimum safe Y subtile coordinate in `L107` River of Flame when `L108` Chaos Sanctuary is
 * excluded (`A4G1`). Hadriel sits at `y=5870` on `LvlPrest 855`; `LvlPrest 856` extends north
 * (`y < 5870`) into `L108` (`y < 5600`).
 */
const L107_A4G1_SAFE_MIN_Y = 5875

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

type Act4EdgeKind = 'outdoor' | 'warp'

export interface Act4LevelEdge {
  readonly to: number
  readonly kind: Act4EdgeKind
}

/**
 * Complete Act 4 Normal (`L103..L108`) level connectivity graph verified directly from 1.13c
 * `Levels.txt` (`DrlgType`, `Vis0..7`, `Warp0..7`).
 */
const ACT4_LEVEL_GRAPH: ReadonlyMap<number, readonly Act4LevelEdge[]> = new Map([
  [103, [{ to: 104, kind: 'outdoor' }]],
  [
    104,
    [
      { to: 103, kind: 'outdoor' },
      { to: 105, kind: 'outdoor' },
    ],
  ],
  [
    105,
    [
      { to: 106, kind: 'outdoor' },
      { to: 104, kind: 'outdoor' },
    ],
  ],
  [
    106,
    [
      { to: 105, kind: 'outdoor' },
      { to: 107, kind: 'warp' },
    ],
  ],
  [
    107,
    [
      { to: 106, kind: 'warp' },
      { to: 108, kind: 'outdoor' },
    ],
  ],
  [108, [{ to: 107, kind: 'outdoor' }]],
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

/** Shortest deterministic BFS path across `ACT4_LEVEL_GRAPH` from `fromArea` to `toArea`. */
export function findAct4LevelPath(
  fromArea: number,
  toArea: number,
  forbiddenAreas?: ReadonlySet<number>,
): readonly Act4LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: Act4LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT4_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      if (forbiddenAreas !== undefined && edge.to !== goal && forbiddenAreas.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: Act4LevelEdge[] = []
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

function pickManaSafeSkill(
  driver: BotDriver,
  preferredSkillId: number | undefined,
): { readonly skillId: number | undefined; readonly castIntervalFrames: number } {
  const plr = driver.observePlayer()
  const hasSkill = (id: number): boolean =>
    plr.learnedSkills.some((s) => s.skillId === id && s.level > 0 && s.itemGuid === 0xffffffff)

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
  if (levelId === 103 || driver.frame >= endFrame) return
  driver.drinkPotionIfNeeded({ hpPct: 78, manaPct: 35, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 75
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
  const wantHpPot = beltHp < 3 || needHp
  const wantMpPot = beltMp < 2 || needMana || plr.mana < 140
  if (wantHpPot || wantMpPot) {
    const pNow = driver.observePlayer()
    const nearPot = readActiveUnits(driver.adapter).groundItems.find(
      (g) =>
        g.levelId === levelId &&
        ((wantHpPot && HEAL_POTION_CODES.has(g.code)) ||
          (wantMpPot && MANA_POTION_CODES.has(g.code))) &&
        distSq(pNow.x, pNow.y, g.x, g.y) <= 12 * 12,
    )
    if (nearPot !== undefined) {
      driver.pickupGroundItem(nearPot.code, {
        maxFrames: Math.min(35, Math.max(0, endFrame - driver.frame)),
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
 * Enforce strict `A4G1` boundary safety in `L107` River of Flame: disallow `LvlPrest 856`
 * (`Bridge 2` leading north into `L108` Chaos Sanctuary) unless `allowL108Bridge` is explicitly set.
 */
function isAllowedAct4Room(levelId: number, room: ObservedRoom2, allowL108Bridge = false): boolean {
  if (levelId === 107 && !allowL108Bridge) {
    if (room.levelPresetId === ACT4_LVL_PREST_IDS.BRIDGE_DIABLO) return false
    const cy = room.subY + (room.subH >> 1)
    if (cy < L107_A4G1_SAFE_MIN_Y) return false
  }
  return true
}

/**
 * Deterministically find a safe walkable kite tile `6..15` subtiles away from the player in
 * `levelId` that maximizes clearance from nearby living hostiles while staying near `anchor`
 * (when provided) and honoring `L107`'s `L108`-bridge safety guard.
 */
function findSafeKiteTile(
  driver: BotDriver,
  levelId: number,
  hostiles: readonly ObservedMonster[],
  anchor?: ObservedPoint,
  allowL108Bridge = false,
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
      if (!allowL108Bridge && levelId === 107 && cy < L107_A4G1_SAFE_MIN_Y) continue
      const mask = grid.getMask(cx, cy)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (grid.getLevelIdAt(cx, cy) !== levelId) continue
      const rm = findRoomAt(rooms2, cx, cy)
      if (rm === undefined || !isAllowedAct4Room(levelId, rm, allowL108Bridge)) continue

      let minHostileDist = 100
      let walksIntoCloseHostile = false
      for (let hi = 0; hi < hostiles.length; hi++) {
        const h = hostiles[hi]!
        const d = Math.hypot(cx - h.x, cy - h.y)
        if (d < minHostileDist) minHostileDist = d
        const dhPlr = Math.hypot(h.x - plr.x, h.y - plr.y)
        if (dhPlr <= 10) {
          const dot = (cx - plr.x) * (h.x - plr.x) + (cy - plr.y) * (h.y - plr.y)
          if (dot > 0) walksIntoCloseHostile = true
        }
      }
      if (minHostileDist < 2) continue

      let score = Math.min(minHostileDist, 22) * 14
      if (minHostileDist < 7) score -= (7 - minHostileDist) * 25
      // Strongly discourage walking toward a close monster, without ever trapping the player in a corner.
      if (walksIntoCloseHostile) score -= 120
      if (anchor !== undefined) {
        const dAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dAnchor > 28) score -= (dAnchor - 28) * 2
        else if (dAnchor < 9) score -= (9 - dAnchor) * 3
      }
      cands.push({ x: cx, y: cy, score })
    }
  }

  cands.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x)
  const maxChecks = Math.min(cands.length, 4)
  for (let i = 0; i < maxChecks; i++) {
    const c = cands[i]!
    const path = findPath(grid, { x: plr.x, y: plr.y }, { x: c.x, y: c.y }, {
      arrivalRadius: 2,
      maxNodes: 400,
    })
    if (path.reachedGoal) {
      return { x: c.x, y: c.y }
    }
  }
  return null
}

/**
 * Deterministic Sorceress hit-and-kite combat helper for Act 4 Normal:
 * fires a ranged spell (defaulting to Frozen Orb `64` for AoE chill + Fire Ball `47` / Chain
 * Lightning `53` during Orb's 25-frame cast delay or against cold-resistant `256:izual`) and
 * immediately kites whenever any hostile closes within `dist <= 8` subtiles.
 */
function kiteAndEngageAct4(
  driver: BotDriver,
  levelId: number,
  opts: {
    readonly maxFrames: number
    readonly searchRadius?: number | undefined
    readonly primarySkillId?: number | undefined
    readonly priorityClassIds?: readonly number[] | undefined
    readonly anchor?: ObservedPoint | undefined
    readonly stopWhen?: (() => boolean) | undefined
    readonly reserveFrames?: number | undefined
    readonly allowL108Bridge?: boolean | undefined
    readonly chaosVitals?: { readonly visited: number[] } | undefined
  },
): { readonly killedOrCleared: boolean; readonly framesUsed: number } {
  const startFrame = driver.frame
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const allowL108Bridge = opts.allowL108Bridge === true
  const isChaosMode = opts.chaosVitals !== undefined
  const endFrame = Math.min(driver.maxFrames - reserve, startFrame + Math.max(0, opts.maxFrames | 0))
  const searchRadius = opts.searchRadius !== undefined ? opts.searchRadius : 22
  const searchRadiusSq = searchRadius * searchRadius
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

  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }
    const p = driver.observePlayer()
    if (p.areaId !== levelId || p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
    }
    if (isChaosMode) {
      maintainChaosVitals(driver, levelId, endFrame, opts.chaosVitals!.visited)
    } else {
      maintainCombatVitals(driver, levelId, endFrame)
    }
    if (driver.frame >= endFrame) break

    const pNow = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hostiles = readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        !m.isDead &&
        distSq(pNow.x, pNow.y, m.x, m.y) <= searchRadiusSq,
    )
    if (hostiles.length === 0) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }

    // Sort deterministically: priority class first (if in LOS), then nearest.
    hostiles.sort((a, b) => {
      const aPrio = prioritySet !== undefined && prioritySet.has(a.classId) ? 0 : 1
      const bPrio = prioritySet !== undefined && prioritySet.has(b.classId) ? 0 : 1
      if (aPrio !== bPrio) return aPrio - bPrio
      return distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId
    })

    // Check closest threat regardless of priority.
    let nearestThreatDist = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < hostiles.length; i++) {
      const d = chebyshevDist(pNow.x, pNow.y, hostiles[i]!.x, hostiles[i]!.y)
      if (d < nearestThreatDist) nearestThreatDist = d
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

    const frameAtIterStart = driver.frame
    const ensureFrameProgress = (): boolean => {
      if (driver.frame > frameAtIterStart) return true
      return safeStepFrames(driver, 1, opts.stopWhen, reserve) > 0
    }

    // 1. If any hostile is inside danger radius (`<= 8`) OR we need mana to cast Orb, kite away!
    //    In Chaos mode (`isChaosMode`), ALWAYS cast when Frozen Orb is ready or we haven't cast
    //    in 18+ frames (never loop-kite endlessly with full mana while monsters chase!).
    const izualFinishing = target.classId === ACT4_NPC_AND_BOSS_IDS.IZUAL && target.hp <= 900
    const dangerRadius = isChaosMode ? (target.classId === ACT4_NPC_AND_BOSS_IDS.DIABLO ? 11 : 8) : (levelId === 108 ? 9 : 8)
    const needKiteForMana =
      target.classId === ACT4_NPC_AND_BOSS_IDS.IZUAL
        ? izualFinishing
          ? pNow.mana < 12
          : pNow.mana < 30
        : isChaosMode
          ? pNow.mana < 28
          : pNow.mana < 16
    const chaosCastDueNow =
      isChaosMode &&
      !needKiteForMana &&
      targetHasLos &&
      targetDist <= 22 &&
      ((hasOrb && driver.frame - lastOrbFrame >= 27 && pNow.mana >= 30) ||
        driver.frame - lastCastFrame >= 20)
    if ((!chaosCastDueNow && nearestThreatDist <= dangerRadius) || needKiteForMana) {
      const kitePt = findSafeKiteTile(
        driver,
        levelId,
        hostiles,
        opts.anchor ?? { x: target.x, y: target.y },
        allowL108Bridge,
      )
      if (kitePt !== null && driver.frame + 4 < endFrame) {
        const fBeforeKite = driver.frame
        driver.walkTo(kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(isChaosMode ? 14 : 24, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([levelId]),
          stopWhen: () => {
            if (opts.stopWhen !== undefined && opts.stopWhen()) return true
            const pk = driver.observePlayer()
            if (pk.hp <= 0 || pk.animMode === 0 || pk.animMode === 17) return true
            return isChaosMode && pk.hp < pNow.hp - 25
          },
        })
        const pAfterKite = driver.observePlayer()
        const actuallyMoved = chebyshevDist(pAfterKite.x, pAfterKite.y, pNow.x, pNow.y) >= 2
        // Only loop back if kiting actually moved the player; if blocked, fall through to cast!
        if (driver.frame > fBeforeKite && actuallyMoved) {
          continue
        }
      }
      if (needKiteForMana) {
        if (safeStepFrames(driver, isChaosMode ? 6 : 10, opts.stopWhen, reserve) <= 0) break
        continue
      }
    }

    // 2. If target has no clear LOS or is too far (`> 20`), reposition slightly toward target.
    if ((!targetHasLos || targetDist > 20) && driver.frame + 4 < endFrame) {
      const fBeforeWalk = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: 11,
        maxFrames: Math.min(35, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: new Set<number>([levelId]),
        stopWhen: () => {
          if (opts.stopWhen !== undefined && opts.stopWhen()) return true
          const pw = driver.observePlayer()
          if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
          const wGrid = readLoadedCollisionGrid(driver.adapter)
          const liveM = readActiveUnits(driver.adapter).monsters.filter(
            (m) => m.levelId === levelId && m.isHostile && !m.isDead,
          )
          if (liveM.some((m) => chebyshevDist(pw.x, pw.y, m.x, m.y) <= 7)) return true
          const curT = liveM.find((m) => m.unitId === target.unitId)
          return (
            curT !== undefined &&
            chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= 18 &&
            hasClearLine(wGrid, pw.x, pw.y, curT.x, curT.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > fBeforeWalk) {
        continue
      }
    }

    // 3. Pick optimal elemental skill for the target's Normal resistances & Orb cast delay!
    const orbReady = hasOrb && driver.frame - lastOrbFrame >= 27 && pNow.mana >= 30
    const isFireResistant =
      target.classId === 360 ||
      target.classId === 361 ||
      target.classId === 362 ||
      target.classId === 82
    const isIzual = target.classId === ACT4_NPC_AND_BOSS_IDS.IZUAL

    let chosenSkill: number | undefined
    if (isIzual) {
      // Frozen Orb (`64`) + Cold Mastery (`65`) deals ~600-900 multi-bolt dmg per 28 mana AND
      // chills Izual (2x+ more damage per mana than Fire Ball). Save all mana strictly for Frozen
      // Orb until Izual is nearly dead (`<= 900` HP), then finish with Fire Ball / Fire Bolt.
      if (orbReady) {
        chosenSkill = 64
      } else if (izualFinishing && hasFireBall && pNow.mana >= 12) {
        chosenSkill = 47
      } else if (izualFinishing && hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (isChaosMode) {
      // In L107 bridge / L108 Chaos Sanctuary, every native family (306/310/312/362) has 0% Normal
      // Cold Resistance (Diablo 33% lowered by Cold Mastery). Lead with Frozen Orb (`64`) for AoE
      // chill & shred; weave Fire Ball (`47`) / Chain Lightning (`53`) during Orb delay so DPS stays
      // high and monsters melt before closing in!
      if (orbReady) {
        chosenSkill = 64
      } else if (!isFireResistant && hasFireBall && pNow.mana >= 42) {
        chosenSkill = 47
      } else if (isFireResistant && hasChainLit && pNow.mana >= 52) {
        chosenSkill = 53
      } else if (hasFireBall && pNow.mana >= 42) {
        chosenSkill = 47
      } else if (hasFireBolt && pNow.mana >= 34) {
        chosenSkill = 36
      }
    } else if (isFireResistant) {
      if (orbReady) {
        chosenSkill = 64
      } else if (hasChainLit && pNow.mana >= 24) {
        chosenSkill = 53
      } else if (hasFireBall && pNow.mana >= 14) {
        chosenSkill = 47
      } else if (hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else {
      if (opts.primarySkillId === 53 && hasChainLit && pNow.mana >= 26 && driver.frame - lastOrbFrame < 27) {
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
    }

    if (chosenSkill === undefined) {
      // Wait briefly for natural mana regeneration (while staying safe).
      if (safeStepFrames(driver, 8, opts.stopWhen, reserve) <= 0) break
      continue
    }

    if (driver.frame - lastCastFrame < 12) {
      // Kite or step while waiting for cast recovery.
      const kitePt =
        nearestThreatDist <= 12
          ? findSafeKiteTile(
              driver,
              levelId,
              hostiles,
              opts.anchor ?? { x: target.x, y: target.y },
              allowL108Bridge,
            )
          : null
      if (kitePt !== null) {
        driver.walkTo(kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(12, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([levelId]),
        })
      }
      if (!ensureFrameProgress()) break
      continue
    }

    if (pNow.rightSkillId !== chosenSkill) {
      safeSelectSkill(driver, 'right', chosenSkill)
    }
    if (driver.frame >= endFrame) break

    lastCastFrame = driver.frame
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
    safeStepFrames(
      driver,
      12,
      () =>
        (opts.stopWhen !== undefined && opts.stopWhen()) ||
        driver.observePlayer().hp <= 0 ||
        driver.observePlayer().animMode !== 10,
      reserve,
    )

    // After throwing Frozen Orb (25-frame cast delay), immediately take a safe kite step if anything
    // is within 15 subtiles so we dodge ranged missiles (Abyss Knights / Burning Souls) while the orb shreds!
    if (chosenSkill === 64 && driver.frame + 6 < endFrame) {
      const pPost = driver.observePlayer()
      const livePost = readActiveUnits(driver.adapter).monsters.filter(
        (m) => m.levelId === levelId && m.isHostile && !m.isDead && distSq(pPost.x, pPost.y, m.x, m.y) <= 16 * 16,
      )
      if (livePost.length > 0) {
        const kitePt = findSafeKiteTile(
          driver,
          levelId,
          livePost,
          opts.anchor ?? { x: target.x, y: target.y },
          allowL108Bridge,
        )
        if (kitePt !== null) {
          driver.walkTo(kitePt.x, kitePt.y, {
            arrivalRadius: 3,
            maxFrames: Math.min(18, Math.max(0, endFrame - driver.frame)),
            engageBlockingMonsters: false,
            allowedLevelIds: new Set<number>([levelId]),
            stopWhen: () =>
              (opts.stopWhen !== undefined && opts.stopWhen()) ||
              driver.observePlayer().hp <= 0 ||
              driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 65,
          })
        }
      }
    }
    if (!ensureFrameProgress()) break
  }

  return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
}

/**
 * Deterministic same-level frontier navigator over the loaded walkable collision grid.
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
    readonly allowL108Bridge?: boolean | undefined
    readonly allowedLevelIds?: ReadonlySet<number> | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames, driver.frame + Math.max(0, opts.maxFrames | 0))
  const visited = new Set<string>()
  const allowL108Bridge = opts.allowL108Bridge === true
  const allowedLevels = opts.allowedLevelIds ?? new Set<number>([levelId])
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const rooms2ByLevel = new Map<number, readonly ObservedRoom2[]>([[levelId, rooms2]])
  for (const lvl of allowedLevels) {
    if (!rooms2ByLevel.has(lvl)) {
      rooms2ByLevel.set(lvl, readGeneratedLevelRooms(driver.adapter, lvl))
    }
  }
  const allowPt = (x: number, y: number, ptLvl?: number | null): boolean => {
    const lvl = ptLvl !== undefined && ptLvl !== null ? ptLvl : levelId
    const levelRooms = rooms2ByLevel.get(lvl) ?? rooms2
    const r = findRoomAt(levelRooms, x, y)
    if (r === undefined) {
      if (allowedLevels.size > 1) {
        for (const [otherLvl, otherRooms] of rooms2ByLevel) {
          if (otherLvl === lvl) continue
          const ro = findRoomAt(otherRooms, x, y)
          if (ro !== undefined) {
            if (!isAllowedAct4Room(otherLvl, ro, allowL108Bridge)) return false
            if (!allowL108Bridge && otherLvl === 107 && y < L107_A4G1_SAFE_MIN_Y) return false
            return opts.allowRoom === undefined || opts.allowRoom(ro)
          }
        }
      }
      return false
    }
    if (!isAllowedAct4Room(lvl, r, allowL108Bridge)) return false
    if (!allowL108Bridge && lvl === 107 && y < L107_A4G1_SAFE_MIN_Y) return false
    return opts.allowRoom === undefined || opts.allowRoom(r)
  }
  const bucketSz = opts.bucketSize !== undefined ? opts.bucketSize : 16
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
    if (!allowedLevels.has(plr.areaId)) return opts.stopWhen()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return false
    visited.add(bucketKey(plr.x, plr.y, bucketSz))

    if (plr.areaId !== 103) {
      maintainCombatVitals(driver, plr.areaId, endFrame)
      if (opts.engageBlockingMonsters !== false && driver.frame < endFrame) {
        const losGrid = readLoadedCollisionGrid(driver.adapter)
        const engageRadius = 15
        const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === plr.areaId &&
            m.isHostile &&
            !m.isDead &&
            distSq(plr.x, plr.y, m.x, m.y) <= engageRadius * engageRadius &&
            (distSq(plr.x, plr.y, m.x, m.y) <= 6 * 6 ||
              hasClearLine(losGrid, plr.x, plr.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
        )
        if (nearbyHostile && plr.mana >= 24) {
          kiteAndEngageAct4(driver, plr.areaId, {
            searchRadius: engageRadius + 3,
            primarySkillId: opts.primarySkillId,
            maxFrames: Math.min(85, Math.max(0, endFrame - driver.frame)),
            stopWhen: opts.stopWhen,
            reserveFrames: 0,
            allowL108Bridge,
          })
          maintainCombatVitals(driver, plr.areaId, endFrame)
          if (opts.stopWhen()) return true
          const pAfterFight = driver.observePlayer()
          if (!allowedLevels.has(pAfterFight.areaId)) return opts.stopWhen()
          if (pAfterFight.hp <= 0 || pAfterFight.animMode === 0 || pAfterFight.animMode === 17) {
            return false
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
        const nLvl = grid.getLevelIdAt(nx, ny)
        if (nLvl === null || !allowedLevels.has(nLvl)) continue
        if (!allowPt(nx, ny, nLvl)) continue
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

    const goal = bestFrontier ?? bestUnvisited
    if (goal === null) {
      if (visited.size > 1) {
        visited.clear()
        visited.add(bucketKey(plr.x, plr.y, bucketSz))
        if (driver.stepFrames(1) <= 0) break
        continue
      }
      break
    }

    const walkStop =
      levelId !== 103 && opts.engageBlockingMonsters !== false
        ? () => {
            if (opts.stopWhen()) return true
            const pWalk = driver.observePlayer()
            if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
            const wGrid = readLoadedCollisionGrid(driver.adapter)
            const stopRad = 13
            return (
              pWalk.mana >= 24 &&
              readActiveUnits(driver.adapter).monsters.some(
                (m) =>
                  m.levelId === pWalk.areaId &&
                  m.isHostile &&
                  !m.isDead &&
                  distSq(pWalk.x, pWalk.y, m.x, m.y) <= stopRad * stopRad &&
                  hasClearLine(wGrid, pWalk.x, pWalk.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
              )
            )
          }
        : opts.stopWhen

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
      if (driver.frame > frameBeforeWalk + 2) {
        stalls++
        visited.add(bucketKey(goal.x, goal.y, bucketSz))
        if (stalls >= 8) break
      } else {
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
  const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  if (warpRoom === undefined) return false

  const wx = warpRoom.subX + (warpRoom.subW >> 1)
  const wy = warpRoom.subY + (warpRoom.subH >> 1)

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

  if (isWarpReachable()) return true

  navigateSameLevelFrontier(driver, curLvl, { x: wx, y: wy }, {
    stopWhen: isWarpReachable,
    maxFrames: Math.max(0, endFrame - driver.frame),
    engageBlockingMonsters: true,
    primarySkillId: opts.primarySkillId,
  })

  return isWarpReachable()
}

/**
 * Walk cleanly inside `L103` Pandemonium Fortress to a fixed landmark (Tyrael, Cain, WP, Stairs).
 */
function walkToFortressLandmark(
  driver: BotDriver,
  landmark: ObservedPoint,
  opts: {
    readonly stopWhen?: (() => boolean) | undefined
    readonly maxFrames?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): void {
  if (driver.currentAreaId !== 103) return
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 260
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + maxFrames)
  if (opts.stopWhen !== undefined && opts.stopWhen()) return
  if (driver.frame < endFrame) {
    driver.walkTo(landmark.x, landmark.y, {
      arrivalRadius: 6,
      maxFrames: Math.max(0, endFrame - driver.frame),
      allowedLevelIds: new Set<number>([103]),
      stopWhen: opts.stopWhen,
    })
  }
}

/**
 * Navigate deterministically within Act 4 (`L103..L107`) using unlocked waypoints when shorter
 * and `ACT4_LEVEL_GRAPH` outdoor/warp edges otherwise.
 */
function navigateAct4ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
    readonly preferDirectWalk?: boolean | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 1600
  const forbidden = target !== 108 ? new Set<number>([108]) : undefined
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct waypoint jump when currently on an Act 4 waypoint level and destination WP is unlocked.
  if (
    opts.preferDirectWalk !== true &&
    ACT4_WAYPOINT_LEVEL_SET.has(driver.currentAreaId) &&
    ACT4_WAYPOINT_LEVEL_SET.has(target) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    if (driver.currentAreaId === 103) {
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200, reserve),
        reserveFrames: reserve,
      })
    }
    const jumped = driver.useWaypoint(target, {
      maxFrames: capBudget(driver, Math.max(stepCap, 400), reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === target) return true
  }

  const directPath = findAct4LevelPath(driver.currentAreaId, target, forbidden)
  let chosenPath = directPath
  if (opts.preferDirectWalk !== true && ACT4_WAYPOINT_LEVEL_SET.has(driver.currentAreaId)) {
    let bestWp: number | null = null
    let bestLen = directPath !== null ? directPath.length : Number.MAX_SAFE_INTEGER
    for (let i = 0; i < ACT4_WAYPOINT_CANDIDATES.length; i++) {
      const wpArea = ACT4_WAYPOINT_CANDIDATES[i]!
      if (wpArea === driver.currentAreaId) continue
      if (!isPlayerWaypointUnlocked(driver.adapter, wpArea)) continue
      const tail = findAct4LevelPath(wpArea, target, forbidden)
      if (tail !== null && tail.length + 1 < bestLen) {
        bestLen = tail.length + 1
        bestWp = wpArea
        chosenPath = tail
      }
    }
    if (bestWp !== null && budgetLeft(driver, reserve) > 0) {
      if (driver.currentAreaId === 103) {
        walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
          maxFrames: capBudget(driver, 200, reserve),
          reserveFrames: reserve,
        })
      }
      const jumped = driver.useWaypoint(bestWp, {
        maxFrames: capBudget(driver, Math.max(stepCap, 400), reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (!jumped) {
        chosenPath = findAct4LevelPath(driver.currentAreaId, target, forbidden)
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
      const startArea = driver.currentAreaId
      if (startArea === 107 && edge.to === 108) {
        // Cross `LvlPrest 856` (`Bridge1..4.ds1`) north from River of Flame into Chaos Sanctuary.
        const bridgeTarget: ObservedPoint = { x: 7794, y: 5555 }
        navigateAct4ChaosPath(driver, bridgeTarget, {
          allowedLevelIds: new Set<number>([107, 108]),
          stopWhen: () =>
            driver.currentAreaId === 108 && driver.observePlayer().y <= 5575,
          maxFrames: capBudget(driver, Math.min(edgeBudget, 3200), reserve),
          primarySkillId: opts.primarySkillId,
          allowL108Bridge: true,
          visitedLevels: visited,
        })
        moved = driver.currentAreaId === 108
      } else if (startArea === 108 && edge.to === 107) {
        const southTarget: ObservedPoint = { x: 7803, y: 5915 }
        navigateAct4ChaosPath(driver, southTarget, {
          allowedLevelIds: new Set<number>([107, 108]),
          stopWhen: () =>
            driver.currentAreaId === 107 && driver.observePlayer().y >= 5885,
          maxFrames: capBudget(driver, Math.min(edgeBudget, 1400), reserve),
          primarySkillId: opts.primarySkillId,
          allowL108Bridge: true,
          visitedLevels: visited,
        })
        moved = driver.currentAreaId === 107
      } else {
        if (driver.currentAreaId === 103 && edge.to === 104) {
          walkToFortressLandmark(driver, L103_LANDMARKS.EAST_STAIRS, {
            maxFrames: capBudget(driver, 240, reserve),
            reserveFrames: reserve,
          })
        }
        moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
          maxFrames: capBudget(driver, Math.min(edgeBudget, 900), reserve),
          penetrateSubtiles: 12,
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
        // If Act 4 mesa cliffs required detouring to reach the shared border, advance frontier toward
        // the adjacent level's center and retry the crossing once.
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
            const curLvl = driver.currentAreaId
            navigateSameLevelFrontier(driver, curLvl, destCenter, {
              stopWhen: () => driver.currentAreaId === edge.to,
              maxFrames: capBudget(driver, Math.min(450, edgeBudget), reserve),
              engageBlockingMonsters: true,
              primarySkillId: opts.primarySkillId,
            })
          }
          if (driver.currentAreaId !== edge.to && budgetLeft(driver, reserve) > 40) {
            moved = driver.navigateToAdjacentOutdoorLevel(edge.to, {
              maxFrames: capBudget(driver, Math.min(600, edgeBudget), reserve),
              penetrateSubtiles: 12,
              engageBlockingMonsters: true,
              primarySkillId: opts.primarySkillId,
            })
          } else {
            moved = driver.currentAreaId === edge.to
          }
        }
      }
    } else {
      const reachable = navigateToWarpReachable(driver, edge.to, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: Math.max(0, edgeBudget - 250),
      })
      if (reachable && budgetLeft(driver, reserve) > 15) {
        moved = driver.enterWarp(
          { destLevelId: edge.to },
          { maxFrames: capBudget(driver, 350, reserve) },
        )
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
 * Return cleanly to `L103` Pandemonium Fortress via existing Town Portal, inventory `tsc`/`tbk`,
 * nearby waypoint (`L106`/`L107`), or walking back along `ACT4_LEVEL_GRAPH`.
 */
function returnToPandemoniumFortress(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === 103) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // 1. Existing town portal in current level.
  const existingTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 103,
  )
  if (existingTp !== undefined) {
    const ok = driver.enterPortal(existingTp.unitId, {
      maxFrames: capBudget(driver, 220, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (ok && driver.currentAreaId === 103) return true
  }

  // 2. Inventory Town Portal scroll (`tsc`) or tome (`tbk`).
  if (driver.currentAreaId !== 103 && budgetLeft(driver, reserve) > 30) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpItem !== undefined) {
      if (driver.useInventoryItem(tpItem.unitId)) {
        safeStepFrames(
          driver,
          14,
          () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 103,
            ),
          reserve,
        )
        const spawnedTp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 103,
        )
        if (spawnedTp !== undefined && budgetLeft(driver, reserve) > 10) {
          const entered = driver.enterPortal(spawnedTp.unitId, {
            maxFrames: capBudget(driver, 220, reserve),
          })
          recordVisitedLevel(visited, driver.currentAreaId)
          if (entered && driver.currentAreaId === 103) return true
        }
      }
    }
  }

  // 3. Fallback: if in L105 and L106 WP is unlocked, step north to L106 WP -> L103 (much faster
  //    than trekking back across L104 Outer Steppes).
  if (driver.currentAreaId === 105 && isPlayerWaypointUnlocked(driver.adapter, 106)) {
    const reached106 = navigateAct4ToLevel(driver, 106, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 700,
    })
    if (reached106 && driver.observePlayer().areaId === 106 && budgetLeft(driver, reserve) > 30) {
      const wpRoom = readGeneratedLevelRooms(driver.adapter, 106).find(
        (r) => r.levelPresetId === ACT4_LVL_PREST_IDS.MESA_WARP,
      )
      if (wpRoom !== undefined) {
        const wpCenter = { x: wpRoom.subX + (wpRoom.subW >> 1), y: wpRoom.subY + (wpRoom.subH >> 1) }
        navigateSameLevelFrontier(driver, 106, wpCenter, {
          stopWhen: () =>
            readActiveUnits(driver.adapter).objects.some(
              (o) =>
                o.levelId === 106 &&
                o.isWaypoint &&
                chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, o.x, o.y) <= 18,
            ),
          maxFrames: capBudget(driver, 500, reserve),
          engageBlockingMonsters: true,
          primarySkillId: opts.primarySkillId,
        })
      }
      const jumped = driver.useWaypoint(103, { maxFrames: capBudget(driver, 300, reserve) })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (jumped && driver.observePlayer().areaId === 103) return true
    }
  }

  // 4. General fallback: waypoint / walk back along `ACT4_LEVEL_GRAPH`.
  return navigateAct4ToLevel(driver, 103, visited, {
    primarySkillId: opts.primarySkillId,
    reserveFrames: reserve,
    stepMaxFrames: 800,
  })
}

/**
 * Deterministically build spatially distributed patrol targets across a level's allowed `Room2`s
 * so multi-seed sweeps traverse the full area (activating all 3 `MONREG` pools + champion/unique
 * packs such as `360:megademon1` in `L104`).
 */
function buildAct4PatrolTargets(
  driver: BotDriver,
  levelId: number,
  targetCount: number,
): readonly ObservedPoint[] {
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId).filter((r) =>
    isAllowedAct4Room(levelId, r),
  )
  if (rooms2.length === 0) return []

  // Group into coarse 80x80 macro cells and pick their centers ordered from nearest to farthest
  // serpentine so the bot smoothly sweeps the whole map without thrashing back and forth.
  const buckets = new Map<string, { sx: number; sy: number; n: number; bx: number; by: number }>()
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    const cx = r.subX + (r.subW >> 1)
    const cy = r.subY + (r.subH >> 1)
    const bx = Math.floor(cx / 80)
    const by = Math.floor(cy / 80)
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
  // Greedy nearest-neighbor deterministic tour starting from the player's current position.
  const plr = driver.observePlayer()
  const ordered: ObservedPoint[] = []
  const used = new Set<number>()
  let curX = plr.x
  let curY = plr.y
  while (ordered.length < cells.length) {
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

  if (ordered.length <= targetCount) return ordered
  const out: ObservedPoint[] = []
  const stride = ordered.length / Math.max(1, targetCount)
  for (let i = 0; i < targetCount; i++) {
    out.push(ordered[Math.min(ordered.length - 1, Math.floor(i * stride))]!)
  }
  return out
}

/**
 * Explore and clear an Act 4 combat level (`L104..L107`), rotating skills and tracking all
 * `expectedMonsters` observed in `t1` while strictly respecting `L107`'s `L108`-bridge guard.
 */
function sweepAct4CombatLevel(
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
  const patrolTargets = buildAct4PatrolTargets(driver, levelId, Math.max(roomsPerLevel, 6))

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
    const pt = patrolTargets.length > 0 ? patrolTargets[r % patrolTargets.length]! : undefined

    if (pt !== undefined) {
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, pt.x, pt.y) > 18) {
        navigateSameLevelFrontier(driver, levelId, pt, {
          stopWhen: () => {
            recordSeen()
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 22
          },
          maxFrames: Math.min(Math.floor(perStepBudget * 0.65), Math.max(0, levelEndFrame - driver.frame)),
          engageBlockingMonsters: true,
          primarySkillId: chosenSkill,
        })
      }
    }

    const fightRem = Math.max(0, levelEndFrame - driver.frame)
    if (fightRem > 15) {
      maintainCombatVitals(driver, levelId, levelEndFrame)
      if (chosenSkill !== undefined && chosenHand !== undefined) {
        safeSelectSkill(driver, chosenHand, chosenSkill)
      }
      kiteAndEngageAct4(driver, levelId, {
        searchRadius: 20,
        primarySkillId: chosenSkill,
        anchor: pt,
        maxFrames: Math.min(
          Math.max(120, Math.floor(perStepBudget * 0.45)),
          Math.max(0, levelEndFrame - driver.frame),
        ),
        reserveFrames: 0,
      })
      maintainCombatVitals(driver, levelId, levelEndFrame)
      recordSeen()
    }
  }

  // If any expected monster (e.g. `umon`-only `360:megademon1` in `L104`) has not yet been
  // encountered and budget remains, continue sweeping unvisited rooms across the level.
  if (
    expectedMonsters.length > 0 &&
    seenExpected.size < expectedMonsters.length &&
    driver.frame + 40 < levelEndFrame
  ) {
    const exploredRoomPtrs = new Set<number>()
    const markCurrentRoom = (): void => {
      const p = driver.observePlayer()
      const rm = findRoomAt(readGeneratedLevelRooms(driver.adapter, levelId), p.x, p.y)
      if (rm !== undefined) exploredRoomPtrs.add(rm.roomExPtr)
    }
    markCurrentRoom()
    navigateSameLevelFrontier(
      driver,
      levelId,
      () => {
        const p = driver.observePlayer()
        return { x: p.x, y: p.y }
      },
      {
        stopWhen: () => {
          recordSeen()
          markCurrentRoom()
          return seenExpected.size >= expectedMonsters.length
        },
        maxFrames: Math.max(0, levelEndFrame - driver.frame),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
        preferNearest: true,
        isUnexploredRoom: (rm) => !rm.isPopulated && !exploredRoomPtrs.has(rm.roomExPtr),
      },
    )
  }
}

/**
 * Goal: `visit-and-clear-levels` for Act 4 Normal (`L103..L107`).
 */
function runAct4VisitAndClearLevels(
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
    if (driver.currentAreaId === 103) {
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200),
      })
    }
    const jumped = driver.useWaypoint(params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 450),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) {
      notes.push(`waypoint-jump-failed:${String(params.startWaypointAreaId)}`)
    }
  }

  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 5
  const reserveForTownReturn = params.returnToTown === true ? 260 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 103)
  const navTargets = combatTargets.length > 0 ? combatTargets : cell.targetLevels

  for (let i = 0; i < navTargets.length && budgetLeft(driver, reserveForTownReturn) > 20; i++) {
    const targetLvl = navTargets[i]!
    const levelsRemaining = navTargets.length - i
    const arrived = navigateAct4ToLevel(driver, targetLvl, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTownReturn,
      stepMaxFrames: Math.min(1600, budgetLeft(driver, reserveForTownReturn)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== targetLvl) {
      notes.push(`level-not-reached:${String(targetLvl)}`)
      continue
    }

    if (targetLvl === 103) continue

    const isLastLevel = i === navTargets.length - 1
    const perLevelBudget = Math.floor(
      budgetLeft(driver, reserveForTownReturn) / Math.max(1, levelsRemaining),
    )
    const levelEndFrame = Math.min(
      driver.maxFrames - reserveForTownReturn,
      driver.frame + (isLastLevel ? perLevelBudget : Math.min(perLevelBudget, 700)),
    )

    sweepAct4CombatLevel(
      driver,
      targetLvl,
      roomsPerLevel,
      skillPlan,
      levelEndFrame,
      cell.expectedMonsters,
    )
  }

  if (params.returnToTown === true && driver.currentAreaId !== 103) {
    const back = returnToPandemoniumFortress(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: FINAL_CHECKPOINT_RESERVE_FRAMES,
    })
    if (!back) {
      notes.push('return-to-town-incomplete')
    }
  }
}

/** Compute the center point of all `Room2`s in `levelId` matching `presetIds`. */
function findPresetClusterCenter(
  driver: BotDriver,
  levelId: number,
  presetIds: readonly number[],
): ObservedPoint | null {
  const presetSet = new Set<number>(presetIds)
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId).filter(
    (r) => r.levelPresetId !== null && presetSet.has(r.levelPresetId),
  )
  if (rooms.length === 0) return null
  let minX = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (r.subX < minX) minX = r.subX
    if (r.subX + r.subW > maxX) maxX = r.subX + r.subW
    if (r.subY < minY) minY = r.subY
    if (r.subY + r.subH > maxY) maxY = r.subY + r.subH
  }
  return { x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 }
}

/**
 * Talk briefly to Jamella (`405`) in `L103` Pandemonium Fortress to restore 100% HP & Mana
 * for free (`C2S 0x13 -> 0x2F -> 0x30`).
 */
function healAtJamellaInFortress(driver: BotDriver, reserveFrames: number): boolean {
  if (driver.currentAreaId !== 103 || budgetLeft(driver, reserveFrames) < 40) return false
  // Cross via the wide-open central fortress promenade (`y=5040`) to avoid the narrow 1-tile
  // squeeze between Obj 408 (`5055,5047`) and the southern railing (`y=5050`).
  driver.walkTo(5068, 5040, {
    arrivalRadius: 4,
    maxFrames: capBudget(driver, 120, reserveFrames),
    allowedLevelIds: new Set<number>([103]),
    engageBlockingMonsters: false,
  })
  driver.walkTo(5082, 5048, {
    arrivalRadius: 4,
    maxFrames: capBudget(driver, 120, reserveFrames),
    allowedLevelIds: new Set<number>([103]),
    engageBlockingMonsters: false,
  })
  const res = interactWithNpcService(driver, ACT4_NPC_AND_BOSS_IDS.JAMELLA, {
    maxFrames: capBudget(driver, 180, reserveFrames),
  })
  safeStepFrames(driver, 3, undefined, reserveFrames)
  return res.ok
}

/**
 * Use an inventory Town Portal (`tsc`/`tbk`) to visit Jamella (`405`) in `L103` for a free 100%
 * HP/Mana refill, then return through the same Town Portal back into `returnAreaId`.
 */
function refillAtJamellaViaTownPortal(
  driver: BotDriver,
  returnAreaId: number,
  visited: number[],
  reserveFrames: number,
): boolean {
  if (driver.currentAreaId !== returnAreaId || budgetLeft(driver, reserveFrames) < 300) {
    return false
  }
  const inv = readPlayerInventoryItems(driver.adapter)
  const tpItem = inv.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
  if (tpItem === undefined) return false

  if (!driver.useInventoryItem(tpItem.unitId)) return false
  safeStepFrames(
    driver,
    20,
    () =>
      readActiveUnits(driver.adapter).objects.some(
        (o) =>
          o.isPortal &&
          o.levelId === returnAreaId &&
          o.portalDestLevelId === 103 &&
          o.animMode === 2,
      ),
    reserveFrames,
  )
  const outTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === returnAreaId && o.portalDestLevelId === 103,
  )
  if (outTp === undefined) return false
  const toTown = driver.enterPortal(outTp.unitId, {
    maxFrames: capBudget(driver, 200, reserveFrames),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  if (!toTown || driver.currentAreaId !== 103) return false

  healAtJamellaInFortress(driver, reserveFrames)

  // Return cleanly via the central promenade (`y=5040`) back to the Town Portal pad.
  driver.walkTo(5068, 5040, {
    arrivalRadius: 4,
    maxFrames: capBudget(driver, 120, reserveFrames),
    allowedLevelIds: new Set<number>([103]),
    engageBlockingMonsters: false,
  })
  const findBackTp = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.isPortal && o.levelId === 103 && o.portalDestLevelId === returnAreaId,
    )
  let backTp = findBackTp()
  if (backTp === undefined) {
    driver.walkTo(5048, 5043, {
      arrivalRadius: 4,
      maxFrames: capBudget(driver, 120, reserveFrames),
      allowedLevelIds: new Set<number>([103]),
      engageBlockingMonsters: false,
    })
    backTp = findBackTp()
  }
  if (backTp === undefined) return false
  const cdMs = driver.observePlayer().portalCooldownRemainingMs
  if (cdMs > 0) {
    safeStepFrames(driver, Math.ceil(cdMs / 40) + 2, undefined, reserveFrames)
  }
  const returned = driver.enterPortal(backTp.unitId, {
    maxFrames: capBudget(driver, 240, reserveFrames),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  return returned && driver.currentAreaId === returnAreaId
}

/**
 * Goal: `quest-a4q1-fallen-angel` (`A4Q1` The Fallen Angel — all 3 milestones):
 * 1. Enter `L105` Plains of Despair (via `L106` WP -> south outdoor crossing, or `L103 -> L104 -> L105`).
 * 2. Navigate to `LvlPrest 822` (`Mid08X08Izual.ds1`), kill `256:izual` (`w25 |= 0x2002`).
 * 3. Wait for `406:izualghost` (`0x196`) spawn via 3-tick quest timer -> checkpoint `C2S 0x40` ->
 *    talk to `406:izualghost` with scroll `0x2A3` (`w25 |= 0x0020`) -> checkpoint `C2S 0x40` BEFORE Tyrael!
 * 4. Return to `L103` Pandemonium Fortress -> talk to Tyrael (`367` / `0x16F`) with scroll `0x2A4`
 *    (`+2` skill points & `w25 |= 0x0001`).
 */
function runQuestA4Q1FallenAngel(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const reserveForTurnIn = params.claimReward !== false ? 520 : FINAL_CHECKPOINT_RESERVE_FRAMES

  if (params.startWaypointAreaId !== undefined && driver.currentAreaId !== params.startWaypointAreaId) {
    if (driver.currentAreaId === 103) {
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200, reserveForTurnIn),
        reserveFrames: reserveForTurnIn,
      })
    }
    driver.useWaypoint(params.startWaypointAreaId, {
      maxFrames: capBudget(driver, 420, reserveForTurnIn),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  // Navigate to L105 Plains of Despair.
  if (driver.currentAreaId !== 105) {
    const arrived = navigateAct4ToLevel(driver, 105, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: Math.min(1800, budgetLeft(driver, reserveForTurnIn)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== 105) {
      notes.push('a4q1-failed-reach-l105')
      return
    }
  }

  const findLivingIzual = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 105 && m.classId === ACT4_NPC_AND_BOSS_IDS.IZUAL && !m.isDead,
    )

  const findIzualGhost = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).npcs.find(
      (n) => n.levelId === 105 && n.classId === ACT4_NPC_AND_BOSS_IDS.IZUAL_GHOST && !n.isDead,
    )

  const isIzualKilled = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 25) & 0x0002) !== 0 || findIzualGhost() !== undefined

  // Step 1: Locate Izual's platform (`LvlPrest 822`) in L105 and approach until Izual loads.
  const izualCenter =
    findPresetClusterCenter(driver, 105, [ACT4_LVL_PREST_IDS.IZUAL_PLATFORM]) ??
    (() => {
      const p = driver.observePlayer()
      return { x: p.x, y: p.y }
    })()

  if (!isIzualKilled() && findLivingIzual() === undefined && budgetLeft(driver, reserveForTurnIn) > 40) {
    navigateSameLevelFrontier(driver, 105, izualCenter, {
      stopWhen: () => {
        if (isIzualKilled()) return true
        const iz = findLivingIzual()
        if (iz === undefined) return false
        const p = driver.observePlayer()
        return distSq(p.x, p.y, iz.x, iz.y) <= 22 * 22
      },
      maxFrames: capBudget(driver, 1600, reserveForTurnIn),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
  }

  // Step 2: Fight and kill Izual (`256`) using hit-and-kite Frozen Orb (+ 1 free Jamella TP refill
  // when mana runs low so Izual's 11,946 HP dies rapidly well inside frame budget).
  const reserveForPostKill = params.claimReward !== false ? 850 : FINAL_CHECKPOINT_RESERVE_FRAMES
  let usedTownRefill = false
  let fightRounds = 0
  while (
    !isIzualKilled() &&
    fightRounds < 120 &&
    budgetLeft(driver, reserveForPostKill) > 30
  ) {
    fightRounds++
    maintainCombatVitals(driver, 105, driver.maxFrames - reserveForPostKill)
    const pCheck = driver.observePlayer()
    if (pCheck.hp <= 0 || pCheck.animMode === 0 || pCheck.animMode === 17) break

    const iz = findLivingIzual()
    if (
      !usedTownRefill &&
      iz !== undefined &&
      iz.hp > 1800 &&
      (pCheck.mana < 40 || pCheck.hp * 100 < pCheck.maxHp * 45)
    ) {
      usedTownRefill = true
      if (refillAtJamellaViaTownPortal(driver, 105, visited, reserveForPostKill)) {
        notes.push('a4q1-jamella-refill')
        continue
      }
    }

    if (iz === undefined) {
      navigateSameLevelFrontier(driver, 105, izualCenter, {
        stopWhen: () => isIzualKilled() || findLivingIzual() !== undefined,
        maxFrames: capBudget(driver, 240, reserveForPostKill),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
      })
      continue
    }

    kiteAndEngageAct4(driver, 105, {
      searchRadius: 28,
      priorityClassIds: [ACT4_NPC_AND_BOSS_IDS.IZUAL],
      primarySkillId: 64,
      anchor: { x: iz.x, y: iz.y },
      maxFrames: capBudget(driver, 280, reserveForPostKill),
      stopWhen: () => {
        if (isIzualKilled()) return true
        const pMid = driver.observePlayer()
        const curIz = findLivingIzual()
        return (
          !usedTownRefill &&
          curIz !== undefined &&
          curIz.hp > 1800 &&
          (pMid.mana < 35 || pMid.hp * 100 < pMid.maxHp * 40)
        )
      },
      reserveFrames: reserveForPostKill,
    })
    maintainCombatVitals(driver, 105, driver.maxFrames - reserveForPostKill)
  }

  // Wait for 3-second (`3 * 25 = 75` frame) quest timer (`ACT4Q1_TimerSpawnIzualSpirit_6FCDA960`)
  // to spawn `406:izualghost`, staying safe if any stragglers wander nearby.
  const ghostWaitEnd = Math.min(driver.maxFrames - 450, driver.frame + 120)
  while (findIzualGhost() === undefined && driver.frame < ghostWaitEnd) {
    const pWait = driver.observePlayer()
    if (pWait.hp <= 0 || pWait.animMode === 0 || pWait.animMode === 17) break
    maintainCombatVitals(driver, 105, ghostWaitEnd)
    if (safeStepFrames(driver, Math.min(10, ghostWaitEnd - driver.frame), () => findIzualGhost() !== undefined, 400) <= 0) {
      break
    }
  }
  safeCheckpointQuestLog(driver, state)

  if ((readPlayerQuestWord(driver.adapter, 25) & 0x2002) === 0x2002) {
    notes.push('a4q1-izual-killed')
  } else {
    notes.push(`a4q1-izual-incomplete:w25=0x${readPlayerQuestWord(driver.adapter, 25).toString(16)}`)
  }

  // Step 3: Clear immediate monsters around Izual's Spirit if needed, then talk to `406:izualghost`
  // (`scrollId = 0x2A3`) to set `word[25] |= 0x0020`, and checkpoint BEFORE returning to Tyrael!
  const ghost = findIzualGhost()
  if (ghost !== undefined && budgetLeft(driver, 300) > 20) {
    const plrNearGhost = driver.observePlayer()
    if (distSq(plrNearGhost.x, plrNearGhost.y, ghost.x, ghost.y) > 8 * 8) {
      driver.walkTo(ghost.x, ghost.y, {
        arrivalRadius: 4,
        maxFrames: capBudget(driver, 160, 260),
        allowedLevelIds: new Set<number>([105]),
      })
    }
    const ghostTalk = interactWithNpcService(driver, ACT4_NPC_AND_BOSS_IDS.IZUAL_GHOST, {
      scrollIds: [ACT4_QUEST_SCROLL_IDS.A4Q1_IZUAL_GHOST],
      maxFrames: capBudget(driver, 220, 220),
    })
    safeStepFrames(driver, 4, undefined, 200)
    // CRITICAL: Checkpoint quest log NOW while `word[25] & 0x0020` is set (Tyrael `0x2A4` calls
    // `QUESTRECORD_ClearQuestStateBits2To11` and clears bit 5!).
    safeCheckpointQuestLog(driver, state)
    if (ghostTalk.ok && (readPlayerQuestWord(driver.adapter, 25) & 0x0020) !== 0) {
      notes.push('a4q1-ghost-talked')
    } else {
      notes.push(`a4q1-ghost-incomplete:w25=0x${readPlayerQuestWord(driver.adapter, 25).toString(16)}`)
    }
  } else {
    notes.push('a4q1-ghost-not-found')
  }

  // Step 4: Return to `L103` Pandemonium Fortress and claim Tyrael's `+2` skill points (`0x2A4`).
  if (params.claimReward !== false && budgetLeft(driver) > 30) {
    const returned = returnToPandemoniumFortress(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 120,
    })
    if (returned && driver.observePlayer().areaId === 103 && budgetLeft(driver) > 20) {
      walkToFortressLandmark(driver, L103_LANDMARKS.TYRAEL, {
        maxFrames: capBudget(driver, 180),
      })
      const tyraelTalk = interactWithNpcService(driver, ACT4_NPC_AND_BOSS_IDS.TYRAEL, {
        scrollIds: [ACT4_QUEST_SCROLL_IDS.A4Q1_TYRAEL_REWARD],
        maxFrames: capBudget(driver, 220),
      })
      safeStepFrames(driver, 4)
      safeCheckpointQuestLog(driver, state)
      if (tyraelTalk.ok && (readPlayerQuestWord(driver.adapter, 25) & 0x0001) !== 0) {
        notes.push('a4q1-tyrael-rewarded')
      } else {
        notes.push(`a4q1-tyrael-incomplete:w25=0x${readPlayerQuestWord(driver.adapter, 25).toString(16)}`)
      }
    } else {
      notes.push('a4q1-failed-return-l103')
    }
  }
}

/**
 * Goal: `quest-a4q2-hells-forge` (`A4Q2` Hell's Forge — all 4 milestones):
 * 1. Jump via `L103` WP to `L107` River of Flame (strictly staying south of `LvlPrest 856`).
 * 2. Navigate to `LvlPrest 853`/`854` (`ForgeW.ds1`/`ForgeE.ds1`), kill `409:hephasto` (`SU#41`),
 *    and pick up dropped `hfh` (Hellforge Hammer).
 * 3. Operate `Obj 376` Hellforge once (`C2S 0x13`) to place `mss` (Mephisto's Soulstone) -> wait
 *    for `Obj 376` mode `0 -> 1 -> 2`.
 * 4. Equip `hfh` in `bodyLoc 4` via `equipQuestWeaponAndOperateObject` and send `3x C2S 0x13` ->
 *    triggers `S2C 0x89 0x0E`, deletes `hfh`, sets `w27 & 0x2002`, and wait ~120 frames for all 4
 *    gem waves + Expansion rune drop -> checkpoint `C2S 0x40`!
 * 5. Return to `L103` Pandemonium Fortress -> talk to Deckard Cain (`246` / `0xF6`) with scroll
 *    `0x2A8` (`w27 & 0x0001`).
 */
function runQuestA4Q2HellsForge(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const reserveForTurnIn = params.claimReward !== false ? 420 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Step 1: Travel from L103 to L107 River of Flame via waypoint.
  const wpTarget = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 107
  if (driver.currentAreaId !== wpTarget) {
    if (driver.currentAreaId === 103) {
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200, reserveForTurnIn),
        reserveFrames: reserveForTurnIn,
      })
    }
    driver.useWaypoint(wpTarget, {
      maxFrames: capBudget(driver, 420, reserveForTurnIn),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  if (driver.currentAreaId !== 107) {
    const arrived = navigateAct4ToLevel(driver, 107, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: Math.min(1800, budgetLeft(driver, reserveForTurnIn)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== 107) {
      notes.push('a4q2-failed-reach-l107')
      return
    }
  }

  const findHellforge = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 107 && o.classId === ACT4_QUEST_OBJECT_IDS.HELLFORGE,
    )

  const findLivingHephasto = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 107 && m.classId === ACT4_NPC_AND_BOSS_IDS.HEPHASTO && !m.isDead,
    )

  const hasHammerInInvOrEquipped = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some(
      (it) => (it.isInventory || it.isEquipped) && it.code.trim() === 'hfh',
    )

  const findGroundHammer = () =>
    readActiveUnits(driver.adapter).groundItems.find(
      (g) => g.levelId === 107 && g.code.trim() === 'hfh',
    )

  const forgeCenter =
    findPresetClusterCenter(driver, 107, [
      ACT4_LVL_PREST_IDS.LAVA_FORGE_W,
      ACT4_LVL_PREST_IDS.LAVA_FORGE_E,
    ]) ??
    (() => {
      const p = driver.observePlayer()
      return { x: p.x, y: p.y }
    })()

  // Step 2: Navigate to the Hellforge room (`LvlPrest 853`/`854`), staying south of `LvlPrest 856`.
  if (
    findHellforge() === undefined &&
    findLivingHephasto() === undefined &&
    budgetLeft(driver, reserveForTurnIn) > 40
  ) {
    navigateSameLevelFrontier(driver, 107, forgeCenter, {
      stopWhen: () => {
        const forge = findHellforge()
        const heph = findLivingHephasto()
        const p = driver.observePlayer()
        if (heph !== undefined && distSq(p.x, p.y, heph.x, heph.y) <= 20 * 20) return true
        if (forge !== undefined && distSq(p.x, p.y, forge.x, forge.y) <= 22 * 22) return true
        return false
      },
      maxFrames: capBudget(driver, 1800, reserveForTurnIn),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
  }

  // If HP or Mana dropped low on the approach to Hellforge, take a quick free Jamella heal via
  // the nearby L107 Waypoint (preserving our `tsc` for fast post-smash return to Cain!).
  const pBeforeForge = driver.observePlayer()
  if (
    pBeforeForge.hp > 0 &&
    (pBeforeForge.hp * 100 < pBeforeForge.maxHp * 55 || pBeforeForge.mana < 110) &&
    budgetLeft(driver, reserveForTurnIn) > 500
  ) {
    const jumpedTown = driver.useWaypoint(103, {
      maxFrames: capBudget(driver, 260, reserveForTurnIn),
    })
    if (jumpedTown && driver.observePlayer().areaId === 103) {
      healAtJamellaInFortress(driver, reserveForTurnIn)
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200, reserveForTurnIn),
        reserveFrames: reserveForTurnIn,
      })
      driver.useWaypoint(107, {
        maxFrames: capBudget(driver, 260, reserveForTurnIn),
      })
      notes.push('a4q2-jamella-refill-via-wp')
      navigateSameLevelFrontier(driver, 107, forgeCenter, {
        stopWhen: () => {
          const forge = findHellforge()
          const heph = findLivingHephasto()
          const p = driver.observePlayer()
          if (heph !== undefined && distSq(p.x, p.y, heph.x, heph.y) <= 20 * 20) return true
          if (forge !== undefined && distSq(p.x, p.y, forge.x, forge.y) <= 22 * 22) return true
          return false
        },
        maxFrames: capBudget(driver, 900, reserveForTurnIn),
        engageBlockingMonsters: true,
        primarySkillId: skillPlan.primarySkillId,
      })
    }
  }

  // Step 3: Kill Hephasto (`409`) and nearby monsters around the Hellforge with hit-and-kite.
  let hephRounds = 0
  while (
    !hasHammerInInvOrEquipped() &&
    findGroundHammer() === undefined &&
    hephRounds < 16 &&
    budgetLeft(driver, reserveForTurnIn) > 40
  ) {
    hephRounds++
    maintainCombatVitals(driver, 107, driver.maxFrames - reserveForTurnIn)
    const pCheck = driver.observePlayer()
    if (pCheck.hp <= 0 || pCheck.animMode === 0 || pCheck.animMode === 17) break

    const heph = findLivingHephasto()
    if (heph === undefined) {
      const forge = findHellforge()
      const anchor = forge !== undefined ? { x: forge.x, y: forge.y } : forgeCenter
      const p = driver.observePlayer()
      if (distSq(p.x, p.y, anchor.x, anchor.y) > 16 * 16) {
        navigateSameLevelFrontier(driver, 107, anchor, {
          stopWhen: () =>
            findLivingHephasto() !== undefined ||
            findGroundHammer() !== undefined ||
            (findHellforge() !== undefined &&
              distSq(driver.observePlayer().x, driver.observePlayer().y, anchor.x, anchor.y) <= 14 * 14),
          maxFrames: capBudget(driver, 280, reserveForTurnIn),
          engageBlockingMonsters: true,
          primarySkillId: skillPlan.primarySkillId,
        })
      } else {
        kiteAndEngageAct4(driver, 107, {
          searchRadius: 24,
          priorityClassIds: [ACT4_NPC_AND_BOSS_IDS.HEPHASTO],
          primarySkillId: skillPlan.primarySkillId,
          anchor,
          maxFrames: capBudget(driver, 160, reserveForTurnIn),
          stopWhen: () => findLivingHephasto() !== undefined || findGroundHammer() !== undefined,
          reserveFrames: reserveForTurnIn,
        })
      }
      continue
    }

    kiteAndEngageAct4(driver, 107, {
      searchRadius: 26,
      priorityClassIds: [ACT4_NPC_AND_BOSS_IDS.HEPHASTO],
      primarySkillId: skillPlan.primarySkillId,
      anchor: { x: heph.x, y: heph.y },
      maxFrames: capBudget(driver, 260, reserveForTurnIn),
      stopWhen: () => findGroundHammer() !== undefined || hasHammerInInvOrEquipped(),
      reserveFrames: reserveForTurnIn,
    })
    maintainCombatVitals(driver, 107, driver.maxFrames - reserveForTurnIn)
  }

  const pAfterHeph = driver.observePlayer()
  if (pAfterHeph.hp <= 0 || pAfterHeph.animMode === 0 || pAfterHeph.animMode === 17) {
    notes.push('a4q2-player-died')
    return
  }

  // Pick up Hellforge Hammer (`hfh`) from ground.
  if (!hasHammerInInvOrEquipped() && budgetLeft(driver, reserveForTurnIn) > 20) {
    safeStepFrames(driver, 8, () => findGroundHammer() !== undefined, reserveForTurnIn)
    if (findGroundHammer() !== undefined) {
      const picked = driver.pickupGroundItem('hfh', {
        maxFrames: capBudget(driver, 220, reserveForTurnIn),
      })
      if (picked || hasHammerInInvOrEquipped()) {
        notes.push('a4q2-hammer-acquired')
      } else {
        notes.push('a4q2-hammer-pickup-failed')
      }
    } else {
      notes.push('a4q2-hammer-not-dropped')
    }
  } else if (hasHammerInInvOrEquipped()) {
    notes.push('a4q2-hammer-acquired')
  }

  // Clear remaining immediate threats near the Hellforge so placement & 3x smash aren't interrupted.
  let forge = findHellforge()
  if (forge === undefined && budgetLeft(driver, reserveForTurnIn) > 40) {
    navigateSameLevelFrontier(driver, 107, forgeCenter, {
      stopWhen: () => findHellforge() !== undefined,
      maxFrames: capBudget(driver, 400, reserveForTurnIn),
      engageBlockingMonsters: true,
      primarySkillId: skillPlan.primarySkillId,
    })
    forge = findHellforge()
  }

  if (forge !== undefined && budgetLeft(driver, reserveForTurnIn) > 40) {
    // Walk close to Hellforge and clear adjacent monsters with hit-and-kite.
    driver.walkTo(forge.x, forge.y, {
      arrivalRadius: 6,
      maxFrames: capBudget(driver, 260, reserveForTurnIn),
      allowedLevelIds: new Set<number>([107]),
      engageBlockingMonsters: false,
      primarySkillId: skillPlan.primarySkillId,
    })
    kiteAndEngageAct4(driver, 107, {
      searchRadius: 16,
      primarySkillId: skillPlan.primarySkillId,
      anchor: { x: forge.x, y: forge.y },
      maxFrames: capBudget(driver, 200, reserveForTurnIn),
      reserveFrames: reserveForTurnIn,
    })
    maintainCombatVitals(driver, 107, driver.maxFrames - reserveForTurnIn)

    // Step 4: Place Mephisto's Soulstone (`mss`) onto `Obj 376` (mode 0 -> 1 -> 2).
    forge = findHellforge()
    if (forge !== undefined && forge.animMode === 0 && budgetLeft(driver, reserveForTurnIn) > 40) {
      driver.walkTo(forge.x, forge.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, 160, reserveForTurnIn),
        allowedLevelIds: new Set<number>([107]),
      })
      const forgeId = forge.unitId
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, forgeId))
      // Objects.txt Obj 376 FrameCnt1=22 -> mode 0 -> 1 immediately, event 1 -> mode 2 after 22 frames.
      safeStepFrames(
        driver,
        40,
        () => {
          const fresh = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === forgeId)
          return fresh !== undefined && fresh.animMode === 2
        },
        reserveForTurnIn,
      )
      const afterPlace = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === forgeId)
      if (afterPlace !== undefined && afterPlace.animMode === 2) {
        notes.push('a4q2-soulstone-placed')
      } else {
        notes.push(`a4q2-soulstone-mode=${String(afterPlace?.animMode ?? -1)}`)
      }
    }

    // Step 5: Equip `hfh` in right arm (`bodyLoc 4`) and 3x operate `Obj 376` (`mode 2 -> 3`).
    forge = findHellforge()
    if (
      forge !== undefined &&
      forge.animMode === 2 &&
      hasHammerInInvOrEquipped() &&
      budgetLeft(driver, reserveForTurnIn) > 60
    ) {
      const smashRes = equipQuestWeaponAndOperateObject(
        driver,
        'hfh',
        ACT4_QUEST_OBJECT_IDS.HELLFORGE,
        3,
        {
          waitFramesBetweenClicks: 10,
          waitForFinalMode: 3,
          restoreOriginalWeapon: true,
          maxFrames: capBudget(driver, 300, reserveForTurnIn),
        },
      )
      // Allow all 4 gem waves (22 + 4*20 = 102 frames) + Expansion rune drop to complete cleanly
      // while actively defending / kiting nearby maggots so we stay alive at the Hellforge!
      const waveDoneFrame = Math.min(driver.maxFrames - 180, driver.frame + 125)
      while (driver.frame < waveDoneFrame) {
        const pWave = driver.observePlayer()
        if (pWave.hp <= 0 || pWave.animMode === 0 || pWave.animMode === 17) break
        maintainCombatVitals(driver, 107, waveDoneFrame)
        const nearThreat = readActiveUnits(driver.adapter).monsters.some(
          (m) =>
            m.levelId === 107 &&
            m.isHostile &&
            !m.isDead &&
            distSq(pWave.x, pWave.y, m.x, m.y) <= 14 * 14,
        )
        if (nearThreat) {
          kiteAndEngageAct4(driver, 107, {
            searchRadius: 16,
            primarySkillId: skillPlan.primarySkillId,
            anchor: { x: forge.x, y: forge.y },
            maxFrames: Math.min(35, Math.max(0, waveDoneFrame - driver.frame)),
            reserveFrames: 0,
          })
        } else {
          if (safeStepFrames(driver, Math.min(10, waveDoneFrame - driver.frame), undefined, 160) <= 0) {
            break
          }
        }
      }
      safeCheckpointQuestLog(driver, state)

      if ((readPlayerQuestWord(driver.adapter, 27) & 0x2002) === 0x2002) {
        notes.push(`a4q2-forge-smashed:clicks=${String(smashRes.clicksSent)}`)
      } else {
        notes.push(
          `a4q2-smash-incomplete:clicks=${String(smashRes.clicksSent)}:w27=0x${readPlayerQuestWord(driver.adapter, 27).toString(16)}`,
        )
      }
    }
  } else {
    notes.push('a4q2-hellforge-not-found')
  }

  // Step 6: Return to `L103` Pandemonium Fortress and talk to Deckard Cain (`246` / `0xF6`) with
  // scroll `0x2A8` to complete `A4Q2` (`w27 & 0x0001`).
  if (params.claimReward !== false && budgetLeft(driver) > 30) {
    const returned = returnToPandemoniumFortress(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: 120,
    })
    if (returned && driver.observePlayer().areaId === 103 && budgetLeft(driver) > 20) {
      walkToFortressLandmark(driver, L103_LANDMARKS.CAIN, {
        maxFrames: capBudget(driver, 180),
      })
      const cainTalk = interactWithNpcService(driver, ACT4_NPC_AND_BOSS_IDS.CAIN_TOWN, {
        scrollIds: [ACT4_QUEST_SCROLL_IDS.A4Q2_CAIN_COMPLETE],
        maxFrames: capBudget(driver, 220),
      })
      safeStepFrames(driver, 4)
      safeCheckpointQuestLog(driver, state)
      if (cainTalk.ok && (readPlayerQuestWord(driver.adapter, 27) & 0x0001) !== 0) {
        notes.push('a4q2-cain-completed')
      } else {
        notes.push(`a4q2-cain-incomplete:w27=0x${readPlayerQuestWord(driver.adapter, 27).toString(16)}`)
      }
    } else {
      notes.push('a4q2-failed-return-l103')
    }
  }
}

const GOOD_HEAL_POTION_CODES: ReadonlySet<string> = new Set([
  'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])
const GOOD_MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])

const HEAL_PRIORITY_CODES: readonly string[] = [
  'rvl', 'rvs', 'hp5', 'hp4', 'hp3', 'hp2', 'hp1',
]
const MANA_PRIORITY_CODES: readonly string[] = [
  'mp5', 'mp4', 'mp3', 'mp2', 'mp1', 'rvs', 'rvl',
]

/**
 * Enhanced vitals & loot helper strictly for `A4G2` (`L107` bridge transit + `L108` Chaos Sanctuary):
 * drinks strongest healing potions proactively (82% HP; instant Rejuv/Super on burst damage),
 * scoops up dropped Greater/Super HP/MP/Rejuv potions and extra Town Portal scrolls (`tsc`) within
 * 16 subtiles when no monster is within 14 subtiles, and takes a free Jamella heal via Town Portal
 * when low HP with no potions remaining.
 */
function maintainChaosVitals(
  driver: BotDriver,
  levelId: number,
  endFrame: number,
  visited?: number[],
): void {
  if (levelId === 103 || driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return
  const hpPctNow = plr.maxHp > 0 ? (plr.hp * 100) / plr.maxHp : 100
  const manaPctNow = plr.maxMana > 0 ? (plr.mana * 100) / plr.maxMana : 100
  const items = readPlayerInventoryItems(driver.adapter)

  // Prefer strongest inventory heal potion (rvl/rvs/hp5/hp4) over weak belt hp1 when hurt!
  if (hpPctNow < 82) {
    let bestInvHp: (typeof items)[number] | undefined
    const searchOrder =
      hpPctNow < 58
        ? HEAL_PRIORITY_CODES
        : ['hp5', 'hp4', 'hp3', 'rvs', 'rvl', 'hp2', 'hp1']
    for (let i = 0; i < searchOrder.length; i++) {
      const code = searchOrder[i]!
      const found = items.find((it) => it.isInventory && it.code === code)
      if (found !== undefined) {
        bestInvHp = found
        break
      }
    }
    if (bestInvHp !== undefined) {
      driver.useInventoryItem(bestInvHp.unitId)
    } else {
      driver.drinkPotionIfNeeded({ hpPct: 82, manaPct: 0, maxEndFrame: endFrame })
    }
  }
  if (driver.frame >= endFrame) return

  if (manaPctNow < 42) {
    let bestInvMp: (typeof items)[number] | undefined
    for (let i = 0; i < MANA_PRIORITY_CODES.length; i++) {
      const code = MANA_PRIORITY_CODES[i]!
      const found = items.find((it) => it.isInventory && it.code === code)
      if (found !== undefined) {
        bestInvMp = found
        break
      }
    }
    if (bestInvMp !== undefined) {
      driver.useInventoryItem(bestInvMp.unitId)
    } else {
      driver.drinkPotionIfNeeded({ hpPct: 0, manaPct: 42, maxEndFrame: endFrame })
    }
  }
  if (driver.frame >= endFrame) return

  const pNow = driver.observePlayer()
  if (pNow.hp <= 0 || pNow.animMode === 0 || pNow.animMode === 17) return
  const needHp = pNow.maxHp > 0 && pNow.hp * 100 < pNow.maxHp * 80
  const needMana = pNow.maxMana > 0 && pNow.mana * 100 < pNow.maxMana * 42
  const active = readActiveUnits(driver.adapter)
  const levelHostiles = active.monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && !m.isDead,
  )
  const areaClearForLoot = !levelHostiles.some(
    (m) => distSq(pNow.x, pNow.y, m.x, m.y) <= 14 * 14,
  )
  if (areaClearForLoot) {
    const curItems = readPlayerInventoryItems(driver.adapter)
    const goodHpCount = curItems.filter(
      (it) => (it.isBelt || it.isInventory) && GOOD_HEAL_POTION_CODES.has(it.code),
    ).length
    const mpCount = curItems.filter(
      (it) => (it.isBelt || it.isInventory) && MANA_POTION_CODES.has(it.code),
    ).length
    const tscCount = curItems.filter(
      (it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'),
    ).length
    const wantGoodHp = goodHpCount < 8 || needHp
    const wantMp = mpCount < 4 || needMana
    const wantTsc = tscCount < 4

    const pickup = active.groundItems.find(
      (g) =>
        g.levelId === levelId &&
        distSq(pNow.x, pNow.y, g.x, g.y) <= 16 * 16 &&
        !levelHostiles.some((m) => distSq(g.x, g.y, m.x, m.y) <= 12 * 12) &&
        ((wantGoodHp && GOOD_HEAL_POTION_CODES.has(g.code)) ||
          (wantMp && GOOD_MANA_POTION_CODES.has(g.code)) ||
          (wantTsc && g.code === 'tsc')),
    )
    if (pickup !== undefined && driver.frame + 25 < endFrame) {
      driver.pickupGroundItem(pickup.code, {
        maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
      })
    }
  }

  // Emergency free Jamella heal via Town Portal when low HP and out of healing potions.
  if ((levelId === 108 || levelId === 107) && visited !== undefined && driver.frame + 320 < endFrame) {
    const pEmerg = driver.observePlayer()
    if (pEmerg.hp > 0 && pEmerg.maxHp > 0 && pEmerg.hp * 100 < pEmerg.maxHp * 55) {
      const curItems = readPlayerInventoryItems(driver.adapter)
      const anyHpLeft = curItems.some(
        (it) => (it.isBelt || it.isInventory) && HEAL_POTION_CODES.has(it.code),
      )
      const tscCount = curItems.filter(
        (it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'),
      ).length
      if (!anyHpLeft && (levelId === 108 || tscCount >= 2 || pEmerg.hp * 100 < pEmerg.maxHp * 42)) {
        refillAtJamellaViaTownPortal(driver, levelId, visited, Math.max(0, driver.maxFrames - endFrame))
      }
    }
  }
}

/**
 * BFS parent-tree waypoint navigator for Act 4 lava-bridge mazes (`LvlPrest 856` `Bridge1..4.ds1`)
 * and `L108` Chaos Sanctuary wings (`Wing{W,N,E}{1,2}.ds1`).
 *
 * Computes exact BFS shortest paths across the loaded collision grid (ranking frontiers by A*-style
 * `euclidean(tile, target) + 0.65 * bfsSteps` so it stays on the current causeway instead of hopping
 * across to dead-end peninsulas), then follows the reconstructed BFS parent chain in 20-subtile hops
 * so even 230-subtile lava U-turns never lose track or oscillate across combat stops.
 */
function navigateAct4ChaosPath(
  driver: BotDriver,
  target: ObservedPoint,
  opts: {
    readonly allowedLevelIds: ReadonlySet<number>
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly primarySkillId?: number | undefined
    readonly allowL108Bridge?: boolean | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly visitedLevels?: number[] | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames, driver.frame + Math.max(0, opts.maxFrames | 0))
  const allowL108Bridge = opts.allowL108Bridge === true
  const bucketSz = 16
  const visited = new Set<string>()
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const

  const rooms2ByLevel = new Map<number, readonly ObservedRoom2[]>()
  for (const lvl of opts.allowedLevelIds) {
    rooms2ByLevel.set(lvl, readGeneratedLevelRooms(driver.adapter, lvl))
  }
  const isPlayableUnloadedCoord = (x: number, y: number): boolean => {
    for (const [, rooms] of rooms2ByLevel) {
      const rm = findRoomAt(rooms, x, y)
      if (rm !== undefined) {
        // Never treat unloaded pure-lava background rooms (`LvlPrest 836`) as walkable frontiers.
        if (rm.levelPresetId === 836) return false
        return true
      }
    }
    return false
  }

  let prevX = -1
  let prevY = -1
  let stalls = 0

  const markVisited = (x: number, y: number): void => {
    visited.add(bucketKey(x, y, bucketSz))
  }

  const clearImmediateThreats = (anchor?: ObservedPoint): boolean => {
    if (opts.engageBlockingMonsters === false || driver.frame >= endFrame) return true
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return false
    maintainChaosVitals(driver, p.areaId, endFrame, opts.visitedLevels)
    if (driver.frame >= endFrame) return false
    // When crossing L107's `bridge856` into L108, fight close threats (`<= 12` subtiles) concisely
    // with `kiteAndEngageAct4` anchored forward so we stay healthy without backtracking!
    const losGrid = readLoadedCollisionGrid(driver.adapter)
    const isTransitBridge = allowL108Bridge && p.areaId === 107
    const engageRadius = isTransitBridge ? 12 : 16
    const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === p.areaId &&
        m.isHostile &&
        !m.isDead &&
        distSq(p.x, p.y, m.x, m.y) <= engageRadius * engageRadius &&
        (distSq(p.x, p.y, m.x, m.y) <= 7 * 7 ||
          hasClearLine(losGrid, p.x, p.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
    )
    if (nearbyHostile && p.mana >= 24) {
      kiteAndEngageAct4(driver, p.areaId, {
        searchRadius: engageRadius + 3,
        primarySkillId: opts.primarySkillId,
        anchor: anchor ?? target,
        maxFrames: Math.min(isTransitBridge ? 75 : 110, Math.max(0, endFrame - driver.frame)),
        stopWhen: opts.stopWhen,
        reserveFrames: 0,
        allowL108Bridge,
        chaosVitals: opts.visitedLevels !== undefined ? { visited: opts.visitedLevels } : undefined,
      })
      maintainChaosVitals(driver, p.areaId, endFrame, opts.visitedLevels)
    }
    const pAfter = driver.observePlayer()
    markVisited(pAfter.x, pAfter.y)
    return pAfter.hp > 0 && pAfter.animMode !== 0 && pAfter.animMode !== 17
  }

  while (driver.frame < endFrame) {
    if (opts.stopWhen()) return true
    const plr = driver.observePlayer()
    if (!opts.allowedLevelIds.has(plr.areaId)) return opts.stopWhen()
    if (!clearImmediateThreats()) return false
    if (opts.stopWhen()) return true

    const pNow = driver.observePlayer()
    if (!opts.allowedLevelIds.has(pNow.areaId)) return opts.stopWhen()
    markVisited(pNow.x, pNow.y)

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
    let bestUnvisitedIdx = -1
    let bestUnvisitedScore = Number.MAX_SAFE_INTEGER

    while (head < qx.length && head < 45000) {
      const cx = qx[head]!
      const cy = qy[head]!
      const cd = qDist[head]!
      let touchesUnloaded = false
      for (let d = 0; d < 4; d++) {
        const nx = cx + dirs[d]![0]
        const ny = cy + dirs[d]![1]
        const mask = grid.getMask(nx, ny)
        if (mask === null) {
          if (isPlayableUnloadedCoord(nx, ny)) {
            touchesUnloaded = true
          }
          continue
        }
        if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        const nLvl = grid.getLevelIdAt(nx, ny)
        if (nLvl === null || !opts.allowedLevelIds.has(nLvl)) continue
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
        const bk = bucketKey(cx, cy, bucketSz)
        if (!visited.has(bk)) {
          const score = Math.sqrt(dSqT) + cd * 0.08
          if (touchesUnloaded) {
            if (score < bestFrontierScore) {
              bestFrontierScore = score
              bestFrontierIdx = head
            }
          } else if (score < bestUnvisitedScore) {
            bestUnvisitedScore = score
            bestUnvisitedIdx = head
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
          : bestUnvisitedIdx >= 0
            ? bestUnvisitedIdx
            : bestTargetIdx

    if (chosenIdx < 0 || chosenIdx === 0) {
      if (visited.size > 1) {
        visited.clear()
        markVisited(pNow.x, pNow.y)
        if (driver.stepFrames(1) <= 0) break
        continue
      }
      break
    }

    // Reconstruct exact walkable path along the BFS parent tree.
    const pathPts: ObservedPoint[] = []
    for (let cur = chosenIdx; cur >= 0; cur = qParent[cur]!) {
      pathPts.push({ x: qx[cur]!, y: qy[cur]! })
    }
    pathPts.reverse()
    const finalGoal = pathPts[pathPts.length - 1]!

    // Walk along reconstructed 22-subtile waypoints so long U-turns never lose direction across combat.
    for (let wi = 22; wi < pathPts.length + 22 && driver.frame < endFrame; wi += 22) {
      if (opts.stopWhen()) return true
      const wp = pathPts[Math.min(wi, pathPts.length - 1)]!
      if (!clearImmediateThreats(wp)) return false
      if (opts.stopWhen()) return true
      const walkStop =
        opts.engageBlockingMonsters !== false
          ? () => {
              if (opts.stopWhen()) return true
              const pw = driver.observePlayer()
              markVisited(pw.x, pw.y)
              if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
              const stopRad = allowL108Bridge && pw.areaId === 107 ? 11 : 14
              const wg = readLoadedCollisionGrid(driver.adapter)
              return (
                pw.mana >= 24 &&
                readActiveUnits(driver.adapter).monsters.some(
                  (m) =>
                    m.levelId === pw.areaId &&
                    m.isHostile &&
                    !m.isDead &&
                    distSq(pw.x, pw.y, m.x, m.y) <= stopRad * stopRad &&
                    hasClearLine(wg, pw.x, pw.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
                )
              )
            }
          : () => {
              const pw = driver.observePlayer()
              markVisited(pw.x, pw.y)
              if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
              return opts.stopWhen()
            }

      driver.walkTo(wp.x, wp.y, {
        arrivalRadius: 4,
        maxFrames: Math.min(85, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        primarySkillId: opts.primarySkillId,
        allowedLevelIds: opts.allowedLevelIds,
        stopWhen: walkStop,
      })
      const pw = driver.observePlayer()
      markVisited(pw.x, pw.y)
      if (!opts.allowedLevelIds.has(pw.areaId)) return opts.stopWhen()
      if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return false
      // If interrupted for combat, clear the threat and retry this exact waypoint once before advancing.
      if (chebyshevDist(pw.x, pw.y, wp.x, wp.y) > 8 && driver.frame < endFrame) {
        if (!clearImmediateThreats(wp)) return false
        if (opts.stopWhen()) return true
        driver.walkTo(wp.x, wp.y, {
          arrivalRadius: 4,
          maxFrames: Math.min(85, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          primarySkillId: opts.primarySkillId,
          allowedLevelIds: opts.allowedLevelIds,
          stopWhen: opts.stopWhen,
        })
      }
    }

    const pAfter = driver.observePlayer()
    markVisited(pAfter.x, pAfter.y)
    markVisited(finalGoal.x, finalGoal.y)
    if (pAfter.x === prevX && pAfter.y === prevY) {
      stalls++
      if (stalls >= 4) break
    } else {
      stalls = 0
      prevX = pAfter.x
      prevY = pAfter.y
    }
  }

  return opts.stopWhen()
}

/** Fixed `L108` Chaos Sanctuary preset landmark coordinates (`Act4/Diab/Heart,Wing{W,N,E}{1,2}.ds1`). */
const L108_STAR_CENTER: ObservedPoint = { x: 7793, y: 5293 }
const L108_STAR_WAIT_SPOT: ObservedPoint = { x: 7793, y: 5308 }

interface ChaosSanctuaryWingSpec {
  readonly name: string
  readonly entryPoint: ObservedPoint
  readonly probePoints: readonly ObservedPoint[]
  readonly plainSealClassId?: number | undefined
  readonly bossSealClassId: number
  readonly bossClassId: number
  readonly bossGatherPoint: ObservedPoint
}

const L108_CHAOS_WINGS: readonly ChaosSanctuaryWingSpec[] = [
  {
    name: 'west-vizier',
    entryPoint: { x: 7735, y: 5293 },
    probePoints: [
      { x: 7685, y: 5293 },
      { x: 7655, y: 5275 },
      { x: 7655, y: 5315 },
    ],
    plainSealClassId: ACT4_QUEST_OBJECT_IDS.CHAOS_SEAL_VIZIER_PLAIN,
    bossSealClassId: ACT4_QUEST_OBJECT_IDS.CHAOS_SEAL_VIZIER_BOSS,
    bossClassId: 306, // fingermage3 (Grand Vizier of Chaos)
    bossGatherPoint: { x: 7690, y: 5293 },
  },
  {
    name: 'north-deseis',
    entryPoint: { x: 7793, y: 5235 },
    probePoints: [
      { x: 7793, y: 5190 },
      { x: 7773, y: 5155 },
      { x: 7815, y: 5155 },
    ],
    bossSealClassId: ACT4_QUEST_OBJECT_IDS.CHAOS_SEAL_DE_SEIS_BOSS,
    bossClassId: 312, // doomknight3 (Lord De Seis)
    bossGatherPoint: { x: 7793, y: 5195 },
  },
  {
    name: 'east-infector',
    entryPoint: { x: 7850, y: 5293 },
    probePoints: [
      { x: 7895, y: 5293 },
      { x: 7915, y: 5275 },
      { x: 7915, y: 5315 },
      { x: 7893, y: 5313 },
    ],
    plainSealClassId: ACT4_QUEST_OBJECT_IDS.CHAOS_SEAL_INFECTOR_PLAIN,
    bossSealClassId: ACT4_QUEST_OBJECT_IDS.CHAOS_SEAL_INFECTOR_BOSS,
    bossClassId: 362, // megademon3 (Infector of Souls)
    bossGatherPoint: { x: 7895, y: 5285 },
  },
]

function operateChaosSealInL108(
  driver: BotDriver,
  sealClassId: number,
  probePoints: readonly ObservedPoint[],
  safeAnchor: ObservedPoint,
  primarySkillId: number | undefined,
  reserveFrames: number,
  visited: number[],
): boolean {
  const findSeal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 108 && o.classId === sealClassId,
    )

  let seal = findSeal()
  if (seal !== undefined && seal.animMode !== 0) return true

  for (let pi = 0; pi < probePoints.length && seal === undefined && budgetLeft(driver, reserveFrames) > 40; pi++) {
    const pt = probePoints[pi]!
    navigateAct4ChaosPath(driver, pt, {
      allowedLevelIds: new Set<number>([108]),
      stopWhen: () => {
        const s = findSeal()
        if (s !== undefined) return true
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 14
      },
      maxFrames: capBudget(driver, 650, reserveFrames),
      primarySkillId,
      visitedLevels: visited,
    })
    seal = findSeal()
  }

  if (seal === undefined || budgetLeft(driver, reserveFrames) < 20) return false
  if (seal.animMode !== 0) return true

  // Approach seal cleanly and clear immediate nearby threats before interacting (anchored back
  // toward the wing entrance so kiting never corners the Sorceress in a dead-end!).
  navigateAct4ChaosPath(driver, { x: seal.x, y: seal.y }, {
    allowedLevelIds: new Set<number>([108]),
    stopWhen: () => {
      const p = driver.observePlayer()
      return chebyshevDist(p.x, p.y, seal!.x, seal!.y) <= 12
    },
    maxFrames: capBudget(driver, 600, reserveFrames),
    primarySkillId,
    visitedLevels: visited,
  })
  kiteAndEngageAct4(driver, 108, {
    searchRadius: 17,
    primarySkillId,
    anchor: safeAnchor,
    maxFrames: capBudget(driver, 260, reserveFrames),
    reserveFrames,
    chaosVitals: { visited },
  })

  const sealId = seal.unitId
  for (let attempt = 0; attempt < 4 && budgetLeft(driver, reserveFrames) > 15; attempt++) {
    const curSeal = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === sealId)
    if (curSeal === undefined) return false
    if (curSeal.animMode !== 0) return true

    maintainChaosVitals(driver, 108, driver.maxFrames - reserveFrames, visited)
    const pNow = driver.observePlayer()
    if (pNow.hp <= 0 || pNow.animMode === 0 || pNow.animMode === 17) return false
    if (chebyshevDist(pNow.x, pNow.y, curSeal.x, curSeal.y) > 4) {
      driver.walkTo(curSeal.x, curSeal.y, {
        arrivalRadius: 3,
        maxFrames: capBudget(driver, 120, reserveFrames),
        allowedLevelIds: new Set<number>([108]),
        engageBlockingMonsters: false,
      })
    }
    if (budgetLeft(driver, reserveFrames) < 6) break
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, sealId))
    safeStepFrames(
      driver,
      16,
      () => {
        const fresh = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === sealId)
        return fresh !== undefined && fresh.animMode !== 0
      },
      reserveFrames,
    )
    const after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === sealId)
    if (after !== undefined && after.animMode !== 0) return true
  }

  const finalSeal = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === sealId)
  return finalSeal !== undefined && finalSeal.animMode !== 0
}

/**
 * Goal: `quest-a4q3-diablo-and-act5` (`A4Q3` Terror's End + Act 5 Harrogath Transition — all 3 milestones):
 * 1. Travel `L103` -> `L107` River of Flame WP -> north across `LvlPrest 856` into `L108` Chaos Sanctuary.
 * 2. Reach Central Star (`Obj 255` `DiabloStartPoint` at `(7793, 5293)`) so `InitFn 55` registers it.
 * 3. Sweep all 3 wings (`West` Vizier `306`, `North` De Seis `312`, `East` Infector `362`): open all 5
 *    Chaos Seals (`Obj 392..396`) and kill all 3 SuperUnique seal bosses -> triggers global monster wipe
 *    (`S2C 0x89 0x0C`) and 10-second (`~250`-frame) Diablo spawn timer.
 * 4. Wait at Central Star, defeat `243:diablo` -> sets `w26 & 0x2001` -> checkpoint `C2S 0x40`.
 * 5. Return to `L103` Pandemonium Fortress, talk to Tyrael (`367` / `0x16F`, scroll `0x4E20`) to open
 *    `Obj 566` Harrogath Red Portal, enter `Obj 566` (`OperateFn 73`) -> warps to `L109` Harrogath,
 *    sets `w28 & 0x2001` + `S2C 0x61 0x05`, clears player intro (`C2S 0x48`), and checkpoints `C2S 0x40`.
 */
function runQuestA4Q3DiabloAndAct5(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const travelToAct5 = params.travelToNextAct !== false
  const reserveForAct5 = travelToAct5 ? 420 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Step 1: Jump to L107 River of Flame WP and cross `LvlPrest 856` north into L108 Chaos Sanctuary.
  const wpTarget = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 107
  if (driver.currentAreaId !== wpTarget && driver.currentAreaId !== 108) {
    if (driver.currentAreaId === 103) {
      walkToFortressLandmark(driver, L103_LANDMARKS.WAYPOINT, {
        maxFrames: capBudget(driver, 200, reserveForAct5),
        reserveFrames: reserveForAct5,
      })
    }
    driver.useWaypoint(wpTarget, {
      maxFrames: capBudget(driver, 420, reserveForAct5),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
  }

  if (driver.currentAreaId !== 108) {
    const arrived = navigateAct4ToLevel(driver, 108, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForAct5,
      stepMaxFrames: Math.min(3200, budgetLeft(driver, reserveForAct5)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!arrived || driver.currentAreaId !== 108) {
      notes.push(`a4q3-failed-reach-l108:area=${String(driver.currentAreaId)}`)
      return
    }
  }

  // Step 2: Advance from L108 entrance up to the Central Star (`Obj 255` at `(7793, 5293)`) so
  // `InitFn 55` registers `DiabloStartPoint` before seals complete.
  const findDiabloStart = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 108 && o.classId === ACT4_QUEST_OBJECT_IDS.DIABLO_START_POINT,
    )

  const findLivingDiablo = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 108 && m.classId === ACT4_NPC_AND_BOSS_IDS.DIABLO && !m.isDead,
    )

  const isDiabloKilled = (): boolean =>
    (readPlayerQuestWord(driver.adapter, 26) & 0x2001) === 0x2001

  navigateAct4ChaosPath(driver, L108_STAR_CENTER, {
    allowedLevelIds: new Set<number>([108]),
    stopWhen: () => {
      const p = driver.observePlayer()
      return (
        findDiabloStart() !== undefined &&
        chebyshevDist(p.x, p.y, L108_STAR_CENTER.x, L108_STAR_CENTER.y) <= 22
      )
    },
    maxFrames: capBudget(driver, 1100, reserveForAct5),
    primarySkillId: skillPlan.primarySkillId,
    visitedLevels: visited,
  })
  kiteAndEngageAct4(driver, 108, {
    searchRadius: 22,
    primarySkillId: skillPlan.primarySkillId,
    anchor: L108_STAR_CENTER,
    maxFrames: capBudget(driver, 240, reserveForAct5),
    reserveFrames: reserveForAct5,
    chaosVitals: { visited },
  })

  // Step 3: Sweep all 3 wings — open all 5 Chaos Seals (`Obj 392..396`) and kill all 3 seal bosses.
  for (let wi = 0; wi < L108_CHAOS_WINGS.length && budgetLeft(driver, reserveForAct5) > 80; wi++) {
    const wing = L108_CHAOS_WINGS[wi]!
    const pWingStart = driver.observePlayer()
    if (pWingStart.hp <= 0 || pWingStart.animMode === 0 || pWingStart.animMode === 17) break

    // Walk cleanly into the wing entrance first.
    navigateAct4ChaosPath(driver, wing.entryPoint, {
      allowedLevelIds: new Set<number>([108]),
      stopWhen: () => {
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, wing.entryPoint.x, wing.entryPoint.y) <= 14
      },
      maxFrames: capBudget(driver, 420, reserveForAct5),
      primarySkillId: skillPlan.primarySkillId,
      visitedLevels: visited,
    })

    // Open plain seal first (if wing has 2 seals) so the boss spawn doesn't interrupt seal clicking.
    if (wing.plainSealClassId !== undefined) {
      const plainOk = operateChaosSealInL108(
        driver,
        wing.plainSealClassId,
        wing.probePoints,
        wing.entryPoint,
        skillPlan.primarySkillId,
        reserveForAct5,
        visited,
      )
      notes.push(`a4q3-${wing.name}-plain:${plainOk ? 'ok' : 'fail'}`)
    }

    // Snapshot existing monster unit IDs BEFORE operating the boss-spawning seal.
    const preBossMonsterIds = new Set<number>(
      readActiveUnits(driver.adapter)
        .monsters.filter((m) => m.levelId === 108)
        .map((m) => m.unitId),
    )

    const bossSealOk = operateChaosSealInL108(
      driver,
      wing.bossSealClassId,
      wing.probePoints,
      wing.entryPoint,
      skillPlan.primarySkillId,
      reserveForAct5,
      visited,
    )
    notes.push(`a4q3-${wing.name}-boss-seal:${bossSealOk ? 'ok' : 'fail'}`)
    if (!bossSealOk) continue

    const findLivingNewBossPack = (): readonly ObservedMonster[] =>
      readActiveUnits(driver.adapter).monsters.filter(
        (m) =>
          m.levelId === 108 &&
          m.isHostile &&
          !m.isDead &&
          !preBossMonsterIds.has(m.unitId),
      )

    // Wait up to 45 frames for `Obj 131` Event 7 (`FrameCnt1=20`) to spawn the seal boss pack
    // while moving toward `bossGatherPoint`.
    const spawnWaitEnd = Math.min(driver.maxFrames - reserveForAct5, driver.frame + 65)
    while (findLivingNewBossPack().length === 0 && driver.frame < spawnWaitEnd) {
      const pWait = driver.observePlayer()
      if (pWait.hp <= 0 || pWait.animMode === 0 || pWait.animMode === 17) break
      maintainChaosVitals(driver, 108, spawnWaitEnd, visited)
      if (chebyshevDist(pWait.x, pWait.y, wing.bossGatherPoint.x, wing.bossGatherPoint.y) > 12) {
        driver.walkTo(wing.bossGatherPoint.x, wing.bossGatherPoint.y, {
          arrivalRadius: 8,
          maxFrames: Math.min(20, Math.max(0, spawnWaitEnd - driver.frame)),
          allowedLevelIds: new Set<number>([108]),
          engageBlockingMonsters: false,
          stopWhen: () => findLivingNewBossPack().length > 0,
        })
      } else {
        if (
          safeStepFrames(
            driver,
            Math.min(10, spawnWaitEnd - driver.frame),
            () => findLivingNewBossPack().length > 0,
            reserveForAct5,
          ) <= 0
        ) {
          break
        }
      }
    }

    // Kill the newly-spawned seal boss pack (all units with `!preBossMonsterIds.has(unitId)`).
    let bossRounds = 0
    while (
      findLivingNewBossPack().length > 0 &&
      bossRounds < 16 &&
      budgetLeft(driver, reserveForAct5) > 40
    ) {
      bossRounds++
      const pBoss = driver.observePlayer()
      if (pBoss.hp <= 0 || pBoss.animMode === 0 || pBoss.animMode === 17) break
      maintainChaosVitals(driver, 108, driver.maxFrames - reserveForAct5, visited)

      const pack = findLivingNewBossPack()
      if (pack.length === 0) break
      const focus =
        pack.find((m) => m.classId === wing.bossClassId) ?? pack[0]!
      if (chebyshevDist(pBoss.x, pBoss.y, focus.x, focus.y) > 22) {
        navigateAct4ChaosPath(driver, { x: focus.x, y: focus.y }, {
          allowedLevelIds: new Set<number>([108]),
          stopWhen: () => {
            const p = driver.observePlayer()
            return (
              findLivingNewBossPack().length === 0 ||
              chebyshevDist(p.x, p.y, focus.x, focus.y) <= 18
            )
          },
          maxFrames: capBudget(driver, 180, reserveForAct5),
          primarySkillId: skillPlan.primarySkillId,
          visitedLevels: visited,
        })
      }
      kiteAndEngageAct4(driver, 108, {
        searchRadius: 28,
        priorityClassIds: [wing.bossClassId],
        primarySkillId: 64,
        anchor: wing.entryPoint,
        maxFrames: capBudget(driver, 240, reserveForAct5),
        stopWhen: () => findLivingNewBossPack().length === 0,
        reserveFrames: reserveForAct5,
        chaosVitals: { visited },
      })
    }

    notes.push(
      `a4q3-${wing.name}-cleared:rem=${String(findLivingNewBossPack().length)}`,
    )

    // Return toward the Central Star between wings (and collect any nearby ground potions).
    if (wi < L108_CHAOS_WINGS.length - 1 && budgetLeft(driver, reserveForAct5) > 60) {
      navigateAct4ChaosPath(driver, L108_STAR_CENTER, {
        allowedLevelIds: new Set<number>([108]),
        stopWhen: () => {
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, L108_STAR_CENTER.x, L108_STAR_CENTER.y) <= 18
        },
        maxFrames: capBudget(driver, 360, reserveForAct5),
        primarySkillId: skillPlan.primarySkillId,
        visitedLevels: visited,
      })
    }
  }

  const pAfterSeals = driver.observePlayer()
  if (pAfterSeals.hp <= 0 || pAfterSeals.animMode === 0 || pAfterSeals.animMode === 17) {
    notes.push('a4q3-player-died-seals')
    return
  }

  // Step 4: Return to Central Star (`(7793, 5308)`) and wait for `243:diablo` to spawn (~250 frames).
  navigateAct4ChaosPath(driver, L108_STAR_WAIT_SPOT, {
    allowedLevelIds: new Set<number>([108]),
    stopWhen: () => {
      const p = driver.observePlayer()
      return (
        findLivingDiablo() !== undefined ||
        chebyshevDist(p.x, p.y, L108_STAR_WAIT_SPOT.x, L108_STAR_WAIT_SPOT.y) <= 10
      )
    },
    maxFrames: capBudget(driver, 420, reserveForAct5),
    primarySkillId: skillPlan.primarySkillId,
    visitedLevels: visited,
  })

  const diabloWaitEnd = Math.min(driver.maxFrames - reserveForAct5, driver.frame + 360)
  while (findLivingDiablo() === undefined && !isDiabloKilled() && driver.frame < diabloWaitEnd) {
    const pWait = driver.observePlayer()
    if (pWait.hp <= 0 || pWait.animMode === 0 || pWait.animMode === 17) break
    maintainChaosVitals(driver, 108, diabloWaitEnd, visited)
    if (
      safeStepFrames(
        driver,
        Math.min(12, diabloWaitEnd - driver.frame),
        () => findLivingDiablo() !== undefined || isDiabloKilled(),
        reserveForAct5,
      ) <= 0
    ) {
      break
    }
  }

  if (findLivingDiablo() !== undefined) {
    notes.push('a4q3-diablo-spawned')
  } else if (!isDiabloKilled()) {
    notes.push('a4q3-diablo-not-spawned')
  }

  // Step 5: Fight and kill `243:diablo` with perpendicular orbit-kiting around the Central Star
  // so Diablo's Red Lightning Hose and Firestorm always fire into empty space behind the Sorceress!
  let lastDiabloOrbFrame = -100
  let diabloOrbitAngle = Math.PI * 0.5 // start south of Diablo (`(7793, 5308)`)
  const diabloEndFrame = driver.maxFrames - reserveForAct5

  const pickDiabloOrbitTile = (dx: number, dy: number, baseAngle: number): ObservedPoint | null => {
    const grid = readLoadedCollisionGrid(driver.adapter)
    const angleOffsets = [Math.PI / 3, Math.PI / 2, (2 * Math.PI) / 3, -Math.PI / 3, -Math.PI / 2, Math.PI]
    const radii = [16, 14, 18, 12]
    for (let ai = 0; ai < angleOffsets.length; ai++) {
      const ang = baseAngle + angleOffsets[ai]!
      for (let ri = 0; ri < radii.length; ri++) {
        const rad = radii[ri]!
        const cx = Math.round(dx + Math.cos(ang) * rad)
        const cy = Math.round(dy + Math.sin(ang) * rad)
        const mask = grid.getMask(cx, cy)
        if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        if (grid.getLevelIdAt(cx, cy) !== 108) continue
        if (!hasClearLine(grid, cx, cy, dx, dy, MISSILE_LOS_COLLIDE_MASK_113C)) continue
        return { x: cx, y: cy }
      }
    }
    return null
  }

  let diabloIter = 0
  while (!isDiabloKilled() && diabloIter < 240 && driver.frame < diabloEndFrame) {
    diabloIter++
    const pFight = driver.observePlayer()
    if (pFight.hp <= 0 || pFight.animMode === 0 || pFight.animMode === 17) break
    maintainChaosVitals(driver, 108, diabloEndFrame, visited)
    if (driver.frame >= diabloEndFrame || isDiabloKilled()) break

    const diablo = findLivingDiablo()
    if (diablo === undefined) {
      if (
        safeStepFrames(
          driver,
          10,
          () => isDiabloKilled() || findLivingDiablo() !== undefined,
          reserveForAct5,
        ) <= 0
      ) {
        break
      }
      continue
    }

    const pCur = driver.observePlayer()
    if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) break
    const dDist = chebyshevDist(pCur.x, pCur.y, diablo.x, diablo.y)
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hasLos = hasClearLine(grid, pCur.x, pCur.y, diablo.x, diablo.y, MISSILE_LOS_COLLIDE_MASK_113C)
    const curAngle = Math.atan2(pCur.y - diablo.y, pCur.x - diablo.x)
    const diabloCasting =
      diablo.animMode === 7 || diablo.animMode === 8 || diablo.animMode === 9 || diablo.animMode === 10
    const orbReady = driver.frame - lastDiabloOrbFrame >= 27 && pCur.mana >= 30

    // Always dodge perpendicularly if Diablo is mid-cast (Red Lightning Hose / Firestorm),
    // too close (`< 11`), out of LOS, or while Frozen Orb is on cooldown!
    if (diabloCasting || dDist < 11 || dDist > 22 || !hasLos || !orbReady) {
      const orbitPt = pickDiabloOrbitTile(diablo.x, diablo.y, curAngle)
      if (orbitPt !== null && driver.frame + 4 < diabloEndFrame) {
        diabloOrbitAngle = Math.atan2(orbitPt.y - diablo.y, orbitPt.x - diablo.x)
        driver.walkTo(orbitPt.x, orbitPt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(18, Math.max(0, diabloEndFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([108]),
          stopWhen: () => {
            if (isDiabloKilled()) return true
            const pk = driver.observePlayer()
            return pk.hp <= 0 || pk.animMode === 0 || pk.animMode === 17 || pk.hp < pCur.hp - 30
          },
        })
      } else {
        if (safeStepFrames(driver, 6, () => isDiabloKilled(), reserveForAct5) <= 0) break
      }
      void diabloOrbitAngle
      continue
    }

    // Fire Frozen Orb (`64`) at Diablo, wait strictly until cast animation ends, then immediately
    // orbit sideways on the next tick so his counter-cast misses!
    if (pCur.rightSkillId !== 64) {
      safeSelectSkill(driver, 'right', 64)
    }
    if (driver.frame >= diabloEndFrame) break
    lastDiabloOrbFrame = driver.frame
    driver.sendC2S(encodeRightSkillOnLocation(diablo.x, diablo.y))
    safeStepFrames(
      driver,
      2,
      () => isDiabloKilled() || driver.observePlayer().hp <= 0,
      reserveForAct5,
    )
    safeStepFrames(
      driver,
      12,
      () =>
        isDiabloKilled() ||
        driver.observePlayer().hp <= 0 ||
        driver.observePlayer().animMode !== 10,
      reserveForAct5,
    )
    // Immediate perpendicular sidestep after releasing Frozen Orb!
    const pPostOrb = driver.observePlayer()
    if (pPostOrb.hp > 0 && driver.frame + 6 < diabloEndFrame && !isDiabloKilled()) {
      const dPost = findLivingDiablo()
      if (dPost !== undefined) {
        const postAngle = Math.atan2(pPostOrb.y - dPost.y, pPostOrb.x - dPost.x)
        const dodgePt = pickDiabloOrbitTile(dPost.x, dPost.y, postAngle)
        if (dodgePt !== null) {
          driver.walkTo(dodgePt.x, dodgePt.y, {
            arrivalRadius: 3,
            maxFrames: Math.min(18, Math.max(0, diabloEndFrame - driver.frame)),
            engageBlockingMonsters: false,
            allowedLevelIds: new Set<number>([108]),
            stopWhen: () => {
              if (isDiabloKilled()) return true
              const pk = driver.observePlayer()
              return pk.hp <= 0 || pk.animMode === 0 || pk.animMode === 17 || pk.hp < pPostOrb.hp - 30
            },
          })
        }
      }
    }
  }

  safeStepFrames(driver, 6, undefined, Math.max(FINAL_CHECKPOINT_RESERVE_FRAMES, reserveForAct5 - 40))
  safeCheckpointQuestLog(driver, state)

  if (isDiabloKilled()) {
    notes.push('a4q3-diablo-killed')
  } else {
    notes.push(`a4q3-diablo-incomplete:w26=0x${readPlayerQuestWord(driver.adapter, 26).toString(16)}`)
    return
  }

  // Step 6: Return to `L103` Pandemonium Fortress, talk to Tyrael (`367`, scroll `0x4E20`) to open
  // `Obj 566` Harrogath Red Portal, and enter Act 5 (`L109` Harrogath)!
  if (!travelToAct5 || budgetLeft(driver) < 40) return

  const returned = returnToPandemoniumFortress(driver, visited, {
    primarySkillId: skillPlan.primarySkillId,
    reserveFrames: 180,
  })
  if (!returned || driver.observePlayer().areaId !== 103) {
    notes.push(`a4q3-failed-return-l103:area=${String(driver.observePlayer().areaId)}`)
    return
  }

  walkToFortressLandmark(driver, L103_LANDMARKS.TYRAEL, {
    maxFrames: capBudget(driver, 180, 100),
    reserveFrames: 100,
  })
  const tyraelTalk = interactWithNpcService(driver, ACT4_NPC_AND_BOSS_IDS.TYRAEL, {
    scrollIds: [ACT4_QUEST_SCROLL_IDS.A4Q3_TYRAEL_OPEN_ACT5_PORTAL],
    maxFrames: capBudget(driver, 220, 80),
  })
  if (!tyraelTalk.ok) {
    notes.push('a4q3-tyrael-talk-failed')
  }

  const findHarrogathPortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === 103 && o.classId === ACT4_QUEST_OBJECT_IDS.HARROGATH_PORTAL,
    )

  // Wait for `Obj 566` (`FrameCnt1 = 15`) to spawn and open (`mode === 2`).
  safeStepFrames(
    driver,
    30,
    () => {
      const pObj = findHarrogathPortal()
      return pObj !== undefined && pObj.animMode === 2
    },
    60,
  )

  const harrogathPortal = findHarrogathPortal()
  if (harrogathPortal === undefined) {
    notes.push('a4q3-harrogath-portal-missing')
    return
  }

  const portalRes = useRedOrSpecialPortal(driver, ACT4_QUEST_OBJECT_IDS.HARROGATH_PORTAL, 109, {
    maxFrames: capBudget(driver, 220, FINAL_CHECKPOINT_RESERVE_FRAMES),
    clearIntroAfterActChange: true,
    interactAttempts: 4,
  })
  const afterPortalArea = driver.observePlayer().areaId
  recordVisitedLevel(visited, afterPortalArea)
  safeCheckpointQuestLog(driver, state)

  if (portalRes.ok && afterPortalArea === 109) {
    notes.push(
      `a4q3-entered-act5:w28=0x${readPlayerQuestWord(driver.adapter, 28).toString(16)}`,
    )
  } else {
    notes.push(
      `a4q3-enter-act5-failed:area=${String(afterPortalArea)}:w28=0x${readPlayerQuestWord(driver.adapter, 28).toString(16)}`,
    )
  }
}

/**
 * Execute an Act 4 Normal catalog cell goal deterministically via `BotDriver`.
 * Always emits `C2S 0x40` quest-log checkpoints at start, key quest transitions, and finish so
 * real-DLL traces carry authoritative `S2C 0x28` + `S2C 0x52` quest snapshots.
 */
export function runAct4CatalogGoal(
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
      runAct4VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a4q1-fallen-angel':
      runQuestA4Q1FallenAngel(driver, cell, visited, state, notes)
      break
    case 'quest-a4q2-hells-forge':
      runQuestA4Q2HellsForge(driver, cell, visited, state, notes)
      break
    case 'quest-a4q3-diablo-and-act5':
      runQuestA4Q3DiabloAndAct5(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(`Act 4 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`)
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

// Register all implemented Act 4 goal runners in the multi-Act goal registry.
registerCatalogGoalRunner(4, 'visit-and-clear-levels', runAct4CatalogGoal)
registerCatalogGoalRunner(4, 'quest-a4q1-fallen-angel', runAct4CatalogGoal)
registerCatalogGoalRunner(4, 'quest-a4q2-hells-forge', runAct4CatalogGoal)
registerCatalogGoalRunner(4, 'quest-a4q3-diablo-and-act5', runAct4CatalogGoal)
