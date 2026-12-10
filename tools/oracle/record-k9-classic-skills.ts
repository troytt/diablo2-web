#!/usr/bin/env npx tsx
/**
 * `#2099` (`[K9-5]`) — Deterministic Bot Recording Harness for the 20 Missing Classic 5-Class
 * Active Skills (`group: 'K9-SKILLS'`):
 *
 * 1. `k9-ama-bow-skills` (`k9-ama-bow.d2s`, Amazon Lv40, `lbb@4 + aqv@5`):
 *    All 10 Bow active skills (`6:Magic Arrow`, `7:Fire Arrow`, `11:Cold Arrow`,
 *    `12:Multiple Shot`, `16:Exploding Arrow`, `21:Ice Arrow`, `22:Guided Arrow`,
 *    `26:Strafe`, `27:Immolation Arrow`, `31:Freezing Arrow`).
 * 2. `k9-pal-combat-skills` (`k9-pal-combat.d2s`, Paladin Lv40, `ssd@4 + buc@5`):
 *    All 9 missing Paladin Combat skills (`117:Holy Shield`, `101:Holy Bolt`,
 *    `112:Blessed Hammer`, `107:Charge`, `97:Smite`, `96:Sacrifice`, `111:Vengeance`,
 *    `116:Conversion`, `121:Fist of the Heavens`).
 * 3. `k9-bar-double-throw` (`k9-bar-double-throw.d2s`, Barbarian Lv40, `tkf@4 + tkf@5`):
 *    Barbarian `140:Double Throw` dual-hand throwing weapon volleys.
 *
 * Usage:
 *   ORACLE_PREFIX='' npx tsx tools/oracle/record-k9-classic-skills.ts [--only ama|pal|bar] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_MONSTER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeLeftSkillOnLocation,
  encodeLeftSkillOnUnit,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeUseInventoryItem,
  hasClearLine,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  type ObservedMonster,
  type SkillHand,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const DEFAULT_SEED = 12345

/** Blood Moor / Cold Plains undead classes (`zombie1`, `skeleton1`, `sk_archer1`, etc.). */
const ACT1_UNDEAD_CLASSES: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 19, 20, 21, 44, 45, 46])

