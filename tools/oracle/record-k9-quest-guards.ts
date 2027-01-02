#!/usr/bin/env npx tsx
/**
 * `#2102` (`[K9-8]`) — Deterministic Bot Recording Harness for the 5 Quest Edge-Branch &
 * Failure-Guard Play Recordings (`group: 'K9-QUESTS'`):
 *
 * 1. `k9-quest-akara-respec` (`k9-quest-akara-respec.d2s`, Lv40, `w1=0x0001`, `w41=0x2002->0x8002`):
 *    Talks to Akara (`148`) and sends `C2S 0x38(0, akaraId, 0)` to consume the Den of Evil
 *    stat/skill respec (`w41` transitions bit 1 -> bit 0, `stat4`/`stat5` refunded), then sends a
 *    SECOND `C2S 0x38(0, akaraId, 0)` verifying the exhaustion guard is a no-op.
 * 2. `k9-quest-cow-king-lockout` (`k9-quest-cow-king-lockout.d2s`, L1, `w40=0x0401`, `w4=0x0401`):
 *    Moves Wirt's Leg (`leg`) + Tome of Town Portal (`tbk`) into Horadric Cube (`box`) and presses
 *    `C2S 0x4F wButton=0x18`, verifying Cow King lockout (`w4 & 0x0400`) spawns zero `Obj 60` red
 *    portals, leaves `leg` + `tbk` unconsumed in the Cube, and plays reject voice sound `0x14`.
 * 3. `k9-quest-ancients-guards-lv15` (`k9-a5-lv15-ancients.d2s`, Lv15, `w39=0`, WP `L118`):
 *    Enters `L120` Arreat Summit (verifying `0x6FC77750` Normal `< 20` guard keeps `w39 === 0`),
 *    attempts WSK Gate `Obj 547` (`OperateFn 66` `0x6FC7E2A0`, refused with sound `0x13` and mode 0),
 *    then operates Altar `Obj 546` + `C2S 0x31 0x4E22` verifying exact real-DLL Normal Lv15 behavior
 *    (Ancients `540..542` awaken while `w39` remains `0`).
 * 4. `k9-quest-ancients-tp-reset` (`k8b-a5-ancients-rite.d2s`, Lv40, `w39=0`, carries `tsc` + `rvl`):
 *    Enters `L120`, awakens Talic/Madawc/Korlic (`540..542`) via Altar `546` + `0x4E22`, casts Town
 *    Portal (`tsc` via `C2S 0x20`) on `L120` verifying `0x6FC7E3C0 -> 0x6FC7E0E0` despawns all 3
 *    Ancients and resets statues `474..476` & Altar `546` to `mode 0`, then re-operates Altar `546`
 *    (closing the active TP via `0x6FC7CFF0`) + `0x4E22` to verify re-awakening succeeds.
 * 5. `k9-quest-skip-cain-100g` (`k9-quest-skip-cain-100g.d2s`, Act 2 `L40`, `w4=0`, `gold=500`, 2 unid items):
 *    Walks to Act 2 Deckard Cain (`244`), drops `350` gold via `C2S 0x50` (`500 -> 150`), calls
 *    `C2S 0x34` verifying insufficient-gold refusal (`S2C 0x2A` status `0x0C`, items stay unid),
 *    picks up the dropped `350` gold via `C2S 0x16` (`150 -> 500`), and calls `C2S 0x34` again
 *    verifying `200` gold deducted (`500 -> 300`), both items identified, and `S2C 0x2A` status `0x03`.
 *
 * Usage:
 *   ORACLE_PREFIX='' npx tsx tools/oracle/record-k9-quest-guards.ts [--only akara|cow|lv15|tpreset|cain] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { encodeC2sDropGold, type LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_CUBE,
  C2S_UNIT_TYPE_OBJECT,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeInteractWithEntity,
  encodeNpcQuestMessage,
  encodePickupGroundItem,
  encodeRightSkillOnLocation,
  encodeUseInventoryItem,
  findPath,
  readActiveUnits,
  readActLevels,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  transmuteInCube,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedWarpTile,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const K8_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8')

const DEFAULT_SEED = 12345
/** Fast-corridor L118 Ancients' Way -> L120 Arreat Summit seed (~564 frames from L109). */
const ANCIENTS_SUMMIT_SEED = 12357

