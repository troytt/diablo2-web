import { describe, expect, it } from 'vitest'
import { PATH_GetDirection113c } from '../../../src/server/common/path.ts'
import {
  STATES_ToggleGfxStateFlag113c,
  STATLIST_CreateEx113c,
} from '../../../src/server/common/statlist.ts'
import { SEED_RollLimitedRandomNumber113c } from '../../../src/server/game/combat-a1c-113c.ts'
import {
  AI_ApproachTarget113c,
  AI_IdleWander113c,
  MONSTER_StartMode113c,
  registerKernelMonsterAiBridge113c,
  type MonsterModeChangeExtra113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { AI_ThinkDualAttack95Pct_6FC381A0_113c } from '../../../src/server/game/k2-w3b1-113c.ts'
import {
  AI_ThinkPackIdlePatrol_6FC373D0_113c,
  MONUMOD_UnlinkMinionAndStopSkill_6FC43730_113c,
} from '../../../src/server/game/k2-w4b1-113c.ts'
import { AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c } from '../../../src/server/game/k2-w5b1-113c.ts'
import {
  AI_ThinkCommand14TriggeredSkill_6FC9D670_113c,
  AI_ThinkSpecialAiState3_6FCBCC00_113c,
  AI_ThinkTownRogueGuard_6FC39740_113c,
} from '../../../src/server/game/k2-w6b3-113c.ts'
import { MONSTER_IsContinuousMode113c } from '../../../src/server/game/monster-events.ts'
import { AI_InitMonsterAiThinkFn113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import {
  buildActRoomsCalleesForGame113c,
  stepFallenSliceFrame113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2DynamicPathStrc,
  D2MonStatsTxt,
  D2RoomCollisionGridStrc,
  D2RoomExStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const D2GAME_IAT_SGPT_DATATABLES = 0x6fd1829c
const D2GAME_IAT_GDW_BITMASKS = 0x6fd18be0
const D2COMMON_SGPT_DATATABLES = 0x6fde9e1c
const LEVEL_OFF_DWLEVELNO = 0x1d0

function findSeedLo(pred: (nextLo: number) => boolean): number {
  for (let lo = 1; lo <= 4096; lo++) {
    const prod = BigInt(lo) * 0x6ac690c5n
    const nextLo = Number(prod & 0xffffffffn) >>> 0
    if (pred(nextLo)) return lo
  }
  throw new Error('Failed to find matching LCG seed')
}

interface S2Fixture {
  m: SparseMemory113c
  pGame: number
  pDataTables: number
  pMonStatsTxt: number
  pMonStats2Txt: number
}

function createFixture(
  opts: { monCount?: number; hydrateTables?: boolean; pointIatToD2Common?: boolean } = {},
): S2Fixture {
  const monCount = opts.monCount ?? 300
  const hydrateTables = opts.hydrateTables ?? true
  const pointIatToD2Common = opts.pointIatToD2Common ?? false

  const m = new SparseMemory113c()
  const pGame = m.alloc(0x2000) >>> 0
  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32((pGame + 0xa8) >>> 0, 100)

  let pDataTables = 0
  let pMonStatsTxt = 0
  let pMonStats2Txt = 0

  if (hydrateTables) {
    pDataTables = m.alloc(0x1000) >>> 0
    m.setU32(D2COMMON_SGPT_DATATABLES, pDataTables)
    if (pointIatToD2Common) {
      m.setU32(D2GAME_IAT_SGPT_DATATABLES, D2COMMON_SGPT_DATATABLES)
    } else {
      const pDataTablesPtr = m.alloc(4) >>> 0
      m.setU32(pDataTablesPtr, pDataTables)
      m.setU32(D2GAME_IAT_SGPT_DATATABLES, pDataTablesPtr)
    }

    const pBitMasks = m.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) {
      m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
    }
    m.setU32(D2GAME_IAT_GDW_BITMASKS, pBitMasks)

    pMonStatsTxt = m.alloc(monCount * 0x1a8) >>> 0
    pMonStats2Txt = m.alloc(monCount * 0x134) >>> 0
    for (let i = 0; i < monCount; i++) {
      const rec = (pMonStatsTxt + i * 0x1a8) >>> 0
      m.setU16(rec, i)
      m.setU16((rec + D2MonStatsTxt.wBaseId.off) >>> 0, i)
      m.setU16((rec + 0x18) >>> 0, i)
      m.setU16((rec + 0x32) >>> 0, 6)
      m.setU16((rec + 0x56) >>> 0, 100)
      m.setU8((rec + 0x4f) >>> 0, 15)
      // Default WL (mode 2) continuous move flag
      m.setU8((pMonStats2Txt + i * 0x134 + 0x104) >>> 0, 1 << 2)
    }

    m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
    m.setU32((pDataTables + 0xa80) >>> 0, monCount)
    m.setU32((pDataTables + 0xa90) >>> 0, pMonStats2Txt)
    m.setU32((pDataTables + 0xa98) >>> 0, monCount)
    m.setU32((pDataTables + 0xc4) >>> 0, 200)
  }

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
  pMonStatsTxt = 0,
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
  m.setU32((pUnit + 0x24) >>> 0, 0)
  m.setU32((pUnit + 0x2c) >>> 0, pPath)
  m.setU32((pUnit + 0x80) >>> 0, pGame)
  m.setU32((pUnit + 0xa8) >>> 0, pSkills)
  m.setU32((pUnit + 0xd0) >>> 0, 0x0b)

  if (pMonStatsTxt !== 0) {
    m.setU32(pMonData, (pMonStatsTxt + classId * 0x1a8) >>> 0)
  }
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

function allocTownRoom(m: SparseMemory113c, levelId = 1, originX = 96, originY = 96): number {
  const pRoom = m.alloc(0x80) >>> 0
  const pRoomEx = m.alloc(0x100) >>> 0
  const pLevel = m.alloc(0x200) >>> 0
  const pGrid = m.alloc(0x28) >>> 0
  const pCells = m.alloc(16 * 16 * 2) >>> 0
  m.setU32((pLevel + LEVEL_OFF_DWLEVELNO) >>> 0, levelId >>> 0)
  m.set(pRoomEx, D2RoomExStrc.pLevel, pLevel)
  m.set(pRoom, D2ActiveRoomStrc.pRoomEx, pRoomEx)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, originX)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, originY)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, 16)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, 16)
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)
  m.setU32((pRoom + 0x20) >>> 0, pGrid)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, originX)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, originY)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, 16)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, 16)
  return pRoom
}

