/**
 * Pure Diablo II v1.13c binary-exact kernel evaluators for Milestone 33 [K2]
 * D2TV vector suites: MONSPAWN, TCDROP, and ITEMGEN.
 *
 * Operates exclusively on Memory113c and canonical DATATBLS tables via
 * manifest-bound kernel ports without runtime host I/O or host globals.
 */

import { DRLG_GetActNoFromLevelId113c } from '../common/drlg/drlg.ts'
import { DATATBLS_HydrateItemsLinkerFromItemsTxt113c } from '../common/fog-linker-113c.ts'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
} from '../common/inline-helpers.ts'
import { imul32, sdiv32 } from '../common/int-math.ts'
import {
  ITEMS_GetAutoAffix113c,
  ITEMS_GetCommandFlags113c,
  ITEMS_GetItemCell113c,
  ITEMS_GetItemQuality113c,
  ITEMS_GetMagicPrefix113c,
  ITEMS_GetMagicSuffix113c,
  ITEMS_GetRarePrefix113c,
  ITEMS_GetRareSuffix113c,
  ITEMS_SerializeItemToBuffer113c,
} from '../common/items.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../common/statlist.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'
import { DATATBLS_GetItemRatioTxtRecord113c } from '../tables/datatbls-113c.ts'
import {
  DATATBLS_GetItemsTxtRecordMemPort113c,
  ITEMS_CheckItemTypeIdMemPort113c,
} from '../common/k0-d2common-memports.ts'
import { DATATBLS_GetItemIdFromItemCode113c } from '../tables/item-tbls-113c.ts'
import { DATATBLS_GetLevelsTxtRecord113c } from '../tables/lvl-tbls-113c.ts'
import { DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c } from '../tables/monster-tbls-113c.ts'
import { SUNIT_GetServerUnit113c } from './game-strc.ts'
import { MONREG_SelectRegionMonsterTypes_6FCEA760_113c } from './k2-w5b6-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  initD2GameGlobalsInMem113c,
  MONREG_GenerateOutfitVariants113c,
  REGPOP_PopulateRoomMonsters113c,
  SEED_RollLimitedFast113c,
} from './regpop-spawn-113c.ts'
import {
  D2GAME_CreateItemEx_6FC31490_113c,
  ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c,
} from './k2-real-itemdrop-113c.ts'
import { EVENT_InitTimerQueue113c } from './timer-wheel.ts'

export interface MonSpawnVectorInput113c {
  readonly initGameSeedLo: number
  readonly initGameSeedHi: number
  readonly initRoomSeedLo: number
  readonly initRoomSeedHi: number
  readonly levelId: number
  readonly difficulty: number
  readonly bExpansion: number
  readonly nPlayers: number
  readonly roomsVisited: number
  readonly totalRooms: number
  readonly spawnedBosses: number
  readonly roomSubW: number
  readonly roomSubH: number
}

export interface MonSpawnVectorOutput113c {
  readonly poolCount: number
  readonly totalRarity: number
  readonly slot0ClassId: number
  readonly spawnedTotal: number
  readonly normalPackMembers: number
  readonly partyMinions: number
  readonly uniqueBosses: number
  readonly bossMinions: number
  readonly champions: number
  readonly finalSpawnedBosses: number
  readonly finalRoomsPopulated: number
  readonly monRegSpawnCount: number
  readonly seqBytes: Uint8Array
  readonly outGameSeedLo: number
  readonly outGameSeedHi: number
  readonly outRoomSeedLo: number
  readonly outRoomSeedHi: number
}

function sx16(v: number): number {
  return (v << 16) >> 16
}

function stepSeed64(m: Memory113c, pSeed: number): number {
  const lo = m.u32(pSeed >>> 0) >>> 0
  const hi = m.u32((pSeed + 4) >>> 0) >>> 0
  const prod = BigInt(lo) * 0x6ac690c5n + BigInt(hi)
  const newLo = Number(prod & 0xffffffffn) >>> 0
  const newHi = Number((prod >> 32n) & 0xffffffffn) >>> 0
  m.setU32(pSeed >>> 0, newLo)
  m.setU32((pSeed + 4) >>> 0, newHi)
  return newLo
}

function rollSeedLimited(m: Memory113c, pSeed: number, nMax: number): number {
  const maxS = nMax | 0
  if (maxS <= 0) return 0
  const newLo = stepSeed64(m, pSeed)
  const maxU = maxS >>> 0
  if ((maxU & ((maxU - 1) >>> 0)) === 0) {
    return (newLo & ((maxU - 1) >>> 0)) | 0
  }
  return ((newLo >>> 0) % maxU) | 0
}

const D2GAME_DEFAULT_BASE_UMOD_IDS_6FD1CE7C: readonly number[] = [1, 2, 3, 4]
const D2GAME_MONUMOD_HANDLER_TABLE_6FD2E550: readonly (readonly [number, number])[] = [
  [1, 0x6fc43020],
  [2, 0x6fc42fa0],
  [4, 0x6fc41e80],
  [5, 0x6fc42bc0],
  [6, 0x6fc42880],
  [8, 0x6fc41be0],
  [9, 0x6fc42740],
  [16, 0x6fc42da0],
  [17, 0x6fc42600],
  [18, 0x6fc42490],
  [23, 0x6fc42320],
  [25, 0x6fc421d0],
  [26, 0x6fc441b0],
  [27, 0x6fc41be0],
  [28, 0x6fc41be0],
  [30, 0x6fc44cd0],
  [36, 0x6fc43850],
  [37, 0x6fc43810],
  [38, 0x6fc437c0],
  [39, 0x6fc42d00],
  [41, 0x6fc469f0],
  [43, 0xdeaddead],
]

export function bindK2KernelGlobals113c(m: Memory113c): void {
  const pSgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  initD2GameGlobalsInMem113c(m, pSgpt)
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pMasks)
  for (let i = 0; i < D2GAME_DEFAULT_BASE_UMOD_IDS_6FD1CE7C.length; i++) {
    m.setU32((0x6fd1ce7c + i * 4) >>> 0, D2GAME_DEFAULT_BASE_UMOD_IDS_6FD1CE7C[i]! >>> 0)
  }
  m.fill(0x6fd2e550, 44 * 4, 0)
  for (let i = 0; i < D2GAME_MONUMOD_HANDLER_TABLE_6FD2E550.length; i++) {
    const [idx, va] = D2GAME_MONUMOD_HANDLER_TABLE_6FD2E550[i]!
    m.setU32((0x6fd2e550 + idx * 4) >>> 0, va >>> 0)
  }

  // Hydrate D2Common's Fog item-code linker (`0x6FDEFF6C`) via authentic `Fog.#10211` / `#10215`
  // (`D2Common:0x6FDCA8BB..0x6FDCAAC9`) when its heap page is absent from compact DATATBLS images.
  DATATBLS_HydrateItemsLinkerFromItemsTxt113c(m)
}

/**
 * Pure v1.13c evaluator for MONSPAWN D2TV records: stages a full walkable room,
 * coord-list grid, water floor tiles, far-away safe-zone spawn room, timer wheel,
 * and living player hash table, then executes the bound kernel ports:
 *   1. `MONREG_SelectRegionMonsterTypes_6FCEA760_113c` (`D2Game:0x6FCEA760`)
 *   2. `MONREG_GenerateOutfitVariants113c` (`D2Game:0x6FCFF1A0`)
 *   3. `REGPOP_PopulateRoomMonsters113c` (`D2Game:0x6FC67A20`)
 *
 * Traverses all live `UNIT_MONSTER` instances in deterministic ascending `dwUnitId`
 * order (`1 .. m.u32(pGame + 0x94)`) via `SUNIT_GetServerUnit113c` and returns
 * the raw 64-byte-per-unit canonical byte stream for external SHA-256 hashing.
 */
