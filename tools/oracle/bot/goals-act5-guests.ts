/**
 * `#2105` (`[K9-11]`): Deterministic fast Teleport-assisted Act 5 Nightmare & Hell guest monster
 * sweep goal (`sweep-act5-guests`) for `tools/oracle/act5-nm-hell-guest-catalog.json`.
 *
 * Strict Engineering Invariants:
 * 1. Read-only kernel observation via `kernel-observer.ts` (zero memory writes, zero RNG use).
 * 2. C2S-only actions via `BotDriver` and `primitives.ts`.
 * 3. 100% deterministic (zero `Math.random`, zero `Date.now`, zero `performance.now`).
 * 4. Lean frame budgets: early-exits each level as soon as all rolled expected guest monsters
 *    (and any expected guest minions) are observed in live `t1` units and real combat occurs.
 */

import type { Act5GuestCatalogCell } from '../act5-guest-catalog-schema.ts'
import type { Act5GuestMonsterPoolData } from '../extract-act-catalog-data.ts'
import { extractAct5GuestMonsterPool } from '../extract-act-catalog-data.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_MONSTER,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseInventoryItem,
} from './c2s-encoders.ts'
import {
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  extractReadOnlyKernelView,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
} from './kernel-observer.ts'
import {
  bucketKey,
  chebyshevDist,
  distSq,
  findPath,
  hasClearLine,
} from './pathfinder.ts'
import { useRedOrSpecialPortal } from './primitives.ts'

const SKILL_FROZEN_ARMOR = 40
const SKILL_STATIC_FIELD = 42
const SKILL_FIRE_BALL = 47
const SKILL_TELEPORT = 54
const SKILL_FROZEN_ORB = 64

const TELEPORT_MIN_MANA = 25
const RED_PORTAL_CLASS_ID = 60
const BARRICADE_HELL_PORTAL_DEFS: ReadonlySet<number> = new Set([955, 956])
const REJUV_CODES: ReadonlySet<string> = new Set(['rvl', 'rvs'])
const HEAL_POTION_CODES: ReadonlySet<string> = new Set([
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])
const MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])

const STATIONARY_DESTRUCTIBLE_CLASS_SET: ReadonlySet<number> = new Set([
  432, 433, 434, 435, 524, 525,
])

const L109_WAYPOINT_POS: ObservedPoint = { x: 5114, y: 5069 }

type GuestEdgeKind = 'outdoor' | 'red-portal' | 'warp'

interface GuestLevelEdge {
  readonly to: number
  readonly kind: GuestEdgeKind
}

/**
 * Full Act 5 NM/Hell level connectivity graph across all 20 active guest levels (`L110..L119`,
 * `L122..L131`) anchored at the 8 non-town Act 5 waypoints (`111, 112, 113, 115, 117, 118, 123, 129`).
 */
