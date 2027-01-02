#!/usr/bin/env npx tsx
/**
 * `#2101` (`[K9-7]`) — Deterministic Bot Recording Harness for the 7 Single-Player Core Gameplay
 * & Economy Play Recordings (`group: 'K9-CORE'`, shard `k9-core`):
 *
 * 1. `k9-core-death-corpse` (`k9-core-death-corpse.d2s`, Lv1 Sorc with 5 equipped items):
 *    Exits `L1` to `L2` Blood Moor, dies to a hostile monster (`PLRMODE_DEAD 0x11`, corpse drops
 *    with all 5 equipped items), respawns in `L1` via `C2S 0x41`, walks back to `L2`, and
 *    recovers the corpse via `C2S 0x13` restoring all 5 equipped items.
 * 2. `k9-core-merc-a2-lifecycle` (`k9-core-merc-a2.d2s`, Act 2 `L40` Lv15 Sorc):
 *    Hires an Act 2 aura mercenary (`338:act2hire`) at Greiz (`198`) via `C2S 0x38(3)` + `0x36`,
 *    exercises `C2S 0x61` equip/swap/unequip (`cap`/`hlm`, `qui`, `spr`/`vou`), enters field
 *    combat (`L42` Dry Hills) exercising `C2S 0x47` (`MercMoveToCoord`), `C2S 0x46`
 *    (`MercMoveToUnit`), merc aura activation, merc XP (`S2C 0xA1`/`0xA2`), and `C2S 0x26`
 *    shift-heal merc, then strips merc gear, enters `L111` Frigid Highlands so merc dies, returns
 *    to `L40` Greiz (`S2C 0x9B`), and revives merc via `C2S 0x62`.
 * 3. `k9-core-merc-a1-a3-hire` (`k9-core-merc-a1-a3.d2s`, `L1` Lv40 Sorc, WPs `[1, 40, 75]`):
 *    Hires an Act 1 Rogue (`271`) at Kashya (`150`) via `C2S 0x38(3)` + `0x36`, takes waypoint to
 *    `L75` Kurast Docks (`C2S 0x48` after Act transition), and hires an Act 3 Iron Wolf (`359`) at
 *    Asheara (`252`) via `C2S 0x38(3)` + `0x36`.
 * 4. `k9-core-merc-a5-and-reload` (`k9-core-merc-a5-prehired.d2s`, Act 5 `L109` Lv40 Paladin):
 *    Verifies `#2091` pre-hired equipped Rogue reload (`S2C 0x81`, `0x9E/0x9F/0xA0`, `0x9D` merc
 *    items `cap, qui, sbw`), exercises `C2S 0x61` unequip/re-equip on the reloaded merc, then
 *    hires an Act 5 Barbarian (`560`/`561`) at Qual-Kehk (`515`) via `C2S 0x38(3)` + `0x36` and
 *    equips `cap, qui, lsd` via `C2S 0x61`.
 * 5. `k9-core-socket-runeword-cube` (`k9-core-socket-cube.d2s`, `L1` Lv40 Sorc):
 *    Sockets `r07` (Tal) + `r05` (Eth) into 2-socket `qui` via `C2S 0x28` forming **Stealth**
 *    runeword, buys `ibk`, `tbk`, and `3× mp1` from Akara (`148`) via `C2S 0x38(1)` + `0x32`,
 *    inserts scrolls into tomes via `C2S 0x29`, exercises `C2S 0x20` + `0x4C` (cancel identify
 *    cursor) + `0x20` + `0x27` (identify unid `rin`), runs 5 non-quest Horadric Cube recipes
 *    (`C2S 0x4F 0x18`: gem upgrade `3× gcv -> gfv`, rune upgrade `3× r01 -> r02`, rejuv
 *    `3× hp1 + 3× mp1 + gcb -> rvs`, Caster Amulet craft `amu + jew + r08 + gpv`, and body armor
 *    socketing `qui + r07 + r10 + gpy`), and sockets `gcr` gem via `C2S 0x28`.
 * 6. `k9-core-economy-belt-gold` (`k9-core-economy-belt-gold.d2s`, `L1` Lv40 Paladin):
 *    Exercises belt ops (`C2S 0x63`, `0x24`, `0x23`, `0x25`), container swap (`C2S 0x1F`), stack
 *    merge (`C2S 0x21`), 2H/dual weapon swaps (`C2S 0x1E`, `0x1B`), Charsi (`154`) single-item &
 *    repair-all (`C2S 0x35`), Gheed (`147`) gamble + identify gambled item (`C2S 0x38(2)`, `0x32`,
 *    `0x37`), Stash (`Obj 267`) deposit/withdraw gold (`C2S 0x4F 0x14/0x13/0x12`), and drop/pickup
 *    gold (`C2S 0x50` + `0x16`).
 * 7. `k9-core-stats-walk-shift-misc` (`k9-core-stats-misc.d2s`, `L1` Lv5 Sorc):
 *    Exercises `C2S 0x3A` single + batch stat spend, `0x51` skill hotkeys, `0x14`/`0x15` chat,
 *    `0x3F` voice phrases, `0x4D` clear NPC intro, `0x58` quest intro seen, `0x0B` noop, `0x12`
 *    clear gfx state, `0x3E` quest scroll `bkd` (`S2C 0x50`), `0x3D` sync object collision, `0x4B`
 *    unit refresh, `0x54`/`0x01`/`0x02`/`0x53` walk & run/walk toggles, and `L2` Blood Moor Shift
 *    stand-still & repeat skill casts (`0x07`, `0x0A`, `0x0E`, `0x11`).
 *
 * Usage:
 *   ORACLE_PREFIX='' npx tsx tools/oracle/record-k9-core-gameplay.ts \
 *     [--only death|merc-a2|merc-a1-a3|merc-a5|socket-cube|economy|stats-misc] \
 *     [--no-oracle] [--allow-diverged]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  getDefault113cItemDataTables,
  type ItemData,
  type LocalAreaBootstrapResolver,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_MERC_BODY_LOC_AUTO,
  C2S_MERC_BODY_LOC_HEAD,
  C2S_MERC_BODY_LOC_TORSO,
  C2S_MERC_BODY_LOC_WEAPON,
  C2S_NPC_MENU_GAMBLE,
  C2S_NPC_MENU_HIRE,
  C2S_NPC_MENU_TRADE,
  C2S_TRADE_BUTTON_CLOSE_CUBE,
  C2S_TRADE_BUTTON_CLOSE_STASH,
  C2S_TRADE_BUTTON_DEPOSIT_GOLD,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_TRADE_BUTTON_WITHDRAW_GOLD,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  bucketKey,
  chebyshevDist,
  distSq,
  encodeAddStatPoint,
  encodeC2sClearPlayerIntro,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeChatMessage,
  encodeClearGfxState0C,
  encodeClearNpcIntroFlag,
  encodeDropCursorItem,
  encodeDropPlayerGold,
  encodeEquipTwoHandOrDual,
  encodeHireMercenary,
  encodeIdentifyGambledItem,
  encodeIdentifyItem,
  encodeIdentifyOrUseCursorItem,
  encodeInsertScrollIntoTome,
  encodeInteractWithEntity,
  encodeMarkQuestIntroSeen,
  encodeMercItemAction,
  encodeMercMoveToCoord,
  encodeMercMoveToUnit,
  encodeMercRevive,
  encodeMergeStackableItems,
  encodeNoop1Byte,
  encodeNpcBuyItem,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcRepairAll,
  encodeNpcRepairItem,
  encodeOverheadChat,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodePlaceCursorItemIntoBelt,
  encodePlayVoicePhrase,
  encodeRemoveBeltItemToCursor,
  encodeRepeatShiftLeftSkillOnUnit,
  encodeRepeatShiftRightSkillOnUnit,
  encodeRequestUnitRefresh,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeSetSkillHotkey,
  encodeShiftLeftSkillOnUnit,
  encodeShiftMoveInventoryItemToBelt,
  encodeShiftRightSkillOnUnit,
  encodeSocketItem,
  encodeSwapCursorItemWithBeltItem,
  encodeSwapCursorWithContainerItem,
  encodeSwapTwoHandedOrDualWeapon,
  encodeSyncObjectCollision,
  encodeTurnOffRunToWalk,
  encodeTurnOnWalkToRun,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  encodeUseQuestScrollItem,
  encodeWalkToLocation,
  encodeWalkToUnit,
  findPath,
  readActiveUnits,
  readActLevels,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readPlayerInventoryItems,
  type ObservedInventoryItem,
  type ObservedMonster,
  type ObservedPoint,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const DEFAULT_SEED = 12345

const NPC_GHEED = 147
const NPC_AKARA = 148
const NPC_KASHYA = 150
const NPC_CHARSI = 154
const NPC_GREIZ = 198
const NPC_ASHEARA = 252
const NPC_QUAL_KEHK = 515

const OBJ_STASH = 267
const PLRMODE_DEAD = 17

const INV_COLS = 10
const INV_ROWS = 4

interface WireEventTracker {
  readonly hireList: Array<{ readonly nameId: number; readonly seed: number }>
  readonly assignedMercs: Array<{
    readonly mercId: number
    readonly classId: number
    readonly nameId: number
    readonly seed: number
  }>
  readonly mercStatEvents: number
  readonly mercExpEvents: number
  readonly mercExpTotal: number
  readonly mercLevelEvents: Array<{ readonly mercId: number; readonly level: number }>
  readonly stateSets: Array<{ readonly unitType: number; readonly unitId: number; readonly state: number }>
  readonly mercReviveCosts: Array<{ readonly nameId: number; readonly cost: number }>
  readonly corpseAssigns: Array<{ readonly assign: number; readonly ownerId: number; readonly corpseId: number }>
  readonly storeItems: Map<number, ItemData>
  readonly ownedItemEvents: Array<{ readonly action: string | number; readonly item: ItemData }>
  resetHireList(): void
  resetStoreItems(): void
}

function attachWireTracker(driver: BotDriver): WireEventTracker {
  const hireList: Array<{ readonly nameId: number; readonly seed: number }> = []
  const assignedMercs: Array<{
    readonly mercId: number
    readonly classId: number
    readonly nameId: number
    readonly seed: number
  }> = []
  let mercStatEvents = 0
  let mercExpEvents = 0
  let mercExpTotal = 0
  const mercLevelEvents: Array<{ readonly mercId: number; readonly level: number }> = []
  const stateSets: Array<{ readonly unitType: number; readonly unitId: number; readonly state: number }> = []
  const mercReviveCosts: Array<{ readonly nameId: number; readonly cost: number }> = []
  const corpseAssigns: Array<{ readonly assign: number; readonly ownerId: number; readonly corpseId: number }> = []
  const storeItems = new Map<number, ItemData>()
  const ownedItemEvents: Array<{ readonly action: string | number; readonly item: ItemData }> = []

  driver.adapter.onEvent((ev: ServerEvent) => {
    if (ev.type === 'Merc') {
      if (ev.kind === 'hireList') {
        if (ev.nameId === undefined) {
          hireList.length = 0
        } else {
          hireList.push({ nameId: ev.nameId, seed: ev.value ?? 0 })
        }
      } else if (ev.kind === 'assign' && ev.isSummonAction !== true) {
        assignedMercs.push({
          mercId: ev.mercId ?? 0,
          classId: ev.classId ?? 0,
          nameId: ev.nameId ?? 0,
          seed: ev.seed ?? ev.value ?? 0,
        })
      } else if (ev.kind === 'stat') {
        mercStatEvents++
        if (ev.stat === 12 && ev.mercId !== undefined && ev.value !== undefined) {
          mercLevelEvents.push({ mercId: ev.mercId, level: ev.value })
        }
        if (ev.nameId !== undefined && ev.stat === undefined && ev.mercId === undefined) {
          mercReviveCosts.push({ nameId: ev.nameId, cost: ev.value ?? 0 })
        }
      } else if (ev.kind === 'exp') {
        mercExpEvents++
        mercExpTotal += ev.value ?? 0
      }
    } else if (ev.type === 'StateSet') {
      const rawUt = ev.unit.unitType
      const ut =
        typeof rawUt === 'number'
          ? rawUt
          : rawUt === 'player'
            ? 0
            : rawUt === 'monster'
              ? 1
              : -1
      if (ev.states && ev.states.length > 0) {
        for (const s of ev.states) {
          stateSets.push({ unitType: ut, unitId: ev.unit.id, state: s.state })
        }
      } else {
        stateSets.push({ unitType: ut, unitId: ev.unit.id, state: ev.state })
      }
    } else if (ev.type === 'CorpseAssign') {
      corpseAssigns.push({ assign: ev.assign, ownerId: ev.ownerId, corpseId: ev.corpseId })
    } else if (ev.type === 'ItemEvent') {
      if (ev.action === 0x0b) {
        storeItems.set(ev.itemId, ev.item)
      } else {
        ownedItemEvents.push({ action: ev.action, item: ev.item })
      }
    }
  })

  return {
    hireList,
    assignedMercs,
    get mercStatEvents() {
      return mercStatEvents
    },
    get mercExpEvents() {
      return mercExpEvents
    },
    get mercExpTotal() {
      return mercExpTotal
    },
    mercLevelEvents,
    stateSets,
    mercReviveCosts,
    corpseAssigns,
    storeItems,
    ownedItemEvents,
    resetHireList() {
      hireList.length = 0
    },
    resetStoreItems() {
      storeItems.clear()
    },
  }
}

function findFreeInventoryCell(
  driver: BotDriver,
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  const tables = getDefault113cItemDataTables()
  const occupied: boolean[][] = Array.from({ length: INV_ROWS }, () => Array(INV_COLS).fill(false))
  for (const it of readPlayerInventoryItems(driver.adapter)) {
    if (!it.isInventory) continue
    const meta = tables.getItemBaseMeta(it.code.trim())
    const w = meta?.invWidth ?? 1
    const h = meta?.invHeight ?? 1
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const gx = it.gridX + dx
        const gy = it.gridY + dy
        if (gx >= 0 && gx < INV_COLS && gy >= 0 && gy < INV_ROWS) {
          occupied[gy]![gx] = true
        }
      }
    }
  }
  for (let gx = 0; gx <= INV_COLS - width; gx++) {
    for (let gy = 0; gy <= INV_ROWS - height; gy++) {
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
  throw new Error(`No free ${width}x${height} inventory slot available`)
}

function placeCursorIntoInventory(driver: BotDriver, codeHint?: string): void {
  const tables = getDefault113cItemDataTables()
  const cursor = readPlayerInventoryItems(driver.adapter).find((it) => it.isCursor)
  if (cursor === undefined) {
    throw new Error(`Expected cursor item (${codeHint ?? 'any'}) to place into inventory`)
  }
  const meta = tables.getItemBaseMeta(cursor.code.trim())
  const cell = findFreeInventoryCell(driver, meta?.invWidth ?? 1, meta?.invHeight ?? 1)
  driver.sendC2S(encodeC2sPlaceCursorInBuffer(cursor.unitId, cell.x, cell.y, C2S_INV_PAGE_INVENTORY))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)
  if (driver.observePlayer().cursorItemUnitId !== 0) {
    throw new Error(`Failed to place cursor item ${cursor.code} (${cursor.unitId}) at (${cell.x},${cell.y})`)
  }
}

function pickupInvToCursor(driver: BotDriver, itemUnitId: number): void {
  driver.sendC2S(encodePickupInventoryToCursor(itemUnitId))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === itemUnitId)
  if (driver.observePlayer().cursorItemUnitId !== itemUnitId) {
    throw new Error(
      `Expected item ${itemUnitId} on cursor after C2S 0x19, got ${driver.observePlayer().cursorItemUnitId}`,
    )
  }
}

function transmuteUnitIdsInCube(
  driver: BotDriver,
  ingredientUnitIds: readonly number[],
): readonly ObservedInventoryItem[] {
  const box = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && it.code.trim() === 'box',
  )
  if (box === undefined) throw new Error('Horadric Cube (box) not found in inventory')
  for (const uid of ingredientUnitIds) {
    pickupInvToCursor(driver, uid)
    driver.sendC2S(encodeC2sPlaceCursorInContainer(uid, box.unitId))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)
    if (driver.observePlayer().cursorItemUnitId !== 0) {
      throw new Error(`Failed to place item ${uid} into Horadric Cube ${box.unitId}`)
    }
  }
  const plr = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(box.unitId, plr.x, plr.y))
  driver.stepFrames(3)
  driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE))
  driver.stepFrames(6)

  // Extract all output items from invPage=3 (Cube) back to inventory WHILE Cube is still open!
  const outputs: ObservedInventoryItem[] = []
  const cubeItems = readPlayerInventoryItems(driver.adapter).filter((it) => it.invPage === C2S_INV_PAGE_CUBE)
  for (const outIt of cubeItems) {
    driver.sendC2S(encodePickupInventoryToCursor(outIt.unitId))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === outIt.unitId)
    if (driver.observePlayer().cursorItemUnitId !== outIt.unitId) {
      throw new Error(`Failed to pick cube output ${outIt.code} (${outIt.unitId}) while Cube open`)
    }
    placeCursorIntoInventory(driver, outIt.code.trim())
    const extracted = readPlayerInventoryItems(driver.adapter).find((it) => it.unitId === outIt.unitId)
    if (extracted !== undefined) outputs.push(extracted)
  }

  // Close Cube LAST (C6 ordering).
  driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_CUBE))
  driver.stepFrames(3)
  return outputs
}

function walkToNpcAndOpen(driver: BotDriver, npcClassId: number): ObservedMonster {
  const levelId = driver.currentAreaId
  const findNpc = (): ObservedMonster | undefined =>
    readActiveUnits(driver.adapter).npcs.find((n) => n.classId === npcClassId && n.levelId === levelId)

  let npc = findNpc()
  if (npc === undefined) {
    const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
    for (const r of rooms) {
      const cx = r.subX + (r.subW >> 1)
      const cy = r.subY + (r.subH >> 1)
      driver.walkTo(cx, cy, {
        arrivalRadius: 6,
        maxFrames: 240,
        stopWhen: () => findNpc() !== undefined,
      })
      npc = findNpc()
      if (npc !== undefined) break
    }
  }
  if (npc === undefined) {
    const loaded = readActiveUnits(driver.adapter)
      .npcs.filter((n) => n.levelId === levelId)
      .map((n) => `${n.classId}@${n.x},${n.y}`)
      .join(' ')
    throw new Error(`NPC class ${npcClassId} not found in L${levelId} (loaded=[${loaded}])`)
  }
  for (let pass = 0; pass < 3; pass++) {
    const curNpc = findNpc() ?? npc
    const p = driver.observePlayer()
    if (chebyshevDist(p.x, p.y, curNpc.x, curNpc.y) <= 3) break
    driver.walkTo(curNpc.x, curNpc.y, { arrivalRadius: 2, maxFrames: 240 })
  }
  const refreshed = findNpc() ?? npc
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, refreshed.unitId))
  driver.stepFrames(2)
  driver.sendC2S(encodeNpcInit(refreshed.unitId))
  driver.stepFrames(3)
  return refreshed
}

function closeNpcDialog(driver: BotDriver, npcUnitId: number): void {
  driver.sendC2S(encodeNpcCancel(npcUnitId))
  driver.stepFrames(3)
}

function walkToLevelCenter(driver: BotDriver, targetLevelId: number, maxFrames = 600): boolean {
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
          } else if ((mask & 0x1c09) === 0) {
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

function findNearestHostileInLevel(driver: BotDriver, levelId: number): ObservedMonster | undefined {
  const plr = driver.observePlayer()
  return readActiveUnits(driver.adapter)
    .monsters.filter(
      (m) => m.levelId === levelId && m.isHostile && m.isKillable && !m.isDead && m.hp > 0,
    )
    .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)[0]
}

function exploreUntilHostile(driver: BotDriver, levelId: number, maxFrames = 400): ObservedMonster | undefined {
  let mon = findNearestHostileInLevel(driver, levelId)
  if (mon !== undefined) return mon
  const rooms = readGeneratedLevelRooms(driver.adapter, levelId)
  const plr0 = driver.observePlayer()
  const sorted = [...rooms].sort(
    (a, b) =>
      distSq(plr0.x, plr0.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
      distSq(plr0.x, plr0.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
  )
  const endFrame = Math.min(driver.maxFrames - 8, driver.frame + maxFrames)
  for (const r of sorted) {
    if (driver.frame >= endFrame) break
    driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
      arrivalRadius: 5,
      maxFrames: 120,
      allowedLevelIds: new Set<number>([levelId]),
      stopWhen: () => findNearestHostileInLevel(driver, levelId) !== undefined,
    })
    mon = findNearestHostileInLevel(driver, levelId)
    if (mon !== undefined) return mon
  }
  return findNearestHostileInLevel(driver, levelId)
}

function waitWaypointCooldown(driver: BotDriver): void {
  const rem = driver.observePlayer().waypointCooldownRemainingMs
  if (rem > 0) {
    const waitFrames = Math.ceil(rem / 40) + 4
    driver.stepFrames(waitFrames, () => driver.observePlayer().waypointCooldownRemainingMs === 0)
  }
}

function takeWaypointTo(driver: BotDriver, destLevelId: number): void {
  waitWaypointCooldown(driver)
  const ok = driver.useWaypoint(destLevelId, { maxFrames: 360 })
  if (!ok || driver.currentAreaId !== destLevelId) {
    throw new Error(`Failed to take waypoint to L${destLevelId} (now in L${driver.currentAreaId})`)
  }
  driver.stepFrames(4)
}

// ---------------------------------------------------------------------------
// 1. k9-core-death-corpse
// ---------------------------------------------------------------------------
function recordDeathCorpse(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-death-corpse.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 3600,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  const initialEquipped = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isEquipped)
    .map((it) => `${it.code.trim()}@${it.bodyLoc}`)
    .sort()
  if (initialEquipped.length < 5) {
    throw new Error(`Expected >=5 equipped items on death-corpse save, got [${initialEquipped.join(', ')}]`)
  }

  // Exit L1 Rogue Encampment -> L2 Blood Moor.
  if (!walkToLevelCenter(driver, 2, 500)) {
    throw new Error(`Failed to walk from L1 to L2 Blood Moor (now in L${driver.currentAreaId})`)
  }
  const mon = exploreUntilHostile(driver, 2, 500)
  if (mon === undefined) {
    throw new Error('No hostile monster found in L2 Blood Moor for death-corpse scenario')
  }

  // Walk directly next to the hostile monster and let it kill the Lv1 Sorceress.
  let deathPos: ObservedPoint = { x: mon.x, y: mon.y }
  for (let attempt = 0; attempt < 80; attempt++) {
    const p = driver.observePlayer()
    if (p.hp <= 0 || p.animMode === PLRMODE_DEAD) break
    const liveMon = findNearestHostileInLevel(driver, 2)
    if (liveMon === undefined) break
    if (chebyshevDist(p.x, p.y, liveMon.x, liveMon.y) > 2) {
      driver.walkTo(liveMon.x, liveMon.y, {
        arrivalRadius: 1,
        maxFrames: 60,
        allowedLevelIds: new Set([2]),
        stopWhen: () => {
          const cur = driver.observePlayer()
          return cur.hp <= 0 || cur.animMode === PLRMODE_DEAD
        },
      })
    } else {
      driver.stepFrames(40, () => {
        const cur = driver.observePlayer()
        return cur.hp <= 0 || cur.animMode === PLRMODE_DEAD
      })
    }
    const pAfter = driver.observePlayer()
    deathPos = { x: pAfter.x, y: pAfter.y }
  }

  const deadPlr = driver.observePlayer()
  if (deadPlr.hp > 0 && deadPlr.animMode !== PLRMODE_DEAD) {
    throw new Error(`Player failed to die in L2 Blood Moor (hp=${deadPlr.hp} mode=${deadPlr.animMode})`)
  }
  // Wait for PLRMODE_DEATH (0) death animation to finish and settle into PLRMODE_DEAD (17) before C2S 0x41!
  driver.stepFrames(120, () => driver.observePlayer().animMode === PLRMODE_DEAD)
  if (driver.observePlayer().animMode !== PLRMODE_DEAD) {
    throw new Error(`Player did not settle into PLRMODE_DEAD (17) (mode=${driver.observePlayer().animMode})`)
  }
  driver.stepFrames(4)

  // Respawn in town via C2S 0x41 (in 1.13c, C2S 0x41 spawns the corpse at deathPos, moves all
  // equipped gear onto the corpse, emits S2C 0x74/0x8E CorpseAssign, and warps player to town).
  driver.sendC2S(encodeResurrectPlayer())
  driver.stepFrames(15, () => {
    const p = driver.observePlayer()
    return p.areaId === 1 && p.hp > 0 && p.animMode !== PLRMODE_DEAD
  })
  const respawned = driver.observePlayer()
  if (respawned.areaId !== 1 || respawned.hp <= 0) {
    throw new Error(`C2S 0x41 failed to respawn in L1 (L${respawned.areaId} hp=${respawned.hp})`)
  }
  const corpseEv = tracker.corpseAssigns.find((c) => c.assign === 1 && c.ownerId === deadPlr.unitId)
  if (corpseEv === undefined || corpseEv.corpseId === 0) {
    throw new Error(`Missing CorpseAssign event after C2S 0x41 respawn (events=${JSON.stringify(tracker.corpseAssigns)})`)
  }
  const equippedAfterRespawn = readPlayerInventoryItems(driver.adapter).filter((it) => it.isEquipped)
  if (equippedAfterRespawn.length !== 0) {
    throw new Error(`Expected 0 equipped items after C2S 0x41 respawn, got ${equippedAfterRespawn.length}`)
  }

  // Walk back out to L2 Blood Moor and recover the corpse via C2S 0x13!
  if (!walkToLevelCenter(driver, 2, 500)) {
    throw new Error(`Failed to walk back to L2 after respawn (L${driver.currentAreaId})`)
  }
  driver.walkTo(deathPos.x, deathPos.y, {
    arrivalRadius: 2,
    maxFrames: 450,
    allowedLevelIds: new Set([1, 2]),
  })
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseEv.corpseId))
  driver.stepFrames(15, () => readPlayerInventoryItems(driver.adapter).filter((it) => it.isEquipped).length >= 5)

  const recoveredEquipped = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isEquipped)
    .map((it) => `${it.code.trim()}@${it.bodyLoc}`)
    .sort()
  if (recoveredEquipped.join(',') !== initialEquipped.join(',')) {
    throw new Error(
      `Corpse recovery gear mismatch: initial=[${initialEquipped.join(',')}] recovered=[${recoveredEquipped.join(',')}]`,
    )
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-death-corpse] died@(${deathPos.x},${deathPos.y}) corpseId=${corpseEv.corpseId} respawned@L1 recovered=[${recoveredEquipped.join(',')}] (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-death-corpse', {
    description:
      'K9-7 Death & Corpse Recovery: Lv1 Sorc dies in L2 Blood Moor (PLRMODE_DEAD, 5 equipped items drop to corpse) -> C2S 0x41 town respawn -> walk back -> C2S 0x13 corpse recovery restoring full equipped gear (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 2. k9-core-merc-a2-lifecycle
// ---------------------------------------------------------------------------
const A2_MERC_AURA_STATES = new Set([34, 37, 40]) // Prayer (34), Defiance (37), Blessed Aim (40)

function predictA2NormalMercRoll(seed: number, playerLevel: number): { readonly subtypeIdx: number; readonly level: number } {
  // Exact D2Common.#10458 (`HIRELING_RollAndPopulateStatsEntry113c`) LCG for Act 2 Normal (3 subtypes).
  const prod0 = BigInt(seed >>> 0) * 0x6ac690c5n + 0x29an
  const lo0 = Number(prod0 & 0xffffffffn) >>> 0
  const hi0 = Number((prod0 >> 32n) & 0xffffffffn) >>> 0
  const subtypeIdx = lo0 % 3 // 0 = Prayer (req 1), 1 = Defiance (req 6), 2 = Blessed Aim (req 12)
  const prod1 = BigInt(lo0) * 0x6ac690c5n + BigInt(hi0)
  const lo1 = Number(prod1 & 0xffffffffn) >>> 0
  const level = Math.max(2, (lo1 % 5) + playerLevel - 5)
  return { subtypeIdx, level }
}

function recordMercA2Lifecycle(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-merc-a2.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 5200,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  // 1. Hire Act 2 aura mercenary (338) at Greiz (198), picking the lowest-level candidate whose
  //    aura skill is already unlocked at hire level (Prayer req=1 / Defiance req=6 / Blessed Aim req=12)
  //    so both authentic aura activation and authentic combat level-up happen cleanly.
  const greiz = walkToNpcAndOpen(driver, NPC_GREIZ)
  tracker.resetHireList()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, greiz.unitId, 0))
  driver.stepFrames(4, () => tracker.hireList.length > 0)
  if (tracker.hireList.length === 0) {
    throw new Error('Greiz did not emit S2C 0x4E MercForHire list')
  }
  const playerStartLevel = driver.observePlayer().level
  const auraReqLevelBySubtype = [1, 6, 12] as const
  const rankedCandidates = tracker.hireList
    .map((c) => {
      const rolled = predictA2NormalMercRoll(c.seed, playerStartLevel)
      const auraUnlocked = rolled.level >= auraReqLevelBySubtype[rolled.subtypeIdx]!
      return { ...c, ...rolled, auraUnlocked }
    })
    .sort((a, b) => Number(b.auraUnlocked) - Number(a.auraUnlocked) || a.level - b.level || a.nameId - b.nameId)
  const hireCandidate = rankedCandidates[0]!
  if (!hireCandidate.auraUnlocked) {
    throw new Error(`No Greiz hire candidate has an unlocked aura at player Lv${playerStartLevel}`)
  }
  driver.sendC2S(encodeHireMercenary(greiz.unitId, hireCandidate.nameId))
  driver.stepFrames(5, () => tracker.assignedMercs.length > 0)
  closeNpcDialog(driver, greiz.unitId)

  const a2Merc = tracker.assignedMercs[tracker.assignedMercs.length - 1]
  if (a2Merc === undefined || a2Merc.classId !== 338) {
    throw new Error(`Expected Act 2 merc class 338, got ${JSON.stringify(a2Merc)}`)
  }
  const mercUnitId = a2Merc.mercId
  const initialMercLevel =
    tracker.mercLevelEvents.find((e) => e.mercId === mercUnitId)?.level ?? hireCandidate.level
  const currentMercLevel = (): number => {
    let lvl = initialMercLevel
    for (const e of tracker.mercLevelEvents) {
      if (e.mercId === mercUnitId && e.level > lvl) lvl = e.level
    }
    return lvl
  }
  const hasAuraOnMerc = (): boolean =>
    tracker.stateSets.some(
      (s) => s.unitType === 1 && s.unitId === mercUnitId && A2_MERC_AURA_STATES.has(s.state),
    )
  const hasAuraOnPlayer = (): boolean => {
    const plrId = driver.observePlayer().unitId
    return tracker.stateSets.some(
      (s) => s.unitType === 0 && s.unitId === plrId && A2_MERC_AURA_STATES.has(s.state),
    )
  }

  // 2. Equip / swap / unequip / auto-equip helm, armor, and polearm via C2S 0x61.
  const findInvByCode = (code: string): ObservedInventoryItem => {
    const it = readPlayerInventoryItems(driver.adapter).find((x) => x.isInventory && x.code.trim() === code)
    if (it === undefined) throw new Error(`Missing inventory item "${code}" for merc equip`)
    return it
  }

  // Head: equip cap -> swap hlm -> place cap in inv -> unequip hlm -> auto-equip hlm
  pickupInvToCursor(driver, findInvByCode('cap').unitId)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  pickupInvToCursor(driver, findInvByCode('hlm').unitId)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3)
  placeCursorIntoInventory(driver, 'cap')

  // Unequip hlm onto cursor and re-equip via bodyLoc=0 (auto-equip)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId !== 0)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_AUTO))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  // Torso: equip qui
  pickupInvToCursor(driver, findInvByCode('qui').unitId)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_TORSO))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  // Weapon: equip spr -> swap bar (Bardiche) -> place spr in inv
  pickupInvToCursor(driver, findInvByCode('spr').unitId)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_WEAPON))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  pickupInvToCursor(driver, findInvByCode('bar').unitId)
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_WEAPON))
  driver.stepFrames(3)
  placeCursorIntoInventory(driver, 'spr')

  // Put 3x hp3 + 1x rvl into belt via C2S 0x63 so we can shift-heal the merc during combat!
  // (lbl Sash has 8 slots: 4 starter hp1 + 3 hp3 + 1 rvl = 8 slots; keep 1 rvl in inv for Sorc.)
  for (const hp3 of readPlayerInventoryItems(driver.adapter)
    .filter((x) => x.isInventory && x.code.trim() === 'hp3')
    .slice(0, 3)) {
    driver.sendC2S(encodeShiftMoveInventoryItemToBelt(hp3.unitId))
    driver.stepFrames(3)
  }
  const beltRvl = readPlayerInventoryItems(driver.adapter).find((x) => x.isInventory && x.code.trim() === 'rvl')
  if (beltRvl !== undefined) {
    driver.sendC2S(encodeShiftMoveInventoryItemToBelt(beltRvl.unitId))
    driver.stepFrames(3)
  }

  // 3. Field combat in L4 Stony Field (and L6 Black Marsh if needed):
  //    - C2S 0x47 / 0x46 merc move orders
  //    - Merc fights packs in melee until BOTH:
  //      (a) Act 2 aura state (34/37/40) activates on BOTH merc AND player
  //      (b) Merc gains combat XP (S2C 0xA1/0xA2) and levels up (`stat 12` increment + S2C 0x9E)
  //    - C2S 0x26(shiftToMerc=true) shift-heal merc from belt!
  let usedShiftHeal = false
  const isMercLowHp = (pct = 80): boolean => {
    const mc = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
    return mc !== undefined && !mc.isDead && mc.hp > 0 && mc.hp * 100 < mc.maxHp * pct
  }
  const shiftHealMercIfAvailable = (preferInstant = false): boolean => {
    const beltPots = readPlayerInventoryItems(driver.adapter).filter(
      (it) => it.isBelt && (it.code.trim().startsWith('hp') || it.code.trim().startsWith('rv')),
    )
    const beltPot = preferInstant
      ? beltPots.find((it) => it.code.trim().startsWith('rv')) ??
        beltPots.find((it) => it.code.trim() === 'hp3') ??
        beltPots[0]
      : beltPots.find((it) => it.code.trim() === 'hp3') ??
        beltPots.find((it) => it.code.trim().startsWith('hp')) ??
        beltPots[0]
    if (beltPot === undefined) return false
    driver.sendC2S(encodeUseBeltItem(beltPot.unitId, true))
    driver.stepFrames(3)
    usedShiftHeal = true
    return true
  }
  const drinkManaIfLow = (): void => {
    const plr = driver.observePlayer()
    if (plr.mana * 100 >= plr.maxMana * 35) return
    const mp = readPlayerInventoryItems(driver.adapter).find(
      (it) => it.isInventory && it.code.trim().startsWith('mp'),
    )
    if (mp !== undefined) {
      driver.sendC2S(encodeUseInventoryItem(mp.unitId, plr.x, plr.y))
      driver.stepFrames(2)
    }
  }

  let sentMercMoveOrders = false
  let lastCombatWpPos: { readonly x: number; readonly y: number } | undefined
  for (const combatAreaId of [6, 4] as const) {
    if (hasAuraOnMerc() && hasAuraOnPlayer() && currentMercLevel() > initialMercLevel) break
    if (lastCombatWpPos !== undefined) {
      driver.walkTo(lastCombatWpPos.x, lastCombatWpPos.y, {
        arrivalRadius: 4,
        maxFrames: 300,
        allowedLevelIds: new Set([driver.currentAreaId]),
      })
    }
    takeWaypointTo(driver, combatAreaId)
    if (combatAreaId === 6) {
      driver.sendC2S(encodeC2sClearPlayerIntro())
      driver.stepFrames(2)
    }
    lastCombatWpPos = { x: driver.observePlayer().x, y: driver.observePlayer().y }
    const firstMon = exploreUntilHostile(driver, combatAreaId, 350)
    if (firstMon === undefined) continue
    if (!sentMercMoveOrders) {
      const pField = driver.observePlayer()
      driver.sendC2S(encodeMercMoveToCoord(mercUnitId, pField.x, pField.y))
      driver.stepFrames(2)
      driver.sendC2S(encodeMercMoveToUnit(mercUnitId, firstMon.unitId, C2S_UNIT_TYPE_MONSTER))
      driver.stepFrames(4)
      sentMercMoveOrders = true
    }

    const combatRooms = [...readGeneratedLevelRooms(driver.adapter, combatAreaId)].sort(
      (a, b) =>
        distSq(driver.observePlayer().x, driver.observePlayer().y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
        distSq(driver.observePlayer().x, driver.observePlayer().y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
    )
    let exploreRoomIdx = 0
    let activeRightSkill = 0

    for (let round = 0; round < 200; round++) {
      const goalDone =
        hasAuraOnMerc() && hasAuraOnPlayer() && currentMercLevel() > initialMercLevel && tracker.mercExpEvents > 0
      if (goalDone) break
      const mercCur = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
      if (mercCur === undefined || mercCur.isDead || mercCur.hp <= 0) {
        throw new Error(
          `Act 2 merc died prematurely during L${combatAreaId} combat (F${driver.frame} lvl=${currentMercLevel()} expEvents=${tracker.mercExpEvents} expTotal=${tracker.mercExpTotal} auraM=${hasAuraOnMerc()} auraP=${hasAuraOnPlayer()})`,
        )
      }
      if (mercCur.hp * 100 < mercCur.maxHp * 45) {
        shiftHealMercIfAvailable(true)
      } else if (mercCur.hp * 100 < mercCur.maxHp * 80) {
        shiftHealMercIfAvailable(false)
      }
      drinkManaIfLow()
      const target = findNearestHostileInLevel(driver, combatAreaId)
      if (target === undefined) {
        if (exploreRoomIdx < combatRooms.length) {
          const r = combatRooms[exploreRoomIdx++]!
          driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
            arrivalRadius: 6,
            maxFrames: 35,
            allowedLevelIds: new Set([combatAreaId]),
            stopWhen: () => findNearestHostileInLevel(driver, combatAreaId) !== undefined || isMercLowHp(75),
          })
          continue
        }
        break
      }
      const pNow = driver.observePlayer()
      const distToTarget = chebyshevDist(pNow.x, pNow.y, target.x, target.y)
      if (distToTarget > 8) {
        driver.walkTo(target.x, target.y, {
          arrivalRadius: 5,
          maxFrames: 25,
          allowedLevelIds: new Set([combatAreaId]),
          stopWhen: () => isMercLowHp(75),
        })
      } else if (!hasAuraOnMerc() || !hasAuraOnPlayer()) {
        // Stay close so the merc engages in melee and triggers Prayer/Defiance/Blessed Aim aura (and shares aura to player).
        if (distToTarget > 5) {
          driver.walkTo(target.x, target.y, {
            arrivalRadius: 4,
            maxFrames: 18,
            allowedLevelIds: new Set([combatAreaId]),
            stopWhen: () => isMercLowHp(75) || (hasAuraOnMerc() && hasAuraOnPlayer()),
          })
        } else {
          driver.stepFrames(10, () => (hasAuraOnMerc() && hasAuraOnPlayer()) || isMercLowHp(75))
        }
      } else {
        // Aura is active on both merc & player — pick spell by mana so we never stall OOM,
        // and let merc finish weakened adjacent targets for 3x merc-kill XP (S2C 0xA2!).
        const mercDist = chebyshevDist(mercCur.x, mercCur.y, target.x, target.y)
        if (mercDist <= 3 && target.hp * 100 <= target.maxHp * 55) {
          driver.stepFrames(8, () => currentMercLevel() > initialMercLevel || isMercLowHp(65))
        } else {
          const wantSkill =
            distToTarget <= 7 && pNow.mana >= 25 ? 44 : pNow.mana >= 12 ? 38 : 36
          if (activeRightSkill !== wantSkill) {
            driver.selectSkill('right', wantSkill)
            activeRightSkill = wantSkill
          }
          driver.sendC2S(encodeRightSkillOnLocation(target.x, target.y))
          driver.stepFrames(9, () => currentMercLevel() > initialMercLevel || isMercLowHp(65))
        }
      }
    }
  }

  if (!usedShiftHeal) {
    if (!shiftHealMercIfAvailable()) {
      throw new Error('Expected at least one belt potion for C2S 0x26 shift-heal merc')
    }
  }
  if (!hasAuraOnMerc() || !hasAuraOnPlayer()) {
    throw new Error(
      `Act 2 merc aura did not activate on both merc & player (auraM=${hasAuraOnMerc()} auraP=${hasAuraOnPlayer()} lvl=${initialMercLevel}->${currentMercLevel()} F${driver.frame})`,
    )
  }
  if (currentMercLevel() <= initialMercLevel) {
    throw new Error(
      `Act 2 merc did not level up in field combat (lvl=${initialMercLevel}->${currentMercLevel()} expEvents=${tracker.mercExpEvents} expTotal=${tracker.mercExpTotal} F${driver.frame})`,
    )
  }

  // 4. Strip merc helm, armor & weapon so the naked merc dies rapidly in L42 Dry Hills (mlvl 15)
  //    while the Lv7 Sorceress (60 Vit + rvl) stays completely healthy.
  const spareSpr = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'spr')
  if (spareSpr !== undefined) {
    pickupInvToCursor(driver, spareSpr.unitId)
    driver.sendC2S(encodeDropCursorItem(spareSpr.unitId))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)
  }
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3)
  if (driver.observePlayer().cursorItemUnitId !== 0) placeCursorIntoInventory(driver, 'hlm')
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_TORSO))
  driver.stepFrames(3)
  if (driver.observePlayer().cursorItemUnitId !== 0) placeCursorIntoInventory(driver, 'qui')
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_WEAPON))
  driver.stepFrames(3)
  const strippedWeaponId = driver.observePlayer().cursorItemUnitId
  if (strippedWeaponId !== 0) {
    driver.sendC2S(encodeDropCursorItem(strippedWeaponId))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)
  }

  // Walk back to the combat area's Waypoint, then jump to L42 Dry Hills (mlvl 15 — kills naked Lv3 merc quickly while Lv7 Sorc tanks easily).
  if (lastCombatWpPos !== undefined) {
    driver.walkTo(lastCombatWpPos.x, lastCombatWpPos.y, {
      arrivalRadius: 4,
      maxFrames: 300,
      allowedLevelIds: new Set([driver.currentAreaId]),
    })
  }
  takeWaypointTo(driver, 42)
  driver.sendC2S(encodeC2sClearPlayerIntro())
  driver.stepFrames(2)
  const l42WpPos = { x: driver.observePlayer().x, y: driver.observePlayer().y }
  const isMercRevivable = (): boolean => tracker.mercReviveCosts.length > 0
  const isMercHpZero = (): boolean => {
    const m = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
    return m === undefined || m.isDead || m.hp <= 0
  }
  const hasSafePot = (): boolean =>
    readPlayerInventoryItems(driver.adapter).some(
      (it) =>
        (it.isInventory && (it.code.trim() === 'rvl' || it.code.trim() === 'hp4' || it.code.trim() === 'hp3')) ||
        (it.isBelt && (it.code.trim().startsWith('hp') || it.code.trim().startsWith('rv'))),
    )
  const drinkSafePot = (): void => {
    const plr = driver.observePlayer()
    if (plr.hp <= 0 || plr.hp * 100 >= plr.maxHp * 80) return
    for (const code of ['rvl', 'hp4', 'hp3'] as const) {
      const pot = readPlayerInventoryItems(driver.adapter).find(
        (it) => it.isInventory && it.code.trim() === code,
      )
      if (pot !== undefined) {
        driver.sendC2S(encodeUseInventoryItem(pot.unitId, plr.x, plr.y))
        driver.stepFrames(2)
        return
      }
    }
    const beltPot = readPlayerInventoryItems(driver.adapter).find(
      (it) => it.isBelt && (it.code.trim().startsWith('hp') || it.code.trim().startsWith('rv')),
    )
    if (beltPot !== undefined) {
      driver.sendC2S(encodeUseBeltItem(beltPot.unitId, false))
      driver.stepFrames(2)
    }
  }

  const l42Rooms = [...readGeneratedLevelRooms(driver.adapter, 42)].sort(
    (a, b) =>
      distSq(l42WpPos.x, l42WpPos.y, a.subX + (a.subW >> 1), a.subY + (a.subH >> 1)) -
      distSq(l42WpPos.x, l42WpPos.y, b.subX + (b.subW >> 1), b.subY + (b.subH >> 1)),
  )
  let nextRoomIdx = 0
  for (let round = 0; round < 100 && !isMercRevivable(); round++) {
    const fStart = driver.frame
    const plr = driver.observePlayer()
    if (plr.hp <= 0) {
      const mDbg = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
      throw new Error(
        `Player died in L42 Dry Hills (F${driver.frame} mercHp=${mDbg?.hp ?? -1} revCosts=${tracker.mercReviveCosts.length})`,
      )
    }
    drinkSafePot()
    const needsPot = (): boolean => hasSafePot() && driver.observePlayer().hp * 100 < driver.observePlayer().maxHp * 80
    if (isMercHpZero()) {
      if (chebyshevDist(plr.x, plr.y, l42WpPos.x, l42WpPos.y) > 5) {
        driver.walkTo(l42WpPos.x, l42WpPos.y, {
          arrivalRadius: 4,
          maxFrames: 12,
          allowedLevelIds: new Set([42]),
          stopWhen: () => isMercRevivable() || needsPot(),
        })
      }
      if (driver.frame === fStart) driver.stepFrames(10, () => isMercRevivable() || needsPot())
      continue
    }
    const mercCur = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
    const hostiles = readActiveUnits(driver.adapter)
      .monsters.filter((m) => m.levelId === 42 && m.isHostile && m.isKillable && !m.isDead && m.hp > 0)
      .sort((a, b) => distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) || a.unitId - b.unitId)
    const nearest = hostiles[0]
    if (mercCur !== undefined && mercCur.hp < mercCur.maxHp) {
      if (nearest !== undefined && chebyshevDist(plr.x, plr.y, nearest.x, nearest.y) <= 4) {
        driver.walkTo(l42WpPos.x, l42WpPos.y, {
          arrivalRadius: 4,
          maxFrames: 8,
          allowedLevelIds: new Set([42]),
          stopWhen: () => isMercHpZero() || isMercRevivable() || needsPot(),
        })
      }
      if (driver.frame === fStart) {
        driver.stepFrames(10, () => isMercHpZero() || isMercRevivable() || needsPot())
      }
      continue
    }
    if (nearest !== undefined) {
      driver.walkTo(nearest.x, nearest.y, {
        arrivalRadius: 4,
        maxFrames: 18,
        allowedLevelIds: new Set([42]),
        stopWhen: () => {
          const mc = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
          return isMercHpZero() || isMercRevivable() || needsPot() || (mc !== undefined && mc.hp < mc.maxHp)
        },
      })
    } else if (nextRoomIdx < l42Rooms.length) {
      const r = l42Rooms[nextRoomIdx++]!
      driver.walkTo(r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 5,
        maxFrames: 30,
        allowedLevelIds: new Set([42]),
        stopWhen: () => {
          const mc = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
          return isMercHpZero() || isMercRevivable() || needsPot() || (mc !== undefined && mc.hp < mc.maxHp)
        },
      })
    }
    if (driver.frame === fStart) {
      driver.stepFrames(12, () => isMercHpZero() || isMercRevivable() || needsPot())
    }
  }
  if (!isMercRevivable()) {
    const mDbg = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
    throw new Error(
      `Act 2 merc did not die (no S2C 0x9B) in L42 Dry Hills (F${driver.frame}/${driver.maxFrames} merc=${JSON.stringify(mDbg)} plrHp=${driver.observePlayer().hp})`,
    )
  }
  driver.stepFrames(4)

  // 5. Walk back to L42 WP -> WP to L40 Lut Gholein -> Greiz C2S 0x62 revive!
  driver.walkTo(l42WpPos.x, l42WpPos.y, {
    arrivalRadius: 4,
    maxFrames: 300,
    allowedLevelIds: new Set([42]),
  })
  takeWaypointTo(driver, 40)

  const greiz2 = walkToNpcAndOpen(driver, NPC_GREIZ)
  driver.stepFrames(3)
  if (tracker.mercReviveCosts.length === 0) {
    throw new Error('Expected S2C 0x9B MercReviveCost when talking to Greiz with dead merc')
  }
  driver.sendC2S(encodeMercRevive(greiz2.unitId))
  driver.stepFrames(6)
  closeNpcDialog(driver, greiz2.unitId)

  const revivedMerc = readActiveUnits(driver.adapter).monsters.find((u) => u.unitId === mercUnitId)
  if (revivedMerc === undefined || revivedMerc.isDead || revivedMerc.hp <= 0) {
    throw new Error(`Expected A2 merc (${mercUnitId}) alive after C2S 0x62 revive, got ${JSON.stringify(revivedMerc)}`)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-merc-a2-lifecycle] hired=${mercUnitId}(338) lvl=${initialMercLevel}->${currentMercLevel()} auraM=${hasAuraOnMerc()} auraP=${hasAuraOnPlayer()} expEvents=${tracker.mercExpEvents} reviveCost=${tracker.mercReviveCosts[0]?.cost} revivedHp=${revivedMerc.hp}/${revivedMerc.maxHp} (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-merc-a2-lifecycle', {
    description:
      'K9-7 Act 2 Mercenary Full Lifecycle: Greiz hire (0x38(3)+0x36) -> 0x61 equip/swap/unequip -> L4/L6 field combat (real Act 2 aura activation on merc & player, XP + level-up, 0x46/0x47 move, 0x26 shift-heal) -> L42 merc death (S2C 0x9B) -> L40 Greiz C2S 0x62 revive (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 3. k9-core-merc-a1-a3-hire
// ---------------------------------------------------------------------------
function recordMercA1A3Hire(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-merc-a1-a3.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  // 1. Hire Act 1 Rogue (271) at Kashya (150).
  const kashya = walkToNpcAndOpen(driver, NPC_KASHYA)
  tracker.resetHireList()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, kashya.unitId, 0))
  driver.stepFrames(4, () => tracker.hireList.length > 0)
  if (tracker.hireList.length === 0) throw new Error('Kashya did not emit S2C 0x4E hire list')
  driver.sendC2S(encodeHireMercenary(kashya.unitId, tracker.hireList[0]!.nameId))
  driver.stepFrames(5)
  closeNpcDialog(driver, kashya.unitId)
  const a1Merc = tracker.assignedMercs.find((m) => m.classId === 271)
  if (a1Merc === undefined) {
    throw new Error(`Expected Act 1 Rogue (271) hire, got ${JSON.stringify(tracker.assignedMercs)}`)
  }

  // 2. Travel via Waypoint to L75 Kurast Docks (Act 3) and clear Act-transition busy flag.
  takeWaypointTo(driver, 75)
  driver.sendC2S(encodeC2sClearPlayerIntro())
  driver.stepFrames(2)

  // 3. Hire Act 3 Iron Wolf (359) at Asheara (252).
  const asheara = walkToNpcAndOpen(driver, NPC_ASHEARA)
  tracker.resetHireList()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, asheara.unitId, 0))
  driver.stepFrames(4, () => tracker.hireList.length > 0)
  if (tracker.hireList.length === 0) throw new Error('Asheara did not emit S2C 0x4E hire list')
  driver.sendC2S(encodeHireMercenary(asheara.unitId, tracker.hireList[0]!.nameId))
  driver.stepFrames(5)
  closeNpcDialog(driver, asheara.unitId)
  const a3Merc = tracker.assignedMercs.find((m) => m.classId === 359)
  if (a3Merc === undefined) {
    throw new Error(`Expected Act 3 Iron Wolf (359) hire, got ${JSON.stringify(tracker.assignedMercs)}`)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-merc-a1-a3-hire] A1 Rogue=${a1Merc.mercId}(271) -> A3 IronWolf=${a3Merc.mercId}(359) (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-merc-a1-a3-hire', {
    description:
      'K9-7 Act 1 & Act 3 Mercenary Hiring: Kashya C2S 0x38(3)+0x36 hires A1 Rogue (271) -> WP to L75 Kurast Docks -> Asheara C2S 0x38(3)+0x36 hires A3 Iron Wolf (359) (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 4. k9-core-merc-a5-and-reload
// ---------------------------------------------------------------------------
function recordMercA5AndReload(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-merc-a5-prehired.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1200,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  // 1. Verify pre-hired equipped Rogue (271) reloaded cleanly via #2091 (S2C 0x81 + 0x9E/9F/A0 + 0x9D).
  const reloadedMerc = tracker.assignedMercs.find((m) => m.classId === 271)
  if (reloadedMerc === undefined) {
    throw new Error(
      `Pre-hired Rogue (271) S2C 0x81 not observed on reload (assigned=${JSON.stringify(tracker.assignedMercs)})`,
    )
  }
  if (tracker.mercStatEvents < 10) {
    throw new Error(`Expected >=10 reloaded merc stat packets (0x9E/9F/A0), got ${tracker.mercStatEvents}`)
  }

  // Exercise C2S 0x61 on the reloaded merc (unequip cap@1 to cursor, re-equip cap@1).
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId !== 0)
  if (driver.observePlayer().cursorItemUnitId === 0) {
    throw new Error('Expected C2S 0x61(1) to unequip reloaded merc cap onto cursor')
  }
  driver.sendC2S(encodeMercItemAction(C2S_MERC_BODY_LOC_HEAD))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  // 2. Hire Act 5 Barbarian (560 or 561) at Qual-Kehk (515).
  const qualKehk = walkToNpcAndOpen(driver, NPC_QUAL_KEHK)
  tracker.resetHireList()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_HIRE, qualKehk.unitId, 0))
  driver.stepFrames(4, () => tracker.hireList.length > 0)
  if (tracker.hireList.length === 0) throw new Error('Qual-Kehk did not emit S2C 0x4E hire list')
  driver.sendC2S(encodeHireMercenary(qualKehk.unitId, tracker.hireList[0]!.nameId))
  driver.stepFrames(5)
  closeNpcDialog(driver, qualKehk.unitId)

  const a5Merc = tracker.assignedMercs.find((m) => m.classId === 560 || m.classId === 561)
  if (a5Merc === undefined) {
    throw new Error(`Expected Act 5 Barbarian (560/561) hire, got ${JSON.stringify(tracker.assignedMercs)}`)
  }

  // 3. Equip cap, qui, lsd onto the new Act 5 Barbarian via C2S 0x61.
  for (const [code, loc] of [
    ['cap', C2S_MERC_BODY_LOC_HEAD],
    ['qui', C2S_MERC_BODY_LOC_TORSO],
    ['lsd', C2S_MERC_BODY_LOC_WEAPON],
  ] as const) {
    const it = readPlayerInventoryItems(driver.adapter).find((x) => x.isInventory && x.code.trim() === code)
    if (it === undefined) throw new Error(`Missing "${code}" in inv to equip A5 Barbarian`)
    pickupInvToCursor(driver, it.unitId)
    driver.sendC2S(encodeMercItemAction(loc))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-merc-a5-and-reload] reloaded=${reloadedMerc.mercId}(271,stats=${tracker.mercStatEvents}) -> A5 Barb=${a5Merc.mercId}(${a5Merc.classId}) (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-merc-a5-and-reload', {
    description:
      'K9-7 Pre-Hired Merc Reload & Act 5 Barbarian Hire: verifies #2091 equipped merc reload (S2C 0x81/0x9D/0x9E..0xA0) + C2S 0x61 -> Qual-Kehk C2S 0x38(3)+0x36 hires A5 Barbarian (560/561) + equips cap/qui/lsd (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 5. k9-core-socket-runeword-cube
// ---------------------------------------------------------------------------
function recordSocketRunewordCube(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-socket-cube.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1800,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  // Identify the two `qui` armors in inventory: one has 2 sockets (for Stealth), one has 0 sockets (for Cube socketing).
  const initialQuiItems = readPlayerInventoryItems(driver.adapter).filter(
    (it) => it.isInventory && it.code.trim() === 'qui',
  )
  if (initialQuiItems.length < 2) {
    throw new Error(`Expected 2 qui items in k9-core-socket-cube.d2s, got ${initialQuiItems.length}`)
  }
  const quiBySockets = new Map<number, number>()
  for (const ev of tracker.ownedItemEvents) {
    if (ev.item.code.trim() === 'qui') {
      quiBySockets.set(ev.item.itemId, ev.item.totalSockets ?? 0)
    }
  }
  const qui2os = initialQuiItems.find((it) => (quiBySockets.get(it.unitId) ?? 0) === 2)
  const qui0os = initialQuiItems.find((it) => (quiBySockets.get(it.unitId) ?? 0) === 0)
  if (qui2os === undefined || qui0os === undefined) {
    throw new Error(
      `Could not distinguish 2os vs 0os qui (socketMap=${JSON.stringify([...quiBySockets.entries()])})`,
    )
  }

  // 1. Stealth Runeword: socket Tal (r07) + Eth (r05) into 2-socket qui via C2S 0x28!
  const tal1 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'r07')
  const eth1 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'r05')
  if (tal1 === undefined || eth1 === undefined) throw new Error('Missing r07/r05 for Stealth runeword')
  pickupInvToCursor(driver, tal1.unitId)
  driver.sendC2S(encodeSocketItem(tal1.unitId, qui2os.unitId))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)

  pickupInvToCursor(driver, eth1.unitId)
  driver.sendC2S(encodeSocketItem(eth1.unitId, qui2os.unitId))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)

  const stealthEv = [...tracker.ownedItemEvents]
    .reverse()
    .find((e) => e.item.itemId === qui2os.unitId && e.item.runeword === true)
  if (stealthEv === undefined) {
    throw new Error(`Expected Stealth runeword flag on qui (${qui2os.unitId}) after Tal+Eth C2S 0x28`)
  }

  // 2. Run first 4 Cube recipes BEFORE buying tomes/potions from Akara so plenty of 1x2 inventory space is free!
  // (a) Gem upgrade: 3x gcv -> gfv
  const gcvIds = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isInventory && it.code.trim() === 'gcv')
    .slice(0, 3)
    .map((it) => it.unitId)
  const gemOuts = transmuteUnitIdsInCube(driver, gcvIds)
  if (!gemOuts.some((o) => o.code.trim() === 'gfv')) {
    throw new Error(`Cube gem upgrade did not produce gfv (outputs=${JSON.stringify(gemOuts)})`)
  }

  // (b) Rune upgrade: 3x r01 -> r02
  const r01Ids = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isInventory && it.code.trim() === 'r01')
    .slice(0, 3)
    .map((it) => it.unitId)
  const runeOuts = transmuteUnitIdsInCube(driver, r01Ids)
  if (!runeOuts.some((o) => o.code.trim() === 'r02')) {
    throw new Error(`Cube rune upgrade did not produce r02 (outputs=${JSON.stringify(runeOuts)})`)
  }

  // (c) Crafting recipe (Caster Amulet): amu(q=4) + jew(q=4) + r08 + gpv -> crafted amu(q=8)
  const amu = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'amu')
  const jew = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'jew')
  const r08 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'r08')
  const gpv = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'gpv')
  if (amu === undefined || jew === undefined || r08 === undefined || gpv === undefined) {
    throw new Error('Missing ingredients for Caster Amulet craft recipe')
  }
  const craftOuts = transmuteUnitIdsInCube(driver, [amu.unitId, jew.unitId, r08.unitId, gpv.unitId])
  const craftedAmu = craftOuts.find((it) => it.code.trim() === 'amu' && it.quality === 8)
  if (craftedAmu === undefined) {
    throw new Error(`Expected crafted quality=8 amu after Caster Amulet Cube recipe (outputs=${JSON.stringify(craftOuts)})`)
  }

  // (d) Socketing recipe: normal 0os qui + r07 (Tal) + r10 (Thul) + gpy (Perfect Topaz) -> socketed qui!
  const tal2 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'r07')
  const r10 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'r10')
  const gpy = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'gpy')
  if (tal2 === undefined || r10 === undefined || gpy === undefined) {
    throw new Error('Missing ingredients for armor socketing Cube recipe')
  }
  const sockOuts = transmuteUnitIdsInCube(driver, [qui0os.unitId, tal2.unitId, r10.unitId, gpy.unitId])
  const newlySocketedQui = sockOuts.find((it) => it.code.trim() === 'qui')
  if (newlySocketedQui === undefined) {
    throw new Error(`Cube socketing recipe did not output qui (outputs=${JSON.stringify(sockOuts)})`)
  }

  // 3. Socket gcr (Chipped Ruby gem) into the newly Cube-socketed qui via C2S 0x28!
  const newlySocketedQuiId = newlySocketedQui.unitId
  const gcr = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'gcr')
  if (gcr === undefined) {
    throw new Error('Missing gcr for gem socketing')
  }
  pickupInvToCursor(driver, gcr.unitId)
  driver.sendC2S(encodeSocketItem(gcr.unitId, newlySocketedQuiId))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)

  // 4. Buy ibk, tbk, and 3x mp1 from Akara (148) via C2S 0x38(1) + 0x32!
  const akara = walkToNpcAndOpen(driver, NPC_AKARA)
  tracker.resetStoreItems()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, akara.unitId, 0))
  driver.stepFrames(5, () => tracker.storeItems.size > 0)

  const findStoreByCode = (code: string): ItemData => {
    for (const item of tracker.storeItems.values()) {
      if (item.code.trim() === code) return item
    }
    throw new Error(`Akara store missing "${code}"`)
  }
  const buyFromAkara = (code: string): void => {
    const storeItem = findStoreByCode(code)
    driver.sendC2S(encodeNpcBuyItem(akara.unitId, storeItem.itemId, { itemMode: 0, gamble: false }))
    driver.stepFrames(4)
  }
  buyFromAkara('ibk')
  buyFromAkara('tbk')
  buyFromAkara('mp1')
  buyFromAkara('mp1')
  buyFromAkara('mp1')
  closeNpcDialog(driver, akara.unitId)

  // 5. Insert starter isc into ibk and tsc into tbk via C2S 0x29!
  const ibk = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'ibk')
  const tbk = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'tbk')
  const isc = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'isc')
  const tsc = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'tsc')
  if (ibk === undefined || tbk === undefined) throw new Error('Failed to buy ibk/tbk from Akara')
  if (isc !== undefined) {
    pickupInvToCursor(driver, isc.unitId)
    driver.sendC2S(encodeInsertScrollIntoTome(isc.unitId, ibk.unitId))
    driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)
  }
  if (tsc !== undefined) {
    pickupInvToCursor(driver, tsc.unitId)
    driver.sendC2S(encodeInsertScrollIntoTome(tsc.unitId, tbk.unitId))
    driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === 0)
  }

  // 6. Identify cursor cancel (C2S 0x4C) + Identify magic ring (C2S 0x27)!
  const unidRin = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'rin')
  if (unidRin === undefined) throw new Error('Missing unid magic rin in inventory')
  const pId = driver.observePlayer()
  driver.sendC2S(encodeUseInventoryItem(ibk.unitId, pId.x, pId.y))
  driver.stepFrames(3)
  driver.sendC2S(encodeIdentifyOrUseCursorItem(ibk.unitId))
  driver.stepFrames(3)
  driver.sendC2S(encodeUseInventoryItem(ibk.unitId, pId.x, pId.y))
  driver.stepFrames(3)
  driver.sendC2S(encodeIdentifyItem(unidRin.unitId, ibk.unitId))
  driver.stepFrames(4)

  // 7. (e) Rejuv potion Cube recipe: pull 3x hp1 from belt to inventory + 3x mp1 + gcb -> rvs!
  const beltHp1s = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isBelt && it.code.trim() === 'hp1')
    .slice(0, 3)
  if (beltHp1s.length < 3) throw new Error(`Expected >=3 belt hp1 for rejuv recipe, got ${beltHp1s.length}`)
  for (const hp of beltHp1s) {
    driver.sendC2S(encodeRemoveBeltItemToCursor(hp.unitId))
    driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === hp.unitId)
    placeCursorIntoInventory(driver, 'hp1')
  }
  const hp1InvIds = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isInventory && it.code.trim() === 'hp1')
    .slice(0, 3)
    .map((it) => it.unitId)
  const mp1InvIds = readPlayerInventoryItems(driver.adapter)
    .filter((it) => it.isInventory && it.code.trim() === 'mp1')
    .slice(0, 3)
    .map((it) => it.unitId)
  const gcb = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'gcb')
  if (gcb === undefined || mp1InvIds.length < 3) throw new Error('Missing mp1/gcb for rejuv cube recipe')
  const rejuvOuts = transmuteUnitIdsInCube(driver, [...hp1InvIds, ...mp1InvIds, gcb.unitId])
  if (!rejuvOuts.some((o) => o.code.trim() === 'rvs')) {
    throw new Error(`Cube rejuv recipe did not produce rvs (outputs=${JSON.stringify(rejuvOuts)})`)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-socket-runeword-cube] stealth=${qui2os.unitId} craftedAmu=${craftedAmu.unitId}(q8) cubeSocketedQui=${newlySocketedQuiId}+gcr (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-socket-runeword-cube', {
    description:
      'K9-7 Socketing, Stealth Runeword, Tome/Identify & 5 Non-Quest Cube Recipes: C2S 0x28 Tal+Eth Stealth & gcr gem, 0x29 scroll-to-tome, 0x4C/0x27 identify, and 5 Cube recipes (gem, rune, rejuv, Caster Amulet craft, armor socket) (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 6. k9-core-economy-belt-gold
// ---------------------------------------------------------------------------
function recordEconomyBeltGold(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-economy-belt-gold.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1800,
  })
  const tracker = attachWireTracker(driver)
  driver.stepFrames(3)

  // 1. Belt ops: 0x24 remove hp1 from col 0 -> 0x23 place hp1 into row 1 col 1 (slot 5) ->
  //    0x63 shift-move mp1 into empty col 0 -> 0x25 swap cursor rvl with belt mp1!
  const mp1 = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'mp1')
  const rvl = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'rvl')
  if (mp1 === undefined || rvl === undefined) throw new Error('Missing mp1/rvl for belt ops')

  const beltHp1 = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isBelt && it.code.trim() === 'hp1' && it.gridX === 0,
  ) ?? readPlayerInventoryItems(driver.adapter).find((it) => it.isBelt && it.code.trim() === 'hp1')
  if (beltHp1 === undefined) throw new Error('Expected hp1 in belt')
  driver.sendC2S(encodeRemoveBeltItemToCursor(beltHp1.unitId))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === beltHp1.unitId)
  // Place hp1 into row 1, col 1 (belt slot 5 = 1*4 + 1) on Light Belt (2 rows = 8 slots), leaving col 0 empty!
  driver.sendC2S(encodePlaceCursorItemIntoBelt(beltHp1.unitId, 5))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  driver.sendC2S(encodeShiftMoveInventoryItemToBelt(mp1.unitId))
  driver.stepFrames(3)
  const mp1InBelt = readPlayerInventoryItems(driver.adapter).find((it) => it.isBelt && it.unitId === mp1.unitId)
  if (mp1InBelt === undefined) throw new Error('C2S 0x63 failed to move mp1 into belt')

  pickupInvToCursor(driver, rvl.unitId)
  driver.sendC2S(encodeSwapCursorItemWithBeltItem(rvl.unitId, mp1.unitId))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === mp1.unitId)

  // 2. Container swap (C2S 0x1F): swap cursor mp1 with a 1x1 inventory scroll (isc or tsc).
  const swapTarget = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && (it.code.trim() === 'isc' || it.code.trim() === 'tsc'),
  )
  if (swapTarget === undefined) throw new Error('Missing 1x1 scroll in inventory for C2S 0x1F container swap')
  driver.sendC2S(encodeSwapCursorWithContainerItem(mp1.unitId, swapTarget.unitId, swapTarget.gridX, swapTarget.gridY))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === swapTarget.unitId)
  placeCursorIntoInventory(driver, swapTarget.code.trim())

  // 3. Stack merge (C2S 0x21): merge two jav(10) stacks into jav(20).
  const javs = readPlayerInventoryItems(driver.adapter).filter((it) => it.isInventory && it.code.trim() === 'jav')
  if (javs.length < 2) throw new Error(`Expected 2 jav stacks in inventory, got ${javs.length}`)
  pickupInvToCursor(driver, javs[0]!.unitId)
  driver.sendC2S(encodeMergeStackableItems(javs[0]!.unitId, javs[1]!.unitId))
  driver.stepFrames(3, () => driver.observePlayer().cursorItemUnitId === 0)

  // 4. 2H/dual weapon swaps (C2S 0x1E & 0x1B): equipped ssd@4 + buc@5 -> 0x1E swaps 2H sst@4 in
  //    (stows buc to inv, puts ssd on cursor) -> stow ssd -> pick buc -> 0x1B equips buc@5 (lifts sst)!
  const sst = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'sst')
  if (sst === undefined) throw new Error('Missing 2H sst in inventory for C2S 0x1E/0x1B')
  pickupInvToCursor(driver, sst.unitId)
  driver.sendC2S(encodeSwapTwoHandedOrDualWeapon(sst.unitId, 4))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId !== sst.unitId)
  if (driver.observePlayer().cursorItemUnitId !== 0) placeCursorIntoInventory(driver, 'ssd')

  const stowedBuc = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'buc')
  if (stowedBuc === undefined) throw new Error('Expected buc auto-stowed in inventory after C2S 0x1E')
  pickupInvToCursor(driver, stowedBuc.unitId)
  driver.sendC2S(encodeEquipTwoHandOrDual(stowedBuc.unitId, 5))
  driver.stepFrames(4, () => driver.observePlayer().cursorItemUnitId === sst.unitId)
  placeCursorIntoInventory(driver, 'sst')

  // 5. Charsi (154) repair: C2S 0x35 single-item repair qui (4/12->12/12) + C2S 0x35 repair-all (equipped lbl 10/12->12/12)!
  const dmgQui = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'qui')
  if (dmgQui === undefined) throw new Error('Missing damaged qui in inventory for Charsi repair')
  const charsi = walkToNpcAndOpen(driver, NPC_CHARSI)
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_TRADE, charsi.unitId, 0))
  driver.stepFrames(4)
  const goldBeforeRepair = driver.observePlayer().gold
  driver.sendC2S(encodeNpcRepairItem(charsi.unitId, dmgQui.unitId, 0, 0))
  driver.stepFrames(4)
  const goldAfterSingleRepair = driver.observePlayer().gold
  driver.sendC2S(encodeNpcRepairAll(charsi.unitId))
  driver.stepFrames(4)
  const goldAfterRepairAll = driver.observePlayer().gold
  closeNpcDialog(driver, charsi.unitId)
  if (goldAfterSingleRepair >= goldBeforeRepair || goldAfterRepairAll >= goldAfterSingleRepair) {
    throw new Error(
      `Expected gold decrease on single + all repair: ${goldBeforeRepair} -> ${goldAfterSingleRepair} -> ${goldAfterRepairAll}`,
    )
  }

  // 6. Gheed (147) gamble + identify gambled item (C2S 0x38(2) + 0x32(gamble) + 0x37)!
  const gheed = walkToNpcAndOpen(driver, NPC_GHEED)
  tracker.resetStoreItems()
  driver.sendC2S(encodeNpcMenuRequest(C2S_NPC_MENU_GAMBLE, gheed.unitId, 0))
  driver.stepFrames(5, () => tracker.storeItems.size > 0)
  const gambleItems = [...tracker.storeItems.values()]
  if (gambleItems.length === 0) throw new Error('Gheed gamble store empty after C2S 0x38(2)')
  const tables = getDefault113cItemDataTables()
  // Prefer a 1x1 gamble item (rin/amu) or smallest grid size so it fits inventory cleanly.
  const gambleChoice = [...gambleItems].sort((a, b) => {
    const ma = tables.getItemBaseMeta(a.code.trim())
    const mb = tables.getItemBaseMeta(b.code.trim())
    const areaA = (ma?.invWidth ?? 2) * (ma?.invHeight ?? 2)
    const areaB = (mb?.invWidth ?? 2) * (mb?.invHeight ?? 2)
    return areaA - areaB || a.itemId - b.itemId
  })[0]!
  const invIdsBeforeGamble = new Set(readPlayerInventoryItems(driver.adapter).map((it) => it.unitId))
  driver.sendC2S(encodeNpcBuyItem(gheed.unitId, gambleChoice.itemId, { itemMode: 0, gamble: true }))
  driver.stepFrames(5)
  const boughtGambled = readPlayerInventoryItems(driver.adapter).find(
    (it) => it.isInventory && !invIdsBeforeGamble.has(it.unitId),
  )
  if (boughtGambled === undefined) {
    throw new Error(`Gheed gamble buy failed for ${gambleChoice.code} (${gambleChoice.itemId})`)
  }
  driver.sendC2S(encodeIdentifyGambledItem(boughtGambled.unitId))
  driver.stepFrames(4)
  closeNpcDialog(driver, gheed.unitId)

  // 7. Stash (Obj 267) gold deposit (10,000) & withdraw (4,000) via C2S 0x4F 0x14/0x13/0x12!
  const stash = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 1 && o.classId === OBJ_STASH)
  if (stash === undefined) throw new Error('Stash Obj 267 not found in L1')
  driver.walkTo(stash.x, stash.y, { arrivalRadius: 3, maxFrames: 240 })
  const goldBeforeStash = driver.observePlayer().gold
  driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, stash.unitId))
  driver.stepFrames(3)
  driver.sendC2S(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_DEPOSIT_GOLD, 10_000))
  driver.stepFrames(3)
  const goldAfterDeposit = driver.observePlayer().gold
  driver.sendC2S(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_WITHDRAW_GOLD, 4_000))
  driver.stepFrames(3)
  const goldAfterWithdraw = driver.observePlayer().gold
  driver.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_STASH))
  driver.stepFrames(3)
  if (goldAfterDeposit !== goldBeforeStash - 10_000 || goldAfterWithdraw !== goldBeforeStash - 6_000) {
    throw new Error(
      `Stash gold mismatch: before=${goldBeforeStash} afterDep=${goldAfterDeposit} afterWdr=${goldAfterWithdraw}`,
    )
  }

  // 8. Drop gold (C2S 0x50) & pickup gold (C2S 0x16)!
  const pDrop = driver.observePlayer()
  driver.sendC2S(encodeDropPlayerGold(pDrop.unitId, 1234))
  driver.stepFrames(4, () => driver.observePlayer().gold === pDrop.gold - 1234)
  const goldPile = readActiveUnits(driver.adapter).groundItems.find(
    (g) => g.levelId === 1 && g.code.trim() === 'gld',
  )
  if (goldPile === undefined) throw new Error('Ground gold pile not found after C2S 0x50')
  driver.sendC2S(encodePickupGroundItem(goldPile.unitId, false))
  driver.stepFrames(25, () => driver.observePlayer().gold === pDrop.gold)
  if (driver.observePlayer().gold !== pDrop.gold) {
    throw new Error(`Expected gold restored to ${pDrop.gold} after pickup, got ${driver.observePlayer().gold}`)
  }

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-economy-belt-gold] repair=${goldBeforeRepair}->${goldAfterSingleRepair}->${goldAfterRepairAll} gambled=${boughtGambled.code}(${boughtGambled.unitId}) stash=${goldBeforeStash}->${goldAfterDeposit}->${goldAfterWithdraw} (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-economy-belt-gold', {
    description:
      'K9-7 Economy, Belt, Container/Weapon Swaps, Repair, Gamble & Gold: C2S 0x63/0x24/0x23/0x25 belt, 0x1F inv swap, 0x21 stack merge, 0x1E/0x1B 2H swap, 0x35 Charsi single+all repair, 0x38(2)/0x32/0x37 Gheed gamble, 0x4F stash gold, 0x50/0x16 drop/pickup gold (#2101)',
  })
}

// ---------------------------------------------------------------------------
// 7. k9-core-stats-walk-shift-misc
// ---------------------------------------------------------------------------
function recordStatsWalkShiftMisc(resolveAreaBootstrap: LocalAreaBootstrapResolver) {
  const d2s = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-stats-misc.d2s')))
  const driver = BotDriver.create({
    d2s,
    mapSeed: DEFAULT_SEED,
    difficulty: 0,
    resolveAreaBootstrap,
    maxFrames: 1600,
  })
  driver.stepFrames(3)

  const statPts0 = driver.observePlayer().statPoints
  if (statPts0 < 6) throw new Error(`Expected >=6 unspent stat points, got ${statPts0}`)

  // 1. Single & batch stat spend (C2S 0x3A).
  driver.sendC2S(encodeAddStatPoint(0, 1)) // +1 Strength
  driver.stepFrames(3)
  driver.sendC2S(encodeAddStatPoint(3, 5)) // +5 Vitality
  driver.stepFrames(3)
  const statPts1 = driver.observePlayer().statPoints
  if (statPts1 !== statPts0 - 6) {
    throw new Error(`Expected statPoints ${statPts0 - 6} after 0x3A (+1 str, +5 vit), got ${statPts1}`)
  }

  // 2. Skill hotkeys (C2S 0x51).
  driver.sendC2S(encodeSetSkillHotkey(0, 'left', 36)) // Fire Bolt -> F1
  driver.stepFrames(2)
  driver.sendC2S(encodeSetSkillHotkey(1, 'right', 38)) // Charged Bolt -> F2
  driver.stepFrames(2)

  // 3. Overhead chat (0x14), normal chat (0x15), voice phrases (0x3F).
  driver.sendC2S(encodeOverheadChat('Ready'))
  driver.stepFrames(2)
  driver.sendC2S(encodeChatMessage('Checking camp'))
  driver.stepFrames(2)
  driver.sendC2S(encodePlayVoicePhrase(0x19))
  driver.stepFrames(2)
  driver.sendC2S(encodePlayVoicePhrase(0x1a))
  driver.stepFrames(2)

  // 4. Intro flags & misc protocol (0x4D, 0x58, 0x0B, 0x12, 0x3E, 0x3D, 0x4B).
  driver.sendC2S(encodeClearNpcIntroFlag(NPC_AKARA))
  driver.stepFrames(2)
  driver.sendC2S(encodeMarkQuestIntroSeen(1))
  driver.stepFrames(2)
  driver.sendC2S(encodeNoop1Byte())
  driver.stepFrames(2)
  driver.sendC2S(encodeClearGfxState0C())
  driver.stepFrames(2)

  const bkd = readPlayerInventoryItems(driver.adapter).find((it) => it.isInventory && it.code.trim() === 'bkd')
  if (bkd === undefined) throw new Error('Missing bkd quest scroll in k9-core-stats-misc.d2s')
  driver.sendC2S(encodeUseQuestScrollItem(bkd.unitId))
  driver.stepFrames(3)

  // Walk close to Stash Obj 267 (within 10 tiles) for C2S 0x3D object collision sync.
  const stash = readActiveUnits(driver.adapter).objects.find((o) => o.levelId === 1 && o.classId === OBJ_STASH)
  if (stash === undefined) throw new Error('Stash Obj 267 not found in L1')
  driver.walkTo(stash.x, stash.y, { arrivalRadius: 4, maxFrames: 200 })
  driver.sendC2S(encodeSyncObjectCollision(stash.unitId))
  driver.stepFrames(2)

  // Find nearby NPC in L1 for C2S 0x4B refresh & C2S 0x02 WalkToUnit.
  const nearNpc = readActiveUnits(driver.adapter).npcs.find((n) => n.levelId === 1)
  if (nearNpc === undefined) throw new Error('No town NPC found in L1')
  driver.sendC2S(encodeRequestUnitRefresh(C2S_UNIT_TYPE_MONSTER, nearNpc.unitId))
  driver.stepFrames(2)

  // 5. Walk & run/walk toggles (0x54, 0x01, 0x02, 0x53).
  driver.sendC2S(encodeTurnOffRunToWalk())
  driver.stepFrames(2)
  const pWalk = driver.observePlayer()
  driver.sendC2S(encodeWalkToLocation(pWalk.x + 2, pWalk.y))
  driver.stepFrames(10)
  driver.sendC2S(encodeWalkToUnit(C2S_UNIT_TYPE_MONSTER, nearNpc.unitId))
  driver.stepFrames(10)
  driver.sendC2S(encodeTurnOnWalkToRun())
  driver.stepFrames(2)

  // 6. Exit L1 -> L2 Blood Moor and exercise Shift stand-still & repeat skill casts (0x07, 0x0A, 0x0E, 0x11)!
  if (!walkToLevelCenter(driver, 2, 500)) {
    throw new Error(`Failed to walk from L1 to L2 Blood Moor (L${driver.currentAreaId})`)
  }
  const mon = exploreUntilHostile(driver, 2, 450)
  if (mon === undefined) throw new Error('No hostile monster found in L2 Blood Moor for Shift casts')
  driver.walkTo(mon.x, mon.y, {
    arrivalRadius: 7,
    maxFrames: 120,
    allowedLevelIds: new Set([2]),
  })
  driver.selectSkill('left', 36) // Fire Bolt
  driver.selectSkill('right', 38) // Charged Bolt
  driver.stepFrames(2)

  const pickLiveTarget = (): ObservedMonster => findNearestHostileInLevel(driver, 2) ?? mon
  const t1 = pickLiveTarget()
  driver.sendC2S(encodeShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, t1.unitId))
  driver.stepFrames(14)
  const t2 = pickLiveTarget()
  driver.sendC2S(encodeRepeatShiftLeftSkillOnUnit(C2S_UNIT_TYPE_MONSTER, t2.unitId))
  driver.stepFrames(14)
  const t3 = pickLiveTarget()
  driver.sendC2S(encodeShiftRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, t3.unitId))
  driver.stepFrames(14)
  const t4 = pickLiveTarget()
  driver.sendC2S(encodeRepeatShiftRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, t4.unitId))
  driver.stepFrames(14)

  driver.checkpointQuestLog()
  driver.stepFrames(4)
  console.log(
    `[k9-core-stats-walk-shift-misc] statPts=${statPts0}->${statPts1} hotkeys+chat+voice+intros+scroll+walk+shiftCasts@L2 (F${driver.frame})`,
  )
  return driver.finishAndExport('k9-core-stats-walk-shift-misc', {
    description:
      'K9-7 Stats, Walk/Run Toggles, Shift/Repeat Casts & Misc Protocol: C2S 0x3A stat spend, 0x51 hotkeys, 0x14/0x15/0x3F chat/voice, 0x4D/0x58/0x0B/0x12/0x3D/0x3E/0x4B misc, 0x54/0x01/0x02/0x53 walk/run, 0x07/0x0A/0x0E/0x11 Shift casts (#2101)',
  })
}

type ScenarioKey =
  | 'death'
  | 'merc-a2'
  | 'merc-a1-a3'
  | 'merc-a5'
  | 'socket-cube'
  | 'economy'
  | 'stats-misc'

const VALID_KEYS: ReadonlySet<string> = new Set<ScenarioKey>([
  'death',
  'merc-a2',
  'merc-a1-a3',
  'merc-a5',
  'socket-cube',
  'economy',
  'stats-misc',
])

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: ScenarioKey | undefined
  let runOracle = true
  let allowDiverged = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (!VALID_KEYS.has(val)) {
        throw new Error(`Invalid --only value "${val}" (expected ${[...VALID_KEYS].join('|')})`)
      }
      only = val as ScenarioKey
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
    readonly key: ScenarioKey
    readonly name: string
    readonly run: () => ReturnType<typeof recordDeathCorpse>
  }[] = [
    { key: 'death', name: 'k9-core-death-corpse', run: () => recordDeathCorpse(resolveAreaBootstrap) },
    { key: 'merc-a2', name: 'k9-core-merc-a2-lifecycle', run: () => recordMercA2Lifecycle(resolveAreaBootstrap) },
    { key: 'merc-a1-a3', name: 'k9-core-merc-a1-a3-hire', run: () => recordMercA1A3Hire(resolveAreaBootstrap) },
    { key: 'merc-a5', name: 'k9-core-merc-a5-and-reload', run: () => recordMercA5AndReload(resolveAreaBootstrap) },
    { key: 'socket-cube', name: 'k9-core-socket-runeword-cube', run: () => recordSocketRunewordCube(resolveAreaBootstrap) },
    { key: 'economy', name: 'k9-core-economy-belt-gold', run: () => recordEconomyBeltGold(resolveAreaBootstrap) },
    { key: 'stats-misc', name: 'k9-core-stats-walk-shift-misc', run: () => recordStatsWalkShiftMisc(resolveAreaBootstrap) },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const scratchDir = mkdtempSync(join(tmpdir(), 'k9-core-gameplay-rec-'))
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
              issue: 2101,
              cellId: job.name,
              group: 'K9-CORE',
              frozenAt: 'k9-issue-2101',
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
  console.error('[record-k9-core-gameplay] ERROR:', err instanceof Error ? err.stack ?? err.message : String(err))
  process.exitCode = 1
})
