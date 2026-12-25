#!/usr/bin/env npx tsx
/**
 * `#2218` (P1 / M4) — Deterministic Bot Recording Harness for High-Difficulty `/players 4` &
 * `/players 8` Scaling and Act Boss Drop Parity (`group: 'K9-DIFF'`):
 *
 * 1. `k9-diff-nm-players4-combat` (`k9-nm-sorc-a1-a5.d2s`, `difficulty=1`, `playersX=4`):
 *    Enter `L2` Blood Moor, verify `stat 100 === 4`, kill >= 6 Nightmare `/players 4` monsters,
 *    and loot >= 1 ground drop.
 * 2. `k9-diff-nm-players8-combat` (`k9-nm-sorc-a1-a5.d2s`, `difficulty=1`, `playersX=8`):
 *    Enter `L2` Blood Moor, verify `stat 100 === 8`, kill >= 6 Nightmare `/players 8` monsters,
 *    and loot >= 1 ground drop.
 * 3. `k9-diff-nm-players8-boss-drop` (`k9-nm-sorc-a1-a5.d2s`, `difficulty=1`, `playersX=8`):
 *    WP `L101` Durance L2 -> warp `L102` Durance L3, verify Mephisto (`242`) `stat 100 === 8`,
 *    kill Nightmare Mephisto, verify full `S2C 0x9C` boss drops lockstep, and loot >= 1 boss drop.
 * 4. `k9-diff-hell-players4-combat` (`k9-hell-sorc-a1-a5.d2s`, `difficulty=2`, `playersX=4`):
 *    Enter `L2` Blood Moor, verify `stat 100 === 4`, kill >= 6 Hell `/players 4` monsters
 *    (including Hell immune encounters), and loot >= 1 ground drop.
 * 5. `k9-diff-hell-players8-combat` (`k9-hell-sorc-a1-a5.d2s`, `difficulty=2`, `playersX=8`):
 *    Enter `L2` Blood Moor, verify `stat 100 === 8`, kill >= 6 Hell `/players 8` monsters
 *    (including Hell immune encounters), and loot >= 1 ground drop.
 * 6. `k9-diff-hell-players8-boss-drop` (`k9-hell-sorc-a1-a5.d2s`, `difficulty=2`, `playersX=8`):
 *    WP `L101` Durance L2 -> warp `L102` Durance L3, verify Mephisto (`242`) `stat 100 === 8`,
 *    kill Hell Mephisto, verify full `S2C 0x9C` boss drops lockstep, and loot >= 1 boss drop.
 *
 * Usage:
 *   npx tsx tools/oracle/record-k9-diff-players.ts
 *     [--only nm-p4,nm-p8,nm-p8-boss,hell-p4,hell-p8,hell-p8-boss]
 *     [--dry-run-ts | --no-oracle]
 *     [--no-manifest]
 *     [--allow-diverged]
 *     [--concurrency 1|2]
 *     [--oracle-build <dir>]
 *     [--report-json <path>]
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  parseD2CapJsonl,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import {
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_MONSTER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseInventoryItem,
  extractReadOnlyKernelView,
  findBestFrontierTile,
  findFreeInventoryGridSlot,
  findNearestWalkableTile,
  hasClearLine,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readUnitStat,
  type ObservedGroundItem,
  type ObservedMonster,
  type ObservedPoint,
  type ObservedRoom2,
} from './bot/index.ts'
import {
  PLAY_RECORDING_JOIN_KERNEL_FRAME,
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
  type OracleLockstepDivergence,
  type OracleUnitStateDivergence,
} from './import-play-recording.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'
import {
  buildHeadlessOracleEnv,
  createWinePrefixPool,
  resolveOracleRoot,
  type WinePrefixPool,
} from './wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const RUN_HEADLESS_SCRIPT = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')

const ISSUE_NUMBER = 2218
const FROZEN_AT = 'k9-issue-2218'
const GROUP_NAME = 'K9-DIFF'
const DEFAULT_SEED = 12345
const MAX_SAFE_INPUTS = 7500

const SKILL_FROZEN_ARMOR = 40
const SKILL_STATIC_FIELD = 42
const SKILL_FIRE_BALL = 47
const SKILL_TELEPORT = 54
const SKILL_FROZEN_ORB = 64

const MEPHISTO_CLASS_ID = 242
const STAT_MONSTER_PLAYERCOUNT = 100
const RESIST_STAT_IDS: readonly number[] = [36, 37, 39, 41, 43, 45]
const STAT_FIRE_RESIST = 39
const STAT_LIGHT_RESIST = 41
const STAT_COLD_RESIST = 43

type ScenarioKey =
  | 'nm-p4'
  | 'nm-p8'
  | 'nm-p8-boss'
  | 'hell-p4'
  | 'hell-p8'
  | 'hell-p8-boss'

interface ScenarioSpec {
  readonly key: ScenarioKey
  readonly name: string
  readonly difficulty: 1 | 2
  readonly playersX: 4 | 8
  readonly saveFile: string
  readonly kind: 'combat' | 'boss-drop'
  readonly mapSeed: number
}

const SCENARIO_SPECS: readonly ScenarioSpec[] = [
  {
    key: 'nm-p4',
    name: 'k9-diff-nm-players4-combat',
    difficulty: 1,
    playersX: 4,
    saveFile: 'k9-nm-sorc-a1-a5.d2s',
    kind: 'combat',
    mapSeed: DEFAULT_SEED,
  },
  {
    key: 'nm-p8',
    name: 'k9-diff-nm-players8-combat',
    difficulty: 1,
    playersX: 8,
    saveFile: 'k9-nm-sorc-a1-a5.d2s',
    kind: 'combat',
    mapSeed: DEFAULT_SEED,
  },
  {
    key: 'nm-p8-boss',
    name: 'k9-diff-nm-players8-boss-drop',
    difficulty: 1,
    playersX: 8,
    saveFile: 'k9-nm-sorc-a1-a5.d2s',
    kind: 'boss-drop',
    mapSeed: DEFAULT_SEED,
  },
  {
    key: 'hell-p4',
    name: 'k9-diff-hell-players4-combat',
    difficulty: 2,
    playersX: 4,
    saveFile: 'k9-hell-sorc-a1-a5.d2s',
    kind: 'combat',
    mapSeed: DEFAULT_SEED,
  },
  {
    key: 'hell-p8',
    name: 'k9-diff-hell-players8-combat',
    difficulty: 2,
    playersX: 8,
    saveFile: 'k9-hell-sorc-a1-a5.d2s',
    kind: 'combat',
    mapSeed: DEFAULT_SEED,
  },
  {
    key: 'hell-p8-boss',
    name: 'k9-diff-hell-players8-boss-drop',
    difficulty: 2,
    playersX: 8,
    saveFile: 'k9-hell-sorc-a1-a5.d2s',
    kind: 'boss-drop',
    mapSeed: DEFAULT_SEED,
  },
]

interface ScenarioMetrics {
  readonly key: ScenarioKey
  readonly name: string
  readonly difficulty: 1 | 2
  readonly playersX: 4 | 8
  readonly saveFile: string
  readonly mapSeed: number
  readonly frames: number
  readonly inputs: number
  readonly kills: number
  readonly lootedCodes: readonly string[]
  readonly observedStat100Values: readonly number[]
  readonly immuneEncounterCount: number
  readonly bossClassId: number | null
  readonly bossKilled: boolean
  readonly bossDeathFrame: number | null
  readonly bossDropGroundCount: number
  readonly bossDrop0x9cCount: number
  readonly bossDrop0x9cDropToGroundCount: number
}

interface OracleVerificationSummary {
  readonly metrics: ScenarioMetrics
  readonly status: 'dry-run-ts' | 'zero-divergence' | 'diverged'
  readonly s2cOutOfFrame: boolean | null
  readonly dllFramesCompared: number | null
  readonly dllMatchingFrames: number | null
  readonly strictViolations: readonly string[]
  readonly firstS2cDivergence: OracleLockstepDivergence | null
  readonly firstStateDivergence: OracleUnitStateDivergence | null
  readonly manifestEntry: PlayRecordingManifestEntry | null
  readonly reproCommand: string
}

interface BuiltScenarioResult {
  readonly bundle: PlayRecordingBundle113c
  readonly metrics: ScenarioMetrics
}

function readMonsterStat(driver: BotDriver, unitId: number, statId: number): number {
  const { m, pGame } = extractReadOnlyKernelView(driver.adapter)
  if (pGame === 0) return 0
  const bucket = unitId & 0x7f
  let pMon = m.u32((pGame + 0x1320 + bucket * 4) >>> 0) >>> 0
  let guard = 0
  while (pMon !== 0 && guard++ < 512) {
    if ((m.u32((pMon + 0x0c) >>> 0) >>> 0) === (unitId >>> 0)) {
      return readUnitStat(m, pMon, statId, 0) | 0
    }
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function isMonsterImmune(driver: BotDriver, unitId: number): boolean {
  for (let i = 0; i < RESIST_STAT_IDS.length; i++) {
    if (readMonsterStat(driver, unitId, RESIST_STAT_IDS[i]!) >= 100) {
      return true
    }
  }
  return false
}

function isPlayerDead(driver: BotDriver): boolean {
  const plr = driver.observePlayer()
  return plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17
}

function drinkPotionIfLow(
  driver: BotDriver,
  minMana: number,
  minHpPct = 65,
  reserveRejuvsForHp = 3,
): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === 17) return
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return

  const items = readPlayerInventoryItems(driver.adapter)
  const rejuvs = items.filter((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
  if (rejuvs.length > 0 && (needHp || rejuvs.length > reserveRejuvsForHp)) {
    driver.sendC2S(encodeUseInventoryItem(rejuvs[0]!.unitId, plr.x, plr.y))
    driver.stepFrames(2)
    return
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 55 })
}

function kiteAwayFromCloseHostiles(
  driver: BotDriver,
  areaId: number,
  dangerRadius = 5.5,
  desiredEscapeDist = 13,
): boolean {
  const plr = driver.observePlayer()
  const hostiles = listHostilesInArea(driver, areaId)
  if (hostiles.length === 0) return false
  const nearest = hostiles[0]!
  const dNearest = Math.hypot(plr.x - nearest.x, plr.y - nearest.y)
  if (dNearest > dangerRadius) return false

  // Compute vector away from nearby hostiles within dangerRadius + 4.
  let pushX = 0
  let pushY = 0
  for (const h of hostiles) {
    const d = Math.hypot(plr.x - h.x, plr.y - h.y)
    if (d > dangerRadius + 5) break
    const w = 1 / Math.max(1, d)
    pushX += ((plr.x - h.x) / Math.max(0.5, d)) * w
    pushY += ((plr.y - h.y) / Math.max(0.5, d)) * w
  }
  const len = Math.hypot(pushX, pushY)
  const dirX = len > 1e-3 ? pushX / len : 1
  const dirY = len > 1e-3 ? pushY / len : 0

  const grid = readLoadedCollisionGrid(driver.adapter)
  const candidates: ObservedPoint[] = [
    { x: Math.round(plr.x + dirX * desiredEscapeDist), y: Math.round(plr.y + dirY * desiredEscapeDist) },
    { x: Math.round(plr.x - dirY * desiredEscapeDist), y: Math.round(plr.y + dirX * desiredEscapeDist) },
    { x: Math.round(plr.x + dirY * desiredEscapeDist), y: Math.round(plr.y - dirX * desiredEscapeDist) },
    { x: Math.round(plr.x - dirX * desiredEscapeDist), y: Math.round(plr.y - dirY * desiredEscapeDist) },
  ]

  let bestSpot: ObservedPoint | null = null
  let bestClearance = -1
  for (const cand of candidates) {
    const tile = findNearestWalkableTile(grid, cand.x, cand.y, {
      maxRadius: 5,
      requiredLevelId: areaId,
    })
    if (tile === null || chebyshevDist(plr.x, plr.y, tile.x, tile.y) < 5) continue
    let minHostileDist = 999
    for (const h of hostiles) {
      const dh = Math.hypot(tile.x - h.x, tile.y - h.y)
      if (dh < minHostileDist) minHostileDist = dh
    }
    if (minHostileDist > bestClearance) {
      bestClearance = minHostileDist
      bestSpot = tile
    }
  }

  if (bestSpot !== null && canCastTeleport(driver)) {
    if (plr.rightSkillId !== SKILL_TELEPORT) {
      driver.selectSkill('right', SKILL_TELEPORT)
    }
    driver.sendC2S(encodeRightSkillOnLocation(bestSpot.x, bestSpot.y))
    driver.stepFrames(10)
    return true
  }
  if (bestSpot !== null) {
    driver.walkTo(bestSpot.x, bestSpot.y, {
      arrivalRadius: 3,
      maxFrames: 30,
      engageBlockingMonsters: false,
    })
    return true
  }
  return false
}

function castFrozenArmor(driver: BotDriver): void {
  const plr = driver.observePlayer()
  if (plr.mana < 15) return
  driver.selectSkill('right', SKILL_FROZEN_ARMOR)
  driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
  driver.stepFrames(10)
}

function canCastTeleport(driver: BotDriver): boolean {
  const plr = driver.observePlayer()
  return plr.mana >= 28 && plr.learnedSkills.some((s) => s.skillId === SKILL_TELEPORT && s.level > 0)
}

function castTeleportStepToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  maxStepDist = 20,
): boolean {
  if (!canCastTeleport(driver)) return false
  const plr = driver.observePlayer()
  const dx = target.x - plr.x
  const dy = target.y - plr.y
  const dist = Math.hypot(dx, dy)
  if (dist < 4) return false
  const scale = dist > maxStepDist ? maxStepDist / dist : 1
  const rawX = Math.round(plr.x + dx * scale)
  const rawY = Math.round(plr.y + dy * scale)
  const grid = readLoadedCollisionGrid(driver.adapter)
  const tile = findNearestWalkableTile(grid, rawX, rawY, {
    maxRadius: 5,
    requiredLevelId: levelId,
  })
  if (tile === null || chebyshevDist(plr.x, plr.y, tile.x, tile.y) < 3) {
    return false
  }
  if (plr.rightSkillId !== SKILL_TELEPORT) {
    driver.selectSkill('right', SKILL_TELEPORT)
  }
  driver.sendC2S(encodeRightSkillOnLocation(tile.x, tile.y))
  driver.stepFrames(10)
  const after = driver.observePlayer()
  return chebyshevDist(plr.x, plr.y, after.x, after.y) >= 2
}

function listHostilesInArea(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  const units = readActiveUnits(driver.adapter)
  return units.monsters
    .filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
}

function canLootGroundItem(driver: BotDriver, item: ObservedGroundItem): boolean {
  if (item.code.trim() === 'gld') return true
  const tables = driver.adapter.bridge.tables ?? getDefault113cItemDataTables()
  const inv = readPlayerInventoryItems(driver.adapter)
  const slot = findFreeInventoryGridSlot(inv, item.code, (code) => {
    const meta = tables.getItemBaseMeta(code.trim())
    return {
      invWidth: meta !== undefined ? meta.invWidth : 1,
      invHeight: meta !== undefined ? meta.invHeight : 1,
    }
  })
  return slot !== null
}

function tryLootGroundDrop(
  driver: BotDriver,
  areaId: number,
  options: {
    readonly allowedUnitIds?: ReadonlySet<number> | undefined
    readonly preferNonGold?: boolean | undefined
    readonly maxDist?: number | undefined
  } = {},
): ObservedGroundItem | null {
  const plr = driver.observePlayer()
  const maxDist = options.maxDist ?? 30
  const maxDistSq = maxDist * maxDist
  const units = readActiveUnits(driver.adapter)
  const candidates = units.groundItems.filter((it) => {
    if (it.levelId !== areaId) return false
    if (options.allowedUnitIds !== undefined && !options.allowedUnitIds.has(it.unitId)) return false
    if (distSq(plr.x, plr.y, it.x, it.y) > maxDistSq) return false
    return canLootGroundItem(driver, it)
  })
  if (candidates.length === 0) return null

  const preferNonGold = options.preferNonGold === true
  candidates.sort((a, b) => {
    if (preferNonGold) {
      const aGold = a.code.trim() === 'gld' ? 1 : 0
      const bGold = b.code.trim() === 'gld' ? 1 : 0
      if (aGold !== bGold) return aGold - bGold
    }
    return distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId
  })

  for (let i = 0; i < Math.min(3, candidates.length); i++) {
    const chosen = candidates[i]!
    const picked = driver.pickupGroundItem(chosen.unitId, { maxFrames: 180 })
    if (picked !== null) return picked
  }
  return null
}

function needsUrgentHeal(driver: BotDriver, minHpPct = 75): boolean {
  const plr = driver.observePlayer()
  return plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
}

function findOrWalkToHostile(
  driver: BotDriver,
  areaId: number,
  maxDist: number,
  visitedRooms: Set<number>,
): ObservedMonster {
  const pickReady = (): ObservedMonster | null => {
    const plr = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    for (const mon of listHostilesInArea(driver, areaId)) {
      if (chebyshevDist(plr.x, plr.y, mon.x, mon.y) > maxDist) continue
      if (!hasClearLine(grid, plr.x, plr.y, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C)) continue
      return mon
    }
    return null
  }

  for (let attempt = 0; attempt < 28; attempt++) {
    if (isPlayerDead(driver)) break
    drinkPotionIfLow(driver, 40, 75, 4)
    const ready = pickReady()
    if (ready !== null) return ready

    const hostiles = listHostilesInArea(driver, areaId)
    if (hostiles.length > 0) {
      const target = hostiles[0]!
      driver.walkTo(target.x, target.y, {
        arrivalRadius: Math.max(6, Math.min(maxDist - 2, 10)),
        maxFrames: 80,
        engageBlockingMonsters: false,
        stopWhen: () => pickReady() !== null || needsUrgentHeal(driver, 75),
      })
      drinkPotionIfLow(driver, 40, 75, 4)
      const after = pickReady()
      if (after !== null) return after
    }

    const room2s = readGeneratedLevelRooms(driver.adapter, areaId)
    const plr = driver.observePlayer()
    const candidates = room2s
      .filter((r) => !visitedRooms.has(r.roomExPtr))
      .sort((a, b) => {
        const ax = a.subX + (a.subW >> 1)
        const ay = a.subY + (a.subH >> 1)
        const bx = b.subX + (b.subW >> 1)
        const by = b.subY + (b.subH >> 1)
        return distSq(plr.x, plr.y, ax, ay) - distSq(plr.x, plr.y, bx, by)
      })
    if (candidates.length === 0) {
      visitedRooms.clear()
      continue
    }
    const nextRoom = candidates[0]!
    visitedRooms.add(nextRoom.roomExPtr)
    driver.walkTo(nextRoom.subX + (nextRoom.subW >> 1), nextRoom.subY + (nextRoom.subH >> 1), {
      arrivalRadius: 8,
      maxFrames: 120,
      engageBlockingMonsters: false,
      stopWhen: () =>
        pickReady() !== null ||
        listHostilesInArea(driver, areaId).length > 0 ||
        needsUrgentHeal(driver, 75),
    })
  }

  const fallback = listHostilesInArea(driver, areaId)[0]
  if (fallback !== undefined) return fallback
  throw new Error(`No hostile monster found in area ${String(areaId)}`)
}

function pickSorceressSkillForMonster(
  driver: BotDriver,
  mon: ObservedMonster,
  volley: number,
): number {
  const fireRes = readMonsterStat(driver, mon.unitId, STAT_FIRE_RESIST)
  const coldRes = readMonsterStat(driver, mon.unitId, STAT_COLD_RESIST)
  if (fireRes >= 100 && coldRes < 100) return SKILL_FROZEN_ORB
  if (coldRes >= 100 && fireRes < 100) return SKILL_FIRE_BALL
  if (coldRes < fireRes) return SKILL_FROZEN_ORB
  return volley % 3 === 0 ? SKILL_FROZEN_ORB : SKILL_FIRE_BALL
}

function recordBloodMoorCombat(
  spec: ScenarioSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): BuiltScenarioResult {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, spec.saveFile)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.mapSeed,
    difficulty: spec.difficulty,
    playersX: spec.playersX,
    resolveAreaBootstrap,
    maxFrames: spec.difficulty === 2 && spec.playersX === 8 ? 6800 : 5200,
  })
  driver.stepFrames(3)

  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 950,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`${spec.name}: failed to enter Blood Moor (area=${String(driver.currentAreaId)})`)
  }
  castFrozenArmor(driver)

  const visitedRooms = new Set<number>()
  const killedIds = new Set<number>()
  const observedStat100 = new Set<number>()
  const immuneUnitIds = new Set<number>()
  const lootedCodes: string[] = []
  const startFrame = driver.frame
  const maxCombatFrames = spec.difficulty === 2 && spec.playersX === 8 ? 5200 : 3600

  const scanHostileMetadata = (): void => {
    for (const mon of listHostilesInArea(driver, 2)) {
      const pCount = readMonsterStat(driver, mon.unitId, STAT_MONSTER_PLAYERCOUNT)
      if (pCount > 0) observedStat100.add(pCount)
      if (isMonsterImmune(driver, mon.unitId)) {
        immuneUnitIds.add(mon.unitId)
      }
    }
  }

  while (
    driver.frame - startFrame < maxCombatFrames &&
    (killedIds.size < 6 ||
      lootedCodes.length < 1 ||
      (spec.difficulty === 2 && immuneUnitIds.size < 1))
  ) {
    if (isPlayerDead(driver)) {
      throw new Error(`${spec.name}: player died in Blood Moor at F${String(driver.frame)}`)
    }
    drinkPotionIfLow(driver, 45, 75, 4)
    kiteAwayFromCloseHostiles(driver, 2, 7.5, 14)
    scanHostileMetadata()

    if (killedIds.size >= 2 && lootedCodes.length < 1) {
      const picked = tryLootGroundDrop(driver, 2, { preferNonGold: true, maxDist: 22 })
      if (picked !== null) {
        lootedCodes.push(picked.code.trim())
        if (
          killedIds.size >= 6 &&
          lootedCodes.length >= 1 &&
          (spec.difficulty !== 2 || immuneUnitIds.size >= 1)
        ) {
          break
        }
      }
    }

    const target = findOrWalkToHostile(driver, 2, 14, visitedRooms)
    scanHostileMetadata()

    // Open with Static Field on high-HP `/players 4` & `/players 8` targets when safe.
    const lightRes = readMonsterStat(driver, target.unitId, STAT_LIGHT_RESIST)
    if (lightRes < 100 && target.maxHp > 0 && target.hp * 100 > target.maxHp * 60) {
      const plr = driver.observePlayer()
      const nearestHostile = listHostilesInArea(driver, 2)[0]
      const safeForStatic =
        nearestHostile === undefined || Math.hypot(plr.x - nearestHostile.x, plr.y - nearestHostile.y) > 6.5
      if (safeForStatic && chebyshevDist(plr.x, plr.y, target.x, target.y) <= 8) {
        driver.selectSkill('right', SKILL_STATIC_FIELD)
        driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
        driver.stepFrames(10)
      }
    }

    let lastHp = target.hp
    let skillId = pickSorceressSkillForMonster(driver, target, 0)
    for (let volley = 0; volley < 16 && driver.frame - startFrame < maxCombatFrames; volley++) {
      if (isPlayerDead(driver)) {
        const rejuvLeft = readPlayerInventoryItems(driver.adapter).filter(
          (it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'),
        ).length
        throw new Error(
          `${spec.name}: player died fighting in Blood Moor at F${String(driver.frame)} (kills=${String(killedIds.size)}, rejuvLeft=${String(rejuvLeft)})`,
        )
      }
      const tookDamage = needsUrgentHeal(driver, 75)
      drinkPotionIfLow(driver, 35, 75, 4)
      if (kiteAwayFromCloseHostiles(driver, 2, tookDamage ? 14 : 7.5, 14)) {
        continue
      }
      const fresh = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === target.unitId)
      if (fresh === undefined || fresh.isDead || fresh.hp <= 0) {
        killedIds.add(target.unitId)
        break
      }
      if (volley >= 2 && fresh.hp >= lastHp) {
        skillId = skillId === SKILL_FROZEN_ORB ? SKILL_FIRE_BALL : SKILL_FROZEN_ORB
      } else if (volley > 0) {
        skillId = pickSorceressSkillForMonster(driver, fresh, volley)
      }
      lastHp = fresh.hp

      const plr = driver.observePlayer()
      if (plr.mana < (skillId === SKILL_FROZEN_ORB ? 35 : 15)) {
        driver.stepFrames(18, () => {
          const pNow = driver.observePlayer()
          const nearH = listHostilesInArea(driver, 2)[0]
          return (
            pNow.mana >= 38 ||
            needsUrgentHeal(driver, 75) ||
            (nearH !== undefined && Math.hypot(pNow.x - nearH.x, pNow.y - nearH.y) <= 7.5)
          )
        })
        continue
      }
      const dist = chebyshevDist(plr.x, plr.y, fresh.x, fresh.y)
      if (dist > 15) {
        driver.walkTo(fresh.x, fresh.y, {
          arrivalRadius: 9,
          maxFrames: 50,
          engageBlockingMonsters: false,
          stopWhen: () => {
            const pNow = driver.observePlayer()
            const nearH = listHostilesInArea(driver, 2)[0]
            return (
              needsUrgentHeal(driver, 75) ||
              (nearH !== undefined && Math.hypot(pNow.x - nearH.x, pNow.y - nearH.y) <= 7.5)
            )
          },
        })
      }
      const pCast = driver.observePlayer()
      if (pCast.rightSkillId !== skillId) {
        driver.selectSkill('right', skillId)
      }
      if (skillId === SKILL_FROZEN_ORB) {
        driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
        driver.stepFrames(25, () => {
          const pNow = driver.observePlayer()
          const nearH = listHostilesInArea(driver, 2)[0]
          return (
            needsUrgentHeal(driver, 75) ||
            (nearH !== undefined && Math.hypot(pNow.x - nearH.x, pNow.y - nearH.y) <= 6.5)
          )
        })
      } else {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
        driver.stepFrames(11, () => {
          const pNow = driver.observePlayer()
          const nearH = listHostilesInArea(driver, 2)[0]
          return (
            needsUrgentHeal(driver, 75) ||
            (nearH !== undefined && Math.hypot(pNow.x - nearH.x, pNow.y - nearH.y) <= 6.5)
          )
        })
      }
    }

    // Tally collateral AoE kills and scan nearby loot.
    for (const m of readActiveUnits(driver.adapter).monsters) {
      if (m.levelId === 2 && m.isHostile && (m.isDead || m.hp <= 0)) {
        killedIds.add(m.unitId)
      }
    }
    if (lootedCodes.length < 1) {
      const picked = tryLootGroundDrop(driver, 2, { preferNonGold: true, maxDist: 24 })
      if (picked !== null) {
        lootedCodes.push(picked.code.trim())
      }
    }
  }

  // Final sweep for ground loot if combat finished before pickup.
  if (lootedCodes.length < 1) {
    driver.stepFrames(10)
    const picked = tryLootGroundDrop(driver, 2, { preferNonGold: false, maxDist: 40 })
    if (picked !== null) {
      lootedCodes.push(picked.code.trim())
    }
  }

  driver.stepFrames(25)
  if (isPlayerDead(driver)) {
    throw new Error(`${spec.name}: player ended dead at F${String(driver.frame)}`)
  }
  if (killedIds.size < 6) {
    throw new Error(`${spec.name}: expected >= 6 kills, got ${String(killedIds.size)}`)
  }
  if (lootedCodes.length < 1) {
    throw new Error(`${spec.name}: expected >= 1 ground drop looted, got 0`)
  }
  const stat100Arr = [...observedStat100].sort((a, b) => a - b)
  if (!observedStat100.has(spec.playersX)) {
    throw new Error(
      `${spec.name}: expected monster stat 100 === ${String(spec.playersX)}, observed [${stat100Arr.join(',')}]`,
    )
  }
  if (spec.difficulty === 2 && immuneUnitIds.size < 1) {
    throw new Error(`${spec.name}: expected >= 1 Hell immune monster encounter, got 0`)
  }

  const diffLabel = spec.difficulty === 1 ? 'Nightmare' : 'Hell'
  const exported = driver.finishAndExport(spec.name, {
    description: `P1 ${diffLabel} /players ${String(spec.playersX)} Blood Moor combat (kills=${String(killedIds.size)}, loot=${lootedCodes.join(',')}, #2218)`,
  })
  if (exported.bundle.scenario.inputs.length > MAX_SAFE_INPUTS) {
    throw new Error(
      `${spec.name}: input count ${String(exported.bundle.scenario.inputs.length)} exceeds safe ceiling ${String(MAX_SAFE_INPUTS)}`,
    )
  }

  return {
    bundle: exported.bundle,
    metrics: {
      key: spec.key,
      name: spec.name,
      difficulty: spec.difficulty,
      playersX: spec.playersX,
      saveFile: spec.saveFile,
      mapSeed: spec.mapSeed,
      frames: exported.bundle.scenario.frames,
      inputs: exported.bundle.scenario.inputs.length,
      kills: killedIds.size,
      lootedCodes,
      observedStat100Values: stat100Arr,
      immuneEncounterCount: immuneUnitIds.size,
      bossClassId: null,
      bossKilled: false,
      bossDeathFrame: null,
      bossDropGroundCount: 0,
      bossDrop0x9cCount: 0,
      bossDrop0x9cDropToGroundCount: 0,
    },
  }
}

function pointToSegmentDist(
  mx: number,
  my: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax
  const aby = by - ay
  const abLenSq = abx * abx + aby * aby
  if (abLenSq <= 1e-6) return Math.hypot(mx - ax, my - ay)
  const t = Math.max(0, Math.min(1, ((mx - ax) * abx + (my - ay) * aby) / abLenSq))
  return Math.hypot(mx - (ax + t * abx), my - (ay + t * aby))
}

function countBossDrop0x9cPackets(
  d2capText: string,
  bossDeathFrame: number,
  endFrame: number,
): {
  readonly total0x9c: number
  readonly dropToGround0x9c: number
  readonly frames: readonly number[]
  readonly actions: readonly string[]
} {
  const cap = parseD2CapJsonl(d2capText)
  let total0x9c = 0
  let dropToGround0x9c = 0
  const frames: number[] = []
  const actions: string[] = []
  for (const r of cap.records) {
    if (r.conn !== 'game' || r.dir !== 's2c') continue
    const frame = (r.t - 1000) / 40
    if (frame < bossDeathFrame - 30 || frame > endFrame) continue
    const lower = r.hex.toLowerCase()
    if (!lower.startsWith('9c') || lower.length < 4) continue
    total0x9c++
    const action = Number.parseInt(lower.slice(2, 4), 16)
    frames.push(frame)
    actions.push(`0x${lower.slice(2, 4)}`)
    if (action === 0x03 || action === 0x00 || action === 0x02) {
      dropToGround0x9c++
    }
  }
  return { total0x9c, dropToGround0x9c, frames, actions }
}

function findWalkableTileInRoom(
  driver: BotDriver,
  levelId: number,
  room: ObservedRoom2,
  preferPoint: ObservedPoint,
): ObservedPoint | null {
  const grid = readLoadedCollisionGrid(driver.adapter)
  const cx = room.subX + (room.subW >> 1)
  const cy = room.subY + (room.subH >> 1)
  const nearCenter = findNearestWalkableTile(grid, cx, cy, {
    maxRadius: Math.max(4, Math.min(room.subW, room.subH) >> 1),
    requiredLevelId: levelId,
  })
  if (nearCenter !== null) return nearCenter

  let best: ObservedPoint | null = null
  let bestD = Number.MAX_SAFE_INTEGER
  for (let y = room.subY + 1; y < room.subY + room.subH - 1; y += 2) {
    for (let x = room.subX + 1; x < room.subX + room.subW - 1; x += 2) {
      if (grid.getLevelIdAt(x, y) !== levelId) continue
      if (!grid.isWalkable(x, y)) continue
      const d = distSq(x, y, preferPoint.x, preferPoint.y)
      if (d < bestD) {
        bestD = d
        best = { x, y }
      }
    }
  }
  return best
}

function roomsTouchEdge(a: ObservedRoom2, b: ObservedRoom2): boolean {
  const ax0 = a.subX
  const ay0 = a.subY
  const ax1 = a.subX + a.subW
  const ay1 = a.subY + a.subH
  const bx0 = b.subX
  const by0 = b.subY
  const bx1 = b.subX + b.subW
  const by1 = b.subY + b.subH
  const overlapX = Math.min(ax1, bx1) - Math.max(ax0, bx0)
  const overlapY = Math.min(ay1, by1) - Math.max(ay0, by0)
  // Share a horizontal or vertical edge segment (>= 4 subtiles), not just a corner.
  return (
    (overlapX >= 4 && Math.abs(ay1 - by0) <= 2) ||
    (overlapX >= 4 && Math.abs(by1 - ay0) <= 2) ||
    (overlapY >= 4 && Math.abs(ax1 - bx0) <= 2) ||
    (overlapY >= 4 && Math.abs(bx1 - ax0) <= 2)
  )
}

function findRoom2BfsPath(
  rooms2: readonly ObservedRoom2[],
  startPos: ObservedPoint,
  targetRoom: ObservedRoom2,
): readonly ObservedRoom2[] {
  let startIdx = -1
  let targetIdx = -1
  let bestStartDist = Number.MAX_SAFE_INTEGER
  for (let i = 0; i < rooms2.length; i++) {
    const r = rooms2[i]!
    if (r.roomExPtr === targetRoom.roomExPtr) targetIdx = i
    if (
      startPos.x >= r.subX &&
      startPos.x < r.subX + r.subW &&
      startPos.y >= r.subY &&
      startPos.y < r.subY + r.subH
    ) {
      startIdx = i
      bestStartDist = -1
    } else if (bestStartDist >= 0) {
      const cx = r.subX + (r.subW >> 1)
      const cy = r.subY + (r.subH >> 1)
      const d = distSq(startPos.x, startPos.y, cx, cy)
      if (d < bestStartDist) {
        bestStartDist = d
        startIdx = i
      }
    }
  }
  if (startIdx < 0 || targetIdx < 0) return [targetRoom]
  if (startIdx === targetIdx) return [targetRoom]

  const parent = new Int32Array(rooms2.length).fill(-1)
  const visited = new Uint8Array(rooms2.length)
  const queue: number[] = [startIdx]
  visited[startIdx] = 1
  let head = 0
  while (head < queue.length) {
    const cur = queue[head++]!
    if (cur === targetIdx) break
    const rCur = rooms2[cur]!
    for (let nxt = 0; nxt < rooms2.length; nxt++) {
      if (visited[nxt] !== 0) continue
      if (roomsTouchEdge(rCur, rooms2[nxt]!)) {
        visited[nxt] = 1
        parent[nxt] = cur
        queue.push(nxt)
      }
    }
  }
  if (visited[targetIdx] === 0) return [targetRoom]
  const path: ObservedRoom2[] = []
  let cur = targetIdx
  while (cur !== -1) {
    path.push(rooms2[cur]!)
    cur = parent[cur]!
  }
  path.reverse()
  return path
}

function navigateToWarpViaTeleport(
  driver: BotDriver,
  levelId: number,
  destLevelId: number,
  maxFrames: number,
): boolean {
  const endFrame = Math.min(driver.maxFrames - 400, driver.frame + maxFrames)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const warpRoom = rooms2.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  if (warpRoom === undefined) {
    console.log(`[nav-warp] L${String(levelId)}->L${String(destLevelId)}: no warpRoom found`)
    return false
  }

  const warpEntry = warpRoom.warps.find((w) => w.destLevelId === destLevelId)
  const warpPreset =
    warpEntry !== undefined
      ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
      : warpRoom.presets.find((p) => p.unitType === 5)
  const warpGoal: ObservedPoint =
    warpPreset !== undefined
      ? { x: warpPreset.x, y: warpPreset.y }
      : { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }

  const roomPath = findRoom2BfsPath(rooms2, driver.observePlayer(), warpRoom)
  let pathCursor = roomPath.length > 1 ? 1 : 0
  const visitedBuckets = new Set<string>()
  let stalls = 0
  let prevX = -1
  let prevY = -1

  while (driver.frame < endFrame && driver.currentAreaId === levelId) {
    const iterStart = driver.frame
    if (isPlayerDead(driver)) {
      console.log(`[nav-warp] L${String(levelId)}->L${String(destLevelId)}: player died at F${String(driver.frame)}`)
      return false
    }
    drinkPotionIfLow(driver, 40, 75, 2)

    const loadedWarp = readActiveUnits(driver.adapter).warps.find(
      (w) => w.levelId === levelId && w.destLevelId === destLevelId,
    )
    const plr = driver.observePlayer()
    if (loadedWarp !== undefined && chebyshevDist(plr.x, plr.y, loadedWarp.x, loadedWarp.y) <= 18) {
      if (chebyshevDist(plr.x, plr.y, loadedWarp.x, loadedWarp.y) > 4) {
        castTeleportStepToward(driver, levelId, { x: loadedWarp.x, y: loadedWarp.y }, 18)
      }
      if (driver.enterWarp({ destLevelId }, { maxFrames: 200 })) {
        return true
      }
    }

    // Advance Room2 BFS waypoint cursor whenever we get close to the current target room.
    while (pathCursor < roomPath.length - 1) {
      const rCur = roomPath[pathCursor]!
      const rcx = rCur.subX + (rCur.subW >> 1)
      const rcy = rCur.subY + (rCur.subH >> 1)
      if (Math.hypot(plr.x - rcx, plr.y - rcy) <= 18) {
        pathCursor++
      } else {
        break
      }
    }
    const targetRoom = roomPath[pathCursor] ?? warpRoom
    const goal: ObservedPoint =
      loadedWarp !== undefined
        ? { x: loadedWarp.x, y: loadedWarp.y }
        : targetRoom.roomExPtr === warpRoom.roomExPtr
          ? warpGoal
          : { x: targetRoom.subX + (targetRoom.subW >> 1), y: targetRoom.subY + (targetRoom.subH >> 1) }

    // Find the best loaded walkable tile within Teleport range (`7..23`) strictly closer to `goal`
    // (or unvisited loaded tile if we stalled).
    const grid = readLoadedCollisionGrid(driver.adapter)
    const curDist = Math.hypot(plr.x - goal.x, plr.y - goal.y)
    let bestTeleportTile: ObservedPoint | null = null
    let bestScore = Number.MAX_SAFE_INTEGER

    for (const r of grid.rooms) {
      if (r.levelId !== levelId) continue
      for (let y = r.subY + 1; y < r.subY + r.subH - 1; y += 2) {
        for (let x = r.subX + 1; x < r.subX + r.subW - 1; x += 2) {
          const stepDist = Math.hypot(x - plr.x, y - plr.y)
          if (stepDist < 7 || stepDist > 23) continue
          if (!grid.isWalkable(x, y)) continue
          const bk = `${String(Math.floor(x / 10))},${String(Math.floor(y / 10))}`
          if (visitedBuckets.has(bk)) continue
          const dGoal = Math.hypot(x - goal.x, y - goal.y)
          if (dGoal < bestScore) {
            bestScore = dGoal
            bestTeleportTile = { x, y }
          }
        }
      }
    }

    if (bestTeleportTile !== null && (bestScore < curDist - 2 || stalls >= 1)) {
      if (!canCastTeleport(driver)) {
        driver.stepFrames(18, () => canCastTeleport(driver) || needsUrgentHeal(driver, 75))
      }
      if (canCastTeleport(driver)) {
        const pBefore = driver.observePlayer()
        if (pBefore.rightSkillId !== SKILL_TELEPORT) {
          driver.selectSkill('right', SKILL_TELEPORT)
        }
        visitedBuckets.add(`${String(Math.floor(pBefore.x / 10))},${String(Math.floor(pBefore.y / 10))}`)
        driver.sendC2S(encodeRightSkillOnLocation(bestTeleportTile.x, bestTeleportTile.y))
        driver.stepFrames(10)
        const pAfter = driver.observePlayer()
        visitedBuckets.add(`${String(Math.floor(pAfter.x / 10))},${String(Math.floor(pAfter.y / 10))}`)
        if (chebyshevDist(pBefore.x, pBefore.y, pAfter.x, pAfter.y) >= 3) {
          stalls = 0
          prevX = pAfter.x
          prevY = pAfter.y
          continue
        }
      }
    }

    // Fallback: walk to best frontier biased toward `goal` (opens closed doors automatically!).
    const frontier = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
      biasTarget: goal,
      visitedBuckets,
      bucketSize: 10,
      closedDoors: readActiveUnits(driver.adapter).objects.filter((o) => o.isClosedDoor),
      preferLevelId: levelId,
    })
    const walkTarget = frontier ?? findWalkableTileInRoom(driver, levelId, targetRoom, goal) ?? goal
    driver.walkTo(walkTarget.x, walkTarget.y, {
      arrivalRadius: 4,
      maxFrames: 70,
      engageBlockingMonsters: false,
      stopWhen: () =>
        needsUrgentHeal(driver, 75) ||
        readActiveUnits(driver.adapter).warps.some(
          (w) => w.levelId === levelId && w.destLevelId === destLevelId,
        ),
    })
    const pAfterWalk = driver.observePlayer()
    visitedBuckets.add(`${String(Math.floor(pAfterWalk.x / 10))},${String(Math.floor(pAfterWalk.y / 10))}`)
    if (pAfterWalk.x === prevX && pAfterWalk.y === prevY) {
      stalls++
      if (stalls >= 4) {
        visitedBuckets.clear()
        stalls = 0
      }
    } else {
      stalls = 0
      prevX = pAfterWalk.x
      prevY = pAfterWalk.y
    }
    if (driver.frame === iterStart) {
      driver.stepFrames(4)
    }
  }

  const ok = driver.currentAreaId === destLevelId || driver.enterWarp({ destLevelId }, { maxFrames: 300 })
  if (!ok) {
    const pEnd = driver.observePlayer()
    console.log(
      `[nav-warp] L${String(levelId)}->L${String(destLevelId)} FAILED at F${String(driver.frame)} ` +
        `plr=(${String(pEnd.x)},${String(pEnd.y)}) warpGoal=(${String(warpGoal.x)},${String(warpGoal.y)}) ` +
        `hp=${String(pEnd.hp)}/${String(pEnd.maxHp)} roomPathLen=${String(roomPath.length)} cursor=${String(pathCursor)}`,
    )
  }
  return ok
}

function recordPlayers8MephistoBossDrop(
  spec: ScenarioSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): BuiltScenarioResult {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, spec.saveFile)))
  const maxFrames = spec.difficulty === 2 ? 14000 : 9000
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.mapSeed,
    difficulty: spec.difficulty,
    playersX: spec.playersX,
    resolveAreaBootstrap,
    maxFrames,
  })
  driver.stepFrames(3)

  // 1. Waypoint directly to L101 Durance of Hate L2.
  const atL101 = driver.useWaypoint(101, { maxFrames: 500 })
  if (!atL101 || driver.currentAreaId !== 101) {
    throw new Error(`${spec.name}: failed to WP to L101 (area=${String(driver.currentAreaId)})`)
  }
  castFrozenArmor(driver)

  // 2. Teleport through L101 Durance L2 directly to the L102 warp and descend.
  const enteredL102 = navigateToWarpViaTeleport(driver, 101, 102, 2400)
  const areaAfterWarp = driver.observePlayer().areaId
  if (!enteredL102 || areaAfterWarp !== 102) {
    throw new Error(`${spec.name}: failed to enter L102 Durance L3 (area=${String(areaAfterWarp)})`)
  }
  drinkPotionIfLow(driver, 45, 70)

  const findAliveMephisto = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 102 && m.classId === MEPHISTO_CLASS_ID && !m.isDead && m.hp > 0,
    )
  const findDeadMephisto = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 102 && m.classId === MEPHISTO_CLASS_ID && (m.isDead || m.hp <= 0),
    )

  // 3. Navigate along the north corridor via Teleport/walk into Mephisto's west sanctum
  //    (bypassing Bremm's central hall council).
  const approachWaypoints: readonly ObservedPoint[] = [
    { x: 17652, y: 8046 },
    { x: 17628, y: 8036 },
    { x: 17604, y: 8036 },
    { x: 17582, y: 8044 },
    { x: 17572, y: 8052 },
  ]
  for (const wp of approachWaypoints) {
    if (findAliveMephisto() !== undefined) {
      const pNow = driver.observePlayer()
      const mNow = findAliveMephisto()!
      if (Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) <= 26) break
    }
    if (isPlayerDead(driver)) {
      throw new Error(`${spec.name}: died approaching Mephisto at F${String(driver.frame)}`)
    }
    drinkPotionIfLow(driver, 45, 70)
    const hopped = castTeleportStepToward(driver, 102, wp, 22)
    if (!hopped) {
      driver.walkTo(wp.x, wp.y, {
        arrivalRadius: 5,
        maxFrames: 120,
        engageBlockingMonsters: false,
        stopWhen: () => {
          const m = findAliveMephisto()
          if (m === undefined) return false
          const p = driver.observePlayer()
          return Math.hypot(p.x - m.x, p.y - m.y) <= 26
        },
      })
    }
  }

  let meph = findAliveMephisto()
  if (meph === undefined) {
    driver.walkTo(17560, 8064, {
      arrivalRadius: 6,
      maxFrames: 200,
      engageBlockingMonsters: false,
      stopWhen: () => findAliveMephisto() !== undefined,
    })
    meph = findAliveMephisto()
  }
  if (meph === undefined) {
    throw new Error(`${spec.name}: Mephisto (242) not found in L102`)
  }

  const observedStat100 = new Set<number>()
  const mephStat100 = readMonsterStat(driver, meph.unitId, STAT_MONSTER_PLAYERCOUNT)
  if (mephStat100 > 0) observedStat100.add(mephStat100)
  if (mephStat100 !== spec.playersX) {
    throw new Error(
      `${spec.name}: expected Mephisto stat 100 === ${String(spec.playersX)}, got ${String(mephStat100)}`,
    )
  }

  const mephFireRes = readMonsterStat(driver, meph.unitId, STAT_FIRE_RESIST)
  const mephColdRes = readMonsterStat(driver, meph.unitId, STAT_COLD_RESIST)
  const mephLightRes = readMonsterStat(driver, meph.unitId, STAT_LIGHT_RESIST)
  console.log(
    `[${spec.name}] spotted Mephisto@F${String(driver.frame)} hp=${String(meph.hp)}/${String(meph.maxHp)} ` +
      `stat100=${String(mephStat100)} res(F/C/L)=${String(mephFireRes)}/${String(mephColdRes)}/${String(mephLightRes)}`,
  )

  const immuneUnitIds = new Set<number>()
  for (const m of listHostilesInArea(driver, 102)) {
    if (isMonsterImmune(driver, m.unitId)) immuneUnitIds.add(m.unitId)
  }

  const sanctumAnchors: readonly ObservedPoint[] = [
    { x: 17580, y: 8044 },
    { x: 17582, y: 8068 },
    { x: 17580, y: 8088 },
    { x: 17556, y: 8088 },
    { x: 17536, y: 8084 },
    { x: 17536, y: 8048 },
    { x: 17558, y: 8044 },
  ]

  // 4. Phase A: Static Field opener at close radius (`d <= 7`) down toward NM 33% / Hell 50% cap.
  const staticFloorPct = spec.difficulty === 1 ? 36 : 52
  let staticCasts = 0
  const maxStaticCasts = spec.difficulty === 1 ? 10 : 12
  let staticNoDmgStreak = 0
  while (staticCasts < maxStaticCasts && driver.frame < maxFrames - 500) {
    const iterStart = driver.frame
    if (isPlayerDead(driver)) {
      throw new Error(`${spec.name}: died during Static Field phase at F${String(driver.frame)}`)
    }
    drinkPotionIfLow(driver, 45, 75, 3)
    const curMeph = findAliveMephisto()
    if (curMeph === undefined) break
    if (curMeph.maxHp > 0 && curMeph.hp * 100 <= curMeph.maxHp * staticFloorPct) break

    const plr = driver.observePlayer()
    const dMeph = Math.hypot(plr.x - curMeph.x, plr.y - curMeph.y)
    if (dMeph > 6.5) {
      const dx = plr.x - curMeph.x
      const dy = plr.y - curMeph.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const desired: ObservedPoint = {
        x: Math.round(curMeph.x + (dx / len) * 5),
        y: Math.round(curMeph.y + (dy / len) * 5),
      }
      const hopped = castTeleportStepToward(driver, 102, desired, 20)
      if (!hopped) {
        driver.walkTo(desired.x, desired.y, {
          arrivalRadius: 3,
          maxFrames: 45,
          engageBlockingMonsters: false,
          stopWhen: () => {
            const mNow = findAliveMephisto()
            if (mNow === undefined) return true
            const pNow = driver.observePlayer()
            return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) <= 6.2 || needsUrgentHeal(driver, 70)
          },
        })
      }
    } else {
      if (plr.rightSkillId !== SKILL_STATIC_FIELD) {
        driver.selectSkill('right', SKILL_STATIC_FIELD)
      }
      const hpBefore = curMeph.hp
      driver.sendC2S(encodeRightSkillOnLocation(curMeph.x, curMeph.y))
      driver.stepFrames(10)
      staticCasts++
      const afterMeph = findAliveMephisto()
      if (afterMeph !== undefined && afterMeph.hp >= hpBefore) {
        staticNoDmgStreak++
        if (staticNoDmgStreak >= 2) break
      } else {
        staticNoDmgStreak = 0
      }
    }
    if (driver.frame === iterStart) {
      driver.stepFrames(4)
    }
  }
  {
    const mAfterStatic = findAliveMephisto()
    console.log(
      `[${spec.name}] post-Static@F${String(driver.frame)} casts=${String(staticCasts)} ` +
        `mephHp=${String(mAfterStatic?.hp ?? 0)}/${String(mAfterStatic?.maxHp ?? meph.maxHp)}`,
    )
  }

  // 5. Phase B: Sweet-spot Frozen Orb + Fire Ball weave perimeter kite (`21.2 <= d <= 24.5` keeps
  //    Mephisto outside his `nDist <= 20` spell-cast trigger in `AI_ThinkMephistoBoss` while
  //    maximizing Frozen Orb burst + Fire Ball DPS between orb cooldowns).
  const preDeathGroundItemIds = new Set<number>()
  let bossDeathFrame: number | null = null
  let lastMephPos: ObservedPoint = { x: meph.x, y: meph.y }
  const fightEndFrame = maxFrames - 450
  let lastOrbFrame = -100
  let orbCasts = 0
  let nextLogFrame = driver.frame + 1000

  while (driver.frame < fightEndFrame) {
    const iterStart = driver.frame
    if (isPlayerDead(driver)) {
      throw new Error(`${spec.name}: died fighting Mephisto at F${String(driver.frame)}`)
    }
    drinkPotionIfLow(driver, 38, 70, 1)

    const curMeph = findAliveMephisto()
    if (curMeph === undefined) {
      const deadMeph = findDeadMephisto()
      if (deadMeph !== undefined) {
        lastMephPos = { x: deadMeph.x, y: deadMeph.y }
      }
      bossDeathFrame = driver.frame
      break
    }

    // Track pre-death ground items while boss is still alive so boss drops are isolated cleanly.
    for (const gi of readActiveUnits(driver.adapter).groundItems) {
      if (gi.levelId === 102) preDeathGroundItemIds.add(gi.unitId)
    }
    lastMephPos = { x: curMeph.x, y: curMeph.y }

    const plr = driver.observePlayer()
    const dMeph = Math.hypot(plr.x - curMeph.x, plr.y - curMeph.y)
    const grid = readLoadedCollisionGrid(driver.adapter)
    const los = hasClearLine(grid, plr.x, plr.y, curMeph.x, curMeph.y, MISSILE_LOS_COLLIDE_MASK_113C)
    if (driver.frame >= nextLogFrame) {
      nextLogFrame = driver.frame + 1000
      console.log(
        `[${spec.name}] F${String(driver.frame)} plr=(${String(plr.x)},${String(plr.y)}) ` +
          `meph=(${String(curMeph.x)},${String(curMeph.y)}) d=${dMeph.toFixed(1)} los=${String(los)} ` +
          `hp=${String(plr.hp)}/${String(plr.maxHp)} mana=${String(plr.mana)}/${String(plr.maxMana)} ` +
          `mephHp=${String(curMeph.hp)}/${String(curMeph.maxHp)} orb=${String(orbCasts)}`,
      )
    }

    if (dMeph < 20.8 || !los) {
      let bestAnchor = sanctumAnchors[0]!
      let bestScore = -1e9
      for (const a of sanctumAnchors) {
        const dFromMeph = Math.hypot(a.x - curMeph.x, a.y - curMeph.y)
        const dFromPlr = Math.hypot(a.x - plr.x, a.y - plr.y)
        if (dFromPlr < 6) continue
        const segClear = pointToSegmentDist(curMeph.x, curMeph.y, plr.x, plr.y, a.x, a.y)
        const score = dFromMeph * 1.8 + segClear * 3.0 - dFromPlr * 0.35
        if (score > bestScore) {
          bestScore = score
          bestAnchor = a
        }
      }
      // Prefer walking to kite (0 mana cost!) unless Mephisto is dangerously close (`< 16`),
      // and fall back to Teleport if walking didn't make progress.
      let moved = dMeph < 16 ? castTeleportStepToward(driver, 102, bestAnchor, 22) : false
      if (!moved) {
        const wRes = driver.walkTo(bestAnchor.x, bestAnchor.y, {
          arrivalRadius: 3,
          maxFrames: 45,
          engageBlockingMonsters: false,
          stopWhen: () => {
            const mNow = findAliveMephisto()
            if (mNow === undefined) return true
            const pNow = driver.observePlayer()
            return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) >= 23.5
          },
        })
        moved = wRes.framesUsed > 0 && chebyshevDist(plr.x, plr.y, wRes.finalPos.x, wRes.finalPos.y) >= 2
      }
      if (!moved) {
        castTeleportStepToward(driver, 102, bestAnchor, 22)
      }
    } else if (dMeph > 23.8) {
      driver.walkTo(curMeph.x, curMeph.y, {
        arrivalRadius: 4,
        maxFrames: 36,
        engageBlockingMonsters: false,
        stopWhen: () => {
          const mNow = findAliveMephisto()
          if (mNow === undefined) return true
          const pNow = driver.observePlayer()
          return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) <= 22.5
        },
      })
    } else {
      // Sweet spot (`20.8 <= dMeph <= 23.8`): exclusively cast Frozen Orb (`64`) for maximum
      // damage-per-mana (never starve Orb cooldown with lower-efficiency Fire Ball).
      const orbCooldownRem = 27 - (driver.frame - lastOrbFrame)
      if (orbCooldownRem > 0) {
        driver.stepFrames(orbCooldownRem, () => {
          const mNow = findAliveMephisto()
          if (mNow === undefined) return true
          const pNow = driver.observePlayer()
          return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 20.6 || needsUrgentHeal(driver, 70)
        })
      } else if (plr.mana < 38) {
        driver.stepFrames(24, () => {
          const mNow = findAliveMephisto()
          if (mNow === undefined) return true
          const pNow = driver.observePlayer()
          return pNow.mana >= 38 || Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 20.8
        })
      } else {
        if (plr.rightSkillId !== SKILL_FROZEN_ORB) {
          driver.selectSkill('right', SKILL_FROZEN_ORB)
        }
        driver.sendC2S(encodeRightSkillOnLocation(curMeph.x, curMeph.y))
        lastOrbFrame = driver.frame
        orbCasts++
        driver.stepFrames(25, () => {
          const mNow = findAliveMephisto()
          if (mNow === undefined) return true
          const pNow = driver.observePlayer()
          return Math.hypot(pNow.x - mNow.x, pNow.y - mNow.y) < 20.6 || needsUrgentHeal(driver, 70)
        })
      }
    }

    // Unconditional anti-stall guard: guarantee >= 1 frame progress every iteration!
    if (driver.frame === iterStart) {
      driver.stepFrames(4)
    }
  }

  if (bossDeathFrame === null) {
    const remaining = findAliveMephisto()
    throw new Error(
      `${spec.name}: failed to kill Mephisto within frame budget (F${String(driver.frame)}, mephHp=${String(remaining?.hp ?? -1)}/${String(remaining?.maxHp ?? -1)})`,
    )
  }

  // 6. Wait for Mephisto's death drops to settle, count them, and loot >= 1 boss drop.
  driver.stepFrames(15)
  const postDeathItems = readActiveUnits(driver.adapter).groundItems.filter(
    (gi) => gi.levelId === 102 && !preDeathGroundItemIds.has(gi.unitId),
  )
  if (postDeathItems.length < 1) {
    throw new Error(`${spec.name}: expected >= 1 Mephisto boss drop on ground, got 0`)
  }

  // Move closer to boss death site if needed, then loot >= 1 boss drop.
  const pPostDeath = driver.observePlayer()
  if (Math.hypot(pPostDeath.x - lastMephPos.x, pPostDeath.y - lastMephPos.y) > 12) {
    castTeleportStepToward(driver, 102, lastMephPos, 20)
  }
  drinkPotionIfLow(driver, 30, 65)

  const bossDropIds = new Set(postDeathItems.map((it) => it.unitId))
  const lootedCodes: string[] = []
  const picked = tryLootGroundDrop(driver, 102, {
    allowedUnitIds: bossDropIds,
    preferNonGold: true,
    maxDist: 35,
  })
  if (picked !== null) {
    lootedCodes.push(picked.code.trim())
  }
  if (lootedCodes.length < 1) {
    throw new Error(
      `${spec.name}: failed to loot any of ${String(postDeathItems.length)} Mephisto boss drops (${postDeathItems.map((i) => i.code.trim()).join(',')})`,
    )
  }

  driver.stepFrames(20)
  if (isPlayerDead(driver)) {
    throw new Error(`${spec.name}: player died after boss kill at F${String(driver.frame)}`)
  }

  const diffLabel = spec.difficulty === 1 ? 'Nightmare' : 'Hell'
  const exported = driver.finishAndExport(spec.name, {
    description: `P1 ${diffLabel} /players 8 Mephisto (242) kill + S2C 0x9C boss drop parity (drops=${String(postDeathItems.length)}, loot=${lootedCodes.join(',')}, #2218)`,
  })
  if (exported.bundle.scenario.inputs.length > MAX_SAFE_INPUTS) {
    throw new Error(
      `${spec.name}: input count ${String(exported.bundle.scenario.inputs.length)} exceeds safe ceiling ${String(MAX_SAFE_INPUTS)}`,
    )
  }

  const pktCounts = countBossDrop0x9cPackets(
    exported.bundle.d2cap,
    bossDeathFrame,
    exported.bundle.scenario.frames,
  )
  console.log(
    `[${spec.name}] post-boss 0x9C packets (F${String(bossDeathFrame - 30)}..F${String(exported.bundle.scenario.frames)}): ` +
      `total=${String(pktCounts.total0x9c)} ground=${String(pktCounts.dropToGround0x9c)} ` +
      `actions=[${pktCounts.actions.join(',')}] frames=[${pktCounts.frames.join(',')}] ` +
      `groundDropCodes=[${postDeathItems.map((i) => i.code.trim()).join(',')}]`,
  )
  if (pktCounts.total0x9c < 1) {
    throw new Error(
      `${spec.name}: expected >= 1 S2C 0x9C boss drop packet after F${String(bossDeathFrame - 30)}, got 0`,
    )
  }

  return {
    bundle: exported.bundle,
    metrics: {
      key: spec.key,
      name: spec.name,
      difficulty: spec.difficulty,
      playersX: spec.playersX,
      saveFile: spec.saveFile,
      mapSeed: spec.mapSeed,
      frames: exported.bundle.scenario.frames,
      inputs: exported.bundle.scenario.inputs.length,
      kills: 1,
      lootedCodes,
      observedStat100Values: [...observedStat100],
      immuneEncounterCount: immuneUnitIds.size,
      bossClassId: MEPHISTO_CLASS_ID,
      bossKilled: true,
      bossDeathFrame,
      bossDropGroundCount: postDeathItems.length,
      bossDrop0x9cCount: pktCounts.total0x9c,
      bossDrop0x9cDropToGroundCount: pktCounts.dropToGround0x9c,
    },
  }
}

function runHeadlessOracleAsync(
  scenarioPath: string,
  rawTracePath: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const errChunks: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => {
      errChunks.push(chunk)
    })
    child.on('error', (err) => {
      rejectPromise(err)
    })
    child.on('close', (code) => {
      if (code === 0 && existsSync(rawTracePath)) {
        resolvePromise()
        return
      }
      const stderrTail = Buffer.concat(errChunks).toString('utf8').slice(-4000)
      rejectPromise(new Error(`Real 1.13c DLL run failed (rc=${String(code)}):\n${stderrTail}`))
    })
  })
}

function resolveDefaultOracleBuildDir(): string {
  const envBuild = process.env.ORACLE_BUILD
  if (envBuild !== undefined && envBuild.length > 0) return resolve(envBuild)
  const prebuilt = join(resolveOracleRoot(), 'build')
  if (existsSync(join(prebuilt, 'd2host-113c-oof.exe')) && existsSync(join(prebuilt, 'd2oracle-oof.dll'))) {
    return prebuilt
  }
  return prebuilt
}

function repoRelativePath(absPath: string): string {
  const rel = relative(REPO_ROOT, absPath)
  return rel.startsWith('..') ? absPath : rel
}

async function verifyAndPromoteRecording(
  built: BuiltScenarioResult,
  options: {
    readonly resolveAreaBootstrap: LocalAreaBootstrapResolver
    readonly runOracle: boolean
    readonly writeManifest: boolean
    readonly allowDiverged: boolean
    readonly oracleBuildDir: string
    readonly scratchDir: string
    readonly winePrefix: string
  },
): Promise<OracleVerificationSummary> {
  const { bundle, metrics } = built
  const reproCommand = `npx tsx tools/oracle/record-k9-diff-players.ts --only ${metrics.key} --allow-diverged`

  if (!options.runOracle) {
    return {
      metrics,
      status: 'dry-run-ts',
      s2cOutOfFrame: null,
      dllFramesCompared: null,
      dllMatchingFrames: null,
      strictViolations: [],
      firstS2cDivergence: null,
      firstStateDivergence: null,
      manifestEntry: null,
      reproCommand,
    }
  }

  const runDir = join(options.scratchDir, `run-${metrics.name}`)
  mkdirSync(runDir, { recursive: true })
  const d2sPath = join(runDir, `${metrics.name}.d2s`)
  const scenarioPath = join(runDir, `${metrics.name}.json`)
  const rawTracePath = join(runDir, `${metrics.name}.dll-trace.ndjson`)
  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  writeFileSync(
    scenarioPath,
    JSON.stringify(buildOracleScenarioJson(bundle, metrics.name, repoRelativePath(d2sPath)), null, 2) + '\n',
    'utf8',
  )

  const oracleTmp = join(runDir, 'tmp')
  mkdirSync(oracleTmp, { recursive: true })
  const env = buildHeadlessOracleEnv(
    {
      ...process.env,
      ORACLE_BUILD: options.oracleBuildDir,
    },
    {
      oraclePrefix: options.winePrefix,
      tmpDir: oracleTmp,
    },
  )

  if (bundle.scenario.inputs.length > 7_500) {
    throw new Error(
      `${metrics.name}: inputs.length=${String(bundle.scenario.inputs.length)} exceeds safe pre-Wine limit 7500 (d2oracle.c hard cap 8192)`,
    )
  }
  const expectedQueue0 = oracleQueue0InputsFromScenario(bundle.scenario)
  if (expectedQueue0.length > 400) {
    throw new Error(
      `${metrics.name}: oracleQueue0.length=${String(expectedQueue0.length)} exceeds safe pre-Wine limit 400 (d2host hard cap 512)`,
    )
  }

  await runHeadlessOracleAsync(scenarioPath, rawTracePath, env)
  const rawTraceBytes = readFileSync(rawTracePath)
  const gzTraceBytes = deterministicGzipSync(rawTraceBytes)
  rmSync(rawTracePath, { force: true })
  rmSync(`${rawTracePath}.d`, { recursive: true, force: true })

  // Replay on fresh TS kernel with unit-state probe (streaming directly from Buffer, avoiding 512 MiB string ceiling).
  const probe = createUnitStateProbe(rawTraceBytes)
  const tsRes = replayPlayRecording113c(bundle, {
    resolveAreaBootstrap: options.resolveAreaBootstrap,
    onBeforeReplay: probe.onBeforeReplay,
    onFrame: probe.onFrame,
    onAfterReplay: probe.onAfterReplay,
  })
  if (tsRes.firstMismatch !== null) {
    throw new Error(`${metrics.name}: TS replay mismatch: ${JSON.stringify(tsRes.firstMismatch)}`)
  }
  const stateDiv = probe.finish()

  const joinFrame = bundle.scenario.handshakeInputs[0]?.frame
  if (joinFrame !== PLAY_RECORDING_JOIN_KERNEL_FRAME) {
    throw new Error(
      `${metrics.name}: joined at kernel frame ${String(joinFrame)} (expected ${String(PLAY_RECORDING_JOIN_KERNEL_FRAME)})`,
    )
  }

  const cmp = compareOracleWithRecording(rawTraceBytes, bundle.d2cap, bundle.scenario.frames, {
    expectedQueue0,
  })
  const s2cOutOfFrame = cmp.s2cOutOfFrame === true
  const violations = strictLockstepViolations(cmp)
  if (!s2cOutOfFrame) {
    violations.push('trace header missing "s2cOutOfFrame":true')
  }

  const dllFirstDivergence = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
  const dllFirstStateDivergence = stateDiv === null ? null : stateDiv.frame
  const outcome = computePlayRecordingOutcome(dllFirstDivergence, dllFirstStateDivergence)
  const isStrictZeroDiv =
    outcome === 'zero-divergence' &&
    violations.length === 0 &&
    dllFirstDivergence === null &&
    dllFirstStateDivergence === null &&
    s2cOutOfFrame

  console.log(
    `[record-k9-diff-players] ${metrics.name}: F${String(cmp.firstFrame)}..F${String(cmp.lastFrame)} ` +
      `lockstep=${String(cmp.matchingFrames)}/${String(cmp.framesCompared)} ` +
      `s2cDiv=${String(dllFirstDivergence)} stateDiv=${String(dllFirstStateDivergence)} ` +
      `oof=${String(s2cOutOfFrame)} violations=${String(violations.length)}`,
  )

  if (!isStrictZeroDiv) {
    if (violations.length > 0) {
      console.error(`  strictLockstepViolations:\n    ${violations.join('\n    ')}`)
    }
    if (cmp.firstDivergence !== null) {
      const d = cmp.firstDivergence
      console.error(
        `  first S2C divergence at F${String(d.frame)}:\n` +
          `    DLL:       ${d.oracle.join(' | ') || '<none>'}\n` +
          `    recording: ${d.recording.join(' | ') || '<none>'}`,
      )
    }
    if (stateDiv !== null) {
      const onlyOracle = stateDiv.oracle.filter((v) => !stateDiv.kernel.includes(v)).slice(0, 5)
      const onlyKernel = stateDiv.kernel.filter((v) => !stateDiv.oracle.includes(v)).slice(0, 5)
      console.error(
        `  first unit-state divergence at F${String(stateDiv.frame)} (${stateDiv.kind}${stateDiv.field !== undefined ? `:${stateDiv.field}` : ''}${stateDiv.unitId !== undefined ? ` id=${String(stateDiv.unitId)}` : ''}):\n` +
          `    DLL:    ${onlyOracle.join(' | ') || '<none>'}\n` +
          `    kernel: ${onlyKernel.join(' | ') || '<none>'}`,
      )
    }
    if (!options.allowDiverged) {
      throw new Error(`${metrics.name}: diverged from real 1.13c DLL (not promoted to bot-recordings)`)
    }
    return {
      metrics,
      status: 'diverged',
      s2cOutOfFrame,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      strictViolations: violations,
      firstS2cDivergence: cmp.firstDivergence,
      firstStateDivergence: stateDiv,
      manifestEntry: null,
      reproCommand,
    }
  }

  const validatedEntry = validatePlayRecordingManifestEntry(
    {
      name: metrics.name,
      issue: ISSUE_NUMBER,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: 'zero-divergence',
      cellId: metrics.name,
      group: GROUP_NAME,
      frozenAt: FROZEN_AT,
    },
    `${metrics.name} manifest entry`,
  )

  writeFileAtomic(join(BOT_PLAY_RECORDINGS_DIR, `${metrics.name}.d2play.json`), JSON.stringify(bundle))
  writeFileAtomic(join(BOT_PLAY_RECORDINGS_DIR, `${metrics.name}.dll-trace.ndjson.gz`), gzTraceBytes)
  if (options.writeManifest) {
    upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, validatedEntry)
  }

  return {
    metrics,
    status: 'zero-divergence',
    s2cOutOfFrame,
    dllFramesCompared: cmp.framesCompared,
    dllMatchingFrames: cmp.matchingFrames,
    strictViolations: [],
    firstS2cDivergence: null,
    firstStateDivergence: null,
    manifestEntry: validatedEntry,
    reproCommand,
  }
}

interface CliOptions {
  readonly onlyKeys: ReadonlySet<ScenarioKey> | null
  readonly runOracle: boolean
  readonly writeManifest: boolean
  readonly allowDiverged: boolean
  readonly concurrency: number
  readonly oracleBuildDir: string
  readonly reportJsonPath: string | null
}

function parseCli(argv: readonly string[]): CliOptions {
  let onlyKeys: Set<ScenarioKey> | null = null
  let runOracle = true
  let writeManifest = true
  let allowDiverged = false
  let concurrency = 1
  let oracleBuildDir = resolveDefaultOracleBuildDir()
  let reportJsonPath: string | null = null

  const byKeyOrName = new Map<string, ScenarioKey>()
  for (const spec of SCENARIO_SPECS) {
    byKeyOrName.set(spec.key, spec.key)
    byKeyOrName.set(spec.name, spec.key)
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (flag: string): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${flag} requires a value`)
      return v
    }
    if (arg === '--only') {
      const raw = nextVal(arg)
      const tokens = raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      if (tokens.length === 0) {
        throw new Error('--only requires at least one non-empty scenario key or name')
      }
      onlyKeys = onlyKeys ?? new Set<ScenarioKey>()
      for (const token of tokens) {
        const mapped = byKeyOrName.get(token)
        if (mapped === undefined) {
          throw new Error(
            `Invalid --only value "${token}" (expected one of: ${SCENARIO_SPECS.map((s) => s.key).join(', ')})`,
          )
        }
        onlyKeys.add(mapped)
      }
    } else if (arg === '--dry-run-ts' || arg === '--no-oracle') {
      runOracle = false
    } else if (arg === '--no-manifest') {
      writeManifest = false
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--concurrency') {
      const raw = nextVal(arg)
      const n = Number.parseInt(raw, 10)
      if (!Number.isInteger(n) || n < 1 || n > 2) {
        throw new Error(`--concurrency must be 1 or 2 (got ${JSON.stringify(raw)})`)
      }
      concurrency = n
    } else if (arg === '--oracle-build') {
      oracleBuildDir = resolve(nextVal(arg))
    } else if (arg === '--report-json') {
      reportJsonPath = resolve(nextVal(arg))
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  return {
    onlyKeys,
    runOracle,
    writeManifest,
    allowDiverged,
    concurrency,
    oracleBuildDir,
    reportJsonPath,
  }
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2))
  const selected =
    cli.onlyKeys !== null
      ? SCENARIO_SPECS.filter((s) => cli.onlyKeys!.has(s.key))
      : SCENARIO_SPECS

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  // Phase 1: deterministically build and TS-verify all selected scenarios first.
  const builtList: BuiltScenarioResult[] = []
  for (const spec of selected) {
    console.log(`\n=== Building TS recording ${spec.name} (d=${String(spec.difficulty)}, p=${String(spec.playersX)}) ===`)
    const built =
      spec.kind === 'combat'
        ? recordBloodMoorCombat(spec, resolveAreaBootstrap)
        : recordPlayers8MephistoBossDrop(spec, resolveAreaBootstrap)
    const m = built.metrics
    console.log(
      `[${m.name}] TS OK: frames=${String(m.frames)} inputs=${String(m.inputs)} ` +
        `kills=${String(m.kills)} stat100=[${m.observedStat100Values.join(',')}] ` +
        `immunes=${String(m.immuneEncounterCount)} loot=[${m.lootedCodes.join(',')}]` +
        (m.bossKilled
          ? ` boss=${String(m.bossClassId)}@F${String(m.bossDeathFrame)} groundDrops=${String(m.bossDropGroundCount)} 0x9c=${String(m.bossDrop0x9cCount)}(drop=${String(m.bossDrop0x9cDropToGroundCount)})`
          : ''),
    )
    builtList.push(built)
  }

  // Phase 2: optionally verify against real 1.13c DLL under Wine (concurrency <= 2).
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-diff-players-'))
  let pool: WinePrefixPool | null = null
  const results: OracleVerificationSummary[] = []
  try {
    if (cli.runOracle && cli.concurrency > 1 && builtList.length > 1) {
      pool = await createWinePrefixPool({
        size: Math.min(cli.concurrency, builtList.length),
        parentDir: scratchDir,
      })
    }

    if (pool !== null) {
      let nextIdx = 0
      const outSlots: (OracleVerificationSummary | undefined)[] = new Array(builtList.length)
      const activePool = pool
      const runWorker = async (workerIdx: number): Promise<void> => {
        while (true) {
          const idx = nextIdx++
          if (idx >= builtList.length) return
          const item = builtList[idx]!
          const summary = await activePool.withWorkerPrefix(workerIdx, (pfx) =>
            verifyAndPromoteRecording(item, {
              resolveAreaBootstrap,
              runOracle: cli.runOracle,
              writeManifest: cli.writeManifest,
              allowDiverged: cli.allowDiverged,
              oracleBuildDir: cli.oracleBuildDir,
              scratchDir,
              winePrefix: pfx,
            }),
          )
          outSlots[idx] = summary
        }
      }
      const workers: Promise<void>[] = []
      for (let w = 0; w < activePool.size; w++) {
        workers.push(runWorker(w))
      }
      const settled = await Promise.allSettled(workers)
      const firstRejected = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected')
      if (firstRejected !== undefined) {
        throw firstRejected.reason
      }
      for (const r of outSlots) {
        if (r !== undefined) results.push(r)
      }
    } else {
      for (const item of builtList) {
        const summary = await verifyAndPromoteRecording(item, {
          resolveAreaBootstrap,
          runOracle: cli.runOracle,
          writeManifest: cli.writeManifest,
          allowDiverged: cli.allowDiverged,
          oracleBuildDir: cli.oracleBuildDir,
          scratchDir,
          winePrefix: '',
        })
        results.push(summary)
      }
    }

    if (cli.reportJsonPath !== null) {
      mkdirSync(dirname(cli.reportJsonPath), { recursive: true })
      writeFileSync(cli.reportJsonPath, JSON.stringify({ results }, null, 2) + '\n', 'utf8')
    }
  } finally {
    try {
      if (pool !== null) pool.dispose()
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  }

  console.log('\n=== Summary ===')
  for (const r of results) {
    console.log(
      `  ${r.metrics.name}: ${r.status} frames=${String(r.metrics.frames)} inputs=${String(r.metrics.inputs)}`,
    )
  }
}

main().catch((err: unknown) => {
  console.error('[record-k9-diff-players] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