function drinkRejuvIfNeeded(driver: BotDriver, minMana: number, minHpPct = 55): void {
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

function listHostilesInArea(
  driver: BotDriver,
  areaId: number,
  preferClasses?: ReadonlySet<number>,
): ObservedMonster[] {
  const plr = driver.observePlayer()
  const units = readActiveUnits(driver.adapter)
  const list = units.monsters.filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
  list.sort((a, b) => {
    if (preferClasses !== undefined) {
      const aPri = preferClasses.has(a.classId) ? 0 : 1
      const bPri = preferClasses.has(b.classId) ? 0 : 1
      if (aPri !== bPri) return aPri - bPri
    }
    return distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId
  })
  return list
}

function findOrWalkToHostile(
  driver: BotDriver,
  options: {
    readonly areaId: number
    readonly minDist?: number
    readonly maxDist: number
    readonly requireLos?: boolean
    readonly preferClasses?: ReadonlySet<number>
    readonly visitedRooms: Set<number>
  },
): ObservedMonster {
  const minDist = options.minDist ?? 0
  const requireLos = options.requireLos === true

  const pickReadyTarget = (): ObservedMonster | null => {
    const plr = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hostiles = listHostilesInArea(driver, options.areaId, options.preferClasses)
    for (const mon of hostiles) {
      const d = chebyshevDist(plr.x, plr.y, mon.x, mon.y)
      if (d < minDist || d > options.maxDist) continue
      if (
        requireLos &&
        !hasClearLine(grid, plr.x, plr.y, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C)
      ) {
        continue
      }
      return mon
    }
    return null
  }

  for (let attempt = 0; attempt < 24; attempt++) {
    const ready = pickReadyTarget()
    if (ready !== null) return ready

    // If a hostile exists in the level, walk toward it into desired range.
    const hostiles = listHostilesInArea(driver, options.areaId, options.preferClasses)
    if (hostiles.length > 0) {
      const target = hostiles[0]!
      const plr = driver.observePlayer()
      const d = chebyshevDist(plr.x, plr.y, target.x, target.y)
      if (d > options.maxDist) {
        driver.walkTo(target.x, target.y, {
          arrivalRadius: Math.max(minDist + 1, Math.min(options.maxDist - 1, 8)),
          maxFrames: 120,
          engageBlockingMonsters: false,
          stopWhen: () => pickReadyTarget() !== null,
        })
      } else if (d < minDist) {
        // Step back slightly to open mid-range distance (e.g., for Charge).
        const dx = plr.x - target.x
        const dy = plr.y - target.y
        const sx = dx === 0 && dy === 0 ? 1 : Math.sign(dx)
        const sy = Math.sign(dy)
        driver.walkTo(plr.x + sx * (minDist + 3), plr.y + sy * (minDist + 3), {
          arrivalRadius: 2,
          maxFrames: 60,
          engageBlockingMonsters: false,
          stopWhen: () => pickReadyTarget() !== null,
        })
      } else {
        // Move closer to clear LOS obstacles.
        driver.walkTo(target.x, target.y, {
          arrivalRadius: Math.max(2, minDist),
          maxFrames: 80,
          engageBlockingMonsters: false,
          stopWhen: () => pickReadyTarget() !== null,
        })
      }
      const afterWalk = pickReadyTarget()
      if (afterWalk !== null) return afterWalk
    }

    // Explore next unvisited Room2 in this area to populate more monsters.
    const room2s = readGeneratedLevelRooms(driver.adapter, options.areaId)
    const plr = driver.observePlayer()
    const candidates = room2s
      .filter((r) => !options.visitedRooms.has(r.roomExPtr))
      .sort((a, b) => {
        const ax = a.subX + (a.subW >> 1)
        const ay = a.subY + (a.subH >> 1)
        const bx = b.subX + (b.subW >> 1)
        const by = b.subY + (b.subH >> 1)
        return distSq(plr.x, plr.y, ax, ay) - distSq(plr.x, plr.y, bx, by)
      })
    if (candidates.length === 0) {
      options.visitedRooms.clear()
      continue
    }
    const nextRoom = candidates[0]!
    options.visitedRooms.add(nextRoom.roomExPtr)
    const rx = nextRoom.subX + (nextRoom.subW >> 1)
    const ry = nextRoom.subY + (nextRoom.subH >> 1)
    driver.walkTo(rx, ry, {
      arrivalRadius: 8,
      maxFrames: 160,
      engageBlockingMonsters: false,
      stopWhen: () => pickReadyTarget() !== null || listHostilesInArea(driver, options.areaId, options.preferClasses).length > 0,
    })
  }

  const fallback = listHostilesInArea(driver, options.areaId, options.preferClasses)[0]
  if (fallback !== undefined) return fallback
  throw new Error(`No hostile monster found in area ${options.areaId}`)
}

function castSkillAtTarget(
  driver: BotDriver,
  hand: SkillHand,
  skillId: number,
  target: ObservedMonster,
  mode: 'unit' | 'location',
  waitFrames: number,
): void {
  driver.selectSkill(hand, skillId)
  if (hand === 'right') {
    if (mode === 'unit') {
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
    } else {
      driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
    }
  } else {
    if (mode === 'unit') {
      driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, target.unitId))
    } else {
      driver.sendC2S(encodeLeftSkillOnLocation(target.x, target.y))
    }
  }
  driver.stepFrames(waitFrames)
}