const ACT5_GUEST_LEVEL_GRAPH: ReadonlyMap<number, readonly GuestLevelEdge[]> = new Map([
  [110, [{ to: 111, kind: 'outdoor' }]],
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
  [118, [{ to: 119, kind: 'warp' }]],
  [119, [{ to: 118, kind: 'warp' }]],
  [122, [{ to: 123, kind: 'warp' }]],
  [
    123,
    [
      { to: 122, kind: 'warp' },
      { to: 124, kind: 'warp' },
    ],
  ],
  [124, [{ to: 123, kind: 'warp' }]],
  [128, [{ to: 129, kind: 'warp' }]],
  [
    129,
    [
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
  [131, [{ to: 130, kind: 'warp' }]],
])

export interface Act5GuestSweepRunSummary {
  readonly cellId: string
  readonly difficulty: 1 | 2
  readonly seed: number
  readonly framesUsed: number
  readonly visitedLevels: readonly number[]
  readonly finalAreaId: number
  readonly observedMonsters: readonly number[]
  readonly missingExpectedMonsters: readonly number[]
  readonly combatEngagements: number
  readonly notes: readonly string[]
}

/**
 * Pure read-only helper: inspects `pGame->pMonReg[levelId]` (`+0xF0 + levelId * 4`, count `+0x10`,
 * stride `0x34` at `+0x14`) to return the exact monster class IDs rolled by `MONREG` for `levelId`.
 */
export function readLevelMonRegClassIds(driver: BotDriver, levelId: number): number[] {
  const { m, pGame } = extractReadOnlyKernelView(driver.adapter)
  if (pGame === 0 || levelId <= 0 || levelId >= 137) return []
  const pRegion = m.u32((pGame + 0xf0 + levelId * 4) >>> 0) >>> 0
  if (pRegion === 0) return []
  const count = m.u8((pRegion + 0x10) >>> 0)
  const out: number[] = []
  for (let i = 0; i < count && i < 13; i++) {
    out.push(m.u16((pRegion + 0x14 + i * 0x34) >>> 0))
  }
  return out
}

function findAct5GuestLevelPath(fromArea: number, toArea: number): readonly GuestLevelEdge[] | null {
  const start = fromArea | 0
  const goal = toArea | 0
  if (start === goal) return []
  const queue: number[] = [start]
  const visited = new Set<number>([start])
  const prev = new Map<number, { readonly from: number; readonly edge: GuestLevelEdge }>()
  let head = 0
  while (head < queue.length) {
    const cur = queue[head++]!
    const edges = ACT5_GUEST_LEVEL_GRAPH.get(cur)
    if (!edges) continue
    for (const edge of edges) {
      if (visited.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: cur, edge })
      if (edge.to === goal) {
        const rev: GuestLevelEdge[] = []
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

function isPlayerDead(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.hp <= 0 || p.animMode === 0 || p.animMode === 17
}

function findRoomAt(rooms: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) return r
  }
  return undefined
}

function sampleActiveMonsters(driver: BotDriver, observedSet: Set<number>): void {
  const units = readActiveUnits(driver.adapter)
  for (let i = 0; i < units.monsters.length; i++) {
    const mon = units.monsters[i]!
    if (!mon.isNpc) {
      observedSet.add(mon.classId)
    }
  }
}

function stepAndSample(
  driver: BotDriver,
  frames: number,
  observedSet: Set<number>,
  stopWhen?: () => boolean,
): number {
  const avail = Math.max(0, driver.maxFrames - 4 - driver.frame)
  const cap = Math.min(Math.max(0, frames | 0), avail)
  if (cap <= 0) return 0
  let stepped = 0
  while (stepped < cap) {
    const chunk = Math.min(4, cap - stepped)
    const did = driver.stepFrames(chunk, stopWhen)
    stepped += did
    sampleActiveMonsters(driver, observedSet)
    if (did < chunk || (stopWhen !== undefined && stopWhen())) break
  }
  return stepped
}

function maintainVitals(
  driver: BotDriver,
  observedSet: Set<number>,
  endFrame: number,
  minHpPct = 62,
  minMana = 35,
): void {
  if (driver.frame >= endFrame || isPlayerDead(driver)) return
  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return

  const items = readPlayerInventoryItems(driver.adapter)
  const invRejuv = items
    .filter((it) => it.isInventory && REJUV_CODES.has(it.code))
    .sort((a, b) => (a.code === 'rvl' ? 0 : 1) - (b.code === 'rvl' ? 0 : 1) || a.unitId - b.unitId)[0]
  if (invRejuv !== undefined) {
    driver.sendC2S(encodeUseInventoryItem(invRejuv.unitId, plr.x, plr.y))
    stepAndSample(driver, 2, observedSet)
    return
  }

  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 45, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const after = driver.observePlayer()
  if (after.maxHp > 0 && after.hp * 100 < after.maxHp * minHpPct) {
    const invHp = items.find((it) => it.isInventory && HEAL_POTION_CODES.has(it.code))
    if (invHp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(invHp.unitId, after.x, after.y))
      stepAndSample(driver, 2, observedSet)
    }
  }
  if (after.mana < minMana && driver.frame < endFrame) {
    const invMp = items.find((it) => it.isInventory && MANA_POTION_CODES.has(it.code))
    if (invMp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(invMp.unitId, after.x, after.y))
      stepAndSample(driver, 2, observedSet)
    }
  }
}

function castTeleportTo(
  driver: BotDriver,
  levelId: number,
  dest: ObservedPoint,
  observedSet: Set<number>,
  endFrame: number,
): boolean {
  const p = driver.observePlayer()
  if (p.mana < TELEPORT_MIN_MANA || driver.frame + 4 > endFrame || isPlayerDead(driver)) {
    return false
  }
  if (p.rightSkillId !== SKILL_TELEPORT) {
    driver.selectSkill('right', SKILL_TELEPORT)
  }
  driver.sendC2S(encodeRightSkillOnLocation(dest.x, dest.y))
  const moved = (): boolean => {
    const q = driver.observePlayer()
    return q.areaId !== levelId || chebyshevDist(q.x, q.y, p.x, p.y) > 3
  }
  stepAndSample(driver, Math.min(14, Math.max(0, endFrame - driver.frame)), observedSet, moved)
  return moved()
}

function findBestTeleportHop(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  hopRange = 22,
  allowCrossLevel = false,
  visitedBuckets?: ReadonlySet<string>,
): ObservedPoint | null {
  const p = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = allowCrossLevel ? [] : readGeneratedLevelRooms(driver.adapter, levelId)
  const hostiles = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
  )
  const curD = distSq(p.x, p.y, target.x, target.y)
  const curLinear = Math.sqrt(curD)
  const maxLinear = Math.max(0, curLinear - 6)
  const maxD = maxLinear * maxLinear

  for (const minCrowdDist of [3, 0]) {
    let best: ObservedPoint | null = null
    let bestScore = Number.MAX_SAFE_INTEGER

    for (let dy = -hopRange; dy <= hopRange; dy += 2) {
      for (let dx = -hopRange; dx <= hopRange; dx += 2) {
        if (dx * dx + dy * dy > hopRange * hopRange) continue
        const x = p.x + dx
        const y = p.y + dy
        const d = distSq(x, y, target.x, target.y)
        if (d > maxD || d >= bestScore) continue
        if (visitedBuckets !== undefined && visitedBuckets.has(bucketKey(x, y, 14))) continue
        const mask = grid.getMask(x, y)
        if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        if (!allowCrossLevel && findRoomAt(rooms2, x, y) === undefined) continue
        if (minCrowdDist > 0) {
          let crowded = false
          for (let i = 0; i < hostiles.length; i++) {
            if (chebyshevDist(x, y, hostiles[i]!.x, hostiles[i]!.y) <= minCrowdDist) {
              crowded = true
              break
            }
          }
          if (crowded) continue
        }
        best = { x, y }
        bestScore = d
      }
    }
    if (best !== null) return best
  }
  return null
}

