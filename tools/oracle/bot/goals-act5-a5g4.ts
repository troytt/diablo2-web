/**
 * Act 5 Normal Group `A5G4` goal scripts (`[K8b-7]` / `#2084`):
 * - `L118` Ancients' Way (`503:frozenhorror3`, `506:bloodlord1`, `531:deathmauler3`,
 *   elite-only `469:succubus1`),
 * - `L119` Icy Cellar (`438:reanimatedhorde3`, `449:snowyeti4`, `471:succubus3`,
 *   elite-only `473:succubus5` and `533:deathmauler5`),
 * - `L120` Arreat Summit and the 2-milestone `A5Q5` Rite of Passage (`Woo!` word 39):
 *   1. `a5q5-wake-ancients`: operate `Obj 546` (Altar of the Heavens) and answer its message
 *      box with `C2S 0x31 (0xFFFFFFFF, 0x4E22)` so the three statues become `540..542`,
 *   2. `a5q5-defeat-ancients`: kill all three without opening a Town Portal (a portal on the
 *      summit resets the encounter), then open `Obj 547` (the Worldstone Keep door).
 *
 * The module lives in its own file and wraps the Act 5 `visit-and-clear-levels` runner only for
 * `cell.group === 'A5G4'`; every other Act 5 group is delegated to the runner registered before.
 *
 * Invariants: read-only kernel observation, C2S-only actions through `BotDriver`, no randomness
 * and no wall clock, and navigation confined to `L109`, `L118`, `L119`, `L120`.
 */

import './goals-act5.ts'
import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import {
  C2S_UNIT_TYPE_OBJECT,
  encodeInteractWithEntity,
  encodeNpcQuestMessage,
  encodeRightSkillOnLocation,
  encodeUseInventoryItem,
} from './c2s-encoders.ts'
import {
  registerCatalogGoalRunner,
  resolveCatalogGoalRunner,
  type CatalogGoalRunSummary,
} from './goal-registry.ts'
import {
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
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

/** `A5G4` class, object and message ids (1.13c `MonStats.txt`, `Objects.txt`, `D2Game.dll`). */
export const A5G4_CONSTANTS = {
  TALIC: 540, // ancientbarb1, SuperUnique 43 (Whirlwind; fire/physical/poison resistant)
  MADAWC: 541, // ancientbarb2, SuperUnique 44 (Shout + thrown axes; cold/lightning resistant)
  KORLIC: 542, // ancientbarb3, SuperUnique 45 (Leap Attack; fire/physical/poison resistant)
  ANCIENTS_ALTAR_OBJ: 546, // OperateFn 65
  ANCIENTS_DOOR_OBJ: 547, // OperateFn 66, opens only once word 39 is complete
  /** Message the altar shows (`ACT5Q5_OperateAncientsAltar_6FC7D0A0`); answering it wakes the statues. */
  SCROLL_ALTAR_WAKE: 0x4e22,
  L109_WAYPOINT: { x: 5114, y: 5069 } as ObservedPoint,
  QUEST_WORD: 39,
} as const

const ANCIENT_CLASS_IDS: readonly number[] = [
  A5G4_CONSTANTS.TALIC,
  A5G4_CONSTANTS.MADAWC,
  A5G4_CONSTANTS.KORLIC,
]

const A5G4_COMBAT_LEVELS: ReadonlySet<number> = new Set([118, 119, 120])

/** Warp edges this group may take: `L118 <-> L119` and `L118 <-> L120` (never `L117` or `L128`). */
const A5G4_WARP_PARENT: ReadonlyMap<number, number> = new Map([
  [119, 118],
  [120, 118],
])

const HEAL_POTION_CODES: ReadonlySet<string> = new Set(['hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl'])
const MANA_POTION_CODES: ReadonlySet<string> = new Set(['mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl'])

const SKILL_FIRE_BOLT = 36
const SKILL_STATIC_FIELD = 42
const SKILL_FIRE_BALL = 47
const SKILL_CHAIN_LIGHTNING = 53
const SKILL_FROZEN_ORB = 64

const FINAL_RESERVE_FRAMES = 6

interface GoalState {
  questCheckpoints: number
}

function budgetLeft(driver: BotDriver, reserve = FINAL_RESERVE_FRAMES): number {
  return Math.max(0, driver.maxFrames - reserve - driver.frame)
}

function stepSafe(driver: BotDriver, frames: number, stopWhen?: () => boolean): number {
  const allowed = Math.min(Math.max(0, frames | 0), budgetLeft(driver))
  if (allowed <= 0) return 0
  return driver.stepFrames(allowed, stopWhen)
}

function checkpoint(driver: BotDriver, state: GoalState): void {
  if (driver.frame + 3 > driver.maxFrames) return
  driver.checkpointQuestLog()
  state.questCheckpoints += 1
}

function recordVisited(visited: number[], areaId: number): void {
  const lvl = areaId | 0
  if (lvl > 0 && !visited.includes(lvl)) visited.push(lvl)
}

function isPlayerDown(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.hp <= 0 || p.animMode === 0 || p.animMode === 17
}

function liveHostiles(driver: BotDriver, levelId: number): ObservedMonster[] {
  return readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
  )
}

function findRoomAt(rooms: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) return r
  }
  return undefined
}

const REJUV_CODES: ReadonlySet<string> = new Set(['rvl', 'rvs'])

