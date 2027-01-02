/**
 * Act 5 Normal Group `A5G3` Goal Scripts (`[K8b-6]` / `#2083`) covering:
 * - `L121` Nihlathak's Temple (Anya `0x4EA9` -> Red Portal `Obj 60`, Pindleskin `440:reanimatedhorde5` + reanimated dead),
 * - `L122` Halls of Anguish (`438:reanimatedhorde3`, `507:bloodlord2`),
 * - `L123` Halls of Pain (WP `123`, `439:reanimatedhorde4`, `530:deathmauler2`, `546:putriddefiler1`;
 *   guards `isKillable` so unkillable units such as `545:baaltaunt` are never targeted),
 * - `L124` Halls of Vaught (`458:minion6`, `472:succubus4`, `546:putriddefiler1`, `547:putriddefiler2`,
 *   Boss `526:nihlathakboss` via `Obj 462` `SU#60`),
 * - Full 2-milestone `A5Q4` Betrayal of Harrogath (`Woo!` Word 38, `dwQuestId = 34`):
 *   1. `a5q4-kill-nihlathak` (`w38 & 0x2002`)
 *   2. `a5q4-anya-personalize` (Anya `512` scroll `0x4EB4` + `C2S 0x38` on `cap` -> `w38 & 0x0001`).
 *
 * Modular separation: lives in its own file (without editing `goals-act5.ts`) and wraps
 * `5:visit-and-clear-levels` for `cell.group === 'A5G3'` while delegating all other Act 5 groups
 * cleanly to the previously registered Act 5 runner.
 *
 * Strict Engineering Invariants:
 * 1. Read-only kernel observation via `kernel-observer.ts` (zero memory writes, zero RNG use).
 * 2. C2S-only actions via `BotDriver` and `primitives.ts`.
 * 3. 100% deterministic (zero `Math.random`, zero `Date.now`, zero `performance.now`).
 * 4. Strictly stays within `L109` (Harrogath town) + `L121..L124` (`A5G3`).
 */

import './goals-act5.ts'
import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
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
import {
  interactWithNpcService,
  useRedOrSpecialPortal,
} from './primitives.ts'

/** Canonical `A5G3` NPC, boss, monster, object, and scroll constants verified from 1.13c MPQ & `D2Game.dll`. */
export const A5G3_CONSTANTS = {
  // Town NPC & Boss hcIdx
  ANYA_TOWN: 512, // 0x200 drehya
  MALAH_TOWN: 513, // 0x201 malah (free HP/Mana full heal in L109!)
  PINDLESKIN_CLASS: 440, // reanimatedhorde5 (SU#50 in L121)
  NIHLATHAK_BOSS: 526, // 0x20E nihlathakboss (SU#60 in L124 via Obj 462)
  BAAL_TAUNT: 545, // 0x221 baaltaunt (killable=0, excluded via isKillable)
  // Objects
  RED_PORTAL_OBJ: 60, // Anya's Red Portal L109 -> L121
  NIHLATHAK_SPAWN_MARKER_OBJ: 462, // InitFn=69 -> spawns 526:nihlathakboss in L124
  EVIL_URN_OBJ: 466, // OperateFn=68 in L123/L124
  // Scroll IDs (D2Game.dll: ACT5Q4_Callback01_NpcDeactivate_6FC7B7A0_113c)
  SCROLL_A5Q4_ANYA_INTRO: 0x4ea9, // Sets pQuestState+0x87=1 -> C2S 0x30 spawns Obj 60 Red Portal to L121
  SCROLL_A5Q4_ANYA_REWARD: 0x4eb4, // Sets w38 bit 4 (0x0010), enables Anya Personalize service
  // Fixed L109 Harrogath landmarks (townWest.ds1)
  L109_WAYPOINT: { x: 5114, y: 5069 } as ObservedPoint,
  L109_ANYA: { x: 5103, y: 5112 } as ObservedPoint,
  L109_MALAH: { x: 5082, y: 5030 } as ObservedPoint,
} as const

const A5G3_ALLOWED_LEVEL_SET: ReadonlySet<number> = new Set([109, 121, 122, 123, 124])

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

type A5G3EdgeKind = 'anya-red-portal' | 'red-portal' | 'warp'

export interface A5G3LevelEdge {
  readonly to: number
  readonly kind: A5G3EdgeKind
}

/**
 * Strictly disjoint `A5G3` level connectivity graph (`L109 <-> L121 <-> L122 <-> L123 <-> L124`).
 * Never connects to `L110..L120` or `L125..L132`.
 */
