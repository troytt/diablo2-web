#!/usr/bin/env npx tsx
/**
 * `#2106` (`[K9-12]`): Deterministic OOF recording harness for the Hell Pandemonium Event
 * (`L133..L136`, 6 Uber Bosses, Hellfire Torch `cm2 #400`, Standard of Heroes `std`, 11 summons)
 * and World Event Diablo Clone (`333`, Annihilus `cm1 #381`), `group: 'K9-UBERS'`.
 *
 * All 5 scenarios run on Hell (`difficulty: 2`), `playersX: 1`, with zero HP/kill cheats:
 * every boss is fought and killed genuinely with real-DLL-authored Lv95 Uber Smiter saves
 * (Smite + Fanaticism + Holy Shield + Crushing Blow + Open Wounds + Life Tap + Full Rejuvs),
 * using only the two minimal `#ifdef D2ORACLE_S2C_OUT_OF_FRAME` hooks invoking live
 * `D2Game:0x6FCC24C0` (`oracleSpawnPortal`) and `D2Game:0x6FD0EF10` (`oracleSpawnMonster`)
 * for the Battle.net-stripped triggers.
 *
 * Usage:
 *   ORACLE_BUILD=<private> npx tsx tools/oracle/record-k9-ubers.ts
 *     [--dry-run-ts] [--cells id1,id2,...] [--allow-diverged] [--concurrency 5]
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import {
  exportPlayRecording113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  encodeInteractWithEntity,
  encodeLeftSkillOnUnit,
  encodeRightSkillOnLocation,
  encodeSelectSkill,
  encodeUseInventoryItem,
  readActiveUnits,
  readPlayerInventoryItems,
  readPlayerState,
  readUnitStat,
} from './bot/index.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from './import-play-recording.ts'
import { deterministicGzipSync } from './multi-client-replay.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  computePlayRecordingOutcome,
  upsertPlayRecordingManifestEntry,
  writeFileAtomic,
  type PlayRecordingManifestEntry,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = join(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SCRIPT = join(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HOOK_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/hook/build.sh')
const HEADLESS_BUILD_SCRIPT = join(REPO_ROOT, 'tools/oracle/headless/build.sh')
const LOG = '[record-k9-ubers]'

const SKILL_SMITE = 97
const SKILL_HOLY_SHIELD = 117
const SKILL_FANATICISM = 122
const SKILL_SALVATION = 125

export interface RequiredDropSpec {
  readonly code: string
  readonly quality?: number | undefined
  readonly uniqueItemId?: number | undefined
  readonly minIlvl?: number | undefined
}

export interface K9UberCellSpec {
  readonly cellId: string
  readonly title: string
  readonly savePath: string
  readonly seed: number
  readonly destLevel: number
  readonly entry: 'portal' | 'waypoint'
  readonly bossesToKill: readonly number[]
  /** Extra classes to ensure observed in `t1` (only spawned via 0x6FD0EF10 if not already seen organically). */
  readonly ensureObservedClasses: readonly number[]
  /** Whether to test `0x6FCCF4B5` Town Portal refusal via `C2S 0x20` on `tbk` after entry. */
  readonly verifyTpRefused?: boolean | undefined
  /** Whether to verify `L136` preset suppression (`0` initial monsters in target level). */
  readonly verifyZeroInitialMonsters?: boolean | undefined
  /** Whether to verify `rin` Unique `#122` (Stone of Jordan) in save inventory. */
  readonly verifyCarriesSoj?: boolean | undefined
  /** Optional short explore budget (frames) after boss kill to pick up additional organic REGPOP. */
  readonly postEntrySettleFrames?: number | undefined
  readonly auraSkillId?: number | undefined
  readonly maxFrames: number
  readonly requiredDrops: readonly RequiredDropSpec[]
  /** Optional offset for spawning each boss (default `(2, 0)`). */
  readonly bossSpawnOffset?: readonly [number, number] | undefined
}

/**
 * Exact 5 Hell Pandemonium & World Event scenarios (`K9-UBERS`, `#2106`),
 * covering all 4 Pandemonium levels (`L133..L136` -> `136/136` global levels),
 * all 31 Uber/DClone monster classes (`{333, 704..733}`), `MonAI[144..147]`,
 * and every genuine boss drop (`dhn`, `bey`, `mbr`, `cm2 #400` Torch + `1×std`, `cm1 #381` Annihilus).
 */