export function evaluateMonSpawnVector113c(
  m: Memory113c,
  input: MonSpawnVectorInput113c,
): MonSpawnVectorOutput113c {
  // Zero mutable D2Game globals touched across spawn routines (matches monspawn-emitter.c)
  m.setU32(0x6fd31c1c, 0)
  m.setU32(0x6fd31c20, 0)
  m.setU32(0x6fd31f90, 0)
  m.setU32(0x6fd31f98, 0)
  m.setU32(0x6fd31c50, 0)
  m.setU32(0x6fd301e0, 0)
  m.setU32(0x6fd301e4, 0)
  m.setU32(0x6fd31f74, 0)
  m.setU32(0x6fd31f78, 0)

  const pLevelsTxt = DATATBLS_GetLevelsTxtRecord113c(m, input.levelId) >>> 0
  const nAct = DRLG_GetActNoFromLevelId113c(m, input.levelId) >>> 0

  const pGame = m.alloc(0x1e00) >>> 0
  const pCS = m.alloc(0x20) >>> 0
  const pAct = m.alloc(0x60) >>> 0
  const pDrlg = m.alloc(0x490) >>> 0
  const pLevel = m.alloc(0x240) >>> 0
  const pSpawnRoomEx = m.alloc(0x100) >>> 0
  const pRoom = m.alloc(0x80) >>> 0
  const pPopRoomEx = m.alloc(0x100) >>> 0
  const pLog = m.alloc(0x40) >>> 0
  const pCoordNode = m.alloc(0x30) >>> 0
  const pNearRoomArr = m.alloc(0x10) >>> 0
  const pUpdateFlag = m.alloc(0x10) >>> 0
  const pMonReg = m.alloc(0x2e4) >>> 0

  const coordTileW = (input.roomSubW / 5) | 0
  const coordTileH = (input.roomSubH / 5) | 0
  const roomTileW = (coordTileW + 2) | 0
  const roomTileH = (coordTileH + 2) | 0
  const fullSubW = (input.roomSubW + 10) | 0
  const fullSubH = (input.roomSubH + 10) | 0
  const collBytes = imul32(imul32(fullSubW, fullSubH), 2)

  const pCollGrid = m.alloc(0x28) >>> 0
  const pCollData = m.alloc(collBytes) >>> 0

  // Water/swamp floor tiles covering rx = 1..coordTileW, ry = 1..coordTileH
  const nFloors = imul32(coordTileW, coordTileH)
  const pDummyTileEntry = m.alloc(0x20) >>> 0
  const pFloorArr = m.alloc(imul32(nFloors, 0x30)) >>> 0
  const pRoomTiles = m.alloc(0x20) >>> 0
  m.setU16((pDummyTileEntry + 0x06) >>> 0, 2)
  for (let ry = 1; ry <= coordTileH; ry++) {
    for (let rx = 1; rx <= coordTileW; rx++) {
      const idx = imul32(ry - 1, coordTileW) + (rx - 1)
      const fl = (pFloorArr + imul32(idx, 0x30)) >>> 0
      m.setU32((fl + 0x08) >>> 0, rx >>> 0)
      m.setU32((fl + 0x0c) >>> 0, ry >>> 0)
      m.setU32((fl + 0x18) >>> 0, pDummyTileEntry)
    }
  }
  m.setU32((pRoomTiles + 0x08) >>> 0, pFloorArr)
  m.setU32((pRoomTiles + 0x0c) >>> 0, nFloors >>> 0)

  // Collision grid (all 0x0000 walkable, 1-tile walkable border around pCoordNode)
  m.setU32((pCollGrid + 0x00) >>> 0, 4800)
  m.setU32((pCollGrid + 0x04) >>> 0, 4800)
  m.setU32((pCollGrid + 0x08) >>> 0, fullSubW >>> 0)
  m.setU32((pCollGrid + 0x0c) >>> 0, fullSubH >>> 0)
  m.setU32((pCollGrid + 0x10) >>> 0, 4800)
  m.setU32((pCollGrid + 0x14) >>> 0, 4800)
  m.setU32((pCollGrid + 0x18) >>> 0, fullSubW >>> 0)
  m.setU32((pCollGrid + 0x1c) >>> 0, fullSubH >>> 0)
  m.setU32((pCollGrid + 0x20) >>> 0, pCollData)
  m.setU32((pCollGrid + 0x24) >>> 0, (pCollData + collBytes) >>> 0)

  // Coord node (1-tile inset inside pRoom -> active spawn box roomSubW x roomSubH)
  m.setU32((pCoordNode + 0x00) >>> 0, 961)
  m.setU32((pCoordNode + 0x04) >>> 0, 961)
  m.setU32((pCoordNode + 0x08) >>> 0, (961 + coordTileW) >>> 0)
  m.setU32((pCoordNode + 0x0c) >>> 0, (961 + coordTileH) >>> 0)
  m.setU32((pCoordNode + 0x10) >>> 0, 961)
  m.setU32((pCoordNode + 0x14) >>> 0, 961)
  m.setU32((pCoordNode + 0x18) >>> 0, (961 + coordTileW) >>> 0)
  m.setU32((pCoordNode + 0x1c) >>> 0, (961 + coordTileH) >>> 0)
  m.setU32((pCoordNode + 0x20) >>> 0, 0)
  m.setU32((pCoordNode + 0x28) >>> 0, 1)
  m.setU32((pCoordNode + 0x2c) >>> 0, 0)

  // Logical room (single-coord-list fast path bit 0 = 1)
  m.setU32((pLog + 0x00) >>> 0, 1)
  m.setU32((pLog + 0x30) >>> 0, pCoordNode)

  // Populated RoomEx & ActiveRoom
  m.setU32((pPopRoomEx + 0x24) >>> 0, 0)
  m.setU32((pPopRoomEx + 0x28) >>> 0, 0x03100000)
  m.setU32((pPopRoomEx + 0x30) >>> 0, pRoom)
  m.setU32((pPopRoomEx + 0x34) >>> 0, 960)
  m.setU32((pPopRoomEx + 0x38) >>> 0, 960)
  m.setU32((pPopRoomEx + 0x3c) >>> 0, roomTileW >>> 0)
  m.setU32((pPopRoomEx + 0x40) >>> 0, roomTileH >>> 0)
  m.setU32((pPopRoomEx + 0x58) >>> 0, pLevel)
  m.setU32((pPopRoomEx + 0x64) >>> 0, pLog)

  m.setU32(pNearRoomArr, pRoom)
  m.setU32((pRoom + 0x00) >>> 0, pNearRoomArr)
  m.setU32((pRoom + 0x08) >>> 0, pRoomTiles)
  m.setU32((pRoom + 0x10) >>> 0, pPopRoomEx)
  m.setU32((pRoom + 0x20) >>> 0, pCollGrid)
  m.setU32((pRoom + 0x24) >>> 0, 1)
  m.setU32((pRoom + 0x2c) >>> 0, pUpdateFlag)
  m.setU32((pRoom + 0x4c) >>> 0, 4800)
  m.setU32((pRoom + 0x50) >>> 0, 4800)
  m.setU32((pRoom + 0x54) >>> 0, fullSubW >>> 0)
  m.setU32((pRoom + 0x58) >>> 0, fullSubH >>> 0)
  m.setU32((pRoom + 0x5c) >>> 0, 960)
  m.setU32((pRoom + 0x60) >>> 0, 960)
  m.setU32((pRoom + 0x64) >>> 0, roomTileW >>> 0)
  m.setU32((pRoom + 0x68) >>> 0, roomTileH >>> 0)
  m.setU32((pRoom + 0x6c) >>> 0, input.initRoomSeedLo >>> 0)
  m.setU32((pRoom + 0x70) >>> 0, input.initRoomSeedHi >>> 0)
  m.setU32((pRoom + 0x74) >>> 0, 0)

  // Far-away safe-zone dummy SpawnRoomEx + 0x240-byte D2DrlgLevelStrc + DRLG + Act
  m.setU32((pSpawnRoomEx + 0x24) >>> 0, 0)
  m.setU32((pSpawnRoomEx + 0x28) >>> 0, 0x03100000)
  m.setU32((pSpawnRoomEx + 0x30) >>> 0, pRoom)
  m.setU32((pSpawnRoomEx + 0x34) >>> 0, 100)
  m.setU32((pSpawnRoomEx + 0x38) >>> 0, 100)
  m.setU32((pSpawnRoomEx + 0x3c) >>> 0, 8)
  m.setU32((pSpawnRoomEx + 0x40) >>> 0, 8)
  m.setU32((pSpawnRoomEx + 0x58) >>> 0, pLevel)

  m.setU32((pLevel + 0x08) >>> 0, input.totalRooms >>> 0)
  m.setU32((pLevel + 0x10) >>> 0, pSpawnRoomEx)
  m.setU32((pLevel + 0x1c) >>> 0, 100)
  m.setU32((pLevel + 0x20) >>> 0, 100)
  m.setU32((pLevel + 0x24) >>> 0, 8)
  m.setU32((pLevel + 0x28) >>> 0, 8)
  m.setU32((pLevel + 0x2c) >>> 0, 100)
  m.setU32((pLevel + 0x30) >>> 0, 100)
  m.setU32((pLevel + 0x1ac) >>> 0, 0)
  m.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
  m.setU32((pLevel + 0x1d0) >>> 0, input.levelId >>> 0)
  m.setU32((pLevel + 0x1d8) >>> 0, 0)
  m.setU32((pLevel + 0x228) >>> 0, 0)

  m.setU32((pDrlg + 0x46c) >>> 0, pAct)
  m.setU32((pDrlg + 0x47c) >>> 0, pLevel)

  m.setU32((pAct + 0x0c) >>> 0, nAct)
  m.setU32((pAct + 0x14) >>> 0, input.initRoomSeedLo >>> 0)
  m.setU32((pAct + 0x1c) >>> 0, pRoom)
  m.setU32((pAct + 0x48) >>> 0, pDrlg)
  m.setU32((pAct + 0x54) >>> 0, 0)

  // D2GameStrc fields matching D2Game:0x6FC4C6E0
  m.setU32((pGame + 0x18) >>> 0, pCS)
  m.setU32((pGame + 0x1c) >>> 0, 0)
  m.setU8((pGame + 0x6a) >>> 0, 3)
  m.setU8((pGame + 0x6d) >>> 0, input.difficulty & 0xff)
  m.setU32((pGame + 0x70) >>> 0, input.bExpansion !== 0 ? 1 : 0)
  m.setU32((pGame + 0x74) >>> 0, 0)
  m.setU16((pGame + 0x78) >>> 0, input.bExpansion !== 0 ? 101 : 2)
  EVENT_InitTimerQueue113c(m, pGame)
  for (let a = 0; a < 5; a++) {
    m.setU32((pGame + 0xbc + a * 4) >>> 0, pAct)
  }
  m.setU32((pGame + 0xd0) >>> 0, input.initGameSeedLo >>> 0)
  m.setU32((pGame + 0xd4) >>> 0, input.initGameSeedHi >>> 0)
  m.setU32((pGame + 0x10f4) >>> 0, 0)

  // Stage nPlayers living dummy UNIT_PLAYER units in pGame+0x1120
  for (let p = 1; p <= input.nPlayers; p++) {
    const pPlr = m.alloc(0xf4) >>> 0
    m.setU32((pPlr + 0x00) >>> 0, 0)
    m.setU32((pPlr + 0x0c) >>> 0, p >>> 0)
    m.setU32((pPlr + 0x10) >>> 0, 1)
    m.setU32((pPlr + 0x5c) >>> 0, 0)
    m.setU32((pPlr + 0xc4) >>> 0, 0)
    m.setU32((pPlr + 0xe4) >>> 0, 0)
    m.setU32((pGame + 0x1120 + ((p & 0x7f) << 2)) >>> 0, pPlr)
  }

  // Populate 0x2E4-byte D2MonRegStrc matching D2Game:0x6FCEABDD..0x6FCEAC5A
  m.setU8(pMonReg, m.u8((pLevelsTxt + 3) >>> 0))
  m.setU32((pMonReg + 0x04) >>> 0, input.roomsVisited >>> 0)
  m.setU32((pMonReg + 0x0c) >>> 0, input.totalRooms >>> 0)
  m.setU32((pMonReg + 0x2b8) >>> 0, m.u32((pLevelsTxt + 0x1c + input.difficulty * 4) >>> 0))
  m.setU8((pMonReg + 0x2bc) >>> 0, m.u8((pLevelsTxt + 0x28 + input.difficulty) >>> 0))
  m.setU8((pMonReg + 0x2bd) >>> 0, m.u8((pLevelsTxt + 0x2b + input.difficulty) >>> 0))
  m.setU8((pMonReg + 0x2be) >>> 0, m.u8((pLevelsTxt + 0x2e) >>> 0))
  m.setU32((pMonReg + 0x2c0) >>> 0, input.levelId >>> 0)
  m.setU8((pMonReg + 0x2c8) >>> 0, input.spawnedBosses & 0xff)
  m.setU32((pMonReg + 0x2d4) >>> 0, 0xffffffff)
  m.setU8((pMonReg + 0x2d8) >>> 0, m.u8((pLevelsTxt + 0x30) >>> 0))
  const mlvlOff = (input.bExpansion !== 0 ? 0x16 : 0x10) + input.difficulty * 2
  const lvlMlvl = sx16(m.u16((pLevelsTxt + mlvlOff) >>> 0))
  m.setU32((pMonReg + 0x2dc) >>> 0, lvlMlvl >>> 0)
  m.setU32((pMonReg + 0x2e0) >>> 0, lvlMlvl >>> 0)
  m.setU32((pGame + 0xf0 + input.levelId * 4) >>> 0, pMonReg)

  const pRoomSeed = (pRoom + 0x6c) >>> 0

  // 1. Bound D2Game:0x6FCEA760 (MONREG_SelectRegionMonsterTypes)
  MONREG_SelectRegionMonsterTypes_6FCEA760_113c(
    m,
    input.difficulty !== 0 ? 1 : 0,
    pRoomSeed,
    pLevelsTxt,
    pMonReg,
  )
  const poolCount = m.u8((pMonReg + 0x10) >>> 0)
  const totalRarity = m.u8((pMonReg + 0x11) >>> 0)
  const slot0ClassId = poolCount > 0 ? sx16(m.u16((pMonReg + 0x14) >>> 0)) : -1

  // 2. Bound D2Game:0x6FCFF1A0 (MONREG_GenerateOutfitVariants)
  for (let slot = 0; slot < poolCount; slot++) {
    MONREG_GenerateOutfitVariants113c(m, pRoomSeed, (pMonReg + 0x14 + slot * 0x34) >>> 0, 3)
  }

  // 3. Bound D2Game:0x6FC67A20 (REGPOP_PopulateRoomMonsters)
  REGPOP_PopulateRoomMonsters113c(m, pGame, pRoom)

  // 4. Deterministic ascending dwUnitId traversal (1 .. U32(pGame + 0x94))
  const lastMonId = m.u32((pGame + 0x94) >>> 0) >>> 0
  const liveUnits: number[] = []
  for (let id = 1; id <= lastMonId; id++) {
    const pUnit = SUNIT_GetServerUnit113c(m, pGame, 1, id) >>> 0
    if (pUnit !== 0 && (m.u32(pUnit) >>> 0) === 1) {
      liveUnits.push(pUnit)
    }
  }

  const spawnedTotal = liveUnits.length
  let normalPackMembers = 0
  let partyMinions = 0
  let uniqueBosses = 0
  let bossMinions = 0
  let champions = 0

  const seqBytes = new Uint8Array(spawnedTotal * 64)
  const view = new DataView(seqBytes.buffer, seqBytes.byteOffset, seqBytes.byteLength)

  for (let idx = 0; idx < spawnedTotal; idx++) {
    const pUnit = liveUnits[idx]!
    const off = idx * 64

    const dwUnitId = m.u32((pUnit + 0x0c) >>> 0) >>> 0
    const classId = sx16(m.u32((pUnit + 0x04) >>> 0) & 0xffff)
    const pMonData = m.u32((pUnit + 0x14) >>> 0) >>> 0
    const pPath = m.u32((pUnit + 0x2c) >>> 0) >>> 0
    const pAiGen = pMonData !== 0 ? (m.u32((pMonData + 0x28) >>> 0) >>> 0) : 0
    const leaderGuid = pAiGen !== 0 ? (m.u32((pAiGen + 0x2c) >>> 0) >>> 0) : 0xffffffff
    const monFlags = pMonData !== 0 ? m.u8((pMonData + 0x16) >>> 0) : 0

    if ((monFlags & 0x04) !== 0) {
      champions++
    } else if ((monFlags & 0x10) !== 0) {
      bossMinions++
    } else if ((monFlags & 0x08) !== 0) {
      uniqueBosses++
    } else if (leaderGuid !== 0 && leaderGuid !== 0xffffffff && leaderGuid !== dwUnitId) {
      partyMinions++
    } else {
      normalPackMembers++
    }

    const x = pPath !== 0 ? m.u16((pPath + 0x02) >>> 0) : 0
    const y = pPath !== 0 ? m.u16((pPath + 0x06) >>> 0) : 0
    const nameSeed = pMonData !== 0 ? m.u16((pMonData + 0x14) >>> 0) : 0
    const animMode = m.u32((pUnit + 0x10) >>> 0) & 0xffff

    view.setUint32(off + 0, dwUnitId, true)
    view.setInt16(off + 4, classId, true)
    view.setUint16(off + 6, x, true)
    view.setUint16(off + 8, y, true)
    seqBytes[off + 10] = monFlags
    if (pMonData !== 0) {
      for (let k = 0; k < 9; k++) {
        seqBytes[off + 11 + k] = m.u8((pMonData + 0x1c + k) >>> 0)
      }
    }
    view.setUint16(off + 20, STATLIST_GetUnitStat113c(m, pUnit, 12, 0) & 0xffff, true)
    view.setInt16(off + 22, sx16(STATLIST_GetUnitStat113c(m, pUnit, 31, 0) & 0xffff), true)
    view.setInt32(off + 24, STATLIST_GetUnitStat113c(m, pUnit, 7, 0) | 0, true)
    view.setInt32(off + 28, STATLIST_GetUnitStat113c(m, pUnit, 13, 0) | 0, true)
    view.setInt16(off + 32, sx16(STATLIST_GetUnitStat113c(m, pUnit, 39, 0) & 0xffff), true)
    view.setInt16(off + 34, sx16(STATLIST_GetUnitStat113c(m, pUnit, 41, 0) & 0xffff), true)
    view.setInt16(off + 36, sx16(STATLIST_GetUnitStat113c(m, pUnit, 43, 0) & 0xffff), true)
    view.setInt16(off + 38, sx16(STATLIST_GetUnitStat113c(m, pUnit, 45, 0) & 0xffff), true)
    view.setInt32(off + 40, STATLIST_GetUnitStat113c(m, pUnit, 74, 0) | 0, true)
    view.setUint32(off + 44, leaderGuid, true)
    view.setUint32(off + 48, m.u32((pUnit + 0x20) >>> 0) >>> 0, true)
    view.setUint32(off + 52, m.u32((pUnit + 0x24) >>> 0) >>> 0, true)
    view.setInt16(off + 56, sx16(STATLIST_GetUnitStat113c(m, pUnit, 36, 0) & 0xffff), true)
    view.setInt16(off + 58, sx16(STATLIST_GetUnitStat113c(m, pUnit, 37, 0) & 0xffff), true)
    view.setUint16(off + 60, nameSeed, true)
    view.setUint16(off + 62, animMode, true)
  }

  return {
    poolCount,
    totalRarity,
    slot0ClassId,
    spawnedTotal,
    normalPackMembers,
    partyMinions,
    uniqueBosses,
    bossMinions,
    champions,
    finalSpawnedBosses: m.u8((pMonReg + 0x2c8) >>> 0),
    finalRoomsPopulated: m.u32((pMonReg + 0x08) >>> 0) & 0xff,
    monRegSpawnCount: m.u32((pMonReg + 0x2cc) >>> 0) & 0xffff,
    seqBytes,
    outGameSeedLo: m.u32((pGame + 0xd0) >>> 0) >>> 0,
    outGameSeedHi: m.u32((pGame + 0xd4) >>> 0) >>> 0,
    outRoomSeedLo: m.u32((pRoom + 0x6c) >>> 0) >>> 0,
    outRoomSeedHi: m.u32((pRoom + 0x70) >>> 0) >>> 0,
  }
}

