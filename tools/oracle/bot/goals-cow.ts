/**
 * Secret Cow Level (`L39` Moo Moo Farm) Normal Goal Scripts (`[K8b-9]` / `#2086`).
 *
 * Covers:
 * - `L1` Rogue Encampment Horadric Cube transmute (`leg ` + `tbk ` -> `Obj 60` Red Portal to `L39`
 *   via `ACT1Q4_TrySpawnSecretCowLevelPortal_6FC874A0_113c`, setting global `Woo!` Word 4 bit 11 =
 *   `0x0800`, recorded via `S2C 0x29` on town NPC interact).
 * - `L39` Moo Moo Farm exploration, `391:hellbovine` pack combat, and Cow Fort (`LvlPrest 50`)
 *   encounter against **The Cow King** (`SU#39`, class `391`, Magic Resistant + Lightning Enchanted;
 *   death callback `0x6FC85A70` sets player `Woo!` Word 4 bit 10 = `0x0400` and drops 8 Stamina
 *   Potions `vps `, recorded via `C2S 0x40` -> `S2C 0x28`).
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Reads live state exclusively via `kernel-observer.ts`
 *    (zero memory writes, zero RNG mutation, zero lazy room allocation).
 * 2. **C2S-Only Actions**: Drives `LocalKernelD2gsAdapter113c` exclusively via `BotDriver` and
 *    `primitives.ts` legal 1.13c C2S packets.
 * 3. **Determinism**: Zero `Math.random()`, zero `Date.now()`, zero `performance.now()`,
 *    deterministic tie-breaking throughout.
 * 4. **Strict Budget & Area Safety**: Respects `driver.maxFrames` (`cell.maxFrames`), never enters
 *    Act 1 wilderness (`L2+`), and stays strictly within `L1` Rogue Encampment and `L39` Moo Moo Farm.
 */

import type { ActCatalogCell, ActGoalParams } from '../act-catalog-schema.ts'
import type { BotDriver } from './bot-driver.ts'
import { encodeRightSkillOnLocation, type SkillHand } from './c2s-encoders.ts'
import {
  registerCatalogGoalRunner,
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
  type ObservedPoint,
  type ObservedRoom2,
} from './kernel-observer.ts'
import { bucketKey, chebyshevDist, distSq, findPath, hasClearLine } from './pathfinder.ts'
import { transmuteInCube, useRedOrSpecialPortal } from './primitives.ts'

/** Canonical Secret Cow Level constants verified from 1.13c MPQ & `D2Game.dll`. */
export const COW_CONSTANTS = {
  TOWN_LEVEL_ID: 1, // L1 Rogue Encampment
  COW_LEVEL_ID: 39, // L39 Moo Moo Farm (0x27)
  RED_PORTAL_OBJ: 60, // Obj 60 Red Portal (0x3C, OperateFn=15)
  HELL_BOVINE_CLASS: 391, // MonStats hcIdx 391 (`hellbovine`, also Cow King SU#39)
  COW_FORT_PREST_ID: 50, // LvlPrest 50 (`0x32`, Cow King's wooden stockade fort)
  WARRIV_NPC: 155, // Closest L1 town NPC (emits S2C 0x29 GameQuestLog on C2S 0x13 NPC interact)
  AKARA_NPC: 148, // L1 healer NPC
  QUEST_WORD_INDEX: 4, // Woo! Word 4 (A1Q3/Cow shared word)
  BIT_PORTAL_OPENED: 0x0800, // Global word 4 bit 11 (set by 0x6FC874A0)
  BIT_COW_KING_KILLED: 0x0400, // Player word 4 bit 10 (set by 0x6FC85A70)
  COW_KING_MIN_MAX_HP: 850, // Normal Cow King SU#39 spawns at ~1120 maxHP (regular cows <= 350, minions <= 650)
} as const

const FINAL_CHECKPOINT_RESERVE_FRAMES = 8

const HEAL_POTION_CODES: ReadonlySet<string> = new Set([
  'hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl',
])

const MANA_POTION_CODES: ReadonlySet<string> = new Set([
  'mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl',
])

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

function findRoomAt(rooms2: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) {
      return r
    }
  }
  return undefined
}

function computeCowFortBounds(rooms2: readonly ObservedRoom2[]): {
  readonly rooms: readonly ObservedRoom2[]
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
  readonly center: ObservedPoint
} | null {
  const fortRooms = rooms2.filter((r) => r.levelPresetId === COW_CONSTANTS.COW_FORT_PREST_ID)
  if (fortRooms.length === 0) return null
  let minX = Number.MAX_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER
  for (let i = 0; i < fortRooms.length; i++) {
    const r = fortRooms[i]!
    if (r.subX < minX) minX = r.subX
    if (r.subY < minY) minY = r.subY
    if (r.subX + r.subW > maxX) maxX = r.subX + r.subW
    if (r.subY + r.subH > maxY) maxY = r.subY + r.subH
  }
  return {
    rooms: fortRooms,
    minX,
    minY,
    maxX,
    maxY,
    center: {
      x: Math.round((minX + maxX) / 2),
      y: Math.round((minY + maxY) / 2),
    },
  }
}

