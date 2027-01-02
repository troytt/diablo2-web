#!/usr/bin/env npx tsx
/**
 * Deterministic High-Difficulty Multiplayer (`2..8` Players, Nightmare & Hell) Real-DLL Oracle
 * Recording Harness (`group: 'MP-WORLD'`, `gameType = 2`, `joinFrame >= 3`,
 * `s2cOutOfFrame: true`).
 *
 * Scenarios:
 *   1. `mp-2p-nm-act-boss-run`   (`d=1`, 2P: Sorc + Pal)
 *   2. `mp-2p-hell-act-boss-run` (`d=2`, 2P: Sorc + Pal w/ Conviction)
 *   3. `mp-4p-hell-scaling-loot` (`d=2`, 4P: Pal + Nec + Sorc + Ama)
 *   4. `mp-8p-hell-full-room`    (`d=2`, 8P: all 7 classes `0..6` + 2nd Sorc)
 *
 * Usage:
 *   npx tsx tools/oracle/record-mp-highdiff-scenarios.ts [--only <name>] \
 *     [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import type { PlayRecordingBundle113c } from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import { readGzipBufferSync } from './lib/ndjson-gzip-lines.ts'
import {
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeChatMessage,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcInit,
  encodeOverheadChat,
  encodePartyAction,
  encodePickupGroundItem,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  hasClearLine,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readRoomLevelId,
  readUnitRoomPtr,
  readUnitStat,
  type ObservedGroundItem,
  type ObservedMonster,
  type ObservedPoint,
} from './bot/index.ts'
import {
  createUnitStateProbe,
  importPlayRecording,
  strictLockstepViolations,
} from './import-play-recording.ts'
import {
  MultiClientBotDriver,
  ORACLE_TILES_DIR,
  listHostileMonstersInArea,
  loadOracleSave,
} from './multi-client-bot-driver.ts'
import {
  compareMultiClientOracleWithRecording,
  oracleQueue0InputsForMultiClient,
  replayMultiClientPlayRecording113c,
} from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  upsertPlayRecordingManifestEntry,
  validatePlayRecordingManifestEntry,
  writeFileAtomic,
} from './play-recording-manifest.ts'

const MAX_SAFE_INPUTS = 7_500
const MAX_SAFE_QUEUE0_INPUTS = 400

const DEFAULT_SEED = 12345

const SKILL_STATIC_FIELD = 42
const SKILL_FIRE_BALL = 47
const SKILL_TELEPORT = 54
const SKILL_FROZEN_ORB = 64
const SKILL_BONE_SPEAR = 84
const SKILL_LOWER_RESIST = 91
const SKILL_CONVICTION = 123

const STAT_FIRERESIST = 39
const STAT_COLDRESIST = 43

const MONSTER_ANDARIEL = 156

function formPartyStaggered(
  driver: MultiClientBotDriver,
  leaderCid: number,
  memberCids: readonly number[],
  settleFrames = 4,
): void {
  const leaderId = driver.getPlayerUnitId(leaderCid)
  for (const mCid of memberCids) {
    const mId = driver.getPlayerUnitId(mCid)
    driver.sendC2s(leaderCid, encodePartyAction(C2S_PARTY_ACTION_INVITE, mId))
    driver.stepFrames(settleFrames)
    driver.sendC2s(mCid, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, leaderId))
    driver.stepFrames(settleFrames)
  }
}

function readMonsterResist(
  driver: MultiClientBotDriver,
  monUnitId: number,
  statId: number,
): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pMon = m.u32((pGame + 0x1320 + ((monUnitId & 0x7f) << 2)) >>> 0) >>> 0
  let guard = 0
  while (pMon !== 0 && guard++ < 512) {
    if ((m.u32((pMon + 0x0c) >>> 0) >>> 0) === (monUnitId >>> 0)) {
      return readUnitStat(m, pMon, statId, 0) | 0
    }
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function stepFramesMonitoringVitals(
  driver: MultiClientBotDriver,
  cids: readonly number[],
  frames: number,
  hpPctThreshold = 68,
): void {
  const lastDrinkFrame = new Map<number, number>()
  for (let i = 0; i < frames; i++) {
    driver.stepFrame()
    for (const cid of cids) {
      if (driver.hasClientLeft(cid)) continue
      if (driver.frame - (lastDrinkFrame.get(cid) ?? -100) < 4) continue
      const p = driver.observePlayer(cid)
      if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) continue
      // Tanky melee/aura classes (>= 750 HP) drink `rvl` at 52% to maximize heal efficiency;
      // casters (< 750 HP) drink at `hpPctThreshold` (default 68%) to survive Hell burst spikes.
      const thresh = p.maxHp >= 750 ? Math.min(hpPctThreshold, 54) : hpPctThreshold
      if (p.hp * 100 < p.maxHp * thresh) {
        const inv = driver.observeInventory(cid)
        const pot =
          inv.find((it) => (it.isBelt || it.isInventory) && (it.code === 'rvl' || it.code === 'rvs')) ??
          inv.find((it) => (it.isBelt || it.isInventory) && it.code.startsWith('hp'))
        if (pot !== undefined) {
          driver.sendC2s(
            cid,
            pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p.x, p.y),
          )
          lastDrinkFrame.set(cid, driver.frame)
        }
      }
    }
  }
}

function waitForPlayerReadyToAct(
  driver: MultiClientBotDriver,
  cid: number,
  maxFrames = 14,
  monitorCids?: readonly number[],
): void {
  const watch = monitorCids ?? [cid]
  for (let i = 0; i < maxFrames; i++) {
    const p = driver.observePlayer(cid)
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return
    if (p.animMode === 1 || p.animMode === 5 || p.animMode === 2 || p.animMode === 3) {
      return
    }
    stepFramesMonitoringVitals(driver, watch, 1, 68)
  }
}

function maintainClientVitals(
  driver: MultiClientBotDriver,
  cid: number,
  hpPctThreshold = 68,
  minMana = 22,
): boolean {
  const p = driver.observePlayer(cid)
  if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return false
  if (p.hp * 100 < p.maxHp * hpPctThreshold) {
    const inv = driver.observeInventory(cid)
    // Prefer instant Full Rejuvenation (`rvl` / `rvs`) before healing potions so Hell bursts never kill through slow HoT (`hp1`).
    const pot =
      inv.find((it) => (it.isBelt || it.isInventory) && (it.code === 'rvl' || it.code === 'rvs')) ??
      inv.find((it) => (it.isBelt || it.isInventory) && it.code.startsWith('hp'))
    if (pot !== undefined) {
      driver.sendC2s(
        cid,
        pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p.x, p.y),
      )
      driver.stepFrames(4)
      return true
    }
  }
  if (p.mana < minMana) {
    const inv = driver.observeInventory(cid)
    // Only drink dedicated mana potions (`mp*`) for mana; save all `rvl` for HP emergencies!
    const pot = inv.find((it) => (it.isBelt || it.isInventory) && it.code.startsWith('mp'))
    if (pot !== undefined) {
      driver.sendC2s(
        cid,
        pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p.x, p.y),
      )
      driver.stepFrames(4)
      return true
    }
  }
  return false
}

function chooseSorcSkillForMonster(
  driver: MultiClientBotDriver,
  mon: ObservedMonster,
  preferFire = false,
): number {
  const fireRes = readMonsterResist(driver, mon.unitId, STAT_FIRERESIST)
  const coldRes = readMonsterResist(driver, mon.unitId, STAT_COLDRESIST)
  if (fireRes >= 100 && coldRes < 100) return SKILL_FROZEN_ORB
  if (coldRes >= 100 && fireRes < 100) return SKILL_FIRE_BALL
  if (preferFire && fireRes <= coldRes) return SKILL_FIRE_BALL
  return coldRes < fireRes ? SKILL_FROZEN_ORB : SKILL_FIRE_BALL
}

function findSpawnedPortalInGame(
  driver: MultiClientBotDriver,
  curArea: number,
  destAreaId: number,
  portalClassId = 59,
  nearX?: number,
  nearY?: number,
): { readonly unitId: number; readonly x: number; readonly y: number } | null {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let best: { readonly unitId: number; readonly x: number; readonly y: number } | null = null
  let bestDist = Infinity
  for (let b = 0; b < 128; b++) {
    let pObj = m.u32((pGame + 0x1520 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pObj !== 0 && guard++ < 512) {
      const cls = m.u32((pObj + 0x04) >>> 0) >>> 0
      if (cls === portalClassId) {
        const pRoom = readUnitRoomPtr(m, pObj)
        const lvl = pRoom !== 0 ? readRoomLevelId(m, pRoom) : 0
        if (lvl === curArea) {
          const pObjData = m.u32((pObj + 0x14) >>> 0) >>> 0
          const portalDest = pObjData !== 0 ? m.u8((pObjData + 0x04) >>> 0) : 0
          if (portalDest === destAreaId) {
            const pPath = m.u32((pObj + 0x2c) >>> 0) >>> 0
            if (pPath !== 0) {
              const x = m.u32((pPath + 0x0c) >>> 0) | 0
              const y = m.u32((pPath + 0x10) >>> 0) | 0
              const unitId = m.u32((pObj + 0x0c) >>> 0) >>> 0
              if (x > 0 && y > 0) {
                const d =
                  nearX !== undefined && nearY !== undefined ? distSq(nearX, nearY, x, y) : 0
                if (best === null || d < bestDist) {
                  best = { unitId, x, y }
                  bestDist = d
                }
              }
            }
          }
        }
      }
      pObj = m.u32((pObj + 0xe4) >>> 0) >>> 0
    }
  }
  return best
}

function enterPortalToArea(
  driver: MultiClientBotDriver,
  cid: number,
  destAreaId: number,
  maxFrames = 500,
): boolean {
  const pCur = driver.observePlayer(cid)
  const curArea = pCur.areaId
  if (curArea === destAreaId) return true
  const spawned = findSpawnedPortalInGame(driver, curArea, destAreaId, 59, pCur.x, pCur.y)
  if (spawned !== null) {
    driver.walkClientTo(cid, spawned.x, spawned.y, {
      arrivalRadius: 2,
      maxFrames: Math.min(maxFrames, 420),
    })
    for (let i = 0; i < 6; i++) {
      if (driver.observePlayer(cid).areaId === destAreaId) return true
      driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, spawned.unitId))
      for (let s = 0; s < 16; s++) {
        driver.stepFrame()
        if (driver.observePlayer(cid).areaId === destAreaId) return true
      }
    }
    if (driver.observePlayer(cid).areaId === destAreaId) return true
  }
  const obj = driver
    .observeActiveUnits(cid)
    .objects.find((o) => o.levelId === curArea && o.classId === 59 && o.portalDestLevelId === destAreaId)
  if (obj === undefined) return false
  driver.walkClientTo(cid, obj.x, obj.y, { arrivalRadius: 2, maxFrames: 240 })
  for (let i = 0; i < 6; i++) {
    if (driver.observePlayer(cid).areaId === destAreaId) return true
    driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, obj.unitId))
    driver.stepFrames(10)
  }
  return driver.observePlayer(cid).areaId === destAreaId
}

/**
 * BFS parent-tree dungeon navigator with immunity-aware dual-element Sorceress self-defense
 * (`SKILL_FIRE_BALL` / `SKILL_FROZEN_ORB`), automatic door opening, and `rvl` vitals safety.
 */
