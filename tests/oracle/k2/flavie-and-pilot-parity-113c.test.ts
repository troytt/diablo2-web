import { describe, expect, it } from 'vitest'
import {
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_CreateEx113c,
} from '../../../src/server/common/statlist.ts'
import { SEED_RollLimitedRandomNumber113c } from '../../../src/server/game/combat-a1c-113c.ts'
import { dispatchUnlinkedCurseRemoveProc113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  AI_FindTargetScanRoomCallback113c,
  AI_Stall113c,
  MONSTER_StartMode113c,
  registerKernelMonsterAiBridge113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { MONUMOD_UnlinkMinionAndStopSkill_6FC43730_113c } from '../../../src/server/game/k2-w4b1-113c.ts'
import { MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c } from '../../../src/server/game/k2-w5b3-113c.ts'
import {
  MONAI_BarricadeTauntAndAttackThink_6FCC80C0_113c,
  MONAI_PutridDefilerImpregnateThink_6FCA5500_113c,
  MONAI_StationaryMeleeWithin25ThinkA_6FCC8270_113c,
  MONAI_StationaryMeleeWithin25ThinkB_6FCC8350_113c,
} from '../../../src/server/game/k2-w6b2-113c.ts'
import { AI_Thinker_Izual_6FC9EA10_113c } from '../../../src/server/game/k2-w7b2-113c.ts'
import { AI_GreaterMummyThink_6FCA8380_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import {
  buildActRoomsCallees113c,
  dispatchKernelCustomStatListRemoveProc113c,
  type FallenSliceWorld113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2DynamicPathStrc,
  D2RoomCollisionGridStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { hydrateD2GameMonsterTablesIntoMemory113c } from '../../../src/server/tables/monster-datatbls-113c.ts'
import { seedRoll } from '../../../src/server/prng.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const D2GAME_IAT_SGPT_DATATABLES = 0x6fd1829c
const D2GAME_IAT_GDW_BITMASKS = 0x6fd18be0
const D2COMMON_SGPT_DATATABLES = 0x6fde9e1c
const MON_MODE_CHANGE_SCRATCH_VA = 0x6fc1dc80

interface TestFixture {
  m: SparseMemory113c
  pGame: number
  pDataTables: number
  pMonStatsTxt: number
  pMonStats2Txt: number
}

function createFixture(monCount = 16): TestFixture {
  const m = new SparseMemory113c()
  const pGame = m.alloc(0x2000) >>> 0
  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32((pGame + 0xa8) >>> 0, 100)

  const pDataTables = m.alloc(0x1000) >>> 0
  const pDataTablesPtr = m.alloc(4) >>> 0
  m.setU32(pDataTablesPtr, pDataTables)
  m.setU32(D2GAME_IAT_SGPT_DATATABLES, pDataTablesPtr)
  m.setU32(D2COMMON_SGPT_DATATABLES, pDataTables)

  const pBitMasks = m.alloc(32 * 4) >>> 0
  for (let i = 0; i < 32; i++) {
    m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
  }
  m.setU32(D2GAME_IAT_GDW_BITMASKS, pBitMasks)

  const pMonStatsTxt = m.alloc(monCount * 0x1a8) >>> 0
  const pMonStats2Txt = m.alloc(monCount * 0x134) >>> 0
  for (let i = 0; i < monCount; i++) {
    m.setU16((pMonStatsTxt + i * 0x1a8 + 0x18) >>> 0, i) // wMonStatsEx = i
  }
  m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
  m.setU32((pDataTables + 0xa80) >>> 0, monCount)
  m.setU32((pDataTables + 0xa90) >>> 0, pMonStats2Txt)
  m.setU32((pDataTables + 0xa98) >>> 0, monCount)
  m.setU32((pDataTables + 0xc4) >>> 0, 200)

  return { m, pGame, pDataTables, pMonStatsTxt, pMonStats2Txt }
}

function allocUnit(
  m: SparseMemory113c,
  pGame: number,
  unitType: number,
  classId: number,
  guid: number,
  x: number,
  y: number,
  mode = 1,
): { pUnit: number; pPath: number; pMonData: number; pAiGen: number; pAiCtrl: number; pSkills: number } {
  const pUnit = m.alloc(0x100) >>> 0
  const pPath = m.alloc(0x200) >>> 0
  const pMonData = m.alloc(0x80) >>> 0
  const pAiGen = m.alloc(0x40) >>> 0
  const pAiCtrl = m.alloc(0x40) >>> 0
  const pSkills = m.alloc(0x20) >>> 0

  m.setU32((pUnit + 0x00) >>> 0, unitType >>> 0)
  m.setU32((pUnit + 0x04) >>> 0, classId >>> 0)
  m.setU32((pUnit + 0x0c) >>> 0, guid >>> 0)
  m.setU32((pUnit + 0x10) >>> 0, mode >>> 0)
  m.setU32((pUnit + 0x14) >>> 0, pMonData)
  m.setU32((pUnit + 0x20) >>> 0, 0x12345678)
  m.setU32((pUnit + 0x24) >>> 0, 0x29a)
  m.setU32((pUnit + 0x2c) >>> 0, pPath)
  m.setU32((pUnit + 0x80) >>> 0, pGame)
  m.setU32((pUnit + 0xa8) >>> 0, pSkills)
  m.setU32((pUnit + 0xd0) >>> 0, 0x0b)

  m.setU32((pMonData + 0x28) >>> 0, pAiGen)
  m.setU32((pMonData + 0x2c) >>> 0, pAiCtrl)

  m.set(pPath, D2DynamicPathStrc.wPosX, x)
  m.set(pPath, D2DynamicPathStrc.wPosY, y)
  m.set(pPath, D2DynamicPathStrc.pUnit, pUnit)

  const tableOff = unitType === 0 ? 0x1120 : unitType === 1 ? 0x1320 : 0
  if (tableOff !== 0) {
    const slot = (pGame + tableOff + ((guid & 0x7f) << 2)) >>> 0
    const prev = m.u32(slot) >>> 0
    m.setU32((pUnit + 0xe4) >>> 0, prev)
    m.setU32(slot, pUnit)
  }

  return { pUnit, pPath, pMonData, pAiGen, pAiCtrl, pSkills }
}

function createMinimalSliceWorld(m: SparseMemory113c, pGame: number): MonsterSliceWorldLike113c {
  return {
    m,
    pGame,
    monsterById: new Map(),
    playerById: new Map(),
    pathUnitByPtr: new Map(),
    roomByPtr: new Map(),
    minionIdsByLeaderId: new Map(),
  }
}

describe('1.13c D2Game.dll parity regressions (Flavie canary, callees, and P0/P1 fixes)', () => {
  describe('Group A: bPathType (+0x15) and bClearUsedSkill=1 forwarded to MONSTER_StartMode (0x6FC95E10)', () => {
    for (const [label, fn] of [
      ['0x6FCC80C0 (Flavie guard AI)', MONAI_BarricadeTauntAndAttackThink_6FCC80C0_113c],
      ['0x6FCC8270 (Rogue guard special AI)', MONAI_StationaryMeleeWithin25ThinkA_6FCC8270_113c],
      ['0x6FCC8350 (TownRogue AI mirror)', MONAI_StationaryMeleeWithin25ThinkB_6FCC8350_113c],
    ] as const) {
      it(`${label}: passes bPathType=0x64/0x65 from MonStats2+0x104 bit 4 and updates path stats`, () => {
        for (const [moveBit, expectedPathType, expectedDwPathType] of [
          [0x00, 0x64, 0x00],
          [0x10, 0x65, 0x0d],
        ] as const) {
          const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
          m.setU8((pMonStats2Txt + 1 * 0x134 + 0x104) >>> 0, moveBit)
          const mon = allocUnit(m, pGame, 1, 1, 10, 100, 100, 1)
          const foe = allocUnit(m, pGame, 0, 0, 20, 105, 100, 1)
          // Switch-AI target state=1 (player hash table +0x1120), dist=5 < 0x19
          m.setU32((mon.pMonData + 0x34) >>> 0, 20)
          m.setU32((mon.pMonData + 0x38) >>> 0, 1)

          const pAiParam = m.alloc(0x30) >>> 0
          m.setU32(pAiParam, mon.pAiCtrl)
          m.setU32((pAiParam + 0x1c) >>> 0, (pMonStatsTxt + 1 * 0x1a8) >>> 0)

          // Verify non-hydrated Memory113c path runs 0x6FC94F90 path-stat tracking & 0x65 -> 0x0D
          fn(m, pGame, mon.pUnit, pAiParam)
          expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(4)
          expect(m.get(mon.pPath, D2DynamicPathStrc.dwPathType)).toBe(expectedDwPathType)
          if (expectedPathType === 0x64) {
            expect(m.u32((pGame + 0x1d70) >>> 0)).toBe(1)
            expect(m.u32((pGame + 0x1db4) >>> 0)).toBe(0)
          } else {
            expect(m.u32((pGame + 0x1d74) >>> 0)).toBe(1)
            expect(m.u32((pGame + 0x1db4) >>> 0)).toBe(1)
          }
          expect(m.get(mon.pPath, D2DynamicPathStrc.pTargetUnit)).toBe(foe.pUnit)

          // Also verify exact bridge arguments (pathTypeArg, bClearUsedSkill=1)
          const captured: Array<{ mode: number; pathType: number | undefined; clearSkill: number | undefined }> = []
          registerKernelMonsterAiBridge113c(m, {
            startMode: (_u, mode, _t, _x, _y, pathTypeArg, bClearUsedSkill) => {
              captured.push({ mode, pathType: pathTypeArg, clearSkill: bClearUsedSkill })
              return 1
            },
            stall: () => {},
            idleWander: () => 0,
          })
          fn(m, pGame, mon.pUnit, pAiParam)
          expect(captured).toEqual([{ mode: 4, pathType: expectedPathType, clearSkill: 1 }])
        }
      })
    }

    it('0x6FCA5500, 0x6FC9EA10, and 0x6FCA8380 (modes 4 & 5): pass live bPathType and bClearUsedSkill=1', () => {
      // 0x6FCA5500 (mode 4, bit 4)
      {
        const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
        const pStats = (pMonStatsTxt + 2 * 0x1a8) >>> 0
        m.setU16((pStats + 0x170) >>> 0, 0xffff)
        m.setU16((pStats + 0x172) >>> 0, 0xffff)
        m.setU16((pStats + 0x56) >>> 0, 100) // aip1 = 100%
        m.setU8((pMonStats2Txt + 2 * 0x134 + 0x104) >>> 0, 0x10)
        const mon = allocUnit(m, pGame, 1, 2, 11, 50, 50, 1)
        const pParam = m.alloc(0x30) >>> 0
        m.setU32(pParam, mon.pAiCtrl)
        m.setU32((pParam + 0x1c) >>> 0, pStats)
        const calls: Array<[number, number | undefined, number | undefined]> = []
        registerKernelMonsterAiBridge113c(m, {
          startMode: (_u, mode, _t, _x, _y, pt, clr) => {
            calls.push([mode, pt, clr])
            return 1
          },
          stall: () => {},
          idleWander: () => 0,
        })
        MONAI_PutridDefilerImpregnateThink_6FCA5500_113c(m, pGame, mon.pUnit, pParam)
        expect(calls).toEqual([[4, 0x65, 1]])
      }

      // 0x6FC9EA10 (mode 4, bit 4)
      {
        const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
        const pStats = (pMonStatsTxt + 3 * 0x1a8) >>> 0
        m.setU16((pStats + 0x56) >>> 0, 100)
        m.setU16((pStats + 0x170) >>> 0, 0xffff)
        m.setU16((pStats + 0x172) >>> 0, 0xffff)
        m.setU8((pMonStats2Txt + 3 * 0x134 + 0x104) >>> 0, 0x10)
        const mon = allocUnit(m, pGame, 1, 3, 12, 50, 50, 1)
        const foe = allocUnit(m, pGame, 0, 0, 22, 51, 50, 1)
        const pParam = m.alloc(0x30) >>> 0
        m.setU32(pParam, mon.pAiCtrl)
        m.setU32((pParam + 0x08) >>> 0, foe.pUnit)
        m.setU32((pParam + 0x18) >>> 0, 1)
        m.setU32((pParam + 0x1c) >>> 0, pStats)
        const calls: Array<[number, number | undefined, number | undefined]> = []
        registerKernelMonsterAiBridge113c(m, {
          startMode: (_u, mode, _t, _x, _y, pt, clr) => {
            calls.push([mode, pt, clr])
            return 1
          },
          stall: () => {},
          idleWander: () => 0,
        })
        AI_Thinker_Izual_6FC9EA10_113c(m, pGame, mon.pUnit, pParam)
        expect(calls).toEqual([[4, 0x65, 1]])
      }

      // 0x6FCA8380 (mode 4 bit 4 and mode 5 bit 5)
      {
        const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
        const pStats = (pMonStatsTxt + 4 * 0x1a8) >>> 0
        m.setU16((pStats + 0x56) >>> 0, 100)
        // Only bit 5 set -> mode 4 gets 0x64, mode 5 gets 0x65
        m.setU8((pMonStats2Txt + 4 * 0x134 + 0x104) >>> 0, 0x20)
        const mon = allocUnit(m, pGame, 1, 4, 13, 50, 50, 1)
        const foe = allocUnit(m, pGame, 0, 0, 23, 52, 50, 1)
        const pParam = m.alloc(0x30) >>> 0
        m.setU32((pParam + 0x08) >>> 0, foe.pUnit)
        m.setU32((pParam + 0x14) >>> 0, 2)
        m.setU32((pParam + 0x18) >>> 0, 1) // bInCombat=1 -> mode 4
        m.setU32((pParam + 0x1c) >>> 0, pStats)
        const calls: Array<[number, number | undefined, number | undefined]> = []
        registerKernelMonsterAiBridge113c(m, {
          startMode: (_u, mode, _t, _x, _y, pt, clr) => {
            calls.push([mode, pt, clr])
            return 1
          },
          stall: () => {},
          idleWander: () => 0,
        })
        AI_GreaterMummyThink_6FCA8380_113c(m, pGame, mon.pUnit, pParam)
        m.setU32((pParam + 0x18) >>> 0, 0) // bInCombat=0, dist<5 -> mode 5
        AI_GreaterMummyThink_6FCA8380_113c(m, pGame, mon.pUnit, pParam)
        expect(calls).toEqual([
          [4, 0x64, 1],
          [5, 0x65, 1],
        ])
      }
    })
  })

  describe('Group B: Flavie depth-1 callees', () => {
    it('0x6FCD1BC0: ignores pUnit+0x94, invokes 7-arg 0x6FCD1820 (switch-AI + Confuse PRNG) and 0x6FCD0A20 dist', () => {
      const { m, pGame } = createFixture()
      const mon = allocUnit(m, pGame, 1, 1, 1, 100, 100, 1)
      const bogus = allocUnit(m, pGame, 0, 0, 2, 100, 100, 1)
      const switchPlr = allocUnit(m, pGame, 0, 0, 77, 106, 100, 1)
      const pCanMelee = m.alloc(4) >>> 0
      const pOutDist = m.alloc(4) >>> 0

      // pUnit+0x94 is dwSourceUnitType, NOT a unit pointer — must be ignored when pMonData+0x38 == 0
      m.setU32((mon.pUnit + 0x94) >>> 0, bogus.pUnit)
      m.setU32((mon.pMonData + 0x38) >>> 0, 0)
      expect(MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c(m, mon.pUnit, pGame, pCanMelee, pOutDist)).toBe(0)
      expect(m.u32(pOutDist)).toBe(0x7fffffff)

      // Switch-AI state=1 (Taunt/player hash +0x1120) must resolve switchPlr and trace 0x6FCD0A20
      m.setU32((mon.pMonData + 0x34) >>> 0, 77)
      m.setU32((mon.pMonData + 0x38) >>> 0, 1)
      beginVaTrace113c()
      const found = MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c(m, mon.pUnit, pGame, pCanMelee, pOutDist)
      const hits = endVaTrace113c()
      expect(found).toBe(switchPlr.pUnit)
      expect(hits.has('D2Game:0x6FCD1820')).toBe(true)
      expect(hits.has('D2Game:0x6FCD0A20')).toBe(true)
      expect(m.u32(pOutDist) | 0).toBeLessThanOrEqual(6)

      // Switch-AI state=3 (Confuse) must step pUnit->tSeed via 0x6FCD1820 coin flip
      const loBefore = m.u32((mon.pUnit + 0x20) >>> 0)
      const hiBefore = m.u32((mon.pUnit + 0x24) >>> 0)
      m.setU32((mon.pMonData + 0x38) >>> 0, 3)
      MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c(m, mon.pUnit, pGame, pCanMelee, pOutDist)
      const seedChanged =
        m.u32((mon.pUnit + 0x20) >>> 0) !== loBefore || m.u32((mon.pUnit + 0x24) >>> 0) !== hiBefore
      expect(seedChanged).toBe(true)
    })

    it('0x6FCD1820: gates 0x04 LOS check (D2Common:0x6FD814A0) on arg3 [esp+0x44] (bMode6), NOT arg2 [esp+0x40]', () => {
      const { m, pGame } = createFixture()
      const pRoom = m.alloc(0x80) >>> 0
      const pGrid = m.alloc(0x28) >>> 0
      const gridW = 16
      const gridH = 16
      const originX = 96
      const originY = 96
      const pCells = m.alloc(gridW * gridH * 2) >>> 0
      // Put a LOS-blocking wall (mask 0x04) at x=103 across the entire room height
      for (let ry = 0; ry < gridH; ry++) {
        m.setU16((pCells + (ry * gridW + (103 - originX)) * 2) >>> 0, 0x0004)
      }
      m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, originX)
      m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, originY)
      m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, gridW)
      m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, gridH)
      m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)
      m.setU32((pRoom + 0x20) >>> 0, pGrid)
      m.set(pRoom, D2ActiveRoomStrc.nSubtileX, originX)
      m.set(pRoom, D2ActiveRoomStrc.nSubtileY, originY)
      m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, gridW)
      m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, gridH)

      const mon = allocUnit(m, pGame, 1, 1, 11, 100, 104, 1)
      const foe = allocUnit(m, pGame, 0, 0, 88, 106, 104, 1)
      m.set(mon.pPath, D2DynamicPathStrc.pRoom, pRoom)
      m.set(foe.pPath, D2DynamicPathStrc.pRoom, pRoom)

      const ppOut = m.alloc(4) >>> 0
      const pOutDist = m.alloc(4) >>> 0
      const pCanMelee = m.alloc(4) >>> 0

      // (1) bFlag40=1, bMode6=0 -> MUST skip 0x04 LOS check (0x6FCD193E tests [esp+0x44]) and keep target
      m.setU32((mon.pMonData + 0x34) >>> 0, 88)
      m.setU32((mon.pMonData + 0x38) >>> 0, 1)
      beginVaTrace113c()
      const okNoLos = AI_FindTargetScanRoomCallback113c(m, mon.pUnit, pGame, 1, 0, ppOut, pOutDist)
      const hitsNoLos = endVaTrace113c()
      expect(okNoLos).toBe(1)
      expect(m.u32(ppOut)).toBe(foe.pUnit)
      expect(hitsNoLos.has('D2Common:0x6FD814A0')).toBe(false)
      expect(m.u32((mon.pMonData + 0x38) >>> 0)).toBe(1)
      expect(m.u32((mon.pMonData + 0x34) >>> 0)).toBe(88)

      // (2) bFlag40=0, bMode6=1 -> MUST run 0x04 LOS check, reject blocked target, clear +0x34/+0x38
      m.setU32(ppOut, 0)
      beginVaTrace113c()
      const okWithLos = AI_FindTargetScanRoomCallback113c(m, mon.pUnit, pGame, 0, 1, ppOut, pOutDist)
      const hitsWithLos = endVaTrace113c()
      expect(okWithLos).toBe(0)
      expect(hitsWithLos.has('D2Common:0x6FD814A0')).toBe(true)
      expect(m.u32((mon.pMonData + 0x38) >>> 0)).toBe(0)
      expect(m.u32((mon.pMonData + 0x34) >>> 0)).toBe(0)

      // (3) 0x6FCD1BC0 calls 0x6FCD1820(0, 1): blocked LOS rejects & clears switch-AI; clear LOS returns foe
      m.setU32((mon.pMonData + 0x34) >>> 0, 88)
      m.setU32((mon.pMonData + 0x38) >>> 0, 1)
      beginVaTrace113c()
      const blocked = MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c(
        m,
        mon.pUnit,
        pGame,
        pCanMelee,
        pOutDist,
      )
      const hitsBlocked = endVaTrace113c()
      expect(blocked).toBe(0)
      expect(hitsBlocked.has('D2Common:0x6FD814A0')).toBe(true)
      expect(m.u32((mon.pMonData + 0x38) >>> 0)).toBe(0)
      expect(m.u32((mon.pMonData + 0x34) >>> 0)).toBe(0)

      // Clear wall -> 0x6FCD1BC0 resolves foe cleanly
      for (let ry = 0; ry < gridH; ry++) {
        m.setU16((pCells + (ry * gridW + (103 - originX)) * 2) >>> 0, 0x0000)
      }
      m.setU32((mon.pMonData + 0x34) >>> 0, 88)
      m.setU32((mon.pMonData + 0x38) >>> 0, 1)
      expect(
        MONAI_FindTargetOrNearestBlockingObstacle_6FCD1BC0_113c(
          m,
          mon.pUnit,
          pGame,
          pCanMelee,
          pOutDist,
        ),
      ).toBe(foe.pUnit)
    })

    it('0x6FD122C0 (AI_Stall113c on MonsterSliceWorld): preserves pUsedSkill when already Neutral(1), passes pTarget=pMonster when leaving non-Neutral', () => {
      const { m, pGame } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 30, 80, 80, 1)
      const fakeSkill = 0x11223344
      m.setU32((mon.pSkills + 0x10) >>> 0, fakeSkill)

      // Already mode 1 -> must NOT clear pUsedSkill (D2Game:0x6FD122D8 je 0x6FD1232A)
      AI_Stall113c(world, mon.pUnit, 10)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(fakeSkill)

      // Mode 2 (Walk) -> must clear pUsedSkill, transition to mode 1, set pTargetUnit=pMonster, +0x15=0x64
      m.setU32((mon.pUnit + 0x10) >>> 0, 2)
      m.set(mon.pPath, D2DynamicPathStrc.pTargetUnit, 0)
      m.setU8((MON_MODE_CHANGE_SCRATCH_VA + 0x1c) >>> 0, 0xaa)
      AI_Stall113c(world, mon.pUnit, 12)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(1)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.get(mon.pPath, D2DynamicPathStrc.pTargetUnit)).toBe(mon.pUnit)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x15) >>> 0)).toBe(0x64)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x1c) >>> 0)).toBe(0)
    })

    it('0x6FC21180 (SEED_RollLimitedRandomNumber113c): returns 0 without stepping seed when nMax <= 0', () => {
      const m = new SparseMemory113c()
      const pSeed = m.alloc(8) >>> 0
      m.setU32(pSeed, 0xdeadbeef)
      m.setU32((pSeed + 4) >>> 0, 0x0000029a)

      expect(SEED_RollLimitedRandomNumber113c(m, pSeed, 0)).toBe(0)
      expect(m.u32(pSeed)).toBe(0xdeadbeef)
      expect(m.u32((pSeed + 4) >>> 0)).toBe(0x0000029a)

      expect(SEED_RollLimitedRandomNumber113c(m, pSeed, -7)).toBe(0)
      expect(m.u32(pSeed)).toBe(0xdeadbeef)
      expect(m.u32((pSeed + 4) >>> 0)).toBe(0x0000029a)

      const ref = { lo: 0xdeadbeef, hi: 0x0000029a }
      const expected = seedRoll(ref, 17)
      expect(SEED_RollLimitedRandomNumber113c(m, pSeed, 17)).toBe(expected)
      expect(m.u32(pSeed)).toBe(ref.lo)
      expect(m.u32((pSeed + 4) >>> 0)).toBe(ref.hi)
    })

    it('0x6FC95E10 (MONSTER_StartMode113c on MonsterSliceWorld): honors bClearUsedSkill for all modes, writes +0x15/zeroes +0x1C, validates dwUnitType & state 0x36 & GH bit', () => {
      const { m, pGame, pMonStats2Txt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      // Enable A1 (bit 4), BL (bit 6), NU (bit 1); leave GH (bit 3) = 0
      m.setU8((pMonStats2Txt + 1 * 0x134 + 0xf0) >>> 0, (1 << 1) | (1 << 4) | (1 << 6))

      const mon = allocUnit(m, pGame, 1, 1, 40, 60, 60, 1)
      const foe = allocUnit(m, pGame, 0, 0, 41, 61, 60, 1)
      const fakeSkill = 0x55667788

      // (a1) bClearUsedSkill=1 clears pUsedSkill on mode 4 (outside legacy {1,3,6,12,13} whitelist)
      m.setU32((mon.pSkills + 0x10) >>> 0, fakeSkill)
      m.setU8((MON_MODE_CHANGE_SCRATCH_VA + 0x1c) >>> 0, 0x7f)
      MONSTER_StartMode113c(world, mon.pUnit, 4, foe.pUnit, 0, 0, 0x64, 1)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(4)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x15) >>> 0)).toBe(0x64)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x1c) >>> 0)).toBe(0)

      // (a2) bClearUsedSkill=0 preserves pUsedSkill even on mode 1 and mode 6
      m.setU32((mon.pSkills + 0x10) >>> 0, fakeSkill)
      MONSTER_StartMode113c(world, mon.pUnit, 1, foe.pUnit, 0, 0, 0x64, 0)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(fakeSkill)

      m.setU32((mon.pSkills + 0x10) >>> 0, fakeSkill)
      MONSTER_StartMode113c(world, mon.pUnit, 6, foe.pUnit, 0, 0, 0x64, 0)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(6)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(fakeSkill)

      // (c1) mode 3 when MonStats2 lacks GH bit 3 falls back to Neutral(1), never forced to mode 3
      m.setU32((mon.pUnit + 0x10) >>> 0, 4)
      const ghOk = MONSTER_StartMode113c(world, mon.pUnit, 3, foe.pUnit, 0, 0, 0x64, 1)
      expect(ghOk).toBe(false)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(1)

      // (c2) dwUnitType !== 1 returns false immediately
      expect(MONSTER_StartMode113c(world, foe.pUnit, 1, 0, 0, 0, 0x64, 1)).toBe(false)

      // (c3) STATE_uninterruptable (0x36) throws D2CommonAssertError (line 0x753)
      const pListEx = STATLIST_CreateEx113c(m, mon.pUnit, 0, pGame, 0)
      m.set(mon.pUnit, D2UnitStrc.pStatListEx, pListEx)
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x36, 1)
      expect(() => MONSTER_StartMode113c(world, mon.pUnit, 1, 0, 0, 0, 0x64, 1)).toThrow()
    })
  })

  describe('Group C: P0/P1 unreached pilot fixes', () => {
    it('P0 0x6FCB85D0 (Holy Freeze fpRemove): dispatches cleanly in both kernel and unlinked fallback dispatchers', () => {
      const m = new SparseMemory113c()
      hydrateD2GameMonsterTablesIntoMemory113c(m)
      const pBitMasks = m.alloc(32 * 4) >>> 0
      const pInvBitMasks = m.alloc(32 * 4) >>> 0
      for (let i = 0; i < 32; i++) {
        m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
        m.setU32((pInvBitMasks + i * 4) >>> 0, (~(1 << i)) >>> 0)
      }
      m.setU32(0x6fdd90b0, pBitMasks) // D2Common IAT gdwBitMasks
      m.setU32(0x6fdd9078, pInvBitMasks) // D2Common IAT gdwInvBitMasks
      const pGame = m.alloc(0x2000) >>> 0
      EVENT_InitTimerQueue113c(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 50, 100, 100, 1)
      const pListEx = STATLIST_CreateEx113c(m, mon.pUnit, 0, pGame, 0)
      m.set(mon.pUnit, D2UnitStrc.pStatListEx, pListEx)

      // Kernel dispatcher (previously threw unknown fpRemove VA 0x6fcb85d0)
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x2b, 1)
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x6b, 1)
      beginVaTrace113c()
      dispatchKernelCustomStatListRemoveProc113c(m, 0x6fcb85d0, mon.pUnit, 0x2b, 0)
      const kernelHits = endVaTrace113c()
      expect(kernelHits.has('D2Game:0x6FCB85D0')).toBe(true)
      expect(STATES_CheckState113c(m, mon.pUnit, 0x2b)).toBe(0)
      expect(STATES_CheckState113c(m, mon.pUnit, 0x6b)).toBe(0)

      // Unlinked fallback dispatcher
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x2b, 1)
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x6b, 1)
      beginVaTrace113c()
      dispatchUnlinkedCurseRemoveProc113c(m, mon.pUnit, 0x2b, 0x6fcb85d0, 0)
      const fallbackHits = endVaTrace113c()
      expect(fallbackHits.has('D2Game:0x6FCB85D0')).toBe(true)
      expect(STATES_CheckState113c(m, mon.pUnit, 0x2b)).toBe(0)
      expect(STATES_CheckState113c(m, mon.pUnit, 0x6b)).toBe(0)
    })

    it('P1 0x6FC43730 (partydead Bone Wall/Prison unlink): transitions minion to mode 0 (MONMODE_DEATH), not 1', () => {
      const { m, pGame } = createFixture()
      const wallSeg = allocUnit(m, pGame, 1, 1, 60, 100, 100, 1)
      m.setU32((wallSeg.pSkills + 0x10) >>> 0, 0x1234)
      // Also verify exact mode 0 via bridge spy and direct memory transition
      m.setU32((wallSeg.pUnit + 0x2c) >>> 0, 0) // direct pPath==0 path sets dwAnimMode directly
      MONUMOD_UnlinkMinionAndStopSkill_6FC43730_113c(m, wallSeg.pUnit, pGame, 0)
      expect(m.u32((wallSeg.pUnit + 0x10) >>> 0)).toBe(0)
      expect(m.u32((wallSeg.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.u32((wallSeg.pAiGen + 0x28) >>> 0)).toBe(pGame)
      expect(m.u32((wallSeg.pAiGen + 0x2c) >>> 0)).toBe(0xffffffff)
      expect(m.u32((wallSeg.pAiGen + 0x30) >>> 0)).toBe(1)

      const wallSeg2 = allocUnit(m, pGame, 1, 1, 61, 102, 100, 1)
      const modes: Array<[number, number | undefined, number | undefined]> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, mode, _t, _x, _y, pt, clr) => {
          modes.push([mode, pt, clr])
          m.setU32((wallSeg2.pUnit + 0x10) >>> 0, mode >>> 0)
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      MONUMOD_UnlinkMinionAndStopSkill_6FC43730_113c(m, wallSeg2.pUnit, pGame, 0)
      expect(modes).toEqual([[0, 0x64, 1]])
      expect(m.u32((wallSeg2.pUnit + 0x10) >>> 0)).toBe(0)
    })

    it('P1 0x6FC39740 (initAmbientMonster for 270:rogue2): preserves pAiGen->nFunctionId=0 and prepends bucket 8 via 0x6FD0FDB0', () => {
      const { m, pGame } = createFixture()
      const world = createMinimalSliceWorld(m, pGame) as unknown as FallenSliceWorld113c
      const rogue2 = allocUnit(m, pGame, 1, 270, 70, 120, 120, 1)
      m.setU32(rogue2.pAiGen, 0) // general[60] (0x6FC39740), NOT special[8]
      m.setU32((rogue2.pUnit + 0xd0) >>> 0, 0x0b) // unbucketed sentinel required by 0x6FD0FDBD

      const callees = buildActRoomsCallees113c(world)
      beginVaTrace113c()
      callees.initAmbientMonster(m, rogue2.pUnit)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FD0FDB0')).toBe(true)
      expect(m.u32(rogue2.pAiGen)).toBe(0)
      const pBucket8Head = m.u32((pGame + 0x10f8 + 8 * 4) >>> 0) >>> 0
      expect(pBucket8Head).not.toBe(0)
      expect(m.u32(pBucket8Head)).toBe(rogue2.pUnit)
      expect(m.u32((pBucket8Head + 0x04) >>> 0)).toBe(0)
      expect(m.u32((rogue2.pUnit + 0xd0) >>> 0)).toBe(8)
    })
  })
})
