/**
 * `#2226` (and shared `#2229` root cause) regression tests for `D2Game:0x6FC40760`
 * (`ROOM_DeactivateMonsterInRoom`) inline `0x6FCB8070` (`PETS_UnsummonPetAndCheckNodeStillExists`)
 * ordering, sub-party unlink (`0x6FD0FC60`), and `0x6FC407AF` `bKeepUnit = 0` initialization.
 *
 * Ground truth (`D2Game.dll` v1.13c):
 * - `0x6FC40785` reads `bFlagDead = u8([pUnit + 0xC6]) & 1` (`UNITFLAG_DEAD = 0x10000`) to set
 *   `bIsDead`, then `0x6FC407AE..0x6FC407AF` unconditionally clears `bKeepUnit = 0`. Only
 *   `0x6FC408D8` (storing `0x6FCB8070`'s return value) may set `bKeepUnit` non-zero.
 * - `0x6FC407D8..0x6FC4080C` advances `pRoom + 0x6C` via `lo * 0x6AC690C5 + hi` when `mode == 12`.
 * - `0x6FC4082F..0x6FC4085A` runs before `dwFlags` bit 31 inspection: for alive units with
 *   `dwGroupIdx (+0xD0) < 8`, sets `bSave = 1`, calls `0x6FD00460(pUnit, 0, 1)` (early-returns on
 *   `bit31 == 1` except Hydra `351..353`), and calls `0x6FD0FC60(pGame, pUnit)` (`+0xD0 = 0x0B`).
 * - `0x6FC40893..0x6FC408DC` re-reads `[pUnit + 0xC4]` bit 31, resolves the player owner via
 *   `0x6FD003A0(pAiGeneral->pGame, ownerType, ownerGuid)`, calls `0x6FCB8070` (`1` for `petType 7`
 *   hirelings, `0` after clearing bit 31 at `0x6FCB79D2` for all other pet types), and forces
 *   `bSave = 0`.
 * - `0x6FC40942..0x6FC4094B` overrides `bSave = 1` when `MonStats2.nRestore == 2`, saving via
 *   `0x6FC404E0` before `UNITROOM_ClearUnitRoom` (`D2Common:0x6FDB68A0`) when `bKeepUnit != 0`.
 * - `0x6FCD08A0` returns `MonStats.threat` (`+0x4E`, `8` for all three Druid spirits, `1` for
 *   `bonewall`, `14` for `UNIT_PLAYER`); `0x6FCD1C90` scans `pGame + 0x10F8[0..7]` by octile distance.
 */

import { describe, expect, it } from 'vitest'

import { DUNGEON_AddClientToRoom113c } from '../../../src/server/common/dungeon.ts'
import { STATLIST_GetStatListFromUnitAndStateMemPort113c } from '../../../src/server/common/k0-d2common-memports.ts'
import { PATH_AllocDynamicPath113c } from '../../../src/server/common/path.ts'
import { SKILLS_AllocSkillList113c } from '../../../src/server/common/skills.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetStatValue113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNIT_GetAlignment113c,
  UNITROOM_ClearUpdateQueue113c,
  UNITS_Create113c,
  UNITS_GetRoom113c,
} from '../../../src/server/common/unit.ts'
import { GAME_DeactivateUnusedRoomsTick113c } from '../../../src/server/game/act-rooms-113c.ts'
import {
  SUNIT_GetServerUnit113c,
  SUNIT_InsertServerUnit113c,
} from '../../../src/server/game/game-strc.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_K2E_113C,
  D2GAME_IAT_SGPT_DATATABLES_VA_K2E_113C,
} from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  AI_FindNearestPlayerOrAlly113c,
  GAME_ClearAllRoomUpdateQueues113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONAI_GetUnitMeleeVelocity_6FCD08A0_113c } from '../../../src/server/game/k2-w2b5-113c.ts'