function walkBfsDungeon(
  driver: MultiClientBotDriver,
  cid: number,
  target: ObservedPoint,
  opts: {
    readonly areaId: number
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly useTeleport?: boolean
  },
): boolean {
  const endFrame = driver.frame + Math.max(0, opts.maxFrames | 0)
  const visited = new Set<string>()
  const rooms = readGeneratedLevelRooms(driver.view(cid), opts.areaId)
  const isPlayableUnloaded = (x: number, y: number): boolean =>
    rooms.some((r) => x >= r.subX && x < r.subX + r.subW && y >= r.subY && y < r.subY + r.subH)
  const bKey = (x: number, y: number) => `${Math.floor(x / 16)},${Math.floor(y / 16)}`
  const dirs: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]

  while (driver.frame < endFrame) {
    if (opts.stopWhen()) return true
    const iterStart = driver.frame
    const p = driver.observePlayer(cid)
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17 || p.areaId !== opts.areaId) {
      return opts.stopWhen()
    }
    visited.add(bKey(p.x, p.y))

    if (maintainClientVitals(driver, cid, 72, 30)) continue

    const active = driver.observeActiveUnits(cid)
    const closedDoors = active.objects.filter((o) => o.levelId === opts.areaId && o.isClosedDoor)
    if (opts.useTeleport !== true) {
      const nearClosedDoor = closedDoors.find((o) => chebyshevDist(p.x, p.y, o.x, o.y) <= 7)
      if (nearClosedDoor !== undefined) {
        if (chebyshevDist(p.x, p.y, nearClosedDoor.x, nearClosedDoor.y) > 3) {
          driver.walkClientTo(cid, nearClosedDoor.x, nearClosedDoor.y, {
            arrivalRadius: 2,
            maxFrames: 30,
          })
        }
        driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, nearClosedDoor.unitId))
        driver.stepFrames(5)
        continue
      }

      const threat = listHostileMonstersInArea(driver, cid, opts.areaId).find(
        (m) => m.isKillable && chebyshevDist(p.x, p.y, m.x, m.y) <= 9,
      )
      if (threat !== undefined) {
        const skill = chooseSorcSkillForMonster(driver, threat)
        const minMana = skill === SKILL_FROZEN_ORB ? 32 : 16
        if (p.mana >= minMana) {
          driver.selectSkill(cid, 'right', skill)
          driver.sendC2s(cid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
          driver.stepFrames(skill === SKILL_FROZEN_ORB ? 14 : 9)
        } else {
          driver.stepFrames(14)
        }
        continue
      }
    }

    const grid = readLoadedCollisionGrid(driver.view(cid))
    const qx: number[] = [p.x]
    const qy: number[] = [p.y]
    const qDist: number[] = [0]
    const qParent: number[] = [-1]
    const seen = new Set<number>([(p.x & 0xffff) | ((p.y & 0xffff) << 16)])
    let head = 0
    let bestTargetIdx = -1
    let bestTargetDistSq = Number.MAX_SAFE_INTEGER
    let bestFrontierIdx = -1
    let bestFrontierScore = Number.MAX_SAFE_INTEGER
    let bestUnvisitedIdx = -1
    let bestUnvisitedScore = Number.MAX_SAFE_INTEGER

    while (head < qx.length && head < 40000) {
      const cx = qx[head]!
      const cy = qy[head]!
      const cd = qDist[head]!
      let touchesUnloaded = false
      for (const [dx, dy] of dirs) {
        const nx = cx + dx
        const ny = cy + dy
        const mask = grid.getMask(nx, ny)
        if (mask === null) {
          if (isPlayableUnloaded(nx, ny)) touchesUnloaded = true
          continue
        }
        if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) {
          const isDoorTile = closedDoors.some(
            (d) => Math.abs(d.x - nx) <= 2 && Math.abs(d.y - ny) <= 2,
          )
          if (!isDoorTile) continue
        }
        if (grid.getLevelIdAt(nx, ny) !== opts.areaId) continue
        const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
        if (seen.has(k)) continue
        seen.add(k)
        qx.push(nx)
        qy.push(ny)
        qDist.push(cd + 1)
        qParent.push(head)
      }
      const dSqT = distSq(cx, cy, target.x, target.y)
      if (dSqT < bestTargetDistSq) {
        bestTargetDistSq = dSqT
        bestTargetIdx = head
      }
      if (head > 0) {
        const bk = bKey(cx, cy)
        if (!visited.has(bk)) {
          const score = Math.sqrt(dSqT) + cd * 0.08
          if (touchesUnloaded) {
            if (score < bestFrontierScore) {
              bestFrontierScore = score
              bestFrontierIdx = head
            }
          } else if (score < bestUnvisitedScore) {
            bestUnvisitedScore = score
            bestUnvisitedIdx = head
          }
        }
      }
      head++
    }

    const curDistToTarget = Math.sqrt(distSq(p.x, p.y, target.x, target.y))
    const bestTargetDist = Math.sqrt(bestTargetDistSq)
    const bestFrontierTargetDist =
      bestFrontierIdx !== -1
        ? Math.sqrt(distSq(qx[bestFrontierIdx]!, qy[bestFrontierIdx]!, target.x, target.y))
        : Number.MAX_SAFE_INTEGER
    const bestTargetMakesProgress =
      bestTargetIdx > 0 &&
      bestTargetDist + 6 < curDistToTarget &&
      !visited.has(bKey(qx[bestTargetIdx]!, qy[bestTargetIdx]!))
    const goalIdx =
      bestTargetDistSq <= 10 * 10
        ? bestTargetIdx
        : bestTargetMakesProgress && bestTargetDist <= bestFrontierTargetDist
          ? bestTargetIdx
          : bestFrontierIdx !== -1
            ? bestFrontierIdx
            : bestUnvisitedIdx !== -1
              ? bestUnvisitedIdx
              : bestTargetIdx
    if (goalIdx <= 0) {
      visited.clear()
      driver.stepFrames(8)
      continue
    }

    const chain: number[] = []
    for (let cur = goalIdx; cur > 0; cur = qParent[cur]!) {
      chain.push(cur)
    }
    chain.reverse()

    if (opts.useTeleport === true) {
      const pCur = driver.observePlayer(cid)
      if (pCur.mana >= 28) {
        // Pick the furthest walkable tile along the BFS chain within Teleport range (`<= 16`).
        let teleIdx = -1
        for (let ci = chain.length - 1; ci >= 0; ci--) {
          const ptIdx = chain[ci]!
          const tx = qx[ptIdx]!
          const ty = qy[ptIdx]!
          const d = chebyshevDist(pCur.x, pCur.y, tx, ty)
          if (d >= 4 && d <= 16 && grid.isWalkable(tx, ty)) {
            teleIdx = ptIdx
            break
          }
        }
        if (teleIdx !== -1) {
          const tx = qx[teleIdx]!
          const ty = qy[teleIdx]!
          driver.selectSkill(cid, 'right', SKILL_TELEPORT)
          driver.sendC2s(cid, encodeRightSkillOnLocation(tx, ty))
          driver.stepFrames(10)
          const afterTp = driver.observePlayer(cid)
          visited.add(bKey(afterTp.x, afterTp.y))
          if (chebyshevDist(pCur.x, pCur.y, afterTp.x, afterTp.y) >= 2) {
            continue
          }
          visited.add(bKey(tx, ty))
        }
      } else {
        driver.stepFrames(12)
        continue
      }
    }

    const chunkOffsets: number[] = []
    for (let wi = Math.min(18, chain.length - 1); wi < chain.length; wi += 18) {
      chunkOffsets.push(wi)
    }
    if (chunkOffsets.length === 0 || chunkOffsets[chunkOffsets.length - 1] !== chain.length - 1) {
      chunkOffsets.push(chain.length - 1)
    }
    for (const ci of chunkOffsets) {
      if (driver.frame >= endFrame) break
      if (opts.stopWhen()) return true
      const ptIdx = chain[ci]!
      const hx = qx[ptIdx]!
      const hy = qy[ptIdx]!
      const beforeX = driver.observePlayer(cid).x
      const beforeY = driver.observePlayer(cid).y
      driver.walkClientTo(cid, hx, hy, {
        arrivalRadius: 3,
        maxFrames: Math.min(60, Math.max(8, endFrame - driver.frame)),
        stopWhen: () => {
          if (opts.stopWhen()) return true
          const cur = driver.observePlayer(cid)
          visited.add(bKey(cur.x, cur.y))
          if (cur.hp <= 0 || cur.hp * 100 < cur.maxHp * 68) return true
          return listHostileMonstersInArea(driver, cid, opts.areaId).some(
            (m) => m.isKillable && chebyshevDist(cur.x, cur.y, m.x, m.y) <= 8,
          )
        },
      })
      const after = driver.observePlayer(cid)
      visited.add(bKey(after.x, after.y))
      if (
        after.hp <= 0 ||
        after.hp * 100 < after.maxHp * 68 ||
        listHostileMonstersInArea(driver, cid, opts.areaId).some(
          (m) => m.isKillable && chebyshevDist(after.x, after.y, m.x, m.y) <= 8,
        )
      ) {
        break
      }
      if (chebyshevDist(beforeX, beforeY, after.x, after.y) <= 1) {
        visited.add(bKey(hx, hy))
        break
      }
    }
    if (driver.frame === iterStart && driver.frame < endFrame) {
      driver.stepFrames(2)
    }
  }
  return opts.stopWhen()
}

