import { describe, expect, it } from 'vitest'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { D2DynamicPathStrc_SIZE } from '../../../src/server/mem/layout.generated.ts'
import { D2CommonAssertError } from '../../../src/server/common/inline-helpers.ts'
import { initD2GameGlobalsInMem113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { MISSILE_InitDataAndPersistentEvent113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  EVENT_FLAG_DEFERRED_FREE,
  EVENT_FLAG_FIRING,
  EVENT_InitTimerQueue113c,
} from '../../../src/server/game/timer-wheel.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import {
  CLIENTS_GetPlayerUnit113c,
  CLIENTS_UpdatePlayerRoom113c,
  GAME_ClearAllActRoomUpdateLists113c,
  MONSTER_ApplyModeVelocityOverride113c,
  MONSTER_StartModeWalk113c,
  OBJECTS_SpawnDensityWithSecondaryTorch113c,
  PLAYER_StepModeWalkOrRun113c,
  ROOM_DeactivateAnyUnitInRoom113c,
  SUNIT_FreeUnit113c,
  SUNIT_SendRemovePortalsInAdjacentRooms113c,
  SUNIT_SyncAdjacentRoomUnitsToClient113c,
} from '../../../src/server/game/replay-final11-113c.ts'

function createTestMem(): SparseMemory113c {
  const m = new SparseMemory113c()
  m.fill(0, 0x100, 0)
  m.fill(0x6fdd6000, 0x20000, 0)
  const pDataTables = m.alloc(0x2000)
  initD2GameGlobalsInMem113c(m, pDataTables)
  const pObjectsTxt = m.alloc(200 * 0x1c0)
  m.setU32(0x6fdf0b94, pObjectsTxt)
  m.setU32(0x6fdf0b98, 200)
  const pAnimDataTable = m.alloc(0x420)
  const pEmptyBucket = m.alloc(16)
  for (let i = 0; i < 256; i++) {
    m.setU32(pAnimDataTable + i * 4, pEmptyBucket)
  }
  m.setU32(pAnimDataTable + 0x40c, 8)
  m.setU32(pAnimDataTable + 0x410, 256)
  m.setU32(0x6fdf0b4c, pAnimDataTable)
  return m
}

