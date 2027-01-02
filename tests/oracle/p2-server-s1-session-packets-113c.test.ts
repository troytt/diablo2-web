/**
 * Phase 2 Server Stage 1 (`srv-s1`) deterministic regression suite covering all 16 findings
 * across `#2141` (6 P1 session/save), `#2142` (1 P1 S2C knockback sender), and `#2143` (9 P2 rollup).
 *
 * Ground truth: official Diablo II: Lord of Destruction v1.13c `D2Game.dll`, `D2Net.dll`, `Storm.dll`.
 */
import { describe, expect, it } from 'vitest'

import {
  D2COMMON_GDWBITMASKS_IAT_VA_113C,
  D2COMMON_SGPT_DATATABLES_VA_113C,
  D2CommonAssertError,
} from '../../src/server/common/inline-helpers.ts'
import {
  PATH_SetDistance113c,
  PATH_SetNewDistance113c,
  PATH_SetTargetUnit113c,
} from '../../src/server/common/path.ts'
import { STATLIST_CreateEx113c, STATLIST_SetUnitStat113c } from '../../src/server/common/statlist.ts'
import { UNITS_SetRoom113c } from '../../src/server/common/unit.ts'
import { S2C_SendPacket0F_UnitWalkToTarget113c } from '../../src/server/game/a1c-post150-f786-f1040-113c.ts'
import { D2GAME_MONSTER_SendMonsterMovementSync113c } from '../../src/server/game/boot-init-gap-b-113c.ts'
import { GAME_AllocGameStrc113c, GAME_InitSeed113c, SUNIT_InsertServerUnit113c } from '../../src/server/game/game-strc.ts'
import { GAME_SetGlobalSeed113c } from '../../src/server/game/k2-items-tc-w1-113c.ts'
import {
  GAME_LeaveGameCriticalSection_6FC49BA0_113c,
  GAME_ReserveGlobalGameSlot_6FC4A220_113c,
} from '../../src/server/game/k2-laneJ-0x6fc4-w1-113c.ts'
import { S2C_SendPacket0A_RemoveUnit113c } from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c,
  CLIENTS_DrainAllPendingSaveChunks_6FC4D790_113c,
  CLIENTS_FlushPositionsSaveAndPacketQueue_6FC4D500_113c,
  CLIENTS_SaveAndDrainAllSinglePlayerClients_6FC4DE30_113c,
  CLIENTS_SendNextSaveChunkPacketB3_6FC4D140_113c,
} from '../../src/server/game/k2-w16b1-113c.ts'
import { GAME_LookupAndLockGameByKey_6FC4AAE0_113c } from '../../src/server/game/k2-w3b2-113c.ts'
import { GAME_IsGameNameAvailable_6FC4ABD0_113c } from '../../src/server/game/k2-w4b1-113c.ts'
import {
  GAME_CreateMultiClientGame_6FC4C570_113c,
  GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c,
} from '../../src/server/game/k2-w8b1-113c.ts'
import { PLAYERSAVE_SavePlayerCharacter_6FC74320_113c } from '../../src/server/game/k2-w9b1-113c.ts'
import { registerRealmKernelCallbacks113c } from '../../src/server/game/realm-callbacks-113c.ts'
import {
  D2GAME_IAT_GDW_BITMASKS_VA_113C,
  D2GAME_IAT_SGPT_DATATABLES_VA_113C,
  SUNIT_AllocUnitData113c,
  initD2GameGlobalsInMem113c,
} from '../../src/server/game/regpop-spawn-113c.ts'
import {
  buildClientRoomSyncCallees113c,
  getOrHydrateSliceWorld113c,
} from '../../src/server/game/replay-kernel-113c.ts'
import { SPLAYER_BroadcastUnitMovementToClient113c } from '../../src/server/game/town-runtime-gap-113c.ts'
import { D2DynamicPathStrc, D2DynamicPathStrc_SIZE } from '../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../src/server/mem/sparse-memory.ts'
import {
  D2NET_MODE_LOCAL_113C,
  D2NET_MODE_SERVER_113C,
  D2NetPacketSink113c,
  NET_QueuePacketToClient113c,
  d2netGetClientGameTag113c,
  d2netSetClientGameTag113c,
  drainClientS2CPackets113c,
  registerD2NetSink113c,
} from '../../src/server/net/packet-sink.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'
import {
  loadSnapshotFile113c,
  snapshotPath113c,
} from '../../tools/oracle/kern-replay/snapshot-loader.ts'
import { bootFromSnapshot113c } from '../../tools/oracle/kern-replay/replay-113c.ts'

function writeAscii(m: SparseMemory113c, ptr: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    m.setU8((ptr + i) >>> 0, text.charCodeAt(i) & 0xff)
  }
  m.setU8((ptr + text.length) >>> 0, 0)
}

function initMinimalD2GameGlobals(m: SparseMemory113c): void {
  m.fill(0, 0x100, 0)
  m.fill(0x6fd18000, 0x24000, 0)
  m.fill(0x6fdd6000, 0x24000, 0)
  const pDataTables = m.alloc(0x2000) >>> 0
  initD2GameGlobalsInMem113c(m, pDataTables)
  const pBitMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
  for (let i = 0; i < 32; i++) {
    m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  }
  m.setU32(D2COMMON_GDWBITMASKS_IAT_VA_113C, pBitMasks)
  const pDataTablesSlot = m.alloc(4) >>> 0
  m.setU32(pDataTablesSlot, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES_VA_113C, pDataTablesSlot)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pDataTables)
  m.setU32(0x6fde9e1c, pDataTables)

  const pLevelsTxt = m.alloc(140 * 0x220) >>> 0
  m.setU32((pDataTables + 0x9c8) >>> 0, pLevelsTxt)
  m.setU32((pDataTables + 0x9cc) >>> 0, 140)
  m.setU32((pDataTables + 0xbd8) >>> 0, pLevelsTxt)
  m.setU32((pDataTables + 0xbe0) >>> 0, 140)
  m.setU32((pDataTables + 0xc58) >>> 0, pLevelsTxt)
  m.setU32((pDataTables + 0xc5c) >>> 0, 140)
  m.setU32((pDataTables + 0xc60) >>> 0, 1)
  m.setU32((pDataTables + 0xc64) >>> 0, 40)
  m.setU32((pDataTables + 0xc68) >>> 0, 75)
  m.setU32((pDataTables + 0xc6c) >>> 0, 103)
  m.setU32((pDataTables + 0xc70) >>> 0, 109)
  m.setU32((pDataTables + 0xc74) >>> 0, 137)
  m.setU32(0x6fd31c18, 1)
}