function descendWarpSafe(
  driver: MultiClientBotDriver,
  cid: number,
  destLevelId: number,
  maxFrames = 1800,
): boolean {
  const startArea = driver.observePlayer(cid).areaId
  if (startArea === destLevelId) return true
  const rooms = readGeneratedLevelRooms(driver.view(cid), startArea)
  const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  if (warpRoom !== undefined) {
    const target: ObservedPoint = {
      x: warpRoom.subX + (warpRoom.subW >> 1),
      y: warpRoom.subY + (warpRoom.subH >> 1),
    }
    walkBfsDungeon(driver, cid, target, {
      areaId: startArea,
      useTeleport: true,
      stopWhen: () =>
        driver.observePlayer(cid).areaId === destLevelId ||
        driver
          .observeActiveUnits(cid)
          .warps.some(
            (w) =>
              w.levelId === startArea &&
              w.destLevelId === destLevelId &&
              chebyshevDist(driver.observePlayer(cid).x, driver.observePlayer(cid).y, w.x, w.y) <= 10,
          ),
      maxFrames: Math.floor(maxFrames * 0.75),
    })
  }
  if (driver.observePlayer(cid).areaId === destLevelId) return true
  return driver.walkClientThroughWarp(cid, destLevelId, Math.max(400, Math.floor(maxFrames * 0.35)))
}

