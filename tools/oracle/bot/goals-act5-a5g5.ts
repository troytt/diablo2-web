/**
 * Act 5 Normal Group `A5G5` Goal Scripts (`[K8b-8]` / `#2085`) covering:
 * - `L128` Worldstone Keep Level 1 (`440:reanimatedhorde5`, `475:succubuswitch2`, `548:putriddefiler3`,
 *   plus `545:baaltaunt` DS1 preset `Def 1074..1077`),
 * - `L129` Worldstone Keep Level 2 (WP `38`, `459:minion7`, `466:suicideminion6`,
 *   plus `545:baaltaunt` DS1 preset at `Warp 81` up-stairs room),
 * - `L130` Worldstone Keep Level 3 (`496:imp5`, `510:bloodlord5`, `549:putriddefiler4`,
 *   plus `545:baaltaunt` DS1 preset at `Warp 81` entrance room),
 * - `L131` Throne of Destruction (`476:succubuswitch3`, `510:bloodlord5`, `543:baalthrone`,
 *   all 5 sequential Baal waves `SU#61..65`: `62:fallenshaman5`, `105:unraveler5`,
 *   `557:baalhighpriest`, `558:venomlord`, `571:baalminion1`, and `Obj 563` Worldstone Portal),
 * - `L132` Worldstone Chamber (`544:baalcrab`, `562:baaltentacle1`, `521:tyrael3`,
 *   and `Obj 565` Destruction's End portal -> `L109` + `S2C 0x61 0x07` + `w40 & 0x0400`),
 * - Full 3-milestone `A5Q6` Eve of Destruction (`Woo!` Word 40, `dwQuestId = 36`):
 *   1. `a5q6-clear-throne-waves` (clear 5 waves in `L131` -> Baal enters `Obj 563`),
 *   2. `a5q6-kill-baal` (kill `544:baalcrab` in `L132` -> `w40 & 0x2001`),
 *   3. `a5q6-destruction-end-portal` (`C2S 0x13` on `Obj 565` -> `L109` + `S2C 0x61 0x07` + `w40 & 0x0400`).
 *
 * Modular separation: lives in its own file (without editing `goals-act5.ts`) and wraps
 * `5:visit-and-clear-levels` strictly for `cell.group === 'A5G5'` while delegating all other
 * Act 5 groups cleanly to the previously registered Act 5 runner.
 *
 * Strict Engineering Invariants:
 * 1. Read-only kernel observation via `kernel-observer.ts` (zero memory writes, zero RNG use).
 * 2. C2S-only actions via `BotDriver` and `primitives.ts`.
 * 3. 100% deterministic (zero `Math.random`, zero `Date.now`, zero `performance.now`).
 * 4. Strictly stays within `L109` (Harrogath town) + `L128..L132` (`A5G5`).
 */

import './goals-act5-a5g3.ts'
import './goals-act5-a5g4.ts'
import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
  encodeC2sClearPlayerIntro,
  encodeInteractWithEntity,
  encodeRightSkillOnLocation,
  encodeSpendSkillPoint,
  type SkillHand,
} from './c2s-encoders.ts'
import {
  registerCatalogGoalRunner,
  resolveCatalogGoalRunner,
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
  type ObservedWarpTile,
} from './kernel-observer.ts'
import { bucketKey, chebyshevDist, distSq, findPath, hasClearLine } from './pathfinder.ts'
import { interactWithNpcService, useRedOrSpecialPortal } from './primitives.ts'

/** Canonical `A5G5` NPC, boss, wave, monster, and object constants verified from 1.13c MPQ & `D2Game.dll`. */
export const A5G5_CONSTANTS = {
  // Town & Quest NPCs
  MALAH_TOWN: 513, // 0x201 malah (free HP/Mana full heal in L109)
  TYRAEL_WORLDSTONE: 521, // 0x209 tyrael3 (spawns in L132 on Baal death)
  // Bosses, unkillable presets, tentacles, and waves
  BAAL_THRONE: 543, // 0x21F baalthrone (killable=0, Throne wave orchestrator)
  BAAL_THRONE_WALK: 559, // 0x22F morph target after wave 5 walking into Obj 563
  BAAL_CRAB: 544, // 0x220 baalcrab (L132 boss)
  BAAL_CLONE: 570, // 0x23A baalclone (L132 decoy clone)
  BAAL_TAUNT: 545, // 0x221 baaltaunt (killable=0, Def 1074..1077 Baal Prev * DS1 preset)
  BAAL_TENTACLE_1: 562, // 0x232 baaltentacle1 (L132 Baal summon)
  WAVE_1_COLENZO: 62, // fallenshaman5 (SU#61, 70% Fire res)
  WAVE_2_ACHMEL: 105, // unraveler5 (SU#62)
  WAVE_3_BARTUC: 557, // baalhighpriest (SU#63)
  WAVE_4_VENTAR: 558, // venomlord (SU#64, 70% Fire res)
  WAVE_5_LISTER: 571, // baalminion1 (SU#65, 50% Fire / 50% Cold res, 0% Light res)
  // Objects
  WORLDSTONE_PORTAL_OBJ: 563, // L131 -> L132 portal (OperateFn 70, stays animMode 1; unlocked via pQuestDataEx[+0x86]=1 once Baal enters)
  DESTRUCTIONS_END_PORTAL_OBJ: 565, // L132 -> L109 endgame portal (OperateFn 72, S2C 0x61 0x07)
  // Fixed L109 Harrogath landmarks (townWest.ds1)
  L109_WAYPOINT: { x: 5114, y: 5069 } as ObservedPoint,
  L109_MALAH: { x: 5082, y: 5030 } as ObservedPoint,
  // Fixed L131 Throne & L132 Worldstone fallback anchors (wthrone.ds1 / wstone01.ds1)
  L131_THRONE_ANCHOR: { x: 15092, y: 5036 } as ObservedPoint,
  L132_BAAL_ANCHOR: { x: 15134, y: 5900 } as ObservedPoint,
} as const

const A5G5_ALLOWED_LEVEL_SET: ReadonlySet<number> = new Set([109, 128, 129, 130, 131, 132])

const FIRE_RESIST_CLASS_SET: ReadonlySet<number> = new Set([
  A5G5_CONSTANTS.WAVE_1_COLENZO, // 70% Fire
  A5G5_CONSTANTS.WAVE_4_VENTAR, // 70% Fire
  A5G5_CONSTANTS.WAVE_5_LISTER, // 50% Fire, 50% Cold, 0% Light
  466, // suicideminion6 (35% Fire)
])

const COLD_RESIST_CLASS_SET: ReadonlySet<number> = new Set([
  A5G5_CONSTANTS.WAVE_5_LISTER, // 50% Cold
  A5G5_CONSTANTS.BAAL_CRAB, // 33% Cold
  547,
  548,
  549, // putriddefiler2..4 (33% Cold/Fire)
])

const WAVE_BOSS_PRIORITY_SET: ReadonlySet<number> = new Set([
  A5G5_CONSTANTS.WAVE_1_COLENZO,
  A5G5_CONSTANTS.WAVE_2_ACHMEL,
  A5G5_CONSTANTS.WAVE_3_BARTUC,
  A5G5_CONSTANTS.WAVE_4_VENTAR,
  A5G5_CONSTANTS.WAVE_5_LISTER,
  A5G5_CONSTANTS.BAAL_CRAB,
])

const SUICIDE_MINION_CLASS_SET: ReadonlySet<number> = new Set([
  461, 462, 463, 464, 465, 466, 467, 468,
])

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

type A5G5EdgeKind = 'wp' | 'warp' | 'worldstone-portal'

export interface A5G5LevelEdge {
  readonly to: number
  readonly kind: A5G5EdgeKind
}

/**
 * Strictly disjoint `A5G5` level connectivity graph (`L109 <-> L129 <-> L128`, `L129 <-> L130 <-> L131 -> L132`).
 * Never connects to `L110..L127`.
 */