function setUninterruptableState(m: SparseMemory113c, pUnit: number): void {
  const pListEx = STATLIST_CreateEx113c(m, pUnit, 0, m.u32((pUnit + 0x80) >>> 0), 0)
  m.setU32((pUnit + 0x5c) >>> 0, pListEx)
  STATES_ToggleGfxStateFlag113c(m, pUnit, 0x36, 1)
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

describe('Server Wave S2 — AI_ApproachTarget, AI_IdleWander, 0x6FCBD230, ambient room wiring (#2139)', () => {
  describe('SRV-0x6FC373D0-01 — AI_ApproachTarget113c (0x6FD12540) canonical 0x6FC95070 path', () => {
    it('default Memory113c AI_ApproachTarget113c (opts omitted, stepNum=4) initializes via 0x6FC95070, clears pUsedSkill before StartMode, and forwards bPathType + bClearUsedSkill=1', () => {
      const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 3, 10, 100, 100, 1, pMonStatsTxt)
      m.setU32((mon.pSkills + 0x10) >>> 0, 0x11223344)

      const calls: Array<{
        mode: number
        x: number
        y: number
        pt: number | undefined
        clr: number | undefined
        usedSkillAtCall: number
        extra: MonsterModeChangeExtra113c | undefined
      }> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, mode, _t, x, y, pt, clr, extra) => {
          calls.push({
            mode,
            x,
            y,
            pt,
            clr,
            usedSkillAtCall: m.u32((mon.pSkills + 0x10) >>> 0),
            extra,
          })
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })

      beginVaTrace113c()
      const ok = AI_ApproachTarget113c(m, pGame, mon.pUnit, 0, 2, 108, 104, 4, 0)
      const hits = endVaTrace113c()

      expect(ok).toBe(1)
      expect(hits.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
      expect(calls).toEqual([
        {
          mode: 2,
          x: 108,
          y: 104,
          pt: 0x65,
          clr: 1,
          usedSkillAtCall: 0,
          extra: { bDeathFlags: 0, nVelOverride: 0, bNewDist: 0 },
        },
      ])

      // Verify live MonStats2+0x104 bit 4 governs mode 4 +0x15 even with opts omitted.
      calls.length = 0
      m.setU8((pMonStats2Txt + 3 * 0x134 + 0x104) >>> 0, 0x04)
      AI_ApproachTarget113c(m, pGame, mon.pUnit, 0, 4, 101, 100, 1, 0)
      m.setU8((pMonStats2Txt + 3 * 0x134 + 0x104) >>> 0, 0x14)
      AI_ApproachTarget113c(m, pGame, mon.pUnit, 0, 4, 101, 100, 1, 0)
      expect(calls.map((c) => [c.mode, c.pt, c.clr])).toEqual([
        [4, 0x64, 1],
        [4, 0x65, 1],
      ])
    })

    it('unbridged non-hydrated AI_ApproachTarget113c maps 0x65 -> PATHTYPE_TOWARD_FINISH (0x0D) instead of legacy 2/15', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 3, 11, 100, 100, 1, pMonStatsTxt)
      m.setU32((mon.pSkills + 0x10) >>> 0, 0xdeadbeef)

      beginVaTrace113c()
      const ok = AI_ApproachTarget113c(m, pGame, mon.pUnit, 0, 2, 106, 102, 4, 0)
      const hits = endVaTrace113c()

      expect(ok).toBe(1)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.get(mon.pPath, D2DynamicPathStrc.dwPathType)).toBe(0x0d)
      expect(m.get(mon.pUnit, D2UnitStrc.dwAnimMode)).toBe(2)
    })

    it('MonsterSliceWorld AI_ApproachTarget113c calls 0x6FC95070, clears pUsedSkill, and returns true when flags&2 fallback runs', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 12, 100, 100, 1, pMonStatsTxt)
      // Pick seed so failure flags&2 roll % 100 >= 70 -> AI_Stall(10) and return true (D2Game:0x6FD12687..0x6FD12692).
      m.setU32((mon.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 >= 70))
      m.setU32((mon.pSkills + 0x10) >>> 0, 0x55667788)
      // pRoom=0 -> StartMove yields 0 path points -> pfnStart returns 0 -> flags&2 fallback executes.
      beginVaTrace113c()
      const ok = AI_ApproachTarget113c(world, mon.pUnit, 0, 2, 108, 100, 1, 2)
      const hits = endVaTrace113c()

      expect(ok).toBe(true)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(hits.has('D2Game:0x6FD122C0')).toBe(true)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
    })

    it('AI_ThinkPackIdlePatrol_6FC373D0_113c routes follower & leader approach through 0x6FC95070 with bPathType=0x65 and bClearUsedSkill=1', () => {
      // Follower branch (pLeader=0 !== pUnit, cmd=2)
      const f1 = createFixture()
      const fol = allocUnit(f1.m, f1.pGame, 1, 3, 13, 100, 100, 1, f1.pMonStatsTxt)
      f1.m.setU32((fol.pSkills + 0x10) >>> 0, 0xabcdef01)
      const pCmd = f1.m.alloc(0x20) >>> 0
      f1.m.setU32(pCmd, pCmd)
      f1.m.setU32((pCmd + 0x04) >>> 0, pCmd)
      f1.m.setU32((pCmd + 0x08) >>> 0, 2)
      f1.m.setU32((pCmd + 0x0c) >>> 0, 110)
      f1.m.setU32((pCmd + 0x10) >>> 0, 120)
      f1.m.setU32((fol.pAiGen + 0x20) >>> 0, pCmd)
      f1.m.setU32((fol.pAiGen + 0x24) >>> 0, pCmd)
      f1.m.setU32((fol.pAiCtrl + 0x14) >>> 0, 3)
      f1.m.setU32((fol.pAiCtrl + 0x18) >>> 0, (-2) >>> 0)
      const pArgs1 = f1.m.alloc(0x28) >>> 0
      f1.m.setU32(pArgs1, fol.pAiCtrl)

      const seen1: Array<[number, number, number, number | undefined, number | undefined, number]> = []
      registerKernelMonsterAiBridge113c(f1.m, {
        startMode: (_u, mode, _t, x, y, pt, clr) => {
          seen1.push([mode, x, y, pt, clr, f1.m.u32((fol.pSkills + 0x10) >>> 0)])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })

      beginVaTrace113c()
      AI_ThinkPackIdlePatrol_6FC373D0_113c(f1.m, f1.pGame, fol.pUnit, pArgs1)
      const hits1 = endVaTrace113c()

      expect(hits1.has('D2Game:0x6FC373D0')).toBe(true)
      expect(hits1.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits1.has('D2Game:0x6FC95070')).toBe(true)
      expect(seen1).toEqual([[2, 113, 118, 0x65, 1, 0]])

      // Leader branch (pLeader === pUnit, roll >= 30)
      const f2 = createFixture()
      const ldr = allocUnit(f2.m, f2.pGame, 1, 3, 14, 100, 100, 1, f2.pMonStatsTxt)
      f2.m.setU32((ldr.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 >= 30))
      f2.m.setU32((ldr.pSkills + 0x10) >>> 0, 0x778899aa)
      f2.m.setU32((ldr.pAiGen + 0x28) >>> 0, f2.pGame)
      f2.m.setU32((ldr.pAiGen + 0x2c) >>> 0, 14)
      f2.m.setU32((ldr.pAiGen + 0x30) >>> 0, 1)
      const pArgs2 = f2.m.alloc(0x28) >>> 0
      f2.m.setU32(pArgs2, ldr.pAiCtrl)

      const seen2: Array<[number, number | undefined, number | undefined, number]> = []
      registerKernelMonsterAiBridge113c(f2.m, {
        startMode: (_u, mode, _t, _x, _y, pt, clr) => {
          seen2.push([mode, pt, clr, f2.m.u32((ldr.pSkills + 0x10) >>> 0)])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })

      beginVaTrace113c()
      AI_ThinkPackIdlePatrol_6FC373D0_113c(f2.m, f2.pGame, ldr.pUnit, pArgs2)
      const hits2 = endVaTrace113c()

      expect(hits2.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits2.has('D2Game:0x6FC95070')).toBe(true)
      expect(seen2).toEqual([[2, 0x65, 1, 0]])
    })
  })

  describe('SRV-0x6FC381A0-01 — 0x6FC381A0 approach + pPath===0 bypass removal sweep (w3b1/w4b1/w5b1)', () => {
    it('AI_ThinkDualAttack95Pct_6FC381A0_113c non-melee branch routes through 0x6FD12540 -> 0x6FC95070 with (2, 0x65, 1)', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 4, 20, 100, 100, 1, pMonStatsTxt)
      const foe = allocUnit(m, pGame, 0, 0, 21, 106, 100, 1)
      m.setU32((mon.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 < 0x59))
      m.setU32((mon.pSkills + 0x10) >>> 0, 0x44332211)
      const pArgs = m.alloc(0x28) >>> 0
      m.setU32((pArgs + 0x08) >>> 0, foe.pUnit)
      m.setU32((pArgs + 0x18) >>> 0, 0)

      const calls: Array<[number, number, number | undefined, number | undefined, number]> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, mode, target, _x, _y, pt, clr) => {
          calls.push([mode, target, pt, clr, m.u32((mon.pSkills + 0x10) >>> 0)])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })

      beginVaTrace113c()
      AI_ThinkDualAttack95Pct_6FC381A0_113c(m, pGame, mon.pUnit, pArgs)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
      expect(calls).toEqual([[2, foe.pUnit, 0x65, 1, 0]])
    })

    it('AI_ThinkDualAttack95Pct_6FC381A0_113c melee branch calls 0x6FC95E10 even when pPath===0 (no bypass, enforces STATE_uninterruptable)', () => {
      for (const [mvByte, expectedPt] of [
        [0x00, 0x64],
        [0x20, 0x65],
      ] as const) {
        const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
        m.setU8((pMonStats2Txt + 4 * 0x134 + 0x104) >>> 0, mvByte)
        const mon = allocUnit(m, pGame, 1, 4, 22, 100, 100, 1, pMonStatsTxt)
        const foe = allocUnit(m, pGame, 0, 0, 23, 101, 100, 1)
        m.setU32((mon.pUnit + 0x2c) >>> 0, 0) // pPath === 0
        m.setU32((mon.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 < 0x5f))
        const pArgs = m.alloc(0x28) >>> 0
        m.setU32((pArgs + 0x08) >>> 0, foe.pUnit)
        m.setU32((pArgs + 0x18) >>> 0, 1)

        const calls: Array<[number, number | undefined, number | undefined]> = []
        registerKernelMonsterAiBridge113c(m, {
          startMode: (_u, mode, _t, _x, _y, pt, clr) => {
            calls.push([mode, pt, clr])
            return 1
          },
          stall: () => {},
          idleWander: () => 0,
        })

        beginVaTrace113c()
        AI_ThinkDualAttack95Pct_6FC381A0_113c(m, pGame, mon.pUnit, pArgs)
        const hits = endVaTrace113c()

        expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
        expect(calls).toEqual([[5, expectedPt, 1]])
      }

      // Unbridged + pPath === 0 + STATE_uninterruptable (0x36) must assert inside 0x6FC95E10.
      const { m, pGame, pMonStatsTxt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 4, 24, 100, 100, 1, pMonStatsTxt)
      const foe = allocUnit(m, pGame, 0, 0, 25, 101, 100, 1)
      m.setU32((mon.pUnit + 0x2c) >>> 0, 0)
      m.setU32((mon.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 < 0x5f))
      setUninterruptableState(m, mon.pUnit)
      const pArgs = m.alloc(0x28) >>> 0
      m.setU32((pArgs + 0x08) >>> 0, foe.pUnit)
      m.setU32((pArgs + 0x18) >>> 0, 1)
      expect(() => AI_ThinkDualAttack95Pct_6FC381A0_113c(m, pGame, mon.pUnit, pArgs)).toThrow()
    })

    it('sibling k2-w4b1 and k2-w5b1 invokeMonsterStartMode113c wrappers do not bypass 0x6FC95E10 when pPath===0', () => {
      // k2-w5b1: 0x6FC38A90 melee attack with pPath===0
      const f5 = createFixture()
      f5.m.setU8((f5.pMonStats2Txt + 6 * 0x134 + 0x104) >>> 0, 0x10)
      const m5 = allocUnit(f5.m, f5.pGame, 1, 6, 26, 50, 50, 1, f5.pMonStatsTxt)
      const foe5 = allocUnit(f5.m, f5.pGame, 0, 0, 27, 51, 50, 1)
      f5.m.setU32((m5.pUnit + 0x2c) >>> 0, 0)
      const pArgs5 = f5.m.alloc(0x28) >>> 0
      f5.m.setU32((pArgs5 + 0x08) >>> 0, foe5.pUnit)
      f5.m.setU32((pArgs5 + 0x18) >>> 0, 1)
      f5.m.setU32((pArgs5 + 0x1c) >>> 0, (f5.pMonStatsTxt + 6 * 0x1a8) >>> 0)
      const seen5: Array<[number, number | undefined, number | undefined]> = []
      registerKernelMonsterAiBridge113c(f5.m, {
        startMode: (_u, mode, _t, _x, _y, pt, clr) => {
          seen5.push([mode, pt, clr])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      beginVaTrace113c()
      AI_Thinker_MeleeRangedApproachStall_6FC38A90_113c(f5.m, f5.pGame, m5.pUnit, pArgs5)
      expect(endVaTrace113c().has('D2Game:0x6FC95E10')).toBe(true)
      expect(seen5).toEqual([[4, 0x65, 1]])

      // k2-w4b1: 0x6FC43730 death transition with pPath===0
      const f4 = createFixture()
      const m4 = allocUnit(f4.m, f4.pGame, 1, 6, 28, 50, 50, 1, f4.pMonStatsTxt)
      f4.m.setU32((m4.pUnit + 0x2c) >>> 0, 0)
      const seen4: Array<[number, number | undefined, number | undefined]> = []
      registerKernelMonsterAiBridge113c(f4.m, {
        startMode: (_u, mode, _t, _x, _y, pt, clr) => {
          seen4.push([mode, pt, clr])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      beginVaTrace113c()
      MONUMOD_UnlinkMinionAndStopSkill_6FC43730_113c(f4.m, m4.pUnit, f4.pGame)
      expect(endVaTrace113c().has('D2Game:0x6FC95E10')).toBe(true)
      expect(seen4).toEqual([[0, 0x64, 1]])
    })
  })

  describe('SRV-0x6FC39740-02 — AI_IdleWander113c (0x6FD11B10) unified path + hydrated bypass removal + ambient room wiring', () => {
    it('default AI_IdleWander113c routes through 0x6FD12540 -> 0x6FC95070 -> 0x6FC95E10 with dwPathType=0x0D (no synthetic PATH_SetType(6) or AI_Stall(15))', () => {
      for (const hydrateTables of [true, false]) {
        const { m, pGame, pMonStatsTxt } = createFixture({ hydrateTables })
        // classId=1 (skeleton1) has WL continuous flag in both hydrated fixture and static MonStats2 table.
        const mon = allocUnit(m, pGame, 1, 1, 30, 100, 100, 1, pMonStatsTxt)
        m.setU32((mon.pSkills + 0x10) >>> 0, 0x99887766)

        beginVaTrace113c()
        const res = AI_IdleWander113c(m, pGame, mon.pUnit, 5)
        const hits = endVaTrace113c()

        expect(res).toBe(1)
        expect(hits.has('D2Game:0x6FD11B10')).toBe(true)
        expect(hits.has('D2Game:0x6FD12540')).toBe(true)
        expect(hits.has('D2Game:0x6FC95070')).toBe(true)
        expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
        expect(hits.has('D2Game:0x6FD122C0')).toBe(false)
        expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
        expect(m.get(mon.pPath, D2DynamicPathStrc.dwPathType)).toBe(0x0d)
      }

      // range=0 also follows 0x6FD11B10 -> 0x6FD12540 without synthetic AI_Stall(15)
      const { m, pGame, pMonStatsTxt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 1, 31, 100, 100, 1, pMonStatsTxt)
      beginVaTrace113c()
      AI_IdleWander113c(m, pGame, mon.pUnit, 0)
      const hits = endVaTrace113c()
      expect(hits.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits.has('D2Game:0x6FD122C0')).toBe(false)
    })

    it('AI_ThinkTownRogueGuard_6FC39740_113c executes 0x6FC95070 mode-change path even when IAT 0x6FD1829C === 0x6FDE9E1C (no hydrated bypass)', () => {
      const { m, pGame, pMonStatsTxt } = createFixture({ pointIatToD2Common: true })
      const pTownRoom = allocTownRoom(m, 1)
      const rogue = allocUnit(m, pGame, 1, 270, 32, 104, 104, 1, pMonStatsTxt)
      m.set(rogue.pPath, D2DynamicPathStrc.pRoom, pTownRoom)
      m.setU32((rogue.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 < 0x14))
      m.setU32((rogue.pSkills + 0x10) >>> 0, 0x13579bdf)
      const pArgs = m.alloc(0x28) >>> 0
      m.setU32((pArgs + 0x1c) >>> 0, (pMonStatsTxt + 270 * 0x1a8) >>> 0)

      let idleWanderBypassHits = 0
      const startCalls: Array<[number, number | undefined, number | undefined, number]> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, mode, _t, _x, _y, pt, clr) => {
          startCalls.push([mode, pt, clr, m.u32((rogue.pSkills + 0x10) >>> 0)])
          return 1
        },
        stall: () => {},
        idleWander: () => {
          idleWanderBypassHits++
          return 1
        },
      })

      beginVaTrace113c()
      AI_ThinkTownRogueGuard_6FC39740_113c(m, pGame, rogue.pUnit, pArgs)
      const hits = endVaTrace113c()

      expect(idleWanderBypassHits).toBe(0)
      expect(hits.has('D2Game:0x6FC39740')).toBe(true)
      expect(hits.has('D2Game:0x6FD11B10')).toBe(true)
      expect(hits.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
      expect(startCalls).toEqual([[2, 0x65, 1, 0]])

      // Also verify hooks.onMonsterStartMode receives live D2ModeChangeStrc (+0x15=0x65) when IAT === 0x6FDE9E1C.
      m.setU32((rogue.pUnit + 0x20) >>> 0, findSeedLo((lo) => lo % 100 < 0x14))
      m.setU32((rogue.pUnit + 0x24) >>> 0, 0)
      const hooked: Array<[number, number, number]> = []
      AI_ThinkTownRogueGuard_6FC39740_113c(m, pGame, rogue.pUnit, pArgs, {
        onMonsterStartMode: (mem, _pg, pModeArgs, bClear) => {
          hooked.push([mem.u32(pModeArgs) | 0, mem.u8((pModeArgs + 0x15) >>> 0), bClear | 0])
          return 1
        },
      })
      expect(hooked).toEqual([[2, 0x65, 1]])
    })

    it('buildActRoomsCalleesForGame113c wires regpop + initAmbientMonster (0x6FD0FDB0 bucket 8) and raw-memory stepFallenSliceFrame113c ticks 0x6FC4CBE0', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const callees = buildActRoomsCalleesForGame113c(pGame)
      expect(callees.regpop).toBeDefined()
      expect(callees.objects).toBeDefined()
      expect(callees.presets).toBeDefined()
      expect(typeof callees.initAmbientMonster).toBe('function')

      const rogue2 = allocUnit(m, pGame, 1, 270, 33, 100, 100, 1, pMonStatsTxt)
      m.setU32(rogue2.pAiGen, 0)
      beginVaTrace113c()
      callees.initAmbientMonster!(m, rogue2.pUnit)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FD0FDB0')).toBe(true)
      const pBucket8Head = m.u32((pGame + 0x10f8 + 8 * 4) >>> 0) >>> 0
      expect(pBucket8Head).not.toBe(0)
      expect(m.u32(pBucket8Head) >>> 0).toBe(rogue2.pUnit)
      expect(m.u32((rogue2.pUnit + 0xd0) >>> 0)).toBe(8)
      expect(m.u32(rogue2.pAiGen)).toBe(0)

      // Raw-memory stepFallenSliceFrame113c(m, pGame, dwTickMs) executes 0x6FC4E050 -> 0x6FC4CBE0 cleanly.
      beginVaTrace113c()
      stepFallenSliceFrame113c(m, pGame, 1000)
      const frameHits = endVaTrace113c()
      expect(frameHits.has('D2Game:0x6FC4E050')).toBe(true)
      expect(frameHits.has('D2Game:0x6FC4CBE0')).toBe(true)
      expect(m.u32((pGame + 0xa8) >>> 0)).toBe(101)
    })
  })

  describe('SRV-0x6FCBCC00-01 — 0x6FCBCC00 wander + canonical 0x6FCBD230 delegation & nSpecAi >= 0x12 guard', () => {
    it('AI_ThinkSpecialAiState3_6FCBCC00_113c wanders through 0x6FD11B10 -> 0x6FD12540 -> 0x6FC95070 without hydrated bypass or PATH_SetType(6)', () => {
      const { m, pGame, pMonStatsTxt } = createFixture({ pointIatToD2Common: true })
      const mon = allocUnit(m, pGame, 1, 5, 40, 100, 100, 1, pMonStatsTxt)
      m.setU32((mon.pUnit + 0x20) >>> 0, findSeedLo((lo) => (lo & 0xff) < 0x4d))
      m.setU32((mon.pSkills + 0x10) >>> 0, 0x2468ace0)
      const pArgs = m.alloc(0x28) >>> 0
      m.setU32(pArgs, mon.pAiGen)
      m.setU32((pArgs + 0x14) >>> 0, 6) // 4 <= nDist <= 10 -> wander roll

      beginVaTrace113c()
      AI_ThinkSpecialAiState3_6FCBCC00_113c(m, pGame, mon.pUnit, pArgs)
      const hits = endVaTrace113c()

      expect(hits.has('D2Game:0x6FCBCC00')).toBe(true)
      expect(hits.has('D2Game:0x6FD11B10')).toBe(true)
      expect(hits.has('D2Game:0x6FD12540')).toBe(true)
      expect(hits.has('D2Game:0x6FC95070')).toBe(true)
      expect(hits.has('D2Game:0x6FC95E10')).toBe(true)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.get(mon.pPath, D2DynamicPathStrc.dwPathType)).toBe(0x0d)
    })

    it('k2-w6b3 transitionMonsterSpecialAiState6FCBD230 enforces nSpecAi >= 0x12 guard (D2Game:0x6FCBD279) and delegates to canonical 0x6FCBD230', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const mon = allocUnit(m, pGame, 1, 5, 41, 100, 100, 1, pMonStatsTxt)
      // Attach circular AI command node 14 with dwParam3=0 so 0x6FC9D670 executes transitionMonsterSpecialAiState6FCBD230(..., nCurSpecAi).
      const pCmd = m.alloc(0x20) >>> 0
      m.setU32(pCmd, pCmd)
      m.setU32((pCmd + 0x04) >>> 0, pCmd)
      m.setU32((pCmd + 0x08) >>> 0, 0x0e)
      m.setU32((pCmd + 0x18) >>> 0, 0)
      m.setU32((mon.pAiGen + 0x00) >>> 0, 0x12) // nSpecAi === 0x12 -> must return early!
      m.setU32((mon.pAiGen + 0x14) >>> 0, 0x1111)
      m.setU32((mon.pAiGen + 0x18) >>> 0, 0x2222)
      m.setU32((mon.pAiGen + 0x1c) >>> 0, 0x3333)
      m.setU32((mon.pAiGen + 0x20) >>> 0, pCmd)
      m.setU32((mon.pAiGen + 0x24) >>> 0, pCmd)
      const pArgs = m.alloc(0x28) >>> 0
      m.setU32(pArgs, mon.pAiGen)
      m.setU32((pArgs + 0x1c) >>> 0, (pMonStatsTxt + 5 * 0x1a8) >>> 0)

      beginVaTrace113c()
      AI_ThinkCommand14TriggeredSkill_6FC9D670_113c(m, pGame, mon.pUnit, pArgs)
      const hitsGuard = endVaTrace113c()

      expect(hitsGuard.has('D2Game:0x6FCBD230')).toBe(true)
      expect(hitsGuard.has('D2Game:0x6FC41420')).toBe(false)
      expect(m.u32((mon.pAiGen + 0x14) >>> 0)).toBe(0x1111)
      expect(m.u32((mon.pAiGen + 0x18) >>> 0)).toBe(0x2222)
      expect(m.u32((mon.pAiGen + 0x1c) >>> 0)).toBe(0x3333)
      expect(m.u32((mon.pAiGen + 0x20) >>> 0)).toBe(pCmd)

      // Also verify direct 0x6FCBCC00 nDist < 4 calls canonical 0x6FCBD230, zeroes +0x14/+0x18/+0x1c, and flushes commands.
      // Map base AI dispatch row 0 (0x6FD2E788, 16B) so lookupAiDispatchEntry113c resolves think fn.
      m.fill(0x6fd2e788, 0x10, 0)
      m.setU32((mon.pAiGen + 0x00) >>> 0, 2)
      m.setU32((pArgs + 0x14) >>> 0, 2) // nDist < 4
      beginVaTrace113c()
      AI_ThinkSpecialAiState3_6FCBCC00_113c(m, pGame, mon.pUnit, pArgs)
      const hitsRevert = endVaTrace113c()

      expect(hitsRevert.has('D2Game:0x6FCBD230')).toBe(true)
      expect(hitsRevert.has('D2Game:0x6FC41420')).toBe(true)
      expect(hitsRevert.has('D2Game:0x6FD122C0')).toBe(true)
      expect(m.u32((mon.pAiGen + 0x14) >>> 0)).toBe(0)
      expect(m.u32((mon.pAiGen + 0x18) >>> 0)).toBe(0)
      expect(m.u32((mon.pAiGen + 0x1c) >>> 0)).toBe(0)
      expect(m.u32((mon.pAiGen + 0x20) >>> 0)).toBe(0)

      // Direct canonical guard check: nAiIdx=0x12 returns 0, STATE_uninterruptable throws.
      expect(AI_InitMonsterAiThinkFn113c(m, mon.pUnit, pGame, mon.pAiGen, 0x12)).toBe(0)
      setUninterruptableState(m, mon.pUnit)
      expect(() => AI_InitMonsterAiThinkFn113c(m, mon.pUnit, pGame, mon.pAiGen, 0)).toThrow()
    })
  })

  describe('S1 Gate-2 MINOR parity checks — non-hydrated 0x6FC95E10 & MonStats2+0x18/+0x19 guard', () => {
    it('non-hydrated MONSTER_StartMode113c handles bPathType=0x64 skip-path/Neutral fallback, 0x65->0x0D, nVelOverride, bDeathFlags, and SavePrevMode', () => {
      // 1) bPathType=0x64 with 0 path points -> skips path compute, returns 0, falls back to Neutral(1), saves prevMode=4.
      const f1 = createFixture({ hydrateTables: false })
      const m1 = allocUnit(f1.m, f1.pGame, 1, 1, 50, 100, 100, 4)
      f1.m.setU32((m1.pSkills + 0x10) >>> 0, 0x1234)
      const ok0 = MONSTER_StartMode113c(f1.m, f1.pGame, m1.pUnit, 2, 0, 110, 100, 0x64, 1)
      expect(ok0).toBe(0)
      expect(f1.m.get(m1.pUnit, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(f1.m.u32((m1.pMonData + 0x54) >>> 0)).toBe(4)
      expect(f1.m.u32((m1.pUnit + 0xc4) >>> 0) & 0x80000).toBe(0x80000)
      expect(f1.m.u32((m1.pSkills + 0x10) >>> 0)).toBe(0)

      // 2) bPathType=0x64 with existing path points -> succeeds (1) without overwriting dwPathType.
      const f2 = createFixture({ hydrateTables: false })
      const m2 = allocUnit(f2.m, f2.pGame, 1, 1, 51, 100, 100, 1)
      f2.m.set(m2.pPath, D2DynamicPathStrc.dwPathPoints, 2)
      f2.m.set(m2.pPath, D2DynamicPathStrc.dwPathType, 7)
      const ok1 = MONSTER_StartMode113c(f2.m, f2.pGame, m2.pUnit, 2, 0, 110, 100, 0x64, 1)
      expect(ok1).toBe(1)
      expect(f2.m.get(m2.pUnit, D2UnitStrc.dwAnimMode)).toBe(2)
      expect(f2.m.get(m2.pPath, D2DynamicPathStrc.dwPathType)).toBe(7)

      // 3) bPathType=0x65 -> 0x0D and nVelOverride scales velocity (separate non-hydrated fixtures since
      //    ensureD2CommonPathGlobals113c hydrates sgptDataTables + AnimData when sgpt===0).
      const f3a = createFixture({ hydrateTables: false })
      const f3b = createFixture({ hydrateTables: false })
      const mBase = allocUnit(f3a.m, f3a.pGame, 1, 1, 52, 100, 100, 4)
      const mBoost = allocUnit(f3b.m, f3b.pGame, 1, 1, 53, 100, 100, 4)
      expect(MONSTER_StartMode113c(f3a.m, f3a.pGame, mBase.pUnit, 2, 0, 110, 100, 0x65, 1)).toBe(1)
      expect(
        MONSTER_StartMode113c(f3b.m, f3b.pGame, mBoost.pUnit, 2, 0, 110, 100, 0x65, 1, false, {
          nVelOverride: 50,
        }),
      ).toBe(1)
      const baseVel = f3a.m.get(mBase.pPath, D2DynamicPathStrc.dwVelocity)
      const boostVel = f3b.m.get(mBoost.pPath, D2DynamicPathStrc.dwVelocity)
      expect(f3a.m.get(mBase.pPath, D2DynamicPathStrc.dwPathType)).toBe(0x0d)
      expect(f3a.m.u32((mBase.pMonData + 0x54) >>> 0)).toBe(4)
      expect(boostVel).toBe(Math.trunc((baseVel * 150) / 100))

      // 4) Mode 0 with bDeathFlags applies PATH_ForceDirection113c and saves prevMode.
      const f4 = createFixture({ hydrateTables: false })
      const m4 = allocUnit(f4.m, f4.pGame, 1, 1, 54, 100, 100, 5)
      expect(
        MONSTER_StartMode113c(f4.m, f4.pGame, m4.pUnit, 0, 0, 0, 0, 0x64, 1, false, {
          bDeathFlags: 13,
        }),
      ).toBe(1)
      expect(PATH_GetDirection113c(f4.m, m4.pPath)).toBe(13)
      expect(f4.m.u32((m4.pMonData + 0x54) >>> 0)).toBe(5)
    })

    it('MONSTER_IsContinuousMode113c guards both +0x18 and +0x19 loaded on pMonStatsRec (mode 4 checkMonStats2MoveBit)', () => {
      const m = new SparseMemory113c()
      const pTables = m.alloc(0x1000) >>> 0
      const pMonStatsBase = 0x20000000
      const pMonStats2Base = 0x21000000
      m.setU32(D2COMMON_SGPT_DATATABLES, pTables)
      m.setU32((pTables + 0xa78) >>> 0, pMonStatsBase)
      m.setU32((pTables + 0xa80) >>> 0, 10)
      m.setU32((pTables + 0xa90) >>> 0, pMonStats2Base)
      m.setU32((pTables + 0xa98) >>> 0, 10)
      // Live MonStats2[0]+0x104 sets A1mv bit (1 << 4 = 0x10), contrasting with skeleton1 static A1mv=0.
      m.setU8((pMonStats2Base + 0x104) >>> 0, 0x10)
      // Load ONLY high byte +0x19 of wMonStatsEx for classId=1, leaving +0x18 unloaded.
      m.setU8((pMonStatsBase + 1 * 0x1a8 + 0x19) >>> 0, 0)
      const pUnit = m.alloc(0x40) >>> 0
      m.setU32(pUnit, 1)
      m.setU32((pUnit + 0x04) >>> 0, 1)
      // Mode 4 (A1) enters checkMonStats2MoveBit===1 (unlike mode 2 which is alwaysTrue);
      // must not throw on unloaded +0x18, falling back to static A1mv=false.
      expect(MONSTER_IsContinuousMode113c(m, pUnit, 4)).toBe(false)
      // Once +0x18 is also loaded (wMonStatsEx=0), live MonStats2[0]+0x104 bit 4 yields true.
      m.setU8((pMonStatsBase + 1 * 0x1a8 + 0x18) >>> 0, 0)
      expect(MONSTER_IsContinuousMode113c(m, pUnit, 4)).toBe(true)
    })

    it('SEED_RollLimitedRandomNumber113c delegates to canonical seedRoll (traces D2Game:0x6FC21180 incl. nMax<=0 without stepping seed)', () => {
      const m = new SparseMemory113c()
      const pSeed = m.alloc(8) >>> 0
      m.setU32(pSeed, 0x12345678)
      m.setU32((pSeed + 4) >>> 0, 0x29a)

      beginVaTrace113c()
      expect(SEED_RollLimitedRandomNumber113c(m, pSeed, 0)).toBe(0)
      expect(endVaTrace113c().has('D2Game:0x6FC21180')).toBe(true)
      expect(m.u32(pSeed)).toBe(0x12345678)
      expect(m.u32((pSeed + 4) >>> 0)).toBe(0x29a)

      beginVaTrace113c()
      const r = SEED_RollLimitedRandomNumber113c(m, pSeed, 100)
      expect(endVaTrace113c().has('D2Game:0x6FC21180')).toBe(true)
      expect(r).toBeGreaterThanOrEqual(0)
      expect(r).toBeLessThan(100)
      expect(m.u32(pSeed)).not.toBe(0x12345678)
    })
  })
})