function clearNearbyMonsters(
  driver: MultiClientBotDriver,
  casterCid: number,
  areaId: number,
  center: ObservedPoint,
  radius: number,
  maxCasts = 24,
): void {
  for (let i = 0; i < maxCasts; i++) {
    maintainClientVitals(driver, casterCid, 72, 32)
    const threat = listHostileMonstersInArea(driver, casterCid, areaId).find(
      (m) =>
        m.isKillable &&
        m.classId !== MONSTER_ANDARIEL &&
        chebyshevDist(center.x, center.y, m.x, m.y) <= radius,
    )
    if (threat === undefined) break
    const skill = chooseSorcSkillForMonster(driver, threat)
    driver.selectSkill(casterCid, 'right', skill)
    driver.sendC2s(casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(skill === SKILL_FROZEN_ORB ? 14 : 9)
  }
}

function pickupGroundItemVerified(
  driver: MultiClientBotDriver,
  cid: number,
  areaId: number,
  label: string,
  preferNonGold = true,
  near?: ObservedPoint,
): ObservedGroundItem {
  const candidates = driver
    .observeActiveUnits(cid)
    .groundItems.filter((g) => g.levelId === areaId)
    .sort((a, b) => {
      const aGold = preferNonGold && a.code === 'gld' ? 1 : 0
      const bGold = preferNonGold && b.code === 'gld' ? 1 : 0
      if (aGold !== bGold) return aGold - bGold
      if (near !== undefined) {
        return distSq(near.x, near.y, a.x, a.y) - distSq(near.x, near.y, b.x, b.y)
      }
      return a.unitId - b.unitId
    })
  const loot = candidates[0]
  if (loot === undefined) {
    throw new Error(`${label}: no ground loot available in L${areaId} for pickup`)
  }
  const invBefore = driver.observeInventory(cid).length
  const goldBefore = driver.observeGold(cid)
  driver.walkClientTo(cid, loot.x, loot.y, { arrivalRadius: 2, maxFrames: 240 })
  for (let attempt = 0; attempt < 4; attempt++) {
    driver.sendC2s(cid, encodePickupGroundItem(loot.unitId))
    driver.stepFrames(10)
    const stillThere = driver
      .observeActiveUnits(cid)
      .groundItems.some((g) => g.unitId === loot.unitId)
    const picked =
      !stillThere &&
      (loot.code === 'gld'
        ? driver.observeGold(cid) > goldBefore
        : driver.observeInventory(cid).length > invBefore)
    if (picked) return loot
    driver.walkClientTo(cid, loot.x, loot.y, { arrivalRadius: 1, maxFrames: 60 })
  }
  throw new Error(`${label}: cid=${cid} failed to pick up ${loot.code}#${loot.unitId} in L${areaId}`)
}

/**
 * Shared cooperative Act 1 Boss (`L35 -> L36 -> L37` Andariel `156`) runner for Nightmare (`d=1`)
 * and Hell (`d=2`) 2P runs: Sorc (`cid=1`) + Paladin with Conviction (`cid=2`).
 */
function run2pActBossAndariel(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  cfg: {
    readonly name: string
    readonly description: string
    readonly difficulty: 1 | 2
    readonly seed?: number | undefined
    readonly sorcName: string
    readonly sorcSaveName: string
    readonly sorcSavePath: string
    readonly palName: string
    readonly palSaveName: string
    readonly palSavePath: string
  },
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: cfg.seed ?? DEFAULT_SEED,
    difficulty: cfg.difficulty,
    playersX: 1,
    maxFrames: 12000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: cfg.sorcName,
        charClass: 1,
        areaId: 1,
        saveName: cfg.sorcSaveName,
        d2sBytes: loadOracleSave(cfg.sorcSavePath),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: cfg.palName,
        charClass: 3,
        areaId: 1,
        saveName: cfg.palSaveName,
        d2sBytes: loadOracleSave(cfg.palSavePath),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formPartyStaggered(driver, 1, [2], 4)

  // P1 takes Catacombs L2 WP (`L35`) -> descends `L36` -> `L37` (Andariel's Lair).
  if (!driver.useWaypoint(1, 35, 450)) {
    throw new Error(`${cfg.name}: P1 failed WP to Catacombs L2 (35)`)
  }
  if (!descendWarpSafe(driver, 1, 36, 2200)) {
    const p1 = driver.observePlayer(1)
    throw new Error(
      `${cfg.name}: P1 failed to descend L35 -> L36 (area=${p1.areaId} @(${p1.x},${p1.y}) hp=${p1.hp}/${p1.maxHp} frame=${driver.frame})`,
    )
  }
  if (!descendWarpSafe(driver, 1, 37, 2200)) {
    const p1 = driver.observePlayer(1)
    throw new Error(
      `${cfg.name}: P1 failed to descend L36 -> L37 (area=${p1.areaId} @(${p1.x},${p1.y}) hp=${p1.hp}/${p1.maxHp} frame=${driver.frame})`,
    )
  }

  // P1 enters Catacombs L4 (`L37`), casts Frozen Armor (`40`), Teleports to the doorway staging
  // hall (`y = andyTarget.y + 38`), opens the double doors, drops a TP, steps into L1 town to heal
  // at Akara while P2 buffs Holy Shield + Conviction in town and enters L37 right at the doorway!
  const p1AtL37 = driver.observePlayer(1)
  driver.selectSkill(1, 'right', 40)
  driver.sendC2s(1, encodeRightSkillOnLocation(p1AtL37.x, p1AtL37.y))
  driver.stepFrames(8)

  const rooms37 = readGeneratedLevelRooms(driver.view(1), 37)
  const andyPreset = rooms37
    .flatMap((r) => r.presets)
    .find((pr) => pr.unitType === 1 && pr.classId === MONSTER_ANDARIEL)
  const andyTarget: ObservedPoint =
    andyPreset !== undefined
      ? { x: andyPreset.x, y: andyPreset.y }
      : { x: p1AtL37.x, y: p1AtL37.y - 50 }
  const doorSpot: ObservedPoint = { x: andyTarget.x, y: andyTarget.y + 36 }

  walkBfsDungeon(driver, 1, doorSpot, {
    areaId: 37,
    useTeleport: true,
    stopWhen: () =>
      chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, doorSpot.x, doorSpot.y) <= 8,
    maxFrames: 900,
  })
  // Open any closed central throne-room double doors so P2 walks straight in without detouring.
  for (const door of driver.observeActiveUnits(1).objects.filter((o) => o.levelId === 37 && o.isClosedDoor)) {
    maintainClientVitals(driver, 1, 75, 24)
    if (chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, door.x, door.y) <= 18) {
      driver.walkClientTo(1, door.x, door.y, {
        arrivalRadius: 3,
        maxFrames: 24,
        stopWhen: () => driver.observePlayer(1).hp * 100 < driver.observePlayer(1).maxHp * 75,
      })
      maintainClientVitals(driver, 1, 75, 24)
      driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, door.unitId))
      driver.stepFrames(5)
    }
  }
  // Drop TP just south of the doorway, immediately step into safe L1 town, and top off at Akara!
  waitForPlayerReadyToAct(driver, 1, 14)
  driver.castTownPortal(1)

  if (enterPortalToArea(driver, 1, 1, 240)) {
    const akara = driver
      .observeActiveUnits(1)
      .npcs.find((n) => n.levelId === 1 && n.classId === 148)
    if (akara !== undefined) {
      driver.walkClientTo(1, akara.x, akara.y, { arrivalRadius: 3, maxFrames: 240 })
      driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, akara.unitId))
      driver.stepFrames(8)
      driver.sendC2s(1, encodeNpcInit(akara.unitId))
      driver.stepFrames(4)
      driver.sendC2s(1, encodeNpcCancel(akara.unitId))
      driver.stepFrames(4)
    }
  }
  // Walk P1 right next to the town TP BEFORE P2 enters L37 so P1 enters 2 frames after P2
  // (zero AFK frames in Hell L37 for either player!).
  const townTp = findSpawnedPortalInGame(driver, 1, 37, 59)
  if (townTp !== null) {
    driver.walkClientTo(1, townTp.x, townTp.y, { arrivalRadius: 2, maxFrames: 240 })
  }
  // P2 buffs Holy Shield & selects Conviction in safe L1 town, then enters P1's doorway TP!
  driver.selectSkill(2, 'right', 117)
  const p2TownPos = driver.observePlayer(2)
  driver.sendC2s(2, encodeRightSkillOnLocation(p2TownPos.x, p2TownPos.y))
  driver.stepFrames(14)
  driver.selectSkill(2, 'right', SKILL_CONVICTION)
  driver.stepFrames(4)
  if (!enterPortalToArea(driver, 2, 37, 450)) {
    throw new Error(`${cfg.name}: P2 failed to enter P1's Catacombs L4 TP`)
  }
  // P1 is already standing right next to the TP and follows into L37 within ~6 frames!
  if (!enterPortalToArea(driver, 1, 37, 450)) {
    throw new Error(`${cfg.name}: P1 failed to re-enter Catacombs L4 TP`)
  }
  const xpBefore = [driver.observeExp(1), driver.observeExp(2)] as const

  const isLineBlockedByMob = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    mobs: readonly ObservedMonster[],
    targetUnitId: number,
  ): boolean => {
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    if (lenSq <= 4) return false
    for (const m of mobs) {
      if (m.unitId === targetUnitId || m.isDead || m.hp <= 0) continue
      const t = ((m.x - ax) * dx + (m.y - ay) * dy) / lenSq
      if (t <= 0.05 || t >= 0.95) continue
      const px = ax + t * dx
      const py = ay + t * dy
      const perpSq = (m.x - px) * (m.x - px) + (m.y - py) * (m.y - py)
      if (perpSq <= 5) return true
    }
    return false
  }

  const pickBestThroneSpot = (
    p1Pos: ObservedPoint,
    andyPos: ObservedPoint,
    andyUnitId: number,
    mobs: readonly ObservedMonster[],
    minDistFromAndy: number,
    maxDistFromAndy: number,
  ): ObservedPoint | null => {
    const grid = readLoadedCollisionGrid(driver.view(1))
    const idealDist = Math.round((minDistFromAndy + maxDistFromAndy) / 2)
    const candidates: ObservedPoint[] = []
    for (const r of [minDistFromAndy, idealDist, maxDistFromAndy]) {
      for (const [ux, uy] of [
        [0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0], [0, -1], [1, -1], [-1, -1],
      ] as readonly [number, number][]) {
        const scale = ux !== 0 && uy !== 0 ? Math.round(r * 0.72) : r
        candidates.push({ x: andyPos.x + ux * scale, y: andyPos.y + uy * scale })
      }
    }
    // Also include a partway hop toward Andariel if currently > 24 subtiles away.
    const curD = chebyshevDist(p1Pos.x, p1Pos.y, andyPos.x, andyPos.y)
    if (curD > 24) {
      const step = Math.min(18, curD - idealDist)
      if (step >= 4) {
        const nx = Math.round(p1Pos.x + ((andyPos.x - p1Pos.x) * step) / curD)
        const ny = Math.round(p1Pos.y + ((andyPos.y - p1Pos.y) * step) / curD)
        for (const [ox, oy] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]] as readonly [number, number][]) {
          candidates.push({ x: nx + ox, y: ny + oy })
        }
      }
    }
    let best: ObservedPoint | null = null
    let bestScore = -1e9
    for (const cand of candidates) {
      if (grid.getLevelIdAt(cand.x, cand.y) !== 37 || !grid.isWalkable(cand.x, cand.y)) continue
      const tpDist = chebyshevDist(p1Pos.x, p1Pos.y, cand.x, cand.y)
      if (tpDist < 4 || tpDist > 24) continue
      const dAndy = chebyshevDist(cand.x, cand.y, andyPos.x, andyPos.y)
      const hasLos = hasClearLine(grid, cand.x, cand.y, andyPos.x, andyPos.y, MISSILE_LOS_COLLIDE_MASK_113C)
      const mobBlocked = isLineBlockedByMob(cand.x, cand.y, andyPos.x, andyPos.y, mobs, andyUnitId)
      const minMobDist = mobs.reduce(
        (minD, m) => Math.min(minD, chebyshevDist(cand.x, cand.y, m.x, m.y)),
        30,
      )
      const inRangeBonus = dAndy >= minDistFromAndy && dAndy <= maxDistFromAndy ? 90 : 0
      const score =
        (hasLos ? 160 : 0) +
        (mobBlocked ? -90 : 50) +
        inRangeBonus +
        Math.min(minMobDist, 14) * 9 -
        Math.abs(dAndy - idealDist) * 5
      if (score > bestScore) {
        bestScore = score
        best = cand
      }
    }
    return best
  }

  // Bring P1 & P2 into Andariel's chamber and cooperatively kill Andariel (`156`).
  let andyDeathPos: ObservedPoint = andyTarget
  let andyKilled = false
  let convAppliedRes: number | null = null
  let lastKiteFrame = -1000
  let lastOrbFrame = -1000
  let lastAndyHpSeen = -1
  let stalledCasts = 0
  const fightEnd = driver.frame + 3000

  while (driver.frame < fightEnd) {
    maintainClientVitals(driver, 1, 62, 26)
    maintainClientVitals(driver, 2, 54, 20)

    const p1 = driver.observePlayer(1)
    const p2 = driver.observePlayer(2)
    if (p1.hp <= 0 || p1.animMode === 0 || p1.animMode === 17) {
      const rvlsLeft = driver
        .observeInventory(1)
        .filter((it) => it.code === 'rvl' || it.code === 'rvs').length
      const andyDbg = driver
        .observeActiveUnits(1)
        .monsters.find((m) => m.levelId === 37 && m.classId === MONSTER_ANDARIEL)
      throw new Error(
        `${cfg.name}: P1 died during Andariel fight at F${driver.frame} @(${p1.x},${p1.y}) mana=${p1.mana} rvlsLeft=${rvlsLeft} andy=${andyDbg ? `${andyDbg.hp}/${andyDbg.maxHp}@(${andyDbg.x},${andyDbg.y})` : 'none'}`,
      )
    }
    if (p2.hp <= 0 || p2.animMode === 0 || p2.animMode === 17) {
      const rvlsLeft = driver
        .observeInventory(2)
        .filter((it) => it.code === 'rvl' || it.code === 'rvs').length
      const andyDbg = driver
        .observeActiveUnits(1)
        .monsters.find((m) => m.levelId === 37 && m.classId === MONSTER_ANDARIEL)
      throw new Error(
        `${cfg.name}: P2 died during Andariel fight at F${driver.frame} @(${p2.x},${p2.y}) rvlsLeft=${rvlsLeft} andy=${andyDbg ? `${andyDbg.hp}/${andyDbg.maxHp}@(${andyDbg.x},${andyDbg.y})` : 'none'}`,
      )
    }

    const andy = driver
      .observeActiveUnits(1)
      .monsters.find((m) => m.levelId === 37 && m.classId === MONSTER_ANDARIEL)
    if (andy !== undefined) {
      andyDeathPos = { x: andy.x, y: andy.y }
      if (andy.isDead || andy.hp <= 0) {
        andyKilled = true
        break
      }
    } else if (
      driver
        .observeActiveUnits(1)
        .monsters.some((m) => m.levelId === 37 && m.classId === MONSTER_ANDARIEL && m.isDead)
    ) {
      andyKilled = true
      break
    }

    if (andy === undefined) {
      // Teleport P1 toward `andyTarget` in short monitored hops so neither client is ever unmonitored.
      const stepSpot = pickBestThroneSpot(p1, andyTarget, 0, [], 8, 16)
      if (stepSpot !== null && p1.mana >= 28) {
        driver.selectSkill(1, 'right', SKILL_TELEPORT)
        driver.sendC2s(1, encodeRightSkillOnLocation(stepSpot.x, stepSpot.y))
        stepFramesMonitoringVitals(driver, [1, 2], 10, 72)
      } else {
        driver.sendC2s(1, encodeRunToLocation(andyTarget.x, andyTarget.y))
        stepFramesMonitoringVitals(driver, [1, 2], 10, 72)
      }
      continue
    }

    const curFireRes = readMonsterResist(driver, andy.unitId, STAT_FIRERESIST)
    if (convAppliedRes === null || curFireRes < convAppliedRes) {
      convAppliedRes = curFireRes
    }

    const nearbyHostiles = listHostileMonstersInArea(driver, 1, 37).filter((m) => m.isKillable)
    const grid = readLoadedCollisionGrid(driver.view(1))

    // Priority 1: Keep P2 (Conviction `123`, 20-subtile radius!) strictly at 12..18 subtiles from
    // Andariel — inside Conviction range WITHOUT face-tanking Hell Andariel's melee slap!
    // Every movement step monitors BOTH `[1, 2]` vitals frame-by-frame.
    const dP2Andy = chebyshevDist(p2.x, p2.y, andy.x, andy.y)
    if (dP2Andy > 19) {
      const tx = Math.round(andy.x + Math.sign(p2.x - andy.x) * 6)
      const ty = andy.y + 16
      driver.sendC2s(2, encodeRunToLocation(tx, ty))
    } else if (dP2Andy < 14) {
      let bestRetreat: ObservedPoint | null = null
      let bestRetreatD = dP2Andy
      for (const [ox, oy] of [
        [0, 12], [10, 10], [-10, 10], [12, 0], [-12, 0], [10, -10], [-10, -10], [0, -12],
      ] as readonly [number, number][]) {
        const rx = p2.x + ox
        const ry = p2.y + oy
        if (grid.getLevelIdAt(rx, ry) !== 37 || !grid.isWalkable(rx, ry)) continue
        const rd = chebyshevDist(rx, ry, andy.x, andy.y)
        if (rd > bestRetreatD) {
          bestRetreatD = rd
          bestRetreat = { x: rx, y: ry }
        }
      }
      if (bestRetreat !== null) {
        driver.sendC2s(2, encodeRunToLocation(bestRetreat.x, bestRetreat.y))
      }
    }

    // Priority 2: Keep P1 at safe long-range clear-LOS Fire Ball range (`16..22` subtiles) so
    // Andariel never reaches melee range; kite immediately whenever `dAndy <= 13`!
    const dAndy = chebyshevDist(p1.x, p1.y, andy.x, andy.y)
    const hasWallLos = hasClearLine(grid, p1.x, p1.y, andy.x, andy.y, MISSILE_LOS_COLLIDE_MASK_113C)
    const mobBlocked = isLineBlockedByMob(p1.x, p1.y, andy.x, andy.y, nearbyHostiles, andy.unitId)
    const needReposition =
      dAndy <= 9 ||
      (dAndy <= 13 && driver.frame - lastKiteFrame >= 10) ||
      dAndy > 23 ||
      !hasWallLos ||
      (stalledCasts >= 2 && driver.frame - lastKiteFrame >= 10)

    if (needReposition) {
      const spot = pickBestThroneSpot(p1, andy, andy.unitId, nearbyHostiles, 16, 22)
      if (spot !== null && p1.mana >= 28) {
        waitForPlayerReadyToAct(driver, 1, 8, [1, 2])
        driver.selectSkill(1, 'right', SKILL_TELEPORT)
        driver.sendC2s(1, encodeRightSkillOnLocation(spot.x, spot.y))
        stepFramesMonitoringVitals(driver, [1, 2], 10, 62)
        lastKiteFrame = driver.frame
        stalledCasts = 0
        continue
      }
      if (dAndy > 23) {
        driver.sendC2s(1, encodeRunToLocation(andy.x, andy.y + 17))
        stepFramesMonitoringVitals(driver, [1, 2], 8, 62)
        continue
      }
    }

    // Wait for `animMode` to finish GetHit/Block/Cast while monitoring HP every single frame!
    waitForPlayerReadyToAct(driver, 1, 8, [1, 2])
    const p1Cast = driver.observePlayer(1)
    if (p1Cast.hp <= 0 || p1Cast.animMode === 0 || p1Cast.animMode === 17) continue
    if (p1Cast.mana < 20) {
      stepFramesMonitoringVitals(driver, [1, 2], 10, 62)
      continue
    }

    if (lastAndyHpSeen === andy.hp) {
      stalledCasts++
    } else {
      stalledCasts = 0
      lastAndyHpSeen = andy.hp
    }

    // If Fire Ball stalled due to a Fire-Immune mob directly between P1 and Andariel and Frozen Orb
    // is off cooldown, send 1 piercing Frozen Orb; otherwise hammer Fire Ball (`15` mana, -100% res)!
    if (mobBlocked && stalledCasts >= 1 && driver.frame - lastOrbFrame >= 28 && p1Cast.mana >= 32) {
      driver.selectSkill(1, 'right', SKILL_FROZEN_ORB)
      driver.sendC2s(1, encodeRightSkillOnLocation(andy.x, andy.y))
      lastOrbFrame = driver.frame
      stepFramesMonitoringVitals(driver, [1, 2], 10, 62)
    } else {
      driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
      driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, andy.unitId))
      stepFramesMonitoringVitals(driver, [1, 2], 9, 62)
    }
  }

  if (!andyKilled) {
    throw new Error(`${cfg.name}: failed to kill Andariel (156) within frame budget`)
  }
  stepFramesMonitoringVitals(driver, [1, 2], 35, 62)

  const xpAfter = [driver.observeExp(1), driver.observeExp(2)] as const
  if (xpAfter[0] <= xpBefore[0] || xpAfter[1] <= xpBefore[1]) {
    throw new Error(
      `${cfg.name}: expected shared proximity XP on both clients (p1=${xpBefore[0]}->${xpAfter[0]}, p2=${xpBefore[1]}->${xpAfter[1]})`,
    )
  }

  // Clear any straggler near Andariel's drops and pick up a boss drop via `C2S 0x16`.
  clearNearbyMonsters(driver, 1, 37, andyDeathPos, 10, 12)
  const bossLoot = pickupGroundItemVerified(driver, 1, 37, cfg.name, true, andyDeathPos)
  driver.stepFrames(10)

  console.log(
    `[${cfg.name}] d=${cfg.difficulty} andyFireResMin=${String(convAppliedRes)} xpDelta=[${xpAfter[0] - xpBefore[0]},${xpAfter[1] - xpBefore[1]}] loot=${bossLoot.code}#${bossLoot.unitId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(cfg.name, cfg.description)
}

// ============================================================================
// P2 #1: `mp-2p-nm-act-boss-run` (`d=1`, 2P: Sorc + Pal)
// ============================================================================
export function recordMp2pNmActBossRun(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  return run2pActBossAndariel(resolveAreaBootstrap, {
    name: 'mp-2p-nm-act-boss-run',
    description:
      'P2 MP-WORLD #1: 2-client Nightmare (d=1) party Catacombs L2->L4 cooperative Andariel kill with Paladin Conviction, shared proximity XP, and boss drop loot pickup',
    difficulty: 1,
    sorcName: 'MpNmSorc',
    sorcSaveName: 'mp-nm-sorc.d2s',
    sorcSavePath: 'mp/mp-nm-sorc.d2s',
    palName: 'MpNmPal',
    palSaveName: 'mp-nm-pal.d2s',
    palSavePath: 'mp/mp-nm-pal.d2s',
  })
}

// ============================================================================
// P2 #2: `mp-2p-hell-act-boss-run` (`d=2`, 2P: Sorc + Pal w/ Conviction)
// ============================================================================
export function recordMp2pHellActBossRun(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  return run2pActBossAndariel(resolveAreaBootstrap, {
    name: 'mp-2p-hell-act-boss-run',
    description:
      'P2 MP-WORLD #2: 2-client Hell (d=2) party Catacombs L2->L4 cooperative Andariel kill with Paladin Conviction (#123), shared Hell proximity XP, and boss drop loot pickup',
    difficulty: 2,
    seed: 12350,
    sorcName: 'MpHellSorcB',
    sorcSaveName: 'mp-hell-sorc-b.d2s',
    sorcSavePath: 'mp/mp-hell-sorc-b.d2s',
    palName: 'Oracle',
    palSaveName: 'k9-rules-hell-pal-conviction.d2s',
    palSavePath: 'k9/k9-rules-hell-pal-conviction.d2s',
  })
}

/**
 * Helper for Hell Blood Moor (`L2`) multi-client cooperative combat with Paladin Conviction (`convCid`),
 * optional Necromancer Lower Resist / Bone Spear (`necCid`), and dual-element Sorceress (`sorcCid`).
 */
function killHellBloodMoorMonsters(
  driver: MultiClientBotDriver,
  opts: {
    readonly sorcCid: number
    readonly convCid: number
    readonly necCid?: number | undefined
    readonly targetKills: number
    readonly requireGroundLoot?: boolean
    readonly castPaceFrames?: number
    readonly maxFrames: number
  },
): { readonly kills: number; readonly groundItem: ObservedGroundItem | null } {
  const startFrame = driver.frame
  const seenHostileIds = new Set<number>()
  const killedIds = new Set<number>()
  const visitedRooms = new Set<number>()
  const staticCountByUnit = new Map<number, number>()
  const castPace = opts.castPaceFrames ?? 12
  let foundLoot: ObservedGroundItem | null = null
  let lastLrFrame = -1000
  let lastOrbFrame = -1000
  let lastKiteFrame = -1000

  // Buff Sorc Frozen Armor (`40`) and Pal Holy Shield (`117`) -> Conviction (`123`).
  const pSorc0 = driver.observePlayer(opts.sorcCid)
  driver.selectSkill(opts.sorcCid, 'right', 40)
  driver.sendC2s(opts.sorcCid, encodeRightSkillOnLocation(pSorc0.x, pSorc0.y))
  driver.stepFrames(8)
  const pConv0 = driver.observePlayer(opts.convCid)
  driver.selectSkill(opts.convCid, 'right', 117)
  driver.sendC2s(opts.convCid, encodeRightSkillOnLocation(pConv0.x, pConv0.y))
  driver.stepFrames(12)
  driver.selectSkill(opts.convCid, 'right', SKILL_CONVICTION)
  driver.stepFrames(4)

  while (driver.frame - startFrame < opts.maxFrames) {
    maintainClientVitals(driver, opts.sorcCid, 75, 24)
    maintainClientVitals(driver, opts.convCid, 75, 20)
    if (opts.necCid !== undefined && !driver.hasClientLeft(opts.necCid)) {
      maintainClientVitals(driver, opts.necCid, 75, 24)
    }

    const pSorcChk = driver.observePlayer(opts.sorcCid)
    if (pSorcChk.hp <= 0 || pSorcChk.animMode === 0 || pSorcChk.animMode === 17) {
      throw new Error(
        `killHellBloodMoorMonsters: sorc cid=${opts.sorcCid} died at F${driver.frame} @(${pSorcChk.x},${pSorcChk.y}) kills=${killedIds.size}`,
      )
    }
    const pConvChk = driver.observePlayer(opts.convCid)
    if (pConvChk.hp <= 0 || pConvChk.animMode === 0 || pConvChk.animMode === 17) {
      throw new Error(
        `killHellBloodMoorMonsters: conv cid=${opts.convCid} died at F${driver.frame} @(${pConvChk.x},${pConvChk.y}) kills=${killedIds.size}`,
      )
    }

    const units = driver.observeActiveUnits(opts.sorcCid)
    for (const m of units.monsters) {
      if (m.levelId !== 2) continue
      if (m.isHostile && !m.isDead && m.hp > 0) {
        seenHostileIds.add(m.unitId)
      }
      if ((m.isHostile || seenHostileIds.has(m.unitId)) && (m.isDead || m.hp <= 0)) {
        killedIds.add(m.unitId)
      }
    }
    if (opts.requireGroundLoot === true) {
      const nonGold = units.groundItems.find((g) => g.levelId === 2 && g.code !== 'gld')
      const anyLoot = units.groundItems.find((g) => g.levelId === 2)
      if (nonGold !== undefined) foundLoot = nonGold
      else if (foundLoot === null && anyLoot !== undefined) foundLoot = anyLoot
    }

    if (
      killedIds.size >= opts.targetKills &&
      (opts.requireGroundLoot !== true || foundLoot !== null)
    ) {
      break
    }

    const pSorc = driver.observePlayer(opts.sorcCid)
    const hostiles = listHostileMonstersInArea(driver, opts.sorcCid, 2).filter((m) => m.isKillable)
    if (hostiles.length === 0) {
      const rooms = readGeneratedLevelRooms(driver.view(opts.sorcCid), 2)
        .filter((r) => !visitedRooms.has(r.roomExPtr))
        .sort((a, b) => {
          const ax = a.subX + (a.subW >> 1)
          const ay = a.subY + (a.subH >> 1)
          const bx = b.subX + (b.subW >> 1)
          const by = b.subY + (b.subH >> 1)
          return distSq(pSorc.x, pSorc.y, ax, ay) - distSq(pSorc.x, pSorc.y, bx, by)
        })
      const next = rooms[0]
      if (next === undefined) {
        visitedRooms.clear()
        driver.stepFrames(10)
        continue
      }
      visitedRooms.add(next.roomExPtr)
      driver.walkClientTo(
        opts.sorcCid,
        next.subX + (next.subW >> 1),
        next.subY + (next.subH >> 1),
        {
          arrivalRadius: 7,
          maxFrames: Math.min(120, opts.maxFrames - (driver.frame - startFrame)),
          stopWhen: () =>
            listHostileMonstersInArea(driver, opts.sorcCid, 2).some((m) => m.isKillable),
        },
      )
      continue
    }

    // Prefer non-Fire-Immune (Quill Rats / Zombies) & Fallen Shamans first so Sorc melts 8P Hell quickly!
    hostiles.sort((a, b) => {
      const aFi = readMonsterResist(driver, a.unitId, STAT_FIRERESIST) >= 100 ? 1 : 0
      const bFi = readMonsterResist(driver, b.unitId, STAT_FIRERESIST) >= 100 ? 1 : 0
      const aCi = readMonsterResist(driver, a.unitId, STAT_COLDRESIST) >= 100 ? 1 : 0
      const bCi = readMonsterResist(driver, b.unitId, STAT_COLDRESIST) >= 100 ? 1 : 0
      const aDual = aFi && aCi ? 2 : aFi ? 1 : 0
      const bDual = bFi && bCi ? 2 : bFi ? 1 : 0
      if (aDual !== bDual) return aDual - bDual
      return distSq(pSorc.x, pSorc.y, a.x, a.y) - distSq(pSorc.x, pSorc.y, b.x, b.y)
    })
    const tgt = hostiles[0]!
    // Bring Conviction Paladin and Necro within proximity XP & aura range (`<= 14` tiles) in short safe slices!
    const pConv = driver.observePlayer(opts.convCid)
    if (chebyshevDist(pConv.x, pConv.y, tgt.x, tgt.y) > 11) {
      driver.walkClientTo(opts.convCid, tgt.x + 4, tgt.y + 3, {
        arrivalRadius: 5,
        maxFrames: 24,
        stopWhen: () =>
          driver.observePlayer(opts.sorcCid).hp * 100 < driver.observePlayer(opts.sorcCid).maxHp * 75 ||
          chebyshevDist(driver.observePlayer(opts.convCid).x, driver.observePlayer(opts.convCid).y, tgt.x, tgt.y) <= 9,
      })
      if (maintainClientVitals(driver, opts.sorcCid, 75, 24)) continue
    }
    if (opts.necCid !== undefined && !driver.hasClientLeft(opts.necCid)) {
      const pNec = driver.observePlayer(opts.necCid)
      if (chebyshevDist(pNec.x, pNec.y, tgt.x, tgt.y) > 14) {
        driver.walkClientTo(opts.necCid, tgt.x - 4, tgt.y + 4, {
          arrivalRadius: 6,
          maxFrames: 24,
          stopWhen: () =>
            driver.observePlayer(opts.sorcCid).hp * 100 < driver.observePlayer(opts.sorcCid).maxHp * 75 ||
            chebyshevDist(driver.observePlayer(opts.necCid!).x, driver.observePlayer(opts.necCid!).y, tgt.x, tgt.y) <= 12,
        })
      }
      if (driver.frame - lastLrFrame >= 75) {
        driver.selectSkill(opts.necCid, 'right', SKILL_LOWER_RESIST)
        driver.sendC2s(opts.necCid, encodeRightSkillOnLocation(tgt.x, tgt.y))
        lastLrFrame = driver.frame
        driver.stepFrames(8)
      } else {
        driver.selectSkill(opts.necCid, 'right', SKILL_BONE_SPEAR)
        driver.sendC2s(opts.necCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, tgt.unitId))
        driver.stepFrames(6)
      }
    }

    // Keep Sorc out of melee range (`<= 6` tiles) via best walkable 8-direction Teleport kite (18-frame cooldown)!
    const pSorcNow = driver.observePlayer(opts.sorcCid)
    const grid = readLoadedCollisionGrid(driver.view(opts.sorcCid))
    const closestThreat = hostiles.reduce((b, c) =>
      distSq(pSorcNow.x, pSorcNow.y, c.x, c.y) < distSq(pSorcNow.x, pSorcNow.y, b.x, b.y) ? c : b,
    )
    const dClosest = chebyshevDist(pSorcNow.x, pSorcNow.y, closestThreat.x, closestThreat.y)
    const dSorcTgt = chebyshevDist(pSorcNow.x, pSorcNow.y, tgt.x, tgt.y)
    if (dClosest <= 6 && driver.frame - lastKiteFrame >= 18) {
      const dirs8: readonly [number, number][] = [
        [12, 0], [-12, 0], [0, 12], [0, -12], [10, 10], [-10, 10], [10, -10], [-10, -10],
      ]
      let bestKite: ObservedPoint | null = null
      let bestKiteScore = -1e9
      for (const [ox, oy] of dirs8) {
        const kx = pSorcNow.x + ox
        const ky = pSorcNow.y + oy
        if (grid.getLevelIdAt(kx, ky) !== 2 || !grid.isWalkable(kx, ky)) continue
        const minMobD = hostiles.reduce(
          (mn, m) => Math.min(mn, chebyshevDist(kx, ky, m.x, m.y)),
          30,
        )
        const dFromTgt = chebyshevDist(kx, ky, tgt.x, tgt.y)
        const sc = Math.min(minMobD, 14) * 10 - Math.abs(dFromTgt - 11) * 3
        if (sc > bestKiteScore) {
          bestKiteScore = sc
          bestKite = { x: kx, y: ky }
        }
      }
      if (bestKite !== null && pSorcNow.mana >= 28) {
        driver.selectSkill(opts.sorcCid, 'right', SKILL_TELEPORT)
        driver.sendC2s(opts.sorcCid, encodeRightSkillOnLocation(bestKite.x, bestKite.y))
        driver.stepFrames(10)
      } else if (bestKite !== null) {
        driver.walkClientTo(opts.sorcCid, bestKite.x, bestKite.y, {
          arrivalRadius: 3,
          maxFrames: 14,
          stopWhen: () =>
            driver.observePlayer(opts.sorcCid).hp * 100 < driver.observePlayer(opts.sorcCid).maxHp * 78,
        })
      }
      lastKiteFrame = driver.frame
    } else if (
      dSorcTgt > 13 ||
      !hasClearLine(grid, pSorcNow.x, pSorcNow.y, tgt.x, tgt.y, MISSILE_LOS_COLLIDE_MASK_113C)
    ) {
      driver.walkClientTo(opts.sorcCid, tgt.x, tgt.y, {
        arrivalRadius: 8,
        maxFrames: 30,
        stopWhen: () => {
          const c = driver.observePlayer(opts.sorcCid)
          if (c.hp * 100 < c.maxHp * 78) return true
          return (
            chebyshevDist(c.x, c.y, tgt.x, tgt.y) <= 11 &&
            hasClearLine(
              readLoadedCollisionGrid(driver.view(opts.sorcCid)),
              c.x,
              c.y,
              tgt.x,
              tgt.y,
              MISSILE_LOS_COLLIDE_MASK_113C,
            )
          )
        },
      })
    }

    const curTgt = driver
      .observeActiveUnits(opts.sorcCid)
      .monsters.find((m) => m.unitId === tgt.unitId)
    if (curTgt === undefined || curTgt.isDead || curTgt.hp <= 0) {
      killedIds.add(tgt.unitId)
      continue
    }

    const pSorcCast = driver.observePlayer(opts.sorcCid)
    const statics = staticCountByUnit.get(curTgt.unitId) ?? 0
    let skill =
      statics < 3 &&
      curTgt.maxHp > 0 &&
      curTgt.hp * 100 > curTgt.maxHp * 55 &&
      chebyshevDist(pSorcCast.x, pSorcCast.y, curTgt.x, curTgt.y) <= 10
        ? SKILL_STATIC_FIELD
        : chooseSorcSkillForMonster(driver, curTgt)
    // Respect Frozen Orb's 25-frame (`1.0s`) cast delay in 1.13c!
    if (skill === SKILL_FROZEN_ORB && driver.frame - lastOrbFrame < 27) {
      const fireRes = readMonsterResist(driver, curTgt.unitId, STAT_FIRERESIST)
      if (fireRes < 100) {
        skill = SKILL_FIRE_BALL
      } else {
        driver.stepFrames(Math.max(4, 27 - (driver.frame - lastOrbFrame)))
        continue
      }
    }
    const minMana = skill === SKILL_FROZEN_ORB ? 35 : skill === SKILL_STATIC_FIELD ? 12 : 18
    if (pSorcCast.mana < minMana) {
      driver.stepFrames(14)
      continue
    }
    waitForPlayerReadyToAct(driver, opts.sorcCid, 14)
    driver.selectSkill(opts.sorcCid, 'right', skill)
    if (skill === SKILL_STATIC_FIELD) {
      driver.sendC2s(opts.sorcCid, encodeRightSkillOnLocation(curTgt.x, curTgt.y))
      staticCountByUnit.set(curTgt.unitId, statics + 1)
    } else {
      driver.sendC2s(opts.sorcCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, curTgt.unitId))
      if (skill === SKILL_FROZEN_ORB) lastOrbFrame = driver.frame
    }
    driver.stepFrames(Math.max(castPace, skill === SKILL_FROZEN_ORB ? 14 : 10))
  }

  return { kills: killedIds.size, groundItem: foundLoot }
}

// ============================================================================
// P2 #3: `mp-4p-hell-scaling-loot` (`d=2`, 4P: Pal + Nec + Sorc + Ama)
// ============================================================================
export function recordMp4pHellScalingLoot(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 2,
    playersX: 1,
    maxFrames: 10000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'Oracle',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-rules-hell-pal-conviction.d2s',
        d2sBytes: loadOracleSave('k9/k9-rules-hell-pal-conviction.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpHellNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-hell-nec.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-nec.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpHellSorcB',
        charClass: 1,
        areaId: 1,
        saveName: 'mp-hell-sorc-b.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-sorc-b.d2s'),
      },
      {
        clientId: 4,
        joinFrame: 8,
        charName: 'MpHellAma',
        charClass: 0,
        areaId: 1,
        saveName: 'mp-hell-ama.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-ama.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formPartyStaggered(driver, 1, [2, 3, 4], 4)

  // P1, P2, P3 enter Hell Blood Moor (`L2`); P4 stays in `L1` town -> assert 0 town XP!
  if (
    !driver.walkClientToOutdoorLevel(3, 2, 700) ||
    !driver.walkClientToOutdoorLevel(1, 2, 700) ||
    !driver.walkClientToOutdoorLevel(2, 2, 700)
  ) {
    throw new Error('mp-4p-hell-scaling-loot: P1/P2/P3 failed to enter Hell Blood Moor (L2)')
  }
  const p3AtBm = driver.observePlayer(3)
  driver.walkClientTo(1, p3AtBm.x + 4, p3AtBm.y + 2, { arrivalRadius: 4, maxFrames: 240 })
  driver.walkClientTo(2, p3AtBm.x - 4, p3AtBm.y + 2, { arrivalRadius: 4, maxFrames: 240 })

  const xpBefore = [1, 2, 3, 4].map((c) => driver.observeExp(c))

  const phase1 = killHellBloodMoorMonsters(driver, {
    sorcCid: 3,
    convCid: 1,
    necCid: 2,
    targetKills: 4,
    requireGroundLoot: true,
    castPaceFrames: 11,
    maxFrames: 3200,
  })
  if (phase1.kills < 4) {
    throw new Error(`mp-4p-hell-scaling-loot: expected >= 4 kills under 4P Hell scaling, got ${phase1.kills}`)
  }

  const xpAfter = [1, 2, 3, 4].map((c) => driver.observeExp(c))
  if (xpAfter[0]! <= xpBefore[0]! || xpAfter[1]! <= xpBefore[1]! || xpAfter[2]! <= xpBefore[2]!) {
    throw new Error(
      `mp-4p-hell-scaling-loot: expected shared Hell XP on P1/P2/P3 (before=${xpBefore.join(',')}, after=${xpAfter.join(',')})`,
    )
  }
  if (xpAfter[3]! !== xpBefore[3]!) {
    throw new Error(
      `mp-4p-hell-scaling-loot: in-town P4 must gain 0 XP (got ${xpBefore[3]!} -> ${xpAfter[3]!})`,
    )
  }

  // Same-frame `C2S 0x16` loot contention between P2 (`MpHellNec`) & P3 (`MpHellSorcB`).
  const allGround = driver.observeActiveUnits(3).groundItems.filter((g) => g.levelId === 2)
  const targetLoot =
    allGround.find((g) => g.code !== 'gld') ??
    (phase1.groundItem !== null
      ? allGround.find((g) => g.unitId === phase1.groundItem!.unitId)
      : undefined) ??
    allGround[0]
  if (targetLoot === undefined) {
    throw new Error(`mp-4p-hell-scaling-loot: no ground loot found in L2 (kills=${phase1.kills})`)
  }
  clearNearbyMonsters(driver, 3, 2, { x: targetLoot.x, y: targetLoot.y }, 10, 14)
  driver.walkClientTo(2, targetLoot.x, targetLoot.y, { arrivalRadius: 2, maxFrames: 260 })
  driver.walkClientTo(3, targetLoot.x, targetLoot.y, { arrivalRadius: 2, maxFrames: 260 })
  const p2CountBefore = driver.observeInventory(2).length
  const p3CountBefore = driver.observeInventory(3).length
  const p2GoldBefore = driver.observeGold(2)
  const p3GoldBefore = driver.observeGold(3)

  driver.sendSameFrameBatch([
    { cid: 2, bytes: encodePickupGroundItem(targetLoot.unitId) },
    { cid: 3, bytes: encodePickupGroundItem(targetLoot.unitId) },
  ])
  driver.stepFrames(12)

  const stillOnGround = driver
    .observeActiveUnits(3)
    .groundItems.some((g) => g.unitId === targetLoot.unitId)
  const p2Won =
    targetLoot.code === 'gld'
      ? driver.observeGold(2) > p2GoldBefore
      : driver.observeInventory(2).length > p2CountBefore
  const p3Won =
    targetLoot.code === 'gld'
      ? driver.observeGold(3) > p3GoldBefore
      : driver.observeInventory(3).length > p3CountBefore
  if (stillOnGround || (p2Won ? 1 : 0) + (p3Won ? 1 : 0) !== 1) {
    throw new Error(
      `mp-4p-hell-scaling-loot: same-frame loot contention violated uniqueness (item=${targetLoot.code}#${targetLoot.unitId}, stillOnGround=${stillOnGround}, p2Won=${p2Won}, p3Won=${p3Won})`,
    )
  }

  // P4 leaves via `C2S 0x69` -> remaining 3P kill >= 2 Hell monsters at 3P scaling!
  driver.leaveClient(4, 12)
  const phase2 = killHellBloodMoorMonsters(driver, {
    sorcCid: 3,
    convCid: 1,
    necCid: 2,
    targetKills: 2,
    castPaceFrames: 11,
    maxFrames: 2200,
  })
  if (phase2.kills < 2) {
    throw new Error(
      `mp-4p-hell-scaling-loot: expected >= 2 kills at 3P Hell scaling after P4 left, got ${phase2.kills}`,
    )
  }
  driver.stepFrames(10)

  console.log(
    `[mp-4p-hell-scaling-loot] p1Kills=${phase1.kills} p2Kills=${phase2.kills} loot=${targetLoot.code}#${targetLoot.unitId} winner=${p2Won ? 'P2' : 'P3'} p4XpDelta=${xpAfter[3]! - xpBefore[3]!} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-4p-hell-scaling-loot',
    'P2 MP-WORLD #3: 4-client Hell (d=2) scaling combat (Pal Conviction + Nec LR + Sorc), 0 in-town XP on P4 Ama, same-frame C2S 0x16 loot contention between P2 & P3, and mid-game P4 C2S 0x69 leave -> 3P Hell scaling',
  )
}

// ============================================================================
// P2 #4: `mp-8p-hell-full-room` (`d=2`, 8P: all 7 classes `0..6` + 2nd Sorc)
// ============================================================================
export function recordMp8pHellFullRoom(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 2,
    playersX: 1,
    maxFrames: 10000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHellSorcB',
        charClass: 1,
        areaId: 1,
        saveName: 'mp-hell-sorc-b.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-sorc-b.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-rules-hell-pal-conviction.d2s',
        d2sBytes: loadOracleSave('k9/k9-rules-hell-pal-conviction.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpHellAma',
        charClass: 0,
        areaId: 1,
        saveName: 'mp-hell-ama.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-ama.d2s'),
      },
      {
        clientId: 4,
        joinFrame: 8,
        charName: 'MpHellNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-hell-nec.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-nec.d2s'),
      },
      {
        clientId: 5,
        joinFrame: 10,
        charName: 'MpHellBar',
        charClass: 4,
        areaId: 1,
        saveName: 'mp-hell-bar.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-bar.d2s'),
      },
      {
        clientId: 6,
        joinFrame: 12,
        charName: 'MpHellDru',
        charClass: 5,
        areaId: 1,
        saveName: 'mp-hell-dru.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-dru.d2s'),
      },
      {
        clientId: 7,
        joinFrame: 14,
        charName: 'MpHellAss',
        charClass: 6,
        areaId: 1,
        saveName: 'mp-hell-ass.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-ass.d2s'),
      },
      {
        clientId: 8,
        joinFrame: 16,
        charName: 'MpHellSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'mp-hell-sorc.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-sorc.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(4) // F20

  // 1. Staggered party formation of two 4P parties: `{1,2,3,4}` and `{5,6,7,8}`
  //    (spaced to stay well under `S2C_POST_MAX_PKTS = 2048` / `128 KiB`).
  formPartyStaggered(driver, 1, [2, 3, 4], 4)
  driver.stepFrames(4)
  formPartyStaggered(driver, 5, [6, 7, 8], 4)
  driver.stepFrames(4)

  // 2. Staggered town movement (2 clients per step) + move-to-player + chat/whisper/overhead chat.
  for (let cid = 1; cid <= 8; cid += 2) {
    const pA = driver.observePlayer(cid)
    const pB = driver.observePlayer(cid + 1)
    driver.sendC2s(cid, encodeRunToLocation(pA.x + 3, pA.y + (cid <= 4 ? 2 : -2)))
    driver.sendC2s(cid + 1, encodeRunToLocation(pB.x - 3, pB.y + (cid <= 4 ? 2 : -2)))
    driver.stepFrames(5)
  }
  driver.moveClientToUnit(1, C2S_UNIT_TYPE_PLAYER, driver.getPlayerUnitId(5), true)
  driver.stepFrames(6)

  driver.sendC2s(1, encodeChatMessage('8p hell full house'))
  driver.stepFrames(4)
  driver.sendC2s(5, encodeChatMessage('party B ready in hell', 'MpHellSorcB'))
  driver.stepFrames(4)
  driver.sendC2s(3, encodeOverheadChat('gl hell'))
  driver.stepFrames(6)

  // 3. P1 (Sorc) + P2 (Pal Conviction) enter Hell Blood Moor (`L2`) and kill >= 2 Hell monsters
  //    under full 8P scaling (`4.5x` HP) with paced casts.
  if (!driver.walkClientToOutdoorLevel(1, 2, 700) || !driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('mp-8p-hell-full-room: P1/P2 failed to enter Hell Blood Moor (L2)')
  }
  const p1AtBm = driver.observePlayer(1)
  driver.walkClientTo(2, p1AtBm.x + 4, p1AtBm.y + 2, { arrivalRadius: 4, maxFrames: 240 })

  const xpBefore = [driver.observeExp(1), driver.observeExp(2)] as const
  const combat = killHellBloodMoorMonsters(driver, {
    sorcCid: 1,
    convCid: 2,
    targetKills: 2,
    castPaceFrames: 14,
    maxFrames: 3200,
  })
  if (combat.kills < 2) {
    throw new Error(`mp-8p-hell-full-room: expected >= 2 kills under 8P Hell scaling, got ${combat.kills}`)
  }
  const xpAfter = [driver.observeExp(1), driver.observeExp(2)] as const
  if (xpAfter[0] <= xpBefore[0] || xpAfter[1] <= xpBefore[1]) {
    throw new Error(
      `mp-8p-hell-full-room: expected 8P Hell XP on P1 & P2 (p1=${xpBefore[0]}->${xpAfter[0]}, p2=${xpBefore[1]}->${xpAfter[1]})`,
    )
  }

  // 4. Staggered mid-game leaves: `cid=8` then `cid=7` via Queue-0 `C2S 0x69`.
  driver.leaveClient(8, 12)
  driver.leaveClient(7, 12)
  driver.stepFrames(10)

  console.log(
    `[mp-8p-hell-full-room] kills=${combat.kills} xpDelta=[${xpAfter[0] - xpBefore[0]},${xpAfter[1] - xpBefore[1]}] frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-8p-hell-full-room',
    'P2 MP-WORLD #4: Full 8-client Hell (d=2) room (all 7 classes 0..6 + 2nd Sorc), staggered F2..F16 joins, two 4P parties {1..4} & {5..8}, staggered town movement/chat/whisper/overhead, 8P Blood Moor scaling combat, and staggered C2S 0x69 leaves (cid=8, cid=7)',
  )
}