const BFS_CARDINAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

/**
 * Flood-fill reachable loaded walkable tiles strictly excluding `visitedBuckets` to find either:
 * 1. An unvisited tile touching an unloaded `Room2` of `levelId` closest to `target`, or
 * 2. Any unvisited reachable tile closest to `target` (navigates cleanly around dead-end U-walls).
 */
function findStrictUnvisitedGoal(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  visitedBuckets: ReadonlySet<string>,
  bucketSz: number,
  allowCrossLevel: boolean,
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = allowCrossLevel ? [] : readGeneratedLevelRooms(driver.adapter, levelId)
  const allowPt = (x: number, y: number): boolean =>
    allowCrossLevel || findRoomAt(rooms2, x, y) !== undefined

  if (!allowCrossLevel && allowPt(target.x, target.y)) {
    const direct = findPath(
      grid,
      { x: plr.x, y: plr.y },
      { x: target.x, y: target.y },
      { arrivalRadius: 5, maxNodes: 16000, allowedLevelIds: new Set([levelId]) },
    )
    if (direct.reachedGoal) return target
  }

  const qx: number[] = [plr.x]
  const qy: number[] = [plr.y]
  const seen = new Set<number>([(plr.x & 0xffff) | ((plr.y & 0xffff) << 16)])
  let head = 0
  let bestFrontier: ObservedPoint | null = null
  let bestFrontierScore = Number.MAX_SAFE_INTEGER
  let bestUnvisited: ObservedPoint | null = null
  let bestUnvisitedScore = Number.MAX_SAFE_INTEGER

  while (head < qx.length && head < 28000) {
    const cx = qx[head]!
    const cy = qy[head]!
    head += 1
    let touchesUnloaded = false
    for (let d = 0; d < 4; d++) {
      const nx = cx + BFS_CARDINAL_DIRS[d]![0]
      const ny = cy + BFS_CARDINAL_DIRS[d]![1]
      const mask = grid.getMask(nx, ny)
      if (mask === null) {
        if (allowPt(nx, ny) && !visitedBuckets.has(bucketKey(nx, ny, bucketSz))) {
          touchesUnloaded = true
        }
        continue
      }
      if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (!allowCrossLevel && grid.getLevelIdAt(nx, ny) !== levelId) continue
      if (!allowPt(nx, ny)) continue
      const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
      if (seen.has(k)) continue
      seen.add(k)
      qx.push(nx)
      qy.push(ny)
    }

    if (cx === plr.x && cy === plr.y) continue
    const bk = bucketKey(cx, cy, bucketSz)
    if (visitedBuckets.has(bk)) continue
    const score = distSq(cx, cy, target.x, target.y)
    if (touchesUnloaded) {
      if (score < bestFrontierScore) {
        bestFrontierScore = score
        bestFrontier = { x: cx, y: cy }
      }
    } else if (score < bestUnvisitedScore) {
      bestUnvisitedScore = score
      bestUnvisited = { x: cx, y: cy }
    }
  }

  return bestFrontier ?? bestUnvisited
}