import {
  SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c,
  SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c,
} from '../../../src/server/game/k2-w5b9-113c.ts'
import {
  SUNIT_SetMonsterAlignmentState113c,
  initD2GameGlobalsInMem113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import {
  type FallenSliceWorld113c,
  stepFallenSliceFrame113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import { ensureD2CommonPathGlobals113c } from '../../../src/server/game/tables-bootstrap-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2ActiveRoomStrc_SIZE,
  D2AiGeneralStrc_SIZE,
  D2GameStrc,
  D2GameStrc_SIZE,
  D2MonsterDataStrc,
  D2MonsterDataStrc_SIZE,
  D2PlayerDataStrc_SIZE,
  D2RoomCollisionGridStrc,
  D2RoomCollisionGridStrc_SIZE,
  D2RoomExStrc,
  D2RoomExStrc_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { SGPT_DATATABLES_VA_113C } from '../../../src/server/tables/lvl-tbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'

const D2COMMON_SGPT_DATATABLES_VA = 0x6fde9e1c
const D2COMMON_GDW_BITMASKS_IAT_VA = 0x6fdd90b0
const ACT1_BLOOD_MOOR = 2
const PET_TYPE_COUNT = 20
const UNITFLAG_DEAD = 0x00010000
const UNITFLAG_ISPET = 0x80000000
const UNITFLAGEX_KEPT_IN_HASH = 0x100
const SUBPARTY_UNLINKED = 0x0b
const LIVE_MERC_FLAGS = 0x8402020e
const LCG_MULT = 0x6ac690c5n

type DeactivateDriver = 'direct' | 'slice'
const BOTH_DRIVERS: readonly DeactivateDriver[] = ['direct', 'slice']

interface RoomHandle {
  readonly pRoom: number
  readonly pRoomEx: number
  readonly subX: number
  readonly subY: number
}

interface DeactivationFixture {
  readonly m: SparseMemory113c
  readonly pDataTables: number
  readonly pMonStats2Txt: number
  readonly pGame: number
  readonly pAct0: number
  readonly activeRoom: RoomHandle
  readonly idleRoom: RoomHandle
  readonly pClient: number
  readonly pPlayer: number
  readonly pPetTypeArray: number
  readonly world: FallenSliceWorld113c
  readonly setRestore: (classId: number, nRestore: number) => void
  readonly spawnMonster: (
    room: RoomHandle,
    classId: number,
    unitId: number,
    dx: number,
    dy: number,
  ) => { readonly pUnit: number; readonly pMonData: number; readonly pAiGen: number }
  readonly attachPetSlot: (petType: number, classId: number, unitId: number) => number
  readonly linkOwner: (
    pAiGen: number,
    opts: { readonly pAiGame?: number; readonly ownerType?: number; readonly ownerGuid?: number },
  ) => void
  readonly setAligned: (pUnit: number, align: number) => number
  readonly linkSubParty: (pUnit: number, bucket?: number) => void
  readonly readBucketUnits: (bucket?: number) => number[]
  readonly runDeactivation: (driver: DeactivateDriver) => {
    readonly trace: Set<string>
    readonly removedIds: number[]
    readonly deactivatedRooms: number[]
  }
}

function allocAct1Room(
  m: SparseMemory113c,
  pAct0: number,
  pDrlg: number,
  tileX: number,
  tileY: number,
  roomStatus: number,
  idleCounter: number,
): RoomHandle {
  const pRoom = m.alloc(D2ActiveRoomStrc_SIZE) >>> 0
  const pRoomEx = m.alloc(D2RoomExStrc_SIZE) >>> 0
  const pLevel = m.alloc(0x230) >>> 0
  m.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
  m.setU32((pLevel + 0x1d0) >>> 0, ACT1_BLOOD_MOOR)

  m.setU8((pRoomEx + 0x44) >>> 0, roomStatus)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.setU32((pRoomEx + 0x30) >>> 0, pRoom)
  const pLogical = m.alloc(0x40) >>> 0
  m.setU8(pLogical, 1)
  m.setU32((pRoomEx + 0x64) >>> 0, pLogical)

  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pRoom, D2ActiveRoomStrc.pAct, pAct0)
  m.set(pRoom, D2ActiveRoomStrc.pActUpdateFlag, m.alloc(8) >>> 0)
  m.setU32((pRoom + 0x0c) >>> 0, idleCounter >>> 0)

  const subX = tileX * 5
  const subY = tileY * 5
  const subW = 40
  const subH = 40
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, subX)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, subY)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, subW)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, subH)
  m.set(pRoom, D2ActiveRoomStrc.nTileX, tileX)
  m.set(pRoom, D2ActiveRoomStrc.nTileY, tileY)
  m.set(pRoom, D2ActiveRoomStrc.nTileWidth, 8)
  m.set(pRoom, D2ActiveRoomStrc.nTileHeight, 8)

  const pCoords = m.alloc(0x40) >>> 0
  m.setU32(pCoords, subX)
  m.setU32((pCoords + 0x04) >>> 0, subY)
  m.setU32((pCoords + 0x08) >>> 0, subW)
  m.setU32((pCoords + 0x0c) >>> 0, subH)
  m.setU32((pCoords + 0x10) >>> 0, tileX)
  m.setU32((pCoords + 0x14) >>> 0, tileY)
  m.setU32((pCoords + 0x18) >>> 0, 8)
  m.setU32((pCoords + 0x1c) >>> 0, 8)
  m.set(pRoom, D2ActiveRoomStrc.pCoords, pCoords)

  const ppNear = m.alloc(8) >>> 0
  m.setU32(ppNear, pRoom)
  m.set(pRoom, D2ActiveRoomStrc.ppRoomsNear, ppNear)
  m.set(pRoom, D2ActiveRoomStrc.nRoomsNear, 1)

  const pColGrid = m.alloc(D2RoomCollisionGridStrc_SIZE) >>> 0
  const pColMap = m.alloc(subW * subH * 2) >>> 0
  m.set(pColGrid, D2RoomCollisionGridStrc.nSubtileX, subX)
  m.set(pColGrid, D2RoomCollisionGridStrc.nSubtileY, subY)
  m.set(pColGrid, D2RoomCollisionGridStrc.nSubtileWidth, subW)
  m.set(pColGrid, D2RoomCollisionGridStrc.nSubtileHeight, subH)
  m.set(pColGrid, D2RoomCollisionGridStrc.nTileX, tileX)
  m.set(pColGrid, D2RoomCollisionGridStrc.nTileY, tileY)
  m.set(pColGrid, D2RoomCollisionGridStrc.nTileWidth, 8)
  m.set(pColGrid, D2RoomCollisionGridStrc.nTileHeight, 8)
  m.set(pColGrid, D2RoomCollisionGridStrc.pMapStart, pColMap)
  m.set(pRoom, D2ActiveRoomStrc.pCollisionGrid, pColGrid)

  const pClientList = m.alloc(8 * 4) >>> 0
  m.setU32((pRoom + 0x48) >>> 0, pClientList)
  return { pRoom, pRoomEx, subX, subY }
}