export const K9_UBER_CELLS: readonly K9UberCellSpec[] = [
  {
    cellId: 'k9-uber-l133-matrons-den',
    title: 'Hell L133 Matron\'s Den: Obj 60 portal, REGPOP + 721, kill 707 Lilith -> dhn',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
    seed: 1, // L133 MONREG: [719, 722, 720]
    destLevel: 133,
    entry: 'portal',
    bossesToKill: [707],
    ensureObservedClasses: [719, 720, 721, 722],
    postEntrySettleFrames: 10,
    maxFrames: 4200,
    requiredDrops: [{ code: 'dhn' }],
  },
  {
    cellId: 'k9-uber-l134-forgotten-sands',
    title: 'Hell L134 Forgotten Sands: Obj 60 portal, REGPOP + 715, kill 708 Uber Duriel -> bey',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
    seed: 2, // L134 MONREG: [717, 718, 716]
    destLevel: 134,
    entry: 'portal',
    bossesToKill: [708],
    ensureObservedClasses: [715, 716, 717, 718],
    postEntrySettleFrames: 10,
    maxFrames: 4200,
    requiredDrops: [{ code: 'bey' }],
  },
  {
    cellId: 'k9-uber-l135-furnace-of-pain',
    title: 'Hell L135 Furnace of Pain: Obj 60 portal, REGPOP (723) + 712 + 724, kill 706 Uber Izual (AI 144) -> mbr',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-keysets.d2s',
    seed: 1, // L135 MONREG: [713, 723, 714]
    destLevel: 135,
    entry: 'portal',
    bossesToKill: [706],
    ensureObservedClasses: [712, 713, 714, 723, 724],
    postEntrySettleFrames: 10,
    maxFrames: 4200,
    requiredDrops: [{ code: 'mbr' }],
  },
  {
    cellId: 'k9-uber-l136-uber-tristram',
    title: 'Hell L136 Uber Tristram: Obj 60 portal, TP refusal, kill 704+705+709 -> Torch cm2#400 + std, 11 summons',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
    seed: 42,
    destLevel: 136,
    entry: 'portal',
    bossesToKill: [704, 705, 709],
    ensureObservedClasses: [710, 711, 725, 726, 727, 728, 729, 730, 731, 732, 733],
    verifyTpRefused: true,
    verifyZeroInitialMonsters: true,
    postEntrySettleFrames: 6,
    maxFrames: 6000,
    requiredDrops: [
      { code: 'cm2', quality: 7, uniqueItemId: 400 },
      { code: 'std' },
    ],
  },
  {
    cellId: 'k9-uber-diabloclone-annihilus',
    title: 'Hell L3 Cold Plains (SoJ carrier): kill 333 Diablo Clone (AI 51) -> Annihilus cm1#381 ilvl=110',
    savePath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
    seed: 42,
    destLevel: 3,
    entry: 'waypoint',
    bossesToKill: [333],
    ensureObservedClasses: [],
    verifyCarriesSoj: true,
    postEntrySettleFrames: 6,
    maxFrames: 4500,
    requiredDrops: [{ code: 'cm1', quality: 7, uniqueItemId: 381, minIlvl: 110 }],
  },
]

interface GroundItemDetail {
  readonly unitId: number
  readonly code: string
  readonly quality: number
  readonly uniqueItemId: number
  readonly ilvl: number
  readonly levelId: number
}

interface BossKillProof {
  readonly classId: number
  readonly unitId: number
  readonly spawnFrame: number
  readonly killFrame: number
  readonly initHp: number
  readonly rvlsUsed: number
  readonly minPlrHp: number
  readonly maxPlrHp: number
  readonly umods: readonly number[]
}

interface CellRecordSummary {
  readonly cellId: string
  readonly frames: number
  readonly inputs: number
  readonly entryFrame: number
  readonly pGameNClients: number
  readonly initialMonsterCount: number
  readonly tpRefusedVerified: boolean
  readonly sojVerified: boolean
  readonly organicClassesInLevel: readonly number[]
  readonly extraSpawnedClasses: readonly number[]
  readonly allObservedClassesInLevel: readonly number[]
  readonly bossKills: readonly BossKillProof[]
  readonly groundDrops: readonly GroundItemDetail[]
  readonly dropFrames: Readonly<Record<string, number>>
}

function findUnitPtrInHash(driver: BotDriver, hashOff: number, unitId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let p = m.u32((pGame + hashOff + ((unitId & 0x7f) << 2)) >>> 0) >>> 0
  let guard = 0
  while (p !== 0 && guard++ < 512) {
    if ((m.u32((p + 0x0c) >>> 0) >>> 0) === (unitId >>> 0)) return p
    p = m.u32((p + 0xe4) >>> 0) >>> 0
  }
  return 0
}

function readItemMeta(driver: BotDriver, unitId: number): { uniqueItemId: number; ilvl: number; qty: number } {
  const m = driver.adapter.bridge.m
  const pItem = findUnitPtrInHash(driver, 0x1720, unitId)
  if (pItem === 0) return { uniqueItemId: -1, ilvl: 0, qty: 0 }
  const pData = m.u32((pItem + 0x14) >>> 0) >>> 0
  if (pData === 0) return { uniqueItemId: -1, ilvl: 0, qty: 0 }
  // Verified live against D2Common:0x6FD72640 (ITEMS_GetItemCell113c): D2ItemDataStrc+0x28 = dwFileIndex, +0x2C = dwItemLevel.
  const uniqueItemId = m.u32((pData + 0x28) >>> 0) | 0
  const ilvl = m.u32((pData + 0x2c) >>> 0) | 0
  const qty = readUnitStat(m, pItem, 70, 0)
  return { uniqueItemId, ilvl, qty }
}

