#!/usr/bin/env npx tsx
/**
 * `#2126` (`[M3-W1]`): Deterministic Tier 3 real-DLL OOF + INT3 recording harness for
 * Waves 1–4 batches `B1..B5` (`77` LIVE D2Game VAs, `group: 'K9-T3'`).
 *
 * Batches:
 *   - `B1-NECRO-SUMMON-CURSE` (13 VAs): `k9-t3-b1-necro-core`, `k9-t3-b1-necro-bonewall`
 *   - `B2-ASSASSIN-MA-SHADOW` (10 VAs): `k9-t3-b2-ass-ma-charges`, `k9-t3-b2-ass-shadow-death`
 *   - `B3-AMAZON-SPEAR-JAV`   (12 VAs): `k9-t3-b3-ama-spear-jav`
 *   - `B4-BARB-DRUID-PAL-SORC`(26 VAs): `k9-t3-b4-barb`, `k9-t3-b4-druid`, `k9-t3-b4-pal`,
 *                                       `k9-t3-b4-sorc-items`, `k9-t3-b4-inferno-channel`
 *   - `B5-ACT2-MON-AND-OBJ`   (16 VAs): `k9-t3-b5-a2-objs`, `k9-t3-b5-explochest`,
 *                                       `k9-t3-b5-a2-monsters`, `k9-t3-b5-sandleaper-death`
 *
 * Strictly commits ONLY zero-divergence `.d2play.json` + deterministic `.dll-trace.ndjson.gz`
 * (`FLG=0x00, MTIME=0, OS=0x03`, `s2cOutOfFrame: true`, `strictLockstepViolations === []`).
 * Never edits `manifest.json` or `scenario-unreached.json`; emits structured manifest entries
 * and INT3 hit reports via `--report-out`.
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY npx tsx tools/oracle/record-k9-t3-w1.ts \
 *     [--dry-run-ts] [--only id1,id2,...] [--concurrency 2] [--rerecord-dll] \
 *     [--report-out <path.json>]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import { STATLIST_GetUnitStat113c, STATES_CheckState113c } from '../../src/server/common/statlist.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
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
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeC2sClearPlayerIntro,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sSwapCursorWithBodyItem,
  encodeC2sUnequipBodyLoc,
  encodeDropCursorItem,
  encodeHireMercenary,
  encodeInteractWithEntity,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodePickupInventoryToCursor,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeSelectSkill,
  encodeSpendSkillPoint,
  encodeUpdatePlayerPos,
  encodeUseInventoryItem,
  hasClearLine,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
  type SkillHand,
} from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  MANIFEST_COMBINED_FUNCTION_COUNT,
  PLAY_COVERAGE_FIRST_FRAME,
  checkDeterministicGzipHeader,
  validateCoverageNdjson,
} from './k6/collect-play-coverage.ts'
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
const SCENARIO_UNREACHED_PATH = join(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json')
const SAVES_K9_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const SAVES_T3_DIR = join(REPO_ROOT, 'tests/fixtures/oracle/saves/t3')
const LOG = '[record-k9-t3-w1]'

const DEFAULT_SEED = 12345
const EXPLO_CHEST_SEED = 12345
const SAND_LEAPER_SEED = 12347

const ACT1_UNDEAD_CLASSES: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 44, 45, 46, 170, 171, 172, 173, 174])
const ACT1_RANGED_CLASSES: ReadonlySet<number> = new Set([
  58, 59, 60, 61, 62, // fallenshaman
  63, 64, 65, 66, 67, // quillrat
  100, 101, 102, 103, 104, // corruptrogue2 (archer)
  170, 171, 172, 173, 174, // sk_archer
])
const SAND_LEAPER_CLASSES: ReadonlySet<number> = new Set([78, 79, 80, 81, 82, 629, 630])
const CLAW_VIPER_CLASSES: ReadonlySet<number> = new Set([73, 74, 75, 76, 77])
const SAND_MAGGOT_CLASSES: ReadonlySet<number> = new Set([68, 69, 70, 71, 72])
const SWARM_CLASSES: ReadonlySet<number> = new Set([87, 88, 89, 90])
const BONE_WALL_PRISON_CLASSES: ReadonlySet<number> = new Set([340, 341, 342, 343, 344])
const INFERNO_MON_CLASSES: ReadonlySet<number> = new Set([278, 279, 280, 281, 282, 360, 361, 362])
const ITEM_TABLES_113C = getDefault113cItemDataTables()

export const W1_TARGET_VAS: readonly string[] = [
  // B1-NECRO-SUMMON-CURSE (13)
  '0x6FC43730',
  '0x6FC68300',
  '0x6FC35590',
  '0x6FCCC910',
  '0x6FCD0BA0',
  '0x6FCD1580',
  '0x6FC6EF70',
  '0x6FC6F090',
  '0x6FC6F7D0',
  '0x6FC6F920',
  '0x6FCB67B0',
  '0x6FCBFEF0',
  '0x6FCC2EA0',
  // B2-ASSASSIN-MA-SHADOW (10)
  '0x6FC46520',
  '0x6FCB1A30',
  '0x6FCB2CC0',
  '0x6FCB3BC0',
  '0x6FCB4370',
  '0x6FCB4970',
  '0x6FCB4F50',
  '0x6FC59040',
  '0x6FC5F890',
  '0x6FCB0EA0',
  // B3-AMAZON-SPEAR-JAV (12)
  '0x6FC98B60',
  '0x6FC6C3A0',
  '0x6FC6C600',
  '0x6FC6C720',
  '0x6FC6CC50',
  '0x6FC6CE10',
  '0x6FC6D040',
  '0x6FC592E0',
  '0x6FC5A850',
  '0x6FC5CD00',
  '0x6FC5D320',
  '0x6FC5DD60',
  // B4-BARB-DRUID-PAL-SORC (26)
  '0x6FCB85D0',
  '0x6FCEB1A0',
  '0x6FC2DD50',
  '0x6FC47A10',
  '0x6FC49600',
  '0x6FC634E0',
  '0x6FC63CA0',
  '0x6FC645E0',
  '0x6FCBEDB0',
  '0x6FCBF4A0',
  '0x6FCC1000',
  '0x6FCC20C0',
  '0x6FCC2A40',
  '0x6FCC2F90',
  '0x6FCC3120',
  '0x6FCC34E0',
  '0x6FCC37D0',
  '0x6FCCD050',
  '0x6FCCDB30',
  '0x6FCED790',
  '0x6FD112C0',
  '0x6FD11420',
  '0x6FD11490',
  '0x6FC5A790',
  '0x6FC5CC30',
  '0x6FC5FED0',
  // B5-ACT2-MON-AND-OBJ (16)
  '0x6FC959F0',
  '0x6FCD2FC0',
  '0x6FCD3060',
  '0x6FCD3120',
  '0x6FC3C1E0',
  '0x6FCD3890',
  '0x6FCD4760',
  '0x6FCD4DE0',
  '0x6FC89A80',
  '0x6FC89AD0',
  '0x6FC8B280',
  '0x6FC8B2E0',
  '0x6FC8BD60',
  '0x6FC8BE40',
  '0x6FC8E0E0',
  '0x6FCFF980',
]

export interface W1ScenarioSpec {
  readonly id: string
  readonly batch: 'B1' | 'B2' | 'B3' | 'B4' | 'B5'
  readonly description: string
  readonly targetVas: readonly string[]
  readonly record: (resolveAreaBootstrap: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

function normVa(va: string): string {
  return '0x' + Number.parseInt(va, 16).toString(16).toUpperCase().padStart(8, '0')
}

// ---------------------------------------------------------------------------
// Shared Bot Helpers
// ---------------------------------------------------------------------------

function drinkRejuvIfLow(driver: BotDriver, minHpPct = 60, minMana = 25): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return
  const items = readPlayerInventoryItems(driver.adapter)
  const rvl = items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
  if (rvl !== undefined) {
    driver.sendC2S(encodeUseInventoryItem(rvl.unitId, plr.x, plr.y))
    driver.stepFrames(2)
    return
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 50 })
}

function readMonPtr(driver: BotDriver, unitId: number): number {
  const m = driver.adapter.bridge.m
  return SUNIT_GetServerUnit113c(m, driver.adapter.bridge.pGame, 1, unitId) >>> 0
}

function monHasState(driver: BotDriver, unitId: number, stateId: number): boolean {
  const ptr = readMonPtr(driver, unitId)
  if (ptr === 0) return false
  return STATES_CheckState113c(driver.adapter.bridge.m, ptr, stateId) !== 0
}

function playerHasState(driver: BotDriver, stateId: number): boolean {
  const ptr = driver.adapter.handle.getPlayerPtr()
  if (ptr === 0) return false
  return STATES_CheckState113c(driver.adapter.bridge.m, ptr, stateId) !== 0
}

function readMaChargeCount(driver: BotDriver, skillId: number): number {
  const m = driver.adapter.bridge.m
  const pPlr = driver.adapter.handle.getPlayerPtr()
  const pDtPtr = m.u32(0x6fd1829c) >>> 0
  const pDt = pDtPtr !== 0 ? m.u32(pDtPtr) >>> 0 : 0
  if (pDt === 0) return 0
  const pSkillsBase = m.u32((pDt + 0xb98) >>> 0) >>> 0
  const pSkillsTxt = (pSkillsBase + skillId * 0x23c) >>> 0
  const wAuraStat1 = (m.u16((pSkillsTxt + 0x54) >>> 0) << 16) >> 16
  if (wAuraStat1 < 0) return 0
  return STATLIST_GetUnitStat113c(m, pPlr, wAuraStat1, 0) | 0
}

function waitWpCooldown(driver: BotDriver): void {
  const rem = driver.observePlayer().waypointCooldownRemainingMs
  if (rem > 0) {
    driver.stepFrames(Math.ceil(rem / 40) + 4, () => driver.observePlayer().waypointCooldownRemainingMs === 0)
  }
}

function jumpWp(driver: BotDriver, destLevel: number, maxFrames = 300): boolean {
  waitWpCooldown(driver)
  const town = driver.currentAreaId
  if (!readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === town)) {
    const lvls = readActLevels(driver.adapter)
    const cur = lvls.find((l) => l.levelId === town)
    const hint: ObservedPoint | null =
      town === 103
        ? { x: 5044, y: 5019 }
        : town === 75
          ? { x: 5159, y: 5049 }
          : town === 40 && cur !== undefined
            ? { x: cur.subX + 69, y: cur.subY + 84 }
            : town === 109
              ? { x: 5114, y: 5069 }
              : null
    if (hint !== null) {
      driver.walkTo(hint.x, hint.y, {
        arrivalRadius: 6,
        maxFrames: 180,
        engageBlockingMonsters: false,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === town),
      })
    }
  }
  const ok = driver.useWaypoint(destLevel, { maxFrames })
  driver.stepFrames(3)
  return ok && driver.currentAreaId === destLevel
}

function listHostiles(
  driver: BotDriver,
  areaId: number,
  filter?: (m: ObservedMonster) => boolean,
): ObservedMonster[] {
  const p = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => m.levelId === areaId && m.isHostile && m.isKillable && !m.isDead && m.hp > 0 && (filter === undefined || filter(m)))
    .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)
}

function listCorpses(driver: BotDriver, areaId: number): ObservedMonster[] {
  const p = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => m.levelId === areaId && !m.isNpc && m.isDead && m.animMode === 12)
    .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)
}

function listPlayerPets(driver: BotDriver): ObservedMonster[] {
  const p = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => !m.isHostile && !m.isNpc && !m.isDead && m.hp > 0)
    .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)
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
  return p.mana >= 24 && p.learnedSkills.some((s) => s.skillId === 54 && s.level > 0)
}

function teleportStepToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  allowedLevelIds?: ReadonlySet<number>,
): boolean {
  if (!canTeleport(driver)) return false
  const p = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = allowedLevelIds === undefined ? readGeneratedLevelRooms(driver.adapter, levelId) : []
  const curD = Math.hypot(target.x - p.x, target.y - p.y)
  const maxD = Math.max(0, curD - 3)
  let best: ObservedPoint | null = null
  let bestScore = Number.MAX_SAFE_INTEGER
  for (let dy = -20; dy <= 20; dy += 2) {
    for (let dx = -20; dx <= 20; dx += 2) {
      if (dx * dx + dy * dy > 400) continue
      const x = p.x + dx
      const y = p.y + dy
      const d = Math.hypot(target.x - x, target.y - y)
      if (d > maxD || d >= bestScore) continue
      const mask = grid.getMask(x, y)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      const cellLvl = grid.getLevelIdAt(x, y)
      if (allowedLevelIds !== undefined) {
        if (cellLvl === null || !allowedLevelIds.has(cellLvl)) continue
      } else if (rooms2.length > 0 && findRoomAt(rooms2, x, y) === undefined) {
        continue
      }
      bestScore = d
      best = { x, y }
    }
  }
  if (best === null) return false
  if (p.rightSkillId !== 54) driver.selectSkill('right', 54)
  driver.sendC2S(encodeRightSkillOnLocation(best.x, best.y))
  driver.stepFrames(11, () => {
    const q = driver.observePlayer()
    return chebyshevDist(q.x, q.y, p.x, p.y) > 2
  })
  const after = driver.observePlayer()
  return chebyshevDist(after.x, after.y, p.x, p.y) > 2
}

function moveToward(
  driver: BotDriver,
  target: ObservedPoint,
  opts: {
    readonly arrivalRadius?: number
    readonly maxFrames?: number
    readonly allowedLevelIds?: ReadonlySet<number>
    readonly stopWhen?: () => boolean
  } = {},
): boolean {
  const arrival = opts.arrivalRadius ?? 5
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + (opts.maxFrames ?? 200))
  const visited = new Set<string>()
  while (driver.frame < endFrame) {
    if (opts.stopWhen !== undefined && opts.stopWhen()) return true
    const p = driver.observePlayer()
    if (p.hp <= 0) return false
    if (chebyshevDist(p.x, p.y, target.x, target.y) <= arrival) return true
    drinkRejuvIfLow(driver, 60, 28)
    visited.add(bucketKey(p.x, p.y, 10))
    const hopped = canTeleport(driver) && teleportStepToward(driver, p.areaId, target, opts.allowedLevelIds)
    if (!hopped) {
      const prevF = driver.frame
      driver.walkTo(target.x, target.y, {
        arrivalRadius: arrival,
        maxFrames: Math.min(45, endFrame - driver.frame),
        allowedLevelIds: opts.allowedLevelIds,
        engageBlockingMonsters: false,
        stopWhen: opts.stopWhen,
      })
      if (driver.frame === prevF) driver.stepFrames(2)
    }
  }
  const pf = driver.observePlayer()
  return (opts.stopWhen !== undefined && opts.stopWhen()) || chebyshevDist(pf.x, pf.y, target.x, target.y) <= arrival
}

function findOrWalkToHostile(
  driver: BotDriver,
  opts: {
    readonly areaId: number
    readonly minDist?: number
    readonly maxDist: number
    readonly requireLos?: boolean
    readonly filter?: (m: ObservedMonster) => boolean
    readonly visitedRooms: Set<number>
    readonly maxAttempts?: number
  },
): ObservedMonster | undefined {
  const minDist = opts.minDist ?? 0
  const maxAttempts = opts.maxAttempts ?? 18
  const pickReady = (): ObservedMonster | undefined => {
    const plr = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hs = listHostiles(driver, opts.areaId, opts.filter)
    for (const mon of hs) {
      const d = chebyshevDist(plr.x, plr.y, mon.x, mon.y)
      if (d < minDist || d > opts.maxDist) continue
      if (opts.requireLos === true && !hasClearLine(grid, plr.x, plr.y, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C)) {
        continue
      }
      return mon
    }
    return undefined
  }

  for (let a = 0; a < maxAttempts && driver.frame + 16 < driver.maxFrames; a++) {
    const ready = pickReady()
    if (ready !== undefined) return ready
    const hs = listHostiles(driver, opts.areaId, opts.filter)
    if (hs.length > 0) {
      const target = hs[0]!
      const plr = driver.observePlayer()
      const d = chebyshevDist(plr.x, plr.y, target.x, target.y)
      if (d < minDist) {
        const dx = plr.x - target.x
        const dy = plr.y - target.y
        const sx = dx === 0 && dy === 0 ? 1 : Math.sign(dx)
        const sy = Math.sign(dy)
        moveToward(driver, { x: plr.x + sx * (minDist + 3), y: plr.y + sy * (minDist + 3) }, {
          arrivalRadius: 2,
          maxFrames: 45,
          allowedLevelIds: new Set([opts.areaId]),
          stopWhen: () => pickReady() !== undefined,
        })
      } else {
        moveToward(driver, { x: target.x, y: target.y }, {
          arrivalRadius: Math.max(1, Math.min(opts.maxDist - 1, Math.max(2, minDist))),
          maxFrames: 75,
          allowedLevelIds: new Set([opts.areaId]),
          stopWhen: () => pickReady() !== undefined,
        })
      }
      const after = pickReady()
      if (after !== undefined) return after
    }
    const rooms = readGeneratedLevelRooms(driver.adapter, opts.areaId)
    const plr = driver.observePlayer()
    const cands = rooms
      .filter((r) => !opts.visitedRooms.has(r.roomExPtr))
      .sort((x, y) => {
        const dx = distSq(plr.x, plr.y, x.subX + (x.subW >> 1), x.subY + (x.subH >> 1))
        const dy = distSq(plr.x, plr.y, y.subX + (y.subW >> 1), y.subY + (y.subH >> 1))
        return dx - dy
      })
    if (cands.length === 0) break
    const nextR = cands[0]!
    opts.visitedRooms.add(nextR.roomExPtr)
    moveToward(driver, { x: nextR.subX + (nextR.subW >> 1), y: nextR.subY + (nextR.subH >> 1) }, {
      arrivalRadius: 10,
      maxFrames: 95,
      allowedLevelIds: new Set([opts.areaId]),
      stopWhen: () => pickReady() !== undefined || listHostiles(driver, opts.areaId, opts.filter).length > 0,
    })
  }
  return pickReady() ?? listHostiles(driver, opts.areaId, opts.filter)[0]
}

function castSkill(
  driver: BotDriver,
  hand: SkillHand,
  skillId: number,
  target: ObservedMonster | ObservedPoint,
  mode: 'unit' | 'location',
  waitFrames: number,
  itemGuid = 0xffffffff,
): void {
  if (itemGuid !== 0xffffffff) {
    driver.sendC2S(encodeSelectSkill(hand, skillId, itemGuid))
    driver.stepFrames(1)
  } else {
    driver.selectSkill(hand, skillId)
  }
  if (mode === 'unit' && 'unitId' in target) {
    driver.sendC2S(
      hand === 'right'
        ? encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId)
        : encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId),
    )
  } else {
    driver.sendC2S(
      hand === 'right'
        ? encodeRightSkillOnLocation(target.x, target.y)
        : encodeLeftSkillOnLocation(target.x, target.y),
    )
  }
  driver.stepFrames(waitFrames)
}

function getItemDims(code: string): { readonly w: number; readonly h: number } {
  const meta = ITEM_TABLES_113C.getItemBaseMeta(code.trim())
  return { w: meta?.invWidth ?? 1, h: meta?.invHeight ?? 1 }
}

function findFreeInvGrid(driver: BotDriver, w = 2, h = 4): { readonly x: number; readonly y: number } {
  const occupied = new Uint8Array(40)
  for (const it of readPlayerInventoryItems(driver.adapter)) {
    if (!it.isInventory) continue
    const dims = getItemDims(it.code)
    for (let dy = 0; dy < dims.h; dy++) {
      for (let dx = 0; dx < dims.w; dx++) {
        const cx = it.gridX + dx
        const cy = it.gridY + dy
        if (cx >= 0 && cx < 10 && cy >= 0 && cy < 4) occupied[cy * 10 + cx] = 1
      }
    }
  }
  for (let y = 0; y <= 4 - h; y++) {
    for (let x = 0; x <= 10 - w; x++) {
      let ok = true
      for (let dy = 0; dy < h && ok; dy++) {
        for (let dx = 0; dx < w; dx++) {
          if (occupied[(y + dy) * 10 + (x + dx)] !== 0) {
            ok = false
            break
          }
        }
      }
      if (ok) return { x, y }
    }
  }
  throw new Error(`No free ${String(w)}x${String(h)} inventory slot available`)
}

/** Equip an inventory item by `code` onto `bodyLoc` (swapping existing equipped item back to inventory if occupied). */
function equipInvItemToBodyLoc(driver: BotDriver, code: string, bodyLoc: number, filterFn?: (it: ReturnType<typeof readPlayerInventoryItems>[number]) => boolean): number {
  const items = readPlayerInventoryItems(driver.adapter)
  const item = items.find((it) => it.isInventory && it.code === code && (filterFn === undefined || filterFn(it)))
  if (item === undefined) throw new Error(`Inventory item "${code}" not found`)
  const prevEq = items.find((it) => it.isEquipped && it.bodyLoc === bodyLoc)
  driver.sendC2S(encodePickupInventoryToCursor(item.unitId))
  driver.stepFrames(2)
  if (prevEq !== undefined) {
    driver.sendC2S(encodeC2sSwapCursorWithBodyItem(item.unitId, bodyLoc))
    driver.stepFrames(2)
    const dims = getItemDims(prevEq.code)
    const slot = findFreeInvGrid(driver, dims.w, dims.h)
    driver.sendC2S(encodeC2sPlaceCursorInBuffer(prevEq.unitId, slot.x, slot.y, 0))
    driver.stepFrames(2)
  } else {
    driver.sendC2S(encodeC2sEquipCursorItem(item.unitId, bodyLoc))
    driver.stepFrames(2)
  }
  return item.unitId
}

