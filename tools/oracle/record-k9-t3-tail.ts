#!/usr/bin/env npx tsx
/**
 * `#2126` (M3 Tier 3 Coverage — Final Tail 3-Candidate Harness):
 * Deterministic OOF play-recording harness (`group: 'K9-T3'`, `oracleS2cOutOfFrame: true`)
 * targeting the final 3 candidate LIVE VAs:
 *   1. `k9-t3-tail-a1-tristram-gibbet-block` -> `D2Game:0x6FC805F0` (`ACT1Q4_StoreTristramPortalUnitIfInTristram_6FC805F0`)
 *   2. `k9-t3-tail-a1-countess-chest-ev7` -> `D2Game:0x6FC88D20` (`ACT1Q5_OnPortalLightningTimerEvent_6FC88D20`)
 *   3. `k9-t3-tail-corridor-coll-fallback` -> `D2Common:0x6FD9CB90` (`COLLISION_FindFreeCoordsNear`, `#11135`)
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
 *   npx tsx tools/oracle/record-k9-t3-tail.ts [--only id1,id2,...] [--no-oracle] \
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
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import {
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_MONSTER,
  chebyshevDist,
  distSq,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSpendSkillPoint,
  encodeUseInventoryItem,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerState,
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
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const T3_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/t3')
const RUN_HEADLESS_SCRIPT = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const SCENARIO_UNREACHED_PATH = resolve(REPO_ROOT, 'docs/oracle/k6-coverage/scenario-unreached.json')

const NPC_AKARA = 148

export const TAIL_TARGET_VAS: readonly string[] = [
  'D2Game:0x6FC805F0',
  'D2Game:0x6FC88D20',
  'D2Common:0x6FD9CB90',
]

const TAIL_TARGET_SET: ReadonlySet<string> = new Set(
  TAIL_TARGET_VAS.map((k) => {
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

function maintainNecroHpMana(driver: BotDriver): void {
  const cur = readPlayerState(driver.adapter)
  if (cur.mana < 40) {
    const pot = readPlayerInventoryItems(driver.adapter).find(
      (it) => (it.isInventory || it.isBelt) && (it.code.trim() === 'mp5' || it.code.trim() === 'rvl'),
    )
    if (pot) driver.sendC2S(encodeUseInventoryItem(pot.unitId, cur.x, cur.y))
  }
  if (cur.hp < 220) {
    const pot = readPlayerInventoryItems(driver.adapter).find(
      (it) => (it.isInventory || it.isBelt) && (it.code.trim() === 'rvl' || it.code.trim() === 'hp1'),
    )
    if (pot) driver.sendC2S(encodeUseInventoryItem(pot.unitId, cur.x, cur.y))
  }
}

function learnNecroSpearAndPrison(driver: BotDriver): void {
  // b8-necro-bonewall.d2s starts with Bone Armor (68)=1, Bone Wall (78)=20, and 18 unspent skill points.
  // Spend Teeth (67) x1 -> Corpse Explosion (74) x1 -> Bone Spear (84) x15 -> Bone Prison (88) x1.
  driver.sendC2S(encodeSpendSkillPoint(67))
  driver.stepFrames(1)
  driver.sendC2S(encodeSpendSkillPoint(74))
  driver.stepFrames(1)
  for (let i = 0; i < 15; i++) {
    driver.sendC2S(encodeSpendSkillPoint(84))
    driver.stepFrames(1)
  }
  driver.sendC2S(encodeSpendSkillPoint(88))
  driver.stepFrames(2)
}

function enterWarpWithSearch(driver: BotDriver, destLevelId: number, primarySkillId: number): void {
  let ok = driver.enterWarp({ destLevelId }, { maxFrames: 400 })
  if (!ok || driver.currentAreaId !== destLevelId) {
    const curLvl = driver.currentAreaId
    for (const r of readGeneratedLevelRooms(driver.adapter, curLvl)) {
      if (driver.currentAreaId === destLevelId) break
      maintainNecroHpMana(driver)
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 8,
        maxFrames: 180,
        engageBlockingMonsters: true,
        primarySkillId,
        stopWhen: () =>
          readActiveUnits(driver.adapter).warps.some(
            (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
          ),
      })
      if (
        readActiveUnits(driver.adapter).warps.some(
          (w) => w.levelId === curLvl && w.destLevelId === destLevelId,
        )
      ) {
        ok = driver.enterWarp({ destLevelId }, { maxFrames: 400 })
        if (ok && driver.currentAreaId === destLevelId) break
      }
    }
  }
  if (driver.currentAreaId !== destLevelId) {
    throw new Error(`Failed warp transition from L${driver.currentAreaId} -> L${destLevelId} @f${driver.frame}`)
  }
  maintainNecroHpMana(driver)
}

interface TailScenarioDef {
  readonly id: string
  readonly name: string
  readonly batch: string
  readonly expectedVas: readonly string[]
  readonly build: (resolveAreaBootstrap: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly TailScenarioDef[] = [
  // -------------------------------------------------------------------------
  // Candidate 1 (L3a): D2Game:0x6FC805F0 (Tristram Gibbet dual-spawn failure)
  // -------------------------------------------------------------------------
  {
    id: 'c1-tristram-gibbet',
    name: 'k9-t3-tail-a1-tristram-gibbet-block',
    batch: 'L3',
    expectedVas: ['D2Game:0x6FC805F0'],
    build(resolveAreaBootstrap) {
      const d2s = readFileSync(join(T3_SAVES_DIR, 'b8-necro-bonewall.d2s'))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 4500,
      })
      driver.stepFrames(5)
      learnNecroSpearAndPrison(driver)

      // 1) L5 Dark Wood -> Tree of Inifuss (Obj 30) -> pickup 'bks' -> L1 -> Akara 0x70
      if (!driver.useWaypoint(5, { maxFrames: 300 })) throw new Error('WP L5 failed')
      const treeRoom = readGeneratedLevelRooms(driver.adapter, 5).find(
        (r) => r.levelPresetId === 161 || r.presets.some((pr) => pr.unitType === 2 && pr.classId === 30),
      )
      if (!treeRoom) throw new Error('Tree of Inifuss room not found in L5')
      driver.walkTo(treeRoom.subX + (treeRoom.subW >> 1), treeRoom.subY + (treeRoom.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 84,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 5 && o.classId === 30),
      })
      const tree = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 5 && o.classId === 30)
      if (!tree) throw new Error('Tree of Inifuss Obj 30 not found in L5')
      driver.selectSkill('right', 84)
      for (let k = 0; k < 25; k++) {
        maintainNecroHpMana(driver)
        const host = readActiveUnits(driver.adapter).monsters.find(
          (m) =>
            m.levelId === 5 &&
            !m.isDead &&
            m.isHostile &&
            m.isKillable &&
            distSq(tree.x, tree.y, m.x, m.y) <= 18 * 18,
        )
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(12)
      }
      driver.operateObject({ unitId: tree.unitId }, { maxFrames: 140 })
      driver.stepFrames(25, () =>
        readActiveUnits(driver.adapter).groundItems.some((g) => g.code.trim() === 'bks'),
      )
      driver.pickupGroundItem('bks', { maxFrames: 180 })
      if (!driver.useWaypoint(1, { maxFrames: 450 })) {
        const tp = readPlayerInventoryItems(driver.adapter).find(
          (it) => it.isInventory && (it.code.trim() === 'tsc' || it.code.trim() === 'tbk'),
        )
        if (tp) {
          const cur = readPlayerState(driver.adapter)
          driver.sendC2S(encodeUseInventoryItem(tp.unitId, cur.x, cur.y))
          driver.stepFrames(16)
          const tpObj = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 5 && o.classId === 59)
          if (tpObj) driver.enterPortal(tpObj.unitId, { maxFrames: 180 })
        }
      }
      driver.talkToNpc(NPC_AKARA, { scrollIds: [0x70], maxFrames: 320 })

      // 2) L4 Stony Field -> Cairn Stones (Obj 17..21) -> Red Portal -> L38 Tristram
      if (!driver.useWaypoint(4, { maxFrames: 320 })) throw new Error('WP L4 failed')
      const stoneRoom = readGeneratedLevelRooms(driver.adapter, 4).find(
        (r) =>
          r.levelPresetId === 160 ||
          r.presets.some((pr) => pr.unitType === 2 && pr.classId >= 17 && pr.classId <= 21),
      )
      if (!stoneRoom) throw new Error('Cairn Stones room not found in L4')
      driver.walkTo(stoneRoom.subX + (stoneRoom.subW >> 1), stoneRoom.subY + (stoneRoom.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 700,
        engageBlockingMonsters: true,
        primarySkillId: 84,
        stopWhen: () =>
          readActiveUnits(driver.adapter).objects.some(
            (o) => o.levelId === 4 && o.classId >= 17 && o.classId <= 21,
          ),
      })
      driver.selectSkill('right', 84)
      for (let k = 0; k < 25; k++) {
        maintainNecroHpMana(driver)
        const host = readActiveUnits(driver.adapter).monsters.find(
          (m) =>
            m.levelId === 4 &&
            !m.isDead &&
            m.isHostile &&
            m.isKillable &&
            distSq(stoneRoom.subX + 10, stoneRoom.subY + 10, m.x, m.y) <= 22 * 22,
        )
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(12)
      }
      for (let round = 0; round < 5; round++) {
        if (readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 4 && o.portalDestLevelId === 38)) {
          break
        }
        const unlit = readActiveUnits(driver.adapter).objects.filter(
          (o) => o.levelId === 4 && o.classId >= 17 && o.classId <= 21 && o.animMode === 0,
        )
        if (unlit.length === 0) break
        for (const st of unlit) driver.operateObject({ unitId: st.unitId }, { maxFrames: 80 })
      }
      driver.stepFrames(220, () =>
        readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 4 && o.portalDestLevelId === 38),
      )
      const portal = readActiveUnits(driver.adapter).objects.find(
        (o) => o.levelId === 4 && o.portalDestLevelId === 38,
      )
      if (!portal || !driver.enterPortal(portal.unitId, { maxFrames: 200 }) || driver.currentAreaId !== 38) {
        throw new Error(`Failed entering L38 Tristram (area=L${driver.currentAreaId})`)
      }

      // 3) Clear around Gibbet Obj[26], place horizontal Bone Walls South of (gibX+3, gibY+3),
      //    open Gibbet and run onto (gibX+4, gibY+3) before the 20f event fires:
      //    - Attempt 1 at (gibX+3, gibY+3) fails (player blocks).
      //    - 0x6FC54130 (mask=0x0100) picks (gibX-1, gibY+1) overlapping Gibbet 0x0410.
      //    - Attempt 2 MONSTER_SpawnAtCoords(146, mask=0x3C01) fails -> D2Game:0x6FC805F0!
      const gibRoom = readGeneratedLevelRooms(driver.adapter, 38).find((r) =>
        r.presets.some((pr) => pr.unitType === 2 && pr.classId === 26),
      )
      if (!gibRoom) throw new Error('Gibbet room not found in L38')
      const gp = gibRoom.presets.find((pr) => pr.unitType === 2 && pr.classId === 26)!
      driver.walkTo(gp.x, gp.y, {
        arrivalRadius: 6,
        maxFrames: 500,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      driver.selectSkill('right', 84)
      for (let k = 0; k < 25; k++) {
        maintainNecroHpMana(driver)
        const host = readActiveUnits(driver.adapter).monsters.find(
          (m) =>
            m.levelId === 38 &&
            !m.isDead &&
            m.isHostile &&
            m.isKillable &&
            distSq(gp.x, gp.y, m.x, m.y) <= 22 * 22,
        )
        if (!host) break
        driver.sendC2S(encodeRightSkillOnLocation(host.x, host.y))
        driver.stepFrames(12)
      }
      const gib = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 38 && o.classId === 26)
      if (!gib) throw new Error('Gibbet Obj[26] not found in L38')

      const tx = gib.x + 3
      const ty = gib.y + 3
      driver.walkTo(tx - 2, ty - 6, { arrivalRadius: 1, maxFrames: 160 })
      driver.selectSkill('right', 78) // Bone Wall Lv20
      for (const [wx, wy] of [
        [tx - 2, ty + 3],
        [tx - 2, ty + 6],
        [tx + 3, ty + 3],
      ]) {
        maintainNecroHpMana(driver)
        driver.sendC2S(encodeRightSkillOnLocation(wx!, wy!))
        driver.stepFrames(10)
      }
      driver.walkTo(gib.x, gib.y - 2, { arrivalRadius: 1, maxFrames: 100 })
      driver.operateObject({ unitId: gib.unitId }, { maxFrames: 60 })
      driver.sendC2S(encodeRunToLocation(tx + 1, ty))
      driver.stepFrames(8)
      driver.sendC2S(encodeRunToLocation(tx + 1, ty))
      driver.stepFrames(40)

      return driver.finishAndExport('k9-t3-tail-a1-tristram-gibbet-block', {
        description:
          'K9-T3 Tail L3a: Tristram Gibbet Obj[26] open with South Bone Walls + player on (gibX+4,gibY+3) exploiting 0x0100 vs 0x3C01 mismatch onto Gibbet 0x0410 -> ACT1Q4_StoreTristramPortalUnitIfInTristram_6FC805F0 (D2Game:0x6FC805F0) (#2126)',
      }).bundle
    },
  },

  // -------------------------------------------------------------------------
  // Candidate 2 (L3b): D2Game:0x6FC88D20 (Countess Chest Obj[371] Event 7)
  // -------------------------------------------------------------------------
  {
    id: 'c2-countess-ev7',
    name: 'k9-t3-tail-a1-countess-chest-ev7',
    batch: 'L3',
    expectedVas: ['D2Game:0x6FC88D20'],
    build(resolveAreaBootstrap) {
      const d2s = readFileSync(join(T3_SAVES_DIR, 'b8-necro-bonewall.d2s'))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 4500,
      })
      driver.stepFrames(5)
      learnNecroSpearAndPrison(driver)

      // 1) WP L6 -> L20 -> L21 -> L22 -> L23 -> L24 -> L25 (Tower Cellar Level 5)
      if (!driver.useWaypoint(6, { maxFrames: 300 })) throw new Error('WP L6 failed')
      for (const dest of [20, 21, 22, 23, 24, 25]) {
        enterWarpWithSearch(driver, dest, 84)
      }

      // 2) Approach Countess room until Obj[371] loads (CryptCountess1: chest=(12526,11070), trap=(12531,11075))
      driver.walkTo(12531, 11075, {
        arrivalRadius: 3,
        maxFrames: 600,
        engageBlockingMonsters: true,
        primarySkillId: 84,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 25 && o.classId === 371),
      })
      const chest = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 25 && o.classId === 371)
      if (!chest) throw new Error('Countess Chest Obj[371] not found in L25')
      const trapX = chest.x + 5
      const trapY = chest.y + 5

      const rogues = readActiveUnits(driver.adapter).monsters.filter(
        (m) => m.levelId === 25 && m.classId === 45 && !m.isDead,
      )
      if (rogues.length === 0) throw new Error('Countess pack not found in L25')
      const countessId = Math.min(...rogues.map((m) => m.unitId))

      // 3) Aggro Countess pack at (12532, 11048), pull a minion onto (trapX, trapY), pin with Bone Prison (88)
      driver.walkTo(12532, 11048, { arrivalRadius: 2, maxFrames: 200 })
      for (const [wx, wy] of [
        [12531, 11056],
        [12531, 11066],
        [trapX, trapY],
        [trapX + 1, trapY + 2],
      ]) {
        maintainNecroHpMana(driver)
        driver.walkTo(wx!, wy!, { arrivalRadius: 1, maxFrames: 90 })
        driver.stepFrames(8)
      }

      let pinnedId: number | null = null
      for (let t = 0; t < 180; t++) {
        maintainNecroHpMana(driver)
        driver.stepFrames(2)
        const grid = readLoadedCollisionGrid(driver.adapter)
        const msk = grid.getMask(trapX, trapY) ?? 0
        const onTile = readActiveUnits(driver.adapter).monsters.find(
          (m) =>
            m.levelId === 25 &&
            !m.isDead &&
            m.unitId !== countessId &&
            Math.abs(m.x - trapX) + Math.abs(m.y - trapY) <= 1,
        )
        if (onTile && (msk & 0x3c01) !== 0) {
          driver.selectSkill('right', 88) // Bone Prison
          driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, onTile.unitId))
          driver.stepFrames(8)
          pinnedId = onTile.unitId
          break
        }
        if (t % 20 === 15) {
          const mList = readActiveUnits(driver.adapter).monsters.filter(
            (m) => m.classId === 45 && !m.isDead && m.unitId !== countessId,
          )
          let closest = mList[0]
          for (const cand of mList) {
            if (closest === undefined || distSq(cand.x, cand.y, trapX, trapY) < distSq(closest.x, closest.y, trapX, trapY)) {
              closest = cand
            }
          }
          if (closest) {
            const dx = Math.sign(trapX - closest.x) || 1
            const dy = Math.sign(trapY - closest.y) || 1
            driver.walkTo(trapX + dx * 2, trapY + dy * 2, { arrivalRadius: 1, maxFrames: 40 })
          }
        }
      }
      if (pinnedId === null) throw new Error('Failed to pin a Countess minion on (chestX+5, chestY+5)')

      // 4) Lure Countess East into room[14] (x~12564, y~11038) and hold her with Bone Prison (88)
      const findCountess = () =>
        readActiveUnits(driver.adapter).monsters.find((m) => m.unitId === countessId && !m.isDead)
      for (const [wx, wy] of [
        [12532, 11044],
        [12546, 11038],
        [12560, 11038],
        [12572, 11038],
      ]) {
        maintainNecroHpMana(driver)
        driver.walkTo(wx!, wy!, { arrivalRadius: 2, maxFrames: 80 })
        for (let w = 0; w < 10; w++) {
          const c = findCountess()
          if (!c || chebyshevDist(c.x, c.y, wx!, wy!) <= 9) break
          driver.stepFrames(4)
        }
      }
      const cToPrison = findCountess()
      if (!cToPrison) throw new Error('Countess vanished before prisoning in room[14]')
      driver.selectSkill('right', 88)
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cToPrison.unitId))
      driver.stepFrames(8)
      let countessPos = { x: cToPrison.x, y: cToPrison.y }

      // 5) Step into room[13] (12582, 11038): room[14] stays active, room[11] deactivates & archives Obj[371] + pinned minion!
      driver.walkTo(12582, 11038, { arrivalRadius: 1, maxFrames: 90 })
      for (let w = 0; w < 45; w++) {
        maintainNecroHpMana(driver)
        driver.stepFrames(5)
        if (!readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 25 && o.classId === 371)) {
          break
        }
      }
      if (readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 25 && o.classId === 371)) {
        throw new Error('Obj[371] failed to deactivate in room[11]')
      }

      // 6) Kill Countess from room[13] ([+0x118]=1, [+0x119]=0 since Obj[371] is inactive),
      //    then cast Bone Walls over her death tile in active room[14]!
      driver.selectSkill('right', 84)
      for (let k = 0; k < 25; k++) {
        maintainNecroHpMana(driver)
        const c = findCountess()
        if (!c) break
        countessPos = { x: c.x, y: c.y }
        driver.sendC2S(encodeRightSkillOnLocation(c.x, c.y))
        driver.stepFrames(8)
      }
      driver.selectSkill('right', 78)
      for (const [dx, dy] of [
        [0, 0],
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        maintainNecroHpMana(driver)
        driver.sendC2S(encodeRightSkillOnLocation(countessPos.x + dx!, countessPos.y + dy!))
        driver.stepFrames(8)
      }

      // 7) Step West into room[14] (12576, 11038) -> room[11] reactivates:
      //    - Restored minion blocks (chestX+5, chestY+5); Bone Wall blocks Countess death tile
      //    - Obj[371] InitFn[47] (0x6FC88AB0) sees [+0x118]==1 && [+0x119]==0 -> arms Object Event 7 (+10f)
      //    - 10 frames later -> D2Game:0x6FC88D20 fires!
      driver.walkTo(12576, 11038, {
        arrivalRadius: 1,
        maxFrames: 60,
        stopWhen: () => readActiveUnits(driver.adapter).objects.some((o) => o.levelId === 25 && o.classId === 371),
      })
      driver.stepFrames(25)

      return driver.finishAndExport('k9-t3-tail-a1-countess-chest-ev7', {
        description:
          'K9-T3 Tail L3b: L25 Tower Cellar 5 pin minion on (chestX+5,chestY+5) -> lure/kill Countess from room[13] after room[11] evicts Obj[371] -> Bone Wall death tile -> reactivate room[11] so InitFn[47] arms Obj[371] Event 7 -> ACT1Q5_OnPortalLightningTimerEvent_6FC88D20 (D2Game:0x6FC88D20) (#2126)',
      }).bundle
    },
  },

  // -------------------------------------------------------------------------
  // Candidate 3 (L4): D2Common:0x6FD9CB90 (COLLISION_FindFreeCoordsNear #11135)
  // -------------------------------------------------------------------------
  {
    id: 'c3-corridor-coll-fallback',
    name: 'k9-t3-tail-corridor-coll-fallback',
    batch: 'L4',
    expectedVas: ['D2Common:0x6FD9CB90'],
    build(resolveAreaBootstrap) {
      const d2s = readFileSync(join(T3_SAVES_DIR, 'b8-necro-bonewall.d2s'))
      const driver = BotDriver.create({
        d2s,
        mapSeed: 12345,
        difficulty: 0,
        resolveAreaBootstrap,
        maxFrames: 4500,
      })
      driver.stepFrames(5)
      learnNecroSpearAndPrison(driver)

      // 1) WP L3 Cold Plains -> enter L9 Cave Level 1
      if (!driver.useWaypoint(3, { maxFrames: 300 })) throw new Error('WP L3 failed')
      enterWarpWithSearch(driver, 9, 84)

      // 2) Navigate to L9 seed=12345 room[0] ((7820,6580) 40x40), whose entire size-2 walkable strip
      //    is a 1-column West-border pocket (x=7820, y=6608..6619), and pull nearby packs to (7820, 6608).
      driver.walkTo(7850, 6630, { arrivalRadius: 4, maxFrames: 250, engageBlockingMonsters: false })
      driver.walkTo(7820, 6608, { arrivalRadius: 2, maxFrames: 250, engageBlockingMonsters: false })
      driver.walkTo(7810, 6605, { arrivalRadius: 4, maxFrames: 120, engageBlockingMonsters: false })
      driver.walkTo(7814, 6620, { arrivalRadius: 4, maxFrames: 120, engageBlockingMonsters: false })
      driver.walkTo(7820, 6608, { arrivalRadius: 1, maxFrames: 160, engageBlockingMonsters: false })

      const aliveInRoom0 = () =>
        readActiveUnits(driver.adapter).monsters.filter(
          (m) =>
            m.levelId === 9 &&
            !m.isDead &&
            m.isHostile &&
            m.x >= 7820 &&
            m.x < 7860 &&
            m.y >= 6580 &&
            m.y < 6620,
        )
      const deadInRoom0 = () =>
        readActiveUnits(driver.adapter).monsters.filter(
          (m) =>
            m.levelId === 9 &&
            m.isDead &&
            m.x >= 7820 &&
            m.x < 7860 &&
            m.y >= 6580 &&
            m.y < 6620,
        )

      // 3) Kill a monster inside room[0] (creates corpse anchored at (7820, 6612)).
      driver.selectSkill('right', 84)
      driver.stepFrames(2)
      for (let t = 0; t < 260; t++) {
        maintainNecroHpMana(driver)
        driver.stepFrames(2)
        const ir = aliveInRoom0()
        if (ir.length >= 1) {
          driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, ir[0]!.unitId))
          driver.stepFrames(14)
        }
        if (deadInRoom0().length >= 3) break
      }
      const corpses = deadInRoom0()
      if (corpses.length === 0) throw new Error('No monster corpse anchored inside L9 room[0]')
      const corpseIds = new Set(corpses.map((m) => m.unitId))

      // 4) Pre-clear corridor West through roomW1 (staying x >= 7780 so room[0] stays active)
      //    so the subsequent sprint to roomW2 completes well inside Bone Wall's 600f lifetime.
      driver.walkTo(7784, 6605, {
        arrivalRadius: 3,
        maxFrames: 250,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      driver.walkTo(7819, 6607, {
        arrivalRadius: 1,
        maxFrames: 120,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })

      // 5) Cast 3 horizontal Bone Walls from due North (7819, 6607) targeting (7819, 6618/6615/6612)
      //    so exact segments sit in active roomW1 on x=7819 blocking r=0 (6612), r=3 (6615), r=6 (6618).
      maintainNecroHpMana(driver)
      driver.selectSkill('right', 78)
      driver.stepFrames(2)
      for (const by of [6618, 6615, 6612]) {
        maintainNecroHpMana(driver)
        driver.sendC2S(encodeRightSkillOnLocation(7819, by))
        driver.stepFrames(13)
      }

      // 6) Sprint West along y=6607 to (7790, 6605), cast (7819, 6609) (blocks r=3 North) and
      //    (7820, 6616) (advances room[0]->tSeed so the 1-in-3 corpse survival roll passes on eviction).
      driver.walkTo(7812, 6607, { arrivalRadius: 2, maxFrames: 60, engageBlockingMonsters: false })
      driver.walkTo(7790, 6605, {
        arrivalRadius: 4,
        maxFrames: 80,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      maintainNecroHpMana(driver)
      driver.selectSkill('right', 78)
      driver.stepFrames(2)
      driver.sendC2S(encodeRightSkillOnLocation(7819, 6609))
      driver.stepFrames(13)
      maintainNecroHpMana(driver)
      driver.sendC2S(encodeRightSkillOnLocation(7820, 6616))
      driver.stepFrames(13)

      // 7) Step West into roomW2 (x < 7780, 2 rooms West of room[0]) and wait for room[0] to deactivate
      //    and archive the corpse into MONREG while the x=7819 Bone Walls stay active in roomW1.
      driver.walkTo(7790, 6605, {
        arrivalRadius: 4,
        maxFrames: 200,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      driver.walkTo(7770, 6605, {
        arrivalRadius: 3,
        maxFrames: 250,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      const pW2 = readPlayerState(driver.adapter)
      if (pW2.x >= 7780) throw new Error(`Failed entering roomW2: p=(${pW2.x},${pW2.y})`)
      let deactivated = false
      for (let w = 0; w < 50; w++) {
        maintainNecroHpMana(driver)
        driver.stepFrames(5)
        if (!readActiveUnits(driver.adapter).monsters.some((m) => corpseIds.has(m.unitId))) {
          deactivated = true
          break
        }
      }
      if (!deactivated) throw new Error('L9 room[0] failed to deactivate')

      // 8) Step East across x=7780 into roomW1 -> room[0] reactivates and runs MONREG restore:
      //    - Attempt 1 (r=0 @ 6612) blocked by (7819,6612)
      //    - Attempt 2 (r=3,6,9,12,15 @ 6609/6615/6618) blocked by (7819,6609/6615/6618)
      //    - Attempt 3 (REGPOP_FindPackSpawnCoords 20 random probes in 1600-tile room) misses
      //    - Attempt 4 falls back to D2Common:0x6FD9CB90 (COLLISION_FindFreeCoordsNear #11135)!
      driver.walkTo(7786, pW2.y, {
        arrivalRadius: 2,
        maxFrames: 120,
        engageBlockingMonsters: true,
        primarySkillId: 84,
      })
      driver.stepFrames(15)

      return driver.finishAndExport('k9-t3-tail-corridor-coll-fallback', {
        description:
          'K9-T3 Tail L4: L9 Cave Level 1 room[0] corpse anchored at (7820,6612) + x=7819 Bone Walls in roomW1 sealing r=0,3,6 -> deactivate room[0] from roomW2 -> reactivate room[0] forcing MONREG restore fallback -> COLLISION_FindFreeCoordsNear (D2Common:0x6FD9CB90) (#2126)',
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
  readonly hitTailTargetVas: readonly string[]
  readonly bonusUnreachedHits: readonly string[]
  readonly totalCoverHits: number
  readonly divergenceSummary: string | null
}

function runHeadlessOracleAsync(
  scenarioPath: string,
  outTracePath: string,
): Promise<{ status: number; stdout: string; stderr: string }> {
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
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('close', (code) => {
      resolvePromise({ status: code ?? 1, stdout, stderr })
    })
  })
}

async function verifyAndProcessScenario(
  def: TailScenarioDef,
  bundle: PlayRecordingBundle113c,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  scratchRoot: string,
  allSpUnreached: ReadonlySet<string>,
  opts: { readonly runOracle: boolean; readonly writeFixtures: boolean },
): Promise<RunOutcome> {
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
      hitTailTargetVas: [],
      bonusUnreachedHits: [],
      totalCoverHits: 0,
      divergenceSummary: 'oracle-skipped',
    }
  }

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

  const run = await runHeadlessOracleAsync(scenarioPath, tracePath)
  if (run.status !== 0 || !existsSync(tracePath)) {
    throw new Error(
      `[${def.name}] Real 1.13c Wine run failed (rc=${run.status}):\n${run.stderr.slice(-2500)}`,
    )
  }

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
  const hitTailTargetVas = [...hitSet].filter((k) => TAIL_TARGET_SET.has(k)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const bonusUnreachedHits = [...hitSet]
    .filter((k) => allSpUnreached.has(k) && !TAIL_TARGET_SET.has(k))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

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
    if (opts.writeFixtures && hitExpectedVas.length > 0) {
      const destBundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${def.name}.d2play.json`)
      const destTracePath = join(BOT_PLAY_RECORDINGS_DIR, `${def.name}.dll-trace.ndjson.gz`)
      writeFileAtomic(destBundlePath, JSON.stringify(bundle))
      writeFileAtomic(destTracePath, deterministicGzipSync(rawTraceBytes))
      console.log(
        `  WROTE zero-div fixtures: ${relative(REPO_ROOT, destBundlePath)} + .dll-trace.ndjson.gz`,
      )
    }
  }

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
    hitTailTargetVas,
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

  const selected =
    onlyIds === null
      ? SCENARIOS
      : SCENARIOS.filter((s) => onlyIds!.has(s.id) || onlyIds!.has(s.name))
  if (selected.length === 0) {
    throw new Error(`No scenarios matched --only=${[...(onlyIds ?? [])].join(',')}`)
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  const allSpUnreached = loadAllSpUnreachedSet()

  const ownedScratch = scratchDir === null
  const scratchRoot = scratchDir ?? mkdtempSync(join(tmpdir(), 'd2w-k9-t3-tail-'))
  mkdirSync(scratchRoot, { recursive: true })

  const built: Array<{ readonly def: TailScenarioDef; readonly bundle: PlayRecordingBundle113c }> = []
  for (const def of selected) {
    console.log(`[record-k9-t3-tail] Building ${def.name} (${def.batch})...`)
    const bundle = def.build(resolveAreaBootstrap)
    console.log(`  built ${def.name}: ${bundle.scenario.frames} frames, ${bundle.scenario.inputs.length} inputs`)
    built.push({ def, bundle })
  }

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
        `[${tag}] ${outcome.name}: coverHits=${outcome.totalCoverHits} expected=${outcome.hitExpectedVas.length}/${def.expectedVas.length} tailHits=[${outcome.hitTailTargetVas.join(', ')}] missed=[${outcome.missedExpectedVas.join(', ')}] bonus=[${outcome.bonusUnreachedHits.join(', ')}]${outcome.divergenceSummary ? '\n  DIV: ' + outcome.divergenceSummary : ''}`,
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, built.length) }, () => worker()))

  if (ownedScratch) {
    rmSync(scratchRoot, { recursive: true, force: true })
  }

  if (reportOut !== null) {
    writeFileSync(reportOut, JSON.stringify({ outcomes }, null, 2) + '\n')
    console.log(`[record-k9-t3-tail] Wrote outcome summary -> ${reportOut}`)
  }
}

main().catch((err) => {
  console.error('[record-k9-t3-tail] FATAL:', err instanceof Error ? err.stack : err)
  process.exit(1)
})