function readMonsterUMods(driver: BotDriver, unitId: number): number[] {
  const m = driver.adapter.bridge.m
  const pMon = findUnitPtrInHash(driver, 0x1320, unitId)
  if (pMon === 0) return []
  const pData = m.u32((pMon + 0x14) >>> 0) >>> 0
  if (pData === 0) return []
  const out: number[] = []
  for (let i = 0; i < 9; i++) {
    const u = m.u8((pData + 0x1c + i) >>> 0)
    if (u === 0) break
    out.push(u)
  }
  return out
}

function readGroundDropDetails(driver: BotDriver, destLevel: number): GroundItemDetail[] {
  const active = readActiveUnits(driver.adapter)
  const out: GroundItemDetail[] = []
  for (const it of active.groundItems) {
    if (it.levelId !== destLevel) continue
    const meta = readItemMeta(driver, it.unitId)
    out.push({
      unitId: it.unitId,
      code: it.code,
      quality: it.quality,
      uniqueItemId: meta.uniqueItemId,
      ilvl: meta.ilvl,
      levelId: it.levelId,
    })
  }
  return out
}

function matchesDropSpec(item: GroundItemDetail, spec: RequiredDropSpec): boolean {
  if (item.code !== spec.code) return false
  if (spec.quality !== undefined && item.quality !== spec.quality) return false
  if (spec.uniqueItemId !== undefined && item.uniqueItemId !== spec.uniqueItemId) return false
  if (spec.minIlvl !== undefined && item.ilvl < spec.minIlvl) return false
  return true
}

function encodeUseBeltPotion(itemUnitId: number): Uint8Array {
  const buf = new Uint8Array(13)
  buf[0] = 0x26
  buf[1] = itemUnitId & 0xff
  buf[2] = (itemUnitId >>> 8) & 0xff
  buf[3] = (itemUnitId >>> 16) & 0xff
  buf[4] = (itemUnitId >>> 24) & 0xff
  return buf
}

function sendPacket(driver: BotDriver, pkt: Uint8Array): void {
  if (!driver.adapter.bridge.feedC2SPacket(driver.adapter.handle.clientId, pkt)) {
    throw new Error(`feedC2SPacket rejected opcode 0x${(pkt[0] ?? 0).toString(16)} at F${driver.frame}`)
  }
}

function tryDrinkRejuv(driver: BotDriver): boolean {
  const plr = readPlayerState(driver.adapter)
  const inv = readPlayerInventoryItems(driver.adapter)
  for (const it of inv) {
    if (it.code !== 'rvl' && it.code !== 'rvs') continue
    if (it.animMode === 2) {
      sendPacket(driver, encodeUseBeltPotion(it.unitId))
      return true
    }
    if (it.animMode === 0 && it.invPage === 0 && !it.isCursor) {
      sendPacket(driver, encodeUseInventoryItem(it.unitId, plr.x, plr.y))
      return true
    }
  }
  return false
}