/** Drink one rejuvenation potion from the inventory. Returns `false` when none is left. */
function drinkInventoryRejuv(driver: BotDriver): boolean {
  if (driver.frame + 1 > driver.maxFrames) return false
  const items = readPlayerInventoryItems(driver.adapter)
  let pick: { unitId: number; rank: number } | undefined
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isInventory || !REJUV_CODES.has(it.code)) continue
    const rank = (it.code === 'rvl' ? 0 : 1000) + it.gridY * 10 + it.gridX
    if (pick === undefined || rank < pick.rank) pick = { unitId: it.unitId, rank }
  }
  if (pick === undefined) return false
  const p = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(pick.unitId, p.x, p.y))
  driver.stepFrames(1)
  return true
}

function inventoryRejuvCount(driver: BotDriver): number {
  return readPlayerInventoryItems(driver.adapter).filter((it) => it.isInventory && REJUV_CODES.has(it.code)).length
}

/** Rejuvenation potions kept back for the Ancients; anything above may be spent on the way. */
const TRANSIT_REJUV_RESERVE = 18

/** Drink from the belt when hurt and pick up nearby potions while nothing is in melee range. */
function maintainVitals(driver: BotDriver, levelId: number, endFrame: number): void {
  if (driver.frame >= endFrame) return
  const vit = driver.observePlayer()
  if (
    vit.hp > 0 &&
    (vit.hp * 100 < vit.maxHp * 55 || vit.mana < 25) &&
    inventoryRejuvCount(driver) > TRANSIT_REJUV_RESERVE
  ) {
    drinkInventoryRejuv(driver)
  } else {
    driver.drinkPotionIfNeeded({ hpPct: 55, manaPct: 30, maxEndFrame: endFrame })
  }
  if (driver.frame >= endFrame) return
  const plr = driver.observePlayer()
  const items = readPlayerInventoryItems(driver.adapter)
  const beltHp = items.filter((it) => it.isBelt && HEAL_POTION_CODES.has(it.code)).length
  const beltMp = items.filter((it) => it.isBelt && MANA_POTION_CODES.has(it.code)).length
  const wantHp = beltHp < 4
  const wantMp = beltMp < 4
  if (!wantHp && !wantMp) return
  const units = readActiveUnits(driver.adapter)
  const danger = units.monsters.some(
    (m) =>
      m.levelId === levelId &&
      m.isHostile &&
      m.isKillable &&
      !m.isDead &&
      !m.isNpc &&
      chebyshevDist(plr.x, plr.y, m.x, m.y) <= 9,
  )
  if (danger) return
  let best: { code: string; d: number; uid: number } | undefined
  for (let i = 0; i < units.groundItems.length; i++) {
    const g = units.groundItems[i]!
    if (g.levelId !== levelId) continue
    if (!((wantHp && HEAL_POTION_CODES.has(g.code)) || (wantMp && MANA_POTION_CODES.has(g.code)))) continue
    const d = distSq(plr.x, plr.y, g.x, g.y)
    if (d > 14 * 14) continue
    if (best === undefined || d < best.d || (d === best.d && g.unitId < best.uid)) {
      best = { code: g.code, d, uid: g.unitId }
    }
  }
  if (best !== undefined) {
    driver.pickupGroundItem(best.code, { maxFrames: Math.min(40, Math.max(0, endFrame - driver.frame)) })
  }
}

/** A reachable tile 9 or 14 sub-tiles away that maximises the distance to every hostile. */
function findKiteTile(
  driver: BotDriver,
  levelId: number,
  hostiles: readonly ObservedMonster[],
  anchor: ObservedPoint | undefined,
  anchorRadius: number,
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
  ]
  const cands: Array<{ x: number; y: number; score: number }> = []
  for (const rad of [9, 14, 20]) {
    for (let di = 0; di < dirs.length; di++) {
      const [dx, dy] = dirs[di]!
      const norm = Math.hypot(dx, dy)
      const cx = plr.x + Math.round((dx * rad) / norm)
      const cy = plr.y + Math.round((dy * rad) / norm)
      const mask = grid.getMask(cx, cy)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (grid.getLevelIdAt(cx, cy) !== levelId) continue
      if (findRoomAt(rooms, cx, cy) === undefined) continue
      let minDist = 100
      let towardClose = false
      for (let hi = 0; hi < hostiles.length; hi++) {
        const h = hostiles[hi]!
        const d = Math.hypot(cx - h.x, cy - h.y)
        if (d < minDist) minDist = d
        if (Math.hypot(h.x - plr.x, h.y - plr.y) <= 10) {
          if ((cx - plr.x) * (h.x - plr.x) + (cy - plr.y) * (h.y - plr.y) > 0) towardClose = true
        }
      }
      if (minDist < 3) continue
      let score = Math.min(minDist, 24) * 14
      if (towardClose) score -= 160
      if (anchor !== undefined) {
        const dA = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dA > anchorRadius) score -= (dA - anchorRadius) * 10
      }
      cands.push({ x: cx, y: cy, score })
    }
  }
  cands.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x)
  const allowed = new Set<number>([levelId])
  for (let i = 0; i < Math.min(cands.length, 6); i++) {
    const c = cands[i]!
    const path = findPath(grid, { x: plr.x, y: plr.y }, { x: c.x, y: c.y }, {
      arrivalRadius: 2,
      maxNodes: 900,
      allowedLevelIds: allowed,
    })
    if (path.reachedGoal) return { x: c.x, y: c.y }
  }
  return null
}

interface EngageOptions {
  readonly maxFrames: number
  readonly searchRadius?: number | undefined
  readonly targetClassIds?: readonly number[] | undefined
  readonly anchor?: ObservedPoint | undefined
  readonly anchorRadius?: number | undefined
  readonly stopWhen?: (() => boolean) | undefined
  /** Distance at which the caster retreats instead of casting. */
  readonly kiteDistance?: number | undefined
}

