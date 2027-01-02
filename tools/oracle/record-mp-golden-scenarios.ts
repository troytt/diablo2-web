#!/usr/bin/env npx tsx
/**
 * Deterministic Multi-Client (`2..8` Players) Real-DLL Oracle Golden Recording Harness
 * (`group: 'MP-CORE'` [7] + `group: 'MP-WORLD'` [7], `gameType = 2`, `joinFrame >= 3`,
 * `s2cOutOfFrame: true`).
 *
 * Usage:
 *   npx tsx tools/oracle/record-mp-golden-scenarios.ts --only <name|mp-core|mp-world> \
 *     [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import type { PlayRecordingBundle113c } from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  C2S_INV_PAGE_INVENTORY,
  C2S_INV_PAGE_TRADE,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_CANCEL_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_PARTY_ACTION_LEAVE,
  C2S_RELATION_BUTTON_HOSTILE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER,
  C2S_TRADE_BUTTON_CANCEL_TRADE,
  C2S_TRADE_BUTTON_OFFER_GOLD,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  chebyshevDist,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeChatMessage,
  encodeDropCursorItem,
  encodeInteractWithEntity,
  encodeOverheadChat,
  encodePartyAction,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodePlayerRelationship,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeSocketItem,
  readUnitStat,
  type ObservedInventoryItem,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'
import {
  MultiClientBotDriver,
  ORACLE_TILES_DIR,
  STAT_MAXHP,
  killMonstersWithPartyFollower,
  listHostileMonstersInArea,
  loadOracleSave,
} from './multi-client-bot-driver.ts'
import {
  recordMp3pHellCombatImmuneXp,
  recordMpAct1BossCainAndariel,
  recordMpAct2RadamentStaffDuriel,
  recordMpAct3CouncilMephisto,
  recordMpAct4IzualDiablo,
  recordMpAct5ShenkAncientsBaal,
  recordMpCrossActTpWpRestrictions,
} from './record-mp-world-scenarios.ts'

const DEFAULT_SEED = 12345

const SKILL_FIRE_BALL = 47
const SKILL_TEETH = 67
const SKILL_BONE_PRISON = 88
const SKILL_FANATICISM = 122
const SKILL_SHOUT = 138
const SKILL_BATTLE_ORDERS = 149
const SKILL_BATTLE_COMMAND = 155
const SKILL_OAK_SAGE = 226
const SKILL_SPIRIT_WOLF = 227

function observeFirstCorpseUnitId(driver: MultiClientBotDriver, cid: number): number {
  const m = driver.adapter.bridge.m
  const pPlayer = driver.getPlayerPtr(cid)
  if (pPlayer === 0) return 0
  const pInv = m.u32((pPlayer + 0x60) >>> 0) >>> 0
  if (pInv === 0) return 0
  const pCorpse = m.u32((pInv + 0x34) >>> 0) >>> 0
  if (pCorpse === 0) return 0
  return m.u32((pCorpse + 0x04) >>> 0) >>> 0
}

function observeItemNumSockets(driver: MultiClientBotDriver, itemUnitId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  // D2GameStrc swaps item (+0x1720) and missile (+0x1920) unit hash tables.
  let pItem = m.u32((pGame + 0x1720 + ((itemUnitId & 0x7f) << 2)) >>> 0) >>> 0
  let guard = 0
  while (pItem !== 0 && guard++ < 512) {
    if ((m.u32((pItem + 0x0c) >>> 0) >>> 0) === (itemUnitId >>> 0)) {
      return (readUnitStat(m, pItem, 194, 0, true) || readUnitStat(m, pItem, 194, 0, false)) | 0
    }
    pItem = m.u32((pItem + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function returnClientToTownViaOwnTp(driver: MultiClientBotDriver, cid: number, townAreaId: number): void {
  if (driver.observePlayer(cid).areaId === townAreaId) return
  const tpUnitId = driver.castTownPortal(cid)
  const tpObj = driver
    .observeActiveUnits(cid)
    .objects.find((o) => o.unitId === tpUnitId)
  if (tpObj !== undefined) {
    driver.walkClientTo(cid, tpObj.x, tpObj.y, { arrivalRadius: 3, maxFrames: 120 })
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    if (driver.observePlayer(cid).areaId === townAreaId) return
    driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, tpUnitId))
    driver.stepFrames(10)
  }
  if (driver.observePlayer(cid).areaId !== townAreaId) {
    throw new Error(
      `returnClientToTownViaOwnTp: cid=${cid} failed to enter own TP #${tpUnitId} to L${townAreaId} (area=${driver.observePlayer(cid).areaId})`,
    )
  }
}

function findFreeInvCellForClient(
  driver: MultiClientBotDriver,
  cid: number,
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  const tables = getDefault113cItemDataTables()
  const occupied: boolean[][] = Array.from({ length: 4 }, () => Array(10).fill(false))
  for (const it of driver.observeInventory(cid)) {
    if (!it.isInventory) continue
    const meta = tables.getItemBaseMeta(it.code.trim())
    const w = meta?.invWidth ?? 1
    const h = meta?.invHeight ?? 1
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const gx = it.gridX + dx
        const gy = it.gridY + dy
        if (gx >= 0 && gx < 10 && gy >= 0 && gy < 4) {
          occupied[gy]![gx] = true
        }
      }
    }
  }
  for (let gx = 0; gx <= 10 - width; gx++) {
    for (let gy = 0; gy <= 4 - height; gy++) {
      let fits = true
      for (let dy = 0; dy < height && fits; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (occupied[gy + dy]![gx + dx]) {
            fits = false
            break
          }
        }
      }
      if (fits) return { x: gx, y: gy }
    }
  }
  throw new Error(`No free ${width}x${height} inventory cell on cid=${cid}`)
}

function requireInvItem(
  driver: MultiClientBotDriver,
  cid: number,
  code: string,
  predicate?: (it: ObservedInventoryItem) => boolean,
): ObservedInventoryItem {
  const found = driver
    .observeInventory(cid)
    .find((it) => it.isInventory && it.code.trim() === code && (predicate?.(it) ?? true))
  if (found === undefined) {
    throw new Error(
      `cid=${cid} missing inventory item '${code}' (inv=[${driver
        .observeInventory(cid)
        .filter((i) => i.isInventory)
        .map((i) => `${i.code.trim()}#${i.unitId}`)
        .join(',')}])`,
    )
  }
  return found
}

function placeInvItemIntoTradeGrid(
  driver: MultiClientBotDriver,
  cid: number,
  itemUnitId: number,
  gridX: number,
  gridY: number,
): boolean {
  driver.sendC2s(cid, encodePickupInventoryToCursor(itemUnitId))
  driver.stepFrames(4)
  if (driver.observePlayer(cid).cursorItemUnitId !== itemUnitId) {
    throw new Error(`cid=${cid} failed to lift item ${itemUnitId} to cursor`)
  }
  driver.sendC2s(cid, encodeC2sPlaceCursorInBuffer(itemUnitId, gridX, gridY, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  return driver.observePlayer(cid).cursorItemUnitId === 0
}

function returnCursorItemToInventory(
  driver: MultiClientBotDriver,
  cid: number,
  fallbackX: number,
  fallbackY: number,
): void {
  const curId = driver.observePlayer(cid).cursorItemUnitId
  if (curId === 0) return
  driver.sendC2s(cid, encodeC2sPlaceCursorInBuffer(curId, fallbackX, fallbackY, C2S_INV_PAGE_INVENTORY))
  driver.stepFrames(4)
  if (driver.observePlayer(cid).cursorItemUnitId !== 0) {
    const tables = getDefault113cItemDataTables()
    const item = driver.observeInventory(cid).find((i) => i.unitId === curId)
    const meta = item !== undefined ? tables.getItemBaseMeta(item.code.trim()) : undefined
    const free = findFreeInvCellForClient(driver, cid, meta?.invWidth ?? 1, meta?.invHeight ?? 1)
    driver.sendC2s(cid, encodeC2sPlaceCursorInBuffer(curId, free.x, free.y, C2S_INV_PAGE_INVENTORY))
    driver.stepFrames(4)
  }
  if (driver.observePlayer(cid).cursorItemUnitId !== 0) {
    throw new Error(`cid=${cid} failed to return cursor item ${curId} to inventory`)
  }
}

function formParty(driver: MultiClientBotDriver, leaderCid: number, memberCids: readonly number[]): void {
  const leaderId = driver.getPlayerUnitId(leaderCid)
  for (const mCid of memberCids) {
    const mId = driver.getPlayerUnitId(mCid)
    driver.sendC2s(leaderCid, encodePartyAction(C2S_PARTY_ACTION_INVITE, mId))
    driver.stepFrames(3)
    driver.sendC2s(mCid, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, leaderId))
    driver.stepFrames(3)
  }
}

function openTradeBetween(driver: MultiClientBotDriver, initiatorCid: number, partnerCid: number): void {
  const p1 = driver.observePlayer(initiatorCid)
  const p2 = driver.observePlayer(partnerCid)
  if (chebyshevDist(p1.x, p1.y, p2.x, p2.y) > 4) {
    driver.walkClientTo(partnerCid, p1.x + 2, p1.y, { arrivalRadius: 2, maxFrames: 200 })
    driver.stepFrames(3)
  }
  const partnerId = driver.getPlayerUnitId(partnerCid)
  driver.sendC2s(initiatorCid, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, partnerId))
  driver.stepFrames(8)
  driver.sendC2s(partnerCid, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
  driver.stepFrames(6)
}

function walkClientsNearEachOtherInBloodMoor(
  driver: MultiClientBotDriver,
  leaderCid: number,
  followerCids: readonly number[],
): void {
  if (!driver.walkClientToOutdoorLevel(leaderCid, 2, 700)) {
    throw new Error(`cid=${leaderCid} failed to enter Blood Moor`)
  }
  // Walk a short distance deeper into Blood Moor so nearby monsters are populated.
  const lead0 = driver.observePlayer(leaderCid)
  driver.walkClientTo(leaderCid, lead0.x + 14, lead0.y, {
    arrivalRadius: 4,
    maxFrames: 120,
    stopWhen: () => listHostileMonstersInArea(driver, leaderCid, 2).length > 0,
  })
  const lead = driver.observePlayer(leaderCid)
  for (let i = 0; i < followerCids.length; i++) {
    const fCid = followerCids[i]!
    if (!driver.walkClientToOutdoorLevel(fCid, 2, 700)) {
      throw new Error(`cid=${fCid} failed to enter Blood Moor`)
    }
    const offX = (i % 2 === 0 ? 4 : -4) + i * 2
    const offY = i % 2 === 0 ? 3 : -3
    driver.walkClientTo(fCid, lead.x + offX, lead.y + offY, {
      arrivalRadius: 4,
      maxFrames: 300,
    })
  }
  driver.stepFrames(4)
}

// ============================================================================
// MP-CORE #1: `mp-move-target-and-leave-0x10-0x5c`
// ============================================================================
function recordMoveTargetAndLeave(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const sorcBytes = loadOracleSave('k9/k9-mp-sorc-host.d2s')
  const palBytes = loadOracleSave('k9/k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: sorcBytes,
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: palBytes,
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  formParty(driver, 1, [2])
  walkClientsNearEachOtherInBloodMoor(driver, 1, [2])
  // Ensure P1 and P2 are ~10 tiles apart so C2S 0x04/0x02 enters motion and emits S2C 0x10!
  const p1AtBm = driver.observePlayer(1)
  driver.walkClientTo(2, p1AtBm.x + 10, p1AtBm.y + 4, { arrivalRadius: 3, maxFrames: 180 })
  driver.stepFrames(4)

  // Trigger `S2C 0x10` (`PlayerMoveToTarget`) on both Player units and a Monster unit.
  driver.moveClientToUnit(1, C2S_UNIT_TYPE_PLAYER, p2Id, true)
  driver.stepFrames(8)
  driver.moveClientToUnit(2, C2S_UNIT_TYPE_PLAYER, p1Id, false)
  driver.stepFrames(8)

  const hostiles = listHostileMonstersInArea(driver, 1, 2)
  const nearMonster = hostiles[0]
  if (nearMonster !== undefined) {
    driver.moveClientToUnit(1, C2S_UNIT_TYPE_MONSTER, nearMonster.unitId, true)
    driver.stepFrames(10)
  }

  // Mid-game Queue-0 `C2S 0x69` (`LeaveGame`) from Client 2 -> `S2C 0x5C` + `0x0A` + `0x5A(3)`.
  driver.leaveClient(2, 12)
  driver.stepFrames(12)

  const bundle = driver.finishAndExport(
    'mp-move-target-and-leave-0x10-0x5c',
    'MP-CORE #1: 2-client C2S 0x02/0x04 -> S2C 0x10 PlayerMoveToTarget and mid-game Queue-0 C2S 0x69 -> S2C 0x5C PlayerLeaveGame + 0x0A + 0x5A(3)',
  )

  const p1Cap = bundle.d2capByClient?.['1'] ?? bundle.d2cap
  const p2Cap = bundle.d2capByClient?.['2'] ?? ''
  if (!p1Cap.includes('"hex":"10') && !p2Cap.includes('"hex":"10')) {
    throw new Error('mp-move-target-and-leave: missing S2C 0x10 PlayerMoveToTarget')
  }
  if (!p1Cap.includes('"hex":"5c')) {
    throw new Error('mp-move-target-and-leave: missing S2C 0x5C PlayerLeaveGame on Client 1')
  }
  console.log(
    `[mp-move-target-and-leave-0x10-0x5c] monsterTarget=${nearMonster?.unitId ?? 'none'} frames=${driver.frame}`,
  )
  return bundle
}

// ============================================================================
// MP-CORE #2: `mp-3p-party-lifecycle-split`
// ============================================================================
function record3pPartyLifecycleSplit(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-sorc-host.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-pal-guest.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpAma',
        charClass: 0,
        areaId: 1,
        saveName: 'mp-ama-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-ama-guest.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F8
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)
  const p3Id = driver.getPlayerUnitId(3)

  // 1. Invite P2 then CANCEL invitation (`C2S 0x5E 0x07` -> `PARTY_CancelPartyInvitation_6FD10900`).
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_CANCEL_INVITE, p2Id))
  driver.stepFrames(4)

  // 2. Re-invite P2 & P3 -> 3-player party.
  formParty(driver, 1, [2, 3])
  driver.stepFrames(6)

  // 3. P1 walks out into Blood Moor while P2 & P3 remain in town -> cross-area `0x7F`/`0x90`.
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('mp-3p-party-lifecycle-split: P1 failed to enter Blood Moor')
  }
  driver.stepFrames(35)

  // 4. Split party: P3 & P2 leave P1's party, then P3 & P2 form an independent 2-player party.
  driver.sendC2s(3, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p3Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(3, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p3Id))
  driver.stepFrames(6)

  // P3 moves slightly in town and P2 steps out to Blood Moor to observe 2-party isolation.
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('mp-3p-party-lifecycle-split: P2 failed to enter Blood Moor')
  }
  driver.stepFrames(20)

  // 5. P2 leaves game mid-session (`C2S 0x69`) -> both P1 and P3 receive `0x5C` + `0x5A(3)`.
  driver.leaveClient(2, 12)
  driver.stepFrames(10)

  console.log(`[mp-3p-party-lifecycle-split] p1=${p1Id} p2=${p2Id} p3=${p3Id} frames=${driver.frame}`)
  return driver.finishAndExport(
    'mp-3p-party-lifecycle-split',
    'MP-CORE #2: 3-client staggered join, cancel party invite (0x5E 0x07), 3P party cross-area 0x7F/0x90 sync, party split into {P1} + {P2,P3}, and mid-game C2S 0x69 leave',
  )
}

// ============================================================================
// MP-CORE #3: `mp-trade-edge-cases-socket-cube`
// ============================================================================
function recordTradeEdgeCasesSocketCube(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'Oracle',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-core-socket-cube.d2s',
        d2sBytes: loadOracleSave('k9/k9-core-socket-cube.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpBuyer',
        charClass: 3,
        areaId: 1,
        saveName: 'mp-trade-fullinv.d2s',
        d2sBytes: loadOracleSave('mp/mp-trade-fullinv.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)

  // Pre-step A: Socket El Rune (`r01`) into 2os Quilted Armor (`qui`) via `C2S 0x28` before trading!
  // Select strictly by `STAT_ITEM_NUMSOCKETS > 0` because `k9-core-socket-cube.d2s` carries both a
  // 2os `qui` and a 0os `qui`.
  const qui2os = requireInvItem(
    driver,
    1,
    'qui',
    (it) => observeItemNumSockets(driver, it.unitId) > 0,
  )
  const qui2osUnitId = qui2os.unitId
  const elRune = requireInvItem(driver, 1, 'r01')
  driver.sendC2s(1, encodePickupInventoryToCursor(elRune.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeSocketItem(elRune.unitId, qui2os.unitId))
  driver.stepFrames(6)
  if (driver.observePlayer(1).cursorItemUnitId !== 0) {
    throw new Error('mp-trade-edge-cases: failed to socket r01 into qui')
  }

  // Pre-step B: Put Chipped Ruby (`gcr`) inside Horadric Cube (`box`) so trading `box` hits
  // `PLRTRADE_HasAnyCubePageItemOnUnit113c` (`0x6FC90080`) and is rejected with `S2C 0x5A (0x0A)`!
  const boxPre = requireInvItem(driver, 1, 'box')
  const gcrPre = requireInvItem(driver, 1, 'gcr')
  driver.sendC2s(1, encodePickupInventoryToCursor(gcrPre.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sPlaceCursorInContainer(gcrPre.unitId, boxPre.unitId))
  driver.stepFrames(4)
  if (driver.observePlayer(1).cursorItemUnitId !== 0) {
    throw new Error('mp-trade-edge-cases: failed to place gcr inside Horadric Cube')
  }

  // Round 1: Open trade -> non-empty Cube reject -> remove trade item resets green accept -> inv-full 0x77 0x09 reject -> cancel.
  openTradeBetween(driver, 1, 2)

  // 1a. Try lifting non-empty Horadric Cube (`box`) during trade (`C2S 0x19`) -> rejected right on
  //     pickup (`PLRTRADE_HasAnyCubePageItemOnUnit113c` `0x6FC90080` + `S2C 0x5A 0x0A`)!
  const box = requireInvItem(driver, 1, 'box')
  driver.sendC2s(1, encodePickupInventoryToCursor(box.unitId))
  driver.stepFrames(4)
  if (driver.observePlayer(1).cursorItemUnitId !== 0) {
    throw new Error('mp-trade-edge-cases: non-empty Horadric Cube should NOT be liftable during trade')
  }

  // 1c. Place `r05` (P1) & `r03` (P2) -> P2 clicks green accept -> P1 REMOVES `r05` from trade grid
  //     back to cursor (`PLRTRADE_RemoveTradeItemToCursorAndResetAccept_6FC91330`)!
  const r05 = requireInvItem(driver, 1, 'r05')
  const r03 = requireInvItem(driver, 2, 'r03')
  if (!placeInvItemIntoTradeGrid(driver, 1, r05.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: failed to place r05 into trade grid')
  }
  if (!placeInvItemIntoTradeGrid(driver, 2, r03.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: failed to place r03 into trade grid')
  }
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  // P1 removes `r05` from trade page back to cursor -> resets P2's green accept!
  driver.sendC2s(1, encodePickupInventoryToCursor(r05.unitId))
  driver.stepFrames(4)
  returnCursorItemToInventory(driver, 1, r05.gridX, r05.gridY)

  // 1d. P1 places 2x3 socketed `qui` into trade grid -> both click accept -> P2's full inventory
  //     triggers `S2C 0x77 0x09` (no room) reject!
  const quiLive = requireInvItem(
    driver,
    1,
    'qui',
    (it) => it.unitId === qui2osUnitId || observeItemNumSockets(driver, it.unitId) > 0,
  )
  if (!placeInvItemIntoTradeGrid(driver, 1, quiLive.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: failed to place socketed qui into trade grid')
  }
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(8)

  // Cancel Round 1 and wait >5s (140 frames) for trade cooldown to expire.
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_CANCEL_TRADE))
  driver.stepFrames(145)

  // Round 2: P2 drops 2 filler `qui` onto town ground to free 2x3 space -> atomic socketed item + gold trade!
  for (let dropIdx = 0; dropIdx < 2; dropIdx++) {
    const fillerQui = requireInvItem(driver, 2, 'qui')
    driver.sendC2s(2, encodePickupInventoryToCursor(fillerQui.unitId))
    driver.stepFrames(4)
    driver.sendC2s(2, encodeDropCursorItem(fillerQui.unitId))
    driver.stepFrames(4)
  }

  const p1GoldBefore = driver.observeGold(1)
  const p2GoldBefore = driver.observeGold(2)
  openTradeBetween(driver, 1, 2)

  const quiRound2 = requireInvItem(
    driver,
    1,
    'qui',
    (it) => observeItemNumSockets(driver, it.unitId) > 0,
  )
  const r03Round2 = requireInvItem(driver, 2, 'r03')
  if (!placeInvItemIntoTradeGrid(driver, 1, quiRound2.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: Round 2 failed to place socketed qui')
  }
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 1000))
  driver.stepFrames(3)
  if (!placeInvItemIntoTradeGrid(driver, 2, r03Round2.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: Round 2 failed to place r03')
  }
  driver.sendC2s(2, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(3)

  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(10)

  // Verify atomic swap succeeded (`ITEMS_DuplicateAndSocketAllSubItems_6FCF5080`)!
  const p1GotR03 = driver.observeInventory(1).some((it) => it.isInventory && it.code.trim() === 'r03')
  const p1GoldAfter = driver.observeGold(1)
  const p2GoldAfter = driver.observeGold(2)
  if (!p1GotR03 || p1GoldAfter !== p1GoldBefore - 500 || p2GoldAfter !== p2GoldBefore + 500) {
    throw new Error(
      `mp-trade-edge-cases: Round 2 atomic trade mismatch (p1GotR03=${p1GotR03}, p1Gold=${p1GoldBefore}->${p1GoldAfter}, p2Gold=${p2GoldBefore}->${p2GoldAfter})`,
    )
  }

  // Wait >5s trade cooldown before Round 3.
  driver.stepFrames(145)

  // Round 3: Open trade, both offer items + gold, then P2 disconnects mid-trade (`C2S 0x69`) -> verify rollback!
  const p1R07CountBeforeR3 = driver
    .observeInventory(1)
    .filter((it) => it.isInventory && it.code.trim() === 'r07').length
  openTradeBetween(driver, 1, 2)
  const r07 = requireInvItem(driver, 1, 'r07')
  const hp1 = requireInvItem(driver, 2, 'hp1')
  if (!placeInvItemIntoTradeGrid(driver, 1, r07.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: Round 3 failed to place r07')
  }
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(3)
  if (!placeInvItemIntoTradeGrid(driver, 2, hp1.unitId, 0, 0)) {
    throw new Error('mp-trade-edge-cases: Round 3 failed to place hp1')
  }
  driver.sendC2s(2, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 250))
  driver.stepFrames(4)

  // Mid-trade disconnect!
  driver.leaveClient(2, 12)
  driver.stepFrames(10)

  const p1R07CountAfterR3 = driver
    .observeInventory(1)
    .filter((it) => it.isInventory && it.code.trim() === 'r07').length
  const p1GoldFinal = driver.observeGold(1)
  if (p1R07CountAfterR3 !== p1R07CountBeforeR3 || p1GoldFinal !== p1GoldAfter) {
    throw new Error(
      `mp-trade-edge-cases: Round 3 rollback failed (p1R07Count=${p1R07CountBeforeR3}->${p1R07CountAfterR3}, gold=${p1GoldAfter}->${p1GoldFinal})`,
    )
  }

  console.log(
    `[mp-trade-edge-cases-socket-cube] p1Gold=${p1GoldBefore}->${p1GoldAfter}->${p1GoldFinal} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-trade-edge-cases-socket-cube',
    'MP-CORE #3: Horadric Cube & quest item trade reject, trade-grid item withdraw accept reset, inventory-full 0x77 0x09 reject, atomic socketed-item trade, and mid-trade C2S 0x69 disconnect rollback',
  )
}

// ============================================================================
// MP-CORE #4: `mp-3p-hostile-pvp-unhostile-corpse`
// ============================================================================
function record3pHostilePvpUnhostileCorpse(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 6000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-sorc-host.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-pal-guest.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-nec-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-nec-guest.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F8
  const p2Id = driver.getPlayerUnitId(2)
  const p3Id = driver.getPlayerUnitId(3)

  // 1. All 3 form a 3-player party.
  formParty(driver, 1, [2, 3])
  driver.stepFrames(4)

  // 2. P1 declares hostility on P2 (`0x5D btn=4 val=1`) -> auto-evicts P1 from party and propagates
  //    hostility to P2's remaining party (`{P2, P3}`) via `PARTY_DeclareHostility_6FD10CD0` +
  //    `PARTY_EnableHostilityFlag08_6FD141C0`!
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(6)

  // 3. P3 leaves party so P2 is solo; P1 & P3 mutually unhostile (`val=0`, `0x6FD14210`), and
  //    P3 tests hostile -> unhostile -> immediate re-hostile on P2 (hitting the 60s `0xEA60` ms
  //    hostile cooldown rejection: `S2C 0x5A 0x10` + `PARTY_BroadcastPacket8CRelationFlags_6FD105B0`).
  //    Result: P1 <-> P2 are hostile, while P3 is cleanly non-hostile to P1 & P2!
  const p1Id = driver.getPlayerUnitId(1)
  driver.sendC2s(3, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p3Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p3Id))
  driver.stepFrames(4)
  driver.sendC2s(3, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p1Id))
  driver.stepFrames(4)
  driver.sendC2s(3, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(3, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p3Id))
  driver.stepFrames(4)
  // Rejected during 60s (`0xEA60` ms) cooldown -> hits `0x6FD105B0` + `S2C 0x5A 0x10`:
  driver.sendC2s(3, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(8)

  // 4. All 3 walk out into Blood Moor (area 2) and gather together.
  walkClientsNearEachOtherInBloodMoor(driver, 1, [2, 3])

  // 5. Friendly-fire immunity test: P1 casts Fire Ball at non-hostile P3 -> 0 damage on P3!
  //    P3 casts Teeth (#67) & Bone Prison (#88) near P3 (not blocking P1->P2 LOS) -> non-hostile!
  const p3Before = driver.observePlayer(3)
  driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
  driver.sendC2s(1, encodeRightSkillOnLocation(p3Before.x, p3Before.y))
  driver.stepFrames(14)
  const p3AfterFf = driver.observePlayer(3)
  if (p3AfterFf.hp < p3Before.hp) {
    throw new Error(
      `mp-3p-hostile-pvp: non-hostile P3 took friendly-fire damage (${p3Before.hp} -> ${p3AfterFf.hp})`,
    )
  }
  driver.selectSkill(3, 'right', SKILL_TEETH)
  driver.sendC2s(3, encodeRightSkillOnLocation(p3AfterFf.x + 2, p3AfterFf.y))
  driver.stepFrames(10)
  driver.selectSkill(3, 'right', SKILL_BONE_PRISON)
  driver.sendC2s(3, encodeRightSkillOnLocation(p3AfterFf.x + 5, p3AfterFf.y + 5))
  driver.stepFrames(10)

  // 6. P1 kills hostile P2 with Fire Ball (17% PvP scaling) -> ear + PvP gold + 0 XP loss!
  const p2XpStart = driver.observeExp(2)
  let casts = 0
  for (let i = 0; i < 24; i++) {
    const p2Now = driver.observePlayer(2)
    if (p2Now.hp <= 0 || p2Now.animMode === 0 || p2Now.animMode === 17) break
    driver.sendC2s(1, encodeRightSkillOnLocation(p2Now.x, p2Now.y))
    casts++
    driver.stepFrames(14)
  }
  driver.stepFrames(15)

  const p2Dead = driver.observePlayer(2)
  if (p2Dead.hp > 0 && p2Dead.animMode !== 0 && p2Dead.animMode !== 17) {
    throw new Error(`mp-3p-hostile-pvp: P2 did not die after ${casts} casts (hp=${p2Dead.hp})`)
  }
  if (driver.observeExp(2) !== p2XpStart) {
    throw new Error('mp-3p-hostile-pvp: P2 lost XP on PvP kill')
  }
  const corpsePos = { x: p2Dead.x, y: p2Dead.y }
  const ear = driver.observeActiveUnits(1).groundItems.find((g) => g.levelId === 2 && g.code === 'ear')
  if (ear === undefined) {
    throw new Error('mp-3p-hostile-pvp: missing ear drop after PvP kill')
  }

  // Wait for `PLRMODE_DEAD = 0x11` before `C2S 0x41` respawn.
  for (let w = 0; w < 60 && driver.observePlayer(2).animMode !== 0x11; w++) {
    driver.stepFrame()
  }

  // 7. P1 picks up P2's ear while P2 respawns in town (`C2S 0x41`), which spawns the corpse unit (`S2C 0x8E`).
  driver.walkClientTo(1, ear.x, ear.y, { arrivalRadius: 2, maxFrames: 120 })
  driver.sendC2s(1, encodePickupGroundItem(ear.unitId))
  driver.sendC2s(2, encodeResurrectPlayer())
  driver.stepFrames(16)
  if (driver.observePlayer(2).areaId !== 1) {
    throw new Error('mp-3p-hostile-pvp: P2 respawn failed')
  }
  const corpseId = observeFirstCorpseUnitId(driver, 2)
  if (corpseId === 0) {
    throw new Error('mp-3p-hostile-pvp: P2 has no corpse unit after C2S 0x41 respawn')
  }

  // 8. P2 walks back out to Blood Moor and recovers his corpse in full view of P1 and P3!
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('mp-3p-hostile-pvp: P2 failed to return to Blood Moor for corpse recovery')
  }
  driver.walkClientTo(2, corpsePos.x, corpsePos.y, { arrivalRadius: 3, maxFrames: 300 })
  driver.sendC2s(2, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseId))
  driver.stepFrames(14)

  const corpseAfter = observeFirstCorpseUnitId(driver, 2)
  if (corpseAfter !== 0) {
    throw new Error(`mp-3p-hostile-pvp: P2 corpse ${corpseId} was not recovered (still ${corpseAfter})`)
  }

  // 9. P1 and P3 (unpartied) each cast & enter their own `tbk` Town Portal back to Rogue Encampment
  //    (L1), then trade P2's ear from P1 to P3 -> hits `PLRTRADE_SyncClonedItemEarOrPersonalizedData113c`
  //    (`0x6FC90010`) -> `D2Common:0x6FD736B0` (`ITEMS_GetEarLevel`)!
  returnClientToTownViaOwnTp(driver, 1, 1)
  returnClientToTownViaOwnTp(driver, 3, 1)
  openTradeBetween(driver, 1, 3)
  const p1Ear = requireInvItem(driver, 1, 'ear')
  if (!placeInvItemIntoTradeGrid(driver, 1, p1Ear.unitId, 0, 0)) {
    throw new Error('mp-3p-hostile-pvp: failed to place P2 ear into P1->P3 trade grid')
  }
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(3, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(12)
  const p3GotEar = driver.observeInventory(3).some((it) => it.isInventory && it.code.trim() === 'ear')
  const p1StillHasEar = driver.observeInventory(1).some((it) => it.unitId === p1Ear.unitId)
  if (!p3GotEar || p1StillHasEar) {
    throw new Error(
      `mp-3p-hostile-pvp: ear trade P1->P3 failed (p3GotEar=${p3GotEar}, p1StillHasEar=${p1StillHasEar})`,
    )
  }

  console.log(
    `[mp-3p-hostile-pvp-unhostile-corpse] casts=${casts} earId=${ear.unitId} corpseRecovered=${corpseId} earTradedToP3=true frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-3p-hostile-pvp-unhostile-corpse',
    'MP-CORE #4: 3-client party auto-evict on hostility, unhostile/re-hostile toggle, non-hostile friendly-fire immunity, 17% PvP kill + ear pickup, C2S 0x41 respawn, multi-peer corpse recovery, and P1->P3 ear trade (0x6FD736B0)',
  )
}

// ============================================================================
// MP-CORE #5: `mp-3p-aura-warcry-merc-summon`
// ============================================================================
function record3pAuraWarcryMercSummon(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 6000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpBarb',
        charClass: 4,
        areaId: 1,
        saveName: 'mp-barb-warcry.d2s',
        d2sBytes: loadOracleSave('mp/mp-barb-warcry.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 3,
        areaId: 1,
        saveName: 'paladin-l40-merc-aura.d2s',
        d2sBytes: loadOracleSave('paladin-l40-merc-aura.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpDru',
        charClass: 5,
        areaId: 1,
        saveName: 'mp-dru-summon.d2s',
        d2sBytes: loadOracleSave('mp/mp-dru-summon.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F8
  const p2Id = driver.getPlayerUnitId(2)

  // 1. All 3 form a party and walk out into Blood Moor together.
  formParty(driver, 1, [2, 3])
  walkClientsNearEachOtherInBloodMoor(driver, 1, [2, 3])

  const p1MaxHpBase = driver.observeStat(1, STAT_MAXHP, 0)
  const p2MaxHpBase = driver.observeStat(2, STAT_MAXHP, 0)
  const p3MaxHpBase = driver.observeStat(3, STAT_MAXHP, 0)

  // 2. P3 (Druid) summons Oak Sage (#226) + Spirit Wolf (#227).
  const p3Pos = driver.observePlayer(3)
  driver.selectSkill(3, 'right', SKILL_OAK_SAGE)
  driver.sendC2s(3, encodeRightSkillOnLocation(p3Pos.x + 2, p3Pos.y))
  driver.stepFrames(18)
  driver.selectSkill(3, 'right', SKILL_SPIRIT_WOLF)
  driver.sendC2s(3, encodeRightSkillOnLocation(p3Pos.x - 2, p3Pos.y))
  driver.stepFrames(18)

  // 3. P2 (Paladin + pre-hired Merc) activates Fanaticism (#122) aura.
  driver.selectSkill(2, 'right', SKILL_FANATICISM)
  driver.stepFrames(35) // allow aura pulse to apply across party + merc + summons

  // 4. P1 (Barbarian) casts Battle Command (#155), Battle Orders (#149), and Shout (#138).
  const p1Pos = driver.observePlayer(1)
  driver.selectSkill(1, 'right', SKILL_BATTLE_COMMAND)
  driver.sendC2s(1, encodeRightSkillOnLocation(p1Pos.x, p1Pos.y))
  driver.stepFrames(18)
  driver.selectSkill(1, 'right', SKILL_BATTLE_ORDERS)
  driver.sendC2s(1, encodeRightSkillOnLocation(p1Pos.x, p1Pos.y))
  driver.stepFrames(18)
  driver.selectSkill(1, 'right', SKILL_SHOUT)
  driver.sendC2s(1, encodeRightSkillOnLocation(p1Pos.x, p1Pos.y))
  driver.stepFrames(25)

  const p1MaxHpBuffed = driver.observeStat(1, STAT_MAXHP, 0)
  const p2MaxHpBuffed = driver.observeStat(2, STAT_MAXHP, 0)
  const p3MaxHpBuffed = driver.observeStat(3, STAT_MAXHP, 0)
  if (p1MaxHpBuffed <= p1MaxHpBase || p2MaxHpBuffed <= p2MaxHpBase || p3MaxHpBuffed <= p3MaxHpBase) {
    throw new Error(
      `mp-3p-aura-warcry: expected BO+OakSage maxHP boost on all 3 peers ` +
        `(p1=${p1MaxHpBase}->${p1MaxHpBuffed}, p2=${p2MaxHpBase}->${p2MaxHpBuffed}, p3=${p3MaxHpBase}->${p3MaxHpBuffed})`,
    )
  }

  // 5. P2 leaves party -> Fanaticism drops off P1 & P3 (`S2C 0xA9`), then P3 leaves game (`C2S 0x69`)
  //    to verify pet/summon cleanup (`PETS_FreePlayerPetTable_6FCB7640` + `S2C 0x0A`)!
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p2Id))
  driver.stepFrames(55)
  driver.leaveClient(3, 12)
  driver.stepFrames(12)

  console.log(
    `[mp-3p-aura-warcry-merc-summon] maxHP p1=${p1MaxHpBase}->${p1MaxHpBuffed} p2=${p2MaxHpBase}->${p2MaxHpBuffed} p3=${p3MaxHpBase}->${p3MaxHpBuffed} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-3p-aura-warcry-merc-summon',
    'MP-CORE #5: 3-client Barbarian BO/BC/Shout + Paladin Fanaticism + Mercenary + Druid Oak Sage/Spirit Wolf state sync (0xA8/0xA9/0x75/0x81), aura drop on party leave, and summon teardown on C2S 0x69',
  )
}

// ============================================================================
// MP-CORE #6: `mp-4p-scaling-loot-contention`
// ============================================================================
function record4pScalingLootContention(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 8000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-sorc-host.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-pal-guest.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpAma',
        charClass: 0,
        areaId: 1,
        saveName: 'mp-ama-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-ama-guest.d2s'),
      },
      {
        clientId: 4,
        joinFrame: 8,
        charName: 'MpNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-nec-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-nec-guest.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F10
  formParty(driver, 1, [2, 3, 4])

  // P1, P2, P3 enter Blood Moor; P4 stays in town (area 1) to verify 0 proximity XP in town!
  walkClientsNearEachOtherInBloodMoor(driver, 1, [2, 3])

  const xpBefore = [1, 2, 3, 4].map((c) => driver.observeExp(c))

  // Kill Blood Moor monsters under 4P scaling until ground loot drops.
  const { kills, groundItem } = killMonstersWithPartyFollower(driver, {
    areaId: 2,
    casterCid: 1,
    followerCid: 2,
    skillId: SKILL_FIRE_BALL,
    targetKills: 4,
    requireGroundLoot: true,
    keepFollowerClose: true,
    maxFrames: 2400,
  })
  // Bring P3 close too for at least one kill if P3 fell behind.
  const p1Now = driver.observePlayer(1)
  driver.walkClientTo(3, p1Now.x + 4, p1Now.y, { arrivalRadius: 5, maxFrames: 250 })
  if (driver.observeExp(3) === xpBefore[2]!) {
    killMonstersWithPartyFollower(driver, {
      areaId: 2,
      casterCid: 1,
      followerCid: 3,
      skillId: SKILL_FIRE_BALL,
      targetKills: 2,
      keepFollowerClose: true,
      maxFrames: 1200,
    })
  }

  const xpAfter = [1, 2, 3, 4].map((c) => driver.observeExp(c))
  if (xpAfter[0]! <= xpBefore[0]! || xpAfter[1]! <= xpBefore[1]! || xpAfter[2]! <= xpBefore[2]!) {
    throw new Error(
      `mp-4p-scaling: expected shared XP on P1/P2/P3 (before=${xpBefore.join(',')}, after=${xpAfter.join(',')})`,
    )
  }
  if (xpAfter[3]! !== xpBefore[3]!) {
    throw new Error(
      `mp-4p-scaling: in-town P4 should gain 0 XP (got ${xpBefore[3]!} -> ${xpAfter[3]!})`,
    )
  }

  // Same-frame `C2S 0x16` loot contention between P2 and P3 on a non-gold ground item (or fallback to any item).
  const allGround = driver.observeActiveUnits(1).groundItems.filter((g) => g.levelId === 2)
  const targetLoot =
    allGround.find((g) => g.code !== 'gld') ??
    (groundItem !== null ? allGround.find((g) => g.unitId === groundItem.unitId) : undefined) ??
    allGround[0]
  if (targetLoot === undefined) {
    throw new Error(`mp-4p-scaling: no ground item available for loot contention (kills=${kills})`)
  }
  driver.walkClientTo(2, targetLoot.x, targetLoot.y, { arrivalRadius: 2, maxFrames: 300 })
  driver.walkClientTo(3, targetLoot.x, targetLoot.y, { arrivalRadius: 2, maxFrames: 300 })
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
    .observeActiveUnits(1)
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
      `mp-4p-scaling: same-frame loot contention violated uniqueness (item=${targetLoot.code}#${targetLoot.unitId}, stillOnGround=${stillOnGround}, p2Won=${p2Won}, p3Won=${p3Won})`,
    )
  }

  // P4 leaves mid-game (`C2S 0x69`) -> remaining 3 players fight newly scaled 3P monsters.
  driver.leaveClient(4, 12)
  killMonstersWithPartyFollower(driver, {
    areaId: 2,
    casterCid: 1,
    followerCid: 2,
    skillId: SKILL_FIRE_BALL,
    targetKills: 2,
    keepFollowerClose: true,
    maxFrames: 900,
  })
  driver.stepFrames(8)

  console.log(
    `[mp-4p-scaling-loot-contention] kills=${kills} loot=${targetLoot.code}#${targetLoot.unitId} winner=${p2Won ? 'P2' : 'P3'} p4XpDelta=${xpAfter[3]! - xpBefore[3]!} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-4p-scaling-loot-contention',
    'MP-CORE #6: 4-client scaling, proximity XP (P1/P2/P3) vs 0 in-town XP (P4), deterministic same-frame C2S 0x16 loot contention between P2 & P3, and mid-game P4 C2S 0x69 leave -> 3P scaling',
  )
}

// ============================================================================
// MP-CORE #7: `mp-8p-full-room-lifecycle`
// ============================================================================
function record8pFullRoomLifecycle(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 6000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-host.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-sorc-host.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpHost',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-a1q2done.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-sorc-a1q2done.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpAma',
        charClass: 0,
        areaId: 1,
        saveName: 'mp-ama-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-ama-guest.d2s'),
      },
      {
        clientId: 4,
        joinFrame: 8,
        charName: 'MpNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-nec-guest.d2s',
        d2sBytes: loadOracleSave('mp/mp-nec-guest.d2s'),
      },
      {
        clientId: 5,
        joinFrame: 10,
        charName: 'MpBarb',
        charClass: 4,
        areaId: 1,
        saveName: 'mp-barb-warcry.d2s',
        d2sBytes: loadOracleSave('mp/mp-barb-warcry.d2s'),
      },
      {
        clientId: 6,
        joinFrame: 12,
        charName: 'MpPal',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-mp-pal-guest.d2s',
        d2sBytes: loadOracleSave('k9/k9-mp-pal-guest.d2s'),
      },
      {
        clientId: 7,
        joinFrame: 14,
        charName: 'MpDru',
        charClass: 5,
        areaId: 1,
        saveName: 'mp-dru-summon.d2s',
        d2sBytes: loadOracleSave('mp/mp-dru-summon.d2s'),
      },
      {
        clientId: 8,
        joinFrame: 16,
        charName: 'Oracle',
        charClass: 6,
        areaId: 1,
        saveName: 'k9-ass-traps.d2s',
        d2sBytes: loadOracleSave('k9/k9-ass-traps.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(4) // F20

  // 1. Two 4-player parties: Party A = {1,2,3,4}, Party B = {5,6,7,8}.
  formParty(driver, 1, [2, 3, 4])
  formParty(driver, 5, [6, 7, 8])
  driver.stepFrames(4)

  // 2. Simultaneous town movement (`0x0F`/`0x10`) + public chat + cross-party whisper + overhead chat.
  const moveBatch: Array<{ readonly cid: number; readonly bytes: Uint8Array }> = []
  for (let cid = 1; cid <= 8; cid++) {
    const p = driver.observePlayer(cid)
    moveBatch.push({
      cid,
      bytes: encodeRunToLocation(p.x + (cid % 2 === 0 ? 3 : -3), p.y + (cid <= 4 ? 2 : -2)),
    })
  }
  driver.sendSameFrameBatch(moveBatch)
  driver.stepFrames(8)
  driver.moveClientToUnit(1, C2S_UNIT_TYPE_PLAYER, driver.getPlayerUnitId(5), true)
  driver.stepFrames(6)

  driver.sendC2s(1, encodeChatMessage('8p full house'))
  driver.stepFrames(3)
  driver.sendC2s(5, encodeChatMessage('party B ready', 'MpSorc'))
  driver.stepFrames(3)
  driver.sendC2s(3, encodeOverheadChat('gl hf'))
  driver.stepFrames(4)

  // 3. P1 & P2 walk out to Blood Moor and kill 2 monsters at 8-player scaling (`4.5x` HP).
  walkClientsNearEachOtherInBloodMoor(driver, 1, [2])
  const { kills } = killMonstersWithPartyFollower(driver, {
    areaId: 2,
    casterCid: 1,
    followerCid: 2,
    skillId: SKILL_FIRE_BALL,
    targetKills: 2,
    keepFollowerClose: true,
    maxFrames: 1800,
  })
  if (kills < 2) {
    throw new Error(`mp-8p-full-room: expected >= 2 kills under 8P scaling, got ${kills}`)
  }

  // 4. Staggered mid-game leaves: cid 8 (`MpAss`) then cid 7 (`MpDru`) via Queue-0 `C2S 0x69`.
  driver.leaveClient(8, 8)
  driver.leaveClient(7, 10)
  driver.stepFrames(10)

  console.log(`[mp-8p-full-room-lifecycle] kills=${kills} frames=${driver.frame}`)
  return driver.finishAndExport(
    'mp-8p-full-room-lifecycle',
    'MP-CORE #7: Full 8-client room (all 7 classes + 2nd Sorc), staggered F2..F16 joins, two 4P parties, simultaneous movement/chat/whisper, 8P Blood Moor scaling combat, and staggered C2S 0x69 leaves',
  )
}

interface MpScenarioEntry {
  readonly group: 'MP-CORE' | 'MP-WORLD'
  readonly name: string
  readonly record: (resolver: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly MpScenarioEntry[] = [
  { group: 'MP-CORE', name: 'mp-move-target-and-leave-0x10-0x5c', record: recordMoveTargetAndLeave },
  { group: 'MP-CORE', name: 'mp-3p-party-lifecycle-split', record: record3pPartyLifecycleSplit },
  {
    group: 'MP-CORE',
    name: 'mp-trade-edge-cases-socket-cube',
    record: recordTradeEdgeCasesSocketCube,
  },
  {
    group: 'MP-CORE',
    name: 'mp-3p-hostile-pvp-unhostile-corpse',
    record: record3pHostilePvpUnhostileCorpse,
  },
  {
    group: 'MP-CORE',
    name: 'mp-3p-aura-warcry-merc-summon',
    record: record3pAuraWarcryMercSummon,
  },
  {
    group: 'MP-CORE',
    name: 'mp-4p-scaling-loot-contention',
    record: record4pScalingLootContention,
  },
  { group: 'MP-CORE', name: 'mp-8p-full-room-lifecycle', record: record8pFullRoomLifecycle },
  { group: 'MP-WORLD', name: 'mp-2p-act1-boss-cain-andariel', record: recordMpAct1BossCainAndariel },
  {
    group: 'MP-WORLD',
    name: 'mp-2p-act2-radament-staff-duriel',
    record: recordMpAct2RadamentStaffDuriel,
  },
  { group: 'MP-WORLD', name: 'mp-2p-act3-council-mephisto', record: recordMpAct3CouncilMephisto },
  { group: 'MP-WORLD', name: 'mp-2p-act4-izual-diablo', record: recordMpAct4IzualDiablo },
  {
    group: 'MP-WORLD',
    name: 'mp-2p-act5-shenk-ancients-baal',
    record: recordMpAct5ShenkAncientsBaal,
  },
  {
    group: 'MP-WORLD',
    name: 'mp-3p-hell-combat-immune-xp',
    record: recordMp3pHellCombatImmuneXp,
  },
  {
    group: 'MP-WORLD',
    name: 'mp-2p-cross-act-tp-wp-restrictions',
    record: recordMpCrossActTpWpRestrictions,
  },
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

  let selected: readonly MpScenarioEntry[]
  if (only === null) {
    selected = SCENARIOS
  } else if (only === 'mp-core') {
    selected = SCENARIOS.filter((s) => s.group === 'MP-CORE')
  } else if (only === 'mp-world') {
    selected = SCENARIOS.filter((s) => s.group === 'MP-WORLD')
  } else {
    selected = SCENARIOS.filter((s) => s.name === only)
  }
  if (selected.length === 0) {
    throw new Error(`Unknown --only=${String(only)}`)
  }

  const mapService = await loadMapServiceFromDir(ORACLE_TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const work = mkdtempSync(join(tmpdir(), 'record-mp-golden-'))
  try {
    for (const sc of selected) {
      console.log(`\n=== Recording [${sc.group}] ${sc.name} ===`)
      const bundle = sc.record(resolveAreaBootstrap)
      const tmpBundle = join(work, `${sc.name}.d2play.json`)
      const outDir = join(work, `out-${sc.name}`)
      writeFileSync(tmpBundle, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
      const imported = await importPlayRecording({
        bundlePath: tmpBundle,
        outDir,
        name: sc.name,
        tilesDir: ORACLE_TILES_DIR,
        verifyTs: true,
        oracle: runOracle,
        ...(runOracle
          ? {
              bot: true,
              cellId: sc.name,
              group: sc.group,
              frozenAt: 'mp-golden-v1',
              allowDiverged,
            }
          : {}),
      })
      console.log(
        `[imported] ${sc.name}: oracle=${JSON.stringify({
          matchingFrames: imported.manifestEntry?.dllMatchingFrames,
          framesCompared: imported.manifestEntry?.dllFramesCompared,
          firstDivergence: imported.manifestEntry?.dllFirstDivergence,
          unitStateDivergence: imported.manifestEntry?.dllFirstStateDivergence,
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