const NPC_AKARA = 148
const NPC_CAIN_ACT2 = 244
const OBJ_TOWN_PORTAL = 59
const OBJ_RED_PORTAL = 60
const OBJ_ANCIENTS_ALTAR = 546
const OBJ_ANCIENTS_DOOR = 547
const ANCIENT_STATUE_CLASSES: readonly number[] = [474, 475, 476]
const ANCIENT_MONSTER_CLASSES: ReadonlySet<number> = new Set([540, 541, 542])
const SCROLL_ALTAR_WAKE = 0x4e22
const L109_WAYPOINT: ObservedPoint = { x: 5114, y: 5069 }

function drinkRejuvIfNeeded(driver: BotDriver, minHpPct = 65): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0) return
  if (plr.maxHp > 0 && plr.hp * 100 >= plr.maxHp * minHpPct) return
  const items = readPlayerInventoryItems(driver.adapter)
  const rejuv = items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
  if (rejuv !== undefined) {
    driver.sendC2S(encodeUseInventoryItem(rejuv.unitId, plr.x, plr.y))
    driver.stepFrames(2)
    return
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 20 })
}

function findObjectInArea(driver: BotDriver, levelId: number, classId: number): ObservedObject | undefined {
  return readActiveUnits(driver.adapter).objects.find((o) => o.levelId === levelId && o.classId === classId)
}

function listLivingAncients(driver: BotDriver): ObservedMonster[] {
  return readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === 120 && ANCIENT_MONSTER_CLASSES.has(m.classId) && !m.isDead && m.hp > 0,
  )
}

function findLoadedWarp(driver: BotDriver, fromLvl: number, destLvl: number): ObservedWarpTile | undefined {
  return readActiveUnits(driver.adapter).warps.find((w) => w.levelId === fromLvl && w.destLevelId === destLvl)
}

function levelCentre(driver: BotDriver, levelId: number): ObservedPoint {
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  if (rooms.length === 0) {
    const p = driver.observePlayer()
    return { x: p.x, y: p.y }
  }
  let x0 = Number.MAX_SAFE_INTEGER
  let y0 = Number.MAX_SAFE_INTEGER
  let x1 = 0
  let y1 = 0
  for (const r of rooms) {
    if (r.subX < x0) x0 = r.subX
    if (r.subY < y0) y0 = r.subY
    if (r.subX + r.subW > x1) x1 = r.subX + r.subW
    if (r.subY + r.subH > y1) y1 = r.subY + r.subH
  }
  return { x: (x0 + x1) >> 1, y: (y0 + y1) >> 1 }
}

function warpRoomCentre(driver: BotDriver, levelId: number, destLvl: number): ObservedPoint | null {
  const room = readGeneratedLevelRooms(driver.adapter, levelId).find((r) =>
    r.warps.some((w) => w.destLevelId === destLvl),
  )
  return room !== undefined ? { x: room.subX + (room.subW >> 1), y: room.subY + (room.subH >> 1) } : null
}

/**
 * Deterministic BFS-frontier walker inside `levelId` toward `target` until `stopWhen()` fires.
 * Keeps Lv15/Lv40 characters healthy via `drinkRejuvIfNeeded` while passing through `L118`.
 */
