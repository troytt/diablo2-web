#!/usr/bin/env npx tsx
/**
 * `#2107` (`[K9-13]`) — Deterministic 2-Client Real-DLL Oracle Parity Recording Harness
 * (`group: 'K9-MP'`, `gameType = 2`, `joinFrame = 4 >= 3`, `s2cOutOfFrame: true`):
 *
 * 1. `k9-mp-party-xp-loot-tp`:
 *    `MpSorc` (cid=1, F2) + `MpPal` (cid=2, F4). `C2S 0x5E` invite (`0x06`) -> accept (`0x08`) ->
 *    `S2C 0x8B/0x8D/0x5A` -> walk into Blood Moor together -> kill monsters together (shared
 *    proximity XP on both players + ground loot pickup by Player 2 via `C2S 0x16`) -> Player 1
 *    casts Town Portal (`C2S 0x20` on `tbk` -> `Obj 59`) -> Player 2 enters Player 1's TP
 *    (`C2S 0x13` -> returns to Rogue Encampment) -> Player 2 leaves party (`C2S 0x5E 0x09`).
 *
 * 2. `k9-mp-trade-window`:
 *    `MpSorc` (cid=1, F2, `r01`, 5000g) + `MpPal` (cid=2, F4, `r02`, 3000g). Walk adjacent in Act 1
 *    Town -> Player 1 clicks Player 2 (`C2S 0x13` type 0) -> Player 2 accepts invite (`C2S 0x4F 0x03`
 *    -> `S2C 0x77/0x78`) -> place item (`C2S 0x19/0x18` page 2) + offer gold (`C2S 0x4F 0x08` ->
 *    `S2C 0x79`) -> cancel (`C2S 0x4F 0x02`) and verify full rollback -> wait >5s cooldown ->
 *    re-open -> both place items (`r01`/`r02`) & offer gold -> test uncheck (`0x4F 0x07`) -> both
 *    click green accept (`0x4F 0x04`) -> verify completed atomic item + gold swap.
 *
 * 3. `k9-mp-hostile-pvp-ear`:
 *    `MpSorc` (cid=1, F2) + `MpPal` (cid=2, F4). In Act 1 Town: test mute (`0x5D` btn 2), squelch
 *    (`0x5D` btn 3), and declare hostility (`0x5D` btn 4 -> `S2C 0x8C/0x5A`) -> both exit to Blood
 *    Moor -> PvP Fire Ball combat (`17%` PvP damage scaling) -> Player 1 kills Player 2 -> verify
 *    `ear` item drop + PvP gold drop + `S2C 0x8E` corpse assign + zero XP loss on PK -> Player 2
 *    respawns in town (`C2S 0x41`).
 *
 * 4. `k9-mp-chat-whisper-quest-share`:
 *    `MpHost` (cid=1, F2, A1Q2 done / A1Q1 open) + `MpPal` (cid=2, F4, A1Q1 & A1Q2 open). On join,
 *    verify `S2C 0x5E` A1Q2 quest-already-completed lockout -> `C2S 0x15` public chat + whisper +
 *    unknown-target whisper (`S2C 0x26` types 1/2/6 + `S2C 0x5A` type 4) -> party up -> both enter
 *    Blood Moor -> both enter Den of Evil (`areaId = 8`) -> clear Den together -> verify shared
 *    A1Q1 quest progress & completion (`S2C 0x5D`/`0x28`) on BOTH players.
 *
 * Usage:
 *   ORACLE_BUILD=... npx tsx tools/oracle/record-k9-mp-scenarios.ts \
 *     [--only party|trade|hostile|chat] [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import { type LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import { type PlayRecordingBundle113c } from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  C2S_INV_PAGE_TRADE,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_PARTY_ACTION_LEAVE,
  C2S_RELATION_BUTTON_HOSTILE,
  C2S_RELATION_BUTTON_MUTE,
  C2S_RELATION_BUTTON_SQUELCH,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER,
  C2S_TRADE_BUTTON_CANCEL_TRADE,
  C2S_TRADE_BUTTON_OFFER_GOLD,
  C2S_TRADE_BUTTON_UNACCEPT_TRADE_OFFER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  chebyshevDist,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeChatMessage,
  encodeInteractWithEntity,
  encodePartyAction,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodePlayerRelationship,
  encodeRequestQuestLog,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeUseInventoryItem,
  hasClearLine,
  readLoadedCollisionGrid,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'
import {
  MultiClientBotDriver,
  ORACLE_TILES_DIR,
  killMonstersWithPartyFollower,
  loadOracleSave,
} from './multi-client-bot-driver.ts'

const DEFAULT_SEED = 12345
const SKILL_FIRE_BOLT = 36
const SKILL_FIRE_BALL = 47

function loadSave(filename: string): Uint8Array {
  return loadOracleSave(`k9/${filename}`)
}

// ============================================================================
// Scenario 1: `k9-mp-party-xp-loot-tp`
// ============================================================================
function recordPartyXpLootTp(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 4500,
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

  driver.stepFrames(4) // F6: both joined cleanly in Rogue Encampment
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Party Invite -> Accept (`C2S 0x5E` 0x06 -> 0x08 -> `S2C 0x8B/0x8D/0x5A`)
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p1Id))
  driver.stepFrames(4)

  // 2. Both walk out to Blood Moor (Area 2)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('party-xp-loot-tp: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('party-xp-loot-tp: Player 2 failed to enter Blood Moor')
  }
  const p1Blood = driver.observePlayer(1)
  driver.walkClientTo(2, p1Blood.x, p1Blood.y, { arrivalRadius: 6, maxFrames: 200 })

  // 3. Kill monsters together (shared proximity XP + ground loot pickup!)
  const p1XpBefore = driver.observeExp(1)
  const p2XpBefore = driver.observeExp(2)
  const { kills, groundItem } = killMonstersWithPartyFollower(driver, {
    areaId: 2,
    casterCid: 1,
    followerCid: 2,
    skillId: SKILL_FIRE_BALL,
    fallbackSkillId: SKILL_FIRE_BOLT,
    autoManaPotion: true,
    approachArrivalRadius: 6,
    approachMaxFrames: 140,
    verifyLosBeforeCast: true,
    targetKills: 4,
    requireGroundLoot: true,
    maxFrames: 1200,
  })
  const p1XpAfter = driver.observeExp(1)
  const p2XpAfter = driver.observeExp(2)
  if (p1XpAfter <= p1XpBefore || p2XpAfter <= p2XpBefore) {
    throw new Error(
      `party-xp-loot-tp: shared XP failed (p1 ${p1XpBefore}->${p1XpAfter}, p2 ${p2XpBefore}->${p2XpAfter})`,
    )
  }

  let pickedLoot = false
  const loot =
    groundItem ??
    driver.observeActiveUnits(2).groundItems.find((it) => it.levelId === 2) ??
    null
  if (loot !== null) {
    driver.walkClientTo(2, loot.x, loot.y, { arrivalRadius: 3, maxFrames: 150 })
    const beforeCount = driver.observeInventory(2).length
    const beforeGold = driver.observePlayer(2).gold
    driver.sendC2s(2, encodePickupGroundItem(loot.unitId, false))
    driver.stepFrames(10)
    pickedLoot =
      driver.observeInventory(2).length > beforeCount ||
      driver.observePlayer(2).gold > beforeGold ||
      !driver.observeActiveUnits(2).groundItems.some((it) => it.unitId === loot.unitId)
  }
  if (!pickedLoot) {
    throw new Error('party-xp-loot-tp: Player 2 failed to pick up ground loot in Blood Moor')
  }

  // 4. Player 1 casts Town Portal (`tbk` -> Obj 59) -> Player 2 enters Player 1's TP!
  const tbk = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'tbk')
  if (tbk === undefined) {
    throw new Error('party-xp-loot-tp: Player 1 missing Tome of Town Portal (tbk)')
  }
  const p1Pos = driver.observePlayer(1)
  driver.sendC2s(1, encodeUseInventoryItem(tbk.unitId, p1Pos.x, p1Pos.y))
  driver.stepFrames(15)
  const portal = driver
    .observeActiveUnits(2)
    .objects.find((o) => o.classId === 59 && o.levelId === 2)
  if (portal === undefined) {
    throw new Error('party-xp-loot-tp: Player 1 Town Portal (Obj 59) did not spawn in Blood Moor')
  }
  driver.walkClientTo(2, portal.x, portal.y, { arrivalRadius: 4, maxFrames: 160 })
  for (let attempt = 0; attempt < 5; attempt++) {
    if (driver.observePlayer(2).areaId === 1) break
    driver.sendC2s(2, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
    driver.stepFrames(10)
  }
  if (driver.observePlayer(2).areaId !== 1) {
    throw new Error(
      `party-xp-loot-tp: Player 2 failed to enter Player 1's Town Portal (area=${driver.observePlayer(2).areaId})`,
    )
  }

  // 5. Player 2 leaves party (`C2S 0x5E` 0x09 -> disbands party `S2C 0x8D 0xFFFF`)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_LEAVE, p2Id))
  driver.stepFrames(12)

  console.log(
    `[k9-mp-party-xp-loot-tp] kills=${kills} p1Xp=+${p1XpAfter - p1XpBefore} p2Xp=+${p2XpAfter - p2XpBefore} loot=${loot?.code ?? 'none'} p2Area=${driver.observePlayer(2).areaId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-party-xp-loot-tp',
    'K9-13 2-client party invite/accept/leave, shared proximity XP, ground loot pickup, and cross-player Town Portal entry (#2107)',
  )
}

// ============================================================================
// Scenario 2: `k9-mp-trade-window`
// ============================================================================
function recordTradeWindow(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 2000,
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

  driver.stepFrames(4) // F6
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // Walk Player 1 adjacent to Player 2 in Rogue Encampment
  const p2Init = driver.observePlayer(2)
  driver.walkClientTo(1, p2Init.x, p2Init.y, { arrivalRadius: 3, maxFrames: 120 })
  driver.stepFrames(4)

  const p1GoldStart = driver.observePlayer(1).gold
  const p2GoldStart = driver.observePlayer(2).gold
  const p1Rune = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'r01')
  const p2Rune = driver.observeInventory(2).find((it) => it.isInventory && it.code === 'r02')
  if (p1Rune === undefined || p2Rune === undefined) {
    throw new Error(
      `trade-window: missing starting runes (p1 r01=${String(p1Rune?.unitId)}, p2 r02=${String(p2Rune?.unitId)})`,
    )
  }

  // Round 1: Open -> Place r01 + Offer 500g -> Cancel (verify full rollback!)
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, p2Id))
  driver.stepFrames(12)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
  driver.stepFrames(6)

  driver.sendC2s(1, encodePickupInventoryToCursor(p1Rune.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sPlaceCursorInBuffer(p1Rune.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(4)

  // Cancel trade -> rollback
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_CANCEL_TRADE))
  driver.stepFrames(10)

  const p1AfterCancel = driver.observePlayer(1)
  const p1RuneAfterCancel = driver.observeInventory(1).find((it) => it.isInventory && it.code === 'r01')
  if (p1AfterCancel.gold !== p1GoldStart || p1RuneAfterCancel === undefined) {
    throw new Error(
      `trade-window: cancel rollback failed (gold=${p1AfterCancel.gold} vs ${p1GoldStart}, r01=${String(p1RuneAfterCancel?.unitId)})`,
    )
  }

  // Wait > 5000ms (135 frames @ 40ms = 5400ms) for `0x6FC90D90` 0x1388ms trade cooldown!
  driver.stepFrames(135)

  // Round 2: Re-open -> Both place runes + offer gold -> Uncheck test -> Both accept -> Atomic swap!
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, p2Id))
  driver.stepFrames(12)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
  driver.stepFrames(6)

  driver.sendC2s(1, encodePickupInventoryToCursor(p1RuneAfterCancel.unitId))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sPlaceCursorInBuffer(p1RuneAfterCancel.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 500))
  driver.stepFrames(4)

  const p2RuneNow = driver.observeInventory(2).find((it) => it.isInventory && it.code === 'r02')!
  driver.sendC2s(2, encodePickupInventoryToCursor(p2RuneNow.unitId))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sPlaceCursorInBuffer(p2RuneNow.unitId, 0, 0, C2S_INV_PAGE_TRADE))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, 200))
  driver.stepFrames(4)

  // P1 clicks green accept (0x04) -> P1 unchecks (0x07) -> P1 re-accepts (0x04) -> P2 accepts (0x04)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_UNACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
  driver.stepFrames(12)

  const p1GoldEnd = driver.observePlayer(1).gold
  const p2GoldEnd = driver.observePlayer(2).gold
  const p1HasR02 = driver.observeInventory(1).some((it) => it.isInventory && it.code === 'r02')
  const p2HasR01 = driver.observeInventory(2).some((it) => it.isInventory && it.code === 'r01')
  if (
    !p1HasR02 ||
    !p2HasR01 ||
    p1GoldEnd !== p1GoldStart - 500 + 200 ||
    p2GoldEnd !== p2GoldStart - 200 + 500
  ) {
    throw new Error(
      `trade-window: atomic swap failed (p1HasR02=${p1HasR02}, p2HasR01=${p2HasR01}, p1Gold=${p1GoldEnd}, p2Gold=${p2GoldEnd}, p1Id=${p1Id}, p2Id=${p2Id})`,
    )
  }

  console.log(
    `[k9-mp-trade-window] swapped r01<->r02 p1Gold=${p1GoldStart}->${p1GoldEnd} p2Gold=${p2GoldStart}->${p2GoldEnd} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-trade-window',
    'K9-13 2-client trade handshake, item/gold offer, cancel rollback, uncheck, and completed atomic swap (#2107)',
  )
}

// ============================================================================
// Scenario 3: `k9-mp-hostile-pvp-ear`
// ============================================================================
function recordHostilePvpEar(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const sorcBytes = loadSave('k9-mp-sorc-host.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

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

  driver.stepFrames(4) // F6
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Test Mute (btn 2), Squelch (btn 3), then declare Hostility (btn 4) in Act 1 Town!
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_MUTE, 1, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_MUTE, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_SQUELCH, 1, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_SQUELCH, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(6)

  // 2. Both walk out to Blood Moor (Area 2)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('hostile-pvp-ear: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('hostile-pvp-ear: Player 2 failed to enter Blood Moor')
  }

  // Bring Player 2 within clear Fire Ball line-of-sight (~6 subtiles) of Player 1
  const p1Out = driver.observePlayer(1)
  driver.walkClientTo(2, p1Out.x, p1Out.y, {
    arrivalRadius: 6,
    maxFrames: 200,
    stopWhen: () => {
      const p1 = driver.observePlayer(1)
      const p2 = driver.observePlayer(2)
      const g = readLoadedCollisionGrid(driver.view(1))
      return (
        chebyshevDist(p1.x, p1.y, p2.x, p2.y) <= 7 &&
        chebyshevDist(p1.x, p1.y, p2.x, p2.y) >= 2 &&
        hasClearLine(g, p1.x, p1.y, p2.x, p2.y, MISSILE_LOS_COLLIDE_MASK_113C)
      )
    },
  })

  // Record Player 2 HP, gold, XP before PvP
  const p2HpStart = driver.observePlayer(2).hp
  const p2GoldStart = driver.observePlayer(2).gold
  const p2XpStart = driver.observeExp(2)

  // 3. Player 1 casts Fire Ball (#47) at Player 2 until Player 2 dies!
  driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
  let casts = 0
  let sawIntermediateHit = false
  for (let i = 0; i < 20; i++) {
    const p2Now = driver.observePlayer(2)
    if (p2Now.hp <= 0 || p2Now.animMode === 0 || p2Now.animMode === 17) break
    if (p2Now.hp < p2HpStart && p2Now.hp > 0) sawIntermediateHit = true
    driver.sendC2s(1, encodeRightSkillOnLocation(p2Now.x, p2Now.y))
    casts++
    driver.stepFrames(14)
  }
  driver.stepFrames(15)

  const p2Dead = driver.observePlayer(2)
  const p2XpAfterPk = driver.observeExp(2)
  const p2GoldAfterPk = driver.observePlayer(2).gold
  const groundAfterPk = driver.observeActiveUnits(1).groundItems.filter((it) => it.levelId === 2)
  const earItem = groundAfterPk.find((it) => it.code === 'ear')
  const goldPile = groundAfterPk.find((it) => it.code === 'gld')

  if (p2Dead.hp > 0 && p2Dead.animMode !== 0 && p2Dead.animMode !== 17) {
    throw new Error(
      `hostile-pvp-ear: Player 2 did not die after ${casts} Fire Balls (hp=${p2Dead.hp}, mode=${p2Dead.animMode})`,
    )
  }
  if (earItem === undefined) {
    throw new Error(
      `hostile-pvp-ear: missing ear drop after PvP kill (ground=[${groundAfterPk.map((g) => g.code).join(',')}])`,
    )
  }
  if (p2XpAfterPk !== p2XpStart) {
    throw new Error(
      `hostile-pvp-ear: Player 2 lost XP on PK (${p2XpStart} -> ${p2XpAfterPk}); expected 0 XP loss`,
    )
  }
  if (p2GoldAfterPk >= p2GoldStart || goldPile === undefined) {
    throw new Error(
      `hostile-pvp-ear: missing PvP gold drop (gold ${p2GoldStart}->${p2GoldAfterPk}, goldPile=${String(goldPile?.unitId)})`,
    )
  }

  // Wait for death animation (`PLRMODE_DEATH = 0`) to finish transitioning to `PLRMODE_DEAD = 0x11`
  // before sending `C2S 0x41` (`0x6FCF14B0` requires `dwAnimMode === 0x11`).
  for (let w = 0; w < 60 && driver.observePlayer(2).animMode !== 0x11; w++) {
    driver.stepFrame()
  }

  // 4. Player 2 respawns in town (`C2S 0x41`)
  driver.sendC2s(2, encodeResurrectPlayer())
  driver.stepFrames(16)

  const p2Respawned = driver.observePlayer(2)
  if (p2Respawned.areaId !== 1 || p2Respawned.hp <= 0) {
    throw new Error(
      `hostile-pvp-ear: Player 2 respawn failed (area=${p2Respawned.areaId}, hp=${p2Respawned.hp})`,
    )
  }

  console.log(
    `[k9-mp-hostile-pvp-ear] casts=${casts} intermediateHit=${sawIntermediateHit} earId=${earItem.unitId} gold=${p2GoldStart}->${p2GoldAfterPk} xpDelta=${p2XpAfterPk - p2XpStart} respawnArea=${p2Respawned.areaId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-hostile-pvp-ear',
    'K9-13 2-client mute/squelch/hostility declaration, 17% PvP combat, ear + PvP gold drop, zero XP loss on PK, and C2S 0x41 respawn (#2107)',
  )
}

// ============================================================================
// Scenario 4: `k9-mp-chat-whisper-quest-share`
// ============================================================================
function recordChatWhisperQuestShare(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const hostBytes = loadSave('k9-mp-sorc-a1q2done.d2s')
  const palBytes = loadSave('k9-mp-pal-guest.d2s')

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
        charName: 'MpHost',
        charClass: 1,
        areaId: 1,
        saveName: 'k9-mp-sorc-a1q2done.d2s',
        d2sBytes: hostBytes,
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

  driver.stepFrames(4) // F6
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Public chat + Whisper + Unknown-target whisper (`C2S 0x15` -> `S2C 0x26` / `0x5A`)
  driver.sendC2s(1, encodeChatMessage('den run'))
  driver.stepFrames(4)
  driver.sendC2s(2, encodeChatMessage('omw', 'MpHost'))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeChatMessage('ping', 'GhostPlayer'))
  driver.stepFrames(4)

  // 2. Party up (`C2S 0x5E` 0x06 -> 0x08)
  driver.sendC2s(1, encodePartyAction(C2S_PARTY_ACTION_INVITE, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, p1Id))
  driver.stepFrames(4)

  // 3. Both enter Blood Moor (2) -> Both enter Den of Evil (8)
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('chat-whisper-quest-share: Player 1 failed to enter Blood Moor')
  }
  if (!driver.walkClientThroughWarp(1, 8, 900)) {
    throw new Error('chat-whisper-quest-share: Player 1 failed to enter Den of Evil (area 8)')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('chat-whisper-quest-share: Player 2 failed to enter Blood Moor')
  }
  if (!driver.walkClientThroughWarp(2, 8, 900)) {
    throw new Error('chat-whisper-quest-share: Player 2 failed to enter Den of Evil (area 8)')
  }

  const p1Q1Before = driver.observeQuestWord(1, 1)
  const p2Q1Before = driver.observeQuestWord(2, 1)

  // 4. Clear Den of Evil together!
  const { kills } = killMonstersWithPartyFollower(driver, {
    areaId: 8,
    casterCid: 1,
    followerCid: 2,
    skillId: SKILL_FIRE_BALL,
    fallbackSkillId: SKILL_FIRE_BOLT,
    autoManaPotion: true,
    approachArrivalRadius: 6,
    approachMaxFrames: 140,
    verifyLosBeforeCast: true,
    targetKills: 999,
    clearAll: true,
    keepFollowerClose: false,
    stopWhen: () =>
      (driver.observeQuestWord(1, 1) & 0x0002) !== 0 &&
      (driver.observeQuestWord(2, 1) & 0x0002) !== 0,
    maxFrames: 4500,
  })
  driver.stepFrames(20)

  // Request quest logs on both players so S2C 0x28 explicitly records final shared quest state!
  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(10)

  const p1Q1After = driver.observeQuestWord(1, 1)
  const p2Q1After = driver.observeQuestWord(2, 1)
  if ((p1Q1After & 0x0002) === 0 || (p2Q1After & 0x0002) === 0) {
    throw new Error(
      `chat-whisper-quest-share: Den of Evil shared completion did not set bit 0x0002 on both players ` +
        `(kills=${kills}, p1Q1=0x${p1Q1Before.toString(16)}->0x${p1Q1After.toString(16)}, ` +
        `p2Q1=0x${p2Q1Before.toString(16)}->0x${p2Q1After.toString(16)})`,
    )
  }

  console.log(
    `[k9-mp-chat-whisper-quest-share] kills=${kills} p1Q1=0x${p1Q1Before.toString(16)}->0x${p1Q1After.toString(16)} p2Q1=0x${p2Q1Before.toString(16)}->0x${p2Q1After.toString(16)} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'k9-mp-chat-whisper-quest-share',
    'K9-13 2-client public chat/whisper, A1Q2 creator-completed lockout (S2C 0x5E), and shared A1Q1 Den of Evil quest completion (#2107)',
  )
}

interface ScenarioEntry {
  readonly key: 'party' | 'trade' | 'hostile' | 'chat'
  readonly name: string
  readonly record: (resolver: LocalAreaBootstrapResolver) => PlayRecordingBundle113c
}

const SCENARIOS: readonly ScenarioEntry[] = [
  { key: 'party', name: 'k9-mp-party-xp-loot-tp', record: recordPartyXpLootTp },
  { key: 'trade', name: 'k9-mp-trade-window', record: recordTradeWindow },
  { key: 'hostile', name: 'k9-mp-hostile-pvp-ear', record: recordHostilePvpEar },
  { key: 'chat', name: 'k9-mp-chat-whisper-quest-share', record: recordChatWhisperQuestShare },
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

  const selected = only === null ? SCENARIOS : SCENARIOS.filter((s) => s.key === only)
  if (selected.length === 0) {
    throw new Error(`Unknown --only=${String(only)} (expected party|trade|hostile|chat)`)
  }

  const mapService = await loadMapServiceFromDir(ORACLE_TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const work = mkdtempSync(join(tmpdir(), 'record-k9-mp-'))
  try {
    for (const sc of selected) {
      console.log(`\n=== Recording ${sc.name} ===`)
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
              issue: 2107,
              cellId: sc.name,
              group: 'K9-MP',
              frozenAt: 'k9-issue-2107',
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