/** Unequip item at `bodyLoc` back to inventory. */
function unequipBodyLocToInv(driver: BotDriver, bodyLoc: number): void {
  const prevEq = readPlayerInventoryItems(driver.adapter).find((it) => it.isEquipped && it.bodyLoc === bodyLoc)
  if (prevEq === undefined) return
  driver.sendC2S(encodeC2sUnequipBodyLoc(bodyLoc))
  driver.stepFrames(2)
  const dims = getItemDims(prevEq.code)
  const slot = findFreeInvGrid(driver, dims.w, dims.h)
  driver.sendC2S(encodeC2sPlaceCursorInBuffer(prevEq.unitId, slot.x, slot.y, 0))
  driver.stepFrames(2)
}

/** Unequip item at `bodyLoc` and drop it on the ground. */
function dropEquippedBodyLoc(driver: BotDriver, bodyLoc: number): void {
  const prevEq = readPlayerInventoryItems(driver.adapter).find((it) => it.isEquipped && it.bodyLoc === bodyLoc)
  if (prevEq === undefined) return
  driver.sendC2S(encodeC2sUnequipBodyLoc(bodyLoc))
  driver.stepFrames(2)
  driver.sendC2S(encodeDropCursorItem(prevEq.unitId))
  driver.stepFrames(2)
}