function navigateFrontierToTarget(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly fight?: boolean | undefined
    readonly preferSkillId?: number | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + Math.max(0, opts.maxFrames | 0))
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const inLevel = (x: number, y: number): boolean =>
    rooms.some((r) => x >= r.subX && x < r.subX + r.subW && y >= r.subY && y < r.subY + r.subH)
  const allowed = new Set<number>([levelId])
  const visited = new Set<string>()
  const bucket = 14
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]

  let prevX = -1
  let prevY = -1
  let stalls = 0

  while (driver.frame < endFrame && driver.currentAreaId === levelId) {
    if (opts.stopWhen()) return true
    const plr = driver.observePlayer()
    if (plr.hp <= 0) return false
    visited.add(bucketKey(plr.x, plr.y, bucket))
    drinkRejuvIfNeeded(driver, 58)

    if (opts.fight === true) {
      const pFight = driver.observePlayer()
      const nearHostile = readActiveUnits(driver.adapter)
        .monsters.filter(
          (m) =>
            m.levelId === levelId &&
            m.isHostile &&
            m.isKillable &&
            !m.isDead &&
            m.hp > 0 &&
            chebyshevDist(pFight.x, pFight.y, m.x, m.y) <= 10,
        )
        .sort(
          (a, b) =>
            distSq(pFight.x, pFight.y, a.x, a.y) - distSq(pFight.x, pFight.y, b.x, b.y) ||
            a.unitId - b.unitId,
        )[0]
      if (nearHostile !== undefined) {
        const wantSkill = opts.preferSkillId ?? 47
        if (pFight.mana < 15) {
          drinkRejuvIfNeeded(driver, 100)
        }
        const pCast = driver.observePlayer()
        if (pCast.mana >= 10) {
          if (pCast.rightSkillId !== wantSkill) driver.selectSkill('right', wantSkill)
          driver.sendC2S(encodeRightSkillOnLocation(nearHostile.x, nearHostile.y))
          driver.stepFrames(10, () => opts.stopWhen() || driver.observePlayer().hp <= 0)
          continue
        }
      }
    }

    const curPlr = driver.observePlayer()
    const iterStart = driver.frame
    const curTarget = typeof target === 'function' ? target() : target
    const grid = readLoadedCollisionGrid(driver.adapter)
    let goal: ObservedPoint | null = null
    if (inLevel(curTarget.x, curTarget.y)) {
      const direct = findPath(grid, { x: curPlr.x, y: curPlr.y }, { x: curTarget.x, y: curTarget.y }, {
        arrivalRadius: 4,
        maxNodes: 20000,
        allowedLevelIds: allowed,
      })
      if (direct.reachedGoal) goal = curTarget
    }

    if (goal === null) {
      const qx: number[] = [curPlr.x]
      const qy: number[] = [curPlr.y]
      const seen = new Set<number>([(curPlr.x & 0xffff) | ((curPlr.y & 0xffff) << 16)])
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
        if (cx === curPlr.x && cy === curPlr.y) continue
        if (visited.has(bucketKey(cx, cy, bucket))) continue
        const score = distSq(cx, cy, curTarget.x, curTarget.y)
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
      goal = bestFrontier ?? bestUnvisited
    }

    if (goal === null) break

    const distBefore = chebyshevDist(curPlr.x, curPlr.y, goal.x, goal.y)
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 4,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      allowedLevelIds: allowed,
      stopWhen: () => {
        if (opts.stopWhen()) return true
        const p = driver.observePlayer()
        if (p.hp <= 0 || (p.maxHp > 0 && p.hp * 100 < p.maxHp * 55)) return true
        if (opts.fight === true && p.mana >= 12) {
          return readActiveUnits(driver.adapter).monsters.some(
            (m) =>
              m.levelId === levelId &&
              m.isHostile &&
              m.isKillable &&
              !m.isDead &&
              m.hp > 0 &&
              chebyshevDist(p.x, p.y, m.x, m.y) <= 8,
          )
        }
        return false
      },
    })

    const now = driver.observePlayer()
    visited.add(bucketKey(now.x, now.y, bucket))
    const distAfter = chebyshevDist(now.x, now.y, goal.x, goal.y)
    if (distAfter <= 10 || distBefore - distAfter < 4) {
      visited.add(bucketKey(goal.x, goal.y, bucket))
    }
    if (now.x === prevX && now.y === prevY) {
      stalls++
      visited.add(bucketKey(goal.x, goal.y, bucket))
      if (stalls >= 16) break
    } else {
      stalls = 0
      prevX = now.x
      prevY = now.y
    }
    if (driver.frame === iterStart && driver.stepFrames(1) <= 0) break
  }
  return opts.stopWhen()
}