function isCowKingKilled(driver: BotDriver): boolean {
  return (readPlayerQuestWord(driver.adapter, COW_CONSTANTS.QUEST_WORD_INDEX) & COW_CONSTANTS.BIT_COW_KING_KILLED) !== 0
}

function isPointInExpandedRect(
  x: number,
  y: number,
  rect: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number },
  pad: number,
): boolean {
  return x >= rect.minX - pad && x <= rect.maxX + pad && y >= rect.minY - pad && y <= rect.maxY + pad
}

function findCowKingCandidate(
  driver: BotDriver,
  fortBounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null,
): ObservedMonster | undefined {
  const hostiles = readActiveUnits(driver.adapter).monsters.filter(
    (m) =>
      m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
      m.classId === COW_CONSTANTS.HELL_BOVINE_CLASS &&
      m.isHostile &&
      m.isKillable &&
      !m.isDead &&
      !m.isNpc,
  )
  if (hostiles.length === 0) return undefined

  // Prefer the unique Cow King (`maxHp >= 850`) inside or near `LvlPrest 50` (Cow Fort).
  const highHpInFort = hostiles
    .filter(
      (m) =>
        m.maxHp >= COW_CONSTANTS.COW_KING_MIN_MAX_HP &&
        (fortBounds === null || isPointInExpandedRect(m.x, m.y, fortBounds, 40)),
    )
    .sort((a, b) => b.maxHp - a.maxHp || a.unitId - b.unitId)
  if (highHpInFort.length > 0) return highHpInFort[0]

  // Fallback: any `maxHp >= 850` Hell Bovine loaded on L39.
  const highHpAny = hostiles
    .filter((m) => m.maxHp >= COW_CONSTANTS.COW_KING_MIN_MAX_HP)
    .sort((a, b) => b.maxHp - a.maxHp || a.unitId - b.unitId)
  return highHpAny[0]
}

function maintainCowVitals(driver: BotDriver, endFrame: number): void {
  if (driver.currentAreaId !== COW_CONSTANTS.COW_LEVEL_ID || driver.frame >= endFrame) return
  driver.drinkPotionIfNeeded({ hpPct: 80, manaPct: 35, maxEndFrame: endFrame })
  if (driver.frame >= endFrame) return

  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * 78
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
  const wantMpPot = beltMp < 3 || needMana || plr.mana < 160
  if (wantHpPot || wantMpPot) {
    const pNow = driver.observePlayer()
    const units = readActiveUnits(driver.adapter)
    const immediateDanger = units.monsters.some(
      (m) =>
        m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= 8,
    )
    if (!immediateDanger) {
      const nearPot = units.groundItems
        .filter(
          (g) =>
            g.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
            ((wantHpPot && HEAL_POTION_CODES.has(g.code)) ||
              (wantMpPot && MANA_POTION_CODES.has(g.code))) &&
            distSq(pNow.x, pNow.y, g.x, g.y) <= 14 * 14,
        )
        .sort((a, b) => distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId)[0]
      if (nearPot !== undefined) {
        driver.pickupGroundItem(nearPot.code, {
          maxFrames: Math.min(40, Math.max(0, endFrame - driver.frame)),
        })
      }
    }
  }
}

function findSafeCowKiteTile(
  driver: BotDriver,
  hostiles: readonly ObservedMonster[],
  anchor?: ObservedPoint,
): ObservedPoint | null {
  const plr = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, COW_CONSTANTS.COW_LEVEL_ID)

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
      if (grid.getLevelIdAt(cx, cy) !== COW_CONSTANTS.COW_LEVEL_ID) continue
      if (findRoomAt(rooms2, cx, cy) === undefined) continue

      let minHostileDist = 100
      let walksIntoCloseHostile = false
      for (let hi = 0; hi < hostiles.length; hi++) {
        const h = hostiles[hi]!
        const d = Math.hypot(cx - h.x, cy - h.y)
        if (d < minHostileDist) minHostileDist = d
        const dhPlr = Math.hypot(h.x - plr.x, h.y - plr.y)
        if (dhPlr <= 11) {
          const dot = (cx - plr.x) * (h.x - plr.x) + (cy - plr.y) * (h.y - plr.y)
          if (dot > 0) walksIntoCloseHostile = true
        }
      }
      if (minHostileDist < 2) continue

      let score = Math.min(minHostileDist, 22) * 14
      if (minHostileDist < 8) score -= (8 - minHostileDist) * 28
      if (walksIntoCloseHostile) score -= 130
      if (anchor !== undefined) {
        const dAnchor = Math.hypot(cx - anchor.x, cy - anchor.y)
        if (dAnchor > 26) score -= (dAnchor - 26) * 3
        else if (dAnchor < 9) score -= (9 - dAnchor) * 4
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
      allowedLevelIds: new Set<number>([COW_CONSTANTS.COW_LEVEL_ID]),
    })
    if (path.reachedGoal) {
      return { x: c.x, y: c.y }
    }
  }
  return null
}

/**
 * Deterministic Sorceress hit-and-kite combat helper for `L39` Moo Moo Farm:
 * - Leads with Frozen Orb (`64`) to chill and shred dense Hell Bovine herds.
 * - Weaves Fire Ball (`47`), Chain Lightning (`53`), or Blizzard (`59`) during Frozen Orb's cast
 *   delay, ensuring every expected skill in the cell is genuinely exercised while preferring
 *   Frozen Orb + Fire Ball against Lightning-Enchanted Cow King (`SU#39`).
 * - Kites whenever any cow closes inside melee danger (`<= 7`, or `<= 9` when fighting Cow King)
 *   to stay clear of polearm cleaves and LE Charged Bolt bursts.
 */