interface MpHighDiffScenarioEntry {
  readonly group: 'MP-WORLD'
  readonly name: string
  readonly record: (resolver: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly MpHighDiffScenarioEntry[] = [
  { group: 'MP-WORLD', name: 'mp-2p-nm-act-boss-run', record: recordMp2pNmActBossRun },
  { group: 'MP-WORLD', name: 'mp-2p-hell-act-boss-run', record: recordMp2pHellActBossRun },
  { group: 'MP-WORLD', name: 'mp-4p-hell-scaling-loot', record: recordMp4pHellScalingLoot },
  { group: 'MP-WORLD', name: 'mp-8p-hell-full-room', record: recordMp8pHellFullRoom },
]

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  let only: string | null = null
  let runOracle = true
  let allowDiverged = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--only' && i + 1 < argv.length) {
      only = argv[++i]!
    } else if (a === '--no-oracle') {
      runOracle = false
    } else if (a === '--allow-diverged') {
      allowDiverged = true
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }

  const selected = only === null ? SCENARIOS : SCENARIOS.filter((s) => s.name === only)
  if (only !== null && only.trim().length === 0) {
    throw new Error('--only requires a non-empty scenario name')
  }
  if (selected.length === 0) {
    throw new Error(`Unknown --only=${String(only)}`)
  }