function navigateHarrogathToArreatSummit(
  driver: BotDriver,
  opts: {
    readonly fight?: boolean | undefined
    readonly preferSkillId?: number | undefined
    readonly maxNavFrames?: number | undefined
  } = {},
): void {
  if (driver.observePlayer().areaId === 109) {
    navigateFrontierToTarget(driver, 109, L109_WAYPOINT, {
      stopWhen: () => {
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, L109_WAYPOINT.x, L109_WAYPOINT.y) <= 5
      },
      maxFrames: 260,
    })
    if (!driver.useWaypoint(118, { maxFrames: 420 })) {
      throw new Error(`Failed to take L109 waypoint to L118 (area=${driver.observePlayer().areaId})`)
    }
  }
  if (driver.observePlayer().areaId !== 118) {
    throw new Error(`Expected area L118 after waypoint, got L${driver.observePlayer().areaId}`)
  }

  const fallback = warpRoomCentre(driver, 118, 120) ?? levelCentre(driver, 118)
  navigateFrontierToTarget(
    driver,
    118,
    () => {
      const w = findLoadedWarp(driver, 118, 120)
      return w !== undefined ? { x: w.x, y: w.y } : fallback
    },
    {
      stopWhen: () => {
        const p = driver.observePlayer()
        if (p.areaId === 120) return true
        const w = findLoadedWarp(driver, 118, 120)
        if (w === undefined) return false
        return chebyshevDist(p.x, p.y, w.x, w.y) <= 8
      },
      maxFrames: opts.maxNavFrames ?? 5000,
      fight: opts.fight,
      preferSkillId: opts.preferSkillId,
    },
  )
  if (driver.observePlayer().areaId !== 120) {
    driver.enterWarp({ destLevelId: 120 }, { maxFrames: 220 })
  }
  if (driver.observePlayer().areaId !== 120) {
    const p = driver.observePlayer()
    const w = findLoadedWarp(driver, 118, 120)
    throw new Error(
      `Failed to enter L120 Arreat Summit (area=${p.areaId} F${driver.frame} hp=${p.hp}/${p.maxHp} pos=${p.x},${p.y} fallback=${fallback.x},${fallback.y} warp=${w ? `${w.x},${w.y}` : 'none'})`,
    )
  }
}