export interface TcDropVectorInput113c {
  readonly initSeedLo: number
  readonly initSeedHi: number
  readonly tcId: number
  readonly monsterLevel: number
  readonly difficulty: number
  readonly mfBonus: number
  readonly bExpansion: number
  readonly nPartyFactor: number
  readonly bSkipNoDrop: number
  readonly maxDrops: number
}

export interface TcDropVectorOutput113c {
  readonly resolvedGroup: number
  readonly resolvedLevel: number
  readonly initPicks: number
  readonly rootEffectiveNoDrop: number
  readonly droppedCount: number
  readonly dropClassIds: readonly [number, number, number, number, number, number]
  readonly dropQualities: readonly [number, number, number, number, number, number]
  readonly dropFlags: readonly [number, number, number, number, number, number]
  readonly firstUniqueSetIdx: number
  readonly outSeedLo: number
  readonly outSeedHi: number
}

function readS32(m: Memory113c, addr: number): number {
  return m.u32(addr >>> 0) | 0
}

/**
 * D2Game:0x6FC2E130 — diminishing MF scaling:
 *   if (totalMf <= 110) return totalMf
 *   return 100 + sdiv32((totalMf - 100) * capFactor, totalMf + capFactor - 100)
 */
function computeDiminishingMf_6FC2E130(totalMf: number, capFactor: number): number {
  const mf = totalMf | 0
  if (mf <= 110) {
    return mf
  }
  const num = imul32((mf - 100) | 0, capFactor | 0)
  const den = (mf + capFactor - 100) | 0
  if (den === 0) {
    return mf
  }
  return (100 + sdiv32(num, den)) | 0
}