// ---------------------------------------------------------------------------
// B1-NECRO-SUMMON-CURSE (13 VAs)
// ---------------------------------------------------------------------------

function recordB1NecroCore(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b1-necro.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1800,
  })
  driver.stepFrames(3)

  // 1. WP to Cold Plains (L3)
  if (!jumpWp(driver, 3)) throw new Error('b1-necro-core: failed WP to L3')
  const visited = new Set<number>()

  // 2. Equip +3 Raise Skeleton wand -> raise 4 skeletons (base slvl 3 = max 3, +3 = slvl 6 = max 4!)
  equipInvItemToBodyLoc(driver, 'wnd', 4)

  // Kill 4+ monsters with Bone Spear (84) to get animMode=12 corpses, then raise 4 skeletons (70)
  for (let k = 0; k < 7 && listCorpses(driver, 3).length < 4; k++) {
    drinkRejuvIfLow(driver, 60, 30)
    const mon = findOrWalkToHostile(driver, { areaId: 3, minDist: 2, maxDist: 10, requireLos: true, visitedRooms: visited, maxAttempts: 8 })
    if (mon === undefined) break
    for (let s = 0; s < 4; s++) {
      const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === mon.unitId && !m.isDead)
      if (cur === undefined) break
      castSkill(driver, 'right', 84, cur, 'unit', 12)
    }
    // Wait briefly so dying monster finishes DT (mode 0) -> DD (mode 12) corpse!
    driver.stepFrames(16)
  }
  for (let r = 0; r < 6; r++) {
    const skels = listPlayerPets(driver).filter((m) => m.classId === 363)
    if (skels.length >= 4) break
    const corpse = listCorpses(driver, 3)[0]
    if (corpse === undefined) break
    if (chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, corpse.x, corpse.y) > 8) {
      moveToward(driver, corpse, { arrivalRadius: 6, maxFrames: 45, allowedLevelIds: new Set([3]) })
    }
    castSkill(driver, 'right', 70, corpse, 'unit', 12)
  }

  // 3. Take WP L3 -> L4 (Stony Field) with 4 skeletons -> clustered landing triggers 0x6FC35590
  const l3Wp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === 3)
  if (l3Wp !== undefined) {
    moveToward(driver, l3Wp, { arrivalRadius: 4, maxFrames: 90, allowedLevelIds: new Set([3]) })
  }
  jumpWp(driver, 4)
  driver.stepFrames(16)

  // 4. Swap back to dagger (unequips +3 Raise Skeleton wand) -> clamps 4->3 -> 0x6FCB67B0!
  equipInvItemToBodyLoc(driver, 'dgr', 4)
  driver.stepFrames(4)

  // 5. Cast Unsummon (Skill 3) on all active skeletons so they don't kill our Iron Maiden target -> 0x6FCBFEF0 + 0x6FCC2EA0!
  for (let u = 0; u < 4; u++) {
    const skelToUnsummon = listPlayerPets(driver).find((m) => m.classId === 363)
    if (skelToUnsummon === undefined) break
    castSkill(driver, 'right', 3, skelToUnsummon, 'unit', 12)
  }

  // 6. Summon Clay Golem (75) onto a melee monster in L4, step back 6 tiles so monster swings at Clay Golem
  //    (damagedinmelee -> 0x6FC6EF70 Slow Target!), then apply Iron Maiden (76) -> 0x6FC6F090 Reflect!
  const visitedL4 = new Set<number>()
  const meleeTarget = findOrWalkToHostile(driver, {
    areaId: 4,
    maxDist: 7,
    filter: (m) => !ACT1_RANGED_CLASSES.has(m.classId) && m.classId !== 160 && m.classId !== 161,
    visitedRooms: visitedL4,
    maxAttempts: 8,
  })
  if (meleeTarget !== undefined) {
    drinkRejuvIfLow(driver, 60, 40)
    castSkill(driver, 'right', 75, meleeTarget, 'location', 12)
    castSkill(driver, 'right', 76, meleeTarget, 'location', 12)
    const pNow = driver.observePlayer()
    const awayX = pNow.x + (pNow.x >= meleeTarget.x ? 7 : -7)
    const awayY = pNow.y + (pNow.y >= meleeTarget.y ? 4 : -4)
    moveToward(driver, { x: awayX, y: awayY }, { arrivalRadius: 2, maxFrames: 30, allowedLevelIds: new Set([4]) })
    driver.stepFrames(85)
  }

  // 7. Poison Dagger (73) melee hit with dgr@4 -> 0x6FC6F7D0 + 0x6FC6F920
  const pdTarget = findOrWalkToHostile(driver, { areaId: 4, maxDist: 3, visitedRooms: visitedL4, maxAttempts: 8 })
  if (pdTarget !== undefined) {
    drinkRejuvIfLow(driver, 60, 30)
    castSkill(driver, 'left', 73, pdTarget, 'unit', 16)
    castSkill(driver, 'left', 73, pdTarget, 'unit', 16)
  }

  // 8. Equip RIP ring (rin, stat 108) -> kill a monster -> 0x6FCCC910
  equipInvItemToBodyLoc(driver, 'rin', 6)
  const ripTarget = findOrWalkToHostile(driver, { areaId: 4, minDist: 1, maxDist: 10, requireLos: true, visitedRooms: visitedL4, maxAttempts: 8 })
  if (ripTarget !== undefined) {
    for (let s = 0; s < 4; s++) {
      const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === ripTarget.unitId && !m.isDead)
      if (cur === undefined) break
      castSkill(driver, 'right', 84, cur, 'unit', 12)
    }
  }
  unequipBodyLocToInv(driver, 6)
  driver.stepFrames(12)

  return driver.finishAndExport('k9-t3-b1-necro-core', {
    description: 'Tier 3 B1 Necro: 4-skel WP landing, wand unequip clamp, Unsummon, Clay Golem slow, Iron Maiden reflect, Poison Dagger, RIP',
  }).bundle
}

function recordB1NecroBonewall(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b1-necro.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1100,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 3)) throw new Error('b1-necro-bonewall: failed WP to L3')
  const visited = new Set<number>()
  const mon = findOrWalkToHostile(driver, { areaId: 3, minDist: 3, maxDist: 8, requireLos: true, visitedRooms: visited })
  if (mon !== undefined) {
    const p = driver.observePlayer()
    // Place Bone Wall (78) directly between player and monster so monster paths into obstacle (0x6FCD1580)
    // and destroys Lv1 Bone Wall (19 HP) -> sibling UMod 15 death propagation (0x6FC43730)!
    const mid = { x: Math.round((p.x + mon.x) / 2), y: Math.round((p.y + mon.y) / 2) }
    castSkill(driver, 'right', 78, mid, 'location', 12)
    // Also cast Bone Prison (88) directly around monster
    castSkill(driver, 'right', 88, mon, 'unit', 12)
    // Wait up to 640 frames (or until Bone Wall/Prison segments expire/die)
    for (let w = 0; w < 17; w++) {
      drinkRejuvIfLow(driver, 60, 20)
      driver.stepFrames(40)
      const bw = readActiveUnits(driver.adapter).monsters.filter((m) => BONE_WALL_PRISON_CLASSES.has(m.classId) && !m.isDead)
      if (w >= 1 && bw.length === 0) break
    }
  }
  driver.stepFrames(12)
  return driver.finishAndExport('k9-t3-b1-necro-bonewall', {
    description: 'Tier 3 B1 Necro Bone Wall/Prison obstacle LoS + UMod 15 segment death propagation',
  }).bundle
}

// ---------------------------------------------------------------------------
// B2-ASSASSIN-MA-SHADOW (10 VAs)
// ---------------------------------------------------------------------------

function recordB2AssMaCharges(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-ass-martial.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 2400,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 3)) throw new Error('b2-ass-ma-charges: failed WP to L3')
  const visited = new Set<number>()

  const buildAndRelease = (chargeSkill: number, targetCharges: number, finisherSkill: number): void => {
    for (let hit = 0; hit < 14 && readMaChargeCount(driver, chargeSkill) < targetCharges; hit++) {
      drinkRejuvIfLow(driver, 60, 25)
      const mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
      if (mon === undefined) break
      castSkill(driver, 'left', chargeSkill, mon, 'unit', 14)
    }
    // Release with finisher (0:Attack) inside densest monster pack (radius <= 4) so AoE missiles (bladesoficecubes!) hit neighbors
    for (let rel = 0; rel < 10 && readMaChargeCount(driver, chargeSkill) > 0; rel++) {
      drinkRejuvIfLow(driver, 60, 25)
      const allH = listHostiles(driver, 3)
      const packMon = allH
        .map((m) => ({
          m,
          neighbors: allH.filter((o) => o.unitId !== m.unitId && chebyshevDist(m.x, m.y, o.x, o.y) <= 4).length,
        }))
        .sort((a, b) => b.neighbors - a.neighbors)[0]
      let mon = packMon !== undefined && packMon.neighbors >= 1 ? packMon.m : undefined
      if (mon !== undefined && chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, mon.x, mon.y) > 1) {
        moveToward(driver, mon, { arrivalRadius: 1, maxFrames: 55, allowedLevelIds: new Set([3]) })
      }
      if (mon === undefined) {
        mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
      }
      if (mon === undefined) break
      for (let swing = 0; swing < 4 && readMaChargeCount(driver, chargeSkill) > 0; swing++) {
        const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === mon!.unitId && !m.isDead)
        if (cur === undefined) break
        castSkill(driver, 'left', finisherSkill, cur, 'unit', 14)
      }
    }
    driver.stepFrames(24)
  }

  // 1. Fists of Fire (259) x2 -> release (0x6FCB2CC0)
  buildAndRelease(259, 2, 0)
  // 2. Blades of Ice (274) x3 -> release twice into packs so bladesoficecubes (561) hits a living neighbor (0x6FCB4970, 0x6FC59040)
  buildAndRelease(274, 3, 0)
  buildAndRelease(274, 3, 0)
  // 3. Claws of Thunder (269) x3 -> release (0x6FCB4F50, 0x6FCB4370, 0x6FCB0EA0)
  buildAndRelease(269, 3, 0)
  // 4. Phoenix Strike (280) x3 -> release (0x6FCB3BC0, 0x6FC5F890)
  buildAndRelease(280, 3, 0)

  driver.stepFrames(25)
  return driver.finishAndExport('k9-t3-b2-ass-ma-charges', {
    description: 'Tier 3 B2 Assassin MA 2- and 3-charge releases: FoF(2), BoI(3), CoT(3), Phoenix Strike(3)',
  }).bundle
}