function recordAkaraRespec(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-akara-respec.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  const before = driver.observePlayer()
  const w41Before = readPlayerQuestWord(driver.adapter, 41)
  if ((w41Before & 0x0002) === 0) {
    throw new Error(`Expected w41 bit 1 armed before respec, got 0x${w41Before.toString(16)}`)
  }

  // First C2S 0x38(0, akaraId, 0): executes respec, refunds stat4/stat5, transitions w41 bit 1 -> bit 0.
  const ok1 = driver.talkToNpc(NPC_AKARA, { menuOption: 0, itemGuid: 0, maxFrames: 400 })
  if (!ok1) throw new Error('Failed first Akara talk/respec')
  driver.stepFrames(6)
  driver.checkpointQuestLog()

  const after1 = driver.observePlayer()
  const w41After1 = readPlayerQuestWord(driver.adapter, 41)
  if ((w41After1 & 0x0001) === 0 || (w41After1 & 0x0002) !== 0) {
    throw new Error(`Expected w41 bit0=1 & bit1=0 after respec, got 0x${w41After1.toString(16)}`)
  }
  if (after1.statPoints <= before.statPoints || after1.skillPoints <= before.skillPoints) {
    throw new Error(
      `Expected stat/skill refund after respec: stats ${before.statPoints}->${after1.statPoints}, skills ${before.skillPoints}->${after1.skillPoints}`,
    )
  }

  // Second C2S 0x38(0, akaraId, 0): exhaustion guard MUST be a strict no-op.
  const ok2 = driver.talkToNpc(NPC_AKARA, { menuOption: 0, itemGuid: 0, maxFrames: 300 })
  if (!ok2) throw new Error('Failed second Akara talk/respec guard check')
  driver.stepFrames(6)
  driver.checkpointQuestLog()

  const after2 = driver.observePlayer()
  const w41After2 = readPlayerQuestWord(driver.adapter, 41)
  if (
    w41After2 !== w41After1 ||
    after2.statPoints !== after1.statPoints ||
    after2.skillPoints !== after1.skillPoints
  ) {
    throw new Error(
      `Second Akara respec was NOT a no-op: w41 0x${w41After1.toString(16)}->0x${w41After2.toString(16)}, stats ${after1.statPoints}->${after2.statPoints}, skills ${after1.skillPoints}->${after2.skillPoints}`,
    )
  }

  driver.stepFrames(6)
  console.log(
    `[k9-quest-akara-respec] w41=0x${w41Before.toString(16)}->0x${w41After1.toString(16)}->0x${w41After2.toString(16)} stats=${before.statPoints}->${after1.statPoints} skills=${before.skillPoints}->${after1.skillPoints} (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-quest-akara-respec', {
    description:
      'K9-8 Akara Den of Evil stat/skill respec (w41 bit1->bit0, stat4/stat5 refund) + 2nd C2S 0x38 no-op guard (#2102)',
  })
}

function recordCowKingLockout(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-cow-king-lockout.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 800,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  const w4 = readPlayerQuestWord(driver.adapter, 4)
  const w40 = readPlayerQuestWord(driver.adapter, 40)
  if ((w4 & 0x0400) === 0 || (w40 & 0x0001) === 0) {
    throw new Error(`Expected w4&0x0400 and w40&0x0001, got w4=0x${w4.toString(16)} w40=0x${w40.toString(16)}`)
  }

  const res = transmuteInCube(driver, ['leg', 'tbk'], {
    extractOutputsToInventory: false,
    waitFramesAfterTransmute: 10,
    maxFrames: 240,
  })
  if (!res.ok) {
    throw new Error('transmuteInCube failed during Cow King lockout setup')
  }

  // Verify zero Obj 60 red portal spawned and both leg + tbk remain intact in Cube.
  const portals = readActiveUnits(driver.adapter).objects.filter(
    (o) => o.levelId === 1 && o.classId === OBJ_RED_PORTAL,
  )
  if (portals.length !== 0) {
    throw new Error(`Cow King lockout failed: spawned ${portals.length} Obj 60 red portal(s)`)
  }
  const cubeItems = readPlayerInventoryItems(driver.adapter).filter(
    (it) => !it.isCursor && it.animMode === 0 && it.invPage === C2S_INV_PAGE_CUBE,
  )
  const cubeCodes = cubeItems.map((it) => it.code.trim()).sort()
  if (!cubeCodes.includes('leg') || !cubeCodes.includes('tbk')) {
    throw new Error(`Cow King lockout unexpectedly consumed ingredients; cube=[${cubeCodes.join(',')}]`)
  }

  driver.stepFrames(8)
  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-quest-cow-king-lockout] w4=0x${w4.toString(16)} portals=0 cube=[${cubeCodes.join(',')}] (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-quest-cow-king-lockout', {
    description:
      'K9-8 Secret Cow Level lockout guard (w4 & 0x0400 Cow King killed): zero Obj 60 portal, leg+tbk unconsumed, sound 0x14 (#2102)',
  })
}

function recordAncientsGuardsLv15(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-a5-lv15-ancients.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: ANCIENTS_SUMMIT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 6000,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  const startPlr = driver.observePlayer()
  if (startPlr.level !== 15) {
    throw new Error(`Expected Lv15 character, got Lv${startPlr.level}`)
  }
  // Activate Defiance aura (104) for survivability while crossing L118 Ancients' Way at Lv15.
  driver.selectSkill('right', 104)
  driver.stepFrames(2)

  navigateHarrogathToArreatSummit(driver, { fight: false, maxNavFrames: 5000 })
  driver.stepFrames(6)
  driver.checkpointQuestLog()

  // Verify 0x6FC77750 Normal Lv<20 guard refused to set w39 bit 3 on L120 entry.
  const w39OnEntry = readPlayerQuestWord(driver.adapter, 39)
  if (w39OnEntry !== 0) {
    throw new Error(`Expected w39 === 0 for Lv15 on L120 entry, got 0x${w39OnEntry.toString(16)}`)
  }

  const summitCentre = levelCentre(driver, 120)
  const keepWarp = warpRoomCentre(driver, 120, 128) ?? summitCentre

  // 1. Walk to WSK Gate (Obj 547) and verify OperateFn 66 (0x6FC7E2A0) refuses opening (mode stays 0, sound 0x13).
  navigateFrontierToTarget(
    driver,
    120,
    () => {
      const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_DOOR)
      return o !== undefined ? { x: o.x, y: o.y } : keepWarp
    },
    {
      stopWhen: () => {
        const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_DOOR)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 5
      },
      maxFrames: 600,
    },
  )
  const door = findObjectInArea(driver, 120, OBJ_ANCIENTS_DOOR)
  if (door === undefined) {
    throw new Error('Obj 547 WSK Gate not loaded on L120')
  }
  const doorModeBefore = door.animMode
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
  driver.stepFrames(14)
  const doorAfter = findObjectInArea(driver, 120, OBJ_ANCIENTS_DOOR)
  if (doorAfter === undefined || doorAfter.animMode !== 0) {
    throw new Error(`WSK Gate 547 unexpectedly opened for Lv15 with w39=0 (mode=${doorAfter?.animMode})`)
  }

  // 2. Walk to Altar of the Heavens (Obj 546), operate + send C2S 0x31 0x4E22, verifying real-DLL Lv15 behavior:
  //    Altar has no level gate (Ancients 540..542 awaken), while w39 stays 0x0000 (Lv<20 guard).
  navigateFrontierToTarget(
    driver,
    120,
    () => {
      const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
      return o !== undefined ? { x: o.x, y: o.y } : summitCentre
    },
    {
      stopWhen: () => {
        const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 5
      },
      maxFrames: 600,
    },
  )
  const altar = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
  if (altar === undefined) {
    throw new Error('Obj 546 Altar of the Heavens not loaded on L120')
  }
  driver.operateObject({ unitId: altar.unitId }, { maxFrames: 160 })
  driver.stepFrames(3)
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, SCROLL_ALTAR_WAKE))
  driver.stepFrames(120, () => listLivingAncients(driver).length >= 3)

  const awakeCount = listLivingAncients(driver).length
  if (awakeCount !== 3) {
    throw new Error(`Expected 3 Ancients awakened after 0x4E22 for Lv15, got ${awakeCount}`)
  }
  driver.stepFrames(6)
  driver.checkpointQuestLog()
  const w39AfterAltar = readPlayerQuestWord(driver.adapter, 39)
  if (w39AfterAltar !== 0) {
    throw new Error(`Expected w39 === 0 for Lv15 after Altar wake, got 0x${w39AfterAltar.toString(16)}`)
  }
  driver.stepFrames(4)
  console.log(
    `[k9-quest-ancients-guards-lv15] lv=${startPlr.level} w39=0x${w39OnEntry.toString(16)}->0x${w39AfterAltar.toString(16)} door547=${doorModeBefore}->${doorAfter.animMode} awake=${awakeCount} (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-quest-ancients-guards-lv15', {
    description:
      'K9-8 Normal Lv15 Ancients guards: w39===0 on L120 entry (0x6FC77750), WSK Gate 547 refused (sound 0x13, mode 0), Altar 546+0x4E22 awakens 540..542 while w39 stays 0 (#2102)',
  })
}

