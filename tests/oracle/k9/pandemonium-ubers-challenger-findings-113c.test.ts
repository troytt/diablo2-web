/**
 * [#2106] [K9-12] Gate 2 Adversarial Failing Regression Tests (RED — Confirmed Findings).
 *
 * Each test deterministically reproduces a verified BLOCKER/MAJOR defect on HEAD `3a6260fc`
 * with zero product-code modifications. Once fixed, every test in this file turns GREEN:
 *
 *  - F1 [BLOCKER]: Live `D2gsKernelBridge113c.stepFrame()` never executes opt-in Battle.net
 *    Prime Evil AI (`MonAI 145..147`: `709/704/705`) when `enableBattleNetEvents: true` —
 *    `replay-kernel-113c.ts:4964` supplies `callbacks.onAiThink`, causing `AI_RunMonsterAI113c`
 *    (`monster-events.ts:932-943`) to return early before `battleNetPrimeEvilAiHooks` (line 996)
 *    and dispatch through `K2_ALL_MONSTER_AI_THINK_HANDLERS_113C` (`replay-kernel-113c.ts:929,
 *    1004,1044`) straight into the stripped client-DLL no-op stubs (`0x6FC9B4E0`, `0x6FCC39D0`,
 *    `0x6FCD6C80`).
 *  - F2 [MAJOR]: `executeBattleNetPrimeEvilAi` (`d2gs-kernel-bridge-113c.ts:7242`) omits self
 *    (`if (pMon !== pUnit)`), so 2 adjacent Uber Prime Evils evaluate `primeEvilsInRadius=1`,
 *    `isTogether=false` and bypass TOGETHER minion caps (`15` skeletons, `1` demonhole).
 *  - F3 [MAJOR]: `computePandemoniumWorldEventCoverage` (`tools/oracle/report-parity-metrics.ts:
 *    4606-4611`) `fallbackAiByClass` rotates `MonAI` IDs (`704->145, 705->146, 709->147`),
 *    contradicting `D2Game.dll` `gpAiTable` at `0x6FD2F088..0x6FD2F0B8` (`706->144, 709->145,
 *    704->146, 705->147`).
 *  - F4 [MAJOR]: `d2gs-kernel-bridge-113c.ts:7135-7143` SuperUnique World Event override
 *    permanently sets `dcloneSpawned=true` when `spawnMonsterInRoomRaw` (`0x6FD0EF10`) returns
 *    `0`, permanently losing Diablo Clone for the entire game instead of rolling back.
 *  - F5 [MAJOR]: Public `D2gsKernelBridge113c.spawnOraclePortal` & `spawnOracleMonster`
 *    (`d2gs-kernel-bridge-113c.ts:6944-7034`) omit range/integer guards enforced by
 *    `scheduleOracleSpawn*` and `d2oracle.c` — silently spawning on `flags=0x10000`,
 *    `directCoords=2`, `dx=1.5`, and throwing unhandled `SparseMemory113c` read fault on
 *    `flags=-1` instead of `RangeError`.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { DUNGEON_GetLevelIdFromRoom113c } from '../../../src/server/common/dungeon.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  UNITS_GetRoom113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/server/common/unit.ts'
import { MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c } from '../../../src/server/game/k2-w12b1-113c.ts'
import { AI_RunMonsterAI113c } from '../../../src/server/game/monster-events.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  type ItemDataTables,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../../src/server-host/index.ts'
import {
  UBER_SKILLS_AND_STATES_113C,
  countUberPrimeEvilsAndMinions113c,
} from '../../../src/server-host/pandemonium-world-event-113c.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { computePandemoniumWorldEventCoverage } from '../../../tools/oracle/report-parity-metrics.ts'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(THIS_DIR, '../../..')

function listLivingMonstersInLevel(
  bridge: D2gsKernelBridge113c,
  levelId: number,
): Array<{ readonly ptr: number; readonly cls: number; readonly mode: number }> {
  const m = bridge.m
  const out: Array<{ ptr: number; cls: number; mode: number }> = []
  for (let b = 0; b < 128; b++) {
    let pMon = m.u32((bridge.pGame + 0x1320 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pMon !== 0 && guard++ < 512) {
      const mode = m.u32((pMon + 0x10) >>> 0) | 0
      if (mode !== 0 && mode !== 12) {
        const pRoom = UNITS_GetRoom113c(m, pMon) >>> 0
        if (pRoom !== 0 && (DUNGEON_GetLevelIdFromRoom113c(m, pRoom) | 0) === levelId) {
          out.push({ ptr: pMon, cls: m.u32((pMon + 0x04) >>> 0) | 0, mode })
        }
      }
      pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
    }
  }
  return out
}

describe('[#2106] Gate 2 Challenger Confirmed Findings (RED on 3a6260fc)', () => {
  let tables: ItemDataTables
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    tables = getDefault113cItemDataTables()
    const mapService = await loadMapServiceFromDir(resolve(REPO_ROOT, 'public/act-packs/tiles'))
    resolveAreaBootstrap = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  }, 60_000)

  function bootHell(opts: {
    readonly saveRelPath: string
    readonly areaId: number
    readonly act: 0 | 4
    readonly initSeed: number
    readonly enableBattleNetEvents: boolean
    readonly initialSojCount?: number
    readonly walkThreshold?: number
  }) {
    const raw = new Uint8Array(readFileSync(resolve(REPO_ROOT, opts.saveRelPath)))
    const parsed = readD2sSave113c(raw, tables)
    const bootstrap = resolveAreaBootstrap({
      act: opts.act + 1,
      areaId: opts.areaId,
      mapSeed: opts.initSeed,
      difficulty: 2,
    })
    const bridge = new D2gsKernelBridge113c({
      initSeed: opts.initSeed,
      objectSeed: ((opts.initSeed ^ 0x9e3779b9) >>> 0) || 1,
      difficulty: 2,
      expansion: true,
      initialProgression: parsed.progression,
      act: opts.act,
      areaId: opts.areaId,
      ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
      initialPlayerStats: {
        6: 500_000 << 8,
        7: 500_000 << 8,
        8: 500 << 8,
        9: 500 << 8,
        12: 95,
      },
      initialItems: parsed.items,
      initialSkillLevels: { 97: 20, 117: 20, 122: 20 },
      initialQuestData: parsed.questsRaw,
      initialWaypointData: parsed.waypointsRaw,
      resolveAreaBootstrap,
      tables,
      enableBattleNetEvents: opts.enableBattleNetEvents,
      ...(opts.initialSojCount !== undefined || opts.walkThreshold !== undefined
        ? {
            battleNetWorldEvent: {
              ...(opts.initialSojCount !== undefined ? { initialSojCount: opts.initialSojCount } : {}),
              ...(opts.walkThreshold !== undefined ? { walkThreshold: opts.walkThreshold } : {}),
            },
          }
        : {}),
    })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: parsed.name,
      defaultCharClass: parsed.classId,
    })
    for (let i = 0; i < 4; i++) bridge.stepFrame()
    bridge.drainUncompressedS2CPackets()
    return {
      bridge,
      m: bridge.m,
      pGame: bridge.pGame >>> 0,
      pPlayer: conn.handle.getPlayerPtr() >>> 0,
    }
  }

  it('F1 [BLOCKER]: live bridge.stepFrame() must dispatch MonAI 145..147 (704/705/709) Battle.net Prime Evil AI when enableBattleNetEvents=true', () => {
    const { bridge, m, pPlayer } = bootHell({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 136,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
    })
    // Settle initial room activation so preset-anchor spawns cannot mask missing AI execution
    for (let i = 0; i < 5; i++) bridge.stepFrame()
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 500_000 << 8, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 500_000 << 8, 0)

    const { pMonster: p704 } = bridge.spawnOracleMonster(704, 2, 0, 4, 0)
    const { pMonster: p705 } = bridge.spawnOracleMonster(705, -2, 0, 4, 0)
    const { pMonster: p709 } = bridge.spawnOracleMonster(709, 0, 2, 4, 0)

    const origDecide = bridge.battleNetEvents.decidePrimeEvilAi.bind(bridge.battleNetEvents)
    const callsByClass = new Map<number, number>([
      [704, 0],
      [705, 0],
      [709, 0],
    ])
    bridge.battleNetEvents.decidePrimeEvilAi = (input) => {
      callsByClass.set(input.classId, (callsByClass.get(input.classId) ?? 0) + 1)
      return origDecide(input)
    }

    const sawNonNeutral = new Map<number, boolean>([
      [704, false],
      [705, false],
      [709, false],
    ])
    for (let i = 0; i < 80; i++) {
      bridge.stepFrame()
      if (m.u32((p704 + 0x10) >>> 0) !== 1) sawNonNeutral.set(704, true)
      if (m.u32((p705 + 0x10) >>> 0) !== 1) sawNonNeutral.set(705, true)
      if (m.u32((p709 + 0x10) >>> 0) !== 1) sawNonNeutral.set(709, true)
    }

    // All 3 Prime Evils must actually run Battle.net AI (not the stripped client-DLL ret-4 stubs)
    expect(callsByClass.get(704)).toBeGreaterThan(0)
    expect(callsByClass.get(705)).toBeGreaterThan(0)
    expect(callsByClass.get(709)).toBeGreaterThan(0)
    expect(STATES_CheckState113c(m, p709, UBER_SKILLS_AND_STATES_113C.STATE_CHILLING_ARMOR)).not.toBe(0)
    expect(sawNonNeutral.get(709)).toBe(true)
  }, 60_000)

  it('F2 [MAJOR]: executeBattleNetPrimeEvilAi must include self in nearbyMonsters so 2 adjacent Prime Evils enforce isTogether minion caps', () => {
    const { bridge, m, pGame } = bootHell({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 136,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: true,
    })
    // Clear preset-spawned Prime Evils so strictly 2 living Prime Evils (704 + 705) exist
    for (const u of listLivingMonstersInLevel(bridge, 136)) {
      m.setU32((u.ptr + 0x10) >>> 0, 12)
    }
    bridge.stepFrame()
    for (const u of listLivingMonstersInLevel(bridge, 136)) {
      m.setU32((u.ptr + 0x10) >>> 0, 12)
    }

    const { pMonster: p704 } = bridge.spawnOracleMonster(704, 2, 0, 4, 0)
    const { pMonster: p705 } = bridge.spawnOracleMonster(705, 3, 0, 4, 0)
    // 16 skeletons > MEPHISTO_MAX_MINIONS_TOGETHER (15) but < ALONE (30)
    for (let i = 0; i < 16; i++) {
      bridge.spawnOracleMonster(725, (i % 4) - 2, Math.floor(i / 4) - 2, 12, 0)
    }
    // 1 demonhole == DIABLO_MAX_HOLES_TOGETHER (1) but < ALONE (2)
    bridge.spawnOracleMonster(711, -3, 0, 8, 0)
    expect(listLivingMonstersInLevel(bridge, 136).filter((u) => u.cls === 704 || u.cls === 705 || u.cls === 709)).toHaveLength(2)

    STATES_ToggleGfxStateFlag113c(m, p704, UBER_SKILLS_AND_STATES_113C.STATE_CONVICTION, 1)
    ;(bridge.battleNetEvents as unknown as { rollLimited: (n: number) => number }).rollLimited = () => 0
    const origDecide = bridge.battleNetEvents.decidePrimeEvilAi.bind(bridge.battleNetEvents)
    const observed = new Map<number, { primeEvilsInRadius: number; isTogether: boolean; actionKind: string }>()
    bridge.battleNetEvents.decidePrimeEvilAi = (input) => {
      const counts = countUberPrimeEvilsAndMinions113c(input.x, input.y, input.nearbyMonsters)
      const action = origDecide(input)
      if (!observed.has(input.classId)) {
        observed.set(input.classId, {
          primeEvilsInRadius: counts.primeEvilsInRadius,
          isTogether: counts.isTogether,
          actionKind: action.kind,
        })
      }
      return action
    }

    AI_RunMonsterAI113c(m, pGame, p704, 0, 0)
    if (!observed.has(704)) {
      bridge.stepFrame()
      bridge.stepFrame()
      AI_RunMonsterAI113c(m, pGame, p704, 0, 0)
    }
    AI_RunMonsterAI113c(m, pGame, p705, 0, 0)

    expect(observed.get(704)?.primeEvilsInRadius).toBe(2)
    expect(observed.get(704)?.isTogether).toBe(true)
    expect(observed.get(704)?.actionKind).not.toBe('spawn_minion')
    expect(observed.get(705)?.primeEvilsInRadius).toBe(2)
    expect(observed.get(705)?.isTogether).toBe(true)
    expect(observed.get(705)?.actionKind).not.toBe('spawn_minion')
    expect(listLivingMonstersInLevel(bridge, 136).filter((u) => u.cls === 725)).toHaveLength(16)
    expect(listLivingMonstersInLevel(bridge, 136).filter((u) => u.cls === 711)).toHaveLength(1)
  }, 60_000)

  it('F3 [MAJOR]: computePandemoniumWorldEventCoverage fallbackAiByClass must match D2Game.dll gpAiTable[144..147]', () => {
    const mkSingleBossTrace = (classId: number) =>
      ({
        difficulty: 2,
        levelIds: new Set([136]),
        rawMonsterClassIds: new Set([classId]),
        quest: { killedMonsterClassIds: new Set<number>() },
      }) as unknown as Parameters<typeof computePandemoniumWorldEventCoverage>[0][number]

    // D2Game.dll .data 0x6FD2F088..0x6FD2F0B8:
    //   [144]=0x6FC9E640 UberIzual(706), [145]=0x6FCD6C80 UberBaal(709),
    //   [146]=0x6FC9B4E0 UberMephisto(704), [147]=0x6FCC39D0 UberDiablo(705)
    expect(computePandemoniumWorldEventCoverage([mkSingleBossTrace(706)]).monAiCoveredIds).toEqual([144])
    expect(computePandemoniumWorldEventCoverage([mkSingleBossTrace(709)]).monAiCoveredIds).toEqual([145])
    expect(computePandemoniumWorldEventCoverage([mkSingleBossTrace(704)]).monAiCoveredIds).toEqual([146])
    expect(computePandemoniumWorldEventCoverage([mkSingleBossTrace(705)]).monAiCoveredIds).toEqual([147])
  })

  it('F4 [MAJOR]: failed SuperUnique World Event replacement must roll back dcloneSpawned so Diablo Clone is not permanently lost', () => {
    const { bridge, m, pGame, pPlayer } = bootHell({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-dclone.d2s',
      areaId: 1,
      act: 0,
      initSeed: 42,
      enableBattleNetEvents: true,
      initialSojCount: 99,
      walkThreshold: 100,
    })
    expect(bridge.recordBattleNetSojSale(1).triggeredWalk).toBe(true)

    const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
    // Unplaceable (0, 0) causes 0x6FD0EF10 (MONSTER_Create) to return 0
    const failed = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(m, pGame, pRoom, 0, 0, 0)
    expect(failed).toBe(0)
    expect(bridge.battleNetEvents.worldEvent.dcloneSpawned).toBe(false)
    expect(bridge.battleNetEvents.worldEvent.replacedSuperUniqueId).toBeNull()

    // Subsequent valid SuperUnique spawn MUST still become 333:diabloclone
    const nextSu = MONUMOD_SpawnSuperUniqueMonsterPack_6FC451F0_113c(
      m,
      pGame,
      pRoom,
      (UNITS_GetX113c(m, pPlayer) + 2) | 0,
      UNITS_GetY113c(m, pPlayer) | 0,
      1,
    )
    expect(nextSu).toBeGreaterThan(0)
    expect(m.u32((nextSu + 0x04) >>> 0)).toBe(333)
  }, 60_000)

  it('F5 [MAJOR]: direct spawnOraclePortal / spawnOracleMonster must enforce the same RangeError validation as scheduleOracleSpawn* and d2oracle.c', () => {
    const { bridge } = bootHell({
      saveRelPath: 'tests/fixtures/oracle/saves/k9/k9-uber-pal-organs.d2s',
      areaId: 109,
      act: 4,
      initSeed: 42,
      enableBattleNetEvents: false,
    })
    // Currently flags=-1 throws unhandled SparseMemory113c read fault at 0xd instead of RangeError!
    expect(() => bridge.spawnOracleMonster(333, 2, 0, 4, -1)).toThrow(RangeError)
    // Currently flags=0x10000 silently masks to 0 and spawns!
    expect(() => bridge.spawnOracleMonster(333, 2, 0, 4, 0x10000)).toThrow(RangeError)
    // Currently fractional dx=1.5 silently truncates to 1 and spawns!
    expect(() => bridge.spawnOracleMonster(333, 1.5, 0, 4, 0)).toThrow(RangeError)
    // Currently out-of-range dx=999 bypasses validation into 0x6FD0EF10!
    expect(() => bridge.spawnOracleMonster(333, 999, 0, 4, 0)).toThrow(RangeError)

    // Currently directCoords=2 and dx=1.5 silently spawn portals!
    expect(() => bridge.spawnOraclePortal(136, 2, 0, 0x3c, 2 as unknown as 0 | 1)).toThrow(RangeError)
    expect(() => bridge.spawnOraclePortal(136, 1.5, 0, 0x3c, 0)).toThrow(RangeError)
    // Currently invalid portalClass=61 and dx=999 bypass validation into 0x6FCC24C0!
    expect(() => bridge.spawnOraclePortal(136, 2, 0, 61 as unknown as 0x3b | 0x3c, 0)).toThrow(RangeError)
    expect(() => bridge.spawnOraclePortal(136, 999, 0, 0x3c, 0)).toThrow(RangeError)
  }, 60_000)
})