/**
 * D2Game:0x6FC32534..0x6FC325E9 — effective NoDrop scaling for party factor > 1.
 */
function computeEffectiveNoDrop113c(
  noDrop: number,
  prob: number,
  nPartyFactor: number,
): number {
  const nd = noDrop | 0
  const pr = prob | 0
  const pf = nPartyFactor | 0
  if (nd <= 0 || pr <= 0) {
    return 0
  }
  if (pf <= 1) {
    return nd
  }
  const baseRatio = nd / (nd + pr)
  let ratioPow = baseRatio
  for (let i = 1; i < pf; i++) {
    ratioPow *= baseRatio
  }
  const denom = 1.0 - ratioPow
  if (denom < 0.0001) {
    return 0
  }
  return Math.trunc((ratioPow / denom) * pr) | 0
}

function getItemTypeFromItemId113c(m: Memory113c, nItemId: number): number {
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0
  if (pItemsTxt === 0) {
    return -1
  }
  return sx16(m.u16((pItemsTxt + 0x11e) >>> 0))
}

function checkItemTypeClassOnly113c(m: Memory113c, itemType: number): number {
  const t = itemType | 0
  if (t < 0) {
    return 0
  }
  const pSgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  if (pSgpt === 0) {
    return 0
  }
  const count = readS32(m, (pSgpt + 0xbfc) >>> 0)
  if (t >= count) {
    return 0
  }
  const pItemTypesTxt = (m.u32((pSgpt + 0xbf8) >>> 0) + imul32(t, 0xe4)) >>> 0
  if (pItemTypesTxt === 0) {
    return 0
  }
  return m.u8((pItemTypesTxt + 0x10) >>> 0)
}

/**
 * D2Game:0x6FC2FC40 — ITEMS_RollItemQualityForDrop
 */
