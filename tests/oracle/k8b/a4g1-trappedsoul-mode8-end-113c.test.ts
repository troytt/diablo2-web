/**
 * `#2079` (`[K8b-2]` Act 4 Group `A4G1`) real-execution regression tests for the
 * `403:trappedsoul1` mode-end & AI parity fix uncovered at Frame 1519 of
 * `a4g1-outer-steppes-seed3`:
 *
 * 1. `replay-kernel-113c.ts` `onModeEnd` dispatches `0x6FC96A50` (`MONSTER_StartMode8CastA`,
 *    `SPECIAL_MODE_403_S1`/`S2` modes `8`/`9`) and `0x6FC96B20` (`MONSTER_StartMode8CastB`,
 *    `SPECIAL_MODE_403_A1`/`A2` modes `4`/`5`) on real hydrated `L104` rooms, emitting
 *    `S2C 0x6C` (`attackType = 0x000D`) and invoking `AI_RunMonsterAI` (`0x6FCC5580`).
 * 2. Exhaustive sweep of `MONSTER_GetModeEntry113c` across all 16 base modes and all special
 *    `SplGetModeChart` overrides (`243, 333, 403, 417, 418, 543, 544, 570, 705, 709`): every
 *    non-null `pfnEnd` is dispatched by `replay-kernel-113c.ts` (or is the `0x6FC94890` `ret`
 *    no-op with `scheduleEvents === 0`).
 * 3. `AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c` forwards `bPathType` (`0x64`/`0x65`)
 *    and `bForce = 1` into `MONSTER_StartMode113c` on both emerge (mode `9`) and submerge
 *    (mode `8`) transitions.
 *
 * Binary evidence: `kb/monsters/d2game-monster-events-113c.md` §3.3.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/d2kern-113c/game/game-strc.ts'
import { MONSTER_StartMode113c } from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import { AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c } from '../../../src/d2kern-113c/game/k2-w4b6-113c.ts'
import {
  MONSTER_GetModeEntry113c,
  MONSTER_MODE_TABLE_113C,
  SPL_GET_MODE_CHART_HCIDX_SET_113C,
} from '../../../src/d2kern-113c/game/monster-events.ts'
import {
  VA_MONSTER_END_DEATH_113C,
  VA_MONSTER_END_KNOCKBACK_113C,
  VA_MONSTER_END_MODE8_CAST_A_113C,
  VA_MONSTER_END_MODE8_CAST_B_113C,
  VA_MONSTER_END_TO_AI_113C,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  D2DynamicPathStrc,
  D2MonsterDataStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import {
  LocalKernelD2gsAdapter113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

function findMonsterPtrById(adapter: LocalKernelD2gsAdapter113c, unitId: number): number {
  const m = adapter.bridge.m
  const hashBase = (adapter.bridge.pGame + 0x1328) >>> 0
  let u = m.u32((hashBase + ((unitId & 0x7f) << 2)) >>> 0) >>> 0
  while (u !== 0) {
    if ((m.u32((u + 0x0c) >>> 0) >>> 0) === (unitId >>> 0)) return u
    u = m.u32((u + 0xe8) >>> 0) >>> 0
  }
  return 0
}

function findFirstMonsterByClass(adapter: LocalKernelD2gsAdapter113c, classId: number): number {
  const m = adapter.bridge.m
  const hashBase = (adapter.bridge.pGame + 0x1328) >>> 0
  for (let b = 0; b < 128; b++) {
    let u = m.u32((hashBase + (b << 2)) >>> 0) >>> 0
    while (u !== 0) {
      if ((m.u32((u + 0x04) >>> 0) | 0) === classId) return u
      u = m.u32((u + 0xe8) >>> 0) >>> 0
    }
  }
  return 0
}

function collectD2CapS2cHexList(d2cap: string): string[] {
  const out: string[] = []
  const lines = d2cap.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i]!.trim()
    if (raw.length === 0) continue
    const row = JSON.parse(raw) as { dir?: string; hex?: string }
    if (row.dir === 's2c' && typeof row.hex === 'string') {
      out.push(row.hex)
    }
  }
  return out
}

describe('[#2079] Act 4 A4G1 TrappedSoul (403) special pfnEnd 0x6FC96A50 / 0x6FC96B20 parity', () => {
  it('dispatches 0x6FC96A50 (S2->S1 and S1->S1) and 0x6FC96B20 (A1/A2->S1) on a hydrated L104 room with S2C 0x6C', async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    const resolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))

    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(
        readFileSync(
          resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings/a4g1-outer-steppes-seed3.d2play.json'),
          'utf8',
        ),
      ),
    )

    // 1) Replay real a4g1-outer-steppes-seed3 C2S stream through F1575 on hydrated L104 and assert
    //    exact real-DLL TrappedSoul (unit 38, class 403) mode transitions & S2C 0x6C emissions:
    //    - F1504: emerge NU (1) -> S2 (9), S2C 0x6C attackType=0x000F
    //    - F1519: S2 animation ends -> 0x6FC96A50 -> S1 (8), S2C 0x6C attackType=0x000D
    //    - F1570: S1 animation ends -> 0x6FC96A50 -> S1 (8), S2C 0x6C attackType=0x000D
    const observedModeByFrame = new Map<number, number>()
    let liveAdapter: LocalKernelD2gsAdapter113c | null = null
    const slicedBundle = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        frames: 1575,
        inputs: bundle.scenario.inputs.filter((c) => c.frame <= 1575),
      },
    }

    const replayed = replayPlayRecording113c(slicedBundle, {
      resolveAreaBootstrap: resolver,
      onFrame: (adapter) => {
        liveAdapter = adapter
        const f = adapter.bridge.frame
        if (f === 1503 || f === 1504 || f === 1518 || f === 1519 || f === 1570) {
          const pU38 = findMonsterPtrById(adapter, 38)
          if (pU38 !== 0) {
            observedModeByFrame.set(f, adapter.bridge.m.get(pU38, D2UnitStrc.dwAnimMode))
          }
        }
      },
    })

    expect(observedModeByFrame.get(1503)).toBe(1)
    expect(observedModeByFrame.get(1504)).toBe(9)
    expect(observedModeByFrame.get(1518)).toBe(9)
    expect(observedModeByFrame.get(1519)).toBe(8)
    expect(observedModeByFrame.get(1570)).toBe(8)

    const s2cHex = collectD2CapS2cHexList(replayed.replayed.d2cap)
    const u38Mode9Count = s2cHex.filter((h) => h === '6c260000000f00010000000097145313').length
    const u38Mode8Count = s2cHex.filter((h) => h === '6c260000000d00010000000097145313').length
    expect(u38Mode9Count).toBe(1)
    expect(u38Mode8Count).toBe(2)

    // 2) Verify sibling special pfnEnd `0x6FC96B20` (`MONSTER_StartMode8CastB`) on the same live
    //    hydrated L104 TrappedSoul unit for BOTH `A1` (mode 4) and `A2` (mode 5): starting mode 4
    //    or 5 and stepping frames until `EVENTTYPE_ENDANIM` fires MUST transition into mode 8 (`S1`)
    //    and emit `S2C 0x6C` (`0x000D`).
    expect(liveAdapter).not.toBeNull()
    const adapter = liveAdapter!
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = SUNIT_GetServerUnit113c(m, pGame, 0, adapter.handle.getPlayerUnitId()) >>> 0
    expect(pPlayer).not.toBe(0)
    const pU38 = findMonsterPtrById(adapter, 38)
    expect(pU38).not.toBe(0)
    expect(m.get(pU38, D2UnitStrc.dwClassId)).toBe(403)

    let expectedMode8Packets = u38Mode8Count
    for (const attackMode of [4, 5] as const) {
      const entry = MONSTER_GetModeEntry113c(m, pU38, attackMode)
      expect(entry?.pfnEnd).toBe(VA_MONSTER_END_MODE8_CAST_B_113C)

      MONSTER_StartMode113c(m, pGame, pU38, attackMode, pPlayer, 0, 0, 0x64, 1)
      expect(m.get(pU38, D2UnitStrc.dwAnimMode)).toBe(attackMode)

      let transitionedToMode8 = false
      for (let i = 0; i < 40; i++) {
        adapter.bridge.stepFrame()
        if (m.get(pU38, D2UnitStrc.dwAnimMode) === 8) {
          transitionedToMode8 = true
          break
        }
      }
      expect(transitionedToMode8, `mode ${attackMode} -> 8 via 0x6FC96B20`).toBe(true)
      const afterHex = collectD2CapS2cHexList(
        exportPlayRecording113c(adapter, { name: `check-mode-${attackMode}` }).d2cap,
      )
      const afterCount = afterHex.filter((h) => h === '6c260000000d00010000000097145313').length
      expect(afterCount, `mode ${attackMode} end emitted S2C 0x6C 0x000D`).toBeGreaterThan(
        expectedMode8Packets,
      )
      expectedMode8Packets = afterCount
    }

    // 3) Verify `0x6FCC5580` propagates `bPathType` (`0x64` stationary for 403) on emerge & submerge.
    const pMonData = m.get(pU38, D2UnitStrc.pUnitData)
    const pAiGen = m.get(pMonData, D2MonsterDataStrc.pAiGeneral)
    expect(pAiGen).not.toBe(0)
    const pPath = m.get(pU38, D2UnitStrc.pPath)
    const prevPathType = m.get(pPath, D2DynamicPathStrc.dwPathType)

    m.setU32((pAiGen + 0x14) >>> 0, 0) // reset aiState = 0 to test fresh emerge
    const pAiArgs = m.alloc(0x20)
    m.setU32((pAiArgs + 0x00) >>> 0, pAiGen)
    m.setU32((pAiArgs + 0x08) >>> 0, pPlayer)
    m.setU32((pAiArgs + 0x14) >>> 0, 2) // nDist < 5 -> emerge (mode 9)
    m.setU32((pAiArgs + 0x18) >>> 0, 1)
    AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c(m, pGame, pU38, pAiArgs)
    expect(m.get(pU38, D2UnitStrc.dwAnimMode)).toBe(9)
    expect(m.u32((pAiGen + 0x14) >>> 0)).toBe(1)
    // Stationary 403 passes bPathType = 0x64 -> does not mutate path into PATHTYPE_TOWARD_FINISH (13)
    expect(m.get(pPath, D2DynamicPathStrc.dwPathType)).toBe(prevPathType)

    // Submerge branch (nDist >= 5 while aiState == 1 -> mode 8) also keeps stationary bPathType = 0x64
    m.setU32((pAiArgs + 0x14) >>> 0, 12)
    AI_TickEmergeQuadrantAttackAndSubmerge_6FCC5580_113c(m, pGame, pU38, pAiArgs)
    expect(m.get(pU38, D2UnitStrc.dwAnimMode)).toBe(8)
    expect(m.get(pPath, D2DynamicPathStrc.dwPathType)).toBe(prevPathType)
  })

  it('class-of-bug sweep: every non-null pfnEnd in base + SplGetModeChart mode tables is handled', async () => {
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    const resolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
    const saveBytes = new Uint8Array(
      readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k8/k8b-a4-fresh.d2s')),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: saveBytes,
      mapSeed: 11111,
      difficulty: 0,
      resolveAreaBootstrap: resolver,
    })
    adapter.stepFrame()
    const m = adapter.bridge.m
    // Pick any live town NPC monster unit to test MONSTER_GetModeEntry113c against hydrated MonStats.
    const pAnyMon = findFirstMonsterByClass(adapter, 367) // Tyrael in L103
    expect(pAnyMon).not.toBe(0)
    const origClass = m.get(pAnyMon, D2UnitStrc.dwClassId)

    const VA_MONSTER_END_NOOP_S3 = 0x6fc94890
    const handledPfnEnds = new Set<number>([
      0,
      VA_MONSTER_END_DEATH_113C,
      VA_MONSTER_END_KNOCKBACK_113C,
      VA_MONSTER_END_MODE8_CAST_A_113C,
      VA_MONSTER_END_MODE8_CAST_B_113C,
      VA_MONSTER_END_TO_AI_113C,
      VA_MONSTER_END_NOOP_S3,
    ])

    for (const baseEntry of MONSTER_MODE_TABLE_113C) {
      expect(
        handledPfnEnds.has(baseEntry.pfnEnd),
        `base mode ${baseEntry.mode} pfnEnd=0x${baseEntry.pfnEnd.toString(16)}`,
      ).toBe(true)
      if (baseEntry.pfnEnd === VA_MONSTER_END_NOOP_S3) {
        expect(baseEntry.scheduleEvents).toBe(0)
      }
    }

    try {
      for (const hcIdx of SPL_GET_MODE_CHART_HCIDX_SET_113C) {
        m.set(pAnyMon, D2UnitStrc.dwClassId, hcIdx)
        for (let mode = 0; mode < 16; mode++) {
          const entry = MONSTER_GetModeEntry113c(m, pAnyMon, mode)
          expect(entry, `hcIdx=${hcIdx} mode=${mode}`).not.toBeNull()
          expect(
            handledPfnEnds.has(entry!.pfnEnd),
            `hcIdx=${hcIdx} mode=${mode} unhandled pfnEnd=0x${entry!.pfnEnd.toString(16)}`,
          ).toBe(true)
        }
      }
    } finally {
      m.set(pAnyMon, D2UnitStrc.dwClassId, origClass)
    }
  })
})
