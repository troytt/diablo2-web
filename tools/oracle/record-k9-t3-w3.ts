#!/usr/bin/env npx tsx
/**
 * `#2126` (M3 Tier 3 Coverage, Worker W3 — `B11..B15`):
 * Deterministic OOF play-recording harness (`group: 'K9-T3'`, `oracleS2cOutOfFrame: true`)
 * covering the dedicated LIVE D2Game + D2Common VAs in batches B11..B15:
 *   - B11: Act 2 / Act 3 / Act 4 + Classic Act 4 Endgame quests
 *   - B12: Item Racks, Armor Stands, Sparkly/Locked Chests, Savage Polearm Cube, Auto-Stack & Pure Thrown
 *   - B13: C2S 0x22, C2S 0x5F sync-warp, Smite durability, Demon-Heal & Reanimate events, 17th-Corpse & Cursor/NPC death
 *   - B14: D2Common W7 Item Properties (Civerb's Ward, Zod indestructible, Ormus' Robes, Ethereal Unique)
 *   - B15: D2Common W8 DRLG/Combat (Outer Cloister L27 + Cross-Act Blood Moor L2, L135 center fallback, DW Throw, 2H SrcDam, Log entry)
 *
 * Strict Invariants:
 *   - Zero edits to `manifest.json` (writes only verified zero-divergence `.d2play.json` +
 *     deterministic gzip `.dll-trace.ndjson.gz` when `--write-fixtures` is passed).
 *   - Every Wine run uses `oracleS2cOutOfFrame: true` + `oracleCover: [3, frames]` with
 *     `ORACLE_PREFIX` / `ORACLE_DISPLAY` unset (isolated ephemeral Wine prefix, max concurrency 2).
 *   - Zero-divergence gate requires `strictLockstepViolations(cmp).length === 0`,
 *     `cmp.firstDivergence === null`, `stateDiv === null`, and byte-identical TS replay.
 *
 * Usage:
 *   npx tsx tools/oracle/record-k9-t3-w3.ts [--only id1,id2,...] [--no-oracle] \
 *     [--write-fixtures] [--concurrency 2] [--scratch-dir <dir>] [--report-out <json>]
 */

import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  type ItemData,
  type LocalAreaBootstrapResolver,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  exportPlayRecording113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_NPC_MENU_GAMBLE,
  C2S_NPC_MENU_TRADE,
  C2S_TRADE_BUTTON_CLOSE_CUBE,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sTradeButton,
  encodeC2sUnequipBodyLoc,
  encodeDropCursorItem,
  encodeEquipTwoHandOrDual,
  encodeInteractWithEntity,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeNpcBuyItem,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  encodeNpcSellItem,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSelectSkill,
  encodeSocketItem,
  encodeSwapWeapons,
  encodeUnstackItem,
  encodeUpdatePlayerPos,
  encodeUseInventoryItem,
  encodeUseQuestScrollItem,
  encodeWalkToUnit,
  encodeAddStatPoint,
  findPath,
  hasClearLine,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerState,
  runAct5CatalogGoal,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
} from './bot/index.ts'
import { navigateAct2ToLevel } from './bot/goals-act2.ts'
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
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const K7_SAVES_DIR = resolve(SAVES_DIR, 'k7')
const K8_SAVES_DIR = resolve(SAVES_DIR, 'k8')
const K9_SAVES_DIR = resolve(SAVES_DIR, 'k9')
const T3_SAVES_DIR = resolve(SAVES_DIR, 't3')
const RUN_HEADLESS_SCRIPT = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const SCENARIO_UNREACHED_PATH = resolve(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json')

const PLRMODE_DEAD = 17
const INV_COLS = 10
const INV_ROWS = 4

export const W3_TARGET_VAS_BY_BATCH: Readonly<Record<string, readonly string[]>> = {
  B11: [
    'D2Game:0x6FC8B070', 'D2Game:0x6FCD96A0', 'D2Game:0x6FCDBCE0', 'D2Game:0x6FCE1A60',
    'D2Game:0x6FCE21A0', 'D2Game:0x6FCE27C0', 'D2Game:0x6FCE31C0', 'D2Game:0x6FCE3E10',
    'D2Game:0x6FCE3FC0', 'D2Game:0x6FCE4B10', 'D2Game:0x6FCEA290', 'D2Game:0x6FD05370',
    'D2Game:0x6FD05A60', 'D2Game:0x6FD06420', 'D2Game:0x6FD069E0', 'D2Game:0x6FD06D90',
    'D2Game:0x6FC58930', 'D2Game:0x6FC8F4F0', 'D2Game:0x6FC91270', 'D2Game:0x6FCAAD10',
    'D2Game:0x6FCDB4F0',
  ],
  B12: [
    'D2Game:0x6FC2F8F0', 'D2Game:0x6FC2FA30', 'D2Game:0x6FC2FFC0', 'D2Game:0x6FC31E20',
    'D2Game:0x6FC31FB0', 'D2Game:0x6FC91060', 'D2Game:0x6FCDC6B0', 'D2Game:0x6FCF16B0',
    'D2Game:0x6FCF1A30', 'D2Game:0x6FCF1B20', 'D2Game:0x6FCF22C0', 'D2Game:0x6FCF2840',
    'D2Game:0x6FCF3450', 'D2Game:0x6FCF3A10', 'D2Game:0x6FCF3CB0', 'D2Game:0x6FCF4140',
    'D2Game:0x6FCF57F0',
    // Auto-swept W7/W8 VAs directly exercised by B12:
    'D2Common:0x6FD6FE10', 'D2Common:0x6FD70FD0', 'D2Common:0x6FD710B0',
    'D2Common:0x6FD734F0', 'D2Common:0x6FD73540', 'D2Common:0x6FD74E10',
    'D2Common:0x6FD7F460',
  ],
  B13: [
    'D2Game:0x6FC6A660', 'D2Game:0x6FC6A6E0', 'D2Game:0x6FC6C9E0', 'D2Game:0x6FC97D90',
    'D2Game:0x6FC98FA0', 'D2Game:0x6FCCCA70', 'D2Game:0x6FCCE200', 'D2Game:0x6FCCF210',
    'D2Game:0x6FCDCB90', 'D2Game:0x6FCED4F0', 'D2Game:0x6FCEFE40',
    // Auto-swept W8 VA directly exercised by B13:
    'D2Common:0x6FD848C0',
  ],
  B14: [
    'D2Common:0x6FD73D70', 'D2Common:0x6FD97290', 'D2Common:0x6FD972E0', 'D2Common:0x6FD98100',
  ],
  B15: [
    'D2Common:0x6FD5AFD0', 'D2Common:0x6FD5B290', 'D2Common:0x6FD5BD60', 'D2Common:0x6FD62C00',
    'D2Common:0x6FD69A50', 'D2Common:0x6FD7DD80', 'D2Common:0x6FD867F0', 'D2Common:0x6FD88ED0',
    'D2Common:0x6FD88F60', 'D2Common:0x6FD92EB0', 'D2Common:0x6FD9EBF0', 'D2Game:0x6FC79180',
  ],
}

const ALL_W3_TARGET_SET: ReadonlySet<string> = new Set(
  Object.values(W3_TARGET_VAS_BY_BATCH)
    .flat()
    .map((k) => {
      const [mod, va] = k.split(':')
      return `${mod}:${va!.toUpperCase()}`
    }),
)

function loadAllSpUnreachedSet(): ReadonlySet<string> {
  const raw = JSON.parse(readFileSync(SCENARIO_UNREACHED_PATH, 'utf8')) as {
    entries: Array<{ module: string; va: string; structural?: boolean }>
  }
  const out = new Set<string>()
  for (const e of raw.entries) {
    if (!e.structural) out.add(`${e.module}:${e.va.toUpperCase()}`)
  }
  return out
}

// ---------------------------------------------------------------------------
// Shared Bot Helpers
// ---------------------------------------------------------------------------

function walkToNpcAndOpen(driver: BotDriver, npcClassId: number): ObservedMonster {
  const levelId = driver.currentAreaId
  const findNpc = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).npcs.find((n) => n.classId === npcClassId && n.levelId === levelId)

  let npc = findNpc()
  if (npc === undefined) {
    const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
    for (const r of rooms) {
      const cx = r.subX + (r.subW >> 1)
      const cy = r.subY + (r.subH >> 1)
      driver.walkTo(cx, cy, {
        arrivalRadius: 6,
        maxFrames: 240,
        stopWhen: () => findNpc() !== undefined,
      })
      npc = findNpc()
      if (npc !== undefined) break
    }
  }
  if (npc === undefined) {
    const loaded = readActiveUnits(driver.adapter)
      .npcs.filter((n) => n.levelId === levelId)
      .map((n) => `${n.classId}@${n.x},${n.y}`)
      .join(' ')
    throw new Error(`NPC class ${npcClassId} not found in L${levelId} (loaded=[${loaded}])`)
  }
  for (let pass = 0; pass < 3; pass++) {
    const curNpc = findNpc() ?? npc
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, curNpc.x, curNpc.y) <= 3) break
    driver.walkTo(curNpc.x, curNpc.y, { arrivalRadius: 2, maxFrames: 240 })
  }
  const refreshed = findNpc() ?? npc
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, refreshed.unitId))
  driver.stepFrames(2)
  driver.sendC2S(encodeNpcInit(refreshed.unitId))
  driver.stepFrames(3)
  return refreshed
}

function closeNpcDialog(driver: BotDriver, npcUnitId: number): void {
  driver.sendC2S(encodeNpcCancel(npcUnitId))
  driver.stepFrames(3)
}

function walkToLevelCenter(driver: BotDriver, targetLevelId: number, maxFrames = 550): boolean {
  const levels = readActLevels(driver.adapter)
  const lvl = levels.find((l) => l.levelId === targetLevelId)
  if (lvl === undefined) return false
  const rooms = readGeneratedLevelRooms(driver.adapter, targetLevelId)
  let cx = lvl.subX + (lvl.subW >> 1)
  let cy = lvl.subY + (lvl.subH >> 1)
  if (rooms.length > 0) {
    const p = driver.observePlayer()
    const nearest = [...rooms].sort(
      (a, b) =>
        distSq(p.x, p.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
        distSq(p.x, p.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
    )[0]!
    cx = nearest.subX + (nearest.subW >> 1)
    cy = nearest.subY + (nearest.subH >> 1)
  }
  const allowed = new Set<number>([driver.currentAreaId, targetLevelId])
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + maxFrames)
  const visited = new Set<string>()
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
  ]

  while (driver.frame < endFrame && driver.currentAreaId !== targetLevelId) {
    const cur = driver.observePlayer()
    visited.add(bucketKey(cur.x, cur.y, 12))
    const grid = readLoadedCollisionGrid(driver.adapter)
    let goal: ObservedPoint | null = null
    const direct = findPath(grid, { x: cur.x, y: cur.y }, { x: cx, y: cy }, {
      arrivalRadius: 4,
      maxNodes: 20000,
      allowedLevelIds: allowed,
    })
    if (direct.reachedGoal) {
      goal = { x: cx, y: cy }
    } else {
      const qx: number[] = [cur.x]
      const qy: number[] = [cur.y]
      const seen = new Set<number>([(cur.x & 0xffff) | ((cur.y & 0xffff) << 16)])
      let head = 0
      let best: ObservedPoint | null = null
      let bestScore = Number.MAX_SAFE_INTEGER
      while (head < qx.length && head < 30000) {
        const x = qx[head]!
        const y = qy[head]!
        head++
        let touchesUnloaded = false
        for (let d = 0; d < 4; d++) {
          const nx = x + dirs[d]![0]
          const ny = y + dirs[d]![1]
          const mask = grid.getMask(nx, ny)
          if (mask === null) {
            touchesUnloaded = true
          } else if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
            const cellLvl = grid.getLevelIdAt(nx, ny)
            if (cellLvl !== null && allowed.has(cellLvl)) {
              const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
              if (!seen.has(k)) {
                seen.add(k)
                qx.push(nx)
                qy.push(ny)
              }
            }
          }
        }
        if (touchesUnloaded && !visited.has(bucketKey(x, y, 12))) {
          const sc = distSq(x, y, cx, cy)
          if (sc < bestScore) {
            bestScore = sc
            best = { x, y }
          }
        }
      }
      goal = best ?? { x: cx, y: cy }
    }
    const prevFrame = driver.frame
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 3,
      maxFrames: 90,
      allowedLevelIds: allowed,
      engageBlockingMonsters: false,
      stopWhen: () => driver.currentAreaId === targetLevelId,
    })
    if (driver.frame === prevFrame) driver.stepFrames(2)
  }
  return driver.currentAreaId === targetLevelId
}