/**
 * Rapidly move toward `target` using Teleport (`54`) hops backed by strict-unvisited BFS
 * collision-grid exploration so U-shaped dungeon walls, closed doors, and barricade canyons
 * never trap greedy movement. Proactively drinks Full Rejuvs (`< 75%` HP) for Hell survival.
 */
function teleportOrWalkToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  observedSet: Set<number>,
  opts: {
    readonly arrivalRadius: number
    readonly maxFrames: number
    readonly stopWhen?: () => boolean
    readonly allowCrossLevel?: boolean
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames - 4, driver.frame + opts.maxFrames)
  const visitedBuckets = new Set<string>()
  const BUCKET_SZ = 14
  let frontierGoal: ObservedPoint | null = null
  let stallCount = 0

  while (driver.frame < endFrame && !isPlayerDead(driver)) {
    sampleActiveMonsters(driver, observedSet)
    if (opts.stopWhen !== undefined && opts.stopWhen()) return true
    const p = driver.observePlayer()
    if (!opts.allowCrossLevel && p.areaId !== levelId) return false
    if (chebyshevDist(p.x, p.y, target.x, target.y) <= opts.arrivalRadius) return true

    maintainVitals(driver, observedSet, endFrame, 75, 40)
    if (driver.frame >= endFrame || isPlayerDead(driver)) break

    visitedBuckets.add(bucketKey(p.x, p.y, BUCKET_SZ))
    if (frontierGoal !== null && chebyshevDist(p.x, p.y, frontierGoal.x, frontierGoal.y) <= 8) {
      visitedBuckets.add(bucketKey(frontierGoal.x, frontierGoal.y, BUCKET_SZ))
      frontierGoal = null
    }

    const activeGoal = frontierGoal ?? target
    const hop = findBestTeleportHop(
      driver,
      p.areaId,
      activeGoal,
      22,
      opts.allowCrossLevel === true,
      frontierGoal === null ? visitedBuckets : undefined,
    )
    if (hop !== null && castTeleportTo(driver, p.areaId, hop, observedSet, endFrame)) {
      stallCount = 0
      continue
    }

    // Direct Teleport couldn't advance >= 6 subtiles: use strict-unvisited BFS corridor exploration!
    if (frontierGoal === null) {
      let nextGoal = findStrictUnvisitedGoal(
        driver,
        levelId,
        target,
        visitedBuckets,
        BUCKET_SZ,
        opts.allowCrossLevel === true,
      )
      if (nextGoal === null && visitedBuckets.size > 0) {
        visitedBuckets.clear()
        visitedBuckets.add(bucketKey(p.x, p.y, BUCKET_SZ))
        nextGoal = findStrictUnvisitedGoal(
          driver,
          levelId,
          target,
          visitedBuckets,
          BUCKET_SZ,
          opts.allowCrossLevel === true,
        )
      }
      if (nextGoal !== null) {
        frontierGoal = nextGoal
        const fHop = findBestTeleportHop(
          driver,
          p.areaId,
          frontierGoal,
          22,
          opts.allowCrossLevel === true,
        )
        if (fHop !== null && castTeleportTo(driver, p.areaId, fHop, observedSet, endFrame)) {
          stallCount = 0
          continue
        }
      }
    }

    const walkGoal = frontierGoal ?? target
    const walkRadius = frontierGoal !== null ? 6 : opts.arrivalRadius
    const before = driver.observePlayer()
    driver.walkTo(walkGoal.x, walkGoal.y, {
      arrivalRadius: walkRadius,
      maxFrames: Math.min(55, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      stopWhen: () => {
        sampleActiveMonsters(driver, observedSet)
        if (opts.stopWhen !== undefined && opts.stopWhen()) return true
        const q = driver.observePlayer()
        if (q.hp <= 0 || q.animMode === 0 || q.animMode === 17) return true
        if (q.maxHp > 0 && q.hp * 100 < q.maxHp * 75) return true
        return chebyshevDist(q.x, q.y, target.x, target.y) <= opts.arrivalRadius
      },
    })
    sampleActiveMonsters(driver, observedSet)
    const after = driver.observePlayer()
    if (chebyshevDist(before.x, before.y, after.x, after.y) <= 2) {
      if (frontierGoal !== null) {
        visitedBuckets.add(bucketKey(frontierGoal.x, frontierGoal.y, BUCKET_SZ))
        frontierGoal = null
      }
      stallCount += 1
      if (stallCount >= 12) break
    } else {
      stallCount = 0
    }
  }

  sampleActiveMonsters(driver, observedSet)
  if (opts.stopWhen !== undefined && opts.stopWhen()) return true
  const pEnd = driver.observePlayer()
  return chebyshevDist(pEnd.x, pEnd.y, target.x, target.y) <= opts.arrivalRadius
}