function createDeactivationFixture(): DeactivationFixture {
  const m = new SparseMemory113c()

  const pBitMasks = m.alloc(32 * 4) >>> 0
  for (let i = 0; i < 32; i++) {
    m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  }
  m.setU32(D2COMMON_GDW_BITMASKS_IAT_VA, pBitMasks)

  const pDataTables = m.alloc(0x1000) >>> 0
  initD2GameGlobalsInMem113c(m, pDataTables)
  m.fill(0x6fd2e000, 0x2000, 0)
  m.fill(0x6fddd458, 8, 0)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA, pDataTables)
  m.setU32(SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(D2GAME_IAT_GDW_BITMASKS_VA_K2E_113C, pBitMasks)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_K2E_113C, D2COMMON_SGPT_DATATABLES_VA)
  m.setU32((pDataTables + 0xbf0) >>> 0, PET_TYPE_COUNT)

  const nStates = 185
  const pStatesTxt = m.alloc(nStates * 0x40) >>> 0
  const pEmptyMask = m.alloc(8 * 4) >>> 0
  m.setU32((pDataTables + 0xbc) >>> 0, pStatesTxt)
  m.setU32((pDataTables + 0xc0) >>> 0, pStatesTxt)
  m.setU32((pDataTables + 0xc4) >>> 0, nStates)
  m.setU32((pDataTables + 0xdc) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0xe0) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0xe4) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0xfc) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x100) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x104) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x10c) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x140) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x144) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x14c) >>> 0, pEmptyMask)
  m.setU32((pDataTables + 0x150) >>> 0, pEmptyMask)

  const nMonsters = 734
  const pMonStatsTxt = m.alloc(nMonsters * 0x1a8) >>> 0
  const pMonStats2Txt = m.alloc(nMonsters * 0x134) >>> 0
  m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
  m.setU32((pDataTables + 0xa80) >>> 0, nMonsters)
  m.setU32((pDataTables + 0xa88) >>> 0, pMonStats2Txt)
  m.setU32((pDataTables + 0xa90) >>> 0, pMonStats2Txt)
  m.setU32((pDataTables + 0xa98) >>> 0, nMonsters)
  for (let i = 0; i < nMonsters; i++) {
    const pM = (pMonStatsTxt + i * 0x1a8) >>> 0
    m.setU16((pM + 0x02) >>> 0, i)
    m.setU16((pM + 0x06) >>> 0, i)
    m.setU16((pM + 0x18) >>> 0, i)
    m.setU32((pM + 0x0c) >>> 0, 0x8000)
    m.setU8((pM + 0x52) >>> 0, 35)
    m.setU8((pM + 0x53) >>> 0, 35)
    m.setU8((pM + 0x54) >>> 0, 35)
    const pM2 = (pMonStats2Txt + i * 0x134) >>> 0
    m.setU8((pM2 + 0x08) >>> 0, 2)
    m.setU8((pM2 + 0x09) >>> 0, 2)
    m.setU32((pM2 + 0xf0) >>> 0, 0xa07f)
    m.setU8((pM2 + 0x130) >>> 0, 1)
  }
  const setRestore = (classId: number, nRestore: number): void => {
    m.setU8((pMonStats2Txt + classId * 0x134 + 0x130) >>> 0, nRestore & 0xff)
  }
  // 1.13c MonStats2.nRestore == 0 for Druid spirits (422..424).
  setRestore(422, 0)
  setRestore(423, 0)
  setRestore(424, 0)

  const pIscTxt = m.alloc(360 * 0x144) >>> 0
  m.setU32((pDataTables + 0xbcc) >>> 0, pIscTxt)
  m.setU32((pDataTables + 0xbd4) >>> 0, 360)
  const pLevelsTxt = m.alloc(8 * 0x220) >>> 0
  m.setU32((pDataTables + 0xa8c) >>> 0, pLevelsTxt)
  ensureD2CommonPathGlobals113c(m)

  const pGame = m.alloc(D2GameStrc_SIZE) >>> 0
  // Frame 11 -> nextFrame 12 triggers 12-frame deactivation without 11- or 20-frame ticks.
  m.set(pGame, D2GameStrc.dwGameFrame, 11)
  m.set(pGame, D2GameStrc.bExpansion, 1)
  m.setU32((pGame + 0xd0) >>> 0, 0x12345678)
  m.setU32((pGame + 0xd4) >>> 0, 0x0000029a)

  const pAct0 = m.alloc(0x80) >>> 0
  const pDrlg = m.alloc(0x100) >>> 0
  m.setU8((pAct0 + 0x14) >>> 0, 0)
  m.setU32((pAct0 + 0x50) >>> 0, 0)
  m.setU32((pAct0 + 0x54) >>> 0, 0)
  m.setU32((pGame + 0xbc) >>> 0, pAct0)
  const pMonReg = m.alloc(0x300) >>> 0
  m.setU32((pGame + 0xf0 + ACT1_BLOOD_MOOR * 4) >>> 0, pMonReg)
  const pTimer = EVENT_InitTimerQueue113c(m, pGame) >>> 0

  const activeRoom = allocAct1Room(m, pAct0, pDrlg, 0x0460, 0x0488, 0, 0)
  const idleRoom = allocAct1Room(m, pAct0, pDrlg, 0x0480, 0x0488, 2, 10)
  m.setU32((pAct0 + 0x10) >>> 0, activeRoom.pRoom)
  m.setU32((activeRoom.pRoom + 0x7c) >>> 0, idleRoom.pRoom)
  m.setU32((idleRoom.pRoom + 0x7c) >>> 0, 0)

  const pClient = m.alloc(0x520) >>> 0
  m.setU32(pClient, 1)
  m.setU32((pClient + 0x04) >>> 0, 4)
  m.setU32((pGame + 0x88) >>> 0, pClient)

  const pPlayer = UNITS_Create113c(m, 0, 5, 1, pGame) >>> 0
  m.set(pPlayer, D2UnitStrc.dwAnimMode, 1)
  m.set(pPlayer, D2UnitStrc.dwFlags, 0x4e)
  m.setU32((pPlayer + 0xd0) >>> 0, SUBPARTY_UNLINKED)
  const pPlrData = m.alloc(D2PlayerDataStrc_SIZE) >>> 0
  const pPlayerPets = m.alloc(0x10) >>> 0
  const pPetTypeArray = m.alloc(PET_TYPE_COUNT * 12) >>> 0
  m.setU32(pPlayerPets, pPetTypeArray)
  m.setU32((pPlrData + 0x44) >>> 0, pPlayerPets)
  m.setU32((pPlrData + 0x9c) >>> 0, pClient)
  m.set(pPlayer, D2UnitStrc.pUnitData, pPlrData)
  m.set(pPlayer, D2UnitStrc.pSkills, SKILLS_AllocSkillList113c(m, 0))
  STATLIST_CreateEx113c(m, pPlayer, 0, pGame)
  STATLIST_SetUnitStat113c(m, pPlayer, 6, 100 << 8, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 7, 100 << 8, 0)
  PATH_AllocDynamicPath113c(m, 0, activeRoom.pRoom, activeRoom.subX + 15, activeRoom.subY + 10, pPlayer, 0)
  SUNIT_InsertServerUnit113c(m, pGame, pPlayer)
  DUNGEON_AddClientToRoom113c(m, activeRoom.pRoom, pClient)
  m.setU32((pClient + 0x16c) >>> 0, 0)
  m.setU32((pClient + 0x170) >>> 0, 1)
  m.setU32((pClient + 0x174) >>> 0, pPlayer)
  m.setU32((pClient + 0x178) >>> 0, activeRoom.pRoom)
  m.setU32((pClient + 0x1a8) >>> 0, pGame)
  m.setU32((pClient + 0x1b4) >>> 0, activeRoom.pRoom)
  m.setU32((pClient + 0x3d4) >>> 0, 1)
  SUBPARTY_CreatePlayerBucketHead_6FD0FED0_113c(m, pGame, pPlayer, 0)

  const unitsByKey = new Map<string, number>([['0:1', pPlayer]])
  const monsterById = new Map<number, number>()
  const playerById = new Map<number, number>([[1, pPlayer]])
  const clientById = new Map<number, number>([[1, pPlayer]])
  const world: FallenSliceWorld113c = {
    m,
    pGame,
    pTimer,
    hasFullDrlg: false,
    unitsByKey,
    monsterById,
    playerById,
    clientById,
    pathUnitByPtr: new Map(),
    roomByPtr: new Map(),
    minionIdsByLeaderId: new Map(),
    lastFrameOrd: [],
    lastFrameDmg: [],
  }

  const spawnMonster = (
    room: RoomHandle,
    classId: number,
    unitId: number,
    dx: number,
    dy: number,
  ): { readonly pUnit: number; readonly pMonData: number; readonly pAiGen: number } => {
    const pUnit = UNITS_Create113c(m, 1, classId, unitId, pGame) >>> 0
    m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
    m.set(pUnit, D2UnitStrc.dwFlags, 0x0e)
    m.setU32((pUnit + 0x20) >>> 0, 0x13579bdf)
    m.setU32((pUnit + 0x24) >>> 0, 0x0000029a)
    m.setU32((pUnit + 0xd0) >>> 0, SUBPARTY_UNLINKED)
    const pMonData = m.alloc(D2MonsterDataStrc_SIZE) >>> 0
    const pAiGen = m.alloc(D2AiGeneralStrc_SIZE) >>> 0
    m.setU32(pMonData, (pMonStatsTxt + classId * 0x1a8) >>> 0)
    m.setU32((pMonData + 0x58) >>> 0, ACT1_BLOOD_MOOR)
    m.set(pMonData, D2MonsterDataStrc.pAiGeneral, pAiGen)
    m.set(pUnit, D2UnitStrc.pUnitData, pMonData)
    STATLIST_CreateEx113c(m, pUnit, 0, pGame)
    STATLIST_SetUnitStat113c(m, pUnit, 6, 100 << 8, 0)
    STATLIST_SetUnitStat113c(m, pUnit, 7, 100 << 8, 0)
    PATH_AllocDynamicPath113c(m, 0, room.pRoom, room.subX + dx, room.subY + dy, pUnit, 0)
    SUNIT_InsertServerUnit113c(m, pGame, pUnit)
    unitsByKey.set(`1:${unitId}`, pUnit)
    monsterById.set(unitId, pUnit)
    return { pUnit, pMonData, pAiGen }
  }

  const attachPetSlot = (petType: number, classId: number, unitId: number): number => {
    const pSlot = (pPetTypeArray + petType * 12) >>> 0
    const pNode = m.alloc(0x20) >>> 0
    m.setU32(pNode, 0)
    m.setU32((pNode + 0x04) >>> 0, unitId >>> 0)
    m.setU32((pNode + 0x08) >>> 0, classId >>> 0)
    m.setU32((pNode + 0x0c) >>> 0, petType >>> 0)
    m.setU32((pNode + 0x14) >>> 0, 0)
    m.setU32(pSlot, pNode)
    m.setU32((pSlot + 0x04) >>> 0, 1)
    return pSlot
  }

  const linkOwner = (
    pAiGen: number,
    opts: { readonly pAiGame?: number; readonly ownerType?: number; readonly ownerGuid?: number },
  ): void => {
    m.setU32((pAiGen + 0x28) >>> 0, (opts.pAiGame ?? pGame) >>> 0)
    m.setU32((pAiGen + 0x2c) >>> 0, (opts.ownerGuid ?? 1) >>> 0)
    m.setU32((pAiGen + 0x30) >>> 0, (opts.ownerType ?? 0) >>> 0)
  }

  const setAligned = (pUnit: number, align: number): number => {
    SUNIT_SetMonsterAlignmentState113c(m, pUnit, align, 0)
    return STATLIST_GetStatListFromUnitAndStateMemPort113c(m, pUnit, 0x69) >>> 0
  }

  const linkSubParty = (pUnit: number, bucket = 0): void => {
    SUBPARTY_InsertUnitAfterBucketHead_6FD0FE40_113c(m, pGame, pUnit, bucket, 0)
  }

  const readBucketUnits = (bucket = 0): number[] => {
    const out: number[] = []
    let node = m.u32((pGame + 0x10f8 + bucket * 4) >>> 0) >>> 0
    while (node !== 0) {
      out.push(m.u32(node) >>> 0)
      node = m.u32((node + 0x08) >>> 0) >>> 0
    }
    return out
  }

  const runDeactivation = (
    driver: DeactivateDriver,
  ): {
    readonly trace: Set<string>
    readonly removedIds: number[]
    readonly deactivatedRooms: number[]
  } => {
    GAME_ClearAllRoomUpdateQueues113c(m, pGame)
    UNITROOM_ClearUpdateQueue113c(m, activeRoom.pRoom)
    UNITROOM_ClearUpdateQueue113c(m, idleRoom.pRoom)
    const removedIds: number[] = []
    const deactivatedRooms: number[] = []
    let trace: Set<string>
    try {
      beginVaTrace113c()
      if (driver === 'direct') {
        GAME_DeactivateUnusedRoomsTick113c(
          m,
          pGame,
          (rPtr) => deactivatedRooms.push(rPtr >>> 0),
          (_pUnit, _uType, uId) => removedIds.push(uId >>> 0),
        )
      } else {
        const beforeIds = new Set(monsterById.keys())
        stepFallenSliceFrame113c(world, [])
        for (const id of beforeIds) {
          if (!monsterById.has(id)) removedIds.push(id)
        }
        if ((m.u32((idleRoom.pRoomEx + 0x30) >>> 0) >>> 0) === 0) {
          deactivatedRooms.push(idleRoom.pRoom)
        }
      }
    } finally {
      trace = endVaTrace113c()
    }
    return { trace, removedIds, deactivatedRooms }
  }

  return {
    m,
    pDataTables,
    pMonStats2Txt,
    pGame,
    pAct0,
    activeRoom,
    idleRoom,
    pClient,
    pPlayer,
    pPetTypeArray,
    world,
    setRestore,
    spawnMonster,
    attachPetSlot,
    linkOwner,
    setAligned,
    linkSubParty,
    readBucketUnits,
    runDeactivation,
  }
}