function allocGameHashTable(m: SparseMemory113c, initialCounter = 0): number {
  const pHash = m.alloc(0x100) >>> 0
  const pVtable = m.alloc(0x20) >>> 0
  const pSentinel = m.alloc(0x20) >>> 0
  const pBuckets = m.alloc(8 * 0x0c) >>> 0
  m.setU32((pVtable + 0x04) >>> 0, 0x77001111)
  m.setU32(pHash, pVtable)
  m.setU32((pHash + 0x08) >>> 0, pSentinel)
  m.setU32((pHash + 0x1c) >>> 0, pBuckets)
  m.setU32((pHash + 0x24) >>> 0, 7)
  m.setU32((pHash + 0x48) >>> 0, initialCounter >>> 0)
  for (let i = 0; i < 8; i++) {
    const b = (pBuckets + i * 0x0c) >>> 0
    const headAddr = (b + 0x04) >>> 0
    m.setU32(b, 8)
    m.setU32(headAddr, headAddr)
    m.setU32((b + 0x08) >>> 0, (~headAddr) >>> 0)
  }
  m.setU32(0x6fd31c24, pHash)
  return pHash
}

function registerGameInHashTable(m: SparseMemory113c, pTable: number, dwKey: number, pGame: number): void {
  const mask = m.u32((pTable + 0x24) >>> 0) >>> 0
  const pBuckets = m.u32((pTable + 0x1c) >>> 0) >>> 0
  const bktIdx = (dwKey & mask) >>> 0
  const pBkt = (pBuckets + bktIdx * 0x0c) >>> 0
  const term = m.u32((pBkt + 4) >>> 0) >>> 0
  m.setU32(pGame, dwKey >>> 0)
  m.setU32((pGame + 0x08) >>> 0, term)
  m.setU32((pGame + 0x0c) >>> 0, (~term) >>> 0)
  m.setU32((pBkt + 8) >>> 0, pGame >>> 0)
}

function allocSimpleDynamicPath(
  m: SparseMemory113c,
  pUnit: number,
  pRoom: number,
  x: number,
  y: number,
): number {
  const pPath = m.alloc(Math.max(0x200, D2DynamicPathStrc_SIZE)) >>> 0
  m.set(pPath, D2DynamicPathStrc.pUnit, pUnit >>> 0)
  m.set(pPath, D2DynamicPathStrc.pRoom, pRoom >>> 0)
  m.set(pPath, D2DynamicPathStrc.wPosX, x & 0xffff)
  m.set(pPath, D2DynamicPathStrc.wPosY, y & 0xffff)
  m.set(pPath, D2DynamicPathStrc.wTargetX, x & 0xffff)
  m.set(pPath, D2DynamicPathStrc.wTargetY, y & 0xffff)
  m.set(pPath, D2DynamicPathStrc.wFinalTargetX, x & 0xffff)
  m.set(pPath, D2DynamicPathStrc.wFinalTargetY, y & 0xffff)
  m.setU32((pUnit + 0x2c) >>> 0, pPath)
  return pPath
}