function kiteAndEngageCows(
  driver: BotDriver,
  opts: {
    readonly maxFrames: number
    readonly searchRadius?: number | undefined
    readonly primarySkillId?: number | undefined
    readonly expectedSkills: readonly number[]
    readonly castSkillsSet: Set<number>
    readonly priorityUnitId?: number | undefined
    readonly anchor?: ObservedPoint | undefined
    readonly stopWhen?: (() => boolean) | undefined
    readonly reserveFrames?: number | undefined
  },
): { readonly cleared: boolean; readonly framesUsed: number } {
  const startFrame = driver.frame
  const reserve = opts.reserveFrames !== undefined ? opts.reserveFrames : FINAL_CHECKPOINT_RESERVE_FRAMES
  const endFrame = Math.min(driver.maxFrames - reserve, startFrame + Math.max(0, opts.maxFrames | 0))
  const searchRadius = opts.searchRadius !== undefined ? opts.searchRadius : 22
  const searchRadiusSq = searchRadius * searchRadius

  const plrInit = driver.observePlayer()
  const hasSkill = (id: number): boolean =>
    plrInit.learnedSkills.some((s) => s.skillId === id && s.level > 0 && s.itemGuid === 0xffffffff)
  const hasOrb = hasSkill(64)
  const hasFireBall = hasSkill(47)
  const hasChainLit = hasSkill(53)
  const hasBlizzard = hasSkill(59)
  const hasFireBolt = hasSkill(36)

  let lastOrbFrame = -100
  let lastBlizzFrame = -100
  let lastCastFrame = -100

  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) {
      return { cleared: true, framesUsed: driver.frame - startFrame }
    }
    const p = driver.observePlayer()
    if (
      p.areaId !== COW_CONSTANTS.COW_LEVEL_ID ||
      p.hp <= 0 ||
      p.animMode === 0 ||
      p.animMode === 17
    ) {
      return { cleared: false, framesUsed: driver.frame - startFrame }
    }
    maintainCowVitals(driver, endFrame)
    if (driver.frame >= endFrame) break

    const pNow = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hostiles = readActiveUnits(driver.adapter).monsters.filter(
      (m) =>
        m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        distSq(pNow.x, pNow.y, m.x, m.y) <= searchRadiusSq,
    )
    if (hostiles.length === 0) {
      return { cleared: true, framesUsed: driver.frame - startFrame }
    }

    hostiles.sort((a, b) => {
      if (opts.priorityUnitId !== undefined) {
        const aPrio = a.unitId === opts.priorityUnitId ? 0 : 1
        const bPrio = b.unitId === opts.priorityUnitId ? 0 : 1
        if (aPrio !== bPrio) return aPrio - bPrio
      }
      return distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b.x, b.y) || a.unitId - b.unitId
    })

    let nearestThreatDist = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < hostiles.length; i++) {
      const d = chebyshevDist(pNow.x, pNow.y, hostiles[i]!.x, hostiles[i]!.y)
      if (d < nearestThreatDist) nearestThreatDist = d
    }

    const prioTarget =
      opts.priorityUnitId !== undefined
        ? hostiles.find((m) => m.unitId === opts.priorityUnitId)
        : undefined
    const target =
      prioTarget !== undefined &&
      hasClearLine(grid, pNow.x, pNow.y, prioTarget.x, prioTarget.y, MISSILE_LOS_COLLIDE_MASK_113C)
        ? prioTarget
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
    const isCowKingTarget = target.maxHp >= COW_CONSTANTS.COW_KING_MIN_MAX_HP

    const frameAtIterStart = driver.frame
    const ensureFrameProgress = (): boolean => {
      if (driver.frame > frameAtIterStart) return true
      return safeStepFrames(driver, 1, opts.stopWhen, reserve) > 0
    }

    // 1. Kite away when any cow closes inside danger radius or mana needs brief regen.
    const dangerRadius = isCowKingTarget ? 9 : 7
    const needKiteForMana = pNow.mana < 16
    const castDueNow =
      !needKiteForMana &&
      targetHasLos &&
      targetDist <= 20 &&
      ((hasOrb && driver.frame - lastOrbFrame >= 27 && pNow.mana >= 30) ||
        driver.frame - lastCastFrame >= 20)
    if ((!castDueNow && nearestThreatDist <= dangerRadius) || needKiteForMana) {
      const kitePt = findSafeCowKiteTile(
        driver,
        hostiles,
        opts.anchor ?? { x: target.x, y: target.y },
      )
      if (kitePt !== null && driver.frame + 4 < endFrame) {
        const fBeforeKite = driver.frame
        driver.walkTo(kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: Math.min(16, Math.max(0, endFrame - driver.frame)),
          engageBlockingMonsters: false,
          allowedLevelIds: new Set<number>([COW_CONSTANTS.COW_LEVEL_ID]),
          stopWhen: () => {
            if (opts.stopWhen !== undefined && opts.stopWhen()) return true
            const pk = driver.observePlayer()
            return pk.hp <= 0 || pk.animMode === 0 || pk.animMode === 17
          },
        })
        const pAfterKite = driver.observePlayer()
        if (driver.frame > fBeforeKite && chebyshevDist(pAfterKite.x, pAfterKite.y, pNow.x, pNow.y) >= 2) {
          continue
        }
      }
      if (needKiteForMana) {
        if (safeStepFrames(driver, 8, opts.stopWhen, reserve) <= 0) break
        continue
      }
    }

    // 2. Reposition if target has no LOS or is outside spell range.
    if ((!targetHasLos || targetDist > 19) && driver.frame + 4 < endFrame) {
      const fBeforeWalk = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: 11,
        maxFrames: Math.min(45, Math.max(0, endFrame - driver.frame)),
        engageBlockingMonsters: false,
        allowedLevelIds: new Set<number>([COW_CONSTANTS.COW_LEVEL_ID]),
        stopWhen: () => {
          if (opts.stopWhen !== undefined && opts.stopWhen()) return true
          const pw = driver.observePlayer()
          if (pw.hp <= 0 || pw.animMode === 0 || pw.animMode === 17) return true
          const wGrid = readLoadedCollisionGrid(driver.adapter)
          const liveM = readActiveUnits(driver.adapter).monsters.filter(
            (m) =>
              m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
              m.isHostile &&
              m.isKillable &&
              !m.isDead &&
              !m.isNpc,
          )
          if (liveM.some((m) => chebyshevDist(pw.x, pw.y, m.x, m.y) <= 7)) return true
          const curT = liveM.find((m) => m.unitId === target.unitId)
          return (
            curT !== undefined &&
            chebyshevDist(pw.x, pw.y, curT.x, curT.y) <= 17 &&
            hasClearLine(wGrid, pw.x, pw.y, curT.x, curT.y, MISSILE_LOS_COLLIDE_MASK_113C)
          )
        },
      })
      if (driver.frame > fBeforeWalk) {
        continue
      }
    }

    // 3. Choose optimal spell, also ensuring every expected skill in the cell gets exercised on cows.
    const orbReady = hasOrb && driver.frame - lastOrbFrame >= 27 && pNow.mana >= 30
    const blizzReady = hasBlizzard && driver.frame - lastBlizzFrame >= 48 && pNow.mana >= 28

    let chosenSkill: number | undefined
    if (!isCowKingTarget) {
      // Exercise uncast expected skills on regular Hell Bovines first so cell expectations are met.
      for (let i = 0; i < opts.expectedSkills.length; i++) {
        const sk = opts.expectedSkills[i]!
        if (opts.castSkillsSet.has(sk)) continue
        if (sk === 64 && orbReady) {
          chosenSkill = 64
          break
        }
        if (sk === 59 && blizzReady) {
          chosenSkill = 59
          break
        }
        if (sk === 53 && hasChainLit && pNow.mana >= 24) {
          chosenSkill = 53
          break
        }
        if (sk === 47 && hasFireBall && pNow.mana >= 14) {
          chosenSkill = 47
          break
        }
      }
    }

    if (chosenSkill === undefined) {
      if (isCowKingTarget) {
        // Cow King is Magic Resistant (+40% Fire/Cold/Lit) + Lightning Enchanted (+75% Lit):
        // Frozen Orb (+ Cold Mastery) + Fire Ball melts him cleanly without lightning resistance penalty.
        if (orbReady) {
          chosenSkill = 64
        } else if (hasFireBall && pNow.mana >= 12) {
          chosenSkill = 47
        } else if (hasFireBolt && pNow.mana >= 4) {
          chosenSkill = 36
        }
      } else if (opts.primarySkillId === 53 && hasChainLit && pNow.mana >= 24 && (!orbReady || hostiles.length <= 2)) {
        chosenSkill = 53
      } else if (opts.primarySkillId === 47 && hasFireBall && pNow.mana >= 14 && (!orbReady || hostiles.length <= 2)) {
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
    if (chosenSkill === 64) lastOrbFrame = driver.frame
    if (chosenSkill === 59) lastBlizzFrame = driver.frame
    opts.castSkillsSet.add(chosenSkill)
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

  return { cleared: false, framesUsed: driver.frame - startFrame }
}

/**
 * Deterministic same-level frontier navigator over the loaded walkable collision grid in `L39`
 * Moo Moo Farm, automatically kiting and clearing blocking Hell Bovine herds along the way.
 */
function navigateCowLevelFrontier(
  driver: BotDriver,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly expectedSkills: readonly number[]
    readonly castSkillsSet: Set<number>
    readonly primarySkillId?: number | undefined
    readonly priorityUnitId?: (() => number | undefined) | undefined
    readonly engageBlockingMonsters?: boolean | undefined
    readonly engageRadius?: number | undefined
    readonly bucketSize?: number | undefined
  },
): boolean {
  const endFrame = Math.min(
    driver.maxFrames - FINAL_CHECKPOINT_RESERVE_FRAMES,
    driver.frame + Math.max(0, opts.maxFrames | 0),
  )
  const visited = new Set<string>()
  const rooms2 = readGeneratedLevelRooms(driver.adapter, COW_CONSTANTS.COW_LEVEL_ID)
  const allowPt = (x: number, y: number): boolean => findRoomAt(rooms2, x, y) !== undefined
  const bucketSz = opts.bucketSize !== undefined ? opts.bucketSize : 16
  const allowedLevels = new Set<number>([COW_CONSTANTS.COW_LEVEL_ID])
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
    if (plr.areaId !== COW_CONSTANTS.COW_LEVEL_ID) return opts.stopWhen()
    if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return false
    visited.add(bucketKey(plr.x, plr.y, bucketSz))

    maintainCowVitals(driver, endFrame)
    if (driver.frame >= endFrame) break

    const curTarget = typeof target === 'function' ? target() : target
    const prioUid = opts.priorityUnitId !== undefined ? opts.priorityUnitId() : undefined

    if (opts.engageBlockingMonsters !== false && driver.frame < endFrame) {
      const losGrid = readLoadedCollisionGrid(driver.adapter)
      const engageRadius = opts.engageRadius !== undefined ? opts.engageRadius : 14
      const nearbyHostile = readActiveUnits(driver.adapter).monsters.some(
        (m) =>
          m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
          m.isHostile &&
          m.isKillable &&
          !m.isDead &&
          !m.isNpc &&
          distSq(plr.x, plr.y, m.x, m.y) <= engageRadius * engageRadius &&
          (distSq(plr.x, plr.y, m.x, m.y) <= 7 * 7 ||
            hasClearLine(losGrid, plr.x, plr.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
      )
      if (nearbyHostile && plr.mana >= 18) {
        kiteAndEngageCows(driver, {
          searchRadius: engageRadius + 4,
          primarySkillId: opts.primarySkillId,
          expectedSkills: opts.expectedSkills,
          castSkillsSet: opts.castSkillsSet,
          priorityUnitId: prioUid,
          anchor: { x: plr.x, y: plr.y },
          maxFrames: Math.min(200, Math.max(0, endFrame - driver.frame)),
          stopWhen: opts.stopWhen,
        })
        maintainCowVitals(driver, endFrame)
        if (opts.stopWhen()) return true
        const pAfter = driver.observePlayer()
        if (pAfter.areaId !== COW_CONSTANTS.COW_LEVEL_ID) return opts.stopWhen()
        if (pAfter.hp <= 0 || pAfter.animMode === 0 || pAfter.animMode === 17) return false
        continue
      }
    }

    const grid = readLoadedCollisionGrid(driver.adapter)
    const directPath = allowPt(curTarget.x, curTarget.y)
      ? findPath(grid, { x: plr.x, y: plr.y }, { x: curTarget.x, y: curTarget.y }, {
          arrivalRadius: 6,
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
          if (grid.getLevelIdAt(nx, ny) !== COW_CONSTANTS.COW_LEVEL_ID) continue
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
          const score = distSq(cx, cy, curTarget.x, curTarget.y)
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
        if (safeStepFrames(driver, 1, opts.stopWhen) <= 0) break
        continue
      }
      break
    }

    const walkBudget = Math.min(80, Math.max(0, endFrame - driver.frame))
    if (walkBudget <= 0) break
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 4,
      maxFrames: walkBudget,
      engageBlockingMonsters: false,
      allowedLevelIds: allowedLevels,
      stopWhen: () => {
        if (opts.stopWhen()) return true
        const pWalk = driver.observePlayer()
        if (pWalk.hp <= 0 || pWalk.animMode === 0 || pWalk.animMode === 17) return true
        if (opts.engageBlockingMonsters === false) return false
        const wGrid = readLoadedCollisionGrid(driver.adapter)
        const stopRad = opts.engageRadius !== undefined ? opts.engageRadius : 13
        return (
          pWalk.mana >= 18 &&
          readActiveUnits(driver.adapter).monsters.some(
            (m) =>
              m.levelId === COW_CONSTANTS.COW_LEVEL_ID &&
              m.isHostile &&
              m.isKillable &&
              !m.isDead &&
              !m.isNpc &&
              distSq(pWalk.x, pWalk.y, m.x, m.y) <= stopRad * stopRad &&
              (distSq(pWalk.x, pWalk.y, m.x, m.y) <= 7 * 7 ||
                hasClearLine(wGrid, pWalk.x, pWalk.y, m.x, m.y, MISSILE_LOS_COLLIDE_MASK_113C)),
          )
        )
      },
    })

    const pAfter = driver.observePlayer()
    visited.add(bucketKey(pAfter.x, pAfter.y, bucketSz))
    if (chebyshevDist(pAfter.x, pAfter.y, prevX, prevY) <= 1) {
      stalls++
      visited.add(bucketKey(goal.x, goal.y, bucketSz))
      if (stalls >= 4) {
        visited.clear()
        visited.add(bucketKey(pAfter.x, pAfter.y, bucketSz))
        stalls = 0
      }
    } else {
      stalls = 0
      prevX = pAfter.x
      prevY = pAfter.y
    }

    if (driver.frame <= iterStartFrame) {
      if (safeStepFrames(driver, 1, opts.stopWhen) <= 0) break
    }
  }

  return opts.stopWhen()
}