function recordAncientsTpReset(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8b-a5-ancients-rite.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: ANCIENTS_SUMMIT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 6000,
  })
  driver.stepFrames(3)

  navigateHarrogathToArreatSummit(driver, { fight: true, preferSkillId: 47, maxNavFrames: 6000 })
  driver.stepFrames(4)
  driver.checkpointQuestLog()

  const w39OnEntry = readPlayerQuestWord(driver.adapter, 39)
  if ((w39OnEntry & 0x0008) === 0) {
    throw new Error(`Expected Lv40 L120 entry to set w39 bit 3 (0x0008), got 0x${w39OnEntry.toString(16)}`)
  }

  const summitCentre = levelCentre(driver, 120)
  navigateFrontierToTarget(
    driver,
    120,
    () => {
      const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
      return o !== undefined ? { x: o.x, y: o.y } : summitCentre
    },
    {
      stopWhen: () => {
        const o = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 5
      },
      maxFrames: 800,
    },
  )

  const altar = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
  if (altar === undefined) {
    throw new Error('Obj 546 Altar of the Heavens not loaded on L120')
  }

  // 1. First awakening of Talic/Madawc/Korlic (540..542).
  driver.operateObject({ unitId: altar.unitId }, { maxFrames: 160 })
  driver.stepFrames(3)
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, SCROLL_ALTAR_WAKE))
  driver.stepFrames(120, () => listLivingAncients(driver).length >= 3)
  const awake1 = listLivingAncients(driver).length
  if (awake1 !== 3) {
    throw new Error(`Expected 3 Ancients awakened on first Altar activation, got ${awake1}`)
  }
  driver.stepFrames(10)

  // 2. Cast Town Portal (`tsc` or `tbk`) on L120 -> triggers 0x6FC7E3C0 -> 0x6FC7E0E0 reset!
  const tpItem = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'),
  )
  if (tpItem === undefined) {
    throw new Error('No Town Portal scroll/tome (tsc/tbk) in inventory')
  }
  const plrBeforeTp = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(tpItem.unitId, plrBeforeTp.x, plrBeforeTp.y))
  driver.stepFrames(40, () => {
    const altarNow = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
    const tpObj = findObjectInArea(driver, 120, OBJ_TOWN_PORTAL)
    return listLivingAncients(driver).length === 0 && altarNow?.animMode === 0 && tpObj !== undefined
  })

  const afterTpAlive = listLivingAncients(driver).length
  const altarAfterTp = findObjectInArea(driver, 120, OBJ_ANCIENTS_ALTAR)
  const statuesAfterTp = ANCIENT_STATUE_CLASSES.map((cid) => ({
    cid,
    mode: findObjectInArea(driver, 120, cid)?.animMode ?? -1,
  }))
  const tpObjAfterCast = findObjectInArea(driver, 120, OBJ_TOWN_PORTAL)
  if (afterTpAlive !== 0) {
    throw new Error(`Expected 0 Ancients after L120 TP reset, got ${afterTpAlive}`)
  }
  if (altarAfterTp?.animMode !== 0) {
    throw new Error(`Expected Altar 546 mode 0 after TP reset, got ${altarAfterTp?.animMode}`)
  }
  if (statuesAfterTp.some((s) => s.mode !== 0)) {
    throw new Error(`Expected all statues 474..476 mode 0 after TP reset, got ${JSON.stringify(statuesAfterTp)}`)
  }
  if (tpObjAfterCast === undefined) {
    throw new Error('Expected Obj 59 Town Portal spawned on L120')
  }
  driver.stepFrames(8)

  // 3. Re-operate Altar 546 (closes active L120 TP via 0x6FC7CFF0) + 0x4E22 to re-awaken all 3 Ancients!
  driver.operateObject({ unitId: altarAfterTp.unitId }, { maxFrames: 160 })
  driver.stepFrames(3)
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, SCROLL_ALTAR_WAKE))
  driver.stepFrames(120, () => listLivingAncients(driver).length >= 3)
  const awake2 = listLivingAncients(driver).length
  if (awake2 !== 3) {
    throw new Error(`Expected 3 Ancients re-awakened after TP reset, got ${awake2}`)
  }

  driver.stepFrames(8)
  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-quest-ancients-tp-reset] w39=0x${w39OnEntry.toString(16)} awake1=${awake1} afterTpAlive=${afterTpAlive} altarMode=${altarAfterTp.animMode} statues=${statuesAfterTp.map((s) => s.mode).join(',')} awake2=${awake2} (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-quest-ancients-tp-reset', {
    description:
      'K9-8 Ancients L120 Town Portal reset: wake 540..542 -> C2S 0x20 tsc despawns Ancients & resets statues 474..476 + Altar 546 to mode 0 -> re-awakening succeeds (#2102)',
  })
}