/**
 * Sorceress hit-and-kite loop: retreat when anything closes in, otherwise cast the best spell
 * for the current target. Fire-resistant targets (`540`, `542`) get Frozen Orb and Chain
 * Lightning; the cold- and lightning-resistant `541` gets Fire Ball.
 */
function kiteAndEngage(
  driver: BotDriver,
  levelId: number,
  opts: EngageOptions,
): { readonly cleared: boolean } {
  const endFrame = Math.min(driver.maxFrames - FINAL_RESERVE_FRAMES, driver.frame + Math.max(0, opts.maxFrames | 0))
  const searchRadius = opts.searchRadius !== undefined ? opts.searchRadius : 22
  const kiteDistance = opts.kiteDistance !== undefined ? opts.kiteDistance : 6
  const targetSet = opts.targetClassIds !== undefined ? new Set<number>(opts.targetClassIds) : undefined
  const allowed = new Set<number>([levelId])
  const init = driver.observePlayer()
  const has = (id: number): boolean =>
    init.learnedSkills.some((s) => s.skillId === id && s.level > 0 && s.itemGuid === 0xffffffff)
  const hasOrb = has(SKILL_FROZEN_ORB)
  const hasFireBall = has(SKILL_FIRE_BALL)
  const hasChain = has(SKILL_CHAIN_LIGHTNING)
  const hasBolt = has(SKILL_FIRE_BOLT)
  let lastOrbFrame = -100
  let lastCastFrame = -100
  let kitesSinceCast = 0

  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) return { cleared: true }
    if (driver.currentAreaId !== levelId || isPlayerDown(driver)) return { cleared: false }
    maintainVitals(driver, levelId, endFrame)
    if (driver.frame >= endFrame) break

    const frameAtStart = driver.frame
    const p = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const all = liveHostiles(driver, levelId).filter(
      (m) => distSq(p.x, p.y, m.x, m.y) <= searchRadius * searchRadius,
    )
    const hostiles = targetSet !== undefined ? all.filter((m) => targetSet.has(m.classId)) : all
    if (hostiles.length === 0) return { cleared: true }
    hostiles.sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)

    let nearest = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < all.length; i++) {
      const d = chebyshevDist(p.x, p.y, all[i]!.x, all[i]!.y)
      if (d < nearest) nearest = d
    }

    // 1. Retreat when something is in melee reach or mana is exhausted.
    const outOfMana = p.mana < 8
    if ((nearest <= kiteDistance && kitesSinceCast < 3) || outOfMana) {
      const kite = findKiteTile(driver, levelId, all, opts.anchor, opts.anchorRadius ?? 18)
      if (kite !== null && driver.frame + 4 < endFrame) {
        const before = driver.frame
        driver.walkTo(kite.x, kite.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(outOfMana ? 30 : 16, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: allowed,
          stopWhen: () => (opts.stopWhen !== undefined && opts.stopWhen()) || isPlayerDown(driver),
        })
        const after = driver.observePlayer()
        if (driver.frame > before && chebyshevDist(after.x, after.y, p.x, p.y) >= 2) {
          kitesSinceCast++
          continue
        }
      }
      if (outOfMana) {
        if (stepSafe(driver, 10, opts.stopWhen) <= 0) break
        continue
      }
    }

    // 2. Pick the nearest target with a clear missile line; walk closer when there is none.
    const target =
      hostiles.find((m) => hasClearLine(grid, p.x, p.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)) ??
      hostiles[0]!
    const targetDist = chebyshevDist(p.x, p.y, target.x, target.y)
    const targetLos = hasClearLine(grid, p.x, p.y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)
    if ((!targetLos || targetDist > 18) && driver.frame + 4 < endFrame) {
      const before = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: 11,
        maxFrames: Math.min(50, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: allowed,
        stopWhen: () => {
          if (opts.stopWhen !== undefined && opts.stopWhen()) return true
          if (isPlayerDown(driver)) return true
          const pw = driver.observePlayer()
          const live = liveHostiles(driver, levelId)
          if (live.some((m) => chebyshevDist(pw.x, pw.y, m.x, m.y) <= kiteDistance)) return true
          const cur = live.find((m) => m.unitId === target.unitId)
          return (
            cur !== undefined &&
            chebyshevDist(pw.x, pw.y, cur.x, cur.y) <= 15 &&
            hasClearLine(readLoadedCollisionGrid(driver.adapter), pw.x, pw.y, cur.x, cur.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > before) continue
    }

    // 3. Choose the spell.
    const fireResistant = target.classId === A5G4_CONSTANTS.TALIC || target.classId === A5G4_CONSTANTS.KORLIC
    const coldResistant = target.classId === A5G4_CONSTANTS.MADAWC
    const orbReady = hasOrb && driver.frame - lastOrbFrame >= 27 && p.mana >= 30
    let skill: number | undefined
    if (coldResistant) {
      if (hasFireBall && p.mana >= 10) skill = SKILL_FIRE_BALL
      else if (hasBolt && p.mana >= 4) skill = SKILL_FIRE_BOLT
    } else if (fireResistant) {
      if (orbReady) skill = SKILL_FROZEN_ORB
      else if (hasChain && p.mana >= 16) skill = SKILL_CHAIN_LIGHTNING
      else if (hasOrb && p.mana >= 30) skill = undefined
      else if (hasBolt && p.mana >= 4) skill = SKILL_FIRE_BOLT
    } else if (orbReady && (all.length >= 2 || p.mana >= 120)) {
      skill = SKILL_FROZEN_ORB
    } else if (hasFireBall && p.mana >= 10) {
      skill = SKILL_FIRE_BALL
    } else if (hasChain && p.mana >= 16) {
      skill = SKILL_CHAIN_LIGHTNING
    } else if (hasBolt && p.mana >= 4) {
      skill = SKILL_FIRE_BOLT
    }

    if (skill === undefined || driver.frame - lastCastFrame < 12) {
      if (stepSafe(driver, skill === undefined ? 6 : 1, opts.stopWhen) <= 0) break
      continue
    }
    if (p.rightSkillId !== skill && driver.frame + 2 <= driver.maxFrames) driver.selectSkill('right', skill)
    if (driver.frame >= endFrame) break
    lastCastFrame = driver.frame
    kitesSinceCast = 0
    if (skill === SKILL_FROZEN_ORB) lastOrbFrame = driver.frame
    driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
    stepSafe(driver, 2, () => (opts.stopWhen !== undefined && opts.stopWhen()) || isPlayerDown(driver))
    stepSafe(
      driver,
      11,
      () =>
        (opts.stopWhen !== undefined && opts.stopWhen()) ||
        isPlayerDown(driver) ||
        driver.observePlayer().animMode !== 10,
    )
    if (driver.frame === frameAtStart && stepSafe(driver, 1) <= 0) break
  }
  return { cleared: false }
}

interface FrontierOptions {
  readonly stopWhen: () => boolean
  readonly maxFrames: number
  readonly fight: boolean
  readonly engageRadius?: number | undefined
  /** Explore toward the nearest unseen area instead of toward `target`. */
  readonly preferNearest?: boolean | undefined
  /**
   * Stand still and let mana regenerate whenever it drops below `restBelowMana` and nothing
   * hostile is within `REST_SAFE_RADIUS`, until it is back at `restToMana`.
   */
  readonly restBelowMana?: number | undefined
  readonly restToMana?: number | undefined
}

const REST_SAFE_RADIUS = 24

/**
 * Walk toward `target` on one level. Rooms load as the player approaches, so when no path to
 * the target exists yet the walker heads for the reachable tile bordering unloaded space that
 * is closest to the target. Hostiles in sight are fought first when `fight` is set.
 */
function navigateFrontier(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: FrontierOptions,
): boolean {
  const endFrame = Math.min(driver.maxFrames - FINAL_RESERVE_FRAMES, driver.frame + Math.max(0, opts.maxFrames | 0))
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const inLevel = (x: number, y: number): boolean => findRoomAt(rooms, x, y) !== undefined
  const visited = new Set<string>()
  const bucket = 14
  const allowed = new Set<number>([levelId])
  const engageRadius = opts.engageRadius !== undefined ? opts.engageRadius : 13
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
  let prevX = -1
  let prevY = -1
  let stalls = 0

  const hostileInSight = (): boolean => {
    const pw = driver.observePlayer()
    if (pw.mana < 20) return false
    const g = readLoadedCollisionGrid(driver.adapter)
    return liveHostiles(driver, levelId).some((m) => {
      const d = distSq(pw.x, pw.y, m.x, m.y)
      return (
        d <= engageRadius * engageRadius &&
        (d <= 36 || hasClearLine(g, pw.x, pw.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C))
      )
    })
  }

  while (driver.frame < endFrame) {
    const iterStart = driver.frame
    if (opts.stopWhen()) return true
    if (driver.currentAreaId !== levelId) return opts.stopWhen()
    if (isPlayerDown(driver)) return false
    const plr = driver.observePlayer()
    visited.add(bucketKey(plr.x, plr.y, bucket))

    if (levelId !== 109) {
      maintainVitals(driver, levelId, endFrame)
      if (opts.fight && driver.frame < endFrame && hostileInSight()) {
        kiteAndEngage(driver, levelId, {
          searchRadius: engageRadius + 5,
          anchor: { x: plr.x, y: plr.y },
          maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
          stopWhen: opts.stopWhen,
        })
        if (opts.stopWhen()) return true
        if (driver.currentAreaId !== levelId || isPlayerDown(driver)) return false
        continue
      }
      if (opts.restBelowMana !== undefined && plr.mana < opts.restBelowMana && driver.frame < endFrame) {
        const restTo = Math.min(plr.maxMana - 2, opts.restToMana !== undefined ? opts.restToMana : opts.restBelowMana)
        const threatNear = (): boolean => {
          const pr = driver.observePlayer()
          return liveHostiles(driver, levelId).some(
            (m) => distSq(pr.x, pr.y, m.x, m.y) <= REST_SAFE_RADIUS * REST_SAFE_RADIUS,
          )
        }
        if (!threatNear()) {
          driver.stepFrames(
            Math.max(0, Math.min(4000, endFrame - driver.frame)),
            () => opts.stopWhen() || isPlayerDown(driver) || threatNear() || driver.observePlayer().mana >= restTo,
          )
          continue
        }
      }
    }

    const cur = typeof target === 'function' ? target() : target
    const grid = readLoadedCollisionGrid(driver.adapter)
    let goal: ObservedPoint | null = null
    if (opts.preferNearest !== true && inLevel(cur.x, cur.y)) {
      const direct = findPath(grid, { x: plr.x, y: plr.y }, { x: cur.x, y: cur.y }, {
        arrivalRadius: 4,
        maxNodes: 20000,
        allowedLevelIds: allowed,
      })
      if (direct.reachedGoal) goal = cur
    }

    if (goal === null) {
      const qx: number[] = [plr.x]
      const qy: number[] = [plr.y]
      const seen = new Set<number>([(plr.x & 0xffff) | ((plr.y & 0xffff) << 16)])
      let head = 0
      let bestFrontier: ObservedPoint | null = null
      let bestFrontierScore = Number.MAX_SAFE_INTEGER
      let bestUnvisited: ObservedPoint | null = null
      let bestUnvisitedScore = Number.MAX_SAFE_INTEGER
      while (head < qx.length && head < 40000) {
        const cx = qx[head]!
        const cy = qy[head]!
        head++
        let touchesUnloaded = false
        for (let d = 0; d < 4; d++) {
          const nx = cx + dirs[d]![0]
          const ny = cy + dirs[d]![1]
          const mask = grid.getMask(nx, ny)
          if (mask === null) {
            if (inLevel(nx, ny) && !visited.has(bucketKey(nx, ny, bucket))) touchesUnloaded = true
            continue
          }
          if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
          if (grid.getLevelIdAt(nx, ny) !== levelId) continue
          if (!inLevel(nx, ny)) continue
          const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
          if (seen.has(k)) continue
          seen.add(k)
          qx.push(nx)
          qy.push(ny)
        }
        if (cx === plr.x && cy === plr.y) continue
        if (visited.has(bucketKey(cx, cy, bucket))) continue
        const score =
          opts.preferNearest === true ? distSq(cx, cy, plr.x, plr.y) : distSq(cx, cy, cur.x, cur.y)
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
      goal = bestFrontier ?? bestUnvisited
    }

    if (goal === null) break

    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 4,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      allowedLevelIds: allowed,
      stopWhen: () => {
        if (opts.stopWhen()) return true
        if (isPlayerDown(driver)) return true
        return levelId !== 109 && opts.fight && hostileInSight()
      },
    })

    const now = driver.observePlayer()
    visited.add(bucketKey(now.x, now.y, bucket))
    if (chebyshevDist(now.x, now.y, goal.x, goal.y) <= 5) visited.add(bucketKey(goal.x, goal.y, bucket))
    if (now.x === prevX && now.y === prevY) {
      stalls++
      visited.add(bucketKey(goal.x, goal.y, bucket))
      if (stalls >= 8) break
    } else {
      stalls = 0
      prevX = now.x
      prevY = now.y
    }
    if (driver.frame === iterStart && driver.stepFrames(1) <= 0) break
  }
  return opts.stopWhen()
}