function findNearestHostileInLevel(driver: BotDriver, levelId: number): ObservedMonster | undefined {
  const plr = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && m.hp > 0)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)[0]
}

function exploreUntilHostile(driver: BotDriver, levelId: number, maxFrames = 400): ObservedMonster | undefined {
  let mon = findNearestHostileInLevel(driver, levelId)
  if (mon !== undefined) return mon
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const plr0 = driver.observePlayer()
  const sorted = [...rooms].sort(
    (a, b) =>
      distSq(plr0.x, plr0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
      distSq(plr0.x, plr0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
  )
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + maxFrames)
  for (const r of sorted) {
    if (driver.frame >= endFrame) break
    driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
      arrivalRadius: 5,
      maxFrames: 100,
      allowedLevelIds: new Set<number>([levelId]),
      engageBlockingMonsters: false,
      stopWhen: () => findNearestHostileInLevel(driver, levelId) !== undefined,
    })
    mon = findNearestHostileInLevel(driver, levelId)
    if (mon !== undefined) return mon
  }
  return findNearestHostileInLevel(driver, levelId)
}

function waitWaypointCooldown(driver: BotDriver): void {
  const rem = driver.observePlayer().waypointCooldownRemainingMs
  if (rem > 0) {
    driver.stepFrames(Math.ceil(rem / 40) + 4, () => driver.observePlayer().waypointCooldownRemainingMs === 0)
  }
}

function takeWp(driver: BotDriver, destLevelId: number): void {
  const curLvl = driver.currentAreaId
  const wpIds = new Set([119, 156, 157, 237, 238, 288, 323, 324, 398, 402, 429, 494, 496, 511, 539])
  let wp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === curLvl && wpIds.has(o.classId),
  )
  if (wp === undefined) {
    for (const r of readGeneratedLevelRooms(driver.adapter, curLvl)) {
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 240,
        stopWhen: () =>
          readActiveUnits(driver.adapter).objects.some(
            (o) => o.levelId === curLvl && wpIds.has(o.classId),
          ),
      })
      wp = readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === curLvl && wpIds.has(o.classId),
      )
      if (wp !== undefined) break
    }
  }
  if (wp !== undefined) {
    driver.walkTo(wp.x, wp.y, { arrivalRadius: 3, maxFrames: 240 })
  }
  waitWaypointCooldown(driver)
  const ok = driver.useWaypoint(destLevelId, { maxFrames: 360 })
  if (!ok || driver.currentAreaId !== destLevelId) {
    throw new Error(`Failed WP to L${destLevelId} (now in L${driver.currentAreaId})`)
  }
  driver.stepFrames(4)
}

function attachStoreItemTracker(driver: BotDriver): {
  readonly storeItems: Map<number, ItemData>
  clear(): void
} {
  const storeItems = new Map<number, ItemData>()
  driver.adapter.onEvent((ev: ServerEvent) => {
    if (ev.type === 'ItemEvent' && ev.action === 0x0b) {
      storeItems.set(ev.itemId, ev.item)
    }
  })
  return {
    storeItems,
    clear() {
      storeItems.clear()
    },
  }
}

function encodeNpcShiftBuyItem(npcUnitId: number, itemUnitId: number): Uint8Array {
  const buf = encodeNpcBuyItem(npcUnitId, itemUnitId, { itemMode: 0, gamble: false })
  buf[9] = 0x00
  buf[10] = 0x00
  buf[11] = 0x00
  buf[12] = 0x80
  return buf
}