function recordAmazonBowSkills(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-ama-bow.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 4000,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`Amazon failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }

  const visitedRooms = new Set<number>()
  const bowPlan: readonly {
    readonly id: number
    readonly name: string
    readonly mode: 'unit' | 'location'
    readonly casts: number
    readonly waitFrames: number
    readonly minMana: number
  }[] = [
    { id: 6, name: 'Magic Arrow', mode: 'location', casts: 2, waitFrames: 16, minMana: 10 },
    { id: 7, name: 'Fire Arrow', mode: 'location', casts: 2, waitFrames: 16, minMana: 10 },
    { id: 11, name: 'Cold Arrow', mode: 'location', casts: 2, waitFrames: 16, minMana: 10 },
    { id: 12, name: 'Multiple Shot', mode: 'location', casts: 2, waitFrames: 18, minMana: 15 },
    { id: 16, name: 'Exploding Arrow', mode: 'location', casts: 2, waitFrames: 20, minMana: 15 },
    { id: 21, name: 'Ice Arrow', mode: 'location', casts: 2, waitFrames: 20, minMana: 15 },
    { id: 22, name: 'Guided Arrow', mode: 'unit', casts: 2, waitFrames: 24, minMana: 15 },
    { id: 26, name: 'Strafe', mode: 'unit', casts: 2, waitFrames: 36, minMana: 20 },
    { id: 27, name: 'Immolation Arrow', mode: 'location', casts: 2, waitFrames: 36, minMana: 20 },
    { id: 31, name: 'Freezing Arrow', mode: 'location', casts: 2, waitFrames: 22, minMana: 20 },
  ]

  for (const sk of bowPlan) {
    for (let c = 0; c < sk.casts; c++) {
      drinkRejuvIfNeeded(driver, sk.minMana)
      const target = findOrWalkToHostile(driver, {
        areaId: 2,
        minDist: 2,
        maxDist: 12,
        requireLos: true,
        visitedRooms,
      })
      castSkillAtTarget(driver, 'right', sk.id, target, sk.mode, sk.waitFrames)
    }
    console.log(`[k9-ama-bow-skills] cast ${sk.id}:${sk.name} x${sk.casts} (F${driver.frame})`)
  }

  // Let final arrows, burns, and freeze states settle cleanly.
  driver.stepFrames(30)
  return driver.finishAndExport('k9-ama-bow-skills', {
    description: 'K9-5 Amazon all 10 Bow active skills in live Blood Moor combat (#2099)',
  })
}

function recordPaladinCombatSkills(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-pal-combat.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 4500,
  })
  driver.stepFrames(3)

  // Cast Holy Shield (117, right-hand-only, InTown=1) before walking out so buff stays active in combat!
  drinkRejuvIfNeeded(driver, 40)
  driver.selectSkill('right', 117)
  const pTown = driver.observePlayer()
  driver.sendC2S(encodeRightSkillOnLocation(pTown.x, pTown.y))
  driver.stepFrames(18)
  console.log(`[k9-pal-combat-skills] cast 117:Holy Shield (F${driver.frame})`)

  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`Paladin failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }

  const visitedRooms = new Set<number>()

  // 1. Holy Bolt (101) — prefer Undead (Blood Moor Zombies)
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 10)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      minDist: 2,
      maxDist: 11,
      requireLos: true,
      preferClasses: ACT1_UNDEAD_CLASSES,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'right', 101, target, 'location', 18)
  }
  console.log(`[k9-pal-combat-skills] cast 101:Holy Bolt (F${driver.frame})`)

  // 2. Blessed Hammer (112) — spiral trajectory near live enemy
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      maxDist: 4,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'right', 112, target, 'location', 28)
  }
  console.log(`[k9-pal-combat-skills] cast 112:Blessed Hammer (F${driver.frame})`)

  // 3. Charge (107) — mid-range rush + collision + knockback
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      minDist: 4,
      maxDist: 9,
      requireLos: true,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'right', 107, target, 'unit', 28)
  }
  console.log(`[k9-pal-combat-skills] cast 107:Charge (F${driver.frame})`)

  // 4. Smite (97) — shield melee auto-hit + knockback + stun
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 10)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      maxDist: 3,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'left', 97, target, 'unit', 20)
  }
  console.log(`[k9-pal-combat-skills] cast 97:Smite (F${driver.frame})`)

  // 5. Sacrifice (96) — melee + self-damage % life drain
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 10, 70)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      maxDist: 3,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'left', 96, target, 'unit', 20)
  }
  console.log(`[k9-pal-combat-skills] cast 96:Sacrifice (F${driver.frame})`)

  // 6. Vengeance (111) — tri-elemental melee strike
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 12)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      maxDist: 3,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'left', 111, target, 'unit', 20)
  }
  console.log(`[k9-pal-combat-skills] cast 111:Vengeance (F${driver.frame})`)

  // 7. Conversion (116) — melee strike with conversion state + #2094 fpRemove
  for (let c = 0; c < 4; c++) {
    drinkRejuvIfNeeded(driver, 12)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      maxDist: 3,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'left', 116, target, 'unit', 20)
  }
  console.log(`[k9-pal-combat-skills] cast 116:Conversion (F${driver.frame})`)

  // 8. Fist of the Heavens (121) — lightning strike + radiating Holy Bolts (delay=25)
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 30)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      minDist: 2,
      maxDist: 11,
      preferClasses: ACT1_UNDEAD_CLASSES,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'right', 121, target, 'unit', 38)
  }
  console.log(`[k9-pal-combat-skills] cast 121:Fist of the Heavens (F${driver.frame})`)

  // Step extra frames so radiating bolts and Conversion state (16s = 400f) expire naturally (`fpRemove` 0x6FCB14F0).
  driver.stepFrames(320)
  return driver.finishAndExport('k9-pal-combat-skills', {
    description: 'K9-5 Paladin all 9 missing Combat active skills in live Blood Moor combat (#2099)',
  })
}