function findLoadedWarp(driver: BotDriver, fromLvl: number, destLvl: number): ObservedWarpTile | undefined {
  return readActiveUnits(driver.adapter).warps.find((w) => w.levelId === fromLvl && w.destLevelId === destLvl)
}

interface NavOptions {
  readonly maxFrames: number
  readonly fight: boolean
  readonly restBelowMana?: number | undefined
  readonly restToMana?: number | undefined
}

/** Walk to the stairs from the current level to `destLvl` and take them. */
function traverseWarp(
  driver: BotDriver,
  destLvl: number,
  visited: number[],
  opts: NavOptions,
): boolean {
  const curLvl = driver.currentAreaId
  if (curLvl === destLvl) return true
  const endFrame = Math.min(driver.maxFrames - FINAL_RESERVE_FRAMES, driver.frame + opts.maxFrames)
  const rooms = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLvl))
  if (warpRoom === undefined) return false
  const fallback: ObservedPoint = {
    x: warpRoom.subX + (warpRoom.subW >> 1),
    y: warpRoom.subY + (warpRoom.subH >> 1),
  }
  navigateFrontier(
    driver,
    curLvl,
    () => {
      const w = findLoadedWarp(driver, curLvl, destLvl)
      return w !== undefined ? { x: w.x, y: w.y } : fallback
    },
    {
      stopWhen: () => {
        if (driver.currentAreaId === destLvl) return true
        const w = findLoadedWarp(driver, curLvl, destLvl)
        if (w === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, w.x, w.y) <= 8
      },
      maxFrames: Math.max(0, endFrame - driver.frame - 80),
      fight: opts.fight,
      restBelowMana: opts.restBelowMana,
      restToMana: opts.restToMana,
    },
  )
  if (driver.currentAreaId !== destLvl && !isPlayerDown(driver) && driver.frame < endFrame) {
    driver.enterWarp({ destLevelId: destLvl }, { maxFrames: Math.max(0, endFrame - driver.frame) })
  }
  recordVisited(visited, driver.currentAreaId)
  return driver.currentAreaId === destLvl
}