const A5G3_LEVEL_GRAPH: ReadonlyMap<number, readonly A5G3LevelEdge[]> = new Map([
  [109, [{ to: 121, kind: 'anya-red-portal' }]],
  [
    121,
    [
      { to: 109, kind: 'red-portal' },
      { to: 122, kind: 'warp' },
    ],
  ],
  [
    122,
    [
      { to: 121, kind: 'warp' },
      { to: 123, kind: 'warp' },
    ],
  ],
  [
    123,
    [
      { to: 122, kind: 'warp' },
      { to: 124, kind: 'warp' },
    ],
  ],
  [124, [{ to: 123, kind: 'warp' }]],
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

/** Shortest deterministic BFS path inside `A5G3_LEVEL_GRAPH`. */
export function findA5G3LevelPath(
  fromArea: number,
  toArea: number,
  forbiddenAreas?: ReadonlySet<number>,
): readonly A5G3LevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []

  const queue: number[] = [start]
  const prev = new Map<number, { readonly from: number; readonly edge: A5G3LevelEdge }>()
  const visited = new Set<number>([start])
  let head = 0

  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = A5G3_LEVEL_GRAPH.get(cur)
    if (edges === undefined) continue
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      if (visited.has(edge.to)) continue
      if (forbiddenAreas !== undefined && edge.to !== goal && forbiddenAreas.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: A5G3LevelEdge[] = []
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

function maintainCombatVitals(driver: BotDriver, levelId: number, endFrame: number): void {
  if (levelId === 109 || driver.frame >= endFrame) return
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
  const tscCount = items.filter((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk')).length
  const wantHpPot = beltHp < 4 || needHp
  const wantMpPot = beltMp < 3 || needMana || plr.mana < 200
  const wantTsc = tscCount < 2
  if (wantHpPot || wantMpPot || wantTsc) {
    const pNow = driver.observePlayer()
    const units = readActiveUnits(driver.adapter)
    const immediateDanger = units.monsters.some(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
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
  corpsesToAvoid: readonly ObservedPoint[],
  anchor?: ObservedPoint,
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
      for (let ci = 0; ci < corpsesToAvoid.length; ci++) {
        const cp = corpsesToAvoid[ci]!
        const dc = Math.hypot(cx - cp.x, cy - cp.y)
        if (dc < 8) score -= (8 - dc) * 22
      }
      if (anchor !== undefined) {
        const dAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dAnchor > 16) score -= (dAnchor - 16) * 8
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
 * Deterministic Sorceress hit-and-kite combat helper tuned for `A5G3` Halls (`L121..L124`):
 * - Strictly targets `m.isHostile && m.isKillable && !m.isDead && !m.isNpc` (automatically
 *   excluding unkillable `545:baaltaunt` and NPCs).
 * - Prioritizes **Fire Ball (`47`)** / **Chain Lightning (`53`)** against `526:nihlathakboss`
 *   (who has `70%` Cold resist, `0%` Fire/Lightning resist) and steps away from nearby corpses
 *   whenever Nihlathak is alive to avoid Corpse Explosion.
 * - Uses **Frozen Orb (`64`)** + **Fire Ball (`47`)** / **Chain Lightning (`53`)** against
 *   Pindleskin (`440`), Blood Lords (`507`), Death Maulers (`530`), Succubi (`472`), Defilers
 *   (`546`/`547`), and Ice Spawn (`453`/`458`/`461`).
 */
function kiteAndEngageA5G3(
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
  const hasStaticField = hasSkill(42)
  const hasFrostNova = hasSkill(44)
  const hasBlizzard = hasSkill(59)
  const staticLevel =
    plrInit.learnedSkills.find((s) => s.skillId === 42 && s.itemGuid === 0xffffffff)?.level ?? 0
  const staticRange = hasStaticField ? Math.max(5, 4 + staticLevel) : 0

  let lastOrbFrame = -100
  let lastCastFrame = -100
  let lastFrostNovaFrame = -100
  let kitesSinceLastCast = 0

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
    const grid = readLoadedCollisionGrid(driver.adapter)
    const allUnitsInArea = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === levelId)
    const allHostiles = allUnitsInArea.filter(
      (m) =>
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

    const nihlathakAlive = allHostiles.some((m) => m.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS)
    const nearbyCorpses: ObservedPoint[] = nihlathakAlive
      ? allUnitsInArea
          .filter((m) => m.isDead && distSq(pNow.x, pNow.y, m.x, m.y) <= 14 * 14)
          .map((m) => ({ x: m.x, y: m.y }))
      : []

    hostiles.sort((a, b) => {
      const aPrio = prioritySet !== undefined && prioritySet.has(a.classId) ? 0 : 1
      const bPrio = prioritySet !== undefined && prioritySet.has(b.classId) ? 0 : 1
      if (aPrio !== bPrio) return aPrio - bPrio
      const aSuic = SUICIDE_MINION_CLASS_SET.has(a.classId) && chebyshevDist(pNow.x, pNow.y, a.x, a.y) <= 10 ? 0 : 1
      const bSuic = SUICIDE_MINION_CLASS_SET.has(b.classId) && chebyshevDist(pNow.x, pNow.y, b.x, b.y) <= 10 ? 0 : 1
      if (aSuic !== bSuic) return aSuic - bSuic
      return distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId
    })

    let nearestHostileDist = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < allHostiles.length; i++) {
      const d = chebyshevDist(pNow.x, pNow.y, allHostiles[i]!.x, allHostiles[i]!.y)
      if (d < nearestHostileDist) nearestHostileDist = d
    }

    const prioBoss =
      prioritySet !== undefined
        ? hostiles.find((m) => prioritySet.has(m.classId))
        : undefined
    const target =
      prioBoss !== undefined &&
      (hasClearLine(grid, pNow.x, pNow.y, prioBoss.x, prioBoss.y, MISSILE_LOS_COLLIDE_MASK_113C) ||
        chebyshevDist(pNow.x, pNow.y, prioBoss.x, prioBoss.y) <= 24)
        ? prioBoss
        : hostiles.find((m) =>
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

    // 1. Kite away if a hostile closes inside melee danger (`<= 6`), standing right on a corpse
    //    while Nihlathak is alive (`dist <= 5`), or low on mana — when Static Field (42) is
    //    stripping high-HP Nihlathak (> 350 HP) at close range with safe HP (> 45%), hold ground
    //    and spam Static Field (leaves zero corpses for Corpse Explosion!).
    const wantStaticBoss =
      hasStaticField &&
      target.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS &&
      target.hp > 350 &&
      pNow.mana >= 10 &&
      pNow.hp * 100 >= pNow.maxHp * 36 &&
      (allHostiles.length <= 14 || targetDist <= staticRange + 2 || pNow.hp * 100 >= pNow.maxHp * 70)
    const standingOnCorpseDanger =
      nihlathakAlive &&
      !wantStaticBoss &&
      kitesSinceLastCast < 2 &&
      nearbyCorpses.some((c) => chebyshevDist(pNow.x, pNow.y, c.x, c.y) <= 7)
    const wantLowBossKill =
      target.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS &&
      target.hp <= 450
    const needKiteForMana = pNow.mana < (wantStaticBoss ? 9 : wantLowBossKill ? 10 : 14)
    if (
      (!wantStaticBoss && nearestHostileDist <= 6) ||
      standingOnCorpseDanger ||
      needKiteForMana
    ) {
      const kitePt = findSafeKiteTile(
        driver,
        levelId,
        allHostiles,
        nearbyCorpses,
        opts.anchor ?? { x: target.x, y: target.y },
      )
      if (kitePt !== null && driver.frame + 4 < endFrame) {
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

    // 2. Reposition if target has no LOS or is outside spell range.
    const isBossFocus = prioritySet !== undefined && prioritySet.has(target.classId)
    const maxCastRange = wantStaticBoss ? staticRange : isBossFocus ? 21 : 17
    if (((!wantStaticBoss && !targetHasLos) || targetDist > maxCastRange) && driver.frame + 4 < endFrame) {
      const fBeforeWalk = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: wantStaticBoss ? Math.max(3, staticRange - 2) : isBossFocus ? 14 : 10,
        maxFrames: Math.min(55, Math.max(0, endFrame - driver.frame)),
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
          const curT = liveM.find((m) => m.unitId === target.unitId)
          if (wantStaticBoss) {
            if (pw.hp * 100 < pw.maxHp * 36) return true
            return curT !== undefined && chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= staticRange - 1
          }
          const dangerRad = isBossFocus ? 4 : 7
          if (liveM.some((m) => chebyshevDist(pw.x, pw.y, m.x, m.y) <= dangerRad)) return true
          return (
            curT !== undefined &&
            chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= (isBossFocus ? 19 : 15) &&
            hasClearLine(wGrid, pw.x, pw.y, curT.x, curT.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > fBeforeWalk) {
        continue
      }
    }

    // 3. Pick optimal spell: Static Field (42, 9 mana, -25% current HP AoE!) strips high-HP
    //    Nihlathak + all Ice Boars down to < 350 HP without creating corpses, then Fire Ball (47)
    //    finishes him cleanly!
    const orbReady =
      hasOrb &&
      driver.frame - lastOrbFrame >= 27 &&
      pNow.mana >= (allHostiles.length >= 2 ? 60 : 160)
    const isNihlathakTarget = target.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS
    let chosenSkill: number | undefined
    if (isNihlathakTarget) {
      const closeMinions = allHostiles.filter(
        (m) => m.unitId !== target.unitId && chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 7,
      ).length
      if (
        wantStaticBoss &&
        hasFrostNova &&
        closeMinions >= 2 &&
        driver.frame - lastFrostNovaFrame >= 75 &&
        pNow.mana >= 18
      ) {
        chosenSkill = 44
      } else if (wantStaticBoss && targetDist <= staticRange && pNow.mana >= 9) {
        chosenSkill = 42
      } else if (target.hp <= 450 && hasBlizzard && pNow.mana >= 24) {
        // Blizzard drops directly on Nihlathak's tile ignoring surrounding Ice Boar meat-shields!
        chosenSkill = 59
      } else if (target.hp <= 450 && hasChainLit && pNow.mana >= 18) {
        chosenSkill = 53
      } else if (target.hp <= 450 && hasFireBall && pNow.mana >= 10) {
        chosenSkill = 47
      } else if (allHostiles.length >= 10 && hasOrb && driver.frame - lastOrbFrame >= 35 && pNow.mana >= 90) {
        chosenSkill = 64
      } else if (hasFireBall && pNow.mana >= 12) {
        chosenSkill = 47
      } else if (hasChainLit && pNow.mana >= 18) {
        chosenSkill = 53
      } else if (orbReady) {
        chosenSkill = 64
      } else if (hasFireBolt && pNow.mana >= 4) {
        chosenSkill = 36
      }
    } else if (opts.conserveMana === true) {
      chosenSkill = 53
    } else if (opts.primarySkillId === 47 && hasFireBall && pNow.mana >= 14 && (driver.frame - lastOrbFrame < 27 || allHostiles.length === 1 || pNow.mana < 100)) {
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
      () =>
        (opts.stopWhen !== undefined && opts.stopWhen()) ||
        driver.observePlayer().hp <= 0 ||
        driver.observePlayer().animMode !== 10,
      reserve,
    )
    if (!ensureFrameProgress()) break
  }

  return { killedOrCleared: false, framesUsed: driver.frame - startFrame }
}

/**
 * Deterministic same-level frontier navigator over the loaded walkable collision grid for `L109`
 * and `L121..L124`, automatically clearing hostile packs blocking temple hallways.
 */
function navigateA5G3SameLevelFrontier(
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

  let prevX = -1
  let prevY = -1
  let stalls = 0
  let lastEngageEndFrame = -1000

  while (driver.frame < endFrame) {
    const iterStartFrame = driver.frame
    if (opts.stopWhen()) return true
    const plr = driver.observePlayer()
    if (plr.areaId !== levelId) return opts.stopWhen()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return false
    visited.add(bucketKey(plr.x, plr.y, bucketSz))

    const curTarget = typeof target === 'function' ? target() : target

    if (levelId !== 109) {
      maintainCombatVitals(driver, levelId, endFrame)
      if (opts.rushMode === true && driver.frame < endFrame) {
        // In rushMode (A5Q4 transit), only fire a single defensive spell when physically blocked at <= 4 tiles.
        if (driver.frame - lastEngageEndFrame >= 24 && plr.mana >= 12) {
          const closeBlockers = readActiveUnits(driver.adapter).monsters.filter(
            (m) =>
              m.levelId === levelId &&
              m.isHostile &&
              m.isKillable &&
              !m.isDead &&
              !m.isNpc &&
              distSq(plr.x, plr.y, m.x, m.y) <= 4 * 4,
          )
          if (closeBlockers.length > 0) {
            const blocker = closeBlockers[0]!
            const defSkill = closeBlockers.length >= 2 && plr.learnedSkills.some((s) => s.skillId === 44 && s.level > 0) ? 44 : 47
            if (plr.rightSkillId !== defSkill) safeSelectSkill(driver, 'right', defSkill)
            if (driver.frame < endFrame) {
              driver.sendC2S(encodeRightSkillOnLocation(blocker.x, blocker.y))
              safeStepFrames(driver, 11, opts.stopWhen, 0)
              lastEngageEndFrame = driver.frame
              maintainCombatVitals(driver, levelId, endFrame)
              if (opts.stopWhen()) return true
            }
          }
        }
      } else {
        const engageCooldownReady =
          opts.conserveMana !== true || driver.frame - lastEngageEndFrame >= 15
        if (opts.engageBlockingMonsters !== false && driver.frame < endFrame) {
          const losGrid = readLoadedCollisionGrid(driver.adapter)
          const engageRadius = engageCooldownReady
            ? opts.engageRadius !== undefined
              ? opts.engageRadius
              : 13
            : 6
          const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
            (m) =>
              m.levelId === levelId &&
              m.isHostile &&
              m.isKillable &&
              !m.isDead &&
              !m.isNpc &&
              distSq(plr.x, plr.y, m.x, m.y) <= engageRadius * engageRadius &&
              (distSq(plr.x, plr.y, m.x, m.y) <= 6 * 6 ||
                hasClearLine(losGrid, plr.x, plr.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
          )
          const minManaToFight = opts.conserveMana === true ? 18 : 20
          if (nearbyHostile && plr.mana >= minManaToFight) {
            kiteAndEngageA5G3(driver, levelId, {
              searchRadius: engageRadius + 4,
              primarySkillId: opts.primarySkillId,
              anchor: { x: plr.x, y: plr.y },
              maxFrames: Math.min(opts.conserveMana === true ? 90 : 180, Math.max(0, endFrame - driver.frame)),
              stopWhen: opts.stopWhen,
              reserveFrames: 0,
              conserveMana: opts.conserveMana,
            })
            lastEngageEndFrame = driver.frame
            maintainCombatVitals(driver, levelId, endFrame)
            if (opts.stopWhen()) return true
            const pAfterFight = driver.observePlayer()
            if (pAfterFight.areaId !== levelId) return opts.stopWhen()
            if (pAfterFight.hp <= 0 || pAfterFight.animMode === 0 || pAfterFight.animMode === 17) {
              return false
            }
            continue
          }
        }
      }
    }

    const grid = readLoadedCollisionGrid(driver.adapter)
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
      if (visited.size > 1) {
        visited.clear()
        visited.add(bucketKey(plr.x, plr.y, bucketSz))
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
                  m.levelId === levelId &&
                  m.isHostile &&
                  m.isKillable &&
                  !m.isDead &&
                  !m.isNpc &&
                  distSq(pWalk.x, pWalk.y, m.x, m.y) <= 4 * 4,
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
                    m.levelId === levelId &&
                    m.isHostile &&
                    m.isKillable &&
                    !m.isDead &&
                    !m.isNpc &&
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
          (m) =>
            m.levelId === levelId &&
            m.isHostile &&
            m.isKillable &&
            !m.isDead &&
            !m.isNpc &&
            distSq(pNow.x, pNow.y, m.x, m.y) <= 7 * 7,
        )
        if (blocker) {
          kiteAndEngageA5G3(driver, levelId, {
            searchRadius: 10,
            primarySkillId: 47,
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
  return navigateA5G3SameLevelFrontier(driver, 109, landmark, {
    stopWhen: reached,
    maxFrames: capBudget(driver, maxFrames, reserve),
    engageBlockingMonsters: false,
  })
}

/**
 * Ensure Anya's Red Portal (`Obj 60` -> `L121`) is open in `L109` (talking to Anya `512` with
 * intro scroll `0x4EA9` if `Obj 60` has not spawned yet) and enter `L121` Nihlathak's Temple.
 */
function openAnyaPortalAndEnterL121(
  driver: BotDriver,
  visited: number[],
  opts: {
    readonly reserveFrames?: number | undefined
    readonly maxFrames?: number | undefined
  } = {},
): boolean {
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 650
  const endFrame = Math.min(driver.maxFrames - reserve, driver.frame + totalBudget)

  if (driver.currentAreaId === 121) {
    recordVisitedLevel(visited, 121)
    return true
  }
  if (driver.currentAreaId !== 109) return false

  // Step through Harrogath waypoint plaza first so south-side rooms around Anya load smoothly.
  walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_WAYPOINT, {
    maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame)),
    reserveFrames: reserve,
    arrivalRadius: 8,
  })
  walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_ANYA, {
    maxFrames: Math.min(220, Math.max(0, endFrame - driver.frame)),
    reserveFrames: reserve,
    arrivalRadius: 5,
  })

  const findAnyaPortal = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find(
      (o) =>
        o.levelId === 109 &&
        o.classId === A5G3_CONSTANTS.RED_PORTAL_OBJ &&
        (o.portalDestLevelId === 121 || o.portalDestLevelId === 0),
    )

  if (findAnyaPortal() === undefined && driver.frame + 15 < endFrame) {
    interactWithNpcService(driver, A5G3_CONSTANTS.ANYA_TOWN, {
      scrollIds: [A5G3_CONSTANTS.SCROLL_A5Q4_ANYA_INTRO],
      closeAfter: true,
      maxFrames: Math.min(180, Math.max(0, endFrame - driver.frame)),
    })
    safeStepFrames(driver, 20, () => findAnyaPortal() !== undefined, reserve)
  }

  const portal = findAnyaPortal()
  if (portal === undefined || driver.frame >= endFrame) return false

  const entered = useRedOrSpecialPortal(driver, A5G3_CONSTANTS.RED_PORTAL_OBJ, 121, {
    maxFrames: Math.max(0, endFrame - driver.frame),
    interactAttempts: 4,
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  // `currentAreaId` is re-read after the portal hop (TS keeps the pre-hop narrowing).
  return entered.ok && (driver.currentAreaId as number) === 121
}

/**
 * Traverse a dungeon stair warp (`UNIT_TILE`) from `curLvl` to `destLvl` inside `L121..L124`,
 * first navigating via frontier BFS toward the warp's `Room2` center while clearing monsters.
 */
function traverseA5G3Warp(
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
  const totalBudget = opts.maxFrames !== undefined ? opts.maxFrames : 1200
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
    navigateA5G3SameLevelFrontier(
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
  if (opts.engageBlockingMonsters !== false && opts.rushMode !== true && loadedW !== undefined && driver.frame + 40 < endFrame) {
    const closeThreats = readActiveUnits(driver.adapter).monsters.some(
      (m) =>
        m.levelId === curLvl &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        distSq(loadedW.x, loadedW.y, m.x, m.y) <= 12 * 12,
    )
    if (closeThreats) {
      kiteAndEngageA5G3(driver, curLvl, {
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
 * Navigate deterministically within `L109` + `L121..L124`, using `L123` WP when unlocked and shorter
 * and strictly refusing to enter any level outside `A5G3`.
 */
function navigateA5G3ToLevel(
  driver: BotDriver,
  destAreaId: number,
  visited: number[],
  opts: {
    readonly primarySkillId?: number | undefined
    readonly reserveFrames?: number | undefined
    readonly stepMaxFrames?: number | undefined
    readonly preferDirectPortal?: boolean | undefined
    readonly forbiddenAreas?: ReadonlySet<number> | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadius?: number | undefined
    readonly conserveMana?: boolean | undefined
    readonly rushMode?: boolean | undefined
    readonly stopWhen?: (() => boolean) | undefined
  } = {},
): boolean {
  const target = destAreaId | 0
  if (!A5G3_ALLOWED_LEVEL_SET.has(target)) return false
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const stepCap = opts.stepMaxFrames !== undefined ? opts.stepMaxFrames : 1400
  recordVisitedLevel(visited, driver.currentAreaId)
  if (driver.currentAreaId === target) return true
  if (budgetLeft(driver, reserve) <= 0) return false

  // Direct WP jump between L109 and L123 when unlocked.
  if (
    opts.preferDirectPortal !== true &&
    (driver.currentAreaId === 109 || driver.currentAreaId === 123) &&
    (target === 109 || target === 123) &&
    isPlayerWaypointUnlocked(driver.adapter, target)
  ) {
    if (driver.currentAreaId === 109) {
      walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_WAYPOINT, {
        maxFrames: capBudget(driver, 220, reserve),
        reserveFrames: reserve,
      })
    }
    const jumped = driver.useWaypoint(target, {
      maxFrames: capBudget(driver, Math.max(stepCap, 350), reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (jumped && driver.currentAreaId === target) return true
  }

  // If in L109 and targeting L124 (or L122 when L121 is forbidden), jump via L123 WP first!
  if (
    opts.preferDirectPortal !== true &&
    driver.currentAreaId === 109 &&
    (target === 124 || (target === 122 && opts.forbiddenAreas?.has(121) === true)) &&
    isPlayerWaypointUnlocked(driver.adapter, 123) &&
    opts.forbiddenAreas?.has(123) !== true
  ) {
    walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_WAYPOINT, {
      maxFrames: capBudget(driver, 220, reserve),
      reserveFrames: reserve,
    })
    const jumped = driver.useWaypoint(123, {
      maxFrames: capBudget(driver, 350, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    if (!jumped) return false
  }

  if (driver.currentAreaId === target) return true
  const path = findA5G3LevelPath(driver.currentAreaId, target, opts.forbiddenAreas)
  if (path === null) return false

  for (let i = 0; i < path.length && budgetLeft(driver, reserve) > 0; i++) {
    const edge = path[i]!
    const edgeBudget = capBudget(driver, stepCap, reserve)
    if (edgeBudget <= 0) break

    let moved = false
    if (edge.kind === 'anya-red-portal') {
      moved = openAnyaPortalAndEnterL121(driver, visited, {
        reserveFrames: reserve,
        maxFrames: edgeBudget,
      })
    } else if (edge.kind === 'red-portal') {
      const res = useRedOrSpecialPortal(driver, A5G3_CONSTANTS.RED_PORTAL_OBJ, edge.to, {
        maxFrames: edgeBudget,
        interactAttempts: 4,
      })
      moved = res.ok && driver.currentAreaId === edge.to
    } else {
      moved = traverseA5G3Warp(driver, edge.to, visited, {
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
  if (driver.currentAreaId !== returnAreaId || budgetLeft(driver, reserveFrames) < 320) {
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

  walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_MALAH, {
    maxFrames: capBudget(driver, 140, reserveFrames),
    reserveFrames,
    arrivalRadius: 5,
  })
  interactWithNpcService(driver, A5G3_CONSTANTS.MALAH_TOWN, {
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

/** Return cleanly to `L109` Harrogath via existing Town Portal, inventory `tsc`/`tbk`, or `L123` WP. */
function returnToHarrogathA5G3(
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

  // 3. Fallback: navigate back via A5G3 graph / L123 WP with safe kiting, aborting early to cast
  //    a Town Portal the instant a dropped `tsc` is picked up along the way!
  const castInventoryTpToHarrogath = (): boolean => {
    const invNow = readPlayerInventoryItems(driver.adapter)
    const tpNow = invNow.find((it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'))
    if (tpNow === undefined || driver.currentAreaId === 109) return driver.currentAreaId === 109
    if (!driver.useInventoryItem(tpNow.unitId)) return false
    safeStepFrames(
      driver,
      16,
      () =>
        readActiveUnits(driver.adapter).objects.some(
          (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 109,
        ),
      reserve,
    )
    const spawned = readActiveUnits(driver.adapter).objects.find(
      (o) => o.isPortal && o.levelId === driver.currentAreaId && o.portalDestLevelId === 109,
    )
    if (spawned === undefined) return false
    const ok = driver.enterPortal(spawned.unitId, {
      maxFrames: capBudget(driver, 180, reserve),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    return ok && driver.currentAreaId === 109
  }

  if (driver.currentAreaId === 124 && budgetLeft(driver, reserve) > 40) {
    navigateA5G3ToLevel(driver, 123, visited, {
      primarySkillId: opts.primarySkillId,
      reserveFrames: reserve,
      stepMaxFrames: 700,
      engageBlockingMonsters: true,
    })
    if (castInventoryTpToHarrogath()) return true
  }

  if (driver.currentAreaId === 123 && budgetLeft(driver, reserve) > 40) {
    const l123Rooms = readGeneratedLevelRooms(driver.adapter, 123)
    const wpRoom = l123Rooms.find((r) => r.presets.some((p) => p.unitType === 2 && p.classId === 494))
    const wpTarget: ObservedPoint =
      wpRoom !== undefined
        ? { x: wpRoom.subX + (wpRoom.subW >> 1), y: wpRoom.subY + (wpRoom.subH >> 1) }
        : { x: driver.observePlayer().x + 200, y: driver.observePlayer().y - 50 }
    const hasTpScroll = (): boolean =>
      readPlayerInventoryItems(driver.adapter).some(
        (it) => it.isInventory && (it.code === 'tsc' || it.code === 'tbk'),
      )
    navigateA5G3SameLevelFrontier(driver, 123, wpTarget, {
      stopWhen: () => {
        if (driver.currentAreaId === 109 || hasTpScroll()) return true
        const wpObj = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 123 && o.isWaypoint,
        )
        if (wpObj === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, wpObj.x, wpObj.y) <= 10
      },
      maxFrames: capBudget(driver, 1100, reserve),
      engageBlockingMonsters: true,
      primarySkillId: opts.primarySkillId,
    })
    if (hasTpScroll() && castInventoryTpToHarrogath()) return true
    if (driver.currentAreaId === 123 && budgetLeft(driver, reserve) > 20) {
      const jumped = driver.useWaypoint(109, {
        maxFrames: capBudget(driver, 350, reserve),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      if (jumped && (driver.currentAreaId as number) === 109) return true
    }
  }

  return navigateA5G3ToLevel(driver, 109, visited, {
    primarySkillId: opts.primarySkillId,
    reserveFrames: reserve,
    stepMaxFrames: 1200,
    engageBlockingMonsters: true,
  })
}

/**
 * Compute deterministic spatially distributed patrol targets across `L121..L124`:
 * - In `L121`: walk straight north through the courtyard up to Pindleskin (`SU#50`) & temple entrance.
 * - In `L122`/`L123`: cover all 4 quadrants cleanly via nearest-neighbor spatial buckets.
 * - In `L124`: sweep the 4 cross-wings (`N, E, S, W`) from the central hub.
 */
function buildA5G3PatrolTargets(
  driver: BotDriver,
  levelId: number,
  targetCount: number,
): readonly ObservedPoint[] {
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  if (rooms2.length === 0) return []

  if (levelId === 121) {
    // Temple entrance courtyard -> Pindleskin hall -> warp room to L122.
    const sorted = [...rooms2].sort((a, b) => a.subY - b.subY || a.subX - b.subX)
    const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === 122))
    const out: ObservedPoint[] = []
    if (warpRoom !== undefined) {
      out.push({ x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) })
    }
    const step = Math.max(1, Math.floor(sorted.length / Math.max(1, targetCount)))
    for (let i = 0; i < sorted.length && out.length < Math.max(targetCount, 4); i += step) {
      const r = sorted[i]!
      out.push({ x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) })
    }
    return out
  }

  if (levelId === 124) {
    // Cross-shaped Halls of Vaught (`Def 864 NihlE/N/S/W.ds1`): visit the 4 wing tips cleanly!
    let minX = Number.MAX_SAFE_INTEGER
    let maxX = -Number.MAX_SAFE_INTEGER
    let minY = Number.MAX_SAFE_INTEGER
    let maxY = -Number.MAX_SAFE_INTEGER
    for (let i = 0; i < rooms2.length; i++) {
      const r = rooms2[i]!
      if (r.subX < minX) minX = r.subX
      if (r.subX + r.subW > maxX) maxX = r.subX + r.subW
      if (r.subY < minY) minY = r.subY
      if (r.subY + r.subH > maxY) maxY = r.subY + r.subH
    }
    const wingTips: ObservedPoint[] = [
      { x: minX + 205, y: minY + 20 }, // North wing (`NihlN.ds1` Obj 462 @ +205,+20)
      { x: minX + 394, y: minY + 205 }, // East wing (`NihlE.ds1` Obj 462 @ +394,+205)
      { x: minX + 206, y: minY + 391 }, // South wing (`NihlS.ds1` Obj 462 @ +206,+391)
      { x: minX + 20, y: minY + 205 }, // West wing (`NihlW.ds1` Obj 462 @ +20,+205)
    ]
    const plr = driver.observePlayer()
    wingTips.sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y))
    return wingTips
  }

  // L122 & L123: coarse 55-subtile spatial buckets ordered by deterministic nearest-neighbor tour.
  const bucketSize = 55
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
  const ordered: ObservedPoint[] = []
  const used = new Set<number>()
  let curX = plr.x
  let curY = plr.y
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

  const limit = Math.max(targetCount, 6)
  if (ordered.length <= limit) return ordered
  const out: ObservedPoint[] = []
  const stride = ordered.length / limit
  for (let i = 0; i < limit; i++) {
    out.push(ordered[Math.min(ordered.length - 1, Math.floor(i * stride))]!)
  }
  return out
}

/**
 * Optionally pop a nearby unopened Evil Urn (`Obj 466`) in `L123`/`L124` if one sits right along
 * our sweep path, exercising `OBJ_OperateFn_SparklyChestOrTrapSpawner_6FC8EDB0_113c` cleanly.
 */
function tryOperateNearbyEvilUrn(driver: BotDriver, levelId: number, endFrame: number): boolean {
  if ((levelId !== 123 && levelId !== 124) || driver.frame + 25 >= endFrame) return false
  const plr = driver.observePlayer()
  const urn = readActiveUnits(driver.adapter).objects.find(
    (o) =>
      o.levelId === levelId &&
      o.classId === A5G3_CONSTANTS.EVIL_URN_OBJ &&
      o.animMode === 0 &&
      distSq(plr.x, plr.y, o.x, o.y) <= 18 * 18,
  )
  if (urn === undefined) return false
  driver.walkTo(urn.x, urn.y, {
    arrivalRadius: 3,
    maxFrames: Math.min(60, Math.max(0, endFrame - driver.frame - 10)),
    allowedLevelIds: new Set<number>([levelId]),
  })
  const pAfter = driver.observePlayer()
  if (chebyshevDist(pAfter.x, pAfter.y, urn.x, urn.y) <= 5 && driver.frame + 4 < endFrame) {
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, urn.unitId))
    safeStepFrames(driver, 8, undefined, 0)
    return true
  }
  return false
}

function sweepA5G3CombatLevel(
  driver: BotDriver,
  levelId: number,
  roomsPerLevel: number,
  skillPlan: ReturnType<typeof resolveLearnedSkillPlan>,
  levelEndFrame: number,
  expectedMonsters: readonly number[],
  opts: { readonly popEvilUrn?: boolean | undefined } = {},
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
  let poppedUrn = false
  const patrolTargets = buildA5G3PatrolTargets(driver, levelId, Math.max(roomsPerLevel, 6))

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
      navigateA5G3SameLevelFrontier(driver, levelId, pt, {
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
    if (opts.popEvilUrn === true && !poppedUrn && driver.frame < levelEndFrame) {
      poppedUrn = tryOperateNearbyEvilUrn(driver, levelId, levelEndFrame)
      recordSeen()
    }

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
        kiteAndEngageA5G3(driver, levelId, {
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

/** Goal runner for `visit-and-clear-levels` on `A5G3` cells (`L121..L124`). */
function runA5G3VisitAndClearLevels(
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
  for (const lvl of [121, 122, 123, 124]) {
    if (!targetLevelSet.has(lvl) && lvl !== params.startWaypointAreaId) {
      // Allow L123 transit to L124 when starting via L123 WP.
      if (lvl === 123 && targetLevelSet.has(124)) continue
      forbiddenAreas.add(lvl)
    }
  }

  if (
    params.startWaypointAreaId !== undefined &&
    params.startWaypointAreaId !== driver.currentAreaId &&
    budgetLeft(driver) > 30
  ) {
    const wpOk = navigateA5G3ToLevel(driver, params.startWaypointAreaId, visited, {
      primarySkillId: skillPlan.primarySkillId,
      stepMaxFrames: 450,
    })
    notes.push(`wp:${String(params.startWaypointAreaId)}:${wpOk ? 'ok' : 'fail'}`)
  }

  const returnReserve = params.returnToTown === true ? 220 : FINAL_CHECKPOINT_RESERVE_FRAMES
  const combatTargets = cell.targetLevels.filter((lvl) => lvl !== 109)
  const preferDirectPortal = targetLevelSet.has(121)

  for (let i = 0; i < combatTargets.length && budgetLeft(driver, returnReserve) > 20; i++) {
    const targetLvl = combatTargets[i]!
    const remainingTargets = combatTargets.length - i
    const totalAvail = budgetLeft(driver, returnReserve)
    const slice = Math.floor(totalAvail / remainingTargets)
    const levelEndFrame = Math.min(driver.maxFrames - returnReserve, driver.frame + slice)

    if (driver.currentAreaId !== targetLvl) {
      const navBudget = Math.min(
        Math.floor(slice * 0.65) + 200,
        Math.max(0, levelEndFrame - driver.frame),
      )
      const arrived = navigateA5G3ToLevel(driver, targetLvl, visited, {
        primarySkillId: skillPlan.primarySkillId,
        reserveFrames: returnReserve,
        stepMaxFrames: navBudget,
        preferDirectPortal: preferDirectPortal && targetLvl === 121,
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
      sweepA5G3CombatLevel(
        driver,
        targetLvl,
        roomsPerLevel,
        skillPlan,
        sweepEnd,
        cell.expectedMonsters,
        { popEvilUrn: params.stage === 'pop-evil-urn' },
      )
    }
    safeCheckpointQuestLog(driver, state)
  }

  if (params.returnToTown === true && driver.currentAreaId !== 109 && budgetLeft(driver) > 25) {
    const back = returnToHarrogathA5G3(driver, visited, {
      primarySkillId: skillPlan.primarySkillId,
    })
    notes.push(`return-l109:${back ? 'ok' : 'fail'}`)
  }
}

/**
 * Locate Nihlathak's wing in `L124` Halls of Vaught:
 * 1. If `526:nihlathakboss` is already loaded in `activeUnits.monsters`, return his exact position.
 * 2. If `Obj 462` (`Nihlathak_outside_town`) is visible in `activeUnits.objects` or `Room2.presets`,
 *    return its exact position.
 * 3. Otherwise deterministically sweep the 4 cross-arms of `L124` (`N, E, S, W`) until Nihlathak
 *    spawns!
 */
function findNihlathakAnchorInL124(driver: BotDriver): ObservedPoint | null {
  const units = readActiveUnits(driver.adapter)
  const boss = units.monsters.find(
    (m) => m.levelId === 124 && m.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS && !m.isDead,
  )
  if (boss !== undefined) return { x: boss.x, y: boss.y }

  const markerObj = units.objects.find(
    (o) => o.levelId === 124 && o.classId === A5G3_CONSTANTS.NIHLATHAK_SPAWN_MARKER_OBJ,
  )
  if (markerObj !== undefined) return { x: markerObj.x, y: markerObj.y }

  const rooms2 = readGeneratedLevelRooms(driver.adapter, 124)
  for (let i = 0; i < rooms2.length; i++) {
    const pre = rooms2[i]!.presets.find(
      (p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === A5G3_CONSTANTS.NIHLATHAK_SPAWN_MARKER_OBJ,
    )
    if (pre !== undefined) return { x: pre.x, y: pre.y }
  }
  return null
}

/**
 * Full 2-milestone `A5Q4` Betrayal of Harrogath (`Woo!` Word 38, `dwQuestId = 34`):
 * 1. `a5q4-kill-nihlathak`: Jump to `L123` Halls of Pain WP -> descend Warp `77` to `L124` Halls
 *    of Vaught -> find & kill **`526:nihlathakboss`** -> `w38 & 0x2002`.
 * 2. `a5q4-anya-personalize`: Return to `L109` Harrogath -> walk to Anya (`512`) -> send scroll
 *    `0x4EB4` (`w38 & 0x0010`) + pick white `cap` to cursor (`C2S 0x19`) + `C2S 0x38 (0, npcGuid,
 *    capGuid)` + `C2S 0x30` -> personalizes `cap` + `w38 & 0x0001`.
 */
function runQuestA5Q4BetrayalOfHarrogath(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: { questCheckpoints: number },
  notes: string[],
): void {
  const params: ActGoalParams = cell.params ?? {}
  // Invest unspent Sorceress skill points in town into Static Field (42, lv4, 8-tile AoE,
  // 9 mana, -25% current HP in Normal — strips Nihlathak's 3,644 HP + Ice Boars cleanly!).
  const plrStart = driver.observePlayer()
  if (plrStart.skillPoints > 0 && driver.frame + 10 < driver.maxFrames) {
    let pts = plrStart.skillPoints
    while (pts > 0 && driver.frame + 4 < driver.maxFrames) {
      driver.sendC2S(encodeSpendSkillPoint(42))
      safeStepFrames(driver, 2)
      pts--
    }
  }
  const skillPlan = resolveLearnedSkillPlan(driver, cell, params.primarySkillId)
  primeInitialSkills(driver, skillPlan)
  const itemCode = params.itemCode !== undefined ? params.itemCode : 'cap'
  const reserveForTurnIn = params.claimReward !== false ? 1200 : FINAL_CHECKPOINT_RESERVE_FRAMES

  // Step 1: Jump via L123 WP and descend to L124 Halls of Vaught.
  const wpTarget = params.startWaypointAreaId !== undefined ? params.startWaypointAreaId : 123
  if (driver.currentAreaId !== wpTarget && driver.currentAreaId !== 124) {
    const ok = navigateA5G3ToLevel(driver, wpTarget, visited, {
      primarySkillId: skillPlan.primarySkillId,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: 450,
    })
    if (!ok) {
      notes.push(`a5q4-failed-wp:L${String(wpTarget)}`)
      return
    }
  }

  if (driver.currentAreaId !== 124 && budgetLeft(driver, reserveForTurnIn) > 40) {
    const entered = navigateA5G3ToLevel(driver, 124, visited, {
      primarySkillId: 47,
      reserveFrames: reserveForTurnIn,
      stepMaxFrames: Math.min(1200, budgetLeft(driver, reserveForTurnIn)),
      rushMode: true,
    })
    if (!entered || driver.currentAreaId !== 124) {
      notes.push(`a5q4-failed-enter-l124:at=L${String(driver.currentAreaId)}`)
      return
    }
  }

  // Step 2: Locate and kill Nihlathak (`526:nihlathakboss`, SU#60) in L124.
  const isNihlathakDone = (): boolean => (readPlayerQuestWord(driver.adapter, 38) & 0x2002) === 0x2002
  const findLivingNihlathak = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) =>
        m.levelId === 124 &&
        m.classId === A5G3_CONSTANTS.NIHLATHAK_BOSS &&
        m.isHostile &&
        !m.isDead,
    )

  const wingTargets = buildA5G3PatrolTargets(driver, 124, 4)
  let wingIdx = 0
  let didMalahRefill = false

  while (!isNihlathakDone() && budgetLeft(driver, reserveForTurnIn) > 40) {
    const iterStartFrame = driver.frame
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      notes.push('a5q4-player-died')
      return
    }

    const boss = findLivingNihlathak()
    if (
      !didMalahRefill &&
      ((boss !== undefined && (p.mana < 220 || p.hp < 210)) || p.hp < 90) &&
      budgetLeft(driver, reserveForTurnIn) > 450
    ) {
      const refilled = refillAtMalahViaTownPortal(driver, 124, visited, reserveForTurnIn)
      if (refilled) {
        didMalahRefill = true
        notes.push('a5q4-malah-refill:ok')
        continue
      }
    }
    if (boss === undefined) {
      const anchor = findNihlathakAnchorInL124(driver)
      const searchGoal = anchor ?? wingTargets[wingIdx % Math.max(1, wingTargets.length)]!
      if (anchor === null) wingIdx++
      navigateA5G3SameLevelFrontier(
        driver,
        124,
        () => findNihlathakAnchorInL124(driver) ?? searchGoal,
        {
          stopWhen: () => {
            if (isNihlathakDone() || findLivingNihlathak() !== undefined) return true
            if (anchor === null && findNihlathakAnchorInL124(driver) !== null) return true
            const cur = driver.observePlayer()
            const tol = anchor !== null ? 14 : 26
            return chebyshevDist(cur.x, cur.y, searchGoal.x, searchGoal.y) <= tol
          },
          maxFrames: capBudget(driver, 950, reserveForTurnIn),
          engageBlockingMonsters: true,
          primarySkillId: 47,
        },
      )
      if (driver.frame === iterStartFrame) {
        if (safeStepFrames(driver, 2, () => isNihlathakDone(), reserveForTurnIn) <= 0) break
      }
      continue
    }

    if (chebyshevDist(p.x, p.y, boss.x, boss.y) > 26) {
      navigateA5G3SameLevelFrontier(
        driver,
        124,
        () => {
          const cur = findLivingNihlathak()
          return cur !== undefined ? { x: cur.x, y: cur.y } : { x: boss.x, y: boss.y }
        },
        {
          stopWhen: () => {
            if (isNihlathakDone()) return true
            const cur = findLivingNihlathak()
            if (cur === undefined) return true
            const pw = driver.observePlayer()
            return chebyshevDist(pw.x, pw.y, cur.x, cur.y) <= 24
          },
          maxFrames: capBudget(driver, 300, reserveForTurnIn),
          engageBlockingMonsters: true,
          primarySkillId: 64,
        },
      )
    }

    if (!isNihlathakDone() && budgetLeft(driver, reserveForTurnIn) > 20) {
      const curBoss = findLivingNihlathak()
      if (curBoss !== undefined) {
        kiteAndEngageA5G3(driver, 124, {
          searchRadius: 50,
          priorityClassIds: [A5G3_CONSTANTS.NIHLATHAK_BOSS],
          primarySkillId: 47,
          anchor: { x: curBoss.x, y: curBoss.y },
          maxFrames: capBudget(driver, 900, reserveForTurnIn),
          stopWhen: () => isNihlathakDone(),
          reserveFrames: reserveForTurnIn,
        })
      }
    }
    maintainCombatVitals(driver, 124, driver.maxFrames - reserveForTurnIn)
    if (driver.frame === iterStartFrame) {
      if (safeStepFrames(driver, 2, () => isNihlathakDone(), reserveForTurnIn) <= 0) break
    }
  }

  // Wait briefly for Nihlathak's death event (special quest event 17) & quest flags to settle.
  if (!isNihlathakDone() && budgetLeft(driver, reserveForTurnIn) > 10) {
    safeStepFrames(driver, 35, () => isNihlathakDone(), reserveForTurnIn)
  }
  if (isNihlathakDone()) {
    safeStepFrames(driver, 18, undefined, reserveForTurnIn)
    safeCheckpointQuestLog(driver, state)
    notes.push(`a5q4-nihlathak-killed:w38=0x${readPlayerQuestWord(driver.adapter, 38).toString(16)}`)
    // Grab any nearby dropped `tsc`, healing, or mana potion on Nihlathak's platform before exiting.
    maintainCombatVitals(driver, 124, Math.min(driver.maxFrames - 200, driver.frame + 60))
  } else {
    notes.push(`a5q4-nihlathak-incomplete:w38=0x${readPlayerQuestWord(driver.adapter, 38).toString(16)}`)
  }

  // Step 3: Return to L109 Harrogath and claim Anya's Personalization reward (`0x4EB4` + `C2S 0x38` on `cap`).
  if (params.claimReward !== false && isNihlathakDone() && budgetLeft(driver) > 40) {
    const returned = returnToHarrogathA5G3(driver, visited, {
      primarySkillId: 64,
      reserveFrames: 380,
    })
    if (returned && driver.observePlayer().areaId === 109 && budgetLeft(driver) > 25) {
      walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_WAYPOINT, {
        maxFrames: capBudget(driver, 160),
        arrivalRadius: 8,
      })
      walkToHarrogathLandmark(driver, A5G3_CONSTANTS.L109_ANYA, {
        maxFrames: capBudget(driver, 240),
        arrivalRadius: 5,
      })
      const anyaRes = interactWithNpcService(driver, A5G3_CONSTANTS.ANYA_TOWN, {
        scrollIds: [A5G3_CONSTANTS.SCROLL_A5Q4_ANYA_REWARD],
        cursorItemCode: itemCode,
        serviceMenuOption: 0,
        closeAfter: true,
        maxFrames: capBudget(driver, 260),
      })
      safeStepFrames(driver, 6)
      safeCheckpointQuestLog(driver, state)
      const w38Final = readPlayerQuestWord(driver.adapter, 38)
      if (anyaRes.ok && (w38Final & 0x0001) !== 0) {
        notes.push(`a5q4-anya-personalized:${itemCode}:w38=0x${w38Final.toString(16)}`)
      } else {
        notes.push(`a5q4-anya-incomplete:ok=${String(anyaRes.ok)}:w38=0x${w38Final.toString(16)}`)
      }
    } else {
      notes.push('a5q4-failed-return-l109')
    }
  }
}

/**
 * Execute an Act 5 `A5G3` catalog cell goal deterministically via `BotDriver`.
 */
export function runAct5A5G3CatalogGoal(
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
      runA5G3VisitAndClearLevels(driver, cell, visited, state, notes)
      break
    case 'quest-a5q4-betrayal-of-harrogath':
      runQuestA5Q4BetrayalOfHarrogath(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(
        `Act 5 A5G3 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`,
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

// Wrap `5:visit-and-clear-levels` strictly for `cell.group === 'A5G3'` while preserving the
// existing Act 5 runner (A5G1/A5G2/A5G4/A5G5) without touching `goals-act5.ts`.
const previousAct5VisitRunner = resolveCatalogGoalRunner({
  group: 'A5G1',
  goal: 'visit-and-clear-levels',
} as ActCatalogCell)

registerCatalogGoalRunner(5, 'visit-and-clear-levels', (driver, cell) => {
  if (cell.group === 'A5G3') {
    return runAct5A5G3CatalogGoal(driver, cell)
  }
  if (previousAct5VisitRunner !== undefined) {
    return previousAct5VisitRunner(driver, cell)
  }
  throw new Error(`No Act 5 visit-and-clear-levels runner registered for group "${cell.group}"`)
})

registerCatalogGoalRunner(5, 'quest-a5q4-betrayal-of-harrogath', runAct5A5G3CatalogGoal)
