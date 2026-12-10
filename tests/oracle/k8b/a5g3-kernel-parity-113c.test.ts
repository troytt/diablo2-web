/**
 * `#2083` (`[K8b-6]` Act 5 Group `A5G3`) regression tests for the kernel / comparison fixes found
 * while driving the Nihlathak's Temple recordings to zero divergence against real 1.13c DLLs:
 *
 * 1. `MONAI_NihlathakThink` (`0x6FCC7580`) scans for a whippable Ice Spawn minion with the
 *    immediate callback `0x6FC35C40` and casts `Overseer Whip` (skill `0x0127`, `S2C 0x4C`) in a
 *    game without any Overlord (`kb/monsters/d2game-nihlathak-ai-overseer-whip-scan-6fcc7580-113c.md`).
 * 2. The quest timer dispatcher covers all 21 `QUESTS_AppendQuestTimer` (`0x6FC53AF0`) callbacks of
 *    `D2Game.dll`, including the A5Q4 state-4 promotion `0x6FC79CD0` that emits `S2C 0x5D`
 *    160 frames after Nihlathak dies, and rejects unknown callbacks
 *    (`kb/quests/d2game-quest-timer-callbacks-113c.md`).
 * 3. The stat-list `fpRemove` hook dispatches `0x6FC2C000` (Impregnate -> Pain Worm), `0x6FC8A900`,
 *    `0x6FC8A930` and `0x6FCEB1A0` (`kb/stats/d2game-statlist-fpremove-callbacks-113c.md`).
 * 4. `S2C 0x21` byte `+0xB` is stack residue of `0x6FCAD5F0` and is the only byte masked by the
 *    lockstep comparison (`kb/network/d2game-s2c-21-update-skill-padding-6fcad5f0-113c.md`).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { UNITS_GetPlayerData113c } from '../../../src/d2kern-113c/common/composit.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_AllocList113c,
  STATLIST_GetMaxStaminaFromUnit113c,
  STATLIST_GetUnitStat113c,
  STATLIST_MergeStatLists113c,
  STATLIST_SetExpireFrame113c,
  STATLIST_SetStatRemoveProc113c,
  STATLIST_SetState113c,
  STATLIST_SetUnitStat113c,
  STATLIST_UnlinkSubList113c,
  hasStatListRemoveProcHook113c,
  registerStatListRemoveProcHook113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  MONSTER_Event12_ExpireTimedStats113c,
  MONSTER_ExpireDeathStateSubLists113c,
} from '../../../src/d2kern-113c/game/k2-gap-melee-dot-113c.ts'
import { PETS_AllocAndInitPlayerPetTable_6FCB7120_113c } from '../../../src/d2kern-113c/game/k2-w10b1-113c.ts'
import { MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c } from '../../../src/d2kern-113c/game/k2-w2b5-113c.ts'
import { dispatchK4QuestTimer113c } from '../../../src/d2kern-113c/game/k4-quest-replay-113c.ts'
import {
  dispatchKernelCustomStatListRemoveProc113c,
  ensureKernelRuntimeHooksRegistered113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  AITARGET_ScanUnitsByModeTable113c,
  dispatchAiTargetCallback,
} from '../../../src/d2kern-113c/game/town-runtime-gap-113c.ts'
import { D2GameStrc, D2StatListStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import type { Memory113c, SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import { parseD2CapJsonl } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import {
  collectKernelUnitRows,
  normalizeLockstepPacket,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const BOT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const D2GAME_DLL = resolve(REPO_ROOT, 'samples/d2/D2Game.dll')
const D2GAME_IMAGE_BASE = 0x6fc20000

/** All `QUESTS_AppendQuestTimer` (`0x6FC53AF0`) callback immediates of 1.13c `D2Game.dll`. */
const QUEST_TIMER_CALLBACK_VAS_113C: readonly number[] = [
  0x6fc79cd0, 0x6fc7c480, 0x6fc7e660, 0x6fc83210, 0x6fc83a80, 0x6fc83b50, 0x6fc83d20, 0x6fc87a90,
  0x6fc87c60, 0x6fc88250, 0x6fcda960, 0x6fcdbdc0, 0x6fce58b0, 0x6fce5be0, 0x6fce5e30, 0x6fce6010,
  0x6fce6af0, 0x6fce94e0, 0x6fd057d0, 0x6fd068b0, 0x6fd08f30,
]

