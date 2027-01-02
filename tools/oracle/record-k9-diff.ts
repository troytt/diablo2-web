#!/usr/bin/env npx tsx
/**
 * `#2103` (`[K9-9]`) — Deterministic Bot Recording Harness for Multi-Difficulty & `/players 2..8`
 * Baseline Parity (`group: 'K9-DIFF'`):
 *
 * 1. `k9-diff-players4-scaling` (`sorceress-l40-elemental.d2s`, `difficulty=0`, `playersX=4`):
 *    Blood Moor combat killing Normal monsters under `/players 4` (`+150%` HP, `+150%` XP,
 *    `stat 100 = 4`, unpartied `NoDrop` exponent `dropN = 2`).
 * 2. `k9-diff-players8-scaling` (`sorceress-l40-elemental.d2s`, `difficulty=0`, `playersX=8`):
 *    Blood Moor combat killing Normal monsters under `/players 8` (`+350%` HP,
 *    `+350%` XP, `stat 100 = 8`, unpartied `NoDrop` exponent `dropN = 4`).
 * 3. `k9-diff-nm-boot-sanity` (`k9-nm-sorc-a1-a5.d2s`, `difficulty=1`, `playersX=1`):
 *    Nightmare Rogue Encampment boot + Blood Moor combat (Static Field + Frozen Orb / Fire Ball)
 *    verifying Nightmare monster scaling, resist penalties, and zero F2/F3 divergences.
 * 4. `k9-diff-hell-boot-sanity` (`k9-hell-sorc-a1-a5.d2s`, `difficulty=2`, `playersX=1`):
 *    Hell Rogue Encampment boot + Blood Moor combat (Static Field + Fire Ball / Frozen Orb)
 *    verifying Hell monster scaling, immunities, resist penalties, and zero F2/F3 divergences.
 *
 * Usage:
 *   ORACLE_BUILD=... npx tsx tools/oracle/record-k9-diff.ts [--only p4|p8|nm|hell] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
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
  hasClearLine,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  type ObservedMonster,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const K9_SAVES_DIR = resolve(SAVES_DIR, 'k9')

const DEFAULT_SEED = 12345

function drinkPotionIfLow(driver: BotDriver, minMana: number, minHpPct = 60): void {
  const plr = driver.observePlayer()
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
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 60 })
}

function listHostilesInArea(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  const units = readActiveUnits(driver.adapter)
  return units.monsters
    .filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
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

  for (let attempt = 0; attempt < 24; attempt++) {
    const ready = pickReady()
    if (ready !== null) return ready

    const hostiles = listHostilesInArea(driver, areaId)
    if (hostiles.length > 0) {
      const target = hostiles[0]!
      driver.walkTo(target.x, target.y, {
        arrivalRadius: Math.max(3, Math.min(maxDist - 2, 8)),
        maxFrames: 120,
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
      maxFrames: 160,
      engageBlockingMonsters: false,
      stopWhen: () => pickReady() !== null || listHostilesInArea(driver, areaId).length > 0,
    })
  }

  const fallback = listHostilesInArea(driver, areaId)[0]
  if (fallback !== undefined) return fallback
  throw new Error(`No hostile monster found in area ${areaId}`)
}

function killHostilesInArea(
  driver: BotDriver,
  options: {
    readonly areaId: number
    readonly targetKills: number
    readonly primarySkillId: number
    readonly secondarySkillId: number
    readonly staticFieldSkillId?: number | undefined
    readonly maxTotalFrames: number
  },
): number {
  const visitedRooms = new Set<number>()
  const killedIds = new Set<number>()
  const startFrame = driver.frame

  while (killedIds.size < options.targetKills && driver.frame - startFrame < options.maxTotalFrames) {
    drinkPotionIfLow(driver, 40)
    const target = findOrWalkToHostile(driver, options.areaId, 11, visitedRooms)

    // Optionally open with Static Field once if within close range.
    if (options.staticFieldSkillId !== undefined) {
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, target.x, target.y) <= 9) {
        driver.selectSkill('right', options.staticFieldSkillId)
        driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
        driver.stepFrames(12)
      }
    }

    // Cast primary/secondary skills until target dies or cast cap reached (handles Hell single-element immunes!).
    let lastHp = target.hp
    let skillId = options.primarySkillId
    for (let volley = 0; volley < 10 && driver.frame - startFrame < options.maxTotalFrames; volley++) {
      drinkPotionIfLow(driver, 30)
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
          maxFrames: 60,
          engageBlockingMonsters: false,
        })
      }
      driver.selectSkill('right', skillId)
      if (skillId === 64) {
        driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
        driver.stepFrames(28) // Frozen Orb cast delay (~25f)
      } else {
        driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
        driver.stepFrames(14)
      }
    }

    // Also count any collateral AoE kills in this area.
    const units = readActiveUnits(driver.adapter)
    for (const m of units.monsters) {
      if (m.levelId === options.areaId && m.isHostile && (m.isDead || m.hp <= 0)) {
        killedIds.add(m.unitId)
      }
    }
  }
  return killedIds.size
}

function recordPlayers4Scaling(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(SAVES_DIR, 'sorceress-l40-elemental.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 4,
    resolveAreaBootstrap,
    maxFrames: 3000,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`p4 failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }
  const kills = killHostilesInArea(driver, {
    areaId: 2,
    targetKills: 8,
    primarySkillId: 47, // Fire Ball
    secondarySkillId: 64, // Frozen Orb
    maxTotalFrames: 1200,
  })
  console.log(`[k9-diff-players4-scaling] kills=${kills} frames=${driver.frame}`)
  driver.stepFrames(30)
  return driver.finishAndExport('k9-diff-players4-scaling', {
    description:
      'K9-9 /players 4 Normal Blood Moor combat (+150% monster HP/XP, stat 100=4, dropN=2 NoDrop scaling, #2103)',
  })
}

function recordPlayers8Scaling(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(SAVES_DIR, 'sorceress-l40-elemental.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 8,
    resolveAreaBootstrap,
    maxFrames: 3200,
  })
  driver.stepFrames(3)
  const enteredL2 = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!enteredL2 || driver.currentAreaId !== 2) {
    throw new Error(`p8 failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }
  const killsL2 = killHostilesInArea(driver, {
    areaId: 2,
    targetKills: 10,
    primarySkillId: 47, // Fire Ball
    secondarySkillId: 64, // Frozen Orb
    maxTotalFrames: 1500,
  })
  console.log(`[k9-diff-players8-scaling] killsL2=${killsL2} frames=${driver.frame}`)
  driver.stepFrames(30)
  return driver.finishAndExport('k9-diff-players8-scaling', {
    description:
      'K9-9 /players 8 Normal Blood Moor combat (+350% monster HP/XP, stat 100=8, dropN=4 NoDrop scaling, #2103)',
  })
}

function recordNightmareBootSanity(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-nm-sorc-a1-a5.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 1,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 3000,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`nm boot sanity failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }
  const kills = killHostilesInArea(driver, {
    areaId: 2,
    targetKills: 6,
    primarySkillId: 64, // Frozen Orb
    secondarySkillId: 47, // Fire Ball
    staticFieldSkillId: 42, // Static Field
    maxTotalFrames: 1200,
  })
  console.log(`[k9-diff-nm-boot-sanity] kills=${kills} frames=${driver.frame}`)
  driver.stepFrames(30)
  return driver.finishAndExport('k9-diff-nm-boot-sanity', {
    description:
      'K9-9 Nightmare (difficulty=1) boot + Blood Moor combat zero-divergence sanity (#2103)',
  })
}

function recordHellBootSanity(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-hell-sorc-a1-a5.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 2,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 3200,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`hell boot sanity failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }
  const kills = killHostilesInArea(driver, {
    areaId: 2,
    targetKills: 6,
    primarySkillId: 64, // Frozen Orb (kills Hell Fire-immune Fallen!)
    secondarySkillId: 47, // Fire Ball (kills Hell Cold-immune Zombies!)
    staticFieldSkillId: 42, // Static Field
    maxTotalFrames: 1400,
  })
  console.log(`[k9-diff-hell-boot-sanity] kills=${kills} frames=${driver.frame}`)
  driver.stepFrames(30)
  return driver.finishAndExport('k9-diff-hell-boot-sanity', {
    description:
      'K9-9 Hell (difficulty=2) boot + Blood Moor dual-element combat zero-divergence sanity (#2103)',
  })
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: 'p4' | 'p8' | 'nm' | 'hell' | undefined
  let runOracle = true
  let allowDiverged = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (val !== 'p4' && val !== 'p8' && val !== 'nm' && val !== 'hell') {
        throw new Error(`Invalid --only value "${val}" (expected p4|p8|nm|hell)`)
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
    readonly key: 'p4' | 'p8' | 'nm' | 'hell'
    readonly name: string
    readonly run: () => ReturnType<typeof recordPlayers4Scaling>
  }[] = [
    { key: 'p4', name: 'k9-diff-players4-scaling', run: () => recordPlayers4Scaling(resolveAreaBootstrap) },
    { key: 'p8', name: 'k9-diff-players8-scaling', run: () => recordPlayers8Scaling(resolveAreaBootstrap) },
    { key: 'nm', name: 'k9-diff-nm-boot-sanity', run: () => recordNightmareBootSanity(resolveAreaBootstrap) },
    { key: 'hell', name: 'k9-diff-hell-boot-sanity', run: () => recordHellBootSanity(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-diff-rec-'))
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
              issue: 2103,
              cellId: job.name,
              group: 'K9-DIFF',
              frozenAt: 'k9-issue-2103',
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
  console.error('[record-k9-diff] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