function findPresetRoomCenter(
  driver: BotDriver,
  levelId: number,
  defs: ReadonlySet<number>,
): ObservedPoint | null {
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const matching = rooms.filter((r) => r.levelPresetId !== null && defs.has(r.levelPresetId))
  if (matching.length === 0) return null
  let sumX = 0
  let sumY = 0
  for (const r of matching) {
    sumX += r.subX + (r.subW >> 1)
    sumY += r.subY + (r.subH >> 1)
  }
  return {
    x: Math.round(sumX / matching.length),
    y: Math.round(sumY / matching.length),
  }
}

function traverseGuestEdge(
  driver: BotDriver,
  edge: GuestLevelEdge,
  observedSet: Set<number>,
  visitedLevels: number[],
  maxFrames: number,
): boolean {
  const curLvl = driver.currentAreaId
  const destLvl = edge.to
  if (curLvl === destLvl) return true
  const endFrame = Math.min(driver.maxFrames - 4, driver.frame + maxFrames)

  if (edge.kind === 'outdoor') {
    // Teleport/walk toward the destination level's nearest Room2 across the outdoor border.
    const destRooms = readGeneratedLevelRooms(driver.adapter, destLvl)
    if (destRooms.length > 0) {
      const plr = driver.observePlayer()
      const nearestDest = [...destRooms].sort((a, b) => {
        const ax = a.subX + (a.subW >> 1)
        const ay = a.subY + (a.subH >> 1)
        const bx = b.subX + (b.subW >> 1)
        const by = b.subY + (b.subH >> 1)
        return distSq(plr.x, plr.y, ax, ay) - distSq(plr.x, plr.y, bx, by)
      })[0]!
      const destCenter: ObservedPoint = {
        x: nearestDest.subX + (nearestDest.subW >> 1),
        y: nearestDest.subY + (nearestDest.subH >> 1),
      }
      teleportOrWalkToward(driver, curLvl, destCenter, observedSet, {
        arrivalRadius: 8,
        maxFrames: Math.min(260, Math.max(0, endFrame - driver.frame)),
        allowCrossLevel: true,
        stopWhen: () => driver.currentAreaId === destLvl,
      })
    }
    if (driver.currentAreaId !== destLvl && driver.frame < endFrame) {
      driver.navigateToAdjacentOutdoorLevel(destLvl, {
        maxFrames: Math.max(0, endFrame - driver.frame),
        engageBlockingMonsters: false,
      })
      sampleActiveMonsters(driver, observedSet)
    }
    if (!visitedLevels.includes(driver.currentAreaId)) visitedLevels.push(driver.currentAreaId)
    return driver.currentAreaId === destLvl
  }

  if (edge.kind === 'red-portal') {
    const findPortal = (): ObservedObject | undefined => {
      const objs = readActiveUnits(driver.adapter).objects
      return (
        objs.find(
          (o) =>
            o.levelId === curLvl &&
            o.classId === RED_PORTAL_CLASS_ID &&
            o.portalDestLevelId === destLvl,
        ) ?? objs.find((o) => o.levelId === curLvl && o.classId === RED_PORTAL_CLASS_ID)
      )
    }

    if (findPortal() === undefined && (curLvl === 111 || curLvl === 112 || curLvl === 117)) {
      const portalCenter = findPresetRoomCenter(driver, curLvl, BARRICADE_HELL_PORTAL_DEFS)
      if (portalCenter !== null) {
        teleportOrWalkToward(driver, curLvl, portalCenter, observedSet, {
          arrivalRadius: 10,
          maxFrames: Math.max(0, endFrame - driver.frame - 90),
          stopWhen: () => {
            const po = findPortal()
            if (po === undefined) return false
            const p = driver.observePlayer()
            return chebyshevDist(p.x, p.y, po.x, po.y) <= 10
          },
        })
      }
    }

    const portal = findPortal()
    if (portal === undefined || driver.frame >= endFrame) return false

    teleportOrWalkToward(driver, curLvl, { x: portal.x, y: portal.y }, observedSet, {
      arrivalRadius: 4,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame - 35)),
    })

    const res = useRedOrSpecialPortal(driver, RED_PORTAL_CLASS_ID, destLvl, {
      maxFrames: Math.max(0, endFrame - driver.frame),
      interactAttempts: 4,
    })
    sampleActiveMonsters(driver, observedSet)
    if (!visitedLevels.includes(driver.currentAreaId)) visitedLevels.push(driver.currentAreaId)
    return res.ok && driver.currentAreaId === destLvl
  }

  // `warp`: locate the Room2 with the warp to `destLvl`, Teleport straight there, then enterWarp.
  const room2s = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = room2s.find((r) => r.warps.some((w) => w.destLevelId === destLvl))
  if (warpRoom !== undefined) {
    const warpEntry = warpRoom.warps.find((w) => w.destLevelId === destLvl)
    const warpPreset =
      warpEntry !== undefined
        ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
        : warpRoom.presets.find((p) => p.unitType === 5)
    const target: ObservedPoint =
      warpPreset !== undefined
        ? { x: warpPreset.x, y: warpPreset.y }
        : {
            x: warpRoom.subX + (warpRoom.subW >> 1),
            y: warpRoom.subY + (warpRoom.subH >> 1),
          }

    teleportOrWalkToward(driver, curLvl, target, observedSet, {
      arrivalRadius: 6,
      maxFrames: Math.max(0, endFrame - driver.frame - 90),
      stopWhen: () => {
        const loaded = readActiveUnits(driver.adapter).warps.find(
          (w) => w.levelId === curLvl && w.destLevelId === destLvl,
        )
        if (loaded === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, loaded.x, loaded.y) <= 8
      },
    })
  }

  const entered = driver.enterWarp(
    { destLevelId: destLvl },
    { maxFrames: Math.max(0, endFrame - driver.frame) },
  )
  sampleActiveMonsters(driver, observedSet)
  if (!visitedLevels.includes(driver.currentAreaId)) visitedLevels.push(driver.currentAreaId)
  return entered && driver.currentAreaId === destLvl
}