function recordSkipCain100g(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-quest-skip-cain-100g.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  const w4 = readPlayerQuestWord(driver.adapter, 4)
  if ((w4 & 0x0003) !== 0) {
    throw new Error(`Expected A1Q3 w4 bits 0..1 clear (skip-Cain), got 0x${w4.toString(16)}`)
  }
  const initPlr = driver.observePlayer()
  if (initPlr.areaId !== 40 || initPlr.gold !== 500) {
    throw new Error(`Expected L40 with 500 gold, got L${initPlr.areaId} gold=${initPlr.gold}`)
  }

  // Walk close to Act 2 Deckard Cain (244) using Lut Gholein's known Cain offset (subX+130, subY+86).
  const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
  if (l40 !== undefined) {
    const cainTargetX = l40.subX + 130
    const cainTargetY = l40.subY + 86
    driver.walkTo(cainTargetX, cainTargetY, {
      arrivalRadius: 5,
      maxFrames: 360,
      stopWhen: () => {
        const c = readActiveUnits(driver.adapter).npcs.find((n) => n.classId === NPC_CAIN_ACT2 && n.levelId === 40)
        if (c === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, c.x, c.y) <= 4
      },
    })
  }
  const cainNpc = readActiveUnits(driver.adapter).npcs.find(
    (n) => n.classId === NPC_CAIN_ACT2 && n.levelId === 40,
  )
  if (cainNpc === undefined) {
    const npcs = readActiveUnits(driver.adapter).npcs.map((n) => `${n.classId}@${n.x},${n.y}`).join(' ')
    throw new Error(`Act 2 Deckard Cain (244) not loaded in L40 (npcs=[${npcs}])`)
  }
  driver.walkTo(cainNpc.x, cainNpc.y, { arrivalRadius: 3, maxFrames: 160 })

  // Phase 1: Drop 350 gold via C2S 0x50 (500 -> 150 < 200 needed for 2 unid items) -> C2S 0x34 MUST refuse (S2C 0x2A status 0x0C).
  const beforeDrop = driver.observePlayer()
  driver.sendC2S(encodeC2sDropGold(beforeDrop.unitId, 350))
  driver.stepFrames(6, () => driver.observePlayer().gold === 150)
  const afterDrop = driver.observePlayer()
  if (afterDrop.gold !== 150) {
    throw new Error(`Expected gold=150 after C2S 0x50 drop 350, got ${afterDrop.gold}`)
  }

  const okRefusal = driver.talkToNpc(NPC_CAIN_ACT2, { cainIdentify: true, maxFrames: 200 })
  if (!okRefusal) throw new Error('Failed Act 2 Cain talk for insufficient-gold refusal')
  driver.stepFrames(4)
  if (driver.observePlayer().gold !== 150) {
    throw new Error(`Expected gold to remain 150 after insufficient-gold refusal, got ${driver.observePlayer().gold}`)
  }

  // Phase 2: Pick up the dropped 350 gold via C2S 0x16 (150 -> 500) -> C2S 0x34 MUST deduct 200g (500 -> 300) and identify both items!
  const goldPile = readActiveUnits(driver.adapter).groundItems.find(
    (g) => g.levelId === 40 && g.code.trim() === 'gld',
  )
  if (goldPile === undefined) {
    throw new Error('Dropped ground gold pile (gld) not found in L40')
  }
  driver.sendC2S(encodePickupGroundItem(goldPile.unitId, false))
  driver.stepFrames(30, () => driver.observePlayer().gold === 500)
  if (driver.observePlayer().gold !== 500) {
    throw new Error(`Expected gold restored to 500 after picking up gld, got ${driver.observePlayer().gold}`)
  }

  const okPaid = driver.talkToNpc(NPC_CAIN_ACT2, { cainIdentify: true, maxFrames: 200 })
  if (!okPaid) throw new Error('Failed Act 2 Cain talk for 200g paid identify')
  driver.stepFrames(6)
  const afterPaid = driver.observePlayer()
  if (afterPaid.gold !== 300) {
    throw new Error(`Expected gold=300 after paid 2x100g Cain identify, got ${afterPaid.gold}`)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-quest-skip-cain-100g] w4=0x${w4.toString(16)} gold=500->150(refused)->500->${afterPaid.gold}(paid) (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-quest-skip-cain-100g', {
    description:
      'K9-8 Skip-Cain Act 2 paid 100g/item identify (w4=0): C2S 0x50 drop 350g -> C2S 0x34 refused (S2C 0x2A 0x0C) -> C2S 0x16 pickup -> C2S 0x34 deducts 200g (500->300, S2C 0x2A 0x03) (#2102)',
  })
}

