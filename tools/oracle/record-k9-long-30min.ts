#!/usr/bin/env npx tsx
/**
 * `#2218` (P3) — Deterministic Bot Recording Harness for 30-Minute Long Runs (`group: 'K9-LONG'`):
 *
 * 1. `k9-long-normal-30min` (`k9-core-merc-a1-a3.d2s`, `difficulty=0`, `playersX=1`, `charClass=1`):
 *    Normal 30-minute run (`>= 45,050` frames, F3+ `dllFramesCompared >= 45,000`).
 * 2. `k9-long-nm-30min` (`k9-nm-sorc-a1-a5.d2s`, `difficulty=1`, `playersX=1`, `charClass=1`):
 *    Nightmare 30-minute run (`>= 45,050` frames, F3+ `dllFramesCompared >= 45,000`).
 * 3. `k9-long-hell-30min` (`k9-hell-sorc-a1-a5.d2s`, `difficulty=2`, `playersX=1`, `charClass=1`):
 *    Hell 30-minute run (`>= 45,050` frames, F3+ `dllFramesCompared >= 45,000`, dual-element combat
 *    handling Hell immunities).
 *
 * Lean 2-Act / 1-Vendor Trace-Size Architecture (`d2oracle.c` serializes every loaded Act's
 * `pUnitLists` and opened vendor shop items on every frame):
 * - Phase 1 (`F3..~F1,800`): Act 1 `L1 -> L2` Blood Moor combat & loot (`>= 1` pack killed +
 *   non-gold item looted into inventory; Hell verifies `>= 1` immune monster encountered) ->
 *   Town Portal (`tbk`/`tsc` -> `Obj 59` -> `C2S 0x13`) return to `L1` -> Stash (`Obj 267`,
 *   `C2S 0x19` -> `C2S 0x18` page `4` item deposit + `C2S 0x4F 0x14` gold deposit -> `0x12` close).
 * - Phase 2 (`~F1,800..F39,500`): Lean Act 1 progression crossing 4 native 8,192-frame periodic
 *   save ticks (`F8192, F16384, F24576, F32768`) with paced `L1` town patrol, mid-run Stash
 *   withdrawal (`F20,000`), and post-save `C2S 0x40` quest-log checkpoints while zero vendors and
 *   only Act 1 are loaded.
 * - Phase 3 (`F39,500..F45,060`): Single vendor Akara (`148`) trade (`0x13 -> 0x2F -> 0x38(1) ->
 *   0x32` buy scroll/potion + `0x33` sell looted item -> `0x30` cancel) -> cross-Act Waypoint jump
 *   (`C2S 0x49`, `S2C 0x03` LoadAct) to Act 2 `L40 -> L41` Rocky Waste combat & loot -> return to
 *   `L40` -> cross 5th periodic save tick `F40960` -> cross-Act Waypoint jump back to `L1` ->
 *   settle cleanly at `F45,060`.
 *
 * Hard bounds enforced prior to & after real-DLL capture:
 * - `frames >= 45,050`, `dllFramesCompared >= 45,000`
 * - `scenario.inputs.length <= 7,500` (`< 8,192` `d2oracle.c` input cap)
 * - `oracleQueue0.length <= 400` (`< 512` `d2host-113c.c` Queue-0 cap)
 * - Uncompressed `trace.ndjson` size `< 350 MiB` (checked before UTF-8 decode!)
 *
 * Usage:
 *   npx tsx tools/oracle/record-k9-long-30min.ts \
 *     [--only normal|nm|hell] [--no-oracle] [--no-manifest] [--no-write] \
 *     [--allow-diverged] [--report-json <path>]
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  parseD2CapJsonl,
  type ItemData,
  type LocalAreaBootstrapResolver,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_STASH,
  C2S_NPC_MENU_TRADE,
  C2S_TRADE_BUTTON_CLOSE_STASH,
  C2S_TRADE_BUTTON_DEPOSIT_GOLD,
  C2S_TRADE_BUTTON_WITHDRAW_GOLD,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeInteractWithEntity,
  encodeNpcBuyItem,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcSellItem,
  encodePickupInventoryToCursor,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseInventoryItem,
  hasClearLine,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readUnitStat,
  type ObservedGroundItem,
  type ObservedInventoryItem,
  type ObservedMonster,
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
import { buildHeadlessOracleEnv } from './wine-prefix-pool.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

const DEFAULT_SEED = 12345
const TARGET_END_FRAME = 45_060
const MIN_REQUIRED_FRAMES = 45_050
const MIN_REQUIRED_DLL_FRAMES_COMPARED = 45_000
const MAX_ALLOWED_INPUTS = 7_500
const MAX_ALLOWED_QUEUE0_INPUTS = 400
const MAX_RAW_TRACE_BYTES = 350 * 1024 * 1024

const PERIODIC_SAVE_TICKS = [8192, 16384, 24576, 32768, 40960] as const
const LATE_VENDOR_FRAME = 39_500
const MID_STASH_FRAME = 20_000
const POST_FIFTH_SAVE_FRAME = 40_966

const NPC_AKARA = 148
const OBJ_STASH = 267
const OBJ_TOWN_PORTAL = 59

const STAT_STASH_GOLD = 15
const IMMUNITY_RESIST_STAT_IDS = [36, 37, 39, 41, 43, 45] as const // phys, magic, fire, light, cold, poison

export type Long30MinKey = 'normal' | 'nm' | 'hell'

export interface Long30MinSpec {
  readonly key: Long30MinKey
  readonly name: string
  readonly difficulty: 0 | 1 | 2
  readonly playersX: 1
  readonly saveRelPath: string
  readonly primarySkillId: number
  readonly secondarySkillId: number
  readonly staticFieldSkillId?: number | undefined
  readonly requireImmuneEncounter: boolean
  readonly seed: number
  readonly description: string
}

export const LONG_30MIN_RECORDING_SPECS: readonly Long30MinSpec[] = [
  {
    key: 'normal',
    name: 'k9-long-normal-30min',
    difficulty: 0,
    playersX: 1,
    saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-core-merc-a1-a3.d2s',
    primarySkillId: 47, // Fire Ball
    secondarySkillId: 64, // Frozen Orb
    requireImmuneEncounter: false,
    seed: DEFAULT_SEED,
    description:
      'P3 30-min Normal long run (>=45,050f, 5x 8192f periodic saves, L2 combat/loot, TP return, Stash item+gold, late Akara buy+sell, late Act 2 L40/L41 WP change & return, #2218)',
  },
  {
    key: 'nm',
    name: 'k9-long-nm-30min',
    difficulty: 1,
    playersX: 1,
    saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-nm-sorc-a1-a5.d2s',
    primarySkillId: 64, // Frozen Orb
    secondarySkillId: 47, // Fire Ball
    staticFieldSkillId: 42, // Static Field
    requireImmuneEncounter: false,
    seed: DEFAULT_SEED,
    description:
      'P3 30-min Nightmare long run (>=45,050f, 5x 8192f periodic saves, L2 combat/loot, TP return, Stash item+gold, late Akara buy+sell, late Act 2 L40/L41 WP change & return, #2218)',
  },
  {
    key: 'hell',
    name: 'k9-long-hell-30min',
    difficulty: 2,
    playersX: 1,
    saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-hell-sorc-a1-a5.d2s',
    primarySkillId: 64, // Frozen Orb (kills Hell Fire-immune Fallen)
    secondarySkillId: 47, // Fire Ball (kills Hell Cold-immune Zombies)
    staticFieldSkillId: 42, // Static Field
    requireImmuneEncounter: true,
    seed: DEFAULT_SEED,
    description:
      'P3 30-min Hell long run (>=45,050f, 5x 8192f periodic saves, L2 dual-element combat w/ immunes & loot, TP return, Stash item+gold, late Akara buy+sell, late Act 2 L40/L41 WP change & return, #2218)',
  },
] as const

export interface Long30MinMilestones {
  readonly l2Kills: number
  readonly l2LootedInvCodes: readonly string[]
  readonly l2LootedTotal: number
  readonly hellImmunesEncountered: number
  readonly tpReturnFrame: number
  readonly stashItemCode: string
  readonly stashItemFrame: number
  readonly stashGoldDeposited: number
  readonly midStashGoldWithdrawn: number
  readonly vendorOpenFrame: number
  readonly vendorBoughtCode: string
  readonly vendorSoldCode: string
  readonly act2JumpFrame: number
  readonly l41Kills: number
  readonly l41LootedTotal: number
  readonly act1ReturnFrame: number
  readonly s2cLoadActPostF3Count: number
  readonly periodicSaveTicksCrossed: readonly number[]
  readonly phase1EndUnits: { readonly t1: number; readonly t4: number }
  readonly preVendorUnits: { readonly t1: number; readonly t4: number }
  readonly endUnits: { readonly t1: number; readonly t4: number }
}

export interface Long30MinRunReport {
  readonly name: string
  readonly key: Long30MinKey
  readonly difficulty: 0 | 1 | 2
  readonly playersX: 1
  readonly charClass: number
  readonly seed: number
  readonly save: string
  readonly frames: number
  readonly inputs: number
  readonly queue0Inputs: number
  readonly milestones: Long30MinMilestones
  readonly oracleExecuted: boolean
  readonly rawTraceBytes?: number | undefined
  readonly gzTraceBytes?: number | undefined
  readonly dllFramesCompared?: number | undefined
  readonly dllMatchingFrames?: number | undefined
  readonly dllFirstDivergence?: OracleLockstepDivergence | null | undefined
  readonly dllFirstStateDivergence?: OracleUnitStateDivergence | null | undefined
  readonly strictLockstepViolations?: readonly string[] | undefined
  readonly zeroDivergence?: boolean | undefined
  readonly manifestEntry?: PlayRecordingManifestEntry | null | undefined
  readonly error?: string | undefined
}

// ---------------------------------------------------------------------------
// Read-Only Kernel Unit Inspection Helpers (Zero Kernel Writes / Zero VA Hits)
// ---------------------------------------------------------------------------

function findMonsterUnitPtr(driver: BotDriver, unitId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pU = m.u32((pGame + 0x1320 + (unitId & 0x7f) * 4) >>> 0) >>> 0
  let guard = 0
  while (pU !== 0 && guard++ < 4096) {
    if (m.u32((pU + 0x0c) >>> 0) === (unitId >>> 0)) {
      return pU
    }
    pU = m.u32((pU + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function isMonsterImmune(driver: BotDriver, unitId: number): boolean {
  const pU = findMonsterUnitPtr(driver, unitId)
  if (pU === 0) return false
  const m = driver.adapter.bridge.m
  for (let i = 0; i < IMMUNITY_RESIST_STAT_IDS.length; i++) {
    const val = readUnitStat(m, pU, IMMUNITY_RESIST_STAT_IDS[i]!)
    if (val >= 100) return true
  }
  return false
}

function readStashGold(driver: BotDriver): number {
  const p = driver.observePlayer()
  return readUnitStat(driver.adapter.bridge.m, p.pUnit, STAT_STASH_GOLD)
}

function countLiveUnitTables(driver: BotDriver): { readonly t1: number; readonly t4: number } {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let t1 = 0
  let t4 = 0
  for (let list = 0; list < 5; list++) {
    const base = (pGame + 0x1120 + list * 0x200) >>> 0
    for (let b = 0; b < 128; b++) {
      let pU = m.u32((base + b * 4) >>> 0) >>> 0
      let guard = 0
      while (pU !== 0 && guard++ < 4096) {
        const ut = m.u32(pU)
        if (ut === 1) t1++
        else if (ut === 4) t4++
        pU = m.u32((pU + 0xe4) >>> 0) >>> 0
      }
    }
  }
  return { t1, t4 }
}

function readTotalTomeCharges(driver: BotDriver): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  const tomeIds = new Set(
    readPlayerInventoryItems(driver.adapter)
      .filter((i) => i.isInventory && (i.code.trim() === 'tbk' || i.code.trim() === 'ibk'))
      .map((i) => i.unitId),
  )
  if (tomeIds.size === 0) return 0
  let total = 0
  for (let list = 0; list < 5; list++) {
    const base = (pGame + 0x1120 + list * 0x200) >>> 0
    for (let b = 0; b < 128; b++) {
      let pU = m.u32((base + b * 4) >>> 0) >>> 0
      let guard = 0
      while (pU !== 0 && guard++ < 4096) {
        if (m.u32(pU) === 4 && tomeIds.has(m.u32((pU + 0x0c) >>> 0))) {
          total += readUnitStat(m, pU, 70) // STAT_QUANTITY
        }
        pU = m.u32((pU + 0xe4) >>> 0) >>> 0
      }
    }
  }
  return total
}

// ---------------------------------------------------------------------------
// Wire Store Tracker (for Akara Buy/Sell)
// ---------------------------------------------------------------------------

interface StoreTracker {
  readonly storeItems: Map<number, ItemData>
  reset(): void
}

function attachStoreTracker(driver: BotDriver): StoreTracker {
  const storeItems = new Map<number, ItemData>()
  driver.adapter.onEvent((ev: ServerEvent) => {
    if (ev.type === 'ItemEvent' && ev.action === 0x0b) {
      storeItems.set(ev.itemId, ev.item)
    }
  })
  return {
    storeItems,
    reset() {
      storeItems.clear()
    },
  }
}

// ---------------------------------------------------------------------------
// Potion, Combat, Loot, Town Portal, Stash, and Vendor Helpers
// ---------------------------------------------------------------------------

function drinkPotionIfLow(driver: BotDriver, minMana: number, minHpPct = 60): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0) return
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return

  const items = readPlayerInventoryItems(driver.adapter)
  const rejuv = items.find((it) => it.isInventory && (it.code === 'rvl' || it.code === 'rvs'))
  if (rejuv !== undefined) {
    driver.sendC2S(encodeUseInventoryItem(rejuv.unitId, plr.x, plr.y))
    driver.stepFrames(2)
    return
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 55 })
}

function listHostilesInArea(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
}

function findOrWalkToHostile(
  driver: BotDriver,
  areaId: number,
  maxDist: number,
  visitedRooms: Set<number>,
  maxEndFrame: number,
): ObservedMonster | null {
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

  for (let attempt = 0; attempt < 24 && driver.frame < maxEndFrame; attempt++) {
    const ready = pickReady()
    if (ready !== null) return ready

    const hostiles = listHostilesInArea(driver, areaId)
    if (hostiles.length > 0) {
      const target = hostiles[0]!
      driver.walkTo(target.x, target.y, {
        arrivalRadius: Math.max(3, Math.min(maxDist - 2, 8)),
        maxFrames: Math.min(110, Math.max(1, maxEndFrame - driver.frame)),
        engageBlockingMonsters: false,
        stopWhen: () => pickReady() !== null,
      })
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
      maxFrames: Math.min(150, Math.max(1, maxEndFrame - driver.frame)),
      engageBlockingMonsters: false,
      stopWhen: () => pickReady() !== null || listHostilesInArea(driver, areaId).length > 0,
    })
  }
  return listHostilesInArea(driver, areaId)[0] ?? null
}

const POTION_CODES: ReadonlySet<string> = new Set([
  'hp1',
  'hp2',
  'hp3',
  'hp4',
  'hp5',
  'mp1',
  'mp2',
  'mp3',
  'mp4',
  'mp5',
  'rvs',
  'rvl',
])

function tryLootNearbyDrops(
  driver: BotDriver,
  areaId: number,
  maxRadius: number,
  needInventoryItem: boolean,
): { readonly lootedCount: number; readonly newInvItems: readonly ObservedInventoryItem[] } {
  const tables = getDefault113cItemDataTables()
  const plr = driver.observePlayer()
  const drops = readActiveUnits(driver.adapter)
    .groundItems.filter(
      (g) => g.levelId === areaId && chebyshevDist(plr.x, plr.y, g.x, g.y) <= maxRadius,
    )
    .sort((a, b) => {
      const score = (it: ObservedGroundItem): number => {
        const c = it.code.trim()
        if (c === 'gld') return needInventoryItem ? 100 : 5
        const meta = tables.getItemBaseMeta(c)
        const cells = (meta?.invWidth ?? 2) * (meta?.invHeight ?? 2)
        // Prefer small non-potion items first so they land in inventory (not belt!) and are easily sellable.
        const potPenalty = POTION_CODES.has(c) ? 20 : 0
        return potPenalty + cells
      }
      return (
        score(a) - score(b) ||
        distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) ||
        a.unitId - b.unitId
      )
    })

  let lootedCount = 0
  const newInvItems: ObservedInventoryItem[] = []
  for (const drop of drops.slice(0, 6)) {
    const beforeInvIds = new Set(
      readPlayerInventoryItems(driver.adapter)
        .filter((it) => it.isInventory)
        .map((it) => it.unitId),
    )
    const picked = driver.pickupGroundItem(drop.unitId, { maxFrames: 110 })
    if (picked !== null) {
      lootedCount++
      for (const it of readPlayerInventoryItems(driver.adapter)) {
        if (it.isInventory && !beforeInvIds.has(it.unitId)) {
          newInvItems.push(it)
        }
      }
      if (needInventoryItem && newInvItems.length >= 2) break
      if (!needInventoryItem && lootedCount >= 2) break
    }
  }
  return { lootedCount, newInvItems }
}

function fightAndLootInArea(
  driver: BotDriver,
  options: {
    readonly areaId: number
    readonly minKills: number
    readonly minTotalLoot: number
    readonly minInvItems: number
    readonly primarySkillId: number
    readonly secondarySkillId: number
    readonly staticFieldSkillId?: number | undefined
    readonly requireImmune: boolean
    readonly maxFrames: number
  },
): {
  readonly kills: number
  readonly totalLoot: number
  readonly lootedInvItems: readonly ObservedInventoryItem[]
  readonly immunesEncountered: number
} {
  const startFrame = driver.frame
  const maxEndFrame = Math.min(driver.maxFrames - 200, startFrame + options.maxFrames)
  const visitedRooms = new Set<number>()
  const killedIds = new Set<number>()
  const immuneIds = new Set<number>()
  const lootedInvItems: ObservedInventoryItem[] = []
  let totalLoot = 0

  const scanImmunes = (): void => {
    for (const mon of listHostilesInArea(driver, options.areaId)) {
      if (!immuneIds.has(mon.unitId) && isMonsterImmune(driver, mon.unitId)) {
        immuneIds.add(mon.unitId)
      }
    }
  }

  const satisfied = (): boolean =>
    killedIds.size >= options.minKills &&
    totalLoot >= options.minTotalLoot &&
    lootedInvItems.length >= options.minInvItems &&
    (!options.requireImmune || immuneIds.size >= 1)

  while (!satisfied() && driver.frame < maxEndFrame) {
    drinkPotionIfLow(driver, 40, 62)
    scanImmunes()
    const target = findOrWalkToHostile(driver, options.areaId, 11, visitedRooms, maxEndFrame)
    if (target === null) break
    if (!immuneIds.has(target.unitId) && isMonsterImmune(driver, target.unitId)) {
      immuneIds.add(target.unitId)
    }

    if (options.staticFieldSkillId !== undefined) {
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, target.x, target.y) <= 9) {
        driver.selectSkill('right', options.staticFieldSkillId)
        driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
        driver.stepFrames(12)
      }
    }

    let lastHp = target.hp
    let skillId = options.primarySkillId
    for (let volley = 0; volley < 10 && driver.frame < maxEndFrame; volley++) {
      drinkPotionIfLow(driver, 30, 62)
      const fresh = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === target.unitId)
      if (fresh === undefined || fresh.isDead || fresh.hp <= 0) {
        killedIds.add(target.unitId)
        break
      }
      if (volley >= 2 && fresh.hp >= lastHp && skillId === options.primarySkillId) {
        skillId = options.secondarySkillId
      }
      lastHp = fresh.hp

      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, fresh.x, fresh.y) > 14) {
        driver.walkTo(fresh.x, fresh.y, {
          arrivalRadius: 7,
          maxFrames: Math.min(60, Math.max(1, maxEndFrame - driver.frame)),
          engageBlockingMonsters: false,
        })
      }
      driver.selectSkill('right', skillId)
      if (skillId === 64) {
        driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
        driver.stepFrames(28)
      } else {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
        driver.stepFrames(14)
      }
    }

    for (const m of readActiveUnits(driver.adapter).monsters) {
      if (m.levelId === options.areaId && m.isHostile && (m.isDead || m.hp <= 0)) {
        killedIds.add(m.unitId)
      }
    }
    scanImmunes()

    if (totalLoot < options.minTotalLoot || lootedInvItems.length < options.minInvItems) {
      const lootRes = tryLootNearbyDrops(
        driver,
        options.areaId,
        18,
        lootedInvItems.length < options.minInvItems,
      )
      totalLoot += lootRes.lootedCount
      for (const it of lootRes.newInvItems) {
        if (!lootedInvItems.some((x) => x.unitId === it.unitId)) {
          lootedInvItems.push(it)
        }
      }
    }
  }

  return {
    kills: killedIds.size,
    totalLoot,
    lootedInvItems,
    immunesEncountered: immuneIds.size,
  }
}

function openTownPortalAndReturnToTown(driver: BotDriver, expectedTownAreaId: number): boolean {
  const startArea = driver.currentAreaId
  const inv = readPlayerInventoryItems(driver.adapter)
  const tpItem =
    inv.find((i) => i.isInventory && i.code.trim() === 'tbk') ??
    inv.find((i) => i.isInventory && i.code.trim() === 'tsc')
  if (tpItem === undefined) return false

  const p = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(tpItem.unitId, p.x, p.y))
  driver.stepFrames(28, () =>
    readActiveUnits(driver.adapter).objects.some(
      (o) => o.classId === OBJ_TOWN_PORTAL && o.levelId === startArea,
    ),
  )
  const tp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.classId === OBJ_TOWN_PORTAL && o.levelId === startArea,
  )
  if (tp === undefined) return false
  const ok = driver.enterPortal(tp.unitId, { maxFrames: 180 })
  return ok && driver.currentAreaId === expectedTownAreaId
}

function walkToAndFindObject(
  driver: BotDriver,
  classId: number,
  hintPos?: { readonly x: number; readonly y: number } | undefined,
): { readonly unitId: number; readonly x: number; readonly y: number } {
  const levelId = driver.currentAreaId
  const findObj = () =>
    readActiveUnits(driver.adapter).objects.find(
      (o) => o.levelId === levelId && o.classId === classId,
    )

  let obj = findObj()
  if (obj === undefined && hintPos !== undefined) {
    driver.walkTo(hintPos.x, hintPos.y, {
      arrivalRadius: 4,
      maxFrames: 260,
      engageBlockingMonsters: false,
      stopWhen: () => findObj() !== undefined,
    })
    obj = findObj()
  }
  if (obj === undefined) {
    for (const r of readGeneratedLevelRooms(driver.adapter, levelId)) {
      const pre = r.presets.find((p) => p.unitType === 2 && p.classId === classId)
      const tx = pre !== undefined ? pre.x : r.subX + (r.subW >> 1)
      const ty = pre !== undefined ? pre.y : r.subY + (r.subH >> 1)
      driver.walkTo(tx, ty, {
        arrivalRadius: 5,
        maxFrames: 220,
        engageBlockingMonsters: false,
        stopWhen: () => findObj() !== undefined,
      })
      obj = findObj()
      if (obj !== undefined) break
    }
  }
  if (obj === undefined) {
    throw new Error(`Object class ${classId} not found in L${levelId}`)
  }
  driver.walkTo(obj.x, obj.y, { arrivalRadius: 3, maxFrames: 260, engageBlockingMonsters: false })
  const refreshed = findObj() ?? obj
  return { unitId: refreshed.unitId, x: refreshed.x, y: refreshed.y }
}

function depositItemAndGoldInStash(
  driver: BotDriver,
  itemToStash: ObservedInventoryItem,
  goldAmount: number,
  stashHint?: { readonly x: number; readonly y: number } | undefined,
): { readonly stashFrame: number; readonly goldDeposited: number } {
  const stash = walkToAndFindObject(driver, OBJ_STASH, stashHint)
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, stash.unitId))
  driver.stepFrames(4)

  // Pick inventory item -> place on stash page 4 at (0, 0).
  driver.sendC2S(encodePickupInventoryToCursor(itemToStash.unitId))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === itemToStash.unitId)
  if (driver.observePlayer().cursorItemUnitId !== itemToStash.unitId) {
    throw new Error(
      `Failed to pick ${itemToStash.code} (${itemToStash.unitId}) onto cursor via C2S 0x19`,
    )
  }
  driver.sendC2S(encodeC2sPlaceCursorInBuffer(itemToStash.unitId, 0, 0, C2S_INV_PAGE_STASH))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)
  const stored = readPlayerInventoryItems(driver.adapter).find((i) => i.unitId === itemToStash.unitId)
  if (stored === undefined || stored.animMode !== 0 || stored.invPage !== C2S_INV_PAGE_STASH) {
    throw new Error(
      `Failed to store ${itemToStash.code} (${itemToStash.unitId}) in Stash page 4 (got mode=${stored?.animMode} page=${stored?.invPage})`,
    )
  }

  // Deposit gold into stash via C2S 0x4F 0x14.
  const goldBefore = driver.observePlayer().gold
  const stashBefore = readStashGold(driver)
  const actualDeposit = Math.min(goldAmount, goldBefore)
  if (actualDeposit <= 0) {
    throw new Error(`Expected player gold > 0 for stash gold deposit, got ${goldBefore}`)
  }
  driver.sendC2S(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_DEPOSIT_GOLD, actualDeposit))
  driver.stepFrames(4)
  const goldAfter = driver.observePlayer().gold
  const stashAfter = readStashGold(driver)
  if (goldAfter !== goldBefore - actualDeposit || stashAfter !== stashBefore + actualDeposit) {
    throw new Error(
      `Stash gold deposit mismatch: player ${goldBefore}->${goldAfter}, stash ${stashBefore}->${stashAfter}`,
    )
  }

  const stashFrame = driver.frame
  driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_STASH))
  driver.stepFrames(4)
  return { stashFrame, goldDeposited: actualDeposit }
}

function withdrawGoldFromStash(
  driver: BotDriver,
  goldAmount: number,
  stashHint?: { readonly x: number; readonly y: number } | undefined,
): number {
  const stash = walkToAndFindObject(driver, OBJ_STASH, stashHint)
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, stash.unitId))
  driver.stepFrames(4)
  const goldBefore = driver.observePlayer().gold
  const stashBefore = readStashGold(driver)
  const actualWithdraw = Math.min(goldAmount, stashBefore)
  if (actualWithdraw > 0) {
    driver.sendC2S(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_WITHDRAW_GOLD, actualWithdraw))
    driver.stepFrames(4)
    const goldAfter = driver.observePlayer().gold
    if (goldAfter !== goldBefore + actualWithdraw) {
      throw new Error(`Stash gold withdraw mismatch: player ${goldBefore}->${goldAfter}`)
    }
  }
  driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_STASH))
  driver.stepFrames(4)
  return actualWithdraw
}

function walkToAkaraBuyAndSell(
  driver: BotDriver,
  tracker: StoreTracker,
  itemToSell: ObservedInventoryItem,
  preferBuyCodes: readonly string[],
): { readonly openFrame: number; readonly boughtCode: string; readonly soldCode: string } {
  const levelId = driver.currentAreaId
  const findAkara = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).npcs.find((n) => n.classId === NPC_AKARA && n.levelId === levelId)

  let akara = findAkara()
  if (akara === undefined) {
    for (const r of readGeneratedLevelRooms(driver.adapter, levelId)) {
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 220,
        engageBlockingMonsters: false,
        stopWhen: () => findAkara() !== undefined,
      })
      akara = findAkara()
      if (akara !== undefined) break
    }
  }
  if (akara === undefined) {
    throw new Error(`Akara (${NPC_AKARA}) not found in L${levelId}`)
  }

  let engaged = false
  for (let pass = 0; pass < 4; pass++) {
    const cur = findAkara() ?? akara
    driver.walkTo(cur.x, cur.y, { arrivalRadius: 3, maxFrames: 220, engageBlockingMonsters: false })
    const refreshed = findAkara() ?? cur
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, refreshed.unitId))
    driver.stepFrames(16, () => {
      const p = driver.observePlayer()
      return p.isInteracting && p.interactUnitId === refreshed.unitId
    })
    const p = driver.observePlayer()
    if (p.isInteracting && p.interactUnitId === refreshed.unitId) {
      akara = refreshed
      engaged = true
      break
    }
  }
  if (!engaged) {
    throw new Error(`Failed to establish C2S 0x13 interaction with Akara (${akara.unitId})`)
  }

  const openFrame = driver.frame
  driver.sendC2S(encodeNpcInit(akara.unitId))
  driver.stepFrames(3)

  tracker.reset()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, akara.unitId, 0))
  driver.stepFrames(8, () => tracker.storeItems.size > 0)
  if (tracker.storeItems.size === 0) {
    throw new Error('Akara trade store empty after C2S 0x38(1)')
  }

  // Buy preferred scroll/potion from Akara (`C2S 0x32`).
  let chosenBuy: ItemData | undefined
  for (const code of preferBuyCodes) {
    for (const item of tracker.storeItems.values()) {
      if (item.code.trim() === code) {
        chosenBuy = item
        break
      }
    }
    if (chosenBuy !== undefined) break
  }
  if (chosenBuy === undefined) {
    throw new Error(
      `Akara store missing all preferred codes [${preferBuyCodes.join(',')}] (had ${tracker.storeItems.size} items)`,
    )
  }
  const goldBeforeBuy = driver.observePlayer().gold
  const invIdsBeforeBuy = new Set(readPlayerInventoryItems(driver.adapter).map((i) => i.unitId))
  const tomeChargesBeforeBuy = readTotalTomeCharges(driver)
  driver.sendC2S(encodeNpcBuyItem(akara.unitId, chosenBuy.itemId, { itemMode: 0, gamble: false }))
  driver.stepFrames(5)
  const goldAfterBuy = driver.observePlayer().gold
  const gainedAfterBuy = readPlayerInventoryItems(driver.adapter).some(
    (i) => !invIdsBeforeBuy.has(i.unitId),
  )
  const tomeChargesAfterBuy = readTotalTomeCharges(driver)
  if (goldAfterBuy >= goldBeforeBuy || (!gainedAfterBuy && tomeChargesAfterBuy <= tomeChargesBeforeBuy)) {
    throw new Error(
      `Akara C2S 0x32 buy ${chosenBuy.code} failed (gold ${goldBeforeBuy}->${goldAfterBuy}, gained=${gainedAfterBuy}, tomeCharges=${tomeChargesBeforeBuy}->${tomeChargesAfterBuy})`,
    )
  }

  // Sell looted inventory item to Akara (`C2S 0x33`).
  const stillOwned = readPlayerInventoryItems(driver.adapter).find(
    (i) => i.isInventory && i.unitId === itemToSell.unitId,
  )
  if (stillOwned === undefined) {
    throw new Error(`Item to sell ${itemToSell.code} (${itemToSell.unitId}) not in inventory`)
  }
  const goldBeforeSell = driver.observePlayer().gold
  driver.sendC2S(encodeNpcSellItem(akara.unitId, stillOwned.unitId, 0, 1))
  driver.stepFrames(5)
  const goldAfterSell = driver.observePlayer().gold
  const stillPresentAfterSell = readPlayerInventoryItems(driver.adapter).some(
    (i) => i.unitId === stillOwned.unitId,
  )
  if (stillPresentAfterSell || goldAfterSell <= goldBeforeSell) {
    throw new Error(
      `Akara C2S 0x33 sell ${stillOwned.code} (${stillOwned.unitId}) failed (present=${stillPresentAfterSell}, gold ${goldBeforeSell}->${goldAfterSell})`,
    )
  }

  // Close Akara cleanly (`C2S 0x30`).
  driver.sendC2S(encodeNpcCancel(akara.unitId))
  driver.stepFrames(4)
  return { openFrame, boughtCode: chosenBuy.code.trim(), soldCode: stillOwned.code.trim() }
}

function advanceCalmlyInTownUntil(
  driver: BotDriver,
  targetFrame: number,
  patrolTargets: readonly { readonly x: number; readonly y: number }[],
  patrolIdxStart: number,
): number {
  let patrolIdx = patrolIdxStart
  while (driver.frame < targetFrame) {
    const rem = targetFrame - driver.frame
    if (rem <= 120) {
      driver.stepFrames(rem)
      break
    }
    // Step a lean idle stretch (minimizing input count well below 7,500) punctuated by a short walk.
    const idleStep = Math.min(1800, rem - 80)
    if (idleStep > 0) {
      driver.stepFrames(idleStep)
    }
    if (patrolTargets.length > 0 && driver.frame < targetFrame - 60) {
      const pt = patrolTargets[patrolIdx % patrolTargets.length]!
      patrolIdx++
      driver.walkTo(pt.x, pt.y, {
        arrivalRadius: 3,
        maxFrames: Math.min(80, targetFrame - driver.frame),
        engageBlockingMonsters: false,
      })
    }
  }
  return patrolIdx
}

// ---------------------------------------------------------------------------
// Core 30-Minute Scenario Runner
// ---------------------------------------------------------------------------

export function recordLong30MinScenario(
  spec: Long30MinSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly milestones: Long30MinMilestones } {
  const tag = spec.name
  const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, spec.saveRelPath)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.seed,
    difficulty: spec.difficulty,
    playersX: spec.playersX,
    resolveAreaBootstrap,
    maxFrames: TARGET_END_FRAME + 2_000,
  })
  const storeTracker = attachStoreTracker(driver)
  driver.stepFrames(3)

  // Cache L1 landmark coordinates (Spawn plaza + Stash + Waypoint) for calm town navigation.
  const l1StartPlr = driver.observePlayer()
  const l1PlazaPos = { x: l1StartPlr.x, y: l1StartPlr.y }
  const l1Stash = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 1 && o.classId === OBJ_STASH,
  )
  const l1Wp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 1 && o.isWaypoint,
  )
  const l1StashPos = l1Stash !== undefined ? { x: l1Stash.x, y: l1Stash.y } : undefined
  const l1WpPos = l1Wp !== undefined ? { x: l1Wp.x, y: l1Wp.y } : undefined
  const l1Patrol: { readonly x: number; readonly y: number }[] = []
  if (l1StashPos !== undefined) l1Patrol.push(l1StashPos)
  if (l1WpPos !== undefined) l1Patrol.push(l1WpPos)

  // -------------------------------------------------------------------------
  // Phase 1: Act 1 L2 Blood Moor Combat & Loot -> TP Return -> Stash Op
  // -------------------------------------------------------------------------
  const enteredL2 = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!enteredL2 || driver.currentAreaId !== 2) {
    throw new Error(`[${tag}] failed to enter L2 Blood Moor (area=${driver.currentAreaId})`)
  }

  const l2Combat = fightAndLootInArea(driver, {
    areaId: 2,
    minKills: 4,
    minTotalLoot: 1,
    minInvItems: 1,
    primarySkillId: spec.primarySkillId,
    secondarySkillId: spec.secondarySkillId,
    staticFieldSkillId: spec.staticFieldSkillId,
    requireImmune: spec.requireImmuneEncounter,
    maxFrames: 1_500,
  })
  if (l2Combat.kills < 1 || l2Combat.lootedInvItems.length < 1) {
    throw new Error(
      `[${tag}] L2 combat/loot insufficient: kills=${l2Combat.kills}, totalLoot=${l2Combat.totalLoot}, invItems=${l2Combat.lootedInvItems.length}`,
    )
  }
  if (spec.requireImmuneEncounter && l2Combat.immunesEncountered < 1) {
    throw new Error(`[${tag}] Hell run failed to encounter >= 1 immune monster in L2`)
  }

  // Return to L1 Rogue Encampment via Town Portal (`tbk` / `tsc` -> `Obj 59` -> `C2S 0x13`).
  const tpOk = openTownPortalAndReturnToTown(driver, 1)
  const postTpArea = driver.observePlayer().areaId
  if (!tpOk || postTpArea !== 1) {
    throw new Error(`[${tag}] Town Portal return to L1 failed (area=${postTpArea})`)
  }
  const tpReturnFrame = driver.frame

  // Choose an item to stash now (page 4) while keeping at least 1 looted item in inventory for Akara sell.
  const lootedToSell = l2Combat.lootedInvItems[0]!
  const fallbackIsc = readPlayerInventoryItems(driver.adapter).find(
    (i) => i.isInventory && i.code.trim() === 'isc' && i.unitId !== lootedToSell.unitId,
  )
  const itemToStash = l2Combat.lootedInvItems[1] ?? fallbackIsc
  if (itemToStash === undefined) {
    throw new Error(`[${tag}] no second looted item or isc available for Stash page-4 deposit`)
  }
  const stashRes = depositItemAndGoldInStash(driver, itemToStash, 5_000, l1StashPos)
  const phase1EndUnits = countLiveUnitTables(driver)
  console.log(
    `[${tag}] Phase 1 done @ F${driver.frame}: L2 kills=${l2Combat.kills} invLoot=[${l2Combat.lootedInvItems.map((i) => i.code.trim()).join(',')}] immunes=${l2Combat.immunesEncountered} tpF=${tpReturnFrame} stash=${itemToStash.code.trim()}+${stashRes.goldDeposited}g units=(t1:${phase1EndUnits.t1},t4:${phase1EndUnits.t4})`,
  )

  // -------------------------------------------------------------------------
  // Phase 2: Lean Act 1 Progression Across F8192, F16384, F24576, F32768
  // -------------------------------------------------------------------------
  let patrolIdx = 0
  let midStashGoldWithdrawn = 0
  const phase2Checkpoints = [8196, 16388, MID_STASH_FRAME, 24580, 32772, LATE_VENDOR_FRAME] as const
  for (const cpFrame of phase2Checkpoints) {
    patrolIdx = advanceCalmlyInTownUntil(driver, cpFrame, l1Patrol, patrolIdx)
    if (cpFrame === MID_STASH_FRAME) {
      midStashGoldWithdrawn = withdrawGoldFromStash(driver, 1_000, l1StashPos)
    }
    driver.checkpointQuestLog()
  }
  const preVendorUnits = countLiveUnitTables(driver)
  console.log(
    `[${tag}] Phase 2 done @ F${driver.frame}: crossed F8192..F32768, midWithdraw=${midStashGoldWithdrawn}g units=(t1:${preVendorUnits.t1},t4:${preVendorUnits.t4}) inputs=${driver.packetsSent}`,
  )

  // -------------------------------------------------------------------------
  // Phase 3: Late Akara Buy/Sell -> Late Act 2 WP (L40->L41->L40) -> F40960 -> L1 -> F45,060
  // -------------------------------------------------------------------------
  const vendorRes = walkToAkaraBuyAndSell(driver, storeTracker, lootedToSell, [
    'tsc',
    'hp1',
    'mp1',
    'isc',
  ])

  // Step south-east out of Akara's tent alcove before routing via campfire plaza to the L1 Waypoint.
  const pAfterAkara = driver.observePlayer()
  driver.walkTo(pAfterAkara.x + 2, pAfterAkara.y + 6, {
    arrivalRadius: 3,
    maxFrames: 80,
    engageBlockingMonsters: false,
  })
  driver.walkTo(l1PlazaPos.x, l1PlazaPos.y, {
    arrivalRadius: 6,
    maxFrames: 260,
    engageBlockingMonsters: false,
  })
  if (
    l1WpPos !== undefined &&
    !readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === 1)
  ) {
    driver.walkTo(l1WpPos.x, l1WpPos.y, {
      arrivalRadius: 4,
      maxFrames: 260,
      engageBlockingMonsters: false,
      stopWhen: () =>
        readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === 1),
    })
  }
  const wpToAct2Ok = driver.useWaypoint(40, { maxFrames: 500 })
  const postWpAct2Plr = driver.observePlayer()
  if (!wpToAct2Ok || postWpAct2Plr.areaId !== 40) {
    const wpNow = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === 1)
    throw new Error(
      `[${tag}] cross-Act WP to L40 Lut Gholein failed (area=${postWpAct2Plr.areaId}, pos=${postWpAct2Plr.x},${postWpAct2Plr.y}, inter=${postWpAct2Plr.isInteracting}/${postWpAct2Plr.interactType}/${postWpAct2Plr.interactUnitId}, wpCd=${postWpAct2Plr.waypointCooldownRemainingMs}, wpNow=${wpNow ? `${wpNow.unitId}@${wpNow.x},${wpNow.y}m${wpNow.animMode}` : 'none'}, frame=${driver.frame})`,
    )
  }
  const act2JumpFrame = driver.frame
  const l40Wp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 40 && o.isWaypoint,
  )
  const l40WpPos = l40Wp !== undefined ? { x: l40Wp.x, y: l40Wp.y } : undefined

  // Enter Act 2 L41 Rocky Waste, kill >= 1 pack & loot >= 1 drop!
  const enteredL41 = driver.navigateToAdjacentOutdoorLevel(41, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  const postL41Area = driver.observePlayer().areaId
  if (!enteredL41 || postL41Area !== 41) {
    throw new Error(`[${tag}] failed to enter Act 2 L41 Rocky Waste (area=${postL41Area})`)
  }

  const l41Combat = fightAndLootInArea(driver, {
    areaId: 41,
    minKills: 2,
    minTotalLoot: 1,
    minInvItems: 0,
    primarySkillId: spec.primarySkillId,
    secondarySkillId: spec.secondarySkillId,
    staticFieldSkillId: spec.staticFieldSkillId,
    requireImmune: false,
    maxFrames: 900,
  })
  if (l41Combat.kills < 1 || l41Combat.totalLoot < 1) {
    throw new Error(
      `[${tag}] Act 2 L41 combat/loot insufficient: kills=${l41Combat.kills}, loot=${l41Combat.totalLoot}`,
    )
  }

  // Return to L40 Lut Gholein (TP first, fallback walk back to L40).
  let backToL40 = openTownPortalAndReturnToTown(driver, 40)
  if (!backToL40 || driver.observePlayer().areaId !== 40) {
    backToL40 = driver.navigateToAdjacentOutdoorLevel(40, {
      maxFrames: 700,
      engageBlockingMonsters: false,
    })
  }
  const postL40RetArea = driver.observePlayer().areaId
  if (!backToL40 || postL40RetArea !== 40) {
    throw new Error(`[${tag}] failed to return to Act 2 L40 Lut Gholein (area=${postL40RetArea})`)
  }

  // Cross 5th periodic save tick (F40960) cleanly & clear 250-frame WP cooldown before jumping back to L1.
  const minReturnWpFrame = Math.max(POST_FIFTH_SAVE_FRAME, act2JumpFrame + 320)
  if (driver.frame < minReturnWpFrame) {
    driver.stepFrames(minReturnWpFrame - driver.frame)
  }
  driver.checkpointQuestLog()

  if (
    l40WpPos !== undefined &&
    !readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === 40)
  ) {
    driver.walkTo(l40WpPos.x, l40WpPos.y, {
      arrivalRadius: 4,
      maxFrames: 260,
      engageBlockingMonsters: false,
      stopWhen: () =>
        readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === 40),
    })
  }
  const wpBackToAct1Ok = driver.useWaypoint(1, { maxFrames: 500 })
  const postAct1RetArea = driver.observePlayer().areaId
  if (!wpBackToAct1Ok || postAct1RetArea !== 1) {
    throw new Error(`[${tag}] cross-Act WP return to L1 failed (area=${postAct1RetArea})`)
  }
  const act1ReturnFrame = driver.frame

  // Settle cleanly in L1 until TARGET_END_FRAME (>= 45,050).
  if (driver.frame < TARGET_END_FRAME - 10) {
    patrolIdx = advanceCalmlyInTownUntil(driver, TARGET_END_FRAME - 10, l1Patrol, patrolIdx)
  }
  driver.checkpointQuestLog()
  if (driver.frame < TARGET_END_FRAME) {
    driver.stepFrames(TARGET_END_FRAME - driver.frame)
  }

  const endUnits = countLiveUnitTables(driver)
  const exported = driver.finishAndExport(tag, { description: spec.description })
  const bundle = exported.bundle

  // Wire-level verification of post-F3 S2C 0x03 (LoadAct) packets from the recorded `.d2cap`.
  let s2cLoadActPostF3Count = 0
  for (const rec of parseD2CapJsonl(bundle.d2cap).records) {
    if (rec.dir !== 's2c') continue
    const frame = Math.round((rec.t - 1000) / 40)
    if (frame >= 3 && rec.hex.slice(0, 2).toLowerCase() === '03') {
      s2cLoadActPostF3Count++
    }
  }
  if (s2cLoadActPostF3Count < 2) {
    throw new Error(
      `[${tag}] expected >= 2 post-F3 S2C 0x03 LoadAct packets (Act 1 -> Act 2 -> Act 1), got ${s2cLoadActPostF3Count}`,
    )
  }

  // Pre-Wine hard assertions on frame count, periodic save crossings, and input caps.
  const crossedTicks = PERIODIC_SAVE_TICKS.filter((t) => t <= bundle.scenario.frames)
  if (bundle.scenario.frames < MIN_REQUIRED_FRAMES) {
    throw new Error(
      `[${tag}] frames=${bundle.scenario.frames} < required minimum ${MIN_REQUIRED_FRAMES}`,
    )
  }
  if (crossedTicks.length !== PERIODIC_SAVE_TICKS.length) {
    throw new Error(
      `[${tag}] periodic save ticks crossed=${crossedTicks.length} !== ${PERIODIC_SAVE_TICKS.length}`,
    )
  }
  if (bundle.scenario.inputs.length > MAX_ALLOWED_INPUTS) {
    throw new Error(
      `[${tag}] scenario.inputs.length=${bundle.scenario.inputs.length} exceeds safe cap ${MAX_ALLOWED_INPUTS} (< 8192)`,
    )
  }
  const queue0Count = oracleQueue0InputsFromScenario(bundle.scenario).length
  if (queue0Count > MAX_ALLOWED_QUEUE0_INPUTS) {
    throw new Error(
      `[${tag}] oracleQueue0.length=${queue0Count} exceeds safe cap ${MAX_ALLOWED_QUEUE0_INPUTS} (< 512)`,
    )
  }

  const milestones: Long30MinMilestones = {
    l2Kills: l2Combat.kills,
    l2LootedInvCodes: l2Combat.lootedInvItems.map((i) => i.code.trim()),
    l2LootedTotal: l2Combat.totalLoot,
    hellImmunesEncountered: l2Combat.immunesEncountered,
    tpReturnFrame,
    stashItemCode: itemToStash.code.trim(),
    stashItemFrame: stashRes.stashFrame,
    stashGoldDeposited: stashRes.goldDeposited,
    midStashGoldWithdrawn,
    vendorOpenFrame: vendorRes.openFrame,
    vendorBoughtCode: vendorRes.boughtCode,
    vendorSoldCode: vendorRes.soldCode,
    act2JumpFrame,
    l41Kills: l41Combat.kills,
    l41LootedTotal: l41Combat.totalLoot,
    act1ReturnFrame,
    s2cLoadActPostF3Count,
    periodicSaveTicksCrossed: crossedTicks,
    phase1EndUnits,
    preVendorUnits,
    endUnits,
  }

  console.log(
    `[${tag}] TS export OK: frames=${bundle.scenario.frames} inputs=${bundle.scenario.inputs.length} q0=${queue0Count} ` +
      `vendor=${vendorRes.boughtCode}/${vendorRes.soldCode}@F${vendorRes.openFrame} ` +
      `act2F=${act2JumpFrame} L41(k=${l41Combat.kills},l=${l41Combat.totalLoot}) act1RetF=${act1ReturnFrame} ` +
      `S2C_0x03=${s2cLoadActPostF3Count} endUnits=(t1:${endUnits.t1},t4:${endUnits.t4})`,
  )

  return { bundle, milestones }
}

// ---------------------------------------------------------------------------
// Real-DLL Oracle Verification with Explicit Raw Trace Size Gate (< 350 MiB)
// ---------------------------------------------------------------------------

function repoRelativeOrAbsolute(p: string): string {
  const rel = relative(REPO_ROOT, p)
  return rel.startsWith('..') || isAbsolute(rel) ? p : rel.split('\\').join('/')
}

async function verifyAndMaybePersistOracle(
  spec: Long30MinSpec,
  bundle: PlayRecordingBundle113c,
  milestones: Long30MinMilestones,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  opts: {
    readonly scratchDir: string
    readonly writeFixtures: boolean
    readonly updateManifest: boolean
    readonly allowDiverged: boolean
  },
): Promise<Long30MinRunReport> {
  const name = spec.name
  const runDir = join(opts.scratchDir, `oracle-${name}`)
  mkdirSync(runDir, { recursive: true })

  const d2sPath = join(runDir, `${name}.d2s`)
  const scenarioPath = join(runDir, `${name}.json`)
  const rawTracePath = join(runDir, `${name}.dll-trace.ndjson`)
  const gzTracePath = `${rawTracePath}.gz`

  writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
  writeFileSync(
    scenarioPath,
    JSON.stringify(buildOracleScenarioJson(bundle, name, repoRelativeOrAbsolute(d2sPath)), null, 2) +
      '\n',
  )

  const queue0 = oracleQueue0InputsFromScenario(bundle.scenario)
  const baseReport: Long30MinRunReport = {
    name,
    key: spec.key,
    difficulty: spec.difficulty,
    playersX: spec.playersX,
    charClass: bundle.scenario.charClass,
    seed: bundle.scenario.seed,
    save: spec.saveRelPath,
    frames: bundle.scenario.frames,
    inputs: bundle.scenario.inputs.length,
    queue0Inputs: queue0.length,
    milestones,
    oracleExecuted: true,
  }

  console.log(`[${name}] Running real 1.13c DLL under headless Wine (${bundle.scenario.frames} frames)...`)
  const oracleTmp = join(runDir, 'tmp')
  mkdirSync(oracleTmp, { recursive: true })
  const oracleEnv = buildHeadlessOracleEnv(process.env, {
    oraclePrefix: '',
    tmpDir: oracleTmp,
  })
  const run = spawnSync(
    join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh'),
    [scenarioPath, rawTracePath],
    { cwd: REPO_ROOT, env: oracleEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  if (run.status !== 0 || !existsSync(rawTracePath)) {
    const stderrTail = (run.stderr ?? String(run.error ?? run.signal ?? '')).slice(-4000)
    const errMsg = `Real 1.13c DLL run failed (rc=${String(run.status)}, signal=${String(run.signal)}):\n${stderrTail}`
    if (!opts.allowDiverged) throw new Error(errMsg)
    return { ...baseReport, zeroDivergence: false, error: errMsg }
  }

  // HARD ASSERTION: Measure uncompressed raw trace size BEFORE UTF-8 decoding!
  const rawTraceBytes = statSync(rawTracePath).size
  const rawMiB = rawTraceBytes / (1024 * 1024)
  console.log(`[${name}] Raw DLL trace size: ${rawMiB.toFixed(2)} MiB (${rawTraceBytes} bytes)`)
  if (rawTraceBytes >= MAX_RAW_TRACE_BYTES) {
    rmSync(rawTracePath, { force: true })
    rmSync(`${rawTracePath}.d`, { recursive: true, force: true })
    throw new Error(
      `[${name}] Raw trace size ${rawMiB.toFixed(2)} MiB exceeds hard limit ${(MAX_RAW_TRACE_BYTES / (1024 * 1024)).toFixed(0)} MiB!`,
    )
  }

  const rawBuf = readFileSync(rawTracePath)
  const gzBuf = deterministicGzipSync(rawBuf)
  writeFileSync(gzTracePath, gzBuf)
  rmSync(rawTracePath, { force: true })
  rmSync(`${rawTracePath}.d`, { recursive: true, force: true })
  const gzTraceBytes = gzBuf.length
  console.log(
    `[${name}] Deterministic gzip trace size: ${(gzTraceBytes / (1024 * 1024)).toFixed(2)} MiB (${gzTraceBytes} bytes)`,
  )

  const oracleText = rawBuf.toString('utf8')

  const joinFrame = bundle.scenario.handshakeInputs[0]?.frame
  if (joinFrame !== PLAY_RECORDING_JOIN_KERNEL_FRAME) {
    throw new Error(
      `[${name}] joined at kernel frame ${String(joinFrame)}, expected ${PLAY_RECORDING_JOIN_KERNEL_FRAME}`,
    )
  }

  // 1. Replay on fresh TS kernel with full unit-state snapshot probe.
  const probe = createUnitStateProbe(oracleText)
  const tsRes = replayPlayRecording113c(bundle, {
    resolveAreaBootstrap,
    onBeforeReplay: probe.onBeforeReplay,
    onFrame: probe.onFrame,
    onAfterReplay: probe.onAfterReplay,
  })
  const stateDiv = probe.finish()
  if (tsRes.firstMismatch !== null) {
    throw new Error(`[${name}] TS self-replay diverged: ${JSON.stringify(tsRes.firstMismatch)}`)
  }

  // 2. Compare S2C packets per-frame from F3 on.
  const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames, {
    expectedQueue0: queue0,
  })
  const violations = strictLockstepViolations(cmp)
  console.log(
    `[${name}] Real DLL lockstep F${cmp.firstFrame}..F${cmp.lastFrame}: ${cmp.matchingFrames}/${cmp.framesCompared} frames identical (${cmp.oraclePackets} DLL / ${cmp.recordingPackets} recorded S2C)`,
  )
  if (cmp.framesCompared < MIN_REQUIRED_DLL_FRAMES_COMPARED) {
    throw new Error(
      `[${name}] dllFramesCompared=${cmp.framesCompared} < required minimum ${MIN_REQUIRED_DLL_FRAMES_COMPARED}`,
    )
  }

  const zeroDivergence =
    violations.length === 0 && cmp.firstDivergence === null && stateDiv === null

  if (!zeroDivergence) {
    const parts: string[] = []
    if (violations.length > 0) parts.push(`violations: ${violations.join('; ')}`)
    if (cmp.firstDivergence !== null) {
      const d = cmp.firstDivergence
      parts.push(
        `S2C div @ F${d.frame}: DLL=[${d.oracle.join(' | ') || '<none>'}] rec=[${d.recording.join(' | ') || '<none>'}]`,
      )
    }
    if (stateDiv !== null) {
      const only = (a: readonly string[], b: readonly string[]): string =>
        a
          .filter((v) => !b.includes(v))
          .slice(0, 3)
          .join(' | ')
      const fieldSuffix = stateDiv.field !== undefined ? `:${stateDiv.field}` : ''
      const idSuffix = stateDiv.unitId != null ? ` id=${stateDiv.unitId}` : ''
      parts.push(
        `state div @ F${stateDiv.frame} (${stateDiv.kind}${fieldSuffix}${idSuffix}): DLL=[${only(stateDiv.oracle, stateDiv.kernel) || '<none>'}] kernel=[${only(stateDiv.kernel, stateDiv.oracle) || '<none>'}]`,
      )
    }
    const errSummary = parts.join('\n')
    console.error(`[${name}] DIVERGENCE DETECTED (NOT committing fixtures):\n${errSummary}`)
    if (!opts.allowDiverged) {
      throw new Error(`[${name}] Real DLL divergence:\n${errSummary}`)
    }
    return {
      ...baseReport,
      rawTraceBytes,
      gzTraceBytes,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      dllFirstDivergence: cmp.firstDivergence,
      dllFirstStateDivergence: stateDiv,
      strictLockstepViolations: violations,
      zeroDivergence: false,
      manifestEntry: null,
      error: errSummary,
    }
  }

  const manifestEntry = validatePlayRecordingManifestEntry(
    {
      name,
      issue: 2218,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      dllFramesCompared: cmp.framesCompared,
      dllMatchingFrames: cmp.matchingFrames,
      dllFirstDivergence: null,
      dllFirstStateDivergence: null,
      outcome: computePlayRecordingOutcome(null, null),
      cellId: name,
      group: 'K9-LONG',
      frozenAt: 'k9-issue-2218',
    },
    `${name} manifest entry`,
  )

  if (opts.writeFixtures) {
    const destBundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${name}.d2play.json`)
    const destTracePath = join(BOT_PLAY_RECORDINGS_DIR, `${name}.dll-trace.ndjson.gz`)
    writeFileAtomic(destBundlePath, JSON.stringify(bundle))
    writeFileAtomic(destTracePath, gzBuf)
    console.log(
      `[${name}] Wrote zero-divergence fixtures: ${repoRelativeOrAbsolute(destBundlePath)} & ${repoRelativeOrAbsolute(destTracePath)}`,
    )
    if (opts.updateManifest) {
      upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, manifestEntry)
      console.log(`[${name}] Upserted manifest.json entry`)
    }
  }

  return {
    ...baseReport,
    rawTraceBytes,
    gzTraceBytes,
    dllFramesCompared: cmp.framesCompared,
    dllMatchingFrames: cmp.matchingFrames,
    dllFirstDivergence: null,
    dllFirstStateDivergence: null,
    strictLockstepViolations: [],
    zeroDivergence: true,
    manifestEntry,
  }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: Long30MinKey | undefined
  let runOracle = true
  let writeFixtures = true
  let updateManifest = true
  let allowDiverged = false
  let reportJsonPath: string | undefined

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (val !== 'normal' && val !== 'nm' && val !== 'hell') {
        throw new Error(`Invalid --only value "${val}" (expected normal|nm|hell)`)
      }
      only = val
    } else if (arg === '--no-oracle') {
      runOracle = false
    } else if (arg === '--no-manifest') {
      updateManifest = false
    } else if (arg === '--no-write') {
      writeFixtures = false
      updateManifest = false
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--report-json' && args[i + 1] !== undefined) {
      reportJsonPath = args[++i]!
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  const selected =
    only !== undefined
      ? LONG_30MIN_RECORDING_SPECS.filter((s) => s.key === only)
      : LONG_30MIN_RECORDING_SPECS

  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-long-30min-'))
  const reports: Long30MinRunReport[] = []
  try {
    for (const spec of selected) {
      console.log(`\n=== Recording ${spec.name} (d=${spec.difficulty}) ===`)
      const { bundle, milestones } = recordLong30MinScenario(spec, resolveAreaBootstrap)
      if (!runOracle) {
        reports.push({
          name: spec.name,
          key: spec.key,
          difficulty: spec.difficulty,
          playersX: spec.playersX,
          charClass: bundle.scenario.charClass,
          seed: bundle.scenario.seed,
          save: spec.saveRelPath,
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          queue0Inputs: oracleQueue0InputsFromScenario(bundle.scenario).length,
          milestones,
          oracleExecuted: false,
        })
        continue
      }
      const report = await verifyAndMaybePersistOracle(
        spec,
        bundle,
        milestones,
        resolveAreaBootstrap,
        {
          scratchDir,
          writeFixtures,
          updateManifest,
          allowDiverged,
        },
      )
      reports.push(report)
    }
    if (reportJsonPath !== undefined) {
      mkdirSync(dirname(resolve(reportJsonPath)), { recursive: true })
      writeFileSync(resolve(reportJsonPath), JSON.stringify(reports, null, 2) + '\n', 'utf8')
      console.log(`[record-k9-long-30min] Wrote report JSON: ${reportJsonPath}`)
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error(
      '[record-k9-long-30min] ERROR:',
      err instanceof Error ? err.stack ?? err.message : String(err),
    )
    process.exitCode = 1
  })
}