function navigateToGuestLevel(
  driver: BotDriver,
  destLvl: number,
  observedSet: Set<number>,
  visitedLevels: number[],
  maxFrames: number,
): boolean {
  if (driver.currentAreaId === destLvl) return true
  const path = findAct5GuestLevelPath(driver.currentAreaId, destLvl)
  if (path === null) return false
  const endFrame = Math.min(driver.maxFrames - 4, driver.frame + maxFrames)
  for (let i = 0; i < path.length && driver.frame < endFrame; i++) {
    const rem = Math.max(0, endFrame - driver.frame)
    const perHop = Math.max(120, Math.floor(rem / (path.length - i)))
    if (!traverseGuestEdge(driver, path[i]!, observedSet, visitedLevels, perHop)) {
      return false
    }
  }
  return driver.currentAreaId === destLvl
}

function pickCombatTarget(driver: BotDriver, levelId: number): ObservedMonster | undefined {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const hostiles = readActiveUnits(driver.adapter)
    .monsters.filter(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        m.hp > 0 &&
        !STATIONARY_DESTRUCTIBLE_CLASS_SET.has(m.classId),
    )
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)

  for (const mon of hostiles) {
    if (
      chebyshevDist(plr.x, plr.y, mon.x, mon.y) <= 15 &&
      hasClearLine(grid, plr.x, plr.y, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C)
    ) {
      return mon
    }
  }
  return hostiles[0]
}

function engageBriefCombat(
  driver: BotDriver,
  levelId: number,
  observedSet: Set<number>,
  primarySkillId: number,
  secondarySkillId: number,
  maxFrames: number,
): number {
  const endFrame = Math.min(driver.maxFrames - 4, driver.frame + maxFrames)
  const target = pickCombatTarget(driver, levelId)
  if (target === undefined || driver.frame >= endFrame) return 0

  let casts = 0
  const plr0 = driver.observePlayer()
  if (chebyshevDist(plr0.x, plr0.y, target.x, target.y) <= 10) {
    driver.selectSkill('right', SKILL_STATIC_FIELD)
    driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
    stepAndSample(driver, 10, observedSet)
    casts += 1
  }

  let skillId = primarySkillId
  let prevHp = target.hp
  for (let volley = 0; volley < 3 && driver.frame < endFrame && !isPlayerDead(driver); volley++) {
    maintainVitals(driver, observedSet, endFrame)
    const fresh = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === target.unitId)
    if (fresh === undefined || fresh.isDead || fresh.hp <= 0) break
    if (volley >= 1 && fresh.hp >= prevHp && skillId === primarySkillId) {
      skillId = secondarySkillId
    }
    prevHp = fresh.hp
    driver.selectSkill('right', skillId)
    if (skillId === SKILL_FROZEN_ORB) {
      driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
      stepAndSample(driver, 20, observedSet)
    } else {
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
      stepAndSample(driver, 12, observedSet)
    }
    casts += 1
  }
  return casts
}