const A5G5_LEVEL_GRAPH: ReadonlyMap<number, readonly A5G5LevelEdge[]> = new Map([
  [109, [{ to: 129, kind: 'wp' }]],
  [128, [{ to: 129, kind: 'warp' }]],
  [
    129,
    [
      { to: 109, kind: 'wp' },
      { to: 128, kind: 'warp' },
      { to: 130, kind: 'warp' },
    ],
  ],
  [
    130,
    [
      { to: 129, kind: 'warp' },
      { to: 131, kind: 'warp' },
    ],
  ],
  [
    131,
    [
      { to: 130, kind: 'warp' },
      { to: 132, kind: 'worldstone-portal' },
    ],
  ],
  [132, []],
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

/** Shortest deterministic BFS path inside `A5G5_LEVEL_GRAPH`. */
export function findA5G5LevelPath(
  fromArea: number,
  toArea: number,
  forbiddenAreas?: ReadonlySet<number>,
): readonly A5G5LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: A5G5LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = A5G5_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      if (forbiddenAreas !== undefined && edge.to !== goal && forbiddenAreas.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: A5G5LevelEdge[] = []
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

function findRoomAt(rooms2: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) {
      return r
    }
  }
  return undefined
}

function isTargetableHostile(m: ObservedMonster, levelId: number): boolean {
  return (
    m.levelId === levelId &&
    m.isHostile &&
    m.isKillable &&
    !m.isDead &&
    !m.isNpc &&
    m.classId !== A5G5_CONSTANTS.BAAL_THRONE &&
    m.classId !== A5G5_CONSTANTS.BAAL_THRONE_WALK &&
    m.classId !== A5G5_CONSTANTS.BAAL_TAUNT
  )
}

const lastHpPotFrameByDriver = new WeakMap<BotDriver, number>()
const lastMpPotFrameByDriver = new WeakMap<BotDriver, number>()

function maintainCombatVitals(
  driver: BotDriver,
  levelId: number,
  endFrame: number,
  urgentHpPct = 52,
): void {
  if (levelId === 109 || driver.frame >= endFrame) return
  driver.drinkPotionIfNeeded({ hpPct: 68, manaPct: 35, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  const urgentHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * urgentHpPct
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 72
  const needMana = plr.maxMana > 0 && plr.mana * 100 < plr.maxMana * 35
  const items = readPlayerInventoryItems(driver.adapter)
  const lastHpF = lastHpPotFrameByDriver.get(driver) ?? -1000
  const lastMpF = lastMpPotFrameByDriver.get(driver) ?? -1000

  if (urgentHp) {
    const invRejuv = items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
    if (invRejuv !== undefined) {
      driver.useInventoryItem(invRejuv.unitId)
    } else if (driver.frame - lastHpF >= 35) {
      const invHp = items.find((it) => it.isInventory && HEAL_POTION_CODES.has(it.code))
      if (invHp !== undefined) {
        driver.useInventoryItem(invHp.unitId)
        lastHpPotFrameByDriver.set(driver, driver.frame)
      }
    }
  } else if (needHp && driver.frame - lastHpF >= 45) {
    // Only drink HoT healing potions (`hp1..hp5`) for moderate damage; NEVER waste `rvl` at 70% HP!
    const invHp = items.find(
      (it) => it.isInventory && HEAL_POTION_CODES.has(it.code) && it.code !== 'rvl' && it.code !== 'rvs',
    )
    if (invHp !== undefined) {
      driver.useInventoryItem(invHp.unitId)
      lastHpPotFrameByDriver.set(driver, driver.frame)
    }
  }
  if (needMana && driver.frame < endFrame) {
    const pAfterHp = driver.observePlayer()
    if (pAfterHp.maxMana > 0 && pAfterHp.mana * 100 < pAfterHp.maxMana * 35) {
      const invMp =
        driver.frame - lastMpF >= 45
          ? items.find(
              (it) =>
                it.isInventory &&
                MANA_POTION_CODES.has(it.code) &&
                it.code !== 'rvl' &&
                it.code !== 'rvs',
            )
          : undefined
      if (invMp !== undefined) {
        driver.useInventoryItem(invMp.unitId)
        lastMpPotFrameByDriver.set(driver, driver.frame)
      } else if (pAfterHp.mana * 100 < pAfterHp.maxMana * 16) {
        const invRejuv = items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
        if (invRejuv !== undefined) {
          driver.useInventoryItem(invRejuv.unitId)
        }
      }
    }
  }
  if (driver.frame >= endFrame) return

  const beltHp = items.filter((it) => it.isBelt && HEAL_POTION_CODES.has(it.code)).length
  const beltMp = items.filter((it) => it.isBelt && MANA_POTION_CODES.has(it.code)).length
  const invHpCount = items.filter((it) => it.isInventory && HEAL_POTION_CODES.has(it.code)).length
  const tscCount = items.filter((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk')).length
  const wantHpPot = beltHp < 4 || invHpCount < 4 || needHp
  const wantMpPot = beltMp < 3 || needMana || plr.mana < 220
  const wantTsc = tscCount < 3
  if (wantHpPot || wantMpPot || wantTsc) {
    const pNow = driver.observePlayer()
    const units = readActiveUnits(driver.adapter)
    const immediateDanger = units.monsters.some(
      (m) => isTargetableHostile(m, levelId) && chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
    )
    if (!immediateDanger) {
      const nearPot = units.groundItems
        .filter(
          (g) =>
            g.levelId === levelId &&
            ((wantHpPot && HEAL_POTION_CODES.has(g.code)) ||
              (wantMpPot && MANA_POTION_CODES.has(g.code)) ||
              (wantTsc && g.code === 'tsc')) &&
            distSq(pNow.x, pNow.y, g.x, g.y) <= 16 * 16,
        )
        .sort((a, b) => distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y))[0]
      if (nearPot !== undefined) {
        driver.pickupGroundItem(nearPot.code, {
          maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
        })
      }
    }
  }
}

function findSafeKiteTile(
  driver: BotDriver,
  levelId: number,
  hostiles: readonly ObservedMonster[],
  anchor?: ObservedPoint,
  bounds?: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)

  const dirs: readonly (readonly [number, number])[] = [
    [1, 0], [1, 1], [0, 1], [-1, 1],
    [-1, 0], [-1, -1], [0, -1], [1, -1],
  ]
  const radii = [9, 14] as const
  const cands: Array<{ readonly x: number; readonly y: number; readonly score: number }> = []

  for (let ri = 0; ri < radii.length; ri++) {
    const rad = radii[ri]!
    for (let di = 0; di < dirs.length; di++) {
      const [dx, dy] = dirs[di]!
      const norm = Math.hypot(dx, dy)
      const cx = plr.x + Math.round((dx * rad) / norm)
      const cy = plr.y + Math.round((dy * rad) / norm)
      if (
        bounds !== undefined &&
        (cx < bounds.minX || cx > bounds.maxX || cy < bounds.minY || cy > bounds.maxY)
      ) {
        continue
      }
      const mask = grid.getMask(cx, cy)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (grid.getLevelIdAt(cx, cy) !== levelId) continue
      if (findRoomAt(rooms2, cx, cy) === undefined) continue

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
      if (minHostileDist < 8) score -= (8 - minHostileDist) * 28
      if (walksIntoCloseHostile) score -= 140
      if (anchor !== undefined) {
        const dAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dAnchor > 22) score -= (dAnchor - 22) * 8
        else if (dAnchor < 8) score -= (8 - dAnchor) * 4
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
      allowedLevelIds: new Set<number>([levelId]),
    })
    if (path.reachedGoal) {
      return { x: c.x, y: c.y }
    }
  }
  return null
}

/**
 * Deterministic Sorceress hit-and-kite combat helper tuned for Worldstone Keep (`L128..L130`),
 * Throne of Destruction waves (`L131`), and Worldstone Chamber Baal (`L132`):
 * - Strictly targets `isTargetableHostile` (automatically excluding unkillable `543:baalthrone`,
 *   `559`, and `545:baaltaunt`).
 * - Uses **Static Field (`42`)** on high-HP wave packs & Baal Crab (`544:baalcrab`, `6,336` HP),
 *   respecting `holdBaalKillUntilTentacle` so `562:baaltentacle1` gets a window to spawn in `L132`.
 * - Switches to **Chain Lightning (`53`)** + **Frozen Orb (`64`)** against Fire-resistant
 *   Colenzo (`62`), Ventar (`558`), and Lister (`571`).
 */
function kiteAndEngageA5G5(
  driver: BotDriver,
  levelId: number,
  opts: {
    readonly maxFrames: number
    readonly searchRadius?: number | undefined
    readonly primarySkillId?: number | undefined
    readonly targetClassIds?: readonly number[] | undefined
    readonly priorityClassIds?: readonly number[] | undefined
    readonly anchor?: ObservedPoint | undefined
    readonly stopWhen?: (() => boolean) | undefined
    readonly reserveFrames?: number | undefined
    readonly conserveMana?: boolean | undefined
    readonly useStaticField?: boolean | undefined
    readonly holdBaalKill?: (() => boolean) | undefined
  },
): { readonly killedOrCleared: boolean; readonly framesUsed: number } {
  const startFrame = driver.frame
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const endFrame = Math.min(driver.maxFrames - reserve, startFrame + Math.max(0, opts.maxFrames | 0))
  const searchRadius = opts.searchRadius !== undefined ? opts.searchRadius : 24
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
  const hasStaticField = hasSkill(42)
  const hasFrostNova = hasSkill(44)
  const hasTeleport = hasSkill(54)
  const staticLevel =
    plrInit.learnedSkills.find((s) => s.skillId === 42 && s.itemGuid === 0xffffffff)?.level ?? 0
  // D2 1.13c Static Field radius in subtiles: approx (4 + (slvl - 1) * 2) * 1.5 -> ~6 at lv2, ~10 at lv4.
  const staticRange = hasStaticField ? Math.max(5, 4 + staticLevel) : 0

  let lastOrbFrame = -100
  let lastCastFrame = -100
  let lastFrostNovaFrame = -100
  let kitesSinceLastCast = 0
  let prevIterHp = plrInit.hp

  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }
    const p = driver.observePlayer()
    if (p.areaId !== levelId || p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
    }
    const highBurstBossPresent = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        isTargetableHostile(m, levelId) &&
        (m.classId === A5G5_CONSTANTS.WAVE_5_LISTER || m.classId === A5G5_CONSTANTS.BAAL_CRAB),
    )
    maintainCombatVitals(driver, levelId, endFrame, highBurstBossPresent ? 68 : 52)
    if (driver.frame >= endFrame) break

    const pNow = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const center = opts.anchor ?? { x: pNow.x, y: pNow.y }
    const allUnitsInArea = readActiveUnits(driver.adapter).monsters.filter((m) =>
      isTargetableHostile(m, levelId),
    )
    const allHostiles = allUnitsInArea.filter(
      (m) =>
        distSq(pNow.x, pNow.y, m.x, m.y) <= searchRadiusSq ||
        distSq(center.x, center.y, m.x, m.y) <= searchRadiusSq,
    )
    const hostiles =
      targetSet !== undefined
        ? allHostiles.filter((m) => targetSet.has(m.classId))
        : allHostiles
    if (hostiles.length === 0) {
      return { killedOrCleared: true, framesUsed: driver.frame - startFrame }
    }

    hostiles.sort((a, b) => {
      const aPrio = prioritySet !== undefined && prioritySet.has(a.classId) ? 0 : 1
      const bPrio = prioritySet !== undefined && prioritySet.has(b.classId) ? 0 : 1
      if (aPrio !== bPrio) return aPrio - bPrio
      // Prefer Baal Crab (`544`) over Baal Clone (`570`) or tentacles (`562..566`) when fighting Baal.
      const aBaal = a.classId === A5G5_CONSTANTS.BAAL_CRAB ? 0 : 1
      const bBaal = b.classId === A5G5_CONSTANTS.BAAL_CRAB ? 0 : 1
      if (aBaal !== bBaal) return aBaal - bBaal
      const aWavePrio = WAVE_BOSS_PRIORITY_SET.has(a.classId) ? 0 : 1
      const bWavePrio = WAVE_BOSS_PRIORITY_SET.has(b.classId) ? 0 : 1
      if (aWavePrio !== bWavePrio) return aWavePrio - bWavePrio
      // Focus-fire the weakest Minion of Destruction (`571`) so regenerating minions drop rapidly.
      if (
        a.classId === A5G5_CONSTANTS.WAVE_5_LISTER &&
        b.classId === A5G5_CONSTANTS.WAVE_5_LISTER &&
        a.hp !== b.hp
      ) {
        return a.hp - b.hp
      }
      const aSuic =
        SUICIDE_MINION_CLASS_SET.has(a.classId) && chebyshevDist(pNow.x, pNow.y, a.x, a.y) <= 10
          ? 0
          : 1
      const bSuic =
        SUICIDE_MINION_CLASS_SET.has(b.classId) && chebyshevDist(pNow.x, pNow.y, b.x, b.y) <= 10
          ? 0
          : 1
      if (aSuic !== bSuic) return aSuic - bSuic
      return distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId
    })

    let nearestHostileDist = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < allHostiles.length; i++) {
      const d = chebyshevDist(pNow.x, pNow.y, allHostiles[i]!.x, allHostiles[i]!.y)
      if (d < nearestHostileDist) nearestHostileDist = d
    }

    const prioTargetWithLos =
      prioritySet !== undefined
        ? hostiles.find(
            (m) =>
              prioritySet.has(m.classId) &&
              hasClearLine(grid, pNow.x, pNow.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
          )
        : undefined
    const anyTargetWithLos = hostiles.find((m) =>
      hasClearLine(grid, pNow.x, pNow.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C),
    )
    const prioTarget =
      prioritySet !== undefined
        ? hostiles.find((m) => prioritySet.has(m.classId))
        : undefined
    const target = prioTargetWithLos ?? anyTargetWithLos ?? prioTarget ?? hostiles[0]!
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

    // Hold Baal Crab at <= 900 HP briefly only if 562:baaltentacle1 hasn't spawned yet.
    const holdingBaalForTentacle =
      target.classId === A5G5_CONSTANTS.BAAL_CRAB &&
      opts.holdBaalKill !== undefined &&
      opts.holdBaalKill() &&
      target.hp <= 900

    if (holdingBaalForTentacle) {
      // Wait and stay at safe medium range so Baal has time to summon 562:baaltentacle1!
      if (nearestHostileDist <= 7) {
        const kitePt = findSafeKiteTile(driver, levelId, allHostiles, opts.anchor)
        if (kitePt !== null && driver.frame + 4 < endFrame) {
          driver.walkTo(kitePt.x, kitePt.y, {
            arrivalRadius: 3,
            maxFrames: Math.min(18, Math.max(0, endFrame - driver.frame)),
            engageBlockingMonsters: false,
            allowedLevelIds: new Set<number>([levelId]),
            stopWhen: opts.stopWhen,
          })
          continue
        }
      }
      if (safeStepFrames(driver, 10, opts.stopWhen, reserve) <= 0) break
      continue
    }

    // In Normal difficulty, Static Field (`42`) has no HP floor (reduces bosses by 25% current HP per cast).
    // Use Static Field aggressively on Baal Crab (`544`, ~26,484 HP) while we still have `rvl` safety margin,
    // then switch to safe long-range Teleport + Frozen Orb + Fire Ball for the final ~3,000 HP!
    const hasRejuvNow = readPlayerInventoryItems(driver.adapter).some(
      (it) => (it.isInventory || it.isBelt) && (it.code === 'rvl' || it.code === 'rvs'),
    )
    const wantStatic =
      opts.useStaticField === true &&
      hasStaticField &&
      hasRejuvNow &&
      pNow.mana >= 10 &&
      pNow.hp * 100 >= pNow.maxHp * 65 &&
      target.classId === A5G5_CONSTANTS.BAAL_CRAB &&
      target.hp > 2800

    const needKiteForMana = pNow.mana < (wantStatic ? 10 : 14)
    const isThroneWaveFight = levelId === 131 && opts.useStaticField === true
    const hasLister = allHostiles.some((m) => m.classId === A5G5_CONSTANTS.WAVE_5_LISTER)
    const takingRangedBurst =
      prevIterHp - pNow.hp >= 28 &&
      (allHostiles.some(
        (m) =>
          m.classId === A5G5_CONSTANTS.WAVE_3_BARTUC ||
          m.classId === A5G5_CONSTANTS.WAVE_4_VENTAR ||
          m.classId === A5G5_CONSTANTS.BAAL_CRAB,
      ) ||
        pNow.hp * 100 < pNow.maxHp * 65)
    prevIterHp = pNow.hp
    const meleeDangerThreshold = wantStatic
      ? 3
      : target.classId === A5G5_CONSTANTS.BAAL_CRAB
        ? 9
        : hasLister
          ? 9
          : isThroneWaveFight
            ? 8
            : 6
    const allowKiteNow = kitesSinceLastCast < 1 || nearestHostileDist <= 4
    if (
      needKiteForMana ||
      (allowKiteNow && (nearestHostileDist <= meleeDangerThreshold || takingRangedBurst))
    ) {
      // Keep Throne Room wave kiting strictly inside the wide central Throne nave
      // (`x in [15078..15106]`, `y in [5036..5072]`) so we NEVER get trapped behind the throne,
      // never wake side-wing Blood Lords, and never lure waves past Baal's 64-tile scan radius!
      const throneBounds = isThroneWaveFight
        ? { minX: 15078, maxX: 15106, minY: 5036, maxY: 5072 }
        : undefined
      const kiteAnchor = hasLister
        ? {
            x: pNow.x < 15092 ? 15102 : 15082,
            y: pNow.y < 5055 ? 5068 : 5040,
          }
        : (opts.anchor ?? { x: target.x, y: target.y })
      const kitePt = findSafeKiteTile(driver, levelId, allHostiles, kiteAnchor, throneBounds)
      // When fighting Baal Crab (`544`), teleport-kite away if HP dropped or Baal/tentacles crowd us.
      const baalTeleportKite =
        target.classId === A5G5_CONSTANTS.BAAL_CRAB &&
        (nearestHostileDist <= 4 || pNow.hp * 100 < pNow.maxHp * 62)
      if (kitePt !== null && driver.frame + 4 < endFrame) {
        if (
          hasTeleport &&
          pNow.mana >= 24 &&
          (levelId === 131 || levelId === 132) &&
          (nearestHostileDist <= 6 || hasLister || baalTeleportKite)
        ) {
          // Instant Teleport (`54`) bypasses Lister / Baal body-blocking & Smite stunlock cleanly!
          if (pNow.rightSkillId !== 54) {
            safeSelectSkill(driver, 'right', 54)
          }
          if (driver.frame < endFrame) {
            driver.sendC2S(encodeRightSkillOnLocation(kitePt.x, kitePt.y))
            safeStepFrames(
              driver,
              12,
              () =>
                (opts.stopWhen !== undefined && opts.stopWhen()) ||
                driver.observePlayer().hp <= 0 ||
                (driver.observePlayer().animMode !== 10 &&
                  chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, pNow.x, pNow.y) >= 3),
              reserve,
            )
            const pAfterTele = driver.observePlayer()
            if (chebyshevDist(pAfterTele.x, pAfterTele.y, pNow.x, pNow.y) >= 2) {
              kitesSinceLastCast++
              continue
            }
          }
        }
        const fBeforeKite = driver.frame
        driver.walkTo(kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(16, Math.max(0, endFrame - driver.frame)),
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
          kitesSinceLastCast++
          continue
        }
      }
      if (needKiteForMana) {
        if (safeStepFrames(driver, 10, opts.stopWhen, reserve) <= 0) break
        continue
      }
    }

    const isBossFocus =
      target.classId === A5G5_CONSTANTS.BAAL_CRAB ||
      (prioritySet !== undefined && prioritySet.has(target.classId))
    const maxCastRange = wantStatic ? staticRange : isBossFocus ? 20 : 17
    if (((!wantStatic && !targetHasLos) || targetDist > maxCastRange) && driver.frame + 4 < endFrame) {
      const fBeforeWalk = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: wantStatic ? Math.max(3, staticRange - 2) : isBossFocus ? 13 : 10,
        maxFrames: Math.min(55, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: new Set<number>([levelId]),
        stopWhen: () => {
          if (opts.stopWhen !== undefined && opts.stopWhen()) return true
          const pw = driver.observePlayer()
          if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
          const wGrid = readLoadedCollisionGrid(driver.adapter)
          const liveM = readActiveUnits(driver.adapter).monsters.filter((m) =>
            isTargetableHostile(m, levelId),
          )
          const curT = liveM.find((m) => m.unitId === target.unitId)
          if (wantStatic) {
            if (pw.hp * 100 < pw.maxHp * 40) return true
            return curT !== undefined && chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= staticRange - 1
          }
          const dangerRad = isBossFocus ? 4 : 7
          if (liveM.some((m) => chebyshevDist(pw.x, pw.y, m.x, m.y) <= dangerRad)) return true
          return (
            curT !== undefined &&
            chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= (isBossFocus ? 18 : 15) &&
            hasClearLine(wGrid, pw.x, pw.y, curT.x, curT.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > fBeforeWalk) {
        continue
      }
    }

    const orbReady =
      hasOrb &&
      driver.frame - lastOrbFrame >= 27 &&
      pNow.mana >=
        (target.classId === A5G5_CONSTANTS.WAVE_5_LISTER ||
        target.classId === A5G5_CONSTANTS.BAAL_CRAB
          ? 32
          : allHostiles.length >= 2
            ? 45
            : 140)
    const targetFireRes = FIRE_RESIST_CLASS_SET.has(target.classId)
    const targetColdRes = COLD_RESIST_CLASS_SET.has(target.classId)
    const closeThreats = allHostiles.filter(
      (m) => chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
    ).length

    let chosenSkill: number | undefined
    if (
      wantStatic &&
      hasFrostNova &&
      closeThreats >= 3 &&
      driver.frame - lastFrostNovaFrame >= 75 &&
      pNow.mana >= 18
    ) {
      chosenSkill = 44
    } else if (wantStatic && targetDist <= staticRange + 1 && pNow.mana >= 9) {
      chosenSkill = 42
    } else if (opts.conserveMana === true) {
      chosenSkill = hasChainLit ? 53 : hasFireBall ? 47 : 36
    } else if (targetFireRes) {
      if (orbReady) {
        chosenSkill = 64
      } else if (
        target.classId === A5G5_CONSTANTS.WAVE_5_LISTER &&
        hasFireBall &&
        pNow.mana >= 12 &&
        pNow.mana < 120
      ) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 18) chosenSkill = 53
      else if (hasFireBall && pNow.mana >= 12) chosenSkill = 47
      else if (hasFireBolt && pNow.mana >= 4) chosenSkill = 36
    } else if (targetColdRes) {
      if (target.classId === A5G5_CONSTANTS.BAAL_CRAB && orbReady) {
        chosenSkill = 64
      } else if (hasFireBall && pNow.mana >= 12 && (target.classId === A5G5_CONSTANTS.BAAL_CRAB || allHostiles.length === 1)) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 18 && allHostiles.length >= 2) {
        chosenSkill = 53
      } else if (hasFireBall && pNow.mana >= 12) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 18) {
        chosenSkill = 53
      } else if (orbReady) {
        chosenSkill = 64
      } else if (hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (
      opts.primarySkillId === 47 &&
      hasFireBall &&
      pNow.mana >= 14 &&
      (driver.frame - lastOrbFrame < 27 || allHostiles.length === 1 || pNow.mana < 100)
    ) {
      chosenSkill = 47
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
    kitesSinceLastCast = 0
    if (chosenSkill === 64) lastOrbFrame = driver.frame
    if (chosenSkill === 44) lastFrostNovaFrame = driver.frame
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
      11,
      () => {
        if (opts.stopWhen !== undefined && opts.stopWhen()) return true
        const pw = driver.observePlayer()
        return pw.hp <= 0 || pw.hp * 100 < pw.maxHp * 75 || pw.animMode !== 10
      },
      reserve,
    )
    if (!ensureFrameProgress()) break
  }

  return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
}

