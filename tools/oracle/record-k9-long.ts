#!/usr/bin/env npx tsx
/**
 * `#2109` (`[K9-15]`) — Deterministic Bot Recording Harness for Long-Tail Rulesets &
 * Secondary Entities (`group: 'K9-LONG'`):
 *
 * 1. `k9-long-classic-a4-diablo` (`k9-long-classic-a4-diablo.d2s`, `statusFlags=0x00`, `difficulty=0`):
 *    Classic (non-expansion, `pGame+0x70 === 0`) Lv65 Sorceress equipped with 7 Classic Normal
 *    Uniques (`wItemFormat=2`): verifies `C2S 0x60` weapon-swap rejection (0 `S2C 0x97`),
 *    Classic 6x4 personal stash (`(0,4)` rejected, `(5,3)` accepted), full Act 4 Chaos Sanctuary
 *    (5 seals `392..396` + 3 seal bosses + `243:diablo` kill -> Classic-only `S2C 0x89 0x0D`
 *    victory event + `S2C 0x5D 0x17 0x02` + `w26` complete + NO `S2C 0x61`), return to `L103`
 *    and Tyrael (`367`, scroll `0x4E20`) spawning NO Harrogath `Obj 566` portal, and live
 *    `exportD2s()` with `statusFlags === 0x00`, `progression === 4`.
 * 2. `k9-long-hardcore-death` (`k9-long-hardcore-sp.d2s`, `statusFlags=0x24`, `difficulty=0`):
 *    Single-player Hardcore permadeath in `L2 Blood Moor` (`S2C 0x5A 0x06 0x04` HC death
 *    announcement -> `PLRMODE_DEAD (17)`, corpse `uid=2`, `pClient+0x0A === 0x2C`, live
 *    `exportD2s()[0x24] === 0x2C`), ghost-state `C2S 0x03` move ignored, and final-frame
 *    `C2S 0x41` respawn refused via `0x6FCF14B0 -> 0x6FC4D090 -> 0x6FC6B7F0` emitting
 *    `S2C 0x5A 0x03 0x04` disconnect + freeing both player and corpse (`t0=[]`).
 * 3. `k9-long-diablo-boneprison` (`k9-long-traps-and-diablo.d2s`, `statusFlags=0x20`, `difficulty=0`):
 *    `L108` Chaos Sanctuary 5 seals + 3 seal bosses -> `243:diablo` spawn -> open Town Portal
 *    (`Obj 59`) near Central Star -> triggers `Skill 199:DiabPrison` (`0xC7`, `0x6FCD4410 ->
 *    0x6FD0FB80 -> 0x6FD0F940` using `0x6FD2F3C0`) spawning all 4 Bone Prisons
 *    (`340:boneprison1`, `341:boneprison2`, `342:boneprison3`, `343:boneprison4`) in F3+ `t1`.
 * 4. `k9-long-spawners-traps-guards` (`k9-long-traps-and-diablo.d2s`, `statusFlags=0x20`, `difficulty=0`):
 *    Operates trapped Act 3 containers (`L79` `bTrapIndex=3 -> 329:trap-poisoncloud`,
 *    `bTrapIndex=4 -> 369:trap-nova`; `L80` `bTrapIndex=1 -> 330:trap-lightning`) and visits
 *    `L111` Frigid Highlands to observe allied guard `522:act5barb1` and active imp spawner
 *    `528:evilhut` (lingering to capture live imp spawning).
 * 5. `k9-long-lv1-natural-curve` (`k9-long-lv1-natural.d2s`, `level=1, exp=0`, `difficulty=0`):
 *    Fresh Lv1 natural leveling (`Lv1 -> Lv6+`), low-level stamina drain & regen (explicit
 *    `C2S 0x01` walk + standing recovery), natural `PLAYER_LevelUp` (`0x6FD0B090`), and spending
 *    natural `C2S 0x3A` stat + `C2S 0x3B` skill points to unlock & cast Lv1 and Lv6 skills
 *    (avoiding Flavie `266` via waypoints).
 * 6. `k9-long-hardcore-party-loot` (`k9-long-hardcore-sp.d2s` + `k9-long-hardcore-p2.d2s`,
 *    `statusFlags=0x24`, `gameType=2`, `difficulty=0`):
 *    2-client Hardcore party (`C2S 0x5E` invite/accept) + `C2S 0x5D` loot-corpse consent
 *    grant/revoke/re-grant (`S2C 0x8C` + `S2C 0x5A 0x07` color `0x04`/`0x09`) -> Client 1 combat
 *    permadeath -> Client 2 loots all 5 equipped items (`cap, lbl, lbt, lgl, sst`) via `C2S 0x13`
 *    in zero-divergence real-DLL lockstep, preserving Client 1 `exportD2s()[0x24] === 0x2C`.
 *
 * Usage:
 *   ORACLE_BUILD=... npx tsx tools/oracle/record-k9-long.ts [--only classic|hc|boneprison|traps|lv1|hcloot] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { STATES_CheckState113c } from '../../src/server/common/statlist.ts'
import { SUNIT_GetServerUnit113c } from '../../src/server/game/game-strc.ts'
import { D2ObjectsTxt_SIZE } from '../../src/server/mem/layout.generated.ts'
import {
  bytesToHex,
  type CharClassId,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PLAY_RECORDING_FORMAT_113C,
  PlayRecorder113c,
  exportPlayRecording113c,
  playRecordingBytesToBase64,
  type PlayRecordedClientSpec113c,
  type PlayRecordedInput113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_RELATION_BUTTON_LOOT,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeAddStatPoint,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sTradeButton,
  encodeInteractWithEntity,
  encodeLeftSkillOnUnit,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcQuestMessage,
  encodePartyAction,
  encodePickupInventoryToCursor,
  encodePlayerRelationship,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSelectSkill,
  encodeSocketItem,
  encodeSpendSkillPoint,
  encodeSwapWeapons,
  encodeUseInventoryItem,
  encodeWalkToLocation,
  findBestFrontierTile,
  findNearestWalkableTile,
  findPath,
  hasClearLine,
  readActLevels,
  readActiveUnits,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  readPlayerQuestWord,
  readPlayerState,
  readRoomLevelId,
  readUnitRoomPtr,
  readUnitStat,
  type ObservedMonster,
  type ObservedPoint,
  type ReadOnlyKernelView,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'
import {
  encodeC2s0x68Logon,
  encodeC2s0x6cSaveChunks,
  formatHeadlessClientD2cap,
  type MultiClientScriptClientConfig,
} from './multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const DEFAULT_SEED = 12345
const CHAOS_SEED = 22222

// ---------------------------------------------------------------------------
// Shared Sorceress Teleport & Chaos Sanctuary Helpers
// ---------------------------------------------------------------------------

function drinkSorcPotions(driver: BotDriver, minMp = 50, minHpPct = 58): void {
  const p = driver.observePlayer()
  if (p.hp <= 0) return
  if (p.hp * 100 < p.maxHp * minHpPct) {
    const rvl = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'rvl')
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
      const rvl = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'rvl')
      if (rvl !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p2.x, p2.y))
        driver.stepFrames(1)
      }
    }
  }
}

function findSafeWalkable(
  driver: BotDriver,
  tx: number,
  ty: number,
  maxR = 8,
  reqLevel?: number,
  avoidHostiles = true,
): { readonly x: number; readonly y: number } | null {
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
        for (let i = 0; i < foes.length; i++) {
          const f = foes[i]!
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

function waitCastWithHeal(driver: BotDriver, maxF = 16, minHpPct = 58): void {
  for (let i = 0; i < maxF; i += 3) {
    driver.stepFrames(Math.min(3, maxF - i))
    drinkSorcPotions(driver, 45, minHpPct)
    const p = driver.observePlayer()
    if (p.hp <= 0) return
    if (i >= 11 && (p.animMode === 1 || p.animMode === 5)) return
  }
}

function teleportToCoord(
  driver: BotDriver,
  tx: number,
  ty: number,
  stopDist = 8,
  maxHops = 18,
  reqLevel?: number,
  avoidHostiles = true,
): boolean {
  driver.selectSkill('right', 54) // Teleport
  for (let h = 0; h < maxHops; h++) {
    drinkSorcPotions(driver, 45, 58)
    const p = driver.observePlayer()
    if (p.hp <= 0) return false
    if (p.mana < 26) {
      waitCastWithHeal(driver, 18)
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
        driver,
        Math.round(p.x + dx * s),
        Math.round(p.y + dy * s),
        6,
        reqLevel,
        avoidHostiles,
      )
      if (spot === null || (spot.x === p.x && spot.y === p.y)) continue
      driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
      waitCastWithHeal(driver, 16)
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
          driver,
          Math.round(p.x + Math.cos(ang + da) * 14),
          Math.round(p.y + Math.sin(ang + da) * 14),
          5,
          reqLevel,
          avoidHostiles,
        )
        if (spot === null) continue
        driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
        waitCastWithHeal(driver, 16)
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
        drinkSorcPotions(driver, 45, 58)
        driver.selectSkill('right', 54)
      }
    }
  }
  const pf = driver.observePlayer()
  return Math.hypot(tx - pf.x, ty - pf.y) <= stopDist
}

function isUniqueOrSuperUnique(driver: BotDriver, unitId: number): boolean {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pU = m.u32((pGame + 0x1320 + (unitId & 0x7f) * 4) >>> 0) >>> 0
  while (pU !== 0 && m.u32((pU + 0x0c) >>> 0) !== (unitId >>> 0)) {
    pU = m.u32((pU + 0xe4) >>> 0) >>> 0
  }
  if (pU === 0) return false
  const pMonData = m.u32((pU + 0x14) >>> 0) >>> 0
  return pMonData !== 0 && (m.u8((pMonData + 0x16) >>> 0) & 0x0a) !== 0
}

function openTownPortalAndEnter(driver: BotDriver): boolean {
  const startArea = driver.currentAreaId
  const tbk = readPlayerInventoryItems(driver.adapter).find(
    (i) => i.isInventory && (i.code === 'tbk' || i.code === 'tsc'),
  )
  if (tbk === undefined) return false
  const p = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p.x, p.y))
  driver.stepFrames(24)
  const tp = readActiveUnits(driver.adapter).objects.find(
    (o) => o.classId === 59 && o.levelId === startArea,
  )
  if (tp === undefined) return false
  return driver.enterPortal(tp.unitId, { maxFrames: 140 })
}

const CHAOS_WINGS = [
  {
    name: 'west-vizier',
    entry: [7735, 5293] as const,
    probes: [
      [7685, 5293],
      [7655, 5275],
      [7655, 5315],
    ] as const,
    plainSeal: 395,
    bossSeal: 396,
    bossClassId: 306,
    gather: [7700, 5293] as const,
  },
  {
    name: 'north-deseis',
    entry: [7793, 5235] as const,
    probes: [
      [7793, 5190],
      [7773, 5155],
      [7815, 5155],
    ] as const,
    plainSeal: 0,
    bossSeal: 394,
    bossClassId: 312,
    gather: [7793, 5205] as const,
  },
  {
    name: 'east-infector',
    entry: [7850, 5293] as const,
    probes: [
      [7895, 5293],
      [7915, 5275],
      [7915, 5315],
      [7893, 5313],
    ] as const,
    plainSeal: 393,
    bossSeal: 392,
    bossClassId: 362,
    gather: [7880, 5293] as const,
  },
] as const

function clearChaosSanctuaryAndSummonDiablo(driver: BotDriver, tag: string): ObservedMonster {
  const wpOk = driver.useWaypoint(107, { maxFrames: 400 })
  if (!wpOk || driver.currentAreaId !== 107) {
    throw new Error(`[${tag}] failed to WP to L107 (area=${driver.currentAreaId})`)
  }
  // Skip Frozen Armor (40) so melee reactive freeze (`STATE_FREEZE` + overlay 0x002A in
  // `SUNITDMG_ApplyDamage113c`) is not triggered; 70% FCR + maxed res + rvl is ample.
  for (const [wx, wy] of [
    [7794, 5860],
    [7794, 5770],
    [7794, 5670],
    [7794, 5555],
    [7793, 5460],
    [7793, 5370],
    [7793, 5293],
  ] as const) {
    if (driver.observePlayer().y > wy + 12) {
      teleportToCoord(driver, wx, wy, 14, 10)
    }
  }
  if (driver.observePlayer().areaId !== 108) {
    throw new Error(`[${tag}] failed to reach L108 Star (area=${driver.observePlayer().areaId})`)
  }

  const castOrb = (x: number, y: number): void => {
    drinkSorcPotions(driver, 50, 58)
    driver.selectSkill('right', 64)
    driver.sendC2S(encodeRightSkillOnLocation(x, y))
    waitCastWithHeal(driver, 16)
  }
  const castFb = (uid: number): void => {
    drinkSorcPotions(driver, 50, 58)
    driver.selectSkill('right', 47)
    driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, uid))
    waitCastWithHeal(driver, 15)
  }

  const popSeal = (cls: number, probes: readonly (readonly [number, number])[]): void => {
    let obj = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 108 && o.classId === cls)
    for (const [px, py] of probes) {
      if (obj !== undefined) break
      teleportToCoord(driver, px, py, 10, 8, 108)
      obj = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 108 && o.classId === cls)
    }
    if (obj === undefined) {
      throw new Error(`[${tag}] missing Chaos Seal ${cls}`)
    }
    if (obj.animMode !== 0) return
    teleportToCoord(driver, obj.x, obj.y, 12, 8, 108)
    // Telekinesis (43) opens seals cleanly from range.
    driver.selectSkill('right', 43)
    driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_OBJECT, obj.unitId))
    waitCastWithHeal(driver, 16)
    let after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj!.unitId)
    if (after !== undefined && after.animMode === 0) {
      teleportToCoord(driver, obj.x, obj.y, 3, 5, 108, false)
      driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
      waitCastWithHeal(driver, 22)
      after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj!.unitId)
    }
    if (after !== undefined && after.animMode === 0) {
      driver.operateObject(obj.unitId, { maxFrames: 120 })
      after = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj!.unitId)
    }
    if (after === undefined || after.animMode === 0) {
      throw new Error(`[${tag}] failed to open Chaos Seal ${cls} (f=${driver.frame})`)
    }
  }

  for (const w of CHAOS_WINGS) {
    teleportToCoord(driver, w.entry[0], w.entry[1], 10, 10, 108)
    if (w.plainSeal !== 0) popSeal(w.plainSeal, w.probes)
    popSeal(w.bossSeal, w.probes)
    teleportToCoord(driver, w.gather[0], w.gather[1], 10, 6, 108)
    const end = driver.frame + 900
    let killedSu = false
    let probeIdx = 0
    while (driver.frame < end && driver.observePlayer().hp > 0) {
      drinkSorcPotions(driver, 50, 58)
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
      const su = all.filter((x) => isUniqueOrSuperUnique(driver, x.unitId))
      const target = su[0] ?? all[0]
      if (target === undefined) {
        if (!killedSu && probeIdx < w.probes.length) {
          const [px, py] = w.probes[probeIdx++]!
          teleportToCoord(driver, px, py, 10, 5, 108)
          waitCastWithHeal(driver, 10)
          continue
        }
        break
      }
      const wasSu = isUniqueOrSuperUnique(driver, target.unitId)
      const dist = Math.hypot(target.x - p.x, target.y - p.y)
      if (dist < 7) {
        const dx = 7793 - target.x
        const dy = 5293 - target.y
        const len = Math.max(1, Math.hypot(dx, dy))
        teleportToCoord(
          driver,
          Math.round(target.x + (dx / len) * 14),
          Math.round(target.y + (dy / len) * 14),
          5,
          2,
          108,
        )
      } else if (dist > 17) {
        teleportToCoord(driver, target.x, target.y, 13, 3, 108)
        continue
      }
      castOrb(target.x, target.y)
      const cur = readActiveUnits(driver.adapter).monsters.find((x) => x.unitId === target.unitId)
      if (cur !== undefined && !cur.isDead && cur.hp > 0) castFb(target.unitId)
      const after = readActiveUnits(driver.adapter).monsters.find((x) => x.unitId === target.unitId)
      if (wasSu && (after === undefined || after.isDead || after.hp <= 0)) {
        killedSu = true
        console.log(`[${tag}] killed ${w.name} boss (c${w.bossClassId}) at F${driver.frame}`)
        break
      }
    }
    if (!killedSu) {
      const pf = driver.observePlayer()
      console.log(`[${tag}] WARN ${w.name} boss not confirmed killed at F${driver.frame} hp=${pf.hp}/${pf.maxHp}`)
    }
    teleportToCoord(driver, 7793, 5293, 12, 10, 108)
  }

  teleportToCoord(driver, 7793, 5308, 8, 6, 108)
  for (let i = 0; i < 45; i++) {
    const diab = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
    if (diab !== undefined) {
      console.log(`[${tag}] Diablo (243) spawned at F${driver.frame} hp=${diab.hp} pos=(${diab.x},${diab.y})`)
      return diab
    }
    waitCastWithHeal(driver, 12)
  }
  throw new Error(`[${tag}] Diablo (243) did not spawn by F${driver.frame}`)
}

// ---------------------------------------------------------------------------
// 1. Classic Act 4 Diablo (`k9-long-classic-a4-diablo`)
// ---------------------------------------------------------------------------

function recordClassicA4Diablo(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const tag = 'k9-long-classic-a4-diablo'
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-classic-a4-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: CHAOS_SEED,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 5500,
  })
  driver.stepFrames(3)
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  if (m.u32((pGame + 0x70) >>> 0) !== 0) {
    throw new Error(`[${tag}] expected Classic pGame+0x70===0`)
  }

  // (a) C2S 0x60 weapon swap -> rejected silently on Classic (0x6FCEF510 checks pGame+0x70).
  driver.sendC2S(encodeSwapWeapons())
  driver.stepFrames(5)

  // (b) Classic 6x4 personal stash (`Inventory.bin` rows 8/24): (0,4) rejected, (5,3) accepted.
  const stashOpened = driver.operateObject({ classId: 267 }, { maxFrames: 250 })
  const gcv = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'gcv')
  if (!stashOpened || gcv === undefined) {
    throw new Error(`[${tag}] failed to open stash or find gcv`)
  }
  driver.sendC2S(encodePickupInventoryToCursor(gcv.unitId))
  driver.stepFrames(4)
  driver.sendC2S(encodeC2sPlaceCursorInBuffer(gcv.unitId, 0, 4, 4)) // invalid y=4 in 6x4
  driver.stepFrames(4)
  const afterBad = readPlayerInventoryItems(driver.adapter).find((i) => i.unitId === gcv.unitId)
  if (afterBad?.animMode !== 4) {
    throw new Error(`[${tag}] Classic stash unexpectedly accepted (0,4): mode=${afterBad?.animMode}`)
  }
  driver.sendC2S(encodeC2sPlaceCursorInBuffer(gcv.unitId, 5, 3, 4)) // valid corner (5,3) in 6x4
  driver.stepFrames(4)
  const afterGood = readPlayerInventoryItems(driver.adapter).find((i) => i.unitId === gcv.unitId)
  if (afterGood?.animMode !== 0 || afterGood.invPage !== 4 || afterGood.gridX !== 5 || afterGood.gridY !== 3) {
    throw new Error(`[${tag}] Classic stash failed to store gcv at (5,3)`)
  }
  driver.sendC2S(encodeC2sTradeButton(0x12)) // close stash UI
  driver.stepFrames(4)

  // (c) Clear Chaos Sanctuary and kill Diablo (243).
  clearChaosSanctuaryAndSummonDiablo(driver, tag)
  let ang = Math.PI * 0.5
  let killedFrame = -1
  for (let s = 0; s < 120 && driver.frame < 4600; s++) {
    drinkSorcPotions(driver, 50, 58)
    const p = driver.observePlayer()
    if (p.hp <= 0) throw new Error(`[${tag}] player died fighting Diablo at F${driver.frame}`)
    const dNow = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
    if (dNow === undefined || dNow.isDead || dNow.hp <= 0) {
      killedFrame = driver.frame
      break
    }
    driver.selectSkill('right', 64) // Frozen Orb
    driver.sendC2S(encodeRightSkillOnLocation(dNow.x, dNow.y))
    waitCastWithHeal(driver, 16)
    const d2 = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
    if (d2 === undefined || d2.isDead || d2.hp <= 0) {
      killedFrame = driver.frame
      break
    }
    if (d2.hp > 600 && Math.hypot(d2.x - p.x, d2.y - p.y) <= 10) {
      driver.selectSkill('right', 42) // Static Field (Classic uncapped!)
      driver.sendC2S(encodeRightSkillOnLocation(d2.x, d2.y))
      waitCastWithHeal(driver, 15)
    } else {
      driver.selectSkill('right', 47) // Fire Ball
      driver.sendC2S(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, d2.unitId))
      waitCastWithHeal(driver, 15)
    }
    ang += 1.15
    const spot = findSafeWalkable(
      driver,
      Math.round(d2.x + Math.cos(ang) * 13),
      Math.round(d2.y + Math.sin(ang) * 13),
      4,
      108,
      false,
    )
    if (spot !== null && driver.observePlayer().mana >= 26) {
      driver.selectSkill('right', 54)
      driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
      waitCastWithHeal(driver, 16)
    }
  }
  if (killedFrame < 0) throw new Error(`[${tag}] failed to kill Classic Diablo`)
  driver.stepFrames(40)

  // (d) Return to L103 Pandemonium Fortress and talk to Tyrael (367, scroll 0x4E20);
  //     verify Classic suppresses Harrogath portal Obj 566 (0x6FCDB1FF..0x6FCDB207).
  const returned = openTownPortalAndEnter(driver)
  if (!returned || driver.currentAreaId !== 103) {
    throw new Error(`[${tag}] failed to return to L103 (area=${driver.currentAreaId})`)
  }
  // Ensure Tyrael (367) is loaded and talked to with scroll 0x4E20.
  const tyraelOk = driver.talkToNpc(367, { maxFrames: 300, scrollIds: [0x4e20], closeAfter: true })
  if (!tyraelOk) {
    const tyrael = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 367 && x.levelId === 103)
    if (tyrael === undefined) {
      throw new Error(`[${tag}] failed to talk to Tyrael (367) in L103`)
    }
    driver.walkTo(tyrael.x, tyrael.y, { arrivalRadius: 4, maxFrames: 250, engageBlockingMonsters: false })
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, tyrael.unitId))
    driver.stepFrames(6)
    driver.sendC2S(encodeNpcInit(tyrael.unitId))
    driver.stepFrames(4)
    driver.sendC2S(encodeNpcQuestMessage(tyrael.unitId, 0x4e20))
    driver.stepFrames(10)
    driver.sendC2S(encodeNpcCancel(tyrael.unitId))
  }
  driver.stepFrames(30)
  driver.checkpointQuestLog()
  driver.stepFrames(10)

  const has566 = readActiveUnits(driver.adapter).objects.some((o) => o.classId === 566)
  const w26 = readPlayerQuestWord(driver.adapter, 26)
  const expD2s = driver.adapter.exportD2s()
  console.log(
    `[${tag}] killedF=${killedFrame} endF=${driver.frame} area=${driver.currentAreaId} w26=0x${w26.toString(16)} status=0x${expD2s[0x24]!.toString(16)} prog=${expD2s[0x25]} hasObj566=${has566}`,
  )
  if (has566) throw new Error(`[${tag}] unexpected Obj 566 Harrogath portal on Classic!`)
  if (expD2s[0x24] !== 0x00 || expD2s[0x25] !== 4) {
    throw new Error(`[${tag}] unexpected Classic exportD2s: status=0x${expD2s[0x24]!.toString(16)} prog=${expD2s[0x25]}`)
  }

  return driver.finishAndExport(tag, {
    description:
      'K9-15 Classic (statusFlags=0x00, pGame+0x70=0) Act 4 Diablo kill: C2S 0x60 swap rejected, 6x4 stash rejects (0,4) & accepts (5,3), 7 Classic Normal Uniques (wItemFormat=2), S2C 0x89 0x0D Classic victory + S2C 0x5D 0x17 0x02, Tyrael 0x4E20 spawns no Obj 566, exportD2s() status=0x00 prog=4 (#2109)',
  })
}

// ---------------------------------------------------------------------------
// 2. Hardcore SP Permadeath + Ghost State + C2S 0x41 Refusal (`k9-long-hardcore-death`)
// ---------------------------------------------------------------------------

function recordHardcoreDeath(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const tag = 'k9-long-hardcore-death'
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-hardcore-sp.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 2500,
  })
  driver.stepFrames(3)
  const entered = driver.navigateToAdjacentOutdoorLevel(2, {
    maxFrames: 700,
    engageBlockingMonsters: false,
  })
  if (!entered || driver.currentAreaId !== 2) {
    throw new Error(`[${tag}] failed to enter L2 Blood Moor`)
  }
  let deathFrame = -1
  const visited = new Set<number>()
  for (let iter = 0; iter < 90; iter++) {
    const p = driver.observePlayer()
    if (p.animMode === 17) {
      deathFrame = driver.frame
      break
    }
    const foes = readActiveUnits(driver.adapter).monsters.filter(
      (x) => x.isHostile && !x.isDead && x.hp > 0 && x.levelId === 2,
    )
    if (foes.length > 0) {
      foes.sort((a, b) => (a.x - p.x) ** 2 + (a.y - p.y) ** 2 - ((b.x - p.x) ** 2 + (b.y - p.y) ** 2))
      const t = foes[0]!
      if (Math.hypot(t.x - p.x, t.y - p.y) > 3 && p.hp > 0) {
        driver.sendC2S(encodeRunToLocation(t.x, t.y))
        driver.stepFrames(18, () => driver.observePlayer().animMode === 17)
      } else {
        driver.stepFrames(25, () => driver.observePlayer().animMode === 17)
      }
      if (driver.observePlayer().animMode === 17) {
        deathFrame = driver.frame
        break
      }
    } else {
      const rooms = readGeneratedLevelRooms(driver.adapter, 2).filter((r) => !visited.has(r.roomExPtr))
      rooms.sort((a, b) => (a.subX - p.x) ** 2 + (a.subY - p.y) ** 2 - ((b.subX - p.x) ** 2 + (b.subY - p.y) ** 2))
      const r = rooms[0]
      if (r === undefined) break
      visited.add(r.roomExPtr)
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        maxFrames: 120,
        engageBlockingMonsters: false,
        stopWhen: () =>
          readActiveUnits(driver.adapter).monsters.some((x) => x.isHostile && !x.isDead && x.levelId === 2),
      })
    }
  }
  const pDead = driver.observePlayer()
  if (pDead.animMode === 17 && deathFrame < 0) deathFrame = driver.frame
  if (deathFrame < 0 || pDead.animMode !== 17) {
    throw new Error(`[${tag}] HC player did not reach PLRMODE_DEAD(17): mode=${pDead.animMode}`)
  }
  const pre41D2s = driver.adapter.exportD2s()
  if ((pre41D2s[0x24]! & 0x0c) !== 0x0c) {
    throw new Error(`[${tag}] expected HC dead flag 0x0C, got 0x${pre41D2s[0x24]!.toString(16)}`)
  }
  // Ghost state: C2S 0x03 run while dead is silently refused (t0 unchanged, 0 S2C).
  driver.stepFrames(10)
  driver.sendC2S(encodeRunToLocation(pDead.x + 5, pDead.y + 5))
  driver.stepFrames(14)
  // Final-frame C2S 0x41: Hardcore respawn refused (`0x6FCF14B0 -> 0x6FC4D090 -> 0x6FC6B7F0`),
  // broadcasts `S2C 0x5A 0x03 0x04 ... Oracle`, removes player & corpse (`t0=[]`).
  // Must be on the final stepped frame because real `D2Game.dll` destroys the empty 0-client game
  // on subsequent `D2Game.#10023` ticks.
  driver.sendC2S(encodeResurrectPlayer())
  driver.stepFrames(1)
  const post41D2s = driver.adapter.exportD2s()
  console.log(
    `[${tag}] deathF=${deathFrame} c2s41F=${driver.frame} pre41=0x${pre41D2s[0x24]!.toString(16)} post41=0x${post41D2s[0x24]!.toString(16)}`,
  )
  return driver.finishAndExport(tag, {
    description:
      'K9-15 Hardcore SP (statusFlags=0x24) permadeath: S2C 0x5A 0x06 0x04 death -> PLRMODE_DEAD(17) + corpse + pClient+0x0A=0x2C + exportD2s()[0x24]=0x2C, ghost C2S 0x03 ignored, final-frame C2S 0x41 respawn refused via S2C 0x5A 0x03 0x04 disconnect & player+corpse unlink (#2109)',
  })
}

// ---------------------------------------------------------------------------
// 3. Diablo Bone Prisons 340..343 (`k9-long-diablo-boneprison`)
// ---------------------------------------------------------------------------

function recordDiabloBonePrison(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const tag = 'k9-long-diablo-boneprison'
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: CHAOS_SEED,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 4500,
  })
  driver.stepFrames(3)
  clearChaosSanctuaryAndSummonDiablo(driver, tag)

  // Open a Town Portal (Obj 59) near the Central Star (dist < 0x55 from Diablo's tether).
  // Per D2Game:0x6FCC8E80 (`0x6FCC9563..0x6FCC9586`), `bNearPortal = 1` enables weights[15]
  // (`Skill 199:DiabPrison` = 0xC7), invoking `0x6FCD4410 -> 0x6FD0FB80 -> 0x6FD0F940` with
  // `0x6FD2F3C0` to spawn all 4 classes `340, 341, 342, 343` around the portal in one cast.
  const tbk = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'tbk')
  if (tbk === undefined) throw new Error(`[${tag}] missing tbk`)
  const p0 = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p0.x, p0.y))
  waitCastWithHeal(driver, 18, 65)

  const seenPrisons = new Map<number, number>()
  let ang = 0.5
  for (let s = 0; s < 150 && seenPrisons.size < 4 && driver.frame < 4300; s++) {
    drinkSorcPotions(driver, 35, 65)
    if (driver.observePlayer().hp <= 0) {
      throw new Error(`[${tag}] died waiting for DiabPrison at F${driver.frame}`)
    }
    const dNow = readActiveUnits(driver.adapter).monsters.find((x) => x.classId === 243)
    if (s % 2 === 0 && dNow !== undefined) {
      ang += 0.85
      const spot = findSafeWalkable(
        driver,
        Math.round(dNow.x + Math.cos(ang) * 14),
        Math.round(dNow.y + Math.sin(ang) * 14),
        4,
        108,
        false,
      )
      if (spot !== null && driver.observePlayer().mana >= 24) {
        driver.selectSkill('right', 54)
        driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
        waitCastWithHeal(driver, 12, 65)
      } else {
        waitCastWithHeal(driver, 10, 65)
      }
    } else {
      waitCastWithHeal(driver, 10, 65)
    }
    for (const mon of readActiveUnits(driver.adapter).monsters) {
      if (mon.classId >= 340 && mon.classId <= 343 && !seenPrisons.has(mon.classId)) {
        seenPrisons.set(mon.classId, driver.frame)
      }
    }
  }
  if (seenPrisons.size < 4) {
    throw new Error(
      `[${tag}] only saw Bone Prisons ${JSON.stringify([...seenPrisons.keys()])} by F${driver.frame}`,
    )
  }
  // Observe Bone Prison mode transition (mode 8 spawn -> mode 1 neutral) cleanly.
  waitCastWithHeal(driver, 36, 65)
  console.log(`[${tag}] spawned all 4 Bone Prisons:`, Object.fromEntries(seenPrisons), `endF=${driver.frame}`)
  return driver.finishAndExport(tag, {
    description:
      'K9-15 Diablo (243) Skill 199:DiabPrison (0xC7) triggered by Town Portal (Obj 59) in L108 Chaos Sanctuary, spawning all 4 Bone Prisons (340:boneprison1, 341:boneprison2, 342:boneprison3, 343:boneprison4) (#2109)',
  })
}

// ---------------------------------------------------------------------------
// 4. Trapped Containers (329/330/369) + Evil Hut (528) + Allied Guard (522)
// ---------------------------------------------------------------------------

function recordSpawnersTrapsGuards(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const tag = 'k9-long-spawners-traps-guards'
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-traps-and-diablo.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: 5600,
  })
  driver.stepFrames(3)
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  const pObjTxtBase = m.u32(0x6fdf0b94) >>> 0
  const pObjTxtCnt = m.u32(0x6fdf0b98) >>> 0

  const potTrap = (minMp = 35, minHpPct = 55): void => {
    const p = driver.observePlayer()
    if (p.mana >= minMp && p.hp * 100 >= p.maxHp * minHpPct) return
    if (p.hp * 100 < p.maxHp * minHpPct) {
      const rvl = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'rvl')
      if (rvl !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p.x, p.y))
        driver.stepFrames(2)
        return
      }
    }
    const mp = readPlayerInventoryItems(driver.adapter).find(
      (i) => i.isInventory && (i.code === 'mp5' || i.code === 'mp4'),
    )
    if (p.mana < minMp && mp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(mp.unitId, p.x, p.y))
      driver.stepFrames(2)
      return
    }
    driver.drinkPotionIfNeeded({ hpPct: minHpPct, manaPct: 60 })
    const p2 = driver.observePlayer()
    if (p2.mana < 25) {
      const rvl = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'rvl')
      if (rvl !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p2.x, p2.y))
        driver.stepFrames(2)
      }
    }
  }

  const gridLookup = (gx: number, gy: number, maxR: number, reqLevel?: number) => {
    const g = readLoadedCollisionGrid(driver.adapter)
    for (let r = 0; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue
          const x = gx + dx
          const y = gy + dy
          if (reqLevel !== undefined && g.getLevelIdAt(x, y) !== reqLevel) continue
          if (g.isWalkable(x, y, 0x1c09)) return { x, y }
        }
      }
    }
    return null
  }

  const simpleTele = (tx: number, ty: number, stopDist: number, maxHops: number, reqLevel: number): void => {
    driver.selectSkill('right', 54)
    for (let hop = 0; hop < maxHops; hop++) {
      potTrap(35, 55)
      const p = driver.observePlayer()
      if (p.mana < 24) {
        driver.stepFrames(25)
        continue
      }
      const dx = tx - p.x
      const dy = ty - p.y
      const dist = Math.hypot(dx, dy)
      if (dist <= stopDist) return
      let moved = false
      for (const stepLen of [22, 16, 11]) {
        const s = Math.min(stepLen, dist) / dist
        const spot = gridLookup(Math.round(p.x + dx * s), Math.round(p.y + dy * s), 6, reqLevel)
        if (spot === null || (spot.x === p.x && spot.y === p.y)) continue
        driver.sendC2S(encodeRightSkillOnLocation(spot.x, spot.y))
        driver.stepFrames(13)
        const p2 = driver.observePlayer()
        if (Math.hypot(p2.x - p.x, p2.y - p.y) >= 2) {
          moved = true
          break
        }
      }
      if (!moved) {
        const w = gridLookup(Math.round(p.x + Math.sign(dx) * 8), Math.round(p.y + Math.sign(dy) * 8), 8)
        if (w !== null) driver.walkTo(w.x, w.y, { maxFrames: 40, engageBlockingMonsters: false })
        else return
      }
    }
  }

  const spawnedTraps = new Map<number, string>()
  const seenSpecial = new Map<number, string>()
  const triedObjs = new Set<number>()

  for (const areaId of [79, 80, 81, 83, 78, 112, 111] as const) {
    if (areaId !== 111 && spawnedTraps.has(329) && spawnedTraps.has(330) && spawnedTraps.has(369)) {
      continue
    }
    if (driver.currentAreaId !== 103) {
      const tbk = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'tbk')
      const p = driver.observePlayer()
      if (tbk !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p.x, p.y))
        driver.stepFrames(22)
        const tp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.classId === 59 && o.levelId === driver.currentAreaId,
        )
        if (tp !== undefined) driver.enterPortal(tp.unitId, { maxFrames: 120 })
      }
    }
    const wpOk = driver.useWaypoint(areaId, { maxFrames: 500 })
    if (!wpOk || driver.currentAreaId !== areaId) {
      throw new Error(`[${tag}] failed WP to L${areaId}`)
    }
    const rooms = readGeneratedLevelRooms(driver.adapter, areaId)
    const ordered = [...rooms].sort((a, b) => (a.subY >> 6) - (b.subY >> 6) || a.subX - b.subX)
    const stride = areaId === 111 || areaId === 83 || areaId === 78 || areaId === 112 ? 2 : 3
    for (let i = 0; i < ordered.length && driver.frame < 5200; i += stride) {
      const r = ordered[i]!
      simpleTele(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), 18, 4, areaId)
      const units = readActiveUnits(driver.adapter)
      for (const mon of units.monsters) {
        if ((mon.classId === 528 || mon.classId === 522 || mon.classId === 326) && !seenSpecial.has(mon.classId)) {
          seenSpecial.set(mon.classId, `L${areaId}@(${mon.x},${mon.y}):F${driver.frame}`)
        }
      }
      if (areaId === 111) {
        if (seenSpecial.has(528) && seenSpecial.has(522)) {
          // Linger near Evil Hut (528) to observe live spawner AI ticks.
          waitCastWithHeal(driver, 60, 60)
          break
        }
        continue
      }
      for (const obj of units.objects) {
        if (obj.levelId !== areaId || obj.animMode !== 0 || triedObjs.has(obj.unitId)) continue
        if (obj.classId >= pObjTxtCnt) continue
        const pTxt = (pObjTxtBase + obj.classId * D2ObjectsTxt_SIZE) >>> 0
        const initFn = m.u8((pTxt + 0x1b1) >>> 0)
        if (initFn !== 2 && initFn !== 3 && initFn !== 57) continue
        let pU = m.u32((pGame + 0x1520 + (obj.unitId & 0x7f) * 4) >>> 0) >>> 0
        while (pU !== 0 && m.u32((pU + 0x0c) >>> 0) !== (obj.unitId >>> 0)) {
          pU = m.u32((pU + 0xe4) >>> 0) >>> 0
        }
        if (pU === 0) continue
        const pData = m.u32((pU + 0x14) >>> 0) >>> 0
        const trapByte = pData !== 0 ? m.u8((pData + 0x04) >>> 0) : 0
        const trapIdx = trapByte & 0x7f
        const expectedCls = trapIdx === 1 ? 330 : trapIdx === 3 ? 329 : trapIdx === 4 ? 369 : 0
        if (expectedCls === 0 || spawnedTraps.has(expectedCls)) continue
        triedObjs.add(obj.unitId)
        simpleTele(obj.x, obj.y, 4, 5, areaId)
        const before = new Set(readActiveUnits(driver.adapter).monsters.map((x) => x.unitId))
        driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
        driver.stepFrames(35)
        let ao = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj.unitId)
        if (ao !== undefined && ao.animMode === 0) {
          driver.operateObject(obj.unitId, { maxFrames: 80 })
          driver.stepFrames(30)
          ao = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === obj.unitId)
        }
        for (const am of readActiveUnits(driver.adapter).monsters) {
          if (!before.has(am.unitId) && (am.classId === 329 || am.classId === 330 || am.classId === 369)) {
            if (!spawnedTraps.has(am.classId)) {
              spawnedTraps.set(am.classId, `L${areaId}:obj${obj.classId}:tidx${trapIdx}:F${driver.frame}`)
              console.log(`[${tag}] spawned trap c${am.classId} in L${areaId} from obj c${obj.classId} (tidx=${trapIdx}) at F${driver.frame}`)
            }
          }
        }
        if (spawnedTraps.has(329) && spawnedTraps.has(330) && spawnedTraps.has(369)) break
      }
      if (spawnedTraps.has(329) && spawnedTraps.has(330) && spawnedTraps.has(369)) break
    }
  }
  for (const req of [329, 330, 369] as const) {
    if (!spawnedTraps.has(req)) {
      throw new Error(`[${tag}] failed to spawn trap classId=${req}; got ${JSON.stringify(Object.fromEntries(spawnedTraps))}`)
    }
  }
  if (!seenSpecial.has(522) || !seenSpecial.has(528)) {
    throw new Error(`[${tag}] missing L111 special entities 522/528; got ${JSON.stringify(Object.fromEntries(seenSpecial))}`)
  }
  driver.stepFrames(20)
  console.log(
    `[${tag}] traps=${JSON.stringify(Object.fromEntries(spawnedTraps))} special=${JSON.stringify(Object.fromEntries(seenSpecial))} endF=${driver.frame}`,
  )
  return driver.finishAndExport(tag, {
    description:
      'K9-15 Secondary entities & dungeon chest traps: opens Act 3 trapped containers spawning 329:trap-poisoncloud (bTrapIndex=3), 330:trap-lightning (bTrapIndex=1), 369:trap-nova (bTrapIndex=4), plus L111 allied guard 522:act5barb1 and active spawner 528:evilhut (#2109)',
  })
}

// ---------------------------------------------------------------------------
// 5. Lv1 Natural Progression Curve (`k9-long-lv1-natural-curve`)
// ---------------------------------------------------------------------------

function readPaladinBaseSkillsFromD2s(bytes: Uint8Array): Record<number, number> {
  const out: Record<number, number> = {}
  for (let i = 765; i < bytes.length - 32; i++) {
    if (bytes[i] === 0x69 && bytes[i + 1] === 0x66) {
      for (let k = 0; k < 30; k++) {
        const v = bytes[i + 2 + k]!
        if (v > 0) out[96 + k] = v
      }
      break
    }
  }
  return out
}

function recordLv1NaturalCurve(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const tag = 'k9-long-lv1-natural-curve'
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-lv1-natural.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 8,
    resolveAreaBootstrap,
    maxFrames: 9500,
  })
  driver.stepFrames(3)
  const m = driver.adapter.bridge.m
  const p0 = driver.observePlayer()
  if (p0.level !== 1 || readUnitStat(m, p0.pUnit, 13) !== 0) {
    throw new Error(`[${tag}] expected fresh Lv1 exp=0 save, got lv=${p0.level}`)
  }

  // Socket reqLvl<=1 chipped gems via C2S 0x28 into 5os lbw & 3os msk, then equip (C2S 0x1A).
  const lbw = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'lbw')
  const msk = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'msk')
  const aqv = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'aqv')
  if (lbw === undefined || msk === undefined || aqv === undefined) {
    throw new Error(`[${tag}] missing starter lbw/msk/aqv in save inventory`)
  }
  for (const gem of readPlayerInventoryItems(driver.adapter).filter(
    (i) => i.isInventory && (i.code === 'gcv' || i.code === 'gcg' || i.code === 'gcy'),
  )) {
    driver.sendC2S(encodePickupInventoryToCursor(gem.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeSocketItem(gem.unitId, lbw.unitId))
    driver.stepFrames(2)
  }
  for (const gem of readPlayerInventoryItems(driver.adapter).filter((i) => i.isInventory && i.code === 'gcr')) {
    driver.sendC2S(encodePickupInventoryToCursor(gem.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeSocketItem(gem.unitId, msk.unitId))
    driver.stepFrames(2)
  }
  for (const [it, loc] of [
    [msk, 1],
    [lbw, 4],
    [aqv, 5],
  ] as const) {
    driver.sendC2S(encodePickupInventoryToCursor(it.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeC2sEquipCursorItem(it.unitId, loc))
    driver.stepFrames(2)
  }

  const pEq = driver.observePlayer()
  let minStam = pEq.stamina
  let maxStamAfterDrain = 0
  let drained = false
  let spentStats = 0
  const spentSkills: number[] = []
  const levelsSeen = new Set<number>([1])
  let activatedHolyFire = false
  let castHolyBolt = false
  let lastHpF = -99
  let totalShots = 0

  const getArrows = (): number => {
    const q = readPlayerInventoryItems(driver.adapter).find((i) => i.isEquipped && i.code === 'aqv')
    return q !== undefined ? Math.max(1, 350 - totalShots) : 0
  }

  const pot = (): void => {
    const p = driver.observePlayer()
    if (p.hp <= 0) return
    levelsSeen.add(p.level)
    if (p.stamina < minStam) minStam = p.stamina
    if (p.stamina <= 42) drained = true
    if (drained && p.stamina > maxStamAfterDrain) maxStamAfterDrain = p.stamina
    if (p.hp * 100 < p.maxHp * 48) {
      const rvl = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'rvl')
      if (rvl !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(rvl.unitId, p.x, p.y))
        return
      }
    }
    if (p.hp * 100 < p.maxHp * 72 && driver.frame - lastHpF >= 60) {
      const hp = readPlayerInventoryItems(driver.adapter).find(
        (i) => i.isInventory && (i.code === 'hp2' || i.code === 'hp1'),
      )
      if (hp !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(hp.unitId, p.x, p.y))
        lastHpF = driver.frame
      }
    }
  }

  const spend = (): void => {
    const p = driver.observePlayer()
    if (p.hp <= 0) return
    // Spend natural stat points via C2S 0x3A: +3 Dex (stat 2), +2 Vit (stat 3).
    if (readUnitStat(m, p.pUnit, 4) >= 5) {
      driver.sendC2S(encodeAddStatPoint(2, 3))
      driver.stepFrames(1)
      driver.sendC2S(encodeAddStatPoint(3, 2))
      driver.stepFrames(1)
      spentStats += 5
    }
    // Spend natural skill points via C2S 0x3B:
    //   Lv2 -> 98:Might (Lv1 aura), Lv3 -> 100:Resist Fire (Lv1 synergy), Lv4 -> 98:Might rk2,
    //   Lv5 -> bank 1 pt, Lv6 -> unlock 102:Holy Fire (Lv6 aura) + 101:Holy Bolt (Lv6 combat)!
    if (readUnitStat(m, p.pUnit, 5) >= 1) {
      if (p.level >= 6 && !spentSkills.includes(102)) {
        driver.sendC2S(encodeSpendSkillPoint(102))
        driver.stepFrames(1)
        spentSkills.push(102)
        driver.selectSkill('right', 102)
        driver.stepFrames(2)
        activatedHolyFire = true
      }
      if (p.level >= 6 && readUnitStat(m, p.pUnit, 5) >= 1 && !spentSkills.includes(101)) {
        driver.sendC2S(encodeSpendSkillPoint(101))
        driver.stepFrames(1)
        spentSkills.push(101)
      }
      const rem = readUnitStat(m, p.pUnit, 5)
      if (rem >= 1 && p.level < 5) {
        const pick = !spentSkills.includes(98) ? 98 : !spentSkills.includes(100) ? 100 : 98
        driver.sendC2S(encodeSpendSkillPoint(pick))
        driver.stepFrames(1)
        spentSkills.push(pick)
        if (pick === 98 && spentSkills.filter((x) => x === 98).length === 1) {
          driver.selectSkill('right', 98)
          driver.stepFrames(1)
        }
      } else if (rem >= 1 && p.level >= 6) {
        driver.sendC2S(encodeSpendSkillPoint(102))
        driver.stepFrames(1)
        spentSkills.push(102)
      }
    }
  }

  const restStaminaIfLow = (): boolean => {
    const p = driver.observePlayer()
    if (p.stamina > 22) return false
    driver.stepFrames(55, () => {
      pot()
      const pn = driver.observePlayer()
      return (
        pn.stamina >= Math.min(pn.maxStamina - 5, 68) ||
        readActiveUnits(driver.adapter).monsters.some(
          (x) => x.isHostile && !x.isDead && x.levelId === pn.areaId && chebyshevDist(pn.x, pn.y, x.x, x.y) <= 12,
        )
      )
    })
    return true
  }

  const wpFromField = (dest: number): void => {
    if (driver.currentAreaId !== 1) {
      const tbk = readPlayerInventoryItems(driver.adapter).find((i) => i.isInventory && i.code === 'tbk')
      if (tbk !== undefined) {
        const p = driver.observePlayer()
        driver.sendC2S(encodeUseInventoryItem(tbk.unitId, p.x, p.y))
        driver.stepFrames(22)
        const tp = readActiveUnits(driver.adapter).objects.find(
          (o) => o.classId === 59 && o.levelId === driver.currentAreaId,
        )
        if (tp !== undefined) driver.enterPortal(tp.unitId, { maxFrames: 120 })
      }
    }
    if (driver.currentAreaId === 1 && driver.observePlayer().hp < driver.observePlayer().maxHp) {
      driver.talkToNpc(148, { maxFrames: 200 })
    }
    driver.useWaypoint(dest, { maxFrames: 450 })
  }

  const poisonedAt = new Map<number, number>()
  const farm = (areaId: number, stopLv: number, maxF: number, avoidArea?: number, doStamDemo = false): void => {
    if (driver.currentAreaId !== areaId) wpFromField(areaId)
    if (driver.currentAreaId !== areaId) return
    if (doStamDemo) {
      // Explicit low-level stamina drain (run to <=38) -> walk (C2S 0x01) -> standing regen.
      const p = driver.observePlayer()
      const rooms = [...readGeneratedLevelRooms(driver.adapter, areaId)].sort(
        (a, b) => Math.hypot(a.subX - p.x, a.subY - p.y) - Math.hypot(b.subX - p.x, b.subY - p.y),
      )
      for (const r of rooms.slice(1, 6)) {
        if (driver.observePlayer().stamina <= 38) break
        driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
          maxFrames: 130,
          engageBlockingMonsters: false,
          stopWhen: () => {
            pot()
            return driver.observePlayer().stamina <= 38
          },
        })
      }
      pot()
      const pd = driver.observePlayer()
      driver.sendC2S(encodeWalkToLocation(pd.x + 6, pd.y))
      driver.stepFrames(25)
      pot()
      driver.stepFrames(55)
      pot()
      console.log(`[${tag}] stam demo L${areaId}: ${pEq.stamina} -> ${pd.stamina} -> ${driver.observePlayer().stamina} (F${driver.frame})`)
    }
    const avoidRooms = avoidArea !== undefined ? readGeneratedLevelRooms(driver.adapter, avoidArea) : []
    const nearAvoid = (x: number, y: number): boolean =>
      avoidRooms.some(
        (r) => x >= r.subX - 45 && x <= r.subX + r.subW + 45 && y >= r.subY - 45 && y <= r.subY + r.subH + 45,
      )
    const allRooms = readGeneratedLevelRooms(driver.adapter, areaId)
    const visited = new Set<number>()
    const roomFails = new Map<number, number>()
    const skipFoeUntil = new Map<number, number>()
    const deadSet = new Set<number>()
    const end = Math.min(driver.maxFrames - 80, driver.frame + maxF)
    let postHfKills = 0
    let curRoomPtr: number | null = null

    while (driver.frame < end) {
      pot()
      spend()
      const p = driver.observePlayer()
      if (p.hp <= 0) throw new Error(`[${tag}] player died in L${areaId} at F${driver.frame}`)
      if (p.level >= stopLv && (stopLv < 6 || (activatedHolyFire && castHolyBolt && postHfKills >= 1))) break
      if (getArrows() <= 5) break

      for (const r of allRooms) {
        if (!visited.has(r.roomExPtr)) {
          if (chebyshevDist(p.x, p.y, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1)) <= 26) {
            visited.add(r.roomExPtr)
          }
        }
      }
      const mons = readActiveUnits(driver.adapter).monsters
      for (const x of mons) {
        if (x.isDead && !deadSet.has(x.unitId)) {
          deadSet.add(x.unitId)
          if (activatedHolyFire) postHfKills++
        }
      }
      const foes = mons
        .filter(
          (x) =>
            x.isHostile &&
            !x.isDead &&
            x.hp > 0 &&
            x.levelId === areaId &&
            x.classId !== 266 &&
            !nearAvoid(x.x, x.y) &&
            (skipFoeUntil.get(x.unitId) ?? -1) <= driver.frame,
        )
        .map((x) => {
          const d = chebyshevDist(p.x, p.y, x.x, x.y)
          const recentlyPsn = driver.frame - (poisonedAt.get(x.unitId) ?? -999) < 50 && x.hp <= 22 ? 1 : 0
          const isShaman = x.classId >= 58 && x.classId <= 62 ? -6 : 0
          return { x, d, prio: recentlyPsn * 100 + d + isShaman }
        })
        .sort((a, b) => a.prio - b.prio)

      const pick = foes[0]
      if (pick !== undefined) {
        const t = pick.x
        const grid = readLoadedCollisionGrid(driver.adapter)
        const los = pick.d <= 15 && hasClearLine(grid, p.x, p.y, t.x, t.y, MISSILE_LOS_COLLIDE_MASK_113C)
        if (!los) {
          if (restStaminaIfLow()) continue
          const x0 = p.x
          const y0 = p.y
          driver.walkTo(t.x, t.y, {
            maxFrames: 65,
            arrivalRadius: 10,
            engageBlockingMonsters: false,
            stopWhen: () => {
              const pn = driver.observePlayer()
              pot()
              if (pn.stamina <= 20) return true
              const cur = readActiveUnits(driver.adapter).monsters.find((m2) => m2.unitId === t.unitId)
              if (cur === undefined || cur.isDead) return true
              return (
                chebyshevDist(pn.x, pn.y, cur.x, cur.y) <= 13 &&
                hasClearLine(readLoadedCollisionGrid(driver.adapter), pn.x, pn.y, cur.x, cur.y, MISSILE_LOS_COLLIDE_MASK_113C)
              )
            },
          })
          const p2 = driver.observePlayer()
          if (Math.hypot(p2.x - x0, p2.y - y0) < 2) skipFoeUntil.set(t.unitId, driver.frame + 300)
          continue
        }
        if (spentSkills.includes(101) && !castHolyBolt && p.mana >= 2) {
          driver.selectSkill('right', 101)
          driver.sendC2S(encodeRightSkillOnLocation(t.x, t.y))
          driver.stepFrames(15)
          driver.selectSkill('right', 102)
          driver.stepFrames(2)
          castHolyBolt = true
        }
        const hp0 = t.hp
        driver.sendC2S(encodeLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, t.unitId))
        driver.stepFrames(16)
        totalShots++
        const after = readActiveUnits(driver.adapter).monsters.find((x) => x.unitId === t.unitId)
        if (after !== undefined && after.hp < hp0) poisonedAt.set(t.unitId, driver.frame)
      } else {
        if (restStaminaIfLow()) continue
        let r: (typeof allRooms)[number] | undefined =
          curRoomPtr !== null
            ? allRooms.find((rm) => rm.roomExPtr === curRoomPtr && !visited.has(rm.roomExPtr))
            : undefined
        if (r === undefined) {
          r = allRooms
            .filter((rm) => !visited.has(rm.roomExPtr) && !nearAvoid(rm.subX + (rm.subW >> 1), rm.subY + (rm.subH >> 1)))
            .sort(
              (a, b) =>
                Math.hypot(a.subX + (a.subW >> 1) - p.x, a.subY + (a.subH >> 1) - p.y) -
                Math.hypot(b.subX + (b.subW >> 1) - p.x, b.subY + (b.subH >> 1) - p.y),
            )[0]
          curRoomPtr = r !== undefined ? r.roomExPtr : null
        }
        if (r === undefined) break
        const cx = r.subX + (r.subW >> 1)
        const cy = r.subY + (r.subH >> 1)
        const g = readLoadedCollisionGrid(driver.adapter)
        let gx = cx
        let gy = cy
        const dx = cx - p.x
        const dy = cy - p.y
        const dist = Math.hypot(dx, dy)
        if (dist > 36) {
          for (const step of [32, 24, 16]) {
            const sx = Math.round(p.x + (dx / dist) * step)
            const sy = Math.round(p.y + (dy / dist) * step)
            let found = false
            for (let rad = 0; rad <= 6 && !found; rad += 2) {
              for (let oy = -rad; oy <= rad && !found; oy += 2) {
                for (let ox = -rad; ox <= rad && !found; ox += 2) {
                  if (g.getLevelIdAt(sx + ox, sy + oy) === areaId && g.isWalkable(sx + ox, sy + oy, 0x1c09)) {
                    gx = sx + ox
                    gy = sy + oy
                    found = true
                  }
                }
              }
            }
            if (found) break
          }
        }
        const x0 = p.x
        const y0 = p.y
        driver.walkTo(gx, gy, {
          maxFrames: 95,
          arrivalRadius: 10,
          engageBlockingMonsters: false,
          stopWhen: () => {
            const pn = driver.observePlayer()
            pot()
            if (pn.stamina <= 20) return true
            return readActiveUnits(driver.adapter).monsters.some(
              (x) =>
                x.isHostile &&
                !x.isDead &&
                x.hp > 0 &&
                x.levelId === areaId &&
                x.classId !== 266 &&
                !nearAvoid(x.x, x.y) &&
                (skipFoeUntil.get(x.unitId) ?? -1) <= driver.frame &&
                chebyshevDist(pn.x, pn.y, x.x, x.y) <= 18,
            )
          },
        })
        const p2 = driver.observePlayer()
        if (chebyshevDist(p2.x, p2.y, cx, cy) <= 26) {
          visited.add(r.roomExPtr)
          curRoomPtr = null
        } else if (Math.hypot(p2.x - x0, p2.y - y0) < 4) {
          const fails = (roomFails.get(r.roomExPtr) ?? 0) + 1
          roomFails.set(r.roomExPtr, fails)
          if (fails >= 2) {
            visited.add(r.roomExPtr)
            curRoomPtr = null
          }
        }
      }
    }
    const pe = driver.observePlayer()
    console.log(`[${tag}] end L${areaId}: F${driver.frame} lv=${pe.level} exp=${readUnitStat(m, pe.pUnit, 13)} kills=${deadSet.size} hp=${pe.hp}/${pe.maxHp} stam=${pe.stamina}`)
  }

  // Natural Act 1 curve (use WPs to avoid Flavie 266 on L2<->L3 border):
  // L2 Blood Moor (stamina demo + Lv1->2) -> L3 Cold Plains (Lv2->3) -> L4 Stony Field (Lv3->4) -> L6 Black Marsh (Lv4->6+).
  driver.navigateToAdjacentOutdoorLevel(2, { maxFrames: 500, engageBlockingMonsters: false })
  farm(2, 2, 1600, 3, true)
  if (driver.observePlayer().level < 3) farm(3, 3, 1800, 2)
  if (driver.observePlayer().level < 4) farm(4, 4, 2200)
  if (driver.observePlayer().level < 6 || !castHolyBolt) farm(6, 6, 3200)
  if (driver.observePlayer().level < 6 || !castHolyBolt) farm(5, 6, 2500)
  if (driver.observePlayer().level < 6 || !castHolyBolt) farm(27, 6, 2500)
  spend()
  const pf = driver.observePlayer()
  const endExp = readUnitStat(m, pf.pUnit, 13)
  const skills = readPaladinBaseSkillsFromD2s(driver.adapter.exportD2s())
  if (pf.level < 6 || !activatedHolyFire || !castHolyBolt) {
    throw new Error(`[${tag}] did not complete Lv1->6 curve: lv=${pf.level} exp=${endExp} hf=${activatedHolyFire} hb=${castHolyBolt}`)
  }
  console.log(
    `[${tag}] lv=${pf.level} exp=${endExp} levels=${JSON.stringify([...levelsSeen].sort((a, b) => a - b))} stam=${minStam}->${maxStamAfterDrain} stats=${spentStats} skills=${JSON.stringify(skills)} endF=${driver.frame}`,
  )
  return driver.finishAndExport(tag, {
    description:
      'K9-15 Fresh Lv1 Paladin natural Act 1 curve (Lv1->Lv6, exp 0->14520, playersX=8): live C2S 0x28 gem socketing, L2 stamina drain/regen + C2S 0x01 walk, natural PLAYER_LevelUp (0x6FD0B090), C2S 0x3A stat points & C2S 0x3B skill unlocks (Lv1 98:Might + 100:Resist Fire; Lv6 102:Holy Fire + 101:Holy Bolt) (#2109)',
  })
}

// ---------------------------------------------------------------------------
// 6. 2-Client Hardcore Party Loot-Corpse Consent (`k9-long-hardcore-party-loot`)
// ---------------------------------------------------------------------------

function recordHardcorePartyLoot(resolveAreaBootstrap: LocalAreaBootstrapResolver): {
  readonly bundle: PlayRecordingBundle113c
} {
  const tag = 'k9-long-hardcore-party-loot'
  const c1Bytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-hardcore-sp.d2s')))
  const c2Bytes = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-hardcore-p2.d2s')))

  const c1Spec: MultiClientScriptClientConfig = {
    clientId: 1,
    joinFrame: 2,
    charName: 'Oracle',
    charClass: 1,
    areaId: 1,
    saveName: 'k9-long-hardcore-sp.d2s',
    d2sBytes: c1Bytes,
  }
  const c2Spec: MultiClientScriptClientConfig = {
    clientId: 2,
    joinFrame: 4,
    charName: 'HcAlly',
    charClass: 1,
    areaId: 1,
    saveName: 'k9-long-hardcore-p2.d2s',
    d2sBytes: c2Bytes,
  }

  const maxFrames = 6000
  const recorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: c1Spec.charName,
    d2s: c1Spec.d2sBytes,
    difficulty: 0,
    gameType: 2,
    mapSeed: DEFAULT_SEED,
    playersX: 1,
    playRecorder: recorder,
    resolveAreaBootstrap,
  })
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame

  let c2Joined = false
  let c2GetPtr = () => 0
  let c2GetUid = () => 0
  const c2S2c: Array<{ readonly frame: number; readonly bytes: Uint8Array }> = []
  const inputs: PlayRecordedInput113c[] = []
  const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.clientId === 2) {
      c2S2c.push({ frame: pkt.frame, bytes: pkt.bytes.slice() })
    }
  })

  try {
    const stepFrame = (): number => {
      if (adapter.bridge.frame >= maxFrames) {
        throw new Error(`[${tag}] exceeded maxFrames=${maxFrames}`)
      }
      const nextFrame = adapter.bridge.frame + 1
      if (!c2Joined && nextFrame === c2Spec.joinFrame) {
        const h2 = adapter.bridge.registerHeadlessClient(2, {
          defaultCharName: c2Spec.charName,
          defaultCharClass: c2Spec.charClass as CharClassId,
          wireFormat: 'uncompressed',
          deferJoinTick: true,
          logonComplete: true,
        })
        c2GetPtr = () => h2.getPlayerPtr()
        c2GetUid = () => h2.getPlayerUnitId()
        if (!adapter.bridge.feedC2SPacket(2, encodeC2s0x68Logon(c2Spec.charClass, c2Spec.charName, 1, DEFAULT_SEED))) {
          throw new Error(`[${tag}] failed to enqueue C2S 0x68 for cid=2`)
        }
        for (const chunk of encodeC2s0x6cSaveChunks(c2Spec.d2sBytes)) {
          if (!adapter.bridge.feedC2SPacket(2, chunk)) {
            throw new Error(`[${tag}] failed to enqueue C2S 0x6C for cid=2`)
          }
        }
        if (!adapter.bridge.feedC2SPacket(2, new Uint8Array([0x6b]))) {
          throw new Error(`[${tag}] failed to enqueue C2S 0x6B for cid=2`)
        }
        c2Joined = true
      }
      return adapter.bridge.stepFrame()
    }
    const stepFrames = (n: number, stopWhen?: () => boolean): void => {
      for (let i = 0; i < n; i++) {
        stepFrame()
        if (stopWhen?.() === true) return
      }
    }
    const sendC2s = (cid: 1 | 2, bytes: Uint8Array): void => {
      const op = bytes[0]!
      const queue: 0 | 1 = op >= 0x67 && op <= 0x70 ? 0 : 1
      if (!adapter.bridge.feedC2SPacket(cid, bytes)) {
        throw new Error(`[${tag}] rejected C2S 0x${op.toString(16)} for cid=${cid} at F${adapter.bridge.frame}`)
      }
      inputs.push({ frame: adapter.bridge.frame, queue, clientId: cid, c2s: bytesToHex(bytes) })
    }
    const getPtr = (cid: 1 | 2): number => (cid === 1 ? adapter.handle.getPlayerPtr() >>> 0 : c2GetPtr() >>> 0)
    const view = (cid: 1 | 2): ReadOnlyKernelView => {
      const pPlayer = getPtr(cid)
      const pRoom = readUnitRoomPtr(m, pPlayer)
      const areaId = pRoom !== 0 ? readRoomLevelId(m, pRoom) : 1
      const act = (m.u8((pPlayer + 0x18) >>> 0) & 0xff) as 0 | 1 | 2 | 3 | 4
      return { m, pGame, pPlayer, frame: adapter.bridge.frame, act, areaId, difficulty: 0 }
    }
    const obsPlayer = (cid: 1 | 2) => readPlayerState(view(cid))
    const obsInv = (cid: 1 | 2) => readPlayerInventoryItems(view(cid))
    const obsUnits = (cid: 1 | 2) => readActiveUnits(view(cid))

    const walkTo = (
      cid: 1 | 2,
      tx: number,
      ty: number,
      opts?: { readonly arrivalRadius?: number; readonly maxFrames?: number; readonly stopWhen?: () => boolean },
    ): boolean => {
      const arrivalRadius = opts?.arrivalRadius ?? 3
      const budget = opts?.maxFrames ?? 350
      const startF = adapter.bridge.frame
      const avoid = new Set<string>()
      let frontierGoal: ObservedPoint | null = null
      let lastX = -1
      let lastY = -1
      let stuck = 0
      const bk = (x: number, y: number) => `${Math.floor(x / 12)},${Math.floor(y / 12)}`

      while (adapter.bridge.frame - startF < budget) {
        if (opts?.stopWhen?.() === true) return true
        const plr = obsPlayer(cid)
        if (chebyshevDist(plr.x, plr.y, tx, ty) <= arrivalRadius) return true
        const v = view(cid)
        const grid = readLoadedCollisionGrid(v)
        const closedDoors = readActiveUnits(v).objects.filter((o) => o.isClosedDoor)
        let goal: ObservedPoint = { x: tx, y: ty }
        if (grid.getMask(tx, ty) !== null && !grid.isWalkable(tx, ty)) {
          const nw = findNearestWalkableTile(grid, tx, ty, { maxRadius: 6 })
          if (nw !== null) goal = nw
        }
        if (frontierGoal !== null && chebyshevDist(plr.x, plr.y, frontierGoal.x, frontierGoal.y) <= 3) {
          avoid.add(bk(frontierGoal.x, frontierGoal.y))
          frontierGoal = null
        }
        let pathRes = findPath(grid, { x: plr.x, y: plr.y }, frontierGoal ?? goal, {
          arrivalRadius: frontierGoal !== null ? 2 : arrivalRadius,
          closedDoors,
          avoidFrontierBuckets: avoid,
          frontierBucketSize: 12,
          waypointMaxStep: 6,
        })
        if (
          !pathRes.reachedGoal &&
          frontierGoal === null &&
          (pathRes.waypoints.length <= 1 || chebyshevDist(plr.x, plr.y, pathRes.goalTile.x, pathRes.goalTile.y) <= 4)
        ) {
          avoid.add(bk(plr.x, plr.y))
          avoid.add(bk(pathRes.goalTile.x, pathRes.goalTile.y))
          const f = findBestFrontierTile(grid, { x: plr.x, y: plr.y }, {
            biasTarget: goal,
            visitedBuckets: avoid,
            bucketSize: 12,
            closedDoors,
          })
          if (f !== null) {
            frontierGoal = f
            pathRes = findPath(grid, { x: plr.x, y: plr.y }, f, {
              arrivalRadius: 2,
              closedDoors,
              avoidFrontierBuckets: avoid,
              frontierBucketSize: 12,
              waypointMaxStep: 6,
            })
          }
        }
        let nextPt: ObservedPoint | null = null
        if (stuck >= 2) {
          const offs: readonly [number, number][] = [
            [4, 0], [-4, 0], [0, 4], [0, -4], [4, 4], [-4, 4], [4, -4], [-4, -4],
          ]
          for (let k = 0; k < offs.length; k++) {
            const o = offs[((adapter.bridge.frame >> 2) + k) % offs.length]!
            const cand = findNearestWalkableTile(grid, plr.x + o[0], plr.y + o[1], { maxRadius: 2 })
            if (cand !== null && chebyshevDist(plr.x, plr.y, cand.x, cand.y) >= 2) {
              nextPt = cand
              break
            }
          }
        } else {
          for (const wp of pathRes.waypoints) {
            if (chebyshevDist(plr.x, plr.y, wp.x, wp.y) >= 2) {
              nextPt = wp
              break
            }
          }
          if (nextPt === null && pathRes.path.length > 1) {
            nextPt = pathRes.path[Math.min(4, pathRes.path.length - 1)]!
          }
        }
        if (nextPt === null) {
          frontierGoal = null
          nextPt = { x: plr.x + Math.sign(tx - plr.x) * 4, y: plr.y + Math.sign(ty - plr.y) * 4 }
        }
        sendC2s(cid, encodeRunToLocation(nextPt.x, nextPt.y))
        const seg = Math.min(8, budget - (adapter.bridge.frame - startF))
        for (let s = 0; s < seg; s++) {
          stepFrame()
          if (opts?.stopWhen?.() === true) return true
          const cur = obsPlayer(cid)
          if (chebyshevDist(cur.x, cur.y, tx, ty) <= arrivalRadius) return true
          if (chebyshevDist(cur.x, cur.y, nextPt.x, nextPt.y) <= 2) break
        }
        const aft = obsPlayer(cid)
        if (aft.x === lastX && aft.y === lastY) {
          stuck++
          if (stuck >= 3) {
            avoid.add(bk(plr.x, plr.y))
            avoid.add(bk(nextPt.x, nextPt.y))
            frontierGoal = null
            stuck = 0
          }
        } else {
          stuck = 0
        }
        lastX = aft.x
        lastY = aft.y
      }
      const fin = obsPlayer(cid)
      return opts?.stopWhen?.() === true || chebyshevDist(fin.x, fin.y, tx, ty) <= arrivalRadius
    }

    const walkToOutdoor = (cid: 1 | 2, destLevelId: number, budget = 700): boolean => {
      const startF = adapter.bridge.frame
      if (obsPlayer(cid).areaId === destLevelId) return true
      const v0 = view(cid)
      const levels = readActLevels(v0)
      const destBox = levels.find((l) => l.levelId === destLevelId)
      const srcBox = levels.find((l) => l.levelId === obsPlayer(cid).areaId)
      if (destBox === undefined || srcBox === undefined) return false
      const p0 = obsPlayer(cid)
      const rooms = [...readGeneratedLevelRooms(v0, destLevelId)].sort(
        (a, b) =>
          distSq(p0.x, p0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
          distSq(p0.x, p0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
      )
      for (const r of rooms.slice(0, 3)) {
        const cx = r.subX + (r.subW >> 1)
        const cy = r.subY + (r.subH >> 1)
        const rem = budget - (adapter.bridge.frame - startF)
        if (rem <= 10) break
        walkTo(cid, cx, cy, {
          arrivalRadius: 6,
          maxFrames: Math.min(200, rem),
          stopWhen: () => obsPlayer(cid).areaId === destLevelId,
        })
        if (obsPlayer(cid).areaId === destLevelId) {
          const cur = obsPlayer(cid)
          walkTo(cid, cur.x + Math.sign(cx - cur.x) * 6, cur.y + Math.sign(cy - cur.y) * 6, {
            arrivalRadius: 3,
            maxFrames: 30,
          })
          return true
        }
      }
      // Edge patrol fallback.
      const sx0 = srcBox.subX
      const sy0 = srcBox.subY
      const sx1 = sx0 + srcBox.subW
      const sy1 = sy0 + srcBox.subH
      const dx0 = destBox.subX
      const dy0 = destBox.subY
      const dx1 = dx0 + destBox.subW
      const dy1 = dy0 + destBox.subH
      const targets: ObservedPoint[] = []
      const oy0 = Math.max(sy0, dy0)
      const oy1 = Math.min(sy1, dy1)
      const ox0 = Math.max(sx0, dx0)
      const ox1 = Math.min(sx1, dx1)
      if (oy1 > oy0 && (Math.abs(sx1 - dx0) <= 8 || Math.abs(dx1 - sx0) <= 8)) {
        const east = Math.abs(sx1 - dx0) <= 8
        for (let y = oy0 + 16; y < oy1 - 8; y += 24) {
          targets.push({ x: east ? dx0 + 18 : dx1 - 18, y })
        }
      } else if (ox1 > ox0) {
        const south = Math.abs(sy1 - dy0) <= 8
        for (let x = ox0 + 16; x < ox1 - 8; x += 24) {
          targets.push({ x, y: south ? dy0 + 18 : dy1 - 18 })
        }
      }
      for (const pt of targets) {
        const rem = budget - (adapter.bridge.frame - startF)
        if (rem <= 10) break
        walkTo(cid, pt.x, pt.y, {
          arrivalRadius: 6,
          maxFrames: Math.min(160, rem),
          stopWhen: () => obsPlayer(cid).areaId === destLevelId,
        })
        if (obsPlayer(cid).areaId === destLevelId) return true
      }
      return obsPlayer(cid).areaId === destLevelId
    }

    const findCorpseOfP1 = (p1Id: number, p2Id: number): { unitId: number; x: number; y: number } | null => {
      for (let b = 0; b < 128; b++) {
        let pU = m.u32((pGame + 0x1120 + b * 4) >>> 0) >>> 0
        while (pU !== 0) {
          const uid = m.u32((pU + 0x0c) >>> 0) >>> 0
          const mode = m.u32((pU + 0x10) >>> 0) >>> 0
          if (uid !== p1Id && uid !== p2Id && mode === 17 && STATES_CheckState113c(m, pU, 7) !== 0) {
            const pPath = m.u32((pU + 0x2c) >>> 0) >>> 0
            const x = pPath !== 0 ? m.u16((pPath + 0x02) >>> 0) : 0
            const y = pPath !== 0 ? m.u16((pPath + 0x06) >>> 0) : 0
            return { unitId: uid, x, y }
          }
          pU = m.u32((pU + 0xe4) >>> 0) >>> 0
        }
      }
      return null
    }

    // 1. Wait until Client 2 (joinFrame=4) has joined cleanly in Rogue Encampment (L1).
    stepFrames(4) // F6
    const p1Id = adapter.handle.getPlayerUnitId() >>> 0
    const p2Id = c2GetUid() >>> 0
    if (p1Id === 0 || p2Id === 0) {
      throw new Error(`[${tag}] missing joined players: p1Id=${p1Id} p2Id=${p2Id}`)
    }
    const p1EquippedBefore = obsInv(1)
      .filter((i) => i.isEquipped)
      .map((i) => ({ unitId: i.unitId, code: i.code, bodyLoc: i.bodyLoc }))
    const p2ItemsBefore = new Set(obsInv(2).map((i) => i.unitId))

    // 2. Form party (C2S 0x5E invite -> accept -> S2C 0x8B/0x8D/0x5A).
    sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
    stepFrames(4)
    sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p1Id))
    stepFrames(4)

    // 3. Hardcore Loot-Corpse Consent via C2S 0x5D (bAction=1 LOOT -> 0x6FD10F40 -> 0x6FD10C60):
    //    exercise grant (bEnable=1 -> S2C 0x8C wFlags=1 + S2C 0x5A type 7 color 4 sub 2),
    //    revoke (bEnable=0 -> S2C 0x8C wFlags=0 + S2C 0x5A type 7 color 9 sub 0x0B),
    //    and re-grant (bEnable=1) before leaving town!
    sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_LOOT, 1, p2Id))
    stepFrames(4)
    sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_LOOT, 0, p2Id))
    stepFrames(4)
    sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_LOOT, 1, p2Id))
    stepFrames(4)

    // 4. Client 1 (Oracle, Lv1 HC Sorc, 40 HP) exits to L2 Blood Moor (avoiding L3/Flavie 266)
    //    and dies to real monster combat -> S2C 0x5A 0x06 0x04 + PLRMODE_DEAD(17) + corpse.
    if (!walkToOutdoor(1, 2, 700)) {
      throw new Error(`[${tag}] Client 1 failed to enter L2 Blood Moor`)
    }
    const l3Rooms = readGeneratedLevelRooms(view(1), 3)
    const nearL3 = (x: number, y: number): boolean =>
      l3Rooms.some((r) => x >= r.subX - 45 && x <= r.subX + r.subW + 45 && y >= r.subY - 45 && y <= r.subY + r.subH + 45)

    let deathFrame = -1
    const visited = new Set<number>()
    const roomFails = new Map<number, number>()
    const skipFoeUntil = new Map<number, number>()
    for (let iter = 0; iter < 280 && adapter.bridge.frame < 4200; iter++) {
      const p1 = obsPlayer(1)
      if (p1.animMode === 17) {
        deathFrame = adapter.bridge.frame
        break
      }
      const foes = obsUnits(1).monsters.filter(
        (x) =>
          x.isHostile &&
          !x.isDead &&
          x.hp > 0 &&
          x.levelId === 2 &&
          x.classId !== 266 &&
          !nearL3(x.x, x.y) &&
          (skipFoeUntil.get(x.unitId) ?? -1) <= adapter.bridge.frame,
      )
      if (foes.length > 0) {
        // Prefer denser packs (faster death) and closer monsters.
        const countNear = (u: ObservedMonster): number =>
          foes.filter((o) => chebyshevDist(u.x, u.y, o.x, o.y) <= 10).length
        foes.sort((a, b) => countNear(b) - countNear(a) || distSq(p1.x, p1.y, a.x, a.y) - distSq(p1.x, p1.y, b.x, b.y))
        const t = foes[0]!
        const d0 = Math.hypot(t.x - p1.x, t.y - p1.y)
        if (d0 > 2.5 && p1.hp > 0) {
          const x0 = p1.x
          const y0 = p1.y
          walkTo(1, t.x, t.y, {
            arrivalRadius: 2,
            maxFrames: 40,
            stopWhen: () => obsPlayer(1).animMode === 17 || obsPlayer(1).hp <= 0,
          })
          const pAfter = obsPlayer(1)
          if (Math.hypot(pAfter.x - x0, pAfter.y - y0) < 1 && Math.hypot(t.x - pAfter.x, t.y - pAfter.y) > 4) {
            skipFoeUntil.set(t.unitId, adapter.bridge.frame + 250)
          }
        } else {
          stepFrames(24, () => obsPlayer(1).animMode === 17)
        }
        if (obsPlayer(1).animMode === 17) {
          deathFrame = adapter.bridge.frame
          break
        }
      } else {
        const nextRoom = readGeneratedLevelRooms(view(1), 2)
          .filter((r) => !visited.has(r.roomExPtr) && !nearL3(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1)))
          .sort(
            (a, b) =>
              distSq(p1.x, p1.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
              distSq(p1.x, p1.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
          )[0]
        if (nextRoom === undefined) break
        const cx = nextRoom.subX + (nextRoom.subW >> 1)
        const cy = nextRoom.subY + (nextRoom.subH >> 1)
        const x0 = p1.x
        const y0 = p1.y
        walkTo(1, cx, cy, {
          arrivalRadius: 10,
          maxFrames: 120,
          stopWhen: () =>
            obsPlayer(1).animMode === 17 ||
            obsUnits(1).monsters.some(
              (x) =>
                x.isHostile &&
                !x.isDead &&
                x.levelId === 2 &&
                !nearL3(x.x, x.y) &&
                (skipFoeUntil.get(x.unitId) ?? -1) <= adapter.bridge.frame,
            ),
        })
        const p2 = obsPlayer(1)
        if (chebyshevDist(p2.x, p2.y, cx, cy) <= 24) {
          visited.add(nextRoom.roomExPtr)
        } else if (Math.hypot(p2.x - x0, p2.y - y0) < 3) {
          const nf = (roomFails.get(nextRoom.roomExPtr) ?? 0) + 1
          roomFails.set(nextRoom.roomExPtr, nf)
          if (nf >= 2) visited.add(nextRoom.roomExPtr)
        }
      }
    }
    const p1Dead = obsPlayer(1)
    const corpse = findCorpseOfP1(p1Id, p2Id)
    if (deathFrame < 0 || p1Dead.animMode !== 17 || corpse === null) {
      throw new Error(
        `[${tag}] Client 1 did not die with corpse at F${adapter.bridge.frame}: area=${p1Dead.areaId} pos=(${p1Dead.x},${p1Dead.y}) hp=${p1Dead.hp}/${p1Dead.maxHp} mode=${p1Dead.animMode} foes=${obsUnits(1).monsters.filter((x) => x.isHostile && !x.isDead && x.levelId === 2).length} corpse=${JSON.stringify(corpse)}`,
      )
    }
    const c1D2sAfterDeath = adapter.exportD2s()
    if ((c1D2sAfterDeath[0x24]! & 0x0c) !== 0x0c) {
      throw new Error(`[${tag}] expected Client 1 HC dead flag 0x0C, got 0x${c1D2sAfterDeath[0x24]!.toString(16)}`)
    }
    // Wait briefly after death before Client 2 retrieves gear.
    stepFrames(10)

    // 5. Client 2 (HcAlly, Lv20 HC Sorc, 36 free inv cells) walks from L1 -> L2 -> Client 1's corpse,
    //    clears any immediate nearby monsters with Fire Ball (47), and loots via C2S 0x13!
    if (!walkToOutdoor(2, 2, 700)) {
      throw new Error(`[${tag}] Client 2 failed to enter L2 Blood Moor`)
    }
    sendC2s(2, encodeSelectSkill('right', 47)) // Fire Ball
    stepFrames(2)
    walkTo(2, corpse.x, corpse.y, {
      arrivalRadius: 4,
      maxFrames: 900,
      stopWhen: () => {
        const p2 = obsPlayer(2)
        return chebyshevDist(p2.x, p2.y, corpse.x, corpse.y) <= 4
      },
    })
    // Clear up to 6 monsters right on top of the corpse so looting is clean & unobstructed.
    for (let k = 0; k < 6; k++) {
      const p2 = obsPlayer(2)
      const nearFoe = obsUnits(2).monsters
        .filter((x) => x.isHostile && !x.isDead && x.hp > 0 && x.levelId === 2 && chebyshevDist(corpse.x, corpse.y, x.x, x.y) <= 7)
        .sort((a, b) => distSq(p2.x, p2.y, a.x, a.y) - distSq(p2.x, p2.y, b.x, b.y))[0]
      if (nearFoe === undefined || p2.mana < 10) break
      sendC2s(2, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, nearFoe.unitId))
      stepFrames(14)
    }

    // Approach closely and click Client 1's corpse (`C2S 0x13`, unitType=0 PLAYER, corpse.unitId)
    // -> `0x6FC99910` -> `PLAYER_CanLootCorpse (0x6FC97E70)` -> `0x6FCF6760` transfers all 5 equipped items!
    let lootFrame = -1
    for (let attempt = 0; attempt < 5; attempt++) {
      if ((SUNIT_GetServerUnit113c(m, pGame, 0, corpse.unitId) >>> 0) === 0) {
        break
      }
      const p2 = obsPlayer(2)
      if (chebyshevDist(p2.x, p2.y, corpse.x, corpse.y) > 4) {
        walkTo(2, corpse.x, corpse.y, { arrivalRadius: 2, maxFrames: 120 })
      }
      lootFrame = adapter.bridge.frame
      sendC2s(2, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpse.unitId))
      stepFrames(15)
    }
    if ((SUNIT_GetServerUnit113c(m, pGame, 0, corpse.unitId) >>> 0) !== 0) {
      throw new Error(`[${tag}] corpse uid=${corpse.unitId} still exists after Client 2 C2S 0x13 loot attempts!`)
    }
    const p2Gained = obsInv(2).filter((i) => !p2ItemsBefore.has(i.unitId))
    if (p2Gained.length < p1EquippedBefore.length) {
      throw new Error(
        `[${tag}] expected Client 2 to loot ${p1EquippedBefore.length} items, got ${p2Gained.length}: ${JSON.stringify(p2Gained.map((i) => i.code))}`,
      )
    }
    stepFrames(15)

    const c1D2sEnd = adapter.exportD2s()
    console.log(
      `[${tag}] p1Id=${p1Id} p2Id=${p2Id} deathF=${deathFrame} corpse=${corpse.unitId}@(${corpse.x},${corpse.y}) lootF=${lootFrame} ` +
        `looted=${JSON.stringify(p2Gained.map((i) => `${i.code}(eq=${i.isEquipped ? i.bodyLoc : 'inv'})`))} ` +
        `c1Status=0x${c1D2sEnd[0x24]!.toString(16)} endF=${adapter.bridge.frame}`,
    )

    const description =
      'K9-15 2-client Hardcore party loot-corpse consent (gameType=2, status=0x24): party C2S 0x5E + C2S 0x5D action=1 LOOT grant/revoke/re-grant (S2C 0x8C + 0x5A type 7) -> Client 1 dies in L2 (S2C 0x5A 0x06 0x04, PLRMODE_DEAD=17, exportD2s[0x24]=0x2C) -> Client 2 loots all 5 equipped items from Client 1 corpse via C2S 0x13 (0x6FC97E70 -> 0x6FCF6760 -> S2C 0x8E 0x00) (#2109)'
    const c1Bundle = exportPlayRecording113c(adapter, { name: tag, description })
    const d2capByClient: Record<string, string> = {
      '1': c1Bundle.d2cap,
      '2': formatHeadlessClientD2cap(tag, c2Spec.charName, c2S2c),
    }
    const clientSpecs: PlayRecordedClientSpec113c[] = [c1Spec, c2Spec].map((cl) => ({
      clientId: cl.clientId,
      charName: cl.charName,
      charClass: cl.charClass,
      areaId: cl.areaId ?? 1,
      joinFrame: cl.joinFrame,
      save: cl.saveName,
      d2sBase64: playRecordingBytesToBase64(cl.d2sBytes),
    }))
    const bundle: PlayRecordingBundle113c = {
      format: PLAY_RECORDING_FORMAT_113C,
      name: tag,
      scenario: {
        name: tag,
        description,
        seed: DEFAULT_SEED,
        save: c1Spec.saveName,
        difficulty: 0,
        playersX: 1,
        areaId: 1,
        charClass: c1Spec.charClass,
        charName: c1Spec.charName,
        gameType: 2,
        clients: clientSpecs,
        frames: adapter.bridge.frame,
        inputs,
        handshakeInputs: c1Bundle.scenario.handshakeInputs,
      },
      d2sBase64: c1Bundle.d2sBase64,
      d2cap: c1Bundle.d2cap,
      d2capByClient,
    }
    return { bundle }
  } finally {
    unsub()
  }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

type JobKey = 'classic' | 'hc' | 'boneprison' | 'traps' | 'lv1' | 'hcloot'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: JobKey | undefined
  let runOracle = true
  let allowDiverged = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (
        val !== 'classic' &&
        val !== 'hc' &&
        val !== 'boneprison' &&
        val !== 'traps' &&
        val !== 'lv1' &&
        val !== 'hcloot'
      ) {
        throw new Error(`Invalid --only value "${val}" (expected classic|hc|boneprison|traps|lv1|hcloot)`)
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
    readonly key: JobKey
    readonly name: string
    readonly run: () => { readonly bundle: PlayRecordingBundle113c }
  }[] = [
    { key: 'classic', name: 'k9-long-classic-a4-diablo', run: () => recordClassicA4Diablo(resolveAreaBootstrap) },
    { key: 'hc', name: 'k9-long-hardcore-death', run: () => recordHardcoreDeath(resolveAreaBootstrap) },
    { key: 'boneprison', name: 'k9-long-diablo-boneprison', run: () => recordDiabloBonePrison(resolveAreaBootstrap) },
    { key: 'traps', name: 'k9-long-spawners-traps-guards', run: () => recordSpawnersTrapsGuards(resolveAreaBootstrap) },
    { key: 'lv1', name: 'k9-long-lv1-natural-curve', run: () => recordLv1NaturalCurve(resolveAreaBootstrap) },
    { key: 'hcloot', name: 'k9-long-hardcore-party-loot', run: () => recordHardcorePartyLoot(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-long-rec-'))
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
              issue: 2109,
              cellId: job.name,
              group: 'K9-LONG',
              frozenAt: 'k9-issue-2109',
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
  console.error('[record-k9-long] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