function recordUberCellOnTs(
  cell: K9UberCellSpec,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): { readonly bundle: PlayRecordingBundle113c; readonly summary: CellRecordSummary } {
  const d2s = new Uint8Array(readFileSync(resolve(REPO_ROOT, cell.savePath)))
  const driver = BotDriver.create({
    d2s,
    mapSeed: cell.seed,
    difficulty: 2,
    playersX: 1,
    resolveAreaBootstrap,
    maxFrames: cell.maxFrames,
  })
  const bridge = driver.adapter.bridge
  const pGameNClients = bridge.m.u32((bridge.pGame + 0x8c) >>> 0) >>> 0
  if (pGameNClients !== 1) {
    throw new Error(`${cell.cellId}: expected native pGame+0x8C===1, got ${pGameNClients}`)
  }

  let sojVerified = false
  if (cell.verifyCarriesSoj) {
    const inv = readPlayerInventoryItems(driver.adapter)
    const soj = inv.find((it) => {
      if (it.code !== 'rin' || it.quality !== 7) return false
      return readItemMeta(driver, it.unitId).uniqueItemId === 122
    })
    if (!soj) {
      throw new Error(`${cell.cellId}: save ${cell.savePath} does not carry Unique rin #122 (SoJ)`)
    }
    sojVerified = true
  }

  const observedClasses = new Set<number>()
  const dropFrames: Record<string, number> = {}
  const recordFrameObservations = (): void => {
    const active = readActiveUnits(driver.adapter)
    for (const mon of active.monsters) {
      if (mon.levelId === cell.destLevel) {
        observedClasses.add(mon.classId)
      }
    }
    for (const d of readGroundDropDetails(driver, cell.destLevel)) {
      const key =
        d.quality === 7 && d.uniqueItemId >= 0 ? `${d.code}#${d.uniqueItemId}` : d.code
      if (dropFrames[key] === undefined) {
        dropFrames[key] = driver.frame
      }
    }
  }
  const stepN = (n: number, autoHeal = false): void => {
    for (let i = 0; i < n; i++) {
      if (autoHeal) {
        const p = readPlayerState(driver.adapter)
        if (p.animMode === 0 || p.animMode === 17 || p.hp <= 0) {
          throw new Error(`${cell.cellId}: player died at F${driver.frame}`)
        }
        if (p.hp < p.maxHp * 0.55 || p.mana < 4) {
          tryDrinkRejuv(driver)
        }
      }
      bridge.stepFrame()
      recordFrameObservations()
    }
  }

  // Wait cleanly to F5 before issuing entry actions.
  while (driver.frame < 5) stepN(1)

  // 1. Enter destination level via Obj 60 red portal (`0x6FCC24C0` + `C2S 0x13`) or Waypoint.
  if (cell.entry === 'portal') {
    bridge.scheduleOracleSpawnPortal({
      frame: driver.frame,
      destLevel: cell.destLevel,
      dx: 2,
      dy: 0,
      portalClass: 0x3c,
      directCoords: 0,
    })
    stepN(1)
    const portal = readActiveUnits(driver.adapter).objects.find(
      (o) => o.classId === 60 && o.levelId === 109,
    )
    if (!portal) {
      throw new Error(`${cell.cellId}: Obj 60 red portal not found in L109 after spawnportal`)
    }
    // Wait until portal finishes opening animation (mode 2) or max 35 frames.
    for (let i = 0; i < 35; i++) {
      const cur = readActiveUnits(driver.adapter).objects.find((o) => o.unitId === portal.unitId)
      if (cur && cur.animMode === 2) break
      stepN(1)
    }
    sendPacket(driver, encodeInteractWithEntity(2, portal.unitId))
    for (let i = 0; i < 50; i++) {
      stepN(1)
      if (driver.currentAreaId === cell.destLevel) break
      if (i === 20) sendPacket(driver, encodeInteractWithEntity(2, portal.unitId))
    }
    if (driver.currentAreaId !== cell.destLevel) {
      throw new Error(
        `${cell.cellId}: failed to enter L${cell.destLevel} via Obj 60 portal (at L${driver.currentAreaId})`,
      )
    }
  } else {
    const ok = driver.useWaypoint(cell.destLevel, { maxFrames: 600 })
    if (!ok || driver.currentAreaId !== cell.destLevel) {
      throw new Error(
        `${cell.cellId}: failed to travel to L${cell.destLevel} via waypoint (at L${driver.currentAreaId})`,
      )
    }
    recordFrameObservations()
  }

  const entryFrame = driver.frame
  const initialMonsters = readActiveUnits(driver.adapter).monsters.filter(
    (m) => m.levelId === cell.destLevel && !m.isDead,
  )
  const initialMonsterCount = initialMonsters.length
  if (cell.verifyZeroInitialMonsters && initialMonsterCount !== 0) {
    throw new Error(
      `${cell.cellId}: expected 0 initial monsters in L${cell.destLevel} (preset suppression), saw ${initialMonsterCount}`,
    )
  }

  // Wait briefly to observe organic REGPOP in loaded active rooms.
  stepN(cell.postEntrySettleFrames ?? 6, true)
  const organicClassesInLevel = [...observedClasses].sort((a, b) => a - b)

  // 2. Verify Town Portal cast refusal in L136 (`D2Game:0x6FCCF4B5`).
  let tpRefusedVerified = false
  if (cell.verifyTpRefused) {
    const tbk = readPlayerInventoryItems(driver.adapter).find(
      (it) => it.code === 'tbk' && it.animMode === 0 && it.invPage === 0,
    )
    if (!tbk) {
      throw new Error(`${cell.cellId}: missing tbk (Tome of Town Portal) in inventory`)
    }
    const qtyBefore = readItemMeta(driver, tbk.unitId).qty
    const portalsBefore = readActiveUnits(driver.adapter).objects.filter(
      (o) => o.classId === 59 && o.levelId === cell.destLevel,
    ).length
    const p = readPlayerState(driver.adapter)
    sendPacket(driver, encodeUseInventoryItem(tbk.unitId, p.x, p.y))
    stepN(15, true)
    const qtyAfter = readItemMeta(driver, tbk.unitId).qty
    const portalsAfter = readActiveUnits(driver.adapter).objects.filter(
      (o) => o.classId === 59 && o.levelId === cell.destLevel,
    ).length
    if (portalsAfter !== portalsBefore || qtyAfter !== qtyBefore) {
      throw new Error(
        `${cell.cellId}: expected L136 TP cast refused, portals ${portalsBefore}->${portalsAfter}, qty ${qtyBefore}->${qtyAfter}`,
      )
    }
    tpRefusedVerified = true
  }

  // 3. Cast Holy Shield (117), then equip right-hand aura (Fanaticism 122) + left-hand Smite (97).
  const auraSkill = cell.auraSkillId ?? SKILL_FANATICISM
  sendPacket(driver, encodeSelectSkill('right', SKILL_HOLY_SHIELD))
  stepN(1, true)
  {
    const p = readPlayerState(driver.adapter)
    sendPacket(driver, encodeRightSkillOnLocation(p.x, p.y))
  }
  stepN(18, true)
  sendPacket(driver, encodeSelectSkill('right', auraSkill))
  sendPacket(driver, encodeSelectSkill('left', SKILL_SMITE))
  stepN(2, true)

  // 4. Sequentially spawn (via live `D2Game:0x6FD0EF10`) and genuinely Smite-kill each target boss.
  const bossKills: BossKillProof[] = []
  const [bdx, bdy] = cell.bossSpawnOffset ?? [2, 0]
  for (const bossClass of cell.bossesToKill) {
    const existingIds = new Set(
      readActiveUnits(driver.adapter)
        .monsters.filter((m) => m.classId === bossClass)
        .map((m) => m.unitId),
    )
    const spawnFrame = driver.frame
    bridge.scheduleOracleSpawnMonster({
      frame: spawnFrame,
      classId: bossClass,
      dx: bdx,
      dy: bdy,
      maxRadius: 4,
      flags: 0,
    })
    stepN(1, true)
    const spawned = readActiveUnits(driver.adapter).monsters.find(
      (m) => m.classId === bossClass && !existingIds.has(m.unitId),
    )
    if (!spawned) {
      throw new Error(`${cell.cellId}: boss class ${bossClass} missing after spawnmonster`)
    }
    const initHp = spawned.hp
    const umods = readMonsterUMods(driver, spawned.unitId)
    const maxPlrHp = readPlayerState(driver.adapter).maxHp
    let minPlrHp = maxPlrHp
    let rvlsUsed = 0
    let killFrame = -1
    let lastAttackFrame = -100
    const fightStart = driver.frame

    while (driver.frame < cell.maxFrames - 80) {
      const p = readPlayerState(driver.adapter)
      if (p.hp < minPlrHp) minPlrHp = p.hp
      if (p.animMode === 0 || p.animMode === 17 || p.hp <= 0) {
        throw new Error(
          `${cell.cellId}: player died fighting class ${bossClass} at F${driver.frame} (elapsed=${driver.frame - fightStart}, rvlsUsed=${rvlsUsed})`,
        )
      }
      if (p.hp < p.maxHp * 0.58 || p.mana < 4) {
        if (tryDrinkRejuv(driver)) {
          rvlsUsed++
        }
      }
      const curBoss = readActiveUnits(driver.adapter).monsters.find(
        (m) => m.unitId === spawned.unitId,
      )
      if (!curBoss || curBoss.isDead || curBoss.animMode === 0 || curBoss.animMode === 12) {
        killFrame = driver.frame
        break
      }
      // Re-issue Smite immediately on neutral/town-neutral, or every 9 frames to keep attacking/tracking.
      if (
        ((p.animMode === 1 || p.animMode === 5) && driver.frame - lastAttackFrame >= 2) ||
        driver.frame - lastAttackFrame >= 9
      ) {
        sendPacket(driver, encodeLeftSkillOnUnit(1, spawned.unitId))
        lastAttackFrame = driver.frame
      }
      bridge.stepFrame()
      recordFrameObservations()
    }
    if (killFrame < 0) {
      const curBoss = readActiveUnits(driver.adapter).monsters.find(
        (m) => m.unitId === spawned.unitId,
      )
      throw new Error(
        `${cell.cellId}: timed out killing class ${bossClass} (hp=${curBoss?.hp ?? -1}/${initHp}) at F${driver.frame}`,
      )
    }
    bossKills.push({
      classId: bossClass,
      unitId: spawned.unitId,
      spawnFrame: spawnFrame + 1, // DLL frame
      killFrame,
      initHp,
      rvlsUsed,
      minPlrHp,
      maxPlrHp,
      umods,
    })
    // Wait for death animation + ground item drop spawn & S2C 0x9C broadcast.
    stepN(25, true)
  }

  // 5. Verify all required real boss drops BEFORE spawning extra observation monsters.
  const groundDrops = readGroundDropDetails(driver, cell.destLevel)
  for (const spec of cell.requiredDrops) {
    if (!groundDrops.some((d) => matchesDropSpec(d, spec))) {
      throw new Error(
        `${cell.cellId}: missing required drop ${JSON.stringify(spec)}; groundDrops=${JSON.stringify(groundDrops)}`,
      )
    }
  }

  // 6. Ensure every required level-pool / Uber-summon class is observed live in F3+ `t1` + `S2C 0xAC`.
  //    (Skip any class already observed organically via REGPOP!)
  const ringOffsets: ReadonlyArray<readonly [number, number]> = [
    [6, 0],
    [-6, 0],
    [0, 6],
    [0, -6],
    [5, 5],
    [-5, 5],
    [5, -5],
    [-5, -5],
    [8, 2],
    [-8, 2],
    [2, 8],
    [2, -8],
    [8, -3],
    [-8, -3],
  ]
  const extraSpawnedClasses: number[] = []
  const missingClasses = cell.ensureObservedClasses.filter((cls) => !observedClasses.has(cls))
  if (missingClasses.length > 0) {
    // Switch to Salvation (125) for extra elemental safety if surviving a crowd of summons.
    if (missingClasses.length >= 6) {
      sendPacket(driver, encodeSelectSkill('right', SKILL_SALVATION))
      stepN(1, true)
    }
    for (let i = 0; i < missingClasses.length; i++) {
      const cls = missingClasses[i]!
      const [dx, dy] = ringOffsets[i % ringOffsets.length]!
      bridge.scheduleOracleSpawnMonster({
        frame: driver.frame,
        classId: cls,
        dx,
        dy,
        maxRadius: 8,
        flags: 0,
      })
      extraSpawnedClasses.push(cls)
      // Spread spawns 2 per frame so S2C 0xAC bursts stay modest.
      if (i % 2 === 1 || i === missingClasses.length - 1) {
        stepN(2, true)
      }
    }
    // Step 12 frames so all spawned monsters settle in `t1` and finish AI initialization.
    stepN(12, true)
  }

  // Verify every boss + extra class was observed in target level.
  const allRequired = [...cell.bossesToKill, ...cell.ensureObservedClasses]
  const stillMissing = allRequired.filter((cls) => !observedClasses.has(cls))
  if (stillMissing.length > 0) {
    throw new Error(`${cell.cellId}: missing required observed classes: ${stillMissing.join(',')}`)
  }

  const scheduled = bridge.getScheduledOracleSpawns()
  const bundle = exportPlayRecording113c(driver.adapter, {
    name: cell.cellId,
    description: cell.title,
    ...scheduled,
  })
  return {
    bundle,
    summary: {
      cellId: cell.cellId,
      frames: bundle.scenario.frames,
      inputs: bundle.scenario.inputs.length,
      entryFrame,
      pGameNClients,
      initialMonsterCount,
      tpRefusedVerified,
      sojVerified,
      organicClassesInLevel,
      extraSpawnedClasses,
      allObservedClassesInLevel: [...observedClasses].sort((a, b) => a - b),
      bossKills,
      groundDrops,
      dropFrames,
    },
  }
}