/** Reach `destLvl` from wherever the player is inside the group (town waypoint, then stairs). */
function navigateToLevel(
  driver: BotDriver,
  destLvl: number,
  visited: number[],
  opts: NavOptions,
): boolean {
  const endFrame = Math.min(driver.maxFrames - FINAL_RESERVE_FRAMES, driver.frame + opts.maxFrames)
  recordVisited(visited, driver.currentAreaId)
  let guard = 0
  while (driver.currentAreaId !== destLvl && driver.frame < endFrame && guard++ < 6) {
    const cur = driver.currentAreaId
    if (isPlayerDown(driver)) return false
    if (cur === 109) {
      const wp = A5G4_CONSTANTS.L109_WAYPOINT
      navigateFrontier(driver, 109, wp, {
        stopWhen: () => {
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, wp.x, wp.y) <= 5
        },
        maxFrames: Math.min(260, Math.max(0, endFrame - driver.frame)),
        fight: false,
      })
      if (!driver.useWaypoint(118, { maxFrames: Math.min(420, Math.max(0, endFrame - driver.frame)) })) {
        return false
      }
      recordVisited(visited, driver.currentAreaId)
      continue
    }
    // Inside the caves: go up to L118 first unless the destination hangs off the current level.
    const next = A5G4_WARP_PARENT.get(destLvl) === cur ? destLvl : A5G4_WARP_PARENT.get(cur)
    if (next === undefined) return false
    if (!traverseWarp(driver, next, visited, { ...opts, maxFrames: Math.max(0, endFrame - driver.frame) })) {
      return false
    }
  }
  return driver.currentAreaId === destLvl
}

