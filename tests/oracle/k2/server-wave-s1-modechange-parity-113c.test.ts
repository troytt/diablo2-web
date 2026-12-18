import { describe, expect, it } from 'vitest'
import {
  STATES_ToggleGfxStateFlag113c,
  STATLIST_CreateEx113c,
} from '../../../src/server/common/statlist.ts'
import {
  MONSTER_StartMode113c,
  MONSTER_StepPath113c,
  readMonsterModeChangeExtra113c,
  registerKernelMonsterAiBridge113c,
  type MonsterModeChangeExtra113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  MONMODE_StepPathAndAdvanceToMode11_6FC959B0_113c,
  MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c,
  type MonsterStepPathCallback113c,
} from '../../../src/server/game/k2-w2b3-113c.ts'
import {
  MONAI_MeleeAndRangedSkillThink_6FCC6530_113c,
  MONAI_PutridDefilerThink_6FCC7290_113c,
} from '../../../src/server/game/k2-w4b7-113c.ts'
import {
  AI_Thinker_Izual_6FC9EA10_113c,
} from '../../../src/server/game/k2-w7b2-113c.ts'
import {
  MONSTER_IsContinuousMode113c,
  SKILLS_SetUsedSkill113c,
} from '../../../src/server/game/monster-events.ts'
import {
  MONSTER_InitPlacedMonsterPathAndMode113c,
} from '../../../src/server/game/regpop-spawn-113c.ts'
import {
  VA_MONSTER_STEP_DEATH_113C,
  VA_MONSTER_STEP_SKILL3_113C,
} from '../../../src/server/game/replay-kernel-113c.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2DynamicPathStrc,
  D2EventStrc,
  D2MonStatsTxt,
  D2RoomCollisionGridStrc,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { hydrateD2GameMonsterTablesIntoMemory113c } from '../../../src/server/tables/monster-datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'

const D2GAME_IAT_SGPT_DATATABLES = 0x6fd1829c
const D2GAME_IAT_GDW_BITMASKS = 0x6fd18be0
const D2COMMON_SGPT_DATATABLES = 0x6fde9e1c
const MON_MODE_CHANGE_SCRATCH_VA = 0x6fc1dc80

interface S1Fixture {
  m: SparseMemory113c
  pGame: number
  pDataTables: number
  pMonStatsTxt: number
  pMonStats2Txt: number
  pSkillsTxt: number
}

function createFixture(monCount = 128, hydrateTables = true): S1Fixture {
  const m = new SparseMemory113c()
  const pGame = m.alloc(0x2000) >>> 0
  EVENT_InitTimerQueue113c(m, pGame)
  m.setU32((pGame + 0xa8) >>> 0, 100)

  let pDataTables = 0
  let pMonStatsTxt = 0
  let pMonStats2Txt = 0
  let pSkillsTxt = 0

  if (hydrateTables) {
    pDataTables = m.alloc(0x1000) >>> 0
    const pDataTablesPtr = m.alloc(4) >>> 0
    m.setU32(pDataTablesPtr, pDataTables)
    m.setU32(D2GAME_IAT_SGPT_DATATABLES, pDataTablesPtr)
    m.setU32(D2COMMON_SGPT_DATATABLES, pDataTables)

    const pBitMasks = m.alloc(32 * 4) >>> 0
    for (let i = 0; i < 32; i++) {
      m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
    }
    m.setU32(D2GAME_IAT_GDW_BITMASKS, pBitMasks)

    pMonStatsTxt = m.alloc(monCount * 0x1a8) >>> 0
    pMonStats2Txt = m.alloc(monCount * 0x134) >>> 0
    for (let i = 0; i < monCount; i++) {
      const rec = (pMonStatsTxt + i * 0x1a8) >>> 0
      m.setU16(rec, i) // hcIdx
      m.setU16((rec + D2MonStatsTxt.wBaseId.off) >>> 0, i) // wBaseId = i
      m.setU16((rec + 0x18) >>> 0, i) // wMonStatsEx = i
      m.setU16((rec + 0x32) >>> 0, 6) // wVelocity
      m.setU16((rec + 0x56) >>> 0, 100) // aip1 = 100
      m.setU8((rec + 0x4f) >>> 0, 15) // aidel = 15
    }
    pSkillsTxt = m.alloc(16 * 0x23c) >>> 0
    for (let s = 0; s < 16; s++) {
      m.setU16((pSkillsTxt + s * 0x23c) >>> 0, s)
    }

    m.setU32((pDataTables + 0xa78) >>> 0, pMonStatsTxt)
    m.setU32((pDataTables + 0xa80) >>> 0, monCount)
    m.setU32((pDataTables + 0xa90) >>> 0, pMonStats2Txt)
    m.setU32((pDataTables + 0xa98) >>> 0, monCount)
    m.setU32((pDataTables + 0xb98) >>> 0, pSkillsTxt)
    m.setU32((pDataTables + 0xba0) >>> 0, 16)
    m.setU32((pDataTables + 0xc4) >>> 0, 200)
  }

  return { m, pGame, pDataTables, pMonStatsTxt, pMonStats2Txt, pSkillsTxt }
}

