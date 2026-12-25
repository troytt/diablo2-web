/**
 * Phase 2 Server Stage 3 (`srv-s3`) deterministic regression suite covering all 31 findings
 * across `#2153`, `#2154`, `#2155`, `#2156`, and `#2157` + class-of-bug sweep siblings.
 *
 * Ground truth: official Diablo II: Lord of Destruction v1.13c `D2Common.dll` and `D2Game.dll`.
 */
import { describe, expect, it } from 'vitest'

import { LIVE_SEED_LOOP_CLOCK_PROVIDER_113C } from '../../realm-server/seed-loop-clock.ts'
import {
  DRLGGRID_AllocAndInitGridCells113c,
  SEED_GenerateLoopSeed113c,
  registerSeedLoopClockProvider113c,
} from '../../src/server/common/drlg/drlg-grid.ts'
import {
  DRLGPRESET_SpawnMapAIPathPresets113c,
  MAP_AI_PATH_SWITCH_TABLE_6FD5B260,
} from '../../src/server/common/drlg/drlg-room.ts'
import { DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect113c } from '../../src/server/common/drlg/outdoors.ts'
import { ENVIRONMENT_Alloc113c } from '../../src/server/common/env.ts'
import { hasLoadedByte113c, hasLoadedU32_113c } from '../../src/server/common/fog-linker-113c.ts'
import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  D2CommonAssertError,
  DATATABLES_OFF_113C,
} from '../../src/server/common/inline-helpers.ts'
import {
  ITEMS_CalculateAdditionalCostsForBonusStats113c,
  ITEMS_EvalItemCalc113c,
} from '../../src/server/common/items.ts'
import {
  D2COMMON_LOG_ENABLED_VA_113C,
  D2COMMON_LOG_LOCK_VA_113C,
  LOGGING_WriteFormattedEntry113c,
  LOGGING_WriteLockedEntry113c,
} from '../../src/server/common/logging.ts'
import { MISSILE_RollLimitedFromUnitSeed113c } from '../../src/server/common/missile.ts'
import {
  PATH_AllocDynamicPath113c,
  PATH_Step113c,
} from '../../src/server/common/path.ts'
import {
  MISSILE_ResolveSkillIdByCodeOrRef113c,
  SKILLS_EvalCalcByOffset113c,
} from '../../src/server/common/skills.ts'
import {
  ENVIRONMENT_GetTimeOfDayAndAngle113c,
  ITEMS_ApplyElemMasteryOrPierceStat113c,
  ITEMS_ApplySkillBonusStat113c,
  ITEMS_ReadItemBitstream113c,
  STATES_ToggleState113c,
  STATLIST_AllocList113c,
  STATLIST_CreateEx113c,
  STATLIST_GetStatValue113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import { UNITS_GetAnimOrSeqEventAtFrame113c } from '../../src/server/common/unit.ts'
import { MONREG_RestoreRoomMonstersFromNode113c } from '../../src/server/game/boot-init-gap-a-113c.ts'
import { PLAYER_StartModeOnUnit113c } from '../../src/server/game/c2s-packet-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../src/server/game/game-strc.ts'
import {
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  type SUnitDmgHooks113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c,
  ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c,
} from '../../src/server/game/k2-w4b1-113c.ts'
import { ITEMMODS_ApplyAttackerTakesDamage_6FCCD6C0_113c } from '../../src/server/game/k2-w4b7-113c.ts'
import {
  ITEMS_SpellCastFireballAtCoords_6FCCDEE0_113c,
  ITEMS_SpellCastFireballAtTargetOrPath_6FCCDF20_113c,
} from '../../src/server/game/k2-w6b5-113c.ts'
import { dispatchItemTimerEventK3_113c } from '../../src/server/game/k3-summon-curse-replay-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  initD2GameGlobalsInMem113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import {
  syncActRoomsAndUnitsIntoWorld113c,
  type FallenSliceWorld113c,
} from '../../src/server/game/replay-kernel-113c.ts'
import { dispatchSpellIconHandler113c } from '../../src/server/game/spell-icon-dispatch-113c.ts'
import { ensureD2CommonPathGlobals113c } from '../../src/server/game/tables-bootstrap-113c.ts'
import {
  D2ActStrc,
  D2ActStrc_SIZE,
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2DynamicPathStrc,
  D2EnvironmentStrc,
  D2EnvironmentStrc_SIZE,
  D2ItemStatCostTxt_SIZE,
  D2ItemsTxt_SIZE,
  D2MonStatsTxt_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2SkillsTxt_SIZE,
  D2StatListExStrc_SIZE,
  D2StatListStrc,
  D2StatListStrc_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import { DATATBLS_GetCharTemplateStartLevel113c } from '../../src/server/tables/datatbls-113c.ts'
import { hydrateDrlgDataTablesIntoMemory113c } from '../../src/server/tables/drlg-datatbls-113c.ts'
import {
  hydrateD2CommonItemStaticTables113c,
  hydrateD2GameItemTablesIntoMemory113c,
} from '../../src/server/tables/item-datatbls-113c.ts'
import { hydrateD2GameMonsterTablesIntoMemory113c } from '../../src/server/tables/monster-datatbls-113c.ts'
import {
  SG_ITEM_DATATABLES_VA_113C,
  SG_MAGIC_AFFIX_DATATABLES_VA_113C,
  SG_RARE_AFFIX_DATATABLES_VA_113C,
} from '../../src/server/tables/item-tbls-113c.ts'
import {
  CHARTEMPLATE_LEVEL_START_LUT_VA_113C,
  hydratePhase2dBinTablesIntoMemory113c,
  hydratePhase2dStaticTablesAndBss113c,
} from '../../src/server/tables/phase2d-datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'

function createBaseS3Memory(): {
  m: SparseMemory113c
  pDataTables: number
  pGame: number
} {
  const m = new SparseMemory113c()
  ensureD2CommonPathGlobals113c(m)
  const pDataTables = m.alloc(0x1400) >>> 0
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  const pBitMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)

  // Minimal ItemStatCost table (360 rows)
  const iscCount = 360
  const pIsc = m.alloc(iscCount * D2ItemStatCostTxt_SIZE) >>> 0
  m.setU32((pDataTables + DATATABLES_OFF_113C.pItemStatCostTxt) >>> 0, pIsc)
  m.setU32((pDataTables + DATATABLES_OFF_113C.nItemStatCostTxtRecordCount) >>> 0, iscCount)

  // Minimal MonStats table (32 rows)
  const monCount = 32
  const pMonStats = m.alloc(monCount * D2MonStatsTxt_SIZE) >>> 0
  m.setU32((pDataTables + 0xa78) >>> 0, pMonStats)
  m.setU32((pDataTables + 0xa80) >>> 0, monCount)

  // Minimal Items table (32 rows)
  const itemCount = 32
  const pItems = m.alloc(itemCount * D2ItemsTxt_SIZE) >>> 0
  m.setU32(SG_ITEM_DATATABLES_VA_113C, itemCount)
  m.setU32((SG_ITEM_DATATABLES_VA_113C + 4) >>> 0, pItems)
  m.setU32(0x6fdefb94, itemCount)
  m.setU32(0x6fdefb98, pItems)

  // Minimal Skills table (64 rows)
  const skillsCount = 64
  const pSkills = m.alloc(skillsCount * D2SkillsTxt_SIZE) >>> 0
  m.setU32((pDataTables + 0xb98) >>> 0, pSkills)
  m.setU32((pDataTables + 0xba0) >>> 0, skillsCount)

  const pGame = m.alloc(0x1f00) >>> 0
  m.setU32((pGame + 0x1c) >>> 0, 0x11220000)
  m.setU32((pGame + 0xa8) >>> 0, 200)
  m.setU32((pGame + 0x50) >>> 0, 0x12345678)
  m.setU32((pGame + 0x54) >>> 0, 0x29a)
  return { m, pDataTables, pGame }
}

function writeAscii(m: SparseMemory113c, addr: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    m.setU8((addr + i) >>> 0, text.charCodeAt(i) & 0xff)
  }
  m.setU8((addr + text.length) >>> 0, 0)
}