/**
 * Deterministic same-level frontier navigator over the loaded walkable collision grid for `L109`
 * and `L128..L132`, automatically clearing hostile packs blocking hallways.
 */
function navigateA5G5SameLevelFrontier(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadius?: number | undefined
    readonly conserveMana?: boolean | undefined
    readonly rushMode?: boolean | undefined
    readonly primarySkillId?: number | undefined
    readonly bucketSize?: number | undefined
    readonly preferNearest?: boolean | undefined
    readonly useStaticField?: boolean | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames, driver.frame + Math.max(0, opts.maxFrames | 0))
  const visited = new Set<string>()
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const allowPt = (x: number, y: number): boolean => findRoomAt(rooms2, x, y) !== undefined
  const bucketSz = opts.bucketSize !== undefined ? opts.bucketSize : 14
  const allowedLevels = new Set<number>([levelId])
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const

  let stalls = 0
  let prevX = -1
  let prevY = -1
  let lastEngageEndFrame = -100

  while (driver.frame < endFrame && !opts.stopWhen()) {
    const iterStartFrame = driver.frame
    const plr = driver.observePlayer()
    if (plr.areaId !== levelId || plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) {
      break
    }

    if (levelId !== 109) {
      const highBurstBossPresent = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        isTargetableHostile(m, levelId) &&
        (m.classId === A5G5_CONSTANTS.WAVE_5_LISTER || m.classId === A5G5_CONSTANTS.BAAL_CRAB),
    )
    maintainCombatVitals(driver, levelId, endFrame, highBurstBossPresent ? 68 : 52)
      if (driver.frame >= endFrame || opts.stopWhen()) break
    }

    const pFresh = driver.observePlayer()
    if (levelId !== 109 && opts.engageBlockingMonsters !== false && pFresh.mana >= 14) {
      const rushEngageCooldownOk = opts.rushMode !== true || driver.frame - lastEngageEndFrame >= 24
      const engRad =
        opts.rushMode === true ? 6 : opts.engageRadius !== undefined ? opts.engageRadius : 14
      const gridNow = readLoadedCollisionGrid(driver.adapter)
      const blocking = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          isTargetableHostile(m, levelId) &&
          distSq(pFresh.x, pFresh.y, m.x, m.y) <= engRad * engRad &&
          (distSq(pFresh.x, pFresh.y, m.x, m.y) <= 7 * 7 ||
            hasClearLine(gridNow, pFresh.x, pFresh.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
      )
      if (blocking && rushEngageCooldownOk) {
        kiteAndEngageA5G5(driver, levelId, {
          searchRadius: opts.rushMode === true ? 9 : Math.max(engRad + 4, 18),
          primarySkillId: opts.primarySkillId,
          anchor: { x: pFresh.x, y: pFresh.y },
          maxFrames: Math.min(opts.rushMode === true ? 45 : 150, Math.max(0, endFrame - driver.frame)),
          stopWhen: opts.stopWhen,
          reserveFrames: 0,
          conserveMana: opts.conserveMana,
          useStaticField: opts.useStaticField,
        })
        lastEngageEndFrame = driver.frame
        if (opts.stopWhen() || driver.frame >= endFrame) break
      }
    }

    const pAfterCombat = driver.observePlayer()
    const curTarget = typeof target === 'function' ? target() : target
    visited.add(bucketKey(pAfterCombat.x, pAfterCombat.y, bucketSz))

    const grid = readLoadedCollisionGrid(driver.adapter)
    const directPath =
      grid.getMask(curTarget.x, curTarget.y) !== null
        ? findPath(grid, { x: pAfterCombat.x, y: pAfterCombat.y }, curTarget, {
            arrivalRadius: 5,
            maxNodes: 2500,
            allowedLevelIds: allowedLevels,
          })
        : null

    let goal: ObservedPoint | null = directPath !== null && directPath.reachedGoal ? curTarget : null

    if (goal === null) {
      const qx: number[] = [pAfterCombat.x]
      const qy: number[] = [pAfterCombat.y]
      const seen = new Set<number>([(pAfterCombat.x & 0xffff) | ((pAfterCombat.y & 0xffff) << 16)])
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
              touchesUnloaded = true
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
        if (cx === pAfterCombat.x && cy === pAfterCombat.y) continue
        const bk = bucketKey(cx, cy, bucketSz)
        if (!visited.has(bk)) {
          const score =
            opts.preferNearest === true
              ? distSq(cx, cy, pAfterCombat.x, pAfterCombat.y)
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
      if (visited.size > 1) {
        visited.clear()
        visited.add(bucketKey(pAfterCombat.x, pAfterCombat.y, bucketSz))
        if (driver.stepFrames(1) <= 0) break
        continue
      }
      break
    }

    const walkStop =
      levelId !== 109 && opts.rushMode === true
        ? () => {
            if (opts.stopWhen()) return true
            const pWalk = driver.observePlayer()
            if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
            if (pWalk.maxHp > 0 && pWalk.hp * 100 < pWalk.maxHp * 78) {
              const hasHeal = readPlayerInventoryItems(driver.adapter).some(
                (it) => (it.isBelt || it.isInventory) && HEAL_POTION_CODES.has(it.code),
              )
              if (hasHeal) return true
            }
            if (driver.frame - lastEngageEndFrame >= 24 && pWalk.mana >= 12) {
              return readActiveUnits(driver.adapter).monsters.some(
                (m) =>
                  isTargetableHostile(m, levelId) && distSq(pWalk.x, pWalk.y, m.x, m.y) <= 4 * 4,
              )
            }
            return false
          }
        : levelId !== 109 && opts.engageBlockingMonsters !== false
          ? () => {
              if (opts.stopWhen()) return true
              const pWalk = driver.observePlayer()
              if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
              const inCooldown = opts.conserveMana === true && driver.frame - lastEngageEndFrame < 15
              const wGrid = readLoadedCollisionGrid(driver.adapter)
              const stopRad = inCooldown ? 6 : opts.engageRadius !== undefined ? opts.engageRadius : 12
              const minWalkMana = opts.conserveMana === true ? 18 : 20
              return (
                pWalk.mana >= minWalkMana &&
                readActiveUnits(driver.adapter).monsters.some(
                  (m) =>
                    isTargetableHostile(m, levelId) &&
                    distSq(pWalk.x, pWalk.y, m.x, m.y) <= stopRad * stopRad &&
                    (distSq(pWalk.x, pWalk.y, m.x, m.y) <= 6 * 6 ||
                      hasClearLine(wGrid, pWalk.x, pWalk.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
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
      stalls++
      if (
        stalls >= 3 &&
        levelId !== 109 &&
        opts.engageBlockingMonsters === false &&
        pNow.mana >= 12 &&
        driver.frame + 15 < endFrame
      ) {
        const blocker = readActiveUnits(driver.adapter).monsters.some(
          (m) => isTargetableHostile(m, levelId) && distSq(pNow.x, pNow.y, m.x, m.y) <= 7 * 7,
        )
        if (blocker) {
          kiteAndEngageA5G5(driver, levelId, {
            searchRadius: 10,
            primarySkillId: 53,
            anchor: { x: pNow.x, y: pNow.y },
            maxFrames: Math.min(50, Math.max(0, endFrame - driver.frame)),
            stopWhen: opts.stopWhen,
            reserveFrames: 0,
          })
          stalls = 0
          continue
        }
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

function walkToHarrogathLandmark(
  driver: BotDriver,
  landmark: ObservedPoint,
  opts: {
    readonly maxFrames?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly arrivalRadius?: number | undefined
  } = {},
): boolean {
  if (driver.currentAreaId !== 109) return false
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const maxFrames = opts.maxFrames !== undefined ? opts.maxFrames : 320
  const arrRad = opts.arrivalRadius !== undefined ? opts.arrivalRadius : 5
  const reached = (): boolean => {
    const p = driver.observePlayer()
    return p.areaId === 109 && chebyshevDist(p.x, p.y, landmark.x, landmark.y) <= arrRad
  }
  if (reached()) return true
  return navigateA5G5SameLevelFrontier(driver, 109, landmark, {
    stopWhen: reached,
    maxFrames: capBudget(driver, maxFrames, reserve),
    engageBlockingMonsters: false,
  })
}

/**
 * Traverse a dungeon stair warp (`UNIT_TILE`) from `curLvl` to `destLvl` inside `L128..L131`.
 */
function traverseA5G5Warp(
  driver: BotDriver,
  destLvl: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadius?: number | undefined
    readonly conserveMana?: boolean | undefined
    readonly rushMode?: boolean | undefined
  } = {},
): boolean {
  const curLvl = driver.currentAreaId
  if (curLvl === destLvl) return true
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 1400
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  const findLoadedWarp = (): ObservedWarpTile | undefined =>
    readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === curLvl && w.destLevelId === destLvl,
    )

  const rooms2 = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === destLvl))
  const warpTargetPt: ObservedPoint | null =
    warpRoom !== undefined
      ? (() => {
          const warpEntry = warpRoom.warps.find((w) => w.destLevelId === destLvl)
          const preset =
            warpEntry !== undefined
              ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
              : warpRoom.presets.find((p) => p.unitType === 5)
          return preset !== undefined
            ? { x: preset.x, y: preset.y }
            : { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }
        })()
      : null

  if (warpTargetPt !== null && driver.frame < endFrame) {
    navigateA5G5SameLevelFrontier(
      driver,
      curLvl,
      () => {
        const w = findLoadedWarp()
        return w !== undefined ? { x: w.x, y: w.y } : warpTargetPt
      },
      {
        stopWhen: () => {
          if (driver.currentAreaId === destLvl) return true
          const w = findLoadedWarp()
          if (w === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, w.x, w.y) <= 10
        },
        maxFrames: Math.max(0, endFrame - driver.frame - 120),
        engageBlockingMonsters: opts.engageBlockingMonsters !== false,
        engageRadius: opts.engageRadius,
        conserveMana: opts.conserveMana,
        rushMode: opts.rushMode,
        primarySkillId: opts.primarySkillId,
      },
    )
  }

  if (driver.currentAreaId === destLvl) {
    recordVisitedLevel(visited, destLvl)
    return true
  }

  // Clear immediate threats sitting right on the stairs so `enterWarp` clicks cleanly.
  const loadedW = findLoadedWarp()
  if (
    opts.engageBlockingMonsters !== false &&
    opts.rushMode !== true &&
    loadedW !== undefined &&
    driver.frame + 40 < endFrame
  ) {
    const closeThreats = readActiveUnits(driver.adapter).monsters.some(
      (m) => isTargetableHostile(m, curLvl) && distSq(loadedW.x, loadedW.y, m.x, m.y) <= 12 * 12,
    )
    if (closeThreats) {
      kiteAndEngageA5G5(driver, curLvl, {
        searchRadius: 16,
        primarySkillId: opts.primarySkillId,
        anchor: { x: loadedW.x, y: loadedW.y },
        maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame - 80)),
        reserveFrames: 0,
      })
    }
  }

  const moved = driver.enterWarp(
    { destLevelId: destLvl },
    { maxFrames: Math.max(0, endFrame - driver.frame) },
  )
  recordVisitedLevel(visited, driver.currentAreaId)
  return moved && driver.currentAreaId === destLvl
}

/**
 * Navigate deterministically within `L109` + `L128..L132`, using `L129` WP when unlocked and shorter
 * and strictly refusing to enter any level outside `A5G5`.
 */
function navigateA5G5ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
    readonly forbiddenAreas?: ReadonlySet<number> | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadius?: number | undefined
    readonly conserveMana?: boolean | undefined
    readonly rushMode?: boolean | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  if (!A5G5_ALLOWED_LEVEL_SET.has(target)) return false
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 1400
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct WP jump from L109 -> L129 when targeting any WSK/Throne level.
  if (
    driver.currentAreaId === 109 &&
    (target === 128 || target === 129 || target === 130 || target === 131) &&
    isPlayerWaypointUnlocked(driver.adapter, 129) &&
    opts.forbiddenAreas?.has(129) !== true
  ) {
    walkToHarrogathLandmark(driver, A5G5_CONSTANTS.L109_WAYPOINT, {
      maxFrames: capBudget(driver, 220, reserve),
      reserveFrames: reserve,
    })
    const jumped = driver.useWaypoint(129, {
      maxFrames: capBudget(driver, 350, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) return false
  }

  if (driver.currentAreaId === target) return true
  const path = findA5G5LevelPath(driver.currentAreaId, target, opts.forbiddenAreas)
  if (path === null) return false

  for (let i = 0; i < path.length && budgetLeft(driver, reserve) > 0; i++) {
    const edge = path[i]!
    const edgeBudget = capBudget(driver, stepCap, reserve)
    if (edgeBudget <= 0) break

    let moved = false
    if (edge.kind === 'wp') {
      if (driver.currentAreaId === 109) {
        walkToHarrogathLandmark(driver, A5G5_CONSTANTS.L109_WAYPOINT, {
          maxFrames: Math.min(220, edgeBudget),
          reserveFrames: reserve,
        })
      }
      moved = driver.useWaypoint(edge.to, { maxFrames: Math.min(350, edgeBudget) })
    } else if (edge.kind === 'worldstone-portal') {
      const res = useRedOrSpecialPortal(driver, A5G5_CONSTANTS.WORLDSTONE_PORTAL_OBJ, edge.to, {
        maxFrames: edgeBudget,
        interactAttempts: 4,
      })
      moved = res.ok && driver.currentAreaId === edge.to
    } else {
      moved = traverseA5G5Warp(driver, edge.to, visited, {
        primarySkillId: opts.primarySkillId,
        reserveFrames: reserve,
        maxFrames: edgeBudget,
        engageBlockingMonsters: opts.engageBlockingMonsters,
        engageRadius: opts.engageRadius,
        conserveMana: opts.conserveMana,
        rushMode: opts.rushMode,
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
 * Free full HP & Mana refill at Malah (`513`) in `L109` Harrogath via Town Portal (`tsc`),
 * returning straight back into `returnAreaId` through the same Town Portal.
 */
function refillAtMalahViaTownPortal(
  driver: BotDriver,
  returnAreaId: number,
  visited: number[],
  reserveFrames: number,
): boolean {
  if (driver.currentAreaId !== returnAreaId || budgetLeft(driver, reserveFrames) < 340) {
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
          o.portalDestLevelId === 109 &&
          o.animMode === 2,
      ),
    reserveFrames,
  )
  const outTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === returnAreaId && o.portalDestLevelId === 109,
  )
  if (outTp === undefined) return false
  const toTown = driver.enterPortal(outTp.unitId, {
    maxFrames: capBudget(driver, 180, reserveFrames),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  if (!toTown || driver.currentAreaId !== 109) return false

  walkToHarrogathLandmark(driver, A5G5_CONSTANTS.L109_MALAH, {
    maxFrames: capBudget(driver, 140, reserveFrames),
    reserveFrames,
    arrivalRadius: 5,
  })
  interactWithNpcService(driver, A5G5_CONSTANTS.MALAH_TOWN, {
    closeAfter: true,
    maxFrames: capBudget(driver, 120, reserveFrames),
  })

  const backTp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.isPortal && o.levelId === 109 && o.portalDestLevelId === returnAreaId,
  )
  if (backTp === undefined) return false
  const back = driver.enterPortal(backTp.unitId, {
    maxFrames: capBudget(driver, 180, reserveFrames),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  return back && driver.currentAreaId === returnAreaId
}

/**
 * Compute deterministic spatially distributed patrol targets across `L128..L131`.
 * For `L128`, `L129`, and `L130`, always prioritizes visiting the stairs-up (`Warp 81` / `Baal Prev *`)
 * room first when `545:baaltaunt` is expected so the DS1 `baaltaunt` preset loads cleanly!
 */
function buildA5G5PatrolTargets(
  driver: BotDriver,
  levelId: number,
  targetCount: number,
  expectedMonsters: readonly number[],
): readonly ObservedPoint[] {
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  if (rooms2.length === 0) return []
  const plr = driver.observePlayer()

  if (levelId === 131) {
    // Throne of Destruction: sweep central hall northward to Baal's throne room.
    const baalRoom = rooms2.find((r) =>
      r.presets.some((p) => p.unitType === 1 && p.classId === A5G5_CONSTANTS.BAAL_THRONE),
    )
    const thronePt =
      baalRoom !== undefined
        ? { x: baalRoom.subX + (baalRoom.subW >> 1), y: baalRoom.subY + (baalRoom.subH >> 1) }
        : A5G5_CONSTANTS.L131_THRONE_ANCHOR
    return [
      { x: thronePt.x, y: thronePt.y + 70 },
      { x: thronePt.x, y: thronePt.y + 35 },
      { x: thronePt.x - 16, y: thronePt.y + 20 },
      { x: thronePt.x + 16, y: thronePt.y + 20 },
      thronePt,
    ]
  }

  const ordered: ObservedPoint[] = []
  const wantBaalTaunt = expectedMonsters.includes(A5G5_CONSTANTS.BAAL_TAUNT)
  if (wantBaalTaunt && (levelId === 128 || levelId === 129 || levelId === 130)) {
    const upWarpDest = levelId === 128 ? 120 : levelId - 1
    const upRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === upWarpDest))
    if (upRoom !== undefined) {
      ordered.push({
        x: upRoom.subX + (upRoom.subW >> 1),
        y: upRoom.subY + (upRoom.subH >> 1),
      })
    }
  }

  const remaining = rooms2.map((r) => ({
    x: r.subX + (r.subW >> 1),
    y: r.subY + (r.subH >> 1),
  }))
  let curX = ordered.length > 0 ? ordered[0]!.x : plr.x
  let curY = ordered.length > 0 ? ordered[0]!.y : plr.y
  const picked: ObservedPoint[] = []
  while (remaining.length > 0) {
    let bestIdx = 0
    let bestD = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i]!
      const d = distSq(curX, curY, c.x, c.y)
      if (d < bestD) {
        bestD = d
        bestIdx = i
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0]!
    picked.push(chosen)
    curX = chosen.x
    curY = chosen.y
  }

  const limit = Math.max(targetCount, 6)
  if (picked.length <= limit) {
    ordered.push(...picked)
    return ordered
  }
  const stride = picked.length / limit
  for (let i = 0; i < limit; i++) {
    ordered.push(picked[Math.min(picked.length - 1, Math.floor(i * stride))]!)
  }
  return ordered
}

function sweepA5G5CombatLevel(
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
  const patrolTargets = buildA5G5PatrolTargets(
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
    if (chebyshevDist(plr.x, plr.y, pt.x, pt.y) > 14) {
      navigateA5G5SameLevelFrontier(driver, levelId, pt, {
        stopWhen: () => {
          recordSeen()
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, pt.x, pt.y) <= 18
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
        (m) => isTargetableHostile(m, levelId) && distSq(pAfter.x, pAfter.y, m.x, m.y) <= 22 * 22,
      )
      if (hasNearby) {
        kiteAndEngageA5G5(driver, levelId, {
          searchRadius: 22,
          primarySkillId: chosenSkill,
          priorityClassIds: expectedMonsters,
          maxFrames: Math.min(180, Math.max(0, levelEndFrame - driver.frame)),
          reserveFrames: 0,
        })
        recordSeen()
      }
    }

    const allSeen = expectedMonsters.length === 0 || expectedMonsters.every((c) => seenExpected.has(c))
    if (allSeen && r + 1 >= Math.min(roomsPerLevel, 3) && skillCursor >= skillPlan.offensiveSkills.length) {
      break
    }
  }
}

/** Goal runner for `visit-and-clear-levels` on `A5G5` cells (`L128..L131`). */
function runA5G5VisitAndClearLevels(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  const roomsPerLevel = params.clearRoomsPerLevel !== undefined ? params.clearRoomsPerLevel : 5
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)

  const targetLevelSet = new Set<number>(cell.targetLevels)
  const forbiddenAreas = new Set<number>()
  for (const lvl of [128, 129, 130, 131, 132]) {
    if (!targetLevelSet.has(lvl) && lvl !== params.startWaypointAreaId) {
      // Allow natural WSK transit levels (`L129` WP hub -> `L130` -> `L131`).
      if (lvl === 129) continue
      if (lvl === 130 && targetLevelSet.has(131)) continue
      forbiddenAreas.add(lvl)
    }
  }

  if (
    params.startWaypointAreaId !== undefined &&
    params.startWaypointAreaId !== driver.currentAreaId &&
    budgetLeft(driver) > 30
  ) {
    const wpOk = navigateA5G5ToLevel(driver, params.startWaypointAreaId, visited, {
      primarySkillId: skillPlan.primarySkillId,
      stepMaxFrames: 450,
    })
    notes.push(`wp:${String(params.startWaypointAreaId)}:${wpOk ? 'ok' : 'fail'}`)
  }

  const returnReserve = params.returnToTown === true ? 220 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 109)

  for (let i = 0; i < combatTargets.length && budgetLeft(driver, returnReserve) > 20; i++) {
    const targetLvl = combatTargets[i]!
    const remainingTargets = combatTargets.length - i
    const totalAvail = budgetLeft(driver, returnReserve)
    const slice = Math.floor(totalAvail / remainingTargets)
    const levelEndFrame = Math.min(driver.maxFrames - returnReserve, driver.frame + slice)

    if (driver.currentAreaId !== targetLvl) {
      const navBudget = Math.min(
        Math.floor(slice * 0.65) + 250,
        Math.max(0, levelEndFrame - driver.frame),
      )
      const arrived = navigateA5G5ToLevel(driver, targetLvl, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: returnReserve,
        stepMaxFrames: navBudget,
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
      sweepA5G5CombatLevel(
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
}

function findThroneAnchorInL131(driver: BotDriver): ObservedPoint {
  const units = readActiveUnits(driver.adapter)
  const baalThrone = units.monsters.find(
    (m) =>
      m.levelId === 131 &&
      (m.classId === A5G5_CONSTANTS.BAAL_THRONE || m.classId === A5G5_CONSTANTS.BAAL_THRONE_WALK),
  )
  if (baalThrone !== undefined) {
    // Stand well south of the wave spawn point (y+13) for clean long-range kiting & LOS.
    return { x: baalThrone.x, y: baalThrone.y + 46 }
  }
  const portal = units.objects.find(
    (o) => o.levelId === 131 && o.classId === A5G5_CONSTANTS.WORLDSTONE_PORTAL_OBJ,
  )
  if (portal !== undefined) {
    return { x: portal.x, y: portal.y + 54 }
  }
  const rooms2 = readGeneratedLevelRooms(driver.adapter, 131)
  for (let i = 0; i < rooms2.length; i++) {
    const pre = rooms2[i]!.presets.find(
      (p) =>
        (p.unitType === 1 && p.classId === A5G5_CONSTANTS.BAAL_THRONE) ||
        (p.unitType === 2 && p.classId === A5G5_CONSTANTS.WORLDSTONE_PORTAL_OBJ),
    )
    if (pre !== undefined) {
      return { x: pre.x, y: pre.y + 50 }
    }
  }
  return A5G5_CONSTANTS.L131_THRONE_ANCHOR
}

function findWorldstonePortalInL131(driver: BotDriver): ObservedObject | undefined {
  return readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 131 && o.classId === A5G5_CONSTANTS.WORLDSTONE_PORTAL_OBJ,
  )
}

function findBaalCrabInL132(driver: BotDriver): ObservedMonster | undefined {
  return readActiveUnits(driver.adapter).monsters.find(
    (m) =>
      m.levelId === 132 &&
      m.classId === A5G5_CONSTANTS.BAAL_CRAB &&
      m.isHostile &&
      m.isKillable &&
      !m.isDead,
  )
}

function findDestructionsEndPortalInL132(driver: BotDriver): ObservedObject | undefined {
  return readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 132 && o.classId === A5G5_CONSTANTS.DESTRUCTIONS_END_PORTAL_OBJ,
  )
}

/**
 * Full 3-milestone `A5Q6` Eve of Destruction (`Woo!` Word 40, `dwQuestId = 36`):
 * 1. `a5q6-clear-throne-waves`: Jump `L129` WP -> descend `L130` -> `L131` Throne of Destruction ->
 *    clear Throne Room & all 5 sequential Baal waves (`62, 105, 557, 558, 571`) -> wait for Baal
 *    (`543` -> `559`) to enter `Obj 563` Worldstone Portal (stays `animMode === 1`; sets `pQuestDataEx[+0x86] = 1` and despawns `559`).
 * 2. `a5q6-kill-baal`: Enter `Obj 563` -> `L132` Worldstone Chamber -> observe `562:baaltentacle1`
 *    and kill `544:baalcrab` -> `w40 & 0x2001` (`S2C 0x28` checkpoint).
 * 3. `a5q6-destruction-end-portal`: Wait for `521:tyrael3` & `Obj 565` (talking to Tyrael if needed
 *    so `Obj 565` opens to `animMode === 2`) -> `C2S 0x13` on `Obj 565` -> warps `L109`, sends
 *    `S2C 0x61 0x07`, sets `w40 & 0x0400` -> send `C2S 0x48` (`ClearPlayerIntro`) + `C2S 0x40`!
 */
function runQuestA5Q6EveOfDestruction(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}

  // Spend unspent Sorceress skill points in town:
  // 1pt Telekinesis (`43`) + 1pt Teleport (`54`) for instant body-block/stun escape against
  // Lister (`571`) & Baal (`544`), plus remaining points into Static Field (`42`, -25% current HP AoE!).
  const plrStart = driver.observePlayer()
  if (plrStart.skillPoints > 0 && driver.frame + 12 < driver.maxFrames) {
    let pts = plrStart.skillPoints
    const spendOrder: number[] = [43, 54, 42, 42]
    for (let i = 0; i < spendOrder.length && pts > 0 && driver.frame + 4 < driver.maxFrames; i++) {
      driver.sendC2S(encodeSpendSkillPoint(spendOrder[i]!))
      safeStepFrames(driver, 2)
      pts--
    }
    while (pts > 0 && driver.frame + 4 < driver.maxFrames) {
      driver.sendC2S(encodeSpendSkillPoint(42))
      safeStepFrames(driver, 2)
      pts--
    }
  }
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const reserveEndgame = 420

  // Step 1: Jump via L129 WP and rush down L129 -> L130 -> L131 Throne of Destruction.
  const wpTarget = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 129
  if (driver.currentAreaId !== wpTarget && driver.currentAreaId !== 130 && driver.currentAreaId !== 131) {
    const wpOk = navigateA5G5ToLevel(driver, wpTarget, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveEndgame,
      stepMaxFrames: 450,
    })
    if (!wpOk) {
      notes.push(`a5q6-failed-wp:L${String(wpTarget)}`)
      return
    }
  }

  if (driver.currentAreaId !== 131 && driver.currentAreaId !== 132 && budgetLeft(driver, reserveEndgame) > 80) {
    const reachedThrone = navigateA5G5ToLevel(driver, 131, visited, {
      primarySkillId: 64,
      reserveFrames: reserveEndgame,
      stepMaxFrames: 2600,
      rushMode: true,
    })
    if (!reachedThrone || driver.currentAreaId !== 131) {
      notes.push(`a5q6-failed-enter-l131:at=L${String(driver.currentAreaId)}`)
      return
    }
  }

  // Step 2: Walk north to Baal's Throne in L131 and clear the Throne Room + all 5 Baal waves.
  if (driver.currentAreaId === 131 && budgetLeft(driver, reserveEndgame) > 80) {
    recordVisitedLevel(visited, 131)
    const pEnter131 = driver.observePlayer()
    if (pEnter131.hp < 160 && budgetLeft(driver, reserveEndgame) > 800) {
      if (refillAtMalahViaTownPortal(driver, 131, visited, reserveEndgame)) {
        notes.push('a5q6-l131-entry-malah-refill:ok')
      }
    }
    let sawBaalThroneInL131 = false
    const findBaalThroneOrWalkInL131 = (): ObservedMonster | undefined =>
      readActiveUnits(driver.adapter).monsters.find(
        (m) =>
          m.levelId === 131 &&
          (m.classId === A5G5_CONSTANTS.BAAL_THRONE ||
            m.classId === A5G5_CONSTANTS.BAAL_THRONE_WALK),
      )
    const isPortal563Open = (): boolean => {
      const baal = findBaalThroneOrWalkInL131()
      if (baal !== undefined) {
        sawBaalThroneInL131 = true
        return false
      }
      return sawBaalThroneInL131 && findWorldstonePortalInL131(driver) !== undefined
    }

    // Approach the Throne Room hall first at safe Frozen Orb + Fire Ball/Chain Lightning range.
    navigateA5G5SameLevelFrontier(driver, 131, () => findThroneAnchorInL131(driver), {
      stopWhen: () => {
        if (findBaalThroneOrWalkInL131() !== undefined) sawBaalThroneInL131 = true
        if (isPortal563Open()) return true
        const p = driver.observePlayer()
        const anchor = findThroneAnchorInL131(driver)
        return chebyshevDist(p.x, p.y, anchor.x, anchor.y) <= 14
      },
      maxFrames: capBudget(driver, 1800, reserveEndgame),
      engageBlockingMonsters: true,
      engageRadius: 16,
      primarySkillId: 64,
      useStaticField: false,
    })

    const throneAnchor = findThroneAnchorInL131(driver)
    const seenWaveClasses = new Set<number>()
    let lastMalahRefillFrame = -1000
    let idleNearThroneFrames = 0

    // Loop until Baal (`543` -> `559`) walks into `Obj 563`, sets `pQuestDataEx[+0x86]=1`, and despawns.
    while (!isPortal563Open() && budgetLeft(driver, reserveEndgame) > 80) {
      const iterStart = driver.frame
      const p = driver.observePlayer()
      if (p.areaId !== 131 || p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
        notes.push(`a5q6-l131-abort:area=${String(p.areaId)}:hp=${String(p.hp)}`)
        return
      }

      const liveUnits = readActiveUnits(driver.adapter).monsters
      const baalWalk = liveUnits.find(
        (m) => m.levelId === 131 && m.classId === A5G5_CONSTANTS.BAAL_THRONE_WALK,
      )
      if (baalWalk !== undefined) {
        sawBaalThroneInL131 = true
        // Real 1.13c `0x6FCC7410` has `aiMode=1` (`AI_GeneralFindTargetOrThrottle`): Baal `559`
        // only steps into `Obj 563` once a player is within aggro sight range (< 35 subtiles)!
        const approachPt: ObservedPoint = { x: baalWalk.x, y: baalWalk.y + 12 }
        if (chebyshevDist(p.x, p.y, baalWalk.x, baalWalk.y) > 18) {
          navigateA5G5SameLevelFrontier(driver, 131, approachPt, {
            stopWhen: () => {
              if (isPortal563Open()) return true
              const cur = driver.observePlayer()
              return chebyshevDist(cur.x, cur.y, baalWalk.x, baalWalk.y) <= 16
            },
            maxFrames: capBudget(driver, 240, reserveEndgame),
            engageBlockingMonsters: true,
            primarySkillId: 53,
          })
        } else {
          safeStepFrames(driver, 20, isPortal563Open, reserveEndgame)
        }
        continue
      }
      for (let i = 0; i < liveUnits.length; i++) {
        const m = liveUnits[i]!
        if (m.levelId === 131 && WAVE_BOSS_PRIORITY_SET.has(m.classId)) {
          seenWaveClasses.add(m.classId)
        }
      }

      // Keep throneHostiles radius centered on Baal's throne (y - 30 from south stand-off anchor).
      const throneScanCenter: ObservedPoint = { x: throneAnchor.x, y: throneAnchor.y - 30 }
      const throneHostiles = liveUnits.filter(
        (m) =>
          isTargetableHostile(m, 131) &&
          (distSq(throneScanCenter.x, throneScanCenter.y, m.x, m.y) <= 62 * 62 ||
            distSq(p.x, p.y, m.x, m.y) <= 32 * 32),
      )
      const invNow = readPlayerInventoryItems(driver.adapter)
      const hasAnyManaPot = invNow.some(
        (it) => (it.isInventory || it.isBelt) && MANA_POTION_CODES.has(it.code),
      )
      const emergencyManaRefill = !hasAnyManaPot && p.mana < 55
      if (
        driver.frame - lastMalahRefillFrame >= 250 &&
        budgetLeft(driver, reserveEndgame) > 650 &&
        ((throneHostiles.length === 0 && (p.hp < 230 || p.mana < 220)) || emergencyManaRefill)
      ) {
        if (refillAtMalahViaTownPortal(driver, 131, visited, reserveEndgame)) {
          lastMalahRefillFrame = driver.frame
          notes.push(emergencyManaRefill ? 'a5q6-l131-emergency-malah:ok' : 'a5q6-l131-malah-refill:ok')
          continue
        }
      }

      if (throneHostiles.length > 0) {
        idleNearThroneFrames = 0
        // If nearest hostile is outside fight range, walk toward it so no stragglers stall Baal's wave scan!
        throneHostiles.sort(
          (a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId,
        )
        const nearest = throneHostiles[0]!
        if (chebyshevDist(p.x, p.y, nearest.x, nearest.y) > 22) {
          navigateA5G5SameLevelFrontier(driver, 131, { x: nearest.x, y: nearest.y }, {
            stopWhen: () => {
              if (isPortal563Open()) return true
              const cur = driver.observePlayer()
              return readActiveUnits(driver.adapter).monsters.some(
                (m) => isTargetableHostile(m, 131) && chebyshevDist(cur.x, cur.y, m.x, m.y) <= 18,
              )
            },
            maxFrames: capBudget(driver, 180, reserveEndgame),
            engageBlockingMonsters: true,
            primarySkillId: 53,
            useStaticField: true,
          })
        } else {
          kiteAndEngageA5G5(driver, 131, {
            searchRadius: 48,
            anchor: throneAnchor,
            priorityClassIds: [
              A5G5_CONSTANTS.WAVE_1_COLENZO,
              A5G5_CONSTANTS.WAVE_2_ACHMEL,
              A5G5_CONSTANTS.WAVE_3_BARTUC,
              A5G5_CONSTANTS.WAVE_4_VENTAR,
              A5G5_CONSTANTS.WAVE_5_LISTER,
            ],
            primarySkillId: 53,
            useStaticField: true,
            maxFrames: capBudget(driver, 450, reserveEndgame),
            stopWhen: () => isPortal563Open(),
            reserveFrames: reserveEndgame,
          })
        }
      } else {
        // No hostiles near throne — step back to the safe south stand-off anchor (`y ~ 5058`) so
        // the next wave never spawns directly on top of the Sorceress.
        if (chebyshevDist(p.x, p.y, throneAnchor.x, throneAnchor.y) > 8) {
          navigateA5G5SameLevelFrontier(driver, 131, throneAnchor, {
            stopWhen: () => {
              if (isPortal563Open()) return true
              const cur = driver.observePlayer()
              if (
                readActiveUnits(driver.adapter).monsters.some(
                  (m) =>
                    isTargetableHostile(m, 131) &&
                    distSq(throneScanCenter.x, throneScanCenter.y, m.x, m.y) <= 62 * 62,
                )
              ) {
                return true
              }
              return chebyshevDist(cur.x, cur.y, throneAnchor.x, throneAnchor.y) <= 6
            },
            maxFrames: capBudget(driver, 120, reserveEndgame),
            engageBlockingMonsters: true,
            primarySkillId: 53,
          })
        } else {
          const stepped = safeStepFrames(
            driver,
            25,
            () =>
              isPortal563Open() ||
              readActiveUnits(driver.adapter).monsters.some(
                (m) =>
                  isTargetableHostile(m, 131) &&
                  distSq(throneScanCenter.x, throneScanCenter.y, m.x, m.y) <= 62 * 62,
              ),
            reserveEndgame,
          )
          idleNearThroneFrames += stepped
          // If stalled waiting for a wave while a straggler hides further south in the throne room, scout briefly.
          if (idleNearThroneFrames >= 350 && !isPortal563Open()) {
            const straggler = readActiveUnits(driver.adapter).monsters.find(
              (m) =>
                isTargetableHostile(m, 131) &&
                distSq(throneScanCenter.x, throneScanCenter.y, m.x, m.y) <= 80 * 80,
            )
            if (straggler !== undefined) {
              navigateA5G5SameLevelFrontier(driver, 131, { x: straggler.x, y: straggler.y }, {
                stopWhen: () =>
                  isPortal563Open() ||
                  chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, straggler.x, straggler.y) <= 16,
                maxFrames: capBudget(driver, 160, reserveEndgame),
                engageBlockingMonsters: true,
                primarySkillId: 53,
              })
              idleNearThroneFrames = 0
            }
          }
        }
      }

      if (driver.frame === iterStart) {
        if (safeStepFrames(driver, 2, isPortal563Open, reserveEndgame) <= 0) break
      }
    }

    notes.push(
      `a5q6-waves-seen:[${[...seenWaveClasses].sort((a, b) => a - b).join(',')}]:obj563=${String(findWorldstonePortalInL131(driver)?.animMode ?? -1)}`,
    )

    // Wait for Baal to walk through and open Obj 563; also clear any remaining wave stragglers nearby!
    if (isPortal563Open() && budgetLeft(driver, reserveEndgame) > 40) {
      const portal = findWorldstonePortalInL131(driver)!
      navigateA5G5SameLevelFrontier(driver, 131, { x: portal.x, y: portal.y }, {
        stopWhen: () => {
          const p = driver.observePlayer()
          return p.areaId === 132 || chebyshevDist(p.x, p.y, portal.x, portal.y) <= 5
        },
        maxFrames: capBudget(driver, 350, reserveEndgame),
        engageBlockingMonsters: true,
        primarySkillId: 53,
      })
      const entered132 = useRedOrSpecialPortal(driver, A5G5_CONSTANTS.WORLDSTONE_PORTAL_OBJ, 132, {
        maxFrames: capBudget(driver, 200, reserveEndgame),
        interactAttempts: 4,
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      notes.push(`a5q6-enter-l132:${entered132.ok ? 'ok' : 'fail'}`)
    }
  }

  // Step 3: Fight & kill 544:baalcrab in L132 Worldstone Chamber (also observing 562:baaltentacle1).
  const isBaalKilled = (): boolean => (readPlayerQuestWord(driver.adapter, 40) & 0x2001) === 0x2001
  if (driver.currentAreaId === 132 && budgetLeft(driver, 220) > 60) {
    recordVisitedLevel(visited, 132)
    let seenTentacle = false
    let tentacleWaitFrames = 0
    const checkTentacle = (): boolean => {
      if (seenTentacle) return true
      if (
        readActiveUnits(driver.adapter).monsters.some(
          (m) => m.levelId === 132 && m.classId === A5G5_CONSTANTS.BAAL_TENTACLE_1,
        )
      ) {
        seenTentacle = true
        return true
      }
      return false
    }

    // Walk toward Baal Crab across the Worldstone bridge.
    navigateA5G5SameLevelFrontier(
      driver,
      132,
      () => {
        const b = findBaalCrabInL132(driver)
        return b !== undefined ? { x: b.x, y: b.y } : A5G5_CONSTANTS.L132_BAAL_ANCHOR
      },
      {
        stopWhen: () => {
          checkTentacle()
          if (isBaalKilled()) return true
          const b = findBaalCrabInL132(driver)
          if (b === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, b.x, b.y) <= 18
        },
        maxFrames: capBudget(driver, 450, 220),
        engageBlockingMonsters: false,
      },
    )

    let lastMalahRefillL132Frame = -1000
    while (!isBaalKilled() && budgetLeft(driver, 220) > 40) {
      const iterStart = driver.frame
      checkTentacle()
      const p = driver.observePlayer()
      if (p.areaId !== 132 || p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
        notes.push(`a5q6-l132-abort:area=${String(p.areaId)}:hp=${String(p.hp)}`)
        return
      }

      const inv132 = readPlayerInventoryItems(driver.adapter)
      const hasAnyManaPot132 = inv132.some(
        (it) => (it.isInventory || it.isBelt) && MANA_POTION_CODES.has(it.code),
      )
      const hasAnyHealPot132 = inv132.some(
        (it) => (it.isInventory || it.isBelt) && HEAL_POTION_CODES.has(it.code),
      )
      if (
        driver.frame - lastMalahRefillL132Frame >= 220 &&
        (p.hp < 150 ||
          (!hasAnyHealPot132 && p.hp < 210) ||
          (!hasAnyManaPot132 && p.mana < 80)) &&
        budgetLeft(driver, 220) > 650
      ) {
        if (refillAtMalahViaTownPortal(driver, 132, visited, 220)) {
          lastMalahRefillL132Frame = driver.frame
          notes.push('a5q6-l132-malah-refill:ok')
          continue
        }
      }

      const baal = findBaalCrabInL132(driver)
      if (baal === undefined) {
        // Check if Baal died or teleported slightly out of sight.
        navigateA5G5SameLevelFrontier(driver, 132, A5G5_CONSTANTS.L132_BAAL_ANCHOR, {
          stopWhen: () => isBaalKilled() || findBaalCrabInL132(driver) !== undefined,
          maxFrames: capBudget(driver, 120, 220),
          engageBlockingMonsters: false,
        })
        if (driver.frame === iterStart) {
          if (safeStepFrames(driver, 10, isBaalKilled, 220) <= 0) break
        }
        continue
      }

      const fBeforeEngage = driver.frame
      kiteAndEngageA5G5(driver, 132, {
        searchRadius: 50,
        priorityClassIds: [A5G5_CONSTANTS.BAAL_CRAB],
        primarySkillId: 53,
        anchor: { x: baal.x, y: baal.y },
        useStaticField: true,
        holdBaalKill: () => !checkTentacle() && tentacleWaitFrames < 350,
        maxFrames: capBudget(driver, 400, 220),
        stopWhen: () => {
          if (isBaalKilled()) return true
          if (driver.frame - lastMalahRefillL132Frame >= 220 && budgetLeft(driver, 220) > 650) {
            const pCheck = driver.observePlayer()
            const invCheck = readPlayerInventoryItems(driver.adapter)
            const hasHealCheck = invCheck.some(
              (it) => (it.isInventory || it.isBelt) && HEAL_POTION_CODES.has(it.code),
            )
            const hasManaCheck = invCheck.some(
              (it) => (it.isInventory || it.isBelt) && MANA_POTION_CODES.has(it.code),
            )
            if ((!hasHealCheck && pCheck.hp < 185) || (!hasManaCheck && pCheck.mana < 65)) {
              return true
            }
          }
          return false
        },
        reserveFrames: 220,
      })
      if (!checkTentacle() && (findBaalCrabInL132(driver)?.hp ?? 0) <= 1600) {
        tentacleWaitFrames += Math.max(0, driver.frame - fBeforeEngage)
      }

      if (driver.frame === iterStart) {
        if (safeStepFrames(driver, 2, isBaalKilled, 220) <= 0) break
      }
    }

    // Wait for Baal's death animation (`baaldeathcontrol` missile 0x271 starts at rem~650 and spawns
    // Tyrael `521` at `rem <= 100`, i.e. ~550 frames after Baal dies!), w40 |= 0x2001, and Tyrael (521).
    const findTyraelInL132 = (): ObservedPoint | undefined => {
      const unitsNow = readActiveUnits(driver.adapter)
      const npc = unitsNow.npcs.find(
        (n) => n.levelId === 132 && n.classId === A5G5_CONSTANTS.TYRAEL_WORLDSTONE,
      )
      if (npc !== undefined) return { x: npc.x, y: npc.y }
      const mon = unitsNow.monsters.find(
        (m) => m.levelId === 132 && m.classId === A5G5_CONSTANTS.TYRAEL_WORLDSTONE,
      )
      return mon !== undefined ? { x: mon.x, y: mon.y } : undefined
    }
    safeStepFrames(
      driver,
      750,
      () =>
        isBaalKilled() &&
        (findDestructionsEndPortalInL132(driver) !== undefined || findTyraelInL132() !== undefined),
      140,
    )
    safeCheckpointQuestLog(driver, state)
    notes.push(
      `a5q6-baal-done:w40=0x${readPlayerQuestWord(driver.adapter, 40).toString(16)}:tentacle562=${String(seenTentacle)}:tyrael=${String(findTyraelInL132() !== undefined)}`,
    )

    // Step 4: Talk to Tyrael (521) to spawn Obj 565 Destruction's End portal, then enter Obj 565 -> L109 + S2C 0x61 0x07 + w40 & 0x0400.
    if (isBaalKilled() && driver.currentAreaId === 132 && budgetLeft(driver, 20) > 20) {
      let endPortal = findDestructionsEndPortalInL132(driver)
      if (endPortal === undefined) {
        const tyraelPt = findTyraelInL132()
        if (tyraelPt !== undefined) {
          navigateA5G5SameLevelFrontier(driver, 132, tyraelPt, {
            stopWhen: () => {
              if (findDestructionsEndPortalInL132(driver) !== undefined) return true
              const p = driver.observePlayer()
              return chebyshevDist(p.x, p.y, tyraelPt.x, tyraelPt.y) <= 5
            },
            maxFrames: capBudget(driver, 160, 40),
            engageBlockingMonsters: false,
          })
          interactWithNpcService(driver, A5G5_CONSTANTS.TYRAEL_WORLDSTONE, {
            closeAfter: true,
            maxFrames: capBudget(driver, 100, 30),
          })
          safeStepFrames(
            driver,
            60,
            () => findDestructionsEndPortalInL132(driver) !== undefined,
            20,
          )
          endPortal = findDestructionsEndPortalInL132(driver)
        }
      }

      if (endPortal !== undefined && budgetLeft(driver, 10) > 10) {
        const portalPt = { x: endPortal.x, y: endPortal.y }
        navigateA5G5SameLevelFrontier(driver, 132, portalPt, {
          stopWhen: () => {
            const p = driver.observePlayer()
            return p.areaId === 109 || chebyshevDist(p.x, p.y, portalPt.x, portalPt.y) <= 4
          },
          maxFrames: capBudget(driver, 160, 14),
          engageBlockingMonsters: false,
        })
        for (let attempt = 0; attempt < 6 && driver.currentAreaId === 132 && budgetLeft(driver, 8) > 4; attempt++) {
          const curPortal = findDestructionsEndPortalInL132(driver)
          if (curPortal === undefined) break
          const pNear = driver.observePlayer()
          if (chebyshevDist(pNear.x, pNear.y, curPortal.x, curPortal.y) > 5) {
            driver.walkTo(curPortal.x, curPortal.y, {
              arrivalRadius: 3,
              maxFrames: capBudget(driver, 30, 8),
              engageBlockingMonsters: false,
              allowedLevelIds: new Set<number>([132]),
            })
          }
          // Emit C2S 0x13 on Obj 565 -> warps to L109, emits S2C 0x61 0x07, sets w40 |= 0x0400.
          driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, curPortal.unitId))
          safeStepFrames(driver, 20, () => driver.currentAreaId === 109, 8)
        }
        recordVisitedLevel(visited, driver.currentAreaId)
        if ((driver.currentAreaId as number) === 109 && driver.frame + 6 <= driver.maxFrames) {
          // Clear pPlayerData+0x4C (`bBusy`) set by Obj 565 OperateFn 72, then checkpoint quest log (`w40 & 0x0400`).
          driver.sendC2S(encodeC2sClearPlayerIntro())
          safeStepFrames(driver, 2, undefined, 4)
          safeCheckpointQuestLog(driver, state)
        }
        notes.push(
          `a5q6-end-portal:area=${String(driver.currentAreaId)}:w40=0x${readPlayerQuestWord(driver.adapter, 40).toString(16)}`,
        )
      } else {
        notes.push(`a5q6-obj565-missing:mode=${String(endPortal?.animMode ?? -1)}`)
      }
    }
  }
}

/**
 * Execute an Act 5 `A5G5` catalog cell goal deterministically via `BotDriver`.
 */
export function runAct5A5G5CatalogGoal(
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
      runA5G5VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a5q6-eve-of-destruction':
      runQuestA5Q6EveOfDestruction(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(
        `Act 5 A5G5 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`,
      )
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

// Wrap `5:visit-and-clear-levels` strictly for `cell.group === 'A5G5'` while preserving the
// existing Act 5 runner chain (`A5G1`/`A5G2`/`A5G3`/`A5G4`) without touching `goals-act5.ts`.
const previousAct5VisitRunner = resolveCatalogGoalRunner({
  group: 'A5G1',
  goal: 'visit-and-clear-levels',
} as ActCatalogCell)

registerCatalogGoalRunner(5, 'visit-and-clear-levels', (driver, cell) => {
  if (cell.group === 'A5G5') {
    return runAct5A5G5CatalogGoal(driver, cell)
  }
  if (previousAct5VisitRunner !== undefined) {
    return previousAct5VisitRunner(driver, cell)
  }
  throw new Error(`No Act 5 visit-and-clear-levels runner registered for group "${cell.group}"`)
})

registerCatalogGoalRunner(5, 'quest-a5q6-eve-of-destruction', runAct5A5G5CatalogGoal)