function recordB2AssShadowDeath(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b2-ass-shadow.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 1,
    resolveAreaBootstrap,
    maxFrames: 1600,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 3)) throw new Error('b2-ass-shadow-death: failed WP to NM L3')
  const visited = new Set<number>()
  const mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 7, visitedRooms: visited })
  if (mon !== undefined) {
    // Summon Shadow Warrior (268, slvl 2, sumumod=42) right into NM monster pack
    castSkill(driver, 'right', 268, mon, 'location', 14)
    for (let w = 0; w < 30; w++) {
      drinkRejuvIfLow(driver, 65, 25)
      const shadow = readActiveUnits(driver.adapter).monsters.find((m) => m.classId === 417 && !m.isDead)
      if (shadow === undefined) break
      driver.stepFrames(30)
    }
  }
  driver.stepFrames(20)
  return driver.finishAndExport('k9-t3-b2-ass-shadow-death', {
    description: 'Tier 3 B2 Assassin Shadow Warrior Lv2 death nova (UMod 42, 0x6FC46520)',
  }).bundle
}

// ---------------------------------------------------------------------------
// B3-AMAZON-SPEAR-JAV (12 VAs)
// ---------------------------------------------------------------------------

function recordB3AmaSpearJav(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b3-ama-jav.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 2000,
  })
  driver.stepFrames(3)
  // Unlock prereq 25:Plague Javelin + 35:Lightning Fury using unspent Lv40 skill points
  driver.sendC2S(encodeSpendSkillPoint(25))
  driver.stepFrames(2)
  driver.sendC2S(encodeSpendSkillPoint(35))
  driver.stepFrames(2)
  if (!jumpWp(driver, 3)) throw new Error('b3-ama-spear-jav: failed WP to L3')
  const visited = new Set<number>()

  // 1. Melee spear/jav skills: Power Strike (14), Impale (19), Charged Strike (24), Fend (30), Lightning Strike (34)
  for (const skId of [14, 19, 24, 30, 34]) {
    for (let tries = 0; tries < 2; tries++) {
      drinkRejuvIfLow(driver, 60, 30)
      const mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
      if (mon === undefined) break
      castSkill(driver, 'left', skId, mon, 'unit', 18)
    }
  }

  // 2. Lightning Bolt (20) -> hits monster (0x6FC5A850, 0x6FC592E0)
  for (let tries = 0; tries < 2; tries++) {
    drinkRejuvIfLow(driver, 60, 30)
    const mon = findOrWalkToHostile(driver, { areaId: 3, minDist: 2, maxDist: 10, requireLos: true, visitedRooms: visited })
    if (mon === undefined) break
    castSkill(driver, 'right', 20, mon, 'unit', 16)
  }

  // 3. Lightning Fury (35) into group of 2+ monsters (0x6FC5DD60, 0x6FC5CD00)
  for (let tries = 0; tries < 3; tries++) {
    drinkRejuvIfLow(driver, 60, 35)
    const allH = listHostiles(driver, 3)
    const packTarget = allH.find((m) => allH.some((o) => o.unitId !== m.unitId && chebyshevDist(m.x, m.y, o.x, o.y) <= 10))
    const mon = packTarget ?? findOrWalkToHostile(driver, { areaId: 3, minDist: 2, maxDist: 10, requireLos: true, visitedRooms: visited })
    if (mon === undefined) break
    if (chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, mon.x, mon.y) > 10) {
      moveToward(driver, mon, { arrivalRadius: 8, maxFrames: 50, allowedLevelIds: new Set([3]) })
    }
    castSkill(driver, 'right', 35, mon, 'unit', 18)
  }

  // 4. Poison Javelin (15) thrown across open ground for 15+ frames (0x6FC5D320)
  {
    drinkRejuvIfLow(driver, 60, 25)
    const p = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    let farPt: ObservedPoint = { x: p.x + 15, y: p.y }
    for (const [dx, dy] of [[18, 0], [-18, 0], [0, 18], [0, -18], [14, 14], [-14, -14]] as const) {
      if (hasClearLine(grid, p.x, p.y, p.x + dx, p.y + dy, MISSILE_LOS_COLLIDE_MASK_113C)) {
        farPt = { x: p.x + dx, y: p.y + dy }
        break
      }
    }
    castSkill(driver, 'right', 15, farPt, 'location', 30)
  }

  // 5. Drop main jav@4, equip 1-qty jav from inventory, throw it -> 0x6FC98B60 (auto-equip fallback)
  dropEquippedBodyLoc(driver, 4)
  equipInvItemToBodyLoc(driver, 'jav', 4)
  const pEnd = driver.observePlayer()
  castSkill(driver, 'right', 2, { x: pEnd.x + 6, y: pEnd.y }, 'location', 18)

  return driver.finishAndExport('k9-t3-b3-ama-spear-jav', {
    description: 'Tier 3 B3 Amazon Spear/Javelin: Power Strike, Impale, Charged Strike, Fend, Lightning Strike, Lightning Bolt, Lightning Fury, Poison Javelin, last-jav auto-equip',
  }).bundle
}

// ---------------------------------------------------------------------------
// B4-BARB-DRUID-PAL-SORC (26 VAs)
// ---------------------------------------------------------------------------

function recordB4Barb(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-barb.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 3)) throw new Error('b4-barb: failed WP to L3')
  const visited = new Set<number>()

  // 1. Frenzy (147) dual-wielding ssd@4 + ssd@5 -> 0x6FC49600 + 0x6FC47A10
  for (let tries = 0; tries < 2; tries++) {
    drinkRejuvIfLow(driver, 60, 20)
    const mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
    if (mon === undefined) break
    castSkill(driver, 'left', 147, mon, 'unit', 18)
  }

  // 2. Taunt (137) targeting a GROUND coordinate near a monster -> 0x6FCC1000 + 0x6FCBEDB0
  const tauntMon = findOrWalkToHostile(driver, { areaId: 3, minDist: 2, maxDist: 10, visitedRooms: visited })
  if (tauntMon !== undefined) {
    castSkill(driver, 'right', 137, { x: tauntMon.x + 1, y: tauntMon.y + 1 }, 'location', 16)
  }

  // 3. Equip tkf to left hand (bodyLoc=5) and cast Left Hand Throw (Skill 4) -> 0x6FCC2A40
  equipInvItemToBodyLoc(driver, 'tkf', 5)
  const throwTarget = findOrWalkToHostile(driver, { areaId: 3, minDist: 2, maxDist: 10, requireLos: true, visitedRooms: visited })
  const pt = throwTarget ?? { x: driver.observePlayer().x + 6, y: driver.observePlayer().y }
  castSkill(driver, 'right', 4, pt, 'location', 18)

  return driver.finishAndExport('k9-t3-b4-barb', {
    description: 'Tier 3 B4 Barbarian: Frenzy dual-hit, ground-targeted Taunt radius scan, Left Hand Throw',
  }).bundle
}

function recordB4Druid(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-druid.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1800,
  })
  driver.stepFrames(3)
  // Unlock prereq 226:Oak Sage + 237:Summon Dire Wolf using unspent Lv40 skill points!
  driver.sendC2S(encodeSpendSkillPoint(226))
  driver.stepFrames(2)
  driver.sendC2S(encodeSpendSkillPoint(237))
  driver.stepFrames(2)
  if (!jumpWp(driver, 3)) throw new Error('b4-druid: failed WP to L3')
  const visited = new Set<number>()

  // 1. Cast Cyclone Armor (235) and get struck by Fallen Shaman Fire Bolt (elemental damage -> 0x6FC645E0)
  castSkill(driver, 'right', 235, driver.observePlayer(), 'location', 14)
  const shaman = findOrWalkToHostile(driver, {
    areaId: 3,
    minDist: 3,
    maxDist: 10,
    requireLos: true,
    filter: (m) => m.classId >= 58 && m.classId <= 62,
    visitedRooms: visited,
  })
  if (shaman !== undefined) {
    // Wait until a Fire Bolt strikes Cyclone Armor (or 90 frames)
    driver.stepFrames(90)
  }

  // 2. Shift into Werewolf (223) and kill 2 monsters with normal Attack (0) -> 0x6FCC20C0!
  castSkill(driver, 'right', 223, driver.observePlayer(), 'location', 28)
  for (let i = 0; i < 6 && listCorpses(driver, 3).length < 2; i++) {
    const mon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
    if (mon === undefined) break
    castSkill(driver, 'left', 0, mon, 'unit', 16)
    driver.stepFrames(16)
  }

  // Unshift to cast summons cleanly
  castSkill(driver, 'right', 223, driver.observePlayer(), 'location', 28)

  // 3. Summon Dire Wolf (237) FIRST near corpses -> fenris rage (0x6FC2DD50 + 0x6FCC34E0)!
  const wolfCorpse = listCorpses(driver, 3)[0]
  if (wolfCorpse !== undefined) {
    moveToward(driver, wolfCorpse, { arrivalRadius: 3, maxFrames: 45, allowedLevelIds: new Set([3]) })
  }
  drinkRejuvIfLow(driver, 60, 60)
  castSkill(driver, 'right', 237, driver.observePlayer(), 'location', 14)
  castSkill(driver, 'right', 237, driver.observePlayer(), 'location', 14)
  driver.stepFrames(95)

  // 4. Unsummon Dire Wolves (Skill 3) so they don't steal corpses, take 1 hit so hp < maxHp,
  //    unconditionally kill 1 fresh monster for an unconsumed corpse, and summon Carrion Vine (231) -> 0x6FC5FED0!
  for (const pet of listPlayerPets(driver)) {
    castSkill(driver, 'right', 3, pet, 'unit', 12)
  }
  const freshMon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 1, visitedRooms: visited, maxAttempts: 6 })
  if (freshMon !== undefined) {
    if (driver.observePlayer().hp >= driver.observePlayer().maxHp) {
      driver.stepFrames(110, () => driver.observePlayer().hp < driver.observePlayer().maxHp)
    }
    for (let s = 0; s < 4; s++) {
      const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === freshMon.unitId && !m.isDead)
      if (cur === undefined) break
      castSkill(driver, 'right', 225, cur, 'location', 22)
    }
    driver.stepFrames(22)
    const freshCorpse = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === freshMon.unitId)
    if (freshCorpse !== undefined) {
      moveToward(driver, freshCorpse, { arrivalRadius: 3, maxFrames: 45, allowedLevelIds: new Set([3]) })
    }
    castSkill(driver, 'right', 231, driver.observePlayer(), 'location', 14)
    driver.stepFrames(100)
  }

  return driver.finishAndExport('k9-t3-b4-druid', {
    description: 'Tier 3 B4 Druid: Cyclone Armor absorb, Werewolf normal Attack, Carrion Vine corpse heal, Dire Wolf fenris rage',
  }).bundle
}