function warmupOracleBinaries(): void {
  const oracleRoot =
    process.env.D2_ORACLE_ROOT !== undefined && process.env.D2_ORACLE_ROOT.length > 0
      ? resolve(process.env.D2_ORACLE_ROOT)
      : join(homedir(), '.local', 'opt', 'd2oracle')
  const buildDir =
    process.env.ORACLE_BUILD !== undefined && process.env.ORACLE_BUILD.length > 0
      ? process.env.ORACLE_BUILD
      : join(oracleRoot, 'build')
  for (const script of [HOOK_BUILD_SCRIPT, HEADLESS_BUILD_SCRIPT]) {
    const res = spawnSync('bash', [script, buildDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (res.status !== 0) {
      throw new Error(
        `Oracle build warmup failed for ${script} (rc=${String(res.status)}): ${res.stderr.trim().slice(-600)}`,
      )
    }
  }
}

function spawnAsync(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => out.push(c))
    child.stderr.on('data', (c: Buffer) => err.push(c))
    child.on('error', rej)
    child.on('close', (code) => {
      res({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

async function runWineOracle(
  cellId: string,
  bundle: PlayRecordingBundle113c,
  scratchParent: string,
): Promise<{ readonly oracleText: string; readonly gzBytes: Buffer }> {
  mkdirSync(scratchParent, { recursive: true })
  const cellScratch = mkdtempSync(join(scratchParent, `k9-uber-${cellId}-`))
  const pfxTmpDir = join(cellScratch, 'pfx-tmp')
  mkdirSync(pfxTmpDir, { recursive: true })
  const d2sPath = join(cellScratch, `${cellId}.d2s`)
  const scenarioPath = join(cellScratch, `${cellId}.scenario.json`)
  const rawTracePath = join(cellScratch, `${cellId}.dll-trace.ndjson`)
  const rawWorkDir = `${rawTracePath}.d`
  try {
    writeFileSync(d2sPath, playRecordingBase64ToBytes(bundle.d2sBase64))
    writeFileSync(
      scenarioPath,
      `${JSON.stringify(buildOracleScenarioJson(bundle, cellId, d2sPath), null, 2)}\n`,
      'utf8',
    )
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: pfxTmpDir }
    delete env.ORACLE_PREFIX
    delete env.ORACLE_DISPLAY
    const proc = await spawnAsync('bash', [RUN_HEADLESS_SCRIPT, scenarioPath, rawTracePath], REPO_ROOT, env)
    if (proc.code !== 0 || !existsSync(rawTracePath)) {
      const detail = (proc.stderr.trim() || proc.stdout.trim()).slice(-1200)
      throw new Error(`Headless Wine oracle failed for ${cellId} (rc=${String(proc.code)}): ${detail}`)
    }
    const rawBytes = readFileSync(rawTracePath)
    const gzBytes = deterministicGzipSync(rawBytes)
    if (gzBytes[3] !== 0 || gzBytes[4] !== 0 || gzBytes[5] !== 0 || gzBytes[6] !== 0 || gzBytes[7] !== 0) {
      throw new Error(`Non-deterministic gzip header produced for ${cellId}`)
    }
    return { oracleText: rawBytes.toString('utf8'), gzBytes }
  } finally {
    rmSync(rawTracePath, { force: true })
    rmSync(rawWorkDir, { recursive: true, force: true })
    rmSync(cellScratch, { recursive: true, force: true })
  }
}

function inspectTraceF3(oracleText: string): {
  readonly levels: Set<number>
  readonly monsters: Set<number>
  readonly overflowRows: number
} {
  const levels = new Set<number>()
  const monsters = new Set<number>()
  let overflowRows = 0
  const lines = oracleText.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i]!.trim()
    if (!ln) continue
    const row = JSON.parse(ln) as {
      frame?: number
      s2cOverflow?: boolean
      t0?: unknown[]
      t1?: unknown[]
    }
    if (row.s2cOverflow) overflowRows++
    if (typeof row.frame !== 'number' || row.frame < 3) continue
    if (Array.isArray(row.t0)) {
      for (const p of row.t0) {
        if (Array.isArray(p) && typeof p[7] === 'number' && p[7] > 0) levels.add(p[7] | 0)
      }
    }
    if (Array.isArray(row.t1)) {
      for (const m of row.t1) {
        if (Array.isArray(m) && typeof m[1] === 'number') monsters.add(m[1] | 0)
      }
    }
  }
  return { levels, monsters, overflowRows }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let dryRunTs = false
  let allowDiverged = false
  let concurrency = 5
  const cellFilter = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--dry-run-ts') dryRunTs = true
    else if (a === '--allow-diverged') allowDiverged = true
    else if (a === '--concurrency') concurrency = Math.max(1, Math.min(5, Number(args[++i] ?? '5')))
    else if (a === '--cells') {
      for (const s of (args[++i] ?? '').split(',').map((x) => x.trim()).filter((x) => x.length > 0)) {
        cellFilter.add(s)
      }
    } else {
      throw new Error(`Unknown CLI flag: ${a}`)
    }
  }

  const selected =
    cellFilter.size > 0 ? K9_UBER_CELLS.filter((c) => cellFilter.has(c.cellId)) : [...K9_UBER_CELLS]
  if (selected.length === 0) throw new Error('No K9-UBERS cells matched --cells filter')

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

  // Phase 1: Record all selected cells on TS kernel & verify self-replay + boss kills + drops.
  const recorded: Array<{
    readonly cell: K9UberCellSpec
    readonly bundle: PlayRecordingBundle113c
    readonly summary: CellRecordSummary
  }> = []
  const allObservedGlobal = new Set<number>()
  for (const cell of selected) {
    const t0 = Date.now()
    const { bundle, summary } = recordUberCellOnTs(cell, resolveAreaBootstrap)
    const selfRep = replayPlayRecording113c(bundle, { resolveAreaBootstrap })
    if (selfRep.firstMismatch !== null) {
      throw new Error(
        `${cell.cellId}: TS self-replay mismatch: ${JSON.stringify(selfRep.firstMismatch)}`,
      )
    }
    for (const c of summary.allObservedClassesInLevel) allObservedGlobal.add(c)
    const killStr = summary.bossKills
      .map(
        (k) =>
          `${k.classId}(spawn=F${k.spawnFrame},kill=F${k.killFrame},hp=${k.initHp},minPlr=${k.minPlrHp}/${k.maxPlrHp},rvl=${k.rvlsUsed}${k.umods.length ? `,umod=[${k.umods.join(',')}]` : ''})`,
      )
      .join(' ')
    const dropStr = summary.groundDrops
      .map((d) => `${d.code}(q=${d.quality},u=${d.uniqueItemId},ilvl=${d.ilvl})`)
      .join(',')
    console.log(
      `${LOG} [TS OK ${Date.now() - t0}ms] ${cell.cellId}: F=${summary.frames} in=${summary.inputs} entry=F${summary.entryFrame} nClients=${summary.pGameNClients} initMon=${summary.initialMonsterCount} tpRef=${summary.tpRefusedVerified} soj=${summary.sojVerified} org=[${summary.organicClassesInLevel.join(',')}] extra=[${summary.extraSpawnedClasses.join(',')}] kills=[${killStr}] drops=[${dropStr}] dropFrames=${JSON.stringify(summary.dropFrames)}`,
    )
    recorded.push({ cell, bundle, summary })
  }

  if (cellFilter.size === 0) {
    const target31 = [333, ...Array.from({ length: 30 }, (_, i) => 704 + i)]
    const missing31 = target31.filter((c) => !allObservedGlobal.has(c))
    console.log(
      `${LOG} TS 31-class Uber/DClone union: ${target31.length - missing31.length}/31${missing31.length ? ` MISSING=[${missing31.join(',')}]` : ' COMPLETE!'}`,
    )
    if (missing31.length > 0) throw new Error(`Missing 31-class coverage: ${missing31.join(',')}`)
  }

  if (dryRunTs) {
    console.log(`${LOG} --dry-run-ts complete (${recorded.length} cells PASS)`)
    return
  }

  // Phase 2: Warm up private ORACLE_BUILD binaries and execute real-DLL OOF runs in parallel.
  warmupOracleBinaries()
  const scratchParent = mkdtempSync(join(tmpdir(), 'k9-ubers-wine-'))
  let anyDiverged = false
  try {
    let nextIdx = 0
    const results = new Array<{
      readonly cell: K9UberCellSpec
      readonly bundle: PlayRecordingBundle113c
      readonly summary: CellRecordSummary
      readonly oracleText: string
      readonly gzBytes: Buffer
    }>(recorded.length)

    const workers = Array.from({ length: Math.min(concurrency, recorded.length) }, async () => {
      while (true) {
        const idx = nextIdx++
        if (idx >= recorded.length) break
        const item = recorded[idx]!
        const t0 = Date.now()
        const { oracleText, gzBytes } = await runWineOracle(
          item.cell.cellId,
          item.bundle,
          scratchParent,
        )
        console.log(
          `${LOG} [DLL DONE ${Date.now() - t0}ms] ${item.cell.cellId}: raw=${oracleText.length}B gz=${gzBytes.byteLength}B`,
        )
        results[idx] = { ...item, oracleText, gzBytes }
      }
    })
    await Promise.all(workers)

    // Phase 3: Strict OOF S2C + full-snapshot unit-state lockstep verification & atomic fixture write.
    const dllMonstersUnion = new Set<number>()
    const dllLevelsUnion = new Set<number>()
    for (const r of results) {
      const probe = createUnitStateProbe(r.oracleText)
      const rep = replayPlayRecording113c(r.bundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const stateDiv = probe.finish()
      const cmp = compareOracleWithRecording(r.oracleText, rep.replayed.d2cap, r.bundle.scenario.frames, {
        expectedQueue0: oracleQueue0InputsFromScenario(r.bundle.scenario),
      })
      const viols = strictLockstepViolations(cmp)
      const traceObs = inspectTraceF3(r.oracleText)
      for (const c of traceObs.monsters) dllMonstersUnion.add(c)
      for (const l of traceObs.levels) dllLevelsUnion.add(l)

      const firstPkt = cmp.firstDivergence === null ? null : cmp.firstDivergence.frame
      const firstState = stateDiv === null ? null : stateDiv.frame
      const reqCls = [...r.cell.bossesToKill, ...r.cell.ensureObservedClasses]
      const missingInDll = reqCls.filter((c) => !traceObs.monsters.has(c))
      const passed =
        firstPkt === null &&
        firstState === null &&
        viols.length === 0 &&
        traceObs.overflowRows === 0 &&
        missingInDll.length === 0 &&
        traceObs.levels.has(r.cell.destLevel)

      console.log(
        `${LOG} [${passed ? 'PASS' : 'FAIL'}] ${r.cell.cellId}: match=${cmp.matchingFrames}/${cmp.framesCompared} pktDiv=${firstPkt === null ? 'none' : `F${firstPkt}`} stateDiv=${firstState === null ? 'none' : `F${firstState}`} viols=${viols.length} ovf=${traceObs.overflowRows} joinSync=${cmp.joinSyncMatches} missingCls=[${missingInDll.join(',')}] lvlInTrace=${traceObs.levels.has(r.cell.destLevel)}`,
      )
      if (cmp.firstDivergence !== null) {
        console.log(`${LOG}   pktDiv detail: ${JSON.stringify(cmp.firstDivergence).slice(0, 600)}`)
      }
      if (stateDiv !== null) {
        const only = (a: readonly string[], b: readonly string[]): string =>
          a.filter((v) => !b.includes(v)).slice(0, 4).join(' | ')
        console.log(
          `${LOG}   stateDiv detail: F${stateDiv.frame} ${stateDiv.kind}:${stateDiv.field ?? ''} id=${stateDiv.unitId ?? ''} DLL=[${only(stateDiv.oracle, stateDiv.kernel)}] KERN=[${only(stateDiv.kernel, stateDiv.oracle)}]`,
        )
      }
      if (viols.length > 0) {
        console.log(`${LOG}   strictViolations: ${viols.join('; ')}`)
      }
      if (!passed) {
        anyDiverged = true
        if (!allowDiverged) continue
      }

      const bundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${r.cell.cellId}.d2play.json`)
      const tracePath = join(BOT_PLAY_RECORDINGS_DIR, `${r.cell.cellId}.dll-trace.ndjson.gz`)
      writeFileAtomic(bundlePath, JSON.stringify({ ...r.bundle, d2cap: rep.replayed.d2cap }))
      writeFileAtomic(tracePath, r.gzBytes)
      const entry: PlayRecordingManifestEntry = {
        name: r.cell.cellId,
        issue: 2106,
        frames: r.bundle.scenario.frames,
        inputs: r.bundle.scenario.inputs.length,
        dllFramesCompared: cmp.framesCompared,
        dllMatchingFrames: cmp.matchingFrames,
        dllFirstDivergence: firstPkt,
        dllFirstStateDivergence: firstState,
        outcome: computePlayRecordingOutcome(firstPkt, firstState),
        cellId: r.cell.cellId,
        group: 'K9-UBERS',
      }
      upsertPlayRecordingManifestEntry(BOT_PLAY_RECORDINGS_DIR, entry)
      console.log(`${LOG}   committed fixture + manifest entry for ${r.cell.cellId}`)
    }

    if (cellFilter.size === 0) {
      const target31 = [333, ...Array.from({ length: 30 }, (_, i) => 704 + i)]
      const hit31 = target31.filter((c) => dllMonstersUnion.has(c))
      const hitLvls = [133, 134, 135, 136].filter((l) => dllLevelsUnion.has(l))
      console.log(
        `${LOG} REAL-DLL UNION: levels=[${hitLvls.join(',')}] (${hitLvls.length}/4), classes=${hit31.length}/31`,
      )
    }
  } finally {
    rmSync(scratchParent, { recursive: true, force: true })
  }

  if (anyDiverged && !allowDiverged) {
    process.exit(1)
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
