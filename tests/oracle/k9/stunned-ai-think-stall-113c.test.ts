/**
 * Issue `#2222` regression tests: `STATE_STUNNED` (`0x15`) AI-think stall cadence and
 * mode-transition parity against Diablo II: Lord of Destruction v1.13c `D2Game.dll`
 * (`0x6FCBD3B0` -> `0x6FCBCD90` -> `0x6FD122C0`, `0x6FC94E60`, `0x6FC95E10`, `0x6FC96BF0`,
 * `0x6FCFCC20`).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { SKILLS_GetUsedSkill113c } from '../../../src/server/common/skills.ts'
import {
  STATLIST_CreateEx113c,
  STATLIST_GetExpireFrame113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATES_CheckState113c,
  STATES_ToggleState113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNIT_MONSTER,
  UNITS_Create113c,
  UNITS_GetRoom113c,
} from '../../../src/server/common/unit.ts'
import { SUNITDMG_FreeAttackerCombatList113c } from '../../../src/server/game/ai-fallen-113c.ts'
import { GAME_Create113c } from '../../../src/server/game/game-strc.ts'
import { MONSTER_Event12_ExpireTimedStats113c } from '../../../src/server/game/k2-gap-melee-dot-113c.ts'
import { isSgptDataTablesLoaded113c } from '../../../src/server/game/k2-real-itemdrop-113c.ts'
import {
  AI_DispatchTargetByAiFlag113c,
  AI_Stall113c,
  MONSTER_EndToAiOrNeutral113c,
  MONSTER_StartMode113c,
  SUNITDMG_ApplyStunEffect113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  AI_RunMonsterAI113c,
  EVENT_UpdatePartition113c,
  MON_EVENT_AI_THINK,
  MON_EVENT_MODE_END,
  MON_EVENT_MODE_STEP,
  MONSTER_DispatchEvent113c,
  MONSTER_StartNeutral113c,
  STATE_STUNNED_113C,
  UNITFLAG_DEAD_113C,
  registerFreeAttackerCombatList113c,
  registerMonsterAiPipeline113c,
  type MonsterAiPipelineHooks113c,
} from '../../../src/server/game/monster-events.ts'
import {
  ensureKernelRuntimeHooksRegistered113c,
  hydrateSnapshotKernelTables113c,
  type FallenSliceWorld113c,
} from '../../../src/server/game/replay-kernel-113c.ts'
import {
  EVENT_DeleteEventByType113c,
  EVENT_FLAG_DEFERRED_FREE,
  EVENT_SetEventFull113c,
} from '../../../src/server/game/timer-wheel.ts'
import { AI_RogueTownMem113c } from '../../../src/server/game/town-npc-ai-113c.ts'
import {
  AI_AcquireOrValidateCombatTarget113c,
  AI_HandleStunDoorOrLeaderFollow113c,
} from '../../../src/server/game/town-runtime-gap-113c.ts'
import {
  D2AiGeneralStrc,
  D2AiGeneralStrc_SIZE,
  D2DynamicPathStrc,
  D2EventStrc,
  D2GameStrc,
  D2MonsterDataStrc,
  D2MonsterDataStrc_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c, type Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import { ensureReplayHydrationAssetsLoaded113c } from '../../../tools/oracle/kern-replay/replay-113c.ts'

const STATE_FREEZE_113C = 1
const EVENT_TIMED_STATS_113C = 12
const UNITFLAG_MONMODEISCHANGING = 0x00080000
const SENTINEL_USED_SKILL = 0x12340010
const SENTINEL_COORD_NODE = 0x12345678
const CLASS_THORNHULK2 = 128
const CLASS_CROWNEST1 = 206
const CLASS_DIABLO = 243
const D2GAME_IAT_SGPT_DATATABLES = 0x6fd1829c

interface SyntheticMonsterFixture {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly pUnit: number
  readonly pMonData: number
  readonly pAiGen: number
  readonly pSkills: number
}

function createSyntheticMonsterFixture(opts?: {
  readonly frame?: number
  readonly classId?: number
  readonly mode?: number
  readonly withAiGeneral?: boolean
  readonly usedSkill?: number
  readonly withStubMonTables?: boolean
  readonly aidel?: number
}): SyntheticMonsterFixture {
  const frame = opts?.frame ?? 500
  const classId = opts?.classId ?? CLASS_THORNHULK2
  const mode = opts?.mode ?? 3
  const withAiGeneral = opts?.withAiGeneral ?? true
  const usedSkill = opts?.usedSkill ?? SENTINEL_USED_SKILL
  const aidel = opts?.aidel ?? 15

  const m = new SparseMemory113c()
  const pGame = GAME_Create113c(m)
  m.set(pGame, D2GameStrc.dwGameFrame, frame >>> 0)

  const pUnit = UNITS_Create113c(m, UNIT_MONSTER, classId, 100, pGame)
  const pMonData = m.alloc(D2MonsterDataStrc_SIZE)
  let pMonStatsTxt = m.alloc(0x1a8)
  m.setU8((pMonStatsTxt + 0x4f) >>> 0, aidel & 0xff)

  if (opts?.withStubMonTables) {
    const pTablesSlot = m.alloc(4)
    const pTables = m.alloc(0xb00)
    const nMonStats = classId + 1
    const pMonStatsBase = m.alloc(nMonStats * 0x1a8)
    const pMonStats2Base = m.alloc(0x134)
    pMonStatsTxt = (pMonStatsBase + classId * 0x1a8) >>> 0
    m.setU16((pMonStatsTxt + 0x18) >>> 0, 0) // wMonStatsEx -> index 0
    m.setU8((pMonStatsTxt + 0x4f) >>> 0, aidel & 0xff)
    m.setU32(D2GAME_IAT_SGPT_DATATABLES, pTablesSlot >>> 0)
    m.setU32(pTablesSlot, pTables >>> 0)
    m.setU32((pTables + 0xa78) >>> 0, pMonStatsBase >>> 0)
    m.setU32((pTables + 0xa80) >>> 0, nMonStats >>> 0)
    m.setU32((pTables + 0xa90) >>> 0, pMonStats2Base >>> 0)
    m.setU32((pTables + 0xa98) >>> 0, 1)
  }

  m.set(pMonData, D2MonsterDataStrc.pMonStatsTxt, pMonStatsTxt)
  let pAiGen = 0
  if (withAiGeneral) {
    pAiGen = m.alloc(D2AiGeneralStrc_SIZE)
    m.set(pAiGen, D2AiGeneralStrc.pfnThink, 0x6fca3130)
  }
  m.set(pMonData, D2MonsterDataStrc.pAiGeneral, pAiGen)
  m.set(pUnit, D2UnitStrc.pUnitData, pMonData)

  const pSkills = m.alloc(0x20)
  m.setU32((pSkills + 0x10) >>> 0, usedSkill >>> 0)
  m.set(pUnit, D2UnitStrc.pSkills, pSkills)
  m.set(pUnit, D2UnitStrc.dwAnimMode, mode >>> 0)
  m.set(pUnit, D2UnitStrc.dwFlags, 0)
  STATLIST_CreateEx113c(m, pUnit, 0, pGame)

  return { m, pGame, pUnit, pMonData, pAiGen, pSkills }
}

function getActiveUnitEventFrames(m: Memory113c, pUnit: number, eventType: number): number[] {
  const frames: number[] = []
  let node = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  let guard = 0
  while (node !== 0 && guard++ < 512) {
    const flags = m.get(node, D2EventStrc.fFlags) >>> 0
    if ((flags & EVENT_FLAG_DEFERRED_FREE) === 0 && (m.get(node, D2EventStrc.nType) | 0) === eventType) {
      frames.push(m.get(node, D2EventStrc.dwFrame) >>> 0)
    }
    node = m.get(node, D2EventStrc.pUnitNext) >>> 0
  }
  return frames.sort((a, b) => a - b)
}

function clearUnitEvents(m: Memory113c, pGame: number, pUnit: number, types: readonly number[]): void {
  for (const evType of types) {
    EVENT_DeleteEventByType113c(m, pGame, pUnit, evType, 0)
  }
}

function traceVas(fn: () => void): Set<string> {
  beginVaTrace113c()
  let hits: Set<string>
  try {
    fn()
  } finally {
    hits = endVaTrace113c()
  }
  return hits
}

function withUnhookedMonsterAiPipeline(fn: () => void): void {
  registerMonsterAiPipeline113c(undefined as unknown as MonsterAiPipelineHooks113c)
  try {
    fn()
  } finally {
    // Matches `src/server/game/town-runtime-gap-113c.ts` import-time registration.
    registerMonsterAiPipeline113c({
      handleStunDoorOrLeaderFollow: (m, pUnit, pGame, pAiTickArgs) =>
        AI_HandleStunDoorOrLeaderFollow113c(m, pUnit, pGame, pAiTickArgs),
      dispatchTargetByAiFlag: (m, pUnit, pAiTickArgs, pGame) =>
        (AI_DispatchTargetByAiFlag113c(m, pAiTickArgs, pUnit, pGame) as number) | 0,
      acquireOrValidateCombatTarget: (m, pAiTickArgs, pUnit, pGame) =>
        AI_AcquireOrValidateCombatTarget113c(m, pAiTickArgs, pUnit, pGame),
      runRogueTownAi: (m, pGame, pUnit, pAiTickArgs) =>
        AI_RogueTownMem113c(m, pGame, pUnit, pAiTickArgs),
    })
  }
}

function createHydratedTestWorld(classId = CLASS_THORNHULK2): {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pMonster: number
  readonly world: FallenSliceWorld113c
  readonly spawn: (cid: number, dx: number) => number
} {
  ensureKernelRuntimeHooksRegistered113c()
  const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
  const m = adapter.bridge.m as SparseMemory113c
  const pGame = adapter.bridge.pGame
  const pPlayer = adapter.handle.getPlayerPtr()
  const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
    classId,
    x: 4508,
    y: 4500,
    hp: 5000,
    maxHp: 5000,
  })
  const world = hydrateSnapshotKernelTables113c(m, pGame, 0)
  return {
    m,
    pGame,
    pPlayer,
    pMonster,
    world,
    spawn: (cid: number, dx: number) =>
      adapter.bridge.createKernelMonsterInRoom({
        classId: cid,
        x: 4500 + dx,
        y: 4504,
        hp: 5000,
        maxHp: 5000,
      }).pMonster,
  }
}

describe('[#2222] STATE_STUNNED (0x15) AI-think stall cadence & mode-transition parity', () => {
  beforeAll(() => {
    ensureReplayHydrationAssetsLoaded113c()
    ensureKernelRuntimeHooksRegistered113c()
  }, 60_000)

  describe('hooked MONSTER_DispatchEvent113c with onAiThink callback (0x6FCBD3B0 -> 0x6FCBCD90 -> 0x6FD122C0)', () => {
    it.each([
      { label: 'MONMODE_GETHIT (3)', mode: 3 },
      { label: 'MONMODE_WALK (2)', mode: 2 },
      { label: 'MONMODE_ATTACK1 (4)', mode: 4 },
    ])(
      'interrupts $label to NEUTRAL (1), clears pUsedSkill and Event 0/1, sets dwFlags|=0x80000, and stalls +3',
      ({ mode }) => {
        const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 933, mode })
        STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
        EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_MODE_STEP, 935, 0, 0, 0)
        EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_MODE_END, 939, 0, 0, 0)
        EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 978, 0, 0, 0)

        let aiCalls = 0
        const hits = traceVas(() => {
          MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
            onAiThink: () => {
              aiCalls++
            },
          })
        })

        expect({
          aiCalls,
          mode: m.get(pUnit, D2UnitStrc.dwAnimMode),
          usedSkill: SKILLS_GetUsedSkill113c(m, pUnit),
          modeChangingFlag: (m.get(pUnit, D2UnitStrc.dwFlags) & UNITFLAG_MONMODEISCHANGING) !== 0,
          ev0: getActiveUnitEventFrames(m, pUnit, MON_EVENT_MODE_STEP),
          ev1: getActiveUnitEventFrames(m, pUnit, MON_EVENT_MODE_END),
          ev2: getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK),
          hit6FCBCD90: hits.has('D2Game:0x6FCBCD90'),
          hit6FD122C0: hits.has('D2Game:0x6FD122C0'),
        }).toEqual({
          aiCalls: 0,
          mode: 1,
          usedSkill: 0,
          modeChangingFlag: true,
          ev0: [],
          ev1: [],
          ev2: [936],
          hit6FCBCD90: true,
          hit6FD122C0: true,
        })
      },
    )

    it('preserves pUsedSkill and dwFlags when already in MONMODE_NEUTRAL (1) and stalls +3', () => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 1522, mode: 1 })
      STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
      EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 1560, 0, 0, 0)

      let aiCalls = 0
      MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
        onAiThink: () => {
          aiCalls++
        },
      })

      expect({
        aiCalls,
        mode: m.get(pUnit, D2UnitStrc.dwAnimMode),
        usedSkill: SKILLS_GetUsedSkill113c(m, pUnit),
        modeChangingFlag: (m.get(pUnit, D2UnitStrc.dwFlags) & UNITFLAG_MONMODEISCHANGING) !== 0,
        ev2: getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK),
      }).toEqual({
        aiCalls: 0,
        mode: 1,
        usedSkill: SENTINEL_USED_SKILL,
        modeChangingFlag: false,
        ev2: [1525],
      })
    })

    it('still stalls +3 without throwing when pAiGeneral is 0', () => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({
        frame: 600,
        mode: 3,
        withAiGeneral: false,
      })
      STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
      EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_MODE_END, 608, 0, 0, 0)

      expect(() => {
        MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
          onAiThink: () => {},
        })
      }).not.toThrow()

      expect({
        mode: m.get(pUnit, D2UnitStrc.dwAnimMode),
        ev1: getActiveUnitEventFrames(m, pUnit, MON_EVENT_MODE_END),
        ev2: getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK),
      }).toEqual({
        mode: 1,
        ev1: [],
        ev2: [603],
      })
    })

    it('invokes onAiThink normally for a non-stunned monster', () => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 500, mode: 1 })
      let aiCalls = 0
      MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
        onAiThink: () => {
          aiCalls++
        },
      })

      expect(aiCalls).toBe(1)
      expect(m.get(pUnit, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(SKILLS_GetUsedSkill113c(m, pUnit)).toBe(SENTINEL_USED_SKILL)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([])
    })

    it.each([
      { label: 'MONMODE_DEATH (0)', mode: 0, flags: 0 },
      { label: 'MONMODE_DEAD (12)', mode: 12, flags: 0 },
      { label: 'UNITFLAG_DEAD on mode 1', mode: 1, flags: UNITFLAG_DEAD_113C },
    ])('keeps early exit untouched for stunned $label', ({ mode, flags }) => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 700, mode })
      m.set(pUnit, D2UnitStrc.dwFlags, flags >>> 0)
      STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)

      let aiCalls = 0
      MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
        onAiThink: () => {
          aiCalls++
        },
      })

      expect(aiCalls).toBe(0)
      expect(m.get(pUnit, D2UnitStrc.dwAnimMode)).toBe(mode)
      expect(SKILLS_GetUsedSkill113c(m, pUnit)).toBe(SENTINEL_USED_SKILL)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([])
    })
  })

  describe('unhooked fallback path (monsterAiPipelineHooks113c === undefined)', () => {
    it.each([
      { label: 'legacy onAiThink fallback', useMainPipeline: false },
      { label: 'AI_RunMonsterAI113c main pipeline (tablesLoaded)', useMainPipeline: true },
    ])(
      '$label: mode 3 -> 1 clears pUsedSkill and Event 0/1, sets dwFlags|=0x80000, and stalls +3',
      ({ useMainPipeline }) => {
        withUnhookedMonsterAiPipeline(() => {
          const { m, pGame, pUnit } = createSyntheticMonsterFixture({
            frame: 800,
            mode: 3,
            withStubMonTables: useMainPipeline,
          })
          STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
          EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_MODE_STEP, 802, 0, 0, 0)
          EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_MODE_END, 806, 0, 0, 0)
          EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 845, 0, 0, 0)

          let aiCalls = 0
          const hits = traceVas(() => {
            if (useMainPipeline) {
              AI_RunMonsterAI113c(m, pGame, pUnit)
            } else {
              MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
                onAiThink: () => {
                  aiCalls++
                },
              })
            }
          })

          expect({
            aiCalls,
            hit6FCBCD90: hits.has('D2Game:0x6FCBCD90'),
            mode: m.get(pUnit, D2UnitStrc.dwAnimMode),
            usedSkill: SKILLS_GetUsedSkill113c(m, pUnit),
            modeChangingFlag: (m.get(pUnit, D2UnitStrc.dwFlags) & UNITFLAG_MONMODEISCHANGING) !== 0,
            ev0: getActiveUnitEventFrames(m, pUnit, MON_EVENT_MODE_STEP),
            ev1: getActiveUnitEventFrames(m, pUnit, MON_EVENT_MODE_END),
            ev2: getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK),
          }).toEqual({
            aiCalls: 0,
            hit6FCBCD90: false,
            mode: 1,
            usedSkill: 0,
            modeChangingFlag: true,
            ev0: [],
            ev1: [],
            ev2: [803],
          })
        })
      },
    )

    it.each([
      { label: 'legacy onAiThink fallback', useMainPipeline: false },
      { label: 'AI_RunMonsterAI113c main pipeline (tablesLoaded)', useMainPipeline: true },
    ])(
      '$label: mode 1 preserves pUsedSkill, skips dwFlags|=0x80000, and stalls +3',
      ({ useMainPipeline }) => {
        withUnhookedMonsterAiPipeline(() => {
          const { m, pGame, pUnit } = createSyntheticMonsterFixture({
            frame: 810,
            mode: 1,
            withStubMonTables: useMainPipeline,
          })
          STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)

          const hits = traceVas(() => {
            if (useMainPipeline) {
              AI_RunMonsterAI113c(m, pGame, pUnit)
            } else {
              MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
                onAiThink: () => {},
              })
            }
          })

          expect({
            hit6FCBCD90: hits.has('D2Game:0x6FCBCD90'),
            mode: m.get(pUnit, D2UnitStrc.dwAnimMode),
            usedSkill: SKILLS_GetUsedSkill113c(m, pUnit),
            modeChangingFlag: (m.get(pUnit, D2UnitStrc.dwFlags) & UNITFLAG_MONMODEISCHANGING) !== 0,
            ev2: getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK),
          }).toEqual({
            hit6FCBCD90: false,
            mode: 1,
            usedSkill: SENTINEL_USED_SKILL,
            modeChangingFlag: false,
            ev2: [813],
          })
        })
      },
    )

    it('unhooked legacy fallback keeps early exit for MONMODE_DEATH (0) and MONMODE_DEAD (12)', () => {
      withUnhookedMonsterAiPipeline(() => {
        for (const mode of [0, 12]) {
          const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 820, mode })
          STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
          MONSTER_DispatchEvent113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 0, 0, {
            onAiThink: () => {},
          })
          expect(m.get(pUnit, D2UnitStrc.dwAnimMode)).toBe(mode)
          expect(SKILLS_GetUsedSkill113c(m, pUnit)).toBe(SENTINEL_USED_SKILL)
          expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([])
        }
      })
    })
  })

  describe('MONSTER_StartNeutral113c (0x6FC94E60) stunned cadence control', () => {
    it('schedules frame + 45 when stunned with no future Event 2, and preserves existing future Event 2', () => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 500, mode: 3 })
      STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)

      MONSTER_StartNeutral113c(m, pGame, pUnit)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([545])

      clearUnitEvents(m, pGame, pUnit, [MON_EVENT_AI_THINK])
      EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_AI_THINK, 507, 0, 0, 0)
      m.set(pUnit, D2UnitStrc.dwAnimMode, 3)
      MONSTER_StartNeutral113c(m, pGame, pUnit)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([507])
    })
  })

  describe('AI_DispatchTargetByAiFlag113c 3-arg fallback', () => {
    it.each([
      { label: 'stunned only -> +3', freeze: false, stun: true, expected: 503 },
      { label: 'frozen + stunned (freeze-first) -> +15', freeze: true, stun: true, expected: 515 },
      { label: 'frozen only -> +15', freeze: true, stun: false, expected: 515 },
    ])('tables unloaded: $label', ({ freeze, stun, expected }) => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 500, mode: 1 })
      expect(isSgptDataTablesLoaded113c(m)).toBe(false)
      if (freeze) STATES_ToggleState113c(m, pUnit, STATE_FREEZE_113C, true)
      if (stun) STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)

      AI_DispatchTargetByAiFlag113c(m, pGame, pUnit)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([expected])
    })

    it.each([
      { label: 'stunned only -> +3', freeze: false, stun: true, expected: 903 },
      { label: 'frozen + stunned (freeze-first) -> +15', freeze: true, stun: true, expected: 915 },
    ])('tables loaded with pAiGeneral === 0: $label', ({ freeze, stun, expected }) => {
      const { m, pGame, pMonster } = createHydratedTestWorld()
      expect(isSgptDataTablesLoaded113c(m)).toBe(true)
      m.set(pGame, D2GameStrc.dwGameFrame, 900)
      const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
      m.set(pMonData, D2MonsterDataStrc.pAiGeneral, 0)
      m.set(pMonster, D2UnitStrc.dwAnimMode, 1)
      clearUnitEvents(m, pGame, pMonster, [MON_EVENT_AI_THINK])
      if (freeze) STATES_ToggleState113c(m, pMonster, STATE_FREEZE_113C, true)
      if (stun) STATES_ToggleState113c(m, pMonster, STATE_STUNNED_113C, true)

      AI_DispatchTargetByAiFlag113c(m, pGame, pMonster)
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([expected])
    })

    it('keeps early exit untouched for MONMODE_DEATH (0) and MONMODE_DEAD (12)', () => {
      for (const mode of [0, 12]) {
        const { m, pGame, pUnit } = createSyntheticMonsterFixture({ frame: 500, mode })
        STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
        AI_DispatchTargetByAiFlag113c(m, pGame, pUnit)
        expect(m.get(pUnit, D2UnitStrc.dwAnimMode)).toBe(mode)
        expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual([])
      }
    })
  })

  describe('MONSTER_EndToAiOrNeutral113c non-world non-dllAbi fallback', () => {
    it.each([
      { label: 'stunned, no pending Event 2 -> +45', stun: true, existing: null, expected: [545] },
      { label: 'stunned, future Event 2 -> keep existing', stun: true, existing: 507, expected: [507] },
      { label: 'stunned, same-frame Event 2 -> +45', stun: true, existing: 500, expected: [500, 545] },
      { label: 'non-stunned, future Event 2 -> keep existing', stun: false, existing: 507, expected: [507] },
      { label: 'non-stunned, no pending Event 2 -> +aidel(15)', stun: false, existing: null, expected: [515] },
    ])('$label', ({ stun, existing, expected }) => {
      const { m, pGame, pUnit } = createSyntheticMonsterFixture({
        frame: 500,
        classId: CLASS_THORNHULK2,
        mode: 3, // MONMODE_GETHIT (non-inline)
      })
      if (stun) STATES_ToggleState113c(m, pUnit, STATE_STUNNED_113C, true)
      if (existing !== null) {
        if (existing <= 500) {
          m.set(pGame, D2GameStrc.dwGameFrame, (existing - 1) >>> 0)
        }
        EVENT_SetEventFull113c(m, pGame, pUnit, MON_EVENT_AI_THINK, existing, 0, 0, 0)
        m.set(pGame, D2GameStrc.dwGameFrame, 500)
      }

      MONSTER_EndToAiOrNeutral113c(m, pGame, pUnit)
      expect(m.get(pUnit, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(getActiveUnitEventFrames(m, pUnit, MON_EVENT_AI_THINK)).toEqual(expected)
    })
  })

  describe('timer-wheel +3 cadence, GH re-entry interruption, and Event 12 expiry ordering', () => {
    function makeMonsterDispatch(pMonster: number, onAi: (frame: number) => void) {
      return (
        m: Memory113c,
        pGame: number,
        pUnit: number,
        evType: number,
        arg14: number,
        arg18: number,
      ) => {
        if ((pUnit >>> 0) !== (pMonster >>> 0)) return
        MONSTER_DispatchEvent113c(m, pGame, pUnit, evType, arg14, arg18, {
          onAiThink: () => {
            onAi(m.get(pGame, D2GameStrc.dwGameFrame) >>> 0)
          },
          onOtherEvent: (mem, pg, pu, ev, _va, a1, a2) => {
            if (ev === EVENT_TIMED_STATS_113C) {
              MONSTER_Event12_ExpireTimedStats113c(mem, pg, pu, a1, a2)
            }
          },
        })
      }
    }

    it('polls F -> F+3 -> F+6 -> F+9, interrupts GH re-entry at F+8 on F+9, and wakes on F+12 after Event 12 at F+10', () => {
      const { m, pGame, pPlayer, pMonster, world } = createHydratedTestWorld()
      const startFrame = 100
      m.set(pGame, D2GameStrc.dwGameFrame, startFrame)
      clearUnitEvents(m, pGame, pMonster, [
        MON_EVENT_MODE_STEP,
        MON_EVENT_MODE_END,
        MON_EVENT_AI_THINK,
        EVENT_TIMED_STATS_113C,
      ])
      m.set(pMonster, D2UnitStrc.dwAnimMode, 1)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 10) // expires at 110
      expect(STATES_CheckState113c(m, pMonster, STATE_STUNNED_113C)).not.toBe(0)

      // Schedule from frame-1 so EVENT_SetEventFull113c does not clamp frame <= curFrame to curFrame+1.
      m.set(pGame, D2GameStrc.dwGameFrame, startFrame - 1)
      EVENT_SetEventFull113c(m, pGame, pMonster, MON_EVENT_AI_THINK, startFrame, 0, 0, 0)
      const aiFrames: number[] = []
      const dispatch = makeMonsterDispatch(pMonster, (f) => aiFrames.push(f))

      for (const f of [100, 103, 106]) {
        m.set(pGame, D2GameStrc.dwGameFrame, f)
        EVENT_UpdatePartition113c(m, pGame, 1, dispatch)
        expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([f + 3])
      }
      expect(aiFrames).toEqual([])

      // Re-enter MONMODE_GETHIT (3) at F+8 (108); pending Event 2 at 109 must survive.
      m.set(pGame, D2GameStrc.dwGameFrame, 108)
      MONSTER_StartMode113c(world, pMonster, 3, pPlayer, 0, 0, 0, 1)
      expect(m.get(pMonster, D2UnitStrc.dwAnimMode)).toBe(3)
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_MODE_END).length).toBeGreaterThan(0)
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([109])

      // F+9 (109): Event 2 interrupts GH -> NU, clears Event 1, reschedules Event 2 at 112.
      m.set(pGame, D2GameStrc.dwGameFrame, 109)
      EVENT_UpdatePartition113c(m, pGame, 1, dispatch)
      expect(m.get(pMonster, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_MODE_END)).toEqual([])
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([112])

      // F+10 (110): Event 12 expires STATE_STUNNED.
      m.set(pGame, D2GameStrc.dwGameFrame, 110)
      EVENT_UpdatePartition113c(m, pGame, 1, dispatch)
      expect(STATES_CheckState113c(m, pMonster, STATE_STUNNED_113C)).toBe(0)

      // F+12 (112): next +3 tick immediately invokes onAiThink.
      m.set(pGame, D2GameStrc.dwGameFrame, 112)
      EVENT_UpdatePartition113c(m, pGame, 1, dispatch)
      expect(aiFrames).toEqual([112])
    })

    it('runs AI immediately when same-frame Event 12 precedes Event 2', () => {
      const { m, pGame, pPlayer, pMonster } = createHydratedTestWorld()
      m.set(pGame, D2GameStrc.dwGameFrame, 200)
      clearUnitEvents(m, pGame, pMonster, [MON_EVENT_AI_THINK, EVENT_TIMED_STATS_113C])
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 5) // Event 12 @ 205
      EVENT_SetEventFull113c(m, pGame, pMonster, MON_EVENT_AI_THINK, 205, 0, 0, 0) // Event 2 @ 205

      const aiFrames: number[] = []
      m.set(pGame, D2GameStrc.dwGameFrame, 205)
      EVENT_UpdatePartition113c(m, pGame, 1, makeMonsterDispatch(pMonster, (f) => aiFrames.push(f)))
      expect(STATES_CheckState113c(m, pMonster, STATE_STUNNED_113C)).toBe(0)
      expect(aiFrames).toEqual([205])
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([])
    })

    it('stalls +3 when same-frame Event 2 precedes Event 12, then Event 12 clears stun', () => {
      const { m, pGame, pPlayer, pMonster } = createHydratedTestWorld()
      m.set(pGame, D2GameStrc.dwGameFrame, 200)
      clearUnitEvents(m, pGame, pMonster, [MON_EVENT_AI_THINK, EVENT_TIMED_STATS_113C])
      EVENT_SetEventFull113c(m, pGame, pMonster, MON_EVENT_AI_THINK, 205, 0, 0, 0) // Event 2 @ 205
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 5) // Event 12 @ 205

      const aiFrames: number[] = []
      m.set(pGame, D2GameStrc.dwGameFrame, 205)
      EVENT_UpdatePartition113c(m, pGame, 1, makeMonsterDispatch(pMonster, (f) => aiFrames.push(f)))
      expect(STATES_CheckState113c(m, pMonster, STATE_STUNNED_113C)).toBe(0)
      expect(aiFrames).toEqual([])
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([208])
    })
  })

  describe('SUNITDMG_ApplyStunEffect113c (0x6FCFCC20) bounds, immunity, and overwrite', () => {
    it('ignores non-positive stunLen, clamps hirelings to 13f and monsters/players to 250f, and respects boss/velocity-0 immunity', () => {
      const { m, pGame, pPlayer, pMonster, spawn } = createHydratedTestWorld()
      m.set(pGame, D2GameStrc.dwGameFrame, 300)

      // dwStunLen <= 0 is a no-op.
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 0)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, -5)
      expect(STATES_CheckState113c(m, pMonster, STATE_STUNNED_113C)).toBe(0)

      // Normal monster clamp -> 250f.
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 500)
      const pMonList = STATLIST_GetStatListFromUnitAndState113c(m, pMonster, STATE_STUNNED_113C)
      expect(pMonList).toBeGreaterThan(0)
      expect(STATLIST_GetExpireFrame113c(m, pMonList)).toBe(550)

      // Non-positive stunLen does not overwrite an active stun.
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 0)
      expect(STATLIST_GetExpireFrame113c(m, pMonList)).toBe(550)

      // Unconditional overwrite: shorter re-stun replaces longer expire frame.
      m.set(pGame, D2GameStrc.dwGameFrame, 302)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pMonster, 10)
      expect(STATLIST_GetExpireFrame113c(m, pMonList)).toBe(312)
      expect(getActiveUnitEventFrames(m, pMonster, EVENT_TIMED_STATS_113C)).toContain(312)

      // Player clamp -> 250f.
      m.set(pGame, D2GameStrc.dwGameFrame, 300)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pMonster, pPlayer, 500)
      const pPlrList = STATLIST_GetStatListFromUnitAndState113c(m, pPlayer, STATE_STUNNED_113C)
      expect(pPlrList).toBeGreaterThan(0)
      expect(STATLIST_GetExpireFrame113c(m, pPlrList)).toBe(550)

      // Hireling clamp -> 13f across all four hireling class IDs.
      for (const [idx, hireClassId] of [0x10f, 0x152, 0x167, 0x230].entries()) {
        const pHire = spawn(hireClassId, 12 + idx * 2)
        SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pHire, 100)
        const pHireList = STATLIST_GetStatListFromUnitAndState113c(m, pHire, STATE_STUNNED_113C)
        expect(pHireList, `hireling 0x${hireClassId.toString(16)}`).toBeGreaterThan(0)
        expect(STATLIST_GetExpireFrame113c(m, pHireList)).toBe(313)
      }

      // Boss and Velocity == 0 immunity.
      const pBoss = spawn(CLASS_DIABLO, 24)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pBoss, 100)
      expect(STATES_CheckState113c(m, pBoss, STATE_STUNNED_113C)).toBe(0)

      const pNest = spawn(CLASS_CROWNEST1, 26)
      SUNITDMG_ApplyStunEffect113c(m, pGame, pPlayer, pNest, 100)
      expect(STATES_CheckState113c(m, pNest, STATE_STUNNED_113C)).toBe(0)
    })
  })

  describe('replay-kernel bridge.stall preserveMonsterSameRoomCoordNode113c wrapping', () => {
    it.each([
      { label: 'hasFullDrlg=true, same room -> preserves coord node', fullDrlg: true, changeRoom: false, expectRestored: true },
      { label: 'hasFullDrlg=false, same room -> does not restore', fullDrlg: false, changeRoom: false, expectRestored: false },
      { label: 'hasFullDrlg=true, room changed -> does not restore', fullDrlg: true, changeRoom: true, expectRestored: false },
    ])('$label', ({ fullDrlg, changeRoom, expectRestored }) => {
      const { m, pGame, pMonster, world } = createHydratedTestWorld()
      const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
      const pPath = m.get(pMonster, D2UnitStrc.pPath) >>> 0
      const origRoom = UNITS_GetRoom113c(m, pMonster) >>> 0
      expect(pMonData).toBeGreaterThan(0)
      expect(pPath).toBeGreaterThan(0)
      expect(origRoom).toBeGreaterThan(0)

      const altRoom = m.alloc(0x80)
      const savedFullDrlg = world.hasFullDrlg
      world.hasFullDrlg = fullDrlg
      m.set(pGame, D2GameStrc.dwGameFrame, 400)
      m.set(pMonster, D2UnitStrc.dwAnimMode, 3)
      m.setU32((pMonData + 0x50) >>> 0, SENTINEL_COORD_NODE)
      clearUnitEvents(m, pGame, pMonster, [MON_EVENT_AI_THINK])

      let clearCalls = 0
      registerFreeAttackerCombatList113c((mem, pUnit, pg) => {
        if ((pUnit >>> 0) === (pMonster >>> 0)) {
          clearCalls++
          mem.setU32((pMonData + 0x50) >>> 0, 0)
          if (changeRoom) {
            mem.set(pPath, D2DynamicPathStrc.pRoom, altRoom)
          }
        }
        SUNITDMG_FreeAttackerCombatList113c(mem, pUnit, pg)
      })
      try {
        AI_Stall113c(m, pGame, pMonster, 3)
      } finally {
        registerFreeAttackerCombatList113c(SUNITDMG_FreeAttackerCombatList113c)
        if (savedFullDrlg === undefined) {
          delete world.hasFullDrlg
        } else {
          world.hasFullDrlg = savedFullDrlg
        }
      }

      expect(clearCalls).toBe(1)
      expect(m.get(pMonster, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(getActiveUnitEventFrames(m, pMonster, MON_EVENT_AI_THINK)).toEqual([403])
      expect(m.u32((pMonData + 0x50) >>> 0) >>> 0).toBe(expectRestored ? SENTINEL_COORD_NODE : 0)
    })
  })
})
