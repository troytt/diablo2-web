#!/usr/bin/env npx tsx
/**
 * `#2126` (`[M3][W2]`): Deterministic OOF real-DLL Tier 3 coverage recording harness
 * for batches `B6..B10` (`group: 'K9-T3'`).
 *
 * Pure-C2S gameplay inputs only; never mutates `manifest.json` directly (writes verified
 * zero-divergence `.d2play.json` + deterministic gzip `.dll-trace.ndjson.gz` fixtures and
 * emits a structured manifest + real-DLL INT3 hit report JSON via `--report`).
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY \
 *     npx tsx tools/oracle/record-k9-t3-w2.ts \
 *     [--cells id1,id2,...] [--dry-run-ts] [--rerecord-dll] [--concurrency 2] \
 *     [--scratch /tmp/scratch] [--report /tmp/report.json]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver, ServerEvent } from '../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_NPC_MENU_HIRE,
  C2S_NPC_MENU_TRADE,
  C2S_ORIFICE_SUBACTION_INSERT,
  C2S_TRADE_BUTTON_CLOSE_STASH,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeC2sStaffInOrifice,
  encodeC2sTradeButton,
  encodeHireMercenary,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  encodeNpcSellItem,
  encodePickupInventoryToCursor,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseInventoryItem,
  extractReadOnlyKernelView,
  findPath,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  runAct1CatalogGoal,
  runAct5A5G4CatalogGoal,
  runAct5A5G5CatalogGoal,
  runAct5CatalogGoal,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
} from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { validateCoverageNdjson } from './k6/collect-play-coverage.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
  type PlayRecordingOutcome,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[record-k9-t3-w2]'

const SKILL_TELEPORT = 54
const SKILL_FIRE_BALL = 47
const SKILL_TEETH = 67
const SKILL_CLAY_GOLEM = 75
const SKILL_BONE_WALL = 78
const SKILL_BONE_PRISON = 88

const NPC_AKARA = 148
const NPC_KASHYA = 150
const NPC_MALAH = 513
const OBJ_STASH = 267

const HARROGATH_WP: ObservedPoint = { x: 5114, y: 5069 }
const KURAST_DOCKS_WP: ObservedPoint = { x: 5159, y: 5049 }

export interface W2CellSpec {
  readonly cellId: string
  readonly batch: 'B6' | 'B7' | 'B8' | 'B9' | 'B10'
  readonly title: string
  readonly savePath: string
  readonly difficulty: 0 | 1 | 2
  readonly seed: number
  readonly maxFrames: number
  readonly targetVas: readonly string[]
  readonly run: (driver: BotDriver, notes: string[]) => void
}

function readObjDataByte04(driver: BotDriver, objUnitId: number): number {
  const { m, pGame } = extractReadOnlyKernelView(driver.adapter)
  let p = m.u32((pGame + 0x1520 + (objUnitId & 0x7f) * 4) >>> 0) >>> 0
  while (p !== 0) {
    if ((m.u32((p + 0x0c) >>> 0) >>> 0) === (objUnitId >>> 0)) {
      const pd = m.u32((p + 0x14) >>> 0) >>> 0
      return pd !== 0 ? m.u8((pd + 0x04) >>> 0) : 0
    }
    p = m.u32((p + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function findRoomAt(rooms: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) return r
  }
  return undefined
}

function canTeleport(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.mana >= 26 && p.learnedSkills.some((s) => s.skillId === SKILL_TELEPORT && s.level > 0)
}

function maintainHpMana(driver: BotDriver, minHpPct = 55, minMana = 35): void {
  const p = driver.observePlayer()
  if (p.hp <= 0) return
  const lowHp = p.maxHp > 0 && p.hp * 100 < p.maxHp * minHpPct
  const lowMana = p.mana < minMana
  if (!lowHp && !lowMana) return
  const items = readPlayerInventoryItems(driver.adapter)
  if (lowHp) {
    const rvl = items.find((it) => it.isInventory && (it.code.trim() === 'rvl' || it.code.trim() === 'rvs'))
    if (rvl) {
      driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p.x, p.y))
      driver.stepFrames(2)
      return
    }
  }
  if (lowMana) {
    const mp = items.find((it) => it.isInventory && (it.code.trim() === 'mp5' || it.code.trim() === 'mp4' || it.code.trim() === 'rvl'))
    if (mp) {
      driver.sendC2S(encodeUseInventoryItem(mp.unitId, p.x, p.y))
      driver.stepFrames(2)
      return
    }
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 25 })
}

function teleportHopToward(driver: BotDriver, levelId: number, target: ObservedPoint, hopRange = 22): boolean {
  if (!canTeleport(driver)) return false
  const p = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const curDist = Math.hypot(target.x - p.x, target.y - p.y)
  const maxAllowed = Math.max(0, curDist - 3)
  let best: ObservedPoint | null = null
  let bestD = maxAllowed * maxAllowed
  for (let dy = -hopRange; dy <= hopRange; dy += 2) {
    for (let dx = -hopRange; dx <= hopRange; dx += 2) {
      if (dx * dx + dy * dy > hopRange * hopRange) continue
      const x = p.x + dx
      const y = p.y + dy
      const d = distSq(x, y, target.x, target.y)
      if (d >= bestD) continue
      const mask = grid.getMask(x, y)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (rooms2.length > 0 && findRoomAt(rooms2, x, y) === undefined) continue
      bestD = d
      best = { x, y }
    }
  }
  if (best === null) return false
  if (p.rightSkillId !== SKILL_TELEPORT) driver.selectSkill('right', SKILL_TELEPORT)
  driver.sendC2S(encodeRightSkillOnLocation(best.x, best.y))
  driver.stepFrames(12, () => {
    const q = driver.observePlayer()
    return q.areaId !== levelId || chebyshevDist(q.x, q.y, p.x, p.y) > 2
  })
  const q = driver.observePlayer()
  return chebyshevDist(q.x, q.y, p.x, p.y) > 2
}

function moveToTarget(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  opts: { readonly arrivalRadius?: number; readonly maxFrames?: number; readonly stopWhen?: () => boolean } = {},
): boolean {
  const arrival = opts.arrivalRadius ?? 4
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + (opts.maxFrames ?? 350))
  let stalls = 0
  while (driver.frame < endFrame && driver.currentAreaId === levelId) {
    if (opts.stopWhen?.()) return true
    const p = driver.observePlayer()
    if (p.hp <= 0) return false
    if (chebyshevDist(p.x, p.y, target.x, target.y) <= arrival) return true
    maintainHpMana(driver, 55, 30)
    const beforeX = p.x
    const beforeY = p.y
    const hopped = chebyshevDist(p.x, p.y, target.x, target.y) > 8 && teleportHopToward(driver, levelId, target, 22)
    if (!hopped) {
      driver.walkTo(target.x, target.y, {
        arrivalRadius: arrival,
        maxFrames: Math.min(60, Math.max(1, endFrame - driver.frame)),
        allowedLevelIds: new Set([levelId]),
        allowOpenDoors: true,
        engageBlockingMonsters: false,
        stopWhen: () => opts.stopWhen?.() === true || driver.observePlayer().hp <= 0,
      })
    }
    const after = driver.observePlayer()
    if (after.x === beforeX && after.y === beforeY) {
      stalls++
      if (stalls >= 6) break
      driver.stepFrames(2)
    } else {
      stalls = 0
    }
  }
  const pf = driver.observePlayer()
  return opts.stopWhen?.() === true || (pf.areaId === levelId && chebyshevDist(pf.x, pf.y, target.x, target.y) <= arrival)
}

function teleportRoomBfsTo(
  driver: BotDriver,
  levelId: number,
  goalPt: ObservedPoint,
  opts: { readonly arrivalRadius?: number; readonly maxFrames?: number; readonly stopWhen?: () => boolean } = {},
): boolean {
  const arrival = opts.arrivalRadius ?? 6
  const endFrame = Math.min(driver.maxFrames - 10, driver.frame + (opts.maxFrames ?? 420))
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const goalRoom = findRoomAt(rooms, goalPt.x, goalPt.y) ??
    [...rooms].sort(
      (a, b) =>
        distSq(goalPt.x, goalPt.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
        distSq(goalPt.x, goalPt.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
    )[0]
  if (!goalRoom) return moveToTarget(driver, levelId, goalPt, opts)

  // Build room-overlap / touching adjacency graph (rects that touch or are within 6 subtiles)
  const adj = new Map<number, number[]>()
  for (let i = 0; i < rooms.length; i++) adj.set(i, [])
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i]!
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j]!
      const gapX = Math.max(0, Math.max(a.subX - (b.subX + b.subW), b.subX - (a.subX + a.subW)))
      const gapY = Math.max(0, Math.max(a.subY - (b.subY + b.subH), b.subY - (a.subY + a.subH)))
      if (gapX <= 4 && gapY <= 4) {
        adj.get(i)!.push(j)
        adj.get(j)!.push(i)
      }
    }
  }
  const p0 = driver.observePlayer()
  const startRoom = findRoomAt(rooms, p0.x, p0.y) ??
    [...rooms].sort(
      (a, b) =>
        distSq(p0.x, p0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
        distSq(p0.x, p0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
    )[0]!
  const startIdx = rooms.indexOf(startRoom)
  const goalIdx = rooms.indexOf(goalRoom)
  const parent = new Int32Array(rooms.length).fill(-1)
  const q: number[] = [startIdx]
  parent[startIdx] = startIdx
  for (let h = 0; h < q.length; h++) {
    const u = q[h]!
    if (u === goalIdx) break
    for (const v of adj.get(u)!) {
      if (parent[v] === -1) {
        parent[v] = u
        q.push(v)
      }
    }
  }
  const chain: ObservedPoint[] = []
  if (parent[goalIdx] !== -1) {
    let cur = goalIdx
    while (cur !== startIdx) {
      const r = rooms[cur]!
      chain.push({ x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) })
      cur = parent[cur]!
    }
    chain.reverse()
  }
  chain.push(goalPt)

  for (const wp of chain) {
    if (driver.frame >= endFrame || driver.currentAreaId !== levelId) break
    if (opts.stopWhen?.()) return true
    const isFinal = wp === goalPt
    moveToTarget(driver, levelId, wp, {
      arrivalRadius: isFinal ? arrival : 12,
      maxFrames: Math.min(isFinal ? 180 : 90, Math.max(1, endFrame - driver.frame)),
      stopWhen: () => opts.stopWhen?.() === true,
    })
  }
  const pf = driver.observePlayer()
  return opts.stopWhen?.() === true || (pf.areaId === levelId && chebyshevDist(pf.x, pf.y, goalPt.x, goalPt.y) <= arrival)
}

function waitWpAndJump(driver: BotDriver, destLevel: number, maxFrames = 300): boolean {
  const rem = driver.observePlayer().waypointCooldownRemainingMs
  if (rem > 0) {
    driver.stepFrames(Math.ceil(rem / 40) + 3, () => driver.observePlayer().waypointCooldownRemainingMs === 0)
  }
  const town = driver.currentAreaId
  if (town === 109) {
    driver.walkTo(HARROGATH_WP.x, HARROGATH_WP.y, { arrivalRadius: 5, maxFrames: 240 })
  } else if (town === 75) {
    driver.walkTo(KURAST_DOCKS_WP.x, KURAST_DOCKS_WP.y, { arrivalRadius: 5, maxFrames: 240 })
  }
  const ok = driver.useWaypoint(destLevel, { maxFrames })
  driver.stepFrames(3)
  return ok && driver.currentAreaId === destLevel
}

function walkToAndOperateObject(driver: BotDriver, obj: ObservedObject, maxFrames = 220): boolean {
  const lvl = obj.levelId
  moveToTarget(driver, lvl, { x: obj.x, y: obj.y }, { arrivalRadius: 3, maxFrames })
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
  driver.stepFrames(8)
  return true
}

function findObjectNear(
  driver: BotDriver,
  levelId: number,
  pred: (o: ObservedObject) => boolean,
): ObservedObject | undefined {
  const p = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .objects.filter((o) => o.levelId === levelId && pred(o))
    .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)[0]
}

function findShrineByType(driver: BotDriver, levelId: number, shrineType: number): ObservedObject | undefined {
  return findObjectNear(driver, levelId, (o) => o.operateFn === 2 && o.animMode === 0 && readObjDataByte04(driver, o.unitId) === shrineType)
}

function findBoosterShrineOtherThan(driver: BotDriver, levelId: number, excludeType: number): ObservedObject | undefined {
  // Booster shrines that apply a STATE_SHRINE_* (codes 6..15) so clicking one overwrites a prior Skill(12)/Stamina(14) shrine!
  return findObjectNear(driver, levelId, (o) => {
    if (o.operateFn !== 2 || o.animMode !== 0) return false
    const st = readObjDataByte04(driver, o.unitId)
    return st >= 6 && st <= 15 && st !== excludeType
  })
}

function walkToNpcAndOpen(driver: BotDriver, npcClassId: number): ObservedMonster {
  const levelId = driver.currentAreaId
  const findNpc = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).npcs.find((n) => n.classId === npcClassId && n.levelId === levelId)
  let npc = findNpc()
  if (!npc) {
    for (const r of readGeneratedLevelRooms(driver.adapter, levelId)) {
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 200,
        stopWhen: () => findNpc() !== undefined,
      })
      npc = findNpc()
      if (npc) break
    }
  }
  if (!npc) throw new Error(`NPC ${String(npcClassId)} not found in L${String(levelId)}`)
  driver.walkTo(npc.x, npc.y, { arrivalRadius: 3, maxFrames: 240 })
  const cur = findNpc() ?? npc
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, cur.unitId))
  driver.stepFrames(2)
  driver.sendC2S(encodeNpcInit(cur.unitId))
  driver.stepFrames(3)
  return cur
}

function exploreRoomsForObject(
  driver: BotDriver,
  levelId: number,
  pred: (o: ObservedObject) => boolean,
  maxFrames = 600,
): ObservedObject | undefined {
  let hit = findObjectNear(driver, levelId, pred)
  if (hit) return hit
  const endFrame = Math.min(driver.maxFrames - 20, driver.frame + maxFrames)
  const visited = new Set<number>()
  while (driver.frame < endFrame && driver.currentAreaId === levelId) {
    hit = findObjectNear(driver, levelId, pred)
    if (hit) return hit
    const p = driver.observePlayer()
    const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
    const cur = findRoomAt(rooms, p.x, p.y)
    if (cur) visited.add(cur.roomExPtr)
    const next = rooms
      .filter((r) => !visited.has(r.roomExPtr))
      .sort(
        (a, b) =>
          distSq(p.x, p.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
          distSq(p.x, p.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
      )[0]
    if (!next) break
    visited.add(next.roomExPtr)
    moveToTarget(driver, levelId, { x: next.subX + (next.subW >> 1), y: next.subY + (next.subH >> 1) }, {
      arrivalRadius: 10,
      maxFrames: 120,
      stopWhen: () => findObjectNear(driver, levelId, pred) !== undefined,
    })
  }
  return findObjectNear(driver, levelId, pred)
}

export const W2_CELLS: readonly W2CellSpec[] = [
  // 1a. B9 + B8: Hell Akara legacy respec + C2S 0x44 wSubAction=3 on Stash (ZERO-DIV!)
  {
    cellId: 'k9-t3-b9-hell-respec-c2s44',
    batch: 'B9',
    title: 'Hell A1 L1: Akara legacy respec (0x6FC82340) + C2S 0x44 on Stash (0x6FC89E50, 0x6FC89730)',
    savePath: 'tests/fixtures/oracle/saves/t3/b9-a1-hell-respec.d2s',
    difficulty: 2,
    seed: 12345,
    maxFrames: 600,
    targetVas: ['0x6FC82340', '0x6FC89E50', '0x6FC89730'],
    run: (driver, notes) => {
      // 1) Akara Hell legacy respec (w1=1, w41=0, d=2) -> 0x6FC82340
      const akara = walkToNpcAndOpen(driver, NPC_AKARA)
      driver.sendC2S(encodeNpcMenuRequest(0, akara.unitId, 0))
      driver.stepFrames(5)
      driver.sendC2S(encodeNpcCancel(akara.unitId))
      driver.stepFrames(3)
      notes.push('akara-hell-respec')

      // 2) Walk to Stash (Obj 267), pick inventory item onto cursor, send C2S 0x44 (wSubAction=3) -> 0x6FC89E50 + 0x6FC89730
      const stash = findObjectNear(driver, 1, (o) => o.classId === OBJ_STASH)
      if (!stash) throw new Error('Stash Obj 267 not found in L1')
      moveToTarget(driver, 1, { x: stash.x, y: stash.y }, { arrivalRadius: 3, maxFrames: 220 })
      const anyInv = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory)
      if (!anyInv) throw new Error('No inventory item available for C2S 0x44')
      driver.sendC2S(encodePickupInventoryToCursor(anyInv.unitId))
      driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === anyInv.unitId)
      if (driver.observePlayer().cursorItemUnitId !== anyInv.unitId) {
        throw new Error('Failed to put item on cursor for C2S 0x44')
      }
      driver.sendC2S(encodeC2sStaffInOrifice(stash.unitId, anyInv.unitId, C2S_ORIFICE_SUBACTION_INSERT))
      driver.stepFrames(8)
      notes.push('c2s44-stash-sent')
    },
  },

  // 1b. B10: Sell scroll/tome at Akara (hits 0x6FCDF8F0; isolated to capture stat14 gold parity divergence cleanly)
  {
    cellId: 'k9-t3-b10-sell-scroll',
    batch: 'B10',
    title: 'Hell A1 L1: Sell scroll/tome at Akara (0x6FCDF8F0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b9-a1-hell-respec.d2s',
    difficulty: 2,
    seed: 12345,
    maxFrames: 400,
    targetVas: ['0x6FCDF8F0'],
    run: (driver, notes) => {
      const akara = walkToNpcAndOpen(driver, NPC_AKARA)
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, akara.unitId, 0))
      driver.stepFrames(4)
      const tsc = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'tsc')
      if (!tsc) throw new Error('tsc not found in b9-a1-hell-respec inventory')
      driver.sendC2S(encodeNpcSellItem(akara.unitId, tsc.unitId, 0, 1))
      driver.stepFrames(4)
      const tbk = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'tbk')
      if (tbk) {
        driver.sendC2S(encodeNpcSellItem(akara.unitId, tbk.unitId, 0, 1))
        driver.stepFrames(4)
      }
      driver.sendC2S(encodeNpcCancel(akara.unitId))
      driver.stepFrames(3)
      notes.push('sold-scroll-tome')
    },
  },

  // 1c. B8: Player dies while interacting with Waypoint Obj 119 in OUTDOOR L6 Black Marsh (nInteractType===2 -> 0x6FC58AB0 -> 0x6FC8F520!)
  {
    cellId: 'k9-t3-b8-wp-death-close',
    batch: 'B8',
    title: 'A1 L6 Black Marsh: Lv1 Sorc lures monster onto Waypoint, opens WP (nInteractType=2), dies (0x6FC8F520)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-lowhp-wp-death.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 850,
    targetVas: ['0x6FC8F520'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      const wp = findObjectNear(driver, 6, (o) => o.operateFn === 23)
      if (!wp) throw new Error('L6 Waypoint not found')
      const nearestMon = () =>
        readActiveUnits(driver.adapter)
          .monsters.filter((m) => m.levelId === 6 && !m.isDead && m.hp > 0)
          .sort((a, b) => distSq(wp.x, wp.y, a.x, a.y) - distSq(wp.x, wp.y, b.x, b.y))[0]
      let mon = nearestMon()
      if (!mon) {
        for (const r of readGeneratedLevelRooms(driver.adapter, 6)) {
          driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
            arrivalRadius: 6,
            maxFrames: 120,
            stopWhen: () => nearestMon() !== undefined,
          })
          mon = nearestMon()
          if (mon) break
        }
      }
      if (!mon) throw new Error('No monster found near L6 WP')
      // Walk to aggro monster, then kite it back onto the WP!
      driver.walkTo(mon.x, mon.y, {
        arrivalRadius: 5,
        maxFrames: 150,
        stopWhen: () => {
          const p = driver.observePlayer()
          const curM = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === mon!.unitId)
          return p.hp <= 0 || (curM !== undefined && chebyshevDist(p.x, p.y, curM.x, curM.y) <= 6)
        },
      })
      const kiteEnd = Math.min(driver.maxFrames - 220, driver.frame + 320)
      while (driver.frame < kiteEnd && driver.observePlayer().hp > 0) {
        const p = driver.observePlayer()
        const cm = nearestMon()
        if (chebyshevDist(p.x, p.y, wp.x, wp.y) <= 3 && cm && chebyshevDist(wp.x, wp.y, cm.x, cm.y) <= 7) {
          break
        }
        if (chebyshevDist(p.x, p.y, wp.x, wp.y) > 3) {
          driver.walkTo(wp.x, wp.y, { arrivalRadius: 3, maxFrames: 16 })
          driver.stepFrames(8)
        } else {
          driver.stepFrames(15)
          const cm2 = nearestMon()
          if (cm2 && chebyshevDist(wp.x, wp.y, cm2.x, cm2.y) > 12) {
            driver.walkTo(cm2.x, cm2.y, { arrivalRadius: 6, maxFrames: 25 })
          }
        }
      }
      if (driver.observePlayer().hp <= 0) throw new Error('Died before reaching WP with monster')
      driver.walkTo(wp.x, wp.y, { arrivalRadius: 3, maxFrames: 60 })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, wp.unitId))
      notes.push(`wp-opened@f${String(driver.frame)}`)
      driver.stepFrames(220, () => driver.observePlayer().hp <= 0)
      if (driver.observePlayer().hp > 0) {
        const cm = nearestMon()
        throw new Error(`Did not die while WP UI open (hp=${driver.observePlayer().hp}, monDist=${cm ? chebyshevDist(wp.x, wp.y, cm.x, cm.y) : -1})`)
      }
      driver.stepFrames(6)
      notes.push(`died-with-wp-open@f${String(driver.frame)}`)
    },
  },

  // 1d. B9: Act 1 Quest chain (Q1..Q5 done, Q6 active -> join schedules Q6 timer +0x14 ticks -> fires 0x6FC83D20 at F420)
  {
    cellId: 'k9-t3-b9-a1-chain-andariel',
    batch: 'B9',
    title: 'A1 L1: Quest sequence chain Q1..Q5 done -> Q6 active (0x6FC83D20)',
    savePath: 'tests/fixtures/oracle/saves/t3/b9-a1-chain-andariel.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 480,
    targetVas: ['0x6FC83D20'],
    run: (driver, notes) => {
      // Join immediately schedules QUESTS_AppendQuestTimer(0x14, pQuest6, 0x6FC83D20);
      // quest timers tick every 20 frames and fire on dwTickCount > 0x14 (21 * 20 = F420).
      driver.stepFrames(440)
      notes.push('a1-chain-waited')
    },
  },

  // 2a. B6: Bookshelf Obj 179 (opFn=26 -> 0x6FC8B340) — direct 1-hop seed=12350 L29
  {
    cellId: 'k9-t3-b6-bookshelf-l29',
    batch: 'B6',
    title: 'A1 seed=12350 L29: Bookshelf Obj 179 (0x6FC8B340)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12350,
    maxFrames: 450,
    targetVas: ['0x6FC8B340'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const shelf = findObjectNear(driver, 29, (o) => o.operateFn === 26 && o.animMode === 0)
      if (!shelf) throw new Error('Bookshelf (opFn=26) not found in L29 seed=12350')
      walkToAndOperateObject(driver, shelf, 220)
      driver.stepFrames(8)
      notes.push(`bookshelf=${String(shelf.classId)}`)
    },
  },

  // 2b. B8: Necro Clay Golem + Healing Well in L6 seed=12355 (0x6FC89DE0!)
  {
    cellId: 'k9-t3-b8-well-golem-l6',
    batch: 'B8',
    title: 'A1 seed=12355 L6: Necro Clay Golem + Healing Well pet heal (0x6FC89DE0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-necro-well-events.d2s',
    difficulty: 0,
    seed: 12355,
    maxFrames: 550,
    targetVas: ['0x6FC89DE0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      driver.selectSkill('right', SKILL_CLAY_GOLEM)
      const p0 = driver.observePlayer()
      driver.sendC2S(encodeRightSkillOnLocation(p0.x + 2, p0.y))
      driver.stepFrames(16)
      notes.push('clay-golem-summoned')

      const well = findObjectNear(driver, 6, (o) => o.operateFn === 22)
      if (!well) throw new Error('Healing Well not found in L6 seed=12355')
      walkToAndOperateObject(driver, well, 220)
      driver.stepFrames(8)
      notes.push(`well-used-with-golem=${String(well.classId)}`)
    },
  },

  // 2b2. B8: trap=6 Chest in L29 seed=12346 (0x6FC8B880!) using Hell Sorc Teleport!
  {
    cellId: 'k9-t3-b8-trap6-l29',
    batch: 'B8',
    title: 'Hell A1 seed=12346 L29: trap=6 Chest Obj 240 via Teleport (0x6FC8B880)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12346,
    maxFrames: 450,
    targetVas: ['0x6FC8B880'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const trap6 = findObjectNear(driver, 29, (o) => o.operateFn === 4 && o.animMode === 0 && (readObjDataByte04(driver, o.unitId) & 0x7f) === 6)
      if (!trap6) throw new Error('trap=6 chest not found in L29 seed=12346')
      walkToAndOperateObject(driver, trap6, 220)
      const after = findObjectNear(driver, 29, (o) => o.unitId === trap6.unitId)
      if (!after || after.animMode === 0) throw new Error(`trap=6 chest did not open (dist=${chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, trap6.x, trap6.y)})`)
      driver.stepFrames(48)
      notes.push(`trap6=${String(trap6.classId)}`)
    },
  },

  // 2c. B8: trap=8 Chest in L29 Jail (Skeletons allowed -> 0x6FC8A4E0!) — direct 1-hop seed=12356 L29
  {
    cellId: 'k9-t3-b8-trap8-l29',
    batch: 'B8',
    title: 'A1 seed=12356 L29: trap=8 Chest spawning random monster trap (0x6FC8A4E0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12356,
    maxFrames: 500,
    targetVas: ['0x6FC8A4E0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const trap8 = findObjectNear(driver, 29, (o) => o.operateFn === 4 && o.animMode === 0 && (readObjDataByte04(driver, o.unitId) & 0x7f) === 8)
      if (!trap8) throw new Error('trap=8 chest not found in L29 seed=12356')
      walkToAndOperateObject(driver, trap8, 220)
      driver.stepFrames(48)
      notes.push(`trap8=${String(trap8.classId)}`)
    },
  },

  // 2d. B8: Skill Shrine (12 -> 0x6FC8AB60) + overwrite by another booster shrine (0x6FC8A930) — 1-hop seed=12347 L5
  {
    cellId: 'k9-t3-b8-shrine-skill-overwrite',
    batch: 'B8',
    title: 'A1 seed=12347: L5 Skill Shrine (0x6FC8AB60) + overwrite by booster shrine (0x6FC8A930)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12347,
    maxFrames: 1100,
    targetVas: ['0x6FC8AB60', '0x6FC8A930'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 5)) throw new Error('Failed WP to L5')
      const skillShrine = findShrineByType(driver, 5, 12)
      if (!skillShrine) throw new Error('Skill Shrine (12) not found in L5 seed=12347')
      walkToAndOperateObject(driver, skillShrine, 240)
      notes.push('skill-shrine-12')

      // Overwrite Skill Shrine with another booster shrine (6..15 != 12) in OUTDOOR areas first, asserting animMode !== 0!
      let otherBooster: ObservedObject | undefined
      for (const wp of [3, 4, 6, 27, 29, 32, 35]) {
        if (!waitWpAndJump(driver, wp)) continue
        const cand = findBoosterShrineOtherThan(driver, wp, 12)
        if (cand) {
          walkToAndOperateObject(driver, cand, 240)
          const now = findObjectNear(driver, wp, (o) => o.unitId === cand.unitId)
          if (now && now.animMode !== 0) {
            otherBooster = cand
            notes.push(`overwrite-L${String(wp)}-st${String(readObjDataByte04(driver, cand.unitId))}`)
            break
          }
        }
      }
      if (!otherBooster) {
        if (waitWpAndJump(driver, 4)) {
          const cand = exploreRoomsForObject(
            driver,
            4,
            (o) => {
              if (o.operateFn !== 2 || o.animMode !== 0) return false
              const st = readObjDataByte04(driver, o.unitId)
              return st >= 6 && st <= 15 && st !== 12
            },
            320,
          )
          if (cand) {
            walkToAndOperateObject(driver, cand, 220)
            const now = findObjectNear(driver, 4, (o) => o.unitId === cand.unitId)
            if (now && now.animMode !== 0) {
              otherBooster = cand
              notes.push(`overwrite-L4-st${String(readObjDataByte04(driver, cand.unitId))}`)
            }
          }
        }
      }
      if (!otherBooster) throw new Error('No reachable second booster shrine clicked to overwrite Skill Shrine')
      driver.stepFrames(10)
    },
  },

  // 3. B8: trap=8 chest (0x6FC89940 + 0x6FC8A4E0) + Health Shrine (2 -> 0x6FC898A0)
  {
    cellId: 'k9-t3-b8-trap8-health-shrine',
    batch: 'B8',
    title: 'A1 seed=12346: L3 trap=8 Chest (0x6FC89940, 0x6FC8A4E0) + L4 Health Shrine (0x6FC898A0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12346,
    maxFrames: 700,
    targetVas: ['0x6FC89940', '0x6FC8A4E0', '0x6FC898A0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 3)) throw new Error('Failed WP to L3')
      const trap8 = findObjectNear(driver, 3, (o) => o.operateFn === 4 && o.animMode === 0 && (readObjDataByte04(driver, o.unitId) & 0x7f) === 8)
      if (!trap8) throw new Error('trap=8 chest not found in L3 seed=12346')
      walkToAndOperateObject(driver, trap8, 220)
      driver.stepFrames(45)
      notes.push(`trap8=${String(trap8.classId)}`)

      if (!waitWpAndJump(driver, 4)) throw new Error('Failed WP to L4')
      const hpShrine = findShrineByType(driver, 4, 2)
      if (!hpShrine) throw new Error('Health Shrine (2) not found in L4 seed=12346')
      walkToAndOperateObject(driver, hpShrine, 220)
      driver.stepFrames(10)
      notes.push('health-shrine-2')
    },
  },

  // 4. B8: Healing Well + merc pet heal + Event 2 refill (0x6FC8CEE0, 0x6FC8A560, 0x6FC89DE0, 0x6FC89CA0)
  {
    cellId: 'k9-t3-b8-well-pet-refill',
    batch: 'B8',
    title: 'A1 seed=12346: Hire A1 Rogue merc -> L29 Healing Well (0x6FC8CEE0, 0x6FC8A560, 0x6FC89DE0) + 750f refill Event 2 (0x6FC89CA0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12346,
    maxFrames: 1400,
    targetVas: ['0x6FC8CEE0', '0x6FC8A560', '0x6FC89DE0', '0x6FC89CA0'],
    run: (driver, notes) => {
      // Hire Act 1 Rogue merc at Kashya (150) so pet heal callback 0x6FC89DE0 executes on Healing Well!
      const hireList: Array<{ nameId: number }> = []
      driver.adapter.onEvent((ev: ServerEvent) => {
        if (ev.type === 'Merc' && ev.kind === 'hireList' && ev.nameId !== undefined) {
          hireList.push({ nameId: ev.nameId })
        }
      })
      const kashya = walkToNpcAndOpen(driver, NPC_KASHYA)
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, kashya.unitId, 0))
      driver.stepFrames(6, () => hireList.length > 0)
      if (hireList.length === 0) throw new Error('Kashya did not send hire list')
      driver.sendC2S(encodeHireMercenary(kashya.unitId, hireList[0]!.nameId))
      driver.stepFrames(6)
      driver.sendC2S(encodeNpcCancel(kashya.unitId))
      driver.stepFrames(3)
      notes.push('hired-rogue-merc')

      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const well = findObjectNear(driver, 29, (o) => o.operateFn === 22)
      if (!well) throw new Error('Healing Well (opFn=22) not found in L29 seed=12346')
      walkToAndOperateObject(driver, well, 220)
      notes.push(`well-used@f${String(driver.frame)}`)

      // Wait ~800 frames near the well so Event 2 (0x6FC89CA0) fires to refill well charges!
      // Keep HP topped up while waiting in case any monster approaches.
      const waitEnd = Math.min(driver.maxFrames - 16, driver.frame + 800)
      while (driver.frame < waitEnd) {
        maintainHpMana(driver, 60, 20)
        driver.stepFrames(Math.min(20, waitEnd - driver.frame))
      }
      notes.push(`well-refill-waited@f${String(driver.frame)}`)
    },
  },

  // 5a. B8: Exploding Barrel Obj 11 in L29 (0x6FC8D740, 0x6FC8AD60) — direct 1-hop seed=12345 L29
  {
    cellId: 'k9-t3-b8-barrel-l29',
    batch: 'B8',
    title: 'A1 seed=12345 L29: Exploding Barrel Obj 11 (0x6FC8D740, 0x6FC8AD60)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 450,
    targetVas: ['0x6FC8D740', '0x6FC8AD60'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const barrel = findObjectNear(driver, 29, (o) => o.operateFn === 7 && o.animMode === 0)
      if (!barrel) throw new Error('Exploding Barrel (opFn=7) not found in L29 seed=12345')
      walkToAndOperateObject(driver, barrel, 220)
      driver.stepFrames(15)
      notes.push(`barrel=${String(barrel.classId)}`)
    },
  },

  // 5b. B8: Monster Shrine (20) in L4 (0x6FC8B8A0, 0x6FC8A440, 0x6FC44B70) — direct 1-hop seed=12368 L4
  {
    cellId: 'k9-t3-b8-shrine-monster',
    batch: 'B8',
    title: 'A1 seed=12368 L4: Monster Shrine (20) promoting nearest monster (0x6FC8B8A0, 0x6FC8A440, 0x6FC44B70)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12368,
    maxFrames: 450,
    targetVas: ['0x6FC8B8A0', '0x6FC8A440', '0x6FC44B70'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 4)) throw new Error('Failed WP to L4')
      const monShrine = findShrineByType(driver, 4, 20)
      if (!monShrine) throw new Error('Monster Shrine (20) not found in L4 seed=12368')
      walkToAndOperateObject(driver, monShrine, 220)
      driver.stepFrames(12)
      notes.push('monster-shrine-20')
    },
  },

  // 5c. B8: Refill Shrine (1) + 2401f Event 5 reset (0x6FC89C00, 0x6FC89D60) — direct 1-hop seed=12358 L5
  {
    cellId: 'k9-t3-b8-shrine-refill-reset',
    batch: 'B8',
    title: 'A1 seed=12358 L5: Refill Shrine (0x6FC89C00) + 2401f Event 5 reset (0x6FC89D60)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12358,
    maxFrames: 2800,
    targetVas: ['0x6FC89C00', '0x6FC89D60'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 5)) throw new Error('Failed WP to L5')
      const refillShrine = findShrineByType(driver, 5, 1)
      if (!refillShrine) throw new Error('Refill Shrine (1) not found in L5 seed=12358')
      walkToAndOperateObject(driver, refillShrine, 220)
      notes.push(`refill-shrine-1@f${String(driver.frame)}`)
      const waitEnd = Math.min(driver.maxFrames - 16, driver.frame + 2440)
      while (driver.frame < waitEnd) {
        maintainHpMana(driver, 60, 20)
        driver.stepFrames(Math.min(30, waitEnd - driver.frame))
      }
      notes.push(`shrine-reset-waited@f${String(driver.frame)}`)
    },
  },

  // 6a. B8: Stamina Shrine (14) + Exploding Shrine (21) + Stamina overwrite (0x6FC8AC30, 0x6FC8C580, 0x6FC8A900) — seed=12355 L6
  {
    cellId: 'k9-t3-b8-shrines-stamina-exploding',
    batch: 'B8',
    title: 'A1 seed=12355 L6: Stamina Shrine (0x6FC8AC30) + Exploding Shrine (0x6FC8C580) + overwrite Stamina (0x6FC8A900)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12355,
    maxFrames: 1100,
    targetVas: ['0x6FC8AC30', '0x6FC8C580', '0x6FC8A900'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      const stam = findShrineByType(driver, 6, 14)
      if (!stam) throw new Error('Stamina Shrine (14) not found in L6 seed=12355')
      walkToAndOperateObject(driver, stam, 220)
      notes.push('stamina-shrine-14')

      const expl = findShrineByType(driver, 6, 21)
      if (!expl) throw new Error('Exploding Shrine (21) not found in L6 seed=12355')
      walkToAndOperateObject(driver, expl, 220)
      driver.stepFrames(10)
      notes.push('exploding-shrine-21')

      // Overwrite Stamina Shrine with another booster shrine (6..15 != 14) -> 0x6FC8A900
      let foundOther = false
      for (const wp of [3, 4, 5, 27, 29, 32, 35]) {
        if (!waitWpAndJump(driver, wp)) continue
        const other = findBoosterShrineOtherThan(driver, wp, 14)
        if (other) {
          walkToAndOperateObject(driver, other, 220)
          notes.push(`overwrite-L${String(wp)}-st${String(readObjDataByte04(driver, other.unitId))}`)
          foundOther = true
          break
        }
      }
      if (!foundOther) throw new Error('No booster shrine found to overwrite Stamina Shrine')
      driver.stepFrames(10)
    },
  },

  // 6b. B8: Portal Shrine (17 -> 0x6FC8B9B0) — direct 1-hop seed=12362 L27
  {
    cellId: 'k9-t3-b8-shrine-portal',
    batch: 'B8',
    title: 'A1 seed=12362 L27: Portal Shrine (0x6FC8B9B0)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12362,
    maxFrames: 450,
    targetVas: ['0x6FC8B9B0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 27)) throw new Error('Failed WP to L27')
      const portal = findShrineByType(driver, 27, 17)
      if (!portal) throw new Error('Portal Shrine (17) not found in L27 seed=12362')
      walkToAndOperateObject(driver, portal, 220)
      driver.stepFrames(10)
      notes.push('portal-shrine-17')
    },
  },

  // 7..11. B8: Ultra-compact single-shrine cells (Combat, Exploding, Gem, Fire, Poison)
  {
    cellId: 'k9-t3-b8-shrine-combat',
    batch: 'B8',
    title: 'Hell A1 seed=12403 L29: Combat Shrine via Teleport (0x6FC8ACE0, 0x6FC89B00)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12403,
    maxFrames: 450,
    targetVas: ['0x6FC8ACE0', '0x6FC89B00'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const sh = findShrineByType(driver, 29, 7)
      if (!sh) throw new Error('Combat Shrine (7) not found in L29 seed=12403')
      walkToAndOperateObject(driver, sh, 240)
      const now = findObjectNear(driver, 29, (o) => o.unitId === sh.unitId)
      if (!now || now.animMode === 0) throw new Error(`Combat Shrine did not activate (dist=${chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, sh.x, sh.y)})`)
      driver.stepFrames(10)
      notes.push('combat-shrine-7')
    },
  },
  {
    cellId: 'k9-t3-b8-shrine-exploding',
    batch: 'B8',
    title: 'A1 seed=12355 L6: Exploding Shrine (0x6FC8C580)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12355,
    maxFrames: 450,
    targetVas: ['0x6FC8C580'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      const sh = findShrineByType(driver, 6, 21)
      if (!sh) throw new Error('Exploding Shrine (21) not found in L6 seed=12355')
      walkToAndOperateObject(driver, sh, 240)
      const now = findObjectNear(driver, 6, (o) => o.unitId === sh.unitId)
      if (!now || now.animMode === 0) throw new Error(`Exploding Shrine did not activate (dist=${chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, sh.x, sh.y)})`)
      driver.stepFrames(15)
      notes.push('exploding-shrine-21')
    },
  },
  {
    cellId: 'k9-t3-b8-shrine-gem',
    batch: 'B8',
    title: 'A1 seed=12348 L6: Gem Shrine with chipped ruby (0x6FC8B430)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12348,
    maxFrames: 450,
    targetVas: ['0x6FC8B430'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      const sh = findShrineByType(driver, 6, 18)
      if (!sh) throw new Error('Gem Shrine (18) not found in L6 seed=12348')
      walkToAndOperateObject(driver, sh, 220)
      driver.stepFrames(10)
      notes.push('gem-shrine-18')
    },
  },
  {
    cellId: 'k9-t3-b8-shrine-fire',
    batch: 'B8',
    title: 'A1 seed=12369: L3 Fire Shrine near living player/monsters (0x6FC8C900, 0x6FC89C60)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12369,
    maxFrames: 450,
    targetVas: ['0x6FC8C900', '0x6FC89C60'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 3)) throw new Error('Failed WP to L3')
      const sh = findShrineByType(driver, 3, 19)
      if (!sh) throw new Error('Fire Shrine (19) not found in L3 seed=12369')
      walkToAndOperateObject(driver, sh, 220)
      driver.stepFrames(15)
      notes.push('fire-shrine-19')
    },
  },
  {
    cellId: 'k9-t3-b8-shrine-poison',
    batch: 'B8',
    title: 'A1 seed=12427 L6: Poison Shrine (0x6FC8C200)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-a1-shrine-hunter.d2s',
    difficulty: 0,
    seed: 12427,
    maxFrames: 450,
    targetVas: ['0x6FC8C200'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 6)) throw new Error('Failed WP to L6')
      const sh = findShrineByType(driver, 6, 22)
      if (!sh) throw new Error('Poison Shrine (22) not found in L6 seed=12427')
      walkToAndOperateObject(driver, sh, 220)
      driver.stepFrames(15)
      notes.push('poison-shrine-22')
    },
  },

  // 12. B8: EVENT_AllocChunk (0x6FCAE420) — Necro Lv20 Bone Wall (Skill 78) 65-cast non-overlapping spiral in L3 (>600 simultaneous events -> chunk #2!)
  {
    cellId: 'k9-t3-b8-event-alloc-chunk',
    batch: 'B8',
    title: 'A1 L3 Necro Lv20 Bone Wall 65-cast non-overlapping spiral (>600 simultaneous events -> EVENT_AllocChunk 0x6FCAE420)',
    savePath: 'tests/fixtures/oracle/saves/t3/b8-necro-bonewall.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 750,
    targetVas: ['0x6FCAE420'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 3)) throw new Error('Failed WP to L3')
      driver.selectSkill('right', 78) // Bone Wall Lv20 (600f lifespan)
      const p0 = driver.observePlayer()
      const grid = readLoadedCollisionGrid(driver.adapter)
      const targets: { x: number; y: number }[] = []
      for (let ring = 3; ring <= 28 && targets.length < 72; ring += 3) {
        for (let deg = 0; deg < 360 && targets.length < 72; deg += Math.max(12, Math.round(160 / ring))) {
          const rad = (deg * Math.PI) / 180
          const x = Math.round(p0.x + Math.cos(rad) * ring)
          const y = Math.round(p0.y + Math.sin(rad) * ring)
          const msk = grid.getMask(x, y)
          if (msk !== null && (msk & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
            targets.push({ x, y })
          }
        }
      }
      let casts = 0
      for (let i = 0; i < targets.length && driver.frame < driver.maxFrames - 20; i++) {
        const p = driver.observePlayer()
        if (p.mana < 25) {
          const pot = readPlayerInventoryItems(driver.adapter).find(
            (it) => it.isInventory && (it.code.trim() === 'mp5' || it.code.trim() === 'rvl'),
          )
          if (pot) driver.sendC2S(encodeUseInventoryItem(pot.unitId, p.x, p.y))
        }
        driver.sendC2S(encodeRightSkillOnLocation(targets[i]!.x, targets[i]!.y))
        driver.stepFrames(8)
        casts++
      }
      driver.stepFrames(8)
      notes.push(`bonewall-casts=${String(casts)}@f${String(driver.frame)}`)
    },
  },

  // 13b. B6: Breakaway Door Obj 129 (0x6FC8D8F0) in L29 seed=12365 — Obj 129 loaded at WP (dist=52), direct Teleport!
  {
    cellId: 'k9-t3-b6-breakaway-l29',
    batch: 'B6',
    title: 'Hell A1 seed=12365 L29: Breakaway Door Obj 129 via direct Teleport (0x6FC8D8F0)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12365,
    maxFrames: 450,
    targetVas: ['0x6FC8D8F0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 29)) throw new Error('Failed WP to L29')
      const o129 = findObjectNear(driver, 29, (o) => o.classId === 129 || o.operateFn === 18)
      if (!o129) throw new Error('Breakaway Door Obj 129 not loaded at WP in L29 seed=12365')
      driver.selectSkill('right', SKILL_TELEPORT)
      for (let hop = 0; hop < 12 && driver.frame < driver.maxFrames - 40; hop++) {
        maintainHpMana(driver, 60, 25)
        const p = driver.observePlayer()
        if (chebyshevDist(p.x, p.y, o129.x, o129.y) <= 2) break
        const grid = readLoadedCollisionGrid(driver.adapter)
        let best: { x: number; y: number } | null = null
        let bestD = distSq(p.x, p.y, o129.x, o129.y)
        for (let dy = -24; dy <= 24; dy += 1) {
          for (let dx = -24; dx <= 24; dx += 1) {
            if (dx * dx + dy * dy > 576) continue
            const x = p.x + dx
            const y = p.y + dy
            const dd = distSq(x, y, o129.x, o129.y)
            if (dd >= bestD) continue
            const msk = grid.getMask(x, y)
            if (msk !== null && (msk & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
              bestD = dd
              best = { x, y }
            }
          }
        }
        if (!best) break
        driver.sendC2S(encodeRightSkillOnLocation(best.x, best.y))
        driver.stepFrames(10)
      }
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, o129.unitId))
      driver.stepFrames(15)
      const after = findObjectNear(driver, 29, (o) => o.unitId === o129.unitId)
      if (!after || after.animMode === 0) {
        const p = driver.observePlayer()
        throw new Error(`Obj 129 did not open (animMode=${String(after?.animMode)} p=(${p.x},${p.y}) door=(${o129.x},${o129.y}))`)
      }
      notes.push(`breakaway-door-129-mode=${String(after.animMode)}`)
    },
  },

  // 17. B7: Act 5 Glacial Trail Evil Urn Obj 466 (0x6FC8EDB0) — seed=12347 L113 -> L115
  {
    cellId: 'k9-t3-b7-a5-evil-urn',
    batch: 'B7',
    title: 'Hell A5 seed=12347 L113->L115: Glacial Trail Evil Urn Obj 466 (0x6FC8EDB0)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12347,
    maxFrames: 550,
    targetVas: ['0x6FC8EDB0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 113)) throw new Error('Failed WP to L113')
      if (!waitWpAndJump(driver, 115)) throw new Error('Failed WP to L115')
      const urn = findObjectNear(driver, 115, (o) => o.classId === 466 || o.operateFn === 68)
      if (!urn) throw new Error('Evil Urn Obj 466 not found in L115 seed=12347')
      walkToAndOperateObject(driver, urn, 220)
      const after = findObjectNear(driver, 115, (o) => o.unitId === urn.unitId)
      if (!after || after.animMode === 0) throw new Error(`Evil Urn did not activate (dist=${chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, urn.x, urn.y)})`)
      driver.stepFrames(15)
      notes.push(`evil-urn-466-mode=${String(after.animMode)}`)
    },
  },

  // 17b. B7: Act 4 City of the Damned Fissure Obj 399 (InitFn 58 0x6FC53680 + ObjEv[8] 0x6FC8E4E0) — seed=12358 L106 LvlPrest 823!
  {
    cellId: 'k9-t3-b7-a4-fissure',
    batch: 'B7',
    title: 'Hell A4 seed=12358 L106: City of the Damned Fissure Obj 399 (InitFn 58 0x6FC53680 + ObjEv[8] 0x6FC8E4E0)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12358,
    maxFrames: 700,
    targetVas: ['0x6FC53680', '0x6FC8E4E0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 106)) throw new Error('Failed WP to L106')
      const r823 = readGeneratedLevelRooms(driver.adapter, 106).find((r) => r.levelPresetId === 823)
      if (!r823) throw new Error('LvlPrest 823 not found in L106 seed=12358')
      const tx = r823.subX + (r823.subW >> 1)
      const ty = r823.subY + (r823.subH >> 1)
      driver.selectSkill('right', SKILL_TELEPORT)
      for (let hop = 0; hop < 18 && driver.frame < driver.maxFrames - 320; hop++) {
        maintainHpMana(driver, 65, 25)
        const p = driver.observePlayer()
        if (Math.hypot(tx - p.x, ty - p.y) <= 18) break
        const grid = readLoadedCollisionGrid(driver.adapter)
        let best: { x: number; y: number } | null = null
        let bestD = distSq(p.x, p.y, tx, ty)
        for (let dy = -24; dy <= 24; dy += 2) {
          for (let dx = -24; dx <= 24; dx += 2) {
            if (dx * dx + dy * dy > 576) continue
            const x = p.x + dx
            const y = p.y + dy
            const dd = distSq(x, y, tx, ty)
            if (dd >= bestD) continue
            const msk = grid.getMask(x, y)
            if (msk !== null && (msk & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
              bestD = dd
              best = { x, y }
            }
          }
        }
        if (!best) break
        driver.sendC2S(encodeRightSkillOnLocation(best.x, best.y))
        driver.stepFrames(10)
      }
      const o399 = findObjectNear(driver, 106, (o) => o.classId === 399)
      if (!o399) throw new Error('Obj 399 Fissure not loaded in L106 seed=12358')
      notes.push(`obj399-loaded@f${String(driver.frame)}`)
      const waitEnd = Math.min(driver.maxFrames - 12, driver.frame + 290)
      while (driver.frame < waitEnd && driver.observePlayer().hp > 0) {
        maintainHpMana(driver, 65, 25)
        driver.stepFrames(Math.min(18, waitEnd - driver.frame))
      }
      notes.push(`obj399-waited@f${String(driver.frame)}`)
    },
  },

  // 18b. B6: Act 3 Ruined Temple L94 Giant Spider (126:arach5) chipped <55% HP -> SpiderLay trail 143->146 (0x6FC5CDD0, 0x6FC5EC10)
  {
    cellId: 'k9-t3-b6-a3-spider',
    batch: 'B6',
    title: 'Hell A3 L80->L94 Ruined Temple: 126:arach5 SpiderLay trail + web hit (0x6FC5CDD0, 0x6FC5EC10)',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    difficulty: 2,
    seed: 12345,
    maxFrames: 1600,
    targetVas: ['0x6FC5CDD0', '0x6FC5EC10'],
    run: (driver, notes) => {
      if (!driver.useWaypoint(80, { maxFrames: 200 }) || driver.currentAreaId !== 80) throw new Error('Failed WP to L80')
      driver.stepFrames(3)
      const r94 = readGeneratedLevelRooms(driver.adapter, 80).find((r) => r.warps.some((w) => w.destLevelId === 94))
      if (!r94) throw new Error('L94 Ruined Temple warp room not found in L80')
      driver.walkTo(r94.subX + (r94.subW >> 1), r94.subY + (r94.subH >> 1), { arrivalRadius: 6, maxFrames: 320 })
      if (!driver.enterWarp({ destLevelId: 94 }, { maxFrames: 160 }) || driver.observePlayer().areaId !== 94) {
        throw new Error(`Failed to enter L94 Ruined Temple (area=L${String(driver.currentAreaId)})`)
      }
      notes.push(`entered-L94@f${String(driver.frame)}`)
      for (const r of readGeneratedLevelRooms(driver.adapter, 94)) {
        if (readActiveUnits(driver.adapter).monsters.some((m) => m.levelId === 94 && !m.isDead && m.classId === 126)) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), { arrivalRadius: 8, allowOpenDoors: true, maxFrames: 100 })
      }
      const sp = readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 94 && !m.isDead && m.classId === 126)
      if (!sp) throw new Error('No 126:arach5 found in L94 Ruined Temple')
      driver.selectSkill('right', SKILL_TELEPORT)
      for (let hop = 0; hop < 8 && driver.frame < driver.maxFrames - 300; hop++) {
        const p = driver.observePlayer()
        if (Math.hypot(sp.x - p.x, sp.y - p.y) <= 12) break
        const grid = readLoadedCollisionGrid(driver.adapter)
        let best: { x: number; y: number } | null = null
        let bestD = distSq(p.x, p.y, sp.x, sp.y)
        for (let dy = -22; dy <= 22; dy += 2) {
          for (let dx = -22; dx <= 22; dx += 2) {
            if (dx * dx + dy * dy > 484) continue
            const x = p.x + dx
            const y = p.y + dy
            const dd = distSq(x, y, sp.x, sp.y)
            if (dd >= bestD || dd < 64) continue
            const msk = grid.getMask(x, y)
            if (msk !== null && (msk & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
              bestD = dd
              best = { x, y }
            }
          }
        }
        if (!best) break
        driver.sendC2S(encodeRightSkillOnLocation(best.x, best.y))
        driver.stepFrames(10)
      }
      const heal = () => {
        const p = driver.observePlayer()
        if (p.hp > 0 && p.hp < p.maxHp * 0.8) {
          const pot = readPlayerInventoryItems(driver.adapter).find(
            (it) => it.isInventory && (it.code.trim() === 'rvl' || it.code.trim() === 'hp5'),
          )
          if (pot) driver.sendC2S(encodeUseInventoryItem(pot.unitId, p.x, p.y))
        }
      }
      // Chip 126:arach5 below 55% HP with Frozen Orb (64) so AI 0x6FCA0B00 casts SpiderLay (173) & flees!
      driver.selectSkill('right', 64)
      for (let s = 0; s < 10 && driver.frame < driver.maxFrames - 220; s++) {
        heal()
        const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === sp.unitId && !m.isDead)
        if (!cur || cur.hp * 100 < cur.maxHp * 55) break
        driver.sendC2S(encodeRightSkillOnLocation(cur.x, cur.y))
        driver.stepFrames(28)
      }
      // Close in & chase arach5 onto its spidergoo web trail (0x6FC5CDD0 -> 0x6FC5EC10)!
      for (let step = 0; step < 30 && driver.frame < 1520; step++) {
        heal()
        const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === sp.unitId && !m.isDead)
        if (!cur) break
        const ox = cur.x
        const oy = cur.y
        driver.walkTo(ox, oy, { arrivalRadius: 1, allowOpenDoors: true, maxFrames: 20 })
        driver.stepFrames(10)
      }
      notes.push(`spider-126@f${String(driver.frame)}`)
    },
  },

  // 20. B9: Act 1 Q3 Search for Cain -> open Gibbet + click Tristram Cain 0x92 (0x6FC80390)
  {
    cellId: 'k9-t3-b9-a1-cain-rescue',
    batch: 'B9',
    title: 'A1Q3 Search for Cain: L5 Tree -> Akara 0x70 -> L4 Cairn Stones -> L38 Gibbet + click Tristram Cain 0x92 (0x6FC80390)',
    savePath: 'tests/fixtures/oracle/saves/k7/k7-a1-wp-stony-darkwood.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 4200,
    targetVas: ['0x6FC80390'],
    run: (driver, notes) => {
      // 1) WP L5 -> Tree of Inifuss (LvlPrest 161 / Obj 30) -> pickup 'bks' -> WP L1 -> Akara 0x70
      if (!driver.useWaypoint(5, { maxFrames: 300 })) throw new Error('Failed WP to L5')
      const treeRoom = readGeneratedLevelRooms(driver.adapter, 5).find(
        (r) => r.levelPresetId === 161 || r.presets.some((p) => p.unitType === 2 && p.classId === 30),
      )
      if (!treeRoom) throw new Error('Tree of Inifuss room not found in L5')
      driver.walkTo(treeRoom.subX + (treeRoom.subW >> 1), treeRoom.subY + (treeRoom.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 53,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 5 && o.classId === 30),
      })
      const tree = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 5 && o.classId === 30)
      if (!tree) throw new Error('Tree of Inifuss Obj 30 not found in L5')
      driver.selectSkill('right', 53)
      for (let k = 0; k < 20; k++) {
        const host = readActiveUnits(driver.adapter).monsters.find(
          (m) => m.levelId === 5 && !m.isDead && m.isHostile && m.isKillable && distSq(tree.x, tree.y, m.x, m.y) <= 18 * 18,
        )
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(16)
      }
      driver.operateObject({ unitId: tree.unitId }, { maxFrames: 140 })
      driver.stepFrames(25, () => readActiveUnits(driver.adapter).groundItems.some((g) => g.code.trim() === 'bks'))
      driver.pickupGroundItem('bks', { maxFrames: 180 })
      driver.useWaypoint(1, { maxFrames: 450 })
      if (driver.currentAreaId !== 1) {
        const tp = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'))
        if (tp) {
          const p = driver.observePlayer()
          driver.sendC2S(encodeUseInventoryItem(tp.unitId, p.x, p.y))
          driver.stepFrames(16)
          const tpObj = findObjectNear(driver, 5, (o) => o.classId === 59)
          if (tpObj) driver.enterPortal(tpObj.unitId, { maxFrames: 180 })
        }
      }
      driver.talkToNpc(NPC_AKARA, { scrollIds: [0x70], maxFrames: 320 })
      notes.push(`akara-decoded@f${String(driver.frame)}`)

      // 2) WP L4 -> Cairn Stones (17..21) -> enter Tristram Red Portal (L38)
      if (!driver.useWaypoint(4, { maxFrames: 320 })) throw new Error('Failed WP to L4')
      const stoneRoom = readGeneratedLevelRooms(driver.adapter, 4).find(
        (r) => r.levelPresetId === 160 || r.presets.some((p) => p.unitType === 2 && p.classId >= 17 && p.classId <= 21),
      )
      if (!stoneRoom) throw new Error('Cairn Stones room not found in L4')
      driver.walkTo(stoneRoom.subX + (stoneRoom.subW >> 1), stoneRoom.subY + (stoneRoom.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 53,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 4 && o.classId >= 17 && o.classId <= 21),
      })
      driver.selectSkill('right', 53)
      for (let k = 0; k < 25; k++) {
        const host = readActiveUnits(driver.adapter).monsters.find(
          (m) => m.levelId === 4 && !m.isDead && m.isHostile && m.isKillable && distSq(stoneRoom.subX + 10, stoneRoom.subY + 10, m.x, m.y) <= 22 * 22,
        )
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(16)
      }
      for (let round = 0; round < 5; round++) {
        if (readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 4 && o.portalDestLevelId === 38)) break
        const unlit = readActiveUnits(driver.adapter).objects.filter(
          (o) => o.levelId === 4 && o.classId >= 17 && o.classId <= 21 && o.animMode === 0,
        )
        if (unlit.length === 0) break
        for (const st of unlit) driver.operateObject({ unitId: st.unitId }, { maxFrames: 80 })
      }
      driver.stepFrames(220, () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 4 && o.portalDestLevelId === 38))
      const portal = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 4 && o.portalDestLevelId === 38)
      if (!portal || !driver.enterPortal(portal.unitId, { maxFrames: 200 }) || driver.currentAreaId !== 38) {
        throw new Error(`Failed to enter L38 Tristram (area=L${String(driver.currentAreaId)})`)
      }
      notes.push(`entered-L38@f${String(driver.frame)}`)

      // 3) Clear around Gibbet (Obj 26), open Gibbet, immediately click Tristram Cain 0x92 (146) -> 0x6FC80390!
      const gibRoom = readGeneratedLevelRooms(driver.adapter, 38).find((r) => r.presets.some((p) => p.unitType === 2 && p.classId === 26))
      if (gibRoom) {
        const gp = gibRoom.presets.find((p) => p.unitType === 2 && p.classId === 26)!
        driver.walkTo(gp.x, gp.y, { arrivalRadius: 6, maxFrames: 500, engageBlockingMonsters: true, primarySkillId: 53 })
        driver.selectSkill('right', 53)
        for (let k = 0; k < 25; k++) {
          const host = readActiveUnits(driver.adapter).monsters.find(
            (m) => m.levelId === 38 && !m.isDead && m.isHostile && m.isKillable && distSq(gp.x, gp.y, m.x, m.y) <= 22 * 22,
          )
          if (!host) break
          driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
          driver.stepFrames(16)
        }
      }
      const gib = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 38 && o.classId === 26)
      if (!gib) throw new Error('Cain Gibbet Obj 26 not found in L38')
      driver.operateObject({ unitId: gib.unitId }, { maxFrames: 100 })
      driver.stepFrames(
        45,
        () =>
          readActiveUnits(driver.adapter).npcs.some((n) => n.levelId === 38 && n.classId === 146) ||
          readActiveUnits(driver.adapter).monsters.some((m) => m.levelId === 38 && m.classId === 146),
      )
      const cain38 =
        readActiveUnits(driver.adapter).npcs.find((n) => n.levelId === 38 && n.classId === 146) ??
        readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 38 && m.classId === 146)
      if (!cain38) throw new Error('Tristram Cain (146) did not spawn after opening Gibbet')
      driver.walkTo(cain38.x, cain38.y, { arrivalRadius: 2, maxFrames: 30 })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, cain38.unitId))
      driver.stepFrames(6)
      driver.sendC2S(encodeNpcCancel(cain38.unitId))
      driver.stepFrames(10)
      notes.push(`clicked-tristram-cain-146@f${String(driver.frame)}`)
    },
  },

  // 21. B9: Act 1 Q4 Forgotten Tower -> Akara 0x8d (0x6FC801B0) + leave L1 (0x6FC802A0)
  {
    cellId: 'k9-t3-b9-a1-countess-leave',
    batch: 'B9',
    title: 'A1Q4 Forgotten Tower: kill Countess -> TP L1 -> Akara 0x8d (0x6FC801B0) + exit L1 (0x6FC802A0)',
    savePath: 'tests/fixtures/oracle/saves/k7/k7-a1-wp-blackmarsh.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 5400,
    targetVas: ['0x6FC801B0', '0x6FC802A0'],
    run: (driver, notes) => {
      const summary = runAct1CatalogGoal(driver, {
        cellId: 'k9-t3-b9-a1-countess-leave',
        group: 'G4',
        title: 'A1Q4 Countess + Akara 0x8d + leave L1',
        prereqSave: 'tests/fixtures/oracle/saves/k7/k7-a1-wp-blackmarsh.d2s',
        seed: 12345,
        difficulty: 0,
        maxFrames: 4500,
        goal: 'quest-a1q4-forgotten-tower',
        targetLevels: [6, 20, 21, 22, 23, 24, 25],
        expectedMonsters: [21, 38, 45, 55, 162],
        expectedSkills: [47, 53, 64],
        expectedQuestMilestones: [],
        params: {
          startWaypointAreaId: 6,
          primarySkillId: 53,
          readMoldyTome: true,
        },
      })
      notes.push(`countess-endL=${String(summary.finalAreaId)}@f${String(driver.frame)}`)
      driver.stepFrames(40)
      // Return to L1 via TP scroll -> talk to Akara 0x8d (hits 0x6FC801B0!) -> exit L1 via WP to L6 (hits 0x6FC802A0!)
      if (driver.currentAreaId !== 1) {
        const tp = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'))
        if (tp) {
          const p = driver.observePlayer()
          driver.sendC2S(encodeUseInventoryItem(tp.unitId, p.x, p.y))
          driver.stepFrames(15)
          const tpObj = findObjectNear(driver, driver.currentAreaId, (o) => o.classId === 59)
          if (tpObj) driver.enterPortal(tpObj.unitId, { maxFrames: 160 })
        }
      }
      if (driver.currentAreaId === 1) {
        driver.talkToNpc(NPC_AKARA, { scrollIds: [0x8d], maxFrames: 260 })
        driver.stepFrames(8)
        notes.push(`akara-0x8d@f${String(driver.frame)}`)
        const wpObj = findObjectNear(driver, 1, (o) => o.classId === 119)
        if (wpObj) {
          driver.walkTo(wpObj.x, wpObj.y, { arrivalRadius: 4, maxFrames: 280 })
        }
        driver.useWaypoint(6, { maxFrames: 260 })
        notes.push(`left-L1-to-L${String(driver.currentAreaId)}@f${String(driver.frame)}`)
      }
    },
  },

  // 27. B10: Act 5 L1 -> L109 Harrogath Obj 459 (0x1CB) Event 7 Nihlathak Portal Spawn (0x6FC7E790)
  {
    cellId: 'k9-t3-b10-a5-obj459-portal',
    batch: 'B10',
    title: 'A5Q4 Betrayal of Harrogath: WP L1 -> L109 Harrogath Obj 459 Event 7 Nihlathak Portal (0x6FC7E790)',
    savePath: 'tests/fixtures/oracle/saves/t3/b10-a5-obj459-from-a1.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 550,
    targetVas: ['0x6FC7E790'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 109, 180)) throw new Error('Failed WP to L109')
      driver.walkTo(5107, 5114, { arrivalRadius: 5, maxFrames: 220 })
      driver.stepFrames(35)
      notes.push(`obj459-portal@f${String(driver.frame)}`)
    },
  },

  // 24. B7: Act 5 L129 Worldstone Keep 2 — 545:baaltaunt AFK at EVEN x (12702) -> BaalTauntControl (0x6FC61C30) + Lightning (0x6FC5BED0)
  {
    cellId: 'k9-t3-b7-a5-baaltaunt-lightning',
    batch: 'B7',
    title: 'A5 L129 Worldstone Keep 2: 545:baaltaunt AFK at EVEN x -> SrvDo34 (0x6FC61C30) + Lightning SrvHit58 (0x6FC5BED0)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-baal-ready.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 1650,
    targetVas: ['0x6FC61C30', '0x6FC5BED0'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 129, 320)) throw new Error('Failed WP to L129')
      const upRoom = readGeneratedLevelRooms(driver.adapter, 129).find((r) => r.warps.some((w) => w.destLevelId === 128))
      if (!upRoom) throw new Error('Warp 81 room (dest 128) not found in L129')
      driver.walkTo(upRoom.subX + (upRoom.subW >> 1), upRoom.subY + (upRoom.subH >> 1), {
        arrivalRadius: 8,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 53,
        stopWhen: () => readActiveUnits(driver.adapter).monsters.some((m) => m.levelId === 129 && m.classId === 545),
      })
      const bt = readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 129 && m.classId === 545)
      if (!bt) throw new Error('545:baaltaunt not found in L129')
      driver.selectSkill('right', 64)
      for (let k = 0; k < 25 && driver.frame < 1100; k++) {
        const host = readActiveUnits(driver.adapter)
          .monsters.filter((m) => m.levelId === 129 && !m.isDead && m.isHostile && m.isKillable && distSq(bt.x, bt.y, m.x, m.y) <= 28 * 28)
          .sort((a, b) => distSq(driver.observePlayer().x, driver.observePlayer().y, a.x, a.y) - distSq(driver.observePlayer().x, driver.observePlayer().y, b.x, b.y))[0]
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(26)
      }
      maintainHpMana(driver, 95, 30)
      driver.walkTo(bt.x, bt.y, { arrivalRadius: 5, maxFrames: 120 })
      const p = driver.observePlayer()
      if ((p.x & 1) !== 0) {
        driver.walkTo(p.x + 1, p.y, { arrivalRadius: 0, maxFrames: 30 })
      }
      notes.push(`baaltaunt-even-x=${String(driver.observePlayer().x)}@f${String(driver.frame)}`)
      const hp0 = driver.observePlayer().hp
      driver.stepFrames(450, () => driver.observePlayer().hp < hp0 * 0.5)
      driver.stepFrames(15)
      notes.push(`baaltaunt-end-hp=${String(driver.observePlayer().hp)}@f${String(driver.frame)}`)
    },
  },

  // 25. B7: Act 5 L129 Worldstone Keep 2 — 545:baaltaunt AFK at ODD x (12701) -> BaalTauntControl (0x6FC61C30) + Poison Ring (0x6FC5D800)
  {
    cellId: 'k9-t3-b7-a5-baaltaunt-poison',
    batch: 'B7',
    title: 'A5 L129 Worldstone Keep 2: 545:baaltaunt AFK at ODD x -> SrvDo34 (0x6FC61C30) + Poison Ring SrvHit59 (0x6FC5D800)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-baal-ready.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 1650,
    targetVas: ['0x6FC61C30', '0x6FC5D800'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 129, 320)) throw new Error('Failed WP to L129')
      const upRoom = readGeneratedLevelRooms(driver.adapter, 129).find((r) => r.warps.some((w) => w.destLevelId === 128))
      if (!upRoom) throw new Error('Warp 81 room (dest 128) not found in L129')
      driver.walkTo(upRoom.subX + (upRoom.subW >> 1), upRoom.subY + (upRoom.subH >> 1), {
        arrivalRadius: 8,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 53,
        stopWhen: () => readActiveUnits(driver.adapter).monsters.some((m) => m.levelId === 129 && m.classId === 545),
      })
      const bt = readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 129 && m.classId === 545)
      if (!bt) throw new Error('545:baaltaunt not found in L129')
      driver.selectSkill('right', 64)
      for (let k = 0; k < 25 && driver.frame < 1100; k++) {
        const host = readActiveUnits(driver.adapter)
          .monsters.filter((m) => m.levelId === 129 && !m.isDead && m.isHostile && m.isKillable && distSq(bt.x, bt.y, m.x, m.y) <= 28 * 28)
          .sort((a, b) => distSq(driver.observePlayer().x, driver.observePlayer().y, a.x, a.y) - distSq(driver.observePlayer().x, driver.observePlayer().y, b.x, b.y))[0]
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(26)
      }
      maintainHpMana(driver, 95, 30)
      driver.walkTo(bt.x - 1, bt.y + 1, { arrivalRadius: 0, maxFrames: 120 })
      notes.push(`baaltaunt-odd-x=${String(driver.observePlayer().x)}@f${String(driver.frame)}`)
      const hp0 = driver.observePlayer().hp
      driver.stepFrames(450, () => driver.observePlayer().hp < hp0 * 0.5)
      driver.stepFrames(15)
      notes.push(`baaltaunt-end-hp=${String(driver.observePlayer().hp)}@f${String(driver.frame)}`)
    },
  },

  // 26. B7: Act 5 Q6 Baal Endgame — Worldstone Chamber Baal Clone + Reinit + baalfx expire (0x6FCD6CE0, 0x6FCD78A0, 0x6FC5BBB0)
  {
    cellId: 'k9-t3-b7-a5-baal-clone',
    batch: 'B7',
    title: 'A5Q6 Eve of Destruction: L131 5 waves -> L132 Baal Clone + AI Reinit + baalfx expire (0x6FCD6CE0, 0x6FCD78A0, 0x6FC5BBB0)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-baal-ready.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 20000,
    targetVas: ['0x6FCD6CE0', '0x6FCD78A0', '0x6FC5BBB0'],
    run: (driver, notes) => {
      const summary = runAct5A5G5CatalogGoal(driver, {
        cellId: 'k9-t3-b7-a5-baal-clone',
        group: 'A5G5',
        title: 'A5Q6 Baal Clone + AI Reinit',
        prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-baal-ready.d2s',
        seed: 12345,
        difficulty: 0,
        maxFrames: 19500,
        goal: 'quest-a5q6-eve-of-destruction',
        targetLevels: [131, 132],
        expectedMonsters: [62, 105, 476, 510, 543, 544, 557, 558, 562, 571],
        expectedSkills: [42, 47, 53, 64],
        expectedQuestMilestones: [],
        params: {
          startWaypointAreaId: 129,
          primarySkillId: 53,
          travelToNextAct: false,
        },
      })
      // Stay in L132 for 150 frames so baalfx control (#625) expires -> SrvHit57 (0x6FC5BBB0)!
      driver.stepFrames(150)
      notes.push(`baal-endL=${String(summary.finalAreaId)}@f${String(driver.frame)}`)
    },
  },

  // 23. B10: Act 5 Q3 Prison of Ice (walk L109 to spawn Nihlathak 514 / Obj 461 -> run A5Q3 Prison of Ice -> 0x6FC7DD00, 0x6FC7DEF0, 0x6FC7DDF0)
  {
    cellId: 'k9-t3-b10-a5-anya-thaw',
    batch: 'B10',
    title: 'A5Q3 Prison of Ice: spawn Nihlathak 514/Obj 461 in L109 -> L113/L114 thaw Frozen Anya + Malah 0x4EA4 (0x6FC7DD00, 0x6FC7DEF0, 0x6FC7DDF0)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-crystalline-glacial.d2s',
    difficulty: 0,
    seed: 10044,
    maxFrames: 3400,
    targetVas: ['0x6FC7DD00', '0x6FC7DEF0', '0x6FC7DDF0'],
    run: (driver, notes) => {
      // Walk to Anya/Nihlathak corner in Harrogath so Obj 459 (5107,5114), Obj 461 (5076,5126) & Nihlathak (514) spawn BEFORE entering L113!
      driver.walkTo(5107, 5114, { arrivalRadius: 6, maxFrames: 180 })
      driver.walkTo(5068, 5114, { arrivalRadius: 6, maxFrames: 180 })
      notes.push(`l109-nihl-ready@f${String(driver.frame)}`)
      const summary = runAct5CatalogGoal(driver, {
        cellId: 'k9-t3-b10-a5-anya-thaw',
        group: 'A5G2',
        title: 'A5Q3 Prison of Ice + Nihlathak cleanup',
        prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-crystalline-glacial.d2s',
        seed: 10044,
        difficulty: 0,
        maxFrames: 2900,
        goal: 'quest-a5q3-prison-of-ice',
        targetLevels: [113, 114],
        expectedMonsters: [436, 447, 473, 501, 506],
        expectedSkills: [47, 53, 64],
        expectedQuestMilestones: [],
        params: {
          startWaypointAreaId: 113,
          primarySkillId: 64,
          claimReward: true,
        },
      })
      notes.push(`a5q3-endL=${String(summary.finalAreaId)}@f${String(driver.frame)}`)
    },
  },

  // 22. B10: Act 5 Q5 Rite of Passage complete -> operate spawned Obj 561 (0x6FC78DA0)!
  {
    cellId: 'k9-t3-b10-a5-ancients-obj561',
    batch: 'B10',
    title: 'A5Q5 Rite of Passage: defeat Ancients on L120 + operate spawned Obj 561 (0x6FC78DA0)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 12500,
    targetVas: ['0x6FC78DA0'],
    run: (driver, notes) => {
      const summary = runAct5A5G4CatalogGoal(driver, {
        cellId: 'k9-t3-b10-a5-ancients-obj561',
        group: 'A5G4',
        title: 'A5Q5 Rite of Passage + Obj 561',
        prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s',
        seed: 12345,
        difficulty: 0,
        maxFrames: 12000,
        goal: 'quest-a5q5-rite-of-passage',
        targetLevels: [120],
        expectedMonsters: [540, 541, 542],
        expectedSkills: [42, 47, 53, 64],
        expectedQuestMilestones: [],
      })
      notes.push(`a5q5-endL=${String(summary.finalAreaId)}@f${String(driver.frame)}:${summary.notes.slice(-2).join(',')}`)
      if (driver.currentAreaId === 120) {
        const obj561 = findObjectNear(driver, 120, (o) => o.classId === 561 || o.operateFn === 69)
        if (obj561) {
          walkToAndOperateObject(driver, obj561, 220)
          driver.stepFrames(10)
          notes.push(`operated-obj561=${String(obj561.unitId)}`)
        } else {
          notes.push('obj561-not-found')
        }
      }
    },
  },

  // 19. B10: Harrogath Obj 459 Event 7 (0x6FC7E790) + L120 Arreat Summit Statues 474/475/476 (0x6FC79B00, 0x6FC79AB0, 0x6FC79A60) + Obj 564 (0x6FC7D690) + L120->L118 warp (0x6FC76600)
  {
    cellId: 'k9-t3-b10-a5-summit-statues-nihl',
    batch: 'B10',
    title: 'A5 seed=12357: L109 Obj 459 Event 7 (0x6FC7E790) + L120 Statues 474/475/476 (0x6FC79B00/AB0/A60) + Obj 564 (0x6FC7D690) + L120->L118 warp (0x6FC76600)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-ancients-rite.d2s',
    difficulty: 0,
    seed: 12357,
    maxFrames: 1800,
    targetVas: ['0x6FC7E790', '0x6FC79B00', '0x6FC79AB0', '0x6FC79A60', '0x6FC7D690', '0x6FC76600'],
    run: (driver, notes) => {
      // 1) Walk to Anya's corner in Harrogath (5100, 5130) to load Obj 459 (0x1CB) -> schedules Event 7 (+12f) -> 0x6FC7E790!
      driver.walkTo(5100, 5130, { arrivalRadius: 5, maxFrames: 220 })
      driver.stepFrames(20)
      notes.push('visited-anya-corner-obj459')

      // 2) Jump to L118 Ancients' Way and enter L120 Arreat Summit (fast corridor seed=12357)
      if (!waitWpAndJump(driver, 118)) throw new Error('Failed WP to L118')
      const warp120Room = readGeneratedLevelRooms(driver.adapter, 118).find((r) => r.warps.some((w) => w.destLevelId === 120))
      if (!warp120Room) throw new Error('L120 warp room not found in L118')
      moveToTarget(driver, 118, { x: warp120Room.subX + (warp120Room.subW >> 1), y: warp120Room.subY + (warp120Room.subH >> 1) }, {
        arrivalRadius: 6,
        maxFrames: 500,
      })
      if (!driver.enterWarp({ destLevelId: 120 }, { maxFrames: 180 }) || driver.currentAreaId !== 120) {
        throw new Error(`Failed to enter L120 Arreat Summit (area=L${String(driver.currentAreaId)})`)
      }
      notes.push(`entered-L120@f${String(driver.frame)}`)

      // 3) Click Obj 564 (Glacial Caves exit/door on L120 -> 0x6FC7D690) + Ancient Statues 474, 475, 476 (0x6FC79B00, 0x6FC79AB0, 0x6FC79A60)
      const rooms120 = readGeneratedLevelRooms(driver.adapter, 120)
      const centre120 = rooms120.length > 0
        ? {
            x: Math.round(rooms120.reduce((s, r) => s + r.subX + (r.subW >> 1), 0) / rooms120.length),
            y: Math.round(rooms120.reduce((s, r) => s + r.subY + (r.subH >> 1), 0) / rooms120.length),
          }
        : driver.observePlayer()
      // Walk to summit centre so all statues + Obj 564 load
      moveToTarget(driver, 120, centre120, { arrivalRadius: 8, maxFrames: 300 })

      for (const cid of [474, 475, 476, 564]) {
        let obj = findObjectNear(driver, 120, (o) => o.classId === cid)
        if (!obj) {
          const preset = rooms120.flatMap((r) => r.presets).find((p) => p.unitType === 2 && p.classId === cid)
          if (preset) {
            moveToTarget(driver, 120, { x: preset.x, y: preset.y }, {
              arrivalRadius: 6,
              maxFrames: 240,
              stopWhen: () => findObjectNear(driver, 120, (o) => o.classId === cid) !== undefined,
            })
            obj = findObjectNear(driver, 120, (o) => o.classId === cid)
          }
        }
        if (obj) {
          walkToAndOperateObject(driver, obj, 180)
          notes.push(`op-${String(cid)}`)
        } else {
          notes.push(`miss-${String(cid)}`)
        }
      }

      // 4) Walk back to L120 -> L118 warp tile and take it -> triggers QUESTS_CheckLevelTransitionBlocked -> 0x6FC76600!
      const warp118Room = rooms120.find((r) => r.warps.some((w) => w.destLevelId === 118))
      if (warp118Room) {
        moveToTarget(driver, 120, { x: warp118Room.subX + (warp118Room.subW >> 1), y: warp118Room.subY + (warp118Room.subH >> 1) }, {
          arrivalRadius: 6,
          maxFrames: 260,
        })
      }
      driver.enterWarp({ destLevelId: 118 }, { maxFrames: 180 })
      driver.stepFrames(8)
      notes.push(`after-warp-L${String(driver.currentAreaId)}`)
    },
  },

  // 14. B6: Act 2 Lut Gholein Sewer Trapdoor Obj 74 (0x6FC8BCB0)
  {
    cellId: 'k9-t3-b6-trapdoor',
    batch: 'B6',
    title: 'A2 L40 Lut Gholein Sewer Trapdoor Obj 74 (0x6FC8BCB0)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8a-a2-fresh.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 700,
    targetVas: ['0x6FC8BCB0'],
    run: (driver, notes) => {
      const trapdoor = exploreRoomsForObject(driver, 40, (o) => o.operateFn === 16 || o.classId === 74, 500)
      if (!trapdoor) throw new Error('Sewer Trapdoor Obj 74 (opFn=16) not found in L40 Lut Gholein')
      walkToAndOperateObject(driver, trapdoor, 200)
      driver.stepFrames(15)
      notes.push(`trapdoor=${String(trapdoor.classId)}@area=${String(driver.currentAreaId)}`)
    },
  },

  // 15. B7: Act 4 City of the Damned Trapped Soul Obj 380 (0x6FC8CE10 + ObjEv[9] 0x6FC8E150)
  {
    cellId: 'k9-t3-b7-a4-trapped-soul',
    batch: 'B7',
    title: 'A4 L106 City of the Damned Trapped Soul Obj 380: ObjEv[9] (0x6FC8E150) + OpFn[48] (0x6FC8CE10)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a4-fresh.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 700,
    targetVas: ['0x6FC8CE10', '0x6FC8E150'],
    run: (driver, notes) => {
      if (!waitWpAndJump(driver, 106)) throw new Error('Failed WP to L106')
      const soul = findObjectNear(driver, 106, (o) => o.operateFn === 48)
      if (!soul) throw new Error('Trapped Soul Obj 380 (opFn=48) not found in L106 seed=12345')
      moveToTarget(driver, 106, { x: soul.x, y: soul.y }, { arrivalRadius: 4, maxFrames: 220 })
      // Wait briefly near Trapped Soul for ObjEv[9] (0x6FC8E150) tick, then operate it (0x6FC8CE10) and wait again!
      for (let i = 0; i < 6; i++) {
        maintainHpMana(driver, 60, 20)
        driver.stepFrames(20)
      }
      walkToAndOperateObject(driver, soul, 120)
      for (let i = 0; i < 6; i++) {
        maintainHpMana(driver, 60, 20)
        driver.stepFrames(20)
      }
      notes.push(`trapped-soul=${String(soul.unitId)}`)
    },
  },

  // 16. B10: Act 5 Malah Intro (0x6FC76CF0) + Bloody Foothills entry (0x6FC78890)
  {
    cellId: 'k9-t3-b10-a5-intro-shenk',
    batch: 'B10',
    title: 'A5 L109->L110: Malah intro scroll 0x4E45 (0x6FC76CF0) + enter Bloody Foothills (0x6FC78890)',
    savePath: 'tests/fixtures/oracle/saves/k8/k8b-a5-fresh.d2s',
    difficulty: 0,
    seed: 12345,
    maxFrames: 900,
    targetVas: ['0x6FC76CF0', '0x6FC78890'],
    run: (driver, notes) => {
      const malah = walkToNpcAndOpen(driver, NPC_MALAH)
      driver.sendC2S(encodeNpcQuestMessage(malah.unitId, 0x4e45))
      driver.stepFrames(5)
      driver.sendC2S(encodeNpcCancel(malah.unitId))
      driver.stepFrames(3)
      notes.push('malah-intro-4e45')

      // Open Harrogath western Town Gate (Obj 449, opFn=61) at ~(5026, 5094), then walk into L110 Bloody Foothills!
      driver.walkTo(5026, 5094, {
        arrivalRadius: 5,
        maxFrames: 360,
        stopWhen: () => {
          const g = findObjectNear(driver, 109, (o) => o.classId === 449)
          return g !== undefined && chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, g.x, g.y) <= 6
        },
      })
      const gate = findObjectNear(driver, 109, (o) => o.classId === 449)
      if (!gate) throw new Error('Harrogath Town Gate Obj 449 not found in L109')
      if (gate.animMode === 0) {
        driver.walkTo(gate.x + 3, gate.y, { arrivalRadius: 3, maxFrames: 80, allowedLevelIds: new Set([109]) })
        driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, gate.unitId))
        driver.stepFrames(16, () => {
          const gNow = findObjectNear(driver, 109, (o) => o.unitId === gate.unitId)
          return gNow !== undefined && gNow.animMode !== 0
        })
      }
      const crossed = driver.navigateToAdjacentOutdoorLevel(110, {
        maxFrames: 260,
        penetrateSubtiles: 18,
        engageBlockingMonsters: false,
      })
      if (!crossed || driver.currentAreaId !== 110) {
        throw new Error(`Failed to enter L110 Bloody Foothills (area=L${String(driver.currentAreaId)})`)
      }
      driver.stepFrames(12)
      notes.push(`entered-L110@f${String(driver.frame)}`)
    },
  },
]

interface CliOptions {
  readonly outDir: string
  readonly cells: readonly string[]
  readonly dryRunTs: boolean
  readonly rerecordDll: boolean
  readonly concurrency: number
  readonly scratchDir: string | null
  readonly reportPath: string | null
}

function parseCli(argv: readonly string[]): CliOptions {
  let outDir = BOT_PLAY_RECORDINGS_DIR
  const cells: string[] = []
  let dryRunTs = false
  let rerecordDll = false
  let concurrency = 2
  let scratchDir: string | null = null
  let reportPath: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (): string => {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`${arg} requires a value`)
      return v
    }
    if (arg === '--out-dir') outDir = resolve(nextVal())
    else if (arg === '--cells') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) cells.push(s)
    } else if (arg === '--dry-run-ts') dryRunTs = true
    else if (arg === '--rerecord-dll') rerecordDll = true
    else if (arg === '--concurrency') concurrency = Math.max(1, Math.min(2, Number.parseInt(nextVal(), 10) || 1))
    else if (arg === '--scratch') scratchDir = resolve(nextVal())
    else if (arg === '--report') reportPath = resolve(nextVal())
    else throw new Error(`Unknown CLI flag: ${arg}`)
  }
  return { outDir, cells, dryRunTs, rerecordDll, concurrency, scratchDir, reportPath }
}

function recordBundleOnTs(
  spec: W2CellSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly notes: readonly string[]; readonly finalArea: number; readonly finalHp: string } {
  const d2s = new Uint8Array(readFileSync(join(REPO_ROOT, spec.savePath)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.seed,
    difficulty: spec.difficulty,
    resolveAreaBootstrap,
    maxFrames: spec.maxFrames,
  })
  const notes: string[] = []
  driver.stepFrames(3)
  spec.run(driver, notes)
  driver.stepFrames(4)
  const pf = driver.observePlayer()
  const exported = driver.finishAndExport(spec.cellId, { description: spec.title })
  return { bundle: exported.bundle, notes, finalArea: pf.areaId, finalHp: `${String(pf.hp)}/${String(pf.maxHp)}` }
}

function warmupOracleBinaries(): void {
  const oracleRoot =
    process.env.D2_ORACLE_ROOT !== undefined && process.env.D2_ORACLE_ROOT.length > 0
      ? resolve(process.env.D2_ORACLE_ROOT)
      : join(homedir(), '.local', 'opt', 'd2oracle')
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? process.env.ORACLE_BUILD
      : join(oracleRoot, 'build')
  if (existsSync(join(buildDir, 'd2host-113c-oof.exe')) && existsSync(join(buildDir, 'd2oracle-oof.dll'))) {
    return
  }
  for (const script of [HOOK_BUILD_SCRIPT, HEADLESS_BUILD_SCRIPT]) {
    const res = spawnSync('bash', [script, buildDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (res.status !== 0) {
      throw new Error(`Oracle build failed for ${script} (rc=${String(res.status)}): ${res.stderr.trim().slice(-600)}`)
    }
  }
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', rej)
    child.on('close', (code) => {
      res({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

async function runWineOracleWithCover(
  spec: W2CellSpec,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer; readonly coverText: string }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `t3w2-${spec.cellId.slice(0, 24)}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const d2sPath = join(cellScratch, `${spec.cellId}.d2s`)
  const scenarioPath = join(cellScratch, `${spec.cellId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${spec.cellId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    const scenarioObj: Record<string, unknown> = {
      ...buildOracleScenarioJson(bundle, spec.cellId, d2sPath),
      oracleS2cOutOfFrame: true,
      oracleCover: [3, bundle.scenario.frames],
    }
    delete scenarioObj['oracleSnapshot']
    writeFileSync(scenarioPath, `${JSON.stringify(scenarioObj, null, 2)}\n`, 'utf8')

    const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: pfxTmpDir }
    delete childEnv.ORACLE_PREFIX
    delete childEnv.ORACLE_DISPLAY
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, childEnv)
    const coverPath = join(rawWorkDir, 'cover.ndjson')
    if (proc.code !== 0 || !existsSync(rawTracePath) || !existsSync(coverPath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-800)
      throw new Error(`Headless Wine oracle failed for ${spec.cellId} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    const coverText = readFileSync(coverPath, 'utf8')
    validateCoverageNdjson(coverText, spec.cellId, { from: 3, to: bundle.scenario.frames })
    return { oracleText: rawBytes.toString('utf8'), gzBytes, coverText }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function parseCoverHits(coverText: string): Set<string> {
  const hits = new Set<string>()
  const lines = coverText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (!ln) continue
    const row = JSON.parse(ln) as { m?: string; va?: string }
    if (row.m && row.va) hits.add(`${row.m}:${row.va.toUpperCase()}`)
  }
  return hits
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  onComplete: (res: R) => void,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const nWorkers = Math.min(Math.max(1, concurrency), items.length)
  const tasks: Promise<void>[] = []
  for (let w = 0; w < nWorkers; w++) {
    tasks.push(
      (async () => {
        while (true) {
          const i = next++
          if (i >= items.length) break
          const r = await worker(items[i]!)
          results[i] = r
          onComplete(r)
        }
      })(),
    )
  }
  await Promise.all(tasks)
  return results
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2))
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  const filter = new Set(opts.cells)
  const selected = filter.size > 0 ? W2_CELLS.filter((c) => filter.has(c.cellId)) : [...W2_CELLS]
  if (selected.length === 0) throw new Error('No W2 cells matched --cells filter')

  if (opts.dryRunTs) {
    console.log(`${LOG} TS dry-run across ${String(selected.length)} cells...`)
    let failCount = 0
    for (const spec of selected) {
      const t0 = Date.now()
      try {
        const { bundle, notes, finalArea, finalHp } = recordBundleOnTs(spec, resolveAreaBootstrap)
        console.log(
          `  [OK] ${spec.cellId} d=${String(spec.difficulty)} seed=${String(spec.seed)} f=${String(bundle.scenario.frames)}/${String(spec.maxFrames)} in=${String(bundle.scenario.inputs.length)} hp=${finalHp} endL=${String(finalArea)} (${((Date.now() - t0) / 1000).toFixed(1)}s) notes=[${notes.join('; ')}]`,
        )
      } catch (e: unknown) {
        failCount++
        console.log(`  [ERR] ${spec.cellId}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (failCount > 0) process.exitCode = 1
    return
  }

  // Load current scenario-unreached.json (read-only) to identify bonus unreached hits!
  const unreachedRaw = JSON.parse(
    readFileSync(join(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json'), 'utf8'),
  ) as { entries: Array<{ module: string; va: string; structural: boolean; name: string }> }
  const allUnreachedMap = new Map<string, { structural: boolean; name: string }>()
  for (const e of unreachedRaw.entries) {
    allUnreachedMap.set(`${e.module}:${e.va.toUpperCase()}`, { structural: e.structural, name: e.name })
  }

  warmupOracleBinaries()
  const scratchRoot = opts.scratchDir
    ? (mkdirSync(opts.scratchDir, { recursive: true }), mkdtempSync(join(opts.scratchDir, 'run-')))
    : mkdtempSync(join(tmpdir(), 'k9-t3-w2-'))

  console.log(`${LOG} Running ${String(selected.length)} cells on real 1.13c Wine + INT3 (concurrency=${String(opts.concurrency)})...`)

  const manifestEntries: PlayRecordingManifestEntry[] = []
  const hitTargetVas: Record<string, string[]> = {}
  const bonusUnreachedHits: Record<string, string[]> = {}
  const pendingParityFixes: Array<Record<string, unknown>> = []
  const cellLogs: Array<Record<string, unknown>> = []

  try {
    await runPool(
      selected,
      opts.concurrency,
      async (spec) => {
        const bundlePath = join(opts.outDir, `${spec.cellId}.d2play.json`)
        const tracePath = join(opts.outDir, `${spec.cellId}.dll-trace.ndjson.gz`)

        const rec = recordBundleOnTs(spec, resolveAreaBootstrap)
        let bundle = rec.bundle

        const wine = await runWineOracleWithCover(spec, bundle, scratchRoot)
        const coverHits = parseCoverHits(wine.coverText)

        const probe = createUnitStateProbe(wine.oracleText)
        const replayed = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        if (
          replayed.firstMismatch !== null &&
          replayed.firstMismatch.kind !== 's2c-record' &&
          replayed.firstMismatch.kind !== 's2c-count'
        ) {
          throw new Error(`TS self-replay mismatch for ${spec.cellId}: ${JSON.stringify(replayed.firstMismatch)}`)
        }
        const d2capForCompare = replayed.replayed.d2cap
        if (replayed.firstMismatch !== null) {
          bundle = { ...bundle, d2cap: d2capForCompare }
        }
        const stateDiv = probe.finish()
        const cmp = compareOracleWithRecording(wine.oracleText, d2capForCompare, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
        const violations = strictLockstepViolations(cmp)
        const header = JSON.parse(wine.oracleText.split('\n')[0]!) as { s2cOutOfFrame?: unknown }
        if (header.s2cOutOfFrame !== true) violations.push('Trace header missing s2cOutOfFrame: true')

        const firstDiv = cmp.firstDivergence !== null ? cmp.firstDivergence.frame : violations.length > 0 ? 3 : null
        const firstStateDiv = stateDiv !== null ? stateDiv.frame : null
        const outcome: PlayRecordingOutcome = computePlayRecordingOutcome(firstDiv, firstStateDiv)

        const targetSet = new Set(spec.targetVas.map((v) => `D2Game:${v.toUpperCase()}`))
        const hitTargets = [...targetSet].filter((k) => coverHits.has(k)).sort()
        const missedTargets = [...targetSet].filter((k) => !coverHits.has(k)).sort()
        const bonusHits = [...coverHits]
          .filter((k) => !targetSet.has(k) && allUnreachedMap.has(k) && !allUnreachedMap.get(k)!.structural)
          .sort()

        const entry: PlayRecordingManifestEntry = {
          name: spec.cellId,
          issue: 2126,
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence: firstDiv,
          dllFirstStateDivergence: firstStateDiv,
          outcome,
          cellId: spec.cellId,
          group: 'K9-T3',
          frozenAt: 'k9-issue-2126',
        }

        return {
          spec,
          bundle,
          bundlePath,
          tracePath,
          gzBytes: wine.gzBytes,
          entry,
          violations,
          hitTargets,
          missedTargets,
          bonusHits,
          firstDivDetail: cmp.firstDivergence,
          firstStateDivDetail: stateDiv,
          notes: rec.notes,
        }
      },
      (res) => {
        const clean = res.entry.outcome === 'zero-divergence' && res.violations.length === 0
        if (clean && res.hitTargets.length > 0) {
          writeFileAtomic(res.bundlePath, `${JSON.stringify(res.bundle)}\n`)
          writeFileAtomic(res.tracePath, res.gzBytes)
          manifestEntries.push(res.entry)
          for (const va of res.hitTargets) {
            ;(hitTargetVas[va] ??= []).push(res.spec.cellId)
          }
          for (const va of res.bonusHits) {
            ;(bonusUnreachedHits[va] ??= []).push(res.spec.cellId)
          }
          console.log(
            `  [ZERO-DIV] ${res.spec.cellId} f=${String(res.entry.frames)} in=${String(res.entry.inputs)} hits=${String(res.hitTargets.length)}/${String(res.spec.targetVas.length)} bonus=${String(res.bonusHits.length)}` +
              (res.missedTargets.length > 0 ? ` MISS=[${res.missedTargets.join(',')}]` : '') +
              (res.bonusHits.length > 0 ? ` BONUS=[${res.bonusHits.join(',')}]` : ''),
          )
        } else if (!clean) {
          pendingParityFixes.push({
            cellId: res.spec.cellId,
            batch: res.spec.batch,
            outcome: res.entry.outcome,
            dllFirstDivergence: res.entry.dllFirstDivergence,
            dllFirstStateDivergence: res.entry.dllFirstStateDivergence,
            hitTargetsInRealDll: res.hitTargets,
            missedTargetsInRealDll: res.missedTargets,
            bonusUnreachedInRealDll: res.bonusHits,
            s2cDiv: res.firstDivDetail,
            stateDiv: res.firstStateDivDetail,
            violations: res.violations,
          })
          console.log(
            `  [DIVERGED] ${res.spec.cellId} s2c=${String(res.entry.dllFirstDivergence)} state=${String(res.entry.dllFirstStateDivergence)} dllHits=${String(res.hitTargets.length)}/${String(res.spec.targetVas.length)} [${res.hitTargets.join(',')}]` +
              `\n             s2cDiv=${JSON.stringify(res.firstDivDetail)?.slice(0, 260)}` +
              `\n             stateDiv=${JSON.stringify(res.firstStateDivDetail)?.slice(0, 260)}` +
              `\n             viol=${res.violations.join('; ').slice(0, 220)}`,
          )
        } else {
          console.log(
            `  [ZERO-DIV-NO-HITS] ${res.spec.cellId} f=${String(res.entry.frames)} MISS=[${res.missedTargets.join(',')}] bonus=[${res.bonusHits.join(',')}]`,
          )
        }
        cellLogs.push({
          cellId: res.spec.cellId,
          clean,
          frames: res.entry.frames,
          hitTargets: res.hitTargets,
          missedTargets: res.missedTargets,
          bonusHits: res.bonusHits,
          notes: res.notes,
        })
      },
    )
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  manifestEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  console.log(
    `\n${LOG} Done: zeroDiv=${String(manifestEntries.length)}/${String(selected.length)}, hitTargets=${String(Object.keys(hitTargetVas).length)}, bonusHits=${String(Object.keys(bonusUnreachedHits).length)}, pendingParity=${String(pendingParityFixes.length)}`,
  )
  if (opts.reportPath) {
    mkdirSync(dirname(opts.reportPath), { recursive: true })
    writeFileSync(
      opts.reportPath,
      `${JSON.stringify({ manifestEntries, hitTargetVas, bonusUnreachedHits, pendingParityFixes, cellLogs }, null, 2)}\n`,
      'utf8',
    )
    console.log(`${LOG} Wrote report: ${opts.reportPath}`)
  }
}

main().catch((err: unknown) => {
  console.error(`${LOG} ERROR:`, err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