function recordBarbarianDoubleThrow(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-bar-double-throw.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 3000,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`Barbarian failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }

  const visitedRooms = new Set<number>()
  for (let c = 0; c < 6; c++) {
    drinkRejuvIfNeeded(driver, 8)
    const target = findOrWalkToHostile(driver, {
      areaId: 2,
      minDist: 2,
      maxDist: 11,
      requireLos: true,
      visitedRooms,
    })
    castSkillAtTarget(driver, 'right', 140, target, c % 2 === 0 ? 'unit' : 'location', 18)
  }
  console.log(`[k9-bar-double-throw] cast 140:Double Throw x6 (F${driver.frame})`)

  driver.stepFrames(30)
  return driver.finishAndExport('k9-bar-double-throw', {
    description: 'K9-5 Barbarian 140:Double Throw dual-hand throwing volleys in Blood Moor (#2099)',
  })
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: 'ama' | 'pal' | 'bar' | undefined
  let runOracle = true
  let allowDiverged = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (val !== 'ama' && val !== 'pal' && val !== 'bar') {
        throw new Error(`Invalid --only value "${val}" (expected ama|pal|bar)`)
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
    readonly key: 'ama' | 'pal' | 'bar'
    readonly name: string
    readonly run: () => ReturnType<typeof recordAmazonBowSkills>
  }[] = [
    { key: 'ama', name: 'k9-ama-bow-skills', run: () => recordAmazonBowSkills(resolveAreaBootstrap) },
    { key: 'pal', name: 'k9-pal-combat-skills', run: () => recordPaladinCombatSkills(resolveAreaBootstrap) },
    { key: 'bar', name: 'k9-bar-double-throw', run: () => recordBarbarianDoubleThrow(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-classic-skills-rec-'))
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
              issue: 2099,
              cellId: job.name,
              group: 'K9-SKILLS',
              frozenAt: 'k9-issue-2099',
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
  console.error('[record-k9-classic-skills] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