/**
 * Shared L1 Rogue Encampment setup for all Cow Level cells:
 * 1. Step initial frames & checkpoint initial quest log (`C2S 0x40`).
 * 2. Transmute `leg ` + `tbk ` inside Horadric Cube (`box `) -> spawns `Obj 60` Red Portal to `L39`
 *    and sets global `Woo!` Word 4 bit 11 (`0x0800`).
 * 3. Talk to Warriv (`155`) in `L1` so `D2Game.dll` emits `S2C 0x29` (97B `GameQuestLog`) recording
 *    global `w4 & 0x0800` in the F3+ real-DLL trace.
 * 4. Enter `Obj 60` -> `L39` Moo Moo Farm.
 */
function openAndEnterSecretCowLevel(
  driver: BotDriver,
  cell: ActCatalogCell,
  visited: number[],
  notes: string[],
  state: { questCheckpoints: number },
  emitGameQuestSnapshotNpc: boolean,
): boolean {
  safeStepFrames(driver, 5)
  recordVisitedLevel(visited, driver.currentAreaId)
  safeCheckpointQuestLog(driver, state)

  // Prime primary skill cleanly before leaving town.
  const primarySkillId = cell.params?.primarySkillId ?? cell.expectedSkills[0]
  if (primarySkillId !== undefined) {
    safeSelectSkill(driver, 'right', primarySkillId)
  }

  // Step 1: Transmute Wirt's Leg (`leg `) + Tome of Town Portal (`tbk `) in `box ` -> `Obj 60`.
  const tx = transmuteInCube(driver, ['leg', 'tbk'], {
    extractOutputsToInventory: false,
    waitFramesAfterTransmute: 6,
    maxFrames: Math.min(200, budgetLeft(driver)),
  })
  notes.push(`transmute(leg+tbk): ok=${String(tx.ok)} frames=${String(tx.framesUsed)}`)
  if (!tx.ok) return false

  // Step 2: Open & close Warriv (closest L1 NPC) so `D2Game` emits `S2C 0x29` with global `w4 & 0x0800`.
  if (emitGameQuestSnapshotNpc && budgetLeft(driver) > 80) {
    const npcOk = driver.talkToNpc(COW_CONSTANTS.WARRIV_NPC, {
      closeAfter: true,
      maxFrames: Math.min(180, budgetLeft(driver)),
    })
    notes.push(`npc-29-snapshot(Warriv): ok=${String(npcOk)}`)
  }

  // Step 3: Enter `Obj 60` Red Portal -> `L39` Moo Moo Farm.
  const portalRes = useRedOrSpecialPortal(driver, COW_CONSTANTS.RED_PORTAL_OBJ, COW_CONSTANTS.COW_LEVEL_ID, {
    maxFrames: Math.min(240, budgetLeft(driver)),
  })
  recordVisitedLevel(visited, driver.currentAreaId)
  notes.push(`enter-L39: ok=${String(portalRes.ok)} area=${String(driver.currentAreaId)}`)
  if (!portalRes.ok || driver.currentAreaId !== COW_CONSTANTS.COW_LEVEL_ID) {
    return false
  }
  safeStepFrames(driver, 6)
  return true
}