function createRoomWithGrid(
  m: SparseMemory113c,
  subX: number,
  subY: number,
  subW: number,
  subH: number,
  levelId = 1,
): { pRoom: number; pGrid: number; pCells: number; pRoomEx: number } {
  const pDrlg = m.alloc(0x80) >>> 0
  const pLevel = m.alloc(0x240) >>> 0
  m.setU32((pLevel + 0x00) >>> 0, pDrlg)
  m.setU32((pLevel + 0x04) >>> 0, levelId >>> 0)

  const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pRoomEx, D2RoomExStrc.nTileXPos, Math.floor(subX / 5))
  m.set(pRoomEx, D2RoomExStrc.nTileYPos, Math.floor(subY / 5))
  m.set(pRoomEx, D2RoomExStrc.nTileWidth, Math.ceil(subW / 5))
  m.set(pRoomEx, D2RoomExStrc.nTileHeight, Math.ceil(subH / 5))

  const pCells = m.alloc(subW * subH * 2) >>> 0
  const pGrid = m.alloc(D2RoomCollisionGridStrc_SIZE) >>> 0
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, subX)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, subY)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, subW)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, subH)
  m.set(pGrid, D2RoomCollisionGridStrc.nTileX, Math.floor(subX / 5))
  m.set(pGrid, D2RoomCollisionGridStrc.nTileY, Math.floor(subY / 5))
  m.set(pGrid, D2RoomCollisionGridStrc.nTileWidth, Math.ceil(subW / 5))
  m.set(pGrid, D2RoomCollisionGridStrc.nTileHeight, Math.ceil(subH / 5))
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)

  const pCoords = m.alloc(0x20) >>> 0
  m.setU32((pCoords + 0x00) >>> 0, subX >>> 0)
  m.setU32((pCoords + 0x04) >>> 0, subY >>> 0)
  m.setU32((pCoords + 0x08) >>> 0, subW >>> 0)
  m.setU32((pCoords + 0x0c) >>> 0, subH >>> 0)
  m.setU32((pCoords + 0x10) >>> 0, Math.floor(subX / 5) >>> 0)
  m.setU32((pCoords + 0x14) >>> 0, Math.floor(subY / 5) >>> 0)
  m.setU32((pCoords + 0x18) >>> 0, Math.ceil(subW / 5) >>> 0)
  m.setU32((pCoords + 0x1c) >>> 0, Math.ceil(subH / 5) >>> 0)

  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pCollisionGrid, pGrid)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, subX)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, subY)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, subW)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, subH)
  m.setU32((pRoom + 0x6c) >>> 0, 0x13579bdf)
  m.setU32((pRoom + 0x70) >>> 0, 0x2468ace0)

  const ppNear = m.alloc(4) >>> 0
  m.setU32(ppNear, pRoom)
  m.set(pRoom, D2ActiveRoomStrc.ppRoomsNear, ppNear)
  m.set(pRoom, D2ActiveRoomStrc.nRoomsNear, 1)
  return { pRoom, pGrid, pCells, pRoomEx }
}