function recordB4Pal(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-pal.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1600,
  })
  driver.stepFrames(3)

  // 1. C2S 0x5F sync-warp in Rogue Encampment (dist 18..28 subtiles) -> 0x6FCED790 + 0x6FCEB1A0 (after 125 frames!)
  {
    const p = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    let dest: ObservedPoint | null = null
    for (let r = 18; r <= 30 && dest === null; r += 2) {
      for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r], [Math.round(r * 0.7), Math.round(r * 0.7)], [-Math.round(r * 0.7), Math.round(r * 0.7)]] as const) {
        const tx = p.x + dx
        const ty = p.y + dy
        const mask = grid.getMask(tx, ty)
        if (mask !== null && (mask & PLAYER_MOVE_COLLIDE_MASK_113C) === 0 && grid.getLevelIdAt(tx, ty) === p.areaId) {
          dest = { x: tx, y: ty }
          break
        }
      }
    }
    if (dest !== null) {
      driver.sendC2S(encodeUpdatePlayerPos(dest.x, dest.y))
      driver.stepFrames(4)
    }
  }

  // 2. Select Holy Freeze (114, lvl 1) then spend 1 skill point on 114 (lvl 2 > exLvl 1!) so
  //    0x6FCBABC0 -> 0x6FCC00B0 allocates a fresh state-43 statlist with fpRemove = 0x6FCB85D0!
  //    Switch to Holy Bolt (101) after the lvl-2 pulse so 0x6FCB85D0 fires naturally on expire!
  driver.selectSkill('right', 114)
  driver.stepFrames(2)
  driver.sendC2S(encodeSpendSkillPoint(114))
  driver.stepFrames(60)
  driver.selectSkill('right', 101)

  // 3. WP to Dry Hills (L42, seed=12345 -> 4 Undead 111:mummy right next to WP!):
  //    FoH (121 -> 0x6FC5CC30) and Blessed Hammer vs Undead (112 -> 0x6FC5A790)!
  if (!jumpWp(driver, 42)) throw new Error('b4-pal: failed WP to L42')
  const mummies = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === 42 && m.classId === 111 && m.isHostile && !m.isDead)
  const undeadTarget =
    mummies.find((m) => mummies.some((o) => o.unitId !== m.unitId && chebyshevDist(m.x, m.y, o.x, o.y) <= 15)) ?? mummies[0]
  if (undeadTarget !== undefined) {
    driver.walkTo(undeadTarget.x, undeadTarget.y, { arrivalRadius: 5, maxFrames: 180, engageBlockingMonsters: false })
    drinkRejuvIfLow(driver, 60, 60)
    driver.selectSkill('right', 121)
    driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, undeadTarget.unitId))
    driver.stepFrames(30)
    const bhMon = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === 42 && m.classId === 111 && m.isHostile && !m.isDead)[0]
    if (bhMon !== undefined) {
      driver.walkTo(bhMon.x, bhMon.y, { arrivalRadius: 2, maxFrames: 90, engageBlockingMonsters: false })
      castSkill(driver, 'left', 112, bhMon, 'location', 18)
      castSkill(driver, 'left', 112, bhMon, 'location', 18)
    }
  }
  // Wait so Holy Freeze (0x6FCB85D0) & C2S 0x5F state 0x6C (0x6FCEB1A0) both expire cleanly!
  driver.stepFrames(80)

  return driver.finishAndExport('k9-t3-b4-pal', {
    description: 'Tier 3 B4 Paladin: C2S 0x5F sync-warp + expire, Holy Freeze lvl-up remove callback, FoH vs Undead, Blessed Hammer vs Undead',
  }).bundle
}

function recordB4LeapStun(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-barb-leap.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: SAND_LEAPER_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1100,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 42)) throw new Error('b4-leap-stun: failed WP to L42')
  // Walk to L42 Sand Leaper pack (seed=12347) and cast 143:Leap Attack on a leaping (STATE 0x36) Sand Leaper at dist >= 4 -> 0x6FCC2F90!
  driver.walkTo(5460, 4649, { arrivalRadius: 6, maxFrames: 300, engageBlockingMonsters: false })
  const leapers0 = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === 42 && m.classId === 79 && !m.isDead)
  if (leapers0.length > 0) {
    driver.walkTo(leapers0[0]!.x, leapers0[0]!.y, { arrivalRadius: 8, maxFrames: 120, engageBlockingMonsters: false })
  }
  driver.selectSkill('right', 143)
  for (let f = 0; f < 160; f++) {
    const p = driver.observePlayer()
    const leapers = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === 42 && m.classId === 79 && !m.isDead)
    const leaping = leapers.find((mon) => monHasState(driver, mon.unitId, 0x36))
    if (leaping !== undefined) {
      const d = chebyshevDist(p.x, p.y, leaping.x, leaping.y)
      if (d < 4) {
        driver.walkTo(p.x + 6, p.y + 4, { arrivalRadius: 2, maxFrames: 18, engageBlockingMonsters: false })
      } else {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, leaping.unitId))
        driver.stepFrames(20)
        break
      }
    }
    driver.stepFrames(1)
  }
  return driver.finishAndExport('k9-t3-b4-leap-stun', {
    description: 'Tier 3 B4 Barbarian Leap Attack (143) on leaping Sand Leaper (STATE 0x36 -> 0x6FCC2F90)',
  }).bundle
}

function recordB4SorcItems(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-sorc-items.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1600,
  })
  driver.stepFrames(3)
  // Unlock prereqs 39:Ice Bolt, 45:Ice Blast, 50:Shiver Armor, 55:Glacial Spike, 60:Chilling Armor!
  for (const sk of [39, 45, 50, 55, 60]) {
    driver.sendC2S(encodeSpendSkillPoint(sk))
    driver.stepFrames(2)
  }

  // 1. Equip item_aura ring (rin, stat 151 Meditation) -> 0x6FCCDB30; wait 55 frames -> Event 9 (0x6FCC37D0, 0x6FCC3120); unequip -> 0x6FCCD050!
  equipInvItemToBodyLoc(driver, 'rin', 6)
  driver.stepFrames(60)
  unequipBodyLocToInv(driver, 6)
  driver.stepFrames(4)

  // 2. Equip item_charged_skill amulet (amu, stat 204 Oak Sage 226) -> cast charged skill -> 0x6FCBF4A0!
  const amuId = equipInvItemToBodyLoc(driver, 'amu', 2)
  if (!jumpWp(driver, 3)) throw new Error('b4-sorc-items: failed WP to L3')
  castSkill(driver, 'right', 226, driver.observePlayer(), 'location', 14, amuId)

  // 3. Cast Chilling Armor (60) + stand near Fallen Shaman / ranged monster in L3 BEFORE equipping lgl
  //    so ranged missile hits Chilling Armor (0x6FC634E0), then equip lgl (100% gethit Teleport -> 0x6FD112C0)!
  castSkill(driver, 'right', 60, driver.observePlayer(), 'location', 14)
  const visited = new Set<number>()
  const ranged = findOrWalkToHostile(driver, {
    areaId: 3,
    minDist: 3,
    maxDist: 7,
    requireLos: true,
    filter: (m) => ACT1_RANGED_CLASSES.has(m.classId) || m.classId === 160 || m.classId === 161,
    visitedRooms: visited,
    maxAttempts: 10,
  })
  if (ranged !== undefined) {
    driver.stepFrames(95)
  }
  equipInvItemToBodyLoc(driver, 'lgl', 10)
  const hitMon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited, maxAttempts: 6 })
  if (hitMon !== undefined) {
    const pBefore = driver.observePlayer()
    driver.stepFrames(90, () => {
      const q = driver.observePlayer()
      return chebyshevDist(q.x, q.y, pBefore.x, pBefore.y) > 2
    })
  }
  unequipBodyLocToInv(driver, 10)

  // 4. Equip 100% hit FoH cap (cap, stat 198 -> ItemTarget=4) -> melee hit monster -> 0x6FD11420!
  equipInvItemToBodyLoc(driver, 'cap', 1)
  for (let tries = 0; tries < 4; tries++) {
    const fohMon = findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
    if (fohMon === undefined) break
    castSkill(driver, 'left', 0, fohMon, 'unit', 16)
  }
  unequipBodyLocToInv(driver, 1)

  // 5. Ensure corpse nearby, equip 100% hit Poison Explosion belt (lbl, stat 198 -> ItemTarget=3) -> melee hit -> 0x6FD11490!
  if (listCorpses(driver, 3).length === 0) {
    const pack = listHostiles(driver, 3)
    if (pack.length > 0) castSkill(driver, 'right', 47, pack[0]!, 'unit', 14)
  }
  equipInvItemToBodyLoc(driver, 'lbl', 8)
  for (let tries = 0; tries < 4; tries++) {
    const corpses = listCorpses(driver, 3)
    const peMon =
      (corpses.length > 0
        ? listHostiles(driver, 3, (m) => corpses.some((c) => chebyshevDist(m.x, m.y, c.x, c.y) <= 8))[0]
        : undefined) ?? findOrWalkToHostile(driver, { areaId: 3, maxDist: 2, visitedRooms: visited })
    if (peMon === undefined) break
    if (chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, peMon.x, peMon.y) > 2) {
      moveToward(driver, peMon, { arrivalRadius: 2, maxFrames: 45, allowedLevelIds: new Set([3]) })
    }
    castSkill(driver, 'left', 0, peMon, 'unit', 16)
  }

  driver.stepFrames(20)
  return driver.finishAndExport('k9-t3-b4-sorc-items', {
    description: 'Tier 3 B4 Sorc + Items: item_aura equip/Event9/unequip, item_charged_skill, Chilling Armor counter-missile, CtC Teleport/FoH/Poison Explosion',
  }).bundle
}