/**
 * Full 2-milestone Secret Cow Level quest goal (`quest-cow-portal`):
 * 1. `cow-transmute-portal`: Cube `leg ` + `tbk ` in `L1` -> `Obj 60` + global `w4 & 0x0800`
 *    (snapshotted via Warriv `S2C 0x29`).
 * 2. `cow-enter-and-clear`: Enter `Obj 60` -> `L39` Moo Moo Farm, locate Cow Fort (`LvlPrest 50`),
 *    fight `391:hellbovine` herds and kill **The Cow King** (`SU#39` -> sets player `w4 & 0x0400`
 *    and drops 8 Stamina Potions `vps `), then emit `C2S 0x40` so `S2C 0x28` records `w4 & 0x0400`.
 */
export function runCowPortalGoal(
  driver: BotDriver,
  cell: ActCatalogCell,
): CatalogGoalRunSummary {
  const startFrame = driver.frame
  const visited: number[] = []
  const notes: string[] = []
  const state = { questCheckpoints: 0 }
  const params: ActGoalParams = cell.params ?? {}
  const castSkillsSet = new Set<number>()

  const entered = openAndEnterSecretCowLevel(driver, cell, visited, notes, state, true)
  if (!entered) {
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

  const rooms2 = readGeneratedLevelRooms(driver.adapter, COW_CONSTANTS.COW_LEVEL_ID)
  const fortBounds = computeCowFortBounds(rooms2)
  notes.push(
    fortBounds !== null
      ? `cow-fort(LvlPrest 50): center=(${String(fortBounds.center.x)},${String(fortBounds.center.y)}) rooms=${String(fortBounds.rooms.length)}`
      : 'cow-fort(LvlPrest 50): not-found',
  )

  // Build deterministic fort waypoints (center + each fort quadrant) in case Cow King is tucked
  // inside one corner of the wooden stockade.
  const fortTargets: ObservedPoint[] = []
  if (fortBounds !== null) {
    fortTargets.push(fortBounds.center)
    for (let i = 0; i < fortBounds.rooms.length; i++) {
      const r = fortBounds.rooms[i]!
      fortTargets.push({
        x: r.subX + (r.subW >> 1),
        y: r.subY + (r.subH >> 1),
      })
    }
  } else {
    for (let i = 0; i < rooms2.length; i++) {
      const r = rooms2[i]!
      fortTargets.push({ x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) })
    }
  }

  // Phase 1: Navigate to Cow Fort (`LvlPrest 50`), engage Cow King (`SU#39`) + herd until `w4 & 0x0400`.
  for (let ti = 0; ti < fortTargets.length && !isCowKingKilled(driver) && budgetLeft(driver) > 20; ti++) {
    const fallbackPt = fortTargets[ti]!
    navigateCowLevelFrontier(driver, () => {
      const king = findCowKingCandidate(driver, fortBounds)
      return king !== undefined ? { x: king.x, y: king.y } : fallbackPt
    }, {
      stopWhen: () => {
        if (isCowKingKilled(driver)) return true
        const king = findCowKingCandidate(driver, fortBounds)
        if (king !== undefined) {
          const pNow = driver.observePlayer()
          if (chebyshevDist(pNow.x, pNow.y, king.x, king.y) <= 18) return true
        }
        const pNow = driver.observePlayer()
        return chebyshevDist(pNow.x, pNow.y, fallbackPt.x, fallbackPt.y) <= 10
      },
      maxFrames: Math.min(900, budgetLeft(driver)),
      expectedSkills: cell.expectedSkills,
      castSkillsSet,
      primarySkillId: params.primarySkillId,
      priorityUnitId: () => findCowKingCandidate(driver, fortBounds)?.unitId,
      engageBlockingMonsters: true,
      engageRadius: 14,
    })

    // Fight Cow King and nearby fort herd directly once in sight.
    while (!isCowKingKilled(driver) && budgetLeft(driver) > 20) {
      const king = findCowKingCandidate(driver, fortBounds)
      if (king === undefined) break
      const pNow = driver.observePlayer()
      if (chebyshevDist(pNow.x, pNow.y, king.x, king.y) > 22) {
        navigateCowLevelFrontier(driver, () => {
          const curK = findCowKingCandidate(driver, fortBounds)
          return curK !== undefined ? { x: curK.x, y: curK.y } : { x: king.x, y: king.y }
        }, {
          stopWhen: () => {
            if (isCowKingKilled(driver)) return true
            const curK = findCowKingCandidate(driver, fortBounds)
            if (curK === undefined) return true
            const pk = driver.observePlayer()
            return chebyshevDist(pk.x, pk.y, curK.x, curK.y) <= 16
          },
          maxFrames: Math.min(350, budgetLeft(driver)),
          expectedSkills: cell.expectedSkills,
          castSkillsSet,
          primarySkillId: params.primarySkillId,
          priorityUnitId: () => findCowKingCandidate(driver, fortBounds)?.unitId,
          engageBlockingMonsters: true,
          engageRadius: 13,
        })
      }
      if (isCowKingKilled(driver) || budgetLeft(driver) <= 20) break
      const curKing = findCowKingCandidate(driver, fortBounds)
      if (curKing === undefined) break
      kiteAndEngageCows(driver, {
        searchRadius: 24,
        primarySkillId: params.primarySkillId,
        expectedSkills: cell.expectedSkills,
        castSkillsSet,
        priorityUnitId: curKing.unitId,
        anchor: { x: curKing.x, y: curKing.y },
        maxFrames: Math.min(450, budgetLeft(driver)),
        stopWhen: () => isCowKingKilled(driver),
      })
    }
  }

  const kingKilled = isCowKingKilled(driver)
  notes.push(`cow-king-killed: ${String(kingKilled)} w4=0x${readPlayerQuestWord(driver.adapter, COW_CONSTANTS.QUEST_WORD_INDEX).toString(16)}`)

  // Let Cow King's death animation and 8 Stamina Potion (`vps `) drops settle before checkpointing.
  if (kingKilled && budgetLeft(driver) > 12) {
    safeStepFrames(driver, 12)
  }

  // Emit `C2S 0x40` so `S2C 0x28` authoritatively records `w4 & 0x0400` in the F3+ DLL trace.
  safeCheckpointQuestLog(driver, state)
  if (driver.frame + 4 <= driver.maxFrames) {
    driver.stepFrames(4)
  }

  // Optional return to L1 Rogue Encampment via `Obj 60` red portal if requested and budget remains.
  if (params.returnToTown === true && driver.currentAreaId === COW_CONSTANTS.COW_LEVEL_ID && budgetLeft(driver) > 120) {
    const portalObj = readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === COW_CONSTANTS.COW_LEVEL_ID && o.classId === COW_CONSTANTS.RED_PORTAL_OBJ,
    )
    if (portalObj !== undefined) {
      navigateCowLevelFrontier(driver, { x: portalObj.x, y: portalObj.y }, {
        stopWhen: () => {
          const pNow = driver.observePlayer()
          return chebyshevDist(pNow.x, pNow.y, portalObj.x, portalObj.y) <= 8
        },
        maxFrames: Math.min(400, budgetLeft(driver) - 60),
        expectedSkills: cell.expectedSkills,
        castSkillsSet,
        primarySkillId: params.primarySkillId,
        engageBlockingMonsters: true,
        engageRadius: 11,
      })
      const retRes = useRedOrSpecialPortal(driver, COW_CONSTANTS.RED_PORTAL_OBJ, COW_CONSTANTS.TOWN_LEVEL_ID, {
        maxFrames: Math.min(180, budgetLeft(driver)),
      })
      recordVisitedLevel(visited, driver.currentAreaId)
      notes.push(`return-L1: ok=${String(retRes.ok)} area=${String(driver.currentAreaId)}`)
      safeCheckpointQuestLog(driver, state)
    }
  }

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