/** All 20 `fpRemove` callbacks swept from 1.13c `D2Game.dll` (`D2Common.#10911` + `0x6FCC00B0`). */
const ALL_FP_REMOVE_VAS_113C: readonly number[] = [
  0x6fc2c000, 0x6fc47190, 0x6fc58e60, 0x6fc62290, 0x6fc622b0, 0x6fc64a60, 0x6fc6eb90, 0x6fc6ebe0,
  0x6fc70130, 0x6fc8a900, 0x6fc8a930, 0x6fcb0f00, 0x6fcb0f10, 0x6fcb14f0, 0x6fcb8450, 0x6fcb8950,
  0x6fcbf7a0, 0x6fceb1a0, 0x6fcfb4c0, 0x6fcfbd90,
]

interface OracleRow {
  readonly frame: number
  readonly s2c?: readonly string[]
  readonly t1?: readonly (readonly number[])[]
}

function readOracleRows(name: string): OracleRow[] {
  const text = gunzipSync(readFileSync(resolve(BOT_DIR, `${name}.dll-trace.ndjson.gz`))).toString(
    'utf8',
  )
  const out: OracleRow[] = []
  const lines = text.split('\n')
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line.length > 0) out.push(JSON.parse(line) as OracleRow)
  }
  return out
}

function formatD2GameVa(va: number): string {
  return `D2Game:0x${(va >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
}

function attachStatListWithFpRemove(
  m: Memory113c,
  pUnit: number,
  stateId: number,
  fpRemove: number,
  expireFrame: number,
  flags = 0x02,
): number {
  const pSub = STATLIST_AllocList113c(m, flags, 0, 0, 0, expireFrame) >>> 0
  STATLIST_SetState113c(m, pSub, stateId)
  STATLIST_SetExpireFrame113c(m, pSub, expireFrame)
  STATLIST_SetStatRemoveProc113c(m, pSub, fpRemove >>> 0)
  STATLIST_MergeStatLists113c(m, pUnit, pSub, 1)
  STATES_ToggleGfxStateFlag113c(m, pUnit, stateId, 1)
  return pSub
}

function sortedHex(vas: Iterable<number>): string[] {
  const out: string[] = []
  for (const va of vas) out.push((va >>> 0).toString(16))
  out.sort()
  return out
}

async function replayThrough(
  name: string,
  lastFrame: number,
  onFrame?: (adapter: LocalKernelD2gsAdapter113c) => void,
): Promise<Map<number, string[]>> {
  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolver = createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService))
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(BOT_DIR, `${name}.d2play.json`), 'utf8')),
  )
  expect(bundle.scenario.frames).toBeGreaterThanOrEqual(lastFrame)
  const sliced = {
    ...bundle,
    scenario: {
      ...bundle.scenario,
      frames: lastFrame,
      inputs: bundle.scenario.inputs.filter((c) => c.frame <= lastFrame),
    },
  }
  const replayed = replayPlayRecording113c(sliced, {
    resolveAreaBootstrap: resolver,
    ...(onFrame !== undefined ? { onFrame } : {}),
  })
  const byFrame = new Map<number, string[]>()
  for (const r of parseD2CapJsonl(replayed.replayed.d2cap).records) {
    if (r.conn !== 'game' || r.dir !== 's2c') continue
    const frame = (r.t - 1000) / 40
    const list = byFrame.get(frame)
    if (list === undefined) byFrame.set(frame, [r.hex])
    else list.push(r.hex)
  }
  return byFrame
}

describe('[#2083] S2C 0x21 UpdateSkill trailing byte +0xB (0x6FCAD5F0 stack residue)', () => {
  it('masks only byte +0xB of a 12-byte 0x21 packet', () => {
    expect(normalizeLockstepPacket('210000010000002a00010001')).toBe('210000010000002a00010000')
    expect(normalizeLockstepPacket('210000010000002a00010001')).toBe(
      normalizeLockstepPacket('210000010000002a000100ff'),
    )
    // `+0xA` (bonus level, written at `0x6FCAD65A`) and every earlier byte stay significant.
    expect(normalizeLockstepPacket('210000010000002a00010100')).not.toBe(
      normalizeLockstepPacket('210000010000002a00010000'),
    )
    expect(normalizeLockstepPacket('210000010000002a00020000')).not.toBe(
      normalizeLockstepPacket('210000010000002a00010000'),
    )
    expect(normalizeLockstepPacket('210100010000002a00010000')).not.toBe(
      normalizeLockstepPacket('210000010000002a00010000'),
    )
    // Other opcodes / lengths are untouched.
    expect(normalizeLockstepPacket('2100000100000001')).toBe('2100000100000001')
    expect(normalizeLockstepPacket('4c019b00000027010101af0000000001')).toBe(
      '4c019b00000027010101af0000000001',
    )
  })
})

describe('[#2083/#2094] quest timer dispatcher covers all 21 D2Game 0x6FC53AF0 callbacks', () => {
  it('executes every one of the 21 swept callback VAs through dispatchK4QuestTimer113c', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 1, x: 5096, y: 5042, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    expect(QUEST_TIMER_CALLBACK_VAS_113C).toHaveLength(21)

    for (const va of QUEST_TIMER_CALLBACK_VAS_113C) {
      const pQuestData = m.alloc(0x80) >>> 0
      const pQuestDataEx = m.alloc(0x200) >>> 0
      m.setU32((pQuestData + 0x04) >>> 0, pGame >>> 0)
      m.setU32((pQuestData + 0x18) >>> 0, pQuestDataEx >>> 0)
      beginVaTrace113c()
      let hits: Set<string>
      try {
        try {
          dispatchK4QuestTimer113c(m, va, pGame, pQuestData)
        } catch (err) {
          // A callback may assert on quest-specific state, but must NEVER fail as unported.
          expect(String(err)).not.toMatch(/unported quest timer callback/)
        }
      } finally {
        hits = endVaTrace113c()
      }
      expect(hits.has(formatD2GameVa(va)), `Expected live execution of ${formatD2GameVa(va)}`).toBe(
        true,
      )
    }
  })

  it('[#2094] 0x6FC83D20 (A1Q3 timer) promotes bState 0 -> 1 and preserves non-zero bState', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 1, x: 5096, y: 5042, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pQuestData = m.alloc(0x40) >>> 0
    m.setU32((pQuestData + 0x04) >>> 0, pGame >>> 0)
    m.setU8((pQuestData + 0x0c) >>> 0, 0)
    m.setU32(0x6fd31c20, 0)

    beginVaTrace113c()
    const rc0 = dispatchK4QuestTimer113c(m, 0x6fc83d20, pGame, pQuestData)
    const hits = endVaTrace113c()
    expect(rc0).toBe(1)
    expect(m.u8((pQuestData + 0x0c) >>> 0)).toBe(1)
    expect(hits.has(formatD2GameVa(0x6fc83d20))).toBe(true)

    // Non-zero bState must stay untouched while still returning 1 (free timer node).
    m.setU8((pQuestData + 0x0c) >>> 0, 2)
    const rc1 = dispatchK4QuestTimer113c(m, 0x6fc83d20, pGame, pQuestData)
    expect(rc1).toBe(1)
    expect(m.u8((pQuestData + 0x0c) >>> 0)).toBe(2)
  })

  it('throws on an unported timer callback instead of silently re-arming it', () => {
    expect(() => dispatchK4QuestTimer113c({} as unknown as Memory113c, 0x6fc00000, 0, 0)).toThrow(
      /unported quest timer callback 0x6fc00000/,
    )
  })

  it.skipIf(!existsSync(D2GAME_DLL))(
    'matches the callback immediates swept from the real D2Game.dll',
    () => {
      const dll = readFileSync(D2GAME_DLL)
      const pe = dll.readUInt32LE(0x3c)
      const sectionCount = dll.readUInt16LE(pe + 6)
      const sectionTable = pe + 24 + dll.readUInt16LE(pe + 20)
      expect(dll.readUInt32LE(pe + 24 + 28)).toBe(D2GAME_IMAGE_BASE)
      let textRva = 0
      let textOff = 0
      let textSize = 0
      for (let i = 0; i < sectionCount; i++) {
        const s = sectionTable + i * 40
        if (dll.toString('latin1', s, s + 5) === '.text') {
          textSize = dll.readUInt32LE(s + 8)
          textRva = dll.readUInt32LE(s + 12)
          textOff = dll.readUInt32LE(s + 20)
        }
      }
      expect(textSize).toBeGreaterThan(0)
      const textVa = D2GAME_IMAGE_BASE + textRva
      const target = 0x6fc53af0
      const found = new Set<number>()
      let callSites = 0
      for (let off = 0; off + 5 <= textSize; off++) {
        if (dll[textOff + off] !== 0xe8) continue
        const callVa = textVa + off
        const dest = (callVa + 5 + dll.readInt32LE(textOff + off + 1)) >>> 0
        if (dest !== target) continue
        callSites++
        // The callback is the nearest preceding `push imm32` (`68 xx xx xx 6f`) into `.text`.
        for (let back = 5; back <= 24; back++) {
          const p = textOff + off - back
          if (dll[p] !== 0x68) continue
          const imm = dll.readUInt32LE(p + 1)
          if (imm >= textVa && imm < textVa + textSize) {
            found.add(imm)
            break
          }
        }
      }
      expect(callSites).toBe(25)
      expect(sortedHex(found)).toEqual(sortedHex(QUEST_TIMER_CALLBACK_VAS_113C))
    },
  )
})

describe('[#2083/#2094] unified stat-list fpRemove hook dispatches all 20 swept D2Game callbacks once', () => {
  it('dispatches every one of the 20 fpRemove VAs exactly once across direct unlink, timed expiry, and death cleanup', () => {
    ensureKernelRuntimeHooksRegistered113c()
    expect(hasStatListRemoveProcHook113c()).toBe(true)
    expect(ALL_FP_REMOVE_VAS_113C).toHaveLength(20)

    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const curFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0

    // Spy wrapper around the single authoritative dispatcher to count exact invocations per unlink.
    const hookCounts = new Map<number, number>()
    registerStatListRemoveProcHook113c((mem, fpRemove, pUnit, stateNo, pStatList) => {
      const key = fpRemove >>> 0
      hookCounts.set(key, (hookCounts.get(key) ?? 0) + 1)
      dispatchKernelCustomStatListRemoveProc113c(mem, fpRemove, pUnit, stateNo, pStatList)
    })

    try {
      // 1. Direct STATLIST_UnlinkSubList113c path for all 20 VAs (proving none of the 9 Layer-2/3 VAs are dropped).
      for (let i = 0; i < ALL_FP_REMOVE_VAS_113C.length; i++) {
        const va = ALL_FP_REMOVE_VAS_113C[i]!
        const { pMonster } = bridge.createKernelMonsterInRoom({
          classId: 53,
          x: 5260 + (i % 4),
          y: 5258 + Math.floor(i / 4),
          hp: 100,
          maxHp: 100,
        })
        const stateId = 0x35
        const pSub = attachStatListWithFpRemove(m, pMonster, stateId, va, curFrame + 10)
        hookCounts.clear()
        beginVaTrace113c()
        STATLIST_UnlinkSubList113c(m, pMonster, pSub)
        const hits = endVaTrace113c()

        expect(hookCounts.get(va), `direct unlink count for ${formatD2GameVa(va)}`).toBe(1)
        expect(
          hits.has(formatD2GameVa(va)),
          `direct unlink VA hit for ${formatD2GameVa(va)}`,
        ).toBe(true)
      }

      // 2. Timed expiry (MONSTER_Event12_ExpireTimedStats113c -> unlinkSubListWithRemoveProc113c)
      //    for all 20 VAs: fires hook EXACTLY once (fixing 0x6FCBF7A0 double-call) and 0 Layer-3 fallbacks.
      let fallbackCalls = 0
      const spyHooks = {
        onStatRemoveProc: () => {
          fallbackCalls++
        },
      }
      for (let i = 0; i < ALL_FP_REMOVE_VAS_113C.length; i++) {
        const va = ALL_FP_REMOVE_VAS_113C[i]!
        const { pMonster } = bridge.createKernelMonsterInRoom({
          classId: 53,
          x: 5264 + (i % 4),
          y: 5258 + Math.floor(i / 4),
          hp: 100,
          maxHp: 100,
        })
        const stateId = 0x35
        attachStatListWithFpRemove(m, pMonster, stateId, va, curFrame)
        hookCounts.clear()
        fallbackCalls = 0
        beginVaTrace113c()
        MONSTER_Event12_ExpireTimedStats113c(m, pGame, pMonster, 0, 0, spyHooks)
        const hits = endVaTrace113c()

        expect(hookCounts.get(va), `timed expiry count for ${formatD2GameVa(va)}`).toBe(1)
        expect(fallbackCalls, `Layer-3 fallback must not re-fire for ${formatD2GameVa(va)}`).toBe(0)
        expect(
          hits.has(formatD2GameVa(va)),
          `timed expiry VA hit for ${formatD2GameVa(va)}`,
        ).toBe(true)
      }

      // 3. Death cleanup (MONSTER_ExpireDeathStateSubLists113c -> unlinkSubListWithRemoveProc113c)
      //    for 0x6FCBF7A0 and Layer-2/3 VAs: fires EXACTLY once.
      for (const va of [0x6fcbf7a0, 0x6fc58e60, 0x6fcfb4c0, 0x6fcfbd90, 0x6fcb14f0, 0x6fcb8950]) {
        const { pMonster } = bridge.createKernelMonsterInRoom({
          classId: 53,
          x: 5262,
          y: 5262,
          hp: 100,
          maxHp: 100,
        })
        attachStatListWithFpRemove(m, pMonster, 0x35, va, curFrame + 50)
        hookCounts.clear()
        fallbackCalls = 0
        beginVaTrace113c()
        MONSTER_ExpireDeathStateSubLists113c(m, pMonster, spyHooks)
        const hits = endVaTrace113c()

        expect(hookCounts.get(va), `death cleanup count for ${formatD2GameVa(va)}`).toBe(1)
        expect(fallbackCalls).toBe(0)
        expect(hits.has(formatD2GameVa(va))).toBe(true)
      }
    } finally {
      registerStatListRemoveProcHook113c(dispatchKernelCustomStatListRemoveProc113c)
    }
  })

  it('[#2094] throws loudly on an unknown non-zero fpRemove VA (both direct and via STATLIST_UnlinkSubList113c)', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const m = adapter.bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()

    expect(() =>
      dispatchKernelCustomStatListRemoveProc113c(m, 0x6fc0dead, pPlayer, 0x35, 0),
    ).toThrow(/unknown fpRemove VA 0x6fc0dead/)

    const pSub = attachStatListWithFpRemove(m, pPlayer, 0x35, 0x6fc0dead, 100)
    expect(() => STATLIST_UnlinkSubList113c(m, pPlayer, pSub)).toThrow(
      /unknown fpRemove VA 0x6fc0dead/,
    )
    expect(m.get(pSub, D2StatListStrc.pUnit)).toBe(0)
  })

  it('[#2094] 0x6FC8A900 (Stamina Shrine fpRemove) clears state via 0x6FCBF7A0 and refills STAT_STAMINA to max', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const m = adapter.bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()

    const maxStam = STATLIST_GetMaxStaminaFromUnit113c(m, pPlayer) | 0
    expect(maxStam).toBeGreaterThan(0)
    const lowStam = Math.max(1, Math.floor(maxStam / 4))
    STATLIST_SetUnitStat113c(m, pPlayer, 0x0a, lowStam, 0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0a, 0)).toBe(lowStam)

    const shrineState = 0x87 // STATE_SHRINE_STAMINA
    const pSub = attachStatListWithFpRemove(m, pPlayer, shrineState, 0x6fc8a900, 500)
    expect(STATES_CheckState113c(m, pPlayer, shrineState)).not.toBe(0)

    beginVaTrace113c()
    STATLIST_UnlinkSubList113c(m, pPlayer, pSub)
    const hits = endVaTrace113c()

    expect(hits.has(formatD2GameVa(0x6fc8a900))).toBe(true)
    expect(hits.has(formatD2GameVa(0x6fcbf7a0))).toBe(true)
    expect(STATES_CheckState113c(m, pPlayer, shrineState)).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0a, 0)).toBe(maxStam)
  })

  it('[#2094] 0x6FC8A930 (Timed Shrines fpRemove) clears state, refreshes passive/aura skills, and clamps player pet caps', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 2 })
    const m = adapter.bridge.m as SparseMemory113c
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    // Ensure player pet table exists and inflate petType 3 (Golem, default baseMax = 0) cap to 99.
    PETS_AllocAndInitPlayerPetTable_6FCB7120_113c(m, pGame, pPlayer)
    const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer) >>> 0
    const pPetWrapper = m.u32((pPlayerData + 0x44) >>> 0) >>> 0
    const pPetSlots = m.u32(pPetWrapper) >>> 0
    expect(pPetSlots).toBeGreaterThan(0)
    const golemCapAddr = (pPetSlots + 3 * 12 + 0x08) >>> 0
    const defaultGolemCap = m.u32(golemCapAddr)
    m.setU32(golemCapAddr, (defaultGolemCap + 99) >>> 0)
    expect(m.u32(golemCapAddr)).toBe((defaultGolemCap + 99) >>> 0)

    const shrineState = 0x89 // STATE_SHRINE_SKILL
    const pSub = attachStatListWithFpRemove(m, pPlayer, shrineState, 0x6fc8a930, 500)
    expect(STATES_CheckState113c(m, pPlayer, shrineState)).not.toBe(0)

    beginVaTrace113c()
    STATLIST_UnlinkSubList113c(m, pPlayer, pSub)
    const hits = endVaTrace113c()

    expect(hits.has(formatD2GameVa(0x6fc8a930))).toBe(true)
    expect(hits.has(formatD2GameVa(0x6fcbf7a0))).toBe(true)
    expect(hits.has('D2Common:0x6FDA2AE0')).toBe(true)
    expect(hits.has(formatD2GameVa(0x6fcb6fa0))).toBe(true)
    expect(STATES_CheckState113c(m, pPlayer, shrineState)).toBe(0)
    expect(m.u32(golemCapAddr)).toBe(defaultGolemCap)
  })

  it.skipIf(!existsSync(D2GAME_DLL))(
    '[#2094] matches all 20 fpRemove callback immediates swept from real D2Game.dll',
    () => {
      const dll = readFileSync(D2GAME_DLL)
      const pe = dll.readUInt32LE(0x3c)
      const sectionCount = dll.readUInt16LE(pe + 6)
      const sectionTable = pe + 24 + dll.readUInt16LE(pe + 20)
      expect(dll.readUInt32LE(pe + 24 + 28)).toBe(D2GAME_IMAGE_BASE)
      let textRva = 0
      let textOff = 0
      let textSize = 0
      for (let i = 0; i < sectionCount; i++) {
        const s = sectionTable + i * 40
        if (dll.toString('latin1', s, s + 5) === '.text') {
          textSize = dll.readUInt32LE(s + 8)
          textRva = dll.readUInt32LE(s + 12)
          textOff = dll.readUInt32LE(s + 20)
        }
      }
      expect(textSize).toBeGreaterThan(0)
      const textVa = D2GAME_IMAGE_BASE + textRva
      const found = new Set<number>()
      let directSetRemoveProcSites = 0
      const addPushImmNear = (callPos: number, maxBack: number): void => {
        for (let back = 5; back <= maxBack; back++) {
          const p = callPos - back
          if (p < textOff) break
          if (dll[p] === 0x68) {
            const imm = dll.readUInt32LE(p + 1)
            if (imm >= textVa && imm < textVa + textSize) {
              found.add(imm)
              return
            }
          }
        }
      }
      for (let off = 0; off + 5 <= textSize; off++) {
        if (dll[textOff + off] !== 0xe8) continue
        const callVa = textVa + off
        const dest = (callVa + 5 + dll.readInt32LE(textOff + off + 1)) >>> 0
        if (dest === 0x6fc2a75a) {
          directSetRemoveProcSites++
          addPushImmNear(textOff + off, 16)
        } else if (dest === 0x6fcc00b0 || dest === 0x6fc8a960) {
          // Setup struct stores `mov dword ptr [esp+disp8], imm32` (`c7 44 24 xx <imm32>`)
          // or `and edx, imm32` (`81 e2 <imm32>`) or `push imm32` (`68 <imm32>`).
          for (let back = 5; back <= 96; back++) {
            const p = textOff + off - back
            if (p < textOff) break
            if (dll[p] === 0x68) {
              const imm = dll.readUInt32LE(p + 1)
              if (imm >= textVa && imm < textVa + textSize) found.add(imm)
            } else if (
              p + 8 <= textOff + textSize &&
              dll[p] === 0xc7 &&
              dll[p + 1] === 0x44 &&
              dll[p + 2] === 0x24
            ) {
              const imm = dll.readUInt32LE(p + 4)
              if (imm >= textVa && imm < textVa + textSize) found.add(imm)
            } else if (
              p + 6 <= textOff + textSize &&
              dll[p] === 0x81 &&
              (dll[p + 1]! & 0xf8) === 0xe0
            ) {
              const imm = dll.readUInt32LE(p + 2)
              if (imm >= textVa && imm < textVa + textSize) found.add(imm)
            }
          }
        }
      }
      expect(directSetRemoveProcSites).toBe(34)
      expect(sortedHex(found)).toEqual(sortedHex(ALL_FP_REMOVE_VAS_113C))
    },
  )

  it('[#2094] 0x6FCEB1A0 clears only target gfx state flag nState and invokes nothing else', () => {
    ensureKernelRuntimeHooksRegistered113c()
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const m = adapter.bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()

    const maxStam = STATLIST_GetMaxStaminaFromUnit113c(m, pPlayer) | 0
    const lowStam = Math.max(1, Math.floor(maxStam / 4))
    STATLIST_SetUnitStat113c(m, pPlayer, 0x0a, lowStam, 0)

    const targetState = 0x35
    const unrelatedState = 0x10
    STATES_ToggleGfxStateFlag113c(m, pPlayer, unrelatedState, 1)
    const pSub = attachStatListWithFpRemove(m, pPlayer, targetState, 0x6fceb1a0, 500)
    expect(STATES_CheckState113c(m, pPlayer, targetState)).not.toBe(0)

    beginVaTrace113c()
    STATLIST_UnlinkSubList113c(m, pPlayer, pSub)
    const hits = endVaTrace113c()

    expect(hits.has(formatD2GameVa(0x6fceb1a0))).toBe(true)
    expect(hits.has(formatD2GameVa(0x6fcbf7a0))).toBe(false)
    expect(STATES_CheckState113c(m, pPlayer, targetState)).toBe(0)
    expect(STATES_CheckState113c(m, pPlayer, unrelatedState)).not.toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 0x0a, 0)).toBe(lowStam)
  })

  it('[#2094] hardened AI scan/filter dispatchers throw loudly on unknown non-zero VAs and wire mode 3 statically', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 4, x: 5258, y: 5258, classId: 1 })
    const bridge = adapter.bridge
    const m = bridge.m
    const pGame = bridge.pGame
    const { pMonster: pOrigin } = bridge.createKernelMonsterInRoom({
      classId: 53,
      x: 5260,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })
    const { pMonster: pAlly } = bridge.createKernelMonsterInRoom({
      classId: 53,
      x: 5263,
      y: 5258,
      hp: 100,
      maxHp: 100,
    })

    // 1. dispatchAiTargetCallback: returns 0 on VA=0, throws on unknown non-zero VA.
    expect(dispatchAiTargetCallback(m, 0, pGame, pOrigin, pAlly, 0)).toBe(0)
    expect(() => dispatchAiTargetCallback(m, 0x6fc0dead, pGame, pOrigin, pAlly, 0)).toThrow(
      /unregistered AI target callback 0x6fc0dead/,
    )
    expect(() =>
      AITARGET_ScanUnitsByModeTable113c(m, 1, 0, pGame, pOrigin, 0x6fc0dead),
    ).toThrow(/unregistered AI target callback 0x6fc0dead/)

    // 2. Mode 3 (defaultCb = 3 -> 0x6FCD14B0) works statically without installK4QuestReplay113c().
    const pCtx = m.alloc(0x10) >>> 0
    m.setU32(pCtx, 0)
    m.setU32((pCtx + 0x04) >>> 0, 0x40)
    m.setU32((pCtx + 0x08) >>> 0, 0)
    m.setU32((pCtx + 0x0c) >>> 0, 0x40)
    beginVaTrace113c()
    AITARGET_ScanUnitsByModeTable113c(m, 3, pCtx, pGame, pOrigin, 0)
    const scanHits = endVaTrace113c()
    expect(scanHits.has(formatD2GameVa(0x6fcd14b0))).toBe(true)
    expect(m.u32((pCtx + 0x08) >>> 0)).toBeGreaterThanOrEqual(1)

    // 3. MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c: 0 -> no-op, unknown non-zero -> throws.
    const pFilterArgs = m.alloc(0x10) >>> 0
    const pOut = m.alloc(4) >>> 0
    m.setU32(pOut, 0)
    m.setU32(pFilterArgs, 0)
    m.setU32((pFilterArgs + 0x04) >>> 0, pGame)
    m.setU32((pFilterArgs + 0x08) >>> 0, pOrigin)
    m.setU32((pFilterArgs + 0x0c) >>> 0, pCtx)
    expect(() =>
      MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c(m, pAlly, pFilterArgs, pOut),
    ).not.toThrow()
    expect(m.u32(pOut)).toBe(0)

    m.setU32(pFilterArgs, 0x6fc0dead)
    expect(() =>
      MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c(m, pAlly, pFilterArgs, pOut),
    ).toThrow(/unregistered AI filter callback 0x6fc0dead/)
  })

  it(
    'spawns the Pain Worm (552) of an Impregnate (state 0x6E) removal on the real-DLL frame',
    async () => {
      const name = 'a5g3-halls-of-pain-seed2'
      const oracle = readOracleRows(name)
      const first = oracle.find((r) => (r.t1 ?? []).some((u) => u[1] === 552))
      expect(first).toBeDefined()
      const spawnFrame = first!.frame
      const oracleWorm = first!.t1!.find((u) => u[1] === 552)!.slice(0, 7).join(',')
      const before = oracle.find((r) => r.frame === spawnFrame - 1)!
      expect((before.t1 ?? []).some((u) => u[1] === 552)).toBe(false)

      const kernelWorms = new Map<number, string[]>()
      await replayThrough(name, spawnFrame + 2, (adapter) => {
        const f = adapter.bridge.frame
        if (f === spawnFrame - 1 || f === spawnFrame) {
          kernelWorms.set(
            f,
            collectKernelUnitRows(adapter, 1).filter((row) => row.split(',')[1] === '552'),
          )
        }
      })
      expect(kernelWorms.get(spawnFrame - 1)).toEqual([])
      expect(kernelWorms.get(spawnFrame)).toEqual([oracleWorm])
    },
    600_000,
  )
})

describe('[#2083] A5Q4 Nihlathak Overseer Whip scan + state-4 quest timer on the real recording', () => {
  it(
    'emits every real-DLL Overseer Whip cast and the 0x6FC79CD0 timer S2C 0x5D on the DLL frame',
    async () => {
      const name = 'a5g3-a5q4-nihlathak-personalize'
      const oracle = readOracleRows(name)

      let nihlathakId = -1
      let deathFrame = -1
      let overlordSeen = false
      for (const row of oracle) {
        for (const u of row.t1 ?? []) {
          if (u[1] === 526) {
            nihlathakId = u[0]!
            if (deathFrame < 0 && (u[2] === 0 || u[2] === 12)) deathFrame = row.frame
          }
          // `AI = Overseer` classes (`479..483`, `724`): the only other user of `0x6FC35C40`.
          if ((u[1]! >= 479 && u[1]! <= 483) || u[1] === 724) overlordSeen = true
        }
      }
      expect(nihlathakId).toBeGreaterThan(0)
      expect(deathFrame).toBeGreaterThan(0)
      expect(overlordSeen).toBe(false)

      const idHex = Buffer.from(Uint32Array.of(nihlathakId).buffer).toString('hex')
      const whipPrefix = `4c01${idHex}2701`
      const whips: Array<{ frame: number; hex: string }> = []
      const alerts: Array<{ frame: number; hex: string }> = []
      const skillUpdates: Array<{ frame: number; hex: string }> = []
      for (const row of oracle) {
        for (const hex of row.s2c ?? []) {
          if (hex.startsWith(whipPrefix)) whips.push({ frame: row.frame, hex })
          if (hex.startsWith('5d22')) alerts.push({ frame: row.frame, hex })
          if (row.frame >= 3 && hex.length === 24 && hex.startsWith('21')) {
            skillUpdates.push({ frame: row.frame, hex })
          }
        }
      }
      expect(whips.length).toBeGreaterThanOrEqual(1)

      // `0x6FC79CD0` is armed with period 8 on the death frame: `fireTick = floor(F / 20) + 8`,
      // fired on the first 20-frame step whose tick exceeds it.
      const timerFrame = (Math.floor(deathFrame / 20) + 9) * 20
      const timerAlert = alerts.find((a) => a.frame === timerFrame)
      expect(timerAlert?.hex).toBe('5d2200040000')

      const kernel = await replayThrough(name, timerFrame + 5)
      for (const whip of whips) {
        expect(kernel.get(whip.frame) ?? [], `Overseer Whip at F${String(whip.frame)}`).toContain(
          whip.hex,
        )
      }
      expect(kernel.get(timerFrame) ?? []).toContain('5d2200040000')
      for (const alert of alerts) {
        if (alert.frame <= timerFrame) {
          expect(kernel.get(alert.frame) ?? [], `S2C 0x5D at F${String(alert.frame)}`).toContain(
            alert.hex,
          )
        }
      }

      // The four Static Field skill-point `S2C 0x21` packets differ from the DLL only in `+0xB`.
      expect(skillUpdates.length).toBeGreaterThanOrEqual(1)
      for (const upd of skillUpdates) {
        const mine = (kernel.get(upd.frame) ?? []).filter(
          (h) => h.length === 24 && h.startsWith('21'),
        )
        expect(mine.map((h) => h.slice(0, 22))).toContain(upd.hex.slice(0, 22))
        expect(mine.map(normalizeLockstepPacket)).toContain(normalizeLockstepPacket(upd.hex))
      }
    },
    900_000,
  )
})