function findWalkablePointAtDistance(
  driver: BotDriver,
  minDist: number,
  maxDist: number,
  levelId: number,
): ObservedPoint | null {
  const p = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  for (let r = minDist; r <= maxDist; r++) {
    for (const [dx, dy] of [
      [r, 0], [-r, 0], [0, r], [0, -r],
      [Math.round(r * 0.7), Math.round(r * 0.7)],
      [-Math.round(r * 0.7), Math.round(r * 0.7)],
      [Math.round(r * 0.7), -Math.round(r * 0.7)],
      [-Math.round(r * 0.7), -Math.round(r * 0.7)],
    ] as const) {
      const tx = p.x + dx
      const ty = p.y + dy
      if (grid.getLevelIdAt(tx, ty) !== levelId) continue
      const mask = grid.getMask(tx, ty)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (!hasClearLine(grid, p.x, p.y, tx, ty, PLAYER_MOVE_COLLIDE_MASK_113C)) continue
      const euclid = Math.hypot(dx, dy)
      if (euclid >= minDist && euclid <= maxDist) {
        return { x: tx, y: ty }
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Scenario Definitions
// ---------------------------------------------------------------------------

interface W3ScenarioDef {
  readonly id: string
  readonly name: string
  readonly batch: 'B11' | 'B12' | 'B13' | 'B14' | 'B15'
  readonly expectedVas: readonly string[]
  readonly build: (resolveAreaBootstrap: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly W3ScenarioDef[] = [
  // 1. B15: Cross-act Act 2 -> Act 1 WP (mapSeed=1) triggering DRLG_GetLevel (0x6FD7DD80) + Blood Moor DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect (0x6FD92EB0)
  {
    id: 'b15-a2-to-a1-drlg',
    name: 'k9-t3-b15-a2-to-a1-drlg',
    batch: 'B15',
    expectedVas: ['D2Common:0x6FD7DD80', 'D2Common:0x6FD92EB0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b15-a2-to-a1.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 1,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 600,
      })
      driver.stepFrames(3)
      takeWp(driver, 1)
      driver.stepFrames(6)
      return driver.finishAndExport('k9-t3-b15-a2-to-a1-drlg', {
        description:
          'K9-T3 B15: Act 2 -> Act 1 cross-act waypoint on mapSeed=1 initializing Act 1 DRLG after frame 3 (0x6FD7DD80, 0x6FD92EB0) (#2126)',
      }).bundle
    },
  },

  // 2. B15: Dual-wield Barbarian Throw / Left Hand Throw (0x6FD9EBF0)
  {
    id: 'b15-dw-throw',
    name: 'k9-t3-b15-dw-throw',
    batch: 'B15',
    expectedVas: ['D2Common:0x6FD9EBF0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-bar-double-throw.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 800,
      })
      driver.stepFrames(3)
      if (!walkToLevelCenter(driver, 2, 450)) {
        throw new Error(`Failed to enter L2 Blood Moor (at L${driver.currentAreaId})`)
      }
      const p = driver.observePlayer()
      driver.selectSkill('right', 2) // Throw
      driver.stepFrames(2)
      driver.sendC2S(encodeRightSkillOnLocation(p.x + 5, p.y))
      driver.stepFrames(16)
      driver.selectSkill('left', 4) // Left Hand Throw
      driver.stepFrames(2)
      driver.sendC2S(encodeLeftSkillOnLocation(p.x + 5, p.y))
      driver.stepFrames(16)
      return driver.finishAndExport('k9-t3-b15-dw-throw', {
        description:
          'K9-T3 B15: Dual-wield Barbarian Throw & Left Hand Throw hitting INVENTORY_GetDualWieldSecondaryWeapon (0x6FD9EBF0) (#2126)',
      }).bundle
    },
  },

  // 3. B14: Civerb's Ward partial set (0x6FD73D70) + Zod indestructible socket (0x6FD972E0) + Gheed Gamble Ormus' Robes skill-rand (0x6FD98100)
  {
    id: 'b14-set-zod-ormus',
    name: 'k9-t3-b14-set-zod-ormus',
    batch: 'B14',
    expectedVas: ['D2Common:0x6FD73D70', 'D2Common:0x6FD972E0', 'D2Common:0x6FD98100'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b14-set-zod-gamble.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 124877,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 400,
      })
      driver.stepFrames(3)
      // 1. Unequip & re-equip Civerb's Ward (lrg, bodyLoc=5) -> ITEMS_ApplySetItemPartialBonus113c (0x6FD73D70)
      const lrg = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isEquipped && i.bodyLoc === 5,
      )
      if (lrg === undefined) throw new Error('Expected Civerb Ward (lrg) equipped on bl5')
      driver.sendC2S(encodeC2sUnequipBodyLoc(5))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(lrg.unitId, 5))
      driver.stepFrames(3)
      // 2. Socket Zod Rune (r33) into 1os cap -> ITEMPROP_ApplyIndestructible (0x6FD972E0)
      const r33 = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'r33',
      )
      const cap = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'cap',
      )
      if (r33 === undefined || cap === undefined) throw new Error('Expected r33 & 1os cap')
      driver.sendC2S(encodePickupInventoryToCursor(r33.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeSocketItem(r33.unitId, cap.unitId))
      driver.stepFrames(3)
      // 3. Open Gheed's Gamble screen on mapSeed=124877 -> pre-rolls Ormus' Robes (uui) -> ITEMPROP_ApplySkillRand (0x6FD98100)
      const gheed = walkToNpcAndOpen(driver, 147)
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_GAMBLE, gheed.unitId, 0))
      driver.stepFrames(4)
      closeNpcDialog(driver, gheed.unitId)
      driver.stepFrames(3)
      return driver.finishAndExport('k9-t3-b14-set-zod-ormus', {
        description:
          'K9-T3 B14: Civerb Ward partial set (0x6FD73D70), Zod socket indestructible (0x6FD972E0), and Gheed gamble Ormus Robes skill-rand (0x6FD98100) (#2126)',
      }).bundle
    },
  },

  // 4. B14: Gheed Gamble Ethereal Edge (7ba) -> ITEMPROP_ApplyEthereal (0x6FD97290) + Indestructible (0x6FD972E0)
  {
    id: 'b14-ethereal-gamble',
    name: 'k9-t3-b14-ethereal-gamble',
    batch: 'B14',
    expectedVas: ['D2Common:0x6FD97290', 'D2Common:0x6FD972E0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b14-set-zod-gamble.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 159522,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 400,
      })
      driver.stepFrames(3)
      const gheed = walkToNpcAndOpen(driver, 147)
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_GAMBLE, gheed.unitId, 0))
      driver.stepFrames(4)
      closeNpcDialog(driver, gheed.unitId)
      driver.stepFrames(3)
      return driver.finishAndExport('k9-t3-b14-ethereal-gamble', {
        description:
          'K9-T3 B14: Gheed gamble on mapSeed=159522 rolling Ethereal Edge (7ba) -> ITEMPROP_ApplyEthereal (0x6FD97290) & Indestructible (0x6FD972E0) (#2126)',
      }).bundle
    },
  },

  // 5. B13: C2S 0x22 (0x6FCED4F0) + C2S 0x5F sync-warp in Act 1 Town (0x6FCEFE40, 0x6FC6A660, 0x6FC6A6E0, W8 0x6FD848C0)
  {
    id: 'b13-c2s22-sync5f',
    name: 'k9-t3-b13-c2s22-sync5f',
    batch: 'B13',
    expectedVas: [
      'D2Game:0x6FCED4F0',
      'D2Game:0x6FCEFE40',
      'D2Game:0x6FC6A660',
      'D2Game:0x6FC6A6E0',
      'D2Common:0x6FD848C0',
    ],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-pal-combat.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 120,
      })
      driver.stepFrames(3)
      // 1. Send 5-byte C2S 0x22 (22 00 00 00 00) -> 0x6FCED4F0
      driver.sendC2S(encodeUnstackItem(0))
      driver.stepFrames(2)
      // 2. Send C2S 0x5F UpdatePlayerPos to reachable open courtyard tile at d=38.4 -> 0x6FCEFE40 -> 0x6FC6A660, 0x6FC6A6E0, 0x6FD848C0
      driver.sendC2S(encodeUpdatePlayerPos(5623, 5894))
      driver.stepFrames(5)
      // 3. Send a second C2S 0x5F to exercise rate-limit check
      driver.sendC2S(encodeUpdatePlayerPos(5611, 5874))
      driver.stepFrames(5)
      return driver.finishAndExport('k9-t3-b13-c2s22-sync5f', {
        description:
          'K9-T3 B13: Compact Act 1 Town C2S 0x22 (0x6FCED4F0) + C2S 0x5F sync-warp & rate-limit (0x6FCEFE40, 0x6FC6A660, 0x6FC6A6E0, 0x6FD848C0) (#2126)',
      }).bundle
    },
  },

  // 6. B12: Savage Polearm Cube (0x6FC91060), Scroll/Tome/Belt/Key Auto-Stack & Shift-Buy, Full-Inv Rejection, Pure tpot Throw Validation, and Empty-Stack Auto-Equip
  {
    id: 'b12-cube-vendor-stack-thrown',
    name: 'k9-t3-b12-cube-vendor-stack-thrown',
    batch: 'B12',
    expectedVas: [
      'D2Game:0x6FC91060',
      'D2Game:0x6FCDC6B0',
      'D2Game:0x6FCF16B0',
      'D2Game:0x6FCF1A30',
      'D2Game:0x6FCF1B20',
      'D2Game:0x6FCF22C0',
      'D2Game:0x6FCF2840',
      'D2Game:0x6FCF3450',
      'D2Game:0x6FCF3A10',
      'D2Game:0x6FCF3CB0',
      'D2Game:0x6FCF57F0',
      'D2Common:0x6FD6FE10',
      'D2Common:0x6FD70FD0',
      'D2Common:0x6FD710B0',
      'D2Common:0x6FD734F0',
      'D2Common:0x6FD73540',
      'D2Common:0x6FD74E10',
    ],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b12-items-stack-cube-thrown.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1600,
      })
      const tracker = attachStoreItemTracker(driver)
      driver.stepFrames(3)

      // (a) Drop & pickup tbk (itemType 0x12) while holding tsc in inv -> 0x6FCF3A10
      const tbk = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'tbk',
      )
      if (tbk === undefined) throw new Error('Expected tbk in b12 save')
      driver.sendC2S(encodePickupInventoryToCursor(tbk.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeDropCursorItem(tbk.unitId))
      driver.stepFrames(3)
      driver.sendC2S(encodePickupGroundItem(tbk.unitId, false))
      driver.stepFrames(4)

      // (b) Savage Polearm Cube Transmute (sst + kri + lbl + gcw) -> 0x6FC91060
      const box = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'box',
      )
      if (box === undefined) throw new Error('Expected box in b12 save')
      const p0 = driver.observePlayer()
      driver.sendC2S(encodeUseInventoryItem(box.unitId, p0.x, p0.y))
      driver.stepFrames(3)
      for (const [code, x, y] of [
        ['sst', 0, 0],
        ['kri', 1, 0],
        ['lbl', 0, 3],
        ['gcw', 2, 0],
      ] as const) {
        const it = readPlayerInventoryItems(driver.adapter).find(
          (i) => i.isInventory && i.code.trim() === code,
        )
        if (it === undefined) throw new Error(`Missing cube ingredient ${code}`)
        driver.sendC2S(encodePickupInventoryToCursor(it.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeC2sPlaceCursorInBuffer(it.unitId, x, y, C2S_INV_PAGE_CUBE))
        driver.stepFrames(2)
      }
      driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE))
      driver.stepFrames(5)
      driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_CUBE))
      driver.stepFrames(3)

      // (c) Unequip bl4/bl5, equip pure non-melee thrown ops (tpot, 0x30 & !0x2E) twice:
      //     1st with leftSkill=0 -> 0x6FCF22C0 (falls back to Throw=2)
      //     2nd with leftSkill=2 -> 0x6FCF22C0 -> 0x6FCF1A30
      for (const bl of [5, 4]) {
        if (readPlayerInventoryItems(driver.adapter).some((i) => i.isEquipped && i.bodyLoc === bl)) {
          driver.sendC2S(encodeC2sUnequipBodyLoc(bl))
          driver.stepFrames(2)
          const cur = readPlayerInventoryItems(driver.adapter).find((i) => i.isCursor)
          if (cur !== undefined) {
            driver.sendC2S(encodeDropCursorItem(cur.unitId))
            driver.stepFrames(2)
          }
        }
      }
      driver.selectSkill('left', 0)
      driver.stepFrames(2)
      const ops = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'ops',
      )
      if (ops === undefined) throw new Error('Missing ops in b12 save')
      driver.sendC2S(encodePickupInventoryToCursor(ops.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(ops.unitId, 4))
      driver.stepFrames(3)
      driver.sendC2S(encodeC2sUnequipBodyLoc(4))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(ops.unitId, 4))
      driver.stepFrames(3)
      driver.sendC2S(encodeC2sUnequipBodyLoc(4))
      driver.stepFrames(2)
      driver.sendC2S(encodeDropCursorItem(ops.unitId))
      driver.stepFrames(3)

      // (d) Equip qty=1 tkf (first tkf in inv; second tkf stays in inv for auto-equip!)
      const tkf1 = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'tkf',
      )
      if (tkf1 === undefined) throw new Error('Missing tkf in b12 save')
      driver.sendC2S(encodePickupInventoryToCursor(tkf1.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(tkf1.unitId, 4))
      driver.stepFrames(3)

      // (e) Drop & pickup hp1 into belt + key onto partial key stack -> 0x6FCF3CB0, 0x6FD70FD0, 0x6FD710B0
      const hp1 = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'hp1',
      )
      if (hp1 !== undefined) {
        driver.sendC2S(encodePickupInventoryToCursor(hp1.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeDropCursorItem(hp1.unitId))
        driver.stepFrames(3)
        driver.sendC2S(encodePickupGroundItem(hp1.unitId, false))
        driver.stepFrames(4)
      }
      const key2 = readPlayerInventoryItems(driver.adapter).filter(
        (i) => i.isInventory && i.code.trim() === 'key',
      )[1]
      if (key2 !== undefined) {
        driver.sendC2S(encodePickupInventoryToCursor(key2.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeDropCursorItem(key2.unitId))
        driver.stepFrames(3)
        driver.sendC2S(encodePickupGroundItem(key2.unitId, false))
        driver.stepFrames(4)
      }

      // (f) Akara: buy tsc into tbk (0x6FCF1B20, 0x6FCF16B0, 0x6FCF3450), shift-buy key (0x6FCDC6B0, 0x6FD74E10),
      //     fill inv 100% with hp1 + attempt ground pickup (0x6FCF2840)
      const akara = walkToNpcAndOpen(driver, 148)
      const isc = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === 'isc',
      )
      if (isc === undefined) throw new Error('Missing isc in b12 save')
      driver.sendC2S(encodePickupInventoryToCursor(isc.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeDropCursorItem(isc.unitId))
      driver.stepFrames(3)
      tracker.clear()
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, akara.unitId, 0))
      driver.stepFrames(5, () => tracker.storeItems.size > 0)
      const storeTsc = [...tracker.storeItems.values()].find((i) => i.code.trim() === 'tsc')
      const storeKey = [...tracker.storeItems.values()].find((i) => i.code.trim() === 'key')
      const storeHp1 = [...tracker.storeItems.values()].find((i) => i.code.trim() === 'hp1')
      if (storeTsc === undefined || storeKey === undefined || storeHp1 === undefined) {
        throw new Error('Akara store missing tsc/key/hp1')
      }
      driver.sendC2S(encodeNpcBuyItem(akara.unitId, storeTsc.itemId, { itemMode: 0, gamble: false }))
      driver.stepFrames(3)
      driver.sendC2S(encodeNpcShiftBuyItem(akara.unitId, storeKey.itemId))
      driver.stepFrames(3)
      let prevCnt = readPlayerInventoryItems(driver.adapter).filter((i) => i.isInventory).length
      for (let k = 0; k < 42; k++) {
        driver.sendC2S(encodeNpcBuyItem(akara.unitId, storeHp1.itemId, { itemMode: 0, gamble: false }))
        driver.stepFrames(2)
        const curCnt = readPlayerInventoryItems(driver.adapter).filter((i) => i.isInventory).length
        if (curCnt === prevCnt) break
        prevCnt = curCnt
      }
      closeNpcDialog(driver, akara.unitId)
      driver.sendC2S(encodePickupGroundItem(isc.unitId, false))
      driver.stepFrames(4)

      // (g) WP to L3 Cold Plains and throw last tkf (qty=1) -> auto-equips spare tkf (0x6FCF57F0 + 0x6FD6FE10, 0x6FD734F0, 0x6FD73540)
      takeWp(driver, 3)
      driver.selectSkill('right', 2) // Throw
      driver.stepFrames(2)
      const p3 = driver.observePlayer()
      driver.sendC2S(encodeRightSkillOnLocation(p3.x + 5, p3.y))
      driver.stepFrames(20)
      return driver.finishAndExport('k9-t3-b12-cube-vendor-stack-thrown', {
        description:
          'K9-T3 B12: Savage Polearm cube (0x6FC91060), scroll/tome/belt/key auto-stack & shift-buy, full-inv rejection (0x6FCF2840), pure tpot validation (0x6FCF22C0/0x6FCF1A30), and empty-stack auto-equip (0x6FCF57F0) (#2126)',
      }).bundle
    },
  },

  // 7. B11: Act 4 Town Tyrael scroll 0x29E -> ACT4Q1_SyncPlayerQuest19State (0x6FCD96A0)
  {
    id: 'b11-a4-izual-sync',
    name: 'k9-t3-b11-a4-izual-sync',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FCD96A0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8b-a4-fresh.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 300,
      })
      driver.stepFrames(3)
      const tyrael = walkToNpcAndOpen(driver, 367)
      driver.sendC2S(encodeNpcQuestMessage(tyrael.unitId, 0x29e))
      driver.stepFrames(8)
      closeNpcDialog(driver, tyrael.unitId)
      driver.stepFrames(4)
      return driver.finishAndExport('k9-t3-b11-a4-izual-sync', {
        description:
          'K9-T3 B11: Act 4 Town Tyrael scroll 0x29E invoking ACT4Q1_SyncPlayerQuest19State (0x6FCD96A0) (#2126)',
      }).bundle
    },
  },

  // 8. B11: Act 3 Town Alkor (0x6FD05370) + Cain Khalim's Will (0x6FD06D90, 0x6FD06420) + L82 Causeway -> Ormus (0x6FD069E0)
  {
    id: 'b11-a3-town-quests',
    name: 'k9-t3-b11-a3-town-quests',
    batch: 'B11',
    expectedVas: [
      'D2Game:0x6FD05370',
      'D2Game:0x6FD06D90',
      'D2Game:0x6FD06420',
      'D2Game:0x6FD069E0',
    ],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8a-a3-wp-kurast-trav.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 3000,
      })
      driver.stepFrames(3)
      // 1. Alkor (254) scroll 0x225 -> ACT3Q6_SyncGidbinnState02Callback (0x6FD05370)
      driver.talkToNpc(254, { maxFrames: 300, scrollIds: [0x225], closeAfter: true })
      // 2. Act 3 Cain (245) scroll 0x21F -> sets pQuest+0xA8=0x6FD06D90, then close dialog -> 0x6FD06D90 -> 0x6FD06420
      driver.talkToNpc(245, { maxFrames: 300, scrollIds: [0x21f], closeAfter: true })
      // 3. WP to L81 Upper Kurast -> walk into L82 Kurast Causeway (sets A3Q5 pQuest+0xA8=0x6FD069E0) -> TP to L75 -> Ormus (255)
      driver.walkTo(5159, 5049, { arrivalRadius: 4, maxFrames: 250 })
      driver.useWaypoint(81, { maxFrames: 250 })
      const p81 = driver.observePlayer()
      const r82 = [...readGeneratedLevelRooms(driver.adapter, 82)].sort(
        (a, b) =>
          Math.hypot(a.subX - p81.x, a.subY - p81.y) - Math.hypot(b.subX - p81.x, b.subY - p81.y),
      )
      for (const rm of r82.slice(0, 8)) {
        driver.walkTo(rm.subX + (rm.subW >> 1), rm.subY + (rm.subH >> 1), {
          arrivalRadius: 6,
          maxFrames: 400,
          allowedLevelIds: new Set([81, 82]),
        })
        if (driver.currentAreaId === 82) break
      }
      if (driver.currentAreaId !== 82) {
        throw new Error(`Failed to enter L82 Kurast Causeway from L81 (at L${driver.currentAreaId})`)
      }
      const tsc = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && (i.code.trim() === 'tsc' || i.code.trim() === 'tbk'),
      )
      if (tsc === undefined) throw new Error('Missing tsc in k8a-a3-wp-kurast-trav.d2s')
      const p = driver.observePlayer()
      driver.sendC2S(encodeUseInventoryItem(tsc.unitId, p.x, p.y))
      driver.stepFrames(28)
      const tp = readActiveUnits(driver.adapter).objects.find(
        (o) => o.classId === 59 && o.levelId === 82,
      )
      if (tp === undefined) throw new Error('Town portal not found in L82')
      if (!driver.enterPortal(tp.unitId, { maxFrames: 140 }) || driver.observePlayer().areaId !== 75) {
        throw new Error(`Failed to TP back to L75 (at L${driver.currentAreaId})`)
      }
      driver.talkToNpc(255, { maxFrames: 250, closeAfter: true })
      driver.stepFrames(4)
      return driver.finishAndExport('k9-t3-b11-a3-town-quests', {
        description:
          'K9-T3 B11: Act 3 Alkor 0x225 (0x6FD05370), Cain 0x21F Khalims Will (0x6FD06D90, 0x6FD06420), and L82 Kurast Causeway -> Ormus (0x6FD069E0) (#2126)',
      }).bundle
    },
  },

  // 9a. B13: Amazon Impale durability (0x6FC6C9E0) + Dark Clan Crusher Demon-Heal (0x6FCCCA70) — ZERO-DIV!
  {
    id: 'b13-ama-impale-demonheal',
    name: 'k9-t3-b13-ama-impale-demonheal',
    batch: 'B13',
    expectedVas: ['D2Game:0x6FC6C9E0', 'D2Game:0x6FCCCA70'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b13-ama-impale-events.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1200,
      })
      driver.stepFrames(3)
      const equipFromInv = (code: string): void => {
        const eq = readPlayerInventoryItems(driver.adapter).find(
          (i) => i.isEquipped && i.bodyLoc === 4,
        )
        if (eq !== undefined) {
          driver.sendC2S(encodeC2sUnequipBodyLoc(4))
          driver.stepFrames(2)
          const cur = readPlayerInventoryItems(driver.adapter).find((i) => i.isCursor)
          if (cur !== undefined) {
            driver.sendC2S(encodeDropCursorItem(cur.unitId))
            driver.stepFrames(2)
          }
        }
        const it = readPlayerInventoryItems(driver.adapter).find(
          (i) => i.isInventory && i.code.trim() === code,
        )
        if (it === undefined) throw new Error(`Missing ${code} in b13-ama-impale-events.d2s`)
        driver.sendC2S(encodePickupInventoryToCursor(it.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeC2sEquipCursorItem(it.unitId, 4))
        driver.stepFrames(3)
      }
      equipFromInv('spr')
      takeWp(driver, 3)

      // (a) Impale (19) with spr -> 0x6FC6C9E0
      let mon = exploreUntilHostile(driver, 3, 400)
      if (mon === undefined) throw new Error('No hostile monster in L3 for Impale')
      driver.walkTo(mon.x, mon.y, {
        arrivalRadius: 2,
        maxFrames: 140,
        allowedLevelIds: new Set([3]),
      })
      driver.selectSkill('left', 19)
      driver.stepFrames(2)
      for (let k = 0; k < 3; k++) {
        const cur = readActiveUnits(driver.adapter).monsters.find(
          (m) => m.unitId === mon!.unitId && !m.isDead,
        )
        if (cur === undefined) break
        driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
        driver.stepFrames(42)
      }

      // (b) Dark Clan Crusher (9cl, demon-heal) -> 0x6FCCCA70
      equipFromInv('9cl')
      driver.selectSkill('left', 0)
      driver.stepFrames(2)
      for (let k = 0; k < 3; k++) {
        mon = exploreUntilHostile(driver, 3, 200)
        if (mon === undefined) break
        driver.walkTo(mon.x, mon.y, {
          arrivalRadius: 2,
          maxFrames: 120,
          allowedLevelIds: new Set([3]),
        })
        driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, mon.unitId))
        driver.stepFrames(18)
      }
      driver.stepFrames(10)
      return driver.finishAndExport('k9-t3-b13-ama-impale-demonheal', {
        description:
          'K9-T3 B13: Amazon Impale weapon durability (0x6FC6C9E0) and Dark Clan Crusher demon-heal (0x6FCCCA70) (#2126)',
      }).bundle
    },
  },

  // 9b. B13: Tomb Reaver Reanimate (0x6FCCF210, 0x6FCCE200) — pending TS kernel parity fix (0x69+0xA7 0xAD ordering vs DLL 0xAC/0xAA/0x6D/0x69)
  {
    id: 'b13-ama-reanimate',
    name: 'k9-t3-b13-ama-reanimate',
    batch: 'B13',
    expectedVas: ['D2Game:0x6FCCF210', 'D2Game:0x6FCCE200'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b13-ama-impale-events.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1200,
      })
      driver.stepFrames(3)
      const it = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && i.code.trim() === '7pa',
      )
      if (it === undefined) throw new Error('Missing 7pa in b13-ama-impale-events.d2s')
      driver.sendC2S(encodePickupInventoryToCursor(it.unitId))
      driver.stepFrames(2)
      driver.sendC2S(encodeC2sEquipCursorItem(it.unitId, 4))
      driver.stepFrames(3)
      takeWp(driver, 3)
      driver.selectSkill('left', 0)
      driver.stepFrames(2)
      for (let k = 0; k < 4; k++) {
        const mon = exploreUntilHostile(driver, 3, 250)
        if (mon === undefined) break
        driver.walkTo(mon.x, mon.y, {
          arrivalRadius: 2,
          maxFrames: 120,
          allowedLevelIds: new Set([3]),
        })
        driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, mon.unitId))
        driver.stepFrames(22)
      }
      driver.stepFrames(40)
      return driver.finishAndExport('k9-t3-b13-ama-reanimate', {
        description:
          'K9-T3 B13: Tomb Reaver reanimate schedule+spawn (0x6FCCF210, 0x6FCCE200) (#2126)',
      }).bundle
    },
  },

  // 11. B11: Act 2 quest item drop (0x6FCE3E10) + Sewers L3 (L49) Horadric Scroll Chest Obj 355 (0x6FCEA290, 0x6FCE3FC0)
  {
    id: 'b11-a2-sewers-drop',
    name: 'k9-t3-b11-a2-sewers-drop',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FCE3E10', 'D2Game:0x6FCEA290', 'D2Game:0x6FCE3FC0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b15-a2-to-a1.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 3000,
      })
      driver.stepFrames(3)
      // 1. Drop Horadric Cube (box), Viper Amulet (vip), Staff of Kings (msf) -> ACT2Q2_Callback_ClearDroppedStaffItemQuestFlags (0x6FCE3E10)
      for (const code of ['box', 'vip', 'msf']) {
        const it = readPlayerInventoryItems(driver.adapter).find(
          (i) => i.isInventory && i.code.trim() === code,
        )
        if (it !== undefined) {
          driver.sendC2S(encodePickupInventoryToCursor(it.unitId))
          driver.stepFrames(2)
          driver.sendC2S(encodeDropCursorItem(it.unitId))
          driver.stepFrames(3)
        }
      }
      // 2. WP to L48 Sewers L2 -> descend to L49 Sewers L3 -> operate Obj 355 (Horadric Scroll Chest) -> 0x6FCEA290, 0x6FCE3FC0
      takeWp(driver, 48)
      navigateAct2ToLevel(driver, 49, [], { stepMaxFrames: 800 })
      if (driver.observePlayer().areaId !== 49) {
        throw new Error(`Failed to enter L49 Sewers L3 (at L${driver.currentAreaId})`)
      }
      let obj355 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 355)
      for (const r of readGeneratedLevelRooms(driver.adapter, 49)) {
        if (obj355 !== undefined) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 60,
          allowedLevelIds: new Set([49]),
        })
        obj355 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 355)
      }
      if (obj355 === undefined) throw new Error('Obj 355 (Horadric Scroll Chest) not found in L49')
      driver.walkTo(obj355.x, obj355.y, {
        arrivalRadius: 2,
        maxFrames: 800,
        allowedLevelIds: new Set([49]),
      })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj355.unitId))
      driver.stepFrames(10)
      return driver.finishAndExport('k9-t3-b11-a2-sewers-drop', {
        description:
          'K9-T3 B11: Act 2 quest item drop (0x6FCE3E10) and Sewers L3 Obj 355 Horadric Scroll Chest (0x6FCEA290, 0x6FCE3FC0) (#2126)',
      }).bundle
    },
  },

  // 12. B11: Act 3 Travincal (L83) Durance of Hate Stairs Obj 386 (OpFn=50 -> 0x6FC8F4F0)
  {
    id: 'b11-a3-durance-stairs',
    name: 'k9-t3-b11-a3-durance-stairs',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FC8F4F0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8a-a3-wp-durance2.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1600,
      })
      driver.stepFrames(3)
      takeWp(driver, 83)
      let obj386 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 386)
      for (const r of readGeneratedLevelRooms(driver.adapter, 83)) {
        if (obj386 !== undefined) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 70,
          allowedLevelIds: new Set([83]),
        })
        obj386 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 386)
      }
      if (obj386 === undefined) throw new Error('Obj 386 (Durance Stairs) not found in L83')
      driver.walkTo(obj386.x, obj386.y, {
        arrivalRadius: 2,
        maxFrames: 500,
        allowedLevelIds: new Set([83]),
      })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj386.unitId))
      driver.stepFrames(15)
      if (driver.currentAreaId !== 100) {
        throw new Error(`Expected descent into L100 via Obj 386 (at L${driver.currentAreaId})`)
      }
      return driver.finishAndExport('k9-t3-b11-a3-durance-stairs', {
        description:
          'K9-T3 B11: Act 3 Travincal (L83) Durance of Hate Stairs Obj 386 (OpFn=50 -> 0x6FC8F4F0 -> 0x6FC8DFC0) (#2126)',
      }).bundle
    },
  },

  // 13. B11: Gem Shrine (Shrines.txt code=18 -> 0x6FC8B430 -> ACT2Q2_SpawnCubeDropItemAndRemoveOld 0x6FC8B070) in L79 Lower Kurast (mapSeed=5)
  {
    id: 'b11-gem-shrine',
    name: 'k9-t3-b11-gem-shrine',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FC8B070'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b8-a1-shrine-hunter.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 7,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 900,
      })
      driver.stepFrames(3)
      driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 400 })
      const getShrineFn = (uid: number): number => {
        const m = driver.adapter.bridge.m
        const pGame = driver.adapter.bridge.pGame
        let p = m.u32((pGame + 0x1520 + (uid & 0x7f) * 4) >>> 0) >>> 0
        while (p !== 0 && (m.u32((p + 0x0c) >>> 0) >>> 0) !== (uid >>> 0)) {
          p = m.u32((p + 0xe4) >>> 0) >>> 0
        }
        const pData = p !== 0 ? m.u32((p + 0x14) >>> 0) >>> 0 : 0
        const pTxt = pData !== 0 ? m.u32((pData + 8) >>> 0) >>> 0 : 0
        const code = pTxt !== 0 ? m.u8(pTxt) : -1
        return code >= 0 && code < 30 ? m.u32((0x6fd1a5f8 + code * 12) >>> 0) >>> 0 : 0
      }
      let gemShrine: ObservedObject | undefined
      for (const r of readGeneratedLevelRooms(driver.adapter, 2)) {
        if (driver.frame > 750) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 14,
          maxFrames: 20,
          allowedLevelIds: new Set([2]),
        })
        gemShrine = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 2 && o.operateFn === 2 && getShrineFn(o.unitId) === 0x6fc8b430,
        )
        if (gemShrine !== undefined) break
      }
      if (gemShrine === undefined) {
        throw new Error('Gem Shrine (0x6FC8B430) not found in L2 on mapSeed=7')
      }
      driver.walkTo(gemShrine.x, gemShrine.y, {
        arrivalRadius: 2,
        maxFrames: 180,
        allowedLevelIds: new Set([2]),
      })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, gemShrine.unitId))
      driver.stepFrames(15)
      return driver.finishAndExport('k9-t3-b11-gem-shrine', {
        description:
          'K9-T3 B11: Blood Moor (L2, mapSeed=7) Gem Shrine via OBJECTS_OperateGemShrine -> ACT2Q2_SpawnCubeDropItemAndRemoveOld (0x6FC8B070) (#2126)',
      }).bundle
    },
  },

  // 14. B11: Act 2 Town (L40) Jerhyn Palace AI near-player scan (ACT2Q4_UnitIterate_CheckNearHorazonTome 0x6FCE31C0)
  {
    id: 'b11-a2-jerhyn',
    name: 'k9-t3-b11-a2-jerhyn',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FCE31C0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b11-a2-jerhyn-duriel.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 400,
      })
      driver.stepFrames(3)
      driver.walkTo(5068, 5082, { arrivalRadius: 4, maxFrames: 250 })
      driver.stepFrames(40)
      return driver.finishAndExport('k9-t3-b11-a2-jerhyn', {
        description:
          'K9-T3 B11: Act 2 Town (L40) Jerhyn palace AI override (0x6FCE8990 -> ACT2Q4_UnitIterate_CheckNearHorazonTome 0x6FCE31C0) with Radament done and Tainted Sun active (#2126)',
      }).bundle
    },
  },

  // 15. B11: Act 3 Town Alkor 0x225 (0x6FD05370) + Cain 0x21F Khalim's Will (0x6FD06D90, 0x6FD06420)
  {
    id: 'b11-a3-alkor-cain',
    name: 'k9-t3-b11-a3-alkor-cain',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FD05370', 'D2Game:0x6FD06D90', 'D2Game:0x6FD06420'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8a-a3-wp-kurast-trav.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 1200,
      })
      driver.stepFrames(3)
      const openTownNpc = (cls: number): ObservedMonster => {
        let npc = readActiveUnits(driver.adapter).monsters.find((m) => m.classId === cls)
        if (npc === undefined) {
          for (const r of readGeneratedLevelRooms(driver.adapter, 75)) {
            driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
              arrivalRadius: 8,
              maxFrames: 90,
            })
            npc = readActiveUnits(driver.adapter).monsters.find((m) => m.classId === cls)
            if (npc !== undefined) break
          }
        }
        if (npc === undefined) throw new Error(`NPC ${cls} not found in L75`)
        driver.walkTo(npc.x, npc.y, { arrivalRadius: 3, maxFrames: 200 })
        driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, npc.unitId))
        driver.stepFrames(5)
        driver.sendC2S(encodeNpcInit(npc.unitId))
        driver.stepFrames(3)
        return npc
      }
      const alkor = openTownNpc(254)
      driver.sendC2S(encodeNpcQuestMessage(alkor.unitId, 0x225))
      driver.stepFrames(6)
      closeNpcDialog(driver, alkor.unitId)
      const cain = openTownNpc(245)
      driver.sendC2S(encodeNpcQuestMessage(cain.unitId, 0x21f))
      driver.stepFrames(6)
      closeNpcDialog(driver, cain.unitId)
      driver.stepFrames(4)
      return driver.finishAndExport('k9-t3-b11-a3-alkor-cain', {
        description:
          'K9-T3 B11: Act 3 Kurast Docks Alkor scroll 0x225 (0x6FD05370) and Cain scroll 0x21F Khalims Will (0x6FD06D90, 0x6FD06420) (#2126)',
      }).bundle
    },
  },

  // 16. B11: Act 2 Sewers L3 (L49) Horadric Scroll Chest Obj 355 (0x6FCEA290 -> 0x6FCE3FC0)
  {
    id: 'b11-a2-sewers-obj355',
    name: 'k9-t3-b11-a2-sewers-obj355',
    batch: 'B11',
    expectedVas: ['D2Game:0x6FCEA290', 'D2Game:0x6FCE3FC0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b15-a2-to-a1.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 2400,
      })
      driver.stepFrames(3)
      driver.walkTo(5068, 5082, { arrivalRadius: 4, maxFrames: 250 })
      if (!driver.useWaypoint(48, { maxFrames: 250 }) || driver.currentAreaId !== 48) {
        throw new Error(`Failed WP->L48 (at L${driver.currentAreaId})`)
      }
      navigateAct2ToLevel(driver, 49, [], { stepMaxFrames: 800 })
      if (driver.observePlayer().areaId !== 49) {
        throw new Error(`Failed to enter L49 Sewers L3 (at L${driver.currentAreaId})`)
      }
      let obj355 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 355)
      for (const r of readGeneratedLevelRooms(driver.adapter, 49)) {
        if (obj355 !== undefined) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 60,
          allowedLevelIds: new Set([49]),
        })
        obj355 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 355)
      }
      if (obj355 === undefined) throw new Error('Obj 355 not found in L49')
      driver.walkTo(obj355.x, obj355.y, {
        arrivalRadius: 2,
        maxFrames: 800,
        allowedLevelIds: new Set([49]),
      })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj355.unitId))
      driver.stepFrames(10)
      const obj355After = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj355!.unitId)
      if (obj355After === undefined || obj355After.animMode === 0) {
        throw new Error(`Obj 355 did not open in L49 (mode=${obj355After?.animMode})`)
      }
      return driver.finishAndExport('k9-t3-b11-a2-sewers-obj355', {
        description:
          'K9-T3 B11: Act 2 Sewers L3 (L49) Horadric Scroll Chest Obj 355 (ACT2Q2_OperateHoradricScrollChest 0x6FCEA290 -> 0x6FCE3FC0) (#2126)',
      }).bundle
    },
  },

  // 17. B11 + B13: Classic Act 4 Diablo kill + 90s Endgame Timer with Tyrael dialog open (0x6FCDBCE0, 0x6FCDB4F0, 0x6FC58930, 0x6FCDCB90, 0x6FCAAD10)
  {
    id: 'b11-classic-diablo-endgame',
    name: 'k9-t3-b11-classic-diablo-endgame',
    batch: 'B11',
    expectedVas: [
      'D2Game:0x6FCDBCE0',
      'D2Game:0x6FCDB4F0',
      'D2Game:0x6FC58930',
      'D2Game:0x6FCDCB90',
      'D2Game:0x6FCAAD10',
    ],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b11-classic-diablo-cube.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 22222,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 7500,
      })
      const drinkSorcPotions = (minMp = 50, minHpPct = 58): void => {
        const p = driver.observePlayer()
        if (p.hp <= 0) return
        if (p.hp * 100 < p.maxHp * minHpPct) {
          const rvl = readPlayerInventoryItems(driver.adapter).find(
            (i) => i.isInventory && i.code === 'rvl',
          )
          if (rvl !== undefined) {
            driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p.x, p.y))
            driver.stepFrames(1)
            return
          }
          driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 45 })
        }
        const p2 = driver.observePlayer()
        if (p2.mana < minMp) {
          const mp = readPlayerInventoryItems(driver.adapter).find(
            (i) => i.isInventory && (i.code === 'mp5' || i.code === 'mp4'),
          )
          if (mp !== undefined) {
            driver.sendC2S(encodeUseInventoryItem(mp.unitId, p2.x, p2.y))
            driver.stepFrames(1)
            return
          }
          if (p2.mana < 26) {
            const rvl = readPlayerInventoryItems(driver.adapter).find(
              (i) => i.isInventory && i.code === 'rvl',
            )
            if (rvl !== undefined) {
              driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p2.x, p2.y))
              driver.stepFrames(1)
            }
          }
        }
      }
      const findSafeWalkable = (
        tx: number,
        ty: number,
        maxR = 8,
        reqLevel?: number,
        avoidHostiles = true,
      ): { readonly x: number; readonly y: number } | null => {
        const grid = readLoadedCollisionGrid(driver.adapter)
        const foes = avoidHostiles
          ? readActiveUnits(driver.adapter).monsters.filter((m) => m.isHostile && !m.isDead)
          : []
        let hasBest = false
        let bestX = 0
        let bestY = 0
        let bestScore = Number.NEGATIVE_INFINITY
        for (let r = 0; r <= maxR; r++) {
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
              const x = tx + dx
              const y = ty + dy
              if (reqLevel !== undefined && grid.getLevelIdAt(x, y) !== reqLevel) continue
              if (!grid.isWalkable(x, y, 0x1c09)) continue
              let minD = 20
              for (const f of foes) {
                const d = Math.hypot(f.x - x, f.y - y)
                if (d < minD) minD = d
              }
              const score = Math.min(minD, 10) * 3 - r
              if (!hasBest || score > bestScore) {
                hasBest = true
                bestX = x
                bestY = y
                bestScore = score
              }
            }
          }
          if (hasBest && bestScore >= 22) break
        }
        return hasBest ? { x: bestX, y: bestY } : null
      }
      const waitCastWithHeal = (maxF = 16, minHpPct = 58): void => {
        for (let i = 0; i < maxF; i += 3) {
          driver.stepFrames(Math.min(3, maxF - i))
          drinkSorcPotions(45, minHpPct)
          const p = driver.observePlayer()
          if (p.hp <= 0) return
          if (i >= 11 && (p.animMode === 1 || p.animMode === 5)) return
        }
      }
      const teleportToCoord = (
        tx: number,
        ty: number,
        stopDist = 8,
        maxHops = 18,
        reqLevel?: number,
        avoidHostiles = true,
      ): boolean => {
        driver.selectSkill('right', 54)
        for (let h = 0; h < maxHops; h++) {
          drinkSorcPotions(45, 58)
          const p = driver.observePlayer()
          if (p.hp <= 0) return false
          if (p.mana < 26) {
            waitCastWithHeal(18)
            continue
          }
          const dx = tx - p.x
          const dy = ty - p.y
          const dist = Math.hypot(dx, dy)
          if (dist <= stopDist) return true
          let moved = false
          for (const stepLen of [22, 16, 10]) {
            const s = Math.min(stepLen, dist) / dist
            const spot = findSafeWalkable(
              Math.round(p.x + dx * s),
              Math.round(p.y + dy * s),
              6,
              reqLevel,
              avoidHostiles,
            )
            if (spot === null || (spot.x === p.x && spot.y === p.y)) continue
            driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
            waitCastWithHeal(16)
            const p2 = driver.observePlayer()
            if (Math.hypot(p2.x - p.x, p2.y - p.y) >= 2) {
              moved = true
              break
            }
          }
          if (!moved) {
            const ang = Math.atan2(dy, dx)
            for (const da of [0.8, -0.8, 1.4, -1.4]) {
              const spot = findSafeWalkable(
                Math.round(p.x + Math.cos(ang + da) * 14),
                Math.round(p.y + Math.sin(ang + da) * 14),
                5,
                reqLevel,
                avoidHostiles,
              )
              if (spot === null) continue
              driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
              waitCastWithHeal(16)
              if (Math.hypot(driver.observePlayer().x - p.x, driver.observePlayer().y - p.y) >= 3) {
                moved = true
                break
              }
            }
            if (!moved) {
              driver.walkTo(tx, ty, {
                maxFrames: 45,
                arrivalRadius: Math.max(stopDist, 10),
                engageBlockingMonsters: false,
              })
              drinkSorcPotions(45, 58)
              driver.selectSkill('right', 54)
            }
          }
        }
        const pf = driver.observePlayer()
        return Math.hypot(tx - pf.x, ty - pf.y) <= stopDist
      }
      const isUniqueOrSuperUnique = (unitId: number): boolean => {
        const m = driver.adapter.bridge.m
        const pGame = driver.adapter.bridge.pGame
        let pU = m.u32((pGame + 0x1320 + (unitId & 0x7f) * 4) >>> 0) >>> 0
        while (pU !== 0 && m.u32((pU + 0x0c) >>> 0) !== (unitId >>> 0)) {
          pU = m.u32((pU + 0xe4) >>> 0) >>> 0
        }
        const pMonData = pU !== 0 ? m.u32((pU + 0x14) >>> 0) >>> 0 : 0
        return pMonData !== 0 && (m.u8((pMonData + 0x16) >>> 0) & 0x0a) !== 0
      }

      driver.stepFrames(3)
      driver.useWaypoint(107, { maxFrames: 400 })
      for (const [wx, wy] of [
        [7794, 5860],
        [7794, 5770],
        [7794, 5670],
        [7794, 5555],
        [7793, 5460],
        [7793, 5370],
        [7793, 5293],
      ] as const) {
        if (driver.observePlayer().y > wy + 12) teleportToCoord(wx, wy, 14, 10)
      }
      const wings = [
        {
          entry: [7735, 5293],
          probes: [[7685, 5293], [7655, 5275], [7655, 5315]],
          plainSeal: 395,
          bossSeal: 396,
          bossClassId: 306,
          gather: [7700, 5293],
        },
        {
          entry: [7793, 5235],
          probes: [[7793, 5190], [7773, 5155], [7815, 5155]],
          plainSeal: 0,
          bossSeal: 394,
          bossClassId: 312,
          gather: [7793, 5205],
        },
        {
          entry: [7850, 5293],
          probes: [[7895, 5293], [7915, 5275], [7915, 5315], [7893, 5313]],
          plainSeal: 393,
          bossSeal: 392,
          bossClassId: 362,
          gather: [7880, 5293],
        },
      ] as const
      const popSeal = (cls: number, probes: readonly (readonly [number, number])[]): void => {
        let obj = readActiveUnits(driver.adapter).objects.find(
          (o) => o.levelId === 108 && o.classId === cls,
        )
        for (const [px, py] of probes) {
          if (obj !== undefined) break
          teleportToCoord(px, py, 10, 8, 108)
          obj = readActiveUnits(driver.adapter).objects.find(
            (o) => o.levelId === 108 && o.classId === cls,
          )
        }
        if (obj === undefined || obj.animMode !== 0) return
        teleportToCoord(obj.x, obj.y, 12, 8, 108)
        driver.selectSkill('right', 43)
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_OBJECT, obj.unitId))
        waitCastWithHeal(16)
        const after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj!.unitId)
        if (after !== undefined && after.animMode === 0) {
          teleportToCoord(obj.x, obj.y, 3, 5, 108, false)
          driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
          waitCastWithHeal(22)
        }
      }
      for (const w of wings) {
        teleportToCoord(w.entry[0], w.entry[1], 10, 10, 108)
        if (w.plainSeal !== 0) popSeal(w.plainSeal, w.probes)
        popSeal(w.bossSeal, w.probes)
        teleportToCoord(w.gather[0], w.gather[1], 10, 6, 108)
        const end = driver.frame + 900
        let killedSu = false
        let probeIdx = 0
        while (driver.frame < end && driver.observePlayer().hp > 0) {
          drinkSorcPotions(50, 58)
          const p = driver.observePlayer()
          const all = readActiveUnits(driver.adapter).monsters.filter(
            (x) =>
              x.isHostile &&
              !x.isDead &&
              x.hp > 0 &&
              x.levelId === 108 &&
              x.classId === w.bossClassId &&
              Math.hypot(x.x - w.gather[0], x.y - w.gather[1]) < 140,
          )
          const target = all.find((x) => isUniqueOrSuperUnique(x.unitId)) ?? all[0]
          if (target === undefined) {
            if (!killedSu && probeIdx < w.probes.length) {
              const [px, py] = w.probes[probeIdx++]!
              teleportToCoord(px, py, 10, 5, 108)
              waitCastWithHeal(10)
              continue
            }
            break
          }
          const wasSu = isUniqueOrSuperUnique(target.unitId)
          const dist = Math.hypot(target.x - p.x, target.y - p.y)
          if (dist < 7) {
            const dx = 7793 - target.x
            const dy = 5293 - target.y
            const len = Math.max(1, Math.hypot(dx, dy))
            teleportToCoord(
              Math.round(target.x + (dx / len) * 14),
              Math.round(target.y + (dy / len) * 14),
              5,
              2,
              108,
            )
          } else if (dist > 17) {
            teleportToCoord(target.x, target.y, 13, 3, 108)
            continue
          }
          driver.selectSkill('right', 64)
          driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
          waitCastWithHeal(16)
          const cur = readActiveUnits(driver.adapter).monsters.find(
            (x) => x.unitId === target.unitId,
          )
          if (cur !== undefined && !cur.isDead && cur.hp > 0) {
            driver.selectSkill('right', 47)
            driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
            waitCastWithHeal(15)
          }
          const after = readActiveUnits(driver.adapter).monsters.find(
            (x) => x.unitId === target.unitId,
          )
          if (wasSu && (after === undefined || after.isDead || after.hp <= 0)) {
            killedSu = true
            break
          }
        }
        teleportToCoord(7793, 5293, 12, 10, 108)
      }
      teleportToCoord(7793, 5308, 8, 6, 108)
      for (let i = 0; i < 45; i++) {
        if (readActiveUnits(driver.adapter).monsters.some((x) => x.classId === 243)) break
        waitCastWithHeal(12)
      }
      let ang = Math.PI * 0.5
      let killedFrame = -1
      for (let s = 0; s < 120 && driver.frame < 4600; s++) {
        drinkSorcPotions(50, 58)
        const p = driver.observePlayer()
        if (p.hp <= 0) throw new Error('Died fighting Classic Diablo')
        const dNow = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
        if (dNow === undefined || dNow.isDead || dNow.hp <= 0) {
          killedFrame = driver.frame
          break
        }
        driver.selectSkill('right', 64)
        driver.sendC2S(encodeRightSkillOnLocation(dNow.x, dNow.y))
        waitCastWithHeal(16)
        const d2 = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
        if (d2 === undefined || d2.isDead || d2.hp <= 0) {
          killedFrame = driver.frame
          break
        }
        if (d2.hp > 600 && Math.hypot(d2.x - p.x, d2.y - p.y) <= 10) {
          driver.selectSkill('right', 42)
          driver.sendC2S(encodeRightSkillOnLocation(d2.x, d2.y))
          waitCastWithHeal(15)
        } else {
          driver.selectSkill('right', 47)
          driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, d2.unitId))
          waitCastWithHeal(15)
        }
        ang += 1.15
        const spot = findSafeWalkable(
          Math.round(d2.x + Math.cos(ang) * 13),
          Math.round(d2.y + Math.sin(ang) * 13),
          4,
          108,
          false,
        )
        if (spot !== null && driver.observePlayer().mana >= 26) {
          driver.selectSkill('right', 54)
          driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
          waitCastWithHeal(16)
        }
      }
      if (killedFrame < 0) throw new Error('Failed to kill Classic Diablo')
      const tbk = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && (i.code === 'tbk' || i.code === 'tsc'),
      )
      if (tbk === undefined) throw new Error('Missing tbk in b11-classic-diablo-cube.d2s')
      const pEnd = driver.observePlayer()
      driver.sendC2S(encodeUseInventoryItem(tbk.unitId, pEnd.x, pEnd.y))
      driver.stepFrames(24)
      const tp = readActiveUnits(driver.adapter).objects.find(
        (o) => o.classId === 59 && o.levelId === 108,
      )
      if (tp === undefined || !driver.enterPortal(tp.unitId, { maxFrames: 140 })) {
        throw new Error('Failed to TP back to L103')
      }
      if (!driver.talkToNpc(367, { maxFrames: 300, closeAfter: false })) {
        throw new Error('Failed to open Tyrael (367) in L103')
      }
      const targetF = killedFrame + 2270
      if (targetF > driver.frame) driver.stepFrames(targetF - driver.frame)
      return driver.finishAndExport('k9-t3-b11-classic-diablo-endgame', {
        description:
          'K9-T3 B11+B13: Classic Act 4 Diablo kill + 90s endgame timer with Tyrael dialog open hitting 0x6FCDBCE0, 0x6FCDB4F0, 0x6FC58930, 0x6FCDCB90, 0x6FCAAD10 (#2126)',
      }).bundle
    },
  },

  // 18. B13 + B11: Act 4 L104 17-Death Corpse Overflow (0x6FC98FA0) + Cursor Item Death (0x6FC97D90) + Open-Cube Death (0x6FC91270)
  {
    id: 'b13-corpse17-cursor-cube-death',
    name: 'k9-t3-b13-corpse17-cursor-cube-death',
    batch: 'B13',
    expectedVas: ['D2Game:0x6FC97D90', 'D2Game:0x6FC91270', 'D2Game:0x6FC98FA0'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b13-lv1-corpse17-cube.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 7000,
      })
      const tracker = attachStoreItemTracker(driver)
      driver.stepFrames(3)

      // 1. WP to L1 -> Shift-buy tsc from Akara (148) to fill tbk to 20 scrolls -> WP back to L103
      driver.useWaypoint(1, { maxFrames: 200 })
      const akara = walkToNpcAndOpen(driver, 148)
      tracker.clear()
      driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, akara.unitId, 0))
      driver.stepFrames(8, () => tracker.storeItems.size > 0)
      const storeTsc = [...tracker.storeItems.values()].find((i) => i.code.trim() === 'tsc')
      if (storeTsc === undefined) throw new Error('Akara missing tsc')
      driver.sendC2S(encodeNpcShiftBuyItem(akara.unitId, storeTsc.itemId))
      driver.stepFrames(4)
      closeNpcDialog(driver, akara.unitId)
      driver.useWaypoint(103, { maxFrames: 250 })

      // 2. Walk down L103 EAST_STAIRS into L104 Outer Steppes and locate non-spawner melee killers
      driver.walkTo(5148, 5042, {
        arrivalRadius: 6,
        maxFrames: 180,
        allowedLevelIds: new Set([103, 104]),
      })
      driver.navigateToAdjacentOutdoorLevel(104, {
        maxFrames: 250,
        penetrateSubtiles: 12,
        engageBlockingMonsters: false,
      })
      const isKiller = (m: ObservedMonster): boolean =>
        m.levelId === 104 &&
        m.isHostile &&
        !m.isDead &&
        m.classId !== 298 &&
        m.classId !== 299 &&
        m.classId !== 300
      for (let step = 0; step < 12; step++) {
        if (readActiveUnits(driver.adapter).monsters.some(isKiller)) break
        const p = driver.observePlayer()
        driver.walkTo(p.x + 28, p.y + (step % 2 === 0 ? 15 : -15), {
          arrivalRadius: 6,
          maxFrames: 60,
          allowedLevelIds: new Set([104]),
          stopWhen: () => readActiveUnits(driver.adapter).monsters.some(isKiller),
        })
      }
      const firstKiller = readActiveUnits(driver.adapter)
        .monsters.filter(isKiller)
        .sort(
          (a, b) =>
            Math.hypot(a.x - driver.observePlayer().x, a.y - driver.observePlayer().y) -
            Math.hypot(b.x - driver.observePlayer().x, b.y - driver.observePlayer().y),
        )[0]
      if (firstKiller === undefined) throw new Error('No melee killer found in L104')

      driver.walkTo(firstKiller.x, firstKiller.y, {
        arrivalRadius: 8,
        maxFrames: 250,
        allowedLevelIds: new Set([104]),
        stopWhen: () => {
          const c = driver.observePlayer()
          return (
            c.hp <= 0 ||
            readActiveUnits(driver.adapter).monsters.some(
              (m) => isKiller(m) && chebyshevDist(c.x, c.y, m.x, m.y) <= 8,
            )
          )
        },
      })
      const castTp = (): void => {
        const tbk = readPlayerInventoryItems(driver.adapter).find(
          (i) => i.isInventory && i.code.trim() === 'tbk',
        )
        const p = driver.observePlayer()
        if (tbk !== undefined && p.hp > 0) {
          driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p.x, p.y))
          driver.stepFrames(22)
        }
      }
      castTp()

      let deaths = 0
      for (let d = 1; d <= 17; d++) {
        if (d > 1) {
          const tp = readActiveUnits(driver.adapter).objects.find(
            (o) => o.classId === 59 && o.levelId === 103,
          )
          if (
            tp === undefined ||
            !driver.enterPortal(tp.unitId, { maxFrames: 160 }) ||
            driver.currentAreaId !== 104
          ) {
            throw new Error(`TP re-entry failed before death #${d} at F${driver.frame}`)
          }
          if (d < 17) castTp()
        }
        if (d === 1) {
          // Death #1: hold isc on cursor -> PLAYER_ClearCursorItemAndNotify42 (0x6FC97D90)
          const isc = readPlayerInventoryItems(driver.adapter).find(
            (i) => i.isInventory && i.code.trim() === 'isc',
          )
          if (isc !== undefined && driver.observePlayer().hp > 0) {
            driver.sendC2S(encodePickupInventoryToCursor(isc.unitId))
            driver.stepFrames(2)
          }
        } else if (d === 2) {
          // Death #2: open Horadric Cube (box) -> PLAYER_ClearActiveInteractOnDeath -> STASH_ClearKillerInfoAndRecountScrolls (0x6FC91270)
          const box = readPlayerInventoryItems(driver.adapter).find(
            (i) => i.isInventory && i.code.trim() === 'box',
          )
          const pp = driver.observePlayer()
          if (box !== undefined && pp.hp > 0) {
            driver.sendC2S(encodeUseInventoryItem(box.unitId, pp.x, pp.y))
            driver.stepFrames(3)
          }
        }
        for (let attempt = 0; attempt < 30; attempt++) {
          const pp = driver.observePlayer()
          if (pp.hp <= 0 || pp.animMode === 0 || pp.animMode === PLRMODE_DEAD) break
          const host = readActiveUnits(driver.adapter)
            .monsters.filter(isKiller)
            .sort((a, b) => Math.hypot(a.x - pp.x, a.y - pp.y) - Math.hypot(b.x - pp.x, b.y - pp.y))[0]
          if (host === undefined) break
          if (chebyshevDist(pp.x, pp.y, host.x, host.y) > 2) {
            driver.walkTo(host.x, host.y, {
              arrivalRadius: 1,
              maxFrames: 30,
              allowedLevelIds: new Set([104]),
              stopWhen: () => {
                const c = driver.observePlayer()
                return c.hp <= 0 || c.animMode === 0 || c.animMode === PLRMODE_DEAD
              },
            })
          } else {
            driver.stepFrames(20, () => {
              const c = driver.observePlayer()
              return c.hp <= 0 || c.animMode === 0 || c.animMode === PLRMODE_DEAD
            })
          }
        }
        const pDead = driver.observePlayer()
        if (pDead.hp > 0 && pDead.animMode !== 0 && pDead.animMode !== PLRMODE_DEAD) {
          throw new Error(`Failed to die on death #${d} at F${driver.frame}`)
        }
        deaths++
        driver.stepFrames(90, () => driver.observePlayer().animMode === PLRMODE_DEAD)
        if (d === 17) break
        driver.sendC2S(encodeResurrectPlayer())
        driver.stepFrames(15, () => driver.currentAreaId === 103 && driver.observePlayer().hp > 0)
      }
      if (deaths !== 17) throw new Error(`Expected 17 deaths, got ${deaths}`)
      driver.stepFrames(4)
      return driver.finishAndExport('k9-t3-b13-corpse17-cursor-cube-death', {
        description:
          'K9-T3 B13+B11: Act 4 L104 17-death corpse overflow (0x6FC98FA0), cursor-item death clear (0x6FC97D90), and open-cube death close (0x6FC91270) (#2126)',
      }).bundle
    },
  },

  // 10. B12: Lower Kurast (L79) Weapon Rack (0x6FC31E20/0x6FC2F8F0), Armor Stand (0x6FC31FB0/0x6FC2FA30), Locked Chest (0x6FCF4140) + empty-stack no-spare auto-equip check (0x6FD7F460)
  {
    id: 'b12-racks-locked',
    name: 'k9-t3-b12-racks-locked',
    batch: 'B12',
    expectedVas: [
      'D2Game:0x6FC2F8F0',
      'D2Game:0x6FC2FA30',
      'D2Game:0x6FC31E20',
      'D2Game:0x6FC31FB0',
      'D2Game:0x6FCF4140',
      'D2Common:0x6FD7F460',
    ],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b12-items-stack-cube-thrown.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 2400,
      })
      driver.stepFrames(3)

      // Drop spare tkf & unequip sst so throwing last qty=1 tkf in L79 takes !replaced -> 0x6FC98B60 -> D2Common:0x6FD7F460
      for (const bl of [5, 4]) {
        if (readPlayerInventoryItems(driver.adapter).some((i) => i.isEquipped && i.bodyLoc === bl)) {
          driver.sendC2S(encodeC2sUnequipBodyLoc(bl))
          driver.stepFrames(2)
          const cur = readPlayerInventoryItems(driver.adapter).find((i) => i.isCursor)
          if (cur !== undefined) {
            driver.sendC2S(encodeDropCursorItem(cur.unitId))
            driver.stepFrames(2)
          }
        }
      }
      const tkfs = readPlayerInventoryItems(driver.adapter).filter(
        (i) => i.isInventory && i.code.trim() === 'tkf',
      )
      if (tkfs.length >= 2) {
        // Drop spare stack (tkfs[1]) and equip qty=1 stack (tkfs[0])
        driver.sendC2S(encodePickupInventoryToCursor(tkfs[1]!.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeDropCursorItem(tkfs[1]!.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodePickupInventoryToCursor(tkfs[0]!.unitId))
        driver.stepFrames(2)
        driver.sendC2S(encodeC2sEquipCursorItem(tkfs[0]!.unitId, 4))
        driver.stepFrames(3)
      }

      takeWp(driver, 79)
      // Throw last tkf (qty=1, no spare in inv) -> MONSTER_AutoEquipInteractItem_6FC98B60 -> UNITS_GetInteractItemGuid (0x6FD7F460)
      driver.selectSkill('right', 2)
      driver.stepFrames(2)
      const p79 = driver.observePlayer()
      driver.sendC2S(encodeRightSkillOnLocation(p79.x + 5, p79.y))
      driver.stepFrames(18)

      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame
      const findObjPtr = (uid: number): number => {
        let p = m.u32((pGame + 0x1520 + (uid & 0x7f) * 4) >>> 0) >>> 0
        while (p !== 0) {
          if ((m.u32((p + 0x0c) >>> 0) >>> 0) === (uid >>> 0)) return p
          p = m.u32((p + 0xe4) >>> 0) >>> 0
        }
        return 0
      }
      const openNearestDoor = (): void => {
        const p = driver.observePlayer()
        const door = readActiveUnits(driver.adapter)
          .objects.filter(
            (o) => o.levelId === 79 && o.isClosedDoor && distSq(p.x, p.y, o.x, o.y) <= 25,
          )
          .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y))[0]
        if (door !== undefined) {
          driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
          driver.stepFrames(5)
        }
      }

      const operated = new Set<number>()
      let gotRack = false
      let gotStand = false
      let gotLocked = false
      const tryOperate = (): void => {
        for (const o of readActiveUnits(driver.adapter).objects) {
          if (o.levelId !== 79 || operated.has(o.unitId) || o.animMode !== 0) continue
          const pU = findObjPtr(o.unitId)
          const pData = pU !== 0 ? m.u32((pU + 0x14) >>> 0) >>> 0 : 0
          const locked =
            pData !== 0 &&
            (o.operateFn === 1 || o.operateFn === 3 || o.operateFn === 4) &&
            (m.u8((pData + 0x04) >>> 0) & 0x80) !== 0
          const isRack = (o.classId === 106 || o.classId === 107) && !gotRack
          const isStand = (o.classId === 104 || o.classId === 105) && !gotStand
          const isLock = locked && !gotLocked
          if (!isRack && !isStand && !isLock) continue
          operated.add(o.unitId)
          for (let attempt = 0; attempt < 3; attempt++) {
            driver.walkTo(o.x, o.y, {
              arrivalRadius: 2,
              maxFrames: 140,
              allowedLevelIds: new Set([79]),
            })
            openNearestDoor()
          }
          driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, o.unitId))
          driver.stepFrames(8)
          const after = readActiveUnits(driver.adapter).objects.find((x) => x.unitId === o.unitId)
          if (after !== undefined && after.animMode !== 0) {
            if (isRack) gotRack = true
            if (isStand) gotStand = true
            if (isLock) gotLocked = true
          }
        }
      }
      tryOperate()
      for (const r of readGeneratedLevelRooms(driver.adapter, 79)) {
        if (gotRack && gotStand && gotLocked) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          arrivalRadius: 8,
          maxFrames: 70,
          allowedLevelIds: new Set([79]),
        })
        tryOperate()
      }
      if (!gotRack || !gotStand || !gotLocked) {
        throw new Error(
          `L79 incomplete: rack=${gotRack} stand=${gotStand} locked=${gotLocked}`,
        )
      }
      return driver.finishAndExport('k9-t3-b12-racks-locked', {
        description:
          'K9-T3 B12: Lower Kurast (L79) Weapon Rack (0x6FC31E20/0x6FC2F8F0), Armor Stand (0x6FC31FB0/0x6FC2FA30), Locked Chest key consume (0x6FCF4140), and no-spare thrown auto-equip check (0x6FD7F460) (#2126)',
      }).bundle
    },
  },

  // 20. B15: Pending skill-on-unit target freed mid-run -> PLAYER_StartModeOnUnit(0x6FC98430) missing-unit log -> LOGGING_WriteLockedEntry (D2Common:0x6FD62C00)
  {
    id: 'b15-log-missing-target',
    name: 'k9-t3-b15-log-missing-target',
    batch: 'B15',
    expectedVas: ['D2Common:0x6FD62C00'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(T3_SAVES_DIR, 'b12-items-stack-cube-thrown.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 1,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 900,
      })
      driver.stepFrames(3)
      takeWp(driver, 3)
      const tbk = readPlayerInventoryItems(driver.adapter).find((i) => i.code === 'tbk')
      if (tbk === undefined) throw new Error('tbk not found in b12 save')
      const p0 = readPlayerState(driver.adapter)
      driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p0.x, p0.y))
      driver.stepFrames(10)
      const tp1 = readActiveUnits(driver.adapter).objects.find((o) => o.classId === 59 && o.levelId === 3)
      if (tp1 === undefined) throw new Error('TP1 (Obj 59) not spawned in L3')
      driver.walkTo(tp1.x + 12, tp1.y, {
        arrivalRadius: 3,
        maxFrames: 120,
        allowedLevelIds: new Set([3]),
      })
      // Select Kick (skillId=1 >= 0, allows UNIT_OBJECT target and melee range check -> 0x6FCEE120 pending target)
      driver.selectSkill('left', 1)
      driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_OBJECT, tp1.unitId))
      driver.stepFrames(2)
      // Open TP2 via C2S 0x20 UseInventoryItem (does NOT clear pendingTarget!) -> frees TP1 while player runs toward it!
      const p2 = readPlayerState(driver.adapter)
      driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p2.x, p2.y))
      // Upon arrival at TP1's old tile, 0x6FC99CE0 -> 0x6FC99D54 -> 0x6FC98430 sees SUNIT_GetServerUnit(2, tp1.id)==NULL -> calls D2Common:0x6FD62C00!
      driver.stepFrames(30)
      return driver.finishAndExport('k9-t3-b15-log-missing-target', {
        description:
          'K9-T3 B15: Cold Plains (L3) Kick pending-target on Town Portal freed mid-run by C2S 0x20 tome recast -> PLAYER_StartModeOnUnit missing-target LOGGING_WriteLockedEntry (D2Common:0x6FD62C00) (#2126)',
      }).bundle
    },
  },

  // 21. B15 (L2a): A5Q3 thaw Frozen Anya in L114 -> open Mon[527] dialogue (C2S 0x13+0x2F, stay open) -> send C2S 0x31(malahId, 0x4EA4) -> D2Game:0x6FC79180
  {
    id: 'b15-a5-anya-open-malah-scroll',
    name: 'k9-t3-b15-a5-anya-open-malah-scroll',
    batch: 'B15',
    expectedVas: ['D2Game:0x6FC79180'],
    build: (resolveAreaBootstrap) => {
      const d2s = new Uint8Array(readFileSync(join(K8_SAVES_DIR, 'k8b-a5-wp-crystalline-glacial.d2s')))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 10044,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 3200,
      })
      driver.stepFrames(3)

      // Locate Malah (Mon[513]) in L109 Harrogath and record her unitId before leaving town.
      const findMalah = (): ObservedMonster | undefined =>
        readActiveUnits(driver.adapter).npcs.find((n) => n.classId === 513 && n.levelId === 109)
      let malah = findMalah()
      if (malah === undefined) {
        for (const r of readGeneratedLevelRooms(driver.adapter, 109)) {
          driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
            arrivalRadius: 6,
            maxFrames: 180,
            stopWhen: () => findMalah() !== undefined,
          })
          malah = findMalah()
          if (malah !== undefined) break
        }
      }
      if (malah === undefined) throw new Error('Malah (Mon[513]) not found in L109')
      const malahUnitId = malah.unitId

      runAct5CatalogGoal(driver, {
        cellId: 'k9-t3-b15-a5-anya-open-malah-scroll',
        group: 'A5G2',
        title: 'A5Q3 thaw Frozen Anya in L114 (claimReward=false)',
        prereqSave: 'tests/fixtures/oracle/saves/k8/k8b-a5-wp-crystalline-glacial.d2s',
        seed: 10044,
        difficulty: 0,
        maxFrames: 2800,
        goal: 'quest-a5q3-prison-of-ice',
        targetLevels: [113, 114],
        expectedMonsters: [436, 447, 473, 501, 506],
        expectedSkills: [47, 53, 64],
        expectedQuestMilestones: [],
        params: {
          startWaypointAreaId: 113,
          primarySkillId: 64,
          claimReward: false,
        },
      })

      // Wait for Obj 460 Event 7 (0x6FC7E940) to spawn thawed Anya Mon[527] (drehyaiced) in L114.
      driver.stepFrames(80)
      const findAnya527 = (): ObservedMonster | undefined => {
        const units = readActiveUnits(driver.adapter)
        return (
          units.npcs.find((n) => n.classId === 527 && n.levelId === 114) ??
          units.monsters.find((m) => m.classId === 527 && m.levelId === 114)
        )
      }
      const anya527 = findAnya527()
      if (anya527 === undefined) {
        throw new Error(`Thawed Anya Mon[527] not found in L114 at F${driver.frame} (area=L${driver.currentAreaId})`)
      }
      driver.walkTo(anya527.x, anya527.y, {
        arrivalRadius: 2,
        maxFrames: 140,
        allowedLevelIds: new Set([114]),
      })
      const refreshedAnya = findAnya527() ?? anya527
      // Open dialogue with Mon[527] (C2S 0x13 + 0x2F) and DO NOT send C2S 0x30 so player stays
      // registered in pAnya527->pMonData->pInteract when C2S 0x31(malahUnitId, 0x4EA4) runs.
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, refreshedAnya.unitId))
      driver.stepFrames(8)
      driver.sendC2S(encodeNpcInit(refreshedAnya.unitId))
      driver.stepFrames(5)
      driver.sendC2S(encodeNpcQuestMessage(malahUnitId, 0x4ea4))
      driver.stepFrames(10)

      return driver.finishAndExport('k9-t3-b15-a5-anya-open-malah-scroll', {
        description:
          'K9-T3 B15: A5Q3 thaw Frozen Anya in L114 -> open Mon[527] dialogue -> C2S 0x31(malahId, 0x4EA4) -> ACT5Q3_SendQuest21State20Packet5D (D2Game:0x6FC79180) (#2126)',
      }).bundle
    },
  },
]