/**
 * Multi-seed Secret Cow Level exploration & herd-clearing goal (`visit-and-clear-levels`):
 * Transmutes Cow Portal in `L1`, enters `L39` Moo Moo Farm, clears `clearRoomsPerLevel` nearby
 * outdoor rooms of `391:hellbovine` using the cell's expected elemental skills, and optionally
 * returns to `L1` through `Obj 60`.
 */
export function runCowVisitAndClearGoal(
  driver: BotDriver,
  cell: ActCatalogCell,
): CatalogGoalRunSummary {
  const startFrame = driver.frame
  const visited: number[] = []
  const notes: string[] = []
  const state = { questCheckpoints: 0 }
  const params: ActGoalParams = cell.params ?? {}
  const castSkillsSet = new Set<number>()

  const entered = openAndEnterSecretCowLevel(driver, cell, visited, notes, state, false)
  if (!entered) {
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

  const pStart = driver.observePlayer()
  const portalReturnPt: ObservedPoint = { x: pStart.x, y: pStart.y }
  const rooms2 = readGeneratedLevelRooms(driver.adapter, COW_CONSTANTS.COW_LEVEL_ID)
  const wantRooms = Math.max(1, params.clearRoomsPerLevel ?? 4)

  // Pick nearest outdoor rooms (deterministic by distance from portal, skipping border/empty rooms).
  const candidateRooms = rooms2
    .map((r) => ({
      room: r,
      cx: r.subX + (r.subW >> 1),
      cy: r.subY + (r.subH >> 1),
      d2: distSq(pStart.x, pStart.y, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1)),
    }))
    .filter((entry) => entry.d2 >= 20 * 20)
    .sort((a, b) => a.d2 - b.d2 || a.room.roomExPtr - b.room.roomExPtr)

  const returnReserve = params.returnToTown === true ? 350 : 20
  let roomsCleared = 0
  for (let i = 0; i < candidateRooms.length && roomsCleared < wantRooms; i++) {
    if (budgetLeft(driver) <= returnReserve) break
    const targetPt = { x: candidateRooms[i]!.cx, y: candidateRooms[i]!.cy }
    const reached = navigateCowLevelFrontier(driver, targetPt, {
      stopWhen: () => {
        const pNow = driver.observePlayer()
        return chebyshevDist(pNow.x, pNow.y, targetPt.x, targetPt.y) <= 12
      },
      maxFrames: Math.min(400, Math.max(0, budgetLeft(driver) - returnReserve)),
      expectedSkills: cell.expectedSkills,
      castSkillsSet,
      primarySkillId: params.primarySkillId,
      engageBlockingMonsters: true,
      engageRadius: 15,
    })
    if (reached && budgetLeft(driver) > returnReserve) {
      kiteAndEngageCows(driver, {
        searchRadius: 20,
        primarySkillId: params.primarySkillId,
        expectedSkills: cell.expectedSkills,
        castSkillsSet,
        anchor: targetPt,
        maxFrames: Math.min(260, Math.max(0, budgetLeft(driver) - returnReserve)),
      })
      roomsCleared++
    }
  }
  notes.push(`cleared-rooms: ${String(roomsCleared)}/${String(wantRooms)} skills=[${[...castSkillsSet].sort((a, b) => a - b).join(',')}]`)

  if (params.returnToTown === true && driver.currentAreaId === COW_CONSTANTS.COW_LEVEL_ID && budgetLeft(driver) > 80) {
    navigateCowLevelFrontier(driver, portalReturnPt, {
      stopWhen: () => {
        const pNow = driver.observePlayer()
        return chebyshevDist(pNow.x, pNow.y, portalReturnPt.x, portalReturnPt.y) <= 8
      },
      maxFrames: Math.min(280, Math.max(0, budgetLeft(driver) - 60)),
      expectedSkills: cell.expectedSkills,
      castSkillsSet,
      primarySkillId: params.primarySkillId,
      engageBlockingMonsters: true,
      engageRadius: 10,
    })
    const retRes = useRedOrSpecialPortal(driver, COW_CONSTANTS.RED_PORTAL_OBJ, COW_CONSTANTS.TOWN_LEVEL_ID, {
      maxFrames: Math.min(180, budgetLeft(driver)),
    })
    recordVisitedLevel(visited, driver.currentAreaId)
    notes.push(`return-L1: ok=${String(retRes.ok)} area=${String(driver.currentAreaId)}`)
  }

  safeCheckpointQuestLog(driver, state)
  if (driver.frame + 4 <= driver.maxFrames) {
    driver.stepFrames(4)
  }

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

registerCatalogGoalRunner('cow', 'quest-cow-portal', runCowPortalGoal)
registerCatalogGoalRunner('cow', 'visit-and-clear-levels', runCowVisitAndClearGoal)