/**
 * Explore one cave level room by room, fighting what shows up, until every class in
 * `wantedClassIds` has been seen (when given) or the budget runs out.
 */
function sweepLevel(
  driver: BotDriver,
  levelId: number,
  endFrame: number,
  wantedClassIds: readonly number[],
): readonly number[] {
  const seen = new Set<number>()
  const note = (): void => {
    const ms = readActiveUnits(driver.adapter).monsters
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]!
      if (m.levelId === levelId && !m.isNpc) seen.add(m.classId)
    }
  }
  const done = (): boolean => {
    note()
    return wantedClassIds.length > 0 && wantedClassIds.every((c) => seen.has(c)) && liveHostiles(driver, levelId).length === 0
  }
  const far: ObservedPoint = { x: 0, y: 0 }
  while (driver.frame < endFrame && driver.currentAreaId === levelId && !isPlayerDown(driver)) {
    const before = driver.frame
    const reached = navigateFrontier(driver, levelId, far, {
      stopWhen: done,
      maxFrames: Math.max(0, endFrame - driver.frame),
      fight: true,
      engageRadius: 15,
      preferNearest: true,
      restBelowMana: 110,
      restToMana: 260,
    })
    if (reached) break
    if (driver.frame === before) break
  }
  note()
  const out: number[] = []
  for (const c of seen) out.push(c)
  return out
}

function runA5G4VisitAndClear(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: GoalState,
  notes: string[],
): void {
  const targets = cell.targetLevels.filter((l) => A5G4_COMBAT_LEVELS.has(l))
  const wanted = cell.expectedMonsters
  for (let i = 0; i < targets.length && budgetLeft(driver) > 20; i++) {
    const lvl = targets[i]!
    const slice = Math.floor(budgetLeft(driver) / (targets.length - i))
    const levelEnd = driver.frame + slice
    if (!navigateToLevel(driver, lvl, visited, { maxFrames: slice, fight: true, restBelowMana: 110, restToMana: 260 })) {
      notes.push(`nav-failed:L${String(lvl)}:at=L${String(driver.currentAreaId)}`)
      if (isPlayerDown(driver)) break
      continue
    }
    recordVisited(visited, lvl)
    const seen = sweepLevel(driver, lvl, Math.min(levelEnd, driver.maxFrames - FINAL_RESERVE_FRAMES), wanted)
    notes.push(`L${String(lvl)}:seen=${[...seen].sort((a, b) => a - b).join('/')}`)
    checkpoint(driver, state)
  }
  if (isPlayerDown(driver)) notes.push('player-down')
}

function findObject(driver: BotDriver, levelId: number, classId: number): ObservedObject | undefined {
  return readActiveUnits(driver.adapter).objects.find((o) => o.levelId === levelId && o.classId === classId)
}

function livingAncients(driver: BotDriver): ObservedMonster[] {
  return readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === 120 && ANCIENT_CLASS_IDS.includes(m.classId) && !m.isDead,
  )
}

/** Centre of the bounding box of a level's generated rooms. */
function levelCentre(driver: BotDriver, levelId: number): ObservedPoint {
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  let x0 = Number.MAX_SAFE_INTEGER
  let y0 = Number.MAX_SAFE_INTEGER
  let x1 = 0
  let y1 = 0
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (r.subX < x0) x0 = r.subX
    if (r.subY < y0) y0 = r.subY
    if (r.subX + r.subW > x1) x1 = r.subX + r.subW
    if (r.subY + r.subH > y1) y1 = r.subY + r.subH
  }
  return { x: (x0 + x1) >> 1, y: (y0 + y1) >> 1 }
}

/** Centre of the room that holds the stairs from `levelId` to `destLvl`. */
function warpRoomCentre(driver: BotDriver, levelId: number, destLvl: number): ObservedPoint | null {
  const room = readGeneratedLevelRooms(driver.adapter, levelId).find((r) =>
    r.warps.some((w) => w.destLevelId === destLvl),
  )
  return room !== undefined ? { x: room.subX + (room.subW >> 1), y: room.subY + (room.subH >> 1) } : null
}

function learnedLevel(driver: BotDriver, skillId: number): number {
  const sk = driver.observePlayer().learnedSkills.find((s) => s.skillId === skillId && s.itemGuid === 0xffffffff)
  return sk !== undefined ? sk.level : 0
}

/**
 * Static Field reach in sub-tiles. `Skills.txt` gives the radius as `(10 + 2 * (lvl - 1)) / 3`
 * yards and one yard is 1.5 sub-tiles; one sub-tile is kept as margin.
 */
function staticFieldReach(level: number): number {
  if (level <= 0) return 0
  return Math.max(3, Math.floor(((10 + 2 * (level - 1)) / 3) * 1.5) - 1)
}

/** Hit points below which an Ancient is finished with direct damage instead of Static Field. */
const STATIC_FIELD_FLOOR_HP = 420

/**
 * The Ancients are faster than the caster and cannot be chilled, so the fight is stood out:
 * Static Field (a quarter of current life per cast, all three at once) while any of them in
 * reach is still healthy, then direct spells chosen by resistance. Rejuvenation potions from the
 * inventory keep life and mana up; the loop ends when all three are dead, the player is down or
 * the frame budget is spent.
 */
