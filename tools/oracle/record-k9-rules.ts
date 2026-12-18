#!/usr/bin/env npx tsx
/**
 * `#2104` (`[K9-10]`) — Deterministic Bot Recording Harness for Nightmare & Hell Ruleset Parity
 * (`group: 'K9-RULES'`, shard `k9-rules`):
 *
 * Exercises all 7 Nightmare (`difficulty=1`) & Hell (`difficulty=2`) ruleset mechanics against real
 * 1.13c DLLs (`D2Game.dll` + `D2Common.dll`) with zero-divergence OOF lockstep verification:
 *
 *  1. `k9-rules-nm-resists-leech-chill-static` (`difficulty=1`, `seed=12347`, `k9-rules-nm-combat.d2s`):
 *     - NM player resist penalty (`-40%`, `80%` fire cap via `xvb`, `75%` others, `damageresist` exempt)
 *     - Static Field `33%` NM HP floor (`DifficultyLevels.StaticFieldMin = 33`)
 *     - Chill `1/2` NM duration (`DifficultyLevels.MonsterColdDivisor = 2`)
 *     - Life & Mana Leech `1/2` NM (`LifeStealDivisor = 2`, `ManaStealDivisor = 2`)
 *     - NM 2-UMod Random Uniques (`L35` `c122 [18:CE, 26:TP]` death Frost Nova & `c61 [7:Cursed, 17:LE]` bolts)
 *  2. `k9-rules-hell-sorc-immunes-chill-static` (`difficulty=2`, `seed=12345`, `k9-hell-sorc-a1-a5.d2s`):
 *     - Hell player resist penalty (`-100%`, `131 - 100 = 31%` effective, `damageresist` exempt)
 *     - Unbroken Cold Immune (`c43`/`c28`) taking `0` dmg/chill despite Cold Mastery `-85%` (`passive_cold_pierce`)
 *     - Unbroken Fire Immune (`c19`) taking `0` dmg from Fire Ball
 *     - Static Field `50%` Hell HP floor (`DifficultyLevels.StaticFieldMin = 50`)
 *     - Chill `1/4` Hell duration (`DifficultyLevels.MonsterColdDivisor = 4`)
 *     - Hell 3-UMod Random Unique (`L74` `c56 [25:Mana Burn, 6:Extra Fast, 17:LE]`)
 *  3. `k9-rules-hell-pal-conviction-leech` (`difficulty=2`, `seed=12345`, `k9-rules-hell-pal-conviction.d2s`):
 *     - Paladin `123:Conviction` `1/5` immunity breaking (`trunc(red / 5)`) on Hell Lightning Immune (`L4` `c160`/`c0`)
 *       followed by `121:Fist of the Heavens` landing post-break lightning damage vs `0` pre-break
 *     - Hell `1/3` Life & Mana Leech (`LifeStealDivisor = 3`, `ManaStealDivisor = 3`) with `7cr` Lightsabre + `xh9`/`zlb`/`uvg`
 *     - Hell Act 5 `L111` Eldritch pack (`SU#58 c453`) combat (real Hell Fire Enchanted `#9` SuperUnique death CE
 *       `t3:117 monstercorpseexplode` is verified on Hephasto `SU#30` in `k9-rules-hell-hellforge`)
 *  4. `k9-rules-hell-nec-curses-break` (`difficulty=2`, `seed=12347`, `k9-rules-hell-nec-curses.d2s`):
 *     - Necromancer `66:Amplify Damage` (`-100% -> -20%`) and `87:Decrepify` (`-50% -> -10%`) breaking
 *       Hell Physical Immune (`L43` `c87` Swarm `ResDm(H) = 100%`) vs `0` physical damage unbroken
 *     - Necromancer `91:Lower Resist` (`-62% -> -12%`) breaking Hell Poison Immune (`L43` `c17` `Po110` / `L4` `c15` `Po100`),
 *       proving `7gw` Death's Web `passive_pois_pierce` (`-40..-50%`) does `0` unbroken and applies at FULL strength post-break
 *     - Hell 3-UMod Cold+Fire Enchanted & triple-immunity cap (`L43` `c87 [18,26,9]` / `c111 [28,8,18]`)
 *  5. `k9-rules-nm-death-xp-corpse` (`difficulty=1`, `seed=12345`, `k9-rules-nm-death-xp.d2s`):
 *     - NM `5%` death XP loss (`0x6FC57730`) -> `C2S 0x41` respawn -> walk back -> `C2S 0x13` corpse recovery (`75%` lost XP + gear)
 *  6. `k9-rules-hell-death-xp-corpse` (`difficulty=2`, `seed=12345`, `k9-rules-hell-death-xp.d2s`):
 *     - Hell `10%` death XP loss (`0x6FC57730`) -> `C2S 0x41` respawn -> walk back -> `C2S 0x13` corpse recovery (`75%` lost XP + gear)
 *  7. `k9-rules-nm-hellforge` (`difficulty=1`, `seed=12345`, `k9-nm-a4-hellforge.d2s`):
 *     - Cain `0x2A7` spare `mss` -> `L107` kill Hephasto -> smash Soulstone (`S2C 0x89 0x0E`) -> NM rune `r12..r22` + gems -> Cain `0x2A8`
 *  8. `k9-rules-hell-hellforge` (`difficulty=2`, `seed=12345`, `k9-hell-a4-hellforge.d2s`):
 *     - Cain `0x2A7` spare `mss` -> `L107` kill Hephasto -> smash Soulstone (`S2C 0x89 0x0E`) -> Hell rune `r15..r25` + gems -> Cain `0x2A8`
 *  9. `k9-rules-nm-ancients-guard` (`difficulty=1`, `seed=12357`, `k9-rules-nm-ancients-lv35.d2s`):
 *     - Lv35 `< 40` NM Ancients guard on `L120` (`w39 === 0`, WSK Gate `547` refused, Altar `546` + `0x4E22` keeps `w39 === 0`)
 * 10. `k9-rules-hell-ancients-guard` (`difficulty=2`, `seed=12357`, `k9-rules-hell-ancients-lv55.d2s`):
 *     - Lv55 `< 60` Hell Ancients guard on `L120` (`w39 === 0`, WSK Gate `547` refused, Altar `546` + `0x4E22` keeps `w39 === 0`)
 *
 * Usage:
 *   ORACLE_BUILD=... npx tsx tools/oracle/record-k9-rules.ts [--only <key>] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { STATLIST_GetUnitStat113c, STATES_CheckState113c } from '../../src/server/common/statlist.ts'
import { registerFrameDmgObserver113c, type FrameDmgEvent113c } from '../../src/server/game/frame-observers-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import type { LocalAreaBootstrapResolver, ServerEvent } from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeInteractWithEntity,
  encodeLeftSkillOnUnit,
  encodeNpcQuestMessage,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeShiftLeftSkillOnUnit,
  encodeUseInventoryItem,
  equipQuestWeaponAndOperateObject,
  findPath,
  hasClearLine,
  interactWithNpcService,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  resolveCatalogGoalRunner,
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

const DEFAULT_SEED = 12345
const NM_COMBAT_SEED = 12347
const HELL_CURSES_SEED = 12347
const ANCIENTS_SUMMIT_SEED = 12357

const PLRMODE_DEAD = 17
const STATE_POISON = 2
const STATE_AMPLIFYDAMAGE = 9
const STATE_COLD = 11
const STATE_CONVICTION = 28
const STATE_DECREPIFY = 60
const STATE_LOWERRESIST = 61

const NPC_CAIN_ACT4 = 246
const MON_HEPHASTO = 409
const OBJ_HELLFORGE = 376
const OBJ_ANCIENTS_ALTAR = 546
const OBJ_ANCIENTS_DOOR = 547
const ANCIENT_MONSTER_CLASSES: ReadonlySet<number> = new Set([540, 541, 542])
const SCROLL_ALTAR_WAKE = 0x4e22
const SCROLL_A4Q2_CAIN_SOULSTONE = 0x2a7
const SCROLL_A4Q2_CAIN_COMPLETE = 0x2a8
const L103_CAIN: ObservedPoint = { x: 5021, y: 5028 }
const L103_WAYPOINT: ObservedPoint = { x: 5044, y: 5019 }
const L109_WAYPOINT: ObservedPoint = { x: 5114, y: 5069 }
const L107_SAFE_MIN_Y = 5875

function readMonPtr(driver: BotDriver, unitId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  return SUNIT_GetServerUnit113c(m, pGame, 1, unitId) >>> 0
}

function readMonStat(driver: BotDriver, unitId: number, statId: number): number {
  const ptr = readMonPtr(driver, unitId)
  if (ptr === 0) return 0
  return STATLIST_GetUnitStat113c(driver.adapter.bridge.m, ptr, statId, 0) | 0
}

function monHasState(driver: BotDriver, unitId: number, stateId: number): boolean {
  const ptr = readMonPtr(driver, unitId)
  if (ptr === 0) return false
  return STATES_CheckState113c(driver.adapter.bridge.m, ptr, stateId) !== 0
}

function readMonUMods(driver: BotDriver, unitId: number): { readonly flags: number; readonly umods: readonly number[] } {
  const ptr = readMonPtr(driver, unitId)
  if (ptr === 0) return { flags: 0, umods: [] }
  const m = driver.adapter.bridge.m
  const pMD = m.u32((ptr + 0x14) >>> 0) >>> 0
  if (pMD === 0) return { flags: 0, umods: [] }
  const flags = m.u8((pMD + 0x16) >>> 0)
  const umods: number[] = []
  for (let i = 0; i < 9; i++) {
    const u = m.u8((pMD + 0x1c + i) >>> 0)
    if (u > 4) umods.push(u)
  }
  return { flags, umods }
}

function readPlayerExp(driver: BotDriver): number {
  const m = driver.adapter.bridge.m
  const p = driver.adapter.handle.getPlayerPtr()
  return STATLIST_GetUnitStat113c(m, p, 13, 0) >>> 0
}

function drinkRejuvIfLow(driver: BotDriver, minHpPct = 60, minMana = 30): void {
  const plr = driver.observePlayer()
  if (plr.hp <= 0 || plr.animMode === 0 || plr.animMode === PLRMODE_DEAD) return
  const needHp = plr.maxHp > 0 && plr.hp * 100 < plr.maxHp * minHpPct
  const needMana = plr.mana < minMana
  if (!needHp && !needMana) return
  const items = readPlayerInventoryItems(driver.adapter)
  const rejuv = items.find((it) => it.isInventory && (it.code.trim() === 'rvl' || it.code.trim() === 'rvs'))
  if (rejuv !== undefined) {
    driver.sendC2S(encodeUseInventoryItem(rejuv.unitId, plr.x, plr.y))
    driver.stepFrames(2)
    return
  }
  driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 50 })
}

function waitWaypointCooldown(driver: BotDriver): void {
  const rem = driver.observePlayer().waypointCooldownRemainingMs
  if (rem > 0) {
    driver.stepFrames(Math.ceil(rem / 40) + 4, () => driver.observePlayer().waypointCooldownRemainingMs === 0)
  }
}

function takeWp(driver: BotDriver, destLevelId: number): void {
  waitWaypointCooldown(driver)
  const ok = driver.useWaypoint(destLevelId, { maxFrames: 360 })
  if (!ok || driver.currentAreaId !== destLevelId) {
    const p = driver.observePlayer()
    const wp = readActiveUnits(driver.adapter).objects.find((o) => o.isWaypoint && o.levelId === p.areaId)
    throw new Error(
      `Failed WP to L${destLevelId} (now in L${driver.currentAreaId} F${driver.frame} hp=${p.hp}/${p.maxHp} mode=${p.animMode} pos=${p.x},${p.y} cd=${p.waypointCooldownRemainingMs} wp=${wp ? `${wp.classId}@${wp.x},${wp.y}(m=${wp.animMode})` : 'none'})`,
    )
  }
  driver.stepFrames(4)
}

function listLivingHostiles(driver: BotDriver, areaId: number): ObservedMonster[] {
  const plr = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter((m) => m.levelId === areaId && m.isHostile && m.isKillable && !m.isDead && m.hp > 0)
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
}

function findMatchingHostile(
  driver: BotDriver,
  areaId: number,
  pred: (m: ObservedMonster) => boolean,
  maxRooms = 14,
  useTeleport = false,
): ObservedMonster | undefined {
  const check = () => listLivingHostiles(driver, areaId).find(pred)
  let found = check()
  if (found !== undefined) return found
  const p0 = driver.observePlayer()
  const rooms = [...readGeneratedLevelRooms(driver.adapter, areaId)].sort(
    (a, b) =>
      distSq(p0.x, p0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
      distSq(p0.x, p0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
  )
  for (const r of rooms.slice(0, maxRooms)) {
    if (driver.frame + 60 >= driver.maxFrames) break
    drinkRejuvIfLow(driver, 75, 30)
    const pt = { x: r.subX + (r.subW >> 1), y: r.subY + (r.subH >> 1) }
    if (useTeleport) {
      navigateFrontierInLevel(driver, areaId, pt, {
        useTeleport: true,
        maxFrames: 110,
        stopWhen: () => check() !== undefined || chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, pt.x, pt.y) <= 10,
      })
    } else {
      driver.walkTo(pt.x, pt.y, {
        arrivalRadius: 8,
        maxFrames: 85,
        allowedLevelIds: new Set([areaId]),
        engageBlockingMonsters: false,
        stopWhen: () => check() !== undefined,
      })
    }
    found = check()
    if (found !== undefined) return found
  }
  return check()
}

function approachMonster(
  driver: BotDriver,
  unitId: number,
  areaId: number,
  radius: number,
  maxFrames = 140,
  minHpPct = 75,
): ObservedMonster | undefined {
  const get = () => readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === unitId && !m.isDead && m.hp > 0)
  for (let pass = 0; pass < 4; pass++) {
    drinkRejuvIfLow(driver, Math.max(minHpPct + 1, 76), 30)
    const mon = get()
    if (mon === undefined) return undefined
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === PLRMODE_DEAD) return undefined
    const grid = readLoadedCollisionGrid(driver.adapter)
    if (
      chebyshevDist(p.x, p.y, mon.x, mon.y) <= radius &&
      (radius <= 3 || hasClearLine(grid, p.x, p.y, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C))
    ) {
      return mon
    }
    driver.walkTo(mon.x, mon.y, {
      arrivalRadius: Math.max(1, radius - 1),
      maxFrames: Math.min(maxFrames, 65),
      allowedLevelIds: new Set([areaId]),
      engageBlockingMonsters: false,
      stopWhen: () => {
        const cur = get()
        if (cur === undefined) return true
        const pp = driver.observePlayer()
        if (pp.hp <= 0 || (pp.maxHp > 0 && pp.hp * 100 < pp.maxHp * minHpPct)) return true
        return chebyshevDist(pp.x, pp.y, cur.x, cur.y) <= Math.max(2, radius - 1)
      },
    })
  }
  return get()
}

function killMonsterWithDualSorc(
  driver: BotDriver,
  unitId: number,
  areaId: number,
  maxVolleys = 28,
  opts: { readonly minY?: number | undefined; readonly kiteDist?: number | undefined } = {},
): boolean {
  const kiteDist = opts.kiteDist ?? 8
  for (let v = 0; v < maxVolleys && driver.frame + 40 < driver.maxFrames; v++) {
    drinkRejuvIfLow(driver, 80, 35)
    const pNow = driver.observePlayer()
    if (pNow.hp <= 0 || pNow.animMode === 0 || pNow.animMode === PLRMODE_DEAD) return false
    const mon = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === unitId)
    if (mon === undefined || mon.isDead || mon.hp <= 0) return true
    const fireRes = readMonStat(driver, unitId, 39)
    const coldRes = readMonStat(driver, unitId, 43)
    const lightRes = readMonStat(driver, unitId, 41)
    const d = chebyshevDist(pNow.x, pNow.y, mon.x, mon.y)

    // Kite away if target boss OR any nearby hostile is within `kiteDist` (critical for NM/Hell Hephasto!).
    const nearbyThreats = listLivingHostiles(driver, areaId).filter(
      (m) => chebyshevDist(pNow.x, pNow.y, m.x, m.y) <= kiteDist,
    )
    if (d < kiteDist || nearbyThreats.length > 0) {
      const grid = readLoadedCollisionGrid(driver.adapter)
      const threat = nearbyThreats[0] ?? mon
      const dx = pNow.x - threat.x
      const dy = pNow.y - threat.y
      const len = Math.max(1, Math.hypot(dx, dy))
      let bestTile: ObservedPoint | null = null
      let bestScore = -1e9
      for (const rad of [13, 10, 15]) {
        for (const ang of [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.2, -2.2, Math.PI]) {
          const ca = Math.cos(ang)
          const sa = Math.sin(ang)
          const rx = (dx * ca - dy * sa) / len
          const ry = (dx * sa + dy * ca) / len
          const tx = Math.round(pNow.x + rx * rad)
          const ty = Math.round(pNow.y + ry * rad)
          if (opts.minY !== undefined && ty < opts.minY) continue
          const mask = grid.getMask(tx, ty)
          if (mask === null || (mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0 || grid.getLevelIdAt(tx, ty) !== areaId) continue
          const distBoss = chebyshevDist(tx, ty, mon.x, mon.y)
          if (distBoss > 18 || distBoss < 6) continue
          let minThreatDist = 30
          for (const th of nearbyThreats) {
            const td = chebyshevDist(tx, ty, th.x, th.y)
            if (td < minThreatDist) minThreatDist = td
          }
          const losBonus = hasClearLine(grid, tx, ty, mon.x, mon.y, MISSILE_LOS_COLLIDE_MASK_113C) ? 50 : 0
          const score = minThreatDist * 10 + losBonus - Math.abs(distBoss - 12) * 2
          if (score > bestScore) {
            bestScore = score
            bestTile = { x: tx, y: ty }
          }
        }
      }
      if (bestTile !== null) {
        if (pNow.mana >= 24 && pNow.learnedSkills.some((s) => s.skillId === 54 && s.level > 0)) {
          driver.selectSkill('right', 54)
          driver.sendC2S(encodeRightSkillOnLocation(bestTile.x, bestTile.y))
          driver.stepFrames(10)
        } else {
          driver.walkTo(bestTile.x, bestTile.y, { arrivalRadius: 2, maxFrames: 26, allowedLevelIds: new Set([areaId]) })
        }
        drinkRejuvIfLow(driver, 80, 35)
      }
    }

    // Static Field opener when target is healthy, safe distance, & not Lightning Immune.
    const pPost = driver.observePlayer()
    if (pPost.hp <= 0) return false
    const dPost = chebyshevDist(pPost.x, pPost.y, mon.x, mon.y)
    if (v <= 3 && lightRes < 100 && mon.maxHp > 0 && mon.hp * 100 > mon.maxHp * 55 && dPost <= 11 && dPost >= 5) {
      driver.selectSkill('right', 42)
      driver.sendC2S(encodeRightSkillOnLocation(mon.x, mon.y))
      driver.stepFrames(12)
      continue
    }

    const useOrb = fireRes >= 100 || (coldRes < 100 && coldRes <= fireRes)
    const skillId = useOrb ? 64 : 47
    const ready = approachMonster(driver, unitId, areaId, 14, 50)
    if (ready === undefined) return true
    const pReady = driver.observePlayer()
    if (chebyshevDist(pReady.x, pReady.y, ready.x, ready.y) > 20) {
      driver.stepFrames(8)
      break
    }
    const stepAtLeastOne = (frames: number, stopWhen: () => boolean): void => {
      driver.stepFrames(1)
      if (frames > 1) driver.stepFrames(frames - 1, stopWhen)
    }
    driver.selectSkill('right', skillId)
    if (skillId === 64) {
      driver.sendC2S(encodeRightSkillOnLocation(ready.x, ready.y))
      stepAtLeastOne(11, () => driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 78)
      // Immediately Teleport-kite during the remaining 16f Frozen Orb cast delay so fast bosses (Hell Hephasto!) can never close in!
      drinkRejuvIfLow(driver, 82, 35)
      const pAfterCast = driver.observePlayer()
      const mAfterCast = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === unitId)
      if (
        pAfterCast.hp > 0 &&
        mAfterCast !== undefined &&
        !mAfterCast.isDead &&
        pAfterCast.mana >= 24 &&
        pAfterCast.learnedSkills.some((s) => s.skillId === 54 && s.level > 0) &&
        chebyshevDist(pAfterCast.x, pAfterCast.y, mAfterCast.x, mAfterCast.y) <= kiteDist + 4
      ) {
        const grid2 = readLoadedCollisionGrid(driver.adapter)
        const dx2 = pAfterCast.x - mAfterCast.x
        const dy2 = pAfterCast.y - mAfterCast.y
        const len2 = Math.max(1, Math.hypot(dx2, dy2))
        let escapeTile: ObservedPoint | null = null
        let escapeScore = -1e9
        for (const rad of [13, 10, 15]) {
          for (const ang of [0, 0.6, -0.6, 1.2, -1.2, 2.0, -2.0]) {
            const tx = Math.round(pAfterCast.x + ((dx2 * Math.cos(ang) - dy2 * Math.sin(ang)) / len2) * rad)
            const ty = Math.round(pAfterCast.y + ((dx2 * Math.sin(ang) + dy2 * Math.cos(ang)) / len2) * rad)
            if (opts.minY !== undefined && ty < opts.minY) continue
            const mk = grid2.getMask(tx, ty)
            if (mk === null || (mk & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0 || grid2.getLevelIdAt(tx, ty) !== areaId) continue
            const db = chebyshevDist(tx, ty, mAfterCast.x, mAfterCast.y)
            if (db < kiteDist || db > 18) continue
            const sc = db * 5 + (hasClearLine(grid2, tx, ty, mAfterCast.x, mAfterCast.y, MISSILE_LOS_COLLIDE_MASK_113C) ? 40 : 0)
            if (sc > escapeScore) {
              escapeScore = sc
              escapeTile = { x: tx, y: ty }
            }
          }
        }
        if (escapeTile !== null) {
          driver.selectSkill('right', 54)
          driver.sendC2S(encodeRightSkillOnLocation(escapeTile.x, escapeTile.y))
          stepAtLeastOne(15, () => driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 78)
        } else {
          stepAtLeastOne(16, () => driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 78)
        }
      } else {
        stepAtLeastOne(16, () => driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 78)
      }
    } else {
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, ready.unitId))
      stepAtLeastOne(12, () => driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 75)
    }
  }
  const after = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === unitId)
  return after === undefined || after.isDead || after.hp <= 0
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
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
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
      stopWhen: () => driver.currentAreaId === targetLevelId,
    })
    if (driver.frame === prevFrame) driver.stepFrames(2)
  }
  return driver.currentAreaId === targetLevelId
}

function navigateFrontierInLevel(
  driver: BotDriver,
  levelId: number,
  target: ObservedPoint | (() => ObservedPoint),
  opts: {
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly minY?: number | undefined
    readonly useTeleport?: boolean | undefined
  },
): boolean {
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + Math.max(0, opts.maxFrames | 0))
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const inLevel = (x: number, y: number): boolean =>
    (opts.minY === undefined || y >= opts.minY) &&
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
    drinkRejuvIfLow(driver, opts.useTeleport ? 78 : 62, opts.useTeleport ? 40 : 30)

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

    // Optional Teleport hop along the BFS walkable path toward `goal` for fast, safe crossing (`L107` / `L118`).
    if (opts.useTeleport === true && curPlr.mana >= 16) {
      const tpPath = findPath(grid, { x: curPlr.x, y: curPlr.y }, goal, {
        arrivalRadius: 4,
        maxNodes: 20000,
        allowedLevelIds: allowed,
      })
      let tpDest: ObservedPoint | null = null
      const pts = tpPath.path
      for (let i = pts.length - 1; i >= 0; i--) {
        const pt = pts[i]!
        const d = chebyshevDist(curPlr.x, curPlr.y, pt.x, pt.y)
        if (d >= 5 && d <= 15 && inLevel(pt.x, pt.y)) {
          const pm = grid.getMask(pt.x, pt.y)
          if (pm !== null && (pm & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) {
            tpDest = pt
            break
          }
        }
      }
      if (tpDest === null) {
        const distToGoal = chebyshevDist(curPlr.x, curPlr.y, goal.x, goal.y)
        if (distToGoal >= 5 && distToGoal <= 15 && inLevel(goal.x, goal.y)) {
          const gMask = grid.getMask(goal.x, goal.y)
          if (gMask !== null && (gMask & PLAYER_MOVE_COLLIDE_MASK_113C) === 0) tpDest = goal
        }
      }
      if (tpDest !== null) {
        driver.selectSkill('right', 54)
        let moved = false
        for (let t = 0; t < 2 && !moved; t++) {
          const beforeTp = driver.observePlayer()
          if (beforeTp.hp <= 0) return false
          drinkRejuvIfLow(driver, 78, 35)
          driver.sendC2S(encodeRightSkillOnLocation(tpDest.x, tpDest.y))
          driver.stepFrames(11, () => {
            const p = driver.observePlayer()
            return p.x !== beforeTp.x || p.y !== beforeTp.y || p.hp <= 0
          })
          const pAfterTp = driver.observePlayer()
          if (pAfterTp.x !== beforeTp.x || pAfterTp.y !== beforeTp.y) {
            moved = true
            visited.add(bucketKey(pAfterTp.x, pAfterTp.y, bucket))
            stalls = 0
            prevX = pAfterTp.x
            prevY = pAfterTp.y
          }
        }
        if (moved) continue
      }
    }

    const distBefore = chebyshevDist(curPlr.x, curPlr.y, goal.x, goal.y)
    driver.walkTo(goal.x, goal.y, {
      arrivalRadius: 4,
      maxFrames: Math.min(90, Math.max(0, endFrame - driver.frame)),
      engageBlockingMonsters: false,
      allowedLevelIds: allowed,
      stopWhen: () => {
        if (opts.stopWhen()) return true
        const p = driver.observePlayer()
        return p.hp <= 0 || (p.maxHp > 0 && p.hp * 100 < p.maxHp * 75)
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

// ---------------------------------------------------------------------------
// 1. k9-rules-nm-resists-leech-chill-static (difficulty=1, seed=12347)
// ---------------------------------------------------------------------------
function recordNmResistsLeechChillStatic(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-rules-nm-combat.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: NM_COMBAT_SEED,
    difficulty: 1,
    resolveAreaBootstrap,
    maxFrames: 4200,
  })
  driver.stepFrames(3)

  // Stage A: L35 Catacombs L2 NM (`seed=12347`) FIRST (fresh RNG -> guaranteed 2-UMod `[18:CE, 26:TP]` & `[7:Cursed, 17:LE]`).
  const pInit = driver.observePlayer()
  if (pInit.learnedSkills.some((s) => s.skillId === 40 && s.level > 0)) {
    driver.selectSkill('right', 40)
    driver.sendC2S(encodeRightSkillOnLocation(pInit.x, pInit.y))
    driver.stepFrames(12)
  }
  takeWp(driver, 35)
  const l35WpPos = { x: driver.observePlayer().x, y: driver.observePlayer().y }
  const ceBoss =
    findMatchingHostile(
      driver,
      35,
      (m) => {
        const info = readMonUMods(driver, m.unitId)
        return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.includes(18)
      },
      36,
      true,
    ) ??
    findMatchingHostile(
      driver,
      35,
      (m) => {
        const info = readMonUMods(driver, m.unitId)
        return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.length === 2
      },
      36,
      true,
    )
  if (ceBoss === undefined) throw new Error('NM L35: 2-UMod random unique not found')
  const ceUmods = readMonUMods(driver, ceBoss.unitId).umods
  const ceKilled = killMonsterWithDualSorc(driver, ceBoss.unitId, 35, 28)
  driver.stepFrames(18) // capture Cold Enchanted death Frost Nova missiles!
  const leBoss = findMatchingHostile(
    driver,
    35,
    (m) => {
      const info = readMonUMods(driver, m.unitId)
      return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.includes(17)
    },
    36,
    true,
  )
  let leKilled = false
  if (leBoss !== undefined) {
    leKilled = killMonsterWithDualSorc(driver, leBoss.unitId, 35, 28)
    driver.stepFrames(12)
  }

  // Stage B: Return to L35 WP -> L3 Cold Plains NM — Static Field 33% floor, Chill 1/2, Leech 1/2.
  navigateFrontierInLevel(driver, 35, l35WpPos, {
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, l35WpPos.x, l35WpPos.y) <= 5,
    maxFrames: 700,
    useTeleport: true,
  })
  takeWp(driver, 3)

  // B1: Static Field 33% floor on a full-HP non-Lightning-immune NM monster (`D2Game:0x6FC62EC0`:
  // blocks cast once `curHpWhole <= floor33`, so the last legal cast while `> floor33` takes 25% off
  // and every subsequent cast at `<= floor33` deals EXACTLY 0 damage!).
  const staticMon = findMatchingHostile(
    driver,
    3,
    (m) => m.hp === m.maxHp && m.maxHp > 0 && readMonStat(driver, m.unitId, 41) < 100,
  )
  if (staticMon === undefined) throw new Error('NM L3: no Static Field target found')
  const staticFloorHp = Math.trunc((staticMon.maxHp * 33) / 100)
  approachMonster(driver, staticMon.unitId, 3, 5, 140)
  driver.selectSkill('right', 42) // Static Field
  let staticCasts = 0
  let hpAtFloor = staticMon.maxHp
  for (let c = 0; c < 14; c++) {
    drinkRejuvIfLow(driver, 76, 30)
    const fresh = approachMonster(driver, staticMon.unitId, 3, 4, 50)
    if (fresh === undefined) break
    driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
    driver.stepFrames(12)
    staticCasts++
    const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === staticMon.unitId)
    if (cur !== undefined && cur.hp <= staticFloorHp) {
      hpAtFloor = cur.hp
      break
    }
  }
  // Fire 2 EXTRA Static Field casts while `hp <= staticFloorHp` -> MUST deal 0 damage!
  for (let extra = 0; extra < 2; extra++) {
    drinkRejuvIfLow(driver, 76, 30)
    const fresh = approachMonster(driver, staticMon.unitId, 3, 4, 50)
    if (fresh === undefined) break
    driver.sendC2S(encodeRightSkillOnLocation(fresh.x, fresh.y))
    driver.stepFrames(12)
    staticCasts++
  }
  const afterStatic = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === staticMon.unitId)
  if (
    afterStatic === undefined ||
    afterStatic.hp <= 0 ||
    hpAtFloor > staticFloorHp ||
    hpAtFloor < Math.trunc((staticFloorHp * 70) / 100) ||
    afterStatic.hp < hpAtFloor
  ) {
    throw new Error(
      `NM Static Field 33% floor violated: max=${staticMon.maxHp} floor33=${staticFloorHp} atFloor=${hpAtFloor} afterExtra=${afterStatic?.hp}`,
    )
  }

  // B2: Frost Nova (44) chill 1/2 duration on a chillable NM monster (`coldeffect(N) < 0`).
  const chillMon = findMatchingHostile(
    driver,
    3,
    (m) => m.unitId !== staticMon.unitId && !monHasState(driver, m.unitId, STATE_COLD) && readMonStat(driver, m.unitId, 43) < 100 && m.hp > 0,
  )
  if (chillMon === undefined) throw new Error('NM L3: no chillable monster found')
  let chilledId = -1
  let chillAppliedFrame = -1
  for (let attempt = 0; attempt < 5 && chillAppliedFrame < 0; attempt++) {
    drinkRejuvIfLow(driver, 76, 25)
    const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === chillMon.unitId && !m.isDead && m.hp > 0)
      ?? listLivingHostiles(driver, 3).find((m) => readMonStat(driver, m.unitId, 43) < 100 && !monHasState(driver, m.unitId, STATE_COLD))
    if (cur === undefined) break
    driver.walkTo(cur.x, cur.y, { arrivalRadius: 2, maxFrames: 90, allowedLevelIds: new Set([3]), engageBlockingMonsters: false })
    driver.selectSkill('right', 44) // Frost Nova (low dmg AoE chill, ELen=200 -> /2 in NM)
    const cur2 = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === cur.unitId) ?? cur
    driver.sendC2S(encodeRightSkillOnLocation(cur2.x, cur2.y))
    driver.stepFrames(18, () => {
      const hit = listLivingHostiles(driver, 3).find((m) => monHasState(driver, m.unitId, STATE_COLD))
      if (hit !== undefined) {
        chilledId = hit.unitId
        return true
      }
      return false
    })
    if (chilledId > 0) chillAppliedFrame = driver.frame
  }
  if (chillAppliedFrame < 0) throw new Error('NM L3: failed to chill monster with Frost Nova')
  // Wait for NM 1/2 chill to expire (`MonsterColdDivisor = 2`), stepping away slightly so Frozen Armor doesn't re-chill!
  const chillStartPlr = driver.observePlayer()
  const chillMonPos = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === chilledId)
  if (chillMonPos !== undefined) {
    const dx = chillStartPlr.x - chillMonPos.x
    const dy = chillStartPlr.y - chillMonPos.y
    const len = Math.max(1, Math.hypot(dx, dy))
    driver.walkTo(Math.round(chillStartPlr.x + (dx / len) * 6), Math.round(chillStartPlr.y + (dy / len) * 6), {
      arrivalRadius: 2,
      maxFrames: 20,
      allowedLevelIds: new Set([3]),
      engageBlockingMonsters: false,
    })
  }
  const chillWaitLimit = Math.min(driver.maxFrames - 80, driver.frame + 300)
  while (driver.frame < chillWaitLimit && monHasState(driver, chilledId, STATE_COLD)) {
    drinkRejuvIfLow(driver, 76, 25)
    driver.stepFrames(10, () => !monHasState(driver, chilledId, STATE_COLD))
  }
  const chillEndFrame = monHasState(driver, chilledId, STATE_COLD) ? -1 : driver.frame

  // B3: NM 1/2 Life & Mana Leech via physical melee hit while HP < maxHp & Mana < maxMana.
  // Pick a normal non-immune monster (lower AC, positive Drain(N)) and inspect raw 256th HP/Mana on the exact hit frame.
  let leechMon =
    findMatchingHostile(
      driver,
      3,
      (m) => m.hp > 0 && readMonStat(driver, m.unitId, 36) < 100 && (readMonUMods(driver, m.unitId).flags & 0x08) === 0,
    ) ?? findMatchingHostile(driver, 3, (m) => m.hp > 0 && readMonStat(driver, m.unitId, 36) < 100)
  if (leechMon === undefined) throw new Error('NM L3: no leech target found')
  approachMonster(driver, leechMon.unitId, 3, 2, 120)
  driver.stepFrames(80, () => {
    const p = driver.observePlayer()
    return p.hp < p.maxHp
  })
  const pBeforeLeech = driver.observePlayer()
  if (pBeforeLeech.mana >= pBeforeLeech.maxMana - 20) {
    driver.selectSkill('right', 54) // spend a little mana with in-place Teleport so ML is also observable
    driver.sendC2S(encodeRightSkillOnLocation(pBeforeLeech.x, pBeforeLeech.y))
    driver.stepFrames(10)
  }
  driver.selectSkill('left', 0) // Normal Attack (physical melee with 7dg Wizardspike + xh9/zlb LL+ML)
  const kMem = driver.adapter.bridge.m
  const kPlr = driver.adapter.handle.getPlayerPtr()
  let leeched = false
  let leechHpDeltaRaw = 0
  let leechManaDeltaRaw = 0
  let leechTargetId = leechMon.unitId
  for (let swing = 0; swing < 32 && !leeched; swing++) {
    drinkRejuvIfLow(driver, 45, 15)
    let fresh = approachMonster(driver, leechTargetId, 3, 2, 40)
    if (fresh === undefined) {
      leechMon = findMatchingHostile(driver, 3, (m) => m.hp > 0 && readMonStat(driver, m.unitId, 36) < 100)
      if (leechMon === undefined) break
      leechTargetId = leechMon.unitId
      fresh = approachMonster(driver, leechTargetId, 3, 2, 60)
      if (fresh === undefined) break
    }
    driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, fresh.unitId))
    for (let f = 0; f < 14; f++) {
      const mPrev = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === leechTargetId)
      const hpPrevRaw = STATLIST_GetUnitStat113c(kMem, kPlr, 6, 0) | 0
      const manaPrevRaw = STATLIST_GetUnitStat113c(kMem, kPlr, 8, 0) | 0
      driver.stepFrames(1)
      const mNow = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === leechTargetId)
      const hpNowRaw = STATLIST_GetUnitStat113c(kMem, kPlr, 6, 0) | 0
      const manaNowRaw = STATLIST_GetUnitStat113c(kMem, kPlr, 8, 0) | 0
      const dealtDmg = mPrev !== undefined && (mNow === undefined || mNow.hp < mPrev.hp)
      if (dealtDmg && (hpNowRaw > hpPrevRaw || manaNowRaw > manaPrevRaw + 200)) {
        leechHpDeltaRaw = hpNowRaw - hpPrevRaw
        leechManaDeltaRaw = manaNowRaw - manaPrevRaw
        leeched = true
        break
      }
      if (mNow === undefined) break
    }
  }
  if (!leeched) {
    throw new Error(`NM L3: failed to observe NM 1/2 life/mana leech on mon=${leechTargetId}`)
  }
  drinkRejuvIfLow(driver, 80, 30)

  console.log(
    `[k9-rules-nm-resists-leech-chill-static] ceBoss=${ceBoss.unitId}[${ceUmods.join(',')}](killed=${ceKilled}) leBoss=${leBoss?.unitId ?? 0}(killed=${leKilled}) static=${staticMon.maxHp}->${afterStatic.hp}(floor=${staticFloorHp},casts=${staticCasts}) chill=${chillAppliedFrame}->${chillEndFrame}(dur=${chillEndFrame > 0 ? chillEndFrame - chillAppliedFrame : -1}) leeched=${leeched}(hpRaw=+${leechHpDeltaRaw},manaRaw=+${leechManaDeltaRaw}) F${driver.frame}`,
  )
  driver.stepFrames(8)
  return driver.finishAndExport('k9-rules-nm-resists-leech-chill-static', {
    description:
      'K9-10 Nightmare ruleset parity: -40% player resist penalty, 33% Static Field floor, 1/2 chill duration, 1/2 life/mana leech, and NM 2-UMod random uniques (Cold Enchanted death Frost Nova + Lightning Enchanted bolts, #2104)',
  })
}

// ---------------------------------------------------------------------------
// 2. k9-rules-hell-sorc-immunes-chill-static (difficulty=2, seed=12345)
// ---------------------------------------------------------------------------
function recordHellSorcImmunesChillStatic(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-hell-sorc-a1-a5.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 2,
    resolveAreaBootstrap,
    maxFrames: 4200,
  })
  driver.stepFrames(3)
  const pStartHs = driver.observePlayer()
  if (pStartHs.learnedSkills.some((s) => s.skillId === 40 && s.level > 0)) {
    driver.selectSkill('right', 40)
    driver.sendC2S(encodeRightSkillOnLocation(pStartHs.x, pStartHs.y))
    driver.stepFrames(12)
  }

  // Stage A: L74 Arcane Sanctuary Hell (`seed=12345`) FIRST (fresh RNG -> guaranteed 3-UMod `c56 [25:Mana Burn, 6:Extra Fast, 17:LE]`
  //   + Hell 1/4 chill duration via Frost Nova (44) on tanky non-Cold-Immune `c56` Goatman!).
  takeWp(driver, 74)
  const l74WpPos = { x: driver.observePlayer().x, y: driver.observePlayer().y }

  const hellChillMon = findMatchingHostile(
    driver,
    74,
    (m) => readMonStat(driver, m.unitId, 43) < 100 && !monHasState(driver, m.unitId, STATE_COLD) && m.maxHp >= 1500,
    24,
    true,
  )
  if (hellChillMon === undefined) throw new Error('Hell L74: no tanky non-Cold-Immune monster found for 1/4 chill')
  let hellChilledId = -1
  let chillStart = -1
  for (let attempt = 0; attempt < 5 && chillStart < 0; attempt++) {
    drinkRejuvIfLow(driver, 75, 25)
    const cur = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === hellChillMon.unitId && !m.isDead && m.hp > 0)
      ?? listLivingHostiles(driver, 74).find((m) => readMonStat(driver, m.unitId, 43) < 100 && !monHasState(driver, m.unitId, STATE_COLD))
    if (cur === undefined) break
    driver.walkTo(cur.x, cur.y, { arrivalRadius: 2, maxFrames: 90, allowedLevelIds: new Set([74]), engageBlockingMonsters: false })
    driver.selectSkill('right', 44) // Frost Nova (ELen=200 -> /4 in Hell!)
    const cur2 = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === cur.unitId) ?? cur
    driver.sendC2S(encodeRightSkillOnLocation(cur2.x, cur2.y))
    driver.stepFrames(18, () => {
      const hit = listLivingHostiles(driver, 74).find((m) => monHasState(driver, m.unitId, STATE_COLD))
      if (hit !== undefined) {
        hellChilledId = hit.unitId
        return true
      }
      return false
    })
    if (hellChilledId > 0) chillStart = driver.frame
  }
  if (chillStart < 0) throw new Error(`Hell L74: failed to chill non-Cold-Immune monster ${hellChillMon.unitId}`)
  const hellChillStartPlr = driver.observePlayer()
  const hellChillPos = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === hellChilledId)
  if (hellChillPos !== undefined) {
    const dx = hellChillStartPlr.x - hellChillPos.x
    const dy = hellChillStartPlr.y - hellChillPos.y
    const len = Math.max(1, Math.hypot(dx, dy))
    driver.walkTo(Math.round(hellChillStartPlr.x + (dx / len) * 6), Math.round(hellChillStartPlr.y + (dy / len) * 6), {
      arrivalRadius: 2,
      maxFrames: 20,
      allowedLevelIds: new Set([74]),
      engageBlockingMonsters: false,
    })
  }
  const hellChillLimit = Math.min(driver.maxFrames - 200, driver.frame + 220)
  while (driver.frame < hellChillLimit && monHasState(driver, hellChilledId, STATE_COLD)) {
    drinkRejuvIfLow(driver, 76, 25)
    driver.stepFrames(10, () => !monHasState(driver, hellChilledId, STATE_COLD))
  }
  const chillEnd = monHasState(driver, hellChilledId, STATE_COLD) ? -1 : driver.frame

  const mbLeBoss =
    findMatchingHostile(
      driver,
      74,
      (m) => {
        const info = readMonUMods(driver, m.unitId)
        return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.length >= 3 && info.umods.includes(25)
      },
      45,
      true,
    ) ??
    findMatchingHostile(
      driver,
      74,
      (m) => {
        const info = readMonUMods(driver, m.unitId)
        return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.length >= 3
      },
      45,
      true,
    )
  if (mbLeBoss === undefined) throw new Error('Hell L74: 3-UMod random unique not found')
  const mbUmods = readMonUMods(driver, mbLeBoss.unitId).umods
  approachMonster(driver, mbLeBoss.unitId, 74, 2, 120)
  const manaBeforeMb = driver.observePlayer().mana
  driver.stepFrames(40, () => driver.observePlayer().mana < manaBeforeMb - 30 || driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 65)
  const manaAfterMb = driver.observePlayer().mana
  const bossKilled = killMonsterWithDualSorc(driver, mbLeBoss.unitId, 74, 30)
  driver.stepFrames(14)

  // Stage B: Return to L74 WP -> L3 Cold Plains Hell (`seed=12345`) — verified real-collision
  // unbroken Cold/Fire immune spell hits (with Cold Mastery stat 335 = 85!) + Static 50% floor!
  navigateFrontierInLevel(driver, 74, l74WpPos, {
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, l74WpPos.x, l74WpPos.y) <= 5,
    maxFrames: 700,
    useTeleport: true,
  })
  takeWp(driver, 3)

  const kMemHs = driver.adapter.bridge.m
  const kPlrHs = driver.adapter.handle.getPlayerPtr()
  const cmPierce = STATLIST_GetUnitStat113c(kMemHs, kPlrHs, 335, 0) | 0
  if (cmPierce !== 85) throw new Error(`Hell Sorc expected Cold Mastery stat 335=85, got ${cmPierce}`)

  const closeToTargetWithLos = (unitId: number, maxRange: number): ObservedMonster => {
    const get = () => readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === unitId && !m.isDead && m.hp > 0)
    const initial = get()
    if (initial === undefined) throw new Error(`Hell L3: target uid=${unitId} vanished`)
    const inRangeWithLos = (): boolean => {
      const cur = get()
      if (cur === undefined) return true
      const p = driver.observePlayer()
      const grid = readLoadedCollisionGrid(driver.adapter)
      return (
        chebyshevDist(p.x, p.y, cur.x, cur.y) <= maxRange &&
        (maxRange <= 4 || hasClearLine(grid, p.x, p.y, cur.x, cur.y, MISSILE_LOS_COLLIDE_MASK_113C))
      )
    }
    if (!inRangeWithLos()) {
      navigateFrontierInLevel(driver, 3, { x: initial.x, y: initial.y }, {
        useTeleport: true,
        maxFrames: 180,
        stopWhen: inRangeWithLos,
      })
    }
    if (!inRangeWithLos()) {
      approachMonster(driver, unitId, 3, maxRange, 120, 25)
    }
    const done = get()
    if (done === undefined) throw new Error(`Hell L3: target uid=${unitId} vanished after approach`)
    return done
  }

  const waitCastReady = (maxWait = 32): void => {
    driver.stepFrames(maxWait, () => {
      const p = driver.observePlayer()
      return p.animMode === 1 && STATES_CheckState113c(kMemHs, kPlrHs, 121) === 0
    })
  }

  const stageBHits: Array<{
    readonly frame: number
    readonly phase: 'idle' | 'icebolt' | 'frozenorb' | 'fireball' | 'static'
    readonly ev: FrameDmgEvent113c
    readonly resCo: number
    readonly resFi: number
  }> = []
  let activePhase: 'idle' | 'icebolt' | 'frozenorb' | 'fireball' | 'static' = 'idle'
  registerFrameDmgObserver113c((ev) => {
    if (activePhase !== 'idle' && ev.att[0] === 0 && ev.def[0] === 1 && ((ev.raw[1] ?? 0) & 0x20) === 0) {
      stageBHits.push({
        frame: driver.frame,
        phase: activePhase,
        ev,
        resCo: readMonStat(driver, ev.def[1], 43),
        resFi: readMonStat(driver, ev.def[1], 39),
      })
    }
  })

  let coldImm: ObservedMonster | undefined
  let fireImm: ObservedMonster | undefined
  let staticCasts = 0
  let hellHpAtFloor = 0
  let staticFloor50 = 0
  let iceBoltZeroHits = 0
  let frozenOrbZeroHits = 0
  let fireBallZeroHits = 0
  try {
    // B1: Real-collision Ice Bolt (39 -> t3:59) & Frozen Orb (64 -> t3:261) on unbroken Cold Immune
    // (`ResCo >= 100`, e.g. `c43:corruptrogue1`) despite active Cold Mastery `stat 335 = 85`!
    coldImm = findMatchingHostile(driver, 3, (m) => readMonStat(driver, m.unitId, 43) >= 100 && m.hp === m.maxHp)
    if (coldImm === undefined) throw new Error('Hell L3: no Cold Immune monster found')
    const coldImmInitialHp = new Map(
      listLivingHostiles(driver, 3)
        .filter((m) => readMonStat(driver, m.unitId, 43) >= 100)
        .map((m) => [m.unitId, m.hp] as const),
    )

    activePhase = 'icebolt'
    for (let attempt = 0; attempt < 5; attempt++) {
      const ci = closeToTargetWithLos(coldImm.unitId, attempt < 2 ? 6 : 4)
      waitCastReady(20)
      driver.selectSkill('right', 39) // Ice Bolt (`59:icebolt`)
      driver.sendC2S(encodeRightSkillOnLocation(ci.x, ci.y))
      driver.stepFrames(18, () =>
        stageBHits.some((h) => h.phase === 'icebolt' && h.resCo >= 100 && h.ev.ret === 0),
      )
      iceBoltZeroHits = stageBHits.filter(
        (h) => h.phase === 'icebolt' && h.resCo >= 100 && h.ev.ret === 0 && (h.ev.raw[12] ?? 0) === 0,
      ).length
      if (iceBoltZeroHits >= 1) break
    }
    if (iceBoltZeroHits < 1) {
      throw new Error(`Hell L3 B1: failed to land non-Frozen-Armor Ice Bolt (39) dmg hit on Cold Immune uid=${coldImm.unitId}`)
    }

    activePhase = 'frozenorb'
    for (let attempt = 0; attempt < 2; attempt++) {
      const ci = closeToTargetWithLos(coldImm.unitId, 7)
      waitCastReady(28)
      driver.selectSkill('right', 64) // Frozen Orb (`261:frozenorbbolt`)
      driver.sendC2S(encodeRightSkillOnLocation(ci.x, ci.y))
      driver.stepFrames(30)
      frozenOrbZeroHits = stageBHits.filter(
        (h) => h.phase === 'frozenorb' && h.resCo >= 100 && h.ev.ret === 0 && (h.ev.raw[12] ?? 0) === 0,
      ).length
      if (frozenOrbZeroHits >= 1) break
    }
    if (frozenOrbZeroHits < 1) {
      throw new Error(`Hell L3 B1: failed to land non-Frozen-Armor Frozen Orb (64) dmg hit on Cold Immune uid=${coldImm.unitId}`)
    }
    for (const h of stageBHits) {
      if ((h.phase === 'icebolt' || h.phase === 'frozenorb') && h.resCo >= 100) {
        if (h.ev.ret !== 0 || (h.ev.raw[9] ?? 0) !== 0 || (h.ev.raw[12] ?? 0) !== 0) {
          throw new Error(`Hell Cold Immune uid=${h.ev.def[1]} took cold dmg/chill: ret=${h.ev.ret} cold=${h.ev.raw[9]} clen=${h.ev.raw[12]}`)
        }
        const mNow = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === h.ev.def[1])
        const hp0 = coldImmInitialHp.get(h.ev.def[1])
        if (mNow === undefined || (hp0 !== undefined && mNow.hp !== hp0) || monHasState(driver, h.ev.def[1], STATE_COLD)) {
          throw new Error(`Hell Cold Immune uid=${h.ev.def[1]} HP/cold changed: ${hp0}->${mNow?.hp} cold=${monHasState(driver, h.ev.def[1], STATE_COLD)}`)
        }
      }
    }

    // Let all B1 Frozen Orb shards dissipate cleanly before starting B2 Fire Ball measurements!
    activePhase = 'idle'
    driver.stepFrames(28)

    // B2: Real-collision Fire Ball (47 -> t3:62) on unbroken Fire Immune (`c19`, `ResFi >= 100`, `ResLi < 100`).
    // Prefer `uid=62` if present & full HP (otherwise closest full-HP `c19` Fire Immune).
    fireImm =
      listLivingHostiles(driver, 3).find(
        (m) => m.unitId === 62 && readMonStat(driver, m.unitId, 39) >= 100 && readMonStat(driver, m.unitId, 41) < 100 && m.hp === m.maxHp,
      ) ??
      findMatchingHostile(
        driver,
        3,
        (m) => m.classId === 19 && readMonStat(driver, m.unitId, 39) >= 100 && readMonStat(driver, m.unitId, 41) < 100 && m.hp === m.maxHp,
      )
    if (fireImm === undefined) throw new Error('Hell L3: no Fire Immune c19 monster found')

    for (let attempt = 0; attempt < 5; attempt++) {
      const fi = closeToTargetWithLos(fireImm.unitId, attempt < 2 ? 6 : 4)
      waitCastReady(30)
      const fireImmHpSnap = new Map(
        listLivingHostiles(driver, 3)
          .filter((m) => readMonStat(driver, m.unitId, 39) >= 100)
          .map((m) => [m.unitId, m.hp] as const),
      )
      activePhase = 'fireball'
      driver.selectSkill('right', 47) // Fire Ball (`62:fireball`)
      driver.sendC2S(encodeRightSkillOnLocation(fi.x, fi.y))
      driver.stepFrames(18, () =>
        stageBHits.some((h) => h.phase === 'fireball' && h.resFi >= 100 && h.ev.ret === 0),
      )
      activePhase = 'idle'
      for (const h of stageBHits) {
        if (h.phase === 'fireball' && h.resFi >= 100) {
          if (h.ev.ret !== 0 || (h.ev.raw[4] ?? 0) !== 0) {
            throw new Error(`Hell Fire Immune uid=${h.ev.def[1]} took fire dmg: ret=${h.ev.ret} fire=${h.ev.raw[4]} cold=${h.ev.raw[9]}`)
          }
          const mNow = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === h.ev.def[1])
          const hp0 = fireImmHpSnap.get(h.ev.def[1])
          if (mNow === undefined || (hp0 !== undefined && mNow.hp !== hp0)) {
            throw new Error(`Hell Fire Immune uid=${h.ev.def[1]} HP changed: ${hp0}->${mNow?.hp}`)
          }
        }
      }
      fireBallZeroHits = stageBHits.filter(
        (h) => h.phase === 'fireball' && h.resFi >= 100 && h.ev.ret === 0 && (h.ev.raw[4] ?? 0) === 0,
      ).length
      if (fireBallZeroHits >= 1) break
    }
    if (fireBallZeroHits < 1) {
      throw new Error(`Hell L3 B2: failed to land non-Frozen-Armor Fire Ball (47) dmg hit on Fire Immune uid=${fireImm.unitId}`)
    }

    // B3: Static Field 50% Hell HP floor on non-Lightning-immune (`fireImm` `c19` has `ResLi = 0`!).
    activePhase = 'static'
    staticFloor50 = Math.trunc((fireImm.maxHp * 50) / 100)
    hellHpAtFloor = fireImm.maxHp
    driver.selectSkill('right', 42) // Static Field
    for (let c = 0; c < 18; c++) {
      drinkRejuvIfLow(driver, 76, 30)
      const cur = closeToTargetWithLos(fireImm.unitId, 4)
      driver.selectSkill('right', 42)
      waitCastReady(12)
      const mana0 = driver.observePlayer().mana
      driver.sendC2S(encodeRightSkillOnLocation(cur.x, cur.y))
      driver.stepFrames(12, () => driver.observePlayer().mana < mana0)
      driver.stepFrames(4)
      staticCasts++
      const nowM = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === fireImm!.unitId)
      if (nowM !== undefined && nowM.hp <= staticFloor50) {
        hellHpAtFloor = nowM.hp
        break
      }
    }
    // Fire 2 VERIFIED extra Static Field casts while `hp <= staticFloor50` -> MUST deal 0 damage!
    const preExtraHits = stageBHits.filter(
      (h) => h.phase === 'static' && h.ev.def[1] === fireImm!.unitId && h.ev.ret > 0,
    ).length
    for (let extra = 0; extra < 2; extra++) {
      drinkRejuvIfLow(driver, 76, 30)
      const cur = closeToTargetWithLos(fireImm.unitId, 4)
      driver.selectSkill('right', 42)
      waitCastReady(12)
      const mana0 = driver.observePlayer().mana
      driver.sendC2S(encodeRightSkillOnLocation(cur.x, cur.y))
      driver.stepFrames(12, () => driver.observePlayer().mana < mana0)
      driver.stepFrames(4)
      staticCasts++
    }
    const postExtraHits = stageBHits.filter(
      (h) => h.phase === 'static' && h.ev.def[1] === fireImm!.unitId && h.ev.ret > 0,
    ).length
    if (postExtraHits !== preExtraHits) {
      throw new Error(`Hell Static Field dealt damage below 50% floor: ${preExtraHits} -> ${postExtraHits}`)
    }
  } finally {
    registerFrameDmgObserver113c(null)
  }

  const afterStatic = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === fireImm!.unitId)
  if (
    afterStatic === undefined ||
    afterStatic.hp <= 0 ||
    hellHpAtFloor > staticFloor50 ||
    hellHpAtFloor < Math.trunc((staticFloor50 * 70) / 100) ||
    afterStatic.hp < hellHpAtFloor
  ) {
    throw new Error(
      `Hell Static Field 50% floor violated: max=${fireImm!.maxHp} floor50=${staticFloor50} atFloor=${hellHpAtFloor} afterExtra=${afterStatic?.hp}`,
    )
  }

  console.log(
    `[k9-rules-hell-sorc-immunes-chill-static] mbLeBoss=${mbLeBoss.unitId}[${mbUmods.join(',')}](mana=${manaBeforeMb}->${manaAfterMb},killed=${bossKilled}) chill=${chillStart}->${chillEnd}(dur=${chillEnd > 0 ? chillEnd - chillStart : -1}) coldImm=${coldImm!.unitId}(ib=${iceBoltZeroHits},fo=${frozenOrbZeroHits},cm=${cmPierce}) fireImm=${fireImm!.unitId}(fb=${fireBallZeroHits},static=${fireImm!.maxHp}->${afterStatic.hp},floor50=${staticFloor50},casts=${staticCasts}) F${driver.frame}`,
  )
  return driver.finishAndExport('k9-rules-hell-sorc-immunes-chill-static', {
    description:
      'K9-10 Hell Sorc ruleset parity: -100% resist penalty, unbroken Cold/Fire immunes vs Cold Mastery -85%, 50% Static Field floor, 1/4 chill duration, and Hell 3-UMod Mana Burn + Lightning Enchanted boss (#2104)',
  })
}

// ---------------------------------------------------------------------------
// 3. k9-rules-hell-pal-conviction-leech (difficulty=2, seed=12345)
// ---------------------------------------------------------------------------
function recordHellPalConvictionLeech(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-rules-hell-pal-conviction.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 2,
    resolveAreaBootstrap,
    maxFrames: 4200,
  })
  driver.stepFrames(3)

  // Activate Holy Shield (117) then keep Fanaticism (122) active initially (NO Conviction yet).
  driver.selectSkill('right', 117)
  driver.sendC2S(encodeRightSkillOnLocation(driver.observePlayer().x, driver.observePlayer().y))
  driver.stepFrames(14)
  driver.selectSkill('right', 122) // Fanaticism
  driver.selectSkill('left', 121) // Fist of the Heavens
  driver.stepFrames(4)

  // Stage A: L4 Stony Field Hell (`seed=12345`) — `c160` Dark Ranger (`ResLi = 100%`, Drain > 0).
  takeWp(driver, 4)
  const ltngImm = findMatchingHostile(
    driver,
    4,
    (m) => m.classId === 160 && readMonStat(driver, m.unitId, 41) >= 100 && m.hp === m.maxHp,
  )
  if (ltngImm === undefined) throw new Error('Hell L4: no Lightning Immune c160 found')
  const resBefore = readMonStat(driver, ltngImm.unitId, 41)
  const hpBefore = ltngImm.hp

  // A1: Cast Fist of the Heavens (121) BEFORE Conviction -> 0 lightning damage!
  const readyBefore = approachMonster(driver, ltngImm.unitId, 4, 9, 140)
  if (readyBefore === undefined) throw new Error('Hell L4: c160 vanished before FoH')
  driver.sendC2S(encodeShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, readyBefore.unitId))
  driver.stepFrames(34)
  const afterUnbroken = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === ltngImm.unitId)
  if (afterUnbroken === undefined || afterUnbroken.hp !== hpBefore) {
    throw new Error(`Hell Lightning Immune took FoH damage before Conviction: ${hpBefore}->${afterUnbroken?.hp}`)
  }

  // A2: Toggle Conviction (123) on right hand -> wait for STATE_CONVICTION (28) & 1/5 immunity break!
  driver.selectSkill('right', 123) // Conviction
  approachMonster(driver, ltngImm.unitId, 4, 7, 90)
  driver.stepFrames(55, () => monHasState(driver, ltngImm.unitId, STATE_CONVICTION))
  const hasConv = monHasState(driver, ltngImm.unitId, STATE_CONVICTION)
  const resAfterConv = readMonStat(driver, ltngImm.unitId, 41)
  if (!hasConv || resAfterConv >= 100) {
    throw new Error(`Conviction failed to break L4 c160: hasConv=${hasConv} res=${resBefore}->${resAfterConv}`)
  }

  // A3: Cast Fist of the Heavens (121) AFTER Conviction break -> lightning damage now lands!
  const readyAfter = approachMonster(driver, ltngImm.unitId, 4, 9, 60)
  if (readyAfter === undefined) throw new Error('Hell L4: c160 vanished after Conviction')
  driver.sendC2S(encodeShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, readyAfter.unitId))
  driver.stepFrames(34)
  const afterBroken = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === ltngImm.unitId)
  if (afterBroken !== undefined && afterBroken.hp >= hpBefore) {
    throw new Error(`Conviction-broken c160 took 0 FoH damage: res=${resAfterConv} hp=${hpBefore}->${afterBroken.hp}`)
  }

  // A4: Hell 1/3 Life & Mana Leech via Zeal (`106`) with `7cr` Lightsabre (`ignore-ac`, `ML`) + `xh9`/`zlb`/`uvg` (`LL+ML`).
  driver.selectSkill('right', 122) // Fanaticism
  driver.selectSkill('left', 106) // Zeal
  const leechTarget = findMatchingHostile(driver, 4, (m) => m.classId === 160 && m.hp > 0)
  let leechedHell = false
  if (leechTarget !== undefined) {
    approachMonster(driver, leechTarget.unitId, 4, 2, 120)
    // Wait until player takes >= 1 hit so HP < maxHp before leeching (Mana already < maxMana from FoH!).
    driver.stepFrames(50, () => driver.observePlayer().hp < driver.observePlayer().maxHp)
    for (let s = 0; s < 10; s++) {
      const cur = approachMonster(driver, leechTarget.unitId, 4, 2, 40)
      if (cur === undefined) break
      const pBefore = driver.observePlayer()
      driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
      driver.stepFrames(18)
      const pAfter = driver.observePlayer()
      if (pAfter.hp > pBefore.hp || pAfter.mana > pBefore.mana) {
        leechedHell = true
        break
      }
    }
  }

  // Stage B: L111 Frigid Highlands Hell (`seed=12345`) — engage Eldritch SuperUnique pack (`SU#58 c453`).
  // Note: real Hell Fire Enchanted (`#9`) SuperUnique death CE (`t3:117 monstercorpseexplode`) is
  // exercised on Hephasto `SU#30` (`mods=[27,30,26,9,22]`) in `k9-rules-hell-hellforge`.
  takeWp(driver, 111)
  const eldritch = findMatchingHostile(driver, 111, (m) => m.classId === 453)
  if (eldritch === undefined) throw new Error('Hell L111: Eldritch (c453) not found')
  driver.selectSkill('right', 122) // Fanaticism
  driver.selectSkill('left', 106) // Zeal
  let eldKilled = false
  for (let round = 0; round < 35 && driver.frame + 40 < driver.maxFrames; round++) {
    drinkRejuvIfLow(driver, 60, 20)
    const cur = approachMonster(driver, eldritch.unitId, 111, 2, 50)
    if (cur === undefined) {
      eldKilled = true
      break
    }
    driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
    driver.stepFrames(18)
  }
  const eldAfter = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === eldritch.unitId)
  if (eldAfter === undefined || eldAfter.isDead || eldAfter.hp <= 0) eldKilled = true
  driver.stepFrames(18) // capture Hell Fire Enchanted death explosion!

  console.log(
    `[k9-rules-hell-pal-conviction-leech] convBreak=${ltngImm.unitId}(res=${resBefore}->${resAfterConv},hp=${hpBefore}->${afterBroken?.hp ?? 0}) leechedHell=${leechedHell} eldritchFE=${eldritch.unitId}(killed=${eldKilled}) F${driver.frame}`,
  )
  return driver.finishAndExport('k9-rules-hell-pal-conviction-leech', {
    description:
      'K9-10 Hell Paladin ruleset parity: -100% resist penalty, Conviction 1/5 Lightning immunity breaking + FoH post-break hit, 1/3 Hell life/mana leech, and Hell Fire Enchanted death CE scaling (#2104)',
  })
}

// ---------------------------------------------------------------------------
// 4. k9-rules-hell-nec-curses-break (difficulty=2, seed=12347)
// ---------------------------------------------------------------------------
function recordHellNecCursesBreak(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-rules-hell-nec-curses.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: HELL_CURSES_SEED,
    difficulty: 2,
    resolveAreaBootstrap,
    maxFrames: 4500,
  })
  driver.stepFrames(3)

  // Stage A: L6 Black Marsh Hell (`seed=12347`) — Poison Immune (`c1` `Po100`) -> Lower Resist (`91`) + Death's Web `passive_pois_pierce`!
  takeWp(driver, 6)
  const l6WpPos = { x: driver.observePlayer().x, y: driver.observePlayer().y }
  const poisArea = 6
  const poisImm = findMatchingHostile(
    driver,
    6,
    (m) => {
      const rp = readMonStat(driver, m.unitId, 45)
      return rp >= 100 && rp <= 111 && m.hp === m.maxHp
    },
    12,
  )
  if (poisImm === undefined) throw new Error('Hell Nec L6: no breakable Poison Immune (100..111%) found')
  const poisRes0 = readMonStat(driver, poisImm.unitId, 45)
  const poisHp0 = poisImm.hp

  const castRightUntilSpent = (skillId: number, unitId: number, areaId: number, radius: number): boolean => {
    driver.selectSkill('right', skillId)
    for (let attempt = 0; attempt < 8; attempt++) {
      drinkRejuvIfLow(driver, 65, 35)
      const tgt = approachMonster(driver, unitId, areaId, radius, 50)
      if (tgt === undefined) return false
      const mana0 = driver.observePlayer().mana
      driver.sendC2S(encodeRightSkillOnLocation(tgt.x, tgt.y))
      driver.stepFrames(12, () => driver.observePlayer().mana < mana0)
      if (driver.observePlayer().mana < mana0) return true
    }
    return false
  }

  // Cast Poison Nova (`92`) BEFORE Lower Resist -> 0 poison damage & no STATE_POISON despite Death's Web!
  if (!castRightUntilSpent(92, poisImm.unitId, poisArea, 6)) {
    throw new Error('Hell Nec: pre-LR Poison Nova cast failed to execute')
  }
  driver.stepFrames(24)
  const poisAfterPre = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === poisImm.unitId)
  if (poisAfterPre === undefined || poisAfterPre.hp !== poisHp0 || monHasState(driver, poisImm.unitId, STATE_POISON)) {
    throw new Error(
      `Hell Poison Immune took Poison Nova damage/state before Lower Resist: hp=${poisHp0}->${poisAfterPre?.hp} poisState=${monHasState(driver, poisImm.unitId, STATE_POISON)}`,
    )
  }

  // Cast Lower Resist (`91`) -> breaks Poison Immunity at 1/5 (`trunc(-62/5) = -12`), then cast Poison Nova!
  for (let attempt = 0; attempt < 6 && !monHasState(driver, poisImm.unitId, STATE_LOWERRESIST); attempt++) {
    castRightUntilSpent(91, poisImm.unitId, poisArea, 10)
    driver.stepFrames(8)
  }
  const poisResAfterLr = readMonStat(driver, poisImm.unitId, 45)
  if (!monHasState(driver, poisImm.unitId, STATE_LOWERRESIST) || poisResAfterLr >= 100) {
    throw new Error(`Lower Resist failed to break Poison Immune: state=${monHasState(driver, poisImm.unitId, STATE_LOWERRESIST)} res=${poisRes0}->${poisResAfterLr}`)
  }

  // Now cast Poison Nova (`92`) AFTER Lower Resist -> Death's Web `passive_pois_pierce` applies at FULL strength!
  if (!castRightUntilSpent(92, poisImm.unitId, poisArea, 6)) {
    throw new Error('Hell Nec: post-LR Poison Nova cast failed to execute')
  }
  driver.stepFrames(35)
  const poisAfterPost = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === poisImm.unitId)
  const postBrokenPoisoned = monHasState(driver, poisImm.unitId, STATE_POISON)
  if (poisAfterPost !== undefined && poisAfterPost.hp >= poisHp0 && !postBrokenPoisoned) {
    throw new Error(`Post-LR Poison Nova failed to damage broken Poison Immune: res=${poisResAfterLr} hp=${poisHp0}->${poisAfterPost.hp}`)
  }

  // Walk back to L6 Waypoint and jump directly to L43 Far Oasis (`seed=12347`)!
  navigateFrontierInLevel(driver, 6, l6WpPos, {
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, l6WpPos.x, l6WpPos.y) <= 5,
    maxFrames: 600,
  })
  takeWp(driver, 43)

  // Stage B: L43 Far Oasis Hell (`seed=12347`) — Physical Immune `c87` Swarm (P100) -> Amplify Damage (`66`) & Decrepify (`87`),
  // plus 3-UMod Cold+Fire Enchanted Boss (`c87 [18,26,9]` / `c111 [28,8,18]`)!
  const physImm = findMatchingHostile(driver, 43, (m) => m.classId === 87 && readMonStat(driver, m.unitId, 36) >= 100 && m.hp === m.maxHp)
  if (physImm === undefined) throw new Error('Hell L43: no Physical Immune c87 Swarm found')
  const physRes0 = readMonStat(driver, physImm.unitId, 36)
  const physHp0 = physImm.hp

  // Melee hit BEFORE curse -> 0 physical damage!
  driver.selectSkill('left', 0)
  for (let s = 0; s < 3; s++) {
    const cur = approachMonster(driver, physImm.unitId, 43, 2, 60)
    if (cur === undefined) break
    driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
    driver.stepFrames(14)
  }
  const physAfterUnbroken = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === physImm.unitId)
  if (physAfterUnbroken === undefined || physAfterUnbroken.hp !== physHp0) {
    throw new Error(`Hell Physical Immune took damage before Amp/Decrep: ${physHp0}->${physAfterUnbroken?.hp}`)
  }

  // Cast Amplify Damage (`66`): `100 -> 80` (`-100/5 = -20`), then land physical hit!
  for (let attempt = 0; attempt < 6 && !monHasState(driver, physImm.unitId, STATE_AMPLIFYDAMAGE); attempt++) {
    castRightUntilSpent(66, physImm.unitId, 43, 10)
    driver.stepFrames(8)
  }
  const resAfterAmp = readMonStat(driver, physImm.unitId, 36)
  if (!monHasState(driver, physImm.unitId, STATE_AMPLIFYDAMAGE) || resAfterAmp !== physRes0 - 20) {
    throw new Error(`Amp Damage 1/5 break mismatch: state=${monHasState(driver, physImm.unitId, STATE_AMPLIFYDAMAGE)} res=${physRes0}->${resAfterAmp}`)
  }
  let ampDamaged = false
  for (let s = 0; s < 10; s++) {
    const cur = approachMonster(driver, physImm.unitId, 43, 2, 40)
    if (cur === undefined) break
    const hpPre = cur.hp
    driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
    driver.stepFrames(15)
    const after = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === physImm.unitId)
    if (after === undefined || after.hp < hpPre) {
      ampDamaged = true
      break
    }
  }

  // Cast Decrepify (`87`): overwrites Amp -> `100 -> 90` (`-50/5 = -10`), then land physical hit!
  for (let attempt = 0; attempt < 6 && !monHasState(driver, physImm.unitId, STATE_DECREPIFY); attempt++) {
    castRightUntilSpent(87, physImm.unitId, 43, 10)
    driver.stepFrames(8)
  }
  const resAfterDec = readMonStat(driver, physImm.unitId, 36)
  if (!monHasState(driver, physImm.unitId, STATE_DECREPIFY) || resAfterDec !== physRes0 - 10) {
    throw new Error(`Decrepify 1/5 break mismatch: state=${monHasState(driver, physImm.unitId, STATE_DECREPIFY)} res=${physRes0}->${resAfterDec}`)
  }
  let decDamaged = false
  for (let s = 0; s < 16; s++) {
    drinkRejuvIfLow(driver, 68, 25)
    const cur = approachMonster(driver, physImm.unitId, 43, 2, 40)
    if (cur === undefined) break
    const hpPre = cur.hp
    driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
    driver.stepFrames(15)
    const after = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === physImm.unitId)
    if (after === undefined || after.hp < hpPre) {
      decDamaged = true
      break
    }
  }

  // Stage C: Kill the 3-UMod Cold+Fire Enchanted Boss (`c87 [18,26,9]` or `c111 [28,8,18]`) on L43 with Bone Spear (`84`)!
  const triBoss = findMatchingHostile(driver, 43, (m) => {
    const info = readMonUMods(driver, m.unitId)
    return (info.flags & 0x08) !== 0 && (info.flags & 0x02) === 0 && info.umods.length >= 3
  }, 24)
  let triBossKilled = false
  if (triBoss !== undefined) {
    driver.selectSkill('right', 84) // Bone Spear (magic damage kills phys/cold/fire immunes!)
    for (let v = 0; v < 48 && driver.frame + 35 < driver.maxFrames; v++) {
      drinkRejuvIfLow(driver, 72, 30)
      const cur = approachMonster(driver, triBoss.unitId, 43, 12, 55)
      if (cur === undefined) {
        triBossKilled = true
        break
      }
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
      driver.stepFrames(14)
    }
    const check = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === triBoss.unitId)
    if (check === undefined || check.isDead || check.hp <= 0) triBossKilled = true
    driver.stepFrames(18) // capture CE Frost Nova / FE death explosion!
  }

  console.log(
    `[k9-rules-hell-nec-curses-break] physImm=${physImm.unitId}(res=${physRes0}->amp:${resAfterAmp}[dmg=${ampDamaged}]->dec:${resAfterDec}[dmg=${decDamaged}]) poisImm=${poisImm.unitId}@L${poisArea}(res=${poisRes0}->lr:${poisResAfterLr},hp=${poisHp0}->${poisAfterPost?.hp ?? 0},poisState=${postBrokenPoisoned}) triBoss=${triBoss?.unitId ?? 0}(killed=${triBossKilled}) F${driver.frame}`,
  )
  return driver.finishAndExport('k9-rules-hell-nec-curses-break', {
    description:
      'K9-10 Hell Necromancer curse breaking parity: Amplify Damage (-100/5=-20) & Decrepify (-50/5=-10) vs Physical Immune, Lower Resist (-62/5=-12) + Death Web post-break full-strength poison pierce, and 3-UMod CE+FE boss (#2104)',
  })
}

// ---------------------------------------------------------------------------
// 5 & 6. k9-rules-nm-death-xp-corpse & k9-rules-hell-death-xp-corpse
// ---------------------------------------------------------------------------
function recordDeathXpCorpse(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  opts: {
    readonly name: string
    readonly saveFile: string
    readonly difficulty: 1 | 2
    readonly expectedLostExp: number
    readonly expectedRecoveredExp: number
  },
) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, opts.saveFile)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: opts.difficulty,
    resolveAreaBootstrap,
    maxFrames: 3600,
  })
  const corpseAssigns: Array<{ assign: number; ownerId: number; corpseId: number }> = []
  driver.adapter.onEvent((ev: ServerEvent) => {
    if (ev.type === 'CorpseAssign') {
      corpseAssigns.push({ assign: ev.assign, ownerId: ev.ownerId, corpseId: ev.corpseId })
    }
  })
  driver.stepFrames(3)

  const expInitial = readPlayerExp(driver)
  const initialEquipped = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isEquipped)
    .map((it) => `${it.code.trim()}@${it.bodyLoc}`)
    .sort()
  if (initialEquipped.length < 5) {
    throw new Error(`${opts.name}: expected >=5 equipped items, got [${initialEquipped.join(',')}]`)
  }

  if (!walkToLevelCenter(driver, 2, 550)) {
    throw new Error(`${opts.name}: failed to exit L1 -> L2 Blood Moor`)
  }
  const mon = findMatchingHostile(driver, 2, () => true, 10)
  if (mon === undefined) throw new Error(`${opts.name}: no hostile in L2 Blood Moor`)

  let deathPos: ObservedPoint = { x: mon.x, y: mon.y }
  for (let attempt = 0; attempt < 60; attempt++) {
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === PLRMODE_DEAD) break
    const live = listLivingHostiles(driver, 2)[0]
    if (live === undefined) break
    if (chebyshevDist(p.x, p.y, live.x, live.y) > 2) {
      driver.walkTo(live.x, live.y, {
        arrivalRadius: 1,
        maxFrames: 60,
        allowedLevelIds: new Set([2]),
        stopWhen: () => {
          const c = driver.observePlayer()
          return c.hp <= 0 || c.animMode === PLRMODE_DEAD
        },
      })
    } else {
      driver.stepFrames(35, () => {
        const c = driver.observePlayer()
        return c.hp <= 0 || c.animMode === PLRMODE_DEAD
      })
    }
    const pAfter = driver.observePlayer()
    deathPos = { x: pAfter.x, y: pAfter.y }
  }

  driver.stepFrames(120, () => driver.observePlayer().animMode === PLRMODE_DEAD)
  const deadPlr = driver.observePlayer()
  if (deadPlr.animMode !== PLRMODE_DEAD) {
    throw new Error(`${opts.name}: failed to reach PLRMODE_DEAD (mode=${deadPlr.animMode} hp=${deadPlr.hp})`)
  }
  const expAfterDeath = readPlayerExp(driver)
  const actualLostExp = expInitial - expAfterDeath
  if (actualLostExp !== opts.expectedLostExp) {
    throw new Error(
      `${opts.name}: death XP loss mismatch: initial=${expInitial} after=${expAfterDeath} lost=${actualLostExp} expected=${opts.expectedLostExp}`,
    )
  }
  driver.stepFrames(4)

  // Respawn in L1 via C2S 0x41.
  driver.sendC2S(encodeResurrectPlayer())
  driver.stepFrames(15, () => {
    const p = driver.observePlayer()
    return p.areaId === 1 && p.hp > 0 && p.animMode !== PLRMODE_DEAD
  })
  const corpseEv = corpseAssigns.find((c) => c.assign === 1 && c.ownerId === deadPlr.unitId)
  if (corpseEv === undefined || corpseEv.corpseId === 0) {
    throw new Error(`${opts.name}: missing CorpseAssign after C2S 0x41`)
  }

  // Walk back to L2 Blood Moor and click corpse via C2S 0x13, drinking belt potions if struck on the return!
  if (!walkToLevelCenter(driver, 2, 550)) {
    throw new Error(`${opts.name}: failed to walk back to L2 after respawn`)
  }
  for (let leg = 0; leg < 6; leg++) {
    driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 0 })
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, deathPos.x, deathPos.y) <= 5) break
    driver.walkTo(deathPos.x, deathPos.y, {
      arrivalRadius: 3,
      maxFrames: 90,
      allowedLevelIds: new Set([1, 2]),
      stopWhen: () => {
        const cur = driver.observePlayer()
        return chebyshevDist(cur.x, cur.y, deathPos.x, deathPos.y) <= 5 || cur.hp * 100 < cur.maxHp * 80
      },
    })
  }
  driver.drinkPotionIfNeeded({ hpPct: 85, manaPct: 0 })
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseEv.corpseId))
  driver.stepFrames(35, () => readPlayerInventoryItems(driver.adapter).filter((it) => it.isEquipped).length >= 5)

  const expAfterCorpse = readPlayerExp(driver)
  const actualRecoveredExp = expAfterCorpse - expAfterDeath
  if (actualRecoveredExp !== opts.expectedRecoveredExp) {
    throw new Error(
      `${opts.name}: corpse XP recovery mismatch: afterDeath=${expAfterDeath} afterCorpse=${expAfterCorpse} recovered=${actualRecoveredExp} expected=${opts.expectedRecoveredExp}`,
    )
  }
  const recoveredEquipped = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isEquipped)
    .map((it) => `${it.code.trim()}@${it.bodyLoc}`)
    .sort()
  if (recoveredEquipped.join(',') !== initialEquipped.join(',')) {
    throw new Error(`${opts.name}: gear mismatch after corpse pickup`)
  }

  driver.stepFrames(6)
  console.log(
    `[${opts.name}] exp=${expInitial}->${expAfterDeath}(-lost=${actualLostExp})->${expAfterCorpse}(+rec=${actualRecoveredExp}) corpseId=${corpseEv.corpseId} F${driver.frame}`,
  )
  return driver.finishAndExport(opts.name, {
    description: `K9-10 ${opts.difficulty === 1 ? 'Nightmare 5%' : 'Hell 10%'} death XP penalty + C2S 0x41 respawn + C2S 0x13 75% corpse XP & gear recovery (#2104)`,
  })
}

// ---------------------------------------------------------------------------
// 7 & 8. k9-rules-nm-hellforge & k9-rules-hell-hellforge
// ---------------------------------------------------------------------------
function recordDifficultyHellforge(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  opts: {
    readonly name: string
    readonly saveFile: string
    readonly difficulty: 1 | 2
    readonly expectedMinRune: number
    readonly expectedMaxRune: number
  },
) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, opts.saveFile)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: 12346,
    difficulty: opts.difficulty,
    resolveAreaBootstrap,
    maxFrames: 7500,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  // Step 1: Obtain spare Mephisto's Soulstone (`mss`) from Act 4 Deckard Cain (`246`) via scroll `0x2A7`.
  const hasMss = () => readPlayerInventoryItems(driver.adapter).some((it) => it.code.trim() === 'mss')
  if (!hasMss()) {
    driver.walkTo(L103_CAIN.x, L103_CAIN.y, { arrivalRadius: 4, maxFrames: 200, allowedLevelIds: new Set([103]) })
    const cainRes = interactWithNpcService(driver, NPC_CAIN_ACT4, {
      scrollIds: [SCROLL_A4Q2_CAIN_SOULSTONE],
      maxFrames: 240,
    })
    if (!cainRes.ok || !hasMss()) {
      throw new Error(`${opts.name}: failed to receive spare mss from Act 4 Cain`)
    }
  }

  // Cast Frozen Armor (40) for L107 safety.
  const p0 = driver.observePlayer()
  driver.selectSkill('right', 40)
  driver.sendC2S(encodeRightSkillOnLocation(p0.x, p0.y))
  driver.stepFrames(12)

  // Step 2: Walk to L103 WP -> L107 River of Flame.
  driver.walkTo(L103_WAYPOINT.x, L103_WAYPOINT.y, { arrivalRadius: 4, maxFrames: 200, allowedLevelIds: new Set([103]) })
  takeWp(driver, 107)
  const l107WpPos: ObservedPoint = { x: driver.observePlayer().x, y: driver.observePlayer().y }

  const findForge = (): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 107 && o.classId === OBJ_HELLFORGE)
  const findHephasto = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).monsters.find((m) => m.levelId === 107 && m.classId === MON_HEPHASTO && !m.isDead && m.hp > 0)
  const findGroundHammer = () =>
    readActiveUnits(driver.adapter).groundItems.find((g) => g.levelId === 107 && g.code.trim() === 'hfh')
  const hasHammer = () =>
    readPlayerInventoryItems(driver.adapter).some((it) => (it.isInventory || it.isEquipped) && it.code.trim() === 'hfh')

  const forgeRooms = readGeneratedLevelRooms(driver.adapter, 107).filter(
    (r) => r.levelPresetId === 853 || r.levelPresetId === 854,
  )
  const forgeCenter: ObservedPoint =
    forgeRooms.length > 0
      ? {
          x: Math.round(forgeRooms.reduce((acc, r) => acc + r.subX + (r.subW >> 1), 0) / forgeRooms.length),
          y: Math.round(forgeRooms.reduce((acc, r) => acc + r.subY + (r.subH >> 1), 0) / forgeRooms.length),
        }
      : { x: l107WpPos.x + 100, y: l107WpPos.y + 300 }

  // Step 3: Teleport swiftly through L107 (staying south of LvlPrest 856 bridge) straight to Hellforge & Hephasto!
  navigateFrontierInLevel(driver, 107, forgeCenter, {
    minY: L107_SAFE_MIN_Y,
    useTeleport: true,
    stopWhen: () => {
      const p = driver.observePlayer()
      const h = findHephasto()
      if (h !== undefined && chebyshevDist(p.x, p.y, h.x, h.y) <= 16) return true
      const f = findForge()
      return f !== undefined && chebyshevDist(p.x, p.y, f.x, f.y) <= 16
    },
    maxFrames: 1800,
  })

  // Step 4: Kill Hephasto (`409`) using dual-element Sorc (Static Field down to 33%/50% floor, then Orb or Fire Ball),
  // and pick up dropped Hellforge Hammer (`hfh`).
  let heph = findHephasto()
  if (heph === undefined) {
    const f = findForge()
    if (f !== undefined) {
      driver.walkTo(f.x, f.y, { arrivalRadius: 8, maxFrames: 240, allowedLevelIds: new Set([107]), engageBlockingMonsters: false })
    }
    heph = findHephasto()
  }
  if (heph !== undefined) {
    const hephKilled = killMonsterWithDualSorc(driver, heph.unitId, 107, 95, { minY: L107_SAFE_MIN_Y, kiteDist: 10 })
    if (!hephKilled && !hasHammer() && findGroundHammer() === undefined) {
      const pFail = driver.observePlayer()
      const hNow = readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === heph!.unitId)
      throw new Error(
        `${opts.name}: failed to kill Hephasto (uid=${heph.unitId} hHp=${hNow?.hp ?? -1}/${heph.maxHp} resF=${readMonStat(driver, heph.unitId, 39)} resC=${readMonStat(driver, heph.unitId, 43)} resL=${readMonStat(driver, heph.unitId, 41)} pHp=${pFail.hp}/${pFail.maxHp} pMana=${pFail.mana} pMode=${pFail.animMode} F${driver.frame})`,
      )
    }
    driver.stepFrames(10)
  }
  if (!hasHammer()) {
    if (findGroundHammer() === undefined) driver.stepFrames(12, () => findGroundHammer() !== undefined)
    const gh = findGroundHammer()
    if (gh === undefined) {
      throw new Error(`${opts.name}: Hephasto did not drop hfh`)
    }
    // Clear immediate monsters near dropped `hfh`, then Teleport/walk to it and pick it up!
    for (let cl = 0; cl < 3; cl++) {
      const th = listLivingHostiles(driver, 107).find((m) => chebyshevDist(m.x, m.y, gh.x, gh.y) <= 10)
      if (th === undefined) break
      killMonsterWithDualSorc(driver, th.unitId, 107, 14, { minY: L107_SAFE_MIN_Y, kiteDist: 8 })
    }
    for (let attempt = 0; attempt < 3 && !hasHammer(); attempt++) {
      drinkRejuvIfLow(driver, 80, 30)
      const gCur = findGroundHammer()
      if (gCur === undefined) break
      navigateFrontierInLevel(driver, 107, { x: gCur.x, y: gCur.y }, {
        minY: L107_SAFE_MIN_Y,
        useTeleport: true,
        maxFrames: 180,
        stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, gCur.x, gCur.y) <= 5,
      })
      driver.pickupGroundItem('hfh', { maxFrames: 200 })
    }
    if (!hasHammer()) {
      const pFail = driver.observePlayer()
      const gFail = findGroundHammer()
      throw new Error(
        `${opts.name}: failed to pick up hfh (pHp=${pFail.hp}/${pFail.maxHp} pos=${pFail.x},${pFail.y} hfh=${gFail ? `${gFail.x},${gFail.y}` : 'none'} F${driver.frame})`,
      )
    }
  }

  // Step 5: Clear immediate threats around Obj 376 Hellforge, place `mss` (mode 0->1->2), equip `hfh` & 3x smash!
  let forge = findForge()
  if (forge === undefined) {
    navigateFrontierInLevel(driver, 107, forgeCenter, {
      minY: L107_SAFE_MIN_Y,
      useTeleport: true,
      stopWhen: () => findForge() !== undefined,
      maxFrames: 400,
    })
    forge = findForge()
  }
  if (forge === undefined) {
    throw new Error(`${opts.name}: Obj 376 Hellforge not found in L107`)
  }
  // Clear up to 6 closest monsters within 14 tiles of the forge so placement/smash isn't interrupted.
  for (let cl = 0; cl < 6; cl++) {
    const threat = listLivingHostiles(driver, 107).find((m) => chebyshevDist(m.x, m.y, forge!.x, forge!.y) <= 14)
    if (threat === undefined) break
    killMonsterWithDualSorc(driver, threat.unitId, 107, 16)
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    forge = findForge()
    if (forge === undefined || forge.animMode >= 2) break
    drinkRejuvIfLow(driver, 75, 25)
    if (forge.animMode === 0) {
      driver.walkTo(forge.x, forge.y, {
        arrivalRadius: 3,
        maxFrames: 120,
        allowedLevelIds: new Set([107]),
        engageBlockingMonsters: false,
      })
      // Wait briefly if player is in GETHIT (4) or BLOCK (9) before issuing C2S 0x13.
      driver.stepFrames(12, () => {
        const m0 = driver.observePlayer().animMode
        return m0 !== 4 && m0 !== 9
      })
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, forge.unitId))
    }
    driver.stepFrames(35, () => {
      const fNow = findForge()
      return fNow !== undefined && fNow.animMode >= 2
    })
  }
  forge = findForge()
  if (forge === undefined || forge.animMode !== 2) {
    throw new Error(`${opts.name}: failed to place mss on Hellforge (mode=${forge?.animMode ?? -1})`)
  }
  const smashRes = equipQuestWeaponAndOperateObject(driver, 'hfh', OBJ_HELLFORGE, 3, {
    waitFramesBetweenClicks: 10,
    waitForFinalMode: 3,
    restoreOriginalWeapon: true,
    maxFrames: 320,
  })
  if (!smashRes.ok) {
    throw new Error(`${opts.name}: equipQuestWeaponAndOperateObject failed: ${JSON.stringify(smashRes)}`)
  }

  // Wait 125 frames for all 4 gem waves (22 + 4*20 = 102f) + NM/Hell Expansion rune drop (`S2C 0x89 0x0E`).
  for (let w = 0; w < 13; w++) {
    drinkRejuvIfLow(driver, 75, 30)
    driver.stepFrames(10)
  }
  driver.checkpointQuestLog()

  // Verify the difficulty-tiered rune dropped in L107 at the Hellforge!
  const allGroundL107 = readActiveUnits(driver.adapter).groundItems.filter((g) => g.levelId === 107)
  const droppedRunes = allGroundL107.map((g) => g.code.trim()).filter((c) => /^r\d\d$/.test(c))
  const validRangeRune = droppedRunes.find((c) => {
    const n = Number.parseInt(c.slice(1), 10)
    return n >= opts.expectedMinRune && n <= opts.expectedMaxRune
  })
  if (validRangeRune === undefined) {
    throw new Error(
      `${opts.name}: no Hellforge rune in r${opts.expectedMinRune}..r${opts.expectedMaxRune} on L107 ground (runes=[${droppedRunes.join(',')}])`,
    )
  }

  // Step 6: Teleport back to L107 WP -> L103 -> Deckard Cain (`246`) `0x2A8` completion (`w27 & 0x0001`).
  navigateFrontierInLevel(driver, 107, l107WpPos, {
    minY: L107_SAFE_MIN_Y,
    useTeleport: true,
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, l107WpPos.x, l107WpPos.y) <= 6,
    maxFrames: 900,
  })
  takeWp(driver, 103)
  driver.walkTo(L103_CAIN.x, L103_CAIN.y, { arrivalRadius: 4, maxFrames: 240, allowedLevelIds: new Set([103]) })
  interactWithNpcService(driver, NPC_CAIN_ACT4, {
    scrollIds: [SCROLL_A4Q2_CAIN_COMPLETE],
    maxFrames: 240,
  })
  driver.stepFrames(4)
  driver.checkpointQuestLog()

  const w27Final = readPlayerQuestWord(driver.adapter, 27)
  if ((w27Final & 0x0001) === 0) {
    throw new Error(`${opts.name}: A4Q2 Cain turn-in incomplete (w27=0x${w27Final.toString(16)})`)
  }
  console.log(
    `[${opts.name}] rune=${validRangeRune} gems=${allGroundL107.filter((g) => /^g[a-z]{2}$/.test(g.code.trim())).length} w27=0x${w27Final.toString(16)} F${driver.frame}`,
  )
  return driver.finishAndExport(opts.name, {
    description: `K9-10 ${opts.difficulty === 1 ? 'Nightmare' : 'Hell'} Hellforge (A4Q2): Hephasto -> smash Soulstone (S2C 0x89 0x0E) -> ${validRangeRune} rune + gems -> Cain completion (#2104)`,
  })
}

// ---------------------------------------------------------------------------
// 9 & 10. k9-rules-nm-ancients-guard (Lv35) & k9-rules-hell-ancients-guard (Lv55)
// ---------------------------------------------------------------------------
function recordDifficultyAncientsGuard(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  opts: {
    readonly name: string
    readonly saveFile: string
    readonly difficulty: 1 | 2
    readonly expectedLevel: number
  },
) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, opts.saveFile)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: ANCIENTS_SUMMIT_SEED,
    difficulty: opts.difficulty,
    resolveAreaBootstrap,
    maxFrames: 5500,
  })
  driver.stepFrames(3)
  driver.checkpointQuestLog()

  const startPlr = driver.observePlayer()
  if (startPlr.level !== opts.expectedLevel) {
    throw new Error(`${opts.name}: expected Lv${opts.expectedLevel}, got Lv${startPlr.level}`)
  }

  // Cast Frozen Armor (40) for defense while crossing L118 Ancients' Way.
  driver.selectSkill('right', 40)
  driver.sendC2S(encodeRightSkillOnLocation(startPlr.x, startPlr.y))
  driver.stepFrames(12)

  // Take L109 Waypoint -> L118 Ancients' Way.
  navigateFrontierInLevel(driver, 109, L109_WAYPOINT, {
    stopWhen: () => chebyshevDist(driver.observePlayer().x, driver.observePlayer().y, L109_WAYPOINT.x, L109_WAYPOINT.y) <= 5,
    maxFrames: 260,
  })
  takeWp(driver, 118)

  const findWarp = (fromLvl: number, destLvl: number): ObservedWarpTile | undefined =>
    readActiveUnits(driver.adapter).warps.find((w) => w.levelId === fromLvl && w.destLevelId === destLvl)
  const warpRoom = readGeneratedLevelRooms(driver.adapter, 118).find((r) => r.warps.some((w) => w.destLevelId === 120))
  const fallback: ObservedPoint =
    warpRoom !== undefined
      ? { x: warpRoom.subX + (warpRoom.subW >> 1), y: warpRoom.subY + (warpRoom.subH >> 1) }
      : { x: driver.observePlayer().x, y: driver.observePlayer().y }

  navigateFrontierInLevel(
    driver,
    118,
    () => {
      const w = findWarp(118, 120)
      return w !== undefined ? { x: w.x, y: w.y } : fallback
    },
    {
      stopWhen: () => {
        const p = driver.observePlayer()
        if (p.areaId === 120) return true
        const w = findWarp(118, 120)
        return w !== undefined && chebyshevDist(p.x, p.y, w.x, w.y) <= 8
      },
      maxFrames: 3800,
      useTeleport: true,
    },
  )
  if (driver.currentAreaId !== 120) {
    driver.enterWarp({ destLevelId: 120 }, { maxFrames: 240 })
  }
  if (driver.currentAreaId !== 120) {
    const pFail = driver.observePlayer()
    const wFail = findWarp(118, 120)
    throw new Error(
      `${opts.name}: failed to enter L120 Arreat Summit (area=${driver.currentAreaId} F${driver.frame} hp=${pFail.hp}/${pFail.maxHp} pos=${pFail.x},${pFail.y} fallback=${fallback.x},${fallback.y} warp=${wFail ? `${wFail.x},${wFail.y}` : 'none'})`,
    )
  }
  driver.stepFrames(6)
  driver.checkpointQuestLog()

  // Verify 0x6FC77750 level guard (<40 NM / <60 Hell) refused to set w39 bit 3 on L120 entry!
  const w39OnEntry = readPlayerQuestWord(driver.adapter, 39)
  if (w39OnEntry !== 0) {
    throw new Error(`${opts.name}: expected w39 === 0 on L120 entry, got 0x${w39OnEntry.toString(16)}`)
  }

  const findObj = (cid: number): ObservedObject | undefined =>
    readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 120 && o.classId === cid)
  const rooms120 = readGeneratedLevelRooms(driver.adapter, 120)
  let x0 = Number.MAX_SAFE_INTEGER
  let y0 = Number.MAX_SAFE_INTEGER
  let x1 = 0
  let y1 = 0
  for (const r of rooms120) {
    if (r.subX < x0) x0 = r.subX
    if (r.subY < y0) y0 = r.subY
    if (r.subX + r.subW > x1) x1 = r.subX + r.subW
    if (r.subY + r.subH > y1) y1 = r.subY + r.subH
  }
  const summitCentre: ObservedPoint = { x: (x0 + x1) >> 1, y: (y0 + y1) >> 1 }
  const keepWarpRoom = rooms120.find((r) => r.warps.some((w) => w.destLevelId === 128))
  const keepWarp: ObservedPoint =
    keepWarpRoom !== undefined
      ? { x: keepWarpRoom.subX + (keepWarpRoom.subW >> 1), y: keepWarpRoom.subY + (keepWarpRoom.subH >> 1) }
      : summitCentre

  // 1. Attempt WSK Gate (Obj 547) -> refused (`mode === 0`, sound `0x13`).
  navigateFrontierInLevel(
    driver,
    120,
    () => {
      const o = findObj(OBJ_ANCIENTS_DOOR)
      return o !== undefined ? { x: o.x, y: o.y } : keepWarp
    },
    {
      stopWhen: () => {
        const o = findObj(OBJ_ANCIENTS_DOOR)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 5
      },
      maxFrames: 600,
    },
  )
  const door = findObj(OBJ_ANCIENTS_DOOR)
  if (door === undefined) throw new Error(`${opts.name}: Obj 547 WSK Gate not found on L120`)
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
  driver.stepFrames(14)
  const doorAfter = findObj(OBJ_ANCIENTS_DOOR)
  if (doorAfter === undefined || doorAfter.animMode !== 0) {
    throw new Error(`${opts.name}: WSK Gate 547 unexpectedly opened (mode=${doorAfter?.animMode})`)
  }

  // 2. Operate Altar (Obj 546) + send `C2S 0x31 0x4E22` -> Ancients awaken while `w39` stays `0`!
  navigateFrontierInLevel(
    driver,
    120,
    () => {
      const o = findObj(OBJ_ANCIENTS_ALTAR)
      return o !== undefined ? { x: o.x, y: o.y } : summitCentre
    },
    {
      stopWhen: () => {
        const o = findObj(OBJ_ANCIENTS_ALTAR)
        if (o === undefined) return false
        const p = driver.observePlayer()
        return chebyshevDist(p.x, p.y, o.x, o.y) <= 5
      },
      maxFrames: 600,
    },
  )
  const altar = findObj(OBJ_ANCIENTS_ALTAR)
  if (altar === undefined) throw new Error(`${opts.name}: Obj 546 Altar not found on L120`)
  driver.operateObject({ unitId: altar.unitId }, { maxFrames: 160 })
  driver.stepFrames(3)
  driver.sendC2S(encodeNpcQuestMessage(0xffffffff, SCROLL_ALTAR_WAKE))
  const listAwake = () =>
    readActiveUnits(driver.adapter).monsters.filter(
      (m) => m.levelId === 120 && ANCIENT_MONSTER_CLASSES.has(m.classId) && !m.isDead && m.hp > 0,
    )
  driver.stepFrames(120, () => listAwake().length >= 3)
  if (listAwake().length !== 3) {
    throw new Error(`${opts.name}: expected 3 Ancients awakened, got ${listAwake().length}`)
  }
  driver.stepFrames(6)
  driver.checkpointQuestLog()
  const w39After = readPlayerQuestWord(driver.adapter, 39)
  if (w39After !== 0) {
    throw new Error(`${opts.name}: expected w39 === 0 after Altar wake, got 0x${w39After.toString(16)}`)
  }
  driver.stepFrames(4)
  console.log(
    `[${opts.name}] lv=${startPlr.level} w39=0x${w39OnEntry.toString(16)}->0x${w39After.toString(16)} door547=0 awake=3 F${driver.frame}`,
  )
  return driver.finishAndExport(opts.name, {
    description: `K9-10 ${opts.difficulty === 1 ? 'Nightmare Lv35 (<40)' : 'Hell Lv55 (<60)'} Ancients level guard on L120: w39===0 (0x6FC77750), WSK Gate 547 refused (sound 0x13, mode 0), Altar 546+0x4E22 keeps w39===0 (#2104)`,
  })
}

type ScenarioKey =
  | 'nm-combat'
  | 'hell-sorc'
  | 'hell-pal'
  | 'hell-nec'
  | 'nm-death'
  | 'hell-death'
  | 'nm-hf'
  | 'hell-hf'
  | 'nm-anc'
  | 'hell-anc'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: ScenarioKey | undefined
  let runOracle = true
  let allowDiverged = false
  let dumpDir: string | undefined

  const validKeys: ReadonlySet<string> = new Set([
    'nm-combat',
    'hell-sorc',
    'hell-pal',
    'hell-nec',
    'nm-death',
    'hell-death',
    'nm-hf',
    'hell-hf',
    'nm-anc',
    'hell-anc',
  ])

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (!validKeys.has(val)) {
        throw new Error(`Invalid --only value "${val}" (expected ${[...validKeys].join('|')})`)
      }
      only = val as ScenarioKey
    } else if (arg === '--no-oracle') {
      runOracle = false
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--dump-dir' && args[i + 1] !== undefined) {
      dumpDir = resolve(args[++i]!)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  const jobs: readonly {
    readonly key: ScenarioKey
    readonly name: string
    readonly run: () => ReturnType<typeof recordNmResistsLeechChillStatic>
  }[] = [
    {
      key: 'nm-combat',
      name: 'k9-rules-nm-resists-leech-chill-static',
      run: () => recordNmResistsLeechChillStatic(resolveAreaBootstrap),
    },
    {
      key: 'hell-sorc',
      name: 'k9-rules-hell-sorc-immunes-chill-static',
      run: () => recordHellSorcImmunesChillStatic(resolveAreaBootstrap),
    },
    {
      key: 'hell-pal',
      name: 'k9-rules-hell-pal-conviction-leech',
      run: () => recordHellPalConvictionLeech(resolveAreaBootstrap),
    },
    {
      key: 'hell-nec',
      name: 'k9-rules-hell-nec-curses-break',
      run: () => recordHellNecCursesBreak(resolveAreaBootstrap),
    },
    {
      key: 'nm-death',
      name: 'k9-rules-nm-death-xp-corpse',
      run: () =>
        recordDeathXpCorpse(resolveAreaBootstrap, {
          name: 'k9-rules-nm-death-xp-corpse',
          saveFile: 'k9-rules-nm-death-xp.d2s',
          difficulty: 1,
          expectedLostExp: 151128,
          expectedRecoveredExp: 113346,
        }),
    },
    {
      key: 'hell-death',
      name: 'k9-rules-hell-death-xp-corpse',
      run: () =>
        recordDeathXpCorpse(resolveAreaBootstrap, {
          name: 'k9-rules-hell-death-xp-corpse',
          saveFile: 'k9-rules-hell-death-xp.d2s',
          difficulty: 2,
          expectedLostExp: 4010244,
          expectedRecoveredExp: 3007650,
        }),
    },
    {
      key: 'nm-hf',
      name: 'k9-rules-nm-hellforge',
      run: () =>
        recordDifficultyHellforge(resolveAreaBootstrap, {
          name: 'k9-rules-nm-hellforge',
          saveFile: 'k9-nm-a4-hellforge.d2s',
          difficulty: 1,
          expectedMinRune: 12,
          expectedMaxRune: 22,
        }),
    },
    {
      key: 'hell-hf',
      name: 'k9-rules-hell-hellforge',
      run: () =>
        recordDifficultyHellforge(resolveAreaBootstrap, {
          name: 'k9-rules-hell-hellforge',
          saveFile: 'k9-hell-a4-hellforge.d2s',
          difficulty: 2,
          expectedMinRune: 15,
          expectedMaxRune: 25,
        }),
    },
    {
      key: 'nm-anc',
      name: 'k9-rules-nm-ancients-guard',
      run: () =>
        recordDifficultyAncientsGuard(resolveAreaBootstrap, {
          name: 'k9-rules-nm-ancients-guard',
          saveFile: 'k9-rules-nm-ancients-lv35.d2s',
          difficulty: 1,
          expectedLevel: 35,
        }),
    },
    {
      key: 'hell-anc',
      name: 'k9-rules-hell-ancients-guard',
      run: () =>
        recordDifficultyAncientsGuard(resolveAreaBootstrap, {
          name: 'k9-rules-hell-ancients-guard',
          saveFile: 'k9-rules-hell-ancients-lv55.d2s',
          difficulty: 2,
          expectedLevel: 55,
        }),
    },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-rules-rec-'))
  try {
    for (const job of selected) {
      console.log(`\n=== Recording ${job.name} ===`)
      const exported = job.run()
      const bundlePath = join(dumpDir ?? scratchDir, `${job.name}.d2play.json`)
      writeFileSync(bundlePath, JSON.stringify(exported.bundle), 'utf8')
      const outDir = dumpDir ?? join(scratchDir, `out-${job.name}`)
      await importPlayRecording({
        bundlePath,
        outDir,
        name: job.name,
        tilesDir: TILES_DIR,
        verifyTs: true,
        oracle: runOracle,
        ...(runOracle && dumpDir === undefined
          ? {
              bot: true,
              issue: 2104,
              cellId: job.name,
              group: 'K9-RULES',
              frozenAt: 'k9-issue-2104',
              allowDiverged,
            }
          : dumpDir !== undefined
            ? { allowDiverged: true }
            : {}),
      })
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error('[record-k9-rules] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