function expectVaOrder(trace: Set<string>, expectedOrder: readonly string[]): void {
  const ordered = Array.from(trace)
  let prevIdx = -1
  let prevVa = '<start>'
  for (const va of expectedOrder) {
    const idx = ordered.indexOf(va)
    expect(idx, `expected ${va} in VA trace`).toBeGreaterThanOrEqual(0)
    expect(idx, `expected ${prevVa} (idx ${prevIdx}) before ${va} (idx ${idx})`).toBeGreaterThan(
      prevIdx,
    )
    prevIdx = idx
    prevVa = va
  }
}

function expectAct1NoInactiveSave(m: SparseMemory113c, pGame: number): void {
  expect(m.u32((pGame + 0xd8) >>> 0)).toBe(0)
}

function findTargetDirect(
  m: SparseMemory113c,
  pGame: number,
  pMonster: number,
  pAiGen: number,
): number {
  const sp = m.alloc(8) >>> 0
  return AI_FindNearestPlayerOrAlly113c(m, pGame, pMonster, pAiGen, sp, (sp + 4) >>> 0, true) >>> 0
}

describe('[#2226] ROOM_DeactivateMonsterInRoom (0x6FC40760) inline 0x6FCB8070 & sub-party unlink', () => {
  describe('Case 1: alive hirelings (petType 7) unlink sub-party before retention and retarget 0x6FCD1C90', () => {
    const hirelingCases: ReadonlyArray<readonly [driver: DeactivateDriver, name: string, classId: number]> =
      [
        ['direct', 'act2hire', 338],
        ['slice', 'act2hire', 338],
        ['slice', 'roguehire', 271],
        ['slice', 'act3hire', 359],
        ['slice', 'act5hire1', 560],
        ['slice', 'act5hire2', 561],
      ]

    it.each(hirelingCases)('%s: %s (%i) unlinks +0xD0 -> 0x0B, keeps align=2, retains unit, and matches VA order', (driver, _name, classId) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom, pPlayer } = fx
      const { pUnit: pMerc, pAiGen } = fx.spawnMonster(idleRoom, classId, 28, 10, 10)
      m.set(pMerc, D2UnitStrc.dwAnimMode, 2)
      m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pAiGen, {})
      fx.attachPetSlot(7, classId, 28)
      fx.linkSubParty(pMerc, 0)

      expect(fx.readBucketUnits(0)).toEqual([pPlayer, pMerc])
      expect(m.u32((pMerc + 0xd0) >>> 0)).toBe(0)

      const { trace, removedIds, deactivatedRooms } = fx.runDeactivation(driver)
      expect(deactivatedRooms).toContain(idleRoom.pRoom)

      expect(m.u32((pMerc + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)
      expect(fx.readBucketUnits(0)).toEqual([pPlayer])
      expect(UNIT_GetAlignment113c(m, pMerc)).toBe(2)

      expect(m.u32((pMerc + 0xc8) >>> 0) & UNITFLAGEX_KEPT_IN_HASH).not.toBe(0)
      expect(UNITS_GetRoom113c(m, pMerc) >>> 0).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 28) >>> 0).toBe(pMerc)
      expect(removedIds).not.toContain(28)
      expectAct1NoInactiveSave(m, pGame)

      expectVaOrder(trace, [
        'D2Game:0x6FC409B0',
        'D2Game:0x6FC40760',
        'D2Game:0x6FD00460',
        'D2Game:0x6FD0FC60',
        'D2Game:0x6FD003A0',
        'D2Game:0x6FCB8070',
      ])
    })

    it.each([
      ['corruptrogue3', 45],
      ['zombie2', 6],
    ] as const)('0x6FCD1C90 from %s (%i) targets player (d=5) over closer leash-teleported merc (d=4) after deactivation', (_name, foeClassId) => {
      const fx = createDeactivationFixture()
      const { m, pGame, activeRoom } = fx

      // Control: linked merc at d=4 beats player at d=5 (foe dx=10, merc dx=14, player dx=15).
      const { pUnit: pLinkedMerc, pAiGen: pLinkedAi } = fx.spawnMonster(activeRoom, 338, 27, 14, 10)
      m.set(pLinkedMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx.setAligned(pLinkedMerc, 2)
      fx.linkOwner(pLinkedAi, {})
      fx.linkSubParty(pLinkedMerc, 0)
      const { pUnit: pFoeBefore, pAiGen: pFoeBeforeAi } = fx.spawnMonster(activeRoom, foeClassId, 200, 10, 10)
      expect(findTargetDirect(m, pGame, pFoeBefore, pFoeBeforeAi)).toBe(pLinkedMerc)

      // Fresh fixture: deactivate merc in idle room, then place it back in active room at d=4.
      const fx2 = createDeactivationFixture()
      const { pUnit: pMerc, pAiGen: pMercAi } = fx2.spawnMonster(fx2.idleRoom, 338, 28, 10, 10)
      fx2.m.set(pMerc, D2UnitStrc.dwAnimMode, 2)
      fx2.m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx2.setAligned(pMerc, 2)
      fx2.linkOwner(pMercAi, {})
      fx2.attachPetSlot(7, 338, 28)
      fx2.linkSubParty(pMerc, 0)

      fx2.runDeactivation('slice')
      expect(fx2.m.u32((pMerc + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)

      // Simulate leash-teleport back into activeRoom at dx=14 (d=4 from foe at dx=10; player at dx=15 is d=5).
      PATH_AllocDynamicPath113c(
        fx2.m,
        0,
        fx2.activeRoom.pRoom,
        fx2.activeRoom.subX + 14,
        fx2.activeRoom.subY + 10,
        pMerc,
        0,
      )
      const { pUnit: pFoeAfter, pAiGen: pFoeAfterAi } = fx2.spawnMonster(
        fx2.activeRoom,
        foeClassId,
        233,
        10,
        10,
      )
      expect(findTargetDirect(fx2.m, fx2.pGame, pFoeAfter, pFoeAfterAi)).toBe(fx2.pPlayer)
    })
  })

  describe('Case 2: raw-memory stepFallenSliceFrame113c overload (dwFrame % 12 === 0)', () => {
    it('retains and unlinks an alive hireling instead of freeing it', () => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom, pPlayer } = fx
      const { pUnit: pMerc, pAiGen } = fx.spawnMonster(idleRoom, 338, 28, 10, 10)
      m.set(pMerc, D2UnitStrc.dwAnimMode, 2)
      m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pAiGen, {})
      fx.attachPetSlot(7, 338, 28)
      fx.linkSubParty(pMerc, 0)

      stepFallenSliceFrame113c(m, pGame, 1000)

      expect(m.u32((pGame + 0xa8) >>> 0)).toBe(12)
      expect(m.u32(pMerc)).toBe(1)
      expect(m.u32((pMerc + 0xc8) >>> 0) & UNITFLAGEX_KEPT_IN_HASH).not.toBe(0)
      expect(UNITS_GetRoom113c(m, pMerc) >>> 0).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 28) >>> 0).toBe(pMerc)
      expect(m.u32((pMerc + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)
      expect(fx.readBucketUnits(0)).toEqual([pPlayer])
      expect(UNIT_GetAlignment113c(m, pMerc)).toBe(2)
      expectAct1NoInactiveSave(m, pGame)
    })
  })

  describe('Case 3: dead hireling (mode 12, +0xD0 === 0)', () => {
    it.each(BOTH_DRIVERS)('%s: advances pRoom+0x6C LCG by 1 step, skips 0x6FD0FC60, and retains hireling', (driver) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom } = fx
      const initLo = 0x12345679n
      const initHi = 0x00000007n
      const next = initLo * LCG_MULT + initHi
      const expectedLo = Number(next & 0xffffffffn) >>> 0
      const expectedHi = Number((next >> 32n) & 0xffffffffn) >>> 0
      m.setU32((idleRoom.pRoom + 0x6c) >>> 0, Number(initLo) >>> 0)
      m.setU32((idleRoom.pRoom + 0x70) >>> 0, Number(initHi) >>> 0)

      const { pUnit: pMerc, pAiGen } = fx.spawnMonster(idleRoom, 338, 28, 10, 10)
      m.set(pMerc, D2UnitStrc.dwAnimMode, 12)
      m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pAiGen, {})
      fx.attachPetSlot(7, 338, 28)
      fx.linkSubParty(pMerc, 0)

      const { trace, removedIds } = fx.runDeactivation(driver)

      expect(m.u32((idleRoom.pRoom + 0x6c) >>> 0)).toBe(expectedLo)
      expect(m.u32((idleRoom.pRoom + 0x70) >>> 0)).toBe(expectedHi)
      expect(m.u32((pMerc + 0xd0) >>> 0)).toBe(0)
      expect(trace.has('D2Game:0x6FD0FC60')).toBe(false)
      expect(trace.has('D2Game:0x6FD00460')).toBe(false)
      expect(trace.has('D2Game:0x6FCB8070')).toBe(true)
      expect(m.u32((pMerc + 0xc8) >>> 0) & UNITFLAGEX_KEPT_IN_HASH).not.toBe(0)
      expect(UNITS_GetRoom113c(m, pMerc) >>> 0).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 28) >>> 0).toBe(pMerc)
      expect(removedIds).not.toContain(28)
      expectAct1NoInactiveSave(m, pGame)
    })
  })

  describe('Case 4: alive non-hireable pets (oaksage 424, claygolem 289, valkyrie 357)', () => {
    const petCases: ReadonlyArray<
      readonly [driver: DeactivateDriver, name: string, classId: number, petType: number, nRestore: number]
    > = [
      ['slice', 'oaksage', 424, 13, 0],
      ['direct', 'oaksage', 424, 13, 0],
      ['slice', 'claygolem', 289, 3, 1],
      ['direct', 'claygolem', 289, 3, 1],
      ['slice', 'valkyrie', 357, 2, 1],
    ]

    it.each(petCases)('%s: %s (%i, petType=%i, nRestore=%i) preserves align=2 before 0x6FCB8070, clears bit 31, never saves, and frees', (driver, _name, classId, petType, nRestore) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom, pPlayer } = fx
      fx.setRestore(classId, nRestore)

      const { pUnit: pPet, pAiGen } = fx.spawnMonster(idleRoom, classId, 212, 10, 10)
      m.set(pPet, D2UnitStrc.dwAnimMode, 1)
      m.set(pPet, D2UnitStrc.dwFlags, (UNITFLAG_ISPET | 0x0002000e) >>> 0)
      const pAlignSub = fx.setAligned(pPet, 2)
      expect(pAlignSub).not.toBe(0)
      expect(STATLIST_GetStatValue113c(m, pAlignSub, 0xac, 0)).toBe(2)

      fx.linkOwner(pAiGen, {})
      const pSlot = fx.attachPetSlot(petType, classId, 212)
      fx.linkSubParty(pPet, 0)

      const { trace, removedIds } = fx.runDeactivation(driver)

      expect(m.u32((pPet + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)
      expect(fx.readBucketUnits(0)).toEqual([pPlayer])
      expect(m.u32(pSlot)).toBe(0)
      expect(m.u32((pSlot + 0x04) >>> 0)).toBe(0)
      expect(m.u32((pPet + 0xc4) >>> 0) >>> 31).toBe(0)

      // 0x6FD00460 must see bit 31 set and early-return so state 0x69 stays align=2 on 0x6FCB8070 entry.
      // (pRoom + 0x28 is still decremented later when SUNIT_FreeUnit removes the allied unit from the room.)
      expect(STATLIST_GetStatValue113c(m, pAlignSub, 0xac, 0)).toBe(2)
      expect(trace.has('D2Game:0x6FD001A0')).toBe(false)
      expect(trace.has('D2Common:0x6FD8A7B0')).toBe(false)

      expect(removedIds).toContain(212)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 212) >>> 0).toBe(0)
      expect(m.u32(pPet)).toBe(6)
      expectAct1NoInactiveSave(m, pGame)

      expectVaOrder(trace, [
        'D2Game:0x6FC409B0',
        'D2Game:0x6FC40760',
        'D2Game:0x6FD00460',
        'D2Game:0x6FD0FC60',
        'D2Game:0x6FCB8070',
        'D2Game:0x6FD020A0',
      ])
    })
  })

  describe('Case 5: UNITFLAG_DEAD (u8(+0xC6) & 1 === 1, 0x10000) zeroes bKeepUnit at 0x6FC407AF', () => {
    const freedDeadFlagCases: ReadonlyArray<{
      readonly label: string
      readonly classId: number
      readonly isPet: boolean
      readonly petType: number | null
      readonly ownerMode: 'valid' | 'missingOwner' | 'nullAiGen' | 'none'
    }> = [
      { label: 'non-hireable pet oaksage', classId: 424, isPet: true, petType: 13, ownerMode: 'valid' },
      { label: 'non-hireable pet claygolem', classId: 289, isPet: true, petType: 3, ownerMode: 'valid' },
      { label: 'non-pet monster corruptrogue3', classId: 45, isPet: false, petType: null, ownerMode: 'none' },
      { label: 'ownerless pet (pOwner === 0)', classId: 338, isPet: true, petType: 7, ownerMode: 'missingOwner' },
      { label: 'ownerless pet (pAiGen === 0)', classId: 338, isPet: true, petType: 7, ownerMode: 'nullAiGen' },
    ]

    it.each(freedDeadFlagCases)('frees $label (bKeepUnit === 0) without running 0x6FD00460 or pre-free unlink', (tc) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom } = fx
      const { pUnit, pMonData, pAiGen } = fx.spawnMonster(idleRoom, tc.classId, 90, 10, 10)
      m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
      m.set(pUnit, D2UnitStrc.dwFlags, ((tc.isPet ? UNITFLAG_ISPET : 0) | UNITFLAG_DEAD | 0x0e) >>> 0)
      fx.setAligned(pUnit, 2)
      if (tc.petType !== null) fx.attachPetSlot(tc.petType, tc.classId, 90)
      if (tc.ownerMode === 'valid') fx.linkOwner(pAiGen, {})
      else if (tc.ownerMode === 'missingOwner') fx.linkOwner(pAiGen, { ownerGuid: 999 })
      else if (tc.ownerMode === 'nullAiGen') m.set(pMonData, D2MonsterDataStrc.pAiGeneral, 0)
      fx.linkSubParty(pUnit, 0)

      const { trace, removedIds } = fx.runDeactivation('direct')

      expect(removedIds).toContain(90)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 90) >>> 0).toBe(0)
      expect(m.u32(pUnit)).toBe(6)
      expect(trace.has('D2Game:0x6FD00460')).toBe(false)
      // SUNIT_FreeUnit (0x6FD020A0) unlinks on teardown; 0x6FC40851 must NOT have unlinked first.
      expectVaOrder(trace, ['D2Game:0x6FC40760', 'D2Game:0x6FD020A0', 'D2Game:0x6FD0FC60'])
      expectAct1NoInactiveSave(m, pGame)
    })

    it('keeps UNITFLAG_DEAD hireling (petType 7, valid owner) solely via 0x6FCB8070 returning 1', () => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom } = fx
      const { pUnit: pMerc, pAiGen } = fx.spawnMonster(idleRoom, 338, 28, 10, 10)
      m.set(pMerc, D2UnitStrc.dwAnimMode, 1)
      m.set(pMerc, D2UnitStrc.dwFlags, (UNITFLAG_ISPET | UNITFLAG_DEAD | 0x0e) >>> 0)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pAiGen, {})
      fx.attachPetSlot(7, 338, 28)
      fx.linkSubParty(pMerc, 0)

      const { trace, removedIds } = fx.runDeactivation('direct')

      expect(trace.has('D2Game:0x6FCB8070')).toBe(true)
      expect(trace.has('D2Game:0x6FD00460')).toBe(false)
      expect(trace.has('D2Game:0x6FD0FC60')).toBe(false)
      expect(m.u32((pMerc + 0xd0) >>> 0)).toBe(0)
      expect(m.u32((pMerc + 0xc8) >>> 0) & UNITFLAGEX_KEPT_IN_HASH).not.toBe(0)
      expect(UNITS_GetRoom113c(m, pMerc) >>> 0).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 28) >>> 0).toBe(pMerc)
      expect(removedIds).not.toContain(28)
      expectAct1NoInactiveSave(m, pGame)
    })
  })

  describe('Case 6: boundary controls', () => {
    const ownerlessCases: ReadonlyArray<
      readonly [kind: 'missingOwner' | 'nullAiGen' | 'nullAiGame' | 'nonPlayerOwner', flagDead: 0 | 1]
    > = [
      ['missingOwner', 0],
      ['missingOwner', 1],
      ['nullAiGen', 0],
      ['nullAiGen', 1],
      ['nullAiGame', 0],
      ['nonPlayerOwner', 0],
    ]

    it.each(ownerlessCases)('ownerless pet (%s, flagDead=%i) skips 0x6FCB8070, sets bSave=0, and frees', (kind, flagDead) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom } = fx
      fx.setRestore(338, 1)
      const { pUnit, pMonData, pAiGen } = fx.spawnMonster(idleRoom, 338, 77, 10, 10)
      m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
      m.set(pUnit, D2UnitStrc.dwFlags, (UNITFLAG_ISPET | (flagDead ? UNITFLAG_DEAD : 0) | 0x0e) >>> 0)
      if (kind === 'missingOwner') fx.linkOwner(pAiGen, { ownerGuid: 999 })
      else if (kind === 'nullAiGen') m.set(pMonData, D2MonsterDataStrc.pAiGeneral, 0)
      else if (kind === 'nullAiGame') fx.linkOwner(pAiGen, { pAiGame: 0 })
      else fx.linkOwner(pAiGen, { ownerType: 1, ownerGuid: 77 })

      const { trace, removedIds } = fx.runDeactivation('direct')

      expect(trace.has('D2Game:0x6FCB8070')).toBe(false)
      expect(removedIds).toContain(77)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 77) >>> 0).toBe(0)
      expectAct1NoInactiveSave(m, pGame)
    })

    it.each(BOTH_DRIVERS)('%s: MonStats2.nRestore === 2 overrides bSave=1 for kept hireling and saves before clearing room', (driver) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom } = fx
      fx.setRestore(338, 2)
      const { pUnit: pMerc, pAiGen } = fx.spawnMonster(idleRoom, 338, 28, 10, 10)
      m.set(pMerc, D2UnitStrc.dwAnimMode, 2)
      m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pAiGen, {})
      fx.attachPetSlot(7, 338, 28)
      fx.linkSubParty(pMerc, 0)

      const { trace, removedIds } = fx.runDeactivation(driver)

      expect(m.u32((pGame + 0xd8) >>> 0)).not.toBe(0)
      expect(m.u32((pMerc + 0xc8) >>> 0) & UNITFLAGEX_KEPT_IN_HASH).not.toBe(0)
      expect(UNITS_GetRoom113c(m, pMerc) >>> 0).toBe(0)
      expect(SUNIT_GetServerUnit113c(m, pGame, 1, 28) >>> 0).toBe(pMerc)
      expect(removedIds).not.toContain(28)
      // endVaTrace113c() emits D2Common before D2Game; pGame+0xD8 !== 0 with pRoom === 0 proves 0x6FC404E0 ran first.
      expectVaOrder(trace, ['D2Game:0x6FCB8070', 'D2Game:0x6FC404E0'])
      expect(trace.has('D2Common:0x6FDB68A0')).toBe(true)
    })

    it.each([351, 352, 353] as const)('hydra (%i) bypasses 0x6FD00460 bit-31 guard, resets align=0, unlinks, and frees without saving', (hydraClassId) => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom, pPlayer } = fx
      fx.setRestore(hydraClassId, 1)
      const { pUnit: pHydra, pAiGen } = fx.spawnMonster(idleRoom, hydraClassId, 150, 10, 10)
      m.set(pHydra, D2UnitStrc.dwAnimMode, 1)
      m.set(pHydra, D2UnitStrc.dwFlags, (UNITFLAG_ISPET | 0x0e) >>> 0)
      const pAlignSub = fx.setAligned(pHydra, 2)
      expect(m.u32((idleRoom.pRoom + 0x28) >>> 0)).toBe(1)
      fx.linkOwner(pAiGen, {})
      const pSlot = fx.attachPetSlot(19, hydraClassId, 150)
      fx.linkSubParty(pHydra, 0)

      const { trace, removedIds } = fx.runDeactivation('slice')

      expect(STATLIST_GetStatValue113c(m, pAlignSub, 0xac, 0)).toBe(0)
      expect(m.u32((idleRoom.pRoom + 0x28) >>> 0)).toBe(0)
      expect(trace.has('D2Game:0x6FD001A0')).toBe(true)
      expect(m.u32((pHydra + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)
      expect(fx.readBucketUnits(0)).toEqual([pPlayer])
      expect(m.u32(pSlot)).toBe(0)
      expect(m.u32((pHydra + 0xc4) >>> 0) >>> 31).toBe(0)
      expect(removedIds).toContain(150)
      expectAct1NoInactiveSave(m, pGame)
      expectVaOrder(trace, ['D2Game:0x6FD00460', 'D2Game:0x6FD0FC60', 'D2Game:0x6FCB8070'])
    })

    it('converted non-pet monster (bit31=0, d0=0, nRestore=1) resets align=0, unlinks, saves to pGame+0xD8, and frees', () => {
      const fx = createDeactivationFixture()
      const { m, pGame, idleRoom, pPlayer } = fx
      fx.setRestore(45, 1)
      const { pUnit: pMon } = fx.spawnMonster(idleRoom, 45, 160, 10, 10)
      m.set(pMon, D2UnitStrc.dwAnimMode, 1)
      m.set(pMon, D2UnitStrc.dwFlags, 0x0e)
      const pAlignSub = fx.setAligned(pMon, 2)
      fx.linkSubParty(pMon, 0)

      const { trace, removedIds } = fx.runDeactivation('slice')

      expect(STATLIST_GetStatValue113c(m, pAlignSub, 0xac, 0)).toBe(0)
      expect(m.u32((pMon + 0xd0) >>> 0)).toBe(SUBPARTY_UNLINKED)
      expect(fx.readBucketUnits(0)).toEqual([pPlayer])
      expect(m.u32((pGame + 0xd8) >>> 0)).not.toBe(0)
      expect(removedIds).toContain(160)
      expect(trace.has('D2Game:0x6FCB8070')).toBe(false)
      expectVaOrder(trace, ['D2Game:0x6FD00460', 'D2Game:0x6FD0FC60', 'D2Game:0x6FC404E0', 'D2Game:0x6FD020A0'])
    })

    it('MONAI_GetUnitMeleeVelocity_6FCD08A0_113c returns 8 for all Druid spirits, 1 for bonewall, and 14 for player on real 1.13c MonStats', () => {
      const adapter = new LocalKernelD2gsAdapter113c({
        charName: 'TestDruid',
        charClass: 5,
        areaId: ACT1_BLOOD_MOOR,
        x: 4500,
        y: 4500,
        mapSeed: 12345,
      })
      const m = adapter.bridge.m
      const pPlayer = adapter.handle.getPlayerPtr()
      expect(MONAI_GetUnitMeleeVelocity_6FCD08A0_113c(m, pPlayer)).toBe(14)

      const pProbe = m.alloc(0x10) >>> 0
      m.setU32(pProbe, 1)
      for (const [classId, expected] of [
        [422, 8],
        [423, 8],
        [424, 8],
        [344, 1],
      ] as const) {
        m.setU32((pProbe + 0x04) >>> 0, classId)
        const threat = MONAI_GetUnitMeleeVelocity_6FCD08A0_113c(m, pProbe)
        expect(threat, `classId ${classId}`).toBe(expected)
        if (classId !== 344) expect(threat).toBeGreaterThan(1)
      }
    })

    it('[#2235] 0x6FCD1C90 reads back updated bestUnit/maxDist when 0x6FCD1AB0 returns 0 with a closer unobstructed alternate target', () => {
      const fx = createDeactivationFixture()
      const { m, pGame, activeRoom, pPlayer } = fx
      fx.setAligned(pPlayer, 2)
      // Ensure pDataTables->pMonStatsTxt threat values (+0x4E): enemy/merc=8, bonewall(344)=1
      const pMonStatsTxt = m.u32((m.u32(D2COMMON_SGPT_DATATABLES_VA) + 0xa78) >>> 0) >>> 0
      m.setU8((pMonStatsTxt + 3 * 0x1a8 + 0x4e) >>> 0, 8)
      m.setU8((pMonStatsTxt + 338 * 0x1a8 + 0x4e) >>> 0, 8)
      m.setU8((pMonStatsTxt + 344 * 0x1a8 + 0x4e) >>> 0, 1)
      // Link game on unit+0x80 for SUNIT_GetGameFromUnit113c (leave pEnemyAi owner unset so pEnemy is hostile)
      const { pUnit: pEnemy, pAiGen: pEnemyAi } = fx.spawnMonster(activeRoom, 3, 268, 15, 13)
      m.setU32((pEnemy + 0x80) >>> 0, pGame >>> 0)
      // Player is already at (15, 10) (dist 3) in sub-party bucket 0.
      const { pUnit: pMerc, pAiGen: pMercAi } = fx.spawnMonster(activeRoom, 338, 28, 10, 16)
      m.setU32((pMerc + 0x80) >>> 0, pGame >>> 0)
      fx.setAligned(pMerc, 2)
      fx.linkOwner(pMercAi, {})
      m.set(pMerc, D2UnitStrc.dwFlags, LIVE_MERC_FLAGS)
      // Link merc into sub-party bucket 0 (dist 5 > player dist 3, so player wins initial scan)
      fx.linkSubParty(pMerc, 0)
      // Low-threat bonewall (344) at (15, 12) (dist 1 <= 5) in pGame + 0x111c (pet list)
      const { pUnit: pWall, pAiGen: pWallAi } = fx.spawnMonster(activeRoom, 344, 345, 15, 12)
      fx.setAligned(pWall, 2)
      fx.linkOwner(pWallAi, {})
      const pPetNode = m.alloc(0x10) >>> 0
      m.setU32(pPetNode, pWall >>> 0)
      m.setU32((pPetNode + 0x08) >>> 0, 0)
      m.setU32((pGame + 0x111c) >>> 0, pPetNode >>> 0)

      // Walk-block (bit 0x0001 only, preserving LOS bit 0x0004 = 0) a 3x3 ring around pEnemy (15, 13)
      // so PATH_Compute(type=2) to pPlayer fails (0 points) and 0x6FCD1AB0 falls through to mode 7.
      const pColGrid = m.get(activeRoom.pRoom, D2ActiveRoomStrc.pCollisionGrid) >>> 0
      const pColMap = m.get(pColGrid, D2RoomCollisionGridStrc.pMapStart) >>> 0
      const subW = m.get(pColGrid, D2RoomCollisionGridStrc.nSubtileWidth) >>> 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const cell = (13 + dy) * subW + (15 + dx)
          m.setU16((pColMap + cell * 2) >>> 0, 0x0001)
        }
      }

      const sp = m.alloc(8) >>> 0
      const pChosen =
        AI_FindNearestPlayerOrAlly113c(m, pGame, pEnemy, pEnemyAi, sp, (sp + 4) >>> 0, true) >>> 0
      const outDist = m.u32(sp) | 0
      expect(pChosen).not.toBe(pPlayer)
      expect(pChosen).toBe(pMerc)
      expect(outDist).toBe(3)
    })
  })
})