describe('Phase 2 Server Stage 1 (srv-s1) regression suite (#2141, #2142, #2143)', () => {
  it('[#2141 SRV-S1-0x6FC4AAE0-01] looks up full 32-bit game keys >= 0x10000 and balances game lock across 0x6FC49BA0', () => {
    const m = new SparseMemory113c()
    const pTable = allocGameHashTable(m)
    const pGame = m.alloc(0x1df4) >>> 0
    const pLock = m.alloc(0x18) >>> 0
    m.setU32((pGame + 0x18) >>> 0, pLock)

    const key32 = 0x00020005
    registerGameInHashTable(m, pTable, key32, pGame)

    const csLog: string[] = []
    const found = GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, key32, {
      onEnterCriticalSection: (_mem, cs, line) => csLog.push(`enter:0x${cs.toString(16)}:${line}`),
      onLeaveCriticalSection: (_mem, cs) => csLog.push(`leave:0x${cs.toString(16)}`),
    })
    expect(found).toBe(pGame)
    expect(m.u32(pLock)).toBe(1)
    expect(csLog).toEqual([
      `enter:0x${((pTable + 0x50) >>> 0).toString(16)}:0`,
      `enter:0x${pLock.toString(16)}:${0x1141}`,
      `leave:0x${((pTable + 0x50) >>> 0).toString(16)}`,
    ])

    // Truncated low-16 key must NOT match key32
    expect(GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, key32 & 0xffff)).toBe(0)

    // Unlock via 0x6FC49BA0 returns synthetic lock depth to 0 (no unbounded growth)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGame)
    expect(m.u32(pLock)).toBe(0)

    // High-bit unsigned lock values (e.g. 0x80001234) decrement symmetrically across 0x6FC4AAE0 + 0x6FC49BA0
    m.setU32(pLock, 0x80001234)
    expect(GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, key32)).toBe(pGame)
    expect(m.u32(pLock)).toBe(0x80001235)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGame)
    expect(m.u32(pLock)).toBe(0x80001234)
  })

  it('[#2143 SRV-S1-0x6FC4ABD0-01] guards NULL szGameName (Storm.#509) and balances pLock on match & non-match', () => {
    const m = new SparseMemory113c()
    m.fill(0x6fd30c04, 0x1008, 0)
    const pTable = allocGameHashTable(m)
    const pGameEmpty = m.alloc(0x1df4) >>> 0
    const pLockEmpty = m.alloc(0x18) >>> 0
    m.setU32((pGameEmpty + 0x18) >>> 0, pLockEmpty)
    m.setU8((pGameEmpty + 0x2a) >>> 0, 0)
    const key1 = 0x00030001
    registerGameInHashTable(m, pTable, key1, pGameEmpty)
    m.setU32(0x6fd30c08, key1)

    const pGameNamed = m.alloc(0x1df4) >>> 0
    const pLockNamed = m.alloc(0x18) >>> 0
    m.setU32((pGameNamed + 0x18) >>> 0, pLockNamed)
    writeAscii(m, (pGameNamed + 0x2a) >>> 0, 'BaalRun01')
    const key2 = 0x00040002
    registerGameInHashTable(m, pTable, key2, pGameNamed)
    m.setU32(0x6fd30c0c, key2)

    // NULL pointer must NOT collide with an empty-named game (Storm.#509 returns a - b != 0)
    const leftLocks: number[] = []
    expect(
      GAME_IsGameNameAvailable_6FC4ABD0_113c(m, 0, {
        onLeaveCriticalSection: (_mem, cs) => leftLocks.push(cs >>> 0),
      }),
    ).toBe(1)
    expect(m.u32(pLockEmpty)).toBe(0)
    expect(m.u32(pLockNamed)).toBe(0)
    expect(leftLocks).toContain(pLockEmpty)
    expect(leftLocks).toContain(pLockNamed)

    // Case-insensitive match against 32-bit keyed game releases lock and returns 0
    const pProbe = m.alloc(0x20) >>> 0
    writeAscii(m, pProbe, 'baalrun01')
    expect(GAME_IsGameNameAvailable_6FC4ABD0_113c(m, pProbe)).toBe(0)
    expect(m.u32(pLockEmpty)).toBe(0)
    expect(m.u32(pLockNamed)).toBe(0)

    // High-bit unsigned lock depth (0x80001234) stays balanced on both non-match and match exit paths
    m.setU32(pLockEmpty, 0x80001234)
    m.setU32(pLockNamed, 0x80005678)
    expect(GAME_IsGameNameAvailable_6FC4ABD0_113c(m, pProbe)).toBe(0)
    expect(m.u32(pLockEmpty)).toBe(0x80001234)
    expect(m.u32(pLockNamed)).toBe(0x80005678)
  })

  it('[#2143 SRV-S1-0x6FC4A220-01] seeds uninitialized 0x6FD2E350 to 1 and terminates cleanly on full table', () => {
    const m = new SparseMemory113c()
    m.fill(0x6fd30c04, 0x1008, 0)
    m.setU32(0x6fd2e350, 0)

    const slot1 = GAME_ReserveGlobalGameSlot_6FC4A220_113c(m)
    expect(slot1).toBe(1)
    expect(m.u32(0x6fd30c04)).toBe(0)
    expect(m.u32(0x6fd30c08)).toBe(0xffffffff)
    expect(m.u16(0x6fd2e350)).toBe(2)

    for (let s = 0; s <= 0x400; s++) {
      m.setU32((0x6fd30c04 + s * 4) >>> 0, 0x12345)
    }
    m.setU32(0x6fd2e350, 0)
    expect(GAME_ReserveGlobalGameSlot_6FC4A220_113c(m)).toBe(0)
  })

  it('[#2143 SRV-S1-0x6FC4A900-01] honors forced -seed 0 via GAME_SetGlobalSeed113c and defaults unseeded memory to dynamic', () => {
    // 1. Explicit -seed 0 via 0x6FC4A210 -> forced branch with seed 0
    const mZero = new SparseMemory113c()
    mZero.fill(0x6fdd9000, 0x400, 0)
    const pGameZero = mZero.alloc(0x1df4) >>> 0
    GAME_SetGlobalSeed113c(mZero, 0)
    GAME_InitSeed113c(mZero, pGameZero)
    expect(mZero.u32((pGameZero + 0x84) >>> 0)).toBe(1)
    expect(mZero.u32((pGameZero + 0x7c) >>> 0)).toBe(0)
    expect(mZero.u32((pGameZero + 0xd0) >>> 0)).toBe(0)
    expect(mZero.u32((pGameZero + 0xd4) >>> 0)).toBe(0x29a)

    // 2. Unseeded SparseMemory113c (0x6FD2E354 never written) with no explicit initSeed -> dynamic QPC branch
    const mFresh = new SparseMemory113c()
    mFresh.fill(0x6fdd9000, 0x400, 0)
    const pGameDyn = mFresh.alloc(0x1df4) >>> 0
    GAME_InitSeed113c(mFresh, pGameDyn)
    expect(mFresh.u32((pGameDyn + 0x84) >>> 0)).toBe(0)
    expect(mFresh.u32((pGameDyn + 0x7c) >>> 0)).not.toBe(0)

    // 3. Clearing back to 0xFFFFFFFF via 0x6FC4A210 restores dynamic branch
    const pGameDyn2 = mZero.alloc(0x1df4) >>> 0
    GAME_SetGlobalSeed113c(mZero, 0xffffffff)
    GAME_InitSeed113c(mZero, pGameDyn2)
    expect(mZero.u32((pGameDyn2 + 0x84) >>> 0)).toBe(0)
  })

  it('[#2141 SRV-S1-0x6FC4C2D0-01] binds D2Net.#10021 client->hashKey, never writes raw code ptr to +0x20, and re-reads 0x6FD31C3C', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    const sink = new D2NetPacketSink113c({ netMode: D2NET_MODE_LOCAL_113C })
    sink.registerClient(77, '127.0.0.1', 0)
    registerD2NetSink113c(m, sink)

    // Initial key counter 0x00010004 -> allocUniqueKey returns 0x00010005 (> 0xFFFF)
    allocGameHashTable(m, 0x00010004)
    const pCbTbl = m.alloc(0x40) >>> 0
    m.setU32((pCbTbl + 0x34) >>> 0, 0x77003434)
    m.setU32(0x6fd31c3c, pCbTbl)

    const szGame = m.alloc(0x20) >>> 0
    const szChar = m.alloc(0x20) >>> 0
    writeAscii(m, szGame, 'TestSP')
    writeAscii(m, szChar, 'Hero')

    const tagsBound: Array<[number, number]> = []
    GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c(
      m,
      0x00100004,
      77,
      szGame,
      1,
      0,
      szChar,
      0,
      0,
      0,
      0,
      0,
      0,
      undefined,
      {
        onSetClientGameTag: (cid, key) => tagsBound.push([cid, key]),
        getEpochSeconds: () => 42,
      },
    )

    const boundKey = sink.getClientGameTag(77) >>> 0
    expect(boundKey).toBe(0x00010005)
    expect(d2netGetClientGameTag113c(m, 77)).toBe(0x00010005)
    expect(tagsBound).toEqual([[77, 0x00010005]])

    const pGame = GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, boundKey)
    expect(pGame).not.toBe(0)
    expect(m.u32((pGame + 0x20) >>> 0)).toBe(0)
    expect(m.u32((pGame + 0x1dc4) >>> 0)).toBe(42)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGame)

    // Negative JS getEpochSeconds clamps to 2 instead of wrapping via >>> 0 to 0xFFFFFFFB
    GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c(
      m,
      0x00100004,
      79,
      szGame,
      1,
      0,
      szChar,
      0,
      0,
      0,
      0,
      0,
      0,
      undefined,
      { getEpochSeconds: () => -5 },
    )
    const pGameNeg = GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, d2netGetClientGameTag113c(m, 79))
    expect(pGameNeg).not.toBe(0)
    expect(m.u32((pGameNeg + 0x1dc4) >>> 0)).toBe(2)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGameNeg)

    // Stale fallback tag for an unregistered clientId is cleared on sink.registerClient and sink.disconnectClient
    d2netSetClientGameTag113c(m, 99, 0x00090009)
    expect(d2netGetClientGameTag113c(m, 99)).toBe(0x00090009)
    sink.registerClient(99, '127.0.0.1', 0)
    expect(d2netGetClientGameTag113c(m, 99)).toBe(0)
    d2netSetClientGameTag113c(m, 100, 0x000a000a)
    expect(d2netGetClientGameTag113c(m, 100)).toBe(0x000a000a)
    sink.disconnectClient(100)
    expect(d2netGetClientGameTag113c(m, 100)).toBe(0)

    // Re-reading 0x6FD31C3C before the +0x08 assert (line 1323) catches a callback table mutated by onInitGameData34
    const pCbTbl2 = m.alloc(0x40) >>> 0
    m.setU32((pCbTbl2 + 0x08) >>> 0, 0xdeadbeef)
    expect(() =>
      GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0_113c(
        m,
        0x00100004,
        78,
        szGame,
        1,
        0,
        szChar,
        0,
        0,
        0,
        0,
        0,
        0,
        (mem) => {
          mem.setU32(0x6fd31c3c, pCbTbl2)
          return 0x55aa1234
        },
      ),
    ).toThrow(D2CommonAssertError)
  })

  it('[#2143 SRV-S1-0x6FC4C570-01] never writes raw pfnInitGameData code pointer to pGame+0x20 and supports unseeded slot cursor', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    allocGameHashTable(m, 0x0002000f)
    m.setU32(0x6fd2e350, 0)

    const pCbTbl = m.alloc(0x40) >>> 0
    m.setU32((pCbTbl + 0x34) >>> 0, 0x77009999)
    m.setU32(0x6fd31c3c, pCbTbl)

    const szName = m.alloc(0x20) >>> 0
    const pwOut = m.alloc(4) >>> 0
    writeAscii(m, szName, 'RealmGame1')

    expect(
      GAME_CreateMultiClientGame_6FC4C570_113c(m, szName, 0, 0, 0x00302004, 0, 0, 0, pwOut),
    ).toBe(1)
    expect(m.u16(pwOut)).toBe(1)
    const pGame = GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, 0x00020010)
    expect(pGame).not.toBe(0)
    expect(m.u32((pGame + 0x20) >>> 0)).toBe(0)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGame)

    const pwOut2 = m.alloc(4) >>> 0
    writeAscii(m, szName, 'RealmGame2')
    expect(
      GAME_CreateMultiClientGame_6FC4C570_113c(
        m,
        szName,
        0,
        0,
        0x00302004,
        0,
        0,
        0,
        pwOut2,
        () => 0x0badc0de,
        { getEpochSeconds: () => -5 },
      ),
    ).toBe(1)
    const pGame2 = GAME_LookupAndLockGameByKey_6FC4AAE0_113c(m, 0x00020011)
    expect(m.u32((pGame2 + 0x20) >>> 0)).toBe(0x0badc0de)
    expect(m.u32((pGame2 + 0x1dc4) >>> 0)).toBe(2)
    GAME_LeaveGameCriticalSection_6FC49BA0_113c(m, pGame2)
  })

  it('[#2143 SRV-S1-0x6FC4D140-01] routes 0xB3 via D2Net sink and forwards hooks to 0x6FC4D090 on 3 failed sends', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    const sink = new D2NetPacketSink113c({ netMode: D2NET_MODE_LOCAL_113C })
    sink.registerClient(91, '127.0.0.1', 1)
    registerD2NetSink113c(m, sink)

    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    const pClient = m.alloc(0x500) >>> 0
    const pSaveBuf = m.alloc(0x40) >>> 0
    m.setU32(pClient, 91)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)
    m.setU8((pClient + 0x3d4) >>> 0, 0x10)
    m.setU32((pClient + 0x17c) >>> 0, pSaveBuf)
    m.setU32((pClient + 0x180) >>> 0, 10)
    m.setU32((pClient + 0x184) >>> 0, 0)
    m.setU32((pClient + 0x188) >>> 0, 0)
    m.setU32(pSaveBuf, 0xdeadbeef)

    CLIENTS_SendNextSaveChunkPacketB3_6FC4D140_113c(m, pClient, pGame)
    const sent = sink.drainClient(91)
    expect(sent.length).toBe(1)
    expect(sent[0]!.queue).toBe(0)
    expect(sent[0]!.bytes[0]).toBe(0xb3)
    expect(sent[0]!.bytes[1]).toBe(10)
    expect(sent[0]!.bytes[2]).toBe(1)
    expect(m.u32((pClient + 0x17c) >>> 0)).toBe(0)

    const pClientFail = m.alloc(0x500) >>> 0
    m.setU32(pClientFail, 92)
    m.setU32((pClientFail + 0x1a8) >>> 0, pGame)
    m.setU8((pClientFail + 0x3d4) >>> 0, 0x10)
    m.setU32((pClientFail + 0x17c) >>> 0, pSaveBuf)
    m.setU32((pClientFail + 0x180) >>> 0, 10)
    m.setU32((pClientFail + 0x184) >>> 0, 0)
    m.setU32((pClientFail + 0x188) >>> 0, 0)
    m.setU32((pGame + 0x88) >>> 0, pClientFail)

    const hookOps: number[] = []
    const closedIds: number[] = []
    const failSend = (_q: number, _cid: number, pBuf: number, _len: number): number => {
      const op = m.u8(pBuf >>> 0)
      hookOps.push(op)
      return op === 0xb3 ? 0 : 1
    }
    const onClose = (cid: number): void => {
      closedIds.push(cid)
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      m.setU32((pClientFail + 0x184) >>> 0, 0)
      CLIENTS_SendNextSaveChunkPacketB3_6FC4D140_113c(m, pClientFail, pGame, failSend, onClose)
    }
    expect(hookOps).toEqual([0xb3, 0xb3, 0xb3, 0xb0])
    expect(closedIds).toEqual([92])
    expect(m.u32((pClientFail + 0x17c) >>> 0)).toBe(0)
  })

  it('[#2141 SRV-S1-0x6FC4D500-01] sends queued packets via D2Net.#10002(1,...) and never treats pClient+0x3D5==0xFF as send failure', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    const sink = new D2NetPacketSink113c({ netMode: D2NET_MODE_SERVER_113C })
    sink.registerClient(55, '10.0.0.1', 1)
    registerD2NetSink113c(m, sink)

    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    m.setU8((pGame + 0x6a) >>> 0, 0)
    const pClient = m.alloc(0x500) >>> 0
    m.setU32(pClient, 55)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)
    m.setU8((pClient + 0x3d5) >>> 0, 0xff)

    NET_QueuePacketToClient113c(m, pClient, new Uint8Array([0x05]))
    CLIENTS_FlushPositionsSaveAndPacketQueue_6FC4D500_113c(m, pClient, pGame, 0)

    const drained = sink.drainClient(55)
    expect(drained.length).toBe(1)
    expect(drained[0]!.queue).toBe(1)
    expect(Array.from(drained[0]!.bytes)).toEqual([0x05])
    expect(m.u32((pClient + 0x1c4) >>> 0)).toBe(0)

    NET_QueuePacketToClient113c(m, pClient, new Uint8Array([0x06]))
    m.setU32((pGame + 0x88) >>> 0, pClient)
    let errCalls = 0
    const b0AndClose: string[] = []
    for (let i = 0; i < 3; i++) {
      CLIENTS_FlushPositionsSaveAndPacketQueue_6FC4D500_113c(m, pClient, pGame, 0, {
        d2netSendPacket: (q, _cid, pBuf) => {
          const op = m.u8(pBuf)
          if (q === 0 && op === 0xb0) {
            b0AndClose.push('0xB0')
            return 1
          }
          return 0
        },
        d2netGetLastError: () => {
          errCalls++
          return 10057
        },
        d2netCloseConnection: (cid) => {
          b0AndClose.push(`close:${cid}`)
        },
      })
    }
    expect(errCalls).toBe(3)
    expect(b0AndClose).toEqual(['0xB0', 'close:55'])
  })

  it('[#2141 SRV-S1-0x6FC4D790-01] forwards D2Net hooks and drains saves with initial cooldown > 1024', () => {
    const m = new SparseMemory113c()
    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    m.setU8((pGame + 0x6a) >>> 0, 1)
    const pClient = m.alloc(0x500) >>> 0
    const pSaveBuf = m.alloc(600) >>> 0
    m.setU32(pClient, 61)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)
    m.setU8((pClient + 0x3d4) >>> 0, 0x10)
    m.setU32((pClient + 0x17c) >>> 0, pSaveBuf)
    m.setU32((pClient + 0x180) >>> 0, 600)
    m.setU32((pClient + 0x184) >>> 0, 1200)
    m.setU32((pClient + 0x188) >>> 0, 0)

    const chunkLens: number[] = []
    CLIENTS_DrainAllPendingSaveChunks_6FC4D790_113c(m, pGame, pClient, {
      d2netSendPacket: (q, cid, pBuf, len) => {
        expect(q).toBe(0)
        expect(cid).toBe(61)
        expect(m.u8(pBuf)).toBe(0xb3)
        chunkLens.push(m.u8((pBuf + 1) >>> 0))
        return len
      },
    })
    expect(chunkLens).toEqual([255, 255, 90])
    expect(m.u32((pClient + 0x17c) >>> 0)).toBe(0)

    // Challenger I1: 8192-byte save with initCooldown=4000 and 2 transient failures before each chunk succeeds (try 3)
    const pSave8k = m.alloc(8192) >>> 0
    m.setU8((pClient + 0x3d4) >>> 0, 0x10)
    m.setU32((pClient + 0x17c) >>> 0, pSave8k)
    m.setU32((pClient + 0x180) >>> 0, 8192)
    m.setU32((pClient + 0x184) >>> 0, 4000)
    m.setU32((pClient + 0x188) >>> 0, 0)
    m.setU32((pClient + 0x1c4) >>> 0, 0)
    let sendAttempt = 0
    let succeededBytes = 0
    CLIENTS_DrainAllPendingSaveChunks_6FC4D790_113c(m, pGame, pClient, {
      d2netSendPacket: (q, cid, pBuf, len) => {
        expect(q).toBe(0)
        expect(cid).toBe(61)
        expect(m.u8(pBuf)).toBe(0xb3)
        sendAttempt++
        if (sendAttempt % 3 !== 0) return 0
        succeededBytes += m.u8((pBuf + 1) >>> 0)
        return len
      },
    })
    expect(succeededBytes).toBe(8192)
    expect(m.u32((pClient + 0x17c) >>> 0)).toBe(0)

    // Sibling caller 0x6FC4DE30 serializes and forwards d2netHooks into 0x6FC4D790 to drain SP clients
    const snapDe30 = bootFromSnapshot113c(loadSnapshotFile113c(snapshotPath113c('a1-town-walk', 2)))
    const mDe30 = snapDe30.m
    const pGameDe30 = snapDe30.pGame
    mDe30.setU8((pGameDe30 + 0x6a) >>> 0, 1) // single-player gameType
    let pPlayerDe30 = 0
    for (let i = 0; i < 128; i++) {
      const p = mDe30.u32((pGameDe30 + 0x1120 + i * 4) >>> 0) >>> 0
      if (p !== 0) {
        pPlayerDe30 = p
        break
      }
    }
    const pPlayerDataDe30 = mDe30.u32((pPlayerDe30 + 0x14) >>> 0) >>> 0
    const pClientDe30 = mDe30.u32((pPlayerDataDe30 + 0x9c) >>> 0) >>> 0
    const dwClientIdDe30 = mDe30.u32(pClientDe30) >>> 0
    mDe30.setU32(0x6fd31c18, 1)
    mDe30.setU32((0x6fd307b8 + ((dwClientIdDe30 & 0xff) << 2)) >>> 0, pClientDe30)
    const ppDtDe30 = mDe30.u32(0x6fd1829c) >>> 0
    const pDtDe30 = ppDtDe30 !== 0 ? (mDe30.u32(ppDtDe30) >>> 0) : 0
    if (pDtDe30 !== 0) {
      mDe30.setU8((pDtDe30 + 0xba8) >>> 0, 1)
    }
    for (let d = 0; d < 3; d++) {
      const pWp = mDe30.alloc(0x10) >>> 0
      mDe30.setU16(pWp, 0x0102)
      mDe30.setU32((pPlayerDataDe30 + 0x1c + d * 4) >>> 0, pWp)
      const pIntro = mDe30.alloc(0x08) >>> 0
      const pQHolder = mDe30.alloc(0x04) >>> 0
      const pQBuf = mDe30.alloc(0x08) >>> 0
      const pNHolder = mDe30.alloc(0x04) >>> 0
      const pNBuf = mDe30.alloc(0x08) >>> 0
      mDe30.setU32(pQHolder, pQBuf)
      mDe30.setU32(pNHolder, pNBuf)
      mDe30.setU32(pIntro, pQHolder)
      mDe30.setU32((pIntro + 0x04) >>> 0, pNHolder)
      mDe30.setU32((pPlayerDataDe30 + 0x60 + d * 4) >>> 0, pIntro)
    }
    const de30ChunkLens: number[] = []
    CLIENTS_SaveAndDrainAllSinglePlayerClients_6FC4DE30_113c(mDe30, pGameDe30, {
      d2netSendPacket: (q, _cid, pBuf, len) => {
        expect(q).toBe(0)
        expect(mDe30.u8(pBuf)).toBe(0xb3)
        de30ChunkLens.push(mDe30.u8((pBuf + 1) >>> 0))
        return len
      },
    })
    expect(de30ChunkLens.length).toBeGreaterThan(0)
    expect(mDe30.u32((pClientDe30 + 0x17c) >>> 0)).toBe(0)
  })

  it('[#2141 SRV-S1-0x6FC4DC70-01] disconnects 32-bit keyed game via D2Net.#10015/#10021, sends 0xB3/0xB0/0x05/0x06, and calls D2Net.#10000', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    const sink = new D2NetPacketSink113c({ netMode: D2NET_MODE_LOCAL_113C })
    sink.registerClient(88, '127.0.0.1', 0)
    registerD2NetSink113c(m, sink)

    const pTable = allocGameHashTable(m)
    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    const pLock = m.alloc(0x18) >>> 0
    m.setU32((pGame + 0x18) >>> 0, pLock)
    m.setU8((pGame + 0x6a) >>> 0, 1)

    const key32 = 0x00050009
    registerGameInHashTable(m, pTable, key32, pGame)
    d2netSetClientGameTag113c(m, 88, key32)

    const pClient = m.alloc(0x500) >>> 0
    const pSaveBuf = m.alloc(16) >>> 0
    m.setU32(pClient, 88)
    m.setU32((pClient + 0x04) >>> 0, 4)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)
    m.setU8((pClient + 0x3d4) >>> 0, 0x10)
    m.setU32((pClient + 0x17c) >>> 0, pSaveBuf)
    m.setU32((pClient + 0x180) >>> 0, 16)
    writeAscii(m, (pClient + 0x0d) >>> 0, 'PaladinOne')
    writeAscii(m, (pClient + 0x1d) >>> 0, 'RealmAcct')
    m.setU32((pGame + 0x88) >>> 0, pClient)

    CLIENTS_DisconnectAndSaveClientById_6FC4DC70_113c(m, 88, 0)

    const emitted = sink.drainClient(88)
    expect(emitted.some((p) => p.queue === 0 && p.bytes[0] === 0xb3)).toBe(true)
    expect(emitted.some((p) => p.queue === 0 && p.bytes.length === 1 && p.bytes[0] === 0xb0)).toBe(true)
    const q1Bytes = emitted.filter((p) => p.queue === 1).flatMap((p) => Array.from(p.bytes))
    expect(q1Bytes).toEqual([0x05, 0x06])
    expect(m.u32(pLock)).toBe(0)
    expect(sink.hasClient(88)).toBe(false)
  })

  it('[#2143 SRV-S1-0x6FC74000-01] dispatches realm save callbacks via 0x6FC74320 using both registry and forwarded hooks', () => {
    const snapWorld = bootFromSnapshot113c(loadSnapshotFile113c(snapshotPath113c('a1-town-walk', 2)))
    const m = snapWorld.m
    const pGame = snapWorld.pGame
    m.setU8((pGame + 0x6a) >>> 0, 0) // realm gameType
    let pPlayer = 0
    for (let i = 0; i < 128; i++) {
      const p = m.u32((pGame + 0x1120 + i * 4) >>> 0) >>> 0
      if (p !== 0) {
        pPlayer = p
        break
      }
    }
    expect(pPlayer).not.toBe(0)
    const pPlayerData = m.u32((pPlayer + 0x14) >>> 0) >>> 0
    const pClient = m.u32((pPlayerData + 0x9c) >>> 0) >>> 0
    expect(pClient).not.toBe(0)

    m.setU32(0x6fd2d8bc, 1)
    const ppDt = m.u32(0x6fd1829c) >>> 0
    const pDt = ppDt !== 0 ? (m.u32(ppDt) >>> 0) : 0
    if (pDt !== 0) {
      m.setU8((pDt + 0xba8) >>> 0, 1)
    }
    for (let d = 0; d < 3; d++) {
      const pWp = m.alloc(0x10) >>> 0
      m.setU16(pWp, 0x0102)
      m.setU32((pPlayerData + 0x1c + d * 4) >>> 0, pWp)
      const pIntro = m.alloc(0x08) >>> 0
      const pQHolder = m.alloc(0x04) >>> 0
      const pQBuf = m.alloc(0x08) >>> 0
      const pNHolder = m.alloc(0x04) >>> 0
      const pNBuf = m.alloc(0x08) >>> 0
      m.setU32(pQHolder, pQBuf)
      m.setU32(pNHolder, pNBuf)
      m.setU32(pIntro, pQHolder)
      m.setU32((pIntro + 0x04) >>> 0, pNHolder)
      m.setU32((pPlayerData + 0x60 + d * 4) >>> 0, pIntro)
    }
    m.setU32((pClient + 0x18c) >>> 0, 0x12345678)
    const pCbTbl = m.alloc(0x40) >>> 0
    m.setU32((pCbTbl + 0x0c) >>> 0, 0x6f00000c)
    m.setU32((pCbTbl + 0x38) >>> 0, 0x6f000038)
    m.setU32(0x6fd31c3c, pCbTbl)

    let commitCalls = 0
    let unchangedCalls = 0
    registerRealmKernelCallbacks113c(m, pGame, {
      onSavePlayerData0C: () => {
        commitCalls++
      },
      onSaveUnchanged38: () => {
        unchangedCalls++
      },
    })

    // First save commits via registered realm callback
    const r1 = PLAYERSAVE_SavePlayerCharacter_6FC74320_113c(m, pGame, pPlayer, (pClient + 0x0d) >>> 0, 0)
    expect(r1).toBe(1)
    expect(commitCalls).toBe(1)

    // Second identical save invokes onSaveUnchanged38 via forwarded explicit hook
    let hookUnchanged = 0
    const r2 = PLAYERSAVE_SavePlayerCharacter_6FC74320_113c(
      m,
      pGame,
      pPlayer,
      (pClient + 0x0d) >>> 0,
      0,
      {
        onSaveUnchanged38: () => {
          hookUnchanged++
        },
      },
    )
    expect(r2).toBe(0)
    expect(hookUnchanged).toBe(1)
    expect(unchangedCalls).toBe(0)
  })

  it('[#2141 SRV-S1-0x6FCD2560-01] allocates D2ArenaStrc via 0x6FCD2560 with dwAltStartTown=0 and exact ladder/difficulty flags', () => {
    // 1. SP Ladder + Nightmare: 0x6FCD2560 called, [pArena+0x00] === 0, ladder bit 0x200000 preserved, SP difficulty bits stay 0
    beginVaTrace113c()
    const spBridge = new D2gsKernelBridge113c({
      act: 0,
      areaId: 1,
      difficulty: 1,
      expansion: true,
      hardcore: true,
      ladder: true,
      initSeed: 0x12345678,
    })
    const traceSp = endVaTrace113c()
    expect(traceSp.has('D2Game:0x6FCD2560')).toBe(true)
    const spArena = spBridge.m.u32((spBridge.pGame + 0x1d28) >>> 0) >>> 0
    expect(spArena).not.toBe(0)
    expect(spBridge.m.u32(spArena)).toBe(0)
    expect(spBridge.m.u32((spArena + 0x08) >>> 0)).toBe(0x00300804)
    expect(spBridge.m.u8((spArena + 0x0c) >>> 0)).toBe(0)

    // 2. SP non-ladder Hell: matches Wine 1.13c SP S2C 0x01 flags 0x00100004
    const spHell = new D2gsKernelBridge113c({
      act: 0,
      areaId: 1,
      difficulty: 2,
      expansion: true,
      hardcore: false,
      ladder: false,
      initSeed: 0x12345678,
    })
    const hellArena = spHell.m.u32((spHell.pGame + 0x1d28) >>> 0) >>> 0
    expect(spHell.m.u32(hellArena)).toBe(0)
    expect(spHell.m.u32((hellArena + 0x08) >>> 0)).toBe(0x00100004)

    // 3. Realm Ladder + Hell: includes ((difficulty & 7) << 12) = 0x2000 and ladder 0x200000
    const realmBridge = new D2gsKernelBridge113c({
      act: 0,
      areaId: 1,
      difficulty: 2,
      expansion: true,
      hardcore: false,
      ladder: true,
      initSeed: 0x12345678,
      realmHost: {
        findPlayerToken: () => ({ accountName: 'Acct', playerData: 1 }),
        getDatabaseCharacter: () => {},
        enterGame: () => {},
        leaveGame: () => {},
      },
    })
    const realmArena = realmBridge.m.u32((realmBridge.pGame + 0x1d28) >>> 0) >>> 0
    expect(realmBridge.m.u32(realmArena)).toBe(0)
    expect(realmBridge.m.u32((realmArena + 0x08) >>> 0)).toBe(0x00302004)
  })

  it('[#2143 SRV-S1-0x6FD0FED0-01] allocates pGame+0x10F8 player bucket head in SUNIT_AllocUnitData113c (living only) and non-full-DRLG bridge', () => {
    const m = new SparseMemory113c()
    initMinimalD2GameGlobals(m)
    const pGame = GAME_AllocGameStrc113c(m) >>> 0

    // Living player (nMode = 1 != 0x11) gets bucket slot 0
    const pLiving = SUNIT_AllocUnitData113c(m, 0, 0, 10, 10, pGame, 0, 0, 1, 0) >>> 0
    expect(pLiving).not.toBe(0)
    expect(m.u32((pLiving + 0xd0) >>> 0)).toBe(0)
    const pBucket0 = m.u32((pGame + 0x10f8) >>> 0) >>> 0
    expect(pBucket0).not.toBe(0)
    expect(m.u32(pBucket0)).toBe(pLiving)

    // Dead player (nMode = 0x11) must NOT allocate a bucket head (stays 0x0B)
    const pDead = SUNIT_AllocUnitData113c(m, 0, 0, 10, 10, pGame, 0, 0, 0x11, 0) >>> 0
    expect(pDead).not.toBe(0)
    expect(m.u32((pDead + 0xd0) >>> 0)).toBe(0x0b)
    expect(m.u32((pGame + 0x10fc) >>> 0)).toBe(0)

    // Non-full-DRLG bridge session also allocates player target bucket head
    const bridge = new D2gsKernelBridge113c({ act: 0, areaId: 1, difficulty: 0, expansion: true })
    const handle = bridge.registerHeadlessClient(1, {
      defaultCharName: 'NoDrlgHero',
      defaultCharClass: 0,
      wireFormat: 'uncompressed',
    })
    bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
    bridge.stepFrame()
    const pPlr = handle.getPlayerPtr()
    expect(pPlr).not.toBe(0)
    const grp = bridge.m.u32((pPlr + 0xd0) >>> 0)
    expect(grp).toBeLessThan(8)
    expect(bridge.m.u32((bridge.pGame + 0x10f8 + grp * 4) >>> 0)).not.toBe(0)
  })

  it('[#2142 SRV-S1-0x6FCAD990-01] routes MONMODE_KNOCKBACK (animMode 13) S2C 0x68 directly to 0x6FCAD990 and fixes 0x6FCADC30 static coords', () => {
    const m = new SparseMemory113c()
    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    const pClient = m.alloc(0x500) >>> 0
    m.setU32(pClient, 1)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)

    const pRoom = m.alloc(0x80) >>> 0
    const ppClients = m.alloc(8) >>> 0
    m.setU32(ppClients, pClient)
    m.setU32((pRoom + 0x48) >>> 0, ppClients)
    m.setU32((pRoom + 0x78) >>> 0, 1)

    const pMon = m.alloc(0x100) >>> 0
    const pMonData = m.alloc(0x80) >>> 0
    const pAiCtrl = m.alloc(0x40) >>> 0
    m.setU32(pMon, 1) // UNIT_MONSTER
    m.setU32((pMon + 0x04) >>> 0, 1)
    m.setU32((pMon + 0x0c) >>> 0, 0x222)
    m.setU32((pMon + 0x10) >>> 0, 13) // MONMODE_KNOCKBACK
    m.setU32((pMon + 0x14) >>> 0, pMonData)
    m.setU32((pMon + 0x80) >>> 0, pGame)
    m.setU32((pMonData + 0x18) >>> 0, pAiCtrl)
    m.setU32((pAiCtrl + 0x10) >>> 0, 50) // extraVel that 0x6FCAD990 must NOT add
    m.setU8((pMon + 0xb0) >>> 0, 0)
    SUNIT_InsertServerUnit113c(m, pGame, pMon)

    const pTarget = m.alloc(0x100) >>> 0
    m.setU32(pTarget, 0)
    m.setU32((pTarget + 0x0c) >>> 0, 0x77)
    allocSimpleDynamicPath(m, pTarget, pRoom, 105, 120)
    SUNIT_InsertServerUnit113c(m, pGame, pTarget)

    const pPath = allocSimpleDynamicPath(m, pMon, pRoom, 100, 120)
    PATH_SetTargetUnit113c(m, pPath, pTarget)
    m.set(pPath, D2DynamicPathStrc.dwPathType, 5) // 0x6FCAD990 preserves 5; 0x6FCADC30 remaps 5 -> 2
    m.set(pPath, D2DynamicPathStrc.nDirection, 0) // bDir = 0
    PATH_SetDistance113c(m, pPath, 4)
    PATH_SetNewDistance113c(m, pPath, 19) // maxDist = 19 (must NOT overwrite bDir=0)
    const pStatEx = STATLIST_CreateEx113c(m, 0, 0, 0, pMon) >>> 0
    m.setU32((pMon + 0x5c) >>> 0, pStatEx)
    STATLIST_SetUnitStat113c(m, pMon, 6, 0, 0) // curHp = 0 -> lifeByte = 0
    STATLIST_SetUnitStat113c(m, pMon, 7, 100 << 8, 0) // maxHp = 100 -> lifeByte = 0 (not 0x80)
    STATLIST_SetUnitStat113c(m, pMon, 0x43, 25, 0)

    const world = getOrHydrateSliceWorld113c(m, pGame)
    world.monsterById.set(0x222, pMon)
    const callees = buildClientRoomSyncCallees113c(world, pClient, pTarget)

    // 1. Live MONMODE_KNOCKBACK (animMode 13) through 0x6FD135C0: row[0]==0 clears pTarget -> S2C 0x67 via 0x6FCAD860
    //    even when bDir==0 && u8[pUnit+0xb0]==0 && [pAiCtrl+0x10]!=0 (old heuristic wrongly routed to 0x6FCADB20).
    beginVaTrace113c()
    D2GAME_MONSTER_SendMonsterMovementSync113c(m, pMon, 0, pClient, callees)
    const trace67 = endVaTrace113c()
    expect(trace67.has('D2Game:0x6FCAD860')).toBe(true)
    const pkts67 = drainClientS2CPackets113c(m, pClient)
    expect(pkts67.length).toBe(1)
    const raw67 = Buffer.from(pkts67[0]!, 'hex')
    expect(raw67.length).toBe(0x10)
    expect(raw67[0]).toBe(0x67)
    expect(raw67.readInt16LE(0x0d)).toBe(25) // stat 0x43 only (NOT 25 + 50 from pAiCtrl+0x10)
    expect(raw67[0x0f]).toBe(0) // raw bDir=0 (NOT maxDist=19)

    // 2. Ex mode-13 op=0x68 dispatch (0x6FD138D9..0x6FD138F9) routes directly to 0x6FCAD990
    beginVaTrace113c()
    callees.onMonsterMovementPacket!(m, pClient, 0x68, 0x222, 20, 0, 0x77, 4, 0, 0, true)
    const trace68 = endVaTrace113c()
    expect(trace68.has('D2Game:0x6FCAD990')).toBe(true)

    const pkts = drainClientS2CPackets113c(m, pClient)
    expect(pkts.length).toBe(1)
    const raw = Buffer.from(pkts[0]!, 'hex')
    expect(raw.length).toBe(0x15)
    expect(raw[0]).toBe(0x68)
    expect(raw[0x11]).toBe(5) // pathType 5 preserved (not remapped to 2)
    expect(raw.readInt16LE(0x12)).toBe(25) // stat 0x43 only (NOT 25 + 50 from pAiCtrl+0x10)
    expect(raw[0x14]).toBe(0) // raw bDir=0 (NOT maxDist=19)

    // 3. Missing monster in 0x6FCAD990 returns early without queuing a zeroed 21B packet
    callees.onMonsterMovementPacket!(m, pClient, 0x68, 0x9999, 20, 0, 0x77, 4, 0, 0, true)
    expect(drainClientS2CPackets113c(m, pClient)).toEqual([])

    // Verify 0x6FCADC30 static-path coordinate reads u32(pPath+0x0C/+0x10)
    const pObj = m.alloc(0x100) >>> 0
    const pStaticPath = m.alloc(0x200) >>> 0
    m.setU32(pObj, 2) // UNIT_OBJECT
    m.setU32((pObj + 0x0c) >>> 0, 0x333)
    m.setU32((pObj + 0x2c) >>> 0, pStaticPath)
    m.setU32((pStaticPath + 0x0c) >>> 0, 0x0456)
    m.setU32((pStaticPath + 0x10) >>> 0, 0x0789)
    m.setU32((pGame + 0x1320 + ((0x333 & 0x7f) << 2)) >>> 0, pObj)
    S2C_SendPacket0F_UnitWalkToTarget113c(m, pClient, 0x333, 0x68, 1, 0, 0x77, 0)
    const pktsStatic = drainClientS2CPackets113c(m, pClient)
    const rawStatic = Buffer.from(pktsStatic[0]!, 'hex')
    expect(rawStatic.readUInt16LE(6)).toBe(0x0456)
    expect(rawStatic.readUInt16LE(8)).toBe(0x0789)
  })

  it('[#2143 SRV-S1-0x6FC9A540-01] suppresses UNIT_MISSILE (3) in S2C_SendPacket0A_RemoveUnit113c while sending monster/item removals', () => {
    const m = new SparseMemory113c()
    const pClient = m.alloc(0x500) >>> 0
    expect(S2C_SendPacket0A_RemoveUnit113c(m, pClient, 3, 0x444)).toBe(0)
    expect(drainClientS2CPackets113c(m, pClient)).toEqual([])

    expect(S2C_SendPacket0A_RemoveUnit113c(m, pClient, 4, 0x555)).toBe(6)
    expect(drainClientS2CPackets113c(m, pClient)).toEqual(['0a0455050000'])
  })

  it('[#2143 SRV-S1-0x6FCAC230-01] validates path target (0x6FD007A0), routes S2C 0x10 through 0x6FCAC230, and uses full 20-entry 0x6FD22CE0 table', () => {
    const m = new SparseMemory113c()
    const pGame = GAME_AllocGameStrc113c(m) >>> 0
    const pRoom = m.alloc(0x80) >>> 0
    const pClient = m.alloc(0x500) >>> 0
    m.setU32(pClient, 10)
    m.setU32((pClient + 0x1a8) >>> 0, pGame)
    const ppClients = m.alloc(8) >>> 0
    m.setU32(ppClients, pClient)
    m.setU32((pRoom + 0x48) >>> 0, ppClients)
    m.setU32((pRoom + 0x78) >>> 0, 1)

    const pPlayer = m.alloc(0x100) >>> 0
    m.setU32(pPlayer, 0)
    m.setU32((pPlayer + 0x0c) >>> 0, 0x11)
    SUNIT_InsertServerUnit113c(m, pGame, pPlayer)
    const pPath = allocSimpleDynamicPath(m, pPlayer, pRoom, 40, 50)

    // 1. Valid ground item target (mode 3 = on ground) in observed room -> emits S2C 0x10 via 0x6FCAC230
    const pItem = m.alloc(0x100) >>> 0
    m.setU32(pItem, 4) // UNIT_ITEM
    m.setU32((pItem + 0x0c) >>> 0, 0x99)
    m.setU32((pItem + 0x10) >>> 0, 3) // ITEMMODE_ONGROUND
    const pItemPath = m.alloc(0x20) >>> 0
    m.setU32((pItem + 0x2c) >>> 0, pItemPath)
    UNITS_SetRoom113c(m, pItem, pRoom)
    SUNIT_InsertServerUnit113c(m, pGame, pItem)
    PATH_SetTargetUnit113c(m, pPath, pItem)

    beginVaTrace113c()
    expect(SPLAYER_BroadcastUnitMovementToClient113c(m, pGame, pPlayer, pClient, 3)).toBe(1)
    const trace10 = endVaTrace113c()
    expect(trace10.has('D2Game:0x6FD007A0')).toBe(true)
    expect(trace10.has('D2Game:0x6FCAC230')).toBe(true)
    const pkts10 = drainClientS2CPackets113c(m, pClient)
    expect(pkts10.length).toBe(1)
    const buf10 = Buffer.from(pkts10[0]!, 'hex')
    expect(buf10.length).toBe(16)
    expect(buf10[0]).toBe(0x10)
    expect(buf10[6]).toBe(0x18)
    expect(buf10[7]).toBe(4)
    expect(buf10.readUInt32LE(8)).toBe(0x99)

    // 2. Equipping item (mode 1) causes 0x6FD007A0 to clear path target -> falls back to S2C 0x0F (not stale 0x10)
    m.setU32((pItem + 0x10) >>> 0, 1) // ITEMMODE_EQUIP
    expect(SPLAYER_BroadcastUnitMovementToClient113c(m, pGame, pPlayer, pClient, 9)).toBe(1)
    const pkts0F = drainClientS2CPackets113c(m, pClient)
    expect(pkts0F.length).toBe(1)
    const buf0F = Buffer.from(pkts0F[0]!, 'hex')
    expect(buf0F.length).toBe(16)
    expect(buf0F[0]).toBe(0x0f)
    // Mode 9 col1 (+4) in full 20-entry 0x6FD22CE0 table is 0x12
    expect(buf0F[6]).toBe(0x12)
  })
})