function recordB4InfernoChannel(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  // Act 3 Fire Iron Wolf mercenary (Hireling.txt Id=15, Skill1=41:Inferno) is the ONLY UNIT_MONSTER
  // in 1.13c that calls 0x6FC64550 -> 0x6FC643F0 -> 0x6FC641C0 -> 0x6FC63CA0 on channel end!
  const d2s = new Uint8Array(readFileSync(join(SAVES_T3_DIR, 'b4-sorc-items.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1400,
  })
  const hireList: Array<{ readonly nameId: number; readonly value: number }> = []
  driver.adapter.onEvent((ev) => {
    if (ev.type === 'Merc' && ev.kind === 'hireList') {
      if (ev.nameId === undefined) hireList.length = 0
      else hireList.push({ nameId: ev.nameId, value: ev.value ?? 0 })
    }
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 75)) throw new Error('b4-inferno-channel: failed WP to L75')
  driver.sendC2S(encodeC2sClearPlayerIntro())
  driver.stepFrames(2)
  // Walk across Kurast Docks bridge to Asheara (252)
  driver.walkTo(5100, 5070, { arrivalRadius: 6, maxFrames: 140 })
  driver.walkTo(5033, 5090, { arrivalRadius: 2, maxFrames: 240 })
  const asheara = readActiveUnits(driver.adapter).npcs.find((n) => n.classId === 252)
  if (asheara !== undefined) {
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, asheara.unitId))
    driver.stepFrames(6)
    driver.sendC2S(encodeNpcInit(asheara.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, asheara.unitId, 0))
    driver.stepFrames(5, () => hireList.length > 0)
    // Index 6 on seed=12345 is Fire-Normal (Id=15, Skill1=Inferno)
    const fireCand = hireList[6] ?? hireList[0]
    if (fireCand !== undefined) {
      driver.sendC2S(encodeHireMercenary(asheara.unitId, fireCand.nameId))
      driver.stepFrames(5)
    }
    driver.sendC2S(encodeNpcCancel(asheara.unitId))
    driver.stepFrames(3)
  }
  // Walk back via bridge to L75 WP -> L3 Cold Plains!
  driver.walkTo(5100, 5070, { arrivalRadius: 6, maxFrames: 180 })
  driver.walkTo(5159, 5049, { arrivalRadius: 4, maxFrames: 140 })
  if (!jumpWp(driver, 3)) throw new Error('b4-inferno-channel: failed WP to L3')
  driver.sendC2S(encodeC2sClearPlayerIntro())
  driver.stepFrames(2)
  const mon = listHostiles(driver, 3)[0]
  if (mon !== undefined) {
    driver.walkTo(mon.x, mon.y, { arrivalRadius: 4, maxFrames: 90, engageBlockingMonsters: false })
    driver.stepFrames(160)
  }
  return driver.finishAndExport('k9-t3-b4-inferno-channel', {
    description: 'Tier 3 B4 Act 3 Fire Iron Wolf Inferno channel end (0x6FC64550 -> 0x6FC641C0 -> 0x6FC63CA0)',
  }).bundle
}

// ---------------------------------------------------------------------------
// B5-ACT2-MON-AND-OBJ (16 VAs)
// ---------------------------------------------------------------------------

function interactNearestObj(driver: BotDriver, levelId: number, classIds: ReadonlySet<number>, maxFrames = 140): boolean {
  const findObj = (): ObservedObject | undefined => {
    const p = driver.observePlayer()
    return readActiveUnits(driver.adapter)
      .objects.filter((o) => o.levelId === levelId && classIds.has(o.classId))
      .sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)[0]
  }
  let obj = findObj()
  if (obj === undefined) {
    // Check preset coordinates
    const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
    const p = driver.observePlayer()
    let presetPt: ObservedPoint | null = null
    let bestD = Number.MAX_SAFE_INTEGER
    for (const r of rooms) {
      for (const pr of r.presets) {
        if (pr.unitType === 2 && classIds.has(pr.classId)) {
          const d = distSq(p.x, p.y, pr.x, pr.y)
          if (d < bestD) {
            bestD = d
            presetPt = { x: pr.x, y: pr.y }
          }
        }
      }
    }
    if (presetPt !== null) {
      moveToward(driver, presetPt, {
        arrivalRadius: 5,
        maxFrames,
        allowedLevelIds: new Set([levelId]),
        stopWhen: () => findObj() !== undefined,
      })
      obj = findObj()
    }
  }
  if (obj === undefined) return false
  moveToward(driver, obj, { arrivalRadius: 3, maxFrames: 80, allowedLevelIds: new Set([levelId]) })
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
  driver.stepFrames(8)
  return true
}

function recordB5A2Objs(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  driver.stepFrames(3)

  // 1. WP to Far Oasis (L43): O37 right next to WP -> Op[13] 0x6FC89AD0!
  if (!jumpWp(driver, 43)) throw new Error('b5-a2-objs: failed WP to L43')
  const l43Wp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === 43)
  interactNearestObj(driver, 43, new Set([37]))
  if (l43Wp !== undefined) {
    driver.walkTo(l43Wp.x, l43Wp.y, { arrivalRadius: 4, maxFrames: 60 })
  }

  // 2. WP to Kurast Bazaar (L80): O102 (Op[11] 0x6FC89A80), O105 (Op[19] Armor Stand 0x6FC8B2E0), O106 (Op[20] Weapon Rack 0x6FC8B280)
  if (!jumpWp(driver, 80)) throw new Error('b5-a2-objs: failed WP to L80')
  const l80Wp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === 80)
  interactNearestObj(driver, 80, new Set([29, 38, 101, 102, 117]))
  interactNearestObj(driver, 80, new Set([104, 105]))
  interactNearestObj(driver, 80, new Set([106, 107]))

  // 3. WP to Arcane Sanctuary (L74): walk BFS along walkways to O192 Teleport Pad (Op[27] -> 0x6FC8BE40 + 0x6FC8BD60)
  if (l80Wp !== undefined) {
    moveToward(driver, l80Wp, { arrivalRadius: 4, maxFrames: 120, allowedLevelIds: new Set([80]) })
  }
  if (!jumpWp(driver, 74)) throw new Error('b5-a2-objs: failed WP to L74')
  const pads = readActiveUnits(driver.adapter).objects.filter((o) => o.levelId === 74 && (o.classId === 192 || o.classId === 304 || o.classId === 305 || o.classId === 306))
  for (const pad of pads) {
    driver.walkTo(pad.x, pad.y, { arrivalRadius: 2, maxFrames: 260, allowedLevelIds: new Set([74]) })
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, pad.x, pad.y) <= 4) {
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, pad.unitId))
      driver.stepFrames(12)
      break
    }
  }
  driver.stepFrames(12)

  return driver.finishAndExport('k9-t3-b5-a2-objs', {
    description: 'Tier 3 B5 Objects: Op[11] toggle, Op[13] torch, Op[19] Armor Stand, Op[20] Weapon Rack, Op[27] Arcane Teleport Pad',
  }).bundle
}

function recordB5ExploChest(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: EXPLO_CHEST_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 600,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 112)) throw new Error('b5-explochest: failed WP to L112')
  const o454 = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 112 && o.operateFn === 30)
  if (o454 !== undefined) {
    moveToward(driver, o454, { arrivalRadius: 2, maxFrames: 160, allowedLevelIds: new Set([112]) })
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, o454.unitId))
    driver.stepFrames(25)
  }
  return driver.finishAndExport('k9-t3-b5-explochest', {
    description: 'Tier 3 B5 Exploding Chest Op[30] (0x6FC8E0E0) in L112 Arreat Plateau',
  }).bundle
}

function recordB5A2Oasis(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  // L107 River of Flame (seed=12345): Sand Maggot 5 (72) right north of Hadriel -> Static Field x9 (<25% HP)
  // triggers MagottDown burrow (0x6FCD3120 + 0x6FCD4760) + MagottUp unburrow (0x6FCD3060)!
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 900,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 107)) throw new Error('b5-a2-oasis: failed WP to L107')
  driver.walkTo(7800, 5835, { arrivalRadius: 4, maxFrames: 120, engageBlockingMonsters: false })
  const maggot = readActiveUnits(driver.adapter).monsters.find((m) => SAND_MAGGOT_CLASSES.has(m.classId) && !m.isDead)
  if (maggot !== undefined) {
    driver.selectSkill('right', 54) // Teleport right next to Sand Maggot
    driver.sendC2S(encodeRightSkillOnLocation(maggot.x - 2, maggot.y))
    driver.stepFrames(12)
    driver.sendC2S(encodeRightSkillOnLocation(maggot.x - 2, maggot.y))
    driver.stepFrames(12)
    // Static Field (42) x9 drops Sand Maggot below 25% HP without killing it -> burrow + unburrow!
    driver.selectSkill('right', 42)
    for (let i = 0; i < 9; i++) {
      drinkRejuvIfLow(driver, 60, 25)
      driver.sendC2S(encodeRightSkillOnLocation(maggot.x, maggot.y))
      driver.stepFrames(11)
    }
    for (let w = 0; w < 8; w++) {
      drinkRejuvIfLow(driver, 60, 25)
      driver.stepFrames(35)
    }
  }
  driver.stepFrames(10)
  return driver.finishAndExport('k9-t3-b5-a2-oasis', {
    description: 'Tier 3 B5 Sand Maggot burrow/unburrow (MagottDown 0x6FCD3120/0x6FCD4760 + MagottUp 0x6FCD3060)',
  }).bundle
}

function recordB5A2VipersTower(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 700,
  })
  driver.stepFrames(3)
  // L44 Lost City (seed=12345): walk east to RuinDarkElder Fire Tower (372 @ 4545, 5505) -> 0x6FC3C1E0 + 0x6FCD4DE0!
  if (!jumpWp(driver, 44)) throw new Error('b5-a2-vipers-tower: failed WP to L44')
  driver.walkTo(4545, 5505, {
    arrivalRadius: 8,
    maxFrames: 300,
    allowedLevelIds: new Set([44, 45]),
    engageBlockingMonsters: false,
    stopWhen: () => readActiveUnits(driver.adapter).monsters.some((m) => m.classId === 372 && !m.isDead),
  })
  const ft = readActiveUnits(driver.adapter).monsters.find((m) => m.classId === 372 && !m.isDead)
  if (ft !== undefined) {
    driver.walkTo(ft.x + 4, ft.y + 4, { arrivalRadius: 3, maxFrames: 70, allowedLevelIds: new Set([44, 45]), engageBlockingMonsters: false })
    driver.stepFrames(55)
  }
  return driver.finishAndExport('k9-t3-b5-a2-vipers-tower', {
    description: 'Tier 3 B5 Act 2 Lost City Fire Tower (372 DesertTurret -> 0x6FC3C1E0 + 0x6FCD4DE0)',
  }).bundle
}