describe('Phase 2 Server Stage 3 (srv-s3) v1.13c parity regressions (#2153-#2157)', () => {
  it('#2153 SRV-S3-0x6FD59D90-01: MONREG_RestoreRoomMonstersFromNode passes dereferenced pMapAI (not &pMon->pMapAI) to 0x6FD59D90 on both cleanup paths', () => {
    const { m, pGame } = createBaseS3Memory()
    // Build a room in Act 1 (level 1) with an existing inactive monster node holding pMapAI at +0x24.
    const { pRoom } = createRoomWithGrid(m, 50, 50, 20, 20, 1)

    // Levels.bin / act lookup for level 1 -> act 0
    const pRoomNode = m.alloc(0x40) >>> 0
    m.setU32((pRoomNode + 0x00) >>> 0, 50)
    m.setU32((pRoomNode + 0x04) >>> 0, 50)

    const pMonNode = m.alloc(0x5c) >>> 0
    const pMapAI = m.alloc(0x10) >>> 0
    const pPosition = m.alloc(0x20) >>> 0
    m.setU32((pMapAI + 0x04) >>> 0, pPosition)
    m.setU32((pMonNode + 0x00) >>> 0, 55)
    m.setU32((pMonNode + 0x04) >>> 0, 55)
    m.setU32((pMonNode + 0x08) >>> 0, 1)
    m.setU32((pMonNode + 0x14) >>> 0, 0x0100) // dwFlags14 & 0x100 -> final cleanup path
    m.setU32((pMonNode + 0x24) >>> 0, pMapAI)
    // Put a non-pointer integer AI param at +0x28 so passing (pMon+0x24) would try to free 0x0000007B!
    m.setU32((pMonNode + 0x28) >>> 0, 0x7b)
    m.setU32((pRoomNode + 0x0c) >>> 0, pMonNode)

    // Link pRoomNode into pGame->pActRoomList[0] (+0xd8)
    m.setU32((pGame + 0xd8) >>> 0, pRoomNode)

    const freedPtrs: number[] = []
    ;(m as SparseMemory113c & { free?: (p: number) => void }).free = (p: number) => {
      freedPtrs.push(p >>> 0)
    }

    MONREG_RestoreRoomMonstersFromNode113c(m, pGame, pRoom)

    expect(freedPtrs).toContain(pPosition)
    expect(freedPtrs).toContain(pMapAI)
    expect(freedPtrs).not.toContain((pMonNode + 0x24) >>> 0)
    expect(freedPtrs).not.toContain(0x7b)
  })

  it('#2153 SRV-S3-0x6FD5AFD0-01: DRLGPRESET_SpawnMapAIPathPresets works without pre-seeded 0x6FD5B260 and skips y+=3 strictly on seq in {0,4,8,16,29,39}', () => {
    const m = new SparseMemory113c()
    expect(hasLoadedByte113c(m, 0x6fd5b260)).toBe(false)
    expect(MAP_AI_PATH_SWITCH_TABLE_6FD5B260.length).toBe(40)

    const runWithSeq = (seq: number): number => {
      const pMap = m.alloc(0x40) >>> 0
      m.setU32((pMap + 0x10) >>> 0, 10)
      m.setU32((pMap + 0x14) >>> 0, 20)
      m.setU32((pMap + 0x1c) >>> 0, 5) // nSizeY = 5
      m.setU32((pMap + 0x38) >>> 0, 0)

      const pOriGrid = m.alloc(0x20) >>> 0
      const pRowOffsets = m.alloc(5 * 4) >>> 0
      const pCells = m.alloc(5 * 4) >>> 0
      for (let y = 0; y < 5; y++) {
        m.setU32((pRowOffsets + y * 4) >>> 0, y)
        // style = 4 (bits 20..25), seq = seq (bits 8..15)
        const cell = ((4 << 20) | ((seq & 0xff) << 8)) >>> 0
        m.setU32((pCells + y * 4) >>> 0, cell)
      }
      m.setU32((pOriGrid + 0x00) >>> 0, pCells)
      m.setU32((pOriGrid + 0x04) >>> 0, pRowOffsets)

      DRLGPRESET_SpawnMapAIPathPresets113c(m, pMap, 0, 0, pOriGrid)

      let count = 0
      let pNode = m.u32((pMap + 0x38) >>> 0) >>> 0
      while (pNode !== 0) {
        count++
        pNode = m.u32((pNode + 0x0c) >>> 0) >>> 0
      }
      return count
    }

    // For nSizeY=5: if seq triggers y+=3, rows 0 and 4 execute -> 2 * 5 = 10 preset units.
    // Otherwise rows 0..4 all execute -> 5 * 5 = 25 preset units.
    for (const skipSeq of [0, 4, 8, 16, 29, 39]) {
      expect(runWithSeq(skipSeq), `seq=${skipSeq}`).toBe(10)
    }
    for (const stepSeq of [1, 2, 3, 5, 15, 28, 30, 38]) {
      expect(runWithSeq(stepSeq), `seq=${stepSeq}`).toBe(25)
    }
  })

  it('#2153 SRV-S3-0x6FD9CB90-01: MONREG_RestoreRoomMonstersFromNode executes 0x6FC67450 + 0x6FD9CB90 fallback when exact & radius-5 spawns fail', () => {
    const { m, pGame } = createBaseS3Memory()
    // 20x20 room at (100, 100); block radius-5 neighborhood around (110, 110) with wall bit 0x0001,
    // leaving outer perimeter cells free so 0x6FD9CB90 finds a valid tile.
    const { pRoom, pCells } = createRoomWithGrid(m, 100, 100, 20, 20, 1)
    for (let dy = 0; dy < 20; dy++) {
      for (let dx = 0; dx < 20; dx++) {
        const blocked = Math.abs(dx - 10) <= 6 && Math.abs(dy - 10) <= 6
        m.setU16((pCells + (dy * 20 + dx) * 2) >>> 0, blocked ? 0x0001 : 0)
      }
    }

    const pRoomNode = m.alloc(0x40) >>> 0
    m.setU32((pRoomNode + 0x00) >>> 0, 100)
    m.setU32((pRoomNode + 0x04) >>> 0, 100)

    const pMonNode = m.alloc(0x5c) >>> 0
    m.setU32((pMonNode + 0x00) >>> 0, 110)
    m.setU32((pMonNode + 0x04) >>> 0, 110)
    m.setU32((pMonNode + 0x08) >>> 0, 1)
    m.setU32((pMonNode + 0x0c) >>> 0, 777)
    m.setU32((pMonNode + 0x2c) >>> 0, 1)
    m.setU32((pRoomNode + 0x0c) >>> 0, pMonNode)
    m.setU32((pGame + 0xd8) >>> 0, pRoomNode)

    beginVaTrace113c()
    MONREG_RestoreRoomMonstersFromNode113c(m, pGame, pRoom)
    const hits = endVaTrace113c()

    expect(hits.has('D2Game:0x6FC67450')).toBe(true)
    expect(hits.has('D2Common:0x6FD9CB90')).toBe(true)
  })

  it('#2153 SRV-S3-0x6FDC0BB0-01: PATH_Step with guided monster flag 0x10 and 90x90 IDA* recompute does not clobber F25 pOutPos to (0,0)', () => {
    const { m } = createBaseS3Memory()
    // 90x90 room -> (90+6)*(90+6) = 9,216 u32 cells > 8,028, which previously wiped F25 (0x7FF13000)
    const { pRoom, pCells } = createRoomWithGrid(m, 100, 100, 90, 90, 1)
    // Block the tile directly ahead of the monster at (111, 110) so raymarch returns bBlocked=1
    m.setU16((pCells + (10 * 90 + 11) * 2) >>> 0, 0x0001)

    const pUnit = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pUnit, D2UnitStrc.dwUnitType, 1) // monster
    m.set(pUnit, D2UnitStrc.dwClassId, 1)
    m.set(pUnit, D2UnitStrc.dwUnitId, 42)
    PATH_AllocDynamicPath113c(m, 0, pRoom, 110, 110, pUnit, 1)
    const pPath = m.get(pUnit, D2UnitStrc.pPath) >>> 0
    expect(pPath).not.toBe(0)

    // Configure dynamic path: pathType=0 (IDA*), moving flag 0x20 + guided flag 0x10,
    // move test mask 0x1C09 (detects wall bit 0x0001), target waypoint (115,110) ahead of (110,110).
    m.set(pPath, D2DynamicPathStrc.nMoveTestCollisionMask, 0x1c09)
    m.setU32((pPath + 0x3c) >>> 0, 0) // pathType = 0 (IDA*)
    m.setU32((pPath + 0x34) >>> 0, (m.u32((pPath + 0x34) >>> 0) | 0x30) >>> 0)
    m.setU32((pPath + 0x24) >>> 0, 0)
    m.setU32((pPath + 0x28) >>> 0, 1)
    m.set(pPath, D2DynamicPathStrc.tDirectionVectorX, 0x1000) // unit +X direction (4096 = 1.0)
    m.set(pPath, D2DynamicPathStrc.tDirectionVectorY, 0)
    m.setU32((pPath + 0x7c) >>> 0, 0x00010000) // dwVelocity -> velX = 0x40000 (4 subtiles at rate 0x100)
    m.set(pPath, D2DynamicPathStrc.wTargetX, 115)
    m.set(pPath, D2DynamicPathStrc.wTargetY, 110)
    // Waypoint array at +0x98: point[0] = (115, 110)
    m.setU16((pPath + 0x98) >>> 0, 115)
    m.setU16((pPath + 0x9a) >>> 0, 110)
    m.setU16((pPath + 0x14) >>> 0, 115)
    m.setU16((pPath + 0x16) >>> 0, 110)
    m.setU16((pPath + 0x18) >>> 0, 115)
    m.setU16((pPath + 0x1a) >>> 0, 110)

    beginVaTrace113c()
    PATH_Step113c(m, pUnit, 0x100)
    const hits = endVaTrace113c()

    expect(hits.has('D2Common:0x6FDC0BB0')).toBe(true)
    // Unit position must remain in room (not corrupted to (0, 0))
    const finalX = m.u16((pPath + 0x02) >>> 0)
    const finalY = m.u16((pPath + 0x06) >>> 0)
    expect(finalX).toBeGreaterThanOrEqual(100)
    expect(finalY).toBeGreaterThanOrEqual(100)
  })

  it('#2154 SRV-S3-0x6FD95780-01: legacy (ver<=92) stat 0xBC encodes layer as rem3 + div3*8 (skillTab + playerClass*8)', () => {
    const m = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(m)
    const pDataTables = hydrateD2GameMonsterTablesIntoMemory113c(m)
    hydrateD2CommonItemStaticTables113c(m)
    hydrateD2GameItemTablesIntoMemory113c(m, pDataTables)

    const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
    const pItemData = m.alloc(0x80) >>> 0
    const pStaticPath = m.alloc(0x20) >>> 0
    m.set(pItem, D2UnitStrc.dwUnitType, 4)
    m.set(pItem, D2UnitStrc.dwClassId, 522) // ring ('rin ')
    m.set(pItem, D2UnitStrc.dwUnitId, 101)
    m.set(pItem, D2UnitStrc.pUnitData, pItemData)
    m.set(pItem, D2UnitStrc.pPath, pStaticPath)
    // Attach extended StatListEx (flag 0x80000000) so parsed sublists merge onto pItem
    const pItemSL = STATLIST_CreateEx113c(m, pItem, 0x80000000) >>> 0
    m.set(pItem, D2UnitStrc.pStatListEx, pItemSL)
    // ITEMFLAG_IDENTIFIED (0x10) so stats list is read
    m.setU32((pItemData + 0x18) >>> 0, 0x00000010)

    // Encode minimal legacy (ver=92) non-simple normal ring ('rin ' = 0x206E6972) ending with two 0xBC stats:
    const bits: number[] = []
    const pushBits = (val: number, width: number): void => {
      for (let i = 0; i < width; i++) bits.push((val >>> i) & 1)
    }
    pushBits(0, 10) // fmt
    pushBits(0, 3) // mode=0 (stored)
    pushBits(0, 4) // bodyLoc
    pushBits(0, 4) // gX
    pushBits(0, 4) // gY
    pushBits(1, 3) // page
    pushBits(0x206e6972, 32) // 'rin '
    pushBits(0, 3) // nSockets
    pushBits(10, 7) // ilvl
    pushBits(2, 4) // quality = normal (2)
    pushBits(0, 1) // hasGfx
    pushBits(0, 1) // hasClassInfo (autoMagic)
    pushBits(0xbc, 9)
    pushBits((3 << 5) | (1 * 3 + 2), 10) // +3 Sorceress (1) Cold (2)
    pushBits(0xbc, 9)
    pushBits((9 << 5) | (3 * 3 + 1), 10) // +9->clamped 7 Paladin (3) Offensive Auras (1)
    pushBits(0x1ff, 9)

    const byteLen = Math.ceil(bits.length / 8)
    const pBuf = m.alloc(byteLen + 16) >>> 0
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] !== 0) {
        const bAddr = (pBuf + (i >>> 3)) >>> 0
        m.setU8(bAddr, m.u8(bAddr) | (1 << (i & 7)))
      }
    }
    const pBitStream = m.alloc(0x14) >>> 0
    m.setU32((pBitStream + 0x00) >>> 0, pBuf)
    m.setU32((pBitStream + 0x04) >>> 0, (byteLen + 16) << 3) // bit capacity!
    m.setU32((pBitStream + 0x08) >>> 0, 0)
    m.setU32((pBitStream + 0x0c) >>> 0, 0)
    m.setU32((pBitStream + 0x10) >>> 0, 0)

    const ok = ITEMS_ReadItemBitstream113c(m, pItem, pBitStream, 0, 0, 0, 92)
    expect(ok).toBe(1)

    // Sorceress (class=1) Cold (tab=2) -> layer = 2 + 1*8 = 10 (NOT 1 + 2*8 = 17)
    expect(STATLIST_GetUnitStat113c(m, pItem, 0xbc, 10)).toBe(3)
    expect(STATLIST_GetUnitStat113c(m, pItem, 0xbc, 17)).toBe(0)
    // Paladin (class=3) Offensive Auras (tab=1) -> layer = 1 + 3*8 = 25, levels clamped to 7
    expect(STATLIST_GetUnitStat113c(m, pItem, 0xbc, 25)).toBe(7)
    expect(STATLIST_GetUnitStat113c(m, pItem, 0xbc, 11)).toBe(0)
  })

  it('#2155 SRV-S3-0x6FCCD6C0-01: Attacker Takes Cold Damage invokes 0x6FCFCF20 strictly once per proc', () => {
    const { m, pGame } = createBaseS3Memory()
    const pDefender = m.alloc(D2UnitStrc_SIZE) >>> 0
    const pAttacker = m.alloc(D2UnitStrc_SIZE) >>> 0
    const { pRoom } = createRoomWithGrid(m, 50, 50, 20, 20, 1)
    m.set(pDefender, D2UnitStrc.dwUnitType, 0)
    m.set(pDefender, D2UnitStrc.dwAnimMode, 1)
    m.set(pAttacker, D2UnitStrc.dwUnitType, 1)
    m.set(pAttacker, D2UnitStrc.dwAnimMode, 1)
    m.set(pAttacker, D2UnitStrc.dwFlags, 0x04) // attackable bit 2
    PATH_AllocDynamicPath113c(m, 0, pRoom, 55, 55, pAttacker, 0)
    const pMonData = m.alloc(0x60) >>> 0
    m.set(pAttacker, D2UnitStrc.pUnitData, pMonData)

    const pDefSL = STATLIST_CreateEx113c(m, pDefender, 0x40) >>> 0
    const pAttSL = STATLIST_CreateEx113c(m, pAttacker, 0x40) >>> 0
    m.set(pDefender, D2UnitStrc.pStatListEx, pDefSL)
    m.set(pAttacker, D2UnitStrc.pStatListEx, pAttSL)
    STATLIST_SetUnitStat113c(m, pDefender, 12, 20, 0)
    STATLIST_SetUnitStat113c(m, pAttacker, 12, 15, 0)
    STATLIST_SetUnitStat113c(m, pAttacker, 6, 100 << 8, 0)
    STATLIST_SetUnitStat113c(m, pAttacker, 7, 100 << 8, 0)
    // Stat 128 (item_attackertakesdamage) = 60 (> 50% max HP so hit recovery / side effects fire)
    STATLIST_SetUnitStat113c(m, pDefender, 128, 60, 0)

    const prevHooks = getDefaultSUnitDmgHooks113c()
    let sideEffectCalls = 0
    const spyHooks: SUnitDmgHooks113c = {
      ...(prevHooks ?? {}),
      onUnitFlagsUpdated: () => {
        sideEffectCalls++
      },
    }
    setDefaultSUnitDmgHooks113c(spyHooks)
    try {
      const ok = ITEMMODS_ApplyAttackerTakesDamage_6FCCD6C0_113c(
        m,
        pGame,
        pDefender,
        pAttacker,
        0,
        (128 << 16) >>> 0,
      )
      expect(ok).toBe(1)
      expect(sideEffectCalls).toBe(1)
    } finally {
      setDefaultSUnitDmgHooks113c(prevHooks)
    }
  })

  it('#2155 SRV-S3-0x6FCCDEE0-01 & 0x6FCCDF20-01: Fireball item spells propagate 0 when cast fails (STATE_UNINTERRUPTABLE 0x36)', () => {
    const { m, pGame } = createBaseS3Memory()
    const pPlayer = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pPlayer, D2UnitStrc.dwUnitType, 0)
    m.set(pPlayer, D2UnitStrc.dwClassId, 1)
    m.set(pPlayer, D2UnitStrc.dwUnitId, 1)
    const pPath = m.alloc(0x200) >>> 0
    m.set(pPlayer, D2UnitStrc.pPath, pPath)
    const pPlrSL = STATLIST_CreateEx113c(m, pPlayer, 0x40) >>> 0
    m.set(pPlayer, D2UnitStrc.pStatListEx, pPlrSL)

    const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pItem, D2UnitStrc.dwUnitType, 4)
    m.set(pItem, D2UnitStrc.dwClassId, 1) // valid Items.txt row 1

    // Set STATE_UNINTERRUPTABLE (0x36) so 0x6FD11730 returns 0
    STATES_ToggleState113c(m, pPlayer, 0x36, 1)

    expect(
      ITEMS_SpellCastFireballAtCoords_6FCCDEE0_113c(m, pGame, pPlayer, pItem, 0, 100, 100, 0),
    ).toBe(0)
    expect(
      dispatchSpellIconHandler113c(m, 0x6fccdee0, pGame, pPlayer, pItem, 0, 100, 100, 0),
    ).toBe(0)

    expect(
      ITEMS_SpellCastFireballAtTargetOrPath_6FCCDF20_113c(m, pGame, pPlayer, pItem, 0, 100, 100, 0),
    ).toBe(0)
    expect(
      dispatchSpellIconHandler113c(m, 0x6fccdf20, pGame, pPlayer, pItem, 0, 100, 100, 0),
    ).toBe(0)

    // Invalid item class (-1) also returns 0
    m.set(pItem, D2UnitStrc.dwClassId, 0xffffffff)
    expect(dispatchSpellIconHandler113c(m, 0x6fccdee0, pGame, pPlayer, pItem, 0, 10, 10, 0)).toBe(0)
    expect(dispatchSpellIconHandler113c(m, 0x6fccdf20, pGame, pPlayer, pItem, 0, 10, 10, 0)).toBe(0)
  })

  it('#2155 SRV-S3-0x6FCF1780-01 & #2157 SRV-S3-0x6FCF1790-01: dispatchItemTimerEventK3 routes evType 12->0x6FCF1780, 4->0x6FCF1790, ignores 0, and invokes custom pfnHandler', () => {
    const { m, pGame } = createBaseS3Memory()
    m.setU32((pGame + 0xa8) >>> 0, 500)

    const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pItem, D2UnitStrc.dwUnitType, 4)
    m.set(pItem, D2UnitStrc.dwUnitId, 99)
    const pListEx = m.alloc(D2StatListExStrc_SIZE) >>> 0
    m.set(pItem, D2UnitStrc.pStatListEx, pListEx)
    const pTimedSub = m.alloc(D2StatListStrc_SIZE) >>> 0
    m.set(pTimedSub, D2StatListStrc.dwFlags, 0x00000000)
    m.set(pTimedSub, D2StatListStrc.dwExpireFrame, 450) // expired (< 500)
    m.setU32((pListEx + 0x3c) >>> 0, pTimedSub)

    // evType === 12 -> 0x6FCF1780 -> D2Common!#11093 (0x6FD8ADD0)
    beginVaTrace113c()
    dispatchItemTimerEventK3_113c(m, pGame, pItem, 12, 0)
    const hits12 = endVaTrace113c()
    expect(hits12.has('D2Game:0x6FCF1780')).toBe(true)
    expect(hits12.has('D2Common:0x6FD8ADD0')).toBe(true)

    // evType === 4 -> 0x6FCF1790
    beginVaTrace113c()
    dispatchItemTimerEventK3_113c(m, pGame, pItem, 4, 0)
    const hits4 = endVaTrace113c()
    expect(hits4.has('D2Game:0x6FCF1790')).toBe(true)

    // evType === 0 -> NULL in 0x6FD1B110[0], must NOT invoke 0x6FCFA480
    beginVaTrace113c()
    dispatchItemTimerEventK3_113c(m, pGame, pItem, 0, 0)
    const hits0 = endVaTrace113c()
    expect(hits0.has('D2Game:0x6FCFA480')).toBe(false)

    // Custom pfnHandler === 0x6FD00410 must dispatch directly without falling into default table
    beginVaTrace113c()
    dispatchItemTimerEventK3_113c(m, pGame, pItem, 3, 0x6fd00410, 0, 0)
    const hitsCustom = endVaTrace113c()
    expect(hitsCustom.has('D2Game:0x6FD00410')).toBe(true)
    expect(hitsCustom.has('D2Game:0x6FCFA480')).toBe(false)
  })

  it('#2156 SRV-S3-0x6FC34F20-01 + sibling 0x6FC34BF0: Classic rare & crafted affix conflict retry loops run 252 attempts (not 251)', () => {
    const setupAffixEnv = () => {
      const m = new SparseMemory113c()
      ensureD2CommonPathGlobals113c(m)
      const pDataTables = hydrateD2GameMonsterTablesIntoMemory113c(m)
      hydrateD2CommonItemStaticTables113c(m)
      hydrateD2GameItemTablesIntoMemory113c(m, pDataTables)
      // Use real hydrated ItemTypes/Items/RarePrefix/RareSuffix tables, then point
      // sgMagicAffixDataTables to a 2-row synthetic table (1 suffix at row 1 + 1 prefix at row 2,
      // both bRare=1, dwGroup=77, itype[0]=10=ring) so Classic rare/crafted affix rolls always
      // collide with pre-populated slot 2 and hit the exact 252-retry cap on every affix!
      const pAffixTable = m.alloc(4 * 0x90) >>> 0
      for (const rowIdx of [1, 2]) {
        const pRow = (pAffixTable + rowIdx * 0x90) >>> 0
        m.setU16((pRow + 0x22) >>> 0, 0) // wVersion = 0 (Classic)
        m.setU32((pRow + 0x24) >>> 0, 0xffffffff) // dwModCode[0] = -1 (skip socket check)
        m.setU8((pRow + 0x54) >>> 0, 1) // bRare = 1
        m.setU32((pRow + 0x58) >>> 0, 1) // dwLevel = 1
        m.setU32((pRow + 0x5c) >>> 0, 77) // dwGroup = 77
        m.setU16((pRow + 0x6a) >>> 0, 10) // itype[0] = 10 (ring)
      }
      const pSuffixStart = (pAffixTable + 1 * 0x90) >>> 0
      const pPrefixStart = (pAffixTable + 2 * 0x90) >>> 0
      const pAutoStart = (pAffixTable + 3 * 0x90) >>> 0
      m.setU32((SG_MAGIC_AFFIX_DATATABLES_VA_113C + 0x00) >>> 0, 3)
      m.setU32((SG_MAGIC_AFFIX_DATATABLES_VA_113C + 0x04) >>> 0, pAffixTable)
      m.setU32((SG_MAGIC_AFFIX_DATATABLES_VA_113C + 0x08) >>> 0, pSuffixStart)
      m.setU32((SG_MAGIC_AFFIX_DATATABLES_VA_113C + 0x0c) >>> 0, pPrefixStart)
      m.setU32((SG_MAGIC_AFFIX_DATATABLES_VA_113C + 0x10) >>> 0, pAutoStart)
      void SG_RARE_AFFIX_DATATABLES_VA_113C

      const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
      const pItemData = m.alloc(0x80) >>> 0
      m.set(pItem, D2UnitStrc.dwUnitType, 4)
      m.set(pItem, D2UnitStrc.dwClassId, 522) // ring ('rin ', itemType = 10)
      m.set(pItem, D2UnitStrc.pUnitData, pItemData)
      m.setU32((pItem + 0x20) >>> 0, 0x12345679)
      m.setU32((pItem + 0x24) >>> 0, 0x29a)
      m.setU32((pItemData + 0x2c) >>> 0, 10) // ilvl = 10
      m.setU16((pItemData + 0x30) >>> 0, 0) // wItemFormat = 0 (Classic)
      // Pre-populate slot 2 (not slot 0, which !assigned clears) with prefix id 3 (row 2) & suffix id 2 (row 1)
      // so EVERY affix roll collides on all 252 retries!
      m.setU16((pItemData + 0x3c) >>> 0, 3) // wMagicPrefix[2] = 3
      m.setU16((pItemData + 0x42) >>> 0, 2) // wMagicSuffix[2] = 2

      const pDrop = m.alloc(0x100) >>> 0
      m.setU32((pDrop + 0x0c) >>> 0, 10)
      return { m, pItem, pDrop, pSuffixRareByte: (pSuffixStart + 0x54) >>> 0, pPrefixRareByte: (pPrefixStart + 0x54) >>> 0 }
    }

    // Measure exact retry iterations via spy on `m.u8(pAffixRow + 0x54)` (bRare), which is read
    // strictly once per retry attempt inside ITEMS_RollAutoMagicAffixId_6FC348A0_113c.
    {
      const { m, pItem, pDrop, pSuffixRareByte, pPrefixRareByte } = setupAffixEnv()
      let retryAttempts = 0
      const origU8 = m.u8.bind(m)
      m.u8 = (addr: number): number => {
        const a = addr >>> 0
        if (a === pSuffixRareByte || a === pPrefixRareByte) retryAttempts++
        return origU8(addr)
      }
      ITEMS_RollAndApplyTemperedOrRareItemAffixes_6FC34F20_113c(m, pItem, pDrop)
      // 4..6 rolled affixes, each running exactly 252 conflict retries (never 251).
      expect(retryAttempts % 252).toBe(0)
      expect(retryAttempts).toBeGreaterThanOrEqual(4 * 252)
      expect(retryAttempts).toBeLessThanOrEqual(6 * 252)
    }

    {
      const { m, pItem, pDrop, pSuffixRareByte, pPrefixRareByte } = setupAffixEnv()
      let retryAttempts = 0
      const origU8 = m.u8.bind(m)
      m.u8 = (addr: number): number => {
        const a = addr >>> 0
        if (a === pSuffixRareByte || a === pPrefixRareByte) retryAttempts++
        return origU8(addr)
      }
      ITEMS_RollAndApplyCraftedItemAffixes_6FC34BF0_113c(m, pItem, pDrop)
      // Crafted rolls 1..4 affixes, each running exactly 252 conflict retries (never 251).
      expect(retryAttempts % 252).toBe(0)
      expect(retryAttempts).toBeGreaterThanOrEqual(252)
      expect(retryAttempts).toBeLessThanOrEqual(4 * 252)
    }
  })

  it('#2157 SRV-S3-0x6FCCE200-01: syncActRoomsAndUnitsIntoWorld registers newly reanimated monsters immediately even when hasFullDrlg is false', () => {
    const { m, pGame } = createBaseS3Memory()
    const { pRoom } = createRoomWithGrid(m, 100, 100, 20, 20, 1)
    const pAct = m.alloc(D2ActStrc_SIZE) >>> 0
    m.setU32((pAct + 0x10) >>> 0, pRoom)
    m.setU32((pGame + 0xbc) >>> 0, pAct)

    const pReanimated = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pReanimated, D2UnitStrc.dwUnitType, 1)
    m.set(pReanimated, D2UnitStrc.dwClassId, 1)
    m.set(pReanimated, D2UnitStrc.dwUnitId, 505)
    m.set(pReanimated, D2UnitStrc.dwAnimMode, 0x0e)
    PATH_AllocDynamicPath113c(m, 0, pRoom, 105, 105, pReanimated, 0)
    m.set(pRoom, D2ActiveRoomStrc.pUnitFirst, pReanimated)
    SUNIT_InsertServerUnit113c(m, pGame, pReanimated)

    const world = {
      m,
      pGame,
      hasFullDrlg: false,
      roomByPtr: new Map(),
      unitsByKey: new Map(),
      monsterById: new Map(),
      pathUnitByPtr: new Map(),
    } as unknown as FallenSliceWorld113c

    syncActRoomsAndUnitsIntoWorld113c(world)
    expect(world.monsterById.get(505)).toBe(pReanimated)
    expect(world.pathUnitByPtr.has(pReanimated)).toBe(true)
  })

  it('#2157 SRV-S3-0x6FD62AF0-01 & 0x6FD62C00-01: BSS log globals zero-seeded, printf specifiers parsed, and 0x6FC98430 logs missing target via 0x6FD62C00', () => {
    // 1. Hydrators zero-seed 0x6FDF1470 and 0x6FDF1474
    const mFresh = new SparseMemory113c()
    hydratePhase2dStaticTablesAndBss113c(mFresh)
    expect(hasLoadedU32_113c(mFresh, D2COMMON_LOG_LOCK_VA_113C)).toBe(true)
    expect(hasLoadedU32_113c(mFresh, D2COMMON_LOG_ENABLED_VA_113C)).toBe(true)
    expect(mFresh.u32(D2COMMON_LOG_LOCK_VA_113C)).toBe(0)
    expect(mFresh.u32(D2COMMON_LOG_ENABLED_VA_113C)).toBe(0)

    const mDrlg = new SparseMemory113c()
    const pDt = mDrlg.alloc(0x1000) >>> 0
    mDrlg.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDt)
    hydrateDrlgDataTablesIntoMemory113c(mDrlg)
    expect(hasLoadedU32_113c(mDrlg, D2COMMON_LOG_LOCK_VA_113C)).toBe(true)
    expect(hasLoadedU32_113c(mDrlg, D2COMMON_LOG_ENABLED_VA_113C)).toBe(true)

    // 2. printf width/precision/%*/%s parsing when gbLogEnabled != 0
    const mLog = new SparseMemory113c()
    mLog.setU32(D2COMMON_LOG_ENABLED_VA_113C, 1)
    const pFile = mLog.alloc(32) >>> 0
    const pFmt = mLog.alloc(64) >>> 0
    const pStrArg = mLog.alloc(32) >>> 0
    const pVa = mLog.alloc(32) >>> 0
    writeAscii(mLog, pFile, 'PlrModes.cpp')
    writeAscii(mLog, pFmt, 'w=%*.*s n=%04d f=%.2f')
    writeAscii(mLog, pStrArg, 'hello')
    mLog.setU32(pVa + 0, 8) // width '*'
    mLog.setU32(pVa + 4, 5) // precision '*'
    mLog.setU32(pVa + 8, pStrArg) // '%s'
    mLog.setU32(pVa + 12, 42) // '%04d'
    mLog.setU32(pVa + 16, 0) // double lo
    mLog.setU32(pVa + 20, 0x3ff00000) // double hi

    const u32Reads: number[] = []
    const origU32 = mLog.u32.bind(mLog)
    mLog.u32 = (p: number): number => {
      u32Reads.push(p >>> 0)
      return origU32(p)
    }
    LOGGING_WriteFormattedEntry113c(mLog, 1, 2, 4, 4, pFile, 0x839, pFmt, pVa)
    expect(u32Reads).toContain((pVa + 0) >>> 0)
    expect(u32Reads).toContain((pVa + 4) >>> 0)
    expect(u32Reads).toContain((pVa + 8) >>> 0)
    expect(u32Reads).toContain((pVa + 12) >>> 0)
    expect(u32Reads).toContain((pVa + 16) >>> 0)
    expect(u32Reads).toContain((pVa + 20) >>> 0)

    // 3. Bare sparse memory does not throw; PLAYER_StartModeOnUnit hits 0x6FD62C00 on bad target
    const { m, pGame } = createBaseS3Memory()
    const pPlayer = m.alloc(D2UnitStrc_SIZE) >>> 0
    beginVaTrace113c()
    const rc = PLAYER_StartModeOnUnit113c(m, pGame, pPlayer, 0, 7, 10, 10, 0, undefined, undefined, 1, 9999)
    const hits = endVaTrace113c()
    expect(rc).toBe(0)
    expect(hits.has('D2Common:0x6FD62C00')).toBe(true)
    // Also verify direct call on unloaded memory does not throw
    const mBare = new SparseMemory113c()
    expect(() => LOGGING_WriteLockedEntry113c(mBare, 1, 2, 4, 4, 0, 1, 0, 0)).not.toThrow()
  })

  it('#2157 SRV-S3-0x6FD71FF0-01, 0x6FD767C0-01, 0x6FD77120-01: ITEMS_EvalItemCalc routes opcodes 4/5/6, fnIdx=2, and fnIdx=3 through canonical callbacks', () => {
    const { m, pDataTables } = createBaseS3Memory()
    // Seed ItemCalcCallbackTable at 0x6FDED354 (4 entries: min, max, rand, stat)
    const tbl = 0x6fded354
    const entries: Array<[number, number]> = [
      [0x6fd73d60, 2],
      [0x6fd73d50, 2],
      [0x6fd767c0, 2],
      [0x6fd77120, 2],
    ]
    for (let i = 0; i < entries.length; i++) {
      m.setU32((tbl + i * 8) >>> 0, entries[i]![0])
      m.setU32((tbl + i * 8 + 4) >>> 0, entries[i]![1])
    }

    const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pItem, D2UnitStrc.dwUnitType, 4)
    m.setU32((pItem + 0x20) >>> 0, 0x11111111)
    m.setU32((pItem + 0x24) >>> 0, 0x22222222)
    const pSL = STATLIST_CreateEx113c(m, pItem, 0x40) >>> 0
    m.set(pItem, D2UnitStrc.pStatListEx, pSL)
    STATLIST_SetUnitStat113c(m, pItem, 12, 33, 0)

    // Build pItemsCode buffer at sgpt+0x98 / sgpt+0x9C:
    //   off 0:  op=4 var=0, op=0 (ReturnZero -> 0x6FD71FF0)
    //   off 4:  op=7 imm=5, op=7 imm=10, op=1 fnIdx=2, op=0 (rand(5,10) -> 0x6FD767C0)
    //   off 12: op=7 imm=12, op=7 imm=2, op=1 fnIdx=3, op=0 (stat(12,2) -> 0x6FD77120 -> 0x6FD89430)
    const pCode = m.alloc(32) >>> 0
    // off 0
    m.setU8(pCode + 0, 4)
    m.setU8(pCode + 1, 0)
    m.setU8(pCode + 2, 0)
    // off 4
    m.setU8(pCode + 4, 7)
    m.setU8(pCode + 5, 5)
    m.setU8(pCode + 6, 7)
    m.setU8(pCode + 7, 10)
    m.setU8(pCode + 8, 1)
    m.setU8(pCode + 9, 2)
    m.setU8(pCode + 10, 0)
    // off 12
    m.setU8(pCode + 12, 7)
    m.setU8(pCode + 13, 12)
    m.setU8(pCode + 14, 7)
    m.setU8(pCode + 15, 2)
    m.setU8(pCode + 16, 1)
    m.setU8(pCode + 17, 3)
    m.setU8(pCode + 18, 0)

    m.setU32((pDataTables + 0x98) >>> 0, pCode)
    m.setU32((pDataTables + 0x9c) >>> 0, 32)

    beginVaTrace113c()
    const vZero = ITEMS_EvalItemCalc113c(m, pItem, 0, 0)
    const vRand = ITEMS_EvalItemCalc113c(m, pItem, 0, 4)
    const vStat = ITEMS_EvalItemCalc113c(m, pItem, 0, 12)
    const hits = endVaTrace113c()

    expect(vZero).toBe(0)
    expect(vRand).toBeGreaterThanOrEqual(5)
    expect(vRand).toBeLessThanOrEqual(10)
    expect(vStat).toBe(33)
    expect(hits.has('D2Common:0x6FD71FF0')).toBe(true)
    expect(hits.has('D2Common:0x6FD767C0')).toBe(true)
    expect(hits.has('D2Common:0x6FD77120')).toBe(true)
    expect(hits.has('D2Common:0x6FD89430')).toBe(true)
  })

  it('#2157 SRV-S3-0x6FD82770-01: UNITS_GetAnimOrSeqEventAtFrame delegates sequence modes to ANIMSEQ_EvaluateSequenceFrame (0x6FD7E6E0)', () => {
    const { m, pDataTables } = createBaseS3Memory()
    // Monster unit in mode 0x0E (sequence)
    const pMon = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pMon, D2UnitStrc.dwUnitType, 1)
    m.set(pMon, D2UnitStrc.dwClassId, 1)
    m.set(pMon, D2UnitStrc.dwAnimMode, 0x0e)

    const pMonSeqTable = m.alloc(6 * 10) >>> 0
    // Row 2 has nEvent (+5) = 0x03
    m.setU8((pMonSeqTable + 2 * 6 + 2) >>> 0, 7)
    m.setU8((pMonSeqTable + 2 * 6 + 3) >>> 0, 2)
    m.setU8((pMonSeqTable + 2 * 6 + 4) >>> 0, 0)
    m.setU8((pMonSeqTable + 2 * 6 + 5) >>> 0, 3)

    const pLookupEntry = m.alloc(0x10) >>> 0
    m.setU32(pLookupEntry, pMonSeqTable)
    m.setU32((pLookupEntry + 4) >>> 0, 10)
    m.setU32((pDataTables + 0xbb0) >>> 0, pLookupEntry) // pMonSeqLookupTable
    m.setU32((pDataTables + 0xbb4) >>> 0, 1)
    // MonStats[1] wSequence (+0x12?) — set lookup entry via sgpt+0xa78 MonStats2/MonStats seq index 0
    beginVaTrace113c()
    const ev = UNITS_GetAnimOrSeqEventAtFrame113c(m, pMon, 2)
    const hits = endVaTrace113c()

    expect(hits.has('D2Common:0x6FD82770')).toBe(true)
    expect(hits.has('D2Common:0x6FD7E6E0')).toBe(true)
    expect(ev).toBeGreaterThanOrEqual(0)
  })

  it('#2157 SRV-S3-0x6FD86760-01: SEED_GenerateLoopSeed supports deterministic & live clock providers while preserving default IAT determinism', () => {
    const m = new SparseMemory113c()
    m.setU32(0x6fdd91d4, 0x00010000)
    m.setU32(0x6fdd91fc, 0x00010000)

    const pinned1 = SEED_GenerateLoopSeed113c(m, 7)
    const pinned2 = SEED_GenerateLoopSeed113c(m, 7)
    expect(pinned1).toBe(pinned2)

    const customA = SEED_GenerateLoopSeed113c(m, 7, { unixTimeSec: 1700000000, tickCountMs: 12345 })
    const customB = SEED_GenerateLoopSeed113c(m, 7, { unixTimeSec: 1700000001, tickCountMs: 12345 })
    expect(customA).not.toBe(pinned1)
    expect(customA).not.toBe(customB)

    registerSeedLoopClockProvider113c(() => ({ unixTimeSec: 1700000000, tickCountMs: 12345 }))
    try {
      expect(SEED_GenerateLoopSeed113c(m, 7)).toBe(customA)
      registerSeedLoopClockProvider113c(LIVE_SEED_LOOP_CLOCK_PROVIDER_113C)
      const liveSeed = SEED_GenerateLoopSeed113c(m, 7)
      expect(liveSeed).toBeGreaterThanOrEqual(0)
      expect(liveSeed).toBeLessThanOrEqual(0x7fffffff)
    } finally {
      registerSeedLoopClockProvider113c(null)
    }
    expect(SEED_GenerateLoopSeed113c(m, 7)).toBe(pinned1)
  })

  it('#2157 SRV-S3-0x6FD86BE0-01, 0x6FD86BF0-01, 0x6FD86C00-01 (+ ops 0,3,5): ENVIRONMENT_Alloc dispatches all 6 grid ops through canonical DRLGGRID_Op*113c', () => {
    const m = new SparseMemory113c()
    const pGrid = m.alloc(0x20) >>> 0
    DRLGGRID_AllocAndInitGridCells113c(m, pGrid, 0, 4, 4)
    const pNode1 = m.alloc(0x20) >>> 0
    const pNode2 = m.alloc(0x20) >>> 0
    m.setU32((pNode1 + 0x00) >>> 0, 0)
    m.setU32((pNode1 + 0x04) >>> 0, 0)
    m.setU32((pNode1 + 0x10) >>> 0, pNode2)
    m.setU32((pNode2 + 0x00) >>> 0, 2)
    m.setU32((pNode2 + 0x04) >>> 0, 0)

    const expectedVaByOp: ReadonlyArray<[number, string]> = [
      [0, 'D2Common:0x6FD86C10'],
      [1, 'D2Common:0x6FD86C00'],
      [2, 'D2Common:0x6FD86BF0'],
      [3, 'D2Common:0x6FD86C20'],
      [4, 'D2Common:0x6FD86BE0'],
      [5, 'D2Common:0x6FD86BD0'],
    ]

    for (const [op, va] of expectedVaByOp) {
      beginVaTrace113c()
      ENVIRONMENT_Alloc113c(m, pGrid, pNode1, 0x0f, op, 1)
      const hits = endVaTrace113c()
      expect(hits.has(va), `op=${op} expected ${va}`).toBe(true)
    }
  })

  it('#2157 SRV-S3-0x6FD87470-01: ENVIRONMENT_GetTimeOfDayAndAngle asserts on pAct===0 and skips +0x28/+0x08 when pOutAngle===0 or period===0', () => {
    const m = new SparseMemory113c()
    // 1. Always asserts Environment.cpp:0x547 on pAct === 0 (even when pOutAngle === 0)
    expect(() => ENVIRONMENT_GetTimeOfDayAndAngle113c(m, 0, 0)).toThrow(D2CommonAssertError)
    expect(() => ENVIRONMENT_GetTimeOfDayAndAngle113c(m, 0)).toThrow(D2CommonAssertError)

    // 2. When pOutAngle === 0, +0x28 (dwCyclePeriod) and +0x08 (dwTicks) are NOT read
    const pAct = 0x20000
    const pEnv = 0x20100
    m.set(pAct, D2ActStrc.pEnvironment, pEnv)
    m.set(pEnv, D2EnvironmentStrc.nTimeOfDay, 2)
    // Intentionally leave pEnv+0x08 and pEnv+0x28 UNLOADED in SparseMemory113c!
    expect(ENVIRONMENT_GetTimeOfDayAndAngle113c(m, pAct, 0)).toEqual({ timeOfDay: 2, angle: 0 })

    // 3. When period === 0 and pOutAngle != 0, +0x08 (dwTicks) is NOT read and *pOutAngle = 0
    const pOutAngle = m.alloc(4) >>> 0
    m.setU32(pOutAngle, 999)
    m.set(pEnv, D2EnvironmentStrc.dwCyclePeriod, 0)
    expect(ENVIRONMENT_GetTimeOfDayAndAngle113c(m, pAct, pOutAngle)).toEqual({
      timeOfDay: 2,
      angle: 0,
    })
    expect(m.u32(pOutAngle)).toBe(0)

    // 4. Non-zero period computes Math.trunc(ticks / period)
    m.set(pEnv, D2EnvironmentStrc.dwCyclePeriod, 10)
    m.set(pEnv, D2EnvironmentStrc.dwTicks, 185)
    expect(ENVIRONMENT_GetTimeOfDayAndAngle113c(m, pAct, pOutAngle)).toEqual({
      timeOfDay: 2,
      angle: 18,
    })
    expect(m.u32(pOutAngle)).toBe(18)
  })

  it('#2157 SRV-S3-0x6FD92EB0-01: DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect handles innerW<0 && innerH===0 without RangeError and truncates negative odd rect dimensions toward zero', () => {
    const m = new SparseMemory113c()
    const pLevel = m.alloc(0x240) >>> 0
    const pOutdoors = m.alloc(0x80) >>> 0
    m.setU32((pLevel + 0x14) >>> 0, pOutdoors)
    m.setU32((pLevel + 0x188) >>> 0, 0x12345) // seed lo
    m.setU32((pLevel + 0x18c) >>> 0, 0x29a) // seed hi
    // nGridWidth = 1 -> innerW = -1; nGridHeight = 2 -> innerH = 0
    m.setU32((pOutdoors + 0x5c) >>> 0, 1)
    m.setU32((pOutdoors + 0x60) >>> 0, 2)

    const pRect = m.alloc(0x10) >>> 0
    m.setU32((pRect + 0x00) >>> 0, 10)
    m.setU32((pRect + 0x04) >>> 0, 10)
    m.setU32((pRect + 0x08) >>> 0, (-3) >>> 0) // negative odd width -> sdiv32(-3,2) = -1 (not -2)
    m.setU32((pRect + 0x0c) >>> 0, (-5) >>> 0)

    expect(() =>
      DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect113c(m, pLevel, pRect, 0x34, 0xf, 1, -1),
    ).not.toThrow()
    expect(
      DRLGOUTDOORS_PlaceClosestOutdoorPresetToRect113c(m, pLevel, pRect, 0x34, 0xf, 1, -1),
    ).toBe(0)
  })

  it('#2157 SRV-S3-0x6FD95640-01: 0x6FD97EF0 & 0x6FD97FA0 route fixed-point shifting through ITEMMODS_ShiftStatValueIfFixedPoint (0x6FD95640)', () => {
    const { m } = createBaseS3Memory()
    const pUnit = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pUnit, D2UnitStrc.dwUnitType, 4)
    m.set(pUnit, D2UnitStrc.dwClassId, 1)
    m.setU32((pUnit + 0x20) >>> 0, 0x1234567)
    m.setU32((pUnit + 0x24) >>> 0, 0x29a)
    const pSL = STATLIST_CreateEx113c(m, pUnit, 0x40) >>> 0
    m.set(pUnit, D2UnitStrc.pStatListEx, pSL)

    // 0x6FD97EF0: (m, bRoll, pUnit, nStatId, bForceRoll, pItem, nValue, bNegateCur, nStateId, fStatListFlags)
    beginVaTrace113c()
    const rc1 = ITEMS_ApplySkillBonusStat113c(m, 0, pUnit, 7, 0, pUnit, 15, 0, 0, 0x40)
    const hits1 = endVaTrace113c()
    expect(rc1).toBe(1)
    expect(hits1.has('D2Common:0x6FD95640')).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pUnit, 7, 0)).toBe(15 << 8)

    // 0x6FD97FA0: (m, bIsMinToMax, pPropEntry, pUnit, nStatId, bForceRoll, pItem, bNegateCur, nStateId, fStatListFlags)
    const pProp = m.alloc(0x10) >>> 0
    m.setU32((pProp + 0x08) >>> 0, 12)
    m.setU32((pProp + 0x0c) >>> 0, 12)
    beginVaTrace113c()
    const rc2 = ITEMS_ApplyElemMasteryOrPierceStat113c(m, 1, pProp, pUnit, 9, 0, pUnit, 0, 0, 0x40)
    const hits2 = endVaTrace113c()
    expect(rc2).toBe(1)
    expect(hits2.has('D2Common:0x6FD95640')).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pUnit, 9, 0)).toBe(12 << 8)
  })

  it('#2157 SRV-S3-0x6FD96330-01: ITEMS_CalculateAdditionalCostsForBonusStats (bEncode==4) calls ITEMS_CalcByTimeStat (0x6FD96330)', () => {
    const { m, pDataTables } = createBaseS3Memory()
    const pIsc = m.u32((pDataTables + DATATABLES_OFF_113C.pItemStatCostTxt) >>> 0) >>> 0
    // Configure stat 268 (item_ac_bytime) with bEncode=4 (+0x30), dwMultiply=1024 (+0x10), dwAdd=50 (+0x14)
    const pStat268 = (pIsc + 268 * D2ItemStatCostTxt_SIZE) >>> 0
    m.setU8((pStat268 + 0x30) >>> 0, 4)
    m.setU32((pStat268 + 0x10) >>> 0, 1024)
    m.setU32((pStat268 + 0x14) >>> 0, 50)

    const pItem = m.alloc(D2UnitStrc_SIZE) >>> 0
    m.set(pItem, D2UnitStrc.dwUnitType, 4)
    const pSL = STATLIST_CreateEx113c(m, pItem, 0x80000040) >>> 0
    m.set(pItem, D2UnitStrc.pStatListEx, pSL)
    // Pack period=1, min=10 (10+256=266), max=30 (30+256=286) on a merged bonus sublist so FullStat - BaseStat != 0
    const pSub = STATLIST_AllocList113c(m, 0, 0x40, 0, 4, 1) >>> 0
    const packed = (1 | (266 << 2) | (286 << 12)) >>> 0
    STATLIST_SetStat113c(m, pSub, 268, packed, 0)
    STATLIST_MergeStatLists113c(m, pItem, pSub, 1)

    const pCost0 = m.alloc(4) >>> 0
    const pCost1 = m.alloc(4) >>> 0
    const pCost2 = m.alloc(4) >>> 0
    m.setU32(pCost0, 100)
    m.setU32(pCost1, 100)
    m.setU32(pCost2, 100)

    beginVaTrace113c()
    ITEMS_CalculateAdditionalCostsForBonusStats113c(m, pItem, pCost0, pCost1, pCost2, 1)
    const hits = endVaTrace113c()

    expect(hits.has('D2Common:0x6FD96330')).toBe(true)
    // avg = (10 + 30) / 2 = 20; 100 + trunc(1024 * 100 * 20 / 1024) + 50 = 2150
    expect(m.u32(pCost0)).toBe(2150)
  })

  it('#2157 SRV-S3-0x6FDA0C90-01, 0x6FDB9DA0-01, 0x6FDB9DB0-01, 0x6FDBB140-01: skill/missile RPN callbacks hit canonical VAs and 0x6FDBB140 returns signed int32', () => {
    const { m, pDataTables } = createBaseS3Memory()
    // 1. Direct signed return check for 0x6FDBB140
    const pSeedUnit = m.alloc(0x40) >>> 0
    m.setU32((pSeedUnit + 0x20) >>> 0, 0x12345678)
    m.setU32((pSeedUnit + 0x24) >>> 0, 0x29a)
    const negRoll = MISSILE_RollLimitedFromUnitSeed113c(m, -5, -1, 0, pSeedUnit)
    expect(negRoll).toBeGreaterThanOrEqual(-5)
    expect(negRoll).toBeLessThanOrEqual(-1)

    // 2. Wire Missiles.txt (stride 0x1A4, count at +0xB6C, ptr at +0xB64) and pMissCode (+0x58/+0x5C)
    const pMissiles = m.alloc(4 * 0x1a4) >>> 0
    m.setU32((pDataTables + 0xb64) >>> 0, pMissiles)
    m.setU32((pDataTables + 0xb6c) >>> 0, 4)

    // MissCode stream exercising fnIdx 0 (min), fnIdx 1 (max), fnIdx 2 (rand):
    //   min(10, 4) = 4; max(4, 9) = 9; rand(9, 9) = 9
    const pMissCode = m.alloc(32) >>> 0
    const missBytes = [
      7, 10, 7, 4, 1, 0, // min(10, 4) -> 4
      7, 9, 1, 1, // max(4, 9) -> 9
      7, 9, 1, 2, // rand(9, 9) -> 9
      0,
    ]
    for (let i = 0; i < missBytes.length; i++) m.setU8((pMissCode + i) >>> 0, missBytes[i]!)
    m.setU32((pDataTables + 0x60) >>> 0, pMissCode)
    m.setU32((pDataTables + 0x64) >>> 0, 32)
    // Point Missiles[1] param0 (fieldId 0 -> +0x2C? set +0x04..+0x90 param slot 0 -> MISSILE_PARAM_FIELD_OFFS_113C[0] = 0x2C)
    m.setU32((pMissiles + 1 * 0x1a4 + 0x2c) >>> 0, 42)
    // SkillCode stream exercising fnIdx=4 (miss(missileId=1, fieldId=18 -> nLevel=5)) -> 0x6FDA0C90 -> 0x6FDBA790
    const pSkillCode = m.alloc(16) >>> 0
    const skillBytes = [7, 1, 7, 18, 1, 4, 0]
    for (let i = 0; i < skillBytes.length; i++) m.setU8((pSkillCode + i) >>> 0, skillBytes[i]!)
    m.setU32((pDataTables + 0x40) >>> 0, pSkillCode)
    m.setU32((pDataTables + 0x44) >>> 0, 16)

    // Test missile RPN via 0x6FDBB2B0 (hits min/max/rand callbacks) AND skill RPN fnIdx=4 (hits 0x6FDA0C90)
    beginVaTrace113c()
    const missRes = MISSILE_ResolveSkillIdByCodeOrRef113c(m, 0, 0, 0, 1, 5)
    const skillRes = SKILLS_EvalCalcByOffset113c(m, 0, 0, 1, 5)
    const hits = endVaTrace113c()

    expect(missRes).toBe(9)
    expect(skillRes).toBe(5)
    expect(hits.has('D2Common:0x6FDA0C90')).toBe(true)
    expect(hits.has('D2Common:0x6FDB9DB0')).toBe(true)
    expect(hits.has('D2Common:0x6FDB9DA0')).toBe(true)
    expect(hits.has('D2Common:0x6FDBB140')).toBe(true)
  })

  it('#2157 SRV-S3-0x6FDCFFB0-01: hydratePhase2dBinTablesIntoMemory populates 0x6FDEFA60 CharTemplate level-start LUT (level 3->0, level 9->15)', () => {
    const m = new SparseMemory113c()
    ensureD2CommonPathGlobals113c(m)
    hydratePhase2dBinTablesIntoMemory113c(m)

    expect(m.u32((CHARTEMPLATE_LEVEL_START_LUT_VA_113C + 3 * 4) >>> 0)).toBe(0)
    expect(m.u32((CHARTEMPLATE_LEVEL_START_LUT_VA_113C + 9 * 4) >>> 0)).toBe(15)

    // Verify 0x6FDCFFB0 resolves distinct valid class IDs (0..6) for level 3 and level 9 templates
    const clsLvl3 = DATATBLS_GetCharTemplateStartLevel113c(m, 1, 3)
    const clsLvl9 = DATATBLS_GetCharTemplateStartLevel113c(m, 1, 9)
    expect(clsLvl3).toBeGreaterThanOrEqual(0)
    expect(clsLvl3).toBeLessThanOrEqual(6)
    expect(clsLvl9).toBeGreaterThanOrEqual(0)
    expect(clsLvl9).toBeLessThanOrEqual(6)
  })
})