function fightAncients(driver: BotDriver, endFrame: number): void {
  const staticLevel = learnedLevel(driver, SKILL_STATIC_FIELD)
  const staticReach = staticFieldReach(staticLevel)
  const hasOrb = learnedLevel(driver, SKILL_FROZEN_ORB) > 0
  const hasFireBall = learnedLevel(driver, SKILL_FIRE_BALL) > 0
  const hasChain = learnedLevel(driver, SKILL_CHAIN_LIGHTNING) > 0
  const hasBolt = learnedLevel(driver, SKILL_FIRE_BOLT) > 0
  const allowed = new Set<number>([120])
  let lastOrbFrame = -100

  const vitals = (): void => {
    const p = driver.observePlayer()
    if (p.hp <= 0) return
    if (p.hp * 100 < p.maxHp * 62 || p.mana < 40) {
      if (!drinkInventoryRejuv(driver)) driver.drinkPotionIfNeeded({ hpPct: 62, manaPct: 15 })
    }
  }
  const interrupted = (): boolean => {
    const p = driver.observePlayer()
    return p.hp <= 0 || p.hp * 100 < p.maxHp * 62 || livingAncients(driver).length === 0
  }

  while (driver.frame < endFrame && driver.currentAreaId === 120 && !isPlayerDown(driver)) {
    const frameAtStart = driver.frame
    const alive = livingAncients(driver)
    if (alive.length === 0) break
    vitals()
    if (driver.frame >= endFrame || isPlayerDown(driver)) break

    const p = driver.observePlayer()
    alive.sort((x, y) => distSq(p.x, p.y, x.x, x.y) - distSq(p.x, p.y, y.x, y.y) || x.unitId - y.unitId)
    const healthy = alive.filter((m) => m.hp > STATIC_FIELD_FLOOR_HP)
    const healthyInReach = healthy.filter((m) => chebyshevDist(p.x, p.y, m.x, m.y) <= staticReach)

    let skill: number | undefined
    let aim: ObservedPoint = { x: alive[0]!.x, y: alive[0]!.y }
    if (staticReach > 0 && healthyInReach.length > 0 && p.mana >= 9) {
      skill = SKILL_STATIC_FIELD
      aim = { x: healthyInReach[0]!.x, y: healthyInReach[0]!.y }
    } else if (staticReach > 0 && healthy.length > 0 && alive.every((m) => m.hp > STATIC_FIELD_FLOOR_HP)) {
      // Everyone still healthy but out of reach: close in on the nearest one.
      const t = healthy[0]!
      const before = driver.frame
      driver.walkTo(t.x, t.y, {
        arrivalRadius: Math.max(2, staticReach - 2),
        maxFrames: Math.min(20, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: allowed,
        stopWhen: () => {
          if (interrupted()) return true
          const pw = driver.observePlayer()
          return livingAncients(driver).some(
            (m) => m.hp > STATIC_FIELD_FLOOR_HP && chebyshevDist(pw.x, pw.y, m.x, m.y) <= staticReach,
          )
        },
      })
      if (driver.frame > before) continue
    } else {
      // Direct damage on the weakest target first so the count of attackers drops quickly.
      const weak = alive.slice().sort((x, y) => x.hp - y.hp || x.unitId - y.unitId)
      const t = weak.find((m) => m.hp <= STATIC_FIELD_FLOOR_HP) ?? weak[0]!
      aim = { x: t.x, y: t.y }
      const coldResistant = t.classId === A5G4_CONSTANTS.MADAWC
      if (coldResistant) {
        if (hasFireBall && p.mana >= 10) skill = SKILL_FIRE_BALL
        else if (hasBolt) skill = SKILL_FIRE_BOLT
      } else if (hasOrb && driver.frame - lastOrbFrame >= 27 && p.mana >= 30) {
        skill = SKILL_FROZEN_ORB
      } else if (hasChain && p.mana >= 16) {
        skill = SKILL_CHAIN_LIGHTNING
      } else if (hasBolt) {
        skill = SKILL_FIRE_BOLT
      }
    }

    if (skill === undefined) {
      if (stepSafe(driver, 2) <= 0) break
      continue
    }
    if (p.rightSkillId !== skill && driver.frame + 2 <= driver.maxFrames) driver.selectSkill('right', skill)
    if (driver.frame >= endFrame) break
    if (skill === SKILL_FROZEN_ORB) lastOrbFrame = driver.frame
    driver.sendC2S(encodeRightSkillOnLocation(aim.x, aim.y))
    stepSafe(driver, 2, interrupted)
    stepSafe(driver, 12, () => interrupted() || driver.observePlayer().animMode !== 10)
    if (driver.frame === frameAtStart && stepSafe(driver, 1) <= 0) break
  }
}

/**
 * `A5Q5` Rite of Passage. `params.stage` may stop the run early:
 * `'wake'` ends once the three Ancients are awake, anything else plays the fight and the door.
 */
function runQuestA5Q5RiteOfPassage(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  state: GoalState,
  notes: string[],
): void {
  const params = (cell.params ?? {}) as ActGoalParams
  const questWord = (): number => readPlayerQuestWord(driver.adapter, A5G4_CONSTANTS.QUEST_WORD)

  // 1. Harrogath -> L118 waypoint -> stairs to the summit. No fighting on the way that is not
  //    forced: mana and the four belt potions are needed for the Ancients.
  if (
    !navigateToLevel(driver, 120, visited, {
      maxFrames: Math.max(0, budgetLeft(driver) - 3000),
      fight: true,
      restBelowMana: 150,
      restToMana: 280,
    })
  ) {
    notes.push(`nav-failed:L120:at=L${String(driver.currentAreaId)}`)
    return
  }
  recordVisited(visited, 120)
  checkpoint(driver, state)

  // 2. Walk to the altar and operate it. Presets of a room are only listed once the room is
  //    loaded, so head for the middle of the summit until the altar object shows up.
  const summitCentre = levelCentre(driver, 120)
  navigateFrontier(
    driver,
    120,
    () => {
      const o = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_ALTAR_OBJ)
      return o !== undefined ? { x: o.x, y: o.y } : summitCentre
    },
    {
      stopWhen: () => {
        const o = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_ALTAR_OBJ)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 6
      },
      maxFrames: Math.min(900, budgetLeft(driver)),
      fight: false,
    },
  )
  const altar = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_ALTAR_OBJ)
  if (altar === undefined) {
    notes.push('altar-not-loaded')
    return
  }
  // Wait until mana has regenerated: the fight is decided by how many casts are available.
  stepSafe(driver, Math.min(900, Math.max(0, budgetLeft(driver) - 2400)), () => {
    const p = driver.observePlayer()
    return p.mana >= p.maxMana - 2 && p.hp >= p.maxHp - 2
  })
  driver.operateObject({ unitId: altar.unitId }, { maxFrames: Math.min(200, budgetLeft(driver)) })
  stepSafe(driver, 3)
  // The altar answers with the 0x4E22 message box; closing it is what wakes the statues.
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, A5G4_CONSTANTS.SCROLL_ALTAR_WAKE))
  stepSafe(driver, 120, () => livingAncients(driver).length >= 3)
  const awake = livingAncients(driver).length
  notes.push(`ancients-awake:${String(awake)}`)
  checkpoint(driver, state)
  if (awake < 3 || params.stage === 'wake') return

  // 3. Fight. Never cast Town Portal here: a portal on the summit resets the encounter.
  fightAncients(driver, driver.maxFrames - 260)
  const left = livingAncients(driver).length
  notes.push(`ancients-left:${String(left)}:w39=0x${questWord().toString(16)}`)
  if (isPlayerDown(driver)) {
    notes.push('player-down')
    return
  }
  stepSafe(driver, 30)
  checkpoint(driver, state)
  if (left > 0) return

  // 4. Open the Worldstone Keep door (only operable once word 39 is complete).
  const keepWarp = warpRoomCentre(driver, 120, 128) ?? summitCentre
  navigateFrontier(
    driver,
    120,
    () => {
      const o = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_DOOR_OBJ)
      return o !== undefined ? { x: o.x, y: o.y } : keepWarp
    },
    {
      stopWhen: () => {
        const o = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_DOOR_OBJ)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 6
      },
      maxFrames: Math.min(600, budgetLeft(driver)),
      fight: false,
    },
  )
  const door = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_DOOR_OBJ)
  if (door !== undefined && budgetLeft(driver) > 12) {
    const modeBefore = door.animMode
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
    stepSafe(driver, 40, () => {
      const d = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_DOOR_OBJ)
      return d !== undefined && d.animMode !== modeBefore
    })
    const after = findObject(driver, 120, A5G4_CONSTANTS.ANCIENTS_DOOR_OBJ)
    notes.push(`door-mode:${String(modeBefore)}->${String(after !== undefined ? after.animMode : -1)}`)
    stepSafe(driver, 20)
  } else {
    notes.push('door-not-loaded')
  }
  checkpoint(driver, state)
}

