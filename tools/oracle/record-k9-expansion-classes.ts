#!/usr/bin/env npx tsx
/**
 * `#2100` (`[K9-6]`) — Deterministic Bot Recording Harness for Expansion Classes
 * (Druid 29 active + Assassin 28 active), Summons/Traps (`18/18` reachable classes),
 * and `MonAI` (`11/11` reachable entries) (`group: 'K9-EXP'`):
 *
 * 1. `k9-dru-elemental` (`k9-dru-elemental.d2s`):
 *    All 10 Druid Elemental skills (`225, 229, 230, 234, 235, 240, 244, 245, 249, 250`).
 * 2. `k9-dru-shapeshift` (`k9-dru-shapeshift.d2s`):
 *    All 9 Druid Shape Shifting active skills (`223, 228, 232, 233, 238, 239, 242, 243, 248`)
 *    plus passive `224` Lycanthropy prereq.
 * 3. `k9-dru-summon` (`k9-dru-summon.d2s`):
 *    All 10 Druid Summoning skills (`221, 222, 226, 227, 231, 236, 237, 241, 246, 247`),
 *    exercising all 10 Druid summon classes (`419..428`) and all 6 Druid `MonAI`s (`107..112`).
 * 4. `k9-ass-martial` (`k9-ass-martial.d2s`, dual claws `ktr@4 + ktr@5`):
 *    All 10 Assassin Martial Arts skills (`254, 259, 265, 269, 274, 280` charge-ups ->
 *    `255, 260, 270, 275` finishers).
 * 5. `k9-ass-shadow` (`k9-ass-shadow.d2s`, passives `252` & `263` prereqs):
 *    All 8 Assassin Shadow Disciplines active skills (`253, 258, 264, 267, 268, 273, 278, 279`),
 *    exercising Shadow Warrior (`417`, `MonAI 105`), Shadow Master (`418`, `MonAI 106`), and Mind Blast.
 * 6. `k9-ass-traps` (`k9-ass-traps.d2s`):
 *    All 10 Assassin Traps skills (`251, 256, 257, 261, 262, 266, 271, 272, 276, 277`),
 *    exercising Blade Sentinel (`413`, `MonAI 102`), all 5 sentries (`410..412, 415, 416`),
 *    5-trap cap overwrite, and Death Sentry (`MonAI 104`) corpse explosion.
 *
 * Usage:
 *   ORACLE_PREFIX='' npx tsx tools/oracle/record-k9-expansion-classes.ts \
 *     [--only dru-elemental|dru-shapeshift|dru-summon|ass-martial|ass-shadow|ass-traps] \
 *     [--no-oracle] [--allow-diverged]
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

type ExpJobKey =
  | 'dru-elemental'
  | 'dru-shapeshift'
  | 'dru-summon'
  | 'ass-martial'
  | 'ass-shadow'
  | 'ass-traps'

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

function listHostilesInArea(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  const units = readActiveUnits(driver.adapter)
  const list = units.monsters.filter((m) => m.isHostile && !m.isDead && m.hp > 0 && m.levelId === areaId)
  list.sort(
    (a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId,
  )
  return list
}

function listCorpsesInArea(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  const units = readActiveUnits(driver.adapter)
  const list = units.monsters.filter((m) => m.isHostile && m.isDead && m.levelId === areaId)
  list.sort(
    (a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId,
  )
  return list
}

function findOrWalkToHostile(
  driver: BotDriver,
  options: {
    readonly areaId: number
    readonly minDist?: number
    readonly maxDist: number
    readonly requireLos?: boolean
    readonly visitedRooms: Set<number>
  },
): ObservedMonster {
  const minDist = options.minDist ?? 0
  const requireLos = options.requireLos === true

  const pickReadyTarget = (): ObservedMonster | null => {
    const plr = driver.observePlayer()
    const grid = readLoadedCollisionGrid(driver.adapter)
    const hostiles = listHostilesInArea(driver, options.areaId)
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

    const hostiles = listHostilesInArea(driver, options.areaId)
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
      stopWhen: () => pickReadyTarget() !== null || listHostilesInArea(driver, options.areaId).length > 0,
    })
  }

  const fallback = listHostilesInArea(driver, options.areaId)[0]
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

function castSelfSkill(driver: BotDriver, hand: SkillHand, skillId: number, waitFrames: number): void {
  driver.selectSkill(hand, skillId)
  const plr = driver.observePlayer()
  if (hand === 'right') {
    driver.sendC2S(encodeRightSkillOnLocation(plr.x, plr.y))
  } else {
    driver.sendC2S(encodeLeftSkillOnLocation(plr.x, plr.y))
  }
  driver.stepFrames(waitFrames)
}

function enterBloodMoor(driver: BotDriver, label: string): void {
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 900,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`${label} failed to enter Blood Moor (area=${driver.currentAreaId})`)
  }
}

function recordDruidElemental(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-dru-elemental.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5000,
  })
  driver.stepFrames(3)

  // 235:Cyclone Armor (`InTown=1`)
  drinkRejuvIfNeeded(driver, 25)
  castSelfSkill(driver, 'right', 235, 18)
  console.log(`[k9-dru-elemental] cast 235:Cyclone Armor (F${driver.frame})`)

  enterBloodMoor(driver, 'Druid Elemental')
  const visitedRooms = new Set<number>()

  const plan: readonly {
    readonly id: number
    readonly name: string
    readonly casts: number
    readonly waitFrames: number
    readonly minMana: number
    readonly maxDist: number
    readonly requireLos: boolean
  }[] = [
    { id: 225, name: 'Firestorm', casts: 2, waitFrames: 26, minMana: 15, maxDist: 9, requireLos: true },
    { id: 229, name: 'Molten Boulder', casts: 1, waitFrames: 60, minMana: 20, maxDist: 10, requireLos: true },
    { id: 230, name: 'Arctic Blast', casts: 2, waitFrames: 24, minMana: 15, maxDist: 8, requireLos: true },
    { id: 234, name: 'Eruption', casts: 1, waitFrames: 62, minMana: 25, maxDist: 10, requireLos: false },
    { id: 240, name: 'Twister', casts: 2, waitFrames: 22, minMana: 20, maxDist: 10, requireLos: true },
    { id: 244, name: 'Volcano', casts: 1, waitFrames: 112, minMana: 35, maxDist: 10, requireLos: false },
    { id: 245, name: 'Tornado', casts: 2, waitFrames: 22, minMana: 20, maxDist: 10, requireLos: true },
  ]

  for (const sk of plan) {
    for (let c = 0; c < sk.casts; c++) {
      drinkRejuvIfNeeded(driver, sk.minMana)
      const target = findOrWalkToHostile(driver, {
        areaId: 2,
        minDist: 2,
        maxDist: sk.maxDist,
        requireLos: sk.requireLos,
        visitedRooms,
      })
      castSkillAtTarget(driver, 'right', sk.id, target, 'location', sk.waitFrames)
    }
    console.log(`[k9-dru-elemental] cast ${sk.id}:${sk.name} x${sk.casts} (F${driver.frame})`)
  }

  // 250:Hurricane (delay=150): cast near hostiles and walk close so cold aura pulses strike enemies!
  drinkRejuvIfNeeded(driver, 40)
  const hTarget = findOrWalkToHostile(driver, { areaId: 2, maxDist: 7, visitedRooms })
  castSkillAtTarget(driver, 'right', 250, hTarget, 'location', 30)
  for (let p = 0; p < 3; p++) {
    const near = listHostilesInArea(driver, 2)[0]
    if (near !== undefined) {
      driver.walkTo(near.x, near.y, {
        arrivalRadius: 3,
        maxFrames: 45,
        engageBlockingMonsters: false,
      })
    }
    driver.stepFrames(45)
  }
  console.log(`[k9-dru-elemental] cast 250:Hurricane + aura pulses (F${driver.frame})`)

  // 249:Armageddon (delay=150): cast near hostiles and linger so meteors fall and deal damage!
  drinkRejuvIfNeeded(driver, 45)
  const aTarget = findOrWalkToHostile(driver, { areaId: 2, maxDist: 8, visitedRooms })
  castSkillAtTarget(driver, 'right', 249, aTarget, 'location', 30)
  for (let p = 0; p < 2; p++) {
    const near = listHostilesInArea(driver, 2)[0]
    if (near !== undefined) {
      driver.walkTo(near.x, near.y, {
        arrivalRadius: 4,
        maxFrames: 45,
        engageBlockingMonsters: false,
      })
    }
    driver.stepFrames(55)
  }
  console.log(`[k9-dru-elemental] cast 249:Armageddon + meteor strikes (F${driver.frame})`)

  driver.stepFrames(30)
  return driver.finishAndExport('k9-dru-elemental', {
    description: 'K9-6 Druid all 10 Elemental active skills in live Blood Moor combat (#2100)',
  })
}

function recordDruidShapeshift(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-dru-shapeshift.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5000,
  })
  driver.stepFrames(3)

  // Shift to Werewolf (223, InTown=1, delay=25) in Rogue Encampment before heading out.
  drinkRejuvIfNeeded(driver, 25)
  castSelfSkill(driver, 'right', 223, 32)
  console.log(`[k9-dru-shapeshift] cast 223:Wearwolf shift (F${driver.frame})`)

  enterBloodMoor(driver, 'Druid Shape Shifting')
  const visitedRooms = new Set<number>()

  // Werewolf-only & shared shapeshift attacks: Feral Rage (232), Rabies (238), Fire Claws (239), Hunger (242), Fury (248)
  const wolfSkills: readonly { readonly id: number; readonly name: string; readonly casts: number; readonly wait: number }[] = [
    { id: 232, name: 'Feral Rage', casts: 2, wait: 22 },
    { id: 238, name: 'Rabies', casts: 2, wait: 26 },
    { id: 239, name: 'Fire Claws', casts: 2, wait: 22 },
    { id: 242, name: 'Hunger', casts: 2, wait: 22 },
    { id: 248, name: 'Fury', casts: 2, wait: 32 },
  ]
  for (const sk of wolfSkills) {
    for (let c = 0; c < sk.casts; c++) {
      drinkRejuvIfNeeded(driver, 15)
      const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 3, visitedRooms })
      castSkillAtTarget(driver, 'left', sk.id, target, 'unit', sk.wait)
    }
    console.log(`[k9-dru-shapeshift] wolf cast ${sk.id}:${sk.name} x${sk.casts} (F${driver.frame})`)
  }

  // Unshift from Werewolf -> Human via 223 (delay=25), then shift to Werebear (228, delay=25).
  drinkRejuvIfNeeded(driver, 30)
  castSelfSkill(driver, 'right', 223, 32)
  console.log(`[k9-dru-shapeshift] unshift 223:Wearwolf -> Human (F${driver.frame})`)

  castSelfSkill(driver, 'right', 228, 32)
  console.log(`[k9-dru-shapeshift] cast 228:Wearbear shift (F${driver.frame})`)

  // Werebear attacks: Maul (233), Fire Claws (239), Hunger (242), Shock Wave (243)
  const bearMelee: readonly { readonly id: number; readonly name: string; readonly casts: number; readonly wait: number }[] = [
    { id: 233, name: 'Maul', casts: 2, wait: 24 },
    { id: 239, name: 'Fire Claws', casts: 1, wait: 24 },
    { id: 242, name: 'Hunger', casts: 1, wait: 24 },
  ]
  for (const sk of bearMelee) {
    for (let c = 0; c < sk.casts; c++) {
      drinkRejuvIfNeeded(driver, 15)
      const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 3, visitedRooms })
      castSkillAtTarget(driver, 'left', sk.id, target, 'unit', sk.wait)
    }
    console.log(`[k9-dru-shapeshift] bear cast ${sk.id}:${sk.name} x${sk.casts} (F${driver.frame})`)
  }

  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 1, maxDist: 8, requireLos: true, visitedRooms })
    castSkillAtTarget(driver, 'right', 243, target, 'location', 26)
  }
  console.log(`[k9-dru-shapeshift] bear cast 243:Shock Wave x2 (F${driver.frame})`)

  // Unshift from Werebear -> Human cleanly.
  castSelfSkill(driver, 'right', 228, 32)
  console.log(`[k9-dru-shapeshift] unshift 228:Wearbear -> Human (F${driver.frame})`)

  driver.stepFrames(30)
  return driver.finishAndExport('k9-dru-shapeshift', {
    description: 'K9-6 Druid all 9 Shape Shifting active skills in Werewolf/Werebear combat (#2100)',
  })
}

function recordDruidSummon(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-dru-summon.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 6000,
  })
  driver.stepFrames(3)
  enterBloodMoor(driver, 'Druid Summoning')
  const visitedRooms = new Set<number>()

  const engageWithSummons = (rounds: number, stepPerRound: number, label: string): void => {
    for (let r = 0; r < rounds; r++) {
      const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 6, visitedRooms })
      const plr = driver.observePlayer()
      if (chebyshevDist(plr.x, plr.y, target.x, target.y) > 5) {
        driver.walkTo(target.x, target.y, {
          arrivalRadius: 4,
          maxFrames: 50,
          engageBlockingMonsters: false,
        })
      }
      driver.stepFrames(stepPerRound)
    }
    console.log(`[k9-dru-summon] ${label} engaged (F${driver.frame}, corpses=${listCorpsesInArea(driver, 2).length})`)
  }

  // Phase 1: Raven (221 -> 419), Oak Sage (226 -> 424), Spirit Wolf (227 -> 420), Poison Creeper (222 -> 425)
  findOrWalkToHostile(driver, { areaId: 2, maxDist: 9, visitedRooms })
  drinkRejuvIfNeeded(driver, 60)
  castSelfSkill(driver, 'right', 221, 14)
  castSelfSkill(driver, 'right', 221, 14)
  castSelfSkill(driver, 'right', 226, 14)
  castSelfSkill(driver, 'right', 227, 14)
  castSelfSkill(driver, 'right', 227, 14)
  castSelfSkill(driver, 'right', 222, 16)
  console.log(`[k9-dru-summon] Phase 1 summoned: Raven(419), OakSage(424), SpiritWolf(420), PlaguePoppy(425) (F${driver.frame})`)
  engageWithSummons(3, 55, 'Phase 1 (Raven/Oak/SpiritWolf/PoisonCreeper)')

  // Phase 2: Heart of Wolverine (236 -> 423), Dire Wolf (237 -> 421), Carrion Vine (231 -> 426)
  // Note: Mutual exclusivity replaces Oak Sage, Spirit Wolves, and Poison Creeper!
  drinkRejuvIfNeeded(driver, 80)
  castSelfSkill(driver, 'right', 236, 14)
  castSelfSkill(driver, 'right', 237, 14)
  castSelfSkill(driver, 'right', 237, 14)
  castSelfSkill(driver, 'right', 231, 16)
  console.log(`[k9-dru-summon] Phase 2 summoned: HeartOfWolverine(423), Fenris(421), CycleOfLife(426) (F${driver.frame})`)
  engageWithSummons(3, 55, 'Phase 2 (Wolverine/DireWolf/CarrionVine)')

  // Phase 3: Spirit of Barbs (246 -> 422), Summon Grizzly (247 -> 428), Solar Creeper (241 -> 427)
  // Do NOT top off mana right after summoning so mana < maxMana lets Solar Creeper eat corpses!
  drinkRejuvIfNeeded(driver, 90)
  castSelfSkill(driver, 'right', 246, 14)
  castSelfSkill(driver, 'right', 247, 14)
  castSelfSkill(driver, 'right', 241, 16)
  console.log(`[k9-dru-summon] Phase 3 summoned: SpiritOfBarbs(422), DruidBear(428), VineCreature(427) (F${driver.frame})`)
  engageWithSummons(3, 60, 'Phase 3 (Barbs/Grizzly/SolarCreeper)')

  // Walk near a corpse if any exists so Solar Creeper can consume it.
  const corpses = listCorpsesInArea(driver, 2)
  if (corpses.length > 0) {
    driver.walkTo(corpses[0]!.x, corpses[0]!.y, {
      arrivalRadius: 3,
      maxFrames: 60,
      engageBlockingMonsters: false,
    })
    driver.stepFrames(50)
  }

  driver.stepFrames(25)
  return driver.finishAndExport('k9-dru-summon', {
    description: 'K9-6 Druid all 10 Summoning skills, 10 summon classes (419..428), and MonAI 107..112 (#2100)',
  })
}

function recordAssassinMartial(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-ass-martial.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5000,
  })
  driver.stepFrames(3)
  enterBloodMoor(driver, 'Assassin Martial Arts')
  const visitedRooms = new Set<number>()

  const combos: readonly {
    readonly chargeId: number
    readonly chargeName: string
    readonly chargeCasts: number
    readonly finishId: number
    readonly finishName: string
    readonly finishCasts: number
    readonly finishMode: 'melee' | 'flight'
  }[] = [
    { chargeId: 254, chargeName: 'Tiger Strike', chargeCasts: 2, finishId: 255, finishName: 'Dragon Talon', finishCasts: 2, finishMode: 'melee' },
    { chargeId: 259, chargeName: 'Fists of Fire', chargeCasts: 2, finishId: 260, finishName: 'Dragon Claw', finishCasts: 2, finishMode: 'melee' },
    { chargeId: 265, chargeName: 'Cobra Strike', chargeCasts: 2, finishId: 270, finishName: 'Dragon Tail', finishCasts: 2, finishMode: 'melee' },
    { chargeId: 269, chargeName: 'Claws of Thunder', chargeCasts: 2, finishId: 255, finishName: 'Dragon Talon', finishCasts: 1, finishMode: 'melee' },
    { chargeId: 274, chargeName: 'Blades of Ice', chargeCasts: 2, finishId: 260, finishName: 'Dragon Claw', finishCasts: 1, finishMode: 'melee' },
    { chargeId: 280, chargeName: 'Royal Strike', chargeCasts: 2, finishId: 275, finishName: 'Dragon Flight', finishCasts: 2, finishMode: 'flight' },
  ]

  for (const combo of combos) {
    for (let c = 0; c < combo.chargeCasts; c++) {
      drinkRejuvIfNeeded(driver, 12)
      const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 3, visitedRooms })
      castSkillAtTarget(driver, 'left', combo.chargeId, target, 'unit', 20)
    }
    console.log(`[k9-ass-martial] charge ${combo.chargeId}:${combo.chargeName} x${combo.chargeCasts} (F${driver.frame})`)

    for (let c = 0; c < combo.finishCasts; c++) {
      drinkRejuvIfNeeded(driver, 20)
      if (combo.finishMode === 'flight') {
        const target = findOrWalkToHostile(driver, {
          areaId: 2,
          minDist: 4,
          maxDist: 10,
          requireLos: true,
          visitedRooms,
        })
        castSkillAtTarget(driver, 'right', combo.finishId, target, 'unit', 34)
      } else {
        const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 3, visitedRooms })
        castSkillAtTarget(driver, 'left', combo.finishId, target, 'unit', 24)
      }
    }
    console.log(`[k9-ass-martial] finish ${combo.finishId}:${combo.finishName} x${combo.finishCasts} (F${driver.frame})`)
  }

  driver.stepFrames(30)
  return driver.finishAndExport('k9-ass-martial', {
    description: 'K9-6 Assassin all 10 Martial Arts charge-ups & dual-claw finishers in Blood Moor (#2100)',
  })
}

function recordAssassinShadow(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-ass-shadow.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5500,
  })
  driver.stepFrames(3)

  // In-town buffs: Burst of Speed (258), Venom (278), then Shadow Warrior (268, delay=150)
  drinkRejuvIfNeeded(driver, 40)
  castSelfSkill(driver, 'right', 258, 16)
  console.log(`[k9-ass-shadow] cast 258:Quickness (F${driver.frame})`)
  castSelfSkill(driver, 'right', 278, 16)
  console.log(`[k9-ass-shadow] cast 278:Venom (F${driver.frame})`)

  enterBloodMoor(driver, 'Assassin Shadow Disciplines')
  const visitedRooms = new Set<number>()

  // Cast Fade (267, replaces Burst of Speed) and summon Shadow Warrior (268 -> 417, delay=150)
  drinkRejuvIfNeeded(driver, 50)
  castSelfSkill(driver, 'right', 267, 16)
  console.log(`[k9-ass-shadow] cast 267:Fade (F${driver.frame})`)

  const swFrameStart = driver.frame
  castSelfSkill(driver, 'right', 268, 22)
  console.log(`[k9-ass-shadow] cast 268:Shadow Warrior (417) (F${driver.frame})`)

  // Engage enemies so Shadow Warrior actively fights while we cast Psychic Hammer (253), Cloak of Shadows (264), Mind Blast (273).
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 10, requireLos: true, visitedRooms })
    castSkillAtTarget(driver, 'right', 253, target, 'unit', 20)
  }
  console.log(`[k9-ass-shadow] cast 253:Psychic Hammer x2 (F${driver.frame})`)

  // Cloak of Shadows (264) near enemies
  drinkRejuvIfNeeded(driver, 25)
  const cosTarget = findOrWalkToHostile(driver, { areaId: 2, maxDist: 9, visitedRooms })
  castSkillAtTarget(driver, 'right', 264, cosTarget, 'location', 22)
  console.log(`[k9-ass-shadow] cast 264:Cloak of Shadows (F${driver.frame})`)

  // Mind Blast (273) x4 on monsters (stun + conversion + 0x6FCB8950 fpRemove!)
  for (let c = 0; c < 4; c++) {
    drinkRejuvIfNeeded(driver, 25)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 10, visitedRooms })
    castSkillAtTarget(driver, 'right', 273, target, 'location', 22)
  }
  console.log(`[k9-ass-shadow] cast 273:Mind Blast x4 (F${driver.frame})`)

  // Ensure Shadow Warrior has fought and >= 155 frames elapsed since 268 cast delay (150f).
  const remainingDelay = Math.max(0, swFrameStart + 160 - driver.frame)
  if (remainingDelay > 0) {
    driver.stepFrames(remainingDelay)
  }

  // Summon Shadow Master (279 -> 418, replaces Shadow Warrior, delay=150) & engage fresh enemies!
  drinkRejuvIfNeeded(driver, 50)
  castSelfSkill(driver, 'right', 279, 24)
  console.log(`[k9-ass-shadow] cast 279:Shadow Master (418) (F${driver.frame})`)

  for (let r = 0; r < 3; r++) {
    const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 6, visitedRooms })
    const plr = driver.observePlayer()
    if (chebyshevDist(plr.x, plr.y, target.x, target.y) > 5) {
      driver.walkTo(target.x, target.y, {
        arrivalRadius: 4,
        maxFrames: 50,
        engageBlockingMonsters: false,
      })
    }
    driver.stepFrames(55)
  }
  console.log(`[k9-ass-shadow] Shadow Master combat complete (F${driver.frame})`)

  driver.stepFrames(40)
  return driver.finishAndExport('k9-ass-shadow', {
    description: 'K9-6 Assassin all 8 Shadow Disciplines active skills, Shadow Warrior (417) & Shadow Master (418) (#2100)',
  })
}

function recordAssassinTraps(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-ass-traps.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5500,
  })
  driver.stepFrames(3)

  // In-town buff: Blade Shield (277, InTown=1)
  drinkRejuvIfNeeded(driver, 40)
  castSelfSkill(driver, 'right', 277, 18)
  console.log(`[k9-ass-traps] cast 277:Blade Shield (F${driver.frame})`)

  enterBloodMoor(driver, 'Assassin Traps')
  const visitedRooms = new Set<number>()

  // Direct trap attacks: Fire Blast (251), Shock Web (256, dly=15), Blade Fury (266)
  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 9, requireLos: true, visitedRooms })
    castSkillAtTarget(driver, 'right', 251, target, 'location', 18)
  }
  console.log(`[k9-ass-traps] cast 251:Fire Trauma x2 (F${driver.frame})`)

  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 9, requireLos: true, visitedRooms })
    castSkillAtTarget(driver, 'right', 256, target, 'location', 22)
  }
  console.log(`[k9-ass-traps] cast 256:Shock Field x2 (F${driver.frame})`)

  for (let c = 0; c < 2; c++) {
    drinkRejuvIfNeeded(driver, 15)
    const target = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 9, requireLos: true, visitedRooms })
    castSkillAtTarget(driver, 'right', 266, target, 'location', 22)
  }
  console.log(`[k9-ass-traps] cast 266:Blade Fury x2 (F${driver.frame})`)

  // Blade Sentinel (257 -> 413:bladecreeper, MonAI 102, delay=50)
  drinkRejuvIfNeeded(driver, 25)
  const bsTarget = findOrWalkToHostile(driver, { areaId: 2, minDist: 2, maxDist: 9, requireLos: true, visitedRooms })
  castSkillAtTarget(driver, 'right', 257, bsTarget, 'location', 60)
  console.log(`[k9-ass-traps] cast 257:Blade Sentinel (413) (F${driver.frame})`)

  // Deploy 4 distinct sentries near live enemies:
  // 261 Charged Bolt Sentry (411), 262 Wake of Fire (410), 271 Lightning Sentry (412), 272 Inferno Sentry (415)
  const sentryPlan: readonly { readonly id: number; readonly name: string }[] = [
    { id: 261, name: 'Charged Bolt Sentry (411)' },
    { id: 262, name: 'Wake of Fire Sentry (410)' },
    { id: 271, name: 'Lightning Sentry (412)' },
    { id: 272, name: 'Inferno Sentry (415)' },
  ]
  for (const s of sentryPlan) {
    drinkRejuvIfNeeded(driver, 30)
    const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 7, visitedRooms })
    castSkillAtTarget(driver, 'right', s.id, target, 'location', 18)
    console.log(`[k9-ass-traps] placed ${s.id}:${s.name} (F${driver.frame})`)
  }

  // Let the 4 sentries actively fire and kill at least 1 enemy so fresh corpses exist for Death Sentry!
  for (let w = 0; w < 6; w++) {
    driver.stepFrames(25)
    if (listCorpsesInArea(driver, 2).length > 0 && w >= 2) break
  }
  console.log(`[k9-ass-traps] sentries engaged (F${driver.frame}, corpses=${listCorpsesInArea(driver, 2).length})`)

  // If no corpse yet, kill one monster with Fire Blast so Death Sentry can definitely detonate a corpse!
  if (listCorpsesInArea(driver, 2).length === 0) {
    for (let k = 0; k < 6 && listCorpsesInArea(driver, 2).length === 0; k++) {
      drinkRejuvIfNeeded(driver, 15)
      const target = findOrWalkToHostile(driver, { areaId: 2, maxDist: 8, requireLos: true, visitedRooms })
      castSkillAtTarget(driver, 'right', 251, target, 'location', 18)
    }
  }

  // Place TWO Death Sentries (276 -> 416:deathsentry, MonAI 104) right by corpses & hostiles!
  // Note: With 4 sentries (+ optionally Blade Sentinel) already up, placing 2 Death Sentries exercises
  // the 5-trap cap overwrite (oldest sentry removed) AND Death Sentry lightning + corpse explosion!
  for (let d = 0; d < 2; d++) {
    drinkRejuvIfNeeded(driver, 30)
    const corpses = listCorpsesInArea(driver, 2)
    const hostiles = listHostilesInArea(driver, 2)
    const anchor = corpses[0] ?? hostiles[0] ?? findOrWalkToHostile(driver, { areaId: 2, maxDist: 8, visitedRooms })
    if (chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, anchor.x, anchor.y) > 7) {
      driver.walkTo(anchor.x, anchor.y, {
        arrivalRadius: 4,
        maxFrames: 60,
        engageBlockingMonsters: false,
      })
    }
    castSkillAtTarget(driver, 'right', 276, anchor, 'location', 22)
  }
  console.log(`[k9-ass-traps] placed 276:Death Sentry (416) x2 (F${driver.frame})`)

  // Place one more Lightning Sentry to guarantee >5 total sentries active -> 5-trap cap overwrite!
  drinkRejuvIfNeeded(driver, 30)
  const capTarget = findOrWalkToHostile(driver, { areaId: 2, maxDist: 8, visitedRooms })
  castSkillAtTarget(driver, 'right', 271, capTarget, 'location', 20)
  console.log(`[k9-ass-traps] placed extra 271:Lightning Sentry for 5-trap cap overwrite (F${driver.frame})`)

  // Step frames so Death Sentries fire lightning + corpse explosions cleanly.
  driver.stepFrames(110)
  return driver.finishAndExport('k9-ass-traps', {
    description: 'K9-6 Assassin all 10 Traps skills, Blade Sentinel (413), all 5 sentries (410..412,415,416), 5-trap cap & Death Sentry CE (#2100)',
  })
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: ExpJobKey | undefined
  let runOracle = true
  let allowDiverged = false

  const validKeys = new Set<ExpJobKey>([
    'dru-elemental',
    'dru-shapeshift',
    'dru-summon',
    'ass-martial',
    'ass-shadow',
    'ass-traps',
  ])

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]! as ExpJobKey
      if (!validKeys.has(val)) {
        throw new Error(`Invalid --only value "${val}" (expected one of ${[...validKeys].join('|')})`)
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
    readonly key: ExpJobKey
    readonly name: string
    readonly run: () => ReturnType<typeof recordDruidElemental>
  }[] = [
    { key: 'dru-elemental', name: 'k9-dru-elemental', run: () => recordDruidElemental(resolveAreaBootstrap) },
    { key: 'dru-shapeshift', name: 'k9-dru-shapeshift', run: () => recordDruidShapeshift(resolveAreaBootstrap) },
    { key: 'dru-summon', name: 'k9-dru-summon', run: () => recordDruidSummon(resolveAreaBootstrap) },
    { key: 'ass-martial', name: 'k9-ass-martial', run: () => recordAssassinMartial(resolveAreaBootstrap) },
    { key: 'ass-shadow', name: 'k9-ass-shadow', run: () => recordAssassinShadow(resolveAreaBootstrap) },
    { key: 'ass-traps', name: 'k9-ass-traps', run: () => recordAssassinTraps(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-exp-classes-rec-'))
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
              issue: 2100,
              cellId: job.name,
              group: 'K9-EXP',
              frozenAt: 'k9-issue-2100',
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
  console.error('[record-k9-expansion-classes] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