// ---------------------------------------------------------------------------
// Real-DLL Oracle + INT3 Verification Runner (Concurrency-Capped <= 2)
// ---------------------------------------------------------------------------

interface RunOutcome {
  readonly id: string
  readonly name: string
  readonly batch: string
  readonly zeroDivergence: boolean
  readonly frames: number
  readonly inputs: number
  readonly manifestEntry: PlayRecordingManifestEntry | null
  readonly hitExpectedVas: readonly string[]
  readonly missedExpectedVas: readonly string[]
  readonly hitW3TargetVas: readonly string[]
  readonly bonusUnreachedHits: readonly string[]
  readonly totalCoverHits: number
  readonly divergenceSummary: string | null
}

function runHeadlessOracleAsync(scenarioPath: string, outTracePath: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    delete env.ORACLE_PREFIX
    delete env.ORACLE_DISPLAY
    const child = spawn(RUN_HEADLESS_SCRIPT, [scenarioPath, outTracePath], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('close', (code) => {
      resolvePromise({ status: code ?? 1, stdout, stderr })
    })
  })
}

async function verifyAndProcessScenario(
  def: W3ScenarioDef,
  bundle: PlayRecordingBundle113c,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  scratchRoot: string,
  allSpUnreached: ReadonlySet<string>,
  opts: { readonly runOracle: boolean; readonly writeFixtures: boolean },
): Promise<RunOutcome> {
  // 1. Verify TS deterministic self-replay first
  const tsRes = replayPlayRecording113c(bundle, { resolveAreaBootstrap })
  if (tsRes.firstMismatch !== null) {
    throw new Error(`[${def.name}] TS self-replay mismatch: ${JSON.stringify(tsRes.firstMismatch)}`)
  }
  if (!opts.runOracle) {
    return {
      id: def.id,
      name: def.name,
      batch: def.batch,
      zeroDivergence: false,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      manifestEntry: null,
      hitExpectedVas: [],
      missedExpectedVas: [...def.expectedVas],
      hitW3TargetVas: [],
      bonusUnreachedHits: [],
      totalCoverHits: 0,
      divergenceSummary: 'oracle-skipped',
    }
  }

  // 2. Write ephemeral scenario with oracleS2cOutOfFrame=true AND oracleCover=[3, frames]
  const workDir = join(scratchRoot, def.name)
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const d2sPath = join(workDir, `${def.name}.d2s`)
  const scenarioPath = join(workDir, `${def.name}.json`)
  const tracePath = join(workDir, `${def.name}.dll-trace.ndjson`)
  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  const scJson = buildOracleScenarioJson(bundle, def.name, d2sPath)
  scJson.oracleCover = [3, bundle.scenario.frames]
  writeFileSync(scenarioPath, JSON.stringify(scJson, null, 2) + '\n')

  // 3. Run real 1.13c DLL under Wine
  const run = await runHeadlessOracleAsync(scenarioPath, tracePath)
  if (run.status !== 0 || !existsSync(tracePath)) {
    throw new Error(
      `[${def.name}] Real 1.13c Wine run failed (rc=${run.status}):\n${run.stderr.slice(-2500)}`,
    )
  }

  // 4. Parse & validate INT3 cover.ndjson
  const coverPath = `${tracePath}.d/cover.ndjson`
  if (!existsSync(coverPath)) {
    throw new Error(`[${def.name}] Missing cover.ndjson at ${coverPath}`)
  }
  const coverText = readFileSync(coverPath, 'utf8')
  const validatedCover = validateCoverageNdjson(coverText, def.name, {
    from: 3,
    to: bundle.scenario.frames,
  })
  const hitSet = new Set<string>()
  for (const line of coverText.split('\n').slice(1)) {
    if (!line.trim()) continue
    const row = JSON.parse(line) as { m: string; va: string }
    hitSet.add(`${row.m}:${row.va.toUpperCase()}`)
  }

  const expectedNorm = def.expectedVas.map((k) => {
    const [m, v] = k.split(':')
    return `${m}:${v!.toUpperCase()}`
  })
  const hitExpectedVas = expectedNorm.filter((k) => hitSet.has(k))
  const missedExpectedVas = expectedNorm.filter((k) => !hitSet.has(k))
  const hitW3TargetVas = [...hitSet].filter((k) => ALL_W3_TARGET_SET.has(k)).sort()
  const bonusUnreachedHits = [...hitSet]
    .filter((k) => allSpUnreached.has(k) && !ALL_W3_TARGET_SET.has(k))
    .sort()

  // 5. Compare real-DLL trace against TS bundle (S2C + s2cPre + unit-state)
  const rawTraceBytes = readFileSync(tracePath)
  const oracleText = rawTraceBytes.toString('utf8')
  const probe = createUnitStateProbe(oracleText)
  const replayRes = replayPlayRecording113c(bundle, {
    resolveAreaBootstrap,
    onBeforeReplay: probe.onBeforeReplay,
    onFrame: probe.onFrame,
    onAfterReplay: probe.onAfterReplay,
  })
  const stateDiv = probe.finish()
  if (replayRes.firstMismatch !== null) {
    throw new Error(`[${def.name}] TS replay with probe mismatch: ${JSON.stringify(replayRes.firstMismatch)}`)
  }
  const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
    expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
  })
  const violations = strictLockstepViolations(cmp)

  let divergenceSummary: string | null = null
  if (violations.length > 0 || cmp.firstDivergence !== null || stateDiv !== null) {
    const parts: string[] = []
    if (violations.length > 0) parts.push(`violations=[${violations.join('; ')}]`)
    if (cmp.firstDivergence !== null) {
      const d = cmp.firstDivergence
      parts.push(
        `s2cDiv@F${d.frame}(DLL=${d.oracle.slice(0, 4).join('|') || '<none>'} vs TS=${d.recording.slice(0, 4).join('|') || '<none>'})`,
      )
    }
    if (stateDiv !== null) {
      parts.push(
        `stateDiv@F${stateDiv.frame}(${stateDiv.kind}${stateDiv.field ? ':' + stateDiv.field : ''}${stateDiv.unitId != null ? ' id=' + stateDiv.unitId : ''} DLL=${stateDiv.oracle.slice(0, 2).join('|')} vs TS=${stateDiv.kernel.slice(0, 2).join('|')})`,
      )
    }
    divergenceSummary = parts.join(' ; ')
  }

  const zeroDivergence = divergenceSummary === null
  let manifestEntry: PlayRecordingManifestEntry | null = null
  if (zeroDivergence) {
    manifestEntry = validatePlayRecordingManifestEntry(
      {
        name: def.name,
        frames: bundle.scenario.frames,
        inputs: bundle.scenario.inputs.length,
        dllFramesCompared: cmp.framesCompared,
        dllMatchingFrames: cmp.matchingFrames,
        dllFirstDivergence: null,
        dllFirstStateDivergence: null,
        outcome: computePlayRecordingOutcome(null, null),
        cellId: def.name,
        group: 'K9-T3',
      },
      def.name,
    )
    if (opts.writeFixtures && (hitW3TargetVas.length > 0 || bonusUnreachedHits.length > 0)) {
      const destBundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${def.name}.d2play.json`)
      const destTracePath = join(BOT_PLAY_RECORDINGS_DIR, `${def.name}.dll-trace.ndjson.gz`)
      writeFileAtomic(destBundlePath, JSON.stringify(bundle))
      writeFileAtomic(destTracePath, deterministicGzipSync(rawTraceBytes))
      console.log(
        `  WROTE zero-div fixtures: ${relative(REPO_ROOT, destBundlePath)} + .dll-trace.ndjson.gz`,
      )
    }
  }

  // Clean ephemeral work subdir immediately
  rmSync(workDir, { recursive: true, force: true })

  return {
    id: def.id,
    name: def.name,
    batch: def.batch,
    zeroDivergence,
    frames: bundle.scenario.frames,
    inputs: bundle.scenario.inputs.length,
    manifestEntry,
    hitExpectedVas,
    missedExpectedVas,
    hitW3TargetVas,
    bonusUnreachedHits,
    totalCoverHits: validatedCover.hit,
    divergenceSummary,
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let onlyIds: Set<string> | null = null
  let runOracle = true
  let writeFixtures = false
  let concurrency = 2
  let scratchDir: string | null = null
  let reportOut: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--only') {
      onlyIds = new Set(argv[++i]!.split(',').map((s) => s.trim()).filter((s) => s.length > 0))
    } else if (a === '--no-oracle') {
      runOracle = false
    } else if (a === '--write-fixtures') {
      writeFixtures = true
    } else if (a === '--concurrency') {
      concurrency = Math.max(1, Math.min(2, Number.parseInt(argv[++i]!, 10)))
    } else if (a === '--scratch-dir') {
      scratchDir = resolve(argv[++i]!)
    } else if (a === '--report-out') {
      reportOut = resolve(argv[++i]!)
    } else {
      throw new Error(`Unknown arg: ${a}`)
    }
  }

  const selected = onlyIds === null ? SCENARIOS : SCENARIOS.filter((s) => onlyIds!.has(s.id) || onlyIds!.has(s.name))
  if (selected.length === 0) {
    throw new Error(`No scenarios matched --only=${[...(onlyIds ?? [])].join(',')}`)
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  const allSpUnreached = loadAllSpUnreachedSet()

  const ownedScratch = scratchDir === null
  const scratchRoot = scratchDir ?? mkdtempSync(join(tmpdir(), 'd2w-k9-t3-w3-'))
  mkdirSync(scratchRoot, { recursive: true })

  // Step 1: Build TS bundles serially (fast, deterministic)
  const built: Array<{ readonly def: W3ScenarioDef; readonly bundle: PlayRecordingBundle113c }> = []
  for (const def of selected) {
    console.log(`[record-k9-t3-w3] Building ${def.name} (${def.batch})...`)
    const bundle = def.build(resolveAreaBootstrap)
    console.log(`  built ${def.name}: ${bundle.scenario.frames} frames, ${bundle.scenario.inputs.length} inputs`)
    built.push({ def, bundle })
  }

  // Step 2: Verify via Wine INT3 with capped concurrency <= 2
  const outcomes: RunOutcome[] = []
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < built.length) {
      const idx = cursor++
      const { def, bundle } = built[idx]!
      const outcome = await verifyAndProcessScenario(
        def,
        bundle,
        resolveAreaBootstrap,
        scratchRoot,
        allSpUnreached,
        { runOracle, writeFixtures },
      )
      outcomes[idx] = outcome
      const tag = outcome.zeroDivergence ? 'ZERO-DIV' : 'DIVERGED'
      console.log(
        `[${tag}] ${outcome.name}: coverHits=${outcome.totalCoverHits} expected=${outcome.hitExpectedVas.length}/${def.expectedVas.length} w3Hits=[${outcome.hitW3TargetVas.join(', ')}] missed=[${outcome.missedExpectedVas.join(', ')}] bonus=[${outcome.bonusUnreachedHits.join(', ')}]${outcome.divergenceSummary ? '\n  DIV: ' + outcome.divergenceSummary : ''}`,
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, built.length) }, () => worker()))

  if (ownedScratch) {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  if (reportOut !== null) {
    writeFileSync(reportOut, JSON.stringify({ outcomes }, null, 2) + '\n')
    console.log(`[record-k9-t3-w3] Wrote outcome summary -> ${reportOut}`)
  }
}

main().catch((err) => {
  console.error('[record-k9-t3-w3] FATAL:', err instanceof Error ? err.stack : err)
  process.exit(1)
})