type ScenarioKey = 'akara' | 'cow' | 'lv15' | 'tpreset' | 'cain'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: ScenarioKey | undefined
  let runOracle = true
  let allowDiverged = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (val !== 'akara' && val !== 'cow' && val !== 'lv15' && val !== 'tpreset' && val !== 'cain') {
        throw new Error(`Invalid --only value "${val}" (expected akara|cow|lv15|tpreset|cain)`)
      }
      only = val
    } else if (arg === '--no-oracle') {
      runOracle = false
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  const jobs: readonly {
    readonly key: ScenarioKey
    readonly name: string
    readonly run: () => ReturnType<typeof recordAkaraRespec>
  }[] = [
    { key: 'akara', name: 'k9-quest-akara-respec', run: () => recordAkaraRespec(resolveAreaBootstrap) },
    { key: 'cow', name: 'k9-quest-cow-king-lockout', run: () => recordCowKingLockout(resolveAreaBootstrap) },
    { key: 'lv15', name: 'k9-quest-ancients-guards-lv15', run: () => recordAncientsGuardsLv15(resolveAreaBootstrap) },
    { key: 'tpreset', name: 'k9-quest-ancients-tp-reset', run: () => recordAncientsTpReset(resolveAreaBootstrap) },
    { key: 'cain', name: 'k9-quest-skip-cain-100g', run: () => recordSkipCain100g(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-quest-guards-rec-'))
  try {
    for (const job of selected) {
      console.log(`\n=== Recording ${job.name} ===`)
      const exported = job.run()
      const bundlePath = join(scratchDir, `${job.name}.d2play.json`)
      writeFileSync(bundlePath, JSON.stringify(exported.bundle), 'utf8')
      const outDir = join(scratchDir, `out-${job.name}`)
      await importPlayRecording({
        bundlePath,
        outDir,
        name: job.name,
        tilesDir: TILES_DIR,
        verifyTs: true,
        oracle: runOracle,
        ...(runOracle
          ? {
              bot: true,
              issue: 2102,
              cellId: job.name,
              group: 'K9-QUESTS',
              frozenAt: 'k9-issue-2102',
              allowDiverged,
            }
          : {}),
      })
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error('[record-k9-quest-guards] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
