#!/usr/bin/env npx tsx
/**
 * `#2122` (`[T2][Monsters-A]`): Deterministic OOF real-DLL recording harness for the
 * 7 single-player reachable dynamic monster classes (`group: 'K9-LONG'`):
 *
 *   1. `k9-t2-maggotbaby1-a2-l43`    (`d=0, L43`): `180:maggotbaby1` (hatched from `190:maggotegg1`)
 *   2. `k9-t2-maggotbaby4-a3-l84`    (`d=0, L84`): `183:maggotbaby4` (hatched from `193:maggotegg4`)
 *   3. `k9-t2-maggot6-hell-l123`     (`d=2, L123`): `681:maggotegg6` + `680:maggotbaby6` (from `679:sandmaggot6`)
 *   4. `k9-t2-suicideminion5-nm-l112`(`d=1, L112`): `465:suicideminion5` (`483:overseer5` whipping `457:minion5`)
 *   5. `k9-t2-baaltentacles-hell`    (`d=2, L132`): `564:baaltentacle3` + `565:baaltentacle4` (`544:baalcrab`, >= 2 casts)
 *
 * All scenarios use legitimate `.d2s` saves (zero hotkeys, zero start-act welcome bits,
 * zero mercenaries) and legitimate C2S gameplay inputs only (no oracle spawn cheats).
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY ORACLE_BUILD=<private> \
 *     npx tsx tools/oracle/record-k9-t2-monsters-a.ts \
 *     [--dry-run-ts] [--cells id1,id2,...] [--resume] [--reset-cell id1,id2,...] \
 *     [--rerecord-dll] [--allow-diverged] [--concurrency 2]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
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
  C2S_UNIT_TYPE_MONSTER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeC2sEquipCursorItem,
  encodePickupInventoryToCursor,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeSpendSkillPoint,
  encodeUseInventoryItem,
  extractReadOnlyKernelView,
  hasClearLine,
  interactWithNpcService,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readUnitStat,
  runAct5GuestSweepGoal,
  useRedOrSpecialPortal,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
  type ObservedRoom2,
} from './bot/index.ts'
import { extractAct5GuestMonsterPool } from './extract-act-catalog-data.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  readPlayRecordingManifest,
  upsertPlayRecordingManifestEntry,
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
const LOG = '[record-k9-t2-monsters-a]'

const SKILL_FROZEN_ARMOR = 40
const SKILL_STATIC_FIELD = 42
const SKILL_TELEKINESIS = 43
const SKILL_FIRE_BALL = 47
const SKILL_TELEPORT = 54
const SKILL_FROZEN_ORB = 64

const LUT_GHOLEIN_WP_OFF_X = 69
const LUT_GHOLEIN_WP_OFF_Y = 84
const KURAST_DOCKS_WP_POS: ObservedPoint = { x: 5159, y: 5049 }
const HARROGATH_MALAH_POS: ObservedPoint = { x: 5078, y: 5028 }

const REJUV_CODES: ReadonlySet<string> = new Set(['rvl', 'rvs'])
const HEAL_CODES: ReadonlySet<string> = new Set(['hp1', 'hp2', 'hp3', 'hp4', 'hp5', 'rvs', 'rvl'])
const MANA_CODES: ReadonlySet<string> = new Set(['mp1', 'mp2', 'mp3', 'mp4', 'mp5', 'rvs', 'rvl'])

const WORLDSTONE_PORTAL_OBJ = 563
const BAAL_THRONE_CLASS = 543
const BAAL_THRONE_WALK_CLASS = 559
const BAAL_CRAB_CLASS = 544
const MALAH_CLASS = 513

const TRAILING_FRAMES_AFTER_HIT = 20

export interface MonstersACellSpec {
  readonly cellId: string
  readonly title: string
  readonly savePath: string
  readonly difficulty: 0 | 1 | 2
  readonly seed: number
  readonly maxFrames: number
  readonly expectedMonsters: readonly number[]
  readonly kind: 'maggot-hatch' | 'overseer-whip' | 'hell-baal-tentacles'
  readonly wpLevel: number
  readonly warpChain: readonly number[]
  readonly parentClassIds: readonly number[]
  readonly intermediateClassIds: readonly number[]
  readonly hintPos?: ObservedPoint | undefined
  readonly unlockTeleport?: boolean | undefined
}

export const MONSTERS_A_CELLS: readonly MonstersACellSpec[] = [
  {
    cellId: 'k9-t2-maggotbaby1-a2-l43',
    title: 'Normal A2 L43 Far Oasis: wait near 68:sandmaggot1 / 190:maggotegg1 until 180:maggotbaby1 hatches',
    savePath: 'tests/fixtures/oracle/saves/k8/k8a-a2-wp-dryhills-oasis.d2s',
    difficulty: 0,
    seed: 0x3039,
    maxFrames: 1600,
    expectedMonsters: [180],
    kind: 'maggot-hatch',
    wpLevel: 43,
    warpChain: [],
    parentClassIds: [68],
    intermediateClassIds: [190],
    hintPos: { x: 4231, y: 5371 },
    unlockTeleport: true,
  },
  {
    cellId: 'k9-t2-maggotbaby4-a3-l84',
    title: 'Normal A3 L84 Spider Cave: wait near 71:sandmaggot4 / 193:maggotegg4 until 183:maggotbaby4 hatches',
    savePath: 'tests/fixtures/oracle/saves/k8/k8a-a3-wp-marsh-flayer.d2s',
    difficulty: 0,
    seed: 0x8709,
    maxFrames: 2200,
    expectedMonsters: [183],
    kind: 'maggot-hatch',
    wpLevel: 76,
    warpChain: [84],
    parentClassIds: [71],
    intermediateClassIds: [193],
    hintPos: { x: 7647, y: 5041 },
    unlockTeleport: true,
  },
  {
    cellId: 'k9-t2-maggot6-hell-l123',
    title: 'Hell A5 L123 Halls of Pain: wait near 679:sandmaggot6 for 681:maggotegg6 lay and 680:maggotbaby6 hatch',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-hell-a5-guests.d2s',
    difficulty: 2,
    seed: 0x275d,
    maxFrames: 2200,
    expectedMonsters: [681, 680],
    kind: 'maggot-hatch',
    wpLevel: 123,
    warpChain: [],
    parentClassIds: [679],
    intermediateClassIds: [681],
    hintPos: { x: 10333, y: 14888 },
  },
  {
    cellId: 'k9-t2-suicideminion5-nm-l112',
    title: 'Nightmare A5 L112 Arreat Plateau: keep 483:overseer5 and 457:minion5 active until Skill #295 morphs 465:suicideminion5',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-nm-a5-guests.d2s',
    difficulty: 1,
    seed: 0x271c,
    maxFrames: 1600,
    expectedMonsters: [465],
    kind: 'overseer-whip',
    wpLevel: 112,
    warpChain: [],
    parentClassIds: [483],
    intermediateClassIds: [457],
    hintPos: { x: 2745, y: 4946 },
  },
  {
    // Save `t2-a-hell-baal-sorc.d2s` built via `tools/oracle/build-prereq-save.ts` from
    // `a1-sorceress-l1.d2s` (Lv99, 120 FCR, 45% DR: uap/xea/7dg/uit/ulc/uvb/tgl + inventory
    // Mara's amu #272, Dwarf Star rin #274, Wisp Projector rin #319, Annihilus cm1 #381,
    // Hellfire Torch cm2 #400, tbk, 28x rvl; zero hotkeys/welcome/merc, real-DLL verified).
    cellId: 'k9-t2-baaltentacles-hell',
    title: 'Hell A5 L131->L132 Worldstone Chamber: clear/lure 5 Baal waves, engage 544:baalcrab for >=2 casts -> 564:baaltentacle3 + 565:baaltentacle4',
    savePath: 'tests/fixtures/oracle/saves/k9/t2-a-hell-baal-sorc.d2s',
    difficulty: 2,
    seed: 0x274f,
    maxFrames: 9500,
    expectedMonsters: [564, 565],
    kind: 'hell-baal-tentacles',
    wpLevel: 129,
    warpChain: [130, 131],
    parentClassIds: [544],
    intermediateClassIds: [],
  },
]

interface CliOptions {
  readonly outDir: string
  readonly cells: readonly string[]
  readonly resetCells: readonly string[]
  readonly dryRunTs: boolean
  readonly resume: boolean
  readonly rerecordDll: boolean
  readonly allowDiverged: boolean
  readonly concurrency: number
}

function parseCli(argv: readonly string[]): CliOptions {
  let outDir = BOT_PLAY_RECORDINGS_DIR
  const cells: string[] = []
  const resetCells: string[] = []
  let dryRunTs = false
  let resume = false
  let rerecordDll = false
  let allowDiverged = false
  let concurrency = 2

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const nextVal = (): string => {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error(`${arg} requires a value`)
      return v
    }
    if (arg === '--out-dir') {
      outDir = resolve(nextVal())
    } else if (arg === '--cells') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) cells.push(s)
    } else if (arg === '--reset-cell') {
      for (const s of nextVal().split(',').map((x) => x.trim()).filter((x) => x.length > 0)) resetCells.push(s)
    } else if (arg === '--dry-run-ts') {
      dryRunTs = true
    } else if (arg === '--resume') {
      resume = true
    } else if (arg === '--rerecord-dll') {
      rerecordDll = true
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--concurrency') {
      concurrency = Math.max(1, Math.min(4, Number.parseInt(nextVal(), 10) || 1))
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  return { outDir, cells, resetCells, dryRunTs, resume, rerecordDll, allowDiverged, concurrency }
}

interface RunState {
  readonly observed: Map<number, number> // classId -> first frame seen (F3+)
  readonly expected: readonly number[]
  readonly notes: string[]
  allFoundAtFrame: number | null
  autoRejuvHpPct: number
  autoRejuvMinMana: number
  lastRejuvFrame: number
  inAutoRejuv: boolean
}

function createRunState(expected: readonly number[]): RunState {
  return {
    observed: new Map<number, number>(),
    expected,
    notes: [],
    allFoundAtFrame: null,
    autoRejuvHpPct: 0,
    autoRejuvMinMana: 0,
    lastRejuvFrame: -100,
    inAutoRejuv: false,
  }
}

function sampleMonsters(driver: BotDriver, st: RunState): boolean {
  const units = readActiveUnits(driver.adapter)
  for (let i = 0; i < units.monsters.length; i++) {
    const mon = units.monsters[i]!
    if (!mon.isNpc && driver.frame >= 3 && !st.observed.has(mon.classId)) {
      st.observed.set(mon.classId, driver.frame)
    }
  }
  if (st.allFoundAtFrame === null && st.expected.every((id) => st.observed.has(id))) {
    st.allFoundAtFrame = driver.frame
  }
  return st.allFoundAtFrame !== null
}

function isDone(st: RunState): boolean {
  return st.allFoundAtFrame !== null
}

function isDead(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.hp <= 0 || p.animMode === 0 || p.animMode === 17
}

function stepAndSample(
  driver: BotDriver,
  frames: number,
  st: RunState,
  stopWhen?: () => boolean,
): number {
  const avail = Math.max(0, driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2 - driver.frame)
  const cap = Math.min(Math.max(0, frames | 0), avail)
  if (cap <= 0) return 0
  let stepped = 0
  while (stepped < cap) {
    const chunk = Math.min(2, cap - stepped)
    const did = driver.stepFrames(chunk, () => isDone(st) || isDead(driver) || (stopWhen !== undefined && stopWhen()))
    stepped += did
    sampleMonsters(driver, st)
    if (
      st.autoRejuvHpPct > 0 &&
      !st.inAutoRejuv &&
      driver.frame - st.lastRejuvFrame >= 3 &&
      !isDone(st) &&
      !isDead(driver)
    ) {
      const p = driver.observePlayer()
      const lowHp = p.maxHp > 0 && p.hp * 100 < p.maxHp * st.autoRejuvHpPct
      const lowMana = st.autoRejuvMinMana > 0 && p.mana < st.autoRejuvMinMana
      if (lowHp || lowMana) {
        st.inAutoRejuv = true
        const items = readPlayerInventoryItems(driver.adapter)
        const rvl = items.find((it) => it.isInventory && REJUV_CODES.has(it.code))
        if (rvl !== undefined) {
          driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p.x, p.y))
          st.lastRejuvFrame = driver.frame
        } else {
          driver.drinkPotionIfNeeded({
            hpPct: st.autoRejuvHpPct,
            manaPct: 20,
            maxEndFrame: driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2,
          })
          st.lastRejuvFrame = driver.frame
        }
        st.inAutoRejuv = false
      }
    }
    if (did < chunk || isDone(st) || isDead(driver) || (stopWhen !== undefined && stopWhen())) break
  }
  return stepped
}

function maintainVitals(
  driver: BotDriver,
  st: RunState,
  endFrame: number,
  minHpPct = 58,
  minMana = 35,
  preferHealOverRejuv = false,
): void {
  if (driver.frame >= endFrame || isDead(driver)) return
  const plr = driver.observePlayer()
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return

  if (preferHealOverRejuv && plr.hp * 100 >= plr.maxHp * 35) {
    driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 25, maxEndFrame: endFrame })
    sampleMonsters(driver, st)
    const mid = driver.observePlayer()
    if (mid.hp * 100 >= mid.maxHp * minHpPct && mid.mana >= minMana) return
  }

  const items = readPlayerInventoryItems(driver.adapter)
  if (needHp) {
    const invRejuv = items
      .filter((it) => it.isInventory && REJUV_CODES.has(it.code))
      .sort((a, b) => (a.code === 'rvl' ? 0 : 1) - (b.code === 'rvl' ? 0 : 1) || a.unitId - b.unitId)[0]
    if (invRejuv !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(invRejuv.unitId, plr.x, plr.y))
      stepAndSample(driver, 2, st)
      return
    }
  }

  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 30, maxEndFrame: endFrame })
  sampleMonsters(driver, st)
  if (driver.frame >= endFrame) return

  const after = driver.observePlayer()
  if (after.maxHp > 0 && after.hp * 100 < after.maxHp * minHpPct) {
    const invHp = items.find((it) => it.isInventory && HEAL_CODES.has(it.code))
    if (invHp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(invHp.unitId, after.x, after.y))
      stepAndSample(driver, 2, st)
    }
  }
  if (after.mana < minMana && driver.frame < endFrame) {
    const invMp = items.find((it) => it.isInventory && MANA_CODES.has(it.code))
    if (invMp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(invMp.unitId, after.x, after.y))
      stepAndSample(driver, 2, st)
    }
  }
}

function findRoomAt(rooms: readonly ObservedRoom2[], x: number, y: number): ObservedRoom2 | undefined {
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i]!
    if (x >= r.subX && y >= r.subY && x < r.subX + r.subW && y < r.subY + r.subH) return r
  }
  return undefined
}

function canCastTeleport(driver: BotDriver): boolean {
  const p = driver.observePlayer()
  return p.mana >= 26 && p.learnedSkills.some((s) => s.skillId === SKILL_TELEPORT && s.level > 0)
}

function castTeleportTo(
  driver: BotDriver,
  levelId: number,
  dest: ObservedPoint,
  st: RunState,
  endFrame: number,
): boolean {
  const p = driver.observePlayer()
  if (!canCastTeleport(driver) || driver.frame + 4 > endFrame || isDead(driver)) return false
  if (p.rightSkillId !== SKILL_TELEPORT) {
    driver.selectSkill('right', SKILL_TELEPORT)
    sampleMonsters(driver, st)
  }
  driver.sendC2S(encodeRightSkillOnLocation(dest.x, dest.y))
  const moved = (): boolean => {
    const q = driver.observePlayer()
    return q.areaId !== levelId || chebyshevDist(q.x, q.y, p.x, p.y) > 2
  }
  stepAndSample(driver, Math.min(14, Math.max(0, endFrame - driver.frame)), st, moved)
  return moved()
}

function findBestTeleportHop(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  hopRange = 22,
  visitedBuckets?: ReadonlySet<string>,
): ObservedPoint | null {
  const p = driver.observePlayer()
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const hostiles = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
  )
  const curLinear = Math.sqrt(distSq(p.x, p.y, target.x, target.y))
  const maxLinear = Math.max(0, curLinear - 4)
  const maxD = maxLinear * maxLinear

  for (const minCrowd of [4, 0]) {
    let best: ObservedPoint | null = null
    let bestScore = Number.MAX_SAFE_INTEGER
    for (let dy = -hopRange; dy <= hopRange; dy += 2) {
      for (let dx = -hopRange; dx <= hopRange; dx += 2) {
        if (dx * dx + dy * dy > hopRange * hopRange) continue
        const x = p.x + dx
        const y = p.y + dy
        const d = distSq(x, y, target.x, target.y)
        if (d > maxD || d >= bestScore) continue
        if (visitedBuckets !== undefined && visitedBuckets.has(bucketKey(x, y, 12))) continue
        const mask = grid.getMask(x, y)
        if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        if (rooms2.length > 0 && findRoomAt(rooms2, x, y) === undefined) continue
        if (minCrowd > 0) {
          let crowded = false
          for (let i = 0; i < hostiles.length; i++) {
            const h = hostiles[i]!
            if (distSq(x, y, h.x, h.y) < minCrowd * minCrowd) {
              crowded = true
              break
            }
          }
          if (crowded) continue
        }
        bestScore = d
        best = { x, y }
      }
    }
    if (best !== null) return best
  }
  return null
}

function teleportOrWalkToward(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint,
  st: RunState,
  opts: {
    readonly arrivalRadius?: number
    readonly maxFrames: number
    readonly stopWhen?: () => boolean
  },
): boolean {
  const arrival = opts.arrivalRadius ?? 8
  const endFrame = Math.min(driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2, driver.frame + opts.maxFrames)
  const visitedBuckets = new Set<string>()
  let stuckCount = 0

  while (driver.frame < endFrame && !isDone(st) && !isDead(driver)) {
    if (driver.currentAreaId !== levelId) return false
    if (opts.stopWhen !== undefined && opts.stopWhen()) return true
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, target.x, target.y) <= arrival) return true

    maintainVitals(driver, st, endFrame, 58, 30, true)
    if (driver.frame >= endFrame || isDone(st) || isDead(driver)) break
    if (opts.stopWhen !== undefined && opts.stopWhen()) return true

    const cur = driver.observePlayer()
    visitedBuckets.add(bucketKey(cur.x, cur.y, 12))

    let moved = false
    if (canCastTeleport(driver)) {
      const hop =
        findBestTeleportHop(driver, levelId, target, 22, visitedBuckets) ??
        findBestTeleportHop(driver, levelId, target, 22)
      if (hop !== null) {
        moved = castTeleportTo(driver, levelId, hop, st, endFrame)
      }
    }
    if (!moved) {
      // Pick closest loaded walkable point toward target and walk briefly
      const beforeX = cur.x
      const beforeY = cur.y
      const walkCap = Math.min(40, Math.max(0, endFrame - driver.frame))
      if (walkCap <= 0) break
      driver.walkTo(target.x, target.y, {
        arrivalRadius: arrival,
        maxFrames: walkCap,
        allowedLevelIds: new Set([levelId]),
        engageBlockingMonsters: false,
        stopWhen: () => {
          sampleMonsters(driver, st)
          return isDone(st) || isDead(driver) || (opts.stopWhen !== undefined && opts.stopWhen())
        },
      })
      const after = driver.observePlayer()
      moved = chebyshevDist(beforeX, beforeY, after.x, after.y) > 2
      if (!moved) {
        stuckCount++
        // Wait for mana if low or try lateral teleport hop
        if (!canCastTeleport(driver)) {
          stepAndSample(driver, Math.min(24, endFrame - driver.frame), st, opts.stopWhen)
        } else {
          // Lateral hop to escape dead-end wall
          const grid = readLoadedCollisionGrid(driver.adapter)
          const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
          const angle = (stuckCount * 1.37) % (Math.PI * 2)
          let hopped = false
          for (const dist of [18, 12, 8]) {
            const lx = Math.round(after.x + Math.cos(angle) * dist)
            const ly = Math.round(after.y + Math.sin(angle) * dist)
            const mask = grid.getMask(lx, ly)
            if (mask !== null && (mask & PLAYER_MOVE_COLLIDE_MASK_113C) === 0 && (rooms2.length === 0 || findRoomAt(rooms2, lx, ly) !== undefined)) {
              hopped = castTeleportTo(driver, levelId, { x: lx, y: ly }, st, endFrame)
              if (hopped) break
            }
          }
          if (!hopped) {
            if (stuckCount >= 8) break
            stepAndSample(driver, 4, st, opts.stopWhen)
          }
        }
      } else {
        stuckCount = 0
      }
    } else {
      stuckCount = 0
    }
  }

  const pf = driver.observePlayer()
  return (
    (opts.stopWhen !== undefined && opts.stopWhen()) ||
    (pf.areaId === levelId && chebyshevDist(pf.x, pf.y, target.x, target.y) <= arrival)
  )
}

function jumpFromTownWaypoint(driver: BotDriver, destLevel: number, st: RunState, maxFrames = 450): boolean {
  const endFrame = Math.min(driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2, driver.frame + maxFrames)
  const town = driver.currentAreaId
  const hasLoadedWp = (): boolean =>
    readActiveUnits(driver.adapter).objects.some((o) => o.isWaypoint && o.levelId === town)

  if (!hasLoadedWp()) {
    let wpHint: ObservedPoint | null = null
    if (town === 40) {
      const l40 = readActLevels(driver.adapter).find((l) => l.levelId === 40)
      if (l40 !== undefined) {
        wpHint = { x: l40.subX + LUT_GHOLEIN_WP_OFF_X, y: l40.subY + LUT_GHOLEIN_WP_OFF_Y }
      }
    } else if (town === 75) {
      wpHint = KURAST_DOCKS_WP_POS
    }
    if (wpHint !== null) {
      driver.walkTo(wpHint.x, wpHint.y, {
        arrivalRadius: 5,
        maxFrames: Math.max(0, endFrame - driver.frame - 60),
        allowedLevelIds: new Set([town]),
        engageBlockingMonsters: false,
        stopWhen: () => {
          const wp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === town)
          if (wp === undefined) return false
          const p = driver.observePlayer()
          return chebyshevDist(p.x, p.y, wp.x, wp.y) <= 10
        },
      })
    }
  }
  const ok = driver.useWaypoint(destLevel, { maxFrames: Math.max(0, endFrame - driver.frame) })
  stepAndSample(driver, 4, st)
  return ok && driver.currentAreaId === destLevel
}

function traverseWarp(driver: BotDriver, destLevel: number, st: RunState, maxFrames = 550): boolean {
  const curLvl = driver.currentAreaId
  if (curLvl === destLevel) return true
  const endFrame = Math.min(driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2, driver.frame + maxFrames)
  const room2s = readGeneratedLevelRooms(driver.adapter, curLvl)
  const warpRoom = room2s.find((r) => r.warps.some((w) => w.destLevelId === destLevel))
  if (warpRoom !== undefined) {
    const warpEntry = warpRoom.warps.find((w) => w.destLevelId === destLevel)
    const warpPreset =
      warpEntry !== undefined
        ? warpRoom.presets.find((p) => p.unitType === 5 && p.classId === warpEntry.warpId)
        : warpRoom.presets.find((p) => p.unitType === 5)
    const target: ObservedPoint =
      warpPreset !== undefined
        ? { x: warpPreset.x, y: warpPreset.y }
        : { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }

    teleportOrWalkToward(driver, curLvl, target, st, {
      arrivalRadius: 6,
      maxFrames: Math.max(0, endFrame - driver.frame - 80),
      stopWhen: () => {
        const w = readActiveUnits(driver.adapter).warps.find(
          (u) => u.levelId === curLvl && u.destLevelId === destLevel,
        )
        if (w === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, w.x, w.y) <= 8
      },
    })
  }
  const entered = driver.enterWarp({ destLevelId: destLevel }, { maxFrames: Math.max(0, endFrame - driver.frame) })
  stepAndSample(driver, 4, st)
  return entered && driver.currentAreaId === destLevel
}

function findSafeSpotAtRing(
  driver: BotDriver,
  levelId: number,
  center: ObservedPoint,
  minR: number,
  maxR: number,
  preferredPos?: ObservedPoint,
  avoidClassIds?: ReadonlySet<number>,
): ObservedPoint | null {
  const grid = readLoadedCollisionGrid(driver.adapter)
  const rooms2 = readGeneratedLevelRooms(driver.adapter, levelId)
  const p = driver.observePlayer()
  const hostiles = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && !m.isNpc,
  )
  let best: ObservedPoint | null = null
  let bestScore = Number.NEGATIVE_INFINITY
  const midR = (minR + maxR) * 0.5

  for (let dy = -maxR; dy <= maxR; dy += 2) {
    for (let dx = -maxR; dx <= maxR; dx += 2) {
      const r = Math.hypot(dx, dy)
      if (r < minR || r > maxR) continue
      const x = center.x + dx
      const y = center.y + dy
      if (Math.hypot(x - p.x, y - p.y) > 22) continue
      const mask = grid.getMask(x, y)
      if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
      if (rooms2.length > 0 && findRoomAt(rooms2, x, y) === undefined) continue
      let minHostileDist = 20
      for (let i = 0; i < hostiles.length; i++) {
        const h = hostiles[i]!
        const hd = Math.hypot(x - h.x, y - h.y)
        const weight = avoidClassIds !== undefined && avoidClassIds.has(h.classId) ? 0.7 : 1.0
        const eff = hd * weight
        if (eff < minHostileDist) minHostileDist = eff
      }
      let score = Math.min(minHostileDist, 12) * 3.0 - Math.abs(r - midR) * 0.6
      if (preferredPos !== undefined) {
        score -= Math.hypot(x - preferredPos.x, y - preferredPos.y) * 0.4
      }
      if (score > bestScore) {
        bestScore = score
        best = { x, y }
      }
    }
  }
  return best
}

function exploreUntilClassVisible(
  driver: BotDriver,
  levelId: number,
  targetClasses: ReadonlySet<number>,
  st: RunState,
  maxFrames: number,
  hintPos?: ObservedPoint,
): ObservedMonster | undefined {
  const findTarget = (): ObservedMonster | undefined => {
    const p = driver.observePlayer()
    const cands = readActiveUnits(driver.adapter).monsters.filter(
      (m) => m.levelId === levelId && !m.isDead && targetClasses.has(m.classId),
    )
    if (cands.length === 0) return undefined
    cands.sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)
    return cands[0]
  }

  const endFrame = Math.min(driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2, driver.frame + maxFrames)
  if (findTarget() !== undefined) return findTarget()

  if (hintPos !== undefined) {
    teleportOrWalkToward(driver, levelId, hintPos, st, {
      arrivalRadius: 10,
      maxFrames: Math.min(400, Math.max(0, endFrame - driver.frame)),
      stopWhen: () => findTarget() !== undefined,
    })
    if (findTarget() !== undefined) return findTarget()
  }

  const visitedRooms = new Set<number>()
  while (driver.frame < endFrame && !isDone(st) && !isDead(driver)) {
    const hit = findTarget()
    if (hit !== undefined) return hit
    const p = driver.observePlayer()
    const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
    const curRoom = findRoomAt(rooms, p.x, p.y)
    if (curRoom !== undefined) visitedRooms.add(curRoom.roomExPtr)
    const unvisited = rooms
      .filter((r) => !visitedRooms.has(r.roomExPtr) && !r.isPopulated)
      .sort((a, b) => {
        const da = distSq(p.x, p.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1))
        const db = distSq(p.x, p.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1))
        return da - db
      })
    const nextRoom = unvisited[0] ?? rooms.find((r) => !visitedRooms.has(r.roomExPtr))
    if (nextRoom === undefined) break
    visitedRooms.add(nextRoom.roomExPtr)
    const goal = { x: nextRoom.subX + (nextRoom.subW >> 1), y: nextRoom.subY + (nextRoom.subH >> 1) }
    teleportOrWalkToward(driver, levelId, goal, st, {
      arrivalRadius: 12,
      maxFrames: Math.min(120, Math.max(0, endFrame - driver.frame)),
      stopWhen: () => findTarget() !== undefined,
    })
  }
  return findTarget()
}

function runMaggotHatchCell(driver: BotDriver, spec: MonstersACellSpec, st: RunState): void {
  const targetLevel = spec.warpChain.length > 0 ? spec.warpChain[spec.warpChain.length - 1]! : spec.wpLevel
  const parentSet = new Set(spec.parentClassIds)
  const eggSet = new Set(spec.intermediateClassIds)
  const bothSet = new Set([...spec.parentClassIds, ...spec.intermediateClassIds])

  const found = exploreUntilClassVisible(driver, targetLevel, bothSet, st, 700, spec.hintPos)
  if (found === undefined) {
    st.notes.push(`parent-not-found-in-L${String(targetLevel)}`)
    return
  }
  st.notes.push(`found-cid=${String(found.classId)}@f${String(driver.frame)}`)

  const endFrame = driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2
  let lastHopFrame = -100
  let eggSeenLogged = false
  while (driver.frame < endFrame && !isDone(st) && !isDead(driver)) {
    maintainVitals(driver, st, endFrame, 60, 28, spec.difficulty === 0)
    if (isDone(st) || isDead(driver)) break

    const p = driver.observePlayer()
    const mons = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === targetLevel && !m.isDead)
    const eggs = mons.filter((m) => eggSet.has(m.classId))
    const parents = mons.filter((m) => parentSet.has(m.classId))

    if (eggs.length > 0 && !eggSeenLogged) {
      eggSeenLogged = true
      st.notes.push(`egg-live=${String(eggs[0]!.classId)}@f${String(driver.frame)}`)
    }

    // Prefer staying within activation distance of a live egg if one exists, otherwise near a live SandMaggot!
    const anchors = eggs.length > 0 ? eggs : parents
    if (anchors.length === 0) {
      exploreUntilClassVisible(driver, targetLevel, bothSet, st, 200)
      continue
    }
    anchors.sort((a, b) => distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId)
    const anchor = anchors[0]!
    const dAnchor = Math.hypot(p.x - anchor.x, p.y - anchor.y)

    // Check if crowded by non-egg hostiles in melee
    const nearThreat = mons.find(
      (m) => m.isHostile && !m.isNpc && !eggSet.has(m.classId) && Math.hypot(p.x - m.x, p.y - m.y) <= 4.5,
    )
    const wantMinR = eggs.length > 0 ? 7 : 6
    const wantMaxR = eggs.length > 0 ? 14 : 11

    if (dAnchor > wantMaxR + 3) {
      teleportOrWalkToward(driver, targetLevel, { x: anchor.x, y: anchor.y }, st, {
        arrivalRadius: wantMaxR - 1,
        maxFrames: 60,
        stopWhen: () => {
          const q = driver.observePlayer()
          return Math.hypot(q.x - anchor.x, q.y - anchor.y) <= wantMaxR
        },
      })
      lastHopFrame = driver.frame
    } else if ((nearThreat !== undefined || dAnchor < wantMinR - 1) && driver.frame - lastHopFrame >= 24 && canCastTeleport(driver)) {
      // Hop safely around the anchor without killing it!
      const spot = findSafeSpotAtRing(driver, targetLevel, { x: anchor.x, y: anchor.y }, wantMinR, wantMaxR)
      if (spot !== null && Math.hypot(spot.x - p.x, spot.y - p.y) >= 4) {
        castTeleportTo(driver, targetLevel, spot, st, endFrame)
        lastHopFrame = driver.frame
      } else {
        stepAndSample(driver, 8, st)
      }
    } else {
      stepAndSample(driver, 8, st)
    }
  }
}

function runOverseerWhipCell(driver: BotDriver, spec: MonstersACellSpec, st: RunState): void {
  const targetLevel = spec.wpLevel
  const overseerSet = new Set(spec.parentClassIds)
  const minionSet = new Set(spec.intermediateClassIds)

  const found = exploreUntilClassVisible(driver, targetLevel, overseerSet, st, 500, spec.hintPos)
  if (found === undefined) {
    st.notes.push(`overseer-not-found-in-L${String(targetLevel)}`)
    return
  }
  st.notes.push(`found-overseer=${String(found.classId)}@f${String(driver.frame)}`)

  const endFrame = driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2
  let lastHopFrame = -100
  let sideToggle = 1
  while (driver.frame < endFrame && !isDone(st) && !isDead(driver)) {
    maintainVitals(driver, st, endFrame, 60, 28, false)
    if (isDone(st) || isDead(driver)) break

    const p = driver.observePlayer()
    const mons = readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === targetLevel && !m.isDead)
    const overseers = mons.filter((m) => overseerSet.has(m.classId))
    const minions = mons.filter((m) => minionSet.has(m.classId))
    if (overseers.length === 0) {
      exploreUntilClassVisible(driver, targetLevel, overseerSet, st, 200)
      continue
    }
    // Prefer an overseer that has a live minion5 nearby!
    overseers.sort((a, b) => {
      const aHas = minions.some((mn) => distSq(a.x, a.y, mn.x, mn.y) <= 25 * 25) ? 0 : 1
      const bHas = minions.some((mn) => distSq(b.x, b.y, mn.x, mn.y) <= 25 * 25) ? 0 : 1
      return aHas - bHas || distSq(p.x, p.y, a.x, a.y) - distSq(p.x, p.y, b.x, b.y) || a.unitId - b.unitId
    })
    const ov = overseers[0]!
    const dOv = Math.hypot(p.x - ov.x, p.y - ov.y)
    const nearMinions = minions.filter((mn) => distSq(ov.x, ov.y, mn.x, mn.y) <= 19 * 19)
    const closeThreat = mons.find((m) => m.isHostile && !m.isNpc && Math.hypot(p.x - m.x, p.y - m.y) <= 4.5)

    // Keep player 9..15 subtiles from Overseer (out of melee range so AI hits whip branch 0x6FC37F60!).
    // If minions chased us away from Overseer or crowd us in melee, teleport across Overseer so minions funnel back!
    if (dOv > 17) {
      teleportOrWalkToward(driver, targetLevel, { x: ov.x, y: ov.y }, st, {
        arrivalRadius: 12,
        maxFrames: 60,
        stopWhen: () => {
          const q = driver.observePlayer()
          return Math.hypot(q.x - ov.x, q.y - ov.y) <= 13
        },
      })
      lastHopFrame = driver.frame
    } else if (
      (dOv < 7 || closeThreat !== undefined || (nearMinions.length === 0 && minions.length > 0)) &&
      driver.frame - lastHopFrame >= 24 &&
      canCastTeleport(driver)
    ) {
      // Aim opposite our current offset from Overseer so chasing minions run right past Overseer
      const dx = p.x - ov.x
      const dy = p.y - ov.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const pref: ObservedPoint = {
        x: Math.round(ov.x - (dx / len) * 12 + (-dy / len) * 3 * sideToggle),
        y: Math.round(ov.y - (dy / len) * 12 + (dx / len) * 3 * sideToggle),
      }
      sideToggle = -sideToggle
      const spot = findSafeSpotAtRing(driver, targetLevel, { x: ov.x, y: ov.y }, 9, 15, pref)
      if (spot !== null) {
        castTeleportTo(driver, targetLevel, spot, st, endFrame)
        lastHopFrame = driver.frame
      } else {
        stepAndSample(driver, 8, st)
      }
    } else {
      stepAndSample(driver, 8, st)
    }
  }
}

function readMonsterResist(driver: BotDriver, unitId: number, statId: number): number {
  const { m, pGame } = extractReadOnlyKernelView(driver.adapter)
  if (pGame === 0) return 0
  const bucket = unitId & 0x7f
  let pMon = m.u32((pGame + 0x1320 + bucket * 4) >>> 0) >>> 0
  while (pMon !== 0) {
    if ((m.u32((pMon + 0x0c) >>> 0) >>> 0) === (unitId >>> 0)) {
      return readUnitStat(m, pMon, statId)
    }
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function castSkillOnTarget(
  driver: BotDriver,
  skillId: number,
  target: ObservedMonster,
  st: RunState,
  endFrame: number,
  waitFrames: number,
): void {
  const p = driver.observePlayer()
  if (driver.frame + 2 >= endFrame || isDead(driver)) return
  if (p.rightSkillId !== skillId) {
    driver.selectSkill('right', skillId)
    sampleMonsters(driver, st)
  }
  if (skillId === SKILL_STATIC_FIELD) {
    driver.sendC2S(encodeRightSkillOnLocation(p.x, p.y))
  } else {
    driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
  }
  stepAndSample(driver, waitFrames, st)
}

function refillAtMalahInL131(driver: BotDriver, st: RunState, endFrame: number): boolean {
  const inv = readPlayerInventoryItems(driver.adapter)
  const tbk = inv.find((it) => it.isInventory && (it.code === 'tbk' || it.code === 'tsc'))
  if (tbk === undefined || driver.frame + 300 >= endFrame) return false
  const p = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p.x, p.y))
  stepAndSample(driver, 20, st, () =>
    readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 131 && o.classId === 59 && o.portalDestLevelId === 109),
  )
  const tp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.levelId === 131 && o.classId === 59,
  )
  if (tp === undefined) return false
  const toTown = useRedOrSpecialPortal(driver, 59, 109, { maxFrames: 120, interactAttempts: 3 })
  if (!toTown.ok || driver.currentAreaId !== 109) return false
  driver.walkTo(HARROGATH_MALAH_POS.x, HARROGATH_MALAH_POS.y, {
    arrivalRadius: 6,
    maxFrames: 140,
    allowedLevelIds: new Set([109]),
    engageBlockingMonsters: false,
  })
  interactWithNpcService(driver, MALAH_CLASS, { maxFrames: 120 })
  const backTp = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 109 && o.classId === 59)
  if (backTp !== undefined) {
    driver.walkTo(backTp.x, backTp.y, {
      arrivalRadius: 4,
      maxFrames: 140,
      allowedLevelIds: new Set([109]),
      engageBlockingMonsters: false,
    })
  }
  const back = useRedOrSpecialPortal(driver, 59, 131, { maxFrames: 120, interactAttempts: 3 })
  stepAndSample(driver, 4, st)
  return back.ok && driver.observePlayer().areaId === 131
}

function readBaalThroneWaveIdx(driver: BotDriver, unitId: number): number {
  const { m, pGame } = extractReadOnlyKernelView(driver.adapter)
  if (pGame === 0) return -1
  let pMon = m.u32((pGame + 0x1320 + (unitId & 0x7f) * 4) >>> 0) >>> 0
  while (pMon !== 0) {
    if ((m.u32((pMon + 0x0c) >>> 0) >>> 0) === (unitId >>> 0)) {
      const pMonData = m.u32((pMon + 0x14) >>> 0) >>> 0
      const pAiGen = pMonData !== 0 ? m.u32((pMonData + 0x28) >>> 0) >>> 0 : 0
      return pAiGen !== 0 ? (m.u32((pAiGen + 0x14) >>> 0) | 0) : -1
    }
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  return -1
}

function runHellBaalTentaclesCell(driver: BotDriver, _spec: MonstersACellSpec, st: RunState): void {
  const endFrame = driver.maxFrames - TRAILING_FRAMES_AFTER_HIT - 2
  // 2-frame emergency full-rejuv checks during Hell Throne & Worldstone Chamber combat
  st.autoRejuvHpPct = 55
  st.autoRejuvMinMana = 38

  const countRvl = (): number =>
    readPlayerInventoryItems(driver.adapter).filter((i) => i.isInventory && i.code === 'rvl').length

  // Cast Frozen Armor for survivability in Hell Throne & Worldstone Chamber
  const pInit = driver.observePlayer()
  st.notes.push(`sorc-hp=${String(pInit.hp)}/${String(pInit.maxHp)}:mp=${String(pInit.mana)}/${String(pInit.maxMana)}:rvl=${String(countRvl())}`)
  if (pInit.learnedSkills.some((s) => s.skillId === SKILL_FROZEN_ARMOR && s.level > 0)) {
    driver.selectSkill('right', SKILL_FROZEN_ARMOR)
    driver.sendC2S(encodeRightSkillOnLocation(pInit.x, pInit.y))
    stepAndSample(driver, 9, st)
  }

  // Locate Baal Throne preset / anchor in L131 (canonical throne at ~(15090, 5011))
  const rooms131 = readGeneratedLevelRooms(driver.adapter, 131)
  let thronePos: ObservedPoint = { x: 15090, y: 5011 }
  for (const r of rooms131) {
    const bp = r.presets.find((pr) => pr.unitType === 2 && pr.classId === WORLDSTONE_PORTAL_OBJ)
    if (bp !== undefined) {
      thronePos = { x: bp.x, y: bp.y + 8 }
      break
    }
  }
  const standOff: ObservedPoint = { x: thronePos.x, y: thronePos.y + 32 }

  const findBaalThrone = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 131 && (m.classId === BAAL_THRONE_CLASS || m.classId === BAAL_THRONE_WALK_CLASS),
    )
  const findPortal563 = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 131 && o.classId === WORLDSTONE_PORTAL_OBJ)

  let sawBaalThrone = false
  const isPortalOpen = (): boolean => {
    const b = findBaalThrone()
    if (b !== undefined) {
      sawBaalThrone = true
      thronePos = { x: b.x, y: b.y }
      return false
    }
    return sawBaalThrone && findPortal563() !== undefined
  }

  // Teleport straight north to the Throne Room stand-off point
  teleportOrWalkToward(driver, 131, standOff, st, {
    arrivalRadius: 10,
    maxFrames: 450,
    stopWhen: () => {
      const b = findBaalThrone()
      if (b !== undefined) {
        sawBaalThrone = true
        thronePos = { x: b.x, y: b.y }
      }
      const p = driver.observePlayer()
      return Math.hypot(p.x - standOff.x, p.y - standOff.y) <= 12
    },
  })
  st.notes.push(`arrived-throne@f${String(driver.frame)}:saw543=${String(sawBaalThrone)}`)

  // Exact `MONAI_FindNearestFriendlyMonsterCallback_6FCD14B0`: alive hostiles with approxDist < 64.
  // Note: also check `approx < 65` margin for stragglers near the doorway!
  const isThroneBlocker = (m: ObservedMonster): boolean => {
    if (m.levelId !== 131 || m.isDead || m.isNpc || !m.isHostile || !m.isKillable) return false
    if (m.classId === BAAL_THRONE_CLASS || m.classId === BAAL_THRONE_WALK_CLASS) return false
    const dx = Math.abs(m.x - thronePos.x)
    const dy = Math.abs(m.y - thronePos.y)
    const approx = dx > dy ? dx + (dy >> 1) : dy + (dx >> 1)
    return approx < 65
  }

  // Revivers (Fallen Shamans 58..62, Greater Mummies 101..105, guest Unravelers 690..696) MUST die first!
  const isReviver = (cid: number): boolean =>
    (cid >= 58 && cid <= 62) || (cid >= 101 && cid <= 105) || (cid >= 690 && cid <= 696)
  // Kill all killable mobs cleanly inside the central Throne hall (avoid luring killable packs
  // south where they wake extra entrance rooms and wander back into later waves). Only lure
  // monsters that are genuinely dual Cold+Fire immune (e.g. a rare CI+FI SuperUnique roll).
  const isDualImmune = (m: ObservedMonster): boolean =>
    readMonsterResist(driver, m.unitId, 43) >= 100 && readMonsterResist(driver, m.unitId, 39) >= 100

  // Hydra summons (351..353) fired by Wave 3 Council (557) — dodge them while kiting!
  const isHydra = (cid: number): boolean => cid === 351 || cid === 352 || cid === 353

  let lastOrbFrame = -100
  let lastHopFrame = -100
  let lastMalahFrame = -1000
  let lastWaveLogged = -1
  let lastSnapFrame = -1000
  let lureTimer = 0
  const staticCastsByUnit = new Map<number, number>()
  const waveLoopStart = driver.frame
  const waveBosses = new Set([62, 105, 557, 558, 571])
  const seenWaves = new Set<number>()

  const isLureStillNear = (m: ObservedMonster): boolean => {
    if (!isThroneBlocker(m)) {
      if (m.levelId !== 131 || m.isDead || m.isNpc || !m.isHostile || !m.isKillable) return false
      if (m.classId === BAAL_THRONE_CLASS || m.classId === BAAL_THRONE_WALK_CLASS) return false
      return m.y < thronePos.y + 84
    }
    return true
  }

  while (!isPortalOpen() && driver.frame < endFrame - 1200 && !isDead(driver)) {
    const iterStartFrame = driver.frame
    if (driver.currentAreaId !== 131) {
      st.notes.push(`left-l131@f${String(driver.frame)}:at=L${String(driver.currentAreaId)}`)
      break
    }
    const b = findBaalThrone()
    if (b !== undefined) {
      if (b.classId === BAAL_THRONE_WALK_CLASS) {
        if (lastWaveLogged !== 99) {
          lastWaveLogged = 99
          const msg = `baal559-walk@f${String(driver.frame)}:rvl=${String(countRvl())}`
          st.notes.push(msg)
          console.log(`    [baal-prog] ${msg}`)
        }
        const p = driver.observePlayer()
        if (Math.hypot(p.x - b.x, p.y - b.y) > 16) {
          teleportOrWalkToward(driver, 131, { x: b.x, y: b.y + 10 }, st, {
            arrivalRadius: 12,
            maxFrames: 100,
            stopWhen: isPortalOpen,
          })
        } else {
          stepAndSample(driver, 12, st, isPortalOpen)
        }
        if (driver.frame === iterStartFrame) stepAndSample(driver, 4, st)
        continue
      }
      const wIdx = readBaalThroneWaveIdx(driver, b.unitId)
      if (wIdx !== lastWaveLogged && wIdx >= 0) {
        lastWaveLogged = wIdx
        lureTimer = 0
        const msg = `w${String(wIdx)}@f${String(driver.frame)}(rvl=${String(countRvl())},hp=${String(driver.observePlayer().hp)})`
        st.notes.push(msg)
        console.log(`    [baal-prog] ${msg}`)
      }
    }

    const mons = readActiveUnits(driver.adapter).monsters
    for (const m of mons) {
      if (m.levelId === 131 && waveBosses.has(m.classId)) seenWaves.add(m.classId)
    }
    const blockers = mons.filter(isThroneBlocker)
    const hazards = mons.filter((m) => m.levelId === 131 && !m.isDead && isHydra(m.classId))

    // Disable mana-triggered rvl while passively waiting between waves so mana regens for free
    st.autoRejuvMinMana = blockers.length > 0 ? 38 : 0

    // Keep HP/mana healthy; proactively TP to Malah when safe between waves (or emergency when rvl <= 2)
    const rvlCount = countRvl()
    if (driver.frame - st.lastRejuvFrame >= 3) {
      const preRvl = rvlCount
      maintainVitals(driver, st, endFrame, 56, blockers.length > 0 ? 40 : 0, false)
      if (countRvl() < preRvl) st.lastRejuvFrame = driver.frame
    }
    if (isDead(driver)) break
    const pNow = driver.observePlayer()
    if (driver.frame - lastSnapFrame >= 500) {
      lastSnapFrame = driver.frame
      const cnts = new Map<number, number>()
      for (const bl of blockers) cnts.set(bl.classId, (cnts.get(bl.classId) ?? 0) + 1)
      const diCnt = blockers.filter(isDualImmune).length
      const cs = [...cnts.entries()].map(([k, v]) => `${String(k)}x${String(v)}`).join(',')
      const msg = `snap@${String(driver.frame)}:hp=${String(pNow.hp)},mp=${String(pNow.mana)},rvl=${String(countRvl())},n=${String(blockers.length)}(di=${String(diCnt)})[${cs}]`
      st.notes.push(msg)
      console.log(`    [baal-prog] ${msg}`)
    }
    if (
      ((blockers.length === 0 && (pNow.hp * 100 < pNow.maxHp * 65 || pNow.mana < 200) && rvlCount <= 5) ||
        (rvlCount <= 1 && (pNow.hp * 100 < pNow.maxHp * 60 || pNow.mana < 60))) &&
      driver.frame - lastMalahFrame >= 300
    ) {
      lastMalahFrame = driver.frame
      if (blockers.length > 0 && canCastTeleport(driver)) {
        teleportOrWalkToward(driver, 131, { x: thronePos.x, y: thronePos.y + 92 }, st, { arrivalRadius: 8, maxFrames: 50 })
      }
      if (refillAtMalahInL131(driver, st, endFrame)) {
        lastMalahFrame = driver.frame
        const pm = driver.observePlayer()
        if (pm.learnedSkills.some((s) => s.skillId === SKILL_FROZEN_ARMOR && s.level > 0)) {
          driver.selectSkill('right', SKILL_FROZEN_ARMOR)
          driver.sendC2S(encodeRightSkillOnLocation(pm.x, pm.y))
          stepAndSample(driver, 9, st)
        }
        st.notes.push(`malah@f${String(driver.frame)}(rvl=${String(countRvl())})`)
      } else if (driver.currentAreaId !== 131) {
        st.notes.push(`malah-return-fail@f${String(driver.frame)}:at=L${String(driver.currentAreaId)}`)
        break
      }
      if (driver.frame === iterStartFrame) stepAndSample(driver, 4, st)
      continue
    }

    if (blockers.length === 0) {
      lureTimer = 0
      const stand = { x: thronePos.x, y: thronePos.y + 22 }
      if (Math.hypot(pNow.x - stand.x, pNow.y - stand.y) > 14) {
        teleportOrWalkToward(driver, 131, stand, st, {
          arrivalRadius: 10,
          maxFrames: 80,
          stopWhen: () => isPortalOpen() || readActiveUnits(driver.adapter).monsters.some(isThroneBlocker),
        })
      } else {
        stepAndSample(driver, 12, st, () => isPortalOpen() || readActiveUnits(driver.adapter).monsters.some(isThroneBlocker))
      }
      continue
    }

    // Only lure if ALL remaining blockers are dual Cold+Fire immune (cannot be damaged by FO or FB).
    // Note: Wave 5 (571) can occasionally roll Cold+Fire immune Lister; pull deep south past y+84.
    const allLureable = blockers.every(isDualImmune)
    if (allLureable && lureTimer < 450) {
      const northMost = [...blockers].sort((a, b2) => a.y - b2.y || a.unitId - b2.unitId)[0]!
      const lureY = northMost.y >= thronePos.y + 52 ? thronePos.y + 112 : Math.min(thronePos.y + 112, northMost.y + 20)
      const lureGoal: ObservedPoint = { x: thronePos.x, y: lureY }
      const nearestB = [...blockers].sort((a, b2) => distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b2.x, b2.y))[0]!
      const dNear = Math.hypot(pNow.x - nearestB.x, pNow.y - nearestB.y)
      if (Math.hypot(pNow.x - lureGoal.x, pNow.y - lureGoal.y) > 8 && driver.frame - lastHopFrame >= 10) {
        const before = driver.frame
        teleportOrWalkToward(driver, 131, lureGoal, st, {
          arrivalRadius: 6,
          maxFrames: 40,
          stopWhen: () => !readActiveUnits(driver.adapter).monsters.some(isLureStillNear),
        })
        lureTimer += driver.frame - before
        lastHopFrame = driver.frame
      } else if (dNear < 7 && driver.frame - lastHopFrame >= 10 && canCastTeleport(driver)) {
        const spot = findSafeSpotAtRing(driver, 131, { x: thronePos.x, y: lureY }, 7, 13)
        if (spot !== null) {
          castTeleportTo(driver, 131, spot, st, endFrame)
          lastHopFrame = driver.frame
          lureTimer += 10
        } else {
          lureTimer += stepAndSample(driver, 6, st)
        }
      } else {
        lureTimer += stepAndSample(driver, 8, st)
      }
      continue
    }

    // Priority target: 1) Revivers (62:fallenshaman5, 105:unraveler5), 2) Killable mobs (by nearest), 3) Dual-immunes last
    blockers.sort((a, b2) => {
      const aPrio = isDualImmune(a) ? 2 : isReviver(a.classId) ? 0 : 1
      const bPrio = isDualImmune(b2) ? 2 : isReviver(b2.classId) ? 0 : 1
      return aPrio - bPrio || distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b2.x, b2.y) || a.unitId - b2.unitId
    })
    const target = blockers[0]!
    const nearestThreat = [...blockers].sort(
      (a, b2) => distSq(pNow.x, pNow.y, a.x, a.y) - distSq(pNow.x, pNow.y, b2.x, b2.y),
    )[0]!
    const dTarget = Math.hypot(pNow.x - target.x, pNow.y - target.y)
    const dThreat = Math.hypot(pNow.x - nearestThreat.x, pNow.y - nearestThreat.y)
    const dHydra =
      hazards.length > 0 ? Math.min(...hazards.map((h) => Math.hypot(pNow.x - h.x, pNow.y - h.y))) : 99
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hasLos = hasClearLine(grid, pNow.x, pNow.y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)
    const coldRes = readMonsterResist(driver, target.unitId, 43)
    const fireRes = readMonsterResist(driver, target.unitId, 39)
    const ltngRes = readMonsterResist(driver, target.unitId, 41)

    // Reposition if crowded, near Council Hydras, blocked by pillar, or out of range — staying inside the central hall!
    if ((dThreat < 7.5 || dHydra < 8.5 || !hasLos || dTarget > 18) && driver.frame - lastHopFrame >= 10 && canCastTeleport(driver)) {
      const rooms = readGeneratedLevelRooms(driver.adapter, 131)
      let best: ObservedPoint | null = null
      let bestScore = Number.NEGATIVE_INFINITY
      for (let dy = -17; dy <= 17; dy += 2) {
        for (let dx = -17; dx <= 17; dx += 2) {
          const r = Math.hypot(dx, dy)
          if (r < 9 || r > 17) continue
          const x = target.x + dx
          const y = target.y + dy
          if (Math.hypot(x - pNow.x, y - pNow.y) > 22) continue
          const mask = grid.getMask(x, y)
          if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
          if (findRoomAt(rooms, x, y) === undefined) continue
          if (!hasClearLine(grid, x, y, target.x, target.y, MISSILE_LOS_COLLIDE_MASK_113C)) continue
          let minD = 22
          for (const bl of blockers) {
            const bd = Math.hypot(x - bl.x, y - bl.y)
            if (bd < minD) minD = bd
          }
          for (const hz of hazards) {
            const hd = Math.hypot(x - hz.x, y - hz.y) * 0.85
            if (hd < minD) minD = hd
          }
          // Gently prefer staying inside the central Throne hall without blocking safe retreats
          const outOfHall = Math.abs(x - thronePos.x) > 24 || y < thronePos.y + 4 || y > thronePos.y + 70 ? 6 : 0
          const score = Math.min(minD, 14) * 3.5 - Math.abs(r - 13) * 0.4 - outOfHall
          if (score > bestScore) {
            bestScore = score
            best = { x, y }
          }
        }
      }
      if (best !== null) {
        castTeleportTo(driver, 131, best, st, endFrame)
        lastHopFrame = driver.frame
        continue
      }
      if (dTarget > 18) {
        teleportOrWalkToward(driver, 131, { x: target.x, y: target.y }, st, {
          arrivalRadius: 12,
          maxFrames: 45,
          stopWhen: () => Math.hypot(driver.observePlayer().x - target.x, driver.observePlayer().y - target.y) <= 13,
        })
        lastHopFrame = driver.frame
        continue
      }
    }

    // Cast optimal Sorceress rotation (record Orb start frame so 25f delay + ~4f action = 29f cadence!)
    const sUsed = staticCastsByUnit.get(target.unitId) ?? 0
    if (
      sUsed < 3 &&
      dTarget <= 10.5 &&
      target.maxHp >= 3500 &&
      target.hp * 100 > target.maxHp * 56 &&
      ltngRes < 100 &&
      pNow.mana >= 12
    ) {
      staticCastsByUnit.set(target.unitId, sUsed + 1)
      castSkillOnTarget(driver, SKILL_STATIC_FIELD, target, st, endFrame, 9)
    } else if (coldRes < 100 && driver.frame - lastOrbFrame >= 29 && pNow.mana >= 38) {
      lastOrbFrame = driver.frame
      castSkillOnTarget(driver, SKILL_FROZEN_ORB, target, st, endFrame, 9)
    } else if (fireRes < 100 && pNow.mana >= 18) {
      castSkillOnTarget(driver, SKILL_FIRE_BALL, target, st, endFrame, 9)
    } else if (coldRes < 100 && pNow.mana >= 38) {
      stepAndSample(driver, Math.max(2, 29 - (driver.frame - lastOrbFrame)), st)
    } else {
      stepAndSample(driver, 8, st)
    }
  }

  const finalRem = readActiveUnits(driver.adapter).monsters.filter(isThroneBlocker).map((m) => m.classId)
  st.notes.push(
    `throne-done@f${String(driver.frame)}(dt=${String(driver.frame - waveLoopStart)},rvl=${String(countRvl())}):open=${String(isPortalOpen())}:waves=[${[...seenWaves].sort((a, b) => a - b).join(',')}]:rem=[${finalRem.slice(0, 8).join(',')}]`,
  )

  if (!isPortalOpen() || isDead(driver)) return

  // Enter Obj 563 -> L132 Worldstone Chamber!
  const portal = findPortal563()
  if (portal !== undefined) {
    teleportOrWalkToward(driver, 131, { x: portal.x, y: portal.y }, st, {
      arrivalRadius: 4,
      maxFrames: 180,
      stopWhen: () => {
        const p = driver.observePlayer()
        return p.areaId === 132 || chebyshevDist(p.x, p.y, portal.x, portal.y) <= 4
      },
    })
    useRedOrSpecialPortal(driver, WORLDSTONE_PORTAL_OBJ, 132, { maxFrames: 160, interactAttempts: 5 })
    stepAndSample(driver, 4, st)
  }
  if (driver.currentAreaId !== 132) {
    st.notes.push(`failed-enter-l132:at=L${String(driver.currentAreaId)}`)
    return
  }
  st.notes.push(`entered-l132@f${String(driver.frame)}(rvl=${String(countRvl())})`)
  console.log(`    [baal-prog] entered-l132@f${String(driver.frame)}(rvl=${String(countRvl())})`)

  // Teleport north across Worldstone bridge toward 544:baalcrab (~(15135, 5920))
  const findBaalCrab = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 132 && !m.isDead && m.classId === BAAL_CRAB_CLASS)

  teleportOrWalkToward(driver, 132, { x: 15135, y: 5920 }, st, {
    arrivalRadius: 14,
    maxFrames: 250,
    stopWhen: () => {
      const b = findBaalCrab()
      if (b === undefined) return false
      const p = driver.observePlayer()
      return Math.hypot(p.x - b.x, p.y - b.y) <= 18
    },
  })

  // Hover/kite at mid-range (11..18 subtiles, clear LOS) from 544:baalcrab until BOTH 564 AND 565 spawn!
  // Note: D2Common.#10751 is rolled ONCE per cast, so we must wait for >= 2 casts covering rand(2)=0 and rand(2)=1.
  st.autoRejuvHpPct = 55
  st.autoRejuvMinMana = 38
  let lastBaalHop = -100
  let lastL132Snap = -1000
  let baalSide = 1
  while (driver.frame < endFrame && !isDone(st) && !isDead(driver)) {
    const l132Start = driver.frame
    if (driver.currentAreaId !== 132) break
    if (driver.frame - st.lastRejuvFrame >= 3) {
      maintainVitals(driver, st, endFrame, 55, 38, false)
    }
    if (isDone(st) || isDead(driver)) break
    const baal = findBaalCrab()
    if (driver.frame - lastL132Snap >= 150) {
      lastL132Snap = driver.frame
      const m132 = [...new Set(readActiveUnits(driver.adapter).monsters.filter((m) => m.levelId === 132).map((m) => m.classId))].sort((a, b2) => a - b2)
      console.log(`    [baal-prog] l132@${String(driver.frame)} rvl=${String(countRvl())} baal=${baal ? `${String(baal.x)},${String(baal.y)}` : 'none'} m132=[${m132.join(',')}]`)
    }
    if (baal === undefined) {
      stepAndSample(driver, 8, st)
      continue
    }
    const p = driver.observePlayer()
    const d = Math.hypot(p.x - baal.x, p.y - baal.y)
    const grid132 = readLoadedCollisionGrid(driver.adapter)
    const hasLosBaal = hasClearLine(grid132, p.x, p.y, baal.x, baal.y, MISSILE_LOS_COLLIDE_MASK_113C)
    const closeThreat = readActiveUnits(driver.adapter).monsters.find(
      (m) => m.levelId === 132 && !m.isDead && m.isHostile && Math.hypot(p.x - m.x, p.y - m.y) <= 6,
    )
    if (d > 20) {
      teleportOrWalkToward(driver, 132, { x: baal.x, y: baal.y }, st, {
        arrivalRadius: 14,
        maxFrames: 60,
        stopWhen: () => {
          const q = driver.observePlayer()
          return Math.hypot(q.x - baal.x, q.y - baal.y) <= 15
        },
      })
      lastBaalHop = driver.frame
    } else if (
      (d < 10 || !hasLosBaal || closeThreat !== undefined || driver.frame - lastBaalHop >= 34) &&
      driver.frame - lastBaalHop >= 14 &&
      canCastTeleport(driver)
    ) {
      const dx = p.x - baal.x
      const dy = p.y - baal.y
      const len = Math.max(1, Math.hypot(dx, dy))
      const pref: ObservedPoint = {
        x: Math.round(baal.x + (-dy / len) * 14 * baalSide),
        y: Math.round(baal.y + (dx / len) * 14 * baalSide),
      }
      baalSide = -baalSide
      const spot = findSafeSpotAtRing(driver, 132, { x: baal.x, y: baal.y }, 11, 17, pref)
      if (spot !== null) {
        castTeleportTo(driver, 132, spot, st, endFrame)
        lastBaalHop = driver.frame
      } else {
        stepAndSample(driver, 6, st)
      }
    } else {
      stepAndSample(driver, 6, st)
    }
    if (driver.frame === l132Start) stepAndSample(driver, 4, st)
  }
}

function recordBundleOnTs(
  spec: MonstersACellSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): {
  readonly bundle: PlayRecordingBundle113c
  readonly state: RunState
  readonly dead: boolean
  readonly finalHp: string
  readonly finalArea: number
} {
  const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, spec.savePath)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: spec.seed,
    difficulty: spec.difficulty,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: spec.maxFrames,
  })
  const st = createRunState(spec.expectedMonsters)
  stepAndSample(driver, 5, st)

  if (spec.unlockTeleport) {
    // Spend 2 existing skill points on Telekinesis (43) -> Teleport (54)
    driver.sendC2S(encodeSpendSkillPoint(SKILL_TELEKINESIS))
    stepAndSample(driver, 2, st)
    driver.sendC2S(encodeSpendSkillPoint(SKILL_TELEPORT))
    stepAndSample(driver, 2, st)
  }

  let reachedTarget = false
  if (spec.kind === 'hell-baal-tentacles') {
    // Equip inventory unique jewelry (Mara's amu -> bodyLoc 2, Dwarf Star / Wisp rin -> bodyLoc 6, 7) via pure C2S
    const invJewelry = readPlayerInventoryItems(driver.adapter).filter((i) => i.isInventory && (i.code === 'amu' || i.code === 'rin'))
    const ringLocs = [6, 7]
    let ringIdx = 0
    let eqCnt = 0
    for (const jw of invJewelry) {
      const loc = jw.code === 'amu' ? 2 : ringLocs[ringIdx++]
      if (loc === undefined) continue
      driver.sendC2S(encodePickupInventoryToCursor(jw.unitId))
      stepAndSample(driver, 2, st)
      driver.sendC2S(encodeC2sEquipCursorItem(jw.unitId, loc))
      stepAndSample(driver, 2, st)
      eqCnt++
    }
    if (eqCnt > 0) st.notes.push(`eq-jewelry=${String(eqCnt)}`)

    // Reuse the battle-tested K9 Act 5 teleport navigator to rush L109 -> L129 -> L130 -> L131 cleanly!
    const pool = extractAct5GuestMonsterPool()
    runAct5GuestSweepGoal(
      driver,
      {
        cellId: spec.cellId,
        group: 'K9-A5NMH',
        title: spec.title,
        difficulty: spec.difficulty === 1 ? 1 : 2,
        seed: spec.seed,
        prereqSave: spec.savePath,
        goal: 'sweep-act5-guests',
        targetLevels: [131],
        expectedMonsters: [BAAL_THRONE_CLASS],
        expectedSkills: [SKILL_TELEPORT],
        maxFrames: 700,
        params: {
          startWaypointAreaId: spec.wpLevel,
          clearRoomsPerLevel: 1,
          primarySkillId: SKILL_FROZEN_ORB,
          secondarySkillId: SKILL_FIRE_BALL,
          minCombatFrames: 0,
        },
      },
      pool,
    )
    sampleMonsters(driver, st)
    reachedTarget = driver.currentAreaId === 131
    st.notes.push(reachedTarget ? `l131-ok@f${String(driver.frame)}` : `l131-fail:at=L${String(driver.currentAreaId)}`)
  } else {
    const jumped = jumpFromTownWaypoint(driver, spec.wpLevel, st, 450)
    if (!jumped) {
      st.notes.push(`wp-fail:L${String(spec.wpLevel)}:at=L${String(driver.currentAreaId)}`)
    } else {
      st.notes.push(`wp-ok:L${String(spec.wpLevel)}@f${String(driver.frame)}`)
      let chainOk = true
      for (const nextLvl of spec.warpChain) {
        if (!traverseWarp(driver, nextLvl, st, 600)) {
          st.notes.push(`warp-fail:L${String(nextLvl)}:at=L${String(driver.currentAreaId)}`)
          chainOk = false
          break
        }
        st.notes.push(`warp-ok:L${String(nextLvl)}@f${String(driver.frame)}`)
      }
      reachedTarget = chainOk
    }
  }
  if (reachedTarget && !isDone(st) && !isDead(driver)) {
    if (spec.kind === 'maggot-hatch') {
      runMaggotHatchCell(driver, spec, st)
    } else if (spec.kind === 'overseer-whip') {
      runOverseerWhipCell(driver, spec, st)
    } else {
      runHellBaalTentaclesCell(driver, spec, st)
    }
  }

  // Compact settle window after all target class IDs appear
  if (st.allFoundAtFrame !== null) {
    const tail = Math.min(TRAILING_FRAMES_AFTER_HIT, Math.max(0, driver.maxFrames - 1 - driver.frame))
    if (tail > 0) {
      driver.stepFrames(tail)
      sampleMonsters(driver, st)
    }
  }

  const pf = driver.observePlayer()
  const exported = driver.finishAndExport(spec.cellId, {
    description: spec.title,
  })
  return {
    bundle: exported.bundle,
    state: st,
    dead: isDead(driver),
    finalHp: `${String(pf.hp)}/${String(pf.maxHp)}`,
    finalArea: pf.areaId,
  }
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
      res({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

async function runWineOracle(
  spec: MonstersACellSpec,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `t2a-${spec.cellId}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })

  const d2sPath = join(cellScratch, `${spec.cellId}.d2s`)
  const scenarioPath = join(cellScratch, `${spec.cellId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${spec.cellId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`

  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    writeFileSync(
      scenarioPath,
      `${JSON.stringify(buildOracleScenarioJson(bundle, spec.cellId, d2sPath), null, 2)}\n`,
      'utf8',
    )
    const childEnv: NodeJS.ProcessEnv = { ...process.env, TMPDIR: pfxTmpDir }
    delete childEnv.ORACLE_PREFIX
    delete childEnv.ORACLE_DISPLAY
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, childEnv)
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-800)
      throw new Error(`Headless Wine oracle failed for ${spec.cellId} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    return { oracleText: rawBytes.toString('utf8'), gzBytes }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function inspectTraceF3Monsters(oracleText: string): Map<number, number> {
  const firstSeen = new Map<number, number>()
  const lines = oracleText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (ln.length === 0) continue
    let row: { frame?: number; t1?: unknown }
    try {
      row = JSON.parse(ln) as { frame?: number; t1?: unknown }
    } catch {
      continue
    }
    if (typeof row.frame !== 'number' || row.frame < 3 || !Array.isArray(row.t1)) continue
    for (let j = 0; j < row.t1.length; j++) {
      const m = row.t1[j]
      if (Array.isArray(m) && m.length > 1 && typeof m[1] === 'number') {
        const cid = m[1] | 0
        if (!firstSeen.has(cid)) firstSeen.set(cid, row.frame)
      }
    }
  }
  return firstSeen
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
  const reset = new Set(opts.resetCells)
  let selected = filter.size > 0 ? MONSTERS_A_CELLS.filter((c) => filter.has(c.cellId)) : [...MONSTERS_A_CELLS]
  if (selected.length === 0) throw new Error('No Monsters-A cells matched --cells filter')

  if (opts.dryRunTs) {
    console.log(`${LOG} TS dry-run across ${String(selected.length)} cells...`)
    let missingCount = 0
    for (const spec of selected) {
      const t0 = Date.now()
      const { bundle, state, dead, finalHp, finalArea } = recordBundleOnTs(spec, resolveAreaBootstrap)
      const hits = spec.expectedMonsters.map((id) => `${String(id)}@${String(state.observed.get(id) ?? 'MISS')}`)
      const missing = spec.expectedMonsters.filter((id) => !state.observed.has(id))
      if (missing.length > 0) missingCount++
      const inter = spec.intermediateClassIds.map((id) => `${String(id)}@${String(state.observed.get(id) ?? '-')}`)
      const tag = missing.length === 0 ? 'OK' : 'MISS'
      console.log(
        `  [${tag}] ${spec.cellId} d=${String(spec.difficulty)} seed=0x${spec.seed.toString(16)} f=${String(bundle.scenario.frames)}/${String(spec.maxFrames)} in=${String(bundle.scenario.inputs.length)} hp=${finalHp} dead=${String(dead)} endL=${String(finalArea)} (${String(((Date.now() - t0) / 1000).toFixed(1))}s)` +
          `\n       targets=[${hits.join(', ')}] inter=[${inter.join(', ')}] notes=[${state.notes.join('; ')}]`,
      )
    }
    if (missingCount > 0) process.exitCode = 1
    return
  }

  const manifestBefore = readPlayRecordingManifest(opts.outDir)
  const byName = new Map(manifestBefore.recordings.map((e) => [e.name, e]))
  if (opts.resume) {
    selected = selected.filter((c) => {
      const e = byName.get(c.cellId)
      return !(
        e !== undefined &&
        e.outcome === 'zero-divergence' &&
        e.dllFirstDivergence === null &&
        e.dllFirstStateDivergence === null &&
        existsSync(join(opts.outDir, `${c.cellId}.d2play.json`)) &&
        existsSync(join(opts.outDir, `${c.cellId}.dll-trace.ndjson.gz`))
      )
    })
  }
  if (selected.length === 0) {
    console.log(`${LOG} All selected cells are already zero-divergence.`)
    return
  }

  warmupOracleBinaries()
  console.log(`${LOG} Recording & verifying ${String(selected.length)} cells (concurrency=${String(opts.concurrency)})...`)
  const scratchRoot = mkdtempSync(join(tmpdir(), 'k9-t2-monsters-a-'))
  let okCount = 0
  let failCount = 0

  try {
    await runPool(
      selected,
      opts.concurrency,
      async (spec) => {
        const bundlePath = join(opts.outDir, `${spec.cellId}.d2play.json`)
        const tracePath = join(opts.outDir, `${spec.cellId}.dll-trace.ndjson.gz`)

        let bundle: PlayRecordingBundle113c
        let regenerated = false
        if (existsSync(bundlePath) && !reset.has(spec.cellId)) {
          bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
        } else {
          const rec = recordBundleOnTs(spec, resolveAreaBootstrap)
          const tsMissing = spec.expectedMonsters.filter((id) => !rec.state.observed.has(id))
          if (tsMissing.length > 0 && !opts.allowDiverged) {
            throw new Error(`TS dry-run missed [${tsMissing.join(',')}] for ${spec.cellId}: ${rec.state.notes.join('; ')}`)
          }
          bundle = rec.bundle
          regenerated = true
        }

        let oracleText: string
        let gzBytes: Buffer | null = null
        let wineInvoked = false
        if (existsSync(tracePath) && !opts.rerecordDll && !regenerated) {
          oracleText = gunzipSync(readFileSync(tracePath)).toString('utf8')
        } else {
          const wine = await runWineOracle(spec, bundle, scratchRoot)
          oracleText = wine.oracleText
          gzBytes = wine.gzBytes
          wineInvoked = true
        }

        const probe = createUnitStateProbe(oracleText)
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
          regenerated = true
        }
        const stateDiv = probe.finish()
        const cmp = compareOracleWithRecording(oracleText, d2capForCompare, bundle.scenario.frames, {
          expectedQueue0: oracleQueue0InputsFromScenario(bundle.scenario),
        })
        const violations = strictLockstepViolations(cmp)
        const header = JSON.parse(oracleText.split('\n')[0]!) as { s2cOutOfFrame?: unknown }
        if (header.s2cOutOfFrame !== true) violations.push('Trace header missing s2cOutOfFrame: true')

        const firstDiv =
          cmp.firstDivergence !== null ? cmp.firstDivergence.frame : violations.length > 0 ? 3 : null
        const firstStateDiv = stateDiv !== null ? stateDiv.frame : null
        const outcome: PlayRecordingOutcome = computePlayRecordingOutcome(firstDiv, firstStateDiv)

        const dllSeen = inspectTraceF3Monsters(oracleText)
        const missingInDll = spec.expectedMonsters.filter((id) => !dllSeen.has(id))
        const hitsInDll = spec.expectedMonsters.map((id) => `${String(id)}@${String(dllSeen.get(id) ?? 'MISS')}`)

        const entry: PlayRecordingManifestEntry = {
          name: spec.cellId,
          issue: 2122,
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence: firstDiv,
          dllFirstStateDivergence: firstStateDiv,
          outcome,
          cellId: spec.cellId,
          group: 'K9-LONG',
          frozenAt: 'k9-issue-2122',
        }

        return {
          spec,
          bundle,
          bundlePath,
          tracePath,
          gzBytes,
          wineInvoked,
          regenerated,
          entry,
          violations,
          missingInDll,
          hitsInDll,
          firstDivDetail: cmp.firstDivergence,
          firstStateDivDetail: stateDiv,
        }
      },
      (res) => {
        const clean = res.entry.outcome === 'zero-divergence' && res.missingInDll.length === 0
        if (clean || opts.allowDiverged) {
          if (res.regenerated || !existsSync(res.bundlePath)) {
            writeFileAtomic(res.bundlePath, `${JSON.stringify(res.bundle)}\n`)
          }
          if (res.gzBytes !== null) {
            writeFileAtomic(res.tracePath, res.gzBytes)
          }
          upsertPlayRecordingManifestEntry(opts.outDir, res.entry)
        }
        if (clean) {
          okCount++
          console.log(
            `  [ZERO-DIV] ${res.spec.cellId} d=${String(res.spec.difficulty)} f=${String(res.entry.frames)} in=${String(res.entry.inputs)} wine=${String(res.wineInvoked)} dllTargets=[${res.hitsInDll.join(', ')}]`,
          )
        } else {
          failCount++
          console.log(
            `  [FAIL] ${res.spec.cellId} outcome=${res.entry.outcome} s2c=${String(res.entry.dllFirstDivergence)} state=${String(res.entry.dllFirstStateDivergence)} dllTargets=[${res.hitsInDll.join(', ')}]` +
              `\n         s2cDiv=${JSON.stringify(res.firstDivDetail)?.slice(0, 300)}` +
              `\n         stateDiv=${JSON.stringify(res.firstStateDivDetail)?.slice(0, 300)}` +
              `\n         viol=${res.violations.join('; ')}`,
          )
        }
      },
    )
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  console.log(`\n${LOG} Summary: ok=${String(okCount)}, fail=${String(failCount)}`)
  if (failCount > 0) process.exitCode = 1
}

main().catch((err: unknown) => {
  console.error(`${LOG} ERROR:`, err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