function recordB5SandLeaperDeath(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const d2s = new Uint8Array(readFileSync(join(SAVES_K9_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: SAND_LEAPER_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 800,
  })
  driver.stepFrames(3)
  if (!jumpWp(driver, 42)) throw new Error('b5-sandleaper-death: failed WP to L42')
  const visited = new Set<number>()
  const leaper = findOrWalkToHostile(driver, {
    areaId: 42,
    minDist: 3,
    maxDist: 10,
    requireLos: true,
    filter: (m) => SAND_LEAPER_CLASSES.has(m.classId),
    visitedRooms: visited,
  })
  if (leaper !== undefined) {
    driver.selectSkill('right', 47) // Fire Ball (one-shots Normal Sand Leaper mid-leap!)
    for (let t = 0; t < 180; t++) {
      drinkRejuvIfLow(driver, 65, 25)
      const leaping = listHostiles(driver, 42, (m) => SAND_LEAPER_CLASSES.has(m.classId) && monHasState(driver, m.unitId, 0x36))[0]
      if (leaping !== undefined) {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, leaping.unitId))
        driver.stepFrames(18)
        break
      }
      driver.stepFrames(1)
    }
  }
  driver.stepFrames(20)
  return driver.finishAndExport('k9-t3-b5-sandleaper-death', {
    description: 'Tier 3 B5 Sand Leaper killed mid-leap (0x6FC959F0 verification)',
  }).bundle
}

export const W1_SCENARIOS: readonly W1ScenarioSpec[] = [
  {
    id: 'k9-t3-b1-necro-core',
    batch: 'B1',
    description: 'B1 Necro core summon/curse/RIP procs (9 VAs)',
    targetVas: [
      '0x6FC35590', '0x6FCCC910',
      '0x6FC6EF70', '0x6FC6F090', '0x6FC6F7D0', '0x6FC6F920',
      '0x6FCB67B0', '0x6FCBFEF0', '0x6FCC2EA0',
    ],
    record: recordB1NecroCore,
  },
  {
    id: 'k9-t3-b1-necro-bonewall',
    batch: 'B1',
    description: 'B1 Necro Bone Wall/Prison obstacle + UMod 15 death (2 VAs)',
    targetVas: ['0x6FCD1580', '0x6FC43730'],
    record: recordB1NecroBonewall,
  },
  {
    id: 'k9-t3-b2-ass-ma-charges',
    batch: 'B2',
    description: 'B2 Assassin MA 2/3-charge releases (8 LIVE VAs; 0x6FCB1A30 proven structural)',
    targetVas: [
      '0x6FCB2CC0', '0x6FCB3BC0', '0x6FCB4370',
      '0x6FCB4970', '0x6FCB4F50', '0x6FC59040', '0x6FC5F890', '0x6FCB0EA0',
    ],
    record: recordB2AssMaCharges,
  },
  {
    id: 'k9-t3-b2-ass-shadow-death',
    batch: 'B2',
    description: 'B2 Assassin Shadow Warrior Lv2 death nova (1 VA)',
    targetVas: ['0x6FC46520'],
    record: recordB2AssShadowDeath,
  },
  {
    id: 'k9-t3-b3-ama-spear-jav',
    batch: 'B3',
    description: 'B3 Amazon Spear/Javelin + last-jav auto-equip (12 VAs)',
    targetVas: [
      '0x6FC98B60', '0x6FC6C3A0', '0x6FC6C600', '0x6FC6C720',
      '0x6FC6CC50', '0x6FC6CE10', '0x6FC6D040', '0x6FC592E0',
      '0x6FC5A850', '0x6FC5CD00', '0x6FC5D320', '0x6FC5DD60',
    ],
    record: recordB3AmaSpearJav,
  },
  {
    id: 'k9-t3-b4-barb',
    batch: 'B4',
    description: 'B4 Barbarian Frenzy, ground Taunt, Left Hand Throw (5 VAs)',
    targetVas: ['0x6FC47A10', '0x6FC49600', '0x6FCBEDB0', '0x6FCC1000', '0x6FCC2A40'],
    record: recordB4Barb,
  },
  {
    id: 'k9-t3-b4-druid',
    batch: 'B4',
    description: 'B4 Druid Cyclone Armor, Werewolf Attack, Carrion Vine, Dire Wolf rage (5 VAs)',
    targetVas: ['0x6FC2DD50', '0x6FC645E0', '0x6FCC20C0', '0x6FCC34E0', '0x6FC5FED0'],
    record: recordB4Druid,
  },
  {
    id: 'k9-t3-b4-pal',
    batch: 'B4',
    description: 'B4 Paladin C2S 0x5F warp, Holy Freeze expire, FoH vs Undead, Blessed Hammer vs Undead (5 VAs)',
    targetVas: ['0x6FCB85D0', '0x6FCEB1A0', '0x6FCED790', '0x6FC5A790', '0x6FC5CC30'],
    record: recordB4Pal,
  },
  {
    id: 'k9-t3-b4-leap-stun',
    batch: 'B4',
    description: 'B4 Barbarian Leap Attack (143) on leaping Sand Leaper STATE 0x36 (1 VA)',
    targetVas: ['0x6FCC2F90'],
    record: recordB4LeapStun,
  },
  {
    id: 'k9-t3-b4-sorc-items',
    batch: 'B4',
    description: 'B4 Sorc Chilling Armor + item_aura/charged/CtC procs (9 VAs)',
    targetVas: [
      '0x6FC634E0', '0x6FCBF4A0', '0x6FCC3120', '0x6FCC37D0',
      '0x6FCCD050', '0x6FCCDB30', '0x6FD112C0', '0x6FD11420', '0x6FD11490',
    ],
    record: recordB4SorcItems,
  },
  {
    id: 'k9-t3-b4-inferno-channel',
    batch: 'B4',
    description: 'B4 Monster Inferno channel end via Act 3 Fire Iron Wolf merc (1 VA)',
    targetVas: ['0x6FC63CA0'],
    record: recordB4InfernoChannel,
  },
  {
    id: 'k9-t3-b5-a2-objs',
    batch: 'B5',
    description: 'B5 Objects: Op11 toggle, Op13 torch, Op19 Armor Stand, Op20 Weapon Rack, Op27 Teleport Pad (6 VAs)',
    targetVas: ['0x6FC89A80', '0x6FC89AD0', '0x6FC8B280', '0x6FC8B2E0', '0x6FC8BD60', '0x6FC8BE40'],
    record: recordB5A2Objs,
  },
  {
    id: 'k9-t3-b5-explochest',
    batch: 'B5',
    description: 'B5 Exploding Chest Op[30] (1 VA)',
    targetVas: ['0x6FC8E0E0'],
    record: recordB5ExploChest,
  },
  {
    id: 'k9-t3-b5-a2-oasis',
    batch: 'B5',
    description: 'B5 Act 2 Far Oasis: Sand Maggot burrow/unburrow (3 LIVE VAs; 0x6FCD2FC0 & 0x6FCD3890 proven structural)',
    targetVas: ['0x6FCD3060', '0x6FCD3120', '0x6FCD4760'],
    record: recordB5A2Oasis,
  },
  {
    id: 'k9-t3-b5-a2-vipers-tower',
    batch: 'B5',
    description: 'B5 Act 2 Valley of Snakes: Fire Tower + Claw Viper Charge (2 LIVE VAs; 0x6FCFF980 unreachable post-frame-3)',
    targetVas: ['0x6FC3C1E0', '0x6FCD4DE0'],
    record: recordB5A2VipersTower,
  },
  // Note: 0x6FC959F0 (MONMODE_StepPathOrFinishToDeadMode12) is 100% proven structural in 1.13c
  // (0 of 193 DT clips in AnimData.d2 have frame events; MONSTER_StartMode(0) clears Event 0 & never schedules it).
]

// ---------------------------------------------------------------------------
// Oracle Wine + INT3 Coverage Runner & CLI
// ---------------------------------------------------------------------------

interface CliOptions {
  readonly outDir: string
  readonly only: readonly string[]
  readonly dryRunTs: boolean
  readonly rerecordDll: boolean
  readonly concurrency: number
  readonly reportOut: string | null
  readonly scratchParent: string | null
}