/**
 * Executes a deterministic Act 5 NM/Hell guest sweep cell (`group: 'K9-A5NMH'`), visiting every
 * `targetLevel`, observing all rolled `expectedMonsters` (including guest minions), and engaging
 * in real F3+ combat with early-exit once all level targets are observed.
 */
export function runAct5GuestSweepGoal(
  driver: BotDriver,
  cell: Act5GuestCatalogCell,
  poolData?: Act5GuestMonsterPoolData,
): Act5GuestSweepRunSummary {
  const pool = poolData ?? extractAct5GuestMonsterPool()
  const observedSet = new Set<number>()
  const visitedLevels: number[] = []
  const notes: string[] = []
  let combatEngagements = 0

  const recordArea = (): void => {
    const a = driver.currentAreaId
    if (a > 0 && !visitedLevels.includes(a)) visitedLevels.push(a)
  }

  const primarySkillId = cell.params?.primarySkillId ?? SKILL_FROZEN_ORB
  const secondarySkillId = cell.params?.secondarySkillId ?? SKILL_FIRE_BALL
  const clearRoomsCap = cell.params?.clearRoomsPerLevel ?? 10
  const startWp = cell.params?.startWaypointAreaId ?? cell.targetLevels[0]!

  // Step 1: Brief settle in L109 Harrogath and cast Frozen Armor (40) for NM/Hell melee safety.
  stepAndSample(driver, 3, observedSet)
  recordArea()

  const plr0 = driver.observePlayer()
  if (plr0.learnedSkills.some((s) => s.skillId === SKILL_FROZEN_ARMOR && s.level > 0)) {
    driver.selectSkill('right', SKILL_FROZEN_ARMOR)
    driver.sendC2S(encodeRightSkillOnLocation(plr0.x, plr0.y))
    stepAndSample(driver, 12, observedSet)
  }

  // Step 2: Walk to Harrogath Waypoint and jump directly to `startWp`.
  if (driver.currentAreaId === 109 && startWp !== 109) {
    driver.walkTo(L109_WAYPOINT_POS.x, L109_WAYPOINT_POS.y, {
      arrivalRadius: 5,
      maxFrames: 160,
      engageBlockingMonsters: false,
    })
    const jumped = driver.useWaypoint(startWp, { maxFrames: 160 })
    sampleActiveMonsters(driver, observedSet)
    recordArea()
    if (!jumped || driver.currentAreaId !== startWp) {
      notes.push(`wp-jump-failed:want=${String(startWp)},got=${String(driver.currentAreaId)}`)
    }
  }

  // Step 3: Visit each target level in order, sweeping rooms via Teleport until all rolled targets
  // for that level have been observed in live `t1` units and at least one real combat exchange runs.
  const expectedSet = new Set<number>(cell.expectedMonsters)
  const totalLevels = cell.targetLevels.length

  for (let lvlIdx = 0; lvlIdx < totalLevels && driver.frame < driver.maxFrames - 10; lvlIdx++) {
    const targetLvl = cell.targetLevels[lvlIdx]!
    const levelsLeft = totalLevels - lvlIdx
    const remBudget = Math.max(0, driver.maxFrames - 8 - driver.frame)
    const levelBudget =
      levelsLeft === 1 ? remBudget : Math.max(250, Math.floor((remBudget * 0.52)))
    const levelEndFrame = Math.min(driver.maxFrames - 6, driver.frame + levelBudget)

    if (driver.currentAreaId !== targetLvl) {
      const navBudget = Math.min(
        Math.max(200, Math.floor(levelBudget * 0.6)),
        Math.max(0, levelEndFrame - driver.frame),
      )
      const reached = navigateToGuestLevel(driver, targetLvl, observedSet, visitedLevels, navBudget)
      if (!reached) {
        notes.push(`nav-failed:L${String(targetLvl)}@F${String(driver.frame)}`)
        continue
      }
    }

    recordArea()
    sampleActiveMonsters(driver, observedSet)

    // Determine exact expected monster IDs rolled on `targetLvl` via read-only `pMonReg` inspection.
    const rolledOnLvl = readLevelMonRegClassIds(driver, targetLvl)
    const wantOnThisLevel: number[] = []
    for (const id of rolledOnLvl) {
      if (expectedSet.has(id) && !wantOnThisLevel.includes(id)) wantOnThisLevel.push(id)
      const mins = pool.guestMinionIdsByParent.get(id)
      if (mins) {
        for (const mid of mins) {
          if (expectedSet.has(mid) && !wantOnThisLevel.includes(mid)) wantOnThisLevel.push(mid)
        }
      }
    }
    const allWantObservedOnLevel = (): boolean =>
      wantOnThisLevel.every((id) => observedSet.has(id))

    const rooms2 = readGeneratedLevelRooms(driver.adapter, targetLvl)
    const visitedRooms = new Set<number>()
    let lvlCombatDone = false
    const maxRoomsToSweep = Math.max(clearRoomsCap, rooms2.length)

    for (
      let roomStep = 0;
      roomStep < maxRoomsToSweep && driver.frame < levelEndFrame && !isPlayerDead(driver);
      roomStep++
    ) {
      sampleActiveMonsters(driver, observedSet)
      if (allWantObservedOnLevel() && lvlCombatDone) break

      // Engage a brief real combat exchange once monsters are nearby.
      if (!lvlCombatDone) {
        const casts = engageBriefCombat(
          driver,
          targetLvl,
          observedSet,
          primarySkillId,
          secondarySkillId,
          Math.min(75, Math.max(0, levelEndFrame - driver.frame)),
        )
        if (casts > 0) {
          combatEngagements += casts
          lvlCombatDone = true
          if (allWantObservedOnLevel()) break
        }
      }

      const plr = driver.observePlayer()
      const curRoom = findRoomAt(rooms2, plr.x, plr.y)
      if (curRoom !== undefined) visitedRooms.add(curRoom.roomExPtr)

      // Pick nearest unvisited Room2 in `targetLvl`.
      let nextRoom: ObservedRoom2 | undefined
      let bestDist = Number.MAX_SAFE_INTEGER
      for (let i = 0; i < rooms2.length; i++) {
        const r = rooms2[i]!
        if (visitedRooms.has(r.roomExPtr)) continue
        const cx = r.subX + (r.subW >> 1)
        const cy = r.subY + (r.subH >> 1)
        const d = distSq(plr.x, plr.y, cx, cy)
        if (d < bestDist) {
          bestDist = d
          nextRoom = r
        }
      }
      if (nextRoom === undefined) break
      visitedRooms.add(nextRoom.roomExPtr)

      const center: ObservedPoint = {
        x: nextRoom.subX + (nextRoom.subW >> 1),
        y: nextRoom.subY + (nextRoom.subH >> 1),
      }
      teleportOrWalkToward(driver, targetLvl, center, observedSet, {
        arrivalRadius: 10,
        maxFrames: Math.min(90, Math.max(0, levelEndFrame - driver.frame)),
        stopWhen: () => allWantObservedOnLevel() && lvlCombatDone,
      })

      if (!lvlCombatDone && driver.frame < levelEndFrame && !isPlayerDead(driver)) {
        const casts = engageBriefCombat(
          driver,
          targetLvl,
          observedSet,
          primarySkillId,
          secondarySkillId,
          Math.min(65, Math.max(0, levelEndFrame - driver.frame)),
        )
        if (casts > 0) {
          combatEngagements += casts
          lvlCombatDone = true
        }
      }
    }

    const stillMissingLvl = wantOnThisLevel.filter((id) => !observedSet.has(id))
    if (stillMissingLvl.length > 0) {
      notes.push(`L${String(targetLvl)}-missing:[${stillMissingLvl.join(',')}]`)
    }
  }

  // Final short settle so trailing projectiles/state deltas settle cleanly.
  stepAndSample(driver, Math.min(12, Math.max(0, driver.maxFrames - driver.frame)), observedSet)

  const observedMonsters = [...observedSet].sort((a, b) => a - b)
  const missingExpectedMonsters = cell.expectedMonsters.filter((id) => !observedSet.has(id))

  return {
    cellId: cell.cellId,
    difficulty: cell.difficulty,
    seed: cell.seed,
    framesUsed: driver.frame,
    visitedLevels,
    finalAreaId: driver.currentAreaId,
    observedMonsters,
    missingExpectedMonsters,
    combatEngagements,
    notes,
  }
}