/** Run one `A5G4` catalog cell. */
export function runAct5A5G4CatalogGoal(driver: BotDriver, cell: ActCatalogCell): CatalogGoalRunSummary {
  const startFrame = driver.frame
  const visited: number[] = []
  const notes: string[] = []
  const state: GoalState = { questCheckpoints: 0 }

  stepSafe(driver, 1)
  recordVisited(visited, driver.currentAreaId)
  checkpoint(driver, state)
  const init = driver.observePlayer()
  const primary = cell.params?.primarySkillId
  if (
    primary !== undefined &&
    init.learnedSkills.some((s) => s.skillId === primary && s.level > 0 && s.itemGuid === 0xffffffff)
  ) {
    driver.selectSkill('right', primary)
  }

  switch (cell.goal) {
    case 'visit-and-clear-levels':
      runA5G4VisitAndClear(driver, cell, visited, state, notes)
      break
    case 'quest-a5q5-rite-of-passage':
      runQuestA5Q5RiteOfPassage(driver, cell, visited, state, notes)
      break
    default:
      throw new Error(`A5G4 goal runner does not support goal "${cell.goal}" (cell "${cell.cellId}")`)
  }

  recordVisited(visited, driver.currentAreaId)
  checkpoint(driver, state)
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

// `visit-and-clear-levels` is shared by every Act 5 group: take the runner registered so far
// and put the A5G4 one in front of it for A5G4 cells only.
const previousVisitRunner = resolveCatalogGoalRunner({
  group: 'A5G1',
  goal: 'visit-and-clear-levels',
} as ActCatalogCell)

registerCatalogGoalRunner(5, 'visit-and-clear-levels', (driver, cell) => {
  if (cell.group === 'A5G4') return runAct5A5G4CatalogGoal(driver, cell)
  if (previousVisitRunner === undefined) {
    throw new Error(`No Act 5 visit-and-clear-levels runner for group "${cell.group}"`)
  }
  return previousVisitRunner(driver, cell)
})
registerCatalogGoalRunner(5, 'quest-a5q5-rite-of-passage', runAct5A5G4CatalogGoal)