function parseCli(argv: readonly string[]): CliOptions {
  let outDir = BOT_PLAY_RECORDINGS_DIR
  const only: string[] = []
  let dryRunTs = false
  let rerecordDll = false
  let concurrency = 2
  let reportOut: string | null = null
  let scratchParent: string | null = null

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (): string => {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`${arg} requires a value`)
      return v
    }
    if (arg === '--out-dir') outDir = resolve(nextVal())
    else if (arg === '--only') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) only.push(s)
    } else if (arg === '--dry-run-ts') dryRunTs = true
    else if (arg === '--rerecord-dll') rerecordDll = true
    else if (arg === '--concurrency') concurrency = Math.max(1, Math.min(2, Number.parseInt(nextVal(), 10) || 1))
    else if (arg === '--report-out') reportOut = resolve(nextVal())
    else if (arg === '--scratch-dir') scratchParent = resolve(nextVal())
    else throw new Error(`Unknown flag: ${arg}`)
  }

  return { outDir, only, dryRunTs, rerecordDll, concurrency, reportOut, scratchParent }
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
    const res = spawnSync('bash', [script, buildDir], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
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
  specId: string,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer; readonly coverText: string }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `t3w1-${specId}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const d2sPath = join(cellScratch, `${specId}.d2s`)
  const scenarioPath = join(cellScratch, `${specId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${specId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`
  const coverPath = join(rawWorkDir, 'cover.ndjson')

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    const scenarioObj = buildOracleScenarioJson(bundle, specId, d2sPath)
    scenarioObj.oracleCover = [PLAY_COVERAGE_FIRST_FRAME, bundle.scenario.frames]
    writeFileSync(scenarioPath, `${JSON.stringify(scenarioObj, null, 2)}\n`, 'utf8')
    const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: pfxTmpDir }
    delete childEnv.ORACLE_PREFIX
    delete childEnv.ORACLE_DISPLAY
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, childEnv)
    if (proc.code !== 0 || !existsSync(rawTracePath) || !existsSync(coverPath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-1000)
      throw new Error(`Headless Wine oracle failed for ${specId} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    const gzErr = checkDeterministicGzipHeader(gzBytes)
    if (gzErr !== null) throw new Error(`Non-deterministic gzip for ${specId}: ${gzErr}`)
    const coverText = readFileSync(coverPath, 'utf8')
    validateCoverageNdjson(coverText, specId, {
      from: PLAY_COVERAGE_FIRST_FRAME,
      to: bundle.scenario.frames,
      entries: MANIFEST_COMBINED_FUNCTION_COUNT,
    })
    return { oracleText: rawBytes.toString('utf8'), gzBytes, coverText }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function parseCoverHitVas(coverText: string): Set<string> {
  const hits = new Set<string>()
  const lines = coverText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (ln.length === 0) continue
    const row = JSON.parse(ln) as { m?: string; va?: string }
    if (typeof row.m === 'string' && typeof row.va === 'string') {
      hits.add(`${row.m}:${normVa(row.va)}`)
    }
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

function loadCurrentUnreachedSpReachable(): Map<string, { readonly module: string; readonly va: string; readonly name: string }> {
  const raw = JSON.parse(readFileSync(SCENARIO_UNREACHED_PATH, 'utf8')) as {
    entries: Array<{ module: string; va: string; name: string; structural: boolean }>
  }
  const map = new Map<string, { readonly module: string; readonly va: string; readonly name: string }>()
  for (const e of raw.entries) {
    if (!e.structural) {
      const nv = normVa(e.va)
      map.set(`${e.module}:${nv}`, { module: e.module, va: nv, name: e.name })
    }
  }
  return map
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2))
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  const unreachedMap = loadCurrentUnreachedSpReachable()
  const allW1TargetSet = new Set(W1_TARGET_VAS.map((v) => `D2Game:${normVa(v)}`))

  const filter = new Set(opts.only)
  const selected = W1_SCENARIOS.filter((s) => {
    if (filter.size > 0 && !filter.has(s.id)) return false
    return true
  })
  if (selected.length === 0) throw new Error('No W1 scenarios matched selection')

  if (opts.dryRunTs) {
    console.log(`${LOG} Pure-TS VA-trace dry-run across ${String(selected.length)} scenarios...`)
    const tsHitAll = new Set<string>()
    for (const spec of selected) {
      const t0 = Date.now()
      beginVaTrace113c()
      let bundle: PlayRecordingBundle113c
      let trace: ReturnType<typeof endVaTrace113c>
      try {
        bundle = spec.record(resolveAreaBootstrap)
      } finally {
        trace = endVaTrace113c()
      }
      const d2gHits = new Set<string>()
      for (const entry of trace) {
        if (entry.startsWith('D2Game:')) {
          const nv = normVa(entry.slice('D2Game:'.length))
          d2gHits.add(nv)
          tsHitAll.add(nv)
        }
      }
      const hit = spec.targetVas.filter((v) => d2gHits.has(normVa(v)))
      const miss = spec.targetVas.filter((v) => !d2gHits.has(normVa(v)))
      const bonus = [...d2gHits].filter((v) => unreachedMap.has(`D2Game:${v}`) && !allW1TargetSet.has(`D2Game:${v}`))
      console.log(
        `  [${miss.length === 0 ? 'TS-ALL' : 'TS-PART'}] ${spec.id} f=${String(bundle.scenario.frames)} in=${String(bundle.scenario.inputs.length)} (${((Date.now() - t0) / 1000).toFixed(1)}s)` +
          ` hit=${String(hit.length)}/${String(spec.targetVas.length)}` +
          (miss.length > 0 ? `\n         MISS: [${miss.join(', ')}]` : '') +
          (bonus.length > 0 ? `\n         BONUS_UNREACHED(${String(bonus.length)}): [${bonus.slice(0, 10).join(', ')}]` : ''),
      )
    }
    const totalHit = W1_TARGET_VAS.filter((v) => tsHitAll.has(normVa(v)))
    const totalMiss = W1_TARGET_VAS.filter((v) => !tsHitAll.has(normVa(v)))
    console.log(`\n${LOG} TS Dry-Run Union: ${String(totalHit.length)}/${String(W1_TARGET_VAS.length)} target VAs hit.`)
    if (totalMiss.length > 0) console.log(`${LOG} TS Dry-Run Missing (${String(totalMiss.length)}): ${totalMiss.join(', ')}`)
    return
  }

  warmupOracleBinaries()
  const scratchRoot = opts.scratchParent ?? mkdtempSync(join(tmpdir(), 'k9-t3-w1-'))
  const ownsScratch = opts.scratchParent === null
  const manifestEntries: PlayRecordingManifestEntry[] = []
  const hitTargetVas = new Set<string>()
  const bonusUnreachedHits = new Set<string>()
  const pendingParityFixes: Array<Record<string, unknown>> = []
  const perScenarioDetails: Array<Record<string, unknown>> = []

  console.log(`${LOG} Running ${String(selected.length)} scenarios on real 1.13c Wine + INT3 (concurrency=${String(opts.concurrency)})...`)
  try {
    await runPool(
      selected,
      opts.concurrency,
      async (spec) => {
        const bundle = spec.record(resolveAreaBootstrap)
        const { oracleText, gzBytes, coverText } = await runWineOracleWithCover(spec.id, bundle, scratchRoot)
        const coverHits = parseCoverHitVas(coverText)

        const probe = createUnitStateProbe(oracleText)
        const replayed = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        const d2capForCompare = replayed.replayed.d2cap
        const finalBundle: PlayRecordingBundle113c =
          replayed.firstMismatch !== null ? { ...bundle, d2cap: d2capForCompare } : bundle
        const stateDiv = probe.finish()
        const cmp = compareOracleWithRecording(oracleText, d2capForCompare, finalBundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(finalBundle.scenario),
        })
        const violations = strictLockstepViolations(cmp)
        const header = JSON.parse(oracleText.split('\n')[0]!) as { s2cOutOfFrame?: unknown }
        if (header.s2cOutOfFrame !== true) violations.push('Trace header missing s2cOutOfFrame: true')

        const firstDiv =
          cmp.firstDivergence !== null ? cmp.firstDivergence.frame : violations.length > 0 ? 3 : null
        const firstStateDiv = stateDiv !== null ? stateDiv.frame : null
        const outcome: PlayRecordingOutcome = computePlayRecordingOutcome(firstDiv, firstStateDiv)
        const isZeroDiv = outcome === 'zero-divergence' && violations.length === 0

        const dllHitTargets = spec.targetVas.filter((v) => coverHits.has(`D2Game:${normVa(v)}`))
        const dllMissTargets = spec.targetVas.filter((v) => !coverHits.has(`D2Game:${normVa(v)}`))
        const dllHitAnyW1 = W1_TARGET_VAS.filter((v) => coverHits.has(`D2Game:${normVa(v)}`))
        const dllBonus = [...coverHits].filter((k) => unreachedMap.has(k) && !allW1TargetSet.has(k)).sort()

        const entry: PlayRecordingManifestEntry = {
          name: spec.id,
          issue: 2126,
          frames: finalBundle.scenario.frames,
          inputs: finalBundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence: firstDiv,
          dllFirstStateDivergence: firstStateDiv,
          outcome,
          cellId: spec.id,
          group: 'K9-T3',
          frozenAt: 'k9-issue-2126',
        }

        return {
          spec,
          finalBundle,
          gzBytes,
          entry,
          isZeroDiv,
          violations,
          firstDivDetail: cmp.firstDivergence,
          firstStateDivDetail: stateDiv,
          dllHitTargets,
          dllMissTargets,
          dllHitAnyW1,
          dllBonus,
        }
      },
      (res) => {
        if (res.isZeroDiv) {
          const bundlePath = join(opts.outDir, `${res.spec.id}.d2play.json`)
          const tracePath = join(opts.outDir, `${res.spec.id}.dll-trace.ndjson.gz`)
          writeFileAtomic(bundlePath, `${JSON.stringify(res.finalBundle)}\n`)
          writeFileAtomic(tracePath, res.gzBytes)
          manifestEntries.push(res.entry)
          for (const v of res.dllHitAnyW1) hitTargetVas.add(normVa(v))
          for (const b of res.dllBonus) bonusUnreachedHits.add(b)
          console.log(
            `  [ZERO-DIV] ${res.spec.id} f=${String(res.entry.frames)} in=${String(res.entry.inputs)} ` +
              `dllHit=${String(res.dllHitTargets.length)}/${String(res.spec.targetVas.length)} bonus=${String(res.dllBonus.length)}` +
              (res.dllMissTargets.length > 0 ? `\n             DLL_MISS: [${res.dllMissTargets.join(', ')}]` : ''),
          )
        } else {
          pendingParityFixes.push({
            scenario: res.spec.id,
            batch: res.spec.batch,
            frames: res.entry.frames,
            dllHitTargetVas: res.dllHitTargets,
            dllMissTargetVas: res.dllMissTargets,
            dllFirstDivergence: res.entry.dllFirstDivergence,
            dllFirstStateDivergence: res.entry.dllFirstStateDivergence,
            s2cDivergenceDetail: res.firstDivDetail,
            stateDivergenceDetail: res.firstStateDivDetail,
            violations: res.violations,
          })
          console.log(
            `  [PARITY-DIV] ${res.spec.id} s2cDiv=${String(res.entry.dllFirstDivergence)} stateDiv=${String(res.entry.dllFirstStateDivergence)} ` +
              `dllHit=${String(res.dllHitTargets.length)}/${String(res.spec.targetVas.length)}` +
              `\n               s2c=${JSON.stringify(res.firstDivDetail)?.slice(0, 260)}` +
              `\n               state=${JSON.stringify(res.firstStateDivDetail)?.slice(0, 260)}` +
              `\n               viol=${res.violations.slice(0, 3).join('; ')}`,
          )
        }
        perScenarioDetails.push({
          id: res.spec.id,
          batch: res.spec.batch,
          zeroDivergence: res.isZeroDiv,
          frames: res.entry.frames,
          dllHitTargets: res.dllHitTargets,
          dllMissTargets: res.dllMissTargets,
          dllBonusCount: res.dllBonus.length,
        })
      },
    )
  } finally {
    if (ownsScratch) rmSync(scratchRoot, { recursive: true, force: true })
  }

  manifestEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const sortedHitTargets = [...hitTargetVas].sort()
  const sortedBonus = [...bonusUnreachedHits].sort()
  const unhitTargets = W1_TARGET_VAS.map(normVa)
    .filter((v) => !hitTargetVas.has(v))
    .sort()
    .map((va) => ({ va, name: unreachedMap.get(`D2Game:${va}`)?.name ?? 'unknown' }))

  console.log(
    `\n${LOG} FINAL: zeroDivRecordings=${String(manifestEntries.length)}/${String(selected.length)}, ` +
      `committedHitTargetVas=${String(sortedHitTargets.length)}/${String(W1_TARGET_VAS.length)}, ` +
      `bonusUnreached=${String(sortedBonus.length)}, pendingParity=${String(pendingParityFixes.length)}, unhit=${String(unhitTargets.length)}`,
  )

  if (opts.reportOut !== null) {
    mkdirSync(dirname(opts.reportOut), { recursive: true })
    writeFileSync(
      opts.reportOut,
      `${JSON.stringify(
        {
          worker: 'W1',
          batches: ['B1', 'B2', 'B3', 'B4', 'B5'],
          targetTotal: W1_TARGET_VAS.length,
          manifestEntries,
          hitTargetVas: sortedHitTargets,
          bonusUnreachedHits: sortedBonus,
          pendingParityFixes,
          unhitTargets,
          scenarios: perScenarioDetails,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    console.log(`${LOG} Wrote report: ${opts.reportOut}`)
  }
}

main().catch((err: unknown) => {
  console.error(`${LOG} ERROR:`, err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