  const mapService = await loadMapServiceFromDir(ORACLE_TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const work = mkdtempSync(join(tmpdir(), 'record-mp-highdiff-'))
  try {
    for (const sc of selected) {
      console.log(`\n=== Recording [${sc.group}] ${sc.name} ===`)
      const bundle = sc.record(resolveAreaBootstrap)
      if (bundle.scenario.inputs.length > MAX_SAFE_INPUTS) {
        throw new Error(
          `${sc.name}: inputs.length=${String(bundle.scenario.inputs.length)} exceeds safe pre-Wine limit ${String(MAX_SAFE_INPUTS)} (d2oracle.c hard cap 8192)`,
        )
      }
      const expectedQueue0 = oracleQueue0InputsForMultiClient(bundle.scenario)
      if (expectedQueue0.length > MAX_SAFE_QUEUE0_INPUTS) {
        throw new Error(
          `${sc.name}: oracleQueue0.length=${String(expectedQueue0.length)} exceeds safe pre-Wine limit ${String(MAX_SAFE_QUEUE0_INPUTS)} (d2host hard cap 512)`,
        )
      }
      const tmpBundle = join(work, `${sc.name}.d2play.json`)
      const outDir = join(work, `out-${sc.name}`)
      writeFileSync(tmpBundle, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
      // Always stage into the temporary `outDir` only (never pass `bot: true` to
      // `importPlayRecording`), then promote/upsert into `BOT_PLAY_RECORDINGS_DIR` ONLY after
      // proving strict zero-divergence lockstep.
      const imported = await importPlayRecording({
        bundlePath: tmpBundle,
        outDir,
        name: sc.name,
        tilesDir: ORACLE_TILES_DIR,
        verifyTs: !runOracle,
        oracle: runOracle,
        allowDiverged: true,
      })

      if (!runOracle) {
        console.log(
          `[dry-run-ts] ${sc.name}: frames=${String(imported.frames)}, inputs=${String(imported.inputs)}`,
        )
        continue
      }

      if (imported.oracleTracePath === null) {
        throw new Error(`${sc.name}: importPlayRecording returned null oracleTracePath`)
      }
      const oracleBuf = readGzipBufferSync(imported.oracleTracePath)
      const probe = createUnitStateProbe(oracleBuf)
      const replayRes = replayMultiClientPlayRecording113c(bundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const stateDiv = probe.finish()
      const cmp = compareMultiClientOracleWithRecording(oracleBuf, bundle, bundle.scenario, {
        expectedQueue0,
      })
      const violations = strictLockstepViolations(cmp)
      const pktDivFrame = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
      const stateDivFrame = stateDiv === null ? null : stateDiv.frame
      const outcome = computePlayRecordingOutcome(pktDivFrame, stateDivFrame)
      const isStrictZeroDiv =
        replayRes.firstMismatch === null &&
        violations.length === 0 &&
        cmp.firstDivergence === null &&
        stateDiv === null &&
        cmp.s2cOutOfFrame &&
        outcome === 'zero-divergence' &&
        cmp.matchingFrames === cmp.framesCompared

      if (!isStrictZeroDiv) {
        const msg =
          `[DIVERGED] ${sc.name}: pkt=${pktDivFrame === null ? 'none' : `F${pktDivFrame}`}, ` +
          `state=${stateDivFrame === null ? 'none' : `F${stateDivFrame}`}, ` +
          `violations=${String(violations.length)}, oof=${String(cmp.s2cOutOfFrame)} ` +
          `(NOT written to bot-recordings/ or manifest.json)`
        console.error(msg)
        if (violations.length > 0) {
          console.error(`  strictLockstepViolations:\n    ${violations.join('\n    ')}`)
        }
        if (!allowDiverged) {
          throw new Error(msg)
        }
        continue
      }

      const entry = validatePlayRecordingManifestEntry(
        {
          name: sc.name,
          frames: bundle.scenario.frames,
          inputs: bundle.scenario.inputs.length,
          dllFramesCompared: cmp.framesCompared,
          dllMatchingFrames: cmp.matchingFrames,
          dllFirstDivergence: null,
          dllFirstStateDivergence: null,
          outcome: 'zero-divergence',
          cellId: sc.name,
          group: sc.group,
          frozenAt: 'mp-highdiff-v1',
        },
        `MP high-diff manifest entry ${sc.name}`,
      )
      writeFileAtomic(join(BOT_PLAY_RECORDINGS_DIR, `${sc.name}.d2play.json`), JSON.stringify(bundle))
      writeFileAtomic(
        join(BOT_PLAY_RECORDINGS_DIR, `${sc.name}.dll-trace.ndjson.gz`),
        readFileSync(imported.oracleTracePath),
      )
      upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, entry)
      console.log(
        `[imported] ${sc.name}: oracle=${JSON.stringify({
          frames: imported.frames,
          inputs: imported.inputs,
          matchingFrames: entry.dllMatchingFrames,
          framesCompared: entry.dllFramesCompared,
          firstDivergence: entry.dllFirstDivergence,
          unitStateDivergence: entry.dllFirstStateDivergence,
          outcome: entry.outcome,
        })}`,
      )
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