function allocRoom(m: SparseMemory113c, originX = 96, originY = 96, w = 16, h = 16): number {
  const pRoom = m.alloc(0x80) >>> 0
  const pGrid = m.alloc(0x28) >>> 0
  const pCells = m.alloc(w * h * 2) >>> 0
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileX, originX)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileY, originY)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileWidth, w)
  m.set(pGrid, D2RoomCollisionGridStrc.nSubtileHeight, h)
  m.set(pGrid, D2RoomCollisionGridStrc.pMapStart, pCells)
  m.setU32((pRoom + 0x20) >>> 0, pGrid)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileX, originX)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileY, originY)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileWidth, w)
  m.set(pRoom, D2ActiveRoomStrc.nSubtileHeight, h)
  return pRoom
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
  m.setU32((pUnit + 0x24) >>> 0, 0x29a)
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

function listActiveUnitEventTypes(m: SparseMemory113c, pUnit: number): number[] {
  const types: number[] = []
  let pEv = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  let guard = 0
  while (pEv !== 0 && guard++ < 64) {
    if ((m.get(pEv, D2EventStrc.fFlags) & 0x09) === 0) {
      types.push(m.get(pEv, D2EventStrc.nType))
    }
    pEv = m.get(pEv, D2EventStrc.pUnitNext) >>> 0
  }
  return types
}

