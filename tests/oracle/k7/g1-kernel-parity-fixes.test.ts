/**
 * `#2060` (Milestone #38 Group G1): focused regression tests pinning every 1.13c kernel & oracle
 * parity defect discovered and resolved during G1 real-DLL verification:
 *
 * 1. `SKILLS_SrvDo062` (`0x6FC6DAC0`) & `SKILLS_SrvDo063` (`0x6FC6DCD0`) store next target GUID in
 *    `pSkill->dwParam3` (`+0x20` via `D2Common.#10748`) without corrupting `pSkill->dwFlags` (`+0x0C`).
 * 2. `MONSTER_StartDeath113c` world branch runs `onMonsterArenaKillScore` unconditionally even when
 *    `UNITFLAG_NOEXP` (`0x04000000`) skips XP, and increments `pMonReg[lvl]->dwKills` (`+0x2D0`).
 * 3. `promotePackLeaderOnDeath113c` & `MONSTER_SetDeathPathAndAnim113c` check `pAiGen->wFlags (+0x08)`
 *    bits `0x01`/`0x02` (`D2Game:0x6FC9539C`): `SetBoss=1, BossXfer=0` dissolves minion leader refs
 *    (`0x6FC41040`, `dwLeaderId = 0xFFFFFFFF`), while `SetBoss=1, BossXfer=1` promotes (`0x6FC410D0`).
 * 4. Full-DRLG `GAME_UpdateGameFrame113c` masks `pAct` on Frame 1 (env `dwTicks === 1` at F2) and
 *    disarms deferred quest timers so `QUESTS_StepQuestTimers113c` increments `dwTimerTick` every 20 frames.
 * 5. `.d2s` `"JM"` item deserialization preserves save-file order for sequential `dwUnitId` (`1..N`).
 * 6. `compareOracleWithRecording` normalizes only post-NUL `Storm.#501 SStrCopy` stack residue inside
 *    `S2C 0x82` (`0x6FCAD040`) bytes `[+5..+20]` while keeping all semantic bytes strict.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { SKILLS_GetParam3113c, SKILLS_SetParam3113c } from '../../../src/server/common/skills.ts'
import {
  AIGENERAL_InitBossGroup113c,
  AIGENERAL_LinkMinionToLeader113c,
} from '../../../src/server/game/ai-fallen-113c.ts'
import { SUNIT_InsertServerUnit113c } from '../../../src/server/game/game-strc.ts'
import {
  MONSTER_SetDeathPathAndAnim113c,
  MONSTER_StartDeath113c,
  promotePackLeaderOnDeath113c,
  type MonsterSliceWorldLike113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { D2AiGeneralStrc, D2MonsterDataStrc, D2SkillStrc, D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { EVENT_InitTimerQueue113c } from '../../../src/server/game/timer-wheel.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { readPlayerInventoryItems } from '../../../tools/oracle/bot/kernel-observer.ts'
import { compareOracleWithRecording } from '../../../tools/oracle/import-play-recording.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

function allocPackMonster(
  m: SparseMemory113c,
  pGame: number,
  unitId: number,
  classId: number,
): { pUnit: number; pMonData: number; pAiGen: number } {
  const pUnit = m.alloc(0xf8) >>> 0
  const pMonData = m.alloc(0x80) >>> 0
  const pAiGen = m.alloc(0x40) >>> 0
  m.set(pUnit, D2UnitStrc.dwUnitType, 1)
  m.set(pUnit, D2UnitStrc.dwClassId, classId >>> 0)
  m.set(pUnit, D2UnitStrc.dwUnitId, unitId >>> 0)
  m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
  m.set(pUnit, D2UnitStrc.pUnitData, pMonData)
  m.set(pMonData, D2MonsterDataStrc.pAiGeneral, pAiGen)
  SUNIT_InsertServerUnit113c(m, pGame, pUnit)
  return { pUnit, pMonData, pAiGen }
}

describe('[#2060] G1 kernel & oracle parity regressions', () => {
  it('SKILLS_SetParam3 writes +0x20 without clobbering pSkill->dwFlags (+0x0C) and SrvDo062/063 use it', () => {
    const m = new SparseMemory113c()
    const pSkill = m.alloc(0x40) >>> 0
    m.set(pSkill, D2SkillStrc.dwFlags, 0x101)
    SKILLS_SetParam3113c(m, pSkill, 0x00000042)
    expect(m.get(pSkill, D2SkillStrc.dwFlags)).toBe(0x101)
    expect(SKILLS_GetParam3113c(m, pSkill)).toBe(0x42)

    const src = readFileSync(
      resolve(REPO_ROOT, 'src/server/game/k2-w7b1-113c.ts'),
      'utf8',
    )
    const idx62 = src.indexOf('export function SKILLS_SrvDo062_')
    const idx63 = src.indexOf('export function SKILLS_SrvDo063_')
    expect(idx62).toBeGreaterThan(0)
    expect(idx63).toBeGreaterThan(idx62)
    const body62 = src.slice(idx62, idx63)
    const body63 = src.slice(idx63, idx63 + 4500)
    expect(body62).toContain('SKILLS_SetParam3113c(m, pSkill,')
    expect(body62).not.toContain('SKILLS_SetParam0C113c')
    expect(body63).toContain('SKILLS_SetParam3113c(m, pSkill,')
    expect(body63).not.toContain('SKILLS_SetParam0C113c')
  })

  it('MONSTER_StartDeath world branch runs onMonsterArenaKillScore on UNITFLAG_NOEXP kills and increments pMonReg+0x2D0', () => {
    const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    const m = bridge.m
    const pGame = bridge.pGame
    const { pMonster } = bridge.createKernelMonsterInRoom({
      classId: 19,
      x: 5564,
      y: 5920,
      hp: 10,
      maxHp: 10,
    })
    const pMonData = m.get(pMonster, D2UnitStrc.pUnitData) >>> 0
    m.setU32((pMonData + 0x58) >>> 0, 8)
    const pDenMonReg = m.alloc(0x2e0) >>> 0
    m.setU32((pGame + 0xf0 + 8 * 4) >>> 0, pDenMonReg)
    m.setU32((pDenMonReg + 0x2d0) >>> 0, 5)
    // Mark UNITFLAG_NOEXP (0x04000000) as on a Fallen resurrected by a Fallen Shaman.
    m.set(pMonster, D2UnitStrc.dwFlags, (m.get(pMonster, D2UnitStrc.dwFlags) | 0x04000000) >>> 0)

    let expCalls = 0
    let arenaCalls = 0
    const world: MonsterSliceWorldLike113c = {
      m,
      pGame,
      monsterById: new Map([[m.get(pMonster, D2UnitStrc.dwUnitId), pMonster]]),
      playerById: new Map(),
      minionIdsByLeaderId: new Map(),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
      onMonsterAwardKillExp: () => {
        expCalls++
      },
      onMonsterArenaKillScore: () => {
        arenaCalls++
      },
    }

    MONSTER_StartDeath113c(world, pMonster, 0)
    expect(expCalls).toBe(0)
    expect(arenaCalls).toBe(1)
    expect(m.u32((pDenMonReg + 0x2d0) >>> 0)).toBe(6)
  })

  it('promotePackLeaderOnDeath113c and MONSTER_SetDeathPathAndAnim113c dissolve SetBoss=1 BossXfer=0 packs and transfer SetBoss=1 BossXfer=1 packs', () => {
    const m = new SparseMemory113c()
    const pGame = m.alloc(0x1e00) >>> 0

    // Case A: Fallen Shaman (wFlags = 0x01: SetBoss=1, BossXfer=0) -> dissolve minions to 0xFFFFFFFF.
    const shaman = allocPackMonster(m, pGame, 78, 58)
    const minionA = allocPackMonster(m, pGame, 79, 19)
    const minionB = allocPackMonster(m, pGame, 80, 19)
    AIGENERAL_InitBossGroup113c(m, shaman.pUnit, 1, pGame, 78, 1, 0)
    AIGENERAL_LinkMinionToLeader113c(m, shaman.pUnit, minionA.pUnit, pGame)
    AIGENERAL_LinkMinionToLeader113c(m, shaman.pUnit, minionB.pUnit, pGame)
    m.set(minionA.pAiGen, D2AiGeneralStrc.dwLeaderId, 78)
    m.set(minionA.pAiGen, D2AiGeneralStrc.dwLeaderType, 1)
    m.set(minionA.pAiGen, D2AiGeneralStrc.pGroup, pGame)
    m.set(minionB.pAiGen, D2AiGeneralStrc.dwLeaderId, 78)
    m.set(minionB.pAiGen, D2AiGeneralStrc.dwLeaderType, 1)
    m.set(minionB.pAiGen, D2AiGeneralStrc.pGroup, pGame)

    const worldA: MonsterSliceWorldLike113c = {
      m,
      pGame,
      monsterById: new Map([
        [78, shaman.pUnit],
        [79, minionA.pUnit],
        [80, minionB.pUnit],
      ]),
      playerById: new Map(),
      minionIdsByLeaderId: new Map([[78, [79, 80]]]),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
    }

    promotePackLeaderOnDeath113c(worldA, shaman.pUnit)
    expect(m.get(minionA.pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0).toBe(0xffffffff)
    expect(m.get(minionB.pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0).toBe(0xffffffff)
    expect(worldA.minionIdsByLeaderId.has(78)).toBe(false)
    expect(worldA.minionIdsByLeaderId.has(79)).toBe(false)
    expect(worldA.minionIdsByLeaderId.has(80)).toBe(false)

    // Case B: Regular Fallen pack leader (wFlags = 0x03: SetBoss=1, BossXfer=1) -> promote first minion in list.
    const fallenBoss = allocPackMonster(m, pGame, 90, 19)
    const fallenM1 = allocPackMonster(m, pGame, 91, 19)
    const fallenM2 = allocPackMonster(m, pGame, 92, 19)
    AIGENERAL_InitBossGroup113c(m, fallenBoss.pUnit, 1, pGame, 90, 1, 1)
    AIGENERAL_LinkMinionToLeader113c(m, fallenBoss.pUnit, fallenM1.pUnit, pGame)
    AIGENERAL_LinkMinionToLeader113c(m, fallenBoss.pUnit, fallenM2.pUnit, pGame)
    m.set(fallenM1.pAiGen, D2AiGeneralStrc.dwLeaderId, 90)
    m.set(fallenM1.pAiGen, D2AiGeneralStrc.dwLeaderType, 1)
    m.set(fallenM1.pAiGen, D2AiGeneralStrc.pGroup, pGame)
    m.set(fallenM2.pAiGen, D2AiGeneralStrc.dwLeaderId, 90)
    m.set(fallenM2.pAiGen, D2AiGeneralStrc.dwLeaderType, 1)
    m.set(fallenM2.pAiGen, D2AiGeneralStrc.pGroup, pGame)

    const worldB: MonsterSliceWorldLike113c = {
      m,
      pGame,
      monsterById: new Map([
        [90, fallenBoss.pUnit],
        [91, fallenM1.pUnit],
        [92, fallenM2.pUnit],
      ]),
      playerById: new Map(),
      minionIdsByLeaderId: new Map([[90, [91, 92]]]),
      pathUnitByPtr: new Map(),
      roomByPtr: new Map(),
    }

    promotePackLeaderOnDeath113c(worldB, fallenBoss.pUnit)
    // LinkMinionToLeader prepends, so head of pMinionList is 92.
    expect(m.get(fallenM2.pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0).toBe(92)
    expect(m.get(fallenM1.pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0).toBe(92)
    expect((m.u16((fallenM2.pAiGen + 0x08) >>> 0) & 3)).toBe(3)

    // Case C: Non-dllAbi MONSTER_SetDeathPathAndAnim113c also dissolves wFlags = 0x01 packs.
    EVENT_InitTimerQueue113c(m, pGame)
    const shamanC = allocPackMonster(m, pGame, 100, 58)
    const minionC = allocPackMonster(m, pGame, 101, 19)
    AIGENERAL_InitBossGroup113c(m, shamanC.pUnit, 1, pGame, 100, 1, 0)
    AIGENERAL_LinkMinionToLeader113c(m, shamanC.pUnit, minionC.pUnit, pGame)
    m.set(minionC.pAiGen, D2AiGeneralStrc.dwLeaderId, 100)
    MONSTER_SetDeathPathAndAnim113c(m, pGame, shamanC.pUnit)
    expect(m.get(minionC.pAiGen, D2AiGeneralStrc.dwLeaderId) >>> 0).toBe(0xffffffff)
  })

  it('full-DRLG boot preserves .d2s JM item GUID order, Frame-1 env phase, and 20-frame quest timer ticks', async () => {
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )
    const d2s = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k7/k7-a1-fresh.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s,
      mapSeed: 12345,
      difficulty: 0,
      resolveAreaBootstrap,
    })

    // 1. `.d2s` JM item order preserved: belt hp1 = 1..4, inventory tsc = 5, isc = 6, equipped sst = 7.
    const items = readPlayerInventoryItems(adapter)
    expect(items.map((it) => `${it.unitId}:${it.code}`)).toEqual([
      '1:hp1',
      '2:hp1',
      '3:hp1',
      '4:hp1',
      '5:tsc',
      '6:isc',
      '7:sst',
    ])

    // 2. Frame-1 `pAct` masked during fresh SP logon -> at Frame 2 `pEnv->dwTicks === 1` (hits 0x880 on F2177).
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pAct0 = m.u32((pGame + 0xbc) >>> 0) >>> 0
    const pEnv = pAct0 !== 0 ? (m.u32((pAct0 + 0x04) >>> 0) >>> 0) : 0
    expect(pEnv).not.toBe(0)
    expect(m.u32((pEnv + 0x08) >>> 0)).toBe(1)

    // 3. Stepping past Frame 20 & Frame 40 advances `pQuestControl->dwTimerTick (+0x14)` cleanly.
    const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
    expect(pQuestCtrl).not.toBe(0)
    expect(m.u32((pQuestCtrl + 0x14) >>> 0)).toBe(0)
    for (let i = 0; i < 18; i++) adapter.bridge.stepFrame()
    expect(adapter.bridge.frame).toBe(20)
    expect(m.u32((pQuestCtrl + 0x14) >>> 0)).toBe(1)
    for (let i = 0; i < 20; i++) adapter.bridge.stepFrame()
    expect(adapter.bridge.frame).toBe(40)
    expect(m.u32((pQuestCtrl + 0x14) >>> 0)).toBe(2)
  })

  it('S2C 0x82 lockstep comparison ignores post-NUL SStrCopy stack residue while enforcing all semantic bytes', () => {
    const mkOracle = (hex: string): string =>
      `${JSON.stringify({ schema: 'd2oracle/1' })}\n${JSON.stringify({ frame: 3, s2c: [hex] })}\n`
    const mkCap = (hex: string): string =>
      `${JSON.stringify({ v: 1, meta: { createdAt: '2026-01-01T00:00:00.000Z' } })}\n${JSON.stringify({ t: 1120, conn: 'game', dir: 's2c', hex })}\n`

    // Exact wire bytes from real 1.13c DLL (`0x6FCAD040`) vs clean zero-padded TS bytes.
    const dll82 = '82010000004f7261636c650000168f01650000007c6500000069000000'
    const ts82 = '82010000004f7261636c65000000000000000000006500000069000000'
    expect(compareOracleWithRecording(mkOracle(dll82), mkCap(ts82), 3, { legacyInFrameOnlyTrace: true }).firstDivergence).toBeNull()

    // Semantic mismatch in name before NUL ('Oraclf') must still diverge.
    const badName82 = '82010000004f7261636c66000000000000000000006500000069000000'
    expect(
      compareOracleWithRecording(mkOracle(dll82), mkCap(badName82), 3, { legacyInFrameOnlyTrace: true }).firstDivergence,
    ).not.toBeNull()

    // Semantic mismatch in remote portal GUID must still diverge.
    const badPortal82 = '82010000004f7261636c6500000000000000000000650000006a000000'
    expect(
      compareOracleWithRecording(mkOracle(dll82), mkCap(badPortal82), 3, { legacyInFrameOnlyTrace: true }).firstDivergence,
    ).not.toBeNull()
  })
})