describe('K1R14-LaneK: Final 11 D2Game.dll Functions (2,308 B)', () => {
  it('ports CLIENTS_GetPlayerUnit113c (0x6FC6AD10) fast-path and server-unit verification', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pClient = m.alloc(0x400)
    const pPlayer = m.alloc(0x100)
    m.setU32(pPlayer, 0)
    m.setU32(pPlayer + 0x0c, 7)

    m.setU32(pClient + 0x16c, 0)
    m.setU32(pClient + 0x170, 7)
    m.setU32(pClient + 0x174, pPlayer)
    m.setU32(pClient + 0x1a8, pGame)
    m.setU8(pClient + 0x3d4, 0)

    // With bSkipVerify != 0, returns pClient->pPlayerUnit without hash lookup
    expect(CLIENTS_GetPlayerUnit113c(m, pClient, 1)).toBe(pPlayer)

    // With flag bit 0 set on +0x3D4, returns pClient->pPlayerUnit directly
    m.setU8(pClient + 0x3d4, 1)
    expect(CLIENTS_GetPlayerUnit113c(m, pClient, 0)).toBe(pPlayer)

    // When unverified and not registered in server hash table, clears +0x174 to 0
    m.setU8(pClient + 0x3d4, 0)
    expect(CLIENTS_GetPlayerUnit113c(m, pClient, 0)).toBe(0)
    expect(m.u32(pClient + 0x174)).toBe(0)

    // Register player in pGame->pUnitLists[0][7 & 0x7F] (+0x1120 + 7*4)
    m.setU32(pGame + 0x1120 + 7 * 4, pPlayer)
    m.setU32(pClient + 0x174, pPlayer)
    expect(CLIENTS_GetPlayerUnit113c(m, pClient, 0)).toBe(pPlayer)
  })

  it('ports SUNIT_SendRemovePortalsInAdjacentRooms113c (0x6FCBD780) and SUNIT_SyncAdjacentRoomUnitsToClient113c (0x6FCBDEC0)', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pAct = m.alloc(0x80)
    m.setU32(pGame + 0xbc, pAct)
    m.setU32(pAct, 1)

    const pRoom = m.alloc(0x80)
    const pAdjRoom = m.alloc(0x80)
    const pAdjArr = m.alloc(8)
    m.setU32(pAdjArr, pAdjRoom)
    m.setU32(pRoom, pAdjArr) // ppRoomsNear (+0x00)
    m.setU32(pRoom + 0x24, 1) // nRoomsNear (+0x24)

    const pPortalNode = m.alloc(0x10)
    m.setU32(pPortalNode, 2) // object
    m.setU32(pPortalNode + 4, 0x42)
    m.setU32(pPortalNode + 8, 0)
    m.setU32(pAdjRoom + 0x18, pPortalNode) // pPortalNodes (+0x18)

    const pPlayer = m.alloc(0x100)
    m.setU32(pPlayer, 0)
    m.setU32(pPlayer + 0x0c, 1)

    const pClient = m.alloc(0x400)
    const pQueue = m.alloc(0x410)
    m.setU8(pClient + 0x1ac, 0)
    m.setU8(pClient + 0x3d4, 1)
    m.setU32(pClient + 0x174, pPlayer)
    m.setU32(pClient + 0x1bc, pQueue)

    SUNIT_SendRemovePortalsInAdjacentRooms113c(m, pRoom, pClient)
    expect(m.u32(pQueue + 0x00)).toBe(6)
    expect(m.u8(pQueue + 0x04)).toBe(0x0a)
    expect(m.u8(pQueue + 0x05)).toBe(2)
    expect(m.u32(pQueue + 0x06)).toBe(0x42)

    SUNIT_SyncAdjacentRoomUnitsToClient113c(m, pRoom, pClient, pGame)
    m.setU32(pAct, 0)
    SUNIT_SyncAdjacentRoomUnitsToClient113c(m, pRoom, pClient, pGame)
  })

  it('ports CLIENTS_UpdatePlayerRoom113c (0x6FC6B400) and GAME_ClearAllActRoomUpdateLists113c (0x6FCBD850)', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pArena = m.alloc(0x20)
    m.setU32(pArena + 8, 0x0401)
    m.setU32(pGame + 0x1d28, pArena)

    const pAct = m.alloc(0x80)
    const pRoom = m.alloc(0x100)
    m.setU32(pAct, 1)
    m.setU32(pAct + 4, pRoom)
    m.setU32(pGame + 0xbc, pAct)

    const pPlayer = m.alloc(0x100)
    const pPath = m.alloc(0x80)
    m.setU32(pPlayer, 0)
    m.setU32(pPlayer + 0x0c, 1)
    m.setU32(pPlayer + 0x2c, pPath)
    m.setU32(pPath + 0x1c, pRoom)

    const pClient = m.alloc(0x400)
    m.setU8(pClient + 0x3d4, 1)
    m.setU32(pClient + 0x174, pPlayer)
    m.setU32(pClient + 0x1b0, 10)
    m.setU32(pClient + 0x1b4, pRoom)

    CLIENTS_UpdatePlayerRoom113c(m, pClient, pGame)
    expect(m.u32(pClient + 0x1b0)).toBe(11)

    GAME_ClearAllActRoomUpdateLists113c(m, pGame)
    expect(m.u32(pAct)).toBe(0)
    expect(m.u32(pArena + 8)).toBe(0x0001)
  })

  it('ports MONSTER_StartModeWalk113c (0x6FC94C60) and MONSTER_ApplyModeVelocityOverride113c (0x6FC94CE0)', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pUnit = m.alloc(0x100)
    const pPath = m.alloc(0x200)
    const pAnimData = m.alloc(0x80)
    m.setU32(pUnit, 1)
    m.setU32(pUnit + 0x0c, 12)
    m.setU32(pUnit + 0x2c, pPath)
    m.setU32(pUnit + 0x3c, pAnimData)

    const pModeArgs = m.alloc(0x30)
    m.setU32(pModeArgs + 0x04, pUnit)
    m.setU32(pModeArgs + 0x10, 0)

    expect(MONSTER_StartModeWalk113c(m, pGame, pModeArgs)).toBe(0)
    m.setU32(pPath + 0x28, 3) // dwPathPoints (+0x28)
    expect(MONSTER_StartModeWalk113c(m, pGame, pModeArgs)).toBe(1)
    expect(m.u32(pUnit + 0x10)).toBe(2)

    // No-op when velocity override == 0
    MONSTER_ApplyModeVelocityOverride113c(m, pModeArgs, pUnit)
    expect(m.u32(pUnit + 0x5c)).toBe(0)

    // Allocates 0x4004 statlist and sets STAT_VELOCITYPERCENT (0x43) when velocity != 0
    const pStatListEx = m.alloc(0x80)
    m.setU32(pStatListEx + 0x10, 0x80000000)
    m.setU32(pUnit + 0x5c, pStatListEx)
    m.setU32(pModeArgs + 0x10, 50)
    MONSTER_ApplyModeVelocityOverride113c(m, pModeArgs, pUnit)
    expect(m.u32(pStatListEx + 0x48)).toBeGreaterThan(0)
  })

  it('ports PLAYER_StepModeWalkOrRun113c (0x6FC99B90)', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pPlayer = m.alloc(0x100)
    const pPlayerData = m.alloc(0x200)
    const pPath = m.alloc(0x200)
    const pAnimData = m.alloc(0x80)
    m.setU32(pPlayer, 0)
    m.setU32(pPlayer + 0x10, 2)
    m.setU32(pPlayer + 0x14, pPlayerData)
    m.setU32(pPlayer + 0x2c, pPath)
    m.setU32(pPlayer + 0x3c, pAnimData)
    m.setU16(pPath + 0x02, 5100)
    m.setU16(pPath + 0x06, 5200)

    m.setU32(0x6fd18d10, 100)
    m.setU32(pPlayerData + 0xa4, 0)

    const res = PLAYER_StepModeWalkOrRun113c(m, pGame, pPlayer)
    expect(res).toBe(2)
    expect(m.u32(pPlayerData + 0xa4)).toBe(100)
    expect(m.u8(pPlayerData + 0xa0)).toBe(1)
    expect(m.u32(pPlayerData + 0xa8)).toBe(5100)
    expect(m.u32(pPlayerData + 0xac)).toBe(5200)
  })

  it('ports OBJECTS_SpawnDensityWithSecondaryTorch113c (0x6FC53260), ROOM_DeactivateAnyUnitInRoom113c (0x6FC409B0), and SUNIT_FreeUnit113c (0x6FD020A0)', () => {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pObjCtrl = m.alloc(0x40)
    m.setU32(pGame + 0x10f0, pObjCtrl)
    const pRoom = m.alloc(0x100)
    expect(OBJECTS_SpawnDensityWithSecondaryTorch113c(m, pGame, pRoom, 0, 1, 0)).toBe(0)

    const pTileUnit = m.alloc(0x100)
    m.setU32(pTileUnit, 5)
    m.setU32(pTileUnit + 0x0c, 99)
    const pNode74 = m.alloc(0x10)
    m.setU32(pTileUnit + 0x74, pNode74)

    SUNIT_FreeUnit113c(m, pGame, pTileUnit)
    expect(m.u32(pTileUnit + 0x74)).toBe(0)

    const pItemUnit = m.alloc(0x100)
    m.setU32(pItemUnit, 4)
    m.setU32(pItemUnit + 0x0c, 100)
    ROOM_DeactivateAnyUnitInRoom113c(m, pItemUnit, pGame)
  })

  function createMissileTeardownFixture() {
    const m = createTestMem()
    const pGame = m.alloc(0x2000)
    const pTimer = EVENT_InitTimerQueue113c(m, pGame)
    expect(m.u32(pGame + 0xb8)).toBe(pTimer)

    // Sentinel: dwUnitType-aliased pGame+0x00 = 3 and pGame+0x14 != 0 catch swapped
    // MISSILE_FreeMissileData113c(m, pGame); Act 2 inactive-room list head at pGame+0xDC
    // (pMonRegRoomNodes[1]) catches swapped EVENT_RemoveUnitEvents113c(m, pUnit, pGame).
    const pInactiveRoomNode = m.alloc(0x40)
    m.setU32(pInactiveRoomNode + 0x00, 500) // roomX (byte +0x02 bit 0x01 cleared)
    m.setU32(pInactiveRoomNode + 0x04, 600) // roomY
    m.setU32(pInactiveRoomNode + 0x08, 0xdeadbeef)
    expect(m.u8(pInactiveRoomNode + 0x02) & EVENT_FLAG_FIRING).toBe(0)

    m.setU32(pGame + 0x00, 3)
    m.setU32(pGame + 0x14, 0x12345678)
    m.setU32(pGame + 0xdc, pInactiveRoomNode)
    return { m, pGame, pTimer, pInactiveRoomNode }
  }

  function spawnActiveMissile(m: SparseMemory113c, pGame: number, unitId: number) {
    const pPool = m.alloc(0x40)
    const pMissile = m.alloc(0x100)
    const pPath = m.alloc(D2DynamicPathStrc_SIZE)
    m.setU32(pMissile + 0x00, 3)
    m.setU32(pMissile + 0x08, pPool)
    m.setU32(pMissile + 0x2c, pPath)
    MISSILE_InitDataAndPersistentEvent113c(m, pMissile, pGame, unitId)
    SUNIT_InsertServerUnit113c(m, pGame, pMissile)
    return { pMissile, pEvNode: m.u32(pMissile + 0xdc) }
  }

  function expectGameAndInactiveRoomIntact(
    m: SparseMemory113c,
    pGame: number,
    pInactiveRoomNode: number,
  ) {
    expect(m.u32(pGame + 0x00)).toBe(3)
    expect(m.u32(pGame + 0x14)).toBe(0x12345678)
    expect(m.u32(pGame + 0xdc)).toBe(pInactiveRoomNode)
    expect(m.u32(pInactiveRoomNode + 0x00)).toBe(500)
    expect(m.u32(pInactiveRoomNode + 0x04)).toBe(600)
    expect(m.u32(pInactiveRoomNode + 0x08)).toBe(0xdeadbeef)
  }

  it('SUNIT_FreeUnit113c frees UNIT_MISSILE data/events without corrupting pGame+0xDC (issue #2220)', () => {
    const { m, pGame, pTimer, pInactiveRoomNode } = createMissileTeardownFixture()
    const { pMissile, pEvNode } = spawnActiveMissile(m, pGame, 77)

    expect(m.u32(pMissile + 0x14)).not.toBe(0)
    expect(pEvNode).not.toBe(0)
    expect(m.u32(pTimer + 0xa04 + 2 * 4)).toBe(pEvNode)
    expect(m.u32(pGame + 0x1920 + (77 & 0x7f) * 4)).toBe(pMissile)

    let trace: Set<string>
    beginVaTrace113c()
    try {
      SUNIT_FreeUnit113c(m, pGame, pMissile)
    } finally {
      trace = endVaTrace113c()
    }

    expect(m.u32(pMissile + 0x14)).toBe(0)
    expect(m.u32(pMissile + 0x2c)).toBe(0)
    expect(m.u32(pMissile + 0xdc)).toBe(0)
    expect(m.u32(pEvNode + 0x08)).toBe(0)
    expect(m.u32(pTimer + 0xa04 + 2 * 4)).toBe(0)
    expect(m.u32(pGame + 0x1920 + (77 & 0x7f) * 4)).toBe(0)
    expect(m.u32(pMissile + 0x00)).toBe(6)
    expect(m.u32(pMissile + 0x0c)).toBe(0xffffffff)
    expectGameAndInactiveRoomIntact(m, pGame, pInactiveRoomNode)

    expect(trace.has('D2Game:0x6FD020A0')).toBe(true)
    expect(trace.has('D2Game:0x6FC8F880')).toBe(true)
    expect(trace.has('D2Common:0x6FDBA350')).toBe(true)
    expect(trace.has('D2Game:0x6FCAE880')).toBe(true)
  })

  it('ROOM_DeactivateAnyUnitInRoom113c tears down active UNIT_MISSILE with non-zero pGame+0xDC (issue #2220)', () => {
    const { m, pGame, pTimer, pInactiveRoomNode } = createMissileTeardownFixture()
    const { pMissile, pEvNode } = spawnActiveMissile(m, pGame, 78)
    const removed: Array<[number, number, number]> = []

    ROOM_DeactivateAnyUnitInRoom113c(m, pMissile, pGame, (u, t, id) => {
      removed.push([u, t, id])
    })

    expect(removed).toEqual([[pMissile, 3, 78]])
    expect(m.u32(pMissile + 0x14)).toBe(0)
    expect(m.u32(pMissile + 0x2c)).toBe(0)
    expect(m.u32(pMissile + 0xdc)).toBe(0)
    expect(m.u32(pEvNode + 0x08)).toBe(0)
    expect(m.u32(pTimer + 0xa04 + 2 * 4)).toBe(0)
    expect(m.u32(pGame + 0x1920 + (78 & 0x7f) * 4)).toBe(0)
    expect(m.u32(pMissile + 0x00)).toBe(6)
    expect(m.u32(pMissile + 0x0c)).toBe(0xffffffff)
    expectGameAndInactiveRoomIntact(m, pGame, pInactiveRoomNode)
  })

  it('SUNIT_FreeUnit113c defers freeing a firing UNIT_MISSILE event node (EVENT_FLAG_FIRING, issue #2220)', () => {
    const { m, pGame, pTimer, pInactiveRoomNode } = createMissileTeardownFixture()
    const { pMissile, pEvNode } = spawnActiveMissile(m, pGame, 79)
    m.setU8(pEvNode + 0x02, m.u8(pEvNode + 0x02) | EVENT_FLAG_FIRING)

    SUNIT_FreeUnit113c(m, pGame, pMissile)

    expect(m.u8(pEvNode + 0x02) & EVENT_FLAG_DEFERRED_FREE).not.toBe(0)
    expect(m.u32(pEvNode + 0x08)).toBe(0)
    expect(m.u32(pTimer + 0xa04 + 2 * 4)).toBe(pEvNode)
    expect(m.u32(pMissile + 0xdc)).toBe(0)
    expect(m.u32(pMissile + 0x14)).toBe(0)
    expect(m.u32(pMissile + 0x2c)).toBe(0)
    expect(m.u32(pMissile + 0x00)).toBe(6)
    expect(m.u32(pMissile + 0x0c)).toBe(0xffffffff)
    expectGameAndInactiveRoomIntact(m, pGame, pInactiveRoomNode)
  })

  it('SUNIT_FreeUnit113c tears down an empty UNIT_MISSILE with non-zero pGame+0xDC (issue #2220)', () => {
    const { m, pGame, pInactiveRoomNode } = createMissileTeardownFixture()
    const pMissileEmpty = m.alloc(0x100)
    m.setU32(pMissileEmpty + 0x00, 3)
    m.setU32(pMissileEmpty + 0x0c, 80)

    expect(m.u32(pMissileEmpty + 0x14)).toBe(0)
    expect(m.u32(pMissileEmpty + 0x2c)).toBe(0)
    expect(m.u32(pMissileEmpty + 0xdc)).toBe(0)

    SUNIT_FreeUnit113c(m, pGame, pMissileEmpty)

    expect(m.u32(pMissileEmpty + 0x14)).toBe(0)
    expect(m.u32(pMissileEmpty + 0x2c)).toBe(0)
    expect(m.u32(pMissileEmpty + 0xdc)).toBe(0)
    expect(m.u32(pMissileEmpty + 0x00)).toBe(6)
    expect(m.u32(pMissileEmpty + 0x0c)).toBe(0xffffffff)
    expectGameAndInactiveRoomIntact(m, pGame, pInactiveRoomNode)
  })

  it.each([
    { label: 'pGame == 0', pGameZero: true, pUnitZero: false, unitType: 3, line: 0x5a },
    { label: 'pUnit == 0', pGameZero: false, pUnitZero: true, unitType: 3, line: 0x5d },
    { label: 'dwUnitType == 6', pGameZero: false, pUnitZero: false, unitType: 6, line: 0x62 },
  ])('SUNIT_FreeUnit113c asserts on $label (SUnit.cpp:$line, issue #2220)', ({
    pGameZero,
    pUnitZero,
    unitType,
    line,
  }) => {
    const m = createTestMem()
    const pGame = pGameZero ? 0 : m.alloc(0x2000)
    const pUnit = pUnitZero ? 0 : m.alloc(0x100)
    if (pUnit !== 0) {
      m.setU32(pUnit + 0x00, unitType)
    }
    let caught: unknown
    try {
      SUNIT_FreeUnit113c(m, pGame, pUnit)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(D2CommonAssertError)
    expect((caught as D2CommonAssertError).file).toBe('SUnit.cpp')
    expect((caught as D2CommonAssertError).line).toBe(line)
  })
})