describe('v1.13c Server Wave S1: D2Game:0x6FC95E10 mode-change parity, 0x6FC959B0/F0, and StartMode sweep', () => {
  describe('#2137 (05b): D2ModeChangeStrc +0x14/+0x18/+0x1C threading, live MonStats2+0x104, default pathType', () => {
    it('readMonsterModeChangeExtra113c extracts +0x14 (u8), +0x18 (i32), +0x1C (u8)', () => {
      const m = new SparseMemory113c()
      const pMc = m.alloc(0x20) >>> 0
      m.setU8((pMc + 0x14) >>> 0, 0x1b)
      m.setU32((pMc + 0x18) >>> 0, (-25) >>> 0)
      m.setU8((pMc + 0x1c) >>> 0, 0x0e)
      expect(readMonsterModeChangeExtra113c(m, pMc)).toEqual({
        bDeathFlags: 0x1b,
        nVelOverride: -25,
        bNewDist: 0x0e,
      })
    })

    it('threads +0x14/+0x18/+0x1C into MonsterSliceWorld 0x20B D2ModeChangeStrc, pAiCtrl+0x10, pPath.nDistMax, and death dir', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 10, 100, 100, 1, pMonStatsTxt)
      const foe = allocUnit(m, pGame, 0, 0, 11, 104, 100, 1)

      // (1) Non-zero modeChangeExtra populates scratch +0x14/+0x18/+0x1C and seeds MONSTER_StartMove overrides
      MONSTER_StartMode113c(world, mon.pUnit, 4, foe.pUnit, 0, 0, 0x65, 1, 1, false, {
        bDeathFlags: 0x09,
        nVelOverride: 45,
        bNewDist: 12,
      })
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x14) >>> 0)).toBe(0x09)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x15) >>> 0)).toBe(0x65)
      expect(m.u32((MON_MODE_CHANGE_SCRATCH_VA + 0x18) >>> 0) | 0).toBe(45)
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x1c) >>> 0)).toBe(12)
      expect(m.u32((mon.pAiCtrl + 0x10) >>> 0) | 0).toBe(45)
      expect(m.get(mon.pPath, D2DynamicPathStrc.nDistMax)).toBe(12)

      // (2) Non-zero pAiCtrl+0x1C/+0x20 overrides take precedence over modeChangeExtra (D2Game:0x6FC94FA3..0x6FC94FB9)
      m.setU32((mon.pAiCtrl + 0x1c) >>> 0, 77)
      m.setU8((mon.pAiCtrl + 0x20) >>> 0, 19)
      MONSTER_StartMode113c(world, mon.pUnit, 4, foe.pUnit, 0, 0, 0x65, 1, 1, false, {
        bDeathFlags: 0x00,
        nVelOverride: 45,
        bNewDist: 12,
      })
      expect(m.u32((mon.pAiCtrl + 0x10) >>> 0) | 0).toBe(77)
      expect(m.get(mon.pPath, D2DynamicPathStrc.nDistMax)).toBe(19)
      expect(m.u32((mon.pAiCtrl + 0x1c) >>> 0)).toBe(0)
      expect(m.u8((mon.pAiCtrl + 0x20) >>> 0)).toBe(0)

      // (3) Mode 0 (DT): +0x14 bDeathFlags propagates to PATH_ForceDirection113c (D2Game:0x6FC96297 -> 0x6FC95445)
      const dying = allocUnit(m, pGame, 1, 1, 12, 100, 100, 1, pMonStatsTxt)
      MONSTER_StartMode113c(world, dying.pUnit, 0, foe.pUnit, 0, 0, 0x64, 1, 1, false, {
        bDeathFlags: 0x17,
      })
      expect(m.u8((MON_MODE_CHANGE_SCRATCH_VA + 0x14) >>> 0)).toBe(0x17)
      expect(m.get(dying.pPath, D2DynamicPathStrc.nDirection)).toBe(0x17)
      expect(m.get(dying.pPath, D2DynamicPathStrc.nNewDirection)).toBe(0x17)
    })

    it('forwards modeChangeExtra through KernelMonsterAiBridge113c.startMode', () => {
      const { m, pGame } = createFixture()
      const mon = allocUnit(m, pGame, 1, 1, 20, 50, 50, 1)
      const seen: Array<{ pt: number | undefined; clr: number | undefined; extra: MonsterModeChangeExtra113c | undefined }> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, _md, _t, _x, _y, pt, clr, extra) => {
          seen.push({ pt, clr, extra })
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      MONSTER_StartMode113c(m, pGame, mon.pUnit, 8, 0, 55, 55, 0x65, 0, false, {
        bDeathFlags: 3,
        nVelOverride: 60,
        bNewDist: 9,
      })
      expect(seen).toEqual([
        { pt: 0x65, clr: 0, extra: { bDeathFlags: 3, nVelOverride: 60, bNewDist: 9 } },
      ])
    })

    it('MONSTER_IsContinuousMode113c reads live MonStats2[wMonStatsEx]+0x104+(mode>>3) when hydrated and falls back when unhydrated', () => {
      // Hydrated: custom wMonStatsEx indirection + override static map
      const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture(128, true)
      // Class 1 points to MonStats2 index 7 with A1mv (bit 4) and S1mv (bit 8 -> +0x105 bit 0)
      m.setU16((pMonStatsTxt + 1 * 0x1a8 + 0x18) >>> 0, 7)
      m.setU8((pMonStats2Txt + 7 * 0x134 + 0x104) >>> 0, 0x10)
      m.setU8((pMonStats2Txt + 7 * 0x134 + 0x105) >>> 0, 0x01)
      const mon1 = allocUnit(m, pGame, 1, 1, 30, 50, 50, 1)
      expect(MONSTER_IsContinuousMode113c(m, mon1.pUnit, 4)).toBe(true)
      expect(MONSTER_IsContinuousMode113c(m, mon1.pUnit, 5)).toBe(false)
      expect(MONSTER_IsContinuousMode113c(m, mon1.pUnit, 8)).toBe(true)
      expect(MONSTER_IsContinuousMode113c(m, mon1.pUnit, 9)).toBe(false)
      // Flip bit off live -> immediately observed
      m.setU8((pMonStats2Txt + 7 * 0x134 + 0x104) >>> 0, 0x00)
      expect(MONSTER_IsContinuousMode113c(m, mon1.pUnit, 4)).toBe(false)

      // Class 110 (vulture1) is 0x0300 in static map, but live MonStats2+0x105=0 -> must return false!
      const vulture = allocUnit(m, pGame, 1, 110, 31, 50, 50, 1)
      m.setU8((pMonStats2Txt + 110 * 0x134 + 0x105) >>> 0, 0x00)
      expect(MONSTER_IsContinuousMode113c(m, vulture.pUnit, 8)).toBe(false)
      m.setU8((pMonStats2Txt + 110 * 0x134 + 0x105) >>> 0, 0x02)
      expect(MONSTER_IsContinuousMode113c(m, vulture.pUnit, 8)).toBe(false)
      expect(MONSTER_IsContinuousMode113c(m, vulture.pUnit, 9)).toBe(true)

      // Unhydrated: falls back to static MONSTATS2_MOVE_FLAGS_BY_HCIDX_113C
      const unhyd = createFixture(0, false)
      const vultureU = allocUnit(unhyd.m, unhyd.pGame, 1, 110, 32, 50, 50, 1)
      const mon1U = allocUnit(unhyd.m, unhyd.pGame, 1, 1, 33, 50, 50, 1)
      expect(MONSTER_IsContinuousMode113c(unhyd.m, vultureU.pUnit, 8)).toBe(true)
      expect(MONSTER_IsContinuousMode113c(unhyd.m, mon1U.pUnit, 4)).toBe(false)
    })

    it('non-hydrated Memory113c branch defaults pathTypeArg=0 to 0x64 (non-continuous) or 0x65 (continuous)', () => {
      const { m, pGame, pMonStats2Txt } = createFixture()
      const monNoMv = allocUnit(m, pGame, 1, 1, 40, 50, 50, 1)
      const monMv = allocUnit(m, pGame, 1, 2, 41, 50, 50, 1)
      m.setU8((pMonStats2Txt + 1 * 0x134 + 0x104) >>> 0, 0x00)
      m.setU8((pMonStats2Txt + 2 * 0x134 + 0x104) >>> 0, 0x10) // A1mv=1

      MONSTER_StartMode113c(m, pGame, monNoMv.pUnit, 4, 0, 52, 50) // pathTypeArg omitted -> 0 -> 0x64
      expect(m.get(monNoMv.pPath, D2DynamicPathStrc.dwPathType)).toBe(0)
      expect(m.u32((pGame + 0x1d70) >>> 0)).toBe(1)
      expect(m.u32((pGame + 0x1db4) >>> 0)).toBe(0)

      MONSTER_StartMode113c(m, pGame, monMv.pUnit, 4, 0, 52, 50, 0, 1, false, { bNewDist: 11 }) // 0 -> 0x65 -> 0x0D
      expect(m.get(monMv.pPath, D2DynamicPathStrc.dwPathType)).toBe(0x0d)
      expect(m.get(monMv.pPath, D2DynamicPathStrc.nDistMax)).toBe(11)
      expect(m.u32((pGame + 0x1d74) >>> 0)).toBe(1)
      expect(m.u32((pGame + 0x1db4) >>> 0)).toBe(1)
    })
  })

  describe('#2136 (05c): remove abortedMoving bypass, Vulture 0x6E retry, null-entry 0x6FC950F0, footprint gate', () => {
    it('Walk(2) and Run(15) with 0 path points flow through pfnStart (0x6FC94C60/0x6FC94C30) -> Neutral(1) fallback', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)

      // Walk (mode 2) with no room -> 0 path points
      const walker = allocUnit(m, pGame, 1, 1, 50, 100, 100, 4, pMonStatsTxt)
      m.setU32((walker.pSkills + 0x10) >>> 0, 0x12340000)
      beginVaTrace113c()
      const okWalk = MONSTER_StartMode113c(world, walker.pUnit, 2, 0, 105, 100, 0x65, 0)
      const walkHits = endVaTrace113c()
      expect(okWalk).toBe(false)
      expect(walkHits.has('D2Game:0x6FC94C60')).toBe(true)
      expect(walkHits.has('D2Game:0x6FC94E60')).toBe(true)
      expect(m.u32((walker.pUnit + 0x10) >>> 0)).toBe(1)
      expect((m.u32((walker.pUnit + 0xc4) >>> 0) & 0x80000) !== 0).toBe(true)
      expect(m.u32((walker.pSkills + 0x10) >>> 0)).toBe(0) // cleared on startOk===0 even with bClearUsedSkill=0

      // Run (mode 15) with 0 path points
      const runner = allocUnit(m, pGame, 1, 1, 51, 100, 100, 4, pMonStatsTxt)
      beginVaTrace113c()
      const okRun = MONSTER_StartMode113c(world, runner.pUnit, 15, 0, 105, 100, 0x65, 1)
      const runHits = endVaTrace113c()
      expect(okRun).toBe(false)
      expect(runHits.has('D2Game:0x6FC94C30')).toBe(true)
      expect(runHits.has('D2Game:0x6FC94E60')).toBe(true)
      expect(m.u32((runner.pUnit + 0x10) >>> 0)).toBe(1)
    })

    it('continuous S1(8) with 0 path points reaches 0x6FC95510: Vulture (baseId=0x6E) retries and succeeds, non-Vulture falls back to Neutral(1)', () => {
      const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture(128, true)
      const world = createMinimalSliceWorld(m, pGame)
      // Enable S1mv (bit 8 -> +0x105 bit 0) for both vulture (110, baseId=0x6E) and non-vulture (1, baseId=1)
      m.setU8((pMonStats2Txt + 110 * 0x134 + 0x105) >>> 0, 0x01)
      m.setU8((pMonStats2Txt + 1 * 0x134 + 0x105) >>> 0, 0x01)

      const vulture = allocUnit(m, pGame, 1, 110, 52, 100, 100, 1, pMonStatsTxt)
      beginVaTrace113c()
      const okVult = MONSTER_StartMode113c(world, vulture.pUnit, 8, 0, 106, 100, 0x65, 1)
      const vultHits = endVaTrace113c()
      expect(vultHits.has('D2Game:0x6FC95510')).toBe(true)
      expect(okVult).toBe(true)
      expect(m.u32((vulture.pUnit + 0x10) >>> 0)).toBe(8)

      const nonVult = allocUnit(m, pGame, 1, 1, 53, 100, 100, 1, pMonStatsTxt)
      beginVaTrace113c()
      const okOther = MONSTER_StartMode113c(world, nonVult.pUnit, 8, 0, 106, 100, 0x65, 1)
      const otherHits = endVaTrace113c()
      expect(otherHits.has('D2Game:0x6FC95510')).toBe(true)
      expect(otherHits.has('D2Game:0x6FC94E60')).toBe(true)
      expect(okOther).toBe(false)
      expect(m.u32((nonVult.pUnit + 0x10) >>> 0)).toBe(1)
    })

    it('entry === null (mode=16 or unknown classId) invokes MONSTER_NullModeEventFallback113c (0x6FC950F0) instead of throwing', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 54, 100, 100, 4, pMonStatsTxt)
      m.setU32((mon.pSkills + 0x10) >>> 0, 0xabcdef01)
      beginVaTrace113c()
      const ok = MONSTER_StartMode113c(world, mon.pUnit, 16, 0, 100, 100, 0x64, 1)
      const hits = endVaTrace113c()
      expect(ok).toBe(false)
      expect(hits.has('D2Game:0x6FC950F0')).toBe(true)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(1)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)

      // Out-of-range classId (no MonStatsRow113c) also cleanly hits 0x6FC950F0 without RangeError
      const unknownMon = allocUnit(m, pGame, 1, 9999, 55, 100, 100, 4)
      beginVaTrace113c()
      const okUnk = MONSTER_StartMode113c(world, unknownMon.pUnit, 16, 0, 100, 100, 0x64, 1)
      const unkHits = endVaTrace113c()
      expect(okUnk).toBe(false)
      expect(unkHits.has('D2Game:0x6FC950F0')).toBe(true)
    })

    it('adds unit collision footprint (D2Common:0x6FD859D0) on MonsterSliceWorld when pRoom is mapped even without hasFullDrlg', () => {
      const { m, pGame, pMonStatsTxt } = createFixture()
      const world = createMinimalSliceWorld(m, pGame) // hasFullDrlg === undefined
      const pRoom = allocRoom(m, 96, 96, 16, 16)
      const mon = allocUnit(m, pGame, 1, 1, 56, 100, 100, 1, pMonStatsTxt)
      m.set(mon.pPath, D2DynamicPathStrc.pRoom, pRoom)

      beginVaTrace113c()
      MONSTER_StartMode113c(world, mon.pUnit, 4, 0, 102, 100, 0x64, 1)
      const hits = endVaTrace113c()
      expect(hits.has('D2Common:0x6FD859D0')).toBe(true)
    })
  })

  describe('#2139 (05d): non-hydrated Memory113c branch lifecycle parity with D2Game:0x6FC95E10', () => {
    it('enforces STATE_uninterruptable (0x36), footprint, target+stepDist(0x14), dwFlags|=0x80000, bClearUsedSkill, scheduleEvents, and null-entry fallback', () => {
      const { m, pGame, pMonStats2Txt } = createFixture()
      const pRoom = allocRoom(m, 96, 96, 16, 16)
      const mon = allocUnit(m, pGame, 1, 1, 60, 100, 100, 1)
      const foe = allocUnit(m, pGame, 0, 0, 61, 104, 102, 1)
      m.set(mon.pPath, D2DynamicPathStrc.pRoom, pRoom)

      // (1) mMode !== 3: footprint, PATH_SetTargetUnit, PATH_SetStepDistance(0x14), dwFlags|=0x80000, bClearUsedSkill=0 preserves skill
      m.setU32((mon.pSkills + 0x10) >>> 0, 0xfeedface)
      beginVaTrace113c()
      const ok1 = MONSTER_StartMode113c(m, pGame, mon.pUnit, 4, foe.pUnit, 0, 0, 0x64, 0)
      const hits1 = endVaTrace113c()
      expect(ok1).toBe(1)
      expect(hits1.has('D2Common:0x6FD859D0')).toBe(true)
      expect(m.get(mon.pPath, D2DynamicPathStrc.pTargetUnit)).toBe(foe.pUnit)
      expect(m.u8((mon.pPath + 0x94) >>> 0)).toBe(0x14)
      expect((m.u32((mon.pUnit + 0xc4) >>> 0) & 0x80000) !== 0).toBe(true)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0xfeedface)

      // (2) bClearUsedSkill=1 clears pUsedSkill; pTarget=0 calls PATH_SetTargetPos
      MONSTER_StartMode113c(m, pGame, mon.pUnit, 4, 0, 107, 109, 0x64, 1)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0)
      expect(m.get(mon.pPath, D2DynamicPathStrc.pTargetUnit)).toBe(0)
      expect(m.get(mon.pPath, D2DynamicPathStrc.wTargetX)).toBe(107)
      expect(m.get(mon.pPath, D2DynamicPathStrc.wTargetY)).toBe(109)

      // (3) scheduleEvents === 0 (mode 10 S3) suppresses Event 0 even when live S3mv bit (1<<10) is set!
      m.setU8((pMonStats2Txt + 1 * 0x134 + 0x105) >>> 0, 0x04) // bit 10 = S3mv
      expect(MONSTER_IsContinuousMode113c(m, mon.pUnit, 10)).toBe(true)
      MONSTER_StartMode113c(m, pGame, mon.pUnit, 10, 0, 107, 109, 0x64, 1)
      expect(listActiveUnitEventTypes(m, mon.pUnit)).toEqual([])

      // (4) entry === null (mode 16) invokes 0x6FC950F0 and returns 0
      beginVaTrace113c()
      const okNull = MONSTER_StartMode113c(m, pGame, mon.pUnit, 16, 0, 100, 100, 0x64, 1)
      const nullHits = endVaTrace113c()
      expect(okNull).toBe(0)
      expect(nullHits.has('D2Game:0x6FC950F0')).toBe(true)

      // (5) STATE_uninterruptable (0x36) throws MonsterMode.cpp:0x753 assert
      const pListEx = STATLIST_CreateEx113c(m, mon.pUnit, 0, pGame, 0)
      m.set(mon.pUnit, D2UnitStrc.pStatListEx, pListEx)
      STATES_ToggleGfxStateFlag113c(m, mon.pUnit, 0x36, 1)
      expect(() => MONSTER_StartMode113c(m, pGame, mon.pUnit, 4, foe.pUnit, 0, 0, 0x64, 1)).toThrow(
        /MonsterMode\.cpp/,
      )
    })
  })

  describe('#2139 (0x6FC959B0 & 0x6FC959F0): step handlers, sandleaper1 (0x4E) gate, and injected canonical 0x6FD01930', () => {
    it('exports VA_MONSTER_STEP_SKILL3_113C (0x6FC959B0) and VA_MONSTER_STEP_DEATH_113C (0x6FC959F0) from replay-kernel', () => {
      expect(VA_MONSTER_STEP_SKILL3_113C).toBe(0x6fc959b0)
      expect(VA_MONSTER_STEP_DEATH_113C).toBe(0x6fc959f0)
    })

    it('0x6FC959B0 invokes injected canonical MONSTER_StepPath113c (0x6FD01930) and enters mode 11 when anim finishes', () => {
      const { m, pGame } = createFixture()
      const world = createMinimalSliceWorld(m, pGame)
      const mon = allocUnit(m, pGame, 1, 1, 70, 100, 100, 10)
      m.set(mon.pUnit, D2UnitStrc.dwFramePrecise, 0x100)
      m.set(mon.pUnit, D2UnitStrc.dwFrameCountPrecise, 0x400)
      m.set(mon.pUnit, D2UnitStrc.wAnimSpeed, 0x100)

      let stepCalls = 0
      const stepCb: MonsterStepPathCallback113c = (_mem, _pg, pu) => {
        stepCalls++
        return MONSTER_StepPath113c(world, pu)
      }

      beginVaTrace113c()
      expect(MONMODE_StepPathAndAdvanceToMode11_6FC959B0_113c(m, pGame, mon.pUnit, stepCb)).toBe(1)
      const hits = endVaTrace113c()
      expect(stepCalls).toBe(1)
      expect(hits.has('D2Game:0x6FC959B0')).toBe(true)
      expect(hits.has('D2Game:0x6FD01930')).toBe(true)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(10)

      // Advance to completion (0x200 + 0x100 = 0x300; 0x300 + 0x100 >= 0x400) -> mode 11 (0x0B)
      m.set(mon.pUnit, D2UnitStrc.dwFramePrecise, 0x200)
      expect(MONMODE_StepPathAndAdvanceToMode11_6FC959B0_113c(m, pGame, mon.pUnit, stepCb)).toBe(1)
      expect(stepCalls).toBe(2)
      expect(m.u32((mon.pUnit + 0x10) >>> 0)).toBe(0x0b)
    })

    it('0x6FC959F0 steps path via 0x6FD01930 only for baseId=0x4E (sandleaper1), otherwise immediately enters mode 12 (DEAD)', () => {
      const { m, pGame } = createFixture(128, true)
      const world = createMinimalSliceWorld(m, pGame)
      let stepCalls = 0
      const stepCb: MonsterStepPathCallback113c = (_mem, _pg, pu) => {
        stepCalls++
        return MONSTER_StepPath113c(world, pu)
      }

      // sandleaper1 (baseId == 0x4E = 78): steps path and waits for anim finish
      const leaper = allocUnit(m, pGame, 1, 0x4e, 71, 100, 100, 0)
      m.set(leaper.pUnit, D2UnitStrc.dwFramePrecise, 0x100)
      m.set(leaper.pUnit, D2UnitStrc.dwFrameCountPrecise, 0x400)
      m.set(leaper.pUnit, D2UnitStrc.wAnimSpeed, 0x100)
      beginVaTrace113c()
      expect(MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c(m, pGame, leaper.pUnit, stepCb)).toBe(1)
      const hits = endVaTrace113c()
      expect(stepCalls).toBe(1)
      expect(hits.has('D2Game:0x6FC959F0')).toBe(true)
      expect(hits.has('D2Game:0x6FD01930')).toBe(true)
      expect(m.u32((leaper.pUnit + 0x10) >>> 0)).toBe(0)

      m.set(leaper.pUnit, D2UnitStrc.dwFramePrecise, 0x200)
      expect(MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c(m, pGame, leaper.pUnit, stepCb)).toBe(1)
      expect(stepCalls).toBe(2)
      expect(m.u32((leaper.pUnit + 0x10) >>> 0)).toBe(0x0c)

      // Non-0x4E monster (baseId == 1): skips stepPath and enters mode 12 immediately
      const zombie = allocUnit(m, pGame, 1, 1, 72, 100, 100, 0)
      m.set(zombie.pUnit, D2UnitStrc.dwFramePrecise, 0x100)
      m.set(zombie.pUnit, D2UnitStrc.dwFrameCountPrecise, 0x400)
      m.set(zombie.pUnit, D2UnitStrc.wAnimSpeed, 0x100)
      expect(MONMODE_StepPathOrFinishToDeadMode12_6FC959F0_113c(m, pGame, zombie.pUnit, stepCb)).toBe(1)
      expect(stepCalls).toBe(2)
      expect(m.u32((zombie.pUnit + 0x10) >>> 0)).toBe(0x0c)
    })
  })

  describe('Class-of-bug sweep regressions: SKILLS_SetUsedSkill113c, 0x6FCCFAB0, 0x6FCC6530/0x6FCC7290, Izual castHooks', () => {
    it('SKILLS_SetUsedSkill113c delegates to canonical D2Common.#11103 (0x6FD803E0) and is null-safe on pUnit=0', () => {
      const { m, pGame } = createFixture()
      const mon = allocUnit(m, pGame, 1, 1, 80, 50, 50, 1)

      beginVaTrace113c()
      SKILLS_SetUsedSkill113c(m, 0, 0x1111)
      expect(endVaTrace113c().has('D2Common:0x6FD803E0')).toBe(false)

      beginVaTrace113c()
      SKILLS_SetUsedSkill113c(m, mon.pUnit, 0x22223333)
      const hits = endVaTrace113c()
      expect(hits.has('D2Common:0x6FD803E0')).toBe(true)
      expect(m.u32((mon.pSkills + 0x10) >>> 0)).toBe(0x22223333)
    })

    it('0x6FCCFAB0 (MONSTER_InitPlacedMonsterPathAndMode113c) writes nX/nY at +0x0C/+0x10 without clobbering +0x15 bPathType', () => {
      const m = new SparseMemory113c()
      hydrateD2GameMonsterTablesIntoMemory113c(m)
      const pBitMasks = m.alloc(32 * 4) >>> 0
      for (let i = 0; i < 32; i++) m.setU32((pBitMasks + i * 4) >>> 0, (1 << i) >>> 0)
      m.setU32(D2GAME_IAT_GDW_BITMASKS, pBitMasks)
      m.setU32(0x6fdd90b0, pBitMasks)
      const pGame = m.alloc(0x2000) >>> 0
      EVENT_InitTimerQueue113c(m, pGame)
      const pTables = m.u32(D2COMMON_SGPT_DATATABLES) >>> 0
      const pMonStatsTxt = m.u32((pTables + 0xa78) >>> 0) >>> 0
      // Use unit mode 0 (DT) or 1 (NU): mode 0 skips weapon composit lookup and keeps +0x15=0x64
      const mon = allocUnit(m, pGame, 1, 1, 81, 50, 50, 0, pMonStatsTxt)
      const seen: Array<{ x: number; y: number; pt: number | undefined; clr: number | undefined; extra: MonsterModeChangeExtra113c | undefined }> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, _md, _t, x, y, pt, clr, extra) => {
          seen.push({ x, y, pt, clr, extra })
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      // x=0x1234 has high byte 0x12; previously writing x to sp+0x14 corrupted sp+0x15 to 0x12!
      MONSTER_InitPlacedMonsterPathAndMode113c(m, mon.pUnit, pGame, 0x1234, 0x5678)
      expect(seen).toEqual([
        { x: 0x1234, y: 0x5678, pt: 0x64, clr: 1, extra: { bDeathFlags: 0, nVelOverride: 0, bNewDist: 0 } },
      ])
    })

    it('0x6FCC6530 and 0x6FCC7290 forward live bPathType (0x64/0x65) from MonStats2+0x104 bit 4 and bClearUsedSkill=1', () => {
      for (const fn of [MONAI_MeleeAndRangedSkillThink_6FCC6530_113c, MONAI_PutridDefilerThink_6FCC7290_113c]) {
        for (const [mvBit, expectedPt] of [
          [0x00, 0x64],
          [0x10, 0x65],
        ] as const) {
          const { m, pGame, pMonStatsTxt, pMonStats2Txt } = createFixture()
          m.setU8((pMonStats2Txt + 3 * 0x134 + 0x104) >>> 0, mvBit)
          const mon = allocUnit(m, pGame, 1, 3, 82, 50, 50, 1, pMonStatsTxt)
          const foe = allocUnit(m, pGame, 0, 0, 83, 51, 50, 1)
          const pAiParam = m.alloc(0x30) >>> 0
          m.setU32(pAiParam, mon.pAiCtrl)
          m.setU32((pAiParam + 0x08) >>> 0, foe.pUnit)
          m.setU32((pAiParam + 0x14) >>> 0, 1)
          m.setU32((pAiParam + 0x18) >>> 0, 1) // bInMelee = 1
          m.setU32((pAiParam + 0x1c) >>> 0, (pMonStatsTxt + 3 * 0x1a8) >>> 0)

          const calls: Array<[number, number | undefined, number | undefined]> = []
          registerKernelMonsterAiBridge113c(m, {
            startMode: (_u, md, _t, _x, _y, pt, clr) => {
              calls.push([md, pt, clr])
              return 1
            },
            stall: () => {},
            idleWander: () => 0,
          })
          fn(m, pGame, mon.pUnit, pAiParam)
          expect(calls).toEqual([[4, expectedPt, 1]])
        }
      }
    })

    it('0x6FC9EA10 (Izual) castHooks preserves bClearUsedSkill=0 from AI_CastSkillWithMode113c and forwards live +0x15', () => {
      const { m, pGame, pMonStatsTxt, pMonStats2Txt, pSkillsTxt } = createFixture()
      const pStats = (pMonStatsTxt + 5 * 0x1a8) >>> 0
      m.setU16((pStats + 0x62) >>> 0, 100) // aip3 = 100% cast chance
      m.setU16((pStats + 0x170) >>> 0, 2) // wSkill1 = 2
      m.setU8((pStats + 0x180) >>> 0, 8) // bMode1 = 8 (S1)
      m.setU8((pMonStats2Txt + 5 * 0x134 + 0x105) >>> 0, 0x01) // S1mv = 1 -> 0x65

      const mon = allocUnit(m, pGame, 1, 5, 84, 50, 50, 1, pMonStatsTxt)
      const foe = allocUnit(m, pGame, 0, 0, 85, 55, 50, 1)
      // Attach skill ID 2 to mon->pSkills->pFirstSkill
      const pSkillNode = m.alloc(0x40) >>> 0
      m.setU32(pSkillNode, (pSkillsTxt + 2 * 0x23c) >>> 0)
      m.setU32((pSkillNode + 0x28) >>> 0, 1) // dwLevel = 1
      m.setU32(mon.pSkills, pSkillNode)

      // Mark Plains of Despair quest entered (ebp+0x14=1), stall=0, cooldown=0
      m.setU32((mon.pAiCtrl + 0x14) >>> 0, 1)
      const pAiParam = m.alloc(0x30) >>> 0
      m.setU32(pAiParam, mon.pAiCtrl)
      m.setU32((pAiParam + 0x08) >>> 0, foe.pUnit)
      m.setU32((pAiParam + 0x14) >>> 0, 5) // nDist = 5 < 10
      m.setU32((pAiParam + 0x18) >>> 0, 0) // bCombat = 0
      m.setU32((pAiParam + 0x1c) >>> 0, pStats)

      const calls: Array<[number, number | undefined, number | undefined]> = []
      registerKernelMonsterAiBridge113c(m, {
        startMode: (_u, md, _t, _x, _y, pt, clr) => {
          calls.push([md, pt, clr])
          return 1
        },
        stall: () => {},
        idleWander: () => 0,
      })
      AI_Thinker_Izual_6FC9EA10_113c(m, pGame, mon.pUnit, pAiParam)
      expect(calls).toEqual([[8, 0x65, 0]])
    })
  })
})