function rollItemQualityForDrop_6FC2FC40_113c(
  m: Memory113c,
  nItemId: number,
  nItemLevel: number,
  difficulty: number,
  mfBonus: number,
  pSeed: number,
  factors: readonly [number, number, number, number, number, number],
): number {
  const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0
  if (pItemsTxt === 0) {
    return 0
  }
  const itemType = getItemTypeFromItemId113c(m, nItemId) | 0
  if (itemType < 0) {
    return 0
  }
  const pSgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
  if (pSgpt === 0) {
    return 0
  }
  const itemTypesCount = readS32(m, (pSgpt + 0xbfc) >>> 0)
  if (itemType >= itemTypesCount) {
    return 0
  }
  const pItemTypesBase = m.u32((pSgpt + 0xbf8) >>> 0) >>> 0
  const pItemTypesTxt = (pItemTypesBase + imul32(itemType, 0xe4)) >>> 0
  if (pItemTypesTxt === 0) {
    return 0
  }

  /* +0x16 = bNormal -> ITEMQUAL_NORMAL (2) */
  if (m.u8((pItemTypesTxt + 0x16) >>> 0) !== 0) {
    return 2
  }
  /* pItemsTxt + 0x129 = bUnique -> ITEMQUAL_UNIQUE (7) */
  if (m.u8((pItemsTxt + 0x129) >>> 0) !== 0) {
    return 7
  }
  /* pItemTypesTxt + 0x14 (bMagic) && pItemsTxt + 0x12A (bQuest) -> ITEMQUAL_UNIQUE (7) */
  if (
    m.u8((pItemTypesTxt + 0x14) >>> 0) !== 0 &&
    m.u8((pItemsTxt + 0x12a) >>> 0) !== 0
  ) {
    return 7
  }

  const pRatio = DATATBLS_GetItemRatioTxtRecord113c(m, nItemId, difficulty & 0xff, 100) >>> 0
  if (pRatio === 0) {
    return 2
  }

  const baseQlvl = m.u8((pItemsTxt + 0xfd) >>> 0)
  const lvlDiff = (nItemLevel - baseQlvl) | 0
  const mf = mfBonus | 0

  if (mf === 0 || mf > -100) {
    const hasPositiveMf = mf !== 0 ? 1 : 0
    const totalMf = (mf + 100) | 0

    /* 1. Unique (ITEMQUAL_UNIQUE = 7) */
    {
      let chance =
        ((readS32(m, (pRatio + 0x00) >>> 0) -
          sdiv32(lvlDiff, readS32(m, (pRatio + 0x04) >>> 0))) <<
          7) |
        0
      if (hasPositiveMf !== 0) {
        const effMf = computeDiminishingMf_6FC2E130(totalMf, 250)
        if (effMf !== 0) {
          chance = sdiv32(imul32(chance, 100), effMf)
        }
      }
      const minChance = readS32(m, (pRatio + 0x08) >>> 0)
      if (chance <= minChance) {
        chance = minChance
      }
      chance = (chance - sdiv32(imul32(factors[3], chance), 1024)) | 0
      if (chance <= 0 || (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80) {
        return 7
      }
    }

    /* 2. Set (ITEMQUAL_SET = 5) */
    {
      let chance =
        ((readS32(m, (pRatio + 0x18) >>> 0) -
          sdiv32(lvlDiff, readS32(m, (pRatio + 0x1c) >>> 0))) <<
          7) |
        0
      if (hasPositiveMf !== 0) {
        const effMf = computeDiminishingMf_6FC2E130(totalMf, 500)
        if (effMf !== 0) {
          chance = sdiv32(imul32(chance, 100), effMf)
        }
      }
      const minChance = readS32(m, (pRatio + 0x20) >>> 0)
      if (chance <= minChance) {
        chance = minChance
      }
      chance = (chance - sdiv32(imul32(factors[2], chance), 1024)) | 0
      if (chance <= 0 || (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80) {
        return 5
      }
    }

    /* 3. Rare (ITEMQUAL_RARE = 6) if ItemTypes.bRare (+0x15) != 0 */
    if (m.u8((pItemTypesTxt + 0x15) >>> 0) !== 0) {
      let chance =
        ((readS32(m, (pRatio + 0x0c) >>> 0) -
          sdiv32(lvlDiff, readS32(m, (pRatio + 0x10) >>> 0))) <<
          7) |
        0
      if (hasPositiveMf !== 0) {
        const effMf = computeDiminishingMf_6FC2E130(totalMf, 600)
        if (effMf !== 0) {
          chance = sdiv32(imul32(chance, 100), effMf)
        }
      }
      const minChance = readS32(m, (pRatio + 0x14) >>> 0)
      if (chance <= minChance) {
        chance = minChance
      }
      chance = (chance - sdiv32(imul32(factors[1], chance), 1024)) | 0
      if (chance <= 0 || (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80) {
        return 6
      }
    }

    /* 4. Magic (ITEMQUAL_MAGIC = 4) */
    if (m.u8((pItemTypesTxt + 0x14) >>> 0) !== 0) {
      return 4
    }
    {
      let chance =
        ((readS32(m, (pRatio + 0x24) >>> 0) -
          sdiv32(lvlDiff, readS32(m, (pRatio + 0x28) >>> 0))) <<
          7) |
        0
      if (hasPositiveMf !== 0) {
        chance = sdiv32(imul32(chance, 100), totalMf)
      }
      const minChance = readS32(m, (pRatio + 0x2c) >>> 0)
      if (chance <= minChance) {
        chance = minChance
      }
      chance = (chance - sdiv32(imul32(factors[0], chance), 1024)) | 0
      if (chance <= 0 || (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80) {
        return 4
      }
    }
  }

  /* 5. Superior (ITEMQUAL_SUPERIOR = 3) */
  {
    const chance =
      ((readS32(m, (pRatio + 0x30) >>> 0) -
        sdiv32(lvlDiff, readS32(m, (pRatio + 0x34) >>> 0))) <<
        7) |
      0
    if (chance <= 0 || (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80) {
      return 3
    }
  }

  /* 6. Normal (2) vs Low Quality (1) */
  {
    const chance =
      ((readS32(m, (pRatio + 0x38) >>> 0) -
        sdiv32(lvlDiff, readS32(m, (pRatio + 0x3c) >>> 0))) <<
        7) |
      0
    if (chance <= 0) {
      return 2
    }
    return (SEED_RollLimitedFast113c(m, pSeed, chance) >>> 0) < 0x80 ? 2 : 1
  }
}

interface TcStackSlot113c {
  pTc: number
  picksRemaining: number
  factors: [number, number, number, number, number, number]
}

/**
 * Pure v1.13c evaluator for TCDROP D2TV records (D2Game:0x6FC32380 + 0x6FC2FC40).
 */
export function evaluateTcdropVector113c(
  m: Memory113c,
  input: TcDropVectorInput113c,
): TcDropVectorOutput113c {
  const pRootTc = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(
    m,
    input.tcId & 0xffff,
    0,
  ) >>> 0
  if (pRootTc === 0) {
    return {
      resolvedGroup: 0,
      resolvedLevel: 0,
      initPicks: 0,
      rootEffectiveNoDrop: 0,
      droppedCount: 0,
      dropClassIds: [-1, -1, -1, -1, -1, -1],
      dropQualities: [0, 0, 0, 0, 0, 0],
      dropFlags: [0, 0, 0, 0, 0, 0],
      firstUniqueSetIdx: 0,
      outSeedLo: input.initSeedLo >>> 0,
      outSeedHi: input.initSeedHi >>> 0,
    }
  }

  const resolvedGroup = m.u16((pRootTc + 0x00) >>> 0)
  const resolvedLevel = m.u16((pRootTc + 0x02) >>> 0)
  const rootPicksS32 = readS32(m, (pRootTc + 0x10) >>> 0)
  const initPicks = sx16(rootPicksS32 & 0xffff)
  const bExp = input.bExpansion !== 0 ? 1 : 0
  const bSkipNoDrop = input.bSkipNoDrop !== 0 ? 1 : 0
  const nPartyFactor = input.nPartyFactor | 0
  const maxDrops = input.maxDrops > 0 ? input.maxDrops | 0 : 6

  const rootProb = bExp !== 0 ? readS32(m, (pRootTc + 0x0c) >>> 0) : readS32(m, (pRootTc + 0x08) >>> 0)
  const rootNoDropRaw = readS32(m, (pRootTc + 0x14) >>> 0)
  const rootEffectiveNoDrop =
    bSkipNoDrop === 0 && rootPicksS32 >= 0
      ? computeEffectiveNoDrop113c(rootNoDropRaw, rootProb, nPartyFactor)
      : 0

  const pSeed = m.alloc(8) >>> 0
  m.setU32(pSeed, input.initSeedLo >>> 0)
  m.setU32((pSeed + 4) >>> 0, input.initSeedHi >>> 0)

  const stack: TcStackSlot113c[] = []
  for (let i = 0; i < 64; i++) {
    stack.push({
      pTc: 0,
      picksRemaining: 0,
      factors: [0, 0, 0, 0, 0, 0],
    })
  }

  const absRootPicks = rootPicksS32 < 0 ? -rootPicksS32 : rootPicksS32
  stack[0]!.pTc = pRootTc
  stack[0]!.picksRemaining = absRootPicks > 1 ? absRootPicks : 1
  for (let k = 0; k < 6; k++) {
    stack[0]!.factors[k] = m.u16((pRootTc + 0x1a + k * 2) >>> 0)
  }

  let sp = 0
  let classRetryCount = 0
  let droppedCount = 0
  const dropClassIds: [number, number, number, number, number, number] = [-1, -1, -1, -1, -1, -1]
  const dropQualities: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]
  const dropFlags: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]
  let firstUniqueSetIdx = 0

  outer: while (true) {
    const slot = stack[sp]!
    const pTc = slot.pTc >>> 0
    if (pTc === 0) {
      if (sp === 0) break
      sp--
      continue
    }
    const prob = bExp !== 0 ? readS32(m, (pTc + 0x0c) >>> 0) : readS32(m, (pTc + 0x08) >>> 0)
    if (prob === 0 || slot.picksRemaining === 0) {
      if (sp === 0) break
      sp--
      continue
    }

    while (stack[sp]!.picksRemaining !== 0) {
      const curSlot = stack[sp]!
      const curTc = curSlot.pTc >>> 0
      const curProb =
        bExp !== 0 ? readS32(m, (curTc + 0x0c) >>> 0) : readS32(m, (curTc + 0x08) >>> 0)
      if (curProb === 0) {
        break
      }
      const nPicks = readS32(m, (curTc + 0x10) >>> 0)
      let roll = 0

      if (nPicks >= 0) {
        const rawNoDrop = readS32(m, (curTc + 0x14) >>> 0)
        const effNoDrop = computeEffectiveNoDrop113c(rawNoDrop, curProb, nPartyFactor)
        const rollRange = bSkipNoDrop !== 0 ? curProb : (curProb + effNoDrop) | 0
        roll = rollSeedLimited(m, pSeed, rollRange)
        if (bSkipNoDrop === 0) {
          if (roll < effNoDrop) {
            curSlot.picksRemaining = (curSlot.picksRemaining - 1) | 0
            continue
          }
          roll = (roll - effNoDrop) | 0
        }
      } else {
        roll = (-nPicks - curSlot.picksRemaining) | 0
        if (roll >= curProb) {
          break
        }
      }

      const picksAfter = (curSlot.picksRemaining - 1) | 0
      curSlot.picksRemaining = picksAfter

      const nItemNums = readS32(m, (curTc + 0x04) >>> 0)
      const pNodes = m.u32((curTc + 0x28) >>> 0) >>> 0
      let nodeIdx = 0

      if (bExp !== 0) {
        let lo = 0
        let hi = nItemNums
        let foundExact = false
        if (hi > 0) {
          while (lo < hi) {
            const mid = (lo + ((hi - lo) >> 1)) | 0
            const pref = readS32(m, (pNodes + imul32(mid, 0x1c) + 0x04) >>> 0)
            if (roll > pref) {
              lo = (mid + 1) | 0
            } else if (roll < pref) {
              hi = mid
            } else {
              nodeIdx = mid
              foundExact = true
              break
            }
          }
          if (!foundExact) {
            const c = (lo - 1) | 0
            nodeIdx = c < 0 ? 0 : c
          }
        } else {
          nodeIdx = 0
        }
      } else {
        nodeIdx = 0
        if (nItemNums > 0) {
          while (nodeIdx < nItemNums) {
            const pNodeCur = (pNodes + imul32(nodeIdx, 0x1c)) >>> 0
            const bFlags = m.u8((pNodeCur + 0x0c) >>> 0)
            if ((bFlags & 0x10) === 0) {
              if (nodeIdx >= nItemNums - 1) {
                break
              }
              const nextClassicPref = readS32(m, (pNodeCur + 0x1c) >>> 0)
              if (nextClassicPref > roll) {
                break
              }
            }
            nodeIdx = (nodeIdx + 1) | 0
          }
        }
      }

      if (nodeIdx >= nItemNums) {
        continue
      }

      const pNode = (pNodes + imul32(nodeIdx, 0x1c)) >>> 0
      const nodeFlags = m.u8((pNode + 0x0c) >>> 0)

      /* Sub-TC branch (bFlags & 0x04) */
      if ((nodeFlags & 0x04) !== 0) {
        const childTcId = m.u16((pNode + 0x08) >>> 0)
        const pChildTc = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(
          m,
          childTcId,
          0,
        ) >>> 0
        const oldSp = sp
        if (picksAfter > 0) {
          sp = (sp + 1) | 0
          if (sp >= 64) {
            break outer
          }
        }
        const newSlot = stack[sp]!
        newSlot.pTc = pChildTc
        if (pChildTc !== 0) {
          const childPicks = readS32(m, (pChildTc + 0x10) >>> 0)
          const absChild = childPicks < 0 ? -childPicks : childPicks
          newSlot.picksRemaining = absChild > 1 ? absChild : 1
          const oldFactors = stack[oldSp]!.factors
          const nextFactors: [number, number, number, number, number, number] = [
            oldFactors[0],
            oldFactors[1],
            oldFactors[2],
            oldFactors[3],
            oldFactors[4],
            oldFactors[5],
          ]
          for (let k = 0; k < 6; k++) {
            const cf = m.u16((pChildTc + 0x1a + k * 2) >>> 0)
            if (nextFactors[k]! === 0 || cf > nextFactors[k]!) {
              nextFactors[k] = cf
            }
          }
          newSlot.factors = nextFactors
        } else {
          newSlot.picksRemaining = 0
        }
        continue
      }

      /* Leaf item branch */
      let wItemId = m.u16((pNode + 0x08) >>> 0)
      if (wItemId === 0xffff) {
        continue
      }

      if (bExp === 0) {
        const pItemsTxt = DATATBLS_GetItemsTxtRecordMemPort113c(m, wItemId) >>> 0
        if (pItemsTxt === 0 || m.u16((pItemsTxt + 0xf6) >>> 0) >= 100) {
          continue
        }
        for (let k = 0; k < 6; k++) {
          const nf = m.u16((pNode + 0x0e + k * 2) >>> 0)
          if ( nf > curSlot.factors[k]!) {
            curSlot.factors[k] = nf
          }
        }
      }

      let uniqueSetIdx = 0
      let quality = 0
      if ((nodeFlags & 0x01) !== 0) {
        uniqueSetIdx = (m.u16((pNode + 0x0a) >>> 0) + 1) & 0xffff
        quality = 7
      } else if ((nodeFlags & 0x02) !== 0) {
        uniqueSetIdx = (m.u16((pNode + 0x0a) >>> 0) + 1) & 0xffff
        quality = 5
      } else {
        quality = rollItemQualityForDrop_6FC2FC40_113c(
          m,
          wItemId,
          input.monsterLevel,
          input.difficulty,
          input.mfBonus,
          pSeed,
          curSlot.factors,
        )
      }

      let flags = 0
      if (curSlot.factors[4] > 0) {
        const lo = stepSeed64(m, pSeed)
        if ((lo & 0x3ff) < curSlot.factors[4]) {
          flags = 0x04
        }
      }
      if (curSlot.factors[5] > 0) {
        const lo = stepSeed64(m, pSeed)
        if ((lo & 0x3ff) < curSlot.factors[5]) {
          flags |= 0x10
        }
      }

      if (bExp === 0) {
        const itemType = getItemTypeFromItemId113c(m, wItemId)
        if (checkItemTypeClassOnly113c(m, itemType) !== 0) {
          const prevRetries = classRetryCount
          classRetryCount = (classRetryCount + 1) | 0
          if (prevRetries < 10) {
            curSlot.picksRemaining = (curSlot.picksRemaining + 1) | 0
            continue
          }
          wItemId = DATATBLS_GetItemIdFromItemCode113c(m, 0x2064736c) & 0xffff
        }
      }

      if (droppedCount < 6) {
        dropClassIds[droppedCount] = sx16(wItemId & 0xffff)
        dropQualities[droppedCount] = quality & 0xff
        dropFlags[droppedCount] = flags & 0xff
      }
      if (firstUniqueSetIdx === 0 && uniqueSetIdx > 0) {
        firstUniqueSetIdx = uniqueSetIdx & 0xffff
      }
      droppedCount = (droppedCount + 1) | 0
      if (droppedCount >= maxDrops) {
        break outer
      }
    }

    if (sp === 0) {
      break
    }
    sp = (sp - 1) | 0
  }

  return {
    resolvedGroup,
    resolvedLevel,
    initPicks,
    rootEffectiveNoDrop,
    droppedCount,
    dropClassIds,
    dropQualities,
    dropFlags,
    firstUniqueSetIdx,
    outSeedLo: m.u32(pSeed) >>> 0,
    outSeedHi: m.u32((pSeed + 4) >>> 0) >>> 0,
  }
}

export const evaluateTcDropVector113c = evaluateTcdropVector113c

export interface ItemGenVectorInput113c {
  readonly mode: number
  readonly difficulty: number
  readonly bExpansion: number
  readonly ilvl: number
  readonly gameSeedLo: number
  readonly gameSeedHi: number
  readonly auxSeedLo: number
  readonly auxSeedHi: number
  readonly targetId: number
  readonly itemFormat: number
  readonly quality: number
  readonly dropFlags: number
  readonly uniqueSetIdx: number
  readonly mfBonus: number
  readonly goldFind: number
  readonly nPartyFactor: number
  readonly maxDrops: number
  readonly presetQty: number
  readonly presetDur: number
  readonly presetMaxDur: number
  readonly presetFlags: number
}

export interface ItemGenVectorOutput113c {
  readonly createdCount: number
  readonly finalQuality: number
  readonly sockets: number
  readonly itemMode: number
  readonly firstItemId: number
  readonly firstIlvl: number
  readonly itemFlags: number
  readonly fileIndex: number
  readonly magicPrefix: readonly [number, number, number]
  readonly magicSuffix: readonly [number, number, number]
  readonly rarePrefix: number
  readonly rareSuffix: number
  readonly autoAffix: number
  readonly defense: number
  readonly durability: number
  readonly maxDurability: number
  readonly minDamage: number
  readonly maxDamage: number
  readonly secMinDamage: number
  readonly secMaxDamage: number
  readonly goldOrQty: number
  readonly posX: number
  readonly posY: number
  readonly bitstreamBytes: number
  readonly totalBitstreamBytes: number
  readonly outGameSeedLo: number
  readonly outGameSeedHi: number
  readonly outDropperSeedLo: number
  readonly outDropperSeedHi: number
  readonly outUnitSeedLo: number
  readonly outUnitSeedHi: number
  readonly outItemSeedLo: number
  readonly outItemSeedHi: number
  readonly bitstream: Uint8Array
  readonly dropSeqStream: Uint8Array
}

function writeLe16Bytes(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
}

function writeLe32Bytes(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
  buf[off + 2] = (v >>> 16) & 0xff
  buf[off + 3] = (v >>> 24) & 0xff
}

function stageItemGenWorld113c(
  m: Memory113c,
  pGame: number,
  pRoom: number,
  pRoomEx: number,
  pLevel: number,
  pAct: number,
  pDrlg: number,
): void {
  m.setU32((pGame + 0xa8) >>> 0, 100)
  EVENT_InitTimerQueue113c(m, pGame)

  m.setU32((pAct + 0x08) >>> 0, 0)
  m.setU32((pAct + 0x10) >>> 0, pRoom)
  m.setU32((pAct + 0x48) >>> 0, pDrlg)
  m.setU32((pDrlg + 0x47c) >>> 0, pLevel)
  for (let a = 0; a < 5; a++) {
    m.setU32((pGame + 0xbc + a * 4) >>> 0, pAct)
  }

  m.setU32((pRoom + 0x10) >>> 0, pRoomEx)
  m.setU32((pRoom + 0x2c) >>> 0, pAct)
  m.setU32((pRoom + 0x6c) >>> 0, 0x2468ace1)
  m.setU32((pRoom + 0x70) >>> 0, 0x0000029a)
  m.setU32((pRoomEx + 0x30) >>> 0, pRoom)
  m.setU32((pRoomEx + 0x58) >>> 0, pLevel)
  m.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
  m.setU32((pLevel + 0x1d0) >>> 0, 2)

  const pLog = m.alloc(0x40) >>> 0
  const pCoordList = m.alloc(0x30) >>> 0
  m.setU32((pLog + 0x00) >>> 0, 1)
  m.setU32((pLog + 0x30) >>> 0, pCoordList)
  m.setU32((pRoomEx + 0x64) >>> 0, pLog)

  const ppNear = m.alloc(8) >>> 0
  m.setU32(ppNear, pRoom)
  m.setU32((pRoom + 0x00) >>> 0, ppNear)
  m.setU32((pRoom + 0x24) >>> 0, 1)

  const pColl = m.alloc(0x28) >>> 0
  const pGrid = m.alloc(32 * 32 * 2) >>> 0
  m.setU32((pColl + 0x00) >>> 0, 4800)
  m.setU32((pColl + 0x04) >>> 0, 4800)
  m.setU32((pColl + 0x08) >>> 0, 32)
  m.setU32((pColl + 0x0c) >>> 0, 32)
  m.setU32((pColl + 0x10) >>> 0, 960)
  m.setU32((pColl + 0x14) >>> 0, 960)
  m.setU32((pColl + 0x18) >>> 0, 6)
  m.setU32((pColl + 0x1c) >>> 0, 6)
  m.setU32((pColl + 0x20) >>> 0, pGrid)
  m.setU32((pColl + 0x24) >>> 0, (pGrid + 32 * 32 * 2) >>> 0)

  m.setU32((pRoom + 0x20) >>> 0, pColl)
  m.setU32((pRoom + 0x4c) >>> 0, 4800)
  m.setU32((pRoom + 0x50) >>> 0, 4800)
  m.setU32((pRoom + 0x54) >>> 0, 32)
  m.setU32((pRoom + 0x58) >>> 0, 32)
  m.setU32((pRoom + 0x5c) >>> 0, 960)
  m.setU32((pRoom + 0x60) >>> 0, 960)
  m.setU32((pRoom + 0x64) >>> 0, 6)
  m.setU32((pRoom + 0x68) >>> 0, 6)
}

function stageItemGenDynamicPath113c(
  m: Memory113c,
  pUnit: number,
  pPath: number,
  pRoom: number,
  x: number,
  y: number,
): void {
  m.setU32((pUnit + 0x2c) >>> 0, pPath)
  m.setU16((pPath + 0x00) >>> 0, 0x8000)
  m.setU16((pPath + 0x02) >>> 0, x & 0xffff)
  m.setU16((pPath + 0x04) >>> 0, 0x8000)
  m.setU16((pPath + 0x06) >>> 0, y & 0xffff)
  m.setU32((pPath + 0x1c) >>> 0, pRoom)
  m.setU32((pPath + 0x30) >>> 0, pUnit)
  m.setU32((pPath + 0x7c) >>> 0, 0x1800)
}

/**
 * Pure v1.13c evaluator for ITEMGEN D2TV records executing the manifest-bound
 * top-level `D2Game.dll` item creation & TreasureClass drop entry points:
 *   - Mode 0: `D2GAME_CreateItemEx_6FC31490_113c` (`D2Game:0x6FC31490`)
 *   - Mode 1: `ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c` (`D2Game:0x6FC32380`)
 *             -> `0x6FC31880` -> `0x6FC31490` -> `0x6FC31070`
 * followed by `ITEMS_SerializeItemToBuffer113c` (`D2Common.#10987`, `0x6FD79D00`).
 */
export function evaluateItemgenVector113c(
  m: Memory113c,
  input: ItemGenVectorInput113c,
): ItemGenVectorOutput113c {
  const scratchBase = m.alloc(0x4600) >>> 0
  m.fill(scratchBase, 0x4600, 0)

  const pGame = scratchBase
  const pDropper = (scratchBase + 0x2000) >>> 0
  const pDropperData = (scratchBase + 0x2200) >>> 0
  const pDropperPath = (scratchBase + 0x2400) >>> 0
  const pKiller = (scratchBase + 0x2800) >>> 0
  const pKillerData = (scratchBase + 0x2a00) >>> 0
  const pKillerPath = (scratchBase + 0x2c00) >>> 0
  const pRoom = (scratchBase + 0x3000) >>> 0
  const pRoomEx = (scratchBase + 0x3100) >>> 0
  const pLevel = (scratchBase + 0x3200) >>> 0
  const pAct = (scratchBase + 0x3400) >>> 0
  const pDrlg = (scratchBase + 0x3500) >>> 0
  const pDrop = (scratchBase + 0x3a00) >>> 0
  const ppOutItems = (scratchBase + 0x4000) >>> 0
  const pnOutCount = (scratchBase + 0x4080) >>> 0
  const pSerBuf = (scratchBase + 0x4100) >>> 0

  m.setU32(0x6fd31c1c, 0)
  stageItemGenWorld113c(m, pGame, pRoom, pRoomEx, pLevel, pAct, pDrlg)

  const items: number[] = []
  let outDropperSeedLo = 0
  let outDropperSeedHi = 0

  if (input.mode === 0) {
    const bLad = (input.dropFlags & 0x80) !== 0 ? 1 : 0
    m.setU8((pGame + 0x6a) >>> 0, bLad)
    m.setU8((pGame + 0x6d) >>> 0, input.difficulty & 0xff)
    m.setU32((pGame + 0x70) >>> 0, input.bExpansion ? 1 : 0)
    m.setU32((pGame + 0x74) >>> 0, bLad)
    m.setU16((pGame + 0x78) >>> 0, input.itemFormat & 0xffff)
    m.setU32((pGame + 0xd0) >>> 0, input.gameSeedLo >>> 0)
    m.setU32((pGame + 0xd4) >>> 0, input.gameSeedHi >>> 0)

    let dwDropItemFlags = 0
    let dwDropFlags2 = 0
    if ((input.dropFlags & 0x01) === 0) dwDropFlags2 |= 0x08
    if ((input.dropFlags & 0x02) !== 0) {
      dwDropItemFlags |= 0x800
      dwDropFlags2 |= 0x10
    }
    if ((input.dropFlags & 0x04) !== 0) {
      dwDropItemFlags |= 0x400000
      dwDropFlags2 |= 0x04
    }
    if ((input.dropFlags & 0x08) !== 0) dwDropFlags2 |= 0x02
    if ((input.dropFlags & 0x40) !== 0) dwDropFlags2 |= 0x01

    const bForceSeed = (input.dropFlags & 0x10) !== 0 ? 1 : 0
    const bHasPreset = (input.dropFlags & 0x20) !== 0 ? 1 : 0

    m.setU32((pDrop + 0x08) >>> 0, pGame)
    m.setU32((pDrop + 0x0c) >>> 0, input.ilvl >>> 0)
    m.setU32((pDrop + 0x14) >>> 0, input.targetId >>> 0)
    m.setU32((pDrop + 0x18) >>> 0, 3)
    m.setU32((pDrop + 0x1c) >>> 0, 4816)
    m.setU32((pDrop + 0x20) >>> 0, 4816)
    m.setU32((pDrop + 0x24) >>> 0, pRoom)
    m.setU16((pDrop + 0x28) >>> 0, 1)
    m.setU16((pDrop + 0x2a) >>> 0, input.itemFormat & 0xffff)
    m.setU32((pDrop + 0x2c) >>> 0, bHasPreset >>> 0)
    m.setU32((pDrop + 0x30) >>> 0, input.quality >>> 0)
    m.setU32((pDrop + 0x40) >>> 0, input.uniqueSetIdx >>> 0)
    m.setU32((pDrop + 0x44) >>> 0, (dwDropItemFlags | (bHasPreset !== 0 ? input.presetFlags : 0)) >>> 0)
    m.setU32((pDrop + 0x80) >>> 0, dwDropFlags2 >>> 0)

    if (bForceSeed !== 0 || bHasPreset !== 0) {
      m.setU32((pDrop + 0x48) >>> 0, input.auxSeedLo >>> 0)
      m.setU32((pDrop + 0x4c) >>> 0, input.auxSeedHi >>> 0)
    }
    if (bHasPreset !== 0) {
      m.setU32((pDrop + 0x34) >>> 0, input.presetQty >>> 0)
      m.setU32((pDrop + 0x38) >>> 0, input.presetDur >>> 0)
      m.setU32((pDrop + 0x3c) >>> 0, input.presetMaxDur >>> 0)
      if (input.targetId === 556) {
        m.setU8((pDrop + 0x50) >>> 0, input.ilvl & 0xff)
        m.setU8((pDrop + 0x58) >>> 0, 0x48) // 'H'
        m.setU8((pDrop + 0x59) >>> 0, 0x65) // 'e'
        m.setU8((pDrop + 0x5a) >>> 0, 0x72) // 'r'
        m.setU8((pDrop + 0x5b) >>> 0, 0x6f) // 'o'
        m.setU8((pDrop + 0x5c) >>> 0, 0x00)
      }
    }

    const pItem = D2GAME_CreateItemEx_6FC31490_113c(m, pGame, pDrop, bForceSeed) >>> 0
    if (pItem !== 0) {
      items.push(pItem)
    }
  } else {
    const bSkipNoDrop = (input.dropFlags & 0x01) !== 0 ? 1 : 0
    const cowKingDrop = (input.dropFlags & 0x02) !== 0 ? 1 : 0

    m.setU8((pGame + 0x6a) >>> 0, 1)
    m.setU8((pGame + 0x6d) >>> 0, input.difficulty & 0xff)
    m.setU32((pGame + 0x70) >>> 0, input.bExpansion ? 1 : 0)
    m.setU32((pGame + 0x74) >>> 0, 1)
    m.setU16((pGame + 0x78) >>> 0, input.itemFormat & 0xffff)
    m.setU32((pGame + 0xd0) >>> 0, input.gameSeedLo >>> 0)
    m.setU32((pGame + 0xd4) >>> 0, input.gameSeedHi >>> 0)

    m.setU32(0x6fd31c1c, (((input.nPartyFactor | 0) * 2 - 1) | 0) >>> 0)

    m.setU32((pDropper + 0x00) >>> 0, 1)
    m.setU32((pDropper + 0x04) >>> 0, cowKingDrop !== 0 ? 0x187 : 1)
    m.setU32((pDropper + 0x0c) >>> 0, 1)
    m.setU32((pDropper + 0x10) >>> 0, 1)
    m.setU32((pDropper + 0x14) >>> 0, pDropperData)
    m.setU32((pDropper + 0x1c) >>> 0, pAct)
    m.setU32((pDropper + 0x20) >>> 0, input.auxSeedLo >>> 0)
    m.setU32((pDropper + 0x24) >>> 0, input.auxSeedHi >>> 0)
    m.setU32((pDropper + 0x28) >>> 0, input.auxSeedLo >>> 0)
    m.setU32((pDropper + 0x80) >>> 0, pGame)
    m.setU32((pDropper + 0xc4) >>> 0, 0x00000004)
    stageItemGenDynamicPath113c(m, pDropper, pDropperPath, pRoom, 4816, 4816)
    STATLIST_CreateEx113c(m, pDropper, 0, pGame)
    STATLIST_SetUnitStat113c(m, pDropper, 12, input.ilvl | 0, 0)
    STATLIST_SetUnitStat113c(m, pDropper, 100, 8, 0)

    m.setU32((pKiller + 0x00) >>> 0, 0)
    m.setU32((pKiller + 0x04) >>> 0, 0)
    m.setU32((pKiller + 0x0c) >>> 0, 1)
    m.setU32((pKiller + 0x10) >>> 0, 1)
    m.setU32((pKiller + 0x14) >>> 0, pKillerData)
    m.setU32((pKiller + 0x1c) >>> 0, pAct)
    m.setU32((pKiller + 0x20) >>> 0, 0x12345679)
    m.setU32((pKiller + 0x24) >>> 0, 0x0000029a)
    m.setU32((pKiller + 0x80) >>> 0, pGame)
    m.setU32((pKiller + 0xc4) >>> 0, 0x00000004)
    stageItemGenDynamicPath113c(m, pKiller, pKillerPath, pRoom, 4818, 4816)
    STATLIST_CreateEx113c(m, pKiller, 0, pGame)
    STATLIST_SetUnitStat113c(m, pKiller, 80, input.mfBonus | 0, 0)
    STATLIST_SetUnitStat113c(m, pKiller, 79, input.goldFind | 0, 0)

    const pTc = DATATBLS_GetTreasureClassExRecordFromIdAndLevel113c(m, input.targetId | 0, 0) >>> 0
    if (pTc !== 0) {
      ITEMS_ChooseTreasureClassAndDrop_6FC32380_113c(
        m,
        pGame,
        pDropper,
        pKiller,
        pTc,
        input.quality | 0,
        input.ilvl | 0,
        bSkipNoDrop,
        ppOutItems,
        pnOutCount,
        input.maxDrops | 0,
      )
      const outCount = m.u32(pnOutCount) >>> 0
      for (let di = 0; di < outCount && di < 16; di++) {
        const pItem = m.u32((ppOutItems + di * 4) >>> 0) >>> 0
        if (pItem !== 0) items.push(pItem)
      }
    }

    outDropperSeedLo = m.u32((pDropper + 0x20) >>> 0) >>> 0
    outDropperSeedHi = m.u32((pDropper + 0x24) >>> 0) >>> 0
  }

  const outGameSeedLo = m.u32((pGame + 0xd0) >>> 0) >>> 0
  const outGameSeedHi = m.u32((pGame + 0xd4) >>> 0) >>> 0

  let finalQuality = 0
  let sockets = 0
  let itemMode = 0
  let firstItemId = 0xffff
  let firstIlvl = 0
  let itemFlags = 0
  let fileIndex = -1
  let magicPrefix: readonly [number, number, number] = [0, 0, 0]
  let magicSuffix: readonly [number, number, number] = [0, 0, 0]
  let rarePrefix = 0
  let rareSuffix = 0
  let autoAffix = 0
  let defense = 0
  let durability = 0
  let maxDurability = 0
  let minDamage = 0
  let maxDamage = 0
  let secMinDamage = 0
  let secMaxDamage = 0
  let goldOrQty = 0
  let posX = 0
  let posY = 0
  let bitstreamBytes = 0
  let totalBitstreamBytes = 0
  let outUnitSeedLo = 0
  let outUnitSeedHi = 0
  let outItemSeedLo = 0
  let outItemSeedHi = 0
  let primaryBitstream = new Uint8Array(0)

  const seqChunks: Uint8Array[] = []
  let seqTotalLen = 0

  for (let di = 0; di < items.length; di++) {
    const pItem = items[di]!
    const pID = m.u32((pItem + 0x14) >>> 0) >>> 0
    const pPath = m.u32((pItem + 0x2c) >>> 0) >>> 0

    m.fill(pSerBuf, 256, 0)
    const serBytes = ITEMS_SerializeItemToBuffer113c(m, pItem, pSerBuf, 256, 1, 1, 0) >>> 0
    const serBuf = new Uint8Array(serBytes)
    for (let i = 0; i < serBytes; i++) {
      serBuf[i] = m.u8((pSerBuf + i) >>> 0)
    }
    totalBitstreamBytes += serBytes

    const dwUnitId = m.u32((pItem + 0x0c) >>> 0) >>> 0
    const itemId = m.u32((pItem + 0x04) >>> 0) & 0xffff
    const qual = (ITEMS_GetItemQuality113c(m, pItem) >>> 0) & 0xff
    const ilvlOut = m.u32((pID + 0x2c) >>> 0) & 0xffff
    const cmdFlags = ITEMS_GetCommandFlags113c(m, pItem) >>> 0
    const cellIdx = ITEMS_GetItemCell113c(m, pItem) | 0
    const gOrQ =
      ITEMS_CheckItemTypeIdMemPort113c(m, pItem, 4) !== 0
        ? STATLIST_GetUnitStat113c(m, pItem, 14, 0) | 0
        : STATLIST_GetUnitBaseStat113c(m, pItem, 70, 0) | 0
    const px = pPath !== 0 ? m.u32((pPath + 0x0c) >>> 0) & 0xffff : 0
    const py = pPath !== 0 ? m.u32((pPath + 0x10) >>> 0) & 0xffff : 0
    const uSeedLo = m.u32((pItem + 0x20) >>> 0) >>> 0
    const uSeedHi = m.u32((pItem + 0x24) >>> 0) >>> 0
    const iSeedLo = m.u32((pID + 0x04) >>> 0) >>> 0
    const iSeedHi = m.u32((pID + 0x08) >>> 0) >>> 0

    const frame = new Uint8Array(42)
    writeLe32Bytes(frame, 0, dwUnitId)
    writeLe16Bytes(frame, 4, itemId)
    frame[6] = qual
    frame[7] = ilvlOut & 0xff
    writeLe32Bytes(frame, 8, cmdFlags)
    writeLe32Bytes(frame, 12, cellIdx >>> 0)
    writeLe32Bytes(frame, 16, gOrQ >>> 0)
    writeLe16Bytes(frame, 20, px)
    writeLe16Bytes(frame, 22, py)
    writeLe32Bytes(frame, 24, uSeedLo)
    writeLe32Bytes(frame, 28, uSeedHi)
    writeLe32Bytes(frame, 32, iSeedLo)
    writeLe32Bytes(frame, 36, iSeedHi)
    writeLe16Bytes(frame, 40, serBytes & 0xffff)
    seqChunks.push(frame, serBuf)
    seqTotalLen += 42 + serBytes

    if (di === 0) {
      finalQuality = qual
      sockets = (STATLIST_GetUnitBaseStat113c(m, pItem, 194, 0) >>> 0) & 0xff
      itemMode = m.u32((pItem + 0x10) >>> 0) & 0xff
      firstItemId = itemId
      firstIlvl = ilvlOut
      itemFlags = cmdFlags
      fileIndex = cellIdx
      magicPrefix = [
        ITEMS_GetMagicPrefix113c(m, pItem, 0) & 0xffff,
        ITEMS_GetMagicPrefix113c(m, pItem, 1) & 0xffff,
        ITEMS_GetMagicPrefix113c(m, pItem, 2) & 0xffff,
      ]
      magicSuffix = [
        ITEMS_GetMagicSuffix113c(m, pItem, 0) & 0xffff,
        ITEMS_GetMagicSuffix113c(m, pItem, 1) & 0xffff,
        ITEMS_GetMagicSuffix113c(m, pItem, 2) & 0xffff,
      ]
      rarePrefix = ITEMS_GetRarePrefix113c(m, pItem) & 0xffff
      rareSuffix = ITEMS_GetRareSuffix113c(m, pItem) & 0xffff
      autoAffix = ITEMS_GetAutoAffix113c(m, pItem) & 0xffff
      defense = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 31, 0) & 0xffff)
      durability = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 72, 0) & 0xffff)
      maxDurability = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 73, 0) & 0xffff)
      minDamage = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 21, 0) & 0xffff)
      maxDamage = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 22, 0) & 0xffff)
      secMinDamage = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 23, 0) & 0xffff)
      secMaxDamage = sx16(STATLIST_GetUnitBaseStat113c(m, pItem, 24, 0) & 0xffff)
      goldOrQty = gOrQ
      posX = px
      posY = py
      bitstreamBytes = serBytes
      outUnitSeedLo = uSeedLo
      outUnitSeedHi = uSeedHi
      outItemSeedLo = iSeedLo
      outItemSeedHi = iSeedHi
      primaryBitstream = serBuf
    }
  }

  const dropSeqStream = new Uint8Array(seqTotalLen)
  let seqOff = 0
  for (let i = 0; i < seqChunks.length; i++) {
    const ch = seqChunks[i]!
    dropSeqStream.set(ch, seqOff)
    seqOff += ch.length
  }

  return {
    createdCount: items.length,
    finalQuality,
    sockets,
    itemMode,
    firstItemId,
    firstIlvl,
    itemFlags,
    fileIndex,
    magicPrefix,
    magicSuffix,
    rarePrefix,
    rareSuffix,
    autoAffix,
    defense,
    durability,
    maxDurability,
    minDamage,
    maxDamage,
    secMinDamage,
    secMaxDamage,
    goldOrQty,
    posX,
    posY,
    bitstreamBytes,
    totalBitstreamBytes,
    outGameSeedLo,
    outGameSeedHi,
    outDropperSeedLo,
    outDropperSeedHi,
    outUnitSeedLo,
    outUnitSeedHi,
    outItemSeedLo,
    outItemSeedHi,
    bitstream: primaryBitstream,
    dropSeqStream,
  }
}

export const evaluateItemGenVector113c = evaluateItemgenVector113c
